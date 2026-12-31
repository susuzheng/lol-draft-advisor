import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Search, X } from 'lucide-react';
import {
  DraftSlot,
  DraftState,
  PatchChampionInfo,
  PatchSnapshot,
  QuantAnalysisResult,
  ROLE_LABELS_ZH,
  Role,
  TurnState,
} from '../../shared/types';
import { formatSupportStyleZh, getChampTags, searchChampions } from '../../shared/championTags';
import { Portrait } from './Portrait';

interface DraftBannerProps {
  draft: DraftState;
  patch: PatchSnapshot;
  quant: QuantAnalysisResult;
  /** Extra (e.g. AI) warnings — only surfaced in the whisper tooltip / fallback. */
  extraWarnings?: string[];
  onCycleEnemyRole: (cellId: number) => void;
  /** Pin a champion onto the left partner slot (role = quant.primaryPartnerRole); undefined clears. */
  onOverridePartner: (champId: number | undefined) => void;
  /** ARAM / Mayhem: add a champion to the reroll bench (tiny `+` on the bench strip). */
  onAddBench?: (champId: number) => void;
  onRemoveBench?: (champId: number) => void;
  /** Simulator: every bench portrait shows `×` on hover. */
  benchEditable?: boolean;
  /** Live: manually added bench champions (removable even though the rest come from the client). */
  manualBenchIds?: number[];
}

type PickerKind = 'partner' | 'bench';

/** Arena whisper: compress the engine's partner sentences into one quiet cue. */
const ARENA_WHISPER_RULES: Array<[RegExp, string]> = [
  [/软辅/, '搭档软辅 · 补大核'],
  [/纯坦/, '搭档纯坦 · 补C位'],
  [/偏AD/, '搭档偏AD · 补AP/混伤'],
  [/偏AP/, '搭档偏AP · 补AD/混伤'],
  [/尚未|未亮/, '搭档未亮 · 按吃鸡排序'],
  [/保护|保排|peel/i, '搭档需保护'],
];

type PhaseTone = 'active' | 'next' | 'idle' | 'done';

const TURN_META: Record<TurnState, { cue: string; full: string; tone: PhaseTone }> = {
  MY_PICK: { cue: '选人', full: '轮到你选人', tone: 'active' },
  MY_BAN: { cue: 'Ban', full: 'Ban 人阶段', tone: 'active' },
  NEXT_IS_ME: { cue: '将至', full: '即将轮到你', tone: 'next' },
  PLANNING: { cue: '预选', full: '预选阶段', tone: 'idle' },
  WAITING: { cue: '等待', full: '等待其他玩家', tone: 'idle' },
  LOCKED: { cue: '已锁', full: '已锁定英雄', tone: 'done' },
  FINALIZATION: { cue: '备战', full: '最终备战', tone: 'done' },
  IDLE: { cue: '待机', full: '待机中', tone: 'idle' },
};

const ROLE_ORDER: Record<Role, number> = { TOP: 0, JUNGLE: 1, MIDDLE: 2, BOTTOM: 3, UTILITY: 4 };

/** Default left-partner role per my role (used only when the engine leaves it null). */
const DEFAULT_PARTNER_ROLE: Record<Role, Role> = {
  TOP: 'JUNGLE',
  JUNGLE: 'MIDDLE',
  MIDDLE: 'JUNGLE',
  BOTTOM: 'UTILITY',
  UTILITY: 'BOTTOM',
};

/** Search placeholder hints tuned to the partner role (pinyin shorthand works for every role). */
const PARTNER_HINT: Record<Role, string> = {
  TOP: 'jj · ns · 中文 · English',
  JUNGLE: 'ms · hz · 中文 · English',
  MIDDLE: 'al · ys · 中文 · English',
  BOTTOM: 'jks · nj · 中文 · English',
  UTILITY: 'll · tt · nm · 中文 · English',
};

/** Map verbose comp warnings to 2–4 char whisper tokens. */
const WHISPER_RULES: Array<[RegExp, string]> = [
  [/全\s*AD/, '缺 AP'],
  [/全\s*AP/, '缺 AD'],
  [/突进/, '高突进'],
  [/较肉|坦度/, '偏肉'],
  [/净化/, '带净化'],
  [/钩/, '防钩'],
  [/对位略劣|对位.*劣势/, '对位劣势'],
];

function useCountdownSeconds(draft: DraftState): number | null {
  const [now, setNow] = useState(() => Date.now());
  const isAramDraft = draft.gameMode === 'aram' || draft.gameMode === 'aram-mayhem';
  const inactive =
    draft.turnState === 'IDLE' || (!isAramDraft && draft.turnState === 'LOCKED') || draft.timeLeftMs <= 0;

  useEffect(() => {
    if (inactive) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [draft.updatedAt, draft.timeLeftMs, draft.turnState, inactive]);

  if (inactive) return null;
  const remaining = Math.max(0, draft.timeLeftMs - (now - draft.updatedAt));
  return Math.ceil(remaining / 1000);
}

interface EnemyFocus {
  slot: DraftSlot | null;
  role: Role;
}

export const DraftBanner: React.FC<DraftBannerProps> = ({
  draft,
  patch,
  quant,
  extraWarnings,
  onCycleEnemyRole,
  onOverridePartner,
  onAddBench,
  onRemoveBench,
  benchEditable = false,
  manualBenchIds,
}) => {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerKind, setPickerKind] = useState<PickerKind>('partner');
  const [searchQuery, setSearchQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const gameMode = quant.gameMode ?? draft.gameMode ?? 'sr-draft';
  const isSr = gameMode === 'sr-draft';
  const isArena = gameMode === 'arena';
  const isAram = gameMode === 'aram' || gameMode === 'aram-mayhem';
  const benchIds = useMemo(() => (draft.benchChampionIds ?? []).filter((id) => id > 0), [draft.benchChampionIds]);

  const openPicker = (kind: PickerKind) => {
    if (pickerOpen && pickerKind === kind) {
      setPickerOpen(false);
      return;
    }
    setPickerKind(kind);
    setPickerOpen(true);
  };

  const countdownSec = useCountdownSeconds(draft);
  const turnInfo = TURN_META[draft.turnState] ?? TURN_META.WAITING;

  const myRole: Role = quant.myRole ?? 'BOTTOM';
  const partnerRole: Role = quant.primaryPartnerRole ?? DEFAULT_PARTNER_ROLE[myRole];
  const partnerLabel = ROLE_LABELS_ZH[partnerRole];

  useEffect(() => {
    if (pickerOpen) {
      window.setTimeout(() => searchInputRef.current?.focus(), 20);
    } else {
      setSearchQuery('');
    }
  }, [pickerOpen]);

  // Role / mode switch invalidates an open picker
  useEffect(() => {
    setPickerOpen(false);
  }, [partnerRole, gameMode]);

  useEffect(() => {
    if (!pickerOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPickerOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pickerOpen]);

  // Partner-role-first list: patch role pool order, then play-rate share in that role.
  const partnerFirstList = useMemo(() => {
    const all = Object.values(patch.champions);
    const pool =
      patch.roleChampionIds?.[partnerRole] ??
      (partnerRole === 'UTILITY'
        ? patch.supportChampionIds
        : partnerRole === 'BOTTOM'
          ? patch.botChampionIds
          : undefined) ??
      [];
    const poolIndex = new Map<number, number>();
    pool.forEach((id, i) => poolIndex.set(id, i));
    const rate = (c: PatchChampionInfo) => c.roleRates?.[partnerRole] ?? 0;
    return [...all].sort((a, b) => {
      const ai = poolIndex.get(a.id);
      const bi = poolIndex.get(b.id);
      if (ai !== undefined || bi !== undefined) {
        if (ai === undefined) return 1;
        if (bi === undefined) return -1;
        return ai - bi;
      }
      return rate(b) - rate(a) || a.enName.localeCompare(b.enName);
    });
  }, [patch, partnerRole]);

  // ARAM / Arena: mode-ranked list (aramStats / arenaStats rank first, then name).
  const modeList = useMemo(() => {
    if (isSr) return [] as PatchChampionInfo[];
    const rankOf = (c: PatchChampionInfo) => (isArena ? c.arenaStats?.rank : c.aramStats?.rank) ?? 999;
    return Object.values(patch.champions).sort((a, b) => rankOf(a) - rankOf(b) || a.enName.localeCompare(b.enName));
  }, [patch, isSr, isArena]);

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!isSr) {
      const taken = new Set<number>();
      if (pickerKind === 'bench') {
        for (const id of benchIds) taken.add(id);
        for (const s of draft.myTeam) if (s.effectiveChampionId > 0) taken.add(s.effectiveChampionId);
      }
      const pool = modeList.filter((c) => !taken.has(c.id));
      return (q ? searchChampions(searchQuery, pool, 15) : pool).slice(0, 15);
    }
    if (!q) return partnerFirstList.slice(0, 15);
    // searchChampions ranks by match quality; re-tier (stable) so exact hits lead, then partner-role champs.
    const pool = new Set(patch.roleChampionIds?.[partnerRole] ?? []);
    const inRole = (c: PatchChampionInfo) => pool.has(c.id) || (c.roleRates?.[partnerRole] ?? 0) >= 0.08;
    const isExact = (c: PatchChampionInfo) =>
      c.zhName.toLowerCase() === q ||
      c.enName.toLowerCase() === q ||
      c.key.toLowerCase() === q ||
      c.aliases.some((a) => a.toLowerCase() === q);
    const tier = (c: PatchChampionInfo) => (isExact(c) ? 0 : inRole(c) ? 1 : 2);
    return searchChampions(searchQuery, partnerFirstList, 48)
      .map((c, i) => ({ c, i, t: tier(c) }))
      .sort((a, b) => a.t - b.t || a.i - b.i)
      .slice(0, 15)
      .map((x) => x.c);
  }, [searchQuery, partnerFirstList, patch.roleChampionIds, partnerRole, isSr, pickerKind, benchIds, draft.myTeam, modeList]);

  // ---- Left: my primary partner ----
  const partnerSlot: DraftSlot | null =
    quant.primaryPartnerSlot ?? (myRole === 'BOTTOM' ? quant.allySupportSlot : null) ?? null;
  const partnerChamp: PatchChampionInfo | null =
    partnerSlot && partnerSlot.effectiveChampionId > 0 ? patch.champions[partnerSlot.effectiveChampionId] ?? null : null;
  const partnerStyle =
    partnerChamp && partnerRole === 'UTILITY' ? formatSupportStyleZh(getChampTags(partnerChamp).supportStyle) : '';

  // ---- Right: role-adaptive enemy focus ----
  const findEnemyByRole = (role: Role): DraftSlot | null =>
    quant.inferredEnemies.find((s) => s.effectiveChampionId > 0 && s.inferredRole === role) ?? null;

  const enemyFocus: EnemyFocus[] = useMemo(() => {
    const bot = quant.enemyBotSlot ?? findEnemyByRole('BOTTOM');
    const sup = quant.enemySupportSlot ?? findEnemyByRole('UTILITY');
    if (myRole === 'BOTTOM') {
      return [
        { slot: bot, role: 'BOTTOM' },
        { slot: sup, role: 'UTILITY' },
      ];
    }
    if (myRole === 'UTILITY') {
      return [
        { slot: sup, role: 'UTILITY' },
        { slot: bot, role: 'BOTTOM' },
      ];
    }
    return [{ slot: quant.enemyLaneSlot ?? findEnemyByRole(myRole), role: myRole }];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myRole, quant.enemyBotSlot, quant.enemySupportSlot, quant.enemyLaneSlot, quant.inferredEnemies]);

  const isDuoFocus = enemyFocus.length > 1;
  const focusSize = isDuoFocus ? 40 : 44;

  const otherEnemies = useMemo(() => {
    const excluded = new Set<number>();
    for (const f of enemyFocus) if (f.slot) excluded.add(f.slot.cellId);
    return quant.inferredEnemies
      .filter((s) => s.effectiveChampionId > 0 && !excluded.has(s.cellId))
      .sort((a, b) => {
        const ra = a.inferredRole ? ROLE_ORDER[a.inferredRole] : 9;
        const rb = b.inferredRole ? ROLE_ORDER[b.inferredRole] : 9;
        return ra - rb;
      });
  }, [quant.inferredEnemies, enemyFocus]);

  // One quiet whisper line: short tokens derived from critical comp warnings.
  const whisper = useMemo(() => {
    const tokens: string[] = [];
    for (const w of quant.compWarnings) {
      for (const [re, token] of WHISPER_RULES) {
        if (re.test(w) && !tokens.includes(token)) {
          tokens.push(token);
          break;
        }
      }
    }
    const all = [...new Set([...quant.compWarnings, ...(extraWarnings ?? [])])];
    if (all.length === 0) return null;
    const text = tokens.length > 0 ? tokens.slice(0, 3).join(' · ') : all[0];
    return { text, tooltip: all.join('\n') };
  }, [quant.compWarnings, extraWarnings]);

  const isActive = turnInfo.tone === 'active';
  const timerClass =
    countdownSec !== null && isActive && countdownSec <= 8 ? 'is-urgent' : isActive ? 'is-active' : '';

  // ARAM / Arena whisper: at most 2 short gap tokens (缺前排开团 · 缺持续AD / 搭档软辅 · 补大核).
  const modeWhisper = useMemo(() => {
    if (isSr) return null;
    const all = [...new Set([...quant.compWarnings, ...(extraWarnings ?? [])])];
    if (all.length === 0) return null;
    const tokens: string[] = [];
    for (const w of quant.compWarnings) {
      let token: string | undefined;
      if (isArena) token = ARENA_WHISPER_RULES.find(([re]) => re.test(w))?.[1];
      if (!token) token = w.split(/[，,；;（(]/)[0].trim();
      if (token && !tokens.includes(token)) tokens.push(token);
      if (tokens.length >= (isArena ? 1 : 2)) break;
    }
    return { text: tokens.length > 0 ? tokens.join(' · ') : all[0], tooltip: all.join('\n') };
  }, [isSr, isArena, quant.compWarnings, extraWarnings]);

  const allyState = !partnerChamp
    ? 'is-empty'
    : partnerSlot?.manualChampionOverride
      ? 'is-manual'
      : partnerSlot?.status === 'locked'
        ? 'is-locked'
        : 'is-intent';
  const allyStateText =
    allyState === 'is-manual' ? '手动指定' : allyState === 'is-locked' ? '已锁定' : allyState === 'is-intent' ? '预选' : '未选';

  const renderEnemy = ({ slot, role }: EnemyFocus, size: number) => {
    const fallbackRole = ROLE_LABELS_ZH[role];
    const key = `enemy-${role}`;
    const champ = slot && slot.effectiveChampionId > 0 ? patch.champions[slot.effectiveChampionId] : null;
    if (!slot || !champ) {
      return (
        <span key={key} className="mu mu--enemy is-empty" title={`敌方${fallbackRole} · 未亮出`}>
          <Portrait size={size} name="?" className="portrait--round" />
        </span>
      );
    }
    const roleText = slot.inferredRole ? ROLE_LABELS_ZH[slot.inferredRole] : fallbackRole;
    const conf = slot.roleConfidence ? ` ${Math.round(slot.roleConfidence * 100)}%` : '';
    const flags = [slot.isFlex ? '摇摆' : '', slot.manualRoleOverride ? '手动分路' : ''].filter(Boolean).join(' · ');
    return (
      <button
        key={key}
        type="button"
        className={`mu mu--enemy ${slot.manualRoleOverride ? 'is-manual' : ''}`}
        onClick={() => onCycleEnemyRole(slot.cellId)}
        title={`${champ.zhName} · ${champ.enName}\n${roleText}${conf}${flags ? ` · ${flags}` : ''}\n点击切换分路`}
      >
        <Portrait src={champ.iconUrl} name={champ.zhName} size={size} className="portrait--round" />
        {slot.isFlex && <span className="mu-flex" aria-hidden />}
      </button>
    );
  };

  const partnerTitle = `${
    partnerChamp
      ? `我方${partnerLabel} · ${partnerChamp.zhName}${partnerStyle ? ` · ${partnerStyle}` : ''} · ${allyStateText}\n`
      : `我方${partnerLabel} · 未选\n`
  }点击指定（拼音 / 中文 / English）`;

  const pickerTitle = pickerKind === 'bench' ? '添加备选' : isArena ? '竞技场搭档' : `我方${partnerLabel}`;
  const pickerHint = isSr ? PARTNER_HINT[partnerRole] : 'll · jks · 中文 · English';

  const pickerEl = pickerOpen && (
    <div className="picker">
      <div className="picker-head">
        <span className="picker-title">{pickerTitle}</span>
        <div className="picker-actions">
          {pickerKind === 'partner' && partnerSlot?.manualChampionOverride && (
            <button
              type="button"
              className="link"
              onClick={() => {
                onOverridePartner(undefined);
                setPickerOpen(false);
              }}
            >
              清除
            </button>
          )}
          <button type="button" className="icon-btn" onClick={() => setPickerOpen(false)} aria-label="关闭">
            <X size={13} />
          </button>
        </div>
      </div>

      <label className="search">
        <Search size={12} />
        <input
          ref={searchInputRef}
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder={pickerHint}
        />
        {searchQuery && (
          <button type="button" className="icon-btn" onClick={() => setSearchQuery('')} aria-label="清空">
            <X size={11} />
          </button>
        )}
      </label>

      {searchResults.length > 0 ? (
        <div className="picker-grid">
          {searchResults.map((c) => (
            <button
              key={c.id}
              type="button"
              className="picker-item"
              title={`${c.zhName} · ${c.enName}`}
              onClick={() => {
                if (pickerKind === 'bench') onAddBench?.(c.id);
                else onOverridePartner(c.id);
                setPickerOpen(false);
              }}
            >
              <Portrait src={c.iconUrl} name={c.zhName} size={22} />
              <span className="picker-item-text">
                <span className="picker-item-zh">{c.zhName}</span>
                <span className="picker-item-en">{c.enName}</span>
              </span>
            </button>
          ))}
        </div>
      ) : (
        <div className="picker-empty">无匹配</div>
      )}
    </div>
  );

  const centerEl = (tag: React.ReactNode, tagClass = '') => (
    <div className={`mu-center tone-${turnInfo.tone}`} title={turnInfo.full}>
      <span className={`mu-vs ${tagClass}`}>{tag}</span>
      {countdownSec !== null && (
        <span className={`mu-timer ${timerClass}`} aria-label={`剩余 ${countdownSec} 秒`}>
          <span className="num">{countdownSec}</span>
          <span className="mu-timer-unit">s</span>
        </span>
      )}
      <span className="mu-cue">
        <span className="mu-cue-dot" />
        {isAram && (draft.turnState === 'MY_PICK' || (draft.turnState === 'FINALIZATION' && benchIds.length > 0))
          ? '可换'
          : turnInfo.cue}
      </span>
    </div>
  );

  const modeWhisperEl = modeWhisper && (
    <div className="whisper" title={modeWhisper.tooltip}>
      {modeWhisper.text}
    </div>
  );

  // ---------------- ARAM / Mayhem ----------------
  if (isAram) {
    const mySlot = draft.myTeam.find((s) => s.cellId === draft.localPlayerCellId) ?? null;
    const myChampId = quant.currentChampionId ?? (mySlot && mySlot.effectiveChampionId > 0 ? mySlot.effectiveChampionId : 0);
    const myChamp = myChampId ? patch.champions[myChampId] ?? null : null;
    const mates = draft.myTeam.filter((s) => s.cellId !== draft.localPlayerCellId).slice(0, 4);
    const verdict = quant.swapVerdict;
    const swapTargetId = verdict?.action === 'swap' || verdict?.action === 'pick' ? verdict.targetChampionId : 0;
    const manualSet = new Set(manualBenchIds ?? []);
    const canAdd = Boolean(onAddBench) && benchIds.length < 10;
    const isMayhem = gameMode === 'aram-mayhem';

    return (
      <section className={`board board--aram ${isMayhem ? 'board--mayhem' : ''}`}>
        <div className="mu-row">
          <div className="mu-side mu-side--ally">
            <div className="mu-team">
              {mates.map((s) => {
                const c = s.effectiveChampionId > 0 ? patch.champions[s.effectiveChampionId] : null;
                return (
                  <span
                    key={s.cellId}
                    className={`mu mu--mate ${c ? '' : 'is-empty'}`}
                    title={c ? `队友 · ${c.zhName} · ${c.enName}` : '队友 · 未分配'}
                  >
                    <Portrait src={c?.iconUrl} name={c ? c.zhName : '?'} size={28} className="portrait--round" />
                  </span>
                );
              })}
            </div>
          </div>

          {centerEl(isMayhem ? '海克斯' : '乱斗', isMayhem ? 'mu-vs--mayhem' : 'mu-vs--cn')}

          <div className="mu-side mu-side--enemy">
            <span
              className={`mu mu--me ${myChamp ? '' : 'is-empty'} ${verdict?.action === 'keep' ? 'is-keep' : ''}`}
              title={`${myChamp ? `我的英雄 · ${myChamp.zhName} · ${myChamp.enName}` : '我的英雄 · 未分配'}${verdict ? `\n${verdict.summary}` : ''}`}
            >
              <Portrait src={myChamp?.iconUrl} name={myChamp ? myChamp.zhName : '我'} size={40} className="portrait--round" />
            </span>
          </div>
        </div>

        {(benchIds.length > 0 || canAdd) && (
          <div className="bench" aria-label="备选席">
            {benchIds.map((id) => {
              const c = patch.champions[id];
              if (!c) return null;
              const removable = Boolean(onRemoveBench) && (benchEditable || manualSet.has(id));
              return (
                <span
                  key={id}
                  className={`bench-item ${id === swapTargetId ? 'is-target' : ''} ${manualSet.has(id) ? 'is-manual' : ''}`}
                  title={`${c.zhName} · ${c.enName}${id === swapTargetId ? '\n建议换这个' : ''}${manualSet.has(id) ? '\n手动添加' : ''}`}
                >
                  <Portrait src={c.iconUrl} name={c.zhName} size={26} className="portrait--round" />
                  {removable && (
                    <button
                      type="button"
                      className="bench-x"
                      onClick={() => onRemoveBench?.(id)}
                      aria-label={`移出备选 ${c.zhName}`}
                    >
                      <X size={8} />
                    </button>
                  )}
                </span>
              );
            })}
            {canAdd && (
              <button
                type="button"
                className={`bench-add ${pickerOpen && pickerKind === 'bench' ? 'is-open' : ''}`}
                onClick={() => openPicker('bench')}
                title={benchIds.length === 0 ? '备选席为空 · 点击手动添加' : '手动添加备选英雄'}
                aria-label="添加备选"
              >
                <Plus size={11} />
              </button>
            )}
          </div>
        )}

        {modeWhisperEl}
        {pickerEl}
      </section>
    );
  }

  // ---------------- Arena 2v2 ----------------
  if (isArena) {
    const mySlot = draft.myTeam.find((s) => s.cellId === draft.localPlayerCellId) ?? null;
    const myChamp = mySlot && mySlot.effectiveChampionId > 0 ? patch.champions[mySlot.effectiveChampionId] ?? null : null;
    const meState = !myChamp ? 'is-empty' : mySlot?.status === 'locked' ? 'is-locked' : 'is-intent';
    const duoSlot = partnerSlot ?? draft.myTeam.find((s) => s.cellId !== draft.localPlayerCellId) ?? null;
    const duoChamp = duoSlot && duoSlot.effectiveChampionId > 0 ? patch.champions[duoSlot.effectiveChampionId] ?? null : null;
    const duoState = !duoChamp
      ? 'is-empty'
      : duoSlot?.manualChampionOverride
        ? 'is-manual'
        : duoSlot?.status === 'locked'
          ? 'is-locked'
          : 'is-intent';
    const duoStateText =
      duoState === 'is-manual' ? '手动指定' : duoState === 'is-locked' ? '已锁定' : duoState === 'is-intent' ? '预选' : '未选';
    const duoTitle = `搭档 · ${duoChamp ? `${duoChamp.zhName} · ` : ''}${duoStateText}\n点击指定（拼音 / 中文 / English）`;

    return (
      <section className="board board--arena">
        <div className="mu-row">
          <div className="mu-side mu-side--ally">
            <button
              type="button"
              className={`mu mu--ally ${duoState} ${pickerOpen && pickerKind === 'partner' ? 'is-picking' : ''}`}
              onClick={() => openPicker('partner')}
              title={duoTitle}
              aria-label={duoTitle}
            >
              <Portrait
                src={duoChamp?.iconUrl}
                name={duoChamp ? duoChamp.zhName : '+'}
                size={44}
                className="portrait--round"
              />
            </button>
          </div>

          {centerEl('+', 'mu-vs--duo')}

          <div className="mu-side mu-side--enemy">
            <span
              className={`mu mu--me ${meState}`}
              title={myChamp ? `我 · ${myChamp.zhName} · ${meState === 'is-locked' ? '已锁定' : '预选'}` : '我 · 未选'}
            >
              <Portrait src={myChamp?.iconUrl} name={myChamp ? myChamp.zhName : '我'} size={44} className="portrait--round" />
            </span>
          </div>
        </div>

        {modeWhisperEl}
        {pickerEl}
      </section>
    );
  }

  return (
    <section className={`board board--${myRole.toLowerCase()}`}>
      <div className="mu-row">
        <div className="mu-side mu-side--ally">
          <button
            type="button"
            className={`mu mu--ally ${allyState} ${pickerOpen ? 'is-picking' : ''}`}
            onClick={() => openPicker('partner')}
            title={partnerTitle}
            aria-label={partnerTitle}
          >
            <Portrait
              src={partnerChamp?.iconUrl}
              name={partnerChamp ? partnerChamp.zhName : '+'}
              size={40}
              className="portrait--round"
            />
          </button>
        </div>

        <div className={`mu-center tone-${turnInfo.tone}`} title={turnInfo.full}>
          <span className="mu-vs">VS</span>
          {countdownSec !== null && (
            <span className={`mu-timer ${timerClass}`} aria-label={`剩余 ${countdownSec} 秒`}>
              <span className="num">{countdownSec}</span>
              <span className="mu-timer-unit">s</span>
            </span>
          )}
          <span className="mu-cue">
            <span className="mu-cue-dot" />
            {turnInfo.cue}
          </span>
        </div>

        <div className="mu-side mu-side--enemy">
          <div className={`mu-pair ${isDuoFocus ? '' : 'mu-pair--solo'}`}>
            {enemyFocus.map((f) => renderEnemy(f, focusSize))}
          </div>
          {otherEnemies.length > 0 && (
            <div className="mu-others">
              {otherEnemies.map((slot) => {
                const champ = patch.champions[slot.effectiveChampionId];
                if (!champ) return null;
                const roleText = slot.inferredRole ? ROLE_LABELS_ZH[slot.inferredRole] : '未知';
                return (
                  <button
                    key={slot.cellId}
                    type="button"
                    className={`mu-other ${slot.manualRoleOverride ? 'is-manual' : ''}`}
                    onClick={() => onCycleEnemyRole(slot.cellId)}
                    title={`${champ.zhName} (${champ.enName}) · ${roleText}${slot.isFlex ? ' · 摇摆' : ''}${slot.manualRoleOverride ? ' · 手动' : ''}\n点击切换分路`}
                  >
                    <Portrait src={champ.iconUrl} name={champ.zhName} size={22} className="portrait--round" />
                    {slot.isFlex && <span className="mu-flex mu-flex--sm" aria-hidden />}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {whisper && (
        <div className="whisper" title={whisper.tooltip}>
          {whisper.text}
        </div>
      )}

      {/* Partner quick search (role-aware) */}
      {pickerEl}
    </section>
  );
};
