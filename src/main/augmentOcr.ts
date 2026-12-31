import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { createHash } from 'crypto';
import type {
  AugmentCardOcr,
  AugmentScanResult,
  CoachSlotPositionZh,
  IAugmentCatalog,
  IAugmentOcrService,
  WindowPhysicalRect,
} from '../shared/coachTypes';

const SLOT_LABELS: Readonly<Record<1 | 2 | 3, CoachSlotPositionZh>> = {
  1: '左',
  2: '中',
  3: '右',
};

const DEFAULT_INIT_TIMEOUT_MS = 15_000;
const DEFAULT_CAPTURE_TIMEOUT_MS = 5_000;
const CATALOG_READY_WAIT_MS = 1_500;

interface WorkerRawCol {
  slot: 1 | 2 | 3;
  text: string;
  lang: 'en-US' | 'zh-Hans-CN' | 'none';
}

interface WorkerResponse {
  id?: number;
  ready?: boolean;
  en?: boolean;
  zh?: boolean;
  ok?: boolean;
  cols?: WorkerRawCol[];
  error?: string;
}

export interface AugmentOcrServiceOptions {
  getGameRect: () => Promise<WindowPhysicalRect | null> | WindowPhysicalRect | null;
  catalog: IAugmentCatalog;
  log?: (event: string, detail?: unknown) => void;
  spawnProcess?: () => ChildProcessWithoutNullStreams;
  initTimeoutMs?: number;
  captureTimeoutMs?: number;
}

/**
 * Single-line PowerShell bootstrap for persistent warm WinRT 3-column OCR.
 * Loaded ONCE into `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command -`,
 * then accepts one JSON command line per capture over stdin and replies with one JSON line over stdout.
 */
const PS_WARM_OCR_BOOTSTRAP = [
  "$ErrorActionPreference = 'Stop'",
  '$utf8 = New-Object System.Text.UTF8Encoding($false)',
  '[Console]::InputEncoding = $utf8',
  '[Console]::OutputEncoding = $utf8',
  '$OutputEncoding = $utf8',
  'try {',
  "try { Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class DpiUtil { [DllImport(\"user32.dll\")] public static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext); [DllImport(\"user32.dll\")] public static extern bool SetProcessDPIAware(); }' -ErrorAction SilentlyContinue; try { if (-not [DpiUtil]::SetProcessDpiAwarenessContext([IntPtr](-4))) { [void][DpiUtil]::SetProcessDPIAware() } } catch { try { [void][DpiUtil]::SetProcessDPIAware() } catch {} } } catch {}",
  'Add-Type -AssemblyName System.Drawing',
  'Add-Type -AssemblyName System.Windows.Forms',
  'Add-Type -AssemblyName System.Runtime.WindowsRuntime',
  '[void][Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]',
  '[void][Windows.Globalization.Language, Windows.Foundation, ContentType=WindowsRuntime]',
  '[void][Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType=WindowsRuntime]',
  '[void][Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType=WindowsRuntime]',
  '[void][Windows.Graphics.Imaging.BitmapPixelFormat, Windows.Foundation, ContentType=WindowsRuntime]',
  '[void][Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Foundation, ContentType=WindowsRuntime]',
  '[void][Windows.Storage.Streams.DataWriter, Windows.Foundation, ContentType=WindowsRuntime]',
  '$iAsyncOpName = "IAsyncOperation" + [char]96 + "1"',
  '$asTaskGen = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq "AsTask" -and $_.IsGenericMethodDefinition -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq $iAsyncOpName })[0]',
  'if (-not $asTaskGen) { throw "AsTask(IAsyncOperation<T>) not found" }',
  'function Await-WinRt($op, [Type]$t) { $task = $asTaskGen.MakeGenericMethod($t).Invoke($null, @($op)); $task.Wait() | Out-Null; return $task.Result }',
  '$enLang = New-Object Windows.Globalization.Language("en-US")',
  '$zhLang = New-Object Windows.Globalization.Language("zh-Hans-CN")',
  '$enEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($enLang)',
  '$zhEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($zhLang)',
  'function Invoke-ColOcr($bmp, $engine) { if (-not $engine) { return "" }; $ms = $null; $ras = $null; $dw = $null; $sb = $null; $sbConv = $null; try { $ms = New-Object System.IO.MemoryStream; $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png); $bytes = $ms.ToArray(); $ras = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream; $dw = New-Object Windows.Storage.Streams.DataWriter($ras); $dw.WriteBytes($bytes); [void](Await-WinRt ($dw.StoreAsync()) ([uint32])); [void](Await-WinRt ($dw.FlushAsync()) ([bool])); $dw.DetachStream() | Out-Null; $ras.Seek(0); $dec = Await-WinRt ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($ras)) ([Windows.Graphics.Imaging.BitmapDecoder]); $sb = Await-WinRt ($dec.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap]); if ($sb.BitmapPixelFormat -ne [Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8) { $sbConv = [Windows.Graphics.Imaging.SoftwareBitmap]::Convert($sb, [Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8); $res = Await-WinRt ($engine.RecognizeAsync($sbConv)) ([Windows.Media.Ocr.OcrResult]) } else { $res = Await-WinRt ($engine.RecognizeAsync($sb)) ([Windows.Media.Ocr.OcrResult]) }; if (-not $res) { return "" }; $lines = @($res.Lines | ForEach-Object { $_.Text }); return ($lines -join "`n") } finally { if ($sbConv) { $sbConv.Dispose() }; if ($sb) { $sb.Dispose() }; if ($dw) { $dw.Dispose() }; if ($ras) { $ras.Dispose() }; if ($ms) { $ms.Dispose() } } }',
  '[Console]::Out.WriteLine((@{ ready = $true; en = [bool]$enEngine; zh = [bool]$zhEngine } | ConvertTo-Json -Compress))',
  '[Console]::Out.Flush()',
  '} catch { [Console]::Out.WriteLine((@{ ready = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress)); [Console]::Out.Flush(); exit 1 }',
  'while ($true) { $line = [Console]::In.ReadLine(); if ($null -eq $line) { break }; $trimmed = $line.Trim(); if (-not $trimmed) { continue }; try { $cmd = $trimmed | ConvertFrom-Json } catch { [Console]::Out.WriteLine((@{ ok = $false; error = "invalid-json" } | ConvertTo-Json -Compress)); [Console]::Out.Flush(); continue }; if ($cmd.quit) { break }; $reqId = $cmd.id; try { if ($null -ne $cmd.x -and $null -ne $cmd.y -and $null -ne $cmd.width -and $null -ne $cmd.height -and [int]$cmd.width -ge 100 -and [int]$cmd.height -ge 100) { $rx = [int]$cmd.x; $ry = [int]$cmd.y; $rw = [int]$cmd.width; $rh = [int]$cmd.height } else { $pb = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $rx = $pb.X; $ry = $pb.Y; $rw = $pb.Width; $rh = $pb.Height }; $bx = [int][Math]::Round($rx + $rw * 0.12); $by = [int][Math]::Round($ry + $rh * 0.20); $bw = [int][Math]::Round($rw * 0.76); $bh = [int][Math]::Round($rh * 0.58); $cw = [int][Math]::Floor($bw / 3); $cols = @(); for ($i = 0; $i -lt 3; $i++) { $cx = $bx + ($cw * $i); $thisW = if ($i -eq 2) { $bw - ($cw * 2) } else { $cw }; if ($thisW -lt 10 -or $bh -lt 10) { $cols += @{ slot = ($i + 1); text = ""; lang = "none" }; continue }; $bmp = New-Object System.Drawing.Bitmap($thisW, $bh, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb); $g = [System.Drawing.Graphics]::FromImage($bmp); try { $g.CopyFromScreen($cx, $by, 0, 0, (New-Object System.Drawing.Size($thisW, $bh))); $txt = Invoke-ColOcr $bmp $enEngine; $lang = if ($txt) { "en-US" } else { "none" }; $latin = ([regex]::Matches($txt, "[A-Za-z]")).Count; if ($latin -lt 15 -and $zhEngine) { $zhTxt = Invoke-ColOcr $bmp $zhEngine; if ($zhTxt -and $zhTxt.Trim().Length -gt 0) { $txt = $zhTxt; $lang = "zh-Hans-CN" } }; $cols += @{ slot = ($i + 1); text = $txt; lang = $lang } } finally { $g.Dispose(); $bmp.Dispose() } }; [Console]::Out.WriteLine((@{ id = $reqId; ok = $true; cols = $cols } | ConvertTo-Json -Depth 4 -Compress)); [Console]::Out.Flush() } catch { [Console]::Out.WriteLine((@{ id = $reqId; ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress)); [Console]::Out.Flush() } }',
].join('; ');

/**
 * Computes a deterministic SHA-1 hash of the normalized 3-column OCR texts
 * so duplicate F7 presses dedupe while rerolling even one card produces a new hash.
 */
export function computeOcrHash(cards: AugmentCardOcr[]): string {
  const ordered = [...cards].sort((a, b) => a.slot - b.slot);
  const canonical = ordered
    .map((card) => {
      const norm = card.rawText
        .normalize('NFKC')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();
      return `${card.slot}:${norm}`;
    })
    .join('\n');
  return createHash('sha1').update(canonical, 'utf8').digest('hex');
}

function cleanZhSpacing(text: string, lang: WorkerRawCol['lang']): string {
  if (lang !== 'zh-Hans-CN') return text.trim();
  return text
    .replace(/([\u3400-\u9fff])[ \t]+(?=[\u3400-\u9fff])/g, '$1')
    .replace(/([\u3400-\u9fff])[ \t]+([，。！？；：、（）])/g, '$1$2')
    .replace(/([，。！？；：、（）])[ \t]+([\u3400-\u9fff])/g, '$1$2')
    .trim();
}

function summarizeLanguage(cols: WorkerRawCol[]): 'en-US' | 'zh-Hans-CN' | 'none' {
  let enCount = 0;
  let zhCount = 0;
  for (const col of cols) {
    if (!col.text.trim()) continue;
    if (col.lang === 'zh-Hans-CN') zhCount++;
    else if (col.lang === 'en-US') enCount++;
  }
  if (zhCount > 0 && zhCount >= enCount) return 'zh-Hans-CN';
  if (enCount > 0) return 'en-US';
  if (zhCount > 0) return 'zh-Hans-CN';
  return 'none';
}

function buildEmptyCards(): AugmentCardOcr[] {
  return ([1, 2, 3] as const).map((slot) => ({
    slot,
    positionLabel: SLOT_LABELS[slot],
    rawText: '',
    confidence: 0,
  }));
}

interface PendingRequest {
  id: number;
  resolve: (res: WorkerResponse) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export class AugmentOcrService implements IAugmentOcrService {
  private readonly getGameRect: () => Promise<WindowPhysicalRect | null> | WindowPhysicalRect | null;
  private readonly catalog: IAugmentCatalog;
  private readonly log?: (event: string, detail?: unknown) => void;
  private readonly spawnProcess: () => ChildProcessWithoutNullStreams;
  private readonly usesCustomSpawner: boolean;
  private readonly initTimeoutMs: number;
  private readonly captureTimeoutMs: number;

  private proc: ChildProcessWithoutNullStreams | null = null;
  private readyPromise: Promise<boolean> | null = null;
  private readyResolve: ((ready: boolean) => void) | null = null;
  private readyTimer: NodeJS.Timeout | null = null;
  private stdoutBuffer = '';
  private nextReqId = 1;
  private pending: PendingRequest | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private disposed = false;

  constructor(options: AugmentOcrServiceOptions) {
    this.getGameRect = options.getGameRect;
    this.catalog = options.catalog;
    this.log = options.log;
    this.initTimeoutMs = options.initTimeoutMs ?? DEFAULT_INIT_TIMEOUT_MS;
    this.captureTimeoutMs = options.captureTimeoutMs ?? DEFAULT_CAPTURE_TIMEOUT_MS;
    this.usesCustomSpawner = Boolean(options.spawnProcess);
    this.spawnProcess =
      options.spawnProcess ??
      (() =>
        spawn(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '-'],
          {
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'pipe'],
          },
        ));
  }

  /**
   * Starts the persistent PowerShell WinRT worker ahead of time so F7 captures stay ~140ms warm.
   */
  async warmup(): Promise<boolean> {
    if (this.disposed) return false;
    if (process.platform !== 'win32' && !this.hasCustomSpawner()) {
      return false;
    }
    return this.ensureWorkerReady();
  }

  async scanCards(): Promise<AugmentScanResult> {
    const run = async (): Promise<AugmentScanResult> => {
      const startMs = Date.now();
      if (this.disposed) {
        const cards = buildEmptyCards();
        return {
          ok: false,
          cards,
          ocrHash: computeOcrHash(cards),
          elapsedMs: Date.now() - startMs,
          languageUsed: 'none',
          error: 'AugmentOcrService disposed',
        };
      }

      if (process.platform !== 'win32' && !this.hasCustomSpawner()) {
        const cards = buildEmptyCards();
        return {
          ok: false,
          cards,
          ocrHash: computeOcrHash(cards),
          elapsedMs: Date.now() - startMs,
          languageUsed: 'none',
          error: 'WinRT OCR is only available on Windows',
        };
      }

      try {
        // Kick off catalog loading non-blockingly with a short bounded wait so slow networks never stall F7
        const catalogWait = Promise.race([
          this.catalog.ensureLoaded().catch(() => undefined),
          new Promise<void>((resolve) => setTimeout(resolve, CATALOG_READY_WAIT_MS)),
        ]);

        const [rect, ready] = await Promise.all([
          Promise.resolve(this.getGameRect()).catch(() => null),
          this.ensureWorkerReady(),
        ]);

        if (!ready || !this.proc) {
          throw new Error('WinRT OCR worker failed to initialize');
        }

        const cmd =
          rect && rect.width >= 100 && rect.height >= 100
            ? {
                id: this.nextReqId++,
                x: Math.round(rect.x),
                y: Math.round(rect.y),
                width: Math.round(rect.width),
                height: Math.round(rect.height),
              }
            : {
                id: this.nextReqId++,
                x: null,
                y: null,
                width: null,
                height: null,
              };

        const response = await this.sendCommand(cmd);
        await catalogWait;

        if (!response.ok || !Array.isArray(response.cols)) {
          throw new Error(response.error || 'OCR capture returned invalid response');
        }

        const normalizedCols = this.normalizeCols(response.cols);
        const cards: AugmentCardOcr[] = normalizedCols.map((col) => {
          const rawText = cleanZhSpacing(col.text, col.lang);
          const match = rawText ? this.catalog.matchCardText(rawText) : { entry: null, confidence: 0 };
          const entry = match.entry;
          return {
            slot: col.slot,
            positionLabel: SLOT_LABELS[col.slot],
            rawText,
            matchedNameEn: entry?.nameEn,
            matchedNameZh: entry?.nameZh,
            matchedDesc: entry ? entry.descZh || entry.descEn || undefined : undefined,
            confidence: entry ? match.confidence : 0,
          };
        });

        return {
          ok: true,
          cards,
          ocrHash: computeOcrHash(cards),
          elapsedMs: Date.now() - startMs,
          languageUsed: summarizeLanguage(normalizedCols),
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.log?.('augment-ocr-scan-failed', message);
        const cards = buildEmptyCards();
        return {
          ok: false,
          cards,
          ocrHash: computeOcrHash(cards),
          elapsedMs: Date.now() - startMs,
          languageUsed: 'none',
          error: message,
        };
      }
    };

    const next = this.queue.then(run, run);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  dispose(): void {
    this.disposed = true;
    this.clearPending(new Error('AugmentOcrService disposed'));
    this.finishReady(false);
    this.killWorker(true);
  }

  private hasCustomSpawner(): boolean {
    return this.usesCustomSpawner;
  }

  private normalizeCols(cols: WorkerRawCol[]): WorkerRawCol[] {
    const bySlot = new Map<1 | 2 | 3, WorkerRawCol>();
    for (const col of cols) {
      if (col && (col.slot === 1 || col.slot === 2 || col.slot === 3)) {
        const lang =
          col.lang === 'en-US' || col.lang === 'zh-Hans-CN' || col.lang === 'none'
            ? col.lang
            : 'none';
        bySlot.set(col.slot, {
          slot: col.slot,
          text: typeof col.text === 'string' ? col.text : '',
          lang,
        });
      }
    }
    return ([1, 2, 3] as const).map(
      (slot) => bySlot.get(slot) ?? { slot, text: '', lang: 'none' },
    );
  }

  private ensureWorkerReady(): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false);
    if (this.proc && this.readyPromise) {
      return this.readyPromise;
    }

    this.killWorker(false);
    this.stdoutBuffer = '';

    let proc: ChildProcessWithoutNullStreams;
    try {
      proc = this.spawnProcess();
    } catch (err) {
      this.log?.('augment-ocr-spawn-failed', err instanceof Error ? err.message : String(err));
      return Promise.resolve(false);
    }

    this.proc = proc;
    this.readyPromise = new Promise<boolean>((resolve) => {
      this.readyResolve = resolve;
    });

    this.readyTimer = setTimeout(() => {
      this.log?.('augment-ocr-init-timeout', { timeoutMs: this.initTimeoutMs });
      this.finishReady(false);
      this.killWorker(false);
    }, this.initTimeoutMs);

    proc.stdin.on('error', (err) => {
      this.log?.('augment-ocr-stdin-error', err.message);
      this.clearPending(new Error(`OCR worker stdin error: ${err.message}`));
    });

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk: string) => this.handleStdoutChunk(chunk));

    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk: string) => {
      const msg = chunk.trim();
      if (msg) this.log?.('augment-ocr-stderr', msg.slice(0, 400));
    });

    proc.on('error', (err) => {
      this.log?.('augment-ocr-proc-error', err.message);
      if (this.proc === proc) {
        this.proc = null;
        this.readyPromise = null;
      }
      this.finishReady(false);
      this.clearPending(new Error(`OCR worker error: ${err.message}`));
    });

    proc.on('exit', (code, signal) => {
      this.log?.('augment-ocr-exit', { code, signal });
      if (this.proc === proc) {
        this.proc = null;
        this.readyPromise = null;
      }
      this.finishReady(false);
      this.clearPending(new Error(`OCR worker exited (code=${code}, signal=${signal})`));
    });

    // Write the warm bootstrap script once into stdin
    try {
      proc.stdin.write(`${PS_WARM_OCR_BOOTSTRAP}\n`);
    } catch (err) {
      this.log?.('augment-ocr-bootstrap-write-failed', err instanceof Error ? err.message : String(err));
      this.finishReady(false);
      this.killWorker(false);
    }

    return this.readyPromise;
  }

  private handleStdoutChunk(chunk: string): void {
    this.stdoutBuffer += chunk;
    let newlineIdx = this.stdoutBuffer.indexOf('\n');
    while (newlineIdx !== -1) {
      const rawLine = this.stdoutBuffer.slice(0, newlineIdx).trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(newlineIdx + 1);
      if (rawLine) {
        this.handleStdoutLine(rawLine);
      }
      newlineIdx = this.stdoutBuffer.indexOf('\n');
    }
  }

  private handleStdoutLine(line: string): void {
    // Skip any PS prompt echoes or stray non-JSON text
    if (!line.startsWith('{')) return;

    let msg: WorkerResponse;
    try {
      msg = JSON.parse(line) as WorkerResponse;
    } catch {
      this.log?.('augment-ocr-bad-json', line.slice(0, 200));
      return;
    }

    if (msg.ready === true) {
      this.log?.('augment-ocr-ready', { en: Boolean(msg.en), zh: Boolean(msg.zh) });
      this.finishReady(true);
      return;
    }

    if (msg.ready === false) {
      this.log?.('augment-ocr-init-failed', msg.error ?? 'unknown');
      this.finishReady(false);
      this.killWorker(false);
      return;
    }

    if (this.pending && (msg.id === undefined || msg.id === this.pending.id)) {
      const current = this.pending;
      this.pending = null;
      clearTimeout(current.timer);
      current.resolve(msg);
    }
  }

  private sendCommand(cmd: {
    id: number;
    x: number | null;
    y: number | null;
    width: number | null;
    height: number | null;
  }): Promise<WorkerResponse> {
    const proc = this.proc;
    if (!proc || !proc.stdin.writable) {
      return Promise.reject(new Error('OCR worker stdin is not writable'));
    }

    return new Promise<WorkerResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending && this.pending.id === cmd.id) {
          this.pending = null;
        }
        this.log?.('augment-ocr-capture-timeout', { id: cmd.id, timeoutMs: this.captureTimeoutMs });
        this.killWorker(false);
        reject(new Error(`OCR capture timed out after ${this.captureTimeoutMs}ms`));
      }, this.captureTimeoutMs);

      this.pending = { id: cmd.id, resolve, reject, timer };

      try {
        proc.stdin.write(`${JSON.stringify(cmd)}\n`);
      } catch (err) {
        clearTimeout(timer);
        if (this.pending && this.pending.id === cmd.id) {
          this.pending = null;
        }
        this.killWorker(false);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private finishReady(ok: boolean): void {
    if (this.readyTimer) {
      clearTimeout(this.readyTimer);
      this.readyTimer = null;
    }
    if (this.readyResolve) {
      const resolve = this.readyResolve;
      this.readyResolve = null;
      resolve(ok);
    }
  }

  private clearPending(err: Error): void {
    if (!this.pending) return;
    const current = this.pending;
    this.pending = null;
    clearTimeout(current.timer);
    current.reject(err);
  }

  private killWorker(graceful: boolean): void {
    const proc = this.proc;
    this.proc = null;
    this.readyPromise = null;
    this.stdoutBuffer = '';
    if (!proc) return;

    if (graceful && proc.stdin.writable) {
      try {
        proc.stdin.write('{"quit":true}\n');
        proc.stdin.end();
      } catch {
        // Ignore pipe errors during teardown
      }
    }

    try {
      proc.kill();
    } catch {
      // Already exited
    }
  }
}
