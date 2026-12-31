import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  FinalizedCompContext,
  GamePlanResult,
  LiveGameSnapshot,
  PostGameBundle,
} from '../src/shared/coachTypes';
import type {
  DraftSlot,
  DraftState,
  PatchChampionInfo,
  PatchSnapshot,
  QuantAnalysisResult,
  RankedCandidate,
  Role,
} from '../src/shared/types';
import {
  buildGamePlanPrompt,
  buildMatchCoachHeaderPrompt,
  buildPostGameDebriefPrompt,
} from '../src/main/coachPrompts';
import { buildGroundedPrompt } from '../src/main/llmProviders';
import {
  MAX_PLAYBOOK_CHARS,
  PLAYBOOK_HEADER,
  formatUserPlaybookBlock,
  loadUserPlaybook,
  sanitizeUserPlaybook,
  watchUserPlaybook,
} from '../src/main/userPlaybook';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lol-advisor-playbook-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeRoleRates(primary: Role): Record<Role, number> {
  return {
    TOP: primary === 'TOP' ? 90 : 2.5,
    JUNGLE: primary === 'JUNGLE' ? 90 : 2.5,
    MIDDLE: primary === 'MIDDLE' ? 90 : 2.5,
    BOTTOM: primary === 'BOTTOM' ? 90 : 2.5,
    UTILITY: primary === 'UTILITY' ? 90 : 2.5,
  };
}

function makeChamp(id: number, key: string, zhName: string, role: Role, tags: string[]): PatchChampionInfo {
  return {
    id,
    key,
    enName: key,
    zhName,
    zhTitle: zhName,
    iconUrl: `https://example.com/${key}.png`,
    tags,
    aliases: [key.toLowerCase(), zhName],
    roleRates: makeRoleRates(role),
    aramStats: {
      play: 12000,
      winRate: 0.51,
      pickRate: 0.05,
      tier: 2,
      rank: 20,
      rankPrevPatch: 22,
      rankDelta: 2,
      kda: 3.3,
    },
    arenaStats: {
      play: 6000,
      winRate: 0.52,
      firstPlaceRate: 0.16,
      avgPlace: 4.1,
      pickRate: 0.04,
      banRate: 0.02,
      tier: 2,
      rank: 15,
      synergies: {},
    },
  };
}

function makeFixturePatch(): PatchSnapshot {
  return {
    ddVersion: '16.24.1',
    shortPatch: '16.24',
    region: 'na',
    updatedAt: '2026-12-30T00:00:00Z',
    champions: {
      222: makeChamp(222, 'Jinx', '暴走萝莉', 'BOTTOM', ['Marksman']),
      145: makeChamp(145, 'Kaisa', '虚空之女', 'BOTTOM', ['Marksman']),
      111: makeChamp(111, 'Nautilus', '深海泰坦', 'UTILITY', ['Tank', 'Support']),
      53: makeChamp(53, 'Blitzcrank', '蒸汽机器人', 'UTILITY', ['Tank', 'Support']),
    },
    botChampionIds: [222, 145],
    supportChampionIds: [111, 53],
    roleChampionIds: {
      TOP: [],
      JUNGLE: [],
      MIDDLE: [],
      BOTTOM: [222, 145],
      UTILITY: [111, 53],
    },
    botStats: {},
    supportStats: {},
    roleStats: { TOP: {}, JUNGLE: {}, MIDDLE: {}, BOTTOM: {}, UTILITY: {} },
  } as PatchSnapshot;
}

function makeSlot(cellId: number, champId: number, role?: Role): DraftSlot {
  return {
    cellId,
    championId: champId,
    intentId: 0,
    effectiveChampionId: champId,
    status: champId > 0 ? 'locked' : 'empty',
    assignedPosition: role,
  };
}

function makeCandidate(champId: number, key: string, zhName: string): RankedCandidate {
  return {
    championId: champId,
    key,
    enName: key,
    zhName,
    iconUrl: `https://example.com/${key}.png`,
    score: 88,
    tier: 1,
    rank: 3,
    rankDelta: 1,
    patchWinRate: 0.525,
    patchPickRate: 0.08,
    damageType: 'AD',
    laneStyle: 'hyper',
    isApc: false,
    recommendedSpells: ['Flash', 'Barrier'],
    reasons: [{ tag: 'tier', text: '版本强势' }],
    scoreBreakdown: {
      patchTier: 20,
      synergy: 10,
      vsLane: 10,
      vsSup: 5,
      teamComp: 5,
    },
    poolSource: 'bench',
    compFillScore: 12,
    arenaFirstPlaceRate: 0.17,
    arenaAvgPlace: 4.0,
  } as RankedCandidate;
}

function makeDraftAndQuant(gameMode: 'sr-draft' | 'aram-mayhem' | 'arena') {
  const draft: DraftState = {
    active: true,
    phase: 'PLANNING',
    gameMode,
    turnState: 'ALLY_TURN',
    localPlayerCellId: 0,
    localAssignedPosition: 'BOTTOM',
    myTeam: [makeSlot(0, 222, 'BOTTOM'), makeSlot(1, 111, 'UTILITY')],
    theirTeam: [makeSlot(5, 53, 'UTILITY')],
    bans: [],
    benchChampionIds: [145],
    timeLeftSec: 25,
    isUserTurn: true,
  } as DraftState;

  const quant: QuantAnalysisResult = {
    gameMode,
    myRole: 'BOTTOM',
    primaryPartnerRole: 'UTILITY',
    primaryPartnerSlot: makeSlot(1, 111, 'UTILITY'),
    currentChampionId: 222,
    isBlindPick: true,
    inferredEnemies: [
      {
        ...makeSlot(5, 53, 'UTILITY'),
        inferredRole: 'UTILITY',
        isFlex: false,
        roleConfidence: 0.95,
      },
    ],
    candidates: [makeCandidate(222, 'Jinx', '暴走萝莉'), makeCandidate(145, 'Kaisa', '虚空之女')],
    compWarnings: [],
    teamDamageSummary: {
      allyAdCount: 1,
      allyApCount: 0,
      allyPeelScore: 2,
      enemyTankScore: 2,
      enemyDiveScore: 1,
      enemyPickCcScore: 3,
    },
  } as QuantAnalysisResult;

  return { draft, quant };
}

describe('userPlaybook', () => {
  it('sanitizes BOM, CRLF, empty HTML comments, and enforces char cap', () => {
    const raw = `\uFEFF<!-- 注释头 -->\r\n- 遇到机器人选卡莎\r\n\r\n\r\n<!--\n多行注释\n-->\r\n- 逆风别抢大龙  \r\n`;
    expect(sanitizeUserPlaybook(raw)).toBe('- 遇到机器人选卡莎\n\n- 逆风别抢大龙');

    const longText = '规'.repeat(MAX_PLAYBOOK_CHARS + 300);
    expect(sanitizeUserPlaybook(longText).length).toBe(MAX_PLAYBOOK_CHARS);
    expect(sanitizeUserPlaybook('<!-- only comment -->\n   ')).toBe('');
  });

  it('formats non-empty playbook block with header and returns empty for blank', () => {
    expect(formatUserPlaybookBlock('')).toBe('');
    expect(formatUserPlaybookBlock('<!-- empty -->')).toBe('');
    const block = formatUserPlaybookBlock('- 喜欢位移AD');
    expect(block).toContain(PLAYBOOK_HEADER);
    expect(block).toContain('- 喜欢位移AD');
  });

  it('loads missing file as empty and strips BOM on read', () => {
    const dir = makeTempDir();
    const missingPath = path.join(dir, 'does-not-exist.md');
    expect(loadUserPlaybook(missingPath)).toBe('');

    const pbPath = path.join(dir, 'user_playbook.md');
    fs.writeFileSync(pbPath, '\uFEFF- 测试偏好：多玩 EZ\r\n', 'utf8');
    expect(loadUserPlaybook(pbPath)).toBe('- 测试偏好：多玩 EZ');
  });

  it('watches external edits with debounce and skips unchanged content', async () => {
    const dir = makeTempDir();
    const pbPath = path.join(dir, 'user_playbook.md');
    fs.writeFileSync(pbPath, '- 初始规则\n', 'utf8');

    const seen: string[] = [];
    const dispose = watchUserPlaybook((next) => {
      seen.push(next);
    }, pbPath);

    try {
      await new Promise((r) => setTimeout(r, 80));
      // Same sanitized value (comment + CRLF) should not fire
      fs.writeFileSync(pbPath, '\uFEFF<!-- noop -->\r\n- 初始规则\r\n', 'utf8');
      await new Promise((r) => setTimeout(r, 320));
      expect(seen).toHaveLength(0);

      // Actual change should fire once
      fs.writeFileSync(pbPath, '- 初始规则\n- 新加规则：先手稳健\n', 'utf8');
      await new Promise<void>((resolve, reject) => {
        const start = Date.now();
        const poll = setInterval(() => {
          if (seen.length > 0) {
            clearInterval(poll);
            resolve();
          } else if (Date.now() - start > 3000) {
            clearInterval(poll);
            reject(new Error('watchUserPlaybook did not fire within 3s'));
          }
        }, 50);
      });
      expect(seen[0]).toContain('新加规则：先手稳健');
    } finally {
      dispose();
    }
  });
});

describe('playbook prompt injection', () => {
  const note = '- 遇到机器人优先选带位移下路';
  const patch = makeFixturePatch();

  it('injects playbook before candidate pool in all 3 draft modes and omits when blank', () => {
    for (const mode of ['sr-draft', 'aram-mayhem', 'arena'] as const) {
      const { draft, quant } = makeDraftAndQuant(mode);
      const withoutPb = buildGroundedPrompt(draft, quant, patch, { compact: true });
      expect(withoutPb).not.toContain(PLAYBOOK_HEADER);

      const withPb = buildGroundedPrompt(draft, quant, patch, {
        compact: true,
        userPlaybook: note,
      });
      const pbIdx = withPb.indexOf(PLAYBOOK_HEADER);
      const poolIdx = withPb.search(/【(合法候选池|Top \d+ 合法候选英雄)/);
      expect(pbIdx).toBeGreaterThan(-1);
      expect(poolIdx).toBeGreaterThan(pbIdx);
      expect(withPb).toContain(note);
    }
  });

  it('injects playbook into K1 gameplan, K2-K6 header, and K7 debrief prompts', () => {
    const comp: FinalizedCompContext = {
      matchId: 'm1',
      gameMode: 'sr-draft',
      myChampionId: 222,
      myChampionZh: '暴走萝莉',
      myRole: 'BOTTOM',
      allies: [{ championId: 222, zhName: '暴走萝莉', enName: 'Jinx', role: 'BOTTOM', isMe: true }],
      enemies: [{ championId: 53, zhName: '蒸汽机器人', enName: 'Blitzcrank', role: 'UTILITY', isMe: false }],
    };
    const plan: GamePlanResult = {
      winCondition: '团战收割',
      lanePlan: '稳健补刀',
      watchOut: '机器人钩子',
      buildDeviation: '',
      voiceScript: '小心钩子',
      model: 'test',
      generatedAt: Date.now(),
    };
    const snap: LiveGameSnapshot = {
      gameTime: 180,
      gameMode: 'CLASSIC',
      mapTerrain: 'Default',
      myRiotId: 'Me#NA1',
      myTeam: 'ORDER',
      activeCurrentGold: 900,
      allyCombatGold: 1500,
      enemyCombatGold: 1500,
      combatGoldDiff: 0,
      allPlayers: [],
      events: [],
    };
    const bundle: PostGameBundle = {
      matchId: 'm1',
      gameMode: 'sr-draft',
      win: true,
      durationSec: 1500,
      myChampionId: 222,
      myChampionZh: '暴走萝莉',
      participants: [],
      timelineFrames: [],
      timelineEvents: [],
    };

    const gpWithout = buildGamePlanPrompt(comp, null);
    const gpWith = buildGamePlanPrompt(comp, null, note);
    expect(gpWithout).not.toContain(PLAYBOOK_HEADER);
    expect(gpWith).toContain(PLAYBOOK_HEADER);
    expect(gpWith).toContain(note);

    const mhWithout = buildMatchCoachHeaderPrompt(comp, plan, snap);
    const mhWith = buildMatchCoachHeaderPrompt(comp, plan, snap, note);
    expect(mhWithout).not.toContain(PLAYBOOK_HEADER);
    expect(mhWith).toContain(PLAYBOOK_HEADER);
    expect(mhWith).toContain(note);

    const pgWithout = buildPostGameDebriefPrompt(bundle, plan, []);
    const pgWith = buildPostGameDebriefPrompt(bundle, plan, [], note);
    expect(pgWithout).not.toContain(PLAYBOOK_HEADER);
    expect(pgWith).toContain(PLAYBOOK_HEADER);
    expect(pgWith).toContain(note);
  });
});
