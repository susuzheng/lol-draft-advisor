import * as https from 'https';
import {
  COACH_REMAKE_THRESHOLD_SEC,
  type LcuCredentialsRef,
  type MatchEventLogSummary,
  type PostGameBundle,
  type PostGameParticipantStats,
  type PostGameTimelineEvent,
  type PostGameTimelineFrame,
} from '../shared/coachTypes';
import { matchesPlayerName } from '../shared/turningPointDetector';
import type { PatchSnapshot } from '../shared/types';
import type { LiveMatchEventLog } from './liveClientWatcher';

export interface FetchPostGameBundleOptions {
  creds: LcuCredentialsRef | null;
  gameId?: number;
  matchId: string;
  patch: PatchSnapshot | null;
  liveLog?: MatchEventLogSummary | LiveMatchEventLog | null;
  retryDelaysMs?: number[];
  requestTimeoutMs?: number;
  signal?: AbortSignal;
}

export type PostGameParticipantWithItemNames = PostGameParticipantStats & {
  itemNames?: string[];
};

const DEFAULT_RETRY_DELAYS_MS = [1500, 3000, 5000, 8000];
const DEFAULT_LCU_TIMEOUT_MS = 3000;

export const COMMON_ITEM_NAMES_ZH: Readonly<Record<number, string>> = {
  // Anti-heal & counter components
  3123: '死刑宣告',
  3033: '凡性提醒',
  3916: '湮灭宝珠',
  3165: '莫雷洛秘典',
  3076: '棘刺背心',
  3075: '荆棘之甲',
  3140: '水银饰带',
  3139: '水银弯刀',
  3157: '中娅沙漏',
  3026: '守护天使',
  3156: '玛莫提乌斯之噬',
  3155: '饮魔刀',
  3814: '夜之锋刃',
  3102: '女妖面纱',
  3053: '斯特拉克的挑战护手',
  // Penetration & Marksman / Fighter / Mage / Tank legendaries
  3036: '多米尼克领主的致意',
  3135: '虚空之杖',
  3137: '蜕生',
  3071: '黑色切割者',
  6694: '赛瑞尔达的怨恨',
  3031: '无尽之刃',
  6672: '海妖杀手',
  3072: '饮血剑',
  3153: '破败王者之刃',
  6676: '收集者',
  3085: '卢安娜的飓风',
  3094: '疾射火炮',
  3046: '幻影之舞',
  3032: '云陶荒野箭',
  3508: '夺萃之镰',
  6675: '纳沃利迅刃',
  3124: '鬼索的狂暴之刃',
  3091: '智慧末刃',
  3089: '灭世者的死亡之帽',
  4645: '影焰',
  3118: '残疫',
  6655: '卢登的伙伴',
  6653: '兰德里的折磨',
  3116: '瑞莱的冰晶节杖',
  4628: '视界专注',
  3003: '大天使之杖',
  3040: '炽天使之拥',
  3041: '梅贾的窃魂卷',
  4633: '峡谷制造者',
  6610: '焚天',
  6333: '死亡之舞',
  3078: '三相之力',
  3074: '贪欲九头蛇',
  3748: '巨型九头蛇',
  6692: '星蚀',
  6697: '傲慢',
  3142: '幽梦之灵',
  2504: '败魔',
  4401: '自然之力',
  3065: '振奋盔甲',
  3143: '兰顿之兆',
  3110: '冰霜之心',
  3068: '日炎圣盾',
  6664: '璀璨虚空',
  6665: '千变者贾修',
  2502: '无尽绝望',
  3083: '狂徒铠甲',
  3742: '亡者板甲',
  3084: '心之钢',
  3190: '钢铁烈阳之匣',
  3107: '救赎',
  3504: '炽热香炉',
  6617: '月石再生器',
  3109: '骑士之誓',
  3050: '基克的聚合',
  // Boots
  3006: '狂战士胫甲',
  3047: '铁板靴',
  3111: '水银之靴',
  3020: '法师之靴',
  3158: '明朗之靴',
  3009: '轻灵之靴',
};

// Strictly scoped HTTPS agent for local LCU self-signed certificate ONLY.
// NEVER set global NODE_TLS_REJECT_UNAUTHORIZED.
const lcuHttpsAgent = new https.Agent({ rejectUnauthorized: false });

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function champZh(championId: number | undefined, fallback: string, patch: PatchSnapshot | null): string {
  if (championId && patch?.champions[championId]?.zhName) {
    return patch.champions[championId].zhName;
  }
  return fallback || '未知英雄';
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function lcuGetJson(
  creds: LcuCredentialsRef,
  endpoint: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ status: number; data: Record<string, unknown> | null }> {
  if (signal?.aborted) {
    return Promise.resolve({ status: 0, data: null });
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val: { status: number; data: Record<string, unknown> | null }) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      resolve(val);
    };

    const auth = Buffer.from(`riot:${creds.password}`, 'utf8').toString('base64');
    const req = https.request(
      {
        hostname: '127.0.0.1',
        port: creds.port,
        path: endpoint,
        method: 'GET',
        agent: lcuHttpsAgent,
        headers: {
          Authorization: `Basic ${auth}`,
          Accept: 'application/json',
        },
        timeout: timeoutMs,
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('error', () => finish({ status: 0, data: null }));
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          const status = res.statusCode ?? 0;
          if (status < 200 || status >= 300 || !body.trim()) {
            finish({ status, data: null });
            return;
          }
          try {
            const parsed = JSON.parse(body);
            finish({ status, data: asRecord(parsed) });
          } catch {
            finish({ status, data: null });
          }
        });
      },
    );
    const onAbort = () => {
      req.destroy();
      finish({ status: 0, data: null });
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    req.on('timeout', () => {
      req.destroy();
      finish({ status: 0, data: null });
    });
    req.on('error', () => finish({ status: 0, data: null }));
    req.end();
  });
}

function extractItems(stats: Record<string, unknown>): number[] {
  const out: number[] = [];
  for (let i = 0; i <= 6; i += 1) {
    const id = Math.floor(asNumber(stats[`item${i}`] ?? stats[`ITEM${i}`], 0));
    if (id > 0) out.push(id);
  }
  return out;
}

function parseEogParticipants(
  eog: Record<string, unknown>,
  patch: PatchSnapshot | null,
): {
  participants: PostGameParticipantStats[];
  myTeamId?: 100 | 200;
  myChampionId?: number;
  win?: boolean;
} {
  const participants: PostGameParticipantStats[] = [];
  let myTeamId: 100 | 200 | undefined;
  let myChampionId: number | undefined;
  let win: boolean | undefined;

  const localPlayer = asRecord(eog.localPlayer);
  if (localPlayer) {
    const lpChamp = Math.floor(asNumber(localPlayer.championId, 0));
    if (lpChamp > 0) myChampionId = lpChamp;
    const lpTeam = asNumber(localPlayer.teamId, 0);
    if (lpTeam === 100 || lpTeam === 200) myTeamId = lpTeam;
    const lpStats = asRecord(localPlayer.stats);
    if (lpStats) {
      if (asNumber(lpStats.WIN, 0) > 0) win = true;
      else if (asNumber(lpStats.LOSE, 0) > 0) win = false;
    }
  }

  for (const rawTeam of asArray(eog.teams)) {
    const teamRec = asRecord(rawTeam);
    if (!teamRec) continue;
    const teamIdRaw = asNumber(teamRec.teamId, 100);
    const teamId: 100 | 200 = teamIdRaw === 200 ? 200 : 100;
    const teamWin = teamRec.isWinningTeam === true;

    for (const rawPlayer of asArray(teamRec.players)) {
      const p = asRecord(rawPlayer);
      if (!p) continue;
      const stats = asRecord(p.stats) ?? {};
      const championId = Math.floor(asNumber(p.championId, 0));
      const championName = asString(p.championName) || patch?.champions[championId]?.enName || '';
      const isMe = Boolean(p.isLocalPlayer);
      if (isMe) {
        myTeamId = teamId;
        if (championId > 0) myChampionId = championId;
        if (win === undefined) win = teamWin;
      }

      const role = asString(p.detectedTeamPosition ?? p.selectedPosition) || undefined;
      participants.push({
        championId,
        championName,
        zhName: champZh(championId, championName, patch),
        teamId,
        isMe,
        ...(role ? { role } : {}),
        kills: Math.floor(asNumber(stats.CHAMPIONS_KILLED, 0)),
        deaths: Math.floor(asNumber(stats.NUM_DEATHS, 0)),
        assists: Math.floor(asNumber(stats.ASSISTS, 0)),
        creepScore: Math.floor(
          asNumber(stats.MINIONS_KILLED, 0) + asNumber(stats.NEUTRAL_MINIONS_KILLED, 0),
        ),
        goldEarned: Math.floor(asNumber(stats.GOLD_EARNED, 0)),
        damageToChampions: Math.floor(asNumber(stats.TOTAL_DAMAGE_DEALT_TO_CHAMPIONS, 0)),
        damageTaken: Math.floor(asNumber(stats.TOTAL_DAMAGE_TAKEN, 0)),
        visionScore: Math.floor(asNumber(stats.VISION_SCORE, 0)),
        items: extractItems(stats),
      });
    }
  }

  return { participants, myTeamId, myChampionId, win };
}

function parseMatchDetailParticipants(
  detail: Record<string, unknown>,
  patch: PatchSnapshot | null,
  hintChampionId?: number,
  hintMyRiotId?: string,
): {
  participants: PostGameParticipantStats[];
  participantMap: Map<number, { teamId: 100 | 200; zhName: string; isMe: boolean }>;
  myTeamId?: 100 | 200;
  myChampionId?: number;
  win?: boolean;
} {
  const identities = new Map<number, { name: string; riotId: string }>();
  for (const rawId of asArray(detail.participantIdentities)) {
    const idRec = asRecord(rawId);
    if (!idRec) continue;
    const pid = Math.floor(asNumber(idRec.participantId, 0));
    const player = asRecord(idRec.player) ?? {};
    const gameName = asString(player.gameName);
    const tagLine = asString(player.tagLine);
    const riotId = gameName && tagLine ? `${gameName}#${tagLine}` : gameName;
    const name = asString(player.summonerName) || riotId;
    if (pid > 0) identities.set(pid, { name, riotId });
  }

  const participants: PostGameParticipantStats[] = [];
  const participantMap = new Map<number, { teamId: 100 | 200; zhName: string; isMe: boolean }>();
  let myTeamId: 100 | 200 | undefined;
  let myChampionId: number | undefined;
  let win: boolean | undefined;

  for (const rawP of asArray(detail.participants)) {
    const p = asRecord(rawP);
    if (!p) continue;
    const pid = Math.floor(asNumber(p.participantId, 0));
    const teamId: 100 | 200 = asNumber(p.teamId, 100) === 200 ? 200 : 100;
    const championId = Math.floor(asNumber(p.championId, 0));
    const championName = patch?.champions[championId]?.enName || '';
    const zhName = champZh(championId, championName, patch);
    const stats = asRecord(p.stats) ?? {};
    const timeline = asRecord(p.timeline) ?? {};
    const identity = identities.get(pid);

    let isMe = false;
    if (hintMyRiotId && identity) {
      isMe = matchesPlayerName(hintMyRiotId, {
        riotId: identity.riotId,
        summonerName: identity.name,
      });
    } else if (hintChampionId && championId === hintChampionId && myChampionId === undefined) {
      isMe = true;
    }

    if (isMe) {
      myTeamId = teamId;
      if (championId > 0) myChampionId = championId;
      if (typeof stats.win === 'boolean') win = stats.win;
    }

    const role = asString(timeline.lane) || asString(timeline.role) || undefined;
    participants.push({
      championId,
      championName,
      zhName,
      teamId,
      isMe,
      ...(role ? { role } : {}),
      kills: Math.floor(asNumber(stats.kills, 0)),
      deaths: Math.floor(asNumber(stats.deaths, 0)),
      assists: Math.floor(asNumber(stats.assists, 0)),
      creepScore: Math.floor(
        asNumber(stats.totalMinionsKilled, 0) + asNumber(stats.neutralMinionsKilled, 0),
      ),
      goldEarned: Math.floor(asNumber(stats.goldEarned, 0)),
      damageToChampions: Math.floor(asNumber(stats.totalDamageDealtToChampions, 0)),
      damageTaken: Math.floor(asNumber(stats.totalDamageTaken, 0)),
      visionScore: Math.floor(asNumber(stats.visionScore, 0)),
      items: extractItems(stats),
    });

    if (pid > 0) {
      participantMap.set(pid, { teamId, zhName, isMe });
    }
  }

  return { participants, participantMap, myTeamId, myChampionId, win };
}

function parseTimeline(
  timeline: Record<string, unknown>,
  participantMap: Map<number, { teamId: 100 | 200; zhName: string; isMe: boolean }>,
  myTeamId: 100 | 200,
): { frames: PostGameTimelineFrame[]; events: PostGameTimelineEvent[] } {
  const frames: PostGameTimelineFrame[] = [];
  const events: PostGameTimelineEvent[] = [];

  for (const rawFrame of asArray(timeline.frames)) {
    const frame = asRecord(rawFrame);
    if (!frame) continue;
    const timestampMs = asNumber(frame.timestamp, 0);
    const minute = Math.round(timestampMs / 60_000);

    const pFrames = asRecord(frame.participantFrames);
    if (pFrames) {
      let allyGold = 0;
      let enemyGold = 0;
      let myGold = 0;
      let myCs = 0;
      let myXp = 0;
      for (const [key, rawPf] of Object.entries(pFrames)) {
        const pf = asRecord(rawPf);
        if (!pf) continue;
        const pid = Math.floor(asNumber(pf.participantId, Number(key)));
        const meta = participantMap.get(pid);
        const totalGold = Math.floor(asNumber(pf.totalGold, 0));
        if (meta) {
          if (meta.teamId === myTeamId) allyGold += totalGold;
          else enemyGold += totalGold;
          if (meta.isMe) {
            myGold = totalGold;
            myCs = Math.floor(
              asNumber(pf.minionsKilled, 0) + asNumber(pf.jungleMinionsKilled, 0),
            );
            myXp = Math.floor(asNumber(pf.xp, 0));
          }
        }
      }
      frames.push({
        minute,
        allyGold,
        enemyGold,
        goldDiff: allyGold - enemyGold,
        myGold,
        myCs,
        myXp,
      });
    }

    for (const rawEv of asArray(frame.events)) {
      const ev = asRecord(rawEv);
      if (!ev) continue;
      const type = asString(ev.type);
      if (!type) continue;
      const killerId = Math.floor(asNumber(ev.killerId, 0));
      const victimId = Math.floor(asNumber(ev.victimId, 0));
      const killerChampZh = participantMap.get(killerId)?.zhName;
      const victimChampZh = participantMap.get(victimId)?.zhName;
      const monsterType = asString(ev.monsterType) || undefined;
      const buildingType = asString(ev.buildingType) || undefined;
      const lane = asString(ev.laneType) || undefined;

      events.push({
        timestampSec: Math.round(asNumber(ev.timestamp, timestampMs) / 1000),
        type,
        ...(killerChampZh ? { killerChampZh } : {}),
        ...(victimChampZh ? { victimChampZh } : {}),
        ...(monsterType ? { monsterType } : {}),
        ...(buildingType ? { buildingType } : {}),
        ...(lane ? { lane } : {}),
      });
    }
  }

  return { frames, events };
}

function synthesizeFromLiveLog(
  liveLog: MatchEventLogSummary | LiveMatchEventLog,
): {
  participants: PostGameParticipantStats[];
  timelineFrames: PostGameTimelineFrame[];
  timelineEvents: PostGameTimelineEvent[];
} {
  const finalSnap = liveLog.finalSnapshot;
  const participants: PostGameParticipantStats[] = [];

  if (finalSnap) {
    for (const p of finalSnap.allPlayers) {
      const teamId: 100 | 200 = p.team === 'ORDER' ? 100 : 200;
      const isMe = matchesPlayerName(finalSnap.myRiotId, p);
      participants.push({
        championId: p.championId ?? 0,
        championName: p.championName,
        zhName: p.zhName,
        teamId,
        isMe,
        ...(p.position ? { role: p.position } : {}),
        kills: p.kills,
        deaths: p.deaths,
        assists: p.assists,
        creepScore: p.creepScore,
        goldEarned: p.combatGold,
        damageToChampions: 0,
        damageTaken: 0,
        visionScore: Math.round(p.wardScore),
        items: p.items.map((it) => it.itemId).filter((id) => id > 0),
      });
    }
  }

  const byMinute = new Map<number, PostGameTimelineFrame>();
  for (const sample of liveLog.goldDiffSamples) {
    const minute = Math.floor(sample.gameTime / 60);
    byMinute.set(minute, {
      minute,
      allyGold: Math.max(0, sample.diff),
      enemyGold: Math.max(0, -sample.diff),
      goldDiff: sample.diff,
      myGold: 0,
      myCs: 0,
      myXp: 0,
    });
  }
  const timelineFrames = Array.from(byMinute.values()).sort((a, b) => a.minute - b.minute);

  const playerLookup = finalSnap?.allPlayers ?? [];
  const sourceEvents =
    'events' in liveLog && Array.isArray(liveLog.events) && liveLog.events.length > 0
      ? liveLog.events
      : liveLog.majorEvents;
  const timelineEvents: PostGameTimelineEvent[] = sourceEvents.map((ev) => {
    const killer = ev.killerName
      ? playerLookup.find((p) => matchesPlayerName(ev.killerName, p))
      : undefined;
    const victim = ev.victimName
      ? playerLookup.find((p) => matchesPlayerName(ev.victimName, p))
      : undefined;
    return {
      timestampSec: Math.round(ev.eventTime),
      type: ev.eventName,
      ...(killer?.zhName ? { killerChampZh: killer.zhName } : {}),
      ...(victim?.zhName ? { victimChampZh: victim.zhName } : {}),
      ...(ev.dragonType ? { monsterType: ev.dragonType } : {}),
      ...(ev.turretKilled ? { buildingType: ev.turretKilled } : {}),
    };
  });

  return { participants, timelineFrames, timelineEvents };
}

function attachResolvedItemNames(
  participants: PostGameParticipantStats[],
  liveLog: MatchEventLogSummary | LiveMatchEventLog | null | undefined,
): PostGameParticipantWithItemNames[] {
  const finalSnap = liveLog?.finalSnapshot;
  const liveItemNameById = new Map<number, string>();
  const livePlayers = finalSnap?.allPlayers ?? [];

  for (const lp of livePlayers) {
    for (const it of lp.items) {
      if (it.itemId > 0 && it.displayName.trim() && !liveItemNameById.has(it.itemId)) {
        liveItemNameById.set(it.itemId, it.displayName.trim());
      }
    }
  }

  return participants.map((p) => {
    const existingNames = (p as PostGameParticipantWithItemNames).itemNames;
    if (existingNames && existingNames.length > 0) {
      return p as PostGameParticipantWithItemNames;
    }

    const matchedLive =
      livePlayers.find(
        (lp) =>
          (p.isMe && finalSnap?.myRiotId && matchesPlayerName(finalSnap.myRiotId, lp)) ||
          (p.championId > 0 && lp.championId === p.championId && (lp.team === 'ORDER' ? 100 : 200) === p.teamId) ||
          (p.zhName && lp.zhName === p.zhName && (lp.team === 'ORDER' ? 100 : 200) === p.teamId),
      ) ?? null;

    const names: string[] = [];
    const seen = new Set<string>();
    const pushName = (name: string | undefined) => {
      const cleaned = name?.trim();
      if (!cleaned || seen.has(cleaned)) return;
      seen.add(cleaned);
      names.push(cleaned);
    };

    if (p.items.length > 0) {
      for (const id of p.items) {
        // Ignore trinkets (3340, 3363, 3364) and consumables (2003, 2031, 2055)
        if (id === 3340 || id === 3363 || id === 3364 || id === 2003 || id === 2031 || id === 2055) {
          continue;
        }
        pushName(COMMON_ITEM_NAMES_ZH[id] ?? liveItemNameById.get(id));
      }
    }
    if (names.length === 0 && matchedLive) {
      for (const it of matchedLive.items) {
        if (it.consumable || it.price < 300) continue;
        pushName(COMMON_ITEM_NAMES_ZH[it.itemId] ?? it.displayName);
      }
    }

    return names.length > 0 ? { ...p, itemNames: names } : { ...p };
  });
}

export async function fetchPostGameBundle(
  opts: FetchPostGameBundleOptions,
): Promise<PostGameBundle> {
  const { creds, matchId, patch, liveLog, signal } = opts;
  const retryDelays = opts.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const timeoutMs = opts.requestTimeoutMs ?? DEFAULT_LCU_TIMEOUT_MS;

  let resolvedGameId = opts.gameId;
  let eogBlock: Record<string, unknown> | null = null;
  let matchDetail: Record<string, unknown> | null = null;
  let timeline: Record<string, unknown> | null = null;
  let timelineNotFound = false;

  if (creds && !signal?.aborted) {
    const attempts = retryDelays.length + 1;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (signal?.aborted) break;
      if (!eogBlock) {
        const res = await lcuGetJson(creds, '/lol-end-of-game/v1/eog-stats-block', timeoutMs, signal);
        if (res.data) {
          eogBlock = res.data;
          const eogGameId = asNumber(res.data.gameId, 0);
          if (!resolvedGameId && eogGameId > 0) {
            resolvedGameId = eogGameId;
          }
        }
      }

      if (signal?.aborted) break;
      if (resolvedGameId && !matchDetail) {
        const res = await lcuGetJson(
          creds,
          `/lol-match-history/v1/games/${resolvedGameId}`,
          timeoutMs,
          signal,
        );
        if (res.data) {
          matchDetail = res.data;
        }
      }

      if (signal?.aborted) break;
      if (resolvedGameId && !timeline && !timelineNotFound) {
        const res = await lcuGetJson(
          creds,
          `/lol-match-history/v1/game-timelines/${resolvedGameId}`,
          timeoutMs,
          signal,
        );
        if (res.data) {
          timeline = res.data;
        } else if (res.status === 404) {
          // Mayhem / Arena / Simulator often have no LCU timeline
          timelineNotFound = true;
        }
      }

      const modeHint = asString(eogBlock?.gameMode ?? matchDetail?.gameMode ?? liveLog?.gameMode).toUpperCase();
      const nonClassicMode = modeHint && modeHint !== 'CLASSIC';
      const haveDetails = Boolean(matchDetail);
      const done =
        !resolvedGameId
          ? Boolean(eogBlock)
          : haveDetails && (Boolean(timeline) || timelineNotFound || nonClassicMode);

      if (done || attempt >= retryDelays.length || signal?.aborted) break;
      await sleep(retryDelays[attempt], signal);
    }
  }

  const fallback = liveLog ? synthesizeFromLiveLog(liveLog) : null;
  const eogParsed = eogBlock ? parseEogParticipants(eogBlock, patch) : null;
  const detailParsed = matchDetail
    ? parseMatchDetailParticipants(
        matchDetail,
        patch,
        eogParsed?.myChampionId ?? liveLog?.myChampionId,
        liveLog?.finalSnapshot?.myRiotId,
      )
    : null;

  const gameMode =
    asString(eogBlock?.gameMode) ||
    asString(matchDetail?.gameMode) ||
    liveLog?.gameMode ||
    'CLASSIC';

  const durationSec = Math.max(
    0,
    Math.round(
      asNumber(eogBlock?.gameLength, 0) ||
        asNumber(matchDetail?.gameDuration, 0) ||
        liveLog?.durationSec ||
        0,
    ),
  );

  // Never classify missing telemetry (durationSec === 0) as a remake!
  const isRemake = durationSec > 0 && durationSec < COACH_REMAKE_THRESHOLD_SEC;

  const myTeamId: 100 | 200 =
    detailParsed?.myTeamId ??
    eogParsed?.myTeamId ??
    (liveLog?.finalSnapshot?.myTeam === 'CHAOS' ? 200 : 100);

  const myChampionId =
    detailParsed?.myChampionId ??
    eogParsed?.myChampionId ??
    liveLog?.myChampionId;

  const myChampionZh = champZh(
    myChampionId,
    liveLog?.myChampionZh ?? '未知英雄',
    patch,
  );

  const win =
    detailParsed?.win ??
    eogParsed?.win ??
    liveLog?.win ??
    false;

  const timelineParsed =
    timeline && detailParsed
      ? parseTimeline(timeline, detailParsed.participantMap, myTeamId)
      : null;

  const rawParticipants =
    detailParsed && detailParsed.participants.length > 0
      ? detailParsed.participants
      : eogParsed && eogParsed.participants.length > 0
        ? eogParsed.participants
        : fallback?.participants ?? [];
  const participants = attachResolvedItemNames(rawParticipants, liveLog);

  const timelineFrames =
    timelineParsed && timelineParsed.frames.length > 0
      ? timelineParsed.frames
      : fallback?.timelineFrames ?? [];

  const timelineEvents =
    timelineParsed && timelineParsed.events.length > 0
      ? timelineParsed.events
      : fallback?.timelineEvents ?? [];

  return {
    matchId,
    ...(resolvedGameId ? { gameId: resolvedGameId } : {}),
    win,
    durationSec,
    isRemake,
    gameMode,
    ...(myChampionId !== undefined ? { myChampionId } : {}),
    myChampionZh,
    participants,
    timelineFrames,
    timelineEvents,
    sourceFlags: {
      hasEogBlock: Boolean(eogBlock),
      hasMatchDetail: Boolean(matchDetail),
      hasTimeline: Boolean(timelineParsed && (timelineParsed.frames.length > 0 || timelineParsed.events.length > 0)),
      hasLiveLog: Boolean(liveLog),
    },
  };
}
