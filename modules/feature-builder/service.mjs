// Application service for the Modular Feature Builder workbench.
// Decoupled from other feature modules (ZERO cross-module JS imports).
// Syncs directly with ngx_mod_historian_config and ngx_mod_alarm_rules SQLite tables if present.

import path from 'node:path';
import {
  MODULE_CATALOG,
  MODULE_BY_ID,
  FEATURE_PRESETS,
  NUMERIC_DATA_TYPES,
  ORDERED_ALARM_OPERATORS,
  normalizeAskAiDbEngine,
  normalizeDesignViewMode,
  normalizeFeatureConfig,
  normalizeStartupDesignZones,
  runPreflightChecks,
} from '../_core/moduleContracts.mjs';
import { createHttpError } from '../_core/httpUtils.mjs';
import {
  applyPresetToConfig,
  parseLocalFeaturePrompt,
  buildBulkAlarmDrafts,
  mergeConfigDiff,
  buildFeatureTagMatrix,
  filterEligibleTagsForFeature,
} from './domain.mjs';

function normalizeProjectId(projectId) {
  const pid = String(projectId || '').trim();
  if (!pid) {
    throw createHttpError(400, 'projectId is required.', { code: 'PROJECT_ID_REQUIRED' });
  }
  return pid;
}

function isWritableMapping(m) {
  return Boolean(m && (m.writeEnabled === true || m.access === 'write' || m.access === 'read-write'));
}

function summarizeCommConfig(commConfig) {
  const devices = Array.isArray(commConfig?.devices) ? commConfig.devices : [];
  const mappings = Array.isArray(commConfig?.mappings) ? commConfig.mappings : [];
  const protocols = [...new Set(devices.map((d) => String(d?.protocol || '').trim()).filter(Boolean))];
  const deviceTagCounts = {};

  let numericTagCount = 0;
  let booleanTagCount = 0;
  let writableTagCount = 0;

  for (const m of mappings) {
    if (!m || m.enabled === false) continue;
    if (m.deviceId) {
      deviceTagCounts[m.deviceId] = (deviceTagCounts[m.deviceId] || 0) + 1;
    }
    const dt = String(m.type || '').trim().toLowerCase();
    if (NUMERIC_DATA_TYPES.has(dt)) numericTagCount++;
    if (dt === 'boolean' || dt === 'bool') booleanTagCount++;
    if (isWritableMapping(m)) writableTagCount++;
  }

  return {
    deviceCount: devices.length,
    configuredDeviceCount: devices.filter((d) => typeof d?.protocol === 'string' && d.protocol.trim().length > 0).length,
    tagCount: mappings.length,
    numericTagCount,
    booleanTagCount,
    writableTagCount,
    protocols,
    deviceTagCounts,
  };
}

function mapPriorityToAlarmSeverity(priority) {
  const s = String(priority || 'medium').trim().toLowerCase();
  if (s === 'critical' || s === 'crit') return 'critical';
  if (s === 'high') return 'high';
  if (s === 'low' || s === 'diagnostic') return 'low';
  return 'medium';
}

function tableExists(db, tableName) {
  if (!db) return false;
  try {
    const row = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(tableName);
    return Boolean(row && row.name === tableName);
  } catch {
    return false;
  }
}

function sanitizeAiDiff(rawDiff, commConfig) {
  const mappings = Array.isArray(commConfig?.mappings) ? commConfig.mappings : [];
  const mappingByTag = new Map();
  for (const m of mappings) {
    if (m && typeof m.tag === 'string' && m.tag.trim()) {
      mappingByTag.set(m.tag.trim(), m);
    }
  }

  const diff = {
    modules: {},
    historian: {},
    alarmsToAdd: [],
    notes: [],
    warnings: [],
  };

  if (!rawDiff || typeof rawDiff !== 'object' || Array.isArray(rawDiff)) {
    diff.warnings.push('AI response did not return a valid diff object.');
    return diff;
  }

  if (typeof rawDiff.preset === 'string' && Object.prototype.hasOwnProperty.call(FEATURE_PRESETS, rawDiff.preset.trim())) {
    diff.preset = rawDiff.preset.trim();
  }

  if (rawDiff.modules && typeof rawDiff.modules === 'object' && !Array.isArray(rawDiff.modules)) {
    for (const [id, val] of Object.entries(rawDiff.modules)) {
      if (!Object.prototype.hasOwnProperty.call(MODULE_BY_ID, id)) {
        diff.warnings.push(`Dropped unknown module ID "${id}" proposed by AI.`);
        continue;
      }
      if (typeof val === 'boolean') {
        diff.modules[id] = val;
      }
    }
  }

  if (rawDiff.historian && typeof rawDiff.historian === 'object' && !Array.isArray(rawDiff.historian)) {
    const h = rawDiff.historian;
    if (h.intervalMs !== undefined && Number.isFinite(Number(h.intervalMs)) && Number(h.intervalMs) >= 250) {
      diff.historian.intervalMs = Math.floor(Number(h.intervalMs));
    }
    if (h.covDeadband !== undefined && Number.isFinite(Number(h.covDeadband)) && Number(h.covDeadband) >= 0) {
      diff.historian.covDeadband = Number(h.covDeadband);
    }
    if (h.retentionDays !== undefined && Number.isFinite(Number(h.retentionDays)) && Number(h.retentionDays) >= 1) {
      diff.historian.retentionDays = Math.floor(Number(h.retentionDays));
    }
    if (h.tags === 'ALL' || h.tags === 'ALL_NUMERIC') {
      diff.historian.tags = h.tags;
    } else if (Array.isArray(h.tags)) {
      const verified = [];
      for (const rawTag of h.tags) {
        const tag = String(rawTag || '').trim();
        if (!tag) continue;
        if (mappingByTag.has(tag)) {
          if (!verified.includes(tag)) verified.push(tag);
        } else {
          diff.warnings.push(`Dropped hallucinated historian tag "${tag}" (not registered in this project).`);
        }
      }
      if (verified.length > 0) {
        diff.historian.tags = verified;
      }
    }
  }

  const rawAiDesign =
    rawDiff.designStudio && typeof rawDiff.designStudio === 'object' && !Array.isArray(rawDiff.designStudio)
      ? rawDiff.designStudio
      : (rawDiff.design && typeof rawDiff.design === 'object' && !Array.isArray(rawDiff.design) ? rawDiff.design : null);
  if (rawAiDesign && rawAiDesign.viewMode !== undefined) {
    const normalizedMode = normalizeDesignViewMode(rawAiDesign.viewMode, '');
    if (normalizedMode) {
      diff.designStudio = { viewMode: normalizedMode };
    } else {
      diff.warnings.push(`Dropped invalid designStudio.viewMode "${String(rawAiDesign.viewMode)}" proposed by AI.`);
    }
  }

  const rawAiAskAi =
    rawDiff.askAi && typeof rawDiff.askAi === 'object' && !Array.isArray(rawDiff.askAi)
      ? rawDiff.askAi
      : null;
  if (rawAiAskAi && (rawAiAskAi.dbEngine !== undefined || rawAiAskAi.databaseEngine !== undefined)) {
    const rawEngine = rawAiAskAi.dbEngine ?? rawAiAskAi.databaseEngine;
    const normalizedEngine = normalizeAskAiDbEngine(rawEngine, '');
    if (normalizedEngine) {
      diff.askAi = { dbEngine: normalizedEngine };
    } else {
      diff.warnings.push(`Dropped invalid askAi.dbEngine "${String(rawEngine)}" proposed by AI.`);
    }
  }

  if (Array.isArray(rawDiff.alarmsToAdd)) {
    const validOps = new Set(['>', '>=', '<', '<=', '==', '!=']);
    for (let i = 0; i < rawDiff.alarmsToAdd.length; i++) {
      const r = rawDiff.alarmsToAdd[i];
      if (!r || typeof r !== 'object') continue;
      const tag = String(r.tag || '').trim();
      const mapping = mappingByTag.get(tag);
      if (!mapping) {
        diff.warnings.push(`Dropped hallucinated alarm tag "${tag || '(empty)'}" (not registered in this project).`);
        continue;
      }
      const rawOp = String(r.operator || '>').trim();
      const op = validOps.has(rawOp) ? rawOp : '>';
      const dt = String(mapping.type || '').trim().toLowerCase();
      if (ORDERED_ALARM_OPERATORS.has(op) && !NUMERIC_DATA_TYPES.has(dt)) {
        diff.warnings.push(`Dropped alarm on "${tag}": operator "${op}" is incompatible with data type "${mapping.type}".`);
        continue;
      }
      let threshold = r.threshold;
      if (ORDERED_ALARM_OPERATORS.has(op)) {
        const n = Number(threshold);
        if (!Number.isFinite(n)) {
          diff.warnings.push(`Dropped alarm on "${tag}": threshold must be a finite number for operator "${op}".`);
          continue;
        }
        threshold = n;
      } else if (dt === 'boolean' || dt === 'bool') {
        threshold = threshold === true || String(threshold).toLowerCase() === 'true' || Number(threshold) === 1;
      }
      const rawPrio = String(r.priority || r.severity || 'MEDIUM').toUpperCase();
      const priority = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'DIAGNOSTIC'].includes(rawPrio) ? rawPrio : 'MEDIUM';

      diff.alarmsToAdd.push({
        id: typeof r.id === 'string' && r.id.trim()
          ? r.id.trim().slice(0, 64)
          : `ai_alm_${Date.now()}_${i + 1}`,
        name: typeof r.name === 'string' && r.name.trim()
          ? r.name.trim().slice(0, 120)
          : `${tag} ${op} ${threshold}`,
        tag,
        deviceId: mapping.deviceId || null,
        operator: op,
        threshold,
        deadband: Number.isFinite(Number(r.deadband)) && Number(r.deadband) >= 0 ? Number(r.deadband) : 0,
        delayMs: Number.isFinite(Number(r.delayMs)) && Number(r.delayMs) >= 0 ? Math.floor(Number(r.delayMs)) : 0,
        priority,
        unit: mapping.unit || '',
        message: typeof r.message === 'string' ? r.message.trim().slice(0, 240) : '',
        enabled: false,
      });
    }
  }

  if (Array.isArray(rawDiff.notes)) {
    for (const n of rawDiff.notes) {
      const text = String(n || '').trim();
      if (text) diff.notes.push(text.slice(0, 300));
    }
  }

  return diff;
}

/**
 * Create the Feature Builder application service.
 */
export function createFeatureBuilderService({
  runtimeDb,
  tagBus = null,
  featureProjectStore,
  entitlements = null,
  getProjectComm = null,
  getProjectMeta = null,
  getProjectSubScadasExportBundle = null,
  getCatalogProfileDetail = null,
  mapCatalogPointToMapping = null,
  archiveBuild = null,
  getBuildZip = null,
  listProjectBuilds = null,
  providerManager = null,
  designStudioService = null,
  componentLibraryService = null,
  modulesDir = null,
  catalog = MODULE_CATALOG,
  presets = FEATURE_PRESETS,
} = {}) {
  if (!featureProjectStore) {
    throw new Error('createFeatureBuilderService requires featureProjectStore.');
  }

  const SAFE_TAG_RE = /^[A-Za-z0-9_.\-/:]+$/;
  const FORBIDDEN_KEYS = Object.freeze(new Set(['__proto__', 'constructor', 'prototype']));
  const KNOWN_FEATURE_IDS = Object.freeze(new Set(MODULE_CATALOG.map((m) => m.id)));
  const hasForbiddenTagSegment = (tag) =>
    typeof tag === 'string' && tag.split('.').some((seg) => FORBIDDEN_KEYS.has(seg.trim()));

  function loadCommConfig(projectId) {
    if (typeof getProjectComm !== 'function') {
      return { version: 1, devices: [], mappings: [] };
    }
    const raw = getProjectComm(projectId);
    return {
      version: 1,
      devices: Array.isArray(raw?.devices) ? raw.devices : [],
      mappings: Array.isArray(raw?.mappings) ? raw.mappings : [],
    };
  }

  function collectLockedCatalogPoints(commConfig) {
    if (typeof getCatalogProfileDetail !== 'function' || typeof mapCatalogPointToMapping !== 'function') {
      return [];
    }
    const devices = Array.isArray(commConfig?.devices) ? commConfig.devices : [];
    const mappings = Array.isArray(commConfig?.mappings) ? commConfig.mappings : [];
    const usedTags = new Set(
      mappings.map((m) => String(m?.tag || '').trim()).filter(Boolean)
    );
    const locked = [];

    for (const dev of devices) {
      if (!dev || !dev.profileId) continue;
      let detail = null;
      try {
        detail = getCatalogProfileDetail(dev.profileId);
      } catch {
        continue;
      }
      const points = Array.isArray(detail?.points) ? detail.points : [];
      if (points.length === 0) continue;

      const existingDevMappings = mappings.filter((m) => m && m.deviceId === dev.id);

      for (let idx = 0; idx < points.length; idx++) {
        const pt = points[idx];
        if (!pt) continue;
        let preview;
        try {
          preview = mapCatalogPointToMapping(dev, pt, new Set(), idx);
        } catch {
          continue;
        }
        if (!preview || !preview.tag) continue;

        const alreadyMapped = existingDevMappings.some((m) => {
          if (!m) return false;
          if (m.tag && m.tag === preview.tag) return true;
          if (m.pointId !== undefined && m.pointId !== null && String(m.pointId) === String(pt.id)) return true;
          if (m.profilePointId !== undefined && m.profilePointId !== null && String(m.profilePointId) === String(pt.id)) return true;
          if (
            preview.address !== undefined &&
            m.address !== undefined &&
            Number(m.address) === Number(preview.address) &&
            m.area === preview.area
          ) {
            return true;
          }
          if (preview.nodeId && m.nodeId && m.nodeId === preview.nodeId) return true;
          return false;
        });

        if (alreadyMapped) continue;

        let resolvedTag = String(preview.tag).trim();
        if (usedTags.has(resolvedTag)) {
          const base = resolvedTag;
          let suffix = 2;
          while (usedTags.has(`${base}_${suffix}`)) {
            suffix += 1;
          }
          resolvedTag = `${base}_${suffix}`.slice(0, 158);
        }
        usedTags.add(resolvedTag);

        const resolvedPreview = { ...preview, tag: resolvedTag };
        const displayAddress =
          pt.modbus?.originalAddress ||
          (pt.modbus?.wireAddress !== undefined
            ? `0x${Number(pt.modbus.wireAddress).toString(16).toUpperCase().padStart(4, '0')}`
            : (resolvedPreview.address !== undefined
              ? String(resolvedPreview.address)
              : (resolvedPreview.nodeId || pt.nativeMapping?.displayAddress || '')));

        locked.push({
          pointId: pt.id,
          deviceId: dev.id,
          deviceName: dev.name || dev.id,
          protocol: dev.protocol || '',
          profileId: dev.profileId,
          name: pt.name || pt.pointCode || resolvedTag,
          pointCode: pt.pointCode || '',
          tag: resolvedTag,
          type: resolvedPreview.type || pt.dataType || 'uint16',
          unit: resolvedPreview.unit || pt.unit || '',
          access: resolvedPreview.access || (pt.writeAllowed ? 'read-write' : 'read'),
          writeEnabled: Boolean(resolvedPreview.writeEnabled),
          displayAddress,
          mapping: {
            ...resolvedPreview,
            pointId: pt.id,
            pointCode: pt.pointCode || '',
            enabled: true,
          },
        });
      }
    }

    return locked;
  }

  function summarizeLockedCatalogPoints(lockedPoints) {
    return (Array.isArray(lockedPoints) ? lockedPoints : []).map((p) => ({
      pointId: p.pointId,
      deviceId: p.deviceId,
      deviceName: p.deviceName,
      protocol: p.protocol,
      profileId: p.profileId,
      name: p.name,
      pointCode: p.pointCode,
      tag: p.tag,
      type: p.type,
      unit: p.unit,
      access: p.access,
      writeEnabled: p.writeEnabled,
      displayAddress: p.displayAddress,
    }));
  }

  function loadProjectMeta(projectId) {
    if (typeof getProjectMeta !== 'function') {
      return { id: projectId, name: projectId, type: 'SCADA', deviceConfigs: [] };
    }
    const meta = getProjectMeta(projectId);
    if (!meta) {
      throw createHttpError(404, `Project "${projectId}" not found.`, { code: 'PROJECT_NOT_FOUND' });
    }
    return meta;
  }

  function syncHistorianConfigTable(projectId, normalized) {
    const db = runtimeDb?.db;
    if (!tableExists(db, 'ngx_mod_historian_config')) return { synced: false };

    const enabled = normalized.modules.historian === true ? 1 : 0;
    const intervalMs = normalized.historian.intervalMs;
    const covDeadband = normalized.historian.covDeadband;
    const retentionDays = normalized.historian.retentionDays;
    let mode = 'ALL_NUMERIC';
    let tagsJson = '[]';
    if (normalized.historian.tags === 'ALL' || normalized.historian.tags === 'ALL_NUMERIC') {
      mode = normalized.historian.tags;
      tagsJson = '[]';
    } else if (Array.isArray(normalized.historian.tags)) {
      mode = 'SELECTED';
      tagsJson = JSON.stringify(normalized.historian.tags);
    }
    const updatedAt = new Date().toISOString();

    db.prepare(`
      INSERT INTO ngx_mod_historian_config (
        project_id, enabled, interval_ms, cov_deadband, retention_days, mode, tags_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(project_id) DO UPDATE SET
        enabled = excluded.enabled,
        interval_ms = excluded.interval_ms,
        cov_deadband = excluded.cov_deadband,
        retention_days = excluded.retention_days,
        mode = excluded.mode,
        tags_json = excluded.tags_json,
        updated_at = excluded.updated_at
    `).run(projectId, enabled, intervalMs, covDeadband, retentionDays, mode, tagsJson, updatedAt);

    return { synced: true, mode, enabled: Boolean(enabled) };
  }

  function syncAlarmRulesTable(projectId, normalized, commConfig) {
    const db = runtimeDb?.db;
    if (!tableExists(db, 'ngx_mod_alarm_rules')) return { synced: false, upserted: 0 };

    const mappingByTag = new Map(
      (commConfig.mappings || [])
        .filter((m) => m && typeof m.tag === 'string')
        .map((m) => [m.tag, m])
    );

    const rules = Array.isArray(normalized.alarms?.rules) ? normalized.alarms.rules : [];
    const now = new Date().toISOString();

    // Preserves existing `enabled` state on conflict so operator runtime toggles are never clobbered.
    const upsertStmt = db.prepare(`
      INSERT INTO ngx_mod_alarm_rules (
        id, project_id, name, tag_name, device_id, operator, threshold_json,
        severity, deadband, delay_seconds, acknowledge_required, enabled,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        tag_name = excluded.tag_name,
        device_id = COALESCE(excluded.device_id, ngx_mod_alarm_rules.device_id),
        operator = excluded.operator,
        threshold_json = excluded.threshold_json,
        severity = excluded.severity,
        deadband = excluded.deadband,
        delay_seconds = excluded.delay_seconds,
        acknowledge_required = excluded.acknowledge_required,
        updated_at = excluded.updated_at
    `);

    const runSync = () => {
      let count = 0;
      for (const rule of rules) {
        if (!rule || !rule.tag) continue;
        const mapping = mappingByTag.get(rule.tag);
        const deviceId = mapping?.deviceId || rule.deviceId || null;
        const severity = mapPriorityToAlarmSeverity(rule.priority);
        const delaySeconds = Number.isFinite(Number(rule.delayMs)) ? Number(rule.delayMs) / 1000 : 0;
        const thresholdJson = JSON.stringify(rule.threshold);
        const enabledInt = rule.enabled === true ? 1 : 0;
        const canonicalId = rule.id.startsWith(`cfg_${projectId}_`)
          ? rule.id
          : `cfg_${projectId}_${rule.id}`;

        upsertStmt.run(
          canonicalId,
          projectId,
          rule.name,
          rule.tag,
          deviceId,
          rule.operator,
          thresholdJson,
          severity,
          Number(rule.deadband || 0),
          delaySeconds,
          1,
          enabledInt,
          now,
          now
        );
        count++;
      }
      return count;
    };

    const upserted = typeof runtimeDb?.runInTx === 'function' ? runtimeDb.runInTx(runSync) : runSync();
    return { synced: true, upserted };
  }

  // Thin read-only adapter: lists saved Design Studio zones for the Startup View picker
  // without coupling Feature Builder to Design Studio internals or failing if Design Studio is absent.
  function loadDesignZonesSummary(projectId) {
    if (!designStudioService || typeof designStudioService.listScenes !== 'function') {
      return [];
    }
    try {
      const summaries = designStudioService.listScenes({ projectId });
      if (!Array.isArray(summaries) || summaries.length === 0) return [];
      for (const meta of summaries) {
        if (!meta?.id) continue;
        // Prefer full scene zones (or dedicated listZones if available) for the first populated scene.
        let rawZones = [];
        if (typeof designStudioService.listZones === 'function') {
          try {
            const zList = designStudioService.listZones(meta.id);
            if (Array.isArray(zList) && zList.length > 0) rawZones = zList;
          } catch {
            rawZones = [];
          }
        }
        if (rawZones.length === 0 && typeof designStudioService.getScene === 'function') {
          const full = designStudioService.getScene(meta.id);
          if (Array.isArray(full?.zones) && full.zones.length > 0) {
            rawZones = full.zones;
          }
        }
        if (rawZones.length > 0) {
          return normalizeStartupDesignZones(rawZones);
        }
      }
      return [];
    } catch {
      return [];
    }
  }

  async function getPlan(projectId) {
    const pid = normalizeProjectId(projectId);
    const project = loadProjectMeta(pid);
    const commConfig = loadCommConfig(pid);
    const featureState = featureProjectStore.getProjectFeatureConfig(pid);
    const designZones = loadDesignZonesSummary(pid);
    const preflight = runPreflightChecks({
      projectId: pid,
      config: featureState.config,
      commConfig,
    });
    const builds = await featureProjectStore.listArchivedBuilds(pid);
    const commSummary = summarizeCommConfig(commConfig);
    const providerSummary = typeof providerManager?.getPublicSettings === 'function'
      ? providerManager.getPublicSettings()
      : null;
    const lockedCatalogPoints = summarizeLockedCatalogPoints(collectLockedCatalogPoints(commConfig));
    const entitlementStatus = entitlements
      ? {
          ...entitlements.getProjectEntitlementStatus(pid, commConfig),
          lockedCatalogPoints,
        }
      : null;

    return {
      ok: true,
      project: {
        id: project.id || pid,
        name: project.name || pid,
        type: project.type || 'SCADA',
        designMode: project.designMode || 'SCADA',
        tagLimit: project.tagLimit ?? null,
        revision: project.revision ?? 1,
        updatedAt: project.updated_at || project.updatedAt || null,
      },
      commSummary,
      devices: commConfig.devices,
      mappings: commConfig.mappings,
      lockedCatalogPoints,
      featureState,
      designZones,
      catalog,
      presets,
      preflight,
      builds: Array.isArray(builds) ? builds : [],
      providerSummary,
      entitlementStatus,
    };
  }

  async function runPreflight(projectId, rawConfig) {
    const pid = normalizeProjectId(projectId);
    const commConfig = loadCommConfig(pid);
    const normalizedConfig = normalizeFeatureConfig(rawConfig);
    const preflight = runPreflightChecks({
      projectId: pid,
      config: normalizedConfig,
      commConfig,
    });
    return {
      ok: preflight.ok,
      normalizedConfig,
      preflight,
    };
  }

  async function proposeDiff({ projectId, prompt, mode = 'local', provider, model, currentConfig: overrideConfig = null } = {}) {
    const pid = normalizeProjectId(projectId);
    const cleanPrompt = String(prompt || '').trim();
    if (!cleanPrompt) {
      throw createHttpError(400, 'Prompt text is required to propose a diff.', { code: 'PROMPT_REQUIRED' });
    }

    const commConfig = loadCommConfig(pid);
    const saved = featureProjectStore.getProjectFeatureConfig(pid);
    const baseConfig = normalizeFeatureConfig(overrideConfig || saved.config);
    const resolvedMode = String(mode || 'local').trim().toLowerCase() === 'ai' ? 'ai' : 'local';

    if (resolvedMode === 'local') {
      const diff = parseLocalFeaturePrompt(cleanPrompt, commConfig, baseConfig);
      const previewConfig = mergeConfigDiff(baseConfig, diff);
      const previewPreflight = runPreflightChecks({ projectId: pid, config: previewConfig, commConfig });
      return {
        ok: true,
        mode: 'local',
        diff,
        previewConfig,
        previewPreflight,
      };
    }

    // AI provider mode
    if (!providerManager || typeof providerManager.getProvider !== 'function') {
      throw createHttpError(
        503,
        'AI provider manager is not available in this runtime. Switch mode to "Local" for instant offline diff generation.',
        { code: 'AI_PROVIDER_UNAVAILABLE' }
      );
    }

    const exactTagsPayload = (commConfig.mappings || []).map((m) => ({
      tag: m.tag,
      type: m.type || 'number',
      unit: m.unit || '',
      access: m.access || 'read',
      deviceId: m.deviceId || '',
    }));

    const systemPrompt = [
      'You are a strict Industrial SCADA Feature Configuration Diff Generator.',
      'Return ONLY a single JSON object with keys: preset (optional), modules (object of moduleId -> boolean), historian (optional object with intervalMs, covDeadband, retentionDays, tags), askAi (optional object with dbEngine: "sqlite" | "postgres"), designStudio (optional object with viewMode: "2d" | "3d" | "both"), alarmsToAdd (array of draft alarm rules with enabled: false), notes (array of short strings).',
      `Valid module IDs: ${MODULE_CATALOG.map((m) => m.id).join(', ')}.`,
      `Valid presets: ${Object.keys(FEATURE_PRESETS).join(', ')}.`,
      'CRITICAL RULE: Every tag referenced in historian.tags or alarmsToAdd[].tag MUST match an EXACT tag string from the provided registered_tags list. NEVER invent or rename tags. If no matching tag exists, omit the alarm and explain in notes.',
      'For alarmsToAdd, use operators from [">", ">=", "<", "<=", "==", "!="] and priority from ["CRITICAL", "HIGH", "MEDIUM", "LOW"]. Always set enabled: false on proposed draft rules.',
    ].join('\n');

    const userPrompt = JSON.stringify({
      request: cleanPrompt,
      currentConfig: {
        preset: baseConfig.preset,
        modules: baseConfig.modules,
        historian: {
          intervalMs: baseConfig.historian.intervalMs,
          covDeadband: baseConfig.historian.covDeadband,
          retentionDays: baseConfig.historian.retentionDays,
          tags: baseConfig.historian.tags,
        },
        askAi: baseConfig.askAi,
        designStudio: baseConfig.designStudio,
        existingAlarmCount: baseConfig.alarms.rules.length,
      },
      registered_tags: exactTagsPayload,
    });

    let aiResult;
    try {
      const aiProvider = providerManager.getProvider(provider || undefined, model ? { model } : {});
      aiResult = await aiProvider.jsonChat({
        systemPrompt,
        userPrompt,
        model: model || undefined,
        maxTokens: 1600,
      });
    } catch (err) {
      const msg = String(err?.message || 'AI provider is unreachable or failed to return JSON.');
      throw createHttpError(
        err?.status >= 400 && err?.status <= 599 ? err.status : 502,
        `AI Diff failed (${msg}). You can switch to "Local" mode for instant deterministic diffing.`,
        { code: 'AI_DIFF_FAILED', providerError: true }
      );
    }

    const diff = sanitizeAiDiff(aiResult?.json, commConfig);
    const previewConfig = mergeConfigDiff(baseConfig, diff);
    const previewPreflight = runPreflightChecks({ projectId: pid, config: previewConfig, commConfig });

    return {
      ok: true,
      mode: 'ai',
      aiMeta: {
        provider: aiResult?.provider || provider || 'configured',
        model: aiResult?.model || model || '',
        durationMs: aiResult?.durationMs || 0,
      },
      diff,
      previewConfig,
      previewPreflight,
    };
  }

  async function buildAndSaveFeatures({
    projectId,
    config,
    note = '',
    actor = 'engineer',
    enforceFeatureTags = false,
  } = {}) {
    const pid = normalizeProjectId(projectId);
    // Verify project exists if metadata loader is wired
    loadProjectMeta(pid);
    const commConfig = loadCommConfig(pid);
    const existingSavedState = featureProjectStore.getProjectFeatureConfig(pid);
    const existingRedundancy = existingSavedState?.config?.redundancy;
    const incomingRedundancy = config && typeof config === 'object' ? config.redundancy : undefined;
    const isIncomingRedundancyEmpty =
      !incomingRedundancy ||
      (!incomingRedundancy.enabled && (!Array.isArray(incomingRedundancy.nodes) || incomingRedundancy.nodes.length === 0));
    let configForNormalize =
      isIncomingRedundancyEmpty &&
      existingRedundancy &&
      Array.isArray(existingRedundancy.nodes) &&
      existingRedundancy.nodes.length > 0
        ? { ...(config && typeof config === 'object' ? config : {}), redundancy: existingRedundancy }
        : config;

    const existingDesignViewMode = existingSavedState?.config?.designStudio?.viewMode;
    const incomingRawDesign =
      config && typeof config === 'object'
        ? (config.designStudio && typeof config.designStudio === 'object' && !Array.isArray(config.designStudio)
          ? config.designStudio
          : (config.design && typeof config.design === 'object' && !Array.isArray(config.design) ? config.design : null))
        : null;
    const hasIncomingDesignViewMode = Boolean(
      incomingRawDesign && typeof incomingRawDesign.viewMode === 'string' && incomingRawDesign.viewMode.trim().length > 0
    );
    if (!hasIncomingDesignViewMode && typeof existingDesignViewMode === 'string' && existingDesignViewMode.trim().length > 0) {
      const baseIncoming = configForNormalize && typeof configForNormalize === 'object' ? configForNormalize : {};
      configForNormalize = {
        ...baseIncoming,
        designStudio: {
          ...(incomingRawDesign || {}),
          viewMode: normalizeDesignViewMode(existingDesignViewMode, 'both'),
        },
      };
    }

    const existingAskAiDbEngine = existingSavedState?.config?.askAi?.dbEngine;
    const incomingRawAskAi =
      config && typeof config === 'object' && config.askAi && typeof config.askAi === 'object' && !Array.isArray(config.askAi)
        ? config.askAi
        : null;
    const incomingAskAiEngineRaw = incomingRawAskAi ? (incomingRawAskAi.dbEngine ?? incomingRawAskAi.databaseEngine) : undefined;
    const hasIncomingAskAiDbEngine = Boolean(
      typeof incomingAskAiEngineRaw === 'string' && incomingAskAiEngineRaw.trim().length > 0
    );
    if (!hasIncomingAskAiDbEngine && typeof existingAskAiDbEngine === 'string' && existingAskAiDbEngine.trim().length > 0) {
      const baseIncoming = configForNormalize && typeof configForNormalize === 'object' ? configForNormalize : {};
      configForNormalize = {
        ...baseIncoming,
        askAi: {
          ...(incomingRawAskAi || {}),
          dbEngine: normalizeAskAiDbEngine(existingAskAiDbEngine, 'sqlite'),
        },
      };
    }
    const normalized = normalizeFeatureConfig(configForNormalize);
    const preflight = runPreflightChecks({
      projectId: pid,
      config: normalized,
      commConfig,
    });

    if (preflight.blockers.length > 0) {
      return {
        ok: false,
        status: 400,
        error: `Pre-flight commissioning gate blocked build (${preflight.blockers.length} blocker${preflight.blockers.length === 1 ? '' : 's'}).`,
        blockers: preflight.blockers,
        warnings: preflight.warnings,
        preflight,
      };
    }

    const featureState = featureProjectStore.saveProjectFeatureConfig(pid, normalized, {
      note: note || `Built ${preflight.summary.enabledModules.length} module(s)`,
      actor: String(actor || 'engineer'),
    });

    const historianSync = syncHistorianConfigTable(pid, normalized);
    const alarmsSync = syncAlarmRulesTable(pid, normalized, commConfig);

    const rawFeatureTags =
      config && typeof config === 'object' && config.featureTags && typeof config.featureTags === 'object' && !Array.isArray(config.featureTags)
        ? config.featureTags
        : null;
    const hasExplicitFeatureTags = Boolean(rawFeatureTags && Object.keys(rawFeatureTags).length > 0);
    const shouldIssueBaseGrant = Boolean(
      entitlements && (hasExplicitFeatureTags || config?.enforceFeatureTags === true || enforceFeatureTags === true)
    );

    let baseGrantResult = null;
    if (shouldIssueBaseGrant) {
      const effectiveCatalog = (Array.isArray(catalog) && catalog.length > 0 ? catalog : MODULE_CATALOG).filter(
        (m) => normalized.modules[m.id] === true || Boolean(rawFeatureTags && Object.prototype.hasOwnProperty.call(rawFeatureTags, m.id))
      );
      const featureTagMatrix = buildFeatureTagMatrix(
        rawFeatureTags || normalized.featureTags,
        commConfig.mappings,
        effectiveCatalog
      );
      baseGrantResult = entitlements.issueBaseGrant({
        projectId: pid,
        featureTagMatrix,
        issuedBy: String(actor || 'NGX Engineer'),
        note: note || 'Base feature tag selection',
        actor: String(actor || 'engineer'),
      });
    }

    const lockedCatalogPoints = summarizeLockedCatalogPoints(collectLockedCatalogPoints(commConfig));
    const entitlementStatus = entitlements
      ? {
          ...entitlements.getProjectEntitlementStatus(pid, commConfig),
          lockedCatalogPoints,
        }
      : null;

    return {
      ok: true,
      status: 200,
      featureState,
      preflight,
      entitlementStatus,
      summary: {
        ...preflight.summary,
        configRevision: featureState.configRevision,
        historianSync,
        alarmsSync,
        ...(baseGrantResult ? { baseGrantId: baseGrantResult.grantId } : {}),
      },
    };
  }

  async function getEntitlementStatus(projectId) {
    const pid = normalizeProjectId(projectId);
    loadProjectMeta(pid);
    if (!entitlements) {
      throw createHttpError(503, 'Entitlement store is not available in this runtime.', {
        code: 'ENTITLEMENTS_UNAVAILABLE',
      });
    }
    const commConfig = loadCommConfig(pid);
    const status = entitlements.getProjectEntitlementStatus(pid, commConfig);
    const lockedCatalogPoints = summarizeLockedCatalogPoints(collectLockedCatalogPoints(commConfig));
    return {
      ...status,
      lockedCatalogPoints,
    };
  }

  async function issueEntitlementUnlock({
    projectId,
    features = {},
    catalogPoints = [],
    issuedBy = 'NGX Engineer',
    note = '',
    expiresAt = null,
    applyLocally = false,
    actor,
  } = {}) {
    const pid = normalizeProjectId(projectId);
    loadProjectMeta(pid);
    if (!entitlements) {
      throw createHttpError(503, 'Entitlement store is not available in this runtime.', {
        code: 'ENTITLEMENTS_UNAVAILABLE',
      });
    }
    const commConfig = loadCommConfig(pid);

    if (features !== undefined && features !== null && (typeof features !== 'object' || Array.isArray(features))) {
      throw createHttpError(400, 'features must be an object specifying enable/disable tags per feature.', {
        code: 'INVALID_FEATURES',
      });
    }

    const mergedFeatures = Object.create(null);
    for (const [rawFid, rawSpec] of Object.entries(features || {})) {
      const fid = String(rawFid || '').trim();
      if (FORBIDDEN_KEYS.has(rawFid) || FORBIDDEN_KEYS.has(fid)) {
        throw createHttpError(400, `Forbidden feature key "${rawFid}".`, {
          code: 'INVALID_FEATURES',
        });
      }
      if (!fid) continue;
      if (!KNOWN_FEATURE_IDS.has(fid)) {
        throw createHttpError(400, `Unknown feature ID "${fid}".`, {
          code: 'UNKNOWN_FEATURE_ID',
        });
      }
      let enable = [];
      let disable = [];
      if (Array.isArray(rawSpec)) {
        enable = [...rawSpec];
      } else if (rawSpec && typeof rawSpec === 'object') {
        enable = Array.isArray(rawSpec.enable) ? [...rawSpec.enable] : [];
        disable = Array.isArray(rawSpec.disable) ? [...rawSpec.disable] : [];
      }
      for (const rawTag of [...enable, ...disable]) {
        if (typeof rawTag === 'string' && hasForbiddenTagSegment(rawTag)) {
          throw createHttpError(400, `Invalid tag name "${rawTag}".`, {
            code: 'INVALID_TAG_NAME',
          });
        }
      }
      mergedFeatures[fid] = { enable, disable };
    }

    const signedTagMappings = [];
    if (catalogPoints !== undefined && catalogPoints !== null) {
      if (!Array.isArray(catalogPoints)) {
        throw createHttpError(400, 'catalogPoints must be an array.', { code: 'INVALID_CATALOG_POINTS' });
      }
      if (catalogPoints.length > 0) {
        if (typeof getCatalogProfileDetail !== 'function' || typeof mapCatalogPointToMapping !== 'function') {
          throw createHttpError(503, 'Catalog profile resolver is not available in this runtime.', {
            code: 'CATALOG_UNAVAILABLE',
          });
        }

        const deviceById = new Map(
          (commConfig.devices || [])
            .filter((d) => d && d.id)
            .map((d) => [String(d.id), d])
        );
        const usedTags = new Set(
          (commConfig.mappings || [])
            .map((m) => String(m?.tag || '').trim())
            .filter(Boolean)
        );
        const seenCatalogPoints = new Set();
        const profileCache = new Map();

        let defaultFeatureIds = null;
        const getDefaultFeatureIds = () => {
          if (defaultFeatureIds !== null) return defaultFeatureIds;
          const saved = featureProjectStore.getProjectFeatureConfig(pid);
          const norm = normalizeFeatureConfig(saved?.config);
          const enabledMods = Object.entries(norm.modules || {})
            .filter(([, enabled]) => enabled === true)
            .map(([id]) => id);
          defaultFeatureIds = enabledMods.length > 0
            ? enabledMods
            : (Array.isArray(catalog) && catalog.length > 0 ? catalog : MODULE_CATALOG).map((m) => m.id);
          return defaultFeatureIds;
        };

        for (let i = 0; i < catalogPoints.length; i++) {
          const item = catalogPoints[i];
          if (!item || typeof item !== 'object' || Array.isArray(item)) {
            throw createHttpError(400, `catalogPoints[${i}] must be an object with deviceId and pointId.`, {
              code: 'INVALID_CATALOG_POINTS',
            });
          }
          const deviceId = String(item.deviceId || '').trim();
          const device = deviceById.get(deviceId);
          if (!device || !device.profileId) {
            throw createHttpError(400, `Device "${deviceId}" was not found or has no catalog profileId.`, {
              code: 'UNKNOWN_DEVICE',
            });
          }

          let detail = profileCache.get(device.profileId);
          if (detail === undefined) {
            detail = getCatalogProfileDetail(device.profileId) || null;
            profileCache.set(device.profileId, detail);
          }
          const points = Array.isArray(detail?.points) ? detail.points : [];
          const pointIdx = points.findIndex((p) => p && String(p.id) === String(item.pointId));
          if (pointIdx < 0) {
            throw createHttpError(
              400,
              `Catalog point "${String(item.pointId ?? '')}" not found in profile "${device.profileId}".`,
              { code: 'UNKNOWN_CATALOG_POINT' }
            );
          }

          const pt = points[pointIdx];
          const pointKey = `${deviceId}::${String(pt.id)}`;
          if (seenCatalogPoints.has(pointKey)) {
            throw createHttpError(
              400,
              `Duplicate catalog point "${String(pt.id)}" for device "${deviceId}".`,
              { code: 'DUPLICATE_CATALOG_POINT' }
            );
          }
          seenCatalogPoints.add(pointKey);

          let customTag = null;
          if (item.tag !== undefined && item.tag !== null && String(item.tag).trim() !== '') {
            customTag = String(item.tag).trim();
            if (customTag.length > 128 || !SAFE_TAG_RE.test(customTag) || hasForbiddenTagSegment(customTag)) {
              throw createHttpError(400, `Invalid catalog tag name "${customTag}".`, {
                code: 'INVALID_TAG_NAME',
              });
            }
            if (usedTags.has(customTag)) {
              throw createHttpError(409, `Catalog tag "${customTag}" already exists in project mappings or unlock request.`, {
                code: 'TAG_ALREADY_EXISTS',
              });
            }
          }

          let targetFeatureIds = [];
          if (item.features !== undefined && item.features !== null) {
            if (!Array.isArray(item.features)) {
              throw createHttpError(400, `catalogPoints[${i}].features must be an array of feature IDs.`, {
                code: 'INVALID_FEATURES',
              });
            }
            for (const rawF of item.features) {
              const fid = String(rawF || '').trim();
              if (FORBIDDEN_KEYS.has(String(rawF)) || FORBIDDEN_KEYS.has(fid)) {
                throw createHttpError(400, `Forbidden feature key "${String(rawF)}".`, {
                  code: 'INVALID_FEATURES',
                });
              }
              if (!fid) continue;
              if (!KNOWN_FEATURE_IDS.has(fid)) {
                throw createHttpError(400, `Unknown feature ID "${fid}".`, {
                  code: 'UNKNOWN_FEATURE_ID',
                });
              }
              if (!targetFeatureIds.includes(fid)) {
                targetFeatureIds.push(fid);
              }
            }
          }

          const mapping = mapCatalogPointToMapping(device, pt, usedTags, pointIdx);

          if (customTag !== null) {
            if (mapping.tag && mapping.tag !== customTag) {
              usedTags.delete(mapping.tag);
            }
            mapping.tag = customTag;
            usedTags.add(customTag);
          }

          mapping.enabled = true;
          mapping.pointId = pt.id;
          mapping.pointCode = pt.pointCode || '';
          signedTagMappings.push(mapping);

          if (targetFeatureIds.length === 0) {
            const alreadyListed = Object.values(mergedFeatures).some(
              (spec) => Array.isArray(spec?.enable) && spec.enable.some((t) => String(t || '').trim() === mapping.tag)
            );
            if (!alreadyListed) {
              targetFeatureIds = getDefaultFeatureIds();
            }
          }

          for (const fid of targetFeatureIds) {
            if (!mergedFeatures[fid]) {
              mergedFeatures[fid] = { enable: [], disable: [] };
            }
            if (!mergedFeatures[fid].enable.includes(mapping.tag)) {
              mergedFeatures[fid].enable.push(mapping.tag);
            }
          }
        }
      }
    }

    // CRITICAL-3: When applying an unlock locally on a project that has no base grant yet,
    // automatically issue a base grant covering all currently enabled comm tags so existing tags are never locked out.
    if (Boolean(applyLocally) && typeof entitlements.hasEntitlements === 'function' && !entitlements.hasEntitlements(pid)) {
      const enabledCommTags = (commConfig.mappings || [])
        .filter((m) => m && m.enabled !== false && typeof m.tag === 'string' && m.tag.trim())
        .map((m) => m.tag.trim());
      const savedState = featureProjectStore.getProjectFeatureConfig(pid);
      const normCfg = normalizeFeatureConfig(savedState?.config);
      const enabledModuleIds = Object.entries(normCfg.modules || {})
        .filter(([, enabled]) => enabled === true)
        .map(([id]) => id);
      const targetModuleIds = enabledModuleIds.length > 0
        ? enabledModuleIds
        : (Array.isArray(catalog) && catalog.length > 0 ? catalog : MODULE_CATALOG).map((m) => m.id);
      const baseMatrix = Object.create(null);
      for (const fid of targetModuleIds) {
        baseMatrix[fid] = enabledCommTags;
      }
      entitlements.issueBaseGrant({
        projectId: pid,
        featureTagMatrix: baseMatrix,
        issuedBy: issuedBy || 'NGX Engineer',
        note: 'Auto-issued base entitlement preserving existing enabled tags before local unlock',
        actor: actor || issuedBy || 'engineer',
      });
    }

    const issued = entitlements.issueUnlockGrant({
      projectId: pid,
      features: mergedFeatures,
      tagMappings: signedTagMappings,
      issuedBy: issuedBy || 'NGX Engineer',
      note: note || '',
      expiresAt: expiresAt || null,
      applyLocally: Boolean(applyLocally),
      actor: actor || issuedBy || 'engineer',
    });
    const refreshedComm = loadCommConfig(pid);
    const status = {
      ...entitlements.getProjectEntitlementStatus(pid, refreshedComm),
      lockedCatalogPoints: summarizeLockedCatalogPoints(collectLockedCatalogPoints(refreshedComm)),
    };
    const filename = String(issued.filename || `ngx-unlock-${pid}.ngxunlock`).replace(/\.ngxkey\.json$/i, '.ngxunlock');

    return {
      ok: true,
      grant: issued.grant,
      token: issued.token,
      filename,
      keyFingerprint: issued.keyFingerprint,
      appliedLocally: Boolean(applyLocally),
      status,
    };
  }

  async function exportRunnableZip({ projectId, exportMode = 'standard', includeCatalog = true, skipArchive = false } = {}) {
    const pid = normalizeProjectId(projectId);
    const project = loadProjectMeta(pid);
    const commConfig = loadCommConfig(pid);
    const featureState = featureProjectStore.getProjectFeatureConfig(pid);
    const normalizedConfig = normalizeFeatureConfig(featureState.config);

    // If the project has not explicitly configured/disabled Feature Builder yet,
    // auto-enable Design Studio in the exported bundle whenever a populated scene exists
    // so entitlements, project.json, ZIP modules, and archived build metadata stay 100% aligned.
    if (
      !featureState.configured &&
      normalizedConfig.modules['design-studio'] !== true &&
      designStudioService &&
      typeof designStudioService.listScenes === 'function'
    ) {
      try {
        const summaries = designStudioService.listScenes({ projectId: pid });
        const hasPopulatedScene = Array.isArray(summaries) && summaries.some((meta) => {
          if (!meta?.id) return false;
          const full = typeof designStudioService.getScene === 'function'
            ? designStudioService.getScene(meta.id)
            : meta;
          return Boolean(full && Array.isArray(full.nodes) && full.nodes.length > 0);
        });
        if (hasPopulatedScene) {
          normalizedConfig.modules['design-studio'] = true;
          normalizedConfig.designStudio = {
            ...(normalizedConfig.designStudio && typeof normalizedConfig.designStudio === 'object'
              ? normalizedConfig.designStudio
              : {}),
            enabled: true,
            viewMode: normalizedConfig.designStudio?.viewMode || 'both',
          };
        }
      } catch {
        // Non-fatal: continue export cleanly if scene inspection fails
      }
    }

    let buildRunnableProjectZip;
    try {
      const mod = await import('../_core/exportRuntimeZip.mjs');
      buildRunnableProjectZip = mod.buildRunnableProjectZip;
    } catch (err) {
      throw createHttpError(
        501,
        `Runnable ZIP exporter module is not installed yet (${err?.message || 'exportRuntimeZip.mjs missing'}).`,
        { code: 'ZIP_EXPORTER_UNAVAILABLE' }
      );
    }

    if (typeof buildRunnableProjectZip !== 'function') {
      throw createHttpError(501, 'exportRuntimeZip.mjs does not export buildRunnableProjectZip().', {
        code: 'ZIP_EXPORTER_INVALID',
      });
    }

    const rawExportMode = String(exportMode || 'standard').trim().toLowerCase();
    const resolvedMode = (rawExportMode === 'offline' || rawExportMode === 'offline-bundle')
      ? 'offline'
      : 'standard';

    const deviceConfigs = Array.isArray(project?.deviceConfigs) && project.deviceConfigs.length > 0
      ? project.deviceConfigs
      : commConfig.devices;

    const rawSubScadas = typeof getProjectSubScadasExportBundle === 'function'
      ? (getProjectSubScadasExportBundle(pid) || [])
      : [];
    const enrichedSubScadas = [];
    const packagedFeatureConfig = {
      ...normalizedConfig,
      modules: { ...(normalizedConfig.modules || {}) },
      askAi: {
        ...(normalizedConfig.askAi && typeof normalizedConfig.askAi === 'object' ? normalizedConfig.askAi : {}),
        enabled: normalizedConfig.modules?.['ask-ai'] === true,
        dbEngine: normalizeAskAiDbEngine(normalizedConfig.askAi?.dbEngine, 'sqlite'),
      },
    };

    if (Array.isArray(rawSubScadas) && rawSubScadas.length > 0) {
      for (let idx = 0; idx < rawSubScadas.length; idx += 1) {
        const sub = rawSubScadas[idx];
        if (!sub || typeof sub !== 'object') continue;
        const subId = String(sub.id || '').trim();
        if (!subId) continue;

        const subFeatureState = featureProjectStore.getProjectFeatureConfig(subId);
        const subConfigured = Boolean(subFeatureState?.configured);
        const subNormalizedConfig = subConfigured
          ? normalizeFeatureConfig(subFeatureState?.config)
          : normalizeFeatureConfig({
              ...(subFeatureState?.config || {}),
              preset: 'custom',
              modules: Object.fromEntries(MODULE_CATALOG.map((m) => [m.id, false])),
            });

        if (
          !subConfigured &&
          subNormalizedConfig.modules['design-studio'] !== true &&
          designStudioService &&
          typeof designStudioService.listScenes === 'function'
        ) {
          try {
            const subSummaries = designStudioService.listScenes({ projectId: subId });
            const subHasPopulatedScene = Array.isArray(subSummaries) && subSummaries.some((meta) => {
              if (!meta?.id) return false;
              const full = typeof designStudioService.getScene === 'function'
                ? designStudioService.getScene(meta.id)
                : meta;
              return Boolean(full && Array.isArray(full.nodes) && full.nodes.length > 0);
            });
            if (subHasPopulatedScene) {
              subNormalizedConfig.modules['design-studio'] = true;
              subNormalizedConfig.designStudio = {
                ...(subNormalizedConfig.designStudio && typeof subNormalizedConfig.designStudio === 'object'
                  ? subNormalizedConfig.designStudio
                  : {}),
                enabled: true,
                viewMode: subNormalizedConfig.designStudio?.viewMode || 'both',
              };
            }
          } catch {
            // Non-fatal: continue Sub-SCADA export cleanly if scene inspection fails
          }
        }

        // Union valid enabled modules from Sub-SCADA into packaged runtime modules
        for (const [modId, enabled] of Object.entries(subNormalizedConfig.modules || {})) {
          if (enabled === true && KNOWN_FEATURE_IDS.has(modId)) {
            packagedFeatureConfig.modules[modId] = true;
            if (modId === 'design-studio' && packagedFeatureConfig.designStudio?.enabled !== true) {
              packagedFeatureConfig.designStudio = {
                ...(packagedFeatureConfig.designStudio && typeof packagedFeatureConfig.designStudio === 'object'
                  ? packagedFeatureConfig.designStudio
                  : {}),
                enabled: true,
                viewMode: packagedFeatureConfig.designStudio?.viewMode || subNormalizedConfig.designStudio?.viewMode || 'both',
              };
            }
            if (modId === 'ask-ai') {
              const mainEngine = normalizeAskAiDbEngine(packagedFeatureConfig.askAi?.dbEngine, 'sqlite');
              const subEngine = normalizeAskAiDbEngine(subNormalizedConfig.askAi?.dbEngine, 'sqlite');
              packagedFeatureConfig.askAi = {
                ...(packagedFeatureConfig.askAi && typeof packagedFeatureConfig.askAi === 'object'
                  ? packagedFeatureConfig.askAi
                  : {}),
                enabled: true,
                dbEngine: mainEngine === 'postgres' || subEngine === 'postgres' ? 'postgres' : 'sqlite',
              };
            }
          }
        }

        const subCommRaw = sub.communication && typeof sub.communication === 'object'
          ? sub.communication
          : { version: 1, devices: sub.devices, mappings: sub.mappings };
        const subCommunication = {
          version: 1,
          devices: Array.isArray(subCommRaw.devices) ? subCommRaw.devices : [],
          mappings: Array.isArray(subCommRaw.mappings) ? subCommRaw.mappings : [],
        };

        enrichedSubScadas.push({
          id: subId,
          name: String(sub.name || subId).trim(),
          subScadaOrder: Number.isFinite(Number(sub.subScadaOrder)) ? Number(sub.subScadaOrder) : idx,
          communication: subCommunication,
          deviceConfigs: Array.isArray(sub.deviceConfigs) ? sub.deviceConfigs : [],
          linkedMainDeviceIds: Array.isArray(sub.linkedMainDeviceIds) ? sub.linkedMainDeviceIds : [],
          featureConfig: subNormalizedConfig,
          featureConfigured: subConfigured,
        });
      }
    }

    const mergedEnabledModules = Object.entries(packagedFeatureConfig.modules || {})
      .filter(([id, enabled]) => enabled === true && KNOWN_FEATURE_IDS.has(id))
      .map(([id]) => id);

    const projectRoot = modulesDir ? path.resolve(modulesDir, '..') : path.resolve(process.cwd());
    let entitlementBundle = entitlements ? entitlements.exportBundleForProject(pid) : null;
    if (
      entitlements &&
      (!entitlementBundle || !Array.isArray(entitlementBundle.grants) || entitlementBundle.grants.length === 0)
    ) {
      const enabledCommTags = (commConfig.mappings || [])
        .filter((m) => m && m.enabled !== false && typeof m.tag === 'string' && m.tag.trim())
        .map((m) => m.tag.trim());
      if (enabledCommTags.length > 0 && typeof entitlements.signEphemeralBaseGrant === 'function') {
        const targetModuleIds = mergedEnabledModules.length > 0
          ? mergedEnabledModules
          : (Array.isArray(catalog) && catalog.length > 0 ? catalog : MODULE_CATALOG).map((m) => m.id);
        const featureTagMatrix = Object.create(null);
        for (const fid of targetModuleIds) {
          featureTagMatrix[fid] = enabledCommTags;
        }
        const ephemeral = entitlements.signEphemeralBaseGrant({
          projectId: pid,
          featureTagMatrix,
          issuedBy: 'NGX Builder Export',
          note: 'Ephemeral base entitlement grant for exported runnable runtime',
        });
        entitlementBundle = {
          publicKeyPem: entitlementBundle?.publicKeyPem || null,
          keyFingerprint: ephemeral.keyFingerprint || entitlementBundle?.keyFingerprint || '',
          grants: [{ payload: ephemeral.payload, signature: ephemeral.signature }],
        };
      } else {
        // Do not brick 0-tag commissioning projects with an empty fail-closed bundle.
        entitlementBundle = null;
      }
    }
    const exported = await buildRunnableProjectZip({
      projectRoot,
      project,
      commConfig,
      deviceConfigs,
      featureConfig: packagedFeatureConfig,
      subScadas: enrichedSubScadas,
      entitlementBundle,
      exportMode: resolvedMode,
      includeCatalog: includeCatalog !== false,
      designStudioService,
      componentLibraryService,
    });

    const zipBuffer = Buffer.isBuffer(exported.zipBuffer)
      ? exported.zipBuffer
      : Buffer.from(exported.zipBuffer);
    const filename = exported.filename || `${pid}-scada-runtime.zip`;

    let archivedBuild = null;
    if (!skipArchive) {
      try {
        archivedBuild = await featureProjectStore.archiveBuildZip(pid, {
          filename,
          stateJson: {
            featureConfig: normalizedConfig,
            subScadaCount: enrichedSubScadas.length,
            packagedEnabledModules: mergedEnabledModules,
            configRevision: featureState.configRevision,
            exportMode: resolvedMode,
            includeCatalog: includeCatalog !== false,
            fileCount: exported.fileCount || 0,
            totalBytes: exported.totalBytes || zipBuffer.length,
            exportedAt: new Date().toISOString(),
          },
          zipBuffer,
        });
      } catch {
        // Do not fail ZIP download if archival adapter is disabled in standalone mode.
        archivedBuild = null;
      }
    }

    return {
      filename,
      zipBuffer,
      manifest: exported.manifest || null,
      fileCount: exported.fileCount || 0,
      totalBytes: exported.totalBytes || zipBuffer.length,
      archivedBuild,
    };
  }

  async function downloadArchivedBuild(projectId, buildId) {
    const pid = normalizeProjectId(projectId);
    const bid = String(buildId || '').trim();
    if (!bid) {
      throw createHttpError(400, 'buildId is required.', { code: 'BUILD_ID_REQUIRED' });
    }
    const record = await featureProjectStore.getArchivedBuildZip(pid, bid);
    if (!record || !record.zip) {
      throw createHttpError(404, `Archived build "${bid}" not found for project "${pid}".`, {
        code: 'BUILD_NOT_FOUND',
      });
    }
    const zipBuffer = Buffer.isBuffer(record.zip) ? record.zip : Buffer.from(record.zip);
    return {
      id: record.id,
      filename: record.filename || `build-${bid}.zip`,
      createdAt: record.created_at || record.createdAt || null,
      zipBuffer,
    };
  }

  return {
    getPlan,
    runPreflight,
    proposeDiff,
    buildAndSaveFeatures,
    getEntitlementStatus,
    issueEntitlementUnlock,
    exportRunnableZip,
    downloadArchivedBuild,
    applyPresetToConfig,
    buildBulkAlarmDrafts,
    mergeConfigDiff,
    buildFeatureTagMatrix,
    filterEligibleTagsForFeature,
  };
}
