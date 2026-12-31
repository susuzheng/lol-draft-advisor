import { PatchChampionInfo } from './types';

export type DamageType = 'AD' | 'AP' | 'HYBRID';
export type BotLaneStyle = 'POKE' | 'ALL_IN' | 'SCALING' | 'WAVECLEAR' | 'UTILITY' | 'SKIRMISH';
export type SupportStyle = 'ENCHANTER' | 'ENGAGE' | 'HOOK' | 'MAGE_POKE' | 'WARDEN';
export type Rating03 = 0 | 1 | 2 | 3;

export interface SoloTacticalProfile {
  damageType?: DamageType;
  laneStyle: string;
  blindSafety: Rating03;
  tankShred: Rating03;
  selfPeel: Rating03;
  earlyPrio: Rating03;
}

export interface BotTacticalProfile {
  damageType: DamageType;
  laneStyle: BotLaneStyle;
  selfPeel: Rating03;
  tankShred: Rating03;
  blindSafety: Rating03;
  antiHook: Rating03;
  earlyPrio: Rating03;
  isApc?: boolean;
}

export interface GeneralTacticalProfile {
  damageType: DamageType;
  supportStyle?: SupportStyle;
  diveThreat: Rating03;
  frontlineTank: Rating03;
  pickCC: Rating03;
  peelStrength: Rating03;
  pokeRange: Rating03;
}

export type CombinedChampTags = GeneralTacticalProfile & {
  bot?: BotTacticalProfile;
  solo: SoloTacticalProfile;
};

export const BOT_PROFILES: Record<string, BotTacticalProfile> = {
  Jinx: { damageType: 'AD', laneStyle: 'SCALING', selfPeel: 0, tankShred: 2, blindSafety: 2, antiHook: 0, earlyPrio: 1 },
  Kaisa: { damageType: 'HYBRID', laneStyle: 'ALL_IN', selfPeel: 2, tankShred: 3, blindSafety: 3, antiHook: 1, earlyPrio: 1 },
  Ezreal: { damageType: 'HYBRID', laneStyle: 'POKE', selfPeel: 3, tankShred: 1, blindSafety: 3, antiHook: 3, earlyPrio: 2 },
  Caitlyn: { damageType: 'AD', laneStyle: 'POKE', selfPeel: 1, tankShred: 1, blindSafety: 3, antiHook: 1, earlyPrio: 3 },
  Jhin: { damageType: 'AD', laneStyle: 'UTILITY', selfPeel: 1, tankShred: 0, blindSafety: 3, antiHook: 1, earlyPrio: 2 },
  Lucian: { damageType: 'AD', laneStyle: 'ALL_IN', selfPeel: 2, tankShred: 1, blindSafety: 2, antiHook: 2, earlyPrio: 3 },
  Ashe: { damageType: 'AD', laneStyle: 'UTILITY', selfPeel: 0, tankShred: 2, blindSafety: 3, antiHook: 0, earlyPrio: 3 },
  Vayne: { damageType: 'AD', laneStyle: 'SCALING', selfPeel: 2, tankShred: 3, blindSafety: 0, antiHook: 1, earlyPrio: 0 },
  KogMaw: { damageType: 'HYBRID', laneStyle: 'SCALING', selfPeel: 0, tankShred: 3, blindSafety: 0, antiHook: 0, earlyPrio: 1 },
  Xayah: { damageType: 'AD', laneStyle: 'SKIRMISH', selfPeel: 3, tankShred: 2, blindSafety: 2, antiHook: 2, earlyPrio: 2 },
  Sivir: { damageType: 'AD', laneStyle: 'WAVECLEAR', selfPeel: 3, tankShred: 1, blindSafety: 2, antiHook: 3, earlyPrio: 2 },
  MissFortune: { damageType: 'AD', laneStyle: 'POKE', selfPeel: 1, tankShred: 1, blindSafety: 2, antiHook: 0, earlyPrio: 2 },
  Draven: { damageType: 'AD', laneStyle: 'ALL_IN', selfPeel: 1, tankShred: 1, blindSafety: 1, antiHook: 1, earlyPrio: 3 },
  Samira: { damageType: 'AD', laneStyle: 'ALL_IN', selfPeel: 2, tankShred: 1, blindSafety: 0, antiHook: 2, earlyPrio: 1 },
  Nilah: { damageType: 'AD', laneStyle: 'ALL_IN', selfPeel: 2, tankShred: 2, blindSafety: 0, antiHook: 1, earlyPrio: 0 },
  Tristana: { damageType: 'AD', laneStyle: 'ALL_IN', selfPeel: 3, tankShred: 2, blindSafety: 2, antiHook: 2, earlyPrio: 2 },
  Twitch: { damageType: 'AD', laneStyle: 'SCALING', selfPeel: 1, tankShred: 2, blindSafety: 1, antiHook: 0, earlyPrio: 0 },
  Varus: { damageType: 'HYBRID', laneStyle: 'POKE', selfPeel: 0, tankShred: 3, blindSafety: 3, antiHook: 0, earlyPrio: 3 },
  Aphelios: { damageType: 'AD', laneStyle: 'SCALING', selfPeel: 0, tankShred: 2, blindSafety: 1, antiHook: 0, earlyPrio: 1 },
  Zeri: { damageType: 'AD', laneStyle: 'SCALING', selfPeel: 2, tankShred: 2, blindSafety: 1, antiHook: 1, earlyPrio: 0 },
  Smolder: { damageType: 'HYBRID', laneStyle: 'SCALING', selfPeel: 2, tankShred: 3, blindSafety: 1, antiHook: 1, earlyPrio: 0 },
  Yunara: { damageType: 'AD', laneStyle: 'SCALING', selfPeel: 1, tankShred: 2, blindSafety: 2, antiHook: 1, earlyPrio: 2 },
  Corki: { damageType: 'HYBRID', laneStyle: 'POKE', selfPeel: 2, tankShred: 1, blindSafety: 3, antiHook: 2, earlyPrio: 2 },
  Kalista: { damageType: 'AD', laneStyle: 'ALL_IN', selfPeel: 2, tankShred: 1, blindSafety: 1, antiHook: 1, earlyPrio: 3 },
  Senna: { damageType: 'AD', laneStyle: 'POKE', selfPeel: 0, tankShred: 1, blindSafety: 1, antiHook: 0, earlyPrio: 2 },
  Quinn: { damageType: 'AD', laneStyle: 'SKIRMISH', selfPeel: 2, tankShred: 1, blindSafety: 1, antiHook: 1, earlyPrio: 2 },
  Yasuo: { damageType: 'AD', laneStyle: 'ALL_IN', selfPeel: 2, tankShred: 2, blindSafety: 0, antiHook: 2, earlyPrio: 1 },
  // Common Bot-lane APCs
  Ziggs: { damageType: 'AP', laneStyle: 'WAVECLEAR', selfPeel: 2, tankShred: 1, blindSafety: 3, antiHook: 2, earlyPrio: 3, isApc: true },
  Seraphine: { damageType: 'AP', laneStyle: 'WAVECLEAR', selfPeel: 1, tankShred: 1, blindSafety: 3, antiHook: 1, earlyPrio: 2, isApc: true },
  Karthus: { damageType: 'AP', laneStyle: 'SCALING', selfPeel: 0, tankShred: 2, blindSafety: 2, antiHook: 0, earlyPrio: 2, isApc: true },
  Swain: { damageType: 'AP', laneStyle: 'SKIRMISH', selfPeel: 1, tankShred: 1, blindSafety: 2, antiHook: 1, earlyPrio: 1, isApc: true },
  Hwei: { damageType: 'AP', laneStyle: 'WAVECLEAR', selfPeel: 1, tankShred: 1, blindSafety: 3, antiHook: 1, earlyPrio: 3, isApc: true },
  Veigar: { damageType: 'AP', laneStyle: 'SCALING', selfPeel: 1, tankShred: 1, blindSafety: 2, antiHook: 0, earlyPrio: 0, isApc: true },
  Brand: { damageType: 'AP', laneStyle: 'POKE', selfPeel: 0, tankShred: 3, blindSafety: 1, antiHook: 0, earlyPrio: 2, isApc: true },
  Lux: { damageType: 'AP', laneStyle: 'POKE', selfPeel: 0, tankShred: 0, blindSafety: 2, antiHook: 0, earlyPrio: 3, isApc: true },
  Mel: { damageType: 'AP', laneStyle: 'POKE', selfPeel: 2, tankShred: 1, blindSafety: 3, antiHook: 2, earlyPrio: 2, isApc: true },
  Viktor: { damageType: 'AP', laneStyle: 'WAVECLEAR', selfPeel: 1, tankShred: 2, blindSafety: 2, antiHook: 0, earlyPrio: 2, isApc: true },
  Syndra: { damageType: 'AP', laneStyle: 'POKE', selfPeel: 1, tankShred: 1, blindSafety: 2, antiHook: 1, earlyPrio: 2, isApc: true },
  AurelionSol: { damageType: 'AP', laneStyle: 'SCALING', selfPeel: 1, tankShred: 3, blindSafety: 1, antiHook: 0, earlyPrio: 0, isApc: true },
  Cassiopeia: { damageType: 'AP', laneStyle: 'SKIRMISH', selfPeel: 1, tankShred: 3, blindSafety: 1, antiHook: 0, earlyPrio: 2, isApc: true },
  Heimerdinger: { damageType: 'AP', laneStyle: 'WAVECLEAR', selfPeel: 1, tankShred: 1, blindSafety: 2, antiHook: 1, earlyPrio: 3, isApc: true },
};

export const SUPPORT_PROFILES: Record<string, Partial<GeneralTacticalProfile> & { supportStyle: SupportStyle }> = {
  // Enchanters
  Lulu: { damageType: 'AP', supportStyle: 'ENCHANTER', peelStrength: 3, pickCC: 1, pokeRange: 2 },
  Janna: { damageType: 'AP', supportStyle: 'ENCHANTER', peelStrength: 3, pickCC: 1, pokeRange: 2 },
  Milio: { damageType: 'AP', supportStyle: 'ENCHANTER', peelStrength: 3, pickCC: 1, pokeRange: 2 },
  Nami: { damageType: 'AP', supportStyle: 'ENCHANTER', peelStrength: 2, pickCC: 2, pokeRange: 2 },
  Sona: { damageType: 'AP', supportStyle: 'ENCHANTER', peelStrength: 2, pickCC: 1, pokeRange: 2 },
  Soraka: { damageType: 'AP', supportStyle: 'ENCHANTER', peelStrength: 3, pickCC: 1, pokeRange: 2 },
  Yuumi: { damageType: 'AP', supportStyle: 'ENCHANTER', peelStrength: 2, pickCC: 0, pokeRange: 2 },
  Karma: { damageType: 'AP', supportStyle: 'ENCHANTER', peelStrength: 2, pickCC: 1, pokeRange: 3 },
  Renata: { damageType: 'AP', supportStyle: 'WARDEN', peelStrength: 3, pickCC: 2, pokeRange: 1 },
  Ivern: { damageType: 'AP', supportStyle: 'ENCHANTER', peelStrength: 3, pickCC: 1, pokeRange: 1 },
  // Hook
  Blitzcrank: { damageType: 'AP', supportStyle: 'HOOK', frontlineTank: 2, pickCC: 3, peelStrength: 1, diveThreat: 1 },
  Thresh: { damageType: 'AP', supportStyle: 'HOOK', frontlineTank: 2, pickCC: 3, peelStrength: 3 },
  Nautilus: { damageType: 'AP', supportStyle: 'HOOK', frontlineTank: 3, pickCC: 3, peelStrength: 2, diveThreat: 2 },
  Pyke: { damageType: 'AD', supportStyle: 'HOOK', frontlineTank: 0, pickCC: 3, peelStrength: 0, diveThreat: 3 },
  // Engage
  Leona: { damageType: 'AP', supportStyle: 'ENGAGE', frontlineTank: 3, pickCC: 3, peelStrength: 2, diveThreat: 2 },
  Alistar: { damageType: 'AP', supportStyle: 'ENGAGE', frontlineTank: 3, pickCC: 3, peelStrength: 3, diveThreat: 2 },
  Rell: { damageType: 'AP', supportStyle: 'ENGAGE', frontlineTank: 3, pickCC: 3, peelStrength: 2, diveThreat: 2 },
  Rakan: { damageType: 'AP', supportStyle: 'ENGAGE', frontlineTank: 1, pickCC: 3, peelStrength: 2, diveThreat: 2 },
  Bard: { damageType: 'AP', supportStyle: 'ENGAGE', frontlineTank: 1, pickCC: 2, peelStrength: 1, pokeRange: 2 },
  Maokai: { damageType: 'AP', supportStyle: 'ENGAGE', frontlineTank: 3, pickCC: 3, peelStrength: 2, diveThreat: 1 },
  Amumu: { damageType: 'AP', supportStyle: 'ENGAGE', frontlineTank: 3, pickCC: 3, peelStrength: 1, diveThreat: 2 },
  Pantheon: { damageType: 'AD', supportStyle: 'ENGAGE', frontlineTank: 1, pickCC: 2, peelStrength: 0, diveThreat: 2 },
  Camille: { damageType: 'AD', supportStyle: 'ENGAGE', frontlineTank: 1, pickCC: 2, peelStrength: 0, diveThreat: 3 },
  Poppy: { damageType: 'AD', supportStyle: 'WARDEN', frontlineTank: 2, pickCC: 2, peelStrength: 3 },
  // Wardens
  Braum: { damageType: 'AP', supportStyle: 'WARDEN', frontlineTank: 3, pickCC: 2, peelStrength: 3 },
  TahmKench: { damageType: 'AP', supportStyle: 'WARDEN', frontlineTank: 3, pickCC: 2, peelStrength: 3 },
  Taric: { damageType: 'AP', supportStyle: 'WARDEN', frontlineTank: 2, pickCC: 2, peelStrength: 3 },
  Shen: { damageType: 'HYBRID', supportStyle: 'WARDEN', frontlineTank: 3, pickCC: 2, peelStrength: 2, diveThreat: 2 },
  // Mage / Poke
  Lux: { damageType: 'AP', supportStyle: 'MAGE_POKE', pickCC: 2, pokeRange: 3, peelStrength: 1 },
  Xerath: { damageType: 'AP', supportStyle: 'MAGE_POKE', pickCC: 1, pokeRange: 3, peelStrength: 0 },
  Velkoz: { damageType: 'AP', supportStyle: 'MAGE_POKE', pickCC: 1, pokeRange: 3, peelStrength: 0 },
  Zyra: { damageType: 'AP', supportStyle: 'MAGE_POKE', pickCC: 2, pokeRange: 3, peelStrength: 1 },
  Brand: { damageType: 'AP', supportStyle: 'MAGE_POKE', pickCC: 1, pokeRange: 2, peelStrength: 0 },
  Morgana: { damageType: 'AP', supportStyle: 'MAGE_POKE', pickCC: 2, pokeRange: 2, peelStrength: 3 },
  Neeko: { damageType: 'AP', supportStyle: 'MAGE_POKE', pickCC: 3, pokeRange: 2, peelStrength: 1, diveThreat: 2 },
  Seraphine: { damageType: 'AP', supportStyle: 'MAGE_POKE', pickCC: 2, pokeRange: 3, peelStrength: 2 },
  Hwei: { damageType: 'AP', supportStyle: 'MAGE_POKE', pickCC: 1, pokeRange: 3, peelStrength: 1 },
  Swain: { damageType: 'AP', supportStyle: 'MAGE_POKE', frontlineTank: 2, pickCC: 2, pokeRange: 2, peelStrength: 0 },
  Zilean: { damageType: 'AP', supportStyle: 'ENCHANTER', pickCC: 2, pokeRange: 2, peelStrength: 3 },
  Mel: { damageType: 'AP', supportStyle: 'MAGE_POKE', pickCC: 1, pokeRange: 3, peelStrength: 1 },
  Elise: { damageType: 'AP', supportStyle: 'ENGAGE', pickCC: 2, pokeRange: 1, diveThreat: 3 },
  Senna: { damageType: 'AD', supportStyle: 'MAGE_POKE', pickCC: 1, pokeRange: 3, peelStrength: 2 },
  Ashe: { damageType: 'AD', supportStyle: 'MAGE_POKE', pickCC: 3, pokeRange: 3, peelStrength: 1 },
};

const GENERAL_OVERRIDES: Record<string, Partial<GeneralTacticalProfile>> = {
  // High Dive / Assassin Threats
  Nocturne: { damageType: 'AD', diveThreat: 3, pickCC: 2, frontlineTank: 1 },
  Vi: { damageType: 'AD', diveThreat: 3, pickCC: 3, frontlineTank: 2 },
  Malphite: { damageType: 'AP', diveThreat: 3, pickCC: 3, frontlineTank: 3 },
  Zed: { damageType: 'AD', diveThreat: 3, pickCC: 0, frontlineTank: 0 },
  Akali: { damageType: 'AP', diveThreat: 3, pickCC: 0, frontlineTank: 0 },
  Talon: { damageType: 'AD', diveThreat: 3, pickCC: 0, frontlineTank: 0 },
  Rengar: { damageType: 'AD', diveThreat: 3, pickCC: 1, frontlineTank: 0 },
  Khazix: { damageType: 'AD', diveThreat: 3, pickCC: 0, frontlineTank: 0 },
  Hecarim: { damageType: 'AD', diveThreat: 3, pickCC: 2, frontlineTank: 2 },
  JarvanIV: { damageType: 'AD', diveThreat: 3, pickCC: 3, frontlineTank: 2 },
  Diana: { damageType: 'AP', diveThreat: 3, pickCC: 2, frontlineTank: 1 },
  Camille: { damageType: 'AD', diveThreat: 3, pickCC: 2, frontlineTank: 1 },
  Fizz: { damageType: 'AP', diveThreat: 3, pickCC: 2, frontlineTank: 0 },
  Leblanc: { damageType: 'AP', diveThreat: 3, pickCC: 2, frontlineTank: 0 },
  Katarina: { damageType: 'AP', diveThreat: 3, pickCC: 0, frontlineTank: 0 },
  Kayn: { damageType: 'AD', diveThreat: 3, pickCC: 1, frontlineTank: 1 },
  Naafiri: { damageType: 'AD', diveThreat: 3, pickCC: 0, frontlineTank: 0 },
  Ambessa: { damageType: 'AD', diveThreat: 3, pickCC: 2, frontlineTank: 2 },
  Yone: { damageType: 'HYBRID', diveThreat: 3, pickCC: 2, frontlineTank: 1 },
  Yasuo: { damageType: 'AD', diveThreat: 2, pickCC: 2, frontlineTank: 0 },
  Irelia: { damageType: 'AD', diveThreat: 3, pickCC: 1, frontlineTank: 1 },
  LeeSin: { damageType: 'AD', diveThreat: 2, pickCC: 2, frontlineTank: 1 },
  Viego: { damageType: 'AD', diveThreat: 2, pickCC: 1, frontlineTank: 1 },
  Sylas: { damageType: 'AP', diveThreat: 3, pickCC: 1, frontlineTank: 1 },
  Ekko: { damageType: 'AP', diveThreat: 3, pickCC: 1, frontlineTank: 0 },
  Evelynn: { damageType: 'AP', diveThreat: 3, pickCC: 2, frontlineTank: 0 },
  Ahri: { damageType: 'AP', diveThreat: 2, pickCC: 2, frontlineTank: 0 },
  Lissandra: { damageType: 'AP', diveThreat: 2, pickCC: 3, frontlineTank: 1 },
  Malzahar: { damageType: 'AP', diveThreat: 1, pickCC: 3, frontlineTank: 0 },
  MonkeyKing: { damageType: 'AD', diveThreat: 3, pickCC: 2, frontlineTank: 2 },
  Jax: { damageType: 'HYBRID', diveThreat: 3, pickCC: 1, frontlineTank: 2 },
  Riven: { damageType: 'AD', diveThreat: 3, pickCC: 2, frontlineTank: 1 },
  Qiyana: { damageType: 'AD', diveThreat: 3, pickCC: 2, frontlineTank: 0 },
  Briar: { damageType: 'AD', diveThreat: 3, pickCC: 2, frontlineTank: 2 },
  XinZhao: { damageType: 'AD', diveThreat: 3, pickCC: 2, frontlineTank: 2 },
  Shaco: { damageType: 'HYBRID', diveThreat: 2, pickCC: 1, frontlineTank: 0 },
  Pantheon: { damageType: 'AD', diveThreat: 3, pickCC: 2, frontlineTank: 1 },
  // Heavy Tanks / Frontliners
  Ornn: { damageType: 'AP', frontlineTank: 3, pickCC: 3, diveThreat: 2 },
  Sion: { damageType: 'AD', frontlineTank: 3, pickCC: 3, diveThreat: 1 },
  DrMundo: { damageType: 'HYBRID', frontlineTank: 3, pickCC: 0, diveThreat: 1 },
  KSante: { damageType: 'AD', frontlineTank: 3, pickCC: 3, diveThreat: 2 },
  Sejuani: { damageType: 'AP', frontlineTank: 3, pickCC: 3, diveThreat: 2 },
  Zac: { damageType: 'AP', frontlineTank: 3, pickCC: 3, diveThreat: 3 },
  Skarner: { damageType: 'AD', frontlineTank: 3, pickCC: 3, diveThreat: 2 },
  Chogath: { damageType: 'AP', frontlineTank: 3, pickCC: 2, diveThreat: 1 },
  Maokai: { damageType: 'AP', frontlineTank: 3, pickCC: 3, diveThreat: 1 },
  Amumu: { damageType: 'AP', frontlineTank: 3, pickCC: 3, diveThreat: 2 },
  Volibear: { damageType: 'HYBRID', frontlineTank: 3, pickCC: 2, diveThreat: 2 },
  Nunu: { damageType: 'AP', frontlineTank: 3, pickCC: 2, diveThreat: 2 },
  Udyr: { damageType: 'HYBRID', frontlineTank: 3, pickCC: 2, diveThreat: 1 },
  Rammus: { damageType: 'AP', frontlineTank: 3, pickCC: 2, diveThreat: 2 },
  Garen: { damageType: 'AD', frontlineTank: 2, pickCC: 1, diveThreat: 1 },
  Darius: { damageType: 'AD', frontlineTank: 2, pickCC: 2, diveThreat: 1 },
  Renekton: { damageType: 'AD', frontlineTank: 2, pickCC: 2, diveThreat: 2 },
  Aatrox: { damageType: 'AD', frontlineTank: 2, pickCC: 2, diveThreat: 2 },
  Mordekaiser: { damageType: 'AP', frontlineTank: 3, pickCC: 1, diveThreat: 1 },
  Nasus: { damageType: 'AD', frontlineTank: 3, pickCC: 1, diveThreat: 1 },
  Gnar: { damageType: 'AD', frontlineTank: 2, pickCC: 2, diveThreat: 2 },
  // Damage overrides for hybrid/AP bruisers/junglers
  Kennen: { damageType: 'AP', diveThreat: 2, pickCC: 2 },
  Rumble: { damageType: 'AP', frontlineTank: 1, diveThreat: 1 },
  Gwen: { damageType: 'AP', frontlineTank: 1, diveThreat: 2 },
  Lillia: { damageType: 'AP', frontlineTank: 1, diveThreat: 2 },
  Shyvana: { damageType: 'HYBRID', frontlineTank: 2, diveThreat: 2 },
  Corki: { damageType: 'HYBRID', pokeRange: 3 },
  Jayce: { damageType: 'AD', pokeRange: 3 },
  Galio: { damageType: 'AP', frontlineTank: 3, pickCC: 3, peelStrength: 2, diveThreat: 2 },
  Gragas: { damageType: 'AP', frontlineTank: 2, pickCC: 2, peelStrength: 2, diveThreat: 2 },
  Taliyah: { damageType: 'AP', pickCC: 2, pokeRange: 2 },
  Orianna: { damageType: 'AP', pickCC: 2, peelStrength: 1, pokeRange: 2 },
  Azir: { damageType: 'AP', pokeRange: 2, peelStrength: 1 },
  Viktor: { damageType: 'AP', pokeRange: 2 },
  Syndra: { damageType: 'AP', pickCC: 2, pokeRange: 2 },
};

// Tactical profiles for Top / Jungle / Mid staples (uses exact DDragon keys)
export const SOLO_PROFILES: Record<string, SoloTacticalProfile> = {
  // Top Lane
  Aatrox: { damageType: 'AD', laneStyle: 'BRUISER', blindSafety: 3, tankShred: 1, selfPeel: 2, earlyPrio: 2 },
  Darius: { damageType: 'AD', laneStyle: 'BRUISER', blindSafety: 1, tankShred: 3, selfPeel: 1, earlyPrio: 3 },
  Garen: { damageType: 'AD', laneStyle: 'BRUISER', blindSafety: 2, tankShred: 2, selfPeel: 2, earlyPrio: 2 },
  Renekton: { damageType: 'AD', laneStyle: 'BRUISER', blindSafety: 3, tankShred: 1, selfPeel: 2, earlyPrio: 3 },
  Ornn: { damageType: 'AP', laneStyle: 'TANK', blindSafety: 3, tankShred: 2, selfPeel: 2, earlyPrio: 1 },
  Malphite: { damageType: 'AP', laneStyle: 'TANK', blindSafety: 1, tankShred: 0, selfPeel: 2, earlyPrio: 1 },
  Sion: { damageType: 'AD', laneStyle: 'TANK', blindSafety: 2, tankShred: 1, selfPeel: 2, earlyPrio: 2 },
  KSante: { damageType: 'AD', laneStyle: 'TANK', blindSafety: 3, tankShred: 2, selfPeel: 3, earlyPrio: 1 },
  Camille: { damageType: 'AD', laneStyle: 'SPLIT', blindSafety: 1, tankShred: 3, selfPeel: 2, earlyPrio: 1 },
  Fiora: { damageType: 'AD', laneStyle: 'SPLIT', blindSafety: 2, tankShred: 3, selfPeel: 2, earlyPrio: 2 },
  Jax: { damageType: 'HYBRID', laneStyle: 'SPLIT', blindSafety: 2, tankShred: 2, selfPeel: 2, earlyPrio: 2 },
  Riven: { damageType: 'AD', laneStyle: 'SKIRMISH', blindSafety: 1, tankShred: 1, selfPeel: 2, earlyPrio: 2 },
  Gwen: { damageType: 'AP', laneStyle: 'SPLIT', blindSafety: 1, tankShred: 3, selfPeel: 2, earlyPrio: 1 },
  Mordekaiser: { damageType: 'AP', laneStyle: 'BRUISER', blindSafety: 1, tankShred: 3, selfPeel: 1, earlyPrio: 2 },
  Sett: { damageType: 'AD', laneStyle: 'BRUISER', blindSafety: 2, tankShred: 2, selfPeel: 2, earlyPrio: 3 },
  Kennen: { damageType: 'AP', laneStyle: 'ENGAGE', blindSafety: 2, tankShred: 1, selfPeel: 2, earlyPrio: 2 },
  Rumble: { damageType: 'AP', laneStyle: 'SKIRMISH', blindSafety: 2, tankShred: 2, selfPeel: 1, earlyPrio: 3 },
  Ambessa: { damageType: 'AD', laneStyle: 'BRUISER', blindSafety: 2, tankShred: 2, selfPeel: 2, earlyPrio: 2 },
  Jayce: { damageType: 'AD', laneStyle: 'POKE', blindSafety: 2, tankShred: 1, selfPeel: 2, earlyPrio: 3 },
  // Jungle
  LeeSin: { damageType: 'AD', laneStyle: 'SKIRMISH', blindSafety: 3, tankShred: 1, selfPeel: 2, earlyPrio: 3 },
  Vi: { damageType: 'AD', laneStyle: 'ENGAGE', blindSafety: 2, tankShred: 2, selfPeel: 2, earlyPrio: 2 },
  JarvanIV: { damageType: 'AD', laneStyle: 'ENGAGE', blindSafety: 3, tankShred: 1, selfPeel: 2, earlyPrio: 3 },
  Nocturne: { damageType: 'AD', laneStyle: 'ASSASSIN', blindSafety: 2, tankShred: 1, selfPeel: 2, earlyPrio: 2 },
  Viego: { damageType: 'AD', laneStyle: 'SKIRMISH', blindSafety: 3, tankShred: 2, selfPeel: 2, earlyPrio: 2 },
  Hecarim: { damageType: 'AD', laneStyle: 'ENGAGE', blindSafety: 2, tankShred: 1, selfPeel: 2, earlyPrio: 2 },
  Kayn: { damageType: 'AD', laneStyle: 'SKIRMISH', blindSafety: 1, tankShred: 2, selfPeel: 2, earlyPrio: 1 },
  Graves: { damageType: 'AD', laneStyle: 'SKIRMISH', blindSafety: 2, tankShred: 1, selfPeel: 2, earlyPrio: 3 },
  Khazix: { damageType: 'AD', laneStyle: 'ASSASSIN', blindSafety: 2, tankShred: 1, selfPeel: 2, earlyPrio: 2 },
  Sejuani: { damageType: 'AP', laneStyle: 'TANK', blindSafety: 3, tankShred: 1, selfPeel: 2, earlyPrio: 2 },
  Zac: { damageType: 'AP', laneStyle: 'TANK', blindSafety: 2, tankShred: 2, selfPeel: 2, earlyPrio: 1 },
  Amumu: { damageType: 'AP', laneStyle: 'TANK', blindSafety: 2, tankShred: 2, selfPeel: 1, earlyPrio: 1 },
  Diana: { damageType: 'AP', laneStyle: 'ENGAGE', blindSafety: 2, tankShred: 1, selfPeel: 1, earlyPrio: 2 },
  Lillia: { damageType: 'AP', laneStyle: 'SKIRMISH', blindSafety: 2, tankShred: 3, selfPeel: 2, earlyPrio: 2 },
  Ekko: { damageType: 'AP', laneStyle: 'ASSASSIN', blindSafety: 2, tankShred: 1, selfPeel: 3, earlyPrio: 1 },
  Evelynn: { damageType: 'AP', laneStyle: 'ASSASSIN', blindSafety: 1, tankShred: 2, selfPeel: 2, earlyPrio: 0 },
  MonkeyKing: { damageType: 'AD', laneStyle: 'ENGAGE', blindSafety: 2, tankShred: 2, selfPeel: 2, earlyPrio: 2 },
  XinZhao: { damageType: 'AD', laneStyle: 'SKIRMISH', blindSafety: 3, tankShred: 1, selfPeel: 2, earlyPrio: 3 },
  Briar: { damageType: 'AD', laneStyle: 'ALL_IN', blindSafety: 1, tankShred: 2, selfPeel: 1, earlyPrio: 2 },
  Skarner: { damageType: 'AD', laneStyle: 'TANK', blindSafety: 3, tankShred: 2, selfPeel: 2, earlyPrio: 2 },
  MasterYi: { damageType: 'AD', laneStyle: 'SCALING', blindSafety: 0, tankShred: 3, selfPeel: 1, earlyPrio: 1 },
  // Mid Lane
  Ahri: { damageType: 'AP', laneStyle: 'SKIRMISH', blindSafety: 3, tankShred: 1, selfPeel: 3, earlyPrio: 2 },
  Orianna: { damageType: 'AP', laneStyle: 'WAVECLEAR', blindSafety: 3, tankShred: 1, selfPeel: 1, earlyPrio: 3 },
  Syndra: { damageType: 'AP', laneStyle: 'POKE', blindSafety: 3, tankShred: 1, selfPeel: 2, earlyPrio: 3 },
  Viktor: { damageType: 'AP', laneStyle: 'WAVECLEAR', blindSafety: 2, tankShred: 2, selfPeel: 1, earlyPrio: 2 },
  Azir: { damageType: 'AP', laneStyle: 'SCALING', blindSafety: 2, tankShred: 3, selfPeel: 3, earlyPrio: 2 },
  Taliyah: { damageType: 'AP', laneStyle: 'WAVECLEAR', blindSafety: 2, tankShred: 1, selfPeel: 2, earlyPrio: 3 },
  Yasuo: { damageType: 'AD', laneStyle: 'SKIRMISH', blindSafety: 1, tankShred: 2, selfPeel: 2, earlyPrio: 2 },
  Yone: { damageType: 'HYBRID', laneStyle: 'SKIRMISH', blindSafety: 2, tankShred: 2, selfPeel: 2, earlyPrio: 1 },
  Zed: { damageType: 'AD', laneStyle: 'ASSASSIN', blindSafety: 2, tankShred: 0, selfPeel: 3, earlyPrio: 2 },
  Akali: { damageType: 'AP', laneStyle: 'ASSASSIN', blindSafety: 2, tankShred: 1, selfPeel: 3, earlyPrio: 1 },
  Katarina: { damageType: 'AP', laneStyle: 'ASSASSIN', blindSafety: 0, tankShred: 0, selfPeel: 2, earlyPrio: 0 },
  Sylas: { damageType: 'AP', laneStyle: 'SKIRMISH', blindSafety: 1, tankShred: 1, selfPeel: 2, earlyPrio: 1 },
  Galio: { damageType: 'AP', laneStyle: 'UTILITY', blindSafety: 2, tankShred: 0, selfPeel: 2, earlyPrio: 2 },
  Lissandra: { damageType: 'AP', laneStyle: 'UTILITY', blindSafety: 2, tankShred: 0, selfPeel: 3, earlyPrio: 2 },
  Leblanc: { damageType: 'AP', laneStyle: 'ASSASSIN', blindSafety: 2, tankShred: 0, selfPeel: 3, earlyPrio: 3 },
  Corki: { damageType: 'HYBRID', laneStyle: 'POKE', blindSafety: 3, tankShred: 1, selfPeel: 2, earlyPrio: 2 },
  Ryze: { damageType: 'AP', laneStyle: 'WAVECLEAR', blindSafety: 2, tankShred: 2, selfPeel: 1, earlyPrio: 3 },
  TwistedFate: { damageType: 'AP', laneStyle: 'UTILITY', blindSafety: 2, tankShred: 0, selfPeel: 1, earlyPrio: 2 },
  Malzahar: { damageType: 'AP', laneStyle: 'WAVECLEAR', blindSafety: 2, tankShred: 2, selfPeel: 2, earlyPrio: 3 },
  Hwei: { damageType: 'AP', laneStyle: 'WAVECLEAR', blindSafety: 3, tankShred: 1, selfPeel: 1, earlyPrio: 3 },
  AurelionSol: { damageType: 'AP', laneStyle: 'SCALING', blindSafety: 1, tankShred: 3, selfPeel: 2, earlyPrio: 0 },
  Aurora: { damageType: 'AP', laneStyle: 'SKIRMISH', blindSafety: 3, tankShred: 1, selfPeel: 2, earlyPrio: 2 },
};

// Popular Chinese/English/Pinyin shorthand aliases for fast 1-second lookup
export const CHAMP_SHORTHAND_ALIASES: Record<string, string[]> = {
  Lulu: ['ll', 'lulu', '露露', '仙灵女巫'],
  Nautilus: ['tt', 'nt', 'naut', '泰坦', '深海泰坦'],
  Blitzcrank: ['jqr', 'bc', 'blitz', '机器人', '布里茨'],
  Thresh: ['cs', 'thresh', '锤石', '魂锁典狱长'],
  Leona: ['rn', 'nm', 'leo', '日女', '女坦', '蕾欧娜'],
  Alistar: ['nt', 'niu', 'ali', '牛头', '老牛'],
  Braum: ['bl', 'braum', '布隆'],
  Janna: ['fn', 'janna', '风女', '迦娜'],
  Milio: ['mlo', 'milio', '米利欧'],
  Nami: ['nm', 'nami', '娜美'],
  Soraka: ['nm', 'srk', '索拉卡', '星妈'],
  Karma: ['sm', 'km', '卡尔玛', '扇子妈'],
  Renata: ['lnt', 'renata', '烈娜塔'],
  Pyke: ['pk', 'pyke', '派克'],
  Rell: ['re', 'rell', '芮尔'],
  Rakan: ['lk', 'rakan', '洛'],
  Lux: ['lks', 'lux', '光辉', '拉克丝'],
  Xerath: ['zls', 'xer', '泽拉斯'],
  Zyra: ['jl', 'zyra', '婕拉'],
  Morgana: ['mgn', 'morg', '莫甘娜'],
  Bard: ['bd', 'bard', '巴德'],
  Yuumi: ['ym', 'mao', '悠米', '猫咪'],
  TahmKench: ['tm', 'tk', '塔姆', '蛤蟆'],
  Sona: ['qn', 'sona', '琴女', '娑娜'],
  Jinx: ['jks', 'jinx', '金克丝', '暴走萝莉'],
  Kaisa: ['ks', 'kaisa', '卡莎'],
  Ezreal: ['ez', '伊泽瑞尔', '探险家', '小黄毛'],
  Caitlyn: ['nj', 'cait', '女警', '凯特琳'],
  Jhin: ['jin', 'jhin', '烬'],
  Lucian: ['lxa', 'luc', '卢锡安', '奥巴马'],
  Ashe: ['hb', 'as', 'ashe', '寒冰', '艾希'],
  Vayne: ['vn', 'we', '薇恩'],
  KogMaw: ['dz', 'kog', '大嘴', '克格莫'],
  Xayah: ['xia', 'xayah', '霞'],
  Sivir: ['lzm', 'sivir', '轮子妈', '希维尔'],
  MissFortune: ['nq', 'mf', '女枪', '赏金'],
  Draven: ['dlw', 'draven', '德莱文'],
  Samira: ['sml', 'samira', '莎弥拉'],
  Nilah: ['nl', 'nilah', '尼菈'],
  Tristana: ['xp', 'trist', '小炮', '崔丝塔娜'],
  Twitch: ['ls', 'twitch', '老鼠', '图奇'],
  Varus: ['wls', 'varus', '韦鲁斯', '维鲁斯'],
  Aphelios: ['efls', 'aph', '厄斐琉斯', '月男'],
  Zeri: ['zl', 'zeri', '泽丽'],
  Smolder: ['sm', 'hxl', '斯莫德', '小火龙'],
  Corki: ['fj', 'corki', '飞机', '库奇'],
  Kalista: ['kls', 'hbz', '滑板鞋', '卡莉丝塔'],
  Ziggs: ['zjs', 'zdr', '炸弹人', '吉格斯'],
  Seraphine: ['slfn', 'sera', '萨勒芬妮', '歌姬'],
  Karthus: ['sg', 'karth', '死歌', '卡尔萨斯'],
  Swain: ['wya', 'swain', '乌鸦', '斯维因'],
  Hwei: ['hw', 'hwei', '彗'],
  Brand: ['hn', 'brand', '火男', '布兰德'],
  Veigar: ['xf', 'veigar', '小法', '维迦'],
  Mel: ['mel', 'ml', '梅尔'],
  Senna: ['sn', 'senna', '赛娜'],
  Yunara: ['ynl', 'yunara', '芸阿娜'],
  // Top / Jungle / Mid shorthands
  LeeSin: ['ms', 'lee', 'leesin', '盲僧', '瞎子', '李青'],
  Yasuo: ['ys', 'yas', 'yasuo', '亚索', '快乐风男'],
  Yone: ['yn', 'yd', 'yone', '永恩'],
  MasterYi: ['js', 'yi', '剑圣', '易大师'],
  Fiora: ['jj', 'fiora', '剑姬', '菲奥娜'],
  Darius: ['ns', 'dar', 'darius', '诺手', '德莱厄斯'],
  Malphite: ['str', 'malph', '石头人', '墨菲特'],
  Ahri: ['hl', 'ahri', '狐狸', '阿狸'],
  Orianna: ['ft', 'ori', 'orianna', '发条', '奥莉安娜'],
  Taliyah: ['yq', 'tal', 'taliyah', '岩雀', '塔莉垭'],
  Katarina: ['kt', 'kat', 'katarina', '卡特', '卡特琳娜'],
  Sylas: ['sls', 'sylas', '塞拉斯'],
  Aatrox: ['jm', 'aat', 'aatrox', '剑魔', '亚托克斯'],
  Renekton: ['ey', 'ren', 'renek', '鳄鱼', '雷克顿'],
  Sett: ['wh', 'sett', '腕豪', '瑟提'],
  JarvanIV: ['hz', 'j4', 'jarvan', '皇子', '嘉文'],
  Nocturne: ['my', 'noc', '梦魇', '魔腾'],
  Zac: ['zk', 'zac', '扎克'],
  Vi: ['wei', 'vi', '蔚'],
  Gwen: ['gn', 'gwen', '格温'],
  Ornn: ['at', 'ornn', '奥恩'],
  Aurora: ['al', 'aurora', '阿萝拉'],
  Jayce: ['jb', 'js', 'jayce', '杰斯'],
  MonkeyKing: ['wk', 'hz', 'wukong', '猴子', '齐天大圣', '悟空'],
  Garen: ['gl', 'garen', '盖伦'],
  Sion: ['se', 'sion', '塞恩'],
  KSante: ['kst', 'ksante', '奎桑提'],
  Camille: ['qml', 'cam', '卡蜜尔', '青钢影'],
  Jax: ['wq', 'jax', '武器', '贾克斯'],
  Riven: ['rw', 'riven', '锐雯'],
  Mordekaiser: ['tn', 'morde', '铁男', '莫德凯撒'],
  Rumble: ['lb', 'rumble', '兰博'],
  Ambessa: ['abs', 'ambessa', '安蓓萨'],
  Viego: ['fj', 'viego', '佛耶戈', '破败王'],
  Kayn: ['ky', 'kayn', '凯隐'],
  Graves: ['ng', 'graves', '男枪', '格雷福斯'],
  Khazix: ['tl', 'khz', '螳螂', '卡兹克'],
  Sejuani: ['zn', 'sej', '猪妹', '瑟庄妮'],
  Amumu: ['mm', 'amumu', '阿木木', '木木'],
  Diana: ['jy', 'diana', '皎月', '黛安娜'],
  Lillia: ['lll', 'lillia', '莉莉娅'],
  Ekko: ['ak', 'ekko', '艾克'],
  Evelynn: ['gf', 'eve', '寡妇', '伊芙琳'],
  XinZhao: ['zx', 'xz', '赵信', '菊花信'],
  Briar: ['bll', 'briar', '贝蕾亚'],
  Skarner: ['xz', 'skarner', '蝎子', '斯卡纳'],
  Syndra: ['xdl', 'syndra', '辛德拉', '球女'],
  Viktor: ['wkt', 'vik', '维克托', '三只手'],
  Azir: ['sj', 'azir', '沙皇', '阿兹尔'],
  Zed: ['jie', 'zed', '劫'],
  Akali: ['akl', 'akali', '阿卡丽'],
  Galio: ['jla', 'galio', '加里奥'],
  Lissandra: ['bn', 'liss', '冰女', '丽桑卓'],
  Leblanc: ['yj', 'lb', '妖姬', '乐芙兰'],
  Ryze: ['rz', 'ryze', '瑞兹', '光头'],
  TwistedFate: ['kp', 'tf', '卡牌', '崔斯特'],
  Malzahar: ['mzh', 'malz', '玛尔扎哈', '蚂蚱'],
  AurelionSol: ['lw', 'asol', '龙王', '奥瑞利安索尔'],
};

export function inferDamageTypeFromDDragon(tags: string[], isApc?: boolean): DamageType {
  if (isApc) return 'AP';
  if (tags.includes('Mage') && !tags.includes('Marksman') && !tags.includes('Fighter') && !tags.includes('Assassin')) {
    return 'AP';
  }
  if (tags.includes('Marksman') || tags.includes('Fighter')) return 'AD';
  if (tags.includes('Mage')) return 'AP';
  if (tags.includes('Support') && !tags.includes('Marksman')) return 'AP';
  return 'AD';
}

export function getChampTags(champ: PatchChampionInfo): CombinedChampTags {
  const tags = champ.tags || [];
  const botStats = champ.roleStats?.BOTTOM ?? champ.adcStats;
  const base: GeneralTacticalProfile = {
    damageType: inferDamageTypeFromDDragon(tags, botStats?.isApc),
    diveThreat: tags.includes('Assassin') ? 2 : tags.includes('Fighter') ? 1 : 0,
    frontlineTank: tags.includes('Tank') ? 2 : tags.includes('Fighter') ? 1 : 0,
    pickCC: tags.includes('Tank') ? 1 : 0,
    peelStrength: tags.includes('Support') ? 1 : 0,
    pokeRange: tags.includes('Mage') ? 2 : 0,
  };

  const sup = SUPPORT_PROFILES[champ.key];
  if (sup) {
    Object.assign(base, sup);
  }
  const gen = GENERAL_OVERRIDES[champ.key];
  if (gen) {
    Object.assign(base, gen);
  }

  let bot = BOT_PROFILES[champ.key];
  if (!bot && botStats) {
    const isApc = botStats.isApc || (tags.includes('Mage') && !tags.includes('Marksman'));
    bot = {
      damageType: isApc ? 'AP' : 'AD',
      laneStyle: isApc ? 'WAVECLEAR' : 'SKIRMISH',
      selfPeel: 1,
      tankShred: isApc ? 1 : 2,
      blindSafety: 1,
      antiHook: 0,
      earlyPrio: 1,
      isApc,
    };
  }

  if (bot) {
    base.damageType = bot.damageType;
  }

  let solo = SOLO_PROFILES[champ.key];
  if (solo?.damageType && !bot) {
    base.damageType = solo.damageType;
  }
  if (!solo) {
    if (bot) {
      solo = {
        damageType: bot.damageType,
        laneStyle: bot.laneStyle,
        blindSafety: bot.blindSafety,
        tankShred: bot.tankShred,
        selfPeel: bot.selfPeel,
        earlyPrio: bot.earlyPrio,
      };
    } else if (sup) {
      const laneStyle =
        sup.supportStyle === 'ENGAGE' || sup.supportStyle === 'HOOK'
          ? 'ENGAGE'
          : sup.supportStyle === 'MAGE_POKE'
            ? 'POKE'
            : 'UTILITY';
      solo = {
        damageType: sup.damageType ?? base.damageType,
        laneStyle,
        blindSafety: sup.supportStyle === 'HOOK' ? 1 : 2,
        tankShred: 0,
        selfPeel: (sup.peelStrength ?? 1) >= 3 ? 2 : 1,
        earlyPrio: (sup.pokeRange ?? 0) >= 3 ? 2 : 1,
      };
    } else {
      const isTank = tags.includes('Tank');
      const isAssassin = tags.includes('Assassin');
      const isMage = tags.includes('Mage');
      const isFighter = tags.includes('Fighter');
      const isMarksman = tags.includes('Marksman');
      const laneStyle = isTank
        ? 'TANK'
        : isAssassin
          ? 'ASSASSIN'
          : isMage
            ? 'WAVECLEAR'
            : isFighter
              ? 'BRUISER'
              : isMarksman
                ? 'SCALING'
                : 'SKIRMISH';
      solo = {
        damageType: base.damageType,
        laneStyle,
        blindSafety: isTank ? 2 : isMage ? 2 : isAssassin ? 1 : 1,
        tankShred: isMarksman ? 2 : isFighter ? 1 : 0,
        selfPeel: isAssassin ? 2 : isTank ? 2 : 1,
        earlyPrio: isMage || isFighter ? 2 : 1,
      };
    }
  }

  return { ...base, bot, solo };
}

export const SUMMONER_SPELL_NAMES_ZH: Record<number, string> = {
  1: '净化',
  3: '虚弱',
  4: '闪现',
  6: '疾跑',
  7: '治疗',
  11: '惩戒',
  12: '传送',
  14: '点燃',
  21: '屏障',
};

export function formatLaneStyleZh(style: string): string {
  switch (style) {
    case 'POKE':
      return '消耗压线';
    case 'ALL_IN':
      return '强开对拼';
    case 'SCALING':
      return '大核发育';
    case 'WAVECLEAR':
      return '清线稳守';
    case 'UTILITY':
      return '功能开团';
    case 'SKIRMISH':
      return '拉扯团战';
    case 'TANK':
      return '前排坦克';
    case 'BRUISER':
      return '重装战士';
    case 'ASSASSIN':
      return '刺客切入';
    case 'SPLIT':
      return '单带牵制';
    case 'ENGAGE':
      return '强开团战';
    default:
      return '综合';
  }
}

export function formatSupportStyleZh(style?: SupportStyle): string {
  switch (style) {
    case 'ENCHANTER':
      return '软辅保排';
    case 'ENGAGE':
      return '强开硬辅';
    case 'HOOK':
      return '钩子先手';
    case 'MAGE_POKE':
      return '消耗法辅';
    case 'WARDEN':
      return '反手护卫';
    default:
      return '辅助';
  }
}

export function searchChampions(
  query: string,
  champions: PatchChampionInfo[],
  limit = 12,
): PatchChampionInfo[] {
  const q = query.trim().toLowerCase();
  if (!q) return champions.slice(0, limit);

  const scored: Array<{ champ: PatchChampionInfo; score: number }> = [];
  for (const c of champions) {
    let score = 0;
    const en = c.enName.toLowerCase();
    const zh = c.zhName.toLowerCase();
    const key = c.key.toLowerCase();
    const aliases = c.aliases.map((a) => a.toLowerCase());

    if (en === q || zh === q || key === q || aliases.includes(q)) {
      score = 100;
    } else if (en.startsWith(q) || zh.startsWith(q) || aliases.some((a) => a.startsWith(q))) {
      score = 80;
    } else if (en.includes(q) || zh.includes(q) || key.includes(q) || aliases.some((a) => a.includes(q))) {
      score = 50;
    } else if (c.zhTitle.toLowerCase().includes(q)) {
      score = 30;
    }
    if (score > 0) scored.push({ champ: c, score });
  }

  return scored
    .sort((a, b) => b.score - a.score || a.champ.enName.localeCompare(b.champ.enName))
    .slice(0, limit)
    .map((x) => x.champ);
}
