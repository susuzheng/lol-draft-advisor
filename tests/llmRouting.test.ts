import { describe, expect, it } from 'vitest';
import {
  ADAPTIVE_MODELS,
  computeCanonicalCacheKey,
  getAutoDebounceMs,
  isSubstantiveAramChange,
  selectAdaptiveAgyRoute,
} from '../src/shared/llmRouting';
import {
  AppSettings,
  DEFAULT_SETTINGS,
  DraftSlot,
  DraftState,
  QuantAnalysisResult,
  QuantCandidate,
  Role,
} from '../src/shared/types';

function makeSlot(
  cellId: number,
  champId: number,
  role?: Role,
  status: DraftSlot['status'] = 'locked',
): DraftSlot {
  return {
    cellId,
    championId: champId,
    intentId: 0,
    effectiveChampionId: champId,
    status,
    assignedPosition: role,
    inferredRole: role,
  };
}

function makeCandidate(championId: number, role: Role = 'BOTTOM'): QuantCandidate {
  return {
    championId,
    role,
    key: `C${championId}`,
    zhName: `英雄${championId}`,
    enName: `Champ${championId}`,
    iconUrl: '',
    isApc: false,
    damageType: 'AD',
    laneStyle: 'scaling',
    tier: 1,
    rank: 1,
    rankDelta: 0,
    patchWinRate: 0.52,
    patchPickRate: 0.1,
    score: 80,
    breakdown: { meta: 80, synergy: 80, lane: 80, comp: 80, blind: 80 },
    reasons: [],
    recommendedSpells: ['闪现', '屏障'],
  };
}

function makeDraft(overrides: Partial<DraftState> = {}): DraftState {
  return {
    source: 'simulator',
    connected: true,
    inChampSelect: true,
    gameMode: 'sr-draft',
    patch: '16.24',
    turnState: 'MY_PICK',
    phase: 'BAN_PICK',
    timeLeftMs: 26000,
    localPlayerCellId: 0,
    myTeam: [makeSlot(0, 0, 'BOTTOM', 'empty')],
    theirTeam: [],
    bans: [],
    updatedAt: 1000,
    ...overrides,
  };
}

function makeQuant(overrides: Partial<QuantAnalysisResult> = {}): QuantAnalysisResult {
  return {
    patch: '16.24',
    elapsedMs: 1,
    gameMode: 'sr-draft',
    currentChampionId: 0,
    myRole: 'BOTTOM',
    myRoleSource: 'lcu',
    isBlindPick: true,
    weights: { meta: 0.3, synergy: 0.2, lane: 0.2, comp: 0.2, blind: 0.1 },
    primaryPartnerSlot: null,
    primaryPartnerRole: 'UTILITY',
    enemyLaneSlot: null,
    allySupportSlot: null,
    enemyBotSlot: null,
    enemySupportSlot: null,
    inferredEnemies: [],
    candidates: [makeCandidate(81), makeCandidate(222), makeCandidate(145)],
    banSuggestions: [],
    compWarnings: [],
    teamDamageSummary: {
      allyAdCount: 2,
      allyApCount: 1,
      enemyTankScore: 1,
      enemyDiveScore: 1,
      enemyPickCcScore: 1,
      allyPeelScore: 1,
    },
    ...overrides,
  };
}

const adaptiveSettings: AppSettings = {
  ...DEFAULT_SETTINGS,
  provider: 'agy-cli',
  agyRoutingMode: 'adaptive',
  llmTimeoutSec: 30,
};

describe('selectAdaptiveAgyRoute', () => {
  it('routes >=25s to neon-medium (王者档)', () => {
    const r = selectAdaptiveAgyRoute(makeDraft({ timeLeftMs: 25000 }), adaptiveSettings);
    expect(r.skip).toBe(false);
    expect(r.model).toBe(ADAPTIVE_MODELS.king);
    expect(r.tierLabel).toBe('王者档');
    expect(r.tierRank).toBe(3);
  });

  it('routes 15-24s to helium-medium (极速档)', () => {
    const r = selectAdaptiveAgyRoute(makeDraft({ timeLeftMs: 24000 }), adaptiveSettings);
    expect(r.skip).toBe(false);
    expect(r.model).toBe(ADAPTIVE_MODELS.fast);
    expect(r.tierLabel).toBe('极速档');
    expect(r.tierRank).toBe(2);

    const rLow = selectAdaptiveAgyRoute(makeDraft({ timeLeftMs: 15000 }), adaptiveSettings);
    expect(rLow.model).toBe(ADAPTIVE_MODELS.fast);
  });

  it('routes 9-14s to helium-low (闪电档)', () => {
    const r = selectAdaptiveAgyRoute(makeDraft({ timeLeftMs: 14000 }), adaptiveSettings);
    expect(r.skip).toBe(false);
    expect(r.model).toBe(ADAPTIVE_MODELS.flash);
    expect(r.tierLabel).toBe('闪电档');
    expect(r.tierRank).toBe(1);

    const r9 = selectAdaptiveAgyRoute(makeDraft({ timeLeftMs: 9000 }), adaptiveSettings);
    expect(r9.model).toBe(ADAPTIVE_MODELS.flash);
  });

  it('skips auto requests when <9s remains, but allows manual override via helium-low', () => {
    const auto = selectAdaptiveAgyRoute(makeDraft({ timeLeftMs: 8500 }), adaptiveSettings, { manual: false });
    expect(auto.skip).toBe(true);
    expect(auto.skipReason).toContain('9s');

    const manual = selectAdaptiveAgyRoute(makeDraft({ timeLeftMs: 5000 }), adaptiveSettings, { manual: true });
    expect(manual.skip).toBe(false);
    expect(manual.model).toBe(ADAPTIVE_MODELS.flash);
    expect(manual.tierLabel).toBe('闪电档');
  });

  it('always routes SR Draft NEXT_IS_ME to neon-medium even with 8s left', () => {
    const r = selectAdaptiveAgyRoute(
      makeDraft({ gameMode: 'sr-draft', turnState: 'NEXT_IS_ME', timeLeftMs: 8000 }),
      adaptiveSettings,
    );
    expect(r.skip).toBe(false);
    expect(r.model).toBe(ADAPTIVE_MODELS.king);
    expect(r.tierLabel).toBe('王者档');
  });

  it('subtracts elapsed wall clock time for live LCU drafts', () => {
    const liveDraft = makeDraft({ source: 'lcu', timeLeftMs: 30000, updatedAt: 10000 });
    const at14sLater = selectAdaptiveAgyRoute(liveDraft, adaptiveSettings, { now: 24000 });
    expect(at14sLater.model).toBe(ADAPTIVE_MODELS.fast);

    const at25sLater = selectAdaptiveAgyRoute(liveDraft, adaptiveSettings, { now: 35000 });
    expect(at25sLater.skip).toBe(true);
  });

  it('honors fixed routing mode and never skips', () => {
    const fixed: AppSettings = {
      ...adaptiveSettings,
      agyRoutingMode: 'fixed',
      agyModel: 'gemini-helium-medium',
      agyEffort: 'medium',
    };
    const r = selectAdaptiveAgyRoute(makeDraft({ timeLeftMs: 4000 }), fixed, { manual: false });
    expect(r.skip).toBe(false);
    expect(r.model).toBe('gemini-helium-medium');
    expect(r.effort).toBe('medium');
    expect(r.tierLabel).toBe('固定');
  });
});

describe('computeCanonicalCacheKey', () => {
  it('produces identical ARAM keys when teammates trade champions or swap back', () => {
    const d1 = makeDraft({
      gameMode: 'aram-mayhem',
      myTeam: [makeSlot(0, 81), makeSlot(1, 103), makeSlot(2, 111), makeSlot(3, 202), makeSlot(4, 117)],
    });
    const d2 = makeDraft({
      gameMode: 'aram-mayhem',
      myTeam: [makeSlot(0, 81), makeSlot(1, 111), makeSlot(2, 103), makeSlot(3, 117), makeSlot(4, 202)],
    });
    const dBenchChanged = makeDraft({
      gameMode: 'aram-mayhem',
      myTeam: [makeSlot(0, 81), makeSlot(1, 103), makeSlot(2, 111), makeSlot(3, 202), makeSlot(4, 117)],
    });

    const qBase = makeQuant({
      gameMode: 'aram-mayhem',
      currentChampionId: 81,
      candidates: [makeCandidate(81), makeCandidate(50), makeCandidate(111)],
    });
    const qOtherPool = makeQuant({
      gameMode: 'aram-mayhem',
      currentChampionId: 81,
      candidates: [makeCandidate(81), makeCandidate(50), makeCandidate(99)],
    });

    expect(computeCanonicalCacheKey(d1, qBase, adaptiveSettings)).toBe(
      computeCanonicalCacheKey(d2, qBase, adaptiveSettings),
    );
    expect(computeCanonicalCacheKey(d1, qBase, adaptiveSettings)).not.toBe(
      computeCanonicalCacheKey(dBenchChanged, qOtherPool, adaptiveSettings),
    );
  });

  it('produces order-independent SR draft keys for allies and enemies', () => {
    const allyA = [makeSlot(0, 0, 'BOTTOM', 'empty'), makeSlot(1, 117, 'UTILITY'), makeSlot(2, 777, 'TOP'), makeSlot(3, 234, 'JUNGLE')];
    const allyB = [makeSlot(0, 0, 'BOTTOM', 'empty'), makeSlot(3, 234, 'JUNGLE'), makeSlot(1, 117, 'UTILITY'), makeSlot(2, 777, 'TOP')];
    const enemiesA = [makeSlot(5, 119, 'BOTTOM'), makeSlot(6, 111, 'UTILITY')];
    const enemiesB = [makeSlot(6, 111, 'UTILITY'), makeSlot(5, 119, 'BOTTOM')];

    const q1 = makeQuant({
      primaryPartnerSlot: allyA[1],
      primaryPartnerRole: 'UTILITY',
      inferredEnemies: enemiesA,
    });
    const q2 = makeQuant({
      primaryPartnerSlot: allyB[2],
      primaryPartnerRole: 'UTILITY',
      inferredEnemies: enemiesB,
    });

    expect(computeCanonicalCacheKey(makeDraft({ myTeam: allyA, theirTeam: enemiesA }), q1, adaptiveSettings)).toBe(
      computeCanonicalCacheKey(makeDraft({ myTeam: allyB, theirTeam: enemiesB }), q2, adaptiveSettings),
    );
  });
});

describe('getAutoDebounceMs & isSubstantiveAramChange', () => {
  it('uses adaptive debounce windows for ARAM and 400ms for SR', () => {
    expect(getAutoDebounceMs(makeDraft({ gameMode: 'sr-draft', timeLeftMs: 40000 }), false)).toBe(400);
    expect(getAutoDebounceMs(makeDraft({ gameMode: 'aram-mayhem', timeLeftMs: 40000 }), true)).toBe(2200);
    expect(getAutoDebounceMs(makeDraft({ gameMode: 'aram-mayhem', timeLeftMs: 22000 }), true)).toBe(1400);
    expect(getAutoDebounceMs(makeDraft({ gameMode: 'aram-mayhem', timeLeftMs: 18000 }), true)).toBe(800);
  });

  it('detects substantive ARAM changes while ignoring harmless bench churn', () => {
    const baseDraft = makeDraft({ gameMode: 'aram-mayhem', timeLeftMs: 40000 });
    const baseQuant = makeQuant({
      gameMode: 'aram-mayhem',
      currentChampionId: 81,
      swapVerdict: { action: 'swap', targetChampionId: 50, currentChampionId: 81, scoreDiff: 12, summary: '换乌鸦' },
      compWarnings: ['缺前排'],
      candidates: [makeCandidate(50), makeCandidate(111), makeCandidate(81), makeCandidate(99)],
    });

    const noisyNext = makeQuant({
      ...baseQuant,
      candidates: [makeCandidate(50), makeCandidate(111), makeCandidate(81), makeCandidate(120)],
    });
    expect(
      isSubstantiveAramChange(
        { draft: baseDraft, quant: baseQuant },
        { draft: baseDraft, quant: noisyNext },
      ),
    ).toBe(false);

    const flippedTop3 = makeQuant({
      ...baseQuant,
      candidates: [makeCandidate(111), makeCandidate(50), makeCandidate(81)],
    });
    expect(
      isSubstantiveAramChange(
        { draft: baseDraft, quant: baseQuant },
        { draft: baseDraft, quant: flippedTop3 },
      ),
    ).toBe(true);

    const warningChanged = makeQuant({
      ...baseQuant,
      compWarnings: [],
    });
    expect(
      isSubstantiveAramChange(
        { draft: baseDraft, quant: baseQuant },
        { draft: baseDraft, quant: warningChanged },
      ),
    ).toBe(true);
  });
});
