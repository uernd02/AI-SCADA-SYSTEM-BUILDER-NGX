// Modular SCADA Runtime Registry & HTTP Dispatcher.
// Dynamically loads installed modules from modules/<id>/service.mjs using Node.js built-ins ONLY.
// Safe in both 'builder' mode (all installed modules) and 'standalone' ZIP mode (selected modules only).

import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createHttpError, readJsonBody, sendJson } from './httpUtils.mjs';
import { createRuntimeDb } from './runtimeDb.mjs';
import {
  MODULE_CATALOG,
  MODULE_BY_ID,
  FEATURE_PRESETS,
  normalizeAskAiDbEngine,
  normalizeFeatureConfig,
  normalizeDesignViewMode,
} from './moduleContracts.mjs';
import { createTagBus } from './tagBus.mjs';
import { createFeatureProjectStore } from './featureProjectStore.mjs';
import { ensureVendorKeypair } from './entitlementCrypto.mjs';
import { createEntitlementStore } from './entitlementStore.mjs';

const CORE_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_MODULES_DIR = path.resolve(CORE_DIR, '..');

function normalizeErrorResponse(error) {
  const status = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599
    ? error.status
    : 500;
  const payload = {
    ok: false,
    error: status >= 500
      ? 'Internal server error.'
      : String(error?.message || error || 'Request failed.').slice(0, 600),
  };
  if (status < 500 && error?.code) payload.code = error.code;
  if (error?.code === 'REDUNDANCY_WRITE_FENCED') {
    if (error.ownerNodeId !== undefined) payload.ownerNodeId = error.ownerNodeId;
    if (error.ownerBaseUrl !== undefined) payload.ownerBaseUrl = error.ownerBaseUrl;
  }
  return { status, payload };
}

/**
 * Create and start the MERGE AI SCADA modular runtime.
 *
 * @param {{
 *   dataDir?: string,
 *   dbPath?: string,
 *   commManager?: any,
 *   getProjectComm?: (projectId: string) => any,
 *   getProjectMeta?: ((projectId: string) => any) | null,
 *   getProjectSubScadasExportBundle?: ((projectId: string) => any[]) | null,
 *   syncProjectState?: ((projectId: string, patch: Record<string, any>) => any) | null,
 *   archiveBuild?: ((projectId: string, payload: { filename: string, stateJson?: any, zipBuffer: Buffer }) => any) | null,
 *   getBuildZip?: ((projectId: string, buildId: string | number) => any) | null,
 *   listProjectBuilds?: ((projectId: string) => any[]) | null,
 *   providerManager?: any,
 *   mode?: 'builder' | 'standalone',
 *   runtimeProjectId?: string | null,
 *   onAudit?: ((action: string, detail: string) => void) | null,
 *   modulesDir?: string | null,
 *   pollMs?: number,
 *   entitlementPublicKeyPem?: string | null,
 *   onEnableCommTags?: ((projectId: string, tags: string[]) => any) | null,
 *   resolveBuilderSession?: ((req: any) => any) | null,
 * }} [options]
 */
export async function createModularRuntime({
  dataDir,
  dbPath,
  commManager = null,
  getProjectComm = null,
  getProjectMeta = null,
  getProjectSubScadasExportBundle = null,
  syncProjectState = null,
  archiveBuild = null,
  getBuildZip = null,
  listProjectBuilds = null,
  providerManager = null,
  mode = 'builder',
  runtimeProjectId = null,
  onAudit = null,
  modulesDir = null,
  pollMs = 1000,
  entitlementPublicKeyPem = null,
  onEnableCommTags = null,
  getCatalogProfileDetail = null,
  mapCatalogPointToMapping = null,
  pgConfig = null,
  pgRuntime: injectedPgRuntime = null,
  enablePgRuntime = undefined,
  pgRequired = undefined,
  featureConfig = null,
  hasDesignScene = false,
  extraPgModules = [],
  envFilePath = null,
  resolveBuilderSession = null,
  port = null,
} = {}) {
  const resolvedModulesDir = modulesDir ? path.resolve(modulesDir) : DEFAULT_MODULES_DIR;

  const runtimeDb = createRuntimeDb({ dataDir, dbPath });
  const resolvedDataDir = dataDir ? path.resolve(dataDir) : path.dirname(runtimeDb.dbPath);
  const tagBus = createTagBus({
    commManager,
    getProjectComm,
    pollMs,
    runtimeProjectId,
  });
  const featureProjectStore = createFeatureProjectStore({
    runtimeDb,
    syncProjectState,
    archiveBuild,
    getBuildZip,
    listProjectBuilds,
    onAudit,
    tagBus,
  });

  // Builder mode manages the vendor Ed25519 keypair; standalone mode uses ONLY the public key (zero private key access).
  let resolvedEntitlementPublicKeyPem = entitlementPublicKeyPem || null;
  let resolvedEntitlementPrivateKeyPem = null;
  if (mode === 'builder') {
    const vendorKeys = ensureVendorKeypair(resolvedDataDir);
    resolvedEntitlementPublicKeyPem = vendorKeys.publicKeyPem;
    resolvedEntitlementPrivateKeyPem = vendorKeys.privateKeyPem;
  }

  const entitlementStore = createEntitlementStore({
    runtimeDb,
    tagBus,
    getProjectComm,
    onEnableCommTags,
    publicKeyPem: resolvedEntitlementPublicKeyPem,
    privateKeyPem: resolvedEntitlementPrivateKeyPem,
    mode,
  });

  // Forward tagBus audit events to host onAudit callback if provided
  if (typeof onAudit === 'function') {
    tagBus.on('audit', (evt) => {
      try {
        onAudit(
          String(evt?.action || 'MODULE_EVENT'),
          String(evt?.detail || evt?.target || evt?.projectId || '')
        );
      } catch {
        // Never allow host audit handler errors to disrupt runtime telemetry.
      }
    });
  }

  /** @type {Map<string, any>} */
  const modules = new Map();

  // In standalone mode, respect saved config enabled flags when configured
  let standaloneEnabledSet = null;
  let resolvedFeatureConfig = featureConfig;
  if (mode === 'standalone' && runtimeProjectId) {
    try {
      const cfg = featureProjectStore.getProjectFeatureConfig(runtimeProjectId);
      if (cfg.configured) {
        if (!resolvedFeatureConfig) resolvedFeatureConfig = cfg.config;
        standaloneEnabledSet = new Set(
          Object.entries(cfg.config.modules)
            .filter(([, enabled]) => enabled === true)
            .map(([id]) => id)
        );
      }
    } catch {
      standaloneEnabledSet = null;
    }
  } else if (!resolvedFeatureConfig && runtimeProjectId) {
    try {
      const cfg = featureProjectStore.getProjectFeatureConfig(runtimeProjectId);
      if (cfg.configured) resolvedFeatureConfig = cfg.config;
    } catch {
      resolvedFeatureConfig = null;
    }
  }

  // Optionally initialize PostgreSQL 16 + TimescaleDB runtime bridge when configured
  let pgBridge = null;
  const shouldTryPg = Boolean(
    injectedPgRuntime ||
    pgConfig ||
    enablePgRuntime === true ||
    (mode === 'standalone' && enablePgRuntime !== false)
  );
  if (shouldTryPg) {
    const pgBridgePath = path.join(CORE_DIR, 'pgRuntimeBridge.mjs');
    if (existsSync(pgBridgePath)) {
      const bridgeMod = await import(pathToFileURL(pgBridgePath).href);
      if (typeof bridgeMod.initPgRuntimeBridge === 'function') {
        let initialMeta = null;
        if (typeof getProjectMeta === 'function' && runtimeProjectId) {
          try {
            initialMeta = getProjectMeta(runtimeProjectId);
          } catch {
            initialMeta = null;
          }
        }
        pgBridge = await bridgeMod.initPgRuntimeBridge({
          pgRuntime: injectedPgRuntime,
          pgConfig,
          envFilePath,
          runtimeDb,
          runtimeProjectId,
          projectMeta: initialMeta,
          featureConfig: resolvedFeatureConfig,
          getProjectComm,
          entitlementStore,
          tagBus,
          hasDesignScene,
          extraPgModules,
          pgRequired,
          modulesDir: resolvedModulesDir,
        });
        if (pgBridge) {
          await pgBridge.syncProjectTopology({
            entitlementStore,
            featureConfig: resolvedFeatureConfig,
            projectMeta: initialMeta,
          });
        }
      }
    }
  }

  const activePgRuntime = pgBridge?.pgRuntime || injectedPgRuntime || null;
  const activePgProjectId = pgBridge?.pgProjectId || activePgRuntime?.projectId || null;

  const rawAskAiDbEngine =
    resolvedFeatureConfig?.askAi?.dbEngine ?? resolvedFeatureConfig?.askAi?.databaseEngine;
  const configuredAskAiDbEngine = rawAskAiDbEngine
    ? normalizeAskAiDbEngine(rawAskAiDbEngine, 'sqlite')
    : (activePgRuntime ? 'postgres' : 'sqlite');

  const redundancyPolicyRef = { current: null };
  const getRedundancyPolicy = () => redundancyPolicyRef.current;
  const isLeaderForProject = (projectId) => {
    const policy = redundancyPolicyRef.current;
    if (!policy || !policy.isEnabled?.()) return true;
    return typeof policy.shouldRunBackgroundTasks === 'function'
      ? Boolean(policy.shouldRunBackgroundTasks(projectId))
      : true;
  };
  const isDeviceOwnedForProject = (projectId, deviceId) => {
    const policy = redundancyPolicyRef.current;
    if (!policy || !policy.isEnabled?.()) return true;
    if (typeof policy.isDeviceOwned === 'function') {
      return Boolean(policy.isDeviceOwned(projectId, deviceId));
    }
    return isLeaderForProject(projectId);
  };
  const wireRedundancyPolicy = () => {
    if (!modules.has('redundancy')) return;
    const redundancyMod = modules.get('redundancy');
    const policy = typeof redundancyMod?.getPolicy === 'function' ? redundancyMod.getPolicy() : null;
    if (policy) {
      redundancyPolicyRef.current = policy;
      commManager?.setRedundancyPolicy?.(policy);
      tagBus?.setRedundancyPolicy?.(policy);
      pgBridge?.setRedundancyPolicy?.(policy);
    }
  };

  // Load RBAC Admin early so it can be passed into module createModule(ctx) and handleHttp(ctx)
  let rbacAdminMod = null;
  const rbacAdminServicePath = path.join(resolvedModulesDir, 'rbac-admin', 'service.mjs');
  if (existsSync(rbacAdminServicePath)) {
    const rbacExports = await import(pathToFileURL(rbacAdminServicePath).href);
    const rbacFactory =
      typeof rbacExports.createModule === 'function' ? rbacExports.createModule :
      typeof rbacExports.default === 'function' ? rbacExports.default :
      null;
    if (rbacFactory) {
      rbacAdminMod = await rbacFactory({
        runtimeDb,
        tagBus,
        featureProjectStore,
        getProjectComm,
        getProjectMeta,
        mode,
        runtimeProjectId,
        onAudit: null, // tagBus already bridges audit events to host onAudit (prevents duplicate audit entries)
      });
    }
  }

  // Dynamically load installed feature modules from modules/<id>/service.mjs
  for (const catalogEntry of MODULE_CATALOG) {
    if (standaloneEnabledSet && !standaloneEnabledSet.has(catalogEntry.id)) {
      continue;
    }
    const servicePath = path.join(resolvedModulesDir, catalogEntry.id, 'service.mjs');
    if (!existsSync(servicePath)) {
      continue;
    }

    const modExports = await import(pathToFileURL(servicePath).href);
    const factory = typeof modExports.createModule === 'function'
      ? modExports.createModule
      : (typeof modExports.default === 'function' ? modExports.default : null);

    if (!factory) {
      throw new Error(`Feature module "${catalogEntry.id}" at ${servicePath} must export createModule().`);
    }

    const isAskAi = catalogEntry.id === 'ask-ai';
    const askAiUsesPg = isAskAi && configuredAskAiDbEngine === 'postgres' && Boolean(activePgRuntime);
    const askAiIsolateSqlite = isAskAi && configuredAskAiDbEngine === 'sqlite';
    const instance = await factory({
      runtimeDb,
      tagBus,
      commManager,
      featureProjectStore,
      entitlements: entitlementStore,
      getProjectComm,
      getProjectMeta,
      mode,
      dataDir: resolvedDataDir,
      port,
      runtimeProjectId: askAiUsesPg ? activePgProjectId : runtimeProjectId,
      projectIdAlias: askAiUsesPg ? runtimeProjectId : null,
      tagBusProjectId: runtimeProjectId,
      pgRuntime: askAiIsolateSqlite ? null : activePgRuntime,
      pgProjectId: askAiIsolateSqlite ? null : activePgProjectId,
      pgBridge: askAiIsolateSqlite ? null : pgBridge,
      ...(isAskAi ? { dbEngine: configuredAskAiDbEngine } : {}),
      featureConfig: resolvedFeatureConfig,
      isLeaderForProject,
      isDeviceOwnedForProject,
      getRedundancyPolicy,
      rbacAdmin: rbacAdminMod,
      resolveBuilderSession,
      modules,
      catalog: MODULE_CATALOG,
    });

    if (!instance || typeof instance !== 'object') {
      throw new Error(`Feature module "${catalogEntry.id}" createModule() returned invalid instance.`);
    }

    const id = instance.id || catalogEntry.id;
    const manifest = {
      ...catalogEntry,
      ...(instance.manifest && typeof instance.manifest === 'object' ? instance.manifest : {}),
      id,
    };

    modules.set(id, {
      ...instance,
      id,
      manifest,
    });
  }

  // Wire optional redundancy policy facade into core subsystems before starting timers/modules
  wireRedundancyPolicy();

  // Dynamically load optional standalone 2D/3D Build Design platform modules
  // (component-library, design-studio, plant-orchestrator, display-profile) if installed in resolvedModulesDir.
  let componentLibraryMod = null;
  let designStudioMod = null;
  let plantOrchestratorMod = null;
  let displayProfileMod = null;

  const resolveSession = typeof resolveBuilderSession === 'function' ? resolveBuilderSession : null;

  const componentLibraryHttpPath = path.join(resolvedModulesDir, 'component-library', 'http.mjs');
  if (mode !== 'standalone' && existsSync(componentLibraryHttpPath)) {
    const clExports = await import(pathToFileURL(componentLibraryHttpPath).href);
    const clFactory =
      typeof clExports.createComponentLibraryModule === 'function' ? clExports.createComponentLibraryModule :
      typeof clExports.default === 'function' ? clExports.default :
      null;
    if (clFactory) {
      componentLibraryMod = await clFactory({
        dataDir: resolvedDataDir,
        checkComponentUsage: (componentId) =>
          designStudioMod?.service?.findComponentReferences?.(componentId) || [],
        resolveSession,
      });
    }
  }

  const getProjectFeatureConfig = (projectId) => {
    const pid = String(projectId || '').trim();
    if (!pid) return null;
    const state = featureProjectStore.getProjectFeatureConfig(pid);
    const cfg = normalizeFeatureConfig(state?.config);
    return {
      configured: Boolean(state?.configured),
      enabled: cfg.modules['design-studio'] === true,
      viewMode: normalizeDesignViewMode(cfg.designStudio?.viewMode, 'both'),
      configRevision: Number(state?.configRevision ?? 0),
    };
  };

  const saveDesignFeatureMode = (projectId, { enabled = true, viewMode = 'both', actor = 'engineer' } = {}) => {
    const pid = String(projectId || '').trim();
    if (!pid) {
      throw createHttpError(400, 'projectId is required.', { code: 'PROJECT_ID_REQUIRED' });
    }
    const existingState = featureProjectStore.getProjectFeatureConfig(pid);
    const baseCfg = normalizeFeatureConfig(existingState?.config);
    const nextEnabled = Boolean(enabled);
    const nextViewMode = normalizeDesignViewMode(viewMode, baseCfg.designStudio?.viewMode || 'both');
    const mergedCfg = normalizeFeatureConfig({
      ...baseCfg,
      modules: {
        ...baseCfg.modules,
        'design-studio': nextEnabled,
      },
      designStudio: {
        ...(baseCfg.designStudio || {}),
        enabled: nextEnabled,
        viewMode: nextViewMode,
      },
    });
    const saved = featureProjectStore.saveProjectFeatureConfig(pid, mergedCfg, {
      note: `Design Studio mode updated (${nextEnabled ? nextViewMode : 'disabled'})`,
      actor: String(actor || 'engineer').trim() || 'engineer',
    });
    return {
      configured: Boolean(saved?.configured),
      enabled: saved?.config?.modules?.['design-studio'] === true,
      viewMode: normalizeDesignViewMode(saved?.config?.designStudio?.viewMode, nextViewMode),
      configRevision: Number(saved?.configRevision ?? 0),
    };
  };

  const designStudioHttpPath = path.join(resolvedModulesDir, 'design-studio', 'http.mjs');
  if (mode !== 'standalone' && existsSync(designStudioHttpPath)) {
    const dsExports = await import(pathToFileURL(designStudioHttpPath).href);
    const dsFactory =
      typeof dsExports.createDesignStudioModule === 'function' ? dsExports.createDesignStudioModule :
      typeof dsExports.default === 'function' ? dsExports.default :
      null;
    if (dsFactory) {
      designStudioMod = await dsFactory({
        dataDir: resolvedDataDir,
        componentService: componentLibraryMod?.service || null,
        tagBus,
        getProjectComm,
        getProjectMeta,
        getProjectFeatureConfig,
        saveDesignFeatureMode,
        onAudit,
        resolveSession,
      });
    }
  }

  const plantOrchestratorHttpPath = path.join(resolvedModulesDir, 'plant-orchestrator', 'http.mjs');
  if (mode !== 'standalone' && existsSync(plantOrchestratorHttpPath)) {
    const poExports = await import(pathToFileURL(plantOrchestratorHttpPath).href);
    const poFactory =
      typeof poExports.createPlantOrchestratorModule === 'function' ? poExports.createPlantOrchestratorModule :
      typeof poExports.default === 'function' ? poExports.default :
      null;
    if (poFactory) {
      plantOrchestratorMod = await poFactory({
        componentService: componentLibraryMod?.service || null,
        designService: designStudioMod?.service || null,
        getProjectComm,
        getProjectMeta,
        providerManager,
        onAudit,
        resolveSession,
      });
    }
  }

  // Dynamically load optional per-project Target Display Profile module (builder mode).
  // Adapts the builder session envelope ({ authenticated, user }) into the flat { role, actor }
  // identity contract expected by modules/display-profile/http.mjs (fail-closed if unauthenticated).
  const displayProfileHttpPath = path.join(resolvedModulesDir, 'display-profile', 'http.mjs');
  if (mode !== 'standalone' && existsSync(displayProfileHttpPath)) {
    const dpExports = await import(pathToFileURL(displayProfileHttpPath).href);
    const dpFactory =
      typeof dpExports.createDisplayProfileModule === 'function' ? dpExports.createDisplayProfileModule :
      typeof dpExports.default === 'function' ? dpExports.default :
      null;
    if (dpFactory) {
      const resolveDisplayProfileSession = resolveSession
        ? async (req) => {
            const sess = await resolveSession(req);
            if (!sess || typeof sess !== 'object' || sess.authenticated === false) return null;
            const userObj = sess.user && typeof sess.user === 'object' ? sess.user : sess;
            const isAdmin = Boolean(userObj.is_admin === true || userObj.is_admin === 1 || sess.is_admin === true);
            const rawRole = userObj.role ?? userObj.roleName ?? sess.role ?? (isAdmin ? 'admin' : '');
            const role = typeof rawRole === 'string' ? rawRole.trim() : '';
            if (!role) return null;
            const rawActor = userObj.actor ?? userObj.username ?? userObj.name ?? sess.actor ?? sess.username ?? role;
            const actor = typeof rawActor === 'string' && rawActor.trim() ? rawActor.trim() : role;
            return { role, actor };
          }
        : null;
      const displayProfileAudit = typeof onAudit === 'function'
        ? (evt) => {
            try {
              const action = String(evt?.action || 'DISPLAY_PROFILE_EVENT');
              const detail = typeof evt === 'string'
                ? evt
                : JSON.stringify({
                    projectId: evt?.projectId ?? null,
                    actor: evt?.actor ?? null,
                    presetId: evt?.presetId ?? null,
                    width: evt?.width ?? null,
                    height: evt?.height ?? null,
                  });
              onAudit(action, detail);
            } catch {
              // Audit sink errors must never disrupt display profile persistence.
            }
          }
        : null;
      displayProfileMod = await dpFactory({
        dataDir: resolvedDataDir,
        resolveSession: resolveDisplayProfileSession,
        onAudit: displayProfileAudit,
      });
    }
  }

  // Dynamically initialize unified MCP Bridge aggregating tools across all loaded modules
  let mcpBridge = null;
  const mcpBridgePath = path.join(CORE_DIR, 'mcpBridge.mjs');
  if (existsSync(mcpBridgePath)) {
    const mcpExports = await import(pathToFileURL(mcpBridgePath).href);
    if (typeof mcpExports.createMcpBridge === 'function') {
      mcpBridge = mcpExports.createMcpBridge({
        modules: [
          componentLibraryMod,
          designStudioMod,
          plantOrchestratorMod,
          ...modules.values(),
        ].filter(Boolean),
        resolveSession,
      });
    }
  }

  // Register Design Studio, Component Library, & Display Profile services with exportRuntimeZip (builder mode)
  let unregisterZipDesignServices = null;
  const exportZipPath = path.join(CORE_DIR, 'exportRuntimeZip.mjs');
  if ((designStudioMod?.service || componentLibraryMod?.service || displayProfileMod?.service) && existsSync(exportZipPath)) {
    try {
      const zipExports = await import(pathToFileURL(exportZipPath).href);
      if (typeof zipExports.registerRuntimeDesignServices === 'function') {
        const zipProjectRoot = path.resolve(resolvedModulesDir, '..');
        const zipServices = {
          designStudioService: designStudioMod?.service || null,
          componentLibraryService: componentLibraryMod?.service || null,
          displayProfileService: displayProfileMod?.service || null,
        };
        zipExports.registerRuntimeDesignServices(zipProjectRoot, zipServices);
        unregisterZipDesignServices = () => {
          zipExports.unregisterRuntimeDesignServices?.(zipProjectRoot, zipServices);
        };
      }
    } catch {
      // Optional in standalone runtimes where exportRuntimeZip.mjs is not packaged
    }
  }

  // Dynamically load optional Feature Builder API handler (modules/feature-builder/http.mjs)
  let featureBuilderHandler = null;
  const featureBuilderHttpPath = path.join(resolvedModulesDir, 'feature-builder', 'http.mjs');
  if (existsSync(featureBuilderHttpPath)) {
    const fbExports = await import(pathToFileURL(featureBuilderHttpPath).href);
    const fbFactory =
      typeof fbExports.createFeatureBuilderHandler === 'function' ? fbExports.createFeatureBuilderHandler :
      typeof fbExports.createHandler === 'function' ? fbExports.createHandler :
      typeof fbExports.createModule === 'function' ? fbExports.createModule :
      typeof fbExports.default === 'function' ? fbExports.default :
      null;

    if (fbFactory) {
      featureBuilderHandler = await fbFactory({
        runtimeDb,
        tagBus,
        featureProjectStore,
        entitlements: entitlementStore,
        getProjectComm,
        getProjectMeta,
        getProjectSubScadasExportBundle,
        getCatalogProfileDetail,
        mapCatalogPointToMapping,
        syncProjectState,
        archiveBuild,
        getBuildZip,
        listProjectBuilds,
        providerManager,
        designStudioService: designStudioMod?.service || null,
        componentLibraryService: componentLibraryMod?.service || null,
        displayProfileService: displayProfileMod?.service || null,
        mode,
        runtimeProjectId,
        modules,
        modulesDir: resolvedModulesDir,
        catalog: MODULE_CATALOG,
        presets: FEATURE_PRESETS,
        resolveBuilderSession,
      });
    }
  }

  // Start tagBus and all loaded modules
  tagBus.start();
  for (const mod of modules.values()) {
    if (typeof mod.start === 'function') {
      await mod.start();
    }
  }
  if (!redundancyPolicyRef.current) {
    wireRedundancyPolicy();
  }
  if (typeof rbacAdminMod?.start === 'function') {
    await rbacAdminMod.start();
  }
  if (typeof featureBuilderHandler?.start === 'function') {
    await featureBuilderHandler.start();
  }

  async function resolveAlarmCounts(projectId) {
    const alarmsMod = modules.get('alarms');
    if (!alarmsMod) return { activeCount: 0, unackCount: 0 };
    try {
      if (typeof alarmsMod.getSummary === 'function') {
        const summary = await alarmsMod.getSummary(projectId);
        const activeCount = Number(summary?.activeCount ?? summary?.active ?? summary?.activeAlarms ?? 0);
        const unackCount = Number(summary?.unackCount ?? 0);
        return {
          activeCount: Number.isFinite(activeCount) ? activeCount : 0,
          unackCount: Number.isFinite(unackCount) ? unackCount : 0,
        };
      }
      if (typeof alarmsMod.getActiveAlarmCount === 'function') {
        const count = await alarmsMod.getActiveAlarmCount(projectId);
        const activeCount = Number.isFinite(Number(count)) ? Number(count) : 0;
        const unackRaw = typeof alarmsMod.getUnackAlarmCount === 'function'
          ? await alarmsMod.getUnackAlarmCount(projectId)
          : 0;
        return {
          activeCount,
          unackCount: Number.isFinite(Number(unackRaw)) ? Number(unackRaw) : 0,
        };
      }
    } catch {
      return { activeCount: 0, unackCount: 0 };
    }
    return { activeCount: 0, unackCount: 0 };
  }

  /**
   * Handle HTTP requests for /api/modules/*, /api/feature-builder/*,
   * /api/component-library/*, /api/design-studio/*, /api/plant-orchestrator/*,
   * /api/display-profile/*, and /api/mcp/*.
   * Returns true if handled, false otherwise.
   *
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * @param {string} pathname
   * @param {URL} url
   * @returns {Promise<boolean>}
   */
  async function handle(req, res, pathname, url) {
    const isModulesRoute = pathname === '/api/modules' || pathname.startsWith('/api/modules/');
    const isFeatureBuilderRoute = pathname === '/api/feature-builder' || pathname.startsWith('/api/feature-builder/');
    const isComponentLibraryRoute = pathname === '/api/component-library' || pathname.startsWith('/api/component-library/');
    const isDesignStudioRoute = pathname === '/api/design-studio' || pathname.startsWith('/api/design-studio/');
    const isPlantOrchestratorRoute = pathname === '/api/plant-orchestrator' || pathname.startsWith('/api/plant-orchestrator/');
    const isDisplayProfileRoute = pathname === '/api/display-profile' || pathname.startsWith('/api/display-profile/');
    const isMcpRoute = pathname === '/api/mcp' || pathname.startsWith('/api/mcp/');
    if (
      !isModulesRoute &&
      !isFeatureBuilderRoute &&
      !isComponentLibraryRoute &&
      !isDesignStudioRoute &&
      !isPlantOrchestratorRoute &&
      !isDisplayProfileRoute &&
      !isMcpRoute
    ) {
      return false;
    }

    const method = (req.method || 'GET').toUpperCase();

    try {
      // 0a. /api/component-library/*
      if (isComponentLibraryRoute) {
        if (!componentLibraryMod) {
          sendJson(res, 404, {
            ok: false,
            error: 'Component Library module is not installed in this runtime.',
            code: 'COMPONENT_LIBRARY_UNAVAILABLE',
          });
          return true;
        }
        const subPath = pathname === '/api/component-library'
          ? '/'
          : pathname.slice('/api/component-library'.length) || '/';
        const handled = await componentLibraryMod.handleHttp(req, res, subPath, url);
        if (handled === false && !res.writableEnded) {
          sendJson(res, 404, { ok: false, error: `Unknown component-library route: ${subPath}` });
        }
        return true;
      }

      // 0b. /api/design-studio/*
      if (isDesignStudioRoute) {
        if (!designStudioMod) {
          sendJson(res, 404, {
            ok: false,
            error: 'Design Studio module is not installed in this runtime.',
            code: 'DESIGN_STUDIO_UNAVAILABLE',
          });
          return true;
        }
        const subPath = pathname === '/api/design-studio'
          ? '/'
          : pathname.slice('/api/design-studio'.length) || '/';
        const handled = await designStudioMod.handleHttp(req, res, subPath, url);
        if (handled === false && !res.writableEnded) {
          sendJson(res, 404, { ok: false, error: `Unknown design-studio route: ${subPath}` });
        }
        return true;
      }

      // 0c. /api/plant-orchestrator/*
      if (isPlantOrchestratorRoute) {
        if (!plantOrchestratorMod) {
          sendJson(res, 404, {
            ok: false,
            error: 'Plant Orchestrator module is not installed in this runtime.',
            code: 'PLANT_ORCHESTRATOR_UNAVAILABLE',
          });
          return true;
        }
        const subPath = pathname === '/api/plant-orchestrator'
          ? '/'
          : pathname.slice('/api/plant-orchestrator'.length) || '/';
        const handled = await plantOrchestratorMod.handleHttp(req, res, subPath, url, {
          mode,
          runtimeProjectId,
          resolveSession,
        });
        if (handled === false && !res.writableEnded) {
          sendJson(res, 404, { ok: false, error: `Unknown plant-orchestrator route: ${subPath}` });
        }
        return true;
      }

      // 0c2. /api/display-profile/*
      if (isDisplayProfileRoute) {
        if (!displayProfileMod) {
          sendJson(res, 404, {
            ok: false,
            error: 'Display Profile module is not installed in this runtime.',
            code: 'DISPLAY_PROFILE_UNAVAILABLE',
          });
          return true;
        }
        const subPath = pathname === '/api/display-profile'
          ? '/'
          : pathname.slice('/api/display-profile'.length) || '/';
        const handled = await displayProfileMod.handleHttp(req, res, subPath, url);
        if (handled === false && !res.writableEnded) {
          sendJson(res, 404, { ok: false, error: `Unknown display-profile route: ${subPath}` });
        }
        return true;
      }

      // 0d. /api/mcp/*
      if (isMcpRoute) {
        if (!mcpBridge) {
          sendJson(res, 404, {
            ok: false,
            error: 'MCP Bridge is not available in this runtime.',
            code: 'MCP_BRIDGE_UNAVAILABLE',
          });
          return true;
        }
        const subPath = pathname === '/api/mcp'
          ? '/'
          : pathname.slice('/api/mcp'.length) || '/';
        const handled = await mcpBridge.handleHttp(req, res, subPath, url, {
          mode,
          runtimeProjectId,
          resolveSession,
        });
        if (handled === false && !res.writableEnded) {
          sendJson(res, 404, { ok: false, error: `Unknown MCP route: ${subPath}` });
        }
        return true;
      }

      // 1. /api/feature-builder/*
      if (isFeatureBuilderRoute) {
        if (!featureBuilderHandler) {
          sendJson(res, 404, {
            ok: false,
            error: 'Feature Builder API is not installed in this runtime.',
            code: 'FEATURE_BUILDER_UNAVAILABLE',
          });
          return true;
        }
        const subPath = pathname === '/api/feature-builder'
          ? '/'
          : pathname.slice('/api/feature-builder'.length) || '/';
        const ctx = {
          runtimeDb,
          tagBus,
          featureProjectStore,
          entitlements: entitlementStore,
          getProjectComm,
          getProjectMeta,
          providerManager,
          designStudioService: designStudioMod?.service || null,
          componentLibraryService: componentLibraryMod?.service || null,
          displayProfileService: displayProfileMod?.service || null,
          mode,
          runtimeProjectId,
          modules,
          modulesDir: resolvedModulesDir,
          resolveBuilderSession,
        };
        const handled = typeof featureBuilderHandler === 'function'
          ? await featureBuilderHandler(req, res, subPath, url, ctx)
          : await featureBuilderHandler.handleHttp?.(req, res, subPath, url, ctx);

        if (handled === false && !res.writableEnded) {
          sendJson(res, 404, { ok: false, error: `Unknown feature-builder route: ${subPath}` });
        }
        return true;
      }

      // 2. GET /api/modules/catalog
      if (pathname === '/api/modules/catalog') {
        if (method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }
        const loadedModules = [...modules.values()]
          .sort((a, b) => (a.manifest?.order ?? 999) - (b.manifest?.order ?? 999))
          .map((m) => ({
            id: m.id,
            manifest: m.manifest || MODULE_BY_ID[m.id] || { id: m.id },
          }));

        sendJson(res, 200, {
          ok: true,
          mode,
          runtimeProjectId,
          catalog: MODULE_CATALOG,
          presets: FEATURE_PRESETS,
          loadedModules,
          loadedModuleIds: loadedModules.map((m) => m.id),
        });
        return true;
      }

      // 2b. GET /api/modules/entitlements/status?projectId=...
      if (pathname === '/api/modules/entitlements/status') {
        if (method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }
        const requestedProjectId = (url.searchParams.get('projectId') || '').trim();
        if (mode === 'standalone' && runtimeProjectId && requestedProjectId && requestedProjectId !== runtimeProjectId) {
          sendJson(res, 403, {
            ok: false,
            code: 'PROJECT_MISMATCH',
            error: 'Project scope mismatch in standalone runtime.',
          });
          return true;
        }
        const projectId = (mode === 'standalone' && runtimeProjectId)
          ? runtimeProjectId
          : (requestedProjectId || runtimeProjectId || '').trim();
        if (!projectId) {
          sendJson(res, 400, { ok: false, error: 'projectId query parameter is required.', code: 'MISSING_PROJECT_ID' });
          return true;
        }
        const status = entitlementStore.getProjectEntitlementStatus(projectId);
        sendJson(res, 200, status);
        return true;
      }

      // 2c. POST /api/modules/entitlements/apply
      if (pathname === '/api/modules/entitlements/apply') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }
        const body = await readJsonBody(req);
        const requestedProjectId = String(body?.projectId || url.searchParams.get('projectId') || '').trim();
        if (mode === 'standalone' && runtimeProjectId && requestedProjectId && requestedProjectId !== runtimeProjectId) {
          sendJson(res, 403, {
            ok: false,
            code: 'PROJECT_MISMATCH',
            error: 'Project scope mismatch in standalone runtime.',
          });
          return true;
        }
        const projectId = (mode === 'standalone' && runtimeProjectId)
          ? runtimeProjectId
          : (requestedProjectId || runtimeProjectId || '').trim();
        const rawGrant = body?.grant ?? body?.token;
        let builderSession = req?.builderSession || null;
        if (!builderSession && typeof resolveBuilderSession === 'function') {
          try {
            builderSession = resolveBuilderSession(req);
          } catch {
            builderSession = null;
          }
        }
        const sessionUsername =
          req?.rbacSession?.user?.username ||
          builderSession?.user?.username ||
          '';
        const actor = (typeof sessionUsername === 'string' && sessionUsername.trim())
          ? sessionUsername.trim()
          : (typeof body?.actor === 'string' && body.actor.trim() ? body.actor.trim() : 'engineer');
        const applied = await entitlementStore.applySignedGrant({
          projectId,
          rawGrant,
          actor,
        });
        // Synchronize updated entitlements into PG synchronously BEFORE returning 200 OK
        if (pgBridge && typeof pgBridge.syncProjectTopology === 'function') {
          if (!pgBridge.rawProjectId || projectId === pgBridge.rawProjectId || projectId === pgBridge.pgProjectId) {
            await pgBridge.syncProjectTopology({ entitlementStore });
          }
        }
        sendJson(res, 200, applied);
        return true;
      }

      // 2d. GET /api/modules/runtime-db/status (minimal safe fields — zero dbPath/serverVersion/dbName/raw error leaks)
      if (pathname === '/api/modules/runtime-db/status') {
        if (method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }
        if (pgBridge) {
          const pgStatus = await pgBridge.getStatus();
          sendJson(res, 200, {
            ok: Boolean(pgStatus.ok),
            engine: 'postgres',
            connected: Boolean(pgStatus.connected),
            mode,
            projectId: pgStatus.projectId,
            enabledPgModules: pgStatus.enabledPgModules,
            tableCount: pgStatus.tableCount,
            capabilities: pgStatus.capabilities,
            ...(pgStatus.error ? { error: pgStatus.error } : {}),
          });
          return true;
        }
        if (activePgRuntime && typeof activePgRuntime.health === 'function') {
          const health = await activePgRuntime.health();
          const capMode = health?.capabilities?.timescaledb ? 'timescaledb' : 'plain_pg16';
          sendJson(res, 200, {
            ok: Boolean(health.ok),
            engine: 'postgres',
            connected: Boolean(health.ok),
            mode,
            projectId: health.projectId || activePgProjectId,
            enabledPgModules: [...(health.enabledModules || [])],
            tableCount: Number(health.tableCount || 0),
            capabilities: { mode: capMode },
            ...(health.ok ? {} : { error: 'PostgreSQL health check failed.' }),
          });
          return true;
        }
        sendJson(res, 200, {
          ok: true,
          engine: 'sqlite',
          connected: true,
          mode,
          projectId: runtimeProjectId,
          enabledPgModules: [],
          tableCount: null,
          capabilities: { mode: 'sqlite_wal' },
        });
        return true;
      }

      // 3. GET /api/modules/project/:projectId/summary
      const projectSummaryMatch = pathname.match(/^\/api\/modules\/project\/([^/]+)\/summary$/);
      if (projectSummaryMatch) {
        if (method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }
        const requestedProjectId = decodeURIComponent(projectSummaryMatch[1]);
        if (mode === 'standalone' && runtimeProjectId && requestedProjectId !== runtimeProjectId) {
          sendJson(res, 403, {
            ok: false,
            code: 'PROJECT_SCOPE_MISMATCH',
            error: 'Project scope mismatch in standalone runtime.',
          });
          return true;
        }
        const projectId = mode === 'standalone' && runtimeProjectId ? runtimeProjectId : requestedProjectId;
        const featureCfg = featureProjectStore.getProjectFeatureConfig(projectId);
        const snapshot = tagBus.getLiveSnapshot(projectId);
        const alarmCounts = await resolveAlarmCounts(projectId);
        const activeAlarmCount = alarmCounts.activeCount;
        const unackAlarmCount = alarmCounts.unackCount;

        const enabledModules = MODULE_CATALOG
          .filter((entry) => {
            if (featureCfg.config.modules[entry.id] !== true) return false;
            if (mode === 'standalone') return modules.has(entry.id);
            return true;
          })
          .map((entry) => ({
            id: entry.id,
            name: entry.name,
            order: entry.order,
            group: entry.group,
            loaded: modules.has(entry.id),
          }));

        sendJson(res, 200, {
          ok: true,
          projectId,
          mode,
          built: featureCfg.configured,
          configured: featureCfg.configured,
          configRevision: featureCfg.configRevision,
          preset: featureCfg.config.preset,
          updatedAt: featureCfg.updatedAt,
          enabledModules,
          modules: featureCfg.config.modules,
          loadedModuleIds: [...modules.keys()],
          deviceCount: snapshot.devices.length,
          connectedDeviceCount: snapshot.devices.filter((d) => d.state === 'connected').length,
          tagCount: snapshot.tags.length,
          goodTagCount: snapshot.tags.filter((t) => t.quality === 'GOOD').length,
          activeAlarmCount,
          unackAlarmCount,
        });
        return true;
      }

      // 4. /api/modules/:moduleId/*
      const afterPrefix = pathname.slice('/api/modules/'.length);
      const slashIdx = afterPrefix.indexOf('/');
      const rawModuleId = slashIdx === -1 ? afterPrefix : afterPrefix.slice(0, slashIdx);
      const moduleId = decodeURIComponent(rawModuleId || '').trim();
      const subPath = slashIdx === -1 ? '/' : (afterPrefix.slice(slashIdx) || '/');

      if (!moduleId) {
        sendJson(res, 404, { ok: false, error: 'Module ID is required.' });
        return true;
      }

      if (moduleId === 'rbac-admin') {
        if (!rbacAdminMod || typeof rbacAdminMod.handleHttp !== 'function') {
          sendJson(res, 404, {
            ok: false,
            error: 'RBAC Admin module is not installed in this runtime.',
            code: 'MODULE_NOT_INSTALLED',
          });
          return true;
        }
        const rbacCtx = {
          runtimeDb,
          tagBus,
          featureProjectStore,
          getProjectComm,
          getProjectMeta,
          mode,
          runtimeProjectId,
          getRedundancyPolicy,
          resolveBuilderSession,
          moduleId: 'rbac-admin',
        };
        const handled = await rbacAdminMod.handleHttp(req, res, subPath, url, rbacCtx);
        if (handled === false && !res.writableEnded) {
          sendJson(res, 404, {
            ok: false,
            error: `Unknown route "${subPath}" for module "rbac-admin".`,
          });
        }
        return true;
      }

      const mod = modules.get(moduleId);
      if (!mod) {
        sendJson(res, 404, {
          ok: false,
          error: `Module "${moduleId}" is not installed in this runtime.`,
          code: 'MODULE_NOT_INSTALLED',
        });
        return true;
      }

      if (typeof mod.handleHttp !== 'function') {
        sendJson(res, 501, {
          ok: false,
          error: `Module "${moduleId}" does not expose an HTTP handler.`,
        });
        return true;
      }

      const isolateAskAiSqlite = moduleId === 'ask-ai' && configuredAskAiDbEngine === 'sqlite';
      const usePgProjectScope = !isolateAskAiSqlite && mod.dataMode === 'pg' && Boolean(activePgProjectId);
      const ctx = {
        runtimeDb,
        tagBus,
        commManager,
        featureProjectStore,
        entitlements: entitlementStore,
        getProjectComm,
        getProjectMeta,
        mode,
        port,
        runtimeProjectId: usePgProjectScope ? activePgProjectId : runtimeProjectId,
        runtimeProjectIdAlias: usePgProjectScope ? runtimeProjectId : null,
        pgRuntime: isolateAskAiSqlite ? null : activePgRuntime,
        pgProjectId: isolateAskAiSqlite ? null : activePgProjectId,
        pgBridge: isolateAskAiSqlite ? null : pgBridge,
        ...(moduleId === 'ask-ai' ? { dbEngine: configuredAskAiDbEngine } : {}),
        isLeaderForProject,
        isDeviceOwnedForProject,
        getRedundancyPolicy,
        rbacAdmin: rbacAdminMod,
        resolveBuilderSession,
        moduleId,
        modules,
      };

      const handled = await mod.handleHttp(req, res, subPath, url, ctx);
      if (handled === false && !res.writableEnded) {
        sendJson(res, 404, {
          ok: false,
          error: `Unknown route "${subPath}" for module "${moduleId}".`,
        });
      }
      return true;
    } catch (error) {
      if (!res.writableEnded && !res.destroyed) {
        const { status, payload } = normalizeErrorResponse(error);
        sendJson(res, status, payload);
      }
      return true;
    }
  }

  /**
   * Handle pre-auth redundancy cluster routes ONLY:
   *   - /api/modules/redundancy/peer/* (HMAC-SHA256 peer-to-peer endpoints)
   *   - GET|OPTIONS /api/modules/redundancy/health (load-balancer health probe)
   * Returns true if handled, false otherwise.
   */
  async function handleRedundancyPreAuth(req, res, pathname, url) {
    const method = String(req?.method || 'GET').toUpperCase();
    const isPeerRoute =
      pathname === '/api/modules/redundancy/peer' ||
      pathname.startsWith('/api/modules/redundancy/peer/');
    const isHealthRoute =
      pathname === '/api/modules/redundancy/health' &&
      (method === 'GET' || method === 'OPTIONS');
    if (!isPeerRoute && !isHealthRoute) {
      return false;
    }
    const redundancyMod = modules.get('redundancy');
    if (!redundancyMod || typeof redundancyMod.handlePreAuth !== 'function') {
      return false;
    }
    const subPath = pathname.slice('/api/modules/redundancy'.length) || '/';
    try {
      const handled = await redundancyMod.handlePreAuth(req, res, subPath, url);
      return handled !== false;
    } catch (error) {
      if (!res.writableEnded && !res.destroyed) {
        const { status, payload } = normalizeErrorResponse(error);
        sendJson(res, status, payload);
      }
      return true;
    }
  }

  /**
   * Gracefully shut down tagBus, all loaded modules, standalone design modules, and runtime SQLite DB.
   */
  async function close() {
    tagBus.stop();
    redundancyPolicyRef.current = null;
    commManager?.setRedundancyPolicy?.(null);
    tagBus?.setRedundancyPolicy?.(null);
    pgBridge?.setRedundancyPolicy?.(null);

    if (typeof unregisterZipDesignServices === 'function') {
      try {
        unregisterZipDesignServices();
      } catch {
        // Ignore unregister cleanup errors.
      }
      unregisterZipDesignServices = null;
    }

    if (typeof featureBuilderHandler?.stop === 'function') {
      try {
        await featureBuilderHandler.stop();
      } catch {
        // Continue closing remaining components.
      }
    }

    const loaded = [...modules.values()].reverse();
    for (const mod of loaded) {
      if (typeof mod.stop === 'function') {
        try {
          await mod.stop();
        } catch {
          // Continue closing remaining modules.
        }
      }
    }

    for (const standaloneMod of [rbacAdminMod, displayProfileMod, plantOrchestratorMod, designStudioMod, componentLibraryMod]) {
      if (typeof standaloneMod?.close === 'function') {
        try {
          await standaloneMod.close();
        } catch {
          // Continue closing remaining SQLite handles.
        }
      } else if (typeof standaloneMod?.stop === 'function') {
        try {
          await standaloneMod.stop();
        } catch {
          // Continue closing remaining modules.
        }
      }
    }

    if (pgBridge && typeof pgBridge.close === 'function') {
      try {
        await pgBridge.close();
      } catch {
        // Continue closing SQLite handle even if PG shutdown fails.
      }
    }

    runtimeDb.close();
  }

  return {
    handle,
    handleRedundancyPreAuth,
    getRedundancyPolicy: () => redundancyPolicyRef.current,
    close,
    tagBus,
    runtimeDb,
    pgRuntime: activePgRuntime,
    pgProjectId: activePgProjectId,
    pgBridge,
    featureProjectStore,
    entitlementStore,
    modules,
    componentLibrary: componentLibraryMod,
    designStudio: designStudioMod,
    plantOrchestrator: plantOrchestratorMod,
    displayProfile: displayProfileMod,
    rbacAdmin: rbacAdminMod,
    mcpBridge,
    exportRunnableZip: (opts) => {
      if (typeof featureBuilderHandler?.service?.exportRunnableZip !== 'function') {
        throw createHttpError(
          503,
          'Feature Builder service is unavailable; cannot export runnable standalone package.',
          { code: 'FEATURE_BUILDER_UNAVAILABLE' },
        );
      }
      return featureBuilderHandler.service.exportRunnableZip(opts);
    },
    catalog: MODULE_CATALOG,
    presets: FEATURE_PRESETS,
  };
}
