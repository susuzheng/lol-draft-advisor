# LLM Coach — Blade-Only Product & UX Spec (v0.1, opus-architect)

Status: **v0.2 — Round-2 revision after @neon-architect probes (board #41, `docs/coach-systems-spec.md`)**. No production code yet.

## R2 decisions (supersede anything below)
- **TTS** = Google Translate MP3 (171ms) per neon probe; MP3 cache by text hash; chunk ≤180 chars; fallback speechSynthesis → pill-only. Settings hint: "安装 Windows 中文语音包可离线". Champion/item names always spoken in **Chinese** (NA client returns English `displayName` → prompt must translate; champions via patch `zhName`).
- **Earcon**: soft 120ms brass tone before *proactive* speech only (K2/K4/K3); none for K5/K6 (user asked) or K1.
- **Single stateful `helium-medium` match thread** accepted. Each turn carries an authoritative compact `NOW` block (my champ/lvl/gold/items, lane opp, team combat-gold diff, game time, alive/dead) + event delta; prompt: "only NOW is current truth".
- **Cut `match-urgent` lane from V1**: never kill a busy worker; F6/F7 queue behind in-flight turn (≤3s extra). Fewer moving parts.
- **K3 folded into K2** on default 精简 (enemy new legendaries appear in Death Review shop advice). Alive K3 only on 标准.
- **K6 promoted to P0.** Card index spoken as 左/中/右 ("选中间 · 名称 — 理由"). Re-press F7 after reroll = new call (dedupe by OCR hash). We **do not know** which augment the player took → ledger stores `offered[] + recommended`, prompt says actual pick unknown. Capture rect = LoL **game window** bounds, not primary display.
- **Hotkeys F6 Ask · F7 Augment · F8 Mute** — registered **only while gameflow ∈ {GameStart, InProgress}**, unregistered otherwise (F6/F7 matter in browsers). Registration failure → Settings shows `被占用`.
- **Pill** positioned relative to the LoL game window bounds (multi-monitor). `#/pill` route must branch in `main.tsx` *before* `App` mounts (no LCU subscriptions in pill).
- **K1 voice deadline**: speak only if ready before `gameTime ≤ 60s`; later → text-only (Plan view + transcript). If ARAM bench swap changes the 10-champ key after K1 started, discard stale plan and regenerate.
- **K7 adds advice-adherence**: ledger of what the coach said (time + line) is fed to neon-xhigh; a decisive moment may be "教练 14:10 提醒避战德莱文，15:02 你单挑阵亡". Only factual, timestamped.
- **Arena**: K2 off, K4 off; K6 + K5 + K7 only.

## R3 final addenda (converged with neon v0.2 contract)
- K1 timing: SR at `FINALIZATION`; ARAM/Mayhem/Arena at `GameStart` (enemy comp hidden in champ select) — accepted.
- Window: Plan view visible from FINALIZATION until `GameStart`; at `GameStart` hide if auto-shown **or** alwaysOnTop (never cover the game). Re-show docked at `PreEndOfGame/EndOfGame` only if `coachPostGameEnabled`.
- Remake / game < 5 min → no debrief, no habit write. Debrief moments = 1–3 (strictly ≤3; short stomps may have fewer).
- Simulator actions must feed synthetic `LiveGameSnapshot`s through the **real** detector → orchestrator → TTS → pill path (no bypass), so the sim is a true end-to-end test.
- Dodge (`ChampSelect → Lobby/None`) clears plan without speaking.

## 0. Three product laws (everything below derives from these)

1. **Exception-only coaching.** OP.GG.exe is the user's baseline (runes, builds, skill order, tier lists, timers, stats).
   We assume the user follows it. We only speak when *this specific game* demands a **deviation** from that baseline
   or a **decision** OP.GG cannot reason about. If the LLM has nothing game-specific to say, it returns `silent` — **silence is a valid, preferred output.**
2. **Speak when you can't play.** Attention is the scarcest resource. Long coaching only happens in dead time:
   end of champ select (FINALIZATION), loading screen, **your death timer**, augment screen, post-game.
   While alive, at most one ≤5s sentence, rarely.
3. **Voice first, pixels second, window last.** Voice works in exclusive fullscreen and never steals focus.
   Optional click-through subtitle pill mirrors speech. The main window hides during the game and returns for the debrief.

## 1. Ruthless Kill List (MUST NOT build)

| Killed | Why |
|---|---|
| Rune pages, rune/item-set import, skill order, static build paths | OP.GG does it; also writes to LCU (we stay 100% read-only) |
| Tier lists, champion stat panels, win-rate tables | OP.GG |
| Static Arena / Mayhem augment tier lists | OP.GG/others; we only do **contextual 3-choice reasoning** |
| Scoreboard, KDA, CS/min, damage graphs, gold graphs, OP-Score/GPI radar, match-history browser | OP.GG post-game already; numbers ≠ coaching |
| Lobby/teammate rank lookup, multi-search, "smurf/troll" tags | OP.GG; toxic |
| Jungle camp / dragon / baron respawn timers, summoner-spell trackers | OP.GG overlay / needs manual input |
| Minimap CV, jungler tracking, gank warnings | 2999 exposes no positions; CV = risk + noise |
| Video recording, highlights, replays, clip sharing | Bloat; user hates it |
| Multi-tab in-game HUD, clickable overlays, in-overlay settings, pets/mascots, achievements, coins | Clutter; violates minimalist law |
| Auto-accept / auto-pick / auto-ban / any input automation or LCU writes | Compliance |
| Typed in-game chat with the coach | Requires focus → breaks fullscreen / alt-tab. Cut |
| Free-form voice STT Q&A | V1 cut (Web Speech has no key in Electron; zh SAPI dictation unreliable) — replaced by **one "Ask-now" hotkey** |
| Generic tips ("ward more", "farm better", "group up") | Banned phrase list in prompt; every line must cite a champion/item/time/number from state |

## 2. Razor Keep List — only what an LLM coach can do

| # | Feature | Phase | Trigger | Output | Model (proposal) |
|---|---|---|---|---|---|
| K1 | **Game Plan** (win condition for *these 10 champs*, lane plan vs *this* opponent, 1 threat, ≤1 build *deviation* vs OP.GG standard, + last game's habit) | End of champ select → spoken at loading | Draft all-locked / FINALIZATION (ARAM: final lock) | 3 lines + 1 brass "habit" line | neon-medium (17s, starts ~25s before loading) |
| K2 | **Death Review** (why you died, given killer/assist items+levels+gold-est diff; what to buy NOW; what to do on respawn) | In-game, while dead | `ChampionKill` victim=me | ≤2 sentences, must finish before respawn−3s | helium-medium if respawn ≥14s else helium-low; skip if <8s |
| K3 | **Threat Adaptation** (enemy completes a build-changing item: QSS/Zhonya/GA/Thornmail/armor stack/anti-heal/…, or fed enemy power spike) | In-game | item-diff on enemy inventory (legendary completion) | ≤1 sentence, or `silent` if no deviation | helium-medium |
| K4 | **Swing Call** (macro posture for next ~90s) | In-game | Baron/Elder/Soul point/Inhib/Ace, or est. team-gold diff crosses ±3k/±6k or flips | ≤1 sentence | helium-low/medium |
| K5 | **Ask-now** hotkey ("教练，现在怎么办？") | In-game | Global hotkey | ≤2 sentences, freshest state | helium-medium (bypasses cooldown) |
| K6 | **Augment 3-choice** (Mayhem/Hextech ARAM/Arena: pick 1 of 3 given my champ, my augments so far, items, enemy comp, duo partner) | In-game augment screen | Hotkey → screen grab → OCR → dictionary match | "选 2 · 名称 — reason" spoken + pill | helium-medium; OCR fail → silent + pill "未识别" |
| K7 | **Post-Game Debrief** (3 moments that decided the game + better play each + **one habit for next game**) | Post-game | gameflow EndOfGame | Verdict line, 3 moment rows, 1 habit | **neon-xhigh** (~2 min, unhurried) |
| K8 | **Cross-game memory** (habit carried into next Game Plan; "上局：…" ) | Next K1 | persisted rolling last-5 habits | 1 line in K1 | — |

K8 is the quiet killer feature: OP.GG has no memory of *you as a learner*.

## 3. Voice cadence & anti-spam (deterministic, main process)

- **Priority**: K5 Ask-now > K6 Augment > K2 Death > K4 Swing > K3 Threat.
- **Proactive global cooldown**: 75s between alive-state callouts (K3/K4). Death window and hotkeys are exempt.
- **Combat hush**: suppress proactive alive callouts for 10s after any `ChampionKill` (fight likely ongoing) unless I'm dead.
- **TTL**: proactive message dropped if not spoken within 15s of its trigger (game state moved on). Death review dropped if respawn < 3s.
- **Length caps**: alive ≤ 25 汉字 (~5s); death ≤ 60 汉字 but clipped to respawn−3s at TTS rate; Game Plan ≤ 3×30 汉字.
- **One voice at a time**: new higher-priority utterance interrupts lower (fade 150ms); equal priority queues (max depth 1, newest wins).
- **Dedupe**: topic key per game (`threat:{enemy}:{itemId}`, `swing:{type}:{bucket}`).
- **Early-game silence**: no K3/K4 before 3:00 (laning ownership is the player's; OP.GG matchup tips exist).
- **ARAM rate**: Death Review at most every 120s (ARAM deaths are frequent). **Arena**: death review off; augment only.
- **Silent output**: the LLM schema has `speak: boolean`; false → nothing heard, line still logged to transcript.

## 4. Visual spec

### 4.1 Subtitle pill (optional overlay, default ON, borderless only)
- Separate tiny `BrowserWindow`: transparent, frameless, `focusable:false`, `setIgnoreMouseEvents(true)`, alwaysOnTop `screen-saver`, skipTaskbar. Never takes input. In exclusive fullscreen it is simply invisible — voice still works.
- **Position presets** (setting): `右侧中上` (right edge, y≈34%, under kill feed — default) / `顶部居中` (under scoreboard, y≈9%).
- **One pill max.** Appears with speech, lingers 6s after speech, 400ms fade. Nothing visible otherwise — no idle HUD.
- Anatomy: `[• tone dot] 主句 (13px tx-1, ≤25 字)` + optional second line (11px tx-3). Background `rgba(8,9,12,.72)` + `backdrop-filter: blur(8px)`, 1px `--line-2`, radius `--r-3`, 2px brass left rule for K5/K6 (answers to *your* request), no brass for proactive. Tone dot: pos/warn/neg tokens.
- Max width 440px, right-aligned for right preset.

### 4.2 Main window — one window, morphs by phase (same 410px sidecar, same tokens)
`tb-lcu` dot + `实战/模拟` seg unchanged; the `mchip` slot shows the phase when not in draft: `选人` → `计划` → `对局` → `复盘`.

| Phase (gameflow) | Window behavior | Body |
|---|---|---|
| ChampSelect | existing (docked, showInactive) | existing draft UI |
| FINALIZATION / all locked | stays | **Plan view replaces the pick list** below DraftBanner: 3 plan lines (`胜负手` / `对线` / `当心`) + brass `本局只改：<habit>` + optional `出装偏离：…`. While generating: existing `qhead-run` spinner pattern |
| GameStart / InProgress | **hide to tray** (if it was auto-shown) — never cover the game. Plan is spoken at loading | If user opens it manually: **Live view** = on-air dot, mute toggle, `问教练` button, transcript of last 6 coach lines (time chip + line, faded older). Nothing else |
| PreEndOfGame / EndOfGame | **re-show docked, showInactive** beside the client | **Debrief view** (below) |
| Lobby / None | after 5 min idle → back to standby | standby |

### 4.3 Debrief view ("let the layout tell the story")
1. Result word `胜利`/`失败` (font-num, 22px, pos/neg) + duration + champ portrait. No KDA.
2. **One hairline timeline** = game duration; 3 brass dots at the decisive moments; my deaths as tiny tx-4 ticks. Hover/click dot → row highlights.
3. Three moment rows: `14:32` time chip · what happened (tx-1) · `→ better play` (tx-2).
4. Brass footer: `下局只改一件事：…` (this persists to K8).
5. While neon-xhigh runs (~2 min): verdict area shows `教练复盘中` + elapsed (existing qhead-run style) and the hairline timeline already renders from our local event log (instant, no LLM). `朗读` link reads it aloud.

### 4.4 Hotkeys (global, configurable; Electron globalShortcut, listen-only)
- `Ctrl+Shift+Q` Ask-now · `Ctrl+Shift+A` Augment read · `Ctrl+Shift+M` mute/unmute coach (pill shows `教练已静音` 1.5s).
- Defaults must not collide with LoL defaults (neon to verify).

### 4.5 Settings — one new section `教练` (SettingsModal `sheet-section`)
语音 on/off · 声音 (voice select) · 语速 · 字幕 on/off + 位置 · 主动程度 `仅按需 / 精简(默认) / 标准` · 赛后复盘 on/off · 热键 (read-only display in V1).
`仅按需` = only K1/K5/K6/K7. `精简` = + K2 + K4. `标准` = + K3.

## 5. V1 scope (2-hour build) — proposed priority
- **P0**: Live game watcher (2999 poll) + event log · turning-point detector (K2,K4) · coach queue + TTS · Game Plan K1 · Debrief K7 + K8 · phase-morphing main window · mock-game simulator · settings section.
- **P1**: subtitle pill · Ask-now K5 · Threat adaptation K3.
- **P1/P2**: Augment K6 — depends on Probe B (OCR). User explicitly wants Mayhem augments, so I'd rather ship K6 than K3 if we must choose.

## 6. Open questions for @neon-architect
1. TTS: which zh voice path is real here (Edge neural WS vs SAPI vs renderer speechSynthesis)? Latency to first audio?
2. Is 2999 reachable during **loading screen**? (Decides whether K1 is spoken at loading from LCU-only data.)
3. Death review latency: can helium-medium warm reliably beat the ~10–20s early respawn? Should we pre-build the death context continuously so the prompt is a cheap suffix on a cached prefix?
4. Augments: are Mayhem/Arena augments ever exposed in 2999 `activePlayer`? If not, OCR accuracy + CDragon augment dictionary for KIWI/CHERRY?
5. Team-gold estimate from item prices (DDragon) good enough for swing detection?
6. Debrief inputs: LCU `game-timelines` availability right after EndOfGame (or only our own 2999 log)?
7. Hotkeys colliding with LoL defaults; globalShortcut works while LoL has focus under Vanguard?
