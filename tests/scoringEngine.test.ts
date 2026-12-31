import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { analyzeDraftQuant, empiricalBayesDelta } from '../src/shared/scoringEngine';
import { DraftSlot, DraftState, PatchChampionInfo, PatchSnapshot, Role } from '../src/shared/types';

function makeSlot(overrides: Partial<DraftSlot> & { cellId: number; championId?: number }): DraftSlot {
  const champId = overrides.championId ?? 0;
  return {
    cellId: overrides.cellId,
    championId: champId,
    intentId: overrides.intentId ?? 0,
    effectiveChampionId: overrides.effectiveChampionId ?? champId,
    status: overrides.status ?? (champId > 0 ? 'locked' : 'empty'),
    assignedPosition: overrides.assignedPosition,
    manualRoleOverride: overrides.manualRoleOverride,
  };
}

function makeDraft(overrides: Partial<DraftState> = {}): DraftState {
  return {
    source: 'simulator',
    connected: true,
    inChampSelect: true,
    patch: '16.24',
    turnState: 'MY_PICK',
    phase: 'BAN_PICK',
    timeLeftMs: 25000,
    localPlayerCellId: 0,
    myTeam: overrides.myTeam ?? [makeSlot({ cellId: 0, assignedPosition: 'BOTTOM' })],
    theirTeam: overrides.theirTeam ?? [],
    bans: overrides.bans ?? [],
    updatedAt: 1700000000000,
    ...overrides,
  };
}

function makeRates(primary: Role): Record<Role, number> {
  return {
    TOP: primary === 'TOP' ? 98 : 0.5,
    JUNGLE: primary === 'JUNGLE' ? 98 : 0.5,
    MIDDLE: primary === 'MIDDLE' ? 98 : 0.5,
    BOTTOM: primary === 'BOTTOM' ? 98 : 0.5,
    UTILITY: primary === 'UTILITY' ? 98 : 0.5,
  };
}

function buildDeterministicPatch(): PatchSnapshot {
  const champions: Record<number, PatchChampionInfo> = {
    // Bot lane candidates
    222: {
      id: 222,
      key: 'Jinx',
      enName: 'Jinx',
      zhName: '金克丝',
      zhTitle: '暴走萝莉',
      iconUrl: 'https://example.com/Jinx.png',
      tags: ['Marksman'],
      aliases: ['jinx', '金克丝'],
      roleRates: makeRates('BOTTOM'),
      adcStats: {
        play: 50000,
        winRate: 0.51,
        pickRate: 0.12,
        banRate: 0.04,
        tier: 1,
        rank: 2,
        rankPrevPatch: 5,
        rankDelta: 3,
        isApc: false,
        counters: {
          119: { play: 1500, win: 680 }, // struggles into Draven
          81: { play: 1500, win: 800 },
        },
        synergies: {
          117: { play: 3000, win: 1680, position: 'SUPPORT' }, // 56% WR w/ Lulu
          111: { play: 1200, win: 576, position: 'SUPPORT' },  // 48% WR w/ Nautilus
        },
        summonerSpells: [4, 21],
      },
    },
    81: {
      id: 81,
      key: 'Ezreal',
      enName: 'Ezreal',
      zhName: '探险家',
      zhTitle: '探险家',
      iconUrl: 'https://example.com/Ezreal.png',
      tags: ['Marksman', 'Mage'],
      aliases: ['ezreal', 'ez', '伊泽瑞尔'],
      roleRates: makeRates('BOTTOM'),
      adcStats: {
        play: 45000,
        winRate: 0.50,
        pickRate: 0.14,
        banRate: 0.05,
        tier: 2,
        rank: 8,
        rankPrevPatch: 8,
        rankDelta: 0,
        isApc: false,
        counters: {
          119: { play: 1500, win: 790 }, // holds well vs Draven
        },
        synergies: {
          117: { play: 1000, win: 495, position: 'SUPPORT' },
          111: { play: 1200, win: 600, position: 'SUPPORT' },
        },
        summonerSpells: [4, 21],
      },
    },
    119: {
      id: 119,
      key: 'Draven',
      enName: 'Draven',
      zhName: '德莱文',
      zhTitle: '荣耀行刑官',
      iconUrl: 'https://example.com/Draven.png',
      tags: ['Marksman'],
      aliases: ['draven', '德莱文'],
      roleRates: makeRates('BOTTOM'),
      adcStats: {
        play: 20000,
        winRate: 0.515,
        pickRate: 0.06,
        banRate: 0.25,
        tier: 1,
        rank: 3,
        rankPrevPatch: 4,
        rankDelta: 1,
        isApc: false,
        counters: {
          222: { play: 1500, win: 820 },
          81: { play: 1500, win: 710 },
        },
        synergies: {
          111: { play: 2000, win: 1110, position: 'SUPPORT' },
        },
        summonerSpells: [4, 21],
      },
    },
    145: {
      id: 145,
      key: 'Kaisa',
      enName: 'Kai\'Sa',
      zhName: '虚空之女',
      zhTitle: '虚空之女',
      iconUrl: 'https://example.com/Kaisa.png',
      tags: ['Marksman'],
      aliases: ['kaisa', '卡莎'],
      roleRates: makeRates('BOTTOM'),
      adcStats: {
        play: 48000,
        winRate: 0.505,
        pickRate: 0.16,
        banRate: 0.07,
        tier: 2,
        rank: 6,
        rankPrevPatch: 7,
        rankDelta: 1,
        isApc: false,
        counters: {
          119: { play: 1500, win: 700 },
        },
        synergies: {
          111: { play: 3000, win: 1650, position: 'SUPPORT' }, // 55% WR w/ Nautilus
          117: { play: 1000, win: 485, position: 'SUPPORT' },
        },
        summonerSpells: [4, 21],
      },
    },
    115: {
      id: 115,
      key: 'Ziggs',
      enName: 'Ziggs',
      zhName: '爆破鬼才',
      zhTitle: '爆破鬼才',
      iconUrl: 'https://example.com/Ziggs.png',
      tags: ['Mage'],
      aliases: ['ziggs', '炸弹人'],
      roleRates: makeRates('BOTTOM'),
      adcStats: {
        play: 15000,
        winRate: 0.52,
        pickRate: 0.03,
        banRate: 0.02,
        tier: 1,
        rank: 4,
        rankPrevPatch: 6,
        rankDelta: 2,
        isApc: true,
        counters: {
          119: { play: 1000, win: 540 },
        },
        synergies: {
          117: { play: 500, win: 255, position: 'SUPPORT' },
        },
        summonerSpells: [4, 21],
      },
    },
    // Supports
    117: {
      id: 117,
      key: 'Lulu',
      enName: 'Lulu',
      zhName: '仙灵女巫',
      zhTitle: '仙灵女巫',
      iconUrl: 'https://example.com/Lulu.png',
      tags: ['Support', 'Mage'],
      aliases: ['lulu', '露露'],
      roleRates: makeRates('UTILITY'),
      supStats: {
        play: 40000,
        winRate: 0.51,
        tier: 1,
        rank: 2,
        counters: {
          111: { play: 2000, win: 940 }, // 47% vs Nautilus
          89: { play: 1500, win: 790 },
        },
      },
    },
    111: {
      id: 111,
      key: 'Nautilus',
      enName: 'Nautilus',
      zhName: '深海泰坦',
      zhTitle: '深海泰坦',
      iconUrl: 'https://example.com/Nautilus.png',
      tags: ['Tank', 'Support'],
      aliases: ['nautilus', '泰坦'],
      roleRates: makeRates('UTILITY'),
      supStats: {
        play: 42000,
        winRate: 0.50,
        tier: 2,
        rank: 5,
        counters: {
          117: { play: 2000, win: 1060 },
        },
      },
    },
    89: {
      id: 89,
      key: 'Leona',
      enName: 'Leona',
      zhName: '曙光女神',
      zhTitle: '曙光女神',
      iconUrl: 'https://example.com/Leona.png',
      tags: ['Tank', 'Support'],
      aliases: ['leona', '日女'],
      roleRates: makeRates('UTILITY'),
      supStats: {
        play: 30000,
        winRate: 0.505,
        tier: 2,
        rank: 6,
        counters: {},
      },
    },
    // Top / Jungle / Mid champions for comp & dive testing
    92: {
      id: 92,
      key: 'Riven',
      enName: 'Riven',
      zhName: '放逐之刃',
      zhTitle: '放逐之刃',
      iconUrl: 'https://example.com/Riven.png',
      tags: ['Fighter', 'Assassin'],
      aliases: ['riven', '锐雯'],
      roleRates: makeRates('TOP'),
    },
    238: {
      id: 238,
      key: 'Zed',
      enName: 'Zed',
      zhName: '影流之主',
      zhTitle: '影流之主',
      iconUrl: 'https://example.com/Zed.png',
      tags: ['Assassin'],
      aliases: ['zed', '劫'],
      roleRates: makeRates('MIDDLE'),
    },
    254: {
      id: 254,
      key: 'Vi',
      enName: 'Vi',
      zhName: '皮城执法官',
      zhTitle: '皮城执法官',
      iconUrl: 'https://example.com/Vi.png',
      tags: ['Fighter', 'Assassin'],
      aliases: ['vi', '蔚'],
      roleRates: makeRates('JUNGLE'),
    },
    54: {
      id: 54,
      key: 'Malphite',
      enName: 'Malphite',
      zhName: '熔岩巨兽',
      zhTitle: '熔岩巨兽',
      iconUrl: 'https://example.com/Malphite.png',
      tags: ['Tank', 'Mage'],
      aliases: ['malphite', '石头人'],
      roleRates: makeRates('TOP'),
    },
    516: {
      id: 516,
      key: 'Ornn',
      enName: 'Ornn',
      zhName: '山隐之焰',
      zhTitle: '山隐之焰',
      iconUrl: 'https://example.com/Ornn.png',
      tags: ['Tank', 'Fighter'],
      aliases: ['ornn', '奥恩'],
      roleRates: makeRates('TOP'),
    },
    86: {
      id: 86,
      key: 'Garen',
      enName: 'Garen',
      zhName: '盖伦',
      zhTitle: '盖伦',
      iconUrl: 'https://example.com/Garen.png',
      tags: ['Fighter', 'Tank'],
      aliases: ['garen', '盖伦'],
      roleRates: makeRates('TOP'),
    },
    // Pure AD ally jungler (e.g. Talon) to make 3 AD allies with Riven + Zed
    91: {
      id: 91,
      key: 'Talon',
      enName: 'Talon',
      zhName: '刀锋之影',
      zhTitle: '刀锋之影',
      iconUrl: 'https://example.com/Talon.png',
      tags: ['Assassin'],
      aliases: ['talon', '男刀'],
      roleRates: makeRates('JUNGLE'),
    },
  };

  return {
    ddVersion: '16.24.1',
    shortPatch: '16.24',
    generatedAt: '2026-12-30T00:00:00.000Z',
    region: 'NA',
    champions,
    botChampionIds: [222, 81, 119, 145, 115],
    supportChampionIds: [117, 111, 89],
    metaMovers: { rising: [{ id: 222, rankDelta: 3 }], falling: [] },
  };
}

describe('empiricalBayesDelta', () => {
  it('shrinks small sample sizes toward zero and keeps large samples close to raw delta', () => {
    const small = empiricalBayesDelta(15, 20, 0.5, 400);
    const large = empiricalBayesDelta(1500, 2000, 0.5, 400);
    expect(small.rawDelta).toBeCloseTo(0.25, 4);
    expect(small.smoothedDelta).toBeLessThan(0.02);
    expect(large.smoothedDelta).toBeGreaterThan(0.2);
  });

  it('handles zero games gracefully', () => {
    const zero = empiricalBayesDelta(0, 0, 0.52);
    expect(zero.games).toBe(0);
    expect(zero.winRate).toBe(0.52);
    expect(zero.smoothedDelta).toBe(0);
  });
});

describe('analyzeDraftQuant', () => {
  const patch = buildDeterministicPatch();

  it('filters out banned, picked/hovered, excluded champions, and APCs when includeApc is false', () => {
    const draft = makeDraft({
      bans: [119], // Draven banned
      myTeam: [
        makeSlot({ cellId: 0, assignedPosition: 'BOTTOM' }),
        makeSlot({ cellId: 1, championId: 81, assignedPosition: 'MIDDLE' }), // Ezreal hovered by ally
      ],
      theirTeam: [
        makeSlot({ cellId: 5, championId: 145 }), // Kai'Sa picked by enemy
      ],
    });

    const result = analyzeDraftQuant(draft, patch, {
      includeApc: false,
      excludedIds: [222], // Jinx excluded
    });

    const ids = result.candidates.map((c) => c.championId);
    expect(ids).not.toContain(119);
    expect(ids).not.toContain(81);
    expect(ids).not.toContain(145);
    expect(ids).not.toContain(222);
    expect(ids).not.toContain(115); // Ziggs APC excluded
  });

  it('boosts ally support synergy when empirical stats and lane style match', () => {
    const withLulu = analyzeDraftQuant(
      makeDraft({
        myTeam: [
          makeSlot({ cellId: 0, assignedPosition: 'BOTTOM' }),
          makeSlot({ cellId: 1, championId: 117, assignedPosition: 'UTILITY' }), // Lulu
        ],
      }),
      patch,
      { includeApc: true, excludedIds: [] },
    );

    const withNautilus = analyzeDraftQuant(
      makeDraft({
        myTeam: [
          makeSlot({ cellId: 0, assignedPosition: 'BOTTOM' }),
          makeSlot({ cellId: 1, championId: 111, assignedPosition: 'UTILITY' }), // Nautilus
        ],
      }),
      patch,
      { includeApc: true, excludedIds: [] },
    );

    const jinxLulu = withLulu.candidates.find((c) => c.championId === 222)!;
    const jinxNaut = withNautilus.candidates.find((c) => c.championId === 222)!;
    const kaisaNaut = withNautilus.candidates.find((c) => c.championId === 145)!;

    expect(jinxLulu.breakdown.synergy).toBeGreaterThan(jinxNaut.breakdown.synergy);
    expect(jinxLulu.synergyStats?.smoothedDelta).toBeGreaterThan(0);
    expect(kaisaNaut.breakdown.synergy).toBeGreaterThan(jinxNaut.breakdown.synergy);
    expect(jinxLulu.reasons.some((r) => r.text.includes('仙灵女巫'))).toBe(true);
  });

  it('adds full-AD warning and boosts AP / Hybrid picks when allies are all AD', () => {
    const draft = makeDraft({
      myTeam: [
        makeSlot({ cellId: 0, assignedPosition: 'BOTTOM' }),
        makeSlot({ cellId: 1, championId: 92, assignedPosition: 'TOP' }),    // Riven (AD)
        makeSlot({ cellId: 2, championId: 91, assignedPosition: 'JUNGLE' }), // Talon (AD)
        makeSlot({ cellId: 3, championId: 238, assignedPosition: 'MIDDLE' }), // Zed (AD)
      ],
    });

    const result = analyzeDraftQuant(draft, patch, { includeApc: true, excludedIds: [] });
    expect(result.teamDamageSummary.allyAdCount).toBe(3);
    expect(result.teamDamageSummary.allyApCount).toBe(0);
    expect(result.compWarnings.some((w) => w.includes('全 AD'))).toBe(true);

    const ziggs = result.candidates.find((c) => c.championId === 115)!; // AP
    const kaisa = result.candidates.find((c) => c.championId === 145)!; // HYBRID
    const jinx = result.candidates.find((c) => c.championId === 222)!;  // AD

    expect(ziggs.breakdown.comp).toBeGreaterThan(kaisa.breakdown.comp);
    expect(kaisa.breakdown.comp).toBeGreaterThan(jinx.breakdown.comp);
  });

  it('boosts self-peel champions and warns when facing high-dive enemy comp', () => {
    const draft = makeDraft({
      theirTeam: [
        makeSlot({ cellId: 5, championId: 54 }),  // Malphite (dive 3, tank 3, cc 3)
        makeSlot({ cellId: 6, championId: 254 }), // Vi (dive 3, cc 3)
        makeSlot({ cellId: 7, championId: 238 }), // Zed (dive 3)
      ],
    });

    const result = analyzeDraftQuant(draft, patch, { includeApc: true, excludedIds: [] });
    expect(result.teamDamageSummary.enemyDiveScore).toBeGreaterThanOrEqual(5);
    expect(result.compWarnings.some((w) => w.includes('突进'))).toBe(true);

    const ezreal = result.candidates.find((c) => c.championId === 81)!; // selfPeel 3
    const jinx = result.candidates.find((c) => c.championId === 222)!;  // selfPeel 0

    expect(ezreal.breakdown.comp).toBeGreaterThan(jinx.breakdown.comp);
    expect(ezreal.recommendedSpells).toContain('屏障');
    expect(jinx.recommendedSpells).toContain('净化'); // heavy hard CC + immobile hypercarry
  });

  it('switches dynamic weights between blind-pick and counter-pick modes', () => {
    const blind = analyzeDraftQuant(
      makeDraft({
        theirTeam: [makeSlot({ cellId: 5, championId: 54 })], // only Top revealed
      }),
      patch,
      { includeApc: true, excludedIds: [] },
    );

    expect(blind.isBlindPick).toBe(true);
    expect(blind.weights.lane).toBe(0);
    expect(blind.weights.blind).toBeGreaterThan(0.2);

    const counter = analyzeDraftQuant(
      makeDraft({
        theirTeam: [
          makeSlot({ cellId: 5, championId: 119 }), // Draven revealed (BOTTOM)
          makeSlot({ cellId: 6, championId: 111 }), // Nautilus revealed (UTILITY)
        ],
      }),
      patch,
      { includeApc: true, excludedIds: [] },
    );

    expect(counter.isBlindPick).toBe(false);
    expect(counter.weights.lane).toBeGreaterThan(0.3);
    expect(counter.weights.blind).toBeLessThan(0.1);
    expect(counter.enemyBotSlot?.championId).toBe(119);
    expect(counter.enemySupportSlot?.championId).toBe(111);

    const ezVsDraven = counter.candidates.find((c) => c.championId === 81)!;
    const jinxVsDraven = counter.candidates.find((c) => c.championId === 222)!;
    expect(ezVsDraven.vsAdcStats).toBeDefined();
    expect(ezVsDraven.breakdown.lane).toBeGreaterThan(jinxVsDraven.breakdown.lane);
  });

  it('generates targeted ban suggestions for hovered ADC, ally support, and meta threats', () => {
    const draft = makeDraft({
      turnState: 'MY_BAN',
      myTeam: [
        makeSlot({ cellId: 0, championId: 222, status: 'intent', assignedPosition: 'BOTTOM' }), // Jinx hover (countered by Draven 119)
        makeSlot({ cellId: 1, championId: 117, status: 'intent', assignedPosition: 'UTILITY' }), // Lulu hover (countered by Nautilus 111)
      ],
      bans: [89], // Leona already banned
    });

    const result = analyzeDraftQuant(draft, patch, { includeApc: true, excludedIds: [] });
    expect(result.banSuggestions.length).toBeGreaterThan(0);
    expect(result.banSuggestions.length).toBeLessThanOrEqual(3);
    expect(result.banSuggestions.map((b) => b.championId)).not.toContain(89);
    expect(result.banSuggestions[0].championId).toBe(119);
    expect(result.banSuggestions[0].reason).toContain('金克丝');
    expect(result.banSuggestions.some((b) => b.championId === 111)).toBe(true);
  });

  it('runs cleanly and quickly against real data/patch_latest.json', () => {
    const patchPath = path.resolve(process.cwd(), 'data', 'patch_latest.json');
    if (!fs.existsSync(patchPath)) return;
    const livePatch = JSON.parse(fs.readFileSync(patchPath, 'utf-8')) as PatchSnapshot;
    const byKey = new Map(Object.values(livePatch.champions).map((c) => [c.key, c.id]));

    const draft = makeDraft({
      myTeam: [
        makeSlot({ cellId: 0, assignedPosition: 'BOTTOM' }),
        makeSlot({ cellId: 1, championId: byKey.get('Lulu')!, assignedPosition: 'UTILITY' }),
        makeSlot({ cellId: 2, championId: byKey.get('Riven')!, assignedPosition: 'TOP' }),
        makeSlot({ cellId: 3, championId: byKey.get('Yone')!, assignedPosition: 'MIDDLE' }),
      ],
      theirTeam: [
        makeSlot({ cellId: 5, championId: byKey.get('Draven')! }),
        makeSlot({ cellId: 6, championId: byKey.get('Nautilus')! }),
        makeSlot({ cellId: 7, championId: byKey.get('Vi')! }),
      ],
      bans: [byKey.get('Caitlyn')!],
    });

    const result = analyzeDraftQuant(draft, livePatch, { includeApc: true, excludedIds: [] });
    expect(result.patch).toBe(livePatch.shortPatch);
    expect(result.candidates.length).toBe(12);
    expect(result.banSuggestions.length).toBe(3);
    expect(result.isBlindPick).toBe(false);
    expect(result.elapsedMs).toBeLessThan(500);
    expect(result.candidates[0].score).toBeGreaterThanOrEqual(result.candidates[11].score);
    expect(result.compWarnings.length).toBeGreaterThan(0);
  });
});

function buildFiveRolePatch(): PatchSnapshot {
  const champions: Record<number, PatchChampionInfo> = {
    // TOP
    516: {
      id: 516,
      key: 'Ornn',
      enName: 'Ornn',
      zhName: '山隐之焰',
      zhTitle: '山隐之焰',
      iconUrl: 'https://example.com/Ornn.png',
      tags: ['Tank', 'Fighter'],
      aliases: ['ornn', '奥恩'],
      roleRates: makeRates('TOP'),
      roleStats: {
        TOP: {
          play: 35000,
          winRate: 0.51,
          pickRate: 0.07,
          banRate: 0.02,
          tier: 1,
          rank: 5,
          rankPrevPatch: 7,
          rankDelta: 2,
          counters: {
            92: { play: 1500, win: 840 }, // 56% vs Riven
          },
          synergies: {
            254: { play: 1200, win: 636, position: 'JUNGLE' },
          },
          summonerSpells: [4, 12],
        },
      },
    },
    92: {
      id: 92,
      key: 'Riven',
      enName: 'Riven',
      zhName: '放逐之刃',
      zhTitle: '放逐之刃',
      iconUrl: 'https://example.com/Riven.png',
      tags: ['Fighter', 'Assassin'],
      aliases: ['riven', '锐雯'],
      roleRates: makeRates('TOP'),
      roleStats: {
        TOP: {
          play: 32000,
          winRate: 0.505,
          pickRate: 0.06,
          banRate: 0.04,
          tier: 2,
          rank: 12,
          rankPrevPatch: 12,
          rankDelta: 0,
          counters: {
            516: { play: 1500, win: 660 }, // 44% vs Ornn
          },
          synergies: {},
          summonerSpells: [4, 12],
        },
      },
    },
    54: {
      id: 54,
      key: 'Malphite',
      enName: 'Malphite',
      zhName: '熔岩巨兽',
      zhTitle: '熔岩巨兽',
      iconUrl: 'https://example.com/Malphite.png',
      tags: ['Tank', 'Mage'],
      aliases: ['malphite', '石头人'],
      roleRates: makeRates('TOP'),
      roleStats: {
        TOP: {
          play: 30000,
          winRate: 0.508,
          pickRate: 0.05,
          banRate: 0.06,
          tier: 2,
          rank: 10,
          rankPrevPatch: 11,
          rankDelta: 1,
          counters: {
            92: { play: 1200, win: 672 },
          },
          synergies: {},
          summonerSpells: [4, 12],
        },
      },
    },
    122: {
      id: 122,
      key: 'Darius',
      enName: 'Darius',
      zhName: '诺克萨斯之手',
      zhTitle: '诺克萨斯之手',
      iconUrl: 'https://example.com/Darius.png',
      tags: ['Fighter', 'Tank'],
      aliases: ['darius', '诺手'],
      roleRates: makeRates('TOP'),
      roleStats: {
        TOP: {
          play: 40000,
          winRate: 0.505,
          pickRate: 0.09,
          banRate: 0.22,
          tier: 2,
          rank: 9,
          rankPrevPatch: 9,
          rankDelta: 0,
          counters: {},
          synergies: {},
          summonerSpells: [4, 6],
        },
      },
    },
    // JUNGLE
    154: {
      id: 154,
      key: 'Zac',
      enName: 'Zac',
      zhName: '生化魔人',
      zhTitle: '生化魔人',
      iconUrl: 'https://example.com/Zac.png',
      tags: ['Tank', 'Fighter'],
      aliases: ['zac', '扎克'],
      roleRates: makeRates('JUNGLE'),
      roleStats: {
        JUNGLE: {
          play: 28000,
          winRate: 0.512,
          pickRate: 0.06,
          banRate: 0.05,
          tier: 1,
          rank: 4,
          rankPrevPatch: 6,
          rankDelta: 2,
          counters: {
            254: { play: 1000, win: 540 },
          },
          synergies: {},
          summonerSpells: [4, 11],
        },
      },
    },
    32: {
      id: 32,
      key: 'Amumu',
      enName: 'Amumu',
      zhName: '殇之木乃伊',
      zhTitle: '殇之木乃伊',
      iconUrl: 'https://example.com/Amumu.png',
      tags: ['Tank', 'Mage'],
      aliases: ['amumu', '阿木木'],
      roleRates: makeRates('JUNGLE'),
      roleStats: {
        JUNGLE: {
          play: 26000,
          winRate: 0.51,
          pickRate: 0.05,
          banRate: 0.03,
          tier: 2,
          rank: 8,
          rankPrevPatch: 8,
          rankDelta: 0,
          counters: {},
          synergies: {},
          summonerSpells: [11, 4],
        },
      },
    },
    254: {
      id: 254,
      key: 'Vi',
      enName: 'Vi',
      zhName: '皮城执法官',
      zhTitle: '皮城执法官',
      iconUrl: 'https://example.com/Vi.png',
      tags: ['Fighter', 'Assassin'],
      aliases: ['vi', '蔚'],
      roleRates: makeRates('JUNGLE'),
      roleStats: {
        JUNGLE: {
          play: 32000,
          winRate: 0.5,
          pickRate: 0.08,
          banRate: 0.04,
          tier: 2,
          rank: 14,
          rankPrevPatch: 14,
          rankDelta: 0,
          counters: {
            154: { play: 1000, win: 460 },
          },
          synergies: {},
          // Intentionally omit 11 (Smite) to verify JUNGLE always enforces 惩戒
          summonerSpells: [4, 14],
        },
      },
    },
    91: {
      id: 91,
      key: 'Talon',
      enName: 'Talon',
      zhName: '刀锋之影',
      zhTitle: '刀锋之影',
      iconUrl: 'https://example.com/Talon.png',
      tags: ['Assassin'],
      aliases: ['talon', '男刀'],
      roleRates: makeRates('JUNGLE'),
      roleStats: {
        JUNGLE: {
          play: 18000,
          winRate: 0.5,
          pickRate: 0.03,
          banRate: 0.02,
          tier: 2,
          rank: 16,
          rankPrevPatch: 16,
          rankDelta: 0,
          counters: {},
          synergies: {},
          summonerSpells: [],
        },
      },
    },
    // MIDDLE
    103: {
      id: 103,
      key: 'Ahri',
      enName: 'Ahri',
      zhName: '九尾妖狐',
      zhTitle: '九尾妖狐',
      iconUrl: 'https://example.com/Ahri.png',
      tags: ['Mage', 'Assassin'],
      aliases: ['ahri', '狐狸'],
      roleRates: makeRates('MIDDLE'),
      roleStats: {
        MIDDLE: {
          play: 42000,
          winRate: 0.51,
          pickRate: 0.11,
          banRate: 0.05,
          tier: 1,
          rank: 3,
          rankPrevPatch: 5,
          rankDelta: 2,
          counters: {
            238: { play: 1200, win: 636 },
          },
          synergies: {},
          summonerSpells: [4, 14],
        },
      },
    },
    238: {
      id: 238,
      key: 'Zed',
      enName: 'Zed',
      zhName: '影流之主',
      zhTitle: '影流之主',
      iconUrl: 'https://example.com/Zed.png',
      tags: ['Assassin'],
      aliases: ['zed', '劫'],
      roleRates: makeRates('MIDDLE'),
      roleStats: {
        MIDDLE: {
          play: 36000,
          winRate: 0.5,
          pickRate: 0.09,
          banRate: 0.25,
          tier: 2,
          rank: 10,
          rankPrevPatch: 10,
          rankDelta: 0,
          counters: {
            103: { play: 1200, win: 564 },
          },
          synergies: {},
          summonerSpells: [4, 14],
        },
      },
    },
    // BOTTOM
    222: {
      id: 222,
      key: 'Jinx',
      enName: 'Jinx',
      zhName: '金克丝',
      zhTitle: '暴走萝莉',
      iconUrl: 'https://example.com/Jinx.png',
      tags: ['Marksman'],
      aliases: ['jinx', '金克丝'],
      roleRates: makeRates('BOTTOM'),
      roleStats: {
        BOTTOM: {
          play: 50000,
          winRate: 0.51,
          pickRate: 0.12,
          banRate: 0.04,
          tier: 1,
          rank: 2,
          rankPrevPatch: 4,
          rankDelta: 2,
          isApc: false,
          counters: {},
          synergies: {
            117: { play: 3000, win: 1680, position: 'SUPPORT' },
            111: { play: 1200, win: 564, position: 'SUPPORT' },
            201: { play: 1200, win: 612, position: 'SUPPORT' },
          },
          summonerSpells: [4, 21],
        },
      },
    },
    // UTILITY
    117: {
      id: 117,
      key: 'Lulu',
      enName: 'Lulu',
      zhName: '仙灵女巫',
      zhTitle: '仙灵女巫',
      iconUrl: 'https://example.com/Lulu.png',
      tags: ['Support', 'Mage'],
      aliases: ['lulu', '露露'],
      roleRates: makeRates('UTILITY'),
      roleStats: {
        UTILITY: {
          play: 40000,
          winRate: 0.51,
          pickRate: 0.09,
          banRate: 0.12,
          tier: 1,
          rank: 2,
          rankPrevPatch: 3,
          rankDelta: 1,
          counters: {
            111: { play: 2000, win: 900 }, // 45% vs Nautilus
          },
          synergies: {
            222: { play: 3000, win: 1680, position: 'ADC' }, // 56% w/ Jinx
          },
          summonerSpells: [4, 14],
        },
      },
    },
    111: {
      id: 111,
      key: 'Nautilus',
      enName: 'Nautilus',
      zhName: '深海泰坦',
      zhTitle: '深海泰坦',
      iconUrl: 'https://example.com/Nautilus.png',
      tags: ['Tank', 'Support'],
      aliases: ['nautilus', '泰坦'],
      roleRates: makeRates('UTILITY'),
      roleStats: {
        UTILITY: {
          play: 42000,
          winRate: 0.5,
          pickRate: 0.1,
          banRate: 0.14,
          tier: 2,
          rank: 5,
          rankPrevPatch: 5,
          rankDelta: 0,
          counters: {
            117: { play: 2000, win: 1100 },
            201: { play: 2000, win: 880 },
          },
          synergies: {
            222: { play: 1200, win: 564, position: 'ADC' }, // 47% w/ Jinx
          },
          summonerSpells: [4, 14],
        },
      },
    },
    201: {
      id: 201,
      key: 'Braum',
      enName: 'Braum',
      zhName: '弗雷尔卓德之心',
      zhTitle: '弗雷尔卓德之心',
      iconUrl: 'https://example.com/Braum.png',
      tags: ['Support', 'Tank'],
      aliases: ['braum', '布隆'],
      roleRates: makeRates('UTILITY'),
      roleStats: {
        UTILITY: {
          play: 28000,
          winRate: 0.508,
          pickRate: 0.06,
          banRate: 0.03,
          tier: 1,
          rank: 4,
          rankPrevPatch: 6,
          rankDelta: 2,
          counters: {
            111: { play: 2000, win: 1120 }, // 56% vs Nautilus
          },
          synergies: {
            222: { play: 1200, win: 612, position: 'ADC' },
          },
          summonerSpells: [4, 14],
        },
      },
    },
  };

  return {
    ddVersion: '16.24.1',
    shortPatch: '16.24',
    generatedAt: '2026-12-30T00:00:00.000Z',
    region: 'NA',
    champions,
    roleChampionIds: {
      TOP: [516, 92, 54, 122],
      JUNGLE: [154, 32, 254, 91],
      MIDDLE: [103, 238],
      BOTTOM: [222],
      UTILITY: [117, 111, 201],
    },
    botChampionIds: [222],
    supportChampionIds: [117, 111, 201],
    metaMovers: { rising: [], falling: [] },
  };
}

describe('analyzeDraftQuant 5-role adaptive', () => {
  const patch = buildFiveRolePatch();

  it('TOP: switches between blind safety, enemy Top counter-pick, and AP/frontline fill', () => {
    const blind = analyzeDraftQuant(
      makeDraft({
        myTeam: [makeSlot({ cellId: 0, assignedPosition: 'TOP' })],
        theirTeam: [makeSlot({ cellId: 5, championId: 238 })], // only enemy Mid revealed
      }),
      patch,
      { includeApc: true, excludedIds: [] },
    );

    expect(blind.myRole).toBe('TOP');
    expect(blind.myRoleSource).toBe('lcu');
    expect(blind.isBlindPick).toBe(true);
    expect(blind.weights.lane).toBe(0);
    expect(blind.weights.blind).toBeGreaterThan(0.3);
    const ornnBlind = blind.candidates.find((c) => c.championId === 516)!;
    const malphBlind = blind.candidates.find((c) => c.championId === 54)!;
    expect(ornnBlind.breakdown.blind).toBeGreaterThan(malphBlind.breakdown.blind);

    const counter = analyzeDraftQuant(
      makeDraft({
        myTeam: [
          makeSlot({ cellId: 0, assignedPosition: 'TOP' }),
          makeSlot({ cellId: 1, championId: 91, assignedPosition: 'JUNGLE' }),  // Talon AD
          makeSlot({ cellId: 2, championId: 238, assignedPosition: 'MIDDLE' }), // Zed AD
          makeSlot({ cellId: 3, championId: 222, assignedPosition: 'BOTTOM' }), // Jinx AD
        ],
        theirTeam: [makeSlot({ cellId: 5, championId: 92 })], // enemy Riven TOP
      }),
      patch,
      { includeApc: true, excludedIds: [] },
    );

    expect(counter.isBlindPick).toBe(false);
    expect(counter.enemyLaneSlot?.championId).toBe(92);
    expect(counter.weights.lane).toBeGreaterThan(0.35);
    expect(counter.compWarnings.some((w) => w.includes('AP'))).toBe(true);
    expect(counter.compWarnings.some((w) => w.includes('前排'))).toBe(true);

    const ornn = counter.candidates.find((c) => c.championId === 516)!;
    const darius = counter.candidates.find((c) => c.championId === 122)!;
    expect(ornn.vsLaneStats?.smoothedDelta).toBeGreaterThan(0);
    expect(ornn.breakdown.lane).toBeGreaterThan(darius.breakdown.lane);
    expect(ornn.breakdown.comp).toBeGreaterThan(darius.breakdown.comp);
    expect(ornn.reasons.some((r) => r.text.includes('AP'))).toBe(true);
    expect(ornn.reasons.some((r) => r.text.includes('前排'))).toBe(true);
  });

  it('JUNGLE: always includes 惩戒 in recommendedSpells and boosts AP/frontline fill', () => {
    const result = analyzeDraftQuant(
      makeDraft({
        myTeam: [
          makeSlot({ cellId: 0, assignedPosition: 'JUNGLE' }),
          makeSlot({ cellId: 1, championId: 92, assignedPosition: 'TOP' }),    // Riven AD
          makeSlot({ cellId: 2, championId: 238, assignedPosition: 'MIDDLE' }), // Zed AD
          makeSlot({ cellId: 3, championId: 222, assignedPosition: 'BOTTOM' }), // Jinx AD
        ],
      }),
      patch,
      { includeApc: true, excludedIds: [] },
    );

    expect(result.myRole).toBe('JUNGLE');
    expect(result.candidates.length).toBeGreaterThanOrEqual(4);
    for (const c of result.candidates) {
      expect(c.recommendedSpells).toContain('惩戒');
    }

    const zac = result.candidates.find((c) => c.championId === 154)!;
    const amumu = result.candidates.find((c) => c.championId === 32)!;
    const vi = result.candidates.find((c) => c.championId === 254)!;
    expect(zac.breakdown.comp).toBeGreaterThan(vi.breakdown.comp);
    expect(amumu.breakdown.comp).toBeGreaterThan(vi.breakdown.comp);
    expect(result.compWarnings.some((w) => w.includes('AP'))).toBe(true);
    expect(result.compWarnings.some((w) => w.includes('前排'))).toBe(true);
  });

  it('MIDDLE: boosts AP candidates when allies are full AD', () => {
    const result = analyzeDraftQuant(
      makeDraft({
        myTeam: [
          makeSlot({ cellId: 0, assignedPosition: 'MIDDLE' }),
          makeSlot({ cellId: 1, championId: 92, assignedPosition: 'TOP' }),    // Riven AD
          makeSlot({ cellId: 2, championId: 91, assignedPosition: 'JUNGLE' }), // Talon AD
          makeSlot({ cellId: 3, championId: 222, assignedPosition: 'BOTTOM' }), // Jinx AD
        ],
      }),
      patch,
      { includeApc: true, excludedIds: [] },
    );

    expect(result.myRole).toBe('MIDDLE');
    expect(result.compWarnings.some((w) => w.includes('AP'))).toBe(true);
    const ahri = result.candidates.find((c) => c.championId === 103)!;
    const zed = result.candidates.find((c) => c.championId === 238)!;
    expect(ahri.breakdown.comp).toBeGreaterThan(zed.breakdown.comp);
    expect(ahri.reasons.some((r) => r.text.includes('AP'))).toBe(true);
  });

  it('UTILITY: scores ally ADC synergy and enemy support matchup', () => {
    const result = analyzeDraftQuant(
      makeDraft({
        myTeam: [
          makeSlot({ cellId: 0, assignedPosition: 'UTILITY' }),
          makeSlot({ cellId: 1, championId: 222, assignedPosition: 'BOTTOM' }), // Jinx ADC
        ],
        theirTeam: [
          makeSlot({ cellId: 5, championId: 111 }), // enemy Nautilus SUP
        ],
      }),
      patch,
      { includeApc: true, excludedIds: [] },
    );

    expect(result.myRole).toBe('UTILITY');
    expect(result.isBlindPick).toBe(false);
    expect(result.primaryPartnerSlot?.championId).toBe(222);
    expect(result.enemySupportSlot?.championId).toBe(111);

    const lulu = result.candidates.find((c) => c.championId === 117)!;
    const braum = result.candidates.find((c) => c.championId === 201)!;
    expect(lulu.synergyStats?.smoothedDelta).toBeGreaterThan(0);
    expect(lulu.breakdown.synergy).toBeGreaterThan(braum.breakdown.synergy);
    expect(braum.vsLaneStats?.smoothedDelta).toBeGreaterThan(0);
    expect(braum.breakdown.lane).toBeGreaterThan(lulu.breakdown.lane);
  });

  it('roleOverride forces target role and returns myRoleSource: manual', () => {
    const result = analyzeDraftQuant(
      makeDraft({
        myTeam: [makeSlot({ cellId: 0, assignedPosition: 'BOTTOM' })],
      }),
      patch,
      { includeApc: true, excludedIds: [], roleOverride: 'TOP' },
    );

    expect(result.myRole).toBe('TOP');
    expect(result.myRoleSource).toBe('manual');
    expect(result.candidates.every((c) => c.role === 'TOP')).toBe(true);
  });
});
