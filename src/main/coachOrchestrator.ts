import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  COACH_REMAKE_THRESHOLD_SEC,
  type AugmentCardOcr,
  type AugmentHistoryEntry,
  type CoachHotkeyPreset,
  type CoachLedgerEntry,
  type CoachLifecyclePhase,
  type CoachStatusState,
  type CoachTrigger,
  type DebriefQaTurn,
  type EnemyLegendaryCompletion,
  type FinalizedCompContext,
  type FinalizedTeamMember,
  type GamePlanResult,
  type IAugmentOcrService,
  type ICoachMemoryStore,
  type ITtsService,
  type LcuCredentialsRef,
  type LcuGameflowMatchInfo,
  type LiveCoachUtterance,
  type LiveEventRecord,
  type LiveGameSnapshot,
  type LivePlayerSnapshot,
  type LiveSimAction,
  type MatchEventLogSummary,
  type PillDisplayEvent,
  type PostGameBundle,
  type TtsAudioPayload,
} from '../shared/coachTypes';
import {
  createDetectorState,
  detectTurningPoints,
  matchesPlayerName,
} from '../shared/turningPointDetector';
import { selectCoachLaneRoute, type CoachLaneKind } from '../shared/llmRouting';
import type {
  AppSettings,
  DraftState,
  EffortLevel,
  GameModeKind,
  PatchSnapshot,
  Role,
} from '../shared/types';
import {
  AgyStreamPool,
  AgyStreamPreResponseError,
  isStreamPoolSupported,
  type StreamPoolSessionMode,
} from './agyStreamPool';
import {
  formatAuthFriendlyError,
  getCoachGatewayLaneTurnCount,
  isCoachGatewayLaneBusy,
  prewarmCoachGateway,
  retireCoachGatewayLane,
  runCoachGatewayTurn,
} from './coachLlmGateway';
import {
  buildDebriefQaPrompt,
  buildGamePlanPrompt,
  buildLiveCoachTurnPrompt,
  buildMatchCoachHeaderPrompt,
  buildPostGameDebriefPrompt,
  extractAugmentRecommendation,
  parseDebriefQaResponse,
  parseGamePlanResponse,
  parseLiveUtteranceResponse,
  parsePostGameDebriefResponse,
} from './coachPrompts';
import { fetchPostGameBundle } from './postGameFetcher';

export const COACH_MODELS = {
  gameplan: 'gemini-4-neon-medium',
  live: 'gemini-helium-medium',
  postgame: 'gemini-4-neon-high',
  debriefQa: 'gemini-4-neon-medium',
} as const;

const MATCH_COACH_MAX_TURNS = 18;
const MATCH_COACH_IDLE_TTL_MS = 900_000; // 15 min
const GAMEPLAN_TIMEOUT_MS = 38_000;
const LIVE_TURN_TIMEOUT_MS = 22_000;
const POSTGAME_TIMEOUT_MS = 120_000;
const DEBRIEF_QA_TIMEOUT_MS = 45_000;
const MAX_DEBRIEF_QA_TURNS = 3;
const K1_VOICE_DEADLINE_SEC = 60;
const DEATH_SPEAK_MIN_REMAINING_SEC = 3;
const MAX_RECENT_UTTERANCES = 10;
const SANDBOX_DIR = path.join(os.tmpdir(), 'lol-bot-advisor-llm-empty');

export interface CoachLlmRunRequest {
  laneKey: string;
  laneKind?: CoachLaneKind;
  model: string;
  effort?: EffortLevel;
  fallbackModel?: string;
  sessionMode: StreamPoolSessionMode;
  maxTurns?: number;
  idleTtlMs?: number;
  prompt: string;
  fallbackFullPrompt?: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface CoachLlmRunResult {
  text: string;
  model: string;
}

export type CoachLlmRunner = (req: CoachLlmRunRequest) => Promise<CoachLlmRunResult>;

export interface CoachOrchestratorDeps {
  getSettings: () => AppSettings;
  getPatch: () => PatchSnapshot | null;
  ttsService: ITtsService;
  augmentOcr: IAugmentOcrService;
  memoryStore: ICoachMemoryStore;
  getLcuCredentials: () => LcuCredentialsRef | null;
  getLiveEventLog?: () => MatchEventLogSummary | null;
  getUserPlaybook?: () => string;
  onStateChange: (state: CoachStatusState) => void;
  onEmitTts: (payload: TtsAudioPayload) => void;
  onEmitPill: (event: PillDisplayEvent) => void;
  log?: (event: string, detail?: unknown) => void;
  // Optional dependency injection overrides for tests:
  pool?: AgyStreamPool;
  llmRunner?: CoachLlmRunner;
  postGameFetcher?: typeof fetchPostGameBundle;
  nowFn?: () => number;
}

interface InFlightLiveTask {
  trigger: CoachTrigger;
  supersededByUserRequest: boolean;
}

interface SimSessionState {
  matchId: string;
  gameMode: GameModeKind;
  nextEventId: number;
  gameTime: number;
  nowOffsetMs: number;
  lastSnapshot: LiveGameSnapshot | null;
  enemyDrags: number;
  goldFlipped: boolean;
  myDeaths: number;
}

function fileExists(filePath: string): boolean {
  try {
    return Boolean(filePath) && fs.existsSync(filePath) && fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function resolveAgyExecutable(settings: AppSettings): string {
  const custom = settings.agyPath.trim();
  if (custom && fileExists(custom)) return custom;

  const localAppData = process.env.LOCALAPPDATA || '';
  const userProfile = process.env.USERPROFILE || os.homedir();
  const candidates = [
    ...(localAppData
      ? [
          path.join(localAppData, 'agy', 'bin', 'agy.exe'),
          path.join(localAppData, 'agy', 'bin', 'agy.cmd'),
        ]
      : []),
    path.join(userProfile, '.local', 'bin', 'agy.exe'),
    path.join(userProfile, '.local', 'bin', 'agy.cmd'),
  ];
  for (const p of candidates) {
    if (fileExists(p)) return p;
  }

  const pathEnv = process.env.PATH || process.env.Path || '';
  for (const dir of pathEnv.split(path.delimiter).filter(Boolean)) {
    for (const ext of process.platform === 'win32' ? ['.exe', '.cmd', '.bat'] : ['']) {
      const candidate = path.join(dir, `agy${ext}`);
      if (fileExists(candidate)) return candidate;
    }
  }
  return '';
}

function resolveLaneKind(laneKey: string): CoachLaneKind {
  if (laneKey === 'gameplan') return 'gameplan';
  if (laneKey === 'postgame') return 'postgame';
  if (laneKey === 'debrief-qa' || laneKey.startsWith('debrief-qa:')) return 'debrief-qa';
  return 'match-coach';
}

function ensureSandboxDir(): string {
  fs.mkdirSync(SANDBOX_DIR, { recursive: true });
  return SANDBOX_DIR;
}

function mapRawGameModeToKind(rawMode: string | undefined, fallback?: GameModeKind): GameModeKind {
  const upper = (rawMode ?? '').toUpperCase();
  if (upper === 'KIWI' || upper === 'ARAM-MAYHEM') return 'aram-mayhem';
  if (upper === 'ARAM') return 'aram';
  if (upper === 'CHERRY' || upper === 'ARENA') return 'arena';
  if (upper === 'CLASSIC' || upper === 'SR-DRAFT') return 'sr-draft';
  return fallback ?? 'sr-draft';
}

function computeCompKey(allyIds: number[], enemyIds: number[]): string {
  const a = [...allyIds].filter((n) => n > 0).sort((x, y) => x - y).join(',');
  const e = [...enemyIds].filter((n) => n > 0).sort((x, y) => x - y).join(',');
  return `${a}|${e}`;
}

function lookupChampNames(
  champId: number,
  patch: PatchSnapshot | null,
): { zhName: string; enName: string } {
  const info = champId > 0 ? patch?.champions[champId] : undefined;
  return {
    zhName: info?.zhName || `#${champId}`,
    enName: info?.enName || `Champ${champId}`,
  };
}

function hashStrings(parts: string[]): string {
  return crypto
    .createHash('sha1')
    .update(parts.map((s) => s.trim().toLowerCase().replace(/\s+/g, ' ')).join('|'), 'utf8')
    .digest('hex');
}

function findMyPlayerInSnap(snap: LiveGameSnapshot): LivePlayerSnapshot | null {
  const myId = snap.myRiotId.toLowerCase();
  return (
    snap.allPlayers.find(
      (p) =>
        (myId && p.riotId.toLowerCase() === myId) ||
        (myId && p.summonerName.toLowerCase() === myId),
    ) ??
    snap.allPlayers.find((p) => p.team === snap.myTeam) ??
    null
  );
}

function isProactiveKind(kind: CoachTrigger['kind']): boolean {
  return kind === 'DEATH_REVIEW' || kind === 'SWING_CALL' || kind === 'THREAT_ADAPT';
}

function makeDefaultPlayer(
  opts: Partial<LivePlayerSnapshot> & {
    riotId: string;
    championName: string;
    zhName: string;
    team: 'ORDER' | 'CHAOS';
    position: string;
    championId?: number;
  },
): LivePlayerSnapshot {
  const items = opts.items ?? [];
  const combatGold = items.reduce(
    (sum, it) => (it.consumable ? sum : sum + it.price * Math.max(1, it.count)),
    0,
  );
  return {
    riotId: opts.riotId,
    summonerName: opts.summonerName ?? opts.riotId.split('#')[0],
    championName: opts.championName,
    rawChampionName: opts.rawChampionName ?? `game_character_displayname_${opts.championName}`,
    championId: opts.championId,
    zhName: opts.zhName,
    team: opts.team,
    position: opts.position,
    level: opts.level ?? 6,
    isDead: opts.isDead ?? false,
    respawnTimer: opts.respawnTimer ?? 0,
    kills: opts.kills ?? 0,
    deaths: opts.deaths ?? 0,
    assists: opts.assists ?? 0,
    creepScore: opts.creepScore ?? 45,
    wardScore: opts.wardScore ?? 4,
    keystoneName: opts.keystoneName,
    spellOne: opts.spellOne ?? 'Flash',
    spellTwo: opts.spellTwo ?? 'Barrier',
    items,
    combatGold,
  };
}

export class CoachOrchestrator {
  private readonly deps: CoachOrchestratorDeps;
  private readonly injectedPool?: AgyStreamPool;
  private readonly postGameFetcher: typeof fetchPostGameBundle;
  private readonly nowFn: () => number;

  private state: CoachStatusState;
  private detectorState = createDetectorState();

  private currentMatchId: string | null = null;
  private currentGameId: number | undefined = undefined;
  private currentGameflowPhase = 'None';
  private currentComp: FinalizedCompContext | null = null;
  private lastDraft: DraftState | null = null;
  private lastDraftSummary: string | undefined = undefined;
  private lastLiveSnapshot: LiveGameSnapshot | null = null;
  private liveEventLog: MatchEventLogSummary | null = null;
  private recentLiveEvents: LiveEventRecord[] = [];
  private seenLiveEventIds = new Set<number>();

  private coachLedger: CoachLedgerEntry[] = [];
  private augmentHistory: AugmentHistoryEntry[] = [];
  private lastAugmentOcrHash = '';
  private lastAugmentCards: AugmentCardOcr[] | undefined = undefined;
  private augmentScanInFlight = false;
  private lastAugmentUtteranceByHash = new Map<string, LiveCoachUtterance>();

  private activePlanAbort: AbortController | null = null;
  private activePlanCompKey = '';
  private pendingColdAttachComp: FinalizedCompContext | null = null;
  private activeDebriefAbort: AbortController | null = null;
  private activeDebriefQaAbort: AbortController | null = null;
  private lastDebriefBundle: PostGameBundle | null = null;
  private debriefedMatchIds = new Set<string>();
  private matchHeaderSeededLane = '';

  private inFlightLive: InFlightLiveTask | null = null;
  private queuedLive: CoachTrigger | null = null;
  private utteranceSeq = 0;
  private disposed = false;

  private sim: SimSessionState | null = null;

  constructor(deps: CoachOrchestratorDeps) {
    this.deps = deps;
    this.injectedPool = deps.pool;
    this.postGameFetcher = deps.postGameFetcher ?? fetchPostGameBundle;
    this.nowFn = deps.nowFn ?? (() => Date.now());

    const initialSettings = deps.getSettings();
    const initialHabits = deps.memoryStore.getRecentHabits(5);

    this.state = {
      phase: 'standby',
      matchId: null,
      liveConnected: false,
      simActive: false,
      muted: false,
      hotkeysActive: false,
      hotkeyPreset: initialSettings.coachHotkeyPreset ?? 'f6-f8',
      hotkeyStatus: { askNow: false, augmentScan: false, muteToggle: false },
      gamePlanStatus: 'idle',
      gamePlan: null,
      liveBusy: false,
      liveGameTimeSec: 0,
      recentUtterances: [],
      debriefStatus: 'idle',
      debriefDeathTimesSec: [],
      debriefDurationSec: 0,
      debrief: null,
      debriefQa: [],
      debriefQaBusy: false,
      lastHabit: deps.memoryStore.getLatestHabit(),
      habits: initialHabits,
    };
  }

  getState(): CoachStatusState {
    return {
      ...this.state,
      hotkeyStatus: { ...this.state.hotkeyStatus },
      recentUtterances: [...this.state.recentUtterances],
      debriefDeathTimesSec: [...this.state.debriefDeathTimesSec],
      debriefQa: [...(this.state.debriefQa ?? [])],
      habits: [...(this.state.habits ?? [])],
    };
  }

  private emitState(patch?: Partial<CoachStatusState>): void {
    if (this.disposed) return;
    const prevPhase = this.state.phase;
    if (patch) {
      this.state = { ...this.state, ...patch };
    }
    if (patch?.phase && patch.phase !== prevPhase) {
      this.deps.log?.('coach-phase-change', {
        from: prevPhase,
        to: patch.phase,
        matchId: this.state.matchId,
        simActive: this.state.simActive,
      });
    }
    this.deps.onStateChange(this.getState());
  }

  private getMatchCoachLaneKey(matchId?: string | null): string {
    return `match-coach:${matchId || this.currentMatchId || 'default'}`;
  }

  private retireLane(laneKey: string): void {
    if (this.injectedPool) {
      this.injectedPool.retireLane(laneKey);
      return;
    }
    if (this.deps.llmRunner) return;
    retireCoachGatewayLane(laneKey);
  }

  private getLaneTurnCount(laneKey: string): number {
    if (this.injectedPool) {
      return this.injectedPool.getLaneTurnCount(laneKey);
    }
    if (this.deps.llmRunner) {
      return this.matchHeaderSeededLane === laneKey ? 1 : 0;
    }
    return getCoachGatewayLaneTurnCount(laneKey);
  }

  isLaneBusy(laneKey: string): boolean {
    if (this.injectedPool) {
      return this.injectedPool.isLaneBusy(laneKey);
    }
    if (this.deps.llmRunner) {
      return Boolean(this.inFlightLive);
    }
    return isCoachGatewayLaneBusy(laneKey);
  }

  private async runLlm(req: CoachLlmRunRequest): Promise<CoachLlmRunResult> {
    if (this.deps.llmRunner) {
      return this.deps.llmRunner(req);
    }

    const settings = this.deps.getSettings();
    if (this.injectedPool) {
      const agyPath = resolveAgyExecutable(settings);
      if (!agyPath) {
        throw new Error('未检测到 agy CLI，请在设置中确认 Antigravity CLI 路径');
      }
      if (!isStreamPoolSupported(agyPath)) {
        throw new AgyStreamPreResponseError('当前 agy 路径不支持 stream-json 连接池');
      }

      const res = await this.injectedPool.runTurn({
        agyPath,
        sandboxDir: ensureSandboxDir(),
        model: req.model,
        laneKey: req.laneKey,
        sessionMode: req.sessionMode,
        maxTurns: req.maxTurns,
        idleTtlMs: req.idleTtlMs,
        prompt: req.prompt,
        timeoutMs: req.timeoutMs,
        signal: req.signal,
      });
      return { text: res.text, model: req.model };
    }

    const gatewayReq: Parameters<typeof runCoachGatewayTurn>[0] & {
      fallbackFullPrompt?: string;
    } = {
      laneKey: req.laneKey,
      laneKind: req.laneKind ?? resolveLaneKind(req.laneKey),
      sessionMode: req.sessionMode,
      prompt: req.prompt,
      ...(req.fallbackFullPrompt ? { fallbackFullPrompt: req.fallbackFullPrompt } : {}),
      timeoutMs: req.timeoutMs,
      maxTurns: req.maxTurns,
      idleTtlMs: req.idleTtlMs,
      signal: req.signal,
    };
    const res = await runCoachGatewayTurn(gatewayReq, settings);
    return { text: res.text, model: res.model };
  }

  private prewarmGamePlanLane(): void {
    if (this.deps.llmRunner || this.injectedPool) return;
    prewarmCoachGateway('gameplan', 'gameplan', this.deps.getSettings());
  }

  private prewarmMatchCoachLane(matchId: string): void {
    if (this.deps.llmRunner) return;
    const settings = this.deps.getSettings();
    const laneKey = this.getMatchCoachLaneKey(matchId);
    if (this.injectedPool) {
      const agyPath = resolveAgyExecutable(settings);
      if (!agyPath || !isStreamPoolSupported(agyPath)) return;
      const route = selectCoachLaneRoute('match-coach', settings);
      this.injectedPool.prewarm({
        agyPath,
        sandboxDir: ensureSandboxDir(),
        model: route.model || COACH_MODELS.live,
        laneKey,
        sessionMode: 'stateful',
        maxTurns: MATCH_COACH_MAX_TURNS,
        idleTtlMs: MATCH_COACH_IDLE_TTL_MS,
      });
      return;
    }
    prewarmCoachGateway('match-coach', laneKey, settings);
  }

  private resetForNewMatch(
    matchId: string,
    gameMode?: GameModeKind,
    preservePlanLedger = false,
  ): void {
    const prevMatchId = this.currentMatchId;
    if (prevMatchId && prevMatchId !== matchId) {
      this.retireLane(this.getMatchCoachLaneKey(prevMatchId));
    }
    if (this.activeDebriefAbort) {
      this.activeDebriefAbort.abort();
      this.activeDebriefAbort = null;
    }
    if (this.activeDebriefQaAbort) {
      this.activeDebriefQaAbort.abort();
      this.activeDebriefQaAbort = null;
    }
    this.lastDebriefBundle = null;
    this.pendingColdAttachComp = null;
    this.currentMatchId = matchId;
    this.detectorState = createDetectorState();
    this.lastLiveSnapshot = null;
    this.liveEventLog = null;
    this.recentLiveEvents = [];
    this.seenLiveEventIds.clear();
    this.coachLedger = preservePlanLedger
      ? this.coachLedger.filter((entry) => entry.kind === 'GAME_PLAN')
      : [];
    this.augmentHistory = [];
    this.lastAugmentOcrHash = '';
    this.lastAugmentCards = undefined;
    this.lastAugmentUtteranceByHash.clear();
    this.queuedLive = null;
    this.matchHeaderSeededLane = '';

    const updatedPlan =
      preservePlanLedger && this.state.gamePlan
        ? { ...this.state.gamePlan, matchId }
        : this.state.gamePlan;

    this.emitState({
      matchId,
      ...(gameMode ? { gameMode } : {}),
      ...(preservePlanLedger && updatedPlan ? { gamePlan: updatedPlan } : {}),
      liveGameTimeSec: 0,
      recentUtterances: [],
      debriefStatus: 'idle',
      debriefSkippedReason: undefined,
      debriefStartedAt: undefined,
      debriefElapsedMs: undefined,
      debriefWin: undefined,
      debriefMyChampionId: undefined,
      debriefMyChampionZh: undefined,
      debriefDeathTimesSec: [],
      debriefDurationSec: 0,
      debrief: null,
      debriefQa: [],
      debriefQaBusy: false,
      debriefQaError: undefined,
      lastHabit: this.deps.memoryStore.getLatestHabit(),
      habits: this.deps.memoryStore.getRecentHabits(5),
      error: undefined,
    });
  }

  private clearPlanSilently(nextPhase: CoachLifecyclePhase): void {
    if (this.activePlanAbort) {
      this.activePlanAbort.abort();
      this.activePlanAbort = null;
    }
    this.activePlanCompKey = '';
    this.currentComp = null;
    this.emitState({
      phase: nextPhase,
      gamePlanStatus: 'idle',
      gamePlan: null,
      error: undefined,
    });
  }

  private buildCompFromDraft(draft: DraftState, matchId: string): FinalizedCompContext | null {
    const patch = this.deps.getPatch();
    const mySlot = draft.myTeam.find((s) => s.cellId === draft.localPlayerCellId);
    const myChampId = mySlot?.effectiveChampionId ?? 0;
    if (myChampId <= 0) return null;

    const allies: FinalizedTeamMember[] = draft.myTeam
      .filter((s) => s.effectiveChampionId > 0)
      .map((s) => {
        const names = lookupChampNames(s.effectiveChampionId, patch);
        return {
          championId: s.effectiveChampionId,
          zhName: names.zhName,
          enName: names.enName,
          role: s.manualRoleOverride ?? s.assignedPosition,
          isMe: s.cellId === draft.localPlayerCellId,
        };
      });

    const enemies: FinalizedTeamMember[] = draft.theirTeam
      .filter((s) => s.effectiveChampionId > 0)
      .map((s) => {
        const names = lookupChampNames(s.effectiveChampionId, patch);
        return {
          championId: s.effectiveChampionId,
          zhName: names.zhName,
          enName: names.enName,
          role: s.manualRoleOverride ?? s.inferredRole,
        };
      });

    const myNames = lookupChampNames(myChampId, patch);
    const mode = draft.gameMode ?? 'sr-draft';
    return {
      matchId,
      compKey: computeCompKey(
        allies.map((a) => a.championId),
        enemies.map((e) => e.championId),
      ),
      gameMode: mode,
      myRole: mySlot?.manualRoleOverride ?? mySlot?.assignedPosition,
      myChampionId: myChampId,
      myChampionZh: myNames.zhName,
      allies,
      enemies,
      ...(this.lastDraftSummary ? { draftSummary: this.lastDraftSummary } : {}),
    };
  }

  private buildCompFromGameflow(info: LcuGameflowMatchInfo, matchId: string): FinalizedCompContext | null {
    const patch = this.deps.getPatch();
    const mode = info.gameMode ?? mapRawGameModeToKind(info.rawGameMode, this.lastDraft?.gameMode);

    if (info.teamOne.length === 0 && info.teamTwo.length === 0) {
      return this.lastDraft ? this.buildCompFromDraft(this.lastDraft, matchId) : null;
    }

    const myTeamId = info.myTeamId ?? 100;
    const rawAllies = myTeamId === 100 ? info.teamOne : info.teamTwo;
    const rawEnemies = myTeamId === 100 ? info.teamTwo : info.teamOne;

    const localChampId =
      info.localChampionId ??
      this.lastDraft?.myTeam.find((s) => s.cellId === this.lastDraft?.localPlayerCellId)
        ?.effectiveChampionId ??
      rawAllies[0]?.championId ??
      0;

    if (localChampId <= 0) return null;

    const toMember = (entry: LcuGameflowMatchInfo['teamOne'][number], markMe: boolean): FinalizedTeamMember => {
      const names = lookupChampNames(entry.championId, patch);
      return {
        championId: entry.championId,
        zhName: names.zhName,
        enName: names.enName,
        role: entry.assignedPosition,
        ...(markMe ? { isMe: true } : {}),
      };
    };

    let markedMe = false;
    const allies = rawAllies
      .filter((e) => e.championId > 0)
      .map((e) => {
        const isMe = !markedMe && e.championId === localChampId;
        if (isMe) markedMe = true;
        return toMember(e, isMe);
      });
    const enemies = rawEnemies.filter((e) => e.championId > 0).map((e) => toMember(e, false));

    const myRole: Role | undefined =
      allies.find((a) => a.isMe)?.role ??
      this.lastDraft?.myTeam.find((s) => s.cellId === this.lastDraft?.localPlayerCellId)?.assignedPosition;
    const myNames = lookupChampNames(localChampId, patch);

    return {
      matchId,
      compKey: computeCompKey(
        allies.map((a) => a.championId),
        enemies.map((e) => e.championId),
      ),
      gameMode: mode,
      myRole,
      myChampionId: localChampId,
      myChampionZh: myNames.zhName,
      allies,
      enemies,
      ...(this.lastDraftSummary ? { draftSummary: this.lastDraftSummary } : {}),
    };
  }

  // ==========================================================================
  // Public Lifecycle Entry Points (Called by W4 index.ts)
  // ==========================================================================

  handleDraftUpdate(draft: DraftState, quantSummary?: string): void {
    if (this.disposed) return;
    if (quantSummary !== undefined) {
      this.lastDraftSummary = quantSummary;
    }

    if (!draft.inChampSelect) {
      this.lastDraft = null;
      return;
    }

    this.lastDraft = draft;
    const mode = draft.gameMode ?? 'sr-draft';

    // K1 timing rule (R3): SR Draft fires at FINALIZATION; ARAM/Mayhem/Arena wait for GameStart
    if (mode === 'sr-draft' && draft.turnState === 'FINALIZATION') {
      const matchId = this.currentMatchId || `draft-${this.nowFn()}`;
      const comp = this.buildCompFromDraft(draft, matchId);
      if (comp && comp.enemies.length > 0) {
        void this.startGamePlan(comp);
      }
      return;
    }

    if (mode === 'sr-draft' && draft.turnState === 'LOCKED') {
      this.prewarmGamePlanLane();
    } else if (
      (mode === 'aram' || mode === 'aram-mayhem' || mode === 'arena') &&
      draft.turnState === 'FINALIZATION'
    ) {
      this.prewarmGamePlanLane();
    }

    // If still actively picking in ChampSelect, keep phase as 'draft' (unless plan already active)
    if (this.state.phase !== 'plan' && this.state.phase !== 'live') {
      this.emitState({ phase: 'draft', gameMode: mode });
    }
  }

  handleGameflowMatchInfo(info: LcuGameflowMatchInfo): void {
    if (this.disposed) return;
    const prevPhase = this.currentGameflowPhase;
    const nextPhase = info.phase || 'None';
    this.currentGameflowPhase = nextPhase;

    if (typeof info.gameId === 'number' && info.gameId > 0) {
      this.currentGameId = info.gameId;
    }

    const matchId =
      typeof info.gameId === 'number' && info.gameId > 0
        ? `lcu-${info.gameId}`
        : this.currentMatchId || `match-${this.nowFn()}`;

    // Dodge / Lobby return: clear plan silently without speaking!
    if (
      nextPhase === 'Lobby' ||
      nextPhase === 'None' ||
      nextPhase === 'Matchmaking' ||
      nextPhase === 'ReadyCheck'
    ) {
      if (prevPhase === 'ChampSelect' || this.state.phase === 'plan') {
        this.clearPlanSilently('standby');
        return;
      }
      if (!this.state.simActive && this.state.phase !== 'debrief') {
        this.emitState({ phase: 'standby' });
      }
      return;
    }

    if (nextPhase === 'ChampSelect') {
      // Entering a brand-new ChampSelect from outside clears any stale plan/debrief from the previous match
      if (prevPhase !== 'ChampSelect') {
        if (this.activePlanAbort) {
          this.activePlanAbort.abort();
          this.activePlanAbort = null;
        }
        if (this.activeDebriefAbort) {
          this.activeDebriefAbort.abort();
          this.activeDebriefAbort = null;
        }
        if (this.activeDebriefQaAbort) {
          this.activeDebriefQaAbort.abort();
          this.activeDebriefQaAbort = null;
        }
        this.lastDebriefBundle = null;
        this.pendingColdAttachComp = null;
        this.activePlanCompKey = '';
        this.currentComp = null;
        this.emitState({
          phase: 'draft',
          ...(info.gameMode ? { gameMode: info.gameMode } : {}),
          gamePlanStatus: 'idle',
          gamePlan: null,
          debriefQa: [],
          debriefQaBusy: false,
          debriefQaError: undefined,
          error: undefined,
        });
        return;
      }
      if (this.state.phase !== 'plan') {
        this.emitState({
          phase: 'draft',
          ...(info.gameMode ? { gameMode: info.gameMode } : {}),
        });
      }
      return;
    }

    if (nextPhase === 'GameStart') {
      const comp = this.buildCompFromGameflow(info, matchId);
      if (comp) {
        // Starts K1 for ARAM/Mayhem/Arena (enemies just revealed!) OR preserves SR FINALIZATION plan when compKey matches!
        if (this.currentMatchId !== matchId) {
          const sameCompAsFinalization =
            Boolean(this.activePlanCompKey) && this.activePlanCompKey === comp.compKey;
          this.resetForNewMatch(matchId, comp.gameMode, sameCompAsFinalization);
        }
        void this.startGamePlan(comp);
      } else if (this.state.phase !== 'plan') {
        this.emitState({ phase: 'plan', matchId });
      }
      return;
    }

    if (nextPhase === 'InProgress' || nextPhase === 'Reconnect') {
      const cameFromPregame = prevPhase === 'ChampSelect' || prevPhase === 'GameStart';
      if (this.currentMatchId !== matchId) {
        const comp = this.buildCompFromGameflow(info, matchId);
        const sameCompAsPlan =
          Boolean(comp && this.activePlanCompKey && this.activePlanCompKey === comp.compKey);
        this.resetForNewMatch(matchId, comp?.gameMode ?? info.gameMode ?? undefined, sameCompAsPlan);
        if (comp && this.state.gamePlanStatus === 'idle') {
          if (cameFromPregame) {
            void this.startGamePlan(comp);
          } else {
            // Cold mid-game launch/reconnect: defer K1 until first 2999 snapshot proves gameTime <= 60s
            this.currentComp = comp;
            this.pendingColdAttachComp = comp;
          }
        }
      }
      this.prewarmMatchCoachLane(matchId);
      this.emitState({ phase: 'live', matchId });
      return;
    }

    if (nextPhase === 'WaitingForStats') {
      this.showDebriefSkeletonOnly(this.currentMatchId || matchId);
      return;
    }

    if (nextPhase === 'PreEndOfGame' || nextPhase === 'EndOfGame') {
      void this.triggerPostGameDebrief({
        matchId: this.currentMatchId || matchId,
        gameId: info.gameId ?? this.currentGameId,
      });
    }
  }

  handleLiveConnectionChange(connected: boolean): void {
    if (this.disposed) return;
    if (this.state.liveConnected === connected) return;
    this.emitState({ liveConnected: connected });
  }

  handleLiveSnapshot(prev: LiveGameSnapshot | null, next: LiveGameSnapshot): void {
    if (this.disposed) return;

    const effectivePrev = prev && prev.matchId !== next.matchId ? null : prev;
    const modeKind = mapRawGameModeToKind(next.gameMode, this.state.gameMode);
    if (this.currentMatchId !== next.matchId) {
      this.resetForNewMatch(next.matchId, modeKind);
    }

    if (!this.lastLiveSnapshot) {
      this.prewarmMatchCoachLane(next.matchId);
    }

    this.lastLiveSnapshot = next;
    this.updateLiveEventLog(next);

    // Cold mid-game launch/reconnect: only start K1 if the real clock is still <= 60s
    if (this.pendingColdAttachComp) {
      const deferredComp = this.pendingColdAttachComp;
      this.pendingColdAttachComp = null;
      if (next.gameTime <= K1_VOICE_DEADLINE_SEC && this.state.gamePlanStatus === 'idle') {
        void this.startGamePlan(deferredComp);
      }
    }

    // Stay in 'live' phase once game snapshots arrive (unless debrief already started)
    if (this.state.phase !== 'live' && this.state.phase !== 'debrief') {
      this.emitState({
        phase: 'live',
        matchId: next.matchId,
        gameMode: modeKind,
        liveConnected: next.source === 'live-2999' ? true : this.state.liveConnected,
        liveGameTimeSec: Math.floor(next.gameTime),
      });
    } else if (Math.floor(next.gameTime) !== this.state.liveGameTimeSec) {
      this.emitState({
        liveGameTimeSec: Math.floor(next.gameTime),
        ...(next.source === 'live-2999' && !this.state.liveConnected ? { liveConnected: true } : {}),
      });
    }

    // Detect turning points using the real shared deterministic state machine!
    const settings = this.deps.getSettings();
    const effectiveNowMs =
      next.source === 'simulator' && this.sim
        ? this.nowFn() + this.sim.nowOffsetMs
        : this.nowFn();

    const triggers = detectTurningPoints(
      effectivePrev,
      next,
      this.detectorState,
      {
        proactiveLevel: settings.coachProactiveLevel,
        gameMode: modeKind,
      },
      effectiveNowMs,
    );

    for (const trigger of triggers) {
      this.enqueueLiveTrigger(trigger);
    }
  }

  private updateLiveEventLog(snap: LiveGameSnapshot): void {
    const me = findMyPlayerInSnap(snap);
    if (!this.liveEventLog || this.liveEventLog.matchId !== snap.matchId) {
      this.liveEventLog = {
        matchId: snap.matchId,
        gameMode: snap.gameMode,
        durationSec: Math.round(snap.gameTime),
        myChampionId: me?.championId,
        myChampionZh: me?.zhName ?? this.currentComp?.myChampionZh ?? '未知英雄',
        myRole: me?.position || this.currentComp?.myRole,
        myDeathTimesSec: [],
        majorEvents: [],
        goldDiffSamples: [],
        finalSnapshot: snap,
      };
    }

    const log = this.liveEventLog;
    log.durationSec = Math.max(log.durationSec, Math.round(snap.gameTime));
    if (me?.championId) log.myChampionId = me.championId;
    if (me?.zhName) log.myChampionZh = me.zhName;
    if (me?.position) log.myRole = me.position;
    log.finalSnapshot = snap;

    const lastSample = log.goldDiffSamples[log.goldDiffSamples.length - 1];
    if (!lastSample || snap.gameTime - lastSample.gameTime >= 30) {
      log.goldDiffSamples.push({
        gameTime: Math.round(snap.gameTime),
        diff: Math.round(snap.combatGoldDiff),
      });
    }

    for (const ev of snap.events) {
      if (this.seenLiveEventIds.has(ev.eventId)) continue;
      this.seenLiveEventIds.add(ev.eventId);
      this.recentLiveEvents.push(ev);
      if (this.recentLiveEvents.length > 24) {
        this.recentLiveEvents.shift();
      }
      log.majorEvents.push(ev);

      if (ev.eventName.toLowerCase() === 'championkill' && me && matchesPlayerName(ev.victimName, me)) {
        log.myDeathTimesSec.push(Math.round(ev.eventTime));
      }
      if (ev.eventName.toLowerCase() === 'gameend' && ev.result) {
        log.win = ev.result === 'Win';
      }
    }
  }

  // ==========================================================================
  // K1: Game Plan Generation
  // ==========================================================================

  private async startGamePlan(comp: FinalizedCompContext): Promise<void> {
    // Same compKey already running or completed — do not duplicate
    if (
      this.activePlanCompKey === comp.compKey &&
      (this.state.gamePlanStatus === 'running' || this.state.gamePlanStatus === 'done')
    ) {
      return;
    }

    // Cancel stale K1 (e.g., ARAM bench swap changed compKey!)
    if (this.activePlanAbort) {
      this.activePlanAbort.abort();
      this.activePlanAbort = null;
    }

    this.currentComp = comp;
    this.activePlanCompKey = comp.compKey;
    const controller = new AbortController();
    this.activePlanAbort = controller;

    const lastHabit = this.deps.memoryStore.getLatestHabit();
    const startedAt = this.nowFn();

    this.emitState({
      phase: this.state.phase === 'live' ? 'live' : 'plan',
      matchId: comp.matchId,
      gameMode: comp.gameMode,
      gamePlanStatus: 'running',
      gamePlan: null,
      lastHabit,
      error: undefined,
    });

    try {
      const settings = this.deps.getSettings();
      const route = selectCoachLaneRoute('gameplan', settings);
      const prompt = buildGamePlanPrompt(comp, lastHabit, this.deps.getUserPlaybook?.());
      const { text, model } = await this.runLlm({
        laneKey: 'gameplan',
        laneKind: 'gameplan',
        model: route.model,
        effort: route.effort,
        fallbackModel: route.fallbackModel,
        sessionMode: 'stateless',
        maxTurns: 4,
        idleTtlMs: 300_000,
        prompt,
        timeoutMs: route.timeoutMs || GAMEPLAN_TIMEOUT_MS,
        signal: controller.signal,
      });

      if (this.activePlanAbort !== controller || controller.signal.aborted || this.disposed) {
        return;
      }

      const elapsedMs = Math.max(0, this.nowFn() - startedAt);
      const plan = parseGamePlanResponse(text, {
        matchId: comp.matchId,
        compKey: comp.compKey,
        model,
        elapsedMs,
        habitReminder: lastHabit?.habit,
      });

      // Voice deadline: speak aloud ONLY if ready before gameTime <= 60s, still in plan/live,
      // and no in-game K2/K3/K4/K5/K6 event has already taken over the voice/pill channel!
      const effectiveGameTime = this.lastLiveSnapshot?.gameTime ?? this.state.liveGameTimeSec;
      const withinVoiceDeadline = effectiveGameTime <= K1_VOICE_DEADLINE_SEC;
      const stillEligiblePhase = this.state.phase === 'plan' || this.state.phase === 'live';
      const liveEventAlreadyActive =
        this.inFlightLive !== null ||
        this.coachLedger.some((entry) => entry.kind !== 'GAME_PLAN');
      plan.spokenAloud = withinVoiceDeadline && stillEligiblePhase && !liveEventAlreadyActive;

      this.emitState({
        gamePlanStatus: 'done',
        gamePlan: plan,
      });

      if (plan.spokenAloud) {
        this.coachLedger.push({
          gameTime: this.state.liveGameTimeSec,
          kind: 'GAME_PLAN',
          spokenText: plan.voiceScript,
          pillPrimary: plan.winCondition,
          triggerSummary: 'K1 开局作战计划',
        });

        await this.deliverVoiceAndPill({
          id: `plan-${comp.matchId}`,
          priority: 3,
          tone: 'info',
          voiceText: plan.voiceScript,
          pillPrimary: plan.winCondition,
          pillSecondary: plan.buildDeviation || plan.lanePlan,
          earcon: false, // NEVER earcon on K1
          isUserRequested: false,
          lingerMs: 6000,
          signal: controller.signal,
        });
      }
      if (this.activePlanAbort === controller) {
        this.activePlanAbort = null;
      }
    } catch (err) {
      if (this.activePlanAbort !== controller || controller.signal.aborted || this.disposed) {
        return;
      }
      this.activePlanAbort = null;
      const msg = formatAuthFriendlyError(err, this.deps.getSettings().provider);
      this.deps.log?.('coach-gameplan-error', msg);
      this.emitState({
        gamePlanStatus: 'error',
        error: msg,
      });
    }
  }

  // ==========================================================================
  // K2–K6: Serialized Depth-1 Priority Queue (Never Kills Stateful Worker!)
  // ==========================================================================

  private enqueueLiveTrigger(trigger: CoachTrigger): void {
    if (this.disposed) return;

    if (!this.inFlightLive) {
      void this.processLiveTrigger(trigger);
      return;
    }

    // Higher-priority user request (K5/K6) supersedes in-flight proactive callout's audio
    // WITHOUT killing the stateful worker's KV prefix cache!
    if (trigger.priority === 1 && this.inFlightLive.trigger.priority > 1) {
      this.inFlightLive.supersededByUserRequest = true;
    }

    // Depth-1 queue: higher priority wins; equal priority keeps newest
    if (!this.queuedLive || trigger.priority <= this.queuedLive.priority) {
      this.queuedLive = trigger;
    }
  }

  private getCurrentClockMsForTrigger(trigger: CoachTrigger): number {
    if (this.lastLiveSnapshot?.source === 'simulator' && this.sim) {
      return this.nowFn() + this.sim.nowOffsetMs;
    }
    return this.nowFn();
  }

  private isTriggerExpired(trigger: CoachTrigger): boolean {
    const now = this.getCurrentClockMsForTrigger(trigger);
    if (now - trigger.createdAt > trigger.ttlMs) {
      return true;
    }
    if (trigger.kind === 'DEATH_REVIEW' && this.lastLiveSnapshot) {
      const me = findMyPlayerInSnap(this.lastLiveSnapshot);
      if (me && (!me.isDead || me.respawnTimer < DEATH_SPEAK_MIN_REMAINING_SEC)) {
        return true;
      }
    }
    return false;
  }

  private async processLiveTrigger(trigger: CoachTrigger): Promise<void> {
    if (this.disposed) return;

    const snap = this.lastLiveSnapshot;
    if (!snap) return;

    if (this.isTriggerExpired(trigger)) {
      this.deps.log?.('coach-trigger-expired-before-run', { id: trigger.id, kind: trigger.kind });
      this.drainLiveQueue();
      return;
    }

    const task: InFlightLiveTask = {
      trigger,
      supersededByUserRequest: false,
    };
    this.inFlightLive = task;
    this.emitState({ liveBusy: true });

    const laneKey = this.getMatchCoachLaneKey(snap.matchId);
    const startedAt = this.nowFn();

    try {
      const settings = this.deps.getSettings();
      const route = selectCoachLaneRoute('match-coach', settings);
      // Detect Turn 1 or post-18-turn compaction roll via gateway/pool turn count
      const laneTurns = this.getLaneTurnCount(laneKey);
      const isFirstTurn = laneTurns === 0 || this.matchHeaderSeededLane !== laneKey;
      const headerPrefix = buildMatchCoachHeaderPrompt(
        this.currentComp,
        this.state.gamePlan,
        snap,
        this.deps.getUserPlaybook?.(),
      );

      const pendingLegendaries: EnemyLegendaryCompletion[] = Array.isArray(
        trigger.payload.newEnemyLegendaries,
      )
        ? (trigger.payload.newEnemyLegendaries as EnemyLegendaryCompletion[])
        : this.detectorState.pendingEnemyLegendaries;

      const augmentCards =
        trigger.kind === 'AUGMENT_PICK'
          ? (trigger.payload.cards as AugmentCardOcr[] | undefined) ?? this.lastAugmentCards
          : undefined;

      const prompt = buildLiveCoachTurnPrompt(trigger, snap, {
        isFirstTurn,
        headerPrefix: isFirstTurn ? headerPrefix : undefined,
        recentEvents: this.recentLiveEvents,
        pendingEnemyLegendaries: pendingLegendaries,
        augmentHistory: this.augmentHistory,
        augmentCards,
      });

      const fallbackFullPrompt = isFirstTurn
        ? prompt
        : buildLiveCoachTurnPrompt(trigger, snap, {
            isFirstTurn: true,
            headerPrefix,
            recentEvents: this.recentLiveEvents,
            pendingEnemyLegendaries: pendingLegendaries,
            augmentHistory: this.augmentHistory,
            augmentCards,
          });

      const { text, model } = await this.runLlm({
        laneKey,
        laneKind: 'match-coach',
        model: route.model,
        effort: route.effort,
        fallbackModel: route.fallbackModel,
        sessionMode: 'stateful',
        maxTurns: MATCH_COACH_MAX_TURNS,
        idleTtlMs: MATCH_COACH_IDLE_TTL_MS,
        prompt,
        fallbackFullPrompt,
        timeoutMs: route.timeoutMs || LIVE_TURN_TIMEOUT_MS,
      });

      if (this.disposed) return;
      this.matchHeaderSeededLane = laneKey;

      const elapsedMs = Math.max(0, this.nowFn() - startedAt);
      const isUserRequested = trigger.kind === 'ASK_NOW' || trigger.kind === 'AUGMENT_PICK';
      const utterance = parseLiveUtteranceResponse(text, {
        id: `utt-${++this.utteranceSeq}`,
        kind: trigger.kind as LiveCoachUtterance['kind'],
        gameTime: snap.gameTime,
        isUserRequested,
        model,
        elapsedMs,
      });

      // Record Augment recommendation history (actual pick explicitly unknown!)
      if (trigger.kind === 'AUGMENT_PICK' && augmentCards && augmentCards.length > 0) {
        const rec = extractAugmentRecommendation(text);
        const recSlot: 1 | 2 | 3 = rec.slot ?? 1;
        const matchedCard = augmentCards.find((c) => c.slot === recSlot) ?? augmentCards[0];
        const recName =
          rec.name ||
          matchedCard.matchedNameZh ||
          matchedCard.matchedNameEn ||
          matchedCard.rawText.slice(0, 18);
        this.augmentHistory.push({
          gameTime: snap.gameTime,
          offered: augmentCards.map(
            (c) => c.matchedNameZh || c.matchedNameEn || c.rawText.slice(0, 20),
          ),
          recommendedSlot: recSlot,
          recommendedName: recName,
        });
        const ocrHash = typeof trigger.payload.ocrHash === 'string' ? trigger.payload.ocrHash : '';
        if (ocrHash && utterance.speak) {
          this.lastAugmentUtteranceByHash.set(ocrHash, utterance);
        }
      }

      // Always record utterance in transcript (including speak:false for observability)
      const nextRecent = [utterance, ...this.state.recentUtterances].slice(
        0,
        MAX_RECENT_UTTERANCES,
      );
      this.emitState({ recentUtterances: nextRecent, error: undefined });

      // Drop stale/superseded audio silently!
      if (task.supersededByUserRequest) {
        this.deps.log?.('coach-proactive-superseded', { id: trigger.id, kind: trigger.kind });
        return;
      }

      if (!utterance.speak) {
        this.deps.log?.('coach-silent-decision', { id: trigger.id, kind: trigger.kind });
        return;
      }

      if (this.isTriggerExpired(trigger)) {
        this.deps.log?.('coach-trigger-expired-after-llm', {
          id: trigger.id,
          kind: trigger.kind,
          elapsedMs,
        });
        return;
      }

      this.coachLedger.push({
        gameTime: snap.gameTime,
        kind: trigger.kind,
        spokenText: utterance.voiceText,
        pillPrimary: utterance.pillPrimary,
        triggerSummary: trigger.dedupeKey,
      });

      await this.deliverVoiceAndPill({
        id: utterance.id,
        priority: trigger.priority,
        tone: utterance.tone,
        voiceText: utterance.voiceText,
        pillPrimary: utterance.pillPrimary,
        pillSecondary: utterance.pillSecondary,
        earcon: isProactiveKind(trigger.kind), // Earcon ONLY for proactive K2/K3/K4!
        isUserRequested,
        lingerMs: 6000,
      });
    } catch (err) {
      const msg = formatAuthFriendlyError(err, this.deps.getSettings().provider);
      this.deps.log?.('coach-live-turn-error', { kind: trigger.kind, error: msg });
      this.emitState({ error: msg });
      if (trigger.kind === 'ASK_NOW' || trigger.kind === 'AUGMENT_PICK') {
        this.emitPillIfEnabled({
          id: `err-${this.nowFn()}`,
          tone: 'warn',
          primary: '教练请求失败，请稍后重试',
          secondary: msg.slice(0, 28),
          isUserRequested: true,
          lingerMs: 3000,
        });
      }
    } finally {
      this.inFlightLive = null;
      this.emitState({ liveBusy: Boolean(this.queuedLive) });
      this.drainLiveQueue();
    }
  }

  private drainLiveQueue(): void {
    if (this.disposed || this.inFlightLive || !this.queuedLive) return;
    const next = this.queuedLive;
    this.queuedLive = null;
    void this.processLiveTrigger(next);
  }

  // ==========================================================================
  // User Actions: K5 Ask-Now (F6), K6 Augment Scan (F7), Mute (F8), Speak Text
  // ==========================================================================

  async triggerAskNow(): Promise<void> {
    if (this.disposed) return;
    const snap = this.lastLiveSnapshot;
    if (!snap) {
      this.emitPillIfEnabled({
        id: `ask-nolive-${this.nowFn()}`,
        tone: 'info',
        primary: '当前不在对局中',
        secondary: '进入游戏后按热键随时提问',
        isUserRequested: true,
        lingerMs: 2500,
      });
      return;
    }

    // Rapid F6 debounce: coalesce if an ASK_NOW is already in-flight or queued
    if (this.inFlightLive?.trigger.kind === 'ASK_NOW' || this.queuedLive?.kind === 'ASK_NOW') {
      this.emitPillIfEnabled({
        id: `ask-busy-${this.nowFn()}`,
        tone: 'info',
        primary: '教练正在思考…',
        isUserRequested: true,
        lingerMs: 1800,
      });
      return;
    }

    const now = this.getCurrentClockMsForTrigger({
      id: '',
      kind: 'ASK_NOW',
      priority: 1,
      dedupeKey: '',
      gameTime: snap.gameTime,
      createdAt: 0,
      ttlMs: 0,
      payload: {},
    });

    const trigger: CoachTrigger = {
      id: `ask-${Math.floor(snap.gameTime)}-${++this.utteranceSeq}`,
      kind: 'ASK_NOW',
      priority: 1,
      dedupeKey: `ask:${Math.floor(snap.gameTime)}`,
      gameTime: snap.gameTime,
      createdAt: now,
      ttlMs: 20_000,
      payload: {},
    };
    this.enqueueLiveTrigger(trigger);
  }

  async triggerAugmentScan(simCards?: [string, string, string]): Promise<void> {
    if (this.disposed) return;
    let cards: AugmentCardOcr[] = [];
    let ocrHash = '';

    if (simCards && simCards.length === 3) {
      const labels: Array<'左' | '中' | '右'> = ['左', '中', '右'];
      cards = simCards.map((rawText, idx) => ({
        slot: (idx + 1) as 1 | 2 | 3,
        positionLabel: labels[idx],
        rawText,
        confidence: 1,
      }));
      ocrHash = hashStrings(simCards);
    } else {
      if (this.augmentScanInFlight) {
        return;
      }
      this.augmentScanInFlight = true;
      let scan;
      try {
        scan = await this.deps.augmentOcr.scanCards();
      } finally {
        this.augmentScanInFlight = false;
      }
      if (this.disposed) return;
      if (!scan.ok || scan.cards.length === 0 || scan.cards.every((c) => !c.rawText.trim())) {
        this.emitPillIfEnabled({
          id: `aug-fail-${this.nowFn()}`,
          tone: 'warn',
          primary: '未识别到海克斯卡牌',
          secondary: '请确认强化选择界面已打开再按热键',
          isUserRequested: true,
          lingerMs: 3000,
        });
        return;
      }
      cards = scan.cards;
      ocrHash = scan.ocrHash || hashStrings(cards.map((c) => c.rawText));
    }

    // Identical F7 press: replay cached pill + voice (0ms, 0 LLM tokens) if available;
    // rerolling even one card yields a fresh ocrHash and calls the LLM again!
    if (ocrHash && ocrHash === this.lastAugmentOcrHash && !simCards) {
      const cached = this.lastAugmentUtteranceByHash.get(ocrHash);
      if (cached && cached.speak) {
        this.deps.log?.('coach-augment-replayed-cache', { ocrHash });
        await this.deliverVoiceAndPill({
          id: `${cached.id}-replay-${this.nowFn()}`,
          priority: 1,
          tone: cached.tone,
          voiceText: cached.voiceText,
          pillPrimary: cached.pillPrimary,
          pillSecondary: cached.pillSecondary,
          earcon: false,
          isUserRequested: true,
          lingerMs: 6000,
        });
      } else {
        this.deps.log?.('coach-augment-deduped', { ocrHash });
      }
      return;
    }

    // NEVER flip real match into simulator mode when 2999 hasn't connected yet!
    const snap = simCards ? (this.lastLiveSnapshot ?? this.ensureSimSnapshot('aram-mayhem')) : this.lastLiveSnapshot;
    if (!snap) {
      this.emitPillIfEnabled({
        id: `aug-nolive-${this.nowFn()}`,
        tone: 'info',
        primary: '等待对局数据连接',
        secondary: '进入游戏后稍后再试',
        isUserRequested: true,
        lingerMs: 2500,
      });
      return;
    }

    this.lastAugmentOcrHash = ocrHash;
    this.lastAugmentCards = cards;

    const now = this.getCurrentClockMsForTrigger({
      id: '',
      kind: 'AUGMENT_PICK',
      priority: 1,
      dedupeKey: '',
      gameTime: snap.gameTime,
      createdAt: 0,
      ttlMs: 0,
      payload: {},
    });

    const trigger: CoachTrigger = {
      id: `aug-${Math.floor(snap.gameTime)}-${++this.utteranceSeq}`,
      kind: 'AUGMENT_PICK',
      priority: 1,
      dedupeKey: `augment:${ocrHash.slice(0, 12)}`,
      gameTime: snap.gameTime,
      createdAt: now,
      ttlMs: 25_000,
      payload: {
        cards,
        ocrHash,
      },
    };
    this.enqueueLiveTrigger(trigger);
  }

  toggleMute(): { muted: boolean } {
    const nextMuted = !this.state.muted;
    this.emitState({ muted: nextMuted });
    this.emitPillIfEnabled({
      id: `mute-${this.nowFn()}`,
      tone: 'info',
      primary: nextMuted ? '教练已静音' : '教练已恢复',
      isUserRequested: true,
      lingerMs: 1500,
    });
    return { muted: nextMuted };
  }

  async speakRawText(text: string): Promise<void> {
    const cleaned = text.trim();
    if (!cleaned || this.disposed) return;
    const settings = this.deps.getSettings();
    const ttsRes = await this.deps.ttsService.synthesize({ text: cleaned });
    this.deps.onEmitTts({
      utteranceId: `manual-${this.nowFn()}`,
      priority: 1,
      earcon: false,
      rate: settings.coachVoiceRate,
      volume: settings.coachVoiceVolume,
      chunksBase64: ttsRes.chunksBase64,
      fallbackText: cleaned,
      interruptLower: true,
    });
  }

  setHotkeyStatus(
    active: boolean,
    status: CoachStatusState['hotkeyStatus'],
    preset?: CoachHotkeyPreset,
  ): void {
    this.emitState({
      hotkeysActive: active,
      hotkeyStatus: { ...status },
      hotkeyPreset: preset ?? this.state.hotkeyPreset ?? this.deps.getSettings().coachHotkeyPreset ?? 'f6-f8',
    });
  }

  dismissHabit(matchId?: string): void {
    if (this.disposed) return;
    const target = typeof matchId === 'string' ? matchId.trim() : '';
    if (target) {
      if (typeof this.deps.memoryStore.removeHabit === 'function') {
        this.deps.memoryStore.removeHabit(target);
      } else {
        const remaining = this.deps.memoryStore
          .getRecentHabits(5)
          .filter((h) => h.matchId !== target);
        this.deps.memoryStore.clear();
        for (let i = remaining.length - 1; i >= 0; i--) {
          this.deps.memoryStore.recordHabit(remaining[i]);
        }
      }
    } else if (typeof this.deps.memoryStore.clearHabits === 'function') {
      this.deps.memoryStore.clearHabits();
    } else {
      this.deps.memoryStore.clear();
    }

    const habits = this.deps.memoryStore.getRecentHabits(5);
    const lastHabit = this.deps.memoryStore.getLatestHabit();
    this.emitState({
      habits,
      lastHabit,
    });
  }

  async askDebriefFollowUp(question: string): Promise<void> {
    if (this.disposed) return;
    const cleaned = typeof question === 'string' ? question.trim() : '';
    if (!cleaned) return;
    if (this.state.debriefStatus !== 'done' || !this.state.debrief || !this.lastDebriefBundle) {
      return;
    }
    const existingQa = this.state.debriefQa ?? [];
    if (this.state.debriefQaBusy || existingQa.length >= MAX_DEBRIEF_QA_TURNS) {
      return;
    }

    if (this.activeDebriefQaAbort) {
      this.activeDebriefQaAbort.abort();
      this.activeDebriefQaAbort = null;
    }

    const controller = new AbortController();
    this.activeDebriefQaAbort = controller;
    const startedAt = this.nowFn();
    const settings = this.deps.getSettings();

    this.emitState({
      debriefQaBusy: true,
      debriefQaError: undefined,
    });

    try {
      const route = selectCoachLaneRoute('debrief-qa', settings);
      const prompt = buildDebriefQaPrompt({
        bundle: this.lastDebriefBundle,
        debrief: this.state.debrief,
        gamePlan: this.state.gamePlan,
        coachLedger: this.coachLedger,
        previousQa: existingQa,
        question: cleaned,
      });

      const { text, model } = await this.runLlm({
        laneKey: 'debrief-qa',
        laneKind: 'debrief-qa',
        model: route.model,
        effort: route.effort,
        fallbackModel: route.fallbackModel,
        sessionMode: 'stateless',
        maxTurns: 4,
        idleTtlMs: 120_000,
        prompt,
        timeoutMs: route.timeoutMs || DEBRIEF_QA_TIMEOUT_MS,
        signal: controller.signal,
      });

      if (this.activeDebriefQaAbort !== controller || controller.signal.aborted || this.disposed) {
        return;
      }
      this.activeDebriefQaAbort = null;

      const parsed = parseDebriefQaResponse(text);
      const turn: DebriefQaTurn = {
        id: `qa-${++this.utteranceSeq}`,
        question: cleaned.slice(0, 200),
        answer: parsed.answer,
        model,
        elapsedMs: Math.max(0, this.nowFn() - startedAt),
        createdAt: this.nowFn(),
      };
      const nextQa = [...(this.state.debriefQa ?? []), turn].slice(0, MAX_DEBRIEF_QA_TURNS);
      this.emitState({
        debriefQa: nextQa,
        debriefQaBusy: false,
        debriefQaError: undefined,
      });
    } catch (err) {
      if (this.activeDebriefQaAbort !== controller || controller.signal.aborted || this.disposed) {
        return;
      }
      this.activeDebriefQaAbort = null;
      const msg = formatAuthFriendlyError(err, settings.provider);
      this.deps.log?.('coach-debrief-qa-error', msg);
      this.emitState({
        debriefQaBusy: false,
        debriefQaError: msg,
      });
    }
  }

  // ==========================================================================
  // Voice & Pill Delivery Helpers
  // ==========================================================================

  private emitPillIfEnabled(event: PillDisplayEvent): void {
    if (this.disposed) return;
    if (!this.deps.getSettings().coachSubtitleEnabled) return;
    this.deps.onEmitPill(event);
  }

  private async deliverVoiceAndPill(opts: {
    id: string;
    priority: number;
    tone: PillDisplayEvent['tone'];
    voiceText: string;
    pillPrimary: string;
    pillSecondary?: string;
    earcon: boolean;
    isUserRequested: boolean;
    lingerMs: number;
    signal?: AbortSignal;
  }): Promise<void> {
    if (this.disposed || opts.signal?.aborted || this.state.phase === 'standby') {
      return;
    }
    const settings = this.deps.getSettings();

    this.emitPillIfEnabled({
      id: opts.id,
      tone: opts.tone,
      primary: opts.pillPrimary,
      ...(opts.pillSecondary ? { secondary: opts.pillSecondary } : {}),
      isUserRequested: opts.isUserRequested,
      lingerMs: opts.lingerMs,
    });

    if (!settings.coachVoiceEnabled || this.state.muted || !opts.voiceText.trim()) {
      return;
    }

    const ttsRes = await this.deps.ttsService.synthesize({
      text: opts.voiceText,
      signal: opts.signal,
    });
    if (
      this.disposed ||
      this.state.muted ||
      opts.signal?.aborted ||
      this.getState().phase === 'standby'
    ) {
      return;
    }

    this.deps.onEmitTts({
      utteranceId: opts.id,
      priority: opts.priority,
      earcon: opts.earcon,
      rate: settings.coachVoiceRate,
      volume: settings.coachVoiceVolume,
      chunksBase64: ttsRes.chunksBase64,
      fallbackText: opts.voiceText,
      interruptLower: opts.priority === 1,
    });
  }

  // ==========================================================================
  // K7 + K8: Post-Game Causal Debrief (neon-high) & Cross-Game Habit Memory
  // ==========================================================================

  private showDebriefSkeletonOnly(matchId: string): void {
    if (this.disposed || this.debriefedMatchIds.has(matchId)) return;
    this.retireLane(this.getMatchCoachLaneKey(matchId));
    this.queuedLive = null;

    const settings = this.deps.getSettings();
    const liveLog =
      (!this.state.simActive ? this.deps.getLiveEventLog?.() : null) ?? this.liveEventLog;
    const deathTimes = liveLog ? [...liveLog.myDeathTimesSec] : [];
    const durationSec = liveLog?.durationSec ?? 0;

    if (!settings.coachPostGameEnabled) {
      this.emitState({
        phase: 'debrief',
        matchId,
        debriefStatus: 'skipped',
        debriefSkippedReason: '赛后复盘已在设置中关闭',
        debriefDeathTimesSec: deathTimes,
        debriefDurationSec: durationSec,
        debriefWin: liveLog?.win,
        debriefMyChampionId: liveLog?.myChampionId ?? this.currentComp?.myChampionId,
        debriefMyChampionZh: liveLog?.myChampionZh ?? this.currentComp?.myChampionZh,
        debriefQa: [],
        debriefQaBusy: false,
        debriefQaError: undefined,
      });
      return;
    }

    this.emitState({
      phase: 'debrief',
      matchId,
      debriefStatus: 'running',
      debriefSkippedReason: undefined,
      debriefStartedAt: this.state.debriefStartedAt ?? this.nowFn(),
      debriefElapsedMs: undefined,
      debriefDeathTimesSec: deathTimes,
      debriefDurationSec: durationSec,
      debriefWin: liveLog?.win,
      debriefMyChampionId: liveLog?.myChampionId ?? this.currentComp?.myChampionId,
      debriefMyChampionZh: liveLog?.myChampionZh ?? this.currentComp?.myChampionZh,
      debrief: null,
      debriefQa: [],
      debriefQaBusy: false,
      debriefQaError: undefined,
      error: undefined,
    });
  }

  private async triggerPostGameDebrief(opts: {
    matchId: string;
    gameId?: number;
    forceRemake?: boolean;
  }): Promise<void> {
    if (this.disposed) return;
    if (this.debriefedMatchIds.has(opts.matchId)) return;
    this.debriefedMatchIds.add(opts.matchId);

    // Retire active live worker immediately to free memory
    this.retireLane(this.getMatchCoachLaneKey(opts.matchId));
    this.queuedLive = null;

    if (this.activeDebriefAbort) {
      this.activeDebriefAbort.abort();
      this.activeDebriefAbort = null;
    }
    if (this.activeDebriefQaAbort) {
      this.activeDebriefQaAbort.abort();
      this.activeDebriefQaAbort = null;
    }
    this.lastDebriefBundle = null;

    const settings = this.deps.getSettings();
    const liveLog =
      (!this.state.simActive ? this.deps.getLiveEventLog?.() : null) ?? this.liveEventLog;
    const deathTimes = liveLog ? [...liveLog.myDeathTimesSec] : [];
    const durationSec = liveLog?.durationSec ?? 0;

    if (!settings.coachPostGameEnabled) {
      this.emitState({
        phase: 'debrief',
        debriefStatus: 'skipped',
        debriefSkippedReason: '赛后复盘已在设置中关闭',
        debriefDeathTimesSec: deathTimes,
        debriefDurationSec: durationSec,
        debriefWin: liveLog?.win,
        debriefMyChampionId: liveLog?.myChampionId ?? this.currentComp?.myChampionId,
        debriefMyChampionZh: liveLog?.myChampionZh ?? this.currentComp?.myChampionZh,
        debriefQa: [],
        debriefQaBusy: false,
        debriefQaError: undefined,
      });
      return;
    }

    // 0ms instant Debrief skeleton before LCU fetch / neon-high finishes
    const startedAt = this.nowFn();
    const controller = new AbortController();
    this.activeDebriefAbort = controller;

    this.emitState({
      phase: 'debrief',
      matchId: opts.matchId,
      debriefStatus: 'running',
      debriefSkippedReason: undefined,
      debriefStartedAt: startedAt,
      debriefElapsedMs: undefined,
      debriefDeathTimesSec: deathTimes,
      debriefDurationSec: durationSec,
      debriefWin: liveLog?.win,
      debriefMyChampionId: liveLog?.myChampionId ?? this.currentComp?.myChampionId,
      debriefMyChampionZh: liveLog?.myChampionZh ?? this.currentComp?.myChampionZh,
      debrief: null,
      debriefQa: [],
      debriefQaBusy: false,
      debriefQaError: undefined,
      error: undefined,
    });

    try {
      const bundle: PostGameBundle = await this.postGameFetcher({
        creds: this.state.simActive ? null : this.deps.getLcuCredentials(),
        gameId: opts.gameId,
        matchId: opts.matchId,
        patch: this.deps.getPatch(),
        liveLog,
        signal: controller.signal,
      });

      if (this.activeDebriefAbort !== controller || controller.signal.aborted || this.disposed) {
        return;
      }

      // R3 addendum: Remake / game < 5 min skips debrief AND habit write (never treat durationSec === 0 as remake!)
      const isRemake =
        Boolean(opts.forceRemake) ||
        bundle.isRemake ||
        (bundle.durationSec > 0 && bundle.durationSec < COACH_REMAKE_THRESHOLD_SEC);

      if (isRemake) {
        this.activeDebriefAbort = null;
        this.emitState({
          debriefStatus: 'skipped',
          debriefSkippedReason: '对局不足 5 分钟（重开），已跳过复盘与习惯记录',
          debriefDurationSec: bundle.durationSec,
          debriefWin: bundle.win,
          debriefMyChampionId: bundle.myChampionId,
          debriefMyChampionZh: bundle.myChampionZh,
        });
        return;
      }

      // Update skeleton with authoritative LCU duration/win/champ while neon-high reasons
      this.emitState({
        debriefDurationSec: bundle.durationSec,
        debriefWin: bundle.win,
        debriefMyChampionId: bundle.myChampionId,
        debriefMyChampionZh: bundle.myChampionZh,
      });

      const route = selectCoachLaneRoute('postgame', settings);
      const prompt = buildPostGameDebriefPrompt(
        bundle,
        this.state.gamePlan,
        this.coachLedger,
        this.deps.getUserPlaybook?.(),
      );
      const { text, model } = await this.runLlm({
        laneKey: 'postgame',
        laneKind: 'postgame',
        model: route.model,
        effort: route.effort,
        fallbackModel: route.fallbackModel,
        sessionMode: 'stateless',
        maxTurns: 2,
        idleTtlMs: 120_000,
        prompt,
        timeoutMs: route.timeoutMs || POSTGAME_TIMEOUT_MS,
        signal: controller.signal,
      });

      if (this.activeDebriefAbort !== controller || controller.signal.aborted || this.disposed) {
        return;
      }
      this.activeDebriefAbort = null;

      const elapsedMs = Math.max(0, this.nowFn() - startedAt);
      const debrief = parsePostGameDebriefResponse(text, bundle, { model, elapsedMs });
      // Prefer local 2999 death timestamps when LCU timeline didn't include them
      if (debrief.myDeathTimesSec.length === 0 && deathTimes.length > 0) {
        debrief.myDeathTimesSec = deathTimes;
      }

      this.lastDebriefBundle = bundle;

      // K8: Persist rolling next-game habit ONLY for real matches (never let simulator pollute coach_memory.json!)
      if (!this.state.simActive) {
        this.deps.memoryStore.recordHabit({
          matchId: bundle.matchId,
          championZh: debrief.myChampionZh,
          habit: debrief.nextGameHabit,
          createdAt: this.nowFn(),
        });
      }

      this.emitState({
        debriefStatus: 'done',
        debriefElapsedMs: elapsedMs,
        debriefDeathTimesSec: debrief.myDeathTimesSec,
        debriefDurationSec: debrief.durationSec,
        debriefWin: debrief.win,
        debriefMyChampionId: debrief.myChampionId,
        debriefMyChampionZh: debrief.myChampionZh,
        debrief,
        debriefQa: [],
        debriefQaBusy: false,
        debriefQaError: undefined,
        lastHabit: this.deps.memoryStore.getLatestHabit(),
        habits: this.deps.memoryStore.getRecentHabits(5),
      });
    } catch (err) {
      if (this.activeDebriefAbort !== controller || controller.signal.aborted || this.disposed) {
        return;
      }
      this.activeDebriefAbort = null;
      const msg = formatAuthFriendlyError(err, settings.provider);
      this.deps.log?.('coach-debrief-error', msg);
      this.emitState({
        debriefStatus: 'error',
        error: msg,
      });
    }
  }

  // ==========================================================================
  // End-to-End Live Simulator (Feeds Real Detector -> Orchestrator -> TTS -> Pill)
  // ==========================================================================

  private buildSimBaseSnapshot(
    matchId: string,
    mode: GameModeKind,
    gameTime: number,
  ): LiveGameSnapshot {
    const rawMode =
      mode === 'aram-mayhem'
        ? 'KIWI'
        : mode === 'aram'
          ? 'ARAM'
          : mode === 'arena'
            ? 'CHERRY'
            : 'CLASSIC';
    const allies: LivePlayerSnapshot[] = [
      makeDefaultPlayer({
        riotId: 'Player#NA1',
        championName: 'Jinx',
        championId: 222,
        zhName: '金克丝',
        team: 'ORDER',
        position: 'BOTTOM',
        level: 9,
        kills: 2,
        deaths: 1,
        assists: 3,
        creepScore: 108,
        keystoneName: 'Lethal Tempo',
        spellOne: 'Flash',
        spellTwo: 'Barrier',
        items: [
          { itemId: 6672, displayName: 'Kraken Slayer', price: 3100, count: 1, consumable: false, slot: 0 },
          { itemId: 3006, displayName: "Berserker's Greaves", price: 1100, count: 1, consumable: false, slot: 1 },
        ],
      }),
      makeDefaultPlayer({
        riotId: 'AllySup#NA1',
        championName: 'Lulu',
        championId: 117,
        zhName: '露露',
        team: 'ORDER',
        position: 'UTILITY',
        level: 8,
        kills: 0,
        deaths: 1,
        assists: 5,
        creepScore: 18,
        keystoneName: 'Summon Aery',
        items: [{ itemId: 3504, displayName: 'Ardent Censer', price: 2200, count: 1, consumable: false, slot: 0 }],
      }),
      makeDefaultPlayer({
        riotId: 'AllyJg#NA1',
        championName: 'LeeSin',
        championId: 64,
        zhName: '盲僧',
        team: 'ORDER',
        position: 'JUNGLE',
        level: 9,
        kills: 3,
        deaths: 2,
        assists: 2,
        creepScore: 92,
        items: [{ itemId: 6610, displayName: 'Sundered Sky', price: 3100, count: 1, consumable: false, slot: 0 }],
      }),
      makeDefaultPlayer({
        riotId: 'AllyMid#NA1',
        championName: 'Ahri',
        championId: 103,
        zhName: '阿狸',
        team: 'ORDER',
        position: 'MIDDLE',
        level: 10,
        kills: 2,
        deaths: 1,
        assists: 3,
        creepScore: 115,
        items: [{ itemId: 6655, displayName: "Luden's Companion", price: 2850, count: 1, consumable: false, slot: 0 }],
      }),
      makeDefaultPlayer({
        riotId: 'AllyTop#NA1',
        championName: 'Ornn',
        championId: 516,
        zhName: '奥恩',
        team: 'ORDER',
        position: 'TOP',
        level: 10,
        kills: 1,
        deaths: 1,
        assists: 2,
        creepScore: 102,
        items: [{ itemId: 3068, displayName: 'Sunfire Aegis', price: 2700, count: 1, consumable: false, slot: 0 }],
      }),
    ];

    const enemies: LivePlayerSnapshot[] = [
      makeDefaultPlayer({
        riotId: 'EnemyAdc#NA1',
        championName: 'Draven',
        championId: 119,
        zhName: '德莱文',
        team: 'CHAOS',
        position: 'BOTTOM',
        level: 9,
        kills: 4,
        deaths: 1,
        assists: 1,
        creepScore: 112,
        keystoneName: 'Press the Attack',
        spellOne: 'Flash',
        spellTwo: 'Cleanse',
        items: [
          { itemId: 3072, displayName: 'Bloodthirster', price: 3400, count: 1, consumable: false, slot: 0 },
          { itemId: 3006, displayName: "Berserker's Greaves", price: 1100, count: 1, consumable: false, slot: 1 },
        ],
      }),
      makeDefaultPlayer({
        riotId: 'EnemySup#NA1',
        championName: 'Nautilus',
        championId: 111,
        zhName: '泰坦',
        team: 'CHAOS',
        position: 'UTILITY',
        level: 8,
        kills: 0,
        deaths: 2,
        assists: 5,
        creepScore: 22,
        keystoneName: 'Aftershock',
        items: [{ itemId: 3190, displayName: 'Locket of the Iron Solari', price: 2200, count: 1, consumable: false, slot: 0 }],
      }),
      makeDefaultPlayer({
        riotId: 'EnemyJg#NA1',
        championName: 'Vi',
        championId: 254,
        zhName: '蔚',
        team: 'CHAOS',
        position: 'JUNGLE',
        level: 9,
        kills: 3,
        deaths: 1,
        assists: 3,
        creepScore: 95,
        items: [{ itemId: 6610, displayName: 'Sundered Sky', price: 3100, count: 1, consumable: false, slot: 0 }],
      }),
      makeDefaultPlayer({
        riotId: 'EnemyMid#NA1',
        championName: 'Syndra',
        championId: 134,
        zhName: '辛德拉',
        team: 'CHAOS',
        position: 'MIDDLE',
        level: 10,
        kills: 2,
        deaths: 2,
        assists: 2,
        creepScore: 110,
        items: [{ itemId: 6655, displayName: "Luden's Companion", price: 2850, count: 1, consumable: false, slot: 0 }],
      }),
      makeDefaultPlayer({
        riotId: 'EnemyTop#NA1',
        championName: 'Aatrox',
        championId: 266,
        zhName: '剑魔',
        team: 'CHAOS',
        position: 'TOP',
        level: 10,
        kills: 2,
        deaths: 1,
        assists: 1,
        creepScore: 106,
        items: [{ itemId: 3071, displayName: 'Black Cleaver', price: 3000, count: 1, consumable: false, slot: 0 }],
      }),
    ];

    const allPlayers = [...allies, ...enemies];
    const allyCombatGold = allies.reduce((s, p) => s + p.combatGold, 0);
    const enemyCombatGold = enemies.reduce((s, p) => s + p.combatGold, 0);

    return {
      source: 'simulator',
      matchId,
      gameMode: rawMode,
      mapNumber: mode === 'sr-draft' ? 11 : mode === 'arena' ? 30 : 12,
      mapTerrain: 'Infernal',
      gameTime,
      myRiotId: 'Player#NA1',
      myTeam: 'ORDER',
      activeCurrentGold: 1350,
      activeStats: {
        attackDamage: 148,
        abilityPower: 0,
        armor: 56,
        magicResist: 40,
        maxHealth: 1340,
        critChance: 25,
        abilityHaste: 0,
      },
      allPlayers,
      events: [
        { eventId: 1, eventName: 'GameStart', eventTime: 0 },
        { eventId: 2, eventName: 'MinionsSpawning', eventTime: 65 },
        {
          eventId: 3,
          eventName: 'DragonKill',
          eventTime: 320,
          killerName: 'EnemyJg#NA1',
          dragonType: 'Mountain',
        },
        {
          eventId: 4,
          eventName: 'DragonKill',
          eventTime: 440,
          killerName: 'EnemyJg#NA1',
          dragonType: 'Cloud',
        },
      ],
      allyCombatGold,
      enemyCombatGold,
      combatGoldDiff: allyCombatGold - enemyCombatGold,
      capturedAt: this.nowFn(),
    };
  }

  private cloneSnapshot(snap: LiveGameSnapshot): LiveGameSnapshot {
    return {
      ...snap,
      activeStats: { ...snap.activeStats },
      allPlayers: snap.allPlayers.map((p) => ({
        ...p,
        items: p.items.map((it) => ({ ...it })),
      })),
      events: snap.events.map((e) => ({
        ...e,
        ...(e.assisters ? { assisters: [...e.assisters] } : {}),
      })),
      capturedAt: this.nowFn(),
    };
  }

  private recomputeCombatGold(snap: LiveGameSnapshot): void {
    let ally = 0;
    let enemy = 0;
    for (const p of snap.allPlayers) {
      p.combatGold = p.items.reduce(
        (s, it) => (it.consumable ? s : s + it.price * Math.max(1, it.count)),
        0,
      );
      if (p.team === snap.myTeam) ally += p.combatGold;
      else enemy += p.combatGold;
    }
    snap.allyCombatGold = ally;
    snap.enemyCombatGold = enemy;
    snap.combatGoldDiff = ally - enemy;
  }

  private ensureSimSnapshot(mode?: GameModeKind): LiveGameSnapshot {
    if (!this.sim) {
      const m = mode ?? this.state.gameMode ?? 'sr-draft';
      const matchId = `sim-${this.nowFn()}`;
      this.sim = {
        matchId,
        gameMode: m,
        nextEventId: 10,
        gameTime: 480,
        nowOffsetMs: 0,
        lastSnapshot: null,
        enemyDrags: 2,
        goldFlipped: false,
        myDeaths: 1,
      };
      this.resetForNewMatch(matchId, m);
      this.emitState({ simActive: true, phase: 'live', gameMode: m });
    }

    if (!this.sim.lastSnapshot) {
      const base = this.buildSimBaseSnapshot(this.sim.matchId, this.sim.gameMode, this.sim.gameTime);
      this.sim.lastSnapshot = base;
      // Seed baseline snapshot through real handleLiveSnapshot -> detectTurningPoints(prev=null)
      this.handleLiveSnapshot(null, base);
    }
    return this.sim.lastSnapshot;
  }

  async runSimAction(action: LiveSimAction): Promise<void> {
    if (this.disposed) return;

    if (action.type === 'reset') {
      if (this.activePlanAbort) {
        this.activePlanAbort.abort();
        this.activePlanAbort = null;
      }
      if (this.activeDebriefAbort) {
        this.activeDebriefAbort.abort();
        this.activeDebriefAbort = null;
      }
      if (this.activeDebriefQaAbort) {
        this.activeDebriefQaAbort.abort();
        this.activeDebriefQaAbort = null;
      }
      if (this.sim) {
        this.retireLane(this.getMatchCoachLaneKey(this.sim.matchId));
      }
      this.retireLane('gameplan');
      this.retireLane('postgame');
      this.retireLane('debrief-qa');
      this.sim = null;
      this.currentComp = null;
      this.pendingColdAttachComp = null;
      this.lastDebriefBundle = null;
      this.activePlanCompKey = '';
      this.lastLiveSnapshot = null;
      this.liveEventLog = null;
      this.lastAugmentOcrHash = '';
      this.lastAugmentCards = undefined;
      this.lastAugmentUtteranceByHash.clear();
      this.queuedLive = null;
      this.emitState({
        phase: 'standby',
        matchId: null,
        simActive: false,
        gamePlanStatus: 'idle',
        gamePlan: null,
        liveBusy: false,
        liveGameTimeSec: 0,
        recentUtterances: [],
        debriefStatus: 'idle',
        debriefSkippedReason: undefined,
        debrief: null,
        debriefQa: [],
        debriefQaBusy: false,
        debriefQaError: undefined,
        debriefDeathTimesSec: [],
        debriefDurationSec: 0,
        lastHabit: this.deps.memoryStore.getLatestHabit(),
        habits: this.deps.memoryStore.getRecentHabits(5),
        error: undefined,
      });
      return;
    }

    if (action.type === 'start-plan') {
      const mode: GameModeKind = action.mode ?? 'sr-draft';
      const matchId = `sim-${this.nowFn()}`;
      this.sim = {
        matchId,
        gameMode: mode,
        nextEventId: 10,
        gameTime: 480,
        nowOffsetMs: 0,
        lastSnapshot: null,
        enemyDrags: 2,
        goldFlipped: false,
        myDeaths: 1,
      };
      this.resetForNewMatch(matchId, mode);
      this.emitState({ simActive: true, phase: 'plan', gameMode: mode });

      const base = this.buildSimBaseSnapshot(matchId, mode, 0);
      const allies: FinalizedTeamMember[] = base.allPlayers
        .filter((p) => p.team === 'ORDER')
        .map((p) => ({
          championId: p.championId ?? 0,
          zhName: p.zhName,
          enName: p.championName,
          role: (p.position || undefined) as Role | undefined,
          isMe: p.riotId === 'Player#NA1',
        }));
      const enemies: FinalizedTeamMember[] = base.allPlayers
        .filter((p) => p.team === 'CHAOS')
        .map((p) => ({
          championId: p.championId ?? 0,
          zhName: p.zhName,
          enName: p.championName,
          role: (p.position || undefined) as Role | undefined,
        }));

      const comp: FinalizedCompContext = {
        matchId,
        compKey: computeCompKey(
          allies.map((a) => a.championId),
          enemies.map((e) => e.championId),
        ),
        gameMode: mode,
        myRole: 'BOTTOM',
        myChampionId: 222,
        myChampionZh: '金克丝',
        allies,
        enemies,
      };
      await this.startGamePlan(comp);
      return;
    }

    if (action.type === 'death') {
      const prev = this.ensureSimSnapshot();
      const sim = this.sim!;
      // If previously dead from a prior sim death click, revive on an intermediate tick first
      let baseline = prev;
      if (findMyPlayerInSnap(prev)?.isDead) {
        const revived = this.cloneSnapshot(prev);
        const meRev = findMyPlayerInSnap(revived);
        if (meRev) {
          meRev.isDead = false;
          meRev.respawnTimer = 0;
        }
        sim.gameTime += 35;
        sim.nowOffsetMs += 130_000;
        revived.gameTime = sim.gameTime;
        this.handleLiveSnapshot(prev, revived);
        sim.lastSnapshot = revived;
        baseline = revived;
      }

      sim.gameTime += 65;
      sim.nowOffsetMs += 130_000;
      sim.myDeaths += 1;
      const next = this.cloneSnapshot(baseline);
      next.gameTime = sim.gameTime;
      next.activeCurrentGold = action.gold ?? 1450;

      const me = findMyPlayerInSnap(next);
      if (me) {
        me.isDead = true;
        me.respawnTimer = action.respawnSec ?? 18;
        me.deaths = sim.myDeaths;
      }
      const enemyAatrox = next.allPlayers.find((p) => p.championName === 'Aatrox');
      if (enemyAatrox && !enemyAatrox.items.some((i) => i.itemId === 6333)) {
        enemyAatrox.items.push({
          itemId: 6333,
          displayName: "Death's Dance",
          price: 3300,
          count: 1,
          consumable: false,
          slot: 1,
        });
      }
      next.events.push({
        eventId: sim.nextEventId++,
        eventName: 'ChampionKill',
        eventTime: sim.gameTime,
        killerName: 'EnemyJg#NA1',
        victimName: 'Player#NA1',
        assisters: ['EnemySup#NA1', 'EnemyAdc#NA1'],
      });
      this.recomputeCombatGold(next);
      sim.lastSnapshot = next;
      this.handleLiveSnapshot(baseline, next);
      return;
    }

    if (action.type === 'swing') {
      const prev = this.ensureSimSnapshot();
      const sim = this.sim!;
      // Advance clock past 75s cooldown + 10s combat-hush so real detector evaluates cleanly
      sim.gameTime += 95;
      sim.nowOffsetMs += 95_000;
      const next = this.cloneSnapshot(prev);
      next.gameTime = sim.gameTime;
      const me = findMyPlayerInSnap(next);
      if (me) {
        me.isDead = false;
        me.respawnTimer = 0;
      }

      if (action.kind === 'baron') {
        next.events.push({
          eventId: sim.nextEventId++,
          eventName: 'BaronKill',
          eventTime: sim.gameTime,
          killerName: 'EnemyJg#NA1',
          stolen: false,
        });
      } else if (action.kind === 'soul-point') {
        sim.enemyDrags += 1;
        next.events.push({
          eventId: sim.nextEventId++,
          eventName: 'DragonKill',
          eventTime: sim.gameTime,
          killerName: 'EnemyJg#NA1',
          dragonType: 'Infernal',
        });
      } else {
        // gold-flip / ±3k crossing
        const enemyAdc = next.allPlayers.find((p) => p.championName === 'Draven');
        const enemyMid = next.allPlayers.find((p) => p.championName === 'Syndra');
        if (enemyAdc) {
          enemyAdc.items.push({
            itemId: 3031,
            displayName: 'Infinity Edge',
            price: 3400,
            count: 1,
            consumable: false,
            slot: 2,
          });
        }
        if (enemyMid && !sim.goldFlipped) {
          enemyMid.items.push({
            itemId: 3089,
            displayName: "Rabadon's Deathcap",
            price: 3600,
            count: 1,
            consumable: false,
            slot: 1,
          });
          sim.goldFlipped = true;
        }
      }

      this.recomputeCombatGold(next);
      sim.lastSnapshot = next;
      this.handleLiveSnapshot(prev, next);
      return;
    }

    if (action.type === 'threat') {
      const prev = this.ensureSimSnapshot();
      const sim = this.sim!;
      sim.gameTime += 90;
      sim.nowOffsetMs += 90_000;
      const next = this.cloneSnapshot(prev);
      next.gameTime = sim.gameTime;
      const me = findMyPlayerInSnap(next);
      if (me) {
        me.isDead = false;
        me.respawnTimer = 0;
      }
      const targetEnemy =
        next.allPlayers.find(
          (p) =>
            p.team !== next.myTeam &&
            (!action.enemyChamp ||
              p.championName.toLowerCase() === action.enemyChamp.toLowerCase() ||
              p.zhName === action.enemyChamp),
        ) ?? next.allPlayers.find((p) => p.team !== next.myTeam);

      if (targetEnemy) {
        const newId = 3157 + (sim.nextEventId % 50);
        targetEnemy.items.push({
          itemId: newId,
          displayName: action.itemName ?? "Zhonya's Hourglass",
          price: 3250,
          count: 1,
          consumable: false,
          slot: targetEnemy.items.length,
        });
      }
      this.recomputeCombatGold(next);
      sim.lastSnapshot = next;
      this.handleLiveSnapshot(prev, next);
      return;
    }

    if (action.type === 'augment') {
      this.ensureSimSnapshot('aram-mayhem');
      const cards: [string, string, string] = action.cards ?? [
        'Jeweled Gauntlet — Your abilities can critically strike. Gain 25% Crit Chance.',
        'Tap Dancer — Attacks grant 10 Move Speed stacking infinitely and Attack Speed.',
        'Symphony of War — Gain Lethal Tempo and Conqueror keystone runes.',
      ];
      await this.triggerAugmentScan(cards);
      return;
    }

    if (action.type === 'ask-now') {
      this.ensureSimSnapshot();
      await this.triggerAskNow();
      return;
    }

    if (action.type === 'end-game') {
      const prev = this.ensureSimSnapshot();
      const sim = this.sim!;
      const next = this.cloneSnapshot(prev);
      const finalDuration = action.remake ? 190 : Math.max(1540, sim.gameTime + 240);
      next.gameTime = finalDuration;
      next.events.push({
        eventId: sim.nextEventId++,
        eventName: 'GameEnd',
        eventTime: finalDuration,
        result: action.win ? 'Win' : 'Lose',
      });
      this.updateLiveEventLog(next);
      if (this.liveEventLog) {
        this.liveEventLog.durationSec = finalDuration;
        this.liveEventLog.win = Boolean(action.win);
      }
      sim.lastSnapshot = next;
      await this.triggerPostGameDebrief({
        matchId: sim.matchId,
        forceRemake: Boolean(action.remake),
      });
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.activePlanAbort) {
      this.activePlanAbort.abort();
      this.activePlanAbort = null;
    }
    if (this.activeDebriefAbort) {
      this.activeDebriefAbort.abort();
      this.activeDebriefAbort = null;
    }
    if (this.activeDebriefQaAbort) {
      this.activeDebriefQaAbort.abort();
      this.activeDebriefQaAbort = null;
    }
    if (this.currentMatchId) {
      this.retireLane(this.getMatchCoachLaneKey(this.currentMatchId));
    }
    if (this.sim && this.sim.matchId !== this.currentMatchId) {
      this.retireLane(this.getMatchCoachLaneKey(this.sim.matchId));
    }
    this.retireLane('gameplan');
    this.retireLane('postgame');
    this.retireLane('debrief-qa');
    this.queuedLive = null;
    this.inFlightLive = null;
  }
}
