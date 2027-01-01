// Pure Domain Health Scoring Engine
// Deterministic 0..100 node health score evaluating process, plant link, PLC reachability,
// database topology health, disk utilization, event loop lag, and optional dedicated sync link.
// ZERO I/O, ZERO external dependencies.

export function computeHealthScore(signals = {}, policy = {}) {
  const minHealthyScore = Number.isFinite(policy.minHealthyScore) ? policy.minHealthyScore : 60;
  const degradedScore = Number.isFinite(policy.degradedScore) ? policy.degradedScore : 80;
  const maxDiskUsedRatio = Number.isFinite(policy.maxDiskUsedRatio) ? policy.maxDiskUsedRatio : 0.95;
  const maxEventLoopLagMs = Number.isFinite(policy.maxEventLoopLagMs) ? policy.maxEventLoopLagMs : 500;
  const dbTopology = signals.dbTopology ?? policy.dbTopology ?? 'local-sqlite-replicated';

  if (signals.processHealthy === false) {
    return {
      score: 0,
      status: 'critical',
      reasons: ['process_unhealthy'],
    };
  }

  let score = 100;
  const reasons = [];
  let forceCritical = false;

  if (signals.plantLinkHealthy === false) {
    score = Math.min(score, Math.max(0, minHealthyScore - 20));
    reasons.push('plant_link_down');
    forceCritical = true;
  }

  const configuredDeviceCount = Number.isFinite(signals.configuredDeviceCount)
    ? Math.max(0, signals.configuredDeviceCount)
    : 0;
  if (
    configuredDeviceCount > 0 &&
    signals.plcReachabilityRatio !== null &&
    signals.plcReachabilityRatio !== undefined &&
    Number.isFinite(signals.plcReachabilityRatio)
  ) {
    const ratio = Math.max(0, Math.min(1, signals.plcReachabilityRatio));
    if (ratio === 0) {
      score = Math.min(score, Math.max(0, minHealthyScore - 15));
      reasons.push('plc_unreachable');
      forceCritical = true;
    } else if (ratio < 1) {
      const partialPenalty = Math.round((1 - ratio) * 35);
      score -= partialPenalty;
      reasons.push('plc_partial_reachability');
    }
  }

  if (signals.dbHealthy === false) {
    if (dbTopology === 'shared-postgres') {
      score -= 45;
      reasons.push('shared_db_unhealthy');
    } else {
      score -= 15;
      reasons.push('local_db_degraded');
    }
  }

  if (
    typeof signals.diskUsedRatio === 'number' &&
    Number.isFinite(signals.diskUsedRatio) &&
    signals.diskUsedRatio > maxDiskUsedRatio
  ) {
    score -= 40;
    reasons.push('disk_full');
  }

  if (
    typeof signals.eventLoopLagMs === 'number' &&
    Number.isFinite(signals.eventLoopLagMs) &&
    signals.eventLoopLagMs > maxEventLoopLagMs
  ) {
    const excessRatio = (signals.eventLoopLagMs - maxEventLoopLagMs) / maxEventLoopLagMs;
    const lagPenalty = Math.min(25, Math.max(1, Math.round(excessRatio * 25)));
    score -= lagPenalty;
    reasons.push('event_loop_lag');
  }

  // Cutting ONLY a dedicated sync cable degrades warning score by -5 without triggering false failover.
  if (signals.syncLinkHealthy === false && signals.syncLinkConfigured !== false) {
    score -= 5;
    reasons.push('sync_link_degraded');
  }

  score = Math.max(0, Math.min(100, Math.round(score)));

  let status = 'healthy';
  if (forceCritical || score < minHealthyScore) {
    status = 'critical';
  } else if (score < degradedScore) {
    status = 'degraded';
  }

  return {
    score,
    status,
    reasons,
  };
}
