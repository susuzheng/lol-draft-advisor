import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export const MAX_PLAYBOOK_CHARS = 1500;
export const PLAYBOOK_FILENAME = 'user_playbook.md';

export const PLAYBOOK_HEADER =
  '【玩家个人教导与偏好（优先级高于泛用建议，但严禁违背机制红线、严禁编造候选列表之外的英雄或不存在的数据）】';

function resolveUserDataDir(): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const electron = require('electron') as { app?: { getPath?: (name: string) => string } } | undefined;
    if (electron && typeof electron.app?.getPath === 'function') {
      return electron.app.getPath('userData');
    }
  } catch {
    // Electron app unavailable (e.g. unit tests / standalone scripts)
  }

  const appData = process.env.APPDATA?.trim();
  if (appData) {
    return path.join(appData, 'lol-bot-advisor');
  }
  return path.join(os.homedir(), '.config', 'lol-bot-advisor');
}

export function getUserPlaybookPath(): string {
  return path.join(resolveUserDataDir(), PLAYBOOK_FILENAME);
}

export function sanitizeUserPlaybook(raw: string | null | undefined): string {
  if (typeof raw !== 'string' || !raw) return '';
  let text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');

  // Drop empty/comment-only HTML comment lines while preserving meaningful user notes.
  const lines = text.split('\n').filter((line) => {
    const trimmed = line.trim();
    if (/^<!--[\s\S]*-->$/.test(trimmed)) return false;
    return true;
  });

  // Strip multi-line HTML comments if present.
  text = lines.join('\n').replace(/<!--[\s\S]*?-->/g, '');
  text = text.replace(/\n{3,}/g, '\n\n').trim();
  if (!text) return '';

  if (text.length > MAX_PLAYBOOK_CHARS) {
    text = text.slice(0, MAX_PLAYBOOK_CHARS).trim();
  }
  return text;
}

export function loadUserPlaybook(overridePath?: string): string {
  const filePath = overridePath ?? getUserPlaybookPath();
  try {
    if (!fs.existsSync(filePath)) return '';
    const raw = fs.readFileSync(filePath, 'utf8');
    return sanitizeUserPlaybook(raw);
  } catch {
    return '';
  }
}

export function formatUserPlaybookBlock(raw?: string | null): string {
  const cleaned = sanitizeUserPlaybook(raw);
  if (!cleaned) return '';
  return `${PLAYBOOK_HEADER}\n${cleaned}`;
}

export function watchUserPlaybook(
  onChange: (nextPlaybook: string) => void,
  overridePath?: string,
): () => void {
  const filePath = overridePath ?? getUserPlaybookPath();
  const dir = path.dirname(filePath);
  const baseName = path.basename(filePath).toLowerCase();

  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    // Ignore directory creation errors
  }

  let lastValue = loadUserPlaybook(filePath);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

  const checkReload = () => {
    if (closed) return;
    const next = loadUserPlaybook(filePath);
    if (next === lastValue) return;
    lastValue = next;
    onChange(next);
  };

  let watcher: fs.FSWatcher | null = null;
  try {
    watcher = fs.watch(dir, (_eventType, filename) => {
      if (closed) return;
      if (filename && String(filename).toLowerCase() !== baseName) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        checkReload();
      }, 200);
      if (typeof timer.unref === 'function') {
        timer.unref();
      }
    });
  } catch (err) {
    console.warn('[userPlaybook] Failed to watch user_playbook.md:', err);
  }

  return () => {
    closed = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    try {
      watcher?.close();
    } catch {
      // Ignore watcher close errors
    }
  };
}
