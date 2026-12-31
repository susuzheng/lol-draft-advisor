import { describe, expect, it } from 'vitest';
import {
  analyzeReviewInput,
  checkDependencyChanges,
  checkPreloadSandboxSource,
  checkSecretLeaks,
  checkVanguardSafety,
  formatReviewMarkdown,
} from '../scripts/code-review-gate.mjs';
import {
  buildReviewPrompt,
  formatAiReviewMarkdown,
  parseReviewJson,
  selectDiffBudget,
} from '../scripts/auto-review.mjs';

describe('code-review-gate', () => {
  it('blocks runtime relative imports/requires in preload.ts and allows import type + electron', () => {
    const safe = `
      import { contextBridge, ipcRenderer } from 'electron';
      import type { CoachStatusState } from '../shared/coachTypes';
      contextBridge.exposeInMainWorld('advisorApi', {});
    `;
    expect(checkPreloadSandboxSource(safe)).toHaveLength(0);

    const badImport = `import { COACH_IPC_CHANNELS } from '../shared/coachTypes';`;
    expect(checkPreloadSandboxSource(badImport)).toHaveLength(1);
    expect(checkPreloadSandboxSource(badImport)[0].rule).toBe('preload-sandbox');

    const badRequire = `const shared = require('../shared/types');`;
    expect(checkPreloadSandboxSource(badRequire)).toHaveLength(1);
  });

  it('blocks Vanguard LCU writes and process injection but allows external LLM HTTP POST', () => {
    expect(
      checkVanguardSafety('src/main/lcuWatcher.ts', ["method: 'POST',"]),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ severity: 'block', rule: 'vanguard-lcu-write' }),
      ]),
    );

    expect(
      checkVanguardSafety('src/main/customHelper.ts', [
        "fetch('https://127.0.0.1:2999/liveclientdata/allgamedata', { method: 'POST' })",
      ]),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ severity: 'block', rule: 'vanguard-lcu-write' }),
      ]),
    );

    // External LLM provider POST must NOT false-positive
    expect(
      checkVanguardSafety('src/main/llmProviders.ts', [
        "const resp = await fetch(url, { method: 'POST', body: JSON.stringify(body) });",
      ]),
    ).toHaveLength(0);

    expect(
      checkVanguardSafety('src/main/input.ts', ['SendInput(1, inputs, size);']),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ severity: 'block', rule: 'vanguard-process-injection' }),
      ]),
    );
    expect(
      checkVanguardSafety('src/main/mem.ts', ['ReadProcessMemory(h, addr, buf, 4, out);']),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ severity: 'block', rule: 'vanguard-process-injection' }),
      ]),
    );
  });

  it('blocks secret leaks and hardcoded C:\\Users paths in src/', () => {
    const fakeKey = `const k = "sk-${'a'.repeat(28)}";`;
    expect(checkSecretLeaks('src/main/foo.ts', [fakeKey])).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ severity: 'block', rule: 'secret-or-personal-path' }),
      ]),
    );
    expect(
      checkSecretLeaks('src/main/foo.ts', ["const p = 'C:\\\\Users\\\\alice\\\\Desktop';"]),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ severity: 'block', rule: 'secret-or-personal-path' }),
      ]),
    );
    expect(checkSecretLeaks('tests/foo.test.ts', [fakeKey])).toHaveLength(0);
  });

  it('enforces package identity and blocks unapproved new dependencies', () => {
    expect(
      checkDependencyChanges(
        { name: 'lol-bot-advisor', dependencies: { ws: '^8.18.0' } },
        { name: 'wrong-name', dependencies: { ws: '^8.18.0' } },
        false,
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ severity: 'block', rule: 'package-identity' }),
      ]),
    );

    expect(
      checkDependencyChanges(
        { name: 'lol-bot-advisor', dependencies: { ws: '^8.18.0' } },
        { name: 'lol-bot-advisor', dependencies: { ws: '^8.18.0', axios: '^1.0.0' } },
        false,
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ severity: 'block', rule: 'dependency-drift' }),
      ]),
    );

    expect(
      checkDependencyChanges(
        { name: 'lol-bot-advisor', dependencies: { ws: '^8.18.0' } },
        { name: 'lol-bot-advisor', dependencies: { ws: '^8.18.0', axios: '^1.0.0' } },
        true,
      ),
    ).toHaveLength(0);
  });

  it('blocks governance tampering, junk/userdata files, BOM, and conflict markers', () => {
    const res = analyzeReviewInput({
      changedFiles: [
        '.github/workflows/auto-review.yml',
        'settings.json',
        'src/main/bad.ts',
        'src/main/conflict.ts',
      ],
      addedLinesByFile: {},
      fileContents: {
        'src/main/bad.ts': '\uFEFFexport const x = 1;',
        'src/main/conflict.ts': '<<<<<<< HEAD\nconst a = 1;\n>>>>>>> main\n',
      },
      options: { allowGovernance: false },
    });

    expect(res.verdict).toBe('BLOCK');
    const rules = res.findings.map((f) => f.rule);
    expect(rules).toContain('governance-tamper');
    expect(rules).toContain('junk-or-userdata-file');
    expect(rules).toContain('conflict-or-bom');

    const allowed = analyzeReviewInput({
      changedFiles: ['.github/workflows/auto-review.yml'],
      addedLinesByFile: {},
      fileContents: {},
      options: { allowGovernance: true },
    });
    expect(allowed.verdict).toBe('PASS');
  });

  it('warns and blocks on blast-radius thresholds and formats markdown', () => {
    const warnFiles = Array.from({ length: 7 }, (_, i) => `src/main/f${i}.ts`);
    const warnRes = analyzeReviewInput({
      changedFiles: warnFiles,
      addedLinesByFile: Object.fromEntries(warnFiles.map((f) => [f, ['export const x = 1;']])),
      fileContents: {},
    });
    expect(warnRes.verdict).toBe('WARN');
    expect(warnRes.findings.some((f) => f.rule === 'blast-radius-files')).toBe(true);

    const blockFiles = Array.from({ length: 13 }, (_, i) => `src/main/f${i}.ts`);
    const blockLines = Array.from({ length: 910 }, (_, i) => `const v${i} = ${i};`);
    const blockRes = analyzeReviewInput({
      changedFiles: blockFiles,
      addedLinesByFile: { 'src/main/f0.ts': blockLines },
      fileContents: {},
    });
    expect(blockRes.verdict).toBe('BLOCK');
    expect(formatReviewMarkdown(blockRes)).toContain('BLOCK');
  });
});

describe('auto-review helpers', () => {
  it('prioritizes src/ over tests/ and docs inside diff budget', () => {
    const bigDoc = 'd'.repeat(1200);
    const smallSrc = '+export const ok = true;\n';
    const { included, omitted } = selectDiffBudget(
      [
        { file: 'docs/guide.md', diff: bigDoc },
        { file: 'src/main/feature.ts', diff: smallSrc },
        { file: 'tests/feature.test.ts', diff: 't'.repeat(800) },
      ],
      600,
    );
    expect(included[0].file).toBe('src/main/feature.ts');
    expect(omitted).toContain('docs/guide.md');

    const prompt = buildReviewPrompt({ included, omitted, baseRef: 'HEAD' });
    expect(prompt).toContain('shouldUsePlaybookInstead');
    expect(prompt).toContain('src/main/feature.ts');
  });

  it('parses direct and fenced JSON and escalates playbook hardcodes to BLOCK', () => {
    const direct = parseReviewJson(
      JSON.stringify({
        verdict: 'APPROVE',
        score: 9,
        summaryZh: '改动简洁安全',
        shouldUsePlaybookInstead: false,
        findings: [],
      }),
    );
    expect(direct.verdict).toBe('APPROVE');
    expect(direct.score).toBe(9);

    const fenced = parseReviewJson(
      '说明文字\n```json\n{"verdict":"APPROVE","score":6,"summaryZh":"个人偏好写死在代码里","shouldUsePlaybookInstead":true,"findings":[{"severity":"warn","file":"src/main/a.ts","titleZh":"写死偏好","reasonZh":"应放到教练笔记","fixHintZh":"用 -TeachNote"}]}\n```',
    );
    expect(fenced.verdict).toBe('BLOCK');
    expect(fenced.shouldUsePlaybookInstead).toBe(true);
    expect(formatAiReviewMarkdown({ ...fenced, provider: 'agy-cli', baseRef: 'HEAD' })).toContain(
      'user_playbook.md',
    );

    expect(() => parseReviewJson('not json at all')).toThrow();
  });
});
