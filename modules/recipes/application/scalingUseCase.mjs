// Application use-case: Proportional batch / formula scaling for recipes.
// Depends ONLY on pure domain logic and injected repository / port / helper contracts.

import { computeRecipeDiff, validateRecipePayload } from '../domain.mjs';
import { computeScaledRecipeValues } from '../domain/scalingDomain.mjs';

/**
 * Create the batch scaling use-case handlers.
 */
export function createScalingUseCase({ repository, ports, helpers }) {
  const {
    createError,
    randomId,
    requirePermission,
    requireProjectId,
    guardPayloadInput,
    collectTagsContext,
    assertTemplateTagsEntitledAndWritable,
  } = helpers;

  async function previewScale(projectId, recipeId, payload = {}, auth = {}) {
    requirePermission(auth, 'read');
    guardPayloadInput(payload);
    const pid = requireProjectId(projectId ?? payload.projectId);
    const rid = String(recipeId || '').trim();

    const recipe = repository.getRecipe(pid, rid);
    if (!recipe) {
      throw createError(404, `Recipe "${rid}" not found.`, { code: 'RECIPE_NOT_FOUND' });
    }
    const template = repository.getTemplate(pid, recipe.templateId);
    if (!template) {
      throw createError(404, `Recipe template "${recipe.templateId}" not found.`, { code: 'TEMPLATE_NOT_FOUND' });
    }

    const ctx = await collectTagsContext(pid, { deviceFilter: auth.deviceFilter });
    const scalingInput = payload.scaling && typeof payload.scaling === 'object' ? payload.scaling : payload;

    const scaled = computeScaledRecipeValues({
      template,
      recipe,
      scaling: scalingInput,
      writableTagMap: ctx.writableTagMap,
    });

    const virtualRecipe = {
      ...recipe,
      values: scaled.values,
      valuesMap: Object.fromEntries(scaled.values.map((v) => [v.paramKey, v.value])),
    };
    const diff = computeRecipeDiff(template, virtualRecipe, ctx.allTagMap);

    return {
      ok: true,
      projectId: pid,
      template,
      recipe,
      scaling: scaled,
      diff,
    };
  }

  async function saveScaledRecipe(projectId, recipeId, payload = {}, auth = {}) {
    const { actor, role } = requirePermission(auth, 'manage_recipes');
    guardPayloadInput(payload);
    const pid = requireProjectId(projectId ?? payload.projectId);
    const rid = String(recipeId || '').trim();

    const recipe = repository.getRecipe(pid, rid);
    if (!recipe) {
      throw createError(404, `Recipe "${rid}" not found.`, { code: 'RECIPE_NOT_FOUND' });
    }
    const template = repository.getTemplate(pid, recipe.templateId);
    if (!template) {
      throw createError(404, `Recipe template "${recipe.templateId}" not found.`, { code: 'TEMPLATE_NOT_FOUND' });
    }

    const ctx = await collectTagsContext(pid, { deviceFilter: auth.deviceFilter });
    assertTemplateTagsEntitledAndWritable(ctx, template);

    const scalingInput = payload.scaling && typeof payload.scaling === 'object' ? payload.scaling : payload;
    const scaled = computeScaledRecipeValues({
      template,
      recipe,
      scaling: scalingInput,
      writableTagMap: ctx.writableTagMap,
    });
    if (!scaled.ok) {
      throw createError(400, `Scaling validation failed: ${scaled.errors.join(' ')}`, {
        code: 'INVALID_SCALING',
        errors: scaled.errors,
        scaling: scaled,
      });
    }

    const scaleSuffix = scaled.baseBatchSize && scaled.targetBatchSize
      ? `${scaled.targetBatchSize} (from ${scaled.baseBatchSize}, x${scaled.scaleFactor})`
      : `x${scaled.scaleFactor}`;

    const nextName = String(payload.name || '').trim() || `${recipe.name} (${scaleSuffix})`;
    const nextCode = String(payload.code || '').trim() || (recipe.code ? `${recipe.code}-S` : '');
    const nextDesc = String(payload.description || '').trim() || recipe.description || '';
    const scaleNote = `Scaled from "${recipe.name}" v${recipe.version} [factor=${scaled.scaleFactor}${scaled.baseBatchSize && scaled.targetBatchSize ? `, batch ${scaled.baseBatchSize}->${scaled.targetBatchSize}` : ''}].`;
    const nextNotes = payload.notes
      ? `${String(payload.notes).trim()}\n${scaleNote}`.slice(0, 1000)
      : scaleNote.slice(0, 1000);

    const validation = validateRecipePayload(
      {
        name: nextName.slice(0, 120),
        code: nextCode.slice(0, 64),
        description: nextDesc.slice(0, 500),
        notes: nextNotes,
        values: scaled.values,
      },
      template,
      { writableTagMap: ctx.writableTagMap, useDefaults: false }
    );
    if (!validation.ok) {
      throw createError(400, validation.errors.join(' '), {
        code: 'INVALID_SCALED_RECIPE',
        errors: validation.errors,
      });
    }

    const norm = validation.normalized;
    const nowIso = new Date().toISOString();
    const created = repository.createRecipe({
      id: randomId(),
      projectId: pid,
      templateId: template.id,
      name: norm.name,
      code: norm.code,
      autoVersion: true,
      status: 'DRAFT',
      description: norm.description,
      notes: norm.notes,
      parentRecipeId: recipe.id,
      createdBy: actor,
      updatedBy: actor,
      approvedBy: null,
      approvedAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      values: norm.values,
    });

    ports.audit.emit(pid, {
      category: 'CONFIG',
      action: 'RECIPE_SCALED_CREATED',
      severity: 'INFO',
      actor,
      target: created.name,
      detail: `Created scaled DRAFT recipe "${created.name}" v${created.version} from "${recipe.name}" v${recipe.version} (x${scaled.scaleFactor})`,
      metadata: {
        sourceRecipeId: recipe.id,
        recipeId: created.id,
        templateId: template.id,
        scaleFactor: scaled.scaleFactor,
        baseBatchSize: scaled.baseBatchSize,
        targetBatchSize: scaled.targetBatchSize,
        role,
      },
    });

    return {
      ok: true,
      recipe: created,
      scaling: scaled,
    };
  }

  return {
    previewScale,
    saveScaledRecipe,
  };
}
