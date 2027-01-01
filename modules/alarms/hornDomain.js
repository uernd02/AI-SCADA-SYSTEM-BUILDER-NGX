// Pure ISA-18.2 / IEC 62682 Audible Alarm Horn State Machine & Acoustic Tone Profiles.
// STRICTLY PURE: zero DOM, zero Web Audio API, zero timers, zero fetch, zero cross-module imports.
// Runs identically in browser ES modules and Node.js unit test suites.

import {
  ANNUNCIATOR_SEVERITY_META,
  normalizeAlarmSeverity,
  selectSortedUnackAlarms,
} from './annunciatorDomain.js';

export const HORN_MODES = Object.freeze({
  IDLE: 'IDLE',
  SOUNDING: 'SOUNDING',
  SILENCED: 'SILENCED',
  AUDIO_LOCKED: 'AUDIO_LOCKED',
  UNSUPPORTED: 'UNSUPPORTED',
});

export const AUDIO_STATUS = Object.freeze({
  READY: 'ready',
  LOCKED: 'locked',
  UNSUPPORTED: 'unsupported',
});

/**
 * Declarative ISA-18.2 / EEMUA 191 priority-differentiated industrial horn tone profiles.
 * Pure data descriptors consumed by the Web Audio synthesizer adapter (sirenAudio.js).
 *
 * - CRITICAL (P1): Urgent alternating dual-tone industrial siren (fast cadence, 1.1s cycle)
 * - HIGH     (P2): Distinct double-pulse industrial horn (medium cadence, 1.6s cycle)
 * - MEDIUM   (P3): Calm intermittent dual-chime warning tone (2.8s cycle)
 * - LOW      (P4): Soft periodic advisory chime (4.6s cycle, prevents alarm fatigue)
 */
export const HORN_TONE_PROFILES = Object.freeze({
  critical: Object.freeze({
    id: 'critical',
    priorityCode: 'P1',
    label: 'CRITICAL SIREN',
    cycleMs: 1100,
    masterGain: 0.24,
    steps: Object.freeze([
      Object.freeze({ offsetMs: 0, durationMs: 260, freqHz: 960, harmonicHz: 1440, waveform: 'sawtooth', harmonicGain: 0.22, gain: 0.92 }),
      Object.freeze({ offsetMs: 260, durationMs: 260, freqHz: 720, harmonicHz: 1080, waveform: 'sawtooth', harmonicGain: 0.22, gain: 0.88 }),
      Object.freeze({ offsetMs: 550, durationMs: 260, freqHz: 960, harmonicHz: 1440, waveform: 'sawtooth', harmonicGain: 0.22, gain: 0.92 }),
      Object.freeze({ offsetMs: 810, durationMs: 240, freqHz: 720, harmonicHz: 1080, waveform: 'sawtooth', harmonicGain: 0.22, gain: 0.86 }),
    ]),
  }),
  high: Object.freeze({
    id: 'high',
    priorityCode: 'P2',
    label: 'HIGH HORN',
    cycleMs: 1650,
    masterGain: 0.20,
    steps: Object.freeze([
      Object.freeze({ offsetMs: 0, durationMs: 320, freqHz: 820, harmonicHz: 1230, waveform: 'triangle', harmonicGain: 0.26, gain: 0.90 }),
      Object.freeze({ offsetMs: 420, durationMs: 320, freqHz: 820, harmonicHz: 1230, waveform: 'triangle', harmonicGain: 0.26, gain: 0.88 }),
    ]),
  }),
  medium: Object.freeze({
    id: 'medium',
    priorityCode: 'P3',
    label: 'MEDIUM ALERT',
    cycleMs: 2800,
    masterGain: 0.16,
    steps: Object.freeze([
      Object.freeze({ offsetMs: 0, durationMs: 220, freqHz: 660, harmonicHz: 990, waveform: 'triangle', harmonicGain: 0.14, gain: 0.82 }),
      Object.freeze({ offsetMs: 280, durationMs: 260, freqHz: 520, harmonicHz: 780, waveform: 'sine', harmonicGain: 0.10, gain: 0.76 }),
    ]),
  }),
  low: Object.freeze({
    id: 'low',
    priorityCode: 'P4',
    label: 'LOW ADVISORY',
    cycleMs: 4600,
    masterGain: 0.12,
    steps: Object.freeze([
      Object.freeze({ offsetMs: 0, durationMs: 240, freqHz: 520, harmonicHz: 0, waveform: 'sine', harmonicGain: 0, gain: 0.72 }),
    ]),
  }),
});

/**
 * Resolve declarative tone profile for a severity level.
 *
 * @param {unknown} severity
 * @returns {typeof HORN_TONE_PROFILES.critical | null}
 */
export function getHornToneProfile(severity) {
  if (severity === null || severity === undefined || severity === '') return null;
  const canonical = normalizeAlarmSeverity(severity);
  return HORN_TONE_PROFILES[canonical] || HORN_TONE_PROFILES.high;
}

/**
 * Create initial pure horn state.
 */
export function createInitialHornState() {
  return {
    shouldSound: false,
    silenced: false,
    hasUnack: false,
    activeSeverity: null,
    highestUnackSeverity: null,
    unackCount: 0,
    unsilencedCount: 0,
    silencedIds: new Set(),
    alarms: [],
  };
}

/**
 * Reconcile ISA-18.2 audible horn state against active unacknowledged alarms.
 *
 * Standards Semantics (ANSI/ISA-18.2 & IEC 62682):
 * 1. Horn silencing is strictly independent of visual popup dismissal AND alarm acknowledgment.
 * 2. Closing/dismissing the center popup NEVER silences the horn.
 * 3. Any silenced alarm ID that is acknowledged, shelved, or cleared is pruned immediately so
 *    future re-triggers (new event IDs) ALWAYS sound the horn again.
 * 4. If ANY currently active unacknowledged alarm is NOT in silencedIds, the horn sounds using
 *    the highest priority among the unsilenced active unacknowledged alarms:
 *      - If CRITICAL + HIGH are sounding and CRITICAL is acknowledged, horn automatically steps
 *        down to HIGH; when all unack alarms are acknowledged, horn stops immediately.
 *      - If existing alarms were silenced and a NEW alarm triggers, the horn automatically
 *        re-sounds for the new alarm without requiring manual unmute.
 * 5. If all active unack alarms are in silencedIds, horn stays SILENCED (while hasUnack=true).
 *
 * @param {ReturnType<typeof createInitialHornState>} prevState
 * @param {Array<Record<string, any>>} incomingEvents
 */
export function reconcileHornState(prevState, incomingEvents) {
  const prevSilenced = prevState?.silencedIds instanceof Set ? prevState.silencedIds : new Set();
  const sortedUnack = selectSortedUnackAlarms(incomingEvents);

  if (sortedUnack.length === 0) {
    return createInitialHornState();
  }

  const activeIdSet = new Set(sortedUnack.map((ev) => ev.id));
  const nextSilenced = new Set();
  for (const id of prevSilenced) {
    if (activeIdSet.has(id)) {
      nextSilenced.add(id);
    }
  }

  const unsilenced = [];
  for (const ev of sortedUnack) {
    if (!nextSilenced.has(ev.id)) {
      unsilenced.push(ev);
    }
  }

  const highestUnackSeverity = sortedUnack[0].severity;
  const shouldSound = unsilenced.length > 0;
  const activeSeverity = shouldSound ? unsilenced[0].severity : null;

  return {
    shouldSound,
    silenced: !shouldSound,
    hasUnack: true,
    activeSeverity,
    highestUnackSeverity,
    unackCount: sortedUnack.length,
    unsilencedCount: unsilenced.length,
    silencedIds: nextSilenced,
    alarms: sortedUnack,
  };
}

/**
 * Operator explicitly activates "Silence Horn" (WinCC / ISA-18.2 Horn Acknowledge).
 * Silences all currently active unacknowledged alarms WITHOUT acknowledging them.
 * Any subsequent NEW alarm trigger will automatically re-sound the horn.
 *
 * @param {ReturnType<typeof createInitialHornState>} prevState
 */
export function silenceCurrentHorn(prevState) {
  const alarms = Array.isArray(prevState?.alarms) ? prevState.alarms : [];
  if (alarms.length === 0) {
    return createInitialHornState();
  }
  const nextSilenced = new Set(prevState?.silencedIds instanceof Set ? prevState.silencedIds : []);
  for (const ev of alarms) {
    if (ev && typeof ev.id === 'string' && ev.id) {
      nextSilenced.add(ev.id);
    }
  }
  return {
    shouldSound: false,
    silenced: true,
    hasUnack: true,
    activeSeverity: null,
    highestUnackSeverity: alarms[0].severity,
    unackCount: alarms.length,
    unsilencedCount: 0,
    silencedIds: nextSilenced,
    alarms,
  };
}

/**
 * Explicitly unsilence the horn if unacknowledged alarms still exist.
 *
 * @param {ReturnType<typeof createInitialHornState>} prevState
 */
export function unsilenceHorn(prevState) {
  const alarms = Array.isArray(prevState?.alarms) ? prevState.alarms : [];
  if (alarms.length === 0) {
    return createInitialHornState();
  }
  return {
    shouldSound: true,
    silenced: false,
    hasUnack: true,
    activeSeverity: alarms[0].severity,
    highestUnackSeverity: alarms[0].severity,
    unackCount: alarms.length,
    unsilencedCount: alarms.length,
    silencedIds: new Set(),
    alarms,
  };
}

/**
 * Derive UI presentation state from pure horn state and audio engine status.
 *
 * @param {ReturnType<typeof createInitialHornState>} hornState
 * @param {'ready' | 'locked' | 'unsupported'} audioStatus
 */
export function resolveHornDisplaySnapshot(hornState, audioStatus = AUDIO_STATUS.READY) {
  const st = hornState || createInitialHornState();
  const status = String(audioStatus || AUDIO_STATUS.READY).toLowerCase();

  let mode = HORN_MODES.IDLE;
  if (st.shouldSound) {
    if (status === AUDIO_STATUS.UNSUPPORTED) {
      mode = HORN_MODES.UNSUPPORTED;
    } else if (status === AUDIO_STATUS.LOCKED) {
      mode = HORN_MODES.AUDIO_LOCKED;
    } else {
      mode = HORN_MODES.SOUNDING;
    }
  } else if (st.silenced && st.hasUnack) {
    mode = HORN_MODES.SILENCED;
  }

  const effectiveSev = st.activeSeverity || st.highestUnackSeverity || null;
  const sevMeta = effectiveSev ? (ANNUNCIATOR_SEVERITY_META[effectiveSev] || null) : null;
  const toneProfile = st.shouldSound ? getHornToneProfile(st.activeSeverity) : null;

  return {
    mode,
    shouldSound: Boolean(st.shouldSound),
    silenced: Boolean(st.silenced && st.hasUnack),
    hasUnack: Boolean(st.hasUnack),
    unackCount: Number(st.unackCount || 0),
    unsilencedCount: Number(st.unsilencedCount || 0),
    activeSeverity: st.activeSeverity || null,
    highestUnackSeverity: st.highestUnackSeverity || null,
    priorityCode: sevMeta?.priorityCode || null,
    severityLabel: sevMeta?.label || null,
    toneLabel: toneProfile?.label || null,
    audioStatus: status,
  };
}
