import type { GameModeKind, Role } from './types';

// ============================================================================
// Core Coach Enums & Constants
// ============================================================================

export type CoachLifecyclePhase =
  | 'standby'  // Lobby / None / Matchmaking
  | 'draft'    // ChampSelect (picking/banning)
  | 'plan'     // FINALIZATION / Loading (K1 Game Plan)
  | 'live'     // InProgress (main window auto-hides; Live view if reopened)
  | 'debrief'; // PreEndOfGame / EndOfGame (K7 Debrief)

export type CoachProactiveLevel = 'on-demand' | 'minimal' | 'standard';

export type PillPositionPreset = 'right-upper' | 'top-center';

export type CoachInGameDisplayMode = 'secondary-auto' | 'tray';

export interface WindowPosition {
  x: number;
  y: number;
}

export type CoachHotkeyPreset = 'f6-f8' | 'f9-f11' | 'alt-f6-f8';

export interface CoachHotkeySet {
  askNow: string;
  augmentScan: string;
  muteToggle: string;
  label: string;
  shortLabels: {
    askNow: string;
    augmentScan: string;
    muteToggle: string;
  };
}

export const COACH_HOTKEY_PRESETS: Readonly<Record<CoachHotkeyPreset, CoachHotkeySet>> = {
  'f6-f8': {
    askNow: 'F6',
    augmentScan: 'F7',
    muteToggle: 'F8',
    label: 'F6–F8',
    shortLabels: { askNow: 'F6', augmentScan: 'F7', muteToggle: 'F8' },
  },
  'f9-f11': {
    askNow: 'F9',
    augmentScan: 'F10',
    muteToggle: 'F11',
    label: 'F9–F11',
    shortLabels: { askNow: 'F9', augmentScan: 'F10', muteToggle: 'F11' },
  },
  'alt-f6-f8': {
    askNow: 'Alt+F6',
    augmentScan: 'Alt+F7',
    muteToggle: 'Alt+F8',
    label: 'Alt+F6–F8',
    shortLabels: { askNow: 'Alt+F6', augmentScan: 'Alt+F7', muteToggle: 'Alt+F8' },
  },
};

export function getHotkeyPresetConfig(preset?: CoachHotkeyPreset | string): CoachHotkeySet {
  if (preset && Object.prototype.hasOwnProperty.call(COACH_HOTKEY_PRESETS, preset)) {
    return COACH_HOTKEY_PRESETS[preset as CoachHotkeyPreset];
  }
  return COACH_HOTKEY_PRESETS['f6-f8'];
}

export type CoachTriggerKind =
  | 'GAME_PLAN'    // K1: Loading game plan (neon-medium)
  | 'DEATH_REVIEW' // K2: Post-death review + shop + folded K3 (helium-medium)
  | 'THREAT_ADAPT' // K3: Alive enemy legendary spike (helium-medium, standard only)
  | 'SWING_CALL'   // K4: Objective / combat-gold swing call (helium-medium)
  | 'ASK_NOW'      // K5: F6 user-triggered immediate advice (helium-medium)
  | 'AUGMENT_PICK' // K6: F7 3-card Augment OCR recommendation (helium-medium)
  | 'POST_DEBRIEF'; // K7: Post-game causal debrief (neon-xhigh)

export type CoachTone = 'info' | 'good' | 'warn' | 'danger';

export type CoachSlotPositionZh = '左' | '中' | '右';

export const COACH_IPC_CHANNELS = {
  GET_STATE: 'coach-get-state',
  ASK_NOW: 'coach-ask-now',
  SCAN_AUGMENTS: 'coach-scan-augments',
  TOGGLE_MUTE: 'coach-toggle-mute',
  SPEAK_TEXT: 'coach-speak-text',
  SIM_ACTION: 'coach-sim-action',
  STATE_UPDATED: 'coach-state-updated',
  TTS_AUDIO: 'coach-tts-audio',
  PILL_DISPLAY: 'coach-pill-display',
  ASK_DEBRIEF: 'coach-ask-debrief',
  DISMISS_HABIT: 'coach-dismiss-habit',
  coachAskDebrief: 'coach-ask-debrief',
  coachDismissHabit: 'coach-dismiss-habit',
} as const;

export const COACH_HOTKEY_DEFAULTS = {
  askNow: 'F6',
  augmentScan: 'F7',
  muteToggle: 'F8',
} as const;

export const COACH_REMAKE_THRESHOLD_SEC = 300; // < 5 min: skip debrief & habit write

export interface WindowPhysicalRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

// ============================================================================
// LCU Gameflow & Finalized Match Comp (W4 lcuWatcher -> W2 coachOrchestrator)
// ============================================================================

export interface LcuCredentialsRef {
  port: number;
  password: string;
}

export interface LcuTeamChampionEntry {
  championId: number;
  summonerId?: number;
  puuid?: string;
  riotId?: string;
  teamId: 100 | 200;
  assignedPosition?: Role;
}

export interface LcuGameflowMatchInfo {
  phase: string;
  gameId?: number;
  queueId?: number;
  gameMode?: GameModeKind | null;
  rawGameMode?: string; // e.g. CLASSIC, ARAM, KIWI, CHERRY
  mapId?: number;
  teamOne: LcuTeamChampionEntry[];
  teamTwo: LcuTeamChampionEntry[];
  myTeamId?: 100 | 200;
  localChampionId?: number;
}

export interface FinalizedTeamMember {
  championId: number;
  zhName: string;
  enName: string;
  role?: Role;
  isMe?: boolean;
}

export interface FinalizedCompContext {
  matchId: string;
  compKey: string; // deterministic sorted allyIds + '|' + sorted enemyIds
  gameMode: GameModeKind;
  myRole?: Role;
  myChampionId: number;
  myChampionZh: string;
  allies: FinalizedTeamMember[];
  enemies: FinalizedTeamMember[];
  draftSummary?: string;
}

// ============================================================================
// Riot 2999 Live Client Data API Normalized Schema (W1 liveClientWatcher)
// ============================================================================

export interface LiveItemSnapshot {
  itemId: number;
  displayName: string;
  price: number;
  count: number;
  consumable: boolean;
  slot: number;
}

export interface LivePlayerSnapshot {
  riotId: string;
  summonerName: string;
  championName: string;
  rawChampionName: string;
  championId?: number;
  zhName: string;
  team: 'ORDER' | 'CHAOS';
  position: string; // TOP | JUNGLE | MIDDLE | BOTTOM | UTILITY | ''
  level: number;
  isDead: boolean;
  respawnTimer: number;
  kills: number;
  deaths: number;
  assists: number;
  creepScore: number;
  wardScore: number;
  keystoneName?: string;
  spellOne?: string;
  spellTwo?: string;
  items: LiveItemSnapshot[];
  combatGold: number; // sum(price * count) for !consumable
}

export interface LiveEventRecord {
  eventId: number;
  eventName: string; // DragonKill, BaronKill, HordeKill, AtakhanKill, HeraldKill, ChampionKill, TurretKilled, InhibKilled, Ace, GameEnd
  eventTime: number;
  killerName?: string;
  victimName?: string;
  assisters?: string[];
  dragonType?: string;
  stolen?: boolean;
  turretKilled?: string;
  acer?: string;
  acingTeam?: string;
  result?: 'Win' | 'Lose';
}

export interface LiveGameSnapshot {
  source: 'live-2999' | 'simulator';
  matchId: string;
  gameMode: string; // CLASSIC, ARAM, KIWI, CHERRY
  mapNumber: number;
  mapTerrain: string;
  gameTime: number;
  myRiotId: string;
  myTeam: 'ORDER' | 'CHAOS';
  activeCurrentGold: number;
  activeStats: {
    attackDamage: number;
    abilityPower: number;
    armor: number;
    magicResist: number;
    maxHealth: number;
    critChance: number;
    abilityHaste: number;
  };
  allPlayers: LivePlayerSnapshot[];
  events: LiveEventRecord[];
  allyCombatGold: number;
  enemyCombatGold: number;
  combatGoldDiff: number; // allyCombatGold - enemyCombatGold
  capturedAt: number;
}

export interface EnemyLegendaryCompletion {
  enemyRiotId: string;
  enemyChampionZh: string;
  enemyChampionEn: string;
  enemyKills: number;
  itemId: number;
  itemName: string;
  price: number;
  gameTime: number;
  isCounterableSpike: boolean;
  spikeCategory?: 'healing' | 'armor-stack' | 'mr-stack' | 'zhonya-ga-qss' | 'fed-carry' | 'mejai';
}

// ============================================================================
// Turning-Point Detector (W1 turningPointDetector -> W2 coachOrchestrator)
// ============================================================================

export interface CoachTrigger {
  id: string;
  kind: CoachTriggerKind;
  priority: 1 | 2 | 3 | 4; // 1=K5/K6, 2=K2, 3=K4, 4=K3
  dedupeKey: string;
  gameTime: number;
  createdAt: number;
  ttlMs: number;
  respawnTimer?: number;
  payload: Record<string, unknown>;
}

export interface TurningPointDetectorConfig {
  proactiveLevel: CoachProactiveLevel;
  gameMode?: GameModeKind;
}

export interface TurningPointDetectorState {
  lastProactiveAtMs: number;
  lastKillAtMs: number;
  lastAramDeathAtMs: number;
  firedDedupeKeys: Set<string>;
  seenEventIds: Set<number>;
  seenEnemyItemKeys: Set<string>; // `${riotId}:${itemId}`
  pendingEnemyLegendaries: EnemyLegendaryCompletion[]; // folded into K2 Death Review
  allyDragonCount: number;
  enemyDragonCount: number;
  lastGoldBucket: number; // -2 (-6k), -1 (-3k), 0, +1 (+3k), +2 (+6k)
  lastLeadSide: 'ally' | 'enemy' | 'even';
}

export interface MatchEventLogSummary {
  matchId: string;
  gameMode: string;
  durationSec: number;
  win?: boolean;
  myChampionId?: number;
  myChampionZh: string;
  myRole?: string;
  myDeathTimesSec: number[];
  majorEvents: LiveEventRecord[];
  goldDiffSamples: Array<{ gameTime: number; diff: number }>;
  finalSnapshot: LiveGameSnapshot | null;
}

// ============================================================================
// Post-Game Telemetry Bundle (W1 postGameFetcher -> W2 coachOrchestrator)
// ============================================================================

export interface PostGameParticipantStats {
  championId: number;
  championName: string;
  zhName: string;
  teamId: 100 | 200;
  isMe: boolean;
  role?: string;
  kills: number;
  deaths: number;
  assists: number;
  creepScore: number;
  goldEarned: number;
  damageToChampions: number;
  damageTaken: number;
  visionScore: number;
  items: number[];
}

export interface PostGameTimelineFrame {
  minute: number;
  allyGold: number;
  enemyGold: number;
  goldDiff: number;
  myGold: number;
  myCs: number;
  myXp: number;
}

export interface PostGameTimelineEvent {
  timestampSec: number;
  type: string;
  killerChampZh?: string;
  victimChampZh?: string;
  monsterType?: string;
  buildingType?: string;
  lane?: string;
}

export interface PostGameBundle {
  matchId: string;
  gameId?: number;
  win: boolean;
  durationSec: number;
  isRemake: boolean; // durationSec < COACH_REMAKE_THRESHOLD_SEC
  gameMode: string;
  myChampionId?: number;
  myChampionZh: string;
  participants: PostGameParticipantStats[];
  timelineFrames: PostGameTimelineFrame[];
  timelineEvents: PostGameTimelineEvent[];
  sourceFlags: {
    hasEogBlock: boolean;
    hasMatchDetail: boolean;
    hasTimeline: boolean;
    hasLiveLog: boolean;
  };
}

// ============================================================================
// Augment OCR & Catalog (W3 tts-ocr-native)
// ============================================================================

export interface AugmentCatalogEntry {
  id: string;
  apiName: string;
  nameEn: string;
  nameZh?: string;
  descEn: string;
  descZh?: string;
  rarity?: string;
}

export interface AugmentCardOcr {
  slot: 1 | 2 | 3; // 1=左, 2=中, 3=右
  positionLabel: CoachSlotPositionZh;
  rawText: string;
  matchedNameEn?: string;
  matchedNameZh?: string;
  matchedDesc?: string;
  confidence: number; // 0..1
}

export interface AugmentScanResult {
  ok: boolean;
  cards: AugmentCardOcr[];
  ocrHash: string;
  elapsedMs: number;
  languageUsed: 'en-US' | 'zh-Hans-CN' | 'none';
  error?: string;
}

export interface AugmentHistoryEntry {
  gameTime: number;
  offered: string[]; // offered card labels (actual pick is unknown!)
  recommendedSlot: 1 | 2 | 3;
  recommendedName: string;
}

// ============================================================================
// TTS Audio & Subtitle Pill (W3 -> W4 -> W5a)
// ============================================================================

export interface TtsSynthesizeOptions {
  text: string;
  lang?: string; // default 'zh-CN'
  maxChunkChars?: number; // default 160
  signal?: AbortSignal;
}

export interface TtsSynthesizeResult {
  ok: boolean;
  chunksBase64: string[];
  cachedHits: number;
  elapsedMs: number;
  error?: string;
}

export interface TtsAudioPayload {
  utteranceId: string;
  priority: number; // 1=highest (K5/K6), 2=K2, 3=K4/K1, 4=K3
  earcon: boolean; // true ONLY before proactive K2/K3/K4
  rate: number; // 0.9..1.35
  volume: number; // 0.1..1.0
  chunksBase64: string[]; // empty => fallback to window.speechSynthesis
  fallbackText: string;
  interruptLower?: boolean;
}

export interface PillDisplayEvent {
  id: string;
  tone: CoachTone;
  primary: string; // <=25 zh chars
  secondary?: string; // optional <=22 zh chars
  isUserRequested: boolean; // true for K5/K6 => 2px brass left rule
  lingerMs: number; // default 6000ms (1500ms for mute/status toast)
}

// ============================================================================
// Coach LLM Results, Ledger, Memory & UI State (W2 -> W4 -> W5a/W5b)
// ============================================================================

export interface GamePlanResult {
  matchId: string;
  compKey: string;
  model: string;
  elapsedMs: number;
  winCondition: string; // 胜负手 <=30字
  lanePlan: string; // 对线/节奏 <=30字
  watchOut: string; // 当心 <=30字
  buildDeviation?: string; // 出装偏离 (可选)
  habitReminder?: string; // K8 上局带入习惯
  voiceScript: string; // 合并语音稿 <=90字
  spokenAloud: boolean; // false if finished after gameTime > 60s
  generatedAt: number;
}

export interface LiveCoachUtterance {
  id: string;
  kind: Exclude<CoachTriggerKind, 'GAME_PLAN' | 'POST_DEBRIEF'>;
  gameTime: number;
  speak: boolean;
  tone: CoachTone;
  voiceText: string;
  pillPrimary: string;
  pillSecondary?: string;
  isUserRequested: boolean;
  model: string;
  elapsedMs: number;
  createdAt: number;
}

export interface CoachLedgerEntry {
  gameTime: number;
  kind: CoachTriggerKind;
  spokenText: string;
  pillPrimary: string;
  triggerSummary: string;
}

export interface DebriefMoment {
  gameTimeSec: number; // maps to hairline timeline position
  timeLabel: string; // e.g. "14:32"
  whatHappened: string;
  betterPlay: string;
  adherenceNote?: string; // optional factual advice-adherence note
}

export interface PostGameDebriefResult {
  matchId: string;
  win: boolean;
  durationSec: number;
  myChampionId?: number;
  myChampionZh: string;
  verdict: string; // 1-line summary
  moments: DebriefMoment[]; // 1..3 moments (strictly <=3)
  nextGameHabit: string; // K8 persisted habit
  myDeathTimesSec: number[];
  model: string;
  elapsedMs: number;
  generatedAt: number;
}

export interface DebriefQaTurn {
  id: string;
  question: string;
  answer: string;
  model: string;
  elapsedMs: number;
  createdAt: number;
}

export interface CoachHabitEntry {
  matchId: string;
  championZh: string;
  habit: string;
  createdAt: number;
}

export interface CoachStatusState {
  phase: CoachLifecyclePhase;
  matchId: string | null;
  gameMode?: GameModeKind;
  liveConnected: boolean;
  simActive: boolean;
  muted: boolean;
  hotkeysActive: boolean;
  hotkeyPreset?: CoachHotkeyPreset;
  hotkeyStatus: {
    askNow: boolean;
    augmentScan: boolean;
    muteToggle: boolean;
  };
  gamePlanStatus: 'idle' | 'running' | 'done' | 'error';
  gamePlan: GamePlanResult | null;
  liveBusy: boolean;
  liveGameTimeSec: number;
  recentUtterances: LiveCoachUtterance[]; // newest-first or chronological (UI caps display at 6-10)
  debriefStatus: 'idle' | 'running' | 'done' | 'error' | 'skipped';
  debriefSkippedReason?: string; // e.g. remake < 5 min
  debriefStartedAt?: number;
  debriefElapsedMs?: number;
  debriefWin?: boolean;
  debriefMyChampionId?: number;
  debriefMyChampionZh?: string;
  debriefDeathTimesSec: number[]; // available at 0ms from 2999 log
  debriefDurationSec: number;
  debrief: PostGameDebriefResult | null;
  debriefQa?: DebriefQaTurn[];
  debriefQaBusy?: boolean;
  debriefQaError?: string;
  lastHabit: CoachHabitEntry | null;
  habits?: CoachHabitEntry[];
  error?: string;
}

export type LiveSimAction =
  | { type: 'start-plan'; mode?: GameModeKind }
  | { type: 'death'; gold?: number; respawnSec?: number }
  | { type: 'swing'; kind: 'baron' | 'gold-flip' | 'soul-point' }
  | { type: 'threat'; enemyChamp?: string; itemName?: string }
  | { type: 'augment'; cards?: [string, string, string] }
  | { type: 'ask-now' }
  | { type: 'end-game'; win?: boolean; remake?: boolean }
  | { type: 'reset' };

// ============================================================================
// Cross-Worker Module Contract Interfaces (W1 / W2 / W3 / W4)
// ============================================================================

export interface ILiveClientWatcher {
  start(): void;
  stop(): void;
  setActiveMatchHint(matchId: string | null, gameMode?: GameModeKind): void;
  getLastSnapshot(): LiveGameSnapshot | null;
  getEventLogSummary(): MatchEventLogSummary | null;
  resetMatch(): void;
}

export interface ITtsService {
  synthesize(opts: TtsSynthesizeOptions): Promise<TtsSynthesizeResult>;
  clearCache(): void;
}

export interface IAugmentCatalog {
  ensureLoaded(): Promise<void>;
  matchCardText(rawText: string): {
    entry: AugmentCatalogEntry | null;
    confidence: number;
  };
  size(): number;
}

export interface IAugmentOcrService {
  scanCards(): Promise<AugmentScanResult>;
  dispose(): void;
}

export interface ICoachMemoryStore {
  getRecentHabits(limit?: number): CoachHabitEntry[];
  getHabits?(limit?: number): CoachHabitEntry[];
  getLatestHabit(): CoachHabitEntry | null;
  recordHabit(entry: CoachHabitEntry): CoachHabitEntry[];
  removeHabit?(matchId: string): CoachHabitEntry[];
  clearHabits?(): void;
  clear(): void;
}

export interface IPillWindowController {
  showPill(event: PillDisplayEvent, preset: PillPositionPreset): Promise<void>;
  reposition(preset: PillPositionPreset): Promise<void>;
  hide(): void;
  destroy(): void;
}
