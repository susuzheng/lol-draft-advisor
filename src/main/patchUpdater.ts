import {
  ALL_ROLES,
  AramChampStats,
  ArenaChampStats,
  BotChampStats,
  MatchupRecord,
  PatchChampionInfo,
  PatchRegion,
  PatchSnapshot,
  Role,
  RoleChampStats,
  SupChampStats,
  SynergyRecord,
} from '../shared/types';
import { BOT_PROFILES, CHAMP_SHORTHAND_ALIASES } from '../shared/championTags';

const DDRAGON_BASE = 'https://ddragon.leagueoflegends.com';
const MERAKI_RATES_URL = 'https://cdn.merakianalytics.com/riot/lol/resources/latest/en-US/championrates.json';
const OPGG_BASE = 'https://lol-api-champion.op.gg/api';

interface RoleFetchConfig {
  role: Role;
  opggPos: string; // position name in OP.GG summary payload
  opggSlug: string; // URL path segment on OP.GG
  minGlobalPlay: number;
  minNaPlay: number;
  minRoleRate: number;
  defaultSpells: number[];
}

const ROLE_CONFIGS: RoleFetchConfig[] = [
  { role: 'TOP', opggPos: 'TOP', opggSlug: 'top', minGlobalPlay: 500, minNaPlay: 150, minRoleRate: 0.5, defaultSpells: [4, 12] },
  { role: 'JUNGLE', opggPos: 'JUNGLE', opggSlug: 'jungle', minGlobalPlay: 500, minNaPlay: 150, minRoleRate: 0.5, defaultSpells: [4, 11] },
  { role: 'MIDDLE', opggPos: 'MID', opggSlug: 'mid', minGlobalPlay: 500, minNaPlay: 150, minRoleRate: 0.5, defaultSpells: [4, 14] },
  { role: 'BOTTOM', opggPos: 'ADC', opggSlug: 'adc', minGlobalPlay: 500, minNaPlay: 150, minRoleRate: 0.5, defaultSpells: [4, 21] },
  { role: 'UTILITY', opggPos: 'SUPPORT', opggSlug: 'support', minGlobalPlay: 1000, minNaPlay: 200, minRoleRate: 0.5, defaultSpells: [4, 14] },
];

const BIDIRECTIONAL_SYNERGY_PAIRS: Array<[Role, Role]> = [
  ['BOTTOM', 'UTILITY'],
  ['JUNGLE', 'MIDDLE'],
  ['JUNGLE', 'TOP'],
  ['JUNGLE', 'BOTTOM'],
  ['JUNGLE', 'UTILITY'],
];

interface DDragonChampEntry {
  key: string; // numeric string e.g. "222"
  id: string;  // alias key e.g. "Jinx"
  name: string;
  title: string;
  tags: string[];
}

interface DDragonChampJson {
  data: Record<string, DDragonChampEntry>;
}

interface OpggPositionEntry {
  name: string;
  stats: {
    play: number;
    win_rate: number;
    pick_rate: number;
    role_rate: number;
    ban_rate: number;
    tier_data?: {
      tier?: number;
      rank?: number;
      rank_prev?: number;
      rank_prev_patch?: number;
    };
  };
}

interface OpggChampSummary {
  id: number;
  positions?: OpggPositionEntry[];
  average_stats?: {
    play?: number;
    win_rate?: number;
    tier?: number;
    rank?: number;
  };
}

interface OpggDetailResponse {
  data?: {
    summary?: OpggChampSummary;
    counters?: Array<{ champion_id: number; play: number; win: number }>;
    summoner_spells?: Array<{ ids: number[]; play: number; win: number }>;
  };
}

interface OpggSynergyResponse {
  data?: Array<{
    champion_id: number;
    position: string;
    synergy_champion_id: number;
    synergy_position: string;
    play: number;
    win: number;
  }>;
}

interface OpggAramChampSummary {
  id: number;
  is_rip?: boolean;
  average_stats?: {
    play?: number;
    win_rate?: number;
    pick_rate?: number;
    kda?: number;
    tier?: number;
    rank?: number;
    tier_data?: {
      tier?: number;
      rank?: number;
      rank_prev?: number;
      rank_prev_patch?: number;
    };
  } | null;
}

interface OpggArenaChampSummary {
  id: number;
  is_rip?: boolean;
  average_stats?: {
    win?: number;
    play?: number;
    total_place?: number;
    first_place?: number;
    pick_rate?: number;
    ban_rate?: number;
    tier?: number;
    rank?: number;
    tier_data?: {
      tier?: number;
      rank?: number;
      rank_prev?: number;
      rank_prev_patch?: number;
    };
  } | null;
}

interface OpggArenaSynergyResponse {
  data?: Array<{
    champion_id: number;
    play: number;
    win: number;
    total_place: number;
    first_place: number;
  }>;
}

async function fetchJson<T>(url: string, timeoutMs = 10000, retries = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'lol-bot-advisor/0.2 (personal desktop helper)',
          Accept: 'application/json',
        },
      });
      if (res.status === 429 || res.status >= 500) {
        throw new Error(`HTTP ${res.status} for ${url}`);
      }
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status} for ${url}`);
        (err as { noRetry?: boolean }).noRetry = true;
        throw err;
      }
      return (await res.json()) as T;
    } catch (err) {
      lastError = err;
      if ((err as { noRetry?: boolean })?.noRetry) {
        throw err;
      }
      if (attempt < retries) {
        const is429 = err instanceof Error && err.message.includes('HTTP 429');
        await new Promise((r) => setTimeout(r, (is429 ? 900 : 350) * (attempt + 1)));
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}

async function runPool<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

function emptyRoleRates(): Record<Role, number> {
  return { TOP: 0, JUNGLE: 0, MIDDLE: 0, BOTTOM: 0, UTILITY: 0 };
}

function emptyRoleChampionIds(): Record<Role, number[]> {
  return { TOP: [], JUNGLE: [], MIDDLE: [], BOTTOM: [], UTILITY: [] };
}

function normalizeRoleName(name: string): Role | null {
  const u = name.toUpperCase();
  if (u === 'TOP') return 'TOP';
  if (u === 'JUNGLE') return 'JUNGLE';
  if (u === 'MID' || u === 'MIDDLE') return 'MIDDLE';
  if (u === 'ADC' || u === 'BOTTOM' || u === 'BOT') return 'BOTTOM';
  if (u === 'SUPPORT' || u === 'UTILITY' || u === 'SUP') return 'UTILITY';
  return null;
}

function mergeSynergyEntry(
  map: Record<number, SynergyRecord>,
  partnerId: number,
  play: number,
  win: number,
  position: string,
): void {
  const prev = map[partnerId];
  if (!prev || play > prev.play) {
    map[partnerId] = { play, win, position };
  }
}

export interface BuildPatchOptions {
  region?: PatchRegion;
  tier?: string;
  concurrency?: number;
  onProgress?: (msg: string) => void;
}

export async function fetchAndBuildPatchSnapshot(options: BuildPatchOptions = {}): Promise<PatchSnapshot> {
  const region = options.region ?? 'na';
  const tier = options.tier ?? 'emerald_plus';
  const concurrency = options.concurrency ?? 10;
  const log = options.onProgress ?? (() => {});

  log('Fetching Data Dragon versions...');
  const versions = await fetchJson<string[]>(`${DDRAGON_BASE}/api/versions.json`, 10000, 2);
  const ddVersion = versions[0];
  const shortPatch = ddVersion.split('.').slice(0, 2).join('.');

  log(`Fetching DDragon ${ddVersion} (en_US + zh_CN) and Meraki role rates...`);
  const [enData, zhData, merakiRaw, opggNaRaw, opggGlobalRaw] = await Promise.all([
    fetchJson<DDragonChampJson>(`${DDRAGON_BASE}/cdn/${ddVersion}/data/en_US/champion.json`, 12000, 2),
    fetchJson<DDragonChampJson>(`${DDRAGON_BASE}/cdn/${ddVersion}/data/zh_CN/champion.json`, 12000, 2),
    fetchJson<{ data: Record<string, Record<string, { playRate: number }>> }>(MERAKI_RATES_URL, 12000, 1).catch(
      () => ({ data: {} as Record<string, Record<string, { playRate: number }>> }),
    ),
    fetchJson<{ data: OpggChampSummary[] }>(`${OPGG_BASE}/${region}/champions/ranked?tier=${tier}`, 12000, 2),
    fetchJson<{ data: OpggChampSummary[] }>(`${OPGG_BASE}/global/champions/ranked?tier=${tier}`, 12000, 2),
  ]);

  const champions: Record<number, PatchChampionInfo> = {};
  const zhById = new Map<string, DDragonChampEntry>();
  for (const entry of Object.values(zhData.data)) {
    zhById.set(entry.key, entry);
  }

  const naById = new Map<number, OpggChampSummary>();
  for (const c of opggNaRaw.data ?? []) naById.set(c.id, c);

  const globalById = new Map<number, OpggChampSummary>();
  for (const c of opggGlobalRaw.data ?? []) globalById.set(c.id, c);

  for (const en of Object.values(enData.data)) {
    const id = Number(en.key);
    const zh = zhById.get(en.key);
    const aliases = new Set<string>([
      en.id.toLowerCase(),
      en.name.toLowerCase(),
      en.name.replace(/[^a-zA-Z0-9]/g, '').toLowerCase(),
    ]);
    if (zh) {
      aliases.add(zh.name.toLowerCase());
      aliases.add(zh.title.toLowerCase());
    }
    const extra = CHAMP_SHORTHAND_ALIASES[en.id];
    if (extra) {
      for (const a of extra) aliases.add(a.toLowerCase());
    }

    const rates = emptyRoleRates();
    const merakiEntry = merakiRaw.data?.[en.key];
    if (merakiEntry) {
      for (const [rKey, rVal] of Object.entries(merakiEntry)) {
        const nr = normalizeRoleName(rKey);
        if (nr && typeof rVal?.playRate === 'number') {
          rates[nr] = rVal.playRate;
        }
      }
    }

    // Supplement role rates from OP.GG Global when Meraki has all zeros or lags behind new champions
    const gEntry = globalById.get(id);
    if (gEntry?.positions && gEntry.positions.length > 0) {
      const merakiSum = Object.values(rates).reduce((a, b) => a + b, 0);
      if (merakiSum < 0.01) {
        for (const p of gEntry.positions) {
          const nr = normalizeRoleName(p.name);
          if (nr) {
            rates[nr] = Number(((p.stats.role_rate || 0) * 100).toFixed(2));
          }
        }
      }
    }

    champions[id] = {
      id,
      key: en.id,
      enName: en.name,
      zhName: zh?.name ?? en.name,
      zhTitle: zh?.title ?? '',
      iconUrl: `${DDRAGON_BASE}/cdn/${ddVersion}/img/champion/${en.id}.png`,
      tags: en.tags ?? [],
      aliases: Array.from(aliases),
      roleRates: rates,
      roleStats: {},
    };
  }

  // Collect candidate champion IDs for all 5 roles
  const candidateSets: Record<Role, Set<number>> = {
    TOP: new Set<number>(),
    JUNGLE: new Set<number>(),
    MIDDLE: new Set<number>(),
    BOTTOM: new Set<number>(),
    UTILITY: new Set<number>(),
  };

  for (const idStr of Object.keys(champions)) {
    const id = Number(idStr);
    const champ = champions[id];
    const g = globalById.get(id);
    const n = naById.get(id);

    for (const cfg of ROLE_CONFIGS) {
      const gPos = g?.positions?.find((p) => p.name.toUpperCase() === cfg.opggPos);
      const nPos = n?.positions?.find((p) => p.name.toUpperCase() === cfg.opggPos);
      if (
        (gPos && gPos.stats.play >= cfg.minGlobalPlay) ||
        (nPos && nPos.stats.play >= cfg.minNaPlay) ||
        champ.roleRates[cfg.role] >= cfg.minRoleRate
      ) {
        candidateSets[cfg.role].add(id);
      }
    }
  }

  const tasks: Array<{ role: Role; cfg: RoleFetchConfig; id: number }> = [];
  for (const cfg of ROLE_CONFIGS) {
    const ids = Array.from(candidateSets[cfg.role]).sort((a, b) => a - b);
    for (const id of ids) {
      tasks.push({ role: cfg.role, cfg, id });
    }
  }

  const summaryCounts = ROLE_CONFIGS.map((c) => `${c.role}:${candidateSets[c.role].size}`).join(' ');
  log(`Identified pools (${summaryCounts}) = ${tasks.length} role-champion entries. Fetching matchups & synergies...`);

  // Track raw OP.GG synergies with normalized partner role for clean bidirectional merging
  const rawSynergies: Array<{
    fromRole: Role;
    fromId: number;
    toRole: Role | null;
    toId: number;
    play: number;
    win: number;
    rawPosition: string;
  }> = [];

  let doneCount = 0;
  let rateLimitHits = 0;

  await runPool(tasks, concurrency, async ({ role, cfg, id }) => {
    const champ = champions[id];
    const naPos = naById.get(id)?.positions?.find((p) => p.name.toUpperCase() === cfg.opggPos);
    const gPos = globalById.get(id)?.positions?.find((p) => p.name.toUpperCase() === cfg.opggPos);
    const primaryPos = naPos && naPos.stats.play >= 200 ? naPos : gPos ?? naPos;

    if (!primaryPos && !champ.roleRates[role]) {
      doneCount++;
      return;
    }

    const counters: Record<number, MatchupRecord> = {};
    const synergies: Record<number, SynergyRecord> = {};
    let summonerSpells: number[] = [...cfg.defaultSpells];

    try {
      const detail = await fetchJson<OpggDetailResponse>(
        `${OPGG_BASE}/global/champions/ranked/${id}/${cfg.opggSlug}?tier=${tier}`,
        10000,
        2,
      );
      for (const c of detail.data?.counters ?? []) {
        counters[c.champion_id] = { play: c.play, win: c.win };
      }
      const topSpell = detail.data?.summoner_spells?.[0];
      if (topSpell?.ids?.length) {
        summonerSpells = role === 'JUNGLE' && !topSpell.ids.includes(11) ? [topSpell.ids[0], 11] : topSpell.ids;
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('HTTP 429')) rateLimitHits++;
    }

    try {
      const syn = await fetchJson<OpggSynergyResponse>(
        `${OPGG_BASE}/global/champions/ranked/${id}/${cfg.opggSlug}/synergies?tier=${tier}`,
        10000,
        2,
      );
      for (const s of syn.data ?? []) {
        const synPos = normalizeRoleName(s.synergy_position);
        const keepPos =
          s.synergy_position === 'ALL' ||
          synPos !== null;
        if (!keepPos) continue;
        // Store in the champion's own role map
        mergeSynergyEntry(synergies, s.synergy_champion_id, s.play, s.win, s.synergy_position);
        rawSynergies.push({
          fromRole: role,
          fromId: id,
          toRole: synPos,
          toId: s.synergy_champion_id,
          play: s.play,
          win: s.win,
          rawPosition: cfg.opggPos,
        });
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('HTTP 429')) rateLimitHits++;
    }

    const tierData = primaryPos?.stats.tier_data ?? gPos?.stats.tier_data;
    const rank = tierData?.rank ?? 99;
    const rankPrevPatch = tierData?.rank_prev_patch ?? rank;

    let isApc: boolean | undefined;
    if (role === 'BOTTOM') {
      const profile = BOT_PROFILES[champ.key];
      isApc =
        Boolean(profile?.isApc) ||
        profile?.damageType === 'AP' ||
        (!profile && champ.tags.includes('Mage') && !champ.tags.includes('Marksman'));
    }

    const roleStat: RoleChampStats = {
      play: naPos?.stats.play ?? gPos?.stats.play ?? 0,
      winRate: Number((primaryPos?.stats.win_rate ?? 0.5).toFixed(4)),
      pickRate: Number((primaryPos?.stats.pick_rate ?? 0).toFixed(4)),
      banRate: Number((primaryPos?.stats.ban_rate ?? 0).toFixed(4)),
      tier: tierData?.tier ?? 3,
      rank,
      rankPrevPatch,
      rankDelta: rankPrevPatch - rank, // positive = climbed ranks this patch
      ...(role === 'BOTTOM' ? { isApc } : {}),
      counters,
      synergies,
      summonerSpells,
    };

    if (!champ.roleStats) champ.roleStats = {};
    champ.roleStats[role] = roleStat;

    doneCount++;
    if (doneCount % 30 === 0 || doneCount === tasks.length) {
      log(`5-role fetch progress: ${doneCount}/${tasks.length}${rateLimitHits ? ` (429 retries: ${rateLimitHits})` : ''}`);
    }
  });

  // Bidirectional synergy merge for key role pairs (BOTTOM↔UTILITY, JUNGLE↔MIDDLE, JUNGLE↔TOP, JUNGLE↔BOT/SUP)
  const pairAllowed = new Set<string>();
  for (const [a, b] of BIDIRECTIONAL_SYNERGY_PAIRS) {
    pairAllowed.add(`${a}|${b}`);
    pairAllowed.add(`${b}|${a}`);
  }

  let mergedCount = 0;
  for (const entry of rawSynergies) {
    if (!entry.toRole) continue;
    if (!pairAllowed.has(`${entry.fromRole}|${entry.toRole}`)) continue;
    const partnerStats = champions[entry.toId]?.roleStats?.[entry.toRole];
    if (!partnerStats) continue;
    const prev = partnerStats.synergies[entry.fromId];
    if (!prev || entry.play > prev.play) {
      partnerStats.synergies[entry.fromId] = {
        play: entry.play,
        win: entry.win,
        position: entry.rawPosition,
      };
      mergedCount++;
    }
  }
  log(`Merged ${mergedCount} bidirectional cross-role synergy entries.`);

  // Populate roleChampionIds and backwards-compatible Bot/Sup fields
  const roleChampionIds = emptyRoleChampionIds();
  for (const role of ALL_ROLES) {
    roleChampionIds[role] = Array.from(candidateSets[role])
      .filter((id) => Boolean(champions[id]?.roleStats?.[role]))
      .sort((a, b) => a - b);
  }

  for (const id of roleChampionIds.BOTTOM) {
    const champ = champions[id];
    const rs = champ.roleStats!.BOTTOM!;
    const botStats: BotChampStats = {
      play: rs.play,
      winRate: rs.winRate,
      pickRate: rs.pickRate,
      banRate: rs.banRate,
      tier: rs.tier,
      rank: rs.rank,
      rankPrevPatch: rs.rankPrevPatch,
      rankDelta: rs.rankDelta,
      isApc: Boolean(rs.isApc),
      counters: rs.counters,
      synergies: rs.synergies,
      summonerSpells: rs.summonerSpells,
    };
    champ.adcStats = botStats;
  }

  for (const id of roleChampionIds.UTILITY) {
    const champ = champions[id];
    const rs = champ.roleStats!.UTILITY!;
    const supStats: SupChampStats = {
      play: rs.play,
      winRate: rs.winRate,
      tier: rs.tier,
      rank: rs.rank,
      counters: rs.counters,
    };
    champ.supStats = supStats;
  }

  const finalBotIds = roleChampionIds.BOTTOM;
  const finalSupIds = roleChampionIds.UTILITY;

  const movers = finalBotIds
    .map((id) => ({ id, rankDelta: champions[id].adcStats?.rankDelta ?? 0 }))
    .filter((m) => m.rankDelta !== 0);

  const rising = [...movers].filter((m) => m.rankDelta > 0).sort((a, b) => b.rankDelta - a.rankDelta).slice(0, 5);
  const falling = [...movers].filter((m) => m.rankDelta < 0).sort((a, b) => a.rankDelta - b.rankDelta).slice(0, 5);

  // Fetch ARAM stats (prefer selected region when play >= 300, else Global)
  log(`Fetching ARAM stats (${region.toUpperCase()} + Global)...`);
  const [aramNaRaw, aramGlobalRaw, arenaGlobalRaw] = await Promise.all([
    region === 'global'
      ? Promise.resolve<{ data: OpggAramChampSummary[] }>({ data: [] })
      : fetchJson<{ data: OpggAramChampSummary[] }>(`${OPGG_BASE}/${region}/champions/aram`, 12000, 2).catch(
          (err) => {
            log(`ARAM ${region.toUpperCase()} fetch skipped: ${err instanceof Error ? err.message : String(err)}`);
            return { data: [] as OpggAramChampSummary[] };
          },
        ),
    fetchJson<{ data: OpggAramChampSummary[] }>(`${OPGG_BASE}/global/champions/aram`, 12000, 2).catch(
      (err) => {
        log(`ARAM Global fetch skipped: ${err instanceof Error ? err.message : String(err)}`);
        return { data: [] as OpggAramChampSummary[] };
      },
    ),
    fetchJson<{ data: OpggArenaChampSummary[] }>(`${OPGG_BASE}/global/champions/arena`, 12000, 2).catch(
      (err) => {
        log(`Arena Global fetch skipped: ${err instanceof Error ? err.message : String(err)}`);
        return { data: [] as OpggArenaChampSummary[] };
      },
    ),
  ]);

  const aramNaById = new Map<number, OpggAramChampSummary>();
  for (const e of aramNaRaw.data ?? []) aramNaById.set(e.id, e);
  const aramGlobalById = new Map<number, OpggAramChampSummary>();
  for (const e of aramGlobalRaw.data ?? []) aramGlobalById.set(e.id, e);

  let aramCount = 0;
  for (const idStr of Object.keys(champions)) {
    const id = Number(idStr);
    const champ = champions[id];
    const naStats = aramNaById.get(id)?.average_stats;
    const globalStats = aramGlobalById.get(id)?.average_stats;
    const src = naStats && (naStats.play ?? 0) >= 300 ? naStats : globalStats;
    if (!src || !src.play || src.play <= 0) continue;

    const rank = src.tier_data?.rank ?? src.rank ?? 99;
    const rankPrevPatch = src.tier_data?.rank_prev_patch ?? rank;
    const aramStats: AramChampStats = {
      play: src.play,
      winRate: Number((src.win_rate ?? 0.5).toFixed(4)),
      pickRate: Number((src.pick_rate ?? 0).toFixed(4)),
      tier: src.tier_data?.tier ?? src.tier ?? 3,
      rank,
      rankPrevPatch,
      rankDelta: rankPrevPatch - rank,
      kda: Number((src.kda ?? 0).toFixed(2)),
    };
    champ.aramStats = aramStats;
    aramCount++;
  }
  log(`Populated ARAM stats for ${aramCount} champions.`);

  // Populate Arena stats + fetch bidirectional duo synergies
  const arenaActiveIds: number[] = [];
  let arenaCount = 0;
  for (const entry of arenaGlobalRaw.data ?? []) {
    if (entry.is_rip) continue;
    const champ = champions[entry.id];
    const s = entry.average_stats;
    if (!champ || !s || !s.play || s.play <= 0) continue;

    const play = s.play;
    const win = s.win ?? 0;
    const firstPlace = s.first_place ?? 0;
    const totalPlace = s.total_place ?? play * 4.5;
    const arenaStats: ArenaChampStats = {
      play,
      winRate: Number((win / play).toFixed(4)),
      firstPlaceRate: Number((firstPlace / play).toFixed(4)),
      avgPlace: Number((totalPlace / play).toFixed(3)),
      pickRate: Number((s.pick_rate ?? 0).toFixed(4)),
      banRate: Number((s.ban_rate ?? 0).toFixed(4)),
      tier: s.tier_data?.tier ?? s.tier ?? 3,
      rank: s.tier_data?.rank ?? s.rank ?? 99,
      synergies: {},
    };
    champ.arenaStats = arenaStats;
    arenaCount++;
    if (play >= 500) {
      arenaActiveIds.push(entry.id);
    }
  }
  arenaActiveIds.sort((a, b) => a - b);
  log(`Populated Arena stats for ${arenaCount} champions. Fetching duo synergies for ${arenaActiveIds.length} active champs...`);

  let arenaSynDone = 0;
  let arenaSynPairsMerged = 0;
  let arenaSyn429 = 0;

  await runPool(arenaActiveIds, 12, async (champId) => {
    try {
      const synRes = await fetchJson<OpggArenaSynergyResponse>(
        `${OPGG_BASE}/global/champions/arena/${champId}/synergies`,
        10000,
        1,
      );
      const fromStats = champions[champId]?.arenaStats;
      if (fromStats) {
        for (const s of synRes.data ?? []) {
          const partnerId = s.champion_id;
          if (!partnerId || partnerId === champId || !s.play || s.play <= 0) continue;
          const partnerStats = champions[partnerId]?.arenaStats;
          if (!partnerStats) continue;

          const rec = {
            play: s.play,
            win: s.win ?? 0,
            firstPlace: s.first_place ?? 0,
            totalPlace: s.total_place ?? s.play * 4.5,
          };

          const prevFwd = fromStats.synergies[partnerId];
          if (!prevFwd || rec.play > prevFwd.play) {
            fromStats.synergies[partnerId] = rec;
            arenaSynPairsMerged++;
          }
          const prevRev = partnerStats.synergies[champId];
          if (!prevRev || rec.play > prevRev.play) {
            partnerStats.synergies[champId] = rec;
            arenaSynPairsMerged++;
          }
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('HTTP 429')) arenaSyn429++;
    } finally {
      arenaSynDone++;
      if (arenaSynDone % 40 === 0 || arenaSynDone === arenaActiveIds.length) {
        log(`Arena synergy progress: ${arenaSynDone}/${arenaActiveIds.length}${arenaSyn429 ? ` (429 retries: ${arenaSyn429})` : ''}`);
      }
    }
  });
  log(`Merged ${arenaSynPairsMerged} directional Arena duo synergy entries.`);

  return {
    ddVersion,
    shortPatch,
    generatedAt: new Date().toISOString(),
    region: region.toUpperCase(),
    champions,
    roleChampionIds,
    botChampionIds: finalBotIds,
    supportChampionIds: finalSupIds,
    metaMovers: { rising, falling },
  };
}
