// Thin Dependency-Injected SCADA Bridge Facade for Design Builder AI.
// ZERO AI business logic — strictly delegates to existing MERGE SCADA services
// and enforces fail-closed IEC 62443 RBAC on all mutating operations.

import path from 'node:path';
import { createHttpError } from '../_core/httpUtils.mjs';
import {
  FACEPLATE_DATA_TYPES,
  FACEPLATE_OPERATOR_ACCESS_MODES,
  FACEPLATE_PROFILES,
  FACEPLATE_WRITE_MODES,
  normalizeFaceplateConfig,
} from '../design-studio/domain/faceplateContracts.js';

const MODULE_ID = 'design-agent-bridge';
const MODULE_VERSION = '1.0.0';

const ALLOWED_MUTATE_ROLES = Object.freeze(new Set(['admin', 'administrator', 'engineer', 'publisher']));
const READONLY_ROLES = Object.freeze(new Set(['viewer', 'readonly', 'read-only', 'guest']));
const ALLOWED_BLUEPRINT_MODES = Object.freeze(new Set(['merge', 'replace']));
const CANONICAL_TEMPLATE_MEDIUMS = Object.freeze(
  new Set(['fluid', 'electrical', 'air', 'signal', 'thermal', 'mechanical', 'generic'])
);
const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;

function normalizeRoleValue(raw) {
  return String(raw || '').trim().toLowerCase();
}

function resolveActorName(ctx, fallback = 'engineer') {
  const candidate =
    ctx?.actor ??
    ctx?.username ??
    ctx?.user?.actor ??
    ctx?.user?.username ??
    ctx?.user?.name ??
    ctx?.user?.id ??
    '';
  const trimmed = String(candidate || '').trim();
  return trimmed || fallback;
}

/**
 * Fail-closed IEC 62443 RBAC assertion for engineering mutations.
 * - Unauthenticated / missing context -> 401 UNAUTHORIZED
 * - Viewer / readonly / non-engineering role -> 403 FORBIDDEN
 * - Admin / administrator / engineer / publisher (or is_admin === true) -> allowed
 */
export function assertEngineeringWriteAccess(ctx, resourceLabel = 'SCADA design resources') {
  if (!ctx || typeof ctx !== 'object' || ctx.authenticated === false) {
    throw createHttpError(401, `Authentication required to modify ${resourceLabel}.`, {
      code: 'UNAUTHORIZED',
    });
  }

  const isAdmin = Boolean(
    ctx.is_admin === true ||
    ctx.isAdmin === true ||
    ctx.user?.is_admin === true ||
    ctx.user?.is_admin === 1
  );
  const role = normalizeRoleValue(ctx.role ?? ctx.user?.role ?? (isAdmin ? 'admin' : ''));

  if (!isAdmin && !role) {
    throw createHttpError(403, `IEC 62443 RBAC denied: missing role cannot modify ${resourceLabel}.`, {
      code: 'FORBIDDEN',
      role: '',
    });
  }

  if (!isAdmin && (READONLY_ROLES.has(role) || !ALLOWED_MUTATE_ROLES.has(role))) {
    throw createHttpError(
      403,
      `IEC 62443 RBAC denied: role "${role}" is not authorized to modify ${resourceLabel}.`,
      {
        code: 'FORBIDDEN',
        role,
      }
    );
  }

  return {
    authenticated: true,
    role: role || 'admin',
    actor: resolveActorName(ctx, role || 'admin'),
    is_admin: isAdmin,
  };
}

function clampLimit(raw, defaultLimit = 25, maxLimit = 200) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) return defaultLimit;
  return Math.min(Math.floor(n), maxLimit);
}

function toSnakeTagSegment(text) {
  return String(text || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
}

function tokenizeQuery(q) {
  return String(q || '')
    .trim()
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function buildEntrySearchText(entry) {
  return [
    entry?.brandName,
    entry?.brandCode,
    entry?.modelName,
    entry?.modelCode,
    entry?.series,
    entry?.typeName,
    entry?.typeCode,
    entry?.protocolName,
    entry?.protocolCode,
    entry?.profileName,
    entry?.interfaceName,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

function scoreCatalogEntry(entry, rawQuery, tokens) {
  const qLow = String(rawQuery || '').trim().toLowerCase();
  // LOW-3: Non-empty punctuation-only queries (tokens.length === 0) must NOT match everything
  if (qLow && tokens.length === 0) {
    return 0;
  }

  const haystack = buildEntrySearchText(entry);
  const brandModel = `${entry?.brandName || ''} ${entry?.modelName || ''}`.trim().toLowerCase();
  const modelLow = String(entry?.modelName || '').trim().toLowerCase();
  const codeLow = String(entry?.modelCode || '').trim().toLowerCase();
  const compactHay = haystack.replace(/[^a-z0-9]+/g, '');
  const compactQ = qLow.replace(/[^a-z0-9]+/g, '');

  let score = 0;

  if (qLow && (brandModel === qLow || modelLow === qLow || codeLow === qLow)) {
    score += 120;
  } else if (compactQ && compactHay.includes(compactQ)) {
    score += 80;
  }

  if (qLow && haystack.includes(qLow)) {
    score += 60;
  }

  if (tokens.length > 0) {
    let matchedTokens = 0;
    let exactTokenHits = 0;
    const hayTokens = new Set(tokenizeQuery(haystack));
    for (const tok of tokens) {
      if (hayTokens.has(tok)) {
        matchedTokens += 1;
        exactTokenHits += 1;
      } else if (haystack.includes(tok)) {
        matchedTokens += 1;
      }
    }
    if (matchedTokens === 0) return 0;
    if (matchedTokens === tokens.length) {
      score += 50 + exactTokenHits * 10;
    } else {
      const ratio = matchedTokens / tokens.length;
      if (ratio < 0.5) return 0;
      score += Math.round(ratio * 25) + exactTokenHits * 3;
    }
  } else {
    score = 1;
  }

  // Prefer actionable profiles with real register points
  if (entry?.profileId) score += 12;
  if (Number(entry?.pointCount || 0) > 0) score += 10;

  return score;
}

function mapCatalogEntrySummary(entry) {
  return {
    profileId: entry.profileId ?? null,
    profileCode: entry.profileCode ?? null,
    profileName: entry.profileName ?? '',
    version: entry.version ?? null,
    brandName: entry.brandName ?? '',
    brandCode: entry.brandCode ?? '',
    modelName: entry.modelName ?? '',
    modelCode: entry.modelCode ?? '',
    series: entry.series ?? '',
    typeName: entry.typeName ?? '',
    typeCode: entry.typeCode ?? '',
    protocolName: entry.protocolName ?? '',
    protocolCode: entry.protocolCode ?? '',
    interfaceName: entry.interfaceName ?? '',
    pointCount: Number(entry.pointCount || 0),
    commandCount: Number(entry.commandCount || 0),
    verificationStatus: entry.verificationStatus ?? 'unverified',
  };
}

function normalizeCatalogPointToRegister(pt, profile) {
  const readAllowed = Boolean(pt?.readAllowed);
  const writeAllowed = Boolean(pt?.writeAllowed);
  const access = readAllowed && writeAllowed ? 'RW' : writeAllowed ? 'W' : 'R';

  const modbus = pt?.modbus || null;
  const nativeMap = pt?.nativeMapping || null;
  const defaults = pt?.defaults || {};

  const area = modbus?.memoryArea || (nativeMap ? 'native' : '');
  const functionCode = modbus
    ? (writeAllowed && modbus.writeFunctionCode != null
      ? modbus.writeFunctionCode
      : (modbus.readFunctionCode ?? modbus.writeFunctionCode ?? null))
    : null;

  const address =
    pt?.displayAddress ||
    modbus?.originalAddress ||
    (modbus?.wireAddress !== null && modbus?.wireAddress !== undefined
      ? `0x${Number(modbus.wireAddress).toString(16).toUpperCase().padStart(4, '0')}`
      : nativeMap?.displayAddress || '');

  const modelPrefix = toSnakeTagSegment(profile?.model_code || profile?.model_name || 'device');
  const pointPart = toSnakeTagSegment(pt?.name || pt?.pointCode || address || 'point');
  const tagKey = modelPrefix && pointPart ? `${modelPrefix}_${pointPart}` : (pointPart || pt?.pointCode || '');

  const scaleNum = Number(pt?.scale);
  const scale = Number.isFinite(scaleNum) ? scaleNum : 1;

  return {
    name: String(pt?.name || pt?.pointCode || '').trim(),
    tagKey,
    address: String(address || '').trim(),
    area: String(area || '').trim(),
    functionCode,
    dataType: String(pt?.dataType || 'UINT16').trim(),
    readAllowed,
    writeAllowed,
    access,
    unit: String(pt?.unit || '').trim(),
    scale,
    writeMin: defaults.writeMin ?? null,
    writeMax: defaults.writeMax ?? null,
    description: String(pt?.notes || pt?.sourceRecord?.description || pt?.name || '').trim(),
  };
}

function normalizeCommPayload(raw, projectId) {
  if (!raw || typeof raw !== 'object') {
    return { ok: true, projectId, devices: [], mappings: [] };
  }
  const inner = raw.config && typeof raw.config === 'object' ? raw.config : raw;
  return {
    ok: true,
    projectId,
    devices: Array.isArray(inner.devices) ? inner.devices : [],
    mappings: Array.isArray(inner.mappings) ? inner.mappings : [],
  };
}

// ---------------------------------------------------------------------------
// HIGH-3b: Blueprint Faceplate Schema Alignment (profileId -> profile,
//          slot.confirm -> slot.confirmRequired, attach to styleOverrides.faceplateConfig)
// ---------------------------------------------------------------------------

function normalizeFaceplateObject(rawFp, node = null) {
  if (!rawFp || typeof rawFp !== 'object' || Array.isArray(rawFp)) return null;

  const mappedProfile =
    typeof rawFp.profile === 'string' && rawFp.profile.trim()
      ? rawFp.profile.trim()
      : (typeof rawFp.profileId === 'string' && rawFp.profileId.trim() ? rawFp.profileId.trim() : undefined);

  const mappedSlots = Array.isArray(rawFp.slots)
    ? rawFp.slots.map((slot) => {
        if (!slot || typeof slot !== 'object') return slot;
        const nextSlot = { ...slot };
        if (nextSlot.confirm !== undefined && nextSlot.confirmRequired === undefined) {
          nextSlot.confirmRequired = Boolean(nextSlot.confirm);
        }
        return nextSlot;
      })
    : undefined;

  const candidate = {
    ...rawFp,
    ...(mappedProfile !== undefined ? { profile: mappedProfile } : {}),
    ...(mappedSlots !== undefined ? { slots: mappedSlots } : {}),
  };

  const normalized = normalizeFaceplateConfig(candidate, { node });
  return {
    ...normalized,
    profileId: normalized.profile,
  };
}

function normalizeBlueprintFaceplates(blueprint) {
  if (!blueprint || typeof blueprint !== 'object' || Array.isArray(blueprint)) {
    return blueprint;
  }

  const topFaceplatesByNodeId = new Map();
  let normalizedTopFaceplates;
  if (Array.isArray(blueprint.faceplates)) {
    normalizedTopFaceplates = blueprint.faceplates.map((fp) => {
      if (!fp || typeof fp !== 'object') return fp;
      const norm = normalizeFaceplateObject(fp);
      const nid = typeof fp.nodeId === 'string' ? fp.nodeId.trim() : '';
      if (nid && norm) {
        topFaceplatesByNodeId.set(nid, norm);
      }
      return norm ? { ...fp, ...norm } : fp;
    });
  }

  const normalizedNodes = Array.isArray(blueprint.nodes)
    ? blueprint.nodes.map((node) => {
        if (!node || typeof node !== 'object') return node;
        const existingOverrides =
          node.styleOverrides && typeof node.styleOverrides === 'object' && !Array.isArray(node.styleOverrides)
            ? { ...node.styleOverrides }
            : {};

        const rawFp =
          existingOverrides.faceplateConfig ??
          existingOverrides.faceplate ??
          node.faceplate ??
          (typeof node.nodeId === 'string' ? topFaceplatesByNodeId.get(node.nodeId.trim()) : null) ??
          null;

        if (!rawFp) {
          return node;
        }

        const normFp = normalizeFaceplateObject(rawFp, node);
        if (normFp) {
          existingOverrides.faceplateConfig = normFp;
          if (existingOverrides.faceplate !== undefined) {
            existingOverrides.faceplate = normFp;
          }
        }

        const { faceplate: _strippedNodeFaceplate, ...restNode } = node;
        return {
          ...restNode,
          styleOverrides: existingOverrides,
        };
      })
    : blueprint.nodes;

  return {
    ...blueprint,
    ...(normalizedNodes !== undefined ? { nodes: normalizedNodes } : {}),
    ...(normalizedTopFaceplates !== undefined ? { faceplates: normalizedTopFaceplates } : {}),
  };
}

function cloneStyleOverridesPreservingV6(rawStyleOverrides) {
  if (!rawStyleOverrides || typeof rawStyleOverrides !== 'object' || Array.isArray(rawStyleOverrides)) {
    return null;
  }
  const cloned = { ...rawStyleOverrides };
  if (rawStyleOverrides.v6 && typeof rawStyleOverrides.v6 === 'object' && !Array.isArray(rawStyleOverrides.v6)) {
    cloned.v6 = { ...rawStyleOverrides.v6 };
  }
  return cloned;
}

/**
 * Normalize edge medium into the canonical Design Library template set:
 * `water` -> `fluid`, `power` -> `electrical`, keeping
 * `fluid`, `electrical`, `air`, `signal`, `thermal`, `mechanical`, `generic`.
 */
function normalizeCanonicalMedium(rawMedium) {
  const m = String(rawMedium || 'fluid').trim().toLowerCase();
  if (m === 'water') return 'fluid';
  if (m === 'power') return 'electrical';
  if (m === 'steam') return 'thermal';
  if (CANONICAL_TEMPLATE_MEDIUMS.has(m)) return m;
  return 'generic';
}

/**
 * Map a canonical medium (or alias) to Design Studio's scene `EDGE_MEDIUM_SET`
 * (`fluid`, `power`, `air`, `steam`, `gas`, `signal`) so `applyBlueprint` never
 * fails validation when applying canonical Design Library templates.
 */
function normalizeSceneEdgeMedium(rawMedium) {
  const raw = String(rawMedium || 'fluid').trim().toLowerCase();
  if (raw === 'gas') return 'gas';
  if (raw === 'steam') return 'steam';
  const canonical = normalizeCanonicalMedium(raw);
  if (canonical === 'electrical') return 'power';
  if (canonical === 'thermal') return 'steam';
  if (canonical === 'air' || canonical === 'signal') return canonical;
  return 'fluid';
}

function resolveComponentAssetUrl(assetRef) {
  if (!assetRef) return null;
  if (typeof assetRef === 'string') return assetRef.trim() || null;
  if (typeof assetRef !== 'object') return null;
  const mounted = firstNonEmptyString(assetRef.mountedUrl, assetRef.runtimeUrl);
  if (mounted) return mounted;
  const rawUrl = firstNonEmptyString(assetRef.url);
  if (!rawUrl) return null;
  if (
    rawUrl.startsWith('/api/')
    || rawUrl.startsWith('http://')
    || rawUrl.startsWith('https://')
    || rawUrl.startsWith('data:')
    || rawUrl.startsWith('blob:')
  ) {
    return rawUrl;
  }
  return `/api/component-library${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`;
}

function finiteNumberOr(raw, fallback) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function positiveNumberOr(raw, fallback) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function formatBridgeComponent(comp) {
  if (!comp || typeof comp !== 'object') return comp;
  const asset2dUrl = comp.asset2dUrl ?? resolveComponentAssetUrl(comp.assets?.['2d']);
  const asset3dUrl = comp.asset3dUrl ?? resolveComponentAssetUrl(comp.assets?.['3d']);
  const thumbUrl = comp.thumbUrl ?? resolveComponentAssetUrl(comp.assets?.thumb);
  return {
    ...comp,
    id: comp.id ?? '',
    slug: comp.slug ?? '',
    name: comp.name ?? '',
    categorySlug: comp.categorySlug ?? '',
    isaRole: comp.isaRole ?? '',
    manufacturer: comp.manufacturer ?? '',
    modelNumber: comp.modelNumber ?? '',
    defaultWidth: positiveNumberOr(comp.defaultWidth, 148),
    defaultHeight: positiveNumberOr(comp.defaultHeight, 122),
    defaultDepth: positiveNumberOr(comp.defaultDepth, 100),
    ports: Array.isArray(comp.ports) ? comp.ports : [],
    parts: Array.isArray(comp.parts) ? comp.parts : [],
    tagContracts: Array.isArray(comp.tagContracts) ? comp.tagContracts : [],
    metadata: comp.metadata && typeof comp.metadata === 'object' && !Array.isArray(comp.metadata) ? comp.metadata : {},
    asset2dUrl: asset2dUrl || null,
    asset3dUrl: asset3dUrl || null,
    thumbUrl: thumbUrl || null,
  };
}

function extractUniqueTemplateComponentIds(tpl) {
  const nodes = Array.isArray(tpl?.nodes)
    ? tpl.nodes
    : (Array.isArray(tpl?.template?.nodes) ? tpl.template.nodes : []);
  const seen = new Set();
  const out = [];
  for (const n of nodes) {
    const cid = String(n?.componentId || n?.componentSlug || '').trim();
    if (cid && !seen.has(cid)) {
      seen.add(cid);
      out.push(cid);
    }
  }
  return out;
}

function formatBridgeTemplateSummary(tpl) {
  const nodes = Array.isArray(tpl?.nodes)
    ? tpl.nodes
    : (Array.isArray(tpl?.template?.nodes) ? tpl.template.nodes : []);
  const edges = Array.isArray(tpl?.edges)
    ? tpl.edges
    : (Array.isArray(tpl?.template?.edges) ? tpl.template.edges : []);
  return {
    id: tpl?.id ?? '',
    slug: tpl?.slug ?? '',
    name: tpl?.name ?? '',
    category: tpl?.category ?? '',
    industry: tpl?.industry ?? '',
    description: tpl?.description ?? '',
    defaultViewMode: tpl?.defaultViewMode ?? 'split',
    isaProfile: tpl?.isaProfile ?? 'isa101_high_perf',
    isStarter: Boolean(tpl?.isStarter),
    nodeCount: Number.isFinite(Number(tpl?.nodeCount)) ? Number(tpl.nodeCount) : nodes.length,
    edgeCount: Number.isFinite(Number(tpl?.edgeCount)) ? Number(tpl.edgeCount) : edges.length,
    componentIds: extractUniqueTemplateComponentIds(tpl),
  };
}

function normalizeBlueprintForApply(blueprint) {
  const withFaceplates = normalizeBlueprintFaceplates(blueprint);
  if (!withFaceplates || typeof withFaceplates !== 'object' || Array.isArray(withFaceplates)) {
    return withFaceplates;
  }

  const normalizedNodes = Array.isArray(withFaceplates.nodes)
    ? withFaceplates.nodes.map((node) => {
        if (!node || typeof node !== 'object') return node;
        const preservedOverrides = cloneStyleOverridesPreservingV6(node.styleOverrides);
        if (!preservedOverrides) return node;
        return {
          ...node,
          styleOverrides: preservedOverrides,
        };
      })
    : withFaceplates.nodes;

  const normalizedEdges = Array.isArray(withFaceplates.edges)
    ? withFaceplates.edges.map((edge) => {
        if (!edge || typeof edge !== 'object') return edge;
        const nextEdge = { ...edge };
        if (nextEdge.fromNodeId === undefined && nextEdge.sourceNodeId !== undefined) {
          nextEdge.fromNodeId = nextEdge.sourceNodeId;
        }
        if (nextEdge.toNodeId === undefined && nextEdge.targetNodeId !== undefined) {
          nextEdge.toNodeId = nextEdge.targetNodeId;
        }
        if (nextEdge.fromPortKey === undefined && nextEdge.sourcePortKey !== undefined) {
          nextEdge.fromPortKey = nextEdge.sourcePortKey;
        }
        if (nextEdge.toPortKey === undefined && nextEdge.targetPortKey !== undefined) {
          nextEdge.toPortKey = nextEdge.targetPortKey;
        }
        if (nextEdge.medium !== undefined) {
          nextEdge.medium = normalizeSceneEdgeMedium(nextEdge.medium);
        }
        return nextEdge;
      })
    : withFaceplates.edges;

  return {
    ...withFaceplates,
    ...(normalizedNodes !== undefined ? { nodes: normalizedNodes } : {}),
    ...(normalizedEdges !== undefined ? { edges: normalizedEdges } : {}),
  };
}

// ---------------------------------------------------------------------------
// HIGH-3a & MED-3: Asset Collection, Filename Sanitization & Pre-Create Validation
// ---------------------------------------------------------------------------

function normalizeBridgeAssetKind(rawKind) {
  const k = String(rawKind || '').trim().toLowerCase();
  if (k === '2d' || k === 'svg') return '2d';
  if (k === '3d' || k === 'glb' || k === 'gltf') return '3d';
  if (k === 'thumb' || k === 'thumbnail' || k === 'png' || k === 'jpg' || k === 'jpeg' || k === 'webp') return 'thumb';
  throw createHttpError(400, `Unsupported asset kind "${rawKind}". Expected svg/2d, glb/3d, or png/thumb.`, {
    code: 'INVALID_ASSET_KIND',
  });
}

function sanitizeAssetFilename(rawFilename, fallback) {
  const normalizedSlashes = String(rawFilename || '').replace(/\\/g, '/');
  const base = path.basename(normalizedSlashes);
  const cleaned = base
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 120);
  return cleaned || fallback;
}

function stripDataUrlPrefix(raw) {
  const s = String(raw || '').trim();
  const commaIdx = s.indexOf(',');
  if (s.startsWith('data:') && commaIdx !== -1 && s.slice(0, commaIdx).toLowerCase().includes(';base64')) {
    return s.slice(commaIdx + 1).trim();
  }
  return s;
}

function validateBase64Content(rawBase64, label) {
  const compact = stripDataUrlPrefix(rawBase64).replace(/\s+/g, '');
  if (!compact || compact.length % 4 !== 0 || !BASE64_PATTERN.test(compact)) {
    throw createHttpError(400, `Invalid base64 payload for ${label}.`, {
      code: 'INVALID_ASSET_BASE64',
    });
  }
  const buf = Buffer.from(compact, 'base64');
  if (!buf || buf.length === 0) {
    throw createHttpError(400, `Empty asset payload for ${label}.`, {
      code: 'EMPTY_ASSET_PAYLOAD',
    });
  }
  return compact;
}

function firstNonEmptyString(...values) {
  for (const val of values) {
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }
  return '';
}

function collectAndValidateAssets(payload, slug) {
  const out = [];
  const safeSlug = sanitizeAssetFilename(slug || 'component', 'component').replace(/\.[^.]+$/, '') || 'component';

  if (payload?.assets !== undefined && !Array.isArray(payload.assets)) {
    throw createHttpError(400, 'Component "assets" field must be an array.', {
      code: 'INVALID_ASSETS_ARRAY',
    });
  }

  if (Array.isArray(payload?.assets)) {
    for (let i = 0; i < payload.assets.length; i++) {
      const item = payload.assets[i];
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw createHttpError(400, `assets[${i}] must be a JSON object.`, {
          code: 'INVALID_ASSET_ITEM',
        });
      }
      const kind = normalizeBridgeAssetKind(item.kind || item.type);
      const rawB64 = firstNonEmptyString(item.contentBase64, item.content_base64);
      const rawText = firstNonEmptyString(item.contentText, item.content_text);

      let contentBase64 = '';
      if (rawB64) {
        contentBase64 = validateBase64Content(rawB64, `assets[${i}] (${kind})`);
      } else if (rawText) {
        contentBase64 = Buffer.from(rawText, 'utf8').toString('base64');
      } else {
        throw createHttpError(400, `assets[${i}] (${kind}) must include contentBase64 or contentText.`, {
          code: 'EMPTY_ASSET_PAYLOAD',
        });
      }

      const defaultExt = kind === '2d' ? 'svg' : kind === '3d' ? 'glb' : 'png';
      const defaultName = `${safeSlug}.${defaultExt}`;
      const filename = sanitizeAssetFilename(item.filename, defaultName);

      out.push({
        kind,
        filename,
        contentBase64,
        autoExtract: item.autoExtract !== false && item.auto_extract !== false,
      });
    }
  }

  // Optional top-level shorthand fields (BOTH camelCase AND snake_case)
  const svgText = firstNonEmptyString(payload?.svg, payload?.svgText, payload?.svg_text, payload?.svg_markup);
  const svgB64Raw = firstNonEmptyString(payload?.svgBase64, payload?.svg_base64);
  const svgBase64 = svgB64Raw
    ? validateBase64Content(svgB64Raw, 'svgBase64')
    : (svgText ? Buffer.from(svgText, 'utf8').toString('base64') : '');
  if (svgBase64 && !out.some((a) => a.kind === '2d')) {
    out.push({
      kind: '2d',
      filename: sanitizeAssetFilename(firstNonEmptyString(payload?.svgFilename, payload?.svg_filename), `${safeSlug}.svg`),
      contentBase64: svgBase64,
      autoExtract: payload?.autoExtract !== false && payload?.auto_extract !== false,
    });
  }

  const glbRaw = firstNonEmptyString(payload?.glbBase64, payload?.glb_base64, payload?.glb);
  if (glbRaw && !out.some((a) => a.kind === '3d')) {
    out.push({
      kind: '3d',
      filename: sanitizeAssetFilename(firstNonEmptyString(payload?.glbFilename, payload?.glb_filename), `${safeSlug}.glb`),
      contentBase64: validateBase64Content(glbRaw, 'glbBase64'),
      autoExtract: payload?.autoExtract !== false && payload?.auto_extract !== false,
    });
  }

  const thumbRaw = firstNonEmptyString(
    payload?.pngBase64,
    payload?.png_base64,
    payload?.thumbBase64,
    payload?.thumb_base64,
    payload?.thumbnailBase64,
    payload?.thumbnail_base64,
    payload?.thumbnail_png_base64
  );
  if (thumbRaw && !out.some((a) => a.kind === 'thumb')) {
    out.push({
      kind: 'thumb',
      filename: sanitizeAssetFilename(firstNonEmptyString(payload?.thumbFilename, payload?.thumb_filename), `${safeSlug}.png`),
      contentBase64: validateBase64Content(thumbRaw, 'thumbnail_png_base64'),
      autoExtract: false,
    });
  }

  return out;
}

/**
 * Create the pure dependency-injected Design Agent SCADA Bridge Service.
 *
 * @param {{
 *   catalogApi?: { searchCatalogProfiles: Function, getCatalogProfileDetail: Function } | null,
 *   getProjectComm?: ((projectId: string) => any) | null,
 *   designService?: any,
 *   componentService?: any,
 *   templateService?: any,
 *   onAudit?: ((action: string, detail: string, meta?: Record<string, any>) => void) | null,
 * }} [deps]
 */
export function createDesignAgentBridgeService({
  catalogApi = null,
  getProjectComm = null,
  designService = null,
  componentService = null,
  templateService = null,
  onAudit = null,
} = {}) {
  function emitAudit(action, detail, meta = {}) {
    if (typeof onAudit !== 'function') return;
    try {
      onAudit(action, detail, { module: MODULE_ID, ...meta });
    } catch {
      // Never allow audit hook failure to break bridge calls.
    }
  }

  function requireCatalogApi() {
    if (!catalogApi || typeof catalogApi.searchCatalogProfiles !== 'function' || typeof catalogApi.getCatalogProfileDetail !== 'function') {
      throw createHttpError(503, 'Device Knowledge Catalog service is not attached to the bridge.', {
        code: 'CATALOG_UNAVAILABLE',
      });
    }
    return catalogApi;
  }

  function requireDesignService() {
    if (!designService) {
      throw createHttpError(503, 'Design Studio service is not attached to the bridge.', {
        code: 'DESIGN_SERVICE_UNAVAILABLE',
      });
    }
    return designService;
  }

  function requireComponentService() {
    if (!componentService) {
      throw createHttpError(503, 'Component Library service is not attached to the bridge.', {
        code: 'COMPONENT_SERVICE_UNAVAILABLE',
      });
    }
    return componentService;
  }

  function requireTemplateService() {
    if (!templateService) {
      throw createHttpError(503, 'Plant Template service is not attached to the bridge.', {
        code: 'TEMPLATE_SERVICE_UNAVAILABLE',
      });
    }
    return templateService;
  }

  function health() {
    return {
      ok: true,
      module: MODULE_ID,
      version: MODULE_VERSION,
      services: {
        catalog: Boolean(catalogApi),
        projectComm: Boolean(getProjectComm || designService?.getProjectDevicesAndTags),
        designStudio: Boolean(designService),
        componentLibrary: Boolean(componentService),
        templateLibrary: Boolean(templateService),
      },
    };
  }

  function searchCatalogDevices({ q = '', limit = 25 } = {}) {
    const api = requireCatalogApi();
    const cleanQuery = String(q || '').trim();
    const boundedLimit = clampLimit(limit, 25, 200);
    const tokens = tokenizeQuery(cleanQuery);

    // LOW-3: Punctuation-only query returns empty instead of matching all catalog entries
    if (cleanQuery && tokens.length === 0) {
      return {
        ok: true,
        query: cleanQuery,
        total: 0,
        matched: 0,
        limit: boundedLimit,
        devices: [],
        entries: [],
      };
    }

    let rawResult = api.searchCatalogProfiles({ q: cleanQuery });
    let entries = Array.isArray(rawResult?.entries) ? rawResult.entries : [];

    // Multi-word queries (e.g. "Siemens V20") may span brandName + modelName ("Siemens SINAMICS V20")
    // where literal substring fails; fall back to deterministic token scoring over full catalog.
    if (cleanQuery && entries.length === 0) {
      const fullResult = api.searchCatalogProfiles({ q: '' });
      const allEntries = Array.isArray(fullResult?.entries) ? fullResult.entries : [];
      entries = allEntries
        .map((entry) => ({ entry, score: scoreCatalogEntry(entry, cleanQuery, tokens) }))
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score || (Number(b.entry.pointCount || 0) - Number(a.entry.pointCount || 0)))
        .map((item) => item.entry);
      rawResult = {
        ...fullResult,
        matched: entries.length,
      };
    }

    const sliced = entries.slice(0, boundedLimit).map(mapCatalogEntrySummary);
    return {
      ok: true,
      query: cleanQuery,
      total: Number(rawResult?.total ?? entries.length),
      matched: entries.length,
      limit: boundedLimit,
      devices: sliced,
      entries: sliced,
    };
  }

  function getCatalogRegisters({ device = '' } = {}) {
    const api = requireCatalogApi();
    const deviceQuery = String(device || '').trim();
    if (!deviceQuery) {
      throw createHttpError(400, 'Query parameter "device" is required.', {
        code: 'DEVICE_QUERY_REQUIRED',
      });
    }

    const tokens = tokenizeQuery(deviceQuery);
    // LOW-3: Punctuation-only device query must return not-found instead of matching arbitrary profile
    if (tokens.length === 0) {
      return {
        ok: true,
        found: false,
        deviceQuery,
        profile: null,
        registers: [],
        commands: [],
        valueDefinitions: [],
      };
    }

    const fullResult = api.searchCatalogProfiles({ q: '' });
    const allEntries = Array.isArray(fullResult?.entries) ? fullResult.entries : [];

    const ranked = allEntries
      .map((entry) => ({ entry, score: scoreCatalogEntry(entry, deviceQuery, tokens) }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || (Number(b.entry.pointCount || 0) - Number(a.entry.pointCount || 0)));

    const best = ranked.find((item) => item.entry.profileId && Number(item.entry.pointCount || 0) > 0)?.entry
      || ranked.find((item) => item.entry.profileId)?.entry
      || null;

    if (!best || !best.profileId) {
      return {
        ok: true,
        found: false,
        deviceQuery,
        profile: null,
        registers: [],
        commands: [],
        valueDefinitions: [],
      };
    }

    const detail = api.getCatalogProfileDetail(best.profileId);
    if (!detail || !detail.profile) {
      return {
        ok: true,
        found: false,
        deviceQuery,
        profile: null,
        registers: [],
        commands: [],
        valueDefinitions: [],
      };
    }

    const points = Array.isArray(detail.points) ? detail.points : [];
    const registers = points.map((pt) => normalizeCatalogPointToRegister(pt, detail.profile));
    const commands = Array.isArray(detail.commands) ? detail.commands : [];
    const valueDefinitions = Array.isArray(detail.values) ? detail.values : [];

    return {
      ok: true,
      found: true,
      deviceQuery,
      profile: {
        profileId: detail.profile.id,
        profileCode: detail.profile.profile_code,
        profileName: detail.profile.name,
        brandName: detail.profile.brand_name,
        brandCode: detail.profile.brand_code,
        modelName: detail.profile.model_name,
        modelCode: detail.profile.model_code,
        series: detail.profile.series,
        typeName: detail.profile.type_name,
        protocolName: detail.profile.protocol_name,
        protocolCode: detail.profile.protocol_code,
        interfaceName: detail.profile.interface_name,
        verificationStatus: detail.profile.verification_status,
        registerCount: registers.length,
      },
      registers,
      commands,
      valueDefinitions,
    };
  }

  async function getProjectCommData(projectId) {
    const pid = String(projectId || '').trim();
    if (!pid) {
      throw createHttpError(400, 'projectId is required.', { code: 'PROJECT_ID_REQUIRED' });
    }
    if (typeof getProjectComm === 'function') {
      const raw = await getProjectComm(pid);
      return normalizeCommPayload(raw, pid);
    }
    if (designService && typeof designService.getProjectDevicesAndTags === 'function') {
      const raw = await designService.getProjectDevicesAndTags(pid);
      return normalizeCommPayload(raw, pid);
    }
    return { ok: true, projectId: pid, devices: [], mappings: [] };
  }

  function getFaceplateContracts() {
    return {
      ok: true,
      profiles: FACEPLATE_PROFILES,
      dataTypes: FACEPLATE_DATA_TYPES,
      writeModes: FACEPLATE_WRITE_MODES,
      operatorAccessModes: FACEPLATE_OPERATOR_ACCESS_MODES,
    };
  }

  function getScene({ projectId = '', sceneId = '' } = {}) {
    const svc = requireDesignService();
    const sid = String(sceneId || '').trim();
    const pid = String(projectId || '').trim();

    if (!sid && !pid) {
      throw createHttpError(400, 'Either sceneId or projectId is required.', {
        code: 'SCENE_OR_PROJECT_ID_REQUIRED',
      });
    }

    if (sid) {
      const scene = svc.getScene(sid);
      return { ok: true, found: true, scene };
    }

    // Strictly read-only lookup when only projectId is supplied (never mutates/creates a scene)
    const scenes = typeof svc.listScenes === 'function' ? svc.listScenes({ projectId: pid }) : [];
    if (!Array.isArray(scenes) || scenes.length === 0) {
      return { ok: true, found: false, projectId: pid, scene: null };
    }
    const scene = svc.getScene(scenes[0].id);
    return { ok: true, found: true, projectId: pid, scene };
  }

  function applyBlueprint(
    {
      projectId = '',
      sceneId = '',
      blueprint = null,
      mode = 'merge',
      comment = 'Applied from Design Builder AI Preview',
    } = {},
    ctx = null
  ) {
    const identity = assertEngineeringWriteAccess(ctx, 'Design Studio scenes');
    const svc = requireDesignService();

    // LOW-7: Strictly validate mode BEFORE mutating or saving backup revisions
    const cleanMode = String(mode ?? 'merge').trim().toLowerCase();
    if (!ALLOWED_BLUEPRINT_MODES.has(cleanMode)) {
      throw createHttpError(400, 'applyBlueprint mode must be either "merge" or "replace".', {
        code: 'INVALID_BLUEPRINT_MODE',
      });
    }

    if (!blueprint || typeof blueprint !== 'object' || Array.isArray(blueprint)) {
      throw createHttpError(400, 'A valid blueprint object is required.', {
        code: 'INVALID_BLUEPRINT',
      });
    }

    const sid = String(sceneId || '').trim();
    const pid = String(projectId || '').trim();
    if (!sid && !pid) {
      throw createHttpError(400, 'Either sceneId or projectId is required to apply a blueprint.', {
        code: 'SCENE_OR_PROJECT_ID_REQUIRED',
      });
    }

    let resolvedSceneId = sid;
    if (!resolvedSceneId) {
      const resolved = svc.getOrCreateProjectScene(pid);
      resolvedSceneId = resolved?.scene?.id;
    } else {
      svc.getScene(resolvedSceneId);
    }

    // HIGH-3b: Normalize faceplate configs, preserve styleOverrides.v6, and normalize edge mediums cleanly
    const normalizedBlueprint = normalizeBlueprintForApply(blueprint);
    const safeComment = String(comment || 'Applied from Design Builder AI Preview').trim().slice(0, 240);

    let preApplyBackup = null;
    if (typeof svc.saveRevision === 'function') {
      preApplyBackup = svc.saveRevision(resolvedSceneId, {
        author: identity.actor,
        comment: `Pre-apply backup: ${safeComment}`,
      });
    }

    const applied = svc.applyBlueprint(
      resolvedSceneId,
      normalizedBlueprint,
      {
        mode: cleanMode,
        author: identity.actor,
        comment: safeComment,
      },
      identity
    );

    emitAudit(
      'DESIGN_AGENT_BLUEPRINT_APPLIED',
      `Applied ${applied.mode} blueprint to scene ${applied.scene?.id || resolvedSceneId} by ${identity.actor} (${identity.role})`,
      {
        projectId: applied.scene?.projectId || pid,
        sceneId: applied.scene?.id || resolvedSceneId,
        mode: applied.mode,
        actor: identity.actor,
        role: identity.role,
        backupRevision: preApplyBackup?.revisionNumber ?? applied.previousRevision ?? null,
        activeRevision: applied.activeRevision ?? null,
      }
    );

    return {
      ok: true,
      ...applied,
      backupRevision: preApplyBackup?.revisionNumber ?? applied.previousRevision ?? null,
    };
  }

  function searchComponents({ q = '', category = '', isaRole = '', limit = 30, offset = 0 } = {}) {
    const svc = requireComponentService();
    const boundedLimit = clampLimit(limit, 30, 200);
    const parsedOffset = Math.max(0, Number.isInteger(Number(offset)) ? Number(offset) : 0);
    const result = svc.searchComponents({
      q: String(q || '').trim(),
      category: String(category || '').trim(),
      isaRole: String(isaRole || '').trim(),
      limit: boundedLimit,
      offset: parsedOffset,
    });
    const rawItems = Array.isArray(result?.items) ? result.items : [];
    const items = rawItems.map(formatBridgeComponent);
    return {
      ok: true,
      ...result,
      items,
      components: items,
    };
  }

  function getComponent(idOrSlug) {
    const svc = requireComponentService();
    const key = String(idOrSlug || '').trim();
    if (!key) {
      throw createHttpError(400, 'Component idOrSlug is required.', {
        code: 'COMPONENT_ID_REQUIRED',
      });
    }
    const raw = svc.getComponent(key);
    return {
      ok: true,
      component: formatBridgeComponent(raw),
    };
  }

  function searchTemplates({ q = '', category = '', limit = 30, offset = 0 } = {}) {
    const svc = requireTemplateService();
    const boundedLimit = clampLimit(limit, 30, 200);
    const parsedOffset = Math.max(0, Number.isInteger(Number(offset)) ? Number(offset) : 0);
    const cleanQuery = String(q || '').trim();
    const cleanCategory = String(category || '').trim();
    const result = svc.listTemplates({
      q: cleanQuery,
      category: cleanCategory,
      limit: boundedLimit,
      offset: parsedOffset,
    });
    const rawItems = Array.isArray(result?.items) ? result.items : [];
    const templates = rawItems.map(formatBridgeTemplateSummary);
    return {
      ok: true,
      query: cleanQuery,
      category: cleanCategory,
      total: Number(result?.total ?? templates.length),
      limit: Number(result?.limit ?? boundedLimit),
      offset: Number(result?.offset ?? parsedOffset),
      templates,
    };
  }

  function getTemplate(idOrSlug) {
    const svc = requireTemplateService();
    const key = String(idOrSlug || '').trim();
    if (!key) {
      throw createHttpError(400, 'Template idOrSlug is required.', {
        code: 'TEMPLATE_ID_REQUIRED',
      });
    }
    const raw = svc.getTemplate(key);
    const inner = raw?.template && typeof raw.template === 'object' ? raw.template : {};
    const nodes = Array.isArray(raw?.nodes) ? raw.nodes : (Array.isArray(inner.nodes) ? inner.nodes : []);
    const edges = Array.isArray(raw?.edges) ? raw.edges : (Array.isArray(inner.edges) ? inner.edges : []);
    const layers = Array.isArray(raw?.layers) ? raw.layers : (Array.isArray(inner.layers) ? inner.layers : []);
    const defaultBindings = raw?.defaultBindings ?? inner.defaultBindings ?? {};
    const defaultLogicRules = Array.isArray(raw?.defaultLogicRules)
      ? raw.defaultLogicRules
      : (Array.isArray(inner.defaultLogicRules) ? inner.defaultLogicRules : []);

    return {
      ok: true,
      template: {
        ...raw,
        nodes,
        edges,
        layers,
        defaultBindings,
        defaultLogicRules,
        nodeCount: nodes.length,
        edgeCount: edges.length,
        componentIds: extractUniqueTemplateComponentIds({ nodes }),
      },
    };
  }

  function saveToDesignLibrary(payload, ctx = null) {
    const identity = assertEngineeringWriteAccess(ctx, 'Component Library resources');
    const svc = requireComponentService();

    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw createHttpError(400, 'Component payload must be a JSON object.', {
        code: 'INVALID_COMPONENT_PAYLOAD',
      });
    }

    // MED-3: Validate & sanitize all assets BEFORE calling createComponent to avoid orphan DB rows
    const assetsToUpload = collectAndValidateAssets(payload, payload.slug || payload.name);
    if (assetsToUpload.length > 0 && typeof svc.uploadComponentAsset !== 'function') {
      throw createHttpError(503, 'Component asset upload is not available on componentService.', {
        code: 'ASSET_UPLOAD_UNAVAILABLE',
      });
    }

    // HIGH-3a: Strip ALL camelCase AND snake_case binary/markup asset fields so multi-MiB base64 never leaks into createComponent
    const {
      assets: _assets,
      svg: _svg,
      svgText: _svgText,
      svg_text: _svg_text,
      svg_markup: _svg_markup,
      svgBase64: _svgBase64,
      svg_base64: _svg_base64,
      svgFilename: _svgFilename,
      svg_filename: _svg_filename,
      glb: _glb,
      glbBase64: _glbBase64,
      glb_base64: _glb_base64,
      glbFilename: _glbFilename,
      glb_filename: _glb_filename,
      pngBase64: _pngBase64,
      png_base64: _png_base64,
      thumbBase64: _thumbBase64,
      thumb_base64: _thumb_base64,
      thumbnailBase64: _thumbnailBase64,
      thumbnail_base64: _thumbnail_base64,
      thumbnail_png_base64: _thumbnail_png_base64,
      thumbFilename: _thumbFilename,
      thumb_filename: _thumb_filename,
      ...componentMeta
    } = payload;

    // Resolve valid component library category slug (fallback cleanly if AI sends custom tag like "ai-generated")
    if (typeof svc.listCategories === 'function') {
      const cats = svc.listCategories() || [];
      const catList = Array.isArray(cats) ? cats : (Array.isArray(cats.categories) ? cats.categories : []);
      if (catList.length > 0) {
        const validSet = new Set(catList.flatMap((c) => [c?.slug, c?.id].filter(Boolean).map((s) => String(s).toLowerCase())));
        const requested = String(componentMeta.categorySlug ?? componentMeta.category ?? componentMeta.categoryId ?? '').trim().toLowerCase();
        if (!requested || !validSet.has(requested)) {
          const fallbackSlug = validSet.has('instrumentation')
            ? 'instrumentation'
            : String(catList[0]?.slug || catList[0]?.id || 'instrumentation');
          delete componentMeta.category;
          delete componentMeta.categoryId;
          componentMeta.categorySlug = fallbackSlug;
        }
      }
    }

    // Default dimensions to exact V2 envelope (148 x 122 x 100) when omitted by caller
    if (componentMeta.defaultWidth === undefined && componentMeta.default_width === undefined) {
      componentMeta.defaultWidth = 148;
    }
    if (componentMeta.defaultHeight === undefined && componentMeta.default_height === undefined) {
      componentMeta.defaultHeight = 122;
    }
    if (componentMeta.defaultDepth === undefined && componentMeta.default_depth === undefined) {
      componentMeta.defaultDepth = 100;
    }

    let component = svc.createComponent(componentMeta, identity);
    const uploadedAssets = [];

    try {
      for (const assetSpec of assetsToUpload) {
        const uploaded = svc.uploadComponentAsset(component.id, assetSpec, identity);
        if (uploaded?.component) {
          component = uploaded.component;
        }
        uploadedAssets.push(uploaded?.asset || { kind: assetSpec.kind, filename: assetSpec.filename });
      }
    } catch (uploadErr) {
      if (component?.id && typeof svc.deleteComponent === 'function') {
        try {
          const cleanupPromise = svc.deleteComponent(component.id, { force: true }, identity);
          if (cleanupPromise && typeof cleanupPromise.catch === 'function') {
            cleanupPromise.catch(() => {});
          }
        } catch {
          // Best-effort rollback so no orphan component row remains; preserve original upload error.
        }
      }
      throw uploadErr;
    }

    emitAudit(
      'DESIGN_AGENT_COMPONENT_SAVED',
      `Saved component "${component?.slug || component?.id}" (${uploadedAssets.length} asset(s)) by ${identity.actor} (${identity.role})`,
      {
        componentId: component?.id,
        slug: component?.slug,
        assetCount: uploadedAssets.length,
        actor: identity.actor,
        role: identity.role,
      }
    );

    return {
      ok: true,
      component: formatBridgeComponent(component),
      assets: uploadedAssets,
    };
  }

  function normalizeTemplatePayload(payload) {
    const normalizeDirectEdges = (rawEdges) =>
      rawEdges.map((e) => {
        if (!e || typeof e !== 'object') return e;
        const nextEdge = {
          ...e,
          medium: normalizeCanonicalMedium(e.medium),
        };
        if (
          nextEdge.sourcePortKey === undefined &&
          nextEdge.fromPortKey === undefined &&
          nextEdge.sourcePort === undefined
        ) {
          nextEdge.sourcePortKey = 'out';
        }
        if (
          nextEdge.targetPortKey === undefined &&
          nextEdge.toPortKey === undefined &&
          nextEdge.targetPort === undefined
        ) {
          nextEdge.targetPortKey = 'in';
        }
        return nextEdge;
      });

    const normalizeDirectNodes = (rawNodes) =>
      rawNodes.map((n) => {
        if (!n || typeof n !== 'object') return n;
        const preservedOverrides = cloneStyleOverridesPreservingV6(n.styleOverrides);
        const nextNode = {
          ...n,
          ...(preservedOverrides ? { styleOverrides: preservedOverrides } : {}),
        };
        if (nextNode.componentId === undefined && nextNode.componentSlug === undefined) {
          nextNode.componentId = 'v6-cabinet-01';
        }
        if (nextNode.width === undefined) {
          nextNode.width = 148;
        }
        if (nextNode.height === undefined) {
          nextNode.height = 122;
        }
        return nextNode;
      });

    const normalizeNestedTemplateObject = (tplObj) => ({
      ...tplObj,
      ...(Array.isArray(tplObj.nodes) ? { nodes: normalizeDirectNodes(tplObj.nodes) } : {}),
      ...(Array.isArray(tplObj.edges) ? { edges: normalizeDirectEdges(tplObj.edges) } : {}),
    });

    const bp = payload.blueprint && typeof payload.blueprint === 'object' && !Array.isArray(payload.blueprint)
      ? normalizeBlueprintFaceplates(payload.blueprint)
      : null;
    if (!bp || Array.isArray(payload.nodes) || payload.template || payload.templateJson) {
      const next = { ...payload };
      if (Array.isArray(next.nodes)) {
        next.nodes = normalizeDirectNodes(next.nodes);
      }
      if (Array.isArray(next.edges)) {
        next.edges = normalizeDirectEdges(next.edges);
      }
      if (next.template && typeof next.template === 'object' && !Array.isArray(next.template)) {
        next.template = normalizeNestedTemplateObject(next.template);
      }
      if (typeof next.templateJson === 'string') {
        try {
          const parsed = JSON.parse(next.templateJson);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            next.templateJson = JSON.stringify(normalizeNestedTemplateObject(parsed));
          }
        } catch {
          // Leave malformed JSON string untouched so domain validator returns 400 INVALID_TEMPLATE_GRAPH
        }
      } else if (next.templateJson && typeof next.templateJson === 'object' && !Array.isArray(next.templateJson)) {
        next.templateJson = normalizeNestedTemplateObject(next.templateJson);
      }
      return next;
    }

    const rawNodes = Array.isArray(bp.nodes) ? bp.nodes : [];
    const nodes = rawNodes.map((n, idx) => {
      const p2 = n?.pos2d && typeof n.pos2d === 'object' ? n.pos2d : {};
      const t3 = n?.transform3d && typeof n.transform3d === 'object' ? n.transform3d : null;
      const pos3 = Array.isArray(t3?.position) && t3.position.length >= 3
        ? {
            x: finiteNumberOr(t3.position[0], 0),
            y: finiteNumberOr(t3.position[1], 0),
            z: finiteNumberOr(t3.position[2], 0),
          }
        : undefined;
      const styleOverrides = cloneStyleOverridesPreservingV6(n?.styleOverrides);
      const rawComponentId = String(n?.componentId || n?.componentSlug || '').trim();
      return {
        id: String(n?.nodeId || n?.id || `node-${idx + 1}`).trim(),
        componentId: rawComponentId || 'v6-cabinet-01',
        label: String(n?.label || n?.nodeId || `Node ${idx + 1}`).trim(),
        x: finiteNumberOr(p2.x, 120 + idx * 180),
        y: finiteNumberOr(p2.y, 160),
        width: positiveNumberOr(p2.width ?? p2.w, 148),
        height: positiveNumberOr(p2.height ?? p2.h, 122),
        rotation: finiteNumberOr(p2.rotation ?? p2.rot, 0),
        ...(pos3 ? { position3d: pos3 } : {}),
        ...(t3 ? { transform3d: t3 } : {}),
        layer: String(n?.layerId || n?.layer || 'process').trim(),
        ...(n?.deviceId ? { deviceId: String(n.deviceId).trim() } : {}),
        ...(styleOverrides ? { styleOverrides } : {}),
      };
    });

    const rawEdges = Array.isArray(bp.edges) ? bp.edges : [];
    const edges = rawEdges.map((e, idx) => ({
      id: String(e?.edgeId || e?.id || `edge-${idx + 1}`).trim(),
      sourceNodeId: String(e?.fromNodeId || e?.sourceNodeId || '').trim(),
      sourcePortKey: String(e?.fromPortKey || e?.sourcePortKey || 'out').trim(),
      targetNodeId: String(e?.toNodeId || e?.targetNodeId || '').trim(),
      targetPortKey: String(e?.toPortKey || e?.targetPortKey || 'in').trim(),
      medium: normalizeCanonicalMedium(e?.medium),
    }));

    const rawLayers = Array.isArray(bp.layers) && bp.layers.length > 0 ? bp.layers : undefined;
    const layers = rawLayers
      ? rawLayers.map((l, idx) => ({
          id: String(l?.id || l?.layerKey || `layer-${idx + 1}`).trim(),
          name: String(l?.name || l?.id || `Layer ${idx + 1}`).trim(),
          elevationM: finiteNumberOr(l?.elevationM, 0),
          visible: l?.visible !== false,
        }))
      : undefined;

    return {
      name: payload.name || bp.name || 'AI SCADA Template',
      ...(payload.slug ? { slug: payload.slug } : {}),
      category: payload.category || 'ai-generated',
      ...(payload.industry || bp.industry ? { industry: payload.industry || bp.industry } : {}),
      description: payload.description || '',
      defaultViewMode: bp.viewMode || 'split',
      isaProfile: bp.isaProfile || 'isa101_high_perf',
      nodes,
      edges,
      ...(layers ? { layers } : {}),
      defaultBindings: Array.isArray(bp.bindings) ? bp.bindings : [],
      defaultLogicRules: Array.isArray(bp.logicRules) ? bp.logicRules : [],
    };
  }

  function saveToTemplateLibrary(payload, ctx = null) {
    const identity = assertEngineeringWriteAccess(ctx, 'Plant Template Library resources');
    const svc = requireTemplateService();

    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw createHttpError(400, 'Template payload must be a JSON object.', {
        code: 'INVALID_TEMPLATE_PAYLOAD',
      });
    }

    const normalizedPayload = normalizeTemplatePayload(payload);
    const template = svc.createTemplate(normalizedPayload, identity);

    emitAudit(
      'DESIGN_AGENT_TEMPLATE_SAVED',
      `Saved plant template "${template?.slug || template?.id}" by ${identity.actor} (${identity.role})`,
      {
        templateId: template?.id,
        slug: template?.slug,
        actor: identity.actor,
        role: identity.role,
      }
    );

    return {
      ok: true,
      template,
    };
  }

  return {
    health,
    searchCatalogDevices,
    getCatalogRegisters,
    getProjectCommData,
    getFaceplateContracts,
    getScene,
    applyBlueprint,
    searchComponents,
    getComponent,
    searchTemplates,
    getTemplate,
    saveToDesignLibrary,
    saveToTemplateLibrary,
  };
}
