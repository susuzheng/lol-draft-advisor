import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, Loader2, Mic, ScanLine, Volume2, VolumeX } from 'lucide-react';
import type { CoachStatusState, CoachTone, LiveCoachUtterance } from '../../shared/coachTypes';
import { getHotkeyPresetConfig } from '../../shared/coachTypes';
import '../coach.css';

export interface LiveCoachViewProps {
  state: CoachStatusState;
  onAskNow: () => void;
  onScanAugments: () => void;
  onToggleMute: () => void;
  onSpeak?: (text: string) => void;
}

const MAX_LINES = 8;
const LINE_FADE = [1, 0.88, 0.78, 0.68, 0.6, 0.54, 0.48, 0.42];

const KIND_LABEL: Record<LiveCoachUtterance['kind'], string> = {
  DEATH_REVIEW: '阵亡',
  THREAT_ADAPT: '针对',
  SWING_CALL: '转折',
  ASK_NOW: '问答',
  AUGMENT_PICK: '强化',
};

function clock(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function toneClass(tone: CoachTone): string {
  return `is-${tone}`;
}

/**
 * Live coach view — designed for glanceability on a secondary monitor
 * (or when reopened mid-game): full game plan + brass habit + hero latest callout + timeline.
 */
export function LiveCoachView({
  state,
  onAskNow,
  onScanAugments,
  onToggleMute,
  onSpeak,
}: LiveCoachViewProps) {
  const [planOpen, setPlanOpen] = useState(true);
  const onAir = state.liveConnected || state.simActive;
  const showAugment = state.gameMode === 'aram-mayhem' || state.gameMode === 'arena';
  const laneLabel = !state.gameMode || state.gameMode === 'sr-draft' ? '对线' : '节奏';

  const plan = state.gamePlan;
  const planRows = useMemo(
    () =>
      plan
        ? [
            { k: '胜负手', v: plan.winCondition },
            { k: laneLabel, v: plan.lanePlan },
            { k: '当心', v: plan.watchOut, tone: 'warn' as const },
            ...(plan.buildDeviation?.trim()
              ? [{ k: '偏离', v: plan.buildDeviation.trim() }]
              : []),
          ].filter((r) => r.v && r.v.trim())
        : [],
    [plan, laneLabel],
  );
  const planSpeakText = plan
    ? plan.voiceScript?.trim() ||
      [plan.winCondition, plan.lanePlan, plan.watchOut, plan.buildDeviation].filter(Boolean).join('。')
    : '';
  const habit = plan?.habitReminder?.trim() || state.lastHabit?.habit?.trim() || '';
  const showPlanCard = Boolean(plan || state.gamePlanStatus === 'running' || habit);

  const lines = useMemo(
    () =>
      [...state.recentUtterances]
        .filter((u) => (u.pillPrimary || u.voiceText || '').trim())
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, MAX_LINES),
    [state.recentUtterances],
  );

  const hk = state.hotkeyStatus;
  const hkSet = getHotkeyPresetConfig(state.hotkeyPreset);
  const hotkeys: Array<{ key: string; label: string; ok: boolean; show: boolean }> = [
    { key: hkSet.shortLabels.askNow, label: '问教练', ok: hk.askNow, show: true },
    { key: hkSet.shortLabels.augmentScan, label: '强化', ok: hk.augmentScan, show: showAugment },
    { key: hkSet.shortLabels.muteToggle, label: '静音', ok: hk.muteToggle, show: true },
  ];

  return (
    <section className="co-live" aria-label="对局教练">
      <div className="co-head">
        <div className="co-head-left">
          <span className={`co-air ${onAir ? 'is-on' : ''}`} aria-hidden />
          <span className="co-cap">{onAir ? (state.simActive ? '演练中' : '对局中') : '等待对局数据'}</span>
          {onAir && <span className="co-clock num">{clock(state.liveGameTimeSec)}</span>}
          {state.liveBusy && (
            <span className="co-think" title="教练思考中">
              <Loader2 size={10} className="spin" />
            </span>
          )}
        </div>
        <div className="co-head-right">
          <button
            type="button"
            className={`co-icon ${state.muted ? 'is-muted' : ''}`}
            onClick={onToggleMute}
            title={
              state.muted
                ? `恢复教练语音 (${hkSet.shortLabels.muteToggle})`
                : `静音教练 (${hkSet.shortLabels.muteToggle})`
            }
            aria-pressed={state.muted}
          >
            {state.muted ? <VolumeX size={13} /> : <Volume2 size={13} />}
          </button>
          {showAugment && (
            <button
              type="button"
              className="link"
              onClick={onScanAugments}
              title={`识别屏幕上的 3 个强化并给出选择 (${hkSet.shortLabels.augmentScan})`}
            >
              <ScanLine size={11} />
              强化
            </button>
          )}
          <button
            type="button"
            className="link link--brass"
            onClick={onAskNow}
            title={`教练，现在怎么办？(${hkSet.shortLabels.askNow})`}
          >
            <Mic size={11} />
            问教练
          </button>
        </div>
      </div>

      {showPlanCard && (
        <div className="co-live-plan-card" aria-label="本局计划">
          <div className="co-live-plan-head">
            <span className="co-live-plan-title">
              {state.gamePlanStatus === 'running' && !plan ? (
                <>
                  <Loader2 size={10} className="spin" />
                  教练拟定计划…
                </>
              ) : (
                '本局计划'
              )}
            </span>
            <div className="co-live-plan-actions">
              {plan && onSpeak && planSpeakText && (
                <button
                  type="button"
                  className="link"
                  onClick={() => onSpeak(planSpeakText)}
                  title="朗读本局计划"
                >
                  <Volume2 size={10} />
                  朗读
                </button>
              )}
              {planRows.length > 0 && (
                <button
                  type="button"
                  className="link"
                  onClick={() => setPlanOpen((v) => !v)}
                  aria-expanded={planOpen}
                >
                  {planOpen ? <ChevronUp size={10} /> : <ChevronDown size={10} />}
                  {planOpen ? '收起' : '展开'}
                </button>
              )}
            </div>
          </div>

          {state.gamePlanStatus === 'running' && !plan && (
            <div className="co-live-plan-rows" aria-hidden>
              {[0.86, 0.72, 0.58].map((w, i) => (
                <div key={i} className="co-plan-row co-plan-row--skel">
                  <span className="co-plan-k co-skel co-skel--k" />
                  <span className="co-skel" style={{ width: `${w * 100}%` }} />
                </div>
              ))}
            </div>
          )}

          {planRows.length > 0 &&
            (planOpen ? (
              <div className="co-live-plan-rows">
                {planRows.map((r) => (
                  <div
                    key={r.k}
                    className={`co-live-plan-row ${r.tone ? `is-${r.tone}` : ''}`}
                  >
                    <span className="co-plan-k">{r.k}</span>
                    <span className="co-live-plan-text">{r.v}</span>
                  </div>
                ))}
              </div>
            ) : (
              plan?.winCondition?.trim() && (
                <div className="co-live-plan-preview" title={plan.winCondition}>
                  <span className="co-plan-k">胜负手</span>
                  <span className="co-live-plan-v">{plan.winCondition}</span>
                </div>
              )
            ))}

          {habit && (
            <div
              className="co-habit co-habit--compact"
              title={state.lastHabit?.championZh ? `来自上局 · ${state.lastHabit.championZh}` : undefined}
            >
              <span className="co-habit-k">本局只改</span>
              <span className="co-habit-v">{habit}</span>
            </div>
          )}
        </div>
      )}

      {lines.length > 0 ? (
        <ol className="co-feed">
          {lines.map((u, i) => {
            const isHero = i === 0;
            const replayText = (u.voiceText || u.pillPrimary || '').trim();
            return (
              <li
                key={u.id}
                className={`co-line ${isHero ? 'co-line--hero' : ''} ${toneClass(u.tone)} ${
                  u.isUserRequested ? 'is-asked' : ''
                } ${u.speak ? '' : 'is-silent'}`}
                style={{ opacity: LINE_FADE[i] ?? 0.36 }}
                title={u.voiceText && u.voiceText !== u.pillPrimary ? u.voiceText : undefined}
              >
                <span className="co-line-time num">{clock(u.gameTime)}</span>
                <span className="co-line-dot" aria-hidden />
                <span className="co-line-body">
                  <span className="co-line-main">{u.pillPrimary || u.voiceText}</span>
                  {u.pillSecondary && <span className="co-line-sub">{u.pillSecondary}</span>}
                </span>
                <span className="co-line-tail">
                  {isHero && onSpeak && replayText && (
                    <button
                      type="button"
                      className="co-line-speak"
                      onClick={() => onSpeak(replayText)}
                      title="重听这条提示"
                      aria-label="重听这条提示"
                    >
                      <Volume2 size={11} />
                    </button>
                  )}
                  <span className="co-line-kind">{u.speak ? KIND_LABEL[u.kind] : '静默'}</span>
                </span>
              </li>
            );
          })}
        </ol>
      ) : (
        <div className="co-quiet co-quiet--tall">
          教练在听
          <span>只在你阵亡、关键转折，或按 {hkSet.shortLabels.askNow} 时开口</span>
        </div>
      )}

      {state.hotkeysActive && (
        <div className="co-keys">
          {hotkeys
            .filter((h) => h.show)
            .map((h) => (
              <span
                key={h.key}
                className={`co-key ${h.ok ? '' : 'is-bad'}`}
                title={h.ok ? undefined : '热键被占用'}
              >
                <kbd>{h.key}</kbd>
                {h.label}
                {!h.ok && <em>被占用</em>}
              </span>
            ))}
        </div>
      )}
    </section>
  );
}

export default LiveCoachView;
