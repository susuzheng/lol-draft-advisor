import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  classifyGameMode,
  isSummonersRiftDraftQueue,
  LcuWatcher,
  parseChampSelectSession,
} from '../src/main/lcuWatcher';

interface WatcherInternals {
  ws: WebSocket | null;
  creds: { port: number; password: string; source: 'lockfile' | 'wmi' } | null;
  teardownSocket: () => void;
}

const tempDirs: string[] = [];
const openServers: net.Server[] = [];

function createTempLockfile(port: number, password = 'test-password'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lcu-watcher-test-'));
  tempDirs.push(dir);
  const filePath = path.join(dir, 'lockfile');
  fs.writeFileSync(filePath, `LeagueClient:12345:${port}:${password}:https`, 'utf8');
  return filePath;
}

function getFreeClosedPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        server.close(() => reject(new Error('Failed to obtain ephemeral port')));
        return;
      }
      const { port } = addr;
      server.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

function startHangingTcpServer(): Promise<{ port: number; sockets: Set<net.Socket> }> {
  return new Promise((resolve, reject) => {
    const sockets = new Set<net.Socket>();
    const server = net.createServer((socket) => {
      sockets.add(socket);
      socket.on('error', () => {});
      socket.on('close', () => sockets.delete(socket));
      // Hold TCP connection open without completing TLS/WebSocket handshake
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      openServers.push(server);
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed to obtain hanging server port'));
        return;
      }
      resolve({ port: addr.port, sockets });
    });
  });
}

async function waitFor(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('Timed out waiting for condition');
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function delay(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

afterEach(async () => {
  while (openServers.length > 0) {
    const server = openServers.pop()!;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('LcuWatcher socket teardown safety', () => {
  it('does not throw an uncaught error when stop() tears down a CONNECTING WebSocket', async () => {
    const { port, sockets } = await startHangingTcpServer();
    const lockfilePath = createTempLockfile(port);

    const uncaught: unknown[] = [];
    const onUncaught = (err: unknown) => uncaught.push(err);
    const onRejection = (reason: unknown) => uncaught.push(reason);
    process.on('uncaughtException', onUncaught);
    process.on('unhandledRejection', onRejection);

    const watcher = new LcuWatcher({
      onStatus: () => {},
      onDraftUpdate: () => {},
    });

    try {
      watcher.setCustomLockfilePath(lockfilePath);
      watcher.start();

      const internals = watcher as unknown as WatcherInternals;
      await waitFor(() => internals.ws !== null);
      expect(internals.ws?.readyState).toBe(WebSocket.CONNECTING);

      // Previously threw uncaught "WebSocket was closed before the connection was established"
      watcher.stop();
      await delay(200);

      expect(uncaught).toEqual([]);
      expect(internals.ws).toBeNull();
      expect(internals.creds).toBeNull();
    } finally {
      watcher.stop();
      for (const s of sockets) s.destroy();
      process.off('uncaughtException', onUncaught);
      process.off('unhandledRejection', onRejection);
    }
  });

  it('does not throw and clears creds when connecting to a refused/closed local port', async () => {
    const closedPort = await getFreeClosedPort();
    const lockfilePath = createTempLockfile(closedPort);

    const uncaught: unknown[] = [];
    const onUncaught = (err: unknown) => uncaught.push(err);
    const onRejection = (reason: unknown) => uncaught.push(reason);
    process.on('uncaughtException', onUncaught);
    process.on('unhandledRejection', onRejection);

    const watcher = new LcuWatcher({
      onStatus: () => {},
      onDraftUpdate: () => {},
    });

    try {
      watcher.setCustomLockfilePath(lockfilePath);
      watcher.start();

      const internals = watcher as unknown as WatcherInternals;
      await waitFor(() => internals.ws !== null || internals.creds !== null);
      // Wait for ECONNREFUSED error/close cycle to settle
      await waitFor(() => internals.ws === null && internals.creds === null, 2000);
      await delay(100);

      expect(uncaught).toEqual([]);
      expect(watcher.getStatus().connected).toBe(false);
    } finally {
      watcher.stop();
      process.off('uncaughtException', onUncaught);
      process.off('unhandledRejection', onRejection);
    }
  });

  it('does not throw when teardownSocket() is called directly on a CONNECTING socket', async () => {
    const { port, sockets } = await startHangingTcpServer();
    const lockfilePath = createTempLockfile(port);

    const uncaught: unknown[] = [];
    const onUncaught = (err: unknown) => uncaught.push(err);
    process.on('uncaughtException', onUncaught);

    const watcher = new LcuWatcher({
      onStatus: () => {},
      onDraftUpdate: () => {},
    });

    try {
      watcher.setCustomLockfilePath(lockfilePath);
      watcher.start();

      const internals = watcher as unknown as WatcherInternals;
      await waitFor(() => internals.ws !== null && internals.ws.readyState === WebSocket.CONNECTING);

      internals.teardownSocket();
      await delay(200);

      expect(uncaught).toEqual([]);
      expect(internals.ws).toBeNull();
    } finally {
      watcher.stop();
      for (const s of sockets) s.destroy();
      process.off('uncaughtException', onUncaught);
    }
  });
});

describe('isSummonersRiftDraftQueue', () => {
  it('accepts Summoner\'s Rift Draft queues (400, 420, 440, 700, 3110)', () => {
    for (const id of [400, 420, 440, 700, 3110]) {
      expect(isSummonersRiftDraftQueue({ gameData: { queue: { id } } })).toBe(true);
    }
  });

  it('accepts Custom and PvP Classic Summoner\'s Rift Draft queues via pickMode/gameSelectModeGroup', () => {
    expect(
      isSummonersRiftDraftQueue({
        gameData: {
          queue: {
            id: 3110,
            mapId: 11,
            gameMode: 'CLASSIC',
            category: 'Custom',
            pickMode: 'TeamBuilderDraftPickStrategy',
            isCustom: true,
          },
        },
      }),
    ).toBe(true);
    expect(
      isSummonersRiftDraftQueue({
        gameData: {
          queue: {
            id: 9999,
            mapId: 11,
            gameMode: 'CLASSIC',
            category: 'Custom',
            gameSelectModeGroup: 'kDraft',
            isCustom: true,
          },
        },
      }),
    ).toBe(true);
  });

  it('rejects non-draft, ARAM, Swiftplay, Quickplay, Arena, TFT, Custom Blind, Practice Tool, and missing sessions', () => {
    const rejectedIds = [0, 430, 450, 480, 490, 870, 900, 1020, 1100, 1400, 1700, 1710];
    for (const id of rejectedIds) {
      expect(isSummonersRiftDraftQueue({ gameData: { queue: { id } } })).toBe(false);
    }
    expect(isSummonersRiftDraftQueue(null)).toBe(false);
    expect(isSummonersRiftDraftQueue(undefined)).toBe(false);
    expect(isSummonersRiftDraftQueue({})).toBe(false);
    expect(
      isSummonersRiftDraftQueue({
        gameData: {
          queue: {
            id: 9999,
            mapId: 11,
            gameMode: 'CLASSIC',
            category: 'Custom',
            pickMode: 'SimulPickStrategy',
            isCustom: true,
          },
        },
      }),
    ).toBe(false);
    expect(
      isSummonersRiftDraftQueue({
        gameData: {
          queue: {
            id: 9999,
            mapId: 11,
            gameMode: 'PRACTICETOOL',
            category: 'Custom',
            isCustom: true,
          },
        },
      }),
    ).toBe(false);
  });
});

describe('classifyGameMode', () => {
  it('classifies SR draft, ARAM, ARAM Mayhem, Arena, and unsupported queues', () => {
    for (const id of [400, 420, 440, 700, 3110]) {
      expect(classifyGameMode({ gameData: { queue: { id } } })).toBe('sr-draft');
    }
    for (const id of [450, 720, 100]) {
      expect(classifyGameMode({ gameData: { queue: { id } } })).toBe('aram');
    }
    expect(classifyGameMode({ gameData: { queue: { id: 2400 } } })).toBe('aram-mayhem');
    expect(classifyGameMode({ gameData: { queue: { id: 3270 } } })).toBe('aram-mayhem');
    expect(classifyGameMode({ gameData: { queue: { id: 9999, gameMode: 'KIWI' } } })).toBe('aram-mayhem');
    for (const id of [1700, 1710]) {
      expect(classifyGameMode({ gameData: { queue: { id } } })).toBe('arena');
    }
    expect(classifyGameMode({ gameData: { queue: { id: 9999, gameMode: 'CHERRY' } } })).toBe('arena');

    for (const id of [430, 480, 490, 1100, 900, 2300, 0]) {
      expect(classifyGameMode({ gameData: { queue: { id } } })).toBeNull();
    }
    expect(classifyGameMode(null)).toBeNull();
  });
});

describe('parseChampSelectSession bench extraction', () => {
  it('extracts and deduplicates both benchChampions and benchChampionIds', () => {
    const draft = parseChampSelectSession(
      {
        localPlayerCellId: 0,
        benchEnabled: true,
        benchChampions: [
          { championId: 111 },
          { championId: 222 },
          { championId: 111 },
          { championId: 0 },
          {},
        ],
        benchChampionIds: [222, 134, -1, 111, 99],
        myTeam: [{ cellId: 0, championId: 99 }],
        theirTeam: [],
        bans: { myTeamBans: [], theirTeamBans: [] },
        timer: { phase: 'FINALIZATION', adjustedTimeLeftInPhase: 20000 },
      },
      'ChampSelect',
      '16.24',
      true,
      { gameMode: 'aram-mayhem', queueId: 2400 },
    );

    expect(draft.gameMode).toBe('aram-mayhem');
    expect(draft.queueId).toBe(2400);
    expect(draft.benchChampionIds).toEqual([111, 222, 134, 99]);
  });
});
