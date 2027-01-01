// Telemetry Layer PostgreSQL 16 + TimescaleDB repositories bundle
// (mod_realtime, mod_historian, mod_trends).

import { createRealtimeRepo } from './realtimeRepo.mjs';
import { createHistorianRepo } from './historianRepo.mjs';
import { createTrendRepo } from './trendRepo.mjs';

export {
  createRealtimeRepo,
  createHistorianRepo,
  createTrendRepo,
};

/**
 * Create all Telemetry Layer PostgreSQL repositories bound to the given pgPool adapter.
 *
 * @param {{ query: Function, withTx?: Function }} db
 */
export function createTelemetryRepositories(db) {
  if (!db || typeof db.query !== 'function') {
    throw new Error('createTelemetryRepositories requires a pgPool adapter with query() and withTx().');
  }

  const realtime = createRealtimeRepo(db);
  const historian = createHistorianRepo(db);
  const trends = createTrendRepo(db);

  return {
    realtime,
    historian,
    trends,
    realtimeRepo: realtime,
    historianRepo: historian,
    trendRepo: trends,
  };
}
