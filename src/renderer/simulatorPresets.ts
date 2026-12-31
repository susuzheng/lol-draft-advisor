import { ALL_ROLES, DraftSlot, DraftState, GameModeKind, PatchSnapshot, Role, TurnState } from '../shared/types';

export interface SimulatorPreset {
  id: string;
  label: string;
  shortDesc: string;
  /** Seat role (SR presets only). */
  role?: Role;
  /** Modes this preset is offered under (ARAM presets serve both 大乱斗 and 海克斯). */
  modes: GameModeKind[];
  /** `mode` lets one ARAM preset be built as either 'aram' or 'aram-mayhem'. */
  build: (patch: PatchSnapshot | null, mode?: GameModeKind) => DraftState;
}

/** Short, quiet mode labels (titlebar chip + simulator selector). */
export const MODE_LABEL: Record<GameModeKind, string> = {
  'sr-draft': '峡谷',
  aram: '大乱斗',
  'aram-mayhem': '海克斯',
  arena: '竞技场',
};

export const MODE_FULL_LABEL: Record<GameModeKind, string> = {
  'sr-draft': '峡谷征召',
  aram: '极地大乱斗',
  'aram-mayhem': '海克斯大乱斗',
  arena: '斗魂竞技场',
};

export const ALL_MODES: GameModeKind[] = ['sr-draft', 'aram', 'aram-mayhem', 'arena'];

export function draftModeOf(draft: DraftState | null | undefined): GameModeKind {
  return draft?.gameMode ?? 'sr-draft';
}

export function isAramMode(mode: GameModeKind | undefined): mode is 'aram' | 'aram-mayhem' {
  return mode === 'aram' || mode === 'aram-mayhem';
}

/** Simulator seats are role-ordered: cellId 0..4 = TOP, JUNGLE, MIDDLE, BOTTOM, UTILITY. */
const ALLY_ROLES: Role[] = ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'];
export const DEFAULT_SIM_ROLE: Role = 'BOTTOM';
export const LOCAL_PLAYER_CELL_ID = ALLY_ROLES.indexOf(DEFAULT_SIM_ROLE);

/** Single-character role glyphs used by the titlebar chip and simulator selector. */
export const ROLE_CHAR: Record<Role, string> = {
  TOP: '上',
  JUNGLE: '野',
  MIDDLE: '中',
  BOTTOM: '下',
  UTILITY: '辅',
};

export function seatForRole(role: Role): number {
  const idx = ALLY_ROLES.indexOf(role);
  return idx >= 0 ? idx : LOCAL_PLAYER_CELL_ID;
}

export function createEmptySlot(cellId: number, assignedPosition?: Role): DraftSlot {
  return {
    cellId,
    championId: 0,
    intentId: 0,
    effectiveChampionId: 0,
    status: 'empty',
    assignedPosition,
  };
}

export function resolveChampIdByKey(patch: PatchSnapshot | null, key: string): number {
  if (!patch) return 0;
  const target = key.toLowerCase();
  const champs = Object.values(patch.champions);
  const exact = champs.find((c) => c.key.toLowerCase() === target);
  if (exact) return exact.id;
  const byName = champs.find((c) => c.enName.toLowerCase().replace(/[^a-z0-9]/g, '') === target);
  return byName?.id ?? 0;
}

export function applySlotChampion(
  slot: DraftSlot,
  championId: number,
  status: DraftSlot['status'],
): DraftSlot {
  if (championId <= 0) {
    return {
      ...slot,
      championId: 0,
      intentId: 0,
      effectiveChampionId: 0,
      status: 'empty',
      manualChampionOverride: undefined,
    };
  }
  return {
    ...slot,
    championId: status === 'locked' ? championId : 0,
    intentId: status === 'intent' || status === 'hovering' ? championId : slot.intentId,
    effectiveChampionId: championId,
    status,
    manualChampionOverride: undefined,
  };
}

export function createEmptyDraft(
  patch: PatchSnapshot | null,
  turnState: TurnState = 'MY_PICK',
  myRole: Role = DEFAULT_SIM_ROLE,
): DraftState {
  return {
    source: 'simulator',
    connected: true,
    inChampSelect: true,
    patch: patch?.shortPatch ?? 'live',
    turnState,
    phase: turnState === 'MY_BAN' ? 'BAN_PICK' : 'PLANNING',
    timeLeftMs: 26000,
    localPlayerCellId: seatForRole(myRole),
    myTeam: ALLY_ROLES.map((role, idx) => createEmptySlot(idx, role)),
    theirTeam: Array.from({ length: 5 }, (_, idx) => createEmptySlot(idx + 5)),
    bans: [],
    gameMode: 'sr-draft',
    updatedAt: Date.now(),
  };
}

/** ARAM / Mayhem: 5 unassigned allies (me = cell 0) + reroll bench. Arena: me (cell 0) + duo partner (cell 1). */
export function createEmptyModeDraft(patch: PatchSnapshot | null, mode: GameModeKind): DraftState {
  if (mode === 'sr-draft') return createEmptyDraft(patch, 'MY_PICK');
  const isArena = mode === 'arena';
  return {
    source: 'simulator',
    connected: true,
    inChampSelect: true,
    gameMode: mode,
    queueId: mode === 'aram' ? 450 : mode === 'aram-mayhem' ? 2400 : 1700,
    patch: patch?.shortPatch ?? 'live',
    turnState: 'MY_PICK',
    phase: isArena ? 'BAN_PICK' : 'PLANNING',
    timeLeftMs: isArena ? 30000 : 52000,
    localPlayerCellId: 0,
    myTeam: Array.from({ length: isArena ? 2 : 5 }, (_, idx) => createEmptySlot(idx)),
    theirTeam: [],
    bans: [],
    benchChampionIds: isArena ? undefined : [],
    updatedAt: Date.now(),
  };
}

/** The simulator's "my seat" role (assignedPosition of the local cell). */
export function simSeatRole(draft: DraftState): Role {
  const me = draft.myTeam.find((s) => s.cellId === draft.localPlayerCellId);
  return me?.assignedPosition ?? DEFAULT_SIM_ROLE;
}

/** Move "me" to the seat of the given role; teammates' champions are preserved. */
export function withLocalRole(draft: DraftState, role: Role): DraftState {
  const seat = draft.myTeam.find((s) => s.assignedPosition === role);
  const cellId = seat ? seat.cellId : seatForRole(role);
  if (cellId === draft.localPlayerCellId) return draft;
  return { ...draft, localPlayerCellId: cellId, updatedAt: Date.now() };
}

export function nextRoleOverride(current?: Role): Role | undefined {
  if (!current) return ALL_ROLES[0];
  const idx = ALL_ROLES.indexOf(current);
  if (idx < 0 || idx === ALL_ROLES.length - 1) return undefined;
  return ALL_ROLES[idx + 1];
}

type SeedEntry = [cellIndex: number, key: string, status?: 'intent' | 'locked'];

function resolveKeys(patch: PatchSnapshot | null, keys: string[]): number[] {
  return keys.map((k) => resolveChampIdByKey(patch, k)).filter((id) => id > 0);
}

/** ARAM / Mayhem: `me` = my rolled champion, `allies` = 4 teammates, `bench` = shared reroll pool. */
function buildAramPreset(
  patch: PatchSnapshot | null,
  mode: GameModeKind | undefined,
  me: string,
  allies: string[],
  bench: string[],
): DraftState {
  const draft = createEmptyModeDraft(patch, mode === 'aram-mayhem' ? 'aram-mayhem' : 'aram');
  draft.myTeam[0] = applySlotChampion(draft.myTeam[0], resolveChampIdByKey(patch, me), 'locked');
  allies.slice(0, 4).forEach((key, i) => {
    draft.myTeam[i + 1] = applySlotChampion(draft.myTeam[i + 1], resolveChampIdByKey(patch, key), 'locked');
  });
  draft.benchChampionIds = resolveKeys(patch, bench);
  return draft;
}

/** Arena 2v2: partner seat (cell 1) seeded; my seat stays open so the whole pool is ranked. */
function buildArenaPreset(patch: PatchSnapshot | null, partner: string, status: 'intent' | 'locked'): DraftState {
  const draft = createEmptyModeDraft(patch, 'arena');
  draft.myTeam[1] = applySlotChampion(draft.myTeam[1], resolveChampIdByKey(patch, partner), status);
  return draft;
}

function buildPreset(
  patch: PatchSnapshot | null,
  role: Role,
  allies: SeedEntry[],
  enemies: SeedEntry[],
  timeLeftMs = 26000,
): DraftState {
  const draft = createEmptyDraft(patch, 'MY_PICK', role);
  draft.phase = 'BAN_PICK';
  draft.gameMode = 'sr-draft';
  draft.timeLeftMs = timeLeftMs;
  for (const [idx, key, status] of allies) {
    draft.myTeam[idx] = applySlotChampion(draft.myTeam[idx], resolveChampIdByKey(patch, key), status ?? 'locked');
  }
  for (const [idx, key, status] of enemies) {
    draft.theirTeam[idx] = applySlotChampion(draft.theirTeam[idx], resolveChampIdByKey(patch, key), status ?? 'locked');
  }
  return draft;
}

export const SIMULATOR_PRESETS: SimulatorPreset[] = [
  {
    id: 'bot-2v2',
    label: '下路 2v2',
    role: 'BOTTOM',
    modes: ['sr-draft'],
    shortDesc: '我打下路 · 露露预选 · 敌方德莱文/泰坦/蔚',
    build: (patch) =>
      buildPreset(
        patch,
        'BOTTOM',
        [
          [0, 'Riven'],
          [2, 'Yone'],
          [4, 'Lulu', 'intent'],
        ],
        [
          [0, 'Draven'],
          [1, 'Nautilus'],
          [2, 'Vi'],
        ],
      ),
  },
  {
    id: 'sup-protect',
    label: '辅助 保排',
    role: 'UTILITY',
    modes: ['sr-draft'],
    shortDesc: '我打辅助 · 金克丝已锁 · 敌方德莱文/锤石/卡兹克',
    build: (patch) =>
      buildPreset(
        patch,
        'UTILITY',
        [
          [0, 'Ornn'],
          [3, 'Jinx'],
        ],
        [
          [0, 'Draven'],
          [1, 'Thresh'],
          [2, 'Khazix'],
        ],
        24000,
      ),
  },
  {
    id: 'top-counter',
    label: '上单 康特',
    role: 'TOP',
    modes: ['sr-draft'],
    shortDesc: '我打上单 · 敌方德莱厄斯先手 · 佛耶戈预选',
    build: (patch) =>
      buildPreset(
        patch,
        'TOP',
        [[1, 'Viego', 'intent']],
        [
          [0, 'Darius'],
          [1, 'LeeSin'],
        ],
        28000,
      ),
  },
  {
    id: 'jungle-ap',
    label: '打野 补AP',
    role: 'JUNGLE',
    modes: ['sr-draft'],
    shortDesc: '我打打野 · 队友全 AD (剑魔/劫/女警/派克) · 补法伤',
    build: (patch) =>
      buildPreset(
        patch,
        'JUNGLE',
        [
          [0, 'Aatrox'],
          [2, 'Zed'],
          [3, 'Caitlyn'],
          [4, 'Pyke'],
        ],
        [
          [0, 'Ornn'],
          [2, 'Ahri'],
          [3, 'Jinx'],
        ],
      ),
  },
  {
    id: 'aram-no-front',
    label: '4脆皮缺前排',
    modes: ['aram', 'aram-mayhem'],
    shortDesc: '队友 金克丝/拉克丝/伊泽瑞尔/泽拉斯 · 我是吉格斯 · 备选含泰坦/墨菲特',
    build: (patch, mode) =>
      buildAramPreset(
        patch,
        mode,
        'Ziggs',
        ['Jinx', 'Lux', 'Ezreal', 'Xerath'],
        ['Nautilus', 'Malphite', 'Brand', 'Sona', 'Sejuani'],
      ),
  },
  {
    id: 'aram-all-ap',
    label: '4AP缺持续AD',
    modes: ['aram', 'aram-mayhem'],
    shortDesc: '队友 阿木木/拉克丝/布兰德/阿狸 · 我是安妮 · 备选含女警/维鲁斯/卡莎',
    build: (patch, mode) =>
      buildAramPreset(
        patch,
        mode,
        'Annie',
        ['Amumu', 'Lux', 'Brand', 'Ahri'],
        ['Caitlyn', 'Varus', 'Kaisa', 'Morgana', 'Veigar'],
      ),
  },
  {
    id: 'arena-lulu',
    label: '搭档露露找大核',
    modes: ['arena'],
    shortDesc: '搭档露露已锁 · 找能被保的大核',
    build: (patch) => buildArenaPreset(patch, 'Lulu', 'locked'),
  },
  {
    id: 'arena-aatrox',
    label: '搭档剑魔补AP/保排',
    modes: ['arena'],
    shortDesc: '搭档剑魔预选 · 补法伤或保排',
    build: (patch) => buildArenaPreset(patch, 'Aatrox', 'intent'),
  },
];

export function presetsForMode(mode: GameModeKind): SimulatorPreset[] {
  return SIMULATOR_PRESETS.filter((p) => p.modes.includes(mode));
}
