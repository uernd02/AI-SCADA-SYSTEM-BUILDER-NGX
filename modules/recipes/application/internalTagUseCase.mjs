// Application use-case: Recipe <Internal tag> lifecycle & live memory writes.
// Depends ONLY on pure domain logic and injected repository / port / helper contracts.

import {
  coerceInternalTagWriteValue,
  validateInternalTagPayload,
} from '../domain/internalTagDomain.mjs';

/**
 * Create the internal-tags application use-case handlers.
 */
export function createInternalTagUseCase({ repository, internalTagRepo, ports, helpers }) {
  const {
    createError,
    randomId,
    requirePermission,
    requireProjectId,
    guardPayloadInput,
    collectTagsContext,
  } = helpers;

  function listInternalTags(projectId, auth = {}) {
    requirePermission(auth, 'read');
    const pid = requireProjectId(projectId);
    const items = internalTagRepo.listByProject(pid);
    return {
      ok: true,
      projectId: pid,
      items,
    };
  }

  async function createInternalTag(projectId, payload = {}, auth = {}) {
    const { actor, role } = requirePermission(auth, 'manage_templates');
    guardPayloadInput(payload);
    const pid = requireProjectId(projectId ?? payload.projectId);

    const validation = validateInternalTagPayload(payload);
    if (!validation.ok) {
      throw createError(400, validation.errors.join(' '), {
        code: 'INVALID_INTERNAL_TAG',
        errors: validation.errors,
      });
    }

    const norm = validation.normalized;
    const ctx = await collectTagsContext(pid);
    const existingLive = ctx.allTagMap.get(norm.tagName);
    if (existingLive && !existingLive.isInternal) {
      throw createError(
        409,
        `Tag name "${norm.tagName}" conflicts with an existing physical PLC tag in this project.`,
        { code: 'TAG_NAME_CONFLICT', tagName: norm.tagName }
      );
    }

    const dupInternal = internalTagRepo.getByName(pid, norm.tagName);
    if (dupInternal) {
      throw createError(
        409,
        `An internal tag named "${norm.tagName}" already exists in this project.`,
        { code: 'INTERNAL_TAG_CONFLICT', tagName: norm.tagName }
      );
    }

    const nowIso = new Date().toISOString();
    const created = internalTagRepo.create({
      id: randomId(),
      projectId: pid,
      ...norm,
      createdBy: actor,
      updatedBy: actor,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    ports.audit.emit(pid, {
      category: 'CONFIG',
      action: 'RECIPE_INTERNAL_TAG_CREATED',
      severity: 'INFO',
      actor,
      target: created.tagName,
      detail: `Created <Internal tag> "${created.tagName}" (${created.dataType}, initial=${JSON.stringify(created.currentValue)})`,
      metadata: { internalTagId: created.id, dataType: created.dataType, role },
    });

    return { ok: true, item: created };
  }

  async function updateInternalTag(projectId, tagId, payload = {}, auth = {}) {
    const { actor, role } = requirePermission(auth, 'manage_templates');
    guardPayloadInput(payload);
    const pid = requireProjectId(projectId ?? payload.projectId);
    const tid = String(tagId || '').trim();

    const existing = internalTagRepo.getById(pid, tid);
    if (!existing) {
      throw createError(404, `Internal tag "${tid}" not found.`, { code: 'INTERNAL_TAG_NOT_FOUND' });
    }

    const merged = {
      tagName: payload.tagName !== undefined ? payload.tagName : existing.tagName,
      dataType: payload.dataType !== undefined ? payload.dataType : existing.dataType,
      unit: payload.unit !== undefined ? payload.unit : existing.unit,
      description: payload.description !== undefined ? payload.description : existing.description,
      minValue: payload.minValue !== undefined ? payload.minValue : existing.minValue,
      maxValue: payload.maxValue !== undefined ? payload.maxValue : existing.maxValue,
      currentValue: payload.currentValue !== undefined ? payload.currentValue : existing.currentValue,
    };

    const validation = validateInternalTagPayload(merged);
    if (!validation.ok) {
      throw createError(400, validation.errors.join(' '), {
        code: 'INVALID_INTERNAL_TAG',
        errors: validation.errors,
      });
    }

    const norm = validation.normalized;
    if (norm.tagName !== existing.tagName) {
      const ctx = await collectTagsContext(pid);
      const existingLive = ctx.allTagMap.get(norm.tagName);
      if (existingLive && !existingLive.isInternal) {
        throw createError(
          409,
          `Tag name "${norm.tagName}" conflicts with an existing physical PLC tag.`,
          { code: 'TAG_NAME_CONFLICT', tagName: norm.tagName }
        );
      }
      const dup = internalTagRepo.getByName(pid, norm.tagName);
      if (dup && dup.id !== existing.id) {
        throw createError(
          409,
          `An internal tag named "${norm.tagName}" already exists.`,
          { code: 'INTERNAL_TAG_CONFLICT', tagName: norm.tagName }
        );
      }
    }

    const updated = internalTagRepo.update(pid, tid, {
      ...norm,
      updatedBy: actor,
      updatedAt: new Date().toISOString(),
    });

    ports.audit.emit(pid, {
      category: 'CONFIG',
      action: 'RECIPE_INTERNAL_TAG_UPDATED',
      severity: 'INFO',
      actor,
      target: updated.tagName,
      detail: `Updated <Internal tag> "${updated.tagName}" (${updated.dataType})`,
      metadata: { internalTagId: updated.id, role },
    });

    return { ok: true, item: updated };
  }

  function writeInternalTagValue(projectId, tagNameOrId, payload = {}, auth = {}) {
    const { actor, role } = requirePermission(auth, 'download');
    guardPayloadInput(payload);
    const pid = requireProjectId(projectId ?? payload.projectId);
    const key = String(tagNameOrId || '').trim();

    const record = internalTagRepo.getById(pid, key) || internalTagRepo.getByName(pid, key);
    if (!record) {
      throw createError(404, `Internal tag "${key}" not found.`, { code: 'INTERNAL_TAG_NOT_FOUND' });
    }

    const check = coerceInternalTagWriteValue(payload.value, record);
    if (!check.ok) {
      throw createError(400, check.error, { code: 'INVALID_INTERNAL_TAG_VALUE' });
    }

    const updated = internalTagRepo.writeValue(pid, record.id, check.value, actor, new Date().toISOString());

    ports.audit.emit(pid, {
      category: 'WRITE',
      action: 'RECIPE_INTERNAL_TAG_WRITTEN',
      severity: 'INFO',
      actor,
      target: updated.tagName,
      detail: `Wrote <Internal tag> "${updated.tagName}" = ${JSON.stringify(updated.currentValue)}`,
      metadata: { internalTagId: updated.id, value: updated.currentValue, role },
    });

    return { ok: true, item: updated };
  }

  function deleteInternalTag(projectId, tagId, auth = {}) {
    const { actor, role } = requirePermission(auth, 'manage_templates');
    const pid = requireProjectId(projectId);
    const tid = String(tagId || '').trim();

    const existing = internalTagRepo.getById(pid, tid);
    if (!existing) {
      throw createError(404, `Internal tag "${tid}" not found.`, { code: 'INTERNAL_TAG_NOT_FOUND' });
    }

    // Prevent deleting an internal tag still bound to a recipe template
    const templates = repository.listTemplates(pid);
    const refs = templates.filter((tpl) =>
      (tpl.parameters || []).some((p) => p.tagName === existing.tagName)
    );
    if (refs.length > 0) {
      throw createError(
        409,
        `Cannot delete internal tag "${existing.tagName}" because it is used by template(s): ${refs.map((r) => r.name).join(', ')}.`,
        { code: 'INTERNAL_TAG_IN_USE', templates: refs.map((r) => r.name) }
      );
    }

    const deleted = internalTagRepo.remove(pid, tid);

    ports.audit.emit(pid, {
      category: 'CONFIG',
      action: 'RECIPE_INTERNAL_TAG_DELETED',
      severity: 'WARN',
      actor,
      target: existing.tagName,
      detail: `Deleted <Internal tag> "${existing.tagName}"`,
      metadata: { internalTagId: tid, role },
    });

    return { ok: true, deleted, id: tid };
  }

  return {
    listInternalTags,
    createInternalTag,
    updateInternalTag,
    writeInternalTagValue,
    deleteInternalTag,
  };
}
