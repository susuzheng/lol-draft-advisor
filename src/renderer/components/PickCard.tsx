import React from 'react';
import { Ban } from 'lucide-react';
import {
  GameModeKind,
  LlmPickAdvice,
  QuantCandidate,
  ROLE_LABELS_ZH,
  ReasonPill,
  Role,
  StatDeltaDetail,
} from '../../shared/types';
import { formatLaneStyleZh } from '../../shared/championTags';
import { Portrait } from './Portrait';

interface PickCardProps {
  rank: number;
  candidate: QuantCandidate;
  llmAdvice?: LlmPickAdvice;
  expanded: boolean;
  onToggle: () => void;
  onExclude?: (champId: number) => void;
  /** Defaults to 'sr-draft' (unchanged 5-role card). */
  gameMode?: GameModeKind;
}

const POOL_SOURCE_TEXT: Record<NonNullable<QuantCandidate['poolSource']>, string> = {
  current: '当前',
  bench: '备选',
  open: '全池',
};

function pct(v: number | undefined, digits = 1): string {
  return typeof v === 'number' ? `${(v * 100).toFixed(digits)}%` : '—';
}

function signed(v: number): string {
  return v > 0 ? `+${v}` : `${v}`;
}

/** Arena backup-row phrase: "+2.1% 搭档" when the duo delta is meaningful, else "吃鸡 17.2%". */
function arenaPhrase(c: QuantCandidate): { text: string; tone: ReasonPill['tone'] } | null {
  const d = c.synergyStats?.smoothedDelta;
  if (typeof d === 'number' && Math.abs(d) >= 0.004) {
    return { text: `${formatDelta(d).text} 搭档`, tone: d > 0 ? 'good' : 'warn' };
  }
  if (typeof c.arenaFirstPlaceRate === 'number') {
    return { text: `吃鸡 ${pct(c.arenaFirstPlaceRate)}`, tone: 'info' };
  }
  return shortPhrase(c);
}

function formatDelta(d: number): { text: string; tone: 'pos' | 'neg' | 'nil' } {
  const pct = (d * 100).toFixed(1);
  if (d >= 0.004) return { text: `+${pct}%`, tone: 'pos' };
  if (d <= -0.004) return { text: `${pct}%`, tone: 'neg' };
  return { text: `${d >= 0 ? '+' : ''}${pct}%`, tone: 'nil' };
}

function formatGames(games: number): string {
  return games >= 1000 ? `${(games / 1000).toFixed(1)}k` : `${games}`;
}

function roleLabel(role?: Role | null): string | null {
  return role ? ROLE_LABELS_ZH[role] ?? null : null;
}

function deltaTooltip(prefix: string, stats: StatDeltaDetail | undefined, emptyText: string): string {
  if (!stats) return emptyText;
  return `${prefix} ${formatGames(stats.games)}局 · 实际 ${(stats.winRate * 100).toFixed(1)}% · 期望 ${(stats.expectedWinRate * 100).toFixed(1)}% · 平滑后 ${formatDelta(stats.smoothedDelta).text}`;
}

/** Strip sample-size parentheticals: "配露露 +2.6% (1.2k局)" -> "配露露 +2.6%". */
function cleanReason(text: string): string {
  return text.replace(/\s*[(（][^)）]*[)）]\s*/g, ' ').trim();
}

const TONE_ORDER: Record<ReasonPill['tone'], number> = { good: 0, info: 1, warn: 2, bad: 3 };

function topReasons(c: QuantCandidate, n: number): string[] {
  return [...c.reasons]
    .sort((a, b) => TONE_ORDER[a.tone] - TONE_ORDER[b.tone])
    .slice(0, n)
    .map((r) => cleanReason(r.text));
}

/** One short phrase for a backup row: "+2.6% 配露露" style when possible. */
function shortPhrase(c: QuantCandidate): { text: string; tone: ReasonPill['tone'] } | null {
  const sorted = [...c.reasons].sort((a, b) => TONE_ORDER[a.tone] - TONE_ORDER[b.tone]);
  const r = sorted[0];
  if (!r) return null;
  const cleaned = cleanReason(r.text);
  const m = cleaned.match(/^(.*?)\s*([+-]\d+(?:\.\d+)?%)$/);
  return { text: m ? `${m[2]} ${m[1]}` : cleaned, tone: r.tone };
}

/**
 * Single key accent: damage profile if not pure AD, else the non-Flash summoner.
 * Smite is implied for junglers, so it never counts as an accent (keeps 野 rows quiet).
 */
function keyAccent(c: QuantCandidate): string | null {
  if (c.damageType === 'AP') return 'AP';
  if (c.damageType === 'HYBRID') return '混伤';
  const spell = c.recommendedSpells.find((s) => !/闪现|flash|惩戒|smite/i.test(s));
  return spell ?? null;
}

const StatCell: React.FC<{ label: string; tip: string; value: string; tone?: string; sub?: string }> = ({
  label,
  tip,
  value,
  tone = 'nil',
  sub,
}) => (
  <div className="dstat" title={tip}>
    <span className="dstat-label">{label}</span>
    <span className={`dstat-value tone-${tone}`}>
      <span className="num">{value}</span>
      {sub && <span className="dstat-sub">{sub}</span>}
    </span>
  </div>
);

export const PickCard: React.FC<PickCardProps> = ({
  rank,
  candidate,
  llmAdvice,
  expanded,
  onToggle,
  onExclude,
  gameMode = 'sr-draft',
}) => {
  const isHero = rank === 1;
  const isAram = gameMode === 'aram' || gameMode === 'aram-mayhem';
  const isArena = gameMode === 'arena';
  const isSr = !isAram && !isArena;
  // Non-SR modes: damage profile only (snowball / ghost spells add noise there).
  const accent = isSr
    ? keyAccent(candidate)
    : candidate.damageType === 'AP'
      ? 'AP'
      : candidate.damageType === 'HYBRID'
        ? '混伤'
        : null;
  const takeaway = llmAdvice?.lanePlan?.trim() || topReasons(candidate, 2).join(' · ');
  const phrase = llmAdvice?.badge
    ? { text: llmAdvice.badge, tone: 'info' as const }
    : isArena
      ? arenaPhrase(candidate)
      : shortPhrase(candidate);
  // Tiny pool marker (ARAM / Mayhem only): 当前 / 备选 — plain text, no boxes.
  const srcMark =
    isAram && (candidate.poolSource === 'current' || candidate.poolSource === 'bench')
      ? POOL_SOURCE_TEXT[candidate.poolSource]
      : null;

  const synergyStats = candidate.synergyStats;
  const laneStats = candidate.vsLaneStats ?? candidate.vsAdcStats;
  const synergy = synergyStats ? formatDelta(synergyStats.smoothedDelta) : null;
  const vsLane = laneStats ? formatDelta(laneStats.smoothedDelta) : null;

  // Role-accurate labels: "配辅助 / 配打野 / 配下路" and "对敌上单 / 对敌下路…", graceful when unknown.
  const partnerLabel = roleLabel(candidate.synergyPartnerRole);
  const myLabel = roleLabel(candidate.role);
  const synergyKey = partnerLabel ? `配${partnerLabel}` : '配合';
  const laneKey = myLabel ? `对敌${myLabel}` : '对线';
  const synergyWho = candidate.synergyPartnerName ? `配${candidate.synergyPartnerName}` : synergyKey;
  const laneWho = candidate.vsLaneOppName ? `对${candidate.vsLaneOppName}` : laneKey;
  const trend =
    candidate.rankDelta >= 2 ? `↑${candidate.rankDelta}` : candidate.rankDelta <= -2 ? `↓${Math.abs(candidate.rankDelta)}` : undefined;

  const breakdown: Array<[string, number]> = isAram
    ? [
        ['乱斗', candidate.breakdown.meta],
        ['补位', candidate.breakdown.comp],
        [gameMode === 'aram-mayhem' ? '海克斯' : '泛用', candidate.breakdown.blind],
      ]
    : isArena
      ? [
          ['强度', candidate.breakdown.meta],
          ['搭档', candidate.breakdown.synergy],
          ['互补', candidate.breakdown.comp],
        ]
      : [
          ['版本', candidate.breakdown.meta],
          ['配合', candidate.breakdown.synergy],
          ['对线', candidate.breakdown.lane],
          ['阵容', candidate.breakdown.comp],
          ['盲选', candidate.breakdown.blind],
        ];

  const arenaDelta = isArena && synergyStats ? formatDelta(synergyStats.smoothedDelta) : null;
  const fill = candidate.compFillScore;
  const noteKeys = isSr ? ['对线', '团战', '技能'] : ['玩法', '团战', '技能'];

  return (
    <article className={`pick ${isHero ? 'pick--hero' : 'pick--row'} ${expanded ? 'is-open' : ''}`}>
      <button type="button" className="pick-main" onClick={onToggle} aria-expanded={expanded}>
        {!isHero && <span className="pick-rank num">{rank}</span>}
        <Portrait src={candidate.iconUrl} name={candidate.zhName} size={isHero ? 56 : 36} />
        <span className="pick-id">
          <span className="pick-name-row">
            <span className="pick-name">{candidate.zhName}</span>
            {srcMark && (
              <span className={`pick-src ${candidate.poolSource === 'current' ? 'is-current' : ''}`}>{srcMark}</span>
            )}
            {accent && <span className="pick-accent">{accent}</span>}
          </span>
          {isHero
            ? takeaway && <span className="pick-take">{takeaway}</span>
            : phrase && <span className={`pick-phrase tone-${phrase.tone}`}>{phrase.text}</span>}
        </span>
        <span className="pick-score num">{candidate.score.toFixed(1)}</span>
      </button>

      <div className="pick-detail-wrap" aria-hidden={!expanded}>
        <div className="pick-detail-inner">
          <div className="pick-detail">
            <div className="pd-meta">
              <span>{candidate.enName}</span>
              <span>{formatLaneStyleZh(candidate.laneStyle)}</span>
              <span>{isAram ? `乱斗 T${candidate.tier}` : isArena ? `斗魂 T${candidate.tier}` : `T${candidate.tier}`}</span>
              {candidate.recommendedSpells.length > 0 && <span>{candidate.recommendedSpells.join(' + ')}</span>}
              {llmAdvice?.badge && isHero && <span className="pd-badge">{llmAdvice.badge}</span>}
            </div>

            {isAram && (
              <div className="dstats">
                <StatCell
                  label="乱斗 WR"
                  tip={`乱斗排名 #${candidate.rank} · 选用率 ${pct(candidate.patchPickRate)}`}
                  value={pct(candidate.patchWinRate)}
                  sub={trend}
                />
                <StatCell
                  label="补位分"
                  tip="补齐队伍缺口（前排 / 开团 / 持续AD / AP / 清线 / 保排）的得分，叠脆皮或纯坦会扣分"
                  value={typeof fill === 'number' ? signed(fill) : '—'}
                  tone={typeof fill === 'number' ? (fill > 0 ? 'pos' : fill < 0 ? 'neg' : 'nil') : 'nil'}
                />
                <StatCell
                  label="来源"
                  tip="当前 = 你正在用的英雄 · 备选 = 备选席可换 · 全池 = 无备选时的参考"
                  value={candidate.poolSource ? POOL_SOURCE_TEXT[candidate.poolSource] : '—'}
                />
              </div>
            )}

            {isArena && (
              <div className="dstats">
                <StatCell
                  label="前四率"
                  tip={`斗魂排名 #${candidate.rank} · 选用率 ${pct(candidate.patchPickRate)}`}
                  value={pct(candidate.patchWinRate)}
                />
                <StatCell
                  label="吃鸡 / 均名"
                  tip="第一名概率 · 平均名次（越低越好，8 队制）"
                  value={pct(candidate.arenaFirstPlaceRate)}
                  sub={typeof candidate.arenaAvgPlace === 'number' ? `/ ${candidate.arenaAvgPlace.toFixed(2)}` : undefined}
                />
                <StatCell
                  label="搭档 delta"
                  tip={deltaTooltip(
                    candidate.synergyPartnerName ? `搭${candidate.synergyPartnerName}` : '搭档',
                    synergyStats,
                    candidate.synergyPartnerName ? '暂无双人样本，按定位互补估算' : '搭档未亮英雄',
                  )}
                  value={arenaDelta ? arenaDelta.text : '—'}
                  tone={arenaDelta?.tone}
                  sub={synergyStats ? `${formatGames(synergyStats.games)}局` : undefined}
                />
              </div>
            )}

            {isSr && (
            <div className="dstats">
              <StatCell
                label="版本 WR"
                tip={`版本排名 #${candidate.rank} · 选用率 ${(candidate.patchPickRate * 100).toFixed(1)}%`}
                value={`${(candidate.patchWinRate * 100).toFixed(1)}%`}
                sub={trend}
              />
              <StatCell
                label={`${synergyKey} delta`}
                tip={deltaTooltip(synergyWho, synergyStats, partnerLabel ? `暂无${synergyKey}双人样本` : '暂无配合样本数据')}
                value={synergy ? synergy.text : '—'}
                tone={synergy?.tone}
                sub={synergyStats ? `${formatGames(synergyStats.games)}局` : undefined}
              />
              <StatCell
                label={`${laneKey} delta`}
                tip={deltaTooltip(laneWho, laneStats, '盲选或暂无对位样本')}
                value={vsLane ? vsLane.text : '—'}
                tone={vsLane?.tone}
                sub={laneStats ? `${formatGames(laneStats.games)}局` : undefined}
              />
            </div>
            )}

            {llmAdvice ? (
              <div className="pd-notes">
                <p>
                  <span className="pd-k">{noteKeys[0]}</span>
                  {llmAdvice.lanePlan}
                </p>
                <p>
                  <span className="pd-k">{noteKeys[1]}</span>
                  {llmAdvice.teamfightNote}
                </p>
                <p>
                  <span className="pd-k">{noteKeys[2]}</span>
                  {llmAdvice.summonerTip}
                </p>
                {llmAdvice.riskNote && (
                  <p className="is-risk">
                    <span className="pd-k">风险</span>
                    {llmAdvice.riskNote}
                  </p>
                )}
              </div>
            ) : (
              candidate.reasons.length > 0 && (
                <div className="pd-reasons">
                  {candidate.reasons.map((r, i) => (
                    <span key={`${candidate.championId}-r-${i}`} className={`pd-reason tone-${r.tone}`}>
                      {cleanReason(r.text)}
                    </span>
                  ))}
                </div>
              )
            )}

            <div className={`bd-grid ${isSr ? '' : 'bd-grid--3'}`}>
              {breakdown.map(([label, val]) => {
                const width = Math.min(50, Math.abs(val) / 2);
                return (
                  <div key={label} className="bd">
                    <div className="bd-top">
                      <span className="bd-label">{label}</span>
                      <span className={`bd-val ${val > 0 ? 'tone-pos' : val < 0 ? 'tone-neg' : ''}`}>
                        {val > 0 ? `+${val}` : val}
                      </span>
                    </div>
                    <div className="bd-track">
                      {val !== 0 && (
                        <span className={`bd-fill ${val > 0 ? 'bd-fill--pos' : 'bd-fill--neg'}`} style={{ width: `${width}%` }} />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="pd-foot">
              <span>
                选用率 <strong>{(candidate.patchPickRate * 100).toFixed(1)}%</strong>
              </span>
              {onExclude && (
                <button
                  type="button"
                  className="link"
                  tabIndex={expanded ? 0 : -1}
                  onClick={(e) => {
                    e.stopPropagation();
                    onExclude(candidate.championId);
                  }}
                >
                  <Ban size={10} />
                  不玩排除
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </article>
  );
};
