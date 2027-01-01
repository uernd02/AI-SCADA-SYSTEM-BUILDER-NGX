// Application Service Layer (Single Source of Truth for REST & MCP) for Build Design (2D/3D Studio).
// Strictly coordinates domain validators, SQLite repository, tagBus, componentService, and audit hooks.

import { randomBytes, randomUUID } from 'node:crypto';
import { createHttpError } from '../../_core/httpUtils.mjs';
import {
  DEFAULT_LAYER,
  MODULE_ID,
  MODULE_VERSION,
  isDeviceConnectionComplete,
  isViewerRole,
  isWritableAccess,
  normalizeDeviceIds,
  normalizeFeatureViewMode,
  normalizeMainViewMode,
  normalizeRole,
  resolveAllowedStudioViewModes,
} from '../domain/contracts.mjs';
import { extractRuleTagKeys } from '../domain/behaviorEngine.js';
import {
  MAIN_VIEW_MODE_SET,
  computeDefaultZoneCardPositions,
  computeDefaultZoneTransforms3d,
  computeZoneAlarmRollup,
  deriveInterZoneLinks,
  evaluateZoneCardKpis,
  validateInterlinkInput,
  validateMainZoneLayoutsInput,
  validateZoneInput,
  validateZonesSetupInput,
} from '../domain/zoneEngine.js';
import {
  computeAutoBindings,
  evaluateWriteGuard,
  validateBindingInput,
  validateBlueprintInput,
  validateEdgeInput,
  validateLayerInput,
  validateLogicRuleInput,
  validateNodeInput,
  validateSceneInput,
  validateSceneGraph,
  validateWriteRequest,
} from '../domain/validators.mjs';
import { createDesignDb } from '../repository/designDb.mjs';
import { createDesignRepository } from '../repository/designRepository.mjs';

const SBO_TOKEN_TTL_MS = 30_000;
const MAX_SBO_TOKENS = 2048;

function assertValidation(result, defaultMessage = 'Validation failed.') {
  if (result.ok) return result.value;
  const first = result.errors?.[0];
  throw createHttpError(400, first?.message || defaultMessage, {
    code: first?.code || 'VALIDATION_ERROR',
    details: result.errors || [],
  });
}

function normalizeCommObject(raw) {
  if (!raw || typeof raw !== 'object') return { devices: [], mappings: [] };
  const inner = raw.config && typeof raw.config === 'object' ? raw.config : raw;
  return {
    devices: Array.isArray(inner.devices) ? inner.devices : [],
    mappings: Array.isArray(inner.mappings) ? inner.mappings : [],
  };
}

function buildSceneSnapshot(scene) {
  return {
    name: scene.name,
    isaProfile: scene.isaProfile,
    viewMode: scene.viewMode || 'split',
    // H-5: Persist mainViewMode, zones, and explicit interlinks in every revision snapshot for lossless rollback.
    mainViewMode: normalizeMainViewMode(scene.mainViewMode, 'cards'),
    gridConfig: scene.gridConfig,
    layers: (scene.layers || []).map((l) => ({
      id: l.id,
      layerKey: l.layerKey,
      name: l.name,
      elevationM: l.elevationM,
      visible: l.visible,
      sortOrder: l.sortOrder,
    })),
    nodes: (scene.nodes || []).map((n) => ({
      nodeId: n.nodeId,
      componentId: n.componentId,
      deviceId: n.deviceId,
      deviceIds: Array.isArray(n.deviceIds)
        ? n.deviceIds
        : (n.deviceId ? [n.deviceId] : []),
      layerId: n.layerId,
      label: n.label,
      pos2d: n.pos2d,
      transform3d: n.transform3d,
      styleOverrides: n.styleOverrides,
      locked: n.locked,
    })),
    edges: (scene.edges || []).map((e) => ({
      edgeId: e.edgeId,
      fromNodeId: e.fromNodeId,
      fromPortKey: e.fromPortKey,
      toNodeId: e.toNodeId,
      toPortKey: e.toPortKey,
      medium: e.medium,
      waypoints2d: e.waypoints2d,
      waypoints3d: e.waypoints3d,
      flowTagKey: e.flowTagKey,
    })),
    bindings: (scene.bindings || []).map((b) => ({
      bindingId: b.bindingId,
      nodeId: b.nodeId,
      roleKey: b.roleKey,
      tagKey: b.tagKey,
      partKey: b.partKey,
      behaviorType: b.behaviorType,
      config: b.config,
      writeGuard: b.writeGuard,
    })),
    logicRules: (scene.logicRules || []).map((r) => ({
      ruleId: r.ruleId,
      nodeId: r.nodeId,
      name: r.name,
      category: r.category,
      triggerEvent: r.triggerEvent || r.trigger || 'on_tag_change',
      enabled: r.enabled !== false,
      sortOrder: Number(r.sortOrder ?? 0),
      variables: Array.isArray(r.variables) ? r.variables : [],
      ...(r.hysteresis ? { hysteresis: r.hysteresis } : {}),
      branches: Array.isArray(r.branches) ? r.branches : [],
      actions: Array.isArray(r.actions) ? r.actions : [],
    })),
    zones: (scene.zones || []).map((z) => ({
      zoneId: z.zoneId,
      layerId: z.layerId ?? null,
      zoneKey: z.zoneKey,
      name: z.name,
      zoneOrder: Number(z.zoneOrder ?? 0),
      publishedToMain: Boolean(z.publishedToMain),
      mainPos2d: z.mainPos2d || {},
      mainTransform3d: z.mainTransform3d || {},
      cardConfig: z.cardConfig || { kpis: [] },
    })),
    interlinks: (scene.interlinks || []).map((il) => ({
      linkId: il.linkId,
      fromZoneId: il.fromZoneId,
      toZoneId: il.toZoneId,
      medium: il.medium || 'fluid',
      label: il.label ?? '',
    })),
  };
}

function collectReferencedTags(scene) {
  const keys = new Set();
  for (const b of scene.bindings || []) {
    if (b?.tagKey) keys.add(b.tagKey);
  }
  for (const e of scene.edges || []) {
    if (e?.flowTagKey) keys.add(e.flowTagKey);
  }
  for (const r of scene.logicRules || []) {
    const ruleTags = extractRuleTagKeys(r);
    for (const tk of ruleTags) keys.add(tk);
  }
  return keys;
}

function formatTagTelemetryEntry(tagKey, liveTag) {
  if (!liveTag) {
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

/**
 * Create the Design Studio application service.
 * Works 100% standalone (all external dependencies optional) and mounts cleanly inside MERGE SCADA.
 *
 * @param {{
 *   dataDir?: string,
 *   dbPath?: string,
 *   tagBus?: any,
 *   getProjectComm?: ((projectId: string) => any) | null,
 *   getProjectMeta?: ((projectId: string) => any) | null,
 *   getProjectFeatureConfig?: ((projectId: string) => any) | null,
 *   saveDesignFeatureMode?: ((projectId: string, payload: { enabled: boolean, viewMode: string, actor?: string }) => any) | null,
 *   componentService?: any,
 *   onAudit?: ((action: string, detail: string, meta?: Record<string, any>) => void) | null,
 * }} [options]
 */
export function createDesignStudioService({
  dataDir,
  dbPath,
  tagBus = null,
  getProjectComm = null,
  getProjectMeta = null,
  getProjectFeatureConfig = null,
  saveDesignFeatureMode = null,
  componentService = null,
  onAudit = null,
  strictSbo = false,
} = {}) {
  const designDb = createDesignDb({ dataDir, dbPath });
  const repo = createDesignRepository(designDb);

  // Per-scene referenced tag key cache to prevent per-frame SQLite queries on SSE streams
  const sceneTagSetCache = new Map(); // sceneId -> Set<string>
  // Server-authoritative short-lived (30s) single-use SBO tokens
  const sboTokens = new Map(); // token -> { actor, role, sceneId, bindingId, nodeId, tagKey, value, expiresAt }
  // Per-(sceneId, bindingId, tagKey) write cooldown timestamps
  const lastWriteAtByKey = new Map();

  function invalidateSceneTagCache(sceneId) {
    if (sceneId) {
      sceneTagSetCache.delete(String(sceneId));
    }
  }

  function getCachedReferencedTags(sceneId) {
    const sid = String(sceneId || '').trim();
    if (!sid) return null;
    if (sceneTagSetCache.has(sid)) {
      return sceneTagSetCache.get(sid);
    }
    const full = repo.getSceneFull(sid);
    if (!full) return null;
    const tagSet = collectReferencedTags(full);
    sceneTagSetCache.set(sid, tagSet);
    return tagSet;
  }

  function pruneExpiredSboTokens(nowMs = Date.now()) {
    for (const [tok, rec] of sboTokens.entries()) {
      if (!rec || rec.expiresAt <= nowMs) {
        sboTokens.delete(tok);
      }
    }
  }

  function emitAudit(projectId, action, detail, meta = {}) {
    let logged = false;
    if (typeof onAudit === 'function') {
      try {
        onAudit(action, detail, { projectId, module: MODULE_ID, ...meta });
        logged = true;
      } catch {
        // Never allow audit hook failure to break operational calls.
      }
    }
    if (tagBus && typeof tagBus.emitEvent === 'function') {
      try {
        tagBus.emitEvent(projectId || '', {
          category: 'DESIGN_STUDIO',
          action,
          detail,
          source: MODULE_ID,
          ...meta,
        });
        logged = true;
      } catch {
        // Never allow event bus emit failure to break operational calls.
      }
    }
    return logged;
  }

  function requireSceneMeta(sceneId) {
    const sid = String(sceneId || '').trim();
    if (!sid) {
      throw createHttpError(400, 'sceneId is required.', { code: 'SCENE_ID_REQUIRED' });
    }
    const meta = repo.getSceneMeta(sid);
    if (!meta) {
      throw createHttpError(404, `Scene "${sid}" was not found.`, { code: 'SCENE_NOT_FOUND', sceneId: sid });
    }
    return meta;
  }

  function requireSceneFull(sceneId) {
    const sid = String(sceneId || '').trim();
    if (!sid) {
      throw createHttpError(400, 'sceneId is required.', { code: 'SCENE_ID_REQUIRED' });
    }
    const full = repo.getSceneFull(sid);
    if (!full) {
      throw createHttpError(404, `Scene "${sid}" was not found.`, { code: 'SCENE_NOT_FOUND', sceneId: sid });
    }
    return full;
  }

  function health() {
    const stats = designDb.getStats();
    return {
      ok: true,
      status: 'running',
      module: MODULE_ID,
      version: MODULE_VERSION,
      db: 'ok',
      sceneCount: repo.countScenes(),
      dbStats: stats,
    };
  }

  function listScenes({ projectId = '' } = {}) {
    return repo.listScenes({ projectId: String(projectId || '').trim() });
  }

  function getScene(sceneId) {
    const sid = String(sceneId || '').trim();
    if (!sid) {
      throw createHttpError(400, 'sceneId is required.', { code: 'SCENE_ID_REQUIRED' });
    }
    ensureZonesFromLayersIfEmpty(sid);
    return requireSceneFull(sid);
  }

  function createScene(payload) {
    const valid = assertValidation(validateSceneInput(payload, { partial: false }));

    const scene = repo.runInTx(() => {
      const created = repo.createScene(valid);
      const initialLayers = Array.isArray(payload?.layers) && payload.layers.length > 0
        ? payload.layers.map((l) => assertValidation(validateLayerInput(l)))
        : [{ ...DEFAULT_LAYER }];

      for (const layer of initialLayers) {
        repo.upsertLayer(created.id, layer);
      }

      const full = repo.getSceneFull(created.id);
      repo.insertRevision(created.id, {
        revisionNumber: 1,
        author: String(payload?.author || 'system'),
        comment: 'Initial scene created',
        snapshot: buildSceneSnapshot(full),
      });
      return repo.getSceneFull(created.id);
    });

    emitAudit(scene.projectId, 'SCENE_CREATED', `Created scene "${scene.name}" (${scene.id})`, {
      sceneId: scene.id,
    });
    return scene;
  }

  const ALLOWED_SCENE_WRITE_ROLES = new Set(['admin', 'administrator', 'engineer', 'publisher']);
  const ALLOWED_ALARM_ACK_ROLES = new Set(['operator', 'engineer', 'admin', 'administrator']);

  function assertWriteRole(ctx = {}) {
    if (!ctx || typeof ctx !== 'object') return;
    if (ctx.is_admin === true || ctx.isAdmin === true) return;
    const rawRole = ctx.role ?? ctx.user?.role;
    if (rawRole === undefined || rawRole === null || rawRole === '') return;
    const normRole = normalizeRole(rawRole);
    if (!normRole || isViewerRole(normRole) || !ALLOWED_SCENE_WRITE_ROLES.has(normRole)) {
      throw createHttpError(
        403,
        `IEC 62443 RBAC denied: role "${normRole || 'unknown'}" is not authorized for Design Studio engineering writes.`,
        { code: 'FORBIDDEN', role: normRole }
      );
    }
  }

  function assertAckRole(ctx = {}) {
    if (!ctx || typeof ctx !== 'object') return;
    if (ctx.is_admin === true || ctx.isAdmin === true) return;
    const rawRole = ctx.role ?? ctx.user?.role;
    if (rawRole === undefined || rawRole === null || rawRole === '') return;
    const normRole = normalizeRole(rawRole);
    if (!normRole || isViewerRole(normRole) || !ALLOWED_ALARM_ACK_ROLES.has(normRole)) {
      throw createHttpError(
        403,
        `IEC 62443 RBAC denied: role "${normRole || 'unknown'}" is not authorized to acknowledge alarms.`,
        { code: 'FORBIDDEN', role: normRole }
      );
    }
  }

  /**
   * Safe idempotent auto-migration: when an existing layered scene has 0 rows in
   * `design_zones` AND at least one layer with >0 nodes, promote each populated
   * layer into a published Zone Sub-Page (Single Source of Truth — zero copied nodes!).
   * Blank / 0-node scenes remain at 0 sub-zones until the user configures 1..N zones.
   */
  function ensureZonesFromLayersIfEmpty(sceneId) {
    const sid = String(sceneId || '').trim();
    if (!sid) return [];
    const existingMeta = repo.getSceneMeta(sid);
    if (!existingMeta) return [];

    const existingZones = repo.listZones(sid);
    if (existingZones.length > 0) return existingZones;

    const layers = repo.listLayers(sid);
    if (layers.length === 0) return [];

    const nodes = repo.listNodes(sid);
    if (nodes.length === 0) return [];

    const nodesByLayer = new Map();
    for (const n of nodes) {
      if (!n?.layerId) continue;
      if (!nodesByLayer.has(n.layerId)) nodesByLayer.set(n.layerId, []);
      nodesByLayer.get(n.layerId).push(n);
    }

    const populatedLayers = layers
      .filter((l) => (nodesByLayer.get(l.id)?.length || 0) > 0)
      .sort((a, b) => (Number(a.sortOrder ?? 0) - Number(b.sortOrder ?? 0)));

    if (populatedLayers.length === 0) return [];

    const bindings = repo.listBindings(sid);
    const bindingsByNode = new Map();
    for (const b of bindings) {
      if (!bindingsByNode.has(b.nodeId)) bindingsByNode.set(b.nodeId, []);
      bindingsByNode.get(b.nodeId).push(b);
    }

    const comm = getProjectDevicesAndTags(existingMeta.projectId);
    const unitByTag = new Map();
    for (const m of comm.mappings || []) {
      if (m?.tag && m?.unit) unitByTag.set(m.tag, String(m.unit));
    }

    const cardPositions = computeDefaultZoneCardPositions(populatedLayers, 1920, 1080);
    const transforms3d = computeDefaultZoneTransforms3d(populatedLayers);

    const createdZones = repo.runInTx(() => {
      // Double-check inside tx to keep migration race-free
      const again = repo.listZones(sid);
      if (again.length > 0) return again;

      const out = [];
      for (let i = 0; i < populatedLayers.length; i++) {
        const layer = populatedLayers[i];
        const layerNodes = nodesByLayer.get(layer.id) || [];

        // Auto-suggest up to 4 real KPI tags from bindings belonging to nodes on this layer
        const kpis = [];
        const seenTags = new Set();
        for (const n of layerNodes) {
          for (const b of bindingsByNode.get(n.nodeId) || []) {
            if (kpis.length >= 4) break;
            if (!b?.tagKey || seenTags.has(b.tagKey)) continue;
            seenTags.add(b.tagKey);
            kpis.push({
              id: `kpi_${kpis.length + 1}`,
              label: b.roleKey ? String(b.roleKey).replace(/[_-]+/g, ' ') : b.tagKey,
              tagKey: b.tagKey,
              unit: unitByTag.get(b.tagKey) || '',
              decimals: null,
              group: '',
            });
          }
          if (kpis.length >= 4) break;
        }

        const pos = cardPositions[i] || { x: 80 + i * 336, y: 80, width: 300, height: 210 };
        const t3d = transforms3d[i] || { position: [i * 18, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };

        const zone = repo.upsertZone(sid, {
          layerId: layer.id,
          zoneKey: layer.layerKey || `zone-${i + 1}`,
          name: layer.name || `Zone ${i + 1}`,
          zoneOrder: i,
          publishedToMain: true,
          mainPos2d: { x: pos.x, y: pos.y, width: pos.width, height: pos.height },
          mainTransform3d: { position: t3d.position, rotation: t3d.rotation, scale: t3d.scale },
          cardConfig: { kpis },
        });
        out.push(zone);
      }
      return out;
    });

    if (createdZones.length > 0) {
      emitAudit(
        existingMeta.projectId,
        'ZONES_AUTO_MIGRATED',
        `Auto-migrated ${createdZones.length} populated layer(s) into published Zone Sub-Pages for scene ${sid}`,
        { sceneId: sid, zoneCount: createdZones.length }
      );
    }
    return createdZones;
  }

  function isSceneModeAllowedByCapabilities(sceneMode, capabilities) {
    const mode = String(sceneMode || '').trim().toLowerCase();
    if (mode === '2d') return Boolean(capabilities?.allow2d);
    if (mode === '3d') return Boolean(capabilities?.allow3d);
    if (mode === 'split') return Boolean(capabilities?.allowSplit);
    return false;
  }

  function getProjectDesignFeature(projectId) {
    const pid = String(projectId || '').trim();
    let raw = null;
    if (pid && typeof getProjectFeatureConfig === 'function') {
      try {
        const res = getProjectFeatureConfig(pid);
        if (res && typeof res === 'object' && typeof res.then !== 'function') {
          raw = res;
        }
      } catch {
        raw = null;
      }
    }
    const configured = Boolean(raw?.configured);
    const enabled = raw?.enabled === true;
    const viewMode = normalizeFeatureViewMode(raw?.viewMode, 'both');
    const configRevision = Number.isFinite(Number(raw?.configRevision)) ? Number(raw.configRevision) : 0;
    return {
      configured,
      enabled,
      viewMode,
      configRevision,
      capabilities: resolveAllowedStudioViewModes(viewMode),
    };
  }

  function maybeAutoEnableDesignFeature(meta, ctx = {}, reason = 'scene authoring') {
    if (typeof saveDesignFeatureMode !== 'function' || !meta?.projectId) return null;
    const current = getProjectDesignFeature(meta.projectId);
    if (current.enabled === true) return current;
    const compatibleViewMode = normalizeFeatureViewMode(current.viewMode, 'both');
    const actor = String(ctx?.actor || ctx?.user?.username || 'engineer').trim() || 'engineer';
    const safeReason = String(reason || 'scene authoring').trim() || 'scene authoring';
    try {
      const saved = saveDesignFeatureMode(meta.projectId, {
        enabled: true,
        viewMode: compatibleViewMode,
        actor,
      });
      const resolvedViewMode = normalizeFeatureViewMode(saved?.viewMode ?? compatibleViewMode, 'both');
      emitAudit(
        meta.projectId,
        'DESIGN_FEATURE_AUTO_ENABLED',
        `Auto-enabled Design Studio feature (${resolvedViewMode}) on ${safeReason} for project "${meta.projectId}"`,
        { sceneId: meta.id, viewMode: resolvedViewMode, actor, reason: safeReason }
      );
      return {
        configured: Boolean(saved?.configured ?? true),
        enabled: saved?.enabled !== false,
        viewMode: resolvedViewMode,
        configRevision: Number.isFinite(Number(saved?.configRevision)) ? Number(saved.configRevision) : 0,
        capabilities: resolveAllowedStudioViewModes(resolvedViewMode),
      };
    } catch {
      return null;
    }
  }

  function setProjectFeatureMode(projectId, { enabled = true, viewMode = 'both' } = {}, ctx = {}) {
    assertWriteRole(ctx);
    const pid = String(projectId || '').trim();
    if (!pid) {
      throw createHttpError(400, 'projectId is required.', { code: 'PROJECT_ID_REQUIRED' });
    }
    const normalizedMode = normalizeFeatureViewMode(viewMode, 'both');
    const nextEnabled = Boolean(enabled);
    const actor = String(ctx?.actor || ctx?.user?.username || 'engineer').trim() || 'engineer';

    let saved = null;
    if (typeof saveDesignFeatureMode === 'function') {
      saved = saveDesignFeatureMode(pid, {
        enabled: nextEnabled,
        viewMode: normalizedMode,
        actor,
      });
    }

    const effectiveViewMode = normalizeFeatureViewMode(saved?.viewMode ?? normalizedMode, 'both');
    const effectiveEnabled = saved && saved.enabled !== undefined ? saved.enabled === true : nextEnabled;
    const designFeature = {
      configured: Boolean(saved?.configured ?? true),
      enabled: effectiveEnabled,
      viewMode: effectiveViewMode,
      configRevision: Number.isFinite(Number(saved?.configRevision)) ? Number(saved.configRevision) : 0,
      capabilities: resolveAllowedStudioViewModes(effectiveViewMode),
    };

    let scene = null;
    const existingScene = repo.findFirstSceneByProject(pid);
    if (existingScene) {
      if (
        designFeature.enabled &&
        !isSceneModeAllowedByCapabilities(existingScene.viewMode, designFeature.capabilities)
      ) {
        repo.updateScene(existingScene.id, {
          viewMode: designFeature.capabilities.defaultSceneMode,
        });
      }
      scene = repo.getSceneFull(existingScene.id);
    }

    emitAudit(
      pid,
      'DESIGN_FEATURE_MODE_UPDATED',
      `Updated Design Studio feature mode for project "${pid}": enabled=${designFeature.enabled}, viewMode=${designFeature.viewMode}`,
      {
        enabled: designFeature.enabled,
        viewMode: designFeature.viewMode,
        actor,
        sceneId: scene?.id ?? null,
      }
    );

    return {
      ok: true,
      designFeature,
      scene,
    };
  }

  function getOrCreateProjectScene(projectId, { name = '', isaProfile = 'isa101_high_perf', viewMode = 'split' } = {}) {
    const pid = String(projectId || '').trim();
    if (!pid) {
      throw createHttpError(400, 'projectId is required.', { code: 'PROJECT_ID_REQUIRED' });
    }
    const designFeature = getProjectDesignFeature(pid);
    const existing = repo.findFirstSceneByProject(pid);
    if (existing) {
      if (
        designFeature.enabled &&
        !isSceneModeAllowedByCapabilities(existing.viewMode, designFeature.capabilities)
      ) {
        repo.updateScene(existing.id, {
          viewMode: designFeature.capabilities.defaultSceneMode,
        });
      }
      ensureZonesFromLayersIfEmpty(existing.id);
      return {
        scene: repo.getSceneFull(existing.id),
        created: false,
        designFeature,
      };
    }

    let resolvedName = String(name || '').trim();
    if (!resolvedName && typeof getProjectMeta === 'function') {
      try {
        const meta = getProjectMeta(pid);
        if (meta && typeof meta.then !== 'function' && meta.name) {
          resolvedName = `${meta.name} — Main Process`;
        }
      } catch {
        // Ignore project meta lookup errors
      }
    }
    if (!resolvedName) {
      resolvedName = `Project ${pid} — Main Scene`;
    }

    const effectiveViewMode =
      designFeature.enabled && !isSceneModeAllowedByCapabilities(viewMode, designFeature.capabilities)
        ? designFeature.capabilities.defaultSceneMode
        : viewMode;

    const scene = createScene({
      projectId: pid,
      name: resolvedName,
      isaProfile,
      viewMode: effectiveViewMode,
    });
    return {
      scene,
      created: true,
      designFeature,
    };
  }

  function updateScene(sceneId, patch, ctx = {}) {
    assertWriteRole(ctx);
    const existing = requireSceneMeta(sceneId);
    const valid = assertValidation(validateSceneInput(patch, { partial: true }));
    if (valid.viewMode !== undefined) {
      const designFeature = getProjectDesignFeature(existing.projectId);
      if (
        designFeature.enabled &&
        !isSceneModeAllowedByCapabilities(valid.viewMode, designFeature.capabilities)
      ) {
        throw createHttpError(
          400,
          `Scene viewMode "${valid.viewMode}" is disabled by project Design Studio feature mode "${designFeature.viewMode}".`,
          {
            code: 'VIEW_MODE_DISABLED_BY_FEATURE',
            requestedViewMode: valid.viewMode,
            featureViewMode: designFeature.viewMode,
            capabilities: designFeature.capabilities,
          }
        );
      }
    }
    const rawMainViewMode = patch?.mainViewMode ?? patch?.main_view_mode;
    if (rawMainViewMode !== undefined) {
      const normalized = String(rawMainViewMode).trim().toLowerCase();
      if (!MAIN_VIEW_MODE_SET.has(normalized)) {
        throw createHttpError(400, `mainViewMode must be one of: ${[...MAIN_VIEW_MODE_SET].join(', ')}.`, {
          code: 'INVALID_MAIN_VIEW_MODE',
        });
      }
      valid.mainViewMode = normalized;
    }
    repo.updateScene(existing.id, valid);
    invalidateSceneTagCache(existing.id);
    const updated = repo.getSceneFull(existing.id);
    emitAudit(updated.projectId, 'SCENE_UPDATED', `Updated scene "${updated.name}" (${updated.id})`, {
      sceneId: updated.id,
    });
    return updated;
  }

  function deleteScene(sceneId) {
    const existing = requireSceneMeta(sceneId);
    repo.deleteScene(existing.id);
    invalidateSceneTagCache(existing.id);
    emitAudit(existing.projectId, 'SCENE_DELETED', `Deleted scene "${existing.name}" (${existing.id})`, {
      sceneId: existing.id,
    });
    return { deleted: true, sceneId: existing.id };
  }

  // ---- Layers ----
  function upsertLayer(sceneId, layerInput) {
    const meta = requireSceneMeta(sceneId);
    const valid = assertValidation(validateLayerInput(layerInput, { partial: false }));
    const layer = repo.upsertLayer(meta.id, valid);
    emitAudit(meta.projectId, 'LAYER_UPSERTED', `Upserted layer "${layer.layerKey}" on scene ${meta.id}`, {
      sceneId: meta.id,
      layerId: layer.id,
    });
    return layer;
  }

  function deleteLayer(sceneId, layerId) {
    const meta = requireSceneMeta(sceneId);
    const ok = repo.deleteLayer(meta.id, layerId);
    if (!ok) {
      throw createHttpError(404, `Layer "${layerId}" was not found on scene "${meta.id}".`, {
        code: 'LAYER_NOT_FOUND',
        layerId,
      });
    }
    emitAudit(meta.projectId, 'LAYER_DELETED', `Deleted layer "${layerId}" from scene ${meta.id}`, {
      sceneId: meta.id,
      layerId,
    });
    return { deleted: true, sceneId: meta.id, layerId };
  }

  // ---- Nodes ----
  function addNode(sceneId, nodeInput) {
    const meta = requireSceneMeta(sceneId);
    const valid = assertValidation(validateNodeInput(nodeInput, { partial: false }));
    const node = repo.insertNode(meta.id, valid);
    invalidateSceneTagCache(meta.id);
    emitAudit(meta.projectId, 'NODE_ADDED', `Added node "${node.nodeId}" (${node.componentId}) to scene ${meta.id}`, {
      sceneId: meta.id,
      nodeId: node.nodeId,
      componentId: node.componentId,
    });
    return node;
  }

  function updateNode(sceneId, nodeId, patch) {
    const meta = requireSceneMeta(sceneId);
    const existing = repo.getNode(meta.id, nodeId);
    const valid = assertValidation(validateNodeInput(patch, { partial: true, existing }));
    const updated = repo.updateNode(meta.id, nodeId, valid);
    if (!updated) {
      throw createHttpError(404, `Node "${nodeId}" was not found on scene "${meta.id}".`, {
        code: 'NODE_NOT_FOUND',
        nodeId,
      });
    }
    invalidateSceneTagCache(meta.id);
    emitAudit(meta.projectId, 'NODE_UPDATED', `Updated node "${updated.nodeId}" on scene ${meta.id}`, {
      sceneId: meta.id,
      nodeId: updated.nodeId,
    });
    return updated;
  }

  function deleteNode(sceneId, nodeId) {
    const meta = requireSceneMeta(sceneId);
    const deleted = repo.deleteNode(meta.id, nodeId);
    if (!deleted) {
      throw createHttpError(404, `Node "${nodeId}" was not found on scene "${meta.id}".`, {
        code: 'NODE_NOT_FOUND',
        nodeId,
      });
    }
    invalidateSceneTagCache(meta.id);
    emitAudit(meta.projectId, 'NODE_DELETED', `Deleted node "${nodeId}" (with cascaded edges, bindings & logic rules) from scene ${meta.id}`, {
      sceneId: meta.id,
      nodeId,
    });
    return {
      deleted: true,
      sceneId: meta.id,
      nodeId,
      remainingNodes: repo.listNodes(meta.id).length,
      remainingEdges: repo.listEdges(meta.id).length,
      remainingBindings: repo.listBindings(meta.id).length,
      remainingLogicRules: repo.listLogicRules(meta.id).length,
    };
  }

  // ---- Edges ----
  function addEdge(sceneId, edgeInput) {
    const meta = requireSceneMeta(sceneId);
    const valid = assertValidation(validateEdgeInput(edgeInput, { partial: false }));

    if (!repo.getNode(meta.id, valid.fromNodeId)) {
      throw createHttpError(400, `Source node "${valid.fromNodeId}" does not exist in scene "${meta.id}".`, {
        code: 'INVALID_EDGE_NODE',
        nodeId: valid.fromNodeId,
      });
    }
    if (!repo.getNode(meta.id, valid.toNodeId)) {
      throw createHttpError(400, `Target node "${valid.toNodeId}" does not exist in scene "${meta.id}".`, {
        code: 'INVALID_EDGE_NODE',
        nodeId: valid.toNodeId,
      });
    }

    const edge = repo.insertEdge(meta.id, valid);
    invalidateSceneTagCache(meta.id);
    emitAudit(meta.projectId, 'EDGE_ADDED', `Connected ${edge.fromNodeId}:${edge.fromPortKey} -> ${edge.toNodeId}:${edge.toPortKey}`, {
      sceneId: meta.id,
      edgeId: edge.edgeId,
    });
    return edge;
  }

  function updateEdge(sceneId, edgeId, patch) {
    const meta = requireSceneMeta(sceneId);
    const valid = assertValidation(validateEdgeInput(patch, { partial: true }));

    if (valid.fromNodeId && !repo.getNode(meta.id, valid.fromNodeId)) {
      throw createHttpError(400, `Source node "${valid.fromNodeId}" does not exist in scene "${meta.id}".`, {
        code: 'INVALID_EDGE_NODE',
        nodeId: valid.fromNodeId,
      });
    }
    if (valid.toNodeId && !repo.getNode(meta.id, valid.toNodeId)) {
      throw createHttpError(400, `Target node "${valid.toNodeId}" does not exist in scene "${meta.id}".`, {
        code: 'INVALID_EDGE_NODE',
        nodeId: valid.toNodeId,
      });
    }

    const updated = repo.updateEdge(meta.id, edgeId, valid);
    if (!updated) {
      throw createHttpError(404, `Edge "${edgeId}" was not found on scene "${meta.id}".`, {
        code: 'EDGE_NOT_FOUND',
        edgeId,
      });
    }
    invalidateSceneTagCache(meta.id);
    return updated;
  }

  function deleteEdge(sceneId, edgeId) {
    const meta = requireSceneMeta(sceneId);
    const deleted = repo.deleteEdge(meta.id, edgeId);
    if (!deleted) {
      throw createHttpError(404, `Edge "${edgeId}" was not found on scene "${meta.id}".`, {
        code: 'EDGE_NOT_FOUND',
        edgeId,
      });
    }
    invalidateSceneTagCache(meta.id);
    emitAudit(meta.projectId, 'EDGE_DELETED', `Deleted edge "${edgeId}" from scene ${meta.id}`, {
      sceneId: meta.id,
      edgeId,
    });
    return { deleted: true, sceneId: meta.id, edgeId };
  }

  // ---- Tag Bindings ----
  function upsertBinding(sceneId, nodeId, bindingInput, ctx = {}) {
    const meta = requireSceneMeta(sceneId);
    const node = repo.getNode(meta.id, nodeId);
    if (!node) {
      throw createHttpError(404, `Node "${nodeId}" was not found on scene "${meta.id}".`, {
        code: 'NODE_NOT_FOUND',
        nodeId,
      });
    }
    const valid = assertValidation(validateBindingInput({ ...bindingInput, nodeId: node.nodeId }, { partial: false }));
    const binding = repo.upsertBinding(meta.id, node.nodeId, valid, { matchByRolePart: !valid.bindingId });
    invalidateSceneTagCache(meta.id);
    // Scenario 1 auto-enable: binding a tag in a blank project automatically enables Design Studio feature
    maybeAutoEnableDesignFeature(meta, ctx, 'tag bind');
    emitAudit(meta.projectId, 'BINDING_UPSERTED', `Bound ${binding.tagKey} -> ${node.nodeId}.${binding.roleKey} (${binding.behaviorType})`, {
      sceneId: meta.id,
      nodeId: node.nodeId,
      bindingId: binding.bindingId,
      tagKey: binding.tagKey,
    });
    return binding;
  }

  function createBinding(sceneId, nodeIdOrPayload, maybeBindingInput, maybeCtx) {
    if (typeof nodeIdOrPayload === 'string') {
      return upsertBinding(sceneId, nodeIdOrPayload, maybeBindingInput, maybeCtx);
    }
    const payload = nodeIdOrPayload && typeof nodeIdOrPayload === 'object' ? nodeIdOrPayload : {};
    const nodeId = payload.nodeId ?? payload.node_id ?? '';
    return upsertBinding(sceneId, nodeId, payload, maybeBindingInput);
  }

  function deleteBinding(sceneId, bindingId) {
    const meta = requireSceneMeta(sceneId);
    const deleted = repo.deleteBinding(meta.id, bindingId);
    if (!deleted) {
      throw createHttpError(404, `Binding "${bindingId}" was not found on scene "${meta.id}".`, {
        code: 'BINDING_NOT_FOUND',
        bindingId,
      });
    }
    invalidateSceneTagCache(meta.id);
    emitAudit(meta.projectId, 'BINDING_DELETED', `Deleted binding "${bindingId}" from scene ${meta.id}`, {
      sceneId: meta.id,
      bindingId,
    });
    return { deleted: true, sceneId: meta.id, bindingId };
  }

  // ---- Scratch-Style Logic Rules ----
  function listLogicRules(sceneId, { nodeId = '' } = {}) {
    const meta = requireSceneMeta(sceneId);
    const nid = String(nodeId || '').trim();
    return nid ? repo.listNodeLogicRules(meta.id, nid) : repo.listLogicRules(meta.id);
  }

  function upsertLogicRule(sceneId, nodeId, ruleInput) {
    const meta = requireSceneMeta(sceneId);
    const node = repo.getNode(meta.id, nodeId);
    if (!node) {
      throw createHttpError(404, `Node "${nodeId}" was not found on scene "${meta.id}".`, {
        code: 'NODE_NOT_FOUND',
        nodeId,
      });
    }
    const valid = assertValidation(validateLogicRuleInput({ ...ruleInput, nodeId: node.nodeId }));
    const saved = repo.upsertLogicRule(meta.id, node.nodeId, valid);
    invalidateSceneTagCache(meta.id);
    emitAudit(meta.projectId, 'LOGIC_RULE_UPSERTED', `Upserted logic rule "${saved.name}" (${saved.ruleId}) on node ${node.nodeId}`, {
      sceneId: meta.id,
      nodeId: node.nodeId,
      ruleId: saved.ruleId,
      category: saved.category,
    });
    return saved;
  }

  function deleteLogicRule(sceneId, nodeIdOrRuleId, maybeRuleId) {
    const meta = requireSceneMeta(sceneId);
    let nodeId = null;
    let ruleId = null;
    if (maybeRuleId !== undefined) {
      nodeId = String(nodeIdOrRuleId || '').trim();
      ruleId = String(maybeRuleId || '').trim();
    } else {
      ruleId = String(nodeIdOrRuleId || '').trim();
    }
    if (!ruleId) {
      throw createHttpError(400, 'ruleId is required.', { code: 'RULE_ID_REQUIRED' });
    }
    const existing = repo.getLogicRule(meta.id, ruleId);
    if (!existing || (nodeId && existing.nodeId !== nodeId)) {
      throw createHttpError(404, `Logic rule "${ruleId}" was not found on scene "${meta.id}".`, {
        code: 'LOGIC_RULE_NOT_FOUND',
        ruleId,
      });
    }
    repo.deleteLogicRule(meta.id, ruleId);
    invalidateSceneTagCache(meta.id);
    emitAudit(meta.projectId, 'LOGIC_RULE_DELETED', `Deleted logic rule "${ruleId}" from scene ${meta.id}`, {
      sceneId: meta.id,
      nodeId: existing.nodeId,
      ruleId,
    });
    return { deleted: true, sceneId: meta.id, nodeId: existing.nodeId, ruleId };
  }

  // ---- Project Devices & Real Tag Mappings ----
  function getProjectDevicesAndTags(projectId) {
    const pid = String(projectId || '').trim();
    if (!pid) {
      return { projectId: '', devices: [], mappings: [] };
    }

    const deviceMap = new Map();
    const mappingMap = new Map();

    if (typeof getProjectComm === 'function') {
      try {
        const raw = getProjectComm(pid);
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
        const snap = tagBus.getLiveSnapshot(pid);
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

    const enrichedDevices = [...deviceMap.values()].map((dev) => {
      const complete = isDeviceConnectionComplete(dev);
      return {
        ...dev,
        needsConnectionSetup: !complete,
        configurationStatus: complete ? 'complete' : 'incomplete',
      };
    });

    return {
      projectId: pid,
      devices: enrichedDevices,
      mappings: [...mappingMap.values()],
    };
  }

  function getProjectMetaSafe(projectId) {
    if (typeof getProjectMeta !== 'function') return null;
    try {
      const meta = getProjectMeta(String(projectId || '').trim());
      if (meta && typeof meta.then === 'function') return null;
      return meta || null;
    } catch {
      return null;
    }
  }

  async function resolveComponentDefinition(componentId) {
    if (!componentService || !componentId) return null;
    try {
      if (typeof componentService.getComponent === 'function') {
        return await componentService.getComponent(componentId);
      }
      if (typeof componentService.getById === 'function') {
        return await componentService.getById(componentId);
      }
    } catch {
      return null;
    }
    return null;
  }

  async function resolveComponentCatalog(neededIds = null) {
    if (!componentService) return { availableComponentIds: null, componentCatalogById: null };
    try {
      const uniqueIds = Array.isArray(neededIds)
        ? [...new Set(neededIds.map((id) => String(id || '').trim()).filter(Boolean))]
        : [];

      // Prefer batch ID lookup when available to avoid list pagination truncation (e.g. 200-component cap)
      if (uniqueIds.length > 0 && typeof componentService.getComponentsByIds === 'function') {
        const res = await componentService.getComponentsByIds(uniqueIds);
        const ids = new Set();
        const byId = new Map();
        const pushComp = (comp, fallbackId = '') => {
          if (!comp || typeof comp !== 'object') return;
          const id = comp.id ?? comp.componentId ?? fallbackId;
          if (!id) return;
          ids.add(id);
          byId.set(id, comp);
        };
        if (res instanceof Map) {
          for (const [k, v] of res.entries()) pushComp(v, k);
        } else if (Array.isArray(res)) {
          for (const comp of res) pushComp(comp);
        } else if (res && typeof res === 'object') {
          const list = Array.isArray(res.items) ? res.items : (Array.isArray(res.components) ? res.components : null);
          if (list) {
            for (const comp of list) pushComp(comp);
          } else {
            for (const [k, v] of Object.entries(res)) pushComp(v, k);
          }
        }
        return { availableComponentIds: ids, componentCatalogById: byId };
      }

      let items = null;
      if (typeof componentService.listComponents === 'function') {
        const res = await componentService.listComponents({ limit: 10000 });
        items = Array.isArray(res) ? res : (Array.isArray(res?.items) ? res.items : (Array.isArray(res?.components) ? res.components : null));
      }
      if (!Array.isArray(items)) {
        return { availableComponentIds: null, componentCatalogById: null };
      }
      const ids = new Set();
      const byId = new Map();
      for (const comp of items) {
        const id = comp?.id ?? comp?.componentId;
        if (!id) continue;
        ids.add(id);
        byId.set(id, comp);
      }
      // Backfill any neededIds truncated by paginated listComponents via getComponent
      for (const id of uniqueIds) {
        if (!ids.has(id)) {
          const single = await resolveComponentDefinition(id);
          if (single && (single.id || single.componentId)) {
            const sid = single.id ?? single.componentId;
            ids.add(sid);
            byId.set(sid, single);
          }
        }
      }
      return { availableComponentIds: ids, componentCatalogById: byId };
    } catch {
      return { availableComponentIds: null, componentCatalogById: null };
    }
  }

  // ---- Semantic Auto-Bind ----
  async function autoBindNode(sceneId, nodeId, {
    deviceId = null,
    deviceIds = null,
    tagContracts = null,
    mappings = null,
    replaceExisting = false,
  } = {}, ctx = {}) {
    const meta = requireSceneMeta(sceneId);
    const node = repo.getNode(meta.id, nodeId);
    if (!node) {
      throw createHttpError(404, `Node "${nodeId}" was not found on scene "${meta.id}".`, {
        code: 'NODE_NOT_FOUND',
        nodeId,
      });
    }

    const explicitSingleDeviceId = deviceId !== undefined && deviceId !== null && String(deviceId).trim()
      ? String(deviceId).trim()
      : null;
    let effectiveDeviceIds;
    if (Array.isArray(deviceIds)) {
      effectiveDeviceIds = normalizeDeviceIds(deviceIds, explicitSingleDeviceId);
    } else if (explicitSingleDeviceId) {
      effectiveDeviceIds = [explicitSingleDeviceId];
    } else {
      effectiveDeviceIds = normalizeDeviceIds(
        Array.isArray(node.deviceIds) ? node.deviceIds : null,
        node.deviceId || null
      );
    }
    const effectiveDeviceId = effectiveDeviceIds[0] || null;

    const projectComm = getProjectDevicesAndTags(meta.projectId);
    const effectiveMappings = Array.isArray(mappings) ? mappings : projectComm.mappings;
    const device = effectiveDeviceIds.length === 1 && effectiveDeviceId
      ? (projectComm.devices.find((d) => d.id === effectiveDeviceId) || { id: effectiveDeviceId })
      : null;

    let effectiveContracts = Array.isArray(tagContracts) ? tagContracts : null;
    if (!effectiveContracts) {
      const compDef = await resolveComponentDefinition(node.componentId);
      const fromComp = compDef?.tagContracts ?? compDef?.tag_contracts;
      effectiveContracts = Array.isArray(fromComp) ? fromComp : [];
    }

    const computed = computeAutoBindings({
      node: { ...node, deviceId: effectiveDeviceId, deviceIds: effectiveDeviceIds },
      device,
      deviceIds: effectiveDeviceIds.length > 0 ? effectiveDeviceIds : null,
      mappings: effectiveMappings,
      tagContracts: effectiveContracts,
    });

    const nodeDevicesChanged =
      (Array.isArray(deviceIds) || Boolean(explicitSingleDeviceId)) &&
      JSON.stringify(effectiveDeviceIds) !== JSON.stringify(node.deviceIds || []);

    const persisted = repo.runInTx(() => {
      if (nodeDevicesChanged) {
        repo.updateNode(meta.id, node.nodeId, {
          deviceId: effectiveDeviceId,
          deviceIds: effectiveDeviceIds,
        });
      }
      if (replaceExisting) {
        repo.deleteNodeBindings(meta.id, node.nodeId);
      }
      const saved = [];
      for (const b of computed.bindings) {
        const row = repo.upsertBinding(meta.id, node.nodeId, b, { matchByRolePart: true });
        saved.push({
          ...row,
          confidence: b.confidence,
          matchedBy: b.matchedBy,
        });
      }
      return saved;
    });

    invalidateSceneTagCache(meta.id);
    if (persisted.length > 0) {
      maybeAutoEnableDesignFeature(meta, ctx, 'tag auto-bind');
    }
    emitAudit(
      meta.projectId,
      'NODE_AUTO_BOUND',
      `Auto-bound ${persisted.length} tag(s) to node "${node.nodeId}" (device: ${effectiveDeviceIds.join(', ') || 'any'})`,
      { sceneId: meta.id, nodeId: node.nodeId, deviceId: effectiveDeviceId, deviceIds: effectiveDeviceIds, count: persisted.length }
    );

    return {
      sceneId: meta.id,
      nodeId: node.nodeId,
      deviceId: effectiveDeviceId,
      deviceIds: effectiveDeviceIds,
      count: persisted.length,
      bindings: persisted,
      unmatchedContracts: computed.unmatchedContracts,
      candidatesEvaluated: computed.candidatesEvaluated,
    };
  }

  // ---- Atomic Blueprint Application ----
  function applyBlueprint(sceneId, blueprintInput, {
    mode = 'replace',
    author = 'system',
    comment = 'Blueprint applied',
  } = {}, ctx = {}) {
    const cleanMode = String(mode || 'replace').trim().toLowerCase();
    if (cleanMode !== 'replace' && cleanMode !== 'merge') {
      throw createHttpError(400, 'applyBlueprint mode must be either "replace" or "merge".', {
        code: 'INVALID_BLUEPRINT_MODE',
      });
    }

    const validBp = assertValidation(validateBlueprintInput(blueprintInput));

    const result = repo.runInTx(() => {
      const currentScene = requireSceneFull(sceneId);

      // 1. Validate cross-references within blueprint before mutating
      const effectiveNodeIds = new Set(cleanMode === 'merge' ? currentScene.nodes.map((n) => n.nodeId) : []);
      const normalizedNodes = validBp.nodes.map((n) => {
        const nid = n.nodeId || `node_bp_${randomUUID().slice(0, 12)}`;
        effectiveNodeIds.add(nid);
        return { ...n, nodeId: nid };
      });

      for (const e of validBp.edges) {
        if (!effectiveNodeIds.has(e.fromNodeId)) {
          throw createHttpError(400, `Blueprint edge references unknown fromNodeId "${e.fromNodeId}".`, {
            code: 'DANGLING_BLUEPRINT_EDGE',
          });
        }
        if (!effectiveNodeIds.has(e.toNodeId)) {
          throw createHttpError(400, `Blueprint edge references unknown toNodeId "${e.toNodeId}".`, {
            code: 'DANGLING_BLUEPRINT_EDGE',
          });
        }
      }
      for (const b of validBp.bindings) {
        if (!effectiveNodeIds.has(b.nodeId)) {
          throw createHttpError(400, `Blueprint binding references unknown nodeId "${b.nodeId}".`, {
            code: 'DANGLING_BLUEPRINT_BINDING',
          });
        }
      }
      for (const r of validBp.logicRules || []) {
        if (!effectiveNodeIds.has(r.nodeId)) {
          throw createHttpError(400, `Blueprint logic rule references unknown nodeId "${r.nodeId}".`, {
            code: 'DANGLING_BLUEPRINT_RULE',
          });
        }
      }

      // 2. Always save pre-blueprint backup revision BEFORE applying for 1-click rollback
      const backupRev = repo.insertRevision(currentScene.id, {
        author,
        comment: `Pre-blueprint backup (${cleanMode})`,
        snapshot: buildSceneSnapshot(currentScene),
      });

      const scenePatch = {};
      if (validBp.name) scenePatch.name = validBp.name;
      if (validBp.isaProfile) scenePatch.isaProfile = validBp.isaProfile;
      if (validBp.viewMode) {
        const designFeature = getProjectDesignFeature(currentScene.projectId);
        if (designFeature.enabled && !isSceneModeAllowedByCapabilities(validBp.viewMode, designFeature.capabilities)) {
          scenePatch.viewMode = designFeature.capabilities.defaultSceneMode;
        } else {
          scenePatch.viewMode = validBp.viewMode;
        }
      }
      if (validBp.gridConfig) scenePatch.gridConfig = validBp.gridConfig;

      const layers = validBp.layers.length > 0
        ? validBp.layers
        : (cleanMode === 'replace' ? [{ ...DEFAULT_LAYER }] : []);

      const payload = {
        scenePatch: Object.keys(scenePatch).length > 0 ? scenePatch : null,
        layers,
        nodes: normalizedNodes,
        edges: validBp.edges,
        bindings: validBp.bindings,
        logicRules: validBp.logicRules || [],
      };

      const updated = cleanMode === 'replace'
        ? repo.replaceSceneGraph(currentScene.id, payload)
        : repo.mergeSceneGraph(currentScene.id, payload);

      const appliedRev = repo.insertRevision(currentScene.id, {
        author,
        comment: comment || `Blueprint applied (${cleanMode})`,
        snapshot: buildSceneSnapshot(updated),
      });

      return {
        scene: repo.getSceneFull(currentScene.id),
        mode: cleanMode,
        previousRevision: backupRev.revisionNumber,
        activeRevision: appliedRev.revisionNumber,
      };
    });

    invalidateSceneTagCache(result.scene.id);
    if (Array.isArray(result?.scene?.nodes) && result.scene.nodes.length > 0) {
      maybeAutoEnableDesignFeature(
        result.scene,
        { actor: ctx?.actor || ctx?.user?.username || author, ...ctx },
        'blueprint apply'
      );
    }
    emitAudit(
      result.scene.projectId,
      'BLUEPRINT_APPLIED',
      `Applied ${cleanMode} blueprint to scene ${result.scene.id} (rev ${result.previousRevision} -> ${result.activeRevision})`,
      { sceneId: result.scene.id, mode: cleanMode, activeRevision: result.activeRevision }
    );

    return result;
  }

  // ---- Scene Validation ----
  async function validateScene(sceneId) {
    const scene = requireSceneFull(sceneId);
    const comm = getProjectDevicesAndTags(scene.projectId);
    const availableTagKeys = comm.mappings.length > 0
      ? new Set(comm.mappings.map((m) => m.tag).filter(Boolean))
      : null;

    const neededComponentIds = scene.nodes.map((n) => n.componentId).filter(Boolean);
    const { availableComponentIds, componentCatalogById } = await resolveComponentCatalog(neededComponentIds);

    return validateSceneGraph(scene, {
      availableTagKeys,
      availableComponentIds,
      componentCatalogById,
    });
  }

  // ---- Revisions & Rollback ----
  function listRevisions(sceneId) {
    const meta = requireSceneMeta(sceneId);
    return repo.listRevisions(meta.id);
  }

  function saveRevision(sceneId, { author = 'engineer', comment = '' } = {}) {
    const full = requireSceneFull(sceneId);
    const rev = repo.insertRevision(full.id, {
      author: String(author || 'engineer'),
      comment: String(comment || 'Manual revision snapshot'),
      snapshot: buildSceneSnapshot(full),
    });
    emitAudit(full.projectId, 'REVISION_SAVED', `Saved revision #${rev.revisionNumber} on scene ${full.id}`, {
      sceneId: full.id,
      revisionNumber: rev.revisionNumber,
      author: rev.author,
    });
    return rev;
  }

  function rollbackRevision(sceneId, revisionNumber, { author = 'engineer' } = {}) {
    const revNum = Number(revisionNumber);
    if (!Number.isInteger(revNum) || revNum < 1) {
      throw createHttpError(400, 'revisionNumber must be a positive integer.', {
        code: 'INVALID_REVISION_NUMBER',
      });
    }

    const result = repo.runInTx(() => {
      const meta = requireSceneMeta(sceneId);
      const target = repo.getRevision(meta.id, revNum);
      if (!target || !target.snapshot) {
        throw createHttpError(404, `Revision #${revNum} was not found for scene "${meta.id}".`, {
          code: 'REVISION_NOT_FOUND',
          revisionNumber: revNum,
        });
      }

      const snap = target.snapshot;
      const scenePatch = {
        name: snap.name ?? meta.name,
        isaProfile: snap.isaProfile ?? meta.isaProfile,
        viewMode: snap.viewMode ?? meta.viewMode ?? 'split',
        gridConfig: snap.gridConfig ?? meta.gridConfig,
      };
      // H-5: Restore mainViewMode, zones, and interlinks atomically inside the rollback transaction when present.
      if (snap.mainViewMode !== undefined) {
        scenePatch.mainViewMode = normalizeMainViewMode(snap.mainViewMode, meta.mainViewMode || 'cards');
      }
      const restored = repo.replaceSceneGraph(meta.id, {
        scenePatch,
        layers: Array.isArray(snap.layers) ? snap.layers : [],
        nodes: Array.isArray(snap.nodes) ? snap.nodes : [],
        edges: Array.isArray(snap.edges) ? snap.edges : [],
        bindings: Array.isArray(snap.bindings) ? snap.bindings : [],
        logicRules: Array.isArray(snap.logicRules) ? snap.logicRules : [],
        ...(Array.isArray(snap.zones) ? { zones: snap.zones } : {}),
        ...(Array.isArray(snap.interlinks) ? { interlinks: snap.interlinks } : {}),
      });

      repo.setActiveRevision(meta.id, target.revisionNumber);
      return {
        scene: repo.getSceneFull(restored.id),
        rolledBackTo: target.revisionNumber,
      };
    });

    invalidateSceneTagCache(result.scene.id);
    emitAudit(
      result.scene.projectId,
      'REVISION_ROLLED_BACK',
      `Rolled back scene ${result.scene.id} to revision #${result.rolledBackTo} by ${author}`,
      { sceneId: result.scene.id, rolledBackTo: result.rolledBackTo, author }
    );

    return result;
  }

  // ---- Real Live Telemetry (ZERO simulation, ZERO per-frame SQLite queries!) ----
  function getLiveSceneTelemetry(sceneId) {
    const scene = requireSceneFull(sceneId);
    const referencedTags = collectReferencedTags(scene);
    sceneTagSetCache.set(scene.id, referencedTags);
    const snap = tagBus && typeof tagBus.getLiveSnapshot === 'function'
      ? tagBus.getLiveSnapshot(scene.projectId)
      : null;

    const liveByTag = new Map();
    for (const t of snap?.tags || []) {
      if (t?.tag) liveByTag.set(t.tag, t);
    }

    const tags = Object.create(null);
    for (const tagKey of referencedTags) {
      tags[tagKey] = formatTagTelemetryEntry(tagKey, liveByTag.get(tagKey) || null);
    }

    return {
      sceneId: scene.id,
      projectId: scene.projectId,
      tsMs: snap?.tsMs ?? Date.now(),
      connected: Boolean(tagBus),
      tagCount: referencedTags.size,
      tags,
      devices: Array.isArray(snap?.devices) ? snap.devices : [],
    };
  }

  /**
   * Subscribe to real tagBus frames for a scene's projectId and invoke `onDelta`
   * ONLY with tags whose value/quality/timestamp/error actually changed.
   * Uses `sceneTagSetCache` (invalidated on mutations) — zero SQLite queries per frame!
   *
   * @param {string} sceneId
   * @param {(delta: { sceneId: string, projectId: string, tsMs: number, tags: Record<string, any>, devices?: any[] }) => void} onDelta
   * @returns {{ initial: ReturnType<typeof getLiveSceneTelemetry>, unsubscribe: () => void }}
   */
  function subscribeSceneTelemetry(sceneId, onDelta) {
    const initial = getLiveSceneTelemetry(sceneId);
    const lastSigs = new Map();
    for (const [k, entry] of Object.entries(initial.tags)) {
      lastSigs.set(k, tagEntrySignature(entry));
    }

    if (!tagBus || typeof tagBus.on !== 'function') {
      return { initial, unsubscribe: () => {} };
    }

    const targetProjectId = initial.projectId;
    const targetSceneId = initial.sceneId;
    const handler = (event) => {
      try {
        const pid = String(event?.projectId ?? event?.frame?.projectId ?? '').trim();
        if (pid !== targetProjectId) return;

        // Read from cached in-memory Set<tagKey> (invalidated whenever scene mutates)
        const referencedTags = getCachedReferencedTags(targetSceneId);
        if (!referencedTags) return;

        const frame = event?.frame || event;
        const liveByTag = new Map();
        for (const t of frame?.tags || []) {
          if (t?.tag) liveByTag.set(t.tag, t);
        }

        const dirtyTags = Object.create(null);
        let dirtyCount = 0;
        for (const tagKey of referencedTags) {
          const entry = formatTagTelemetryEntry(tagKey, liveByTag.get(tagKey) || null);
          const sig = tagEntrySignature(entry);
          if (lastSigs.get(tagKey) !== sig) {
            lastSigs.set(tagKey, sig);
            dirtyTags[tagKey] = entry;
            dirtyCount++;
          }
        }

        if (dirtyCount > 0) {
          onDelta({
            sceneId: targetSceneId,
            projectId: targetProjectId,
            tsMs: frame?.tsMs ?? Date.now(),
            tags: dirtyTags,
            devices: Array.isArray(frame?.devices) ? frame.devices : [],
          });
        }
      } catch {
        // Keep SSE stream resilient against malformed upstream frames
      }
    };

    tagBus.on('frame', handler);
    const unsubscribe = () => {
      if (typeof tagBus.off === 'function') {
        tagBus.off('frame', handler);
      } else if (typeof tagBus.removeListener === 'function') {
        tagBus.removeListener('frame', handler);
      }
    };

    return { initial, unsubscribe };
  }

  function resolveWriteTarget(meta, req) {
    let binding = null;
    if (req.bindingId) {
      binding = repo.getBinding(meta.id, req.bindingId);
      if (binding && req.nodeId && binding.nodeId !== req.nodeId) {
        throw createHttpError(400, `Binding "${req.bindingId}" does not belong to node "${req.nodeId}".`, {
          code: 'BINDING_NODE_MISMATCH',
        });
      }
    } else if (req.nodeId) {
      const nodeBindings = repo.listNodeBindings(meta.id, req.nodeId);
      binding = nodeBindings.find((b) => b.behaviorType === 'write_command') || nodeBindings[0] || null;
    }

    const comm = getProjectDevicesAndTags(meta.projectId);
    const tagMeta = binding
      ? (comm.mappings.find((m) => m.tag === binding.tagKey) || null)
      : null;

    return { binding, tagMeta };
  }

  // ---- IEC 62443 Two-Phase SBO Phase 1: SELECT ----
  function selectProtectedWrite(sceneId, payload) {
    const meta = requireSceneMeta(sceneId);
    const req = assertValidation(validateWriteRequest(payload));
    const { binding, tagMeta } = resolveWriteTarget(meta, req);

    if (binding && tagMeta && !isWritableAccess(tagMeta)) {
      emitAudit(
        meta.projectId,
        'PROTECTED_WRITE_SELECT_DENIED',
        `Denied SBO select on read-only tag "${binding.tagKey}"`,
        { sceneId: meta.id, bindingId: binding.bindingId, tagKey: binding.tagKey, role: req.role, actor: req.actor, code: 'TAG_READ_ONLY' }
      );
      throw createHttpError(403, `Tag "${binding.tagKey}" is configured as read-only and cannot be written.`, {
        code: 'TAG_READ_ONLY',
      });
    }

    // Pre-verify RBAC, writability, bounds, and value type before issuing SBO token
    const guard = evaluateWriteGuard({
      binding,
      value: req.value,
      role: req.role,
      confirmed: true,
      tagMeta,
    });

    if (!guard.ok) {
      emitAudit(
        meta.projectId,
        'PROTECTED_WRITE_SELECT_DENIED',
        `Denied SBO select on scene ${meta.id} (${guard.code}): ${guard.message}`,
        {
          sceneId: meta.id,
          nodeId: binding?.nodeId ?? req.nodeId,
          bindingId: binding?.bindingId ?? req.bindingId,
          tagKey: binding?.tagKey ?? null,
          role: req.role,
          actor: req.actor,
          code: guard.code,
        }
      );
      throw createHttpError(guard.status, guard.message, {
        code: guard.code,
        confirmRequired: guard.confirmRequired ?? false,
        min: guard.min ?? undefined,
        max: guard.max ?? undefined,
      });
    }

    const nowMs = Date.now();
    pruneExpiredSboTokens(nowMs);
    if (sboTokens.size >= MAX_SBO_TOKENS) {
      // Evict oldest entry to keep bounded memory
      const oldestKey = sboTokens.keys().next().value;
      if (oldestKey) sboTokens.delete(oldestKey);
    }

    const sboToken = randomBytes(24).toString('hex');
    const expiresAt = nowMs + SBO_TOKEN_TTL_MS;
    sboTokens.set(sboToken, {
      token: sboToken,
      actor: req.actor,
      role: guard.role,
      sceneId: meta.id,
      bindingId: binding.bindingId,
      nodeId: binding.nodeId,
      tagKey: binding.tagKey,
      value: guard.normalizedValue,
      expiresAt,
    });

    emitAudit(
      meta.projectId,
      'PROTECTED_WRITE_SELECTED',
      `Selected SBO token for ${binding.tagKey} = ${JSON.stringify(guard.normalizedValue)} by ${req.actor} (${guard.role})`,
      {
        sceneId: meta.id,
        nodeId: binding.nodeId,
        bindingId: binding.bindingId,
        tagKey: binding.tagKey,
        value: guard.normalizedValue,
        role: guard.role,
        actor: req.actor,
        expiresAt,
      }
    );

    return {
      ok: true,
      sboToken,
      expiresAt,
      ttlMs: SBO_TOKEN_TTL_MS,
      sceneId: meta.id,
      nodeId: binding.nodeId,
      bindingId: binding.bindingId,
      tagKey: binding.tagKey,
      value: guard.normalizedValue,
      role: guard.role,
      actor: req.actor,
    };
  }

  // ---- IEC 62443 Protected Control Write (Phase 2: OPERATE) ----
  async function executeProtectedWrite(sceneId, payload) {
    const meta = requireSceneMeta(sceneId);
    const req = assertValidation(validateWriteRequest(payload));
    const { binding, tagMeta } = resolveWriteTarget(meta, req);
    const enforceStrictSbo = Boolean(payload?.strictSbo ?? strictSbo);

    // 1. Explicitly reject read-only tags when tag metadata is found
    if (binding && tagMeta && !isWritableAccess(tagMeta)) {
      emitAudit(
        meta.projectId,
        'PROTECTED_WRITE_DENIED',
        `Denied write on read-only tag "${binding.tagKey}"`,
        {
          sceneId: meta.id,
          nodeId: binding.nodeId,
          bindingId: binding.bindingId,
          tagKey: binding.tagKey,
          role: req.role,
          actor: req.actor,
          code: 'TAG_READ_ONLY',
        }
      );
      throw createHttpError(403, `Tag "${binding.tagKey}" is configured as read-only and cannot be written.`, {
        code: 'TAG_READ_ONLY',
      });
    }

    // 2. Evaluate RBAC, bounds, type, and confirmation rules
    // When strictSbo is active and confirmRequired is not explicitly false, require a server-issued sboToken (cannot self-attest confirmed: true)
    const confirmRequired = binding?.writeGuard?.confirmRequired !== false;
    const hasSboToken = Boolean(req.sboToken);
    const guardConfirmed = hasSboToken
      ? true
      : (enforceStrictSbo && confirmRequired ? false : req.confirmed);

    const guard = evaluateWriteGuard({
      binding,
      value: req.value,
      role: req.role,
      confirmed: guardConfirmed,
      confirmToken: enforceStrictSbo && confirmRequired && !hasSboToken ? null : req.confirmToken,
      tagMeta,
    });

    if (!guard.ok) {
      emitAudit(
        meta.projectId,
        'PROTECTED_WRITE_DENIED',
        `Denied write on scene ${meta.id} (${guard.code}): ${guard.message}`,
        {
          sceneId: meta.id,
          nodeId: binding?.nodeId ?? req.nodeId,
          bindingId: binding?.bindingId ?? req.bindingId,
          tagKey: binding?.tagKey ?? null,
          role: req.role,
          actor: req.actor,
          code: guard.code,
        }
      );
      throw createHttpError(guard.status, guard.message, {
        code: enforceStrictSbo && confirmRequired && !hasSboToken && guard.code === 'CONFIRMATION_REQUIRED'
          ? 'SBO_TOKEN_REQUIRED'
          : guard.code,
        confirmRequired: guard.confirmRequired ?? false,
        sboRequired: enforceStrictSbo && confirmRequired && !hasSboToken ? true : undefined,
        min: guard.min ?? undefined,
        max: guard.max ?? undefined,
      });
    }

    // 3. Verify & consume single-use server-authoritative SBO token when provided
    let sboTokenVerified = false;
    if (hasSboToken) {
      const nowMs = Date.now();
      pruneExpiredSboTokens(nowMs);
      const tokenRec = sboTokens.get(req.sboToken);
      if (!tokenRec) {
        emitAudit(
          meta.projectId,
          'PROTECTED_WRITE_DENIED',
          `Denied write on scene ${meta.id}: invalid, expired, or already-used SBO token.`,
          { sceneId: meta.id, bindingId: binding.bindingId, tagKey: binding.tagKey, role: guard.role, actor: req.actor, code: 'INVALID_SBO_TOKEN' }
        );
        throw createHttpError(403, 'SBO token is invalid, expired, or has already been consumed.', {
          code: 'INVALID_SBO_TOKEN',
        });
      }
      // Consume immediately (single-use)
      sboTokens.delete(req.sboToken);

      if (tokenRec.expiresAt <= nowMs) {
        emitAudit(
          meta.projectId,
          'PROTECTED_WRITE_DENIED',
          `Denied write on scene ${meta.id}: SBO token expired.`,
          { sceneId: meta.id, bindingId: binding.bindingId, tagKey: binding.tagKey, role: guard.role, actor: req.actor, code: 'SBO_TOKEN_EXPIRED' }
        );
        throw createHttpError(403, 'SBO token has expired. Please select again.', {
          code: 'SBO_TOKEN_EXPIRED',
        });
      }

      const matchesBinding = tokenRec.sceneId === meta.id && tokenRec.bindingId === binding.bindingId;
      const matchesActor = tokenRec.actor === req.actor;
      const matchesValue = Object.is(tokenRec.value, guard.normalizedValue);
      if (!matchesBinding || !matchesActor || !matchesValue) {
        emitAudit(
          meta.projectId,
          'PROTECTED_WRITE_DENIED',
          `Denied write on scene ${meta.id}: SBO token binding/actor/value mismatch.`,
          { sceneId: meta.id, bindingId: binding.bindingId, tagKey: binding.tagKey, role: guard.role, actor: req.actor, code: 'SBO_TOKEN_MISMATCH' }
        );
        throw createHttpError(403, 'SBO token does not match the requested scene, binding, actor, or value.', {
          code: 'SBO_TOKEN_MISMATCH',
        });
      }
      sboTokenVerified = true;
    }

    // 4. Enforce writeGuard.cooldownMs per (sceneId, bindingId, tagKey)
    const cooldownMs = Number(binding?.writeGuard?.cooldownMs ?? 0);
    const cooldownKey = `${meta.id}::${binding.bindingId}::${binding.tagKey}`;
    if (Number.isFinite(cooldownMs) && cooldownMs > 0) {
      const nowMs = Date.now();
      const lastTs = lastWriteAtByKey.get(cooldownKey);
      if (lastTs && (nowMs - lastTs) < cooldownMs) {
        const retryAfterMs = cooldownMs - (nowMs - lastTs);
        emitAudit(
          meta.projectId,
          'PROTECTED_WRITE_DENIED',
          `Denied write on "${binding.tagKey}": cooldown active (${retryAfterMs}ms remaining).`,
          {
            sceneId: meta.id,
            nodeId: binding.nodeId,
            bindingId: binding.bindingId,
            tagKey: binding.tagKey,
            role: guard.role,
            actor: req.actor,
            code: 'WRITE_COOLDOWN_ACTIVE',
            retryAfterMs,
          }
        );
        throw createHttpError(429, `Write cooldown active for "${binding.tagKey}". Retry after ${retryAfterMs}ms.`, {
          code: 'WRITE_COOLDOWN_ACTIVE',
          retryAfterMs,
        });
      }
    }

    if (!tagBus || typeof tagBus.writeTag !== 'function') {
      throw createHttpError(
        503,
        'Live telemetry tagBus is not attached; control write cannot be executed in offline standalone mode.',
        { code: 'TAG_BUS_UNAVAILABLE' }
      );
    }

    const writeDispatchedAt = Date.now();
    if (Number.isFinite(cooldownMs) && cooldownMs > 0) {
      lastWriteAtByKey.set(cooldownKey, writeDispatchedAt);
    }

    const mappingId = tagMeta?.id || tagMeta?.mappingId || binding.tagKey;
    let driverResult;
    try {
      driverResult = await tagBus.writeTag({
        projectId: meta.projectId,
        mappingId,
        tagKey: binding.tagKey,
        value: guard.normalizedValue,
        actor: req.actor,
        source: MODULE_ID,
      });
    } catch (err) {
      if (Number.isFinite(cooldownMs) && cooldownMs > 0 && lastWriteAtByKey.get(cooldownKey) === writeDispatchedAt) {
        lastWriteAtByKey.delete(cooldownKey);
      }
      throw err;
    }

    const auditLogged = emitAudit(
      meta.projectId,
      'PROTECTED_WRITE_EXECUTED',
      `Write ${binding.tagKey} = ${JSON.stringify(guard.normalizedValue)} by ${req.actor} (${guard.role})`,
      {
        sceneId: meta.id,
        nodeId: binding.nodeId,
        bindingId: binding.bindingId,
        tagKey: binding.tagKey,
        mappingId,
        value: guard.normalizedValue,
        role: guard.role,
        actor: req.actor,
        sboConfirmed: Boolean(sboTokenVerified || guard.sboConfirmed),
        sboTokenVerified,
      }
    );

    return {
      ok: true,
      verified: true,
      auditLogged,
      sceneId: meta.id,
      nodeId: binding.nodeId,
      bindingId: binding.bindingId,
      tagKey: binding.tagKey,
      mappingId,
      value: guard.normalizedValue,
      role: guard.role,
      actor: req.actor,
      sboConfirmed: Boolean(sboTokenVerified || guard.sboConfirmed),
      sboTokenVerified,
      driverResult: driverResult ?? { ok: true },
    };
  }

  function findComponentReferences(componentId) {
    return repo.findComponentReferences(componentId);
  }

  // ---- Dynamic Zones, Hybrid Main View, ERD Inter-Zone Links & ISA-18.2 Alarm Rollup ----
  function buildLiveTagMap(projectId) {
    const snap = tagBus && typeof tagBus.getLiveSnapshot === 'function'
      ? tagBus.getLiveSnapshot(projectId)
      : null;
    const liveMap = new Map();
    for (const t of snap?.tags || []) {
      const key = t?.tag ?? t?.tagKey;
      if (key) {
        liveMap.set(key, {
          ...t,
          tagKey: key,
          quality: String(t.quality || 'DISCONNECTED').toUpperCase(),
        });
      }
    }
    return { liveMap, tsMs: snap?.tsMs ?? Date.now() };
  }

  function listZones(sceneId) {
    const meta = requireSceneMeta(sceneId);
    ensureZonesFromLayersIfEmpty(meta.id);
    return repo.listZones(meta.id);
  }

  function setupZones(sceneId, payload = {}, ctx = {}) {
    assertWriteRole(ctx);
    const meta = requireSceneMeta(sceneId);
    const valid = assertValidation(validateZonesSetupInput(payload));

    const result = repo.runInTx(() => {
      if (valid.mainViewMode !== undefined) {
        repo.updateScene(meta.id, { mainViewMode: normalizeMainViewMode(valid.mainViewMode, 'cards') });
      }

      const nodes = repo.listNodes(meta.id);
      const nodeCountByLayer = new Map();
      for (const n of nodes) {
        if (!n?.layerId) continue;
        nodeCountByLayer.set(n.layerId, (nodeCountByLayer.get(n.layerId) || 0) + 1);
      }

      let zones = repo.listZones(meta.id);

      // zoneCount === 0: keep single Main Canvas by clearing only EMPTY zones (never destroys populated nodes!)
      if (valid.zoneCount === 0) {
        const removedIds = [];
        for (const z of zones) {
          const cnt = z.layerId ? (nodeCountByLayer.get(z.layerId) || 0) : 0;
          if (cnt === 0) {
            repo.deleteZone(meta.id, z.zoneId);
            removedIds.push(z.zoneId);
          }
        }
        return {
          zones: repo.listZones(meta.id),
          removedZoneIds: removedIds,
          mainViewMode: repo.getSceneMeta(meta.id)?.mainViewMode || 'cards',
        };
      }

      // Optionally prune empty trailing zones when shrinking below current count
      if (valid.resetEmpty && zones.length > valid.zoneCount) {
        for (let i = zones.length - 1; i >= valid.zoneCount; i--) {
          const z = zones[i];
          const cnt = z.layerId ? (nodeCountByLayer.get(z.layerId) || 0) : 0;
          if (cnt === 0) {
            repo.deleteZone(meta.id, z.zoneId);
          }
        }
        zones = repo.listZones(meta.id);
      }

      // Ensure N zones exist (empty until user populates them; editable names!)
      const targetZones = [...zones];
      const existingKeys = new Set(targetZones.map((z) => z.zoneKey));
      let nextNum = 1;
      while (targetZones.length < valid.zoneCount) {
        let candidateKey = `zone-${nextNum}`;
        while (existingKeys.has(candidateKey)) {
          nextNum += 1;
          candidateKey = `zone-${nextNum}`;
        }
        existingKeys.add(candidateKey);
        const zoneOrder = targetZones.length;
        const zoneName = `Zone ${nextNum}`;
        const layer = repo.upsertLayer(meta.id, {
          layerKey: candidateKey,
          name: zoneName,
          elevationM: zoneOrder * 4,
          visible: true,
          sortOrder: zoneOrder,
        });
        const created = repo.upsertZone(meta.id, {
          layerId: layer.id,
          zoneKey: candidateKey,
          name: zoneName,
          zoneOrder,
          publishedToMain: false,
          mainPos2d: {},
          mainTransform3d: {},
          cardConfig: { kpis: [] },
        });
        targetZones.push(created);
        nextNum += 1;
      }

      // Compute clean non-overlapping positions ONLY for zones that do not have explicit coordinates yet
      const defaultPos = computeDefaultZoneCardPositions(targetZones, 1920, 1080);
      const defaultT3d = computeDefaultZoneTransforms3d(targetZones);
      const layoutUpdates = [];
      for (let i = 0; i < targetZones.length; i++) {
        const z = targetZones[i];
        const hasPos2d = z.mainPos2d && Number.isFinite(Number(z.mainPos2d.x)) && Number.isFinite(Number(z.mainPos2d.y));
        const hasPos3d = z.mainTransform3d && Array.isArray(z.mainTransform3d.position) && z.mainTransform3d.position.length === 3;
        if (!hasPos2d || !hasPos3d) {
          layoutUpdates.push({
            zoneId: z.zoneId,
            mainPos2d: hasPos2d ? z.mainPos2d : {
              x: defaultPos[i].x,
              y: defaultPos[i].y,
              width: defaultPos[i].width,
              height: defaultPos[i].height,
            },
            mainTransform3d: hasPos3d ? z.mainTransform3d : {
              position: defaultT3d[i].position,
              rotation: defaultT3d[i].rotation,
              scale: defaultT3d[i].scale,
            },
          });
        }
      }
      if (layoutUpdates.length > 0) {
        repo.updateZoneLayoutsBatch(meta.id, layoutUpdates);
      }

      return {
        zones: repo.listZones(meta.id),
        removedZoneIds: [],
        mainViewMode: repo.getSceneMeta(meta.id)?.mainViewMode || 'cards',
      };
    });

    emitAudit(
      meta.projectId,
      'ZONES_CONFIGURED',
      `Configured zones on scene ${meta.id}: count=${result.zones.length}, mainViewMode=${result.mainViewMode}`,
      { sceneId: meta.id, zoneCount: result.zones.length, mainViewMode: result.mainViewMode }
    );
    return result;
  }

  function createZone(sceneId, input, ctx = {}) {
    assertWriteRole(ctx);
    const meta = requireSceneMeta(sceneId);
    const valid = assertValidation(validateZoneInput(input, { partial: false }));
    const rawExplicitKey = input?.zoneKey ?? input?.zone_key;
    const hasExplicitZoneKey = typeof rawExplicitKey === 'string' && rawExplicitKey.trim().length > 0;

    const created = repo.runInTx(() => {
      const existingZones = repo.listZones(meta.id);
      let resolvedZoneKey = valid.zoneKey;

      // M-4: Reject explicit duplicate zoneKey with 409; auto-disambiguate (-2, -3, ...) when derived from name
      // so creating a similarly-named zone never silently overwrites an existing zone.
      if (repo.getZoneByKey(meta.id, resolvedZoneKey)) {
        if (hasExplicitZoneKey) {
          throw createHttpError(
            409,
            `Zone key "${resolvedZoneKey}" already exists in scene "${meta.id}".`,
            { code: 'DUPLICATE_ZONE_KEY', zoneKey: resolvedZoneKey }
          );
        }
        const baseKey = resolvedZoneKey.slice(0, 56);
        let suffix = 2;
        while (repo.getZoneByKey(meta.id, `${baseKey}-${suffix}`)) {
          suffix += 1;
        }
        resolvedZoneKey = `${baseKey}-${suffix}`;
      }

      let layerId = valid.layerId ?? null;
      if (!layerId) {
        const existingLayerKeys = new Set(repo.listLayers(meta.id).map((l) => l.layerKey));
        let layerKey = resolvedZoneKey;
        if (existingLayerKeys.has(layerKey)) {
          const baseLayerKey = layerKey.slice(0, 56);
          let layerSuffix = 2;
          while (existingLayerKeys.has(`${baseLayerKey}-${layerSuffix}`)) {
            layerSuffix += 1;
          }
          layerKey = `${baseLayerKey}-${layerSuffix}`;
        }
        const layer = repo.upsertLayer(meta.id, {
          layerKey,
          name: valid.name,
          elevationM: existingZones.length * 4,
          visible: true,
          sortOrder: valid.zoneOrder ?? existingZones.length,
        });
        layerId = layer.id;
      }

      const nextList = [...existingZones, { zoneKey: resolvedZoneKey }];
      const defPos = computeDefaultZoneCardPositions(nextList, 1920, 1080);
      const defT3d = computeDefaultZoneTransforms3d(nextList);
      const slotIdx = nextList.length - 1;

      const mainPos2d = valid.mainPos2d && Number.isFinite(Number(valid.mainPos2d.x))
        ? valid.mainPos2d
        : {
          x: defPos[slotIdx].x,
          y: defPos[slotIdx].y,
          width: defPos[slotIdx].width,
          height: defPos[slotIdx].height,
        };
      const mainTransform3d = valid.mainTransform3d && Array.isArray(valid.mainTransform3d.position)
        ? valid.mainTransform3d
        : {
          position: defT3d[slotIdx].position,
          rotation: defT3d[slotIdx].rotation,
          scale: defT3d[slotIdx].scale,
        };

      return repo.upsertZone(meta.id, {
        ...valid,
        zoneKey: resolvedZoneKey,
        layerId,
        zoneOrder: input?.zoneOrder !== undefined ? valid.zoneOrder : existingZones.length,
        mainPos2d,
        mainTransform3d,
      });
    });

    emitAudit(meta.projectId, 'ZONE_CREATED', `Created zone "${created.name}" (${created.zoneId})`, {
      sceneId: meta.id,
      zoneId: created.zoneId,
    });
    return created;
  }

  function updateZone(sceneId, zoneId, patch, ctx = {}) {
    assertWriteRole(ctx);
    const meta = requireSceneMeta(sceneId);
    const existing = repo.getZone(meta.id, zoneId);
    if (!existing) {
      throw createHttpError(404, `Zone "${zoneId}" was not found on scene "${meta.id}".`, {
        code: 'ZONE_NOT_FOUND',
        zoneId,
      });
    }
    const valid = assertValidation(validateZoneInput(patch, { partial: true }));
    const updated = repo.runInTx(() => {
      const saved = repo.upsertZone(meta.id, {
        ...valid,
        zoneId: existing.zoneId,
        zoneKey: valid.zoneKey ?? existing.zoneKey,
        mainPos2d: valid.mainPos2d ? { ...existing.mainPos2d, ...valid.mainPos2d } : existing.mainPos2d,
        mainTransform3d: valid.mainTransform3d
          ? { ...existing.mainTransform3d, ...valid.mainTransform3d }
          : existing.mainTransform3d,
        cardConfig: valid.cardConfig ? { ...existing.cardConfig, ...valid.cardConfig } : existing.cardConfig,
      });
      // Keep linked scene_layers name synchronized with the zone label
      if (valid.name !== undefined && saved.layerId) {
        const layers = repo.listLayers(meta.id);
        const linked = layers.find((l) => l.id === saved.layerId);
        if (linked) {
          repo.upsertLayer(meta.id, {
            id: linked.id,
            layerKey: linked.layerKey,
            name: valid.name,
            elevationM: linked.elevationM,
            visible: linked.visible,
            sortOrder: saved.zoneOrder,
          });
        }
      }
      return saved;
    });

    emitAudit(meta.projectId, 'ZONE_UPDATED', `Updated zone "${updated.name}" (${updated.zoneId})`, {
      sceneId: meta.id,
      zoneId: updated.zoneId,
    });
    return updated;
  }

  function deleteZone(sceneId, zoneId, ctx = {}) {
    assertWriteRole(ctx);
    const meta = requireSceneMeta(sceneId);
    const deleted = repo.deleteZone(meta.id, zoneId);
    if (!deleted) {
      throw createHttpError(404, `Zone "${zoneId}" was not found on scene "${meta.id}".`, {
        code: 'ZONE_NOT_FOUND',
        zoneId,
      });
    }
    emitAudit(meta.projectId, 'ZONE_DELETED', `Deleted zone "${zoneId}" from scene ${meta.id}`, {
      sceneId: meta.id,
      zoneId,
    });
    return { deleted: true, sceneId: meta.id, zoneId };
  }

  function publishZoneToMain(sceneId, zoneId, payload = {}, ctx = {}) {
    assertWriteRole(ctx);
    const published = payload?.published !== undefined
      ? Boolean(payload.published)
      : (payload?.publishedToMain !== undefined ? Boolean(payload.publishedToMain) : true);
    const patch = { publishedToMain: published };
    if (payload?.mainPos2d !== undefined) patch.mainPos2d = payload.mainPos2d;
    if (payload?.mainTransform3d !== undefined) patch.mainTransform3d = payload.mainTransform3d;
    if (payload?.cardConfig !== undefined) patch.cardConfig = payload.cardConfig;
    return updateZone(sceneId, zoneId, patch, ctx);
  }

  function saveMainZoneLayouts(sceneId, payload, ctx = {}) {
    assertWriteRole(ctx);
    const meta = requireSceneMeta(sceneId);
    const layouts = assertValidation(validateMainZoneLayoutsInput(payload));
    const updated = repo.updateZoneLayoutsBatch(meta.id, layouts);
    emitAudit(meta.projectId, 'ZONES_LAYOUT_SAVED', `Saved Main View layout for ${updated.length} zone(s)`, {
      sceneId: meta.id,
      count: updated.length,
    });
    return { sceneId: meta.id, zones: updated };
  }

  function listInterlinks(sceneId) {
    const meta = requireSceneMeta(sceneId);
    ensureZonesFromLayersIfEmpty(meta.id);
    const zones = repo.listZones(meta.id);
    const nodes = repo.listNodes(meta.id);
    const edges = repo.listEdges(meta.id);
    const explicit = repo.listInterlinks(meta.id);
    const merged = deriveInterZoneLinks({
      zones,
      nodes,
      edges,
      explicitInterlinks: explicit,
    });
    return { explicit, interlinks: merged };
  }

  function upsertInterlink(sceneId, input, ctx = {}) {
    assertWriteRole(ctx);
    const meta = requireSceneMeta(sceneId);
    const valid = assertValidation(validateInterlinkInput(input));
    if (!repo.getZone(meta.id, valid.fromZoneId)) {
      throw createHttpError(400, `Source zone "${valid.fromZoneId}" does not exist in scene "${meta.id}".`, {
        code: 'INVALID_INTERLINK_ZONE',
        zoneId: valid.fromZoneId,
      });
    }
    if (!repo.getZone(meta.id, valid.toZoneId)) {
      throw createHttpError(400, `Target zone "${valid.toZoneId}" does not exist in scene "${meta.id}".`, {
        code: 'INVALID_INTERLINK_ZONE',
        zoneId: valid.toZoneId,
      });
    }
    const saved = repo.upsertInterlink(meta.id, valid);
    emitAudit(meta.projectId, 'INTERLINK_UPSERTED', `Linked zone ${saved.fromZoneId} -> ${saved.toZoneId} (${saved.medium})`, {
      sceneId: meta.id,
      linkId: saved.linkId,
    });
    return saved;
  }

  function deleteInterlink(sceneId, linkId, ctx = {}) {
    assertWriteRole(ctx);
    const meta = requireSceneMeta(sceneId);
    const deleted = repo.deleteInterlink(meta.id, linkId);
    if (!deleted) {
      throw createHttpError(404, `Interlink "${linkId}" was not found on scene "${meta.id}".`, {
        code: 'INTERLINK_NOT_FOUND',
        linkId,
      });
    }
    emitAudit(meta.projectId, 'INTERLINK_DELETED', `Deleted interlink "${linkId}" from scene ${meta.id}`, {
      sceneId: meta.id,
      linkId,
    });
    return { deleted: true, sceneId: meta.id, linkId };
  }

  function acknowledgeZoneAlarm(sceneId, payload = {}, ctx = {}) {
    assertAckRole(ctx);
    const meta = requireSceneMeta(sceneId);
    const alarmKey = String(payload?.alarmKey ?? payload?.alarm_key ?? '').trim();
    if (!alarmKey || alarmKey.length > 240) {
      throw createHttpError(400, 'A valid alarmKey (1..240 chars) is required.', {
        code: 'INVALID_ALARM_KEY',
      });
    }
    const actor = String(ctx?.actor || ctx?.user?.username || payload?.actor || 'operator').trim() || 'operator';
    const ack = repo.acknowledgeAlarm(meta.id, alarmKey, actor);
    emitAudit(meta.projectId, 'ALARM_ACKNOWLEDGED', `Acknowledged alarm "${alarmKey}" by ${actor}`, {
      sceneId: meta.id,
      alarmKey,
      actor,
    });
    return ack;
  }

  function getZonesSummary(sceneId) {
    const sid = String(sceneId || '').trim();
    if (!sid) {
      throw createHttpError(400, 'sceneId is required.', { code: 'SCENE_ID_REQUIRED' });
    }
    ensureZonesFromLayersIfEmpty(sid);
    const scene = requireSceneFull(sid);
    const { liveMap, tsMs } = buildLiveTagMap(scene.projectId);
    const ackRows = scene.alarmAcks || repo.listAlarmAcks(scene.id);
    const ackedAlarmKeys = new Set(ackRows.map((a) => a.alarmKey));

    const nodesByLayer = new Map();
    for (const n of scene.nodes || []) {
      if (!n?.layerId) continue;
      if (!nodesByLayer.has(n.layerId)) nodesByLayer.set(n.layerId, []);
      nodesByLayer.get(n.layerId).push(n);
    }

    const zoneSummaries = (scene.zones || []).map((zone) => {
      const zoneNodes = zone.layerId ? (nodesByLayer.get(zone.layerId) || []) : [];
      const alarmRollup = computeZoneAlarmRollup({
        zone,
        zoneNodes,
        bindings: scene.bindings || [],
        logicRules: scene.logicRules || [],
        liveMap,
        ackedAlarmKeys,
        nowMs: tsMs,
      });
      const kpis = evaluateZoneCardKpis({
        cardConfig: zone.cardConfig,
        liveMap,
        nowMs: tsMs,
      });
      return {
        ...zone,
        nodeCount: zoneNodes.length,
        alarmRollup,
        kpis,
      };
    });

    const interlinks = deriveInterZoneLinks({
      zones: scene.zones || [],
      nodes: scene.nodes || [],
      edges: scene.edges || [],
      explicitInterlinks: scene.interlinks || [],
    });

    return {
      sceneId: scene.id,
      projectId: scene.projectId,
      mainViewMode: scene.mainViewMode || 'cards',
      tsMs,
      zones: zoneSummaries,
      interlinks,
      alarmAcks: ackRows,
    };
  }

  function close() {
    sceneTagSetCache.clear();
    sboTokens.clear();
    lastWriteAtByKey.clear();
    designDb.close();
  }

  return {
    db: designDb,
    repo,
    health,
    listScenes,
    getOrCreateProjectScene,
    getScene,
    createScene,
    updateScene,
    deleteScene,
    upsertLayer,
    deleteLayer,
    addNode,
    updateNode,
    deleteNode,
    addEdge,
    updateEdge,
    deleteEdge,
    upsertBinding,
    createBinding,
    deleteBinding,
    listLogicRules,
    upsertLogicRule,
    deleteLogicRule,
    autoBindNode,
    applyBlueprint,
    validateScene,
    listRevisions,
    saveRevision,
    rollbackRevision,
    getLiveSceneTelemetry,
    subscribeSceneTelemetry,
    selectProtectedWrite,
    executeProtectedWrite,
    getProjectDevicesAndTags,
    getProjectDesignFeature,
    setProjectFeatureMode,
    getProjectMetaSafe,
    listZones,
    setupZones,
    createZone,
    updateZone,
    deleteZone,
    publishZoneToMain,
    saveMainZoneLayouts,
    listInterlinks,
    upsertInterlink,
    deleteInterlink,
    acknowledgeZoneAlarm,
    getZonesSummary,
    findComponentReferences,
    close,
  };
}
