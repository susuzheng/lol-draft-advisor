import type {
  CoachTrigger,
  EnemyLegendaryCompletion,
  LiveEventRecord,
  LiveGameSnapshot,
  LivePlayerSnapshot,
  TurningPointDetectorConfig,
  TurningPointDetectorState,
} from './coachTypes';

const PROACTIVE_COOLDOWN_MS = 75_000;
const COMBAT_HUSH_MS = 10_000;
const ARAM_DEATH_COOLDOWN_MS = 120_000;
const EARLY_GAME_SILENCE_SEC = 180;
const MIN_DEATH_RESPAWN_SEC = 8;
const PROACTIVE_TTL_MS = 15_000;
const LEGENDARY_PRICE_THRESHOLD = 2200;
const GOLD_FLIP_HYSTERESIS = 1500;

const MEJAI_RE = /mejai|soulstealer|梅贾|窃魂卷|杀人书/i;
const ZHONYA_GA_QSS_RE =
  /zhonya|hourglass|guardian angel|mercurial scimitar|quicksilver sash|\bqss\b|edge of night|banshee|中娅|沙漏|守护天使|复活甲|水银弯刀|水银饰带|夜之锋刃|女妖/i;
const HEALING_RE =
  /bloodthirster|blade of the ruined king|\bbotrk\b|ravenous hydra|sundered sky|warmog|spirit visage|unending despair|moonstone|riftmaker|redemption|hextech gunblade|饮血|破败|贪欲九头蛇|焚天|狂徒|振奋|无尽绝望|月石|峡谷制造者|救赎|海克斯科技枪刃/i;
const ARMOR_ITEM_RE =
  /thornmail|frozen heart|randuin|sunfire|iceborn gauntlet|dead man|jak'?sho|unending despair|guardian angel|death'?s dance|zhonya|knight'?s vow|locket of the iron solari|zeke|trailblazer|chain vest|warden'?s mail|bramble vest|plated steelcaps|反甲|荆棘之甲|冰心|冰霜之心|兰顿|日炎|冰拳|亡者板甲|贾修|千变者|无尽绝望|守护天使|死亡之舞|中娅|骑士之誓|鸟盾|基克|引路者|锁子甲|守望者铠甲|棘刺背心|铁板靴/i;
const MR_ITEM_RE =
  /spirit visage|force of nature|kaenic rookern|abyssal mask|hollow radiance|maw of malmortius|wit'?s end|banshee|mercurial scimitar|jak'?sho|locket of the iron solari|verdant barrier|hexdrinker|spectre'?s cowl|negatron cloak|mercury'?s treads|振奋|自然之力|败魔|凯尼克|深渊面具|璀璨虚空|饮魔刀|智慧末刃|女妖|水银弯刀|贾修|鸟盾|翠绿屏障|幽魂斗篷|负极斗篷|水银之靴/i;

const ARAM_MODES = new Set(['ARAM', 'KIWI']);
const ARENA_MODES = new Set(['CHERRY']);

let triggerSeq = 0;

function nextTriggerId(kind: CoachTrigger['kind'], gameTime: number): string {
  triggerSeq += 1;
  return `${kind.toLowerCase()}-${Math.floor(gameTime)}-${triggerSeq}`;
}

function normalizeNameKey(raw: string): string {
  return raw.trim().toLowerCase();
}

function stripRiotTag(raw: string): string {
  const idx = raw.indexOf('#');
  return idx >= 0 ? raw.slice(0, idx) : raw;
}

/**
 * Matches a Riot 2999 event player name (which may omit `#TAG`) against a normalized player.
 */
export function matchesPlayerName(
  eventPlayerName: string | undefined,
  player: Pick<LivePlayerSnapshot, 'riotId' | 'summonerName'>,
): boolean {
  if (!eventPlayerName) return false;
  const target = normalizeNameKey(eventPlayerName);
  if (!target) return false;

  const riotId = normalizeNameKey(player.riotId);
  const summonerName = normalizeNameKey(player.summonerName);
  if (riotId && target === riotId) return true;
  if (summonerName && target === summonerName) return true;

  const targetBase = stripRiotTag(target);
  if (riotId && targetBase === stripRiotTag(riotId)) return true;
  if (summonerName && targetBase === stripRiotTag(summonerName)) return true;
  return false;
}

export function isArmorItemName(itemName: string): boolean {
  return ARMOR_ITEM_RE.test(itemName);
}

export function isMrItemName(itemName: string): boolean {
  return MR_ITEM_RE.test(itemName);
}

export function createDetectorState(): TurningPointDetectorState {
  return {
    lastProactiveAtMs: -1,
    lastKillAtMs: -1,
    lastAramDeathAtMs: -1,
    firedDedupeKeys: new Set<string>(),
    seenEventIds: new Set<number>(),
    seenEnemyItemKeys: new Set<string>(),
    pendingEnemyLegendaries: [],
    allyDragonCount: 0,
    enemyDragonCount: 0,
    lastGoldBucket: 0,
    lastLeadSide: 'even',
  };
}

function resetDetectorStateInPlace(state: TurningPointDetectorState): void {
  state.lastProactiveAtMs = -1;
  state.lastKillAtMs = -1;
  state.lastAramDeathAtMs = -1;
  state.firedDedupeKeys.clear();
  state.seenEventIds.clear();
  state.seenEnemyItemKeys.clear();
  state.pendingEnemyLegendaries = [];
  state.allyDragonCount = 0;
  state.enemyDragonCount = 0;
  state.lastGoldBucket = 0;
  state.lastLeadSide = 'even';
}

export function classifyEnemyLegendarySpike(
  itemName: string,
  enemyKills: number,
  enemyArmorCount: number,
  enemyMrCount: number,
): EnemyLegendaryCompletion['spikeCategory'] | undefined {
  const name = itemName.trim();
  if (!name) return undefined;

  if (MEJAI_RE.test(name)) return 'mejai';
  if (ZHONYA_GA_QSS_RE.test(name)) return 'zhonya-ga-qss';
  if (enemyArmorCount >= 2 && isArmorItemName(name)) return 'armor-stack';
  if (enemyMrCount >= 2 && isMrItemName(name)) return 'mr-stack';
  if (HEALING_RE.test(name)) return 'healing';
  if (enemyKills >= 4) return 'fed-carry';
  return undefined;
}

function findPlayerByName(
  players: LivePlayerSnapshot[],
  name: string | undefined,
): LivePlayerSnapshot | undefined {
  if (!name) return undefined;
  return players.find((p) => matchesPlayerName(name, p));
}

function findMyPlayer(snapshot: LiveGameSnapshot): LivePlayerSnapshot | undefined {
  if (snapshot.myRiotId) {
    const matched = findPlayerByName(snapshot.allPlayers, snapshot.myRiotId);
    if (matched) return matched;
  }
  return snapshot.allPlayers.find((p) => p.team === snapshot.myTeam);
}

function computeGoldBucket(diff: number): number {
  if (diff >= 6000) return 2;
  if (diff >= 3000) return 1;
  if (diff <= -6000) return -2;
  if (diff <= -3000) return -1;
  return 0;
}

function computeLeadSide(
  diff: number,
  prevSide: TurningPointDetectorState['lastLeadSide'],
): TurningPointDetectorState['lastLeadSide'] {
  if (diff >= GOLD_FLIP_HYSTERESIS) return 'ally';
  if (diff <= -GOLD_FLIP_HYSTERESIS) return 'enemy';
  return prevSide;
}

function countEnemyDefenses(player: LivePlayerSnapshot): { armorCount: number; mrCount: number } {
  let armorCount = 0;
  let mrCount = 0;
  for (const item of player.items) {
    if (item.consumable || item.price < LEGENDARY_PRICE_THRESHOLD) continue;
    if (isArmorItemName(item.displayName)) armorCount += Math.max(1, item.count);
    if (isMrItemName(item.displayName)) mrCount += Math.max(1, item.count);
  }
  return { armorCount, mrCount };
}

function scanEnemyLegendaries(
  snapshot: LiveGameSnapshot,
  state: TurningPointDetectorState,
  recordAsNew: boolean,
): EnemyLegendaryCompletion[] {
  const newlyCompleted: EnemyLegendaryCompletion[] = [];
  for (const player of snapshot.allPlayers) {
    if (player.team === snapshot.myTeam) continue;
    const { armorCount, mrCount } = countEnemyDefenses(player);
    for (const item of player.items) {
      if (item.consumable || item.price < LEGENDARY_PRICE_THRESHOLD || item.itemId <= 0) continue;
      const itemKey = `${player.riotId}:${item.itemId}`;
      if (state.seenEnemyItemKeys.has(itemKey)) continue;
      state.seenEnemyItemKeys.add(itemKey);

      if (!recordAsNew) continue;
      const spikeCategory = classifyEnemyLegendarySpike(
        item.displayName,
        player.kills,
        armorCount,
        mrCount,
      );
      const entry: EnemyLegendaryCompletion = {
        enemyRiotId: player.riotId,
        enemyChampionZh: player.zhName,
        enemyChampionEn: player.championName,
        enemyKills: player.kills,
        itemId: item.itemId,
        itemName: item.displayName,
        price: item.price,
        gameTime: snapshot.gameTime,
        isCounterableSpike: spikeCategory !== undefined,
        ...(spikeCategory ? { spikeCategory } : {}),
      };
      newlyCompleted.push(entry);
      state.pendingEnemyLegendaries.push(entry);
    }
  }
  return newlyCompleted;
}

function isDragonEvent(ev: LiveEventRecord): boolean {
  return ev.eventName.toLowerCase() === 'dragonkill';
}

function isElderDragon(ev: LiveEventRecord): boolean {
  return (ev.dragonType ?? '').toLowerCase().includes('elder');
}

function isWithinWindow(lastAtMs: number, nowMs: number, windowMs: number): boolean {
  return lastAtMs >= 0 && nowMs - lastAtMs < windowMs;
}

function detectObjectiveSwing(
  newEvents: LiveEventRecord[],
  snapshot: LiveGameSnapshot,
  state: TurningPointDetectorState,
): { dedupeKey: string; payload: Record<string, unknown> } | null {
  for (const ev of newEvents) {
    const name = ev.eventName.toLowerCase();

    if (name === 'baronkill') {
      const killer = findPlayerByName(snapshot.allPlayers, ev.killerName);
      const killerTeam = killer ? (killer.team === snapshot.myTeam ? 'ally' : 'enemy') : 'unknown';
      const dedupeKey = `swing:baron:${Math.floor(ev.eventTime / 300)}`;
      if (!state.firedDedupeKeys.has(dedupeKey)) {
        return {
          dedupeKey,
          payload: {
            swingType: 'baron',
            eventName: ev.eventName,
            killerName: ev.killerName,
            killerTeam,
            stolen: Boolean(ev.stolen),
            combatGoldDiff: snapshot.combatGoldDiff,
          },
        };
      }
    }

    if (isDragonEvent(ev) && isElderDragon(ev)) {
      const killer = findPlayerByName(snapshot.allPlayers, ev.killerName);
      const killerTeam = killer ? (killer.team === snapshot.myTeam ? 'ally' : 'enemy') : 'unknown';
      const dedupeKey = `swing:elder:${Math.floor(ev.eventTime / 300)}`;
      if (!state.firedDedupeKeys.has(dedupeKey)) {
        return {
          dedupeKey,
          payload: {
            swingType: 'elder',
            eventName: ev.eventName,
            dragonType: ev.dragonType,
            killerName: ev.killerName,
            killerTeam,
            stolen: Boolean(ev.stolen),
            combatGoldDiff: snapshot.combatGoldDiff,
          },
        };
      }
    }

    if (isDragonEvent(ev) && !isElderDragon(ev)) {
      const killer = findPlayerByName(snapshot.allPlayers, ev.killerName);
      if (killer) {
        const isAlly = killer.team === snapshot.myTeam;
        const count = isAlly ? state.allyDragonCount : state.enemyDragonCount;
        if (count === 3 || count === 4) {
          const teamTag = isAlly ? 'ally' : 'enemy';
          const dedupeKey = `swing:soul-point:${teamTag}:${count}`;
          if (!state.firedDedupeKeys.has(dedupeKey)) {
            return {
              dedupeKey,
              payload: {
                swingType: count === 4 ? 'dragon-soul' : 'soul-point',
                eventName: ev.eventName,
                dragonType: ev.dragonType,
                killerTeam: teamTag,
                dragonCount: count,
                combatGoldDiff: snapshot.combatGoldDiff,
              },
            };
          }
        }
      }
    }

    if (name === 'inhibkilled') {
      const inhibKey = (ev.turretKilled ?? 'unknown').toLowerCase();
      const dedupeKey = `swing:inhib:${inhibKey}:${Math.floor(ev.eventTime / 300)}`;
      if (!state.firedDedupeKeys.has(dedupeKey)) {
        return {
          dedupeKey,
          payload: {
            swingType: 'inhib',
            eventName: ev.eventName,
            turretKilled: ev.turretKilled,
            killerName: ev.killerName,
            combatGoldDiff: snapshot.combatGoldDiff,
          },
        };
      }
    }

    if (name === 'ace') {
      const dedupeKey = `swing:ace:${Math.floor(ev.eventTime / 60)}`;
      if (!state.firedDedupeKeys.has(dedupeKey)) {
        const acingTeam = ev.acingTeam
          ? ev.acingTeam.toUpperCase() === snapshot.myTeam
            ? 'ally'
            : 'enemy'
          : 'unknown';
        return {
          dedupeKey,
          payload: {
            swingType: 'ace',
            eventName: ev.eventName,
            acingTeam,
            acer: ev.acer,
            combatGoldDiff: snapshot.combatGoldDiff,
          },
        };
      }
    }
  }
  return null;
}

export function detectTurningPoints(
  prev: LiveGameSnapshot | null,
  next: LiveGameSnapshot,
  state: TurningPointDetectorState,
  config: TurningPointDetectorConfig,
  nowMs: number = Date.now(),
): CoachTrigger[] {
  const modeUpper = next.gameMode.toUpperCase();
  const isArena = ARENA_MODES.has(modeUpper) || config.gameMode === 'arena';
  const isAram =
    ARAM_MODES.has(modeUpper) || config.gameMode === 'aram' || config.gameMode === 'aram-mayhem';

  // Detect game restart, cross-match transition, or backwards clock jump
  if (prev && (prev.matchId !== next.matchId || next.gameTime + 5 < prev.gameTime)) {
    resetDetectorStateInPlace(state);
    prev = null;
  }

  // Initial baseline snapshot: seed state without replaying historical events/items
  if (!prev) {
    for (const ev of next.events) {
      state.seenEventIds.add(ev.eventId);
      if (isDragonEvent(ev) && !isElderDragon(ev)) {
        const killer = findPlayerByName(next.allPlayers, ev.killerName);
        if (killer) {
          if (killer.team === next.myTeam) state.allyDragonCount += 1;
          else state.enemyDragonCount += 1;
        }
      }
    }
    scanEnemyLegendaries(next, state, false);
    state.lastGoldBucket = computeGoldBucket(next.combatGoldDiff);
    state.lastLeadSide = computeLeadSide(next.combatGoldDiff, 'even');
    return [];
  }

  // Arena (CHERRY): K2 off, K4 off, K3 off
  if (isArena) {
    for (const ev of next.events) state.seenEventIds.add(ev.eventId);
    return [];
  }

  const newEvents: LiveEventRecord[] = [];
  for (const ev of next.events) {
    if (state.seenEventIds.has(ev.eventId)) continue;
    state.seenEventIds.add(ev.eventId);
    newEvents.push(ev);
  }

  // Update kill timestamp & dragon counters for all newly observed events
  for (const ev of newEvents) {
    const lowerName = ev.eventName.toLowerCase();
    if (lowerName === 'championkill') {
      state.lastKillAtMs = nowMs;
    } else if (isDragonEvent(ev) && !isElderDragon(ev)) {
      const killer = findPlayerByName(next.allPlayers, ev.killerName);
      if (killer) {
        if (killer.team === next.myTeam) state.allyDragonCount += 1;
        else state.enemyDragonCount += 1;
      }
    }
  }

  // Scan enemy legendaries regardless of proactive level so switching modes won't spam
  const newEnemyLegendaries = scanEnemyLegendaries(next, state, true);

  // Track gold bucket & flip state with hysteresis on every tick
  const prevBucket = state.lastGoldBucket;
  const newBucket = computeGoldBucket(next.combatGoldDiff);
  state.lastGoldBucket = newBucket;

  const prevLeadSide = state.lastLeadSide;
  const newLeadSide = computeLeadSide(next.combatGoldDiff, prevLeadSide);
  state.lastLeadSide = newLeadSide;

  // 'on-demand' disables all proactive triggers (K2/K3/K4)
  if (config.proactiveLevel === 'on-demand') {
    return [];
  }

  const triggers: CoachTrigger[] = [];
  const myPlayer = findMyPlayer(next);
  const prevMyPlayer = findMyPlayer(prev);

  // ========================================================================
  // K2: Death Review (folds pending enemy legendary completions)
  // ========================================================================
  const transitionedToDead = Boolean(myPlayer && prevMyPlayer && !prevMyPlayer.isDead && myPlayer.isDead);
  const myKillEvent = myPlayer
    ? newEvents.find(
        (ev) => ev.eventName.toLowerCase() === 'championkill' && matchesPlayerName(ev.victimName, myPlayer),
      )
    : undefined;

  if (myPlayer && (transitionedToDead || myKillEvent)) {
    const deathKey = `death:${myPlayer.deaths}:${Math.floor(next.gameTime / 15)}`;
    const aramBlocked =
      isAram && isWithinWindow(state.lastAramDeathAtMs, nowMs, ARAM_DEATH_COOLDOWN_MS);
    const shortRespawn = myPlayer.respawnTimer < MIN_DEATH_RESPAWN_SEC;

    if (!shortRespawn && !aramBlocked && !state.firedDedupeKeys.has(deathKey)) {
      state.firedDedupeKeys.add(deathKey);
      if (isAram) {
        state.lastAramDeathAtMs = nowMs;
      }

      const foldedLegendaries = state.pendingEnemyLegendaries.slice();
      state.pendingEnemyLegendaries = [];

      const ttlMs = Math.max(5000, Math.round((myPlayer.respawnTimer - 3) * 1000));
      triggers.push({
        id: nextTriggerId('DEATH_REVIEW', next.gameTime),
        kind: 'DEATH_REVIEW',
        priority: 2,
        dedupeKey: deathKey,
        gameTime: next.gameTime,
        createdAt: nowMs,
        ttlMs,
        respawnTimer: myPlayer.respawnTimer,
        payload: {
          myChampionZh: myPlayer.zhName,
          myGold: next.activeCurrentGold,
          myDeaths: myPlayer.deaths,
          respawnTimer: myPlayer.respawnTimer,
          killerName: myKillEvent?.killerName,
          assisters: myKillEvent?.assisters ?? [],
          combatGoldDiff: next.combatGoldDiff,
          newEnemyLegendaries: foldedLegendaries,
        },
      });
      // Death tick prioritizes K2; do not emit alive K3/K4 simultaneously
      return triggers;
    }
    return triggers;
  }

  // ========================================================================
  // Alive proactive gating (K4 & K3)
  // ========================================================================
  if (myPlayer?.isDead) return triggers;
  if (next.gameTime < EARLY_GAME_SILENCE_SEC) return triggers;
  if (isWithinWindow(state.lastProactiveAtMs, nowMs, PROACTIVE_COOLDOWN_MS)) return triggers;
  if (isWithinWindow(state.lastKillAtMs, nowMs, COMBAT_HUSH_MS)) return triggers;

  // ========================================================================
  // K4: Swing Call (objectives, gold thresholds ±3k/±6k, or sign flip ±1.5k)
  // ========================================================================
  const objectiveSwing = detectObjectiveSwing(newEvents, next, state);
  if (objectiveSwing) {
    state.firedDedupeKeys.add(objectiveSwing.dedupeKey);
    state.lastProactiveAtMs = nowMs;
    triggers.push({
      id: nextTriggerId('SWING_CALL', next.gameTime),
      kind: 'SWING_CALL',
      priority: 3,
      dedupeKey: objectiveSwing.dedupeKey,
      gameTime: next.gameTime,
      createdAt: nowMs,
      ttlMs: PROACTIVE_TTL_MS,
      payload: objectiveSwing.payload,
    });
    return triggers;
  }

  const flippedLead =
    (prevLeadSide === 'ally' && newLeadSide === 'enemy') ||
    (prevLeadSide === 'enemy' && newLeadSide === 'ally');
  if (flippedLead) {
    const dedupeKey = `swing:gold-flip:${prevLeadSide}-to-${newLeadSide}:${Math.floor(next.gameTime / 180)}`;
    if (!state.firedDedupeKeys.has(dedupeKey)) {
      state.firedDedupeKeys.add(dedupeKey);
      state.lastProactiveAtMs = nowMs;
      triggers.push({
        id: nextTriggerId('SWING_CALL', next.gameTime),
        kind: 'SWING_CALL',
        priority: 3,
        dedupeKey,
        gameTime: next.gameTime,
        createdAt: nowMs,
        ttlMs: PROACTIVE_TTL_MS,
        payload: {
          swingType: 'gold-flip',
          fromSide: prevLeadSide,
          toSide: newLeadSide,
          combatGoldDiff: next.combatGoldDiff,
        },
      });
      return triggers;
    }
  }

  const crossedHigherBucket =
    newBucket !== 0 &&
    (Math.abs(newBucket) > Math.abs(prevBucket) ||
      (prevBucket !== 0 && Math.sign(newBucket) !== Math.sign(prevBucket)));
  if (crossedHigherBucket) {
    const dedupeKey = `swing:gold-bucket:${newBucket}:${Math.floor(next.gameTime / 300)}`;
    if (!state.firedDedupeKeys.has(dedupeKey)) {
      state.firedDedupeKeys.add(dedupeKey);
      state.lastProactiveAtMs = nowMs;
      triggers.push({
        id: nextTriggerId('SWING_CALL', next.gameTime),
        kind: 'SWING_CALL',
        priority: 3,
        dedupeKey,
        gameTime: next.gameTime,
        createdAt: nowMs,
        ttlMs: PROACTIVE_TTL_MS,
        payload: {
          swingType: 'gold-threshold',
          goldBucket: newBucket,
          threshold: Math.abs(newBucket) === 2 ? 6000 : 3000,
          leadSide: newBucket > 0 ? 'ally' : 'enemy',
          combatGoldDiff: next.combatGoldDiff,
        },
      });
      return triggers;
    }
  }

  // ========================================================================
  // K3: Threat Adaptation (alive, strictly `standard` proactiveLevel)
  // ========================================================================
  if (config.proactiveLevel === 'standard') {
    for (const spike of newEnemyLegendaries) {
      if (!spike.isCounterableSpike) continue;
      const dedupeKey = `threat:${spike.enemyRiotId}:${spike.itemId}`;
      if (state.firedDedupeKeys.has(dedupeKey)) continue;
      state.firedDedupeKeys.add(dedupeKey);
      state.lastProactiveAtMs = nowMs;
      // Consume from pending K2 list so next death won't repeat this exact spike
      state.pendingEnemyLegendaries = state.pendingEnemyLegendaries.filter(
        (entry) => !(entry.enemyRiotId === spike.enemyRiotId && entry.itemId === spike.itemId),
      );
      triggers.push({
        id: nextTriggerId('THREAT_ADAPT', next.gameTime),
        kind: 'THREAT_ADAPT',
        priority: 4,
        dedupeKey,
        gameTime: next.gameTime,
        createdAt: nowMs,
        ttlMs: PROACTIVE_TTL_MS,
        payload: {
          ...spike,
        },
      });
      return triggers;
    }
  }

  return triggers;
}
