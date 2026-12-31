import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PassThrough } from 'stream';
import type { ChildProcessWithoutNullStreams } from 'child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AugmentCardOcr, AugmentCatalogEntry } from '../src/shared/coachTypes';
import { AugmentCatalog, stripAugmentMarkup } from '../src/main/augmentCatalog';
import { AugmentOcrService, computeOcrHash } from '../src/main/augmentOcr';
import { sanitizeTextForZhTts, splitChineseSpeechChunks, TtsService } from '../src/main/ttsService';

function makeAudioResponse(bytes: Uint8Array, status = 200): Response {
  return new Response(bytes, {
    status,
    headers: { 'Content-Type': 'audio/mpeg' },
  });
}

function makeJsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

class FakeWorkerProcess extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly writtenLines: string[] = [];
  killed = false;

  constructor(private readonly handler: (line: string, proc: FakeWorkerProcess) => void) {
    super();
    let buf = '';
    this.stdin.setEncoding('utf8');
    this.stdin.on('data', (chunk: string) => {
      buf += chunk;
      let idx = buf.indexOf('\n');
      while (idx !== -1) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line) {
          this.writtenLines.push(line);
          this.handler(line, this);
        }
        idx = buf.indexOf('\n');
      }
    });
  }

  emitStdoutJson(obj: unknown): void {
    this.stdout.write(`${JSON.stringify(obj)}\n`);
  }

  kill(): boolean {
    if (!this.killed) {
      this.killed = true;
      this.stdin.end();
      this.stdout.end();
      this.stderr.end();
      this.emit('exit', 0, null);
    }
    return true;
  }
}

const tempDirs: string[] = [];

function createTempCachePath(name = 'augment_catalog_cache.json'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lol-coach-w3-'));
  tempDirs.push(dir);
  return path.join(dir, name);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('sanitizeTextForZhTts', () => {
  it('converts gold diffs, gold amounts, timestamps, and levels to natural Chinese speech', () => {
    expect(sanitizeTextForZhTts('-3600g')).toBe('落后3600经济');
    expect(sanitizeTextForZhTts('-3600G')).toBe('落后3600经济');
    expect(sanitizeTextForZhTts('落后-3600g')).toBe('落后3600经济');
    expect(sanitizeTextForZhTts('+2400g')).toBe('领先2400经济');
    expect(sanitizeTextForZhTts('领先+2400g')).toBe('领先2400经济');
    expect(sanitizeTextForZhTts('1450g')).toBe('1450金币');
    expect(sanitizeTextForZhTts('14:20')).toBe('14分20秒');
    expect(sanitizeTextForZhTts('03:05')).toBe('3分05秒');
    expect(sanitizeTextForZhTts('Lv.11')).toBe('11级');
    expect(sanitizeTextForZhTts('lv11')).toBe('11级');
  });

  it('strips markdown symbols, replaces arrows with commas, and collapses extra whitespace', () => {
    expect(
      sanitizeTextForZhTts('**14:20** #  小龙 -3600g → 回家补 `1450g`，__Lv.11__   再接团'),
    ).toBe('14分20秒 小龙 落后3600经济，回家补 1450金币，11级 再接团');
  });
});

describe('splitChineseSpeechChunks', () => {
  it('returns empty array for empty or whitespace text', () => {
    expect(splitChineseSpeechChunks('')).toEqual([]);
    expect(splitChineseSpeechChunks('   \n\t  ')).toEqual([]);
  });

  it('splits cleanly at Chinese and English punctuation while respecting maxChars', () => {
    const text =
      '对面金克丝刚做出无尽，伤害很高。注意别吃她的夹子和W！回家先补一件布甲鞋，或者直接做中娅沙漏；团战等她交完闪现再进场。';
    const chunks = splitChineseSpeechChunks(text, 28);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    for (const chunk of chunks) {
      expect(Array.from(chunk).length).toBeLessThanOrEqual(28);
      expect(chunk.trim().length).toBeGreaterThan(0);
    }
    expect(chunks.join('')).toBe(text);
  });

  it('hard-wraps punctuation-free runs exceeding maxChars', () => {
    const longZh = '无尽之刃'.repeat(50); // 200 chars
    const chunks = splitChineseSpeechChunks(longZh, 80);
    expect(chunks).toHaveLength(3);
    expect(Array.from(chunks[0]).length).toBe(80);
    expect(Array.from(chunks[1]).length).toBe(80);
    expect(Array.from(chunks[2]).length).toBe(40);
    expect(chunks.join('')).toBe(longZh);
  });

  it('strips empty fragments and newlines', () => {
    expect(splitChineseSpeechChunks('第一句。\n\n  \n第二句！', 160)).toEqual(['第一句。第二句！']);
    expect(splitChineseSpeechChunks('第一句。\n\n第二句！', 5)).toEqual(['第一句。', '第二句！']);
  });
});

describe('TtsService', () => {
  it('fetches MP3 chunks in parallel and hits SHA-1 LRU cache on repeat', async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push(url);
      expect(url).toContain('translate.google.com/translate_tts');
      expect(url).toContain('tl=zh-CN');
      expect(url).toContain('client=tw-ob');
      const headers = init?.headers as Record<string, string>;
      expect(headers['User-Agent']).toContain('Mozilla/5.0');
      const q = new URL(url).searchParams.get('q') ?? '';
      return makeAudioResponse(Buffer.from(`mp3:${q}`, 'utf8'));
    });

    const tts = new TtsService({ fetchImpl: fetchMock as typeof fetch, maxCacheEntries: 2 });
    const first = await tts.synthesize({
      text: '第一句。第二句。',
      maxChunkChars: 5,
    });

    expect(first.ok).toBe(true);
    expect(first.cachedHits).toBe(0);
    expect(first.chunksBase64).toHaveLength(2);
    expect(Buffer.from(first.chunksBase64[0], 'base64').toString('utf8')).toBe('mp3:第一句。');
    expect(Buffer.from(first.chunksBase64[1], 'base64').toString('utf8')).toBe('mp3:第二句。');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Cache hit preserves order without new network requests
    const second = await tts.synthesize({
      text: '第一句。第二句。',
      maxChunkChars: 5,
    });
    expect(second.ok).toBe(true);
    expect(second.cachedHits).toBe(2);
    expect(second.chunksBase64).toEqual(first.chunksBase64);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Touch '第一句。' so '第二句。' becomes LRU, then insert '第三句。' to evict '第二句。'
    await tts.synthesize({ text: '第一句。', maxChunkChars: 5 });
    await tts.synthesize({ text: '第三句。', maxChunkChars: 5 });
    expect(tts.getCacheSize()).toBe(2);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    const checkFirst = await tts.synthesize({ text: '第一句。', maxChunkChars: 5 });
    expect(checkFirst.cachedHits).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    const checkEvicted = await tts.synthesize({ text: '第二句。', maxChunkChars: 5 });
    expect(checkEvicted.cachedHits).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('sanitizes gold/time/level/markdown text before requesting TTS audio', async () => {
    let requestedQuery = '';
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      requestedQuery = new URL(String(input)).searchParams.get('q') ?? '';
      return makeAudioResponse(Buffer.from('mp3', 'utf8'));
    });

    const tts = new TtsService({ fetchImpl: fetchMock as typeof fetch });
    const res = await tts.synthesize({
      text: '**14:20** -3600g → 补 `1450g` __Lv.11__',
    });

    expect(res.ok).toBe(true);
    expect(requestedQuery).toBe('14分20秒 落后3600经济，补 1450金币 11级');
  });

  it('gracefully returns empty chunksBase64 on HTTP error without throwing', async () => {
    const fetchMock = vi.fn(async () => makeAudioResponse(new Uint8Array(), 429));
    const tts = new TtsService({ fetchImpl: fetchMock as typeof fetch });

    const res = await tts.synthesize({ text: '撤退等大招。' });
    expect(res.ok).toBe(false);
    expect(res.chunksBase64).toEqual([]);
    expect(res.error).toContain('429');
  });

  it('gracefully returns empty chunksBase64 on network failure and timeout', async () => {
    const errFetch = vi.fn(async () => {
      throw new Error('ECONNRESET');
    });
    const ttsErr = new TtsService({ fetchImpl: errFetch as typeof fetch });
    const resErr = await ttsErr.synthesize({ text: '直接拿龙。' });
    expect(resErr.ok).toBe(false);
    expect(resErr.chunksBase64).toEqual([]);
    expect(resErr.error).toContain('ECONNRESET');

    const slowFetch = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const ttsTimeout = new TtsService({ fetchImpl: slowFetch as typeof fetch, timeoutMs: 30 });
    const resTimeout = await ttsTimeout.synthesize({ text: '注意对面打野。' });
    expect(resTimeout.ok).toBe(false);
    expect(resTimeout.chunksBase64).toEqual([]);
    expect(resTimeout.error).toContain('timeout');
  });
});

describe('AugmentCatalog', () => {
  const sampleEntries: AugmentCatalogEntry[] = [
    {
      id: '101',
      apiName: 'JeweledGauntlet',
      nameEn: 'Jeweled Gauntlet',
      nameZh: '珠光护手',
      descEn: 'Your abilities can critically strike.',
      descZh: '你的技能可以造成暴击。',
      rarity: 'prismatic',
    },
    {
      id: '102',
      apiName: 'TapDancer',
      nameEn: 'Tap Dancer',
      nameZh: '踢踏舞',
      descEn: 'Attacks grant stacking Move Speed.',
      descZh: '攻击提供可叠加的移动速度。',
      rarity: 'prismatic',
    },
    {
      id: '103',
      apiName: 'Dash',
      nameEn: 'Dash',
      nameZh: '冲刺',
      descEn: 'Gain Dash haste.',
      descZh: '获得冲刺技能急速。',
      rarity: 'silver',
    },
  ];

  it('strips markup from CDragon descriptions', () => {
    expect(stripAugmentMarkup('Gain <spellName>Vanish</spellName>.<br><br>Invisible.')).toBe(
      'Gain Vanish. Invisible.',
    );
  });

  it('fetches, merges, caches to disk, and survives offline fallback', async () => {
    const cachePath = createTempCachePath();
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('en_us')) {
        return makeJsonResponse({
          augments: [
            {
              id: 93,
              apiName: 'WarmupRoutine',
              name: 'Warmup Routine',
              desc: 'Gain <spellName>Warmup</spellName>.',
              rarity: 0,
            },
          ],
        });
      }
      return makeJsonResponse({
        augments: [
          {
            id: 93,
            apiName: 'WarmupRoutine',
            name: '热身动作',
            desc: '获得<spellName>热身动作</spellName>。',
            rarity: 0,
          },
        ],
      });
    });

    const catalog = new AugmentCatalog({
      cachePath,
      fetchImpl: fetchMock as typeof fetch,
      ttlMs: 60_000,
    });
    await catalog.ensureLoaded();
    expect(catalog.size()).toBe(1);
    expect(fs.existsSync(cachePath)).toBe(true);

    // Second instance reads fresh disk cache without hitting network
    const offlineFetch = vi.fn(async () => {
      throw new Error('offline');
    });
    const catalogFromCache = new AugmentCatalog({
      cachePath,
      fetchImpl: offlineFetch as typeof fetch,
      ttlMs: 60_000,
    });
    await catalogFromCache.ensureLoaded();
    expect(catalogFromCache.size()).toBe(1);
    expect(offlineFetch).not.toHaveBeenCalled();

    // Expired cache tries remote, gracefully keeps stale entries if offline
    const staleCatalog = new AugmentCatalog({
      cachePath,
      fetchImpl: offlineFetch as typeof fetch,
      ttlMs: -1,
    });
    await staleCatalog.ensureLoaded();
    expect(staleCatalog.size()).toBe(1);
    expect(offlineFetch).toHaveBeenCalled();
  });

  it('matches exact EN/ZH, noisy OCR typos, and rejects unknown brand-new Mayhem augments', () => {
    const catalog = new AugmentCatalog({ cachePath: '' });
    catalog.seedEntries(sampleEntries);

    const exactEn = catalog.matchCardText('PRISMATIC\nJeweled Gauntlet\nYour abilities can crit.');
    expect(exactEn.entry?.apiName).toBe('JeweledGauntlet');
    expect(exactEn.confidence).toBe(1);

    const exactZh = catalog.matchCardText('棱彩\n珠 光 护 手\n你的技能可以暴击。');
    expect(exactZh.entry?.nameZh).toBe('珠光护手');
    expect(exactZh.confidence).toBe(1);

    const noisyEn = catalog.matchCardText('Jewe1ed Gaunt1et\nAbilities can crit');
    expect(noisyEn.entry?.apiName).toBe('JeweledGauntlet');
    expect(noisyEn.confidence).toBeGreaterThanOrEqual(0.7);

    // Brand-new Mayhem augment whose description mentions "Dash" must NOT false-match "Dash"
    const brandNew = catalog.matchCardText(
      'Quantum Disco Overload\nEvery 5 seconds release neon waves and gain Dash speed.',
    );
    expect(brandNew.entry).toBeNull();
    expect(brandNew.confidence).toBe(0);

    const brandNewZh = catalog.matchCardText('虚空蹦迪风暴\n每5秒释放一次霓虹冲击波。');
    expect(brandNewZh.entry).toBeNull();
    expect(brandNewZh.confidence).toBe(0);
  });
});

describe('computeOcrHash', () => {
  const base: AugmentCardOcr[] = [
    { slot: 1, positionLabel: '左', rawText: 'Jeweled Gauntlet', confidence: 1 },
    { slot: 2, positionLabel: '中', rawText: 'Tap Dancer', confidence: 1 },
    { slot: 3, positionLabel: '右', rawText: 'Dash', confidence: 1 },
  ];

  it('is order/whitespace/case insensitive and changes when a single card rerolls', () => {
    const reordered: AugmentCardOcr[] = [
      { ...base[2], rawText: '  dash  ' },
      { ...base[0], rawText: 'jeweled   gauntlet' },
      { ...base[1], rawText: 'TAP\nDANCER' },
    ];
    expect(computeOcrHash(base)).toBe(computeOcrHash(reordered));

    const rerolled: AugmentCardOcr[] = [
      base[0],
      { slot: 2, positionLabel: '中', rawText: 'Mystic Punch', confidence: 0 },
      base[2],
    ];
    expect(computeOcrHash(base)).not.toBe(computeOcrHash(rerolled));
  });
});

describe('AugmentOcrService', () => {
  it('reuses persistent worker, enriches catalog matches, preserves raw OCR, and sends null rect fallback', async () => {
    const catalog = new AugmentCatalog({ cachePath: '' });
    catalog.seedEntries([
      {
        id: '101',
        apiName: 'JeweledGauntlet',
        nameEn: 'Jeweled Gauntlet',
        nameZh: '珠光护手',
        descEn: 'Your abilities can critically strike.',
        descZh: '你的技能可以造成暴击。',
      },
    ]);

    const seenCommands: Array<Record<string, unknown>> = [];
    let spawnCount = 0;
    let lastProc: FakeWorkerProcess | null = null;

    const service = new AugmentOcrService({
      getGameRect: vi.fn().mockResolvedValueOnce({ x: 100, y: 50, width: 1920, height: 1080 }).mockResolvedValueOnce(null),
      catalog,
      spawnProcess: () => {
        spawnCount++;
        const proc = new FakeWorkerProcess((line, p) => {
          if (!line.startsWith('{')) {
            // Bootstrap script line -> respond ready
            p.emitStdoutJson({ ready: true, en: true, zh: true });
            return;
          }
          const cmd = JSON.parse(line) as Record<string, unknown>;
          if (cmd.quit) return;
          seenCommands.push(cmd);
          if (seenCommands.length === 1) {
            p.emitStdoutJson({
              id: cmd.id,
              ok: true,
              cols: [
                { slot: 1, text: 'Jeweled Gauntlet\nYour abilities can crit.', lang: 'en-US' },
                { slot: 2, text: 'Brand New Mayhem Card\nUnique effect', lang: 'en-US' },
                { slot: 3, text: '珠 光 护 手\n技 能 可 以 暴 击 。', lang: 'zh-Hans-CN' },
              ],
            });
          } else {
            p.emitStdoutJson({
              id: cmd.id,
              ok: true,
              cols: [
                { slot: 1, text: '珠 光 护 手', lang: 'zh-Hans-CN' },
                { slot: 2, text: '未 知 强 化', lang: 'zh-Hans-CN' },
                { slot: 3, text: '新 海 克斯 卡', lang: 'zh-Hans-CN' },
              ],
            });
          }
        });
        lastProc = proc;
        return proc as unknown as ChildProcessWithoutNullStreams;
      },
    });

    const first = await service.scanCards();
    expect(spawnCount).toBe(1);
    expect(first.ok).toBe(true);
    expect(first.languageUsed).toBe('en-US');
    expect(seenCommands[0]).toMatchObject({ x: 100, y: 50, width: 1920, height: 1080 });

    expect(first.cards[0].positionLabel).toBe('左');
    expect(first.cards[0].matchedNameEn).toBe('Jeweled Gauntlet');
    expect(first.cards[0].matchedNameZh).toBe('珠光护手');
    expect(first.cards[0].rawText).toContain('Jeweled Gauntlet');

    // Unknown card keeps rawText verbatim with confidence 0
    expect(first.cards[1].positionLabel).toBe('中');
    expect(first.cards[1].rawText).toContain('Brand New Mayhem Card');
    expect(first.cards[1].matchedNameEn).toBeUndefined();
    expect(first.cards[1].confidence).toBe(0);

    // Chinese OCR spacing collapsed cleanly and matched
    expect(first.cards[2].positionLabel).toBe('右');
    expect(first.cards[2].rawText).toBe('珠光护手\n技能可以暴击。');
    expect(first.cards[2].matchedNameZh).toBe('珠光护手');

    // Second scan reuses the SAME warm worker and sends null rect fallback
    const second = await service.scanCards();
    expect(spawnCount).toBe(1);
    expect(second.ok).toBe(true);
    expect(second.languageUsed).toBe('zh-Hans-CN');
    expect(seenCommands[1]).toMatchObject({ x: null, y: null, width: null, height: null });
    expect(second.ocrHash).not.toBe(first.ocrHash);

    service.dispose();
    expect(lastProc!.killed).toBe(true);
  });

  it('auto-restarts worker after unexpected crash', async () => {
    const catalog = new AugmentCatalog({ cachePath: '' });
    let spawnCount = 0;

    const service = new AugmentOcrService({
      getGameRect: () => ({ x: 0, y: 0, width: 1280, height: 720 }),
      catalog,
      spawnProcess: () => {
        spawnCount++;
        const thisSpawn = spawnCount;
        return new FakeWorkerProcess((line, p) => {
          if (!line.startsWith('{')) {
            p.emitStdoutJson({ ready: true, en: true, zh: true });
            return;
          }
          const cmd = JSON.parse(line) as Record<string, unknown>;
          if (cmd.quit) return;
          if (thisSpawn === 1) {
            p.emit('exit', 1, null);
            return;
          }
          p.emitStdoutJson({
            id: cmd.id,
            ok: true,
            cols: [
              { slot: 1, text: 'Card A', lang: 'en-US' },
              { slot: 2, text: 'Card B', lang: 'en-US' },
              { slot: 3, text: 'Card C', lang: 'en-US' },
            ],
          });
        }) as unknown as ChildProcessWithoutNullStreams;
      },
    });

    const failed = await service.scanCards();
    expect(failed.ok).toBe(false);

    const recovered = await service.scanCards();
    expect(recovered.ok).toBe(true);
    expect(spawnCount).toBe(2);
    expect(recovered.cards[0].rawText).toBe('Card A');

    service.dispose();
  });
});
