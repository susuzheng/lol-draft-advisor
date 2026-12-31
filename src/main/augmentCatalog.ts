import * as fs from 'fs';
import * as path from 'path';
import type { AugmentCatalogEntry, IAugmentCatalog } from '../shared/coachTypes';

const DEFAULT_EN_URL = 'https://raw.communitydragon.org/latest/cdragon/arena/en_us.json';
const DEFAULT_ZH_URL = 'https://raw.communitydragon.org/latest/cdragon/arena/zh_cn.json';
const DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const DEFAULT_TIMEOUT_MS = 10_000;
const FAILED_RETRY_BACKOFF_MS = 60_000;
const MATCH_THRESHOLD = 0.55;

const RARITY_LABELS: Readonly<Record<number, string>> = {
  0: 'silver',
  1: 'gold',
  2: 'prismatic',
};

const TIER_HEADER_RE =
  /^(silver|gold|prismatic|augment|augments|choose an augment|白银|黄金|棱彩|白银阶|黄金阶|棱彩阶|强化符文|选择强化符文|海克斯强化)$/i;

interface RawCDragonAugment {
  id?: number | string;
  apiName?: string;
  name?: string;
  desc?: string;
  tooltip?: string;
  rarity?: number | string;
}

interface RawCDragonArenaFile {
  augments?: RawCDragonAugment[];
}

interface AugmentCatalogCacheFile {
  version: 1;
  updatedAt: number;
  entries: AugmentCatalogEntry[];
}

interface IndexedAugment {
  entry: AugmentCatalogEntry;
  enNorm: string;
  enCompact: string;
  enTokens: string[];
  zhNorm: string;
  zhCompact: string;
}

export interface AugmentCatalogOptions {
  cachePath?: string;
  ttlMs?: number;
  fetchImpl?: typeof fetch;
  enUrl?: string;
  zhUrl?: string;
  timeoutMs?: number;
  log?: (event: string, detail?: unknown) => void;
}

function resolveDefaultCachePath(): string | null {
  try {
    const { app } = require('electron') as typeof import('electron');
    if (app && typeof app.getPath === 'function') {
      return path.join(app.getPath('userData'), 'augment_catalog_cache.json');
    }
  } catch {
    // Running outside Electron (tests / CLI smoke script without cachePath)
  }
  return null;
}

/**
 * Strips CommunityDragon rich-text tags and collapses whitespace for clean OCR/LLM display.
 */
export function stripAugmentMarkup(raw: string | undefined): string {
  if (!raw) return '';
  return raw
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeText(raw: string): string {
  return raw
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function toCompact(norm: string): string {
  return norm.replace(/\s+/g, '');
}

function hasCjk(text: string): boolean {
  return /[\u3400-\u9fff]/.test(text);
}

function collapseCjkSpaces(text: string): string {
  return text.replace(/([\u3400-\u9fff])[ \t]+(?=[\u3400-\u9fff])/g, '$1');
}

function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const del = prev[j] + 1;
      const ins = curr[j - 1] + 1;
      const sub = prev[j - 1] + cost;
      curr[j] = del < ins ? (del < sub ? del : sub) : ins < sub ? ins : sub;
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n];
}

function similarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  const minLen = Math.min(a.length, b.length);
  if (minLen / maxLen < 0.35) return 0;
  return Math.max(0, 1 - levenshteinDistance(a, b) / maxLen);
}

function tokenJaccard(aTokens: string[], bTokens: string[]): number {
  if (aTokens.length === 0 || bTokens.length === 0) return 0;
  const setA = new Set(aTokens);
  const setB = new Set(bTokens);
  let intersection = 0;
  for (const t of setA) {
    if (setB.has(t)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

function fuzzyTokenScore(candTokens: string[], nameTokens: string[]): number {
  if (candTokens.length === 0 || nameTokens.length === 0) return 0;
  // Require token counts to be close enough to avoid matching "Dash" inside "Dash of Chaos Pro"
  const ratio = Math.min(candTokens.length, nameTokens.length) / Math.max(candTokens.length, nameTokens.length);
  if (ratio < 0.5) return 0;

  let total = 0;
  for (const nt of nameTokens) {
    let best = 0;
    for (const ct of candTokens) {
      const s = similarity(nt, ct);
      if (s > best) best = s;
    }
    total += best;
  }
  const avg = total / nameTokens.length;
  return avg * (0.65 + 0.35 * ratio);
}

function containsWholeWords(haystack: string, needle: string): boolean {
  if (!haystack || !needle) return false;
  const paddedHay = ` ${haystack} `;
  const paddedNeedle = ` ${needle} `;
  return paddedHay.includes(paddedNeedle);
}

function scoreNameCandidate(
  nameNorm: string,
  nameCompact: string,
  nameTokens: string[],
  candNorm: string,
  candCompact: string,
  candTokens: string[],
  isChinese: boolean,
  isTitleLine: boolean,
): number {
  if (!nameCompact || !candCompact) return 0;

  // 1. Exact normalized match
  if (candNorm === nameNorm || candCompact === nameCompact) {
    return 1.0;
  }

  let best = 0;

  // 2. Edit-distance similarity on title lines (handles OCR typos like Jewe1ed Gaunt1et)
  if (isTitleLine) {
    const charSim = similarity(candCompact, nameCompact);
    if (charSim >= 0.55) {
      best = Math.max(best, Math.min(0.98, charSim * 0.96));
    }

    // 3. Token Jaccard & fuzzy token match for English multi-word names
    if (!isChinese && nameTokens.length >= 2 && candTokens.length >= 1) {
      const jacc = tokenJaccard(candTokens, nameTokens);
      if (jacc > 0) {
        best = Math.max(best, jacc * 0.94);
      }
      const fuzzy = fuzzyTokenScore(candTokens, nameTokens);
      if (fuzzy > 0) {
        best = Math.max(best, fuzzy * 0.92);
      }
    }
  }

  // 4. Substring containment (strict coverage guards so brand-new augments don't false-match)
  if (isChinese) {
    if (nameCompact.length >= 2 && candCompact.includes(nameCompact)) {
      const coverage = nameCompact.length / candCompact.length;
      if (isTitleLine) {
        if (coverage >= 0.55) {
          best = Math.max(best, Math.min(0.96, 0.72 + coverage * 0.24));
        } else if (candCompact.startsWith(nameCompact) && nameCompact.length >= 4 && candCompact.length > nameCompact.length + 8) {
          // Single-line OCR where title + description merged together
          best = Math.max(best, 0.84);
        }
      } else if (nameCompact.length >= 4 && coverage >= 0.5) {
        best = Math.max(best, 0.72);
      }
    }
  } else {
    const wholeWord = containsWholeWords(candNorm, nameNorm);
    const compactSub = nameCompact.length >= 6 && candCompact.includes(nameCompact);
    if (wholeWord || compactSub) {
      const coverage = nameCompact.length / candCompact.length;
      if (isTitleLine) {
        if (coverage >= 0.55) {
          best = Math.max(best, Math.min(0.96, 0.72 + coverage * 0.24));
        } else if (
          nameTokens.length >= 2 &&
          nameCompact.length >= 8 &&
          candNorm.startsWith(nameNorm) &&
          candCompact.length > nameCompact.length + 12
        ) {
          // Single-line OCR where title + description got flattened onto one line
          best = Math.max(best, 0.84);
        }
      } else if (nameTokens.length >= 2 && nameCompact.length >= 10 && coverage >= 0.45) {
        best = Math.max(best, 0.74);
      }
    }
  }

  return best;
}

function mapRarity(raw: number | string | undefined): string | undefined {
  if (typeof raw === 'number' && raw in RARITY_LABELS) {
    return RARITY_LABELS[raw];
  }
  if (typeof raw === 'string' && raw.trim()) {
    const asNum = Number(raw);
    if (Number.isInteger(asNum) && asNum in RARITY_LABELS) {
      return RARITY_LABELS[asNum];
    }
    return raw.trim().toLowerCase();
  }
  return undefined;
}

export class AugmentCatalog implements IAugmentCatalog {
  private readonly cachePath: string | null;
  private readonly ttlMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly enUrl: string;
  private readonly zhUrl: string;
  private readonly timeoutMs: number;
  private readonly log?: (event: string, detail?: unknown) => void;

  private indexed: IndexedAugment[] = [];
  private loadedAt = 0;
  private lastFailedAt = 0;
  private inFlight: Promise<void> | null = null;

  constructor(options: AugmentCatalogOptions = {}) {
    this.cachePath = options.cachePath !== undefined ? options.cachePath : resolveDefaultCachePath();
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.enUrl = options.enUrl ?? DEFAULT_EN_URL;
    this.zhUrl = options.zhUrl ?? DEFAULT_ZH_URL;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.log = options.log;
  }

  size(): number {
    return this.indexed.length;
  }

  /**
   * Populates catalog entries directly (primarily useful for tests or pre-seeded offline usage).
   */
  seedEntries(entries: AugmentCatalogEntry[], updatedAt = Date.now()): void {
    this.setEntries(entries, updatedAt);
  }

  async ensureLoaded(): Promise<void> {
    const now = Date.now();
    if (this.indexed.length > 0 && now - this.loadedAt < this.ttlMs) {
      return;
    }

    if (this.inFlight) {
      return this.inFlight;
    }

    // Attempt disk cache first
    if (this.indexed.length === 0) {
      const cached = this.readCacheFile();
      if (cached && cached.entries.length > 0) {
        this.setEntries(cached.entries, cached.updatedAt);
        if (now - cached.updatedAt < this.ttlMs) {
          return;
        }
      }
    }

    if (this.lastFailedAt > 0 && now - this.lastFailedAt < FAILED_RETRY_BACKOFF_MS) {
      return;
    }

    this.inFlight = this.refreshFromRemote()
      .catch((err) => {
        this.lastFailedAt = Date.now();
        this.log?.('augment-catalog-refresh-failed', err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        this.inFlight = null;
      });

    return this.inFlight;
  }

  matchCardText(rawText: string): { entry: AugmentCatalogEntry | null; confidence: number } {
    if (!rawText || this.indexed.length === 0) {
      return { entry: null, confidence: 0 };
    }

    const cleaned = collapseCjkSpaces(rawText.replace(/\r\n?/g, '\n'));
    const rawLines = cleaned
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    if (rawLines.length === 0) {
      return { entry: null, confidence: 0 };
    }

    const contentLines = rawLines.filter((l) => {
      const norm = normalizeText(l);
      return norm.length > 0 && !TIER_HEADER_RE.test(norm);
    });

    const candidates: Array<{
      norm: string;
      compact: string;
      tokens: string[];
      isTitleLine: boolean;
    }> = [];

    const addCandidate = (text: string, isTitleLine: boolean) => {
      const norm = normalizeText(text);
      const compact = toCompact(norm);
      if (!compact) return;
      candidates.push({
        norm,
        compact,
        tokens: norm.split(' ').filter(Boolean),
        isTitleLine,
      });
    };

    if (contentLines.length >= 1) {
      addCandidate(contentLines[0], true);
    }
    if (contentLines.length >= 2) {
      addCandidate(`${contentLines[0]} ${contentLines[1]}`, true);
      // Sometimes the card title sits on line 2 after an icon/OCR artifact on line 1
      if (contentLines[0].length <= 6) {
        addCandidate(contentLines[1], true);
      }
    }
    const fullText = contentLines.join(' ');
    const fullNorm = normalizeText(fullText);
    const fullCompact = toCompact(fullNorm);
    if (fullCompact && !candidates.some((c) => c.compact === fullCompact)) {
      addCandidate(fullText, contentLines.length === 1);
    }

    let bestEntry: AugmentCatalogEntry | null = null;
    let bestScore = 0;

    for (const item of this.indexed) {
      let itemBest = 0;
      for (const cand of candidates) {
        const candIsCjk = hasCjk(cand.compact);
        if (item.enCompact) {
          const sEn = scoreNameCandidate(
            item.enNorm,
            item.enCompact,
            item.enTokens,
            cand.norm,
            cand.compact,
            cand.tokens,
            false,
            cand.isTitleLine,
          );
          if (sEn > itemBest) itemBest = sEn;
        }
        if (item.zhCompact && (candIsCjk || !item.enCompact)) {
          const sZh = scoreNameCandidate(
            item.zhNorm,
            item.zhCompact,
            [],
            cand.norm,
            cand.compact,
            cand.tokens,
            true,
            cand.isTitleLine,
          );
          if (sZh > itemBest) itemBest = sZh;
        }
      }

      if (itemBest > bestScore) {
        bestScore = itemBest;
        bestEntry = item.entry;
      }
    }

    if (!bestEntry || bestScore < MATCH_THRESHOLD) {
      return { entry: null, confidence: 0 };
    }

    return {
      entry: bestEntry,
      confidence: Math.round(Math.min(1, bestScore) * 1000) / 1000,
    };
  }

  private setEntries(entries: AugmentCatalogEntry[], updatedAt: number): void {
    this.indexed = entries.map((entry) => {
      const enNorm = normalizeText(entry.nameEn);
      const zhNorm = entry.nameZh ? normalizeText(collapseCjkSpaces(entry.nameZh)) : '';
      return {
        entry,
        enNorm,
        enCompact: toCompact(enNorm),
        enTokens: enNorm.split(' ').filter(Boolean),
        zhNorm,
        zhCompact: toCompact(zhNorm),
      };
    });
    this.loadedAt = updatedAt;
  }

  private readCacheFile(): AugmentCatalogCacheFile | null {
    if (!this.cachePath) return null;
    try {
      if (!fs.existsSync(this.cachePath)) return null;
      const raw = JSON.parse(fs.readFileSync(this.cachePath, 'utf8')) as Partial<AugmentCatalogCacheFile>;
      if (!Array.isArray(raw.entries) || typeof raw.updatedAt !== 'number') return null;
      const valid = raw.entries.filter(
        (e): e is AugmentCatalogEntry =>
          Boolean(e && typeof e.id === 'string' && typeof e.nameEn === 'string'),
      );
      return { version: 1, updatedAt: raw.updatedAt, entries: valid };
    } catch (err) {
      this.log?.('augment-catalog-cache-read-failed', err instanceof Error ? err.message : String(err));
      return null;
    }
  }

  private writeCacheFile(entries: AugmentCatalogEntry[], updatedAt: number): void {
    if (!this.cachePath) return;
    try {
      const dir = path.dirname(this.cachePath);
      fs.mkdirSync(dir, { recursive: true });
      const payload: AugmentCatalogCacheFile = { version: 1, updatedAt, entries };
      const json = JSON.stringify(payload);
      const tmpPath = `${this.cachePath}.tmp`;
      try {
        fs.writeFileSync(tmpPath, json, 'utf8');
        fs.renameSync(tmpPath, this.cachePath);
      } catch {
        fs.writeFileSync(this.cachePath, json, 'utf8');
        try {
          if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch {
          // ignore cleanup failure
        }
      }
    } catch (err) {
      this.log?.('augment-catalog-cache-write-failed', err instanceof Error ? err.message : String(err));
    }
  }

  private async fetchJson(url: string): Promise<RawCDragonArenaFile> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(url, { method: 'GET', signal: controller.signal });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} fetching ${url}`);
      }
      return (await res.json()) as RawCDragonArenaFile;
    } finally {
      clearTimeout(timer);
    }
  }

  private async refreshFromRemote(): Promise<void> {
    const [enRes, zhRes] = await Promise.allSettled([
      this.fetchJson(this.enUrl),
      this.fetchJson(this.zhUrl),
    ]);

    if (enRes.status !== 'fulfilled' && zhRes.status !== 'fulfilled') {
      throw new Error(
        `Both EN and ZH CDragon fetches failed: ${String(enRes.reason)}; ${String(zhRes.reason)}`,
      );
    }

    const enAugs =
      enRes.status === 'fulfilled' && Array.isArray(enRes.value?.augments)
        ? enRes.value.augments
        : [];
    const zhAugs =
      zhRes.status === 'fulfilled' && Array.isArray(zhRes.value?.augments)
        ? zhRes.value.augments
        : [];

    const byKey = new Map<string, AugmentCatalogEntry>();

    for (const raw of enAugs) {
      const apiName = typeof raw.apiName === 'string' && raw.apiName.trim() ? raw.apiName.trim() : '';
      const id = raw.id !== undefined ? String(raw.id) : apiName;
      const key = apiName || id;
      const nameEn = typeof raw.name === 'string' ? raw.name.trim() : '';
      if (!key || !nameEn) continue;
      byKey.set(key, {
        id: id || key,
        apiName: apiName || id,
        nameEn,
        descEn: stripAugmentMarkup(raw.desc || raw.tooltip),
        rarity: mapRarity(raw.rarity),
      });
    }

    for (const raw of zhAugs) {
      const apiName = typeof raw.apiName === 'string' && raw.apiName.trim() ? raw.apiName.trim() : '';
      const id = raw.id !== undefined ? String(raw.id) : apiName;
      const key = apiName || id;
      const nameZh = typeof raw.name === 'string' ? raw.name.trim() : '';
      if (!key || !nameZh) continue;
      const existing = byKey.get(key);
      if (existing) {
        existing.nameZh = nameZh;
        existing.descZh = stripAugmentMarkup(raw.desc || raw.tooltip);
        if (!existing.rarity) existing.rarity = mapRarity(raw.rarity);
      } else {
        byKey.set(key, {
          id: id || key,
          apiName: apiName || id,
          nameEn: nameZh,
          nameZh,
          descEn: '',
          descZh: stripAugmentMarkup(raw.desc || raw.tooltip),
          rarity: mapRarity(raw.rarity),
        });
      }
    }

    const entries = Array.from(byKey.values());
    if (entries.length === 0) {
      throw new Error('CDragon augment response contained 0 usable entries');
    }

    const now = Date.now();
    this.setEntries(entries, now);
    this.lastFailedAt = 0;
    this.writeCacheFile(entries, now);
    this.log?.('augment-catalog-loaded', { count: entries.length, hasEn: enAugs.length > 0, hasZh: zhAugs.length > 0 });
  }
}
