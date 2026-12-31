# LoL Draft Advisor — Agent Setup & Live Config Guide (`AGENTS.md`)

This repository is designed to be **installed, configured, updated, and verified directly by coding agents** (OpenAI **Codex**, Anthropic **Claude Code**, Google **Antigravity**) without making the user click through Settings dialogs.

> **核心原则**：用户把本仓库链接丢给你（Codex / Claude Code / Antigravity）后，请直接用下面的一行脚本完成安装、绑定**当前已有的订阅 CLI**（无需 API Key！）、热更新配置与状态校验。

---

## 1. Quick 1-Command Install & Update (Windows, No Clone Needed)

### Fresh install + bind your own subscription + launch
```powershell
$s = "$env:TEMP\lol-advisor-setup.ps1"; irm "https://raw.githubusercontent.com/susuzheng/lol-draft-advisor/main/scripts/agent-setup.ps1" -OutFile $s; powershell -NoProfile -ExecutionPolicy Bypass -File $s -Install -Provider codex-cli -Launch -PrintStatus
```

Swap `-Provider` to match the agent / subscription the user has:
- **ChatGPT Plus / Pro (Codex)** → `-Provider codex-cli`
- **Claude Pro / Max (Claude Code)** → `-Provider claude-cli`
- **Google Gemini Pro / Ultra (Antigravity)** → `-Provider agy-cli`
- **Explicit API key only** → `-Provider http-api` (NEVER ask for an API key unless the user explicitly requests `http-api`!)

### Update to the latest GitHub Release (preserves all settings & habits)
```powershell
$s = "$env:TEMP\lol-advisor-setup.ps1"; irm "https://raw.githubusercontent.com/susuzheng/lol-draft-advisor/main/scripts/agent-setup.ps1" -OutFile $s; powershell -NoProfile -ExecutionPolicy Bypass -File $s -Update -Launch -PrintStatus
```

### Check status (JSON stdout)
```powershell
$s = "$env:TEMP\lol-advisor-setup.ps1"; irm "https://raw.githubusercontent.com/susuzheng/lol-draft-advisor/main/scripts/agent-setup.ps1" -OutFile $s; powershell -NoProfile -ExecutionPolicy Bypass -File $s -PrintStatus
```

---

## 2. Subscription CLI Auth Check (Run BEFORE Asking the User Anything)

- **Codex (`codex-cli`)**: run `codex login status` (if not logged in, ask user to run `codex login` in a terminal so browser OAuth completes).
- **Claude Code (`claude-cli`)**: run `claude auth status` (if not logged in, ask user to run `claude auth login`). Note on Windows Claude Code requires Git for Windows.
- **Antigravity (`agy-cli`)**: run `agy usage --json` (if not logged in, ask user to run `agy login`).

---

## 3. Live Configuration Without Restarting the App (`settings.json` Hot-Reload)

**LoL Draft Advisor watches `%APPDATA%\lol-bot-advisor\settings.json` and hot-reloads changes in ~200ms** (UTF-8 BOM is stripped automatically, though always prefer UTF-8 without BOM).  
Changes immediately apply to:
- AI provider, routing mode, model, effort (and invalidates stale LLM draft cache)
- In-game display (`secondary-auto` dual-monitor docking vs `tray`)
- Global hotkeys (`F6–F8` / `F9–F11` / `Alt+F6–F8`)
- Mode auto-popup toggles (`sr-draft`, `aram`/`aram-mayhem`, `arena`)
- Voice, subtitle pill position, proactive level, post-game debrief, excluded champions, always-on-top

### Natural-Language Intent → Script Command Examples

| User says | Run this command (`$s` = `scripts/agent-setup.ps1`) |
| --- | --- |
| “帮我关掉大乱斗弹窗，只留峡谷” | `-ShowAram false -ShowArena false -ShowSrDraft true` |
| “局内帮我放副屏” / “局内藏托盘” | `-InGameDisplay secondary-auto` / `-InGameDisplay tray` |
| “重置副屏位置” | `-ResetSecondaryPos` |
| “热键和录屏冲突了，换 F9-F11” | `-Hotkeys f9-f11` (or `alt-f6-f8`) |
| “我不想玩德莱文和卡莉丝塔” | `-ExcludeChampions "德莱文,Kalista"` (CN, EN, key, or numeric ID) |
| “清空排除列表” | `-ClearExcludedChampions true` |
| “语音慢一点小声点” | `-VoiceRate 1.0 -VoiceVolume 0.6` |
| “局内别主动bb，我按 F6 再说” | `-Proactive on-demand` |
| “切到韩服/欧服数据” | `-Region kr` (or `euw` / `na` / `global`) |
| “字幕放顶部居中” | `-SubtitlePosition top-center` |
| “清空跨局习惯记忆” | `-ClearHabits true` |
| “更新到最新版” | `-Update -Launch -PrintStatus` |
| 任意自定义字段合并 | `-SettingsJson '{"llmTimeoutSec":25,"includeApc":false}'` |

---

## 4. Complete `settings.json` Schema (`%APPDATA%\lol-bot-advisor\settings.json`)

| Key | Type | Allowed values / range | Default | Description |
| --- | --- | --- | --- | --- |
| `provider` | string | `agy-cli` \| `codex-cli` \| `claude-cli` \| `http-api` | `agy-cli` | Active AI backend |
| `agyRoutingMode` / `codexRoutingMode` / `claudeRoutingMode` | string | `adaptive` \| `fixed` | `adaptive` | Countdown-adaptive routing (recommended) vs fixed model |
| `agyModel` / `codexModel` / `claudeModel` | string | model name or `""` | `""` | Used when routing mode is `fixed` (empty uses CLI default) |
| `agyEffort` / `codexEffort` / `claudeEffort` | string | `low` \| `medium` \| `high` | `low` | Used when routing mode is `fixed` |
| `agyPath` / `codexPath` / `claudePath` | string | absolute file path or `""` | `""` | Optional CLI executable override |
| `httpApiFormat` | string | `gemini` \| `openai` | `gemini` | HTTP fallback wire format |
| `httpBaseUrl` / `httpApiKey` / `httpModel` | string | URL / key / model | `""` / `""` / `gemini-2.5-flash` | Only used when `provider === "http-api"` |
| `llmTimeoutSec` | number | `5`–`120` | `30` | Draft rerank timeout |
| `autoTriggerLlm` | boolean | `true` \| `false` | `true` | Auto-trigger AI rerank on turn |
| `autoShowSrDraft` | boolean | `true` \| `false` | `true` | Auto-show in Summoner's Rift Draft |
| `autoShowAram` | boolean | `true` \| `false` | `true` | Auto-show in ARAM / Mayhem |
| `autoShowArena` | boolean | `true` \| `false` | `true` | Auto-show in Arena (2v2) |
| `autoHideToTray` | boolean | `true` \| `false` | `true` | Hide to system tray on close |
| `includeApc` | boolean | `true` \| `false` | `true` | Include bot-lane mages (APC) |
| `excludedChampIds` | number[] | Champion numeric IDs | `[]` | Excluded from recommendations |
| `alwaysOnTop` | boolean | `true` \| `false` | `true` | Pin window on top |
| `patchRegion` | string | `na` \| `global` \| `kr` \| `euw` | `na` | Data server for patch sync |
| `onboardingCompleted` | boolean | `true` \| `false` | `false` | Skip first-run wizard |
| `coachVoiceEnabled` | boolean | `true` \| `false` | `true` | Enable coach TTS voice |
| `coachVoiceRate` | number | `0.9`–`1.35` | `1.15` | Voice playback speed |
| `coachVoiceVolume` | number | `0.1`–`1.0` | `0.85` | Voice volume |
| `coachSubtitleEnabled` | boolean | `true` \| `false` | `true` | Transparent click-through pill (Borderless mode) |
| `coachSubtitlePosition` | string | `right-upper` \| `top-center` | `right-upper` | Pill overlay position |
| `coachInGameDisplay` | string | `secondary-auto` \| `tray` | `secondary-auto` | Dual-monitor coach docking vs hide to tray |
| `coachSecondaryPos` | object \| null | `{ x: number, y: number } \| null` | `null` | Saved drag position on secondary screen |
| `coachProactiveLevel` | string | `on-demand` \| `minimal` \| `standard` | `minimal` | Coach speaking frequency |
| `coachPostGameEnabled` | boolean | `true` \| `false` | `true` | Post-game causal debrief & K8 habit memory |
| `coachHotkeyPreset` | string | `f6-f8` \| `f9-f11` \| `alt-f6-f8` | `f6-f8` | In-game global hotkey preset |

---

## 5. Verification Checklist for Agents

1. Run `agent-setup.ps1 -PrintStatus` and confirm:
   - `installed: true` and `running: true`
   - `hasUpdate: false` (after `-Install` / `-Update`)
   - `settings.provider` matches the user's logged-in subscription CLI
   - `recentLogLines` shows `app ready` (and `settings-reloaded-external` after a live edit) with no unhandled errors
2. Remind the user to switch League of Legends video mode to **Borderless（无边框窗口）** if they want the click-through subtitle pill visible over the game.

---

## 6. Strict Riot Vanguard Safety Rules

- **100% read-only**: LoL Draft Advisor only reads `127.0.0.1` LCU read-only endpoints and `127.0.0.1:2999/liveclientdata/allgamedata`.
- NEVER modify Riot Client / League files, NEVER send POST/PUT/DELETE requests to LCU, NEVER inject into or send synthetic inputs to `League of Legends.exe`.
