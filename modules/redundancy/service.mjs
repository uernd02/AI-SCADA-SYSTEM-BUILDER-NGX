// Composition Root for MERGE AI SCADA High Availability & N-Node Redundancy Module.
// Standard MERGE `createModule(ctx)` entrypoint matching modules/_core/registry.mjs.
// Strictly resolves secrets from process.env (NEVER stores secrets in project.json or SQLite).
// Starts active cluster polling ONLY in 'standalone' mode (or explicit forceStart in tests);
// keeps coordinator idle in 'builder' mode while serving /config, /status, /generate-secret for Designer UI.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  defaultRedundancyConfig,
  stripSecretsForExport,
  validateRedundancyConfig,
} from './domain/schema.mjs';
import { resolveLocalNodeId } from './infrastructure/nodeIdentity.mjs';
import { detectLocalNetworkInterfaces } from './infrastructure/networkDetector.mjs';
import { createHttpPeerTransport } from './infrastructure/httpPeerTransport.mjs';
import { createWitnessAdapter } from './infrastructure/witnessAdapter.mjs';
import { createFileSpoolAdapter } from './infrastructure/fileSpoolAdapter.mjs';
import { createCloudSyncAdapter } from './infrastructure/cloudSyncAdapter.mjs';
import { createRuntimeBridge } from './infrastructure/runtimeBridge.mjs';
import { assertOptionalPortContract } from './ports/contracts.mjs';
import { createClusterCoordinator } from './application/clusterCoordinator.mjs';
import { createRedundancyHttpHandler } from './transport/http.mjs';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const MANIFEST = Object.freeze(
  JSON.parse(readFileSync(path.join(MODULE_DIR, 'manifest.json'), 'utf8'))
);

const REDUNDANCY_CONFIG_DDL = `
CREATE TABLE IF NOT EXISTS ngx_mod_redundancy_config (
  project_id TEXT PRIMARY KEY,
  config_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

function parseJsonSafe(raw, fallback = null) {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

/**
 * Create the High Availability & N-Node Redundancy module instance.
 *
 * @param {{
 *   runtimeDb?: any,
 *   tagBus?: any,
 *   commManager?: any,
 *   featureProjectStore?: any,
 *   getProjectComm?: ((projectId: string) => any) | null,
 *   getProjectMeta?: ((projectId: string) => any) | null,
 *   mode?: 'builder' | 'standalone',
 *   dataDir?: string,
 *   runtimeProjectId?: string | null,
 *   pgRuntime?: any,
 *   pgProjectId?: string | null,
 *   pgBridge?: any,
 *   modules?: Map<string, any> | null,
 *   onAudit?: ((action: string, detail: string, entry?: any) => void) | null,
 *   env?: Record<string, string | undefined>,
 *   port?: number | string | null,
 *   redundancyConfig?: Record<string, any> | null,
 *   forceStart?: boolean,
 *   coldStartGraceTicks?: number,
 *   initialSyncReady?: boolean | null,
 *   ports?: Record<string, any>,
 * }} [ctx]
 */
export async function createModule(ctx = {}) {
  const {
    runtimeDb = null,
    tagBus = null,
    commManager = null,
    featureProjectStore = null,
    getProjectComm = null,
    mode = 'builder',
    dataDir = null,
    runtimeProjectId = null,
    pgRuntime = null,
    pgProjectId = null,
    resolveBuilderSession = null,
    modules = null,
    onAudit = null,
    env = process.env,
    port = null,
    redundancyConfig: injectedConfig = null,
    forceStart = false,
    coldStartGraceTicks = 3,
    initialSyncReady = null,
    ports: overridePorts = null,
  } = ctx;

  const resolvedProjectId = String(runtimeProjectId || '').trim();
  const resolvedDataDir = dataDir
    ? path.resolve(dataDir)
    : (runtimeDb?.dbPath ? path.dirname(runtimeDb.dbPath) : path.resolve(process.cwd(), 'data'));

  // Optional SQLite config persistence table (always strips secrets before write)
  let selectCfgStmt = null;
  let upsertCfgStmt = null;
  if (runtimeDb?.db && typeof runtimeDb.exec === 'function') {
    try {
      runtimeDb.exec(REDUNDANCY_CONFIG_DDL);
      selectCfgStmt = runtimeDb.db.prepare(
        'SELECT config_json FROM ngx_mod_redundancy_config WHERE project_id = ?'
      );
      upsertCfgStmt = runtimeDb.db.prepare(`
        INSERT INTO ngx_mod_redundancy_config (project_id, config_json, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(project_id) DO UPDATE SET
          config_json = excluded.config_json,
          updated_at = excluded.updated_at
      `);
    } catch {
      selectCfgStmt = null;
      upsertCfgStmt = null;
    }
  }

  function loadProjectRedundancyConfig(projectId = resolvedProjectId) {
    const pid = String(projectId || resolvedProjectId || '').trim();

    if (injectedConfig && typeof injectedConfig === 'object' && (!pid || pid === resolvedProjectId)) {
      const v = validateRedundancyConfig(injectedConfig);
      if (v.ok) return stripSecretsForExport(v.config);
    }

    if (featureProjectStore && typeof featureProjectStore.getProjectFeatureConfig === 'function' && pid) {
      try {
        const fc = featureProjectStore.getProjectFeatureConfig(pid);
        const raw = fc?.config?.redundancy;
        if (raw && typeof raw === 'object') {
          const v = validateRedundancyConfig(raw);
          if (v.ok) return stripSecretsForExport(v.config);
        }
      } catch {
        // Fall through to SQLite module table
      }
    }

    if (selectCfgStmt && pid) {
      try {
        const row = selectCfgStmt.get(pid);
        if (row?.config_json) {
          const parsed = parseJsonSafe(row.config_json, null);
          const v = validateRedundancyConfig(parsed);
          if (v.ok) return stripSecretsForExport(v.config);
        }
      } catch {
        // Fall through to defaults
      }
    }

    return defaultRedundancyConfig();
  }

  let activeConfig = loadProjectRedundancyConfig(resolvedProjectId);

  function resolveClusterSecret(cfg = activeConfig) {
    const envVar = cfg?.security?.secretEnvVar || cfg?.secretEnvVar || 'REDUNDANCY_CLUSTER_SECRET';
    return String(env?.[envVar] || '').trim();
  }

  function resolveWitnessSecret(cfg = activeConfig) {
    const envVar = cfg?.witness?.secretEnvVar || 'REDUNDANCY_WITNESS_SECRET';
    const explicit = String(env?.[envVar] || '').trim();
    return explicit || resolveClusterSecret(cfg);
  }

  function resolveIdentity(cfg = activeConfig) {
    const isEnabled = Boolean(cfg?.enabled && cfg?.mode !== 'standalone');
    if (!isEnabled) {
      const idRes = resolveLocalNodeId(cfg, { env, port: port ?? env?.PORT });
      return {
        nodeId: idRes.ok ? idRes.nodeId : 'standalone-local',
        identityError: null,
      };
    }

    const idRes = resolveLocalNodeId(cfg, { env, port: port ?? env?.PORT });
    if (idRes.ok) {
      return { nodeId: idRes.nodeId, identityError: null };
    }
    return {
      nodeId: String(env?.REDUNDANCY_NODE_ID || 'unresolved-node').trim() || 'unresolved-node',
      identityError: idRes.reason,
    };
  }

  let identity = resolveIdentity(activeConfig);

  const runtimeBridge = createRuntimeBridge({
    commManager,
    tagBus,
    runtimeDb,
    modules,
    pgRuntime,
    getProjectComm,
    runtimeProjectId: resolvedProjectId,
    dataDir: resolvedDataDir,
    onAudit,
  });

  const peerTransport = overridePorts?.peerTransport || createHttpPeerTransport({
    getConfig: () => activeConfig,
    getSecret: () => resolveClusterSecret(activeConfig),
    getLocalNodeId: () => identity.nodeId,
    getTimeoutMs: () => Math.min(2000, Math.max(400, Math.floor((activeConfig.heartbeatIntervalMs || 1000) * 1.5))),
    env,
  });

  const pgRedundancyRepo =
    pgRuntime?.repos?.redundancy ||
    pgRuntime?.redundancyRepo ||
    pgRuntime?.enterprise?.redundancy ||
    null;

  const witnessAdapter = overridePorts?.witness || createWitnessAdapter({
    getConfig: () => activeConfig,
    getWitnessSecret: () => resolveWitnessSecret(activeConfig),
    getLocalNodeId: () => identity.nodeId,
    pgRedundancyRepo,
    pgProjectId: pgProjectId || null,
    env,
  });

  const spoolAdapter = overridePorts?.spoolStorage || createFileSpoolAdapter({
    dataDir: resolvedDataDir,
    clusterId: activeConfig.clusterId || 'cluster-default',
    nodeId: identity.nodeId || 'local',
    maxItems: activeConfig.storeAndForward?.maxItems ?? 50000,
    maxBufferBytes: activeConfig.storeAndForward?.maxBufferBytes ?? (50 * 1024 * 1024),
  });

  const coordinator = createClusterCoordinator({
    config: activeConfig,
    localNodeId: identity.nodeId,
    identityError: identity.identityError,
    projectId: resolvedProjectId,
    mode,
    coldStartGraceTicks,
    initialSyncReady,
    healthCollector: (opts) => runtimeBridge.collectHealthSignals(opts),
    ports: {
      peerTransport,
      witness: witnessAdapter,
      spoolStorage: spoolAdapter,
      stateReplication: overridePorts?.stateReplication || runtimeBridge,
      deviceOwnershipHook: overridePorts?.deviceOwnershipHook || runtimeBridge,
      audit: overridePorts?.audit || runtimeBridge,
      ...(overridePorts?.clock ? { clock: overridePorts.clock } : {}),
    },
  });

  // Edge-First / ISA-95 async Edge-to-Cloud sync: activates ONLY in standalone/forceStart
  // runtime mode when dbTopology === 'edge-sqlite-cloud-sync' and cloudSync.enabled === true.
  function shouldActivateCloudSync(cfg = activeConfig) {
    return (
      (mode === 'standalone' || forceStart === true) &&
      cfg?.dbTopology === 'edge-sqlite-cloud-sync' &&
      cfg?.cloudSync?.enabled === true &&
      Boolean(cfg?.cloudSync?.provider && cfg.cloudSync.provider !== 'none')
    );
  }

  const cloudSyncAdapter = overridePorts?.cloudSync
    ? assertOptionalPortContract('CloudSyncPort', overridePorts.cloudSync)
    : createCloudSyncAdapter({
        getConfig: () => activeConfig,
        getEnv: () => env,
        getLocalNodeId: () => identity.nodeId,
        getIsLeader: () => {
          const policy = coordinator.getPolicy();
          return typeof policy?.shouldRunBackgroundTasks === 'function'
            ? Boolean(policy.shouldRunBackgroundTasks())
            : true;
        },
        projectId: resolvedProjectId,
        dataDir: resolvedDataDir,
        stateReplication: overridePorts?.stateReplication || runtimeBridge,
        audit: overridePorts?.audit || runtimeBridge,
        ...(overridePorts?.clock ? { clock: overridePorts.clock } : {}),
      });

  async function saveProjectRedundancyConfig(projectId, nextConfig, { actor = 'admin' } = {}) {
    const pid = String(projectId || resolvedProjectId || '').trim();
    const validated = validateRedundancyConfig(nextConfig);
    if (!validated.ok) {
      throw new Error(`Invalid redundancy config: ${validated.errors.join('; ')}`);
    }
    const clean = stripSecretsForExport(validated.config);

    // 1. Persist cleanly in SQLite redundancy config table (zero secrets)
    if (upsertCfgStmt && pid) {
      upsertCfgStmt.run(pid, JSON.stringify(clean), new Date().toISOString());
    }

    // 2. Persist into featureProjectStore when available (zero secrets).
    // CRITICAL-3A: Automatically enable `modules.redundancy = true` when saving an enabled redundancy config,
    // and NEVER silently swallow save errors!
    if (
      featureProjectStore &&
      typeof featureProjectStore.getProjectFeatureConfig === 'function' &&
      typeof featureProjectStore.saveProjectFeatureConfig === 'function' &&
      pid
    ) {
      const existing = featureProjectStore.getProjectFeatureConfig(pid);
      const existingCfg = existing?.config || {};
      const nextModules = {
        ...(existingCfg.modules || {}),
        ...(clean.enabled === true ? { redundancy: true } : {}),
      };
      const merged = {
        ...existingCfg,
        modules: nextModules,
        redundancy: clean,
      };
      featureProjectStore.saveProjectFeatureConfig(pid, merged, {
        note: 'Redundancy configuration updated',
        actor,
      });
    }

    // 3. Update active in-memory config ONLY when targeting this runtime's bound project (standalone / forceStart).
    // In builder mode (unbound multi-project), keep projects strictly isolated via per-project load.
    const isTargetingBoundRuntime =
      mode === 'standalone' || forceStart === true
        ? (!resolvedProjectId || !pid || pid === resolvedProjectId)
        : Boolean(resolvedProjectId && pid === resolvedProjectId);

    if (isTargetingBoundRuntime) {
      activeConfig = clean;
      identity = resolveIdentity(activeConfig);
      await coordinator.updateConfig(activeConfig, {
        localNodeId: identity.nodeId,
        identityError: identity.identityError,
      });

      // H-07: Start or stop coordinator cleanly when enabled toggles in standalone mode
      if (mode === 'standalone' || forceStart === true) {
        if (activeConfig.enabled && activeConfig.mode !== 'standalone') {
          coordinator.start();
        } else {
          coordinator.stop();
        }

        // Reload Edge-to-Cloud async sync adapter cleanly on config update
        cloudSyncAdapter.stop();
        if (shouldActivateCloudSync(activeConfig)) {
          cloudSyncAdapter.start();
        }
      }
    }

    await runtimeBridge.record({
      projectId: pid,
      action: 'REDUNDANCY_CONFIG_SAVED',
      actor,
      nodeId: identity.nodeId,
      detail: `Saved redundancy config (enabled=${clean.enabled}, mode=${clean.mode}, nodes=${clean.nodes.length})`,
      metadata: { enabled: clean.enabled, mode: clean.mode, nodeCount: clean.nodes.length },
    });

    return {
      ok: true,
      projectId: pid,
      config: clean,
      localNodeId: identity.nodeId,
      identityError: identity.identityError,
    };
  }

  const effectivePort = Number(port ?? env?.PORT ?? 4800) || 4800;
  const effectiveBindHost = String(env?.HOST || '').trim();

  const httpHandler = createRedundancyHttpHandler({
    coordinator,
    getConfig: (pid) => {
      const targetPid = String(pid || '').trim();
      if (targetPid && (mode === 'builder' || targetPid !== resolvedProjectId)) {
        return loadProjectRedundancyConfig(targetPid);
      }
      return activeConfig;
    },
    saveConfig: saveProjectRedundancyConfig,
    getSecret: () => resolveClusterSecret(activeConfig),
    getWitnessSecret: () => resolveWitnessSecret(activeConfig),
    getEvents: (opts) => runtimeBridge.listEvents(opts),
    getNetworkInterfaces: () => ({
      ...detectLocalNetworkInterfaces({
        port: effectivePort,
        protocol: String(env?.REDUNDANCY_PUBLIC_PROTOCOL || 'http'),
      }),
      bindHost: effectiveBindHost,
    }),
    defaultResolveBuilderSession: resolveBuilderSession,
    mode,
    runtimeProjectId: resolvedProjectId,
  });

  async function start() {
    const shouldActivateCoordinator =
      (mode === 'standalone' || forceStart === true) &&
      Boolean(activeConfig.enabled && activeConfig.mode !== 'standalone');

    if (shouldActivateCoordinator) {
      if (identity.identityError) {
        await runtimeBridge.record({
          projectId: resolvedProjectId,
          severity: 'critical',
          action: 'NODE_IDENTITY_FAILED',
          actor: 'system',
          nodeId: identity.nodeId,
          detail: identity.identityError,
        });
      }
      coordinator.start();
    }

    if (shouldActivateCloudSync(activeConfig)) {
      cloudSyncAdapter.start();
    }
  }

  async function stop() {
    coordinator.stop();
    if (typeof cloudSyncAdapter?.close === 'function') {
      await cloudSyncAdapter.close();
    } else if (typeof cloudSyncAdapter?.stop === 'function') {
      await cloudSyncAdapter.stop();
    }
    httpHandler.close();
    runtimeBridge.close();
    if (typeof spoolAdapter?.close === 'function') {
      await spoolAdapter.close();
    }
  }

  return {
    id: MANIFEST.id || 'redundancy',
    manifest: MANIFEST,
    start,
    stop,
    close: stop,
    handlePreAuth: (req, res, subPath, url) => httpHandler.handlePreAuth(req, res, subPath, url),
    handleHttp: (req, res, subPath, url, httpCtx) => httpHandler.handleHttp(req, res, subPath, url, httpCtx),
    getPolicy: () => coordinator.getPolicy(),
    getCoordinator: () => coordinator,
    getCloudSyncStatus: () => cloudSyncAdapter.getStatus(),
    getConfig: (pid) => (pid ? loadProjectRedundancyConfig(pid) : stripSecretsForExport(activeConfig)),
  };
}
