# LoL Draft Advisor & LLM Coach

> 面向《英雄联盟》（美服 NA / 韩服 / 欧服 / 全球服）的 **全模式实时选人顾问 + 刀锋级全周期 AI 教练**。  
> **零 API Key** 直接复用你已有的 **ChatGPT / Claude / Gemini 订阅**，支持 **双屏副屏局内教练**、**100% 只读 Riot Vanguard 合规**，并且 **对 Coding Agent 极度友好**——把仓库链接丢给 Codex / Claude Code / Antigravity 就能全程自动安装、更新和改配置。

[![Latest Release](https://img.shields.io/github/v/release/susuzheng/lol-draft-advisor?style=flat-square)](https://github.com/susuzheng/lol-draft-advisor/releases/latest)

---

## 零点击上手：把链接丢给 Codex / Claude Code / Antigravity

直接对你的 AI 助手说：

> 帮我安装并配置 https://github.com/susuzheng/lol-draft-advisor （用我现有的订阅，并按我习惯调好设置）

助手会自动读取仓库里的 [AGENTS.md](AGENTS.md) 并调用 [scripts/agent-setup.ps1](scripts/agent-setup.ps1)：
- **一键从 GitHub Releases 下载安装 / 覆盖更新**（保留全部个人设置与跨局习惯记忆）。
- **自动绑定当前订阅 CLI**（`codex-cli` / `claude-cli` / `agy-cli`），无需 API Key。
- **直接热更新 `%APPDATA%\lol-bot-advisor\settings.json`（~200ms 实时生效，无需重启软件）**——例如 *“只开峡谷征召弹窗”*、*“局内放副屏”*、*“屏蔽德莱文和卡莉丝塔”*、*“热键换 F9-F11”*、*“语速慢一点”*。

手动安装也可以直接去 [GitHub Releases](https://github.com/susuzheng/lol-draft-advisor/releases/latest) 下载：
- **安装版（推荐）**：`LoL Draft Advisor Setup x.y.z.exe`
- **绿色便携版**：`LoL-Draft-Advisor-x.y.z-win-x64-portable.zip`
- **朋友使用指南**：[docs/朋友使用指南.md](docs/朋友使用指南.md)

---

## 核心特性（v1.2）

### 0. 三车道 Agent 工作流（零基础也能教 AI / 改代码）
- **改设置（Lane 1）**：对 Codex / Claude Code / Antigravity 说一句话，`scripts/agent-setup.ps1` 直接热更新 `settings.json`（~200ms 生效）。
- **教东西（Lane 2，无需改代码）**：直接告诉 AI 你的个人游戏理解、英雄偏好或出装忌讳，自动写入 `%APPDATA%\lol-bot-advisor\user_playbook.md`（~200ms 热重载，注入选人精排与局内/复盘 Prompt，跨版本更新不丢失）。
- **改代码（Lane 3，双层自动 Code Review 把关）**：想改界面、规则权重或加新功能？`scripts/agent-dev.ps1` 自动装好 Git/Node、拉代码，每次部署前强制通过 **静态安全防改乱闸门 + TypeScript + 全量测试 + 独立 AI 自动审查**，自动存本机存档点，支持 `-RollbackLast`（只撤回上一次）与 `-Rollback`（一键恢复官方原版），还能导出桌面 `.patch` 提 PR。

### 1. 全模式自适应选人顾问
- **峡谷征召（`sr-draft`）**：全五路（上/野/中/下/辅）自适应 BP 引擎，综合 OP.GG 胜率、Tier、对位康特、跨位置协同与召唤师技能。
- **极地大乱斗（`aram`） / 海克斯大乱斗（`aram-mayhem`）**：基于当前英雄与备选席评估阵容缺口，直接给出**保留 / 换人建议**。
- **斗魂竞技场（`arena`）**：2v2 搭档实时协同、混伤配对、前四/吃鸡率评估。
- **倒计时自适应路由 + 状态缓存**：读秒充裕用旗舰模型深度精排，紧张时切换极速模型，最后几秒自动落回 0ms 本地量化推荐；队友换人再换回秒级命中缓存。

### 2. 刀锋级全周期 AI 教练（无 OP.GG 冗余）
- **K1 开局计划**：锁阵 / 加载期生成胜负手、对线/节奏、当心点与出装偏离，并轻声播报。
- **K2–K4 局内克制陪跑**：平时安静，只在阵亡复盘（折叠敌方关键成装威胁）与经济/大龙/龙魂点转折时简短开口。
- **K5 `F6` 问教练 / K6 `F7` 识海克斯强化 / `F8` 一键静音**：支持 `F6–F8` / `F9–F11` / `Alt+F6–F8` 三档防冲突切换，仅在对局中生效。
- **K7 赛后因果复盘 & 追问（最多 3 轮）**：结算自动给出时间线、3 个决定性时刻、一键复制复盘与“下局只改一件事”。
- **K8 跨局习惯记忆**：下局开局前轻量提醒上局定下的小习惯，支持随时划掉/管理（模拟演练不污染真实记忆）。

### 3. 双屏副屏局内教练（`secondary-auto`）
- 检测到副屏时，进游戏（`GameStart` / `InProgress` / `Reconnect`）自动无焦点移到副屏靠主屏一侧，展示**完整 `本局计划` 卡片 + 放大高亮最新提示（含一键重听）**，记住手动拖拽位置并在赛后原位切到复盘。
- 单屏或切换为 `tray` 时自动藏入系统托盘。

### 4. 零 API Key 多订阅引擎
- **Google Gemini 订阅**（Antigravity CLI · `agy-cli`）
- **ChatGPT 订阅**（Codex CLI · `codex-cli`）
- **Claude 订阅**（Claude Code · `claude-cli`）
- 也保留 `http-api`（Gemini / OpenAI 兼容接口）作为可选回退。
- **应用内更新检查**：启动时静默检测 GitHub Releases 新版本（也可在 **设置 → 版本数据 → 检查更新** 手动触发）。

---

## Riot Vanguard 合规说明（严格只读）

- 仅读取本机 `127.0.0.1` 的 LCU 只读事件 / GET 接口与 `127.0.0.1:2999/liveclientdata/allgamedata`。
- **绝不**调用任何选人、锁定、Ban 人或修改客户端状态的写接口；**绝不**读取游戏进程内存、注入 DLL 或模拟键鼠操作。
- 忽略自签名 TLS 仅限本地 loopback 连接，不修改全局 Node TLS 策略。

---

## 本地开发

需要 Node.js 20+（Windows 10/11）。

```powershell
npm install
npm run update-data   # 拉取最新美服补丁快照 -> data/patch_latest.json
npm test              # 运行 Vitest 单元测试
npm run dev           # Vite 热更新 + Electron 开发模式
npm run dist          # 构建 NSIS 安装包 -> release/
```

仓库内置 [.github/workflows/update-patch-data.yml](.github/workflows/update-patch-data.yml)，可每日自动刷新 `data/patch_latest.json`。
