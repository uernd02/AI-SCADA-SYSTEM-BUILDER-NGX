// MERGE AI SCADA — Pure Web Audio API Industrial Alarm Horn / Siren Adapter.
// STRICTLY INFRASTRUCTURE LAYER: zero business logic, zero alarm IDs, zero HTTP, zero DOM UI.
// Zero external dependencies or audio asset files (100% offline-safe for plant PCs & exported ZIPs).

import { AUDIO_STATUS } from './hornDomain.js';

const GESTURE_EVENTS = Object.freeze(['pointerdown', 'keydown', 'click', 'touchstart']);
const ATTACK_SEC = 0.014;
const RELEASE_SEC = 0.022;
const STOP_FADE_SEC = 0.025;
const LOWPASS_CUTOFF_HZ = 2400;

function resolveDefaultAudioContextCtor() {
  if (typeof window === 'undefined') return null;
  return window.AudioContext || window.webkitAudioContext || null;
}

/**
 * Create a self-contained Web Audio API industrial horn synthesizer.
 *
 * @param {{
 *   onStatusChange?: ((status: 'ready' | 'locked' | 'unsupported') => void) | null,
 *   audioContextFactory?: (() => AudioContext) | null,
 * }} [options]
 */
export function createAlarmSirenAudio({
  onStatusChange = null,
  audioContextFactory = null,
} = {}) {
  let destroyed = false;
  let ctx = null;
  let masterGain = null;
  let masterFilter = null;
  let cycleTimer = null;
  let currentProfile = null;
  let playingProfileId = null;
  let gestureListenersAttached = false;

  const activeOscillators = new Set();
  const activeGainNodes = new Set();

  const hasWebAudio = typeof audioContextFactory === 'function' || Boolean(resolveDefaultAudioContextCtor());
  let status = hasWebAudio ? AUDIO_STATUS.READY : AUDIO_STATUS.UNSUPPORTED;

  function emitStatus(nextStatus) {
    if (status === nextStatus) return;
    status = nextStatus;
    if (typeof onStatusChange === 'function' && !destroyed) {
      try {
        onStatusChange(status);
      } catch {
        // Never allow observer errors to break audio engine
      }
    }
  }

  function ensureContext() {
    if (destroyed) return null;
    if (!hasWebAudio) {
      emitStatus(AUDIO_STATUS.UNSUPPORTED);
      return null;
    }
    if (ctx && ctx.state !== 'closed') {
      return ctx;
    }
    try {
      if (typeof audioContextFactory === 'function') {
        ctx = audioContextFactory();
      } else {
        const Ctor = resolveDefaultAudioContextCtor();
        if (!Ctor) {
          emitStatus(AUDIO_STATUS.UNSUPPORTED);
          return null;
        }
        ctx = new Ctor();
      }

      masterGain = ctx.createGain();
      masterGain.gain.value = 0.0001;

      if (typeof ctx.createBiquadFilter === 'function') {
        masterFilter = ctx.createBiquadFilter();
        masterFilter.type = 'lowpass';
        masterFilter.frequency.value = LOWPASS_CUTOFF_HZ;
        masterFilter.Q.value = 1.1;
        masterGain.connect(masterFilter);
        masterFilter.connect(ctx.destination);
      } else {
        masterFilter = null;
        masterGain.connect(ctx.destination);
      }

      if (typeof ctx.addEventListener === 'function') {
        ctx.addEventListener('statechange', handleContextStateChange);
      }
      return ctx;
    } catch {
      ctx = null;
      masterGain = null;
      masterFilter = null;
      emitStatus(AUDIO_STATUS.UNSUPPORTED);
      return null;
    }
  }

  function handleContextStateChange() {
    if (destroyed || !ctx) return;
    if (ctx.state === 'running') {
      emitStatus(AUDIO_STATUS.READY);
      detachGestureListeners();
      if (currentProfile && playingProfileId !== currentProfile.id) {
        startCycle(currentProfile);
      }
    } else if (ctx.state === 'suspended') {
      if (currentProfile) {
        emitStatus(AUDIO_STATUS.LOCKED);
        attachGestureListeners();
      }
    }
  }

  function clearCycleTimer() {
    if (cycleTimer !== null) {
      clearInterval(cycleTimer);
      cycleTimer = null;
    }
  }

  function stopActiveNodes() {
    const now = ctx ? ctx.currentTime : 0;
    const stopAt = now + STOP_FADE_SEC + 0.005;

    for (const gn of activeGainNodes) {
      try {
        if (ctx && gn.gain) {
          gn.gain.cancelScheduledValues(now);
          const cur = Number.isFinite(gn.gain.value) ? Math.max(0.0001, gn.gain.value) : 0.0001;
          gn.gain.setValueAtTime(cur, now);
          gn.gain.linearRampToValueAtTime(0.0001, now + STOP_FADE_SEC);
        }
      } catch {
        // Ignore gain fade errors during stop
      }
    }
    activeGainNodes.clear();

    for (const osc of activeOscillators) {
      try {
        osc.stop(stopAt);
      } catch {
        try { osc.stop(); } catch {}
      }
    }
    activeOscillators.clear();
  }

  function scheduleSingleCycle(profile) {
    if (destroyed || !profile || !ctx || !masterGain || ctx.state !== 'running') {
      return;
    }
    const steps = Array.isArray(profile.steps) ? profile.steps : [];
    if (steps.length === 0) return;

    const baseTime = ctx.currentTime + 0.015;
    const targetMaster = Number.isFinite(Number(profile.masterGain))
      ? Math.max(0.02, Math.min(0.45, Number(profile.masterGain)))
      : 0.18;

    try {
      masterGain.gain.cancelScheduledValues(baseTime);
      masterGain.gain.setValueAtTime(targetMaster, baseTime);
    } catch {
      // Fallback for minimal mock gain nodes
      masterGain.gain.value = targetMaster;
    }

    for (const step of steps) {
      const offsetSec = Math.max(0, Number(step.offsetMs || 0) / 1000);
      const durSec = Math.max(0.05, Number(step.durationMs || 200) / 1000);
      const freqHz = Number(step.freqHz || 800);
      const stepGain = Math.max(0.05, Math.min(1.0, Number(step.gain || 0.85)));
      const waveform = String(step.waveform || 'triangle');
      const harmonicHz = Number(step.harmonicHz || 0);
      const harmonicGain = Math.max(0, Math.min(0.5, Number(step.harmonicGain || 0)));

      const tStart = baseTime + offsetSec;
      const tEnd = tStart + durSec;
      const tAttack = Math.min(tStart + ATTACK_SEC, tStart + durSec * 0.35);
      const tReleaseStart = Math.max(tAttack, tEnd - RELEASE_SEC);

      spawnToneOscillator({
        freqHz,
        waveform,
        peakGain: stepGain,
        tStart,
        tAttack,
        tReleaseStart,
        tEnd,
      });

      if (harmonicHz > 0 && harmonicGain > 0) {
        spawnToneOscillator({
          freqHz: harmonicHz,
          waveform: 'sine',
          peakGain: stepGain * harmonicGain,
          tStart,
          tAttack,
          tReleaseStart,
          tEnd,
        });
      }
    }
  }

  function spawnToneOscillator({ freqHz, waveform, peakGain, tStart, tAttack, tReleaseStart, tEnd }) {
    if (!ctx || !masterGain) return;
    try {
      const osc = ctx.createOscillator();
      const env = ctx.createGain();

      osc.type = waveform;
      osc.frequency.setValueAtTime(freqHz, tStart);

      env.gain.setValueAtTime(0.0001, tStart);
      env.gain.linearRampToValueAtTime(peakGain, tAttack);
      env.gain.setValueAtTime(peakGain, tReleaseStart);
      env.gain.linearRampToValueAtTime(0.0001, tEnd);

      osc.connect(env);
      env.connect(masterGain);

      activeOscillators.add(osc);
      activeGainNodes.add(env);

      osc.onended = () => {
        activeOscillators.delete(osc);
        activeGainNodes.delete(env);
        try { osc.disconnect(); } catch {}
        try { env.disconnect(); } catch {}
      };

      osc.start(tStart);
      osc.stop(tEnd + 0.01);
    } catch {
      // Ignore individual oscillator scheduling errors
    }
  }

  function startCycle(profile) {
    if (destroyed || !profile) return;
    clearCycleTimer();
    stopActiveNodes();
    playingProfileId = profile.id;

    scheduleSingleCycle(profile);
    const intervalMs = Math.max(400, Number(profile.cycleMs || 1500));
    cycleTimer = setInterval(() => {
      if (destroyed || !currentProfile) {
        clearCycleTimer();
        return;
      }
      if (!ctx || ctx.state !== 'running') {
        clearCycleTimer();
        playingProfileId = null;
        if (ctx && ctx.state === 'suspended') {
          emitStatus(AUDIO_STATUS.LOCKED);
          attachGestureListeners();
        }
        return;
      }
      scheduleSingleCycle(currentProfile);
    }, intervalMs);
  }

  async function tryResumeAndPlay({ fromUserGesture = false } = {}) {
    if (destroyed || !hasWebAudio) return false;
    const audioCtx = ensureContext();
    if (!audioCtx) return false;

    if (audioCtx.state === 'running') {
      emitStatus(AUDIO_STATUS.READY);
      detachGestureListeners();
      if (currentProfile && playingProfileId !== currentProfile.id) {
        startCycle(currentProfile);
      }
      return true;
    }

    // In Chromium/Edge, AudioContext.resume() called outside a user gesture may stay pending
    // indefinitely without settling. Immediately mark LOCKED & arm gesture listeners so UI
    // reflects autoplay lock right away and a real user click can always call resume().
    if (!fromUserGesture) {
      if (currentProfile) {
        emitStatus(AUDIO_STATUS.LOCKED);
      }
      attachGestureListeners();
    }

    let resumePromise;
    try {
      resumePromise = audioCtx.resume();
    } catch {
      if (currentProfile) emitStatus(AUDIO_STATUS.LOCKED);
      attachGestureListeners();
      return false;
    }

    // Race against a brief probe timeout so non-gesture suspended contexts never stall callers,
    // while keeping a .then() handler attached in case resume() settles later.
    let probeTimer = null;
    const settled = await Promise.race([
      Promise.resolve(resumePromise).then(() => {
        handleContextStateChange();
        return true;
      }, () => false),
      new Promise((resolve) => {
        probeTimer = setTimeout(() => resolve(false), fromUserGesture ? 400 : 120);
      }),
    ]);
    if (probeTimer !== null) {
      clearTimeout(probeTimer);
    }

    if (destroyed || !ctx) return false;
    if (ctx.state === 'running') {
      emitStatus(AUDIO_STATUS.READY);
      detachGestureListeners();
      if (currentProfile && playingProfileId !== currentProfile.id) {
        startCycle(currentProfile);
      }
      return true;
    }

    if (!settled && currentProfile) {
      emitStatus(AUDIO_STATUS.LOCKED);
    }
    attachGestureListeners();
    return false;
  }

  function handleUserGesture() {
    if (destroyed) {
      detachGestureListeners();
      return;
    }
    void tryResumeAndPlay({ fromUserGesture: true });
  }

  function attachGestureListeners() {
    if (gestureListenersAttached || destroyed || typeof document === 'undefined') return;
    gestureListenersAttached = true;
    for (const evtName of GESTURE_EVENTS) {
      document.addEventListener(evtName, handleUserGesture, { capture: true, passive: true });
    }
  }

  function detachGestureListeners() {
    if (!gestureListenersAttached || typeof document === 'undefined') return;
    gestureListenersAttached = false;
    for (const evtName of GESTURE_EVENTS) {
      document.removeEventListener(evtName, handleUserGesture, { capture: true });
    }
  }

  // Eagerly arm user-gesture unlock so the first click/keypress unlocks Web Audio silently
  if (hasWebAudio) {
    attachGestureListeners();
  }

  return {
    /**
     * Start or update the active siren tone profile, or pass `null` to stop playback immediately.
     *
     * @param {Record<string, any> | null} profile
     */
    setProfile(profile) {
      if (destroyed) return;
      if (!profile) {
        currentProfile = null;
        playingProfileId = null;
        clearCycleTimer();
        stopActiveNodes();
        return;
      }

      const nextId = String(profile.id || 'default');
      const isSamePlaying =
        currentProfile &&
        currentProfile.id === nextId &&
        playingProfileId === nextId &&
        cycleTimer !== null &&
        ctx &&
        ctx.state === 'running';

      currentProfile = profile;
      if (isSamePlaying) {
        return;
      }

      if (!hasWebAudio) {
        emitStatus(AUDIO_STATUS.UNSUPPORTED);
        return;
      }

      const audioCtx = ensureContext();
      if (!audioCtx) return;

      if (audioCtx.state === 'running') {
        emitStatus(AUDIO_STATUS.READY);
        startCycle(profile);
      } else {
        void tryResumeAndPlay();
      }
    },

    /**
     * Explicit user-triggered audio unlock (for browser autoplay policy recovery).
     */
    async unlock() {
      return tryResumeAndPlay({ fromUserGesture: true });
    },

    /**
     * Stop playback immediately without destroying the audio engine.
     */
    stop() {
      currentProfile = null;
      playingProfileId = null;
      clearCycleTimer();
      stopActiveNodes();
    },

    /**
     * Return current audio engine readiness status ('ready' | 'locked' | 'unsupported').
     */
    getStatus() {
      return status;
    },

    /**
     * Cleanly release all timers, listeners, oscillators, and AudioContext.
     */
    destroy() {
      if (destroyed) return;
      destroyed = true;
      currentProfile = null;
      playingProfileId = null;
      clearCycleTimer();
      stopActiveNodes();
      detachGestureListeners();
      if (ctx) {
        try {
          if (typeof ctx.removeEventListener === 'function') {
            ctx.removeEventListener('statechange', handleContextStateChange);
          }
          if (ctx.state !== 'closed' && typeof ctx.close === 'function') {
            void ctx.close().catch(() => {});
          }
        } catch {
          // Ignore AudioContext close error
        }
        ctx = null;
        masterGain = null;
        masterFilter = null;
      }
    },
  };
}
