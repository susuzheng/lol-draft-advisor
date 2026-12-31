import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PassThrough } from 'stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AugmentScanResult,
  CoachStatusState,
  IAugmentOcrService,
  ITtsService,
  LcuGameflowMatchInfo,
  LiveGameSnapshot,
  PillDisplayEvent,
  PostGameBundle,
  TtsAudioPayload,
} from '../src/shared/coachTypes';
import { DEFAULT_SETTINGS, type AppSettings, type DraftState } from '../src/shared/types';
import { AgyStreamPool } from '../src/main/agyStreamPool';
import { CoachMemoryStore } from '../src/main/coachMemoryStore';
import {
  COACH_MODELS,
  CoachOrchestrator,
  type CoachLlmRunRequest,
  type CoachLlmRunResult,
} from '../src/main/coachOrchestrator';
import {
  LIVE_DATA_BOUNDARY,
  buildDebriefQaPrompt,
  buildGamePlanPrompt,
  buildLiveCoachTurnPrompt,
  buildPostGameDebriefPrompt,
  extractAugmentRecommendation,
  parseDebriefQaResponse,
  parseGamePlanResponse,
  parseLiveUtteranceResponse,
  parsePostGameDebriefResponse,
} from '../src/main/coachPrompts';

// ============================================================================
// Fake Child Process Harness for AgyStreamPool v2 Tests
// ============================================================================

class FakeChildProcess extends EventEmitter {
  pid: number;
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  writtenLines: string[] = [];
  private stdinBuf = '';

  constructor(pid: number, onUserPrompt: (child: FakeChildProcess, promptText: string) => void) {
    super();
    this.pid = pid;
    this.stdin.setEncoding('utf8');
    this.stdin.on('data', (chunk: string) => {
      this.stdinBuf += chunk;
      let idx: number;
      while ((idx = this.stdinBuf.indexOf('\n')) !== -1) {
        const line = this.stdinBuf.slice(0, idx).trim();
        this.stdinBuf = this.stdinBuf.slice(idx + 1);
        if (!line) continue;
        this.writtenLines.push(line);
        try {
          const parsed = JSON.parse(line) as { event?: string; message?: { content?: string } };
          if (parsed.event === 'user') {
            onUserPrompt(this, parsed.message?.content ?? '');
          }
        } catch {
          // Ignore malformed test input
        }
      }
    });
  }

  emitInit(): void {
    this.stdout.write(`${JSON.stringify({ event: 'init' })}\n`);
  }

  emitResult(
    response: string,
    status = 'SUCCESS',
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      thinking_tokens?: number;
      cache_read_tokens?: number;
    },
  ): void {
    this.stdout.write(
      `${JSON.stringify({
        event: 'result',
        result: {
          status,
          response,
          usage: usage ?? {
            input_tokens: 500,
            output_tokens: 80,
            thinking_tokens: 40,
            cache_read_tokens: 350,
          },
        },
      })}\n`,
    );
  }
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 15));
}

function makeTempMemoryPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coach-mem-test-'));
  return path.join(dir, 'coach_memory.json');
}

function makeBaseDraft(overrides?: Partial<DraftState>): DraftState {
  return {
    source: 'lcu',
    connected: true,
    inChampSelect: true,
    gameMode: 'sr-draft',
    patch: '16.24',
    turnState: 'FINALIZATION',
    phase: 'ChampSelect',
    timeLeftMs: 25000,
    localPlayerCellId: 1,
    myTeam: [
      { cellId: 1, championId: 222, intentId: 0, effectiveChampionId: 222, status: 'locked', assignedPosition: 'BOTTOM' },
      { cellId: 2, championId: 117, intentId: 0, effectiveChampionId: 117, status: 'locked', assignedPosition: 'UTILITY' },
    ],
    theirTeam: [
      { cellId: 6, championId: 119, intentId: 0, effectiveChampionId: 119, status: 'locked', inferredRole: 'BOTTOM' },
      { cellId: 7, championId: 111, intentId: 0, effectiveChampionId: 111, status: 'locked', inferredRole: 'UTILITY' },
    ],
    bans: [],
    updatedAt: Date.now(),
    ...overrides,
  };
}

function makeLiveSnap(overrides?: Partial<LiveGameSnapshot>): LiveGameSnapshot {
  return {
    source: 'live-2999',
    matchId: 'match-1',
    gameMode: 'CLASSIC',
    mapNumber: 11,
    mapTerrain: 'Infernal',
    gameTime: 420,
    myRiotId: 'Player#NA1',
    myTeam: 'ORDER',
    activeCurrentGold: 1300,
    activeStats: {
      attackDamage: 140,
      abilityPower: 0,
      armor: 52,
      magicResist: 38,
      maxHealth: 1200,
      critChance: 25,
      abilityHaste: 0,
    },
    allPlayers: [
      {
        riotId: 'Player#NA1',
        summonerName: 'Player',
        championName: 'Jinx',
        rawChampionName: 'game_character_displayname_Jinx',
        championId: 222,
        zhName: '金克丝',
        team: 'ORDER',
        position: 'BOTTOM',
        level: 8,
        isDead: false,
        respawnTimer: 0,
        kills: 1,
        deaths: 0,
        assists: 2,
        creepScore: 95,
        wardScore: 4,
        keystoneName: 'Lethal Tempo',
        spellOne: 'Flash',
        spellTwo: 'Barrier',
        items: [
          { itemId: 6672, displayName: 'Kraken Slayer', price: 3100, count: 1, consumable: false, slot: 0 },
        ],
        combatGold: 3100,
      },
      {
        riotId: 'EnemyJg#NA1',
        summonerName: 'EnemyJg',
        championName: 'Vi',
        rawChampionName: 'game_character_displayname_Vi',
        championId: 254,
        zhName: '蔚',
        team: 'CHAOS',
        position: 'JUNGLE',
        level: 8,
        isDead: false,
        respawnTimer: 0,
        kills: 3,
        deaths: 1,
        assists: 2,
        creepScore: 80,
        wardScore: 5,
        items: [
          { itemId: 6610, displayName: 'Sundered Sky', price: 3100, count: 1, consumable: false, slot: 0 },
        ],
        combatGold: 3100,
      },
    ],
    events: [{ eventId: 1, eventName: 'GameStart', eventTime: 0 }],
    allyCombatGold: 3100,
    enemyCombatGold: 3100,
    combatGoldDiff: 0,
    capturedAt: Date.now(),
    ...overrides,
  };
}

// ============================================================================
// 1. AgyStreamPool v2 Tests
// ============================================================================

describe('AgyStreamPool v2 (lanes, stateful mode, no busy kill, LRU protection)', () => {
  it('separates stateful match-coach from stateless draft without prepending reset header or killing busy worker', async () => {
    const killedPids: number[] = [];
    const spawned: FakeChildProcess[] = [];
    const receivedPrompts: string[] = [];
    let pendingResolver: (() => void) | null = null;
    let nextPid = 1000;

    const pool = new AgyStreamPool({
      maxWorkers: 4,
      spawnFn: ((_cmd: string, _args: string[]) => {
        const child = new FakeChildProcess(++nextPid, (c, prompt) => {
          receivedPrompts.push(prompt);
          if (receivedPrompts.length === 1) {
            // Delay first stateful turn so a second turn queues cleanly behind it!
            pendingResolver = () => c.emitResult('{"turn":1}');
          } else {
            queueMicrotask(() => c.emitResult(`{"turn":${receivedPrompts.length}}`));
          }
        });
        spawned.push(child);
        queueMicrotask(() => child.emitInit());
        return child as unknown as ReturnType<typeof import('child_process').spawn>;
      }) as unknown as typeof import('child_process').spawn,
      killTreeFn: (pid) => {
        if (pid) killedPids.push(pid);
      },
    });

    const p1 = pool.runTurn({
      agyPath: 'agy.exe',
      sandboxDir: os.tmpdir(),
      model: COACH_MODELS.live,
      laneKey: 'match-coach:m1',
      sessionMode: 'stateful',
      maxTurns: 18,
      idleTtlMs: 900_000,
      prompt: 'TURN_1_HEADER',
      timeoutMs: 5000,
    });

    await flushMicrotasks();
    expect(pool.isLaneBusy('match-coach:m1')).toBe(true);

    // Queue turn 2 on the same stateful lane while turn 1 is busy -> must NOT kill worker!
    const p2 = pool.runTurn({
      agyPath: 'agy.exe',
      sandboxDir: os.tmpdir(),
      model: COACH_MODELS.live,
      laneKey: 'match-coach:m1',
      sessionMode: 'stateful',
      maxTurns: 18,
      idleTtlMs: 900_000,
      prompt: 'TURN_2_DELTA',
      timeoutMs: 5000,
    });

    await flushMicrotasks();
    expect(killedPids).toHaveLength(0);
    expect(spawned).toHaveLength(1);

    pendingResolver?.();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.text).toBe('{"turn":1}');
    expect(r2.text).toBe('{"turn":2}');
    expect(spawned).toHaveLength(1); // Reused the exact same worker!
    expect(receivedPrompts[1]).toBe('TURN_2_DELTA'); // NO stateless reset header!
    expect(pool.getLaneTurnCount('match-coach:m1')).toBe(2);

    // Stateless lane still prepends reset header on turn 2
    await pool.runTurn({
      agyPath: 'agy.exe',
      sandboxDir: os.tmpdir(),
      model: COACH_MODELS.gameplan,
      laneKey: 'draft',
      sessionMode: 'stateless',
      prompt: 'DRAFT_1',
      timeoutMs: 5000,
    });
    await pool.runTurn({
      agyPath: 'agy.exe',
      sandboxDir: os.tmpdir(),
      model: COACH_MODELS.gameplan,
      laneKey: 'draft',
      sessionMode: 'stateless',
      prompt: 'DRAFT_2',
      timeoutMs: 5000,
    });
    expect(receivedPrompts[3]).toContain('【新对局，完全忽略上一轮对话与历史英雄】');

    pool.retireLane('match-coach:m1');
    expect(pool.getLaneTurnCount('match-coach:m1')).toBe(0);
    expect(killedPids).toContain(spawned[0].pid);

    pool.disposeAll();
  });

  it('protects idle match-coach:* worker during LRU eviction in favor of non-match lanes', async () => {
    const killedPids: number[] = [];
    const pidByLane = new Map<string, number>();
    let nextPid = 2000;

    const pool = new AgyStreamPool({
      maxWorkers: 2,
      spawnFn: ((_cmd: string, args: string[]) => {
        const modelIdx = args.indexOf('--model');
        const model = modelIdx >= 0 ? args[modelIdx + 1] : '';
        const pid = ++nextPid;
        pidByLane.set(model, pid);
        const child = new FakeChildProcess(pid, (c) => {
          queueMicrotask(() => c.emitResult('{"ok":true}'));
        });
        queueMicrotask(() => child.emitInit());
        return child as unknown as ReturnType<typeof import('child_process').spawn>;
      }) as unknown as typeof import('child_process').spawn,
      killTreeFn: (pid) => {
        if (pid) killedPids.push(pid);
      },
    });

    // Spawn match-coach FIRST (oldest), then draft (newer), then postgame (triggers eviction)
    await pool.runTurn({
      agyPath: 'agy.exe',
      sandboxDir: os.tmpdir(),
      model: 'model-match',
      laneKey: 'match-coach:active',
      sessionMode: 'stateful',
      prompt: 'p1',
      timeoutMs: 5000,
    });
    await pool.runTurn({
      agyPath: 'agy.exe',
      sandboxDir: os.tmpdir(),
      model: 'model-draft',
      laneKey: 'draft',
      sessionMode: 'stateless',
      prompt: 'p2',
      timeoutMs: 5000,
    });
    await pool.runTurn({
      agyPath: 'agy.exe',
      sandboxDir: os.tmpdir(),
      model: 'model-post',
      laneKey: 'postgame',
      sessionMode: 'stateless',
      prompt: 'p3',
      timeoutMs: 5000,
    });

    // Draft worker must be evicted instead of older match-coach:active!
    expect(killedPids).toContain(pidByLane.get('model-draft'));
    expect(killedPids).not.toContain(pidByLane.get('model-match'));
    expect(pool.getLaneTurnCount('match-coach:active')).toBe(1);

    pool.disposeAll();
  });

  it('serializes same-tick concurrent stateful calls without racing and deltas cumulative cache_read_tokens', async () => {
    const spawned: FakeChildProcess[] = [];
    const order: string[] = [];
    const cumCacheByTurn = [0, 16357, 34414];
    let nextPid = 3000;

    const pool = new AgyStreamPool({
      maxWorkers: 4,
      spawnFn: ((_cmd: string, _args: string[]) => {
        const child = new FakeChildProcess(++nextPid, (c, prompt) => {
          const turnIdx = order.length;
          order.push(prompt);
          setTimeout(() => {
            c.emitResult(`{"idx":${turnIdx + 1}}`, 'SUCCESS', {
              input_tokens: 21072,
              output_tokens: (turnIdx + 1) * 100,
              thinking_tokens: (turnIdx + 1) * 50,
              cache_read_tokens: cumCacheByTurn[turnIdx] ?? 34414,
            });
          }, 15);
        });
        spawned.push(child);
        queueMicrotask(() => child.emitInit());
        return child as unknown as ReturnType<typeof import('child_process').spawn>;
      }) as unknown as typeof import('child_process').spawn,
      killTreeFn: () => {},
    });

    // Fire 3 concurrent turns on the exact same tick on the same stateful lane!
    const [r1, r2, r3] = await Promise.all([
      pool.runTurn({
        agyPath: 'agy.exe',
        sandboxDir: os.tmpdir(),
        model: COACH_MODELS.live,
        laneKey: 'match-coach:race',
        sessionMode: 'stateful',
        maxTurns: 18,
        prompt: 'T1',
        timeoutMs: 5000,
      }),
      pool.runTurn({
        agyPath: 'agy.exe',
        sandboxDir: os.tmpdir(),
        model: COACH_MODELS.live,
        laneKey: 'match-coach:race',
        sessionMode: 'stateful',
        maxTurns: 18,
        prompt: 'T2',
        timeoutMs: 5000,
      }),
      pool.runTurn({
        agyPath: 'agy.exe',
        sandboxDir: os.tmpdir(),
        model: COACH_MODELS.live,
        laneKey: 'match-coach:race',
        sessionMode: 'stateful',
        maxTurns: 18,
        prompt: 'T3',
        timeoutMs: 5000,
      }),
    ]);

    expect(spawned).toHaveLength(1);
    expect(order).toEqual(['T1', 'T2', 'T3']);
    expect(r1.usage.cacheReadTokens).toBe(0);
    expect(r2.usage.cacheReadTokens).toBe(16357);
    expect(r3.usage.cacheReadTokens).toBe(18057); // 34414 - 16357 (not 163%!)
    pool.disposeAll();
  });
});

// ============================================================================
// 2. CoachMemoryStore (K8) Tests
// ============================================================================

describe('CoachMemoryStore (K8 rolling last-5 habits)', () => {
  const tempFiles: string[] = [];
  afterEach(() => {
    for (const f of tempFiles.splice(0)) {
      try {
        fs.rmSync(path.dirname(f), { recursive: true, force: true });
      } catch {
        // Ignore
      }
    }
  });

  it('persists rolling last 5 habits newest-first and recovers from corrupt JSON', () => {
    const filePath = makeTempMemoryPath();
    tempFiles.push(filePath);
    const store = new CoachMemoryStore(filePath);
    expect(store.getLatestHabit()).toBeNull();

    for (let i = 1; i <= 7; i++) {
      store.recordHabit({
        matchId: `m${i}`,
        championZh: '金克丝',
        habit: `习惯-${i}`,
        createdAt: 1000 + i,
      });
    }

    const recent = store.getRecentHabits();
    expect(recent).toHaveLength(5);
    expect(recent.map((h) => h.habit)).toEqual(['习惯-7', '习惯-6', '习惯-5', '习惯-4', '习惯-3']);

    // Reload from disk with fresh instance
    const reloaded = new CoachMemoryStore(filePath);
    expect(reloaded.getLatestHabit()?.habit).toBe('习惯-7');

    // removeHabit removes a single match cleanly and persists
    store.removeHabit('m6');
    expect(store.getRecentHabits().map((h) => h.matchId)).toEqual(['m7', 'm5', 'm4', 'm3']);
    const afterRemove = new CoachMemoryStore(filePath);
    expect(afterRemove.getHabits().map((h) => h.matchId)).toEqual(['m7', 'm5', 'm4', 'm3']);

    // clearHabits empties the store and persists
    store.clearHabits();
    expect(store.getRecentHabits()).toEqual([]);
    expect(new CoachMemoryStore(filePath).getLatestHabit()).toBeNull();

    // Corrupt file recovers cleanly
    fs.writeFileSync(filePath, '{corrupted json', 'utf8');
    const broken = new CoachMemoryStore(filePath);
    expect(broken.getRecentHabits()).toEqual([]);
  });
});

// ============================================================================
// 3. coachPrompts & Parsers Tests
// ============================================================================

describe('coachPrompts builders and parsers', () => {
  it('builds grounded prompts with LIVE_DATA_BOUNDARY, K8 habit, and K6 left/mid/right rules', () => {
    const gpPrompt = buildGamePlanPrompt(
      {
        matchId: 'm1',
        compKey: '222|119',
        gameMode: 'sr-draft',
        myRole: 'BOTTOM',
        myChampionId: 222,
        myChampionZh: '金克丝',
        allies: [{ championId: 222, zhName: '金克丝', enName: 'Jinx', role: 'BOTTOM', isMe: true }],
        enemies: [{ championId: 119, zhName: '德莱文', enName: 'Draven', role: 'BOTTOM' }],
      },
      { matchId: 'm0', championZh: '金克丝', habit: '敌方打野未露头不压过河道', createdAt: 1 },
    );
    expect(gpPrompt).toContain('敌方打野未露头不压过河道');
    expect(gpPrompt).toContain('OP.GG');

    const livePrompt = buildLiveCoachTurnPrompt(
      {
        id: 't1',
        kind: 'AUGMENT_PICK',
        priority: 1,
        dedupeKey: 'aug:1',
        gameTime: 300,
        createdAt: 1000,
        ttlMs: 20000,
        payload: {},
      },
      makeLiveSnap(),
      {
        isFirstTurn: true,
        headerPrefix: LIVE_DATA_BOUNDARY,
        recentEvents: [],
        pendingEnemyLegendaries: [],
        augmentHistory: [
          { gameTime: 120, offered: ['珠光护手', '踢踏舞'], recommendedSlot: 1, recommendedName: '珠光护手' },
        ],
        augmentCards: [
          { slot: 1, positionLabel: '左', rawText: 'Jeweled Gauntlet', matchedNameZh: '珠光护手', confidence: 0.9 },
          { slot: 2, positionLabel: '中', rawText: 'Tap Dancer', matchedNameZh: '踢踏舞', confidence: 0.9 },
          { slot: 3, positionLabel: '右', rawText: 'Symphony of War', matchedNameZh: '战争交响曲', confidence: 0.9 },
        ],
      },
    );
    expect(livePrompt).toContain('[NOW]');
    expect(livePrompt).toContain('实际选择未知');
    expect(livePrompt).toContain('选左边 / 选中间 / 选右边');
    expect(livePrompt).toContain(LIVE_DATA_BOUNDARY);
  });

  it('parses GamePlan, silent LiveUtterance, AugmentRecommendation (both 选左/选左边 & 选中/选中间 & 选右/选右边), Debrief items & Q&A', () => {
    const plan = parseGamePlanResponse(
      '```json\n{"winCondition":"拖金克丝两件套打团","lanePlan":"三级前控线防泰坦钩","watchOut":"蔚六级锁头","buildDeviation":"第二件补水银","voiceScript":"这把拖金克丝两件套，二级防泰坦钩，蔚六级后早补水银。"}\n```',
      { matchId: 'm1', compKey: 'k1', model: COACH_MODELS.gameplan, elapsedMs: 900, habitReminder: '少单走' },
    );
    expect(plan.buildDeviation).toBe('第二件补水银');
    expect(plan.habitReminder).toBe('少单走');

    const silent = parseLiveUtteranceResponse('{"speak":false,"tone":"info","voice":"","pill":""}', {
      id: 'u1',
      kind: 'THREAT_ADAPT',
      gameTime: 500,
      isUserRequested: false,
      model: COACH_MODELS.live,
      elapsedMs: 1200,
    });
    expect(silent.speak).toBe(false);
    expect(silent.voiceText).toBe('');

    const rec = extractAugmentRecommendation(
      '{"speak":true,"voice":"选中间，踢踏舞配金克丝拉扯极强","pill":"选中 · 踢踏舞","recommendedSlot":2,"recommendedName":"踢踏舞"}',
    );
    expect(rec).toEqual({ slot: 2, name: '踢踏舞' });
    expect(extractAugmentRecommendation('{"voice":"选左边珠光护手"}').slot).toBe(1);
    expect(extractAugmentRecommendation('{"voice":"选中间踢踏舞"}').slot).toBe(2);
    expect(extractAugmentRecommendation('{"voice":"选右边战争交响曲"}').slot).toBe(3);
    expect(extractAugmentRecommendation('{"voice":"选中踢踏舞"}').slot).toBe(2);

    const bundle: PostGameBundle = {
      matchId: 'm1',
      win: false,
      durationSec: 1800,
      isRemake: false,
      gameMode: 'CLASSIC',
      myChampionId: 222,
      myChampionZh: '金克丝',
      participants: [
        {
          championId: 222,
          championName: 'Jinx',
          zhName: '金克丝',
          teamId: 100,
          isMe: true,
          role: 'BOTTOM',
          kills: 4,
          deaths: 5,
          assists: 6,
          creepScore: 210,
          goldEarned: 11200,
          damageToChampions: 22000,
          damageTaken: 14000,
          visionScore: 15,
          items: [6672, 3123, 3033],
        },
      ],
      timelineFrames: [],
      timelineEvents: [
        { timestampSec: 400, type: 'CHAMPION_KILL', killerChampZh: '蔚', victimChampZh: '金克丝' },
      ],
      sourceFlags: { hasEogBlock: false, hasMatchDetail: false, hasTimeline: false, hasLiveLog: true },
    };

    const debriefPrompt = buildPostGameDebriefPrompt(bundle, plan, [
      { gameTime: 850, kind: 'SWING_CALL', spokenText: '避战德莱文先控线', pillPrimary: '避战控线', triggerSummary: 'swing' },
    ]);
    expect(debriefPrompt).toContain('避战德莱文先控线');
    expect(debriefPrompt).toContain('终局装备');
    expect(debriefPrompt).toContain('死刑宣告');
    expect(debriefPrompt).toContain('凡性提醒');

    const debrief = parsePostGameDebriefResponse(
      JSON.stringify({
        verdict: '中期两波小龙团失位导致崩盘',
        moments: [
          { gameTimeSec: 1200, timeLabel: '20:00', whatHappened: '大龙团被蔚先手', betterPlay: '等奥恩开完再进' },
          { gameTimeSec: 600, timeLabel: '10:00', whatHappened: '下路压线被越塔', betterPlay: '控线等盲僧反蹲' },
          { gameTimeSec: 900, timeLabel: '15:00', whatHappened: '单挑德莱文阵亡', betterPlay: '听教练建议先推中线', adherenceNote: '14:10已提醒避战' },
          { gameTimeSec: 1500, timeLabel: '25:00', whatHappened: '第4条应被截断', betterPlay: '不应出现' },
        ],
        nextGameHabit: '蔚有大时手里留闪现再交前压',
      }),
      bundle,
      { model: COACH_MODELS.postgame, elapsedMs: 12000 },
    );
    expect(debrief.moments).toHaveLength(3);
    expect(debrief.moments.map((m) => m.gameTimeSec)).toEqual([600, 900, 1200]);
    expect(debrief.moments[1].adherenceNote).toBe('14:10已提醒避战');
    expect(debrief.myDeathTimesSec).toEqual([400]);

    const qaPrompt = buildDebriefQaPrompt({
      bundle,
      debrief,
      gamePlan: plan,
      coachLedger: [],
      previousQa: [],
      question: '第二件不出飓风直接凡性提醒行吗？',
    });
    expect(qaPrompt).toContain(LIVE_DATA_BOUNDARY);
    expect(qaPrompt).toContain('凡性提醒');
    expect(qaPrompt).toContain('第二件不出飓风直接凡性提醒行吗？');
    expect(parseDebriefQaResponse('{"answer":"这把对面剑魔和德莱文双吸血，第二件补死刑宣告过渡再做飓风节奏更顺。"}')).toEqual({
      answer: '这把对面剑魔和德莱文双吸血，第二件补死刑宣告过渡再做飓风节奏更顺。',
    });
  });
});

// ============================================================================
// 4. CoachOrchestrator Full Lifecycle Tests
// ============================================================================

describe('CoachOrchestrator (K1–K8, queue superseding, remake guard, simulator)', () => {
  const tempFiles: string[] = [];
  afterEach(() => {
    for (const f of tempFiles.splice(0)) {
      try {
        fs.rmSync(path.dirname(f), { recursive: true, force: true });
      } catch {
        // Ignore
      }
    }
  });

  function createHarness(opts?: {
    settings?: Partial<AppSettings>;
    llmHandler?: (req: CoachLlmRunRequest) => Promise<CoachLlmRunResult>;
    ocrResult?: AugmentScanResult;
    postGameBundle?: Partial<PostGameBundle>;
  }) {
    const settings: AppSettings = { ...DEFAULT_SETTINGS, ...opts?.settings };
    const memPath = makeTempMemoryPath();
    tempFiles.push(memPath);
    const memoryStore = new CoachMemoryStore(memPath);
    const states: CoachStatusState[] = [];
    const ttsEmitted: TtsAudioPayload[] = [];
    const pillsEmitted: PillDisplayEvent[] = [];
    const llmCalls: CoachLlmRunRequest[] = [];
    let nowVal = 1_000_000;

    const ttsService: ITtsService = {
      synthesize: vi.fn(async ({ text }) => ({
        ok: true,
        chunksBase64: [Buffer.from(text).toString('base64')],
        cachedHits: 0,
        elapsedMs: 10,
      })),
      clearCache: vi.fn(),
    };

    const augmentOcr: IAugmentOcrService = {
      scanCards: vi.fn(async () =>
        opts?.ocrResult ?? {
          ok: true,
          cards: [
            { slot: 1, positionLabel: '左', rawText: 'Jeweled Gauntlet', matchedNameZh: '珠光护手', confidence: 0.95 },
            { slot: 2, positionLabel: '中', rawText: 'Tap Dancer', matchedNameZh: '踢踏舞', confidence: 0.95 },
            { slot: 3, positionLabel: '右', rawText: 'Symphony of War', matchedNameZh: '战争交响曲', confidence: 0.95 },
          ],
          ocrHash: 'hash-abc',
          elapsedMs: 120,
          languageUsed: 'en-US',
        },
      ),
      dispose: vi.fn(),
    };

    const defaultLlmHandler = async (req: CoachLlmRunRequest): Promise<CoachLlmRunResult> => {
      if (req.laneKey === 'gameplan') {
        return {
          model: req.model,
          text: JSON.stringify({
            winCondition: '拖金克丝两件套接管团战',
            lanePlan: '前三级控线防泰坦先手',
            watchOut: '蔚六级锁头配合辛德拉',
            buildDeviation: '二件补水银',
            voiceScript: '这把拖金克丝两件套，前三级防泰坦钩，蔚六级后早补水银。',
          }),
        };
      }
      if (req.laneKey === 'postgame') {
        return {
          model: req.model,
          text: JSON.stringify({
            verdict: '中期两波小龙团站位过前丢节奏',
            moments: [
              {
                gameTimeSec: 600,
                timeLabel: '10:00',
                whatHappened: '下路压塔被蔚绕后击杀',
                betterPlay: '兵线进塔立刻回城补装备',
              },
            ],
            nextGameHabit: '大龙前30秒先跟辅助落位不单带',
          }),
        };
      }
      if (req.laneKey === 'debrief-qa') {
        return {
          model: req.model,
          text: JSON.stringify({
            answer: '先出死刑宣告限制剑魔回血，再转飓风拉满团战输出更稳。',
          }),
        };
      }
      if (req.prompt.includes('K6')) {
        return {
          model: req.model,
          text: JSON.stringify({
            speak: true,
            tone: 'good',
            voice: '选中间，踢踏舞叠加移速攻速最契合金克丝',
            pill: '选中 · 踢踏舞 — 极速拉扯',
            recommendedSlot: 2,
            recommendedName: '踢踏舞',
          }),
        };
      }
      return {
        model: req.model,
        text: JSON.stringify({
          speak: true,
          tone: 'warn',
          voice: '买十字镐加真眼，回线先控兵线防蔚越塔',
          pill: '十字镐+真眼，防蔚越塔',
        }),
      };
    };

    const postGameFetcher = vi.fn(async (arg: { matchId: string; liveLog?: { durationSec?: number; win?: boolean } | null }) => {
      const durationSec = opts?.postGameBundle?.durationSec ?? arg.liveLog?.durationSec ?? 1600;
      const win = opts?.postGameBundle?.win ?? arg.liveLog?.win ?? false;
      return {
        matchId: arg.matchId,
        win,
        durationSec,
        isRemake: durationSec < 300,
        gameMode: 'CLASSIC',
        myChampionId: 222,
        myChampionZh: '金克丝',
        participants: [],
        timelineFrames: [],
        timelineEvents: [],
        sourceFlags: { hasEogBlock: true, hasMatchDetail: true, hasTimeline: true, hasLiveLog: true },
        ...opts?.postGameBundle,
      } satisfies PostGameBundle;
    });

    const orchestrator = new CoachOrchestrator({
      getSettings: () => settings,
      getPatch: () => null,
      ttsService,
      augmentOcr,
      memoryStore,
      getLcuCredentials: () => null,
      onStateChange: (s) => states.push(s),
      onEmitTts: (p) => ttsEmitted.push(p),
      onEmitPill: (e) => pillsEmitted.push(e),
      llmRunner: async (req) => {
        llmCalls.push(req);
        return opts?.llmHandler ? opts.llmHandler(req) : defaultLlmHandler(req);
      },
      postGameFetcher: postGameFetcher as unknown as typeof import('../src/main/postGameFetcher').fetchPostGameBundle,
      nowFn: () => nowVal,
    });

    return {
      orchestrator,
      settings,
      memoryStore,
      ttsService,
      augmentOcr,
      postGameFetcher,
      states,
      ttsEmitted,
      pillsEmitted,
      llmCalls,
      advanceNow: (ms: number) => {
        nowVal += ms;
      },
    };
  }

  it('K1 fires for SR at FINALIZATION, waits for GameStart in ARAM, and clears silently on dodge', async () => {
    const h = createHarness();

    // ARAM at FINALIZATION must NOT trigger K1 (enemies hidden)
    h.orchestrator.handleDraftUpdate(makeBaseDraft({ gameMode: 'aram-mayhem', theirTeam: [] }));
    await flushMicrotasks();
    expect(h.llmCalls).toHaveLength(0);

    // ARAM GameStart reveals teams -> triggers K1 on neon-medium!
    const aramStart: LcuGameflowMatchInfo = {
      phase: 'GameStart',
      gameId: 9001,
      gameMode: 'aram-mayhem',
      rawGameMode: 'KIWI',
      myTeamId: 100,
      localChampionId: 222,
      teamOne: [{ championId: 222, teamId: 100 }],
      teamTwo: [{ championId: 119, teamId: 200 }],
    };
    h.orchestrator.handleGameflowMatchInfo(aramStart);
    await flushMicrotasks();
    expect(h.llmCalls).toHaveLength(1);
    expect(h.llmCalls[0].model).toBe(COACH_MODELS.gameplan);
    expect(h.orchestrator.getState().gamePlan?.spokenAloud).toBe(true);
    expect(h.ttsEmitted).toHaveLength(1);
    expect(h.ttsEmitted[0].earcon).toBe(false);

    // SR Draft FINALIZATION -> dodge to Lobby clears plan silently (no second speech)
    let resolveDelayedPlan!: (v: CoachLlmRunResult) => void;
    const h2 = createHarness({
      llmHandler: () =>
        new Promise<CoachLlmRunResult>((res) => {
          resolveDelayedPlan = res;
        }),
    });
    h2.orchestrator.handleDraftUpdate(makeBaseDraft({ gameMode: 'sr-draft', turnState: 'FINALIZATION' }));
    await flushMicrotasks();
    expect(h2.orchestrator.getState().phase).toBe('plan');
    expect(h2.orchestrator.getState().gamePlanStatus).toBe('running');

    // Dodge back to Lobby!
    h2.orchestrator.handleGameflowMatchInfo({
      phase: 'Lobby',
      teamOne: [],
      teamTwo: [],
    });
    resolveDelayedPlan({
      model: COACH_MODELS.gameplan,
      text: '{"winCondition":"x","lanePlan":"y","watchOut":"z","voiceScript":"不应播放"}',
    });
    await flushMicrotasks();
    expect(h2.orchestrator.getState().phase).toBe('standby');
    expect(h2.orchestrator.getState().gamePlan).toBeNull();
    expect(h2.ttsEmitted).toHaveLength(0);
  });

  it('K1 skips voice playback if finished after 60s gameTime (text-only deadline)', async () => {
    let resolvePlan!: (v: CoachLlmRunResult) => void;
    const h = createHarness({
      llmHandler: () =>
        new Promise<CoachLlmRunResult>((res) => {
          resolvePlan = res;
        }),
    });

    h.orchestrator.handleDraftUpdate(makeBaseDraft({ gameMode: 'sr-draft', turnState: 'FINALIZATION' }));
    await flushMicrotasks();

    // Advance live game time past 60s before K1 finishes
    h.orchestrator.handleLiveSnapshot(null, makeLiveSnap({ gameTime: 75 }));

    resolvePlan({
      model: COACH_MODELS.gameplan,
      text: '{"winCondition":"拖后期","lanePlan":"控线","watchOut":"蔚大招","voiceScript":"迟到的开局语音"}',
    });
    await flushMicrotasks();

    expect(h.orchestrator.getState().gamePlan?.spokenAloud).toBe(false);
    expect(h.ttsEmitted).toHaveLength(0);
  });

  it('user F6 request supersedes in-flight proactive K4 audio without killing worker, then runs next with earcon=false', async () => {
    let resolveFirst!: (v: CoachLlmRunResult) => void;
    let callIdx = 0;

    const h = createHarness({
      llmHandler: (req) => {
        callIdx += 1;
        if (callIdx === 1) {
          return new Promise<CoachLlmRunResult>((res) => {
            resolveFirst = res;
          });
        }
        return Promise.resolve({
          model: req.model,
          text: JSON.stringify({
            speak: true,
            tone: 'good',
            voice: '现在推完中线直接转小龙坑占视野',
            pill: '推中转小龙',
          }),
        });
      },
    });

    const s0 = makeLiveSnap({ gameTime: 300 });
    h.orchestrator.handleLiveSnapshot(null, s0);

    // Fire K4 Baron Swing
    h.advanceNow(80_000);
    const s1 = makeLiveSnap({
      gameTime: 390,
      events: [
        ...s0.events,
        { eventId: 2, eventName: 'BaronKill', eventTime: 390, killerName: 'EnemyJg#NA1' },
      ],
    });
    h.orchestrator.handleLiveSnapshot(s0, s1);
    await flushMicrotasks();
    expect(h.llmCalls).toHaveLength(1);

    // User presses F6 while K4 is still in-flight!
    await h.orchestrator.triggerAskNow();

    // Now finish K4 -> its stale audio MUST be silently dropped, and K5 runs right after!
    resolveFirst({
      model: COACH_MODELS.live,
      text: JSON.stringify({
        speak: true,
        tone: 'danger',
        voice: '过期的大龙播报不应出现',
        pill: '过期大龙',
      }),
    });
    await flushMicrotasks();
    await flushMicrotasks();

    expect(h.llmCalls).toHaveLength(2);
    // Only K5 should have been spoken & displayed in pill!
    expect(h.ttsEmitted).toHaveLength(1);
    expect(h.ttsEmitted[0].fallbackText).toBe('现在推完中线直接转小龙坑占视野');
    expect(h.ttsEmitted[0].earcon).toBe(false);
    expect(h.pillsEmitted).toHaveLength(1);
    expect(h.pillsEmitted[0].isUserRequested).toBe(true);
  });

  it('K2 Death Review triggers with earcon=true, and speak=false stays completely silent', async () => {
    let returnSilent = false;
    const h = createHarness({
      llmHandler: async (req) => ({
        model: req.model,
        text: returnSilent
          ? JSON.stringify({ speak: false, tone: 'info', voice: '', pill: '' })
          : JSON.stringify({
              speak: true,
              tone: 'warn',
              voice: '买死刑宣告针对剑魔回血，回线先控线',
              pill: '补死刑宣告防剑魔',
            }),
      }),
    });

    const s0 = makeLiveSnap({ gameTime: 400 });
    h.orchestrator.handleLiveSnapshot(null, s0);

    // Death with 18s respawn + enemy newly completed healing legendary
    h.advanceNow(30_000);
    const s1 = makeLiveSnap({
      gameTime: 430,
      activeCurrentGold: 950,
      allPlayers: [
        { ...s0.allPlayers[0], isDead: true, respawnTimer: 18, deaths: 1 },
        {
          ...s0.allPlayers[1],
          items: [
            ...s0.allPlayers[1].items,
            { itemId: 3072, displayName: 'Bloodthirster', price: 3400, count: 1, consumable: false, slot: 1 },
          ],
          combatGold: 6500,
        },
      ],
      events: [
        ...s0.events,
        { eventId: 2, eventName: 'ChampionKill', eventTime: 430, killerName: 'EnemyJg#NA1', victimName: 'Player#NA1' },
      ],
    });
    h.orchestrator.handleLiveSnapshot(s0, s1);
    await flushMicrotasks();

    expect(h.ttsEmitted).toHaveLength(1);
    expect(h.ttsEmitted[0].earcon).toBe(true);
    expect(h.llmCalls[0].prompt).toContain('Bloodthirster'); // Folded K3 into K2!

    // Next turn returns speak:false -> logged in recentUtterances, zero new TTS/pill
    returnSilent = true;
    await h.orchestrator.triggerAskNow();
    await flushMicrotasks();
    expect(h.ttsEmitted).toHaveLength(1);
    expect(h.pillsEmitted).toHaveLength(1);
    expect(h.orchestrator.getState().recentUtterances[0].speak).toBe(false);
  });

  it('K6 Augment Scan handles OCR failure quietly, dedupes identical hash, and F8 mute shows 1500ms toast', async () => {
    const hFail = createHarness({
      ocrResult: { ok: false, cards: [], ocrHash: '', elapsedMs: 80, languageUsed: 'none', error: 'empty' },
    });
    await hFail.orchestrator.triggerAugmentScan();
    expect(hFail.llmCalls).toHaveLength(0);
    expect(hFail.ttsEmitted).toHaveLength(0);
    expect(hFail.pillsEmitted[0].primary).toContain('未识别');

    const hOk = createHarness();
    hOk.orchestrator.handleLiveSnapshot(null, makeLiveSnap({ gameMode: 'KIWI' }));
    await hOk.orchestrator.triggerAugmentScan();
    await flushMicrotasks();
    expect(hOk.llmCalls).toHaveLength(1);
    expect(hOk.ttsEmitted[0].earcon).toBe(false);
    expect(hOk.ttsEmitted[0].fallbackText).toContain('选中间');

    // Second F7 with identical ocrHash replays cached pill + voice (0 extra LLM calls!)
    const ttsBeforeReplay = hOk.ttsEmitted.length;
    const pillsBeforeReplay = hOk.pillsEmitted.length;
    await hOk.orchestrator.triggerAugmentScan();
    await flushMicrotasks();
    expect(hOk.llmCalls).toHaveLength(1);
    expect(hOk.ttsEmitted.length).toBe(ttsBeforeReplay + 1);
    expect(hOk.pillsEmitted.length).toBe(pillsBeforeReplay + 1);

    // F8 mute emits 1500ms pill toast and blocks TTS
    const res1 = hOk.orchestrator.toggleMute();
    expect(res1.muted).toBe(true);
    expect(hOk.pillsEmitted[hOk.pillsEmitted.length - 1]).toMatchObject({
      primary: '教练已静音',
      lingerMs: 1500,
    });
    const res2 = hOk.orchestrator.toggleMute();
    expect(res2.muted).toBe(false);
    expect(hOk.pillsEmitted[hOk.pillsEmitted.length - 1]).toMatchObject({
      primary: '教练已恢复',
      lingerMs: 1500,
    });
  });

  it('K7 skips remake (<5 min) without writing habit, and normal EndOfGame runs neon-high + persists K8 habit', async () => {
    const hRemake = createHarness({
      postGameBundle: { durationSec: 210, isRemake: true, win: false },
    });
    hRemake.orchestrator.handleGameflowMatchInfo({
      phase: 'EndOfGame',
      gameId: 5001,
      teamOne: [],
      teamTwo: [],
    });
    await flushMicrotasks();
    expect(hRemake.orchestrator.getState().debriefStatus).toBe('skipped');
    expect(hRemake.llmCalls).toHaveLength(0);
    expect(hRemake.memoryStore.getLatestHabit()).toBeNull();

    const hFull = createHarness({
      postGameBundle: { durationSec: 1680, isRemake: false, win: false },
    });
    hFull.orchestrator.handleLiveSnapshot(null, makeLiveSnap({ matchId: 'lcu-5002', gameTime: 400 }));
    await hFull.orchestrator.triggerAskNow();
    await flushMicrotasks();

    hFull.orchestrator.handleGameflowMatchInfo({
      phase: 'EndOfGame',
      gameId: 5002,
      teamOne: [],
      teamTwo: [],
    });
    await flushMicrotasks();

    const postCall = hFull.llmCalls.find((c) => c.laneKey === 'postgame');
    expect(postCall).toBeDefined();
    expect(postCall?.model).toBe(COACH_MODELS.postgame);
    expect(postCall?.timeoutMs).toBe(120_000);
    expect(postCall?.prompt).toContain('本局教练语音记录'); // Advice-adherence ledger fed to neon-high!

    const st = hFull.orchestrator.getState();
    expect(st.debriefStatus).toBe('done');
    expect(st.debrief?.nextGameHabit).toBe('大龙前30秒先跟辅助落位不单带');
    expect(hFull.memoryStore.getLatestHabit()?.habit).toBe('大龙前30秒先跟辅助落位不单带');
  });

  it('preserves GAME_PLAN ledger across FINALIZATION->GameStart, clears stale plan on new ChampSelect, aborts dodge mid-TTS, and uses getLiveEventLog for real debrief', async () => {
    // 1) Dodge mid-TTS must abort and emit ZERO TTS audio
    let resolveTts!: (v: { ok: boolean; chunksBase64: string[]; cachedHits: number; elapsedMs: number }) => void;
    let receivedAbortSignal: AbortSignal | undefined;
    const h = createHarness();
    h.ttsService.synthesize = vi.fn(({ signal }) => {
      receivedAbortSignal = signal;
      return new Promise((res) => {
        resolveTts = res;
      });
    });

    h.orchestrator.handleDraftUpdate(makeBaseDraft({ gameMode: 'sr-draft', turnState: 'FINALIZATION' }));
    await flushMicrotasks();
    expect(receivedAbortSignal).toBeDefined();
    expect(receivedAbortSignal?.aborted).toBe(false);

    // Dodge while TTS is still synthesizing!
    h.orchestrator.handleGameflowMatchInfo({ phase: 'Lobby', teamOne: [], teamTwo: [] });
    expect(receivedAbortSignal?.aborted).toBe(true);
    resolveTts({ ok: true, chunksBase64: ['abc'], cachedHits: 0, elapsedMs: 50 });
    await flushMicrotasks();
    expect(h.ttsEmitted).toHaveLength(0);

    // 2) SR FINALIZATION -> GameStart preserves GAME_PLAN ledger & passes external getLiveEventLog to postGameFetcher
    const externalLiveLog = {
      matchId: 'lcu-7777',
      gameMode: 'CLASSIC',
      durationSec: 1710,
      win: true,
      myChampionId: 222,
      myChampionZh: '金克丝',
      myDeathTimesSec: [312, 845],
      majorEvents: [],
      goldDiffSamples: [],
      finalSnapshot: null,
    };
    const memPath = makeTempMemoryPath();
    tempFiles.push(memPath);
    const llmCalls: CoachLlmRunRequest[] = [];
    const fetcherCalls: Array<{ liveLog?: unknown }> = [];
    const orch = new CoachOrchestrator({
      getSettings: () => ({ ...DEFAULT_SETTINGS }),
      getPatch: () => null,
      ttsService: {
        synthesize: async () => ({ ok: true, chunksBase64: ['QQ=='], cachedHits: 0, elapsedMs: 5 }),
        clearCache: () => {},
      },
      augmentOcr: {
        scanCards: async () => ({ ok: false, cards: [], ocrHash: '', elapsedMs: 1, languageUsed: 'none' }),
        dispose: () => {},
      },
      memoryStore: new CoachMemoryStore(memPath),
      getLcuCredentials: () => null,
      getLiveEventLog: () => externalLiveLog,
      onStateChange: () => {},
      onEmitTts: () => {},
      onEmitPill: () => {},
      llmRunner: async (req) => {
        llmCalls.push(req);
        if (req.laneKey === 'gameplan') {
          return {
            model: req.model,
            text: '{"winCondition":"金克丝发育","lanePlan":"防钩","watchOut":"蔚大招","voiceScript":"开局保发育防钩"}',
          };
        }
        return {
          model: req.model,
          text: '{"verdict":"稳健运营","moments":[{"gameTimeSec":845,"timeLabel":"14:05","whatHappened":"团战收割","betterPlay":"提前留闪"}],"nextGameHabit":"团前留闪"}',
        };
      },
      postGameFetcher: (async (arg: { matchId: string; liveLog?: unknown }) => {
        fetcherCalls.push({ liveLog: arg.liveLog });
        return {
          matchId: arg.matchId,
          win: true,
          durationSec: 1710,
          isRemake: false,
          gameMode: 'CLASSIC',
          myChampionId: 222,
          myChampionZh: '金克丝',
          participants: [],
          timelineFrames: [],
          timelineEvents: [],
          sourceFlags: { hasEogBlock: false, hasMatchDetail: false, hasTimeline: false, hasLiveLog: true },
        };
      }) as unknown as typeof import('../src/main/postGameFetcher').fetchPostGameBundle,
    });

    // FINALIZATION generates K1
    orch.handleDraftUpdate(makeBaseDraft({ gameMode: 'sr-draft', turnState: 'FINALIZATION' }));
    await flushMicrotasks();
    // GameStart with same compKey upgrades matchId -> lcu-7777 while preserving K1 in coachLedger!
    orch.handleGameflowMatchInfo({
      phase: 'GameStart',
      gameId: 7777,
      gameMode: 'sr-draft',
      myTeamId: 100,
      localChampionId: 222,
      teamOne: [
        { championId: 222, teamId: 100 },
        { championId: 117, teamId: 100 },
      ],
      teamTwo: [
        { championId: 119, teamId: 200 },
        { championId: 111, teamId: 200 },
      ],
    });
    await flushMicrotasks();
    expect(llmCalls.filter((c) => c.laneKey === 'gameplan')).toHaveLength(1); // Not duplicated!

    // EndOfGame -> postGameFetcher receives externalLiveLog & prompt still contains preserved K1 GAME_PLAN ledger!
    orch.handleGameflowMatchInfo({ phase: 'EndOfGame', gameId: 7777, teamOne: [], teamTwo: [] });
    await flushMicrotasks();
    expect(fetcherCalls[0].liveLog).toBe(externalLiveLog);
    const postCall = llmCalls.find((c) => c.laneKey === 'postgame');
    expect(postCall?.prompt).toContain('开局保发育防钩');

    // Entering a new ChampSelect clears the previous match's stale plan
    orch.handleGameflowMatchInfo({ phase: 'ChampSelect', teamOne: [], teamTwo: [] });
    expect(orch.getState().phase).toBe('draft');
    expect(orch.getState().gamePlan).toBeNull();
    expect(orch.getState().gamePlanStatus).toBe('idle');
    orch.dispose();
  });

  it('runSimAction drives the real detector -> orchestrator -> TTS -> pill pipeline end-to-end', async () => {
    const h = createHarness();

    await h.orchestrator.runSimAction({ type: 'start-plan', mode: 'sr-draft' });
    await flushMicrotasks();
    expect(h.orchestrator.getState().gamePlanStatus).toBe('done');
    expect(h.orchestrator.getState().simActive).toBe(true);

    await h.orchestrator.runSimAction({ type: 'death', gold: 1450, respawnSec: 18 });
    await flushMicrotasks();

    await h.orchestrator.runSimAction({ type: 'swing', kind: 'soul-point' });
    await flushMicrotasks();

    await h.orchestrator.runSimAction({ type: 'augment' });
    await flushMicrotasks();

    await h.orchestrator.runSimAction({ type: 'ask-now' });
    await flushMicrotasks();

    await h.orchestrator.runSimAction({ type: 'end-game', win: true });
    await flushMicrotasks();

    // K1 + K2 + K4 + K6 + K5 + K7 = 6 real LLM calls through the full pipeline!
    expect(h.llmCalls).toHaveLength(6);
    expect(h.orchestrator.getState().debriefStatus).toBe('done');
    // Simulator debriefs must NEVER pollute real coach_memory.json!
    expect(h.memoryStore.getLatestHabit()).toBeNull();

    await h.orchestrator.runSimAction({ type: 'reset' });
    expect(h.orchestrator.getState().phase).toBe('standby');
    expect(h.orchestrator.getState().simActive).toBe(false);
  });

  it('WaitingForStats shows instant skeleton without locking debriefedMatchIds, then EndOfGame completes full debrief', async () => {
    const h = createHarness({
      postGameBundle: { durationSec: 1720, isRemake: false, win: true },
    });
    h.orchestrator.handleLiveSnapshot(null, makeLiveSnap({ matchId: 'lcu-6001', gameTime: 400 }));

    // WaitingForStats shows running skeleton immediately, does NOT call postGameFetcher yet
    h.orchestrator.handleGameflowMatchInfo({
      phase: 'WaitingForStats',
      gameId: 6001,
      teamOne: [],
      teamTwo: [],
    });
    await flushMicrotasks();
    expect(h.orchestrator.getState().phase).toBe('debrief');
    expect(h.orchestrator.getState().debriefStatus).toBe('running');
    expect(h.postGameFetcher).toHaveBeenCalledTimes(0);

    // EndOfGame runs postGameFetcher and finishes debrief cleanly
    h.orchestrator.handleGameflowMatchInfo({
      phase: 'EndOfGame',
      gameId: 6001,
      teamOne: [],
      teamTwo: [],
    });
    await flushMicrotasks();
    expect(h.postGameFetcher).toHaveBeenCalledTimes(1);
    expect(h.orchestrator.getState().debriefStatus).toBe('done');
  });

  it('F7 before 2999 live snapshot never leaks into simulator mode, and rapid F6 debounces cleanly', async () => {
    const h = createHarness();
    await h.orchestrator.triggerAugmentScan();
    await flushMicrotasks();
    expect(h.orchestrator.getState().simActive).toBe(false);
    expect(h.llmCalls).toHaveLength(0);
    expect(h.pillsEmitted[h.pillsEmitted.length - 1]?.primary).toBe('等待对局数据连接');

    // Rapid double F6 while first ASK_NOW is in-flight shows thinking toast and emits only 1 LLM call
    let resolveAsk!: (v: CoachLlmRunResult) => void;
    const hAsk = createHarness({
      llmHandler: () =>
        new Promise<CoachLlmRunResult>((res) => {
          resolveAsk = res;
        }),
    });
    hAsk.orchestrator.handleLiveSnapshot(null, makeLiveSnap({ matchId: 'm-f6', gameTime: 500 }));
    await hAsk.orchestrator.triggerAskNow();
    await hAsk.orchestrator.triggerAskNow();
    await flushMicrotasks();
    expect(hAsk.llmCalls).toHaveLength(1);
    expect(hAsk.pillsEmitted[hAsk.pillsEmitted.length - 1]?.primary).toBe('教练正在思考…');

    resolveAsk({
      model: COACH_MODELS.live,
      text: '{"speak":true,"tone":"info","voice":"先清中线再跟辅助控龙","pill":"清中控龙"}',
    });
    await flushMicrotasks();
    expect(hAsk.llmCalls).toHaveLength(1);
  });

  it('cold mid-game launch at 12:00 skips K1 opening plan, and K1 finishing after K2 stays text-only', async () => {
    const hCold = createHarness();
    hCold.orchestrator.handleGameflowMatchInfo({
      phase: 'InProgress',
      gameId: 9100,
      gameMode: 'sr-draft',
      myTeamId: 100,
      localChampionId: 222,
      teamOne: [{ championId: 222, teamId: 100 }],
      teamTwo: [{ championId: 119, teamId: 200 }],
    });
    await flushMicrotasks();
    // Deferred while waiting for first 2999 snapshot
    expect(hCold.llmCalls).toHaveLength(0);

    // 2999 arrives at 12:00 (720s) -> K1 must NOT run or speak!
    hCold.orchestrator.handleLiveSnapshot(null, makeLiveSnap({ matchId: 'lcu-9100', gameTime: 720 }));
    await flushMicrotasks();
    expect(hCold.llmCalls).toHaveLength(0);

    // K1 vs K2 collision: K1 starts at FINALIZATION, player dies at 45s and K2 finishes first -> K1 becomes text-only!
    let resolveK1!: (v: CoachLlmRunResult) => void;
    const hRace = createHarness({
      llmHandler: (req) => {
        if (req.laneKey === 'gameplan') {
          return new Promise<CoachLlmRunResult>((res) => {
            resolveK1 = res;
          });
        }
        return Promise.resolve({
          model: req.model,
          text: '{"speak":true,"tone":"warn","voice":"买长剑加红药，上线先控线","pill":"长剑加红药"}',
        });
      },
    });
    hRace.orchestrator.handleDraftUpdate(makeBaseDraft({ gameMode: 'sr-draft', turnState: 'FINALIZATION' }));
    await flushMicrotasks();
    const snap0 = makeLiveSnap({ gameTime: 30 });
    hRace.orchestrator.handleLiveSnapshot(null, snap0);
    const snapDead = makeLiveSnap({
      gameTime: 45,
      allPlayers: [
        { ...snap0.allPlayers[0], isDead: true, respawnTimer: 12, deaths: 1 },
        snap0.allPlayers[1],
      ],
      events: [
        ...snap0.events,
        { eventId: 2, eventName: 'ChampionKill', eventTime: 45, killerName: 'EnemyJg#NA1', victimName: 'Player#NA1' },
      ],
    });
    hRace.orchestrator.handleLiveSnapshot(snap0, snapDead);
    await flushMicrotasks();
    expect(hRace.pillsEmitted).toHaveLength(1);
    expect(hRace.pillsEmitted[0].primary).toBe('长剑加红药');

    // Now K1 resolves at 45s (<= 60s), but K2 already spoke -> K1 must NOT speak or overwrite pill!
    resolveK1({
      model: COACH_MODELS.gameplan,
      text: '{"winCondition":"拖后期","lanePlan":"控线","watchOut":"蔚大招","voiceScript":"不该盖掉K2"}',
    });
    await flushMicrotasks();
    expect(hRace.orchestrator.getState().gamePlan?.spokenAloud).toBe(false);
    expect(hRace.pillsEmitted).toHaveLength(1);
    expect(hRace.ttsEmitted).toHaveLength(1);
  });

  it('supports P1-1 askDebriefFollowUp (max 3 turns, resets on new match), P1-2 dismissHabit, setHotkeyStatus preset, and stateful fallbackFullPrompt', async () => {
    const h = createHarness({
      postGameBundle: { durationSec: 1680, isRemake: false, win: false },
    });

    // Stateful turn 1 + turn 2: turn 2 passes fallbackFullPrompt containing header!
    const snap1 = makeLiveSnap({ matchId: 'lcu-9200', gameTime: 400 });
    h.orchestrator.handleLiveSnapshot(null, snap1);
    await h.orchestrator.triggerAskNow();
    await flushMicrotasks();
    await h.orchestrator.triggerAskNow();
    await flushMicrotasks();
    const liveCalls = h.llmCalls.filter((c) => c.laneKind === 'match-coach');
    expect(liveCalls).toHaveLength(2);
    expect(liveCalls[1].prompt).not.toContain('【本局初始阵容');
    expect(liveCalls[1].fallbackFullPrompt).toContain('【本局初始阵容');

    // EndOfGame finishes debrief + persists habit
    h.orchestrator.handleGameflowMatchInfo({ phase: 'EndOfGame', gameId: 9200, teamOne: [], teamTwo: [] });
    await flushMicrotasks();
    expect(h.orchestrator.getState().debriefStatus).toBe('done');
    expect(h.orchestrator.getState().habits).toHaveLength(1);

    // P1-1: Ask up to 3 follow-up questions; 4th is ignored!
    await h.orchestrator.askDebriefFollowUp('第二件能直接出凡性提醒吗？');
    await h.orchestrator.askDebriefFollowUp('14分小龙团该放吗？');
    await h.orchestrator.askDebriefFollowUp('露露应该什么时候交变羊？');
    await h.orchestrator.askDebriefFollowUp('第4个问题应被限制忽略');
    const qaCalls = h.llmCalls.filter((c) => c.laneKind === 'debrief-qa');
    expect(qaCalls).toHaveLength(3);
    expect(h.orchestrator.getState().debriefQa).toHaveLength(3);
    expect(h.orchestrator.getState().debriefQa?.[0].answer).toContain('死刑宣告');

    // P1-2: dismissHabit removes matching habit and updates state immediately
    const habitMatchId = h.orchestrator.getState().lastHabit?.matchId;
    expect(habitMatchId).toBeTruthy();
    h.orchestrator.dismissHabit(habitMatchId);
    expect(h.orchestrator.getState().lastHabit).toBeNull();
    expect(h.orchestrator.getState().habits).toEqual([]);

    // P1-3: setHotkeyStatus updates hotkeyPreset
    h.orchestrator.setHotkeyStatus(true, { askNow: true, augmentScan: true, muteToggle: true }, 'f9-f11');
    expect(h.orchestrator.getState().hotkeyPreset).toBe('f9-f11');

    // Entering ChampSelect clears previous Q&A
    h.orchestrator.handleGameflowMatchInfo({ phase: 'ChampSelect', teamOne: [], teamTwo: [] });
    expect(h.orchestrator.getState().debriefQa).toEqual([]);
  });

  it('dispose() and sim reset retire all coach lanes (match-coach, gameplan, postgame, debrief-qa) with zero leaked workers', async () => {
    const killedPids: number[] = [];
    let nextPid = 7000;
    const pool = new AgyStreamPool({
      maxWorkers: 4,
      spawnFn: ((_cmd: string, _args: string[]) => {
        const child = new FakeChildProcess(++nextPid, (c, prompt) => {
          queueMicrotask(() => {
            if (prompt.includes('开局作战计划')) {
              c.emitResult('{"winCondition":"拖后期","lanePlan":"控线","watchOut":"蔚","voiceScript":"开局保发育"}');
            } else if (prompt.includes('赛后复盘教练')) {
              c.emitResult('{"verdict":"稳健","moments":[{"gameTimeSec":600,"timeLabel":"10:00","whatHappened":"控龙","betterPlay":"保视野"}],"nextGameHabit":"团前留闪"}');
            } else if (prompt.includes('玩家本次追问')) {
              c.emitResult('{"answer":"先打前排再收割后排更稳。"}');
            } else {
              c.emitResult('{"speak":true,"tone":"good","voice":"选中间踢踏舞","pill":"选中 · 踢踏舞","recommendedSlot":2,"recommendedName":"踢踏舞"}');
            }
          });
        });
        queueMicrotask(() => child.emitInit());
        return child as unknown as ReturnType<typeof import('child_process').spawn>;
      }) as unknown as typeof import('child_process').spawn,
      killTreeFn: (pid) => {
        if (pid) killedPids.push(pid);
      },
    });
    const retireSpy = vi.spyOn(pool, 'retireLane');

    const memPath = makeTempMemoryPath();
    tempFiles.push(memPath);
    const orch = new CoachOrchestrator({
      getSettings: () => ({ ...DEFAULT_SETTINGS, agyPath: process.execPath }),
      getPatch: () => null,
      ttsService: {
        synthesize: async () => ({ ok: true, chunksBase64: ['QQ=='], cachedHits: 0, elapsedMs: 5 }),
        clearCache: () => {},
      },
      augmentOcr: {
        scanCards: async () => ({ ok: false, cards: [], ocrHash: '', elapsedMs: 1, languageUsed: 'none' }),
        dispose: () => {},
      },
      memoryStore: new CoachMemoryStore(memPath),
      getLcuCredentials: () => null,
      onStateChange: () => {},
      onEmitTts: () => {},
      onEmitPill: () => {},
      pool,
      postGameFetcher: (async (arg: { matchId: string }) => ({
        matchId: arg.matchId,
        win: true,
        durationSec: 1500,
        isRemake: false,
        gameMode: 'CLASSIC',
        myChampionId: 222,
        myChampionZh: '金克丝',
        participants: [],
        timelineFrames: [],
        timelineEvents: [],
        sourceFlags: { hasEogBlock: false, hasMatchDetail: false, hasTimeline: false, hasLiveLog: true },
      })) as unknown as typeof import('../src/main/postGameFetcher').fetchPostGameBundle,
    });

    await orch.runSimAction({ type: 'start-plan', mode: 'sr-draft' });
    await flushMicrotasks();
    await orch.runSimAction({ type: 'augment' });
    await flushMicrotasks();
    await orch.runSimAction({ type: 'end-game', win: true });
    await flushMicrotasks();
    await orch.askDebriefFollowUp('后期先打谁？');
    await flushMicrotasks();

    // Active pool workers exist before reset/dispose (gameplan, postgame, debrief-qa)
    expect(pool.getActiveWorkerCount()).toBeGreaterThan(0);

    await orch.runSimAction({ type: 'reset' });
    expect(retireSpy).toHaveBeenCalledWith('gameplan');
    expect(retireSpy).toHaveBeenCalledWith('postgame');
    expect(retireSpy).toHaveBeenCalledWith('debrief-qa');
    expect(pool.getActiveWorkerCount()).toBe(0);

    // Spawn workers again and verify dispose() retires every single lane with zero leaks!
    await orch.runSimAction({ type: 'end-game', win: true });
    await flushMicrotasks();
    await orch.askDebriefFollowUp('这波团怎么打？');
    await flushMicrotasks();
    expect(pool.getActiveWorkerCount()).toBeGreaterThan(0);

    retireSpy.mockClear();
    orch.dispose();
    expect(retireSpy).toHaveBeenCalledWith('gameplan');
    expect(retireSpy).toHaveBeenCalledWith('postgame');
    expect(retireSpy).toHaveBeenCalledWith('debrief-qa');
    expect(pool.getActiveWorkerCount()).toBe(0);
    expect(killedPids.length).toBeGreaterThan(0);
  });
});

// ============================================================================
// 5. Multi-Provider Coach Routing Tests (agy-cli, claude-cli, codex-cli)
// ============================================================================

describe('CoachOrchestrator multi-provider routing (selectCoachLaneRoute)', () => {
  const tempFiles: string[] = [];
  afterEach(() => {
    for (const f of tempFiles.splice(0)) {
      try {
        fs.rmSync(path.dirname(f), { recursive: true, force: true });
      } catch {
        // Ignore
      }
    }
  });

  function createMultiHarness(settingsOverride: Partial<AppSettings>, failingError?: Error) {
    const settings: AppSettings = { ...DEFAULT_SETTINGS, ...settingsOverride };
    const memPath = makeTempMemoryPath();
    tempFiles.push(memPath);
    const llmCalls: CoachLlmRunRequest[] = [];
    const memoryStore = new CoachMemoryStore(memPath);
    const orchestrator = new CoachOrchestrator({
      getSettings: () => settings,
      getPatch: () => null,
      ttsService: {
        synthesize: vi.fn(async () => ({
          ok: true,
          chunksBase64: ['QQ=='],
          cachedHits: 0,
          elapsedMs: 5,
        })),
        clearCache: vi.fn(),
      },
      augmentOcr: {
        scanCards: vi.fn(async () => ({
          ok: false,
          cards: [],
          ocrHash: '',
          elapsedMs: 1,
          languageUsed: 'none',
        })),
        dispose: vi.fn(),
      },
      memoryStore,
      getLcuCredentials: () => null,
      onStateChange: () => {},
      onEmitTts: () => {},
      onEmitPill: () => {},
      llmRunner: async (req) => {
        llmCalls.push(req);
        if (failingError) throw failingError;
        if (req.laneKey === 'gameplan') {
          return {
            model: req.model,
            text: '{"winCondition":"拖后期","lanePlan":"控线","watchOut":"蔚大招","voiceScript":"开局保发育"}',
          };
        }
        if (req.laneKey === 'postgame') {
          return {
            model: req.model,
            text: '{"verdict":"稳健","moments":[{"gameTimeSec":600,"timeLabel":"10:00","whatHappened":"压线","betterPlay":"回城"}],"nextGameHabit":"及时回城"}',
          };
        }
        return {
          model: req.model,
          text: '{"speak":true,"tone":"info","voice":"推中转龙","pill":"推中转龙"}',
        };
      },
      postGameFetcher: (async (arg: { matchId: string }) => ({
        matchId: arg.matchId,
        win: true,
        durationSec: 1500,
        isRemake: false,
        gameMode: 'CLASSIC',
        myChampionId: 222,
        myChampionZh: '金克丝',
        participants: [],
        timelineFrames: [],
        timelineEvents: [],
        sourceFlags: { hasEogBlock: true, hasMatchDetail: true, hasTimeline: true, hasLiveLog: true },
      })) as unknown as typeof import('../src/main/postGameFetcher').fetchPostGameBundle,
    });
    return { orchestrator, llmCalls };
  }

  it('routes K1/K2/K7 cleanly on claude-cli adaptive (sonnet -> sonnet -> opus w/ sonnet fallback)', async () => {
    const h = createMultiHarness({ provider: 'claude-cli', claudeRoutingMode: 'adaptive' });

    h.orchestrator.handleDraftUpdate(makeBaseDraft({ gameMode: 'sr-draft', turnState: 'FINALIZATION' }));
    await flushMicrotasks();

    h.orchestrator.handleLiveSnapshot(null, makeLiveSnap({ matchId: 'claude-m1', gameTime: 400 }));
    await h.orchestrator.triggerAskNow();
    await flushMicrotasks();

    h.orchestrator.handleGameflowMatchInfo({ phase: 'EndOfGame', gameId: 8001, teamOne: [], teamTwo: [] });
    await flushMicrotasks();

    const k1 = h.llmCalls.find((c) => c.laneKey === 'gameplan');
    const k5 = h.llmCalls.find((c) => c.laneKey.startsWith('match-coach:'));
    const k7 = h.llmCalls.find((c) => c.laneKey === 'postgame');

    expect(k1).toMatchObject({ laneKind: 'gameplan', model: 'sonnet', effort: 'medium', fallbackModel: 'haiku', timeoutMs: 40_000 });
    expect(k5).toMatchObject({ laneKind: 'match-coach', model: 'sonnet', effort: 'low', fallbackModel: 'haiku', timeoutMs: 24_000 });
    expect(k7).toMatchObject({ laneKind: 'postgame', model: 'opus', effort: 'high', fallbackModel: 'sonnet', timeoutMs: 180_000 });
    h.orchestrator.dispose();
  });

  it('routes K1/K2/K7 cleanly on claude-cli fixed mode using configured model and effort', async () => {
    const h = createMultiHarness({
      provider: 'claude-cli',
      claudeRoutingMode: 'fixed',
      claudeModel: 'claude-sonnet-4-5',
      claudeEffort: 'low',
    });

    h.orchestrator.handleDraftUpdate(makeBaseDraft({ gameMode: 'sr-draft', turnState: 'FINALIZATION' }));
    await flushMicrotasks();

    h.orchestrator.handleLiveSnapshot(null, makeLiveSnap({ matchId: 'claude-fix', gameTime: 400 }));
    await h.orchestrator.triggerAskNow();
    await flushMicrotasks();

    h.orchestrator.handleGameflowMatchInfo({ phase: 'EndOfGame', gameId: 8002, teamOne: [], teamTwo: [] });
    await flushMicrotasks();

    const k1 = h.llmCalls.find((c) => c.laneKey === 'gameplan');
    const k5 = h.llmCalls.find((c) => c.laneKey.startsWith('match-coach:'));
    const k7 = h.llmCalls.find((c) => c.laneKey === 'postgame');

    expect(k1).toMatchObject({ model: 'claude-sonnet-4-5', effort: 'low' });
    expect(k5).toMatchObject({ model: 'claude-sonnet-4-5', effort: 'low' });
    expect(k7).toMatchObject({ model: 'claude-sonnet-4-5', effort: 'low' });
    h.orchestrator.dispose();
  });

  it('routes K1/K2/K7 cleanly on codex-cli adaptive (effort medium / low / high)', async () => {
    const h = createMultiHarness({ provider: 'codex-cli', codexRoutingMode: 'adaptive', codexModel: '' });

    h.orchestrator.handleDraftUpdate(makeBaseDraft({ gameMode: 'sr-draft', turnState: 'FINALIZATION' }));
    await flushMicrotasks();

    h.orchestrator.handleLiveSnapshot(null, makeLiveSnap({ matchId: 'codex-m1', gameTime: 400 }));
    await h.orchestrator.triggerAskNow();
    await flushMicrotasks();

    h.orchestrator.handleGameflowMatchInfo({ phase: 'EndOfGame', gameId: 8003, teamOne: [], teamTwo: [] });
    await flushMicrotasks();

    const k1 = h.llmCalls.find((c) => c.laneKey === 'gameplan');
    const k5 = h.llmCalls.find((c) => c.laneKey.startsWith('match-coach:'));
    const k7 = h.llmCalls.find((c) => c.laneKey === 'postgame');

    expect(k1).toMatchObject({ laneKind: 'gameplan', model: '', effort: 'medium', timeoutMs: 45_000 });
    expect(k5).toMatchObject({ laneKind: 'match-coach', model: '', effort: 'low', timeoutMs: 26_000 });
    expect(k7).toMatchObject({ laneKind: 'postgame', model: '', effort: 'high', timeoutMs: 180_000 });
    h.orchestrator.dispose();
  });

  it('routes K1/K2/K7 cleanly on agy-cli adaptive with 120s neon-high postgame timeout', async () => {
    const h = createMultiHarness({ provider: 'agy-cli', agyRoutingMode: 'adaptive' });

    h.orchestrator.handleDraftUpdate(makeBaseDraft({ gameMode: 'sr-draft', turnState: 'FINALIZATION' }));
    await flushMicrotasks();

    h.orchestrator.handleLiveSnapshot(null, makeLiveSnap({ matchId: 'agy-m1', gameTime: 400 }));
    await h.orchestrator.triggerAskNow();
    await flushMicrotasks();

    h.orchestrator.handleGameflowMatchInfo({ phase: 'EndOfGame', gameId: 8004, teamOne: [], teamTwo: [] });
    await flushMicrotasks();

    const k1 = h.llmCalls.find((c) => c.laneKey === 'gameplan');
    const k5 = h.llmCalls.find((c) => c.laneKey.startsWith('match-coach:'));
    const k7 = h.llmCalls.find((c) => c.laneKey === 'postgame');

    expect(k1).toMatchObject({ laneKind: 'gameplan', model: COACH_MODELS.gameplan, timeoutMs: 38_000 });
    expect(k5).toMatchObject({ laneKind: 'match-coach', model: COACH_MODELS.live, timeoutMs: 22_000 });
    expect(k7).toMatchObject({ laneKind: 'postgame', model: COACH_MODELS.postgame, timeoutMs: 120_000 });
    h.orchestrator.dispose();
  });

  it('surfaces user-friendly auth error message in state.error when subscription CLI is not logged in', async () => {
    const h = createMultiHarness(
      { provider: 'claude-cli', claudeRoutingMode: 'adaptive' },
      new Error('401 Unauthorized: Not logged in. Please run claude auth login'),
    );

    h.orchestrator.handleDraftUpdate(makeBaseDraft({ gameMode: 'sr-draft', turnState: 'FINALIZATION' }));
    await flushMicrotasks();

    expect(h.orchestrator.getState().gamePlanStatus).toBe('error');
    expect(h.orchestrator.getState().error).toContain('登录');
    h.orchestrator.dispose();
  });
});
