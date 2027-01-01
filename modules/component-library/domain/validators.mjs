// Pure domain validators, sanitizers, and asset inspectors for the Component Library.
// STRICTLY PURE: zero filesystem I/O, zero SQLite access, zero external dependencies.

import { createHttpError } from '../../_core/httpUtils.mjs';

export const MAX_GLB_BYTES = 25 * 1024 * 1024; // 25 MiB
export const MAX_SVG_BYTES = 2 * 1024 * 1024; // 2 MiB
export const MAX_THUMB_BYTES = 2 * 1024 * 1024; // 2 MiB

export const GLB_MAGIC = 0x46546c67; // "glTF" (little-endian)
export const GLB_VERSION = 2;
export const GLB_CHUNK_JSON = 0x4e4f534a; // "JSON"
export const GLB_CHUNK_BIN = 0x004e4942; // "BIN\0"

export const ASSET_KINDS = Object.freeze(['3d', '2d', 'thumb']);
export const ASSET_KIND_SET = Object.freeze(new Set(ASSET_KINDS));

export const SHA256_REGEX = /^[a-f0-9]{64}$/;
export const SAFE_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
export const SAFE_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const PORT_DIRECTIONS = Object.freeze(new Set(['in', 'out', 'bidirectional']));
export const PORT_MEDIUMS = Object.freeze(
  new Set(['fluid', 'electrical', 'air', 'signal', 'thermal', 'mechanical', 'generic'])
);
export const PART_ANIMATION_TYPES = Object.freeze(
  new Set(['rotate', 'fill', 'color', 'visibility', 'translate', 'scale', 'rotate_angle', 'text', 'needle', 'pulse'])
);
export const TAG_DATA_TYPES = Object.freeze(
  new Set(['boolean', 'number', 'float', 'integer', 'string', 'enum'])
);
export const TAG_ACCESS_MODES = Object.freeze(new Set(['read', 'write', 'read-write']));
export const COMPONENT_STATUSES = Object.freeze(new Set(['active', 'draft', 'archived']));

const INDUSTRIAL_PART_PATTERN = /(rotor|impeller|liquid|level|led|status|indicator|valve|disc|stem|shaft|fan|blade|breaker|arm|needle|damper|coil|gauge|bar|arc|flow|probe|casing)/i;

export const SERVER_OWNED_METADATA_KEYS = Object.freeze(
  new Set(['asset3dMetrics', 'asset2dMetrics', 'assetThumbMetrics'])
);

export const UNSUPPORTED_GLB_EXTENSIONS = Object.freeze([
  'KHR_draco_mesh_compression',
  'KHR_texture_basisu',
  'EXT_meshopt_compression',
]);

const UNSUPPORTED_GLB_EXTENSION_SET = Object.freeze(new Set(UNSUPPORTED_GLB_EXTENSIONS));
const SAFE_GLB_DATA_IMAGE_URI_REGEX = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+$/i;

export const ALLOWED_SVG_TAGS = Object.freeze(
  new Set([
    'svg',
    'g',
    'path',
    'rect',
    'circle',
    'ellipse',
    'line',
    'polyline',
    'polygon',
    'text',
    'tspan',
    'defs',
    'lineargradient',
    'radialgradient',
    'stop',
    'clippath',
    'mask',
    'title',
    'desc',
    'symbol',
  ])
);

const CANONICAL_SVG_TAG_NAMES = Object.freeze({
  lineargradient: 'linearGradient',
  radialgradient: 'radialGradient',
  clippath: 'clipPath',
});

const DROP_SUBTREE_SVG_TAGS = Object.freeze(
  new Set([
    'script',
    'foreignobject',
    'style',
    'iframe',
    'object',
    'embed',
    'animate',
    'animatemotion',
    'animatetransform',
    'set',
    'use',
    'image',
    'audio',
    'video',
    'applet',
    'frame',
    'frameset',
    'meta',
    'link',
    'base',
    'form',
    'input',
    'button',
    'textarea',
    'select',
    'handler',
    'listener',
  ])
);

const TEXT_CONTAINER_SVG_TAGS = Object.freeze(new Set(['text', 'tspan', 'title', 'desc']));
const SAFE_LOCAL_FRAGMENT_REGEX = /^#[a-zA-Z_][a-zA-Z0-9_.:-]*$/;
const SAFE_ATTR_NAME_REGEX = /^[a-zA-Z][a-zA-Z0-9_.:-]*$/;
const BLOCKED_ATTR_NAMES = Object.freeze(
  new Set(['src', 'action', 'formaction', 'srcdoc', 'srcset', 'ping', 'dynsrc', 'lowsrc'])
);

/**
 * Guard against path traversal and enforce strict lowercase 64-hex SHA-256 format.
 *
 * @param {unknown} rawSha
 * @returns {string}
 */
export function assertValidSha256(rawSha) {
  if (typeof rawSha !== 'string') {
    throw createHttpError(400, 'Asset SHA-256 digest must be a 64-character lowercase hex string.', {
      code: 'INVALID_SHA256',
    });
  }
  const sha = rawSha.trim();
  if (
    sha.includes('..') ||
    sha.includes('/') ||
    sha.includes('\\') ||
    sha.includes('\0') ||
    !SHA256_REGEX.test(sha)
  ) {
    throw createHttpError(400, 'Invalid asset SHA-256 digest.', {
      code: 'INVALID_SHA256',
    });
  }
  return sha;
}

/**
 * Validate asset kind ('3d' | '2d' | 'thumb').
 *
 * @param {unknown} rawKind
 * @returns {'3d' | '2d' | 'thumb'}
 */
export function assertValidAssetKind(rawKind) {
  const kind = typeof rawKind === 'string' ? rawKind.trim().toLowerCase() : '';
  if (!ASSET_KIND_SET.has(kind)) {
    throw createHttpError(400, `Invalid asset kind "${String(rawKind ?? '')}". Expected one of: 3d, 2d, thumb.`, {
      code: 'INVALID_ASSET_KIND',
    });
  }
  return /** @type {'3d' | '2d' | 'thumb'} */ (kind);
}

/**
 * Normalize a human-readable string or slug into a URL/DB-safe kebab-case slug.
 *
 * @param {unknown} value
 * @param {string} [fieldName='slug']
 * @returns {string}
 */
export function normalizeSlug(value, fieldName = 'slug') {
  if (typeof value !== 'string') {
    throw createHttpError(400, `${fieldName} must be a non-empty string.`, { code: 'INVALID_SLUG' });
  }
  const slug = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 96)
    .replace(/-+$/g, '');

  if (!slug || !SAFE_SLUG_REGEX.test(slug)) {
    throw createHttpError(400, `${fieldName} "${value}" cannot be normalized to a valid slug.`, {
      code: 'INVALID_SLUG',
    });
  }
  return slug;
}

/**
 * Normalize a safe identifier (component id, part key, port key, tag role).
 *
 * @param {unknown} value
 * @param {string} [fieldName='id']
 * @returns {string}
 */
export function normalizeSafeId(value, fieldName = 'id') {
  if (typeof value !== 'string') {
    throw createHttpError(400, `${fieldName} must be a non-empty string.`, { code: 'INVALID_ID' });
  }
  const trimmed = value.trim();
  if (
    !trimmed ||
    trimmed.includes('..') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    !SAFE_ID_REGEX.test(trimmed)
  ) {
    throw createHttpError(400, `Invalid ${fieldName}: "${trimmed}".`, { code: 'INVALID_ID' });
  }
  return trimmed;
}

/**
 * Normalize an uploaded filename safely (basename only, stripped of path separators).
 *
 * @param {unknown} rawFilename
 * @param {string} fallback
 * @returns {string}
 */
export function sanitizeFilename(rawFilename, fallback) {
  if (typeof rawFilename !== 'string' || !rawFilename.trim()) {
    return fallback;
  }
  const base = rawFilename.replace(/\\/g, '/').split('/').pop() || fallback;
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '').slice(0, 128);
  return cleaned || fallback;
}

function normalizeKey(raw, fallbackPrefix, index) {
  const s = typeof raw === 'string'
    ? raw
      .trim()
      .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
    : '';
  return s || `${fallbackPrefix}_${index + 1}`;
}

function inferPortDirection(name) {
  const lower = String(name || '').toLowerCase();
  if (/(^|[_\-\s])(in|inlet|suction|input|return|supply_in|feed_in|hv_in|dc_in|bus_in|power_in)($|[_\-\s])/.test(lower)) {
    return 'in';
  }
  if (/(^|[_\-\s])(out|outlet|discharge|output|supply|supply_out|feeder_out|lv_out|ac_out|grid_out|shaft_out)($|[_\-\s])/.test(lower)) {
    return 'out';
  }
  return 'bidirectional';
}

function inferPortMedium(name) {
  const lower = String(name || '').toLowerCase();
  if (/(suction|discharge|inlet|outlet|pipe|fluid|water|liquid|chw|cw|vent|flow|tap)/.test(lower)) {
    return 'fluid';
  }
  if (/(power|elec|bus|feeder|grid|hv|lv|dc|ac|pv|ct|vt|phase|breaker|coil)/.test(lower)) {
    return 'electrical';
  }
  if (/(air|duct|hvac|exhaust|intake)/.test(lower)) {
    return 'air';
  }
  if (/(signal|comm|modbus|rs485|analog|trip|control|sensor|data)/.test(lower)) {
    return 'signal';
  }
  if (/(shaft|drive|torque|mech)/.test(lower)) {
    return 'mechanical';
  }
  if (/(heat|thermal|steam)/.test(lower)) {
    return 'thermal';
  }
  return 'generic';
}

function inferPartAnimationType(name) {
  const lower = String(name || '').toLowerCase();
  if (/(rotor|impeller|fan|blade|shaft|turbine|compressor|wheel)/.test(lower)) return 'rotate';
  if (/(liquid|level|fill|bar|arc)/.test(lower)) return 'fill';
  if (/(needle|dial|gauge)/.test(lower)) return 'needle';
  if (/(valve|disc|gate|damper|breaker|arm|switch|handle|stem)/.test(lower)) return 'rotate_angle';
  if (/(led|lamp|beacon|status|alarm|trip|health|grid|temp|indicator)/.test(lower)) return 'color';
  if (/(flow|pulse|power_flow)/.test(lower)) return 'pulse';
  return 'color';
}

function humanizeKey(key) {
  return String(key || '')
    .replace(/^(part|port)[-_]/i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
    .trim();
}

/**
 * Strict glTF 2.0 Binary (.glb) validator & node inspector.
 * Verifies magic bytes 0x46546C67 ("glTF"), version === 2, exact byte length,
 * chunk alignment, valid JSON chunk, and auto-extracts PART_* / PORT_* / industrial nodes.
 *
 * @param {Buffer | Uint8Array} input
 */
export function validateAndInspectGlb(input) {
  if (!input || !(Buffer.isBuffer(input) || input instanceof Uint8Array)) {
    throw createHttpError(400, 'GLB payload must be a binary Buffer or Uint8Array.', {
      code: 'INVALID_GLB',
    });
  }
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);

  if (buf.length === 0) {
    throw createHttpError(400, 'GLB file is empty.', { code: 'INVALID_GLB' });
  }
  if (buf.length > MAX_GLB_BYTES) {
    throw createHttpError(400, `GLB file exceeds maximum allowed size of ${MAX_GLB_BYTES} bytes (25 MB).`, {
      code: 'ASSET_TOO_LARGE',
      maxBytes: MAX_GLB_BYTES,
      actualBytes: buf.length,
    });
  }
  if (buf.length < 20) {
    throw createHttpError(400, 'GLB file is truncated (minimum 20 bytes required for header + JSON chunk header).', {
      code: 'INVALID_GLB',
    });
  }

  const magic = buf.readUInt32LE(0);
  if (magic !== GLB_MAGIC) {
    throw createHttpError(400, `Invalid GLB magic header (0x${magic.toString(16)}); expected 0x46546c67 ("glTF").`, {
      code: 'INVALID_GLB_MAGIC',
    });
  }

  const version = buf.readUInt32LE(4);
  if (version !== GLB_VERSION) {
    throw createHttpError(400, `Unsupported GLB version ${version}; only glTF 2.0 (version 2) is supported.`, {
      code: 'INVALID_GLB_VERSION',
    });
  }

  const declaredLength = buf.readUInt32LE(8);
  if (declaredLength !== buf.length) {
    throw createHttpError(
      400,
      `GLB declared length (${declaredLength}) does not match actual buffer length (${buf.length}).`,
      { code: 'INVALID_GLB_LENGTH' }
    );
  }

  // First chunk MUST be JSON
  const jsonChunkLength = buf.readUInt32LE(12);
  const jsonChunkType = buf.readUInt32LE(16);
  if (jsonChunkType !== GLB_CHUNK_JSON) {
    throw createHttpError(400, 'First GLB chunk must be JSON (0x4E4F534A).', {
      code: 'INVALID_GLB_CHUNK',
    });
  }
  if (jsonChunkLength === 0 || 20 + jsonChunkLength > buf.length) {
    throw createHttpError(400, 'GLB JSON chunk length is invalid or overflows buffer.', {
      code: 'INVALID_GLB_CHUNK',
    });
  }

  const jsonBytes = buf.subarray(20, 20 + jsonChunkLength);
  let gltf;
  try {
    const jsonText = jsonBytes.toString('utf8').replace(/\0+$/g, '').trim();
    gltf = JSON.parse(jsonText);
  } catch {
    throw createHttpError(400, 'GLB JSON chunk contains malformed JSON.', {
      code: 'INVALID_GLB_JSON',
    });
  }

  if (!gltf || typeof gltf !== 'object' || Array.isArray(gltf)) {
    throw createHttpError(400, 'GLB JSON chunk root must be a JSON object.', {
      code: 'INVALID_GLB_JSON',
    });
  }

  if (gltf.asset !== undefined) {
    if (!gltf.asset || typeof gltf.asset !== 'object') {
      throw createHttpError(400, 'GLB JSON asset metadata must be an object.', { code: 'INVALID_GLB_JSON' });
    }
    if (gltf.asset.version !== undefined && !String(gltf.asset.version).startsWith('2')) {
      throw createHttpError(400, `Unsupported glTF asset version "${gltf.asset.version}"; expected 2.x.`, {
        code: 'INVALID_GLB_VERSION',
      });
    }
  }

  // Validate all remaining chunks (e.g., BIN chunk) for structural integrity
  let offset = 20 + jsonChunkLength;
  let chunkIndex = 1;
  while (offset < buf.length) {
    if (offset + 8 > buf.length) {
      throw createHttpError(400, `GLB chunk #${chunkIndex} header is truncated at offset ${offset}.`, {
        code: 'INVALID_GLB_CHUNK',
      });
    }
    const chunkLen = buf.readUInt32LE(offset);
    const chunkType = buf.readUInt32LE(offset + 4);
    if (offset + 8 + chunkLen > buf.length) {
      throw createHttpError(400, `GLB chunk #${chunkIndex} payload overflows buffer at offset ${offset}.`, {
        code: 'INVALID_GLB_CHUNK',
      });
    }
    if (chunkIndex === 1 && chunkType === GLB_CHUNK_JSON) {
      throw createHttpError(400, 'Duplicate JSON chunk found in GLB file.', {
        code: 'INVALID_GLB_CHUNK',
      });
    }
    offset += 8 + chunkLen;
    chunkIndex++;
  }

  // Auto-extract named nodes into suggested parts & ports
  const nodes = Array.isArray(gltf.nodes) ? gltf.nodes : [];
  const extractedParts = [];
  const extractedPorts = [];
  const seenPartKeys = new Set();
  const seenPortKeys = new Set();

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (!node || typeof node !== 'object' || typeof node.name !== 'string') continue;
    const rawName = node.name.trim();
    if (!rawName) continue;

    const translation = Array.isArray(node.translation) && node.translation.length === 3 && node.translation.every((n) => Number.isFinite(Number(n)))
      ? node.translation.map((n) => Number(n))
      : null;

    if (/^port[_-]/i.test(rawName)) {
      const stripped = rawName.replace(/^port[_-]/i, '');
      const portKey = normalizeKey(stripped, 'port', extractedPorts.length);
      if (!seenPortKeys.has(portKey)) {
        seenPortKeys.add(portKey);
        extractedPorts.push({
          portKey,
          label: humanizeKey(stripped) || portKey,
          direction: inferPortDirection(stripped),
          medium: inferPortMedium(stripped),
          position2d: null,
          position3d: translation,
          metadata: { source: 'glb', nodeName: rawName },
        });
      }
      continue;
    }

    if (/^part[_-]/i.test(rawName)) {
      const stripped = rawName.replace(/^part[_-]/i, '');
      const partKey = normalizeKey(stripped, 'part', extractedParts.length);
      if (!seenPartKeys.has(partKey)) {
        seenPartKeys.add(partKey);
        extractedParts.push({
          partKey,
          label: humanizeKey(stripped) || partKey,
          targetNode: rawName,
          svgElementId: null,
          animationType: inferPartAnimationType(stripped),
          defaultState: 'idle',
          tagRole: null,
          config: { source: 'glb' },
        });
      }
      continue;
    }

    if (INDUSTRIAL_PART_PATTERN.test(rawName)) {
      const partKey = normalizeKey(rawName, 'part', extractedParts.length);
      if (!seenPartKeys.has(partKey)) {
        seenPartKeys.add(partKey);
        extractedParts.push({
          partKey,
          label: humanizeKey(rawName) || partKey,
          targetNode: rawName,
          svgElementId: null,
          animationType: inferPartAnimationType(rawName),
          defaultState: 'idle',
          tagRole: null,
          config: { source: 'glb', inferred: true },
        });
      }
    }
  }

  // Security: strictly reject external/relative URIs in GLB buffers & images
  const buffers = Array.isArray(gltf.buffers) ? gltf.buffers : [];
  for (let i = 0; i < buffers.length; i++) {
    const bufferEntry = buffers[i];
    if (!bufferEntry || typeof bufferEntry !== 'object') continue;
    if (bufferEntry.uri !== undefined && bufferEntry.uri !== null && String(bufferEntry.uri).trim() !== '') {
      throw createHttpError(
        400,
        `GLB buffer[${i}] contains disallowed external or non-embedded URI; GLB buffers must use the embedded BIN chunk with omitted uri.`,
        { code: 'INVALID_GLB_EXTERNAL_URI' }
      );
    }
  }

  const images = Array.isArray(gltf.images) ? gltf.images : [];
  for (let i = 0; i < images.length; i++) {
    const imageEntry = images[i];
    if (!imageEntry || typeof imageEntry !== 'object') continue;
    if (imageEntry.uri !== undefined && imageEntry.uri !== null && String(imageEntry.uri).trim() !== '') {
      const rawUri = String(imageEntry.uri).trim();
      if (!SAFE_GLB_DATA_IMAGE_URI_REGEX.test(rawUri)) {
        throw createHttpError(
          400,
          `GLB image[${i}] contains disallowed URI; only embedded bufferView or base64 data:image/(png|jpeg|webp) URIs are permitted.`,
          { code: 'INVALID_GLB_EXTERNAL_URI' }
        );
      }
    }
  }

  // Detect unsupported Three.js runtime extensions
  const unsupportedExtFound = new Set();
  const collectUnsupportedExtensions = (list) => {
    if (!Array.isArray(list)) return;
    for (const ext of list) {
      if (typeof ext === 'string' && UNSUPPORTED_GLB_EXTENSION_SET.has(ext)) {
        unsupportedExtFound.add(ext);
      }
    }
  };
  collectUnsupportedExtensions(gltf.extensionsUsed);
  collectUnsupportedExtensions(gltf.extensionsRequired);

  const meshes = Array.isArray(gltf.meshes) ? gltf.meshes : [];
  const accessors = Array.isArray(gltf.accessors) ? gltf.accessors : [];
  const nodeCount = nodes.length;
  const meshCount = meshes.length;
  const materialCount = Array.isArray(gltf.materials) ? gltf.materials.length : 0;
  const textureCount = Array.isArray(gltf.textures) ? gltf.textures.length : 0;
  const animationCount = Array.isArray(gltf.animations) ? gltf.animations.length : 0;

  let primitiveCount = 0;
  let triangleEstimate = 0;
  for (const mesh of meshes) {
    if (mesh?.extensions && typeof mesh.extensions === 'object') {
      collectUnsupportedExtensions(Object.keys(mesh.extensions));
    }
    const primitives = Array.isArray(mesh?.primitives) ? mesh.primitives : [];
    primitiveCount += primitives.length;
    for (const prim of primitives) {
      if (!prim || typeof prim !== 'object') continue;
      if (prim.extensions && typeof prim.extensions === 'object') {
        collectUnsupportedExtensions(Object.keys(prim.extensions));
      }
      const mode = prim.mode === undefined ? 4 : Number(prim.mode); // 4 = TRIANGLES (glTF default)
      let count = 0;
      if (Number.isInteger(prim.indices) && accessors[prim.indices]) {
        count = Number(accessors[prim.indices].count) || 0;
      } else if (
        prim.attributes &&
        typeof prim.attributes === 'object' &&
        Number.isInteger(prim.attributes.POSITION) &&
        accessors[prim.attributes.POSITION]
      ) {
        count = Number(accessors[prim.attributes.POSITION].count) || 0;
      }
      if (count > 0) {
        if (mode === 4) {
          triangleEstimate += Math.floor(count / 3);
        } else if (mode === 5 || mode === 6) {
          triangleEstimate += Math.max(0, count - 2);
        }
      }
    }
  }
  if (Array.isArray(gltf.textures)) {
    for (const tex of gltf.textures) {
      if (tex?.extensions && typeof tex.extensions === 'object') {
        collectUnsupportedExtensions(Object.keys(tex.extensions));
      }
    }
  }

  const unsupportedExtensions = [...unsupportedExtFound];
  const ULTRA_LIGHT_MAX_BYTES = 220 * 1024;
  const recommendedBudgetOk = buf.length <= ULTRA_LIGHT_MAX_BYTES && primitiveCount <= 12;
  const ultraLight = buf.length <= ULTRA_LIGHT_MAX_BYTES && triangleEstimate <= 12000 && primitiveCount <= 12;

  let performanceTier = 'LIGHT';
  if (buf.length > 5 * 1024 * 1024 || triangleEstimate > 50000 || meshCount > 60) {
    performanceTier = 'HEAVY';
  } else if (buf.length > 1.5 * 1024 * 1024 || triangleEstimate > 12000 || meshCount > 20) {
    performanceTier = 'MEDIUM';
  }
  const budgetTier = ultraLight ? 'ULTRA_LIGHT' : performanceTier;

  const generator = typeof gltf.asset?.generator === 'string' ? gltf.asset.generator : null;
  const asset3dMetrics = {
    byteLength: buf.length,
    version,
    generator,
    nodeCount,
    meshCount,
    primitiveCount,
    materialCount,
    textureCount,
    animationCount,
    triangleEstimate,
    performanceTier,
    budgetTier,
    ultraLight,
    recommendedBudgetOk,
    unsupportedExtensions,
  };

  return {
    valid: true,
    byteLength: buf.length,
    version,
    generator,
    nodeCount,
    meshCount,
    primitiveCount,
    materialCount,
    textureCount,
    animationCount,
    triangleEstimate,
    performanceTier,
    budgetTier,
    ultraLight,
    recommendedBudgetOk,
    unsupportedExtensions,
    asset3dMetrics,
    extracted: {
      parts: extractedParts,
      ports: extractedPorts,
    },
  };
}

export const inspectGlbBuffer = validateAndInspectGlb;

function decodeHtmlEntitiesForCheck(value) {
  return String(value || '')
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code >= 0 ? String.fromCodePoint(Math.min(code, 0x10ffff)) : '';
    })
    .replace(/&#([0-9]+);?/g, (_, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code >= 0 ? String.fromCodePoint(Math.min(code, 0x10ffff)) : '';
    })
    .replace(/&colon;/gi, ':')
    .replace(/&tab;/gi, '\t')
    .replace(/&newline;/gi, '\n')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'");
}

function isDangerousUriValue(rawValue) {
  const decoded = decodeHtmlEntitiesForCheck(rawValue)
    .replace(/[\u0000-\u0020]+/g, '')
    .toLowerCase();

  return (
    decoded.startsWith('javascript:') ||
    decoded.startsWith('vbscript:') ||
    decoded.startsWith('data:text/html') ||
    decoded.startsWith('data:application/xhtml') ||
    decoded.startsWith('data:image/svg+xml') ||
    decoded.startsWith('file:') ||
    decoded.includes('javascript:') ||
    decoded.includes('vbscript:') ||
    decoded.includes('data:text/html')
  );
}

function isUnsafeInlineStyle(rawValue) {
  const rawDecoded = decodeHtmlEntitiesForCheck(rawValue);
  // Reject any CSS backslash escape sequence inside inline style attributes
  if (rawDecoded.includes('\\')) {
    return true;
  }
  const decoded = rawDecoded
    .replace(/[\u0000-\u001f]+/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .toLowerCase();

  return (
    /url\s*\(/i.test(decoded) ||
    /expression\s*\(/i.test(decoded) ||
    /@import\b/i.test(decoded) ||
    /javascript\s*:/i.test(decoded) ||
    /vbscript\s*:/i.test(decoded) ||
    /behavior\s*:/i.test(decoded) ||
    /-moz-binding\s*:/i.test(decoded) ||
    /data\s*:/i.test(decoded)
  );
}

function hasUnsafeUrlReference(rawValue) {
  const decoded = decodeHtmlEntitiesForCheck(rawValue)
    .replace(/[\u0000-\u001f]+/g, '');
  if (!/url\s*\(/i.test(decoded)) return false;

  // Every url(...) in presentation attributes (fill, stroke, clip-path, mask) must target a safe local #id
  const urlRe = /url\s*\(\s*(['"]?)\s*([^)'"]+)\1\s*\)/gi;
  let match;
  let foundAny = false;
  while ((match = urlRe.exec(decoded)) !== null) {
    foundAny = true;
    const target = String(match[2] || '').trim();
    if (!SAFE_LOCAL_FRAGMENT_REGEX.test(target)) {
      return true;
    }
  }
  // If "url(" appeared in a malformed way that didn't match safe syntax, reject it
  return !foundAny;
}

function escapeXmlAttrValue(val) {
  return String(val ?? '')
    .replace(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeXmlText(val) {
  return String(val ?? '')
    .replace(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function isWhitespaceChar(ch) {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
}

function isTagNameChar(ch) {
  const code = ch.charCodeAt(0);
  return (
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    (code >= 48 && code <= 57) || // 0-9
    ch === ':' ||
    ch === '_' ||
    ch === '-' ||
    ch === '.'
  );
}

/**
 * Sanitize parsed attributes for an allowlisted SVG tag.
 * Returns { serializedAttrs: string, attrMap: Record<string, string> }.
 */
function sanitizeAllowlistedAttributes(attrs) {
  const kept = [];
  const attrMap = Object.create(null);

  for (const attr of attrs) {
    const rawName = String(attr.name || '').trim();
    if (!rawName || !SAFE_ATTR_NAME_REGEX.test(rawName)) continue;

    const lowerName = rawName.toLowerCase();
    const rawVal = attr.value ?? '';

    // 1. Drop ALL inline event handlers (on*)
    if (lowerName.startsWith('on')) {
      continue;
    }

    // 2. Drop blocked active/external attributes
    if (BLOCKED_ATTR_NAMES.has(lowerName)) {
      continue;
    }

    // 3. Strictly filter href / *:href — allow ONLY decoded safe local #id fragments
    if (lowerName === 'href' || lowerName.endsWith(':href')) {
      const decodedHref = decodeHtmlEntitiesForCheck(rawVal).replace(/[\u0000-\u0020]+/g, '');
      if (!SAFE_LOCAL_FRAGMENT_REGEX.test(decodedHref)) {
        continue;
      }
      attrMap[lowerName] = decodedHref;
      kept.push(`${rawName}="${escapeXmlAttrValue(decodedHref)}"`);
      continue;
    }

    // 4. Strictly filter xmlns / colon-prefixed attributes
    if (lowerName === 'xmlns') {
      const trimmed = rawVal.trim();
      if (trimmed !== 'http://www.w3.org/2000/svg') {
        continue;
      }
      attrMap[lowerName] = trimmed;
      kept.push(`xmlns="http://www.w3.org/2000/svg"`);
      continue;
    }
    if (lowerName.includes(':')) {
      if (lowerName === 'xmlns:xlink') {
        const trimmed = rawVal.trim();
        if (trimmed === 'http://www.w3.org/1999/xlink') {
          attrMap[lowerName] = trimmed;
          kept.push(`xmlns:xlink="http://www.w3.org/1999/xlink"`);
        }
        continue;
      }
      if (lowerName === 'xml:space') {
        const trimmed = rawVal.trim();
        if (trimmed === 'default' || trimmed === 'preserve') {
          attrMap[lowerName] = trimmed;
          kept.push(`xml:space="${trimmed}"`);
        }
        continue;
      }
      // Reject all other namespace-prefixed attributes
      continue;
    }

    // 5. Drop ALL style attributes containing url(/expression/@import/javascript:/etc.
    if (lowerName === 'style') {
      if (!rawVal.trim() || isUnsafeInlineStyle(rawVal)) {
        continue;
      }
      const trimmedStyle = rawVal.trim();
      attrMap[lowerName] = trimmedStyle;
      kept.push(`style="${escapeXmlAttrValue(trimmedStyle)}"`);
      continue;
    }

    // 6. Drop dangerous URI schemes or unsafe url(...) references on ANY attribute
    if (isDangerousUriValue(rawVal) || hasUnsafeUrlReference(rawVal)) {
      continue;
    }

    attrMap[lowerName] = rawVal;
    if (attr.hasValue) {
      kept.push(`${rawName}="${escapeXmlAttrValue(rawVal)}"`);
    } else {
      kept.push(rawName);
    }
  }

  return {
    serializedAttrs: kept.length > 0 ? ` ${kept.join(' ')}` : '',
    attrMap,
  };
}

/**
 * Strict allowlist tokenizer-sanitizer & metadata extractor for SVG payloads.
 * Pure JS state-machine tokenizer (zero regex tag matching, zero external deps).
 * - Allows ONLY safe geometric/structural SVG elements (no namespace-prefixed tags).
 * - Drops <script>, <foreignObject>, <style>, <iframe>, <object>, <embed>, <animate*>, <set>,
 *   <use>, <image>, <a>, <audio>, <video>, <!DOCTYPE>, <?...?>, <!--...-->, <![CDATA[...]]>.
 * - Properly parses slash-separated attributes (<svg/onload=...>) and quoted/unquoted values.
 * - Drops ALL on* event handlers, unsafe style attributes, and non-local href/*:href values.
 * - Extracts viewBox, id="part-*", data-anim, and data-port="*" metadata cleanly.
 *
 * @param {string | Buffer | Uint8Array} input
 */
export function sanitizeAndInspectSvg(input) {
  let buf;
  if (typeof input === 'string') {
    buf = Buffer.from(input, 'utf8');
  } else if (Buffer.isBuffer(input) || input instanceof Uint8Array) {
    buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  } else {
    throw createHttpError(400, 'SVG payload must be a UTF-8 string or Buffer.', {
      code: 'INVALID_SVG',
    });
  }

  if (buf.length === 0) {
    throw createHttpError(400, 'SVG content is empty.', { code: 'INVALID_SVG' });
  }
  if (buf.length > MAX_SVG_BYTES) {
    throw createHttpError(400, `SVG file exceeds maximum allowed size of ${MAX_SVG_BYTES} bytes (2 MB).`, {
      code: 'ASSET_TOO_LARGE',
      maxBytes: MAX_SVG_BYTES,
      actualBytes: buf.length,
    });
  }

  const raw = buf.toString('utf8').replace(/^\uFEFF/, '');
  const len = raw.length;
  let pos = 0;

  const out = [];
  const openTagStack = []; // canonical names of currently open allowed tags
  const dropSubtreeStack = []; // lower-cased names of active drop-subtree elements
  let rootStarted = false;
  let rootClosed = false;

  let viewBox = null;
  const extractedParts = [];
  const extractedPorts = [];
  const seenParts = new Set();
  const seenPorts = new Set();

  while (pos < len && !rootClosed) {
    if (raw[pos] !== '<') {
      const nextLt = raw.indexOf('<', pos);
      const end = nextLt === -1 ? len : nextLt;
      const textChunk = raw.slice(pos, end);
      pos = end;

      if (!rootStarted || dropSubtreeStack.length > 0) {
        continue;
      }

      const currentParent = openTagStack.length > 0 ? openTagStack[openTagStack.length - 1].toLowerCase() : '';
      if (TEXT_CONTAINER_SVG_TAGS.has(currentParent)) {
        out.push(escapeXmlText(textChunk));
      } else if (/^\s+$/.test(textChunk)) {
        out.push(textChunk);
      }
      continue;
    }

    // Comments: <!-- ... -->
    if (raw.startsWith('<!--', pos)) {
      const endComment = raw.indexOf('-->', pos + 4);
      pos = endComment === -1 ? len : endComment + 3;
      continue;
    }

    // CDATA: <![CDATA[ ... ]]>
    if (raw.slice(pos, pos + 9).toUpperCase() === '<![CDATA[') {
      const endCdata = raw.indexOf(']]>', pos + 9);
      pos = endCdata === -1 ? len : endCdata + 3;
      continue;
    }

    // DOCTYPE / ENTITY / SGML declarations: <! ... > (supports nested [...] internal subset)
    if (raw.startsWith('<!', pos)) {
      pos += 2;
      let bracketDepth = 0;
      let quote = '';
      while (pos < len) {
        const ch = raw[pos++];
        if (quote) {
          if (ch === quote) quote = '';
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === '[') {
          bracketDepth++;
        } else if (ch === ']') {
          if (bracketDepth > 0) bracketDepth--;
        } else if (ch === '>' && bracketDepth === 0) {
          break;
        }
      }
      continue;
    }

    // XML Processing Instructions: <? ... ?>
    if (raw.startsWith('<?', pos)) {
      const endPi = raw.indexOf('?>', pos + 2);
      pos = endPi === -1 ? len : endPi + 2;
      continue;
    }

    // Closing tag: </tagName>
    if (raw.startsWith('</', pos)) {
      pos += 2;
      while (pos < len && isWhitespaceChar(raw[pos])) pos++;
      const nameStart = pos;
      while (pos < len && isTagNameChar(raw[pos])) pos++;
      const rawCloseName = raw.slice(nameStart, pos);

      // Advance until '>' (abort if a new '<' begins)
      while (pos < len && raw[pos] !== '>' && raw[pos] !== '<') {
        pos++;
      }
      if (pos < len && raw[pos] === '>') {
        pos++;
      }

      const lowerClose = rawCloseName.toLowerCase();
      if (!lowerClose) continue;

      if (dropSubtreeStack.length > 0) {
        // Pop matching drop-subtree element (handles nested or mismatched tags safely)
        for (let idx = dropSubtreeStack.length - 1; idx >= 0; idx--) {
          if (dropSubtreeStack[idx] === lowerClose) {
            dropSubtreeStack.length = idx;
            break;
          }
        }
        continue;
      }

      if (!rootStarted || lowerClose.includes(':') || !ALLOWED_SVG_TAGS.has(lowerClose)) {
        continue;
      }

      // Close matching open tag cleanly
      const canonicalClose = CANONICAL_SVG_TAG_NAMES[lowerClose] || lowerClose;
      const matchIdx = openTagStack.lastIndexOf(canonicalClose);
      if (matchIdx !== -1) {
        while (openTagStack.length > matchIdx) {
          const popped = openTagStack.pop();
          out.push(`</${popped}>`);
        }
        if (openTagStack.length === 0) {
          rootClosed = true;
        }
      }
      continue;
    }

    // Opening or self-closing tag: <tagName ...>
    if (pos + 1 < len && /[a-zA-Z]/.test(raw[pos + 1])) {
      pos++; // skip '<'
      const nameStart = pos;
      while (pos < len && isTagNameChar(raw[pos])) pos++;
      const rawTagName = raw.slice(nameStart, pos);
      const lowerTag = rawTagName.toLowerCase();

      // Parse attributes properly (handles whitespace AND slash-separated attributes like <svg/onload=...>)
      const attrs = [];
      let selfClosing = false;
      let abortedByNestedLt = false;

      while (pos < len) {
        // Skip whitespace and stray '/' not followed by '>'
        while (pos < len) {
          const ch = raw[pos];
          if (isWhitespaceChar(ch)) {
            pos++;
            continue;
          }
          if (ch === '/' && raw[pos + 1] !== '>') {
            pos++;
            continue;
          }
          break;
        }
        if (pos >= len) break;

        if (raw[pos] === '<') {
          // Malformed tag such as <scr<script>ipt> — discard malformed prefix and re-parse from '<'
          abortedByNestedLt = true;
          break;
        }
        if (raw[pos] === '>') {
          pos++;
          break;
        }
        if (raw[pos] === '/' && raw[pos + 1] === '>') {
          selfClosing = true;
          pos += 2;
          break;
        }

        // Read attribute name
        const attrNameStart = pos;
        while (pos < len) {
          const ch = raw[pos];
          if (isWhitespaceChar(ch) || ch === '=' || ch === '>' || ch === '/' || ch === '<' || ch === '"' || ch === "'") {
            break;
          }
          pos++;
        }
        const attrName = raw.slice(attrNameStart, pos);
        if (!attrName) {
          pos++;
          continue;
        }

        while (pos < len && isWhitespaceChar(raw[pos])) pos++;

        let attrValue = '';
        let hasValue = false;
        if (pos < len && raw[pos] === '=') {
          hasValue = true;
          pos++; // skip '='
          while (pos < len && isWhitespaceChar(raw[pos])) pos++;

          if (pos < len && (raw[pos] === '"' || raw[pos] === "'")) {
            const quote = raw[pos++];
            const valStart = pos;
            while (pos < len && raw[pos] !== quote) {
              pos++;
            }
            attrValue = raw.slice(valStart, pos);
            if (pos < len && raw[pos] === quote) pos++;
          } else {
            const valStart = pos;
            while (pos < len) {
              const ch = raw[pos];
              if (isWhitespaceChar(ch) || ch === '>' || ch === '<') break;
              if (ch === '/' && raw[pos + 1] === '>') break;
              pos++;
            }
            attrValue = raw.slice(valStart, pos);
          }
        }

        attrs.push({ name: attrName, value: attrValue, hasValue });
      }

      if (abortedByNestedLt) {
        continue;
      }

      // If currently dropping a dangerous subtree, track nesting for matching/dangerous tags
      if (dropSubtreeStack.length > 0) {
        if (!selfClosing && (DROP_SUBTREE_SVG_TAGS.has(lowerTag) || lowerTag.includes(':'))) {
          dropSubtreeStack.push(lowerTag);
        }
        continue;
      }

      // Reject ANY namespace-prefixed element (e.g. <s:script>, <h:iframe>) and drop its subtree
      if (lowerTag.includes(':') || DROP_SUBTREE_SVG_TAGS.has(lowerTag)) {
        if (!selfClosing) {
          dropSubtreeStack.push(lowerTag);
        }
        continue;
      }

      // Non-allowlisted wrapper tags (e.g. <a>): drop the tag itself while sanitizing children
      if (!ALLOWED_SVG_TAGS.has(lowerTag)) {
        continue;
      }

      // Ignore any stray SVG elements prior to root <svg>
      if (!rootStarted) {
        if (lowerTag !== 'svg') {
          continue;
        }
        rootStarted = true;
      }

      const canonicalTag = CANONICAL_SVG_TAG_NAMES[lowerTag] || lowerTag;
      const { serializedAttrs, attrMap } = sanitizeAllowlistedAttributes(attrs);

      // Extract metadata from sanitized allowlisted tag
      if (lowerTag === 'svg' && !viewBox && attrMap.viewbox) {
        viewBox = attrMap.viewbox.trim();
      }

      if (typeof attrMap.id === 'string' && /^part[-_]/i.test(attrMap.id.trim())) {
        const svgElementId = attrMap.id.trim();
        const stripped = svgElementId.replace(/^part[-_]/i, '');
        const partKey = normalizeKey(stripped, 'part', extractedParts.length);
        if (!seenParts.has(partKey)) {
          seenParts.add(partKey);
          extractedParts.push({
            partKey,
            label: attrMap['data-label']?.trim() || humanizeKey(stripped) || partKey,
            targetNode: null,
            svgElementId,
            animationType: PART_ANIMATION_TYPES.has(attrMap['data-anim'])
              ? attrMap['data-anim']
              : inferPartAnimationType(stripped),
            defaultState: attrMap['data-default-state']?.trim() || 'idle',
            tagRole: attrMap['data-tag-role']?.trim() || null,
            config: { source: 'svg', elementTag: lowerTag },
          });
        }
      }

      if (typeof attrMap['data-port'] === 'string' && attrMap['data-port'].trim()) {
        const rawPort = attrMap['data-port'].trim();
        const portKey = normalizeKey(rawPort, 'port', extractedPorts.length);
        if (!seenPorts.has(portKey)) {
          seenPorts.add(portKey);
          const rawDir = (attrMap['data-port-dir'] || attrMap['data-direction'] || '').trim().toLowerCase();
          const rawMed = (attrMap['data-port-medium'] || attrMap['data-medium'] || '').trim().toLowerCase();
          const xVal = Number(attrMap.cx ?? attrMap.x ?? attrMap['data-x']);
          const yVal = Number(attrMap.cy ?? attrMap.y ?? attrMap['data-y']);
          const position2d = Number.isFinite(xVal) && Number.isFinite(yVal) ? { x: xVal, y: yVal } : null;

          extractedPorts.push({
            portKey,
            label: attrMap['data-port-label']?.trim() || humanizeKey(rawPort) || portKey,
            direction: PORT_DIRECTIONS.has(rawDir) ? rawDir : inferPortDirection(rawPort),
            medium: PORT_MEDIUMS.has(rawMed) ? rawMed : inferPortMedium(rawPort),
            position2d,
            position3d: null,
            metadata: { source: 'svg', elementTag: lowerTag },
          });
        }
      }

      if (selfClosing) {
        out.push(`<${canonicalTag}${serializedAttrs}/>`);
        if (lowerTag === 'svg' && openTagStack.length === 0) {
          rootClosed = true;
        }
      } else {
        out.push(`<${canonicalTag}${serializedAttrs}>`);
        openTagStack.push(canonicalTag);
      }
      continue;
    }

    // Stray '<' not starting a valid tag — skip safely
    pos++;
  }

  // Auto-close any remaining open allowlisted tags so XML is always balanced
  while (openTagStack.length > 0) {
    const popped = openTagStack.pop();
    out.push(`</${popped}>`);
  }

  const svg = out.join('').trim();
  if (!rootStarted || !svg.startsWith('<svg')) {
    throw createHttpError(400, 'Invalid SVG: root <svg>...</svg> element is required.', {
      code: 'INVALID_SVG_ROOT',
    });
  }

  const sanitizedBytes = Buffer.byteLength(svg, 'utf8');
  return {
    valid: true,
    sanitizedSvg: svg,
    byteLength: sanitizedBytes,
    viewBox,
    extracted: {
      parts: extractedParts,
      ports: extractedPorts,
    },
  };
}

/**
 * Validate binary thumbnail asset (PNG, JPEG, or WebP).
 *
 * @param {Buffer | Uint8Array} input
 */
export function validateThumbAsset(input) {
  if (!input || !(Buffer.isBuffer(input) || input instanceof Uint8Array)) {
    throw createHttpError(400, 'Thumbnail payload must be binary.', { code: 'INVALID_THUMB' });
  }
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buf.length < 8) {
    throw createHttpError(400, 'Thumbnail image is empty or truncated.', { code: 'INVALID_THUMB' });
  }
  if (buf.length > MAX_THUMB_BYTES) {
    throw createHttpError(400, `Thumbnail exceeds maximum allowed size of ${MAX_THUMB_BYTES} bytes (2 MB).`, {
      code: 'ASSET_TOO_LARGE',
      maxBytes: MAX_THUMB_BYTES,
      actualBytes: buf.length,
    });
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  const isPng =
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a;
  if (isPng) {
    return { valid: true, mimeType: 'image/png', ext: 'png', byteLength: buf.length };
  }

  // JPEG: FF D8 FF
  const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (isJpeg) {
    return { valid: true, mimeType: 'image/jpeg', ext: 'jpg', byteLength: buf.length };
  }

  // WebP: RIFF....WEBP
  const isWebp =
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP';
  if (isWebp) {
    return { valid: true, mimeType: 'image/webp', ext: 'webp', byteLength: buf.length };
  }

  throw createHttpError(400, 'Unsupported thumbnail format. Expected PNG, JPEG, or WebP.', {
    code: 'INVALID_THUMB_FORMAT',
  });
}

/**
 * Validate and normalize component ports array.
 *
 * @param {unknown} rawPorts
 */
export function validatePorts(rawPorts) {
  if (rawPorts === undefined || rawPorts === null) return [];
  if (!Array.isArray(rawPorts)) {
    throw createHttpError(400, 'ports must be an array.', { code: 'INVALID_PORTS' });
  }
  const seen = new Set();
  const out = [];

  for (let i = 0; i < rawPorts.length; i++) {
    const item = rawPorts[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw createHttpError(400, `ports[${i}] must be an object.`, { code: 'INVALID_PORTS' });
    }
    const portKey = normalizeKey(item.portKey ?? item.key ?? item.id ?? item.name, 'port', i);
    if (seen.has(portKey)) {
      throw createHttpError(400, `Duplicate portKey "${portKey}".`, { code: 'DUPLICATE_PORT_KEY' });
    }
    seen.add(portKey);

    const rawDir = String(item.direction || 'bidirectional').trim().toLowerCase();
    const direction = PORT_DIRECTIONS.has(rawDir) ? rawDir : 'bidirectional';

    const rawMed = String(item.medium || 'generic').trim().toLowerCase();
    const medium = PORT_MEDIUMS.has(rawMed) ? rawMed : 'generic';

    let position2d = null;
    if (item.position2d && typeof item.position2d === 'object') {
      const x = Number(item.position2d.x);
      const y = Number(item.position2d.y);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        position2d = { x, y };
      }
    }

    let position3d = null;
    if (Array.isArray(item.position3d) && item.position3d.length === 3 && item.position3d.every((n) => Number.isFinite(Number(n)))) {
      position3d = item.position3d.map((n) => Number(n));
    }

    out.push({
      portKey,
      label: typeof item.label === 'string' && item.label.trim() ? item.label.trim().slice(0, 120) : humanizeKey(portKey),
      direction,
      medium,
      position2d,
      position3d,
      metadata: item.metadata && typeof item.metadata === 'object' && !Array.isArray(item.metadata) ? item.metadata : {},
    });
  }
  return out;
}

/**
 * Validate and normalize component animatable parts array.
 *
 * @param {unknown} rawParts
 */
export function validateParts(rawParts) {
  if (rawParts === undefined || rawParts === null) return [];
  if (!Array.isArray(rawParts)) {
    throw createHttpError(400, 'parts must be an array.', { code: 'INVALID_PARTS' });
  }
  const seen = new Set();
  const out = [];

  for (let i = 0; i < rawParts.length; i++) {
    const item = rawParts[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw createHttpError(400, `parts[${i}] must be an object.`, { code: 'INVALID_PARTS' });
    }
    const partKey = normalizeKey(item.partKey ?? item.key ?? item.id ?? item.name, 'part', i);
    if (seen.has(partKey)) {
      throw createHttpError(400, `Duplicate partKey "${partKey}".`, { code: 'DUPLICATE_PART_KEY' });
    }
    seen.add(partKey);

    const rawAnim = String(item.animationType || 'color').trim().toLowerCase();
    const animationType = PART_ANIMATION_TYPES.has(rawAnim) ? rawAnim : 'color';

    out.push({
      partKey,
      label: typeof item.label === 'string' && item.label.trim() ? item.label.trim().slice(0, 120) : humanizeKey(partKey),
      targetNode: typeof item.targetNode === 'string' && item.targetNode.trim() ? item.targetNode.trim().slice(0, 128) : null,
      svgElementId: typeof item.svgElementId === 'string' && item.svgElementId.trim() ? item.svgElementId.trim().slice(0, 128) : null,
      animationType,
      defaultState: typeof item.defaultState === 'string' && item.defaultState.trim() ? item.defaultState.trim().slice(0, 64) : 'idle',
      tagRole: typeof item.tagRole === 'string' && item.tagRole.trim() ? item.tagRole.trim().slice(0, 64) : null,
      config: item.config && typeof item.config === 'object' && !Array.isArray(item.config) ? item.config : {},
    });
  }
  return out;
}

/**
 * Validate and normalize UDT semantic tag contracts array.
 *
 * @param {unknown} rawContracts
 */
export function validateTagContracts(rawContracts) {
  if (rawContracts === undefined || rawContracts === null) return [];
  if (!Array.isArray(rawContracts)) {
    throw createHttpError(400, 'tagContracts must be an array.', { code: 'INVALID_TAG_CONTRACTS' });
  }
  const seen = new Set();
  const out = [];

  for (let i = 0; i < rawContracts.length; i++) {
    const item = rawContracts[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw createHttpError(400, `tagContracts[${i}] must be an object.`, { code: 'INVALID_TAG_CONTRACTS' });
    }
    const role = normalizeKey(item.role ?? item.key ?? item.name, 'tag', i);
    if (seen.has(role)) {
      throw createHttpError(400, `Duplicate tagContract role "${role}".`, { code: 'DUPLICATE_TAG_ROLE' });
    }
    seen.add(role);

    const rawType = String(item.dataType || 'number').trim().toLowerCase();
    const dataType = TAG_DATA_TYPES.has(rawType) ? rawType : 'number';

    const rawAccess = String(item.access || 'read').trim().toLowerCase();
    const access = TAG_ACCESS_MODES.has(rawAccess) ? rawAccess : 'read';

    const matchPatterns = Array.isArray(item.matchPatterns)
      ? [...new Set(item.matchPatterns.filter((p) => typeof p === 'string' && p.trim()).map((p) => p.trim().slice(0, 120)))]
      : [];

    let defaultRange = null;
    if (item.defaultRange && typeof item.defaultRange === 'object') {
      const min = Number(item.defaultRange.min);
      const max = Number(item.defaultRange.max);
      if (Number.isFinite(min) && Number.isFinite(max) && min <= max) {
        defaultRange = { min, max };
      }
    }

    out.push({
      role,
      label: typeof item.label === 'string' && item.label.trim() ? item.label.trim().slice(0, 120) : humanizeKey(role),
      dataType,
      unit: typeof item.unit === 'string' && item.unit.trim() ? item.unit.trim().slice(0, 32) : '',
      required: item.required === true,
      access,
      matchPatterns,
      defaultRange,
      description: typeof item.description === 'string' ? item.description.trim().slice(0, 500) : '',
    });
  }
  return out;
}

function normalizePositiveDim(raw, fallback) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0 || n > 100000) {
    throw createHttpError(400, `Dimension value "${raw}" must be a positive finite number.`, {
      code: 'INVALID_DIMENSION',
    });
  }
  return Number(n);
}

/**
 * Validate create or update component payload.
 *
 * @param {Record<string, any>} payload
 * @param {{ partial?: boolean }} [options]
 */
export function validateComponentInput(payload, { partial = false } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw createHttpError(400, 'Component payload must be a JSON object.', { code: 'INVALID_PAYLOAD' });
  }

  const out = {};

  if (!partial || payload.name !== undefined) {
    if (typeof payload.name !== 'string' || !payload.name.trim()) {
      throw createHttpError(400, 'Component "name" is required and must be a non-empty string.', {
        code: 'INVALID_NAME',
      });
    }
    out.name = payload.name.trim().slice(0, 160);
  }

  if (!partial || payload.slug !== undefined) {
    const slugSource = payload.slug !== undefined ? payload.slug : out.name;
    out.slug = normalizeSlug(slugSource, 'slug');
  }

  if (payload.id !== undefined && !partial) {
    out.id = normalizeSafeId(payload.id, 'id');
  }

  if (!partial || payload.categorySlug !== undefined || payload.category !== undefined || payload.categoryId !== undefined) {
    const rawCat = payload.categorySlug ?? payload.category ?? payload.categoryId;
    if (rawCat !== undefined && rawCat !== null && String(rawCat).trim() !== '') {
      out.categoryRef = String(rawCat).trim();
    } else if (!partial) {
      out.categoryRef = 'instrumentation';
    }
  }

  if (!partial || payload.isaRole !== undefined) {
    const rawRole = typeof payload.isaRole === 'string' ? payload.isaRole.trim().toLowerCase() : '';
    out.isaRole = rawRole ? rawRole.replace(/[^a-z0-9_-]+/g, '-').slice(0, 64) : 'generic';
  }

  if (!partial || payload.description !== undefined) {
    out.description = typeof payload.description === 'string' ? payload.description.trim().slice(0, 2000) : '';
  }

  if (!partial || payload.keywords !== undefined) {
    if (Array.isArray(payload.keywords)) {
      out.keywords = [
        ...new Set(
          payload.keywords
            .filter((k) => typeof k === 'string' && k.trim())
            .map((k) => k.trim().toLowerCase().slice(0, 64))
        ),
      ];
    } else if (typeof payload.keywords === 'string') {
      out.keywords = [
        ...new Set(
          payload.keywords
            .split(/[,;]+/)
            .map((k) => k.trim().toLowerCase().slice(0, 64))
            .filter(Boolean)
        ),
      ];
    } else if (!partial) {
      out.keywords = [];
    }
  }

  if (!partial || payload.manufacturer !== undefined) {
    out.manufacturer = typeof payload.manufacturer === 'string' ? payload.manufacturer.trim().slice(0, 120) : '';
  }

  if (!partial || payload.modelNumber !== undefined) {
    out.modelNumber = typeof payload.modelNumber === 'string' ? payload.modelNumber.trim().slice(0, 120) : '';
  }

  if (!partial || payload.status !== undefined) {
    const rawStatus = typeof payload.status === 'string' ? payload.status.trim().toLowerCase() : 'active';
    if (!COMPONENT_STATUSES.has(rawStatus)) {
      throw createHttpError(400, `Invalid status "${rawStatus}". Expected active, draft, or archived.`, {
        code: 'INVALID_STATUS',
      });
    }
    out.status = rawStatus;
  }

  if (!partial || payload.defaultWidth !== undefined) {
    out.defaultWidth = normalizePositiveDim(payload.defaultWidth, 120);
  }
  if (!partial || payload.defaultHeight !== undefined) {
    out.defaultHeight = normalizePositiveDim(payload.defaultHeight, 120);
  }
  if (!partial || payload.defaultDepth !== undefined) {
    out.defaultDepth = normalizePositiveDim(payload.defaultDepth, 120);
  }

  if (!partial || payload.metadata !== undefined) {
    if (payload.metadata !== undefined && (typeof payload.metadata !== 'object' || Array.isArray(payload.metadata) || payload.metadata === null)) {
      throw createHttpError(400, 'metadata must be a JSON object.', { code: 'INVALID_METADATA' });
    }
    const cleanMeta = {};
    if (payload.metadata && typeof payload.metadata === 'object') {
      for (const [k, v] of Object.entries(payload.metadata)) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        // Strip server-owned computed metrics to prevent stored XSS / telemetry forgery
        if (SERVER_OWNED_METADATA_KEYS.has(k)) continue;
        cleanMeta[k] = v;
      }
    }
    out.metadata = cleanMeta;
  }

  if (!partial || payload.ports !== undefined) {
    out.ports = validatePorts(payload.ports);
  }

  if (!partial || payload.parts !== undefined) {
    out.parts = validateParts(payload.parts);
  }

  if (!partial || payload.tagContracts !== undefined) {
    out.tagContracts = validateTagContracts(payload.tagContracts);
  }

  return out;
}

/**
 * Decode a base64 payload (optionally stripping a data URL prefix) into a Buffer.
 *
 * @param {unknown} rawBase64
 * @returns {Buffer}
 */
export function decodeBase64Payload(rawBase64) {
  if (Buffer.isBuffer(rawBase64)) return rawBase64;
  if (rawBase64 instanceof Uint8Array) return Buffer.from(rawBase64);
  if (typeof rawBase64 !== 'string' || !rawBase64.trim()) {
    throw createHttpError(400, 'contentBase64 is required and must be a non-empty base64 string.', {
      code: 'INVALID_BASE64',
    });
  }
  const stripped = rawBase64.trim().replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
  if (!stripped || !/^[A-Za-z0-9+/]*={0,2}$/.test(stripped) || stripped.length % 4 !== 0) {
    throw createHttpError(400, 'contentBase64 is not valid base64 encoding.', {
      code: 'INVALID_BASE64',
    });
  }
  return Buffer.from(stripped, 'base64');
}
