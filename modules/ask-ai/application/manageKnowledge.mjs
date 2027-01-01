// Pure Ask AI Tag Knowledge Management Use Cases.
// Imports ONLY domain/ and ports/ — ZERO DB, HTTP, or adapter imports.
// Zero artificial 50-tag cap: paginated across ALL entitled project tags.

import { AskAiError, optionalText } from '../domain/errors.mjs';
import { assertAdmin, assertOperationPermitted } from '../domain/policy.mjs';
import { assertAuditPort } from '../ports/auditPort.mjs';
import { assertDataPort } from '../ports/dataPort.mjs';

/**
 * List paginated tag knowledge across ALL entitled project tags (zero 50-tag cap).
 */
export async function listTagKnowledge({
  dataPort,
  projectId,
  actor,
  query = {},
}) {
  assertDataPort(dataPort);
  assertOperationPermitted(actor, 'knowledge');

  const scope = await dataPort.getEntitledScope(projectId, actor);
  const rawLimit = Number(query?.limit ?? 200);
  const limit = Number.isInteger(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, 5000) : 200;
  const rawOffset = Number(query?.offset ?? 0);
  const offset = Number.isInteger(rawOffset) && rawOffset >= 0 ? rawOffset : 0;
  const search = optionalText(query?.search, 500, 'Search query') || null;

  const result = await dataPort.listTagKnowledge(projectId, {
    allowedTagIds: scope.allowedTagIds,
    allowedTagKeys: scope.allowedTagKeys,
    search,
    limit,
    offset,
  });

  return {
    items: result.items || [],
    total: Number(result.total ?? 0),
    limit,
    offset,
    totalEntitledTagCount: scope.totalEntitledTagCount,
  };
}

/**
 * Upsert engineering_notes and operational_context for a project tag.
 * Admin-only.
 */
export async function saveTagKnowledge({
  dataPort,
  auditPort = null,
  projectId,
  actor,
  input,
}) {
  assertDataPort(dataPort);
  if (auditPort) assertAuditPort(auditPort);
  assertAdmin(actor, 'manage Ask AI tag knowledge');

  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new AskAiError('INVALID_INPUT', 'Tag knowledge payload must be a JSON object.', 400);
  }

  const rawTagId = input.tagId ?? input.tag_id;
  const tagId = rawTagId !== undefined && rawTagId !== null && rawTagId !== '' ? Number(rawTagId) : null;
  const rawTagKey = input.tagKey ?? input.tag_key ?? input.tag;
  const tagKey = typeof rawTagKey === 'string' && rawTagKey.trim() ? rawTagKey.trim().slice(0, 240) : null;

  if ((tagId === null || !Number.isInteger(tagId) || tagId <= 0) && !tagKey) {
    throw new AskAiError('INVALID_TAG', 'A valid positive tagId or non-empty tagKey is required.', 400);
  }

  const engineeringNotes = optionalText(
    input.engineeringNotes ?? input.engineering_notes ?? input.notes ?? '',
    4000,
    'Engineering notes',
  );
  const operationalContext = optionalText(
    input.operationalContext ?? input.operational_context ?? '',
    4000,
    'Operational context',
  );

  const saved = await dataPort.upsertTagKnowledge(projectId, {
    tagId: tagId && Number.isInteger(tagId) && tagId > 0 ? tagId : null,
    tagKey,
    engineeringNotes,
    operationalContext,
    updatedAtMs: Date.now(),
  });

  if (auditPort) {
    await auditPort.record({
      projectId,
      actor,
      action: 'ASK_AI_KNOWLEDGE_SAVED',
      result: 'SUCCESS',
      detail: `Saved tag knowledge for ${saved.tagKey || `tagId:${saved.tagId}`}.`,
      metadata: {
        tagId: saved.tagId ?? null,
        tagKey: saved.tagKey ?? tagKey ?? null,
        notesLength: engineeringNotes.length,
        contextLength: operationalContext.length,
      },
    });
  }

  return {
    knowledge: saved,
    message: 'Tag knowledge saved. Retrieval refreshes immediately on the next question.',
  };
}
