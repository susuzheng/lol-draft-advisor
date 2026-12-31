import { execFile, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  AppSettings,
  CliStatus,
  DraftState,
  EffortLevel,
  LlmPickAdvice,
  LlmProviderType,
  LlmRerankResult,
  LlmTokenUsage,
  PatchSnapshot,
  QuantAnalysisResult,
  ROLE_LABELS_ZH,
} from '../shared/types';
import {
  ADAPTIVE_MODELS,
  AgyRouteDecision,
  CLAUDE_ADAPTIVE_MODELS,
  ProviderRouteDecision,
  selectAdaptiveRoute,
} from '../shared/llmRouting';
import { formatLaneStyleZh, formatSupportStyleZh, getChampTags } from '../shared/championTags';
import { agyStreamPool, AgyStreamPreResponseError, isStreamPoolSupported } from './agyStreamPool';
import { checkClaudeAuthStatus, claudeCliManager, resolveClaudePath } from './claudeCliProvider';
import { checkCodexAuthStatus, codexCliManager, resolveCodexPath } from './codexCliProvider';
import { formatUserPlaybookBlock, loadUserPlaybook } from './userPlaybook';
import type { CliAuthState } from '../shared/types';

const SANDBOX_DIR = path.join(os.tmpdir(), 'lol-bot-advisor-llm-empty');
const MECHANISM_GUARDRAIL =
  '【机制红线】严禁编造或引用过时/不存在机制（如：净化不解击飞/压制、水银不解铁男R、泰坦无Q闪、扎克无E闪、塞恩无Q闪、翠神1级即可共享Buff而非5级、梦魇关灯阻断慎R视野）。不确定交互时宁简勿编。';
const SAFE_MODEL_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/;
const SAFE_EFFORTS: ReadonlySet<EffortLevel> = new Set(['low', 'medium', 'high']);
const CMD_UNSAFE_CHARS_REGEX = /["%&|<>^!\r\n\0]/;

export function ensureSandboxDir(): string {
  fs.mkdirSync(SANDBOX_DIR, { recursive: true });
  return SANDBOX_DIR;
}

function stripAnsi(text: string): string {
  return text.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '');
}

function fileExists(filePath: string): boolean {
  try {
    return Boolean(filePath) && fs.existsSync(filePath) && fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function findInPath(baseName: string, extensions: string[]): string {
  const pathEnv = process.env.PATH || process.env.Path || '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);

  for (const dir of dirs) {
    for (const ext of extensions) {
      const candidate = path.join(dir, `${baseName}${ext}`);
      if (fileExists(candidate)) return candidate;
    }
    const bare = path.join(dir, baseName);
    if (fileExists(bare)) return bare;
  }
  return '';
}

const AGY_AUTH_TIMEOUT_MS = 6000;
const AGY_AUTH_CACHE_TTL_MS = 15_000;
const WIN_PATH_CACHE_TTL_MS = 3_000;

const agyAuthCache = new Map<string, { state: CliAuthState; expiresAt: number }>();
const agyAuthInFlight = new Map<string, Promise<CliAuthState>>();
let winPathLastRefreshedAt = 0;
let winPathRefreshPromise: Promise<void> | null = null;

function expandWindowsEnvVars(raw: string): string {
  return raw.replace(/%([^%]+)%/g, (full, name: string) => {
    const val = process.env[name] ?? process.env[name.toUpperCase()];
    return val !== undefined ? val : full;
  });
}

function parseRegQueryPathValue(stdout: string): string {
  const match = stdout.match(/\bPath\s+REG_(?:EXPAND_)?SZ\s+([^\r\n]+)/i);
  return match ? expandWindowsEnvVars(match[1].trim()) : '';
}

function queryRegPathKey(key: string): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      'reg',
      ['query', key, '/v', 'Path'],
      { timeout: 1500, windowsHide: true, maxBuffer: 64 * 1024 },
      (err, stdout) => {
        if (err || !stdout) {
          resolve('');
          return;
        }
        resolve(parseRegQueryPathValue(stdout));
      },
    );
  });
}

function queryPowerShellRegistryPath(): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')",
      ],
      { timeout: 2500, windowsHide: true, maxBuffer: 64 * 1024 },
      (err, stdout) => {
        if (err || !stdout) {
          resolve('');
          return;
        }
        resolve(expandWindowsEnvVars(stdout.trim()));
      },
    );
  });
}

function mergePathEnv(extraPathsRaw: string): void {
  if (!extraPathsRaw) return;
  const currentRaw = process.env.PATH || process.env.Path || '';
  const seen = new Set<string>();
  const merged: string[] = [];

  for (const part of `${currentRaw}${path.delimiter}${extraPathsRaw}`.split(path.delimiter)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const key = process.platform === 'win32' ? trimmed.toLowerCase() : trimmed;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(trimmed);
  }

  const nextPath = merged.join(path.delimiter);
  process.env.PATH = nextPath;
  if ('Path' in process.env) {
    process.env.Path = nextPath;
  }
}

async function refreshWindowsPathEnv(): Promise<void> {
  if (process.platform !== 'win32') return;
  const now = Date.now();
  if (winPathLastRefreshedAt > 0 && now - winPathLastRefreshedAt < WIN_PATH_CACHE_TTL_MS) {
    return;
  }
  if (winPathRefreshPromise) {
    await winPathRefreshPromise;
    return;
  }
  winPathRefreshPromise = (async () => {
    const [machinePath, userPath] = await Promise.all([
      queryRegPathKey('HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'),
      queryRegPathKey('HKCU\\Environment'),
    ]);
    let combined = [machinePath, userPath].filter(Boolean).join(';');
    if (!combined) {
      combined = await queryPowerShellRegistryPath();
    }
    if (combined) {
      mergePathEnv(combined);
    }
    winPathLastRefreshedAt = Date.now();
  })();
  try {
    await winPathRefreshPromise;
  } finally {
    winPathRefreshPromise = null;
  }
}

export function resolveAgyPath(settings: AppSettings): string {
  const custom = settings.agyPath.trim();
  if (custom && fileExists(custom)) return custom;

  const localAppData = process.env.LOCALAPPDATA || '';
  const userProfile = process.env.USERPROFILE || os.homedir();
  const known = [
    ...(localAppData
      ? [
          path.join(localAppData, 'agy', 'bin', 'agy.exe'),
          path.join(localAppData, 'agy', 'bin', 'agy.cmd'),
          path.join(localAppData, 'Microsoft', 'WinGet', 'Links', 'agy.exe'),
          path.join(localAppData, 'Microsoft', 'WinGet', 'Links', 'agy.cmd'),
        ]
      : []),
    path.join(userProfile, '.local', 'bin', 'agy.exe'),
    path.join(userProfile, '.local', 'bin', 'agy.cmd'),
    path.join(userProfile, '.cargo', 'bin', 'agy.exe'),
  ];
  for (const p of known) {
    if (fileExists(p)) return p;
  }

  return findInPath('agy', process.platform === 'win32' ? ['.exe', '.cmd', '.bat'] : ['']);
}

async function checkAgyAuthStatus(
  agyPath: string,
  options?: { forceRefresh?: boolean },
): Promise<CliAuthState> {
  if (!agyPath) return 'unknown';

  const now = Date.now();
  if (!options?.forceRefresh) {
    const cached = agyAuthCache.get(agyPath);
    if (cached && cached.expiresAt > now) {
      return cached.state;
    }
  }

  const inFlight = agyAuthInFlight.get(agyPath);
  if (inFlight) {
    return inFlight;
  }

  const task = (async (): Promise<CliAuthState> => {
    try {
      const { stdout, stderr } = await runCliSubprocess(
        agyPath,
        [{ value: 'usage' }, { value: '--json' }],
        { timeoutMs: AGY_AUTH_TIMEOUT_MS },
      );
      const cleaned = stripAnsi(stdout || stderr).trim();
      let state: CliAuthState = 'unknown';
      try {
        const parsed = JSON.parse(cleaned) as { status?: string; error?: string };
        if (parsed?.status === 'SUCCESS') {
          state = 'authenticated';
        } else if (
          typeof parsed?.error === 'string' &&
          /\b(not logged in|unauthenticated|unauthorized|login|auth)\b/i.test(parsed.error)
        ) {
          state = 'unauthenticated';
        }
      } catch {
        // Non-JSON response
      }
      if (
        state === 'unknown' &&
        /\b(not logged in|unauthenticated|unauthorized|logged out|please log in)\b/i.test(cleaned)
      ) {
        state = 'unauthenticated';
      }
      if (state === 'authenticated') {
        agyAuthCache.set(agyPath, { state, expiresAt: Date.now() + AGY_AUTH_CACHE_TTL_MS });
      } else {
        agyAuthCache.delete(agyPath);
      }
      return state;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      agyAuthCache.delete(agyPath);
      if (
        /\b(not logged in|unauthenticated|unauthorized|logged out|login required|please log in|sign in|auth failed|authentication)\b/i.test(
          msg,
        )
      ) {
        return 'unauthenticated';
      }
      return 'unknown';
    } finally {
      agyAuthInFlight.delete(agyPath);
    }
  })();

  agyAuthInFlight.set(agyPath, task);
  return task;
}

export async function detectCliTools(
  settings: AppSettings,
  options?: { skipAuthCheck?: boolean; forceAuthRefresh?: boolean },
): Promise<CliStatus> {
  let agyPath = resolveAgyPath(settings);
  let codexPath = resolveCodexPath(settings);
  let claudePath = resolveClaudePath(settings);

  if (process.platform === 'win32' && (!agyPath || !codexPath || !claudePath)) {
    await refreshWindowsPathEnv();
    if (!agyPath) agyPath = resolveAgyPath(settings);
    if (!codexPath) codexPath = resolveCodexPath(settings);
    if (!claudePath) claudePath = resolveClaudePath(settings);
  }

  let agyAuth: CliAuthState = agyPath ? (agyAuthCache.get(agyPath)?.expiresAt ?? 0) > Date.now() ? agyAuthCache.get(agyPath)!.state : 'unknown' : 'unknown';
  let codexAuth: CliAuthState = 'unknown';
  let claudeAuth: CliAuthState = 'unknown';

  if (!options?.skipAuthCheck) {
    [agyAuth, codexAuth, claudeAuth] = await Promise.all([
      agyPath
        ? checkAgyAuthStatus(agyPath, { forceRefresh: options?.forceAuthRefresh })
        : Promise.resolve<CliAuthState>('unknown'),
      codexPath ? checkCodexAuthStatus(codexPath) : Promise.resolve<CliAuthState>('unknown'),
      claudePath ? checkClaudeAuthStatus(claudePath) : Promise.resolve<CliAuthState>('unknown'),
    ]);
  }

  return {
    agyInstalled: Boolean(agyPath),
    agyPath,
    codexInstalled: Boolean(codexPath),
    codexPath,
    claudeInstalled: Boolean(claudePath),
    claudePath,
    agyAuth,
    codexAuth,
    claudeAuth,
  };
}

function validateModelArg(model: string): string {
  const trimmed = model.trim();
  if (!trimmed) return '';
  if (!SAFE_MODEL_REGEX.test(trimmed)) {
    throw new Error(`模型名称包含非法字符: ${trimmed}`);
  }
  return trimmed;
}

function validateEffortArg(effort: EffortLevel): EffortLevel | '' {
  if (!effort) return '';
  if (!SAFE_EFFORTS.has(effort)) {
    throw new Error(`无效的 reasoning effort: ${String(effort)}`);
  }
  return effort;
}

function killProcessTree(pid: number | undefined): void {
  if (!pid) return;
  if (process.platform === 'win32') {
    execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => {
      // Ignore cleanup errors
    });
  } else {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Ignore
    }
  }
}

interface SubprocessArg {
  value: string;
  trustedRawForCmd?: boolean;
}

function runCliSubprocess(
  exePath: string,
  args: SubprocessArg[],
  options: {
    stdinText?: string;
    timeoutMs: number;
    signal?: AbortSignal;
  },
): Promise<{ stdout: string; stderr: string }> {
  const cwd = ensureSandboxDir();
  const isWinCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(exePath);

  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new Error('LLM 请求已取消'));
      return;
    }

    let spawnCmd = exePath;
    let spawnArgs: string[] = args.map((a) => a.value);
    let windowsVerbatimArguments = false;

    if (isWinCmd) {
      if (CMD_UNSAFE_CHARS_REGEX.test(exePath)) {
        reject(new Error(`CLI 可执行文件路径包含不安全字符: ${exePath}`));
        return;
      }

      const cmdParts = [`"${exePath}"`];
      for (const arg of args) {
        if (arg.trustedRawForCmd) {
          cmdParts.push(arg.value);
          continue;
        }
        if (CMD_UNSAFE_CHARS_REGEX.test(arg.value)) {
          reject(new Error(`CLI 参数包含不安全字符`));
          return;
        }
        if (/\s/.test(arg.value)) {
          cmdParts.push(`"${arg.value}"`);
        } else {
          cmdParts.push(arg.value);
        }
      }

      spawnCmd = process.env.COMSPEC || 'cmd.exe';
      spawnArgs = ['/d', '/s', '/c', `"${cmdParts.join(' ')}"`];
      windowsVerbatimArguments = true;
    }

    const child = spawn(spawnCmd, spawnArgs, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments,
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      killProcessTree(child.pid);
      reject(err);
    };

    const onAbort = () => {
      fail(new Error('LLM 请求已取消'));
    };

    const timer = setTimeout(() => {
      fail(new Error(`CLI 调用超时 (${Math.round(options.timeoutMs / 1000)}s)`));
    }, options.timeoutMs);

    options.signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      if (stdout.length > 2 * 1024 * 1024) {
        fail(new Error('CLI 输出超出大小限制'));
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });

    child.on('error', (err) => {
      fail(new Error(`无法启动 CLI: ${err.message}`));
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        const detail = stripAnsi(stderr || stdout).trim().slice(0, 400);
        reject(new Error(`CLI 退出码 ${code ?? 'unknown'}${detail ? `: ${detail}` : ''}`));
      }
    });

    child.stdin.on('error', () => {
      // Child may exit before consuming stdin
    });
    if (options.stdinText !== undefined) {
      child.stdin.write(options.stdinText, 'utf8');
    }
    child.stdin.end();
  });
}

export async function listAgyModels(
  settings: AppSettings,
): Promise<{ ok: boolean; models: string[]; error?: string }> {
  const agyPath = resolveAgyPath(settings);
  if (!agyPath) {
    return { ok: false, models: [], error: '未检测到 agy CLI，请先安装并执行 agy login' };
  }

  try {
    const { stdout, stderr } = await runCliSubprocess(
      agyPath,
      [{ value: 'models' }],
      { timeoutMs: 8000 },
    );
    const raw = stripAnsi(stdout || stderr).trim();
    const models = extractModelIds(raw);
    if (models.length === 0) {
      return { ok: false, models: [], error: raw ? `未解析到模型列表: ${raw.slice(0, 160)}` : 'agy models 返回为空' };
    }
    return { ok: true, models };
  } catch (err) {
    return {
      ok: false,
      models: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function extractModelIds(raw: string): string[] {
  const seen = new Set<string>();
  const models: string[] = [];

  // Attempt JSON parsing if CLI outputs JSON
  try {
    const parsed = JSON.parse(raw) as unknown;
    const arr = Array.isArray(parsed)
      ? parsed
      : (parsed && typeof parsed === 'object' && Array.isArray((parsed as { models?: unknown[] }).models))
        ? (parsed as { models: unknown[] }).models
        : null;
    if (arr) {
      for (const item of arr) {
        const id = typeof item === 'string'
          ? item
          : (item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string')
            ? (item as { id: string }).id
            : (item && typeof item === 'object' && typeof (item as { name?: unknown }).name === 'string')
              ? (item as { name: string }).name
              : '';
        if (id && SAFE_MODEL_REGEX.test(id) && !seen.has(id)) {
          seen.add(id);
          models.push(id);
        }
      }
      if (models.length > 0) return models;
    }
  } catch {
    // Plain text table/list output
  }

  const ignoreHeaders = new Set([
    'model',
    'models',
    'id',
    'name',
    'available',
    'default',
    'provider',
    'display',
    'description',
    'alias',
    'usage',
    'command',
    'status',
  ]);

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^[-=+|│┌┐└┘├┤┬┴┼]+$/.test(line)) continue;
    const cleaned = line.replace(/^[*•\-+>\d.)\s]+/, '').trim();
    const token = cleaned.split(/[\s,|]+/)[0] ?? '';
    if (!token) continue;
    if (ignoreHeaders.has(token.toLowerCase())) continue;
    if (token.endsWith(':')) continue;
    // Likely a model ID if it has a dash/dot/slash or digit and matches safe pattern
    if (SAFE_MODEL_REGEX.test(token) && /[-./:\d]/.test(token) && !seen.has(token)) {
      seen.add(token);
      models.push(token);
    }
  }

  return models;
}

function formatPct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function formatDeltaPct(delta: number): string {
  const s = (delta * 100).toFixed(1);
  return delta >= 0 ? `+${s}%` : `${s}%`;
}

export function buildGroundedPrompt(
  draft: DraftState,
  quant: QuantAnalysisResult,
  patch: PatchSnapshot,
  options?: { compact?: boolean; userPlaybook?: string },
): string {
  const compact = options?.compact ?? true;
  const playbookBlock = formatUserPlaybookBlock(options?.userPlaybook);
  const pickCountText = compact ? '最关键的 Top 3 个' : '3~5 个';
  const headlineHint = compact ? '<=22字' : '<=28字';
  const verdictLenHint = compact ? '<=26字' : '<=45字';
  const planLenHint = compact ? '<=28字' : '<=55字';
  const tfLenHint = compact ? '<=26字' : '<=50字';
  const sumLenHint = compact ? '<=16字' : '<=30字';
  const riskLenHint = compact ? '<=20字' : '<=35字';

  const mode = quant.gameMode ?? draft.gameMode ?? 'sr-draft';
  if (mode === 'aram' || mode === 'aram-mayhem') {
    const isMayhem = mode === 'aram-mayhem';
    const modeTitle = isMayhem ? '海克斯大乱斗 (ARAM Mayhem)' : '极地大乱斗 (ARAM)';
    const myChampId = quant.currentChampionId;
    const allyLines: string[] = [];
    for (const slot of draft.myTeam) {
      const isMe = slot.cellId === draft.localPlayerCellId;
      const cid = slot.effectiveChampionId;
      const champ = cid > 0 ? patch.champions[cid] : undefined;
      const tags = champ ? getChampTags(champ) : null;
      const supTag = tags?.supportStyle ? `/${formatSupportStyleZh(tags.supportStyle)}` : '';
      const styleTag = tags ? formatLaneStyleZh(tags.bot?.laneStyle ?? tags.solo.laneStyle) : '';
      if (isMe) {
        allyLines.push(
          `- [当前持有] ${champ ? `${champ.zhName}(${champ.enName}) [${tags?.damageType ?? '?'}/${styleTag}${supTag}]` : '未持有'}`,
        );
      } else if (champ) {
        allyLines.push(
          `- [队友] ${champ.zhName}(${champ.enName}) [${tags?.damageType ?? '?'}/${styleTag}${supTag} 坦度${tags?.frontlineTank ?? 0} 开团${tags?.pickCC ?? 0}]`,
        );
      } else {
        allyLines.push('- [队友] 待定');
      }
    }

    const top10 = quant.candidates.slice(0, 10);
    const candidateLines = top10.map((c, idx) => {
      const champ = patch.champions[c.championId];
      const aram = champ?.aramStats;
      const srcLabel = c.poolSource === 'current' ? '[当前]' : c.poolSource === 'bench' ? '[备选池]' : '[开放]';
      const deltaSign = c.rankDelta > 0 ? `+${c.rankDelta}` : `${c.rankDelta}`;
      const kdaPart = aram ? `KDA=${aram.kda.toFixed(2)}` : '';
      const fillPart = typeof c.compFillScore === 'number' ? `补阵容${c.compFillScore >= 0 ? '+' : ''}${c.compFillScore}` : '';
      const reasonTxt = c.reasons.map((r) => r.text).join('/');
      return `${idx + 1}. id=${c.championId} ${srcLabel} ${c.zhName}(${c.enName}) [${c.damageType}/${formatLaneStyleZh(c.laneStyle)}] 量化${c.score} | ${fillPart} | T${c.tier} #${c.rank}(Δ${deltaSign}) WR=${formatPct(c.patchWinRate)} ${kdaPart} | ${reasonTxt} | 技能:${c.recommendedSpells.join('+')}`;
    });

    const verdictLine = quant.swapVerdict ? `量化结论: ${quant.swapVerdict.summary}` : '';
    const mayhemNote = isMayhem
      ? '【海克斯要点】结合海克斯大乱斗强化牌上限（攻速/暴击大核、续航肉装战坦、高频技能法师）权衡留人还是换英雄，lanePlan 请附一句海克斯拿牌方向。'
      : '【大乱斗要点】围绕前排开团、持续AD、AP伤害、清线消耗和保护链决定留[当前]还是换[备选池]。';
    const currentLabel = myChampId ? (patch.champions[myChampId]?.zhName ?? `#${myChampId}`) : '无';
    const schema = `{"headline":"${headlineHint}留/换核心结论","laneVerdict":"${verdictLenHint}4队友阵容短板与补位判断","picks":[{"championId":数字ID,"rank":1,"badge":"首选|保留|换入|备选","lanePlan":"${planLenHint}${isMayhem ? '海克斯方向与' : ''}消耗/开团要点","teamfightNote":"${tfLenHint}团战职责与目标","summonerTip":"${sumLenHint}召唤师技能","riskNote":"${riskLenHint}风险提示(可选)"}],"warnings":["简短警示"]}`;

    return [
      `你是资深英雄联盟${modeTitle}教练。`,
      '【严格禁令】不要调用任何工具、不要读取文件、不要执行命令、不要联网搜索。只基于下方已提供的实时选人池和版本数据，直接输出唯一一个合法的 JSON 对象，不要包含 Markdown 代码块或任何解释性前后缀。',
      MECHANISM_GUARDRAIL,
      `【版本与模式】Patch ${patch.shortPatch} (${patch.ddVersion}) | 模式:${modeTitle} | 当前持有:${currentLabel}`,
      `【己方阵容】\n${allyLines.length ? allyLines.join('\n') : '- 暂无'}`,
      `【阵容短板】${quant.compWarnings.length ? quant.compWarnings.join('；') : '阵容较为均衡'}${verdictLine ? `\n${verdictLine}` : ''}`,
      mayhemNote,
      playbookBlock,
      `【合法候选池(严格只能从这些 id 中挑选并精排 ${pickCountText}，注意区分[当前]与[备选池])】\n${candidateLines.join('\n')}`,
      '【输出要求】1) 用简体中文输出；2) picks 中每个 championId 必须严格等于上方候选列表中的 id；3) 明确给出保留[当前]还是换[备选池]的理由；4) 严格按此 JSON Schema 输出：',
      schema,
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  if (mode === 'arena') {
    const partnerSlot = quant.primaryPartnerSlot;
    const partnerChamp = partnerSlot && partnerSlot.effectiveChampionId > 0
      ? patch.champions[partnerSlot.effectiveChampionId] ?? null
      : null;
    const partnerTags = partnerChamp ? getChampTags(partnerChamp) : null;
    const myChamp = quant.currentChampionId ? patch.champions[quant.currentChampionId] ?? null : null;
    const banNames = draft.bans
      .filter((id) => id > 0)
      .map((id) => patch.champions[id]?.zhName ?? `#${id}`);

    const top10 = quant.candidates.slice(0, 10);
    const candidateLines = top10.map((c, idx) => {
      const firstPct = formatPct(c.arenaFirstPlaceRate ?? 0);
      const avgPlace = (c.arenaAvgPlace ?? 4.5).toFixed(2);
      const synPart = c.synergyStats
        ? `搭${partnerChamp?.zhName ?? '队友'}前四Δ${formatDeltaPct(c.synergyStats.smoothedDelta)}(${c.synergyStats.games}局)`
        : partnerChamp
          ? `搭${partnerChamp.zhName}:无大样本`
          : '搭档待定';
      const fillPart = typeof c.compFillScore === 'number' ? `配合分${c.compFillScore >= 0 ? '+' : ''}${c.compFillScore}` : '';
      const reasonTxt = c.reasons.map((r) => r.text).join('/');
      return `${idx + 1}. id=${c.championId} ${c.zhName}(${c.enName}) [${c.damageType}/${formatLaneStyleZh(c.laneStyle)}] 量化${c.score} | T${c.tier} #${c.rank} 前四=${formatPct(c.patchWinRate)} 吃鸡=${firstPct} 均名=${avgPlace} | ${synPart} | ${fillPart} | ${reasonTxt}`;
    });

    const partnerLine = partnerChamp
      ? `- [搭档] ${partnerChamp.zhName}(${partnerChamp.enName}) [${partnerTags?.damageType ?? '?'}${partnerTags?.supportStyle ? `/${formatSupportStyleZh(partnerTags.supportStyle)}` : ''} 坦度${partnerTags?.frontlineTank ?? 0}]`
      : '- [搭档] 尚未亮英雄';
    const myLine = myChamp ? `- [我方当前] ${myChamp.zhName}(${myChamp.enName})` : '- [我方当前] 未选';
    const schema = `{"headline":"${headlineHint}斗魂双排核心结论","laneVerdict":"${verdictLenHint}2v2配合强度与吃鸡判断","picks":[{"championId":数字ID,"rank":1,"badge":"首选|吃鸡强|备选|黑科技","lanePlan":"${planLenHint}强化方向与2v2打法","teamfightNote":"${tfLenHint}双排衔接与集火顺序","summonerTip":"${sumLenHint}出装/强化节奏","riskNote":"${riskLenHint}风险提示(可选)"}],"warnings":["简短警示"]}`;

    return [
      '你是资深英雄联盟斗魂竞技场 (Arena 2v2v2v2) 高分教练。',
      '【严格禁令】不要调用任何工具、不要读取文件、不要执行命令、不要联网搜索。只基于下方已提供的实时双排数据和版本胜率，直接输出唯一一个合法的 JSON 对象，不要包含 Markdown 代码块或任何解释性前后缀。',
      MECHANISM_GUARDRAIL,
      `【版本与模式】Patch ${patch.shortPatch} (${patch.ddVersion}) | 模式:斗魂竞技场 (Arena 2v2)`,
      `【我方2v2】\n${myLine}\n${partnerLine}`,
      `【禁用】${banNames.length ? banNames.join(', ') : '无'}`,
      `【配合提示】${quant.compWarnings.length ? quant.compWarnings.join('；') : '双排结构良好'}`,
      playbookBlock,
      `【Top ${top10.length} 合法候选英雄(严格只能从这些 id 中挑选并精排 ${pickCountText})】\n${candidateLines.join('\n')}`,
      '【输出要求】1) 用简体中文输出；2) picks 中每个 championId 必须严格等于上方候选列表中的 id；3) 重点分析吃鸡率、前四率、均名以及和搭档的协同互补；4) 严格按此 JSON Schema 输出：',
      schema,
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  const myRole = quant.myRole;
  const myRoleZh = ROLE_LABELS_ZH[myRole];
  const partnerRoleZh = quant.primaryPartnerRole ? ROLE_LABELS_ZH[quant.primaryPartnerRole] : '队友';

  const allyLines: string[] = [];
  for (const slot of draft.myTeam) {
    const isMe = slot.cellId === draft.localPlayerCellId;
    const roleKey = slot.manualRoleOverride ?? slot.assignedPosition;
    const roleLabel = roleKey ? ROLE_LABELS_ZH[roleKey] : '未知位置';
    const champId = slot.effectiveChampionId;
    if (isMe) {
      const hoverName = champId > 0 ? patch.champions[champId]?.zhName ?? `#${champId}` : '未选';
      allyLines.push(`- [我方${myRoleZh}] ${roleLabel}: ${hoverName} (${slot.status === 'locked' ? '[已锁]' : '[预选]'})`);
      continue;
    }
    if (champId <= 0) {
      allyLines.push(`- ${roleLabel}: 待定`);
      continue;
    }
    const champ = patch.champions[champId];
    const tags = champ ? getChampTags(champ) : null;
    const stateTag = slot.status === 'locked' ? '[已锁]' : '[预选]';
    const supTag = roleKey === 'UTILITY' && tags?.supportStyle ? `/${formatSupportStyleZh(tags.supportStyle)}` : '';
    allyLines.push(
      `- ${roleLabel}: ${champ?.zhName ?? champId}(${champ?.enName ?? ''}) ${stateTag} [${tags?.damageType ?? '?'}${supTag}]`,
    );
  }

  const enemyLines: string[] = [];
  for (const slot of quant.inferredEnemies) {
    if (slot.effectiveChampionId <= 0) continue;
    const champ = patch.champions[slot.effectiveChampionId];
    const roleKey = slot.manualRoleOverride ?? slot.inferredRole;
    const roleLabel = roleKey ? ROLE_LABELS_ZH[roleKey] : '未知';
    const stateTag = slot.status === 'locked' ? '[已锁]' : '[预选]';
    const flexTag = slot.isFlex
      ? ` (摇摆 置信${Math.round((slot.roleConfidence ?? 0) * 100)}%)`
      : '';
    const tags = champ ? getChampTags(champ) : null;
    const supTag = roleKey === 'UTILITY' && tags?.supportStyle ? `/${formatSupportStyleZh(tags.supportStyle)}` : '';
    enemyLines.push(
      `- ${roleLabel}: ${champ?.zhName ?? slot.effectiveChampionId}(${champ?.enName ?? ''}) ${stateTag}${flexTag} [${tags?.damageType ?? '?'}${supTag}]`,
    );
  }

  const banNames = draft.bans
    .filter((id) => id > 0)
    .map((id) => patch.champions[id]?.zhName ?? `#${id}`);

  const top10 = quant.candidates.slice(0, 10);
  const candidateLines = top10.map((c, idx) => {
    const champ = patch.champions[c.championId];
    const tags = champ ? getChampTags(champ) : null;
    const bot = myRole === 'BOTTOM' ? tags?.bot : undefined;
    const solo = tags?.solo;
    const synLabel = c.synergyPartnerName ? `配${c.synergyPartnerName}` : `配${partnerRoleZh}`;
    const synPart = c.synergyStats
      ? `${synLabel}${formatDeltaPct(c.synergyStats.smoothedDelta)}(${c.synergyStats.games}局)`
      : `${synLabel}:无大样本`;
    const laneStats = c.vsLaneStats ?? c.vsAdcStats;
    const vsLabel = c.vsLaneOppName ? `对${c.vsLaneOppName}` : `对敌${myRoleZh}`;
    const vsPart = laneStats
      ? `${vsLabel}${formatDeltaPct(laneStats.smoothedDelta)}(${laneStats.games}局)`
      : `${vsLabel}:盲选/无样本`;
    const styleLabel =
      myRole === 'UTILITY' && tags?.supportStyle
        ? formatSupportStyleZh(tags.supportStyle)
        : formatLaneStyleZh(c.laneStyle);
    const tagPart = bot
      ? `自保${bot.selfPeel}/打坦${bot.tankShred}/防钩${bot.antiHook}/抢线${bot.earlyPrio}/盲选${bot.blindSafety}`
      : myRole === 'UTILITY' && tags
        ? `坦度${tags.frontlineTank}/先手${tags.pickCC}/保护${tags.peelStrength}/消耗${tags.pokeRange}`
        : solo
          ? `盲选${solo.blindSafety}/打坦${solo.tankShred}/自保${solo.selfPeel}/抢线${solo.earlyPrio}`
          : '';
    const deltaSign = c.rankDelta > 0 ? `+${c.rankDelta}` : `${c.rankDelta}`;
    return `${idx + 1}. id=${c.championId} ${c.zhName}(${c.enName}) [${c.damageType}${c.isApc ? '/APC' : ''}/${styleLabel}] 量化${c.score} | T${c.tier} #${c.rank}(Δ${deltaSign}) WR=${formatPct(c.patchWinRate)} PR=${formatPct(c.patchPickRate)} | ${synPart} | ${vsPart} | ${tagPart} | 推荐技能:${c.recommendedSpells.join('+')}`;
  });

  const supMatchupLine =
    (myRole === 'BOTTOM' || myRole === 'UTILITY') && quant.supMatchupDelta
      ? `辅助对位差值: ${formatDeltaPct(quant.supMatchupDelta.smoothedDelta)} (${quant.supMatchupDelta.games}局)`
      : '';

  const verdictHint =
    myRole === 'BOTTOM' || myRole === 'UTILITY'
      ? `${verdictLenHint}2v2对线强弱与节奏判断`
      : myRole === 'JUNGLE'
        ? `${verdictLenHint}野区节奏与联动判断`
        : `${verdictLenHint}对线强弱与中野节奏判断`;

  const roleDesc = myRole === 'BOTTOM' ? '下路(ADC/APC)' : myRoleZh;
  const s = quant.teamDamageSummary;
  const schema = `{"headline":"${headlineHint}核心结论","laneVerdict":"${verdictHint}","picks":[{"championId":数字ID,"rank":1,"badge":"首选|备选|对策|黑科技","lanePlan":"${planLenHint}对线/刷野要点","teamfightNote":"${tfLenHint}团战站位与目标","summonerTip":"${sumLenHint}召唤师技能","riskNote":"${riskLenHint}风险提示(可选)"}],"warnings":["简短警示"]}`;

  return [
    `你是资深英雄联盟美服高分段${roleDesc} BP教练。`,
    '【严格禁令】不要调用任何工具、不要读取文件、不要执行命令、不要联网搜索。只基于下方已提供的实时对局和版本数据，直接输出唯一一个合法的 JSON 对象，不要包含 Markdown 代码块或任何解释性前后缀。',
    MECHANISM_GUARDRAIL,
    `【版本与阶段】Patch ${patch.shortPatch} (${patch.ddVersion}) | 位置:${myRoleZh} | 回合:${draft.turnState} | ${quant.isBlindPick ? `先手盲选(敌方${myRoleZh}未知)` : '针对后选'}`,
    `【我方阵容】\n${allyLines.length ? allyLines.join('\n') : '- 暂无'}`,
    `【敌方已亮(含位置推断)】\n${enemyLines.length ? enemyLines.join('\n') : '- 暂无'}`,
    `【禁用】${banNames.length ? banNames.join(', ') : '无'}`,
    `【阵容数值】己方AD:${s.allyAdCount} AP:${s.allyApCount} 保护:${s.allyPeelScore} | 敌方坦度:${s.enemyTankScore} 突进:${s.enemyDiveScore} 硬控:${s.enemyPickCcScore}${supMatchupLine ? ` | ${supMatchupLine}` : ''}`,
    `【量化警示】${quant.compWarnings.length ? quant.compWarnings.join('；') : '无明显短板'}`,
    playbookBlock,
    `【Top ${top10.length} 合法候选英雄(严格只能从这些 id 中挑选并精排 ${pickCountText})】\n${candidateLines.join('\n')}`,
    '【输出要求】1) 用简体中文输出；2) picks 中每个 championId 必须严格等于上方候选列表中的 id，绝不可编造新英雄或已被Ban/选英雄；3) 如果我方是[预选]而非[已锁]，在结论中适当留有余地；4) 敌方标记(摇摆)时说明摇摆风险；5) 严格按此 JSON Schema 输出：',
    schema,
  ]
    .filter(Boolean)
    .join('\n\n');
}

function tryExtractBalancedJsonObjects(text: string): string[] {
  const results: string[] = [];
  let i = 0;

  while (i < text.length) {
    const start = text.indexOf('{', i);
    if (start === -1) break;

    let depth = 0;
    let inString = false;
    let escaped = false;
    let foundEnd = -1;

    for (let j = start; j < text.length; j++) {
      const ch = text[j];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }

      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0) {
          foundEnd = j;
          break;
        }
      }
    }

    if (foundEnd !== -1) {
      results.push(text.slice(start, foundEnd + 1));
      i = foundEnd + 1;
    } else {
      i = start + 1;
    }
  }

  return results;
}

function parseCandidateJsonObject(rawText: string): Record<string, unknown> {
  const cleaned = stripAnsi(rawText).trim();
  if (!cleaned) {
    throw new Error('LLM 返回内容为空');
  }

  const attempts: string[] = [cleaned];

  // Extract markdown fenced code blocks if present
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(cleaned)) !== null) {
    const block = match[1]?.trim();
    if (block) attempts.push(block);
  }

  // Extract outermost balanced JSON objects from the full text (and fallback per inner '{')
  const balanced = tryExtractBalancedJsonObjects(cleaned);
  for (const objStr of balanced) {
    attempts.push(objStr);
  }

  // In case preamble had an unclosed '{' before real JSON, try parsing from every '{' after the first
  let searchPos = cleaned.indexOf('{');
  let tries = 0;
  while (searchPos !== -1 && tries < 10) {
    tries++;
    const slice = cleaned.slice(searchPos);
    const subBalanced = tryExtractBalancedJsonObjects(slice);
    if (subBalanced[0]) attempts.push(subBalanced[0]);
    searchPos = cleaned.indexOf('{', searchPos + 1);
  }

  let fallbackObj: Record<string, unknown> | null = null;
  for (const candidate of attempts) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>;
        if (Array.isArray(record.picks)) {
          return record;
        }
        if (!fallbackObj) fallbackObj = record;
      }
    } catch {
      // Try next candidate
    }
  }

  if (fallbackObj) {
    throw new Error('LLM JSON 缺少 picks 数组字段');
  }
  throw new Error('未能在 LLM 输出中解析出合法 JSON 对象');
}

function toCleanString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value.trim() : fallback;
}

export function parseLlmResponse(
  rawText: string,
  allowedCandidateIds: Set<number>,
  meta: { provider: LlmProviderType; model: string; elapsedMs: number },
): LlmRerankResult {
  const parsed = parseCandidateJsonObject(rawText);
  const rawPicks = parsed.picks;
  if (!Array.isArray(rawPicks)) {
    throw new Error('LLM JSON 缺少 picks 数组字段');
  }

  const parsedEntries: Array<{
    orderRank: number;
    originalIndex: number;
    advice: LlmPickAdvice;
  }> = [];
  const seenIds = new Set<number>();

  rawPicks.forEach((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return;
    const obj = item as Record<string, unknown>;

    let champId = NaN;
    if (typeof obj.championId === 'number' && Number.isInteger(obj.championId)) {
      champId = obj.championId;
    } else if (typeof obj.championId === 'string' && /^\d+$/.test(obj.championId.trim())) {
      champId = Number(obj.championId.trim());
    }

    if (!Number.isInteger(champId) || !allowedCandidateIds.has(champId) || seenIds.has(champId)) {
      return;
    }
    seenIds.add(champId);

    const rawRank = typeof obj.rank === 'number' && Number.isFinite(obj.rank) ? obj.rank : 1000 + index;
    const riskNote = toCleanString(obj.riskNote);

    const advice: LlmPickAdvice = {
      championId: champId,
      rank: rawRank,
      badge: toCleanString(obj.badge, index === 0 ? '首选' : '备选'),
      lanePlan: toCleanString(obj.lanePlan, '稳健处理兵线与换血节奏'),
      teamfightNote: toCleanString(obj.teamfightNote, '保持安全输出位置优先处理前排'),
      summonerTip: toCleanString(obj.summonerTip, '闪现 + 屏障'),
    };
    if (riskNote) {
      advice.riskNote = riskNote;
    }

    parsedEntries.push({
      orderRank: rawRank,
      originalIndex: index,
      advice,
    });
  });

  if (parsedEntries.length === 0) {
    throw new Error('LLM 返回的推荐列表为空或不包含任何合法候选英雄');
  }

  parsedEntries.sort((a, b) => a.orderRank - b.orderRank || a.originalIndex - b.originalIndex);
  const picks = parsedEntries.map((entry, idx) => ({
    ...entry.advice,
    rank: idx + 1,
  }));

  const warnings = Array.isArray(parsed.warnings)
    ? parsed.warnings
        .map((w) => toCleanString(w))
        .filter(Boolean)
    : [];

  return {
    provider: meta.provider,
    model: meta.model,
    elapsedMs: meta.elapsedMs,
    headline: toCleanString(parsed.headline, 'AI 已完成当前阵容精排'),
    laneVerdict: toCleanString(parsed.laneVerdict, ''),
    picks,
    warnings,
    generatedAt: Date.now(),
    rawText,
  };
}

function buildCombinedAbortSignal(timeoutMs: number, externalSignal?: AbortSignal): {
  signal: AbortSignal;
  cleanup: () => void;
  didTimeout: () => boolean;
} {
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    },
  };
}

export async function runHttpApi(
  prompt: string,
  settings: AppSettings,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<{ text: string; model: string }> {
  const format = settings.httpApiFormat;
  const apiKey = settings.httpApiKey.trim();
  const baseUrlRaw = settings.httpBaseUrl.trim().replace(/\/+$/, '');
  const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(baseUrlRaw);

  if (!apiKey && !isLocal) {
    throw new Error('请先在设置中填写 HTTP API Key');
  }

  const { signal, cleanup, didTimeout } = buildCombinedAbortSignal(timeoutMs, externalSignal);
  try {
    if (format === 'gemini') {
      const model = validateModelArg(settings.httpModel || 'gemini-2.5-flash');
      const base = baseUrlRaw || 'https://generativelanguage.googleapis.com';
      let endpoint = base;
      if (!/generateContent(\?.*)?$/i.test(endpoint)) {
        if (/\/v1(beta)?\/models$/i.test(endpoint)) {
          endpoint = `${endpoint}/${encodeURIComponent(model)}:generateContent`;
        } else {
          endpoint = `${endpoint}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
        }
      }

      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiKey) headers['x-goog-api-key'] = apiKey;

      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        signal,
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: {
            responseMimeType: 'application/json',
            temperature: 0.2,
          },
        }),
      });

      const bodyText = await res.text();
      if (!res.ok) {
        throw new Error(`Gemini API HTTP ${res.status}: ${bodyText.slice(0, 260)}`);
      }
      const data = JSON.parse(bodyText) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
      if (!text.trim()) {
        throw new Error('Gemini API 返回内容为空');
      }
      return { text, model };
    } else {
      const model = validateModelArg(settings.httpModel || 'gpt-4o-mini');
      const base = baseUrlRaw || 'https://api.openai.com/v1';
      let endpoint = base;
      if (!/\/chat\/completions$/i.test(endpoint)) {
        endpoint = /\/v1$/i.test(endpoint) ? `${endpoint}/chat/completions` : `${endpoint}/v1/chat/completions`;
      }

      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        signal,
        body: JSON.stringify({
          model,
          messages: [
            {
              role: 'system',
              content: 'You are a League of Legends draft coach. Output ONLY the requested valid JSON object.',
            },
            { role: 'user', content: prompt },
          ],
          response_format: { type: 'json_object' },
          temperature: 0.2,
        }),
      });

      const bodyText = await res.text();
      if (!res.ok) {
        throw new Error(`OpenAI-compatible API HTTP ${res.status}: ${bodyText.slice(0, 260)}`);
      }
      const data = JSON.parse(bodyText) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const text = data.choices?.[0]?.message?.content ?? '';
      if (!text.trim()) {
        throw new Error('OpenAI 兼容 API 返回内容为空');
      }
      return { text, model };
    }
  } catch (err) {
    if (didTimeout()) {
      throw new Error(`HTTP API 调用超时 (${Math.round(timeoutMs / 1000)}s)`);
    }
    if (externalSignal?.aborted) {
      throw new Error('LLM 请求已取消');
    }
    throw err;
  } finally {
    cleanup();
  }
}

const AUTH_ERROR_REGEX =
  /\b(not logged in|logged out|unauthenticated|unauthorized|401|login required|please log in|sign in|invalid[_ ]api[_ ]key|missing api key|oauth|token expired|authentication|auth required|auth failed|auth status)\b|(未登录|待登录|请先.*登录|登录已过期|无效.*api\s*key|填写 HTTP API Key)/i;

const CLAUDE_GIT_BASH_ERROR_REGEX =
  /\bgit[- ]?bash\b|git for windows|CLAUDE_CODE_GIT_BASH_PATH/i;

export function formatAuthFriendlyError(err: unknown, provider: LlmProviderType): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (provider === 'claude-cli' && CLAUDE_GIT_BASH_ERROR_REGEX.test(raw)) {
    return 'Claude Code 需要先安装 Git for Windows，安装后重试';
  }
  if (!AUTH_ERROR_REGEX.test(raw)) {
    return raw;
  }
  if (provider === 'agy-cli') {
    return '请先完成 Antigravity CLI 浏览器登录（在设置中点击“浏览器登录”或执行 agy login）';
  }
  if (provider === 'claude-cli') {
    return '请先完成 Claude CLI 浏览器登录（在设置中点击“浏览器登录”或执行 claude auth login）';
  }
  if (provider === 'codex-cli') {
    return '请先完成 Codex CLI 浏览器登录（在设置中点击“浏览器登录”或执行 codex login）';
  }
  return 'HTTP API Key 未配置或已失效，请在设置中检查 API Key';
}

export async function runAgyOneShot(
  agyPath: string,
  prompt: string,
  model: string,
  effort: EffortLevel | '',
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ text: string; model: string }> {
  const cleanModel = validateModelArg(model);
  const cleanEffort = effort ? validateEffortArg(effort) : '';
  const modelEncodesEffort = /-(low|medium|high|xhigh|max)$/i.test(cleanModel);
  const printTimeoutSec = Math.max(5, Math.min(240, Math.round(timeoutMs / 1000)));
  const args: SubprocessArg[] = [
    { value: '--disable-slash-commands' },
    { value: '--output-format' },
    { value: 'text' },
    { value: '--print-timeout' },
    { value: `${printTimeoutSec}s` },
  ];
  if (cleanModel) {
    args.push({ value: '--model' }, { value: cleanModel });
  }
  if (cleanEffort && !modelEncodesEffort) {
    args.push({ value: '--effort' }, { value: cleanEffort });
  }
  // agy.exe -p takes the prompt directly as an argument (ignores piped stdin)
  args.push({ value: '-p' }, { value: prompt });
  const { stdout } = await runCliSubprocess(agyPath, args, {
    timeoutMs,
    signal,
  });
  return { text: stdout, model: cleanModel || 'agy-default' };
}

export function getActiveModelLabel(settings: AppSettings): string {
  if (settings.provider === 'agy-cli') {
    if (settings.agyRoutingMode === 'adaptive') {
      return 'adaptive (neon-med/helium)';
    }
    return settings.agyModel.trim() || 'agy-default';
  }
  if (settings.provider === 'claude-cli') {
    if (settings.claudeRoutingMode === 'adaptive') {
      return 'adaptive (sonnet/haiku)';
    }
    return settings.claudeModel.trim() || CLAUDE_ADAPTIVE_MODELS.king;
  }
  if (settings.provider === 'codex-cli') {
    if (settings.codexRoutingMode === 'adaptive') {
      const m = settings.codexModel.trim();
      return m ? `adaptive (${m})` : 'adaptive (订阅默认)';
    }
    return settings.codexModel.trim() || 'codex-default';
  }
  return settings.httpModel.trim() || (settings.httpApiFormat === 'gemini' ? 'gemini-2.5-flash' : 'gpt-4o-mini');
}

export function prewarmAgyPool(settings: AppSettings): void {
  if (settings.provider !== 'agy-cli') return;
  const agyPath = resolveAgyPath(settings);
  if (!agyPath || !isStreamPoolSupported(agyPath)) return;
  const model =
    settings.agyRoutingMode === 'adaptive' ? ADAPTIVE_MODELS.king : settings.agyModel.trim();
  const effort = settings.agyRoutingMode === 'adaptive' ? '' : settings.agyEffort;
  agyStreamPool.prewarm({
    agyPath,
    sandboxDir: ensureSandboxDir(),
    model,
    effort,
  });
}

export function disposeAgyPool(): void {
  agyStreamPool.disposeAll();
}

async function executePromptWithProvider(
  prompt: string,
  settings: AppSettings,
  timeoutMs: number,
  signal?: AbortSignal,
  routeOverride?: AgyRouteDecision | ProviderRouteDecision,
): Promise<{ text: string; model: string; tokenUsage?: LlmTokenUsage }> {
  try {
    if (settings.provider === 'agy-cli') {
      const agyPath = resolveAgyPath(settings);
      if (!agyPath) {
        throw new Error('未检测到 agy CLI，请在设置中一键安装并登录 Antigravity CLI');
      }
      const rawModel = routeOverride ? routeOverride.model : settings.agyModel;
      const rawEffort = routeOverride ? routeOverride.effort : settings.agyEffort;
      const model = validateModelArg(rawModel);
      const effort = rawEffort ? validateEffortArg(rawEffort) : '';
      const modelEncodesEffort = /-(low|medium|high|xhigh|max)$/i.test(model);

      if (isStreamPoolSupported(agyPath)) {
        try {
          const res = await agyStreamPool.runTurn({
            agyPath,
            sandboxDir: ensureSandboxDir(),
            model,
            effort: modelEncodesEffort ? '' : effort,
            prompt,
            timeoutMs,
            signal,
          });
          return { text: res.text, model: model || 'agy-default', tokenUsage: res.usage };
        } catch (err) {
          if (signal?.aborted || !(err instanceof AgyStreamPreResponseError)) {
            throw err;
          }
          // Stream init/spawn failed before receiving a response; fall back to one-shot invocation.
        }
      }

      return await runAgyOneShot(agyPath, prompt, model, effort, timeoutMs, signal);
    }

    if (settings.provider === 'claude-cli') {
      const claudePath = resolveClaudePath(settings);
      if (!claudePath) {
        throw new Error('未检测到 claude CLI，请在设置中一键安装并完成 Claude 订阅登录');
      }
      const rawModel = routeOverride
        ? routeOverride.model
        : settings.claudeModel.trim() || CLAUDE_ADAPTIVE_MODELS.king;
      const rawEffort = routeOverride ? routeOverride.effort : settings.claudeEffort;
      const fallbackModel =
        routeOverride && 'fallbackModel' in routeOverride ? routeOverride.fallbackModel : undefined;
      const res = await claudeCliManager.runTurn({
        claudePath,
        laneKey: 'draft',
        sessionMode: 'stateless',
        model: rawModel,
        effort: rawEffort,
        fallbackModel,
        prompt,
        timeoutMs,
        signal,
      });
      return { text: res.text, model: res.model, tokenUsage: res.usage };
    }

    if (settings.provider === 'codex-cli') {
      const codexPath = resolveCodexPath(settings);
      if (!codexPath) {
        throw new Error('未检测到 codex CLI，请在设置中一键安装并完成 ChatGPT 订阅登录');
      }
      const rawModel = routeOverride ? routeOverride.model : settings.codexModel;
      const rawEffort = routeOverride ? routeOverride.effort : settings.codexEffort;
      const res = await codexCliManager.runTurn({
        codexPath,
        laneKey: 'draft',
        sessionMode: 'stateless',
        model: rawModel,
        effort: rawEffort,
        prompt,
        timeoutMs,
        signal,
      });
      return { text: res.text, model: res.model, tokenUsage: res.usage };
    }

    return await runHttpApi(prompt, settings, timeoutMs, signal);
  } catch (err) {
    if (signal?.aborted) {
      throw err instanceof Error ? err : new Error('LLM 请求已取消');
    }
    const friendly = formatAuthFriendlyError(err, settings.provider);
    const orig = err instanceof Error ? err.message : String(err);
    throw friendly !== orig ? new Error(friendly) : err;
  }
}

export async function runLlmRerank(
  draft: DraftState,
  quant: QuantAnalysisResult,
  patch: PatchSnapshot,
  settings: AppSettings,
  signal?: AbortSignal,
  routeOverride?: AgyRouteDecision | ProviderRouteDecision,
): Promise<LlmRerankResult> {
  const startedAt = Date.now();
  const topCandidates = quant.candidates.slice(0, 10);
  const allowedIds = new Set<number>(topCandidates.map((c) => c.championId));
  if (allowedIds.size === 0) {
    throw new Error('没有可供精排的候选英雄');
  }

  const route = routeOverride ?? selectAdaptiveRoute(draft, settings);
  const prompt = buildGroundedPrompt(draft, quant, patch, {
    compact: route.compact,
    userPlaybook: loadUserPlaybook(),
  });
  const timeoutSec = routeOverride
    ? routeOverride.timeoutSec
    : Math.max(5, Math.min(120, route.timeoutSec || settings.llmTimeoutSec || 30));
  const timeoutMs = Math.max(5, Math.min(120, timeoutSec)) * 1000;
  const { text, model, tokenUsage } = await executePromptWithProvider(
    prompt,
    settings,
    timeoutMs,
    signal,
    route,
  );
  const elapsedMs = Date.now() - startedAt;

  const parsed = parseLlmResponse(text, allowedIds, {
    provider: settings.provider,
    model,
    elapsedMs,
  });
  return {
    ...parsed,
    cached: false,
    tierLabel: route.tierLabel,
    ...(tokenUsage ? { tokenUsage } : {}),
  };
}

export async function testLlmConnection(
  settings: AppSettings,
): Promise<{ ok: boolean; latencyMs: number; message: string; model?: string }> {
  const startedAt = Date.now();
  const pingPrompt = 'Do not run any tools. Output ONLY this exact JSON object: {"ok":true}';
  const timeoutMs = Math.max(8, Math.min(25, settings.llmTimeoutSec || 30)) * 1000;
  const timeoutSec = Math.round(timeoutMs / 1000);

  let testRoute: ProviderRouteDecision | undefined;
  let adaptiveCliName = '';
  if (settings.provider === 'agy-cli' && settings.agyRoutingMode === 'adaptive') {
    adaptiveCliName = 'agy';
    testRoute = {
      provider: 'agy-cli',
      skip: false,
      model: ADAPTIVE_MODELS.flash,
      tierLabel: '闪电档',
      tierRank: 1,
      timeoutSec,
      compact: true,
    };
  } else if (settings.provider === 'claude-cli' && settings.claudeRoutingMode === 'adaptive') {
    adaptiveCliName = 'claude';
    testRoute = {
      provider: 'claude-cli',
      skip: false,
      model: CLAUDE_ADAPTIVE_MODELS.flash,
      effort: 'low',
      tierLabel: '闪电档',
      tierRank: 1,
      timeoutSec,
      compact: true,
    };
  } else if (settings.provider === 'codex-cli' && settings.codexRoutingMode === 'adaptive') {
    adaptiveCliName = 'codex';
    testRoute = {
      provider: 'codex-cli',
      skip: false,
      model: settings.codexModel.trim(),
      effort: 'low',
      tierLabel: '闪电档',
      tierRank: 1,
      timeoutSec,
      compact: true,
    };
  }

  try {
    const { text, model } = await executePromptWithProvider(
      pingPrompt,
      settings,
      timeoutMs,
      undefined,
      testRoute,
    );
    const latencyMs = Date.now() - startedAt;
    const cleaned = stripAnsi(text).trim();
    const okPreview = cleaned.length > 100 ? `${cleaned.slice(0, 100)}...` : cleaned;
    return {
      ok: true,
      latencyMs,
      model,
      message: adaptiveCliName
        ? `自适应就绪 (已验证 ${adaptiveCliName} CLI, ${latencyMs}ms): ${okPreview}`
        : `连接成功 (${latencyMs}ms): ${okPreview}`,
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    return {
      ok: false,
      latencyMs,
      model: getActiveModelLabel(settings),
      message: formatAuthFriendlyError(err, settings.provider),
    };
  }
}
