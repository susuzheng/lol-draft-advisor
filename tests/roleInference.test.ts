import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { getAllySupportSlot, inferEnemyRoles } from '../src/shared/roleInference';
import { DraftSlot, PatchChampionInfo, PatchSnapshot, Role } from '../src/shared/types';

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
    manualChampionOverride: overrides.manualChampionOverride,
  };
}

function makeChamp(
  id: number,
  key: string,
  enName: string,
  zhName: string,
  roleRates: Record<Role, number>,
  tags: string[] = [],
  extra: Partial<PatchChampionInfo> = {},
): PatchChampionInfo {
  return {
    id,
    key,
    enName,
    zhName,
    zhTitle: zhName,
    iconUrl: `https://example.com/${key}.png`,
    tags,
    aliases: [key.toLowerCase(), enName.toLowerCase(), zhName],
    roleRates,
    ...extra,
  };
}

function buildFixturePatch(): PatchSnapshot {
  const champions: Record<number, PatchChampionInfo> = {
    // Clear single-role champions
    86: makeChamp(86, 'Garen', 'Garen', '盖伦', { TOP: 92, JUNGLE: 2, MIDDLE: 5, BOTTOM: 0, UTILITY: 1 }, ['Fighter', 'Tank']),
    64: makeChamp(64, 'LeeSin', 'Lee Sin', '盲僧', { TOP: 3, JUNGLE: 94, MIDDLE: 2, BOTTOM: 0, UTILITY: 1 }, ['Fighter', 'Assassin']),
    103: makeChamp(103, 'Ahri', 'Ahri', '阿狸', { TOP: 1, JUNGLE: 0, MIDDLE: 96, BOTTOM: 0, UTILITY: 3 }, ['Mage', 'Assassin']),
    222: makeChamp(222, 'Jinx', 'Jinx', '金克丝', { TOP: 0, JUNGLE: 0, MIDDLE: 0, BOTTOM: 98, UTILITY: 2 }, ['Marksman']),
    111: makeChamp(111, 'Nautilus', 'Nautilus', '深海泰坦', { TOP: 4, JUNGLE: 2, MIDDLE: 1, BOTTOM: 0, UTILITY: 93 }, ['Tank', 'Support']),
    117: makeChamp(117, 'Lulu', 'Lulu', '仙灵女巫', { TOP: 2, JUNGLE: 0, MIDDLE: 2, BOTTOM: 0, UTILITY: 96 }, ['Support', 'Mage']),
    267: makeChamp(267, 'Nami', 'Nami', '唤潮鲛姬', { TOP: 0, JUNGLE: 0, MIDDLE: 0, BOTTOM: 0, UTILITY: 100 }, ['Support', 'Mage']),
    // Flex picks
    99: makeChamp(99, 'Lux', 'Lux', '光辉女郎', { TOP: 0, JUNGLE: 0, MIDDLE: 44, BOTTOM: 6, UTILITY: 50 }, ['Mage', 'Support']),
    115: makeChamp(115, 'Ziggs', 'Ziggs', '爆破鬼才', { TOP: 0, JUNGLE: 0, MIDDLE: 52, BOTTOM: 47, UTILITY: 1 }, ['Mage']),
    80: makeChamp(80, 'Pantheon', 'Pantheon', '不屈之枪', { TOP: 32, JUNGLE: 26, MIDDLE: 10, BOTTOM: 0, UTILITY: 32 }, ['Fighter', 'Assassin']),
    // Unrated fallback champion
    999: makeChamp(999, 'NewAdc', 'New Adc', '新射手', { TOP: 0, JUNGLE: 0, MIDDLE: 0, BOTTOM: 0, UTILITY: 0 }, ['Marksman']),
  };

  return {
    ddVersion: '16.24.1',
    shortPatch: '16.24',
    generatedAt: '2026-12-30T00:00:00.000Z',
    region: 'NA',
    champions,
    botChampionIds: [222, 115, 999],
    supportChampionIds: [111, 117, 267, 99, 80],
    metaMovers: { rising: [], falling: [] },
  };
}

describe('inferEnemyRoles', () => {
  const patch = buildFixturePatch();

  it('infers a standard 5-role enemy composition accurately without flex flags', () => {
    const enemies: DraftSlot[] = [
      makeSlot({ cellId: 5, championId: 86 }),  // Garen
      makeSlot({ cellId: 6, championId: 64 }),  // Lee Sin
      makeSlot({ cellId: 7, championId: 103 }), // Ahri
      makeSlot({ cellId: 8, championId: 222 }), // Jinx
      makeSlot({ cellId: 9, championId: 111 }), // Nautilus
    ];

    const result = inferEnemyRoles(enemies, patch);
    expect(result.map((s) => s.inferredRole)).toEqual(['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY']);
    for (const slot of result) {
      expect(slot.roleConfidence).toBeGreaterThan(0.9);
      expect(slot.isFlex).toBe(false);
    }
    // Original input array must not be mutated
    expect(enemies[0].inferredRole).toBeUndefined();
  });

  it('handles empty / unrevealed slots gracefully', () => {
    const enemies: DraftSlot[] = [
      makeSlot({ cellId: 5 }),
      makeSlot({ cellId: 6, championId: 64 }),
      makeSlot({ cellId: 7 }),
      makeSlot({ cellId: 8, championId: 222 }),
      makeSlot({ cellId: 9 }),
    ];

    const result = inferEnemyRoles(enemies, patch);
    expect(result[0].inferredRole).toBeUndefined();
    expect(result[1].inferredRole).toBe('JUNGLE');
    expect(result[2].inferredRole).toBeUndefined();
    expect(result[3].inferredRole).toBe('BOTTOM');
    expect(result[4].inferredRole).toBeUndefined();
  });

  it('marks flex picks (Lux / Ziggs / Pantheon) as flex and assigns distinct roles jointly', () => {
    const soloLux = inferEnemyRoles([makeSlot({ cellId: 5, championId: 99 })], patch);
    expect(soloLux[0].inferredRole).toBe('UTILITY');
    expect(soloLux[0].isFlex).toBe(true);
    expect(soloLux[0].roleConfidence).toBeLessThan(0.85);

    const flexTrio = inferEnemyRoles(
      [
        makeSlot({ cellId: 5, championId: 99 }),  // Lux (MID / SUP)
        makeSlot({ cellId: 6, championId: 115 }), // Ziggs (MID / BOT)
        makeSlot({ cellId: 7, championId: 80 }),  // Pantheon (TOP / JNG / SUP)
      ],
      patch,
    );

    const assignedRoles = flexTrio.map((s) => s.inferredRole);
    expect(new Set(assignedRoles).size).toBe(3);
    expect(flexTrio.some((s) => s.isFlex)).toBe(true);

    // Adding pure Mid Ahri should push Ziggs to BOTTOM and Lux to UTILITY
    const withAhri = inferEnemyRoles(
      [
        makeSlot({ cellId: 5, championId: 103 }), // Ahri (MID)
        makeSlot({ cellId: 6, championId: 115 }), // Ziggs (MID / BOT)
        makeSlot({ cellId: 7, championId: 99 }),  // Lux (MID / SUP)
        makeSlot({ cellId: 8, championId: 80 }),  // Pantheon (TOP / JNG / SUP)
      ],
      patch,
    );
    expect(withAhri[0].inferredRole).toBe('MIDDLE');
    expect(withAhri[1].inferredRole).toBe('BOTTOM');
    expect(withAhri[2].inferredRole).toBe('UTILITY');
    expect(['TOP', 'JUNGLE']).toContain(withAhri[3].inferredRole);
  });

  it('respects manualRoleOverride and reassigns remaining roles around locked slot', () => {
    const enemies: DraftSlot[] = [
      makeSlot({ cellId: 5, championId: 99, manualRoleOverride: 'BOTTOM' }), // force Lux ADC
      makeSlot({ cellId: 6, championId: 115 }), // Ziggs must move off BOTTOM -> MIDDLE
      makeSlot({ cellId: 7, championId: 80 }),  // Pantheon takes SUP/TOP/JNG
    ];

    const result = inferEnemyRoles(enemies, patch);
    expect(result[0].inferredRole).toBe('BOTTOM');
    expect(result[0].roleConfidence).toBe(1);
    expect(result[0].isFlex).toBe(false);
    expect(result[1].inferredRole).toBe('MIDDLE');
    expect(result[2].inferredRole).not.toBe('BOTTOM');
    expect(result[2].inferredRole).not.toBe('MIDDLE');
  });

  it('works cleanly with real data/patch_latest.json flex trio', () => {
    const patchPath = path.resolve(process.cwd(), 'data', 'patch_latest.json');
    if (!fs.existsSync(patchPath)) return;
    const livePatch = JSON.parse(fs.readFileSync(patchPath, 'utf-8')) as PatchSnapshot;
    const byKey = new Map(Object.values(livePatch.champions).map((c) => [c.key, c.id]));

    const lux = byKey.get('Lux')!;
    const ziggs = byKey.get('Ziggs')!;
    const pantheon = byKey.get('Pantheon')!;
    const ahri = byKey.get('Ahri')!;

    const result = inferEnemyRoles(
      [
        makeSlot({ cellId: 5, championId: lux }),
        makeSlot({ cellId: 6, championId: ziggs }),
        makeSlot({ cellId: 7, championId: pantheon }),
        makeSlot({ cellId: 8, championId: ahri }),
      ],
      livePatch,
    );

    const roles = result.map((s) => s.inferredRole);
    expect(new Set(roles).size).toBe(4);
    expect(result.find((s) => s.championId === ziggs)?.inferredRole).toBe('BOTTOM');
    expect(result.find((s) => s.championId === ahri)?.inferredRole).toBe('MIDDLE');
  });
});

describe('getAllySupportSlot', () => {
  const patch = buildFixturePatch();

  it('prefers official LCU assignedPosition UTILITY over roleRate heuristic', () => {
    const myTeam: DraftSlot[] = [
      makeSlot({ cellId: 0, championId: 222, assignedPosition: 'BOTTOM' }),
      makeSlot({ cellId: 1, championId: 86, assignedPosition: 'TOP' }),
      makeSlot({ cellId: 2, championId: 117, assignedPosition: 'MIDDLE' }), // Lulu mid
      makeSlot({ cellId: 3, championId: 99, assignedPosition: 'UTILITY' }), // Lux assigned support
      makeSlot({ cellId: 4, championId: 64, assignedPosition: 'JUNGLE' }),
    ];

    const sup = getAllySupportSlot(myTeam, 0, patch);
    expect(sup?.cellId).toBe(3);
    expect(sup?.championId).toBe(99);
  });

  it('prioritizes manualRoleOverride UTILITY above assignedPosition', () => {
    const myTeam: DraftSlot[] = [
      makeSlot({ cellId: 0, championId: 222, assignedPosition: 'BOTTOM' }),
      makeSlot({ cellId: 1, championId: 267, assignedPosition: 'UTILITY' }),
      makeSlot({ cellId: 2, championId: 117, assignedPosition: 'TOP', manualRoleOverride: 'UTILITY' }),
    ];

    const sup = getAllySupportSlot(myTeam, 0, patch);
    expect(sup?.cellId).toBe(2);
    expect(sup?.championId).toBe(117);
  });

  it('falls back to highest UTILITY roleRate ally when assignedPosition is absent', () => {
    const myTeam: DraftSlot[] = [
      makeSlot({ cellId: 0, championId: 222 }), // local player
      makeSlot({ cellId: 1, championId: 86 }),  // Garen
      makeSlot({ cellId: 2, championId: 267 }), // Nami (100% UTILITY)
      makeSlot({ cellId: 3, championId: 103 }), // Ahri
    ];

    const sup = getAllySupportSlot(myTeam, 0, patch);
    expect(sup?.cellId).toBe(2);
    expect(sup?.championId).toBe(267);
  });

  it('ignores local player and returns null when no likely support exists', () => {
    const myTeam: DraftSlot[] = [
      makeSlot({ cellId: 0, championId: 267 }), // local player is Nami
      makeSlot({ cellId: 1, championId: 86 }),  // Garen
      makeSlot({ cellId: 2, championId: 64 }),  // Lee Sin
    ];

    expect(getAllySupportSlot(myTeam, 0, patch)).toBeNull();
    expect(getAllySupportSlot([makeSlot({ cellId: 0, championId: 222 })], 0, patch)).toBeNull();
  });
});
