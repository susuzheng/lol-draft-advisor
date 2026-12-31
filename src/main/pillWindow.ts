import type { BrowserWindow } from 'electron';
import {
  COACH_IPC_CHANNELS,
  type IPillWindowController,
  type PillDisplayEvent,
  type PillPositionPreset,
  type WindowPhysicalRect,
} from '../shared/coachTypes';
import type { Rect, WinSize } from './windowDocking';

export const PILL_WINDOW_WIDTH = 460;
export const PILL_WINDOW_HEIGHT = 112;
const PILL_HIDE_BUFFER_MS = 600;
const PILL_RIGHT_INSET_PX = 24;

export interface PillWindowLoadTarget {
  devUrl?: string;
  filePath?: string;
  hash?: string;
}

export interface PillWindowControllerOptions {
  getGameRect: () => Promise<WindowPhysicalRect | null>;
  preloadPath: string;
  loadTarget: string | PillWindowLoadTarget;
  log?: (event: string, detail?: unknown) => void;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

/**
 * Computes top-left DIP coordinates for the subtitle pill relative to the LoL game window
 * (or display workArea fallback).
 */
export function computePillBounds(
  anchorDip: Rect,
  preset: PillPositionPreset,
  size: WinSize = { width: PILL_WINDOW_WIDTH, height: PILL_WINDOW_HEIGHT },
): { x: number; y: number } {
  const minX = anchorDip.x + 8;
  const maxX = Math.max(minX, anchorDip.x + anchorDip.width - size.width - 8);
  const minY = anchorDip.y + 8;
  const maxY = Math.max(minY, anchorDip.y + anchorDip.height - size.height - 8);

  if (preset === 'top-center') {
    const rawX = anchorDip.x + Math.round((anchorDip.width - size.width) / 2);
    const rawY = anchorDip.y + Math.round(anchorDip.height * 0.09);
    return {
      x: Math.round(clamp(rawX, minX, maxX)),
      y: Math.round(clamp(rawY, minY, maxY)),
    };
  }

  // Default: 'right-upper' — right edge inset 24px, y ≈ 34% of game height
  const rawX = anchorDip.x + anchorDip.width - size.width - PILL_RIGHT_INSET_PX;
  const rawY = anchorDip.y + Math.round(anchorDip.height * 0.34);
  return {
    x: Math.round(clamp(rawX, minX, maxX)),
    y: Math.round(clamp(rawY, minY, maxY)),
  };
}

function normalizeHashWithPos(baseHash: string, preset: PillPositionPreset): string {
  const cleanBase = baseHash.startsWith('#') ? baseHash.slice(1) : baseHash;
  const normalizedBase = cleanBase.startsWith('/') ? cleanBase : `/${cleanBase}`;
  const withoutQuery = normalizedBase.split('?')[0] || '/pill';
  return `${withoutQuery}?pos=${preset}`;
}

function normalizeDevUrl(devUrl: string, hash = '/pill', preset?: PillPositionPreset): string {
  const targetHash = preset ? normalizeHashWithPos(hash, preset) : hash;
  try {
    const parsed = new URL(devUrl);
    parsed.hash = targetHash.startsWith('#') ? targetHash : `#${targetHash}`;
    return parsed.toString();
  } catch {
    const trimmed = devUrl.trim().split('#')[0];
    const h = targetHash.startsWith('#') ? targetHash : `#${targetHash}`;
    return `${trimmed.replace(/\/$/, '')}/${h}`;
  }
}

export class PillWindowController implements IPillWindowController {
  private readonly getGameRect: () => Promise<WindowPhysicalRect | null>;
  private readonly preloadPath: string;
  private readonly loadTarget: string | PillWindowLoadTarget;
  private readonly log?: (event: string, detail?: unknown) => void;

  private win: BrowserWindow | null = null;
  private readyPromise: Promise<void> | null = null;
  private currentPreset: PillPositionPreset = 'right-upper';
  private hideTimer: NodeJS.Timeout | null = null;
  private showSeq = 0;
  private destroyed = false;

  constructor(options: PillWindowControllerOptions) {
    this.getGameRect = options.getGameRect;
    this.preloadPath = options.preloadPath;
    this.loadTarget = options.loadTarget;
    this.log = options.log;
  }

  private clearHideTimer(): void {
    if (this.hideTimer) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
  }

  private loadTargetIntoWindow(win: BrowserWindow, preset: PillPositionPreset): Promise<void> {
    this.currentPreset = preset;
    const ready = new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      win.webContents.once('did-finish-load', done);
      win.webContents.once('did-fail-load', (_event, code, desc) => {
        this.log?.('pill-load-failed', { code, desc });
        done();
      });
      win.once('closed', done);
    });
    this.readyPromise = ready;

    if (typeof this.loadTarget === 'string') {
      if (/^https?:\/\//i.test(this.loadTarget) || /^file:\/\//i.test(this.loadTarget)) {
        void win.loadURL(normalizeDevUrl(this.loadTarget, '/pill', preset));
      } else {
        void win.loadFile(this.loadTarget, { hash: normalizeHashWithPos('/pill', preset) });
      }
    } else if (this.loadTarget.devUrl) {
      void win.loadURL(
        normalizeDevUrl(this.loadTarget.devUrl, this.loadTarget.hash ?? '/pill', preset),
      );
    } else if (this.loadTarget.filePath) {
      void win.loadFile(this.loadTarget.filePath, {
        hash: normalizeHashWithPos(this.loadTarget.hash ?? '/pill', preset),
      });
    } else {
      this.log?.('pill-invalid-load-target', this.loadTarget);
    }

    return ready;
  }

  private ensureWindow(preset: PillPositionPreset): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) {
      return this.win;
    }

    const { BrowserWindow: ElectronBrowserWindow } = require('electron') as typeof import('electron');
    const win = new ElectronBrowserWindow({
      title: 'LoL Coach Pill',
      width: PILL_WINDOW_WIDTH,
      height: PILL_WINDOW_HEIGHT,
      transparent: true,
      frame: false,
      focusable: false,
      skipTaskbar: true,
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      autoHideMenuBar: true,
      show: false,
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    });

    win.setAlwaysOnTop(true, 'screen-saver');
    win.setIgnoreMouseEvents(true, { forward: true });

    win.webContents.on('render-process-gone', (_event, details) => {
      this.log?.('pill-render-process-gone', details);
      if (this.win === win) {
        this.win = null;
        this.readyPromise = null;
      }
    });

    win.on('closed', () => {
      if (this.win === win) {
        this.win = null;
        this.readyPromise = null;
      }
    });

    this.win = win;
    void this.loadTargetIntoWindow(win, preset);

    return win;
  }

  private async resolveAnchorDip(win: BrowserWindow): Promise<Rect> {
    const { screen } = require('electron') as typeof import('electron');
    try {
      const physRect = await this.getGameRect();
      if (physRect && !win.isDestroyed()) {
        return screen.screenToDipRect(null, physRect);
      }
    } catch (err) {
      this.log?.('pill-game-rect-error', err);
    }
    return screen.getPrimaryDisplay().workArea;
  }

  async reposition(preset: PillPositionPreset): Promise<void> {
    if (this.destroyed || !this.win || this.win.isDestroyed()) return;
    const win = this.win;
    const presetChanged = preset !== this.currentPreset;
    const [anchorDip] = await Promise.all([
      this.resolveAnchorDip(win),
      presetChanged ? this.syncHashPreset(win, preset) : Promise.resolve(),
    ]);
    if (this.destroyed || win.isDestroyed()) return;
    const pos = computePillBounds(anchorDip, preset);
    win.setBounds({ x: pos.x, y: pos.y, width: PILL_WINDOW_WIDTH, height: PILL_WINDOW_HEIGHT });
  }

  private async syncHashPreset(win: BrowserWindow, preset: PillPositionPreset): Promise<void> {
    this.currentPreset = preset;
    if (win.isDestroyed() || win.webContents.isDestroyed()) return;
    const nextHash = `#${normalizeHashWithPos('/pill', preset)}`;
    try {
      await win.webContents.executeJavaScript(`window.location.hash = ${JSON.stringify(nextHash)};`);
    } catch {
      // Non-fatal: pill will pick up preset on next load
    }
  }

  async showPill(event: PillDisplayEvent, preset: PillPositionPreset): Promise<void> {
    if (this.destroyed) return;
    const seq = ++this.showSeq;
    this.clearHideTimer();

    const existed = Boolean(this.win && !this.win.isDestroyed());
    const win = this.ensureWindow(preset);
    const ready = this.readyPromise;
    const presetChanged = existed && preset !== this.currentPreset;
    const [anchorDip] = await Promise.all([
      this.resolveAnchorDip(win),
      (ready ?? Promise.resolve()).then(() =>
        presetChanged ? this.syncHashPreset(win, preset) : undefined,
      ),
    ]);

    if (this.destroyed || seq !== this.showSeq || win.isDestroyed() || win.webContents.isDestroyed()) {
      return;
    }

    const pos = computePillBounds(anchorDip, preset);
    win.setBounds({ x: pos.x, y: pos.y, width: PILL_WINDOW_WIDTH, height: PILL_WINDOW_HEIGHT });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setIgnoreMouseEvents(true, { forward: true });

    win.webContents.send(COACH_IPC_CHANNELS.PILL_DISPLAY, event);
    win.showInactive();

    const hideDelayMs = Math.max(400, Math.round(event.lingerMs) + PILL_HIDE_BUFFER_MS);
    this.hideTimer = setTimeout(() => {
      if (seq === this.showSeq) {
        this.hide();
      }
    }, hideDelayMs);
  }

  hide(): void {
    this.showSeq += 1;
    this.clearHideTimer();
    if (!this.win || this.win.isDestroyed()) return;
    if (this.win.isVisible()) {
      this.win.hide();
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.showSeq += 1;
    this.clearHideTimer();
    if (this.win) {
      const win = this.win;
      this.win = null;
      this.readyPromise = null;
      if (!win.isDestroyed()) {
        win.destroy();
      }
    }
  }

  dispose(): void {
    this.destroy();
  }
}
