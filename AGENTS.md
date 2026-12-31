# LoL Draft Advisor — Agent Setup, Coaching & Code Edit Guide (`AGENTS.md`)

This repository is designed to be **installed, configured, taught, modified, rebuilt, and verified directly by coding agents** (OpenAI **Codex**, Anthropic **Claude Code**, Google **Antigravity**) — including for users who have **zero programming background**.

---

## 0. 3-Lane Decision Tree (ALWAYS Pick the Lightest Lane First!)

When the user makes a request in plain Chinese/English, choose the **lightest** lane below:

| Lane | User intent | Use this | Needs Git / Node / Rebuild? |
| --- | --- | --- | --- |
| **Lane 1: 改设置 / 安装 / 更新** | “帮我装上”“更新新版”“局内放副屏”“关掉大乱斗”“屏蔽德莱文”“换热键”“语速慢一点” | `scripts/agent-setup.ps1` → hot-reloads `%APPDATA%\lol-bot-advisor\settings.json` (~200ms) | **No** |
| **Lane 2: 教东西（专属理解/偏好）** | “记住我讨厌机器人”“先手优先稳健下路”“逆风别教我抢大龙”“我喜欢偏激进打法” | `scripts/agent-setup.ps1 -TeachNote "..."` → hot-reloads `%APPDATA%\lol-bot-advisor\user_playbook.md` (~200ms, injected into Draft & Coach prompts, survives all updates!) | **No** |
| **Lane 3: 改代码 / 加功能 / 调界面** | “改一下界面配色”“调整选人逻辑权重”“加一个新快捷键”“改一下语音文案” | `scripts/agent-dev.ps1` (`-InitWorkspace` → edit → `-BuildAndDeploy`, or `-Rollback`, or `-ExportPatch`) | **Yes** (auto-installed via `winget`) |

> **关键原则**：能用 Lane 1（改设置）或 Lane 2（教东西）解决的，**绝不要去改源码重新打包**；只有用户明确要求改功能、改界面或改规则逻辑时，才进入 Lane 3。

---

## 1. Non-Programmer Friendly Chinese Communication Rules

Many users of this repo have **never studied computer science** and only have Codex open. Follow these rules:
1. **Speak plain, reassuring Chinese**: avoid jargon like `AST`, `IPC`, `sandbox`, `stdout`, `diff`, `rebase`. Say “你的专属教练笔记”、“自动测试”、“重新打包并更新到你电脑上的软件”.
2. **Do the work for them**: NEVER ask a non-programmer to edit JSON, run git commands, or paste code manually. Run the scripts yourself and report the result simply.
3. **Always explain rollback safety**: when modifying code (Lane 3), mention in one short line that if they don't like the change, they can just say “帮我撤回恢复官方原版”.
4. **Before asking any question about login**, run the CLI check yourself first (`codex login status` / `claude auth status` / `agy usage --json`).

---

## 2. Lane 1 & Lane 2 — Quick 1-Command Setup, Settings & Playbook (`agent-setup.ps1`)

### Fresh install + bind your own subscription + launch
```powershell
$s = "$env:TEMP\lol-advisor-setup.ps1"; irm "https://raw.githubusercontent.com/susuzheng/lol-draft-advisor/main/scripts/agent-setup.ps1" -OutFile $s; powershell -NoProfile -ExecutionPolicy Bypass -File $s -Install -Provider codex-cli -Launch -PrintStatus
```

Swap `-Provider` to match the user's subscription:
- **ChatGPT Plus / Pro (Codex)** → `-Provider codex-cli`
- **Claude Pro / Max (Claude Code)** → `-Provider claude-cli`
- **Google Gemini Pro / Ultra (Antigravity)** → `-Provider agy-cli`
- **Explicit API key only** → `-Provider http-api` (NEVER ask for an API key unless requested!)

### Update to latest GitHub Release (preserves settings, habits, and `user_playbook.md`)
```powershell
$s = "$env:TEMP\lol-advisor-setup.ps1"; irm "https://raw.githubusercontent.com/susuzheng/lol-draft-advisor/main/scripts/agent-setup.ps1" -OutFile $s; powershell -NoProfile -ExecutionPolicy Bypass -File $s -Update -Launch -PrintStatus
```

### Teach personal rules without touching code (`user_playbook.md`)
```powershell
# Append one deduplicated rule (hot-reloaded in ~200ms)
powershell -NoProfile -ExecutionPolicy Bypass -File $s -TeachNote "遇到机器人或锤石时，优先推荐带位移或保命技能的下路" -PrintStatus

# Replace entire playbook
powershell -NoProfile -ExecutionPolicy Bypass -File $s -PlaybookText "- 规则1`n- 规则2" -PrintStatus

# Clear playbook
powershell -NoProfile -ExecutionPolicy Bypass -File $s -ClearPlaybook true -PrintStatus
```

> `user_playbook.md` is stored at `%APPDATA%\lol-bot-advisor\user_playbook.md` (UTF-8 no BOM, capped at 1500 chars after stripping empty comments) and survives app updates. It is injected into:
> - Draft rerank prompts (`sr-draft`, `aram` / `aram-mayhem`, `arena`)
> - Coach K1 gameplan, K2–K6 match-coach header, and K7 post-game debrief prompts.

### Natural-Language Settings Examples (`agent-setup.ps1`)

| User says | Run this flag |
| --- | --- |
| “帮我关掉大乱斗弹窗，只留峡谷” | `-ShowAram false -ShowArena false -ShowSrDraft true` |
| “局内帮我放副屏” / “局内藏托盘” | `-InGameDisplay secondary-auto` / `-InGameDisplay tray` |
| “重置副屏位置” | `-ResetSecondaryPos` |
| “热键和录屏冲突了，换 F9-F11” | `-Hotkeys f9-f11` (or `alt-f6-f8`) |
| “我不想玩德莱文和卡莉丝塔” | `-ExcludeChampions "德莱文,Kalista"` |
| “清空排除列表” | `-ClearExcludedChampions true` |
| “语音慢一点小声点” | `-VoiceRate 1.0 -VoiceVolume 0.6` |
| “局内别主动bb，我按 F6 再说” | `-Proactive on-demand` |
| “切到韩服/欧服数据” | `-Region kr` (or `euw` / `na` / `global`) |
| “字幕放顶部居中” | `-SubtitlePosition top-center` |
| “清空跨局习惯记忆” | `-ClearHabits true` |
| “记住我的一条游戏理解……” | `-TeachNote "..."` |
| 任意自定义字段合并 | `-SettingsJson '{"llmTimeoutSec":25,"includeApc":false}'` |

---

## 3. Lane 3 — Modify Code, Mandatory Auto-Review & Deploy (`scripts/agent-dev.ps1`)

Use this ONLY when the user wants actual code/UI/logic changes. Everything is protected by a **2-tier automated code review gate** so broken, bloated, or misplaced changes cannot overwrite the user's working app.

### Mandatory 2-Tier Auto Code Review Policy (不可跳过)
1. **Keep edits small & single-purpose**: aim for `<= 5` code files and `<= 300` added lines per change.
2. **NEVER hardcode personal preferences into `src/`**: things like “I hate Blitzcrank” or “don't contest Baron when behind” MUST go into Lane 2 (`user_playbook.md`), NOT source code. The AI reviewer will automatically `BLOCK` hardcoded personal preferences (`shouldUsePlaybookInstead: true`).
3. **`-BuildAndDeploy` runs 5 mandatory stages automatically**:
   1. `npm run review:check -- --base HEAD --full` (deterministic Vanguard / preload sandbox / secrets / deps / governance / blast-radius gate)
   2. `npx tsc --noEmit` (TypeScript check)
   3. `npm test` (Vitest unit tests)
   4. `npm run review:ai -- --base HEAD` (independent read-only AI code reviewer)
   5. `npm run pack:dir` → stop app → deploy preserving `app.ico` (never touching `%APPDATA%\lol-bot-advisor\*`) → save local checkpoint commit on branch `my-custom` → relaunch `--background`.
4. **If review returns `BLOCK` or `CHANGES_REQUESTED`**: fix the exact items in `fixHintZh` (at most **2** auto-fix rounds). If still blocked after 2 rounds, STOP and explain the issue plainly in Chinese.
5. **STRICTLY FORBIDDEN** to pass `-SkipAiReview`, or to edit `scripts/code-review-gate.mjs`, `scripts/auto-review.mjs`, or `.github/workflows/*` to bypass a failed review.

```powershell
# 1. One-time workspace init (auto-installs Git & Node LTS via winget if missing, clones repo, npm install, sets local git identity)
$d = "$env:TEMP\lol-advisor-dev.ps1"; irm "https://raw.githubusercontent.com/susuzheng/lol-draft-advisor/main/scripts/agent-dev.ps1" -OutFile $d; powershell -NoProfile -ExecutionPolicy Bypass -File $d -InitWorkspace -PrintDevStatus

# 2. Check workspace / git / node / installed version / last review result (JSON stdout)
powershell -NoProfile -ExecutionPolicy Bypass -File $d -PrintDevStatus

# 3. Run all review gates only (without rebuilding or deploying)
powershell -NoProfile -ExecutionPolicy Bypass -File $d -ReviewOnly

# 4. Make edits inside $env:USERPROFILE\LoLDraftAdvisor-src, then run 5-stage gate + build + deploy + checkpoint
powershell -NoProfile -ExecutionPolicy Bypass -File $d -BuildAndDeploy

# 5. Sync upstream updates safely (never overwrites uncommitted local changes)
powershell -NoProfile -ExecutionPolicy Bypass -File $d -SyncUpstream

# 6. Export ALL local custom changes (vs origin/main) as a patch file on Desktop
powershell -NoProfile -ExecutionPolicy Bypass -File $d -ExportPatch

# 7. Undo JUST the last edit / last local checkpoint commit
powershell -NoProfile -ExecutionPolicy Bypass -File $d -RollbackLast

# 8. Roll back EVERYTHING to official origin/main and redeploy
powershell -NoProfile -ExecutionPolicy Bypass -File $d -Rollback
```

---

## 4. Codebase Map (12 Core Files)

| File | Responsibility |
| --- | --- |
| `src/main/index.ts` | Electron main entry, IPC handlers, tray, hot-reload watchers (`settings.json` + `user_playbook.md`), window docking |
| `src/main/preload.ts` | **Sandboxed** preload bridge (`window.advisorApi`) — MUST keep zero runtime relative imports! |
| `src/main/settingsStore.ts` | Normalized `settings.json` load/save/watch (BOM-safe, 200ms debounce) |
| `src/main/userPlaybook.ts` | Personal coaching notes `user_playbook.md` load/sanitize/format/watch (1500 char cap) |
| `src/main/llmProviders.ts` | Draft rerank prompts (SR / ARAM / Arena), provider execution (`agy-cli` / `codex-cli` / `claude-cli` / `http-api`), connection tests |
| `src/main/coachPrompts.ts` | K1 gameplan, K2–K6 live turn prompts, K7 post-game debrief & Q&A prompts |
| `src/main/coachOrchestrator.ts` | Full-lifecycle coach state machine (Loading → In-Game → Post-Game → Habit Memory) |
| `src/main/windowDocking.ts` | Dual-monitor secondary-screen coach placement & beside-LoL draft docking |
| `src/main/appUpdater.ts` | GitHub Releases semver update checker |
| `src/shared/types.ts` | Shared settings, draft, quant, and LLM types + defaults |
| `src/shared/coachTypes.ts` | Shared coach types, IPC channel names, hotkey presets |
| `src/renderer/App.tsx` | Main UI shell (Standby, Draft, Live Coach, Debrief, Settings, Onboarding) |
| `scripts/code-review-gate.mjs` | Tier 1 deterministic safety, sandbox, secrets, deps, governance & anti-bloat gate |
| `scripts/auto-review.mjs` | Tier 2 independent read-only AI code reviewer (flags hardcoded preferences & bugs) |

---

## 5. Complete `settings.json` Schema (`%APPDATA%\lol-bot-advisor\settings.json`)

| Key | Type | Allowed values / range | Default | Description |
| --- | --- | --- | --- | --- |
| `provider` | string | `agy-cli` \| `codex-cli` \| `claude-cli` \| `http-api` | `agy-cli` | Active AI backend |
| `agyRoutingMode` / `codexRoutingMode` / `claudeRoutingMode` | string | `adaptive` \| `fixed` | `adaptive` | Countdown-adaptive routing vs fixed model |
| `agyModel` / `codexModel` / `claudeModel` | string | model name or `""` | `""` | Used when routing mode is `fixed` |
| `agyEffort` / `codexEffort` / `claudeEffort` | string | `low` \| `medium` \| `high` | `low` | Used when routing mode is `fixed` |
| `agyPath` / `codexPath` / `claudePath` | string | absolute path or `""` | `""` | Optional CLI executable override |
| `httpApiFormat` | string | `gemini` \| `openai` | `gemini` | HTTP fallback format |
| `httpBaseUrl` / `httpApiKey` / `httpModel` | string | URL / key / model | `""` / `""` / `gemini-2.5-flash` | Only for `http-api` |
| `llmTimeoutSec` | number | `5`–`120` | `30` | Draft rerank timeout |
| `autoTriggerLlm` | boolean | `true` \| `false` | `true` | Auto-trigger AI rerank on turn |
| `autoShowSrDraft` / `autoShowAram` / `autoShowArena` | boolean | `true` \| `false` | `true` | Mode auto-popup toggles |
| `autoHideToTray` / `alwaysOnTop` / `includeApc` | boolean | `true` \| `false` | `true` | Window & bot-lane APC toggles |
| `excludedChampIds` | number[] | Champion numeric IDs | `[]` | Excluded from recommendations |
| `patchRegion` | string | `na` \| `global` \| `kr` \| `euw` | `na` | Patch data server |
| `onboardingCompleted` | boolean | `true` \| `false` | `false` | Skip first-run wizard |
| `coachVoiceEnabled` / `coachSubtitleEnabled` / `coachPostGameEnabled` | boolean | `true` \| `false` | `true` | Voice / pill / debrief toggles |
| `coachVoiceRate` / `coachVoiceVolume` | number | `0.9`–`1.35` / `0.1`–`1.0` | `1.15` / `0.85` | Voice speed & volume |
| `coachSubtitlePosition` | string | `right-upper` \| `top-center` | `right-upper` | Pill overlay position |
| `coachInGameDisplay` | string | `secondary-auto` \| `tray` | `secondary-auto` | Dual-monitor coach vs hide to tray |
| `coachSecondaryPos` | object \| null | `{ x, y } \| null` | `null` | Saved drag position on secondary screen |
| `coachProactiveLevel` | string | `on-demand` \| `minimal` \| `standard` | `minimal` | Coach speaking frequency |
| `coachHotkeyPreset` | string | `f6-f8` \| `f9-f11` \| `alt-f6-f8` | `f6-f8` | In-game global hotkey preset |

---

## 6. Hard Guardrails (NEVER Violate)

1. **Riot Vanguard 100% read-only**: ONLY read `127.0.0.1` LCU read-only endpoints and `127.0.0.1:2999/liveclientdata/allgamedata`. NEVER add LCU POST/PUT/DELETE calls, memory reading, DLL injection, or synthetic keyboard/mouse inputs.
2. **Keep `src/main/preload.ts` sandbox-safe**: Electron runs with `sandbox: true`. NEVER import runtime constants from `../shared/*` inside `preload.ts` (use pure string literals + `import type` only).
3. **Keep `package.json` `"name": "lol-bot-advisor"`**: changing it breaks `%APPDATA%\lol-bot-advisor\settings.json` and `user_playbook.md` paths.
4. **Always gate deployments with `npm test` + `npx tsc --noEmit`**: `tests/preloadSandbox.test.ts` and the rest of the suite catch fatal packaging bugs before touching the user's app.
5. **Never push directly or commit secrets / `%APPDATA%` files**. Use `-ExportPatch` if the user wants to share edits back with the author.
6. **Verify live**: after setup/update, run `agent-setup.ps1 -PrintStatus` and confirm `installed: true`, `running: true`, and `recentLogLines` has no unhandled errors. Remind the user to use **Borderless（无边框窗口）** if they want the subtitle pill visible over the game.
