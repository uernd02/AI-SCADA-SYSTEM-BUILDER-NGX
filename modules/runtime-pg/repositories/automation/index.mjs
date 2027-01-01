// Automation Layer PostgreSQL 16 repositories bundle
// (mod_design, mod_recipes, mod_scheduler).

import { createDesignRepo } from './designRepo.mjs';
import { createRecipeRepo } from './recipeRepo.mjs';
import { createSchedulerRepo } from './schedulerRepo.mjs';

export {
  createDesignRepo,
  createRecipeRepo,
  createSchedulerRepo,
};

/**
 * Create all Automation Layer PostgreSQL repositories bound to the given pgPool adapter.
 *
 * @param {{ query: Function, withTx?: Function, withTransaction?: Function }} db
 */
export function createAutomationRepositories(db) {
  if (!db || typeof db.query !== 'function') {
    throw new Error(
      'createAutomationRepositories requires a pgPool adapter with query() and withTx().',
    );
  }

  const design = createDesignRepo(db);
  const recipes = createRecipeRepo(db);
  const scheduler = createSchedulerRepo(db);

  return {
    design,
    recipes,
    scheduler,
  };
}
