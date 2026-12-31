import React, { useEffect, useState } from 'react';
import { Loader2, Volume2 } from 'lucide-react';
import type { CoachHabitEntry, CoachStatusState, GamePlanResult } from '../../shared/coachTypes';
import type { GameModeKind } from '../../shared/types';
import '../coach.css';

export interface GamePlanViewProps {
  plan: GamePlanResult | null;
  status: CoachStatusState['gamePlanStatus'];
  lastHabit: CoachHabitEntry | null;
  error?: string;
  onSpeak?: (text: string) => void;
  /** Optional: SR shows 对线, ARAM / Mayhem / Arena show 节奏. */
  gameMode?: GameModeKind;
}

/** Local elapsed counter that starts when `running` flips on. */
function useRunningElapsed(running: boolean): number {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!running) {
      setElapsed(0);
      return;
    }
    const start = Date.now();
    const t = window.setInterval(() => setElapsed(Date.now() - start), 100);
    return () => window.clearInterval(t);
  }, [running]);
  return elapsed;
}

/**
 * K1 Game Plan — replaces the pick list once the draft is locked.
 * Three labelled lines, an optional build deviation, and one brass habit line. Nothing else.
 */
export function GamePlanView({ plan, status, lastHabit, error, onSpeak, gameMode }: GamePlanViewProps) {
  const running = status === 'running';
  const elapsed = useRunningElapsed(running);
  const laneLabel = !gameMode || gameMode === 'sr-draft' ? '对线' : '节奏';
  const habit = plan?.habitReminder?.trim() || lastHabit?.habit?.trim() || '';

  const rows: Array<{ k: string; v: string; tone?: 'warn' | 'brass' }> = plan
    ? [
        { k: '胜负手', v: plan.winCondition },
        { k: laneLabel, v: plan.lanePlan },
        { k: '当心', v: plan.watchOut, tone: 'warn' as const },
        ...(plan.buildDeviation?.trim() ? [{ k: '偏离', v: plan.buildDeviation.trim() }] : []),
      ].filter((r) => r.v && r.v.trim())
    : [];

  const speakText = plan
    ? plan.voiceScript?.trim() ||
      [plan.winCondition, plan.lanePlan, plan.watchOut, plan.buildDeviation].filter(Boolean).join('。')
    : '';

  return (
    <section className="co-plan" aria-label="开局计划">
      <div className="co-head">
        <div className="co-head-left">
          {running ? (
            <span className="qhead-run">
              <Loader2 size={11} className="spin" />
              教练拟定计划
              <span className="num">{(elapsed / 1000).toFixed(1)}s</span>
            </span>
          ) : status === 'error' ? (
            <span className="qhead-err" title={error}>
              计划生成失败
            </span>
          ) : (
            <span className="co-cap">开局计划</span>
          )}
          {plan && !plan.spokenAloud && !running && (
            <span className="co-tag" title="生成时对局已开始超过 60 秒，未打断播报">
              仅文字
            </span>
          )}
        </div>
        {plan && onSpeak && speakText && (
          <button type="button" className="link" onClick={() => onSpeak(speakText)} title="朗读计划">
            <Volume2 size={11} />
            朗读
          </button>
        )}
      </div>

      {running && !plan && (
        <div className="co-plan-rows" aria-hidden>
          {[0.86, 0.72, 0.6].map((w, i) => (
            <div key={i} className="co-plan-row co-plan-row--skel">
              <span className="co-plan-k co-skel co-skel--k" />
              <span className="co-skel" style={{ width: `${w * 100}%` }} />
            </div>
          ))}
        </div>
      )}

      {rows.length > 0 && (
        <div className="co-plan-rows">
          {rows.map((r) => (
            <div key={r.k} className={`co-plan-row ${r.tone ? `is-${r.tone}` : ''}`}>
              <span className="co-plan-k">{r.k}</span>
              <p className="co-plan-v">{r.v}</p>
            </div>
          ))}
        </div>
      )}

      {!plan && !running && status !== 'error' && !habit && (
        <div className="co-quiet">阵容锁定后，教练会给出这局的赢法</div>
      )}

      {habit && (
        <div className="co-habit" title={lastHabit?.championZh ? `来自上局 · ${lastHabit.championZh}` : undefined}>
          <span className="co-habit-k">本局只改</span>
          <span className="co-habit-v">{habit}</span>
        </div>
      )}
    </section>
  );
}

export default GamePlanView;
