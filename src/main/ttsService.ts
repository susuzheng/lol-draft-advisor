import { createHash } from 'crypto';
import type {
  ITtsService,
  TtsSynthesizeOptions,
  TtsSynthesizeResult,
} from '../shared/coachTypes';

const DEFAULT_LANG = 'zh-CN';
const DEFAULT_MAX_CHUNK_CHARS = 160;
const DEFAULT_TIMEOUT_MS = 4000;
const DEFAULT_MAX_CACHE_ENTRIES = 40;
const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const PUNCTUATION_SPLIT_RE = /[^。！？；，,.;!?\n]+[。！？；，,.;!?]*|\n/g;

export interface TtsServiceOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxCacheEntries?: number;
  defaultLang?: string;
  userAgent?: string;
}

/**
 * Normalizes LoL telemetry notations and markdown into natural spoken Chinese
 * before chunking and sending to Google zh-CN TTS (e.g. "-3600g" -> "落后3600经济",
 * "1450g" -> "1450金币", "14:20" -> "14分20秒", "Lv.11" -> "11级").
 */
export function sanitizeTextForZhTts(text: string): string {
  if (!text) return '';
  let out = text.replace(/\r\n?/g, '\n');

  // Strip markdown emphasis/code/heading tokens before unit parsing
  out = out.replace(/```|``|`|\*\*|__|~~|#/g, '');
  // Replace arrows with natural clause pause
  out = out.replace(/\s*(?:→|⇒|->)\s*/g, '，');

  // Signed gold diffs first (-3600g / +2400g), supporting Unicode minus U+2212
  out = out.replace(/(?<![A-Za-z0-9])[-−]\s*(\d+(?:\.\d+)?)\s*[gG](?![A-Za-z])/g, '落后$1经济');
  out = out.replace(/(?<![A-Za-z0-9])\+\s*(\d+(?:\.\d+)?)\s*[gG](?![A-Za-z])/g, '领先$1经济');
  // Avoid doubled qualifiers if prompt already wrote "落后-3600g" / "领先+2400g"
  out = out.replace(/落后\s*落后/g, '落后').replace(/领先\s*领先/g, '领先');

  // Plain gold amounts (1450g -> 1450金币)
  out = out.replace(/(?<![A-Za-z0-9])(\d+(?:\.\d+)?)\s*[gG](?![A-Za-z])/g, '$1金币');

  // Match timestamps (14:20 -> 14分20秒, 03:05 -> 3分05秒)
  out = out.replace(/(?<![:\d])(\d{1,2}):([0-5]\d)(?![:\d])/g, (_full, min: string, sec: string) => {
    const mins = parseInt(min, 10);
    return `${mins}分${sec}秒`;
  });

  // Champion levels (Lv.11 / lv11 -> 11级)
  out = out.replace(/(?<![A-Za-z])[Ll][Vv]\.?\s*(\d{1,2})(?![A-Za-z\d])/g, '$1级');

  // Clean up redundant commas and whitespace
  out = out
    .replace(/[ \t]*，[ \t]*/g, '，')
    .replace(/，{2,}/g, '，')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n[ \t]+|[ \t]+\n/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .replace(/^，+|，+$/g, '')
    .trim();

  return out;
}

/**
 * Splits Chinese/bilingual text into ordered chunks <= maxChars,
 * preferring sentence/clause punctuation boundaries and hard-wrapping oversized runs.
 */
export function splitChineseSpeechChunks(
  text: string,
  maxChars = DEFAULT_MAX_CHUNK_CHARS,
): string[] {
  const limit = Number.isFinite(maxChars) && maxChars >= 1 ? Math.floor(maxChars) : DEFAULT_MAX_CHUNK_CHARS;
  const normalized = text.replace(/\r\n?/g, '\n').trim();
  if (!normalized) return [];

  const rawSegments = normalized.match(PUNCTUATION_SPLIT_RE) ?? [normalized];
  const segments: string[] = [];

  for (const seg of rawSegments) {
    if (seg === '\n') continue;
    const trimmed = seg.trim();
    if (!trimmed) continue;

    const chars = Array.from(trimmed);
    if (chars.length <= limit) {
      segments.push(trimmed);
      continue;
    }

    // Hard-wrap oversized punctuation-free segments; for spaced text, prefer breaking at whitespace.
    let offset = 0;
    while (offset < chars.length) {
      const remaining = chars.length - offset;
      if (remaining <= limit) {
        const tail = chars.slice(offset).join('').trim();
        if (tail) segments.push(tail);
        break;
      }

      let breakAt = offset + limit;
      let lastSpace = -1;
      for (let i = offset + limit - 1; i > offset + Math.floor(limit * 0.4); i--) {
        if (/\s/.test(chars[i])) {
          lastSpace = i;
          break;
        }
      }
      if (lastSpace > offset) {
        breakAt = lastSpace;
      }

      const slice = chars.slice(offset, breakAt).join('').trim();
      if (slice) segments.push(slice);
      offset = lastSpace > offset ? lastSpace + 1 : breakAt;
      while (offset < chars.length && /\s/.test(chars[offset])) {
        offset++;
      }
    }
  }

  const chunks: string[] = [];
  let current = '';
  let currentLen = 0;

  for (const seg of segments) {
    const segLen = Array.from(seg).length;
    if (!current) {
      current = seg;
      currentLen = segLen;
      continue;
    }

    // Avoid exceeding maxChars when packing adjacent segments
    const needsSpace = /[A-Za-z0-9]$/.test(current) && /^[A-Za-z0-9]/.test(seg);
    const extraLen = needsSpace ? 1 : 0;
    if (currentLen + extraLen + segLen <= limit) {
      current = needsSpace ? `${current} ${seg}` : `${current}${seg}`;
      currentLen += extraLen + segLen;
    } else {
      chunks.push(current);
      current = seg;
      currentLen = segLen;
    }
  }

  if (current) chunks.push(current);
  return chunks.filter((c) => c.trim().length > 0);
}

function buildTtsUrl(chunk: string, lang: string): string {
  return `https://translate.google.com/translate_tts?ie=UTF-8&tl=${encodeURIComponent(lang)}&client=tw-ob&q=${encodeURIComponent(chunk)}`;
}

function makeCacheKey(lang: string, chunk: string): string {
  return createHash('sha1').update(`${lang}\n${chunk}`, 'utf8').digest('hex');
}

function createAbortError(message = 'Aborted'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

export class TtsService implements ITtsService {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxCacheEntries: number;
  private readonly defaultLang: string;
  private readonly userAgent: string;
  private readonly cache = new Map<string, string>(); // insertion-ordered LRU (oldest first)

  constructor(options: TtsServiceOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxCacheEntries = Math.max(1, options.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES);
    this.defaultLang = options.defaultLang ?? DEFAULT_LANG;
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
  }

  getCacheSize(): number {
    return this.cache.size;
  }

  clearCache(): void {
    this.cache.clear();
  }

  async synthesize(opts: TtsSynthesizeOptions): Promise<TtsSynthesizeResult> {
    const startMs = Date.now();
    const lang = opts.lang?.trim() || this.defaultLang;
    const maxChunkChars = opts.maxChunkChars ?? DEFAULT_MAX_CHUNK_CHARS;
    const sanitized = sanitizeTextForZhTts(opts.text ?? '');
    const chunks = splitChineseSpeechChunks(sanitized, maxChunkChars);

    if (chunks.length === 0) {
      return {
        ok: true,
        chunksBase64: [],
        cachedHits: 0,
        elapsedMs: Date.now() - startMs,
      };
    }

    if (opts.signal?.aborted) {
      return {
        ok: false,
        chunksBase64: [],
        cachedHits: 0,
        elapsedMs: Date.now() - startMs,
        error: 'Aborted',
      };
    }

    let cachedHits = 0;
    const results: Array<string | null> = new Array(chunks.length).fill(null);
    const pending: Array<{ index: number; chunk: string; cacheKey: string }> = [];

    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      const cacheKey = makeCacheKey(lang, chunk);
      const hit = this.getFromCache(cacheKey);
      if (hit !== undefined) {
        cachedHits++;
        results[i] = hit;
      } else {
        pending.push({ index: i, chunk, cacheKey });
      }
    }

    if (pending.length === 0) {
      return {
        ok: true,
        chunksBase64: results as string[],
        cachedHits,
        elapsedMs: Date.now() - startMs,
      };
    }

    const batchAbort = new AbortController();
    const onCallerAbort = () => batchAbort.abort();
    opts.signal?.addEventListener('abort', onCallerAbort, { once: true });

    try {
      await Promise.all(
        pending.map(async ({ index, chunk, cacheKey }) => {
          const base64 = await this.fetchChunkBase64(chunk, lang, batchAbort.signal);
          this.setInCache(cacheKey, base64);
          results[index] = base64;
        }),
      );

      return {
        ok: true,
        chunksBase64: results as string[],
        cachedHits,
        elapsedMs: Date.now() - startMs,
      };
    } catch (err) {
      batchAbort.abort();
      const message = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        chunksBase64: [],
        cachedHits,
        elapsedMs: Date.now() - startMs,
        error: message,
      };
    } finally {
      opts.signal?.removeEventListener('abort', onCallerAbort);
    }
  }

  private getFromCache(key: string): string | undefined {
    const value = this.cache.get(key);
    if (value === undefined) return undefined;
    // Refresh recency (move to end)
    this.cache.delete(key);
    this.cache.set(key, value);
    return value;
  }

  private setInCache(key: string, value: string): void {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    } else if (this.cache.size >= this.maxCacheEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        this.cache.delete(oldestKey);
      }
    }
    this.cache.set(key, value);
  }

  private async fetchChunkBase64(
    chunk: string,
    lang: string,
    outerSignal: AbortSignal,
  ): Promise<string> {
    if (outerSignal.aborted) throw createAbortError();

    const controller = new AbortController();
    let timedOut = false;
    const onOuterAbort = () => controller.abort();
    outerSignal.addEventListener('abort', onOuterAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);

    try {
      const res = await this.fetchImpl(buildTtsUrl(chunk, lang), {
        method: 'GET',
        headers: {
          'User-Agent': this.userAgent,
          Accept: 'audio/mpeg,audio/*;q=0.9,*/*;q=0.5',
        },
        signal: controller.signal,
      });

      if (!res.ok) {
        throw new Error(`TTS HTTP ${res.status}`);
      }

      const arrayBuffer = await res.arrayBuffer();
      const buf = Buffer.from(arrayBuffer);
      if (buf.length === 0) {
        throw new Error('TTS returned empty audio payload');
      }

      return buf.toString('base64');
    } catch (err) {
      if (timedOut) {
        throw new Error(`TTS timeout after ${this.timeoutMs}ms`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
      outerSignal.removeEventListener('abort', onOuterAbort);
    }
  }
}
