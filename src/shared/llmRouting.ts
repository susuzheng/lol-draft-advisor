import {
  AppSettings,
  DraftState,
  EffortLevel,
  LlmProviderType,
  QuantAnalysisResult,
} from './types';

export interface AgyRouteDecision {
  skip: boolean;
  skipReason?: string;
  model: string;
  effort?: EffortLevel;
  tierLabel: string;
  tierRank: number;
  timeoutSec: number;
  compact: boolean;
}

export type ProviderRouteDecision = AgyRouteDecision & {
  provider: LlmProviderType;
  fallbackModel?: string;
};

export type CoachLaneKind = 'gameplan' | 'match-coach' | 'postgame' | 'debrief-qa';

export interface CoachLaneRouteDecision {
  provider: LlmProviderType;
  model: string;
  effort?: EffortLevel;
  fallbackModel?: string;
  timeoutMs: number;
}

export const ADAPTIVE_MODELS = {
  king: 'gemini-4-neon-medium',
  fast: 'gemini-helium-medium',
  flash: 'gemini-helium-low',
} as const;

export const CLAUDE_ADAPTIVE_MODELS = {
  king: 'sonnet',
  fast: 'sonnet',
  flash: 'haiku',
  debrief: 'opus',
} as const;

const AGY_POSTGAME_MODEL = 'gemini-4-neon-high';

export function getEffectiveRemainingMs(draft: DraftState, now = Date.now()): number {
  if (draft.source === 'simulator') {
    return Math.max(0, draft.timeLeftMs);
  }
  if (draft.timeLeftMs <= 0) {
    return 0;
  }
  return Math.max(0, draft.timeLeftMs - Math.max(0, now - draft.updatedAt));
}

export function selectAdaptiveAgyRoute(
  draft: DraftState,
  settings: AppSettings,
  options?: { manual?: boolean; now?: number },
): AgyRouteDecision {
  if (settings.provider !== 'agy-cli' || settings.agyRoutingMode === 'fixed') {
    return {
      skip: false,
      model: settings.agyModel.trim(),
      effort: settings.agyEffort,
      tierLabel: '固定',
      tierRank: 2,
      timeoutSec: Math.max(10, Math.min(120, settings.llmTimeoutSec || 30)),
      compact: true,
    };
  }

  const baseTimeout = settings.llmTimeoutSec || 30;
  const remSec = getEffectiveRemainingMs(draft, options?.now) / 1000;
  const mode = draft.gameMode ?? 'sr-draft';

  if (mode === 'sr-draft' && draft.turnState === 'NEXT_IS_ME') {
    return {
      skip: false,
      model: ADAPTIVE_MODELS.king,
      tierLabel: '王者档',
      tierRank: 3,
      timeoutSec: Math.max(baseTimeout, 32),
      compact: true,
    };
  }

  if (remSec <= 0 || remSec >= 25) {
    return {
      skip: false,
      model: ADAPTIVE_MODELS.king,
      tierLabel: '王者档',
      tierRank: 3,
      timeoutSec: Math.max(baseTimeout, 32),
      compact: true,
    };
  }

  if (remSec >= 15) {
    return {
      skip: false,
      model: ADAPTIVE_MODELS.fast,
      tierLabel: '极速档',
      tierRank: 2,
      timeoutSec: Math.max(18, Math.min(baseTimeout, 24)),
      compact: true,
    };
  }

  if (remSec >= 9 || options?.manual === true) {
    return {
      skip: false,
      model: ADAPTIVE_MODELS.flash,
      tierLabel: '闪电档',
      tierRank: 1,
      timeoutSec: 13,
      compact: true,
    };
  }

  return {
    skip: true,
    skipReason: '倒计时不足 9s，已切 0ms 本地即时推荐',
    model: '',
    tierLabel: '本地',
    tierRank: 0,
    timeoutSec: 0,
    compact: true,
  };
}

export function selectAdaptiveRoute(
  draft: DraftState,
  settings: AppSettings,
  options?: { manual?: boolean; now?: number },
): ProviderRouteDecision {
  if (settings.provider === 'agy-cli') {
    return {
      ...selectAdaptiveAgyRoute(draft, settings, options),
      provider: 'agy-cli',
    };
  }

  const baseTimeout = settings.llmTimeoutSec || 30;
  const clampedFixedTimeout = Math.max(10, Math.min(120, baseTimeout));

  if (settings.provider === 'http-api') {
    return {
      provider: 'http-api',
      skip: false,
      model: settings.httpModel.trim(),
      tierLabel: '固定',
      tierRank: 2,
      timeoutSec: clampedFixedTimeout,
      compact: true,
    };
  }

  const remSec = getEffectiveRemainingMs(draft, options?.now) / 1000;
  const mode = draft.gameMode ?? 'sr-draft';
  const isKingWindow =
    (mode === 'sr-draft' && draft.turnState === 'NEXT_IS_ME') || remSec <= 0 || remSec >= 25;

  if (settings.provider === 'claude-cli') {
    if (settings.claudeRoutingMode === 'fixed') {
      return {
        provider: 'claude-cli',
        skip: false,
        model: settings.claudeModel.trim() || CLAUDE_ADAPTIVE_MODELS.king,
        effort: settings.claudeEffort,
        tierLabel: '固定',
        tierRank: 2,
        timeoutSec: clampedFixedTimeout,
        compact: true,
      };
    }

    if (isKingWindow) {
      return {
        provider: 'claude-cli',
        skip: false,
        model: CLAUDE_ADAPTIVE_MODELS.king,
        fallbackModel: CLAUDE_ADAPTIVE_MODELS.flash,
        effort: 'medium',
        tierLabel: '王者档',
        tierRank: 3,
        timeoutSec: Math.max(baseTimeout, 32),
        compact: true,
      };
    }

    if (remSec >= 15) {
      return {
        provider: 'claude-cli',
        skip: false,
        model: CLAUDE_ADAPTIVE_MODELS.fast,
        fallbackModel: CLAUDE_ADAPTIVE_MODELS.flash,
        effort: 'low',
        tierLabel: '极速档',
        tierRank: 2,
        timeoutSec: 22,
        compact: true,
      };
    }

    if (remSec >= 9 || options?.manual === true) {
      return {
        provider: 'claude-cli',
        skip: false,
        model: CLAUDE_ADAPTIVE_MODELS.flash,
        effort: 'low',
        tierLabel: '闪电档',
        tierRank: 1,
        timeoutSec: 15,
        compact: true,
      };
    }

    return {
      provider: 'claude-cli',
      skip: true,
      skipReason: '倒计时不足 9s，已切 0ms 本地即时推荐',
      model: '',
      tierLabel: '本地',
      tierRank: 0,
      timeoutSec: 0,
      compact: true,
    };
  }

  // codex-cli
  const codexModel = settings.codexModel.trim();
  if (settings.codexRoutingMode === 'fixed') {
    return {
      provider: 'codex-cli',
      skip: false,
      model: codexModel,
      effort: settings.codexEffort,
      tierLabel: '固定',
      tierRank: 2,
      timeoutSec: clampedFixedTimeout,
      compact: true,
    };
  }

  if (isKingWindow) {
    return {
      provider: 'codex-cli',
      skip: false,
      model: codexModel,
      effort: 'medium',
      tierLabel: '王者档',
      tierRank: 3,
      timeoutSec: Math.max(baseTimeout, 35),
      compact: true,
    };
  }

  if (remSec >= 15) {
    return {
      provider: 'codex-cli',
      skip: false,
      model: codexModel,
      effort: 'low',
      tierLabel: '极速档',
      tierRank: 2,
      timeoutSec: 24,
      compact: true,
    };
  }

  if (remSec >= 9 || options?.manual === true) {
    return {
      provider: 'codex-cli',
      skip: false,
      model: codexModel,
      effort: 'low',
      tierLabel: '闪电档',
      tierRank: 1,
      timeoutSec: 16,
      compact: true,
    };
  }

  return {
    provider: 'codex-cli',
    skip: true,
    skipReason: '倒计时不足 9s，已切 0ms 本地即时推荐',
    model: '',
    tierLabel: '本地',
    tierRank: 0,
    timeoutSec: 0,
    compact: true,
  };
}

export function selectCoachLaneRoute(
  lane: CoachLaneKind,
  settings: AppSettings,
): CoachLaneRouteDecision {
  if (settings.provider === 'agy-cli') {
    const timeoutMs =
      lane === 'gameplan'
        ? 38_000
        : lane === 'match-coach'
          ? 22_000
          : lane === 'debrief-qa'
            ? 45_000
            : 120_000;
    const defaultModel =
      lane === 'gameplan' || lane === 'debrief-qa'
        ? ADAPTIVE_MODELS.king
        : lane === 'match-coach'
          ? ADAPTIVE_MODELS.fast
          : AGY_POSTGAME_MODEL;
    const fallbackModel =
      lane === 'postgame'
        ? ADAPTIVE_MODELS.king
        : lane === 'gameplan' || lane === 'debrief-qa'
          ? ADAPTIVE_MODELS.fast
          : ADAPTIVE_MODELS.flash;

    if (settings.agyRoutingMode === 'fixed') {
      return {
        provider: 'agy-cli',
        model: settings.agyModel.trim() || defaultModel,
        effort: settings.agyEffort,
        fallbackModel,
        timeoutMs,
      };
    }

    return {
      provider: 'agy-cli',
      model: defaultModel,
      fallbackModel,
      timeoutMs,
    };
  }

  if (settings.provider === 'claude-cli') {
    const timeoutMs =
      lane === 'gameplan'
        ? 40_000
        : lane === 'match-coach'
          ? 24_000
          : lane === 'debrief-qa'
            ? 45_000
            : 180_000;

    if (settings.claudeRoutingMode === 'fixed') {
      const fixedModel = settings.claudeModel.trim() || CLAUDE_ADAPTIVE_MODELS.king;
      return {
        provider: 'claude-cli',
        model: fixedModel,
        effort: settings.claudeEffort,
        fallbackModel:
          lane === 'postgame' ? CLAUDE_ADAPTIVE_MODELS.king : CLAUDE_ADAPTIVE_MODELS.flash,
        timeoutMs,
      };
    }

    if (lane === 'gameplan') {
      return {
        provider: 'claude-cli',
        model: CLAUDE_ADAPTIVE_MODELS.king,
        effort: 'medium',
        fallbackModel: CLAUDE_ADAPTIVE_MODELS.flash,
        timeoutMs,
      };
    }

    if (lane === 'match-coach') {
      return {
        provider: 'claude-cli',
        model: CLAUDE_ADAPTIVE_MODELS.fast,
        effort: 'low',
        fallbackModel: CLAUDE_ADAPTIVE_MODELS.flash,
        timeoutMs,
      };
    }

    if (lane === 'debrief-qa') {
      return {
        provider: 'claude-cli',
        model: CLAUDE_ADAPTIVE_MODELS.king,
        effort: 'low',
        fallbackModel: CLAUDE_ADAPTIVE_MODELS.flash,
        timeoutMs,
      };
    }

    return {
      provider: 'claude-cli',
      model: CLAUDE_ADAPTIVE_MODELS.debrief,
      effort: 'high',
      fallbackModel: CLAUDE_ADAPTIVE_MODELS.king,
      timeoutMs,
    };
  }

  if (settings.provider === 'codex-cli') {
    const timeoutMs =
      lane === 'gameplan'
        ? 45_000
        : lane === 'match-coach'
          ? 26_000
          : lane === 'debrief-qa'
            ? 45_000
            : 180_000;
    const model = settings.codexModel.trim();

    if (settings.codexRoutingMode === 'fixed') {
      return {
        provider: 'codex-cli',
        model,
        effort: settings.codexEffort,
        timeoutMs,
      };
    }

    const effort: EffortLevel =
      lane === 'postgame' ? 'high' : lane === 'gameplan' ? 'medium' : 'low';
    return {
      provider: 'codex-cli',
      model,
      effort,
      timeoutMs,
    };
  }

  const httpTimeoutMs =
    lane === 'gameplan'
      ? 40_000
      : lane === 'match-coach'
        ? 24_000
        : lane === 'debrief-qa'
          ? 45_000
          : 120_000;
  const httpModel =
    settings.httpModel.trim() ||
    (settings.httpApiFormat === 'gemini' ? 'gemini-2.5-flash' : 'gpt-4o-mini');
  return {
    provider: 'http-api',
    model: httpModel,
    timeoutMs: httpTimeoutMs,
  };
}

export function computeCanonicalCacheKey(
  draft: DraftState | null,
  quant: QuantAnalysisResult | null,
  settings: AppSettings,
): string {
  if (!draft || !quant) return '';

  const mode = quant.gameMode ?? draft.gameMode ?? 'sr-draft';
  const excl = [...settings.excludedChampIds].sort((a, b) => a - b).join(',');

  let routingModeKey: string;
  let modelCfgKey: string;
  if (settings.provider === 'agy-cli') {
    routingModeKey = settings.agyRoutingMode;
    modelCfgKey =
      settings.agyRoutingMode === 'fixed'
        ? `${settings.agyModel.trim()}:${settings.agyEffort}`
        : 'auto';
  } else if (settings.provider === 'claude-cli') {
    routingModeKey = settings.claudeRoutingMode;
    modelCfgKey =
      settings.claudeRoutingMode === 'fixed'
        ? `${settings.claudeModel.trim()}:${settings.claudeEffort}`
        : 'auto';
  } else if (settings.provider === 'codex-cli') {
    routingModeKey = settings.codexRoutingMode;
    modelCfgKey =
      settings.codexRoutingMode === 'fixed'
        ? `${settings.codexModel.trim()}:${settings.codexEffort}`
        : `${settings.codexModel.trim() || 'default'}:auto`;
  } else {
    routingModeKey = 'fixed';
    modelCfgKey = `${settings.httpApiFormat}:${settings.httpModel.trim()}`;
  }

  const cfgKey = [
    settings.provider,
    routingModeKey,
    modelCfgKey,
    settings.includeApc ? 'apc1' : 'apc0',
    excl,
  ].join(';');

  if (mode === 'aram' || mode === 'aram-mayhem') {
    const myChamp = quant.currentChampionId ?? 0;
    const mates = draft.myTeam
      .filter((s) => s.cellId !== draft.localPlayerCellId && s.effectiveChampionId > 0)
      .map((s) => s.effectiveChampionId)
      .sort((a, b) => a - b)
      .join(',');
    const pool = quant.candidates
      .map((c) => c.championId)
      .sort((a, b) => a - b)
      .join(',');
    return `v2|${mode}|${draft.patch}|me:${myChamp}|mates:${mates}|pool:${pool}|${cfgKey}`;
  }

  if (mode === 'arena') {
    const myChamp = quant.currentChampionId ?? 0;
    const duoChamp = quant.primaryPartnerSlot?.effectiveChampionId ?? 0;
    const bans = [...draft.bans]
      .filter((id) => id > 0)
      .sort((a, b) => a - b)
      .join(',');
    const top10 = quant.candidates
      .slice(0, 10)
      .map((c) => c.championId)
      .join(',');
    return `v2|arena|${draft.patch}|me:${myChamp}|duo:${duoChamp}|bans:${bans}|top:${top10}|${cfgKey}`;
  }

  const partner = quant.primaryPartnerSlot
    ? `${quant.primaryPartnerRole ?? ''}:${quant.primaryPartnerSlot.effectiveChampionId}:${quant.primaryPartnerSlot.status === 'locked' ? 'L' : 'H'}`
    : 'none';
  const otherAllies = draft.myTeam
    .filter(
      (s) =>
        s.cellId !== draft.localPlayerCellId &&
        s.cellId !== quant.primaryPartnerSlot?.cellId &&
        s.effectiveChampionId > 0,
    )
    .map(
      (s) =>
        `${s.manualRoleOverride ?? s.assignedPosition ?? ''}:${s.effectiveChampionId}:${s.status === 'locked' ? 'L' : 'H'}`,
    )
    .sort()
    .join(',');
  const enemies = quant.inferredEnemies
    .filter((s) => s.effectiveChampionId > 0)
    .map(
      (s) => `${s.manualRoleOverride ?? s.inferredRole ?? ''}:${s.effectiveChampionId}:${s.isFlex ? 'F' : 'S'}`,
    )
    .sort()
    .join(',');
  const top10 = quant.candidates
    .slice(0, 10)
    .map((c) => c.championId)
    .join(',');

  return `v2|sr|${draft.patch}|role:${quant.myRole}|p:${partner}|a:${otherAllies}|e:${enemies}|top:${top10}|${cfgKey}`;
}

export function getAutoDebounceMs(draft: DraftState, isAram: boolean, now = Date.now()): number {
  if (!isAram) return 400;
  const remSec = getEffectiveRemainingMs(draft, now) / 1000;
  if (remSec <= 0 || remSec > 25) return 2200;
  if (remSec <= 20) return 800;
  return 1400;
}

export function isSubstantiveAramChange(
  prev: { draft: DraftState; quant: QuantAnalysisResult },
  next: { draft: DraftState; quant: QuantAnalysisResult },
): boolean {
  if (prev.quant.currentChampionId !== next.quant.currentChampionId) return true;
  if (prev.quant.swapVerdict?.action !== next.quant.swapVerdict?.action) return true;
  if (prev.quant.swapVerdict?.targetChampionId !== next.quant.swapVerdict?.targetChampionId) return true;
  if (prev.quant.teamDamageSummary.allyAdCount !== next.quant.teamDamageSummary.allyAdCount) return true;
  if (prev.quant.teamDamageSummary.allyApCount !== next.quant.teamDamageSummary.allyApCount) return true;
  if (prev.quant.compWarnings.join('|') !== next.quant.compWarnings.join('|')) return true;
  const prevTop3 = prev.quant.candidates
    .slice(0, 3)
    .map((c) => c.championId)
    .join(',');
  const nextTop3 = next.quant.candidates
    .slice(0, 3)
    .map((c) => c.championId)
    .join(',');
  if (prevTop3 !== nextTop3) return true;
  return false;
}
