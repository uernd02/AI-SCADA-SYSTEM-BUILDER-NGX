// Application use-case for Dynamic Alarm Report Templates (list, save/update, delete).
// Strictly depends only on pure domain & port contract — zero node:sqlite, zero node:http.

import { validateReportTemplateInput } from '../domain/reportColumnsDomain.mjs';
import { assertAlarmPortContract } from '../ports/alarmPorts.mjs';

/**
 * Create the Dynamic Alarm Report Template use-case.
 *
 * @param {{
 *   reportTemplateRepo: Record<string, Function>,
 *   assertMutationAllowed?: (projectId: string) => void,
 *   emitChange?: (projectId: string, payload: Record<string, any>) => void,
 *   emitAudit?: (projectId: string, payload: Record<string, any>) => void,
 * }} deps
 */
export function createReportTemplateUseCase({
  reportTemplateRepo,
  assertMutationAllowed = () => {},
  emitChange = () => {},
  emitAudit = () => {},
} = {}) {
  assertAlarmPortContract('reportTemplateRepo', reportTemplateRepo);

  function listTemplates(projectId) {
    const pid = String(projectId || '').trim();
    return {
      projectId: pid,
      items: reportTemplateRepo.listTemplates(pid),
    };
  }

  function saveTemplate(projectId, payload, { actor = 'operator' } = {}) {
    const pid = String(projectId || '').trim();
    assertMutationAllowed(pid);

    const existing = reportTemplateRepo.listTemplates(pid);
    const check = validateReportTemplateInput(payload, existing);
    if (!check.ok || !check.template) {
      throw Object.assign(new Error(check.errors.join(' ')), {
        status: 400,
        code: 'INVALID_REPORT_TEMPLATE',
        validationErrors: check.errors,
      });
    }

    const nowIso = new Date().toISOString();
    const saved = reportTemplateRepo.saveTemplate(pid, {
      ...check.template,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    emitAudit(pid, {
      category: 'ALARM',
      action: 'ALARM_REPORT_TEMPLATE_SAVED',
      actor,
      target: saved.name,
      detail: `Saved dynamic alarm report template "${saved.name}" (${saved.columns.length} columns)`,
      metadata: { templateId: saved.id, columnCount: saved.columns.length },
    });

    emitChange(pid, {
      action: 'REPORT_TEMPLATES_CHANGED',
      eventId: null,
      ruleId: null,
      severity: null,
      state: null,
      tsMs: Date.now(),
    });

    return {
      template: saved,
      items: listTemplates(pid).items,
    };
  }

  function deleteTemplate(projectId, templateId, { actor = 'operator' } = {}) {
    const pid = String(projectId || '').trim();
    assertMutationAllowed(pid);

    const tid = String(templateId || '').trim().toLowerCase();
    if (!tid) {
      throw Object.assign(new Error('Report template ID is required.'), { status: 400 });
    }

    const existing = reportTemplateRepo.getTemplateById(pid, tid);
    if (!existing) {
      throw Object.assign(new Error(`Report template "${tid}" not found.`), { status: 404 });
    }

    const deleted = reportTemplateRepo.deleteTemplate(pid, tid);

    emitAudit(pid, {
      category: 'ALARM',
      action: 'ALARM_REPORT_TEMPLATE_DELETED',
      actor,
      target: existing.name,
      detail: `Deleted dynamic alarm report template "${existing.name}" (${tid})`,
      metadata: { templateId: tid },
    });

    emitChange(pid, {
      action: 'REPORT_TEMPLATES_CHANGED',
      eventId: null,
      ruleId: null,
      severity: null,
      state: null,
      tsMs: Date.now(),
    });

    return {
      deleted,
      templateId: tid,
      items: listTemplates(pid).items,
    };
  }

  return {
    listTemplates,
    saveTemplate,
    deleteTemplate,
  };
}
