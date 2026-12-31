import * as net from 'net';
import { describe, expect, it } from 'vitest';
import { LiveClientWatcher, normalizeLiveGameData } from '../src/main/liveClientWatcher';
import { fetchPostGameBundle } from '../src/main/postGameFetcher';
import type {
  LiveEventRecord,
  LiveGameSnapshot,
  LiveItemSnapshot,
  LivePlayerSnapshot,
} from '../src/shared/coachTypes';
import {
  classifyEnemyLegendarySpike,
  createDetectorState,
  detectTurningPoints,
} from '../src/shared/turningPointDetector';
import type { PatchSnapshot } from '../src/shared/types';

function makePatch(): PatchSnapshot {
  const makeChamp = (id: number, key: string, enName: string, zhName: string) => ({
    id,
    key,
    enName,
    zhName,
    zhTitle: '',
    iconUrl: '',
    tags: [],
    aliases: [],
    roleRates: { TOP: 0, JUNGLE: 0, MIDDLE: 0, BOTTOM: 0, UTILITY: 0 },
  });

  return {
    ddVersion: '16.24.1',
    shortPatch: '16.24',
    generatedAt: '2026-12-30T00:00:00Z',
    region: 'na1',
    champions: {
      222: makeChamp(222, 'Jinx', 'Jinx', '金克丝'),
      62: makeChamp(62, 'MonkeyKing', 'Wukong', '孙悟空'),
      119: makeChamp(119, 'Draven', 'Draven', '德莱文'),
      54: makeChamp(54, 'Malphite', 'Malphite', '墨菲特'),
    },
    botChampionIds: [222, 119],
    supportChampionIds: [],
    metaMovers: { rising: [], falling: [] },
  };
}

function makeItem(
  itemId: number,
  displayName: string,
  price: number,
  opts?: { count?: number; consumable?: boolean; slot?: number },
): LiveItemSnapshot {
  return {
    itemId,
    displayName,
    price,
    count: opts?.count ?? 1,
    consumable: opts?.consumable ?? false,
    slot: opts?.slot ?? 0,
  };
}

function makePlayer(overrides: Partial<LivePlayerSnapshot> & { riotId: string; team: 'ORDER' | 'CHAOS' }): LivePlayerSnapshot {
  const items = overrides.items ?? [];
  const combatGold =
    overrides.combatGold ??
    items.reduce((sum, item) => sum + (item.consumable ? 0 : item.price * item.count), 0);

  return {
    summonerName: overrides.riotId.split('#')[0],
    championName: 'Jinx',
    rawChampionName: 'game_character_displayname_Jinx',
    championId: 222,
    zhName: '金克丝',
    position: 'BOTTOM',
    level: 10,
    isDead: false,
    respawnTimer: 0,
    kills: 2,
    deaths: 1,
    assists: 3,
    creepScore: 150,
    wardScore: 8,
    items,
    ...overrides,
    combatGold,
  };
}

function makeSnapshot(overrides?: Partial<LiveGameSnapshot>): LiveGameSnapshot {
  const ally = makePlayer({
    riotId: 'Me#NA1',
    team: 'ORDER',
    items: [makeItem(3031, 'Infinity Edge', 3600)],
  });
  const enemy = makePlayer({
    riotId: 'Enemy#NA1',
    team: 'CHAOS',
    championName: 'Draven',
    rawChampionName: 'game_character_displayname_Draven',
    championId: 119,
    zhName: '德莱文',
    items: [makeItem(3072, 'Bloodthirster', 3400)],
  });
  const allPlayers = overrides?.allPlayers ?? [ally, enemy];
  const myTeam = overrides?.myTeam ?? 'ORDER';
  const allyCombatGold =
    overrides?.allyCombatGold ??
    allPlayers.filter((p) => p.team === myTeam).reduce((sum, p) => sum + p.combatGold, 0);
  const enemyCombatGold =
    overrides?.enemyCombatGold ??
    allPlayers.filter((p) => p.team !== myTeam).reduce((sum, p) => sum + p.combatGold, 0);

  return {
    source: 'live-2999',
    matchId: 'match-1',
    gameMode: 'CLASSIC',
    mapNumber: 11,
    mapTerrain: 'Default',
    gameTime: 600,
    myRiotId: 'Me#NA1',
    myTeam,
    activeCurrentGold: 1850,
    activeStats: {
      attackDamage: 200,
      abilityPower: 0,
      armor: 60,
      magicResist: 40,
      maxHealth: 1600,
      critChance: 0.5,
      abilityHaste: 15,
    },
    allPlayers,
    events: [],
    allyCombatGold,
    enemyCombatGold,
    combatGoldDiff: overrides?.combatGoldDiff ?? allyCombatGold - enemyCombatGold,
    capturedAt: 10_000,
    ...overrides,
  };
}

function getClosedPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        server.close(() => reject(new Error('No port')));
        return;
      }
      server.close(() => resolve(addr.port));
    });
  });
}

describe('normalizeLiveGameData', () => {
  it('handles Riot 2999 casing quirks, combat gold excluding consumables, and zhName resolution', () => {
    const patch = makePatch();
    const raw = {
      activePlayer: {
        summonerName: 'Me',
        currentGold: 1450,
        championStats: { attackDamage: 180, abilityPower: 20, armor: 55, magicResist: 38, maxHealth: 1450 },
      },
      allPlayers: [
        {
          riotId: 'Me#NA1',
          summonerName: 'Me',
          championName: 'Jinx',
          rawChampionName: 'game_character_displayname_Jinx',
          team: 'ORDER',
          position: 'BOTTOM',
          level: 9,
          isDead: false,
          respawnTimer: 0,
          scores: { kills: 3, deaths: 1, assists: 2, creepsScore: 120, wardScore: 5.5 },
          items: [
            { itemID: 3031, displayName: 'Infinity Edge', price: 3600, count: 1, consumable: false, slot: 0 },
            { itemId: 2003, displayName: 'Health Potion', price: 50, count: 2, consumable: true, slot: 1 },
          ],
        },
        {
          summonerName: 'Foe',
          championName: 'Wukong',
          rawChampionName: 'game_character_displayname_MonkeyKing',
          team: 'CHAOS',
          position: 'JUNGLE',
          level: 8,
          isDead: false,
          respawnTimer: 0,
          scores: { kills: 1, deaths: 2, assists: 1, creepScore: 95, wardScore: 3 },
          items: [
            { itemId: 3078, displayName: 'Trinity Force', price: 3333, count: 1, consumable: false, slot: 0 },
            { itemID: 2055, displayName: 'Control Ward', price: 75, count: 1, consumable: true, slot: 1 },
          ],
        },
      ],
      events: {
        events: [
          { EventID: 2, EventType: 'DragonKill', EventTime: 420.4, KillerName: 'Me', DragonType: 'Fire', Stolen: 'True' },
          { EventID: 1, EventName: 'ChampionKill', EventTime: 185.1, KillerName: 'Me', VictimName: 'Foe', Assisters: ['Ally'] },
        ],
      },
      gameData: {
        gameMode: 'classic',
        mapNumber: 11,
        mapTerrain: 'Infernal',
        gameTime: 450,
      },
    };

    const snap = normalizeLiveGameData(raw, { matchId: 'm-100', patch });
    expect(snap).not.toBeNull();
    expect(snap?.source).toBe('live-2999');
    expect(snap?.gameMode).toBe('CLASSIC');
    expect(snap?.myTeam).toBe('ORDER');
    expect(snap?.allyCombatGold).toBe(3600);
    expect(snap?.enemyCombatGold).toBe(3333);
    expect(snap?.combatGoldDiff).toBe(267);

    const jinx = snap!.allPlayers[0];
    expect(jinx.championId).toBe(222);
    expect(jinx.zhName).toBe('金克丝');
    expect(jinx.creepScore).toBe(120);
    expect(jinx.combatGold).toBe(3600);

    const wukong = snap!.allPlayers[1];
    expect(wukong.championId).toBe(62);
    expect(wukong.zhName).toBe('孙悟空');
    expect(wukong.combatGold).toBe(3333);

    expect(snap!.events.map((e) => e.eventName)).toEqual(['ChampionKill', 'DragonKill']);
    expect(snap!.events[1].stolen).toBe(true);
  });

  it('supports uppercase events.Events, activePlayer.riotId, and fallback championName when patch misses', () => {
    const raw = {
      activePlayer: { riotId: 'Hero#KR1', currentGold: 500 },
      allPlayers: [
        {
          riotId: 'Hero#KR1',
          championName: 'NewChamp',
          rawChampionName: 'game_character_displayname_NewChamp',
          team: 'CHAOS',
          items: [{ itemID: 3006, displayName: "Berserker's Greaves", price: 1100, count: 1, consumable: false, slot: 0 }],
        },
      ],
      events: {
        Events: [{ EventID: 0, EventName: 'GameStart', EventTime: 0.1 }],
      },
      gameData: { gameMode: 'ARAM', mapNumber: 12, gameTime: 10 },
    };

    const snap = normalizeLiveGameData(raw, { matchId: 'm-2', patch: null, source: 'simulator' });
    expect(snap?.source).toBe('simulator');
    expect(snap?.myTeam).toBe('CHAOS');
    expect(snap?.allPlayers[0].zhName).toBe('NewChamp');
    expect(snap?.allPlayers[0].championId).toBeUndefined();
    expect(snap?.events[0].eventName).toBe('GameStart');
  });

  it('returns null on malformed or empty payloads', () => {
    expect(normalizeLiveGameData(null, { matchId: 'm', patch: null })).toBeNull();
    expect(normalizeLiveGameData({}, { matchId: 'm', patch: null })).toBeNull();
    expect(normalizeLiveGameData({ allPlayers: [] }, { matchId: 'm', patch: null })).toBeNull();
  });
});

describe('classifyEnemyLegendarySpike', () => {
  it('classifies all counterable spike categories and ignores routine purchases', () => {
    expect(classifyEnemyLegendarySpike("Mejai's Soulstealer", 1, 0, 0)).toBe('mejai');
    expect(classifyEnemyLegendarySpike("Zhonya's Hourglass", 1, 0, 0)).toBe('zhonya-ga-qss');
    expect(classifyEnemyLegendarySpike('Guardian Angel', 1, 0, 0)).toBe('zhonya-ga-qss');
    expect(classifyEnemyLegendarySpike('Mercurial Scimitar', 1, 0, 0)).toBe('zhonya-ga-qss');
    expect(classifyEnemyLegendarySpike('Thornmail', 1, 2, 0)).toBe('armor-stack');
    expect(classifyEnemyLegendarySpike('Force of Nature', 0, 0, 2)).toBe('mr-stack');
    expect(classifyEnemyLegendarySpike('Bloodthirster', 1, 0, 0)).toBe('healing');
    expect(classifyEnemyLegendarySpike('Infinity Edge', 5, 0, 0)).toBe('fed-carry');
    expect(classifyEnemyLegendarySpike('Infinity Edge', 2, 0, 0)).toBeUndefined();
    expect(classifyEnemyLegendarySpike('Thornmail', 1, 1, 0)).toBeUndefined();
  });
});

describe('detectTurningPoints', () => {
  it('seeds baseline on prev=null without replaying historical events', () => {
    const state = createDetectorState();
    const snap = makeSnapshot({
      events: [{ eventId: 1, eventName: 'BaronKill', eventTime: 590, killerName: 'Enemy#NA1' }],
      combatGoldDiff: 4500,
    });

    const out = detectTurningPoints(null, snap, state, { proactiveLevel: 'standard' }, 1000);
    expect(out).toEqual([]);
    expect(state.seenEventIds.has(1)).toBe(true);
    expect(state.lastGoldBucket).toBe(1);
    expect(state.lastLeadSide).toBe('ally');
  });

  it('suppresses K2, K3, and K4 completely in Arena (CHERRY)', () => {
    const state = createDetectorState();
    const prev = makeSnapshot({ gameMode: 'CHERRY', gameTime: 400 });
    detectTurningPoints(null, prev, state, { proactiveLevel: 'standard', gameMode: 'arena' }, 1000);

    const next = makeSnapshot({
      gameMode: 'CHERRY',
      gameTime: 410,
      allPlayers: [
        makePlayer({ riotId: 'Me#NA1', team: 'ORDER', isDead: true, respawnTimer: 20, deaths: 2 }),
        makePlayer({
          riotId: 'Enemy#NA1',
          team: 'CHAOS',
          kills: 6,
          items: [makeItem(3041, "Mejai's Soulstealer", 2600)],
        }),
      ],
      events: [{ eventId: 9, eventName: 'BaronKill', eventTime: 409, killerName: 'Enemy#NA1' }],
    });

    expect(detectTurningPoints(prev, next, state, { proactiveLevel: 'standard' }, 20_000)).toEqual([]);
  });

  it('suppresses all proactive triggers when proactiveLevel is on-demand', () => {
    const state = createDetectorState();
    const prev = makeSnapshot({ gameTime: 600 });
    detectTurningPoints(null, prev, state, { proactiveLevel: 'on-demand' }, 1000);

    const next = makeSnapshot({
      gameTime: 610,
      allPlayers: [
        makePlayer({ riotId: 'Me#NA1', team: 'ORDER', isDead: true, respawnTimer: 25, deaths: 2 }),
        makePlayer({ riotId: 'Enemy#NA1', team: 'CHAOS', kills: 5, items: [makeItem(3072, 'Bloodthirster', 3400)] }),
      ],
      events: [{ eventId: 5, eventName: 'BaronKill', eventTime: 609, killerName: 'Enemy#NA1' }],
    });

    expect(detectTurningPoints(prev, next, state, { proactiveLevel: 'on-demand' }, 10_000)).toEqual([]);
  });

  it('triggers K2 Death Review, skips respawn <8s, folds newly completed enemy legendaries, and rate-limits ARAM to 120s', () => {
    const state = createDetectorState();
    const allyItems = [makeItem(3031, 'Infinity Edge', 3000)];
    const base = makeSnapshot({
      gameTime: 600,
      allPlayers: [
        makePlayer({ riotId: 'Me#NA1', team: 'ORDER', deaths: 0, items: allyItems }),
        makePlayer({ riotId: 'Enemy#NA1', team: 'CHAOS', items: [makeItem(1038, 'B. F. Sword', 1300)] }),
      ],
    });
    detectTurningPoints(null, base, state, { proactiveLevel: 'minimal' }, 0);

    // Enemy buys legendary while alive in minimal mode (folded, no alive K3; diff stays inside ±3000)
    const enemyBought = makeSnapshot({
      gameTime: 620,
      allPlayers: [
        makePlayer({ riotId: 'Me#NA1', team: 'ORDER', deaths: 0, items: allyItems }),
        makePlayer({ riotId: 'Enemy#NA1', team: 'CHAOS', championName: 'Draven', zhName: '德莱文', items: [makeItem(3072, 'Bloodthirster', 3400)] }),
      ],
    });
    expect(detectTurningPoints(base, enemyBought, state, { proactiveLevel: 'minimal' }, 20_000)).toEqual([]);
    expect(state.pendingEnemyLegendaries).toHaveLength(1);

    // Short death (<8s respawn) skipped; pending legendaries stay queued
    const shortDeath = makeSnapshot({
      gameTime: 630,
      allPlayers: [
        makePlayer({ riotId: 'Me#NA1', team: 'ORDER', isDead: true, respawnTimer: 6, deaths: 1, items: allyItems }),
        makePlayer({ riotId: 'Enemy#NA1', team: 'CHAOS', championName: 'Draven', zhName: '德莱文', items: [makeItem(3072, 'Bloodthirster', 3400)] }),
      ],
    });
    expect(detectTurningPoints(enemyBought, shortDeath, state, { proactiveLevel: 'minimal' }, 30_000)).toEqual([]);
    expect(state.pendingEnemyLegendaries).toHaveLength(1);

    // Alive again, then real death (respawn 18s)
    const aliveAgain = makeSnapshot({
      gameTime: 640,
      allPlayers: [
        makePlayer({ riotId: 'Me#NA1', team: 'ORDER', isDead: false, respawnTimer: 0, deaths: 1, items: allyItems }),
        makePlayer({ riotId: 'Enemy#NA1', team: 'CHAOS', championName: 'Draven', zhName: '德莱文', items: [makeItem(3072, 'Bloodthirster', 3400)] }),
      ],
    });
    detectTurningPoints(shortDeath, aliveAgain, state, { proactiveLevel: 'minimal' }, 40_000);

    const realDeath = makeSnapshot({
      gameTime: 700,
      allPlayers: [
        makePlayer({ riotId: 'Me#NA1', team: 'ORDER', isDead: true, respawnTimer: 18, deaths: 2, items: allyItems }),
        makePlayer({ riotId: 'Enemy#NA1', team: 'CHAOS', championName: 'Draven', zhName: '德莱文', items: [makeItem(3072, 'Bloodthirster', 3400)] }),
      ],
      events: [
        { eventId: 10, eventName: 'ChampionKill', eventTime: 699, killerName: 'Enemy#NA1', victimName: 'Me', assisters: ['Sup'] },
      ],
    });
    const k2 = detectTurningPoints(aliveAgain, realDeath, state, { proactiveLevel: 'minimal' }, 100_000);
    expect(k2).toHaveLength(1);
    expect(k2[0].kind).toBe('DEATH_REVIEW');
    expect(k2[0].priority).toBe(2);
    expect(k2[0].ttlMs).toBe(15_000);
    expect((k2[0].payload.newEnemyLegendaries as unknown[]).length).toBe(1);
    expect(state.pendingEnemyLegendaries).toHaveLength(0);

    // ARAM 120s rate limit
    const aramState = createDetectorState();
    const aram0 = makeSnapshot({
      gameMode: 'KIWI',
      gameTime: 300,
      allPlayers: [makePlayer({ riotId: 'Me#NA1', team: 'ORDER', deaths: 0 }), makePlayer({ riotId: 'Enemy#NA1', team: 'CHAOS' })],
    });
    detectTurningPoints(null, aram0, aramState, { proactiveLevel: 'minimal' }, 10_000);

    const aramDeath1 = makeSnapshot({
      gameMode: 'KIWI',
      gameTime: 320,
      allPlayers: [makePlayer({ riotId: 'Me#NA1', team: 'ORDER', isDead: true, respawnTimer: 14, deaths: 1 }), makePlayer({ riotId: 'Enemy#NA1', team: 'CHAOS' })],
    });
    expect(detectTurningPoints(aram0, aramDeath1, aramState, { proactiveLevel: 'minimal' }, 30_000)).toHaveLength(1);

    const aramAlive = makeSnapshot({
      gameMode: 'KIWI',
      gameTime: 380,
      allPlayers: [makePlayer({ riotId: 'Me#NA1', team: 'ORDER', isDead: false, deaths: 1 }), makePlayer({ riotId: 'Enemy#NA1', team: 'CHAOS' })],
    });
    detectTurningPoints(aramDeath1, aramAlive, aramState, { proactiveLevel: 'minimal' }, 90_000);

    const aramDeath2TooSoon = makeSnapshot({
      gameMode: 'KIWI',
      gameTime: 390,
      allPlayers: [makePlayer({ riotId: 'Me#NA1', team: 'ORDER', isDead: true, respawnTimer: 14, deaths: 2 }), makePlayer({ riotId: 'Enemy#NA1', team: 'CHAOS' })],
    });
    expect(detectTurningPoints(aramAlive, aramDeath2TooSoon, aramState, { proactiveLevel: 'minimal' }, 100_000)).toEqual([]);

    const aramDeath3Allowed = makeSnapshot({
      gameMode: 'KIWI',
      gameTime: 460,
      allPlayers: [makePlayer({ riotId: 'Me#NA1', team: 'ORDER', isDead: true, respawnTimer: 16, deaths: 3 }), makePlayer({ riotId: 'Enemy#NA1', team: 'CHAOS' })],
    });
    expect(detectTurningPoints(aramAlive, aramDeath3Allowed, aramState, { proactiveLevel: 'minimal' }, 151_000)).toHaveLength(1);
  });

  it('enforces K4 <3:00 silence, 75s cooldown, 10s combat-hush, dedupe, soul-point, gold-cross, and gold-flip hysteresis', () => {
    const state = createDetectorState();
    const early0 = makeSnapshot({ gameTime: 100, combatGoldDiff: 0 });
    detectTurningPoints(null, early0, state, { proactiveLevel: 'minimal' }, 0);

    // Silent before 3:00 (180s)
    const earlySwing = makeSnapshot({
      gameTime: 150,
      combatGoldDiff: 3500,
      events: [{ eventId: 1, eventName: 'InhibKilled', eventTime: 149, turretKilled: 'Barracks_T2_Mid' }],
    });
    expect(detectTurningPoints(early0, earlySwing, state, { proactiveLevel: 'minimal' }, 50_000)).toEqual([]);

    // Reset baseline at 10:00 with 2 ally dragons already
    const dState = createDetectorState();
    const dEvents: LiveEventRecord[] = [
      { eventId: 1, eventName: 'DragonKill', eventTime: 300, killerName: 'Me#NA1', dragonType: 'Fire' },
      { eventId: 2, eventName: 'DragonKill', eventTime: 500, killerName: 'Me#NA1', dragonType: 'Water' },
    ];
    const s0 = makeSnapshot({ gameTime: 600, combatGoldDiff: 0, events: dEvents });
    detectTurningPoints(null, s0, dState, { proactiveLevel: 'minimal' }, 100_000);
    expect(dState.allyDragonCount).toBe(2);

    // 3rd dragon triggers Soul-point K4
    const s1 = makeSnapshot({
      gameTime: 700,
      combatGoldDiff: 0,
      events: [...dEvents, { eventId: 3, eventName: 'DragonKill', eventTime: 699, killerName: 'Me#NA1', dragonType: 'Earth' }],
    });
    const soulPoint = detectTurningPoints(s0, s1, dState, { proactiveLevel: 'minimal' }, 200_000);
    expect(soulPoint).toHaveLength(1);
    expect(soulPoint[0].kind).toBe('SWING_CALL');
    expect(soulPoint[0].payload.swingType).toBe('soul-point');
    expect(soulPoint[0].ttlMs).toBe(15_000);

    // Baron inside 75s cooldown is suppressed
    const s2 = makeSnapshot({
      gameTime: 740,
      combatGoldDiff: 0,
      events: [...s1.events, { eventId: 4, eventName: 'BaronKill', eventTime: 739, killerName: 'Me#NA1' }],
    });
    expect(detectTurningPoints(s1, s2, dState, { proactiveLevel: 'minimal' }, 240_000)).toEqual([]);

    // Combat hush: ChampionKill happens at 290_000; Baron at 295_000 is hushed (<10s)
    const sKill = makeSnapshot({
      gameTime: 790,
      events: [...s2.events, { eventId: 5, eventName: 'ChampionKill', eventTime: 789, killerName: 'Me#NA1', victimName: 'Enemy#NA1' }],
    });
    expect(detectTurningPoints(s2, sKill, dState, { proactiveLevel: 'minimal' }, 290_000)).toEqual([]);

    const sBaronHushed = makeSnapshot({
      gameTime: 795,
      events: [...sKill.events, { eventId: 6, eventName: 'BaronKill', eventTime: 794, killerName: 'Me#NA1' }],
    });
    expect(detectTurningPoints(sKill, sBaronHushed, dState, { proactiveLevel: 'minimal' }, 295_000)).toEqual([]);

    // After combat-hush expires (>10s) and past 75s cooldown, gold threshold +3000 triggers
    const sGold3k = makeSnapshot({
      gameTime: 820,
      combatGoldDiff: 3200,
      events: sBaronHushed.events,
    });
    const goldUp = detectTurningPoints(sBaronHushed, sGold3k, dState, { proactiveLevel: 'minimal' }, 310_000);
    expect(goldUp).toHaveLength(1);
    expect(goldUp[0].payload.swingType).toBe('gold-threshold');
    expect(goldUp[0].payload.threshold).toBe(3000);

    // Small dip to -1200 stays inside ±1500 hysteresis => no flip
    const sHysteresis = makeSnapshot({
      gameTime: 900,
      combatGoldDiff: -1200,
      events: sGold3k.events,
    });
    expect(detectTurningPoints(sGold3k, sHysteresis, dState, { proactiveLevel: 'minimal' }, 400_000)).toEqual([]);

    // Drop to -1600 crosses hysteresis => flips ally -> enemy!
    const sFlip = makeSnapshot({
      gameTime: 910,
      combatGoldDiff: -1600,
      events: sHysteresis.events,
    });
    const flip = detectTurningPoints(sHysteresis, sFlip, dState, { proactiveLevel: 'minimal' }, 410_000);
    expect(flip).toHaveLength(1);
    expect(flip[0].payload.swingType).toBe('gold-flip');
    expect(flip[0].payload.fromSide).toBe('ally');
    expect(flip[0].payload.toSide).toBe('enemy');

    // Duplicate Baron event in same 5-min window deduped
    const sBaronDup1 = makeSnapshot({
      gameTime: 1200,
      combatGoldDiff: -1600,
      events: [...sFlip.events, { eventId: 20, eventName: 'BaronKill', eventTime: 1200, killerName: 'Enemy#NA1' }],
    });
    expect(detectTurningPoints(sFlip, sBaronDup1, dState, { proactiveLevel: 'minimal' }, 500_000)).toHaveLength(1);

    const sBaronDup2 = makeSnapshot({
      gameTime: 1210,
      combatGoldDiff: -1600,
      events: [...sBaronDup1.events, { eventId: 21, eventName: 'BaronKill', eventTime: 1210, killerName: 'Enemy#NA1' }],
    });
    expect(detectTurningPoints(sBaronDup1, sBaronDup2, dState, { proactiveLevel: 'minimal' }, 600_000)).toEqual([]);
  });

  it('activates alive K3 Threat Adaptation ONLY in standard mode and dedupes threat:{enemy}:{itemId}', () => {
    const allyItems = [makeItem(3031, 'Infinity Edge', 3000)];
    const base = makeSnapshot({
      gameTime: 600,
      allPlayers: [
        makePlayer({ riotId: 'Me#NA1', team: 'ORDER', items: allyItems }),
        makePlayer({ riotId: 'Enemy#NA1', team: 'CHAOS', kills: 2, items: [makeItem(1058, 'Needlessly Large Rod', 1200)] }),
      ],
    });

    // Minimal mode: silent (diff stays inside ±3000)
    const minState = createDetectorState();
    detectTurningPoints(null, base, minState, { proactiveLevel: 'minimal' }, 0);
    const spikeSnap = makeSnapshot({
      gameTime: 620,
      allPlayers: [
        makePlayer({ riotId: 'Me#NA1', team: 'ORDER', items: allyItems }),
        makePlayer({
          riotId: 'Enemy#NA1',
          team: 'CHAOS',
          kills: 2,
          items: [makeItem(3157, "Zhonya's Hourglass", 3250)],
        }),
      ],
    });
    expect(detectTurningPoints(base, spikeSnap, minState, { proactiveLevel: 'minimal' }, 20_000)).toEqual([]);

    // Standard mode: fires K3 and consumes pending item
    const stdState = createDetectorState();
    detectTurningPoints(null, base, stdState, { proactiveLevel: 'standard' }, 0);
    const k3 = detectTurningPoints(base, spikeSnap, stdState, { proactiveLevel: 'standard' }, 20_000);
    expect(k3).toHaveLength(1);
    expect(k3[0].kind).toBe('THREAT_ADAPT');
    expect(k3[0].priority).toBe(4);
    expect(k3[0].dedupeKey).toBe('threat:Enemy#NA1:3157');
    expect(k3[0].payload.spikeCategory).toBe('zhonya-ga-qss');
    expect(stdState.pendingEnemyLegendaries).toHaveLength(0);

    // Same item again won't re-fire
    const repeat = makeSnapshot({
      gameTime: 720,
      allPlayers: spikeSnap.allPlayers,
    });
    expect(detectTurningPoints(spikeSnap, repeat, stdState, { proactiveLevel: 'standard' }, 120_000)).toEqual([]);
  });

  it('resets detector state cleanly when gameTime jumps backwards or matchId changes (cross-match/reconnect)', () => {
    const state = createDetectorState();
    const s1 = makeSnapshot({
      matchId: 'match-A',
      gameTime: 400,
      events: [{ eventId: 1, eventName: 'BaronKill', eventTime: 390 }],
    });
    detectTurningPoints(null, s1, state, { proactiveLevel: 'standard' }, 100_000);
    expect(state.seenEventIds.has(1)).toBe(true);

    // Cross-match transition even with HIGHER gameTime (e.g. cold reconnect at 12:00) must re-baseline without firing bursts!
    const crossMatch = makeSnapshot({
      matchId: 'match-B',
      gameTime: 720,
      combatGoldDiff: 5000,
      events: [{ eventId: 2, eventName: 'BaronKill', eventTime: 700, killerName: 'Enemy#NA1' }],
    });
    expect(detectTurningPoints(s1, crossMatch, state, { proactiveLevel: 'standard' }, 200_000)).toEqual([]);
    expect(state.seenEventIds.has(1)).toBe(false);
    expect(state.seenEventIds.has(2)).toBe(true);

    const newGame = makeSnapshot({ matchId: 'match-B', gameTime: 25, events: [] });
    expect(detectTurningPoints(crossMatch, newGame, state, { proactiveLevel: 'minimal' }, 220_000)).toEqual([]);
    expect(state.seenEventIds.size).toBe(0);
  });
});

describe('LiveClientWatcher & fetchPostGameBundle offline behavior', () => {
  it('stays cleanly disconnected against a closed local port and tracks empty log', async () => {
    const closedPort = await getClosedPort();
    const changes: boolean[] = [];
    const watcher = new LiveClientWatcher({
      getPatch: () => makePatch(),
      onSnapshot: () => {},
      onConnectionChange: (c) => changes.push(c),
      endpointUrl: `https://127.0.0.1:${closedPort}/liveclientdata/allgamedata`,
      pollIntervalMs: 5000,
      requestTimeoutMs: 300,
    });

    watcher.start('match-offline');
    await new Promise((resolve) => setTimeout(resolve, 100));
    watcher.stop();

    expect(watcher.isConnected()).toBe(false);
    expect(watcher.getLastSnapshot()).toBeNull();
    expect(watcher.getEventLogSummary()).toBeNull();
    expect(watcher.getEventLog().matchId).toBe('match-offline');
    expect(changes).toEqual([]);
  });

  it('synthesizes PostGameBundle from liveLog when LCU creds are null and marks remake <300s', async () => {
    const patch = makePatch();
    const finalSnap = makeSnapshot({ gameTime: 210 });
    const remakeBundle = await fetchPostGameBundle({
      creds: null,
      matchId: 'sim-remake',
      patch,
      liveLog: {
        matchId: 'sim-remake',
        gameMode: 'CLASSIC',
        durationSec: 210,
        win: false,
        myChampionId: 222,
        myChampionZh: '金克丝',
        myDeathTimesSec: [120],
        majorEvents: [{ eventId: 1, eventName: 'ChampionKill', eventTime: 120, killerName: 'Enemy#NA1', victimName: 'Me#NA1' }],
        goldDiffSamples: [{ gameTime: 60, diff: 0 }, { gameTime: 180, diff: -500 }],
        finalSnapshot: finalSnap,
      },
    });

    expect(remakeBundle.isRemake).toBe(true);
    expect(remakeBundle.durationSec).toBe(210);
    expect(remakeBundle.myChampionZh).toBe('金克丝');
    expect(remakeBundle.sourceFlags).toEqual({
      hasEogBlock: false,
      hasMatchDetail: false,
      hasTimeline: false,
      hasLiveLog: true,
    });
    expect(remakeBundle.participants).toHaveLength(2);
    expect(remakeBundle.timelineFrames).toHaveLength(2);
    expect(remakeBundle.timelineEvents).toHaveLength(1);
    expect(remakeBundle.timelineEvents[0].killerChampZh).toBe('德莱文');
    expect(remakeBundle.timelineEvents[0].victimChampZh).toBe('金克丝');
  });

  it('degrades gracefully with bounded retries when LCU port is unreachable and marks >=300s as non-remake', async () => {
    const closedPort = await getClosedPort();
    const bundle = await fetchPostGameBundle({
      creds: { port: closedPort, password: 'fake' },
      gameId: 999999,
      matchId: 'match-300',
      patch: makePatch(),
      retryDelaysMs: [10],
      requestTimeoutMs: 200,
      liveLog: {
        matchId: 'match-300',
        gameMode: 'KIWI',
        durationSec: 300,
        win: true,
        myChampionId: 222,
        myChampionZh: '金克丝',
        myDeathTimesSec: [],
        majorEvents: [],
        goldDiffSamples: [{ gameTime: 300, diff: 1200 }],
        finalSnapshot: makeSnapshot({ gameMode: 'KIWI', gameTime: 300 }),
      },
    });

    expect(bundle.isRemake).toBe(false);
    expect(bundle.win).toBe(true);
    expect(bundle.gameMode).toBe('KIWI');
    expect(bundle.sourceFlags.hasEogBlock).toBe(false);
    expect(bundle.sourceFlags.hasTimeline).toBe(false);
    expect(bundle.sourceFlags.hasLiveLog).toBe(true);

    // Resolved item names attached from liveLog.finalSnapshot / COMMON_ITEM_NAMES_ZH
    const meWithNames = bundle.participants.find((p) => p.isMe) as
      | (typeof bundle.participants[number] & { itemNames?: string[] })
      | undefined;
    expect(meWithNames?.itemNames).toContain('无尽之刃');
  });

  it('never classifies missing telemetry (durationSec === 0) as a remake and respects AbortSignal', async () => {
    const controller = new AbortController();
    controller.abort();
    const bundle = await fetchPostGameBundle({
      creds: { port: 12345, password: 'fake' },
      gameId: 777777,
      matchId: 'match-lag',
      patch: makePatch(),
      liveLog: null,
      signal: controller.signal,
    });
    expect(bundle.durationSec).toBe(0);
    expect(bundle.isRemake).toBe(false);
  });
});
