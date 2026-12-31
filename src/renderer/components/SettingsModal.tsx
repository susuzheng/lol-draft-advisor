import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
  RefreshCw,
  Search,
  Volume2,
  Wifi,
  X,
} from 'lucide-react';
import {
  AppSettings,
  AppUpdateInfo,
  CliAuthState,
  CliRoutingMode,
  CliStatus,
  EffortLevel,
  HttpApiFormat,
  LlmProviderType,
  PatchRegion,
  PatchSnapshot,
} from '../../shared/types';
import {
  COACH_HOTKEY_PRESETS,
  getHotkeyPresetConfig,
  type CoachHotkeyPreset,
  type CoachInGameDisplayMode,
  type CoachProactiveLevel,
  type CoachStatusState,
  type PillPositionPreset,
} from '../../shared/coachTypes';
import { searchChampions } from '../../shared/championTags';
import { Portrait } from './Portrait';

interface SettingsModalProps {
  isOpen: boolean;
  settings: AppSettings;
  cliStatus: CliStatus;
  patch: PatchSnapshot | null;
  initialProvider?: LlmProviderType;
  onClose: () => void;
  onSaveSettings: (partial: Partial<AppSettings>) => Promise<void>;
  onRefreshCliStatus: () => Promise<void>;
  onPatchSynced: (patch: PatchSnapshot) => void;
  onOpenOnboarding?: () => void;
  /** Live coach status (hotkey registration health & habit memory). Optional: Settings works without it. */
  coachState?: CoachStatusState | null;
  onDismissHabit?: (matchId?: string) => Promise<void> | void;
  appUpdate?: AppUpdateInfo | null;
  onAppUpdateChecked?: (info: AppUpdateInfo) => void;
}

const COACH_PREVIEW_LINE = '教练语音已就绪，这把下路控线防打野三级抓。';

const COACH_PROACTIVE_LEVELS: Array<[CoachProactiveLevel, string]> = [
  ['on-demand', '仅按需'],
  ['minimal', '精简'],
  ['standard', '标准'],
];

const COACH_PILL_POSITIONS: Array<[PillPositionPreset, string]> = [
  ['right-upper', '右侧中上'],
  ['top-center', '顶部居中'],
];

const COACH_IN_GAME_DISPLAY_MODES: Array<[CoachInGameDisplayMode, string]> = [
  ['secondary-auto', '自动停靠副屏'],
  ['tray', '隐藏到托盘'],
];

const HOTKEY_PRESET_ORDER: CoachHotkeyPreset[] = ['f6-f8', 'f9-f11', 'alt-f6-f8'];

const PATCH_REGIONS: Array<[PatchRegion, string]> = [
  ['na', 'NA'],
  ['global', 'Global'],
  ['kr', 'KR'],
  ['euw', 'EUW'],
];

const CLI_COMMANDS: Record<
  'agy-cli' | 'codex-cli' | 'claude-cli',
  { installLabel: string; installCmd: string; loginCmd: string }
> = {
  'agy-cli': {
    installLabel: '安装 (PowerShell)',
    installCmd: 'irm https://antigravity.google/cli/install.ps1 | iex',
    loginCmd: 'agy login',
  },
  'codex-cli': {
    installLabel: '安装 (PowerShell)',
    installCmd: 'irm https://chatgpt.com/codex/install.ps1 | iex',
    loginCmd: 'codex login',
  },
  'claude-cli': {
    installLabel: '安装 (PowerShell)',
    installCmd: 'irm https://claude.ai/install.ps1 | iex',
    loginCmd: 'claude auth login',
  },
};

const PROVIDERS: Array<{ id: LlmProviderType; name: string; sub: string; title: string }> = [
  { id: 'agy-cli', name: 'Antigravity', sub: 'Gemini', title: 'Antigravity (agy · Google Gemini 订阅)' },
  { id: 'codex-cli', name: 'ChatGPT', sub: 'Codex', title: 'ChatGPT (codex · Plus / Pro 订阅)' },
  { id: 'claude-cli', name: 'Claude', sub: 'Pro/Max', title: 'Claude (claude · Pro / Max 订阅)' },
  { id: 'http-api', name: 'API Key', sub: '自定义', title: 'API Key (Gemini / OpenAI 兼容接口)' },
];

const ROUTING_MODES: Array<[CliRoutingMode, string]> = [
  ['adaptive', '自适应（推荐）'],
  ['fixed', '固定模型'],
];

const EFFORTS: EffortLevel[] = ['low', 'medium', 'high'];

type ResultState = { ok: boolean; text: string } | null;

function CopyCommand({ cmd, label }: { cmd: string; label?: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard may be unavailable in restricted contexts; command stays selectable.
    }
  };

  return (
    <div className="cmd">
      {label && <span className="cmd-label">{label}</span>}
      <div className="cmd-box">
        <span className="cmd-prompt">&gt;</span>
        <code className="cmd-code" title={cmd}>
          {cmd}
        </code>
        <button type="button" className="btn btn--quiet btn--sm" onClick={handleCopy}>
          {copied ? <Check size={10} /> : <Copy size={10} />}
          {copied ? '已复制' : '复制'}
        </button>
      </div>
    </div>
  );
}

function ResultLine({ result }: { result: ResultState }) {
  if (!result) return null;
  return (
    <div className={`result ${result.ok ? 'result--ok' : 'result--err'}`}>
      <span className="result-dot" />
      <span>{result.text}</span>
    </div>
  );
}

function Toggle({
  label,
  desc,
  on,
  onToggle,
}: {
  label: string;
  desc?: string;
  on: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="toggle-row">
      <span className="toggle-text">
        <span className="toggle-label">{label}</span>
        {desc && <span className="toggle-desc">{desc}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={label}
        className={`switch ${on ? 'is-on' : ''}`}
        onClick={onToggle}
      />
    </div>
  );
}

function EffortSelector({ value, onChange }: { value: EffortLevel; onChange: (v: EffortLevel) => void }) {
  return (
    <div className="field">
      <span className="field-label">推理强度 Effort</span>
      <div className="seg seg--block">
        {EFFORTS.map((lv) => (
          <button
            key={lv}
            type="button"
            className={`seg-btn ${value === lv ? 'is-active' : ''}`}
            onClick={() => onChange(lv)}
          >
            {lv}
          </button>
        ))}
      </div>
    </div>
  );
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  settings,
  cliStatus,
  patch,
  initialProvider,
  onClose,
  onSaveSettings,
  onRefreshCliStatus,
  onPatchSynced,
  onOpenOnboarding,
  coachState,
  onDismissHabit,
  appUpdate,
  onAppUpdateChecked,
}) => {
  const [form, setForm] = useState<AppSettings>(settings);
  const [showKey, setShowKey] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showHabits, setShowHabits] = useState(false);
  const [showManualCliCmds, setShowManualCliCmds] = useState(false);
  const [launchingSetup, setLaunchingSetup] = useState(false);
  const [setupResult, setSetupResult] = useState<ResultState>(null);

  const [agyModels, setAgyModels] = useState<string[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ResultState>(null);

  const [syncingPatch, setSyncingPatch] = useState(false);
  const [syncResult, setSyncResult] = useState<ResultState>(null);

  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateResult, setUpdateResult] = useState<ResultState>(null);
  const [latestUpdateInfo, setLatestUpdateInfo] = useState<AppUpdateInfo | null>(null);

  const [detectingCli, setDetectingCli] = useState(false);
  const [saving, setSaving] = useState(false);
  const [exclQuery, setExclQuery] = useState('');
  const [previewingVoice, setPreviewingVoice] = useState(false);

  // Only hydrate the form when the modal transitions closed -> open, so intermediate
  // saves (model fetch, connection test, patch sync) never wipe unsaved edits.
  const wasOpenRef = useRef(false);
  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;
  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      setForm(initialProvider ? { ...settings, provider: initialProvider } : settings);
      setTestResult(null);
      setSyncResult(null);
      setUpdateResult(null);
      setSetupResult(null);
      setModelsError(null);
      setShowManualCliCmds(false);
      setShowHabits(false);
      setExclQuery('');

      if (window.advisorApi) {
        const activeProvider = initialProvider ?? settings.provider;
        const activeAuth =
          activeProvider === 'agy-cli'
            ? cliStatus.agyAuth
            : activeProvider === 'codex-cli'
              ? cliStatus.codexAuth
              : activeProvider === 'claude-cli'
                ? cliStatus.claudeAuth
                : 'authenticated';
        if (activeProvider !== 'http-api' && activeAuth !== 'authenticated') {
          setDetectingCli(true);
          void onRefreshCliStatus().finally(() => {
            if (isOpenRef.current) setDetectingCli(false);
          });
        }
      }
    } else if (!isOpen && wasOpenRef.current) {
      setDetectingCli(false);
    }
    wasOpenRef.current = isOpen;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, settings, initialProvider]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const exclResults = useMemo(() => {
    if (!patch || !exclQuery.trim()) return [];
    return searchChampions(exclQuery, Object.values(patch.champions), 9);
  }, [patch, exclQuery]);

  if (!isOpen) return null;

  const updateField = <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  // Never persist window pin state or saved secondary drag position from this form.
  const formPayload = (): Partial<AppSettings> => {
    const {
      alwaysOnTop: _pinOwnedByTitlebar,
      coachSecondaryPos: _secPosOwnedByDrag,
      ...rest
    } = form;
    return rest;
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSaveSettings(formPayload());
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleListAgyModels = async () => {
    if (!window.advisorApi) {
      setModelsError('浏览器预览模式下无法调用本地 agy CLI');
      return;
    }
    setLoadingModels(true);
    setModelsError(null);
    try {
      await onSaveSettings({ agyPath: form.agyPath });
      const res = await window.advisorApi.listAgyModels();
      if (res.ok) {
        setAgyModels(res.models);
        if (res.models.length > 0 && !form.agyModel) {
          updateField('agyModel', res.models[0]);
        }
        if (res.models.length === 0) setModelsError('agy 未返回可用模型，将使用默认模型');
      } else {
        setModelsError(res.error ?? '获取模型失败');
      }
    } catch (err) {
      setModelsError(err instanceof Error ? err.message : '获取模型异常');
    } finally {
      setLoadingModels(false);
    }
  };

  const handleTestConnection = async () => {
    if (!window.advisorApi) {
      setTestResult({ ok: false, text: '浏览器预览模式：请在 Electron 客户端中测试连接' });
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      await onSaveSettings(formPayload());
      const res = await window.advisorApi.testLlm();
      setTestResult({
        ok: res.ok,
        text: `${res.ok ? '连接成功' : '连接失败'} · ${res.latencyMs}ms${res.model ? ` · ${res.model}` : ''} — ${res.message}`,
      });
    } catch (err) {
      setTestResult({ ok: false, text: err instanceof Error ? err.message : '测试异常' });
    } finally {
      setTesting(false);
    }
  };

  const handleDetectCli = async () => {
    setDetectingCli(true);
    try {
      await onSaveSettings({
        agyPath: form.agyPath,
        codexPath: form.codexPath,
        claudePath: form.claudePath,
      });
      await onRefreshCliStatus();
    } finally {
      setDetectingCli(false);
    }
  };

  const handleLaunchCliSetup = async (
    provider: 'agy-cli' | 'codex-cli' | 'claude-cli',
    action: 'install' | 'login',
  ) => {
    if (!window.advisorApi) {
      setSetupResult({ ok: false, text: '浏览器预览模式下请展开下方命令行手动配置' });
      setShowManualCliCmds(true);
      return;
    }
    setLaunchingSetup(true);
    setSetupResult(null);
    try {
      const res = await window.advisorApi.launchCliSetup(provider, action);
      setSetupResult({
        ok: res.ok,
        text:
          res.message ||
          (action === 'install'
            ? '已打开安装终端，完成后点击右上角「重新检测」'
            : '已打开登录终端，完成后点击下方「测试连接」'),
      });
    } catch (err) {
      setSetupResult({ ok: false, text: err instanceof Error ? err.message : '启动终端失败' });
    } finally {
      setLaunchingSetup(false);
    }
  };

  const handleSyncPatch = async () => {
    if (!window.advisorApi) {
      setSyncResult({ ok: false, text: '浏览器预览模式下无法更新本地版本快照' });
      return;
    }
    setSyncingPatch(true);
    setSyncResult(null);
    try {
      await onSaveSettings({
        remotePatchFeedUrl: form.remotePatchFeedUrl,
        patchRegion: form.patchRegion,
      });
      const res = await window.advisorApi.syncPatchData();
      setSyncResult({ ok: res.ok, text: res.message });
      if (res.ok && res.patch) onPatchSynced(res.patch);
    } catch (err) {
      setSyncResult({ ok: false, text: err instanceof Error ? err.message : '更新失败' });
    } finally {
      setSyncingPatch(false);
    }
  };

  const handleCheckAppUpdate = async () => {
    if (!window.advisorApi) {
      setUpdateResult({ ok: false, text: '浏览器预览模式下无法检查 GitHub 更新' });
      return;
    }
    setCheckingUpdate(true);
    setUpdateResult(null);
    try {
      const info = await window.advisorApi.checkAppUpdate(true);
      setLatestUpdateInfo(info);
      onAppUpdateChecked?.(info);
      if (info.error) {
        setUpdateResult({ ok: false, text: info.error });
      } else if (info.hasUpdate) {
        setUpdateResult({ ok: true, text: `发现新版本 v${info.latestVersion}` });
      } else {
        setUpdateResult({ ok: true, text: `已是最新版本 v${info.currentVersion}` });
      }
    } catch (err) {
      setUpdateResult({ ok: false, text: err instanceof Error ? err.message : '检查更新失败' });
    } finally {
      setCheckingUpdate(false);
    }
  };

  const addExcluded = (id: number) => {
    if (!form.excludedChampIds.includes(id)) {
      updateField('excludedChampIds', [...form.excludedChampIds, id]);
    }
    setExclQuery('');
  };

  const removeExcluded = (id: number) => {
    updateField(
      'excludedChampIds',
      form.excludedChampIds.filter((x) => x !== id),
    );
  };

  // Persist the voice fields first so the preview uses the rate / volume currently on screen.
  const handlePreviewVoice = async () => {
    if (!window.advisorApi) return;
    setPreviewingVoice(true);
    try {
      await onSaveSettings({
        coachVoiceEnabled: form.coachVoiceEnabled,
        coachVoiceRate: form.coachVoiceRate,
        coachVoiceVolume: form.coachVoiceVolume,
      });
      await window.advisorApi.coachSpeakText(COACH_PREVIEW_LINE);
    } catch {
      // Preview is best-effort.
    } finally {
      setPreviewingVoice(false);
    }
  };

  const activeHk = getHotkeyPresetConfig(form.coachHotkeyPreset);
  const activeCoachHk = getHotkeyPresetConfig(coachState?.hotkeyPreset ?? form.coachHotkeyPreset);
  const busyHotkeys =
    coachState?.hotkeysActive === true
      ? (
          [
            ['askNow', activeCoachHk.shortLabels.askNow],
            ['augmentScan', activeCoachHk.shortLabels.augmentScan],
            ['muteToggle', activeCoachHk.shortLabels.muteToggle],
          ] as const
        )
          .filter(([key]) => coachState.hotkeyStatus?.[key] === false)
          .map(([, label]) => label)
      : [];

  const recentHabits = (coachState?.habits ?? (coachState?.lastHabit ? [coachState.lastHabit] : [])).slice(0, 5);

  const renderCliSetupBlock = (
    provider: 'agy-cli' | 'codex-cli' | 'claude-cli',
    installed: boolean,
    auth: CliAuthState | undefined,
    binPath: string,
  ) => {
    const cmds = CLI_COMMANDS[provider];
    const ready = installed && auth === 'authenticated';
    const needsLogin = installed && auth === 'unauthenticated';
    const statusText = !installed
      ? '未安装'
      : ready
        ? '已就绪'
        : needsLogin
          ? '已安装 · 待登录'
          : detectingCli
            ? '检测登录状态…'
            : '已安装 · 待验证';
    const statusClass = !installed
      ? 'status--miss'
      : ready
        ? 'status--ok'
        : needsLogin
          ? 'status--warn'
          : 'status--check';

    return (
      <>
        <div className="status-line">
          <span className={`status ${statusClass}`}>
            <span className="status-dot" />
            {statusText}
          </span>
          {binPath && (
            <span className="status-path" title={binPath}>
              {binPath}
            </span>
          )}
        </div>

        <div className="cli-setup-bar">
          {!installed ? (
            <button
              type="button"
              className="btn btn--primary btn--sm"
              onClick={() => void handleLaunchCliSetup(provider, 'install')}
              disabled={launchingSetup}
            >
              {launchingSetup ? <Loader2 size={10} className="spin" /> : <ExternalLink size={10} />}
              一键安装
            </button>
          ) : (
            <button
              type="button"
              className={`btn btn--sm ${needsLogin ? 'btn--primary' : ''}`}
              onClick={() => void handleLaunchCliSetup(provider, 'login')}
              disabled={launchingSetup}
            >
              {launchingSetup ? <Loader2 size={10} className="spin" /> : <ExternalLink size={10} />}
              {ready ? '重新登录' : '浏览器登录'}
            </button>
          )}

          <button
            type="button"
            className="link cli-manual-link"
            onClick={() => setShowManualCliCmds((v) => !v)}
            aria-expanded={showManualCliCmds}
          >
            命令行手动配置
            {showManualCliCmds ? <ChevronUp size={10} /> : <ChevronDown size={10} />}
          </button>
        </div>

        <ResultLine result={setupResult} />

        {showManualCliCmds && (
          <div className="cli-manual-panel">
            <CopyCommand label={cmds.installLabel} cmd={cmds.installCmd} />
            <CopyCommand label={installed ? '如未登录请运行' : '安装后登录'} cmd={cmds.loginCmd} />
          </div>
        )}
      </>
    );
  };

  const renderRoutingToggle = (
    value: CliRoutingMode,
    onChange: (mode: CliRoutingMode) => void,
  ) => (
    <div className="field">
      <span className="field-label">路由模式</span>
      <div className="seg seg--block seg--2">
        {ROUTING_MODES.map(([modeId, label]) => (
          <button
            key={modeId}
            type="button"
            className={`seg-btn ${value === modeId ? 'is-active' : ''}`}
            onClick={() => onChange(modeId)}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );

  return (
    <div className="modal-scrim" onClick={onClose}>
      <div className="sheet" role="dialog" aria-label="LoL Draft Advisor 设置" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <span className="sheet-title">
            LoL Draft Advisor
            {patch && <span className="sheet-title-sub num">v{patch.shortPatch}</span>}
          </span>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭设置">
            <X size={14} />
          </button>
        </div>

        <div className="sheet-body">
          {/* ---------- AI engine ---------- */}
          <section className="sheet-section">
            <div className="sheet-section-head">
              <span className="cap">AI 精排与教练引擎</span>
              <span className="sheet-head-links">
                {onOpenOnboarding && (
                  <button
                    type="button"
                    className="link"
                    onClick={() => {
                      onClose();
                      onOpenOnboarding();
                    }}
                  >
                    配置向导
                  </button>
                )}
                <button type="button" className="link" onClick={handleDetectCli} disabled={detectingCli}>
                  <RefreshCw size={10} className={detectingCli ? 'spin' : ''} />
                  重新检测
                </button>
              </span>
            </div>

            <div className="provider-tabs" role="tablist">
              {PROVIDERS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  role="tab"
                  aria-selected={form.provider === p.id}
                  className={`provider-tab ${form.provider === p.id ? 'is-active' : ''}`}
                  onClick={() => {
                    updateField('provider', p.id);
                    setSetupResult(null);
                  }}
                  title={p.title}
                >
                  <span className="provider-tab-name">{p.name}</span>
                  <span className="provider-tab-sub">{p.sub}</span>
                </button>
              ))}
            </div>

            {form.provider === 'agy-cli' && (
              <>
                {renderCliSetupBlock('agy-cli', cliStatus.agyInstalled, cliStatus.agyAuth, cliStatus.agyPath)}
                {renderRoutingToggle(form.agyRoutingMode, (m) => updateField('agyRoutingMode', m))}

                {form.agyRoutingMode === 'adaptive' ? (
                  <span className="kv">
                    ≥25s 王者档 neon-med · 15-24s 极速档 helium-med · 9-14s 闪电档 · 复盘 neon-high
                  </span>
                ) : (
                  <>
                    <div className="field">
                      <div className="field-label">
                        <span>模型 · 留空使用默认</span>
                        <button
                          type="button"
                          className="btn btn--sm"
                          onClick={handleListAgyModels}
                          disabled={loadingModels}
                        >
                          {loadingModels ? <Loader2 size={10} className="spin" /> : <RefreshCw size={10} />}
                          获取 agy 模型
                        </button>
                      </div>
                      {agyModels.length > 0 ? (
                        <select
                          className="input"
                          value={form.agyModel}
                          onChange={(e) => updateField('agyModel', e.target.value)}
                        >
                          <option value="">默认模型</option>
                          {agyModels.map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          className="input"
                          value={form.agyModel}
                          onChange={(e) => updateField('agyModel', e.target.value)}
                          placeholder="留空自动使用 agy 默认模型"
                        />
                      )}
                      {modelsError && <span className="field-error">{modelsError}</span>}
                    </div>

                    <EffortSelector value={form.agyEffort} onChange={(v) => updateField('agyEffort', v)} />
                  </>
                )}
              </>
            )}

            {form.provider === 'codex-cli' && (
              <>
                {renderCliSetupBlock('codex-cli', cliStatus.codexInstalled, cliStatus.codexAuth, cliStatus.codexPath)}
                {renderRoutingToggle(form.codexRoutingMode, (m) => updateField('codexRoutingMode', m))}

                {form.codexRoutingMode === 'adaptive' ? (
                  <span className="kv">
                    自动沿用 ChatGPT 订阅旗舰模型 · 按倒计时动态调节推理深度 (low/med/high)
                  </span>
                ) : (
                  <>
                    <div className="field">
                      <span className="field-label">模型 · 留空沿用订阅默认</span>
                      <input
                        className="input"
                        value={form.codexModel}
                        onChange={(e) => updateField('codexModel', e.target.value)}
                        placeholder="留空沿用默认，例如 gpt-5"
                      />
                    </div>

                    <EffortSelector value={form.codexEffort} onChange={(v) => updateField('codexEffort', v)} />
                  </>
                )}
              </>
            )}

            {form.provider === 'claude-cli' && (
              <>
                {renderCliSetupBlock('claude-cli', cliStatus.claudeInstalled, cliStatus.claudeAuth, cliStatus.claudePath)}
                {renderRoutingToggle(form.claudeRoutingMode, (m) => updateField('claudeRoutingMode', m))}

                {form.claudeRoutingMode === 'adaptive' ? (
                  <span className="kv">
                    ≥25s Sonnet(med) · 15-24s Sonnet(low) · 9-14s Haiku · 复盘 Opus(自动回退 Sonnet)
                  </span>
                ) : (
                  <>
                    <div className="field">
                      <span className="field-label">模型 · 留空默认 sonnet</span>
                      <input
                        className="input"
                        value={form.claudeModel}
                        onChange={(e) => updateField('claudeModel', e.target.value)}
                        placeholder="sonnet / haiku / opus"
                      />
                    </div>

                    <EffortSelector value={form.claudeEffort} onChange={(v) => updateField('claudeEffort', v)} />
                  </>
                )}
              </>
            )}

            {form.provider === 'http-api' && (
              <>
                <div className="field">
                  <span className="field-label">协议格式</span>
                  <div className="seg seg--block seg--2">
                    {(['gemini', 'openai'] as HttpApiFormat[]).map((fmt) => (
                      <button
                        key={fmt}
                        type="button"
                        className={`seg-btn ${form.httpApiFormat === fmt ? 'is-active' : ''}`}
                        onClick={() => updateField('httpApiFormat', fmt)}
                      >
                        {fmt === 'gemini' ? 'Gemini REST' : 'OpenAI 兼容'}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="field">
                  <span className="field-label">Base URL</span>
                  <input
                    className="input"
                    value={form.httpBaseUrl}
                    onChange={(e) => updateField('httpBaseUrl', e.target.value)}
                    placeholder={
                      form.httpApiFormat === 'gemini'
                        ? 'https://generativelanguage.googleapis.com'
                        : 'https://api.openai.com/v1'
                    }
                  />
                </div>

                <div className="field">
                  <span className="field-label">API Key</span>
                  <div className="field-row">
                    <input
                      className="input"
                      type={showKey ? 'text' : 'password'}
                      value={form.httpApiKey}
                      onChange={(e) => updateField('httpApiKey', e.target.value)}
                      placeholder="sk-… / AIza…"
                    />
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => setShowKey((v) => !v)}
                      aria-label={showKey ? '隐藏密钥' : '显示密钥'}
                    >
                      {showKey ? <EyeOff size={13} /> : <Eye size={13} />}
                    </button>
                  </div>
                </div>

                <div className="field">
                  <span className="field-label">模型名称</span>
                  <input
                    className="input"
                    value={form.httpModel}
                    onChange={(e) => updateField('httpModel', e.target.value)}
                    placeholder="gemini-2.5-flash"
                  />
                </div>
              </>
            )}

            <div className="field">
              <span className="field-label">AI 超时时间 (秒)</span>
              <div className="range-row">
                <input
                  type="range"
                  className="range"
                  min={6}
                  max={45}
                  step={1}
                  value={form.llmTimeoutSec}
                  onChange={(e) => updateField('llmTimeoutSec', Number(e.target.value))}
                />
                <input
                  type="number"
                  className="range-num"
                  min={5}
                  max={120}
                  value={form.llmTimeoutSec}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v)) updateField('llmTimeoutSec', Math.max(5, Math.min(120, Math.round(v))));
                  }}
                />
              </div>
            </div>

            <button type="button" className="btn btn--primary btn--block" onClick={handleTestConnection} disabled={testing}>
              {testing ? <Loader2 size={12} className="spin" /> : <Wifi size={12} />}
              {testing ? '测试中…' : '测试连接'}
            </button>
            <ResultLine result={testResult} />
          </section>

          {/* ---------- Draft strategy ---------- */}
          <section className="sheet-section">
            <div className="sheet-section-head">
              <span className="cap">选人策略</span>
            </div>

            <span className="cap toggle-group-cap">选人时自动显示</span>
            <Toggle
              label="峡谷征召（排位/匹配）"
              desc="单双排 / 灵活排位 / 征召匹配 · 五路自适应"
              on={form.autoShowSrDraft}
              onToggle={() => updateField('autoShowSrDraft', !form.autoShowSrDraft)}
            />
            <Toggle
              label="大乱斗 / 海克斯大乱斗"
              desc="当前英雄 + 备选席 · 保留 / 换英雄建议"
              on={form.autoShowAram}
              onToggle={() => updateField('autoShowAram', !form.autoShowAram)}
            />
            <Toggle
              label="斗魂竞技场 (Arena)"
              desc="2v2 搭档 · 前四率 / 吃鸡率 / 搭档增益"
              on={form.autoShowArena}
              onToggle={() => updateField('autoShowArena', !form.autoShowArena)}
            />
            <Toggle
              label="关闭时隐藏到托盘"
              desc="点击 × 隐藏到托盘（右键托盘退出）"
              on={form.autoHideToTray}
              onToggle={() => updateField('autoHideToTray', !form.autoHideToTray)}
            />
            <Toggle
              label="下路包含法师 (APC)"
              desc="打下路时将炸弹人、卡尔萨斯、萨勒芬妮等法系下路纳入推荐"
              on={form.includeApc}
              onToggle={() => updateField('includeApc', !form.includeApc)}
            />
            <Toggle
              label="轮到我时自动触发 AI 精排"
              desc="进入选人自动调用（含倒计时分档与状态缓存）"
              on={form.autoTriggerLlm}
              onToggle={() => updateField('autoTriggerLlm', !form.autoTriggerLlm)}
            />

            <div className="field">
              <span className="field-label">
                <span>排除不想玩的英雄</span>
                <span className="tabular" style={{ color: 'var(--tx-3)' }}>
                  {form.excludedChampIds.length}
                </span>
              </span>
              <label className="search search--sm">
                <Search size={11} />
                <input
                  type="text"
                  value={exclQuery}
                  onChange={(e) => setExclQuery(e.target.value)}
                  placeholder="搜索任意英雄添加排除…"
                />
              </label>
              {exclResults.length > 0 && (
                <div className="picker-grid" style={{ maxHeight: 112 }}>
                  {exclResults.map((c) => (
                    <button key={c.id} type="button" className="picker-item" onClick={() => addExcluded(c.id)}>
                      <Portrait src={c.iconUrl} name={c.zhName} size={20} />
                      <span className="picker-item-text">
                        <span className="picker-item-zh">{c.zhName}</span>
                        <span className="picker-item-en">{c.enName}</span>
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {form.excludedChampIds.length > 0 && (
                <div className="chips">
                  {form.excludedChampIds.map((id) => {
                    const c = patch?.champions[id];
                    return (
                      <span key={id} className="chip">
                        <Portrait src={c?.iconUrl} name={c ? c.zhName : '#'} size={16} />
                        <span>{c ? c.zhName : `#${id}`}</span>
                        <button type="button" className="chip-x" onClick={() => removeExcluded(id)} aria-label="移除">
                          <X size={9} />
                        </button>
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
          </section>

          {/* ---------- LLM Coach ---------- */}
          <section className="sheet-section">
            <div className="sheet-section-head">
              <span className="cap">教练</span>
            </div>

            <Toggle
              label="语音播报"
              desc="加载计划 · 阵亡复盘 · 热键问答时开口，其余时间保持安静"
              on={form.coachVoiceEnabled}
              onToggle={() => updateField('coachVoiceEnabled', !form.coachVoiceEnabled)}
            />
            {form.coachVoiceEnabled && (
              <>
                <div className="field">
                  <span className="field-label">
                    <span>语速</span>
                    <span className="num">{form.coachVoiceRate.toFixed(2)}x</span>
                  </span>
                  <input
                    type="range"
                    className="range"
                    min={0.9}
                    max={1.35}
                    step={0.05}
                    value={form.coachVoiceRate}
                    onChange={(e) => updateField('coachVoiceRate', Number(e.target.value))}
                    aria-label="语速"
                  />
                </div>
                <div className="field">
                  <span className="field-label">
                    <span>音量</span>
                    <span className="num">{Math.round(form.coachVoiceVolume * 100)}%</span>
                  </span>
                  <input
                    type="range"
                    className="range"
                    min={0.1}
                    max={1}
                    step={0.05}
                    value={form.coachVoiceVolume}
                    onChange={(e) => updateField('coachVoiceVolume', Number(e.target.value))}
                    aria-label="音量"
                  />
                </div>
                <div className="field-label">
                  <span className="kv">在线高清中文语音 · 安装 Windows 中文语音包可离线</span>
                  <button
                    type="button"
                    className="btn btn--sm"
                    onClick={handlePreviewVoice}
                    disabled={previewingVoice || !window.advisorApi}
                    title={window.advisorApi ? '以当前语速 / 音量试听' : '浏览器预览模式下不可试听'}
                  >
                    {previewingVoice ? <Loader2 size={10} className="spin" /> : <Volume2 size={10} />}
                    试听
                  </button>
                </div>
              </>
            )}

            <Toggle
              label="悬浮字幕"
              desc="无边框窗口模式可见 · 独占全屏仅语音 · 不抢焦点"
              on={form.coachSubtitleEnabled}
              onToggle={() => updateField('coachSubtitleEnabled', !form.coachSubtitleEnabled)}
            />
            {form.coachSubtitleEnabled && (
              <div className="field">
                <span className="field-label">字幕位置</span>
                <div className="seg seg--block seg--2">
                  {COACH_PILL_POSITIONS.map(([pos, label]) => (
                    <button
                      key={pos}
                      type="button"
                      className={`seg-btn ${form.coachSubtitlePosition === pos ? 'is-active' : ''}`}
                      onClick={() => updateField('coachSubtitlePosition', pos)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="field">
              <div className="field-label">
                <span>局内主窗</span>
                {settings.coachSecondaryPos && (
                  <button
                    type="button"
                    className="link"
                    onClick={() => void onSaveSettings({ coachSecondaryPos: null })}
                    title="清除已记住的副屏拖拽位置，恢复默认贴边"
                  >
                    重置副屏位置
                  </button>
                )}
              </div>
              <div className="seg seg--block seg--2">
                {COACH_IN_GAME_DISPLAY_MODES.map(([modeId, label]) => (
                  <button
                    key={modeId}
                    type="button"
                    className={`seg-btn ${form.coachInGameDisplay === modeId ? 'is-active' : ''}`}
                    onClick={() => updateField('coachInGameDisplay', modeId)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <span className="kv">检测到副屏时局内自动移至副屏近侧显示开局计划与实时教练（不抢焦点）；单屏自动藏托盘</span>
            </div>

            <div className="field">
              <span className="field-label">主动程度</span>
              <div className="seg seg--block">
                {COACH_PROACTIVE_LEVELS.map(([lv, label]) => (
                  <button
                    key={lv}
                    type="button"
                    className={`seg-btn ${form.coachProactiveLevel === lv ? 'is-active' : ''}`}
                    onClick={() => updateField('coachProactiveLevel', lv)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <span className="kv">仅按需: 开局计划 · F6/F7 · 复盘 · 精简(推荐): +阵亡/大转折 · 标准: +敌方关键成装</span>
            </div>

            <Toggle
              label="赛后复盘"
              desc="结算时弹回侧栏 · 3 个决定性时刻 + 下局只改一件事"
              on={form.coachPostGameEnabled}
              onToggle={() => updateField('coachPostGameEnabled', !form.coachPostGameEnabled)}
            />

            <div className="field">
              <div className="field-label">
                <span>局内热键</span>
                <span className="hk-status">
                  {busyHotkeys.length > 0 ? (
                    <span
                      className="hk-status-warn"
                      title="其他程序已占用该热键，请点击下方切换至其他组合"
                    >
                      {busyHotkeys.join(' / ')} 被占用
                    </span>
                  ) : (
                    <span>
                      {activeHk.shortLabels.askNow} 问 · {activeHk.shortLabels.augmentScan} 强 ·{' '}
                      {activeHk.shortLabels.muteToggle} 静
                    </span>
                  )}
                </span>
              </div>
              <div className="seg seg--block">
                {HOTKEY_PRESET_ORDER.map((presetId) => (
                  <button
                    key={presetId}
                    type="button"
                    className={`seg-btn ${form.coachHotkeyPreset === presetId ? 'is-active' : ''}`}
                    onClick={() => updateField('coachHotkeyPreset', presetId)}
                  >
                    {COACH_HOTKEY_PRESETS[presetId].label}
                  </button>
                ))}
              </div>
              <span className="kv">仅对局中生效 · 只监听不拦截 · 遇冲突可一键换档</span>
            </div>

            {recentHabits.length > 0 && (
              <div className="habit-hist">
                <div className="habit-hist-head">
                  <button
                    type="button"
                    className="habit-hist-toggle"
                    onClick={() => setShowHabits((v) => !v)}
                    aria-expanded={showHabits}
                  >
                    <span>习惯记忆</span>
                    <span className="habit-hist-count num">{recentHabits.length} 条</span>
                    {showHabits ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                  </button>
                  {showHabits && onDismissHabit && (
                    <button
                      type="button"
                      className="link"
                      onClick={() => void onDismissHabit(undefined)}
                      title="清空所有已记录的教练习惯"
                    >
                      清空
                    </button>
                  )}
                </div>
                {showHabits && (
                  <ul className="habit-hist-list">
                    {recentHabits.map((h) => (
                      <li key={h.matchId} className="habit-hist-row">
                        <span className="habit-hist-text">
                          {h.championZh && <span className="habit-hist-champ">{h.championZh}</span>}
                          {h.habit}
                        </span>
                        {onDismissHabit && (
                          <button
                            type="button"
                            className="habit-hist-del"
                            onClick={() => void onDismissHabit(h.matchId)}
                            title="移除这条习惯"
                            aria-label="移除这条习惯"
                          >
                            <X size={10} />
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </section>

          {/* ---------- Patch data ---------- */}
          <section className="sheet-section">
            <div className="sheet-section-head">
              <span className="cap">版本数据</span>
              <span className="kv">
                {patch ? (
                  <>
                    <strong>v{patch.shortPatch}</strong> · {patch.region}
                  </>
                ) : (
                  '未加载'
                )}
              </span>
            </div>
            <div className="field">
              <span className="field-label">数据服务器</span>
              <div className="seg seg--block seg--4">
                {PATCH_REGIONS.map(([regionId, label]) => (
                  <button
                    key={regionId}
                    type="button"
                    className={`seg-btn ${form.patchRegion === regionId ? 'is-active' : ''}`}
                    onClick={() => updateField('patchRegion', regionId)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <span className="kv">
              {patch ? (
                <>
                  生成于 <strong>{patch.generatedAt.slice(0, 16).replace('T', ' ')}</strong> · {patch.roleChampionIds ? '五路' : '下路'}{' '}
                  <strong>
                    {patch.roleChampionIds
                      ? Object.values(patch.roleChampionIds).reduce((n, ids) => n + ids.length, 0)
                      : patch.botChampionIds.length}
                  </strong>{' '}
                  · 英雄 <strong>{Object.keys(patch.champions).length}</strong>
                </>
              ) : (
                '暂无本地快照，请点击下方按钮同步'
              )}
            </span>
            <button type="button" className="btn btn--block" onClick={handleSyncPatch} disabled={syncingPatch}>
              {syncingPatch ? <Loader2 size={12} className="spin" /> : <RefreshCw size={12} />}
              {syncingPatch ? '正在同步版本数据…' : '立即更新版本数据'}
            </button>
            <ResultLine result={syncResult} />

            <div className="field-label" style={{ marginTop: 8 }}>
              <span className="kv">
                软件版本 <strong>v{(latestUpdateInfo ?? appUpdate)?.currentVersion ?? '1.1.0'}</strong>
              </span>
              <span className="sheet-head-links">
                {(latestUpdateInfo ?? appUpdate)?.hasUpdate && (
                  <button
                    type="button"
                    className="link link--brass"
                    onClick={() =>
                      void window.advisorApi?.openExternalUrl(
                        (latestUpdateInfo ?? appUpdate)!.releaseUrl,
                      )
                    }
                  >
                    前往下载
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn--sm"
                  onClick={() => void handleCheckAppUpdate()}
                  disabled={checkingUpdate}
                >
                  {checkingUpdate ? <Loader2 size={10} className="spin" /> : <RefreshCw size={10} />}
                  检查更新
                </button>
              </span>
            </div>
            <ResultLine result={updateResult} />
          </section>

          {/* ---------- Advanced ---------- */}
          <section className="sheet-section">
            <button type="button" className="sheet-section-head" onClick={() => setShowAdvanced((v) => !v)}>
              <span className="cap">高级路径</span>
              <span className="icon-btn" aria-hidden>
                {showAdvanced ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
              </span>
            </button>
            {showAdvanced && (
              <>
                <div className="field">
                  <span className="field-label">自定义 agy 路径</span>
                  <input
                    className="input"
                    value={form.agyPath}
                    onChange={(e) => updateField('agyPath', e.target.value)}
                    placeholder="留空自动搜索 PATH / 默认安装位置"
                  />
                </div>
                <div className="field">
                  <span className="field-label">自定义 codex 路径</span>
                  <input
                    className="input"
                    value={form.codexPath}
                    onChange={(e) => updateField('codexPath', e.target.value)}
                    placeholder="留空自动搜索"
                  />
                </div>
                <div className="field">
                  <span className="field-label">自定义 claude 路径</span>
                  <input
                    className="input"
                    value={form.claudePath}
                    onChange={(e) => updateField('claudePath', e.target.value)}
                    placeholder="留空自动搜索"
                  />
                </div>
                <div className="field">
                  <span className="field-label">LCU lockfile 路径</span>
                  <input
                    className="input"
                    value={form.customLockfilePath}
                    onChange={(e) => updateField('customLockfilePath', e.target.value)}
                    placeholder="D:\Riot Games\League of Legends\lockfile"
                  />
                </div>
                <div className="field">
                  <span className="field-label">远程版本数据 Feed URL</span>
                  <input
                    className="input"
                    value={form.remotePatchFeedUrl}
                    onChange={(e) => updateField('remotePatchFeedUrl', e.target.value)}
                    placeholder="留空使用默认源"
                  />
                </div>
              </>
            )}
          </section>
        </div>

        <div className="sheet-foot">
          <button type="button" className="link" onClick={onClose}>
            取消
          </button>
          <button type="button" className="btn btn--primary" onClick={handleSave} disabled={saving}>
            {saving ? <Loader2 size={11} className="spin" /> : <Check size={11} />}
            保存设置
          </button>
        </div>
      </div>
    </div>
  );
};
