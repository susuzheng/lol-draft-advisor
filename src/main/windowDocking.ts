import { execFile } from 'child_process';
import type { BrowserWindow } from 'electron';
import type { WindowPhysicalRect } from '../shared/coachTypes';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WinSize {
  width: number;
  height: number;
}

export interface DisplayLike {
  id: number;
  bounds: Rect;
  workArea: Rect;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function intersectionArea(a: Rect, b: Rect): number {
  const xOverlap = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const yOverlap = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return xOverlap * yOverlap;
}

function pointInRect(px: number, py: number, r: Rect): boolean {
  return px >= r.x && px < r.x + r.width && py >= r.y && py < r.y + r.height;
}

function centerDistanceSq(a: Rect, b: Rect): number {
  const dx = a.x + a.width / 2 - (b.x + b.width / 2);
  const dy = a.y + a.height / 2 - (b.y + b.height / 2);
  return dx * dx + dy * dy;
}

function rectEdgeDistanceSq(a: Rect, b: Rect): number {
  const dx = Math.max(0, a.x - (b.x + b.width), b.x - (a.x + a.width));
  const dy = Math.max(0, a.y - (b.y + b.height), b.y - (a.y + a.height));
  return dx * dx + dy * dy;
}

export function pickReferenceDisplay(
  displays: DisplayLike[],
  referenceRectDip?: Rect | null,
  primaryDisplayId?: number,
): DisplayLike | null {
  if (displays.length === 0) return null;

  if (referenceRectDip) {
    let bestOverlap: DisplayLike | null = null;
    let maxArea = 0;
    for (const d of displays) {
      const area = intersectionArea(d.bounds, referenceRectDip);
      if (area > maxArea) {
        maxArea = area;
        bestOverlap = d;
      }
    }
    if (bestOverlap) return bestOverlap;

    const cx = referenceRectDip.x + referenceRectDip.width / 2;
    const cy = referenceRectDip.y + referenceRectDip.height / 2;
    const containing = displays.find((d) => pointInRect(cx, cy, d.bounds));
    if (containing) return containing;

    let nearest = displays[0];
    let minDist = centerDistanceSq(displays[0].bounds, referenceRectDip);
    for (let i = 1; i < displays.length; i += 1) {
      const dist = centerDistanceSq(displays[i].bounds, referenceRectDip);
      if (dist < minDist) {
        minDist = dist;
        nearest = displays[i];
      }
    }
    return nearest;
  }

  if (primaryDisplayId !== undefined) {
    const primary = displays.find((d) => d.id === primaryDisplayId);
    if (primary) return primary;
  }
  return displays[0];
}

export function pickSecondaryDisplay(
  displays: DisplayLike[],
  referenceRectDip?: Rect | null,
  primaryDisplayId?: number,
): DisplayLike | null {
  if (displays.length <= 1) return null;
  const ref = pickReferenceDisplay(displays, referenceRectDip, primaryDisplayId);
  const others = displays.filter((d) => !ref || d.id !== ref.id);
  if (others.length === 0) return null;
  if (!ref) return others[0];

  others.sort((a, b) => {
    const distDiff = rectEdgeDistanceSq(a.bounds, ref.bounds) - rectEdgeDistanceSq(b.bounds, ref.bounds);
    if (distDiff !== 0) return distDiff;
    return b.workArea.width * b.workArea.height - a.workArea.width * a.workArea.height;
  });
  return others[0];
}

export function isRectOnSecondaryDisplay(
  rect: Rect,
  displays: DisplayLike[],
  referenceRectDip?: Rect | null,
  primaryDisplayId?: number,
): boolean {
  if (displays.length <= 1) return false;
  const ref = pickReferenceDisplay(displays, referenceRectDip, primaryDisplayId);
  const winDisplay = pickReferenceDisplay(displays, rect, primaryDisplayId);
  return Boolean(ref && winDisplay && winDisplay.id !== ref.id);
}

export function computeSecondaryDockBounds(
  secondaryWorkArea: Rect,
  gameDisplayBounds: Rect,
  winSize: WinSize,
  savedPos?: { x: number; y: number } | null,
): Rect {
  const width = Math.max(
    350,
    Math.min(Math.round(winSize.width), Math.max(350, secondaryWorkArea.width - 16)),
  );
  const height = Math.max(
    560,
    Math.min(Math.round(winSize.height), Math.max(560, secondaryWorkArea.height - 24)),
  );
  const minX = secondaryWorkArea.x + 8;
  const maxX = Math.max(minX, secondaryWorkArea.x + secondaryWorkArea.width - width - 8);
  const minY = secondaryWorkArea.y + 8;
  const maxY = Math.max(minY, secondaryWorkArea.y + secondaryWorkArea.height - height - 8);

  if (savedPos) {
    const cx = savedPos.x + width / 2;
    const cy = savedPos.y + height / 2;
    const inWorkArea =
      cx >= secondaryWorkArea.x - 64 &&
      cx <= secondaryWorkArea.x + secondaryWorkArea.width + 64 &&
      cy >= secondaryWorkArea.y - 64 &&
      cy <= secondaryWorkArea.y + secondaryWorkArea.height + 64;
    if (inWorkArea) {
      return {
        x: Math.round(clamp(savedPos.x, minX, maxX)),
        y: Math.round(clamp(savedPos.y, minY, maxY)),
        width,
        height,
      };
    }
  }

  const secCenterX = secondaryWorkArea.x + secondaryWorkArea.width / 2;
  const gameCenterX = gameDisplayBounds.x + gameDisplayBounds.width / 2;
  const isRight =
    secondaryWorkArea.x >= gameDisplayBounds.x + gameDisplayBounds.width - 40 ||
    secCenterX > gameCenterX + 80;
  const isLeft =
    !isRight &&
    (secondaryWorkArea.x + secondaryWorkArea.width <= gameDisplayBounds.x + 40 ||
      secCenterX < gameCenterX - 80);

  const rawX = isRight
    ? secondaryWorkArea.x + 16
    : isLeft
      ? secondaryWorkArea.x + secondaryWorkArea.width - width - 16
      : secondaryWorkArea.x + secondaryWorkArea.width - width - 16;
  const rawY = secondaryWorkArea.y + Math.round((secondaryWorkArea.height - height) / 2);

  return {
    x: Math.round(clamp(rawX, minX, maxX)),
    y: Math.round(clamp(rawY, minY, maxY)),
    width,
    height,
  };
}

function applyBoundsDpiSafe(win: BrowserWindow, bounds: Rect): void {
  win.setBounds(bounds);
  const actual = win.getBounds();
  if (Math.abs(actual.width - bounds.width) > 4 || Math.abs(actual.height - bounds.height) > 4) {
    win.setBounds(bounds);
  }
}

/**
 * Computes window top-left DIP coordinates docked beside the League client window.
 * Priority: right edge of client -> left edge of client -> inside right edge of display workArea.
 */
export function computeDockedBounds(
  clientDip: Rect,
  workArea: Rect,
  winSize: WinSize,
  gap = 8,
): { x: number; y: number } {
  const workRight = workArea.x + workArea.width;
  const workBottom = workArea.y + workArea.height;

  const rightX = clientDip.x + clientDip.width + gap;
  const leftX = clientDip.x - winSize.width - gap;

  let x: number;
  if (rightX + winSize.width <= workRight) {
    x = rightX;
  } else if (leftX >= workArea.x) {
    x = leftX;
  } else {
    x = Math.max(workArea.x, workRight - winSize.width - 12);
  }

  const minY = workArea.y + 8;
  const maxY = Math.max(minY, workBottom - winSize.height - 8);
  const y = clamp(clientDip.y, minY, maxY);

  return {
    x: Math.round(x),
    y: Math.round(y),
  };
}

function buildWin32RectScript(processName: 'LeagueClientUx' | 'League of Legends'): string {
  return `
$ErrorActionPreference = 'SilentlyContinue'
$proc = Get-Process -Name '${processName}' -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $proc) { exit 0 }
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class WinBounds {
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [DllImport("user32.dll")]
  public static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);
  [DllImport("user32.dll")]
  public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")]
  public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")]
  public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("dwmapi.dll")]
  public static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out RECT pvAttribute, int cbAttribute);
}
"@
try { if (-not [WinBounds]::SetProcessDpiAwarenessContext([IntPtr](-4))) { [void][WinBounds]::SetProcessDPIAware() } } catch { try { [void][WinBounds]::SetProcessDPIAware() } catch {} }
$h = $proc.MainWindowHandle
if ([WinBounds]::IsIconic($h)) { exit 0 }
$r = New-Object WinBounds+RECT
$hr = [WinBounds]::DwmGetWindowAttribute($h, 9, [ref]$r, [Runtime.InteropServices.Marshal]::SizeOf($r))
if ($hr -ne 0) {
  if (-not [WinBounds]::GetWindowRect($h, [ref]$r)) { exit 0 }
}
$w = $r.Right - $r.Left
$ht = $r.Bottom - $r.Top
if ($w -lt 200 -or $ht -lt 200) { exit 0 }
Write-Output ("$($r.Left),$($r.Top),$w,$ht")
`.trim();
}

function queryProcessPhysicalRect(
  processName: 'LeagueClientUx' | 'League of Legends',
  log?: (event: string, detail?: unknown) => void,
): Promise<WindowPhysicalRect | null> {
  if (process.platform !== 'win32') return Promise.resolve(null);

  const script = buildWin32RectScript(processName);
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: 3500, windowsHide: true, maxBuffer: 64 * 1024 },
      (err, stdout) => {
        if (err) {
          log?.('win32-rect-error', { processName, message: err.message });
          resolve(null);
          return;
        }
        if (!stdout) {
          resolve(null);
          return;
        }
        const match = stdout.trim().match(/^(-?\d+),(-?\d+),(\d+),(\d+)$/);
        if (!match) {
          resolve(null);
          return;
        }
        const rect: WindowPhysicalRect = {
          x: Number(match[1]),
          y: Number(match[2]),
          width: Number(match[3]),
          height: Number(match[4]),
        };
        if (rect.width < 200 || rect.height < 200) {
          resolve(null);
          return;
        }
        resolve(rect);
      },
    );
  });
}

/**
 * Returns the physical-pixel bounding rect of the visible LeagueClientUx window on Windows,
 * or null if not running, minimized, or non-Windows.
 */
export function getLeagueClientPhysicalRect(): Promise<Rect | null> {
  return queryProcessPhysicalRect('LeagueClientUx');
}

/**
 * Returns the physical-pixel bounding rect of the visible in-game League of Legends window
 * (League of Legends.exe, NOT LeagueClientUx) on Windows, or null if not running, minimized,
 * zero-size, or non-Windows.
 */
export function getLeagueGamePhysicalRect(
  log?: (event: string, detail?: unknown) => void,
): Promise<WindowPhysicalRect | null> {
  return queryProcessPhysicalRect('League of Legends', log);
}

/**
 * Docks an Electron BrowserWindow beside the active LeagueClientUx window using DPI-safe DIP conversion.
 */
export async function dockWindowBesideLoL(
  win: BrowserWindow,
  log?: (event: string, detail?: unknown) => void,
): Promise<boolean> {
  if (!win || win.isDestroyed()) return false;
  try {
    const physRect = await getLeagueClientPhysicalRect();
    if (!physRect || win.isDestroyed()) {
      log?.('dock-skipped', { reason: physRect ? 'window-destroyed' : 'client-rect-unavailable' });
      return false;
    }

    // Dynamic require keeps pure helpers importable in Vitest without Electron runtime
    const { screen } = require('electron') as typeof import('electron');
    const clientDip = screen.screenToDipRect(null, physRect);
    const display = screen.getDisplayMatching(clientDip);
    const [winW, winH] = win.getSize();
    const targetW = Math.min(Math.max(winW, 350), Math.max(350, display.workArea.width - 16));
    const targetH = Math.min(Math.max(winH, 560), Math.max(560, display.workArea.height - 16));
    const pos = computeDockedBounds(clientDip, display.workArea, { width: targetW, height: targetH }, 8);

    applyBoundsDpiSafe(win, { x: pos.x, y: pos.y, width: targetW, height: targetH });
    log?.('docked-beside-lol', {
      physRect,
      clientDip,
      workArea: display.workArea,
      pos,
      winSize: { width: targetW, height: targetH },
    });
    return true;
  } catch (err) {
    log?.('dock-failed', err);
    return false;
  }
}

/**
 * Docks an Electron BrowserWindow onto a secondary display near the game monitor edge,
 * honoring a saved manual drag position when still within the secondary work area.
 */
export async function dockWindowToSecondaryDisplay(
  win: BrowserWindow,
  savedPos?: { x: number; y: number } | null,
  log?: (event: string, detail?: unknown) => void,
): Promise<{ docked: boolean; displayId?: number; bounds?: Rect; reason?: string }> {
  if (!win || win.isDestroyed()) return { docked: false, reason: 'window-destroyed' };
  try {
    const { screen } = require('electron') as typeof import('electron');
    const displays = screen.getAllDisplays();
    if (displays.length <= 1) {
      return { docked: false, reason: 'single-display' };
    }

    const physRect = (await getLeagueGamePhysicalRect(log)) ?? (await getLeagueClientPhysicalRect());
    if (win.isDestroyed()) {
      return { docked: false, reason: 'window-destroyed' };
    }

    const refDip = physRect ? screen.screenToDipRect(null, physRect) : null;
    const primaryId = screen.getPrimaryDisplay().id;
    const gameDisplay =
      pickReferenceDisplay(displays, refDip, primaryId) ?? screen.getPrimaryDisplay();
    const secondary = pickSecondaryDisplay(displays, refDip, primaryId);
    if (!secondary) {
      return { docked: false, reason: 'no-secondary-display' };
    }

    const [curW, curH] = win.getSize();
    const bounds = computeSecondaryDockBounds(
      secondary.workArea,
      gameDisplay.bounds,
      { width: curW || 410, height: curH || 780 },
      savedPos,
    );
    applyBoundsDpiSafe(win, bounds);
    log?.('docked-to-secondary-display', {
      gameDisplayId: gameDisplay.id,
      secondaryDisplayId: secondary.id,
      secondaryWorkArea: secondary.workArea,
      bounds,
      usedSavedPos: Boolean(savedPos),
    });
    return { docked: true, displayId: secondary.id, bounds };
  } catch (err) {
    log?.('secondary-dock-failed', err);
    return { docked: false, reason: err instanceof Error ? err.message : String(err) };
  }
}
