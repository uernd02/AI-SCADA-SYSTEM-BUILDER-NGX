// Application service for the Recipes module (ISA-88 inspired setpoint management).
// Orchestrates domain.mjs + repository.mjs + injected ports (tagBus, entitlements, modules.get('alarms')).
// ZERO external deps. ZERO cross-module JS imports.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createHttpError } from '../_core/httpUtils.mjs';
import {
  assertNoPrototypePollution,
  coerceParameterValue,
  compareInterlock,
  computeRecipeDiff,
  evaluateInterlocks,
  formatExecutionsCsv,
  formatExecutionsHtml,
  hasPermission,
  isRecipeMutable,
  isSafePlainObject,
  isTagWritable,
  normalizeRole,
  parseOptionalLimit,
  sanitizeRecipeImportPayload,
  validateRecipePayload,
  validateStatusTransition,
  validateTemplatePayload,
  verifyReadbackValue,
} from './domain.mjs';
import { createRecipesRepository } from './repository.mjs';
import { createRecipesHttpHandler } from './http.mjs';
import { computeScaledRecipeValues } from './domain/scalingDomain.mjs';
import { createHostAdapters } from './infrastructure/hostAdapters.mjs';
import { createHandshakeRepository } from './infrastructure/handshakeRepository.mjs';
import { createScalingUseCase } from './application/scalingUseCase.mjs';
import { createCompareRecipesUseCase } from './application/compareRecipesUseCase.mjs';
import { createBulkCsvUseCase } from './application/bulkCsvUseCase.mjs';
import { createPlcHandshakeUseCase } from './application/plcHandshakeUseCase.mjs';
import { createRollbackExecutionUseCase } from './application/rollbackExecutionUseCase.mjs';
import {
  INTERNAL_DEVICE_ID,
  INTERNAL_DEVICE_LABEL,
  coerceInternalTagWriteValue,
} from './domain/internalTagDomain.mjs';
import { validateNumberAssignment } from './domain/recipeNumberDomain.mjs';
import { createInternalTagRepository } from './infrastructure/internalTagRepository.mjs';
import { createRecipeMetaRepository } from './infrastructure/recipeMetaRepository.mjs';
import { createInternalTagUseCase } from './application/internalTagUseCase.mjs';

const MANIFEST = Object.freeze(
  JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'))
);

const FEATURE_ID = 'recipes';

function normalizeCommObject(raw) {
  if (!raw || typeof raw !== 'object') return { devices: [], mappings: [] };
  const inner = raw.config && typeof raw.config === 'object' ? raw.config : raw;
  return {
    devices: Array.isArray(inner.devices) ? inner.devices : [],
    mappings: Array.isArray(inner.mappings) ? inner.mappings : [],
  };
}

function isUniqueConstraintError(err) {
  const msg = String(err?.message || '');
  return msg.includes('UNIQUE constraint failed');
}

function sanitizeActor(rawActor) {
  const cleaned = String(rawActor || '').trim().slice(0, 120);
  return cleaned || 'engineer';
}

/**
 * Create the Recipes feature module instance.
 *
 * @param {{
 *   runtimeDb: any,
 *   tagBus?: any,
 *   featureProjectStore?: any,
 *   entitlements?: any,
 *   getProjectComm?: ((projectId: string) => any) | null,
 *   getProjectMeta?: ((projectId: string) => any) | null,
 *   mode?: string,
 *   runtimeProjectId?: string | null,
 *   modules?: Map<string, any> | Record<string, any> | null,
 * }} deps
 */
export function createModule({
  runtimeDb,
  tagBus = null,
  featureProjectStore = null,
  entitlements = null,
  getProjectComm = null,
  getProjectMeta = null,
  mode = 'builder',
  runtimeProjectId = null,
  modules = null,
  isLeaderForProject = null,
  isDeviceOwnedForProject = null,
  getRedundancyPolicy = null,
} = {}) {
  const repository = createRecipesRepository(runtimeDb);
  const handshakeRepo = createHandshakeRepository(runtimeDb);
  const internalTagRepo = createInternalTagRepository(runtimeDb);
  const recipeMetaRepo = createRecipeMetaRepository(runtimeDb);
  const rawPorts = createHostAdapters({
    tagBus,
    getProjectComm,
    getProjectMeta,
    entitlements,
    modules,
    isLeaderForProject,
    isDeviceOwnedForProject,
    getRedundancyPolicy,
    featureId: FEATURE_ID,
  });

  // Wrap tagGateway & redundancy so <Internal tag> memory writes work seamlessly
  // in downloadRecipe, rollbackExecutionUseCase, and standalone zero-PLC authoring.
  async function writeResolvedTag({ projectId, mappingId, value, actor, source }) {
    const mid = String(mappingId || '');
    if (mid.startsWith('internal:')) {
      const itId = mid.slice('internal:'.length);
      const record = internalTagRepo.getById(projectId, itId);
      if (!record) {
        throw createHttpError(404, `Internal tag "${itId}" not found.`, { code: 'INTERNAL_TAG_NOT_FOUND' });
      }
      const check = coerceInternalTagWriteValue(value, record);
      if (!check.ok) {
        throw createHttpError(400, check.error, { code: 'INVALID_INTERNAL_TAG_VALUE' });
      }
      const updated = internalTagRepo.writeValue(projectId, record.id, check.value, actor || 'system', new Date().toISOString());
      return { ok: true, actual: updated.currentValue, readback: updated.currentValue, verified: true, internal: true };
    }
    return rawPorts.tagGateway.writeTag({ projectId, mappingId, value, actor, source });
  }

  const ports = {
    ...rawPorts,
    tagGateway: {
      ...rawPorts.tagGateway,
      writeTag: writeResolvedTag,
    },
    redundancy: {
      assertWriteAllowed(projectId, deviceId = null) {
        if (deviceId === INTERNAL_DEVICE_ID) return { ok: true };
        return rawPorts.redundancy.assertWriteAllowed(projectId, deviceId);
      },
    },
  };

  function enrichTemplateMeta(pid, tpl) {
    if (!tpl) return null;
    try {
      const meta = recipeMetaRepo.ensureNumber(pid, 'template', '__project__', tpl.id, null, tpl.name || '');
      return {
        ...tpl,
        templateNumber: meta?.numberVal ?? null,
        displayName: meta?.displayName || tpl.name || '',
      };
    } catch {
      return { ...tpl, templateNumber: null, displayName: tpl.name || '' };
    }
  }

  function enrichTemplatesMeta(pid, list) {
    return Array.isArray(list) ? list.map((t) => enrichTemplateMeta(pid, t)) : [];
  }

  function enrichRecipeMeta(pid, rec) {
    if (!rec) return null;
    try {
      const meta = recipeMetaRepo.ensureNumber(pid, 'recipe', rec.templateId, rec.id, null, rec.name || '');
      return {
        ...rec,
        recordNumber: meta?.numberVal ?? null,
      };
    } catch {
      return { ...rec, recordNumber: null };
    }
  }

  function enrichRecipesMeta(pid, list) {
    return Array.isArray(list) ? list.map((r) => enrichRecipeMeta(pid, r)) : [];
  }

  function parseOptionalNumberOrThrow(rawVal, label) {
    const check = validateNumberAssignment(rawVal);
    if (!check.ok) {
      throw createHttpError(400, `${label}: ${check.error}`, { code: 'INVALID_NUMBER' });
    }
    return check.value;
  }

  // Per-(projectId:templateId) in-memory concurrency lock to prevent concurrent PLC downloads.
  const activeDownloads = new Map();

  function acquireDownloadLock(pid, templateId, meta = {}) {
    const lockKey = `${pid}:${templateId}`;
    if (activeDownloads.has(lockKey)) {
      throw createHttpError(
        409,
        `A recipe download is already in progress for template "${meta.templateName || templateId}".`,
        { code: 'DOWNLOAD_IN_PROGRESS', templateId }
      );
    }
    activeDownloads.set(lockKey, {
      recipeId: meta.recipeId || null,
      actor: meta.actor || 'system',
      startedAt: new Date().toISOString(),
    });
    return () => {
      activeDownloads.delete(lockKey);
    };
  }

  function assertDeviceAccess(auth, deviceId) {
    if (!auth || typeof auth.deviceFilter !== 'function') return;
    const cleanDev = String(deviceId || '').trim();
    if (cleanDev === INTERNAL_DEVICE_ID) return;
    if (!cleanDev || !auth.deviceFilter(cleanDev)) {
      throw createHttpError(
        403,
        `Access denied: device "${cleanDev || 'unknown'}" is not assigned to your account.`,
        { code: 'DEVICE_FORBIDDEN', deviceId: cleanDev }
      );
    }
  }

  function resolveProjectId(rawProjectId) {
    const candidate = String(rawProjectId || '').trim();
    const pinnedRuntimePid = runtimeProjectId ? String(runtimeProjectId).trim() : '';
    if (mode === 'standalone' && pinnedRuntimePid) {
      if (candidate && candidate !== pinnedRuntimePid) {
        throw createHttpError(403, 'Project ID does not match standalone runtime project.', {
          code: 'PROJECT_SCOPE_MISMATCH',
        });
      }
      return pinnedRuntimePid;
    }
    if (candidate) return candidate;
    if (pinnedRuntimePid) return pinnedRuntimePid;
    return '';
  }

  function requireProjectId(rawProjectId) {
    const pid = resolveProjectId(rawProjectId);
    if (!pid) {
      throw createHttpError(400, 'projectId is required.', { code: 'PROJECT_ID_REQUIRED' });
    }
    return pid;
  }

  function assertNotDownloading(pid, templateId, actionLabel = 'modify this template or its recipes') {
    if (activeDownloads.has(`${pid}:${templateId}`)) {
      throw createHttpError(
        409,
        `Cannot ${actionLabel} while a PLC download is in progress for this template.`,
        { code: 'DOWNLOAD_IN_PROGRESS', templateId }
      );
    }
  }

  function resolveAuth(auth = {}) {
    return {
      actor: sanitizeActor(auth?.actor),
      role: normalizeRole(auth?.role),
    };
  }

  function requirePermission(auth, action) {
    const resolved = resolveAuth(auth);
    if (!hasPermission(resolved.role, action)) {
      throw createHttpError(
        403,
        `Role "${resolved.role}" is not permitted to perform "${action}".`,
        { code: 'FORBIDDEN_ROLE', role: resolved.role, action }
      );
    }
    return resolved;
  }

  function guardPayloadInput(payload) {
    if (!isSafePlainObject(payload)) {
      throw createHttpError(400, 'Request payload must be a plain JSON object.', { code: 'INVALID_PAYLOAD' });
    }
    try {
      assertNoPrototypePollution(payload);
    } catch (err) {
      throw createHttpError(400, err.message, { code: err.code || 'PROTOTYPE_POLLUTION' });
    }
  }

  function isEntitlementEnforced(projectId) {
    if (!entitlements) return false;
    if (typeof entitlements.hasEntitlements === 'function') {
      return Boolean(entitlements.hasEntitlements(projectId));
    }
    return (
      typeof entitlements.isTagEnabled === 'function' ||
      typeof entitlements.filterTagsForFeature === 'function'
    );
  }

  function isTagEntitled(projectId, tagName) {
    if (!entitlements) return true;
    if (typeof entitlements.isTagEnabled === 'function') {
      return entitlements.isTagEnabled(projectId, FEATURE_ID, tagName) === true;
    }
    if (typeof entitlements.filterTagsForFeature === 'function') {
      const filtered = entitlements.filterTagsForFeature(projectId, FEATURE_ID, [tagName], (t) => t);
      return Array.isArray(filtered) && filtered.length > 0;
    }
    return true;
  }

  function getAlarmsModule() {
    if (!modules) return null;
    if (typeof modules.get === 'function') return modules.get('alarms') || null;
    if (typeof modules === 'object' && modules.alarms) return modules.alarms;
    return null;
  }

  async function getCriticalAlarmCount(projectId) {
    const alarmsMod = getAlarmsModule();
    if (!alarmsMod || typeof alarmsMod.getSummary !== 'function') {
      return {
        available: false,
        count: null,
        error: 'Alarms module is unavailable or does not expose getSummary().',
      };
    }
    try {
      const summary = await Promise.resolve(alarmsMod.getSummary(projectId));
      const rawCrit = summary?.bySeverity?.critical ?? summary?.criticalCount ?? 0;
      const crit = Number(rawCrit);
      if (!Number.isFinite(crit) || crit < 0) {
        return {
          available: false,
          count: null,
          error: 'Alarms module returned an invalid critical alarm count.',
        };
      }
      return { available: true, count: crit };
    } catch (err) {
      return {
        available: false,
        count: null,
        error: String(err?.message || err || 'Failed to query Alarms module.'),
      };
    }
  }

  async function getProjectNameSafe(projectId) {
    if (typeof getProjectMeta !== 'function') return projectId;
    try {
      const meta = await Promise.resolve(getProjectMeta(projectId));
      if (meta?.name || meta?.title) return String(meta.name || meta.title);
    } catch {
      // Fallback to projectId
    }
    return projectId;
  }

  function emitAudit(projectId, event) {
    if (tagBus && typeof tagBus.emitEvent === 'function') {
      try {
        tagBus.emitEvent(projectId, {
          source: FEATURE_ID,
          ...event,
        });
      } catch {
        // Never break a completed write or config update on audit emitter failure.
      }
    }
  }

  async function getLiveSnapshotSafe(projectId) {
    if (!tagBus || typeof tagBus.getLiveSnapshot !== 'function') {
      return { projectId, tsMs: Date.now(), devices: [], tags: [] };
    }
    try {
      const snap = await Promise.resolve(tagBus.getLiveSnapshot(projectId));
      return snap || { projectId, tsMs: Date.now(), devices: [], tags: [] };
    } catch {
      return { projectId, tsMs: Date.now(), devices: [], tags: [] };
    }
  }

  async function collectTagsContext(projectId) {
    const pid = requireProjectId(projectId);
    const snapshot = await getLiveSnapshotSafe(pid);

    let comm = { devices: [], mappings: [] };
    if (typeof getProjectComm === 'function') {
      try {
        comm = normalizeCommObject(await Promise.resolve(getProjectComm(pid)));
      } catch {
        comm = { devices: [], mappings: [] };
      }
    }

    const deviceMap = new Map();
    for (let i = 0; i < comm.devices.length; i++) {
      const d = comm.devices[i];
      if (!d || !d.id) continue;
      deviceMap.set(String(d.id), {
        id: String(d.id),
        name: String(d.name || d.id),
        protocol: String(d.protocol || ''),
        state: 'disconnected',
      });
    }

    const snapDevices = Array.isArray(snapshot?.devices) ? snapshot.devices : [];
    for (let i = 0; i < snapDevices.length; i++) {
      const d = snapDevices[i];
      if (!d || !d.id) continue;
      const existing = deviceMap.get(String(d.id));
      deviceMap.set(String(d.id), {
        id: String(d.id),
        name: String(d.name || existing?.name || d.id),
        protocol: String(d.protocol || existing?.protocol || ''),
        state: String(d.state || 'disconnected'),
      });
    }

    const allTagMap = new Map();

    // Seed from saved project communication mappings first so authoring works offline.
    for (let i = 0; i < comm.mappings.length; i++) {
      const m = comm.mappings[i];
      if (!m || typeof m.tag !== 'string' || !m.tag.trim()) continue;
      const tag = m.tag.trim();
      const dev = deviceMap.get(String(m.deviceId || '')) || null;
      const access = String(m.access || (m.writeEnabled ? 'read-write' : 'read'));
      const writeEnabled = m.writeEnabled === true || access === 'write' || access === 'read-write';
      allTagMap.set(tag, {
        mappingId: String(m.id || tag),
        tag,
        deviceId: String(m.deviceId || ''),
        deviceName: String(dev?.name || m.deviceId || ''),
        deviceState: String(dev?.state || 'disconnected'),
        protocol: String(dev?.protocol || ''),
        addressDisplay: String(m.addressDisplay || ''),
        dataType: String(m.dataType || m.type || 'number'),
        unit: String(m.unit || ''),
        access,
        enabled: m.enabled !== false,
        writeEnabled,
        writeMin: parseOptionalLimit(m.writeMin),
        writeMax: parseOptionalLimit(m.writeMax),
        value: null,
        quality: 'DISCONNECTED',
        timestampMs: null,
      });
    }

    // Overlay live snapshot telemetry & bounds.
    const snapTags = Array.isArray(snapshot?.tags) ? snapshot.tags : [];
    for (let i = 0; i < snapTags.length; i++) {
      const t = snapTags[i];
      if (!t || typeof t.tag !== 'string' || !t.tag.trim()) continue;
      const tag = t.tag.trim();
      const saved = allTagMap.get(tag) || null;
      const devId = String(t.deviceId || saved?.deviceId || '');
      const dev = deviceMap.get(devId) || null;
      const access = String(t.access || saved?.access || 'read');
      const writeEnabled =
        t.writeEnabled === true ||
        saved?.writeEnabled === true ||
        access === 'write' ||
        access === 'read-write';
      const snapWriteMin = parseOptionalLimit(t.writeMin);
      const snapWriteMax = parseOptionalLimit(t.writeMax);

      allTagMap.set(tag, {
        mappingId: String(t.mappingId || saved?.mappingId || tag),
        tag,
        deviceId: devId,
        deviceName: String(t.deviceName || dev?.name || saved?.deviceName || devId),
        deviceState: String(t.deviceState || dev?.state || saved?.deviceState || 'disconnected'),
        protocol: String(t.protocol || dev?.protocol || saved?.protocol || ''),
        addressDisplay: String(t.addressDisplay || saved?.addressDisplay || ''),
        dataType: String(t.dataType || saved?.dataType || 'number'),
        unit: String(t.unit || saved?.unit || ''),
        access,
        enabled: saved ? saved.enabled !== false : t.enabled !== false,
        writeEnabled,
        writeMin: snapWriteMin !== null ? snapWriteMin : (saved?.writeMin ?? null),
        writeMax: snapWriteMax !== null ? snapWriteMax : (saved?.writeMax ?? null),
        value: t.value !== undefined ? t.value : null,
        quality: String(t.quality || 'DISCONNECTED').toUpperCase(),
        timestampMs: t.timestampMs ?? null,
      });
    }

    // Merge WinCC-style <Internal tag> memory tags so authoring/testing works even with zero PLC devices.
    const internalTagsList = internalTagRepo.listByProject(pid);
    for (let i = 0; i < internalTagsList.length; i++) {
      const it = internalTagsList[i];
      if (!it || !it.tagName || allTagMap.has(it.tagName)) continue;
      allTagMap.set(it.tagName, {
        mappingId: `internal:${it.id}`,
        tag: it.tagName,
        deviceId: INTERNAL_DEVICE_ID,
        deviceName: INTERNAL_DEVICE_LABEL,
        deviceState: 'connected',
        protocol: 'internal',
        addressDisplay: '<Internal tag>',
        dataType: it.dataType,
        unit: it.unit || '',
        access: 'read-write',
        enabled: true,
        writeEnabled: true,
        isInternal: true,
        internalTagId: it.id,
        writeMin: it.minValue,
        writeMax: it.maxValue,
        value: it.currentValue,
        quality: 'GOOD',
        timestampMs: Date.parse(it.updatedAt) || Date.now(),
      });
    }

    const allTags = [...allTagMap.values()].sort((a, b) =>
      a.deviceName.localeCompare(b.deviceName, undefined, { numeric: true, sensitivity: 'base' }) ||
      a.tag.localeCompare(b.tag, undefined, { numeric: true, sensitivity: 'base' })
    );

    const rawWritableTags = allTags.filter((t) => isTagWritable(t));
    const rawWritableMap = new Map(rawWritableTags.map((t) => [t.tag, t]));

    const enforced = isEntitlementEnforced(pid);
    // Compute raw entitledTagSet independently from writability so non-writable/removed tags
    // are never misclassified as 403 TAG_NOT_ENTITLED instead of 409 TAG_NOT_WRITABLE.
    // <Internal tag> entries are local memory tags and are always entitled for Recipes.
    let entitledTagSet;
    if (!entitlements || !enforced) {
      entitledTagSet = new Set(allTags.map((t) => t.tag));
    } else if (typeof entitlements.isTagEnabled === 'function') {
      entitledTagSet = new Set(
        allTags
          .filter((t) => t.isInternal === true || entitlements.isTagEnabled(pid, FEATURE_ID, t.tag) === true)
          .map((t) => t.tag)
      );
    } else if (typeof entitlements.filterTagsForFeature === 'function') {
      const physical = allTags.filter((t) => !t.isInternal);
      const entitledPhysical = entitlements.filterTagsForFeature(pid, FEATURE_ID, physical, (t) => t?.tag);
      entitledTagSet = new Set([
        ...entitledPhysical.map((t) => t.tag),
        ...allTags.filter((t) => t.isInternal).map((t) => t.tag),
      ]);
    } else {
      entitledTagSet = new Set(allTags.map((t) => t.tag));
    }

    const writableTags = enforced
      ? rawWritableTags.filter((t) => entitledTagSet.has(t.tag))
      : rawWritableTags;

    const writableTagMap = new Map(writableTags.map((t) => [t.tag, t]));

    const connectedDevices = [...deviceMap.values()]
      .filter((d) => String(d.state || '').toLowerCase() === 'connected')
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

    return {
      pid,
      tsMs: snapshot?.tsMs || Date.now(),
      entitlementsEnforced: enforced,
      allTags,
      allTagMap,
      rawWritableMap,
      writableTags,
      writableTagMap,
      entitledTagSet,
      connectedDevices,
    };
  }

  function buildEntitledTagSetForTemplate(ctx, template) {
    const set = new Set(ctx.entitledTagSet);
    const params = Array.isArray(template?.parameters) ? template.parameters : [];
    for (let i = 0; i < params.length; i++) {
      const tagName = params[i]?.tagName;
      if (!tagName) continue;
      if (ctx.allTagMap.get(tagName)?.isInternal === true || !ctx.entitlementsEnforced || isTagEntitled(ctx.pid, tagName)) {
        set.add(tagName);
      } else {
        set.delete(tagName);
      }
    }
    return set;
  }

  function assertTemplateParameterEntitlements(ctx, rawParameters) {
    if (!Array.isArray(rawParameters) || !entitlements || !ctx.entitlementsEnforced) return;
    for (let i = 0; i < rawParameters.length; i++) {
      const tagName = String(rawParameters[i]?.tagName ?? rawParameters[i]?.tag ?? '').trim();
      if (!tagName) continue;
      if (ctx.rawWritableMap.get(tagName)?.isInternal === true) continue;
      // Only raise 403 TAG_NOT_ENTITLED when the tag is actually a registered writable tag;
      // missing or read-only tags are handled by template validation as invalid/not writable.
      if (ctx.rawWritableMap.has(tagName) && !isTagEntitled(ctx.pid, tagName)) {
        throw createHttpError(
          403,
          `Tag "${tagName}" is disabled for Recipes by project entitlement.`,
          { code: 'TAG_NOT_ENTITLED', tagName }
        );
      }
    }
  }

  function assertTemplateTagsEntitledAndWritable(ctx, template) {
    const params = Array.isArray(template?.parameters) ? template.parameters : [];
    for (let i = 0; i < params.length; i++) {
      const pTag = params[i].tagName;
      const rawTag = ctx.allTagMap.get(pTag) || null;
      if (!rawTag || !isTagWritable(rawTag)) {
        throw createHttpError(
          409,
          `Tag "${pTag}" is not available or not writable in current project communication mappings.`,
          { code: 'TAG_NOT_WRITABLE', tagName: pTag }
        );
      }
      if (rawTag.isInternal !== true && ctx.entitlementsEnforced && !isTagEntitled(ctx.pid, pTag)) {
        throw createHttpError(
          403,
          `Tag "${pTag}" is disabled for Recipes by project entitlement.`,
          { code: 'TAG_NOT_ENTITLED', tagName: pTag }
        );
      }
    }
  }

  // --- Public service API ---

  async function getTagsContext(projectId, auth = {}) {
    requirePermission(auth, 'read');
    const ctx = await collectTagsContext(projectId);
    return {
      ok: true,
      projectId: ctx.pid,
      tsMs: ctx.tsMs,
      entitlementsEnforced: ctx.entitlementsEnforced,
      writableTags: ctx.writableTags,
      allTags: ctx.allTags,
      connectedDevices: ctx.connectedDevices,
    };
  }

  async function getSummary(projectId, auth = {}) {
    requirePermission(auth, 'read');
    const pid = requireProjectId(projectId);
    const [ctx, alarmCheck, projectName] = await Promise.all([
      collectTagsContext(pid),
      getCriticalAlarmCount(pid),
      getProjectNameSafe(pid),
    ]);

    const rawCounts = repository.getSummaryCounts(pid);
    const recipeCounts = { total: 0, draft: 0, approved: 0, archived: 0 };
    for (let i = 0; i < rawCounts.recipeStatusRows.length; i++) {
      const st = String(rawCounts.recipeStatusRows[i].status || '').toUpperCase();
      const cnt = Number(rawCounts.recipeStatusRows[i].count || 0);
      recipeCounts.total += cnt;
      if (st === 'DRAFT') recipeCounts.draft = cnt;
      else if (st === 'APPROVED') recipeCounts.approved = cnt;
      else if (st === 'ARCHIVED') recipeCounts.archived = cnt;
    }

    const executionCounts = { total: 0, verified: 0, partial: 0, failed: 0, blocked: 0 };
    for (let i = 0; i < rawCounts.executionStatusRows.length; i++) {
      const st = String(rawCounts.executionStatusRows[i].status || '').toUpperCase();
      const cnt = Number(rawCounts.executionStatusRows[i].count || 0);
      executionCounts.total += cnt;
      if (st === 'VERIFIED') executionCounts.verified = cnt;
      else if (st === 'PARTIAL') executionCounts.partial = cnt;
      else if (st === 'FAILED') executionCounts.failed = cnt;
      else if (st === 'BLOCKED') executionCounts.blocked = cnt;
    }

    const templates = repository.listTemplates(pid);

    const activeTemplateRows = templates.filter((t) => Boolean(t.activeRecipeId));
    const activeRecipeMap = repository.getRecipesByIds(
      pid,
      activeTemplateRows.map((t) => t.activeRecipeId)
    );

    const activeRecipes = [];
    for (let i = 0; i < activeTemplateRows.length; i++) {
      const tpl = activeTemplateRows[i];
      const rec = activeRecipeMap.get(tpl.activeRecipeId);
      if (!rec) continue;
      const diff = computeRecipeDiff(tpl, rec, ctx.allTagMap);
      const inSync = diff.summary.totalParams > 0 && diff.summary.outOfSyncCount === 0;
      activeRecipes.push({
        templateId: tpl.id,
        templateName: tpl.name,
        equipmentArea: tpl.equipmentArea,
        recipeId: rec.id,
        recipeName: rec.name,
        recipeVersion: rec.version,
        recipeStatus: rec.status,
        executionId: tpl.activeExecutionId,
        loadedAt: tpl.activeLoadedAt,
        loadedBy: tpl.activeLoadedBy,
        inSync,
        syncSummary: diff.summary,
      });
    }

    const recentExecutions = repository.queryExecutions({
      projectId: pid,
      page: 1,
      limit: 10,
      offset: 0,
    }).items;

    return {
      ok: true,
      projectId: pid,
      projectName,
      mode,
      entitlementsEnforced: ctx.entitlementsEnforced,
      criticalAlarmCount: alarmCheck.available ? alarmCheck.count : null,
      alarmCheck,
      templateCount: rawCounts.templateCount,
      recipeCounts,
      executionCounts,
      activeRecipes,
      recentExecutions,
    };
  }

  // --- Templates ---

  function normalizeOptionalPagination(opts = {}) {
    let limit = null;
    if (opts?.limit !== undefined && opts?.limit !== null && opts?.limit !== '') {
      const parsedLimit = Number(opts.limit);
      if (Number.isInteger(parsedLimit) && parsedLimit >= 1) {
        limit = Math.min(500, parsedLimit);
      }
    }
    let offset = 0;
    if (opts?.offset !== undefined && opts?.offset !== null && opts?.offset !== '') {
      const parsedOffset = Number(opts.offset);
      if (Number.isInteger(parsedOffset) && parsedOffset >= 0) {
        offset = parsedOffset;
      }
    }
    return { limit, offset };
  }

  function listTemplates(projectId, auth = {}, options = {}) {
    requirePermission(auth, 'read');
    const pid = requireProjectId(projectId);
    const { limit, offset } = normalizeOptionalPagination(options);
    const templates = enrichTemplatesMeta(pid, repository.listTemplates(pid, { limit, offset }));
    return {
      ok: true,
      projectId: pid,
      templates,
    };
  }

  function getTemplate(projectId, templateId, auth = {}) {
    requirePermission(auth, 'read');
    const pid = requireProjectId(projectId);
    const tid = String(templateId || '').trim();
    const template = repository.getTemplate(pid, tid);
    if (!template) {
      throw createHttpError(404, `Recipe template "${tid}" not found.`, { code: 'TEMPLATE_NOT_FOUND' });
    }
    return { ok: true, template: enrichTemplateMeta(pid, template) };
  }

  async function createTemplate(payload, auth = {}) {
    const { actor, role } = requirePermission(auth, 'manage_templates');
    guardPayloadInput(payload);
    const pid = requireProjectId(payload.projectId);
    const ctx = await collectTagsContext(pid);

    assertTemplateParameterEntitlements(ctx, payload.parameters);

    const validation = validateTemplatePayload(payload, {
      writableTagMap: ctx.writableTagMap,
      allTagMap: ctx.allTagMap,
    });
    if (!validation.ok) {
      throw createHttpError(400, validation.errors.join(' '), {
        code: 'INVALID_TEMPLATE',
        errors: validation.errors,
      });
    }

    const nowIso = new Date().toISOString();
    const id = randomUUID();
    const norm = validation.normalized;
    const preferredTplNum = parseOptionalNumberOrThrow(payload.templateNumber, 'templateNumber');
    const displayName = typeof payload.displayName === 'string' && payload.displayName.trim()
      ? payload.displayName.trim().slice(0, 120)
      : norm.name;

    let created;
    try {
      created = runtimeDb.runInTx(() => {
        const tpl = repository.createTemplate({
          id,
          projectId: pid,
          ...norm,
          createdBy: actor,
          updatedBy: actor,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        const meta = recipeMetaRepo.ensureNumber(pid, 'template', '__project__', tpl.id, preferredTplNum, displayName);
        return { ...tpl, templateNumber: meta.numberVal, displayName: meta.displayName || tpl.name };
      });
    } catch (err) {
      if (err?.code === 'NUMBER_CONFLICT') {
        throw createHttpError(409, err.message, { code: 'NUMBER_CONFLICT' });
      }
      if (isUniqueConstraintError(err)) {
        throw createHttpError(
          409,
          `A recipe template named "${norm.name}" already exists in this project.`,
          { code: 'TEMPLATE_NAME_CONFLICT' }
        );
      }
      throw err;
    }

    emitAudit(pid, {
      category: 'CONFIG',
      action: 'RECIPE_TEMPLATE_CREATED',
      severity: 'INFO',
      actor,
      target: created.name,
      detail: `Created recipe template "${created.name}" (${created.parameters.length} parameter(s))`,
      metadata: { templateId: created.id, role, parameterCount: created.parameters.length },
    });

    return { ok: true, template: created };
  }

  async function updateTemplate(templateId, payload, auth = {}) {
    const { actor, role } = requirePermission(auth, 'manage_templates');
    guardPayloadInput(payload);
    const pid = requireProjectId(payload.projectId);
    const tid = String(templateId || '').trim();

    const existing = repository.getTemplate(pid, tid);
    if (!existing) {
      throw createHttpError(404, `Recipe template "${tid}" not found.`, { code: 'TEMPLATE_NOT_FOUND' });
    }

    assertNotDownloading(pid, tid, 'update template');

    const ctx = await collectTagsContext(pid);
    assertNotDownloading(pid, tid, 'update template');
    assertTemplateParameterEntitlements(ctx, payload.parameters);

    const validation = validateTemplatePayload(payload, {
      writableTagMap: ctx.writableTagMap,
      allTagMap: ctx.allTagMap,
    });
    if (!validation.ok) {
      throw createHttpError(400, validation.errors.join(' '), {
        code: 'INVALID_TEMPLATE',
        errors: validation.errors,
      });
    }

    const nowIso = new Date().toISOString();
    const norm = validation.normalized;

    // Prevent breaking structural changes when APPROVED recipes depend on this template.
    const approvedCount = repository.countApprovedRecipesForTemplate(pid, tid);
    if (approvedCount > 0) {
      const nextByKey = new Map(norm.parameters.map((p) => [p.paramKey, p]));
      const breakingErrors = [];
      for (let i = 0; i < existing.parameters.length; i++) {
        const oldParam = existing.parameters[i];
        const nextParam = nextByKey.get(oldParam.paramKey);
        if (!nextParam) {
          breakingErrors.push(`Cannot remove parameter "${oldParam.paramKey}".`);
          continue;
        }
        if (nextParam.tagName !== oldParam.tagName) {
          breakingErrors.push(
            `Cannot change tagName of parameter "${oldParam.paramKey}" from "${oldParam.tagName}" to "${nextParam.tagName}".`
          );
        }
        if (nextParam.dataType !== oldParam.dataType) {
          breakingErrors.push(
            `Cannot change dataType of parameter "${oldParam.paramKey}" from "${oldParam.dataType}" to "${nextParam.dataType}".`
          );
        }
      }
      if (breakingErrors.length > 0) {
        throw createHttpError(
          409,
          `Cannot apply breaking structural changes to template "${existing.name}" because it has ${approvedCount} APPROVED recipe(s): ${breakingErrors.join(' ')}`,
          { code: 'TEMPLATE_HAS_APPROVED_RECIPES', errors: breakingErrors }
        );
      }
    }

    const preferredTplNum = payload.templateNumber !== undefined
      ? parseOptionalNumberOrThrow(payload.templateNumber, 'templateNumber')
      : undefined;
    const displayName = payload.displayName !== undefined
      ? String(payload.displayName || '').trim().slice(0, 120)
      : undefined;

    let updated;
    try {
      updated = repository.updateTemplate(pid, tid, {
        ...norm,
        updatedBy: actor,
        updatedAt: nowIso,
      });
      if (preferredTplNum !== undefined && preferredTplNum !== null) {
        const meta = recipeMetaRepo.setNumber(pid, 'template', '__project__', tid, preferredTplNum, displayName ?? norm.name);
        updated = { ...updated, templateNumber: meta.numberVal, displayName: meta.displayName || updated.name };
      } else {
        updated = enrichTemplateMeta(pid, updated);
      }
    } catch (err) {
      if (err?.code === 'NUMBER_CONFLICT') {
        throw createHttpError(409, err.message, { code: 'NUMBER_CONFLICT' });
      }
      if (isUniqueConstraintError(err)) {
        throw createHttpError(
          409,
          `A recipe template named "${norm.name}" already exists in this project.`,
          { code: 'TEMPLATE_NAME_CONFLICT' }
        );
      }
      throw err;
    }

    emitAudit(pid, {
      category: 'CONFIG',
      action: 'RECIPE_TEMPLATE_UPDATED',
      severity: 'INFO',
      actor,
      target: updated.name,
      detail: `Updated recipe template "${updated.name}" (${updated.parameters.length} parameter(s))`,
      metadata: { templateId: updated.id, role, parameterCount: updated.parameters.length },
    });

    return { ok: true, template: updated };
  }

  function deleteTemplate(templateId, projectId, auth = {}) {
    const { actor, role } = requirePermission(auth, 'manage_templates');
    const pid = requireProjectId(projectId);
    const tid = String(templateId || '').trim();

    const existing = repository.getTemplate(pid, tid);
    if (!existing) {
      throw createHttpError(404, `Recipe template "${tid}" not found.`, { code: 'TEMPLATE_NOT_FOUND' });
    }

    assertNotDownloading(pid, tid, 'delete template');

    const deleted = repository.deleteTemplate(pid, tid);
    if (deleted) {
      recipeMetaRepo.removeEntity('template', tid);
    }

    emitAudit(pid, {
      category: 'CONFIG',
      action: 'RECIPE_TEMPLATE_DELETED',
      severity: 'WARN',
      actor,
      target: existing.name,
      detail: `Deleted recipe template "${existing.name}"`,
      metadata: { templateId: tid, role },
    });

    return { ok: true, deleted, id: tid };
  }

  // --- Recipes ---

  function listRecipes(projectId, filters = {}, auth = {}) {
    requirePermission(auth, 'read');
    const pid = requireProjectId(projectId);
    const { limit, offset } = normalizeOptionalPagination(filters);
    const recipes = enrichRecipesMeta(
      pid,
      repository.listRecipes(pid, {
        templateId: filters?.templateId || '',
        status: filters?.status || '',
        search: filters?.search || '',
        limit,
        offset,
      })
    );
    return {
      ok: true,
      projectId: pid,
      recipes,
    };
  }

  function getRecipe(projectId, recipeId, auth = {}) {
    requirePermission(auth, 'read');
    const pid = requireProjectId(projectId);
    const rid = String(recipeId || '').trim();
    const recipe = repository.getRecipe(pid, rid);
    if (!recipe) {
      throw createHttpError(404, `Recipe "${rid}" not found.`, { code: 'RECIPE_NOT_FOUND' });
    }
    const template = repository.getTemplate(pid, recipe.templateId);
    return {
      ok: true,
      recipe: enrichRecipeMeta(pid, recipe),
      template: enrichTemplateMeta(pid, template),
    };
  }

  async function createRecipe(payload, auth = {}) {
    const { actor, role } = requirePermission(auth, 'manage_recipes');
    guardPayloadInput(payload);
    const pid = requireProjectId(payload.projectId);

    const templateId = String(payload.templateId || '').trim();
    if (!templateId) {
      throw createHttpError(400, 'templateId is required.', { code: 'TEMPLATE_ID_REQUIRED' });
    }
    const template = repository.getTemplate(pid, templateId);
    if (!template) {
      throw createHttpError(404, `Recipe template "${templateId}" not found.`, { code: 'TEMPLATE_NOT_FOUND' });
    }

    const ctx = await collectTagsContext(pid);
    assertTemplateTagsEntitledAndWritable(ctx, template);

    const validation = validateRecipePayload(payload, template, {
      writableTagMap: ctx.writableTagMap,
      useDefaults: payload.useDefaults === true,
    });
    if (!validation.ok) {
      throw createHttpError(400, validation.errors.join(' '), {
        code: 'INVALID_RECIPE',
        errors: validation.errors,
      });
    }

    const norm = validation.normalized;
    const nowIso = new Date().toISOString();
    const id = randomUUID();
    const preferredRecNum = parseOptionalNumberOrThrow(payload.recordNumber, 'recordNumber');

    let created;
    try {
      created = runtimeDb.runInTx(() => {
        const rec = repository.createRecipe({
          id,
          projectId: pid,
          templateId: template.id,
          name: norm.name,
          code: norm.code,
          autoVersion: true,
          status: 'DRAFT',
          description: norm.description,
          notes: norm.notes,
          parentRecipeId: null,
          createdBy: actor,
          updatedBy: actor,
          approvedBy: null,
          approvedAt: null,
          createdAt: nowIso,
          updatedAt: nowIso,
          values: norm.values,
        });
        const meta = recipeMetaRepo.ensureNumber(pid, 'recipe', template.id, rec.id, preferredRecNum, rec.name);
        return { ...rec, recordNumber: meta.numberVal };
      });
    } catch (err) {
      if (err?.code === 'NUMBER_CONFLICT') {
        throw createHttpError(409, err.message, { code: 'NUMBER_CONFLICT' });
      }
      if (isUniqueConstraintError(err)) {
        throw createHttpError(409, `Recipe "${norm.name}" version conflict.`, { code: 'RECIPE_VERSION_CONFLICT' });
      }
      throw err;
    }

    emitAudit(pid, {
      category: 'CONFIG',
      action: 'RECIPE_CREATED',
      severity: 'INFO',
      actor,
      target: created.name,
      detail: `Created recipe "${created.name}" v${created.version} (DRAFT) for template "${template.name}"`,
      metadata: { recipeId: created.id, templateId: template.id, version: created.version, role },
    });

    return { ok: true, recipe: created };
  }

  async function updateRecipe(recipeId, payload, auth = {}) {
    const { actor, role } = requirePermission(auth, 'manage_recipes');
    guardPayloadInput(payload);
    const pid = requireProjectId(payload.projectId);
    const rid = String(recipeId || '').trim();

    const existing = repository.getRecipe(pid, rid);
    if (!existing) {
      throw createHttpError(404, `Recipe "${rid}" not found.`, { code: 'RECIPE_NOT_FOUND' });
    }

    assertNotDownloading(pid, existing.templateId, 'update recipe');

    if (!isRecipeMutable(existing.status)) {
      throw createHttpError(
        409,
        `Recipe "${existing.name}" (v${existing.version}) is ${existing.status} and immutable in-place. Clone it to create a new DRAFT version.`,
        { code: 'RECIPE_IMMUTABLE', recipeStatus: existing.status }
      );
    }

    const template = repository.getTemplate(pid, existing.templateId);
    if (!template) {
      throw createHttpError(404, `Parent template "${existing.templateId}" not found.`, { code: 'TEMPLATE_NOT_FOUND' });
    }

    const ctx = await collectTagsContext(pid);
    assertNotDownloading(pid, existing.templateId, 'update recipe');
    assertTemplateTagsEntitledAndWritable(ctx, template);

    const mergedPayload = {
      name: payload.name !== undefined ? payload.name : existing.name,
      code: payload.code !== undefined ? payload.code : existing.code,
      description: payload.description !== undefined ? payload.description : existing.description,
      notes: payload.notes !== undefined ? payload.notes : existing.notes,
      values: payload.values !== undefined ? payload.values : existing.values,
    };

    const validation = validateRecipePayload(mergedPayload, template, {
      writableTagMap: ctx.writableTagMap,
      useDefaults: false,
    });
    if (!validation.ok) {
      throw createHttpError(400, validation.errors.join(' '), {
        code: 'INVALID_RECIPE',
        errors: validation.errors,
      });
    }

    const norm = validation.normalized;
    const nowIso = new Date().toISOString();

    const preferredRecNum = payload.recordNumber !== undefined
      ? parseOptionalNumberOrThrow(payload.recordNumber, 'recordNumber')
      : undefined;

    let updated;
    try {
      updated = repository.updateRecipe(pid, rid, {
        ...norm,
        updatedBy: actor,
        updatedAt: nowIso,
      });
      if (preferredRecNum !== undefined && preferredRecNum !== null) {
        const meta = recipeMetaRepo.setNumber(pid, 'recipe', existing.templateId, rid, preferredRecNum, norm.name);
        updated = { ...updated, recordNumber: meta.numberVal };
      } else {
        updated = enrichRecipeMeta(pid, updated);
      }
    } catch (err) {
      if (err?.code === 'NUMBER_CONFLICT') {
        throw createHttpError(409, err.message, { code: 'NUMBER_CONFLICT' });
      }
      if (isUniqueConstraintError(err)) {
        throw createHttpError(
          409,
          `Recipe "${norm.name}" v${existing.version} already exists in this template.`,
          { code: 'RECIPE_VERSION_CONFLICT' }
        );
      }
      throw err;
    }

    emitAudit(pid, {
      category: 'CONFIG',
      action: 'RECIPE_UPDATED',
      severity: 'INFO',
      actor,
      target: updated.name,
      detail: `Updated DRAFT recipe "${updated.name}" v${updated.version}`,
      metadata: { recipeId: updated.id, templateId: template.id, version: updated.version, role },
    });

    return { ok: true, recipe: updated };
  }

  async function cloneRecipe(recipeId, payload = {}, auth = {}) {
    const { actor, role } = requirePermission(auth, 'manage_recipes');
    guardPayloadInput(payload);
    const pid = requireProjectId(payload.projectId);
    const rid = String(recipeId || '').trim();

    const source = repository.getRecipe(pid, rid);
    if (!source) {
      throw createHttpError(404, `Recipe "${rid}" not found.`, { code: 'RECIPE_NOT_FOUND' });
    }

    const template = repository.getTemplate(pid, source.templateId);
    if (!template) {
      throw createHttpError(404, `Recipe template "${source.templateId}" not found.`, { code: 'TEMPLATE_NOT_FOUND' });
    }

    const ctx = await collectTagsContext(pid);
    assertTemplateTagsEntitledAndWritable(ctx, template);

    const nextPayload = {
      name: payload.name !== undefined && String(payload.name).trim() ? payload.name : source.name,
      code: payload.code !== undefined ? payload.code : source.code,
      description: payload.description !== undefined ? payload.description : source.description,
      notes: payload.notes !== undefined ? payload.notes : source.notes,
      values: payload.values !== undefined ? payload.values : source.values,
    };

    const validation = validateRecipePayload(nextPayload, template, {
      writableTagMap: ctx.writableTagMap,
      useDefaults: true,
    });
    if (!validation.ok) {
      throw createHttpError(400, validation.errors.join(' '), {
        code: 'INVALID_RECIPE',
        errors: validation.errors,
      });
    }

    const norm = validation.normalized;
    const nowIso = new Date().toISOString();

    const preferredRecNum = parseOptionalNumberOrThrow(payload.recordNumber, 'recordNumber');

    let cloned;
    try {
      cloned = runtimeDb.runInTx(() => {
        const rec = repository.createRecipe({
          id: randomUUID(),
          projectId: pid,
          templateId: template.id,
          name: norm.name,
          code: norm.code,
          autoVersion: true,
          status: 'DRAFT',
          description: norm.description,
          notes: norm.notes,
          parentRecipeId: source.id,
          createdBy: actor,
          updatedBy: actor,
          approvedBy: null,
          approvedAt: null,
          createdAt: nowIso,
          updatedAt: nowIso,
          values: norm.values,
        });
        const meta = recipeMetaRepo.ensureNumber(pid, 'recipe', template.id, rec.id, preferredRecNum, rec.name);
        return { ...rec, recordNumber: meta.numberVal };
      });
    } catch (err) {
      if (err?.code === 'NUMBER_CONFLICT') {
        throw createHttpError(409, err.message, { code: 'NUMBER_CONFLICT' });
      }
      if (isUniqueConstraintError(err)) {
        throw createHttpError(409, `Recipe "${norm.name}" version conflict.`, { code: 'RECIPE_VERSION_CONFLICT' });
      }
      throw err;
    }

    emitAudit(pid, {
      category: 'CONFIG',
      action: 'RECIPE_CLONED',
      severity: 'INFO',
      actor,
      target: cloned.name,
      detail: `Cloned "${source.name}" v${source.version} -> "${cloned.name}" v${cloned.version} (DRAFT)`,
      metadata: {
        recipeId: cloned.id,
        parentRecipeId: source.id,
        templateId: template.id,
        version: cloned.version,
        role,
      },
    });

    return { ok: true, recipe: cloned };
  }

  async function approveRecipe(recipeId, payload = {}, auth = {}) {
    const { actor, role } = requirePermission(auth, 'approve_recipe');
    guardPayloadInput(payload);
    const pid = requireProjectId(payload.projectId);
    const rid = String(recipeId || '').trim();

    const existing = repository.getRecipe(pid, rid);
    if (!existing) {
      throw createHttpError(404, `Recipe "${rid}" not found.`, { code: 'RECIPE_NOT_FOUND' });
    }

    assertNotDownloading(pid, existing.templateId, 'approve recipe');

    const check = validateStatusTransition(existing.status, 'APPROVED');
    if (!check.ok) {
      throw createHttpError(409, check.error, { code: 'INVALID_STATUS_TRANSITION', recipeStatus: existing.status });
    }

    const template = repository.getTemplate(pid, existing.templateId);
    if (!template) {
      throw createHttpError(404, `Recipe template "${existing.templateId}" not found.`, { code: 'TEMPLATE_NOT_FOUND' });
    }

    const ctx = await collectTagsContext(pid);
    assertNotDownloading(pid, existing.templateId, 'approve recipe');
    assertTemplateTagsEntitledAndWritable(ctx, template);

    const validation = validateRecipePayload(
      {
        name: existing.name,
        code: existing.code,
        description: existing.description,
        notes: existing.notes,
        values: existing.values,
      },
      template,
      { writableTagMap: ctx.writableTagMap, useDefaults: false }
    );
    if (!validation.ok) {
      throw createHttpError(
        409,
        `Recipe cannot be approved because validation failed: ${validation.errors.join(' ')}`,
        { code: 'RECIPE_APPROVAL_VALIDATION_FAILED', errors: validation.errors }
      );
    }

    const nowIso = new Date().toISOString();
    const updated = enrichRecipeMeta(
      pid,
      repository.updateRecipeStatus(pid, rid, {
        status: 'APPROVED',
        approvedBy: actor,
        approvedAt: nowIso,
        updatedBy: actor,
        updatedAt: nowIso,
      })
    );

    emitAudit(pid, {
      category: 'CONFIG',
      action: 'RECIPE_APPROVED',
      severity: 'INFO',
      actor,
      target: updated.name,
      detail: `Approved recipe "${updated.name}" v${updated.version}`,
      metadata: { recipeId: updated.id, templateId: updated.templateId, version: updated.version, role },
    });

    return { ok: true, recipe: updated };
  }

  function archiveRecipe(recipeId, payload = {}, auth = {}) {
    const { actor, role } = requirePermission(auth, 'archive_recipe');
    guardPayloadInput(payload);
    const pid = requireProjectId(payload.projectId);
    const rid = String(recipeId || '').trim();

    const existing = repository.getRecipe(pid, rid);
    if (!existing) {
      throw createHttpError(404, `Recipe "${rid}" not found.`, { code: 'RECIPE_NOT_FOUND' });
    }

    assertNotDownloading(pid, existing.templateId, 'archive recipe');

    const check = validateStatusTransition(existing.status, 'ARCHIVED');
    if (!check.ok) {
      throw createHttpError(409, check.error, { code: 'INVALID_STATUS_TRANSITION', recipeStatus: existing.status });
    }

    const nowIso = new Date().toISOString();
    const updated = repository.updateRecipeStatus(pid, rid, {
      status: 'ARCHIVED',
      approvedBy: existing.approvedBy,
      approvedAt: existing.approvedAt,
      updatedBy: actor,
      updatedAt: nowIso,
    });

    emitAudit(pid, {
      category: 'CONFIG',
      action: 'RECIPE_ARCHIVED',
      severity: 'WARN',
      actor,
      target: updated.name,
      detail: `Archived recipe "${updated.name}" v${updated.version}`,
      metadata: { recipeId: updated.id, templateId: updated.templateId, version: updated.version, role },
    });

    return { ok: true, recipe: updated };
  }

  function deleteRecipe(recipeId, projectId, auth = {}) {
    const { actor, role } = requirePermission(auth, 'delete_recipe');
    const pid = requireProjectId(projectId);
    const rid = String(recipeId || '').trim();

    const existing = repository.getRecipe(pid, rid);
    if (!existing) {
      throw createHttpError(404, `Recipe "${rid}" not found.`, { code: 'RECIPE_NOT_FOUND' });
    }

    assertNotDownloading(pid, existing.templateId, 'delete recipe');

    const deleted = repository.deleteRecipe(pid, rid);
    if (deleted) {
      recipeMetaRepo.removeEntity('recipe', rid);
    }

    emitAudit(pid, {
      category: 'CONFIG',
      action: 'RECIPE_DELETED',
      severity: 'WARN',
      actor,
      target: existing.name,
      detail: `Deleted recipe "${existing.name}" v${existing.version} (${existing.status})`,
      metadata: { recipeId: rid, templateId: existing.templateId, version: existing.version, role },
    });

    return { ok: true, deleted, id: rid };
  }

  function exportRecipeJson(projectId, recipeId, auth = {}) {
    requirePermission(auth, 'read');
    const pid = requireProjectId(projectId);
    const rid = String(recipeId || '').trim();

    const recipe = repository.getRecipe(pid, rid);
    if (!recipe) {
      throw createHttpError(404, `Recipe "${rid}" not found.`, { code: 'RECIPE_NOT_FOUND' });
    }
    const template = repository.getTemplate(pid, recipe.templateId);

    return {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      projectId: pid,
      templateId: recipe.templateId,
      templateName: template?.name || recipe.templateName || '',
      recipe: {
        name: recipe.name,
        code: recipe.code,
        version: recipe.version,
        status: recipe.status,
        description: recipe.description,
        notes: recipe.notes,
        values: recipe.valuesMap,
      },
    };
  }

  async function importRecipeJson(payload, auth = {}) {
    const { actor, role } = requirePermission(auth, 'import_recipe');
    guardPayloadInput(payload);
    const pid = requireProjectId(payload.projectId);

    const sanitized = sanitizeRecipeImportPayload(payload);
    if (!sanitized.ok) {
      throw createHttpError(400, sanitized.errors.join(' '), {
        code: 'INVALID_IMPORT_PAYLOAD',
        errors: sanitized.errors,
      });
    }

    const imp = sanitized.normalized;
    const byId = imp.templateId ? repository.getTemplate(pid, imp.templateId) : null;
    const byName = imp.templateName ? repository.getTemplateByName(pid, imp.templateName) : null;
    const allowOverride = payload.overrideTemplate === true || payload.forceTemplate === true;

    if (imp.templateId && imp.templateName && !allowOverride) {
      if (byId && byId.name !== imp.templateName) {
        throw createHttpError(
          400,
          `Import templateId "${imp.templateId}" (name: "${byId.name}") does not match templateName "${imp.templateName}".`,
          { code: 'TEMPLATE_MISMATCH' }
        );
      }
      if (!byId && byName) {
        throw createHttpError(
          400,
          `Import templateId "${imp.templateId}" was not found, while templateName "${imp.templateName}" resolved to a different template ("${byName.id}").`,
          { code: 'TEMPLATE_MISMATCH' }
        );
      }
    }

    const template = byId || byName;
    if (!template) {
      throw createHttpError(
        404,
        `Target template "${imp.templateId || imp.templateName}" not found in project "${pid}".`,
        { code: 'TEMPLATE_NOT_FOUND' }
      );
    }

    const ctx = await collectTagsContext(pid);
    assertTemplateTagsEntitledAndWritable(ctx, template);

    const validation = validateRecipePayload(
      {
        name: imp.name,
        code: imp.code,
        description: imp.description,
        notes: imp.notes,
        values: imp.values,
      },
      template,
      { writableTagMap: ctx.writableTagMap, useDefaults: false, rejectUnknownParams: true }
    );
    if (!validation.ok) {
      throw createHttpError(400, validation.errors.join(' '), {
        code: 'INVALID_IMPORT_VALUES',
        errors: validation.errors,
      });
    }

    const norm = validation.normalized;
    const nowIso = new Date().toISOString();

    let created;
    try {
      created = repository.createRecipe({
        id: randomUUID(),
        projectId: pid,
        templateId: template.id,
        name: norm.name,
        code: norm.code,
        autoVersion: true,
        status: 'DRAFT',
        description: norm.description,
        notes: norm.notes,
        parentRecipeId: null,
        createdBy: actor,
        updatedBy: actor,
        approvedBy: null,
        approvedAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
        values: norm.values,
      });
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        throw createHttpError(409, `Recipe "${norm.name}" version conflict.`, { code: 'RECIPE_VERSION_CONFLICT' });
      }
      throw err;
    }

    emitAudit(pid, {
      category: 'CONFIG',
      action: 'RECIPE_IMPORTED',
      severity: 'INFO',
      actor,
      target: created.name,
      detail: `Imported recipe "${created.name}" v${created.version} (DRAFT) into template "${template.name}"`,
      metadata: { recipeId: created.id, templateId: template.id, version: created.version, role },
    });

    return { ok: true, recipe: enrichRecipeMeta(pid, created) };
  }

  // --- Preview, Download (PLC Write), and Upload (PLC Read) ---

  async function previewDownload(projectId, recipeId, auth = {}) {
    requirePermission(auth, 'read');
    const pid = requireProjectId(projectId);
    const rid = String(recipeId || '').trim();

    const recipe = repository.getRecipe(pid, rid);
    if (!recipe) {
      throw createHttpError(404, `Recipe "${rid}" not found.`, { code: 'RECIPE_NOT_FOUND' });
    }
    const template = repository.getTemplate(pid, recipe.templateId);
    if (!template) {
      throw createHttpError(404, `Recipe template "${recipe.templateId}" not found.`, { code: 'TEMPLATE_NOT_FOUND' });
    }

    const [ctx, alarmCheck] = await Promise.all([
      collectTagsContext(pid),
      getCriticalAlarmCount(pid),
    ]);

    const diff = computeRecipeDiff(template, recipe, ctx.allTagMap);
    const interlocks = evaluateInterlocks({
      template,
      recipe,
      liveTagMap: ctx.allTagMap,
      alarmCheck,
      entitledTagSet: buildEntitledTagSetForTemplate(ctx, template),
      entitlementsEnforced: ctx.entitlementsEnforced,
    });

    return {
      ok: true,
      projectId: pid,
      recipe,
      template,
      diff,
      interlocks,
      criticalAlarmCount: alarmCheck.available ? alarmCheck.count : null,
      alarmCheck,
    };
  }

  async function downloadRecipe(recipeId, payload = {}, auth = {}) {
    const { actor, role } = requirePermission(auth, 'download');
    guardPayloadInput(payload);
    const pid = requireProjectId(payload.projectId);
    const rid = String(recipeId || '').trim();

    const recipe = repository.getRecipe(pid, rid);
    if (!recipe) {
      throw createHttpError(404, `Recipe "${rid}" not found.`, { code: 'RECIPE_NOT_FOUND' });
    }
    const template = repository.getTemplate(pid, recipe.templateId);
    if (!template) {
      throw createHttpError(404, `Recipe template "${recipe.templateId}" not found.`, { code: 'TEMPLATE_NOT_FOUND' });
    }

    const releaseLock = acquireDownloadLock(pid, template.id, {
      recipeId: recipe.id,
      actor,
      templateName: template.name,
    });

    const startedMs = Date.now();
    const startedAt = new Date(startedMs).toISOString();
    const batchCode = String(payload.batchCode || '').trim().slice(0, 64);

    try {
      const [ctx, alarmCheck] = await Promise.all([
        collectTagsContext(pid),
        getCriticalAlarmCount(pid),
      ]);

      // Enforce device-scoped RBAC if caller is restricted to assigned devices
      for (let i = 0; i < template.parameters.length; i++) {
        const live = ctx.allTagMap.get(template.parameters[i].tagName);
        if (live?.deviceId) {
          assertDeviceAccess(auth, live.deviceId);
        }
      }

      // Optional WinCC batch/formula scaling applied atomically before safety checks & PLC writes
      let effectiveRecipe = recipe;
      let scalingSummary = null;
      if (payload.scaling && typeof payload.scaling === 'object') {
        const scaled = computeScaledRecipeValues({
          template,
          recipe,
          scaling: payload.scaling,
          writableTagMap: ctx.writableTagMap,
        });
        if (!scaled.ok) {
          throw createHttpError(
            400,
            `Batch scaling failed: ${scaled.errors.join(' ')}`,
            { code: 'INVALID_SCALING', errors: scaled.errors, scaling: scaled }
          );
        }
        effectiveRecipe = {
          ...recipe,
          values: scaled.values,
          valuesMap: Object.fromEntries(scaled.values.map((v) => [v.paramKey, v.value])),
        };
        scalingSummary = {
          baseBatchSize: scaled.baseBatchSize,
          targetBatchSize: scaled.targetBatchSize,
          scaleFactor: scaled.scaleFactor,
          scaledParamCount: scaled.items.filter((it) => it.scaled).length,
        };
      }

      // Enforce HA redundancy write leadership/ownership fencing before any PLC write
      const checkedDevices = new Set();
      for (let i = 0; i < template.parameters.length; i++) {
        const live = ctx.allTagMap.get(template.parameters[i].tagName);
        const devId = live?.deviceId || null;
        const devKey = devId || '__leader__';
        if (checkedDevices.has(devKey)) continue;
        checkedDevices.add(devKey);
        const fence = ports.redundancy.assertWriteAllowed(pid, devId);
        if (fence && fence.ok === false) {
          throw createHttpError(409, fence.error, {
            code: fence.code || 'REDUNDANCY_WRITE_FENCED',
            ownerNodeId: fence.ownerNodeId,
            ownerBaseUrl: fence.ownerBaseUrl,
          });
        }
      }

      const check = evaluateInterlocks({
        template,
        recipe: effectiveRecipe,
        liveTagMap: ctx.allTagMap,
        alarmCheck,
        entitledTagSet: buildEntitledTagSetForTemplate(ctx, template),
        entitlementsEnforced: ctx.entitlementsEnforced,
      });

      const interlockSnapshot = {
        criticalAlarmCount: alarmCheck.available ? alarmCheck.count : null,
        alarmCheck,
        interlockTag: template.interlockTag || null,
        interlockLive: template.interlockTag ? (ctx.allTagMap.get(template.interlockTag) || null) : null,
        blockers: check.blockers,
        warnings: check.warnings,
        ...(scalingSummary ? { scaling: scalingSummary } : {}),
      };

      const valueByKey = new Map();
      const valueByTag = new Map();
      for (let i = 0; i < effectiveRecipe.values.length; i++) {
        valueByKey.set(effectiveRecipe.values[i].paramKey, effectiveRecipe.values[i].value);
        valueByTag.set(effectiveRecipe.values[i].tagName, effectiveRecipe.values[i].value);
      }

      if (!check.allowed) {
        const finishedMs = Date.now();
        const finishedAt = new Date(finishedMs).toISOString();
        const blockedReason = check.blockers.map((b) => `[${b.code}] ${b.message}`).join('; ');

        const blockedSteps = template.parameters.map((param, idx) => {
          const liveTag = ctx.allTagMap.get(param.tagName);
          const targetValue = valueByKey.has(param.paramKey)
            ? valueByKey.get(param.paramKey)
            : valueByTag.get(param.tagName);
          return {
            id: randomUUID(),
            stepOrder: idx,
            paramKey: param.paramKey,
            tagName: param.tagName,
            targetValue: targetValue ?? null,
            previousValue: liveTag?.value ?? null,
            writtenValue: null,
            readbackValue: null,
            tolerance: param.tolerance ?? 0,
            status: 'BLOCKED',
            errorMessage: blockedReason,
            executedAt: finishedAt,
          };
        });

        const execution = repository.recordExecution(
          {
            id: randomUUID(),
            projectId: pid,
            templateId: template.id,
            templateName: template.name,
            recipeId: recipe.id,
            recipeName: recipe.name,
            recipeVersion: recipe.version,
            direction: 'DOWNLOAD',
            batchCode,
            status: 'BLOCKED',
            actor,
            role,
            totalSteps: template.parameters.length,
            verifiedSteps: 0,
            failedSteps: template.parameters.length,
            blockedReason,
            interlockSnapshot,
            startedAt,
            finishedAt,
            durationMs: Math.max(0, finishedMs - startedMs),
          },
          blockedSteps,
          { markActive: false }
        );

        emitAudit(pid, {
          category: 'WRITE',
          action: 'RECIPE_DOWNLOAD',
          severity: 'WARN',
          actor,
          target: recipe.name,
          detail: `Blocked recipe download "${recipe.name}" v${recipe.version}: ${blockedReason}`,
          metadata: {
            executionId: execution.id,
            templateId: template.id,
            recipeId: recipe.id,
            version: recipe.version,
            batchCode,
            status: 'BLOCKED',
            blockers: check.blockers,
          },
        });

        const hasEntitlementBlocker = check.blockers.some((b) => b.code === 'TAG_NOT_ENTITLED');
        const httpStatus = hasEntitlementBlocker ? 403 : 409;
        throw createHttpError(httpStatus, `Recipe download blocked: ${blockedReason}`, {
          code: check.blockers[0]?.code || 'INTERLOCK_BLOCKED',
          blockers: check.blockers,
          warnings: check.warnings,
          execution,
        });
      }

      // Execute PLC parameter writes STRICTLY SEQUENTIALLY (never Promise.all!)
      const steps = [];
      let verifiedSteps = 0;
      let failedSteps = 0;
      let abortedOnError = false;
      let abortedByInterlock = false;
      let midDownloadBlockedReason = '';

      for (let i = 0; i < template.parameters.length; i++) {
        const param = template.parameters[i];
        const liveTag = ctx.allTagMap.get(param.tagName) || null;
        const previousValue = liveTag && liveTag.value !== undefined ? liveTag.value : null;
        const targetValue = valueByKey.has(param.paramKey)
          ? valueByKey.get(param.paramKey)
          : valueByTag.get(param.tagName);

        if (abortedOnError || abortedByInterlock) {
          steps.push({
            id: randomUUID(),
            stepOrder: i,
            paramKey: param.paramKey,
            tagName: param.tagName,
            targetValue,
            previousValue,
            writtenValue: null,
            readbackValue: null,
            tolerance: param.tolerance ?? 0,
            status: 'SKIPPED',
            errorMessage: abortedByInterlock
              ? `Skipped due to mid-download safety interlock trip: ${midDownloadBlockedReason}`
              : 'Skipped due to earlier step failure (stopOnError=true).',
            executedAt: new Date().toISOString(),
          });
          failedSteps++;
          continue;
        }

        // Re-check critical alarms and hardware interlock before every subsequent write step (i > 0)
        if (i > 0 && (template.blockOnCriticalAlarms || template.interlockTag)) {
          let tripReason = '';

          if (template.blockOnCriticalAlarms) {
            const stepAlarmCheck = await getCriticalAlarmCount(pid);
            if (!stepAlarmCheck.available) {
              tripReason = `[ALARM_SUBSYSTEM_UNAVAILABLE] Alarm subsystem became unavailable mid-download (${stepAlarmCheck.error || 'cannot verify active critical alarms'}).`;
            } else if (stepAlarmCheck.count > 0) {
              tripReason = `[CRITICAL_ALARM_ACTIVE] ${stepAlarmCheck.count} active CRITICAL alarm(s) detected mid-download.`;
            }
          }

          if (!tripReason && template.interlockTag) {
            const freshSnap = await getLiveSnapshotSafe(pid);
            const freshIl = (Array.isArray(freshSnap?.tags) ? freshSnap.tags : []).find(
              (t) => t && t.tag === template.interlockTag
            );
            const ilQuality = String(freshIl?.quality || 'DISCONNECTED').toUpperCase();
            if (!freshIl || ilQuality !== 'GOOD') {
              tripReason = `[INTERLOCK_TAG_BAD_QUALITY] Interlock tag "${template.interlockTag}" quality degraded to ${ilQuality} mid-download.`;
            } else if (!compareInterlock(freshIl.value, template.interlockOperator, template.interlockExpectedValue)) {
              tripReason = `[INTERLOCK_CONDITION_FAILED] Interlock tag "${template.interlockTag}" (${String(freshIl.value)}) tripped mid-download (expected ${template.interlockOperator} ${String(template.interlockExpectedValue)}).`;
            }
          }

          if (tripReason) {
            abortedByInterlock = true;
            midDownloadBlockedReason = tripReason;
            failedSteps++;
            steps.push({
              id: randomUUID(),
              stepOrder: i,
              paramKey: param.paramKey,
              tagName: param.tagName,
              targetValue,
              previousValue,
              writtenValue: null,
              readbackValue: null,
              tolerance: param.tolerance ?? 0,
              status: 'BLOCKED',
              errorMessage: tripReason,
              executedAt: new Date().toISOString(),
            });
            continue;
          }
        }

        const mappingId = liveTag?.mappingId || param.mappingId || param.tagName;

        try {
          const isInternalTag = liveTag?.isInternal === true || String(mappingId).startsWith('internal:');
          if (!isInternalTag && (!tagBus || typeof tagBus.writeTag !== 'function')) {
            throw new Error('Live tagBus.writeTag interface is unavailable.');
          }

          const writeRes = await writeResolvedTag({
            projectId: pid,
            mappingId,
            value: targetValue,
            actor,
            source: FEATURE_ID,
          });

          if (writeRes && typeof writeRes === 'object' && writeRes.ok === false) {
            throw new Error(String(writeRes.error || writeRes.message || `PLC driver rejected write to "${param.tagName}".`));
          }

          const isWriteOnly = String(liveTag?.access || '').toLowerCase() === 'write';
          let readbackValue = null;
          let readbackQualityError = '';

          if (writeRes && typeof writeRes === 'object' && writeRes.actual !== undefined) {
            readbackValue = writeRes.actual;
          } else if (writeRes && typeof writeRes === 'object' && writeRes.readback !== undefined) {
            readbackValue = writeRes.readback;
          } else if (!isWriteOnly) {
            const freshSnap = await getLiveSnapshotSafe(pid);
            const freshTag = (Array.isArray(freshSnap?.tags) ? freshSnap.tags : []).find(
              (t) => t && t.tag === param.tagName
            );
            const freshQuality = String(freshTag?.quality || 'DISCONNECTED').toUpperCase();
            if (!freshTag || freshQuality !== 'GOOD') {
              readbackQualityError = `Readback tag quality is not GOOD (${freshQuality}).`;
              readbackValue = null;
            } else {
              readbackValue = freshTag.value !== undefined ? freshTag.value : null;
            }
          }

          let stepStatus = 'VERIFIED';
          let errorMessage = '';

          if (writeRes && typeof writeRes === 'object' && writeRes.verified === false) {
            stepStatus = 'MISMATCH';
            errorMessage = String(writeRes.readbackError || 'Driver readback verification failed.');
            failedSteps++;
            if (template.stopOnError) abortedOnError = true;
          } else if (template.verifyReadback) {
            if (isWriteOnly && readbackValue === null && (!writeRes || writeRes.ok !== false)) {
              stepStatus = 'VERIFIED';
              errorMessage = 'Write-only tag: write acknowledged by driver (readback not available).';
              verifiedSteps++;
            } else if (readbackQualityError) {
              stepStatus = 'MISMATCH';
              errorMessage = readbackQualityError;
              failedSteps++;
              if (template.stopOnError) abortedOnError = true;
            } else {
              const vr = verifyReadbackValue({
                targetValue,
                actualValue: readbackValue,
                dataType: param.dataType,
                tolerance: param.tolerance,
              });
              if (!vr.verified) {
                stepStatus = 'MISMATCH';
                errorMessage = `Readback mismatch for "${param.tagName}": expected ${JSON.stringify(targetValue)}, read ${JSON.stringify(readbackValue)} (tolerance=${param.tolerance}).`;
                failedSteps++;
                if (template.stopOnError) abortedOnError = true;
              } else {
                verifiedSteps++;
              }
            }
          } else {
            verifiedSteps++;
          }

          steps.push({
            id: randomUUID(),
            stepOrder: i,
            paramKey: param.paramKey,
            tagName: param.tagName,
            targetValue,
            previousValue,
            writtenValue: targetValue,
            readbackValue,
            tolerance: param.tolerance ?? 0,
            status: stepStatus,
            errorMessage,
            executedAt: new Date().toISOString(),
          });
        } catch (err) {
          failedSteps++;
          if (template.stopOnError) abortedOnError = true;
          steps.push({
            id: randomUUID(),
            stepOrder: i,
            paramKey: param.paramKey,
            tagName: param.tagName,
            targetValue,
            previousValue,
            writtenValue: null,
            readbackValue: null,
            tolerance: param.tolerance ?? 0,
            status: 'FAILED',
            errorMessage: String(err?.message || err || 'PLC tag write failed.'),
            executedAt: new Date().toISOString(),
          });
        }
      }

      const totalSteps = template.parameters.length;
      let finalStatus =
        failedSteps === 0 && verifiedSteps === totalSteps
          ? 'VERIFIED'
          : verifiedSteps > 0
            ? 'PARTIAL'
            : 'FAILED';

      let finalBlockedReason = abortedByInterlock ? midDownloadBlockedReason : '';

      // WinCC-style PLC Coordination / Handshake after all parameter writes verify
      let handshakeOutcome = null;
      if (finalStatus === 'VERIFIED' && !abortedByInterlock) {
        const enrichedRecForHs = enrichRecipeMeta(pid, recipe);
        handshakeOutcome = await plcHandshakeUseCase.executePlcHandshake({
          projectId: pid,
          template,
          recipe: enrichedRecForHs,
          dataRecordNumber: payload.dataRecordNumber ?? enrichedRecForHs?.recordNumber ?? recipe.version,
          actor,
          ctx,
        });
        if (handshakeOutcome?.enabled) {
          interlockSnapshot.handshake = handshakeOutcome;
          if (!handshakeOutcome.ok) {
            finalStatus = 'PARTIAL';
            finalBlockedReason = `[PLC_HANDSHAKE_${handshakeOutcome.state || 'FAILED'}] ${handshakeOutcome.reason || 'PLC handshake did not acknowledge.'}`;
          }
        }
      }

      const finishedMs = Date.now();
      const finishedAt = new Date(finishedMs).toISOString();
      const markActive = finalStatus === 'VERIFIED' && !abortedByInterlock;

      const execution = repository.recordExecution(
        {
          id: randomUUID(),
          projectId: pid,
          templateId: template.id,
          templateName: template.name,
          recipeId: recipe.id,
          recipeName: recipe.name,
          recipeVersion: recipe.version,
          direction: 'DOWNLOAD',
          batchCode,
          status: finalStatus,
          actor,
          role,
          totalSteps,
          verifiedSteps,
          failedSteps,
          blockedReason: finalBlockedReason,
          interlockSnapshot,
          startedAt,
          finishedAt,
          durationMs: Math.max(0, finishedMs - startedMs),
        },
        steps,
        { markActive }
      );

      emitAudit(pid, {
        category: 'WRITE',
        action: 'RECIPE_DOWNLOAD',
        severity: finalStatus === 'VERIFIED' ? 'INFO' : 'ERROR',
        actor,
        target: recipe.name,
        detail: `Recipe "${recipe.name}" v${recipe.version} download ${finalStatus} (${verifiedSteps}/${totalSteps} verified)${batchCode ? ` [Batch: ${batchCode}]` : ''}${handshakeOutcome?.enabled ? ` [Handshake: ${handshakeOutcome.state}]` : ''}`,
        metadata: {
          executionId: execution.id,
          templateId: template.id,
          recipeId: recipe.id,
          version: recipe.version,
          batchCode,
          status: finalStatus,
          verifiedSteps,
          failedSteps,
          totalSteps,
          activeUpdated: markActive,
          ...(scalingSummary ? { scaling: scalingSummary } : {}),
          ...(handshakeOutcome?.enabled ? { handshake: handshakeOutcome } : {}),
        },
      });

      return {
        ok: true,
        execution,
        activeUpdated: markActive,
        ...(handshakeOutcome?.enabled ? { handshake: handshakeOutcome } : {}),
      };
    } finally {
      releaseLock();
    }
  }

  async function uploadFromPlc(templateId, payload = {}, auth = {}) {
    const { actor, role } = requirePermission(auth, 'upload');
    guardPayloadInput(payload);
    const pid = requireProjectId(payload.projectId);
    const tid = String(templateId || '').trim();

    const template = repository.getTemplate(pid, tid);
    if (!template) {
      throw createHttpError(404, `Recipe template "${tid}" not found.`, { code: 'TEMPLATE_NOT_FOUND' });
    }

    assertNotDownloading(pid, tid, 'upload from PLC');

    const startedMs = Date.now();
    const startedAt = new Date(startedMs).toISOString();
    const ctx = await collectTagsContext(pid);

    assertNotDownloading(pid, tid, 'upload from PLC');
    assertTemplateTagsEntitledAndWritable(ctx, template);

    for (let i = 0; i < template.parameters.length; i++) {
      const live = ctx.allTagMap.get(template.parameters[i].tagName);
      if (live?.deviceId) {
        assertDeviceAccess(auth, live.deviceId);
      }
    }

    const capturedValues = [];
    const writeOnlyTags = [];
    const badQualityTags = [];
    const boundErrors = [];

    for (let i = 0; i < template.parameters.length; i++) {
      const param = template.parameters[i];
      const live = ctx.allTagMap.get(param.tagName) || null;

      if (live && String(live.access || '').toLowerCase() === 'write') {
        writeOnlyTags.push({
          paramKey: param.paramKey,
          tagName: param.tagName,
          access: live.access,
        });
        continue;
      }

      const quality = String(live?.quality || 'DISCONNECTED').toUpperCase();
      const devState = String(live?.deviceState || 'disconnected').toLowerCase();

      if (!live || devState !== 'connected' || quality !== 'GOOD') {
        badQualityTags.push({
          paramKey: param.paramKey,
          tagName: param.tagName,
          quality,
          deviceState: devState,
        });
        continue;
      }

      const coerced = coerceParameterValue(live.value, param.dataType);
      if (!coerced.ok) {
        boundErrors.push(`Tag "${param.tagName}" (${param.paramKey}): ${coerced.error}`);
        continue;
      }

      capturedValues.push({
        paramKey: param.paramKey,
        tagName: param.tagName,
        value: coerced.value,
      });
    }

    if (writeOnlyTags.length > 0) {
      throw createHttpError(
        409,
        `Cannot upload recipe from PLC: ${writeOnlyTags.length} tag(s) are write-only (${writeOnlyTags.map((t) => t.tagName).join(', ')}).`,
        { code: 'WRITE_ONLY_TAG_CANNOT_UPLOAD', tags: writeOnlyTags }
      );
    }

    if (badQualityTags.length > 0) {
      throw createHttpError(
        409,
        `Cannot upload recipe from PLC: ${badQualityTags.length} tag(s) do not have GOOD live quality (${badQualityTags.map((b) => `${b.tagName}:${b.quality}`).join(', ')}).`,
        { code: 'PLC_TAG_BAD_QUALITY', tags: badQualityTags }
      );
    }

    if (boundErrors.length > 0) {
      throw createHttpError(400, boundErrors.join(' '), {
        code: 'UPLOADED_VALUE_INVALID',
        errors: boundErrors,
      });
    }

    const defaultName = `${template.name} PLC Upload ${startedAt.slice(0, 19).replace('T', ' ')}`;
    const recipeName = String(payload.name || '').trim() || defaultName;
    const recipeCode = String(payload.code || '').trim();
    const recipeDescription =
      String(payload.description || '').trim() || `Uploaded from live PLC tags on ${startedAt}.`;
    const recipeNotes = String(payload.notes || '').trim();
    const batchCode = String(payload.batchCode || '').trim().slice(0, 64);

    const validation = validateRecipePayload(
      {
        name: recipeName,
        code: recipeCode,
        description: recipeDescription,
        notes: recipeNotes,
        values: capturedValues,
      },
      template,
      { writableTagMap: ctx.writableTagMap, useDefaults: false }
    );
    if (!validation.ok) {
      throw createHttpError(400, `Uploaded PLC values failed recipe bounds validation: ${validation.errors.join(' ')}`, {
        code: 'UPLOADED_VALUE_OUT_OF_BOUNDS',
        errors: validation.errors,
      });
    }

    const norm = validation.normalized;
    const finishedMs = Date.now();
    const finishedAt = new Date(finishedMs).toISOString();
    const recipeId = randomUUID();
    const executionId = randomUUID();

    const uploadSteps = norm.values.map((v, idx) => {
      const param = template.parameters[idx];
      return {
        id: randomUUID(),
        stepOrder: idx,
        paramKey: v.paramKey,
        tagName: v.tagName,
        targetValue: v.value,
        previousValue: v.value,
        writtenValue: null,
        readbackValue: v.value,
        tolerance: param?.tolerance ?? 0,
        status: 'VERIFIED',
        errorMessage: '',
        executedAt: finishedAt,
      };
    });

    let createdRecipe;
    let execution;
    try {
      const persisted = repository.createRecipeWithExecution(
        {
          id: recipeId,
          projectId: pid,
          templateId: template.id,
          name: norm.name,
          code: norm.code,
          autoVersion: true,
          status: 'DRAFT',
          description: norm.description,
          notes: norm.notes,
          parentRecipeId: null,
          createdBy: actor,
          updatedBy: actor,
          approvedBy: null,
          approvedAt: null,
          createdAt: finishedAt,
          updatedAt: finishedAt,
          values: norm.values,
        },
        {
          id: executionId,
          projectId: pid,
          templateId: template.id,
          templateName: template.name,
          direction: 'UPLOAD',
          batchCode,
          status: 'VERIFIED',
          actor,
          role,
          totalSteps: uploadSteps.length,
          verifiedSteps: uploadSteps.length,
          failedSteps: 0,
          blockedReason: '',
          interlockSnapshot: null,
          startedAt,
          finishedAt,
          durationMs: Math.max(0, finishedMs - startedMs),
        },
        uploadSteps
      );
      createdRecipe = enrichRecipeMeta(pid, persisted.recipe);
      execution = persisted.execution;
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        throw createHttpError(409, `Recipe "${norm.name}" version conflict.`, { code: 'RECIPE_VERSION_CONFLICT' });
      }
      throw err;
    }

    emitAudit(pid, {
      category: 'CONFIG',
      action: 'RECIPE_UPLOAD',
      severity: 'INFO',
      actor,
      target: createdRecipe.name,
      detail: `Uploaded ${uploadSteps.length} live PLC tag(s) into DRAFT recipe "${createdRecipe.name}" v${createdRecipe.version}`,
      metadata: {
        templateId: template.id,
        recipeId: createdRecipe.id,
        executionId: execution.id,
        version: createdRecipe.version,
        role,
      },
    });

    return {
      ok: true,
      recipe: createdRecipe,
      execution,
    };
  }

  // --- Executions & Reports ---

  function queryExecutions(params = {}, auth = {}) {
    requirePermission(auth, 'read');
    const pid = requireProjectId(params.projectId);
    const page = Number.isInteger(Number(params.page)) && Number(params.page) >= 1 ? Number(params.page) : 1;
    const limit =
      Number.isInteger(Number(params.limit)) && Number(params.limit) >= 1
        ? Math.min(500, Number(params.limit))
        : 50;
    const offset =
      Number.isInteger(Number(params.offset)) && Number(params.offset) >= 0
        ? Number(params.offset)
        : (page - 1) * limit;

    const result = repository.queryExecutions({
      projectId: pid,
      templateId: params.templateId || '',
      recipeId: params.recipeId || '',
      status: params.status || '',
      direction: params.direction || '',
      page,
      limit,
      offset,
    });

    return {
      ok: true,
      projectId: pid,
      ...result,
    };
  }

  function getExecution(projectId, executionId, auth = {}) {
    requirePermission(auth, 'read');
    const pid = requireProjectId(projectId);
    const eid = String(executionId || '').trim();
    const execution = repository.getExecution(pid, eid);
    if (!execution) {
      throw createHttpError(404, `Execution "${eid}" not found.`, { code: 'EXECUTION_NOT_FOUND' });
    }
    return { ok: true, execution };
  }

  function exportExecutionsCsv(params = {}, auth = {}) {
    requirePermission(auth, 'read');
    const pid = requireProjectId(params.projectId);
    const { items, total, truncated } = repository.listExecutionsForExport({
      projectId: pid,
      templateId: params.templateId || '',
      recipeId: params.recipeId || '',
      status: params.status || '',
      direction: params.direction || '',
    });
    const csv = formatExecutionsCsv(items);
    return { csv, total, count: items.length, truncated };
  }

  async function exportExecutionsHtml(params = {}, auth = {}) {
    requirePermission(auth, 'read');
    const pid = requireProjectId(params.projectId);
    const { items, total, truncated } = repository.listExecutionsForExport({
      projectId: pid,
      templateId: params.templateId || '',
      recipeId: params.recipeId || '',
      status: params.status || '',
      direction: params.direction || '',
    });
    const projectName = await getProjectNameSafe(pid);
    const html = formatExecutionsHtml(items, {
      projectId: pid,
      projectName,
      generatedAt: new Date().toISOString(),
      total,
      truncated,
    });
    return { html, total, count: items.length, truncated };
  }

  // Wire Clean-Layer Application Use-Cases via explicit injected helpers & ports
  const useCaseHelpers = {
    createError: createHttpError,
    randomId: randomUUID,
    runInTx: (fn) => runtimeDb.runInTx(fn),
    requirePermission,
    requireProjectId,
    guardPayloadInput,
    collectTagsContext,
    assertNotDownloading,
    assertTemplateTagsEntitledAndWritable,
    assertDeviceAccess,
    acquireDownloadLock,
  };

  const scalingUseCase = createScalingUseCase({
    repository,
    ports,
    helpers: useCaseHelpers,
  });

  const compareRecipesUseCase = createCompareRecipesUseCase({
    repository,
    helpers: useCaseHelpers,
  });

  const bulkCsvUseCase = createBulkCsvUseCase({
    repository,
    ports,
    helpers: useCaseHelpers,
  });

  const plcHandshakeUseCase = createPlcHandshakeUseCase({
    repository,
    handshakeRepo,
    ports,
    helpers: useCaseHelpers,
  });

  const rollbackExecutionUseCase = createRollbackExecutionUseCase({
    repository,
    ports,
    helpers: useCaseHelpers,
  });

  const internalTagUseCase = createInternalTagUseCase({
    repository,
    internalTagRepo,
    ports,
    helpers: useCaseHelpers,
  });

  const serviceApi = {
    resolveProjectId,
    getTagsContext,
    getSummary,
    listTemplates,
    getTemplate,
    createTemplate,
    updateTemplate,
    deleteTemplate,
    listRecipes,
    getRecipe,
    createRecipe,
    updateRecipe,
    cloneRecipe,
    approveRecipe,
    archiveRecipe,
    deleteRecipe,
    exportRecipeJson,
    importRecipeJson,
    previewDownload,
    downloadRecipe,
    uploadFromPlc,
    queryExecutions,
    getExecution,
    exportExecutionsCsv,
    exportExecutionsHtml,
    // WinCC Professional + Clean-Layer extension use-cases
    previewScale: scalingUseCase.previewScale,
    saveScaledRecipe: scalingUseCase.saveScaledRecipe,
    compareRecipes: compareRecipesUseCase.compareRecipes,
    exportTemplateRecordsCsv: bulkCsvUseCase.exportTemplateRecordsCsv,
    importTemplateRecordsCsv: bulkCsvUseCase.importTemplateRecordsCsv,
    getHandshakeConfig: plcHandshakeUseCase.getHandshakeConfig,
    saveHandshakeConfig: plcHandshakeUseCase.saveHandshakeConfig,
    rollbackExecution: rollbackExecutionUseCase.rollbackExecution,
    listInternalTags: internalTagUseCase.listInternalTags,
    createInternalTag: internalTagUseCase.createInternalTag,
    updateInternalTag: internalTagUseCase.updateInternalTag,
    writeInternalTagValue: internalTagUseCase.writeInternalTagValue,
    deleteInternalTag: internalTagUseCase.deleteInternalTag,
  };

  const handleHttp = createRecipesHttpHandler(serviceApi);

  return {
    id: MANIFEST.id,
    manifest: MANIFEST,
    mode,
    start: async () => {},
    stop: async () => {
      activeDownloads.clear();
    },
    handleHttp,
    ...serviceApi,
  };
}
