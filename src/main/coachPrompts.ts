import {
  AugmentCardOcr,
  AugmentHistoryEntry,
  CoachHabitEntry,
  CoachLedgerEntry,
  CoachTone,
  CoachTrigger,
  DebriefMoment,
  DebriefQaTurn,
  EnemyLegendaryCompletion,
  FinalizedCompContext,
  GamePlanResult,
  LiveCoachUtterance,
  LiveEventRecord,
  LiveGameSnapshot,
  LivePlayerSnapshot,
  PostGameBundle,
  PostGameDebriefResult,
  PostGameParticipantStats,
} from '../shared/coachTypes';
import { ROLE_LABELS_ZH } from '../shared/types';
import { COMMON_ITEM_NAMES_ZH, type PostGameParticipantWithItemNames } from './postGameFetcher';
import { formatUserPlaybookBlock } from './userPlaybook';

const MECHANISM_GUARDRAIL =
  '【机制红线】严禁编造或引用过时/不存在机制（如：净化不解击飞/压制、水银不解铁男R、泰坦无Q闪、扎克无E闪、塞恩无Q闪、翠神1级即可共享Buff、梦魇关灯阻断慎R视野）。不确定交互时宁简勿编。';

export const LIVE_DATA_BOUNDARY =
  '【实时数据边界】你只能看到：10人装备/KDA/补刀/等级/基石符文/召唤师技能/阵亡倒计时、我方未花金币与面板属性、以及击杀与大型野怪/防御塔事件。你绝对看不到：小地图坐标、敌方打野实时位置、敌方技能或召唤师技能冷却、敌方当前血蓝量、兵线位置与插眼位置。严禁假装看到小地图视野、敌方位置或技能冷却。';

const STRICT_JSON_BAN =
  '【严格禁令】不要调用任何工具、不要读取文件、不要执行命令、不要联网搜索。只基于下方已提供的实时对局事实，直接输出唯一一个合法的 JSON 对象，不要包含 Markdown 代码块或任何解释性前后缀。';

const EXCEPTION_ONLY_RULE =
  '【仅讲例外原则】玩家已同时运行 OP.GG（已覆盖常规符文、常规出装、技能加点、胜率榜单与计时器）。你只在“本局特定阵容/局势要求偏离常规或做关键决策”时开口；禁止输出“多插眼、多补刀、稳健发育、注意站位、抱团”等空洞废话，每条建议必须引用本局具体英雄、装备、时间或经济数字。';

const ZH_SPEECH_RULE =
  '【中文口语规范】voice 与 voiceScript 字段必须适合直接中文语音朗读：1) 所有英雄与装备名必须使用玩家常用的简体中文简称（例如金克丝、蔚、泰坦、无尽、中娅、水银、大龙、小龙），严禁朗读英文原名；2) 严禁出现 g、Lv.、/、**、→ 或 Markdown 符号（不要写 1450g 或 -3600g，改说「一千四」「落后三千六」「11级」「14分20秒」），保持短句顺口。';

const VALID_TONES: ReadonlySet<CoachTone> = new Set(['info', 'good', 'warn', 'danger']);

function stripAnsi(text: string): string {
  return text.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '');
}

export function formatGameTimeMmSs(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

function parseTimeLabelToSec(label: string): number {
  const m = label.trim().match(/^(\d{1,3}):(\d{2})$/);
  if (!m) return 0;
  return Number(m[1]) * 60 + Number(m[2]);
}

function formatModeLabelZh(mode: string | undefined): string {
  const m = (mode ?? '').toUpperCase();
  if (m === 'ARAM-MAYHEM' || m === 'KIWI') return '海克斯大乱斗 (ARAM Mayhem)';
  if (m === 'ARAM') return '极地大乱斗 (ARAM)';
  if (m === 'ARENA' || m === 'CHERRY') return '斗魂竞技场 (Arena 2v2)';
  return '召唤师峡谷 (SR)';
}

function formatItemsBrief(player: LivePlayerSnapshot): string {
  const notable = player.items
    .filter((it) => !it.consumable && it.price >= 300)
    .map((it) => (it.price >= 2200 ? `${it.displayName}*` : it.displayName));
  return notable.length > 0 ? notable.join(', ') : '初始装';
}

function findMyPlayer(snap: LiveGameSnapshot): LivePlayerSnapshot | null {
  const myId = snap.myRiotId.toLowerCase();
  return (
    snap.allPlayers.find(
      (p) =>
        (myId && p.riotId.toLowerCase() === myId) ||
        (myId && p.summonerName.toLowerCase() === myId),
    ) ??
    snap.allPlayers.find((p) => p.team === snap.myTeam) ??
    null
  );
}

function formatEventLine(ev: LiveEventRecord): string {
  const t = formatGameTimeMmSs(ev.eventTime);
  if (ev.eventName === 'ChampionKill') {
    const ass = ev.assisters?.length ? `(+${ev.assisters.join(',')})` : '';
    return `${t} 击杀: ${ev.killerName ?? '?'} 击杀 ${ev.victimName ?? '?'}${ass}`;
  }
  if (ev.eventName === 'DragonKill') {
    return `${t} 小龙(${ev.dragonType ?? '元素'}${ev.stolen ? '/抢龙' : ''}): ${ev.killerName ?? '?'}`;
  }
  if (ev.eventName === 'BaronKill') {
    return `${t} 大龙${ev.stolen ? '(抢龙)' : ''}: ${ev.killerName ?? '?'}`;
  }
  if (ev.eventName === 'HordeKill') {
    return `${t} 巢虫: ${ev.killerName ?? '?'}`;
  }
  if (ev.eventName === 'HeraldKill') {
    return `${t} 先锋: ${ev.killerName ?? '?'}`;
  }
  if (ev.eventName === 'AtakhanKill') {
    return `${t} 厄塔汗: ${ev.killerName ?? '?'}`;
  }
  if (ev.eventName === 'TurretKilled') {
    return `${t} 推塔(${ev.turretKilled ?? ''}): ${ev.killerName ?? '?'}`;
  }
  if (ev.eventName === 'InhibKilled') {
    return `${t} 水晶告破: ${ev.killerName ?? '?'}`;
  }
  if (ev.eventName === 'Ace') {
    return `${t} 团灭(${ev.acingTeam ?? ''})`;
  }
  return `${t} ${ev.eventName}`;
}

function buildAuthoritativeNowBlock(
  snap: LiveGameSnapshot,
  augmentHistory: AugmentHistoryEntry[],
): string {
  const me = findMyPlayer(snap);
  const allies = snap.allPlayers.filter((p) => p.team === snap.myTeam);
  const enemies = snap.allPlayers.filter((p) => p.team !== snap.myTeam);

  const meLine = me
    ? `我方: ${me.zhName}(${me.position || '未知'}) Lv.${me.level} | ${
        me.isDead ? `阵亡中(剩${Math.round(me.respawnTimer)}s复活)` : '存活'
      } | KDA ${me.kills}/${me.deaths}/${me.assists} CS=${me.creepScore} | 未花金币=${Math.round(
        snap.activeCurrentGold,
      )}g | 装备:[${formatItemsBrief(me)}]`
    : `我方未花金币=${Math.round(snap.activeCurrentGold)}g`;

  const laneOpp =
    me && me.position
      ? enemies.find((e) => e.position && e.position === me.position) ?? null
      : null;

  const laneOppLine = laneOpp
    ? `对位敌方: ${laneOpp.zhName} Lv.${laneOpp.level} KDA ${laneOpp.kills}/${laneOpp.deaths}/${laneOpp.assists} CS=${laneOpp.creepScore} ${
        laneOpp.isDead ? `[阵亡剩${Math.round(laneOpp.respawnTimer)}s]` : ''
      } 装备:[${formatItemsBrief(laneOpp)}]`
    : '';

  const topThreats = [...enemies]
    .sort((a, b) => b.combatGold + b.kills * 400 - (a.combatGold + a.kills * 400))
    .slice(0, 2)
    .map(
      (e) =>
        `${e.zhName}(${e.position || '?'}) Lv.${e.level} ${e.kills}/${e.deaths}/${e.assists} 战力${Math.round(
          e.combatGold,
        )}g [${formatItemsBrief(e)}]`,
    );

  const deadSummary = [
    ...allies.filter((p) => p.isDead).map((p) => `己:${p.zhName}(${Math.round(p.respawnTimer)}s)`),
    ...enemies.filter((p) => p.isDead).map((p) => `敌:${p.zhName}(${Math.round(p.respawnTimer)}s)`),
  ];

  const goldDiffSign = snap.combatGoldDiff >= 0 ? '+' : '';
  const augLine =
    augmentHistory.length > 0
      ? `历史海克斯推荐(实际选择未知，切勿当作已必然拥有): ${augmentHistory
          .map((h) => `${formatGameTimeMmSs(h.gameTime)} 曾推荐${h.recommendedName}(可选:${h.offered.join('/')})`)
          .join('；')}`
      : '';

  return [
    `[NOW] 时间=${formatGameTimeMmSs(snap.gameTime)} | 模式=${formatModeLabelZh(snap.gameMode)} | 地形=${snap.mapTerrain}`,
    meLine,
    laneOppLine,
    `敌方核心威胁: ${topThreats.join(' ; ') || '无'}`,
    `团队成装战力经济: 己方${Math.round(snap.allyCombatGold)}g vs 敌方${Math.round(
      snap.enemyCombatGold,
    )}g (差 ${goldDiffSign}${Math.round(snap.combatGoldDiff)}g)`,
    deadSummary.length > 0 ? `当前阵亡: ${deadSummary.join(', ')}` : '当前阵亡: 无',
    augLine,
  ]
    .filter(Boolean)
    .join('\n');
}

// ============================================================================
// K1: Loading / Game-Start Game Plan Prompt
// ============================================================================

export function buildGamePlanPrompt(
  comp: FinalizedCompContext,
  lastHabit: CoachHabitEntry | null,
  userPlaybook?: string,
): string {
  const playbookBlock = formatUserPlaybookBlock(userPlaybook);
  const roleLabel = comp.myRole ? ROLE_LABELS_ZH[comp.myRole] : '未定位置';
  const allyList = comp.allies
    .map((m) => `${m.isMe ? '[我]' : ''}${m.zhName}(${m.enName})${m.role ? `-${ROLE_LABELS_ZH[m.role]}` : ''}`)
    .join('，');
  const enemyList = comp.enemies
    .map((m) => `${m.zhName}(${m.enName})${m.role ? `-${ROLE_LABELS_ZH[m.role]}` : ''}`)
    .join('，');

  const habitBlock = lastHabit
    ? `【上局复盘习惯(K8)】上局(${lastHabit.championZh})定下的改进目标：「${lastHabit.habit}」。若与本局相关，在 voiceScript 末尾自然带过一句提醒。`
    : '【上局复盘习惯(K8)】暂无。';

  const modeHint =
    comp.gameMode === 'aram-mayhem'
      ? '模式为海克斯大乱斗：lanePlan 聚焦前期推线抢血包节奏与核心海克斯强化方向。'
      : comp.gameMode === 'aram'
        ? '模式为极地大乱斗：lanePlan 聚焦兵线权、消耗/开团时机与首件核心节奏。'
        : comp.gameMode === 'arena'
          ? '模式为斗魂竞技场 2v2：lanePlan 聚焦双排爆发衔接与强化大方向。'
          : '模式为召唤师峡谷：lanePlan 聚焦对位前3级抢线/换血或野区第一轮节奏。';

  const schema =
    '{"winCondition":"<=28字 本局10人阵容真正的胜负手","lanePlan":"<=28字 前期对线/节奏核心","watchOut":"<=28字 本局最需防范的1个威胁或技能组合","buildDeviation":"<=24字 仅当本局必须偏离OP.GG常规出装时填写具体装备简称，否则留空字符串","voiceScript":"<=70字 最多3句自然口语中文语音播报稿（合并胜负手+关键点+必要出装偏离，纯简体中文简称，严禁g/Lv./斜杠/英文名）"}';

  return [
    '你是资深英雄联盟实时局内语音教练，正在为玩家准备读取界面的 30 秒极简开局作战计划。',
    STRICT_JSON_BAN,
    EXCEPTION_ONLY_RULE,
    MECHANISM_GUARDRAIL,
    ZH_SPEECH_RULE,
    `【模式与定位】${formatModeLabelZh(comp.gameMode)} | 我方英雄: ${comp.myChampionZh} (${roleLabel})`,
    `【我方阵容】${allyList || '待定'}`,
    `【敌方阵容】${enemyList || '待定'}`,
    comp.draftSummary ? `【BP阶段摘要】${comp.draftSummary}` : '',
    habitBlock,
    playbookBlock,
    modeHint,
    `【输出 JSON Schema】严格按此格式返回唯一 JSON：\n${schema}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

// ============================================================================
// K2–K6: Stateful Match-Coach Header + Delta Turn Prompts
// ============================================================================

export function buildMatchCoachHeaderPrompt(
  comp: FinalizedCompContext | null,
  gamePlan: GamePlanResult | null,
  snap: LiveGameSnapshot,
  userPlaybook?: string,
): string {
  const playbookBlock = formatUserPlaybookBlock(userPlaybook);
  const allies = snap.allPlayers.filter((p) => p.team === snap.myTeam);
  const enemies = snap.allPlayers.filter((p) => p.team !== snap.myTeam);

  const fmtRoster = (list: LivePlayerSnapshot[]) =>
    list
      .map((p) => {
        const ks = p.keystoneName ? ` 基石:${p.keystoneName}` : '';
        const sp = [p.spellOne, p.spellTwo].filter(Boolean).join('+');
        return `- ${p.zhName}(${p.position || '?'})${ks}${sp ? ` 技能:${sp}` : ''}`;
      })
      .join('\n');

  const planBlock = gamePlan
    ? `【开局作战计划】胜负手:${gamePlan.winCondition} | 节奏:${gamePlan.lanePlan} | 当心:${gamePlan.watchOut}${
        gamePlan.buildDeviation ? ` | 出装偏离:${gamePlan.buildDeviation}` : ''
      }${gamePlan.habitReminder ? ` | 本局习惯:${gamePlan.habitReminder}` : ''}`
    : comp
      ? `【我方定位】${comp.myChampionZh} (${comp.myRole ? ROLE_LABELS_ZH[comp.myRole] : '未知'})`
      : '';

  const schema =
    '{"speak":true,"tone":"info|good|warn|danger","voice":"口语简体中文语音(存活<=25字,阵亡/问教练/海克斯<=55字;speak=false时留空)","pill":"<=24字 字幕主句(speak=false时留空)","pillSub":"<=20字 可选副句(可空)","recommendedSlot":1,"recommendedName":"仅海克斯3选1时必填"}';

  return [
    '你是英雄联盟本局专属的实时语音教练（多轮连续会话，保持对本局节奏的记忆）。',
    STRICT_JSON_BAN,
    EXCEPTION_ONLY_RULE,
    LIVE_DATA_BOUNDARY,
    MECHANISM_GUARDRAIL,
    ZH_SPEECH_RULE,
    '【事实锚定铁律】每一轮都会给出最新的 [NOW] 块。仅以本轮 [NOW] 为当前唯一事实；历史轮次仅用于理解节奏演变，严禁沿用旧的金币、装备、等级或阵亡状态！',
    `【本局初始阵容(${formatModeLabelZh(snap.gameMode)})】\n我方:\n${fmtRoster(allies)}\n敌方:\n${fmtRoster(enemies)}`,
    planBlock,
    playbookBlock,
    `【所有后续轮次统一 JSON 输出格式】\n${schema}\n注意：只有当本局当前节点存在明确决策价值或偏离 OP.GG 常规处理时才设 speak=true；若无新价值直接返回 {"speak":false,"tone":"info","voice":"","pill":""}（沉默优于废话）。`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function buildLiveCoachTurnPrompt(
  trigger: CoachTrigger,
  snap: LiveGameSnapshot,
  opts: {
    isFirstTurn: boolean;
    headerPrefix?: string;
    recentEvents: LiveEventRecord[];
    pendingEnemyLegendaries: EnemyLegendaryCompletion[];
    augmentHistory: AugmentHistoryEntry[];
    augmentCards?: AugmentCardOcr[];
  },
): string {
  const nowBlock = buildAuthoritativeNowBlock(snap, opts.augmentHistory);
  const recentLines = opts.recentEvents.slice(-6).map(formatEventLine);
  const enemyNewItems = opts.pendingEnemyLegendaries
    .map(
      (x) =>
        `${x.enemyChampionZh}(${x.enemyKills}杀) 新出成装: ${x.itemName}(${x.price}g${
          x.spikeCategory ? `/${x.spikeCategory}` : ''
        })`,
    )
    .join('；');

  let taskBlock = '';
  if (trigger.kind === 'DEATH_REVIEW') {
    const killer = String(trigger.payload.killerName ?? '未知');
    const assisters = Array.isArray(trigger.payload.assisters)
      ? (trigger.payload.assisters as string[]).join('+')
      : '';
    const respawn = Math.round(trigger.respawnTimer ?? 0);
    const gold = Math.round(snap.activeCurrentGold);
    taskBlock = [
      `【触发: K2 阵亡复盘】刚被 ${killer}${assisters ? `(助攻:${assisters})` : ''} 击杀，复活剩 ${respawn}s，当前身上 ${gold} 金币。`,
      enemyNewItems ? `【敌方近期新出成装(请结合是否需要针对出装)】${enemyNewItems}` : '',
      `要求：<=55字（最多2句）：① 结合敌我装备/等级指出这波阵亡关键或下波避险点；② 仅推荐当前 ${gold} 金币**立刻买得起**的针对小件/成装（严禁建议用不足的金币买更贵的大件，如手里650金币绝不能说买1300的暴风大剑；钱不够就报买得起的散件或明确说留钱），或给出复活后第一步。voice 中禁止写 ${gold}g 这种带 g 单位。若纯属无意义常规换人且无针对购买建议，可设 speak=false。`,
    ]
      .filter(Boolean)
      .join('\n');
  } else if (trigger.kind === 'THREAT_ADAPT') {
    const enemy = String(trigger.payload.enemyChampionZh ?? '敌方核心');
    const item = String(trigger.payload.itemName ?? '关键成装');
    const cat = String(trigger.payload.spikeCategory ?? '');
    taskBlock = [
      `【触发: K3 敌方关键成装威胁】${enemy} 刚做出 ${item}${cat ? ` (${cat})` : ''}。`,
      '要求：玩家正在存活对局中，严格 <=25字（仅1句）！只有当你必须立刻改变打法或下一件偏离 OP.GG 常规出装（如补死刑宣告/水银/穿甲）时才设 speak=true；否则返回 speak=false。',
    ].join('\n');
  } else if (trigger.kind === 'SWING_CALL') {
    const p = trigger.payload;
    let summary = typeof p.summary === 'string' && p.summary.trim() ? p.summary.trim() : '';
    if (!summary) {
      const swingType = String(p.swingType ?? '');
      const diff = typeof p.combatGoldDiff === 'number' ? Math.round(p.combatGoldDiff) : 0;
      const diffText = `${diff >= 0 ? '+' : ''}${diff}g`;
      if (swingType === 'baron') summary = `大龙被击杀 (${String(p.killerName ?? '未知')})`;
      else if (swingType === 'elder') summary = `远古巨龙被击杀 (${String(p.killerName ?? '未知')})`;
      else if (swingType === 'soul') summary = `龙魂落定 (${String(p.dragonType ?? '元素龙')}, ${String(p.killerName ?? '')})`;
      else if (swingType === 'soul-point') summary = `听牌龙(第3条小龙)落定 (${String(p.killerName ?? '')})`;
      else if (swingType === 'inhib') summary = `高地水晶被推 (${String(p.killerName ?? '')})`;
      else if (swingType === 'ace') summary = `爆发团灭 (${String(p.acingTeam ?? '')})`;
      else if (swingType === 'gold-flip') {
        summary = `团队战力经济逆转 (${String(p.fromSide ?? '')} -> ${String(p.toSide ?? '')}, 当前差 ${diffText})`;
      } else if (swingType === 'gold-threshold') {
        summary = `团队战力经济差突破 ${String(p.threshold ?? '')}g (${String(p.leadSide ?? '')}领先, 当前差 ${diffText})`;
      } else {
        summary = `${trigger.dedupeKey} (战力差 ${diffText})`;
      }
    }
    taskBlock = [
      `【触发: K4 局势转折】${summary}。`,
      '要求：玩家正在存活对局中，严格 <=25字（仅1句），给出未来90秒最关键的宏观姿态（如换资源/逼团/避战拖发育/推进节奏）；若无需额外提醒可设 speak=false。',
    ].join('\n');
  } else if (trigger.kind === 'ASK_NOW') {
    taskBlock = [
      '【触发: K5 玩家主动按下 F6 询问“教练，现在怎么办？”】',
      enemyNewItems ? `【敌方近期新出成装】${enemyNewItems}` : '',
      '要求：必须 speak=true！<=50字（最多2句），基于当前 [NOW] 的时间、我方金币与装备、敌方核心威胁与存活情况，直接给出当下最应该做的 1 个具体战术或出装决策及理由。',
    ]
      .filter(Boolean)
      .join('\n');
  } else if (trigger.kind === 'AUGMENT_PICK') {
    const cards = opts.augmentCards ?? [];
    const cardLines = cards.map((c) => {
      const matched = c.matchedNameZh || c.matchedNameEn
        ? `匹配:${c.matchedNameZh ?? ''}${c.matchedNameEn ? `(${c.matchedNameEn})` : ''}${
            c.matchedDesc ? ` — ${c.matchedDesc.slice(0, 120)}` : ''
          }`
        : '未命中词典(请直接按原始OCR理解，可能是新海克斯)';
      return `- 卡${c.slot}[${c.positionLabel}]: ${matched} | 原始OCR: "${c.rawText.slice(0, 220)}"`;
    });
    taskBlock = [
      '【触发: K6 玩家按下 F7 请求海克斯/强化 3 选 1】',
      ...cardLines,
      '要求：必须 speak=true！综合我方英雄、当前装备、敌方阵容与历史海克斯推荐(注意历史推荐的实际选择未知)，选出上限最高或最契合的一张！',
      '格式要求：1) 必须填写 recommendedSlot (1=左, 2=中, 3=右) 与 recommendedName (中文简称，英文新卡请简短意译)；2) voice 必须严格以“选左边 / 选中间 / 选右边”开头（绝对不要说“选中”，避免语音合成误读成已选中），再接一句具体协同理由（<=45字，禁止英文原名）；3) pill 格式为“选左/选中/选右 · 强化名 — 极简理由”（<=24字）。',
    ].join('\n');
  }

  const deltaBlock = [
    '[DELTA]',
    recentLines.length > 0 ? `近期事件:\n${recentLines.join('\n')}` : '近期事件: 无新增重大事件',
    taskBlock,
  ].join('\n');

  const body = `${nowBlock}\n\n${deltaBlock}`;
  if (opts.isFirstTurn && opts.headerPrefix) {
    return `${opts.headerPrefix}\n\n---\n\n${body}`;
  }
  return body;
}

// ============================================================================
// K7: Post-Game Causal Debrief Prompt (neon-xhigh)
// ============================================================================

function resolveParticipantItemLabels(p: PostGameParticipantStats): string[] {
  const enriched = p as PostGameParticipantWithItemNames;
  if (Array.isArray(enriched.itemNames) && enriched.itemNames.length > 0) {
    return enriched.itemNames;
  }
  const labels: string[] = [];
  const seen = new Set<string>();
  for (const id of p.items ?? []) {
    const name = COMMON_ITEM_NAMES_ZH[id];
    if (name && !seen.has(name)) {
      seen.add(name);
      labels.push(name);
    }
  }
  return labels;
}

export function buildPostGameDebriefPrompt(
  bundle: PostGameBundle,
  gamePlan: GamePlanResult | null,
  ledger: CoachLedgerEntry[],
  userPlaybook?: string,
): string {
  const playbookBlock = formatUserPlaybookBlock(userPlaybook);
  const resultZh = bundle.win ? '胜利' : '失败';
  const durationLabel = formatGameTimeMmSs(bundle.durationSec);

  const participantLines = bundle.participants.map((p) => {
    const side = p.isMe ? '[我]' : p.teamId === 100 ? '[蓝]' : '[红]';
    const items = resolveParticipantItemLabels(p);
    const itemsPart = items.length > 0 ? ` 终局装备:[${items.join(', ')}]` : '';
    return `${side} ${p.zhName}(${p.role || '?'}) KDA ${p.kills}/${p.deaths}/${p.assists} CS=${p.creepScore} 金币=${p.goldEarned} 伤害=${p.damageToChampions} 承伤=${p.damageTaken} 视野=${p.visionScore}${itemsPart}`;
  });

  // Sample up to 14 evenly spaced gold curve frames to keep prompt crisp
  const frames = bundle.timelineFrames;
  const step = Math.max(1, Math.ceil(frames.length / 14));
  const sampledFrames = frames
    .filter((_f, idx) => idx % step === 0 || idx === frames.length - 1)
    .map((f) => `${f.minute}m: 队差${f.goldDiff >= 0 ? '+' : ''}${Math.round(f.goldDiff)}g (我${f.myGold}g/${f.myCs}刀)`);

  const majorEvents = bundle.timelineEvents.slice(-30).map((e) => {
    const t = formatGameTimeMmSs(e.timestampSec);
    const detail = [e.killerChampZh, e.victimChampZh ? `击杀 ${e.victimChampZh}` : '', e.monsterType, e.buildingType]
      .filter(Boolean)
      .join(' ');
    return `${t} ${e.type}${detail ? `: ${detail}` : ''}`;
  });

  const ledgerLines = ledger.map(
    (entry) => `${formatGameTimeMmSs(entry.gameTime)} [${entry.kind}] 教练说: "${entry.spokenText}"`,
  );

  const planLine = gamePlan
    ? `开局作战计划: 胜负手=${gamePlan.winCondition} | 节奏=${gamePlan.lanePlan} | 当心=${gamePlan.watchOut}${
        gamePlan.buildDeviation ? ` | 出装偏离=${gamePlan.buildDeviation}` : ''
      }`
    : '开局作战计划: 无记录';

  const schema =
    '{"verdict":"<=28字 一句话定性本局真正胜负因果","moments":[{"gameTimeSec":872,"timeLabel":"14:32","whatHappened":"<=38字 决定局势的真实节点（引用具体英雄/事件/经济差）","betterPlay":"<=38字 当下最高杠杆的更好选择","adherenceNote":"<=32字 可选：若当时教练给过建议，客观记录采纳与否及后果"}],"nextGameHabit":"<=24字 下局只改这一件事（具体可执行，将带入下局开局提醒）"}';

  return [
    '你是英雄联盟顶分赛后复盘教练。玩家已用 OP.GG 看完常规数据面板，因此严禁复述战绩表或泛泛而谈！只做高信噪比的因果诊断。',
    STRICT_JSON_BAN,
    EXCEPTION_ONLY_RULE,
    MECHANISM_GUARDRAIL,
    ZH_SPEECH_RULE,
    `【对局概况】结果: ${resultZh} | 时长: ${durationLabel} (${bundle.durationSec}s) | 模式: ${formatModeLabelZh(
      bundle.gameMode,
    )} | 我方英雄: ${bundle.myChampionZh}`,
    planLine,
    playbookBlock,
    participantLines.length > 0 ? `【10人结算数据】\n${participantLines.join('\n')}` : '',
    sampledFrames.length > 0 ? `【经济曲线】\n${sampledFrames.join(' | ')}` : '',
    majorEvents.length > 0 ? `【关键时间轴事件】\n${majorEvents.join('\n')}` : '',
    ledgerLines.length > 0
      ? `【本局教练语音记录(请对照上方[我]的终局装备与时间轴事件客观核对采纳与否，仅在真实相关时写入 adherenceNote)】\n${ledgerLines.join('\n')}`
      : '【本局教练语音记录】本局无局内语音记录。',
    `【输出要求】1) moments 输出 1~3 个真正决定胜负的关键转折节点（绝不超过3个，短局可少于3个），按时间顺序排列；2) 每个节点 gameTimeSec 必须在 0..${bundle.durationSec} 内且与 timeLabel 一致；3) nextGameHabit 必须具体、单一、可在下局开局提醒；4) 严格输出唯一 JSON：\n${schema}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

// ============================================================================
// P1-1: Post-Game Debrief Follow-Up Q&A Prompt (debrief-qa, strictly post-game)
// ============================================================================

export interface DebriefQaPromptInput {
  bundle: PostGameBundle;
  debrief: PostGameDebriefResult;
  gamePlan: GamePlanResult | null;
  coachLedger: CoachLedgerEntry[];
  previousQa: DebriefQaTurn[];
  question: string;
}

export function buildDebriefQaPrompt(opts: DebriefQaPromptInput): string {
  const { bundle, debrief, gamePlan, coachLedger, previousQa } = opts;
  const question = opts.question.trim().slice(0, 200);
  const resultZh = bundle.win ? '胜利' : '失败';
  const durationLabel = formatGameTimeMmSs(bundle.durationSec);

  const participantLines = bundle.participants.map((p) => {
    const side = p.isMe ? '[我]' : p.teamId === 100 ? '[蓝]' : '[红]';
    const items = resolveParticipantItemLabels(p);
    const itemsPart = items.length > 0 ? ` 装备:[${items.join(', ')}]` : '';
    return `${side} ${p.zhName}(${p.role || '?'}) ${p.kills}/${p.deaths}/${p.assists} CS=${p.creepScore} 金币=${p.goldEarned} 伤害=${p.damageToChampions}${itemsPart}`;
  });

  const frames = bundle.timelineFrames;
  const step = Math.max(1, Math.ceil(frames.length / 10));
  const sampledFrames = frames
    .filter((_f, idx) => idx % step === 0 || idx === frames.length - 1)
    .map((f) => `${f.minute}m:${f.goldDiff >= 0 ? '+' : ''}${Math.round(f.goldDiff)}`);

  const majorEvents = bundle.timelineEvents.slice(-24).map((e) => {
    const t = formatGameTimeMmSs(e.timestampSec);
    const detail = [e.killerChampZh, e.victimChampZh ? `击杀 ${e.victimChampZh}` : '', e.monsterType, e.buildingType]
      .filter(Boolean)
      .join(' ');
    return `${t} ${e.type}${detail ? `: ${detail}` : ''}`;
  });

  const debriefMoments = debrief.moments
    .map((m) => `${m.timeLabel} ${m.whatHappened} -> ${m.betterPlay}`)
    .join('\n');

  const ledgerLines = coachLedger.map(
    (entry) => `${formatGameTimeMmSs(entry.gameTime)} [${entry.kind}] "${entry.spokenText}"`,
  );

  const prevQaLines = previousQa
    .slice(-2)
    .map((q) => `玩家问: ${q.question}\n教练答: ${q.answer}`)
    .join('\n');

  const planLine = gamePlan
    ? `开局计划: 胜负手=${gamePlan.winCondition} | 节奏=${gamePlan.lanePlan} | 当心=${gamePlan.watchOut}${
        gamePlan.buildDeviation ? ` | 出装偏离=${gamePlan.buildDeviation}` : ''
      }`
    : '';

  const schema = '{"answer":"<=120字 直接回答玩家本局追问（自然简体中文口语，引用具体英雄/装备/时间/经济差，严禁Markdown/g/Lv./英文名/编造视野坐标）"}';

  return [
    '你是刚刚为玩家做完赛后复盘的英雄联盟顶分教练。现在玩家针对本局提出一个具体追问，请用高信噪比、口语自然、一针见血的方式直接回答。',
    STRICT_JSON_BAN,
    EXCEPTION_ONLY_RULE,
    LIVE_DATA_BOUNDARY,
    MECHANISM_GUARDRAIL,
    ZH_SPEECH_RULE,
    `【本局概况】结果:${resultZh} | 时长:${durationLabel} | 模式:${formatModeLabelZh(bundle.gameMode)} | 我方英雄:${bundle.myChampionZh}`,
    planLine,
    participantLines.length > 0 ? `【终局阵容与装备】\n${participantLines.join('\n')}` : '',
    sampledFrames.length > 0 ? `【经济曲线】${sampledFrames.join(' | ')}` : '',
    majorEvents.length > 0 ? `【关键事件】\n${majorEvents.join('\n')}` : '',
    `【已生成的赛后复盘】\n结论: ${debrief.verdict}\n${debriefMoments}\n下局习惯: ${debrief.nextGameHabit}`,
    ledgerLines.length > 0 ? `【局内教练语音记录】\n${ledgerLines.join('\n')}` : '',
    prevQaLines ? `【此前追问记录】\n${prevQaLines}` : '',
    `【玩家本次追问】${question}`,
    `【输出要求】严格 <=120 字，直给结论与可执行理由，不复述无用数据，不编造看不到的小地图坐标或技能冷却；直接输出唯一 JSON：\n${schema}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function parseDebriefQaResponse(raw: string): { answer: string } {
  const obj = parseJsonRecord(raw, ['answer', 'reply', 'response', 'text']);
  const answer = cleanStr(obj.answer) || cleanStr(obj.reply) || cleanStr(obj.response) || cleanStr(obj.text);
  if (!answer) {
    throw new Error('赛后追问返回内容为空');
  }
  return { answer };
}

// ============================================================================
// Shared Defensive JSON Extraction & Parsers
// ============================================================================

function tryExtractBalancedJsonObjects(text: string): string[] {
  const results: string[] = [];
  let i = 0;

  while (i < text.length) {
    const start = text.indexOf('{', i);
    if (start === -1) break;

    let depth = 0;
    let inString = false;
    let escaped = false;
    let foundEnd = -1;

    for (let j = start; j < text.length; j++) {
      const ch = text[j];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0) {
          foundEnd = j;
          break;
        }
      }
    }

    if (foundEnd !== -1) {
      results.push(text.slice(start, foundEnd + 1));
      i = foundEnd + 1;
    } else {
      i = start + 1;
    }
  }

  return results;
}

function parseJsonRecord(rawText: string, requiredAnyKeys: string[]): Record<string, unknown> {
  const cleaned = stripAnsi(rawText).trim();
  if (!cleaned) {
    throw new Error('教练 LLM 返回内容为空');
  }

  const attempts: string[] = [cleaned];
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(cleaned)) !== null) {
    const block = match[1]?.trim();
    if (block) attempts.push(block);
  }
  for (const obj of tryExtractBalancedJsonObjects(cleaned)) {
    attempts.push(obj);
  }

  let firstObj: Record<string, unknown> | null = null;
  for (const candidate of attempts) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>;
        if (!firstObj) firstObj = rec;
        if (requiredAnyKeys.some((k) => k in rec)) {
          return rec;
        }
      }
    } catch {
      // Try next candidate
    }
  }

  if (firstObj) return firstObj;
  throw new Error('未能在教练 LLM 输出中解析出合法 JSON 对象');
}

function cleanStr(val: unknown, fallback = ''): string {
  return typeof val === 'string' ? val.trim() : fallback;
}

export function parseGamePlanResponse(
  raw: string,
  meta: {
    matchId: string;
    compKey: string;
    model: string;
    elapsedMs: number;
    habitReminder?: string;
  },
): GamePlanResult {
  const obj = parseJsonRecord(raw, ['winCondition', 'lanePlan', 'voiceScript']);
  const winCondition = cleanStr(obj.winCondition);
  const lanePlan = cleanStr(obj.lanePlan);
  const watchOut = cleanStr(obj.watchOut);
  const buildDeviation = cleanStr(obj.buildDeviation);

  if (!winCondition && !lanePlan && !watchOut) {
    throw new Error('开局计划 JSON 缺少核心字段');
  }

  const fallbackVoice = [winCondition, lanePlan, watchOut].filter(Boolean).join('。');
  const voiceScript = cleanStr(obj.voiceScript, fallbackVoice);

  return {
    matchId: meta.matchId,
    compKey: meta.compKey,
    model: meta.model,
    elapsedMs: meta.elapsedMs,
    winCondition: winCondition || '围绕核心强势期建立优势',
    lanePlan: lanePlan || '稳住关键技能冷却再换血',
    watchOut: watchOut || '提防敌方核心开团与爆发',
    ...(buildDeviation ? { buildDeviation } : {}),
    ...(meta.habitReminder ? { habitReminder: meta.habitReminder } : {}),
    voiceScript,
    spokenAloud: false,
    generatedAt: Date.now(),
  };
}

export function extractAugmentRecommendation(raw: string): {
  slot?: 1 | 2 | 3;
  name?: string;
} {
  try {
    const obj = parseJsonRecord(raw, ['recommendedSlot', 'recommendedName', 'voice', 'pill']);
    let slot: 1 | 2 | 3 | undefined;
    const rawSlot = Number(obj.recommendedSlot);
    if (rawSlot === 1 || rawSlot === 2 || rawSlot === 3) {
      slot = rawSlot;
    } else {
      const voice = cleanStr(obj.voice) + ' ' + cleanStr(obj.pill);
      if (voice.includes('选左边') || voice.includes('选左')) slot = 1;
      else if (voice.includes('选中间') || voice.includes('选中')) slot = 2;
      else if (voice.includes('选右边') || voice.includes('选右')) slot = 3;
    }
    const name = cleanStr(obj.recommendedName) || undefined;
    return { slot, name };
  } catch {
    return {};
  }
}

export function parseLiveUtteranceResponse(
  raw: string,
  meta: {
    id: string;
    kind: LiveCoachUtterance['kind'];
    gameTime: number;
    isUserRequested: boolean;
    model: string;
    elapsedMs: number;
  },
): LiveCoachUtterance {
  const obj = parseJsonRecord(raw, ['speak', 'voice', 'pill']);
  const rawSpeak = obj.speak;
  const voiceText = cleanStr(obj.voice);
  const pillPrimary = cleanStr(obj.pill);
  const pillSecondary = cleanStr(obj.pillSub || obj.pillSecondary);

  // Explicit speak:false wins unless this is an empty-voice silence
  const speakFlag =
    typeof rawSpeak === 'boolean'
      ? rawSpeak
      : Boolean(voiceText || pillPrimary);
  const effectiveSpeak = speakFlag && Boolean(voiceText || pillPrimary);

  const rawTone = cleanStr(obj.tone, 'info') as CoachTone;
  const tone: CoachTone = VALID_TONES.has(rawTone) ? rawTone : 'info';

  return {
    id: meta.id,
    kind: meta.kind,
    gameTime: meta.gameTime,
    speak: effectiveSpeak,
    tone,
    voiceText: effectiveSpeak ? voiceText || pillPrimary : '',
    pillPrimary: effectiveSpeak ? pillPrimary || voiceText.slice(0, 24) : '',
    ...(effectiveSpeak && pillSecondary ? { pillSecondary } : {}),
    isUserRequested: meta.isUserRequested,
    model: meta.model,
    elapsedMs: meta.elapsedMs,
    createdAt: Date.now(),
  };
}

export function parsePostGameDebriefResponse(
  raw: string,
  bundle: PostGameBundle,
  meta: { model: string; elapsedMs: number },
): PostGameDebriefResult {
  const obj = parseJsonRecord(raw, ['verdict', 'moments', 'nextGameHabit']);
  const verdict = cleanStr(obj.verdict, bundle.win ? '关键团战与资源运营占据上风' : '关键节点失误让对手滚起雪球');
  const nextGameHabit = cleanStr(obj.nextGameHabit, '团战前先确认关键控制技能再进场输出');

  const rawMoments = Array.isArray(obj.moments) ? obj.moments : [];
  const moments: DebriefMoment[] = [];

  for (const item of rawMoments) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const whatHappened = cleanStr(rec.whatHappened);
    const betterPlay = cleanStr(rec.betterPlay);
    if (!whatHappened && !betterPlay) continue;

    const rawTimeLabel = cleanStr(rec.timeLabel);
    let gameTimeSec =
      typeof rec.gameTimeSec === 'number' && Number.isFinite(rec.gameTimeSec)
        ? Math.round(rec.gameTimeSec)
        : rawTimeLabel
          ? parseTimeLabelToSec(rawTimeLabel)
          : 0;
    gameTimeSec = Math.max(0, Math.min(Math.max(1, Math.round(bundle.durationSec)), gameTimeSec));
    const timeLabel = rawTimeLabel || formatGameTimeMmSs(gameTimeSec);
    const adherenceNote = cleanStr(rec.adherenceNote);

    moments.push({
      gameTimeSec,
      timeLabel,
      whatHappened: whatHappened || '关键资源节点爆发交火',
      betterPlay: betterPlay || '提前落位确认人数优势后再接团',
      ...(adherenceNote ? { adherenceNote } : {}),
    });
  }

  moments.sort((a, b) => a.gameTimeSec - b.gameTimeSec);
  const clampedMoments = moments.slice(0, 3);
  if (clampedMoments.length === 0) {
    const midSec = Math.max(60, Math.round(bundle.durationSec * 0.5));
    clampedMoments.push({
      gameTimeSec: midSec,
      timeLabel: formatGameTimeMmSs(midSec),
      whatHappened: verdict,
      betterPlay: nextGameHabit,
    });
  }

  const deathTimes = bundle.timelineEvents
    .filter((e) => e.type === 'CHAMPION_KILL' && e.victimChampZh === bundle.myChampionZh)
    .map((e) => Math.round(e.timestampSec))
    .sort((a, b) => a - b);

  return {
    matchId: bundle.matchId,
    win: bundle.win,
    durationSec: bundle.durationSec,
    myChampionId: bundle.myChampionId,
    myChampionZh: bundle.myChampionZh,
    verdict,
    moments: clampedMoments,
    nextGameHabit,
    myDeathTimesSec: deathTimes,
    model: meta.model,
    elapsedMs: meta.elapsedMs,
    generatedAt: Date.now(),
  };
}
