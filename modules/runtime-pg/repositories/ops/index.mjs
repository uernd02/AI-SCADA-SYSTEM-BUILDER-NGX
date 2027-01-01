// Operations Layer PostgreSQL 16 repositories bundle.

import { createAlarmRepo } from './alarmRepo.mjs';
import { createEventLogRepo } from './eventLogRepo.mjs';
import { createAuthRepo } from './authRepo.mjs';

export {
  createAlarmRepo,
  createEventLogRepo,
  createAuthRepo,
};

/**
 * Create all Operations Layer PostgreSQL repositories bound to the given pgPool adapter.
 *
 * @param {{ query: Function, withTx?: Function, withTransaction?: Function }} db
 */
export function createOpsRepositories(db, opts = {}) {
  if (!db || typeof db.query !== 'function') {
    throw new Error('createOpsRepositories requires a pgPool adapter with query() and withTx().');
  }

  const alarms = createAlarmRepo(db);
  const events = createEventLogRepo(db, { auditWriter: opts?.auditWriter });
  const auth = createAuthRepo(db);

  return {
    alarms,
    events,
    eventLog: events,
    auth,
    alarmRepo: alarms,
    eventLogRepo: events,
    authRepo: auth,
  };
}
