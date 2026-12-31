import { describe, expect, it } from 'vitest';
import type { PatchSnapshot } from '../shared/types';
import { comparePatchSemver, selectPreferredPatchSnapshot } from '../src/main/patchSelection';

function makeSnapshot(overrides: Partial<PatchSnapshot> = {}): PatchSnapshot {
  return {
    ddVersion: '16.24.1',
    shortPatch: '16.24',
    generatedAt: '2026-12-01T00:00:00.000Z',
    region: 'na',
    champions: {},
    botChampionIds: [],
    supportChampionIds: [],
    metaMovers: { rising: [], falling: [] },
    ...overrides,
  };
}

describe('comparePatchSemver', () => {
  it('compares numeric semver segments rather than lexicographic strings', () => {
    expect(comparePatchSemver('16.10.1', '16.9.9')).toBeGreaterThan(0);
    expect(comparePatchSemver('16.24.1', '16.25.1')).toBeLessThan(0);
    expect(comparePatchSemver('v16.25.0', '16.25')).toBe(0);
    expect(comparePatchSemver('16.25.2', '16.25.1')).toBeGreaterThan(0);
  });
});

describe('selectPreferredPatchSnapshot', () => {
  it('handles null inputs gracefully', () => {
    const bundled = makeSnapshot({ ddVersion: '16.25.1' });
    const user = makeSnapshot({ ddVersion: '16.24.1' });

    expect(selectPreferredPatchSnapshot(null, null)).toBeNull();
    expect(selectPreferredPatchSnapshot(null, bundled)).toBe(bundled);
    expect(selectPreferredPatchSnapshot(user, null)).toBe(user);
  });

  it('prefers newer bundled semver over stale userData even if userData generatedAt is newer', () => {
    const staleUser = makeSnapshot({
      ddVersion: '16.24.1',
      region: 'kr',
      generatedAt: '2026-12-20T00:00:00.000Z',
    });
    const newerBundled = makeSnapshot({
      ddVersion: '16.25.1',
      region: 'na',
      generatedAt: '2026-12-10T00:00:00.000Z',
    });

    expect(selectPreferredPatchSnapshot(staleUser, newerBundled)).toBe(newerBundled);
  });

  it('prefers newer userData semver over older bundled snapshot', () => {
    const newerUser = makeSnapshot({
      ddVersion: '16.26.1',
      region: 'na',
      generatedAt: '2026-12-15T00:00:00.000Z',
    });
    const olderBundled = makeSnapshot({
      ddVersion: '16.25.1',
      region: 'na',
      generatedAt: '2026-12-20T00:00:00.000Z',
    });

    expect(selectPreferredPatchSnapshot(newerUser, olderBundled)).toBe(newerUser);
  });

  it('picks newer generatedAt when ddVersion and region are equal', () => {
    const olderUser = makeSnapshot({
      ddVersion: '16.25.1',
      region: 'na',
      generatedAt: '2026-12-10T00:00:00.000Z',
    });
    const newerBundled = makeSnapshot({
      ddVersion: '16.25.1',
      region: 'NA',
      generatedAt: '2026-12-12T00:00:00.000Z',
    });

    expect(selectPreferredPatchSnapshot(olderUser, newerBundled)).toBe(newerBundled);

    const newerUser = makeSnapshot({
      ddVersion: '16.25.1',
      region: 'na',
      generatedAt: '2026-12-14T00:00:00.000Z',
    });
    expect(selectPreferredPatchSnapshot(newerUser, newerBundled)).toBe(newerUser);
  });

  it('preserves userData when ddVersion is equal but region differs', () => {
    const userKr = makeSnapshot({
      ddVersion: '16.25.1',
      region: 'kr',
      generatedAt: '2026-12-01T00:00:00.000Z',
    });
    const bundledNa = makeSnapshot({
      ddVersion: '16.25.1',
      region: 'na',
      generatedAt: '2026-12-20T00:00:00.000Z',
    });

    expect(selectPreferredPatchSnapshot(userKr, bundledNa)).toBe(userKr);
  });
});
