// Clock Port — allows deterministic time control in security & expiry tests.

export function createSystemClock() {
  return Object.freeze({
    nowMs: () => Date.now(),
    nowIso: () => new Date().toISOString(),
  });
}

export function assertClockPort(clock) {
  if (!clock || typeof clock.nowMs !== 'function' || typeof clock.nowIso !== 'function') {
    throw new Error('ClockPort requires nowMs() and nowIso() functions.');
  }
  return clock;
}
