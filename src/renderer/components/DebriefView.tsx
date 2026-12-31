import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, Check, Copy, Loader2, Volume2 } from 'lucide-react';
import {
  COACH_REMAKE_THRESHOLD_SEC,
  type CoachStatusState,
  type DebriefQaTurn,
  type PostGameDebriefResult,
} from '../../shared/coachTypes';
import type { PatchSnapshot } from '../../shared/types';
import { Portrait } from './Portrait';
import '../coach.css';

const MAX_DEBRIEF_QA_TURNS = 3;

export interface DebriefViewProps {
  debrief: PostGameDebriefResult | null;
  status: CoachStatusState['debriefStatus'];
  elapsedMs?: number;
  deathTimesSec: number[];
  durationSec: number;
  patch: PatchSnapshot | null;
  error?: string;
  onSpeak?: (text: string) => void;
  /** Optional instant-layer facts (available before neon-high finishes). */
  win?: boolean;
  myChampionId?: number;
  myChampionZh?: string;
  startedAt?: number;
  skippedReason?: string;
  /** Post-game follow-up Q&A (strictly post-game only, max 3 turns). */
  qaTurns?: DebriefQaTurn[];
  qaBusy?: boolean;
  qaError?: string;
  onAskFollowUp?: (question: string) => void | Promise<void>;
}

function clock(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function useDebriefElapsed(running: boolean, startedAt?: number, fixedMs?: number): number {
  const [now, setNow] = useState(() => Date.now());
  const [localStart, setLocalStart] = useState<number | null>(null);
  useEffect(() => {
    if (!running) {
      setLocalStart(null);
      return;
    }
    setLocalStart((prev) => prev ?? Date.now());
    const t = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(t);
  }, [running]);
  if (!running) return fixedMs ?? 0;
  const base = startedAt ?? localStart ?? now;
  return Math.max(0, now - base);
}

/**
 * K7 Debrief — the layout tells the story:
 * result word → one hairline timeline (deaths as faint ticks, ≤3 brass moments) → three rows → one habit.
 * No KDA, no graphs.
 */
export function DebriefView({
  debrief,
  status,
  elapsedMs,
  deathTimesSec,
  durationSec,
  patch,
  error,
  onSpeak,
  win,
  myChampionId,
  myChampionZh,
  startedAt,
  skippedReason,
  qaTurns,
  qaBusy = false,
  qaError,
  onAskFollowUp,
}: DebriefViewProps) {
  const [hover, setHover] = useState<number | null>(null);
  const [pinned, setPinned] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  const [qaInput, setQaInput] = useState('');
  const copyTimerRef = useRef<number | null>(null);
  const active = hover ?? pinned;
  const rowRefs = React.useRef<Array<HTMLLIElement | null>>([]);
  const setActive = setHover;
  const togglePin = (i: number) => {
    setPinned((p) => (p === i ? null : i));
    rowRefs.current[i]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };
  const running = status === 'running';
  const elapsed = useDebriefElapsed(running, startedAt, elapsedMs);

  const isWin = debrief?.win ?? win;
  const champId = debrief?.myChampionId ?? myChampionId;
  const champ = champId && patch ? patch.champions[champId] : undefined;
  const champZh = debrief?.myChampionZh || myChampionZh || champ?.zhName || '';
  const rawDuration = debrief?.durationSec || durationSec || 0;
  const duration = Math.max(1, rawDuration);
  const deaths = (debrief?.myDeathTimesSec?.length ? debrief.myDeathTimesSec : deathTimesSec) ?? [];
  const moments = useMemo(
    () => [...(debrief?.moments ?? [])].slice(0, 3).sort((a, b) => a.gameTimeSec - b.gameTimeSec),
    [debrief?.moments],
  );

  useEffect(() => {
    setHover(null);
    setPinned(null);
    setCopied(false);
    setQaInput('');
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, [debrief?.matchId]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const pct = (sec: number) => `${Math.min(100, Math.max(0, (sec / duration) * 100)).toFixed(2)}%`;

  const speakText = debrief
    ? [
        debrief.verdict,
        ...moments.map((m) => `${m.timeLabel || clock(m.gameTimeSec)}，${m.whatHappened}。更好的做法：${m.betterPlay}`),
        debrief.nextGameHabit ? `下局只改一件事：${debrief.nextGameHabit}` : '',
      ]
        .filter(Boolean)
        .join('。')
    : '';

  const skipped = status === 'skipped';
  const isRemakeSkip = skipped && rawDuration > 0 && rawDuration < COACH_REMAKE_THRESHOLD_SEC;
  const resultWord = isRemakeSkip
    ? '重开局'
    : skipped
      ? '对局结束'
      : isWin === true
        ? '胜利'
        : isWin === false
          ? '失败'
          : '对局结束';
  const resultTone = skipped ? '' : isWin === true ? 'is-win' : isWin === false ? 'is-loss' : '';

  const turns = qaTurns ?? [];
  const qaAtLimit = turns.length >= MAX_DEBRIEF_QA_TURNS;

  const handleQaSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const q = qaInput.trim();
    if (!q || qaBusy || qaAtLimit || !onAskFollowUp) return;
    setQaInput('');
    void onAskFollowUp(q);
  };

  const copySummaryText = useMemo(() => {
    if (!debrief) return '';
    const head = `**${resultWord} · ${champZh || '对局'} (${clock(duration)})** — ${debrief.verdict}`;
    const momentLines = moments.map(
      (m) => `- \`${m.timeLabel || clock(m.gameTimeSec)}\` ${m.whatHappened} → ${m.betterPlay}`,
    );
    const habitLine = debrief.nextGameHabit?.trim() ? `> 下局只改一件事：${debrief.nextGameHabit.trim()}` : '';
    return [head, ...momentLines, habitLine].filter(Boolean).join('\n');
  }, [debrief, resultWord, champZh, duration, moments]);

  const handleCopyDebrief = async () => {
    if (!copySummaryText) return;
    try {
      await navigator.clipboard.writeText(copySummaryText);
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1500);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  };

  return (
    <section className="co-debrief" aria-label="赛后复盘">
      {/* 1 · Result */}
      <div className="co-result">
        {(champ?.iconUrl || champZh) && <Portrait src={champ?.iconUrl} name={champZh} size={38} />}
        <div className="co-result-text">
          <span className={`co-result-word num ${resultTone}`}>
            {resultWord}
          </span>
          <span className="co-result-sub">
            {champZh && <span>{champZh}</span>}
            {durationSec > 0 || debrief?.durationSec ? <span className="num">{clock(duration)}</span> : null}
          </span>
        </div>
        {debrief && (
          <div className="co-result-actions">
            {copySummaryText && (
              <button
                type="button"
                className="link co-result-act"
                onClick={() => void handleCopyDebrief()}
                title="复制复盘摘要（适配 Discord）"
              >
                {copied ? <Check size={11} /> : <Copy size={11} />}
                {copied ? '已复制' : '复制复盘'}
              </button>
            )}
            {onSpeak && speakText && (
              <button type="button" className="link co-result-act" onClick={() => onSpeak(speakText)} title="朗读复盘">
                <Volume2 size={11} />
                朗读
              </button>
            )}
          </div>
        )}
      </div>

      {/* 2 · Hairline timeline */}
      {status !== 'skipped' && (durationSec > 0 || debrief) && (
        <div className="co-tl" role="group" aria-label="对局时间线">
          <div className="co-tl-track">
            <span className="co-tl-line" />
            {deaths.map((t, i) => (
              <span key={`d${i}`} className="co-tl-death" style={{ left: pct(t) }} title={`阵亡 ${clock(t)}`} />
            ))}
            {moments.map((m, i) => (
              <button
                key={`m${i}`}
                type="button"
                className={`co-tl-dot ${active === i ? 'is-active' : ''} ${pinned === i ? 'is-pinned' : ''}`}
                onClick={() => togglePin(i)}
                aria-pressed={pinned === i}
                style={{ left: pct(m.gameTimeSec) }}
                onMouseEnter={() => setActive(i)}
                onMouseLeave={() => setActive(null)}
                onFocus={() => setActive(i)}
                onBlur={() => setActive(null)}
                title={`${m.timeLabel || clock(m.gameTimeSec)} · ${m.whatHappened}`}
                aria-label={`关键时刻 ${m.timeLabel || clock(m.gameTimeSec)}`}
              />
            ))}
          </div>
          <div className="co-tl-ends num">
            <span>0:00</span>
            <span>{clock(duration)}</span>
          </div>
        </div>
      )}

      {/* 3 · Verdict + moments */}
      {running && (
        <>
          <span className="qhead-run">
            <Loader2 size={11} className="spin" />
            教练复盘中
            <span className="num">{Math.floor(elapsed / 1000)}s</span>
            <span className="co-tag">约 40 秒</span>
          </span>
          <div className="co-moments" aria-hidden>
            {[0.82, 0.68, 0.74].map((w, i) => (
              <div key={i} className="co-moment co-moment--skel">
                <span className="co-skel co-skel--chip" />
                <span className="co-skel" style={{ width: `${w * 100}%` }} />
              </div>
            ))}
          </div>
        </>
      )}

      {status === 'skipped' && <div className="co-quiet">{skippedReason || '对局不足 5 分钟 · 不做复盘'}</div>}

      {status === 'error' && !debrief && (
        <div className="co-quiet">
          <span className="qhead-err" title={error}>
            复盘失败
          </span>
        </div>
      )}

      {status === 'idle' && !debrief && <div className="co-quiet">对局结束后，教练会找出决定胜负的时刻</div>}

      {debrief && (
        <>
          <p className="co-verdict">{debrief.verdict}</p>
          {moments.length > 0 && (
            <ol className="co-moments">
              {moments.map((m, i) => (
                <li
                  key={i}
                  ref={(el) => {
                    rowRefs.current[i] = el;
                  }}
                  tabIndex={0}
                  onClick={() => togglePin(i)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      togglePin(i);
                    }
                  }}
                  className={`co-moment ${active === i ? 'is-active' : ''} ${pinned === i ? 'is-pinned' : ''}`}
                  onMouseEnter={() => setActive(i)}
                  onMouseLeave={() => setActive(null)}
                >
                  <span className="co-moment-time num">{m.timeLabel || clock(m.gameTimeSec)}</span>
                  <div className="co-moment-body">
                    <p className="co-moment-what">{m.whatHappened}</p>
                    <p className="co-moment-better">
                      <span aria-hidden>→ </span>
                      {m.betterPlay}
                    </p>
                    {m.adherenceNote && <p className="co-moment-note">{m.adherenceNote}</p>}
                  </div>
                </li>
              ))}
            </ol>
          )}
        </>
      )}

      {/* 4 · One habit */}
      {debrief?.nextGameHabit?.trim() && (
        <div className="co-habit co-habit--foot">
          <span className="co-habit-k">下局只改一件事</span>
          <span className="co-habit-v">{debrief.nextGameHabit}</span>
        </div>
      )}

      {/* 5 · Post-game follow-up Q&A (strictly post-game, max 3 turns) */}
      {status === 'done' && debrief && onAskFollowUp && (
        <div className="co-qa" aria-label="赛后追问">
          {turns.length > 0 && (
            <div className="co-qa-list">
              {turns.map((t) => (
                <div key={t.id} className="co-qa-item">
                  <div className="co-qa-q">
                    <span className="co-qa-qk">问</span>
                    <span>{t.question}</span>
                  </div>
                  <div className="co-qa-a">
                    <p className="co-qa-at">{t.answer}</p>
                    {onSpeak && t.answer.trim() && (
                      <button
                        type="button"
                        className="co-qa-speak"
                        onClick={() => onSpeak(t.answer)}
                        title="朗读回答"
                        aria-label="朗读回答"
                      >
                        <Volume2 size={11} />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {qaError && <div className="co-qa-err">{qaError}</div>}

          {qaAtLimit ? (
            <div className="co-qa-cap">本局追问已达 {MAX_DEBRIEF_QA_TURNS} 次上限</div>
          ) : (
            <form className="co-qa-bar" onSubmit={handleQaSubmit}>
              <input
                type="text"
                className="co-qa-input"
                value={qaInput}
                onChange={(e) => setQaInput(e.target.value)}
                placeholder="追问这局…（例如：14分小龙团怎么站位）"
                disabled={qaBusy}
                maxLength={160}
                aria-label="追问这局"
              />
              {turns.length > 0 && (
                <span className="co-qa-count num">
                  {turns.length}/{MAX_DEBRIEF_QA_TURNS}
                </span>
              )}
              <button
                type="submit"
                className="co-qa-send"
                disabled={qaBusy || !qaInput.trim()}
                title={qaBusy ? '教练思考中…' : '发送追问'}
                aria-label={qaBusy ? '教练思考中' : '发送追问'}
              >
                {qaBusy ? <Loader2 size={12} className="spin" /> : <ArrowUp size={13} />}
              </button>
            </form>
          )}
        </div>
      )}

      {debrief && (
        <div className="co-meta num" title={debrief.model}>
          {debrief.model}
          {debrief.elapsedMs > 0 ? ` · ${(debrief.elapsedMs / 1000).toFixed(0)}s` : ''}
        </div>
      )}
    </section>
  );
}

export default DebriefView;
