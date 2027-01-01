// Application Service for Reusable Editable Plant Templates (orchestration + RBAC).
// Single source of truth for REST and MCP operations on plant_templates.

import { createHttpError } from '../../_core/httpUtils.mjs';
import { validatePlantTemplateInput } from '../domain/plantTemplates.mjs';

const READONLY_ROLES = Object.freeze(new Set(['viewer', 'readonly', 'read-only', 'guest']));

function assertCanMutate(ctx) {
  if (!ctx || typeof ctx !== 'object') return;
  if (ctx.authenticated === false) {
    throw createHttpError(401, 'Authentication required to modify plant templates.', {
      code: 'UNAUTHORIZED',
    });
  }
  const role = String(ctx.role || '').trim().toLowerCase();
  if (role && READONLY_ROLES.has(role)) {
    throw createHttpError(403, 'Forbidden: read-only role cannot modify plant templates.', {
      code: 'FORBIDDEN',
    });
  }
}

/**
 * Create the Plant Templates service.
 *
 * @param {{ repository: any }} deps
 */
export function createTemplateService({ repository }) {
  function listTemplates({ category = '', q = '', limit = 250, offset = 0 } = {}) {
    return repository.listTemplates({ category, q, limit, offset });
  }

  function getTemplate(idOrSlug) {
    const template = repository.getTemplate(idOrSlug);
    if (!template) {
      throw createHttpError(404, `Plant template "${idOrSlug}" not found.`, {
        code: 'TEMPLATE_NOT_FOUND',
      });
    }
    return template;
  }

  function createTemplate(payload, ctx = undefined) {
    assertCanMutate(ctx);
    const validated = validatePlantTemplateInput(payload, { partial: false });
    return repository.createTemplate(validated);
  }

  function updateTemplate(idOrSlug, payload, ctx = undefined) {
    assertCanMutate(ctx);
    const validatedPatch = validatePlantTemplateInput(payload, { partial: true });
    return repository.updateTemplate(idOrSlug, validatedPatch);
  }

  function deleteTemplate(idOrSlug, ctx = undefined) {
    assertCanMutate(ctx);
    return repository.deleteTemplate(idOrSlug);
  }

  return {
    listTemplates,
    getTemplate,
    createTemplate,
    updateTemplate,
    deleteTemplate,
  };
}
