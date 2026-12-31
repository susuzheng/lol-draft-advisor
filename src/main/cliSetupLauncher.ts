import { spawn } from 'child_process';
import { shell } from 'electron';

export type CliSetupProvider = 'agy-cli' | 'codex-cli' | 'claude-cli';
export type CliSetupAction = 'install' | 'login';

const TLS_12_PREFIX =
  '[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12;';

const RELOAD_PATH_SNIPPET =
  "$env:PATH = ([Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User'));";

const DONE_MESSAGE_SNIPPET =
  'if ($null -eq $LASTEXITCODE -or $LASTEXITCODE -eq 0) { Write-Host ""; Write-Host "完成！切回 LoL Draft Advisor 窗口即可自动检测" -ForegroundColor Green } else { Write-Host ""; Write-Host "登录未完成（退出码 $LASTEXITCODE），请检查上方输出后重试。" -ForegroundColor Yellow }';

const RESOLVE_AGY_SNIPPET =
  "$bin = @((Join-Path $env:LOCALAPPDATA 'agy\\bin\\agy.exe'),(Join-Path $env:LOCALAPPDATA 'agy\\bin\\agy.cmd'),(Join-Path $env:USERPROFILE '.local\\bin\\agy.exe'),(Join-Path $env:USERPROFILE '.local\\bin\\agy.cmd')) | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) } | Select-Object -First 1; if (-not $bin) { $cmd = Get-Command agy -ErrorAction SilentlyContinue | Select-Object -First 1; if ($cmd) { $bin = $cmd.Source } };";

const RESOLVE_CODEX_SNIPPET =
  "$bin = @((Join-Path $env:LOCALAPPDATA 'Programs\\OpenAI\\Codex\\bin\\codex.exe'),(Join-Path $env:USERPROFILE '.local\\bin\\codex.exe'),(Join-Path $env:APPDATA 'npm\\codex.cmd'),(Join-Path $env:APPDATA 'npm\\codex.exe')) | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) } | Select-Object -First 1; if (-not $bin) { $cmd = Get-Command codex -ErrorAction SilentlyContinue | Select-Object -First 1; if ($cmd) { $bin = $cmd.Source } };";

const RESOLVE_CLAUDE_SNIPPET =
  "$bin = @((Join-Path $env:USERPROFILE '.local\\bin\\claude.exe'),(Join-Path $env:LOCALAPPDATA 'Programs\\claude\\claude.exe'),(Join-Path $env:LOCALAPPDATA 'Programs\\claude-code\\claude.exe'),(Join-Path $env:LOCALAPPDATA 'claude\\claude.exe'),(Join-Path $env:APPDATA 'npm\\claude.cmd'),(Join-Path $env:APPDATA 'npm\\claude.exe')) | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) } | Select-Object -First 1; if (-not $bin) { $cmd = Get-Command claude -ErrorAction SilentlyContinue | Select-Object -First 1; if ($cmd) { $bin = $cmd.Source } };";

const ALLOWED_SETUP_COMMANDS: Record<CliSetupProvider, Record<CliSetupAction, string>> = {
  'agy-cli': {
    install: [
      TLS_12_PREFIX,
      'irm https://antigravity.google/cli/install.ps1 | iex;',
      RELOAD_PATH_SNIPPET,
      'Write-Host ""; Write-Host "安装完成后正在启动登录...";',
      RESOLVE_AGY_SNIPPET,
      'if (-not $bin) { Write-Host "未找到 agy 可执行文件，请检查上方安装输出或重开终端后再试。" -ForegroundColor Red; exit 1 };',
      '& $bin login;',
      DONE_MESSAGE_SNIPPET,
    ].join(' '),
    login: [
      TLS_12_PREFIX,
      RELOAD_PATH_SNIPPET,
      RESOLVE_AGY_SNIPPET,
      'if (-not $bin) { Write-Host "未找到 agy 可执行文件，请先点击一键安装。" -ForegroundColor Red; exit 1 };',
      '& $bin login;',
      DONE_MESSAGE_SNIPPET,
    ].join(' '),
  },
  'codex-cli': {
    install: [
      TLS_12_PREFIX,
      'irm https://chatgpt.com/codex/install.ps1 | iex;',
      RELOAD_PATH_SNIPPET,
      'Write-Host ""; Write-Host "安装完成后正在启动 ChatGPT 订阅登录...";',
      RESOLVE_CODEX_SNIPPET,
      'if (-not $bin) { Write-Host "未找到 codex 可执行文件，请检查上方安装输出或重开终端后再试。" -ForegroundColor Red; exit 1 };',
      '& $bin login;',
      DONE_MESSAGE_SNIPPET,
    ].join(' '),
    login: [
      TLS_12_PREFIX,
      RELOAD_PATH_SNIPPET,
      RESOLVE_CODEX_SNIPPET,
      'if (-not $bin) { Write-Host "未找到 codex 可执行文件，请先点击一键安装。" -ForegroundColor Red; exit 1 };',
      '& $bin login;',
      DONE_MESSAGE_SNIPPET,
    ].join(' '),
  },
  'claude-cli': {
    install: [
      TLS_12_PREFIX,
      'irm https://claude.ai/install.ps1 | iex;',
      RELOAD_PATH_SNIPPET,
      'Write-Host ""; Write-Host "安装完成后正在启动 Claude 订阅登录...";',
      RESOLVE_CLAUDE_SNIPPET,
      'if (-not $bin) { Write-Host "未找到 claude 可执行文件，请检查上方安装输出或重开终端后再试。" -ForegroundColor Red; exit 1 };',
      '& $bin auth login;',
      DONE_MESSAGE_SNIPPET,
    ].join(' '),
    login: [
      TLS_12_PREFIX,
      RELOAD_PATH_SNIPPET,
      RESOLVE_CLAUDE_SNIPPET,
      'if (-not $bin) { Write-Host "未找到 claude 可执行文件，请先点击一键安装。" -ForegroundColor Red; exit 1 };',
      '& $bin auth login;',
      DONE_MESSAGE_SNIPPET,
    ].join(' '),
  },
};

const ALLOWED_DOMAINS: readonly string[] = [
  'antigravity.google',
  'chatgpt.com',
  'openai.com',
  'claude.ai',
  'claude.com',
  'anthropic.com',
  'github.com',
];

const PROVIDER_LABELS: Record<CliSetupProvider, string> = {
  'agy-cli': 'Antigravity (agy)',
  'codex-cli': 'ChatGPT (codex)',
  'claude-cli': 'Claude (claude)',
};

function isAllowedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return ALLOWED_DOMAINS.some((domain) => lower === domain || lower.endsWith(`.${domain}`));
}

export async function launchCliSetupTerminal(
  provider: CliSetupProvider,
  action: CliSetupAction,
): Promise<{ ok: boolean; message: string }> {
  if (
    !Object.prototype.hasOwnProperty.call(ALLOWED_SETUP_COMMANDS, provider) ||
    !Object.prototype.hasOwnProperty.call(ALLOWED_SETUP_COMMANDS[provider], action)
  ) {
    return { ok: false, message: '不支持的 CLI 配置操作' };
  }

  if (process.platform !== 'win32') {
    return { ok: false, message: '一键终端安装/登录当前仅支持 Windows PowerShell' };
  }

  const command = ALLOWED_SETUP_COMMANDS[provider][action];
  try {
    const child = spawn(
      'powershell.exe',
      ['-NoExit', '-ExecutionPolicy', 'Bypass', '-Command', command],
      {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      },
    );
    child.on('error', () => {
      // Handled gracefully if spawn fails asynchronously
    });
    child.unref();

    const label = PROVIDER_LABELS[provider];
    return {
      ok: true,
      message:
        action === 'install'
          ? `已打开 PowerShell 窗口，正在安装并登录 ${label}`
          : `已打开 PowerShell 窗口，请完成 ${label} 浏览器登录`,
    };
  } catch (err) {
    return {
      ok: false,
      message: `无法打开 PowerShell 窗口: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export async function openAllowedExternalUrl(url: string): Promise<{ ok: boolean }> {
  if (typeof url !== 'string' || !url.trim()) {
    return { ok: false };
  }
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return { ok: false };
  }

  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    return { ok: false };
  }
  if (!isAllowedHostname(parsed.hostname)) {
    return { ok: false };
  }

  try {
    await shell.openExternal(parsed.toString());
    return { ok: true };
  } catch {
    return { ok: false };
  }
}
