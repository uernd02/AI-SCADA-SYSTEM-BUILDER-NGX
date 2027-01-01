// Application service layer for MERGE AI SCADA Event Log module.
// Automatically subscribes to tagBus 'audit' and 'frame' events to maintain an immutable
// SQLite operational audit trail. ZERO cross-module imports. ZERO dummy/hardcoded data.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_TIMEZONE,
  buildEventReportCsv,
  buildEventReportHtml,
  detectDeviceTransitions,
  normalizeCategory,
  normalizeEvent,
  normalizeSeverity,
  normalizeTimezone,
  parseTimestampParam,
  sanitizeFilenameSegment,
} from './domain.mjs';
import { createEventLogRepository } from './repository.mjs';
import { createEventLogHttpHandler } from './http.mjs';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const MANIFEST = JSON.parse(readFileSync(path.join(MODULE_DIR, 'manifest.json'), 'utf8'));

/**
 * Create the Event Log feature module instance.
 *
 * @param {{
 *   runtimeDb: any,
 *   tagBus: any,
 *   featureProjectStore?: any,
 *   entitlements?: any,
 *   getProjectComm?: ((projectId: string) => any) | null,
 *   getProjectMeta?: ((projectId: string) => any) | null,
 *   mode?: string,
 *   runtimeProjectId?: string | null,
 * }} deps
 */
export function createModule({
  runtimeDb,
  tagBus,
  featureProjectStore = null,
  entitlements = null,
  getProjectComm = null,
  getProjectMeta = null,
  mode = 'builder',
  runtimeProjectId = null,
} = {}) {
  const repo = createEventLogRepository({ runtimeDb });

  /** @type {Map<string, Map<string, { state: string, error: string, name: string }>>} */
  const deviceStateByProject = new Map();
  /** @type {Map<string, { features: Record<string, any> | null, enabledTags: string[], grantType: string | null, tsMs: number }>} */
  const recentEntitlementUpdates = new Map();
  let subscribed = false;

  function dedupeCleanStrings(list) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const out = [];
    for (const item of list) {
      if (typeof item !== 'string') continue;
      const trimmed = item.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      out.push(trimmed);
    }
    return out;
  }

  function extractEnabledTagsFromFeatures(featuresMap) {
    if (!featuresMap || typeof featuresMap !== 'object' || Array.isArray(featuresMap)) return [];
    const tags = [];
    for (const spec of Object.values(featuresMap)) {
      if (Array.isArray(spec)) {
        tags.push(...spec);
      } else if (spec && typeof spec === 'object' && Array.isArray(spec.enable)) {
        tags.push(...spec.enable);
      }
    }
    return dedupeCleanStrings(tags);
  }

  function onEntitlementUpdated(payload) {
    try {
      const pid = String(payload?.projectId || runtimeProjectId || '').trim();
      const grantId = String(payload?.grantId || '').trim();
      if (!pid || !grantId) return;
      const nowMs = Date.now();
      if (recentEntitlementUpdates.size > 128) {
        for (const [key, val] of recentEntitlementUpdates.entries()) {
          if ((nowMs - val.tsMs) > 60000) recentEntitlementUpdates.delete(key);
        }
      }
      recentEntitlementUpdates.set(`${pid}:${grantId}`, {
        features: payload?.features && typeof payload.features === 'object' && !Array.isArray(payload.features)
          ? payload.features
          : null,
        enabledTags: dedupeCleanStrings(payload?.enabledTags || []),
        grantType: payload?.grantType ? String(payload.grantType) : null,
        tsMs: nowMs,
      });
    } catch {
      // Never disrupt entitlement-updated emitters.
    }
  }

  function lookupEntitlementGrant(projectId, grantId) {
    if (!grantId || !entitlements || typeof entitlements.getProjectEntitlementStatus !== 'function') {
      return null;
    }
    try {
      const status = entitlements.getProjectEntitlementStatus(projectId);
      if (Array.isArray(status?.grants)) {
        return status.grants.find((g) => g && g.grantId === grantId) || null;
      }
    } catch {
      // Ignore entitlement status lookup errors during audit logging.
    }
    return null;
  }

  async function resolveProjectName(projectId) {
    if (typeof getProjectMeta === 'function') {
      try {
        const meta = await getProjectMeta(projectId);
        if (meta && typeof meta === 'object') {
          const name = meta.name || meta.title || meta.projectName;
          if (typeof name === 'string' && name.trim()) return name.trim();
        }
      } catch {
        // Fallback to projectId.
      }
    }
    return String(projectId);
  }

  function onAuditEvent(raw) {
    try {
      const pid = String(raw?.projectId || runtimeProjectId || '').trim();
      if (!pid) return;

      const rawAction = String(raw?.action || 'AUDIT_EVENT').trim();
      const actionUpper = rawAction.toUpperCase();
      const rawCatUpper = String(raw?.category || '').trim().toUpperCase();
      const rawSource = String(raw?.source || '').trim().toLowerCase();
      const isEntitlementAudit =
        actionUpper === 'ENTITLEMENT_BASE_SAVED' ||
        actionUpper === 'ENTITLEMENT_UNLOCK' ||
        actionUpper.startsWith('ENTITLEMENT_') ||
        rawCatUpper === 'ENTITLEMENT' ||
        rawSource === 'entitlement-store';

      const parsedTs = parseTimestampParam(raw?.tsMs ?? raw?.timestamp);
      const resolvedTsMs = parsedTs !== null ? parsedTs : Date.now();
      const resolvedActor = raw?.actor || raw?.source || 'system';
      const rawMeta = raw?.metadata && typeof raw.metadata === 'object' && !Array.isArray(raw.metadata)
        ? { ...raw.metadata }
        : (raw?.metadata ?? null);

      let category = raw?.category || 'SYSTEM';
      let target = raw?.target ?? null;
      let detail = raw?.detail ?? null;
      let metadata = rawMeta;

      if (isEntitlementAudit) {
        category = 'ENTITLEMENT';
        const metaObj = rawMeta && typeof rawMeta === 'object' && !Array.isArray(rawMeta) ? rawMeta : {};
        const grantId = String(metaObj.grantId || raw?.target || '').trim() || null;
        const cacheKey = grantId ? `${pid}:${grantId}` : '';
        const cachedCtx = cacheKey ? recentEntitlementUpdates.get(cacheKey) || null : null;
        if (cacheKey && cachedCtx) {
          recentEntitlementUpdates.delete(cacheKey);
        }

        const grantFallback = (!metaObj.features && !cachedCtx?.features && grantId)
          ? lookupEntitlementGrant(pid, grantId)
          : null;

        const featuresMap =
          (metaObj.features && typeof metaObj.features === 'object' && !Array.isArray(metaObj.features) ? metaObj.features : null) ||
          cachedCtx?.features ||
          (grantFallback?.features && typeof grantFallback.features === 'object' && !Array.isArray(grantFallback.features) ? grantFallback.features : null);

        const targetFeatures = dedupeCleanStrings(
          Array.isArray(metaObj.targetFeatures) && metaObj.targetFeatures.length > 0
            ? metaObj.targetFeatures
            : (featuresMap ? Object.keys(featuresMap) : [])
        );

        const newlyEnabledTags = dedupeCleanStrings(
          Array.isArray(metaObj.newlyEnabledTags)
            ? metaObj.newlyEnabledTags
            : (cachedCtx?.enabledTags || [])
        );

        const unlockedTags = dedupeCleanStrings([
          ...(Array.isArray(metaObj.unlockedTags) ? metaObj.unlockedTags : []),
          ...newlyEnabledTags,
          ...extractEnabledTagsFromFeatures(featuresMap),
        ]);

        const grantType =
          metaObj.grantType ||
          cachedCtx?.grantType ||
          grantFallback?.grantType ||
          (actionUpper === 'ENTITLEMENT_BASE_SAVED' ? 'base' : (actionUpper === 'ENTITLEMENT_UNLOCK' ? 'unlock' : null));

        target = grantId || target;

        const baseDetail = typeof detail === 'string' && detail.trim()
          ? detail.trim()
          : (grantId ? `Applied entitlement grant ${grantId}` : rawAction);
        const detailExtras = [];
        if (targetFeatures.length > 0 && !baseDetail.includes('Features:')) {
          detailExtras.push(`Features: ${targetFeatures.join(', ')}`);
        }
        if (unlockedTags.length > 0 && !baseDetail.includes('Tags:')) {
          detailExtras.push(`Tags: ${unlockedTags.join(', ')}`);
        }
        detail = detailExtras.length > 0 ? `${baseDetail} — ${detailExtras.join(' | ')}` : baseDetail;

        metadata = {
          ...metaObj,
          grantId,
          grantType,
          actor: String(resolvedActor),
          targetFeatures,
          ...(featuresMap ? { features: featuresMap } : {}),
          unlockedTags,
          newlyEnabledTags,
          timestamp: new Date(resolvedTsMs).toISOString(),
        };
      }

      const normalized = normalizeEvent({
        projectId: pid,
        category,
        severity: raw?.severity || 'info',
        action: rawAction || 'AUDIT_EVENT',
        target,
        actor: resolvedActor,
        detail,
        metadata,
        tsMs: resolvedTsMs,
      });
      repo.appendEvent(normalized);
    } catch {
      // Never allow event-log persistence issues to break tagBus emitters.
    }
  }

  function onFrameEvent(payload) {
    try {
      const frame = payload?.frame || payload;
      const pid = String(payload?.projectId || frame?.projectId || '').trim();
      if (!pid || !frame) return;

      const prevMap = deviceStateByProject.get(pid);
      const { nextStates, events } = detectDeviceTransitions(prevMap, {
        ...frame,
        projectId: pid,
      });
      deviceStateByProject.set(pid, nextStates);

      for (const ev of events) {
        repo.appendEvent(ev);
      }
    } catch {
      // Never allow frame observer errors to disrupt telemetry polling.
    }
  }

  function start() {
    if (subscribed || !tagBus) return;
    subscribed = true;
    tagBus.on?.('entitlement-updated', onEntitlementUpdated);
    tagBus.on?.('audit', onAuditEvent);
    tagBus.on?.('frame', onFrameEvent);
  }

  function stop() {
    if (subscribed && tagBus) {
      tagBus.off?.('entitlement-updated', onEntitlementUpdated);
      tagBus.off?.('audit', onAuditEvent);
      tagBus.off?.('frame', onFrameEvent);
    }
    subscribed = false;
    deviceStateByProject.clear();
    recentEntitlementUpdates.clear();
  }

  function listEvents({
    projectId,
    category = null,
    severity = null,
    q = null,
    fromMs = null,
    toMs = null,
    page = 1,
    limit = 50,
    offset = 0,
  }) {
    const pid = String(projectId || '').trim();
    if (!pid) {
      throw Object.assign(new Error('projectId is required.'), { status: 400 });
    }
    const cleanCategory = category && String(category).trim() && String(category).trim().toUpperCase() !== 'ALL'
      ? normalizeCategory(category)
      : null;
    const cleanSeverity = severity && String(severity).trim() && String(severity).trim().toLowerCase() !== 'all'
      ? normalizeSeverity(severity)
      : null;
    const parsedFrom = parseTimestampParam(fromMs);
    const parsedTo = parseTimestampParam(toMs);

    return repo.queryEvents({
      projectId: pid,
      category: cleanCategory,
      severity: cleanSeverity,
      q: typeof q === 'string' ? q.trim() : '',
      fromMs: parsedFrom,
      toMs: parsedTo,
      page,
      limit,
      offset,
    });
  }

  function getSummary(projectId) {
    const pid = String(projectId || '').trim();
    if (!pid) {
      throw Object.assign(new Error('projectId is required.'), { status: 400 });
    }
    return repo.getSummary(pid);
  }

  function appendManualEvent({
    projectId,
    category = 'SYSTEM',
    severity = 'info',
    action = 'OPERATOR_SHIFT_NOTE',
    target = null,
    actor = 'operator',
    detail = '',
    metadata = null,
    tsMs = null,
  } = {}) {
    const pid = String(projectId || '').trim();
    if (!pid) {
      throw Object.assign(new Error('projectId is required.'), { status: 400 });
    }
    const cleanDetail = typeof detail === 'string' ? detail.trim() : '';
    const cleanAction = typeof action === 'string' && action.trim() ? action.trim() : 'OPERATOR_SHIFT_NOTE';
    if (!cleanDetail && cleanAction === 'OPERATOR_SHIFT_NOTE') {
      throw Object.assign(new Error('Shift note detail is required.'), { status: 400 });
    }

    const normalized = normalizeEvent({
      projectId: pid,
      category,
      severity,
      action: cleanAction,
      target,
      actor: actor && String(actor).trim() ? String(actor).trim() : 'operator',
      detail: cleanDetail || cleanAction,
      metadata: metadata && typeof metadata === 'object' ? { ...metadata, manualEntry: true } : { manualEntry: true },
      tsMs: tsMs ?? Date.now(),
    });

    return repo.appendEvent(normalized);
  }

  async function exportEventReport({
    projectId,
    format = 'csv',
    category = null,
    severity = null,
    q = null,
    fromMs = null,
    toMs = null,
    timezone = DEFAULT_TIMEZONE,
  } = {}) {
    const pid = String(projectId || '').trim();
    if (!pid) {
      throw Object.assign(new Error('projectId is required.'), { status: 400 });
    }

    const fmt = String(format || 'csv').trim().toLowerCase();
    const resolvedFmt = ['csv', 'html', 'json'].includes(fmt) ? fmt : 'csv';
    const tz = normalizeTimezone(timezone);
    const cleanCategory = category && String(category).trim() && String(category).trim().toUpperCase() !== 'ALL'
      ? normalizeCategory(category)
      : null;
    const cleanSeverity = severity && String(severity).trim() && String(severity).trim().toLowerCase() !== 'all'
      ? normalizeSeverity(severity)
      : null;
    const parsedFrom = parseTimestampParam(fromMs);
    const parsedTo = parseTimestampParam(toMs);
    const cleanQ = typeof q === 'string' ? q.trim() : '';

    const events = repo.queryAllMatchingEvents({
      projectId: pid,
      category: cleanCategory,
      severity: cleanSeverity,
      q: cleanQ,
      fromMs: parsedFrom,
      toMs: parsedTo,
    });
    const projectName = await resolveProjectName(pid);
    const generatedAtMs = Date.now();

    const model = {
      projectId: pid,
      projectName,
      timezone: tz,
      generatedAtMs,
      filters: {
        category: cleanCategory,
        severity: cleanSeverity,
        q: cleanQ,
        fromMs: parsedFrom,
        toMs: parsedTo,
      },
      events,
    };

    const stamp = new Date(generatedAtMs).toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const baseName = `${sanitizeFilenameSegment(projectName)}_event_log_${stamp}`;

    if (resolvedFmt === 'html') {
      return {
        format: 'html',
        filename: `${baseName}.html`,
        contentType: 'text/html; charset=utf-8',
        body: buildEventReportHtml(model),
      };
    }

    if (resolvedFmt === 'json') {
      return {
        format: 'json',
        filename: `${baseName}.json`,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(model, null, 2),
      };
    }

    return {
      format: 'csv',
      filename: `${baseName}.csv`,
      contentType: 'text/csv; charset=utf-8',
      body: buildEventReportCsv(model),
    };
  }

  const serviceApi = {
    listEvents,
    getSummary,
    appendManualEvent,
    exportEventReport,
  };

  const handleHttp = createEventLogHttpHandler({
    service: serviceApi,
    runtimeProjectId,
  });

  return {
    id: MANIFEST.id,
    manifest: MANIFEST,
    mode,
    start,
    stop,
    handleHttp,
    ...serviceApi,
  };
}
