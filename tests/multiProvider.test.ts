import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PassThrough } from 'stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { spawn } from 'child_process';

const openExternalMock = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('electron', () => ({
  shell: {
    openExternal: openExternalMock,
  },
}));

import {
  CLAUDE_ADAPTIVE_MODELS,
  computeCanonicalCacheKey,
  selectAdaptiveRoute,
  selectCoachLaneRoute,
} from '../src/shared/llmRouting';
import {
  AppSettings,
  DEFAULT_SETTINGS,
  DraftSlot,
  DraftState,
  QuantAnalysisResult,
  QuantCandidate,
  Role,
} from '../src/shared/types';
import {
  ClaudeCliSessionManager,
  parseClaudeJsonOutput,
} from '../src/main/claudeCliProvider';
import {
  CodexCliSessionManager,
  hasNonEmptyCodexAuthFile,
  parseCodexJsonlOutput,
} from '../src/main/codexCliProvider';
import { formatAuthFriendlyError } from '../src/main/coachLlmGateway';
import { getActiveModelLabel } from '../src/main/llmProviders';
import { openAllowedExternalUrl } from '../src/main/cliSetupLauncher';

interface FakeCall {
  cmd: string;
  args: string[];
  stdin: string;
}

interface FakeResponse {
  stdout?: string;
  stderr?: string;
  code?: number;
}

function createMockSpawn(responses: FakeResponse[]) {
  const calls: FakeCall[] = [];
  let index = 0;

  const spawnFn = ((cmd: string, args: string[]) => {
    const resp = responses[index++] ?? { stdout: '', stderr: 'no mock response', code: 1 };
    const child = new EventEmitter() as EventEmitter & {
      pid: number;
      stdin: PassThrough;
      stdout: PassThrough;
      stderr: PassThrough;
    };
    child.pid = 10000 + index;
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();

    let stdinData = '';
    child.stdin.on('data', (chunk: Buffer) => {
      stdinData += chunk.toString('utf8');
    });
    child.stdin.on('finish', () => {
      calls.push({ cmd, args: [...args], stdin: stdinData });
      queueMicrotask(() => {
        if (resp.stdout) child.stdout.write(resp.stdout);
        child.stdout.end();
        if (resp.stderr) child.stderr.write(resp.stderr);
        child.stderr.end();
        child.emit('close', resp.code ?? 0);
      });
    });

    return child;
  }) as unknown as typeof spawn;

  return { spawnFn, calls };
}

function makeSlot(
  cellId: number,
  champId: number,
  role?: Role,
  status: DraftSlot['status'] = 'locked',
): DraftSlot {
  return {
    cellId,
    championId: champId,
    intentId: 0,
    effectiveChampionId: champId,
    status,
    assignedPosition: role,
    inferredRole: role,
  };
}

function makeCandidate(championId: number): QuantCandidate {
  return {
    championId,
    role: 'BOTTOM',
    key: `C${championId}`,
    zhName: `英雄${championId}`,
    enName: `Champ${championId}`,
    iconUrl: '',
    isApc: false,
    damageType: 'AD',
    laneStyle: 'scaling',
    tier: 1,
    rank: 1,
    rankDelta: 0,
    patchWinRate: 0.52,
    patchPickRate: 0.1,
    score: 80,
    breakdown: { meta: 80, synergy: 80, lane: 80, comp: 80, blind: 80 },
    reasons: [],
    recommendedSpells: ['闪现', '屏障'],
  };
}

function makeDraft(overrides: Partial<DraftState> = {}): DraftState {
  return {
    source: 'simulator',
    connected: true,
    inChampSelect: true,
    gameMode: 'sr-draft',
    patch: '16.24',
    turnState: 'MY_PICK',
    phase: 'BAN_PICK',
    timeLeftMs: 26000,
    localPlayerCellId: 0,
    myTeam: [makeSlot(0, 0, 'BOTTOM', 'empty')],
    theirTeam: [],
    bans: [],
    updatedAt: 1000,
    ...overrides,
  };
}

function makeQuant(): QuantAnalysisResult {
  return {
    patch: '16.24',
    elapsedMs: 1,
    gameMode: 'sr-draft',
    currentChampionId: 0,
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
    candidates: [makeCandidate(81), makeCandidate(222)],
    banSuggestions: [],
    compWarnings: [],
    teamDamageSummary: {
      allyAdCount: 2,
      allyApCount: 1,
      enemyTankScore: 1,
      enemyDiveScore: 1,
      enemyPickCcScore: 1,
      allyPeelScore: 1,
    },
  };
}

describe('selectAdaptiveRoute & selectCoachLaneRoute across 4 providers', () => {
  it('routes claude-cli adaptively across countdown bands, NEXT_IS_ME, and <9s skip', () => {
    const settings: AppSettings = {
      ...DEFAULT_SETTINGS,
      provider: 'claude-cli',
      claudeRoutingMode: 'adaptive',
    };

    const king = selectAdaptiveRoute(makeDraft({ timeLeftMs: 28000 }), settings);
    expect(king).toMatchObject({
      provider: 'claude-cli',
      skip: false,
      model: CLAUDE_ADAPTIVE_MODELS.king,
      fallbackModel: CLAUDE_ADAPTIVE_MODELS.flash,
      effort: 'medium',
      tierLabel: '王者档',
    });

    const nextIsMe = selectAdaptiveRoute(
      makeDraft({ turnState: 'NEXT_IS_ME', timeLeftMs: 5000 }),
      settings,
    );
    expect(nextIsMe.skip).toBe(false);
    expect(nextIsMe.model).toBe('sonnet');
    expect(nextIsMe.tierLabel).toBe('王者档');

    const fast = selectAdaptiveRoute(makeDraft({ timeLeftMs: 18000 }), settings);
    expect(fast).toMatchObject({
      provider: 'claude-cli',
      skip: false,
      model: 'sonnet',
      effort: 'low',
      tierLabel: '极速档',
    });

    const flash = selectAdaptiveRoute(makeDraft({ timeLeftMs: 11000 }), settings);
    expect(flash).toMatchObject({
      provider: 'claude-cli',
      skip: false,
      model: 'haiku',
      effort: 'low',
      tierLabel: '闪电档',
    });

    const skipped = selectAdaptiveRoute(makeDraft({ timeLeftMs: 7000 }), settings);
    expect(skipped.skip).toBe(true);
    expect(skipped.provider).toBe('claude-cli');

    const manual = selectAdaptiveRoute(makeDraft({ timeLeftMs: 7000 }), settings, { manual: true });
    expect(manual.skip).toBe(false);
    expect(manual.model).toBe('haiku');
  });

  it('routes codex-cli adaptively and respects fixed mode across providers', () => {
    const codexAdaptive: AppSettings = {
      ...DEFAULT_SETTINGS,
      provider: 'codex-cli',
      codexRoutingMode: 'adaptive',
      codexModel: '',
    };

    expect(selectAdaptiveRoute(makeDraft({ timeLeftMs: 26000 }), codexAdaptive)).toMatchObject({
      provider: 'codex-cli',
      skip: false,
      model: '',
      effort: 'medium',
      tierLabel: '王者档',
    });
    expect(selectAdaptiveRoute(makeDraft({ timeLeftMs: 16000 }), codexAdaptive)).toMatchObject({
      provider: 'codex-cli',
      effort: 'low',
      tierLabel: '极速档',
    });
    expect(selectAdaptiveRoute(makeDraft({ timeLeftMs: 6000 }), codexAdaptive).skip).toBe(true);

    const claudeFixed: AppSettings = {
      ...DEFAULT_SETTINGS,
      provider: 'claude-cli',
      claudeRoutingMode: 'fixed',
      claudeModel: 'opus',
      claudeEffort: 'high',
    };
    expect(selectAdaptiveRoute(makeDraft({ timeLeftMs: 4000 }), claudeFixed)).toMatchObject({
      provider: 'claude-cli',
      skip: false,
      model: 'opus',
      effort: 'high',
      tierLabel: '固定',
    });

    const httpSettings: AppSettings = {
      ...DEFAULT_SETTINGS,
      provider: 'http-api',
      httpModel: 'gpt-4o-mini',
    };
    expect(selectAdaptiveRoute(makeDraft({ timeLeftMs: 2000 }), httpSettings)).toMatchObject({
      provider: 'http-api',
      skip: false,
      model: 'gpt-4o-mini',
      tierLabel: '固定',
    });
  });

  it('routes coach lanes cleanly including postgame opus -> sonnet fallback for claude-cli', () => {
    const claudeSettings: AppSettings = {
      ...DEFAULT_SETTINGS,
      provider: 'claude-cli',
      claudeRoutingMode: 'adaptive',
    };
    expect(selectCoachLaneRoute('gameplan', claudeSettings)).toMatchObject({
      provider: 'claude-cli',
      model: 'sonnet',
      effort: 'medium',
      fallbackModel: 'haiku',
    });
    expect(selectCoachLaneRoute('match-coach', claudeSettings)).toMatchObject({
      provider: 'claude-cli',
      model: 'sonnet',
      effort: 'low',
      fallbackModel: 'haiku',
    });
    expect(selectCoachLaneRoute('postgame', claudeSettings)).toMatchObject({
      provider: 'claude-cli',
      model: 'opus',
      effort: 'high',
      fallbackModel: 'sonnet',
    });

    const codexSettings: AppSettings = {
      ...DEFAULT_SETTINGS,
      provider: 'codex-cli',
      codexRoutingMode: 'adaptive',
      codexModel: 'gpt-5',
    };
    expect(selectCoachLaneRoute('gameplan', codexSettings)).toMatchObject({
      provider: 'codex-cli',
      model: 'gpt-5',
      effort: 'medium',
    });
    expect(selectCoachLaneRoute('match-coach', codexSettings)).toMatchObject({
      provider: 'codex-cli',
      effort: 'low',
    });
    expect(selectCoachLaneRoute('postgame', codexSettings)).toMatchObject({
      provider: 'codex-cli',
      effort: 'high',
    });

    const agySettings: AppSettings = {
      ...DEFAULT_SETTINGS,
      provider: 'agy-cli',
      agyRoutingMode: 'adaptive',
    };
    expect(selectCoachLaneRoute('postgame', agySettings)).toMatchObject({
      provider: 'agy-cli',
      model: 'gemini-4-neon-high',
      fallbackModel: 'gemini-4-neon-medium',
      timeoutMs: 120_000,
    });
    expect(selectCoachLaneRoute('debrief-qa', agySettings)).toMatchObject({
      provider: 'agy-cli',
      model: 'gemini-4-neon-medium',
      timeoutMs: 45_000,
    });
    expect(selectCoachLaneRoute('debrief-qa', claudeSettings)).toMatchObject({
      provider: 'claude-cli',
      model: 'sonnet',
      effort: 'low',
      timeoutMs: 45_000,
    });
    expect(selectCoachLaneRoute('debrief-qa', codexSettings)).toMatchObject({
      provider: 'codex-cli',
      model: 'gpt-5',
      effort: 'low',
      timeoutMs: 45_000,
    });

    const httpSettings: AppSettings = {
      ...DEFAULT_SETTINGS,
      provider: 'http-api',
      httpApiFormat: 'openai',
      httpModel: '',
    };
    expect(selectCoachLaneRoute('gameplan', httpSettings)).toMatchObject({
      provider: 'http-api',
      model: 'gpt-4o-mini',
    });
    expect(selectCoachLaneRoute('debrief-qa', httpSettings)).toMatchObject({
      provider: 'http-api',
      model: 'gpt-4o-mini',
      timeoutMs: 45_000,
    });
  });

  it('produces distinct canonical cache keys and readable active labels per provider', () => {
    const draft = makeDraft();
    const quant = makeQuant();
    const agyKey = computeCanonicalCacheKey(draft, quant, { ...DEFAULT_SETTINGS, provider: 'agy-cli' });
    const claudeKey = computeCanonicalCacheKey(draft, quant, { ...DEFAULT_SETTINGS, provider: 'claude-cli' });
    const codexKey = computeCanonicalCacheKey(draft, quant, { ...DEFAULT_SETTINGS, provider: 'codex-cli' });
    expect(new Set([agyKey, claudeKey, codexKey]).size).toBe(3);

    expect(getActiveModelLabel({ ...DEFAULT_SETTINGS, provider: 'agy-cli', agyRoutingMode: 'adaptive' })).toContain('adaptive');
    expect(getActiveModelLabel({ ...DEFAULT_SETTINGS, provider: 'claude-cli', claudeRoutingMode: 'adaptive' })).toContain('sonnet/haiku');
    expect(getActiveModelLabel({ ...DEFAULT_SETTINGS, provider: 'codex-cli', codexRoutingMode: 'adaptive' })).toContain('adaptive');
    expect(getActiveModelLabel({ ...DEFAULT_SETTINGS, provider: 'http-api', httpModel: 'gemini-2.5-flash' })).toBe('gemini-2.5-flash');
  });
});

describe('parseClaudeJsonOutput', () => {
  it('parses valid JSON envelope with session_id and cache_read_input_tokens', () => {
    const raw = JSON.stringify({
      type: 'result',
      result: '{"ok":true}',
      session_id: 'sess_abc-123',
      is_error: false,
      usage: {
        input_tokens: 1200,
        output_tokens: 85,
        cache_read_input_tokens: 900,
      },
    });
    expect(parseClaudeJsonOutput(raw)).toEqual({
      text: '{"ok":true}',
      sessionId: 'sess_abc-123',
      usage: {
        inputTokens: 1200,
        outputTokens: 85,
        thinkingTokens: 0,
        cacheReadTokens: 900,
      },
    });
  });

  it('parses is_error envelopes and falls back cleanly on plain text', () => {
    const errRaw = JSON.stringify({
      result: 'Model opus is not available on your plan',
      is_error: true,
      session_id: 'sess_err',
    });
    expect(parseClaudeJsonOutput(errRaw)).toEqual({
      text: 'Model opus is not available on your plan',
      sessionId: 'sess_err',
      isError: true,
    });

    expect(parseClaudeJsonOutput('  plain text answer  ')).toEqual({
      text: 'plain text answer',
    });
  });
});

describe('parseCodexJsonlOutput', () => {
  it('parses thread.started, item.completed agent_message, and turn.completed usage', () => {
    const jsonl = [
      JSON.stringify({ type: 'thread.started', thread_id: 'thr_001' }),
      JSON.stringify({ type: 'item.completed', item: { type: 'reasoning', text: 'thinking...' } }),
      JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'draft note' } }),
      JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '{"headline":"ok"}' } }),
      JSON.stringify({
        type: 'turn.completed',
        usage: { input_tokens: 500, output_tokens: 110, cached_input_tokens: 200 },
      }),
    ].join('\n');

    expect(parseCodexJsonlOutput(jsonl)).toEqual({
      text: '{"headline":"ok"}',
      threadId: 'thr_001',
      usage: {
        inputTokens: 500,
        outputTokens: 110,
        thinkingTokens: 0,
        cacheReadTokens: 200,
      },
    });
  });

  it('falls back to raw trimmed text when CLI outputs plain text', () => {
    expect(parseCodexJsonlOutput('  {"ok":true}  ')).toEqual({
      text: '{"ok":true}',
    });
  });
});

describe('ClaudeCliSessionManager', () => {
  it('runs Turn 1 -> Turn 2 with --resume, retries fresh on resume failure, and tracks turns', async () => {
    const { spawnFn, calls } = createMockSpawn([
      {
        code: 0,
        stdout: JSON.stringify({ result: 'turn1', session_id: 'sess-1', usage: { input_tokens: 100, output_tokens: 20 } }),
      },
      {
        code: 0,
        stdout: JSON.stringify({ result: 'turn2', session_id: 'sess-1', usage: { input_tokens: 50, output_tokens: 10, cache_read_input_tokens: 80 } }),
      },
      {
        code: 1,
        stderr: 'session not found',
      },
      {
        code: 0,
        stdout: JSON.stringify({ result: 'turn3-fresh', session_id: 'sess-2' }),
      },
    ]);

    const mgr = new ClaudeCliSessionManager({ spawnFn, killTreeFn: () => {} });

    const r1 = await mgr.runTurn({
      claudePath: 'claude.exe',
      laneKey: 'match-coach:m1',
      sessionMode: 'stateful',
      model: 'sonnet',
      effort: 'low',
      prompt: 'HEADER',
      timeoutMs: 5000,
    });
    expect(r1.text).toBe('turn1');
    expect(calls[0].args).not.toContain('--no-session-persistence');
    expect(calls[0].args).not.toContain('--resume');
    expect(calls[0].stdin).toBe('HEADER');
    expect(mgr.getLaneTurnCount('match-coach:m1')).toBe(1);

    const r2 = await mgr.runTurn({
      claudePath: 'claude.exe',
      laneKey: 'match-coach:m1',
      sessionMode: 'stateful',
      model: 'sonnet',
      effort: 'low',
      prompt: '[NOW] dragon fight',
      timeoutMs: 5000,
    });
    expect(r2.text).toBe('turn2');
    expect(calls[1].args).toContain('--resume');
    expect(calls[1].args).toContain('sess-1');
    expect(mgr.getLaneTurnCount('match-coach:m1')).toBe(2);

    const r3 = await mgr.runTurn({
      claudePath: 'claude.exe',
      laneKey: 'match-coach:m1',
      sessionMode: 'stateful',
      model: 'sonnet',
      effort: 'low',
      prompt: '[NOW] baron',
      fallbackFullPrompt: 'FULL_HEADER\n[NOW] baron',
      timeoutMs: 5000,
    });
    expect(r3.text).toBe('turn3-fresh');
    expect(calls[2].args).toContain('--resume');
    expect(calls[2].args).toContain('sess-1');
    expect(calls[2].stdin).toBe('[NOW] baron');
    expect(calls[3].args).not.toContain('--resume');
    expect(calls[3].stdin).toBe('FULL_HEADER\n[NOW] baron');
    expect(mgr.getLaneTurnCount('match-coach:m1')).toBe(1);

    mgr.retireLane('match-coach:m1');
    expect(mgr.getLaneTurnCount('match-coach:m1')).toBe(0);
    expect(mgr.isLaneBusy('match-coach:m1')).toBe(false);
  });

  it('strips unknown optional flags and falls back from opus to sonnet when unavailable', async () => {
    const { spawnFn, calls } = createMockSpawn([
      { code: 1, stderr: 'error: unknown option --effort' },
      { code: 1, stderr: 'Model opus is not available on your plan' },
      { code: 0, stdout: JSON.stringify({ result: 'debrief-sonnet' }) },
    ]);

    const mgr = new ClaudeCliSessionManager({ spawnFn, killTreeFn: () => {} });
    const res = await mgr.runTurn({
      claudePath: 'claude.exe',
      laneKey: 'postgame',
      sessionMode: 'stateless',
      model: 'opus',
      effort: 'high',
      fallbackModel: 'sonnet',
      prompt: 'debrief prompt',
      timeoutMs: 5000,
    });

    expect(res.text).toBe('debrief-sonnet');
    expect(res.model).toBe('sonnet');
    expect(calls[0].args).toContain('--no-session-persistence');
    expect(calls[0].args).toContain('--effort');
    expect(calls[1].args).not.toContain('--effort');
    expect(calls[1].args).toContain('opus');
    expect(calls[2].args).not.toContain('--effort');
    expect(calls[2].args).toContain('sonnet');
  });
});

describe('CodexCliSessionManager', () => {
  it('runs stateless ephemeral exec and stateful Turn 1 -> Turn 2 resume with fallback', async () => {
    const { spawnFn, calls } = createMockSpawn([
      {
        code: 0,
        stdout: [
          JSON.stringify({ type: 'thread.started', thread_id: 'thr-stateless' }),
          JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'draft-ok' } }),
        ].join('\n'),
      },
      {
        code: 0,
        stdout: [
          JSON.stringify({ type: 'thread.started', thread_id: 'thr-1' }),
          JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'live-1' } }),
        ].join('\n'),
      },
      {
        code: 0,
        stdout: [
          JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'live-2' } }),
        ].join('\n'),
      },
      { code: 1, stderr: 'thread expired' },
      {
        code: 0,
        stdout: JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'live-3-fresh' } }),
      },
    ]);

    const mgr = new CodexCliSessionManager({ spawnFn, killTreeFn: () => {} });

    const s = await mgr.runTurn({
      codexPath: 'codex.exe',
      laneKey: 'draft',
      sessionMode: 'stateless',
      model: 'gpt-5',
      effort: 'low',
      prompt: 'draft prompt',
      timeoutMs: 5000,
    });
    expect(s.text).toBe('draft-ok');
    expect(calls[0].args).toContain('--ephemeral');
    expect(calls[0].args).toContain('--json');
    expect(calls[0].args).toContain('model_reasoning_effort="low"');
    expect(calls[0].stdin).toBe('draft prompt');

    const t1 = await mgr.runTurn({
      codexPath: 'codex.exe',
      laneKey: 'match-coach:c1',
      sessionMode: 'stateful',
      model: '',
      effort: 'low',
      prompt: 'match start',
      timeoutMs: 5000,
    });
    expect(t1.text).toBe('live-1');
    expect(calls[1].args).not.toContain('--ephemeral');
    expect(mgr.getLaneTurnCount('match-coach:c1')).toBe(1);

    const t2 = await mgr.runTurn({
      codexPath: 'codex.exe',
      laneKey: 'match-coach:c1',
      sessionMode: 'stateful',
      model: '',
      effort: 'low',
      prompt: '[NOW] teamfight',
      timeoutMs: 5000,
    });
    expect(t2.text).toBe('live-2');
    expect(calls[2].args).not.toContain('--ephemeral');
    expect(calls[2].args).toContain('--skip-git-repo-check');
    expect(calls[2].args).toContain('--json');
    expect(calls[2].args.slice(-3)).toEqual(['resume', 'thr-1', '-']);
    expect(mgr.getLaneTurnCount('match-coach:c1')).toBe(2);

    const t3 = await mgr.runTurn({
      codexPath: 'codex.exe',
      laneKey: 'match-coach:c1',
      sessionMode: 'stateful',
      model: '',
      effort: 'low',
      prompt: '[NOW] elder',
      fallbackFullPrompt: 'FULL_HEADER\n[NOW] elder',
      timeoutMs: 5000,
    });
    expect(t3.text).toBe('live-3-fresh');
    expect(calls[3].args).not.toContain('--ephemeral');
    expect(calls[3].args).toContain('--skip-git-repo-check');
    expect(calls[3].args).toContain('--json');
    expect(calls[3].args.slice(-3)).toEqual(['resume', 'thr-1', '-']);
    expect(calls[3].stdin).toBe('[NOW] elder');
    expect(calls[4].args).not.toContain('--ephemeral');
    expect(calls[4].args).toContain('--skip-git-repo-check');
    expect(calls[4].stdin).toBe('FULL_HEADER\n[NOW] elder');
    expect(mgr.getLaneTurnCount('match-coach:c1')).toBe(1);

    mgr.disposeAll();
    expect(mgr.getLaneTurnCount('match-coach:c1')).toBe(0);
  });
});

describe('hasNonEmptyCodexAuthFile', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  function writeAuthFile(content: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-auth-test-'));
    tempDirs.push(dir);
    const filePath = path.join(dir, 'auth.json');
    fs.writeFileSync(filePath, content, 'utf8');
    return filePath;
  }

  it('rejects empty JSON, whitespace tokens, metadata-only JSON, and invalid files', () => {
    expect(hasNonEmptyCodexAuthFile(writeAuthFile('{\n}\n'))).toBe(false);
    expect(hasNonEmptyCodexAuthFile(writeAuthFile('{}'))).toBe(false);
    expect(hasNonEmptyCodexAuthFile(writeAuthFile('{"OPENAI_API_KEY": null, "tokens": {}}'))).toBe(false);
    expect(hasNonEmptyCodexAuthFile(writeAuthFile('{"OPENAI_API_KEY": "   "}'))).toBe(false);
    expect(hasNonEmptyCodexAuthFile(writeAuthFile('{"last_refresh": "2026-12-30T00:00:00Z"}'))).toBe(false);
    expect(hasNonEmptyCodexAuthFile(writeAuthFile('["sk-test"]'))).toBe(false);
    expect(hasNonEmptyCodexAuthFile(writeAuthFile('not-json'))).toBe(false);
    expect(hasNonEmptyCodexAuthFile(path.join(os.tmpdir(), 'missing-codex-auth-xyz.json'))).toBe(false);
  });

  it('accepts JSON with non-empty API key or nested token field', () => {
    expect(hasNonEmptyCodexAuthFile(writeAuthFile('{"OPENAI_API_KEY": "sk-test-123"}'))).toBe(true);
    expect(
      hasNonEmptyCodexAuthFile(
        writeAuthFile('{"OPENAI_API_KEY": null, "tokens": {"access_token": "eyJhbGciOi..."}}'),
      ),
    ).toBe(true);
  });
});

describe('formatAuthFriendlyError & openAllowedExternalUrl', () => {
  beforeEach(() => {
    openExternalMock.mockClear();
  });

  it('wraps auth/login failures with Chinese action guidance and leaves non-auth errors intact', () => {
    expect(formatAuthFriendlyError(new Error('not logged in'), 'claude-cli')).toContain('Claude CLI 浏览器登录');
    expect(formatAuthFriendlyError(new Error('HTTP 401 unauthorized'), 'codex-cli')).toContain('Codex CLI 浏览器登录');
    expect(formatAuthFriendlyError(new Error('authentication required'), 'agy-cli')).toContain('Antigravity CLI 浏览器登录');
    expect(formatAuthFriendlyError(new Error('invalid api key'), 'http-api')).toContain('API Key');
    expect(formatAuthFriendlyError(new Error('CLI 调用超时 (20s)'), 'claude-cli')).toBe('CLI 调用超时 (20s)');
  });

  it('translates Windows Claude Git Bash missing errors into actionable Chinese guidance', () => {
    expect(
      formatAuthFriendlyError(
        new Error('Claude Code on Windows requires git-bash'),
        'claude-cli',
      ),
    ).toBe('Claude Code 需要先安装 Git for Windows，安装后重试');
    expect(
      formatAuthFriendlyError(
        new Error('Please install Git for Windows or set CLAUDE_CODE_GIT_BASH_PATH'),
        'claude-cli',
      ),
    ).toBe('Claude Code 需要先安装 Git for Windows，安装后重试');
    expect(
      formatAuthFriendlyError(new Error('git-bash missing'), 'codex-cli'),
    ).toBe('git-bash missing');
  });

  it('allows only https official domains and rejects http, lookalikes, credentials, and unknown hosts', async () => {
    expect(await openAllowedExternalUrl('https://antigravity.google/cli')).toEqual({ ok: true });
    expect(await openAllowedExternalUrl('https://docs.anthropic.com/en/docs')).toEqual({ ok: true });
    expect(await openAllowedExternalUrl('https://github.com/openai/codex')).toEqual({ ok: true });
    expect(openExternalMock).toHaveBeenCalledTimes(3);

    expect(await openAllowedExternalUrl('http://openai.com')).toEqual({ ok: false });
    expect(await openAllowedExternalUrl('https://evil.example/login')).toEqual({ ok: false });
    expect(await openAllowedExternalUrl('https://evil-openai.com/login')).toEqual({ ok: false });
    expect(await openAllowedExternalUrl('https://user:pass@openai.com')).toEqual({ ok: false });
    expect(await openAllowedExternalUrl('javascript:alert(1)')).toEqual({ ok: false });
    expect(await openAllowedExternalUrl('not-a-url')).toEqual({ ok: false });
    expect(openExternalMock).toHaveBeenCalledTimes(3);
  });
});
