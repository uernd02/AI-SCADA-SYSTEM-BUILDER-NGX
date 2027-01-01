// Application service layer for ISA-18.2 Alarms module.
// Subscribes to tagBus 'frame' events, evaluates enabled rules against real GOOD tags only,
// manages audited Ack/Shelve/Unshelve, and syncs Feature Builder alarm configs cleanly.
// ZERO cross-module imports. ZERO dummy/hardcoded devices or tags.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ALARM_STATES,
  formatThresholdText,
  stepAlarmStateMachine,
  validateAlarmRuleInput,
} from './domain.mjs';
import {
  REPORT_FORMATS,
  generateAutoReportTitle,
  normalizeHistoryFilterInput,
  sanitizeExportFilename,
  sanitizeReportTitle,
} from './reportDomain.js';
import {
  buildAlarmReportCsv,
  buildAlarmReportPdf,
  buildAlarmReportXlsx,
} from './reportExporter.mjs';
import {
  inferDefaultAlarmType,
  normalizeAlarmType,
  resolveAlarmClassMeta,
  resolveRuleTaxonomyInput,
} from './domain/alarmTaxonomyDomain.mjs';
import { createAlarmTaxonomyRepository } from './infrastructure/alarmTaxonomyRepository.mjs';
import { createAlarmClassUseCase } from './application/alarmClassUseCase.mjs';
import { normalizeReportColumnsInput } from './domain/reportColumnsDomain.mjs';
import { createReportTemplateRepository } from './infrastructure/reportTemplateRepository.mjs';
import { createReportTemplateUseCase } from './application/reportTemplateUseCase.mjs';
import { createAlarmsRepository } from './repository.mjs';
import { createAlarmsHttpHandler } from './http.mjs';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const MANIFEST = Object.freeze(
  JSON.parse(readFileSync(path.join(MODULE_DIR, 'manifest.json'), 'utf8'))
);

const MAX_SUBSCRIBERS_PER_PROJECT = 200;

function normalizeCommObject(comm) {
  if (!comm || typeof comm !== 'object') return { devices: [], mappings: [] };
  const inner = comm.config && typeof comm.config === 'object' ? comm.config : comm;
  return {
    devices: Array.isArray(inner.devices) ? inner.devices : [],
    mappings: Array.isArray(inner.mappings) ? inner.mappings : [],
  };
}

/**
 * Create the ISA-18.2 Alarms feature module instance.
 */
export function createModule({
  runtimeDb,
  tagBus,
  featureProjectStore = null,
  getProjectComm = null,
  getProjectMeta = null,
  mode = 'builder',
  runtimeProjectId = null,
  entitlements = null,
  pgBridge = null,
  isLeaderForProject = null,
  isDeviceOwnedForProject = null,
  getRedundancyPolicy = null,
} = {}) {
  const repo = createAlarmsRepository(runtimeDb);
  const taxonomyRepo = createAlarmTaxonomyRepository(runtimeDb);
  const reportTemplateRepo = createReportTemplateRepository(runtimeDb);
  const FEATURE_ID = 'alarms';

  const reportTemplateUseCase = createReportTemplateUseCase({
    reportTemplateRepo,
    assertMutationAllowed: (pid) => assertAlarmMutationAllowed(pid),
    emitChange: (pid, payload) => emitAlarmChange(pid, payload),
    emitAudit: (pid, payload) => {
      tagBus?.emitEvent?.(pid, {
        ...payload,
        source: MANIFEST.id,
      });
    },
  });

  const alarmClassUseCase = createAlarmClassUseCase({
    taxonomyRepo,
    assertMutationAllowed: (pid) => assertAlarmMutationAllowed(pid),
    emitChange: (pid, payload) => emitAlarmChange(pid, payload),
    emitAudit: (pid, payload) => {
      tagBus?.emitEvent?.(pid, {
        ...payload,
        source: MANIFEST.id,
      });
    },
  });

  function getAvailableClasses(pid) {
    return alarmClassUseCase.listClasses(pid).items;
  }

  function resolveRuleTaxonomyMeta(rule, ruleMetaMap, classes, tagTypeMap = null) {
    const rawMeta = ruleMetaMap?.get?.(rule.id) || null;
    const dataType = tagTypeMap?.get?.(rule.tagName) || '';
    const alarmType = rawMeta?.alarmType
      ? normalizeAlarmType(rawMeta.alarmType, { fallback: 'analog' })
      : inferDefaultAlarmType(dataType, rule.operator);
    const defaultClassId = (rule.severity === 'medium' || rule.severity === 'low') ? 'warning' : 'error';
    const classMeta = resolveAlarmClassMeta(rawMeta?.alarmClass || defaultClassId, classes, {
      fallbackId: defaultClassId,
      allowUnknown: true,
    });
    return {
      priority: rule.severity,
      alarmName: rule.name,
      alarmType,
      alarmClass: classMeta.id,
      alarmClassName: classMeta.name,
      alarmClassColor: classMeta.color,
    };
  }

  function enrichEventsWithTaxonomy(pid, events, classes = null) {
    if (!Array.isArray(events) || events.length === 0) return [];
    const availClasses = classes || getAvailableClasses(pid);
    const eventMetaMap = taxonomyRepo.getEventMetaMap(pid, events.map((ev) => ev.id));
    const missingRuleIds = [];
    for (const ev of events) {
      if (!eventMetaMap.has(ev.id) && ev.ruleId) {
        missingRuleIds.push(ev.ruleId);
      }
    }
    const ruleMetaMap = missingRuleIds.length > 0
      ? taxonomyRepo.getRuleMetaMap(pid, missingRuleIds)
      : new Map();

    return events.map((ev) => {
      const em = eventMetaMap.get(ev.id);
      if (em) {
        return {
          ...ev,
          priority: ev.severity,
          alarmName: ev.ruleName,
          alarmType: em.alarmType,
          alarmClass: em.alarmClass,
          alarmClassName: em.alarmClassName,
          alarmClassColor: em.alarmClassColor,
        };
      }
      const rm = ruleMetaMap.get(ev.ruleId);
      const fallbackType = rm?.alarmType
        ? normalizeAlarmType(rm.alarmType, { fallback: 'analog' })
        : 'analog';
      const defaultClassId = (ev.severity === 'medium' || ev.severity === 'low') ? 'warning' : 'error';
      const classMeta = resolveAlarmClassMeta(rm?.alarmClass || defaultClassId, availClasses, {
        fallbackId: defaultClassId,
        allowUnknown: true,
      });
      return {
        ...ev,
        priority: ev.severity,
        alarmName: ev.ruleName,
        alarmType: fallbackType,
        alarmClass: classMeta.id,
        alarmClassName: classMeta.name,
        alarmClassColor: classMeta.color,
      };
    });
  }

  function isDeviceOwned(projectId, deviceId) {
    if (deviceId && typeof isDeviceOwnedForProject === 'function') {
      return Boolean(isDeviceOwnedForProject(projectId, deviceId));
    }
    if (typeof isLeaderForProject === 'function') {
      return Boolean(isLeaderForProject(projectId));
    }
    return true;
  }

  function assertAlarmMutationAllowed(projectId) {
    const policy = typeof getRedundancyPolicy === 'function' ? getRedundancyPolicy() : null;
    if (policy && policy.isEnabled?.()) {
      const fence = typeof policy.assertWriteFence === 'function'
        ? policy.assertWriteFence({ projectId, deviceId: null, mappingId: 'alarms' })
        : null;
      if (fence && fence.ok === false) {
        const err = new Error(fence.error || 'Alarm mutation rejected: this node is not the active leader.');
        err.status = 409;
        err.code = 'REDUNDANCY_WRITE_FENCED';
        if (fence.ownerNodeId !== undefined) err.ownerNodeId = fence.ownerNodeId;
        if (fence.ownerBaseUrl !== undefined) err.ownerBaseUrl = fence.ownerBaseUrl;
        throw err;
      }
      if (typeof policy.isNodeLeader === 'function' && !policy.isNodeLeader()) {
        const owner = policy.getOwnerForDevice?.(projectId, '') || {};
        const err = new Error('Alarm mutation rejected: this node is not the active leader.');
        err.status = 409;
        err.code = 'REDUNDANCY_WRITE_FENCED';
        if (owner.ownerNodeId !== undefined) err.ownerNodeId = owner.ownerNodeId;
        if (owner.ownerBaseUrl !== undefined) err.ownerBaseUrl = owner.ownerBaseUrl;
        throw err;
      }
      return;
    }
    if (typeof isLeaderForProject === 'function' && !isLeaderForProject(projectId)) {
      const err = new Error('Alarm mutation rejected: this node is not the active leader.');
      err.status = 409;
      err.code = 'REDUNDANCY_WRITE_FENCED';
      err.ownerNodeId = null;
      err.ownerBaseUrl = null;
      throw err;
    }
  }

  function shouldForwardToPg(projectId) {
    if (!pgBridge) return false;
    const pid = String(projectId || '').trim();
    if (!pid) return false;
    if (pgBridge.rawProjectId && pid !== pgBridge.rawProjectId && pid !== pgBridge.pgProjectId) {
      return false;
    }
    return true;
  }

  function forwardAlarmTransitionToPg(projectId, payload) {
    if (!shouldForwardToPg(projectId) || typeof pgBridge?.syncAlarmEventToPg !== 'function') {
      return;
    }
    try {
      Promise.resolve(pgBridge.syncAlarmEventToPg(payload)).catch(() => {});
    } catch {
      // Never allow PG sync failures to disrupt SQLite HMI alarm evaluation.
    }
  }

  function forwardAlarmRulesToPg(projectId) {
    if (!shouldForwardToPg(projectId) || typeof pgBridge?.syncAlarmRulesToPg !== 'function') {
      return;
    }
    try {
      const allRules = repo.listRules(projectId, { limit: 10000 })?.items || [];
      Promise.resolve(pgBridge.syncAlarmRulesToPg({ rules: allRules })).catch(() => {});
    } catch {
      // Never allow PG rule sync failures to disrupt SQLite rule operations.
    }
  }

  function isEntitlementEnforced(projectId) {
    return Boolean(
      entitlements &&
      typeof entitlements.hasEntitlements === 'function' &&
      entitlements.hasEntitlements(projectId)
    );
  }

  function isAlarmTagEntitled(projectId, tagName) {
    if (!entitlements || typeof entitlements.isTagEnabled !== 'function') return true;
    return entitlements.isTagEnabled(projectId, FEATURE_ID, tagName) === true;
  }

  // Per-(projectId, ruleId) in-memory on-delay tracking: key `${projectId}\0${ruleId}` -> { pendingSinceMs }
  const pendingStateMap = new Map();
  // Tracks latest featureProjectStore configRevision synced per projectId
  const syncedRevisions = new Map();
  // Per-project real-time SSE subscriber hub: Map<projectId, Set<Function>>
  const alarmSubscribers = new Map();

  let frameListener = null;
  let auditListener = null;
  let entitlementListener = null;
  let shelveTimer = null;

  function subscribe(projectId, listener) {
    const pid = String(projectId || runtimeProjectId || '').trim();
    if (!pid || typeof listener !== 'function') {
      return () => {};
    }
    let listeners = alarmSubscribers.get(pid);
    if (!listeners) {
      listeners = new Set();
      alarmSubscribers.set(pid, listeners);
    }
    if (!listeners.has(listener) && listeners.size >= MAX_SUBSCRIBERS_PER_PROJECT) {
      throw Object.assign(
        new Error(`Maximum concurrent alarm event stream subscribers (${MAX_SUBSCRIBERS_PER_PROJECT}) reached for project "${pid}".`),
        { status: 503, code: 'TOO_MANY_SUBSCRIBERS' }
      );
    }
    listeners.add(listener);

    let active = true;
    return function unsubscribe() {
      if (!active) return;
      active = false;
      const current = alarmSubscribers.get(pid);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        alarmSubscribers.delete(pid);
      }
    };
  }

  function emitAlarmChange(projectId, payload = {}) {
    const pid = String(projectId || runtimeProjectId || '').trim();
    if (!pid) return;
    const listeners = alarmSubscribers.get(pid);
    if (!listeners || listeners.size === 0) return;

    const event = {
      projectId: pid,
      action: String(payload?.action || 'ALARM_CHANGED'),
      eventId: payload?.eventId ?? null,
      ruleId: payload?.ruleId ?? null,
      severity: payload?.severity ?? null,
      state: payload?.state ?? null,
      tsMs: Number.isFinite(Number(payload?.tsMs)) ? Number(payload.tsMs) : Date.now(),
    };

    for (const listener of [...listeners]) {
      try {
        listener(event);
      } catch {
        // Isolate broken socket/listener errors so telemetry evaluation is never disrupted.
      }
    }
  }

  function stateKey(projectId, ruleId) {
    return `${projectId}\0${ruleId}`;
  }

  function clearPendingForRule(projectId, ruleId) {
    pendingStateMap.delete(stateKey(projectId, ruleId));
  }

  async function resolveProjectSnapshotAndMappings(projectId) {
    const pid = String(projectId || runtimeProjectId || '').trim();
    if (!pid) return { devices: [], tags: [], mappings: [] };

    let snap = null;
    if (tagBus && typeof tagBus.getLiveSnapshot === 'function') {
      try {
        snap = await Promise.resolve(tagBus.getLiveSnapshot(pid));
      } catch {
        snap = null;
      }
    }

    let comm = { devices: [], mappings: [] };
    if (typeof getProjectComm === 'function') {
      try {
        comm = normalizeCommObject(await Promise.resolve(getProjectComm(pid)));
      } catch {
        comm = { devices: [], mappings: [] };
      }
    }

    const deviceMap = new Map();
    for (const d of comm.devices) {
      if (d && d.id) {
        deviceMap.set(String(d.id), {
          id: String(d.id),
          name: String(d.name || d.id),
          protocol: String(d.protocol || ''),
          state: 'disconnected',
        });
      }
    }
    if (Array.isArray(snap?.devices)) {
      for (const d of snap.devices) {
        if (d && d.id) {
          deviceMap.set(String(d.id), {
            id: String(d.id),
            name: String(d.name || d.id),
            protocol: String(d.protocol || ''),
            state: String(d.state || 'disconnected'),
          });
        }
      }
    }

    const tagMap = new Map();
    for (const m of comm.mappings) {
      if (m && typeof m.tag === 'string' && m.tag.trim()) {
        const dev = deviceMap.get(String(m.deviceId || ''));
        tagMap.set(m.tag, {
          mappingId: String(m.id || m.tag),
          tag: m.tag,
          deviceId: String(m.deviceId || ''),
          deviceName: dev?.name || String(m.deviceId || ''),
          protocol: dev?.protocol || '',
          dataType: String(m.type || 'number'),
          unit: String(m.unit || ''),
          access: String(m.access || 'read'),
          value: null,
          quality: 'DISCONNECTED',
        });
      }
    }
    if (Array.isArray(snap?.tags)) {
      for (const t of snap.tags) {
        if (t && typeof t.tag === 'string' && t.tag.trim()) {
          tagMap.set(t.tag, {
            mappingId: String(t.mappingId || t.tag),
            tag: t.tag,
            deviceId: String(t.deviceId || ''),
            deviceName: String(t.deviceName || t.deviceId || ''),
            protocol: String(t.protocol || ''),
            dataType: String(t.dataType || 'number'),
            unit: String(t.unit || ''),
            access: String(t.access || 'read'),
            value: t.value !== undefined ? t.value : null,
            quality: String(t.quality || 'DISCONNECTED').toUpperCase(),
          });
        }
      }
    }

    const devices = [...deviceMap.values()].sort((a, b) => a.name.localeCompare(b.name));
    const tags = [...tagMap.values()].sort((a, b) => a.tag.localeCompare(b.tag));
    return { devices, tags, mappings: tags };
  }

  /**
   * Synchronize rules saved inside Feature Builder config into ngx_mod_alarm_rules (idempotent per revision).
   */
  function syncRulesFromConfig(projectId, { force = false } = {}) {
    const pid = String(projectId || '').trim();
    if (!pid || !featureProjectStore || typeof featureProjectStore.getProjectFeatureConfig !== 'function') {
      return { synced: 0, revision: 0 };
    }
    try {
      const cfgRec = featureProjectStore.getProjectFeatureConfig(pid);
      if (!cfgRec || !cfgRec.configured) return { synced: 0, revision: 0 };
      const rev = Number(cfgRec.configRevision || 0);
      if (!force && syncedRevisions.get(pid) === rev) {
        return { synced: 0, revision: rev };
      }

      const rawRules = Array.isArray(cfgRec.config?.alarms?.rules) ? cfgRec.config.alarms.rules : [];
      const nowIso = new Date().toISOString();
      const normalizedRows = [];

      for (const raw of rawRules) {
        const res = validateAlarmRuleInput(raw, [], {
          requireExistingTag: false,
          defaultEnabled: raw?.enabled === true,
        });
        if (!res.ok || !res.rule) continue;
        const ruleId = res.rule.id
          ? (res.rule.id.startsWith(`cfg_${pid}_`) ? res.rule.id : `cfg_${pid}_${res.rule.id}`)
          : `cfg_${pid}_${randomUUID().slice(0, 8)}`;
        normalizedRows.push({
          ...res.rule,
          id: ruleId,
          projectId: pid,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      }

      const synced = normalizedRows.length > 0 ? repo.upsertRulesFromConfig(normalizedRows) : 0;
      syncedRevisions.set(pid, rev);
      if (synced > 0) {
        forwardAlarmRulesToPg(pid);
        emitAlarmChange(pid, {
          action: 'RULES_CHANGED',
          eventId: null,
          ruleId: null,
          severity: null,
          state: null,
          tsMs: Date.now(),
        });
      }
      return { synced, revision: rev };
    } catch {
      return { synced: 0, revision: 0 };
    }
  }

  function processExpiredShelves(projectId = null, nowMs = Date.now()) {
    if (typeof isLeaderForProject === 'function' && !isLeaderForProject(projectId || runtimeProjectId)) return [];
    const restored = repo.expireShelvedEvents(nowMs, projectId);
    for (const ev of restored) {
      forwardAlarmTransitionToPg(ev.projectId, {
        ruleId: ev.ruleId,
        ruleName: ev.ruleName,
        tagName: ev.tagName,
        transition: 'UNSHELVE',
        actor: 'system',
        comment: 'Shelve expired',
        tsMs: nowMs,
      });
      tagBus?.emitEvent?.(ev.projectId, {
        category: 'ALARM',
        action: 'ALARM_AUTO_UNSHELVED',
        actor: 'system',
        source: MANIFEST.id,
        target: ev.tagName,
        detail: `Shelve expired for alarm "${ev.ruleName}" (${ev.tagName}); restored to ${ev.state}`,
        metadata: { eventId: ev.id, ruleId: ev.ruleId, state: ev.state },
      });
      emitAlarmChange(ev.projectId, {
        action: 'ALARM_AUTO_UNSHELVED',
        eventId: ev.id,
        ruleId: ev.ruleId,
        severity: ev.severity,
        state: ev.state,
        tsMs: nowMs,
      });
    }
    return restored;
  }

  /**
   * Evaluate all enabled alarm rules for a project against a real live frame.
   */
  function evaluateFrame(projectId, frame) {
    const pid = String(projectId || frame?.projectId || '').trim();
    if (!pid || !frame) return;
    if (frame.source === 'replicated') return;

    syncRulesFromConfig(pid);

    const nowMs = Number.isFinite(Number(frame.tsMs)) ? Number(frame.tsMs) : Date.now();
    processExpiredShelves(pid, nowMs);

    const enabledRules = repo.listEnabledRules(pid);
    if (!enabledRules.length) return;

    const tagMap = new Map();
    if (Array.isArray(frame.tags)) {
      for (const t of frame.tags) {
        if (t && typeof t.tag === 'string') {
          tagMap.set(t.tag, t);
        }
      }
    }

    const activeByRule = repo.listActiveEventsMap(pid);

    for (const rule of enabledRules) {
      if (!isAlarmTagEntitled(pid, rule.tagName)) {
        clearPendingForRule(pid, rule.id);
        continue;
      }

      const sample = tagMap.get(rule.tagName) || null;
      if (sample?.source === 'replicated') {
        continue;
      }
      const targetDeviceId = sample?.deviceId || rule.deviceId || null;
      if (!isDeviceOwned(pid, targetDeviceId)) {
        continue;
      }
      const activeEvent = activeByRule.get(rule.id) || null;
      const key = stateKey(pid, rule.id);
      const runtimeState = pendingStateMap.get(key) || { pendingSinceMs: null };

      const transition = stepAlarmStateMachine({
        rule,
        runtimeState,
        activeEvent,
        sample,
        nowMs,
      });

      if (transition.nextRuntimeState?.pendingSinceMs !== null && transition.nextRuntimeState?.pendingSinceMs !== undefined) {
        pendingStateMap.set(key, transition.nextRuntimeState);
      } else {
        pendingStateMap.delete(key);
      }

      if (transition.action === 'RAISE') {
        const eventId = `alm_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
        const created = repo.insertEvent({
          id: eventId,
          projectId: pid,
          ruleId: rule.id,
          ruleName: rule.name,
          tagName: rule.tagName,
          deviceName: sample?.deviceName || rule.deviceId || '',
          severity: rule.severity,
          state: transition.nextState,
          triggerValue: transition.triggerValue,
          thresholdText: transition.thresholdText || formatThresholdText(rule),
          raisedAtMs: transition.raisedAtMs,
          clearedAtMs: null,
          ackAtMs: transition.nextState === ALARM_STATES.ACTIVE_ACK ? transition.raisedAtMs : null,
          ackBy: transition.nextState === ALARM_STATES.ACTIVE_ACK ? 'auto' : null,
          ackComment: transition.nextState === ALARM_STATES.ACTIVE_ACK ? 'Auto-acknowledged (ack not required)' : null,
          shelvedUntilMs: null,
          shelveComment: null,
        });

        // Snapshot Alarm Type & Alarm Class onto the event for historical audit fidelity
        const ruleMeta = taxonomyRepo.getRuleMeta(pid, rule.id);
        const availClasses = getAvailableClasses(pid);
        const tagTypeMap = sample?.dataType ? new Map([[rule.tagName, sample.dataType]]) : null;
        const tax = resolveRuleTaxonomyMeta(rule, ruleMeta ? new Map([[rule.id, ruleMeta]]) : new Map(), availClasses, tagTypeMap);
        taxonomyRepo.insertEventMeta(pid, created.id, {
          alarmType: tax.alarmType,
          alarmClass: tax.alarmClass,
          alarmClassName: tax.alarmClassName,
          alarmClassColor: tax.alarmClassColor,
        });

        forwardAlarmTransitionToPg(pid, {
          ruleId: rule.id,
          ruleName: rule.name,
          tagName: rule.tagName,
          operator: rule.operator,
          threshold: rule.threshold,
          priority: rule.severity,
          ackRequired: rule.acknowledgeRequired !== false,
          transition: 'RAISE',
          value: transition.triggerValue,
          tsMs: transition.raisedAtMs,
        });

        tagBus?.emitEvent?.(pid, {
          category: 'ALARM',
          action: 'ALARM_RAISED',
          actor: 'system',
          source: MANIFEST.id,
          target: rule.tagName,
          detail: `[${rule.severity.toUpperCase()}] ${rule.name}: ${rule.tagName}=${transition.triggerValue} (${transition.thresholdText})`,
          metadata: {
            eventId: created.id,
            ruleId: rule.id,
            severity: rule.severity,
            state: created.state,
            triggerValue: transition.triggerValue,
            thresholdText: transition.thresholdText,
          },
        });

        emitAlarmChange(pid, {
          action: 'ALARM_RAISED',
          eventId: created.id,
          ruleId: rule.id,
          severity: rule.severity,
          state: created.state,
          tsMs: transition.raisedAtMs,
        });
      } else if (transition.action === 'CLEAR' && activeEvent) {
        repo.clearEvent(pid, activeEvent.id, transition.clearedAtMs);
        forwardAlarmTransitionToPg(pid, {
          ruleId: rule.id,
          ruleName: rule.name,
          tagName: rule.tagName,
          operator: rule.operator,
          threshold: rule.threshold,
          priority: rule.severity,
          transition: 'CLEAR',
          tsMs: transition.clearedAtMs,
        });
        tagBus?.emitEvent?.(pid, {
          category: 'ALARM',
          action: 'ALARM_CLEARED',
          actor: 'system',
          source: MANIFEST.id,
          target: rule.tagName,
          detail: `Cleared alarm "${rule.name}" (${rule.tagName})`,
          metadata: {
            eventId: activeEvent.id,
            ruleId: rule.id,
            clearedAtMs: transition.clearedAtMs,
          },
        });
        emitAlarmChange(pid, {
          action: 'ALARM_CLEARED',
          eventId: activeEvent.id,
          ruleId: rule.id,
          severity: activeEvent.severity || rule.severity,
          state: ALARM_STATES.CLEARED,
          tsMs: transition.clearedAtMs,
        });
      } else if (transition.action === 'AUTO_UNSHELVE' && activeEvent && transition.restoredState) {
        repo.unshelveEvent(pid, activeEvent.id, transition.restoredState);
        forwardAlarmTransitionToPg(pid, {
          ruleId: rule.id,
          ruleName: rule.name,
          tagName: rule.tagName,
          transition: 'UNSHELVE',
          actor: 'system',
          comment: 'Shelve expired',
          tsMs: nowMs,
        });
        emitAlarmChange(pid, {
          action: 'ALARM_AUTO_UNSHELVED',
          eventId: activeEvent.id,
          ruleId: rule.id,
          severity: activeEvent.severity || rule.severity,
          state: transition.restoredState,
          tsMs: nowMs,
        });
      }
    }
  }

  async function buildAllowedTagSetForDeviceFilter(pid, deviceFilter) {
    if (typeof deviceFilter !== 'function') return null;
    const { tags } = await resolveProjectSnapshotAndMappings(pid);
    const allowed = new Set();
    for (const t of tags) {
      if (t?.tag && t?.deviceId && deviceFilter(t.deviceId)) {
        allowed.add(t.tag);
      }
    }
    return allowed;
  }

  function assertAlarmDeviceAllowed(deviceId, tagName, allowedTagSet, deviceFilter) {
    if (typeof deviceFilter !== 'function') return;
    const cleanDev = String(deviceId || '').trim();
    if (cleanDev) {
      if (!deviceFilter(cleanDev)) {
        throw Object.assign(new Error(`Access denied: device "${cleanDev}" is not assigned to your account.`), {
          status: 403,
          code: 'DEVICE_FORBIDDEN',
        });
      }
      return;
    }
    if (allowedTagSet && (!tagName || !allowedTagSet.has(tagName))) {
      throw Object.assign(new Error(`Access denied: alarm tag "${tagName || 'unknown'}" belongs to an unassigned device.`), {
        status: 403,
        code: 'DEVICE_FORBIDDEN',
      });
    }
  }

  async function getSummary(projectId, { deviceFilter = null } = {}) {
    const pid = String(projectId || runtimeProjectId || '').trim();
    syncRulesFromConfig(pid);
    processExpiredShelves(pid, Date.now());
    const enforced = isEntitlementEnforced(pid);
    const allowedDeviceTags = await buildAllowedTagSetForDeviceFilter(pid, deviceFilter);
    const tagPredicate = (enforced || allowedDeviceTags)
      ? (tagName) => (!enforced || isAlarmTagEntitled(pid, tagName)) && (!allowedDeviceTags || allowedDeviceTags.has(tagName))
      : null;
    const counts = repo.getSummaryCounts(
      pid,
      tagPredicate ? { isTagAllowed: tagPredicate } : {}
    );
    let projectName = pid;
    if (typeof getProjectMeta === 'function') {
      try {
        const meta = await Promise.resolve(getProjectMeta(pid));
        if (meta?.name || meta?.title) projectName = String(meta.name || meta.title);
      } catch {
        // Keep projectId fallback
      }
    }
    return {
      projectId: pid,
      projectName,
      mode,
      entitlementEnforced: enforced,
      ...counts,
    };
  }

  function getActiveAlarmCount(projectId) {
    const pid = String(projectId || runtimeProjectId || '').trim();
    if (!pid) return 0;
    processExpiredShelves(pid, Date.now());
    const enforced = isEntitlementEnforced(pid);
    return repo.getSummaryCounts(
      pid,
      enforced ? { isTagAllowed: (tagName) => isAlarmTagEntitled(pid, tagName) } : {}
    ).activeCount;
  }

  function getUnackAlarmCount(projectId) {
    const pid = String(projectId || runtimeProjectId || '').trim();
    if (!pid) return 0;
    processExpiredShelves(pid, Date.now());
    const enforced = isEntitlementEnforced(pid);
    return repo.getSummaryCounts(
      pid,
      enforced ? { isTagAllowed: (tagName) => isAlarmTagEntitled(pid, tagName) } : {}
    ).unackCount;
  }

  async function resolveEventFilter(projectId, rawQuery = {}, { defaultState = 'active' } = {}) {
    const pid = String(projectId || runtimeProjectId || '').trim();
    const input = rawQuery && typeof rawQuery === 'object' ? rawQuery : {};
    const normalized = normalizeHistoryFilterInput({
      ...input,
      state: input.state || defaultState,
    });
    if (!normalized || !normalized.ok) {
      throw Object.assign(
        new Error(normalized?.error || 'Invalid alarm history filter parameters.'),
        { status: 400, code: 'INVALID_FILTER' }
      );
    }

    const filter = normalized.filter;
    const snapshot = await resolveProjectSnapshotAndMappings(pid);
    const { devices, tags: projectTags } = snapshot;

    const deviceById = new Map(devices.map((d) => [String(d.id), d]));
    const deviceByNameLower = new Map(devices.map((d) => [String(d.name || '').toLowerCase(), d]));
    const selectedDeviceIdSet = new Set();
    const deviceNamesSet = new Set();
    const selectedDeviceLabels = [];
    const seenLabels = new Set();

    for (const rawDev of filter.deviceIds) {
      const idStr = String(rawDev || '').trim();
      if (!idStr) continue;
      const matchedDev = deviceById.get(idStr) || deviceByNameLower.get(idStr.toLowerCase()) || null;
      if (matchedDev) {
        selectedDeviceIdSet.add(matchedDev.id);
        if (matchedDev.name) deviceNamesSet.add(matchedDev.name);
        if (matchedDev.id) deviceNamesSet.add(matchedDev.id);
        const label = matchedDev.name || matchedDev.id;
        if (!seenLabels.has(label)) {
          seenLabels.add(label);
          selectedDeviceLabels.push(label);
        }
      } else {
        selectedDeviceIdSet.add(idStr);
        deviceNamesSet.add(idStr);
        if (!seenLabels.has(idStr)) {
          seenLabels.add(idStr);
          selectedDeviceLabels.push(idStr);
        }
      }
    }

    const deviceTagNamesSet = new Set();
    if (selectedDeviceIdSet.size > 0) {
      for (const t of projectTags) {
        if (t?.tag && t?.deviceId && selectedDeviceIdSet.has(String(t.deviceId))) {
          deviceTagNamesSet.add(t.tag);
        }
      }
    }

    const deviceNames = [...deviceNamesSet];
    const deviceTagNames = [...deviceTagNamesSet];

    const repoQuery = {
      state: filter.state,
      severity: filter.severity,
      q: filter.q,
      deviceNames,
      deviceTagNames,
      tags: filter.tags,
      fromMs: filter.fromMs,
      toMs: filter.toMs,
    };

    const filterSummary = {
      State: filter.state,
      Devices: selectedDeviceLabels.length ? selectedDeviceLabels : ['All Devices'],
      Tags: filter.tags.length ? filter.tags : ['All Tags'],
      Priority: filter.severity ? filter.severity.toUpperCase() : 'All',
      ...(filter.alarmType ? { 'Alarm Type': filter.alarmType.charAt(0).toUpperCase() + filter.alarmType.slice(1) } : {}),
      ...(filter.alarmClass ? { 'Alarm Class': filter.alarmClass.replace(/^custom_/, '').replace(/_/g, ' ') } : {}),
      From: filter.fromMs !== null ? new Date(filter.fromMs).toISOString() : '',
      To: filter.toMs !== null ? new Date(filter.toMs).toISOString() : '',
      Search: filter.q || '',
    };

    return {
      filter,
      repoQuery,
      selectedDeviceLabels,
      filterSummary,
      snapshot,
    };
  }

  async function listEvents(projectId, query = {}) {
    const pid = String(projectId || runtimeProjectId || '').trim();
    syncRulesFromConfig(pid);
    processExpiredShelves(pid, Date.now());
    const enforced = isEntitlementEnforced(pid);
    const { filter, repoQuery, snapshot } = await resolveEventFilter(pid, query, { defaultState: 'active' });

    const allowedDeviceTags = typeof query.deviceFilter === 'function'
      ? new Set(snapshot.tags.filter((t) => t?.tag && t?.deviceId && query.deviceFilter(t.deviceId)).map((t) => t.tag))
      : null;
    const isHistoryOnly = filter.state === 'history' || filter.state === 'cleared';
    const isEventAllowed = (enforced && !isHistoryOnly) || allowedDeviceTags
      ? (ev) => {
          if (enforced && !isHistoryOnly && ev.state !== ALARM_STATES.CLEARED && !isAlarmTagEntitled(pid, ev.tagName)) {
            return false;
          }
          if (allowedDeviceTags && !allowedDeviceTags.has(ev.tagName)) {
            return false;
          }
          return true;
        }
      : null;

    const availClasses = getAvailableClasses(pid);
    const hasTaxonomyFilter = Boolean(filter.alarmType || filter.alarmClass);
    let result;
    let rawPageItems;

    if (hasTaxonomyFilter) {
      const allMatching = repo.listEventsForExport(pid, {
        ...repoQuery,
        isEventAllowed,
        maxRows: 50_000,
      });
      const enrichedAll = enrichEventsWithTaxonomy(pid, allMatching, availClasses);
      const filtered = enrichedAll.filter((ev) => {
        if (filter.alarmType && String(ev.alarmType || '').toLowerCase() !== filter.alarmType) return false;
        if (filter.alarmClass && String(ev.alarmClass || '').toLowerCase() !== filter.alarmClass) return false;
        return true;
      });
      const total = filtered.length;
      const filteredSummary = { total, critical: 0, high: 0, medium: 0, low: 0 };
      for (const ev of filtered) {
        const sev = String(ev.severity || '').trim().toLowerCase();
        if (sev === 'critical') filteredSummary.critical += 1;
        else if (sev === 'high') filteredSummary.high += 1;
        else if (sev === 'medium') filteredSummary.medium += 1;
        else if (sev === 'low') filteredSummary.low += 1;
      }
      const safeLimit = Number.isInteger(Number(query.limit)) && Number(query.limit) > 0 ? Number(query.limit) : 50;
      const totalPages = Math.max(1, Math.ceil(total / safeLimit));
      const safePage = Math.min(Math.max(1, Number.isInteger(Number(query.page)) ? Number(query.page) : 1), totalPages);
      const offset = (safePage - 1) * safeLimit;
      rawPageItems = filtered.slice(offset, offset + safeLimit);
      result = {
        items: rawPageItems,
        total,
        filteredSummary,
        page: safePage,
        limit: safeLimit,
        totalPages,
        startIndex: total === 0 ? 0 : offset + 1,
        endIndex: total === 0 ? 0 : offset + rawPageItems.length,
      };
    } else {
      result = repo.listEvents(pid, {
        ...repoQuery,
        page: query.page,
        limit: query.limit,
        isEventAllowed,
      });
      rawPageItems = enrichEventsWithTaxonomy(pid, result.items, availClasses);
    }

    // Enrich active events with current live value/quality from tagBus (honest, never dummy, entitled tags only)
    const liveByTag = new Map(snapshot.tags.map((t) => [t.tag, t]));

    const enrichedItems = rawPageItems.map((ev) => {
      const allowedLive = isAlarmTagEntitled(pid, ev.tagName);
      const live = allowedLive ? liveByTag.get(ev.tagName) : null;
      return {
        ...ev,
        liveValue: live ? live.value : null,
        liveQuality: live ? live.quality : 'DISCONNECTED',
        unit: live ? live.unit : '',
      };
    });

    return {
      ...result,
      items: enrichedItems,
    };
  }

  async function exportReport(projectId, { format = 'csv', title = '', reportMode = 'auto', columns = null, templateId = '', ...query } = {}) {
    const pid = String(projectId || runtimeProjectId || '').trim();
    const rawFmt = String(format ?? 'csv').trim().toLowerCase() || 'csv';
    const cleanFormat = rawFmt === 'excel' ? 'xlsx' : rawFmt;
    if (!REPORT_FORMATS.includes(cleanFormat)) {
      throw Object.assign(
        new Error(`Unsupported export format "${format}". Supported formats: ${REPORT_FORMATS.join(', ')}.`),
        { status: 400, code: 'INVALID_EXPORT_FORMAT' }
      );
    }

    // Resolve optional dynamic manual report columns
    let resolvedDynamicColumns = null;
    const isManualRequested = String(reportMode || '').trim().toLowerCase() === 'manual'
      || (columns !== null && columns !== undefined && String(columns).trim() !== '')
      || Boolean(String(templateId || '').trim());

    if (isManualRequested) {
      if (columns !== null && columns !== undefined && String(columns).trim() !== '') {
        const colCheck = normalizeReportColumnsInput(columns);
        if (!colCheck.ok) {
          throw Object.assign(new Error(colCheck.errors.join(' ')), {
            status: 400,
            code: 'INVALID_REPORT_COLUMNS',
          });
        }
        resolvedDynamicColumns = colCheck.columns;
      } else if (String(templateId || '').trim()) {
        const tpl = reportTemplateRepo.getTemplateById(pid, String(templateId).trim());
        if (!tpl) {
          throw Object.assign(new Error(`Report template "${templateId}" not found.`), { status: 404 });
        }
        const colCheck = normalizeReportColumnsInput(tpl.columns);
        if (!colCheck.ok) {
          throw Object.assign(new Error(colCheck.errors.join(' ')), {
            status: 400,
            code: 'INVALID_REPORT_COLUMNS',
          });
        }
        resolvedDynamicColumns = colCheck.columns;
      }
    }

    processExpiredShelves(pid, Date.now());
    const enforced = isEntitlementEnforced(pid);
    const { filter, repoQuery, selectedDeviceLabels, filterSummary, snapshot } = await resolveEventFilter(
      pid,
      query,
      { defaultState: 'history' }
    );

    const allowedDeviceTags = typeof query.deviceFilter === 'function'
      ? new Set(snapshot.tags.filter((t) => t?.tag && t?.deviceId && query.deviceFilter(t.deviceId)).map((t) => t.tag))
      : null;
    const isHistoryOnly = filter.state === 'history' || filter.state === 'cleared';
    const isEventAllowed = (enforced && !isHistoryOnly) || allowedDeviceTags
      ? (ev) => {
          if (enforced && !isHistoryOnly && ev.state !== ALARM_STATES.CLEARED && !isAlarmTagEntitled(pid, ev.tagName)) {
            return false;
          }
          if (allowedDeviceTags && !allowedDeviceTags.has(ev.tagName)) {
            return false;
          }
          return true;
        }
      : null;

    const rawEvents = repo.listEventsForExport(pid, {
      ...repoQuery,
      isEventAllowed,
      maxRows: query.maxRows,
    });
    const availClasses = getAvailableClasses(pid);
    const enrichedExportEvents = enrichEventsWithTaxonomy(pid, rawEvents, availClasses);
    const events = (filter.alarmType || filter.alarmClass)
      ? enrichedExportEvents.filter((ev) => {
          if (filter.alarmType && String(ev.alarmType || '').toLowerCase() !== filter.alarmType) return false;
          if (filter.alarmClass && String(ev.alarmClass || '').toLowerCase() !== filter.alarmClass) return false;
          return true;
        })
      : enrichedExportEvents;

    let projectName = pid;
    if (typeof getProjectMeta === 'function') {
      try {
        const meta = await Promise.resolve(getProjectMeta(pid));
        if (meta?.name || meta?.title) projectName = String(meta.name || meta.title);
      } catch {
        // Keep projectId fallback
      }
    }

    const severitySummary = {
      total: events.length,
      critical: 0,
      high: 0,
      medium: 0,
      low: 0,
    };
    for (const ev of events) {
      const sev = String(ev.severity || '').trim().toLowerCase();
      if (sev === 'critical') severitySummary.critical += 1;
      else if (sev === 'high') severitySummary.high += 1;
      else if (sev === 'medium') severitySummary.medium += 1;
      else if (sev === 'low') severitySummary.low += 1;
    }

    const autoTitle = generateAutoReportTitle({
      projectName,
      devices: selectedDeviceLabels,
      tags: filter.tags,
      fromMs: filter.fromMs,
      toMs: filter.toMs,
      severity: filter.severity,
      alarmType: filter.alarmType,
      alarmClass: filter.alarmClass,
      state: filter.state,
    });
    const rawTitle = String(title ?? '').trim();
    const finalTitle = rawTitle ? sanitizeReportTitle(rawTitle, autoTitle) : autoTitle;

    const finalFilterSummary = resolvedDynamicColumns
      ? { ...filterSummary, 'Report Layout': `Manual (${resolvedDynamicColumns.length} columns)` }
      : filterSummary;

    const reportPayload = {
      title: finalTitle,
      projectName,
      generatedAtIso: new Date().toISOString(),
      filterSummary: finalFilterSummary,
      severitySummary,
      events,
      ...(resolvedDynamicColumns ? { columns: resolvedDynamicColumns } : {}),
    };

    let exported;
    if (cleanFormat === 'xlsx') {
      exported = buildAlarmReportXlsx(reportPayload);
    } else if (cleanFormat === 'pdf') {
      exported = buildAlarmReportPdf(reportPayload);
    } else {
      exported = buildAlarmReportCsv(reportPayload);
    }

    return {
      filename: sanitizeExportFilename(finalTitle, cleanFormat),
      mimeType: exported.mimeType,
      buffer: exported.buffer,
      rowCount: exported.rowCount,
      title: finalTitle,
    };
  }

  async function exportEventsCsv(projectId, query = {}) {
    const { filename, buffer, rowCount, title } = await exportReport(projectId, {
      ...query,
      format: 'csv',
    });
    return {
      filename,
      csv: buffer.toString('utf8'),
      rowCount,
      title,
    };
  }

  async function ackEvent(projectId, eventId, { actor = 'operator', comment = '', deviceFilter = null } = {}) {
    const pid = String(projectId || runtimeProjectId || '').trim();
    assertAlarmMutationAllowed(pid);
    const cleanComment = String(comment || '').trim();
    if (!cleanComment) {
      throw Object.assign(
        new Error('A non-empty operator audit comment is required to acknowledge an alarm (ISA-18.2).'),
        { status: 400, code: 'COMMENT_REQUIRED' }
      );
    }

    processExpiredShelves(pid, Date.now());
    const existing = repo.getEventById(pid, eventId);
    if (!existing) {
      throw Object.assign(new Error(`Alarm event "${eventId}" not found.`), { status: 404 });
    }
    if (!isAlarmTagEntitled(pid, existing.tagName)) {
      throw Object.assign(new Error(`Alarm tag "${existing.tagName}" is not entitled for Alarms.`), {
        status: 403,
        code: 'TAG_NOT_ENTITLED',
      });
    }
    if (typeof deviceFilter === 'function') {
      const allowedDeviceTags = await buildAllowedTagSetForDeviceFilter(pid, deviceFilter);
      assertAlarmDeviceAllowed(existing.deviceId, existing.tagName, allowedDeviceTags, deviceFilter);
    }
    if (existing.state === ALARM_STATES.CLEARED) {
      throw Object.assign(new Error('Cannot acknowledge an alarm that is already CLEARED.'), { status: 409 });
    }

    const updated = repo.ackEvent(pid, eventId, {
      ackAtMs: Date.now(),
      ackBy: actor,
      ackComment: cleanComment.slice(0, 500),
    });

    forwardAlarmTransitionToPg(pid, {
      ruleId: existing.ruleId,
      ruleName: existing.ruleName,
      tagName: existing.tagName,
      transition: 'ACK',
      actor,
      comment: cleanComment.slice(0, 500),
      tsMs: updated.ackAtMs || Date.now(),
    });

    tagBus?.emitEvent?.(pid, {
      category: 'ALARM',
      action: 'ALARM_ACK',
      actor,
      source: MANIFEST.id,
      target: existing.tagName,
      detail: `Acknowledged "${existing.ruleName}" (${existing.tagName}): ${cleanComment}`,
      metadata: { eventId, ruleId: existing.ruleId, comment: cleanComment },
    });

    emitAlarmChange(pid, {
      action: 'ALARM_ACK',
      eventId: updated?.id || eventId,
      ruleId: existing.ruleId,
      severity: existing.severity,
      state: updated?.state || ALARM_STATES.ACTIVE_ACK,
      tsMs: updated?.ackAtMs || Date.now(),
    });

    return updated;
  }

  async function ackEventsBulk(projectId, eventIds, { actor = 'operator', comment = '', deviceFilter = null } = {}) {
    const pid = String(projectId || runtimeProjectId || '').trim();
    assertAlarmMutationAllowed(pid);
    const cleanComment = String(comment || '').trim();
    if (!cleanComment) {
      throw Object.assign(
        new Error('A non-empty operator audit comment is required to acknowledge alarms (ISA-18.2).'),
        { status: 400, code: 'COMMENT_REQUIRED' }
      );
    }

    const rawIds = Array.isArray(eventIds) ? eventIds : [];
    const uniqueIds = [...new Set(rawIds.map((id) => String(id || '').trim()).filter(Boolean))];
    if (!uniqueIds.length) {
      throw Object.assign(
        new Error('At least one alarm eventId is required for bulk acknowledgment.'),
        { status: 400, code: 'EVENT_IDS_REQUIRED' }
      );
    }
    if (uniqueIds.length > 500) {
      throw Object.assign(
        new Error('Bulk acknowledgment supports up to 500 alarm events per request.'),
        { status: 400, code: 'BULK_LIMIT_EXCEEDED' }
      );
    }

    const nowMs = Date.now();
    processExpiredShelves(pid, nowMs);
    const allowedDeviceTags = await buildAllowedTagSetForDeviceFilter(pid, deviceFilter);
    const truncatedComment = cleanComment.slice(0, 500);
    const acknowledged = [];
    const skipped = [];

    for (const eventId of uniqueIds) {
      const existing = repo.getEventById(pid, eventId);
      if (!existing) {
        skipped.push({ eventId, reason: 'NOT_FOUND' });
        continue;
      }
      if (entitlements && isEntitlementEnforced(pid) && !isAlarmTagEntitled(pid, existing.tagName)) {
        skipped.push({ eventId, reason: 'TAG_NOT_ENTITLED' });
        continue;
      }
      if (typeof deviceFilter === 'function') {
        const cleanDev = String(existing.deviceId || '').trim();
        const devAllowed = cleanDev ? deviceFilter(cleanDev) : Boolean(allowedDeviceTags?.has(existing.tagName));
        if (!devAllowed) {
          skipped.push({ eventId, reason: 'DEVICE_FORBIDDEN' });
          continue;
        }
      }
      if (existing.state !== ALARM_STATES.ACTIVE_UNACK) {
        skipped.push({ eventId, reason: `STATE_${existing.state}` });
        continue;
      }

      const updated = repo.ackEvent(pid, eventId, {
        ackAtMs: nowMs,
        ackBy: actor,
        ackComment: truncatedComment,
      });
      acknowledged.push(updated);

      forwardAlarmTransitionToPg(pid, {
        ruleId: existing.ruleId,
        ruleName: existing.ruleName,
        tagName: existing.tagName,
        transition: 'ACK',
        actor,
        comment: truncatedComment,
        tsMs: updated?.ackAtMs || nowMs,
      });

      tagBus?.emitEvent?.(pid, {
        category: 'ALARM',
        action: 'ALARM_ACK',
        actor,
        source: MANIFEST.id,
        target: existing.tagName,
        detail: `Acknowledged "${existing.ruleName}" (${existing.tagName}): ${truncatedComment}`,
        metadata: { eventId, ruleId: existing.ruleId, comment: truncatedComment, bulk: true },
      });
    }

    if (acknowledged.length > 0) {
      emitAlarmChange(pid, {
        action: 'ALARM_ACK_BULK',
        eventId: acknowledged.length === 1 ? acknowledged[0].id : null,
        ruleId: acknowledged.length === 1 ? acknowledged[0].ruleId : null,
        severity: acknowledged.length === 1 ? acknowledged[0].severity : null,
        state: ALARM_STATES.ACTIVE_ACK,
        tsMs: nowMs,
      });
    }

    return {
      acknowledgedCount: acknowledged.length,
      skippedCount: skipped.length,
      events: acknowledged,
      skipped,
    };
  }

  async function shelveEvent(projectId, eventId, { actor = 'operator', comment = '', minutes = 60, deviceFilter = null } = {}) {
    const pid = String(projectId || runtimeProjectId || '').trim();
    assertAlarmMutationAllowed(pid);
    const cleanComment = String(comment || '').trim();
    if (!cleanComment) {
      throw Object.assign(
        new Error('A non-empty operator audit comment is required to shelve an alarm (ISA-18.2).'),
        { status: 400, code: 'COMMENT_REQUIRED' }
      );
    }
    const mins = Number(minutes);
    if (!Number.isFinite(mins) || mins < 1 || mins > 10080) {
      throw Object.assign(
        new Error('Shelve duration (minutes) must be between 1 and 10080 (7 days).'),
        { status: 400 }
      );
    }

    const existing = repo.getEventById(pid, eventId);
    if (!existing) {
      throw Object.assign(new Error(`Alarm event "${eventId}" not found.`), { status: 404 });
    }
    if (!isAlarmTagEntitled(pid, existing.tagName)) {
      throw Object.assign(new Error(`Alarm tag "${existing.tagName}" is not entitled for Alarms.`), {
        status: 403,
        code: 'TAG_NOT_ENTITLED',
      });
    }
    if (typeof deviceFilter === 'function') {
      const allowedDeviceTags = await buildAllowedTagSetForDeviceFilter(pid, deviceFilter);
      assertAlarmDeviceAllowed(existing.deviceId, existing.tagName, allowedDeviceTags, deviceFilter);
    }
    if (existing.state === ALARM_STATES.CLEARED) {
      throw Object.assign(new Error('Cannot shelve an alarm that is already CLEARED.'), { status: 409 });
    }

    const shelvedUntilMs = Date.now() + Math.round(mins * 60_000);
    const updated = repo.shelveEvent(pid, eventId, {
      shelvedUntilMs,
      shelveComment: cleanComment.slice(0, 500),
    });

    forwardAlarmTransitionToPg(pid, {
      ruleId: existing.ruleId,
      ruleName: existing.ruleName,
      tagName: existing.tagName,
      transition: 'SHELVE',
      actor,
      comment: cleanComment.slice(0, 500),
      expiresAtMs: shelvedUntilMs,
      tsMs: Date.now(),
    });

    tagBus?.emitEvent?.(pid, {
      category: 'ALARM',
      action: 'ALARM_SHELVED',
      actor,
      source: MANIFEST.id,
      target: existing.tagName,
      detail: `Shelved "${existing.ruleName}" (${existing.tagName}) for ${mins}m: ${cleanComment}`,
      metadata: { eventId, ruleId: existing.ruleId, minutes: mins, shelvedUntilMs, comment: cleanComment },
    });

    emitAlarmChange(pid, {
      action: 'ALARM_SHELVED',
      eventId: updated?.id || eventId,
      ruleId: existing.ruleId,
      severity: existing.severity,
      state: updated?.state || ALARM_STATES.SHELVED,
      tsMs: Date.now(),
    });

    return updated;
  }

  async function unshelveEvent(projectId, eventId, { actor = 'operator', deviceFilter = null } = {}) {
    const pid = String(projectId || runtimeProjectId || '').trim();
    assertAlarmMutationAllowed(pid);
    const existing = repo.getEventById(pid, eventId);
    if (!existing) {
      throw Object.assign(new Error(`Alarm event "${eventId}" not found.`), { status: 404 });
    }
    if (!isAlarmTagEntitled(pid, existing.tagName)) {
      throw Object.assign(new Error(`Alarm tag "${existing.tagName}" is not entitled for Alarms.`), {
        status: 403,
        code: 'TAG_NOT_ENTITLED',
      });
    }
    if (typeof deviceFilter === 'function') {
      const allowedDeviceTags = await buildAllowedTagSetForDeviceFilter(pid, deviceFilter);
      assertAlarmDeviceAllowed(existing.deviceId, existing.tagName, allowedDeviceTags, deviceFilter);
    }
    if (existing.state !== ALARM_STATES.SHELVED) {
      throw Object.assign(new Error(`Alarm event "${eventId}" is not currently SHELVED.`), { status: 409 });
    }

    const nextState = existing.ackAtMs ? ALARM_STATES.ACTIVE_ACK : ALARM_STATES.ACTIVE_UNACK;
    const updated = repo.unshelveEvent(pid, eventId, nextState);

    forwardAlarmTransitionToPg(pid, {
      ruleId: existing.ruleId,
      ruleName: existing.ruleName,
      tagName: existing.tagName,
      transition: 'UNSHELVE',
      actor,
      comment: 'Operator unshelved alarm',
      tsMs: Date.now(),
    });

    tagBus?.emitEvent?.(pid, {
      category: 'ALARM',
      action: 'ALARM_UNSHELVED',
      actor,
      source: MANIFEST.id,
      target: existing.tagName,
      detail: `Unshelved "${existing.ruleName}" (${existing.tagName}); restored to ${nextState}`,
      metadata: { eventId, ruleId: existing.ruleId, state: nextState },
    });

    emitAlarmChange(pid, {
      action: 'ALARM_UNSHELVED',
      eventId: updated?.id || eventId,
      ruleId: existing.ruleId,
      severity: existing.severity,
      state: updated?.state || nextState,
      tsMs: Date.now(),
    });

    return updated;
  }

  async function listProjectTags(projectId, { deviceFilter = null } = {}) {
    const pid = String(projectId || runtimeProjectId || '').trim();
    const { devices, tags } = await resolveProjectSnapshotAndMappings(pid);
    let allowedTags = entitlements && typeof entitlements.filterTagsForFeature === 'function'
      ? entitlements.filterTagsForFeature(pid, FEATURE_ID, tags, (t) => t?.tag)
      : tags.filter((t) => isAlarmTagEntitled(pid, t.tag));
    let allowedDevices = devices;
    if (typeof deviceFilter === 'function') {
      allowedDevices = devices.filter((d) => d?.id && deviceFilter(d.id));
      allowedTags = allowedTags.filter((t) => t?.deviceId && deviceFilter(t.deviceId));
    }
    return {
      projectId: pid,
      devices: allowedDevices,
      tags: allowedTags,
      entitlementEnforced: isEntitlementEnforced(pid),
    };
  }

  async function listRules(projectId, query = {}) {
    const pid = String(projectId || runtimeProjectId || '').trim();
    syncRulesFromConfig(pid);
    const enforced = isEntitlementEnforced(pid);
    const { devices, tags } = await resolveProjectSnapshotAndMappings(pid);
    const allowedDeviceTags = typeof query.deviceFilter === 'function'
      ? new Set(tags.filter((t) => t?.tag && t?.deviceId && query.deviceFilter(t.deviceId)).map((t) => t.tag))
      : null;
    const tagPredicate = (enforced || allowedDeviceTags)
      ? (tagName) => (!enforced || isAlarmTagEntitled(pid, tagName)) && (!allowedDeviceTags || allowedDeviceTags.has(tagName))
      : null;

    const cleanTypeFilter = query.alarmType ? normalizeAlarmType(query.alarmType, { strict: true }) || '' : '';
    const cleanClassFilter = String(query.alarmClass || '').trim().toLowerCase();
    const effectiveSeverity = String(query.priority || query.severity || '').trim().toLowerCase();
    const hasTaxonomyFilter = Boolean(cleanTypeFilter || cleanClassFilter);

    const availClasses = getAvailableClasses(pid);
    const ruleMetaMap = taxonomyRepo.getRuleMetaMap(pid);
    const devNameById = new Map(devices.map((d) => [d.id, d.name]));
    const tagTypeMap = new Map(tags.map((t) => [t.tag, t.dataType]));

    const mapEnrichedRule = (r) => ({
      ...r,
      ...resolveRuleTaxonomyMeta(r, ruleMetaMap, availClasses, tagTypeMap),
      deviceName: r.deviceId ? (devNameById.get(r.deviceId) || r.deviceId) : '',
      thresholdText: formatThresholdText(r),
    });

    if (hasTaxonomyFilter) {
      const allRes = repo.listRules(pid, {
        q: query.q || '',
        severity: effectiveSeverity,
        enabled: query.enabled ?? '',
        page: 1,
        limit: 50_000,
        ...(tagPredicate ? { isTagAllowed: tagPredicate } : {}),
      });
      const enrichedAll = allRes.items.map(mapEnrichedRule).filter((r) => {
        if (cleanTypeFilter && r.alarmType !== cleanTypeFilter) return false;
        if (cleanClassFilter && String(r.alarmClass || '').toLowerCase() !== cleanClassFilter) return false;
        return true;
      });
      const total = enrichedAll.length;
      const safeLimit = Number.isInteger(Number(query.limit)) && Number(query.limit) > 0 ? Number(query.limit) : 100;
      const totalPages = Math.max(1, Math.ceil(total / safeLimit));
      const safePage = Math.min(Math.max(1, Number.isInteger(Number(query.page)) ? Number(query.page) : 1), totalPages);
      const offset = (safePage - 1) * safeLimit;
      const items = enrichedAll.slice(offset, offset + safeLimit);
      return {
        items,
        total,
        page: safePage,
        limit: safeLimit,
        totalPages,
        startIndex: total === 0 ? 0 : offset + 1,
        endIndex: total === 0 ? 0 : offset + items.length,
        entitlementEnforced: enforced,
      };
    }

    const result = repo.listRules(pid, {
      ...query,
      severity: effectiveSeverity,
      ...(tagPredicate ? { isTagAllowed: tagPredicate } : {}),
    });

    return {
      ...result,
      entitlementEnforced: enforced,
      items: result.items.map(mapEnrichedRule),
    };
  }

  async function createRules(projectId, payload, { actor = 'operator', deviceFilter = null } = {}) {
    const pid = String(projectId || runtimeProjectId || '').trim();
    assertAlarmMutationAllowed(pid);
    const { mappings } = await resolveProjectSnapshotAndMappings(pid);
    const tagTypeMap = new Map(mappings.map((m) => [m.tag, m.dataType]));
    const availClasses = getAvailableClasses(pid);
    const allowedDeviceTags = await buildAllowedTagSetForDeviceFilter(pid, deviceFilter);
    const isBulk = Array.isArray(payload?.bulk);
    const inputs = isBulk ? payload.bulk : [payload];

    if (inputs.length === 0) {
      throw Object.assign(new Error('At least one alarm rule is required.'), { status: 400 });
    }

    const nowIso = new Date().toISOString();
    const prepared = [];
    const preparedTaxonomy = new Map();
    const errors = [];

    for (let i = 0; i < inputs.length; i++) {
      const raw = inputs[i];
      const rawTagName = String(raw?.tagName ?? raw?.tag ?? '').trim();
      if (rawTagName && entitlements && !isAlarmTagEntitled(pid, rawTagName)) {
        throw Object.assign(
          new Error(`Tag "${rawTagName}" is disabled for Alarms.`),
          { status: 403, code: 'TAG_NOT_ENTITLED' }
        );
      }

      const taxCheck = resolveRuleTaxonomyInput(raw, {
        dataType: tagTypeMap.get(rawTagName) || raw?.dataType || '',
        operator: raw?.operator || '',
        availableClasses: availClasses,
      });
      if (!taxCheck.ok) {
        errors.push({ index: i, errors: taxCheck.errors });
        continue;
      }

      const hasExplicitAck = raw?.acknowledgeRequired !== undefined || raw?.acknowledge_required !== undefined;
      const effectiveAck = hasExplicitAck ? Boolean(raw.acknowledgeRequired ?? raw.acknowledge_required) : taxCheck.meta.defaultAckRequired;

      // New rules default to enabled: false (Draft) unless explicitly set to true
      const explicitEnabled = raw?.enabled === true;
      const check = validateAlarmRuleInput(
        { ...raw, enabled: explicitEnabled, acknowledgeRequired: effectiveAck },
        mappings,
        { requireExistingTag: true, defaultEnabled: false }
      );
      if (!check.ok) {
        errors.push({ index: i, errors: check.errors });
        continue;
      }
      if (entitlements && !isAlarmTagEntitled(pid, check.rule.tagName)) {
        throw Object.assign(
          new Error(`Tag "${check.rule.tagName}" is disabled for Alarms.`),
          { status: 403, code: 'TAG_NOT_ENTITLED' }
        );
      }
      assertAlarmDeviceAllowed(check.rule.deviceId, check.rule.tagName, allowedDeviceTags, deviceFilter);
      const id = check.rule.id || `rule_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
      prepared.push({
        ...check.rule,
        id,
        projectId: pid,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      preparedTaxonomy.set(id, taxCheck.meta);
    }

    if (errors.length > 0) {
      const msg = errors.map((e) => (isBulk ? `Rule #${e.index + 1}: ${e.errors.join(' ')}` : e.errors.join(' '))).join(' | ');
      throw Object.assign(new Error(msg), { status: 400, validationErrors: errors });
    }

    const created = isBulk ? repo.bulkCreateRules(prepared) : [repo.createRule(prepared[0])];
    const metaMap = new Map();
    for (const r of created) {
      const tm = preparedTaxonomy.get(r.id);
      if (tm) {
        const savedMeta = taxonomyRepo.upsertRuleMeta(pid, r.id, {
          alarmType: tm.alarmType,
          alarmClass: tm.alarmClass,
          updatedAt: nowIso,
        });
        if (savedMeta) metaMap.set(r.id, savedMeta);
      }
    }
    const enrichedCreated = created.map((r) => ({
      ...r,
      ...resolveRuleTaxonomyMeta(r, metaMap, availClasses, tagTypeMap),
      thresholdText: formatThresholdText(r),
    }));

    forwardAlarmRulesToPg(pid);

    tagBus?.emitEvent?.(pid, {
      category: 'ALARM',
      action: isBulk ? 'ALARM_RULES_BULK_CREATED' : 'ALARM_RULE_CREATED',
      actor,
      source: MANIFEST.id,
      target: isBulk ? `${enrichedCreated.length} rules` : enrichedCreated[0].tagName,
      detail: isBulk
        ? `Created ${enrichedCreated.length} alarm(s)`
        : `Created alarm "${enrichedCreated[0].name}" [${enrichedCreated[0].alarmType}/${enrichedCreated[0].alarmClassName}] on ${enrichedCreated[0].tagName} (${formatThresholdText(enrichedCreated[0])}) [${enrichedCreated[0].enabled ? 'ENABLED' : 'DRAFT'}]`,
      metadata: { count: enrichedCreated.length, ruleIds: enrichedCreated.map((r) => r.id) },
    });

    emitAlarmChange(pid, {
      action: 'RULES_CHANGED',
      eventId: null,
      ruleId: enrichedCreated.length === 1 ? enrichedCreated[0].id : null,
      severity: enrichedCreated.length === 1 ? enrichedCreated[0].severity : null,
      state: null,
      tsMs: Date.now(),
    });

    return isBulk
      ? { count: enrichedCreated.length, rules: enrichedCreated }
      : { rule: enrichedCreated[0] };
  }

  async function updateRule(projectId, ruleId, patch, { actor = 'operator', deviceFilter = null } = {}) {
    const pid = String(projectId || runtimeProjectId || '').trim();
    assertAlarmMutationAllowed(pid);
    const existing = repo.getRuleById(pid, ruleId);
    if (!existing) {
      throw Object.assign(new Error(`Alarm rule "${ruleId}" not found.`), { status: 404 });
    }
    const allowedDeviceTags = await buildAllowedTagSetForDeviceFilter(pid, deviceFilter);
    assertAlarmDeviceAllowed(existing.deviceId, existing.tagName, allowedDeviceTags, deviceFilter);

    const { mappings } = await resolveProjectSnapshotAndMappings(pid);
    const tagTypeMap = new Map(mappings.map((m) => [m.tag, m.dataType]));
    const availClasses = getAvailableClasses(pid);
    const existingMeta = taxonomyRepo.getRuleMeta(pid, ruleId);

    const mergedInput = {
      id: existing.id,
      name: patch?.alarmName !== undefined ? patch.alarmName : (patch?.name !== undefined ? patch.name : existing.name),
      tagName: patch?.tagName !== undefined ? patch.tagName : (patch?.tag !== undefined ? patch.tag : existing.tagName),
      deviceId: patch?.deviceId !== undefined ? patch.deviceId : existing.deviceId,
      operator: patch?.operator !== undefined ? patch.operator : existing.operator,
      threshold: patch?.threshold !== undefined ? patch.threshold : existing.threshold,
      severity: patch?.priority !== undefined ? patch.priority : (patch?.severity !== undefined ? patch.severity : existing.severity),
      deadband: patch?.deadband !== undefined ? patch.deadband : existing.deadband,
      delaySeconds: patch?.delaySeconds !== undefined ? patch.delaySeconds : existing.delaySeconds,
      acknowledgeRequired: patch?.acknowledgeRequired !== undefined ? patch.acknowledgeRequired : existing.acknowledgeRequired,
      enabled: patch?.enabled !== undefined ? Boolean(patch.enabled) : existing.enabled,
    };

    if (entitlements && !isAlarmTagEntitled(pid, mergedInput.tagName)) {
      throw Object.assign(
        new Error(`Tag "${mergedInput.tagName}" is disabled for Alarms.`),
        { status: 403, code: 'TAG_NOT_ENTITLED' }
      );
    }

    const taxCheck = resolveRuleTaxonomyInput(patch || {}, {
      dataType: tagTypeMap.get(mergedInput.tagName) || '',
      operator: mergedInput.operator,
      availableClasses: availClasses,
      existingMeta,
    });
    if (!taxCheck.ok) {
      throw Object.assign(new Error(taxCheck.errors.join(' ')), { status: 400 });
    }

    // Only enforce tag existence when tag is changed or project mappings are loaded
    const tagChanged = mergedInput.tagName !== existing.tagName;
    const check = validateAlarmRuleInput(mergedInput, mappings, {
      requireExistingTag: tagChanged || mappings.length > 0,
      defaultEnabled: existing.enabled,
    });
    if (!check.ok) {
      throw Object.assign(new Error(check.errors.join(' ')), { status: 400 });
    }
    // Phase 6 (HIGH-D / MED-1): Also verify deviceFilter on the UPDATED target deviceId/tagName (prevents retarget bypass!)
    assertAlarmDeviceAllowed(check.rule.deviceId, check.rule.tagName, allowedDeviceTags, deviceFilter);

    const updatedAt = new Date().toISOString();
    const updated = repo.updateRule(pid, ruleId, {
      ...check.rule,
      updatedAt,
    });
    const savedMeta = taxonomyRepo.upsertRuleMeta(pid, ruleId, {
      alarmType: taxCheck.meta.alarmType,
      alarmClass: taxCheck.meta.alarmClass,
      updatedAt,
    });
    const enrichedUpdated = {
      ...updated,
      ...resolveRuleTaxonomyMeta(updated, new Map([[ruleId, savedMeta]]), availClasses, tagTypeMap),
      thresholdText: formatThresholdText(updated),
    };

    clearPendingForRule(pid, ruleId);
    forwardAlarmRulesToPg(pid);

    tagBus?.emitEvent?.(pid, {
      category: 'ALARM',
      action: 'ALARM_RULE_UPDATED',
      actor,
      source: MANIFEST.id,
      target: enrichedUpdated.tagName,
      detail: `Updated alarm "${enrichedUpdated.name}" [${enrichedUpdated.alarmType}/${enrichedUpdated.alarmClassName}] (${formatThresholdText(enrichedUpdated)}) [${enrichedUpdated.enabled ? 'ENABLED' : 'DRAFT'}]`,
      metadata: { ruleId: enrichedUpdated.id, enabled: enrichedUpdated.enabled },
    });

    emitAlarmChange(pid, {
      action: 'RULES_CHANGED',
      eventId: null,
      ruleId: enrichedUpdated.id,
      severity: enrichedUpdated.severity,
      state: null,
      tsMs: Date.now(),
    });

    return enrichedUpdated;
  }

  async function bulkToggleRules(projectId, { ruleIds = [], enabled = false, actor = 'operator', deviceFilter = null } = {}) {
    const pid = String(projectId || runtimeProjectId || '').trim();
    assertAlarmMutationAllowed(pid);
    const cleanIds = [...new Set(ruleIds.map((id) => String(id || '').trim()).filter(Boolean))];
    if (!cleanIds.length) {
      throw Object.assign(new Error('ruleIds must contain at least one rule ID.'), { status: 400 });
    }

    const allowedDeviceTags = await buildAllowedTagSetForDeviceFilter(pid, deviceFilter);
    for (const id of cleanIds) {
      const existingRule = repo.getRuleById(pid, id);
      if (!existingRule) continue;
      assertAlarmDeviceAllowed(existingRule.deviceId, existingRule.tagName, allowedDeviceTags, deviceFilter);
      if (enabled && entitlements && isEntitlementEnforced(pid) && !isAlarmTagEntitled(pid, existingRule.tagName)) {
        throw Object.assign(
          new Error(`Tag "${existingRule.tagName}" is disabled for Alarms.`),
          { status: 403, code: 'TAG_NOT_ENTITLED' }
        );
      }
    }

    const updatedCount = repo.bulkSetRulesEnabled(pid, cleanIds, Boolean(enabled), new Date().toISOString());
    for (const id of cleanIds) {
      clearPendingForRule(pid, id);
    }
    forwardAlarmRulesToPg(pid);

    tagBus?.emitEvent?.(pid, {
      category: 'ALARM',
      action: enabled ? 'ALARM_RULES_BULK_ENABLED' : 'ALARM_RULES_BULK_DISABLED',
      actor,
      source: MANIFEST.id,
      target: `${updatedCount} rules`,
      detail: `${enabled ? 'Enabled' : 'Disabled'} ${updatedCount} alarm rule(s)`,
      metadata: { ruleIds: cleanIds, enabled: Boolean(enabled), updatedCount },
    });

    emitAlarmChange(pid, {
      action: 'RULES_CHANGED',
      eventId: null,
      ruleId: cleanIds.length === 1 ? cleanIds[0] : null,
      severity: null,
      state: null,
      tsMs: Date.now(),
    });

    return { updatedCount, enabled: Boolean(enabled) };
  }

  async function deleteRule(projectId, ruleId, { actor = 'operator', deviceFilter = null } = {}) {
    const pid = String(projectId || runtimeProjectId || '').trim();
    assertAlarmMutationAllowed(pid);
    const existing = repo.getRuleById(pid, ruleId);
    if (!existing) {
      throw Object.assign(new Error(`Alarm rule "${ruleId}" not found.`), { status: 404 });
    }
    if (typeof deviceFilter === 'function') {
      const allowedDeviceTags = await buildAllowedTagSetForDeviceFilter(pid, deviceFilter);
      assertAlarmDeviceAllowed(existing.deviceId, existing.tagName, allowedDeviceTags, deviceFilter);
    }

    const clearedActive = repo.clearActiveEventsByRule(pid, ruleId, Date.now());
    const deleted = repo.deleteRule(pid, ruleId);
    taxonomyRepo.deleteRuleMeta(pid, ruleId);
    clearPendingForRule(pid, ruleId);
    if (clearedActive > 0) {
      forwardAlarmTransitionToPg(pid, {
        ruleId: existing.id,
        ruleName: existing.name,
        tagName: existing.tagName,
        operator: existing.operator,
        threshold: existing.threshold,
        priority: existing.severity,
        transition: 'CLEAR',
        tsMs: Date.now(),
      });
    }
    forwardAlarmRulesToPg(pid);

    tagBus?.emitEvent?.(pid, {
      category: 'ALARM',
      action: 'ALARM_RULE_DELETED',
      actor,
      source: MANIFEST.id,
      target: existing.tagName,
      detail: `Deleted alarm rule "${existing.name}" (${existing.tagName})`,
      metadata: { ruleId, clearedActive },
    });

    emitAlarmChange(pid, {
      action: 'RULES_CHANGED',
      eventId: null,
      ruleId: existing.id,
      severity: existing.severity,
      state: clearedActive > 0 ? ALARM_STATES.CLEARED : null,
      tsMs: Date.now(),
    });

    return { deleted, ruleId, clearedActive };
  }

  const listAlarmClasses = (projectId) => alarmClassUseCase.listClasses(String(projectId || runtimeProjectId || '').trim());
  const createAlarmClass = (projectId, payload, opts) => alarmClassUseCase.createClass(String(projectId || runtimeProjectId || '').trim(), payload, opts);
  const deleteAlarmClass = (projectId, classId, opts) => alarmClassUseCase.deleteClass(String(projectId || runtimeProjectId || '').trim(), classId, opts);
  const listReportTemplates = (projectId) => reportTemplateUseCase.listTemplates(String(projectId || runtimeProjectId || '').trim());
  const saveReportTemplate = (projectId, payload, opts) => reportTemplateUseCase.saveTemplate(String(projectId || runtimeProjectId || '').trim(), payload, opts);
  const deleteReportTemplate = (projectId, templateId, opts) => reportTemplateUseCase.deleteTemplate(String(projectId || runtimeProjectId || '').trim(), templateId, opts);

  const service = {
    subscribe,
    getSummary,
    getActiveAlarmCount,
    getUnackAlarmCount,
    listEvents,
    exportReport,
    exportEventsCsv,
    ackEvent,
    ackEventsBulk,
    shelveEvent,
    unshelveEvent,
    listProjectTags,
    getTags: listProjectTags,
    listAlarmClasses,
    createAlarmClass,
    deleteAlarmClass,
    listReportTemplates,
    saveReportTemplate,
    deleteReportTemplate,
    listRules,
    createRules,
    updateRule,
    bulkToggleRules,
    deleteRule,
    syncRulesFromConfig,
    evaluateFrame,
  };

  const handleHttp = createAlarmsHttpHandler(service);

  return {
    id: MANIFEST.id,
    manifest: MANIFEST,
    async start() {
      if (tagBus && typeof tagBus.on === 'function') {
        if (!frameListener) {
          frameListener = ({ projectId, frame }) => {
            try {
              evaluateFrame(projectId, frame);
            } catch {
              // Never allow alarm evaluation error to crash telemetry bus
            }
          };
          tagBus.on('frame', frameListener);
        }

        if (!auditListener) {
          auditListener = (evt) => {
            if (evt?.action === 'FEATURE_CONFIG_SAVED' && evt?.projectId) {
              try {
                syncRulesFromConfig(evt.projectId, { force: true });
              } catch {
                // Non-fatal sync error
              }
            }
          };
          tagBus.on('audit', auditListener);
        }

        if (!entitlementListener) {
          entitlementListener = (evt) => {
            const pid = String(evt?.projectId || '').trim();
            if (!pid) return;
            try {
              syncedRevisions.delete(pid);
              syncRulesFromConfig(pid, { force: true });
              const enabledRules = repo.listEnabledRules(pid);
              for (const rule of enabledRules) {
                if (!isAlarmTagEntitled(pid, rule.tagName)) {
                  clearPendingForRule(pid, rule.id);
                }
              }
            } catch {
              // Non-fatal entitlement refresh error
            }
          };
          tagBus.on('entitlement-updated', entitlementListener);
        }
      }

      if (!shelveTimer) {
        shelveTimer = setInterval(() => {
          try {
            processExpiredShelves(null, Date.now());
          } catch {
            // Non-fatal expiration tick
          }
        }, 5000);
        shelveTimer.unref?.();
      }
    },
    async stop() {
      if (tagBus && typeof tagBus.off === 'function') {
        if (frameListener) {
          tagBus.off('frame', frameListener);
          frameListener = null;
        }
        if (auditListener) {
          tagBus.off('audit', auditListener);
          auditListener = null;
        }
        if (entitlementListener) {
          tagBus.off('entitlement-updated', entitlementListener);
          entitlementListener = null;
        }
      }
      if (shelveTimer) {
        clearInterval(shelveTimer);
        shelveTimer = null;
      }
      const shutdownTs = Date.now();
      for (const [pid, listeners] of [...alarmSubscribers.entries()]) {
        const shutdownEvt = {
          projectId: pid,
          action: 'SHUTDOWN',
          eventId: null,
          ruleId: null,
          severity: null,
          state: null,
          tsMs: shutdownTs,
        };
        for (const listener of [...listeners]) {
          try {
            listener(shutdownEvt);
          } catch {
            // Ignore broken listener during shutdown
          }
        }
      }
      alarmSubscribers.clear();
      pendingStateMap.clear();
    },
    handleHttp,
    subscribe,
    getSummary,
    getActiveAlarmCount,
    getUnackAlarmCount,
    syncRulesFromConfig,
    evaluateFrame,
    listAlarmClasses,
    createAlarmClass,
    deleteAlarmClass,
    listReportTemplates,
    saveReportTemplate,
    deleteReportTemplate,
    listRules,
    createRules,
    updateRule,
    bulkToggleRules,
    deleteRule,
    listEvents,
    exportReport,
    exportEventsCsv,
    ackEvent,
    ackEventsBulk,
    shelveEvent,
    unshelveEvent,
    listProjectTags,
    getTags: listProjectTags,
  };
}
