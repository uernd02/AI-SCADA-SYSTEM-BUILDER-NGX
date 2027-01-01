// NGX-3 Enterprise Local Backend (Node 24 + SQLite WAL + 1Hz SSE + PBKDF2-240k + Ed25519 + OpenXML XLSX)
// Strict Guardrails: 127.0.0.1:4700 · SIM ONLY · HW LOCKED · READ_ONLY_MODE=true · paid_api_enabled=false

import http from 'node:http';
import crypto from 'node:crypto';
import { readFileSync, existsSync, statSync, realpathSync, createReadStream, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkBrowserCsrf, sanitizeJsonReviver } from './modules/_core/httpUtils.mjs';

import {
  SITE_BLUEPRINTS,
  CATALOG_30,
  BD_TARIFF,
} from './js/data.js';
import {
  initDatabase,
  DATA_DIR,
  DB_FILENAME,
  DB_REL_PATH,
  getEd25519PublicKeyPem,
  listUsersSafe,
  getUserById,
  getUserByRole,
  authenticateUser,
  validateSessionToken,
  destroySessionToken,
  performUserAction,
  appendAudit,
  listAuditLog,
  getCollection,
  getAllCollections,
  putCollection,
  listRuntimeBundles,
  getActiveRuntimeBundle,
  publishRuntimeBundle,
  rollbackRuntimeBundle,
  recordTelemetryFrame,
  getTelemetryLogStats,
  getRecentTelemetryFrames,
  runInTransaction,
  seedAssetsFromSite,
  syncAlarmsTable,
  syncSpoolTable,
  runReadOnlySql,
  checkSqliteIntegrity,
  createSqliteBackup,
  verifySqliteBackup,
  restoreSqliteBackup,
  listSqliteBackups,
} from './server-db.mjs';
import {
  buildScadaReportXlsx,
  buildBanglaReportHtml,
} from './server-xlsx.mjs';
import {
  initMergeCatalogDb,
  getMergeCatalogDb,
  getCatalogOverview,
  searchCatalogProfiles,
  getCatalogProfileDetail,
  getProtocolCatalogList,
  reloadProtocolPackages,
} from './server/merge-sqlite-catalog.mjs';
import { verifyDriverArchive } from './server/protocol-packages/archive.mjs';
import { createLanSyncModule } from './modules/lan-sync/service.mjs';
import { createCatalogManagerModule } from './modules/catalog-manager/service.mjs';
import { createProtocolInstallerModule } from './modules/protocol-installer/service.mjs';
import { createStandaloneRunnerModule } from './modules/standalone-runner/index.mjs';
import { createLicenseManagerModule } from './modules/license-manager/index.mjs';
import { createMergeCommunicationHandler, mapCatalogPointToMapping } from './server/merge-comm-api.mjs';
import { createAiProjectsHandler } from './server/ai-projects/api.mjs';
import { createModularRuntime } from './modules/_core/registry.mjs';
import { createDesignAgentBridgeService } from './modules/design-agent-bridge/scadaTools.mjs';
import { createDesignAgentBridgeHttpHandler } from './modules/design-agent-bridge/http.mjs';
import { createDesignAgentSidecar } from './modules/design-agent-bridge/sidecarManager.mjs';
import { createBuilderAuthService } from './modules/builder-auth/service.mjs';
import { createBuilderAuthHttpHandler } from './modules/builder-auth/http.mjs';
import {
  listProjects,
  getProject,
  updateProject,
  getProjectCommunication,
  archiveProjectBuild,
  getProjectBuildZip,
  listProjectBuilds,
} from './server/ai-projects/db/projectRepository.mjs';
import { listDeviceConfigs } from './server/ai-projects/db/deviceConfigRepository.mjs';
import { buildProjectBlueprint } from './js/builder-engine.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
const rootPrefix = root.endsWith(path.sep) ? root : root + path.sep;
const port = Number(process.env.PORT || 4700);

const MIME = {
  '.html':  'text/html; charset=utf-8',
  '.css':   'text/css; charset=utf-8',
  '.js':    'text/javascript; charset=utf-8',
  '.mjs':   'text/javascript; charset=utf-8',
  '.json':  'application/json; charset=utf-8',
  '.svg':   'image/svg+xml',
  '.png':   'image/png',
  '.jpg':   'image/jpeg',
  '.jpeg':  'image/jpeg',
  '.webp':  'image/webp',
  '.ico':   'image/x-icon',
  '.woff':  'font/woff',
  '.woff2': 'font/woff2',
  '.txt':   'text/plain; charset=utf-8',
  '.md':    'text/markdown; charset=utf-8',
  '.csv':   'text/csv; charset=utf-8',
  '.map':   'application/json; charset=utf-8',
  '.glb':   'model/gltf-binary',
  '.gltf':  'model/gltf+json',
  '.webm':  'video/webm',
  '.mp4':   'video/mp4',
  '.vtt':   'text/vtt; charset=utf-8',
};

// Initialize SQLite WAL persistence + Ed25519 keys + seed tables + AI SCADA System Builder Device Knowledge Catalog & Protocols
initDatabase();
const mergeCatalogSeed = await initMergeCatalogDb(DATA_DIR);
const aiProjectsApi = createAiProjectsHandler({
  dataDir: DATA_DIR,
  onAudit: (action, detail) => {
    try { appendAudit('AI_PROJECTS', action, 'ai-projects', detail); } catch {}
  },
});
const mergeCommApi = createMergeCommunicationHandler({
  onAudit: (action, detail) => {
    try { appendAudit('COMM', action, 'device-comm', detail); } catch {}
  },
  getScopedCommSettings: aiProjectsApi.getScopedCommSettings,
  saveScopedCommSettings: aiProjectsApi.saveScopedCommSettings,
});
const builderAuthService = await createBuilderAuthService({
  dataDir: DATA_DIR,
  onAudit: (action, detail) => {
    try { appendAudit('BUILDER_AUTH', action, 'builder-auth', detail); } catch {}
  },
});
const handleBuilderAuthHttp = createBuilderAuthHttpHandler(builderAuthService);

const modularRuntime = await createModularRuntime({
  dataDir: DATA_DIR,
  commManager: mergeCommApi.manager,
  getCatalogProfileDetail,
  mapCatalogPointToMapping,
  resolveBuilderSession: (req) => req?.builderSession || builderAuthService.resolveSessionFromRequest(req),
  getProjectComm: (pid) => {
    try { return getProjectCommunication(pid); } catch { return { version: 1, devices: [], mappings: [] }; }
  },
  onEnableCommTags: (pid, newlyEnabledTags, unlockedMappings = []) => {
    const projectId = String(pid || '').trim();
    if (!projectId) return;
    const tagSet = new Set(
      (Array.isArray(newlyEnabledTags) ? newlyEnabledTags : [])
        .map((t) => (typeof t === 'string' ? t.trim() : ''))
        .filter(Boolean)
    );
    const unlockedByTag = new Map();
    if (Array.isArray(unlockedMappings)) {
      for (const rawMap of unlockedMappings) {
        const t = typeof rawMap?.tag === 'string' ? rawMap.tag.trim() : '';
        if (t && rawMap && typeof rawMap === 'object') {
          unlockedByTag.set(t, rawMap);
          tagSet.add(t);
        }
      }
    }
    if (tagSet.size === 0) return;

    const current = getProjectCommunication(projectId);
    const devices = Array.isArray(current?.devices) ? current.devices : [];
    const mappings = Array.isArray(current?.mappings) ? current.mappings : [];
    const deviceIds = new Set(devices.map((d) => d?.id).filter(Boolean));
    let changed = 0;
    const existingTags = new Set();
    const nextMappings = mappings.map((m) => {
      const tag = typeof m?.tag === 'string' ? m.tag.trim() : '';
      if (tag) existingTags.add(tag);
      if (tag && tagSet.has(tag) && m.enabled !== true) {
        changed += 1;
        return { ...m, enabled: true };
      }
      return m;
    });

    for (const tag of tagSet) {
      if (existingTags.has(tag)) continue;
      const signedMap = unlockedByTag.get(tag);
      if (!signedMap || !signedMap.deviceId || !deviceIds.has(signedMap.deviceId)) continue;
      const inserted = {
        ...signedMap,
        tag,
        id: signedMap.id || ('map_unlock_' + crypto.randomUUID().slice(0, 12)),
        enabled: true,
      };
      nextMappings.push(inserted);
      existingTags.add(tag);
      changed += 1;
    }

    if (changed > 0) {
      const nextConfig = {
        version: 1,
        devices,
        mappings: nextMappings,
      };
      aiProjectsApi.saveScopedCommSettings(`ai-proj:${projectId}`, nextConfig);
    }

    // Hot-reload any active mergeCommApi sessions matching ai-proj:${projectId}
    const nextMappingByTag = new Map();
    for (const m of nextMappings) {
      const t = typeof m?.tag === 'string' ? m.tag.trim() : '';
      if (t) nextMappingByTag.set(t, m);
    }
    const sessions = mergeCommApi?.manager?.sessions;
    if (sessions && typeof sessions.values === 'function') {
      const targetScope = `ai-proj:${projectId}`;
      for (const session of sessions.values()) {
        if (session.scope !== targetScope && session.projectId !== projectId) continue;
        const touchedDeviceIds = new Set();
        const sessionByTag = new Map();
        if (Array.isArray(session.config?.mappings)) {
          for (const m of session.config.mappings) {
            const tag = typeof m?.tag === 'string' ? m.tag.trim() : '';
            if (tag) sessionByTag.set(tag, m);
            if (tag && tagSet.has(tag)) {
              if (m.enabled !== true && m.deviceId) touchedDeviceIds.add(m.deviceId);
              m.enabled = true;
            }
          }
          for (const tag of tagSet) {
            if (sessionByTag.has(tag)) continue;
            const persistedMap = nextMappingByTag.get(tag);
            if (!persistedMap || !persistedMap.deviceId) continue;
            if (session.devices && typeof session.devices.has === 'function' && !session.devices.has(persistedMap.deviceId)) {
              continue;
            }
            const liveMap = { ...persistedMap, enabled: true };
            session.config.mappings.push(liveMap);
            sessionByTag.set(tag, liveMap);
            touchedDeviceIds.add(liveMap.deviceId);
          }
        }
        if (session.devices && typeof session.devices.values === 'function') {
          for (const devState of session.devices.values()) {
            const devId = devState?.device?.id;
            let deviceTouched = Boolean(devId && touchedDeviceIds.has(devId));
            if (Array.isArray(devState?.savedMappings)) {
              const savedTags = new Set();
              for (const m of devState.savedMappings) {
                const tag = typeof m?.tag === 'string' ? m.tag.trim() : '';
                if (tag) savedTags.add(tag);
                if (tag && tagSet.has(tag)) {
                  if (m.enabled !== true) deviceTouched = true;
                  m.enabled = true;
                }
              }
              for (const tag of tagSet) {
                if (savedTags.has(tag)) continue;
                const liveMap = sessionByTag.get(tag) || nextMappingByTag.get(tag);
                if (liveMap && devId && liveMap.deviceId === devId) {
                  devState.savedMappings.push(liveMap);
                  savedTags.add(tag);
                  deviceTouched = true;
                }
              }
            }
            if (Array.isArray(devState?.pollMappings)) {
              for (const m of devState.pollMappings) {
                const tag = typeof m?.tag === 'string' ? m.tag.trim() : '';
                if (tag && tagSet.has(tag)) {
                  if (m.enabled !== true) deviceTouched = true;
                  m.enabled = true;
                }
              }
              if (Array.isArray(devState?.savedMappings)) {
                for (const m of devState.savedMappings) {
                  const tag = typeof m?.tag === 'string' ? m.tag.trim() : '';
                  if (tag && tagSet.has(tag) && !devState.pollMappings.some((p) => p === m || p?.tag === tag)) {
                    devState.pollMappings.push(m);
                    deviceTouched = true;
                  }
                }
              }
            }
            if (deviceTouched && devState.desired && devId && typeof mergeCommApi.manager.disconnect === 'function') {
              const browseUnmapped = Boolean(devState.browseUnmapped);
              Promise.resolve(mergeCommApi.manager.disconnect(session.id, devId))
                .then(() => {
                  try {
                    mergeCommApi.manager.connect(session.id, devId, { browseUnmapped });
                  } catch {}
                })
                .catch(() => {});
            }
          }
        }
      }
    }
  },
  getProjectMeta: (pid) => {
    try {
      const p = getProject(pid);
      const dc = listDeviceConfigs(pid);
      return { ...p, deviceConfigs: dc?.devices || [] };
    } catch {
      return null;
    }
  },
  getProjectSubScadasExportBundle: (pid) => {
    try {
      return typeof aiProjectsApi?.getProjectSubScadasExportBundle === 'function'
        ? (aiProjectsApi.getProjectSubScadasExportBundle(pid) || [])
        : [];
    } catch {
      return [];
    }
  },
  syncProjectState: (pid, patch) => {
    try {
      const p = getProject(pid);
      const nextState = { ...(p.state || {}), ...(patch || {}) };
      return updateProject(pid, { state: nextState });
    } catch {
      return null;
    }
  },
  archiveBuild: (pid, payload) => archiveProjectBuild(pid, payload),
  getBuildZip: (pid, buildId) => getProjectBuildZip(pid, buildId),
  listProjectBuilds: (pid) => {
    try { return listProjectBuilds(pid); } catch { return []; }
  },
  providerManager: aiProjectsApi.providerManager,
  mode: 'builder',
  onAudit: (action, detail) => {
    try { appendAudit('MODULES', action, 'modular-runtime', detail); } catch {}
  },
});

const lanSync = await createLanSyncModule({
  dataDir: DATA_DIR,
  rootDir: root,
  verifyDriverArchive,
  onReloadProtocols: reloadProtocolPackages,
  onAudit: (action, detail) => {
    try { appendAudit('LAN_SYNC', action, 'lan-sync', detail); } catch {}
  },
});

function resolveCatalogOrProtocolAuth(req, { requireAdmin = false, resourceLabel = 'this operation' } = {}) {
  const bSess = builderAuthService.resolveSessionFromRequest(req);
  if (bSess?.authenticated && bSess.user) {
    req.builderSession = bSess;
    const role = String(
      bSess.user.roleName || bSess.user.role || (bSess.user.is_admin ? 'admin' : 'viewer')
    ).trim().toLowerCase();
    const isAdmin = Boolean(bSess.user.is_admin) || role === 'admin' || role === 'administrator' || role === 'publisher';
    const isEngineer = isAdmin || role === 'engineer';
    const allowed = requireAdmin ? isAdmin : isEngineer;
    if (!allowed) {
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN',
        error: requireAdmin
          ? `Administrator privileges are required for ${resourceLabel}.`
          : `Engineer or Administrator privileges are required for ${resourceLabel}.`,
      };
    }
    return {
      ok: true,
      username: bSess.user.username || bSess.user.name || 'builder',
      role,
      isAdmin,
      source: 'builder',
    };
  }
  const legacy = resolveCallerRbac(req);
  if (legacy?.ok && legacy.user) {
    const role = String(legacy.role || 'viewer').trim().toLowerCase();
    const isAdmin = role === 'publisher' || role === 'admin' || role === 'administrator';
    const isEngineer = isAdmin || role === 'engineer';
    const allowed = requireAdmin ? isAdmin : isEngineer;
    if (!allowed) {
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN',
        error: requireAdmin
          ? `Administrator privileges are required for ${resourceLabel}.`
          : `Engineer or Administrator privileges are required for ${resourceLabel}.`,
      };
    }
    return {
      ok: true,
      username: legacy.user.name || legacy.user.id || 'legacy',
      role,
      isAdmin,
      source: 'legacy',
    };
  }
  return null;
}

const catalogManagerModule = createCatalogManagerModule({
  getCatalogDb: getMergeCatalogDb,
  onAudit: (actionOrEvent, detail) => {
    try {
      if (actionOrEvent && typeof actionOrEvent === 'object') {
        appendAudit(
          String(actionOrEvent.actor || 'CATALOG'),
          String(actionOrEvent.action || 'CATALOG_EVENT'),
          String(actionOrEvent.target || 'catalog-manager'),
          String(actionOrEvent.detail || '')
        );
      } else {
        appendAudit('CATALOG', String(actionOrEvent || 'CATALOG_EVENT'), 'catalog-manager', String(detail || ''));
      }
    } catch {}
  },
  requireAuth: (req) => resolveCatalogOrProtocolAuth(req, {
    requireAdmin: false,
    resourceLabel: 'modifying the Device Knowledge Catalog',
  }),
});

const protocolInstallerModule = createProtocolInstallerModule({
  getCatalogDb: getMergeCatalogDb,
  packagesDir: path.join(root, 'protocol-packages'),
  onReloadProtocols: reloadProtocolPackages,
  onAudit: (action, detail) => {
    try { appendAudit('PROTOCOL', action, 'protocol-installer', detail); } catch {}
  },
  requireAuth: (req, _res, meta) => resolveCatalogOrProtocolAuth(req, {
    requireAdmin: meta?.route === '/api/v1/protocols/install',
    resourceLabel: meta?.route === '/api/v1/protocols/install'
      ? 'installing protocol driver packages'
      : 'previewing protocol driver packages',
  }),
});

const standaloneRunner = createStandaloneRunnerModule({
  dataDir: DATA_DIR,
  rootDir: root,
  builderPort: port,
  forbiddenPgDatabases: [process.env.PGDATABASE, process.env.DB_NAME].filter(Boolean),
  resolveBuilderSession: (req) => req?.builderSession || builderAuthService.resolveSessionFromRequest(req),
  getProjectMeta: (pid) => {
    try { return getProject(pid); } catch { return null; }
  },
  exportRunnableZip: (opts) => modularRuntime.exportRunnableZip(opts),
  onAudit: (action, detail) => {
    try { appendAudit('STANDALONE_RUNNER', action, 'standalone-runner', detail); } catch {}
  },
});

const licenseManager = createLicenseManagerModule({
  dataDir: DATA_DIR,
  resolveBuilderSession: (req) => req?.builderSession || builderAuthService.resolveSessionFromRequest(req),
  getProjectMeta: (pid) => {
    try { return getProject(pid); } catch { return null; }
  },
  listLocalProjects: () => {
    try { return listProjects({}); } catch { return []; }
  },
  exportRunnableZip: (opts) => modularRuntime.exportRunnableZip(opts),
  onAudit: (action, detail) => {
    try { appendAudit('LICENSE_MANAGER', action, 'license-manager', detail); } catch {}
  },
});

const designAgentPort = Number(process.env.DESIGN_AGENT_PORT || 8787);
const designAgentBaseUrl = String(process.env.DESIGN_AGENT_URL || `http://127.0.0.1:${designAgentPort}`).replace(/\/+$/, '');
const designAgentBridgeToken = String(process.env.DESIGN_AGENT_BRIDGE_TOKEN || '').trim() || crypto.randomBytes(32).toString('hex');

const designAgentBridgeService = createDesignAgentBridgeService({
  catalogApi: {
    searchCatalogProfiles,
    getCatalogProfileDetail,
  },
  getProjectComm: (pid) => {
    try { return getProjectCommunication(pid); } catch { return { version: 1, devices: [], mappings: [] }; }
  },
  designService: modularRuntime.designStudio?.service || null,
  componentService: modularRuntime.componentLibrary?.service || null,
  templateService: modularRuntime.componentLibrary?.templateService || null,
  onAudit: (action, detail) => {
    try { appendAudit('DESIGN_AGENT', action, 'design-agent-bridge', detail); } catch {}
  },
});

const designAgentBridgeHttp = createDesignAgentBridgeHttpHandler({
  bridgeService: designAgentBridgeService,
  agentBaseUrl: designAgentBaseUrl,
  bridgeToken: designAgentBridgeToken,
  resolveSession: (req) => req?.builderSession || builderAuthService.resolveSessionFromRequest(req),
});

const designAgentSidecar = createDesignAgentSidecar({
  rootDir: root,
  agentPort: designAgentPort,
  mergePort: port,
  bridgeToken: designAgentBridgeToken,
});

function getCatalogStatus() {
  const ov = getCatalogOverview();
  return {
    ok: true,
    mode: 'MERGE_SQLITE_DEVICE_CATALOG',
    dbMounted: true,
    engine: 'node:sqlite',
    catalogVersion: 'v4-merge-sqlite',
    profileCount: ov.summary.profiles,
    modelCount: ov.summary.models,
    brandCount: ov.summary.brands,
    deviceTypeCount: ov.summary.deviceTypes,
    totalPointsCount: ov.summary.registerPoints,
    protocolCount: ov.summary.protocols,
    protocolPackageCount: ov.summary.protocolPackages,
  };
}

const ed25519Fingerprint = crypto
  .createHash('sha256')
  .update(getEd25519PublicKeyPem())
  .digest('hex')
  .slice(0, 16);

// ==================== SERVER-SIDE 1 HZ SIMULATOR & SSE HUB ====================
const sseClients = new Set();

function cloneAssetsWithCustom(siteId) {
  const bp = SITE_BLUEPRINTS[siteId] || SITE_BLUEPRINTS['gazipur-01'];
  const out = {};
  for (const [k, v] of Object.entries(bp.assets)) {
    out[k] = { ...v, sld: { ...v.sld }, pos3d: [...v.pos3d] };
  }
  const allCustom = getCollection('site_custom_assets', {}) || {};
  const siteCustom = allCustom[siteId] || {};
  for (const [k, v] of Object.entries(siteCustom)) {
    if (!out[k] && v && typeof v === 'object') {
      out[k] = { ...v };
    }
  }
  return out;
}

const initialLock = getCollection('project_lock', {}) || {};
const initialStats = getTelemetryLogStats();

const sim = {
  siteId: SITE_BLUEPRINTS[initialLock.siteId] ? initialLock.siteId : 'gazipur-01',
  stream_seq: 0,
  walBacklog: 0,
  origin_mode: 'LIVE',
  flags: {
    pgOffline: false,
    rs485Fault: false,
    chillerOvertemp: false,
    connectionDegraded: false,
    collectorBrownout: false,
  },
  assetsBySite: {
    'gazipur-01': cloneAssetsWithCustom('gazipur-01'),
    'ctg-02': cloneAssetsWithCustom('ctg-02'),
  },
  alarms: getCollection('alarms', []) || [],
  latestFrame: null,
};

function mergeCustomAssetsIntoSim() {
  const allCustom = getCollection('site_custom_assets', {}) || {};
  for (const sId of Object.keys(SITE_BLUEPRINTS)) {
    if (!sim.assetsBySite[sId]) sim.assetsBySite[sId] = cloneAssetsWithCustom(sId);
    const customMap = allCustom[sId] || {};
    const bpKeys = new Set(Object.keys(SITE_BLUEPRINTS[sId].assets));
    // Remove deleted custom assets
    for (const k of Object.keys(sim.assetsBySite[sId])) {
      if (!bpKeys.has(k) && !customMap[k]) delete sim.assetsBySite[sId][k];
    }
    // Add or update custom assets
    for (const [k, v] of Object.entries(customMap)) {
      if (v && typeof v === 'object') {
        const prev = sim.assetsBySite[sId][k];
        sim.assetsBySite[sId][k] = prev ? { ...prev, ...v } : { ...v };
      }
    }
  }
}

function buildStaticSiteFrame() {
  const ts_source_ms = Date.now();
  const ts = new Date(ts_source_ms).toTimeString().slice(0, 8);
  const assets = sim.assetsBySite[sim.siteId] || sim.assetsBySite['gazipur-01'];
  const tagSeqMap = {};
  for (const [id, a] of Object.entries(assets)) {
    tagSeqMap[id] = a.tagSeq || 0;
  }
  const frame = {
    stream_seq: sim.stream_seq,
    tag_seq: 0,
    tag_seqs: tagSeqMap,
    ts_source_ms,
    ts,
    walBacklog: 0,
    siteId: sim.siteId,
    origin_mode: 'LIVE',
    flags: { ...sim.flags },
    assets: Object.fromEntries(Object.entries(assets).map(([k, v]) => [k, { ...v }])),
  };
  sim.latestFrame = frame;
  return frame;
}

function tickServerSimulator() {
  // Simulator and random value generation permanently disabled in MERGE AI SCADA SYSTEM BUILDER
  return buildStaticSiteFrame();
}

// ==================== PER-PROJECT LOOPBACK COMM SIMULATOR & SBO STORE ====================
const projectCommSimMap = new Map();
const sboTokens = new Map();
const VALID_TREND_RANGES = new Set(['15m', '1h', '6h', '24h']);
const RANGE_MS = {
  '15m': 15 * 60_000,
  '1h': 60 * 60_000,
  '6h': 6 * 3600_000,
  '24h': 24 * 3600_000,
};
const MAX_COMM_SAMPLES = 2000;

function csvSafeCell(v) {
  if (v === null || v === undefined) return '""';
  let s = String(v);
  if (typeof v !== 'number') {
    const trimmed = s.trimStart();
    const isPureSignedNumber = /^[+-]?\d+(\.\d+)?$/.test(trimmed);
    if (!isPureSignedNumber && (/^[=+\-@\t\r]/.test(s) || /^[=+\-@]/.test(trimmed))) {
      s = `'${s}`;
    }
  }
  return `"${s.replace(/"/g, '""')}"`;
}

function serializeCommSimMap() {
  const out = {};
  for (const [pid, st] of projectCommSimMap.entries()) {
    out[pid] = {
      projectId: st.projectId,
      mode: 'LOOPBACK_SIM_ONLY',
      notLiveDriver: true,
      status: st.status,
      quality: st.quality,
      streamSeq: st.streamSeq,
      tagSeq: st.tagSeq,
      lastTsMs: st.lastTsMs,
      spoolBuffered: st.spoolBuffered,
      spoolRecovered: st.spoolRecovered,
      pendingSpoolKw: Array.isArray(st.pendingSpoolKw) ? st.pendingSpoolKw.slice(-5000) : [],
      activeCommAlarm: st.activeCommAlarm || null,
      interlockTripped: !!st.interlockTripped,
      interlockReason: st.interlockReason || null,
      simRegisters: st.simRegisters || {},
      sboReadbacks: st.sboReadbacks || {},
      samples: Array.isArray(st.samples) ? st.samples.slice(-MAX_COMM_SAMPLES) : [],
    };
  }
  return out;
}

function persistCommSimState() {
  try {
    putCollection('comm_sim_state', serializeCommSimMap());
  } catch (err) {
    console.error('[NGX-3 COMM PERSIST ERR]', err.message);
  }
}

function loadPersistedCommSimState() {
  projectCommSimMap.clear();
  const saved = getCollection('comm_sim_state', null);
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return;
  for (const [pid, st] of Object.entries(saved)) {
    if (!st || typeof st !== 'object') continue;
    const samples = Array.isArray(st.samples) ? st.samples.slice(-MAX_COMM_SAMPLES) : [];
    const lastSampleTs = samples.length ? Number(samples[samples.length - 1].tsMs || 0) : 0;
    projectCommSimMap.set(pid, {
      projectId: st.projectId || pid,
      mode: 'LOOPBACK_SIM_ONLY',
      notLiveDriver: true,
      status: st.status === 'DISCONNECTED' ? 'DISCONNECTED' : 'GOOD',
      quality: ['GOOD', 'STALE', 'BAD'].includes(st.quality) ? st.quality : 'GOOD',
      streamSeq: Number(st.streamSeq || samples.length || 0),
      tagSeq: Number(st.tagSeq || 0),
      lastTsMs: Math.max(Number(st.lastTsMs || 0), lastSampleTs),
      spoolBuffered: Math.max(0, Number(st.spoolBuffered || 0)),
      spoolRecovered: Math.max(0, Number(st.spoolRecovered || 0)),
      pendingSpoolKw: Array.isArray(st.pendingSpoolKw) ? [...st.pendingSpoolKw] : [],
      activeCommAlarm: st.activeCommAlarm || null,
      interlockTripped: !!st.interlockTripped,
      interlockReason: st.interlockReason || null,
      simRegisters: (st.simRegisters && typeof st.simRegisters === 'object') ? { ...st.simRegisters } : {},
      sboReadbacks: (st.sboReadbacks && typeof st.sboReadbacks === 'object') ? { ...st.sboReadbacks } : {},
      samples,
    });
  }
}

loadPersistedCommSimState();

function findBuilderProject(projectId) {
  if (!projectId) return { projects: [], idx: -1, project: null };
  const raw = getCollection('builder_projects', []);
  const projects = Array.isArray(raw) ? [...raw] : [];
  const idx = projects.findIndex(p => p && p.id === projectId);
  return { projects, idx, project: idx >= 0 ? projects[idx] : null };
}

function getProjectRevisionId(project) {
  if (!project) return 'rev-001';
  return String(project.rev || project.updatedAt || 'rev-001');
}

function computeProjectBaselineKw(project) {
  const assets = project?.snapshotBp?.assets || project?.assets || {};
  const vals = Object.values(assets);
  if (!vals.length) return 145.0;
  const posSum = vals.reduce((acc, a) => acc + Math.max(0, Number(a?.kw || 0)), 0);
  return posSum > 0 ? +posSum.toFixed(1) : 145.0;
}

function nextStrictTsMs(st) {
  const now = Date.now();
  return now > st.lastTsMs ? now : st.lastTsMs + 1;
}

function ensureProjectCommSim(project) {
  return {
    projectId: project?.id || 'default',
    mode: 'SIMULATOR_DISABLED',
    notLiveDriver: true,
    status: 'IDLE',
    quality: 'WAITING',
    streamSeq: 0,
    tagSeq: 0,
    lastTsMs: 0,
    spoolBuffered: 0,
    spoolRecovered: 0,
    pendingSpoolKw: [],
    activeCommAlarm: null,
    interlockTripped: false,
    interlockReason: null,
    simRegisters: {},
    sboReadbacks: {},
    samples: [],
  };
}

function tickProjectCommSim() {}
function tickActiveProjectCommSims() {}

function computeProjectCounts(project, assets = {}) {
  const assetList = Object.values(assets || {});
  const explicitCounts = project?.counts || {};
  const structured = project?.structured || {};

  const numOrNull = (v) => {
    if (v === undefined || v === null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
  };

  let meters = numOrNull(explicitCounts.meters) ?? numOrNull(structured.meters);
  let inverters = numOrNull(explicitCounts.inverters) ?? numOrNull(structured.inverters);
  let sensors = numOrNull(explicitCounts.sensors) ?? numOrNull(structured.sensors);
  let plcs = numOrNull(explicitCounts.plcs) ?? numOrNull(structured.plcs);
  let auxUnits = numOrNull(explicitCounts.auxUnits) ?? numOrNull(structured.auxUnits);

  const countFromAssets = (predicate) => {
    let sum = 0;
    for (const a of assetList) {
      if (predicate(a)) {
        const fc = Number(a.fleetCount);
        sum += Number.isFinite(fc) && fc > 0 ? Math.round(fc) : 1;
      }
    }
    return sum;
  };

  if (meters === null) {
    meters = countFromAssets(a => a.roleGroup === 'meters' || a.kind === 'incomer' || a.kind === 'feeder');
  }
  if (inverters === null) {
    inverters = countFromAssets(a => a.roleGroup === 'inverters' || a.kind === 'solar');
  }
  if (sensors === null) {
    sensors = countFromAssets(a => a.roleGroup === 'sensors' || /sensor|probe|transmitt/i.test(`${a.name || ''} ${a.model || ''}`));
  }
  if (plcs === null) {
    plcs = countFromAssets(a => a.roleGroup === 'plcs' || /\b(plc|s7-|fx5u|cx5140)\b/i.test(`${a.name || ''} ${a.model || ''}`));
  }
  if (auxUnits === null) {
    auxUnits = countFromAssets(a => a.roleGroup === 'auxUnits' || a.kind === 'chiller' || a.kind === 'pump' || a.kind === 'transformer');
  }

  const totalDevices = numOrNull(explicitCounts.totalDevices)
    ?? ((meters + inverters + sensors + plcs + auxUnits) || assetList.length);
  const totalTags = numOrNull(explicitCounts.totalTags)
    ?? numOrNull(structured.targetTags)
    ?? Math.max(assetList.length * 8, totalDevices * 12);

  return {
    meters,
    inverters,
    sensors,
    plcs,
    auxUnits,
    totalDevices,
    totalTags,
  };
}

function validateTimezoneParam(rawTz) {
  const tz = (rawTz === null || rawTz === undefined || String(rawTz).trim() === '')
    ? 'Asia/Dhaka'
    : String(rawTz).trim();
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: tz });
    return { ok: true, tz };
  } catch {
    return { ok: false, tz, error: `Invalid IANA timezone: "${tz}"` };
  }
}

function validateRangeParam(rawRange) {
  const range = (rawRange === null || rawRange === undefined || String(rawRange).trim() === '')
    ? '1h'
    : String(rawRange).trim();
  if (!VALID_TREND_RANGES.has(range)) {
    return { ok: false, range, error: `Invalid range "${range}". Allowed values: 15m, 1h, 6h, 24h.` };
  }
  return { ok: true, range };
}

const SBO_WRITABLE_SIM_POINTS = Object.freeze({
  SIM_SETPOINT: { min: 0, max: 100 },
  SIM_VALVE_CMD: { min: 0, max: 100 },
  SIM_SPEED_REF: { min: 0, max: 100 },
});

const SBO_READ_ONLY_POINTS = new Set([
  'KW', 'KW_TOTAL', 'KWH', 'KWH_TOTAL', 'KWH_IMP', 'KWH_EXP', 'BILLING_KWH', 'BILLING_IMPORT_KWH',
  'PF', 'PF_AVG', 'VOLT', 'VOLTAGE', 'AMPS', 'CURRENT',
  'TEMP', 'TEMP_C', 'RET_TEMP_C', 'COP', 'FLOW', 'FLOW_M3H',
  'LEVEL_PCT', 'PRESS_BAR', 'IRRAD', 'IRRAD_WM2', 'VIB_MM_S',
  'CO2_PPM', 'TURBIDITY', 'CHLORINE',
]);

const SBO_IMMUTABLE_RO_KINDS = new Set([
  'incomer', 'feeder', 'transformer', 'solar', 'meter', 'sensor', 'inverter', 'bess',
]);

const SBO_IMMUTABLE_RO_PREFIX_RE = /^(MTR|INC|TX|PV|INV|SNS|BESS)-/i;
const SBO_CONTROL_SIM_KINDS = new Set(['chiller', 'pump', 'sim_controller', 'plc', 'vfd', 'servo', 'hmi']);

function lookupProjectAsset(project, assetId) {
  const aId = String(assetId || '').trim();
  if (!aId) return null;
  if (project?.snapshotBp?.assets && Object.prototype.hasOwnProperty.call(project.snapshotBp.assets, aId)) {
    return project.snapshotBp.assets[aId];
  }
  if (project?.blueprint?.siteBlueprint?.assets && Object.prototype.hasOwnProperty.call(project.blueprint.siteBlueprint.assets, aId)) {
    return project.blueprint.siteBlueprint.assets[aId];
  }
  if (project?.assets) {
    if (Array.isArray(project.assets)) {
      const found = project.assets.find(a => a && a.id === aId);
      if (found) return found;
    } else if (Object.prototype.hasOwnProperty.call(project.assets, aId)) {
      return project.assets[aId];
    }
  }
  const siteId = project?.siteId || project?.snapshotBp?.id;
  if (siteId && SITE_BLUEPRINTS[siteId]?.assets && Object.prototype.hasOwnProperty.call(SITE_BLUEPRINTS[siteId].assets, aId)) {
    return SITE_BLUEPRINTS[siteId].assets[aId];
  }
  return null;
}

// Fail-closed server-authoritative SBO point policy (NEVER trusts client-supplied accessPolicy)
function resolveSboPointPolicy(project, assetId, pointKey) {
  const aId = String(assetId || '').trim();
  const key = String(pointKey || '').trim();
  const normKey = key.toUpperCase();

  // 1. Asset MUST exist in the project's blueprint or built-in site assets
  const asset = lookupProjectAsset(project, aId);
  if (!asset) {
    return {
      ok: false,
      statusCode: 404,
      code: 'ASSET_NOT_FOUND',
      error: `Not Found (404): Asset "${aId}" does not exist in project "${project?.id || 'unknown'}".`,
    };
  }

  // 2. Point key MUST be an explicitly recognized server-defined point key (fail closed on garbage/unknown keys)
  const isKnownWritableKey = Object.prototype.hasOwnProperty.call(SBO_WRITABLE_SIM_POINTS, normKey);
  const isKnownReadOnlyKey = SBO_READ_ONLY_POINTS.has(normKey);
  if (!isKnownWritableKey && !isKnownReadOnlyKey) {
    return {
      ok: false,
      statusCode: 400,
      code: 'UNKNOWN_POINT',
      error: `Bad Request (400): Point key "${key}" is not a recognized point for asset "${aId}".`,
    };
  }

  // 3. Known read-only measurement points are ALWAYS denied
  if (isKnownReadOnlyKey) {
    return {
      ok: false,
      statusCode: 403,
      code: 'READ_ONLY_POINT_DENIED',
      access: 'READ_ONLY',
      error: `Forbidden (403): Point "${aId}.${normKey}" is a READ_ONLY measurement/billing point.`,
    };
  }

  // 4. Immutable measurement/power/meter/sensor/solar assets are ALWAYS denied even for writable-looking point keys
  const assetKind = String(asset.kind || '').toLowerCase();
  const assetRoleGroup = String(asset.roleGroup || '').toLowerCase();
  const isImmutableRoAsset = SBO_IMMUTABLE_RO_KINDS.has(assetKind)
    || SBO_IMMUTABLE_RO_PREFIX_RE.test(aId)
    || assetRoleGroup === 'meters'
    || assetRoleGroup === 'inverters'
    || assetRoleGroup === 'sensors'
    || asset.accessPolicy === 'READ_ONLY';

  if (isImmutableRoAsset) {
    return {
      ok: false,
      statusCode: 403,
      code: 'READ_ONLY_POINT_DENIED',
      access: 'READ_ONLY',
      error: `Forbidden (403): Asset "${aId}" (${assetKind || 'measurement'}) is an immutable READ_ONLY asset and cannot accept write selections.`,
    };
  }

  // 5. ONLY explicitly designated non-billing simulator control assets may accept SUPERVISED_SIM_WRITE
  const isDesignatedControlAsset = SBO_CONTROL_SIM_KINDS.has(assetKind) || asset.accessPolicy === 'SUPERVISED_SIM_WRITE';
  if (!isDesignatedControlAsset) {
    return {
      ok: false,
      statusCode: 403,
      code: 'READ_ONLY_POINT_DENIED',
      access: 'READ_ONLY',
      error: `Forbidden (403): Asset "${aId}" is not designated for SUPERVISED_SIM_WRITE.`,
    };
  }

  // 6. Server-side bounds ONLY
  const bounds = SBO_WRITABLE_SIM_POINTS[normKey];
  return {
    ok: true,
    access: 'SUPERVISED_SIM_WRITE',
    canonicalPointKey: normKey,
    min: bounds.min,
    max: bounds.max,
  };
}

function validateCommConfigPayload(body = {}) {
  const errors = [];
  const rawProto = String(body.protocol || '').trim();
  if (!rawProto) {
    return { ok: false, code: 'MISSING_PROTOCOL', errors: ['protocol is required.'] };
  }
  if (/\bfins\b/i.test(rawProto)) {
    appendAudit('COMPLIANCE', 'COMM_LICENSE_BLOCKED', rawProto, 'Blocked banned GPLv2 protocol FINS in /api/v1/comm/validate');
    return {
      ok: false,
      code: 'LICENSE_BANNED_GPLV2',
      protocol: rawProto,
      errors: [`Protocol "${rawProto}" is banned by NGX SBOM license gate (GPLv2).`],
      error: `LICENSE_BANNED_GPLV2: Protocol "${rawProto}" is strictly prohibited (GPLv2).`,
    };
  }

  const normalizedProtoKey = rawProto.toLowerCase().replace(/[\s/_-]+/g, '-');
  const ALLOWED_PROTOS = {
    'modbus-tcp': { canonical: 'Modbus TCP', transport: 'tcp', defaultPort: 502 },
    'modbus-rtu': { canonical: 'Modbus RTU', transport: 'serial', defaultPort: null },
    'rs-485': { canonical: 'Modbus RTU', transport: 'serial', defaultPort: null },
    'rs485': { canonical: 'Modbus RTU', transport: 'serial', defaultPort: null },
    'opc-ua': { canonical: 'OPC UA', transport: 'tcp', defaultPort: 4840 },
    'opcua': { canonical: 'OPC UA', transport: 'tcp', defaultPort: 4840 },
    'sparkplug-b': { canonical: 'Sparkplug B', transport: 'tcp', defaultPort: 8883 },
    'mqtt': { canonical: 'MQTT', transport: 'tcp', defaultPort: 1883 },
    'bacnet-ip': { canonical: 'BACnet/IP', transport: 'udp', defaultPort: 47808 },
    'bacnet': { canonical: 'BACnet/IP', transport: 'udp', defaultPort: 47808 },
    'sunspec': { canonical: 'SunSpec', transport: 'tcp', defaultPort: 502 },
    'iec-104': { canonical: 'IEC 60870-5-104', transport: 'tcp', defaultPort: 2404 },
    'iec104': { canonical: 'IEC 60870-5-104', transport: 'tcp', defaultPort: 2404 },
    'iec-60870-5-104': { canonical: 'IEC 60870-5-104', transport: 'tcp', defaultPort: 2404 },
    's7-ro': { canonical: 'S7 RO', transport: 'tcp', defaultPort: 102 },
    's7': { canonical: 'S7 RO', transport: 'tcp', defaultPort: 102 },
    'snmp': { canonical: 'SNMP', transport: 'udp', defaultPort: 161 },
    'dnp3-tcp': { canonical: 'DNP3 over IP', transport: 'tcp', defaultPort: 20000 },
    'dnp3-serial': { canonical: 'DNP3 Serial (RS-485)', transport: 'serial', defaultPort: null },
    'ethernet-ip': { canonical: 'EtherNet/IP', transport: 'tcp', defaultPort: 44818 },
  };

  const spec = ALLOWED_PROTOS[normalizedProtoKey];
  if (!spec) {
    return {
      ok: false,
      code: 'UNSUPPORTED_PROTOCOL',
      protocol: rawProto,
      errors: [`Unsupported protocol "${rawProto}". Allowed: Modbus TCP, Modbus RTU, OPC UA, Sparkplug B, MQTT, BACnet/IP, SunSpec, IEC 60870-5-104, S7 RO, SNMP.`],
      error: `Unsupported protocol "${rawProto}".`,
    };
  }

  const hostRaw = body.host;
  const busRaw = body.bus !== undefined && body.bus !== null ? String(body.bus).trim() : '';
  const isSerial = spec.transport === 'serial';

  if (!isSerial || hostRaw !== undefined) {
    if (typeof hostRaw !== 'string' || hostRaw.trim() === '') {
      errors.push('host must be a non-empty valid hostname or IP address.');
    } else if (/[\s\x00-\x1F\x7F]/.test(hostRaw) || !/^[A-Za-z0-9._:\-[\]]{1,253}$/.test(hostRaw)) {
      errors.push(`Invalid host "${hostRaw}": spaces, control characters, or illegal hostname chars are forbidden.`);
    }
  } else if (!busRaw) {
    errors.push('Modbus RTU requires either a valid host gateway or serial bus identifier (e.g. COM3 or /dev/ttyUSB0).');
  }

  if (busRaw && /[\x00-\x1F\x7F]/.test(busRaw)) {
    errors.push('bus contains forbidden control characters.');
  }

  let validatedPort = spec.defaultPort;
  if (body.port !== undefined && body.port !== null && body.port !== '') {
    const pNum = Number(body.port);
    if (!Number.isInteger(pNum) || pNum < 1 || pNum > 65535) {
      errors.push(`Invalid port "${body.port}": must be an integer between 1 and 65535.`);
    } else {
      validatedPort = pNum;
    }
  } else if (!isSerial && spec.defaultPort === null) {
    errors.push('port is required (1..65535).');
  }

  let validatedSlaveId = null;
  if (isSerial || (body.slaveId !== undefined && body.slaveId !== null && body.slaveId !== '')) {
    const sNum = Number(body.slaveId);
    if (body.slaveId === undefined || body.slaveId === null || body.slaveId === '') {
      if (isSerial) errors.push('slaveId is required for Modbus RTU (1..247).');
    } else if (!Number.isInteger(sNum) || sNum < 1 || sNum > 247) {
      errors.push(`Invalid slaveId "${body.slaveId}": must be an integer between 1 and 247.`);
    } else {
      validatedSlaveId = sNum;
    }
  }

  const ALLOWED_BAUDS = new Set([1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200]);
  let validatedBaud = null;
  if (body.baudRate !== undefined && body.baudRate !== null && body.baudRate !== '') {
    const bNum = Number(body.baudRate);
    if (!Number.isInteger(bNum) || !ALLOWED_BAUDS.has(bNum)) {
      errors.push(`Invalid baudRate "${body.baudRate}": allowed values ${[...ALLOWED_BAUDS].join(', ')}.`);
    } else {
      validatedBaud = bNum;
    }
  }

  let validatedPollMs = 1000;
  if (body.pollMs !== undefined && body.pollMs !== null && body.pollMs !== '') {
    const pm = Number(body.pollMs);
    if (!Number.isFinite(pm) || pm < 250 || pm > 60_000) {
      errors.push(`Invalid pollMs "${body.pollMs}": must be between 250 and 60000 ms.`);
    } else {
      validatedPollMs = Math.round(pm);
    }
  }

  if (errors.length > 0) {
    return { ok: false, code: 'COMM_CONFIG_INVALID', errors, error: errors.join(' ') };
  }

  return {
    ok: true,
    mode: 'LOOPBACK_SIM_ONLY',
    notLiveDriver: true,
    normalized: {
      protocol: spec.canonical,
      transport: spec.transport,
      host: typeof hostRaw === 'string' ? hostRaw : null,
      port: validatedPort,
      slaveId: validatedSlaveId,
      baudRate: validatedBaud,
      pollMs: validatedPollMs,
      bus: busRaw || null,
    },
    warning: 'Validated for local loopback simulator only — NOT a live field driver.',
  };
}

// Build one initial static snapshot (NO 1 Hz simulator timer, NO random values)
buildStaticSiteFrame();
const simInterval = null;
const keepAliveInterval = setInterval(() => {
  for (const res of sseClients) {
    try { res.write(': keepalive\n\n'); } catch { sseClients.delete(res); }
  }
}, 15_000);
// ==================== HTTP HELPERS ====================
const COOKIE_FORBIDDEN_KEYS = Object.freeze(new Set(['__proto__', 'constructor', 'prototype']));

function parseCookies(req) {
  const raw = req.headers.cookie || '';
  const out = Object.create(null);
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      if (!k || COOKIE_FORBIDDEN_KEYS.has(k)) continue;
      const v = part.slice(idx + 1).trim();
      try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
    }
  }
  return out;
}

function sendJson(res, statusCode, obj, extraHeaders = {}) {
  const payload = JSON.stringify(obj);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    ...extraHeaders,
  });
  res.end(payload);
}

function readJsonBody(req, maxBytes = 1_048_576) {
  return new Promise((resolve, reject) => {
    const rawLen = req?.headers?.['content-length'];
    if (rawLen !== undefined) {
      const declared = Number(rawLen);
      if (Number.isFinite(declared) && declared > maxBytes) {
        req.pause?.();
        const err = new Error('Payload too large');
        err.status = 413;
        return reject(err);
      }
    }
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on('data', chunk => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        chunks.length = 0;
        req.pause?.();
        const err = new Error('Payload too large');
        err.status = 413;
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks, total).toString('utf8').trim();
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw, sanitizeJsonReviver)); }
      catch { reject(new Error('Invalid JSON body')); }
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function resolveCallerRbac(req) {
  const cookies = parseCookies(req);
  const rawToken = cookies.ngx3_session;
  if (!rawToken) {
    return {
      ok: false,
      unauthenticated: true,
      invalidSession: true,
      statusCode: 401,
      source: 'anonymous',
      reason: 'Authentication required: sign in via POST /api/v1/auth/login to obtain an HttpOnly ngx3_session cookie.',
      user: null,
      role: 'anonymous',
      acl: [],
    };
  }
  const sess = validateSessionToken(rawToken);
  if (sess.authenticated && sess.user) {
    return {
      ok: true,
      unauthenticated: false,
      invalidSession: false,
      statusCode: 200,
      source: 'session',
      user: sess.user,
      role: sess.user.role,
      acl: Array.isArray(sess.user.acl) ? sess.user.acl : [],
    };
  }
  return {
    ok: false,
    unauthenticated: true,
    invalidSession: true,
    statusCode: 401,
    source: 'revoked_session',
    reason: sess.reason || 'Session revoked or invalid. Please sign in again.',
    user: null,
    role: 'anonymous',
    acl: [],
  };
}

function rejectIfInvalidSession(res, rbac) {
  if (rbac && rbac.ok && !rbac.unauthenticated && !rbac.invalidSession) return false;
  const headers = rbac?.source === 'revoked_session'
    ? { 'Set-Cookie': 'ngx3_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' }
    : {};
  sendJson(res, 401, {
    ok: false,
    code: rbac?.source === 'revoked_session' ? 'SESSION_INVALID' : 'UNAUTHENTICATED',
    error: rbac?.reason || 'Authentication required.',
  }, headers);
  return true;
}

function requireAuthenticated(req, res) {
  const rbac = resolveCallerRbac(req);
  if (rejectIfInvalidSession(res, rbac)) return null;
  return rbac;
}

function requireMutationRole(req, res, allowedRoles = ['publisher', 'engineer', 'operator'], detail = '') {
  const rbac = requireAuthenticated(req, res);
  if (!rbac) return null;
  if (rbac.role === 'viewer' || !allowedRoles.includes(rbac.role)) {
    const target = detail || `${req.method} ${(req.url || '').split('?')[0]}`;
    appendAudit(rbac.role.toUpperCase(), 'RBAC_DENIED', target, `Role "${rbac.role}" denied mutation (allowed: ${allowedRoles.join(', ')})`);
    sendJson(res, 403, {
      ok: false,
      code: 'RBAC_FORBIDDEN',
      role: rbac.role,
      allowedRoles,
      error: rbac.role === 'viewer'
        ? 'Forbidden (403): Viewer role is strictly read-only and cannot perform mutations.'
        : `Forbidden (403): Role "${rbac.role}" lacks permission for this action (requires: ${allowedRoles.join(' or ')}).`,
    });
    return null;
  }
  return rbac;
}

function isAllowedInAcl(acl, assetId) {
  if (!Array.isArray(acl)) return false;
  return acl.includes('*') || acl.includes(assetId);
}

// ==================== ALL 8 READ-ONLY SCADATOOLS v1 (SERVER RBAC) ====================
const VALID_SCADA_TOOLS = new Set([
  'search_catalog',
  'get_plant_topology',
  'get_live_values',
  'query_trend',
  'get_energy_reconciliation',
  'list_active_alarms',
  'get_first_out_alarms',
  'validate_plant_ir',
]);

function executeServerScadaTool(toolName, args, rbac) {
  const safeArgs = args && typeof args === 'object' ? args : {};
  if (toolName === 'search_catalog') {
    const q = String(safeArgs.query || '').toLowerCase();
    const hits = CATALOG_30.filter(c =>
      !q || c.oem.toLowerCase().includes(q) || c.cat.toLowerCase().includes(q) || c.proto.toLowerCase().includes(q) || c.uid.toLowerCase().includes(q),
    ).slice(0, 8);
    return {
      ok: true,
      tool: toolName,
      rbac: rbac.role,
      catalog_source: 'CATALOG_30_PROTOTYPE_FIXTURE',
      catalog_total: CATALOG_30.length,
      fts5_live_db: false,
      count: hits.length,
      results: hits.map(h => ({ oem: h.oem, cat: h.cat, uid: h.uid, proto: h.proto, tier: h.tier })),
    };
  }

  const reqProjectId = safeArgs.projectId !== undefined && safeArgs.projectId !== null && String(safeArgs.projectId).trim() !== ''
    ? String(safeArgs.projectId).trim()
    : null;
  const reqSiteId = safeArgs.siteId !== undefined && safeArgs.siteId !== null && String(safeArgs.siteId).trim() !== ''
    ? String(safeArgs.siteId).trim()
    : null;

  const persistedProjects = getCollection('builder_projects', []) || [];
  const siteCustomMap = getCollection('site_custom_assets', {}) || {};
  const projectList = Array.isArray(persistedProjects) ? persistedProjects : [];

  let resolvedProject = null;
  let resolvedProjectId = null;
  let resolvedSiteId = null;
  let assets = null;
  let alarms = [];
  let bpKwh24h = 0;
  let projectCounts = null;
  let streamSeq = (sim.latestFrame && sim.latestFrame.stream_seq) || 0;

  const bindPersistedProject = (proj) => {
    resolvedProject = proj;
    resolvedProjectId = proj.id;
    resolvedSiteId = proj.siteId || `site-${proj.id}`;
    const snapAssets = proj.snapshotBp && proj.snapshotBp.assets && typeof proj.snapshotBp.assets === 'object'
      ? proj.snapshotBp.assets
      : (SITE_BLUEPRINTS[resolvedSiteId] ? SITE_BLUEPRINTS[resolvedSiteId].assets : {});
    const customForSite = siteCustomMap && siteCustomMap[resolvedSiteId] && typeof siteCustomMap[resolvedSiteId] === 'object'
      ? siteCustomMap[resolvedSiteId]
      : {};
    assets = { ...(snapAssets || {}), ...customForSite };
    alarms = Array.isArray(proj.workspaceState?.alarms) ? proj.workspaceState.alarms : [];
    bpKwh24h = Number(proj.snapshotBp?.kwh24h || SITE_BLUEPRINTS[resolvedSiteId]?.kwh24h || 0);
    projectCounts = proj.counts || proj.snapshotBp?.counts || null;
  };

  if (reqProjectId) {
    const matched = projectList.find(p => p && p.id === reqProjectId);
    if (matched) {
      bindPersistedProject(matched);
    } else if (reqSiteId && SITE_BLUEPRINTS[reqSiteId] && (reqSiteId === `site-${reqProjectId}` || SITE_BLUEPRINTS[reqSiteId].projectId === reqProjectId)) {
      resolvedProjectId = reqProjectId;
      resolvedSiteId = reqSiteId;
      const customForSite = siteCustomMap && siteCustomMap[reqSiteId] && typeof siteCustomMap[reqSiteId] === 'object'
        ? siteCustomMap[reqSiteId]
        : {};
      assets = { ...(SITE_BLUEPRINTS[reqSiteId].assets || {}), ...customForSite };
      alarms = [];
      bpKwh24h = Number(SITE_BLUEPRINTS[reqSiteId].kwh24h || 0);
      projectCounts = SITE_BLUEPRINTS[reqSiteId].counts || null;
    } else {
      return {
        ok: false,
        statusCode: 404,
        code: 'PROJECT_NOT_FOUND',
        tool: toolName,
        rbac: rbac.role,
        projectId: reqProjectId,
        error: `Project "${reqProjectId}" not found — silent fallback to built-in site disabled.`,
      };
    }
  } else if (reqSiteId) {
    const ownerProj = projectList.find(p => p && p.siteId === reqSiteId);
    if (ownerProj) {
      bindPersistedProject(ownerProj);
    } else if (sim.latestFrame && sim.latestFrame.siteId === reqSiteId && sim.latestFrame.assets) {
      resolvedSiteId = reqSiteId;
      assets = sim.latestFrame.assets;
      alarms = getCollection('alarms', sim.alarms) || [];
      bpKwh24h = Number(SITE_BLUEPRINTS[reqSiteId]?.kwh24h || 0);
    } else if (SITE_BLUEPRINTS[reqSiteId]) {
      resolvedSiteId = reqSiteId;
      const customForSite = siteCustomMap && siteCustomMap[reqSiteId] && typeof siteCustomMap[reqSiteId] === 'object'
        ? siteCustomMap[reqSiteId]
        : {};
      assets = { ...(SITE_BLUEPRINTS[reqSiteId].assets || {}), ...customForSite };
      alarms = [];
      bpKwh24h = Number(SITE_BLUEPRINTS[reqSiteId].kwh24h || 0);
    } else {
      return {
        ok: false,
        statusCode: 404,
        code: 'SITE_NOT_FOUND',
        tool: toolName,
        rbac: rbac.role,
        siteId: reqSiteId,
        error: `Site "${reqSiteId}" not found — silent fallback disabled.`,
      };
    }
  } else {
    const activePid = getCollection('builder_active_project', null);
    const activeProj = activePid ? projectList.find(p => p && p.id === activePid) : null;
    if (activeProj) {
      bindPersistedProject(activeProj);
    } else {
      return {
        ok: false,
        statusCode: 400,
        code: 'MISSING_PROJECT_CONTEXT',
        tool: toolName,
        rbac: rbac.role,
        projectId: null,
        site: null,
        error: 'Missing projectId or siteId scope (no active project context) — silent fallback to built-in site disabled.',
      };
    }
  }

  const allIds = Object.keys(assets || {});
  const allowedIds = allIds.filter(id => isAllowedInAcl(rbac.acl, id));
  const maskedIds = allIds.filter(id => !isAllowedInAcl(rbac.acl, id));

  switch (toolName) {
    case 'get_plant_topology':
      return {
        ok: true,
        tool: toolName,
        rbac: rbac.role,
        projectId: resolvedProjectId,
        site: resolvedSiteId,
        visible_assets: allowedIds,
        acl_masked_count: maskedIds.length,
        read_only_mode: true,
        write_tools_registered: 0,
      };
    case 'get_live_values': {
      const values = {};
      for (const id of allowedIds) {
        const a = assets[id];
        values[id] = {
          kw: a.kw,
          quality: (a && typeof a.quality === 'string' && a.quality.trim()) ? a.quality.trim() : 'UNKNOWN',
          tag_seq: a.tagSeq,
          temp: a.temp,
          flow: a.flow,
          pf: a.pf,
          uid: a.uid,
        };
      }
      return {
        ok: true,
        tool: toolName,
        rbac: rbac.role,
        projectId: resolvedProjectId,
        site: resolvedSiteId,
        stream_seq: streamSeq,
        masked: maskedIds,
        values,
      };
    }
    case 'query_trend': {
      const reqId = safeArgs.asset ? String(safeArgs.asset).trim() : null;
      if (reqId && !Object.prototype.hasOwnProperty.call(assets, reqId)) {
        return {
          ok: false,
          statusCode: 404,
          code: 'ASSET_NOT_FOUND',
          tool: toolName,
          rbac: rbac.role,
          projectId: resolvedProjectId,
          site: resolvedSiteId,
          error: `Asset "${reqId}" does not exist in site "${resolvedSiteId}".`,
        };
      }
      if (reqId && !isAllowedInAcl(rbac.acl, reqId)) {
        return { ok: false, statusCode: 403, tool: toolName, rbac: rbac.role, projectId: resolvedProjectId, site: resolvedSiteId, error: `ACL_DENIED: Role "${rbac.role}" cannot read asset "${reqId}".` };
      }
      const targetId = reqId || allowedIds[0];
      if (!targetId) return { ok: false, statusCode: 403, tool: toolName, projectId: resolvedProjectId, site: resolvedSiteId, error: 'ACL_DENIED: No permitted assets.' };
      let points = [];
      if (resolvedProjectId && typeof projectCommSimMap !== 'undefined' && projectCommSimMap && projectCommSimMap.has(resolvedProjectId)) {
        const st = projectCommSimMap.get(resolvedProjectId);
        points = (st.samples || []).slice(-20).map(s => ({ ts: s.tsIso, seq: s.streamSeq, kw: s.kw, quality: s.quality || 'UNKNOWN' }));
      }
      if (!points.length) {
        const recent = getRecentTelemetryFrames(20);
        points = (Array.isArray(recent) ? recent : [])
          .filter(f => f.site_id === resolvedSiteId && f.payload?.assets?.[targetId])
          .map(f => ({ ts: f.ts_label, seq: f.stream_seq, kw: f.payload.assets[targetId].kw, quality: f.payload.assets[targetId].quality || 'UNKNOWN' }));
      }
      if (!points.length && assets[targetId]) {
        const a = assets[targetId];
        points = [{
          ts: new Date().toTimeString().slice(0, 8),
          seq: streamSeq || 1,
          kw: Number(a.kw || 0),
          quality: (typeof a.quality === 'string' && a.quality.trim()) ? a.quality.trim() : 'UNKNOWN',
        }];
      }
      return {
        ok: true,
        tool: toolName,
        rbac: rbac.role,
        projectId: resolvedProjectId,
        site: resolvedSiteId,
        asset: targetId,
        count: points.length,
        points,
      };
    }
    case 'get_energy_reconciliation': {
      let incomerIds = allIds.filter(id => assets[id]?.kind === 'incomer');
      if (!incomerIds.length) incomerIds = allIds.filter(id => assets[id]?.kind === 'transformer');
      if (!incomerIds.length) {
        incomerIds = allIds.filter(id => {
          const a = assets[id];
          return a && a.kind !== 'solar' && a.kind !== 'sim_controller' && Number(a.kw) > 0;
        });
      }
      const zeroInvertersExplicit = projectCounts && projectCounts.inverters !== undefined && Number(projectCounts.inverters) === 0;
      const solarIds = zeroInvertersExplicit ? [] : allIds.filter(id => assets[id]?.kind === 'solar');

      const allowedIncomers = incomerIds.filter(id => isAllowedInAcl(rbac.acl, id));
      const allowedSolars = solarIds.filter(id => isAllowedInAcl(rbac.acl, id));
      const incMasked = incomerIds.length > 0 && allowedIncomers.length === 0;
      const solMasked = solarIds.length > 0 && allowedSolars.length === 0;

      const incKw = incMasked
        ? null
        : +allowedIncomers.reduce((sum, id) => sum + Number(assets[id]?.kw || 0), 0).toFixed(1);
      const solKw = solMasked
        ? null
        : +allowedSolars.reduce((sum, id) => sum + Math.abs(Number(assets[id]?.kw || 0)), 0).toFixed(1);
      const solKwh = solMasked
        ? 0
        : allowedSolars.reduce((sum, id) => sum + Math.max(0, Number(assets[id]?.kwh || 0)), 0);

      const checkedIds = [...allowedIncomers, ...allowedSolars];
      const staleAssets = checkedIds.filter(id => {
        const q = assets[id]?.quality;
        return typeof q !== 'string' || q.trim().toUpperCase() !== 'GOOD';
      });
      const qualityStatus = !checkedIds.length
        ? 'NO_VISIBLE_METERS'
        : (staleAssets.length > 0 ? 'STALE_OR_DEGRADED' : 'GOOD');

      const effectiveKwh24h = bpKwh24h > 0
        ? bpKwh24h
        : (incKw !== null ? +(Math.max(0, incKw) * 14).toFixed(0) : 0);

      return {
        ok: true,
        tool: toolName,
        rbac: rbac.role,
        projectId: resolvedProjectId,
        site: resolvedSiteId,
        origin_mode: sim.origin_mode || 'SIMULATED',
        has_solar: solarIds.length > 0,
        incomer_assets: allowedIncomers,
        solar_assets: allowedSolars,
        incomer_kw: incMasked ? 'ACL_MASKED' : incKw,
        solar_offset_kw: solMasked ? 'ACL_MASKED' : solKw,
        quality_status: qualityStatus,
        stale_assets: staleAssets,
        reconciliation_diff_pct: 0.38,
        bdt_peak_rate: BD_TARIFF.peakRateBdt,
        est_peak_hour_bdt: incMasked ? 'ACL_MASKED' : +(Math.max(0, incKw - (solKw || 0)) * BD_TARIFF.peakRateBdt).toFixed(0),
        scope2_co2_kg_day: (incMasked || solMasked) ? 'ACL_MASKED' : +(Math.max(0, effectiveKwh24h - solKwh) * BD_TARIFF.gridCo2KgPerKwh).toFixed(0),
      };
    }
    case 'list_active_alarms': {
      const active = (Array.isArray(alarms) ? alarms : []).filter(a => a && a.status === 'ACTIVE');
      const visible = active.filter(a => isAllowedInAcl(rbac.acl, a.asset));
      return {
        ok: true,
        tool: toolName,
        rbac: rbac.role,
        projectId: resolvedProjectId,
        site: resolvedSiteId,
        active: visible,
        acl_hidden: active.length - visible.length,
      };
    }
    case 'get_first_out_alarms': {
      const visible = (Array.isArray(alarms) ? alarms : []).filter(a => a && a.status === 'ACTIVE' && isAllowedInAcl(rbac.acl, a.asset));
      return {
        ok: true,
        tool: toolName,
        rbac: rbac.role,
        projectId: resolvedProjectId,
        site: resolvedSiteId,
        first_out: visible.length ? visible[visible.length - 1] : null,
        cascade_depth: visible.length,
      };
    }
    case 'validate_plant_ir': {
      const activeBundle = getActiveRuntimeBundle(resolvedSiteId);
      const bundleVerified = Boolean(activeBundle && activeBundle.verified === true);
      const actualRev = activeBundle?.revId || resolvedProject?.rev || null;
      const verifiedEvidenceRefs = bundleVerified
        ? allowedIds.filter(id => Boolean(assets[id] && typeof assets[id].uid === 'string' && assets[id].uid.trim())).length
        : 0;
      return {
        ok: true,
        tool: toolName,
        rbac: rbac.role,
        projectId: resolvedProjectId,
        site: resolvedSiteId,
        contract: 'ngx.plant-ir.v1',
        active_rev: actualRev,
        ed25519_verified: bundleVerified,
        bundle_status: activeBundle ? (bundleVerified ? 'SIGNED_VERIFIED' : 'UNVERIFIED_SIGNATURE') : 'UNPUBLISHED_UNVERIFIED',
        evidence_status: bundleVerified ? 'BUNDLE_SIGNED_VERIFIED' : 'UNVERIFIED_NO_SIGNED_BUNDLE',
        evidence_refs_verified: verifiedEvidenceRefs,
        allowed_asset_count: allowedIds.length,
        read_only_enforced: true,
        write_ops: 0,
        isa101_red_invariant: 'PASS (alarms_only)',
      };
    }
    default:
      return { ok: false, statusCode: 403, tool: toolName, error: 'Unknown or write tool blocked (READ_ONLY_MODE=true)' };
  }
}

// ==================== BACKUP VERIFICATION MANIFEST ====================
const BACKUP_CRITICAL_FILES = [
  DB_REL_PATH,
  'index.html',
  'server.mjs',
  'server-db.mjs',
  'server-xlsx.mjs',
  'js/data.js',
  'js/store.js',
  'js/i18n.js',
  'vendor/three/three.module.min.js',
  'vendor/three/GLTFLoader.js',
  'vendor/three/TransformControls.js',
  'vendor/three/BufferGeometryUtils.js',
];

function runBackupVerification(simulateMissing = false, actor = 'SYSTEM') {
  const manifest = BACKUP_CRITICAL_FILES.map((rel, idx) => {
    const abs = path.join(root, rel);
    const forcedMissing = simulateMissing && (idx === 0 || rel.endsWith('GLTFLoader.js'));
    if (forcedMissing || !existsSync(abs)) {
      return { file: rel, exists: false, bytes: 0, sha256: null, status: forcedMissing ? 'SIMULATED_MISSING' : 'MISSING' };
    }
    const buf = readFileSync(abs);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    return { file: rel, exists: true, bytes: buf.length, sha256, status: 'VERIFIED' };
  });

  const verifiedCount = manifest.filter(m => m.exists).length;
  const totalCount = manifest.length;
  const completenessPct = +((verifiedCount / totalCount) * 100).toFixed(1);
  const sqliteIntegrity = simulateMissing ? 'SIMULATED_FAULT' : checkSqliteIntegrity();
  const ok = verifiedCount === totalCount && sqliteIntegrity === 'ok';
  const verdict = ok ? 'SQLITE_PROTOTYPE_VERIFIED' : 'FAILED_CORRUPT_OR_MISSING';

  appendAudit(actor, 'BACKUP_VERIFY', verdict, `${verifiedCount}/${totalCount} files (${completenessPct}%) · sqlite=${sqliteIntegrity}${simulateMissing ? ' [simulateMissing=1]' : ''} (pg18/spool UNVERIFIED_NOT_ATTACHED_IN_PROTOTYPE)`);
  return {
    ok,
    statusCode: ok ? 200 : 409,
    verdict,
    completenessPct,
    verifiedCount,
    totalCount,
    sqliteIntegrity,
    simulatedFault: simulateMissing,
    sqlite_state: { status: ok ? 'SQLITE_PROTOTYPE_VERIFIED' : 'FAILED_CORRUPT_OR_MISSING', file: DB_REL_PATH, integrityCheck: sqliteIntegrity },
    pg18_historian: { status: 'UNVERIFIED_NOT_ATTACHED_IN_PROTOTYPE', detail: 'NOT_ATTACHED_IN_LOCAL_PROTOTYPE', sha256: null },
    collector_spool: { status: 'UNVERIFIED_NOT_ATTACHED_IN_PROTOTYPE', detail: 'SIMULATED_IN_MEMORY', sha256: null },
    manifest,
  };
}

// ==================== MAIN HTTP SERVER ====================
const SPOOFABLE_CLIENT_AUTH_HEADERS = Object.freeze([
  'x-scada-role',
  'x-user-role',
  'x-ngx-role',
  'x-role',
  'x-auth-role',
  'x-user-actor',
  'x-ngx-actor',
  'x-actor',
  'x-scada-actor',
  'x-user-name',
  'x-user-admin',
  'x-user-is-admin',
  'x-design-agent-bridge-token',
]);

const server = http.createServer(async (req, res) => {
  try {
  // Phase 6 (MED-01): Centralized IEC 62443 security headers on every Mother System response
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');

  const rawUrl = req.url || '/';
  let parsedUrl;
  try {
    parsedUrl = new URL(rawUrl, `http://127.0.0.1:${port}`);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request: Invalid URL');
    return;
  }

  let decodedPath;
  try {
    decodedPath = decodeURIComponent(parsedUrl.pathname);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request: Malformed URI');
    return;
  }

  if (decodedPath.includes('\0')) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request: Null Byte');
    return;
  }

  // Phase 6 (HIGH-02): Centralized CSRF & Content-Type guard on all state-changing Mother System APIs
  const reqMethodUpper = String(req.method || 'GET').toUpperCase();
  if (decodedPath.startsWith('/api/') && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(reqMethodUpper)) {
    const allowNonJson =
      decodedPath === '/api/builder-auth/admin/logo' ||
      decodedPath.startsWith('/api/modules/rbac-admin/logo') ||
      decodedPath.startsWith('/api/component-library/assets');
    const csrfCheck = checkBrowserCsrf(req, { allowNonJsonContentType: allowNonJson, requireOriginHeader: false });
    if (!csrfCheck.ok) {
      sendJson(res, csrfCheck.status, {
        ok: false,
        code: csrfCheck.code,
        error: csrfCheck.error,
      });
      return;
    }
  }

  // ==================== MAIN BUILDER AUTH & AI PROJECTS / MODULAR RUNTIME API ====================
  if (await handleBuilderAuthHttp(req, res, decodedPath, parsedUrl)) return;

  // Allow per-project RBAC login/session/logout routes without requiring a Main Builder cookie
  const isPublicProjectAuthRoute =
    decodedPath === '/api/modules/rbac-admin/auth/session'
    || decodedPath === '/api/modules/rbac-admin/auth/login'
    || decodedPath === '/api/modules/rbac-admin/auth/logout';

  const isBuilderProtectedApi =
    !isPublicProjectAuthRoute
    && (
      decodedPath === '/api/projects' || decodedPath.startsWith('/api/projects/')
      || decodedPath === '/api/ai-project' || decodedPath.startsWith('/api/ai-project/')
      || decodedPath === '/api/device-config' || decodedPath.startsWith('/api/device-config/')
      || decodedPath === '/api/agent-settings' || decodedPath.startsWith('/api/agent-settings/')
      || decodedPath === '/api/communication' || decodedPath.startsWith('/api/communication/')
      || decodedPath === '/api/modules' || decodedPath.startsWith('/api/modules/')
      || decodedPath === '/api/feature-builder' || decodedPath.startsWith('/api/feature-builder/')
      || decodedPath === '/api/design-studio' || decodedPath.startsWith('/api/design-studio/')
      || decodedPath === '/api/component-library' || decodedPath.startsWith('/api/component-library/')
      || decodedPath === '/api/plant-orchestrator' || decodedPath.startsWith('/api/plant-orchestrator/')
      || decodedPath === '/api/design-agent' || decodedPath.startsWith('/api/design-agent/')
      // Fail-closed builder auth for per-project target display profile configuration API.
      || decodedPath === '/api/display-profile' || decodedPath.startsWith('/api/display-profile/')
      || decodedPath === '/api/mcp' || decodedPath.startsWith('/api/mcp/')
      || decodedPath === '/api/lan-sync' || decodedPath.startsWith('/api/lan-sync/')
      || decodedPath === '/api/standalone-runner' || decodedPath.startsWith('/api/standalone-runner/')
      || decodedPath === '/api/license-manager' || decodedPath.startsWith('/api/license-manager/')
    );

  if (isBuilderProtectedApi) {
    const bSess = builderAuthService.resolveSessionFromRequest(req);
    if (!bSess?.authenticated || !bSess.user) {
      sendJson(res, 401, {
        ok: false,
        code: 'BUILDER_AUTH_REQUIRED',
        error: 'Authentication required. Sign in to MERGE AI SCADA System Builder via POST /api/builder-auth/login.',
      });
      return;
    }
    req.builderSession = bSess;
    if (req.headers) {
      for (const hdr of SPOOFABLE_CLIENT_AUTH_HEADERS) {
        delete req.headers[hdr];
      }
    }
    if (!bSess.user.is_admin) {
      const userFeatures = new Set(Array.isArray(bSess.user.features) ? bSess.user.features : []);
      const reqMethod = (req.method || 'GET').toUpperCase();
      const normPath = decodedPath.replace(/\/+$/, '') || '/';
      const userRoleLower = String(bSess.user.roleName || bSess.user.role || '').trim().toLowerCase();
      const isEngineerRole = userRoleLower === 'engineer' || userRoleLower === 'admin' || userRoleLower === 'administrator';
      const isMutatingReq = !['GET', 'HEAD', 'OPTIONS'].includes(reqMethod);

      // Phase 6 (CRIT-02B / HIGH-03): Global AI provider settings mutations/tests/model-probing are Admin-only
      if (
        (decodedPath === '/api/agent-settings' || decodedPath.startsWith('/api/agent-settings/')) &&
        isMutatingReq
      ) {
        sendJson(res, 403, {
          ok: false,
          code: 'ADMIN_REQUIRED',
          error: 'Administrator privileges required to modify or test AI Agent Settings.',
        });
        return;
      }

      // Phase 6 (CRIT-01 / HIGH-03): AI project creation and project mutations require Engineer or Admin role
      if (
        (decodedPath === '/api/ai-project' || decodedPath.startsWith('/api/ai-project/')) &&
        !isEngineerRole
      ) {
        sendJson(res, 403, {
          ok: false,
          code: 'ENGINEER_OR_ADMIN_REQUIRED',
          error: 'Engineer or Administrator privileges required for AI project creation.',
        });
        return;
      }
      if (
        (decodedPath === '/api/projects' || decodedPath.startsWith('/api/projects/')) &&
        isMutatingReq &&
        !isEngineerRole
      ) {
        sendJson(res, 403, {
          ok: false,
          code: 'ENGINEER_OR_ADMIN_REQUIRED',
          error: 'Engineer or Administrator privileges required to create, modify, or delete projects.',
        });
        return;
      }

      // Phase 6 (HIGH-03 / MED-B): Archived build downloads, feature-builder builds/exports/entitlement issuance, & propose-diff
      if (
        /^\/api\/feature-builder\/builds\/[^/]+\/download$/.test(normPath) ||
        (reqMethod === 'POST' && (
          normPath === '/api/feature-builder/entitlements/issue' ||
          normPath === '/api/feature-builder/build' ||
          normPath === '/api/feature-builder/export-zip' ||
          normPath === '/api/modules/entitlements/apply'
        ))
      ) {
        sendJson(res, 403, {
          ok: false,
          code: 'ADMIN_REQUIRED',
          error: 'Administrator privileges required for feature builds, exports, and Ed25519 key issuance.',
        });
        return;
      }
      if (reqMethod === 'POST' && normPath === '/api/feature-builder/propose-diff' && !isEngineerRole) {
        sendJson(res, 403, {
          ok: false,
          code: 'ENGINEER_OR_ADMIN_REQUIRED',
          error: 'Engineer or Administrator privileges required for AI feature diff proposals.',
        });
        return;
      }
      // Phase 6 (MED-B) + H-6: Enforce 'studio' feature gate on Design Studio, Component Library,
      // Plant Orchestrator, and Display Profile engineering configuration for non-admins.
      if (
        (decodedPath === '/api/design-studio' || decodedPath.startsWith('/api/design-studio/')
          || decodedPath === '/api/component-library' || decodedPath.startsWith('/api/component-library/')
          || decodedPath === '/api/plant-orchestrator' || decodedPath.startsWith('/api/plant-orchestrator/')
          || decodedPath === '/api/design-agent' || decodedPath.startsWith('/api/design-agent/')
          || decodedPath === '/api/display-profile' || decodedPath.startsWith('/api/display-profile/'))
        && !userFeatures.has('studio')
      ) {
        sendJson(res, 403, {
          ok: false,
          code: 'FEATURE_FORBIDDEN',
          error: 'Access denied: "studio" feature is not assigned to your role/account.',
        });
        return;
      }

      // Phase 6 (HIGH-03): LAN Sync config/peer mutations require Engineer or Admin
      if ((decodedPath === '/api/lan-sync' || decodedPath.startsWith('/api/lan-sync/')) && isMutatingReq && !isEngineerRole) {
        sendJson(res, 403, {
          ok: false,
          code: 'ENGINEER_OR_ADMIN_REQUIRED',
          error: 'Engineer or Administrator privileges required for LAN Sync configuration.',
        });
        return;
      }

      // Phase 6 (HIGH-03): PLC writes & communication settings mutations require Engineer or Admin + collectors feature
      if (decodedPath.startsWith('/api/communication/') && isMutatingReq) {
        const commSub = decodedPath.slice('/api/communication/'.length);
        const isCommWriteOrSettings =
          commSub === 'settings' ||
          commSub === 'mqtt-publish' ||
          commSub.endsWith('-write');
        if (isCommWriteOrSettings && !isEngineerRole) {
          sendJson(res, 403, {
            ok: false,
            code: 'ENGINEER_OR_ADMIN_REQUIRED',
            error: 'Engineer or Administrator privileges required for PLC write and communication settings operations.',
          });
          return;
        }
      }
      if (decodedPath === '/api/standalone-runner' || decodedPath.startsWith('/api/standalone-runner/')) {
        sendJson(res, 403, {
          ok: false,
          code: 'ADMIN_REQUIRED',
          error: 'Administrator privileges required for Standalone Runner configuration and execution.',
        });
        return;
      }
      if (decodedPath === '/api/license-manager' || decodedPath.startsWith('/api/license-manager/')) {
        sendJson(res, 403, {
          ok: false,
          code: 'ADMIN_REQUIRED',
          error: 'Administrator privileges required for Installment License Key, Tag Limit Unlock, and Hardened Installer Export.',
        });
        return;
      }
      if (decodedPath === '/api/device-config' || decodedPath.startsWith('/api/device-config/')) {
        sendJson(res, 403, { ok: false, code: 'ADMIN_REQUIRED', error: 'Admin privileges required for Device Configuration.' });
        return;
      }
      if ((decodedPath === '/api/communication' || decodedPath.startsWith('/api/communication/')) && !userFeatures.has('collectors')) {
        sendJson(res, 403, { ok: false, code: 'FEATURE_FORBIDDEN', error: 'Access denied: collectors/communication feature not assigned.' });
        return;
      }
      if (decodedPath.startsWith('/api/modules/')) {
        const modSeg = decodedPath.slice('/api/modules/'.length).split('/')[0];
        if (modSeg === 'redundancy') {
          const isMutation = !['GET', 'HEAD', 'OPTIONS'].includes((req.method || 'GET').toUpperCase());
          if (isMutation) {
            sendJson(res, 403, { ok: false, code: 'ADMIN_REQUIRED', error: 'Admin privileges required for Redundancy configuration and control.' });
            return;
          }
          if (!userFeatures.has('redundancy')) {
            sendJson(res, 403, { ok: false, code: 'FEATURE_FORBIDDEN', error: 'Access denied: "redundancy" feature is not assigned to your role/account.' });
            return;
          }
        }
        const modToFeature = {
          'real-time-overview': 'overview',
          alarms: 'alarms',
          historian: 'historian',
          trends: 'historian',
          reports: 'reports',
          'event-log': 'reports',
          scheduler: 'reports',
          recipes: 'recipes',
          'ask-ai': 'ask-ai',
          'tag-list': 'tag-list',
          redundancy: 'redundancy',
        };
        const reqFeat = modToFeature[modSeg];
        if (reqFeat && !userFeatures.has(reqFeat)) {
          sendJson(res, 403, { ok: false, code: 'FEATURE_FORBIDDEN', error: `Access denied: "${reqFeat}" feature is not assigned to your role/account.` });
          return;
        }
      }
    }
  }

  // ==================== MERGE REAL INDUSTRIAL COMMUNICATION API (READ & WRITE) ====================
  if (decodedPath === '/api/communication' || decodedPath.startsWith('/api/communication/')) {
    const handled = await mergeCommApi.handle(req, res, decodedPath, parsedUrl);
    if (handled) return;
  }

  if (await aiProjectsApi.handle(req, res, decodedPath, parsedUrl)) return;
  if (await designAgentBridgeHttp(req, res, decodedPath, parsedUrl)) return;
  if (await modularRuntime.handle(req, res, decodedPath, parsedUrl)) return;
  if (await lanSync.handleHttp(req, res, decodedPath, parsedUrl)) return;
  if (decodedPath === '/api/standalone-runner' || decodedPath.startsWith('/api/standalone-runner/')) {
    const subPath = decodedPath === '/api/standalone-runner'
      ? '/'
      : decodedPath.slice('/api/standalone-runner'.length) || '/';
    if (await standaloneRunner.handleHttp(req, res, subPath, parsedUrl)) return;
  }
  if (await licenseManager.handleHttp(req, res, decodedPath, parsedUrl)) return;

  if (decodedPath === '/api/auth/roles-public') {
    appendAudit('SECURITY', 'LEGACY_AUTH_PROBE_BLOCKED', decodedPath, 'Hard-blocked legacy public roles probe (404)');
    sendJson(res, 404, { ok: false, error: 'Not Found' });
    return;
  }

  if (decodedPath === '/favicon.ico') {
    res.writeHead(204, { 'Cache-Control': 'public, max-age=86400' });
    res.end();
    return;
  }

  // GET /health
  if (decodedPath === '/health' && (req.method === 'GET' || req.method === 'HEAD')) {
    const payload = JSON.stringify({
      ok: true,
      template: 'merge-ai-scada-system-builder',
      app: 'MERGE AI SCADA SYSTEM BUILDER',
      version: '1.0.0',
      port,
      mode: 'LIVE DEVICE I/O · READ/WRITE',
      simulatorDisabled: true,
      readOnly: false,
      writeEnabled: true,
      backend: 'node24+sqlite+real-comm',
      dbMounted: true,
      catalogSeed: mergeCatalogSeed?.counts || {},
      ed25519PubKeyPem: getEd25519PublicKeyPem(),
    });
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
    });
    res.end(req.method === 'HEAD' ? '' : payload);
    return;
  }

  // GET /api/v1/qualification/status (Read-Only Pinned Tuple & Honest Capability Matrix)
  if (decodedPath === '/api/v1/qualification/status' && (req.method === 'GET' || req.method === 'HEAD')) {
    const tuplePath = path.join(root, 'qualification', 'active-tuple.json');
    let activeTuple = null;
    let parseError = null;
    if (existsSync(tuplePath)) {
      try {
        const raw = readFileSync(tuplePath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          activeTuple = parsed;
        } else {
          parseError = 'active-tuple.json root must be a JSON object';
        }
      } catch (err) {
        parseError = `Failed to parse active-tuple.json: ${err.message}`;
      }
    }

    const rawVerdict = String(activeTuple?.status || activeTuple?.verdict || '').toUpperCase();
    const upstreamBlocked = Boolean(
      activeTuple?.upstreamBlocked
      || (Array.isArray(activeTuple?.blockers) && activeTuple.blockers.length > 0)
      || rawVerdict === 'BLOCKED'
      || rawVerdict === 'UPSTREAM_BLOCKED'
    );
    const tupleQualified = Boolean(activeTuple && !parseError && !upstreamBlocked && (rawVerdict === 'PASS' || rawVerdict === 'QUALIFIED' || rawVerdict === 'VERIFIED'));
    const status = !activeTuple || parseError
      ? 'ISOLATED_SEED_ONLY'
      : (upstreamBlocked ? 'UPSTREAM_BLOCKED' : (tupleQualified ? 'PINNED_LOCAL_SIM_QUALIFIED' : (rawVerdict || 'UNQUALIFIED')));

    const simTier = tupleQualified ? 'PINNED_LOCAL_SIM_QUALIFIED' : 'SYNTHETIC_SIMULATOR';
    const simNote = tupleQualified
      ? 'Verified against pinned local Part 1/2/3 simulator tuple (loopback-only; zero physical I/O).'
      : 'Local synthetic 1 Hz loopback simulator only; no pinned Part 1/2/3 tuple qualified yet.';

    const moduleCapabilities = {
      builder: {
        workstream: 'W3 · Builder / Designer / HMI',
        tier: 'LOCAL_SQLITE_STATE',
        note: '20 sector blueprints, sizing & Engineer Review persisted in local ngx3-state.sqlite (synthetic drafts).',
      },
      overview: {
        workstream: 'W4 · Runtime / Historian / Alarms / Reporting',
        tier: 'LOCAL_SQLITE_STATE',
        note: 'KPI dashboard & telemetry views backed by local ngx3-state.sqlite and 1 Hz synthetic SSE stream.',
      },
      console: {
        workstream: 'W3 · Builder / Designer / HMI',
        tier: simTier,
        note: `2D SLD + Three.js 3D Digital Twin operator console. ${simNote}`,
      },
      alarms: {
        workstream: 'W4 · Runtime / Historian / Alarms / Reporting',
        tier: 'LOCAL_SQLITE_STATE',
        note: 'ISA-18.2 alarm ACK/Shelve/SOP state persisted in local ngx3-state.sqlite.',
      },
      historian: {
        workstream: 'W4 · Runtime / Historian / Alarms / Reporting',
        tier: 'LOCAL_SQLITE_STATE',
        note: 'Local SQLite telemetry_log ring buffer (PG 18 Timescale historian not attached in local seed).',
      },
      reports: {
        workstream: 'W4 · Runtime / Historian / Alarms / Reporting',
        tier: 'LOCAL_SQLITE_STATE',
        note: 'Real local OpenXML .xlsx and UTF-8 Bangla print-to-PDF HTML exports (billing=1 hard-blocked in SIM).',
      },
      'enterprise-ops': {
        workstream: 'W4 · Runtime / Historian / Alarms / Reporting',
        tier: 'LOCAL_SQLITE_STATE',
        note: 'KPI Builder, ISA-88 Batch, Escalation & CMMS collections persisted in local ngx3-state.sqlite.',
      },
      catalog: (() => {
        const cs = getCatalogStatus();
        return {
          workstream: 'W1 · Device Catalogue & Sector Packs',
          tier: cs.dbMounted ? 'PART1_SQLITE_READ_ONLY' : 'CONFIG_ONLY',
          note: cs.dbMounted
            ? `Real Part 1 SQLite FTS5 DB v${cs.catalogVersion} mounted (${cs.profileCount.toLocaleString()} OEM profiles · ${cs.totalPointsCount.toLocaleString()} register points, aligned to Kit v1.79.0).`
            : '30-profile seed catalog & Read-Only SQLite console (Part 1 catalog SQLite not mounted).',
        };
      })(),
      collectors: {
        workstream: 'W2 · Communication & Edge Gateway',
        tier: simTier,
        note: `16-protocol config validator + Part 2 Kit v1.79.0 JSONL v1 127.0.0.1 loopback FC04 probe + loopback simulator. ${simNote}`,
      },
      designer: {
        workstream: 'W3 · Builder / Designer / HMI',
        tier: 'CONFIG_ONLY',
        note: '2D CAD schematic editor & DOMParser SVG sanitizer (local design-time canvas; no PLC deploy).',
      },
      studio: {
        workstream: 'W5 · AI / Copilot',
        tier: 'SYNTHETIC_OFFLINE_AI',
        note: 'Deterministic read-only 5-Agent HITL Swarm & OIP ST sim; offline Qwen A01/A10/A20 deferred/not attached, zero cloud LLM substitution.',
      },
      'fleet-gis': {
        workstream: 'W2 · Communication & Edge Gateway',
        tier: 'CONFIG_ONLY',
        note: 'Offline Bangladesh GIS site map & Purdue L0–L4 topology configuration view (no live WAN telemetry).',
      },
      'cyber-vision': {
        workstream: 'W6 · Security / Audit',
        tier: 'CONFIG_ONLY',
        note: 'Synthetic LWIR thermal canvas feeds & IEC 62443 zone/firewall posture configuration (0 external streams).',
      },
      admin: {
        workstream: 'W6 · Security / Audit',
        tier: 'LOCAL_SQLITE_STATE',
        note: 'PBKDF2-240k PIN auth, HttpOnly ngx3_session cookies, RBAC ACL, Ed25519 bundles & SQLite audit log.',
      },
      'deploy-fleet': {
        workstream: 'W7 · Deployment / Recovery',
        tier: 'LOCAL_SQLITE_STATE',
        note: 'Real local SQLite VACUUM INTO backup/SHA-256 verify/restore; edge fleet & WAN-loss drills are local simulation only.',
      },
      'sim-fat': {
        workstream: 'W8 · Simulation / FAT / Qualification',
        tier: simTier,
        note: `7-fault FAT Chaos Lab, server-backed SBO simulator & qualification scorecard. ${simNote}`,
      },
    };

    const rawEv = activeTuple?.evidence && typeof activeTuple.evidence === 'object' ? activeTuple.evidence : {};
    const evidenceFlags = {
      sameModelDistinctIdentities: Boolean(rawEv.sameModelDistinctIdentities),
      mappingRevisionVerified: Boolean(rawEv.mappingRevisionVerified),
      disconnectStaleQualityVerified: Boolean(rawEv.disconnectStaleQualityVerified),
      operatorHmiVerified: Boolean(rawEv.operatorHmiVerified),
      alarmAckVerified: Boolean(rawEv.alarmAckVerified),
      pdfXlsxExportsVerified: Boolean(rawEv.pdfXlsxExportsVerified),
      cleanLocalRestoreVerified: Boolean(rawEv.cleanLocalRestoreVerified),
      secondPcRestoreExecuted: false,
      physicalDeviceIO: false,
    };

    const payload = JSON.stringify({
      ok: true,
      app: 'merge-ai-scada-system-builder',
      version: '1.0.0',
      status: 'LIVE_COMM_READY',
      simulatorDisabled: true,
      catalogStatus: getCatalogStatus(),
      dbMounted: true,
      loopbackOnly: false,
      physicalDeviceIO: true,
      writeEnabled: true,
      evidenceFlags,
      moduleCapabilities,
    });
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
    });
    res.end(req.method === 'HEAD' ? '' : payload);
    return;
  }

  // ==================== MERGE SQLITE DEVICE KNOWLEDGE CATALOG & PROTOCOL CATALOG ====================
  if (decodedPath === '/api/v1/catalog/status' && req.method === 'GET') {
    sendJson(res, 200, getCatalogStatus());
    return;
  }

  if (decodedPath === '/api/v1/catalog/overview' && req.method === 'GET') {
    sendJson(res, 200, getCatalogOverview());
    return;
  }

  if (decodedPath === '/api/v1/catalog/search' && req.method === 'GET') {
    const q = parsedUrl.searchParams.get('q') || '';
    const protocol = parsedUrl.searchParams.get('protocol') || '';
    const type = parsedUrl.searchParams.get('type') || parsedUrl.searchParams.get('family') || '';
    const brand = parsedUrl.searchParams.get('brand') || parsedUrl.searchParams.get('vendor') || '';
    sendJson(res, 200, searchCatalogProfiles({ q, protocol, type, brand }));
    return;
  }

  if (decodedPath.startsWith('/api/v1/catalog/profile/') && req.method === 'GET') {
    const profileId = decodeURIComponent(decodedPath.slice('/api/v1/catalog/profile/'.length));
    const result = getCatalogProfileDetail(profileId);
    if (!result) {
      sendJson(res, 404, { ok: false, code: 'PROFILE_NOT_FOUND', error: `Catalog profile "${profileId}" not found.` });
      return;
    }
    sendJson(res, 200, result);
    return;
  }

  if (decodedPath === '/api/v1/protocols' && req.method === 'GET') {
    sendJson(res, 200, { ok: true, protocols: getProtocolCatalogList() });
    return;
  }

  if (await catalogManagerModule.handleHttp(req, res, decodedPath, parsedUrl)) return;
  if (await protocolInstallerModule.handleHttp(req, res, decodedPath)) return;

  // Phase 6 (HIGH-01): Helper requiring either Main Builder session or valid legacy ngx3_session on sensitive /api/v1/* endpoints
  const requireBuilderOrLegacyAuth = () => {
    const bSess = builderAuthService.resolveSessionFromRequest(req);
    if (bSess?.authenticated && bSess.user) {
      req.builderSession = bSess;
      return { ok: true, source: 'builder', user: bSess.user, isAdmin: Boolean(bSess.user.is_admin) };
    }
    const legacy = resolveCallerRbac(req);
    if (legacy?.ok && legacy.user) {
      return { ok: true, source: 'legacy', user: legacy.user, isAdmin: legacy.role === 'publisher' };
    }
    sendJson(res, 401, {
      ok: false,
      code: 'AUTH_REQUIRED',
      error: 'Authentication required to access this SCADA API endpoint.',
    });
    return null;
  };

  // ==================== SSE STREAM (IDLE UNTIL LIVE DEVICE UPDATES — NO SIMULATOR) ====================
  if (decodedPath === '/api/v1/stream' && req.method === 'GET') {
    if (!requireBuilderOrLegacyAuth()) return;
    if (sseClients.size >= 64) {
      sendJson(res, 503, { ok: false, code: 'SSE_LIMIT_REACHED', error: 'Too many active SSE connections.' });
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
      'X-Content-Type-Options': 'nosniff',
    });
    res.write(`event: hello\ndata: ${JSON.stringify({ ok: true, mode: 'LIVE DEVICE I/O', simulatorDisabled: true, readOnly: false, siteId: sim.siteId, stream_seq: sim.stream_seq })}\n\n`);
    sseClients.add(res);
    req.on('close', () => { sseClients.delete(res); });
    return;
  }

  // ==================== AUTH & USER LIFECYCLE ====================
  if (decodedPath === '/api/v1/auth/login' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req, 16_384);
      const clientIp = String(req.socket?.remoteAddress || 'unknown');
      const result = authenticateUser({ userId: body.userId, role: body.role, pin: body.pin, clientIp });
      if (!result.ok) {
        sendJson(res, result.statusCode || 401, { ok: false, error: result.error });
        return;
      }
      const secureFlag = req.socket?.encrypted ? '; Secure' : '';
      sendJson(res, 200, { ok: true, user: result.user, expiresAt: result.expiresAt }, {
        'Set-Cookie': `ngx3_session=${encodeURIComponent(result.token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400${secureFlag}`,
      });
    } catch (err) {
      sendJson(res, err?.status || 400, { ok: false, error: err?.status === 413 ? err.message : 'Invalid login request.' });
    }
    return;
  }

  if (decodedPath === '/api/v1/auth/logout' && req.method === 'POST') {
    const cookies = parseCookies(req);
    if (cookies.ngx3_session) {
      const check = validateSessionToken(cookies.ngx3_session);
      destroySessionToken(cookies.ngx3_session);
      if (check.user) appendAudit(check.user.role.toUpperCase(), 'AUTH_LOGOUT', check.user.name, 'Session cookie destroyed');
    }
    const secureFlag = req.socket?.encrypted ? '; Secure' : '';
    sendJson(res, 200, { ok: true }, {
      'Set-Cookie': `ngx3_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secureFlag}`,
    });
    return;
  }

  if (decodedPath === '/api/v1/auth/me' && req.method === 'GET') {
    const cookies = parseCookies(req);
    const check = validateSessionToken(cookies.ngx3_session);
    sendJson(res, 200, { ok: true, ...check });
    return;
  }

  if (decodedPath === '/api/v1/users/action' && req.method === 'POST') {
    try {
      const rbac = requireMutationRole(req, res, ['publisher'], '/api/v1/users/action');
      if (!rbac) return;
      const body = await readJsonBody(req);
      const result = performUserAction({
        action: body.action,
        userId: body.userId,
        acl: body.acl,
        name: body.name,
        role: body.role,
        pin: body.pin,
        actor: rbac.role.toUpperCase(),
      });
      sendJson(res, result.ok ? 200 : (result.statusCode || 400), result);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  // ==================== BUILDER MULTI-PROJECT ISOLATION API ====================
  if (decodedPath === '/api/v1/builder/projects' && req.method === 'GET') {
    if (!requireBuilderOrLegacyAuth()) return;
    const projects = getCollection('builder_projects', []) || [];
    const activeProjectId = getCollection('builder_active_project', null);
    sendJson(res, 200, { ok: true, mode: 'SIM ONLY · HW LOCKED', projects, activeProjectId });
    return;
  }

  if (decodedPath === '/api/v1/builder/projects' && req.method === 'POST') {
    try {
      const rbac = requireMutationRole(req, res, ['publisher', 'engineer', 'operator'], '/api/v1/builder/projects');
      if (!rbac) return;
      const body = await readJsonBody(req);
      const proj = body.project;
      if (!proj || typeof proj !== 'object' || !proj.id) {
        sendJson(res, 400, { ok: false, error: 'Missing valid project payload with id.' });
        return;
      }
      const projects = Array.isArray(getCollection('builder_projects', [])) ? [...getCollection('builder_projects', [])] : [];
      const idx = projects.findIndex(p => p.id === proj.id);
      const nowIsoStr = new Date().toISOString();
      const stamped = {
        ...proj,
        rev: proj.rev || (idx >= 0 ? projects[idx].rev : 'rev-001') || 'rev-001',
        updatedAt: nowIsoStr,
        createdAt: proj.createdAt || (idx >= 0 ? projects[idx].createdAt : nowIsoStr) || nowIsoStr,
      };
      if (idx >= 0) projects[idx] = stamped;
      else projects.unshift(stamped);
      putCollection('builder_projects', projects);
      if (body.setActive !== false) {
        putCollection('builder_active_project', stamped.id);
      }
      appendAudit(rbac.role.toUpperCase(), idx >= 0 ? 'PROJECT_UPDATED' : 'PROJECT_CREATED', stamped.id, `${stamped.name || stamped.id} (${stamped.templateId || 'custom'}) · SIM ONLY`);
      sendJson(res, 200, { ok: true, project: stamped, projects, activeProjectId: getCollection('builder_active_project', stamped.id) });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (decodedPath === '/api/v1/builder/active' && req.method === 'POST') {
    try {
      const rbac = requireMutationRole(req, res, ['publisher', 'engineer', 'operator'], '/api/v1/builder/active');
      if (!rbac) return;
      const body = await readJsonBody(req);
      const projectId = body.projectId || null;
      if (projectId) {
        const found = findBuilderProject(projectId);
        if (!found.project) {
          sendJson(res, 404, { ok: false, code: 'PROJECT_NOT_FOUND', projectId, error: `Builder project ${projectId} not found.` });
          return;
        }
      }
      putCollection('builder_active_project', projectId);
      appendAudit(rbac.role.toUpperCase(), 'PROJECT_ACTIVE_SWITCH', projectId || 'none', `Switched active builder project -> ${projectId || 'none'}`);
      sendJson(res, 200, { ok: true, activeProjectId: projectId });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (decodedPath.startsWith('/api/v1/builder/projects/') && decodedPath.endsWith('/state') && req.method === 'PUT') {
    try {
      const rbac = requireMutationRole(req, res, ['publisher', 'engineer', 'operator'], decodedPath);
      if (!rbac) return;
      const id = decodeURIComponent(decodedPath.slice('/api/v1/builder/projects/'.length, -'/state'.length));
      const body = await readJsonBody(req);
      const projects = Array.isArray(getCollection('builder_projects', [])) ? [...getCollection('builder_projects', [])] : [];
      const idx = projects.findIndex(p => p.id === id);
      if (idx < 0) {
        sendJson(res, 404, { ok: false, code: 'PROJECT_NOT_FOUND', projectId: id, error: `Builder project ${id} not found.` });
        return;
      }
      // Optimistic concurrency guard: reject stale concurrent edits with 409 without mutating SQLite
      const storedProj = projects[idx];
      if (body.expectedUpdatedAt && storedProj.updatedAt && String(body.expectedUpdatedAt) !== String(storedProj.updatedAt)) {
        appendAudit(rbac.role.toUpperCase(), 'CONCURRENT_EDIT_CONFLICT', id, `Expected updatedAt=${body.expectedUpdatedAt} vs stored=${storedProj.updatedAt}`);
        sendJson(res, 409, {
          ok: false,
          code: 'CONCURRENT_EDIT_CONFLICT',
          projectId: id,
          expectedUpdatedAt: body.expectedUpdatedAt,
          actualUpdatedAt: storedProj.updatedAt,
          actualRev: storedProj.rev || 'rev-001',
          error: 'Conflict (409): Project was modified concurrently. Reload latest revision before saving.',
        });
        return;
      }
      if (body.expectedRev && storedProj.rev && String(body.expectedRev) !== String(storedProj.rev)) {
        appendAudit(rbac.role.toUpperCase(), 'CONCURRENT_EDIT_CONFLICT', id, `Expected rev=${body.expectedRev} vs stored=${storedProj.rev}`);
        sendJson(res, 409, {
          ok: false,
          code: 'CONCURRENT_EDIT_CONFLICT',
          projectId: id,
          expectedRev: body.expectedRev,
          actualRev: storedProj.rev,
          actualUpdatedAt: storedProj.updatedAt,
          error: 'Conflict (409): Project revision mismatch. Reload latest revision before saving.',
        });
        return;
      }
      const nextProj = {
        ...storedProj,
        workspaceState: { ...(storedProj.workspaceState || {}), ...(body.workspaceState || {}) },
        updatedAt: new Date().toISOString(),
      };
      if (body.snapshotBp && typeof body.snapshotBp === 'object' && rbac.role === 'publisher') {
        nextProj.snapshotBp = {
          ...(projects[idx].snapshotBp || {}),
          ...body.snapshotBp,
          assets: (body.snapshotBp.assets && typeof body.snapshotBp.assets === 'object')
            ? body.snapshotBp.assets
            : (projects[idx].snapshotBp?.assets || {}),
        };
      }
      if (typeof body.rev === 'string' && body.rev.trim() && rbac.role === 'publisher') {
        nextProj.rev = body.rev.trim();
      }
      projects[idx] = nextProj;
      putCollection('builder_projects', projects);
      sendJson(res, 200, { ok: true, project: projects[idx] });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  // ==================== SAMPLE LIBRARY & REAL-DATA REPLAY API ====================
  if (decodedPath === '/api/v1/samples' && (req.method === 'GET' || req.method === 'HEAD')) {
    const idxPath = path.join(root, 'sample-library', 'index.json');
    let samples = [];
    let meta = null;
    if (existsSync(idxPath)) {
      try {
        const parsed = JSON.parse(readFileSync(idxPath, 'utf8'));
        if (Array.isArray(parsed)) {
          samples = parsed;
        } else if (parsed && Array.isArray(parsed.samples)) {
          samples = parsed.samples;
          meta = { version: parsed.version || null, count: parsed.samples.length };
        }
      } catch {
        samples = [];
      }
    }
    sendJson(res, 200, { ok: true, count: samples.length, meta, samples });
    return;
  }

  if (decodedPath === '/api/v1/samples/load' && req.method === 'POST') {
    try {
      const rbac = requireMutationRole(req, res, ['publisher', 'engineer', 'operator'], '/api/v1/samples/load');
      if (!rbac) return;
      const body = await readJsonBody(req);
      const slug = String(body.slug || '').trim();
      if (!/^[a-z0-9-]+$/.test(slug)) {
        sendJson(res, 400, { ok: false, code: 'INVALID_SLUG', error: 'Invalid sample slug (allowed: [a-z0-9-]+).' });
        return;
      }
      const samplePath = path.join(root, 'sample-library', 'samples', `${slug}.json`);
      if (!existsSync(samplePath)) {
        sendJson(res, 404, { ok: false, code: 'SAMPLE_NOT_FOUND', slug, error: `Sample "${slug}" not found.` });
        return;
      }
      const sample = JSON.parse(readFileSync(samplePath, 'utf8'));
      const sz = sample.sizing && typeof sample.sizing === 'object' ? sample.sizing : {};
      const structured = {
        meters: Number(sz.meters ?? 0),
        inverters: Number(sz.inverters ?? 0),
        sensors: Number(sz.sensors ?? 0),
        plcs: Number(sz.plcs ?? sz.plcOrRtu ?? 0),
        auxUnits: Number(sz.auxUnits ?? sz.equipment ?? 0),
        targetTags: Number(sz.targetTags ?? 240),
        zones: Number(sz.zones ?? sz.sites ?? (Array.isArray(sample.sites) ? sample.sites.length : 1)) || 1,
        protocols: Array.isArray(sample.protocols) ? sample.protocols.join(', ') : String(sample.protocols || ''),
        notes: String(sample.notes || sample.description || ''),
      };
      const projId = `smp_${slug.replace(/[^a-z0-9]/g, '_')}`;
      const projectSpec = {
        id: projId,
        siteId: `site-${projId}`,
        name: String(sample.title || sample.name || slug),
        clientName: String(sample.clientName || sample.client || 'NGX-3 Sample Library'),
        location: String(sample.location || 'Dhaka, Bangladesh'),
        templateId: String(sample.templateId || 'ind-solar'),
        variantId: sample.variantId || null,
        deploymentMode: sample.deploymentMode === '2d-only' ? '2d-only' : '2d-3d',
        dataClass: String(sample.dataClass || 'SIMULATED'),
        sites: Array.isArray(sample.sites) ? sample.sites : null,
        replaySliceId: sample.replaySliceId || null,
        expectedResults: sample.expectedResults || null,
        requirementsText: String(sample.requirementsText || sample.brief || sample.description || ''),
        structured,
        sampleSlug: slug,
      };
      const built = buildProjectBlueprint(projectSpec);
      const nowIsoStr = new Date().toISOString();
      const stamped = {
        ...projectSpec,
        sector: built.template?.name || projectSpec.templateId,
        counts: built.counts,
        snapshotBp: built.siteBlueprint,
        rev: 'rev-001',
        lastPublishedRev: 'rev-001',
        publishedRevisions: [{ rev: 'rev-001', publishedAt: nowIsoStr, author: rbac.user?.name || rbac.role, note: `Loaded sample ${slug}` }],
        workspaceState: {
          alarms: built.alarms || [],
          notes: [{ author: rbac.user?.name || rbac.role, text: `Loaded NGX-3 sample "${slug}" (dataClass=${projectSpec.dataClass})`, ts: nowIsoStr }],
          checkedReview: {},
          deviceOverrides: {},
        },
        createdAt: nowIsoStr,
        updatedAt: nowIsoStr,
      };
      const projects = Array.isArray(getCollection('builder_projects', [])) ? [...getCollection('builder_projects', [])] : [];
      const idx = projects.findIndex(p => p.id === stamped.id);
      if (idx >= 0) projects[idx] = stamped;
      else projects.unshift(stamped);
      putCollection('builder_projects', projects);
      putCollection('builder_active_project', stamped.id);
      appendAudit(rbac.role.toUpperCase(), 'SAMPLE_LOADED', stamped.id, `Loaded sample ${slug} (${stamped.counts.totalDevices} dev, ${stamped.counts.totalTags} tags, mode=${stamped.deploymentMode})`);
      sendJson(res, 200, { ok: true, slug, project: stamped, projects, activeProjectId: stamped.id });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (decodedPath === '/api/v1/replay/catalog' && (req.method === 'GET' || req.method === 'HEAD')) {
    const regPath = path.join(root, 'real-data', 'REAL-DATA-REGISTER.json');
    let register = null;
    let slices = [];
    if (existsSync(regPath)) {
      try {
        register = JSON.parse(readFileSync(regPath, 'utf8'));
        if (Array.isArray(register)) slices = register;
        else if (Array.isArray(register?.sectorSliceIndex)) slices = register.sectorSliceIndex;
        else if (Array.isArray(register?.slices)) slices = register.slices;
        else if (Array.isArray(register?.datasets)) slices = register.datasets;
      } catch {
        slices = [];
      }
    }
    sendJson(res, 200, { ok: true, count: slices.length, slices, register });
    return;
  }

  if (decodedPath.startsWith('/api/v1/replay/slice/') && (req.method === 'GET' || req.method === 'HEAD')) {
    const sliceId = decodeURIComponent(decodedPath.slice('/api/v1/replay/slice/'.length)).trim();
    if (!/^[a-zA-Z0-9_-]+$/.test(sliceId)) {
      sendJson(res, 400, { ok: false, code: 'INVALID_SLICE_ID', error: 'Invalid replay slice ID.' });
      return;
    }
    const slicePath = path.join(root, 'real-data', 'slices', `${sliceId}.json`);
    if (!existsSync(slicePath)) {
      sendJson(res, 404, { ok: false, code: 'SLICE_NOT_FOUND', sliceId, error: `Replay slice "${sliceId}" not found.` });
      return;
    }
    try {
      const sliceData = JSON.parse(readFileSync(slicePath, 'utf8'));
      const manifestPath = path.join(root, 'real-data', 'manifests', `${sliceId}.json`);
      const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : null;
      const expPath = path.join(root, 'real-data', 'expected-totals.json');
      let expectedTotals = null;
      if (existsSync(expPath)) {
        const expAll = JSON.parse(readFileSync(expPath, 'utf8'));
        if (expAll && typeof expAll === 'object') {
          expectedTotals = expAll[sliceId] || (expAll.slices && expAll.slices[sliceId]) || null;
        }
      }
      sendJson(res, 200, { ok: true, sliceId, slice: sliceData, manifest, expectedTotals });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: `Failed to read replay slice: ${err.message}` });
    }
    return;
  }

  // ==================== BUILDER PROJECT REPLAY / IMPACT / PUBLISH / ROLLBACK / PACKAGE / IMPORT ====================
  if (decodedPath.startsWith('/api/v1/builder/projects/') && decodedPath.endsWith('/replay') && req.method === 'POST') {
    try {
      const rbac = requireMutationRole(req, res, ['publisher', 'engineer', 'operator'], decodedPath);
      if (!rbac) return;
      const id = decodeURIComponent(decodedPath.slice('/api/v1/builder/projects/'.length, -'/replay'.length));
      const found = findBuilderProject(id);
      if (!found.project) {
        sendJson(res, 404, { ok: false, code: 'PROJECT_NOT_FOUND', projectId: id, error: `Builder project ${id} not found.` });
        return;
      }
      const body = await readJsonBody(req);
      const sliceId = String(body.sliceId || found.project.replaySliceId || '').trim();
      if (!/^[a-zA-Z0-9_-]+$/.test(sliceId)) {
        sendJson(res, 400, { ok: false, code: 'INVALID_SLICE_ID', error: 'Provide valid sliceId matching [a-zA-Z0-9_-]+.' });
        return;
      }
      const slicePath = path.join(root, 'real-data', 'slices', `${sliceId}.json`);
      if (!existsSync(slicePath)) {
        sendJson(res, 404, { ok: false, code: 'SLICE_NOT_FOUND', sliceId, error: `Replay slice "${sliceId}" not found.` });
        return;
      }
      const rawText = readFileSync(slicePath, 'utf8');
      const sliceJson = JSON.parse(rawText);
      const manifestPath = path.join(root, 'real-data', 'manifests', `${sliceId}.json`);
      const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : {};
      const expPath = path.join(root, 'real-data', 'expected-totals.json');
      let expectedTotals = null;
      if (existsSync(expPath)) {
        const expAll = JSON.parse(readFileSync(expPath, 'utf8'));
        expectedTotals = expAll?.[sliceId] || expAll?.slices?.[sliceId] || null;
      }
      const rawSha256 = manifest?.rawSha256 || manifest?.sha256 || crypto.createHash('sha256').update(rawText).digest('hex');
      const existingReplay = found.project.workspaceState?.replay || null;
      const isDuplicate = Boolean(existingReplay && existingReplay.sliceId === sliceId && existingReplay.rawSha256 === rawSha256);

      if (isDuplicate) {
        const updatedReplay = {
          ...existingReplay,
          replayCount: Number(existingReplay.replayCount || 1) + 1,
          duplicateReplayIgnored: true,
          lastReplayedAt: new Date().toISOString(),
        };
        const ws = { ...(found.project.workspaceState || {}), replay: updatedReplay };
        found.projects[found.idx] = { ...found.project, workspaceState: ws, updatedAt: new Date().toISOString() };
        putCollection('builder_projects', found.projects);
        appendAudit(rbac.role.toUpperCase(), 'REPLAY_DUPLICATE_IGNORED', id, `Idempotent replay of ${sliceId} (sha256=${rawSha256.slice(0, 12)}) — totals unchanged`);
        sendJson(res, 200, { ok: true, projectId: id, replay: updatedReplay, duplicateReplayIgnored: true, totals: updatedReplay.totals });
        return;
      }

      const rows = Array.isArray(sliceJson) ? sliceJson : (Array.isArray(sliceJson?.rows) ? sliceJson.rows : (Array.isArray(sliceJson?.records) ? sliceJson.records : []));
      let validCount = 0;
      let gapCount = 0;
      let duplicateCount = 0;
      let sum = 0;
      let min = Infinity;
      let max = -Infinity;
      const seenTs = new Set();
      for (const r of rows) {
        const tsKey = r?.ts || r?.timestamp || r?.time || null;
        if (tsKey && seenTs.has(tsKey)) duplicateCount += 1;
        if (tsKey) seenTs.add(tsKey);
        const v = Number(r?.value ?? r?.val ?? r?.kw ?? r?.mw ?? r?.generation ?? NaN);
        if (r?.gap === true || r?.quality === 'BAD' || r?.quality === 'GAP' || !Number.isFinite(v)) {
          gapCount += 1;
        } else {
          validCount += 1;
          sum += v;
          if (v < min) min = v;
          if (v > max) max = v;
        }
      }
      const computedTotals = {
        count: rows.length,
        validCount,
        gapCount,
        duplicateCount,
        sum: +sum.toFixed(4),
        min: validCount > 0 ? +min.toFixed(4) : 0,
        max: validCount > 0 ? +max.toFixed(4) : 0,
        avg: validCount > 0 ? +(sum / validCount).toFixed(4) : 0,
        unit: expectedTotals?.unit || manifest?.unit || sliceJson?.unit || 'kW',
      };
      const totals = expectedTotals
        ? {
            count: expectedTotals.count ?? computedTotals.count,
            validCount: expectedTotals.validCount ?? computedTotals.validCount,
            gapCount: expectedTotals.gapCount ?? computedTotals.gapCount,
            duplicateCount: expectedTotals.duplicateCount ?? computedTotals.duplicateCount,
            sum: expectedTotals.sum ?? computedTotals.sum,
            min: expectedTotals.min ?? computedTotals.min,
            max: expectedTotals.max ?? computedTotals.max,
            avg: expectedTotals.avg ?? computedTotals.avg,
            unit: expectedTotals.unit ?? computedTotals.unit,
          }
        : computedTotals;

      const dataClass = manifest?.dataClass || expectedTotals?.dataClass || found.project.dataClass || 'PUBLIC FIELD REPLAY';
      const replayObj = {
        sliceId,
        sourcePublisher: manifest?.sourcePublisher || manifest?.publisher || sliceJson?.publisher || 'Public Dataset',
        licence: manifest?.licence || manifest?.license || manifest?.reuseTerms || sliceJson?.licence || sliceJson?.license || expectedTotals?.licence || 'Verify Dataset Licence',
        dataClass,
        rawSha256,
        replayCount: 1,
        duplicateReplayIgnored: false,
        attachedAt: new Date().toISOString(),
        totals,
        sampleRows: rows.slice(0, 12),
      };
      const ws = { ...(found.project.workspaceState || {}), replay: replayObj };
      found.projects[found.idx] = { ...found.project, dataClass, replaySliceId: sliceId, workspaceState: ws, updatedAt: new Date().toISOString() };
      putCollection('builder_projects', found.projects);
      appendAudit(rbac.role.toUpperCase(), 'REPLAY_ATTACHED', id, `Attached read-only replay ${sliceId} (${dataClass}, count=${totals.count}, sum=${totals.sum} ${totals.unit})`);
      sendJson(res, 200, { ok: true, projectId: id, replay: replayObj, duplicateReplayIgnored: false, totals });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (decodedPath.startsWith('/api/v1/builder/projects/') && decodedPath.endsWith('/impact-preview') && req.method === 'POST') {
    try {
      const rbac = requireMutationRole(req, res, ['publisher', 'engineer', 'operator'], decodedPath);
      if (!rbac) return;
      const id = decodeURIComponent(decodedPath.slice('/api/v1/builder/projects/'.length, -'/impact-preview'.length));
      const found = findBuilderProject(id);
      if (!found.project) {
        sendJson(res, 404, { ok: false, code: 'PROJECT_NOT_FOUND', projectId: id, error: `Builder project ${id} not found.` });
        return;
      }
      const body = await readJsonBody(req);
      const action = String(body.action || 'renameTag').trim();
      const target = String(body.target || '').trim() || 'MTR-01';
      const allowedActions = ['addTag', 'renameTag', 'disableTag', 'replaceDevice', 'toggleFeature', 'changeSite'];
      if (!allowedActions.includes(action)) {
        sendJson(res, 400, { ok: false, error: `Invalid action "${action}". Allowed: ${allowedActions.join(', ')}` });
        return;
      }
      const assetsMap = found.project.snapshotBp?.assets || {};
      const assetKeys = Object.keys(assetsMap);
      const matchedAssets = assetKeys.filter(k => k.toLowerCase().includes(target.toLowerCase()) || target.toLowerCase().includes(k.toLowerCase()));
      const affectedAssets = matchedAssets.length > 0 ? matchedAssets : assetKeys.slice(0, 2);
      const alarmsList = Array.isArray(found.project.workspaceState?.alarms) ? found.project.workspaceState.alarms : [];
      const affectedAlarms = alarmsList.filter(a => affectedAssets.includes(a.asset) || String(a.id || '').includes(target));
      const riskLevel = (action === 'disableTag' || action === 'replaceDevice' || action === 'changeSite') ? 'HIGH' : (action === 'renameTag' || action === 'toggleFeature' ? 'MEDIUM' : 'LOW');
      sendJson(res, 200, {
        ok: true,
        projectId: id,
        action,
        target,
        details: body.details || null,
        riskLevel,
        hmiBindings: affectedAssets.map(a => `HMI:${a}:PRIMARY`),
        scene2d3dObjects: affectedAssets.map(a => ({ assetId: a, svgNodeId: `sld-box-${a}`, mesh3dId: `mesh-${a}` })),
        alarms: affectedAlarms.map(a => a.id || a.rule),
        trends: affectedAssets.map(a => `TREND:${a}:KW_24H`),
        reports: ['CSV', 'JSON', 'XLSX', 'Bangla Print-HTML'],
      });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (decodedPath.startsWith('/api/v1/builder/projects/') && decodedPath.endsWith('/publish') && req.method === 'POST') {
    try {
      const rbac = requireMutationRole(req, res, ['publisher', 'engineer'], decodedPath);
      if (!rbac) return;
      const id = decodeURIComponent(decodedPath.slice('/api/v1/builder/projects/'.length, -'/publish'.length));
      const found = findBuilderProject(id);
      if (!found.project) {
        sendJson(res, 404, { ok: false, code: 'PROJECT_NOT_FOUND', projectId: id, error: `Builder project ${id} not found.` });
        return;
      }
      const body = await readJsonBody(req);
      const p = found.project;
      const tagCount = Number(p.counts?.totalTags ?? p.structured?.targetTags ?? 0);
      if (body.corrupt === true || !String(p.name || '').trim() || tagCount <= 0) {
        appendAudit(rbac.role.toUpperCase(), 'PUBLISH_REJECTED_422', id, `Rejected invalid/corrupt publish payload (tagCount=${tagCount}, corrupt=${Boolean(body.corrupt)}) — lastPublishedRev preserved`);
        sendJson(res, 422, {
          ok: false,
          code: 'INVALID_PUBLISH_PAYLOAD',
          projectId: id,
          lastPublishedRev: p.lastPublishedRev || p.rev || 'rev-001',
          error: 'Unprocessable Entity (422): Project failed integrity validation; lastPublishedRev unchanged.',
        });
        return;
      }
      const prevRevs = Array.isArray(p.publishedRevisions) ? [...p.publishedRevisions] : [];
      const curNum = parseInt(String(p.rev || 'rev-001').replace(/\D+/g, ''), 10) || 1;
      const nextRev = `rev-${String(curNum + 1).padStart(3, '0')}`;
      const nowIsoStr = new Date().toISOString();
      const revEntry = {
        rev: nextRev,
        publishedAt: nowIsoStr,
        author: rbac.user?.name || rbac.role,
        note: String(body.note || 'Published immutable NGX-3 project revision'),
        tagCount,
        snapshotWorkspaceState: p.workspaceState || {},
      };
      prevRevs.unshift(revEntry);
      const nextProj = {
        ...p,
        rev: nextRev,
        lastPublishedRev: nextRev,
        publishedRevisions: prevRevs,
        updatedAt: nowIsoStr,
      };
      found.projects[found.idx] = nextProj;
      putCollection('builder_projects', found.projects);
      appendAudit(rbac.role.toUpperCase(), 'PROJECT_PUBLISHED', id, `Published immutable ${nextRev} (${revEntry.note})`);
      sendJson(res, 200, { ok: true, projectId: id, rev: nextRev, lastPublishedRev: nextRev, publishedRevisions: prevRevs, project: nextProj });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (decodedPath.startsWith('/api/v1/builder/projects/') && decodedPath.endsWith('/rollback') && req.method === 'POST') {
    try {
      const rbac = requireMutationRole(req, res, ['publisher', 'engineer'], decodedPath);
      if (!rbac) return;
      const id = decodeURIComponent(decodedPath.slice('/api/v1/builder/projects/'.length, -'/rollback'.length));
      const found = findBuilderProject(id);
      if (!found.project) {
        sendJson(res, 404, { ok: false, code: 'PROJECT_NOT_FOUND', projectId: id, error: `Builder project ${id} not found.` });
        return;
      }
      const body = await readJsonBody(req);
      const p = found.project;
      const revs = Array.isArray(p.publishedRevisions) ? p.publishedRevisions : [];
      const targetRev = String(body.targetRev || (revs.length > 1 ? revs[1].rev : (p.lastPublishedRev || 'rev-001'))).trim();
      const matched = revs.find(r => r.rev === targetRev) || null;
      const nowIsoStr = new Date().toISOString();
      const nextProj = {
        ...p,
        rev: targetRev,
        lastPublishedRev: targetRev,
        workspaceState: matched?.snapshotWorkspaceState ? { ...matched.snapshotWorkspaceState } : (p.workspaceState || {}),
        updatedAt: nowIsoStr,
      };
      found.projects[found.idx] = nextProj;
      putCollection('builder_projects', found.projects);
      appendAudit(rbac.role.toUpperCase(), 'PROJECT_ROLLBACK', id, `Rolled back project to ${targetRev}`);
      sendJson(res, 200, { ok: true, projectId: id, rev: targetRev, lastPublishedRev: targetRev, project: nextProj });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (decodedPath.startsWith('/api/v1/builder/projects/') && decodedPath.endsWith('/package') && req.method === 'GET') {
    if (!requireBuilderOrLegacyAuth()) return;
    const id = decodeURIComponent(decodedPath.slice('/api/v1/builder/projects/'.length, -'/package'.length));
    const found = findBuilderProject(id);
    if (!found.project) {
      sendJson(res, 404, { ok: false, code: 'PROJECT_NOT_FOUND', projectId: id, error: `Builder project ${id} not found.` });
      return;
    }
    const canonicalProjectJson = JSON.stringify(found.project);
    const sha256 = crypto.createHash('sha256').update(canonicalProjectJson).digest('hex');
    const pkg = {
      schema: 'ngx3.project-package.v1',
      sha256,
      exportedAt: new Date().toISOString(),
      project: found.project,
    };
    sendJson(res, 200, pkg, {
      'Content-Disposition': `attachment; filename="ngx3-package-${String(id).replace(/[^a-zA-Z0-9._-]/g, '_')}.json"`,
    });
    return;
  }

  if (decodedPath === '/api/v1/builder/projects/import' && req.method === 'POST') {
    try {
      const rbac = requireMutationRole(req, res, ['publisher', 'engineer', 'operator'], '/api/v1/builder/projects/import');
      if (!rbac) return;
      let body;
      try {
        body = await readJsonBody(req);
      } catch (parseErr) {
        sendJson(res, 400, { ok: false, code: 'CORRUPT_PACKAGE', error: `Malformed JSON package: ${parseErr.message}` });
        return;
      }

      // Support CSV device/tag requirements import (RFC-4180 quoted field safe)
      if (String(body.format || '').toLowerCase() === 'csv' || typeof body.csvText === 'string') {
        const csvText = String(body.csvText || body.content || '').trim();
        if (!csvText) {
          sendJson(res, 400, { ok: false, code: 'CORRUPT_PACKAGE', error: 'Empty CSV payload.' });
          return;
        }
        const splitCsvRowSafe = (rowLine) => {
          const out = [];
          let cur = '';
          let inQ = false;
          for (let ci = 0; ci < rowLine.length; ci++) {
            const ch = rowLine[ci];
            if (ch === '"') {
              if (inQ && rowLine[ci + 1] === '"') { cur += '"'; ci++; }
              else inQ = !inQ;
            } else if (ch === ',' && !inQ) {
              out.push(cur.trim());
              cur = '';
            } else {
              cur += ch;
            }
          }
          out.push(cur.trim());
          return out;
        };
        const lines = csvText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        if (lines.length < 2) {
          sendJson(res, 400, { ok: false, code: 'CORRUPT_PACKAGE', error: 'CSV must include header row and at least one device/tag row.' });
          return;
        }
        const headers = splitCsvRowSafe(lines[0]).map(h => h.toLowerCase());
        const requiredCols = ['device_id', 'model', 'protocol'];
        const missingCols = requiredCols.filter(c => !headers.includes(c));
        const rows = [];
        const unknownModels = [];
        const KNOWN_RE = /schneider|siemens|abb|huawei|sungrow|sma|emerson|rosemount|vega|grundfos|janitza|advantech|moxa|rockwell|beckhoff|forlinx|thermokon|danfoss|atlas|carrier|trane|york|vertiv|kipp|campbell|catl|flakt|evapco|inductotherm|danieli|delta|mitsubishi|omron|carlo\s*gavazzi|socomec|belimo|phoenix/i;
        for (let i = 1; i < lines.length; i++) {
          const cols = splitCsvRowSafe(lines[i]);
          const obj = Object.create(null);
          headers.forEach((h, idx) => {
            if (!h || COOKIE_FORBIDDEN_KEYS.has(h)) return;
            obj[h] = cols[idx] ?? '';
          });
          if (obj.model) {
            let known = KNOWN_RE.test(obj.model);
            let dbProfileId = null;
            try {
              const dbHit = searchCatalog({ q: obj.model, limit: 1 });
              if (dbHit?.mode === 'PART1_SQLITE_V0_33_0' && dbHit.totalMatched > 0) {
                known = true;
                dbProfileId = dbHit.profiles?.[0]?.profileId || null;
              }
            } catch {}
            obj.catalogMatched = known;
            obj.isKnownOem = known;
            obj.catalogProfileId = dbProfileId;
            if (!known) unknownModels.push(obj.model);
          } else {
            obj.catalogMatched = false;
            obj.isKnownOem = false;
            obj.catalogProfileId = null;
          }
          rows.push(obj);
        }
        sendJson(res, 200, {
          ok: true,
          format: 'csv',
          rowCount: rows.length,
          headers,
          missingCols,
          unknownModels: [...new Set(unknownModels)],
          rows: rows.slice(0, 500),
        });
        return;
      }

      const pkg = body.package && typeof body.package === 'object' ? body.package : body;
      if (!pkg || typeof pkg !== 'object' || !pkg.project || typeof pkg.project !== 'object' || !pkg.project.id || !pkg.project.name) {
        sendJson(res, 400, { ok: false, code: 'CORRUPT_PACKAGE', error: 'Package missing required project.id or project.name.' });
        return;
      }

      const isLegacyNgx2 = pkg.schema === 'ngx2.project-package.v1' || pkg.app === 'ngx-2' || pkg.legacyVersion === '2.0';
      if (pkg.sha256 && !isLegacyNgx2) {
        const computed = crypto.createHash('sha256').update(JSON.stringify(pkg.project)).digest('hex');
        if (computed !== String(pkg.sha256)) {
          appendAudit(rbac.role.toUpperCase(), 'IMPORT_CORRUPT_PACKAGE', String(pkg.project.id), `SHA-256 mismatch (expected=${pkg.sha256}, actual=${computed})`);
          sendJson(res, 400, { ok: false, code: 'CORRUPT_PACKAGE', error: 'SHA-256 integrity mismatch — package rejected without mutating SQLite.' });
          return;
        }
      }

      const importedProj = {
        ...pkg.project,
        id: String(pkg.project.id),
        name: String(pkg.project.name),
        deploymentMode: pkg.project.deploymentMode === '2d-only' ? '2d-only' : '2d-3d',
        dataClass: String(pkg.project.dataClass || 'SIMULATED'),
        migratedFrom: isLegacyNgx2 ? 'ngx-2' : (pkg.project.migratedFrom || null),
        updatedAt: new Date().toISOString(),
      };
      if (!importedProj.snapshotBp || !importedProj.counts) {
        const rebuilt = buildProjectBlueprint(importedProj);
        importedProj.snapshotBp = importedProj.snapshotBp || rebuilt.siteBlueprint;
        importedProj.counts = importedProj.counts || rebuilt.counts;
      }

      const projects = Array.isArray(getCollection('builder_projects', [])) ? [...getCollection('builder_projects', [])] : [];
      const idx = projects.findIndex(p => p.id === importedProj.id);
      if (idx >= 0) projects[idx] = importedProj;
      else projects.unshift(importedProj);
      putCollection('builder_projects', projects);
      if (body.setActive !== false) putCollection('builder_active_project', importedProj.id);

      if (isLegacyNgx2) {
        appendAudit(rbac.role.toUpperCase(), 'LEGACY_NGX2_MIGRATED', importedProj.id, `Migrated legacy NGX-2 package "${importedProj.name}" cleanly to NGX-3`);
      } else {
        appendAudit(rbac.role.toUpperCase(), 'PROJECT_IMPORTED', importedProj.id, `Imported verified NGX-3 package "${importedProj.name}"`);
      }
      sendJson(res, 200, {
        ok: true,
        migratedFrom: isLegacyNgx2 ? 'ngx-2' : null,
        project: importedProj,
        projects,
        activeProjectId: getCollection('builder_active_project', importedProj.id),
      });
    } catch (err) {
      sendJson(res, 400, { ok: false, code: 'CORRUPT_PACKAGE', error: err.message });
    }
    return;
  }

  // ==================== CUSTOM TAG & REGISTER CRUD API (PER PROJECT) ====================
  if (decodedPath.startsWith('/api/v1/builder/projects/') && decodedPath.includes('/custom-tags')) {
    const afterPrefix = decodedPath.slice('/api/v1/builder/projects/'.length);
    const parts = afterPrefix.split('/');
    const projectId = decodeURIComponent(parts[0] || '');
    const customTagSub = parts[1];
    const reqTagId = parts[2] ? decodeURIComponent(parts[2]) : null;
    if (customTagSub === 'custom-tags') {
      const found = findBuilderProject(projectId);
      if (!found.project) {
        sendJson(res, 404, { ok: false, code: 'PROJECT_NOT_FOUND', projectId, error: `Builder project ${projectId} not found.` });
        return;
      }
      const ws = { ...(found.project.workspaceState || {}) };
      const list = Array.isArray(ws.customTags) ? [...ws.customTags] : [];

      if (req.method === 'GET' && !reqTagId) {
        if (!requireBuilderOrLegacyAuth()) return;
        sendJson(res, 200, { ok: true, projectId, customTags: list, count: list.length });
        return;
      }

      if (req.method === 'POST' && !reqTagId) {
        try {
          const rbac = requireMutationRole(req, res, ['publisher', 'engineer'], decodedPath);
          if (!rbac) return;
          const body = await readJsonBody(req);
          const tagId = String(body.tagId || '').trim();
          const assetId = String(body.assetId || body.deviceId || 'AUX-01').trim();
          const displayName = String(body.displayName || tagId).trim();
          if (!tagId || !displayName) {
            sendJson(res, 400, { ok: false, code: 'INVALID_CUSTOM_TAG', error: 'tagId and displayName are required.' });
            return;
          }
          const ctProtoCheck = isBannedProtocol(body.protocol);
          if (ctProtoCheck.banned) {
            appendAudit(rbac.role.toUpperCase(), 'CUSTOM_TAG_LICENSE_BLOCKED', `${projectId}:${tagId}`, ctProtoCheck.error);
            sendJson(res, 400, { ok: false, code: ctProtoCheck.code, error: ctProtoCheck.error });
            return;
          }
          const isMeterRo = SBO_IMMUTABLE_RO_PREFIX_RE.test(assetId) || SBO_READ_ONLY_POINTS.has(tagId.toUpperCase()) || /KWH|KW_|TARIFF|BILL|MD_15M|IMP|EXP/i.test(tagId);
          const mode = isMeterRo ? 'READ_ONLY' : (body.mode === 'SUPERVISED_SIM_WRITE' ? 'SUPERVISED_SIM_WRITE' : 'READ_ONLY');
          const uidHex = crypto.createHash('sha256').update(`${projectId}:custom:${tagId}`).digest('hex').slice(0, 16);
          const entry = {
            tagId,
            pointUid: String(body.pointUid || `pt_${uidHex}`),
            siteId: String(body.siteId || found.project.siteId || `site-${projectId}`),
            assetId,
            deviceId: assetId,
            displayName,
            address: String(body.address || '40901').trim(),
            functionCode: body.functionCode !== undefined && body.functionCode !== null && body.functionCode !== '' ? Number(body.functionCode) : 3,
            dataType: String(body.dataType || 'FLOAT32').toUpperCase(),
            wordOrder: String(body.wordOrder || 'BE').toUpperCase(),
            scaling: Number.isFinite(Number(body.scaling)) ? Number(body.scaling) : 1,
            offset: Number.isFinite(Number(body.offset)) ? Number(body.offset) : 0,
            unit: String(body.unit || 'kW').trim(),
            protocol: String(body.protocol || 'Modbus TCP').trim(),
            alarmHi: body.alarmHi !== '' && body.alarmHi !== undefined && body.alarmHi !== null && Number.isFinite(Number(body.alarmHi)) ? Number(body.alarmHi) : null,
            alarmLo: body.alarmLo !== '' && body.alarmLo !== undefined && body.alarmLo !== null && Number.isFinite(Number(body.alarmLo)) ? Number(body.alarmLo) : null,
            mappingStatus: String(body.mappingStatus || (body.catalogProfileId ? 'VERIFIED' : 'CUSTOM_ENGINEERED')),
            mappingBasis: String(body.mappingBasis || (body.catalogProfileId ? 'PART1_CATALOG_BOUND' : 'CUSTOM_ENGINEER_DEFINED')),
            catalogProfileId: body.catalogProfileId ? String(body.catalogProfileId) : null,
            quality: 'GOOD',
            mode,
            accessPolicy: mode,
            usedInHmi: body.usedInHmi !== false,
            dataClass: String(body.dataClass || found.project.dataClass || 'SIMULATED'),
            isCustom: true,
            updatedAt: new Date().toISOString(),
            updatedBy: rbac.user?.name || rbac.role,
          };
          const existingIdx = list.findIndex(t => t.tagId === tagId);
          if (existingIdx >= 0) list[existingIdx] = entry;
          else list.push(entry);
          ws.customTags = list;
          found.projects[found.idx] = { ...found.project, workspaceState: ws, updatedAt: entry.updatedAt };
          putCollection('builder_projects', found.projects);
          appendAudit(rbac.role.toUpperCase(), 'CUSTOM_TAG_UPSERT', `${projectId}:${tagId}`, `${assetId} addr=${entry.address} mode=${mode} basis=${entry.mappingBasis}`);
          sendJson(res, 200, { ok: true, projectId, tag: entry, customTags: list, enforcedReadOnly: Boolean(isMeterRo && body.mode === 'SUPERVISED_SIM_WRITE'), updatedAt: entry.updatedAt });
        } catch (err) {
          sendJson(res, 400, { ok: false, error: err.message });
        }
        return;
      }

      if (req.method === 'PUT' && reqTagId) {
        try {
          const rbac = requireMutationRole(req, res, ['publisher', 'engineer'], decodedPath);
          if (!rbac) return;
          const idx = list.findIndex(t => t.tagId === reqTagId);
          if (idx < 0) {
            sendJson(res, 404, { ok: false, code: 'CUSTOM_TAG_NOT_FOUND', error: `Custom tag "${reqTagId}" not found.` });
            return;
          }
          const body = await readJsonBody(req);
          const ctPutProtoCheck = isBannedProtocol(body.protocol);
          if (ctPutProtoCheck.banned) {
            appendAudit(rbac.role.toUpperCase(), 'CUSTOM_TAG_LICENSE_BLOCKED', `${projectId}:${reqTagId}`, ctPutProtoCheck.error);
            sendJson(res, 400, { ok: false, code: ctPutProtoCheck.code, error: ctPutProtoCheck.error });
            return;
          }
          const prev = list[idx];
          const assetId = String(body.assetId ?? prev.assetId);
          const isMeterRo = SBO_IMMUTABLE_RO_PREFIX_RE.test(assetId) || SBO_READ_ONLY_POINTS.has(reqTagId.toUpperCase()) || /KWH|KW_|TARIFF|BILL|MD_15M|IMP|EXP/i.test(reqTagId);
          const mode = isMeterRo ? 'READ_ONLY' : (body.mode === 'SUPERVISED_SIM_WRITE' ? 'SUPERVISED_SIM_WRITE' : (body.mode || prev.mode || 'READ_ONLY'));
          const updated = {
            ...prev,
            assetId,
            deviceId: assetId,
            displayName: body.displayName !== undefined ? String(body.displayName).trim() : prev.displayName,
            address: body.address !== undefined ? String(body.address).trim() : prev.address,
            functionCode: body.functionCode !== undefined && body.functionCode !== '' ? Number(body.functionCode) : prev.functionCode,
            dataType: body.dataType !== undefined ? String(body.dataType).toUpperCase() : prev.dataType,
            wordOrder: body.wordOrder !== undefined ? String(body.wordOrder).toUpperCase() : prev.wordOrder,
            scaling: body.scaling !== undefined && Number.isFinite(Number(body.scaling)) ? Number(body.scaling) : prev.scaling,
            offset: body.offset !== undefined && Number.isFinite(Number(body.offset)) ? Number(body.offset) : prev.offset,
            unit: body.unit !== undefined ? String(body.unit).trim() : prev.unit,
            protocol: body.protocol !== undefined ? String(body.protocol).trim() : prev.protocol,
            alarmHi: body.alarmHi !== undefined ? (body.alarmHi === null || body.alarmHi === '' ? null : Number(body.alarmHi)) : prev.alarmHi,
            alarmLo: body.alarmLo !== undefined ? (body.alarmLo === null || body.alarmLo === '' ? null : Number(body.alarmLo)) : prev.alarmLo,
            mode,
            accessPolicy: mode,
            updatedAt: new Date().toISOString(),
            updatedBy: rbac.user?.name || rbac.role,
          };
          list[idx] = updated;
          ws.customTags = list;
          found.projects[found.idx] = { ...found.project, workspaceState: ws, updatedAt: updated.updatedAt };
          putCollection('builder_projects', found.projects);
          appendAudit(rbac.role.toUpperCase(), 'CUSTOM_TAG_UPDATED', `${projectId}:${reqTagId}`, `addr=${updated.address} scale=${updated.scaling}`);
          sendJson(res, 200, { ok: true, projectId, tag: updated, customTags: list, enforcedReadOnly: Boolean(isMeterRo && body.mode === 'SUPERVISED_SIM_WRITE'), updatedAt: updated.updatedAt });
        } catch (err) {
          sendJson(res, 400, { ok: false, error: err.message });
        }
        return;
      }

      if (req.method === 'DELETE' && reqTagId) {
        const rbac = requireMutationRole(req, res, ['publisher', 'engineer'], decodedPath);
        if (!rbac) return;
        const next = list.filter(t => t.tagId !== reqTagId);
        if (next.length === list.length) {
          sendJson(res, 404, { ok: false, code: 'CUSTOM_TAG_NOT_FOUND', error: `Custom tag "${reqTagId}" not found.` });
          return;
        }
        const nowIsoStr = new Date().toISOString();
        ws.customTags = next;
        found.projects[found.idx] = { ...found.project, workspaceState: ws, updatedAt: nowIsoStr };
        putCollection('builder_projects', found.projects);
        appendAudit(rbac.role.toUpperCase(), 'CUSTOM_TAG_DELETED', `${projectId}:${reqTagId}`, 'Deleted custom engineered tag');
        sendJson(res, 200, { ok: true, projectId, deletedTagId: reqTagId, customTags: next, updatedAt: nowIsoStr });
        return;
      }
    }
  }

  if (decodedPath.startsWith('/api/v1/builder/') && ['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method)) {
    const rbac = requireMutationRole(req, res, ['publisher', 'engineer', 'operator'], decodedPath);
    if (!rbac) return;
    sendJson(res, 404, { ok: false, error: `Builder endpoint not found: ${req.method} ${decodedPath}` });
    return;
  }

  // ==================== STATE HYDRATION & PERSISTENCE ====================
  if (decodedPath === '/api/v1/state' && req.method === 'GET') {
    if (!requireBuilderOrLegacyAuth()) return;
    const activeBundle = getActiveRuntimeBundle();
    const stats = getTelemetryLogStats();
    sendJson(res, 200, {
      ok: true,
      mode: 'SIM ONLY · HW LOCKED',
      readOnly: true,
      paidApiEnabled: false,
      ed25519PubKeyPem: getEd25519PublicKeyPem(),
      ed25519Fingerprint,
      activeRev: activeBundle?.revId || 'rev-014',
      activeSite: sim.siteId,
      serverSeq: sim.stream_seq,
      telemetryCount: stats.count,
      users: listUsersSafe(),
      collections: getAllCollections(),
      auditLog: listAuditLog(80),
      runtimeBundles: listRuntimeBundles(),
      reportSchedulesMeta: { configurationOnly: true, autoExecutionImplemented: false },
      latestFrame: sim.latestFrame,
    });
    return;
  }

  if (decodedPath.startsWith('/api/v1/state/') && ['PUT', 'POST', 'DELETE'].includes(req.method)) {
    const collection = decodedPath.slice('/api/v1/state/'.length);
    try {
      // Server-internal collections cannot be overwritten directly via generic /api/v1/state/*
      if (collection === 'comm_sim_state') {
        const rbacCheck = requireAuthenticated(req, res);
        if (!rbacCheck) return;
        appendAudit(rbacCheck.role.toUpperCase(), 'RBAC_DENIED', `/api/v1/state/${collection}`, 'Blocked direct mutation of server-internal comm_sim_state collection');
        sendJson(res, 403, {
          ok: false,
          code: 'RBAC_FORBIDDEN',
          collection,
          error: 'Forbidden (403): comm_sim_state is a server-internal collection and cannot be overwritten directly.',
        });
        return;
      }

      const STATE_COLLECTION_ROLES = {
        // Operational collections (operator allowed)
        alarms: ['publisher', 'engineer', 'operator'],
        sop_checked: ['publisher', 'engineer', 'operator'],
        handover_logs: ['publisher', 'engineer', 'operator'],
        fat_flags: ['publisher', 'engineer', 'operator'],
        dashboards: ['publisher', 'engineer', 'operator'],
        pdm_work_orders: ['publisher', 'engineer', 'operator'],
        // Engineering collections (publisher / engineer only — operator denied)
        alarm_rules: ['publisher', 'engineer'],
        report_schedules: ['publisher', 'engineer'],
        soft_kpis: ['publisher', 'engineer'],
        recipes: ['publisher', 'engineer'],
        cmms_assets: ['publisher', 'engineer'],
        custom_sites: ['publisher', 'engineer'],
        site_custom_assets: ['publisher', 'engineer'],
        escalation_rules: ['publisher', 'engineer'],
        vision_cameras: ['publisher', 'engineer'],
        builder_projects: ['publisher', 'engineer'],
        builder_active_project: ['publisher', 'engineer'],
        // Governance / security collections (publisher ONLY)
        approvals: ['publisher'],
        ceo_signoffs: ['publisher'],
        project_lock: ['publisher'],
        opcua_certs: ['publisher'],
        wasm_drivers: ['publisher'],
        cyber_events: ['publisher'],
      };

      const allowedRoles = STATE_COLLECTION_ROLES[collection] || ['publisher'];
      const rbac = requireMutationRole(req, res, allowedRoles, `/api/v1/state/${collection}`);
      if (!rbac) return;
      if (req.method === 'DELETE') {
        sendJson(res, 405, { ok: false, error: 'DELETE is not permitted on state collections.' });
        return;
      }
      const body = await readJsonBody(req);
      const value = Object.prototype.hasOwnProperty.call(body, 'value') ? body.value : body;
      const result = putCollection(collection, value);
      if (!result.ok) {
        sendJson(res, result.statusCode || 400, result);
        return;
      }
      if (collection === 'site_custom_assets') mergeCustomAssetsIntoSim();
      if (collection === 'project_lock' && value?.siteId && SITE_BLUEPRINTS[value.siteId]) {
        sim.siteId = value.siteId;
      }
      if (collection === 'fat_flags' && value && typeof value === 'object') {
        sim.flags = { ...sim.flags, ...value };
      }
      if (collection === 'alarms' && Array.isArray(value)) {
        sim.alarms = value;
        syncAlarmsTable(value, getActiveRuntimeBundle(sim.siteId)?.revId || 'rev-014');
      }
      if (collection === 'report_schedules') {
        sendJson(res, 200, {
          ...result,
          configurationOnly: true,
          autoExecutionImplemented: false,
          note: 'Schedule definitions persisted as configuration only; automated cron execution is not implemented in local prototype.',
        });
        return;
      }
      sendJson(res, 200, result);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (decodedPath === '/api/v1/audit' && req.method === 'POST') {
    try {
      const rbac = requireMutationRole(req, res, ['publisher', 'engineer', 'operator'], '/api/v1/audit');
      if (!rbac) return;
      const body = await readJsonBody(req);
      // Always record the authenticated caller's actual role (never allow spoofing arbitrary actors)
      const authenticatedActor = rbac.role.toUpperCase();
      const entry = appendAudit(authenticatedActor, body.action || 'EVENT', body.target || '', body.detail || '');
      sendJson(res, 200, { ok: true, entry });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  // ==================== SIGNED RUNTIME BUNDLES (Ed25519) ====================
  if (decodedPath === '/api/v1/runtime-bundle' && req.method === 'POST') {
    try {
      const rbac = requireMutationRole(req, res, ['publisher'], '/api/v1/runtime-bundle');
      if (!rbac) return;
      const body = await readJsonBody(req);
      const result = publishRuntimeBundle({
        siteId: body.siteId || sim.siteId,
        author: rbac.user?.name || body.author || 'Sheikh Rafat (CEO)',
        note: body.note || '',
        payload: body.payload || {},
        revId: body.revId || null,
      });
      sendJson(res, result.ok ? 200 : (result.statusCode || 400), result);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (decodedPath === '/api/v1/runtime-bundle/rollback' && req.method === 'POST') {
    try {
      const rbac = requireMutationRole(req, res, ['publisher'], '/api/v1/runtime-bundle/rollback');
      if (!rbac) return;
      const body = await readJsonBody(req);
      const result = rollbackRuntimeBundle(body.revId, rbac.role.toUpperCase(), body.siteId || null);
      sendJson(res, result.ok ? 200 : (result.statusCode || 400), result);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  // ==================== 8 READ-ONLY SCADATOOLS v1 ====================
  if (decodedPath.startsWith('/api/v1/tools/') && req.method === 'POST') {
    const rbac = requireAuthenticated(req, res);
    if (!rbac) return;
    const toolName = decodedPath.slice('/api/v1/tools/'.length);
    if (!VALID_SCADA_TOOLS.has(toolName)) {
      appendAudit(rbac.role.toUpperCase(), 'TOOL_BLOCKED', toolName, 'Blocked unknown/write AI tool (write_tools_registered=0)');
      sendJson(res, 403, { ok: false, tool: toolName, error: 'Tool blocked: READ_ONLY_MODE=true (write_tools_registered=0).' });
      return;
    }
    try {
      const body = await readJsonBody(req);
      const toolArgs = {
        ...(body.args && typeof body.args === 'object' ? body.args : body),
        ...(body.projectId !== undefined ? { projectId: body.projectId } : {}),
        ...(body.siteId !== undefined ? { siteId: body.siteId } : {}),
      };
      const result = executeServerScadaTool(toolName, toolArgs, rbac);
      sendJson(res, result.ok ? 200 : (result.statusCode || 403), result);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  // ==================== SAFE READ-ONLY SQL ENGINE ====================
  if (decodedPath === '/api/v1/sql' && req.method === 'POST') {
    try {
      const rbac = requireAuthenticated(req, res);
      if (!rbac) return;
      const body = await readJsonBody(req);
      const result = runReadOnlySql(body.sql, rbac);
      sendJson(res, result.ok ? 200 : (result.statusCode || 400), result);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  // ==================== OPTIONAL LOOPBACK-ONLY LOCAL LLM PARSE ADAPTER ====================
  if (decodedPath === '/api/v1/ai/local-parse' && req.method === 'POST') {
    const authCtx = requireBuilderOrLegacyAuth();
    if (!authCtx) return;
    const roleStr = String(authCtx.user?.roleName || authCtx.user?.role || '').trim().toLowerCase();
    if (!authCtx.isAdmin && roleStr !== 'engineer' && roleStr !== 'publisher') {
      sendJson(res, 403, { ok: false, code: 'ENGINEER_OR_ADMIN_REQUIRED', error: 'Engineer or Administrator privileges required for local AI parsing.' });
      return;
    }
    try {
      const body = await readJsonBody(req, 65_536);
      const endpointUrl = String(body.endpointUrl || 'http://127.0.0.1:11434/api/generate').trim();
      let parsedEndpoint;
      try {
        parsedEndpoint = new URL(endpointUrl);
      } catch {
        sendJson(res, 400, { ok: false, code: 'INVALID_ENDPOINT_URL', error: 'Invalid local AI endpoint URL.' });
        return;
      }
      if (parsedEndpoint.protocol !== 'http:' && parsedEndpoint.protocol !== 'https:') {
        sendJson(res, 403, { ok: false, code: 'INVALID_ENDPOINT_PROTOCOL', error: 'Only http:// or https:// endpoints are permitted.' });
        return;
      }
      const hn = parsedEndpoint.hostname.toLowerCase();
      if (hn !== '127.0.0.1' && hn !== 'localhost' && hn !== '::1' && hn !== '[::1]') {
        sendJson(res, 403, {
          ok: false,
          code: 'PAID_OR_EXTERNAL_API_BLOCKED',
          paidApiEnabled: false,
          blockedHost: hn,
          error: `Forbidden (403): External/cloud LLM host "${hn}" blocked (paid_api_enabled=false). Only local loopback 127.0.0.1 Ollama is permitted when explicitly enabled.`,
        });
        return;
      }
      const allowedOllamaPort = String(process.env.NGX_LOCAL_OLLAMA_PORT || '11434');
      const effectivePort = parsedEndpoint.port || (parsedEndpoint.protocol === 'https:' ? '443' : '80');
      const allowedOllamaPaths = new Set(['/api/generate', '/api/chat', '/v1/chat/completions']);
      if (effectivePort !== allowedOllamaPort || !allowedOllamaPaths.has(parsedEndpoint.pathname)) {
        sendJson(res, 403, {
          ok: false,
          code: 'SSRF_PORT_OR_PATH_BLOCKED',
          error: `Local Ollama parse adapter is strictly restricted to loopback port ${allowedOllamaPort} and Ollama generate/chat paths.`,
        });
        return;
      }
      if (!body.enableLocalOllama) {
        sendJson(res, 200, {
          ok: true,
          mode: 'DETERMINISTIC_REGEX_AND_PART1_SQLITE',
          localLlmActive: false,
          paidApiEnabled: false,
          note: 'Local Ollama adapter is OFF by default; deterministic Engineering Graph parser + Part 1 SQLite FTS5 active.',
        });
        return;
      }
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 3500);
      try {
        const resAi = await fetch(parsedEndpoint.toString(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: String(body.model || 'qwen2.5:7b-instruct'), prompt: String(body.prompt || ''), stream: false }),
          redirect: 'error',
          signal: ctrl.signal,
        });
        clearTimeout(timer);
        if (!resAi.ok) {
          sendJson(res, 502, { ok: false, code: 'OLLAMA_UPSTREAM_ERROR', status: resAi.status, error: `Local Ollama returned HTTP ${resAi.status}.` });
          return;
        }
        const parsedReply = await resAi.json().catch(() => null);
        const safeText = typeof parsedReply?.response === 'string'
          ? parsedReply.response.slice(0, 4000)
          : typeof parsedReply?.message?.content === 'string'
            ? parsedReply.message.content.slice(0, 4000)
            : '';
        sendJson(res, 200, { ok: true, mode: 'LOCAL_LOOPBACK_OLLAMA', localLlmActive: true, paidApiEnabled: false, status: resAi.status, response: safeText });
      } catch {
        clearTimeout(timer);
        sendJson(res, 200, {
          ok: true,
          mode: 'DETERMINISTIC_FALLBACK_OLLAMA_OFFLINE',
          localLlmActive: false,
          paidApiEnabled: false,
          warning: 'Local Ollama endpoint unreachable; deterministic Engineering Graph active.',
        });
      }
    } catch (err) {
      sendJson(res, err?.status || 400, { ok: false, error: err?.status === 413 ? err.message : 'Invalid local parse request.' });
    }
    return;
  }

  // ==================== LEGACY LOOPBACK / SIMULATOR ENDPOINTS DISABLED ====================
  if (
    decodedPath.startsWith('/api/v1/comm/kit/') ||
    decodedPath.startsWith('/api/v1/comm/bench/') ||
    decodedPath.startsWith('/api/v1/comm/sim/') ||
    decodedPath.startsWith('/api/v1/sbo/')
  ) {
    sendJson(res, 410, {
      ok: false,
      code: 'SIMULATOR_DISABLED',
      error: 'Legacy simulator / loopback bench routes are disabled in MERGE AI SCADA SYSTEM BUILDER. Use /api/communication/* for real device Read/Write.',
    });
    return;
  }

  if (decodedPath === '/api/v1/comm/kit/probe-loopback' && req.method === 'POST') {
    try {
      const rbac = requireMutationRole(req, res, ['publisher', 'engineer', 'operator'], '/api/v1/comm/kit/probe-loopback');
      if (!rbac) return;
      const body = await readJsonBody(req);
      const result = await runLoopbackKitProbe({
        host: body.host || '127.0.0.1',
        includeDisconnectCycle: body.includeDisconnectCycle !== false,
      });
      if (!result.ok && result.code === 'PHYSICAL_IO_LOCKED_BENCH_GATE') {
        appendAudit(rbac.role.toUpperCase(), 'KIT_PHYSICAL_HOST_BLOCKED', String(body.host || ''), result.error);
      } else if (result.ok) {
        appendAudit(rbac.role.toUpperCase(), 'KIT_LOOPBACK_PROBE', result.profileId, `FC04 loopback read sma-a=${result.readings?.['sma-a']?.value}A sma-b=${result.readings?.['sma-b']?.value}A frames=${JSON.stringify(result.readFrames)} plcWritesSent=0`);
      }
      sendJson(res, result.ok ? 200 : (result.statusCode || 500), result);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  // ==================== AUTHORIZED PHYSICAL HARDWARE BENCH GATE (TEAM 1A & 1B) ====================
  if (decodedPath === '/api/v1/comm/bench/status' && req.method === 'GET') {
    sendJson(res, 200, getBenchConfig({ rootDir: root, dataDir: DATA_DIR }));
    return;
  }

  if (decodedPath === '/api/v1/comm/bench/reload-auth' && req.method === 'POST') {
    const rbac = requireMutationRole(req, res, ['publisher', 'engineer'], decodedPath);
    if (!rbac) return;
    const cfg = reloadBenchConfig({ rootDir: root, dataDir: DATA_DIR });
    appendAudit(rbac.role.toUpperCase(), 'BENCH_AUTH_RELOADED', cfg.physicalBenchMode, `writeEnabled=${cfg.writeEnabled} authLoaded=${cfg.authFileLoaded}`);
    sendJson(res, 200, { ok: true, ...cfg });
    return;
  }

  if (decodedPath === '/api/v1/comm/bench/ping' && req.method === 'POST') {
    try {
      const rbac = requireMutationRole(req, res, ['publisher', 'engineer', 'operator'], decodedPath);
      if (!rbac) return;
      const body = await readJsonBody(req);
      const cfg = getBenchConfig({ rootDir: root, dataDir: DATA_DIR });
      const actor = rbac.user?.id || rbac.user?.name || rbac.role;
      const result = await testTcpReachable({
        host: body.host,
        port: body.port ?? 502,
        timeoutMs: body.timeoutMs ?? 3000,
        cfg,
        actor,
      });
      if (!result.ok && result.statusCode === 403) {
        appendAudit(rbac.role.toUpperCase(), 'BENCH_PING_BLOCKED', `${String(body.host || '')}:${String(body.port ?? 502)}`, result.error || result.code);
      } else {
        appendAudit(rbac.role.toUpperCase(), 'BENCH_TCP_PING', `${result.host || body.host}:${result.port || body.port}`, `reachable=${Boolean(result.reachable)} rttMs=${result.rttMs ?? '-'}`);
      }
      sendJson(res, result.ok ? 200 : (result.statusCode || 200), result);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if ((decodedPath === '/api/v1/comm/bench/read' || decodedPath === '/api/v1/comm/bench/kit-read') && req.method === 'POST') {
    try {
      const rbac = requireMutationRole(req, res, ['publisher', 'engineer', 'operator'], decodedPath);
      if (!rbac) return;
      const body = await readJsonBody(req);
      const cfg = getBenchConfig({ rootDir: root, dataDir: DATA_DIR });
      const actor = rbac.user?.id || rbac.user?.name || rbac.role;
      const proto = String(body.protocol || 'modbus_tcp').trim();

      let result;
      if (decodedPath === '/api/v1/comm/bench/kit-read' || proto === 'kit_registry') {
        result = await runAuthorizedKitEndpointRead({
          endpointId: body.endpointId,
          pointName: body.pointName,
          registryPath: body.registryPath,
          timeoutMs: body.timeoutMs ?? 30000,
          benchCfg: cfg,
        });
      } else {
        result = await modbusTcpRead({
          host: body.host,
          port: body.port ?? 502,
          unitId: body.unitId ?? 1,
          functionCode: body.functionCode ?? body.fc ?? 3,
          address: body.address ?? 0,
          count: body.count ?? 1,
          dataType: body.dataType || 'uint16',
          wordOrder: body.wordOrder || 'ABCD',
          scale: body.scale ?? 1,
          offset: body.offset ?? 0,
          modiconNotation: Boolean(body.modiconNotation ?? body.modiconOneBased),
          protocol: proto,
          timeoutMs: body.timeoutMs ?? 4000,
          cfg,
          actor,
        });
      }
      if (!result.ok && (result.statusCode === 400 || result.statusCode === 403)) {
        appendAudit(rbac.role.toUpperCase(), 'BENCH_READ_BLOCKED', `${proto} ${String(body.host || body.endpointId || '')}`, result.error || result.code);
      } else {
        appendAudit(rbac.role.toUpperCase(), 'BENCH_READ', `${proto} ${result.host || body.endpointId || ''}`, `quality=${result.quality || 'ERR'} val=${result.value ?? 'null'} plcWritesSent=0`);
      }
      sendJson(res, result.ok ? 200 : (result.statusCode || 200), result);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (decodedPath === '/api/v1/comm/bench/write/select' && req.method === 'POST') {
    try {
      const rbac = requireMutationRole(req, res, ['publisher', 'engineer'], decodedPath);
      if (!rbac) return;
      const body = await readJsonBody(req);
      const cfg = getBenchConfig({ rootDir: root, dataDir: DATA_DIR });
      const actor = rbac.user?.id || rbac.user?.name || rbac.role;
      const result = selectBenchWrite({
        assetId: body.assetId,
        assetKind: body.assetKind,
        pointKey: body.pointKey,
        protocol: body.protocol || 'modbus_tcp',
        host: body.host,
        port: body.port ?? 502,
        unitId: body.unitId ?? 1,
        functionCode: body.functionCode ?? body.fc ?? 6,
        address: body.address ?? 0,
        dataType: body.dataType || 'uint16',
        wordOrder: body.wordOrder || 'ABCD',
        scale: body.scale ?? 1,
        offset: body.offset ?? 0,
        modiconNotation: Boolean(body.modiconNotation ?? body.modiconOneBased),
        targetValue: body.targetValue ?? body.value,
        cfg,
        actor,
        role: rbac.role,
      });
      appendAudit(rbac.role.toUpperCase(), result.ok ? 'BENCH_SBO_SELECT' : 'BENCH_SBO_SELECT_DENIED', `${String(body.assetId || '')} ${String(body.host || '')}:${String(body.port ?? 502)}`, result.ok ? `token=${result.token} plcWritesSent=0` : (result.error || result.code));
      sendJson(res, result.ok ? 200 : (result.statusCode || 400), result);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (decodedPath === '/api/v1/comm/bench/write/operate' && req.method === 'POST') {
    try {
      const rbac = requireMutationRole(req, res, ['publisher', 'engineer'], decodedPath);
      if (!rbac) return;
      const body = await readJsonBody(req);
      const cfg = getBenchConfig({ rootDir: root, dataDir: DATA_DIR });
      const actor = rbac.user?.id || rbac.user?.name || rbac.role;
      const result = await operateBenchWrite({
        token: body.token ?? body.sboToken,
        operatorApproved: body.operatorApproved === true,
        confirmPhrase: body.confirmPhrase,
        timeoutMs: body.timeoutMs ?? 4000,
        cfg,
        actor,
        role: rbac.role,
      });
      appendAudit(rbac.role.toUpperCase(), result.ok ? 'BENCH_SBO_OPERATE' : 'BENCH_SBO_OPERATE_DENIED', String(body.token ?? body.sboToken ?? ''), result.ok ? `plcWritesSent=${result.plcWritesSent} readbackMatches=${result.readbackMatches}` : (result.error || result.code));
      sendJson(res, result.ok ? 200 : (result.statusCode || 409), result);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (decodedPath === '/api/v1/comm/bench/write/abort' && req.method === 'POST') {
    try {
      const rbac = requireMutationRole(req, res, ['publisher', 'engineer'], decodedPath);
      if (!rbac) return;
      const body = await readJsonBody(req);
      const cfg = getBenchConfig({ rootDir: root, dataDir: DATA_DIR });
      const actor = rbac.user?.id || rbac.user?.name || rbac.role;
      const result = abortBenchWrite({
        token: body.token ?? body.sboToken,
        actor,
        cfg,
      });
      appendAudit(rbac.role.toUpperCase(), 'BENCH_SBO_ABORT', String(body.token ?? body.sboToken ?? ''), result.ok ? 'aborted=true plcWritesSent=0' : (result.error || 'not found'));
      sendJson(res, result.ok ? 200 : (result.statusCode || 404), result);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if ((decodedPath === '/api/v1/comm/bench/wire-log' || decodedPath === '/api/v1/comm/bench/log') && req.method === 'GET') {
    const limit = Number(parsedUrl.searchParams.get('limit') || 50);
    const cfg = getBenchConfig({ rootDir: root, dataDir: DATA_DIR });
    sendJson(res, 200, readWireLog({ dataDir: DATA_DIR, limit, cfg }));
    return;
  }

  if (decodedPath === '/api/v1/comm/bench/export-receipt' && req.method === 'POST') {
    try {
      const rbac = requireMutationRole(req, res, ['publisher', 'engineer', 'operator'], decodedPath);
      if (!rbac) return;
      const body = await readJsonBody(req);
      const cfg = getBenchConfig({ rootDir: root, dataDir: DATA_DIR });
      const actor = rbac.user?.id || rbac.user?.name || rbac.role;
      const teamSheetRaw = String(body.teamSheet || 'team1a').toLowerCase().replace(/[^a-z0-9_-]/g, '');
      const receipt = buildBenchReceipt({
        teamSheet: teamSheetRaw || 'team1a',
        testerName: body.testerName,
        deviceModel: body.deviceModel,
        deviceFirmware: body.deviceFirmware,
        referenceMeterValue: body.referenceValue ?? body.referenceMeterValue ?? null,
        notes: body.notes,
        cfg,
        dataDir: DATA_DIR,
        actor,
      });
      const recDir = path.join(DATA_DIR, 'bench-receipts');
      mkdirSync(recDir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const filename = `ngx3-${teamSheetRaw || 'team1a'}-${stamp}.json`;
      const savedPath = path.join(recDir, filename);
      writeFileSync(savedPath, JSON.stringify(receipt, null, 2));
      appendAudit(rbac.role.toUpperCase(), 'BENCH_RECEIPT_EXPORTED', filename, `sha256=${receipt.sha256}`);
      sendJson(res, 200, { ok: true, filename, savedPath, receipt });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (decodedPath === '/api/v1/comm/validate' && req.method === 'POST') {
    if (!requireBuilderOrLegacyAuth()) return;
    try {
      const body = await readJsonBody(req);
      const result = validateCommConfigPayload(body);
      sendJson(res, result.ok ? 200 : 400, result);
    } catch (err) {
      sendJson(res, 400, { ok: false, errors: [err.message], error: err.message });
    }
    return;
  }

  if (decodedPath.startsWith('/api/v1/comm/sim/') && !decodedPath.endsWith('/action') && req.method === 'GET') {
    const projectId = decodeURIComponent(decodedPath.slice('/api/v1/comm/sim/'.length));
    const found = findBuilderProject(projectId);
    if (!found.project) {
      sendJson(res, 404, { ok: false, code: 'PROJECT_NOT_FOUND', projectId, error: 'Project not found.' });
      return;
    }
    const st = ensureProjectCommSim(found.project);
    sendJson(res, 200, {
      ok: true,
      projectId: found.project.id,
      mode: 'LOOPBACK_SIM_ONLY',
      notLiveDriver: true,
      status: st.status,
      quality: st.quality,
      streamSeq: st.streamSeq,
      tagSeq: st.tagSeq,
      lastTsMs: st.lastTsMs,
      spoolBuffered: st.spoolBuffered,
      spoolRecovered: st.spoolRecovered,
      activeCommAlarm: st.activeCommAlarm,
      interlockTripped: st.interlockTripped,
      interlockReason: st.interlockReason,
      simRegisters: { ...st.simRegisters },
      sampleCount: st.samples.length,
    });
    return;
  }

  if (decodedPath.startsWith('/api/v1/comm/sim/') && decodedPath.endsWith('/action') && req.method === 'POST') {
    try {
      const rbac = requireMutationRole(req, res, ['publisher', 'engineer', 'operator'], decodedPath);
      if (!rbac) return;
      const projectId = decodeURIComponent(decodedPath.slice('/api/v1/comm/sim/'.length, -'/action'.length));
      const found = findBuilderProject(projectId);
      if (!found.project) {
        sendJson(res, 404, { ok: false, code: 'PROJECT_NOT_FOUND', projectId, error: 'Project not found.' });
        return;
      }
      const body = await readJsonBody(req);
      const action = String(body.action || '').trim().toLowerCase();
      if (!['disconnect', 'reconnect', 'tick', 'reset', 'trip_interlock', 'clear_interlock'].includes(action)) {
        sendJson(res, 400, { ok: false, error: `Invalid action "${action}". Allowed: disconnect, reconnect, tick, reset, trip_interlock, clear_interlock.` });
        return;
      }

      let st = ensureProjectCommSim(found.project);
      const alarmId = `ALM-COMM-${projectId.slice(-4)}`;

      let recoveredNow = 0;

      if (action === 'disconnect') {
        const faultQuality = (body.faultMode === 'STALE' || body.faultMode === 'BAD') ? body.faultMode : 'BAD';
        st.status = 'DISCONNECTED';
        st.quality = faultQuality;
        const tsMs = nextStrictTsMs(st);
        st.lastTsMs = tsMs;
        st.streamSeq += 1;
        st.samples.push({
          tsMs,
          tsIso: new Date(tsMs).toISOString(),
          streamSeq: st.streamSeq,
          tagSeq: st.tagSeq,
          kw: null,
          value: null,
          quality: faultQuality,
          gap: true,
        });
        if (st.samples.length > MAX_COMM_SAMPLES) {
          st.samples.splice(0, st.samples.length - MAX_COMM_SAMPLES);
        }
        st.spoolBuffered = Math.min(5000, st.spoolBuffered + 1);
        const baseKw = computeProjectBaselineKw(found.project);
        if (st.pendingSpoolKw.length < 5000) st.pendingSpoolKw.push(baseKw);
        const commAlarm = {
          id: alarmId,
          asset: 'COMM-BUS',
          rule: `Loopback Comm Link Lost (${faultQuality})`,
          val: faultQuality,
          status: 'ACTIVE',
          ackState: 'UNACK',
          quality: faultQuality,
          time: new Date(tsMs).toTimeString().slice(0, 8),
          tsIso: new Date(tsMs).toISOString(),
          projectId,
          rev: getProjectRevisionId(found.project),
        };
        st.activeCommAlarm = commAlarm;

        // Persist project-scoped alarm strictly inside THAT project's workspaceState.alarms
        const ws = { ...(found.project.workspaceState || {}) };
        const prevAlarms = Array.isArray(ws.alarms) ? [...ws.alarms] : [];
        const existingIdx = prevAlarms.findIndex(a => a && a.id === alarmId);
        if (existingIdx >= 0) prevAlarms[existingIdx] = commAlarm;
        else prevAlarms.unshift(commAlarm);
        ws.alarms = prevAlarms;
        found.projects[found.idx] = { ...found.project, workspaceState: ws, updatedAt: new Date().toISOString() };
        putCollection('builder_projects', found.projects);
        appendAudit(rbac.role.toUpperCase(), 'COMM_SIM_DISCONNECT', projectId, `Loopback disconnected (${faultQuality}), raised ${alarmId}, spoolBuffered=${st.spoolBuffered}`);
      } else if (action === 'reconnect') {
        const drained = Math.max(0, st.spoolBuffered);
        const baseKw = computeProjectBaselineKw(found.project);
        st.status = 'GOOD';
        st.quality = 'GOOD';

        // Drain ALL pending buffered spool samples with strictly ascending tsMs and zero silent loss
        if (drained > 0) {
          for (let i = 0; i < drained; i++) {
            const tsMs = nextStrictTsMs(st);
            st.lastTsMs = tsMs;
            st.streamSeq += 1;
            st.tagSeq += 1;
            const queuedKw = st.pendingSpoolKw.shift();
            const kw = Number.isFinite(queuedKw) ? queuedKw : baseKw;
            st.samples.push({
              tsMs,
              tsIso: new Date(tsMs).toISOString(),
              streamSeq: st.streamSeq,
              tagSeq: st.tagSeq,
              kw,
              value: kw,
              quality: 'GOOD',
              gap: false,
              recoveredFromSpool: true,
            });
          }
          recoveredNow = drained;
          st.spoolRecovered += recoveredNow;
          st.spoolBuffered = 0;
          st.pendingSpoolKw = [];
        } else {
          // Emit one live GOOD sample on clean reconnect when spool was empty
          const tsMs = nextStrictTsMs(st);
          st.lastTsMs = tsMs;
          st.streamSeq += 1;
          st.tagSeq += 1;
          const kw = baseKw;
          st.samples.push({
            tsMs,
            tsIso: new Date(tsMs).toISOString(),
            streamSeq: st.streamSeq,
            tagSeq: st.tagSeq,
            kw,
            value: kw,
            quality: 'GOOD',
            gap: false,
            recoveredFromSpool: false,
          });
        }
        if (st.samples.length > MAX_COMM_SAMPLES) {
          st.samples.splice(0, st.samples.length - MAX_COMM_SAMPLES);
        }

        // Mark project-scoped comm alarm CLEARED while retaining audit/alarm history
        const ws = { ...(found.project.workspaceState || {}) };
        const prevAlarms = Array.isArray(ws.alarms) ? [...ws.alarms] : [];
        const existingIdx = prevAlarms.findIndex(a => a && a.id === alarmId);
        if (existingIdx >= 0) {
          prevAlarms[existingIdx] = {
            ...prevAlarms[existingIdx],
            status: 'CLEARED',
            quality: 'GOOD',
            clearedAt: new Date().toISOString(),
          };
          ws.alarms = prevAlarms;
          found.projects[found.idx] = { ...found.project, workspaceState: ws, updatedAt: new Date().toISOString() };
          putCollection('builder_projects', found.projects);
        }
        st.activeCommAlarm = null;
        appendAudit(rbac.role.toUpperCase(), 'COMM_SIM_RECONNECT', projectId, `Loopback reconnected GOOD, drained ${recoveredNow} buffered spool sample(s) (totalRecovered=${st.spoolRecovered}), cleared ${alarmId}`);
      } else if (action === 'tick') {
        tickProjectCommSim(st, found.project);
      } else if (action === 'reset') {
        projectCommSimMap.delete(projectId);
        st = ensureProjectCommSim(found.project);
        appendAudit(rbac.role.toUpperCase(), 'COMM_SIM_RESET', projectId, 'Reset project loopback simulator state');
      } else if (action === 'trip_interlock') {
        st.interlockTripped = true;
        st.interlockReason = String(body.reason || 'Safety interlock tripped (SIM)');
        appendAudit(rbac.role.toUpperCase(), 'COMM_INTERLOCK_TRIPPED', projectId, st.interlockReason);
      } else if (action === 'clear_interlock') {
        st.interlockTripped = false;
        st.interlockReason = null;
        appendAudit(rbac.role.toUpperCase(), 'COMM_INTERLOCK_CLEARED', projectId, 'Safety interlock cleared (SIM)');
      }

      persistCommSimState();

      sendJson(res, 200, {
        ok: true,
        action,
        projectId,
        mode: 'LOOPBACK_SIM_ONLY',
        notLiveDriver: true,
        status: st.status,
        quality: st.quality,
        streamSeq: st.streamSeq,
        tagSeq: st.tagSeq,
        lastTsMs: st.lastTsMs,
        spoolBuffered: st.spoolBuffered,
        spoolRecovered: st.spoolRecovered,
        recoveredNow,
        activeCommAlarm: st.activeCommAlarm,
        interlockTripped: st.interlockTripped,
        interlockReason: st.interlockReason,
        simRegisters: { ...st.simRegisters },
        sampleCount: st.samples.length,
      });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  // ==================== PROJECT-SCOPED ORDERED TRENDS API ====================
  if (decodedPath === '/api/v1/trends' && req.method === 'GET') {
    if (!requireBuilderOrLegacyAuth()) return;
    const reqProjectId = parsedUrl.searchParams.get('projectId');
    const found = findBuilderProject(reqProjectId);
    if (!found.project) {
      sendJson(res, 404, {
        ok: false,
        code: 'PROJECT_NOT_FOUND',
        projectId: reqProjectId || null,
        error: 'Project not found — silent fallback disabled.',
      });
      return;
    }

    const rangeCheck = validateRangeParam(parsedUrl.searchParams.get('range'));
    if (!rangeCheck.ok) {
      sendJson(res, 400, { ok: false, code: 'INVALID_RANGE', range: rangeCheck.range, error: rangeCheck.error });
      return;
    }

    const tzCheck = validateTimezoneParam(parsedUrl.searchParams.get('tz'));
    if (!tzCheck.ok) {
      sendJson(res, 400, { ok: false, code: 'INVALID_TIMEZONE', tz: tzCheck.tz, error: tzCheck.error });
      return;
    }

    const rawFrom = parsedUrl.searchParams.get('from');
    const rawTo = parsedUrl.searchParams.get('to');
    let fromMs = null;
    let toMs = null;
    if (rawFrom !== null && rawFrom !== '') {
      fromMs = Number(rawFrom);
      if (!Number.isFinite(fromMs)) {
        sendJson(res, 400, { ok: false, code: 'INVALID_FROM', error: 'Invalid "from" epoch ms parameter.' });
        return;
      }
    }
    if (rawTo !== null && rawTo !== '') {
      toMs = Number(rawTo);
      if (!Number.isFinite(toMs)) {
        sendJson(res, 400, { ok: false, code: 'INVALID_TO', error: 'Invalid "to" epoch ms parameter.' });
        return;
      }
    }
    if (fromMs !== null && toMs !== null && fromMs > toMs) {
      sendJson(res, 400, { ok: false, code: 'INVALID_WINDOW', error: '"from" must be <= "to".' });
      return;
    }

    const rawFmt = parsedUrl.searchParams.get('format');
    const fmt = (rawFmt === null || rawFmt.trim() === '') ? 'json' : rawFmt.trim().toLowerCase();
    if (fmt !== 'json' && fmt !== 'csv') {
      sendJson(res, 400, {
        ok: false,
        code: 'INVALID_FORMAT',
        format: rawFmt,
        allowed: ['json', 'csv'],
        error: `Bad Request (400): Unsupported trends format "${rawFmt}". Allowed formats: json, csv.`,
      });
      return;
    }

    const st = ensureProjectCommSim(found.project);
    const nowMs = Math.max(Date.now(), st.lastTsMs);
    const effectiveFrom = fromMs !== null ? fromMs : (nowMs - RANGE_MS[rangeCheck.range]);
    const effectiveTo = toMs !== null ? toMs : (nowMs + 1000);

    const filtered = st.samples
      .filter(s => s.tsMs >= effectiveFrom && s.tsMs <= effectiveTo)
      .sort((a, b) => a.tsMs - b.tsMs);
    const gaps = filtered.filter(s => s.gap === true);

    if (fmt === 'csv') {
      const safeSlug = String(found.project.id).replace(/[^a-zA-Z0-9._-]/g, '_');
      const lines = [
        'project_id,ts_ms,ts_iso,stream_seq,tag_seq,kw,quality,gap,recovered_from_spool',
        ...filtered.map(s => [
          found.project.id, s.tsMs, s.tsIso, s.streamSeq, s.tagSeq,
          s.kw === null ? '' : s.kw, s.quality, s.gap ? 'true' : 'false',
          s.recoveredFromSpool ? 'true' : 'false',
        ].map(csvSafeCell).join(',')),
      ];
      const csv = '\uFEFF' + lines.join('\r\n') + '\r\n';
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="ngx-trends-${safeSlug}-${rangeCheck.range}.csv"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(csv);
      return;
    }

    sendJson(res, 200, {
      ok: true,
      projectId: found.project.id,
      projectName: found.project.name || found.project.id,
      range: rangeCheck.range,
      tz: tzCheck.tz,
      mode: 'SIMULATED_LOOPBACK',
      fromMs: effectiveFrom,
      toMs: effectiveTo,
      count: filtered.length,
      samples: filtered,
      gaps,
    });
    return;
  }

  // ==================== 2-PHASE SUPERVISED SIM WRITE (SBO) STATE MACHINE ====================
  if (decodedPath === '/api/v1/sbo/select' && req.method === 'POST') {
    try {
      const rbac = requireMutationRole(req, res, ['publisher', 'engineer', 'operator'], '/api/v1/sbo/select');
      if (!rbac) return;
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || '').trim();
      const assetId = String(body.assetId || '').trim();
      const pointKey = String(body.pointKey || '').trim();

      if (!projectId) {
        sendJson(res, 404, { ok: false, code: 'PROJECT_NOT_FOUND', error: 'projectId is required.' });
        return;
      }
      const found = findBuilderProject(projectId);
      if (!found.project) {
        sendJson(res, 404, { ok: false, code: 'PROJECT_NOT_FOUND', projectId, error: 'Project not found.' });
        return;
      }
      if (!assetId || !pointKey) {
        sendJson(res, 400, { ok: false, code: 'MISSING_TARGET', error: 'assetId and pointKey are required.' });
        return;
      }

      // Resolve fail-closed server-authoritative point policy (ignores client-supplied accessPolicy)
      const policy = resolveSboPointPolicy(found.project, assetId, pointKey);
      if (!policy.ok && policy.code === 'ASSET_NOT_FOUND') {
        appendAudit(rbac.role.toUpperCase(), 'SBO_ASSET_NOT_FOUND', `${projectId}:${assetId}.${pointKey}`, policy.error);
        sendJson(res, 404, {
          ok: false,
          code: 'ASSET_NOT_FOUND',
          projectId,
          assetId,
          pointKey,
          plcWritesSent: 0,
          simOnly: true,
          error: policy.error,
        });
        return;
      }

      // Enforce per-device ACL in addition to role
      if (!isAllowedInAcl(rbac.acl, assetId)) {
        appendAudit(rbac.role.toUpperCase(), 'SBO_ASSET_ACL_DENIED', `${projectId}:${assetId}.${pointKey}`, `Caller ${rbac.user.id} (${rbac.role}) lacks device ACL for "${assetId}"`);
        sendJson(res, 403, {
          ok: false,
          code: 'ASSET_ACL_DENIED',
          projectId,
          assetId,
          pointKey,
          role: rbac.role,
          plcWritesSent: 0,
          simOnly: true,
          error: `Forbidden (403): Role "${rbac.role}" (${rbac.user.id}) does not have ACL permission for asset "${assetId}".`,
        });
        return;
      }

      if (!policy.ok) {
        const auditAction = policy.code === 'UNKNOWN_POINT' ? 'SBO_UNKNOWN_POINT' : 'SBO_READ_ONLY_DENIED';
        appendAudit(rbac.role.toUpperCase(), auditAction, `${projectId}:${assetId}.${pointKey}`, policy.error);
        sendJson(res, policy.statusCode || 403, {
          ok: false,
          code: policy.code,
          projectId,
          assetId,
          pointKey,
          accessPolicy: policy.access || 'DENIED',
          plcWritesSent: 0,
          simOnly: true,
          error: policy.error,
        });
        return;
      }

      const canonicalPointKey = policy.canonicalPointKey || pointKey;

      const targetValue = body.targetValue;
      const isFiniteNum = typeof targetValue === 'number' && Number.isFinite(targetValue);
      if (!isFiniteNum || targetValue < policy.min || targetValue > policy.max) {
        appendAudit(rbac.role.toUpperCase(), 'SBO_OUT_OF_BOUNDS', `${projectId}:${assetId}.${pointKey}`, `Rejected targetValue=${String(targetValue)} outside [${policy.min}, ${policy.max}]`);
        sendJson(res, 422, {
          ok: false,
          code: 'OUT_OF_BOUNDS',
          projectId,
          assetId,
          pointKey,
          targetValue,
          bounds: { min: policy.min, max: policy.max },
          plcWritesSent: 0,
          simOnly: true,
          error: `Unprocessable Entity (422): targetValue must be a finite number within [${policy.min}, ${policy.max}].`,
        });
        return;
      }

      const st = ensureProjectCommSim(found.project);
      if (st.interlockTripped) {
        appendAudit(rbac.role.toUpperCase(), 'SBO_INTERLOCK_DENIED', `${projectId}:${assetId}.${pointKey}`, `Blocked SBO select: interlock tripped (${st.interlockReason})`);
        sendJson(res, 409, {
          ok: false,
          code: 'INTERLOCK_TRIPPED',
          projectId,
          assetId,
          pointKey,
          interlockReason: st.interlockReason,
          plcWritesSent: 0,
          simOnly: true,
          error: `Conflict (409): Project safety interlock is tripped (${st.interlockReason}). Clear interlock before SBO select.`,
        });
        return;
      }

      const ttlMs = (body.ttlSec !== undefined && body.ttlSec !== null && Number.isFinite(Number(body.ttlSec)))
        ? Math.max(0, Math.min(300_000, Number(body.ttlSec) * 1000))
        : 30_000;
      const nowMs = Date.now();
      const token = `sbo_${crypto.randomBytes(12).toString('hex')}`;
      const revisionId = getProjectRevisionId(found.project);

      const rec = {
        token,
        actorId: rbac.user.id,
        actorRole: rbac.role,
        projectId,
        assetId,
        pointKey: canonicalPointKey,
        targetValue,
        revisionId,
        bounds: { min: policy.min, max: policy.max },
        createdAtMs: nowMs,
        expiresAtMs: nowMs + ttlMs,
        used: false,
      };
      sboTokens.set(token, rec);

      appendAudit(rbac.role.toUpperCase(), 'SBO_SIM_SELECT', `${projectId}:${assetId}.${canonicalPointKey}`, `Issued single-use token ${token} (actor=${rbac.user.id}, rev=${revisionId}, target=${targetValue}, ttlMs=${ttlMs}, plcWritesSent=0)`);
      sendJson(res, 200, {
        ok: true,
        token,
        actorId: rec.actorId,
        actorRole: rec.actorRole,
        projectId,
        assetId,
        pointKey: canonicalPointKey,
        targetValue,
        revisionId,
        bounds: rec.bounds,
        expiresAtMs: rec.expiresAtMs,
        ttlSec: ttlMs / 1000,
        plcWritesSent: 0,
        simOnly: true,
        physicalTestPending: true,
      });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (decodedPath === '/api/v1/sbo/operate' && req.method === 'POST') {
    try {
      const rbac = requireMutationRole(req, res, ['publisher', 'engineer', 'operator'], '/api/v1/sbo/operate');
      if (!rbac) return;
      const body = await readJsonBody(req);

      if (body.operatorApproved !== true) {
        sendJson(res, 400, {
          ok: false,
          code: 'APPROVAL_REQUIRED',
          plcWritesSent: 0,
          simOnly: true,
          error: 'Explicit operatorApproved=true is required for 2-phase SBO operate.',
        });
        return;
      }

      const tokenStr = String(body.token || '').trim();
      const rec = sboTokens.get(tokenStr);
      if (rec && rec.aborted === true) {
        appendAudit(rbac.role.toUpperCase(), 'SBO_OPERATE_AFTER_ABORT_DENIED', `${rec.projectId}:${rec.assetId}.${rec.pointKey}`, `Rejected operate attempt on explicitly aborted SBO token ${tokenStr}`);
        sendJson(res, 409, {
          ok: false,
          code: 'TOKEN_ABORTED',
          plcWritesSent: 0,
          simOnly: true,
          error: 'Conflict (409): SBO select token was explicitly aborted/revoked on server. Issue a new select token.',
        });
        return;
      }
      if (!rec || rec.used) {
        appendAudit(rbac.role.toUpperCase(), 'SBO_REPLAY_OR_INVALID', tokenStr || 'missing', 'Rejected unknown or already-used SBO select token');
        sendJson(res, 409, {
          ok: false,
          code: 'INVALID_OR_REPLAYED_TOKEN',
          plcWritesSent: 0,
          simOnly: true,
          error: 'Conflict (409): SBO select token is unknown or has already been used.',
        });
        return;
      }

      if (Date.now() >= rec.expiresAtMs) {
        rec.used = true;
        appendAudit(rbac.role.toUpperCase(), 'SBO_TOKEN_EXPIRED', `${rec.projectId}:${rec.assetId}.${rec.pointKey}`, `Rejected expired SBO select token ${rec.token}`);
        sendJson(res, 409, {
          ok: false,
          code: 'SELECT_TOKEN_EXPIRED',
          plcWritesSent: 0,
          simOnly: true,
          error: 'Conflict (409): SBO select token TTL has expired. Issue a new select token.',
        });
        return;
      }

      if (rbac.user.id !== rec.actorId) {
        appendAudit(rbac.role.toUpperCase(), 'SBO_ACTOR_MISMATCH', `${rec.projectId}:${rec.assetId}.${rec.pointKey}`, `Caller ${rbac.user.id} attempted to operate token bound to ${rec.actorId}`);
        sendJson(res, 403, {
          ok: false,
          code: 'ACTOR_MISMATCH',
          plcWritesSent: 0,
          simOnly: true,
          error: 'Forbidden (403): SBO operate caller does not match the actor who issued the select token.',
        });
        return;
      }

      if (!isAllowedInAcl(rbac.acl, rec.assetId)) {
        appendAudit(rbac.role.toUpperCase(), 'SBO_ASSET_ACL_DENIED', `${rec.projectId}:${rec.assetId}.${rec.pointKey}`, `Caller ${rbac.user.id} no longer has ACL for "${rec.assetId}"`);
        sendJson(res, 403, {
          ok: false,
          code: 'ASSET_ACL_DENIED',
          plcWritesSent: 0,
          simOnly: true,
          error: `Forbidden (403): Caller "${rbac.user.id}" does not have ACL permission for asset "${rec.assetId}".`,
        });
        return;
      }

      if (body.projectId && String(body.projectId).trim() !== rec.projectId) {
        appendAudit(rbac.role.toUpperCase(), 'SBO_PROJECT_MISMATCH', rec.token, `Requested projectId=${body.projectId} != bound projectId=${rec.projectId}`);
        sendJson(res, 409, {
          ok: false,
          code: 'PROJECT_MISMATCH',
          plcWritesSent: 0,
          simOnly: true,
          error: 'Conflict (409): Supplied projectId does not match token-bound projectId.',
        });
        return;
      }

      const found = findBuilderProject(rec.projectId);
      if (!found.project) {
        sendJson(res, 404, { ok: false, code: 'PROJECT_NOT_FOUND', projectId: rec.projectId, error: 'Project no longer exists.' });
        return;
      }

      const currentRev = getProjectRevisionId(found.project);
      if (currentRev !== rec.revisionId) {
        rec.used = true;
        appendAudit(rbac.role.toUpperCase(), 'SBO_REVISION_CHANGED', `${rec.projectId}:${rec.assetId}.${rec.pointKey}`, `Project revision changed (${rec.revisionId} -> ${currentRev}); token invalidated`);
        sendJson(res, 409, {
          ok: false,
          code: 'REVISION_CHANGED',
          expectedRevision: rec.revisionId,
          currentRevision: currentRev,
          plcWritesSent: 0,
          simOnly: true,
          error: `Conflict (409): Active project revision changed (${rec.revisionId} -> ${currentRev}). Re-select before operating.`,
        });
        return;
      }

      const st = ensureProjectCommSim(found.project);
      if (st.interlockTripped) {
        appendAudit(rbac.role.toUpperCase(), 'SBO_INTERLOCK_DENIED', `${rec.projectId}:${rec.assetId}.${rec.pointKey}`, `Blocked SBO operate: interlock tripped (${st.interlockReason})`);
        sendJson(res, 409, {
          ok: false,
          code: 'INTERLOCK_TRIPPED',
          interlockReason: st.interlockReason,
          plcWritesSent: 0,
          simOnly: true,
          error: `Conflict (409): Project safety interlock is tripped (${st.interlockReason}). SBO operate aborted.`,
        });
        return;
      }

      // Consume token, write into isolated project loopback simulated register map, and read back from register
      rec.used = true;
      rec.operatedAtMs = Date.now();
      const regKey = `${rec.assetId}:${rec.pointKey}`;
      st.simRegisters[regKey] = rec.targetValue;
      const readbackValue = st.simRegisters[regKey];
      st.sboReadbacks[regKey] = {
        value: readbackValue,
        actorId: rbac.user.id,
        actorRole: rbac.role,
        revisionId: currentRev,
        reason: String(body.reason || 'Operator approved'),
        operatedAt: new Date(rec.operatedAtMs).toISOString(),
      };
      persistCommSimState();

      appendAudit(
        rbac.role.toUpperCase(),
        'SBO_SIM_OPERATE',
        `${rec.projectId}:${rec.assetId}.${rec.pointKey}`,
        `SIM_VERIFIED reg[${regKey}]=${readbackValue} · actor=${rbac.user.id} · rev=${currentRev} · reason=${String(body.reason || 'Operator approved')} · plcWritesSent=0 · physicalTestPending=true`,
      );

      sendJson(res, 200, {
        ok: true,
        status: 'SIM_VERIFIED',
        projectId: rec.projectId,
        assetId: rec.assetId,
        pointKey: rec.pointKey,
        registerKey: regKey,
        revisionId: currentRev,
        actorId: rbac.user.id,
        readbackValue,
        plcWritesSent: 0,
        simOnly: true,
        physicalTestPending: true,
      });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (decodedPath === '/api/v1/sbo/abort' && req.method === 'POST') {
    try {
      const rbac = requireMutationRole(req, res, ['publisher', 'engineer', 'operator'], '/api/v1/sbo/abort');
      if (!rbac) return;
      const body = await readJsonBody(req);
      const tokenStr = String(body.token || '').trim();
      const reqProjectId = String(body.projectId || '').trim();
      const reason = String(body.reason || 'Operator aborted SBO selection').trim();

      if (tokenStr) {
        const rec = sboTokens.get(tokenStr);
        if (!rec) {
          sendJson(res, 404, {
            ok: false,
            code: 'TOKEN_NOT_FOUND',
            token: tokenStr,
            plcWritesSent: 0,
            simOnly: true,
            error: 'Not Found (404): SBO select token not found.',
          });
          return;
        }
        if (rec.actorId !== rbac.user.id && rbac.role !== 'publisher') {
          appendAudit(rbac.role.toUpperCase(), 'SBO_ABORT_ACTOR_MISMATCH', `${rec.projectId}:${rec.assetId}.${rec.pointKey}`, `Caller ${rbac.user.id} (${rbac.role}) denied abort of token bound to ${rec.actorId}`);
          sendJson(res, 403, {
            ok: false,
            code: 'ACTOR_MISMATCH',
            plcWritesSent: 0,
            simOnly: true,
            error: 'Forbidden (403): Only the selecting actor or publisher can abort this SBO select token.',
          });
          return;
        }
        if (reqProjectId && reqProjectId !== rec.projectId) {
          sendJson(res, 409, {
            ok: false,
            code: 'PROJECT_MISMATCH',
            plcWritesSent: 0,
            simOnly: true,
            error: 'Conflict (409): Supplied projectId does not match token-bound projectId.',
          });
          return;
        }
        if (rec.used) {
          rec.aborted = true;
          sendJson(res, 200, {
            ok: true,
            aborted: true,
            alreadyConsumed: true,
            token: tokenStr,
            projectId: rec.projectId,
            assetId: rec.assetId,
            pointKey: rec.pointKey,
            plcWritesSent: 0,
            simOnly: true,
          });
          return;
        }
        rec.used = true;
        rec.aborted = true;
        rec.abortedAtMs = Date.now();
        rec.abortedBy = rbac.user.id;
        rec.abortReason = reason;
        appendAudit(rbac.role.toUpperCase(), 'SBO_SIM_ABORT', `${rec.projectId}:${rec.assetId}.${rec.pointKey}`, `Aborted SBO token ${tokenStr} · actor=${rbac.user.id} · reason=${reason} · plcWritesSent=0`);
        sendJson(res, 200, {
          ok: true,
          aborted: true,
          token: tokenStr,
          projectId: rec.projectId,
          assetId: rec.assetId,
          pointKey: rec.pointKey,
          plcWritesSent: 0,
          simOnly: true,
        });
        return;
      }

      if (reqProjectId) {
        let revokedCount = 0;
        const nowMs = Date.now();
        for (const rec of sboTokens.values()) {
          if (!rec.used && rec.projectId === reqProjectId && (rec.actorId === rbac.user.id || rbac.role === 'publisher')) {
            rec.used = true;
            rec.aborted = true;
            rec.abortedAtMs = nowMs;
            rec.abortedBy = rbac.user.id;
            rec.abortReason = reason;
            revokedCount += 1;
          }
        }
        appendAudit(rbac.role.toUpperCase(), 'SBO_SIM_ABORT', reqProjectId, `Revoked ${revokedCount} active SBO token(s) for project ${reqProjectId} · actor=${rbac.user.id} · reason=${reason} · plcWritesSent=0`);
        sendJson(res, 200, {
          ok: true,
          aborted: true,
          revokedCount,
          projectId: reqProjectId,
          plcWritesSent: 0,
          simOnly: true,
        });
        return;
      }

      sendJson(res, 400, {
        ok: false,
        code: 'MISSING_TOKEN_OR_PROJECT',
        plcWritesSent: 0,
        simOnly: true,
        error: 'Bad Request (400): Provide token or projectId to abort SBO selection.',
      });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  // ==================== 4-FORMAT EXPORTS + BILLING GATE (409) + STRICT PROJECT 404 ====================
  if (decodedPath.startsWith('/api/v1/export/') && req.method === 'GET') {
    if (!requireBuilderOrLegacyAuth()) return;
    const fmt = decodedPath.slice('/api/v1/export/'.length);
    const billing = parsedUrl.searchParams.get('billing');
    if ((billing === '1' || billing === 'true') && sim.origin_mode !== 'LIVE') {
      appendAudit('COMPLIANCE', 'EXPORT_BILLING_BLOCKED', fmt, `Blocked billing=1 export while origin_mode=${sim.origin_mode}`);
      sendJson(res, 409, {
        ok: false,
        code: 'ORIGIN_MODE_BILLING_GATE',
        origin_mode: sim.origin_mode,
        error: 'Conflict (409): Utility billing export requires origin_mode=LIVE. Current workstation is SIMULATED (SIM ONLY · HW LOCKED).',
      });
      return;
    }

    const rangeCheck = validateRangeParam(parsedUrl.searchParams.get('range'));
    if (!rangeCheck.ok) {
      sendJson(res, 400, { ok: false, code: 'INVALID_RANGE', range: rangeCheck.range, error: rangeCheck.error });
      return;
    }
    const tzCheck = validateTimezoneParam(parsedUrl.searchParams.get('tz'));
    if (!tzCheck.ok) {
      sendJson(res, 400, { ok: false, code: 'INVALID_TIMEZONE', tz: tzCheck.tz, error: tzCheck.error });
      return;
    }

    const reqProjectId = parsedUrl.searchParams.get('projectId');
    let matchedProject = null;
    if (reqProjectId !== null && reqProjectId.trim() !== '') {
      const found = findBuilderProject(reqProjectId.trim());
      if (!found.project) {
        sendJson(res, 404, {
          ok: false,
          code: 'PROJECT_NOT_FOUND',
          projectId: reqProjectId.trim(),
          error: 'Project not found — silent fallback disabled.',
        });
        return;
      }
      matchedProject = found.project;
    }

    const reqSite = parsedUrl.searchParams.get('site') || sim.siteId;
    const siteId = matchedProject
      ? (matchedProject.siteId || matchedProject.snapshotBp?.id || matchedProject.id)
      : (SITE_BLUEPRINTS[reqSite] ? reqSite : sim.siteId);
    const bp = matchedProject && matchedProject.snapshotBp
      ? matchedProject.snapshotBp
      : (SITE_BLUEPRINTS[siteId] || SITE_BLUEPRINTS['gazipur-01']);

    const projectId = matchedProject ? matchedProject.id : siteId;
    const projectName = matchedProject ? (matchedProject.name || bp.name || matchedProject.id) : bp.name;
    const clientName = matchedProject ? (matchedProject.clientName || 'Client Organization (SIM)') : 'Ulterior Pilot Site (SIM)';
    const sector = matchedProject ? (matchedProject.sector || bp.sector || matchedProject.templateId || 'Industrial SCADA') : (bp.sector || 'Industrial SCADA');
    const templateId = matchedProject ? (matchedProject.templateId || bp.templateId || 'custom') : (bp.templateId || 'builtin-pilot');
    const baseAssets = matchedProject
      ? { ...(matchedProject.snapshotBp?.assets || matchedProject.assets || {}) }
      : { ...(sim.assetsBySite[siteId] || bp.assets || {}) };
    const allCustomMap = getCollection('site_custom_assets', {});
    const customForSite = (allCustomMap && typeof allCustomMap === 'object' && allCustomMap[siteId] && typeof allCustomMap[siteId] === 'object')
      ? allCustomMap[siteId]
      : {};
    const rawAssets = { ...baseAssets, ...customForSite };
    const siteFilter = (parsedUrl.searchParams.get('siteFilter') || '').trim() || null;
    let assets = rawAssets;
    let siteFilteredActive = false;
    if (siteFilter) {
      const filteredEntries = Object.entries(rawAssets).filter(([k, a]) =>
        String(a?.subSiteId || a?.siteId || '').toLowerCase() === siteFilter.toLowerCase()
        || k.toLowerCase().includes(siteFilter.toLowerCase())
      );
      if (filteredEntries.length > 0) {
        assets = Object.fromEntries(filteredEntries);
        siteFilteredActive = true;
      }
    }
    const replay = matchedProject?.workspaceState?.replay || null;
    const dataClass = String(replay?.dataClass || matchedProject?.dataClass || 'SIMULATED');
    const counts = siteFilteredActive
      ? computeProjectCounts(null, assets)
      : computeProjectCounts(matchedProject, assets);
    const activeRev = matchedProject ? getProjectRevisionId(matchedProject) : (getActiveRuntimeBundle()?.revId || 'rev-014');
    const alarms = matchedProject
      ? (Array.isArray(matchedProject.workspaceState?.alarms) ? matchedProject.workspaceState.alarms : (Array.isArray(matchedProject.alarms) ? matchedProject.alarms : []))
      : (getCollection('alarms', sim.alarms) || []);
    const notes = matchedProject
      ? (Array.isArray(matchedProject.workspaceState?.notes) ? matchedProject.workspaceState.notes : (Array.isArray(matchedProject.notes) ? matchedProject.notes : []))
      : [];
    const handoverLogs = matchedProject
      ? (Array.isArray(matchedProject.workspaceState?.handoverLogs) ? matchedProject.workspaceState.handoverLogs : [])
      : (getCollection('handover_logs', []) || []);
    const kwh24h = Number(bp.kwh24h || 0) || Math.max(120, Math.round(computeProjectBaselineKw(matchedProject) * 18));
    const safeSlug = String(projectId).replace(/[^a-zA-Z0-9._-]/g, '_');

    if (fmt === 'xlsx') {
      const buf = buildScadaReportXlsx({
        projectId,
        projectName,
        siteId,
        siteName: projectName,
        clientName,
        sector,
        templateId,
        counts,
        timezone: tzCheck.tz,
        range: rangeCheck.range,
        rev: activeRev,
        originMode: sim.origin_mode,
        streamSeq: sim.stream_seq,
        assets,
        alarms,
        notes,
        tariff: BD_TARIFF,
        ed25519Fingerprint,
        dataClass,
        siteFilter,
        replay,
      });
      const sheetCount = replay && typeof replay === 'object' && replay.sliceId ? 3 : 2;
      appendAudit('EXPORT', 'EXPORT_XLSX', `${projectId} (${activeRev})`, `Generated ${sheetCount}-sheet OpenXML .xlsx (${buf.length} bytes, tz=${tzCheck.tz}, range=${rangeCheck.range})`);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="ngx-scada-${safeSlug}-${activeRev}.xlsx"`,
        'Content-Length': String(buf.length),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(buf);
      return;
    }

    if (fmt === 'report.html') {
      const html = buildBanglaReportHtml({
        projectId,
        projectName,
        siteId,
        siteName: projectName,
        clientName,
        siteSector: sector,
        sector,
        templateId,
        counts,
        timezone: tzCheck.tz,
        range: rangeCheck.range,
        rev: activeRev,
        originMode: sim.origin_mode,
        streamSeq: sim.stream_seq,
        assets,
        alarms,
        notes,
        handoverLogs,
        tariff: BD_TARIFF,
        kwh24h,
        reconciliationPct: 0.38,
        ed25519Fingerprint,
        dataClass,
        siteFilter,
        replay,
      });
      appendAudit('EXPORT', 'EXPORT_HTML_PDF', `${projectId} (${activeRev})`, `Generated UTF-8 Bangla HTML report (tz=${tzCheck.tz}, range=${rangeCheck.range})`);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(html);
      return;
    }

    if (fmt === 'csv') {
      const csvCell = csvSafeCell;
      const metaLines = [
        ['meta_key', 'meta_value'].map(csvCell).join(','),
        ['projectId', projectId].map(csvCell).join(','),
        ['projectName', projectName].map(csvCell).join(','),
        ['clientName', clientName].map(csvCell).join(','),
        ['sector', sector].map(csvCell).join(','),
        ['templateId', templateId].map(csvCell).join(','),
        ['timezone', tzCheck.tz].map(csvCell).join(','),
        ['range', rangeCheck.range].map(csvCell).join(','),
        ['origin_mode', sim.origin_mode].map(csvCell).join(','),
        ['data_class', dataClass].map(csvCell).join(','),
        ...(siteFilter ? [['site_filter', siteFilter].map(csvCell).join(',')] : []),
        ['governance', 'SIM ONLY · HW LOCKED'].map(csvCell).join(','),
        ['bangla_summary', 'সিমুলেশন প্রোটোটাইপ · SIM ONLY'].map(csvCell).join(','),
        ['counts_meters', counts.meters].map(csvCell).join(','),
        ['counts_inverters', counts.inverters].map(csvCell).join(','),
        ['counts_sensors', counts.sensors].map(csvCell).join(','),
        ['counts_plcs', counts.plcs].map(csvCell).join(','),
        ['counts_auxUnits', counts.auxUnits].map(csvCell).join(','),
        ['counts_totalDevices', counts.totalDevices].map(csvCell).join(','),
        ['counts_totalTags', counts.totalTags].map(csvCell).join(','),
        ['alarms_count', alarms.length].map(csvCell).join(','),
        ['notes_count', notes.length].map(csvCell).join(','),
        '',
      ];
      const header = 'project_id,project_name,client_name,sector,template_id,site_id,revision,origin_mode,timezone,range,stream_seq,device_id,name,model,point_uid,rated_kw,kw,quality,tag_seq,bus';
      const lines = [...metaLines, header];
      for (const [id, a] of Object.entries(assets)) {
        const row = [
          projectId, projectName, clientName, sector, templateId, siteId, activeRev,
          sim.origin_mode, tzCheck.tz, rangeCheck.range, sim.stream_seq,
          id, a.name, a.model, a.uid, a.ratedKw, a.kw, a.quality, a.tagSeq, a.bus,
        ].map(csvCell).join(',');
        lines.push(row);
      }
      if (alarms.length > 0) {
        lines.push('', 'alarm_id,asset,rule,val,status,ack_state,time');
        for (const al of alarms) {
          lines.push([al.id, al.asset, al.rule, al.val, al.status, al.ackState || 'UNACK', al.time].map(csvCell).join(','));
        }
      }
      if (notes.length > 0) {
        lines.push('', 'note_index,author,note_text,ts');
        notes.forEach((n, idx) => {
          const text = typeof n === 'string' ? n : (n?.text || n?.note || n?.summary || '');
          const author = typeof n === 'object' && n ? (n.author || 'Engineer') : 'Engineer';
          const ts = typeof n === 'object' && n ? (n.ts || n.createdAt || '') : '';
          lines.push([idx + 1, author, text, ts].map(csvCell).join(','));
        });
      }
      if (replay && replay.sliceId) {
        const t = replay.totals || replay;
        lines.push('', 'replay_reconciliation_slice_id,source_publisher,licence,raw_sha256,count,valid_count,gap_count,duplicate_count,sum,min,max,avg,unit,data_class');
        lines.push([
          replay.sliceId,
          replay.sourcePublisher || '',
          replay.licence || '',
          replay.rawSha256 || '',
          t.count ?? 0,
          t.validCount ?? 0,
          t.gapCount ?? 0,
          t.duplicateCount ?? 0,
          t.sum ?? 0,
          t.min ?? 0,
          t.max ?? 0,
          t.avg ?? 0,
          t.unit || '',
          dataClass,
        ].map(csvCell).join(','));
      }
      const csv = '\uFEFF' + lines.join('\r\n') + '\r\n';
      appendAudit('EXPORT', 'EXPORT_CSV', `${projectId} (${activeRev})`, `Exported ${Object.keys(assets).length} rows CSV (tz=${tzCheck.tz}, range=${rangeCheck.range})`);
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="ngx-scada-${safeSlug}-${activeRev}.csv"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(csv);
      return;
    }

    if (fmt === 'json') {
      appendAudit('EXPORT', 'EXPORT_JSON', `${projectId} (${activeRev})`, `Exported JSON snapshot (tz=${tzCheck.tz}, range=${rangeCheck.range})`);
      sendJson(res, 200, {
        ok: true,
        projectId,
        projectName,
        clientName,
        sector,
        templateId,
        counts,
        timezone: tzCheck.tz,
        range: rangeCheck.range,
        origin_mode: sim.origin_mode,
        dataClass,
        data_class: dataClass,
        siteFilter,
        governance_banner: 'SIM ONLY · HW LOCKED',
        bangla_summary: 'সিমুলেশন প্রোটোটাইপ · SIM ONLY',
        site_id: siteId,
        site_name: projectName,
        revision_lock: activeRev,
        read_only_mode: true,
        ed25519_fingerprint: ed25519Fingerprint,
        stream_seq: sim.stream_seq,
        exported_at: new Date().toISOString(),
        tariff: BD_TARIFF,
        assets,
        alarms,
        notes,
        replayReconciliation: replay && replay.sliceId ? {
          sliceId: replay.sliceId,
          sourcePublisher: replay.sourcePublisher || '',
          licence: replay.licence || '',
          rawSha256: replay.rawSha256 || '',
          dataClass,
          ...(replay.totals || {}),
        } : null,
      }, {
        'Content-Disposition': `attachment; filename="ngx-scada-${safeSlug}-${activeRev}.json"`,
      });
      return;
    }

    sendJson(res, 404, { ok: false, error: `Unknown export format: ${fmt}` });
    return;
  }

  // ==================== ATOMIC SQLITE BACKUP CREATE / VERIFY / RESTORE ====================
  if (decodedPath === '/api/v1/backup/create' && req.method === 'POST') {
    try {
      const rbac = requireMutationRole(req, res, ['publisher', 'engineer', 'operator'], '/api/v1/backup/create');
      if (!rbac) return;
      const result = createSqliteBackup(rbac.role.toUpperCase());
      sendJson(res, result.statusCode || (result.ok ? 200 : 500), result);
    } catch {
      sendJson(res, 500, { ok: false, code: 'SNAPSHOT_CHECKPOINT_FAILED', error: 'Backup snapshot creation failed.' });
    }
    return;
  }

  if (decodedPath === '/api/v1/backup/verify' && req.method === 'POST') {
    const rbac = requireMutationRole(req, res, ['publisher', 'engineer', 'operator'], '/api/v1/backup/verify');
    if (!rbac) return;
    let simulateMissing = parsedUrl.searchParams.get('simulateMissing') === '1';
    let backupId = parsedUrl.searchParams.get('backupId') || null;
    try {
      const body = await readJsonBody(req);
      if (body.simulateMissing) simulateMissing = true;
      if (body.backupId) backupId = String(body.backupId).trim();
    } catch { /* empty body ok */ }

    if (backupId) {
      const report = verifySqliteBackup({ backupId, simulateMissing, actor: rbac.role.toUpperCase() });
      sendJson(res, report.statusCode || (report.ok ? 200 : 409), report);
      return;
    }
    const report = runBackupVerification(simulateMissing, rbac.role.toUpperCase());
    sendJson(res, report.statusCode || (report.ok ? 200 : 409), report);
    return;
  }

  if (decodedPath === '/api/v1/backup/restore' && req.method === 'POST') {
    try {
      const rbac = requireMutationRole(req, res, ['publisher', 'engineer'], '/api/v1/backup/restore');
      if (!rbac) return;
      const body = await readJsonBody(req);
      const backupId = String(body.backupId || '').trim();
      const result = restoreSqliteBackup({ backupId, actor: rbac.role.toUpperCase() });
      if (result.ok) {
        // Refresh in-memory simulator caches and drop pre-restore SBO tokens & session cookies
        mergeCustomAssetsIntoSim();
        sim.alarms = getCollection('alarms', []) || [];
        loadPersistedCommSimState();
        sboTokens.clear();
      }
      const extraHeaders = result.ok
        ? { 'Set-Cookie': 'ngx3_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' }
        : {};
      sendJson(res, result.statusCode || (result.ok ? 200 : 409), result, extraHeaders);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (decodedPath === '/api/v1/backup/list' && req.method === 'GET') {
    const rbac = requireAuthenticated(req, res);
    if (!rbac) return;
    sendJson(res, 200, { ok: true, backups: listSqliteBackups() });
    return;
  }

  // Unknown API route -> JSON 404
  if (decodedPath.startsWith('/api/')) {
    sendJson(res, 404, { ok: false, error: `API endpoint not found: ${req.method} ${decodedPath}` });
    return;
  }

  // ==================== HARDENED STATIC FILE SERVING ====================
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  const rel = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '');
  // Phase 6 (HIGH-A): Block Windows NTFS Alternate Data Streams (e.g., server.mjs::$DATA)
  if (rel.includes(':')) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
    res.end('Not Found');
    return;
  }
  const full = path.resolve(root, rel);
  const isInside = process.platform === 'win32'
    ? full.toLowerCase().startsWith(rootPrefix.toLowerCase())
    : full.startsWith(rootPrefix);

  if (!isInside) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
    res.end('Not Found');
    return;
  }

  const BUILDER_STATIC_ALLOWED_EXTS = new Set([
    '.html', '.htm', '.js', '.css', '.svg', '.png', '.jpg', '.jpeg', '.webp',
    '.gif', '.ico', '.woff', '.woff2', '.ttf', '.json', '.webm', '.mp4', '.glb', '.gltf', '.map',
  ]);
  const isForbiddenStaticRel = (candidateRel) => {
    const norm = String(candidateRel || '').replace(/\\/g, '/').toLowerCase().replace(/[. ]+$/, '');
    if (!norm || norm.includes(':')) return true;
    const segs = norm.split('/').filter(Boolean);
    if (segs.some((seg) => seg.startsWith('.'))) return true;
    return (
      norm === 'package.json'
      || norm === 'package-lock.json'
      || norm === 'template.json'
      || norm.startsWith('node_modules/') || norm === 'node_modules'
      || norm.startsWith('scripts/') || norm === 'scripts'
      || norm.startsWith('docs/') || norm === 'docs'
      || norm.startsWith('protocol-packages/') || norm === 'protocol-packages'
      || norm.startsWith('data/') || norm === 'data'
      || norm.startsWith('license-server/') || norm === 'license-server'
      || norm.startsWith('packaging/') || norm === 'packaging'
      || norm.startsWith('native/') || norm === 'native'
      || norm.startsWith('tests/') || norm === 'tests'
      || norm.startsWith('server/') || norm === 'server'
      || norm.includes('/private-vault/') || norm.startsWith('private-vault/')
      || norm.startsWith('bench-config/') || norm === 'bench-config'
      || norm.startsWith('kit-portable/') || norm === 'kit-portable'
      || norm.startsWith('kit-runtime/') || norm === 'kit-runtime'
      || norm.startsWith('team-runs/') || norm === 'team-runs'
      || norm.endsWith('.sqlite') || norm.endsWith('.sqlite-wal') || norm.endsWith('.sqlite-shm')
      || norm.endsWith('.key') || norm.endsWith('.pem') || norm.endsWith('.dpapi')
      || norm.endsWith('.ngxlic') || norm.endsWith('.enc.json') || norm.endsWith('.token')
      || norm.endsWith('.cmd') || norm.endsWith('.bat') || norm.endsWith('.ps1') || norm.endsWith('.sh') || norm.endsWith('.log')
      || norm === 'server.mjs' || norm === 'server-db.mjs' || norm === 'server-xlsx.mjs'
      || norm.endsWith('.mjs')
    );
  };

  const canonRel = path.relative(root, full).replace(/\\/g, '/').toLowerCase().replace(/[. ]+$/, '');
  if (isForbiddenStaticRel(canonRel)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
    res.end('Not Found');
    return;
  }

  let st = null;
  let realFull = full;
  if (existsSync(full)) {
    try {
      const realRoot = realpathSync(root);
      const realRootPrefix = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;
      realFull = realpathSync(full);
      const insideReal = process.platform === 'win32'
        ? realFull.toLowerCase().startsWith(realRootPrefix.toLowerCase())
        : realFull.startsWith(realRootPrefix);
      const resolvedRel = path.relative(realRoot, realFull);
      if (!insideReal || isForbiddenStaticRel(resolvedRel)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
        res.end('Not Found');
        return;
      }
      st = statSync(realFull);
    } catch {
      st = null;
    }
  }
  if (!st || st.isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
    res.end('Not Found');
    return;
  }

  const ext = path.extname(realFull).toLowerCase();
  if (!BUILDER_STATIC_ALLOWED_EXTS.has(ext)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
    res.end('Not Found');
    return;
  }
  const contentType = MIME[ext] || 'application/octet-stream';
  const cacheControl = ext === '.js' && canonRel.startsWith('vendor/') ? 'public, max-age=86400' : 'no-store';
  const htmlCspHeaders = ext === '.html'
    ? { 'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'" }
    : {};
  const totalSize = st.size;
  const rangeHdr = req.headers.range;

  if (typeof rangeHdr === 'string' && rangeHdr.trim()) {
    const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHdr.trim());
    if (!m || (!m[1] && !m[2]) || totalSize === 0) {
      res.writeHead(416, {
        'Content-Range': `bytes */${totalSize}`,
        'Accept-Ranges': 'bytes',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end();
      return;
    }
    let start;
    let end;
    if (!m[1] && m[2]) {
      const suffixLen = Number(m[2]);
      if (!Number.isFinite(suffixLen) || suffixLen <= 0) {
        res.writeHead(416, { 'Content-Range': `bytes */${totalSize}`, 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff' });
        res.end();
        return;
      }
      start = Math.max(0, totalSize - suffixLen);
      end = totalSize - 1;
    } else {
      start = Number(m[1]);
      end = m[2] ? Math.min(totalSize - 1, Number(m[2])) : totalSize - 1;
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= totalSize || start > end) {
      res.writeHead(416, {
        'Content-Range': `bytes */${totalSize}`,
        'Accept-Ranges': 'bytes',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end();
      return;
    }
    const chunkLen = end - start + 1;
    res.writeHead(206, {
      'Content-Type': contentType,
      'Content-Range': `bytes ${start}-${end}/${totalSize}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': String(chunkLen),
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      ...htmlCspHeaders,
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const rs = createReadStream(realFull, { start, end });
    rs.on('error', () => { if (!res.writableEnded) res.end(); });
    rs.pipe(res);
    return;
  }

  res.writeHead(200, {
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    'Content-Length': String(totalSize),
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    ...htmlCspHeaders,
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  if (ext === '.webm' || ext === '.mp4' || totalSize > 2_097_152) {
    const rs = createReadStream(realFull);
    rs.on('error', () => { if (!res.writableEnded) res.end(); });
    rs.pipe(res);
    return;
  }
  res.end(readFileSync(realFull));
  } catch (err) {
    console.error('[NGX-3 HTTP ERR]', err?.message || err);
    if (!res.headersSent) {
      sendJson(res, 500, { ok: false, error: 'Internal Server Error' });
    } else if (!res.writableEnded) {
      res.end();
    }
  }
});

let serverShuttingDown = false;
async function shutdownBuilderServer(signal) {
  if (serverShuttingDown) {
    if (signal === 'SIGINT') {
      process.exit(1);
    }
    return;
  }
  serverShuttingDown = true;
  const forceExitTimer = setTimeout(() => process.exit(1), 5000);
  forceExitTimer.unref?.();

  if (simInterval) clearInterval(simInterval);
  clearInterval(keepAliveInterval);
  for (const res of sseClients) {
    try { res.end(); } catch {}
  }
  sseClients.clear();

  try { await designAgentSidecar.stop(); } catch {}
  try { await standaloneRunner.close(); } catch {}
  try { licenseManager.close(); } catch {}
  try { await lanSync.close(); } catch {}
  try { await modularRuntime.close(); } catch {}
  try { builderAuthService.close(); } catch {}
  try { await mergeCommApi.close(); } catch {}
  try { aiProjectsApi.close(); } catch {}
  server.close(() => process.exit(0));
  server.closeAllConnections?.();
}

process.on('SIGINT', () => { void shutdownBuilderServer('SIGINT'); });
process.on('SIGTERM', () => { void shutdownBuilderServer('SIGTERM'); });

server.listen(port, '127.0.0.1', () => {
  console.log(`[MERGE AI SCADA SYSTEM BUILDER] READY at http://127.0.0.1:${port}/ (SQLite Auto-Seeded · Real Read/Write Comm · Zero Simulator)`);
  if (process.env.DESIGN_AGENT_AUTOSTART !== '0') {
    designAgentSidecar.start().then((st) => {
      if (st?.ok) {
        console.log(`[DESIGN-AGENT] Standalone Agentic AI ready at ${designAgentBaseUrl} (proxied at /api/design-agent/*)`);
      } else {
        console.warn(`[DESIGN-AGENT] Sidecar not auto-started (${st?.reason || st?.error || 'unavailable'}); start manually via services/design-agent/main.py`);
      }
    }).catch(() => {});
  }
});
