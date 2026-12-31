import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Plus, RotateCcw, Search, SlidersHorizontal, X } from 'lucide-react';
import { ALL_ROLES, DraftSlot, DraftState, GameModeKind, PatchSnapshot, ROLE_LABELS_ZH, Role, TurnState } from '../../shared/types';
import { searchChampions } from '../../shared/championTags';
import {
  ALL_MODES,
  MODE_FULL_LABEL,
  MODE_LABEL,
  ROLE_CHAR,
  createEmptyDraft,
  createEmptyModeDraft,
  draftModeOf,
  isAramMode,
  presetsForMode,
  simSeatRole,
} from '../simulatorPresets';
import { Portrait } from './Portrait';

interface SimulatorDrawerProps {
  draft: DraftState;
  patch: PatchSnapshot | null;
  isOpen: boolean;
  onToggle: () => void;
  onChangeDraft: (next: DraftState) => void;
  onSetSlotChampion: (team: 'ally' | 'enemy', cellId: number, champId: number, status?: 'intent' | 'locked') => void;
  onToggleSlotStatus: (team: 'ally' | 'enemy', cellId: number) => void;
  onAddBan: (champId: number) => void;
  onRemoveBan: (champId: number) => void;
  /** Move "me" to the seat of the given role (teammates are kept). */
  onSetMyRole: (role: Role) => void;
  /** ARAM / Mayhem reroll bench editing. */
  onAddBench: (champId: number) => void;
  onRemoveBench: (champId: number) => void;
}

type ActivePicker =
  | { kind: 'slot'; team: 'ally' | 'enemy'; cellId: number; label: string }
  | { kind: 'ban' }
  | { kind: 'bench' }
  | null;

const TURN_OPTIONS: Array<{ value: TurnState; label: string }> = [
  { value: 'PLANNING', label: '预选阶段 · PLANNING' },
  { value: 'MY_BAN', label: 'Ban人阶段 · MY_BAN' },
  { value: 'NEXT_IS_ME', label: '即将轮到你 · NEXT_IS_ME' },
  { value: 'MY_PICK', label: '轮到你选人 · MY_PICK' },
  { value: 'WAITING', label: '等待中 · WAITING' },
  { value: 'LOCKED', label: '已锁定 · LOCKED' },
];

const ARAM_TURN_OPTIONS: Array<{ value: TurnState; label: string }> = [
  { value: 'MY_PICK', label: '选择阶段 · 可换英雄' },
  { value: 'WAITING', label: '等待中 · WAITING' },
  { value: 'FINALIZATION', label: '最终备战 · FINALIZATION' },
];

/** Compact mode chip + tiny popover (峡谷 / 大乱斗 / 海克斯 / 竞技场). */
function ModeSelect({ mode, onSelect }: { mode: GameModeKind; onSelect: (m: GameModeKind) => void }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="smode-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`smode ${open ? 'is-open' : ''}`}
        onClick={() => setOpen((v) => !v)}
        title={`模拟模式 · ${MODE_FULL_LABEL[mode]}\n点击切换`}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        {MODE_LABEL[mode]}
        <ChevronDown size={9} />
      </button>
      {open && (
        <div className="rpop smode-pop" role="menu" aria-label="模拟模式">
          {ALL_MODES.map((m) => (
            <button
              key={m}
              type="button"
              role="menuitemradio"
              aria-checked={mode === m}
              className={`rpop-auto ${mode === m ? 'is-active smode-on' : ''}`}
              title={MODE_FULL_LABEL[m]}
              onClick={() => {
                onSelect(m);
                setOpen(false);
              }}
            >
              {MODE_LABEL[m]}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export const SimulatorDrawer: React.FC<SimulatorDrawerProps> = ({
  draft,
  patch,
  isOpen,
  onToggle,
  onChangeDraft,
  onSetSlotChampion,
  onToggleSlotStatus,
  onAddBan,
  onRemoveBan,
  onSetMyRole,
  onAddBench,
  onRemoveBench,
}) => {
  const mode = draftModeOf(draft);
  const isSr = mode === 'sr-draft';
  const isAram = isAramMode(mode);
  const isArena = mode === 'arena';
  const seatRole = simSeatRole(draft);
  const seatLabel = ROLE_LABELS_ZH[seatRole];
  const presets = useMemo(() => presetsForMode(mode), [mode]);
  const bench = draft.benchChampionIds ?? [];

  const [picker, setPicker] = useState<ActivePicker>(null);
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (picker) {
      window.setTimeout(() => inputRef.current?.focus(), 20);
    } else {
      setQuery('');
    }
  }, [picker]);

  useEffect(() => {
    if (!picker) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPicker(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [picker]);

  const allChamps = useMemo(() => (patch ? Object.values(patch.champions) : []), [patch]);
  const results = useMemo(() => {
    if (!patch) return [];
    if (!query.trim()) return allChamps.slice(0, 18);
    return searchChampions(query, allChamps, 18);
  }, [query, allChamps, patch]);

  const handleSelectMode = (next: GameModeKind) => {
    if (next === mode) return;
    const first = presetsForMode(next)[0];
    onChangeDraft(first ? first.build(patch, next) : createEmptyModeDraft(patch, next));
  };

  const handleReset = () => {
    onChangeDraft(isSr ? createEmptyDraft(patch, 'MY_PICK', seatRole) : createEmptyModeDraft(patch, mode));
  };

  const allyRowLabel = (slot: DraftSlot, idx: number): string => {
    if (isSr) return slot.assignedPosition ? ROLE_LABELS_ZH[slot.assignedPosition] : `我${slot.cellId + 1}`;
    if (isArena) return '搭档';
    return `队${idx}`;
  };

  const renderAllyRow = (slot: DraftSlot, idx: number) => {
    const isMe = slot.cellId === draft.localPlayerCellId;
    const champ = patch && slot.effectiveChampionId > 0 ? patch.champions[slot.effectiveChampionId] : null;
    const roleLabel = allyRowLabel(slot, idx);
    const meLabel = isSr ? `我的${roleLabel}` : isAram ? '我的当前英雄' : '我的英雄';
    return (
      <div key={slot.cellId} className={`sim-row ${isMe ? 'sim-row--me' : ''}`}>
        <span className="sim-role" title={isMe ? `我 · ${roleLabel}` : undefined}>
          {isMe ? '我' : roleLabel}
        </span>
        <button
          type="button"
          className="sim-pick"
          onClick={() =>
            setPicker({
              kind: 'slot',
              team: 'ally',
              cellId: slot.cellId,
              label: isMe ? meLabel : isSr ? `我方${roleLabel}` : isArena ? '搭档' : '队友',
            })
          }
        >
          {champ && <Portrait src={champ.iconUrl} name={champ.zhName} size={18} />}
          <span className={`sim-pick-name ${champ ? '' : 'sim-pick-name--empty'}`}>
            {champ ? champ.zhName : isMe ? meLabel : '空位'}
          </span>
        </button>
        {champ && (
          <>
            {!isAram && (
              <button
                type="button"
                className={`sim-status ${slot.status === 'locked' ? 'sim-status--locked' : ''}`}
                onClick={() => onToggleSlotStatus('ally', slot.cellId)}
                title="切换 预选 / 已锁"
              >
                {slot.status === 'locked' ? '锁' : '预'}
              </button>
            )}
            <button
              type="button"
              className="sim-clear"
              onClick={() => onSetSlotChampion('ally', slot.cellId, 0)}
              aria-label="清空"
            >
              <X size={10} />
            </button>
          </>
        )}
      </div>
    );
  };

  // Me first for ARAM / Arena so the column reads "我 · 队1–4" / "我 · 搭档".
  const allyRows = isSr
    ? draft.myTeam
    : [
        ...draft.myTeam.filter((s) => s.cellId === draft.localPlayerCellId),
        ...draft.myTeam.filter((s) => s.cellId !== draft.localPlayerCellId),
      ];

  const pickerTitle =
    picker?.kind === 'ban' ? '添加禁用英雄' : picker?.kind === 'bench' ? '添加备选席英雄' : picker ? `选择 ${picker.label}` : '';

  return (
    <section className="sim">
      <div className="sim-head">
        <button
          type="button"
          className={`sim-toggle ${isOpen ? 'is-on' : ''}`}
          onClick={onToggle}
          title={
            isOpen
              ? '收起编辑'
              : isSr
                ? `编辑位置 (${seatLabel}) / 10 人阵容 / Ban / 阶段`
                : isAram
                  ? '编辑队友 / 当前英雄 / 备选席'
                  : '编辑搭档 / 我的英雄 / Ban'
          }
        >
          <SlidersHorizontal size={12} />
          {isOpen ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
        </button>
        <ModeSelect mode={mode} onSelect={handleSelectMode} />
        <div className="sim-presets">
          {presets.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className="preset"
              title={preset.shortDesc}
              onClick={() => onChangeDraft(preset.build(patch, mode))}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      {isOpen && (
        <div className="sim-body">
          <div className="sim-controls">
            {isSr && (
              <div className="seg seg--role" role="radiogroup" aria-label="我的位置">
                {ALL_ROLES.map((r) => (
                  <button
                    key={r}
                    type="button"
                    role="radio"
                    aria-checked={seatRole === r}
                    className={`seg-btn ${seatRole === r ? 'is-active' : ''}`}
                    onClick={() => onSetMyRole(r)}
                    title={`我打${ROLE_LABELS_ZH[r]}`}
                  >
                    {ROLE_CHAR[r]}
                  </button>
                ))}
              </div>
            )}
            <select
              className="select"
              style={{ flex: 1, minWidth: 0 }}
              value={draft.turnState}
              onChange={(e) =>
                onChangeDraft({
                  ...draft,
                  turnState: e.target.value as TurnState,
                  timeLeftMs: isAram ? 52000 : isArena ? 30000 : 26000,
                  updatedAt: Date.now(),
                })
              }
            >
              {(isAram ? ARAM_TURN_OPTIONS : TURN_OPTIONS).map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <button type="button" className="link" onClick={handleReset}>
              <RotateCcw size={10} />
              清空
            </button>
          </div>

          <div className={`sim-teams ${isArena ? 'sim-teams--solo' : ''}`}>
            <div className="sim-col">
              <div className="sim-col-head">{isArena ? '双人组' : '我方'}</div>
              {allyRows.map((slot) => {
                const idx = draft.myTeam.filter((s) => s.cellId !== draft.localPlayerCellId).indexOf(slot) + 1;
                return renderAllyRow(slot, idx);
              })}
            </div>

            {isSr && (
              <div className="sim-col">
                <div className="sim-col-head sim-col-head--enemy">敌方</div>
                {draft.theirTeam.map((slot, idx) => {
                  const champ = patch && slot.effectiveChampionId > 0 ? patch.champions[slot.effectiveChampionId] : null;
                  return (
                    <div key={slot.cellId} className="sim-row">
                      <span className="sim-role">敌{idx + 1}</span>
                      <button
                        type="button"
                        className="sim-pick"
                        onClick={() =>
                          setPicker({ kind: 'slot', team: 'enemy', cellId: slot.cellId, label: `敌方第 ${idx + 1} 位` })
                        }
                      >
                        {champ && <Portrait src={champ.iconUrl} name={champ.zhName} size={18} />}
                        <span className={`sim-pick-name ${champ ? '' : 'sim-pick-name--empty'}`}>
                          {champ ? champ.zhName : '未亮出'}
                        </span>
                      </button>
                      {champ && (
                        <button
                          type="button"
                          className="sim-clear"
                          onClick={() => onSetSlotChampion('enemy', slot.cellId, 0)}
                          aria-label="清空"
                        >
                          <X size={10} />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {isAram && (
              <div className="sim-col">
                <div className="sim-col-head">
                  备选席 <span className="num">{bench.length}</span>
                </div>
                {bench.map((id) => {
                  const c = patch?.champions[id];
                  if (!c) return null;
                  return (
                    <div key={id} className="sim-row">
                      <span className="sim-pick">
                        <Portrait src={c.iconUrl} name={c.zhName} size={18} />
                        <span className="sim-pick-name">{c.zhName}</span>
                      </span>
                      <button
                        type="button"
                        className="sim-clear"
                        onClick={() => onRemoveBench(id)}
                        aria-label={`移出备选 ${c.zhName}`}
                      >
                        <X size={10} />
                      </button>
                    </div>
                  );
                })}
                {bench.length < 10 && (
                  <button type="button" className="link sim-bench-add" onClick={() => setPicker({ kind: 'bench' })}>
                    <Plus size={10} />
                    添加
                  </button>
                )}
              </div>
            )}
          </div>

          {!isAram && (
            <div className="sim-bans">
              <span className="cap">禁用</span>
              {draft.bans.map((id) => {
                const c = patch?.champions[id];
                if (!c) return null;
                return (
                  <span key={id} className="chip chip--ban">
                    <Portrait src={c.iconUrl} name={c.zhName} size={16} />
                    {c.zhName}
                    <button type="button" className="chip-x" onClick={() => onRemoveBan(id)} aria-label={`移除 ${c.zhName}`}>
                      <X size={9} />
                    </button>
                  </span>
                );
              })}
              <button type="button" className="link" onClick={() => setPicker({ kind: 'ban' })}>
                <Plus size={10} />
                添加
              </button>
            </div>
          )}
        </div>
      )}

      {picker && (
        <>
          <div className="scrim" onClick={() => setPicker(null)} />
          <div className="picker picker--floating">
            <div className="picker-head">
              <span className="picker-title">{pickerTitle}</span>
              <button type="button" className="icon-btn" onClick={() => setPicker(null)} aria-label="关闭">
                <X size={13} />
              </button>
            </div>

            <label className="search">
              <Search size={12} />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="中文 / English / 拼音简写…"
              />
            </label>

            {results.length > 0 ? (
              <div className="picker-grid">
                {results.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className="picker-item"
                    onClick={() => {
                      if (picker.kind === 'ban') {
                        onAddBan(c.id);
                      } else if (picker.kind === 'bench') {
                        onAddBench(c.id);
                      } else {
                        const isMeSlot = picker.team === 'ally' && picker.cellId === draft.localPlayerCellId;
                        // ARAM champions are assigned (locked); SR / Arena "me" starts as a hover.
                        const defaultStatus = isAram ? 'locked' : isMeSlot ? 'intent' : 'locked';
                        onSetSlotChampion(picker.team, picker.cellId, c.id, defaultStatus);
                      }
                      setPicker(null);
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
              <div className="picker-empty">{patch ? '未匹配到英雄' : '版本数据未加载'}</div>
            )}
          </div>
        </>
      )}
    </section>
  );
};
