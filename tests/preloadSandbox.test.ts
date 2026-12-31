import * as fs from 'fs';
import * as path from 'path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { COACH_IPC_CHANNELS } from '../src/shared/coachTypes';

const PRELOAD_TS_PATH = path.resolve(__dirname, '../src/main/preload.ts');

describe('preload sandbox compatibility', () => {
  it('only emits require("electron") in CommonJS output', () => {
    const source = fs.readFileSync(PRELOAD_TS_PATH, 'utf8');
    const output = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
      fileName: PRELOAD_TS_PATH,
    }).outputText;

    const requires: string[] = [];
    const reqRegex = /\brequire\(\s*(['"])([^'"]+)\1\s*\)/g;
    let match: RegExpExecArray | null;
    while ((match = reqRegex.exec(output)) !== null) {
      requires.push(match[2]);
    }

    expect(requires.length).toBeGreaterThan(0);
    expect(Array.from(new Set(requires))).toEqual(['electron']);
  });

  it('keeps inlined COACH_IPC_CHANNELS in exact parity with src/shared/coachTypes.ts', () => {
    const source = fs.readFileSync(PRELOAD_TS_PATH, 'utf8');
    const blockMatch = source.match(/const COACH_IPC_CHANNELS\s*=\s*\{([\s\S]*?)\}\s*as const/);
    expect(blockMatch).not.toBeNull();

    const parsed: Record<string, string> = {};
    const entryRegex = /^\s*([A-Za-z0-9_]+)\s*:\s*(['"])([^'"]+)\2\s*,?\s*$/gm;
    let entry: RegExpExecArray | null;
    while ((entry = entryRegex.exec(blockMatch![1])) !== null) {
      parsed[entry[1]] = entry[3];
    }

    expect(parsed).toEqual(COACH_IPC_CHANNELS);
  });
});
