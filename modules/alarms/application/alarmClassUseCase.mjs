// Application use-case for Alarm Class management (built-in Error/Warning/Ack/Unack + custom classes).
// Strictly depends only on pure domain & port contract — zero node:sqlite, zero node:http.

import {
  BUILTIN_ALARM_CLASS_IDS,
  mergeAlarmClasses,
  validateCustomAlarmClassInput,
} from '../domain/alarmTaxonomyDomain.mjs';
import { assertAlarmPortContract } from '../ports/alarmPorts.mjs';

/**
 * Create the Alarm Class management use-case.
 *
 * @param {{
 *   taxonomyRepo: Record<string, Function>,
 *   assertMutationAllowed?: (projectId: string) => void,
 *   emitChange?: (projectId: string, payload: Record<string, any>) => void,
 *   emitAudit?: (projectId: string, payload: Record<string, any>) => void,
 * }} deps
 */
export function createAlarmClassUseCase({
  taxonomyRepo,
  assertMutationAllowed = () => {},
  emitChange = () => {},
  emitAudit = () => {},
} = {}) {
  assertAlarmPortContract('taxonomyRepo', taxonomyRepo);

  function listClasses(projectId) {
    const pid = String(projectId || '').trim();
    const custom = taxonomyRepo.listCustomClasses(pid);
    const items = mergeAlarmClasses(custom);
    return {
      projectId: pid,
      items,
      builtinCount: items.filter((c) => c.builtin).length,
      customCount: items.filter((c) => !c.builtin).length,
    };
  }

  function createClass(projectId, payload, { actor = 'operator' } = {}) {
    const pid = String(projectId || '').trim();
    assertMutationAllowed(pid);

    const existingCustom = taxonomyRepo.listCustomClasses(pid);
    const check = validateCustomAlarmClassInput(payload, existingCustom);
    if (!check.ok || !check.alarmClass) {
      throw Object.assign(new Error(check.errors.join(' ')), {
        status: 400,
        code: 'INVALID_ALARM_CLASS',
        validationErrors: check.errors,
      });
    }

    const nowIso = new Date().toISOString();
    const created = taxonomyRepo.createCustomClass(pid, {
      ...check.alarmClass,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    emitAudit(pid, {
      category: 'ALARM',
      action: 'ALARM_CLASS_CREATED',
      actor,
      target: created.name,
      detail: `Created custom alarm class "${created.name}" (color=${created.color}, ackRequired=${created.acknowledgeRequired})`,
      metadata: { classId: created.id, color: created.color, acknowledgeRequired: created.acknowledgeRequired },
    });

    emitChange(pid, {
      action: 'CLASSES_CHANGED',
      eventId: null,
      ruleId: null,
      severity: null,
      state: null,
      tsMs: Date.now(),
    });

    return {
      alarmClass: created,
      items: listClasses(pid).items,
    };
  }

  function deleteClass(projectId, classId, { actor = 'operator' } = {}) {
    const pid = String(projectId || '').trim();
    assertMutationAllowed(pid);

    const cid = String(classId || '').trim().toLowerCase();
    if (!cid) {
      throw Object.assign(new Error('Alarm class ID is required.'), { status: 400 });
    }
    if (BUILTIN_ALARM_CLASS_IDS.has(cid)) {
      throw Object.assign(
        new Error(`Built-in alarm class "${cid}" cannot be deleted.`),
        { status: 409, code: 'BUILTIN_CLASS_PROTECTED' }
      );
    }

    const existing = taxonomyRepo.getCustomClassById(pid, cid);
    if (!existing) {
      throw Object.assign(new Error(`Custom alarm class "${cid}" not found.`), { status: 404 });
    }

    const inUseCount = taxonomyRepo.countRulesUsingClass(pid, cid);
    if (inUseCount > 0) {
      throw Object.assign(
        new Error(`Alarm class "${existing.name}" is used by ${inUseCount} configured alarm(s). Reassign them first.`),
        { status: 409, code: 'ALARM_CLASS_IN_USE', inUseCount }
      );
    }

    const deleted = taxonomyRepo.deleteCustomClass(pid, cid);

    emitAudit(pid, {
      category: 'ALARM',
      action: 'ALARM_CLASS_DELETED',
      actor,
      target: existing.name,
      detail: `Deleted custom alarm class "${existing.name}" (${cid})`,
      metadata: { classId: cid },
    });

    emitChange(pid, {
      action: 'CLASSES_CHANGED',
      eventId: null,
      ruleId: null,
      severity: null,
      state: null,
      tsMs: Date.now(),
    });

    return {
      deleted,
      classId: cid,
      items: listClasses(pid).items,
    };
  }

  return {
    listClasses,
    createClass,
    deleteClass,
  };
}
