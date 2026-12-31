import { contextBridge, ipcRenderer, IpcRendererEvent } from 'electron';
import type {
  COACH_IPC_CHANNELS as SharedCoachIpcChannels,
  CoachStatusState,
  LiveSimAction,
  PillDisplayEvent,
  TtsAudioPayload,
} from '../shared/coachTypes';
import type {
  AdvisorApi,
  AppSettings,
  AppUpdateInfo,
  DraftState,
  LcuStatus,
  LlmStatusEvent,
  PatchSnapshot,
  QuantAnalysisResult,
} from '../shared/types';

// Sandboxed Electron preload scripts (sandbox: true) may ONLY require('electron').
// Keep these channel literals inlined and type-checked against src/shared/coachTypes.ts.
const COACH_IPC_CHANNELS = {
  GET_STATE: 'coach-get-state',
  ASK_NOW: 'coach-ask-now',
  SCAN_AUGMENTS: 'coach-scan-augments',
  TOGGLE_MUTE: 'coach-toggle-mute',
  SPEAK_TEXT: 'coach-speak-text',
  SIM_ACTION: 'coach-sim-action',
  STATE_UPDATED: 'coach-state-updated',
  TTS_AUDIO: 'coach-tts-audio',
  PILL_DISPLAY: 'coach-pill-display',
  ASK_DEBRIEF: 'coach-ask-debrief',
  DISMISS_HABIT: 'coach-dismiss-habit',
  coachAskDebrief: 'coach-ask-debrief',
  coachDismissHabit: 'coach-dismiss-habit',
} as const satisfies typeof SharedCoachIpcChannels;

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, payload: T) => {
    cb(payload);
  };
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

const advisorApi: AdvisorApi = {
  getInitState: () => ipcRenderer.invoke('get-init-state'),
  updateSettings: (partial: Partial<AppSettings>) => ipcRenderer.invoke('update-settings', partial),
  detectClis: () => ipcRenderer.invoke('detect-clis'),
  launchCliSetup: (
    provider: 'agy-cli' | 'codex-cli' | 'claude-cli',
    action: 'install' | 'login',
  ) => ipcRenderer.invoke('launch-cli-setup', provider, action),
  openExternalUrl: (url: string) => ipcRenderer.invoke('open-external-url', url),
  listAgyModels: () => ipcRenderer.invoke('list-agy-models'),
  testLlm: () => ipcRenderer.invoke('test-llm'),
  triggerLlmRerank: (
    draft: DraftState,
    quant: QuantAnalysisResult,
    requestKey: string,
    options?: { manual?: boolean },
  ) => ipcRenderer.invoke('trigger-llm-rerank', draft, quant, requestKey, options),
  cancelLlmRerank: () => ipcRenderer.invoke('cancel-llm-rerank'),
  clearLlmCache: () => ipcRenderer.invoke('clear-llm-cache'),
  syncPatchData: () => ipcRenderer.invoke('sync-patch-data'),
  checkAppUpdate: (force?: boolean): Promise<AppUpdateInfo> => ipcRenderer.invoke('check-app-update', force),
  windowControl: (action: 'minimize' | 'close' | 'toggle-pin') => ipcRenderer.invoke('window-control', action),
  onSettingsUpdated: (cb: (settings: AppSettings) => void) => subscribe<AppSettings>('settings-updated', cb),
  onLcuDraftUpdate: (cb: (draft: DraftState) => void) => subscribe<DraftState>('lcu-draft-update', cb),
  onLcuStatus: (cb: (status: LcuStatus) => void) => subscribe<LcuStatus>('lcu-status', cb),
  onLlmStatus: (cb: (event: LlmStatusEvent) => void) => subscribe<LlmStatusEvent>('llm-status', cb),
  onPatchUpdated: (cb: (patch: PatchSnapshot) => void) => subscribe<PatchSnapshot>('patch-updated', cb),
  getCoachState: () => ipcRenderer.invoke(COACH_IPC_CHANNELS.GET_STATE),
  coachAskNow: () => ipcRenderer.invoke(COACH_IPC_CHANNELS.ASK_NOW),
  coachScanAugments: () => ipcRenderer.invoke(COACH_IPC_CHANNELS.SCAN_AUGMENTS),
  coachToggleMute: () => ipcRenderer.invoke(COACH_IPC_CHANNELS.TOGGLE_MUTE),
  coachSpeakText: (text: string) => ipcRenderer.invoke(COACH_IPC_CHANNELS.SPEAK_TEXT, text),
  coachSimAction: (action: LiveSimAction) => ipcRenderer.invoke(COACH_IPC_CHANNELS.SIM_ACTION, action),
  coachAskDebrief: (question: string) => ipcRenderer.invoke(COACH_IPC_CHANNELS.coachAskDebrief, question),
  coachDismissHabit: (matchId?: string) => ipcRenderer.invoke(COACH_IPC_CHANNELS.coachDismissHabit, matchId),
  onCoachState: (cb: (state: CoachStatusState) => void) =>
    subscribe<CoachStatusState>(COACH_IPC_CHANNELS.STATE_UPDATED, cb),
  onCoachTtsAudio: (cb: (payload: TtsAudioPayload) => void) =>
    subscribe<TtsAudioPayload>(COACH_IPC_CHANNELS.TTS_AUDIO, cb),
  onPillDisplay: (cb: (event: PillDisplayEvent) => void) =>
    subscribe<PillDisplayEvent>(COACH_IPC_CHANNELS.PILL_DISPLAY, cb),
};

contextBridge.exposeInMainWorld('advisorApi', advisorApi);
