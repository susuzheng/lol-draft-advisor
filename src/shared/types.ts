import type {
  CoachHotkeyPreset,
  CoachInGameDisplayMode,
  CoachProactiveLevel,
  CoachStatusState,
  LiveSimAction,
  PillDisplayEvent,
  PillPositionPreset,
  TtsAudioPayload,
  WindowPosition,
} from './coachTypes';

export type Role = 'TOP' | 'JUNGLE' | 'MIDDLE' | 'BOTTOM' | 'UTILITY';

export type GameModeKind = 'sr-draft' | 'aram' | 'aram-mayhem' | 'arena';

export const ALL_ROLES: Role[] = ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'];

export const ROLE_LABELS_ZH: Record<Role, string> = {
  TOP: '上单',
  JUNGLE: '打野',
  MIDDLE: '中单',
  BOTTOM: '下路',
  UTILITY: '辅助',
};

export type TurnState =
  | 'IDLE'
  | 'PLANNING'
  | 'MY_BAN'
  | 'MY_PICK'
  | 'NEXT_IS_ME'
  | 'WAITING'
  | 'LOCKED'
  | 'FINALIZATION';

export interface DraftSlot {
  cellId: number;
  championId: number;
  intentId: number;
  effectiveChampionId: number;
  status: 'empty' | 'intent' | 'hovering' | 'locked';
  assignedPosition?: Role;
  inferredRole?: Role;
  roleConfidence?: number;
  isFlex?: boolean;
  manualRoleOverride?: Role;
  manualChampionOverride?: number;
}

export interface DraftState {
  source: 'lcu' | 'simulator';
  connected: boolean;
  inChampSelect: boolean;
  gameMode?: GameModeKind;
  queueId?: number;
  patch: string;
  turnState: TurnState;
  phase: string;
  timeLeftMs: number;
  localPlayerCellId: number;
  myTeam: DraftSlot[];
  theirTeam: DraftSlot[];
  bans: number[];
  benchChampionIds?: number[];
  pickableChampionIds?: number[];
  updatedAt: number;
}

export interface MatchupRecord {
  play: number;
  win: number;
}

export interface SynergyRecord {
  play: number;
  win: number;
  position: string;
}

export interface BotChampStats {
  play: number;
  winRate: number;
  pickRate: number;
  banRate: number;
  tier: number;
  rank: number;
  rankPrevPatch: number;
  rankDelta: number;
  isApc: boolean;
  counters: Record<number, MatchupRecord>;
  synergies: Record<number, SynergyRecord>;
  summonerSpells: number[];
}

export interface SupChampStats {
  play: number;
  winRate: number;
  tier: number;
  rank: number;
  counters: Record<number, MatchupRecord>;
}

export interface RoleChampStats {
  play: number;
  winRate: number;
  pickRate: number;
  banRate: number;
  tier: number;
  rank: number;
  rankPrevPatch: number;
  rankDelta: number;
  isApc?: boolean;
  counters: Record<number, MatchupRecord>;
  synergies: Record<number, SynergyRecord>;
  summonerSpells: number[];
}

export interface AramChampStats {
  play: number;
  winRate: number;
  pickRate: number;
  tier: number;
  rank: number;
  rankPrevPatch: number;
  rankDelta: number;
  kda: number;
}

export interface ArenaSynergyRecord {
  play: number;
  win: number;
  firstPlace: number;
  totalPlace: number;
}

export interface ArenaChampStats {
  play: number;
  winRate: number;
  firstPlaceRate: number;
  avgPlace: number;
  pickRate: number;
  banRate: number;
  tier: number;
  rank: number;
  synergies: Record<number, ArenaSynergyRecord>;
}

export interface PatchChampionInfo {
  id: number;
  key: string;
  enName: string;
  zhName: string;
  zhTitle: string;
  iconUrl: string;
  tags: string[];
  aliases: string[];
  roleRates: Record<Role, number>;
  roleStats?: Partial<Record<Role, RoleChampStats>>;
  adcStats?: BotChampStats;
  supStats?: SupChampStats;
  aramStats?: AramChampStats;
  arenaStats?: ArenaChampStats;
}

export interface PatchSnapshot {
  ddVersion: string;
  shortPatch: string;
  generatedAt: string;
  region: string;
  champions: Record<number, PatchChampionInfo>;
  roleChampionIds?: Record<Role, number[]>;
  botChampionIds: number[];
  supportChampionIds: number[];
  metaMovers: {
    rising: Array<{ id: number; rankDelta: number }>;
    falling: Array<{ id: number; rankDelta: number }>;
  };
}

export interface StatDeltaDetail {
  games: number;
  winRate: number;
  expectedWinRate: number;
  rawDelta: number;
  smoothedDelta: number;
}

export interface ReasonPill {
  tone: 'good' | 'warn' | 'bad' | 'info';
  text: string;
}

export interface QuantCandidate {
  championId: number;
  role: Role;
  key: string;
  zhName: string;
  enName: string;
  iconUrl: string;
  isApc: boolean;
  damageType: 'AD' | 'AP' | 'HYBRID';
  laneStyle: string;
  tier: number;
  rank: number;
  rankDelta: number;
  patchWinRate: number;
  patchPickRate: number;
  score: number;
  breakdown: {
    meta: number;
    synergy: number;
    lane: number;
    comp: number;
    blind: number;
  };
  synergyPartnerRole?: Role;
  synergyPartnerName?: string;
  synergyStats?: StatDeltaDetail;
  vsLaneOppName?: string;
  vsLaneStats?: StatDeltaDetail;
  vsAdcStats?: StatDeltaDetail;
  reasons: ReasonPill[];
  recommendedSpells: string[];
  poolSource?: 'current' | 'bench' | 'open';
  compFillScore?: number;
  arenaFirstPlaceRate?: number;
  arenaAvgPlace?: number;
}

export interface SwapVerdict {
  action: 'keep' | 'swap' | 'pick';
  targetChampionId: number;
  currentChampionId?: number;
  scoreDiff: number;
  summary: string;
}

export interface BanSuggestion {
  championId: number;
  zhName: string;
  enName: string;
  iconUrl: string;
  role: Role;
  threatScore: number;
  reason: string;
}

export interface QuantAnalysisResult {
  patch: string;
  elapsedMs: number;
  gameMode?: GameModeKind;
  currentChampionId?: number;
  swapVerdict?: SwapVerdict;
  myRole: Role;
  myRoleSource: 'lcu' | 'manual' | 'default';
  isBlindPick: boolean;
  weights: {
    meta: number;
    synergy: number;
    lane: number;
    comp: number;
    blind: number;
  };
  primaryPartnerSlot: DraftSlot | null;
  primaryPartnerRole: Role | null;
  enemyLaneSlot: DraftSlot | null;
  allySupportSlot: DraftSlot | null;
  enemyBotSlot: DraftSlot | null;
  enemySupportSlot: DraftSlot | null;
  inferredEnemies: DraftSlot[];
  supMatchupDelta?: StatDeltaDetail;
  candidates: QuantCandidate[];
  banSuggestions: BanSuggestion[];
  compWarnings: string[];
  teamDamageSummary: {
    allyAdCount: number;
    allyApCount: number;
    enemyTankScore: number;
    enemyDiveScore: number;
    enemyPickCcScore: number;
    allyPeelScore: number;
  };
}

export interface LlmPickAdvice {
  championId: number;
  rank: number;
  badge: string;
  lanePlan: string;
  teamfightNote: string;
  summonerTip: string;
  riskNote?: string;
}

export interface LlmTokenUsage {
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  cacheReadTokens: number;
}

export interface LlmRerankResult {
  provider: LlmProviderType;
  model: string;
  elapsedMs: number;
  headline: string;
  laneVerdict: string;
  picks: LlmPickAdvice[];
  warnings: string[];
  generatedAt: number;
  rawText?: string;
  cached?: boolean;
  tierLabel?: string;
  tokenUsage?: LlmTokenUsage;
}

export type LlmProviderType = 'agy-cli' | 'codex-cli' | 'claude-cli' | 'http-api';
export type HttpApiFormat = 'gemini' | 'openai';
export type EffortLevel = 'low' | 'medium' | 'high';
export type AgyRoutingMode = 'adaptive' | 'fixed';
export type CliRoutingMode = AgyRoutingMode;
export type PatchRegion = 'na' | 'global' | 'kr' | 'euw';
export type CliAuthState = 'authenticated' | 'unauthenticated' | 'unknown';

export interface AppSettings {
  provider: LlmProviderType;
  agyPath: string;
  agyRoutingMode: AgyRoutingMode;
  agyModel: string;
  agyEffort: EffortLevel;
  codexPath: string;
  codexRoutingMode: CliRoutingMode;
  codexModel: string;
  codexEffort: EffortLevel;
  claudePath: string;
  claudeRoutingMode: CliRoutingMode;
  claudeModel: string;
  claudeEffort: EffortLevel;
  httpApiFormat: HttpApiFormat;
  httpBaseUrl: string;
  httpApiKey: string;
  httpModel: string;
  llmTimeoutSec: number;
  autoTriggerLlm: boolean;
  onlySummonersRiftDraft: boolean;
  autoShowSrDraft: boolean;
  autoShowAram: boolean;
  autoShowArena: boolean;
  autoHideToTray: boolean;
  includeApc: boolean;
  excludedChampIds: number[];
  alwaysOnTop: boolean;
  customLockfilePath: string;
  remotePatchFeedUrl: string;
  patchRegion: PatchRegion;
  onboardingCompleted: boolean;
  coachVoiceEnabled: boolean;
  coachVoiceRate: number;
  coachVoiceVolume: number;
  coachSubtitleEnabled: boolean;
  coachSubtitlePosition: PillPositionPreset;
  coachProactiveLevel: CoachProactiveLevel;
  coachPostGameEnabled: boolean;
  coachHotkeyPreset: CoachHotkeyPreset;
  coachInGameDisplay: CoachInGameDisplayMode;
  coachSecondaryPos: WindowPosition | null;
}

export const DEFAULT_SETTINGS: AppSettings = {
  provider: 'agy-cli',
  agyPath: '',
  agyRoutingMode: 'adaptive',
  agyModel: '',
  agyEffort: 'low',
  codexPath: '',
  codexRoutingMode: 'adaptive',
  codexModel: '',
  codexEffort: 'low',
  claudePath: '',
  claudeRoutingMode: 'adaptive',
  claudeModel: '',
  claudeEffort: 'low',
  httpApiFormat: 'gemini',
  httpBaseUrl: '',
  httpApiKey: '',
  httpModel: 'gemini-2.5-flash',
  llmTimeoutSec: 30,
  autoTriggerLlm: true,
  onlySummonersRiftDraft: true,
  autoShowSrDraft: true,
  autoShowAram: true,
  autoShowArena: true,
  autoHideToTray: true,
  includeApc: true,
  excludedChampIds: [],
  alwaysOnTop: true,
  customLockfilePath: '',
  remotePatchFeedUrl: '',
  patchRegion: 'na',
  onboardingCompleted: false,
  coachVoiceEnabled: true,
  coachVoiceRate: 1.15,
  coachVoiceVolume: 0.85,
  coachSubtitleEnabled: true,
  coachSubtitlePosition: 'right-upper',
  coachProactiveLevel: 'minimal',
  coachPostGameEnabled: true,
  coachHotkeyPreset: 'f6-f8',
  coachInGameDisplay: 'secondary-auto',
  coachSecondaryPos: null,
};

export interface CliStatus {
  agyInstalled: boolean;
  agyPath: string;
  codexInstalled: boolean;
  codexPath: string;
  claudeInstalled: boolean;
  claudePath: string;
  agyAuth?: CliAuthState;
  codexAuth?: CliAuthState;
  claudeAuth?: CliAuthState;
}

export interface LcuStatus {
  connected: boolean;
  inChampSelect: boolean;
  port?: number;
  gameflowPhase?: string;
  message: string;
}

export interface LlmStatusEvent {
  state: 'idle' | 'running' | 'done' | 'error' | 'cancelled' | 'skipped';
  requestKey?: string;
  provider?: LlmProviderType;
  model?: string;
  tierLabel?: string;
  cached?: boolean;
  skippedReason?: string;
  startedAt?: number;
  elapsedMs?: number;
  error?: string;
  result?: LlmRerankResult;
}

export interface AppUpdateInfo {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseUrl: string;
  installerUrl?: string;
  portableUrl?: string;
  publishedAt?: string;
  releaseNotes?: string;
  checkedAt: number;
  error?: string;
}

export interface InitStatePayload {
  settings: AppSettings;
  patch: PatchSnapshot | null;
  lcuStatus: LcuStatus;
  draft: DraftState | null;
  cliStatus: CliStatus;
}

export interface AdvisorApi {
  getInitState: () => Promise<InitStatePayload>;
  updateSettings: (partial: Partial<AppSettings>) => Promise<AppSettings>;
  detectClis: () => Promise<CliStatus>;
  launchCliSetup: (
    provider: 'agy-cli' | 'codex-cli' | 'claude-cli',
    action: 'install' | 'login',
  ) => Promise<{ ok: boolean; message: string }>;
  openExternalUrl: (url: string) => Promise<{ ok: boolean }>;
  listAgyModels: () => Promise<{ ok: boolean; models: string[]; error?: string }>;
  testLlm: () => Promise<{ ok: boolean; latencyMs: number; message: string; model?: string }>;
  triggerLlmRerank: (
    draft: DraftState,
    quant: QuantAnalysisResult,
    requestKey: string,
    options?: { manual?: boolean },
  ) => Promise<void>;
  cancelLlmRerank: () => Promise<void>;
  clearLlmCache: () => Promise<void>;
  syncPatchData: () => Promise<{ ok: boolean; message: string; patch?: PatchSnapshot }>;
  checkAppUpdate: (force?: boolean) => Promise<AppUpdateInfo>;
  windowControl: (action: 'minimize' | 'close' | 'toggle-pin') => Promise<{ alwaysOnTop?: boolean }>;
  onSettingsUpdated: (cb: (settings: AppSettings) => void) => () => void;
  onLcuDraftUpdate: (cb: (draft: DraftState) => void) => () => void;
  onLcuStatus: (cb: (status: LcuStatus) => void) => () => void;
  onLlmStatus: (cb: (event: LlmStatusEvent) => void) => () => void;
  onPatchUpdated: (cb: (patch: PatchSnapshot) => void) => () => void;
  getCoachState: () => Promise<CoachStatusState>;
  coachAskNow: () => Promise<void>;
  coachScanAugments: () => Promise<void>;
  coachToggleMute: () => Promise<{ muted: boolean }>;
  coachSpeakText: (text: string) => Promise<void>;
  coachSimAction: (action: LiveSimAction) => Promise<void>;
  coachAskDebrief: (question: string) => Promise<void>;
  coachDismissHabit: (matchId?: string) => Promise<void>;
  onCoachState: (cb: (state: CoachStatusState) => void) => () => void;
  onCoachTtsAudio: (cb: (payload: TtsAudioPayload) => void) => () => void;
  onPillDisplay: (cb: (event: PillDisplayEvent) => void) => () => void;
}
