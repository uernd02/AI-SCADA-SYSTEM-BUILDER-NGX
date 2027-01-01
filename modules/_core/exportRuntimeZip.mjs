// Pure-Node Standalone Runnable Project ZIP Exporter for MERGE AI SCADA SYSTEM BUILDER.
// Packages ONLY selected feature modules + untouched real communication drivers + SQLite catalog +
// standalone runtime server + Workstation UI into a portable ZIP runnable on any Node 22.13+/24 LTS PC.
// Strictly uses Node.js built-ins ONLY (zero external dependencies).

import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

import {
  MODULE_CATALOG,
  fallbackStripSecrets,
  isSecretLikeKey,
  normalizeAskAiDbEngine,
  normalizeFeatureConfig,
} from './moduleContracts.mjs';
import { mapMergeModulesToPgModules } from './pgRuntimeBridge.mjs';
import { createZipBuffer } from './zipBuilder.mjs';
import {
  ENTITLEMENT_SCHEMA,
  getPublicKeyFingerprint,
  verifyEntitlementGrant,
} from './entitlementCrypto.mjs';
import {
  buildStartRuntimeCmd,
  buildStartRuntimeSh,
  buildStartWitnessCmd,
  buildStartWitnessSh,
  buildRuntimeEnvExample,
  buildCleanRuntimeDataCmd,
  buildCleanRuntimeDataScript,
  buildRuntimeReadme,
  buildRuntimeServerSource,
  buildRuntimeHtmlSource,
  buildRuntimeStoreShimSource,
  buildRuntimeAppJsSource,
} from './runtimeServerTemplate.mjs';

let _stripSecretsForExport = null;
try {
  const redSchema = await import('../redundancy/domain/schema.mjs');
  if (typeof redSchema?.stripSecretsForExport === 'function') {
    _stripSecretsForExport = redSchema.stripSecretsForExport;
  }
} catch {
  _stripSecretsForExport = null;
}

function stripSecretsForExport(value) {
  const base = typeof _stripSecretsForExport === 'function'
    ? _stripSecretsForExport(value)
    : value;
  return fallbackStripSecrets(base);
}

function findSecretKeyPaths(value, prefix = '', found = []) {
  if (value === null || value === undefined || typeof value !== 'object') return found;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      findSecretKeyPaths(value[i], `${prefix}[${i}]`, found);
    }
    return found;
  }
  for (const key of Object.keys(value)) {
    const nextPath = prefix ? `${prefix}.${key}` : key;
    if (isSecretLikeKey(key)) {
      found.push(nextPath);
    } else {
      findSecretKeyPaths(value[key], nextPath, found);
    }
  }
  return found;
}

function assertNoRedundancySecretsInProjectJson(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) return;
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return;
  }
  const redCfg = parsed?.featureConfig?.redundancy;
  if (redCfg && typeof redCfg === 'object') {
    const leaked = findSecretKeyPaths(redCfg, 'featureConfig.redundancy');
    if (leaked.length > 0) {
      throw new Error(
        `Security violation: project.json featureConfig.redundancy must never contain secret key(s): ${leaked.join(', ')}.`,
      );
    }
  }
  if (Array.isArray(parsed?.subScadas)) {
    for (let i = 0; i < parsed.subScadas.length; i += 1) {
      const subRed = parsed.subScadas[i]?.featureConfig?.redundancy;
      if (subRed && typeof subRed === 'object') {
        const leaked = findSecretKeyPaths(subRed, `subScadas[${i}].featureConfig.redundancy`);
        if (leaked.length > 0) {
          throw new Error(
            `Security violation: project.json subScadas[${i}].featureConfig.redundancy must never contain secret key(s): ${leaked.join(', ')}.`,
          );
        }
      }
    }
  }
}

const RUNTIME_CORE_FILES = [
  'httpUtils.mjs',
  'runtimeDb.mjs',
  'moduleContracts.mjs',
  'tagBus.mjs',
  'featureProjectStore.mjs',
  'entitlementCrypto.mjs',
  'entitlementStore.mjs',
  'pgRuntimeBridge.mjs',
  'mcpBridge.mjs',
  'registry.mjs',
];

/** @type {Map<string, { designStudioService?: any, componentLibraryService?: any, displayProfileService?: any }>} */
const registeredDesignServices = new Map();

const DEFAULT_EXPORT_DISPLAY_PROFILE = Object.freeze({
  presetId: 'fhd_1080',
  width: 1920,
  height: 1080,
  aspectRatio: '16:9',
  fitMode: 'contain',
  inputProfile: 'desktop',
  minReadableFontPx: 11,
  autoCollapseSidebarBelowPx: 1280,
  showSafeFrame: true,
});

function resolveExportedDisplayProfile(displayProfileService, projectId) {
  let raw = null;
  if (displayProfileService && typeof displayProfileService.getExportProfile === 'function') {
    try {
      const exported = displayProfileService.getExportProfile(projectId);
      // Unwrap `{ schemaVersion, configured, profile }` envelope from displayProfileService while also accepting a flat profile.
      raw = exported?.profile && typeof exported.profile === 'object' ? exported.profile : exported;
    } catch {
      raw = null;
    }
  }
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_EXPORT_DISPLAY_PROFILE };
  }
  return {
    presetId: typeof raw.presetId === 'string' && raw.presetId.trim() ? raw.presetId.trim() : DEFAULT_EXPORT_DISPLAY_PROFILE.presetId,
    width: Number.isFinite(Number(raw.width)) && Number(raw.width) > 0 ? Math.round(Number(raw.width)) : DEFAULT_EXPORT_DISPLAY_PROFILE.width,
    height: Number.isFinite(Number(raw.height)) && Number(raw.height) > 0 ? Math.round(Number(raw.height)) : DEFAULT_EXPORT_DISPLAY_PROFILE.height,
    aspectRatio: typeof raw.aspectRatio === 'string' && raw.aspectRatio.trim() ? raw.aspectRatio.trim() : DEFAULT_EXPORT_DISPLAY_PROFILE.aspectRatio,
    fitMode: typeof raw.fitMode === 'string' && raw.fitMode.trim() ? raw.fitMode.trim() : DEFAULT_EXPORT_DISPLAY_PROFILE.fitMode,
    inputProfile: typeof raw.inputProfile === 'string' && raw.inputProfile.trim() ? raw.inputProfile.trim() : DEFAULT_EXPORT_DISPLAY_PROFILE.inputProfile,
    minReadableFontPx: Number.isFinite(Number(raw.minReadableFontPx)) && Number(raw.minReadableFontPx) > 0
      ? Number(raw.minReadableFontPx)
      : DEFAULT_EXPORT_DISPLAY_PROFILE.minReadableFontPx,
    autoCollapseSidebarBelowPx: Number.isFinite(Number(raw.autoCollapseSidebarBelowPx)) && Number(raw.autoCollapseSidebarBelowPx) >= 0
      ? Math.round(Number(raw.autoCollapseSidebarBelowPx))
      : DEFAULT_EXPORT_DISPLAY_PROFILE.autoCollapseSidebarBelowPx,
    showSafeFrame: typeof raw.showSafeFrame === 'boolean' ? raw.showSafeFrame : DEFAULT_EXPORT_DISPLAY_PROFILE.showSafeFrame,
  };
}

function normalizeRootKey(rootPath) {
  const resolved = path.resolve(String(rootPath || ''));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * Register live Design Studio, Component Library, & Display Profile services for a runtime root
 * so Runnable ZIP exports automatically bundle saved project scenes, referenced assets, & target screen profiles.
 */
export function registerRuntimeDesignServices(projectRoot, services = {}) {
  if (!projectRoot) return;
  const key = normalizeRootKey(projectRoot);
  registeredDesignServices.set(key, {
    designStudioService: services?.designStudioService || null,
    componentLibraryService: services?.componentLibraryService || null,
    displayProfileService: services?.displayProfileService || null,
  });
}

/**
 * Unregister live Design Studio, Component Library, & Display Profile services on runtime close.
 */
export function unregisterRuntimeDesignServices(projectRoot, expected = null) {
  if (!projectRoot) return;
  const key = normalizeRootKey(projectRoot);
  if (!expected) {
    registeredDesignServices.delete(key);
    return;
  }
  const current = registeredDesignServices.get(key);
  if (
    current &&
    current.designStudioService === (expected.designStudioService || null) &&
    current.componentLibraryService === (expected.componentLibraryService || null) &&
    current.displayProfileService === (expected.displayProfileService || null)
  ) {
    registeredDesignServices.delete(key);
  }
}

const VALID_SCENE_VIEW_MODES = new Set(['2d', '3d', 'split']);
const VALID_MAIN_VIEW_MODES = new Set(['cards', 'components']);
const DESIGN_ASSET_ALLOWED_EXTS = {
  '3d': new Set(['glb']),
  '2d': new Set(['svg']),
  thumb: new Set(['png', 'jpg', 'jpeg', 'webp']),
};
const DESIGN_ASSET_MIME_FALLBACK = {
  glb: 'model/gltf-binary',
  svg: 'image/svg+xml; charset=utf-8',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};

function collectDesignSceneBundle({
  projectId,
  designStudioService = null,
  componentLibraryService = null,
  explicitScene = undefined,
  exportedAt,
}) {
  if (explicitScene === false) return null;

  let scene = null;
  if (explicitScene && typeof explicitScene === 'object') {
    if (Array.isArray(explicitScene.nodes) && explicitScene.nodes.length > 0) {
      scene = explicitScene;
    }
  } else if (designStudioService && typeof designStudioService.listScenes === 'function') {
    try {
      const summaries = designStudioService.listScenes({ projectId });
      if (Array.isArray(summaries) && summaries.length > 0) {
        for (const meta of summaries) {
          if (!meta?.id) continue;
          const full = typeof designStudioService.getScene === 'function'
            ? designStudioService.getScene(meta.id)
            : meta;
          if (full && Array.isArray(full.nodes) && full.nodes.length > 0) {
            scene = full;
            break;
          }
        }
      }
    } catch {
      scene = null;
    }
  }

  if (!scene || !Array.isArray(scene.nodes) || scene.nodes.length === 0) {
    return null;
  }

  const rawViewMode = String(scene.viewMode ?? scene.view_mode ?? '').trim().toLowerCase();
  const viewMode = VALID_SCENE_VIEW_MODES.has(rawViewMode) ? rawViewMode : 'split';
  // Preserve dynamic Main View mode, Zones, Interlinks, and Alarm Acks so standalone runtimes render identical plant hierarchy.
  const rawMainViewMode = String(scene.mainViewMode ?? scene.main_view_mode ?? '').trim().toLowerCase();
  const mainViewMode = VALID_MAIN_VIEW_MODES.has(rawMainViewMode) ? rawMainViewMode : 'cards';
  const zones = Array.isArray(scene.zones) ? scene.zones : [];
  const interlinks = Array.isArray(scene.interlinks) ? scene.interlinks : [];
  const alarmAcks = Array.isArray(scene.alarmAcks)
    ? scene.alarmAcks
    : (Array.isArray(scene.alarm_acks) ? scene.alarm_acks : []);
  const isaProfile = typeof scene.isaProfile === 'string' && scene.isaProfile.trim()
    ? scene.isaProfile.trim()
    : (typeof scene.isa_profile === 'string' && scene.isa_profile.trim()
      ? scene.isa_profile.trim()
      : 'isa101_high_perf');
  const logicRules = Array.isArray(scene.logicRules)
    ? scene.logicRules
    : (Array.isArray(scene.logic_rules) ? scene.logic_rules : []);

  const normalizedScene = {
    ...scene,
    viewMode,
    mainViewMode,
    isaProfile,
    layers: Array.isArray(scene.layers) ? scene.layers : [],
    nodes: scene.nodes,
    edges: Array.isArray(scene.edges) ? scene.edges : [],
    bindings: Array.isArray(scene.bindings) ? scene.bindings : [],
    logicRules,
    zones,
    interlinks,
    alarmAcks,
  };

  // Strictly tree-shake: collect ONLY componentIds referenced by nodes in this project's scene
  const uniqueComponentIds = [];
  const seenCompIds = new Set();
  for (const node of normalizedScene.nodes) {
    const cid = String(node?.componentId || '').trim();
    if (!cid || seenCompIds.has(cid)) continue;
    seenCompIds.add(cid);
    uniqueComponentIds.push(cid);
  }

  const referencedComponents = [];
  /** @type {Array<{ zipPath: string, runtimeUrl: string, kind: string, sha256: string, ext: string, mimeType: string, bytes: number, buffer: Buffer }>} */
  const assetFiles = [];
  const seenAssetKeys = new Set();

  for (const cid of uniqueComponentIds) {
    let comp = null;
    if (componentLibraryService && typeof componentLibraryService.getComponent === 'function') {
      try {
        comp = componentLibraryService.getComponent(cid);
      } catch {
        comp = null;
      }
    }
    if (!comp) continue;

    const clonedAssets = comp.assets && typeof comp.assets === 'object'
      ? {
          '3d': comp.assets['3d'] ? { ...comp.assets['3d'] } : null,
          '2d': comp.assets['2d'] ? { ...comp.assets['2d'] } : null,
          thumb: comp.assets.thumb ? { ...comp.assets.thumb } : null,
        }
      : { '3d': null, '2d': null, thumb: null };

    // Bundle ONLY referenced .glb ('3d'), .svg ('2d'), and optional thumbnail ('thumb') binaries
    for (const kind of ['3d', '2d', 'thumb']) {
      const ref = clonedAssets[kind];
      if (!ref || typeof ref !== 'object') continue;

      const hadAssetPointer = Boolean(
        (typeof ref.sha256 === 'string' && ref.sha256.trim()) ||
        (typeof ref.url === 'string' && ref.url.trim()) ||
        (typeof ref.mountedUrl === 'string' && ref.mountedUrl.trim()),
      );

      // Strip builder-only host URLs so standalone runtimes never request /api/component-library/assets/...
      delete ref.url;
      delete ref.mountedUrl;

      const sha256 = typeof ref.sha256 === 'string' ? ref.sha256.trim().toLowerCase() : '';
      let zipPath = null;
      let runtimeUrl = null;

      if (sha256) {
        const dedupeKey = `${kind}/${sha256}`;

        if (!seenAssetKeys.has(dedupeKey)) {
          if (componentLibraryService && typeof componentLibraryService.getAssetBinary === 'function') {
            try {
              const binary = componentLibraryService.getAssetBinary(kind, sha256);
              if (binary && Buffer.isBuffer(binary.buffer)) {
                const defaultExt = kind === '3d' ? 'glb' : (kind === '2d' ? 'svg' : 'png');
                const ext = String(binary.ext || defaultExt).toLowerCase().replace(/^\./, '');
                if (DESIGN_ASSET_ALLOWED_EXTS[kind]?.has(ext)) {
                  const cleanSha = String(binary.sha256 || sha256).trim().toLowerCase();
                  zipPath = `data/component-assets/${kind}/${cleanSha}.${ext}`;
                  runtimeUrl = `/api/design-runtime/assets/${kind}/${cleanSha}.${ext}`;
                  seenAssetKeys.add(dedupeKey);
                  assetFiles.push({
                    zipPath,
                    runtimeUrl,
                    kind,
                    sha256: cleanSha,
                    ext,
                    mimeType: binary.mimeType || DESIGN_ASSET_MIME_FALLBACK[ext] || 'application/octet-stream',
                    bytes: binary.byteLength ?? binary.buffer.length,
                    buffer: binary.buffer,
                  });
                }
              }
            } catch {
              // Skip missing asset binary cleanly without breaking export
            }
          }
        } else {
          const existing = assetFiles.find((a) => a.kind === kind && a.sha256 === sha256);
          if (existing) {
            zipPath = existing.zipPath;
            runtimeUrl = existing.runtimeUrl;
          }
        }
      }

      if (runtimeUrl) {
        ref.runtimeUrl = runtimeUrl;
        if (zipPath) {
          ref.bundledPath = zipPath;
        }
      } else if (hadAssetPointer) {
        // Binary could not be bundled — null out asset ref so viewport3d cleanly falls back to procedural 3D
        clonedAssets[kind] = null;
      }
    }

    referencedComponents.push({
      ...comp,
      assets: clonedAssets,
    });
  }

  const sceneJsonPayload = {
    schema: 'merge-design-scene.v1',
    exportedAt,
    projectId,
    scene: normalizedScene,
    components: referencedComponents,
    assets: assetFiles.map(({ zipPath, runtimeUrl, kind, sha256, ext, mimeType, bytes }) => ({
      zipPath,
      runtimeUrl,
      kind,
      sha256,
      ext,
      mimeType,
      bytes,
    })),
  };

  return {
    sceneJsonPayload,
    assetFiles,
    nodeCount: normalizedScene.nodes.length,
    componentCount: referencedComponents.length,
    viewMode: normalizedScene.viewMode,
  };
}

const COMM_DEP_FALLBACKS = {
  'modbus-serial': '8.0.25',
  mqtt: '5.16.1',
  'node-opcua': '2.187.32',
  pg: '^8.23.1',
  serialport: '13.0.0',
};

const OPENAI_LIVE_KEY_RE = /\bsk-(?:proj-|live-|svcacct-)?[A-Za-z0-9_-]{20,}\b/;
const GEMINI_LIVE_KEY_RE = /\bAIza[0-9A-Za-z_-]{30,}\b/;
const PRIVATE_KEY_PEM_RE = /BEGIN\s+(?:[A-Z0-9]+\s+)?PRIVATE\s+KEY/i;
const MAX_SECURITY_SCAN_BYTES = 5 * 1024 * 1024;

const BINARY_SKIP_EXTS = new Set([
  '.exe', '.dll', '.node', '.ngxdriver', '.png', '.jpg', '.jpeg', '.webp',
  '.gif', '.ico', '.woff', '.woff2', '.ttf', '.otf', '.glb', '.gltf', '.zip',
  '.gz', '.wasm', '.pdf', '.bin', '.dat',
]);

const FORBIDDEN_ENV_EXAMPLE_NONEMPTY_RE =
  /^[ \t]*(?:export[ \t]+)?(PGPASSWORD|DB_PASSWORD|RUNTIME_ENCRYPTION_MASTER_KEY|ASK_AI_ADMIN_TOKEN|OPENAI_API_KEY|GEMINI_API_KEY|REDUNDANCY_CLUSTER_SECRET|REDUNDANCY_WITNESS_SECRET)[ \t]*=[ \t]*[^\s#]+/im;

const FORBIDDEN_DB_FILE_RE = /\.(?:sqlite|sqlite3|sqlite-wal|sqlite-shm|db)$/i;

/**
 * Hard security guard preventing leakage of secrets, credentials, runtime databases,
 * or private keys into any exported ZIP.
 *
 * @param {Array<{ name: string, data: Buffer | string }>} entries
 * @param {string} [projectJsonText='']
 */
export function assertSafeExportEntries(entries, projectJsonText = '') {
  if (typeof projectJsonText === 'string' && projectJsonText.length > 0) {
    if (PRIVATE_KEY_PEM_RE.test(projectJsonText)) {
      throw new Error('Security violation: project.json must never contain a PRIVATE KEY.');
    }
    if (OPENAI_LIVE_KEY_RE.test(projectJsonText)) {
      throw new Error('Security violation: project.json must never contain a live OpenAI API key.');
    }
    if (GEMINI_LIVE_KEY_RE.test(projectJsonText)) {
      throw new Error('Security violation: project.json must never contain a live Gemini API key.');
    }
    assertNoRedundancySecretsInProjectJson(projectJsonText);
  }

  for (const entry of Array.isArray(entries) ? entries : []) {
    const rawName = String(entry?.name || '').replace(/\\/g, '/').replace(/^\/+/, '');
    const lowerName = rawName.toLowerCase();

    // Block ALL `.env*` files everywhere EXCEPT exact root `.env.example`
    if (/(?:^|\/)\.env(?:\.|$)/.test(lowerName) && lowerName !== '.env.example') {
      throw new Error(`Security violation: refused to export environment file "${rawName}".`);
    }
    if (lowerName.includes('vendor-ed25519.key')) {
      throw new Error(`Security violation: refused to export private key file "${rawName}".`);
    }
    if (lowerName.includes('ngx-ai.key') || /(?:^|\/)ngx-ai\.key(?:\.|$)/.test(lowerName)) {
      throw new Error(`Security violation: refused to export encryption key file "${rawName}".`);
    }
    if (lowerName.includes('ask-ai-admin.token')) {
      throw new Error(`Security violation: refused to export admin token file "${rawName}".`);
    }
    if (lowerName.includes('standalone-runner.key')) {
      throw new Error(`Security violation: refused to export standalone runner encryption key "${rawName}".`);
    }
    if (lowerName.includes('standalone-runner.sqlite')) {
      throw new Error(`Security violation: refused to export standalone runner database "${rawName}".`);
    }
    if (lowerName.startsWith('standalone-runs/') || lowerName.includes('/standalone-runs/')) {
      throw new Error(`Security violation: refused to export standalone staging directory entry "${rawName}".`);
    }
    if (lowerName.startsWith('data/private/') || lowerName.includes('/data/private/')) {
      throw new Error(`Security violation: refused to export private runtime directory entry "${rawName}".`);
    }

    // Block SQLite / DB runtime files except read-only catalog seed assets under server/device-knowledge-catalog/sources/
    if (
      FORBIDDEN_DB_FILE_RE.test(lowerName) &&
      !lowerName.startsWith('server/device-knowledge-catalog/sources/')
    ) {
      throw new Error(`Security violation: refused to export database file "${rawName}".`);
    }

    // Verify root `.env.example` has empty values for all secret variables
    if (lowerName === '.env.example') {
      const envStr = Buffer.isBuffer(entry.data) ? entry.data.toString('utf8') : String(entry.data ?? '');
      const secretMatch = envStr.match(FORBIDDEN_ENV_EXAMPLE_NONEMPTY_RE);
      if (secretMatch) {
        throw new Error(
          `Security violation: .env.example must keep "${secretMatch[1]}" empty (zero credentials exported).`,
        );
      }
    }

    // Skip third-party node_modules content regex scanning to avoid false positives on bundled test fixtures,
    // while keeping all filename/secret checks above enforced across node_modules too.
    if (lowerName.startsWith('node_modules/')) {
      continue;
    }

    const ext = path.extname(lowerName);
    if (BINARY_SKIP_EXTS.has(ext)) {
      continue;
    }

    const byteLen = Buffer.isBuffer(entry.data)
      ? entry.data.length
      : Buffer.byteLength(String(entry.data ?? ''), 'utf8');
    if (byteLen > MAX_SECURITY_SCAN_BYTES) {
      continue;
    }

    const contentStr = Buffer.isBuffer(entry.data)
      ? entry.data.toString('utf8')
      : String(entry.data ?? '');

    if (lowerName === 'project.json') {
      assertNoRedundancySecretsInProjectJson(contentStr);
    }

    if (PRIVATE_KEY_PEM_RE.test(contentStr)) {
      throw new Error(`Security violation: refused to export private key content in "${rawName}".`);
    }
    if (OPENAI_LIVE_KEY_RE.test(contentStr)) {
      throw new Error(`Security violation: refused to export live OpenAI API key in "${rawName}".`);
    }
    if (GEMINI_LIVE_KEY_RE.test(contentStr)) {
      throw new Error(`Security violation: refused to export live Gemini API key in "${rawName}".`);
    }
  }
}

const OFFLINE_SKIP_DIRS = new Set(['.cache', '.github', '__tests__', 'test', 'tests']);
const OFFLINE_SKIP_FILES = new Set(['.package-lock.json', '.DS_Store', 'Thumbs.db']);

const RESERVED_WIN_SEGMENTS = new Set([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
]);

function sanitizeSubScadaSegment(rawId, usedLowerSet, index = 0) {
  let clean = String(rawId || '')
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  if (!clean || clean === '.' || clean === '..' || RESERVED_WIN_SEGMENTS.has(clean.toLowerCase())) {
    clean = `sub-${index + 1}`;
  }
  let candidate = clean;
  let suffix = 2;
  while (usedLowerSet.has(candidate.toLowerCase())) {
    const suffixStr = `-${suffix}`;
    candidate = `${clean.slice(0, Math.max(1, 64 - suffixStr.length))}${suffixStr}`;
    suffix += 1;
  }
  usedLowerSet.add(candidate.toLowerCase());
  return candidate;
}

const FALLBACK_PROJECT_TREE_GROUPING_JS = `// Pure fallback Project Tree Grouping helper (bundled when js/project-tree-grouping.js is absent).
export function canonicalizeDriverProtocolId(protoId) {
  const raw = String(protoId ?? '').trim().toLowerCase();
  if (!raw || raw === 'unassigned' || raw === 'none') return '';
  if (/modbus.*(?:rtu|485)/i.test(raw)) return 'modbus-rtu';
  if (/modbus.*tcp/i.test(raw)) return 'modbus-tcp';
  if (/modbus.*ascii/i.test(raw)) return 'modbus-ascii';
  if (/opc[\\s_-]*ua/i.test(raw)) return 'opc-ua-native';
  if (/siemens[\\s_-]*s7|\\bs7\\b/i.test(raw)) return 'siemens-s7';
  if (/mqtt/i.test(raw)) return 'mqtt';
  return raw.replace(/[\\s/_]+/g, '-');
}
export function normalizeProtocolLabel(protoId) {
  const id = canonicalizeDriverProtocolId(protoId);
  if (!id) return 'Unassigned';
  const labels = {
    'modbus-rtu': 'Modbus RTU (RS485)',
    'modbus-tcp': 'Modbus TCP',
    'modbus-ascii': 'Modbus ASCII',
    'siemens-s7': 'Siemens S7',
    'opc-ua-native': 'OPC UA',
    'mqtt': 'MQTT',
    'bacnet-mstp': 'BACnet MS/TP',
    'dnp3-tcp': 'DNP3 TCP',
    'ethernet-ip': 'EtherNet/IP',
    'slmp-tcp': 'SLMP TCP',
    'ethercat': 'EtherCAT',
    'raw-tcp': 'Raw TCP',
  };
  return labels[id] || String(protoId).trim();
}
export function normalizeDeviceTypeLabel(dev) {
  if (!dev || typeof dev !== 'object') return 'Other Devices';
  const raw = String(dev.deviceType || dev.device_type || '').trim();
  if (raw && !['device', 'unknown', 'other'].includes(raw.toLowerCase())) return raw;
  const text = String(dev.name || dev.device_name || '').trim();
  if (/meter/i.test(text)) return 'Energy Meter';
  if (/vfd|inverter|drive/i.test(text)) return 'VFD';
  if (/hmi/i.test(text)) return 'HMI';
  if (/plc/i.test(text)) return 'PLC';
  if (/servo/i.test(text)) return 'Servo';
  if (/sensor|transmitter/i.test(text)) return 'Sensor';
  return 'Other Devices';
}
export function groupDevicesForTree(devices, mode = 'device') {
  const list = Array.isArray(devices) ? devices.filter((d) => d && typeof d === 'object') : [];
  const isProto = mode === 'protocol';
  const map = new Map();
  for (const d of list) {
    const label = isProto ? normalizeProtocolLabel(d.protocol || d.driver || '') : normalizeDeviceTypeLabel(d);
    const key = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'other';
    if (!map.has(key)) {
      map.set(key, { key, label, icon: isProto ? (label === 'Unassigned' ? 'info' : 'protocol') : 'devices', count: 0, devices: [] });
    }
    const b = map.get(key);
    b.devices.push(d);
    b.count = b.devices.length;
  }
  return Array.from(map.values()).sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: 'base' }));
}
`;

function slugifyProjectName(name, fallback = 'merge-scada') {
  const clean = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return clean || fallback;
}

function addDiskFile(entries, absPath, zipName, { required = true, mode = undefined } = {}) {
  if (!existsSync(absPath)) {
    if (required) {
      throw new Error(`Required runtime export file not found: ${absPath}`);
    }
    return false;
  }
  const st = statSync(absPath);
  if (!st.isFile()) return false;
  entries.push({
    name: zipName.replace(/\\/g, '/'),
    data: readFileSync(absPath),
    mtime: st.mtime,
    ...(mode !== undefined ? { mode } : {}),
  });
  return true;
}

function addDiskDirectory(entries, absDir, zipPrefix, {
  required = true,
  filterDir = null,
  filterFile = null,
  boundaryRoot = null,
} = {}) {
  if (!existsSync(absDir)) {
    if (required) {
      throw new Error(`Required runtime export directory not found: ${absDir}`);
    }
    return 0;
  }

  let added = 0;
  const cleanPrefix = zipPrefix.replace(/\\/g, '/').replace(/\/+$/, '');
  let realBoundary = null;
  if (boundaryRoot && existsSync(boundaryRoot)) {
    try {
      realBoundary = realpathSync(boundaryRoot);
    } catch {
      realBoundary = path.resolve(boundaryRoot);
    }
  }

  function isWithinBoundary(targetAbs) {
    if (!realBoundary) return true;
    let resolvedTarget;
    try {
      resolvedTarget = realpathSync(targetAbs);
    } catch {
      return false;
    }
    const normB = process.platform === 'win32' ? realBoundary.toLowerCase() : realBoundary;
    const normT = process.platform === 'win32' ? resolvedTarget.toLowerCase() : resolvedTarget;
    const prefix = normB.endsWith(path.sep) ? normB : normB + path.sep;
    return normT === normB || normT.startsWith(prefix);
  }

  function walk(currentAbs, relPrefix) {
    let dirItems;
    try {
      dirItems = readdirSync(currentAbs, { withFileTypes: true });
    } catch {
      return;
    }
    dirItems.sort((a, b) => a.name.localeCompare(b.name));

    for (const item of dirItems) {
      const childAbs = path.join(currentAbs, item.name);
      const childRel = relPrefix ? `${relPrefix}/${item.name}` : item.name;
      const zipPath = cleanPrefix ? `${cleanPrefix}/${childRel}` : childRel;

      let lstat;
      try {
        lstat = lstatSync(childAbs);
      } catch {
        continue;
      }

      if (lstat.isSymbolicLink()) {
        // Security: reject symlinks escaping the project root boundary
        if (!isWithinBoundary(childAbs)) {
          throw new Error(`Security violation: refused to follow external symlink "${zipPath}".`);
        }
        let targetStat;
        try {
          targetStat = statSync(childAbs);
        } catch {
          continue;
        }
        if (targetStat.isFile()) {
          if (filterFile && !filterFile(item.name, childRel, childAbs)) continue;
          entries.push({
            name: zipPath,
            data: readFileSync(childAbs),
            mtime: targetStat.mtime,
          });
          added++;
        }
        continue;
      }

      if (lstat.isDirectory()) {
        if (filterDir && !filterDir(item.name, childRel, childAbs)) continue;
        walk(childAbs, childRel);
      } else if (lstat.isFile()) {
        if (filterFile && !filterFile(item.name, childRel, childAbs)) continue;
        entries.push({
          name: zipPath,
          data: readFileSync(childAbs),
          mtime: lstat.mtime,
        });
        added++;
      }
    }
  }

  walk(absDir, '');
  return added;
}

function buildRuntimePackageJson(projectRoot, projectSlug) {
  let rootPkg = {};
  const rootPkgPath = path.join(projectRoot, 'package.json');
  if (existsSync(rootPkgPath)) {
    try {
      rootPkg = JSON.parse(readFileSync(rootPkgPath, 'utf8'));
    } catch {
      rootPkg = {};
    }
  }

  const rootDeps = rootPkg?.dependencies && typeof rootPkg.dependencies === 'object'
    ? rootPkg.dependencies
    : {};

  const dependencies = {};
  for (const [depName, fallbackVer] of Object.entries(COMM_DEP_FALLBACKS)) {
    dependencies[depName] = rootDeps[depName] || fallbackVer;
  }

  return {
    name: `${projectSlug}-scada-runtime`,
    version: '1.0.0',
    private: true,
    type: 'module',
    description: `Standalone MERGE AI SCADA Runtime (${projectSlug}) — Pure Node.js + node:sqlite WAL`,
    engines: {
      node: '>=22.13.0 <25',
    },
    scripts: {
      start: 'node server/runtime-server.mjs',
    },
    dependencies,
  };
}

function buildEntitlementExportPayload(entitlementBundle, projectId) {
  if (!entitlementBundle || !entitlementBundle.publicKeyPem) {
    return { entitlementSection: null, enabledAcrossAnyFeature: null };
  }

  const publicKeyPem = typeof entitlementBundle.publicKeyPem === 'string'
    ? entitlementBundle.publicKeyPem.trim()
    : '';
  if (!publicKeyPem) {
    return { entitlementSection: null, enabledAcrossAnyFeature: null };
  }

  if (/PRIVATE\s+KEY/i.test(publicKeyPem)) {
    throw new Error('Security violation: entitlementBundle.publicKeyPem must NEVER contain a PRIVATE KEY.');
  }

  const rawGrants = Array.isArray(entitlementBundle.grants) ? entitlementBundle.grants : [];
  const verifiedGrants = [];
  /** @type {Map<string, Set<string>>} */
  const verifiedByFeature = new Map();

  for (const rawGrant of rawGrants) {
    const verification = verifyEntitlementGrant(rawGrant, publicKeyPem, projectId);
    if (!verification.ok) {
      throw new Error(
        `Cannot export invalid entitlement grant [${verification.code || 'INVALID'}]: ${verification.error || 'Verification failed.'}`,
      );
    }

    const { payload, signature } = verification;
    verifiedGrants.push({ payload, signature });

    const features = payload.features || {};
    if (payload.grantType === 'base') {
      verifiedByFeature.clear();
      for (const [fid, spec] of Object.entries(features)) {
        const allowSet = new Set();
        for (const tag of spec?.enable || []) {
          const clean = typeof tag === 'string' ? tag.trim() : '';
          if (clean) allowSet.add(clean);
        }
        verifiedByFeature.set(fid, allowSet);
      }
    } else if (payload.grantType === 'unlock') {
      for (const [fid, spec] of Object.entries(features)) {
        let allowSet = verifiedByFeature.get(fid);
        if (!allowSet) {
          allowSet = new Set();
          verifiedByFeature.set(fid, allowSet);
        }
        for (const tag of spec?.enable || []) {
          const clean = typeof tag === 'string' ? tag.trim() : '';
          if (clean) allowSet.add(clean);
        }
        for (const tag of spec?.disable || []) {
          const clean = typeof tag === 'string' ? tag.trim() : '';
          if (clean) allowSet.delete(clean);
        }
      }
    }
  }

  /** @type {Set<string> | null} */
  let enabledAcrossAnyFeature = null;
  if (verifiedGrants.length > 0) {
    enabledAcrossAnyFeature = new Set();
    for (const allowSet of verifiedByFeature.values()) {
      for (const tag of allowSet) {
        enabledAcrossAnyFeature.add(tag);
      }
    }
  }

  const keyFingerprint = String(
    entitlementBundle.keyFingerprint || getPublicKeyFingerprint(publicKeyPem) || '',
  ).trim();

  const entitlementSection = {
    schema: ENTITLEMENT_SCHEMA,
    publicKeyPem,
    keyFingerprint,
    grants: verifiedGrants,
  };

  return { entitlementSection, enabledAcrossAnyFeature };
}

/**
 * Build a portable, pure-Node.js standalone runnable SCADA project ZIP buffer.
 *
 * @param {{
 *   projectRoot: string,
 *   project: Record<string, any>,
 *   commConfig?: { version?: number, devices?: any[], mappings?: any[] },
 *   deviceConfigs?: any[],
 *   featureConfig?: Record<string, any>,
 *   subScadas?: Array<Record<string, any>>,
 *   exportMode?: 'standard' | 'offline',
 *   includeCatalog?: boolean,
 *   entitlementBundle?: {
 *     publicKeyPem?: string | null,
 *     keyFingerprint?: string | null,
 *     grants?: Array<any>,
 *   } | null,
 *   designStudioService?: any,
 *   componentLibraryService?: any,
 *   displayProfileService?: any,
 *   designScene?: Record<string, any> | false | null,
 * }} options
 * @returns {Promise<{
 *   filename: string,
 *   zipBuffer: Buffer,
 *   manifest: Record<string, any>,
 *   fileCount: number,
 *   totalBytes: number,
 * }>}
 */
export async function buildRunnableProjectZip({
  projectRoot,
  project = {},
  commConfig = { version: 1, devices: [], mappings: [] },
  deviceConfigs = [],
  featureConfig = {},
  subScadas = [],
  exportMode = 'standard',
  includeCatalog = true,
  entitlementBundle = null,
  designStudioService = null,
  componentLibraryService = null,
  displayProfileService = null,
  designScene = undefined,
} = {}) {
  if (!projectRoot || typeof projectRoot !== 'string') {
    throw new Error('buildRunnableProjectZip requires projectRoot.');
  }

  const absRoot = path.resolve(projectRoot);
  const rawMode = String(exportMode || 'standard').trim().toLowerCase();
  const resolvedMode = (rawMode === 'offline' || rawMode === 'offline-bundle') ? 'offline' : 'standard';
  const normalizedFeatures = normalizeFeatureConfig(featureConfig);
  if (normalizedFeatures?.redundancy && typeof normalizedFeatures.redundancy === 'object') {
    normalizedFeatures.redundancy = stripSecretsForExport(normalizedFeatures.redundancy);
  }

  const projectId = String(project?.id || 'runtime-project').trim();
  const projectName = String(project?.name || 'MERGE SCADA Project').trim();
  const projectType = String(project?.type || 'industrial').trim();
  const projectDesignMode = String(project?.designMode || 'modular').trim();
  const rawTagLimit = project?.tagLimit ?? project?.tag_limit ?? null;
  const tagLimit = rawTagLimit !== null && rawTagLimit !== '' && Number.isInteger(Number(rawTagLimit)) && Number(rawTagLimit) > 0
    ? Number(rawTagLimit)
    : null;

  const slug = slugifyProjectName(projectName, slugifyProjectName(projectId, 'merge-scada'));
  const exportedAt = new Date().toISOString();

  // Collect optional Build Design (2D/3D Studio) scene bundle BEFORE building enabledCatalogEntries / projectBundle
  // so populated project scenes auto-enable design-studio unless caller explicitly disabled it.
  const registeredServices = registeredDesignServices.get(normalizeRootKey(absRoot)) || null;
  const effectiveDesignStudioService = designStudioService || registeredServices?.designStudioService || null;
  const effectiveComponentLibraryService = componentLibraryService || registeredServices?.componentLibraryService || null;
  const effectiveDisplayProfileService = displayProfileService || registeredServices?.displayProfileService || null;
  // Resolve per-project target display profile (falls back cleanly to 1920x1080 16:9 contain desktop baseline).
  const exportedDisplayProfile = resolveExportedDisplayProfile(effectiveDisplayProfileService, projectId);
  const designBundle = collectDesignSceneBundle({
    projectId,
    designStudioService: effectiveDesignStudioService,
    componentLibraryService: effectiveComponentLibraryService,
    explicitScene: designScene,
    exportedAt,
  });

  const explicitlyDisabledDesign =
    featureConfig?.modules?.['design-studio'] === false ||
    featureConfig?.designStudio?.enabled === false;
  if (
    featureConfig?.designStudio?.enabled === true &&
    featureConfig?.modules?.['design-studio'] !== false &&
    normalizedFeatures.modules['design-studio'] !== true
  ) {
    normalizedFeatures.modules['design-studio'] = true;
    const prevViewMode = normalizedFeatures.designStudio?.viewMode;
    normalizedFeatures.designStudio = {
      ...(normalizedFeatures.designStudio && typeof normalizedFeatures.designStudio === 'object'
        ? normalizedFeatures.designStudio
        : {}),
      enabled: true,
      viewMode: prevViewMode || 'both',
    };
  }
  if (
    designBundle &&
    designBundle.nodeCount > 0 &&
    !explicitlyDisabledDesign &&
    normalizedFeatures.modules['design-studio'] !== true
  ) {
    normalizedFeatures.modules['design-studio'] = true;
    const prevViewMode = normalizedFeatures.designStudio?.viewMode;
    normalizedFeatures.designStudio = {
      ...(normalizedFeatures.designStudio && typeof normalizedFeatures.designStudio === 'object'
        ? normalizedFeatures.designStudio
        : {}),
      enabled: true,
      viewMode: prevViewMode || 'both',
    };
  }

  // Collect optional Sub-SCADA bundles (devices, mappings, featureConfig, design scenes, & deduplicated assets)
  const rawSubScadasList = Array.isArray(subScadas) ? subScadas : [];
  const usedSubDirLower = new Set();
  const bundledAssetZipPathsLower = new Set(
    (designBundle?.assetFiles || []).map((a) => String(a?.zipPath || '').toLowerCase()).filter(Boolean),
  );
  const subScadasPayload = [];
  /** @type {Array<{ name: string, data: string }>} */
  const subScadaSceneEntries = [];
  /** @type {Array<{ zipPath: string, buffer: Buffer }>} */
  const subScadaExtraAssets = [];

  if (rawSubScadasList.length > 0) {
    const orderedSubs = rawSubScadasList
      .filter((s) => s && typeof s === 'object' && String(s.id || '').trim())
      .map((s, idx) => ({
        raw: s,
        idx,
        order: Number.isFinite(Number(s.subScadaOrder)) ? Number(s.subScadaOrder) : idx,
      }))
      .sort((a, b) => (a.order - b.order) || (a.idx - b.idx));

    for (let i = 0; i < orderedSubs.length; i += 1) {
      const { raw: sub, order } = orderedSubs[i];
      const subId = String(sub.id).trim();
      const subName = String(sub.name || subId).trim();
      const safeSubId = sanitizeSubScadaSegment(subId, usedSubDirLower, i);

      const allFalseSubModules = Object.fromEntries(MODULE_CATALOG.map((entry) => [entry.id, false]));
      const rawSubModules =
        sub.featureConfig?.modules &&
        typeof sub.featureConfig.modules === 'object' &&
        !Array.isArray(sub.featureConfig.modules)
          ? sub.featureConfig.modules
          : null;
      let subFeatureInput;
      if (sub.featureConfigured === false) {
        subFeatureInput = { ...(sub.featureConfig || {}), preset: 'custom', modules: allFalseSubModules };
      } else if (rawSubModules && (!sub.featureConfig?.preset || sub.featureConfig.preset === 'custom')) {
        subFeatureInput = { ...sub.featureConfig, modules: { ...allFalseSubModules, ...rawSubModules } };
      } else if (!rawSubModules && !sub.featureConfig?.preset) {
        subFeatureInput = { ...(sub.featureConfig || {}), preset: 'custom', modules: allFalseSubModules };
      } else {
        subFeatureInput = sub.featureConfig || {};
      }
      const subNormalizedFeatures = normalizeFeatureConfig(subFeatureInput);
      if (subNormalizedFeatures?.redundancy && typeof subNormalizedFeatures.redundancy === 'object') {
        subNormalizedFeatures.redundancy = stripSecretsForExport(subNormalizedFeatures.redundancy);
      }

      const subDesignBundle = collectDesignSceneBundle({
        projectId: subId,
        designStudioService: effectiveDesignStudioService,
        componentLibraryService: effectiveComponentLibraryService,
        explicitScene: sub.designScene,
        exportedAt,
      });

      const subExplicitlyDisabledDesign =
        sub.featureConfig?.modules?.['design-studio'] === false ||
        sub.featureConfig?.designStudio?.enabled === false;
      if (
        subDesignBundle &&
        subDesignBundle.nodeCount > 0 &&
        !subExplicitlyDisabledDesign &&
        subNormalizedFeatures.modules['design-studio'] !== true
      ) {
        subNormalizedFeatures.modules['design-studio'] = true;
        subNormalizedFeatures.designStudio = {
          ...(subNormalizedFeatures.designStudio && typeof subNormalizedFeatures.designStudio === 'object'
            ? subNormalizedFeatures.designStudio
            : {}),
          enabled: true,
          viewMode: subNormalizedFeatures.designStudio?.viewMode || 'both',
        };
      }

      const subEnabledModules = MODULE_CATALOG
        .filter((entry) => subNormalizedFeatures.modules[entry.id] === true)
        .map((entry) => entry.id);

      // Union Sub-SCADA enabled modules into packaged runtime modules (valid MODULE_CATALOG IDs only)
      for (const modId of subEnabledModules) {
        if (normalizedFeatures.modules[modId] !== true) {
          normalizedFeatures.modules[modId] = true;
          if (modId === 'design-studio' && normalizedFeatures.designStudio?.enabled !== true) {
            normalizedFeatures.designStudio = {
              ...(normalizedFeatures.designStudio && typeof normalizedFeatures.designStudio === 'object'
                ? normalizedFeatures.designStudio
                : {}),
              enabled: true,
              viewMode: normalizedFeatures.designStudio?.viewMode || subNormalizedFeatures.designStudio?.viewMode || 'both',
            };
          }
        }
        if (modId === 'ask-ai') {
          const curAskAiEngine = normalizeAskAiDbEngine(normalizedFeatures.askAi?.dbEngine, 'sqlite');
          const subAskAiEngine = normalizeAskAiDbEngine(subNormalizedFeatures.askAi?.dbEngine, 'sqlite');
          normalizedFeatures.askAi = {
            ...(normalizedFeatures.askAi && typeof normalizedFeatures.askAi === 'object'
              ? normalizedFeatures.askAi
              : {}),
            enabled: true,
            dbEngine: curAskAiEngine === 'postgres' || subAskAiEngine === 'postgres' ? 'postgres' : 'sqlite',
          };
        }
      }

      let scenePath = null;
      if (subDesignBundle && subDesignBundle.nodeCount > 0) {
        scenePath = `data/sub-scadas/${safeSubId}/design-scene.json`;
        subScadaSceneEntries.push({
          name: scenePath,
          data: `${JSON.stringify(subDesignBundle.sceneJsonPayload, null, 2)}\n`,
        });
        for (const asset of subDesignBundle.assetFiles) {
          const lowerZipPath = String(asset?.zipPath || '').toLowerCase();
          if (!lowerZipPath || bundledAssetZipPathsLower.has(lowerZipPath)) continue;
          bundledAssetZipPathsLower.add(lowerZipPath);
          subScadaExtraAssets.push({
            zipPath: asset.zipPath,
            buffer: asset.buffer,
          });
        }
      }

      const subDevices = Array.isArray(sub?.communication?.devices)
        ? sub.communication.devices
        : (Array.isArray(sub?.devices) ? sub.devices : []);
      const subMappings = Array.isArray(sub?.communication?.mappings)
        ? sub.communication.mappings
        : (Array.isArray(sub?.mappings) ? sub.mappings : []);

      subScadasPayload.push({
        id: subId,
        safeId: safeSubId,
        name: subName,
        subScadaOrder: order,
        devices: subDevices,
        mappings: subMappings,
        deviceConfigs: Array.isArray(sub.deviceConfigs) ? sub.deviceConfigs : [],
        linkedMainDeviceIds: Array.isArray(sub.linkedMainDeviceIds) ? sub.linkedMainDeviceIds : [],
        featureConfig: subNormalizedFeatures,
        enabledModules: subEnabledModules,
        hasDesignScene: Boolean(subDesignBundle && subDesignBundle.nodeCount > 0),
        scenePath,
      });
    }
  }

  const enabledCatalogEntries = MODULE_CATALOG.filter(
    (entry) => normalizedFeatures.modules[entry.id] === true,
  );
  const enabledModuleIds = enabledCatalogEntries.map((entry) => entry.id);

  const { entitlementSection, enabledAcrossAnyFeature } = buildEntitlementExportPayload(
    entitlementBundle,
    projectId,
  );

  const rawMappings = Array.isArray(commConfig?.mappings) ? commConfig.mappings : [];
  // RS-485 / Bus efficiency: keep 100% of registered mappings & register/address metadata intact,
  // while marking tags disabled across every feature as enabled: false until unlocked by an engineer.
  const exportedMappings = enabledAcrossAnyFeature
    ? rawMappings.map((m) => {
        const tag = typeof m?.tag === 'string' ? m.tag.trim() : '';
        return {
          ...m,
          enabled: Boolean(tag && enabledAcrossAnyFeature.has(tag)),
        };
      })
    : rawMappings.map((m) => ({ ...m }));

  const normalizedComm = {
    version: 1,
    devices: Array.isArray(commConfig?.devices) ? commConfig.devices : [],
    mappings: exportedMappings,
  };

  const projectBundle = {
    schema: 'merge-scada-runtime.v1',
    exportedAt,
    exportMode: resolvedMode,
    project: {
      id: projectId,
      name: projectName,
      type: projectType,
      designMode: projectDesignMode,
      tagLimit,
    },
    displayProfile: exportedDisplayProfile,
    communication: normalizedComm,
    deviceConfigs: Array.isArray(deviceConfigs) ? deviceConfigs : [],
    featureConfig: normalizedFeatures,
    enabledModules: enabledModuleIds,
    subScadas: subScadasPayload,
    ...(entitlementSection ? { entitlement: entitlementSection } : {}),
  };

  const runtimePkg = buildRuntimePackageJson(absRoot, slug);
  const now = new Date();

  const hasAskAi = normalizedFeatures.modules['ask-ai'] === true;
  const askAiDbEngine = hasAskAi
    ? normalizeAskAiDbEngine(normalizedFeatures.askAi?.dbEngine, 'sqlite')
    : 'sqlite';
  const askAiUsesPostgres = hasAskAi && askAiDbEngine === 'postgres';
  const needsPg =
    askAiUsesPostgres ||
    (Array.isArray(normalizedFeatures.enterpriseModules) && normalizedFeatures.enterpriseModules.length > 0);
  const hasRedundancy = normalizedFeatures.modules.redundancy === true;
  const runtimePgMigrationsRoot = path.join(absRoot, 'modules', 'runtime-pg', 'migrations');
  const enabledPgModules = mapMergeModulesToPgModules(normalizedFeatures, {
    hasDesignScene: Boolean(designBundle) || subScadaSceneEntries.length > 0,
    migrationsRoot: existsSync(runtimePgMigrationsRoot) ? runtimePgMigrationsRoot : null,
  });

  /** @type {Array<{ name: string, data: Buffer | string, mode?: number, mtime?: Date }>} */
  const entries = [];

  // 1. Root launcher scripts, .env.example, README, package.json, project.json
  const projectJsonText = `${JSON.stringify(projectBundle, null, 2)}\n`;
  entries.push({ name: 'START_RUNTIME.cmd', data: buildStartRuntimeCmd({ needsPg }), mtime: now });
  entries.push({ name: 'start-runtime.sh', data: buildStartRuntimeSh({ needsPg }), mode: 0o755, mtime: now });
  if (hasRedundancy) {
    entries.push({ name: 'START_WITNESS.cmd', data: buildStartWitnessCmd(), mtime: now });
    entries.push({ name: 'start-witness.sh', data: buildStartWitnessSh(), mode: 0o755, mtime: now });
  }
  entries.push({
    name: '.env.example',
    data: buildRuntimeEnvExample({ projectId, projectName, askAiDbEngine, hasAskAi }),
    mtime: now,
  });
  if (hasAskAi) {
    entries.push({ name: 'CLEAN_RUNTIME_DATA.cmd', data: buildCleanRuntimeDataCmd(), mtime: now });
    entries.push({ name: 'server/clean-runtime-data.mjs', data: buildCleanRuntimeDataScript(), mtime: now });
  }
  entries.push({
    name: 'README.md',
    data: buildRuntimeReadme({
      project: projectBundle.project,
      enabledModules: enabledCatalogEntries,
      exportMode: resolvedMode,
      askAiDbEngine,
    }),
    mtime: now,
  });
  entries.push({ name: 'package.json', data: `${JSON.stringify(runtimePkg, null, 2)}\n`, mtime: now });
  entries.push({ name: 'project.json', data: projectJsonText, mtime: now });

  // 2. Standalone Runtime Server + Untouched Communication & SQLite Catalog Engine
  entries.push({ name: 'server/runtime-server.mjs', data: buildRuntimeServerSource(), mtime: now });

  addDiskFile(entries, path.join(absRoot, 'server', 'merge-comm-api.mjs'), 'server/merge-comm-api.mjs');
  addDiskFile(entries, path.join(absRoot, 'server', 'readJsonRequest.mjs'), 'server/readJsonRequest.mjs');
  addDiskFile(entries, path.join(absRoot, 'server', 'featurePlan.mjs'), 'server/featurePlan.mjs');
  addDiskFile(entries, path.join(absRoot, 'server', 'merge-sqlite-catalog.mjs'), 'server/merge-sqlite-catalog.mjs');

  // ALL files under server/communication/ (including ethercat-worker.exe if present; skip native/ C sources & tests)
  addDiskDirectory(entries, path.join(absRoot, 'server', 'communication'), 'server/communication', {
    required: true,
    boundaryRoot: absRoot,
    filterDir: (name) => name !== 'native',
    filterFile: (name) => !name.endsWith('.test.mjs'),
  });

  // ALL .mjs, .sql, .json under server/protocol-packages/ (skip *.test.mjs and export.mjs)
  addDiskDirectory(entries, path.join(absRoot, 'server', 'protocol-packages'), 'server/protocol-packages', {
    required: true,
    boundaryRoot: absRoot,
    filterFile: (name) => {
      if (name === 'export.mjs' || name.endsWith('.test.mjs')) return false;
      const ext = path.extname(name).toLowerCase();
      return ext === '.mjs' || ext === '.sql' || ext === '.json';
    },
  });

  // ALL files under server/device-knowledge-catalog/ (required by merge-sqlite-catalog.mjs; skip *.test.mjs)
  // Note: merge-sqlite-catalog.mjs statically imports datasets.mjs, knowledge-data.mjs, nativeImport.mjs
  // and seeds from sources/, so we always include this folder when present.
  addDiskDirectory(entries, path.join(absRoot, 'server', 'device-knowledge-catalog'), 'server/device-knowledge-catalog', {
    required: includeCatalog !== false,
    boundaryRoot: absRoot,
    filterFile: (name) => !name.endsWith('.test.mjs'),
  });

  // ALL .ngxdriver and .json files under protocol-packages/ (28 real industrial drivers)
  addDiskDirectory(entries, path.join(absRoot, 'protocol-packages'), 'protocol-packages', {
    required: true,
    boundaryRoot: absRoot,
    filterFile: (name) => {
      const ext = path.extname(name).toLowerCase();
      return ext === '.ngxdriver' || ext === '.json';
    },
  });

  // 3. Modular Runtime Core (excluding exporter/template files since standalone runtime does not export itself)
  for (const coreFile of RUNTIME_CORE_FILES) {
    addDiskFile(
      entries,
      path.join(absRoot, 'modules', '_core', coreFile),
      `modules/_core/${coreFile}`,
      { required: true },
    );
  }

  // 4. ONLY Enabled Feature Modules (unselected modules are NEVER packaged!)
  for (const modId of enabledModuleIds) {
    addDiskDirectory(entries, path.join(absRoot, 'modules', modId), `modules/${modId}`, {
      required: true,
      boundaryRoot: absRoot,
      filterDir: (name) => name !== 'tests',
      filterFile: (name) => !/\.test\.[^.]+$/i.test(name),
    });
  }

  // 4a. Built-in Per-Project RBAC Admin & Standalone Role/User/Admin UI modules (always bundled for runnable security)
  const rbacAdminDir = path.join(absRoot, 'modules', 'rbac-admin');
  addDiskDirectory(entries, rbacAdminDir, 'modules/rbac-admin', {
    required: true,
    boundaryRoot: absRoot,
    filterDir: (name) => name !== 'tests',
    filterFile: (name) => !name.endsWith('.test.mjs'),
  });
  const p4BridgeFile = path.join(absRoot, 'modules', 'p4-live', 'contracts', 'hostBridge.js');
  addDiskFile(entries, p4BridgeFile, 'modules/p4-live/contracts/hostBridge.js', { required: true });
  for (const adminUiDir of ['role-management', 'user-management', 'admin-dashboard']) {
    const absUiDir = path.join(absRoot, 'modules', 'p4-live', adminUiDir);
    addDiskDirectory(entries, absUiDir, `modules/p4-live/${adminUiDir}`, {
      required: true,
      boundaryRoot: absRoot,
      filterDir: (name) => name !== 'tests',
      filterFile: (name) => !name.endsWith('.test.mjs'),
    });
  }

  // 4b. Tree-shaken Enterprise PostgreSQL 16 Runtime (`modules/runtime-pg`)
  // Packages core engine + migrations/core/ + ONLY migrations/<mod_key>/ for enabled modules!
  // Note: modules/runtime-pg/.env.example is NOT copied (root .env.example is generated with empty secrets).
  const runtimePgRoot = path.join(absRoot, 'modules', 'runtime-pg');
  if (existsSync(runtimePgRoot)) {
    addDiskFile(entries, path.join(runtimePgRoot, 'index.mjs'), 'modules/runtime-pg/index.mjs', { required: true });

    for (const subDir of ['domain', 'infrastructure', 'ports', 'repositories', 'services']) {
      addDiskDirectory(
        entries,
        path.join(runtimePgRoot, subDir),
        `modules/runtime-pg/${subDir}`,
        {
          required: false,
          boundaryRoot: absRoot,
          filterDir: (name) => name !== 'tests',
          filterFile: (name) => !name.endsWith('.test.mjs'),
        },
      );
    }

    // Always package core kernel migrations
    addDiskDirectory(
      entries,
      path.join(runtimePgMigrationsRoot, 'core'),
      'modules/runtime-pg/migrations/core',
      {
        required: true,
        boundaryRoot: absRoot,
        filterFile: (name) => !name.endsWith('.test.mjs'),
      },
    );

    // Strictly tree-shake optional module migrations: ONLY enabled PG modules!
    for (const pgModKey of enabledPgModules) {
      addDiskDirectory(
        entries,
        path.join(runtimePgMigrationsRoot, pgModKey),
        `modules/runtime-pg/migrations/${pgModKey}`,
        {
          required: false,
          boundaryRoot: absRoot,
          filterFile: (name) => !name.endsWith('.test.mjs'),
        },
      );
    }
  }

  // 5. MERGE ISA-101 Workstation CSS & Standalone Frontend Assets
  addDiskFile(entries, path.join(absRoot, 'css', 'tokens.css'), 'css/tokens.css');
  addDiskFile(entries, path.join(absRoot, 'css', 'workstation.css'), 'css/workstation.css');
  addDiskFile(entries, path.join(absRoot, 'css', 'wincc-tia.css'), 'css/wincc-tia.css');

  entries.push({
    name: 'public/index.html',
    data: buildRuntimeHtmlSource({ project: projectBundle.project }),
    mtime: now,
  });
  entries.push({
    name: 'public/js/runtime-app.js',
    data: buildRuntimeAppJsSource(),
    mtime: now,
  });
  entries.push({
    name: 'public/js/store.js',
    data: buildRuntimeStoreShimSource(),
    mtime: now,
  });

  addDiskFile(entries, path.join(absRoot, 'js', 'i18n.js'), 'public/js/i18n.js');
  addDiskFile(entries, path.join(absRoot, 'js', 'utils.js'), 'public/js/utils.js');
  addDiskFile(entries, path.join(absRoot, 'js', 'raw-tcp-layout.js'), 'public/js/raw-tcp-layout.js');
  addDiskFile(entries, path.join(absRoot, 'js', 'view-merge-comm.js'), 'public/js/view-merge-comm.js');
  addDiskFile(entries, path.join(absRoot, 'js', 'view-device-config.js'), 'public/js/view-device-config.js');
  addDiskFile(entries, path.join(absRoot, 'js', 'wincc-icons.js'), 'public/js/wincc-icons.js');
  if (!addDiskFile(entries, path.join(absRoot, 'js', 'project-tree-grouping.js'), 'public/js/project-tree-grouping.js', { required: false })) {
    entries.push({
      name: 'public/js/project-tree-grouping.js',
      data: FALLBACK_PROJECT_TREE_GROUPING_JS,
      mtime: now,
    });
  }

  // 5a. Always package Display Profile browser domain + presentation runtime (<25 KB, zero deps)
  // so standalone runtimes auto-fit typography, controls, and canvases across ALL SCADA features.
  const displayProfileRoot = path.join(absRoot, 'modules', 'display-profile');
  if (existsSync(displayProfileRoot)) {
    addDiskDirectory(
      entries,
      path.join(displayProfileRoot, 'domain'),
      'public/display-profile/domain',
      {
        required: false,
        boundaryRoot: absRoot,
        filterDir: (name) => name !== 'tests',
        filterFile: (name) => name.endsWith('.js') && !/\.test\.[^.]+$/i.test(name),
      },
    );
    addDiskDirectory(
      entries,
      path.join(displayProfileRoot, 'presentation'),
      'public/display-profile/presentation',
      {
        required: false,
        boundaryRoot: absRoot,
        filterDir: (name) => name !== 'tests',
        filterFile: (name) => (name.endsWith('.js') || name.endsWith('.css')) && !/\.test\.[^.]+$/i.test(name),
      },
    );
  }

  // 5a2. Always package Startup View pure domain contract (<10 KB, zero deps)
  // for BOTH Node server normalization (modules/startup-view/domain) and browser runtime bootstrap (public/startup-view/domain).
  const startupViewDomainDir = path.join(absRoot, 'modules', 'startup-view', 'domain');
  if (existsSync(startupViewDomainDir)) {
    addDiskDirectory(
      entries,
      startupViewDomainDir,
      'modules/startup-view/domain',
      {
        required: false,
        boundaryRoot: absRoot,
        filterDir: (name) => name !== 'tests',
        filterFile: (name) => (name.endsWith('.js') || name.endsWith('.mjs')) && !/\.test\.[^.]+$/i.test(name),
      },
    );
    addDiskDirectory(
      entries,
      startupViewDomainDir,
      'public/startup-view/domain',
      {
        required: false,
        boundaryRoot: absRoot,
        filterDir: (name) => name !== 'tests',
        filterFile: (name) => name.endsWith('.js') && !/\.test\.[^.]+$/i.test(name),
      },
    );
  }

  // 5a3. Always package Communication Device Picker module (domain + presentation JS/CSS, zero deps)
  // so standalone ZIP, Run/Go, and Hardened .exe share 100% parity with Live Builder.
  // view-merge-comm.js statically imports ../modules/comm-device-picker/index.js, so missing directory must fail fast.
  const commDevicePickerRoot = path.join(absRoot, 'modules', 'comm-device-picker');
  addDiskDirectory(
    entries,
    commDevicePickerRoot,
    'modules/comm-device-picker',
    {
      required: true,
      boundaryRoot: absRoot,
      filterDir: (name) => name !== 'tests',
      filterFile: (name) => (name.endsWith('.js') || name.endsWith('.css')) && !/\.test\.[^.]+$/i.test(name),
    },
  );

  // 5b. Optional Build Design (2D/3D Studio) scene, referenced-only assets, pure behavior engine, 3D geometry/walk runtime & offline Three.js
  const includeDesignRuntime = Boolean(designBundle) || subScadaSceneEntries.length > 0 || enabledModuleIds.includes('design-studio');
  if (designBundle) {
    entries.push({
      name: 'data/design-scene.json',
      data: `${JSON.stringify(designBundle.sceneJsonPayload, null, 2)}\n`,
      mtime: now,
    });
    for (const asset of designBundle.assetFiles) {
      entries.push({
        name: asset.zipPath,
        data: asset.buffer,
        mtime: now,
      });
    }
  }
  for (const subSceneEntry of subScadaSceneEntries) {
    entries.push({
      name: subSceneEntry.name,
      data: subSceneEntry.data,
      mtime: now,
    });
  }
  for (const extraAsset of subScadaExtraAssets) {
    entries.push({
      name: extraAsset.zipPath,
      data: extraAsset.buffer,
      mtime: now,
    });
  }
  if (includeDesignRuntime) {
    addDiskFile(
      entries,
      path.join(absRoot, 'modules', 'design-studio', 'domain', 'behaviorEngine.js'),
      'public/design-runtime/behaviorEngine.js',
      { required: true },
    );
    addDiskFile(
      entries,
      path.join(absRoot, 'modules', 'design-studio', 'domain', 'primaryBadgeSelector.js'),
      'public/design-runtime/primaryBadgeSelector.js',
      { required: true },
    );
    addDiskFile(
      entries,
      path.join(absRoot, 'modules', 'design-studio', 'domain', 'legendModel.js'),
      'public/design-runtime/legendModel.js',
      { required: true },
    );
    const geom3dDir = path.join(absRoot, 'modules', '_core', 'geometry3d');
    addDiskDirectory(
      entries,
      geom3dDir,
      'public/design-runtime/geometry3d',
      {
        required: true,
        boundaryRoot: absRoot,
        filterDir: (name) => name !== 'tests',
        filterFile: (name) => name.endsWith('.js') && !/\.test\.[^.]+$/i.test(name),
      },
    );
    addDiskDirectory(
      entries,
      path.join(absRoot, 'modules', '_core', 'walk3d'),
      'public/design-runtime/walk3d',
      {
        required: true,
        boundaryRoot: absRoot,
        filterDir: (name) => name !== 'tests',
        filterFile: (name) => (name.endsWith('.js') || name.endsWith('.css')) && !/\.test\.[^.]+$/i.test(name),
      },
    );
    addDiskDirectory(
      entries,
      path.join(absRoot, 'vendor', 'three'),
      'public/vendor/three',
      {
        required: true,
        boundaryRoot: absRoot,
        filterFile: (name) => !name.endsWith('.test.mjs') && !name.endsWith('.map'),
      },
    );
  }

  // 6. Optional Offline-Ready node_modules bundling (zero-internet plant PCs)
  let bundledNodeModulesFiles = 0;
  if (resolvedMode === 'offline') {
    const nmDir = path.join(absRoot, 'node_modules');
    if (!existsSync(nmDir)) {
      throw new Error('Offline-ready export requested, but node_modules directory was not found in projectRoot.');
    }
    bundledNodeModulesFiles = addDiskDirectory(entries, nmDir, 'node_modules', {
      required: true,
      boundaryRoot: absRoot,
      filterDir: (name) => !OFFLINE_SKIP_DIRS.has(name),
      filterFile: (name) => {
        const lower = name.toLowerCase();
        if (OFFLINE_SKIP_FILES.has(name) || lower.endsWith('.map')) return false;
        if (lower === '.env' || lower.startsWith('.env.')) return false;
        if (lower.includes('vendor-ed25519.key') || lower.includes('ngx-ai.key') || lower.includes('ask-ai-admin.token')) {
          return false;
        }
        return true;
      },
    });
  }

  // Final export security guard: reject .env, private keys, encryption keys, admin tokens, data/private/*, and live API keys!
  assertSafeExportEntries(entries, projectJsonText);

  const zipBuffer = createZipBuffer(entries);
  const filename = `${slug}-scada-runtime.zip`;

  const manifest = {
    schema: 'merge-scada-runtime.v1',
    filename,
    exportedAt,
    exportMode: resolvedMode,
    projectId,
    projectName,
    enabledModules: enabledModuleIds,
    excludedModules: MODULE_CATALOG.map((m) => m.id).filter((id) => !enabledModuleIds.includes(id)),
    enabledPgModules,
    deviceCount: normalizedComm.devices.length,
    tagCount: normalizedComm.mappings.length,
    subScadaCount: subScadasPayload.length,
    entitlementEnforced: Boolean(entitlementSection && entitlementSection.grants.length > 0),
    entitlementKeyFingerprint: entitlementSection?.keyFingerprint || null,
    hasDesignScene: Boolean(designBundle),
    designSceneViewMode: designBundle?.viewMode || null,
    designSceneNodeCount: designBundle?.nodeCount || 0,
    bundledComponentAssetCount: (designBundle?.assetFiles.length || 0) + subScadaExtraAssets.length,
    bundledNodeModulesFiles,
    fileCount: entries.length,
    totalBytes: zipBuffer.length,
  };

  return {
    filename,
    zipBuffer,
    manifest,
    fileCount: entries.length,
    totalBytes: zipBuffer.length,
  };
}
