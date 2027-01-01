// Enterprise Layer PostgreSQL 16 repositories bundle:
//   mod_reports, mod_ngx_ai, mod_integrations, mod_redundancy.

import { createReportRepo } from './reportRepo.mjs';
import { createNgxAiRepo } from './ngxAiRepo.mjs';
import { createIntegrationRepo } from './integrationRepo.mjs';
import { createRedundancyRepo } from './redundancyRepo.mjs';

export {
  createReportRepo,
  createNgxAiRepo,
  createIntegrationRepo,
  createRedundancyRepo,
};

/**
 * Create all Enterprise Layer PostgreSQL repositories bound to the given pgPool adapter.
 *
 * @param {{ query: Function, withTx?: Function, withTransaction?: Function }} db
 * @param {{ getEncryptionKey?: ((version: number) => Buffer | Uint8Array) | Map<number, Buffer> | Buffer | Record<number, Buffer> }} [opts]
 */
export function createEnterpriseRepositories(db, opts = {}) {
  if (!db || typeof db.query !== 'function') {
    throw new Error('createEnterpriseRepositories requires a pgPool adapter with query() and withTx().');
  }

  const reports = createReportRepo(db);
  const ngxAi = createNgxAiRepo(db, opts);
  const integrations = createIntegrationRepo(db, opts);
  const redundancy = createRedundancyRepo(db);

  return {
    reports,
    ngxAi,
    integrations,
    redundancy,
    reportRepo: reports,
    ngxAiRepo: ngxAi,
    integrationRepo: integrations,
    redundancyRepo: redundancy,
  };
}
