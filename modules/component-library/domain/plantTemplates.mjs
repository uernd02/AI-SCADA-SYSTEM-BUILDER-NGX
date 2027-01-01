// Pure domain validators and starter industrial plant templates for the Component Library.
// STRICTLY PURE: zero filesystem I/O, zero SQLite access, zero DOM, zero external dependencies.

import { createHttpError } from '../../_core/httpUtils.mjs';
import { normalizeSafeId, normalizeSlug } from './validators.mjs';
import { V2_PLANT_AREA_TEMPLATES } from './v2Dataset.mjs';

export const STARTER_TEMPLATES_SEED_KEY = 'v2-starter-plant-templates-200-v1';
export const STARTER_TEMPLATES_VERSION = '2.0.0';

// Legacy V1 starter template IDs to retire cleanly (never touches user-created custom templates).
export const LEGACY_STARTER_TEMPLATE_IDS = Object.freeze([
  'tpl-water-pumping-station',
  'tpl-hvac-chiller-plant',
  'tpl-solar-microgrid',
  'tpl-chemical-mixing-skid',
]);

export const TEMPLATE_VIEW_MODES = Object.freeze(new Set(['2d', '3d', 'split']));
export const MAX_TEMPLATE_NODES = 200;
export const MAX_TEMPLATE_EDGES = 400;
export const MAX_TEMPLATE_LAYERS = 50;
export const MAX_TEMPLATE_LOGIC_RULES = 250;
export const MAX_TEMPLATE_BINDINGS = 500;

const SAFE_PROFILE_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const SAFE_MEDIUMS = Object.freeze(
  new Set(['fluid', 'electrical', 'air', 'signal', 'thermal', 'mechanical', 'generic'])
);

const MAX_STRIP_PROTO_DEPTH = 12;

function stripProtoValue(val, depth = 0) {
  if (val === null || val === undefined || typeof val !== 'object') return val;
  if (depth >= MAX_STRIP_PROTO_DEPTH) {
    return Array.isArray(val) ? [] : {};
  }
  if (Array.isArray(val)) {
    return val.map((item) => stripProtoValue(item, depth + 1));
  }
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    out[k] = stripProtoValue(v, depth + 1);
  }
  return out;
}

function stripProtoKeys(obj, depth = 0) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
  return stripProtoValue(obj, depth);
}

/**
 * Pure 2D-to-3D coordinate alignment helper:
 *   x3 = (x2 + w/2 - 500) / 40
 *   z3 = (y2 + h/2 - 320) / 40
 *
 * @param {number} x2
 * @param {number} y2
 * @param {number} width
 * @param {number} height
 * @param {number} [y3=0]
 * @returns {{ x: number, y: number, z: number }}
 */
export function align2dTo3dPosition(x2, y2, width, height, y3 = 0) {
  const x3 = Number(((x2 + width / 2 - 500) / 40).toFixed(4));
  const z3 = Number(((y2 + height / 2 - 320) / 40).toFixed(4));
  return { x: x3, y: Number(y3) || 0, z: z3 };
}

function normalizeFiniteNumber(val, fallback, fieldName) {
  if (val === undefined || val === null || val === '') return fallback;
  const n = Number(val);
  if (!Number.isFinite(n)) {
    throw createHttpError(400, `${fieldName} must be a finite number.`, {
      code: 'INVALID_TEMPLATE_NUMBER',
    });
  }
  return n;
}

function validateLogicRulesArray(rawRules, fieldPath, maxCount = MAX_TEMPLATE_LOGIC_RULES) {
  if (rawRules === undefined || rawRules === null) return [];
  if (!Array.isArray(rawRules)) {
    throw createHttpError(400, `${fieldPath} must be an array.`, {
      code: 'INVALID_TEMPLATE_LOGIC_RULES',
    });
  }
  if (rawRules.length > maxCount) {
    throw createHttpError(400, `${fieldPath} exceeds maximum of ${maxCount} rules.`, {
      code: 'TEMPLATE_LIMIT_EXCEEDED',
    });
  }
  return rawRules.map((rule, idx) => {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
      throw createHttpError(400, `${fieldPath}[${idx}] must be an object.`, {
        code: 'INVALID_TEMPLATE_LOGIC_RULES',
      });
    }
    const clean = stripProtoKeys(rule);
    return {
      id: typeof clean.id === 'string' && clean.id.trim() ? clean.id.trim().slice(0, 128) : `rule-${idx + 1}`,
      name: typeof clean.name === 'string' ? clean.name.trim().slice(0, 160) : `Rule ${idx + 1}`,
      enabled: clean.enabled !== false,
      trigger: clean.trigger && typeof clean.trigger === 'object' && !Array.isArray(clean.trigger)
        ? stripProtoKeys(clean.trigger)
        : {},
      action: clean.action && typeof clean.action === 'object' && !Array.isArray(clean.action)
        ? stripProtoKeys(clean.action)
        : {},
      elseAction: clean.elseAction && typeof clean.elseAction === 'object' && !Array.isArray(clean.elseAction)
        ? stripProtoKeys(clean.elseAction)
        : null,
      ...(clean.nodeId ? { nodeId: String(clean.nodeId).trim().slice(0, 128) } : {}),
    };
  });
}

function validateTemplateNodes(rawNodes) {
  if (rawNodes === undefined || rawNodes === null) return [];
  if (!Array.isArray(rawNodes)) {
    throw createHttpError(400, 'template.nodes must be an array.', { code: 'INVALID_TEMPLATE_NODES' });
  }
  if (rawNodes.length > MAX_TEMPLATE_NODES) {
    throw createHttpError(400, `template.nodes exceeds maximum limit of ${MAX_TEMPLATE_NODES} nodes.`, {
      code: 'TEMPLATE_LIMIT_EXCEEDED',
    });
  }

  const seenIds = new Set();
  return rawNodes.map((raw, idx) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw createHttpError(400, `template.nodes[${idx}] must be an object.`, {
        code: 'INVALID_TEMPLATE_NODES',
      });
    }
    const id = normalizeSafeId(raw.id ?? `node-${idx + 1}`, `nodes[${idx}].id`);
    if (seenIds.has(id)) {
      throw createHttpError(400, `Duplicate template node id "${id}".`, {
        code: 'DUPLICATE_TEMPLATE_NODE',
      });
    }
    seenIds.add(id);

    const componentId = normalizeSafeId(
      raw.componentId ?? raw.componentSlug,
      `nodes[${idx}].componentId`
    );

    const x = normalizeFiniteNumber(raw.x, 100, `nodes[${idx}].x`);
    const y = normalizeFiniteNumber(raw.y, 100, `nodes[${idx}].y`);
    const width = normalizeFiniteNumber(raw.width, 120, `nodes[${idx}].width`);
    const height = normalizeFiniteNumber(raw.height, 120, `nodes[${idx}].height`);
    if (width <= 0 || height <= 0) {
      throw createHttpError(400, `nodes[${idx}] width and height must be positive.`, {
        code: 'INVALID_TEMPLATE_NODES',
      });
    }
    const rotation = normalizeFiniteNumber(raw.rotation, 0, `nodes[${idx}].rotation`);

    let position3d;
    if (Array.isArray(raw.position3d) && raw.position3d.length === 3) {
      position3d = {
        x: normalizeFiniteNumber(raw.position3d[0], 0, `nodes[${idx}].position3d[0]`),
        y: normalizeFiniteNumber(raw.position3d[1], 0, `nodes[${idx}].position3d[1]`),
        z: normalizeFiniteNumber(raw.position3d[2], 0, `nodes[${idx}].position3d[2]`),
      };
    } else if (raw.position3d && typeof raw.position3d === 'object' && !Array.isArray(raw.position3d)) {
      const aligned = align2dTo3dPosition(x, y, width, height, 0);
      position3d = {
        x: normalizeFiniteNumber(raw.position3d.x, aligned.x, `nodes[${idx}].position3d.x`),
        y: normalizeFiniteNumber(raw.position3d.y, aligned.y, `nodes[${idx}].position3d.y`),
        z: normalizeFiniteNumber(raw.position3d.z, aligned.z, `nodes[${idx}].position3d.z`),
      };
    } else {
      position3d = align2dTo3dPosition(x, y, width, height, 0);
    }

    const nodeLogicRules = validateLogicRulesArray(raw.logicRules, `nodes[${idx}].logicRules`, 50);
    const bindings = raw.bindings && typeof raw.bindings === 'object' && !Array.isArray(raw.bindings)
      ? stripProtoKeys(raw.bindings)
      : {};
    const metadata = raw.metadata && typeof raw.metadata === 'object' && !Array.isArray(raw.metadata)
      ? stripProtoKeys(raw.metadata)
      : {};
    const styleOverrides = raw.styleOverrides && typeof raw.styleOverrides === 'object' && !Array.isArray(raw.styleOverrides)
      ? stripProtoKeys(raw.styleOverrides)
      : undefined;
    const transform3d = raw.transform3d && typeof raw.transform3d === 'object' && !Array.isArray(raw.transform3d)
      ? stripProtoKeys(raw.transform3d)
      : undefined;

    let deviceId;
    if (raw.deviceId !== undefined && raw.deviceId !== null) {
      if (typeof raw.deviceId !== 'string') {
        throw createHttpError(400, `nodes[${idx}].deviceId must be a string.`, {
          code: 'INVALID_TEMPLATE_NODES',
        });
      }
      const trimmedDeviceId = raw.deviceId.trim().slice(0, 128);
      if (trimmedDeviceId) {
        deviceId = trimmedDeviceId;
      }
    }

    let deviceIds;
    if (raw.deviceIds !== undefined && raw.deviceIds !== null) {
      if (!Array.isArray(raw.deviceIds)) {
        throw createHttpError(400, `nodes[${idx}].deviceIds must be an array.`, {
          code: 'INVALID_TEMPLATE_NODES',
        });
      }
      const seenDeviceIds = new Set();
      const cleanedDeviceIds = [];
      for (let dIdx = 0; dIdx < raw.deviceIds.length && cleanedDeviceIds.length < 32; dIdx++) {
        const entry = raw.deviceIds[dIdx];
        if (typeof entry !== 'string') {
          throw createHttpError(400, `nodes[${idx}].deviceIds[${dIdx}] must be a string.`, {
            code: 'INVALID_TEMPLATE_NODES',
          });
        }
        const trimmed = entry.trim().slice(0, 128);
        if (trimmed && !seenDeviceIds.has(trimmed)) {
          seenDeviceIds.add(trimmed);
          cleanedDeviceIds.push(trimmed);
        }
      }
      deviceIds = cleanedDeviceIds;
    }

    return {
      id,
      componentId,
      label: typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim().slice(0, 160) : id,
      tagPrefix: typeof raw.tagPrefix === 'string' ? raw.tagPrefix.trim().slice(0, 80) : '',
      x,
      y,
      width,
      height,
      rotation,
      position3d,
      ...(transform3d ? { transform3d } : {}),
      layer: typeof raw.layer === 'string' && raw.layer.trim() ? raw.layer.trim().slice(0, 64) : 'process',
      ...(deviceId ? { deviceId } : {}),
      ...(deviceIds !== undefined ? { deviceIds } : {}),
      ...(styleOverrides ? { styleOverrides } : {}),
      bindings,
      logicRules: nodeLogicRules,
      metadata,
    };
  });
}

function validateTemplateEdges(rawEdges) {
  if (rawEdges === undefined || rawEdges === null) return [];
  if (!Array.isArray(rawEdges)) {
    throw createHttpError(400, 'template.edges must be an array.', { code: 'INVALID_TEMPLATE_EDGES' });
  }
  if (rawEdges.length > MAX_TEMPLATE_EDGES) {
    throw createHttpError(400, `template.edges exceeds maximum limit of ${MAX_TEMPLATE_EDGES} edges.`, {
      code: 'TEMPLATE_LIMIT_EXCEEDED',
    });
  }

  const seenIds = new Set();
  return rawEdges.map((raw, idx) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw createHttpError(400, `template.edges[${idx}] must be an object.`, {
        code: 'INVALID_TEMPLATE_EDGES',
      });
    }
    const id = normalizeSafeId(raw.id ?? `edge-${idx + 1}`, `edges[${idx}].id`);
    if (seenIds.has(id)) {
      throw createHttpError(400, `Duplicate template edge id "${id}".`, {
        code: 'DUPLICATE_TEMPLATE_EDGE',
      });
    }
    seenIds.add(id);

    const sourceNodeId = normalizeSafeId(
      raw.sourceNodeId ?? raw.fromNodeId ?? raw.source,
      `edges[${idx}].sourceNodeId`
    );
    const targetNodeId = normalizeSafeId(
      raw.targetNodeId ?? raw.toNodeId ?? raw.target,
      `edges[${idx}].targetNodeId`
    );
    const sourcePortKey = normalizeSafeId(
      raw.sourcePortKey ?? raw.fromPortKey ?? raw.sourcePort ?? 'outlet',
      `edges[${idx}].sourcePortKey`
    );
    const targetPortKey = normalizeSafeId(
      raw.targetPortKey ?? raw.toPortKey ?? raw.targetPort ?? 'inlet',
      `edges[${idx}].targetPortKey`
    );

    const rawMed = String(raw.medium || 'fluid').trim().toLowerCase();
    const medium = SAFE_MEDIUMS.has(rawMed) ? rawMed : 'generic';

    const waypoints = Array.isArray(raw.waypoints)
      ? raw.waypoints
        .slice(0, 32)
        .filter((pt) => pt && typeof pt === 'object' && Number.isFinite(Number(pt.x)) && Number.isFinite(Number(pt.y)))
        .map((pt) => ({ x: Number(pt.x), y: Number(pt.y) }))
      : [];

    return {
      id,
      sourceNodeId,
      sourcePortKey,
      targetNodeId,
      targetPortKey,
      medium,
      label: typeof raw.label === 'string' ? raw.label.trim().slice(0, 120) : '',
      waypoints,
      style: raw.style && typeof raw.style === 'object' && !Array.isArray(raw.style) ? stripProtoKeys(raw.style) : {},
    };
  });
}

function validateTemplateLayers(rawLayers) {
  if (rawLayers === undefined || rawLayers === null) {
    return [
      { id: 'process', name: 'Process & Piping', elevationM: 0, visible: true, locked: false },
      { id: 'electrical', name: 'Electrical & Power', elevationM: 0, visible: true, locked: false },
      { id: 'instrumentation', name: 'Instrumentation & Control', elevationM: 0, visible: true, locked: false },
    ];
  }
  if (!Array.isArray(rawLayers)) {
    throw createHttpError(400, 'template.layers must be an array.', { code: 'INVALID_TEMPLATE_LAYERS' });
  }
  if (rawLayers.length > MAX_TEMPLATE_LAYERS) {
    throw createHttpError(400, `template.layers exceeds maximum limit of ${MAX_TEMPLATE_LAYERS}.`, {
      code: 'TEMPLATE_LIMIT_EXCEEDED',
    });
  }
  return rawLayers.map((raw, idx) => {
    if (typeof raw === 'string' && raw.trim()) {
      const id = normalizeSafeId(raw.trim(), `layers[${idx}]`);
      return { id, name: raw.trim().slice(0, 80), elevationM: 0, visible: true, locked: false };
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw createHttpError(400, `template.layers[${idx}] must be an object.`, {
        code: 'INVALID_TEMPLATE_LAYERS',
      });
    }
    const id = normalizeSafeId(raw.id ?? `layer-${idx + 1}`, `layers[${idx}].id`);
    const elevationM = normalizeFiniteNumber(
      raw.elevationM ?? raw.elevation_m ?? raw.elevation3d,
      0,
      `layers[${idx}].elevationM`
    );
    return {
      id,
      name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 80) : id,
      elevationM,
      visible: raw.visible !== false,
      locked: raw.locked === true,
    };
  });
}

function validateDefaultBindings(rawBindings) {
  if (rawBindings === undefined || rawBindings === null) return {};
  if (Array.isArray(rawBindings)) {
    if (rawBindings.length > MAX_TEMPLATE_BINDINGS) {
      throw createHttpError(400, `defaultBindings exceeds maximum of ${MAX_TEMPLATE_BINDINGS} entries.`, {
        code: 'TEMPLATE_LIMIT_EXCEEDED',
      });
    }
    return rawBindings.map((item, idx) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw createHttpError(400, `defaultBindings[${idx}] must be an object.`, {
          code: 'INVALID_TEMPLATE_BINDINGS',
        });
      }
      return stripProtoKeys(item);
    });
  }
  if (typeof rawBindings === 'object') {
    const entries = Object.entries(rawBindings);
    if (entries.length > MAX_TEMPLATE_BINDINGS) {
      throw createHttpError(400, `defaultBindings exceeds maximum of ${MAX_TEMPLATE_BINDINGS} entries.`, {
        code: 'TEMPLATE_LIMIT_EXCEEDED',
      });
    }
    const out = {};
    for (const [k, v] of entries) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      out[k] = stripProtoValue(v, 1);
    }
    return out;
  }
  throw createHttpError(400, 'defaultBindings must be an object or array.', {
    code: 'INVALID_TEMPLATE_BINDINGS',
  });
}

/**
 * Validate create or update plant template payload.
 *
 * @param {Record<string, any>} input
 * @param {{ partial?: boolean }} [options]
 */
export function validatePlantTemplateInput(input, { partial = false } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw createHttpError(400, 'Plant template payload must be a JSON object.', {
      code: 'INVALID_TEMPLATE_PAYLOAD',
    });
  }

  const out = {};

  if (!partial || input.name !== undefined) {
    if (typeof input.name !== 'string' || !input.name.trim()) {
      throw createHttpError(400, 'Plant template "name" is required and must be a non-empty string.', {
        code: 'INVALID_TEMPLATE_NAME',
      });
    }
    out.name = input.name.trim().slice(0, 160);
  }

  if (!partial || input.slug !== undefined) {
    const slugSource = input.slug !== undefined ? input.slug : out.name;
    out.slug = normalizeSlug(slugSource, 'slug');
  }

  if (!partial && input.id !== undefined) {
    out.id = normalizeSafeId(input.id, 'id');
  }

  if (!partial || input.category !== undefined) {
    const rawCat = typeof input.category === 'string' ? input.category.trim() : '';
    if (!rawCat) {
      if (!partial) {
        throw createHttpError(400, 'Plant template "category" is required.', {
          code: 'INVALID_TEMPLATE_CATEGORY',
        });
      }
    } else {
      out.category = normalizeSlug(rawCat, 'category').slice(0, 80);
    }
  }

  if (!partial || input.industry !== undefined) {
    out.industry = typeof input.industry === 'string' ? input.industry.trim().slice(0, 120) : '';
  }

  if (!partial || input.description !== undefined) {
    out.description = typeof input.description === 'string' ? input.description.trim().slice(0, 2000) : '';
  }

  const rawViewMode = input.defaultViewMode ?? input.default_view_mode;
  if (!partial || rawViewMode !== undefined) {
    const mode = rawViewMode === undefined ? 'split' : String(rawViewMode).trim().toLowerCase();
    if (!TEMPLATE_VIEW_MODES.has(mode)) {
      throw createHttpError(400, `Invalid defaultViewMode "${mode}". Expected one of: 2d, 3d, split.`, {
        code: 'INVALID_VIEW_MODE',
      });
    }
    out.defaultViewMode = mode;
  }

  const rawIsaProfile = input.isaProfile ?? input.isa_profile;
  if (!partial || rawIsaProfile !== undefined) {
    const profile = rawIsaProfile === undefined ? 'isa101_high_perf' : String(rawIsaProfile).trim();
    if (!SAFE_PROFILE_REGEX.test(profile)) {
      throw createHttpError(400, `Invalid isaProfile "${profile}".`, {
        code: 'INVALID_ISA_PROFILE',
      });
    }
    out.isaProfile = profile;
  }

  // Template structural payload: accepts either nested `template` object OR top-level nodes/edges/layers/etc.
  const hasNestedTemplate = input.template !== undefined || input.templateJson !== undefined;
  const hasTopLevelGraph =
    input.nodes !== undefined ||
    input.edges !== undefined ||
    input.layers !== undefined ||
    input.defaultLogicRules !== undefined ||
    input.defaultBindings !== undefined ||
    input.canvas !== undefined;

  if (!partial || hasNestedTemplate || hasTopLevelGraph) {
    let rawTpl = {};
    if (input.template !== undefined) {
      if (!input.template || typeof input.template !== 'object' || Array.isArray(input.template)) {
        throw createHttpError(400, '"template" must be a JSON object.', {
          code: 'INVALID_TEMPLATE_GRAPH',
        });
      }
      rawTpl = input.template;
    } else if (input.templateJson !== undefined) {
      if (typeof input.templateJson === 'string') {
        try {
          rawTpl = JSON.parse(input.templateJson);
        } catch {
          throw createHttpError(400, '"templateJson" contains malformed JSON.', {
            code: 'INVALID_TEMPLATE_GRAPH',
          });
        }
      } else if (input.templateJson && typeof input.templateJson === 'object' && !Array.isArray(input.templateJson)) {
        rawTpl = input.templateJson;
      } else {
        throw createHttpError(400, '"templateJson" must be an object or JSON string.', {
          code: 'INVALID_TEMPLATE_GRAPH',
        });
      }
    }

    const mergedRaw = {
      ...rawTpl,
      ...(input.nodes !== undefined ? { nodes: input.nodes } : {}),
      ...(input.edges !== undefined ? { edges: input.edges } : {}),
      ...(input.layers !== undefined ? { layers: input.layers } : {}),
      ...(input.defaultLogicRules !== undefined ? { defaultLogicRules: input.defaultLogicRules } : {}),
      ...(input.defaultBindings !== undefined ? { defaultBindings: input.defaultBindings } : {}),
      ...(input.canvas !== undefined ? { canvas: input.canvas } : {}),
    };

    const nodes = validateTemplateNodes(mergedRaw.nodes);
    const edges = validateTemplateEdges(mergedRaw.edges);
    const layers = validateTemplateLayers(mergedRaw.layers);
    const defaultLogicRules = validateLogicRulesArray(
      mergedRaw.defaultLogicRules,
      'template.defaultLogicRules',
      MAX_TEMPLATE_LOGIC_RULES
    );
    const defaultBindings = validateDefaultBindings(mergedRaw.defaultBindings);

    const canvasRaw = mergedRaw.canvas && typeof mergedRaw.canvas === 'object' && !Array.isArray(mergedRaw.canvas)
      ? mergedRaw.canvas
      : {};
    const canvas = {
      width: normalizeFiniteNumber(canvasRaw.width, 1000, 'canvas.width'),
      height: normalizeFiniteNumber(canvasRaw.height, 640, 'canvas.height'),
      gridSize: normalizeFiniteNumber(canvasRaw.gridSize, 20, 'canvas.gridSize'),
    };

    out.template = {
      canvas,
      layers,
      nodes,
      edges,
      defaultLogicRules,
      defaultBindings,
    };
  }

  return out;
}

// ============================================================================
// 200 Editable Industrial Area Plant Templates (20 Industries x 10 Areas = 1,000 Assets)
// ============================================================================
export const STARTER_PLANT_TEMPLATES = V2_PLANT_AREA_TEMPLATES;
