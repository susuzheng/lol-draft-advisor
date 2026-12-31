import type { PatchSnapshot } from '../shared/types';

function parseNumericVersion(version: string): number[] | null {
  const cleaned = version.trim().replace(/^v/i, '').split('-')[0].split('+')[0];
  if (!cleaned) return null;
  const rawParts = cleaned.split('.');
  if (rawParts.length === 0) return null;
  const parts: number[] = [];
  for (const part of rawParts) {
    if (!/^\d+$/.test(part)) return null;
    parts.push(Number(part));
  }
  return parts;
}

/**
 * Compare two Data Dragon / patch semver strings (e.g. "16.25.1" vs "16.9.2").
 * Returns > 0 if `a > b`, < 0 if `a < b`, 0 if equal.
 */
export function comparePatchSemver(a: string, b: string): number {
  const parsedA = parseNumericVersion(a);
  const parsedB = parseNumericVersion(b);
  if (parsedA && parsedB) {
    const maxLen = Math.max(parsedA.length, parsedB.length);
    for (let i = 0; i < maxLen; i += 1) {
      const va = parsedA[i] ?? 0;
      const vb = parsedB[i] ?? 0;
      if (va !== vb) return va - vb;
    }
    return 0;
  }
  if (parsedA) return 1;
  if (parsedB) return -1;
  return a.trim().localeCompare(b.trim());
}

/**
 * Select the preferred patch snapshot between cached userData and bundled data.
 *
 * Rules:
 * 1. Higher semver `ddVersion` always wins (so upgrading the app to a newer
 *    bundled patch is never shadowed by a stale `userData/patch_latest.json`).
 * 2. When `ddVersion` is equal:
 *    - If `region` differs (case-insensitive), preserve `userDataSnap` because
 *      the user intentionally synced another region on the same patch.
 *    - If `region` matches, pick the newer finite `Date.parse(generatedAt)`.
 *      On a tie or missing timestamps, preserve `userDataSnap`.
 */
export function selectPreferredPatchSnapshot(
  userDataSnap: PatchSnapshot | null,
  bundledSnap: PatchSnapshot | null,
): PatchSnapshot | null {
  if (!userDataSnap && !bundledSnap) return null;
  if (!userDataSnap) return bundledSnap;
  if (!bundledSnap) return userDataSnap;

  const semverDiff = comparePatchSemver(userDataSnap.ddVersion, bundledSnap.ddVersion);
  if (semverDiff > 0) return userDataSnap;
  if (semverDiff < 0) return bundledSnap;

  const userRegion = (userDataSnap.region ?? '').trim().toLowerCase();
  const bundledRegion = (bundledSnap.region ?? '').trim().toLowerCase();
  if (userRegion && bundledRegion && userRegion !== bundledRegion) {
    return userDataSnap;
  }

  const userTs = Date.parse(userDataSnap.generatedAt ?? '');
  const bundledTs = Date.parse(bundledSnap.generatedAt ?? '');
  const userValid = Number.isFinite(userTs);
  const bundledValid = Number.isFinite(bundledTs);

  if (bundledValid && (!userValid || bundledTs > userTs)) {
    return bundledSnap;
  }
  return userDataSnap;
}
