// Standalone Thin Runtime Adapter for Build Design (2D/3D Studio).
// STRICT CLEAN LAYER: imports ONLY Node built-ins (node:fs, node:path),
// ../_core/httpUtils.mjs, ../_core/moduleContracts.mjs, ./domain/contracts.mjs, and ./domain/behaviorEngine.js.
// ZERO cross-module imports. ZERO SQLite DB access.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { readJsonBody, sendJson } from '../_core/httpUtils.mjs';
import { fallbackStripSecrets, normalizeDesignViewMode } from '../_core/moduleContracts.mjs';
import {
  MODULE_ID,
  MODULE_NAME,
  MODULE_VERSION,
  isDeviceConnectionComplete,
  normalizeFaceplateConfig,
  normalizeMainViewMode,
  resolveAllowedStudioViewModes,
} from './domain/contracts.mjs';
import { extractRuleTagKeys } from './domain/behaviorEngine.js';

const MOUNT_PATH = '/api/modules/design-studio';
const DEFAULT_MAX_SSE_CONNECTIONS = 32;
const DEFAULT_KEEPALIVE_MS = 15_000;
const SSE_MAX_BACKPRESSURE_BYTES = 512 * 1024;
const ALARM_ACK_MAX_BODY_BYTES = 16 * 1024;
const FACEPLATE_EDIT_MAX_BODY_BYTES = 600 * 1024;
const MAX_STANDALONE_ALARM_ACKS = 10_000;

// C-4 (IEC 62443 RBAC): Operators and higher roles may acknowledge ISA-18.2 alarms in standalone runtime;
// viewer/readonly/guest and unauthenticated callers are strictly rejected fail-closed.
const STANDALONE_ACK_ALLOWED_ROLES = new Set(['operator', 'engineer', 'publisher', 'admin', 'administrator']);
const STANDALONE_ADMIN_EDIT_ROLES = new Set(['engineer', 'publisher', 'admin', 'administrator']);
const STANDALONE_ACK_DENIED_ROLES = new Set(['viewer', 'readonly', 'read-only', 'guest', 'anonymous']);

function resolveStandaloneAdminIdentity(req, ctx) {
  const base = resolveStandaloneAckIdentity(req, ctx);
  if (!base.authorized) return { authorized: false, role: base.role, actor: base.actor };
  const user = req?.rbacSession?.user || ctx?.session?.user || ctx?.user || req?.user || null;
  const isAdmin = Boolean(
    user?.is_admin === true ||
    user?.is_admin === 1 ||
    user?.isAdmin === true ||
    req?.rbacSession?.is_admin === true ||
    ctx?.session?.is_admin === true
  );
  if (isAdmin || STANDALONE_ADMIN_EDIT_ROLES.has(base.role)) {
    return { authorized: true, role: base.role || 'admin', actor: base.actor };
  }
  return { authorized: false, role: base.role, actor: base.actor };
}

function resolveStandaloneAckIdentity(req, ctx) {
  // Inspect only server-verified session/user objects (never trust client-spoofable headers or body fields).
  let sessionObj = null;
  if (req?.rbacSession && typeof req.rbacSession === 'object') {
    if (req.rbacSession.authenticated === false || !req.rbacSession.user) {
      return { authorized: false, role: '', actor: '' };
    }
    sessionObj = req.rbacSession;
  } else if (ctx?.session && typeof ctx.session === 'object') {
    if (ctx.session.authenticated === false) {
      return { authorized: false, role: '', actor: '' };
    }
    sessionObj = ctx.session;
  }

  const user = sessionObj?.user || ctx?.user || req?.user || null;
  if (!user && !sessionObj) {
    return { authorized: false, role: '', actor: '' };
  }

  const isAdmin = Boolean(
    user?.is_admin === true ||
    user?.is_admin === 1 ||
    user?.isAdmin === true ||
    sessionObj?.is_admin === true ||
    sessionObj?.isAdmin === true
  );
  const role = String(
    user?.roleName ?? user?.role ?? sessionObj?.roleName ?? sessionObj?.role ?? (isAdmin ? 'admin' : '')
  ).trim().toLowerCase();
  const actor = String(
    user?.username ?? user?.actor ?? user?.name ?? sessionObj?.actor ?? sessionObj?.username ?? (isAdmin ? 'admin' : role)
  ).trim().slice(0, 128) || (isAdmin ? 'admin' : role || 'operator');

  if (isAdmin) {
    return { authorized: true, role: role || 'admin', actor };
  }
  if (!role || STANDALONE_ACK_DENIED_ROLES.has(role) || !STANDALONE_ACK_ALLOWED_ROLES.has(role)) {
    return { authorized: false, role, actor };
  }
  return { authorized: true, role, actor };
}

function normalizeSubPath(req, explicitSubPath) {
  let rawPath = '';
  if (typeof explicitSubPath === 'string' && explicitSubPath.length > 0) {
    rawPath = explicitSubPath;
  } else {
    try {
      const parsed = new URL(req?.url || '/', 'http://127.0.0.1');
      rawPath = parsed.pathname || '/';
    } catch {
      rawPath = '/';
    }
  }

  if (rawPath === MOUNT_PATH || rawPath === `${MOUNT_PATH}/`) {
    return '/';
  }
  if (rawPath.startsWith(`${MOUNT_PATH}/`)) {
    rawPath = rawPath.slice(MOUNT_PATH.length);
  }
  if (!rawPath.startsWith('/')) {
    rawPath = `/${rawPath}`;
  }
  if (rawPath.length > 1 && rawPath.endsWith('/')) {
    rawPath = rawPath.slice(0, -1);
  }
  return rawPath;
}

function safeReadSceneBundle(dataDir) {
  const dir = typeof dataDir === 'string' ? dataDir.trim() : '';
  if (!dir) {
    return { scene: null, components: [], assets: [], projectId: '' };
  }
  const filePath = path.join(dir, 'design-scene.json');
  if (!existsSync(filePath)) {
    return { scene: null, components: [], assets: [], projectId: '' };
  }
  try {
    const rawText = readFileSync(filePath, 'utf8');
    if (!rawText || !rawText.trim()) {
      return { scene: null, components: [], assets: [], projectId: '' };
    }
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { scene: null, components: [], assets: [], projectId: '' };
    }
    if (parsed.scene && typeof parsed.scene === 'object' && !Array.isArray(parsed.scene)) {
      return {
        scene: parsed.scene,
        components: Array.isArray(parsed.components) ? parsed.components : [],
        assets: Array.isArray(parsed.assets) ? parsed.assets : [],
        projectId: typeof parsed.projectId === 'string'
          ? parsed.projectId.trim()
          : (typeof parsed.scene.projectId === 'string' ? parsed.scene.projectId.trim() : ''),
      };
    }
    if (Array.isArray(parsed.nodes) || typeof parsed.id === 'string') {
      return {
        scene: parsed,
        components: Array.isArray(parsed.components) ? parsed.components : [],
        assets: Array.isArray(parsed.assets) ? parsed.assets : [],
        projectId: typeof parsed.projectId === 'string' ? parsed.projectId.trim() : '',
      };
    }
    return { scene: null, components: [], assets: [], projectId: '' };
  } catch {
    return { scene: null, components: [], assets: [], projectId: '' };
  }
}

function addNonEmptyTag(out, raw) {
  if (typeof raw !== 'string') return;
  const trimmed = raw.trim();
  if (trimmed) out.add(trimmed);
}

function collectSceneReferencedTags(scene) {
  const keys = new Set();
  if (!scene || typeof scene !== 'object') return keys;

  for (const b of Array.isArray(scene.bindings) ? scene.bindings : []) {
    addNonEmptyTag(keys, b?.tagKey ?? b?.tag_key);
  }
  for (const e of Array.isArray(scene.edges) ? scene.edges : []) {
    addNonEmptyTag(keys, e?.flowTagKey ?? e?.flow_tag_key);
  }
  const rules = Array.isArray(scene.logicRules)
    ? scene.logicRules
    : (Array.isArray(scene.logic_rules) ? scene.logic_rules : []);
  for (const r of rules) {
    for (const tk of extractRuleTagKeys(r)) {
      addNonEmptyTag(keys, tk);
    }
  }

  return keys;
}

function normalizeCommObject(raw) {
  if (!raw || typeof raw !== 'object') return { devices: [], mappings: [] };
  const inner = raw.config && typeof raw.config === 'object' ? raw.config : raw;
  return {
    devices: Array.isArray(inner.devices) ? inner.devices : [],
    mappings: Array.isArray(inner.mappings) ? inner.mappings : [],
  };
}

function formatTagTelemetryEntry(tagKey, liveTag) {
  if (!liveTag || typeof liveTag !== 'object') {
    return {
      tagKey,
      value: null,
      quality: 'DISCONNECTED',
      timestampMs: null,
      unit: '',
      dataType: '',
      deviceId: '',
      error: '',
    };
  }
  return {
    tagKey,
    value: liveTag.value !== undefined ? liveTag.value : null,
    quality: String(liveTag.quality || 'DISCONNECTED').toUpperCase(),
    timestampMs: liveTag.timestampMs ?? null,
    unit: liveTag.unit || '',
    dataType: liveTag.dataType || '',
    deviceId: liveTag.deviceId || '',
    error: liveTag.error || '',
  };
}

function tagEntrySignature(entry) {
  return JSON.stringify([entry.value, entry.quality, entry.error]);
}

function sendHeadOk(res, contentType = 'application/json; charset=utf-8') {
  if (!res || res.writableEnded || res.destroyed) return;
  res.statusCode = 200;
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.end();
}

/**
 * Create the Design Studio runtime module instance.
 * - In `builder` mode: lightweight no-op (never opens SQLite; lets registry.mjs's existing designStudioMod handle /api/design-studio/*).
 * - In `standalone` mode: read-only scene + live telemetry SSE adapter on /api/modules/design-studio/*.
 */
export function createModule({
  mode = 'builder',
  dataDir = '',
  projectId = '',
  runtimeProjectId = '',
  tagBusProjectId = '',
  tagBus = null,
  featureProjectStore = null,
  getProjectComm = null,
  getProjectMeta = null,
  featureConfig = null,
  onAudit = null,
  keepaliveMs = DEFAULT_KEEPALIVE_MS,
  maxSseConnections = DEFAULT_MAX_SSE_CONNECTIONS,
} = {}) {
  const effectiveMode = String(mode || 'builder').trim().toLowerCase() || 'builder';

  if (effectiveMode !== 'standalone') {
    return {
      id: MODULE_ID,
      mountPath: MOUNT_PATH,
      mode: effectiveMode,
      manifest: {
        id: MODULE_ID,
        name: MODULE_NAME,
        version: MODULE_VERSION,
        mountPath: MOUNT_PATH,
      },
      start() {},
      stop() {},
      dispose() {},
      close() {},
      getHealth() {
        return {
          ok: true,
          id: MODULE_ID,
          version: MODULE_VERSION,
          mode: effectiveMode,
          delegated: true,
        };
      },
      handleHttp() {
        return false;
      },
    };
  }

  // ==================== STANDALONE READ-ONLY OPERATOR ADAPTER ====================
  const bundle = safeReadSceneBundle(dataDir);
  const rawScene = bundle.scene;
  // Normalize and preserve dynamic zone hierarchy fields from bundled data/design-scene.json.
  const mainViewMode = normalizeMainViewMode(rawScene?.mainViewMode ?? rawScene?.main_view_mode, 'cards');
  const zones = Array.isArray(rawScene?.zones) ? rawScene.zones : [];
  const interlinks = Array.isArray(rawScene?.interlinks) ? rawScene.interlinks : [];
  const initialAlarmAcks = Array.isArray(rawScene?.alarmAcks)
    ? rawScene.alarmAcks
    : (Array.isArray(rawScene?.alarm_acks) ? rawScene.alarm_acks : []);
  // C-4: In-memory ISA-18.2 alarm acknowledgement ledger seeded from bundled scene.alarmAcks.
  // Preserves strictly read-only topology while allowing authenticated operators to acknowledge live alarms.
  const standaloneAlarmAcks = new Map();
  for (const ack of initialAlarmAcks) {
    const key = typeof ack?.alarmKey === 'string'
      ? ack.alarmKey.trim()
      : (typeof ack?.alarm_key === 'string' ? ack.alarm_key.trim() : '');
    if (!key) continue;
    standaloneAlarmAcks.set(key, {
      alarmKey: key,
      ackedBy: String(ack.ackedBy ?? ack.acked_by ?? 'operator').trim() || 'operator',
      ackedAt: String(ack.ackedAt ?? ack.acked_at ?? new Date().toISOString()),
    });
  }
  const getCurrentAlarmAcks = () => [...standaloneAlarmAcks.values()];

  const scene = rawScene
    ? {
        ...rawScene,
        mainViewMode,
        zones,
        interlinks,
        alarmAcks: getCurrentAlarmAcks(),
      }
    : null;

  // Overlay any admin-saved runtime faceplate overrides persisted alongside design-scene.json
  const faceplateOverridesPath = typeof dataDir === 'string' && dataDir.trim()
    ? path.join(dataDir.trim(), 'faceplate-overrides.json')
    : '';
  const faceplateOverrides = Object.create(null);
  if (faceplateOverridesPath && existsSync(faceplateOverridesPath)) {
    try {
      const parsedOverrides = JSON.parse(readFileSync(faceplateOverridesPath, 'utf8'));
      if (parsedOverrides && typeof parsedOverrides === 'object' && !Array.isArray(parsedOverrides)) {
        for (const [nid, cfg] of Object.entries(parsedOverrides)) {
          if (nid && cfg && typeof cfg === 'object' && !Array.isArray(cfg)) {
            faceplateOverrides[nid] = cfg;
          }
        }
      }
    } catch {
      // Non-fatal: ignore corrupt overrides file
    }
  }
  if (scene && Array.isArray(scene.nodes)) {
    for (const n of scene.nodes) {
      const nid = String(n?.nodeId || n?.id || '').trim();
      if (!nid || !faceplateOverrides[nid]) continue;
      const baseStyle = n.styleOverrides && typeof n.styleOverrides === 'object' ? n.styleOverrides : {};
      n.styleOverrides = {
        ...baseStyle,
        faceplateConfig: faceplateOverrides[nid],
      };
    }
  }
  const components = bundle.components;
  const assets = bundle.assets;
  const effectiveProjectId = String(
    projectId || runtimeProjectId || tagBusProjectId || bundle.projectId || scene?.projectId || ''
  ).trim();

  const resolveConfiguredFeature = () => {
    if (featureConfig && typeof featureConfig === 'object') {
      return featureConfig;
    }
    if (featureProjectStore && typeof featureProjectStore.getProjectFeatureConfig === 'function' && effectiveProjectId) {
      try {
        const saved = featureProjectStore.getProjectFeatureConfig(effectiveProjectId);
        if (saved?.config && typeof saved.config === 'object') {
          return saved.config;
        }
      } catch {
        // Non-fatal fallback
      }
    }
    return null;
  };

  const resolvedFeature = resolveConfiguredFeature();
  const rawViewMode =
    resolvedFeature?.designStudio?.viewMode ??
    resolvedFeature?.design?.viewMode ??
    scene?.viewMode ??
    scene?.view_mode;
  const viewMode = normalizeDesignViewMode(rawViewMode, 'both');
  const capabilities = resolveAllowedStudioViewModes(viewMode);
  const referencedTags = collectSceneReferencedTags(scene);

  const effectiveKeepaliveMs = Number.isFinite(Number(keepaliveMs)) && Number(keepaliveMs) >= 100
    ? Math.floor(Number(keepaliveMs))
    : DEFAULT_KEEPALIVE_MS;
  const effectiveMaxSse = Number.isFinite(Number(maxSseConnections)) && Number(maxSseConnections) >= 1
    ? Math.floor(Number(maxSseConnections))
    : DEFAULT_MAX_SSE_CONNECTIONS;

  /** @type {Set<{ onFrame: (frame: any, liveByTag: Map<string, any>) => void, cleanup: () => void, close: () => void }>} */
  const activeSseConnections = new Set();
  let busFrameListener = null;
  let disposed = false;

  function attachBusListenerIfNeeded() {
    if (busFrameListener || !tagBus || typeof tagBus.on !== 'function') return;
    busFrameListener = (event) => {
      if (activeSseConnections.size === 0) return;
      try {
        const pid = String(event?.projectId ?? event?.frame?.projectId ?? '').trim();
        if (effectiveProjectId && pid && pid !== effectiveProjectId) return;

        const frame = event?.frame || event;
        const liveByTag = new Map();
        for (const t of frame?.tags || []) {
          if (t?.tag) liveByTag.set(t.tag, t);
        }

        for (const conn of [...activeSseConnections]) {
          conn.onFrame(frame, liveByTag);
        }
      } catch {
        // Keep SSE resilient against malformed upstream frames
      }
    };
    tagBus.on('frame', busFrameListener);
  }

  function detachBusListenerIfIdle() {
    if (!busFrameListener || activeSseConnections.size > 0) return;
    if (tagBus) {
      if (typeof tagBus.off === 'function') {
        tagBus.off('frame', busFrameListener);
      } else if (typeof tagBus.removeListener === 'function') {
        tagBus.removeListener('frame', busFrameListener);
      }
    }
    busFrameListener = null;
  }

  function resolveLiveComm() {
    const deviceMap = new Map();
    const mappingMap = new Map();

    if (typeof getProjectComm === 'function') {
      try {
        const raw = getProjectComm(effectiveProjectId);
        if (raw && typeof raw.then !== 'function') {
          const comm = normalizeCommObject(raw);
          for (const d of comm.devices) {
            if (d?.id) deviceMap.set(d.id, d);
          }
          for (const m of comm.mappings) {
            if (m?.tag) mappingMap.set(m.tag, m);
          }
        }
      } catch {
        // Non-fatal fallback
      }
    }

    if (tagBus && typeof tagBus.getLiveSnapshot === 'function') {
      try {
        const snap = tagBus.getLiveSnapshot(effectiveProjectId);
        for (const d of snap?.devices || []) {
          if (d?.id && !deviceMap.has(d.id)) {
            deviceMap.set(d.id, d);
          }
        }
        for (const t of snap?.tags || []) {
          if (t?.tag && !mappingMap.has(t.tag)) {
            mappingMap.set(t.tag, {
              id: t.mappingId || t.tag,
              tag: t.tag,
              deviceId: t.deviceId || '',
              deviceName: t.deviceName || '',
              protocol: t.protocol || '',
              type: t.dataType || 'number',
              dataType: t.dataType || 'number',
              unit: t.unit || '',
              access: t.access || 'read',
              writeEnabled: Boolean(t.writeEnabled),
              writeMin: t.writeMin ?? null,
              writeMax: t.writeMax ?? null,
              addressDisplay: t.addressDisplay || '',
            });
          }
        }
      } catch {
        // Non-fatal fallback
      }
    }

    const devices = [...deviceMap.values()].map((dev) => {
      const complete = isDeviceConnectionComplete(dev);
      return {
        ...fallbackStripSecrets(dev),
        needsConnectionSetup: !complete,
        configurationStatus: complete ? 'complete' : 'incomplete',
      };
    });

    return {
      devices,
      mappings: [...mappingMap.values()],
    };
  }

  function resolveProjectMetaSafe() {
    if (typeof getProjectMeta !== 'function') return null;
    try {
      const meta = getProjectMeta(effectiveProjectId);
      if (meta && typeof meta.then === 'function') return null;
      return meta || null;
    } catch {
      return null;
    }
  }

  function buildTelemetrySnapshot() {
    let snap = null;
    if (tagBus && typeof tagBus.getLiveSnapshot === 'function') {
      try {
        snap = tagBus.getLiveSnapshot(effectiveProjectId);
      } catch {
        snap = null;
      }
    }

    const liveByTag = new Map();
    for (const t of snap?.tags || []) {
      if (t?.tag) liveByTag.set(t.tag, t);
    }

    const tags = Object.create(null);
    for (const tagKey of referencedTags) {
      tags[tagKey] = formatTagTelemetryEntry(tagKey, liveByTag.get(tagKey) || null);
    }

    return {
      sceneId: scene?.id || null,
      projectId: effectiveProjectId,
      tsMs: snap?.tsMs ?? Date.now(),
      connected: Boolean(tagBus),
      tagCount: referencedTags.size,
      tags,
      devices: Array.isArray(snap?.devices) ? snap.devices : [],
    };
  }

  function openLiveStream(req, res) {
    if (disposed) {
      sendJson(res, 503, {
        ok: false,
        code: 'SERVICE_STOPPED',
        error: 'Design Studio standalone runtime service is stopped.',
      });
      return true;
    }

    if (activeSseConnections.size >= effectiveMaxSse) {
      sendJson(res, 503, {
        ok: false,
        code: 'SSE_CAPACITY_EXCEEDED',
        error: `Maximum concurrent SSE live-stream connections (${effectiveMaxSse}) reached.`,
      });
      return true;
    }

    const initial = buildTelemetrySnapshot();
    const lastSigs = new Map();
    for (const [k, entry] of Object.entries(initial.tags)) {
      lastSigs.set(k, tagEntrySignature(entry));
    }

    let cleaned = false;
    let pingTimer = null;

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      activeSseConnections.delete(connHandle);
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
      detachBusListenerIfIdle();
      req?.off?.('close', cleanup);
      req?.off?.('aborted', cleanup);
      req?.off?.('error', cleanup);
      res?.off?.('close', cleanup);
      res?.off?.('error', cleanup);
    };

    const close = () => {
      cleanup();
      if (res && !res.writableEnded && !res.destroyed) {
        try {
          res.end();
        } catch {
          res.destroy?.();
        }
      }
    };

    const safeWrite = (chunk) => {
      if (cleaned || !res || res.writableEnded || res.destroyed) {
        cleanup();
        return;
      }
      if (Number(res.writableLength || 0) > SSE_MAX_BACKPRESSURE_BYTES) {
        close();
        return;
      }
      try {
        res.write(chunk);
      } catch {
        close();
      }
    };

    const onFrame = (frame, liveByTag) => {
      if (cleaned) return;
      const dirtyTags = Object.create(null);
      let dirtyCount = 0;
      for (const tagKey of referencedTags) {
        const entry = formatTagTelemetryEntry(tagKey, liveByTag.get(tagKey) || null);
        const sig = tagEntrySignature(entry);
        if (lastSigs.get(tagKey) !== sig) {
          lastSigs.set(tagKey, sig);
          dirtyTags[tagKey] = entry;
          dirtyCount += 1;
        }
      }

      if (dirtyCount > 0) {
        safeWrite(`event: delta\ndata: ${JSON.stringify({
          sceneId: scene?.id || null,
          projectId: effectiveProjectId,
          tsMs: frame?.tsMs ?? Date.now(),
          tags: dirtyTags,
          devices: Array.isArray(frame?.devices) ? frame.devices : [],
        })}\n\n`);
      }
    };

    const connHandle = { onFrame, cleanup, close };

    activeSseConnections.add(connHandle);
    attachBusListenerIfNeeded();

    req?.on?.('close', cleanup);
    req?.on?.('aborted', cleanup);
    req?.on?.('error', cleanup);
    res?.on?.('close', cleanup);
    res?.on?.('error', cleanup);

    if (req?.destroyed || res?.destroyed || res?.writableEnded) {
      cleanup();
      return true;
    }

    try {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        'X-Content-Type-Options': 'nosniff',
      });
    } catch {
      cleanup();
      return true;
    }

    safeWrite(`event: snapshot\ndata: ${JSON.stringify(initial)}\n\n`);

    if (!cleaned) {
      pingTimer = setInterval(() => {
        safeWrite(`: ping ${Date.now()}\n\n`);
      }, effectiveKeepaliveMs);
      pingTimer.unref?.();
    }

    return true;
  }

  function closeAllStreams() {
    for (const conn of [...activeSseConnections]) {
      conn.close();
    }
    activeSseConnections.clear();
  }

  function start() {
    disposed = false;
    if (typeof onAudit === 'function') {
      try {
        onAudit('DESIGN_STUDIO_STANDALONE_STARTED', `projectId=${effectiveProjectId || 'default'} viewMode=${viewMode}`);
      } catch {
        // Non-fatal
      }
    }
  }

  function stop() {
    closeAllStreams();
  }

  function dispose() {
    disposed = true;
    closeAllStreams();
  }

  function getHealth() {
    return {
      ok: !disposed,
      id: MODULE_ID,
      version: MODULE_VERSION,
      mode: 'standalone',
      hasScene: Boolean(scene),
      viewMode,
      capabilities,
      referencedTagCount: referencedTags.size,
      activeSseConnections: activeSseConnections.size,
    };
  }

  async function handleAlarmAck(req, res, ctx) {
    if (disposed) {
      sendJson(res, 503, {
        ok: false,
        code: 'SERVICE_STOPPED',
        error: 'Design Studio standalone runtime service is stopped.',
      });
      return true;
    }

    // C-4: Enforce IEC 62443 RBAC from verified standalone session before parsing payload.
    const identity = resolveStandaloneAckIdentity(req, ctx);
    if (!identity.authorized) {
      sendJson(res, 403, {
        ok: false,
        code: 'FORBIDDEN',
        error: 'IEC 62443 RBAC denied: authenticated operator, engineer, publisher, or admin role is required to acknowledge alarms.',
      });
      return true;
    }

    let body;
    try {
      body = await readJsonBody(req, ALARM_ACK_MAX_BODY_BYTES);
    } catch (err) {
      const status = Number.isInteger(err?.status) && err.status >= 400 && err.status < 600 ? err.status : 400;
      sendJson(res, status, {
        ok: false,
        code: err?.code || 'INVALID_JSON',
        error: err?.message || 'Invalid JSON request body.',
      });
      return true;
    }

    const rawKey = body?.alarmKey ?? body?.alarm_key;
    const alarmKey = typeof rawKey === 'string' ? rawKey.trim() : '';
    if (!alarmKey || alarmKey.length > 256) {
      sendJson(res, 400, {
        ok: false,
        code: 'INVALID_ALARM_KEY',
        error: 'alarmKey must be a non-empty string up to 256 characters.',
      });
      return true;
    }

    const ackedBy = identity.actor;
    const ackedAt = new Date().toISOString();
    if (!standaloneAlarmAcks.has(alarmKey) && standaloneAlarmAcks.size >= MAX_STANDALONE_ALARM_ACKS) {
      const oldestKey = standaloneAlarmAcks.keys().next().value;
      if (oldestKey !== undefined) standaloneAlarmAcks.delete(oldestKey);
    }
    standaloneAlarmAcks.set(alarmKey, { alarmKey, ackedBy, ackedAt });
    const currentAlarmAcks = getCurrentAlarmAcks();

    if (typeof onAudit === 'function') {
      try {
        onAudit('DESIGN_ZONE_ALARM_ACK', `alarmKey=${alarmKey} ackedBy=${ackedBy} role=${identity.role}`);
      } catch {
        // Non-fatal
      }
    }

    sendJson(res, 200, {
      ok: true,
      alarmKey,
      ackedBy,
      ackedAt,
      alarmAcks: currentAlarmAcks,
    });
    return true;
  }

  async function handleStandaloneFaceplateSave(req, res, nodeId, ctx) {
    if (disposed) {
      sendJson(res, 503, {
        ok: false,
        code: 'SERVICE_STOPPED',
        error: 'Design Studio standalone runtime service is stopped.',
      });
      return true;
    }

    const identity = resolveStandaloneAdminIdentity(req, ctx);
    if (!identity.authorized) {
      sendJson(res, 403, {
        ok: false,
        code: 'FORBIDDEN',
        error: 'IEC 62443 RBAC denied: Admin or Engineer role is required to edit faceplate configuration.',
      });
      return true;
    }

    if (!scene || !Array.isArray(scene.nodes)) {
      sendJson(res, 404, {
        ok: false,
        code: 'DESIGN_SCENE_NOT_FOUND',
        error: 'No design scene is loaded in this runtime.',
      });
      return true;
    }

    const targetNode = scene.nodes.find((n) => String(n?.nodeId || n?.id || '') === String(nodeId));
    if (!targetNode) {
      sendJson(res, 404, {
        ok: false,
        code: 'NODE_NOT_FOUND',
        error: `Component "${nodeId}" not found in runtime scene.`,
      });
      return true;
    }

    let body;
    try {
      body = await readJsonBody(req, FACEPLATE_EDIT_MAX_BODY_BYTES);
    } catch (err) {
      const status = Number.isInteger(err?.status) && err.status >= 400 && err.status < 600 ? err.status : 400;
      sendJson(res, status, {
        ok: false,
        code: err?.code || 'INVALID_JSON',
        error: err?.message || 'Invalid JSON request body.',
      });
      return true;
    }

    const rawCfgCandidate = body?.faceplateConfig && typeof body.faceplateConfig === 'object' && !Array.isArray(body.faceplateConfig)
      ? body.faceplateConfig
      : body;
    const rawCfg = rawCfgCandidate && typeof rawCfgCandidate === 'object' && !Array.isArray(rawCfgCandidate)
      ? rawCfgCandidate
      : {};
    const comm = resolveLiveComm();
    const prevCfg = targetNode.styleOverrides?.faceplateConfig || null;
    const prevAudit = Array.isArray(prevCfg?.auditTrail) ? prevCfg.auditTrail : [];
    const nowTs = new Date().toISOString();
    const normalized = normalizeFaceplateConfig(
      {
        ...rawCfg,
        updatedAt: nowTs,
        updatedBy: identity.actor,
        auditTrail: [
          ...prevAudit,
          {
            ts: nowTs,
            actor: identity.actor,
            role: identity.role,
            action: 'ADMIN_CONFIG_SAVE',
            summary: typeof body?.auditSummary === 'string' && body.auditSummary.trim()
              ? body.auditSummary.trim().slice(0, 240)
              : `Updated faceplate (${rawCfg?.profile || prevCfg?.profile || 'vfd'}) in runtime`,
          },
        ],
      },
      { node: targetNode, devices: comm.devices, tags: comm.mappings }
    );

    const prevStyle = targetNode.styleOverrides && typeof targetNode.styleOverrides === 'object'
      ? targetNode.styleOverrides
      : {};
    targetNode.styleOverrides = {
      ...prevStyle,
      faceplateConfig: normalized,
    };

    faceplateOverrides[String(nodeId)] = normalized;
    if (faceplateOverridesPath) {
      try {
        mkdirSync(path.dirname(faceplateOverridesPath), { recursive: true });
        writeFileSync(faceplateOverridesPath, JSON.stringify(faceplateOverrides, null, 2), 'utf8');
      } catch {
        // Non-fatal: keep in-memory override active if disk is read-only
      }
    }

    if (typeof onAudit === 'function') {
      try {
        onAudit('DESIGN_FACEPLATE_UPDATED', `nodeId=${nodeId} profile=${normalized.profile} actor=${identity.actor} role=${identity.role}`);
      } catch {
        // Non-fatal
      }
    }

    sendJson(res, 200, {
      ok: true,
      nodeId: String(nodeId),
      faceplateConfig: normalized,
      node: targetNode,
    });
    return true;
  }

  function handleHttp(req, res, explicitSubPath, _url, ctx) {
    const method = String(req?.method || 'GET').toUpperCase();
    const subPath = normalizeSubPath(req, explicitSubPath);

    // C-4: Permit POST /alarms/ack ONLY for ISA-18.2 alarm acknowledgement; all other mutations stay 405 read-only.
    if (subPath === '/alarms/ack') {
      if (method !== 'POST') {
        res.setHeader('Allow', 'POST');
        sendJson(res, 405, {
          ok: false,
          code: 'METHOD_NOT_ALLOWED',
          error: 'Method not allowed. Use POST /alarms/ack to acknowledge an alarm.',
        });
        return true;
      }
      return handleAlarmAck(req, res, ctx);
    }

    // Admin-only audited faceplate configuration save in standalone/.exe runtime (supports dynamic KPIs, commands & setpoints)
    const fpMatch = subPath.match(/^\/nodes\/([^/]+)\/faceplate$/);
    if (fpMatch) {
      if (method !== 'PUT' && method !== 'POST') {
        res.setHeader('Allow', 'PUT, POST');
        sendJson(res, 405, {
          ok: false,
          code: 'METHOD_NOT_ALLOWED',
          error: 'Method not allowed. Use PUT /nodes/:nodeId/faceplate.',
        });
        return true;
      }
      let decodedNodeId;
      try {
        decodedNodeId = decodeURIComponent(fpMatch[1]);
      } catch {
        sendJson(res, 400, { ok: false, code: 'INVALID_NODE_ID', error: 'Malformed nodeId.' });
        return true;
      }
      return handleStandaloneFaceplateSave(req, res, decodedNodeId, ctx);
    }

    if (method !== 'GET' && method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      sendJson(res, 405, {
        ok: false,
        code: 'METHOD_NOT_ALLOWED',
        error: 'Method not allowed. Standalone design runtime is read-only.',
      });
      return true;
    }

    if (subPath === '/status') {
      if (method === 'HEAD') {
        sendHeadOk(res);
        return true;
      }
      sendJson(res, 200, {
        ok: true,
        id: MODULE_ID,
        mode: 'standalone',
        hasScene: Boolean(scene),
        viewMode,
        capabilities,
      });
      return true;
    }

    if (subPath === '/scene') {
      if (method === 'HEAD') {
        sendHeadOk(res);
        return true;
      }
      const comm = resolveLiveComm();
      const projectMeta = resolveProjectMetaSafe();
      const currentAlarmAcks = getCurrentAlarmAcks();
      const liveScene = scene ? { ...scene, alarmAcks: currentAlarmAcks } : null;
      sendJson(res, 200, {
        ok: true,
        projectId: effectiveProjectId,
        scene: liveScene,
        mainViewMode,
        zones,
        interlinks,
        alarmAcks: currentAlarmAcks,
        components,
        assets,
        devices: comm.devices,
        mappings: comm.mappings,
        ...(projectMeta ? { projectMeta } : {}),
        designFeature: {
          configured: true,
          enabled: true,
          viewMode,
          capabilities,
        },
      });
      return true;
    }

    // Read-only dynamic zone hierarchy endpoint for standalone sidebar sub-tree & operator navigation.
    if (subPath === '/zones') {
      if (method === 'HEAD') {
        sendHeadOk(res);
        return true;
      }
      sendJson(res, 200, {
        ok: true,
        mainViewMode,
        zones,
        interlinks,
        alarmAcks: getCurrentAlarmAcks(),
      });
      return true;
    }

    if (subPath === '/live-stream') {
      if (method === 'HEAD') {
        sendHeadOk(res, 'text/event-stream; charset=utf-8');
        return true;
      }
      return openLiveStream(req, res);
    }

    return false;
  }

  return {
    id: MODULE_ID,
    mountPath: MOUNT_PATH,
    mode: 'standalone',
    manifest: {
      id: MODULE_ID,
      name: MODULE_NAME,
      version: MODULE_VERSION,
      mountPath: MOUNT_PATH,
    },
    start,
    stop,
    dispose,
    close: dispose,
    getHealth,
    handleHttp,
  };
}

export default createModule;
