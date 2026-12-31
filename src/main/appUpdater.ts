import type { AppUpdateInfo } from '../shared/types';

export const GITHUB_REPO = 'susuzheng/lol-draft-advisor';
export const GITHUB_RELEASES_PAGE = `https://github.com/${GITHUB_REPO}/releases/latest`;
export const GITHUB_LATEST_RELEASE_API = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;

const UPDATE_CACHE_TTL_MS = 30 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 8000;

let cachedInfo: AppUpdateInfo | null = null;

function parseSemverParts(raw: string): [number, number, number] {
  const cleaned = raw.trim().replace(/^v/i, '').split(/[-+]/)[0] || '';
  const parts = cleaned.split('.').map((p) => {
    const n = Number.parseInt(p, 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  });
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemverParts(a);
  const pb = parseSemverParts(b);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] < pb[i]) return -1;
    if (pa[i] > pb[i]) return 1;
  }
  return 0;
}

function normalizeVersionString(raw: string): string {
  return raw.trim().replace(/^v/i, '');
}

interface GitHubReleaseAssetLike {
  name?: unknown;
  browser_download_url?: unknown;
}

interface GitHubReleasePayloadLike {
  tag_name?: unknown;
  html_url?: unknown;
  published_at?: unknown;
  body?: unknown;
  assets?: unknown;
}

export function parseGitHubReleasePayload(
  currentVersion: string,
  payload: unknown,
  now = Date.now(),
): AppUpdateInfo {
  const cur = normalizeVersionString(currentVersion) || '0.0.0';
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {
      currentVersion: cur,
      latestVersion: cur,
      hasUpdate: false,
      releaseUrl: GITHUB_RELEASES_PAGE,
      checkedAt: now,
      error: 'GitHub Release 返回格式无效',
    };
  }

  const data = payload as GitHubReleasePayloadLike;
  const tagName = typeof data.tag_name === 'string' ? data.tag_name.trim() : '';
  const latest = normalizeVersionString(tagName) || cur;
  const releaseUrl =
    typeof data.html_url === 'string' && /^https:\/\/github\.com\//i.test(data.html_url)
      ? data.html_url
      : GITHUB_RELEASES_PAGE;
  const publishedAt =
    typeof data.published_at === 'string' && data.published_at.trim()
      ? data.published_at.trim()
      : undefined;
  const releaseNotes =
    typeof data.body === 'string' && data.body.trim()
      ? data.body.trim().slice(0, 1200)
      : undefined;

  let installerUrl: string | undefined;
  let portableUrl: string | undefined;
  if (Array.isArray(data.assets)) {
    for (const rawAsset of data.assets) {
      if (!rawAsset || typeof rawAsset !== 'object') continue;
      const asset = rawAsset as GitHubReleaseAssetLike;
      const name = typeof asset.name === 'string' ? asset.name : '';
      const url = typeof asset.browser_download_url === 'string' ? asset.browser_download_url : '';
      if (!url || !/^https:\/\/github\.com\//i.test(url)) continue;
      if (!installerUrl && /\.exe$/i.test(name)) {
        installerUrl = url;
      } else if (!portableUrl && /\.zip$/i.test(name)) {
        portableUrl = url;
      }
    }
  }

  const hasUpdate = Boolean(tagName) && compareSemver(cur, latest) < 0;
  return {
    currentVersion: cur,
    latestVersion: latest,
    hasUpdate,
    releaseUrl,
    ...(installerUrl ? { installerUrl } : {}),
    ...(portableUrl ? { portableUrl } : {}),
    ...(publishedAt ? { publishedAt } : {}),
    ...(releaseNotes ? { releaseNotes } : {}),
    checkedAt: now,
  };
}

export function clearUpdateCheckCacheForTests(): void {
  cachedInfo = null;
}

export async function checkForAppUpdate(
  currentVersion: string,
  options?: { force?: boolean; timeoutMs?: number },
): Promise<AppUpdateInfo> {
  const now = Date.now();
  const cur = normalizeVersionString(currentVersion) || '0.0.0';
  if (
    !options?.force &&
    cachedInfo &&
    !cachedInfo.error &&
    cachedInfo.currentVersion === cur &&
    now - cachedInfo.checkedAt < UPDATE_CACHE_TTL_MS
  ) {
    return { ...cachedInfo };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options?.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const res = await fetch(GITHUB_LATEST_RELEASE_API, {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `LoL-Draft-Advisor/${cur}`,
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        currentVersion: cur,
        latestVersion: cur,
        hasUpdate: false,
        releaseUrl: GITHUB_RELEASES_PAGE,
        checkedAt: Date.now(),
        error: res.status === 404 ? '尚未发布 GitHub Release' : `检查更新失败 (HTTP ${res.status})`,
      };
    }
    const payload = (await res.json()) as unknown;
    const info = parseGitHubReleasePayload(cur, payload, Date.now());
    if (!info.error) {
      cachedInfo = info;
    }
    return { ...info };
  } catch (err) {
    return {
      currentVersion: cur,
      latestVersion: cur,
      hasUpdate: false,
      releaseUrl: GITHUB_RELEASES_PAGE,
      checkedAt: Date.now(),
      error: err instanceof Error ? err.message : '网络异常，检查更新失败',
    };
  } finally {
    clearTimeout(timer);
  }
}
