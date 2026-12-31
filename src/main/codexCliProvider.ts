import { ChildProcessWithoutNullStreams, execFile, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AppSettings, CliAuthState, EffortLevel, LlmTokenUsage } from '../shared/types';
import type { StreamPoolSessionMode } from './agyStreamPool';

const SANDBOX_DIR = path.join(os.tmpdir(), 'lol-bot-advisor-llm-empty');
const SAFE_MODEL_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/;
const SAFE_THREAD_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const SAFE_EFFORTS: ReadonlySet<EffortLevel> = new Set(['low', 'medium', 'high']);
const CMD_UNSAFE_CHARS_REGEX = /["%&|<>^!\r\n\0]/;
const DEFAULT_MAX_TURNS = 18;
const AUTH_CHECK_TIMEOUT_MS = 3500;

export interface CodexParsedOutput {
  text: string;
  threadId?: string;
  usage?: LlmTokenUsage;
}

export interface CodexCliRunOptions {
  codexPath: string;
  laneKey: string;
  sessionMode: StreamPoolSessionMode;
  model: string;
  effort?: EffortLevel | '';
  prompt: string;
  fallbackFullPrompt?: string;
  timeoutMs: number;
  maxTurns?: number;
  signal?: AbortSignal;
}

export interface CodexCliRunResult {
  text: string;
  model: string;
  threadId?: string;
  usage?: LlmTokenUsage;
}

interface SubprocessArg {
  value: string;
  trustedRawForCmd?: boolean;
}

interface LaneState {
  threadId?: string;
  turnCount: number;
  lastUsedAt: number;
  busy: boolean;
  busyTail: Promise<void>;
  activeAbort?: AbortController;
}

interface SubprocessResult {
  stdout: string;
  stderr: string;
  code: number | null;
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

function defaultKillTree(pid: number | undefined): void {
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

function ensureSandboxDir(dir = SANDBOX_DIR): string {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function buildSpawnInvocation(
  exePath: string,
  args: SubprocessArg[],
): { cmd: string; args: string[]; windowsVerbatimArguments: boolean } {
  const isWinCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(exePath);
  if (!isWinCmd) {
    return {
      cmd: exePath,
      args: args.map((a) => a.value),
      windowsVerbatimArguments: false,
    };
  }

  if (CMD_UNSAFE_CHARS_REGEX.test(exePath)) {
    throw new Error(`CLI 可执行文件路径包含不安全字符: ${exePath}`);
  }

  const cmdParts = [`"${exePath}"`];
  for (const arg of args) {
    if (arg.trustedRawForCmd) {
      cmdParts.push(arg.value);
      continue;
    }
    if (arg.value === '') {
      cmdParts.push('""');
      continue;
    }
    if (CMD_UNSAFE_CHARS_REGEX.test(arg.value)) {
      throw new Error('CLI 参数包含不安全字符');
    }
    cmdParts.push(/\s/.test(arg.value) ? `"${arg.value}"` : arg.value);
  }

  return {
    cmd: process.env.COMSPEC || 'cmd.exe',
    args: ['/d', '/s', '/c', `"${cmdParts.join(' ')}"`],
    windowsVerbatimArguments: true,
  };
}

function normalizeLaneKey(laneKey: string): string {
  const trimmed = laneKey.trim();
  return trimmed || 'draft';
}

function validateModel(model: string): string {
  const trimmed = model.trim();
  if (!trimmed) return '';
  if (!SAFE_MODEL_REGEX.test(trimmed)) {
    throw new Error(`模型名称包含非法字符: ${trimmed}`);
  }
  return trimmed;
}

function validateEffort(effort?: EffortLevel | ''): EffortLevel | '' {
  if (!effort) return '';
  if (!SAFE_EFFORTS.has(effort)) {
    throw new Error(`无效的 reasoning effort: ${String(effort)}`);
  }
  return effort;
}

function awaitPromiseWithAbort(promise: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(new Error('LLM 请求已取消'));
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => reject(new Error('LLM 请求已取消'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

function linkAbortSignals(
  laneController: AbortController,
  externalSignal?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  if (!externalSignal) {
    return { signal: laneController.signal, cleanup: () => {} };
  }
  const combined = new AbortController();
  const onAbort = () => combined.abort();
  if (laneController.signal.aborted || externalSignal.aborted) {
    combined.abort();
  } else {
    laneController.signal.addEventListener('abort', onAbort, { once: true });
    externalSignal.addEventListener('abort', onAbort, { once: true });
  }
  return {
    signal: combined.signal,
    cleanup: () => {
      laneController.signal.removeEventListener('abort', onAbort);
      externalSignal.removeEventListener('abort', onAbort);
    },
  };
}

function toNonNegInt(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function parseCodexUsage(rawUsage: unknown): LlmTokenUsage | undefined {
  if (!rawUsage || typeof rawUsage !== 'object' || Array.isArray(rawUsage)) {
    return undefined;
  }
  const u = rawUsage as Record<string, unknown>;
  return {
    inputTokens: toNonNegInt(u.input_tokens ?? u.inputTokens),
    outputTokens: toNonNegInt(u.output_tokens ?? u.outputTokens),
    thinkingTokens: toNonNegInt(u.reasoning_output_tokens ?? u.thinking_tokens ?? u.thinkingTokens),
    cacheReadTokens: toNonNegInt(
      u.cached_input_tokens ?? u.cache_read_input_tokens ?? u.cache_read_tokens ?? u.cacheReadTokens,
    ),
  };
}

const CODEX_AUTH_TOKEN_KEY_REGEX = /(token|key|secret|credential)/i;

function hasValidAuthTokenField(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  for (const [key, fieldVal] of Object.entries(value as Record<string, unknown>)) {
    if (typeof fieldVal === 'string') {
      if (CODEX_AUTH_TOKEN_KEY_REGEX.test(key) && fieldVal.trim().length > 0) {
        return true;
      }
      continue;
    }
    if (fieldVal && typeof fieldVal === 'object' && !Array.isArray(fieldVal)) {
      if (hasValidAuthTokenField(fieldVal)) {
        return true;
      }
    }
  }
  return false;
}

export function hasNonEmptyCodexAuthFile(authPath?: string): boolean {
  try {
    const userProfile = process.env.USERPROFILE || os.homedir();
    const resolvedPath = authPath ?? path.join(userProfile, '.codex', 'auth.json');
    if (!fs.existsSync(resolvedPath)) return false;
    const stat = fs.statSync(resolvedPath);
    if (!stat.isFile() || stat.size <= 2) return false;
    const content = fs.readFileSync(resolvedPath, 'utf8').trim();
    if (!content) return false;
    const parsed = JSON.parse(content) as unknown;
    return hasValidAuthTokenField(parsed);
  } catch {
    return false;
  }
}

export function resolveCodexPath(settings: AppSettings): string {
  const custom = settings.codexPath.trim();
  if (custom && fileExists(custom)) return custom;

  const localAppData = process.env.LOCALAPPDATA || '';
  const userProfile = process.env.USERPROFILE || os.homedir();
  const appData = process.env.APPDATA || '';

  const known = [
    ...(localAppData
      ? [
          path.join(localAppData, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe'),
          path.join(localAppData, 'Microsoft', 'WinGet', 'Links', 'codex.exe'),
          path.join(localAppData, 'Microsoft', 'WinGet', 'Links', 'codex.cmd'),
        ]
      : []),
    path.join(userProfile, '.local', 'bin', 'codex.exe'),
    path.join(userProfile, '.cargo', 'bin', 'codex.exe'),
    ...(appData
      ? [
          path.join(appData, 'npm', 'codex.cmd'),
          path.join(appData, 'npm', 'codex.exe'),
        ]
      : []),
  ];
  for (const candidate of known) {
    if (fileExists(candidate)) return candidate;
  }

  return findInPath('codex', process.platform === 'win32' ? ['.cmd', '.exe', '.bat'] : ['']);
}

export async function checkCodexAuthStatus(codexPath: string): Promise<CliAuthState> {
  if (!codexPath) return 'unknown';
  try {
    const inv = buildSpawnInvocation(codexPath, [
      { value: 'login' },
      { value: 'status' },
    ]);
    const result = await new Promise<SubprocessResult>((resolve, reject) => {
      const child = spawn(inv.cmd, inv.args, {
        cwd: ensureSandboxDir(),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        windowsVerbatimArguments: inv.windowsVerbatimArguments,
      });

      let stdout = '';
      let stderr = '';
      let settled = false;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        defaultKillTree(child.pid);
        reject(new Error('timeout'));
      }, AUTH_CHECK_TIMEOUT_MS);

      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        stdout = (stdout + chunk).slice(0, 64 * 1024);
      });
      child.stderr.on('data', (chunk: string) => {
        stderr = (stderr + chunk).slice(0, 64 * 1024);
      });
      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      });
      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ stdout, stderr, code });
      });
    });

    const lower = stripAnsi(`${result.stdout}\n${result.stderr}`).trim().toLowerCase();
    if (/\b(not logged in|unauthenticated|logged out|no login|login required)\b/i.test(lower)) {
      return 'unauthenticated';
    }
    if (
      result.code === 0 &&
      /\b(logged in|authenticated|chatgpt|api key)\b/i.test(lower)
    ) {
      return 'authenticated';
    }
    if (hasNonEmptyCodexAuthFile()) {
      return 'authenticated';
    }
    return result.code !== 0 ? 'unauthenticated' : 'unknown';
  } catch {
    return hasNonEmptyCodexAuthFile() ? 'authenticated' : 'unknown';
  }
}

export function parseCodexJsonlOutput(raw: string): CodexParsedOutput {
  const cleaned = stripAnsi(raw).trim();
  if (!cleaned) {
    return { text: '' };
  }

  let sawCodexEvent = false;
  let threadId: string | undefined;
  let lastAgentText = '';
  let usage: LlmTokenUsage | undefined;

  for (const rawLine of cleaned.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('{') || !line.endsWith('}')) continue;

    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
    const obj = parsed as Record<string, unknown>;
    const type = typeof obj.type === 'string' ? obj.type : '';

    if (type === 'thread.started') {
      sawCodexEvent = true;
      const rawId = typeof obj.thread_id === 'string' ? obj.thread_id.trim() : '';
      if (rawId && SAFE_THREAD_ID_REGEX.test(rawId)) {
        threadId = rawId;
      }
      continue;
    }

    if (type === 'item.completed') {
      sawCodexEvent = true;
      const item = obj.item;
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        const rec = item as Record<string, unknown>;
        if (rec.type === 'agent_message' && typeof rec.text === 'string' && rec.text.trim()) {
          lastAgentText = rec.text;
        }
      }
      continue;
    }

    if (type === 'turn.completed') {
      sawCodexEvent = true;
      const parsedUsage = parseCodexUsage(obj.usage);
      if (parsedUsage) {
        usage = parsedUsage;
      }
      continue;
    }

    if (type === 'turn.started' || type === 'item.started' || type === 'turn.failed' || type === 'error') {
      sawCodexEvent = true;
    }
  }

  if (!sawCodexEvent) {
    return { text: cleaned };
  }

  const out: CodexParsedOutput = { text: lastAgentText.trim() };
  if (threadId) out.threadId = threadId;
  if (usage) out.usage = usage;
  return out;
}

export function buildCodexCliArgs(params: {
  model: string;
  effort?: EffortLevel | '';
  ephemeral: boolean;
  resumeThreadId?: string;
}): SubprocessArg[] {
  const args: SubprocessArg[] = [{ value: 'exec' }];
  if (!params.resumeThreadId && params.ephemeral) {
    args.push({ value: '--ephemeral' });
  }
  args.push({ value: '--skip-git-repo-check' }, { value: '--json' });

  if (params.model) {
    args.push({ value: '-m' }, { value: params.model });
  }
  if (params.effort) {
    args.push(
      { value: '-c' },
      { value: `model_reasoning_effort="${params.effort}"`, trustedRawForCmd: true },
    );
  }
  if (params.resumeThreadId) {
    args.push({ value: 'resume' }, { value: params.resumeThreadId });
  }
  args.push({ value: '-' });
  return args;
}

export class CodexCliSessionManager {
  private lanes = new Map<string, LaneState>();
  private readonly spawnFn: typeof spawn;
  private readonly killTreeFn: (pid: number | undefined) => void;
  private readonly sandboxDir: string;
  private readonly defaultMaxTurns: number;

  constructor(deps?: {
    spawnFn?: typeof spawn;
    killTreeFn?: (pid: number | undefined) => void;
    sandboxDir?: string;
    maxTurns?: number;
  }) {
    this.spawnFn = deps?.spawnFn ?? spawn;
    this.killTreeFn = deps?.killTreeFn ?? defaultKillTree;
    this.sandboxDir = deps?.sandboxDir ?? SANDBOX_DIR;
    this.defaultMaxTurns = deps?.maxTurns ?? DEFAULT_MAX_TURNS;
  }

  private getOrCreateLane(laneKey: string): LaneState {
    let lane = this.lanes.get(laneKey);
    if (!lane) {
      lane = {
        turnCount: 0,
        lastUsedAt: Date.now(),
        busy: false,
        busyTail: Promise.resolve(),
      };
      this.lanes.set(laneKey, lane);
    }
    return lane;
  }

  private runSubprocess(
    codexPath: string,
    args: SubprocessArg[],
    stdinText: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<SubprocessResult> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error('LLM 请求已取消'));
        return;
      }

      let inv: { cmd: string; args: string[]; windowsVerbatimArguments: boolean };
      try {
        inv = buildSpawnInvocation(codexPath, args);
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }

      let child: ChildProcessWithoutNullStreams;
      try {
        child = this.spawnFn(inv.cmd, inv.args, {
          cwd: ensureSandboxDir(this.sandboxDir),
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
          windowsVerbatimArguments: inv.windowsVerbatimArguments,
        }) as ChildProcessWithoutNullStreams;
      } catch (err) {
        reject(new Error(`无法启动 Codex CLI: ${err instanceof Error ? err.message : String(err)}`));
        return;
      }

      let stdout = '';
      let stderr = '';
      let settled = false;

      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };

      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        this.killTreeFn(child.pid);
        reject(err);
      };

      const onAbort = () => fail(new Error('LLM 请求已取消'));
      const timer = setTimeout(() => {
        fail(new Error(`Codex CLI 调用超时 (${Math.round(timeoutMs / 1000)}s)`));
      }, timeoutMs);

      signal?.addEventListener('abort', onAbort, { once: true });

      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        stdout += chunk;
        if (stdout.length > 2 * 1024 * 1024) {
          fail(new Error('Codex CLI 输出超出大小限制'));
        }
      });
      child.stderr.on('data', (chunk: string) => {
        stderr += chunk;
      });
      child.on('error', (err) => {
        fail(new Error(`无法启动 Codex CLI: ${err.message}`));
      });
      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve({ stdout, stderr, code });
      });

      child.stdin.on('error', () => {
        // Ignore EPIPE when child exits before consuming stdin
      });
      child.stdin.write(stdinText, 'utf8');
      child.stdin.end();
    });
  }

  private async invoke(params: {
    codexPath: string;
    model: string;
    effort: EffortLevel | '';
    ephemeral: boolean;
    resumeThreadId?: string;
    prompt: string;
    timeoutMs: number;
    signal?: AbortSignal;
  }): Promise<CodexParsedOutput> {
    const args = buildCodexCliArgs({
      model: params.model,
      effort: params.effort,
      ephemeral: params.ephemeral,
      resumeThreadId: params.resumeThreadId,
    });
    const res = await this.runSubprocess(
      params.codexPath,
      args,
      params.prompt,
      params.timeoutMs,
      params.signal,
    );
    if (params.signal?.aborted) {
      throw new Error('LLM 请求已取消');
    }
    if (res.code !== 0) {
      const detail = stripAnsi(res.stderr || res.stdout).trim().slice(0, 400);
      throw new Error(`Codex CLI 退出码 ${res.code ?? 'unknown'}${detail ? `: ${detail}` : ''}`);
    }
    return parseCodexJsonlOutput(res.stdout);
  }

  async runTurn(opts: CodexCliRunOptions): Promise<CodexCliRunResult> {
    const laneKey = normalizeLaneKey(opts.laneKey);
    const model = validateModel(opts.model);
    const effort = validateEffort(opts.effort);
    const maxTurns =
      typeof opts.maxTurns === 'number' && opts.maxTurns > 0
        ? Math.floor(opts.maxTurns)
        : this.defaultMaxTurns;

    if (opts.signal?.aborted) {
      throw new Error('LLM 请求已取消');
    }

    if (opts.sessionMode === 'stateless') {
      const parsed = await this.invoke({
        codexPath: opts.codexPath,
        model,
        effort,
        ephemeral: true,
        prompt: opts.prompt,
        timeoutMs: opts.timeoutMs,
        signal: opts.signal,
      });
      return {
        text: parsed.text,
        model: model || 'codex-default',
        threadId: parsed.threadId,
        usage: parsed.usage,
      };
    }

    const lane = this.getOrCreateLane(laneKey);
    while (lane.busy) {
      await awaitPromiseWithAbort(lane.busyTail, opts.signal);
    }

    let releaseBusy!: () => void;
    lane.busy = true;
    lane.lastUsedAt = Date.now();
    lane.busyTail = new Promise<void>((res) => {
      releaseBusy = res;
    });
    const laneController = new AbortController();
    lane.activeAbort = laneController;
    const { signal, cleanup } = linkAbortSignals(laneController, opts.signal);

    try {
      if (lane.turnCount >= maxTurns) {
        lane.threadId = undefined;
        lane.turnCount = 0;
      }

      const activeThreadId = lane.threadId;
      let parsed: CodexParsedOutput;
      let resumed = false;

      if (activeThreadId) {
        try {
          parsed = await this.invoke({
            codexPath: opts.codexPath,
            model,
            effort,
            ephemeral: false,
            resumeThreadId: activeThreadId,
            prompt: opts.prompt,
            timeoutMs: opts.timeoutMs,
            signal,
          });
          resumed = true;
        } catch {
          if (signal.aborted) {
            throw new Error('LLM 请求已取消');
          }
          // Resume failed — clear threadId and start a fresh stateful thread with full prompt if provided.
          lane.threadId = undefined;
          lane.turnCount = 0;
          parsed = await this.invoke({
            codexPath: opts.codexPath,
            model,
            effort,
            ephemeral: false,
            prompt: opts.fallbackFullPrompt ?? opts.prompt,
            timeoutMs: opts.timeoutMs,
            signal,
          });
        }
      } else {
        parsed = await this.invoke({
          codexPath: opts.codexPath,
          model,
          effort,
          ephemeral: false,
          prompt: opts.prompt,
          timeoutMs: opts.timeoutMs,
          signal,
        });
      }

      if (parsed.threadId) {
        lane.threadId = parsed.threadId;
      }
      lane.turnCount = resumed ? lane.turnCount + 1 : 1;
      lane.lastUsedAt = Date.now();

      return {
        text: parsed.text,
        model: model || 'codex-default',
        threadId: parsed.threadId ?? lane.threadId,
        usage: parsed.usage,
      };
    } finally {
      cleanup();
      if (lane.activeAbort === laneController) {
        lane.activeAbort = undefined;
      }
      lane.busy = false;
      releaseBusy();
    }
  }

  retireLane(laneKey: string): void {
    const key = normalizeLaneKey(laneKey);
    const lane = this.lanes.get(key);
    if (!lane) return;
    lane.activeAbort?.abort();
    this.lanes.delete(key);
  }

  getLaneTurnCount(laneKey: string): number {
    return this.lanes.get(normalizeLaneKey(laneKey))?.turnCount ?? 0;
  }

  isLaneBusy(laneKey: string): boolean {
    return this.lanes.get(normalizeLaneKey(laneKey))?.busy ?? false;
  }

  disposeAll(): void {
    for (const lane of this.lanes.values()) {
      lane.activeAbort?.abort();
    }
    this.lanes.clear();
  }
}

export const codexCliManager = new CodexCliSessionManager();
