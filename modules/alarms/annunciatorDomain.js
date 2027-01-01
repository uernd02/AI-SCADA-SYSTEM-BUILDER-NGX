// Pure ISA-18.2 / IEC 62682 Global Alarm Annunciator Domain Logic.
// STRICTLY PURE: zero DOM, zero fetch, zero window/document, zero cross-module imports.
// Runs identically in browser ES modules and Node.js unit test suites.

export const ANNUNCIATOR_SEVERITY_RANK = Object.freeze({
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
});

export const ANNUNCIATOR_SEVERITY_META = Object.freeze({
  critical: Object.freeze({ rank: 0, label: 'CRITICAL', priorityCode: 'P1' }),
  high: Object.freeze({ rank: 1, label: 'HIGH', priorityCode: 'P2' }),
  medium: Object.freeze({ rank: 2, label: 'MEDIUM', priorityCode: 'P3' }),
  low: Object.freeze({ rank: 3, label: 'LOW', priorityCode: 'P4' }),
});

export const MAX_AUDIT_COMMENT_LENGTH = 500;

/**
 * Normalize severity/priority string into canonical ISA-18.2 priority bucket.
 *
 * @param {unknown} raw
 * @returns {'critical' | 'high' | 'medium' | 'low'}
 */
export function normalizeAlarmSeverity(raw) {
  const s = String(raw ?? 'high').trim().toLowerCase();
  if (s === 'critical' || s === 'crit') return 'critical';
  if (s === 'high') return 'high';
  if (s === 'medium' || s === 'med' || s === 'warn' || s === 'warning') return 'medium';
  if (s === 'low' || s === 'info' || s === 'diagnostic') return 'low';
  return 'high';
}

/**
 * Compare two unacknowledged alarm events strictly by ISA-18.2 priority:
 *   CRITICAL (P1) -> HIGH (P2) -> MEDIUM (P3) -> LOW (P4),
 *   then most recent raisedAtMs DESC, then event id ASC.
 *
 * @param {Record<string, any>} a
 * @param {Record<string, any>} b
 * @returns {number}
 */
export function compareUnackAlarmsByPriority(a, b) {
  const rankA = ANNUNCIATOR_SEVERITY_RANK[normalizeAlarmSeverity(a?.severity)] ?? 99;
  const rankB = ANNUNCIATOR_SEVERITY_RANK[normalizeAlarmSeverity(b?.severity)] ?? 99;
  if (rankA !== rankB) return rankA - rankB;

  const tsA = Number.isFinite(Number(a?.raisedAtMs)) ? Number(a.raisedAtMs) : 0;
  const tsB = Number.isFinite(Number(b?.raisedAtMs)) ? Number(b.raisedAtMs) : 0;
  if (tsB !== tsA) return tsB - tsA;

  return String(a?.id || '').localeCompare(String(b?.id || ''));
}

/**
 * Filter to valid ACTIVE_UNACK alarm events, deduplicate by event id, and sort strictly by priority.
 *
 * @param {unknown} rawEvents
 * @returns {Array<Record<string, any>>}
 */
export function selectSortedUnackAlarms(rawEvents) {
  if (!Array.isArray(rawEvents) || rawEvents.length === 0) return [];
  const seen = new Set();
  const unack = [];
  for (const ev of rawEvents) {
    if (!ev || typeof ev !== 'object') continue;
    const id = typeof ev.id === 'string' ? ev.id.trim() : '';
    if (!id || seen.has(id)) continue;
    const st = String(ev.state || '').trim().toUpperCase();
    if (st !== 'ACTIVE_UNACK') continue;
    seen.add(id);
    unack.push({
      ...ev,
      id,
      severity: normalizeAlarmSeverity(ev.severity),
      state: 'ACTIVE_UNACK',
    });
  }
  unack.sort(compareUnackAlarmsByPriority);
  return unack;
}

/**
 * Compute per-priority counts and highest active severity for unacknowledged alarms.
 *
 * @param {Array<Record<string, any>>} sortedUnackAlarms
 * @returns {{
 *   total: number,
 *   critical: number,
 *   high: number,
 *   medium: number,
 *   low: number,
 *   highestSeverity: 'critical' | 'high' | 'medium' | 'low' | null,
 * }}
 */
export function computeUnackPrioritySummary(sortedUnackAlarms) {
  const counts = {
    total: 0,
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    highestSeverity: null,
  };
  if (!Array.isArray(sortedUnackAlarms) || sortedUnackAlarms.length === 0) {
    return counts;
  }

  for (const ev of sortedUnackAlarms) {
    const sev = normalizeAlarmSeverity(ev?.severity);
    counts.total += 1;
    counts[sev] += 1;
  }

  if (counts.critical > 0) counts.highestSeverity = 'critical';
  else if (counts.high > 0) counts.highestSeverity = 'high';
  else if (counts.medium > 0) counts.highestSeverity = 'medium';
  else if (counts.low > 0) counts.highestSeverity = 'low';

  return counts;
}

/**
 * Create initial pure annunciator state.
 *
 * @returns {{
 *   isOpen: boolean,
 *   dismissedIds: Set<string>,
 *   alarms: Array<Record<string, any>>,
 *   undismissedIds: Set<string>,
 *   summary: ReturnType<typeof computeUnackPrioritySummary>,
 * }}
 */
export function createInitialAnnunciatorState() {
  return {
    isOpen: false,
    dismissedIds: new Set(),
    alarms: [],
    undismissedIds: new Set(),
    summary: computeUnackPrioritySummary([]),
  };
}

/**
 * Reconcile incoming active unacknowledged alarm events with operator dismissal memory.
 *
 * ISA-18.2 Operational Semantics:
 * - Only ACTIVE_UNACK events trigger the center annunciator.
 * - Dismissed alarm IDs that are no longer ACTIVE_UNACK (acknowledged, shelved, or cleared)
 *   are pruned automatically so future re-triggers (new event IDs) ALWAYS pop up again.
 * - If zero ACTIVE_UNACK alarms remain, the popup closes immediately.
 * - If ANY currently active unacknowledged alarm ID is NOT in dismissedIds, the popup opens
 *   (or stays open) showing the full priority-sorted list (CRITICAL -> HIGH -> MEDIUM -> LOW).
 * - If ALL currently active unacknowledged alarm IDs were explicitly dismissed by the operator,
 *   the popup remains closed until a new alarm event triggers.
 *
 * @param {ReturnType<typeof createInitialAnnunciatorState>} prevState
 * @param {Array<Record<string, any>>} incomingEvents
 */
export function reconcileAnnunciatorState(prevState, incomingEvents) {
  const prevDismissed = prevState?.dismissedIds instanceof Set ? prevState.dismissedIds : new Set();
  const sorted = selectSortedUnackAlarms(incomingEvents);
  const activeIdSet = new Set(sorted.map((a) => a.id));

  // Prune dismissed IDs that have cleared/acked/shelved
  const nextDismissed = new Set();
  for (const id of prevDismissed) {
    if (activeIdSet.has(id)) {
      nextDismissed.add(id);
    }
  }

  const undismissedIds = new Set();
  for (const ev of sorted) {
    if (!nextDismissed.has(ev.id)) {
      undismissedIds.add(ev.id);
    }
  }

  const isOpen = sorted.length > 0 && undismissedIds.size > 0;
  const summary = computeUnackPrioritySummary(sorted);

  return {
    isOpen,
    dismissedIds: nextDismissed,
    alarms: sorted,
    undismissedIds,
    summary,
  };
}

/**
 * Operator explicitly closes/dismisses the center blinking alert WITHOUT acknowledging.
 * Records every currently active unacknowledged alarm ID as dismissed so the popup stays
 * closed until a brand-new alarm triggers, while alarms remain ACTIVE_UNACK in Alarms view.
 *
 * @param {ReturnType<typeof createInitialAnnunciatorState>} prevState
 */
export function dismissCurrentAnnunciatorAlarms(prevState) {
  const alarms = Array.isArray(prevState?.alarms) ? prevState.alarms : [];
  const nextDismissed = new Set(prevState?.dismissedIds instanceof Set ? prevState.dismissedIds : []);
  for (const ev of alarms) {
    if (ev && typeof ev.id === 'string' && ev.id) {
      nextDismissed.add(ev.id);
    }
  }
  return {
    isOpen: false,
    dismissedIds: nextDismissed,
    alarms,
    undismissedIds: new Set(),
    summary: prevState?.summary || computeUnackPrioritySummary(alarms),
  };
}

/**
 * Explicitly reopen the annunciator if any unacknowledged alarms exist (clears dismissals for them).
 *
 * @param {ReturnType<typeof createInitialAnnunciatorState>} prevState
 */
export function reopenAnnunciatorIfUnack(prevState) {
  const alarms = Array.isArray(prevState?.alarms) ? prevState.alarms : [];
  if (alarms.length === 0) {
    return {
      isOpen: false,
      dismissedIds: new Set(),
      alarms: [],
      undismissedIds: new Set(),
      summary: computeUnackPrioritySummary([]),
    };
  }
  return {
    isOpen: true,
    dismissedIds: new Set(),
    alarms,
    undismissedIds: new Set(alarms.map((a) => a.id)),
    summary: prevState?.summary || computeUnackPrioritySummary(alarms),
  };
}

/**
 * Validate mandatory ISA-18.2 operator audit comment before acknowledgment.
 *
 * @param {unknown} rawComment
 * @returns {{ ok: boolean, comment: string, error: string }}
 */
export function validateAuditComment(rawComment) {
  const trimmed = String(rawComment ?? '').trim();
  if (!trimmed) {
    return {
      ok: false,
      comment: '',
      error: 'Mandatory ISA-18.2 audit comment is required before acknowledging an alarm.',
    };
  }
  return {
    ok: true,
    comment: trimmed.slice(0, MAX_AUDIT_COMMENT_LENGTH),
    error: '',
  };
}
