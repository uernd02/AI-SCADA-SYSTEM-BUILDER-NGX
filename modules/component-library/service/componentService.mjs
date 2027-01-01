// Component Library Application Service (Single Source of Truth for REST & MCP).
// Coordinates pure domain validators with the relational + content-addressed repository.

import { createHttpError } from '../../_core/httpUtils.mjs';
import {
  assertValidAssetKind,
  assertValidSha256,
  decodeBase64Payload,
  sanitizeAndInspectSvg,
  sanitizeFilename,
  validateAndInspectGlb,
  validateComponentInput,
  validateThumbAsset,
} from '../domain/validators.mjs';

const DEFAULT_MIME_BY_KIND = Object.freeze({
  '3d': 'model/gltf-binary',
  '2d': 'image/svg+xml; charset=utf-8',
  thumb: 'image/png',
});

const DEFAULT_FILENAME_BY_KIND = Object.freeze({
  '3d': 'model.glb',
  '2d': 'symbol.svg',
  thumb: 'thumb.png',
});

const READONLY_ROLES = Object.freeze(new Set(['viewer', 'readonly', 'read-only', 'guest']));

function assertCanMutate(ctx) {
  if (!ctx || typeof ctx !== 'object') return;
  if (ctx.authenticated === false) {
    throw createHttpError(401, 'Authentication required to modify component library resources.', {
      code: 'UNAUTHORIZED',
    });
  }
  const role = String(ctx.role || '').trim().toLowerCase();
  if (role && READONLY_ROLES.has(role)) {
    throw createHttpError(403, 'Forbidden: read-only role cannot modify component library resources.', {
      code: 'FORBIDDEN',
    });
  }
}

function normalizeUsageReferences(usageResult) {
  if (!usageResult) return [];
  if (Array.isArray(usageResult)) return usageResult;
  if (typeof usageResult === 'object') {
    if (Array.isArray(usageResult.references)) return usageResult.references;
    if (usageResult.inUse === true) return [usageResult];
  }
  if (usageResult === true) return [{ reason: 'Referenced by an active design' }];
  return [];
}

/**
 * Create the Component Library service.
 *
 * @param {{
 *   repository: any,
 *   assetStore: any,
 *   componentDb?: any,
 *   checkComponentUsage?: ((componentId: string, component?: any) => any) | null,
 *   version?: string,
 * }} deps
 */
export function createComponentService({
  repository,
  assetStore,
  componentDb = null,
  checkComponentUsage = null,
  version = '1.0.0',
}) {
  function health() {
    const stats = repository.getStats();
    return {
      ok: true,
      status: 'running',
      module: 'component-library',
      version,
      db: stats.dbOk ? 'ok' : 'error',
      componentCount: stats.componentCount,
      categoryCount: stats.categoryCount,
      assetBlobCount: stats.assetBlobCount,
    };
  }

  function listCategories() {
    return repository.listCategories();
  }

  function searchComponents({
    q = '',
    category = '',
    isaRole = '',
    has3d,
    has2d,
    status = '',
    limit = 50,
    offset = 0,
  } = {}) {
    return repository.searchComponents({
      q,
      category,
      isaRole,
      has3d,
      has2d,
      status,
      limit,
      offset,
    });
  }

  function listComponents(filter = {}) {
    return repository.searchComponents({
      ...filter,
      q: filter.q || '',
    });
  }

  function getComponent(idOrSlug) {
    const component = repository.getComponent(idOrSlug);
    if (!component) {
      throw createHttpError(404, `Component "${idOrSlug}" not found.`, {
        code: 'COMPONENT_NOT_FOUND',
      });
    }
    return component;
  }

  function getComponentsByIds(ids) {
    return repository.getComponentsByIds(ids);
  }

  async function getComponentUsage(idOrSlug) {
    const component = getComponent(idOrSlug);
    const usageResult = typeof checkComponentUsage === 'function'
      ? await checkComponentUsage(component.id, component)
      : [];
    const references = normalizeUsageReferences(usageResult);
    return {
      ok: true,
      componentId: component.id,
      slug: component.slug,
      inUse: references.length > 0,
      referenceCount: references.length,
      references,
    };
  }

  function createComponent(payload, ctx = undefined) {
    assertCanMutate(ctx);
    const validated = validateComponentInput(payload, { partial: false });
    let created = repository.createComponent(validated);

    // Optional inline SVG convenience field (e.g., from MCP component_register)
    if (typeof payload?.svg === 'string' && payload.svg.trim()) {
      const uploaded = uploadComponentAsset(created.id, {
        kind: '2d',
        filename: `${created.slug}.svg`,
        contentBase64: Buffer.from(payload.svg, 'utf8').toString('base64'),
        autoExtract: payload.autoExtract !== false,
      }, ctx);
      created = uploaded.component;
    }

    return created;
  }

  function updateComponent(idOrSlug, payload, ctx = undefined) {
    assertCanMutate(ctx);
    const validatedPatch = validateComponentInput(payload, { partial: true });
    return repository.updateComponent(idOrSlug, validatedPatch);
  }

  async function deleteComponent(idOrSlug, { force = false, ctx: optCtx } = {}, maybeCtx = undefined) {
    assertCanMutate(maybeCtx ?? optCtx);
    const existing = getComponent(idOrSlug);

    if (!force && typeof checkComponentUsage === 'function') {
      const usageResult = await checkComponentUsage(existing.id, existing);
      const references = normalizeUsageReferences(usageResult);
      if (references.length > 0) {
        throw createHttpError(
          409,
          `Component "${existing.slug}" is currently used in ${references.length} design reference(s). Pass force=true or archive the component instead.`,
          {
            code: 'COMPONENT_IN_USE',
            references,
          }
        );
      }
    }

    return repository.deleteComponent(existing.id);
  }

  function uploadComponentAsset(idOrSlug, {
    kind: rawKind,
    filename: rawFilename,
    contentBase64,
    autoExtract = true,
  } = {}, ctx = undefined) {
    assertCanMutate(ctx);
    const existing = getComponent(idOrSlug);
    const kind = assertValidAssetKind(rawKind);
    const rawBuffer = decodeBase64Payload(contentBase64);
    const filename = sanitizeFilename(rawFilename, DEFAULT_FILENAME_BY_KIND[kind]);

    let blobToStore;
    let ext;
    let mimeType;
    let extracted = { parts: [], ports: [] };
    let inspection = {};
    let metadataPatch = null;

    if (kind === '3d') {
      const glbInfo = validateAndInspectGlb(rawBuffer);
      blobToStore = rawBuffer;
      ext = 'glb';
      mimeType = 'model/gltf-binary';
      extracted = glbInfo.extracted;
      metadataPatch = { asset3dMetrics: glbInfo.asset3dMetrics };
      inspection = {
        version: glbInfo.version,
        generator: glbInfo.generator,
        nodeCount: glbInfo.nodeCount,
        meshCount: glbInfo.meshCount,
        primitiveCount: glbInfo.primitiveCount,
        materialCount: glbInfo.materialCount,
        textureCount: glbInfo.textureCount,
        animationCount: glbInfo.animationCount,
        triangleEstimate: glbInfo.triangleEstimate,
        performanceTier: glbInfo.performanceTier,
        budgetTier: glbInfo.budgetTier,
        ultraLight: glbInfo.ultraLight,
        recommendedBudgetOk: glbInfo.recommendedBudgetOk,
        unsupportedExtensions: glbInfo.unsupportedExtensions,
        asset3dMetrics: glbInfo.asset3dMetrics,
      };
    } else if (kind === '2d') {
      const svgInfo = sanitizeAndInspectSvg(rawBuffer);
      blobToStore = Buffer.from(svgInfo.sanitizedSvg, 'utf8');
      ext = 'svg';
      mimeType = 'image/svg+xml; charset=utf-8';
      extracted = svgInfo.extracted;
      const asset2dMetrics = {
        viewBox: svgInfo.viewBox || null,
        partCount: svgInfo.extracted.parts.length,
        portCount: svgInfo.extracted.ports.length,
        isa101Ready: Boolean(svgInfo.viewBox) && (svgInfo.extracted.parts.length > 0 || svgInfo.extracted.ports.length > 0),
      };
      metadataPatch = { asset2dMetrics };
      inspection = {
        viewBox: svgInfo.viewBox,
        sanitized: true,
        asset2dMetrics,
      };
    } else {
      const thumbInfo = validateThumbAsset(rawBuffer);
      blobToStore = rawBuffer;
      ext = thumbInfo.ext;
      mimeType = thumbInfo.mimeType;
      inspection = {
        format: thumbInfo.ext,
      };
    }

    const stored = assetStore.putBlob(kind, blobToStore, { ext });

    const shouldMerge = autoExtract !== false;
    let attachResult;
    try {
      attachResult = repository.attachComponentAsset(existing.id, {
        kind,
        sha256: stored.sha256,
        ext: stored.ext,
        mimeType,
        filename,
        byteLength: stored.byteLength,
        mergeParts: shouldMerge ? extracted.parts : [],
        mergePorts: shouldMerge ? extracted.ports : [],
        metadataPatch,
      });
    } catch (err) {
      // Clean up newly written orphan blob if DB attachment failed and refCount is 0
      if (!stored.existed) {
        try {
          const blobMeta = repository.getAssetBlobMeta(kind, stored.sha256);
          if (!blobMeta || Number(blobMeta.refCount) <= 0) {
            assetStore.deleteBlobIfExists(kind, stored.sha256, stored.ext);
          }
        } catch {
          // Preserve original error if orphan cleanup fails.
        }
      }
      throw err;
    }

    const { component, removedOrphans } = attachResult;

    return {
      component,
      asset: {
        kind,
        sha256: stored.sha256,
        ext: stored.ext,
        mimeType,
        filename,
        bytes: stored.byteLength,
        deduplicated: stored.existed,
        url: `/assets/${kind}/${stored.sha256}`,
        mountedUrl: `/api/component-library/assets/${kind}/${stored.sha256}`,
      },
      extracted,
      inspection,
      removedOrphans,
    };
  }

  function getAssetBinary(rawKind, rawSha256) {
    const kind = assertValidAssetKind(rawKind);
    const sha256 = assertValidSha256(rawSha256);

    const meta = repository.getAssetBlobMeta(kind, sha256);
    const blob = assetStore.readBlob(kind, sha256, meta?.ext);
    if (!blob) {
      throw createHttpError(404, `Asset ${kind}/${sha256} not found.`, {
        code: 'ASSET_NOT_FOUND',
      });
    }

    const mimeType = meta?.mimeType || (
      blob.ext === 'jpg' ? 'image/jpeg' :
      blob.ext === 'webp' ? 'image/webp' :
      DEFAULT_MIME_BY_KIND[kind]
    );

    return {
      kind,
      sha256,
      ext: blob.ext,
      mimeType,
      byteLength: blob.byteLength,
      buffer: blob.buffer,
      isSvg: kind === '2d',
    };
  }

  function close() {
    componentDb?.close?.();
  }

  return {
    health,
    listCategories,
    searchComponents,
    listComponents,
    getComponent,
    getComponentsByIds,
    getComponentUsage,
    createComponent,
    updateComponent,
    deleteComponent,
    uploadComponentAsset,
    getAssetBinary,
    close,
  };
}
