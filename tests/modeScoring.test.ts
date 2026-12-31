import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyzeModePoolFill } from '../src/shared/modeScoring';
import {
  AramChampStats,
  ArenaChampStats,
  DraftSlot,
  DraftState,
  PatchChampionInfo,
  PatchSnapshot,
  Role,
} from '../src/shared/types';

function makeSlot(overrides: Partial<DraftSlot> & { cellId: number; championId?: number }): DraftSlot {
  const champId = overrides.championId ?? 0;
  return {
    cellId: overrides.cellId,
    championId: champId,
    intentId: overrides.intentId ?? 0,
    effectiveChampionId: overrides.effectiveChampionId ?? champId,
    status: overrides.status ?? (champId > 0 ? 'locked' : 'empty'),
    assignedPosition: overrides.assignedPosition,
  };
}

function makeRates(primary: Role): Record<Role, number> {
  return {
    TOP: primary === 'TOP' ? 90 : 2.5,
    JUNGLE: primary === 'JUNGLE' ? 90 : 2.5,
    MIDDLE: primary === 'MIDDLE' ? 90 : 2.5,
    BOTTOM: primary === 'BOTTOM' ? 90 : 2.5,
    UTILITY: primary === 'UTILITY' ? 90 : 2.5,
  };
}

function makeAramStats(overrides: Partial<AramChampStats> = {}): AramChampStats {
  return {
    play: 15000,
    winRate: 0.505,
    pickRate: 0.06,
    tier: 3,
    rank: 60,
    rankPrevPatch: 60,
    rankDelta: 0,
    kda: 3.1,
    ...overrides,
  };
}

function makeArenaStats(overrides: Partial<ArenaChampStats> = {}): ArenaChampStats {
  return {
    play: 8000,
    winRate: 0.5,
    firstPlaceRate: 0.125,
    avgPlace: 4.5,
    pickRate: 0.04,
    banRate: 0.02,
    tier: 3,
    rank: 50,
    synergies: {},
    ...overrides,
  };
}

function makeChamp(
  id: number,
  key: string,
  zhName: string,
  tags: string[],
  primaryRole: Role,
  extra: Partial<Pick<PatchChampionInfo, 'aramStats' | 'arenaStats'>> = {},
): PatchChampionInfo {
  return {
    id,
    key,
    enName: key,
    zhName,
    zhTitle: zhName,
    iconUrl: `https://example.com/${key}.png`,
    tags,
    aliases: [key.toLowerCase(), zhName],
    roleRates: makeRates(primaryRole),
    aramStats: extra.aramStats ?? makeAramStats(),
    arenaStats: extra.arenaStats ?? makeArenaStats(),
  };
}

function buildFixturePatch(): PatchSnapshot {
  const champions: Record<number, PatchChampionInfo> = {
    99: makeChamp(99, 'Lux', '光辉女郎', ['Mage', 'Support'], 'MIDDLE'),
    101: makeChamp(101, 'Xerath', '远古巫灵', ['Mage', 'Support'], 'MIDDLE'),
    115: makeChamp(115, 'Ziggs', '爆破鬼才', ['Mage'], 'MIDDLE'),
    63: makeChamp(63, 'Brand', '复仇焰魂', ['Mage', 'Support'], 'MIDDLE'),
    161: makeChamp(161, 'Velkoz', '虚空之眼', ['Mage', 'Support'], 'MIDDLE'),
    134: makeChamp(134, 'Syndra', '暗黑元首', ['Mage'], 'MIDDLE'),
    57: makeChamp(57, 'Maokai', '扭曲树精', ['Tank', 'Support'], 'TOP'),
    111: makeChamp(111, 'Nautilus', '深海泰坦', ['Tank', 'Support'], 'UTILITY'),
    222: makeChamp(222, 'Jinx', '暴走萝莉', ['Marksman'], 'BOTTOM', {
      arenaStats: makeArenaStats({
        synergies: {
          117: { play: 800, win: 560, firstPlace: 200, totalPlace: 2240 },
        },
      }),
    }),
    117: makeChamp(117, 'Lulu', '仙灵女巫', ['Support', 'Mage'], 'UTILITY', {
      arenaStats: makeArenaStats({
        synergies: {
          222: { play: 800, win: 560, firstPlace: 200, totalPlace: 2240 },
          134: { play: 800, win: 340, firstPlace: 70, totalPlace: 3680 },
        },
      }),
    }),
    122: makeChamp(122, 'Darius', '诺克萨斯之手', ['Fighter', 'Tank'], 'TOP', {
      arenaStats: makeArenaStats({
        winRate: 0.62,
        firstPlaceRate: 0.25,
        avgPlace: 3.1,
        banRate: 0.28,
        tier: 1,
        rank: 1,
      }),
    }),
    50: makeChamp(50, 'Swain', '诺克萨斯统领', ['Mage', 'Support'], 'MIDDLE', {
      aramStats: makeAramStats({ winRate: 0.58, tier: 1, rank: 1, rankDelta: 12 }),
      arenaStats: makeArenaStats({
        winRate: 0.61,
        firstPlaceRate: 0.24,
        avgPlace: 3.2,
        banRate: 0.18,
        tier: 1,
        rank: 2,
      }),
    }),
  };

  // Weak arena synergy for Syndra (AP mage) with Lulu (AP enchanter)
  champions[134].arenaStats!.synergies = {
    117: { play: 800, win: 340, firstPlace: 70, totalPlace: 3680 },
  };

  return {
    ddVersion: '16.24.1',
    shortPatch: '16.24',
    generatedAt: '2026-12-30T00:00:00Z',
    region: 'na1',
    champions,
    botChampionIds: [222],
    supportChampionIds: [111, 117],
    metaMovers: { rising: [], falling: [] },
  };
}

function makeDraft(overrides: Partial<DraftState>): DraftState {
  return {
    source: 'lcu',
    connected: true,
    inChampSelect: true,
    patch: '16.24',
    turnState: 'FINALIZATION',
    phase: 'FINALIZATION',
    timeLeftMs: 25000,
    localPlayerCellId: 0,
    myTeam: [],
    theirTeam: [],
    bans: [],
    updatedAt: 1700000000000,
    ...overrides,
  };
}

describe('analyzeModePoolFill', () => {
  it('aram: recommends frontline tank over another squishy when team has 4 squishy mages + current Lux', () => {
    const patch = buildFixturePatch();
    const draft = makeDraft({
      gameMode: 'aram',
      myTeam: [
        makeSlot({ cellId: 0, championId: 99 }),  // Lux (current)
        makeSlot({ cellId: 1, championId: 101 }), // Xerath
        makeSlot({ cellId: 2, championId: 115 }), // Ziggs
        makeSlot({ cellId: 3, championId: 63 }),  // Brand
        makeSlot({ cellId: 4, championId: 161 }), // Vel'Koz
      ],
      benchChampionIds: [134, 111], // Syndra (squishy) vs Nautilus (tank)
    });

    const res = analyzeModePoolFill(draft, patch, { includeApc: true, excludedIds: [] });

    expect(res.gameMode).toBe('aram');
    expect(res.currentChampionId).toBe(99);
    expect(res.candidates.map((c) => c.championId)).toEqual([111, 99, 134]);
    expect(res.candidates[0].championId).toBe(111);
    expect(res.candidates[0].poolSource).toBe('bench');
    expect(res.candidates[0].reasons.some((r) => r.text.includes('前排'))).toBe(true);
    expect(res.swapVerdict?.action).toBe('swap');
    expect(res.swapVerdict?.targetChampionId).toBe(111);
    expect(res.swapVerdict?.currentChampionId).toBe(99);
    expect(res.compWarnings.some((w) => w.includes('前排'))).toBe(true);
  });

  it('aram: recommends sustained AD carry with AD-fill boost when team has 4 AP champions', () => {
    const patch = buildFixturePatch();
    const draft = makeDraft({
      gameMode: 'aram',
      myTeam: [
        makeSlot({ cellId: 0, championId: 101 }), // Xerath (current)
        makeSlot({ cellId: 1, championId: 57 }),  // Maokai (AP tank so frontline is covered)
        makeSlot({ cellId: 2, championId: 99 }),  // Lux
        makeSlot({ cellId: 3, championId: 115 }), // Ziggs
        makeSlot({ cellId: 4, championId: 63 }),  // Brand
      ],
      benchChampionIds: [161, 222], // Vel'Koz (AP) vs Jinx (sustained AD)
    });

    const res = analyzeModePoolFill(draft, patch, { includeApc: true, excludedIds: [] });

    expect(res.gameMode).toBe('aram');
    expect(res.compWarnings).toContain('缺持续AD');
    expect(res.candidates[0].championId).toBe(222);
    expect(res.candidates[0].poolSource).toBe('bench');
    expect(res.candidates[0].reasons.some((r) => r.text === '补持续AD')).toBe(true);
    expect(res.candidates[0].compFillScore).toBeGreaterThan(0);
    expect(res.swapVerdict?.action).toBe('swap');
    expect(res.swapVerdict?.targetChampionId).toBe(222);
  });

  it('aram: returns swapVerdict.action === "keep" when current champion is already the best comp fill', () => {
    const patch = buildFixturePatch();
    const draft = makeDraft({
      gameMode: 'aram',
      myTeam: [
        makeSlot({ cellId: 0, championId: 111 }), // Nautilus (current frontline tank)
        makeSlot({ cellId: 1, championId: 99 }),  // Lux
        makeSlot({ cellId: 2, championId: 101 }), // Xerath
        makeSlot({ cellId: 3, championId: 115 }), // Ziggs
        makeSlot({ cellId: 4, championId: 63 }),  // Brand
      ],
      benchChampionIds: [134, 161], // Two more squishy mages
    });

    const res = analyzeModePoolFill(draft, patch, { includeApc: true, excludedIds: [] });

    expect(res.candidates[0].championId).toBe(111);
    expect(res.candidates[0].poolSource).toBe('current');
    expect(res.swapVerdict?.action).toBe('keep');
    expect(res.swapVerdict?.targetChampionId).toBe(111);
    expect(res.swapVerdict?.scoreDiff).toBe(0);
  });

  it('aram-mayhem: preserves gameMode, filters unbenched/teammate/excluded champs, and never excludes current champion', () => {
    const patch = buildFixturePatch();
    const draft = makeDraft({
      gameMode: 'aram-mayhem',
      myTeam: [
        makeSlot({ cellId: 0, championId: 99 }),  // Lux (current - also in excludedIds!)
        makeSlot({ cellId: 1, championId: 63 }),  // Brand (teammate - also leaked into bench)
        makeSlot({ cellId: 2, championId: 101 }), // Xerath
        makeSlot({ cellId: 3, championId: 115 }), // Ziggs
        makeSlot({ cellId: 4, championId: 161 }), // Vel'Koz
      ],
      // Swain (50) is NOT on bench and should be strictly excluded;
      // Brand (63) is held by teammate; Jinx (222) is in excludedIds.
      benchChampionIds: [111, 63, 222],
    });

    const res = analyzeModePoolFill(draft, patch, {
      includeApc: true,
      excludedIds: [99, 222],
    });

    const ids = res.candidates.map((c) => c.championId);
    expect(res.gameMode).toBe('aram-mayhem');
    expect(ids).toContain(99);    // current champion must NEVER be excluded
    expect(ids).toContain(111);   // valid bench option
    expect(ids).not.toContain(50);  // unbenched OP champion excluded
    expect(ids).not.toContain(63);  // teammate-held champion excluded
    expect(ids).not.toContain(222); // excluded bench champion filtered out
    expect(res.candidates.find((c) => c.championId === 99)?.poolSource).toBe('current');
  });

  it('arena: uses live partner synergy and AD/AP split while respecting pickableChampionIds and bans', () => {
    const patch = buildFixturePatch();
    const draft = makeDraft({
      gameMode: 'arena',
      myTeam: [
        makeSlot({ cellId: 0, championId: 0 }),   // picking
        makeSlot({ cellId: 1, championId: 117 }), // Lulu (AP enchanter partner)
      ],
      pickableChampionIds: [222, 134, 122, 117], // Jinx (AD), Syndra (AP), Darius (banned), Lulu (partner)
      bans: [122],                               // Darius banned; Swain (50) not pickable
    });

    const res = analyzeModePoolFill(draft, patch, { includeApc: true, excludedIds: [] });
    const ids = res.candidates.map((c) => c.championId);

    expect(res.gameMode).toBe('arena');
    expect(ids).toEqual([222, 134]);
    expect(ids).not.toContain(122); // banned
    expect(ids).not.toContain(50);  // not in pickableChampionIds
    expect(ids).not.toContain(117); // partner champion

    const jinx = res.candidates[0];
    const syndra = res.candidates[1];
    expect(jinx.championId).toBe(222);
    expect(jinx.synergyPartnerName).toBe('仙灵女巫');
    expect(jinx.synergyStats?.games).toBe(800);
    expect(jinx.synergyStats!.smoothedDelta).toBeGreaterThan(0);
    expect(jinx.breakdown.synergy).toBeGreaterThan(syndra.breakdown.synergy);
    expect(jinx.breakdown.comp).toBeGreaterThan(syndra.breakdown.comp);
    expect(jinx.score).toBeGreaterThan(syndra.score);
  });

  it('real patch_latest.json smoke test: aram frontline swap and arena live synergy', () => {
    const patchPath = path.resolve(process.cwd(), 'data/patch_latest.json');
    const patch = JSON.parse(fs.readFileSync(patchPath, 'utf8')) as PatchSnapshot;

    const aramDraft = makeDraft({
      gameMode: 'aram',
      myTeam: [
        makeSlot({ cellId: 0, championId: 99 }),  // Lux
        makeSlot({ cellId: 1, championId: 101 }), // Xerath
        makeSlot({ cellId: 2, championId: 115 }), // Ziggs
        makeSlot({ cellId: 3, championId: 63 }),  // Brand
        makeSlot({ cellId: 4, championId: 161 }), // Vel'Koz
      ],
      benchChampionIds: [134, 111], // Syndra vs Nautilus
    });
    const aramRes = analyzeModePoolFill(aramDraft, patch, { includeApc: true, excludedIds: [] });
    expect(aramRes.gameMode).toBe('aram');
    expect(aramRes.candidates[0].championId).toBe(111);
    expect(aramRes.swapVerdict?.action).toBe('swap');

    const arenaDraft = makeDraft({
      gameMode: 'arena',
      myTeam: [
        makeSlot({ cellId: 0, championId: 0 }),
        makeSlot({ cellId: 1, championId: 350 }), // Yuumi
      ],
      pickableChampionIds: [11, 24, 122, 50], // MasterYi, Jax, Darius (banned), Swain
      bans: [122],
    });
    const arenaRes = analyzeModePoolFill(arenaDraft, patch, { includeApc: true, excludedIds: [] });
    const arenaIds = arenaRes.candidates.map((c) => c.championId);
    expect(arenaRes.gameMode).toBe('arena');
    expect(arenaIds).not.toContain(122);
    expect(arenaIds).not.toContain(350);
    expect(arenaRes.candidates.some((c) => (c.synergyStats?.games ?? 0) >= 25)).toBe(true);
  });

  it('aram-mayhem: never falls back to unpickable champions when no current champion or bench is available', () => {
    const patch = buildFixturePatch();
    const emptyDraft = makeDraft({
      gameMode: 'aram-mayhem',
      myTeam: [
        makeSlot({ cellId: 0, championId: 0 }),
        makeSlot({ cellId: 1, championId: 0 }),
      ],
      benchChampionIds: [],
      pickableChampionIds: [],
    });

    const emptyRes = analyzeModePoolFill(emptyDraft, patch, { includeApc: true, excludedIds: [] });
    expect(emptyRes.candidates).toEqual([]);
    expect(emptyRes.swapVerdict).toBeUndefined();
    expect(emptyRes.compWarnings[0]).toContain('等待选定初始英雄');

    // Large pickable list (>15) must NOT leak into ARAM/Mayhem recommendations
    const largePickableDraft = makeDraft({
      gameMode: 'aram-mayhem',
      myTeam: [makeSlot({ cellId: 0, championId: 0 })],
      benchChampionIds: [],
      pickableChampionIds: Array.from({ length: 20 }, (_, i) => i + 1),
    });
    const largeRes = analyzeModePoolFill(largePickableDraft, patch, { includeApc: true, excludedIds: [] });
    expect(largeRes.candidates).toEqual([]);
  });

  it('aram-mayhem: handles 1-champion pool and 2-3 personal card choices cleanly', () => {
    const patch = buildFixturePatch();
    const singleDraft = makeDraft({
      gameMode: 'aram-mayhem',
      myTeam: [
        makeSlot({ cellId: 0, championId: 99 }), // Lux only
        makeSlot({ cellId: 1, championId: 63 }),
      ],
      benchChampionIds: [],
    });
    const singleRes = analyzeModePoolFill(singleDraft, patch, { includeApc: true, excludedIds: [] });
    expect(singleRes.candidates).toHaveLength(1);
    expect(singleRes.swapVerdict?.action).toBe('keep');
    expect(singleRes.swapVerdict?.summary).toContain('暂无可换');

    const cardDraft = makeDraft({
      gameMode: 'aram-mayhem',
      myTeam: [
        makeSlot({ cellId: 0, championId: 0 }),
        makeSlot({ cellId: 1, championId: 63 }),
        makeSlot({ cellId: 2, championId: 101 }),
      ],
      benchChampionIds: [],
      pickableChampionIds: [99, 111, 222], // 3 personal Champion Cards
    });
    const cardRes = analyzeModePoolFill(cardDraft, patch, { includeApc: true, excludedIds: [] });
    expect(cardRes.candidates.map((c) => c.championId).sort((a, b) => a - b)).toEqual([99, 111, 222]);
    expect(cardRes.candidates.every((c) => c.poolSource === 'bench')).toBe(true);
  });
});
