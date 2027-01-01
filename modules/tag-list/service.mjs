// Application service for the Tag List module.
// Strictly uses own domain.mjs, repository.mjs, http.mjs, and injected _core primitives.
// ZERO cross-module imports. ZERO dummy/hardcoded devices or tags.

import { readFileSync } from 'node:fs';
import { createHttpError } from '../_core/httpUtils.mjs';
import {
  computeTagSummaryAndFacets,
  exportTagsToCsv,
  exportTagsToJson,
  filterAndSortTags,
  normalizeTagRecord,
  validateTagNoteInput,
} from './domain.mjs';
import { createTagListRepository } from './repository.mjs';
import { createTagListHttpHandler } from './http.mjs';

const MANIFEST = Object.freeze(
  JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'))
);

function extractMappingsFromComm(comm) {
  if (!comm || typeof comm !== 'object') return [];
  const inner = comm.config && typeof comm.config === 'object' ? comm.config : comm;
  return Array.isArray(inner.mappings) ? inner.mappings : [];
}

/**
 * Create the Tag List feature module instance.
 *
 * @param {{
 *   runtimeDb: any,
 *   tagBus: any,
 *   featureProjectStore?: any,
 *   entitlements?: any,
 *   getProjectComm?: ((projectId: string) => any) | null,
 *   getProjectMeta?: ((projectId: string) => any) | null,
 *   mode?: string,
 *   runtimeProjectId?: string | null,
 * }} deps
 */
export function createModule({
  runtimeDb,
  tagBus,
  featureProjectStore = null,
  entitlements = null,
  getProjectComm = null,
  getProjectMeta = null,
  mode = 'builder',
  runtimeProjectId = null,
} = {}) {
  const repository = createTagListRepository(runtimeDb);

  function resolveProjectId(rawProjectId) {
    const candidate = String(rawProjectId || '').trim();
    if (candidate) return candidate;
    if (runtimeProjectId) return String(runtimeProjectId).trim();
    return '';
  }

  function loadSavedMappingFlags(projectId) {
    const byTag = new Map();
    if (typeof getProjectComm !== 'function') return byTag;
    try {
      const comm = getProjectComm(projectId);
      if (!comm || typeof comm.then === 'function') return byTag;
      const rawMappings = extractMappingsFromComm(comm);
      const mappings = entitlements && typeof entitlements.filterTagsForFeature === 'function'
        ? entitlements.filterTagsForFeature(projectId, 'tag-list', rawMappings, (m) => m?.tag)
        : rawMappings;
      for (let i = 0; i < mappings.length; i++) {
        const m = mappings[i];
        if (m && typeof m.tag === 'string' && m.tag.trim()) {
          byTag.set(m.tag.trim(), m);
        }
      }
    } catch {
      // Fall back to live snapshot alone if comm loader throws.
    }
    return byTag;
  }

  function buildMergedDirectory(projectId) {
    const pid = resolveProjectId(projectId);
    const snapshot = tagBus && typeof tagBus.getLiveSnapshot === 'function'
      ? tagBus.getLiveSnapshot(pid)
      : { projectId: pid, tsMs: Date.now(), devices: [], tags: [] };

    const devices = Array.isArray(snapshot?.devices) ? snapshot.devices : [];
    const snapshotTags = Array.isArray(snapshot?.tags) ? snapshot.tags : [];
    const rawTags = entitlements && typeof entitlements.filterTagsForFeature === 'function'
      ? entitlements.filterTagsForFeature(pid, 'tag-list', snapshotTags, (t) => t?.tag)
      : snapshotTags;
    const savedByTag = loadSavedMappingFlags(pid);
    const notesByTag = repository.listNotesByProject(pid);

    const deviceMap = new Map();
    for (let i = 0; i < devices.length; i++) {
      const d = devices[i];
      if (d && d.id) deviceMap.set(d.id, d);
    }

    const mergedTags = new Array(rawTags.length);
    for (let i = 0; i < rawTags.length; i++) {
      const raw = rawTags[i];
      const saved = savedByTag.get(raw.tag) || null;
      const note = notesByTag.get(raw.tag) || null;
      const enrichedRaw = saved
        ? {
            ...raw,
            enabled: saved.enabled !== false,
            writeMin: raw.writeMin !== undefined && raw.writeMin !== null ? raw.writeMin : saved.writeMin,
            writeMax: raw.writeMax !== undefined && raw.writeMax !== null ? raw.writeMax : saved.writeMax,
          }
        : raw;
      mergedTags[i] = normalizeTagRecord(enrichedRaw, deviceMap, note);
    }

    const { summary, facets } = computeTagSummaryAndFacets(mergedTags, devices);

    return {
      projectId: pid,
      tsMs: snapshot?.tsMs || Date.now(),
      sessionId: snapshot?.sessionId || null,
      devices,
      tags: mergedTags,
      summary,
      facets,
    };
  }

  function queryTags(projectId, params = {}) {
    const dir = buildMergedDirectory(projectId);
    const result = filterAndSortTags(dir.tags, {
      ...params,
      paginate: true,
    });

    return {
      ok: true,
      projectId: dir.projectId,
      tsMs: dir.tsMs,
      sessionId: dir.sessionId,
      summary: dir.summary,
      facets: dir.facets,
      pagination: {
        page: result.page,
        limit: result.limit,
        total: result.total,
        totalPages: result.totalPages,
        hasPrev: result.hasPrev,
        hasNext: result.hasNext,
      },
      sort: result.sort,
      dir: result.dir,
      items: result.items,
    };
  }

  function saveNote(payload = {}) {
    const validation = validateTagNoteInput(payload);
    if (!validation.ok) {
      throw createHttpError(400, validation.errors.join(' '), {
        code: 'INVALID_TAG_NOTE',
        errors: validation.errors,
      });
    }

    const { projectId, tagName, groupLabel, description } = validation.normalized;
    if (
      entitlements &&
      typeof entitlements.isTagEnabled === 'function' &&
      !entitlements.isTagEnabled(projectId, 'tag-list', tagName)
    ) {
      throw createHttpError(403, `Tag "${tagName}" is not enabled for Tag List.`, {
        code: 'TAG_NOT_ENTITLED',
      });
    }

    const saved = repository.upsertNote({
      projectId,
      tagName,
      groupLabel,
      description,
    });

    if (tagBus && typeof tagBus.emitEvent === 'function') {
      tagBus.emitEvent(projectId, {
        category: 'ENGINEERING',
        action: 'TAG_NOTE_UPDATED',
        actor: 'engineer',
        source: 'tag-list',
        target: tagName,
        detail: groupLabel || description
          ? `Updated note for ${tagName}${groupLabel ? ` [${groupLabel}]` : ''}`
          : `Cleared note for ${tagName}`,
        metadata: { tagName, groupLabel, description },
      });
    }

    return saved;
  }

  function exportCsv(projectId, params = {}) {
    const dir = buildMergedDirectory(projectId);
    const result = filterAndSortTags(dir.tags, {
      ...params,
      paginate: false,
    });
    return {
      csv: exportTagsToCsv(result.items),
      total: result.total,
    };
  }

  function exportJson(projectId, params = {}) {
    const dir = buildMergedDirectory(projectId);
    const result = filterAndSortTags(dir.tags, {
      ...params,
      paginate: false,
    });
    return exportTagsToJson(result.items, {
      projectId: dir.projectId,
      exportedAt: new Date().toISOString(),
      summary: dir.summary,
    });
  }

  const serviceApi = {
    resolveProjectId,
    queryTags,
    saveNote,
    saveTagNote: saveNote,
    exportCsv,
    exportJson,
  };

  const handleHttp = createTagListHttpHandler(serviceApi);

  return {
    id: MANIFEST.id,
    manifest: MANIFEST,
    mode,
    start() {},
    stop() {},
    handleHttp,
    ...serviceApi,
    getMeta: () => ({
      id: MANIFEST.id,
      mode,
      hasProjectStore: Boolean(featureProjectStore),
      hasProjectMeta: Boolean(getProjectMeta),
    }),
  };
}
