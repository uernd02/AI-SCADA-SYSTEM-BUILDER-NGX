// Application use-case: Side-by-side Recipe-to-Recipe / Version-to-Version comparison.
// Depends ONLY on pure domain logic and injected repository / helper contracts.

import { computeRecipeToRecipeDiff } from '../domain/versionDiffDomain.mjs';

/**
 * Create the compare-recipes use-case handler.
 */
export function createCompareRecipesUseCase({ repository, helpers }) {
  const { createError, requirePermission, requireProjectId } = helpers;

  function compareRecipes(projectId, { leftRecipeId, rightRecipeId } = {}, auth = {}) {
    requirePermission(auth, 'read');
    const pid = requireProjectId(projectId);
    const leftId = String(leftRecipeId || '').trim();
    const rightId = String(rightRecipeId || '').trim();

    if (!leftId || !rightId) {
      throw createError(400, 'Both leftRecipeId and rightRecipeId are required.', {
        code: 'MISSING_COMPARE_IDS',
      });
    }

    const leftRecipe = repository.getRecipe(pid, leftId);
    if (!leftRecipe) {
      throw createError(404, `Left recipe "${leftId}" not found.`, { code: 'RECIPE_NOT_FOUND' });
    }
    const rightRecipe = repository.getRecipe(pid, rightId);
    if (!rightRecipe) {
      throw createError(404, `Right recipe "${rightId}" not found.`, { code: 'RECIPE_NOT_FOUND' });
    }

    if (leftRecipe.templateId !== rightRecipe.templateId) {
      throw createError(400, 'Cannot compare recipes belonging to different templates.', {
        code: 'TEMPLATE_MISMATCH',
      });
    }

    const template = repository.getTemplate(pid, leftRecipe.templateId);
    if (!template) {
      throw createError(404, `Recipe template "${leftRecipe.templateId}" not found.`, {
        code: 'TEMPLATE_NOT_FOUND',
      });
    }

    const diff = computeRecipeToRecipeDiff(template, leftRecipe, rightRecipe);
    if (!diff.ok) {
      throw createError(400, diff.error || 'Comparison failed.', { code: 'COMPARE_FAILED' });
    }

    return diff;
  }

  return { compareRecipes };
}
