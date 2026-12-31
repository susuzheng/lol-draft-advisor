import { execFile } from 'child_process';
import * as fs from 'fs';
import * as https from 'https';
import WebSocket from 'ws';
import type {
  LcuCredentialsRef,
  LcuGameflowMatchInfo,
  LcuTeamChampionEntry,
} from '../shared/coachTypes';
import { DraftSlot, DraftState, GameModeKind, LcuStatus, Role, TurnState } from '../shared/types';

interface LcuCredentials {
  port: number;
  password: string;
  source: 'lockfile' | 'wmi';
}

interface LcuAction {
  id?: number;
  actorCellId?: number;
  championId?: number;
  completed?: boolean;
  isAllyAction?: boolean;
  isInProgress?: boolean;
  type?: string;
}

interface LcuTeamMember {
  cellId?: number;
  championId?: number;
  championPickIntent?: number;
  assignedPosition?: string;
}

interface LcuChampSelectSession {
  localPlayerCellId?: number;
  actions?: LcuAction[][];
  bans?: {
    myTeamBans?: number[];
    theirTeamBans?: number[];
  };
  myTeam?: LcuTeamMember[];
  theirTeam?: LcuTeamMember[];
  benchEnabled?: boolean;
  benchChampions?: Array<{ championId?: number }>;
  benchChampionIds?: number[];
  timer?: {
    phase?: string;
    adjustedTimeLeftInPhase?: number;
    internalNowInEpochMs?: number;
    totalTimeInPhase?: number;
  };
}

interface LcuGameflowTeamMember {
  championId?: number;
  summonerId?: number;
  puuid?: string;
  riotId?: string;
  riotIdGameName?: string;
  riotIdTagLine?: string;
  gameName?: string;
  tagLine?: string;
  teamId?: number;
  selectedPosition?: string;
  assignedPosition?: string;
}

interface LcuCurrentSummoner {
  summonerId?: number;
  puuid?: string;
}

export interface LcuGameflowSession {
  phase?: string;
  gameData?: {
    gameId?: number;
    queue?: {
      id?: number;
      category?: string;
      gameMode?: string;
      gameSelectModeGroup?: string;
      pickMode?: string;
      mapId?: number;
      isCustom?: boolean;
      gameTypeConfig?: {
        pickMode?: string;
        banMode?: string;
        maxAllowableBans?: number;
      };
    };
    teamOne?: LcuGameflowTeamMember[];
    teamTwo?: LcuGameflowTeamMember[];
  };
  map?: {
    id?: number;
    gameMode?: string;
  };
}

// Summoner's Rift Draft queues: Normal Draft (400), Ranked Solo/Duo (420),
// Ranked Flex (440), Summoner's Rift Clash (700), Custom SR Draft (3110).
export const SR_DRAFT_QUEUE_IDS: ReadonlySet<number> = new Set([400, 420, 440, 700, 3110]);
export const ARAM_QUEUE_IDS: ReadonlySet<number> = new Set([450, 720, 100]);
export const ARENA_QUEUE_IDS: ReadonlySet<number> = new Set([1700, 1710]);

const GAME_MODE_LABELS_ZH: Record<GameModeKind, string> = {
  'sr-draft': '峡谷征召',
  aram: '极地大乱斗',
  'aram-mayhem': '海克斯大乱斗',
  arena: '斗魂竞技场',
};

export function classifyGameMode(session: LcuGameflowSession | null | undefined): GameModeKind | null {
  if (!session) return null;
  const queue = session.gameData?.queue;
  const queueId = typeof queue?.id === 'number' ? queue.id : undefined;
  const gameMode = (queue?.gameMode ?? session.map?.gameMode ?? '').toUpperCase();
  const mapId = queue?.mapId ?? session.map?.id;

  if (queueId === 2400 || queueId === 3270 || gameMode === 'KIWI') {
    return 'aram-mayhem';
  }
  if ((queueId !== undefined && ARENA_QUEUE_IDS.has(queueId)) || gameMode === 'CHERRY') {
    return 'arena';
  }
  if ((queueId !== undefined && ARAM_QUEUE_IDS.has(queueId)) || (mapId === 12 && gameMode === 'ARAM')) {
    return 'aram';
  }
  if (queueId !== undefined && SR_DRAFT_QUEUE_IDS.has(queueId)) {
    return 'sr-draft';
  }
  if (!queue) return null;
  if (mapId === 11 && gameMode === 'CLASSIC') {
    const modeGroup = (queue.gameSelectModeGroup ?? '').toLowerCase();
    const pickMode = (queue.pickMode ?? '').toLowerCase();
    const configPickMode = (queue.gameTypeConfig?.pickMode ?? '').toLowerCase();
    if (modeGroup.includes('draft') || pickMode.includes('draft') || configPickMode.includes('draft')) {
      return 'sr-draft';
    }
  }
  return null;
}

export function isSummonersRiftDraftQueue(session: LcuGameflowSession | null | undefined): boolean {
  return classifyGameMode(session) === 'sr-draft';
}

export interface LcuWatcherCallbacks {
  onStatus: (status: LcuStatus) => void;
  onDraftUpdate: (draft: DraftState) => void;
  onActiveDraftChange?: (active: boolean) => void;
  onChampSelectMeta?: (meta: Record<string, unknown>) => void;
  onGameflowChange?: (info: LcuGameflowMatchInfo) => void;
}

export type LcuWatcherOptions = LcuWatcherCallbacks;

const GAMEFLOW_SESSION_FETCH_PHASES: ReadonlySet<string> = new Set([
  'GameStart',
  'InProgress',
  'PreEndOfGame',
  'EndOfGame',
]);

function parseGameflowTeamEntry(
  member: LcuGameflowTeamMember,
  teamId: 100 | 200,
): LcuTeamChampionEntry | null {
  const championId = typeof member.championId === 'number' && member.championId > 0
    ? member.championId
    : 0;
  if (championId <= 0) return null;

  const gameName = member.riotIdGameName ?? member.gameName;
  const tagLine = member.riotIdTagLine ?? member.tagLine;
  const riotId = member.riotId?.trim()
    || (gameName ? (tagLine ? `${gameName}#${tagLine}` : gameName) : undefined);
  const assignedPosition = normalizeRole(member.selectedPosition ?? member.assignedPosition);

  const entry: LcuTeamChampionEntry = { championId, teamId };
  if (typeof member.summonerId === 'number' && member.summonerId > 0) {
    entry.summonerId = member.summonerId;
  }
  if (typeof member.puuid === 'string' && member.puuid.trim()) {
    entry.puuid = member.puuid.trim();
  }
  if (riotId) entry.riotId = riotId;
  if (assignedPosition) entry.assignedPosition = assignedPosition;
  return entry;
}

export function buildGameflowMatchInfo(
  phase: string,
  session: LcuGameflowSession | null | undefined,
  localIdentity?: { summonerId?: number; puuid?: string; lastLocalChampId?: number },
): LcuGameflowMatchInfo {
  const rawTeamOne = Array.isArray(session?.gameData?.teamOne) ? session!.gameData!.teamOne! : [];
  const rawTeamTwo = Array.isArray(session?.gameData?.teamTwo) ? session!.gameData!.teamTwo! : [];
  const teamOne = rawTeamOne
    .map((m) => parseGameflowTeamEntry(m, 100))
    .filter((entry): entry is LcuTeamChampionEntry => entry !== null);
  const teamTwo = rawTeamTwo
    .map((m) => parseGameflowTeamEntry(m, 200))
    .filter((entry): entry is LcuTeamChampionEntry => entry !== null);

  let myTeamId: 100 | 200 | undefined;
  let localChampionId: number | undefined;

  const allEntries = [...teamOne, ...teamTwo];
  const byPuuid = localIdentity?.puuid
    ? allEntries.find((e) => e.puuid && e.puuid === localIdentity.puuid)
    : undefined;
  const bySummoner = !byPuuid && localIdentity?.summonerId
    ? allEntries.find((e) => e.summonerId === localIdentity.summonerId)
    : undefined;
  const matched = byPuuid ?? bySummoner;

  if (matched) {
    myTeamId = matched.teamId;
    localChampionId = matched.championId;
  } else if (localIdentity?.lastLocalChampId && localIdentity.lastLocalChampId > 0) {
    const byChamp = allEntries.filter((e) => e.championId === localIdentity.lastLocalChampId);
    if (byChamp.length === 1) {
      myTeamId = byChamp[0].teamId;
      localChampionId = byChamp[0].championId;
    } else if (allEntries.length === 0) {
      localChampionId = localIdentity.lastLocalChampId;
    }
  }

  const gameId = typeof session?.gameData?.gameId === 'number' && session.gameData.gameId > 0
    ? session.gameData.gameId
    : undefined;
  const queueId = typeof session?.gameData?.queue?.id === 'number'
    ? session.gameData.queue.id
    : undefined;
  const rawGameModeStr = (session?.gameData?.queue?.gameMode ?? session?.map?.gameMode ?? '').toUpperCase();
  const mapId = session?.gameData?.queue?.mapId ?? session?.map?.id;

  return {
    phase: phase || 'None',
    ...(gameId !== undefined ? { gameId } : {}),
    ...(queueId !== undefined ? { queueId } : {}),
    gameMode: classifyGameMode(session),
    ...(rawGameModeStr ? { rawGameMode: rawGameModeStr } : {}),
    ...(typeof mapId === 'number' ? { mapId } : {}),
    teamOne,
    teamTwo,
    ...(myTeamId !== undefined ? { myTeamId } : {}),
    ...(localChampionId !== undefined ? { localChampionId } : {}),
  };
}

function gameflowMatchInfoSignature(info: LcuGameflowMatchInfo): string {
  const t1 = info.teamOne.map((m) => `${m.championId}:${m.puuid ?? m.summonerId ?? ''}:${m.assignedPosition ?? ''}`).join(',');
  const t2 = info.teamTwo.map((m) => `${m.championId}:${m.puuid ?? m.summonerId ?? ''}:${m.assignedPosition ?? ''}`).join(',');
  return `${info.phase}|${info.gameId ?? ''}|${info.queueId ?? ''}|${info.gameMode ?? ''}|${info.rawGameMode ?? ''}|${info.mapId ?? ''}|${info.myTeamId ?? ''}|${info.localChampionId ?? ''}|${t1}|${t2}`;
}

const DEFAULT_LOCKFILE_PATHS = [
  'C:\\Riot Games\\League of Legends\\lockfile',
  'D:\\Riot Games\\League of Legends\\lockfile',
  'E:\\Riot Games\\League of Legends\\lockfile',
];

const DISCOVERY_INTERVAL_MS = 3000;
const CHAMP_SELECT_POLL_MS = 1500;
const LCU_REQUEST_TIMEOUT_MS = 2500;

// Strictly scoped HTTPS agent for local LCU self-signed certificate ONLY.
// NEVER set global NODE_TLS_REJECT_UNAUTHORIZED=0.
const lcuHttpsAgent = new https.Agent({ rejectUnauthorized: false });

function normalizeRole(raw?: string): Role | undefined {
  if (!raw) return undefined;
  const v = raw.trim().toLowerCase();
  if (v === 'top') return 'TOP';
  if (v === 'jungle') return 'JUNGLE';
  if (v === 'middle' || v === 'mid') return 'MIDDLE';
  if (v === 'bottom' || v === 'bot' || v === 'adc') return 'BOTTOM';
  if (v === 'utility' || v === 'support' || v === 'sup') return 'UTILITY';
  return undefined;
}

function parseLockfileContent(content: string): LcuCredentials | null {
  const trimmed = content.trim();
  if (!trimmed) return null;
  const parts = trimmed.split(':');
  if (parts.length < 5) return null;
  const port = Number(parts[2]);
  const password = parts[3];
  if (!Number.isInteger(port) || port <= 0 || port > 65535 || !password) return null;
  return { port, password, source: 'lockfile' };
}

function readLockfileCredentials(customLockfilePath: string): LcuCredentials | null {
  const candidates = customLockfilePath.trim()
    ? [customLockfilePath.trim(), ...DEFAULT_LOCKFILE_PATHS]
    : DEFAULT_LOCKFILE_PATHS;

  for (const filePath of candidates) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const content = fs.readFileSync(filePath, 'utf8');
      const creds = parseLockfileContent(content);
      if (creds) return creds;
    } catch {
      // Lockfile may be briefly locked by Riot Client; try next candidate
    }
  }
  return null;
}

function discoverCredentialsViaWmi(): Promise<LcuCredentials | null> {
  if (process.platform !== 'win32') return Promise.resolve(null);

  return new Promise((resolve) => {
    const script =
      '(Get-CimInstance Win32_Process -Filter "name=\'LeagueClientUx.exe\'" -ErrorAction SilentlyContinue | Select-Object -ExpandProperty CommandLine)';
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: 4000, windowsHide: true, maxBuffer: 512 * 1024 },
      (err, stdout) => {
        if (err || !stdout) {
          resolve(null);
          return;
        }
        const portMatch = stdout.match(/--app-port=["']?(\d+)["']?/i);
        const tokenMatch = stdout.match(/--remoting-auth-token=["']?([^\s"']+)["']?/i);
        if (!portMatch || !tokenMatch) {
          resolve(null);
          return;
        }
        const port = Number(portMatch[1]);
        const password = tokenMatch[1];
        if (!Number.isInteger(port) || port <= 0 || port > 65535 || !password) {
          resolve(null);
          return;
        }
        resolve({ port, password, source: 'wmi' });
      },
    );
  });
}

function lcuGetJson<T>(creds: LcuCredentials, endpoint: string): Promise<{ status: number; data: T | null }> {
  return new Promise((resolve, reject) => {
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
        timeout: LCU_REQUEST_TIMEOUT_MS,
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('error', reject);
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          const status = res.statusCode ?? 0;
          if (status === 404 || status === 204 || !body.trim()) {
            resolve({ status, data: null });
            return;
          }
          if (status < 200 || status >= 300) {
            resolve({ status, data: null });
            return;
          }
          try {
            resolve({ status, data: JSON.parse(body) as T });
          } catch (parseErr) {
            reject(parseErr);
          }
        });
      },
    );

    req.on('timeout', () => {
      req.destroy(new Error(`LCU GET timeout: ${endpoint}`));
    });
    req.on('error', reject);
    req.end();
  });
}

function parseTeamSlot(
  member: LcuTeamMember,
  actions: LcuAction[],
  timerPhase: string,
  includeAssignedPosition: boolean,
): DraftSlot {
  const cellId = typeof member.cellId === 'number' ? member.cellId : -1;
  const pickActions = actions.filter((a) => a.type === 'pick' && a.actorCellId === cellId);
  const completedPick = pickActions.find((a) => a.completed && (a.championId ?? 0) > 0);
  const inProgressPick = pickActions.find((a) => a.isInProgress && !a.completed);

  const memberChampId = typeof member.championId === 'number' && member.championId > 0 ? member.championId : 0;
  const completedChampId = completedPick && (completedPick.championId ?? 0) > 0 ? completedPick.championId! : 0;
  const inProgressChampId = inProgressPick && (inProgressPick.championId ?? 0) > 0 ? inProgressPick.championId! : 0;

  const championId = memberChampId || completedChampId;
  const intentId = typeof member.championPickIntent === 'number' && member.championPickIntent > 0
    ? member.championPickIntent
    : 0;

  const effectiveChampionId = championId > 0
    ? championId
    : inProgressChampId > 0
      ? inProgressChampId
      : intentId;

  let status: DraftSlot['status'] = 'empty';
  if (completedPick || (championId > 0 && timerPhase === 'FINALIZATION')) {
    status = 'locked';
  } else if (inProgressPick && (inProgressChampId > 0 || championId > 0)) {
    status = 'hovering';
  } else if (championId > 0) {
    // Some queues populate championId once locked without a matching action record
    status = pickActions.length === 0 ? 'locked' : 'hovering';
  } else if (intentId > 0) {
    status = 'intent';
  }

  const slot: DraftSlot = {
    cellId,
    championId,
    intentId,
    effectiveChampionId,
    status,
  };

  if (includeAssignedPosition) {
    const role = normalizeRole(member.assignedPosition);
    if (role) slot.assignedPosition = role;
  }

  return slot;
}

function determineTurnState(
  session: LcuChampSelectSession,
  myTeam: DraftSlot[],
  localPlayerCellId: number,
): TurnState {
  const timerPhase = (session.timer?.phase ?? '').toUpperCase();
  if (timerPhase === 'FINALIZATION') return 'FINALIZATION';

  const groups = Array.isArray(session.actions) ? session.actions : [];
  const flatActions = groups.flat();

  const mySlot = myTeam.find((s) => s.cellId === localPlayerCellId);
  const myPickCompleted = flatActions.some(
    (a) => a.type === 'pick' && a.actorCellId === localPlayerCellId && a.completed && (a.championId ?? 0) > 0,
  );
  if (myPickCompleted || mySlot?.status === 'locked') {
    return 'LOCKED';
  }

  const myActiveAction = flatActions.find(
    (a) => a.actorCellId === localPlayerCellId && a.isInProgress && !a.completed,
  );
  if (myActiveAction) {
    if (myActiveAction.type === 'ban') return 'MY_BAN';
    if (myActiveAction.type === 'pick') return 'MY_PICK';
  }

  if (timerPhase === 'PLANNING') return 'PLANNING';

  // Detect NEXT_IS_ME: check the action group immediately after the currently active group
  const activeGroupIdx = groups.findIndex((group) => group.some((a) => a.isInProgress && !a.completed));
  if (activeGroupIdx >= 0) {
    for (let i = activeGroupIdx + 1; i < groups.length; i++) {
      const group = groups[i];
      const hasIncomplete = group.some((a) => !a.completed && (a.type === 'pick' || a.type === 'ban'));
      if (!hasIncomplete) continue;
      const myNextPick = group.some(
        (a) => a.type === 'pick' && !a.completed && a.actorCellId === localPlayerCellId,
      );
      if (myNextPick) return 'NEXT_IS_ME';
      break;
    }
  }

  return 'WAITING';
}

function parseBenchChampionIds(session: LcuChampSelectSession): number[] {
  const seen = new Set<number>();
  const out: number[] = [];
  if (Array.isArray(session.benchChampions)) {
    for (const entry of session.benchChampions) {
      const id = entry?.championId;
      if (typeof id === 'number' && Number.isInteger(id) && id > 0 && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
  }
  if (Array.isArray(session.benchChampionIds)) {
    for (const id of session.benchChampionIds) {
      if (typeof id === 'number' && Number.isInteger(id) && id > 0 && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
  }
  return out;
}

export function parseChampSelectSession(
  session: LcuChampSelectSession,
  phase: string,
  patch: string,
  connected: boolean,
  extra?: {
    gameMode?: GameModeKind;
    queueId?: number;
    pickableChampionIds?: number[];
  },
): DraftState {
  const localPlayerCellId = typeof session.localPlayerCellId === 'number' ? session.localPlayerCellId : -1;
  const groups = Array.isArray(session.actions) ? session.actions : [];
  const flatActions = groups.flat();
  const timerPhase = (session.timer?.phase ?? '').toUpperCase();

  const myTeam = (session.myTeam ?? []).map((m) => parseTeamSlot(m, flatActions, timerPhase, true));
  const theirTeam = (session.theirTeam ?? []).map((m) => parseTeamSlot(m, flatActions, timerPhase, false));

  const banSet = new Set<number>();
  for (const id of session.bans?.myTeamBans ?? []) {
    if (typeof id === 'number' && id > 0) banSet.add(id);
  }
  for (const id of session.bans?.theirTeamBans ?? []) {
    if (typeof id === 'number' && id > 0) banSet.add(id);
  }
  for (const action of flatActions) {
    if (action.type === 'ban' && action.completed && typeof action.championId === 'number' && action.championId > 0) {
      banSet.add(action.championId);
    }
  }

  const timeLeftMs = Math.max(0, Number(session.timer?.adjustedTimeLeftInPhase ?? 0));
  const turnState = determineTurnState(session, myTeam, localPlayerCellId);
  const benchChampionIds = parseBenchChampionIds(session);

  return {
    source: 'lcu',
    connected,
    inChampSelect: true,
    ...(extra?.gameMode ? { gameMode: extra.gameMode } : {}),
    ...(typeof extra?.queueId === 'number' ? { queueId: extra.queueId } : {}),
    patch,
    turnState,
    phase: phase || 'ChampSelect',
    timeLeftMs,
    localPlayerCellId,
    myTeam,
    theirTeam,
    bans: Array.from(banSet),
    ...(benchChampionIds.length > 0 ? { benchChampionIds } : {}),
    ...(extra?.pickableChampionIds ? { pickableChampionIds: extra.pickableChampionIds } : {}),
    updatedAt: Date.now(),
  };
}

function buildIdleDraft(patch: string, connected: boolean, phase: string): DraftState {
  return {
    source: 'lcu',
    connected,
    inChampSelect: false,
    patch,
    turnState: 'IDLE',
    phase,
    timeLeftMs: 0,
    localPlayerCellId: -1,
    myTeam: [],
    theirTeam: [],
    bans: [],
    updatedAt: Date.now(),
  };
}

function draftSignature(d: DraftState): string {
  const bucketedTime = Math.floor(d.timeLeftMs / 1000);
  const myKey = d.myTeam
    .map((s) => `${s.cellId}:${s.championId}:${s.intentId}:${s.effectiveChampionId}:${s.status}:${s.assignedPosition ?? ''}`)
    .join(',');
  const theirKey = d.theirTeam
    .map((s) => `${s.cellId}:${s.championId}:${s.effectiveChampionId}:${s.status}`)
    .join(',');
  const benchKey = (d.benchChampionIds ?? []).join(',');
  const pickableKey = (d.pickableChampionIds ?? []).join(',');
  return `${d.connected}|${d.inChampSelect}|${d.gameMode ?? ''}|${d.queueId ?? ''}|${d.patch}|${d.turnState}|${d.phase}|${bucketedTime}|${d.localPlayerCellId}|${d.bans.join(',')}|${benchKey}|${pickableKey}|${myKey}|${theirKey}`;
}

export class LcuWatcher {
  private callbacks: LcuWatcherCallbacks;
  private customLockfilePath = '';
  private patchVersion = '';
  private creds: LcuCredentials | null = null;
  private ws: WebSocket | null = null;
  private discoveryTimer: NodeJS.Timeout | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private discovering = false;
  private running = false;
  private gameflowPhase = 'None';
  private currentGameflowSession: LcuGameflowSession | null = null;
  private localSummoner: LcuCurrentSummoner | null = null;
  private lastLocalChampId = 0;
  private lastGameflowSig = '';
  private gameflowSeq = 0;
  private modeFilter = { srDraft: true, aram: true, arena: true };
  private activeDraftVisible = false;
  private loggedChampSelectMeta = false;
  private lastStatus: LcuStatus = {
    connected: false,
    inChampSelect: false,
    message: '等待美服客户端启动...',
  };
  private lastDraft: DraftState | null = null;
  private lastDraftSig = '';
  private lastStatusSig = '';

  constructor(callbacks: LcuWatcherCallbacks) {
    this.callbacks = callbacks;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    void this.tryConnect();
    this.discoveryTimer = setInterval(() => {
      if (!this.running) return;
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        void this.tryConnect();
      }
    }, DISCOVERY_INTERVAL_MS);
  }

  stop(): void {
    this.running = false;
    this.gameflowSeq += 1;
    if (this.discoveryTimer) {
      clearInterval(this.discoveryTimer);
      this.discoveryTimer = null;
    }
    this.stopChampSelectPoll();
    this.teardownSocket();
    this.creds = null;
    this.localSummoner = null;
    this.lastGameflowSig = '';
  }

  getCredentials(): LcuCredentialsRef | null {
    if (!this.creds) return null;
    return { port: this.creds.port, password: this.creds.password };
  }

  setCustomLockfilePath(filePath: string): void {
    const next = filePath.trim();
    if (next === this.customLockfilePath) return;
    this.customLockfilePath = next;
    if (this.running && (!this.ws || this.ws.readyState !== WebSocket.OPEN)) {
      void this.tryConnect();
    }
  }

  setPatchVersion(patch: string): void {
    this.patchVersion = patch;
  }

  setModeFilter(filter: { srDraft: boolean; aram: boolean; arena: boolean }): void {
    const next = {
      srDraft: Boolean(filter.srDraft),
      aram: Boolean(filter.aram),
      arena: Boolean(filter.arena),
    };
    if (
      this.modeFilter.srDraft === next.srDraft &&
      this.modeFilter.aram === next.aram &&
      this.modeFilter.arena === next.arena
    ) {
      return;
    }
    this.modeFilter = next;
    if (this.running && this.creds && this.gameflowPhase === 'ChampSelect') {
      void this.fetchChampSelectSession();
    }
  }

  setOnlySummonersRiftDraft(enabled: boolean): void {
    this.setModeFilter(
      enabled
        ? { srDraft: true, aram: false, arena: false }
        : { srDraft: true, aram: true, arena: true },
    );
  }

  private isModeEnabled(mode: GameModeKind | null): boolean {
    if (mode === 'sr-draft') return this.modeFilter.srDraft;
    if (mode === 'aram' || mode === 'aram-mayhem') return this.modeFilter.aram;
    if (mode === 'arena') return this.modeFilter.arena;
    return false;
  }

  private setActiveDraftVisible(active: boolean): void {
    if (!active) {
      this.loggedChampSelectMeta = false;
    }
    if (this.activeDraftVisible === active) return;
    this.activeDraftVisible = active;
    this.callbacks.onActiveDraftChange?.(active);
  }

  getStatus(): LcuStatus {
    return { ...this.lastStatus };
  }

  getLastDraft(): DraftState | null {
    return this.lastDraft;
  }

  private emitStatus(status: LcuStatus): void {
    const sig = `${status.connected}|${status.inChampSelect}|${status.port ?? ''}|${status.gameflowPhase ?? ''}|${status.message}`;
    this.lastStatus = status;
    if (sig === this.lastStatusSig) return;
    this.lastStatusSig = sig;
    this.callbacks.onStatus({ ...status });
  }

  private emitDraft(draft: DraftState): void {
    const sig = draftSignature(draft);
    this.lastDraft = draft;
    if (sig === this.lastDraftSig) return;
    this.lastDraftSig = sig;
    this.callbacks.onDraftUpdate(draft);
  }

  private startChampSelectPoll(): void {
    if (this.pollTimer) return;
    this.pollTimer = setInterval(() => {
      void this.fetchChampSelectSession();
    }, CHAMP_SELECT_POLL_MS);
  }

  private stopChampSelectPoll(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private teardownSocket(): void {
    if (this.ws) {
      const sock = this.ws;
      this.ws = null;
      sock.removeAllListeners();
      sock.on('error', () => {
        // Absorb errors emitted when terminating a CONNECTING socket
      });
      try {
        sock.terminate();
      } catch {
        // Ignore close errors
      }
    }
  }

  private async tryConnect(): Promise<void> {
    if (!this.running || this.discovering) return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    this.discovering = true;
    try {
      let creds = readLockfileCredentials(this.customLockfilePath);
      if (!creds) {
        creds = await discoverCredentialsViaWmi();
      }

      if (!creds || !this.running) {
        this.emitStatus({
          connected: false,
          inChampSelect: false,
          message: '等待美服客户端启动...',
        });
        return;
      }

      this.creds = creds;
      this.connectWebSocket(creds);
    } finally {
      this.discovering = false;
    }
  }

  private connectWebSocket(creds: LcuCredentials): void {
    this.teardownSocket();

    const auth = Buffer.from(`riot:${creds.password}`, 'utf8').toString('base64');
    const url = `wss://127.0.0.1:${creds.port}/`;
    let ws: WebSocket;
    try {
      ws = new WebSocket(url, {
        headers: { Authorization: `Basic ${auth}` },
        rejectUnauthorized: false,
        handshakeTimeout: 3000,
      });
    } catch {
      this.creds = null;
      if (this.running) {
        this.emitStatus({
          connected: false,
          inChampSelect: false,
          message: '客户端连接失败，正在重试...',
        });
      }
      return;
    }

    this.ws = ws;

    ws.on('open', () => {
      if (this.ws !== ws || !this.running) return;
      // Subscribe to read-only champ select & gameflow events
      try {
        ws.send(JSON.stringify([5, 'OnJsonApiEvent_lol-champ-select_v1_session']));
        ws.send(JSON.stringify([5, 'OnJsonApiEvent_lol-gameflow_v1_gameflow-phase']));
        ws.send(JSON.stringify([5, 'OnJsonApiEvent_lol-gameflow_v1_session']));
      } catch {
        this.teardownSocket();
        this.creds = null;
        this.currentGameflowSession = null;
        this.localSummoner = null;
        this.stopChampSelectPoll();
        const prevPhase = this.gameflowPhase;
        this.gameflowPhase = 'None';
        this.lastGameflowSig = '';
        this.setActiveDraftVisible(false);
        if (this.running) {
          this.emitStatus({
            connected: false,
            inChampSelect: false,
            message: '客户端连接断开，正在重连...',
          });
          if (this.lastDraft?.inChampSelect) {
            this.emitDraft(buildIdleDraft(this.patchVersion, false, 'None'));
          }
          if (prevPhase !== 'None') {
            this.emitGameflowInfo('None', null);
          }
        }
        return;
      }

      this.emitStatus({
        connected: true,
        inChampSelect: false,
        port: creds.port,
        gameflowPhase: this.gameflowPhase,
        message: '美服客户端已连接',
      });

      void this.bootstrapState();
    });

    ws.on('message', (raw) => {
      if (this.ws !== ws || !this.running) return;
      this.handleWsMessage(raw.toString('utf8'));
    });

    ws.on('close', () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.creds = null;
      this.currentGameflowSession = null;
      this.localSummoner = null;
      this.stopChampSelectPoll();
      const prevPhase = this.gameflowPhase;
      this.gameflowPhase = 'None';
      this.lastGameflowSig = '';
      this.setActiveDraftVisible(false);
      if (this.running) {
        this.emitStatus({
          connected: false,
          inChampSelect: false,
          message: '客户端连接断开，正在重连...',
        });
        if (this.lastDraft?.inChampSelect) {
          this.emitDraft(buildIdleDraft(this.patchVersion, false, 'None'));
        }
        if (prevPhase !== 'None') {
          this.emitGameflowInfo('None', null);
        }
      }
    });

    ws.on('error', () => {
      if (this.ws === ws) {
        this.creds = null;
      }
      // Close event handles cleanup & reconnect; avoid unhandled error crash
    });
  }

  private async refreshGameflowSession(creds: LcuCredentials): Promise<LcuGameflowSession | null> {
    try {
      const sessRes = await lcuGetJson<LcuGameflowSession>(creds, '/lol-gameflow/v1/session');
      if (this.creds !== creds || !this.running) return null;
      if (sessRes.data && typeof sessRes.data === 'object') {
        this.currentGameflowSession = sessRes.data;
        if (typeof sessRes.data.phase === 'string') {
          this.gameflowPhase = sessRes.data.phase || 'None';
        }
        return sessRes.data;
      }
    } catch {
      // Non-fatal
    }
    return this.currentGameflowSession;
  }

  private emitGameflowInfo(phase: string, session: LcuGameflowSession | null): void {
    const info = buildGameflowMatchInfo(phase, session, {
      summonerId: this.localSummoner?.summonerId,
      puuid: this.localSummoner?.puuid,
      lastLocalChampId: this.lastLocalChampId || undefined,
    });
    const sig = gameflowMatchInfoSignature(info);
    if (sig === this.lastGameflowSig) return;
    this.lastGameflowSig = sig;
    this.callbacks.onGameflowChange?.(info);
  }

  private async refreshLocalSummoner(creds: LcuCredentials): Promise<void> {
    if (this.localSummoner?.puuid || this.localSummoner?.summonerId) return;
    try {
      const res = await lcuGetJson<LcuCurrentSummoner>(creds, '/lol-summoner/v1/current-summoner');
      if (this.creds !== creds || !this.running) return;
      if (res.data && typeof res.data === 'object') {
        this.localSummoner = {
          summonerId: typeof res.data.summonerId === 'number' ? res.data.summonerId : undefined,
          puuid: typeof res.data.puuid === 'string' ? res.data.puuid : undefined,
        };
      }
    } catch {
      // Non-fatal
    }
  }

  private async bootstrapState(): Promise<void> {
    const creds = this.creds;
    if (!creds || !this.running) return;
    await Promise.all([
      this.refreshGameflowSession(creds),
      this.refreshLocalSummoner(creds),
    ]);
    if (this.creds !== creds || !this.running) return;
    try {
      const phaseRes = await lcuGetJson<string>(creds, '/lol-gameflow/v1/gameflow-phase');
      if (this.creds !== creds || !this.running) return;
      if (typeof phaseRes.data === 'string') {
        this.handlePhaseChange(phaseRes.data);
      } else if (this.gameflowPhase) {
        this.emitGameflowInfo(this.gameflowPhase, this.currentGameflowSession);
      }
    } catch {
      // Non-fatal; fallback to direct session check
    }
    await this.fetchChampSelectSession();
  }

  private async applyChampSelectSession(session: LcuChampSelectSession, creds: LcuCredentials): Promise<void> {
    let gf = this.currentGameflowSession;
    if (!gf) {
      gf = await this.refreshGameflowSession(creds);
      if (this.creds !== creds || !this.running) return;
    }

    const mode = classifyGameMode(gf);
    const queueId = typeof gf?.gameData?.queue?.id === 'number' ? gf.gameData.queue.id : undefined;

    if (!mode || !this.isModeEnabled(mode)) {
      this.stopChampSelectPoll();
      this.setActiveDraftVisible(false);
      if (this.lastDraft?.inChampSelect) {
        this.emitDraft(buildIdleDraft(this.patchVersion, true, this.gameflowPhase));
      }
      this.emitStatus({
        connected: true,
        inChampSelect: false,
        port: creds.port,
        gameflowPhase: this.gameflowPhase,
        message: mode
          ? `美服已连接 · ${GAME_MODE_LABELS_ZH[mode]}自动弹出已关闭`
          : '美服已连接 · 非支持选人模式已跳过',
      });
      return;
    }

    let pickableChampionIds: number[] | undefined;
    const rawBenchIds = parseBenchChampionIds(session);
    const needsPickable =
      mode === 'arena' ||
      ((mode === 'aram' || mode === 'aram-mayhem') && (!session.benchEnabled || rawBenchIds.length === 0));
    if (needsPickable) {
      try {
        const pickRes = await lcuGetJson<number[]>(creds, '/lol-champ-select/v1/pickable-champion-ids');
        if (this.creds !== creds || !this.running) return;
        if (Array.isArray(pickRes.data)) {
          pickableChampionIds = Array.from(
            new Set(pickRes.data.filter((id) => typeof id === 'number' && Number.isInteger(id) && id > 0)),
          );
        }
      } catch {
        // Non-fatal; scoring gracefully falls back when pickable-champion-ids is unavailable
      }
    }

    const draft = parseChampSelectSession(session, 'ChampSelect', this.patchVersion, true, {
      gameMode: mode,
      queueId,
      pickableChampionIds,
    });
    const localSlot = draft.myTeam.find((s) => s.cellId === draft.localPlayerCellId);
    if (localSlot && localSlot.effectiveChampionId > 0) {
      this.lastLocalChampId = localSlot.effectiveChampionId;
    }
    if (!this.loggedChampSelectMeta) {
      this.loggedChampSelectMeta = true;
      const me = draft.myTeam.find((s) => s.cellId === draft.localPlayerCellId);
      const allyChampCount = draft.myTeam.filter(
        (s) => s.cellId !== draft.localPlayerCellId && s.effectiveChampionId > 0,
      ).length;
      this.callbacks.onChampSelectMeta?.({
        mode,
        queueId: queueId ?? null,
        timerPhase: session.timer?.phase ?? null,
        benchEnabled: Boolean(session.benchEnabled),
        benchCount: rawBenchIds.length,
        pickableCount: pickableChampionIds?.length ?? null,
        myChampId: me?.effectiveChampionId ?? 0,
        allyChampCount,
        sessionKeys: Object.keys(session),
      });
    }
    this.gameflowPhase = 'ChampSelect';
    this.startChampSelectPoll();
    this.emitStatus({
      connected: true,
      inChampSelect: true,
      port: creds.port,
      gameflowPhase: 'ChampSelect',
      message: `已捕获选人 · ${GAME_MODE_LABELS_ZH[mode]}`,
    });
    this.emitDraft(draft);
    this.setActiveDraftVisible(true);
  }

  private async fetchChampSelectSession(): Promise<void> {
    const creds = this.creds;
    if (!creds || !this.running) return;
    try {
      const res = await lcuGetJson<LcuChampSelectSession>(creds, '/lol-champ-select/v1/session');
      if (this.creds !== creds || !this.running) return;
      if (res.status === 404 || !res.data) {
        this.setActiveDraftVisible(false);
        if (this.lastDraft?.inChampSelect) {
          this.emitDraft(buildIdleDraft(this.patchVersion, true, this.gameflowPhase));
        }
        if (this.gameflowPhase !== 'ChampSelect') {
          this.stopChampSelectPoll();
        }
        this.emitStatus({
          connected: true,
          inChampSelect: false,
          port: creds.port,
          gameflowPhase: this.gameflowPhase,
          message: '美服客户端已连接 · 待机中',
        });
        return;
      }

      await this.applyChampSelectSession(res.data, creds);
    } catch {
      // Transient REST failure; WS or next poll tick will retry
    }
  }

  private handlePhaseChange(phase: string): void {
    const nextPhase = phase || 'None';
    const seq = ++this.gameflowSeq;
    this.gameflowPhase = nextPhase;
    const inChampSelect = nextPhase === 'ChampSelect';

    if (nextPhase === 'None' || nextPhase === 'Lobby' || nextPhase === 'Matchmaking') {
      this.lastLocalChampId = 0;
    }

    if (inChampSelect) {
      this.emitGameflowInfo(nextPhase, this.currentGameflowSession);
      void this.fetchChampSelectSession();
    } else {
      this.stopChampSelectPoll();
      this.setActiveDraftVisible(false);
      this.emitStatus({
        connected: true,
        inChampSelect: false,
        port: this.creds?.port,
        gameflowPhase: nextPhase,
        message: '美服客户端已连接 · 待机中',
      });
      if (this.lastDraft?.inChampSelect) {
        this.emitDraft(buildIdleDraft(this.patchVersion, true, nextPhase));
      }

      if (GAMEFLOW_SESSION_FETCH_PHASES.has(nextPhase) && this.creds) {
        const creds = this.creds;
        void (async () => {
          await Promise.all([
            this.refreshGameflowSession(creds),
            this.refreshLocalSummoner(creds),
          ]);
          if (seq !== this.gameflowSeq || this.creds !== creds || !this.running) return;
          this.emitGameflowInfo(nextPhase, this.currentGameflowSession);
        })();
      } else {
        this.emitGameflowInfo(nextPhase, this.currentGameflowSession);
      }
    }
  }

  private handleWsMessage(text: string): void {
    if (!text) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return;
    }

    if (!Array.isArray(parsed) || parsed.length < 3) return;
    const [, eventName, payload] = parsed;
    if (!payload || typeof payload !== 'object') return;

    const eventPayload = payload as {
      uri?: string;
      eventType?: string;
      data?: unknown;
    };

    if (
      eventName === 'OnJsonApiEvent_lol-gameflow_v1_session' ||
      eventPayload.uri === '/lol-gameflow/v1/session'
    ) {
      if (eventPayload.eventType === 'Delete' || !eventPayload.data) {
        this.currentGameflowSession = null;
        this.setActiveDraftVisible(false);
        this.emitGameflowInfo(this.gameflowPhase, null);
        return;
      }
      if (typeof eventPayload.data === 'object') {
        const gf = eventPayload.data as LcuGameflowSession;
        this.currentGameflowSession = gf;
        if (typeof gf.phase === 'string' && gf.phase !== this.gameflowPhase) {
          this.handlePhaseChange(gf.phase);
        } else {
          this.emitGameflowInfo(this.gameflowPhase, gf);
        }
      }
      return;
    }

    if (
      eventName === 'OnJsonApiEvent_lol-gameflow_v1_gameflow-phase' ||
      eventPayload.uri === '/lol-gameflow/v1/gameflow-phase'
    ) {
      if (typeof eventPayload.data === 'string') {
        this.handlePhaseChange(eventPayload.data);
      }
      return;
    }

    if (
      eventName === 'OnJsonApiEvent_lol-champ-select_v1_session' ||
      eventPayload.uri === '/lol-champ-select/v1/session'
    ) {
      if (eventPayload.eventType === 'Delete' || !eventPayload.data) {
        this.stopChampSelectPoll();
        this.setActiveDraftVisible(false);
        this.emitStatus({
          connected: true,
          inChampSelect: false,
          port: this.creds?.port,
          gameflowPhase: this.gameflowPhase === 'ChampSelect' ? 'None' : this.gameflowPhase,
          message: '美服客户端已连接 · 待机中',
        });
        this.emitDraft(buildIdleDraft(this.patchVersion, true, this.gameflowPhase));
        return;
      }

      if (this.creds) {
        void this.applyChampSelectSession(eventPayload.data as LcuChampSelectSession, this.creds);
      }
    }
  }
}
