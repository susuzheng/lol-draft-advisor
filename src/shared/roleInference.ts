import { ALL_ROLES, DraftSlot, DraftState, PatchSnapshot, Role } from './types';

function normalizedRoleProbs(championId: number, patch: PatchSnapshot): Record<Role, number> {
  const champ = patch.champions[championId];
  const probs: Record<Role, number> = { TOP: 0, JUNGLE: 0, MIDDLE: 0, BOTTOM: 0, UTILITY: 0 };
  if (!champ) {
    return { TOP: 0.2, JUNGLE: 0.2, MIDDLE: 0.2, BOTTOM: 0.2, UTILITY: 0.2 };
  }

  let sum = 0;
  for (const r of ALL_ROLES) {
    const val = Math.max(0, champ.roleRates?.[r] ?? 0);
    probs[r] = val;
    sum += val;
  }

  if (sum <= 0.001) {
    // Fallback heuristic if playrates are unavailable for a brand-new champion
    const rs = champ.roleStats;
    const rsSum = rs ? ALL_ROLES.reduce((acc, r) => acc + (rs[r]?.play ?? 0), 0) : 0;
    if (rs && rsSum > 0) {
      for (const r of ALL_ROLES) {
        probs[r] = (rs[r]?.play ?? 0) / rsSum;
      }
    } else if (champ.adcStats && !champ.supStats) probs.BOTTOM = 0.85;
    else if (champ.supStats && !champ.adcStats) probs.UTILITY = 0.85;
    else if (champ.tags.includes('Support')) probs.UTILITY = 0.6;
    else if (champ.tags.includes('Marksman')) probs.BOTTOM = 0.6;
    else if (champ.tags.includes('Tank')) probs.TOP = 0.5;
    else if (champ.tags.includes('Mage')) probs.MIDDLE = 0.5;
    else probs.JUNGLE = 0.5;
    sum = ALL_ROLES.reduce((acc, r) => acc + probs[r], 0);
  }

  // Convert to smoothed probabilities so impossible 0s still get tiny floor epsilon
  const eps = 0.002;
  const result: Record<Role, number> = { TOP: 0, JUNGLE: 0, MIDDLE: 0, BOTTOM: 0, UTILITY: 0 };
  const denom = sum + eps * ALL_ROLES.length;
  for (const r of ALL_ROLES) {
    result[r] = (probs[r] + eps) / denom;
  }
  return result;
}

function generatePermutations(roles: Role[], k: number): Role[][] {
  if (k === 0) return [[]];
  const out: Role[][] = [];
  const used = new Array<boolean>(roles.length).fill(false);
  const current: Role[] = [];

  function backtrack() {
    if (current.length === k) {
      out.push([...current]);
      return;
    }
    for (let i = 0; i < roles.length; i++) {
      if (used[i]) continue;
      used[i] = true;
      current.push(roles[i]);
      backtrack();
      current.pop();
      used[i] = false;
    }
  }

  backtrack();
  return out;
}

/**
 * Exact maximum-likelihood enemy role assignment via permutation search (<= 5! = 120).
 * Respects manualRoleOverride first, then assigns remaining roles to revealed enemy slots.
 */
export function inferEnemyRoles(enemies: DraftSlot[], patch: PatchSnapshot): DraftSlot[] {
  const lockedRoles = new Set<Role>();
  const cloned = enemies.map((e) => ({ ...e }));

  for (const slot of cloned) {
    if (slot.effectiveChampionId > 0 && slot.manualRoleOverride) {
      slot.inferredRole = slot.manualRoleOverride;
      slot.roleConfidence = 1;
      slot.isFlex = false;
      lockedRoles.add(slot.manualRoleOverride);
    }
  }

  const freeSlots = cloned.filter((s) => s.effectiveChampionId > 0 && !s.manualRoleOverride);
  const remainingRoles = ALL_ROLES.filter((r) => !lockedRoles.has(r));

  if (freeSlots.length === 0) {
    return cloned;
  }

  const probMatrix = freeSlots.map((s) => normalizedRoleProbs(s.effectiveChampionId, patch));
  const assignCount = Math.min(freeSlots.length, remainingRoles.length);
  const perms = generatePermutations(remainingRoles, assignCount);

  let bestScore = -Infinity;
  let bestPerm: Role[] = perms[0] ?? [];
  const logSums: Array<{ perm: Role[]; score: number }> = [];

  for (const perm of perms) {
    let score = 0;
    for (let i = 0; i < assignCount; i++) {
      score += Math.log(Math.max(probMatrix[i][perm[i]], 0.0005));
    }
    logSums.push({ perm, score });
    if (score > bestScore) {
      bestScore = score;
      bestPerm = perm;
    }
  }

  // Compute marginal posterior probability per slot using softmax over permutations
  const marginals = Array.from({ length: assignCount }, () => ({
    TOP: 0,
    JUNGLE: 0,
    MIDDLE: 0,
    BOTTOM: 0,
    UTILITY: 0,
  } as Record<Role, number>));

  let totalWeight = 0;
  for (const entry of logSums) {
    const w = Math.exp(entry.score - bestScore);
    totalWeight += w;
    for (let i = 0; i < assignCount; i++) {
      marginals[i][entry.perm[i]] += w;
    }
  }

  for (let i = 0; i < assignCount; i++) {
    const assignedRole = bestPerm[i];
    const dist = marginals[i];
    const probsSorted = ALL_ROLES.map((r) => ({ role: r, p: totalWeight > 0 ? dist[r] / totalWeight : 0 })).sort(
      (a, b) => b.p - a.p,
    );
    const assignedProb = totalWeight > 0 ? dist[assignedRole] / totalWeight : 0;
    const secondProb = probsSorted[1]?.p ?? 0;

    // Also inspect intrinsic flex rate of champion regardless of other teammates
    const rawP = probMatrix[i];
    const rawSorted = ALL_ROLES.map((r) => rawP[r]).sort((a, b) => b - a);
    const intrinsicallyFlex = (rawSorted[1] ?? 0) >= 0.2;

    freeSlots[i].inferredRole = assignedRole;
    freeSlots[i].roleConfidence = Number(assignedProb.toFixed(2));
    freeSlots[i].isFlex = secondProb >= 0.24 || (intrinsicallyFlex && assignedProb < 0.85);
  }

  return cloned;
}

export function resolveMyRole(
  draft: DraftState,
  roleOverride?: Role,
): { role: Role; source: 'lcu' | 'manual' | 'default' } {
  if (roleOverride) {
    return { role: roleOverride, source: 'manual' };
  }
  const localSlot = draft.myTeam.find((s) => s.cellId === draft.localPlayerCellId);
  if (localSlot?.manualRoleOverride) {
    return { role: localSlot.manualRoleOverride, source: 'manual' };
  }
  if (localSlot?.assignedPosition) {
    return { role: localSlot.assignedPosition, source: 'lcu' };
  }
  return { role: 'BOTTOM', source: 'default' };
}

export function getAllySlotByRole(
  myTeam: DraftSlot[],
  localPlayerCellId: number,
  role: Role,
  patch: PatchSnapshot,
): DraftSlot | null {
  const allies = myTeam.filter((s) => s.cellId !== localPlayerCellId);
  if (allies.length === 0) return null;

  // 1. Respect manual role override first
  const manualSlot = allies.find((s) => s.manualRoleOverride === role);
  if (manualSlot) return manualSlot;

  // 2. Official LCU assignedPosition
  const assignedSlot = allies.find((s) => s.assignedPosition === role);
  if (assignedSlot) return assignedSlot;

  // 3. Fallback (e.g., Quickplay/Simulator without assignedPosition): pick highest roleRate ally
  let bestSlot: DraftSlot | null = null;
  let bestRate = 0.15;
  for (const s of allies) {
    if (s.effectiveChampionId <= 0) continue;
    const champ = patch.champions[s.effectiveChampionId];
    const rate = normalizedRoleProbs(s.effectiveChampionId, patch)[role];
    if (champ && rate > bestRate) {
      bestRate = rate;
      bestSlot = s;
    }
  }
  return bestSlot;
}

export function getAllySupportSlot(
  myTeam: DraftSlot[],
  localPlayerCellId: number,
  patch: PatchSnapshot,
): DraftSlot | null {
  return getAllySlotByRole(myTeam, localPlayerCellId, 'UTILITY', patch);
}
