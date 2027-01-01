/**
 * Dynamic Report Contributor Registry (`mod_reports`).
 *
 * Allows optional runtime modules (`mod_alarms`, `mod_events`, `mod_scheduler`,
 * `mod_historian`, `mod_recipes`, etc.) to dynamically register report section
 * contributors without creating hard cross-module dependencies or FKs.
 *
 * When building a combined report, uninstalled or unregistered modules are
 * cleanly reported under `omittedModules` without crashing.
 */

import { ValidationError } from '../domain/validators.mjs';

function assertNonEmptyTrimmed(value, field) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new ValidationError(`${field} must be a non-empty string.`, {
      code: 'INVALID_STRING',
      field,
    });
  }
  return value.trim();
}

/**
 * Creates a dynamic Report Contributor Registry instance.
 */
export function createReportContributorRegistry() {
  /** @type {Map<string, { moduleKey: string, sectionKey: string, title: string, collectSectionFn: Function }>} */
  const contributors = new Map();

  /**
   * Registers (or replaces) a module's report section contributor.
   *
   * @param {string} moduleKey
   * @param {{ sectionKey: string, title: string, collectSectionFn: Function }} config
   * @returns {{ moduleKey: string, sectionKey: string, title: string }}
   */
  function registerContributor(moduleKey, config) {
    const normalizedModuleKey = assertNonEmptyTrimmed(moduleKey, 'moduleKey');
    if (!config || typeof config !== 'object') {
      throw new ValidationError('registerContributor requires a configuration object.', {
        code: 'INVALID_CONTRIBUTOR_CONFIG',
        field: 'config',
      });
    }

    const sectionKey = assertNonEmptyTrimmed(config.sectionKey, 'sectionKey');
    const title = assertNonEmptyTrimmed(config.title, 'title');
    const collectSectionFn = config.collectSectionFn;

    if (typeof collectSectionFn !== 'function') {
      throw new ValidationError('collectSectionFn must be a function.', {
        code: 'INVALID_COLLECT_SECTION_FN',
        field: 'collectSectionFn',
      });
    }

    contributors.set(normalizedModuleKey, {
      moduleKey: normalizedModuleKey,
      sectionKey,
      title,
      collectSectionFn,
    });

    return {
      moduleKey: normalizedModuleKey,
      sectionKey,
      title,
    };
  }

  /**
   * Unregisters a module's report section contributor.
   *
   * @param {string} moduleKey
   * @returns {boolean}
   */
  function unregisterContributor(moduleKey) {
    if (typeof moduleKey !== 'string' || moduleKey.trim().length === 0) {
      return false;
    }
    return contributors.delete(moduleKey.trim());
  }

  /**
   * Lists metadata descriptors for all currently registered contributors.
   *
   * @returns {Array<{ moduleKey: string, sectionKey: string, title: string }>}
   */
  function listContributors() {
    const list = [];
    for (const entry of contributors.values()) {
      list.push({
        moduleKey: entry.moduleKey,
        sectionKey: entry.sectionKey,
        title: entry.title,
      });
    }
    return list;
  }

  /**
   * Builds a combined report by dynamically querying ONLY registered/installed
   * contributors. Any requested module that is not registered is cleanly listed
   * in `omittedModules` without throwing.
   *
   * @param {{ projectId: string, fromMs: number, toMs: number, requestedModules?: string[] | null }} params
   */
  async function buildCombinedReport({
    projectId,
    fromMs,
    toMs,
    requestedModules = null,
  } = {}) {
    const normalizedProjectId = assertNonEmptyTrimmed(projectId, 'projectId');

    const startMs = Number(fromMs);
    const endMs = Number(toMs);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
      throw new ValidationError('fromMs and toMs must be finite numbers.', {
        code: 'INVALID_TIME_WINDOW',
        field: !Number.isFinite(startMs) ? 'fromMs' : 'toMs',
      });
    }
    if (endMs < startMs) {
      throw new ValidationError('toMs must be >= fromMs.', {
        code: 'INVALID_TIME_WINDOW',
        field: 'toMs',
      });
    }

    if (requestedModules !== null && requestedModules !== undefined && !Array.isArray(requestedModules)) {
      throw new ValidationError('requestedModules must be an array of module keys or null.', {
        code: 'INVALID_REQUESTED_MODULES',
        field: 'requestedModules',
      });
    }

    const toRun = [];
    const omittedModules = [];

    if (requestedModules === null || requestedModules === undefined) {
      for (const entry of contributors.values()) {
        toRun.push(entry);
      }
    } else {
      const seen = new Set();
      for (const rawMod of requestedModules) {
        if (typeof rawMod !== 'string' || rawMod.trim().length === 0) {
          continue;
        }
        const modKey = rawMod.trim();
        if (seen.has(modKey)) continue;
        seen.add(modKey);

        const entry = contributors.get(modKey);
        if (entry) {
          toRun.push(entry);
        } else {
          omittedModules.push(modKey);
        }
      }
    }

    const includedModules = [];
    const sections = [];

    for (const entry of toRun) {
      try {
        const data = await entry.collectSectionFn({
          projectId: normalizedProjectId,
          fromMs: Math.trunc(startMs),
          toMs: Math.trunc(endMs),
          moduleKey: entry.moduleKey,
          sectionKey: entry.sectionKey,
        });

        includedModules.push(entry.moduleKey);
        sections.push({
          moduleKey: entry.moduleKey,
          sectionKey: entry.sectionKey,
          title: entry.title,
          status: 'OK',
          data: data !== undefined ? data : null,
          error: null,
        });
      } catch (err) {
        omittedModules.push(entry.moduleKey);
        sections.push({
          moduleKey: entry.moduleKey,
          sectionKey: entry.sectionKey,
          title: entry.title,
          status: 'ERROR',
          data: null,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return {
      projectId: normalizedProjectId,
      fromMs: Math.trunc(startMs),
      toMs: Math.trunc(endMs),
      generatedAtMs: Date.now(),
      includedModules,
      omittedModules,
      sections,
    };
  }

  return {
    registerContributor,
    unregisterContributor,
    listContributors,
    buildCombinedReport,
  };
}
