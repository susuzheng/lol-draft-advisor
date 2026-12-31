import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearUpdateCheckCacheForTests,
  compareSemver,
  parseGitHubReleasePayload,
} from '../src/main/appUpdater';

vi.mock('electron', () => ({
  app: {
    getPath: () => os.tmpdir(),
  },
}));

import { resetSettingsCacheForTests, watchSettingsFile } from '../src/main/settingsStore';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lol-advisor-settings-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  clearUpdateCheckCacheForTests();
  resetSettingsCacheForTests();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('appUpdater', () => {
  it('compares semver strings accurately including v-prefix and prerelease suffixes', () => {
    expect(compareSemver('1.1.0', '1.2.0')).toBe(-1);
    expect(compareSemver('v1.10.0', 'v1.2.0')).toBe(1);
    expect(compareSemver('v1.1.0', '1.1.0')).toBe(0);
    expect(compareSemver('1.1.0-beta.1', '1.1.0')).toBe(0);
    expect(compareSemver('2.0.0', '1.9.9')).toBe(1);
  });

  it('parses GitHub release payloads and extracts installer & portable assets', () => {
    const info = parseGitHubReleasePayload(
      '1.1.0',
      {
        tag_name: 'v1.2.0',
        html_url: 'https://github.com/susuzheng/lol-draft-advisor/releases/tag/v1.2.0',
        published_at: '2026-12-31T00:00:00Z',
        body: 'Release notes line 1',
        assets: [
          {
            name: 'LoL Draft Advisor Setup 1.2.0.exe',
            browser_download_url:
              'https://github.com/susuzheng/lol-draft-advisor/releases/download/v1.2.0/Setup.exe',
          },
          {
            name: 'LoL-Draft-Advisor-1.2.0-win-x64-portable.zip',
            browser_download_url:
              'https://github.com/susuzheng/lol-draft-advisor/releases/download/v1.2.0/portable.zip',
          },
        ],
      },
      123456,
    );

    expect(info.hasUpdate).toBe(true);
    expect(info.currentVersion).toBe('1.1.0');
    expect(info.latestVersion).toBe('1.2.0');
    expect(info.installerUrl).toContain('Setup.exe');
    expect(info.portableUrl).toContain('portable.zip');
    expect(info.checkedAt).toBe(123456);

    const sameVer = parseGitHubReleasePayload('1.1.0', {
      tag_name: 'v1.1.0',
      html_url: 'https://github.com/susuzheng/lol-draft-advisor/releases/tag/v1.1.0',
      assets: [],
    });
    expect(sameVer.hasUpdate).toBe(false);

    const olderVer = parseGitHubReleasePayload('1.2.0', {
      tag_name: 'v1.1.0',
      html_url: 'https://github.com/susuzheng/lol-draft-advisor/releases/tag/v1.1.0',
      assets: [],
    });
    expect(olderVer.hasUpdate).toBe(false);
  });
});

describe('watchSettingsFile', () => {
  it('reloads external settings.json edits including UTF-8 BOM', async () => {
    const dir = makeTempDir();
    const settingsPath = path.join(dir, 'settings.json');
    fs.writeFileSync(
      settingsPath,
      JSON.stringify({ provider: 'agy-cli', coachVoiceVolume: 0.85 }, null, 2),
      'utf8',
    );

    const changes: Array<{ volume: number; provider: string; hotkeys: string }> = [];
    const dispose = watchSettingsFile((next) => {
      changes.push({
        volume: next.coachVoiceVolume,
        provider: next.provider,
        hotkeys: next.coachHotkeyPreset,
      });
    }, settingsPath);

    try {
      await new Promise((r) => setTimeout(r, 80));
      // Write with UTF-8 BOM (as PowerShell 5.1 Set-Content -Encoding UTF8 would)
      const bomJson = `\uFEFF${JSON.stringify({
        provider: 'codex-cli',
        coachVoiceVolume: 0.65,
        coachHotkeyPreset: 'f9-f11',
      })}`;
      fs.writeFileSync(settingsPath, bomJson, 'utf8');

      await new Promise<void>((resolve, reject) => {
        const deadline = Date.now() + 2500;
        const poll = () => {
          if (changes.length > 0) return resolve();
          if (Date.now() > deadline) return reject(new Error('watchSettingsFile did not fire'));
          setTimeout(poll, 50);
        };
        poll();
      });

      expect(changes[0]).toEqual({
        volume: 0.65,
        provider: 'codex-cli',
        hotkeys: 'f9-f11',
      });
    } finally {
      dispose();
    }
  });
});
