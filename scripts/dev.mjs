import { spawn } from 'node:child_process';
import waitOn from 'wait-on';

const isWin = process.platform === 'win32';
const npmCmd = isWin ? 'npm.cmd' : 'npm';

const vite = spawn(isWin ? 'npx.cmd' : 'npx', ['vite'], {
  stdio: 'inherit',
  shell: isWin,
});

let electronProc = null;

const cleanup = () => {
  if (electronProc && !electronProc.killed) electronProc.kill();
  if (!vite.killed) vite.kill();
  process.exit(0);
};

process.on('SIGINT', cleanup);
process.on('SIGTERM', cleanup);

try {
  await waitOn({ resources: ['tcp:5173'], timeout: 30000 });
  const build = spawn(npmCmd, ['run', 'build:electron'], {
    stdio: 'inherit',
    shell: isWin,
  });
  await new Promise((resolve, reject) => {
    build.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`build:electron failed (${code})`))));
    build.on('error', reject);
  });

  const electronBin = isWin ? 'npx.cmd' : 'npx';
  electronProc = spawn(electronBin, ['electron', '.'], {
    stdio: 'inherit',
    shell: isWin,
    env: {
      ...process.env,
      VITE_DEV_SERVER_URL: 'http://localhost:5173',
    },
  });
  electronProc.on('exit', () => cleanup());
} catch (err) {
  console.error(err);
  cleanup();
}
