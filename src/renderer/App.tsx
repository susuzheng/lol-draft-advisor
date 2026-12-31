import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Minus, Pin, PinOff, Settings, Sparkles, VolumeX, X } from 'lucide-react';
import {
  ALL_ROLES,
  AppSettings,
  AppUpdateInfo,
  BanSuggestion,
  CliStatus,
  DEFAULT_SETTINGS,
  DraftSlot,
  DraftState,
  GameModeKind,
  LcuStatus,
  LlmProviderType,
  LlmRerankResult,
  LlmStatusEvent,
  PatchSnapshot,
  QuantAnalysisResult,
  ROLE_LABELS_ZH,
  Role,
} from '../shared/types';
import {
  getHotkeyPresetConfig,
  type CoachLifecyclePhase,
  type CoachStatusState,
  type LiveSimAction,
} from '../shared/coachTypes';
import {
  computeCanonicalCacheKey,
  getAutoDebounceMs,
  isSubstantiveAramChange,
} from '../shared/llmRouting';
import { analyzeDraft } from '../shared/scoringEngine';
import { getAllySlotByRole, resolveMyRole } from '../shared/roleInference';
import { DraftBanner } from './components/DraftBanner';
import { PickCard } from './components/PickCard';
import { Portrait } from './components/Portrait';
import { SimulatorDrawer } from './components/SimulatorDrawer';
import { SettingsModal } from './components/SettingsModal';
import { GamePlanView } from './components/GamePlanView';
import { LiveCoachView } from './components/LiveCoachView';
import { DebriefView } from './components/DebriefView';
import { LiveSimControls } from './components/LiveSimControls';
import { OnboardingView, type SubscriptionCliProvider } from './components/OnboardingView';
import { playTtsPayload, stopTtsPlayback } from './audioPlayer';
import {
  MODE_FULL_LABEL,
  MODE_LABEL,
  ROLE_CHAR,
  SIMULATOR_PRESETS,
  applySlotChampion,
  draftModeOf,
  isAramMode,
  nextRoleOverride,
  withLocalRole,
} from './simulatorPresets';

type DraftMode = 'live' | 'simulator';

interface PartnerOverride {
  champId: number;
  /** Role the champion is pinned to (quant.primaryPartnerRole at click time). */
  role: Role;
}

interface ModeOverrides {
  enemyRoles: Record<number, Role | undefined>;
  partner?: PartnerOverride;
  /** Manual "my role" (titlebar chip). undefined = auto-follow LCU assignedPosition / sim seat. */
  roleOverride?: Role;
  /** ARAM / Mayhem (live): champions manually added to / hidden from the client's bench. */
  benchAdded?: number[];
  benchHidden?: number[];
}

const EMPTY_OVERRIDES: ModeOverrides = { enemyRoles: {} };

type CoachViewPhase = Extract<CoachLifecyclePhase, 'plan' | 'live' | 'debrief'>;

const COACH_VIEW_PHASES: ReadonlySet<CoachLifecyclePhase> = new Set<CoachLifecyclePhase>(['plan', 'live', 'debrief']);

const COACH_PHASE_LABEL: Record<CoachViewPhase, string> = {
  plan: '计划',
  live: '对局',
  debrief: '复盘',
};

const COACH_PHASE_TITLE: Record<CoachViewPhase, string> = {
  plan: '教练 · 本局计划',
  live: '教练 · 对局中（F6 问教练 · F7 识强化 · F8 静音）',
  debrief: '教练 · 赛后复盘',
};

function isCoachViewPhase(phase: CoachLifecyclePhase | undefined): phase is CoachViewPhase {
  return Boolean(phase && COACH_VIEW_PHASES.has(phase));
}

/** Fallback partner role per my role (engine normally provides primaryPartnerRole). */
const DEFAULT_PARTNER_ROLE: Record<Role, Role> = {
  TOP: 'JUNGLE',
  JUNGLE: 'MIDDLE',
  MIDDLE: 'JUNGLE',
  BOTTOM: 'UTILITY',
  UTILITY: 'BOTTOM',
};

const DEFAULT_CLI_STATUS: CliStatus = {
  agyInstalled: false,
  agyPath: '',
  codexInstalled: false,
  codexPath: '',
  claudeInstalled: false,
  claudePath: '',
};

const DEFAULT_LCU_STATUS: LcuStatus = {
  connected: false,
  inChampSelect: false,
  message: window.advisorApi ? '正在检测美服客户端…' : '浏览器预览模式（无 Electron API）',
};

const PATCH_STALE_MS = 14 * 24 * 60 * 60 * 1000;

interface StandbyAiSummary {
  label: string;
  detail: string;
  tone: 'ok' | 'warn' | 'miss';
  needsConfig: boolean;
}

function getStandbyAiSummary(settings: AppSettings, cliStatus: CliStatus): StandbyAiSummary {
  if (settings.provider === 'http-api') {
    const hasKey = Boolean(settings.httpApiKey.trim());
    return {
      label: 'API Key',
      detail: hasKey ? settings.httpModel.trim() || '已配置' : '未配置密钥',
      tone: hasKey ? 'ok' : 'warn',
      needsConfig: !hasKey,
    };
  }

  const entry =
    settings.provider === 'agy-cli'
      ? {
          name: 'Gemini',
          routing: settings.agyRoutingMode,
          installed: cliStatus.agyInstalled,
          auth: cliStatus.agyAuth,
        }
      : settings.provider === 'codex-cli'
        ? {
            name: 'ChatGPT',
            routing: settings.codexRoutingMode,
            installed: cliStatus.codexInstalled,
            auth: cliStatus.codexAuth,
          }
        : {
            name: 'Claude',
            routing: settings.claudeRoutingMode,
            installed: cliStatus.claudeInstalled,
            auth: cliStatus.claudeAuth,
          };

  const label = `${entry.name} ${entry.routing === 'adaptive' ? '自适应' : '固定'}`;
  if (!entry.installed) {
    return { label, detail: 'CLI 未安装', tone: 'miss', needsConfig: true };
  }
  if (entry.auth === 'unauthenticated') {
    return { label, detail: '待浏览器登录', tone: 'warn', needsConfig: true };
  }
  return {
    label,
    detail: entry.auth === 'authenticated' ? '已就绪' : '已检测到 CLI',
    tone: 'ok',
    needsConfig: false,
  };
}

function formatLlmTooltip(result: LlmRerankResult): string {
  const parts: string[] = [result.headline];
  if (result.laneVerdict) parts.push('', result.laneVerdict);
  const metaParts: string[] = [];
  if (result.tierLabel) metaParts.push(result.tierLabel);
  metaParts.push(result.model || result.provider);
  if (result.cached) {
    metaParts.push('CACHE · 0ms');
  } else {
    metaParts.push(`${(result.elapsedMs / 1000).toFixed(1)}s`);
  }
  const usage = result.tokenUsage;
  if (!result.cached && usage && usage.inputTokens > 0 && usage.cacheReadTokens > 0) {
    const pct = Math.round((usage.cacheReadTokens / usage.inputTokens) * 100);
    metaParts.push(`缓存命中 ${pct}%`);
  }
  parts.push('', metaParts.join(' · '));
  return parts.join('\n');
}

function applySlotOverrides(draft: DraftState, overrides: ModeOverrides, patch: PatchSnapshot | null): DraftState {
  let myTeam: DraftSlot[] = draft.myTeam;
  const partner = overrides.partner;

  if (partner) {
    const allies = draft.myTeam.filter((s) => s.cellId !== draft.localPlayerCellId);
    const isArena = draft.gameMode === 'arena';
    const assigned = isArena ? undefined : allies.find((s) => s.assignedPosition === partner.role);
    const inferred =
      !isArena && !assigned && patch ? getAllySlotByRole(draft.myTeam, draft.localPlayerCellId, partner.role, patch) : null;
    const target = assigned ?? inferred ?? (isArena ? allies[0] : undefined) ?? allies.find((s) => s.effectiveChampionId <= 0) ?? allies[0];

    if (target) {
      myTeam = draft.myTeam.map((s) =>
        s.cellId === target.cellId
          ? {
              ...s,
              effectiveChampionId: partner.champId,
              manualChampionOverride: partner.champId,
              // Pin the role so getAllySlotByRole honors the override even without assignedPosition (SR only).
              manualRoleOverride: isArena ? s.manualRoleOverride : partner.role,
              status: s.status === 'empty' ? 'intent' : s.status,
            }
          : s,
      );
    }
  }

  const enemyRoles = overrides.enemyRoles;
  const theirTeam = draft.theirTeam.map((s) =>
    Object.prototype.hasOwnProperty.call(enemyRoles, s.cellId) ? { ...s, manualRoleOverride: enemyRoles[s.cellId] } : s,
  );

  return { ...draft, myTeam, theirTeam, benchChampionIds: mergeBench(draft, overrides) };
}

/** Live ARAM bench = client bench − hidden + manual adds (simulator edits the draft directly). */
function mergeBench(draft: DraftState, overrides: ModeOverrides): number[] | undefined {
  const added = overrides.benchAdded ?? [];
  const hidden = overrides.benchHidden ?? [];
  if (added.length === 0 && hidden.length === 0) return draft.benchChampionIds;
  const hiddenSet = new Set(hidden);
  const base = (draft.benchChampionIds ?? []).filter((id) => !hiddenSet.has(id));
  for (const id of added) if (!base.includes(id) && !hiddenSet.has(id)) base.push(id);
  return base;
}

const MODE_CHIP_TITLE: Record<GameModeKind, string> = {
  'sr-draft': '峡谷征召',
  aram: '极地大乱斗 · 当前英雄 + 备选席 · 保留 / 换英雄建议',
  'aram-mayhem': '海克斯大乱斗 · 当前英雄 + 备选席 · 考虑海克斯增幅',
  arena: '斗魂竞技场 · 2v2 搭档 · 前四 / 吃鸡 / 均名',
};

/** Collapse a verbose ban reason into a 2–4 char cue (full text lives in the tooltip). */
function banCue(reason: string): string {
  if (reason.startsWith('克制')) return '克你';
  if (reason.startsWith('版本')) return '版本强';
  return reason.replace(/\s*[(（].*$/, '').slice(0, 4);
}

interface RoleChipProps {
  role: Role | null;
  source: 'lcu' | 'manual' | 'default' | null;
  overridden: boolean;
  disabled: boolean;
  onSelect: (role: Role | undefined) => void;
}

/** Whisper-quiet 1-char role chip with a tiny inline popover (上/野/中/下/辅 + 自动). */
function RoleChip({ role, source, overridden, disabled, onSelect }: RoleChipProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  const sourceText =
    source === 'manual' ? '手动指定' : source === 'lcu' ? '客户端分配' : source === 'default' ? '默认' : '';
  const title = disabled
    ? '我的位置 · 进入选人后自动识别'
    : `我的位置 · ${role ? ROLE_LABELS_ZH[role] : '未知'}${sourceText ? ` · ${sourceText}` : ''}\n点击切换`;

  return (
    <div className="rchip-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`rchip ${overridden ? 'is-manual' : ''} ${open ? 'is-open' : ''}`}
        onClick={() => setOpen((v) => !v)}
        disabled={disabled}
        title={title}
        aria-label={title}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        {role ? ROLE_CHAR[role] : '·'}
      </button>
      {open && (
        <div className="rpop" role="menu" aria-label="选择我的位置">
          {ALL_ROLES.map((r) => (
            <button
              key={r}
              type="button"
              role="menuitemradio"
              aria-checked={role === r}
              className={`rpop-btn ${role === r ? 'is-active' : ''} ${role === r && overridden ? 'is-manual' : ''}`}
              title={ROLE_LABELS_ZH[r]}
              onClick={() => {
                onSelect(r);
                setOpen(false);
              }}
            >
              {ROLE_CHAR[r]}
            </button>
          ))}
          <span className="rpop-sep" aria-hidden />
          <button
            type="button"
            role="menuitemradio"
            aria-checked={!overridden}
            className={`rpop-auto ${!overridden ? 'is-active' : ''}`}
            title="自动跟随客户端分路"
            onClick={() => {
              onSelect(undefined);
              setOpen(false);
            }}
          >
            自动
          </button>
        </div>
      )}
    </div>
  );
}

function BanStrip({ bans, focus }: { bans: BanSuggestion[]; focus: boolean }) {
  return (
    <section className={`bans ${focus ? 'bans--focus' : ''}`}>
      <span className="bans-cap">Ban</span>
      <div className="bans-list">
        {bans.slice(0, 3).map((b) => (
          <div
            key={b.championId}
            className="ban"
            title={`${b.zhName} (${b.enName}) · 威胁 ${b.threatScore}\n${b.reason}`}
          >
            <Portrait src={b.iconUrl} name={b.zhName} size={30} className="portrait--round" />
            <span className="ban-text">
              <span className="ban-name">{b.zhName}</span>
              <span className="ban-cue">{banCue(b.reason)}</span>
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

export default function App() {
  const hasApi = Boolean(window.advisorApi);

  const [mode, setMode] = useState<DraftMode>(hasApi ? 'live' : 'simulator');
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [patch, setPatch] = useState<PatchSnapshot | null>(null);
  const [cliStatus, setCliStatus] = useState<CliStatus>(DEFAULT_CLI_STATUS);
  const [lcuStatus, setLcuStatus] = useState<LcuStatus>(DEFAULT_LCU_STATUS);

  const [liveDraft, setLiveDraft] = useState<DraftState | null>(null);
  const [simDraft, setSimDraft] = useState<DraftState>(() => SIMULATOR_PRESETS[0].build(null));
  const [simDrawerOpen, setSimDrawerOpen] = useState(false);

  // Interactive overrides are isolated per mode so live LCU ticks never wipe simulator edits
  // and simulator overrides never leak into a live draft (or vice versa).
  const [overridesByMode, setOverridesByMode] = useState<Record<DraftMode, ModeOverrides>>({
    live: EMPTY_OVERRIDES,
    simulator: EMPTY_OVERRIDES,
  });

  const [showAllPicks, setShowAllPicks] = useState(false);
  const [expandedPickId, setExpandedPickId] = useState<number | null>(null);
  const [banExpandedManual, setBanExpandedManual] = useState<boolean | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialProvider, setSettingsInitialProvider] = useState<LlmProviderType | undefined>(undefined);
  const [initLoaded, setInitLoaded] = useState(!hasApi);
  const [onboardingManualOpen, setOnboardingManualOpen] = useState(false);
  const [appUpdate, setAppUpdate] = useState<AppUpdateInfo | null>(null);

  const [llmEvent, setLlmEvent] = useState<LlmStatusEvent>({ state: 'idle' });
  const [llmResultsByKey, setLlmResultsByKey] = useState<Record<string, LlmRerankResult>>({});
  const [llmElapsedMs, setLlmElapsedMs] = useState(0);

  const [coachState, setCoachState] = useState<CoachStatusState | null>(null);
  const prevCoachPhaseRef = useRef<CoachLifecyclePhase>('standby');

  const autoDebounceRef = useRef<number | null>(null);
  const lastTriggeredKeyRef = useRef<string>('');
  const cancelledKeysRef = useRef<Set<string>>(new Set());
  const inFlightMetaRef = useRef<{ key: string; draft: DraftState; quant: QuantAnalysisResult } | null>(null);
  const simHydratedRef = useRef(false);
  const prevInChampSelectRef = useRef(false);
  const lastFocusRecheckRef = useRef(0);

  const resetOverrides = useCallback((target: DraftMode) => {
    setOverridesByMode((prev) => (prev[target] === EMPTY_OVERRIDES ? prev : { ...prev, [target]: EMPTY_OVERRIDES }));
  }, []);

  // Hydrate initial state from Electron IPC (or graceful preview fallback)
  useEffect(() => {
    const api = window.advisorApi;
    if (!api) {
      fetch('./data/patch_latest.json')
        .then((res) => (res.ok ? res.json() : null))
        .then((data: PatchSnapshot | null) => {
          if (data?.champions) {
            simHydratedRef.current = true;
            setPatch(data);
            setSimDraft(SIMULATOR_PRESETS[0].build(data));
          }
        })
        .catch(() => {
          // Preview without bundled JSON stays non-fatal
        });
      return;
    }

    let disposed = false;
    api
      .getInitState()
      .then((init) => {
        if (disposed) return;
        setSettings(init.settings);
        setPatch(init.patch);
        setLcuStatus(init.lcuStatus);
        setCliStatus(init.cliStatus);
        if (init.draft) {
          prevInChampSelectRef.current = init.draft.inChampSelect;
          setLiveDraft(init.draft);
        }
        if (init.patch && !simHydratedRef.current) {
          simHydratedRef.current = true;
          setSimDraft(SIMULATOR_PRESETS[0].build(init.patch));
        }
        setInitLoaded(true);
        void api
          .detectClis()
          .then((freshCli) => {
            if (!disposed) setCliStatus(freshCli);
          })
          .catch(() => {
            // Non-fatal: manual refresh in Settings remains available
          });
        void api
          .checkAppUpdate(false)
          .then((info) => {
            if (!disposed) setAppUpdate(info);
          })
          .catch(() => {
            // Non-fatal: offline or rate-limited
          });
      })
      .catch(() => {
        // Keep safe defaults
        if (!disposed) setInitLoaded(true);
      });

    const unsubDraft = api.onLcuDraftUpdate((d) => {
      setLiveDraft(d);
      const enteredChampSelect = !prevInChampSelectRef.current && d.inChampSelect;
      const leftChampSelect = prevInChampSelectRef.current && !d.inChampSelect;
      prevInChampSelectRef.current = d.inChampSelect;
      if (enteredChampSelect) {
        resetOverrides('live');
        setMode('live');
      } else if (leftChampSelect) {
        resetOverrides('live');
        setLlmResultsByKey({});
        lastTriggeredKeyRef.current = '';
        cancelledKeysRef.current.clear();
        inFlightMetaRef.current = null;
        void api.clearLlmCache();
      }
    });
    const unsubLcu = api.onLcuStatus((st) => setLcuStatus(st));
    const unsubLlm = api.onLlmStatus((ev) => {
      setLlmEvent(ev);
      if (
        ev.state === 'done' ||
        ev.state === 'error' ||
        ev.state === 'cancelled' ||
        ev.state === 'skipped' ||
        ev.state === 'idle'
      ) {
        inFlightMetaRef.current = null;
      }
      if (ev.state === 'done' && ev.requestKey && ev.result) {
        const key = ev.requestKey;
        const result = ev.result;
        setLlmResultsByKey((prev) => ({ ...prev, [key]: result }));
      }
    });
    const unsubPatch = api.onPatchUpdated((nextPatch) => {
      setPatch(nextPatch);
      if (!simHydratedRef.current) {
        simHydratedRef.current = true;
        setSimDraft(SIMULATOR_PRESETS[0].build(nextPatch));
      }
    });
    const unsubSettings = api.onSettingsUpdated((nextSettings) => {
      setSettings(nextSettings);
      void api
        .detectClis()
        .then((st) => {
          if (!disposed) setCliStatus(st);
        })
        .catch(() => {
          // Non-fatal
        });
    });

    return () => {
      disposed = true;
      unsubDraft();
      unsubLcu();
      unsubLlm();
      unsubPatch();
      unsubSettings();
    };
  }, [resetOverrides]);

  // LLM Coach: phase state + TTS audio (main window only — the #/pill route never mounts App).
  useEffect(() => {
    const api = window.advisorApi;
    if (!api) return;
    let disposed = false;

    const applyCoachState = (st: CoachStatusState) => {
      const prevPhase = prevCoachPhaseRef.current;
      prevCoachPhaseRef.current = st.phase;
      setCoachState(st);
      // Dodge / reset / back to lobby: cut any line still playing.
      if (st.phase === 'standby' && prevPhase !== 'standby') stopTtsPlayback();
      // A real game moving into plan / live / debrief pulls the sidecar back to 实战 (like entering champ select).
      if (!st.simActive && st.phase !== prevPhase && isCoachViewPhase(st.phase)) setMode('live');
    };

    api
      .getCoachState()
      .then((st) => {
        if (!disposed) applyCoachState(st);
      })
      .catch(() => {
        // Coach backend unavailable: draft UI keeps working.
      });
    const unsubCoach = api.onCoachState(applyCoachState);
    const unsubTts = api.onCoachTtsAudio((payload) => playTtsPayload(payload));

    return () => {
      disposed = true;
      unsubCoach();
      unsubTts();
      stopTtsPlayback();
    };
  }, []);

  // Muting (or turning voice off in Settings) cuts the current utterance immediately.
  const coachMuted = coachState?.muted ?? false;
  const coachVoiceOff = !settings.coachVoiceEnabled;
  useEffect(() => {
    if (coachMuted || coachVoiceOff) stopTtsPlayback();
  }, [coachMuted, coachVoiceOff]);

  // Rebuild the default preset once patch data arrives if no champion IDs resolved yet
  useEffect(() => {
    if (!patch || simHydratedRef.current) return;
    const anyResolved =
      simDraft.myTeam.some((s) => s.effectiveChampionId > 0) || simDraft.theirTeam.some((s) => s.effectiveChampionId > 0);
    if (!anyResolved) {
      simHydratedRef.current = true;
      setSimDraft(SIMULATOR_PRESETS[0].build(patch));
    }
  }, [patch, simDraft]);

  const activeRawDraft = mode === 'simulator' ? simDraft : liveDraft?.inChampSelect ? liveDraft : null;
  const overrides = overridesByMode[mode];

  // Reset manual ban collapse override when phase or mode changes
  useEffect(() => {
    setBanExpandedManual(null);
  }, [activeRawDraft?.turnState, mode]);

  const activeDraft = useMemo(
    () => (activeRawDraft ? applySlotOverrides(activeRawDraft, overrides, patch) : null),
    [activeRawDraft, overrides, patch],
  );

  // Instant local quantitative analysis (mode-aware: SR draft / ARAM / Mayhem / Arena)
  const quant = useMemo(() => {
    if (!activeDraft || !patch) return null;
    return analyzeDraft(activeDraft, patch, {
      includeApc: settings.includeApc,
      excludedIds: settings.excludedChampIds,
      roleOverride: overrides.roleOverride,
    });
  }, [activeDraft, patch, settings.includeApc, settings.excludedChampIds, overrides.roleOverride]);

  const gameMode: GameModeKind = quant?.gameMode ?? draftModeOf(activeRawDraft);
  const isSrMode = gameMode === 'sr-draft';
  const isAram = isAramMode(gameMode);
  const swapVerdict = isAram ? quant?.swapVerdict : undefined;
  const swapTargetName =
    swapVerdict && patch ? patch.champions[swapVerdict.targetChampionId]?.zhName ?? '' : '';
  const liveManualBenchIds = useMemo(() => {
    if (mode !== 'live' || !overrides.benchAdded?.length) return undefined;
    const clientSet = new Set(liveDraft?.benchChampionIds ?? []);
    const onlyManual = overrides.benchAdded.filter((id) => !clientSet.has(id));
    return onlyManual.length > 0 ? onlyManual : undefined;
  }, [mode, overrides.benchAdded, liveDraft?.benchChampionIds]);

  const myRole: Role | null = quant?.myRole ?? null;

  const draftSignature = useMemo(
    () => computeCanonicalCacheKey(activeDraft, quant, settings),
    [activeDraft, quant, settings],
  );

  // Titlebar role chip: engine result first, then local resolution (e.g. while patch data loads).
  const chipResolved = useMemo(
    () => (activeRawDraft ? resolveMyRole(activeRawDraft, overrides.roleOverride) : null),
    [activeRawDraft, overrides.roleOverride],
  );
  const chipRole: Role | null = myRole ?? chipResolved?.role ?? overrides.roleOverride ?? null;
  const chipSource = quant?.myRoleSource ?? chipResolved?.source ?? (overrides.roleOverride ? 'manual' : null);
  const chipDisabled = mode === 'live' && !activeRawDraft;

  const activeLlmResult: LlmRerankResult | null = draftSignature ? llmResultsByKey[draftSignature] ?? null : null;

  const isLlmRunningForCurrent =
    llmEvent.state === 'running' && (!llmEvent.requestKey || llmEvent.requestKey === draftSignature);

  // Elapsed timer while LLM is running
  useEffect(() => {
    if (llmEvent.state !== 'running') {
      setLlmElapsedMs(0);
      return;
    }
    const start = llmEvent.startedAt ?? Date.now();
    setLlmElapsedMs(Math.max(0, Date.now() - start));
    const timer = window.setInterval(() => setLlmElapsedMs(Math.max(0, Date.now() - start)), 100);
    return () => window.clearInterval(timer);
  }, [llmEvent.state, llmEvent.startedAt]);

  const handleTriggerLlm = useCallback(() => {
    if (!window.advisorApi || !activeDraft || !quant || !draftSignature) return;
    cancelledKeysRef.current.delete(draftSignature);
    lastTriggeredKeyRef.current = draftSignature;
    inFlightMetaRef.current = { key: draftSignature, draft: activeDraft, quant };
    void window.advisorApi.triggerLlmRerank(activeDraft, quant, draftSignature, { manual: true });
  }, [activeDraft, quant, draftSignature]);

  const handleCancelLlm = useCallback(() => {
    if (draftSignature) cancelledKeysRef.current.add(draftSignature);
    inFlightMetaRef.current = null;
    void window.advisorApi?.cancelLlmRerank();
  }, [draftSignature]);

  // Smart debounced LLM auto-trigger keyed by canonical draft state
  useEffect(() => {
    if (autoDebounceRef.current) {
      window.clearTimeout(autoDebounceRef.current);
      autoDebounceRef.current = null;
    }
    if (!window.advisorApi || !settings.autoTriggerLlm || !activeDraft || !quant || !draftSignature) return;
    const hasRealAramPool =
      quant.candidates.length >= 2 &&
      quant.candidates.every((c) => c.poolSource === 'current' || c.poolSource === 'bench') &&
      (Boolean(quant.currentChampionId) || (activeDraft.benchChampionIds?.length ?? 0) >= 2);
    const isTriggerPhase = isAram
      ? hasRealAramPool &&
        (activeDraft.turnState === 'FINALIZATION' ||
          activeDraft.turnState === 'LOCKED' ||
          activeDraft.turnState === 'PLANNING' ||
          activeDraft.turnState === 'MY_PICK')
      : activeDraft.turnState === 'MY_PICK' || activeDraft.turnState === 'NEXT_IS_ME';
    if (!isTriggerPhase) return;
    if (llmResultsByKey[draftSignature]) return;
    if (lastTriggeredKeyRef.current === draftSignature) return;
    if (cancelledKeysRef.current.has(draftSignature)) return;
    if (llmEvent.state === 'running' && llmEvent.requestKey === draftSignature) return;
    if (
      llmEvent.state === 'running' &&
      inFlightMetaRef.current &&
      isAram &&
      !isSubstantiveAramChange(inFlightMetaRef.current, { draft: activeDraft, quant })
    ) {
      return;
    }

    const debounceMs = getAutoDebounceMs(activeDraft, isAram);
    autoDebounceRef.current = window.setTimeout(() => {
      lastTriggeredKeyRef.current = draftSignature;
      inFlightMetaRef.current = { key: draftSignature, draft: activeDraft, quant };
      void window.advisorApi?.triggerLlmRerank(activeDraft, quant, draftSignature, { manual: false });
    }, debounceMs);

    return () => {
      if (autoDebounceRef.current) {
        window.clearTimeout(autoDebounceRef.current);
        autoDebounceRef.current = null;
      }
    };
  }, [settings.autoTriggerLlm, activeDraft, quant, draftSignature, isAram, llmResultsByKey, llmEvent.state, llmEvent.requestKey]);

  // Ordered pick list: LLM order first when synced to this draft, else quant order
  const orderedPicks = useMemo(() => {
    if (!quant) return [];
    const byId = new Map(quant.candidates.map((c) => [c.championId, c]));
    if (!activeLlmResult || activeLlmResult.picks.length === 0) {
      return quant.candidates.map((cand) => ({ cand, advice: undefined }));
    }

    const used = new Set<number>();
    const list: Array<{ cand: (typeof quant.candidates)[number]; advice?: LlmRerankResult['picks'][number] }> = [];
    const sortedLlm = [...activeLlmResult.picks].sort((a, b) => a.rank - b.rank);
    for (const p of sortedLlm) {
      const cand = byId.get(p.championId);
      if (!cand || used.has(cand.championId)) continue;
      used.add(cand.championId);
      list.push({ cand, advice: p });
    }
    for (const cand of quant.candidates) {
      if (!used.has(cand.championId)) list.push({ cand, advice: undefined });
    }
    return list;
  }, [quant, activeLlmResult]);

  const visiblePicks = showAllPicks ? orderedPicks.slice(0, 8) : orderedPicks.slice(0, 4);

  const isBanPhase = activeDraft?.turnState === 'PLANNING' || activeDraft?.turnState === 'MY_BAN';
  const isBanStripOpen = banExpandedManual !== null ? banExpandedManual : isBanPhase;

  const handleSaveSettings = useCallback(async (partial: Partial<AppSettings>) => {
    setSettings((prev) => ({ ...prev, ...partial }));
    if (window.advisorApi) {
      const updated = await window.advisorApi.updateSettings(partial);
      setSettings(updated);
    }
  }, []);

  const handleTogglePin = async () => {
    if (window.advisorApi) {
      const res = await window.advisorApi.windowControl('toggle-pin');
      if (typeof res.alwaysOnTop === 'boolean') {
        const pinned = res.alwaysOnTop;
        setSettings((prev) => ({ ...prev, alwaysOnTop: pinned }));
        return;
      }
    }
    setSettings((prev) => ({ ...prev, alwaysOnTop: !prev.alwaysOnTop }));
  };

  const handleCycleEnemyRole = useCallback(
    (cellId: number) => {
      if (!activeRawDraft) return;
      const slot = activeRawDraft.theirTeam.find((s) => s.cellId === cellId);
      setOverridesByMode((prev) => {
        const cur = prev[mode];
        const current = Object.prototype.hasOwnProperty.call(cur.enemyRoles, cellId)
          ? cur.enemyRoles[cellId]
          : slot?.manualRoleOverride;
        return {
          ...prev,
          [mode]: { ...cur, enemyRoles: { ...cur.enemyRoles, [cellId]: nextRoleOverride(current) } },
        };
      });
    },
    [activeRawDraft, mode],
  );

  const handleOverridePartner = useCallback(
    (champId: number | undefined) => {
      const role: Role = quant?.primaryPartnerRole ?? DEFAULT_PARTNER_ROLE[quant?.myRole ?? 'BOTTOM'];
      const arena = draftModeOf(activeRawDraft) === 'arena';
      if (mode === 'simulator') {
        setSimDraft((prev) => {
          const allies = prev.myTeam.filter((s) => s.cellId !== prev.localPlayerCellId);
          if (arena) {
            // Arena: the single non-local seat is the duo partner.
            const duo = allies[0];
            if (!duo) return prev;
            return {
              ...prev,
              myTeam: prev.myTeam.map((s) =>
                s.cellId !== duo.cellId
                  ? s
                  : champId
                    ? applySlotChampion(s, champId, s.status === 'locked' ? 'locked' : 'intent')
                    : applySlotChampion(s, 0, 'empty'),
              ),
              updatedAt: Date.now(),
            };
          }
          const enginePick = quant?.primaryPartnerSlot
            ? allies.find((s) => s.cellId === quant.primaryPartnerSlot?.cellId)
            : undefined;
          const target =
            enginePick ??
            allies.find((s) => s.assignedPosition === role) ??
            allies.find((s) => s.manualRoleOverride === role) ??
            allies.find((s) => s.effectiveChampionId <= 0) ??
            allies[0];
          if (!target) return prev;
          return {
            ...prev,
            myTeam: prev.myTeam.map((s) => {
              if (s.cellId !== target.cellId) return s;
              const next = champId
                ? applySlotChampion(s, champId, s.status === 'locked' ? 'locked' : 'intent')
                : applySlotChampion(s, 0, 'empty');
              // Pin the partner role when the seat's own position differs (e.g. under a manual role override).
              return champId && s.assignedPosition !== role ? { ...next, manualRoleOverride: role } : next;
            }),
            updatedAt: Date.now(),
          };
        });
      } else {
        setOverridesByMode((prev) => ({
          ...prev,
          live: { ...prev.live, partner: champId ? { champId, role } : undefined },
        }));
      }
    },
    [mode, quant, activeRawDraft],
  );

  // ARAM / Mayhem bench editing: simulator edits the draft; live keeps manual adds/hides as overrides.
  const handleAddBench = useCallback(
    (champId: number) => {
      if (champId <= 0) return;
      if (mode === 'simulator') {
        setSimDraft((prev) => {
          const bench = prev.benchChampionIds ?? [];
          if (bench.includes(champId) || bench.length >= 10) return prev;
          return { ...prev, benchChampionIds: [...bench, champId], updatedAt: Date.now() };
        });
        return;
      }
      setOverridesByMode((prev) => {
        const cur = prev.live;
        const added = cur.benchAdded ?? [];
        const hidden = (cur.benchHidden ?? []).filter((id) => id !== champId);
        const inClient = liveDraft?.benchChampionIds?.includes(champId) ?? false;
        return {
          ...prev,
          live: {
            ...cur,
            benchHidden: hidden,
            benchAdded: inClient || added.includes(champId) ? added : [...added, champId],
          },
        };
      });
    },
    [mode, liveDraft?.benchChampionIds],
  );

  const handleRemoveBench = useCallback(
    (champId: number) => {
      if (mode === 'simulator') {
        setSimDraft((prev) => ({
          ...prev,
          benchChampionIds: (prev.benchChampionIds ?? []).filter((id) => id !== champId),
          updatedAt: Date.now(),
        }));
        return;
      }
      setOverridesByMode((prev) => {
        const cur = prev.live;
        const added = cur.benchAdded ?? [];
        if (added.includes(champId)) {
          return { ...prev, live: { ...cur, benchAdded: added.filter((id) => id !== champId) } };
        }
        const hidden = cur.benchHidden ?? [];
        return hidden.includes(champId) ? prev : { ...prev, live: { ...cur, benchHidden: [...hidden, champId] } };
      });
    },
    [mode],
  );

  const handleSelectRole = useCallback(
    (role: Role | undefined) => {
      setOverridesByMode((prev) => {
        const cur = prev[mode];
        if (cur.roleOverride === role) return prev;
        // A partner pinned for the previous role no longer applies.
        return { ...prev, [mode]: { ...cur, roleOverride: role, partner: undefined } };
      });
    },
    [mode],
  );

  const handleSimSetMyRole = useCallback((role: Role) => {
    setSimDraft((prev) => withLocalRole(prev, role));
    // Seat now defines the role: drop any manual chip override so the chip follows the seat.
    setOverridesByMode((prev) =>
      prev.simulator.roleOverride === undefined && !prev.simulator.partner
        ? prev
        : { ...prev, simulator: { ...prev.simulator, roleOverride: undefined, partner: undefined } },
    );
  }, []);

  const handleSimChangeDraft = useCallback(
    (next: DraftState) => {
      resetOverrides('simulator');
      setSimDraft(next);
    },
    [resetOverrides],
  );

  const handleSimSetSlot = useCallback(
    (team: 'ally' | 'enemy', cellId: number, champId: number, status: 'intent' | 'locked' = 'locked') => {
      setSimDraft((prev) => {
        const listKey = team === 'ally' ? 'myTeam' : 'theirTeam';
        return {
          ...prev,
          [listKey]: prev[listKey].map((s) =>
            s.cellId === cellId ? applySlotChampion(s, champId, champId > 0 ? status : 'empty') : s,
          ),
          updatedAt: Date.now(),
        };
      });
      if (team === 'enemy') {
        setOverridesByMode((prev) => {
          if (!Object.prototype.hasOwnProperty.call(prev.simulator.enemyRoles, cellId)) return prev;
          const enemyRoles = { ...prev.simulator.enemyRoles };
          delete enemyRoles[cellId];
          return { ...prev, simulator: { ...prev.simulator, enemyRoles } };
        });
      }
    },
    [],
  );

  const handleSimToggleStatus = useCallback((team: 'ally' | 'enemy', cellId: number) => {
    setSimDraft((prev) => {
      const listKey = team === 'ally' ? 'myTeam' : 'theirTeam';
      return {
        ...prev,
        [listKey]: prev[listKey].map((s) => {
          if (s.cellId !== cellId || s.effectiveChampionId <= 0) return s;
          const nextStatus = s.status === 'locked' ? 'intent' : 'locked';
          return applySlotChampion(s, s.effectiveChampionId, nextStatus);
        }),
        updatedAt: Date.now(),
      };
    });
  }, []);

  const handleSimAddBan = useCallback((champId: number) => {
    setSimDraft((prev) => (prev.bans.includes(champId) ? prev : { ...prev, bans: [...prev.bans, champId], updatedAt: Date.now() }));
  }, []);

  const handleSimRemoveBan = useCallback((champId: number) => {
    setSimDraft((prev) => ({ ...prev, bans: prev.bans.filter((id) => id !== champId), updatedAt: Date.now() }));
  }, []);

  const handleExcludeChampion = useCallback(
    (champId: number) => {
      if (settings.excludedChampIds.includes(champId)) return;
      void handleSaveSettings({ excludedChampIds: [...settings.excludedChampIds, champId] });
    },
    [settings.excludedChampIds, handleSaveSettings],
  );

  const patchLabel = patch?.shortPatch ? `v${patch.shortPatch}` : '';
  const isPatchStale = useMemo(() => {
    if (!patch?.generatedAt) return false;
    const ts = Date.parse(patch.generatedAt);
    if (!Number.isFinite(ts)) return false;
    return Date.now() - ts > PATCH_STALE_MS;
  }, [patch?.generatedAt]);

  const showBans = Boolean(quant && quant.banSuggestions.length > 0);
  const llmErrorForCurrent = llmEvent.state === 'error' && llmEvent.requestKey === draftSignature;
  const shortLlmErr = llmErrorForCurrent
    ? (llmEvent.error ?? '').replace(/\s+/g, ' ').trim().slice(0, 36)
    : '';
  const activeCliProvider: SubscriptionCliProvider | null =
    settings.provider === 'agy-cli' ||
    settings.provider === 'codex-cli' ||
    settings.provider === 'claude-cli'
      ? settings.provider
      : null;
  const isAuthErrorForCurrent =
    llmErrorForCurrent &&
    activeCliProvider !== null &&
    /登录|auth|login|401|unauthenticated|unauthorized/i.test(llmEvent.error ?? '');

  const standbyAi = useMemo(() => getStandbyAiSummary(settings, cliStatus), [settings, cliStatus]);

  const lcuTitle = `${lcuStatus.connected ? '美服客户端已连接' : '未连接客户端'} · ${lcuStatus.message}${patchLabel ? `\n数据 ${patchLabel}` : ''}`;

  // Phase-morphing sidecar: real games drive 实战, the coach simulator drives 模拟.
  const coachPhase = coachState?.phase;
  const coachView: CoachViewPhase | null =
    coachState && isCoachViewPhase(coachPhase) && (mode === 'simulator') === coachState.simActive ? coachPhase : null;
  const showDraftBody = !coachView || coachView === 'plan';
  const hasDraftView = Boolean(activeDraft && patch && quant);
  const standbyHabit = coachState?.lastHabit?.habit?.trim() ?? '';

  const anyCliInstalled =
    cliStatus.agyInstalled || cliStatus.codexInstalled || cliStatus.claudeInstalled;
  const needsAutoOnboarding =
    hasApi &&
    initLoaded &&
    !settings.onboardingCompleted &&
    !anyCliInstalled &&
    !settings.httpApiKey.trim() &&
    mode === 'live' &&
    !activeDraft &&
    !coachView;
  const showOnboarding = onboardingManualOpen || needsAutoOnboarding;

  const openSettings = useCallback((initialProvider?: LlmProviderType) => {
    setSettingsInitialProvider(initialProvider);
    setSettingsOpen(true);
  }, []);

  const handleRefreshCliStatus = useCallback(async (): Promise<CliStatus | null> => {
    if (!window.advisorApi) return null;
    const st = await window.advisorApi.detectClis();
    setCliStatus(st);
    return st;
  }, []);

  // P0-4: Auto-recheck CLI install / browser-login state when user Alt-Tabs back to the app.
  const shouldAutoRecheckCliOnFocus =
    hasApi &&
    (showOnboarding ||
      settingsOpen ||
      (mode === 'live' && !activeDraft && !coachView && standbyAi.needsConfig));

  useEffect(() => {
    if (!shouldAutoRecheckCliOnFocus) return;
    const onFocus = () => {
      const now = Date.now();
      if (now - lastFocusRecheckRef.current < 2500) return;
      lastFocusRecheckRef.current = now;
      void handleRefreshCliStatus();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [shouldAutoRecheckCliOnFocus, handleRefreshCliStatus]);

  const handleCompleteOnboarding = useCallback(
    async (provider: SubscriptionCliProvider) => {
      await handleSaveSettings({ provider, onboardingCompleted: true });
      setOnboardingManualOpen(false);
      await handleRefreshCliStatus();
    },
    [handleSaveSettings, handleRefreshCliStatus],
  );

  const handleOnboardingUseApiKey = useCallback(async () => {
    await handleSaveSettings({ provider: 'http-api', onboardingCompleted: true });
    setOnboardingManualOpen(false);
    openSettings('http-api');
  }, [handleSaveSettings, openSettings]);

  const handleOnboardingSkipToSimulator = useCallback(async () => {
    await handleSaveSettings({ onboardingCompleted: true });
    setOnboardingManualOpen(false);
    setMode('simulator');
  }, [handleSaveSettings]);

  const handleCoachSpeak = useCallback((text: string) => {
    if (text.trim()) void window.advisorApi?.coachSpeakText(text);
  }, []);
  const handleCoachAskNow = useCallback(() => {
    void window.advisorApi?.coachAskNow();
  }, []);
  const handleCoachScanAugments = useCallback(() => {
    void window.advisorApi?.coachScanAugments();
  }, []);
  const handleCoachToggleMute = useCallback(async () => {
    const api = window.advisorApi;
    if (!api) return;
    try {
      const res = await api.coachToggleMute();
      setCoachState((prev) => (prev ? { ...prev, muted: res.muted } : prev));
    } catch {
      // State broadcast will reconcile.
    }
  }, []);

  const handleCoachSimAction = useCallback((action: LiveSimAction) => {
    if (action.type === 'reset') stopTtsPlayback();
    void window.advisorApi?.coachSimAction(action);
  }, []);

  const handleCoachAskDebrief = useCallback(async (question: string) => {
    const q = question.trim();
    if (!q) return;
    await window.advisorApi?.coachAskDebrief(q);
  }, []);

  const handleCoachDismissHabit = useCallback(async (matchId?: string) => {
    await window.advisorApi?.coachDismissHabit(matchId);
  }, []);

  const activeHkSet = getHotkeyPresetConfig(coachState?.hotkeyPreset ?? settings.coachHotkeyPreset);
  const coachPhaseTitle =
    coachView === 'live'
      ? `教练 · 对局中（${activeHkSet.shortLabels.askNow} 问教练 · ${activeHkSet.shortLabels.augmentScan} 识强化 · ${activeHkSet.shortLabels.muteToggle} 静音）`
      : coachView
        ? COACH_PHASE_TITLE[coachView]
        : '';
  const showRoleChip = !showOnboarding && (mode === 'simulator' || Boolean(activeRawDraft));

  const gamePlanView = coachState ? (
    <GamePlanView
      plan={coachState.gamePlan}
      status={coachState.gamePlanStatus}
      lastHabit={coachState.lastHabit}
      error={coachState.error}
      gameMode={coachState.gameMode}
      onSpeak={handleCoachSpeak}
    />
  ) : null;

  return (
    <div className="app-shell">
      {/* ---------- Titlebar ---------- */}
      <header className="titlebar">
        <div className="tb-left">
          <span
            className={`tb-lcu ${lcuStatus.connected ? 'is-on' : ''} ${lcuStatus.inChampSelect ? 'is-live' : ''}`}
            title={lcuTitle}
            aria-label={lcuTitle}
          />
          <div className="seg" role="tablist" aria-label="模式">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'live'}
              className={`seg-btn ${mode === 'live' ? 'is-active' : ''}`}
              onClick={() => {
                setOnboardingManualOpen(false);
                setMode('live');
              }}
            >
              实战
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'simulator'}
              className={`seg-btn ${mode === 'simulator' ? 'is-active' : ''}`}
              onClick={() => {
                setOnboardingManualOpen(false);
                setMode('simulator');
              }}
            >
              模拟
            </button>
          </div>
          {coachView ? (
            <span
              className={`mchip mchip--coach mchip--coach-${coachView} ${coachMuted ? 'is-muted' : ''}`}
              title={`${coachPhaseTitle}${coachMuted ? '\n教练已静音' : ''}`}
              aria-label={`${COACH_PHASE_LABEL[coachView]}${coachMuted ? ' · 已静音' : ''}`}
            >
              {COACH_PHASE_LABEL[coachView]}
              {coachMuted && <VolumeX size={10} aria-hidden style={{ marginLeft: 4, color: 'var(--tx-4)' }} />}
            </span>
          ) : isSrMode ? (
            showRoleChip ? (
              <RoleChip
                role={chipRole}
                source={chipSource}
                overridden={Boolean(overrides.roleOverride)}
                disabled={chipDisabled}
                onSelect={handleSelectRole}
              />
            ) : null
          ) : (
            <span
              className={`mchip mchip--${gameMode}`}
              title={MODE_CHIP_TITLE[gameMode]}
              aria-label={MODE_FULL_LABEL[gameMode]}
            >
              {MODE_LABEL[gameMode]}
            </span>
          )}
        </div>

        <div className="tb-right">
          <button
            type="button"
            className={`tb-btn ${settings.alwaysOnTop ? 'is-on' : ''}`}
            onClick={handleTogglePin}
            title={settings.alwaysOnTop ? '取消置顶' : '窗口置顶'}
          >
            {settings.alwaysOnTop ? <Pin size={13} /> : <PinOff size={13} />}
          </button>
          <button type="button" className="tb-btn" onClick={() => openSettings()} title="设置">
            <Settings size={13} />
          </button>
          <button
            type="button"
            className="tb-btn"
            onClick={() => window.advisorApi?.windowControl('minimize')}
            title="最小化"
          >
            <Minus size={13} />
          </button>
          <button
            type="button"
            className="tb-btn tb-btn--close"
            onClick={() => window.advisorApi?.windowControl('close')}
            title={settings.autoHideToTray ? '隐藏到托盘（右键托盘退出）' : '关闭'}
          >
            <X size={14} />
          </button>
        </div>
      </header>

      {/* ---------- Body ---------- */}
      <main className="app-body">
        {showOnboarding ? (
          <OnboardingView
            settings={settings}
            cliStatus={cliStatus}
            isManual={onboardingManualOpen}
            onSaveSettings={handleSaveSettings}
            onRefreshCliStatus={handleRefreshCliStatus}
            onComplete={handleCompleteOnboarding}
            onUseApiKey={handleOnboardingUseApiKey}
            onSkipToSimulator={handleOnboardingSkipToSimulator}
            onDismissManual={() => setOnboardingManualOpen(false)}
          />
        ) : (
          <>
            {mode === 'simulator' && showDraftBody && (
              <SimulatorDrawer
                draft={simDraft}
                patch={patch}
                isOpen={simDrawerOpen}
                onToggle={() => setSimDrawerOpen((v) => !v)}
                onChangeDraft={handleSimChangeDraft}
                onSetSlotChampion={handleSimSetSlot}
                onToggleSlotStatus={handleSimToggleStatus}
                onAddBan={handleSimAddBan}
                onRemoveBan={handleSimRemoveBan}
                onSetMyRole={handleSimSetMyRole}
                onAddBench={handleAddBench}
                onRemoveBench={handleRemoveBench}
              />
            )}

            {mode === 'simulator' && coachState && (
              <LiveSimControls coachState={coachState} onAction={handleCoachSimAction} />
            )}

            {coachView === 'live' && coachState && (
              <div key="phase-live" className="co-phase">
                <LiveCoachView
                  state={coachState}
                  onAskNow={handleCoachAskNow}
                  onScanAugments={handleCoachScanAugments}
                  onToggleMute={() => void handleCoachToggleMute()}
                  onSpeak={handleCoachSpeak}
                />
              </div>
            )}

            {coachView === 'debrief' && coachState && (
              <div key="phase-debrief" className="co-phase">
                <DebriefView
                  debrief={coachState.debrief}
                  status={coachState.debriefStatus}
                  elapsedMs={coachState.debriefElapsedMs}
                  startedAt={coachState.debriefStartedAt}
                  deathTimesSec={coachState.debriefDeathTimesSec}
                  durationSec={coachState.debriefDurationSec}
                  win={coachState.debriefWin}
                  myChampionId={coachState.debriefMyChampionId}
                  myChampionZh={coachState.debriefMyChampionZh}
                  skippedReason={coachState.debriefSkippedReason}
                  patch={patch}
                  error={coachState.error}
                  onSpeak={handleCoachSpeak}
                  qaTurns={coachState.debriefQa}
                  qaBusy={coachState.debriefQaBusy}
                  qaError={coachState.debriefQaError}
                  onAskFollowUp={handleCoachAskDebrief}
                />
              </div>
            )}

            {coachView === 'plan' && !hasDraftView && (
              <div key="phase-plan" className="co-phase">
                {gamePlanView}
              </div>
            )}

            {mode === 'live' && !activeDraft && !coachView && (
              <div key="phase-standby" className="standby co-phase">
                <span className={`standby-orb ${lcuStatus.connected ? 'is-on' : ''}`} aria-hidden />
                <div className="standby-title">{lcuStatus.connected ? '等待进入选人' : '等待客户端'}</div>
                <div className="standby-sub" title={lcuStatus.message}>
                  {lcuStatus.message}
                </div>
                <div className={`standby-ai is-${standbyAi.tone}`} title={`${standbyAi.label} · ${standbyAi.detail}`}>
                  <span className="standby-ai-dot" aria-hidden />
                  <span>{standbyAi.label}</span>
                  {standbyAi.needsConfig && (
                    <>
                      <span className="standby-ai-sep" aria-hidden />
                      <button
                        type="button"
                        className="link link--brass standby-ai-link"
                        onClick={() => {
                          if (settings.provider === 'http-api') {
                            openSettings('http-api');
                          } else {
                            setOnboardingManualOpen(true);
                          }
                        }}
                      >
                        去配置
                      </button>
                    </>
                  )}
                </div>
                {standbyHabit && (
                  <div
                    className="standby-habit-card"
                    title={`上局教练习惯${coachState?.lastHabit?.championZh ? ` · ${coachState.lastHabit.championZh}` : ''}\n${standbyHabit}`}
                  >
                    <span className="standby-habit-text">
                      <span className="standby-habit-k">上局</span>
                      {standbyHabit}
                    </span>
                    {hasApi && (
                      <button
                        type="button"
                        className="standby-habit-x"
                        onClick={() => void handleCoachDismissHabit(coachState?.lastHabit?.matchId)}
                        title="不再提醒这条习惯"
                        aria-label="不再提醒这条习惯"
                      >
                        <X size={10} />
                      </button>
                    )}
                  </div>
                )}
                <div className="standby-actions">
                  <button type="button" className="link link--brass" onClick={() => setMode('simulator')}>
                    模拟演练
                  </button>
                  <span className="standby-sep" />
                  <button type="button" className="link" onClick={() => setOnboardingManualOpen(true)}>
                    配置向导
                  </button>
                  <span className="standby-sep" />
                  <button type="button" className="link" onClick={() => openSettings()}>
                    设置
                  </button>
                </div>
                {(patchLabel || appUpdate?.hasUpdate) && (
                  <div className="standby-patch num">
                    {patchLabel && <span>{patchLabel}</span>}
                    {patchLabel && isPatchStale && (
                      <>
                        <span className="standby-patch-dot" aria-hidden>
                          ·
                        </span>
                        <button
                          type="button"
                          className="link link--brass standby-patch-update"
                          onClick={() => openSettings()}
                          title="当前版本数据超过 14 天未更新，点击前往设置同步"
                        >
                          数据可更新
                        </button>
                      </>
                    )}
                    {appUpdate?.hasUpdate && (
                      <>
                        {patchLabel && (
                          <span className="standby-patch-dot" aria-hidden>
                            ·
                          </span>
                        )}
                        <button
                          type="button"
                          className="link link--brass standby-patch-update"
                          onClick={() => void window.advisorApi?.openExternalUrl(appUpdate.releaseUrl)}
                          title={`发现新版本 v${appUpdate.latestVersion}，点击打开 GitHub Releases 下载`}
                        >
                          新版本 v{appUpdate.latestVersion}
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}

            {activeDraft && !patch && showDraftBody && (
              <div className="empty">
                <span>未加载版本数据</span>
                <button type="button" className="link link--brass" onClick={() => openSettings()}>
                  同步数据
                </button>
              </div>
            )}

            {activeDraft && patch && quant && showDraftBody && (
              <div key={coachView === 'plan' ? 'phase-plan-draft' : 'phase-draft'} className="co-phase co-phase-stack">
                <DraftBanner
                  draft={activeDraft}
                  patch={patch}
                  quant={quant}
                  extraWarnings={activeLlmResult?.warnings}
                  onCycleEnemyRole={handleCycleEnemyRole}
                  onOverridePartner={handleOverridePartner}
                  onAddBench={isAram ? handleAddBench : undefined}
                  onRemoveBench={isAram ? handleRemoveBench : undefined}
                  benchEditable={mode === 'simulator'}
                  manualBenchIds={liveManualBenchIds}
                />

                {coachView === 'plan' ? (
                  gamePlanView
                ) : (
                  <>
                    {showBans && isBanPhase && <BanStrip bans={quant.banSuggestions} focus />}

                    {/* Queue head: one-line AI takeaway + quiet rerank control */}
                    <div className="qhead">
                      <div className="qhead-left">
                        {swapVerdict && swapTargetName && (
                          <span
                            className={`qverdict is-${swapVerdict.action}`}
                            title={`${swapVerdict.summary}${swapVerdict.scoreDiff ? `\n分差 ${swapVerdict.scoreDiff.toFixed(1)}` : ''}`}
                          >
                            {swapVerdict.action === 'keep'
                              ? '保留当前'
                              : swapVerdict.action === 'swap'
                                ? `建议换 → ${swapTargetName}`
                                : `建议选 → ${swapTargetName}`}
                          </span>
                        )}
                        {isLlmRunningForCurrent ? (
                          <span className="qhead-run">
                            <Loader2 size={11} className="spin" />
                            AI 精排
                            {llmEvent.tierLabel ? <span className="qhead-tag">{llmEvent.tierLabel}</span> : null}
                            <span className="num">{(llmElapsedMs / 1000).toFixed(1)}s</span>
                          </span>
                        ) : llmErrorForCurrent ? (
                          <span className="qhead-err" title={llmEvent.error}>
                            AI 精排失败{shortLlmErr ? ` · ${shortLlmErr}` : ''}
                          </span>
                        ) : activeLlmResult ? (
                          <span className="qhead-headline" title={formatLlmTooltip(activeLlmResult)}>
                            <Sparkles size={10} />
                            {activeLlmResult.headline}
                          </span>
                        ) : llmEvent.state === 'skipped' && llmEvent.requestKey === draftSignature ? (
                          <span className="qhead-label" title={llmEvent.skippedReason}>
                            本地即时
                          </span>
                        ) : swapVerdict && swapTargetName ? null : (
                          <span className="qhead-label" title={`本地量化 ${quant.elapsedMs.toFixed(1)}ms`}>
                            推荐{quant.isBlindPick && isSrMode ? <span className="qhead-tag">盲选</span> : null}
                          </span>
                        )}
                      </div>
                      <div className="qhead-right">
                        {isLlmRunningForCurrent ? (
                          <button type="button" className="link link--danger" onClick={handleCancelLlm}>
                            取消
                          </button>
                        ) : (
                          <>
                            {isAuthErrorForCurrent && activeCliProvider && (
                              <button
                                type="button"
                                className="link link--brass"
                                onClick={() => void window.advisorApi?.launchCliSetup(activeCliProvider, 'login')}
                                title="打开终端完成订阅 CLI 浏览器登录"
                              >
                                去登录
                              </button>
                            )}
                            <button
                              type="button"
                              className="link link--brass"
                              onClick={handleTriggerLlm}
                              disabled={!hasApi}
                              title={hasApi ? '调用已配置的 AI 引擎进行精排' : '浏览器预览模式下不可调用本地 AI'}
                            >
                              {llmErrorForCurrent ? '重试' : activeLlmResult ? '重排' : 'AI 精排'}
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    <section className="picks">
                      {visiblePicks.map(({ cand, advice }, idx) => (
                        <PickCard
                          key={cand.championId}
                          rank={idx + 1}
                          candidate={cand}
                          llmAdvice={advice}
                          expanded={expandedPickId === cand.championId}
                          onToggle={() => setExpandedPickId((cur) => (cur === cand.championId ? null : cand.championId))}
                          onExclude={handleExcludeChampion}
                          gameMode={gameMode}
                        />
                      ))}
                      {orderedPicks.length === 0 && (
                        <div className="empty">
                          {isSrMode ? (
                            <>
                              无可选{ROLE_LABELS_ZH[quant.myRole ?? 'BOTTOM']} · 检查排除列表
                              {(quant.myRole ?? 'BOTTOM') === 'BOTTOM' ? '或开启 APC' : ''}
                            </>
                          ) : isAram ? (
                            '等待选定初始英雄或备选池出现…（也可点击上方 + 手动添加）'
                          ) : (
                            '暂无可选英雄 · 检查排除列表'
                          )}
                        </div>
                      )}
                    </section>

                    {(orderedPicks.length > 4 || (showBans && !isBanPhase)) && (
                      <div className="tail-links">
                        {orderedPicks.length > 4 && (
                          <button type="button" className="link" onClick={() => setShowAllPicks((v) => !v)}>
                            {showAllPicks ? '收起' : `更多 ${Math.min(8, orderedPicks.length) - 4}`}
                          </button>
                        )}
                        {showBans && !isBanPhase && (
                          <button
                            type="button"
                            className={`link ${isBanStripOpen ? 'is-on' : ''}`}
                            onClick={() => setBanExpandedManual(!isBanStripOpen)}
                          >
                            Ban 参考
                          </button>
                        )}
                      </div>
                    )}

                    {showBans && !isBanPhase && isBanStripOpen && <BanStrip bans={quant.banSuggestions} focus={false} />}
                  </>
                )}
              </div>
            )}
          </>
        )}
      </main>

      <SettingsModal
        isOpen={settingsOpen}
        settings={settings}
        cliStatus={cliStatus}
        patch={patch}
        initialProvider={settingsInitialProvider}
        coachState={coachState}
        onClose={() => {
          setSettingsOpen(false);
          setSettingsInitialProvider(undefined);
        }}
        onSaveSettings={handleSaveSettings}
        onRefreshCliStatus={async () => {
          await handleRefreshCliStatus();
        }}
        onPatchSynced={(nextPatch) => setPatch(nextPatch)}
        onOpenOnboarding={() => setOnboardingManualOpen(true)}
        onDismissHabit={handleCoachDismissHabit}
        appUpdate={appUpdate}
        onAppUpdateChecked={setAppUpdate}
      />
    </div>
  );
}
