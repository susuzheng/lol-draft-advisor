/**
 * Coach voice player (renderer, main window only).
 *
 * - Sequential HTML5 <audio> playback of base64 MP3 chunks (Google zh TTS from main),
 *   reusing a prefetched next-chunk <audio> element for near-seamless sentence stitching.
 * - One voice at a time. A higher-priority utterance (lower number) or `interruptLower`
 *   fades the current one out over ~110ms via a tray-safe timer (never stalled by rAF
 *   throttling when the main window is hidden/minimized); equal/lower priority waits in
 *   a depth-1 pending slot (newest wins among equals, higher priority never displaced).
 * - Warm filtered two-note rising fifth brass chime before proactive lines (payload.earcon).
 * - Fallback: window.speechSynthesis with a zh voice when no MP3 chunks arrived;
 *   if the OS has voices but none Chinese, stay silent (the pill still carries the line).
 */
import type { TtsAudioPayload } from '../shared/coachTypes';

const FADE_MS = 110;
const FADE_STEP_MS = 16;
const EARCON_LEAD_MS = 230;

interface ActivePlayback {
  payload: TtsAudioPayload;
  gen: number;
  audio: HTMLAudioElement | null;
  nextAudio: HTMLAudioElement | null;
  nextIndex: number;
  usingSynth: boolean;
}

let active: ActivePlayback | null = null;
let pending: TtsAudioPayload | null = null;
let generation = 0;
let audioCtx: AudioContext | null = null;
let startTimer: number | null = null;

function clamp(n: number, lo: number, hi: number): number {
  if (!Number.isFinite(n)) return lo;
  return Math.min(hi, Math.max(lo, n));
}

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  try {
    if (!audioCtx) {
      const Ctor =
        window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      audioCtx = new Ctor();
    }
    if (audioCtx.state === 'suspended') void audioCtx.resume().catch(() => undefined);
    return audioCtx;
  } catch {
    return null;
  }
}

/**
 * Warm filtered two-note rising fifth brass chime (D5 -> A5) routed through a gentle
 * 2400 Hz low-pass filter with 10ms lookahead to prevent cold-start clicks on headsets.
 */
export function playEarcon(volume = 0.6): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const basePeak = 0.065 * clamp(volume, 0, 1);
    if (basePeak <= 0.0002) return;

    // 10ms lookahead eliminates Chromium WebAudio cold-start pop.
    const now = ctx.currentTime + 0.01;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(2400, now);
    filter.Q.setValueAtTime(0.7, now);
    filter.connect(ctx.destination);

    const scheduleNote = (
      offsetSec: number,
      attackSec: number,
      releaseSec: number,
      noteGain: number,
      partials: Array<{ freq: number; ratio: number }>,
      cleanupOnEnd: boolean,
    ) => {
      const t0 = now + offsetSec;
      const env = ctx.createGain();
      const peak = Math.max(basePeak * noteGain, 0.0002);
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(peak, t0 + attackSec);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + attackSec + releaseSec);
      env.connect(filter);

      partials.forEach((p, idx) => {
        const osc = ctx.createOscillator();
        const pg = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(p.freq, t0);
        pg.gain.setValueAtTime(p.ratio, t0);
        osc.connect(pg);
        pg.connect(env);
        osc.start(t0);
        const stopAt = t0 + attackSec + releaseSec + 0.025;
        osc.stop(stopAt);
        if (cleanupOnEnd && idx === 0) {
          osc.onended = () => {
            try {
              env.disconnect();
              filter.disconnect();
            } catch {
              // ignore
            }
          };
        }
      });
    };

    // Note 1: D5 (587.33 Hz) + soft A5 fifth + subtle D6 shimmer
    scheduleNote(
      0,
      0.012,
      0.17,
      1.0,
      [
        { freq: 587.33, ratio: 1.0 },
        { freq: 880.0, ratio: 0.22 },
        { freq: 1174.66, ratio: 0.08 },
      ],
      false,
    );

    // Note 2 (+72ms): A5 (880.00 Hz) + soft E6 shimmer — serene rising fifth
    scheduleNote(
      0.072,
      0.01,
      0.21,
      0.92,
      [
        { freq: 880.0, ratio: 1.0 },
        { freq: 1318.51, ratio: 0.18 },
      ],
      true,
    );
  } catch {
    // Earcon is decorative; never throw.
  }
}

function disposeAudio(audio: HTMLAudioElement | null): void {
  if (!audio) return;
  audio.onended = null;
  audio.onerror = null;
  try {
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
  } catch {
    // ignore
  }
}

/**
 * Tray-safe smooth ease-out fade using setInterval (never stalled by rAF throttling
 * when the main Electron window is hidden or minimized to tray mid-match).
 */
function fadeOutAndPause(audio: HTMLAudioElement): void {
  audio.onended = null;
  audio.onerror = null;
  const startVol = clamp(audio.volume, 0, 1);
  if (startVol <= 0.001 || audio.paused) {
    disposeAudio(audio);
    return;
  }
  const startedAt = performance.now();
  const timer = window.setInterval(() => {
    const t = Math.min(1, (performance.now() - startedAt) / FADE_MS);
    if (t >= 1) {
      window.clearInterval(timer);
      disposeAudio(audio);
      return;
    }
    const remaining = 1 - t;
    audio.volume = clamp(startVol * remaining * remaining, 0, 1);
  }, FADE_STEP_MS);
}

function cancelSynth(): void {
  try {
    window.speechSynthesis?.cancel();
  } catch {
    // ignore
  }
}

function clearStartTimer(): void {
  if (startTimer !== null) {
    window.clearTimeout(startTimer);
    startTimer = null;
  }
}

/** Stop the current utterance (fading), keep `pending` untouched. */
function haltActive(fade: boolean): void {
  clearStartTimer();
  const cur = active;
  active = null;
  generation += 1;
  if (!cur) return;
  disposeAudio(cur.nextAudio);
  if (cur.audio) {
    if (fade) fadeOutAndPause(cur.audio);
    else disposeAudio(cur.audio);
  }
  if (cur.usingSynth) cancelSynth();
}

function finish(gen: number): void {
  if (!active || active.gen !== gen) return;
  disposeAudio(active.nextAudio);
  active = null;
  const next = pending;
  pending = null;
  if (next) start(next);
}

function pickZhVoice(): SpeechSynthesisVoice | null | 'none' {
  const synth = window.speechSynthesis;
  if (!synth) return 'none';
  const voices = synth.getVoices();
  if (voices.length === 0) return null; // not loaded yet → let the engine pick by lang
  const zh = voices.find((v) => /^zh[-_](CN|Hans)/i.test(v.lang)) ?? voices.find((v) => /^zh/i.test(v.lang));
  return zh ?? 'none';
}

function speakWithSynth(payload: TtsAudioPayload, gen: number): void {
  const text = payload.fallbackText.trim();
  const voice = typeof window !== 'undefined' && window.speechSynthesis ? pickZhVoice() : 'none';
  if (!text || voice === 'none') {
    finish(gen);
    return;
  }
  try {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'zh-CN';
    if (voice) u.voice = voice;
    u.rate = clamp(payload.rate, 0.5, 2);
    u.volume = clamp(payload.volume, 0, 1);
    u.onend = () => finish(gen);
    u.onerror = () => finish(gen);
    if (active && active.gen === gen) active.usingSynth = true;
    window.speechSynthesis.speak(u);
  } catch {
    finish(gen);
  }
}

function createChunkAudio(base64: string, payload: TtsAudioPayload): HTMLAudioElement {
  const audio = new Audio(`data:audio/mpeg;base64,${base64}`);
  audio.preload = 'auto';
  audio.volume = clamp(payload.volume, 0, 1);
  audio.playbackRate = clamp(payload.rate, 0.5, 2);
  (audio as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true;
  return audio;
}

function playChunk(payload: TtsAudioPayload, index: number, gen: number): void {
  if (!active || active.gen !== gen) return;
  if (index >= payload.chunksBase64.length) {
    finish(gen);
    return;
  }

  let audio: HTMLAudioElement;
  if (active.nextAudio && active.nextIndex === index) {
    audio = active.nextAudio;
    active.nextAudio = null;
    active.nextIndex = -1;
    audio.volume = clamp(payload.volume, 0, 1);
    audio.playbackRate = clamp(payload.rate, 0.5, 2);
  } else {
    disposeAudio(active.nextAudio);
    active.nextAudio = null;
    active.nextIndex = -1;
    audio = createChunkAudio(payload.chunksBase64[index], payload);
  }
  active.audio = audio;

  const advance = () => {
    audio.onended = null;
    audio.onerror = null;
    playChunk(payload, index + 1, gen);
  };
  audio.onended = advance;
  audio.onerror = advance;

  // Actually retain and reuse the prefetched next chunk element for seamless stitching.
  if (index + 1 < payload.chunksBase64.length) {
    const pre = createChunkAudio(payload.chunksBase64[index + 1], payload);
    try {
      pre.load();
    } catch {
      // ignore
    }
    active.nextAudio = pre;
    active.nextIndex = index + 1;
  }

  audio.play().catch(() => {
    if (!active || active.gen !== gen) return;
    // Autoplay/decode failure on the very first chunk → fall back to synth for the whole line.
    if (index === 0) speakWithSynth(payload, gen);
    else advance();
  });
}

function start(payload: TtsAudioPayload): void {
  clearStartTimer();
  generation += 1;
  const gen = generation;
  active = { payload, gen, audio: null, nextAudio: null, nextIndex: -1, usingSynth: false };

  const begin = () => {
    startTimer = null;
    if (!active || active.gen !== gen) return;
    if (payload.chunksBase64.length > 0) playChunk(payload, 0, gen);
    else speakWithSynth(payload, gen);
  };

  if (payload.earcon) {
    playEarcon(payload.volume);
    startTimer = window.setTimeout(begin, EARCON_LEAD_MS);
  } else {
    begin();
  }
}

/** Entry point from `advisorApi.onCoachTtsAudio`. */
export function playTtsPayload(payload: TtsAudioPayload): void {
  if (typeof window === 'undefined' || !payload) return;
  const hasContent = payload.chunksBase64.length > 0 || payload.fallbackText.trim().length > 0;
  if (!hasContent) return;

  if (!active) {
    start(payload);
    return;
  }
  const outranks = payload.priority < active.payload.priority;
  if (outranks || (payload.interruptLower && payload.priority <= active.payload.priority)) {
    haltActive(true);
    start(payload);
    return;
  }
  // Depth-1 pending slot: keep the higher priority; among equals, newest wins.
  if (!pending || payload.priority <= pending.priority) pending = payload;
}

/** Hard stop: current voice fades, pending is dropped (used by mute / phase reset). */
export function stopTtsPlayback(): void {
  pending = null;
  haltActive(true);
  cancelSynth();
}

/** True while a coach line is being spoken (or its earcon lead-in is running). */
export function isTtsPlaying(): boolean {
  return active !== null;
}
