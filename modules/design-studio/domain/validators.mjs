// Pure schema validators, Semantic Auto-Binder, Scene Graph Validator, and IEC 62443 Write Guard Evaluator.
// STRICTLY PURE: zero I/O, zero database access, zero external dependencies.

import {
  BEHAVIOR_TYPE_SET,
  DEFAULT_POS_2D,
  DEFAULT_TRANSFORM_3D,
  DEFAULT_WRITE_ROLES,
  EDGE_MEDIUM_SET,
  ISA_PROFILE_SET,
  MAX_BINDINGS,
  MAX_DEVICES_PER_NODE,
  MAX_EDGES,
  MAX_NODES,
  MAX_RULES_PER_NODE,
  RBAC_ROLE_SET,
  VIEW_MODE_SET,
  isReadableAccess,
  isWritableAccess,
  normalizeAccessMode,
  normalizeDataTypeFamily,
  normalizeDeviceIds,
  normalizeGridConfig,
  normalizeRole,
} from './contracts.mjs';
import { validateLogicRule } from './behaviorEngine.js';

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function asTrimmedString(val) {
  if (typeof val !== 'string') return '';
  return val.trim();
}

function asFiniteNumber(val) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function normalizeVec3(val, fallback) {
  if (Array.isArray(val) && val.length === 3 && val.every((n) => Number.isFinite(Number(n)))) {
    return [Number(val[0]), Number(val[1]), Number(val[2])];
  }
  if (isPlainObject(val)) {
    const x = asFiniteNumber(val.x);
    const y = asFiniteNumber(val.y);
    const z = asFiniteNumber(val.z);
    if (x !== null && y !== null && z !== null) {
      return [x, y, z];
    }
  }
  return [...fallback];
}

function normalizePos2d(raw) {
  if (!isPlainObject(raw)) {
    return { ...DEFAULT_POS_2D };
  }
  return {
    x: asFiniteNumber(raw.x) ?? DEFAULT_POS_2D.x,
    y: asFiniteNumber(raw.y) ?? DEFAULT_POS_2D.y,
    width: (() => {
      const w = asFiniteNumber(raw.width ?? raw.w);
      return w !== null && w > 0 ? w : DEFAULT_POS_2D.width;
    })(),
    height: (() => {
      const h = asFiniteNumber(raw.height ?? raw.h);
      return h !== null && h > 0 ? h : DEFAULT_POS_2D.height;
    })(),
    rotation: asFiniteNumber(raw.rotation ?? raw.rot) ?? DEFAULT_POS_2D.rotation,
  };
}

function normalizeTransform3d(raw) {
  if (!isPlainObject(raw)) {
    return {
      position: [...DEFAULT_TRANSFORM_3D.position],
      rotation: [...DEFAULT_TRANSFORM_3D.rotation],
      scale: [...DEFAULT_TRANSFORM_3D.scale],
    };
  }
  const hasFlatPos = raw.position === undefined && (raw.x !== undefined || raw.y !== undefined || raw.z !== undefined);
  const hasFlatRot = raw.rotation === undefined && (raw.rx !== undefined || raw.ry !== undefined || raw.rz !== undefined);
  const hasFlatScale = raw.scale === undefined && (raw.sx !== undefined || raw.sy !== undefined || raw.sz !== undefined);
  return {
    position: hasFlatPos
      ? [asFiniteNumber(raw.x) ?? 0, asFiniteNumber(raw.y) ?? 0, asFiniteNumber(raw.z) ?? 0]
      : normalizeVec3(raw.position, DEFAULT_TRANSFORM_3D.position),
    rotation: hasFlatRot
      ? [asFiniteNumber(raw.rx) ?? 0, asFiniteNumber(raw.ry) ?? 0, asFiniteNumber(raw.rz) ?? 0]
      : normalizeVec3(raw.rotation, DEFAULT_TRANSFORM_3D.rotation),
    scale: hasFlatScale
      ? [asFiniteNumber(raw.sx) ?? 1, asFiniteNumber(raw.sy) ?? 1, asFiniteNumber(raw.sz) ?? 1]
      : normalizeVec3(raw.scale, DEFAULT_TRANSFORM_3D.scale),
  };
}

function normalizeWaypoints(raw, dims) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const pt of raw) {
    if (Array.isArray(pt) && pt.length >= dims) {
      const coords = pt.slice(0, dims).map((v) => asFiniteNumber(v));
      if (coords.every((c) => c !== null)) {
        out.push(coords);
      }
    } else if (isPlainObject(pt)) {
      const x = asFiniteNumber(pt.x);
      const y = asFiniteNumber(pt.y);
      if (dims === 2 && x !== null && y !== null) {
        out.push({ x, y });
      } else if (dims === 3) {
        const z = asFiniteNumber(pt.z);
        if (x !== null && y !== null && z !== null) {
          out.push({ x, y, z });
        }
      }
    }
  }
  return out;
}

/**
 * Validate and normalize write guard configuration.
 *
 * @param {unknown} raw
 * @returns {{ ok: boolean, value: Record<string, any>, errors: Array<{ field: string, code: string, message: string }> }}
 */
export function validateWriteGuardConfig(raw) {
  const errors = [];
  if (raw === undefined || raw === null) {
    return { ok: true, value: {}, errors };
  }
  if (!isPlainObject(raw)) {
    errors.push({
      field: 'writeGuard',
      code: 'INVALID_WRITE_GUARD',
      message: 'writeGuard must be a plain object.',
    });
    return { ok: false, value: {}, errors };
  }

  const out = {};

  if (raw.enabled !== undefined) {
    out.enabled = Boolean(raw.enabled);
  }
  if (raw.confirmRequired !== undefined) {
    out.confirmRequired = Boolean(raw.confirmRequired);
  }
  if (raw.confirmPhrase !== undefined && raw.confirmPhrase !== null) {
    const phrase = asTrimmedString(String(raw.confirmPhrase));
    if (phrase) out.confirmPhrase = phrase;
  }
  if (raw.valueType !== undefined && raw.valueType !== null && raw.valueType !== '') {
    out.valueType = String(raw.valueType).trim().toLowerCase();
  }

  let minVal = null;
  if (raw.min !== undefined && raw.min !== null && raw.min !== '') {
    minVal = asFiniteNumber(raw.min);
    if (minVal === null) {
      errors.push({
        field: 'writeGuard.min',
        code: 'INVALID_WRITE_GUARD_MIN',
        message: 'writeGuard.min must be a finite number.',
      });
    } else {
      out.min = minVal;
    }
  }

  let maxVal = null;
  if (raw.max !== undefined && raw.max !== null && raw.max !== '') {
    maxVal = asFiniteNumber(raw.max);
    if (maxVal === null) {
      errors.push({
        field: 'writeGuard.max',
        code: 'INVALID_WRITE_GUARD_MAX',
        message: 'writeGuard.max must be a finite number.',
      });
    } else {
      out.max = maxVal;
    }
  }

  if (minVal !== null && maxVal !== null && minVal > maxVal) {
    errors.push({
      field: 'writeGuard',
      code: 'INVALID_WRITE_GUARD_BOUNDS',
      message: `writeGuard.min (${minVal}) cannot be greater than writeGuard.max (${maxVal}).`,
    });
  }

  if (raw.allowedRoles !== undefined) {
    if (!Array.isArray(raw.allowedRoles)) {
      errors.push({
        field: 'writeGuard.allowedRoles',
        code: 'INVALID_ALLOWED_ROLES',
        message: 'writeGuard.allowedRoles must be an array of role names.',
      });
    } else {
      const roles = [];
      for (const r of raw.allowedRoles) {
        const norm = normalizeRole(r);
        if (!RBAC_ROLE_SET.has(norm)) {
          errors.push({
            field: 'writeGuard.allowedRoles',
            code: 'UNKNOWN_RBAC_ROLE',
            message: `Unknown RBAC role "${r}" in writeGuard.allowedRoles.`,
          });
        } else if (norm === 'viewer') {
          errors.push({
            field: 'writeGuard.allowedRoles',
            code: 'VIEWER_CANNOT_WRITE',
            message: 'IEC 62443 prohibits granting write permissions to the "viewer" role.',
          });
        } else if (!roles.includes(norm)) {
          roles.push(norm);
        }
      }
      out.allowedRoles = roles;
    }
  }

  if (raw.allowedValues !== undefined) {
    if (!Array.isArray(raw.allowedValues)) {
      errors.push({
        field: 'writeGuard.allowedValues',
        code: 'INVALID_ALLOWED_VALUES',
        message: 'writeGuard.allowedValues must be an array.',
      });
    } else {
      out.allowedValues = [...raw.allowedValues];
    }
  }

  if (raw.cooldownMs !== undefined && raw.cooldownMs !== null && raw.cooldownMs !== '') {
    const cd = asFiniteNumber(raw.cooldownMs);
    if (cd === null || cd < 0) {
      errors.push({
        field: 'writeGuard.cooldownMs',
        code: 'INVALID_COOLDOWN',
        message: 'writeGuard.cooldownMs must be a non-negative number.',
      });
    } else {
      out.cooldownMs = Math.floor(cd);
    }
  }

  return { ok: errors.length === 0, value: out, errors };
}

/**
 * Pure validator for scene creation / update payloads.
 *
 * @param {unknown} input
 * @param {{ partial?: boolean }} [options]
 */
export function validateSceneInput(input, { partial = false } = {}) {
  const errors = [];
  if (!isPlainObject(input)) {
    return {
      ok: false,
      errors: [{ field: 'scene', code: 'INVALID_OBJECT', message: 'Scene payload must be an object.' }],
    };
  }

  const value = {};

  if (input.id !== undefined) {
    const id = asTrimmedString(input.id);
    if (!id) {
      errors.push({ field: 'id', code: 'INVALID_ID', message: 'Scene id must be a non-empty string.' });
    } else {
      value.id = id;
    }
  }

  if (!partial || input.projectId !== undefined) {
    const projectId = asTrimmedString(input.projectId);
    if (!projectId) {
      errors.push({ field: 'projectId', code: 'REQUIRED', message: 'projectId is required.' });
    } else {
      value.projectId = projectId;
    }
  }

  if (!partial || input.name !== undefined) {
    const name = asTrimmedString(input.name);
    if (!name) {
      errors.push({ field: 'name', code: 'REQUIRED', message: 'Scene name is required.' });
    } else if (name.length > 160) {
      errors.push({ field: 'name', code: 'TOO_LONG', message: 'Scene name must be at most 160 characters.' });
    } else {
      value.name = name;
    }
  }

  if (!partial || input.isaProfile !== undefined) {
    const rawProfile = input.isaProfile !== undefined ? asTrimmedString(input.isaProfile) : 'isa101_high_perf';
    if (!ISA_PROFILE_SET.has(rawProfile)) {
      errors.push({
        field: 'isaProfile',
        code: 'INVALID_ISA_PROFILE',
        message: `isaProfile must be one of: ${[...ISA_PROFILE_SET].join(', ')}.`,
      });
    } else {
      value.isaProfile = rawProfile;
    }
  }

  const rawViewMode = input.viewMode ?? input.view_mode;
  if (!partial || rawViewMode !== undefined) {
    const viewMode = rawViewMode !== undefined ? asTrimmedString(rawViewMode).toLowerCase() : 'split';
    if (!VIEW_MODE_SET.has(viewMode)) {
      errors.push({
        field: 'viewMode',
        code: 'INVALID_VIEW_MODE',
        message: `viewMode must be one of: ${[...VIEW_MODE_SET].join(', ')}.`,
      });
    } else {
      value.viewMode = viewMode;
    }
  }

  if (!partial || input.gridConfig !== undefined) {
    if (input.gridConfig !== undefined && !isPlainObject(input.gridConfig)) {
      errors.push({ field: 'gridConfig', code: 'INVALID_GRID_CONFIG', message: 'gridConfig must be an object.' });
    } else {
      value.gridConfig = normalizeGridConfig(input.gridConfig);
    }
  }

  return { ok: errors.length === 0, value, errors };
}

/**
 * Pure validator for scene layer payloads.
 *
 * @param {unknown} input
 * @param {{ partial?: boolean }} [options]
 */
export function validateLayerInput(input, { partial = false } = {}) {
  const errors = [];
  if (!isPlainObject(input)) {
    return {
      ok: false,
      errors: [{ field: 'layer', code: 'INVALID_OBJECT', message: 'Layer payload must be an object.' }],
    };
  }

  const value = {};

  if (input.id !== undefined) {
    const id = asTrimmedString(input.id);
    if (!id) {
      errors.push({ field: 'id', code: 'INVALID_ID', message: 'Layer id must be a non-empty string.' });
    } else {
      value.id = id;
    }
  }

  const rawKey = input.layerKey ?? input.layer_key;
  if (!partial || rawKey !== undefined) {
    const layerKey = asTrimmedString(rawKey);
    if (!layerKey) {
      errors.push({ field: 'layerKey', code: 'REQUIRED', message: 'layerKey is required.' });
    } else {
      value.layerKey = layerKey;
    }
  }

  if (!partial || input.name !== undefined) {
    const name = asTrimmedString(input.name);
    if (!name) {
      errors.push({ field: 'name', code: 'REQUIRED', message: 'Layer name is required.' });
    } else {
      value.name = name;
    }
  }

  const rawElev = input.elevationM ?? input.elevation_m;
  if (!partial || rawElev !== undefined) {
    const elev = rawElev === undefined ? 0 : asFiniteNumber(rawElev);
    if (elev === null) {
      errors.push({ field: 'elevationM', code: 'INVALID_NUMBER', message: 'elevationM must be a finite number.' });
    } else {
      value.elevationM = elev;
    }
  }

  if (!partial || input.visible !== undefined) {
    value.visible = input.visible !== undefined ? Boolean(input.visible) : true;
  }

  const rawOrder = input.sortOrder ?? input.sort_order;
  if (!partial || rawOrder !== undefined) {
    const order = rawOrder === undefined ? 0 : asFiniteNumber(rawOrder);
    if (order === null) {
      errors.push({ field: 'sortOrder', code: 'INVALID_NUMBER', message: 'sortOrder must be a finite number.' });
    } else {
      value.sortOrder = Math.floor(order);
    }
  }

  return { ok: errors.length === 0, value, errors };
}

/**
 * Pure validator for scene node payloads.
 * Supports multi-device `deviceIds` (string[]) AND legacy single `deviceId` (string | null).
 *
 * @param {unknown} input
 * @param {{ partial?: boolean, existing?: Record<string, any> | null } | Record<string, any> | null} [options]
 */
export function validateNodeInput(input, options = {}) {
  const errors = [];
  if (!isPlainObject(input)) {
    return {
      ok: false,
      errors: [{ field: 'node', code: 'INVALID_OBJECT', message: 'Node payload must be an object.' }],
    };
  }

  const hasPartialFlag = isPlainObject(options) && 'partial' in options;
  const partial = hasPartialFlag ? Boolean(options.partial) : false;
  const existing = isPlainObject(options?.existing)
    ? options.existing
    : (!hasPartialFlag && isPlainObject(options) && ('nodeId' in options || 'deviceIds' in options || 'deviceId' in options)
        ? options
        : null);

  const value = {};

  const rawNodeId = input.nodeId ?? input.node_id ?? input.id;
  if (rawNodeId !== undefined) {
    const nodeId = asTrimmedString(rawNodeId);
    if (!nodeId) {
      errors.push({ field: 'nodeId', code: 'INVALID_ID', message: 'nodeId must be a non-empty string.' });
    } else {
      value.nodeId = nodeId;
    }
  }

  const rawComponentId = input.componentId ?? input.component_id;
  if (!partial || rawComponentId !== undefined) {
    const componentId = asTrimmedString(rawComponentId);
    if (!componentId) {
      errors.push({ field: 'componentId', code: 'REQUIRED', message: 'componentId is required.' });
    } else {
      value.componentId = componentId;
    }
  }

  const hasDeviceIdsKey = ('deviceIds' in input && input.deviceIds !== undefined) || ('device_ids' in input && input.device_ids !== undefined);
  const rawDeviceIds = 'deviceIds' in input && input.deviceIds !== undefined ? input.deviceIds : input.device_ids;
  const hasDeviceIdKey = ('deviceId' in input && input.deviceId !== undefined) || ('device_id' in input && input.device_id !== undefined);
  const rawDeviceId = 'deviceId' in input && input.deviceId !== undefined ? input.deviceId : input.device_id;

  if (hasDeviceIdsKey) {
    if (rawDeviceIds === null) {
      value.deviceIds = [];
      value.deviceId = null;
    } else if (!Array.isArray(rawDeviceIds)) {
      errors.push({
        field: 'deviceIds',
        code: 'INVALID_DEVICE_IDS',
        message: 'deviceIds must be an array of device ID strings.',
      });
    } else if (rawDeviceIds.length > MAX_DEVICES_PER_NODE) {
      errors.push({
        field: 'deviceIds',
        code: 'MAX_DEVICES_PER_NODE_EXCEEDED',
        message: `deviceIds cannot exceed ${MAX_DEVICES_PER_NODE} devices per node (received ${rawDeviceIds.length}).`,
      });
    } else {
      const normalized = normalizeDeviceIds(rawDeviceIds, null);
      value.deviceIds = normalized;
      value.deviceId = normalized[0] || null;
    }
  } else if (hasDeviceIdKey) {
    const singleId = rawDeviceId === null || rawDeviceId === ''
      ? null
      : asTrimmedString(String(rawDeviceId)) || null;
    value.deviceId = singleId;
    value.deviceIds = singleId ? [singleId] : [];
  } else if (existing) {
    const inherited = normalizeDeviceIds(
      Array.isArray(existing.deviceIds) ? existing.deviceIds : null,
      existing.deviceId ?? null
    );
    value.deviceIds = inherited;
    value.deviceId = inherited[0] || null;
  } else if (!partial) {
    value.deviceIds = [];
    value.deviceId = null;
  }

  const rawLayerId = input.layerId ?? input.layer_id;
  if (!partial || rawLayerId !== undefined) {
    value.layerId = rawLayerId === null || rawLayerId === undefined || rawLayerId === ''
      ? null
      : asTrimmedString(String(rawLayerId)) || null;
  }

  if (!partial || input.label !== undefined) {
    value.label = input.label === undefined || input.label === null ? '' : String(input.label).trim();
  }

  const rawPos2d = input.pos2d ?? input.pos2d_json;
  if (!partial || rawPos2d !== undefined) {
    if (rawPos2d !== undefined && !isPlainObject(rawPos2d)) {
      errors.push({ field: 'pos2d', code: 'INVALID_POS2D', message: 'pos2d must be an object.' });
    } else {
      value.pos2d = normalizePos2d(rawPos2d);
    }
  }

  const rawT3d = input.transform3d ?? input.transform3d_json;
  if (!partial || rawT3d !== undefined) {
    if (rawT3d !== undefined && !isPlainObject(rawT3d)) {
      errors.push({ field: 'transform3d', code: 'INVALID_TRANSFORM3D', message: 'transform3d must be an object.' });
    } else {
      value.transform3d = normalizeTransform3d(rawT3d);
    }
  }

  const rawStyle = input.styleOverrides ?? input.style_overrides;
  if (!partial || rawStyle !== undefined) {
    if (rawStyle !== undefined && !isPlainObject(rawStyle)) {
      errors.push({ field: 'styleOverrides', code: 'INVALID_STYLE_OVERRIDES', message: 'styleOverrides must be an object.' });
    } else {
      value.styleOverrides = isPlainObject(rawStyle) ? { ...rawStyle } : {};
    }
  }

  if (!partial || input.locked !== undefined) {
    value.locked = Boolean(input.locked);
  }

  return { ok: errors.length === 0, value, errors };
}

/**
 * Pure validator for scene edge payloads.
 *
 * @param {unknown} input
 * @param {{ partial?: boolean }} [options]
 */
export function validateEdgeInput(input, { partial = false } = {}) {
  const errors = [];
  if (!isPlainObject(input)) {
    return {
      ok: false,
      errors: [{ field: 'edge', code: 'INVALID_OBJECT', message: 'Edge payload must be an object.' }],
    };
  }

  const value = {};

  const rawEdgeId = input.edgeId ?? input.edge_id ?? input.id;
  if (rawEdgeId !== undefined) {
    const edgeId = asTrimmedString(rawEdgeId);
    if (!edgeId) {
      errors.push({ field: 'edgeId', code: 'INVALID_ID', message: 'edgeId must be a non-empty string.' });
    } else {
      value.edgeId = edgeId;
    }
  }

  const rawFrom = input.fromNodeId ?? input.from_node_id;
  if (!partial || rawFrom !== undefined) {
    const fromNodeId = asTrimmedString(rawFrom);
    if (!fromNodeId) {
      errors.push({ field: 'fromNodeId', code: 'REQUIRED', message: 'fromNodeId is required.' });
    } else {
      value.fromNodeId = fromNodeId;
    }
  }

  const rawFromPort = input.fromPortKey ?? input.from_port_key;
  if (!partial || rawFromPort !== undefined) {
    value.fromPortKey = asTrimmedString(rawFromPort) || 'out';
  }

  const rawTo = input.toNodeId ?? input.to_node_id;
  if (!partial || rawTo !== undefined) {
    const toNodeId = asTrimmedString(rawTo);
    if (!toNodeId) {
      errors.push({ field: 'toNodeId', code: 'REQUIRED', message: 'toNodeId is required.' });
    } else {
      value.toNodeId = toNodeId;
    }
  }

  const rawToPort = input.toPortKey ?? input.to_port_key;
  if (!partial || rawToPort !== undefined) {
    value.toPortKey = asTrimmedString(rawToPort) || 'in';
  }

  if (!partial || input.medium !== undefined) {
    const medium = input.medium !== undefined ? asTrimmedString(input.medium).toLowerCase() : 'fluid';
    if (!EDGE_MEDIUM_SET.has(medium)) {
      errors.push({
        field: 'medium',
        code: 'INVALID_EDGE_MEDIUM',
        message: `medium must be one of: ${[...EDGE_MEDIUM_SET].join(', ')}.`,
      });
    } else {
      value.medium = medium;
    }
  }

  const rawWp2 = input.waypoints2d ?? input.waypoints2d_json;
  if (!partial || rawWp2 !== undefined) {
    if (rawWp2 !== undefined && !Array.isArray(rawWp2)) {
      errors.push({ field: 'waypoints2d', code: 'INVALID_WAYPOINTS', message: 'waypoints2d must be an array.' });
    } else {
      value.waypoints2d = normalizeWaypoints(rawWp2, 2);
    }
  }

  const rawWp3 = input.waypoints3d ?? input.waypoints3d_json;
  if (!partial || rawWp3 !== undefined) {
    if (rawWp3 !== undefined && !Array.isArray(rawWp3)) {
      errors.push({ field: 'waypoints3d', code: 'INVALID_WAYPOINTS', message: 'waypoints3d must be an array.' });
    } else {
      value.waypoints3d = normalizeWaypoints(rawWp3, 3);
    }
  }

  const rawFlowTag = input.flowTagKey ?? input.flow_tag_key;
  if (!partial || rawFlowTag !== undefined) {
    value.flowTagKey = rawFlowTag === null || rawFlowTag === undefined || rawFlowTag === ''
      ? null
      : asTrimmedString(String(rawFlowTag)) || null;
  }

  return { ok: errors.length === 0, value, errors };
}

/**
 * Pure validator for node tag binding payloads.
 *
 * @param {unknown} input
 * @param {{ partial?: boolean }} [options]
 */
export function validateBindingInput(input, { partial = false } = {}) {
  const errors = [];
  if (!isPlainObject(input)) {
    return {
      ok: false,
      errors: [{ field: 'binding', code: 'INVALID_OBJECT', message: 'Binding payload must be an object.' }],
    };
  }

  const value = {};

  const rawBindingId = input.bindingId ?? input.binding_id ?? input.id;
  if (rawBindingId !== undefined) {
    const bindingId = asTrimmedString(rawBindingId);
    if (!bindingId) {
      errors.push({ field: 'bindingId', code: 'INVALID_ID', message: 'bindingId must be a non-empty string.' });
    } else {
      value.bindingId = bindingId;
    }
  }

  const rawNodeId = input.nodeId ?? input.node_id;
  if (rawNodeId !== undefined) {
    const nodeId = asTrimmedString(rawNodeId);
    if (!nodeId) {
      errors.push({ field: 'nodeId', code: 'INVALID_ID', message: 'nodeId must be a non-empty string.' });
    } else {
      value.nodeId = nodeId;
    }
  }

  const rawRole = input.roleKey ?? input.role_key;
  if (!partial || rawRole !== undefined) {
    const roleKey = asTrimmedString(rawRole);
    if (!roleKey) {
      errors.push({ field: 'roleKey', code: 'REQUIRED', message: 'roleKey is required.' });
    } else {
      value.roleKey = roleKey;
    }
  }

  const rawTag = input.tagKey ?? input.tag_key ?? input.tag;
  if (!partial || rawTag !== undefined) {
    const tagKey = asTrimmedString(rawTag);
    if (!tagKey) {
      errors.push({ field: 'tagKey', code: 'REQUIRED', message: 'tagKey is required.' });
    } else {
      value.tagKey = tagKey;
    }
  }

  const rawPart = input.partKey ?? input.part_key;
  if (!partial || rawPart !== undefined) {
    value.partKey = rawPart === undefined || rawPart === null ? '' : String(rawPart).trim();
  }

  const rawBehavior = input.behaviorType ?? input.behavior_type;
  if (!partial || rawBehavior !== undefined) {
    const behaviorType = asTrimmedString(rawBehavior);
    if (!BEHAVIOR_TYPE_SET.has(behaviorType)) {
      errors.push({
        field: 'behaviorType',
        code: 'INVALID_BEHAVIOR_TYPE',
        message: `behaviorType must be one of: ${[...BEHAVIOR_TYPE_SET].join(', ')}.`,
      });
    } else {
      value.behaviorType = behaviorType;
    }
  }

  if (!partial || input.config !== undefined) {
    if (input.config !== undefined && !isPlainObject(input.config)) {
      errors.push({ field: 'config', code: 'INVALID_CONFIG', message: 'config must be a plain object.' });
    } else {
      const cfg = isPlainObject(input.config) ? { ...input.config } : {};
      if (cfg.pinToCanvas !== undefined) {
        cfg.pinToCanvas = Boolean(cfg.pinToCanvas);
      }
      if (cfg.deviceId !== undefined) {
        const cleanDevId = cfg.deviceId === null ? '' : asTrimmedString(String(cfg.deviceId));
        if (cleanDevId) {
          cfg.deviceId = cleanDevId;
        } else {
          delete cfg.deviceId;
        }
      }
      value.config = cfg;
    }
  }

  const rawGuard = input.writeGuard ?? input.write_guard;
  if (!partial || rawGuard !== undefined) {
    const guardRes = validateWriteGuardConfig(rawGuard);
    if (!guardRes.ok) {
      errors.push(...guardRes.errors);
    } else {
      value.writeGuard = guardRes.value;
    }
  }

  return { ok: errors.length === 0, value, errors };
}

/**
 * Pure validator for Scratch-style node logic rule payloads.
 *
 * @param {unknown} input
 */
export function validateLogicRuleInput(input) {
  const res = validateLogicRule(input);
  return {
    ok: res.ok,
    value: res.rule,
    errors: res.errors,
  };
}

/**
 * Pure validator for bulk/AI blueprint payloads.
 * Supports top-level `bindings` & `logicRules` (referencing `nodeId`) as well as nested `node.bindings` & `node.logicRules`.
 *
 * @param {unknown} input
 */
export function validateBlueprintInput(input) {
  const errors = [];
  if (!isPlainObject(input)) {
    return {
      ok: false,
      errors: [{ field: 'blueprint', code: 'INVALID_OBJECT', message: 'Blueprint must be a JSON object.' }],
    };
  }

  const out = {
    layers: [],
    nodes: [],
    edges: [],
    bindings: [],
    logicRules: [],
  };

  if (input.name !== undefined) {
    const name = asTrimmedString(input.name);
    if (!name) {
      errors.push({ field: 'name', code: 'INVALID_NAME', message: 'Blueprint scene name must be non-empty.' });
    } else {
      out.name = name;
    }
  }

  if (input.isaProfile !== undefined) {
    const profile = asTrimmedString(input.isaProfile);
    if (!ISA_PROFILE_SET.has(profile)) {
      errors.push({
        field: 'isaProfile',
        code: 'INVALID_ISA_PROFILE',
        message: `isaProfile must be one of: ${[...ISA_PROFILE_SET].join(', ')}.`,
      });
    } else {
      out.isaProfile = profile;
    }
  }

  const rawViewMode = input.viewMode ?? input.view_mode;
  if (rawViewMode !== undefined) {
    const vm = asTrimmedString(rawViewMode).toLowerCase();
    if (!VIEW_MODE_SET.has(vm)) {
      errors.push({
        field: 'viewMode',
        code: 'INVALID_VIEW_MODE',
        message: `viewMode must be one of: ${[...VIEW_MODE_SET].join(', ')}.`,
      });
    } else {
      out.viewMode = vm;
    }
  }

  if (input.gridConfig !== undefined) {
    if (!isPlainObject(input.gridConfig)) {
      errors.push({ field: 'gridConfig', code: 'INVALID_GRID_CONFIG', message: 'gridConfig must be an object.' });
    } else {
      out.gridConfig = normalizeGridConfig(input.gridConfig);
    }
  }

  if (input.layers !== undefined) {
    if (!Array.isArray(input.layers)) {
      errors.push({ field: 'layers', code: 'INVALID_ARRAY', message: 'blueprint.layers must be an array.' });
    } else {
      input.layers.forEach((rawLayer, idx) => {
        const res = validateLayerInput(rawLayer);
        if (!res.ok) {
          for (const e of res.errors) {
            errors.push({ ...e, field: `layers[${idx}].${e.field}` });
          }
        } else {
          out.layers.push(res.value);
        }
      });
    }
  }

  if (input.nodes !== undefined) {
    if (!Array.isArray(input.nodes)) {
      errors.push({ field: 'nodes', code: 'INVALID_ARRAY', message: 'blueprint.nodes must be an array.' });
    } else if (input.nodes.length > MAX_NODES) {
      errors.push({
        field: 'nodes',
        code: 'MAX_NODES_EXCEEDED',
        message: `Blueprint exceeds maximum node cap of ${MAX_NODES} (received ${input.nodes.length}).`,
      });
    } else {
      input.nodes.forEach((rawNode, idx) => {
        const res = validateNodeInput(rawNode);
        if (!res.ok) {
          for (const e of res.errors) {
            errors.push({ ...e, field: `nodes[${idx}].${e.field}` });
          }
        } else {
          out.nodes.push(res.value);
          if (Array.isArray(rawNode.bindings)) {
            rawNode.bindings.forEach((rawBinding, bIdx) => {
              const bRes = validateBindingInput({
                ...rawBinding,
                nodeId: rawBinding?.nodeId ?? res.value.nodeId,
              });
              if (!bRes.ok) {
                for (const e of bRes.errors) {
                  errors.push({ ...e, field: `nodes[${idx}].bindings[${bIdx}].${e.field}` });
                }
              } else {
                out.bindings.push(bRes.value);
              }
            });
          }
          if (Array.isArray(rawNode.logicRules)) {
            rawNode.logicRules.forEach((rawRule, rIdx) => {
              const rRes = validateLogicRuleInput({
                ...rawRule,
                nodeId: rawRule?.nodeId ?? res.value.nodeId,
              });
              if (!rRes.ok) {
                for (const e of rRes.errors) {
                  errors.push({ ...e, field: `nodes[${idx}].logicRules[${rIdx}].${e.field}` });
                }
              } else {
                out.logicRules.push(rRes.value);
              }
            });
          }
        }
      });
    }
  }

  if (input.edges !== undefined) {
    if (!Array.isArray(input.edges)) {
      errors.push({ field: 'edges', code: 'INVALID_ARRAY', message: 'blueprint.edges must be an array.' });
    } else if (input.edges.length > MAX_EDGES) {
      errors.push({
        field: 'edges',
        code: 'MAX_EDGES_EXCEEDED',
        message: `Blueprint exceeds maximum edge cap of ${MAX_EDGES} (received ${input.edges.length}).`,
      });
    } else {
      input.edges.forEach((rawEdge, idx) => {
        const res = validateEdgeInput(rawEdge);
        if (!res.ok) {
          for (const e of res.errors) {
            errors.push({ ...e, field: `edges[${idx}].${e.field}` });
          }
        } else {
          out.edges.push(res.value);
        }
      });
    }
  }

  if (input.bindings !== undefined) {
    if (!Array.isArray(input.bindings)) {
      errors.push({ field: 'bindings', code: 'INVALID_ARRAY', message: 'blueprint.bindings must be an array.' });
    } else {
      input.bindings.forEach((rawBinding, idx) => {
        const res = validateBindingInput(rawBinding);
        if (!res.ok) {
          for (const e of res.errors) {
            errors.push({ ...e, field: `bindings[${idx}].${e.field}` });
          }
        } else if (!res.value.nodeId) {
          errors.push({
            field: `bindings[${idx}].nodeId`,
            code: 'REQUIRED',
            message: 'Top-level blueprint bindings must specify nodeId.',
          });
        } else {
          out.bindings.push(res.value);
        }
      });
    }
  }

  if (out.bindings.length > MAX_BINDINGS) {
    errors.push({
      field: 'bindings',
      code: 'MAX_BINDINGS_EXCEEDED',
      message: `Blueprint exceeds maximum binding cap of ${MAX_BINDINGS} (received ${out.bindings.length}).`,
    });
  }

  if (input.logicRules !== undefined) {
    if (!Array.isArray(input.logicRules)) {
      errors.push({ field: 'logicRules', code: 'INVALID_ARRAY', message: 'blueprint.logicRules must be an array.' });
    } else {
      input.logicRules.forEach((rawRule, idx) => {
        const res = validateLogicRuleInput(rawRule);
        if (!res.ok) {
          for (const e of res.errors) {
            errors.push({ ...e, field: `logicRules[${idx}].${e.field}` });
          }
        } else if (!res.value?.nodeId) {
          errors.push({
            field: `logicRules[${idx}].nodeId`,
            code: 'REQUIRED',
            message: 'Top-level blueprint logicRules must specify nodeId.',
          });
        } else {
          out.logicRules.push(res.value);
        }
      });
    }
  }

  // Enforce per-node logic rule cap
  const ruleCountsByNode = new Map();
  for (const r of out.logicRules) {
    if (!r?.nodeId) continue;
    const next = (ruleCountsByNode.get(r.nodeId) || 0) + 1;
    ruleCountsByNode.set(r.nodeId, next);
    if (next === MAX_RULES_PER_NODE + 1) {
      errors.push({
        field: 'logicRules',
        code: 'MAX_RULES_PER_NODE_EXCEEDED',
        message: `Node "${r.nodeId}" exceeds maximum logic rule cap of ${MAX_RULES_PER_NODE}.`,
      });
    }
  }

  return { ok: errors.length === 0, value: out, errors };
}

/**
 * Pure validator for protected write requests.
 *
 * @param {unknown} input
 */
export function validateWriteRequest(input) {
  const errors = [];
  if (!isPlainObject(input)) {
    return {
      ok: false,
      errors: [{ field: 'writeRequest', code: 'INVALID_OBJECT', message: 'Write request must be a JSON object.' }],
    };
  }

  const nodeId = asTrimmedString(input.nodeId ?? input.node_id);
  const bindingId = asTrimmedString(input.bindingId ?? input.binding_id);

  if (!nodeId && !bindingId) {
    errors.push({
      field: 'bindingId',
      code: 'TARGET_REQUIRED',
      message: 'Either bindingId or nodeId is required for a protected write.',
    });
  }

  if (input.value === undefined) {
    errors.push({
      field: 'value',
      code: 'REQUIRED',
      message: 'value is required for a protected write.',
    });
  }

  const role = normalizeRole(input.role);
  const actor = asTrimmedString(input.actor) || 'operator';
  const confirmed = input.confirmed === true;
  const confirmToken = input.confirmToken !== undefined && input.confirmToken !== null
    ? String(input.confirmToken).trim()
    : null;
  const sboToken = input.sboToken !== undefined && input.sboToken !== null
    ? String(input.sboToken).trim()
    : (input.sbo_token !== undefined && input.sbo_token !== null ? String(input.sbo_token).trim() : null);

  return {
    ok: errors.length === 0,
    value: {
      nodeId: nodeId || null,
      bindingId: bindingId || null,
      value: input.value,
      role,
      actor,
      confirmed,
      confirmToken: confirmToken || null,
      sboToken: sboToken || null,
    },
    errors,
  };
}

// ---------------------------------------------------------------------------
// Pure Semantic Auto-Binder (Declarative, Zero Hardcoded Plant Names)
// ---------------------------------------------------------------------------

const GENERIC_ENGINEERING_SYNONYMS = Object.freeze({
  run: Object.freeze(['running', 'active', 'on', 'sts', 'status', 'state', 'fb', 'feedback']),
  running: Object.freeze(['run', 'active', 'on', 'sts', 'status']),
  rpm: Object.freeze(['speed', 'spd', 'freq', 'frequency', 'hz', 'velocity']),
  speed: Object.freeze(['rpm', 'spd', 'freq', 'hz']),
  fault: Object.freeze(['flt', 'trip', 'err', 'error', 'alm', 'alarm', 'fail']),
  alarm: Object.freeze(['alm', 'fault', 'flt', 'trip', 'err']),
  cmd: Object.freeze(['command', 'ctrl', 'control', 'start', 'stop', 'set', 'enable']),
  start: Object.freeze(['cmd', 'run_cmd', 'enable', 'on']),
  stop: Object.freeze(['cmd', 'disable', 'off', 'halt']),
  level: Object.freeze(['lvl', 'fill', 'pct', 'percent', 'height']),
  flow: Object.freeze(['flw', 'rate', 'gpm', 'lpm', 'm3h']),
  temp: Object.freeze(['temperature', 'deg', 'degc', 'celsius', 'fahrenheit']),
  pressure: Object.freeze(['press', 'prs', 'bar', 'psi', 'kpa', 'mpa']),
  open: Object.freeze(['pos', 'position', 'opened', 'pct']),
  close: Object.freeze(['closed', 'shut']),
  power: Object.freeze(['kw', 'mw', 'watt', 'load']),
  current: Object.freeze(['amp', 'amps', 'i']),
  voltage: Object.freeze(['volt', 'volts', 'v']),
});

const TOKEN_STOP_WORDS = Object.freeze(new Set(['tag', 'val', 'value', 'sig', 'signal']));

function tokenizeIdentifier(str) {
  const raw = String(str || '').trim();
  if (!raw) return [];
  // Split on punctuation/whitespace and camelCase boundaries
  const spaced = raw
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .toLowerCase();
  if (!spaced) return [];
  const baseTokens = spaced.split(/\s+/).filter(Boolean);
  const expanded = [];
  for (const tok of baseTokens) {
    expanded.push(tok);
    // Split alphanumeric suffix like "pmp1" -> "pmp", "1"
    const m = tok.match(/^([a-z]+)(\d+)$/);
    if (m) {
      expanded.push(m[1]);
    }
  }
  return expanded;
}

function tokensContainSequence(haystack, needle) {
  if (!needle.length || needle.length > haystack.length) return false;
  for (let i = 0; i <= haystack.length - needle.length; i++) {
    let ok = true;
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}

function globMatchAnchored(pat, str) {
  let pi = 0;
  let si = 0;
  let starIdx = -1;
  let matchIdx = 0;
  while (si < str.length) {
    if (pi < pat.length && (pat[pi] === '?' || pat[pi] === str[si])) {
      pi++;
      si++;
    } else if (pi < pat.length && pat[pi] === '*') {
      starIdx = pi;
      matchIdx = si;
      pi++;
    } else if (starIdx !== -1) {
      pi = starIdx + 1;
      matchIdx++;
      si = matchIdx;
    } else {
      return false;
    }
  }
  while (pi < pat.length && pat[pi] === '*') {
    pi++;
  }
  return pi === pat.length;
}

/**
 * Strictly linear-time wildcard/glob/substring matcher (zero RegExp, zero backtracking, immune to ReDoS).
 * Supports `*`, `?`, `|`, `^`, `$`, and `/pattern/flags` wrapper, case-insensitive.
 */
function trySafeRegexMatch(pattern, target) {
  if (typeof pattern !== 'string' || typeof target !== 'string') return false;
  if (pattern.length === 0 || pattern.length > 160 || target.length > 512) return false;

  let body = pattern.trim();
  let isSlashPattern = false;
  if (body.startsWith('/') && body.lastIndexOf('/') > 0) {
    const lastSlash = body.lastIndexOf('/');
    const flags = body.slice(lastSlash + 1);
    if (/^[gimsuy]*$/.test(flags)) {
      body = body.slice(1, lastSlash);
      isSlashPattern = true;
    }
  }
  if (!body) return false;

  const targetLower = target.toLowerCase();
  const alternatives = body.split('|');

  for (let alt of alternatives) {
    alt = alt.trim();
    if (!alt) continue;
    let anchoredStart = false;
    let anchoredEnd = false;
    if (alt.startsWith('^')) {
      anchoredStart = true;
      alt = alt.slice(1);
    }
    if (alt.endsWith('$')) {
      anchoredEnd = true;
      alt = alt.slice(0, -1);
    }

    let glob = alt.toLowerCase();
    if (isSlashPattern) {
      // Translate common regex shorthand to linear glob tokens without using RegExp
      glob = glob
        .replace(/\\\./g, '.')
        .replace(/\.\*/g, '*')
        .replace(/\.\+/g, '?*');
    }

    // Collapse consecutive wildcards to guarantee tight linear scan
    let collapsed = '';
    for (let i = 0; i < glob.length; i++) {
      const ch = glob[i];
      if (ch === '*' && collapsed.endsWith('*')) continue;
      collapsed += ch;
    }

    const effectivePat = `${anchoredStart || collapsed.startsWith('*') ? '' : '*'}${collapsed}${anchoredEnd || collapsed.endsWith('*') ? '' : '*'}`;
    if (globMatchAnchored(effectivePat, targetLower)) {
      return true;
    }
  }

  return false;
}

function inferBehaviorForContract(contract, mapping) {
  const explicit = asTrimmedString(contract.behaviorType ?? contract.behavior_type ?? contract.defaultBehavior);
  if (BEHAVIOR_TYPE_SET.has(explicit)) return explicit;

  const access = normalizeAccessMode(contract.access, false);
  if (access === 'write' || (access === 'read-write' && /cmd|start|stop|setpoint|sp|ctrl/i.test(contract.roleKey))) {
    return 'write_command';
  }

  const roleLower = String(contract.roleKey || '').toLowerCase();
  if (/fault|alarm|trip|err/.test(roleLower)) return 'alarm_blink';
  if (/rpm|speed|freq|rot/.test(roleLower)) return 'rotate_rpm';
  if (/level|lvl|fill/.test(roleLower)) return 'liquid_fill';
  if (/flow|flw/.test(roleLower)) return 'flow_animate';

  const typeFam = normalizeDataTypeFamily(contract.dataType ?? contract.data_type ?? mapping?.dataType ?? mapping?.type);
  if (typeFam === 'boolean') return 'color_state';
  return 'value_badge';
}

function normalizeContract(raw, idx) {
  if (!isPlainObject(raw)) return null;
  const roleKey = asTrimmedString(raw.roleKey ?? raw.role_key ?? raw.key ?? raw.role);
  if (!roleKey) return null;

  const rawPatterns = raw.matchPatterns ?? raw.match_patterns ?? raw.patterns ?? raw.aliases ?? [];
  const matchPatterns = Array.isArray(rawPatterns)
    ? rawPatterns.map((p) => String(p || '').trim()).filter(Boolean)
    : (typeof rawPatterns === 'string' && rawPatterns.trim() ? [rawPatterns.trim()] : []);

  return {
    index: idx,
    roleKey,
    label: asTrimmedString(raw.label ?? raw.name),
    matchPatterns,
    dataType: asTrimmedString(raw.dataType ?? raw.data_type ?? raw.type),
    access: normalizeAccessMode(raw.access, raw.behaviorType === 'write_command'),
    behaviorType: asTrimmedString(raw.behaviorType ?? raw.behavior_type ?? raw.defaultBehavior),
    partKey: asTrimmedString(raw.partKey ?? raw.part_key ?? raw.targetPart),
    required: raw.required === true,
    config: isPlainObject(raw.config ?? raw.defaultConfig) ? { ...(raw.config ?? raw.defaultConfig) } : {},
    writeGuard: isPlainObject(raw.writeGuard ?? raw.write_guard) ? { ...(raw.writeGuard ?? raw.write_guard) } : {},
  };
}

function scoreContractAgainstMapping(contract, mapping) {
  const tagName = asTrimmedString(mapping.tag ?? mapping.tagKey ?? mapping.tagName);
  if (!tagName) return { score: -Infinity, matchedBy: [] };

  const tagUpper = tagName.toUpperCase();
  const tagTokens = tokenizeIdentifier(tagName);
  const tagTokenSet = new Set(tagTokens);
  const matchedBy = [];
  let score = 0;

  // 1. Access compatibility
  const contractWantsWrite = contract.access === 'write' || contract.behaviorType === 'write_command';
  const mappingWritable = isWritableAccess(mapping);
  const mappingReadable = isReadableAccess(mapping);

  if (contractWantsWrite) {
    if (!mappingWritable) {
      return { score: -1000, matchedBy: ['access_incompatible_readonly'] };
    }
    score += 20;
    matchedBy.push('access:write');
  } else if (contract.access === 'read') {
    if (!mappingReadable) {
      return { score: -1000, matchedBy: ['access_incompatible_writeonly'] };
    }
    if (!mappingWritable) {
      score += 15;
    } else {
      score += 8;
    }
    matchedBy.push('access:read');
  } else {
    // read-write contract
    score += mappingWritable ? 15 : 5;
  }

  // 2. DataType compatibility
  const contractFam = normalizeDataTypeFamily(contract.dataType);
  const mappingFam = normalizeDataTypeFamily(mapping.dataType ?? mapping.type);
  if (contractFam !== 'unknown' && mappingFam !== 'unknown') {
    if (contractFam === mappingFam) {
      score += 25;
      matchedBy.push(`type:${contractFam}`);
    } else {
      score -= 35;
      matchedBy.push(`type_mismatch:${contractFam}!=${mappingFam}`);
    }
  }

  // 3. Declarative matchPatterns scoring
  let bestPatternScore = 0;
  let bestPatternLabel = '';
  for (const pat of contract.matchPatterns) {
    if ((pat.startsWith('/') && pat.lastIndexOf('/') > 0) || /[*?|^$]/.test(pat)) {
      if (trySafeRegexMatch(pat, tagName)) {
        if (65 > bestPatternScore) {
          bestPatternScore = 65;
          bestPatternLabel = `glob:${pat}`;
        }
      }
      continue;
    }

    const patUpper = pat.toUpperCase();
    const patTokens = tokenizeIdentifier(pat);
    if (patTokens.length > 1 && tokensContainSequence(tagTokens, patTokens)) {
      if (70 > bestPatternScore) {
        bestPatternScore = 70;
        bestPatternLabel = `pattern_seq:${pat}`;
      }
    } else if (patTokens.length === 1 && tagTokenSet.has(patTokens[0])) {
      if (55 > bestPatternScore) {
        bestPatternScore = 55;
        bestPatternLabel = `pattern_tok:${pat}`;
      }
    } else if (tagUpper.endsWith(`_${patUpper}`) || tagUpper === patUpper) {
      if (65 > bestPatternScore) {
        bestPatternScore = 65;
        bestPatternLabel = `pattern_suffix:${pat}`;
      }
    } else if (patUpper.length >= 3 && tagUpper.includes(patUpper)) {
      if (35 > bestPatternScore) {
        bestPatternScore = 35;
        bestPatternLabel = `pattern_sub:${pat}`;
      }
    }
  }

  if (bestPatternScore > 0) {
    score += bestPatternScore;
    matchedBy.push(bestPatternLabel);
  }

  // 4. RoleKey & label semantic token scoring
  const roleTokens = tokenizeIdentifier(contract.roleKey).filter((t) => !TOKEN_STOP_WORDS.has(t));
  let roleTokenScore = 0;
  if (roleTokens.length > 1 && tokensContainSequence(tagTokens, roleTokens)) {
    roleTokenScore += 55;
    matchedBy.push(`role_seq:${contract.roleKey}`);
  } else {
    for (const rt of roleTokens) {
      if (tagTokenSet.has(rt)) {
        roleTokenScore += 32;
        matchedBy.push(`role_tok:${rt}`);
      } else {
        const syns = GENERIC_ENGINEERING_SYNONYMS[rt];
        if (syns && syns.some((s) => tagTokenSet.has(s))) {
          roleTokenScore += 18;
          matchedBy.push(`role_syn:${rt}`);
        }
      }
    }
  }
  score += Math.min(roleTokenScore, 60);

  // Small bonus if no name match at all -> reject (avoid matching purely on type+access)
  const hasSemanticNameMatch = bestPatternScore > 0 || roleTokenScore > 0;
  if (!hasSemanticNameMatch) {
    score -= 100;
  }

  return { score, matchedBy };
}

/**
 * Pure declarative Semantic Auto-Binder.
 * Matches a device's real project tag mappings against a component's tagContracts.
 *
 * @param {{
 *   node?: Record<string, any>,
 *   device?: Record<string, any> | null,
 *   mappings?: Array<Record<string, any>>,
 *   tagContracts?: Array<Record<string, any>>,
 *   minScore?: number,
 * }} params
 */
export function computeAutoBindings({
  node = {},
  device = null,
  deviceIds = null,
  mappings = [],
  tagContracts = [],
  minScore = 45,
} = {}) {
  const allMappings = Array.isArray(mappings) ? mappings.filter((m) => m && m.enabled !== false) : [];
  const explicitDeviceId = asTrimmedString(device?.id);
  const resolvedDeviceIds = normalizeDeviceIds(
    Array.isArray(deviceIds) ? deviceIds : (Array.isArray(node?.deviceIds) ? node.deviceIds : null),
    explicitDeviceId || asTrimmedString(node?.deviceId ?? node?.device_id) || null
  );
  const targetDeviceSet = explicitDeviceId && !Array.isArray(deviceIds)
    ? new Set([explicitDeviceId])
    : (resolvedDeviceIds.length > 0 ? new Set(resolvedDeviceIds) : null);

  let candidateMappings = allMappings;
  if (targetDeviceSet && targetDeviceSet.size > 0) {
    const devScoped = allMappings.filter((m) => targetDeviceSet.has(asTrimmedString(m.deviceId)));
    if (devScoped.length > 0) {
      candidateMappings = devScoped;
    }
  }

  const contracts = (Array.isArray(tagContracts) ? tagContracts : [])
    .map((c, idx) => normalizeContract(c, idx))
    .filter(Boolean);

  if (contracts.length === 0 || candidateMappings.length === 0) {
    return {
      bindings: [],
      unmatchedContracts: contracts.map((c) => c.roleKey),
      candidatesEvaluated: candidateMappings.length,
    };
  }

  // Score every (contract, mapping) pair and assign greedily from highest score downward
  const scoredPairs = [];
  for (const contract of contracts) {
    for (const mapping of candidateMappings) {
      const tagKey = asTrimmedString(mapping.tag ?? mapping.tagKey ?? mapping.tagName);
      if (!tagKey) continue;
      const { score, matchedBy } = scoreContractAgainstMapping(contract, mapping);
      if (score >= minScore) {
        scoredPairs.push({ contract, mapping, tagKey, score, matchedBy });
      }
    }
  }

  scoredPairs.sort((a, b) =>
    b.score - a.score ||
    a.contract.index - b.contract.index ||
    a.tagKey.localeCompare(b.tagKey)
  );

  const assignedContracts = new Set();
  const assignedTags = new Set();
  const bindings = [];

  for (const pair of scoredPairs) {
    if (assignedContracts.has(pair.contract.roleKey)) continue;
    if (assignedTags.has(pair.tagKey)) continue;

    assignedContracts.add(pair.contract.roleKey);
    assignedTags.add(pair.tagKey);

    const behaviorType = inferBehaviorForContract(pair.contract, pair.mapping);
    const writeGuard = { ...pair.contract.writeGuard };

    if (behaviorType === 'write_command') {
      if (writeGuard.enabled === undefined) writeGuard.enabled = true;
      if (writeGuard.confirmRequired === undefined) writeGuard.confirmRequired = true;
      if (writeGuard.min === undefined && pair.mapping.writeMin !== undefined && pair.mapping.writeMin !== null) {
        const mn = asFiniteNumber(pair.mapping.writeMin);
        if (mn !== null) writeGuard.min = mn;
      }
      if (writeGuard.max === undefined && pair.mapping.writeMax !== undefined && pair.mapping.writeMax !== null) {
        const mx = asFiniteNumber(pair.mapping.writeMax);
        if (mx !== null) writeGuard.max = mx;
      }
      const fam = normalizeDataTypeFamily(pair.contract.dataType || pair.mapping.dataType || pair.mapping.type);
      if (!writeGuard.valueType && fam !== 'unknown') {
        writeGuard.valueType = fam;
      }
    }

    const config = { ...pair.contract.config };
    if (!config.unit && pair.mapping.unit) {
      config.unit = String(pair.mapping.unit);
    }
    if (!config.deviceId && pair.mapping.deviceId) {
      config.deviceId = String(pair.mapping.deviceId).trim();
    }

    bindings.push({
      nodeId: asTrimmedString(node?.nodeId ?? node?.node_id) || undefined,
      roleKey: pair.contract.roleKey,
      tagKey: pair.tagKey,
      partKey: pair.contract.partKey || '',
      behaviorType,
      config,
      writeGuard,
      confidence: Number(Math.min(1, pair.score / 120).toFixed(3)),
      score: pair.score,
      matchedBy: pair.matchedBy,
    });
  }

  // Deterministic order following original contract order
  const contractOrder = new Map(contracts.map((c) => [c.roleKey, c.index]));
  bindings.sort((a, b) => (contractOrder.get(a.roleKey) ?? 0) - (contractOrder.get(b.roleKey) ?? 0));

  const unmatchedContracts = contracts
    .filter((c) => !assignedContracts.has(c.roleKey))
    .map((c) => c.roleKey);

  return {
    bindings,
    unmatchedContracts,
    candidatesEvaluated: candidateMappings.length,
  };
}

// ---------------------------------------------------------------------------
// Pure Scene Graph Validator
// ---------------------------------------------------------------------------

/**
 * Pure structural & semantic validator for an entire scene graph.
 * Detects dangling edges/bindings, duplicate IDs, missing components,
 * unbound required contracts, unknown tags, and invalid write guards.
 *
 * @param {Record<string, any>} scene
 * @param {{
 *   availableTagKeys?: Set<string> | string[] | null,
 *   availableComponentIds?: Set<string> | string[] | null,
 *   componentCatalogById?: Map<string, any> | Record<string, any> | null,
 * }} [context]
 */
export function validateSceneGraph(scene, {
  availableTagKeys = null,
  availableComponentIds = null,
  componentCatalogById = null,
} = {}) {
  const errors = [];
  const warnings = [];

  if (!isPlainObject(scene)) {
    return {
      ok: false,
      errors: [{ code: 'INVALID_SCENE', message: 'Scene must be an object.' }],
      warnings: [],
      summary: { layerCount: 0, nodeCount: 0, edgeCount: 0, bindingCount: 0, errorCount: 1, warningCount: 0 },
    };
  }

  if (scene.isaProfile && !ISA_PROFILE_SET.has(scene.isaProfile)) {
    errors.push({
      code: 'INVALID_ISA_PROFILE',
      field: 'isaProfile',
      message: `Unsupported ISA profile "${scene.isaProfile}".`,
    });
  }

  if (scene.viewMode && !VIEW_MODE_SET.has(String(scene.viewMode).trim().toLowerCase())) {
    errors.push({
      code: 'INVALID_VIEW_MODE',
      field: 'viewMode',
      message: `Unsupported viewMode "${scene.viewMode}".`,
    });
  }

  const tagSet = availableTagKeys instanceof Set
    ? availableTagKeys
    : (Array.isArray(availableTagKeys) ? new Set(availableTagKeys) : null);

  const compSet = availableComponentIds instanceof Set
    ? availableComponentIds
    : (Array.isArray(availableComponentIds) ? new Set(availableComponentIds) : null);

  const getComponentDef = (compId) => {
    if (!componentCatalogById || !compId) return null;
    if (componentCatalogById instanceof Map) return componentCatalogById.get(compId) || null;
    if (isPlainObject(componentCatalogById)) return componentCatalogById[compId] || null;
    return null;
  };

  const layers = Array.isArray(scene.layers) ? scene.layers : [];
  const nodes = Array.isArray(scene.nodes) ? scene.nodes : [];
  const edges = Array.isArray(scene.edges) ? scene.edges : [];
  const bindings = Array.isArray(scene.bindings) ? scene.bindings : [];
  const logicRules = Array.isArray(scene.logicRules) ? scene.logicRules : [];

  if (nodes.length > MAX_NODES) {
    errors.push({
      code: 'MAX_NODES_EXCEEDED',
      field: 'nodes',
      message: `Scene exceeds maximum node cap of ${MAX_NODES} (has ${nodes.length}).`,
    });
  }
  if (edges.length > MAX_EDGES) {
    errors.push({
      code: 'MAX_EDGES_EXCEEDED',
      field: 'edges',
      message: `Scene exceeds maximum edge cap of ${MAX_EDGES} (has ${edges.length}).`,
    });
  }
  if (bindings.length > MAX_BINDINGS) {
    errors.push({
      code: 'MAX_BINDINGS_EXCEEDED',
      field: 'bindings',
      message: `Scene exceeds maximum binding cap of ${MAX_BINDINGS} (has ${bindings.length}).`,
    });
  }

  // 1. Layers
  const layerIds = new Set();
  const layerKeys = new Set();
  for (const layer of layers) {
    const lid = asTrimmedString(layer?.id);
    const lkey = asTrimmedString(layer?.layerKey);
    if (lid) {
      if (layerIds.has(lid)) {
        errors.push({ code: 'DUPLICATE_LAYER_ID', layerId: lid, message: `Duplicate layer ID "${lid}".` });
      }
      layerIds.add(lid);
    }
    if (lkey) {
      if (layerKeys.has(lkey)) {
        errors.push({ code: 'DUPLICATE_LAYER_KEY', layerKey: lkey, message: `Duplicate layer key "${lkey}".` });
      }
      layerKeys.add(lkey);
    }
  }

  // 2. Nodes
  const nodeIds = new Set();
  for (const node of nodes) {
    const nid = asTrimmedString(node?.nodeId ?? node?.id);
    if (!nid) {
      errors.push({ code: 'MISSING_NODE_ID', message: 'A scene node is missing its nodeId.' });
      continue;
    }
    if (nodeIds.has(nid)) {
      errors.push({ code: 'DUPLICATE_NODE_ID', nodeId: nid, message: `Duplicate node ID "${nid}".` });
    }
    nodeIds.add(nid);

    const compId = asTrimmedString(node?.componentId);
    if (!compId) {
      errors.push({ code: 'MISSING_COMPONENT_ID', nodeId: nid, message: `Node "${nid}" has no componentId.` });
    } else if (compSet && !compSet.has(compId)) {
      errors.push({
        code: 'MISSING_COMPONENT',
        nodeId: nid,
        componentId: compId,
        message: `Node "${nid}" references unknown component "${compId}".`,
      });
    }

    const layerRef = asTrimmedString(node?.layerId);
    if (layerRef && layers.length > 0 && !layerIds.has(layerRef) && !layerKeys.has(layerRef)) {
      warnings.push({
        code: 'INVALID_LAYER_REF',
        nodeId: nid,
        layerId: layerRef,
        message: `Node "${nid}" references layer "${layerRef}" which does not exist in this scene.`,
      });
    }
  }

  // 3. Edges
  const edgeIds = new Set();
  for (const edge of edges) {
    const eid = asTrimmedString(edge?.edgeId ?? edge?.id);
    if (eid) {
      if (edgeIds.has(eid)) {
        errors.push({ code: 'DUPLICATE_EDGE_ID', edgeId: eid, message: `Duplicate edge ID "${eid}".` });
      }
      edgeIds.add(eid);
    }

    const fromId = asTrimmedString(edge?.fromNodeId);
    const toId = asTrimmedString(edge?.toNodeId);
    if (!fromId || !nodeIds.has(fromId)) {
      errors.push({
        code: 'DANGLING_EDGE',
        edgeId: eid || null,
        nodeId: fromId || null,
        message: `Edge "${eid || '?'}" references missing source node "${fromId}".`,
      });
    }
    if (!toId || !nodeIds.has(toId)) {
      errors.push({
        code: 'DANGLING_EDGE',
        edgeId: eid || null,
        nodeId: toId || null,
        message: `Edge "${eid || '?'}" references missing target node "${toId}".`,
      });
    }
    if (fromId && toId && fromId === toId && edge?.fromPortKey === edge?.toPortKey) {
      warnings.push({
        code: 'SELF_LOOP_EDGE',
        edgeId: eid || null,
        nodeId: fromId,
        message: `Edge "${eid || '?'}" connects node "${fromId}" port "${edge?.fromPortKey}" to itself.`,
      });
    }

    const medium = asTrimmedString(edge?.medium).toLowerCase();
    if (!EDGE_MEDIUM_SET.has(medium)) {
      errors.push({
        code: 'INVALID_EDGE_MEDIUM',
        edgeId: eid || null,
        medium,
        message: `Edge "${eid || '?'}" has unsupported medium "${medium}".`,
      });
    }

    const flowTag = asTrimmedString(edge?.flowTagKey);
    if (flowTag && tagSet && !tagSet.has(flowTag)) {
      warnings.push({
        code: 'UNKNOWN_FLOW_TAG',
        edgeId: eid || null,
        tagKey: flowTag,
        message: `Edge "${eid || '?'}" flowTagKey "${flowTag}" was not found in project mappings.`,
      });
    }
  }

  // 4. Bindings
  const bindingIds = new Set();
  const rolesByNode = new Map();
  for (const binding of bindings) {
    const bid = asTrimmedString(binding?.bindingId ?? binding?.id);
    if (bid) {
      if (bindingIds.has(bid)) {
        errors.push({ code: 'DUPLICATE_BINDING_ID', bindingId: bid, message: `Duplicate binding ID "${bid}".` });
      }
      bindingIds.add(bid);
    }

    const nid = asTrimmedString(binding?.nodeId);
    if (!nid || !nodeIds.has(nid)) {
      errors.push({
        code: 'DANGLING_BINDING',
        bindingId: bid || null,
        nodeId: nid || null,
        message: `Binding "${bid || '?'}" references missing node "${nid}".`,
      });
    } else {
      if (!rolesByNode.has(nid)) rolesByNode.set(nid, new Set());
      const rk = asTrimmedString(binding?.roleKey);
      if (rk) rolesByNode.get(nid).add(rk);
    }

    const behaviorType = asTrimmedString(binding?.behaviorType);
    if (!BEHAVIOR_TYPE_SET.has(behaviorType)) {
      errors.push({
        code: 'INVALID_BEHAVIOR_TYPE',
        bindingId: bid || null,
        nodeId: nid || null,
        behaviorType,
        message: `Binding "${bid || '?'}" has unsupported behaviorType "${behaviorType}".`,
      });
    }

    const tagKey = asTrimmedString(binding?.tagKey);
    if (!tagKey) {
      errors.push({
        code: 'MISSING_TAG_KEY',
        bindingId: bid || null,
        nodeId: nid || null,
        message: `Binding "${bid || '?'}" is missing tagKey.`,
      });
    } else if (tagSet && !tagSet.has(tagKey)) {
      warnings.push({
        code: 'UNKNOWN_TAG_KEY',
        bindingId: bid || null,
        nodeId: nid || null,
        tagKey,
        message: `Binding "${bid || '?'}" references tag "${tagKey}" which is not in saved project mappings.`,
      });
    }

    if (binding?.writeGuard !== undefined) {
      const wgRes = validateWriteGuardConfig(binding.writeGuard);
      if (!wgRes.ok) {
        for (const e of wgRes.errors) {
          errors.push({
            code: 'INVALID_WRITE_GUARD',
            bindingId: bid || null,
            nodeId: nid || null,
            detailCode: e.code,
            message: `Binding "${bid || '?'}": ${e.message}`,
          });
        }
      }
    }
  }

  // 5. Required tag contracts from component catalog (when available)
  for (const node of nodes) {
    const nid = asTrimmedString(node?.nodeId ?? node?.id);
    const compDef = getComponentDef(node?.componentId);
    const contracts = compDef?.tagContracts ?? compDef?.tag_contracts;
    if (!Array.isArray(contracts)) continue;

    const boundRoles = rolesByNode.get(nid) || new Set();
    for (const c of contracts) {
      const roleKey = asTrimmedString(c?.role ?? c?.roleKey ?? c?.role_key ?? c?.key);
      if (c?.required === true && roleKey && !boundRoles.has(roleKey)) {
        errors.push({
          code: 'UNBOUND_REQUIRED_CONTRACT',
          nodeId: nid,
          componentId: node.componentId,
          roleKey,
          message: `Node "${nid}" (${node.componentId}) is missing required tag contract binding "${roleKey}".`,
        });
      }
    }
  }

  // 6. Logic rules validation & per-node cap
  const ruleIds = new Set();
  const ruleCountByNode = new Map();
  for (const rule of logicRules) {
    const rid = asTrimmedString(rule?.ruleId ?? rule?.rule_id ?? rule?.id);
    if (rid) {
      if (ruleIds.has(rid)) {
        errors.push({ code: 'DUPLICATE_RULE_ID', ruleId: rid, message: `Duplicate logic rule ID "${rid}".` });
      }
      ruleIds.add(rid);
    }
    const nid = asTrimmedString(rule?.nodeId ?? rule?.node_id);
    if (!nid || !nodeIds.has(nid)) {
      errors.push({
        code: 'DANGLING_LOGIC_RULE',
        ruleId: rid || null,
        nodeId: nid || null,
        message: `Logic rule "${rid || '?'}" references missing node "${nid}".`,
      });
    } else {
      const next = (ruleCountByNode.get(nid) || 0) + 1;
      ruleCountByNode.set(nid, next);
      if (next === MAX_RULES_PER_NODE + 1) {
        errors.push({
          code: 'MAX_RULES_PER_NODE_EXCEEDED',
          nodeId: nid,
          message: `Node "${nid}" exceeds maximum logic rule cap of ${MAX_RULES_PER_NODE}.`,
        });
      }
    }

    const rRes = validateLogicRule(rule);
    if (!rRes.ok) {
      for (const e of rRes.errors) {
        errors.push({
          code: 'INVALID_LOGIC_RULE',
          ruleId: rid || null,
          nodeId: nid || null,
          detailCode: e.code,
          message: `Logic rule "${rid || '?'}": ${e.message}`,
        });
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    summary: {
      layerCount: layers.length,
      nodeCount: nodes.length,
      edgeCount: edges.length,
      bindingCount: bindings.length,
      logicRuleCount: logicRules.length,
      errorCount: errors.length,
      warningCount: warnings.length,
    },
  };
}

// ---------------------------------------------------------------------------
// Pure IEC 62443 Write Guard Evaluator
// ---------------------------------------------------------------------------

/**
 * Evaluate IEC 62443 RBAC, bounds/type safety, and Select-Before-Operate (SBO) confirmation
 * before executing a control write from a Design Studio node binding.
 *
 * @param {{
 *   binding: Record<string, any> | null,
 *   value: unknown,
 *   role: unknown,
 *   confirmed?: boolean,
 *   confirmToken?: string | null,
 *   expectedConfirmToken?: string | null,
 *   tagMeta?: Record<string, any> | null,
 * }} params
 */
export function evaluateWriteGuard({
  binding,
  value,
  role,
  confirmed = false,
  confirmToken = null,
  expectedConfirmToken = null,
  tagMeta = null,
} = {}) {
  // 1. RBAC Check (IEC 62443)
  const normRole = normalizeRole(role);
  if (!normRole || normRole === 'viewer') {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: 'IEC 62443 RBAC denied: viewer or unauthenticated role cannot execute control writes.',
    };
  }

  if (!binding || typeof binding !== 'object') {
    return {
      ok: false,
      status: 404,
      code: 'BINDING_NOT_FOUND',
      message: 'Target write binding was not found on this scene.',
    };
  }

  const guard = isPlainObject(binding.writeGuard) ? binding.writeGuard : {};

  const allowedRoles = Array.isArray(guard.allowedRoles) && guard.allowedRoles.length > 0
    ? guard.allowedRoles.map((r) => normalizeRole(r)).filter(Boolean)
    : DEFAULT_WRITE_ROLES;

  if (!allowedRoles.includes(normRole)) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: `IEC 62443 RBAC denied: role "${normRole}" is not authorized for this control write (allowed: ${allowedRoles.join(', ')}).`,
    };
  }

  // 2. Writability check
  if (guard.enabled === false) {
    return {
      ok: false,
      status: 403,
      code: 'WRITE_DISABLED',
      message: `Control write is disabled on binding "${binding.bindingId || binding.roleKey}".`,
    };
  }
  if (binding.behaviorType !== 'write_command' && guard.enabled !== true) {
    return {
      ok: false,
      status: 403,
      code: 'WRITE_NOT_PERMITTED',
      message: `Binding "${binding.bindingId || binding.roleKey}" is not a write_command binding.`,
    };
  }

  if (tagMeta && typeof tagMeta === 'object' && !isWritableAccess(tagMeta)) {
    return {
      ok: false,
      status: 403,
      code: 'TAG_READ_ONLY',
      message: `Tag "${binding.tagKey}" is configured as read-only and cannot be written.`,
    };
  }

  // 3. Value validation (type + numeric min/max bounds + allowedValues)
  if (value === undefined || value === null || value === '') {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_VALUE',
      message: 'Write value is required and cannot be null or empty.',
    };
  }

  const expectedFamily = normalizeDataTypeFamily(
    guard.valueType || binding.config?.valueType || tagMeta?.dataType || tagMeta?.type || ''
  );

  const guardMin = asFiniteNumber(guard.min);
  const guardMax = asFiniteNumber(guard.max);
  const metaMin = asFiniteNumber(tagMeta?.writeMin);
  const metaMax = asFiniteNumber(tagMeta?.writeMax);

  const effectiveMin = guardMin !== null && metaMin !== null
    ? Math.max(guardMin, metaMin)
    : (guardMin ?? metaMin);
  const effectiveMax = guardMax !== null && metaMax !== null
    ? Math.min(guardMax, metaMax)
    : (guardMax ?? metaMax);

  const hasNumericBounds = effectiveMin !== null || effectiveMax !== null;

  let normalizedValue = value;

  if (expectedFamily === 'boolean' && !hasNumericBounds) {
    if (typeof value === 'boolean') {
      normalizedValue = value;
    } else if (value === 1 || value === '1' || String(value).toLowerCase() === 'true') {
      normalizedValue = true;
    } else if (value === 0 || value === '0' || String(value).toLowerCase() === 'false') {
      normalizedValue = false;
    } else {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_VALUE_TYPE',
        message: `Expected boolean value for tag "${binding.tagKey}", received ${JSON.stringify(value)}.`,
      };
    }
  } else if (expectedFamily === 'number' || hasNumericBounds) {
    const numVal = asFiniteNumber(value);
    if (numVal === null) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_VALUE_TYPE',
        message: `Expected finite numeric value for tag "${binding.tagKey}", received ${JSON.stringify(value)}.`,
      };
    }
    if (effectiveMin !== null && numVal < effectiveMin) {
      return {
        ok: false,
        status: 400,
        code: 'VALUE_OUT_OF_RANGE',
        message: `Write value ${numVal} for "${binding.tagKey}" is below safety minimum ${effectiveMin}.`,
        min: effectiveMin,
        max: effectiveMax,
      };
    }
    if (effectiveMax !== null && numVal > effectiveMax) {
      return {
        ok: false,
        status: 400,
        code: 'VALUE_OUT_OF_RANGE',
        message: `Write value ${numVal} for "${binding.tagKey}" exceeds safety maximum ${effectiveMax}.`,
        min: effectiveMin,
        max: effectiveMax,
      };
    }
    normalizedValue = numVal;
  } else if (typeof value !== 'boolean' && typeof value !== 'number' && typeof value !== 'string') {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_VALUE_TYPE',
      message: 'Write value must be a boolean, finite number, or string.',
    };
  } else if (typeof value === 'number' && !Number.isFinite(value)) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_VALUE_TYPE',
      message: 'Write value must be a finite number.',
    };
  }

  if (Array.isArray(guard.allowedValues) && guard.allowedValues.length > 0) {
    if (!guard.allowedValues.includes(normalizedValue)) {
      return {
        ok: false,
        status: 400,
        code: 'VALUE_NOT_ALLOWED',
        message: `Write value ${JSON.stringify(normalizedValue)} is not in allowed values [${guard.allowedValues.join(', ')}].`,
      };
    }
  }

  // 4. Select-Before-Operate (SBO) Confirmation Check (fail-safe default: true unless explicitly false)
  if (guard.confirmRequired !== false) {
    const cleanToken = typeof confirmToken === 'string' ? confirmToken.trim() : '';
    const requiredPhrase = typeof expectedConfirmToken === 'string' && expectedConfirmToken.trim()
      ? expectedConfirmToken.trim()
      : (typeof guard.confirmPhrase === 'string' && guard.confirmPhrase.trim() ? guard.confirmPhrase.trim() : '');

    if (requiredPhrase) {
      if (cleanToken !== requiredPhrase) {
        return {
          ok: false,
          status: 409,
          code: 'CONFIRMATION_REQUIRED',
          confirmRequired: true,
          message: 'Select-Before-Operate (SBO) confirmation token is required and must match.',
        };
      }
    } else if (confirmed !== true && !cleanToken) {
      return {
        ok: false,
        status: 409,
        code: 'CONFIRMATION_REQUIRED',
        confirmRequired: true,
        message: 'Select-Before-Operate (SBO) confirmation is required before executing this control write.',
      };
    }
  }

  return {
    ok: true,
    status: 200,
    role: normRole,
    normalizedValue,
    sboConfirmed: Boolean(confirmed === true || (typeof confirmToken === 'string' && confirmToken.trim())),
    effectiveBounds: { min: effectiveMin, max: effectiveMax },
  };
}
