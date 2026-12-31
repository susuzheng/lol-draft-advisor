import { ChildProcessWithoutNullStreams, execFile, spawn } from 'child_process';
import { EffortLevel, LlmTokenUsage } from '../shared/types';

const MAX_WORKERS = 4;
const MAX_TURNS_PER_WORKER = 5;
const IDLE_TTL_MS = 180_000;
const INIT_TIMEOUT_MS = 15_000;
const MODEL_ENCODES_EFFORT_REGEX = /-(low|medium|high|xhigh|max)$/i;
const DEFAULT_LANE_KEY = 'draft';

export type StreamPoolSessionMode = 'stateless' | 'stateful';

export interface StreamPoolSpawnOptions {
  agyPath: string;
  sandboxDir: string;
  model: string;
  effort?: EffortLevel | '';
  laneKey?: string;
  sessionMode?: StreamPoolSessionMode;
  maxTurns?: number;
  idleTtlMs?: number;
}

export interface StreamPoolRunOptions extends StreamPoolSpawnOptions {
  prompt: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface StreamPoolTurnResult {
  text: string;
  usage: LlmTokenUsage;
}

export class AgyStreamPreResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AgyStreamPreResponseError';
  }
}

interface RawStreamUsage {
  input_tokens?: number;
  output_tokens?: number;
  thinking_tokens?: number;
  cache_read_tokens?: number;
}

interface StreamJsonEvent {
  event?: string;
  result?: {
    status?: string;
    response?: string;
    error?: string;
    usage?: RawStreamUsage;
  };
}

interface PendingTurn {
  resolve: (res: StreamPoolTurnResult) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  onAbort?: () => void;
  signal?: AbortSignal;
}

interface WorkerEntry {
  key: string;
  laneKey: string;
  sessionMode: StreamPoolSessionMode;
  maxTurns: number;
  idleTtlMs: number;
  child: ChildProcessWithoutNullStreams;
  ready: boolean;
  readyPromise: Promise<void>;
  resolveReady: () => void;
  rejectReady: (err: Error) => void;
  initTimer: ReturnType<typeof setTimeout> | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
  busy: boolean;
  dead: boolean;
  turnCount: number;
  lastUsedAt: number;
  prevCumOut: number;
  prevCumThink: number;
  prevCumCacheRead: number;
  stdoutBuf: string;
  stderrBuf: string;
  pendingTurn: PendingTurn | null;
  busyTail: Promise<void>;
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

export function buildStreamArgs(model: string, effort?: EffortLevel | ''): string[] {
  const args = [
    '--disable-slash-commands',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
  ];
  if (model) {
    args.push('--model', model);
  }
  if (effort && !MODEL_ENCODES_EFFORT_REGEX.test(model)) {
    args.push('--effort', effort);
  }
  args.push('-p', '');
  return args;
}

export function computeTurnUsageDelta(
  raw: RawStreamUsage | undefined,
  prevCumOut: number,
  prevCumThink: number,
  prevCumCacheRead = 0,
): {
  delta: LlmTokenUsage;
  nextCumOut: number;
  nextCumThink: number;
  nextCumCacheRead: number;
} {
  const inputTokens = Math.max(0, Number(raw?.input_tokens ?? 0) || 0);
  const cumCacheRead = Math.max(0, Number(raw?.cache_read_tokens ?? 0) || 0);
  const cumOut = Math.max(0, Number(raw?.output_tokens ?? 0) || 0);
  const cumThink = Math.max(0, Number(raw?.thinking_tokens ?? 0) || 0);

  return {
    delta: {
      inputTokens,
      outputTokens: Math.max(0, cumOut - prevCumOut),
      thinkingTokens: Math.max(0, cumThink - prevCumThink),
      cacheReadTokens: Math.max(0, cumCacheRead - prevCumCacheRead),
    },
    nextCumOut: Math.max(prevCumOut, cumOut),
    nextCumThink: Math.max(prevCumThink, cumThink),
    nextCumCacheRead: Math.max(prevCumCacheRead, cumCacheRead),
  };
}

export function isStreamPoolSupported(agyPath: string): boolean {
  if (!agyPath) return false;
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(agyPath)) return false;
  return true;
}

function normalizeLaneKey(laneKey?: string): string {
  const trimmed = (laneKey ?? '').trim();
  return trimmed || DEFAULT_LANE_KEY;
}

function isProtectedMatchCoachLane(laneKey: string): boolean {
  return laneKey.startsWith('match-coach:');
}

function awaitPromiseWithAbort(promise: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(new Error('LLM 请求已取消'));
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      reject(new Error('LLM 请求已取消'));
    };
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

export class AgyStreamPool {
  private workers = new Map<string, WorkerEntry>();
  private readonly spawnFn: typeof spawn;
  private readonly killTreeFn: (pid: number | undefined) => void;
  private readonly maxWorkers: number;
  private readonly maxTurnsPerWorker: number;
  private readonly idleTtlMs: number;
  private readonly initTimeoutMs: number;

  constructor(deps?: {
    spawnFn?: typeof spawn;
    killTreeFn?: (pid: number | undefined) => void;
    maxWorkers?: number;
    maxTurnsPerWorker?: number;
    idleTtlMs?: number;
    initTimeoutMs?: number;
  }) {
    this.spawnFn = deps?.spawnFn ?? spawn;
    this.killTreeFn = deps?.killTreeFn ?? defaultKillTree;
    this.maxWorkers = deps?.maxWorkers ?? MAX_WORKERS;
    this.maxTurnsPerWorker = deps?.maxTurnsPerWorker ?? MAX_TURNS_PER_WORKER;
    this.idleTtlMs = deps?.idleTtlMs ?? IDLE_TTL_MS;
    this.initTimeoutMs = deps?.initTimeoutMs ?? INIT_TIMEOUT_MS;
  }

  private workerKey(opts: StreamPoolSpawnOptions): string {
    const lane = normalizeLaneKey(opts.laneKey);
    const model = opts.model.trim();
    const effort = model && MODEL_ENCODES_EFFORT_REGEX.test(model) ? '' : (opts.effort ?? '');
    return `${lane}|${opts.agyPath}|${model}|${effort}`;
  }

  private clearIdleTimer(entry: WorkerEntry): void {
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
  }

  private scheduleIdleTimer(entry: WorkerEntry): void {
    this.clearIdleTimer(entry);
    if (entry.dead || entry.busy) return;
    entry.idleTimer = setTimeout(() => {
      if (!entry.busy && !entry.dead) {
        this.retireWorker(entry, new Error('Worker idle TTL expired'));
      }
    }, entry.idleTtlMs);
    if (typeof entry.idleTimer.unref === 'function') {
      entry.idleTimer.unref();
    }
  }

  private retireWorker(entry: WorkerEntry, reason: Error): void {
    if (entry.dead) return;
    entry.dead = true;
    entry.busy = false;
    this.clearIdleTimer(entry);
    if (entry.initTimer) {
      clearTimeout(entry.initTimer);
      entry.initTimer = null;
    }
    if (this.workers.get(entry.key) === entry) {
      this.workers.delete(entry.key);
    }
    if (!entry.ready) {
      entry.rejectReady(
        reason instanceof AgyStreamPreResponseError
          ? reason
          : new AgyStreamPreResponseError(reason.message),
      );
    }
    if (entry.pendingTurn) {
      const pending = entry.pendingTurn;
      entry.pendingTurn = null;
      clearTimeout(pending.timer);
      if (pending.onAbort && pending.signal) {
        pending.signal.removeEventListener('abort', pending.onAbort);
      }
      pending.reject(reason);
    }
    try {
      entry.child.stdin.end();
    } catch {
      // Ignore
    }
    this.killTreeFn(entry.child.pid);
  }

  private evictLruIdleIfNeeded(): void {
    if (this.workers.size < this.maxWorkers) return;
    // Prefer evicting idle non-match-coach workers first so an active match's prefix cache survives
    let oldestNonMatch: WorkerEntry | null = null;
    let oldestAny: WorkerEntry | null = null;
    for (const entry of this.workers.values()) {
      if (entry.busy || entry.dead) continue;
      if (!oldestAny || entry.lastUsedAt < oldestAny.lastUsedAt) {
        oldestAny = entry;
      }
      if (!isProtectedMatchCoachLane(entry.laneKey)) {
        if (!oldestNonMatch || entry.lastUsedAt < oldestNonMatch.lastUsedAt) {
          oldestNonMatch = entry;
        }
      }
    }
    const victim = oldestNonMatch ?? oldestAny;
    if (victim) {
      this.retireWorker(victim, new Error('Evicted LRU idle worker'));
    }
  }

  private spawnWorker(opts: StreamPoolSpawnOptions, key: string): WorkerEntry {
    const laneKey = normalizeLaneKey(opts.laneKey);
    const sessionMode: StreamPoolSessionMode = opts.sessionMode ?? 'stateless';
    const maxTurns =
      typeof opts.maxTurns === 'number' && opts.maxTurns > 0
        ? Math.floor(opts.maxTurns)
        : this.maxTurnsPerWorker;
    const idleTtlMs =
      typeof opts.idleTtlMs === 'number' && opts.idleTtlMs > 0
        ? Math.floor(opts.idleTtlMs)
        : this.idleTtlMs;

    const model = opts.model.trim();
    const args = buildStreamArgs(model, opts.effort);
    const child = this.spawnFn(opts.agyPath, args, {
      cwd: opts.sandboxDir,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let resolveReady!: () => void;
    let rejectReady!: (err: Error) => void;
    const readyPromise = new Promise<void>((res, rej) => {
      resolveReady = res;
      rejectReady = rej;
    });
    // Prevent unhandled rejection when spawned for prewarm without an active waiter
    readyPromise.catch(() => {
      // Handled by callers awaiting readyPromise
    });

    const entry: WorkerEntry = {
      key,
      laneKey,
      sessionMode,
      maxTurns,
      idleTtlMs,
      child,
      ready: false,
      readyPromise,
      resolveReady,
      rejectReady,
      initTimer: null,
      idleTimer: null,
      busy: false,
      dead: false,
      turnCount: 0,
      lastUsedAt: Date.now(),
      prevCumOut: 0,
      prevCumThink: 0,
      prevCumCacheRead: 0,
      stdoutBuf: '',
      stderrBuf: '',
      pendingTurn: null,
      busyTail: Promise.resolve(),
    };

    entry.initTimer = setTimeout(() => {
      if (!entry.ready && !entry.dead) {
        this.retireWorker(
          entry,
          new AgyStreamPreResponseError(
            `agy stream-json init timeout (${Math.round(this.initTimeoutMs / 1000)}s)`,
          ),
        );
      }
    }, this.initTimeoutMs);
    if (typeof entry.initTimer.unref === 'function') {
      entry.initTimer.unref();
    }

    child.stdin.on('error', () => {
      // Avoid unhandled EPIPE when child exits abruptly
    });

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');

    child.stderr.on('data', (chunk: string) => {
      entry.stderrBuf = (entry.stderrBuf + chunk).slice(-2048);
    });

    child.stdout.on('data', (chunk: string) => {
      if (entry.dead) return;
      entry.stdoutBuf += chunk;
      let idx: number;
      while ((idx = entry.stdoutBuf.indexOf('\n')) !== -1) {
        const line = entry.stdoutBuf.slice(0, idx).trim();
        entry.stdoutBuf = entry.stdoutBuf.slice(idx + 1);
        if (!line) continue;
        this.handleLine(entry, line);
      }
      if (entry.stdoutBuf.length > 4 * 1024 * 1024) {
        this.retireWorker(entry, new Error('agy stream-json 输出超出大小限制'));
      }
    });

    child.on('error', (err) => {
      this.retireWorker(
        entry,
        new AgyStreamPreResponseError(`无法启动 agy stream-json: ${err.message}`),
      );
    });

    child.on('close', (code) => {
      if (entry.dead) return;
      const detail = entry.stderrBuf.trim().slice(0, 300);
      const message = `agy stream-json 提前退出 (code ${code ?? 'unknown'})${detail ? `: ${detail}` : ''}`;
      this.retireWorker(
        entry,
        entry.ready ? new Error(message) : new AgyStreamPreResponseError(message),
      );
    });

    this.workers.set(key, entry);
    return entry;
  }

  private handleLine(entry: WorkerEntry, line: string): void {
    let ev: StreamJsonEvent;
    try {
      ev = JSON.parse(line) as StreamJsonEvent;
    } catch {
      return;
    }

    if (ev.event === 'init') {
      if (!entry.ready) {
        entry.ready = true;
        if (entry.initTimer) {
          clearTimeout(entry.initTimer);
          entry.initTimer = null;
        }
        entry.resolveReady();
        this.scheduleIdleTimer(entry);
      }
      return;
    }

    if (ev.event === 'result' && entry.pendingTurn) {
      const pending = entry.pendingTurn;
      entry.pendingTurn = null;
      entry.busy = false;
      entry.lastUsedAt = Date.now();
      clearTimeout(pending.timer);
      if (pending.onAbort && pending.signal) {
        pending.signal.removeEventListener('abort', pending.onAbort);
      }

      const result = ev.result;
      const { delta, nextCumOut, nextCumThink, nextCumCacheRead } = computeTurnUsageDelta(
        result?.usage,
        entry.prevCumOut,
        entry.prevCumThink,
        entry.prevCumCacheRead,
      );
      entry.prevCumOut = nextCumOut;
      entry.prevCumThink = nextCumThink;
      entry.prevCumCacheRead = nextCumCacheRead;

      if (result?.status === 'SUCCESS') {
        if (entry.turnCount >= entry.maxTurns) {
          this.retireWorker(entry, new Error('Worker reached max turns'));
        } else {
          this.scheduleIdleTimer(entry);
        }
        pending.resolve({
          text: typeof result.response === 'string' ? result.response : '',
          usage: delta,
        });
      } else {
        const errMsg = result?.error || `agy stream-json 返回状态 ${result?.status ?? 'unknown'}`;
        this.retireWorker(entry, new Error(errMsg));
        pending.reject(new Error(errMsg));
      }
    }
  }

  private claimWorker(entry: WorkerEntry): { entry: WorkerEntry; releaseBusy: () => void } {
    entry.busy = true;
    this.clearIdleTimer(entry);
    entry.lastUsedAt = Date.now();
    let releaseBusy!: () => void;
    entry.busyTail = new Promise<void>((res) => {
      releaseBusy = res;
    });
    return { entry, releaseBusy };
  }

  private async acquireWorker(
    opts: StreamPoolSpawnOptions,
    signal?: AbortSignal,
  ): Promise<{ entry: WorkerEntry; releaseBusy: () => void }> {
    const key = this.workerKey(opts);
    const sessionMode: StreamPoolSessionMode = opts.sessionMode ?? 'stateless';

    // For stateful lanes, NEVER kill a busy worker — wait cleanly for the in-flight turn to finish,
    // and claim busy+busyTail synchronously before returning so same-tick calls cannot race.
    if (sessionMode === 'stateful') {
      while (true) {
        if (signal?.aborted) {
          throw new Error('LLM 请求已取消');
        }
        const existing = this.workers.get(key);
        if (existing && !existing.dead) {
          if (existing.busy) {
            await awaitPromiseWithAbort(existing.busyTail, signal);
            continue;
          }
          if (existing.turnCount < existing.maxTurns) {
            return this.claimWorker(existing);
          }
          this.retireWorker(existing, new Error('Stateful worker reached max turns'));
        }
        this.evictLruIdleIfNeeded();
        return this.claimWorker(this.spawnWorker(opts, key));
      }
    }

    const existing = this.workers.get(key);
    if (existing && !existing.dead && !existing.busy && existing.turnCount < existing.maxTurns) {
      return this.claimWorker(existing);
    }
    if (existing) {
      this.retireWorker(existing, new Error('Replacing stale or busy worker'));
    }
    this.evictLruIdleIfNeeded();
    return this.claimWorker(this.spawnWorker(opts, key));
  }

  prewarm(opts: StreamPoolSpawnOptions): void {
    if (!isStreamPoolSupported(opts.agyPath)) return;
    const key = this.workerKey(opts);
    const existing = this.workers.get(key);
    if (existing && !existing.dead && existing.turnCount < existing.maxTurns) {
      return;
    }
    if (existing && !existing.busy) {
      this.retireWorker(existing, new Error('Replacing stale worker on prewarm'));
    } else if (existing && existing.busy) {
      return;
    }
    this.evictLruIdleIfNeeded();
    try {
      this.spawnWorker(opts, key);
    } catch {
      // Prewarm is best-effort only
    }
  }

  async runTurn(opts: StreamPoolRunOptions): Promise<StreamPoolTurnResult> {
    if (!isStreamPoolSupported(opts.agyPath)) {
      throw new AgyStreamPreResponseError('stream-json pool disabled for .cmd/.bat wrapper');
    }
    if (opts.signal?.aborted) {
      throw new Error('LLM 请求已取消');
    }

    const { entry, releaseBusy } = await this.acquireWorker(opts, opts.signal);

    try {
      // Wait for init event respecting external abort signal
      try {
        await new Promise<void>((resolve, reject) => {
          if (opts.signal?.aborted) {
            reject(new Error('LLM 请求已取消'));
            return;
          }
          const onAbort = () => {
            this.retireWorker(entry, new Error('LLM 请求已取消'));
            reject(new Error('LLM 请求已取消'));
          };
          opts.signal?.addEventListener('abort', onAbort, { once: true });
          entry.readyPromise.then(
            () => {
              opts.signal?.removeEventListener('abort', onAbort);
              resolve();
            },
            (err) => {
              opts.signal?.removeEventListener('abort', onAbort);
              reject(err);
            },
          );
        });
      } catch (err) {
        if (!entry.dead) {
          this.retireWorker(entry, err instanceof Error ? err : new Error(String(err)));
        }
        throw err;
      }

      if (entry.dead) {
        throw new AgyStreamPreResponseError('agy stream-json worker exited before turn start');
      }

      entry.turnCount++;
      entry.lastUsedAt = Date.now();
      const turnPrompt =
        entry.sessionMode === 'stateless' && entry.turnCount >= 2
          ? `【新对局，完全忽略上一轮对话与历史英雄】\n${opts.prompt}`
          : opts.prompt;

      return await new Promise<StreamPoolTurnResult>((resolve, reject) => {
        const failAndKill = (err: Error) => {
          this.retireWorker(entry, err);
        };

        const onAbort = () => {
          failAndKill(new Error('LLM 请求已取消'));
        };

        const timer = setTimeout(() => {
          failAndKill(new Error(`CLI 调用超时 (${Math.round(opts.timeoutMs / 1000)}s)`));
        }, opts.timeoutMs);

        entry.pendingTurn = {
          resolve,
          reject,
          timer,
          onAbort,
          signal: opts.signal,
        };
        opts.signal?.addEventListener('abort', onAbort, { once: true });

        try {
          entry.child.stdin.write(
            `${JSON.stringify({ event: 'user', message: { content: turnPrompt } })}\n`,
            'utf8',
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          failAndKill(new AgyStreamPreResponseError(`写入 agy stream-json stdin 失败: ${msg}`));
        }
      });
    } finally {
      if (!entry.dead) {
        entry.busy = false;
      }
      releaseBusy();
    }
  }

  retireLane(laneKey: string): void {
    const target = normalizeLaneKey(laneKey);
    const toRetire: WorkerEntry[] = [];
    for (const entry of this.workers.values()) {
      if (entry.laneKey === target) {
        toRetire.push(entry);
      }
    }
    for (const entry of toRetire) {
      this.retireWorker(entry, new Error(`Lane ${target} retired`));
    }
  }

  getLaneTurnCount(laneKey: string): number {
    const target = normalizeLaneKey(laneKey);
    for (const entry of this.workers.values()) {
      if (!entry.dead && entry.laneKey === target) {
        return entry.turnCount;
      }
    }
    return 0;
  }

  isLaneBusy(laneKey: string): boolean {
    const target = normalizeLaneKey(laneKey);
    for (const entry of this.workers.values()) {
      if (!entry.dead && entry.laneKey === target && entry.busy) {
        return true;
      }
    }
    return false;
  }

  getActiveWorkerCount(): number {
    let count = 0;
    for (const w of this.workers.values()) {
      if (!w.dead) count++;
    }
    return count;
  }

  disposeAll(): void {
    const entries = Array.from(this.workers.values());
    this.workers.clear();
    for (const entry of entries) {
      this.retireWorker(entry, new Error('Pool disposed'));
    }
  }
}

export const agyStreamPool = new AgyStreamPool();
