// Core Kernel PostgreSQL 16 repositories bundle.

import { createProjectRepo } from './projectRepo.mjs';
import { createAssetRepo } from './assetRepo.mjs';
import { createDeviceRepo } from './deviceRepo.mjs';
import { createTagRepo } from './tagRepo.mjs';
import { createCustomFieldRepo } from './customFieldRepo.mjs';
import { createEntitlementRepo } from './entitlementRepo.mjs';

export {
  createProjectRepo,
  createAssetRepo,
  createDeviceRepo,
  createTagRepo,
  createCustomFieldRepo,
  createEntitlementRepo,
};

/**
 * Create all Core Kernel PostgreSQL repositories bound to the given pgPool adapter.
 *
 * @param {{ query: Function, withTx?: Function }} db
 */
export function createCoreRepositories(db) {
  if (!db || typeof db.query !== 'function') {
    throw new Error('createCoreRepositories requires a pgPool adapter with query() and withTx().');
  }

  const projects = createProjectRepo(db);
  const assets = createAssetRepo(db);
  const devices = createDeviceRepo(db);
  const tags = createTagRepo(db);
  const customFields = createCustomFieldRepo(db);
  const entitlements = createEntitlementRepo(db);

  return {
    projects,
    assets,
    devices,
    tags,
    customFields,
    entitlements,
    projectRepo: projects,
    assetRepo: assets,
    deviceRepo: devices,
    tagRepo: tags,
    customFieldRepo: customFields,
    entitlementRepo: entitlements,
  };
}
