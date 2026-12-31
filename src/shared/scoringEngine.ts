import {
  BanSuggestion,
  DraftSlot,
  DraftState,
  PatchChampionInfo,
  PatchSnapshot,
  QuantAnalysisResult,
  QuantCandidate,
  ROLE_LABELS_ZH,
  ReasonPill,
  Role,
  RoleChampStats,
  StatDeltaDetail,
} from './types';
import {
  BotLaneStyle,
  SUMMONER_SPELL_NAMES_ZH,
  SupportStyle,
  formatSupportStyleZh,
  getChampTags,
} from './championTags';
import { getAllySlotByRole, getAllySupportSlot, inferEnemyRoles, resolveMyRole } from './roleInference';
import { analyzeModePoolFill } from './modeScoring';

export interface ScoringOptions {
  includeApc: boolean;
  excludedIds: number[];
  roleOverride?: Role;
}

const DEFAULT_BAYES_K = 400;

export function empiricalBayesDelta(
  win: number,
  play: number,
  expectedWr: number,
  k = DEFAULT_BAYES_K,
): StatDeltaDetail {
  const safePlay = Math.max(0, play);
  const winRate = safePlay > 0 ? win / safePlay : expectedWr;
  const rawDelta = winRate - expectedWr;
  const shrink = safePlay / (safePlay + k);
  const smoothedDelta = shrink * rawDelta;
  return {
    games: safePlay,
    winRate: Number(winRate.toFixed(4)),
    expectedWinRate: Number(expectedWr.toFixed(4)),
    rawDelta: Number(rawDelta.toFixed(4)),
    smoothedDelta: Number(smoothedDelta.toFixed(4)),
  };
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function formatPctDelta(d: number): string {
  const pct = (d * 100).toFixed(1);
  return d >= 0 ? `+${pct}%` : `${pct}%`;
}

function formatGames(games: number): string {
  return games >= 1000 ? `${(games / 1000).toFixed(1)}k` : String(games);
}

function getRoleStats(champ: PatchChampionInfo | null | undefined, role: Role): RoleChampStats | undefined {
  if (!champ) return undefined;
  const rs = champ.roleStats?.[role];
  if (rs) return rs;
  if (role === 'BOTTOM' && champ.adcStats) {
    return champ.adcStats;
  }
  if (role === 'UTILITY' && champ.supStats) {
    return {
      play: champ.supStats.play,
      winRate: champ.supStats.winRate,
      pickRate: 0,
      banRate: 0,
      tier: champ.supStats.tier,
      rank: champ.supStats.rank,
      rankPrevPatch: champ.supStats.rank,
      rankDelta: 0,
      counters: champ.supStats.counters,
      synergies: {},
      summonerSpells: [4, 14],
    };
  }
  return undefined;
}

function getRolePool(patch: PatchSnapshot, role: Role): number[] {
  const fromMap = patch.roleChampionIds?.[role];
  if (fromMap && fromMap.length > 0) return fromMap;
  if (role === 'BOTTOM') return patch.botChampionIds;
  if (role === 'UTILITY') return patch.supportChampionIds;
  return Object.values(patch.champions)
    .filter((c) => Boolean(getRoleStats(c, role)))
    .map((c) => c.id)
    .sort((a, b) => a - b);
}

function lookupSynergyRecord(
  candStats: RoleChampStats,
  candId: number,
  partnerChamp: PatchChampionInfo,
  partnerRole: Role,
): { play: number; win: number } | undefined {
  const direct = candStats.synergies[partnerChamp.id];
  if (direct && direct.play >= 30) {
    return { play: direct.play, win: direct.win };
  }
  const partnerStats = getRoleStats(partnerChamp, partnerRole);
  const reverse = partnerStats?.synergies[candId];
  if (reverse && reverse.play >= 30) {
    return { play: reverse.play, win: reverse.win };
  }
  return undefined;
}

// Style compatibility bonus between Bot lane pick and Support (-1 to +1 scale)
function allyStyleSynergy(botStyle: BotLaneStyle, supStyle?: SupportStyle): { score: number; label?: string } {
  if (!supStyle) return { score: 0 };
  if (supStyle === 'ENCHANTER') {
    if (botStyle === 'SCALING') return { score: 0.9, label: '软辅完美养大核' };
    if (botStyle === 'UTILITY' || botStyle === 'POKE') return { score: 0.25 };
    if (botStyle === 'ALL_IN') return { score: -0.25, label: '软辅偏发育慎强拼' };
  }
  if (supStyle === 'ENGAGE' || supStyle === 'HOOK') {
    if (botStyle === 'ALL_IN') return { score: 0.95, label: '跟进强开爆发极高' };
    if (botStyle === 'SKIRMISH') return { score: 0.45, label: '适配先手打架节奏' };
    if (botStyle === 'SCALING') return { score: 0.1 };
    if (botStyle === 'WAVECLEAR') return { score: -0.1 };
  }
  if (supStyle === 'MAGE_POKE') {
    if (botStyle === 'POKE' || botStyle === 'WAVECLEAR') return { score: 0.85, label: '双长手消耗推线压制' };
    if (botStyle === 'UTILITY') return { score: 0.45, label: '功能衔接消耗留人' };
    if (botStyle === 'ALL_IN') return { score: -0.25, label: '法辅缺乏开团保命' };
  }
  if (supStyle === 'WARDEN') {
    if (botStyle === 'SCALING') return { score: 0.75, label: '护卫稳保后期核心' };
    if (botStyle === 'SKIRMISH') return { score: 0.55, label: '反手拉扯能力强' };
    if (botStyle === 'POKE') return { score: 0.2 };
  }
  return { score: 0 };
}

function vsEnemySupportScore(
  cand: PatchChampionInfo,
  enemySupChamp: PatchChampionInfo,
): { score: number; reason?: ReasonPill } {
  const cTags = getChampTags(cand);
  const bot = cTags.bot;
  const sTags = getChampTags(enemySupChamp);
  if (!bot) return { score: 0 };

  if (sTags.supportStyle === 'HOOK') {
    if (bot.antiHook >= 3) {
      return { score: 1.0, reason: { tone: 'good', text: `克制${enemySupChamp.zhName}先手钩` } };
    }
    if (bot.antiHook === 2) {
      return { score: 0.55, reason: { tone: 'good', text: `位移/护盾好躲${enemySupChamp.zhName}` } };
    }
    if (bot.antiHook === 0 && bot.selfPeel === 0) {
      return { score: -0.8, reason: { tone: 'bad', text: `无位移易被${enemySupChamp.zhName}勾死` } };
    }
  }

  if (sTags.supportStyle === 'ENGAGE') {
    if (bot.selfPeel >= 2) {
      return { score: 0.65, reason: { tone: 'good', text: `不怕${enemySupChamp.zhName}突进强开` } };
    }
    if (bot.selfPeel === 0) {
      return { score: -0.55, reason: { tone: 'warn', text: `面对${enemySupChamp.zhName}注意站位` } };
    }
  }

  if (sTags.supportStyle === 'MAGE_POKE') {
    if (bot.laneStyle === 'WAVECLEAR' || bot.earlyPrio >= 3) {
      return { score: 0.6, reason: { tone: 'good', text: `清线/手长稳抗${enemySupChamp.zhName}消耗` } };
    }
    if (bot.earlyPrio === 0 && bot.laneStyle === 'SCALING') {
      return { score: -0.5, reason: { tone: 'warn', text: `前期易被${enemySupChamp.zhName}压塔皮` } };
    }
  }

  if (sTags.supportStyle === 'ENCHANTER') {
    if (bot.earlyPrio >= 3 || bot.laneStyle === 'ALL_IN') {
      return { score: 0.45, reason: { tone: 'good', text: `线权/爆发压制${enemySupChamp.zhName}` } };
    }
  }

  return { score: 0 };
}

function supportVsEnemyBotScore(
  cand: PatchChampionInfo,
  enemyBotChamp: PatchChampionInfo,
): { score: number; reason?: ReasonPill } {
  const sStyle = getChampTags(cand).supportStyle;
  const bot = getChampTags(enemyBotChamp).bot;
  if (!sStyle || !bot) return { score: 0 };

  if ((sStyle === 'HOOK' || sStyle === 'ENGAGE') && bot.selfPeel === 0 && bot.antiHook === 0) {
    return { score: 0.8, reason: { tone: 'good', text: `好抓无位移${enemyBotChamp.zhName}` } };
  }
  if (sStyle === 'WARDEN' && (bot.laneStyle === 'ALL_IN' || bot.earlyPrio >= 3)) {
    return { score: 0.7, reason: { tone: 'good', text: `反手化解${enemyBotChamp.zhName}爆发` } };
  }
  if (sStyle === 'MAGE_POKE' && bot.earlyPrio === 0) {
    return { score: 0.65, reason: { tone: 'good', text: `手长压制${enemyBotChamp.zhName}发育` } };
  }
  if (sStyle === 'HOOK' && bot.antiHook >= 3) {
    return { score: -0.65, reason: { tone: 'warn', text: `${enemyBotChamp.zhName}易躲钩子` } };
  }
  if (sStyle === 'ENCHANTER' && bot.laneStyle === 'ALL_IN' && bot.earlyPrio >= 2) {
    return { score: -0.35, reason: { tone: 'warn', text: `防${enemyBotChamp.zhName}强开压血` } };
  }
  return { score: 0 };
}

function getDefaultSpellsForRole(role: Role): number[] {
  switch (role) {
    case 'TOP':
      return [4, 12];
    case 'JUNGLE':
      return [4, 11];
    case 'MIDDLE':
      return [4, 14];
    case 'BOTTOM':
      return [4, 21];
    case 'UTILITY':
      return [4, 14];
  }
}

function getRecommendedSpells(
  role: Role,
  cand: PatchChampionInfo,
  roleStats: RoleChampStats,
  enemyPickCcScore: number,
  enemyDiveScore: number,
  enemySupChamp: PatchChampionInfo | null,
): string[] {
  const raw = roleStats.summonerSpells?.length ? roleStats.summonerSpells : getDefaultSpellsForRole(role);

  if (role === 'JUNGLE') {
    const primary = raw.find((id) => id !== 11) ?? 4;
    return [SUMMONER_SPELL_NAMES_ZH[primary] ?? '闪现', '惩戒'];
  }

  if (role === 'BOTTOM') {
    const names: string[] = ['闪现'];
    const enemySupStyle = enemySupChamp ? getChampTags(enemySupChamp).supportStyle : undefined;
    const heavyHardCc =
      enemyPickCcScore >= 6 ||
      enemySupStyle === 'HOOK' ||
      enemySupStyle === 'ENGAGE';

    if (
      heavyHardCc &&
      (cand.key === 'Jinx' ||
        cand.key === 'Aphelios' ||
        cand.key === 'Varus' ||
        cand.key === 'Ashe' ||
        cand.key === 'KogMaw' ||
        cand.key === 'Caitlyn')
    ) {
      names.push('净化');
    } else if (enemyDiveScore >= 6) {
      names.push('屏障');
    } else {
      const alt = raw.find((id) => id !== 4);
      names.push(alt ? SUMMONER_SPELL_NAMES_ZH[alt] ?? '屏障' : '屏障');
    }
    return names;
  }

  if (role === 'MIDDLE' && enemyPickCcScore >= 6) {
    const tags = getChampTags(cand);
    if (!cand.tags.includes('Tank') && tags.solo.laneStyle !== 'BRUISER') {
      return ['闪现', '净化'];
    }
  }

  const s1 = raw[0] ?? 4;
  const s2 = raw[1] ?? (s1 === 4 ? getDefaultSpellsForRole(role)[1] : 4);
  const mapped = [SUMMONER_SPELL_NAMES_ZH[s1] ?? '闪现', SUMMONER_SPELL_NAMES_ZH[s2] ?? '传送'];
  return mapped[0] === mapped[1] ? ['闪现', SUMMONER_SPELL_NAMES_ZH[getDefaultSpellsForRole(role)[1]] ?? '点燃'] : mapped;
}

function getPartnerConfig(
  myRole: Role,
  draft: DraftState,
  patch: PatchSnapshot,
): { slot: DraftSlot | null; role: Role | null } {
  if (myRole === 'BOTTOM') {
    return { slot: getAllySlotByRole(draft.myTeam, draft.localPlayerCellId, 'UTILITY', patch), role: 'UTILITY' };
  }
  if (myRole === 'UTILITY') {
    return { slot: getAllySlotByRole(draft.myTeam, draft.localPlayerCellId, 'BOTTOM', patch), role: 'BOTTOM' };
  }
  if (myRole === 'TOP' || myRole === 'MIDDLE') {
    return { slot: getAllySlotByRole(draft.myTeam, draft.localPlayerCellId, 'JUNGLE', patch), role: 'JUNGLE' };
  }
  // JUNGLE: prefer revealed Ally Mid, else Top, else Bot, else assigned Mid slot
  const midSlot = getAllySlotByRole(draft.myTeam, draft.localPlayerCellId, 'MIDDLE', patch);
  if (midSlot && midSlot.effectiveChampionId > 0) {
    return { slot: midSlot, role: 'MIDDLE' };
  }
  const topSlot = getAllySlotByRole(draft.myTeam, draft.localPlayerCellId, 'TOP', patch);
  if (topSlot && topSlot.effectiveChampionId > 0) {
    return { slot: topSlot, role: 'TOP' };
  }
  const botSlot = getAllySlotByRole(draft.myTeam, draft.localPlayerCellId, 'BOTTOM', patch);
  if (botSlot && botSlot.effectiveChampionId > 0) {
    return { slot: botSlot, role: 'BOTTOM' };
  }
  return { slot: midSlot, role: 'MIDDLE' };
}

function getDynamicWeights(myRole: Role, isBlindPick: boolean) {
  switch (myRole) {
    case 'BOTTOM':
      return isBlindPick
        ? { meta: 0.24, synergy: 0.30, lane: 0.0, comp: 0.20, blind: 0.26 }
        : { meta: 0.16, synergy: 0.24, lane: 0.34, comp: 0.20, blind: 0.06 };
    case 'UTILITY':
      return isBlindPick
        ? { meta: 0.24, synergy: 0.30, lane: 0.0, comp: 0.22, blind: 0.24 }
        : { meta: 0.16, synergy: 0.24, lane: 0.32, comp: 0.22, blind: 0.06 };
    case 'TOP':
      return isBlindPick
        ? { meta: 0.24, synergy: 0.16, lane: 0.0, comp: 0.24, blind: 0.36 }
        : { meta: 0.16, synergy: 0.14, lane: 0.42, comp: 0.22, blind: 0.06 };
    case 'MIDDLE':
      return isBlindPick
        ? { meta: 0.24, synergy: 0.24, lane: 0.0, comp: 0.24, blind: 0.28 }
        : { meta: 0.16, synergy: 0.20, lane: 0.38, comp: 0.20, blind: 0.06 };
    case 'JUNGLE':
      return isBlindPick
        ? { meta: 0.26, synergy: 0.24, lane: 0.0, comp: 0.32, blind: 0.18 }
        : { meta: 0.20, synergy: 0.20, lane: 0.26, comp: 0.28, blind: 0.06 };
  }
}

export function analyzeDraftQuant(
  draft: DraftState,
  patch: PatchSnapshot,
  options: ScoringOptions,
): QuantAnalysisResult {
  const t0 = performance.now();

  const { role: myRole, source: myRoleSource } = resolveMyRole(draft, options.roleOverride);
  const allySupportSlot = getAllySupportSlot(draft.myTeam, draft.localPlayerCellId, patch);
  const inferredEnemies = inferEnemyRoles(draft.theirTeam, patch);

  const enemyBotSlot = inferredEnemies.find((s) => s.effectiveChampionId > 0 && s.inferredRole === 'BOTTOM') ?? null;
  const enemySupportSlot = inferredEnemies.find((s) => s.effectiveChampionId > 0 && s.inferredRole === 'UTILITY') ?? null;
  const enemyLaneSlot =
    myRole === 'BOTTOM'
      ? enemyBotSlot
      : myRole === 'UTILITY'
        ? enemySupportSlot
        : inferredEnemies.find((s) => s.effectiveChampionId > 0 && s.inferredRole === myRole) ?? null;

  const { slot: primaryPartnerSlot, role: primaryPartnerRole } = getPartnerConfig(myRole, draft, patch);

  const allySupChamp =
    allySupportSlot && allySupportSlot.effectiveChampionId > 0
      ? patch.champions[allySupportSlot.effectiveChampionId] ?? null
      : null;
  const partnerChamp =
    primaryPartnerSlot && primaryPartnerSlot.effectiveChampionId > 0
      ? patch.champions[primaryPartnerSlot.effectiveChampionId] ?? null
      : null;
  const enemyAdcChamp = enemyBotSlot ? patch.champions[enemyBotSlot.effectiveChampionId] ?? null : null;
  const enemySupChamp = enemySupportSlot ? patch.champions[enemySupportSlot.effectiveChampionId] ?? null : null;
  const enemyLaneChamp = enemyLaneSlot ? patch.champions[enemyLaneSlot.effectiveChampionId] ?? null : null;

  const isBlindPick =
    myRole === 'BOTTOM' || myRole === 'UTILITY'
      ? !enemyAdcChamp && !enemySupChamp
      : !enemyLaneChamp;

  // Determine unavailable champions (bans + picked/hovered by others + excluded)
  const unavailable = new Set<number>(draft.bans.filter((id) => id > 0));
  for (const s of draft.myTeam) {
    if (s.cellId !== draft.localPlayerCellId && s.effectiveChampionId > 0) {
      unavailable.add(s.effectiveChampionId);
    }
  }
  for (const s of draft.theirTeam) {
    if (s.effectiveChampionId > 0) {
      unavailable.add(s.effectiveChampionId);
    }
  }
  const excludedSet = new Set<number>(options.excludedIds);

  // Team damage profile, frontline, CC, peel, and enemy threat scores
  let allyAdCount = 0;
  let allyApCount = 0;
  let allyPeelScore = 0;
  let allyFrontlineScore = 0;
  let allyPickCcScore = 0;
  let allyRevealedCount = 0;
  for (const s of draft.myTeam) {
    if (s.cellId === draft.localPlayerCellId || s.effectiveChampionId <= 0) continue;
    const c = patch.champions[s.effectiveChampionId];
    if (!c) continue;
    allyRevealedCount++;
    const t = getChampTags(c);
    if (t.damageType === 'AD') allyAdCount++;
    else if (t.damageType === 'AP') allyApCount++;
    allyPeelScore += t.peelStrength;
    allyFrontlineScore += t.frontlineTank;
    allyPickCcScore += t.pickCC;
  }

  let enemyTankScore = 0;
  let enemyDiveScore = 0;
  let enemyPickCcScore = 0;
  for (const s of inferredEnemies) {
    if (s.effectiveChampionId <= 0) continue;
    const c = patch.champions[s.effectiveChampionId];
    if (!c) continue;
    const t = getChampTags(c);
    enemyTankScore += t.frontlineTank;
    enemyDiveScore += t.diveThreat;
    enemyPickCcScore += t.pickCC;
  }

  const needsAp =
    myRole === 'BOTTOM' || myRole === 'TOP'
      ? allyAdCount >= 3 && allyApCount === 0
      : allyAdCount >= 2 && allyApCount === 0;
  const needsAd = (myRole === 'MIDDLE' || myRole === 'JUNGLE') && allyApCount >= 2 && allyAdCount === 0;
  const needsFrontline =
    (myRole === 'TOP' || myRole === 'JUNGLE' || myRole === 'UTILITY') &&
    allyRevealedCount >= 2 &&
    allyFrontlineScore <= 2;
  const needsCc =
    (myRole === 'MIDDLE' || myRole === 'JUNGLE' || myRole === 'UTILITY') &&
    allyRevealedCount >= 2 &&
    allyPickCcScore <= 2;
  const highDiveThreat = enemyDiveScore >= 5 || (enemyDiveScore >= 3 && allyPeelScore <= 2);
  const tankyEnemy = enemyTankScore >= 5;

  // Support vs Support matchup context (helpful for Bot & Support)
  let supMatchupDelta: StatDeltaDetail | undefined;
  if (allySupChamp && enemySupChamp) {
    const allySupStats = getRoleStats(allySupChamp, 'UTILITY');
    const enemySupStats = getRoleStats(enemySupChamp, 'UTILITY');
    if (allySupStats && enemySupStats) {
      const rec = allySupStats.counters[enemySupChamp.id];
      if (rec && rec.play >= 30) {
        const expected = allySupStats.winRate + (1 - enemySupStats.winRate) - 0.5;
        supMatchupDelta = empiricalBayesDelta(rec.win, rec.play, expected, 350);
      }
    }
  }

  // Comp warnings (tailored per role)
  const compWarnings: string[] = [];
  if (needsAp) {
    compWarnings.push(
      myRole === 'BOTTOM'
        ? '己方前中辅偏全 AD，建议优先考虑混伤或法师下路 (AP)'
        : '己方阵容偏全 AD，建议优先补足 AP 魔法伤害',
    );
  }
  if (needsAd) {
    compWarnings.push('己方阵容偏重 AP，建议考虑 AD 物理输出防对手堆魔抗');
  }
  if (needsFrontline) {
    compWarnings.push(`己方前排坦度不足 (${allyFrontlineScore}分)，建议优先开团坦克或重装前排`);
  }
  if (needsCc) {
    compWarnings.push(`己方硬控偏少 (${allyPickCcScore}分)，建议选择带先手控制的英雄`);
  }
  if (highDiveThreat) {
    compWarnings.push(
      myRole === 'UTILITY'
        ? `敌方突进威胁较高 (${enemyDiveScore}分)，建议优先护卫/软辅反手保排`
        : `敌方突进/开团威胁较高 (${enemyDiveScore}分)，建议优先自保强或带屏障/净化`,
    );
  }
  if (tankyEnemy) {
    compWarnings.push(`敌方前排较肉 (坦度${enemyTankScore}分)，优先打坦持续输出英雄`);
  }
  if (enemyPickCcScore >= 6 && (myRole === 'BOTTOM' || myRole === 'MIDDLE')) {
    compWarnings.push('敌方硬控链充足，强烈建议召唤师技能备选【净化】');
  }
  if (myRole === 'BOTTOM' && enemySupChamp && getChampTags(enemySupChamp).supportStyle === 'HOOK') {
    compWarnings.push(`敌方 ${enemySupChamp.zhName} 先手钩威胁大，无位移 AD 对线需格外小心`);
  }
  if ((myRole === 'BOTTOM' || myRole === 'UTILITY') && supMatchupDelta && supMatchupDelta.smoothedDelta <= -0.025) {
    compWarnings.push(`己方辅助 ${allySupChamp?.zhName} 对位略劣 (${formatPctDelta(supMatchupDelta.smoothedDelta)})，偏稳清线/自保优先`);
  }

  const weights = getDynamicWeights(myRole, isBlindPick);
  const rolePool = getRolePool(patch, myRole);
  const candidates: QuantCandidate[] = [];

  for (const id of rolePool) {
    if (unavailable.has(id) || excludedSet.has(id)) continue;
    const cand = patch.champions[id];
    const rStats = getRoleStats(cand, myRole);
    if (!cand || !rStats) continue;
    const isApc = myRole === 'BOTTOM' && Boolean(rStats.isApc);
    if (myRole === 'BOTTOM' && !options.includeApc && isApc) continue;

    const tags = getChampTags(cand);
    const bot = myRole === 'BOTTOM' ? tags.bot : undefined;
    const solo = tags.solo;
    const reasons: ReasonPill[] = [];

    // 1. Meta Strength (-1 .. +1)
    const wrPart = clamp((rStats.winRate - 0.5) / 0.04, -1, 1);
    const tierPart = clamp((3 - rStats.tier) / 2, -0.8, 0.9);
    const momentumPart = clamp(rStats.rankDelta / 12, -0.25, 0.25);
    const metaScore = clamp(wrPart * 0.65 + tierPart * 0.25 + momentumPart * 0.1, -1, 1);

    if (rStats.tier === 1) {
      reasons.push({ tone: 'info', text: `版本T1 (${(rStats.winRate * 100).toFixed(1)}%)` });
    } else if (rStats.rankDelta >= 3) {
      reasons.push({ tone: 'good', text: `版本上升 ↑${rStats.rankDelta}名` });
    }

    // 2. Partner Synergy (-1 .. +1)
    let synScore = 0;
    let synergyStats: StatDeltaDetail | undefined;
    if (partnerChamp && primaryPartnerRole) {
      const rec = lookupSynergyRecord(rStats, id, partnerChamp, primaryPartnerRole);
      const partnerWr = getRoleStats(partnerChamp, primaryPartnerRole)?.winRate ?? 0.5;

      let styleFit: { score: number; label?: string } = { score: 0 };
      if (myRole === 'BOTTOM' && bot) {
        styleFit = allyStyleSynergy(bot.laneStyle, getChampTags(partnerChamp).supportStyle);
      } else if (myRole === 'UTILITY') {
        const pBot = getChampTags(partnerChamp).bot;
        if (pBot) {
          styleFit = allyStyleSynergy(pBot.laneStyle, tags.supportStyle);
        }
      }

      if (rec) {
        const expected = rStats.winRate + partnerWr - 0.5;
        synergyStats = empiricalBayesDelta(rec.win, rec.play, expected, 400);
        const statPart = clamp(synergyStats.smoothedDelta / 0.032, -1, 1);
        synScore =
          myRole === 'BOTTOM' || myRole === 'UTILITY'
            ? clamp(statPart * 0.72 + styleFit.score * 0.28, -1, 1)
            : clamp(statPart, -1, 1);

        if (synergyStats.smoothedDelta >= 0.008) {
          reasons.push({
            tone: 'good',
            text: `配${partnerChamp.zhName} ${formatPctDelta(synergyStats.smoothedDelta)} (${formatGames(rec.play)}局)`,
          });
        } else if (synergyStats.smoothedDelta <= -0.01) {
          reasons.push({
            tone: 'warn',
            text: `配${partnerChamp.zhName}略弱 ${formatPctDelta(synergyStats.smoothedDelta)}`,
          });
        } else if (styleFit.label) {
          reasons.push({ tone: 'info', text: styleFit.label });
        }
      } else if (styleFit.score !== 0 || styleFit.label) {
        synScore = clamp(styleFit.score * 0.75, -1, 1);
        if (styleFit.label) {
          reasons.push({ tone: styleFit.score >= 0 ? 'good' : 'warn', text: styleFit.label });
        }
      }
    }

    // 3. Lane / Jungle Matchup (-1 .. +1)
    let laneScore = 0;
    let vsLaneStats: StatDeltaDetail | undefined;
    if (!isBlindPick) {
      if (myRole === 'BOTTOM') {
        let laneWeighted = 0;
        let laneWeightSum = 0;
        if (enemyAdcChamp) {
          const rec = rStats.counters[enemyAdcChamp.id];
          if (rec && rec.play >= 30) {
            const enemyWr = getRoleStats(enemyAdcChamp, 'BOTTOM')?.winRate ?? 0.5;
            const expected = rStats.winRate + (1 - enemyWr) - 0.5;
            vsLaneStats = empiricalBayesDelta(rec.win, rec.play, expected, 400);
            const statPart = clamp(vsLaneStats.smoothedDelta / 0.032, -1, 1);
            laneWeighted += statPart * 0.65;
            laneWeightSum += 0.65;
            if (vsLaneStats.smoothedDelta >= 0.008) {
              reasons.push({ tone: 'good', text: `对${enemyAdcChamp.zhName} ${formatPctDelta(vsLaneStats.smoothedDelta)}` });
            } else if (vsLaneStats.smoothedDelta <= -0.01) {
              reasons.push({ tone: 'bad', text: `被${enemyAdcChamp.zhName}克制 ${formatPctDelta(vsLaneStats.smoothedDelta)}` });
            }
          }
        }
        if (enemySupChamp) {
          const vsSup = vsEnemySupportScore(cand, enemySupChamp);
          laneWeighted += vsSup.score * 0.35;
          laneWeightSum += 0.35;
          if (vsSup.reason) reasons.push(vsSup.reason);
        }
        if (supMatchupDelta && supMatchupDelta.smoothedDelta <= -0.025 && bot) {
          const safetyAdj = bot.selfPeel >= 2 || bot.laneStyle === 'WAVECLEAR' ? 0.35 : bot.selfPeel === 0 ? -0.35 : 0;
          laneWeighted += safetyAdj * 0.2;
          laneWeightSum += 0.2;
        }
        laneScore = laneWeightSum > 0 ? clamp(laneWeighted / laneWeightSum, -1, 1) : 0;
      } else if (myRole === 'UTILITY') {
        let laneWeighted = 0;
        let laneWeightSum = 0;
        if (enemySupChamp) {
          const rec = rStats.counters[enemySupChamp.id];
          if (rec && rec.play >= 30) {
            const enemyWr = getRoleStats(enemySupChamp, 'UTILITY')?.winRate ?? 0.5;
            const expected = rStats.winRate + (1 - enemyWr) - 0.5;
            vsLaneStats = empiricalBayesDelta(rec.win, rec.play, expected, 400);
            const statPart = clamp(vsLaneStats.smoothedDelta / 0.032, -1, 1);
            laneWeighted += statPart * 0.65;
            laneWeightSum += 0.65;
            if (vsLaneStats.smoothedDelta >= 0.008) {
              reasons.push({ tone: 'good', text: `对${enemySupChamp.zhName} ${formatPctDelta(vsLaneStats.smoothedDelta)}` });
            } else if (vsLaneStats.smoothedDelta <= -0.01) {
              reasons.push({ tone: 'bad', text: `被${enemySupChamp.zhName}克制 ${formatPctDelta(vsLaneStats.smoothedDelta)}` });
            }
          }
        }
        if (enemyAdcChamp) {
          const vsBot = supportVsEnemyBotScore(cand, enemyAdcChamp);
          laneWeighted += vsBot.score * 0.35;
          laneWeightSum += 0.35;
          if (vsBot.reason) reasons.push(vsBot.reason);
        }
        laneScore = laneWeightSum > 0 ? clamp(laneWeighted / laneWeightSum, -1, 1) : 0;
      } else if (enemyLaneChamp) {
        // TOP / MIDDLE / JUNGLE direct 1v1 counter
        const rec = rStats.counters[enemyLaneChamp.id];
        if (rec && rec.play >= 30) {
          const enemyWr = getRoleStats(enemyLaneChamp, myRole)?.winRate ?? 0.5;
          const expected = rStats.winRate + (1 - enemyWr) - 0.5;
          vsLaneStats = empiricalBayesDelta(rec.win, rec.play, expected, 400);
          laneScore = clamp(vsLaneStats.smoothedDelta / 0.032, -1, 1);
          if (vsLaneStats.smoothedDelta >= 0.008) {
            reasons.push({ tone: 'good', text: `克制${enemyLaneChamp.zhName} ${formatPctDelta(vsLaneStats.smoothedDelta)}` });
          } else if (vsLaneStats.smoothedDelta <= -0.01) {
            reasons.push({ tone: 'bad', text: `被${enemyLaneChamp.zhName}康特 ${formatPctDelta(vsLaneStats.smoothedDelta)}` });
          }
        }
      }
    }

    // 4. 5v5 Team Comp & Role Gaps (-1 .. +1)
    let compScore = 0;
    const damageType = bot ? bot.damageType : tags.damageType;
    if (needsAp) {
      if (damageType === 'AP') {
        compScore += myRole === 'JUNGLE' ? 0.9 : 0.85;
        reasons.push({ tone: 'good', text: '补齐团队 AP 伤害' });
      } else if (damageType === 'HYBRID') {
        compScore += 0.5;
        reasons.push({ tone: 'good', text: '混伤缓解全 AD 阵容' });
      } else if (myRole === 'BOTTOM' || myRole === 'MIDDLE' || myRole === 'JUNGLE') {
        compScore -= 0.3;
      }
    }
    if (needsAd) {
      if (damageType === 'AD') {
        compScore += 0.8;
        reasons.push({ tone: 'good', text: '补足团队 AD 输出' });
      } else if (damageType === 'HYBRID') {
        compScore += 0.45;
      } else {
        compScore -= 0.25;
      }
    }
    if (needsFrontline) {
      if (tags.frontlineTank >= 3) {
        compScore += myRole === 'JUNGLE' ? 0.85 : 0.75;
        reasons.push({ tone: 'good', text: '补齐团队扎实前排' });
      } else if (tags.frontlineTank === 2) {
        compScore += 0.4;
        reasons.push({ tone: 'good', text: '增加阵容前排容错' });
      } else if (tags.frontlineTank === 0 && (myRole === 'TOP' || myRole === 'JUNGLE')) {
        compScore -= 0.35;
      }
    }
    if (needsCc) {
      if (tags.pickCC >= 3) {
        compScore += 0.65;
        reasons.push({ tone: 'good', text: '补齐团队先手硬控' });
      } else if (tags.pickCC === 2) {
        compScore += 0.3;
      }
    }
    if (tankyEnemy && myRole !== 'UTILITY') {
      const shred = bot ? bot.tankShred : solo.tankShred;
      if (shred >= 3) {
        compScore += 0.65;
        reasons.push({ tone: 'good', text: '顶级打坦处理前排' });
      } else if (shred === 2) {
        compScore += 0.25;
      } else if (shred === 0 && myRole === 'BOTTOM') {
        compScore -= 0.45;
        reasons.push({ tone: 'warn', text: '打前排坦克较刮痧' });
      }
    }
    if (highDiveThreat) {
      if (myRole === 'UTILITY') {
        if (tags.peelStrength >= 3) {
          compScore += 0.7;
          reasons.push({ tone: 'good', text: '强保排反制敌方突进' });
        } else if (tags.peelStrength === 0) {
          compScore -= 0.4;
        }
      } else if (myRole === 'BOTTOM' || myRole === 'MIDDLE') {
        const peel = bot ? bot.selfPeel : solo.selfPeel;
        if (peel >= 3) {
          compScore += 0.7;
          reasons.push({ tone: 'good', text: '强自保防敌方突进' });
        } else if (peel === 2) {
          compScore += 0.3;
        } else if (peel === 0) {
          compScore -= 0.55;
          reasons.push({ tone: 'bad', text: '缺自保易被突进切死' });
        }
      }
    }
    compScore = clamp(compScore, -1, 1);

    // 5. Blind-Pick Safety (-1 .. +1)
    const blindRating = bot ? bot.blindSafety : solo.blindSafety;
    const blindScore = clamp((blindRating - 1.5) / 1.5, -1, 1);
    if (isBlindPick && blindRating >= 3) {
      reasons.push({ tone: 'good', text: '先手盲选万金油' });
    } else if (isBlindPick && blindRating === 0) {
      reasons.push({ tone: 'warn', text: '先手易被针对康特' });
    }

    const combined =
      metaScore * weights.meta +
      synScore * weights.synergy +
      laneScore * weights.lane +
      compScore * weights.comp +
      blindScore * weights.blind;

    // Map [-1, 1] comfortably into ~[45, 98]
    const finalScore = Math.round(clamp(74 + combined * 28, 35, 99) * 10) / 10;

    // Prioritize top 4 most informative reasons
    const sortedReasons = reasons
      .sort((a, b) => {
        const order = { good: 0, bad: 1, warn: 2, info: 3 };
        return order[a.tone] - order[b.tone];
      })
      .slice(0, 4);

    const laneStyle =
      myRole === 'BOTTOM' && bot
        ? bot.laneStyle
        : myRole === 'UTILITY' && tags.supportStyle
          ? tags.supportStyle
          : solo.laneStyle;

    candidates.push({
      championId: id,
      role: myRole,
      key: cand.key,
      zhName: cand.zhName,
      enName: cand.enName,
      iconUrl: cand.iconUrl,
      isApc,
      damageType,
      laneStyle,
      tier: rStats.tier,
      rank: rStats.rank,
      rankDelta: rStats.rankDelta,
      patchWinRate: rStats.winRate,
      patchPickRate: rStats.pickRate,
      score: finalScore,
      breakdown: {
        meta: Number((metaScore * 100).toFixed(0)),
        synergy: Number((synScore * 100).toFixed(0)),
        lane: Number((laneScore * 100).toFixed(0)),
        comp: Number((compScore * 100).toFixed(0)),
        blind: Number((blindScore * 100).toFixed(0)),
      },
      synergyPartnerRole: partnerChamp && primaryPartnerRole ? primaryPartnerRole : undefined,
      synergyPartnerName: partnerChamp ? partnerChamp.zhName : undefined,
      synergyStats,
      vsLaneOppName: enemyLaneChamp ? enemyLaneChamp.zhName : undefined,
      vsLaneStats,
      vsAdcStats: vsLaneStats,
      reasons: sortedReasons,
      recommendedSpells: getRecommendedSpells(myRole, cand, rStats, enemyPickCcScore, enemyDiveScore, enemySupChamp),
    });
  }

  candidates.sort((a, b) => b.score - a.score || b.patchWinRate - a.patchWinRate);

  const banSuggestions = computeBanSuggestions(
    draft,
    patch,
    myRole,
    partnerChamp,
    primaryPartnerRole,
    unavailable,
  );

  return {
    patch: patch.shortPatch,
    elapsedMs: Number((performance.now() - t0).toFixed(2)),
    myRole,
    myRoleSource,
    isBlindPick,
    weights,
    primaryPartnerSlot,
    primaryPartnerRole,
    enemyLaneSlot,
    allySupportSlot,
    enemyBotSlot,
    enemySupportSlot,
    inferredEnemies,
    supMatchupDelta,
    candidates: candidates.slice(0, 12),
    banSuggestions,
    compWarnings,
    teamDamageSummary: {
      allyAdCount,
      allyApCount,
      enemyTankScore,
      enemyDiveScore,
      enemyPickCcScore,
      allyPeelScore,
    },
  };
}

function computeBanSuggestions(
  draft: DraftState,
  patch: PatchSnapshot,
  myRole: Role,
  partnerChamp: PatchChampionInfo | null,
  partnerRole: Role | null,
  unavailable: Set<number>,
): BanSuggestion[] {
  const mySlot = draft.myTeam.find((s) => s.cellId === draft.localPlayerCellId);
  const myHover = mySlot && mySlot.effectiveChampionId > 0 ? patch.champions[mySlot.effectiveChampionId] : null;
  const myHoverStats = getRoleStats(myHover, myRole);

  const bans: BanSuggestion[] = [];
  const seen = new Set<number>();

  // 1. Direct hardest counters against my hovered champion in myRole
  if (myHover && myHoverStats) {
    const worst = Object.entries(myHoverStats.counters)
      .map(([cidStr, rec]) => {
        const cid = Number(cidStr);
        const opp = patch.champions[cid];
        if (!opp || unavailable.has(cid) || rec.play < 80) return null;
        const oppWr = getRoleStats(opp, myRole)?.winRate ?? 0.5;
        const expected = myHoverStats.winRate + (1 - oppWr) - 0.5;
        const delta = empiricalBayesDelta(rec.win, rec.play, expected, 350);
        return { opp, delta };
      })
      .filter((x): x is { opp: PatchChampionInfo; delta: StatDeltaDetail } => x !== null)
      .sort((a, b) => a.delta.smoothedDelta - b.delta.smoothedDelta);

    for (const w of worst.slice(0, 2)) {
      if (w.delta.smoothedDelta >= -0.008) break;
      seen.add(w.opp.id);
      bans.push({
        championId: w.opp.id,
        zhName: w.opp.zhName,
        enName: w.opp.enName,
        iconUrl: w.opp.iconUrl,
        role: myRole,
        threatScore: Math.round(clamp(70 + Math.abs(w.delta.smoothedDelta) * 800, 50, 99)),
        reason: `克制你预选${myHover.zhName} (${formatPctDelta(w.delta.smoothedDelta)})`,
      });
    }
  }

  // 2. Direct counter against ally primary partner hover (Sup for Bot, Bot for Sup, Jungle for Top/Mid, etc.)
  const partnerStats = getRoleStats(partnerChamp, partnerRole ?? 'UTILITY');
  if (partnerChamp && partnerRole && partnerStats && bans.length < 3) {
    const worstPartner = Object.entries(partnerStats.counters)
      .map(([cidStr, rec]) => {
        const cid = Number(cidStr);
        const opp = patch.champions[cid];
        if (!opp || unavailable.has(cid) || seen.has(cid) || rec.play < 120) return null;
        const oppWr = getRoleStats(opp, partnerRole)?.winRate ?? 0.5;
        const expected = partnerStats.winRate + (1 - oppWr) - 0.5;
        const delta = empiricalBayesDelta(rec.win, rec.play, expected, 350);
        return { opp, delta };
      })
      .filter((x): x is { opp: PatchChampionInfo; delta: StatDeltaDetail } => x !== null)
      .sort((a, b) => a.delta.smoothedDelta - b.delta.smoothedDelta);

    const topThreat = worstPartner[0];
    if (topThreat && topThreat.delta.smoothedDelta < -0.01) {
      seen.add(topThreat.opp.id);
      bans.push({
        championId: topThreat.opp.id,
        zhName: topThreat.opp.zhName,
        enName: topThreat.opp.enName,
        iconUrl: topThreat.opp.iconUrl,
        role: partnerRole,
        threatScore: Math.round(clamp(68 + Math.abs(topThreat.delta.smoothedDelta) * 800, 50, 98)),
        reason: `压制己方${partnerChamp.zhName} (${formatPctDelta(topThreat.delta.smoothedDelta)})`,
      });
    }
  }

  // 3. Fill remaining with highest-pressure meta bans in myRole (+ support for BOTTOM, bot for UTILITY)
  const threatSources: Array<{ id: number; role: Role }> = getRolePool(patch, myRole).map((id) => ({ id, role: myRole }));
  if (myRole === 'BOTTOM') {
    for (const id of getRolePool(patch, 'UTILITY')) {
      threatSources.push({ id, role: 'UTILITY' });
    }
  } else if (myRole === 'UTILITY') {
    for (const id of getRolePool(patch, 'BOTTOM')) {
      threatSources.push({ id, role: 'BOTTOM' });
    }
  }

  const metaThreats = threatSources
    .filter(({ id }) => !unavailable.has(id) && !seen.has(id))
    .map(({ id, role }) => {
      const c = patch.champions[id];
      const rs = getRoleStats(c, role);
      const wr = rs?.winRate ?? 0.5;
      const tier = rs?.tier ?? 3;
      const banRate = rs?.banRate ?? (role === 'UTILITY' ? 0.05 : 0);
      const threat = (wr - 0.48) * 900 + (3 - tier) * 10 + banRate * 120;
      const styleText =
        role === 'UTILITY'
          ? formatSupportStyleZh(getChampTags(c).supportStyle)
          : `${ROLE_LABELS_ZH[role]}强势`;
      return {
        championId: id,
        zhName: c.zhName,
        enName: c.enName,
        iconUrl: c.iconUrl,
        role,
        threatScore: Math.round(clamp(55 + threat * 0.7, 50, 96)),
        reason: `版本高危${styleText} (${(wr * 100).toFixed(1)}% 胜率)`,
      };
    })
    .sort((a, b) => b.threatScore - a.threatScore);

  for (const t of metaThreats) {
    if (bans.length >= 3) break;
    if (seen.has(t.championId)) continue;
    seen.add(t.championId);
    bans.push(t);
  }

  return bans;
}

export function analyzeDraft(
  draft: DraftState,
  patch: PatchSnapshot,
  options: ScoringOptions,
): QuantAnalysisResult {
  if (
    draft.gameMode === 'aram' ||
    draft.gameMode === 'aram-mayhem' ||
    draft.gameMode === 'arena'
  ) {
    return analyzeModePoolFill(draft, patch, options);
  }
  return {
    ...analyzeDraftQuant(draft, patch, options),
    gameMode: 'sr-draft',
  };
}
