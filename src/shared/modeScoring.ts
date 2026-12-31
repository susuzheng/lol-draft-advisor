import {
  BanSuggestion,
  DraftSlot,
  DraftState,
  GameModeKind,
  PatchChampionInfo,
  PatchSnapshot,
  QuantAnalysisResult,
  QuantCandidate,
  ReasonPill,
  SwapVerdict,
} from './types';
import { getChampTags, CombinedChampTags } from './championTags';
import { ScoringOptions, empiricalBayesDelta } from './scoringEngine';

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

function isMarksmanDps(champ: PatchChampionInfo, tags: CombinedChampTags): boolean {
  if (tags.bot) {
    return !tags.bot.isApc && tags.bot.damageType !== 'AP';
  }
  return champ.tags.includes('Marksman') && tags.damageType !== 'AP';
}

function isSquishyMage(champ: PatchChampionInfo, tags: CombinedChampTags): boolean {
  if (tags.frontlineTank >= 2) return false;
  if (tags.supportStyle === 'ENCHANTER' || tags.supportStyle === 'WARDEN') return false;
  return champ.tags.includes('Mage') || (Boolean(tags.bot?.isApc) && tags.damageType === 'AP');
}

function isPureTank(champ: PatchChampionInfo, tags: CombinedChampTags): boolean {
  return (
    tags.frontlineTank >= 3 &&
    !tags.bot &&
    !champ.tags.includes('Marksman') &&
    !champ.tags.includes('Mage') &&
    !champ.tags.includes('Fighter')
  );
}

function isEngageChamp(tags: CombinedChampTags): boolean {
  return (
    tags.supportStyle === 'ENGAGE' ||
    tags.supportStyle === 'HOOK' ||
    tags.pickCC >= 3 ||
    (tags.pickCC >= 2 && (tags.frontlineTank >= 2 || tags.diveThreat >= 2))
  );
}

function isWaveclearChamp(champ: PatchChampionInfo, tags: CombinedChampTags): boolean {
  const style = tags.bot?.laneStyle ?? tags.solo.laneStyle;
  if (style === 'WAVECLEAR' || style === 'POKE') return true;
  return champ.tags.includes('Mage') && tags.pokeRange >= 2;
}

const MAYHEM_HIGH_CEILING_KEYS = new Set([
  // On-hit / Attack-speed / Reset hypercarries
  'Jinx', 'Kaisa', 'Vayne', 'KogMaw', 'Twitch', 'Varus', 'Aphelios', 'Zeri', 'Smolder', 'Tristana', 'Belveth', 'MasterYi', 'Kindred', 'Yunara',
  // Drain-tank / Bruiser / Scaling juggernauts
  'Swain', 'Vladimir', 'Mordekaiser', 'Aatrox', 'Darius', 'Volibear', 'DrMundo', 'Chogath', 'Sion', 'Zac', 'Illaoi', 'Briar', 'Kayn', 'Sylas', 'Warwick', 'Gwen', 'Lillia',
  // Scaling / Combo mages & reset assassins
  'Cassiopeia', 'Ryze', 'AurelionSol', 'Brand', 'Karthus', 'Veigar', 'Katarina', 'Samira', 'Nilah', 'Yasuo', 'Yone', 'Akali', 'Ekko', 'Hwei', 'Viktor',
]);

function mayhemAugmentAdjustment(champ: PatchChampionInfo, tags: CombinedChampTags): { score: number; reason?: string } {
  if (MAYHEM_HIGH_CEILING_KEYS.has(champ.key)) {
    if (isMarksmanDps(champ, tags)) {
      return { score: 0.24, reason: '海克斯攻速/暴击上限极高' };
    }
    if (tags.frontlineTank >= 2) {
      return { score: 0.22, reason: '海克斯肉装/续航上限极高' };
    }
    return { score: 0.20, reason: '海克斯强化收益极高' };
  }
  if (isMarksmanDps(champ, tags) && (tags.bot?.tankShred ?? tags.solo.tankShred) >= 2) {
    return { score: 0.14, reason: '海克斯输出强化适配' };
  }
  if (tags.supportStyle === 'ENCHANTER') {
    return { score: 0.10, reason: '海克斯护盾/治疗强化适配' };
  }
  if (tags.frontlineTank >= 3) {
    return { score: 0.12, reason: '海克斯双抗/控制强化适配' };
  }
  if (champ.tags.includes('Fighter')) {
    return { score: 0.08 };
  }
  if (isSquishyMage(champ, tags) && tags.pokeRange >= 3) {
    return { score: 0.06 };
  }
  return { score: -0.02 };
}

function getAramRecommendedSpells(champ: PatchChampionInfo, tags: CombinedChampTags): string[] {
  if (tags.frontlineTank >= 2 || champ.tags.includes('Fighter') || champ.tags.includes('Assassin')) {
    return ['闪现', '雪球'];
  }
  if (tags.supportStyle === 'ENCHANTER') {
    return ['闪现', '虚弱'];
  }
  if (isMarksmanDps(champ, tags)) {
    return ['闪现', '屏障'];
  }
  if (isSquishyMage(champ, tags)) {
    return ['闪现', '疾跑'];
  }
  return ['闪现', '雪球'];
}

function analyzeAramPoolFill(
  draft: DraftState,
  patch: PatchSnapshot,
  options: ScoringOptions,
  mode: 'aram' | 'aram-mayhem',
  t0: number,
): QuantAnalysisResult {
  const isMayhem = mode === 'aram-mayhem';
  const mySlot: DraftSlot | null = draft.myTeam.find((s) => s.cellId === draft.localPlayerCellId) ?? null;
  const currentChampionId =
    mySlot && mySlot.effectiveChampionId > 0 && patch.champions[mySlot.effectiveChampionId]
      ? mySlot.effectiveChampionId
      : undefined;

  const allies = draft.myTeam.filter(
    (s) => s.cellId !== draft.localPlayerCellId && s.effectiveChampionId > 0 && patch.champions[s.effectiveChampionId],
  );
  const teammateChampIds = new Set<number>(allies.map((s) => s.effectiveChampionId));
  const excludedSet = new Set<number>(options.excludedIds ?? []);

  // Build pool strictly from selectable options: current + bench (or 1..15 personal card choices when bench empty)
  const poolSourceMap = new Map<number, 'current' | 'bench' | 'open'>();
  if (currentChampionId) {
    poolSourceMap.set(currentChampionId, 'current');
  }
  const benchIds = (draft.benchChampionIds ?? []).filter((id) => id > 0 && Boolean(patch.champions[id]));
  if (benchIds.length > 0) {
    for (const id of benchIds) {
      if (!poolSourceMap.has(id)) poolSourceMap.set(id, 'bench');
    }
  } else {
    const pickable = (draft.pickableChampionIds ?? []).filter((id) => id > 0 && Boolean(patch.champions[id]));
    if (pickable.length >= 1 && pickable.length <= 15) {
      for (const id of pickable) {
        if (!poolSourceMap.has(id)) poolSourceMap.set(id, 'bench');
      }
    }
  }

  // Filter out teammate-held champs & excludedIds, NEVER exclude currentChampionId
  const poolEntries: Array<{ id: number; source: 'current' | 'bench' | 'open' }> = [];
  for (const [id, source] of poolSourceMap.entries()) {
    if (id !== currentChampionId) {
      if (teammateChampIds.has(id)) continue;
      if (excludedSet.has(id)) continue;
    }
    poolEntries.push({ id, source });
  }

  if (poolEntries.length === 0) {
    return {
      patch: patch.shortPatch,
      elapsedMs: Number((performance.now() - t0).toFixed(2)),
      gameMode: mode,
      currentChampionId,
      swapVerdict: undefined,
      myRole: 'MIDDLE',
      myRoleSource: 'default',
      isBlindPick: true,
      weights: isMayhem
        ? { meta: 0.36, synergy: 0.0, lane: 0.0, comp: 0.44, blind: 0.20 }
        : { meta: 0.42, synergy: 0.0, lane: 0.0, comp: 0.50, blind: 0.08 },
      primaryPartnerSlot: null,
      primaryPartnerRole: null,
      enemyLaneSlot: null,
      allySupportSlot: null,
      enemyBotSlot: null,
      enemySupportSlot: null,
      inferredEnemies: [],
      candidates: [],
      banSuggestions: [],
      compWarnings: ['等待选定初始英雄或备选池出现…'],
      teamDamageSummary: {
        allyAdCount: 0,
        allyApCount: 0,
        enemyTankScore: 0,
        enemyDiveScore: 0,
        enemyPickCcScore: 0,
        allyPeelScore: 0,
      },
    };
  }

  // Analyze 4 teammates
  let allyTankCount = 0;
  let allyEngageCount = 0;
  let allyAdCount = 0;
  let allyApCount = 0;
  let effectiveAd = 0;
  let effectiveAp = 0;
  let allyMarksmanDpsCount = 0;
  let allyEnchanterCount = 0;
  let allyWaveclearCount = 0;
  let allyPokeCount = 0;
  let allySquishyMageCount = 0;
  let allyZeroDmgTankCount = 0;
  let allyPeelScore = 0;
  let allyCarryCount = 0;

  for (const s of allies) {
    const c = patch.champions[s.effectiveChampionId];
    if (!c) continue;
    const t = getChampTags(c);
    if (t.frontlineTank >= 2) allyTankCount++;
    if (isEngageChamp(t)) allyEngageCount++;
    if (t.damageType === 'AD') {
      allyAdCount++;
      effectiveAd += 1;
    } else if (t.damageType === 'AP') {
      allyApCount++;
      effectiveAp += 1;
    } else {
      effectiveAd += 0.5;
      effectiveAp += 0.5;
    }
    const marksman = isMarksmanDps(c, t);
    const sqMage = isSquishyMage(c, t);
    if (marksman) allyMarksmanDpsCount++;
    if (sqMage) allySquishyMageCount++;
    if (marksman || sqMage) allyCarryCount++;
    if (t.supportStyle === 'ENCHANTER') allyEnchanterCount++;
    if (isPureTank(c, t)) allyZeroDmgTankCount++;
    if (isWaveclearChamp(c, t)) allyWaveclearCount++;
    if (t.pokeRange >= 3 || (t.bot?.laneStyle ?? t.solo.laneStyle) === 'POKE') allyPokeCount++;
    allyPeelScore += t.peelStrength;
  }

  const allyCount = allies.length;
  const missingFrontline = allyCount >= 2 && allyTankCount === 0;
  const missingEngage = allyCount >= 2 && allyEngageCount === 0;
  const missingSustainedAd = allyCount >= 2 && allyMarksmanDpsCount === 0 && effectiveAd < 1.25;
  const missingAp = allyCount >= 2 && effectiveAp < 0.8;
  const missingWaveclear = allyCount >= 2 && allyWaveclearCount === 0;
  const missingPeel = allyCount >= 2 && allyCarryCount >= 2 && allyEnchanterCount === 0 && allyPeelScore <= 2;
  const tooManySquishyMages = allySquishyMageCount >= 3;
  const tooManyPureTanks = allyZeroDmgTankCount >= 2;

  const compWarnings: string[] = [];
  if (missingFrontline && missingEngage) {
    compWarnings.push('缺前排开团');
  } else if (missingFrontline) {
    compWarnings.push('缺前排坦克');
  } else if (missingEngage) {
    compWarnings.push('缺开团先手');
  }
  if (missingSustainedAd) compWarnings.push('缺持续AD');
  if (missingAp) compWarnings.push('缺AP伤害');
  if (missingWaveclear) compWarnings.push('缺清线消耗');
  if (missingPeel) compWarnings.push('多核缺保护/软辅');
  if (tooManySquishyMages) compWarnings.push(`法师已达${allySquishyMageCount}名，慎再叠脆皮AP`);
  if (tooManyPureTanks) compWarnings.push(`纯坦已达${allyZeroDmgTankCount}名，避免输出刮痧`);
  if (allyCount >= 3 && allyPokeCount === 0 && missingWaveclear) {
    compWarnings.push('手偏短，需找雪球/强开机会');
  }

  const weights = isMayhem
    ? { meta: 0.36, synergy: 0.0, lane: 0.0, comp: 0.44, blind: 0.20 }
    : { meta: 0.42, synergy: 0.0, lane: 0.0, comp: 0.50, blind: 0.08 };

  const candidates: QuantCandidate[] = [];
  for (const { id, source } of poolEntries) {
    const cand = patch.champions[id];
    if (!cand) continue;
    const aram = cand.aramStats;
    const tags = getChampTags(cand);
    const reasons: ReasonPill[] = [];
    const compReasons: Array<{ score: number; text: string; tone: ReasonPill['tone'] }> = [];

    // 1. Live ARAM meta
    const winRate = aram?.winRate ?? 0.5;
    const pickRate = aram?.pickRate ?? 0.03;
    const tier = aram?.tier ?? 3;
    const rank = aram?.rank ?? 99;
    const rankDelta = aram?.rankDelta ?? 0;

    const wrPart = clamp((winRate - 0.5) / 0.055, -1, 1);
    const tierPart = clamp((3 - tier) / 2, -0.8, 0.9);
    const momentumPart = clamp(rankDelta / 15, -0.2, 0.2);
    const metaScore = clamp(wrPart * 0.65 + tierPart * 0.25 + momentumPart * 0.1, -1, 1);

    if (tier === 1) {
      reasons.push({ tone: 'info', text: `乱斗T1 (${(winRate * 100).toFixed(1)}%)` });
    } else if (rankDelta >= 6) {
      reasons.push({ tone: 'good', text: `版本上升 ↑${rankDelta}名` });
    }

    // 2. Team comp gap fill score
    let compScore = 0;
    const candMarksman = isMarksmanDps(cand, tags);
    const candSquishyMage = isSquishyMage(cand, tags);
    const candPureTank = isPureTank(cand, tags);
    const candEngage = isEngageChamp(tags);
    const candWaveclear = isWaveclearChamp(cand, tags);

    if (missingFrontline) {
      if (tags.frontlineTank >= 3) {
        compScore += 0.65;
        compReasons.push({ score: 0.65, tone: 'good', text: '补唯一前排' });
      } else if (tags.frontlineTank === 2) {
        compScore += 0.38;
        compReasons.push({ score: 0.38, tone: 'good', text: '补前排坦度' });
      }
    }
    if (missingEngage && candEngage) {
      const add = missingFrontline && tags.frontlineTank >= 3 ? 0.20 : 0.38;
      compScore += add;
      compReasons.push({
        score: add,
        tone: 'good',
        text: missingFrontline && tags.frontlineTank >= 3 ? '兼具先手开团' : '补开团先手',
      });
    }
    if (missingSustainedAd) {
      if (candMarksman) {
        compScore += 0.56;
        compReasons.push({ score: 0.56, tone: 'good', text: '补持续AD' });
      } else if (tags.damageType === 'AD') {
        compScore += 0.24;
        compReasons.push({ score: 0.24, tone: 'good', text: '补物理伤害' });
      }
    }
    if (missingAp) {
      if (tags.damageType === 'AP') {
        compScore += 0.48;
        compReasons.push({ score: 0.48, tone: 'good', text: '补AP伤害' });
      } else if (tags.damageType === 'HYBRID') {
        compScore += 0.28;
        compReasons.push({ score: 0.28, tone: 'good', text: '混伤补魔抗压力' });
      }
    }
    if (missingWaveclear && candWaveclear) {
      compScore += 0.34;
      compReasons.push({ score: 0.34, tone: 'good', text: '补清线消耗' });
    }
    if (missingPeel) {
      if (tags.supportStyle === 'ENCHANTER') {
        compScore += 0.42;
        compReasons.push({ score: 0.42, tone: 'good', text: '补软辅保排' });
      } else if (tags.supportStyle === 'WARDEN' || tags.peelStrength >= 3) {
        compScore += 0.30;
        compReasons.push({ score: 0.30, tone: 'good', text: '补反手保排' });
      }
    }

    // Stacking penalties
    if (tooManySquishyMages && candSquishyMage) {
      compScore -= 0.56;
      compReasons.push({ score: -0.56, tone: 'bad', text: `第${allySquishyMageCount + 1}脆皮法，阵容失衡` });
    } else if (allySquishyMageCount >= 2 && candSquishyMage && missingFrontline) {
      compScore -= 0.22;
      compReasons.push({ score: -0.22, tone: 'warn', text: '脆皮法偏多缺前排' });
    }
    if (tooManyPureTanks && candPureTank) {
      compScore -= 0.46;
      compReasons.push({ score: -0.46, tone: 'bad', text: `第${allyZeroDmgTankCount + 1}纯坦克，输出刮痧` });
    }
    if (missingFrontline && allyMarksmanDpsCount >= 2 && tags.frontlineTank === 0 && candMarksman) {
      compScore -= 0.24;
      compReasons.push({ score: -0.24, tone: 'warn', text: '多AD无前排，容错偏低' });
    }

    compScore = clamp(compScore, -1, 1);

    // 3. Mayhem augment ceiling OR general ARAM versatility in breakdown.blind
    let blindScore = 0;
    if (isMayhem) {
      const aug = mayhemAugmentAdjustment(cand, tags);
      blindScore = clamp(aug.score * 2.8, -0.5, 0.85);
      if (aug.reason) {
        reasons.push({ tone: 'info', text: aug.reason });
      }
    } else {
      const versatility =
        (tags.pokeRange >= 2 ? 0.22 : 0) +
        (tags.frontlineTank >= 2 ? 0.22 : 0) +
        (tags.pickCC >= 2 ? 0.18 : 0) +
        (tags.peelStrength >= 2 ? 0.15 : 0) -
        (tags.frontlineTank === 0 && tags.pokeRange === 0 && tags.pickCC <= 1 ? 0.25 : 0);
      blindScore = clamp(versatility, -0.5, 0.75);
    }

    for (const cr of compReasons.sort((a, b) => Math.abs(b.score) - Math.abs(a.score))) {
      reasons.push({ tone: cr.tone, text: cr.text });
    }

    const combined =
      metaScore * weights.meta +
      compScore * weights.comp +
      blindScore * weights.blind;
    const finalScore = Math.round(clamp(72 + combined * 28, 30, 99) * 10) / 10;

    const sortedReasons = reasons
      .sort((a, b) => {
        const order = { good: 0, bad: 1, warn: 2, info: 3 };
        return order[a.tone] - order[b.tone];
      })
      .slice(0, 4);

    const laneStyle = tags.bot?.laneStyle ?? tags.solo.laneStyle;

    candidates.push({
      championId: id,
      role: 'MIDDLE',
      key: cand.key,
      zhName: cand.zhName,
      enName: cand.enName,
      iconUrl: cand.iconUrl,
      isApc: Boolean(tags.bot?.isApc),
      damageType: tags.damageType,
      laneStyle,
      tier,
      rank,
      rankDelta,
      patchWinRate: winRate,
      patchPickRate: pickRate,
      score: finalScore,
      breakdown: {
        meta: Number((metaScore * 100).toFixed(0)),
        synergy: 0,
        lane: 0,
        comp: Number((compScore * 100).toFixed(0)),
        blind: Number((blindScore * 100).toFixed(0)),
      },
      reasons: sortedReasons,
      recommendedSpells: getAramRecommendedSpells(cand, tags),
      poolSource: source,
      compFillScore: Math.round(compScore * 100),
    });
  }

  candidates.sort((a, b) => b.score - a.score || b.patchWinRate - a.patchWinRate);

  const swapVerdict = buildAramSwapVerdict(candidates, currentChampionId);

  // Keep currentChampionId inside returned candidates list even if pool > 12
  let finalCandidates = candidates.slice(0, 12);
  if (currentChampionId && !finalCandidates.some((c) => c.championId === currentChampionId)) {
    const curCand = candidates.find((c) => c.championId === currentChampionId);
    if (curCand) {
      finalCandidates = [...finalCandidates.slice(0, 11), curCand];
    }
  }

  return {
    patch: patch.shortPatch,
    elapsedMs: Number((performance.now() - t0).toFixed(2)),
    gameMode: mode,
    currentChampionId,
    swapVerdict,
    myRole: 'MIDDLE',
    myRoleSource: 'default',
    isBlindPick: true,
    weights,
    primaryPartnerSlot: null,
    primaryPartnerRole: null,
    enemyLaneSlot: null,
    allySupportSlot: null,
    enemyBotSlot: null,
    enemySupportSlot: null,
    inferredEnemies: [],
    candidates: finalCandidates,
    banSuggestions: [],
    compWarnings,
    teamDamageSummary: {
      allyAdCount,
      allyApCount,
      enemyTankScore: 0,
      enemyDiveScore: 0,
      enemyPickCcScore: 0,
      allyPeelScore,
    },
  };
}

function buildAramSwapVerdict(
  candidates: QuantCandidate[],
  currentChampionId: number | undefined,
): SwapVerdict | undefined {
  if (candidates.length === 0) return undefined;
  const top = candidates[0];
  const cur = currentChampionId ? candidates.find((c) => c.championId === currentChampionId) : undefined;
  const topReason =
    top.reasons.find((r) => r.tone === 'good' && r.text.startsWith('补'))?.text ??
    top.reasons.find((r) => r.tone === 'good')?.text ??
    '综合最优';

  if (!currentChampionId || !cur) {
    return {
      action: 'pick',
      targetChampionId: top.championId,
      scoreDiff: 0,
      summary: `建议选 → ${top.zhName}（${topReason}）`,
    };
  }

  const diff = Number((top.score - cur.score).toFixed(1));
  if (candidates.length === 1 && top.championId === currentChampionId) {
    return {
      action: 'keep',
      targetChampionId: currentChampionId,
      currentChampionId,
      scoreDiff: 0,
      summary: '备选池暂无可换英雄',
    };
  }
  if (top.championId === currentChampionId) {
    return {
      action: 'keep',
      targetChampionId: currentChampionId,
      currentChampionId,
      scoreDiff: 0,
      summary: `建议保留 ${cur.zhName}（备选池最优）`,
    };
  }

  if (diff < 2.5) {
    return {
      action: 'keep',
      targetChampionId: currentChampionId,
      currentChampionId,
      scoreDiff: diff,
      summary: `建议保留 ${cur.zhName}（与 ${top.zhName} 差 ${diff.toFixed(1)}分，可按手感选）`,
    };
  }

  return {
    action: 'swap',
    targetChampionId: top.championId,
    currentChampionId,
    scoreDiff: diff,
    summary: `建议换 → ${top.zhName}（${topReason} +${diff.toFixed(1)}分）`,
  };
}

function classifyArenaArchetype(champ: PatchChampionInfo, tags: CombinedChampTags) {
  const marksman = isMarksmanDps(champ, tags);
  const enchanter = tags.supportStyle === 'ENCHANTER';
  const pureTank = isPureTank(champ, tags);
  const wardenOrTank = pureTank || tags.supportStyle === 'WARDEN' || tags.frontlineTank >= 3;
  const bruiser = !marksman && !pureTank && (champ.tags.includes('Fighter') || tags.frontlineTank === 2);
  const mage = isSquishyMage(champ, tags);
  const assassin = !marksman && !bruiser && !wardenOrTank && champ.tags.includes('Assassin');
  const carry = marksman || (mage && !enchanter);
  return { marksman, enchanter, pureTank, wardenOrTank, bruiser, mage, assassin, carry };
}

function arenaArchetypePairing(
  cand: PatchChampionInfo,
  cTags: CombinedChampTags,
  partner: PatchChampionInfo,
  pTags: CombinedChampTags,
): { score: number; reason?: ReasonPill } {
  const c = classifyArenaArchetype(cand, cTags);
  const p = classifyArenaArchetype(partner, pTags);

  let score = 0;
  let primaryReason: ReasonPill | undefined;

  if ((c.carry && (p.enchanter || p.wardenOrTank)) || ((c.enchanter || c.wardenOrTank) && p.carry)) {
    score += 0.55;
    primaryReason = { tone: 'good', text: '输出+保排/前排经典双排' };
  } else if ((c.bruiser && p.enchanter) || (c.enchanter && p.bruiser)) {
    score += 0.50;
    primaryReason = { tone: 'good', text: '战辅双排拉扯续航极强' };
  } else if (c.bruiser && p.bruiser) {
    score += 0.36;
    primaryReason = { tone: 'good', text: '双战士正面接管力强' };
  } else if (c.enchanter && p.enchanter) {
    score -= 0.55;
    primaryReason = { tone: 'bad', text: '双软辅严重缺伤害' };
  } else if (c.pureTank && p.pureTank) {
    score -= 0.32;
    primaryReason = { tone: 'warn', text: '双纯坦易缺爆发收割' };
  } else if ((c.assassin && p.wardenOrTank) || (c.wardenOrTank && p.assassin)) {
    score += 0.30;
    primaryReason = { tone: 'good', text: '先手控制衔接刺客爆发' };
  } else if (c.carry && p.carry && c.mage && p.mage) {
    score -= 0.14;
    primaryReason = { tone: 'warn', text: '双脆皮法易被突进秒' };
  }

  // Damage type diversity (AD + AP split!)
  if (
    (cTags.damageType === 'AD' && pTags.damageType === 'AP') ||
    (cTags.damageType === 'AP' && pTags.damageType === 'AD')
  ) {
    score += 0.25;
    if (!primaryReason) {
      primaryReason = { tone: 'good', text: 'AD+AP混伤难被针对出装' };
    }
  } else if (cTags.damageType === 'HYBRID' || pTags.damageType === 'HYBRID') {
    score += 0.15;
  } else if (cTags.damageType === pTags.damageType && !(c.bruiser && p.bruiser)) {
    score -= 0.10;
  }

  return { score: clamp(score, -1, 1), reason: primaryReason };
}

function analyzeArenaPoolFill(
  draft: DraftState,
  patch: PatchSnapshot,
  options: ScoringOptions,
  t0: number,
): QuantAnalysisResult {
  const mySlot: DraftSlot | null = draft.myTeam.find((s) => s.cellId === draft.localPlayerCellId) ?? null;
  const currentChampionId =
    mySlot && mySlot.effectiveChampionId > 0 && patch.champions[mySlot.effectiveChampionId]
      ? mySlot.effectiveChampionId
      : undefined;

  const partnerSlot: DraftSlot | null = draft.myTeam.find((s) => s.cellId !== draft.localPlayerCellId) ?? null;
  const partnerId =
    partnerSlot && partnerSlot.effectiveChampionId > 0 && patch.champions[partnerSlot.effectiveChampionId]
      ? partnerSlot.effectiveChampionId
      : undefined;
  const partnerChamp = partnerId ? patch.champions[partnerId] ?? null : null;
  const partnerTags = partnerChamp ? getChampTags(partnerChamp) : null;

  const banSet = new Set<number>(draft.bans.filter((id) => id > 0));
  const excludedSet = new Set<number>(options.excludedIds ?? []);

  // Pool selection: bench+current -> pickable -> all Arena-ranked
  const poolSourceMap = new Map<number, 'current' | 'bench' | 'open'>();
  const benchIds = (draft.benchChampionIds ?? []).filter((id) => id > 0 && Boolean(patch.champions[id]));
  const pickableIds = (draft.pickableChampionIds ?? []).filter((id) => id > 0 && Boolean(patch.champions[id]));

  if (benchIds.length > 0) {
    if (currentChampionId) poolSourceMap.set(currentChampionId, 'current');
    for (const id of benchIds) {
      if (!poolSourceMap.has(id)) poolSourceMap.set(id, 'bench');
    }
  } else if (pickableIds.length > 0) {
    if (currentChampionId) poolSourceMap.set(currentChampionId, 'current');
    for (const id of pickableIds) {
      if (!poolSourceMap.has(id)) poolSourceMap.set(id, 'open');
    }
  } else {
    if (currentChampionId) poolSourceMap.set(currentChampionId, 'current');
    for (const c of Object.values(patch.champions)) {
      if (c.arenaStats && c.arenaStats.play > 0 && !poolSourceMap.has(c.id)) {
        poolSourceMap.set(c.id, 'open');
      }
    }
  }

  let allyAdCount = 0;
  let allyApCount = 0;
  let allyPeelScore = 0;
  if (partnerTags) {
    if (partnerTags.damageType === 'AD') allyAdCount++;
    else if (partnerTags.damageType === 'AP') allyApCount++;
    allyPeelScore += partnerTags.peelStrength;
  }

  const compWarnings: string[] = [];
  if (partnerChamp && partnerTags) {
    const pArch = classifyArenaArchetype(partnerChamp, partnerTags);
    if (pArch.enchanter) {
      compWarnings.push(`搭档${partnerChamp.zhName}为软辅，优先补大核/重装战士打输出`);
    } else if (pArch.pureTank) {
      compWarnings.push(`搭档${partnerChamp.zhName}为纯坦克，建议补持续C位或法核`);
    } else if (partnerTags.damageType === 'AD') {
      compWarnings.push(`搭档偏AD，补AP或混伤更难被对手出护甲`);
    } else if (partnerTags.damageType === 'AP') {
      compWarnings.push(`搭档偏AP，补AD或混伤更难被对手堆魔抗`);
    }
  } else {
    compWarnings.push('搭档尚未亮英雄，暂按版本 Arena 吃鸡/前四综合排序');
  }

  const weights = partnerChamp
    ? { meta: 0.44, synergy: 0.36, lane: 0.0, comp: 0.20, blind: 0.0 }
    : { meta: 0.88, synergy: 0.0, lane: 0.0, comp: 0.12, blind: 0.0 };

  const candidates: QuantCandidate[] = [];
  for (const [id, source] of poolSourceMap.entries()) {
    if (id !== currentChampionId) {
      if (banSet.has(id) || excludedSet.has(id) || id === partnerId) continue;
    }
    const cand = patch.champions[id];
    const arena = cand?.arenaStats;
    if (!cand || !arena || arena.play <= 0) continue;

    const tags = getChampTags(cand);
    const reasons: ReasonPill[] = [];

    // 1. Arena meta: top-4 winRate + 1st-place rate + avgPlace + tier
    const top4Part = clamp((arena.winRate - 0.5) / 0.08, -1, 1);
    const firstPart = clamp((arena.firstPlaceRate - 0.125) / 0.06, -1, 1);
    const placePart = clamp((4.5 - arena.avgPlace) / 0.7, -1, 1);
    const tierPart = clamp((3 - arena.tier) / 2, -0.8, 0.9);
    const metaScore = clamp(top4Part * 0.35 + firstPart * 0.25 + placePart * 0.25 + tierPart * 0.15, -1, 1);

    if (arena.tier === 1) {
      reasons.push({ tone: 'info', text: `斗魂T1 吃鸡${(arena.firstPlaceRate * 100).toFixed(1)}%` });
    } else if (arena.firstPlaceRate >= 0.17) {
      reasons.push({ tone: 'good', text: `高吃鸡率 ${(arena.firstPlaceRate * 100).toFixed(1)}%` });
    }

    // 2. Partner 2v2 synergy + archetype pairing
    let synScore = 0;
    let compScore = 0;
    let synergyStats;
    if (partnerChamp && partnerId && partnerTags) {
      const pairing = arenaArchetypePairing(cand, tags, partnerChamp, partnerTags);
      compScore = pairing.score;
      if (pairing.reason) {
        reasons.push(pairing.reason);
      }

      const direct = arena.synergies[partnerId];
      const reverse = partnerChamp.arenaStats?.synergies[id];
      const rec = direct && direct.play >= 25 ? direct : reverse && reverse.play >= 25 ? reverse : undefined;

      if (rec) {
        const expectedTop4 = clamp(arena.winRate + (partnerChamp.arenaStats?.winRate ?? 0.5) - 0.5, 0.25, 0.75);
        synergyStats = empiricalBayesDelta(rec.win, rec.play, expectedTop4, 250);
        const expectedPlace = clamp(arena.avgPlace + (partnerChamp.arenaStats?.avgPlace ?? 4.5) - 4.5, 2.5, 6.5);
        const recAvgPlace = rec.totalPlace / rec.play;
        const placeDelta = (rec.play / (rec.play + 250)) * (expectedPlace - recAvgPlace);
        const statPart = clamp((synergyStats.smoothedDelta / 0.05) * 0.6 + (placeDelta / 0.45) * 0.4, -1, 1);
        synScore = clamp(statPart * 0.78 + compScore * 0.22, -1, 1);

        if (synergyStats.smoothedDelta >= 0.015) {
          reasons.push({
            tone: 'good',
            text: `搭${partnerChamp.zhName} ${formatPctDelta(synergyStats.smoothedDelta)} (${formatGames(rec.play)}局)`,
          });
        } else if (synergyStats.smoothedDelta <= -0.02) {
          reasons.push({
            tone: 'warn',
            text: `搭${partnerChamp.zhName}略弱 ${formatPctDelta(synergyStats.smoothedDelta)}`,
          });
        }
      } else {
        synScore = clamp(compScore * 0.65, -1, 1);
      }
    }

    const combined =
      metaScore * weights.meta +
      synScore * weights.synergy +
      compScore * weights.comp;
    const finalScore = Math.round(clamp(72 + combined * 28, 30, 99) * 10) / 10;

    const sortedReasons = reasons
      .sort((a, b) => {
        const order = { good: 0, bad: 1, warn: 2, info: 3 };
        return order[a.tone] - order[b.tone];
      })
      .slice(0, 4);

    candidates.push({
      championId: id,
      role: 'MIDDLE',
      key: cand.key,
      zhName: cand.zhName,
      enName: cand.enName,
      iconUrl: cand.iconUrl,
      isApc: Boolean(tags.bot?.isApc),
      damageType: tags.damageType,
      laneStyle: tags.bot?.laneStyle ?? tags.solo.laneStyle,
      tier: arena.tier,
      rank: arena.rank,
      rankDelta: 0,
      patchWinRate: arena.winRate,
      patchPickRate: arena.pickRate,
      score: finalScore,
      breakdown: {
        meta: Number((metaScore * 100).toFixed(0)),
        synergy: Number((synScore * 100).toFixed(0)),
        lane: 0,
        comp: Number((compScore * 100).toFixed(0)),
        blind: 0,
      },
      synergyPartnerName: partnerChamp?.zhName,
      synergyStats,
      reasons: sortedReasons,
      recommendedSpells: ['闪现', '逃跑'],
      poolSource: source,
      compFillScore: Math.round(compScore * 100),
      arenaFirstPlaceRate: arena.firstPlaceRate,
      arenaAvgPlace: arena.avgPlace,
    });
  }

  candidates.sort((a, b) => b.score - a.score || b.patchWinRate - a.patchWinRate);

  // Arena Ban suggestions
  const banSuggestions: BanSuggestion[] = Object.values(patch.champions)
    .filter((c) => c.arenaStats && c.arenaStats.play >= 500 && !banSet.has(c.id) && c.id !== partnerId)
    .map((c) => {
      const a = c.arenaStats!;
      const threat =
        (a.winRate - 0.48) * 500 +
        (a.firstPlaceRate - 0.125) * 600 +
        a.banRate * 250 +
        (3 - a.tier) * 8;
      return {
        championId: c.id,
        zhName: c.zhName,
        enName: c.enName,
        iconUrl: c.iconUrl,
        role: 'MIDDLE' as const,
        threatScore: Math.round(clamp(55 + threat * 0.5, 50, 99)),
        reason: `前四${(a.winRate * 100).toFixed(1)}% · 吃鸡${(a.firstPlaceRate * 100).toFixed(1)}% · Ban率${(a.banRate * 100).toFixed(1)}%`,
      };
    })
    .sort((a, b) => b.threatScore - a.threatScore)
    .slice(0, 3);

  let swapVerdict: SwapVerdict | undefined;
  if (candidates.length > 0) {
    const top = candidates[0];
    const cur = currentChampionId ? candidates.find((c) => c.championId === currentChampionId) : undefined;
    const diff = cur ? Number((top.score - cur.score).toFixed(1)) : 0;
    swapVerdict = {
      action: 'pick',
      targetChampionId: top.championId,
      currentChampionId,
      scoreDiff: diff,
      summary: partnerChamp
        ? `推荐选 → ${top.zhName}（搭${partnerChamp.zhName} · 均名${(top.arenaAvgPlace ?? 4.5).toFixed(2)}）`
        : `推荐选 → ${top.zhName}（吃鸡${((top.arenaFirstPlaceRate ?? 0) * 100).toFixed(1)}% · 均名${(top.arenaAvgPlace ?? 4.5).toFixed(2)}）`,
    };
  }

  let finalCandidates = candidates.slice(0, 12);
  if (currentChampionId && !finalCandidates.some((c) => c.championId === currentChampionId)) {
    const curCand = candidates.find((c) => c.championId === currentChampionId);
    if (curCand) {
      finalCandidates = [...finalCandidates.slice(0, 11), curCand];
    }
  }

  return {
    patch: patch.shortPatch,
    elapsedMs: Number((performance.now() - t0).toFixed(2)),
    gameMode: 'arena',
    currentChampionId,
    swapVerdict,
    myRole: 'MIDDLE',
    myRoleSource: 'default',
    isBlindPick: true,
    weights,
    primaryPartnerSlot: partnerSlot,
    primaryPartnerRole: null,
    enemyLaneSlot: null,
    allySupportSlot: null,
    enemyBotSlot: null,
    enemySupportSlot: null,
    inferredEnemies: [],
    candidates: finalCandidates,
    banSuggestions,
    compWarnings,
    teamDamageSummary: {
      allyAdCount,
      allyApCount,
      enemyTankScore: 0,
      enemyDiveScore: 0,
      enemyPickCcScore: 0,
      allyPeelScore,
    },
  };
}

export function analyzeModePoolFill(
  draft: DraftState,
  patch: PatchSnapshot,
  options: ScoringOptions,
): QuantAnalysisResult {
  const t0 = performance.now();
  const mode: GameModeKind =
    draft.gameMode === 'aram-mayhem' || draft.gameMode === 'arena'
      ? draft.gameMode
      : 'aram';

  if (mode === 'arena') {
    return analyzeArenaPoolFill(draft, patch, options, t0);
  }
  return analyzeAramPoolFill(draft, patch, options, mode, t0);
}
