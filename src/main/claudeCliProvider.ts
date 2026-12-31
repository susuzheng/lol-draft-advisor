import { ChildProcessWithoutNullStreams, execFile, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AppSettings, CliAuthState, EffortLevel, LlmTokenUsage } from '../shared/types';
import type { StreamPoolSessionMode } from './agyStreamPool';

const SANDBOX_DIR = path.join(os.tmpdir(), 'lol-bot-advisor-llm-empty');
const SAFE_MODEL_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/;
const SAFE_SESSION_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const SAFE_EFFORTS: ReadonlySet<EffortLevel> = new Set(['low', 'medium', 'high']);
const CMD_UNSAFE_CHARS_REGEX = /["%&|<>^!\r\n\0]/;
const DEFAULT_MAX_TURNS = 18;
const AUTH_CHECK_TIMEOUT_MS = 3500;
const MODEL_UNAVAILABLE_REGEX =
  /(model.{0,40}(not found|unavailable|not available|does not exist|unsupported|invalid|access|permission|entitle|tier|subscription))|(not available on your plan)|(upgrade.{0,20}(plan|tier))|(cannot use.{0,20}model)|(unknown model)/i;

type OptionalClaudeFlag = '--effort' | '--tools' | '--disable-slash-commands';

export interface ClaudeParsedOutput {
  text: string;
  sessionId?: string;
  usage?: LlmTokenUsage;
  isError?: boolean;
}

export interface ClaudeCliRunOptions {
  claudePath: string;
  laneKey: string;
  sessionMode: StreamPoolSessionMode;
  model: string;
  effort?: EffortLevel | '';
  fallbackModel?: string;
  prompt: string;
  fallbackFullPrompt?: string;
  timeoutMs: number;
  maxTurns?: number;
  signal?: AbortSignal;
}

export interface ClaudeCliRunResult {
  text: string;
  model: string;
  sessionId?: string;
  usage?: LlmTokenUsage;
}

interface LaneState {
  sessionId?: string;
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
  args: string[],
): { cmd: string; args: string[]; windowsVerbatimArguments: boolean } {
  const isWinCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(exePath);
  if (!isWinCmd) {
    return { cmd: exePath, args, windowsVerbatimArguments: false };
  }

  if (CMD_UNSAFE_CHARS_REGEX.test(exePath)) {
    throw new Error(`CLI 可执行文件路径包含不安全字符: ${exePath}`);
  }

  const cmdParts = [`"${exePath}"`];
  for (const value of args) {
    if (value === '') {
      cmdParts.push('""');
      continue;
    }
    if (CMD_UNSAFE_CHARS_REGEX.test(value)) {
      throw new Error('CLI 参数包含不安全字符');
    }
    cmdParts.push(/\s/.test(value) ? `"${value}"` : value);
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
    throw new Error(`无效的 effort 参数: ${String(effort)}`);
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

function detectUnknownOptionalFlag(stderr: string): OptionalClaudeFlag | null {
  const cleaned = stripAnsi(stderr);
  if (!/(unknown|unrecognized|unsupported)\s+(option|flag|argument)/i.test(cleaned)) {
    return null;
  }
  if (/--disable-slash-commands\b/i.test(cleaned)) return '--disable-slash-commands';
  if (/--tools\b/i.test(cleaned)) return '--tools';
  if (/--effort\b/i.test(cleaned)) return '--effort';
  return null;
}

function isModelUnavailableError(message: string): boolean {
  return MODEL_UNAVAILABLE_REGEX.test(stripAnsi(message));
}

function toNonNegInt(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function parseUsage(rawUsage: unknown): LlmTokenUsage | undefined {
  if (!rawUsage || typeof rawUsage !== 'object' || Array.isArray(rawUsage)) {
    return undefined;
  }
  const u = rawUsage as Record<string, unknown>;
  return {
    inputTokens: toNonNegInt(u.input_tokens ?? u.inputTokens),
    outputTokens: toNonNegInt(u.output_tokens ?? u.outputTokens),
    thinkingTokens: toNonNegInt(u.thinking_tokens ?? u.thinkingTokens),
    cacheReadTokens: toNonNegInt(
      u.cache_read_input_tokens ?? u.cache_read_tokens ?? u.cacheReadTokens,
    ),
  };
}

export function resolveClaudePath(settings: AppSettings): string {
  const custom = settings.claudePath.trim();
  if (custom && fileExists(custom)) return custom;

  const userProfile = process.env.USERPROFILE || os.homedir();
  const localAppData = process.env.LOCALAPPDATA || '';
  const appData = process.env.APPDATA || '';

  const known = [
    path.join(userProfile, '.local', 'bin', 'claude.exe'),
    path.join(userProfile, '.cargo', 'bin', 'claude.exe'),
    ...(localAppData
      ? [
          path.join(localAppData, 'Programs', 'claude', 'claude.exe'),
          path.join(localAppData, 'Programs', 'claude-code', 'claude.exe'),
          path.join(localAppData, 'claude', 'claude.exe'),
          path.join(localAppData, 'Microsoft', 'WinGet', 'Links', 'claude.exe'),
          path.join(localAppData, 'Microsoft', 'WinGet', 'Links', 'claude.cmd'),
        ]
      : []),
    ...(appData
      ? [
          path.join(appData, 'npm', 'claude.cmd'),
          path.join(appData, 'npm', 'claude.exe'),
        ]
      : []),
  ];
  for (const candidate of known) {
    if (fileExists(candidate)) return candidate;
  }

  return findInPath('claude', process.platform === 'win32' ? ['.exe', '.cmd', '.bat'] : ['']);
}

export async function checkClaudeAuthStatus(claudePath: string): Promise<CliAuthState> {
  if (!claudePath) return 'unknown';
  try {
    const inv = buildSpawnInvocation(claudePath, ['auth', 'status']);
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

    const combined = stripAnsi(`${result.stdout}\n${result.stderr}`).trim();
    const lower = combined.toLowerCase();

    try {
      const parsed = JSON.parse(stripAnsi(result.stdout).trim()) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object') {
        if (parsed.loggedIn === true || parsed.authenticated === true) return 'authenticated';
        if (parsed.loggedIn === false || parsed.authenticated === false) return 'unauthenticated';
      }
    } catch {
      // Non-JSON text output
    }

    if (
      /"?loggedIn"?\s*:\s*true/i.test(combined) ||
      (result.code === 0 &&
        /\b(authenticated|logged in)\b/i.test(lower) &&
        !/\b(not logged in|unauthenticated|logged out)\b/i.test(lower))
    ) {
      return 'authenticated';
    }
    if (
      /\b(not logged in|unauthenticated|logged out|login required|please log in)\b/i.test(lower) ||
      result.code !== 0
    ) {
      return 'unauthenticated';
    }
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

export function parseClaudeJsonOutput(raw: string): ClaudeParsedOutput {
  const cleaned = stripAnsi(raw).trim();
  if (!cleaned) {
    return { text: '' };
  }

  const candidates: string[] = [cleaned];
  const lines = cleaned.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].startsWith('{') && lines[i].endsWith('}')) {
      candidates.push(lines[i]);
    }
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      const obj = parsed as Record<string, unknown>;
      const isClaudeEnvelope =
        'result' in obj ||
        'session_id' in obj ||
        'is_error' in obj ||
        (obj.type === 'result' && 'usage' in obj);
      if (!isClaudeEnvelope) continue;

      const text =
        typeof obj.result === 'string'
          ? obj.result
          : typeof obj.content === 'string'
            ? obj.content
            : '';
      const rawSessionId = typeof obj.session_id === 'string' ? obj.session_id.trim() : '';
      const sessionId =
        rawSessionId && SAFE_SESSION_ID_REGEX.test(rawSessionId) ? rawSessionId : undefined;
      const usage = parseUsage(obj.usage);
      const isError = obj.is_error === true;

      const out: ClaudeParsedOutput = { text };
      if (sessionId) out.sessionId = sessionId;
      if (usage) out.usage = usage;
      if (isError) out.isError = true;
      return out;
    } catch {
      // Not valid JSON, fall through
    }
  }

  return { text: cleaned };
}

export function buildClaudeCliArgs(params: {
  model: string;
  effort?: EffortLevel | '';
  sessionMode: StreamPoolSessionMode;
  resumeSessionId?: string;
  unsupportedFlags?: ReadonlySet<OptionalClaudeFlag>;
}): string[] {
  const unsupported = params.unsupportedFlags;
  const args: string[] = ['-p', '--output-format', 'json'];

  if (!unsupported?.has('--tools')) {
    args.push('--tools', '');
  }
  if (!unsupported?.has('--disable-slash-commands')) {
    args.push('--disable-slash-commands');
  }

  if (params.sessionMode === 'stateless') {
    args.push('--no-session-persistence');
  } else if (params.resumeSessionId) {
    args.push('--resume', params.resumeSessionId);
  }

  if (params.model) {
    args.push('--model', params.model);
  }
  if (params.effort && !unsupported?.has('--effort')) {
    args.push('--effort', params.effort);
  }

  return args;
}

export class ClaudeCliSessionManager {
  private lanes = new Map<string, LaneState>();
  private unsupportedFlagsByPath = new Map<string, Set<OptionalClaudeFlag>>();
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

  private getUnsupportedFlags(claudePath: string): Set<OptionalClaudeFlag> {
    let set = this.unsupportedFlagsByPath.get(claudePath);
    if (!set) {
      set = new Set<OptionalClaudeFlag>();
      this.unsupportedFlagsByPath.set(claudePath, set);
    }
    return set;
  }

  private runSubprocess(
    claudePath: string,
    args: string[],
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
        inv = buildSpawnInvocation(claudePath, args);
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
        reject(new Error(`无法启动 Claude CLI: ${err instanceof Error ? err.message : String(err)}`));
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
        fail(new Error(`Claude CLI 调用超时 (${Math.round(timeoutMs / 1000)}s)`));
      }, timeoutMs);

      signal?.addEventListener('abort', onAbort, { once: true });

      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        stdout += chunk;
        if (stdout.length > 2 * 1024 * 1024) {
          fail(new Error('Claude CLI 输出超出大小限制'));
        }
      });
      child.stderr.on('data', (chunk: string) => {
        stderr += chunk;
      });
      child.on('error', (err) => {
        fail(new Error(`无法启动 Claude CLI: ${err.message}`));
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

  private async invokeWithCompatAndFallback(params: {
    claudePath: string;
    model: string;
    effort: EffortLevel | '';
    fallbackModel: string;
    sessionMode: StreamPoolSessionMode;
    resumeSessionId?: string;
    prompt: string;
    timeoutMs: number;
    signal?: AbortSignal;
  }): Promise<{ parsed: ClaudeParsedOutput; usedModel: string; resumed: boolean }> {
    const unsupported = this.getUnsupportedFlags(params.claudePath);
    let currentModel = params.model;
    let triedFallbackModel = false;
    let strippedCount = 0;

    while (true) {
      const args = buildClaudeCliArgs({
        model: currentModel,
        effort: params.effort,
        sessionMode: params.sessionMode,
        resumeSessionId: params.resumeSessionId,
        unsupportedFlags: unsupported,
      });

      const res = await this.runSubprocess(
        params.claudePath,
        args,
        params.prompt,
        params.timeoutMs,
        params.signal,
      );

      if (params.signal?.aborted) {
        throw new Error('LLM 请求已取消');
      }

      if (res.code !== 0) {
        const unknownFlag = detectUnknownOptionalFlag(res.stderr);
        if (unknownFlag && !unsupported.has(unknownFlag) && strippedCount < 3) {
          unsupported.add(unknownFlag);
          strippedCount++;
          continue;
        }

        const detail = stripAnsi(res.stderr || res.stdout).trim().slice(0, 400);
        if (
          !triedFallbackModel &&
          params.fallbackModel &&
          params.fallbackModel !== currentModel &&
          isModelUnavailableError(detail)
        ) {
          currentModel = params.fallbackModel;
          triedFallbackModel = true;
          continue;
        }

        throw new Error(`Claude CLI 退出码 ${res.code ?? 'unknown'}${detail ? `: ${detail}` : ''}`);
      }

      const parsed = parseClaudeJsonOutput(res.stdout);
      if (parsed.isError) {
        const detail = stripAnsi(parsed.text || res.stderr).trim().slice(0, 400);
        if (
          !triedFallbackModel &&
          params.fallbackModel &&
          params.fallbackModel !== currentModel &&
          isModelUnavailableError(detail)
        ) {
          currentModel = params.fallbackModel;
          triedFallbackModel = true;
          continue;
        }
        throw new Error(`Claude CLI 返回错误${detail ? `: ${detail}` : ''}`);
      }

      return {
        parsed,
        usedModel: currentModel || 'claude-default',
        resumed: Boolean(params.resumeSessionId),
      };
    }
  }

  async runTurn(opts: ClaudeCliRunOptions): Promise<ClaudeCliRunResult> {
    const laneKey = normalizeLaneKey(opts.laneKey);
    const model = validateModel(opts.model);
    const effort = validateEffort(opts.effort);
    const fallbackModel = opts.fallbackModel ? validateModel(opts.fallbackModel) : '';
    const maxTurns =
      typeof opts.maxTurns === 'number' && opts.maxTurns > 0
        ? Math.floor(opts.maxTurns)
        : this.defaultMaxTurns;

    if (opts.signal?.aborted) {
      throw new Error('LLM 请求已取消');
    }

    if (opts.sessionMode === 'stateless') {
      const { parsed, usedModel } = await this.invokeWithCompatAndFallback({
        claudePath: opts.claudePath,
        model,
        effort,
        fallbackModel,
        sessionMode: 'stateless',
        prompt: opts.prompt,
        timeoutMs: opts.timeoutMs,
        signal: opts.signal,
      });
      return {
        text: parsed.text,
        model: usedModel,
        sessionId: parsed.sessionId,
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
        lane.sessionId = undefined;
        lane.turnCount = 0;
      }

      const activeSessionId = lane.sessionId;
      let outcome: { parsed: ClaudeParsedOutput; usedModel: string; resumed: boolean };

      if (activeSessionId) {
        try {
          outcome = await this.invokeWithCompatAndFallback({
            claudePath: opts.claudePath,
            model,
            effort,
            fallbackModel,
            sessionMode: 'stateful',
            resumeSessionId: activeSessionId,
            prompt: opts.prompt,
            timeoutMs: opts.timeoutMs,
            signal,
          });
        } catch (err) {
          if (signal.aborted) {
            throw new Error('LLM 请求已取消');
          }
          // Resume failed — clear stored sessionId and retry once fresh with full prompt if provided.
          lane.sessionId = undefined;
          lane.turnCount = 0;
          outcome = await this.invokeWithCompatAndFallback({
            claudePath: opts.claudePath,
            model,
            effort,
            fallbackModel,
            sessionMode: 'stateful',
            prompt: opts.fallbackFullPrompt ?? opts.prompt,
            timeoutMs: opts.timeoutMs,
            signal,
          });
        }
      } else {
        outcome = await this.invokeWithCompatAndFallback({
          claudePath: opts.claudePath,
          model,
          effort,
          fallbackModel,
          sessionMode: 'stateful',
          prompt: opts.prompt,
          timeoutMs: opts.timeoutMs,
          signal,
        });
      }

      if (outcome.parsed.sessionId) {
        lane.sessionId = outcome.parsed.sessionId;
      }
      lane.turnCount = outcome.resumed ? lane.turnCount + 1 : 1;
      lane.lastUsedAt = Date.now();

      return {
        text: outcome.parsed.text,
        model: outcome.usedModel,
        sessionId: outcome.parsed.sessionId ?? lane.sessionId,
        usage: outcome.parsed.usage,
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

export const claudeCliManager = new ClaudeCliSessionManager();
