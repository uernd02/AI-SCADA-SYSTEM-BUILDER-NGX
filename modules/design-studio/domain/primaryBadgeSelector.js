// Pure Domain Layer — Primary Single-Badge Selection for 2D & 3D Component Headers.
// Zero DOM, zero browser/Node globals, zero external dependencies.
// Preserves full multi-tag bindings internally (Faceplate / Inspector / Hover Card) while
// selecting the single most important telemetry badge to render above each component.

const ROLE_PRIORITY_PATTERNS = Object.freeze([
  { score: 100, re: /(?:^|[_\s.-])(?:freq|frequency|hz)(?:$|[_\s.-])/i },
  { score: 95, re: /(?:^|[_\s.-])(?:speed|rpm|vel|velocity)(?:$|[_\s.-])/i },
  { score: 90, re: /(?:^|[_\s.-])(?:level|lvl|fill|soc|pv|process)(?:$|[_\s.-])/i },
  { score: 85, re: /(?:^|[_\s.-])(?:temp|temperature|press|pressure|flow)(?:$|[_\s.-])/i },
  { score: 80, re: /(?:^|[_\s.-])(?:power|kw|mw|load)(?:$|[_\s.-])/i },
  { score: 75, re: /(?:^|[_\s.-])(?:volt|voltage|phase_v|line_v|v_avg)(?:$|[_\s.-])/i },
  { score: 70, re: /(?:^|[_\s.-])(?:curr|current|amp|amps|torque)(?:$|[_\s.-])/i },
  { score: 55, re: /(?:^|[_\s.-])(?:pos|position|valve)(?:$|[_\s.-])/i },
  { score: 40, re: /(?:^|[_\s.-])(?:status|state|run|switch)(?:$|[_\s.-])/i },
]);

function scoreBadgeImportance(badge, originalIndex) {
  if (!badge || typeof badge !== 'object') return -1;
  let score = 0;

  // 1. Explicitly pinned badges always take top priority
  if (badge.pinToCanvas === true) {
    score += 1000;
  }

  // 2. Process role / label importance
  const hay = `${badge.label || ''} ${badge.roleKey || ''} ${badge.tagKey || ''}`;
  for (const rule of ROLE_PRIORITY_PATTERNS) {
    if (rule.re.test(hay)) {
      score += rule.score;
      break;
    }
  }

  // 3. Prefer badges with a meaningful live unit when tied
  if (badge.unit && String(badge.unit).trim()) {
    score += 10;
  }

  // 4. Stable tie-breaker: preserve earlier declared order
  score -= originalIndex * 0.001;
  return score;
}

/**
 * Extract the single most important badge to render above a 2D or 3D component.
 *
 * @param {Record<string, any> | Array<Record<string, any>> | null | undefined} evalStateOrBadges
 * @returns {Record<string, any> | null}
 */
export function selectPrimaryComponentBadge(evalStateOrBadges) {
  if (!evalStateOrBadges) return null;

  let pool = [];
  if (Array.isArray(evalStateOrBadges)) {
    pool = evalStateOrBadges;
  } else if (typeof evalStateOrBadges === 'object') {
    if (Array.isArray(evalStateOrBadges.allBadges) && evalStateOrBadges.allBadges.length > 0) {
      pool = evalStateOrBadges.allBadges;
    } else if (Array.isArray(evalStateOrBadges.canvasBadges) && evalStateOrBadges.canvasBadges.length > 0) {
      pool = evalStateOrBadges.canvasBadges;
    } else if (Array.isArray(evalStateOrBadges.badges) && evalStateOrBadges.badges.length > 0) {
      pool = evalStateOrBadges.badges;
    }
  }

  if (pool.length === 0) return null;

  let best = null;
  let bestScore = -Infinity;
  for (let i = 0; i < pool.length; i += 1) {
    const candidate = pool[i];
    if (!candidate || typeof candidate !== 'object') continue;
    const s = scoreBadgeImportance(candidate, i);
    if (s > bestScore) {
      bestScore = s;
      best = candidate;
    }
  }
  return best;
}

/**
 * Format the single primary badge text compactly for pill display.
 *
 * @param {Record<string, any> | null | undefined} badge
 * @param {{ includeLabel?: boolean, maxLabelChars?: number }} [options]
 * @returns {string}
 */
export function formatPrimaryBadgeText(badge, { includeLabel = true, maxLabelChars = 9 } = {}) {
  if (!badge || typeof badge !== 'object') return '';
  const formatted = String(badge.formatted ?? '—').trim() || '—';
  if (!includeLabel) return formatted;

  const rawLabel = String(badge.label || '').trim();
  // Avoid redundant prefix when label is a raw tag key or generic placeholder
  if (!rawLabel || rawLabel.includes('.') || /^(live_value|value|pv)$/i.test(rawLabel)) {
    return formatted;
  }
  const cleanLabel = rawLabel.length > maxLabelChars
    ? rawLabel.slice(0, maxLabelChars).trim()
    : rawLabel;
  return cleanLabel ? `${cleanLabel}: ${formatted}` : formatted;
}
