import { describe, expect, it } from 'vitest';
import { buildGroundedPrompt, parseLlmResponse } from '../src/main/llmProviders';
import { computeTurnUsageDelta } from '../src/main/agyStreamPool';
import { DraftState, LlmProviderType, PatchSnapshot, QuantAnalysisResult } from '../src/shared/types';

const DEFAULT_META: { provider: LlmProviderType; model: string; elapsedMs: number } = {
  provider: 'agy-cli',
  model: 'gemini-2.5-pro',
  elapsedMs: 1420,
};

const ALLOWED_IDS = new Set<number>([81, 222, 145, 115]);

const SAMPLE_PAYLOAD = {
  headline: '对线德莱文泰坦，稳健防钩+补AP',
  laneVerdict: '敌方下路爆发与先手极强，己方露露偏反手，优先自保或清线避战。',
  picks: [
    {
      championId: 81,
      rank: 1,
      badge: '首选稳健',
      lanePlan: 'Q补兵控线，E留给泰坦Q，切忌贴脸换血。',
      teamfightNote: '团战远距离Poke，利用E规避蔚大招。',
      summonerTip: '闪现 + 屏障，防双突进一套秒杀。',
      riskNote: '若前期被越塔，中后期打前排速度一般。',
    },
    {
      championId: 115,
      rank: 2,
      badge: 'AP清线',
      lanePlan: '技能远程炸线，不给德莱文接斧对拼机会。',
      teamfightNote: '补齐团队魔法伤害，R覆盖后排。',
      summonerTip: '闪现 + 净化/屏障视蔚发育而定。',
    },
  ],
  warnings: ['敌方硬控链充足，注意水银鞋或净化时机'],
};

describe('parseLlmResponse', () => {
  it('parses clean strict JSON and attaches provider metadata', () => {
    const result = parseLlmResponse(JSON.stringify(SAMPLE_PAYLOAD), ALLOWED_IDS, DEFAULT_META);

    expect(result.provider).toBe('agy-cli');
    expect(result.model).toBe('gemini-2.5-pro');
    expect(result.elapsedMs).toBe(1420);
    expect(result.headline).toBe(SAMPLE_PAYLOAD.headline);
    expect(result.laneVerdict).toBe(SAMPLE_PAYLOAD.laneVerdict);
    expect(result.picks).toHaveLength(2);
    expect(result.picks[0].championId).toBe(81);
    expect(result.picks[0].rank).toBe(1);
    expect(result.picks[0].riskNote).toBe(SAMPLE_PAYLOAD.picks[0].riskNote);
    expect(result.picks[1].championId).toBe(115);
    expect(result.picks[1].rank).toBe(2);
    expect(result.warnings).toEqual(SAMPLE_PAYLOAD.warnings);
    expect(typeof result.generatedAt).toBe('number');
  });

  it('extracts JSON wrapped in markdown code fences', () => {
    const raw = `\`\`\`json\n${JSON.stringify(SAMPLE_PAYLOAD, null, 2)}\n\`\`\``;
    const result = parseLlmResponse(raw, ALLOWED_IDS, {
      provider: 'codex-cli',
      model: 'gpt-5',
      elapsedMs: 2100,
    });

    expect(result.provider).toBe('codex-cli');
    expect(result.picks.map((p) => p.championId)).toEqual([81, 115]);
  });

  it('handles noisy preamble and suffix prose around the JSON payload', () => {
    const raw = [
      '好的，根据当前版本数据与阵容克制关系，我的分析如下：',
      JSON.stringify(SAMPLE_PAYLOAD),
      '祝你本局游戏顺利上分！',
    ].join('\n\n');

    const result = parseLlmResponse(raw, ALLOWED_IDS, DEFAULT_META);
    expect(result.picks).toHaveLength(2);
    expect(result.headline).toBe(SAMPLE_PAYLOAD.headline);
  });

  it('strips hallucinated/banned championIds, deduplicates, and normalizes rank 1..N', () => {
    const dirtyPayload = {
      headline: '含幻觉与重复的测试结果',
      laneVerdict: '测试过滤逻辑',
      picks: [
        {
          championId: 9999, // hallucinated
          rank: 1,
          badge: '幻觉英雄',
          lanePlan: 'bad',
          teamfightNote: 'bad',
          summonerTip: 'bad',
        },
        {
          championId: 119, // banned / not in allowedCandidateIds
          rank: 2,
          badge: '已Ban',
          lanePlan: 'bad',
          teamfightNote: 'bad',
          summonerTip: 'bad',
        },
        {
          championId: 145,
          rank: 7,
          badge: '备选进场',
          lanePlan: '稳发育到进化Q',
          teamfightNote: '跟进开团切后排',
          summonerTip: '闪现 + 屏障',
        },
        {
          championId: 145, // duplicate
          rank: 8,
          badge: '重复卡莎',
          lanePlan: 'dup',
          teamfightNote: 'dup',
          summonerTip: 'dup',
        },
        {
          championId: 222,
          rank: 12,
          badge: '大核备选',
          lanePlan: '控线等露露保护',
          teamfightNote: '残局收割',
          summonerTip: '闪现 + 净化',
        },
      ],
    };

    const result = parseLlmResponse(JSON.stringify(dirtyPayload), ALLOWED_IDS, DEFAULT_META);
    expect(result.picks.map((p) => p.championId)).toEqual([145, 222]);
    expect(result.picks.map((p) => p.rank)).toEqual([1, 2]);
    expect(result.picks[0].badge).toBe('备选进场'); // keeps first occurrence
    expect(result.warnings).toEqual([]);
  });

  it('throws on non-JSON or malformed output', () => {
    expect(() => parseLlmResponse('抱歉，我无法给出 JSON 结果。', ALLOWED_IDS, DEFAULT_META)).toThrow();
    expect(() => parseLlmResponse('{ "headline": "broken json"', ALLOWED_IDS, DEFAULT_META)).toThrow();
  });

  it('throws when picks array is empty or all picks are disallowed', () => {
    const emptyPicks = { headline: 'empty', laneVerdict: 'none', picks: [], warnings: [] };
    expect(() => parseLlmResponse(JSON.stringify(emptyPicks), ALLOWED_IDS, DEFAULT_META)).toThrow();

    const allHallucinated = {
      headline: 'bad',
      laneVerdict: 'none',
      picks: [
        {
          championId: 9999,
          rank: 1,
          badge: 'X',
          lanePlan: 'X',
          teamfightNote: 'X',
          summonerTip: 'X',
        },
      ],
      warnings: [],
    };
    expect(() => parseLlmResponse(JSON.stringify(allHallucinated), ALLOWED_IDS, DEFAULT_META)).toThrow();
  });
});

describe('buildGroundedPrompt compact & mechanism guardrail', () => {
  const miniPatch: PatchSnapshot = {
    ddVersion: '16.24.1',
    shortPatch: '16.24',
    generatedAt: '2026-12-30T00:00:00Z',
    region: 'na',
    champions: {
      81: {
        id: 81,
        key: 'Ezreal',
        enName: 'Ezreal',
        zhName: '探险家',
        zhTitle: '探险家',
        iconUrl: '',
        tags: ['Marksman'],
        aliases: ['ez'],
        roleRates: { TOP: 0, JUNGLE: 0, MIDDLE: 0.05, BOTTOM: 0.95, UTILITY: 0 },
        aramStats: {
          play: 5000,
          winRate: 0.51,
          pickRate: 0.1,
          tier: 2,
          rank: 35,
          rankPrevPatch: 38,
          rankDelta: 3,
          kda: 3.1,
        },
        arenaStats: {
          play: 2000,
          winRate: 0.52,
          firstPlaceRate: 0.14,
          avgPlace: 4.3,
          pickRate: 0.08,
          banRate: 0.05,
          tier: 2,
          rank: 25,
          synergies: {},
        },
      },
      111: {
        id: 111,
        key: 'Nautilus',
        enName: 'Nautilus',
        zhName: '深海泰坦',
        zhTitle: '深海泰坦',
        iconUrl: '',
        tags: ['Tank', 'Support'],
        aliases: ['tt'],
        roleRates: { TOP: 0.05, JUNGLE: 0.02, MIDDLE: 0, BOTTOM: 0, UTILITY: 0.93 },
      },
    },
    botChampionIds: [81],
    supportChampionIds: [111],
    metaMovers: { rising: [], falling: [] },
  };

  const makeQuant = (mode: QuantAnalysisResult['gameMode']): QuantAnalysisResult => ({
    patch: '16.24',
    elapsedMs: 1.2,
    gameMode: mode,
    currentChampionId: 81,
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
    candidates: [
      {
        championId: 81,
        role: 'BOTTOM',
        key: 'Ezreal',
        zhName: '探险家',
        enName: 'Ezreal',
        iconUrl: '',
        isApc: false,
        damageType: 'AD',
        laneStyle: 'poke',
        tier: 2,
        rank: 12,
        rankDelta: 2,
        patchWinRate: 0.51,
        patchPickRate: 0.15,
        score: 78,
        breakdown: { meta: 70, synergy: 70, lane: 70, comp: 70, blind: 70 },
        reasons: [{ tone: 'good', text: '安全' }],
        recommendedSpells: ['闪现', '屏障'],
        poolSource: 'current',
        compFillScore: 5,
        arenaFirstPlaceRate: 0.14,
        arenaAvgPlace: 4.3,
      },
    ],
    banSuggestions: [],
    compWarnings: [],
    teamDamageSummary: {
      allyAdCount: 1,
      allyApCount: 0,
      enemyTankScore: 0,
      enemyDiveScore: 0,
      enemyPickCcScore: 0,
      allyPeelScore: 0,
    },
  });

  const makeDraft = (mode: DraftState['gameMode']): DraftState => ({
    source: 'simulator',
    connected: true,
    inChampSelect: true,
    gameMode: mode,
    patch: '16.24',
    turnState: 'MY_PICK',
    phase: 'PLANNING',
    timeLeftMs: 28000,
    localPlayerCellId: 0,
    myTeam: [
      {
        cellId: 0,
        championId: 81,
        intentId: 0,
        effectiveChampionId: 81,
        status: 'locked',
        assignedPosition: 'BOTTOM',
      },
    ],
    theirTeam: [],
    bans: [],
    updatedAt: Date.now(),
  });

  it('includes Top-3 compact instruction and anti-hallucination guardrail for SR, ARAM Mayhem, and Arena', () => {
    for (const mode of ['sr-draft', 'aram-mayhem', 'arena'] as const) {
      const prompt = buildGroundedPrompt(makeDraft(mode), makeQuant(mode), miniPatch, { compact: true });
      expect(prompt).toContain('最关键的 Top 3 个');
      expect(prompt).toContain('机制红线');
      expect(prompt).toContain('水银不解铁男R');
      expect(prompt).toContain('泰坦无Q闪');
    }
  });

  it('computes per-turn usage deltas from cumulative stream-json output/thinking counters', () => {
    const t1 = computeTurnUsageDelta(
      { input_tokens: 15900, output_tokens: 1200, thinking_tokens: 800, cache_read_tokens: 0 },
      0,
      0,
    );
    expect(t1.delta).toEqual({
      inputTokens: 15900,
      outputTokens: 1200,
      thinkingTokens: 800,
      cacheReadTokens: 0,
    });
    const t2 = computeTurnUsageDelta(
      { input_tokens: 19200, output_tokens: 2500, thinking_tokens: 1700, cache_read_tokens: 15900 },
      t1.nextCumOut,
      t1.nextCumThink,
    );
    expect(t2.delta).toEqual({
      inputTokens: 19200,
      outputTokens: 1300,
      thinkingTokens: 900,
      cacheReadTokens: 15900,
    });
  });
});
