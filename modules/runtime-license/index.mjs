// Composition Root for Runnable Project Runtime License Gate, Fixed-Offline Enforcer,
// Redundant Pair Sync, Dynamic Tag Limit Unlock, Append-Only Committed Tag Registry & Standalone Feature Builder (Phase 4 & 5).
// Clean Modular Architecture: domain -> ports -> application -> adapters -> transport -> ui.

import { existsSync } from 'node:fs';
import path from 'node:path';

import { createCommittedTagRegistryAdapter } from './adapters/committedTagRegistryAdapter.mjs';
import { createHttpLicenseAuthorityGateway } from './adapters/httpLicenseAuthorityGateway.mjs';
import { createHttpPeerLicenseSyncAdapter } from './adapters/httpPeerLicenseSyncAdapter.mjs';
import { createLocalCertificateCacheAdapter } from './adapters/localCertificateCacheAdapter.mjs';
import {
  createNativeEnforcerAdapter,
  loadRuntimeLicensePolicyFile,
} from './adapters/nativeEnforcerAdapter.mjs';
import { createRuntimeLicenseService } from './application/runtimeLicenseService.mjs';
import { createTagExpansionService } from './application/tagExpansionService.mjs';
import { DEFAULTS } from './domain/constants.mjs';
import { createRuntimeLicenseHttpHandler } from './transport/http.mjs';
import { createTagExpansionHttpHandler } from './transport/tagExpansionHttp.mjs';

export {
  createNativeEnforcerAdapter,
  loadRuntimeLicensePolicyFile,
} from './adapters/nativeEnforcerAdapter.mjs';
export { createLocalCertificateCacheAdapter } from './adapters/localCertificateCacheAdapter.mjs';
export { createCommittedTagRegistryAdapter } from './adapters/committedTagRegistryAdapter.mjs';
export { createHttpLicenseAuthorityGateway } from './adapters/httpLicenseAuthorityGateway.mjs';
export { createHttpPeerLicenseSyncAdapter } from './adapters/httpPeerLicenseSyncAdapter.mjs';
export { createRuntimeLicenseService } from './application/runtimeLicenseService.mjs';
export { createTagExpansionService } from './application/tagExpansionService.mjs';
export { createRuntimeLicenseHttpHandler } from './transport/http.mjs';
export { createTagExpansionHttpHandler } from './transport/tagExpansionHttp.mjs';
export * from './domain/constants.mjs';
export * from './domain/contracts.mjs';
export * from './domain/policies.mjs';
export * from './domain/peerAuth.mjs';
export * from './domain/tagQuotaDomain.mjs';

/**
 * Create and wire the complete Phase 4 + Phase 5 Runtime License, Tag Quota & Standalone Feature Builder module.
 */
export function createRuntimeLicenseModule({
  runtimeRoot,
  dataDir,
  policyPath = null,
  policy: explicitPolicy = null,
  vaultPath = null,
  explicitAddonPath = null,
  enforcer: injectedEnforcer = null,
  authorityGateway: injectedGateway = null,
  peerSync: injectedPeerSync = null,
  alarmSink = null,
  getRedundancyClusterContext = () => null,
  resolveRbacSession = null,
  onActivated = null,
  onTagQuotaUpgraded = null,
  useRegistryAnchor = true,
  clock = undefined,
  healthCheckIntervalMs = DEFAULTS.HEALTH_CHECK_INTERVAL_MS,
  peerSyncIntervalMs = DEFAULTS.PEER_SYNC_INTERVAL_MS,
  // Phase 5.2 - 5.4 host dependencies (optional for unit tests that only exercise Phase 4)
  storeDb = null,
  getRawCommConfig = null,
  getBaseProjectMappings = () => [],
  getBaseProjectDevices = () => [],
  getProjectMetaTagLimit = () => null,
  saveCommittedCommConfig = null,
  validateCommConfigBeforeCommit = null,
  writeCommConfigInTx = null,
  afterCommConfigCommitted = null,
  canUserAccessDevice = null,
  getCatalogProfileDetail = null,
  mapCatalogPointToMapping = null,
  onHotReloadCommittedTags = null,
  getBuiltInFeatureModules = () => [],
  getCurrentFeatureConfig = () => null,
  applyStandaloneFeatureConfig = null,
} = {}) {
  const resolvedRoot = path.resolve(runtimeRoot || process.cwd());
  const resolvedDataDir = path.resolve(dataDir || path.join(resolvedRoot, 'data'));
  const resolvedPolicyPath = policyPath
    ? path.resolve(policyPath)
    : path.join(resolvedRoot, 'config', 'runtime-license-policy.json');

  let rawPolicy = explicitPolicy;
  if (rawPolicy === null || rawPolicy === undefined) {
    if (!existsSync(resolvedPolicyPath)) {
      return null;
    }
    rawPolicy = loadRuntimeLicensePolicyFile(resolvedPolicyPath);
  }
  if (!rawPolicy || typeof rawPolicy !== 'object' || Array.isArray(rawPolicy)) {
    throw new Error('Invalid runtime license policy: expected a JSON object (fail-closed).');
  }

  const projectId = String(rawPolicy.projectId || '').trim();
  const resolvedVaultPath = vaultPath
    ? path.resolve(vaultPath)
    : path.join(resolvedDataDir, 'license-vault.sqlite');

  const enforcer = injectedEnforcer || createNativeEnforcerAdapter({
    runtimeRoot: resolvedRoot,
    explicitAddonPath,
  });

  const certCache = createLocalCertificateCacheAdapter({
    dataDir: resolvedDataDir,
    projectId,
    enforcer,
  });

  const authorityGateway = injectedGateway || createHttpLicenseAuthorityGateway({ enforcer });
  const peerSync = injectedPeerSync || createHttpPeerLicenseSyncAdapter();

  const resolvedAlarmSink = alarmSink && typeof alarmSink.emitLicenseEvent === 'function'
    ? alarmSink
    : { emitLicenseEvent: () => {} };

  const service = createRuntimeLicenseService({
    policy: rawPolicy,
    vaultPath: resolvedVaultPath,
    installDir: resolvedRoot,
    enforcer,
    certCache,
    authorityGateway,
    peerSync,
    alarmSink: resolvedAlarmSink,
    getRedundancyClusterContext,
    onActivated,
    onTagQuotaUpgraded,
    useRegistryAnchor,
    clock,
    healthCheckIntervalMs,
    peerSyncIntervalMs,
  });

  let committedRegistry = null;
  let tagExpansionService = null;
  let tagExpansionHttpHandler = null;

  if (storeDb && typeof getRawCommConfig === 'function' && typeof saveCommittedCommConfig === 'function') {
    committedRegistry = createCommittedTagRegistryAdapter({
      db: storeDb,
      dataDir: resolvedDataDir,
      projectId: service.policy.projectId,
      enforcer,
      getVaultId: () => service.getVaultId(),
    });
    tagExpansionService = createTagExpansionService({
      projectId: service.policy.projectId,
      licenseService: service,
      committedRegistry,
      getRawCommConfig,
      getBaseProjectMappings,
      getBaseProjectDevices,
      getProjectMetaTagLimit,
      saveCommittedCommConfig,
      validateCommConfigBeforeCommit,
      writeCommConfigInTx,
      afterCommConfigCommitted,
      getCatalogProfileDetail,
      mapCatalogPointToMapping,
      onHotReloadCommittedTags,
      getBuiltInFeatureModules,
      getCurrentFeatureConfig,
      applyStandaloneFeatureConfig,
      alarmSink: resolvedAlarmSink,
    });
    tagExpansionHttpHandler = createTagExpansionHttpHandler({
      tagExpansionService,
      licenseService: service,
      canUserAccessDevice,
    });
  }

  const httpHandler = createRuntimeLicenseHttpHandler({
    service,
    tagExpansionHttpHandler,
    getRedundancyClusterContext,
    resolveRbacSession,
  });

  return Object.freeze({
    service,
    enforcer,
    vaultPath: resolvedVaultPath,
    committedRegistry,
    tagExpansion: tagExpansionService,
    initializeColdBoot: (opts) => service.initializeColdBoot(opts),
    notifyRuntimeServicesReady: () => service.notifyRuntimeServicesReady(),
    getMinimalPublicStatus: () => service.getMinimalPublicStatus(),
    getPublicStatus: () => service.getPublicStatus(),
    getHealthSummary: () => service.getHealthSummary(),
    isEnforced: () => service.isEnforced(),
    isRuntimeAllowedToStart: () => service.isRuntimeAllowedToStart(),
    isConfigMutationAllowed: () => service.isConfigMutationAllowed(),
    isTagExpansionAllowed: () => service.isTagExpansionAllowed(),
    isActivated: () => service.isActivated(),
    getVerifiedTagLimit: () => service.getVerifiedTagLimit(),
    applyTagLimitUnlock: (input, opts) => service.applyTagLimitUnlock(input, opts),
    listAppliedTagUnlocks: () => service.listAppliedTagUnlocks(),
    runOfflineHealthCheck: (opts) => service.runOfflineHealthCheck(opts),
    runPeerSyncCycle: () => service.runPeerSyncCycle(),
    handleHttp: (req, res, pathname, url) => httpHandler.handleHttp(req, res, pathname, url),
    close: () => service.close(),
  });
}
