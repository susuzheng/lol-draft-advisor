# LLM Coach — Finalized Systems, Telemetry & LLM-Pipeline Contract (v0.2)

Status: **FINALIZED JOINT CONTRACT (`neon-architect` + `opus-architect`)**. Grounded in live Windows 11 probes.

---

## 1. Verified Empirical Grounding (Windows 11 Machine)

| Subsystem | Verified Fact | Final Design |
|---|---|---|
| **TTS** | SAPI/OneCore = `en-US` only; Edge WS = `HTTP 403`. **Google Translate TTS** (`translate.google.com/translate_tts?ie=UTF-8&tl=zh-CN&client=tw-ob&q=...`) = **HTTP 200, 40 KB MP3 in `171ms`**, zero key. | Main process fetches MP3 (chunked at zh punctuation `<=160 chars`, SHA-1 LRU cache max 40, prefetch N+1) → IPC binary to `mainWindow` (`backgroundThrottling: false`) HTML5 `<audio>` (`1.15x` default speed + volume). 120ms WebAudio earcon ONLY before proactive `K2/K3/K4`. Fallback: `speechSynthesis` (if user adds Win11 zh-CN voice) → silent pill + chime. |
| **Augment OCR (K6 — P0)** | Win11 `Windows.Media.Ocr` has native **`en-US` + `zh-Hans-CN`**. GDI capture **`73ms`** + WinRT OCR **`69ms`** = **`~140ms` warm**, 100% accurate on 3-card layout. CDragon `arena/en_us.json` (521 KB) & `zh_cn.json` (524 KB) = **HTTP 200**. | Persistent warm PS WinRT worker captures `League of Legends.exe` window rect (`getLeagueGamePhysicalRect()` → fallback primary workArea), slices center band (`x:12%..88%, y:20%..78%`) into **3 disjoint vertical columns** (Left / Mid / Right). `en-US` first → auto-fallback `zh-Hans-CN` if Latin chars < 15. Optional CDragon normalizer + **raw OCR verbatim** so brand-new Mayhem/KIWI augments work day-1. Speaks **`选左 / 选中 / 选右`**. Ledger records `{ offered[], recommendedCard, recommendedName }` — **actual player pick is explicitly marked unknown**. |
| **LLM Pool Latency** | `agy.exe` live 2-turn `stream-json`: **`gemini-helium-medium` = `2.68s` warm (`72%` prefix cache, `init=1.58s`)** vs `helium-low` `2.41s` (only 269ms delta). Verified models: `gemini-4-neon-xhigh`, `gemini-4-neon-medium`, `gemini-helium-medium`, `gemini-helium-low`. | **Single persistent stateful `gemini-helium-medium` worker** for ALL in-game turns (`K2–K6`), ~`2.9s` end-to-end voice start. `match-urgent` cut from V1; serialized depth-1 priority queue waits cleanly (`<=3s`) without killing the KV cache, and flags in-flight background turn as `supersededByUserRequest` so stale K3/K4 audio is dropped silently. |
| **Hotkeys & Vanguard** | `globalShortcut` (`RegisterHotKey`) is 100% read-only & Vanguard-safe (Borderless/Windowed). LoL binds `Ctrl+Q/W/E/R`, `Alt+Q/W/E/R`, `Shift+A`, `F1–F5`, `F9`, `F12`. | Defaults: **`F6` Ask-Now · `F7` Augment Scan · `F8` Mute**. Registered **ONLY** when `gameflow ∈ {GameStart, InProgress}` or Live Simulator is active; `unregisterAll()` immediately on exit/EndOfGame/Lobby so browser `F6`/`F7` are untouched outside games. |

---

## 2. Finalized `agyStreamPool` v2 Lane Table (4 Lanes — `match-urgent` Removed)

`MAX_WORKERS = 4` (LRU eviction skips active `match-coach` worker). Existing `draft` behavior 100% backward-compatible.

| Lane Key | Model | Session Mode | `maxTurns` | `idleTtlMs` | Concurrency Policy | Purpose |
|---|---|---|---|---|---|---|
| `draft` | Adaptive (`neon-medium` / `helium-medium` / `helium-low`) | `stateless` (reset header turn ≥ 2) | 5 | 180s | Abort/replace (existing) | ChampSelect BP rerank |
| `gameplan` | `gemini-4-neon-medium` | `stateless` | 4 | 300s | Abort stale `compKey` on ARAM late swap | K1 Game Plan (SR: `FINALIZATION`; ARAM/Mayhem/Arena: `GameStart` once enemy 10/16 champs reveal!) |
| `match-coach:<matchId>` | `gemini-helium-medium` | **`stateful` (NO reset header)** | **18** (compact & roll cleanly at 18) | **900s (15m)** | **Never kill busy worker**; depth-1 priority queue (`K5/K6 > K2 > K4 > K3`); user request supersedes in-flight proactive audio | ALL in-game turns (`K2`, `K3`, `K4`, `K5`, `K6`). Prewarmed on 2999 connect (0 tokens). Turn 1 seeds Match Header + K1 Plan; every turn carries authoritative `[NOW]` block + `[DELTA]`. |
| `postgame` | `gemini-4-neon-xhigh` | `stateless` | 2 | 120s | Single active per `matchId`, timeout 120s | K7 3-Moment Causal Debrief + Advice-Adherence + K8 Next-Game Habit |

### Stateful-Thread Hallucination Guard & Chinese Speech Rules
- Every `match-coach` turn sends:
  - **`[NOW]`** (~150 tok): `gameTime`, `alive/respawnTimer`, my `zhName`/role/lvl/`currentGold`/items, lane opponent `zhName`/lvl/KDA/items, top 1–2 fed enemies, `teamCombatGoldDiff`, dragons & soul state, `augmentHistory` (`offered + recommended, actual pick unknown`).
  - **`[DELTA]`** (~80–120 tok): events since previous turn + trigger specifics.
- Hard prompt directives:
  1. **NOW-Truth**: *"仅以本轮 `[NOW]` 为当前唯一事实；历史轮次仅作节奏上下文，严禁沿用旧装备/经济/等级。"*
  2. **LIVE_DATA_BOUNDARY**: *"你看不到小地图坐标、敌方技能/召唤师技能冷却、敌方血量蓝量与兵线位置；禁止编造看到敌方打野位置或技能CD。"*
  3. **Chinese Speech Enforcement**: Pass `patch.champions[id].zhName` for all 10 players; require `voice` & `pill` to use natural Simplified Chinese shorthand for champions & items (e.g., `金克丝`, `无尽`, `中娅`, `大龙`), never raw English `displayName`.
  4. **Silence Preferred**: Output schema includes `"speak": boolean`; if no game-specific deviation exists beyond OP.GG baseline, return `{"speak":false,"voice":"","pill":""}` (never emit generic tips like "多插眼/多补刀/抱团").

---

## 3. Timing & Lifecycle Edge Cases (Locked)

- **K1 Trigger Timing**:
  - **SR Draft**: Fire at `FINALIZATION` (all 10 champs locked in LCU) using LCU-only data.
  - **ARAM / ARAM Mayhem / Arena**: Enemy comp is hidden during ChampSelect → fire immediately on `GameStart` once LCU `/lol-gameflow/v1/session` exposes `gameData.teamOne` + `teamTwo`.
  - **ARAM late-swap guard**: Key K1 by `compKey`; if `compKey` changes before `GameStart`, abort & regenerate.
  - **K1 Voice Deadline**: Speak aloud ONLY if ready at `gameTime <= 60s`; otherwise show text-only in Plan/Live view without interrupting laning.
- **2999 Spent Combat Gold**: Native `allPlayers[].items[]` (`price * count` for `!consumable`). Legendary completion = `price >= 2200 && !consumable`. Defensive normalization: `events.Events ?? events.events`, `EventName ?? EventType`, `creepScore ?? creepsScore`.
- **K3 Policy**: Default `精简` mode folds newly completed enemy legendaries into **K2 Death Review** delta (0 alive interruptions). `标准` mode enables alive K3 strictly for top-5 counterable spikes (healing, >=2 armor/MR stack, fed carry `>=4 kills` lethality/Zhonya/QSS, Mejai's), honoring 75s cooldown + 10s combat-hush.
- **Post-Game K7 Pipeline**: Render hairline timeline at `0ms` from local 2999 `MatchEventLog`; poll LCU `eog-stats-block` + `games/{gameId}` + `game-timelines/{gameId}` (`1s, 3s, 6s`, max `10s`); merge with our **`coachLedger`** (every spoken callout `time + line` for advice-adherence checks) and run `gemini-4-neon-xhigh`. Degrades cleanly if `game-timelines` 404s (Mayhem/Arena/Simulator).

---

## 4. Frozen Contract Outline: `src/shared/coachTypes.ts` (Step 0 — Freeze First!)

All new coach types live in `src/shared/coachTypes.ts`. `src/shared/types.ts` ONLY adds coach settings fields to `AppSettings` and coach methods to `AdvisorApi`.

```ts
// Core lifecycle phases across the unified 410px sidecar
export type CoachLifecyclePhase =
  | 'standby'        // Lobby / None / Matchmaking
  | 'draft'          // ChampSelect (active picking/banning)
  | 'plan'           // FINALIZATION / Loading (K1 Game Plan)
  | 'live'           // InProgress (main window auto-hidden; live log if opened)
  | 'debrief';       // PreEndOfGame / EndOfGame (K7 Debrief)

export type CoachProactiveLevel = 'on-demand' | 'minimal' | 'standard';
export type PillPositionPreset = 'right-upper' | 'top-center';
export type CoachTriggerKind =
  | 'GAME_PLAN'       // K1
  | 'DEATH_REVIEW'    // K2
  | 'THREAT_ADAPT'    // K3
  | 'SWING_CALL'      // K4
  | 'ASK_NOW'         // K5
  | 'AUGMENT_PICK'    // K6
  | 'POST_DEBRIEF';   // K7

export type CoachTone = 'info' | 'good' | 'warn' | 'danger';

// Normalized Riot 2999 snapshot (100% defensive against schema casing)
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
  championId?: number;       // matched against patch.champions
  zhName: string;
  team: 'ORDER' | 'CHAOS';
  position: string;          // TOP/JUNGLE/MIDDLE/BOTTOM/UTILITY/''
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
  combatGold: number;        // sum(price * count) for !consumable
}

export interface LiveEventRecord {
  eventId: number;
  eventName: string;         // DragonKill, BaronKill, HordeKill, AtakhanKill, ChampionKill, ...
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
  gameMode: string;          // CLASSIC, ARAM, KIWI, CHERRY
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
  combatGoldDiff: number;    // ally - enemy
  capturedAt: number;
}

export interface AugmentCardOcr {
  slot: 1 | 2 | 3;           // 1=左, 2=中, 3=右
  rawText: string;
  matchedNameEn?: string;
  matchedNameZh?: string;
  matchedDesc?: string;
  confidence: number;
}

export interface AugmentHistoryEntry {
  gameTime: number;
  offered: string[];
  recommendedSlot: 1 | 2 | 3;
  recommendedName: string;
}

export interface CoachTrigger {
  id: string;
  kind: CoachTriggerKind;
  priority: 1 | 2 | 3 | 4;   // 1=K5/K6, 2=K2, 3=K4, 4=K3
  dedupeKey: string;
  gameTime: number;
  createdAt: number;
  ttlMs: number;
  respawnTimer?: number;
  payload: Record<string, unknown>;
}

// Structured LLM Outputs
export interface GamePlanResult {
  matchId: string;
  compKey: string;
  model: string;
  elapsedMs: number;
  winCondition: string;      // 胜负手 <=30字
  lanePlan: string;          // 对线/节奏 <=30字
  watchOut: string;          // 当心 <=30字
  buildDeviation?: string;   // 出装偏离 (可选)
  habitReminder?: string;    // 上局带入习惯 (K8)
  voiceScript: string;       // 合并播报稿 <=90字
  generatedAt: number;
}

export interface LiveCoachUtterance {
  id: string;
  kind: Exclude<CoachTriggerKind, 'GAME_PLAN' | 'POST_DEBRIEF'>;
  gameTime: number;
  speak: boolean;
  tone: CoachTone;
  voiceText: string;         // 中文语音稿 (<=25字 alive, <=60字 death/ask)
  pillPrimary: string;       // 主句 <=25字
  pillSecondary?: string;    // 可选副句 <=22字
  isUserRequested: boolean;  // true for K5/K6 → brass left rule, no earcon
  model: string;
  elapsedMs: number;
  createdAt: number;
}

export interface DebriefMoment {
  gameTimeSec: number;       // 映射至 hairline timeline 位置
  timeLabel: string;         // e.g. "14:32"
  whatHappened: string;
  betterPlay: string;
  adherenceNote?: string;    // 可选：对比赛中教练建议执行情况
}

export interface PostGameDebriefResult {
  matchId: string;
  win: boolean;
  durationSec: number;
  myChampionId?: number;
  myChampionZh: string;
  verdict: string;           // 一句话定性
  moments: DebriefMoment[];  // 严格 3 条
  nextGameHabit: string;     // K8 持久化习惯
  myDeathTimesSec: number[]; // hairline timeline 小刻度
  model: string;
  elapsedMs: number;
  generatedAt: number;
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
  liveConnected: boolean;
  muted: boolean;
  hotkeysActive: boolean;
  hotkeyStatus: { askNow: boolean; augmentScan: boolean; muteToggle: boolean };
  gamePlanStatus: 'idle' | 'running' | 'done' | 'error';
  gamePlan: GamePlanResult | null;
  liveBusy: boolean;
  recentUtterances: LiveCoachUtterance[]; // last 10
  debriefStatus: 'idle' | 'running' | 'done' | 'error';
  debriefElapsedMs?: number;
  debriefDeathTimesSec: number[];         // available at 0ms from 2999 log
  debriefDurationSec: number;
  debrief: PostGameDebriefResult | null;
  lastHabit: CoachHabitEntry | null;
  error?: string;
}

export interface TtsAudioPayload {
  utteranceId: string;
  priority: number;
  earcon: boolean;           // true only for proactive K2/K3/K4
  rate: number;
  volume: number;
  chunksBase64: string[];    // audio/mpeg base64 chunks (empty → fallback speechSynthesis)
  fallbackText: string;
}

export interface PillDisplayEvent {
  id: string;
  tone: CoachTone;
  primary: string;
  secondary?: string;
  isUserRequested: boolean;
  lingerMs: number;          // default 6000ms (1500ms for mute toast)
}

export type LiveSimAction =
  | { type: 'start-plan'; mode?: 'sr-draft' | 'aram-mayhem' | 'arena' }
  | { type: 'death'; gold?: number; respawnSec?: number }
  | { type: 'swing'; kind: 'baron' | 'gold-flip' | 'soul-point' }
  | { type: 'threat'; enemyChamp?: string; itemName?: string }
  | { type: 'augment'; cards?: [string, string, string] }
  | { type: 'ask-now' }
  | { type: 'end-game'; win?: boolean }
  | { type: 'reset' };
```

### Minimal Additions to `src/shared/types.ts`
- **`AppSettings` additions**:
  - `coachVoiceEnabled: boolean` (default `true`)
  - `coachVoiceRate: number` (default `1.15`, clamp `0.9–1.35`)
  - `coachVoiceVolume: number` (default `0.85`, clamp `0.1–1.0`)
  - `coachSubtitleEnabled: boolean` (default `true`)
  - `coachSubtitlePosition: PillPositionPreset` (default `'right-upper'`)
  - `coachProactiveLevel: CoachProactiveLevel` (default `'minimal'`)
  - `coachPostGameEnabled: boolean` (default `true`)
- **`AdvisorApi` IPC additions**:
  - `getCoachState: () => Promise<CoachStatusState>`
  - `coachAskNow: () => Promise<void>`
  - `coachScanAugments: () => Promise<void>`
  - `coachToggleMute: () => Promise<{ muted: boolean }>`
  - `coachSpeakText: (text: string) => Promise<void>` (for Settings `试听` + Debrief `朗读` link)
  - `coachSimAction: (action: LiveSimAction) => Promise<void>`
  - `onCoachState: (cb: (state: CoachStatusState) => void) => () => void`
  - `onCoachTtsAudio: (cb: (payload: TtsAudioPayload) => void) => () => void`
  - `onPillDisplay: (cb: (event: PillDisplayEvent) => void) => () => void`

---

## 5. Finalized Stage-2 Parallel Swarm Ownership (Step 0 + 5 Zero-Collision Workers)

- **Step 0 (~3 min, sequential gate)**: Land `src/shared/coachTypes.ts` + additive coach fields in `src/shared/types.ts`. Then launch all 5 workers in **100% parallel**!

| Worker | Exclusive Owned Files | Deliverables & Verification |
|---|---|---|
| **W1: `live-telemetry`** | `src/main/liveClientWatcher.ts`, `src/main/postGameFetcher.ts`, `src/shared/turningPointDetector.ts`, `src/shared/__tests__/turningPointDetector.test.ts` | 2999 poller (`1.5s`, scoped TLS agent) + normalization + combat-gold calc + pure turning-point state machine (`K2`/`K3`/`K4` + cooldown/hush/dedupe/ARAM/Arena rules) + LCU post-game fetcher (`eog-stats-block`/`games`/`timelines` w/ `1s/3s/6s` retry & fallback). |
| **W2: `coach-llm-engine`** | `src/main/agyStreamPool.ts`, `src/main/coachPrompts.ts`, `src/main/coachOrchestrator.ts`, `src/main/coachMemoryStore.ts`, `src/main/__tests__/coachOrchestrator.test.ts` | Pool v2 (4 lanes, stateful `match-coach`, serialized depth-1 priority queue, `supersededByUserRequest`, no busy-worker kills) + K1–K7 prompts (`[NOW]` truth, `LIVE_DATA_BOUNDARY`, zh speech names, `speak:boolean`, K7 advice-adherence) + K8 rolling 5-habit persistence + Live Simulator controller. |
| **W3: `tts-ocr-native`** | `src/main/ttsService.ts`, `src/main/augmentOcr.ts`, `src/main/augmentCatalog.ts`, `src/main/__tests__/ttsAndOcr.test.ts` | Google TTS MP3 fetcher (punctuation chunk `<=160`, SHA-1 LRU cache, graceful empty fallback) + persistent warm PS WinRT 3-column OCR (`en-US` → `zh-Hans-CN`, takes injected `getGameRect` fn) + CDragon `arena/en_us.json` + `zh_cn.json` cache & fuzzy matcher. |
| **W4: `electron-shell`** | `src/main/lcuWatcher.ts`, `src/main/windowDocking.ts`, `src/main/pillWindow.ts`, `src/main/index.ts`, `src/main/preload.ts`, `src/main/settingsStore.ts` | LCU full lifecycle (`FINALIZATION`/`GameStart`/`InProgress`/`PreEndOfGame`/`EndOfGame` + `getCredentials()` + finalized teams), `getLeagueGamePhysicalRect()` (`League of Legends.exe`), click-through `#/pill` BrowserWindow positioned relative to game window, dynamic `F6`/`F7`/`F8` hotkeys (registered ONLY in-game/live-sim), `backgroundThrottling: false`, phase window auto-hide/re-show, IPC wiring, coach settings normalization. |
| **W5a: `coach-views`** *(or combined W5)* | `src/renderer/coach.css`, `src/renderer/audioPlayer.ts`, `src/renderer/components/GamePlanView.tsx`, `src/renderer/components/LiveCoachView.tsx`, `src/renderer/components/DebriefView.tsx`, `src/renderer/components/SubtitlePill.tsx`, `src/renderer/components/LiveSimControls.tsx` | All new UI views & audio player (HTML5 `<audio>` + 120ms WebAudio earcon + `speechSynthesis` fallback), `#/pill` click-through subtitle overlay, hairline timeline debrief with 3 brass dots + death ticks, mock live game action panel. |
| **W5b: `renderer-wiring`** *(optional 6th worker for speed!)* | `src/renderer/main.tsx`, `src/renderer/App.tsx`, `src/renderer/components/SettingsModal.tsx` | `#/pill` hash router in `main.tsx`, phase-morphing sidecar (`选人`/`计划`/`对局`/`复盘`) in `App.tsx`, `教练` section in `SettingsModal.tsx`. |
