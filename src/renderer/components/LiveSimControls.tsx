import React, { useState } from 'react';
import type { CoachStatusState, LiveSimAction } from '../../shared/coachTypes';
import type { GameModeKind } from '../../shared/types';
import '../coach.css';

export interface LiveSimControlsProps {
  coachState: CoachStatusState;
  onAction: (action: LiveSimAction) => void;
}

const MODES: Array<{ id: GameModeKind; ch: string; label: string }> = [
  { id: 'sr-draft', ch: '峡', label: '峡谷征召' },
  { id: 'aram', ch: '乱', label: '极地大乱斗' },
  { id: 'aram-mayhem', ch: '海', label: '海克斯大乱斗' },
  { id: 'arena', ch: '斗', label: '斗魂竞技场' },
];

const SWINGS: Array<{ kind: 'baron' | 'gold-flip' | 'soul-point'; label: string }> = [
  { kind: 'baron', label: '大龙' },
  { kind: 'gold-flip', label: '经济翻转' },
  { kind: 'soul-point', label: '龙魂点' },
];

const PHASE_ZH: Record<CoachStatusState['phase'], string> = {
  standby: '待机',
  draft: '选人',
  plan: '计划',
  live: '对局',
  debrief: '复盘',
};

/**
 * Whisper-quiet mock-match strip (Simulator mode). Every button drives the REAL
 * detector → orchestrator → LLM → TTS → pill path in main via `coachSimAction`.
 */
export function LiveSimControls({ coachState, onAction }: LiveSimControlsProps) {
  const [mode, setMode] = useState<GameModeKind>(coachState.gameMode ?? 'sr-draft');
  const [swingIdx, setSwingIdx] = useState(0);
  const [nextWin, setNextWin] = useState(true);

  const inGame = coachState.simActive;
  const isArena = mode === 'arena';
  const canAugment = mode === 'aram-mayhem' || mode === 'arena';
  const swing = SWINGS[swingIdx % SWINGS.length];
  const busy = coachState.liveBusy || coachState.gamePlanStatus === 'running' || coachState.debriefStatus === 'running';

  const act = (a: LiveSimAction) => onAction(a);

  const btn = (
    label: string,
    onClick: () => void,
    opts: { title?: string; dim?: boolean; brass?: boolean; hidden?: boolean } = {},
  ) =>
    opts.hidden ? null : (
      <button
        type="button"
        className={`link ${opts.brass ? 'link--brass' : ''} ${opts.dim ? 'co-sim-dim' : ''}`}
        onClick={onClick}
        title={opts.title}
      >
        {label}
      </button>
    );

  return (
    <section className="co-sim" aria-label="对局演练">
      <div className="co-sim-head">
        <span className="co-cap">对局演练</span>
        <div className="co-sim-modes" role="radiogroup" aria-label="演练模式">
          {MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              role="radio"
              aria-checked={mode === m.id}
              className={`co-sim-mode ${mode === m.id ? 'is-active' : ''}`}
              onClick={() => setMode(m.id)}
              title={m.label}
            >
              {m.ch}
            </button>
          ))}
        </div>
        <span className="co-sim-state">
          <span className={`co-air ${inGame ? 'is-on' : ''}`} aria-hidden />
          {PHASE_ZH[coachState.phase]}
          {busy && <span className="co-sim-busy">· 思考中</span>}
        </span>
      </div>

      {!inGame && (
        <div className="co-sim-row">
          {btn('开局计划', () => act({ type: 'start-plan', mode }), {
            brass: true,
            title: 'K1 · 锁定阵容 → 生成并播报开局计划，同时开始模拟对局',
          })}
          <span className="co-sim-spacer" />
          {btn('重置', () => act({ type: 'reset' }), { title: '清空模拟对局' })}
        </div>
      )}

      {inGame && (
      <div className="co-sim-row">
        {btn('开局计划', () => act({ type: 'start-plan', mode }), {
          brass: !inGame,
          title: 'K1 · 锁定阵容 → 生成并播报开局计划，同时开始模拟对局',
        })}
        {btn('阵亡复盘', () => act({ type: 'death', gold: 1350, respawnSec: 18 }), {
          dim: !inGame,
          hidden: isArena,
          title: 'K2 · 模拟阵亡（1350 金，18 秒复活）',
        })}
        {btn(
          `转折·${swing.label}`,
          () => {
            act({ type: 'swing', kind: swing.kind });
            setSwingIdx((i) => i + 1);
          },
          { dim: !inGame, hidden: isArena, title: 'K4 · 模拟关键转折（点击后轮换下一种）' },
        )}
        {btn('海斗强化', () => act({ type: 'augment' }), {
          dim: !inGame,
          hidden: !canAugment,
          title: 'K6 · 注入 3 张强化卡（模拟 OCR）→ 选左/中/右',
        })}
        {btn('问教练', () => act({ type: 'ask-now' }), { dim: !inGame, title: 'K5 · 模拟按下 F6' })}
      </div>
      )}

      {inGame && (
      <div className="co-sim-row">
        {btn(`赛后复盘·${nextWin ? '胜' : '负'}`, () => act({ type: 'end-game', win: nextWin }), {
          dim: !inGame,
          title: 'K7 · 结束对局 → neon-xhigh 赛后复盘 + 记录下局习惯',
        })}
        <button
          type="button"
          className="co-sim-toggle"
          onClick={() => setNextWin((v) => !v)}
          title="切换模拟结果"
          aria-label="切换胜负"
        >
          胜/负
        </button>
        {btn('重开局', () => act({ type: 'end-game', remake: true, win: false }), {
          dim: !inGame,
          title: '不足 5 分钟的重开局 → 跳过复盘与习惯记录',
        })}
        <span className="co-sim-spacer" />
        {btn('重置', () => act({ type: 'reset' }), { title: '清空模拟对局' })}
      </div>
      )}
    </section>
  );
}

export default LiveSimControls;
