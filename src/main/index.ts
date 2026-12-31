import { app, BrowserWindow, globalShortcut, ipcMain, Menu, nativeImage, screen, Tray } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import {
  COACH_IPC_CHANNELS,
  getHotkeyPresetConfig,
  type CoachHotkeyPreset,
  type CoachStatusState,
  type LcuGameflowMatchInfo,
  type LiveGameSnapshot,
  type LiveSimAction,
  type PillDisplayEvent,
  type TtsAudioPayload,
} from '../shared/coachTypes';
import type {
  AppSettings,
  DraftState,
  InitStatePayload,
  LlmRerankResult,
  LlmStatusEvent,
  PatchSnapshot,
  QuantAnalysisResult,
} from '../shared/types';
import { computeCanonicalCacheKey, selectAdaptiveRoute } from '../shared/llmRouting';
import { checkForAppUpdate } from './appUpdater';
import { AugmentCatalog } from './augmentCatalog';
import { AugmentOcrService } from './augmentOcr';
import { launchCliSetupTerminal, openAllowedExternalUrl } from './cliSetupLauncher';
import { disposeCoachGateway } from './coachLlmGateway';
import { CoachMemoryStore } from './coachMemoryStore';
import { CoachOrchestrator } from './coachOrchestrator';
import { LcuWatcher } from './lcuWatcher';
import { LiveClientWatcher } from './liveClientWatcher';
import {
  detectCliTools,
  disposeAgyPool,
  getActiveModelLabel,
  listAgyModels,
  prewarmAgyPool,
  runLlmRerank,
  testLlmConnection,
} from './llmProviders';
import { selectPreferredPatchSnapshot } from './patchSelection';
import { fetchAndBuildPatchSnapshot } from './patchUpdater';
import { PillWindowController } from './pillWindow';
import { loadSettings, updateSettings, watchSettingsFile } from './settingsStore';
import { TtsService } from './ttsService';
import { loadUserPlaybook, watchUserPlaybook } from './userPlaybook';
import {
  dockWindowBesideLoL,
  dockWindowToSecondaryDisplay,
  getLeagueGamePhysicalRect,
  isRectOnSecondaryDisplay,
} from './windowDocking';

const MAX_SESSION_LLM_CACHE = 40;
const IN_GAME_HOTKEY_PHASES: ReadonlySet<string> = new Set([
  'GameStart',
  'InProgress',
  'Reconnect',
]);

const DEFAULT_COACH_STATE: CoachStatusState = {
  phase: 'standby',
  matchId: null,
  liveConnected: false,
  simActive: false,
  muted: false,
  hotkeysActive: false,
  hotkeyStatus: {
    askNow: false,
    augmentScan: false,
    muteToggle: false,
  },
  gamePlanStatus: 'idle',
  gamePlan: null,
  liveBusy: false,
  liveGameTimeSec: 0,
  recentUtterances: [],
  debriefStatus: 'idle',
  debriefDeathTimesSec: [],
  debriefDurationSec: 0,
  debrief: null,
  lastHabit: null,
};

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let currentPatch: PatchSnapshot | null = null;
let lcuWatcher: LcuWatcher | null = null;
let liveClientWatcher: LiveClientWatcher | null = null;
let ttsService: TtsService | null = null;
let augmentCatalog: AugmentCatalog | null = null;
let augmentOcr: AugmentOcrService | null = null;
let coachMemoryStore: CoachMemoryStore | null = null;
let coachOrchestrator: CoachOrchestrator | null = null;
let pillWindow: PillWindowController | null = null;
let activeLlmAbort: AbortController | null = null;
let activeLlmRequestKey: string | null = null;
let isQuitting = false;
let shownForDraft = false;
let shownForDebrief = false;
let shownOnSecondary = false;
let secondaryMoveSaveTimer: NodeJS.Timeout | null = null;
let stopSettingsWatcher: (() => void) | null = null;
let stopPlaybookWatcher: (() => void) | null = null;
let activeDraftSeq = 0;
let gameflowVisSeq = 0;
let currentGameflowPhase = 'None';
let currentLiveMatchId: string | null = null;
let lastLiveSnapshot: LiveGameSnapshot | null = null;
let hotkeysRegistered = false;
let registeredHotkeyPreset: CoachHotkeyPreset | null = null;
let lastHotkeyStatusSig = '';

const sessionLlmCache = new Map<string, { result: LlmRerankResult; tierRank: number; cachedAt: number }>();

function clearSessionLlmCache(): void {
  sessionLlmCache.clear();
}

function setSessionLlmCacheEntry(cacheKey: string, result: LlmRerankResult, tierRank: number): void {
  if (sessionLlmCache.has(cacheKey)) {
    sessionLlmCache.delete(cacheKey);
  }
  while (sessionLlmCache.size >= MAX_SESSION_LLM_CACHE) {
    const oldestKey = sessionLlmCache.keys().next().value;
    if (oldestKey === undefined) break;
    sessionLlmCache.delete(oldestKey);
  }
  sessionLlmCache.set(cacheKey, { result, tierRank, cachedAt: Date.now() });
}

function isBackgroundArgs(argv: string[]): boolean {
  return argv.includes('--background') || argv.includes('--tray');
}

const startInBackground = isBackgroundArgs(process.argv);

const MAX_MAIN_LOG_BYTES = 512 * 1024;

function formatLogDetail(detail: unknown): string {
  if (detail === undefined) return '';
  if (detail instanceof Error) {
    return detail.stack || `${detail.name}: ${detail.message}`;
  }
  if (typeof detail === 'string') return detail;
  try {
    return JSON.stringify(detail);
  } catch {
    return String(detail);
  }
}

function logMain(event: string, detail?: unknown): void {
  try {
    const logPath = path.join(app.getPath('userData'), 'main.log');
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    try {
      const stat = fs.statSync(logPath);
      if (stat.size > MAX_MAIN_LOG_BYTES) {
        try {
          fs.renameSync(logPath, `${logPath}.old`);
        } catch {
          fs.writeFileSync(logPath, '', 'utf8');
        }
      }
    } catch {
      // File may not exist yet
    }
    const suffix = detail !== undefined ? ` | ${formatLogDetail(detail)}` : '';
    fs.appendFileSync(logPath, `[${new Date().toISOString()}] ${event}${suffix}\n`, 'utf8');
  } catch {
    // Never throw on log failure
  }
}

process.on('uncaughtException', (err) => {
  logMain('uncaughtException', err);
});

process.on('unhandledRejection', (reason) => {
  logMain('unhandledRejection', reason);
});

function isValidPatchSnapshot(data: unknown): data is PatchSnapshot {
  if (!data || typeof data !== 'object') return false;
  const obj = data as Partial<PatchSnapshot>;
  return (
    typeof obj.ddVersion === 'string' &&
    typeof obj.shortPatch === 'string' &&
    Boolean(obj.champions && typeof obj.champions === 'object') &&
    Array.isArray(obj.botChampionIds) &&
    Array.isArray(obj.supportChampionIds)
  );
}

function getUserDataPatchPath(): string {
  return path.join(app.getPath('userData'), 'patch_latest.json');
}

function readPatchSnapshotFile(filePath: string): PatchSnapshot | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (isValidPatchSnapshot(parsed)) {
      return parsed;
    }
  } catch (err) {
    console.warn(`[main] Failed to read patch snapshot at ${filePath}:`, err);
  }
  return null;
}

function loadPatchSnapshotFromDisk(): PatchSnapshot | null {
  const userDataPath = getUserDataPatchPath();
  const userDataSnap = readPatchSnapshotFile(userDataPath);

  const bundledCandidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'data', 'patch_latest.json') : '',
    path.join(__dirname, '../../data/patch_latest.json'),
    path.join(process.cwd(), 'data', 'patch_latest.json'),
  ].filter(Boolean);

  let bundledSnap: PatchSnapshot | null = null;
  let bundledPath = '';
  for (const filePath of bundledCandidates) {
    const snap = readPatchSnapshotFile(filePath);
    if (snap) {
      bundledSnap = snap;
      bundledPath = filePath;
      break;
    }
  }

  const chosen = selectPreferredPatchSnapshot(userDataSnap, bundledSnap);
  if (chosen) {
    const sourcePath = chosen === userDataSnap ? userDataPath : bundledPath;
    console.log(
      `[main] Loaded patch snapshot ${chosen.ddVersion} (${chosen.region}) from ${sourcePath}` +
        (userDataSnap && bundledSnap
          ? ` [userData=${userDataSnap.ddVersion}/${userDataSnap.region}, bundled=${bundledSnap.ddVersion}/${bundledSnap.region}]`
          : ''),
    );
    return chosen;
  }

  console.warn('[main] No patch_latest.json found on disk.');
  return null;
}

function savePatchSnapshotToUserData(snapshot: PatchSnapshot): void {
  const filePath = getUserDataPatchPath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  const payload = JSON.stringify(snapshot);
  try {
    fs.writeFileSync(tmpPath, payload, 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch {
    fs.writeFileSync(filePath, payload, 'utf8');
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup errors
    }
  }
}

function sendToRenderer<T>(channel: string, payload: T): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const wc = mainWindow.webContents;
  if (wc.isDestroyed()) return;
  wc.send(channel, payload);
}

function emitLlmStatus(event: LlmStatusEvent): void {
  sendToRenderer('llm-status', event);
}

function cancelInFlightLlm(emitEvent: boolean): void {
  if (!activeLlmAbort) return;
  const prevController = activeLlmAbort;
  const prevKey = activeLlmRequestKey;
  activeLlmAbort = null;
  activeLlmRequestKey = null;
  prevController.abort();
  if (emitEvent && prevKey) {
    emitLlmStatus({
      state: 'cancelled',
      requestKey: prevKey,
    });
  }
}

function resolveAppIconPath(): string | undefined {
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'icon.ico') : '',
    path.join(__dirname, '../../build/icon.ico'),
    path.join(process.cwd(), 'build/icon.ico'),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p));
}

function showWindowManually(): void {
  shownForDraft = false;
  shownOnSecondary = false;
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow(loadSettings(), false);
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  refreshTrayMenu();
}

function hideWindowToTray(): void {
  shownForDraft = false;
  shownForDebrief = false;
  shownOnSecondary = false;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.hide();
  refreshTrayMenu();
}

async function applyInGameWindowPlacement(visSeq: number, reasonPhase: string): Promise<void> {
  const settings = loadSettings();
  const simActive = Boolean(coachOrchestrator?.getState().simActive);
  if (simActive) return;

  if (settings.coachInGameDisplay === 'secondary-auto') {
    if (!mainWindow || mainWindow.isDestroyed()) {
      createMainWindow(settings, true);
    }
    const win = mainWindow;
    if (!win || win.isDestroyed()) return;
    const res = await dockWindowToSecondaryDisplay(win, settings.coachSecondaryPos, logMain);
    if (visSeq !== gameflowVisSeq || !mainWindow || mainWindow.isDestroyed()) return;
    if (res.docked) {
      shownOnSecondary = true;
      shownForDraft = false;
      if (mainWindow.isMinimized()) mainWindow.restore();
      if (loadSettings().alwaysOnTop) {
        mainWindow.setAlwaysOnTop(true, 'floating');
      }
      mainWindow.showInactive();
      refreshTrayMenu();
      logMain('main-window-docked-secondary-ingame', {
        phase: reasonPhase,
        displayId: res.displayId,
        bounds: res.bounds,
      });
      return;
    }
  }

  if (
    mainWindow &&
    !mainWindow.isDestroyed() &&
    mainWindow.isVisible() &&
    (shownForDraft || shownOnSecondary || settings.alwaysOnTop)
  ) {
    hideWindowToTray();
    logMain('main-window-auto-hidden-ingame', {
      phase: reasonPhase,
      mode: settings.coachInGameDisplay,
    });
  }
}

function emitPillEvent(event: PillDisplayEvent): void {
  const settings = loadSettings();
  if (!settings.coachSubtitleEnabled) return;
  void pillWindow?.showPill(event, settings.coachSubtitlePosition);
}

function emitCoachTts(payload: TtsAudioPayload): void {
  sendToRenderer(COACH_IPC_CHANNELS.TTS_AUDIO, payload);
}

function unregisterCoachHotkeys(notifyOrchestrator = true, presetOverride?: CoachHotkeyPreset): void {
  try {
    globalShortcut.unregisterAll();
  } catch (err) {
    logMain('hotkey-unregister-error', err);
  }
  const wasActive = hotkeysRegistered;
  hotkeysRegistered = false;
  registeredHotkeyPreset = null;
  const preset = presetOverride ?? loadSettings().coachHotkeyPreset;
  const sig = `false|${preset}|false|false|false`;
  if (notifyOrchestrator && (wasActive || sig !== lastHotkeyStatusSig)) {
    lastHotkeyStatusSig = sig;
    coachOrchestrator?.setHotkeyStatus(
      false,
      {
        askNow: false,
        augmentScan: false,
        muteToggle: false,
      },
      preset,
    );
  }
}

function syncCoachHotkeys(): void {
  const settings = loadSettings();
  const preset = settings.coachHotkeyPreset;
  const hotkeyCfg = getHotkeyPresetConfig(preset);
  const simActive = Boolean(coachOrchestrator?.getState().simActive);
  const shouldBeActive = IN_GAME_HOTKEY_PHASES.has(currentGameflowPhase) || simActive;

  if (!shouldBeActive) {
    const inactiveSig = `false|${preset}|false|false|false`;
    if (hotkeysRegistered || lastHotkeyStatusSig !== inactiveSig) {
      unregisterCoachHotkeys(true, preset);
      logMain('coach-hotkeys-unregistered', { phase: currentGameflowPhase, simActive, preset });
    }
    return;
  }

  if (hotkeysRegistered && registeredHotkeyPreset === preset) return;

  if (hotkeysRegistered) {
    try {
      globalShortcut.unregisterAll();
    } catch (err) {
      logMain('hotkey-unregister-error', err);
    }
    hotkeysRegistered = false;
    registeredHotkeyPreset = null;
  }

  let askNow = false;
  let augmentScan = false;
  let muteToggle = false;
  try {
    askNow = globalShortcut.register(hotkeyCfg.askNow, () => {
      void coachOrchestrator?.triggerAskNow();
    });
  } catch (err) {
    logMain('hotkey-register-failed', { key: hotkeyCfg.askNow, preset, err });
  }
  try {
    augmentScan = globalShortcut.register(hotkeyCfg.augmentScan, () => {
      void coachOrchestrator?.triggerAugmentScan();
    });
  } catch (err) {
    logMain('hotkey-register-failed', { key: hotkeyCfg.augmentScan, preset, err });
  }
  try {
    muteToggle = globalShortcut.register(hotkeyCfg.muteToggle, () => {
      coachOrchestrator?.toggleMute();
    });
  } catch (err) {
    logMain('hotkey-register-failed', { key: hotkeyCfg.muteToggle, preset, err });
  }

  hotkeysRegistered = true;
  registeredHotkeyPreset = preset;
  const status = { askNow, augmentScan, muteToggle };
  const sig = `true|${preset}|${askNow}|${augmentScan}|${muteToggle}`;
  if (sig !== lastHotkeyStatusSig) {
    lastHotkeyStatusSig = sig;
    coachOrchestrator?.setHotkeyStatus(true, status, preset);
  }
  logMain('coach-hotkeys-registered', { phase: currentGameflowPhase, simActive, preset, ...status });
}

function handleGameflowPhaseUpdate(info: LcuGameflowMatchInfo): void {
  const prevPhase = currentGameflowPhase;
  currentGameflowPhase = info.phase || 'None';
  const isInGame = IN_GAME_HOTKEY_PHASES.has(currentGameflowPhase);
  const wasInGame = IN_GAME_HOTKEY_PHASES.has(prevPhase);

  if (isInGame) {
    const resolvedMatchId =
      typeof info.gameId === 'number' && info.gameId > 0
        ? `lcu-${info.gameId}`
        : currentLiveMatchId ?? `live-${Date.now()}`;
    if (!wasInGame) {
      lastLiveSnapshot = null;
      liveClientWatcher?.resetMatch();
      currentLiveMatchId = resolvedMatchId;
      liveClientWatcher?.setActiveMatchHint(resolvedMatchId, info.gameMode ?? undefined);
      liveClientWatcher?.start();

      shownForDebrief = false;
      activeDraftSeq += 1;
      const visSeq = ++gameflowVisSeq;
      void applyInGameWindowPlacement(visSeq, currentGameflowPhase);
    } else if (resolvedMatchId !== currentLiveMatchId) {
      currentLiveMatchId = resolvedMatchId;
      liveClientWatcher?.setActiveMatchHint(resolvedMatchId, info.gameMode ?? undefined);
    }
  } else {
    if (wasInGame) {
      lastLiveSnapshot = null;
      liveClientWatcher?.stop();
    }
    if (currentGameflowPhase === 'ChampSelect') {
      shownForDebrief = false;
      currentLiveMatchId = null;
    } else if (
      currentGameflowPhase === 'PreEndOfGame' ||
      currentGameflowPhase === 'EndOfGame'
    ) {
      const settings = loadSettings();
      if (settings.coachPostGameEnabled && !shownForDebrief) {
        shownForDebrief = true;
        shownForDraft = false;
        if (shownOnSecondary && mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
          refreshTrayMenu();
          logMain('main-window-kept-secondary-debrief', { phase: currentGameflowPhase });
        } else {
          const visSeq = ++gameflowVisSeq;
          void (async () => {
            if (!mainWindow || mainWindow.isDestroyed()) {
              createMainWindow(loadSettings(), false);
              if (mainWindow && !mainWindow.isDestroyed()) {
                await dockWindowBesideLoL(mainWindow, logMain);
              }
              return;
            }
            const curSettings = loadSettings();
            if (mainWindow.isMinimized()) mainWindow.restore();
            await dockWindowBesideLoL(mainWindow, logMain);
            if (visSeq !== gameflowVisSeq || !mainWindow || mainWindow.isDestroyed()) return;
            if (curSettings.alwaysOnTop) {
              mainWindow.setAlwaysOnTop(true, 'floating');
            }
            mainWindow.showInactive();
            mainWindow.moveTop();
            refreshTrayMenu();
            logMain('main-window-reshown-debrief', { phase: currentGameflowPhase });
          })();
        }
      }
    } else if (
      currentGameflowPhase === 'Lobby' ||
      currentGameflowPhase === 'None' ||
      currentGameflowPhase === 'Matchmaking'
    ) {
      if (wasInGame && shownOnSecondary && !shownForDebrief && loadSettings().autoHideToTray) {
        hideWindowToTray();
        logMain('main-window-auto-hidden-post-leave', { phase: currentGameflowPhase });
      }
      currentLiveMatchId = null;
    }
  }

  coachOrchestrator?.handleGameflowMatchInfo(info);
  syncCoachHotkeys();
}

function cleanupCoachResources(): void {
  stopSettingsWatcher?.();
  stopSettingsWatcher = null;
  stopPlaybookWatcher?.();
  stopPlaybookWatcher = null;
  cancelInFlightLlm(false);
  unregisterCoachHotkeys(false);
  liveClientWatcher?.stop();
  coachOrchestrator?.dispose();
  augmentOcr?.dispose();
  pillWindow?.destroy();
  disposeAgyPool();
  disposeCoachGateway();
  lcuWatcher?.stop();
}

function syncLcuModeFilter(settings: AppSettings): void {
  lcuWatcher?.setModeFilter({
    srDraft: settings.autoShowSrDraft,
    aram: settings.autoShowAram,
    arena: settings.autoShowArena,
  });
}

function refreshTrayMenu(): void {
  if (!tray || tray.isDestroyed()) return;
  const settings = loadSettings();
  const visible = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible());
  const menu = Menu.buildFromTemplate([
    {
      label: visible ? '隐藏到托盘' : '显示窗口',
      click: () => {
        if (visible) {
          hideWindowToTray();
        } else {
          showWindowManually();
        }
      },
    },
    { type: 'separator' },
    {
      label: '峡谷征召',
      type: 'checkbox',
      checked: settings.autoShowSrDraft,
      click: (item) => {
        const next = updateSettings({ autoShowSrDraft: item.checked });
        syncLcuModeFilter(next);
        sendToRenderer('settings-updated', next);
        refreshTrayMenu();
      },
    },
    {
      label: '大乱斗 / 海克斯',
      type: 'checkbox',
      checked: settings.autoShowAram,
      click: (item) => {
        const next = updateSettings({ autoShowAram: item.checked });
        syncLcuModeFilter(next);
        sendToRenderer('settings-updated', next);
        refreshTrayMenu();
      },
    },
    {
      label: '斗魂竞技场',
      type: 'checkbox',
      checked: settings.autoShowArena,
      click: (item) => {
        const next = updateSettings({ autoShowArena: item.checked });
        syncLcuModeFilter(next);
        sendToRenderer('settings-updated', next);
        refreshTrayMenu();
      },
    },
    { type: 'separator' },
    {
      label: '局内停靠副屏',
      type: 'checkbox',
      checked: settings.coachInGameDisplay === 'secondary-auto',
      click: (item) => {
        const next = updateSettings({
          coachInGameDisplay: item.checked ? 'secondary-auto' : 'tray',
        });
        sendToRenderer('settings-updated', next);
        refreshTrayMenu();
        if (
          IN_GAME_HOTKEY_PHASES.has(currentGameflowPhase) &&
          !coachOrchestrator?.getState().simActive
        ) {
          const visSeq = ++gameflowVisSeq;
          void applyInGameWindowPlacement(visSeq, currentGameflowPhase);
        }
      },
    },
    {
      label: '关闭时隐藏到托盘',
      type: 'checkbox',
      checked: settings.autoHideToTray,
      click: (item) => {
        const next = updateSettings({ autoHideToTray: item.checked });
        sendToRenderer('settings-updated', next);
        refreshTrayMenu();
      },
    },
    { type: 'separator' },
    {
      label: '退出 LoL Draft Advisor',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
}

function setupTray(): void {
  if (tray && !tray.isDestroyed()) return;
  const iconPath = resolveAppIconPath();
  let image = iconPath ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
  if (image.isEmpty()) {
    logMain('tray icon empty or missing', { iconPath });
  }
  try {
    tray = new Tray(image);
    tray.setToolTip('LoL Draft Advisor · 多模式选人助手');
    tray.on('click', () => {
      if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && mainWindow.isFocused()) {
        hideWindowToTray();
      } else {
        showWindowManually();
      }
    });
    refreshTrayMenu();
  } catch (err) {
    logMain('tray setup failed', err);
    tray = null;
  }
}

function createMainWindow(settings: AppSettings, allowHiddenStart = false): void {
  const iconPath = resolveAppIconPath();
  mainWindow = new BrowserWindow({
    title: 'LoL Draft Advisor',
    ...(iconPath ? { icon: iconPath } : {}),
    width: 410,
    height: 780,
    minWidth: 350,
    minHeight: 560,
    frame: false,
    alwaysOnTop: settings.alwaysOnTop,
    backgroundColor: '#0d1015',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  if (settings.alwaysOnTop) {
    mainWindow.setAlwaysOnTop(true, 'floating');
  }

  logMain('window created', { alwaysOnTop: settings.alwaysOnTop, allowHiddenStart });

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    logMain('render-process-gone', details);
  });

  mainWindow.once('ready-to-show', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const curSettings = loadSettings();
    const shouldStayHidden =
      allowHiddenStart &&
      curSettings.autoHideToTray &&
      !lcuWatcher?.getStatus().inChampSelect;
    if (shouldStayHidden) {
      logMain('started hidden in tray');
      refreshTrayMenu();
      return;
    }
    mainWindow.show();
    refreshTrayMenu();
  });

  mainWindow.on('show', () => refreshTrayMenu());
  mainWindow.on('hide', () => refreshTrayMenu());

  mainWindow.on('close', (event) => {
    if (!isQuitting && loadSettings().autoHideToTray) {
      event.preventDefault();
      hideWindowToTray();
      logMain('window hidden to tray');
    }
  });

  mainWindow.on('moved', () => {
    if (isQuitting || !mainWindow || mainWindow.isDestroyed()) return;
    if (!IN_GAME_HOTKEY_PHASES.has(currentGameflowPhase) && !shownOnSecondary) return;
    if (secondaryMoveSaveTimer) clearTimeout(secondaryMoveSaveTimer);
    secondaryMoveSaveTimer = setTimeout(() => {
      secondaryMoveSaveTimer = null;
      if (isQuitting || !mainWindow || mainWindow.isDestroyed()) return;
      if (!IN_GAME_HOTKEY_PHASES.has(currentGameflowPhase) && !shownOnSecondary) return;
      const bounds = mainWindow.getBounds();
      const displays = screen.getAllDisplays();
      const primaryId = screen.getPrimaryDisplay().id;
      if (isRectOnSecondaryDisplay(bounds, displays, null, primaryId)) {
        const prevPos = loadSettings().coachSecondaryPos;
        if (!prevPos || prevPos.x !== bounds.x || prevPos.y !== bounds.y) {
          updateSettings({ coachSecondaryPos: { x: bounds.x, y: bounds.y } });
          logMain('saved-secondary-pos', { x: bounds.x, y: bounds.y });
        }
      }
    }, 450);
  });

  mainWindow.on('closed', () => {
    if (secondaryMoveSaveTimer) {
      clearTimeout(secondaryMoveSaveTimer);
      secondaryMoveSaveTimer = null;
    }
    logMain('window closed');
    mainWindow = null;
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../../dist/index.html'));
  }
}

async function fetchRemotePatchSnapshot(url: string): Promise<PatchSnapshot> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} fetching remote patch feed`);
    }
    const data = (await res.json()) as unknown;
    if (!isValidPatchSnapshot(data)) {
      throw new Error('远端版本数据格式校验失败');
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

function applySettingsSideEffects(prev: AppSettings, next: AppSettings): void {
  if (mainWindow && !mainWindow.isDestroyed() && next.alwaysOnTop !== prev.alwaysOnTop) {
    mainWindow.setAlwaysOnTop(next.alwaysOnTop, next.alwaysOnTop ? 'floating' : 'normal');
  }
  if (next.customLockfilePath !== prev.customLockfilePath) {
    lcuWatcher?.setCustomLockfilePath(next.customLockfilePath);
  }
  if (
    next.agyPath !== prev.agyPath ||
    next.codexPath !== prev.codexPath ||
    next.claudePath !== prev.claudePath
  ) {
    disposeAgyPool();
    disposeCoachGateway();
  }
  const prevExcl = [...prev.excludedChampIds].sort((a, b) => a - b).join(',');
  const nextExcl = [...next.excludedChampIds].sort((a, b) => a - b).join(',');
  if (
    next.provider !== prev.provider ||
    next.agyRoutingMode !== prev.agyRoutingMode ||
    next.agyModel !== prev.agyModel ||
    next.agyEffort !== prev.agyEffort ||
    next.codexRoutingMode !== prev.codexRoutingMode ||
    next.codexModel !== prev.codexModel ||
    next.codexEffort !== prev.codexEffort ||
    next.claudeRoutingMode !== prev.claudeRoutingMode ||
    next.claudeModel !== prev.claudeModel ||
    next.claudeEffort !== prev.claudeEffort ||
    next.httpApiFormat !== prev.httpApiFormat ||
    next.httpModel !== prev.httpModel ||
    next.patchRegion !== prev.patchRegion ||
    next.includeApc !== prev.includeApc ||
    nextExcl !== prevExcl
  ) {
    clearSessionLlmCache();
  }
  if (
    next.autoShowSrDraft !== prev.autoShowSrDraft ||
    next.autoShowAram !== prev.autoShowAram ||
    next.autoShowArena !== prev.autoShowArena
  ) {
    syncLcuModeFilter(next);
    refreshTrayMenu();
  } else if (next.autoHideToTray !== prev.autoHideToTray) {
    refreshTrayMenu();
  }
  if (next.coachSubtitlePosition !== prev.coachSubtitlePosition) {
    void pillWindow?.reposition(next.coachSubtitlePosition);
  }
  if (!next.coachSubtitleEnabled && prev.coachSubtitleEnabled) {
    pillWindow?.hide();
  }
  if (next.coachHotkeyPreset !== prev.coachHotkeyPreset) {
    syncCoachHotkeys();
  }
  if (next.coachInGameDisplay !== prev.coachInGameDisplay) {
    refreshTrayMenu();
    if (
      IN_GAME_HOTKEY_PHASES.has(currentGameflowPhase) &&
      !coachOrchestrator?.getState().simActive
    ) {
      const visSeq = ++gameflowVisSeq;
      void applyInGameWindowPlacement(visSeq, currentGameflowPhase);
    }
  }
}

function registerIpcHandlers(): void {
  ipcMain.handle('get-init-state', async (): Promise<InitStatePayload> => {
    const settings = loadSettings();
    const cliStatus = await detectCliTools(settings, { skipAuthCheck: true });
    return {
      settings,
      patch: currentPatch,
      lcuStatus: lcuWatcher?.getStatus() ?? {
        connected: false,
        inChampSelect: false,
        message: '等待英雄联盟客户端启动...',
      },
      draft: lcuWatcher?.getLastDraft() ?? null,
      cliStatus,
    };
  });

  ipcMain.handle('update-settings', (_event, partial: Partial<AppSettings>): AppSettings => {
    const prev = loadSettings();
    const next = updateSettings(partial);
    applySettingsSideEffects(prev, next);
    return next;
  });

  ipcMain.handle('check-app-update', async (_event, force?: boolean) => {
    return checkForAppUpdate(app.getVersion(), { force: Boolean(force) });
  });

  ipcMain.handle('detect-clis', async () => {
    const settings = loadSettings();
    return detectCliTools(settings);
  });

  ipcMain.handle(
    'launch-cli-setup',
    async (
      _event,
      provider: 'agy-cli' | 'codex-cli' | 'claude-cli',
      action: 'install' | 'login',
    ) => {
      return launchCliSetupTerminal(provider, action);
    },
  );

  ipcMain.handle('open-external-url', async (_event, url: string) => {
    return openAllowedExternalUrl(url);
  });

  ipcMain.handle('list-agy-models', async () => {
    const settings = loadSettings();
    return listAgyModels(settings);
  });

  ipcMain.handle('test-llm', async () => {
    const settings = loadSettings();
    const res = await testLlmConnection(settings);
    if (!res.ok) {
      logMain('test-llm-failed', res);
    }
    return res;
  });

  ipcMain.handle(
    'trigger-llm-rerank',
    (
      _event,
      draft: DraftState,
      quant: QuantAnalysisResult,
      requestKey: string,
      options?: { manual?: boolean },
    ): void => {
      if (!currentPatch) {
        cancelInFlightLlm(true);
        emitLlmStatus({
          state: 'error',
          requestKey,
          error: '尚未加载版本数据 patch_latest.json',
        });
        return;
      }

      const settings = loadSettings();
      const manual = Boolean(options?.manual);
      const cacheKey = computeCanonicalCacheKey(draft, quant, settings) || requestKey;
      const route = selectAdaptiveRoute(draft, settings, { manual });

      if (!manual) {
        const cached = sessionLlmCache.get(cacheKey);
        if (cached) {
          cancelInFlightLlm(false);
          const cachedResult: LlmRerankResult = {
            ...cached.result,
            elapsedMs: 0,
            cached: true,
          };
          emitLlmStatus({
            state: 'done',
            requestKey,
            provider: cachedResult.provider,
            model: cachedResult.model,
            tierLabel: cachedResult.tierLabel,
            cached: true,
            elapsedMs: 0,
            result: cachedResult,
          });
          logMain('llm-cache-hit', {
            cacheKey,
            model: cachedResult.model,
            tierLabel: cachedResult.tierLabel,
          });
          return;
        }
        if (route.skip) {
          emitLlmStatus({
            state: 'skipped',
            requestKey,
            tierLabel: route.tierLabel,
            skippedReason: route.skipReason,
          });
          logMain('llm-skipped', { requestKey, reason: route.skipReason });
          return;
        }
      }

      cancelInFlightLlm(true);

      const controller = new AbortController();
      const startedAt = Date.now();
      const modelLabel = route.model || getActiveModelLabel(settings);

      activeLlmAbort = controller;
      activeLlmRequestKey = requestKey;

      emitLlmStatus({
        state: 'running',
        requestKey,
        provider: settings.provider,
        model: modelLabel,
        tierLabel: route.tierLabel,
        startedAt,
      });

      const patchRef = currentPatch;
      void runLlmRerank(draft, quant, patchRef, settings, controller.signal, route)
        .then((result) => {
          if (activeLlmAbort !== controller) return;
          activeLlmAbort = null;
          activeLlmRequestKey = null;
          setSessionLlmCacheEntry(cacheKey, result, route.tierRank);
          emitLlmStatus({
            state: 'done',
            requestKey,
            provider: result.provider,
            model: result.model,
            tierLabel: result.tierLabel,
            cached: false,
            startedAt,
            elapsedMs: result.elapsedMs,
            result,
          });
          logMain('llm-done', {
            mode: quant.gameMode ?? draft.gameMode ?? 'sr-draft',
            model: result.model,
            tierLabel: result.tierLabel,
            elapsedMs: result.elapsedMs,
            usage: result.tokenUsage,
          });
        })
        .catch((err) => {
          if (activeLlmAbort !== controller) return;
          activeLlmAbort = null;
          activeLlmRequestKey = null;
          const elapsedMs = Date.now() - startedAt;
          if (controller.signal.aborted) {
            emitLlmStatus({
              state: 'cancelled',
              requestKey,
              provider: settings.provider,
              model: modelLabel,
              tierLabel: route.tierLabel,
              startedAt,
              elapsedMs,
            });
            return;
          }
          const errMsg = err instanceof Error ? err.message : String(err);
          logMain('llm-error', {
            provider: settings.provider,
            model: modelLabel,
            tierLabel: route.tierLabel,
            elapsedMs,
            error: errMsg,
          });
          emitLlmStatus({
            state: 'error',
            requestKey,
            provider: settings.provider,
            model: modelLabel,
            tierLabel: route.tierLabel,
            startedAt,
            elapsedMs,
            error: errMsg,
          });
        });
    },
  );

  ipcMain.handle('cancel-llm-rerank', (): void => {
    cancelInFlightLlm(true);
  });

  ipcMain.handle('clear-llm-cache', (): void => {
    clearSessionLlmCache();
  });

  ipcMain.handle('sync-patch-data', async (): Promise<{ ok: boolean; message: string; patch?: PatchSnapshot }> => {
    const settings = loadSettings();
    const remoteUrl = settings.remotePatchFeedUrl.trim();
    try {
      const snapshot = remoteUrl
        ? await fetchRemotePatchSnapshot(remoteUrl)
        : await fetchAndBuildPatchSnapshot({
            region: settings.patchRegion ?? 'na',
            tier: 'emerald_plus',
            onProgress: (msg) => console.log(`[patch-sync] ${msg}`),
          });

      savePatchSnapshotToUserData(snapshot);
      currentPatch = snapshot;
      lcuWatcher?.setPatchVersion(snapshot.shortPatch);
      sendToRenderer('patch-updated', snapshot);

      const allChamps = Object.values(snapshot.champions);
      const aramCount = allChamps.filter((c) => Boolean(c.aramStats && c.aramStats.play > 0)).length;
      const arenaCount = allChamps.filter((c) => Boolean(c.arenaStats && c.arenaStats.play > 0)).length;
      return {
        ok: true,
        message: `已更新至版本 ${snapshot.ddVersion} (SR ${snapshot.botChampionIds.length}/${snapshot.supportChampionIds.length} · ARAM ${aramCount} · Arena ${arenaCount})`,
        patch: snapshot,
      };
    } catch (err) {
      return {
        ok: false,
        message: `更新失败: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  });

  ipcMain.handle(
    'window-control',
    (_event, action: 'minimize' | 'close' | 'toggle-pin'): { alwaysOnTop?: boolean } => {
      if (!mainWindow || mainWindow.isDestroyed()) return {};
      if (action === 'minimize') {
        mainWindow.minimize();
        return {};
      }
      if (action === 'close') {
        mainWindow.close();
        return {};
      }
      if (action === 'toggle-pin') {
        const nextPinned = !mainWindow.isAlwaysOnTop();
        mainWindow.setAlwaysOnTop(nextPinned, nextPinned ? 'floating' : 'normal');
        const next = updateSettings({ alwaysOnTop: nextPinned });
        sendToRenderer('settings-updated', next);
        return { alwaysOnTop: nextPinned };
      }
      return {};
    },
  );

  ipcMain.handle(COACH_IPC_CHANNELS.GET_STATE, (): CoachStatusState => {
    return coachOrchestrator?.getState() ?? { ...DEFAULT_COACH_STATE };
  });

  ipcMain.handle(COACH_IPC_CHANNELS.ASK_NOW, async (): Promise<void> => {
    await coachOrchestrator?.triggerAskNow();
  });

  ipcMain.handle(COACH_IPC_CHANNELS.SCAN_AUGMENTS, async (): Promise<void> => {
    await coachOrchestrator?.triggerAugmentScan();
  });

  ipcMain.handle(COACH_IPC_CHANNELS.TOGGLE_MUTE, (): { muted: boolean } => {
    return coachOrchestrator?.toggleMute() ?? { muted: false };
  });

  ipcMain.handle(COACH_IPC_CHANNELS.SPEAK_TEXT, async (_event, text: string): Promise<void> => {
    await coachOrchestrator?.speakRawText(typeof text === 'string' ? text : '');
  });

  ipcMain.handle(COACH_IPC_CHANNELS.SIM_ACTION, async (_event, action: LiveSimAction): Promise<void> => {
    await coachOrchestrator?.runSimAction(action);
    syncCoachHotkeys();
  });

  ipcMain.handle(COACH_IPC_CHANNELS.coachAskDebrief, async (_event, question: string): Promise<void> => {
    await coachOrchestrator?.askDebriefFollowUp(typeof question === 'string' ? question : '');
  });

  ipcMain.handle(COACH_IPC_CHANNELS.coachDismissHabit, (_event, matchId?: string): void => {
    coachOrchestrator?.dismissHabit(typeof matchId === 'string' ? matchId : undefined);
  });
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  logMain('single-instance lock failed');
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    logMain('second-instance', { background: isBackgroundArgs(argv) });
    if (isBackgroundArgs(argv)) return;
    showWindowManually();
  });

  app.whenReady().then(() => {
    logMain('app ready', { startInBackground });
    const settings = loadSettings();
    currentPatch = loadPatchSnapshotFromDisk();

    registerIpcHandlers();
    stopSettingsWatcher = watchSettingsFile((next, prev) => {
      logMain('settings-reloaded-external', {
        provider: next.provider,
        inGameDisplay: next.coachInGameDisplay,
        hotkeys: next.coachHotkeyPreset,
      });
      applySettingsSideEffects(prev, next);
      sendToRenderer('settings-updated', next);
    });
    stopPlaybookWatcher = watchUserPlaybook((nextPlaybook) => {
      clearSessionLlmCache();
      logMain('user-playbook-reloaded', { chars: nextPlaybook.length });
    });
    setupTray();
    createMainWindow(settings, startInBackground);

    ttsService = new TtsService();
    augmentCatalog = new AugmentCatalog({ log: logMain });
    augmentOcr = new AugmentOcrService({
      getGameRect: () => getLeagueGamePhysicalRect(logMain),
      catalog: augmentCatalog,
      log: logMain,
    });
    coachMemoryStore = new CoachMemoryStore();
    const devUrl = process.env.VITE_DEV_SERVER_URL;
    pillWindow = new PillWindowController({
      getGameRect: () => getLeagueGamePhysicalRect(logMain),
      preloadPath: path.join(__dirname, 'preload.js'),
      loadTarget: devUrl
        ? { devUrl, hash: '/pill' }
        : { filePath: path.join(__dirname, '../../dist/index.html'), hash: '/pill' },
      log: logMain,
    });
    liveClientWatcher = new LiveClientWatcher({
      getPatch: () => currentPatch,
      onSnapshot: (snapshot) => {
        const prev = lastLiveSnapshot;
        lastLiveSnapshot = snapshot;
        coachOrchestrator?.handleLiveSnapshot(prev, snapshot);
      },
      onConnectionChange: (connected) => coachOrchestrator?.handleLiveConnectionChange(connected),
      log: logMain,
    });
    coachOrchestrator = new CoachOrchestrator({
      getSettings: loadSettings,
      getPatch: () => currentPatch,
      ttsService,
      augmentOcr,
      memoryStore: coachMemoryStore,
      getLcuCredentials: () => lcuWatcher?.getCredentials() ?? null,
      getLiveEventLog: () => liveClientWatcher?.getEventLogSummary() ?? null,
      getUserPlaybook: () => loadUserPlaybook(),
      onStateChange: (state: CoachStatusState) => {
        sendToRenderer(COACH_IPC_CHANNELS.STATE_UPDATED, state);
        syncCoachHotkeys();
      },
      onEmitTts: emitCoachTts,
      onEmitPill: emitPillEvent,
      log: logMain,
    });

    lcuWatcher = new LcuWatcher({
      onStatus: (status) => sendToRenderer('lcu-status', status),
      onDraftUpdate: (draft) => {
        sendToRenderer('lcu-draft-update', draft);
        coachOrchestrator?.handleDraftUpdate(draft);
      },
      onChampSelectMeta: (meta) => logMain('champ-select-meta', meta),
      onGameflowChange: (info) => {
        logMain('gameflow-change', { phase: info.phase, gameId: info.gameId, gameMode: info.gameMode });
        handleGameflowPhaseUpdate(info);
      },
      onActiveDraftChange: (active) => {
        const seq = ++activeDraftSeq;
        logMain('active-draft-change', { active });
        if (active) {
          shownForDebrief = false;
          shownOnSecondary = false;
          const curSettings = loadSettings();
          if (curSettings.autoTriggerLlm) {
            prewarmAgyPool(curSettings);
          }
          void (async () => {
            if (!mainWindow || mainWindow.isDestroyed()) {
              shownForDraft = true;
              createMainWindow(loadSettings(), false);
              if (mainWindow && !mainWindow.isDestroyed()) {
                await dockWindowBesideLoL(mainWindow, logMain);
              }
              return;
            }
            const winSettings = loadSettings();
            if (!mainWindow.isVisible() || mainWindow.isMinimized()) {
              shownForDraft = true;
              if (mainWindow.isMinimized()) mainWindow.restore();
              await dockWindowBesideLoL(mainWindow, logMain);
              if (seq !== activeDraftSeq || !mainWindow || mainWindow.isDestroyed()) return;
              if (winSettings.alwaysOnTop) {
                mainWindow.setAlwaysOnTop(true, 'floating');
              }
              mainWindow.showInactive();
              mainWindow.moveTop();
              refreshTrayMenu();
            } else {
              await dockWindowBesideLoL(mainWindow, logMain);
              if (seq !== activeDraftSeq || !mainWindow || mainWindow.isDestroyed()) return;
              if (winSettings.alwaysOnTop) {
                mainWindow.setAlwaysOnTop(true, 'floating');
              }
              mainWindow.moveTop();
            }
          })();
        } else {
          clearSessionLlmCache();
          if (
            !shownForDebrief &&
            loadSettings().autoHideToTray &&
            shownForDraft &&
            mainWindow &&
            !mainWindow.isDestroyed()
          ) {
            hideWindowToTray();
          }
        }
      },
    });
    lcuWatcher.setCustomLockfilePath(settings.customLockfilePath);
    syncLcuModeFilter(settings);
    lcuWatcher.setPatchVersion(currentPatch?.shortPatch ?? '');
    lcuWatcher.start();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createMainWindow(loadSettings(), false);
      } else {
        showWindowManually();
      }
    });
  });

  app.on('before-quit', () => {
    isQuitting = true;
    logMain('before-quit');
    cleanupCoachResources();
    if (tray && !tray.isDestroyed()) {
      tray.destroy();
      tray = null;
    }
  });

  app.on('window-all-closed', () => {
    if (!isQuitting && loadSettings().autoHideToTray) {
      return;
    }
    cleanupCoachResources();
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
