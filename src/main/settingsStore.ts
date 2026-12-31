import { app } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import {
  CoachHotkeyPreset,
  CoachInGameDisplayMode,
  CoachProactiveLevel,
  PillPositionPreset,
  WindowPosition,
} from '../shared/coachTypes';
import {
  AgyRoutingMode,
  AppSettings,
  CliRoutingMode,
  DEFAULT_SETTINGS,
  EffortLevel,
  HttpApiFormat,
  LlmProviderType,
  PatchRegion,
} from '../shared/types';

const VALID_PROVIDERS: ReadonlySet<LlmProviderType> = new Set([
  'agy-cli',
  'codex-cli',
  'claude-cli',
  'http-api',
]);
const VALID_EFFORTS: ReadonlySet<EffortLevel> = new Set(['low', 'medium', 'high']);
const VALID_HTTP_FORMATS: ReadonlySet<HttpApiFormat> = new Set(['gemini', 'openai']);
const VALID_ROUTING_MODES: ReadonlySet<CliRoutingMode> = new Set(['adaptive', 'fixed']);
const VALID_PATCH_REGIONS: ReadonlySet<PatchRegion> = new Set(['na', 'global', 'kr', 'euw']);
const VALID_PILL_POSITIONS: ReadonlySet<PillPositionPreset> = new Set(['right-upper', 'top-center']);
const VALID_PROACTIVE_LEVELS: ReadonlySet<CoachProactiveLevel> = new Set([
  'on-demand',
  'minimal',
  'standard',
]);
const VALID_HOTKEY_PRESETS: ReadonlySet<CoachHotkeyPreset> = new Set([
  'f6-f8',
  'f9-f11',
  'alt-f6-f8',
]);
const VALID_IN_GAME_DISPLAYS: ReadonlySet<CoachInGameDisplayMode> = new Set([
  'secondary-auto',
  'tray',
]);

let cachedSettings: AppSettings | null = null;
let lastSavedPayload = '';
let lastSavedAt = 0;

function stripBom(content: string): string {
  return content.replace(/^\uFEFF/, '');
}

function getSettingsFilePath(): string {
  return path.join(app.getPath('userData'), 'settings.json');
}

function sanitizeString(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

function sanitizeBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function sanitizeWindowPosition(value: unknown): WindowPosition | null {
  if (!value || typeof value !== 'object') return null;
  const obj = value as { x?: unknown; y?: unknown };
  if (
    typeof obj.x !== 'number' ||
    !Number.isFinite(obj.x) ||
    typeof obj.y !== 'number' ||
    !Number.isFinite(obj.y) ||
    Math.abs(obj.x) >= 32768 ||
    Math.abs(obj.y) >= 32768
  ) {
    return null;
  }
  return { x: Math.round(obj.x), y: Math.round(obj.y) };
}

function cloneSettings(s: AppSettings): AppSettings {
  return {
    ...s,
    excludedChampIds: [...s.excludedChampIds],
    coachSecondaryPos: s.coachSecondaryPos ? { ...s.coachSecondaryPos } : null,
  };
}

export function normalizeSettings(raw: Partial<AppSettings> | null | undefined): AppSettings {
  const input = raw && typeof raw === 'object' ? raw : {};

  const provider = VALID_PROVIDERS.has(input.provider as LlmProviderType)
    ? (input.provider as LlmProviderType)
    : DEFAULT_SETTINGS.provider;

  const agyRoutingMode = VALID_ROUTING_MODES.has(input.agyRoutingMode as AgyRoutingMode)
    ? (input.agyRoutingMode as AgyRoutingMode)
    : DEFAULT_SETTINGS.agyRoutingMode;

  const agyEffort = VALID_EFFORTS.has(input.agyEffort as EffortLevel)
    ? (input.agyEffort as EffortLevel)
    : DEFAULT_SETTINGS.agyEffort;

  const codexRoutingMode = VALID_ROUTING_MODES.has(input.codexRoutingMode as CliRoutingMode)
    ? (input.codexRoutingMode as CliRoutingMode)
    : DEFAULT_SETTINGS.codexRoutingMode;

  const codexEffort = VALID_EFFORTS.has(input.codexEffort as EffortLevel)
    ? (input.codexEffort as EffortLevel)
    : DEFAULT_SETTINGS.codexEffort;

  const claudeRoutingMode = VALID_ROUTING_MODES.has(input.claudeRoutingMode as CliRoutingMode)
    ? (input.claudeRoutingMode as CliRoutingMode)
    : DEFAULT_SETTINGS.claudeRoutingMode;

  const claudeEffort = VALID_EFFORTS.has(input.claudeEffort as EffortLevel)
    ? (input.claudeEffort as EffortLevel)
    : DEFAULT_SETTINGS.claudeEffort;

  const patchRegion = VALID_PATCH_REGIONS.has(input.patchRegion as PatchRegion)
    ? (input.patchRegion as PatchRegion)
    : DEFAULT_SETTINGS.patchRegion;

  const httpApiFormat = VALID_HTTP_FORMATS.has(input.httpApiFormat as HttpApiFormat)
    ? (input.httpApiFormat as HttpApiFormat)
    : DEFAULT_SETTINGS.httpApiFormat;

  const rawTimeout = typeof input.llmTimeoutSec === 'number' && Number.isFinite(input.llmTimeoutSec)
    ? Math.round(input.llmTimeoutSec)
    : DEFAULT_SETTINGS.llmTimeoutSec;
  const llmTimeoutSec = Math.max(5, Math.min(120, rawTimeout));

  const rawVoiceRate =
    typeof input.coachVoiceRate === 'number' && Number.isFinite(input.coachVoiceRate)
      ? input.coachVoiceRate
      : DEFAULT_SETTINGS.coachVoiceRate;
  const coachVoiceRate = Math.round(Math.max(0.9, Math.min(1.35, rawVoiceRate)) * 100) / 100;

  const rawVoiceVolume =
    typeof input.coachVoiceVolume === 'number' && Number.isFinite(input.coachVoiceVolume)
      ? input.coachVoiceVolume
      : DEFAULT_SETTINGS.coachVoiceVolume;
  const coachVoiceVolume = Math.round(Math.max(0.1, Math.min(1.0, rawVoiceVolume)) * 100) / 100;

  const coachSubtitlePosition = VALID_PILL_POSITIONS.has(
    input.coachSubtitlePosition as PillPositionPreset,
  )
    ? (input.coachSubtitlePosition as PillPositionPreset)
    : DEFAULT_SETTINGS.coachSubtitlePosition;

  const coachProactiveLevel = VALID_PROACTIVE_LEVELS.has(
    input.coachProactiveLevel as CoachProactiveLevel,
  )
    ? (input.coachProactiveLevel as CoachProactiveLevel)
    : DEFAULT_SETTINGS.coachProactiveLevel;

  const coachHotkeyPreset = VALID_HOTKEY_PRESETS.has(
    input.coachHotkeyPreset as CoachHotkeyPreset,
  )
    ? (input.coachHotkeyPreset as CoachHotkeyPreset)
    : DEFAULT_SETTINGS.coachHotkeyPreset;

  const coachInGameDisplay = VALID_IN_GAME_DISPLAYS.has(
    input.coachInGameDisplay as CoachInGameDisplayMode,
  )
    ? (input.coachInGameDisplay as CoachInGameDisplayMode)
    : DEFAULT_SETTINGS.coachInGameDisplay;

  const coachSecondaryPos =
    input.coachSecondaryPos !== undefined
      ? sanitizeWindowPosition(input.coachSecondaryPos)
      : DEFAULT_SETTINGS.coachSecondaryPos;

  const excludedChampIds = Array.isArray(input.excludedChampIds)
    ? Array.from(
        new Set(
          input.excludedChampIds
            .map((id) => Number(id))
            .filter((id) => Number.isInteger(id) && id > 0),
        ),
      )
    : [...DEFAULT_SETTINGS.excludedChampIds];

  const hasAnyModePref =
    typeof input.autoShowSrDraft === 'boolean' ||
    typeof input.autoShowAram === 'boolean' ||
    typeof input.autoShowArena === 'boolean' ||
    typeof input.autoHideToTray === 'boolean';
  const legacyOnlySrFalse = !hasAnyModePref && input.onlySummonersRiftDraft === false;

  const hasLegacyConfiguredProvider =
    (typeof input.agyPath === 'string' && input.agyPath.trim().length > 0) ||
    (typeof input.agyModel === 'string' && input.agyModel.trim().length > 0) ||
    (typeof input.codexPath === 'string' && input.codexPath.trim().length > 0) ||
    (typeof input.claudePath === 'string' && input.claudePath.trim().length > 0) ||
    (typeof input.httpApiKey === 'string' && input.httpApiKey.trim().length > 0);
  const defaultOnboardingCompleted =
    input.onboardingCompleted === undefined && hasLegacyConfiguredProvider
      ? true
      : DEFAULT_SETTINGS.onboardingCompleted;

  return {
    provider,
    agyPath: sanitizeString(input.agyPath, DEFAULT_SETTINGS.agyPath),
    agyRoutingMode,
    agyModel: sanitizeString(input.agyModel, DEFAULT_SETTINGS.agyModel),
    agyEffort,
    codexPath: sanitizeString(input.codexPath, DEFAULT_SETTINGS.codexPath),
    codexRoutingMode,
    codexModel: sanitizeString(input.codexModel, DEFAULT_SETTINGS.codexModel),
    codexEffort,
    claudePath: sanitizeString(input.claudePath, DEFAULT_SETTINGS.claudePath),
    claudeRoutingMode,
    claudeModel: sanitizeString(input.claudeModel, DEFAULT_SETTINGS.claudeModel),
    claudeEffort,
    httpApiFormat,
    httpBaseUrl: sanitizeString(input.httpBaseUrl, DEFAULT_SETTINGS.httpBaseUrl),
    httpApiKey: sanitizeString(input.httpApiKey, DEFAULT_SETTINGS.httpApiKey),
    httpModel: sanitizeString(input.httpModel, DEFAULT_SETTINGS.httpModel),
    llmTimeoutSec,
    autoTriggerLlm: sanitizeBoolean(input.autoTriggerLlm, DEFAULT_SETTINGS.autoTriggerLlm),
    onlySummonersRiftDraft: sanitizeBoolean(
      input.onlySummonersRiftDraft,
      DEFAULT_SETTINGS.onlySummonersRiftDraft,
    ),
    autoShowSrDraft: sanitizeBoolean(input.autoShowSrDraft, DEFAULT_SETTINGS.autoShowSrDraft),
    autoShowAram: sanitizeBoolean(input.autoShowAram, DEFAULT_SETTINGS.autoShowAram),
    autoShowArena: sanitizeBoolean(input.autoShowArena, DEFAULT_SETTINGS.autoShowArena),
    autoHideToTray: sanitizeBoolean(
      input.autoHideToTray,
      legacyOnlySrFalse ? false : DEFAULT_SETTINGS.autoHideToTray,
    ),
    includeApc: sanitizeBoolean(input.includeApc, DEFAULT_SETTINGS.includeApc),
    excludedChampIds,
    alwaysOnTop: sanitizeBoolean(input.alwaysOnTop, DEFAULT_SETTINGS.alwaysOnTop),
    customLockfilePath: sanitizeString(input.customLockfilePath, DEFAULT_SETTINGS.customLockfilePath),
    remotePatchFeedUrl: sanitizeString(input.remotePatchFeedUrl, DEFAULT_SETTINGS.remotePatchFeedUrl),
    patchRegion,
    onboardingCompleted: sanitizeBoolean(input.onboardingCompleted, defaultOnboardingCompleted),
    coachVoiceEnabled: sanitizeBoolean(input.coachVoiceEnabled, DEFAULT_SETTINGS.coachVoiceEnabled),
    coachVoiceRate,
    coachVoiceVolume,
    coachSubtitleEnabled: sanitizeBoolean(
      input.coachSubtitleEnabled,
      DEFAULT_SETTINGS.coachSubtitleEnabled,
    ),
    coachSubtitlePosition,
    coachProactiveLevel,
    coachPostGameEnabled: sanitizeBoolean(
      input.coachPostGameEnabled,
      DEFAULT_SETTINGS.coachPostGameEnabled,
    ),
    coachHotkeyPreset,
    coachInGameDisplay,
    coachSecondaryPos,
  };
}

export function loadSettings(): AppSettings {
  if (cachedSettings) {
    return cloneSettings(cachedSettings);
  }

  const filePath = getSettingsFilePath();
  try {
    if (fs.existsSync(filePath)) {
      const content = stripBom(fs.readFileSync(filePath, 'utf8'));
      const parsed = JSON.parse(content) as Partial<AppSettings>;
      cachedSettings = normalizeSettings(parsed);
      return cloneSettings(cachedSettings);
    }
  } catch (err) {
    console.warn('[settingsStore] Failed to load settings.json, using defaults:', err);
  }

  cachedSettings = normalizeSettings(DEFAULT_SETTINGS);
  return cloneSettings(cachedSettings);
}

export function saveSettings(settings: AppSettings): AppSettings {
  const normalized = normalizeSettings(settings);
  const filePath = getSettingsFilePath();
  const dir = path.dirname(filePath);
  const payload = JSON.stringify(normalized, null, 2);

  lastSavedPayload = payload;
  lastSavedAt = Date.now();
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp`;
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

  cachedSettings = normalized;
  return cloneSettings(normalized);
}

export function updateSettings(partial: Partial<AppSettings>): AppSettings {
  const current = loadSettings();
  const merged: Partial<AppSettings> = {
    ...current,
    ...(partial && typeof partial === 'object' ? partial : {}),
  };
  return saveSettings(normalizeSettings(merged));
}

export function resetSettingsCacheForTests(): void {
  cachedSettings = null;
  lastSavedPayload = '';
  lastSavedAt = 0;
}

export function watchSettingsFile(
  onExternalChange: (next: AppSettings, prev: AppSettings) => void,
  overrideFilePath?: string,
): () => void {
  const filePath = overrideFilePath ?? getSettingsFilePath();
  const dir = path.dirname(filePath);
  const baseName = path.basename(filePath).toLowerCase();
  fs.mkdirSync(dir, { recursive: true });

  let timer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

  const checkReload = () => {
    if (closed) return;
    let raw: string;
    try {
      if (!fs.existsSync(filePath)) return;
      raw = stripBom(fs.readFileSync(filePath, 'utf8'));
    } catch {
      return;
    }

    if (
      !overrideFilePath &&
      raw === lastSavedPayload &&
      Date.now() - lastSavedAt < 2000
    ) {
      return;
    }

    let parsed: Partial<AppSettings>;
    try {
      parsed = JSON.parse(raw) as Partial<AppSettings>;
    } catch {
      // Ignore transient partial writes from external editors / agents
      return;
    }

    const next = normalizeSettings(parsed);
    const prev = cachedSettings ? cloneSettings(cachedSettings) : normalizeSettings(DEFAULT_SETTINGS);
    if (JSON.stringify(next) === JSON.stringify(prev)) {
      return;
    }

    cachedSettings = next;
    onExternalChange(cloneSettings(next), prev);
  };

  let watcher: fs.FSWatcher | null = null;
  try {
    watcher = fs.watch(dir, (_eventType, filename) => {
      if (closed) return;
      if (filename && String(filename).toLowerCase() !== baseName) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        checkReload();
      }, 200);
      if (typeof timer.unref === 'function') {
        timer.unref();
      }
    });
  } catch (err) {
    console.warn('[settingsStore] Failed to watch settings.json:', err);
  }

  return () => {
    closed = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    try {
      watcher?.close();
    } catch {
      // Ignore watcher close errors
    }
  };
}
