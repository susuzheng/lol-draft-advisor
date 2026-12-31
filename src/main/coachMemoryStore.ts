import * as fs from 'fs';
import * as path from 'path';
import type { CoachHabitEntry, ICoachMemoryStore } from '../shared/coachTypes';

const MAX_STORED_HABITS = 5;

interface PersistedMemoryFile {
  version: number;
  habits: CoachHabitEntry[];
}

function resolveDefaultMemoryPath(): string {
  try {
    // Dynamic require keeps this module importable in Vitest without Electron runtime
    const { app } = require('electron') as typeof import('electron');
    return path.join(app.getPath('userData'), 'coach_memory.json');
  } catch {
    return path.join(process.cwd(), 'coach_memory.json');
  }
}

function sanitizeHabitEntry(raw: unknown): CoachHabitEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const matchId = typeof obj.matchId === 'string' ? obj.matchId.trim() : '';
  const championZh = typeof obj.championZh === 'string' ? obj.championZh.trim() : '';
  const habit = typeof obj.habit === 'string' ? obj.habit.trim() : '';
  const createdAt =
    typeof obj.createdAt === 'number' && Number.isFinite(obj.createdAt)
      ? obj.createdAt
      : Date.now();
  if (!habit) return null;
  return {
    matchId: matchId || `match-${createdAt}`,
    championZh: championZh || '未知英雄',
    habit,
    createdAt,
  };
}

export class CoachMemoryStore implements ICoachMemoryStore {
  private readonly explicitFilePath?: string;
  private cachedHabits: CoachHabitEntry[] | null = null;

  constructor(filePath?: string) {
    this.explicitFilePath = filePath;
  }

  private getFilePath(): string {
    return this.explicitFilePath || resolveDefaultMemoryPath();
  }

  private loadFromDisk(): CoachHabitEntry[] {
    if (this.cachedHabits) {
      return this.cachedHabits.map((h) => ({ ...h }));
    }
    const filePath = this.getFilePath();
    try {
      if (fs.existsSync(filePath)) {
        const raw = fs.readFileSync(filePath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<PersistedMemoryFile> | unknown[];
        const list = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed?.habits)
            ? parsed.habits
            : [];
        const sanitized = list
          .map(sanitizeHabitEntry)
          .filter((entry): entry is CoachHabitEntry => entry !== null)
          .slice(0, MAX_STORED_HABITS);
        this.cachedHabits = sanitized;
        return sanitized.map((h) => ({ ...h }));
      }
    } catch {
      // Corrupt or unreadable file resets cleanly to empty history
    }
    this.cachedHabits = [];
    return [];
  }

  private saveToDisk(habits: CoachHabitEntry[]): void {
    const filePath = this.getFilePath();
    const payload: PersistedMemoryFile = {
      version: 1,
      habits: habits.slice(0, MAX_STORED_HABITS),
    };
    const json = JSON.stringify(payload, null, 2);
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${filePath}.tmp`;
    try {
      fs.writeFileSync(tmpPath, json, 'utf8');
      fs.renameSync(tmpPath, filePath);
    } catch {
      fs.writeFileSync(filePath, json, 'utf8');
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup failure
      }
    }
    this.cachedHabits = payload.habits.map((h) => ({ ...h }));
  }

  getRecentHabits(limit = MAX_STORED_HABITS): CoachHabitEntry[] {
    const clamped = Math.max(0, Math.min(MAX_STORED_HABITS, Math.floor(limit)));
    return this.loadFromDisk().slice(0, clamped);
  }

  getHabits(limit = MAX_STORED_HABITS): CoachHabitEntry[] {
    return this.getRecentHabits(limit);
  }

  getLatestHabit(): CoachHabitEntry | null {
    const list = this.loadFromDisk();
    return list.length > 0 ? { ...list[0] } : null;
  }

  recordHabit(entry: CoachHabitEntry): CoachHabitEntry[] {
    const sanitized = sanitizeHabitEntry(entry);
    if (!sanitized) {
      return this.loadFromDisk();
    }
    const existing = this.loadFromDisk().filter((h) => h.matchId !== sanitized.matchId);
    const next = [sanitized, ...existing].slice(0, MAX_STORED_HABITS);
    this.saveToDisk(next);
    return next.map((h) => ({ ...h }));
  }

  removeHabit(matchId: string): CoachHabitEntry[] {
    const target = typeof matchId === 'string' ? matchId.trim() : '';
    const existing = this.loadFromDisk();
    if (!target) {
      return existing;
    }
    const next = existing.filter((h) => h.matchId !== target);
    if (next.length !== existing.length) {
      this.saveToDisk(next);
    }
    return next.map((h) => ({ ...h }));
  }

  clearHabits(): void {
    this.clear();
  }

  clear(): void {
    this.saveToDisk([]);
  }
}
