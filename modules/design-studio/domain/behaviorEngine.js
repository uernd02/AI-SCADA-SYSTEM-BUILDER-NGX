// Unified Pure Scratch-Style SCADA Behavior & Logic Engine.
// STRICTLY PURE .js ESM: shared directly by BOTH Node.js backend AND Browser UI (2D Canvas & 3D Viewport).
// Zero Node imports, zero DOM, zero Three.js, zero dynamic code execution.
// Implements strict 3-Valued Industrial Safety Logic (TRUE | FALSE | UNKNOWN) with ISA-101 quality propagation.

export const UNKNOWN = 'UNKNOWN';
export const MAX_AST_DEPTH = 6;
export const MAX_AST_NODES = 32;
export const MAX_CANVAS_BADGES = 3;
export const DEFAULT_STALE_AFTER_MS = 15_000;

export const LOGIC_CATEGORIES = Object.freeze([
  'variables',
  'operators',
  'control',
  'events',
  'motion',
  'looks',
]);

export const UNARY_OPERATORS = Object.freeze([
  'not',
  'neg',
  'abs',
  'round',
  'floor',
  'ceil',
]);

export const BINARY_OPERATORS = Object.freeze([
  '+',
  '-',
  '*',
  '/',
  '%',
  '>',
  '>=',
  '<',
  '<=',
  '==',
  '!=',
  'and',
  'or',
  'min',
  'max',
]);

export const SPECIAL_OPERATORS = Object.freeze([
  'clamp',
  'scale',
  'between',
]);

export const ALLOWED_OPERATORS = Object.freeze({
  unary: UNARY_OPERATORS,
  binary: BINARY_OPERATORS,
  special: SPECIAL_OPERATORS,
});

export const EVENT_TRIGGERS = Object.freeze([
  'on_tag_change',
  'on_alarm_trigger',
  'on_click',
  'on_hover',
]);

export const MOTION_ACTIONS = Object.freeze([
  'rotate_rpm',
  'rotate_angle',
  'translate',
  'scale',
  'flow_animate',
]);

export const LOOKS_ACTIONS = Object.freeze([
  'color_state',
  'liquid_fill',
  'alarm_blink',
  'visibility_toggle',
  'value_badge',
  'text_display',
]);

export const CONTROL_ACTIONS = Object.freeze([
  'start',
  'stop',
  'toggle',
  'setpoint',
  'momentary',
]);

const LOGIC_CATEGORY_SET = new Set(LOGIC_CATEGORIES);
const UNARY_OP_SET = new Set(UNARY_OPERATORS);
const BINARY_OP_SET = new Set(BINARY_OPERATORS);
const EVENT_TRIGGER_SET = new Set(EVENT_TRIGGERS);
const MOTION_ACTION_SET = new Set(MOTION_ACTIONS);
const LOOKS_ACTION_SET = new Set(LOOKS_ACTIONS);
const CONTROL_ACTION_SET = new Set(CONTROL_ACTIONS);
const AXIS_SET = new Set(['x', 'y', 'z']);
const SCALE_AXIS_SET = new Set(['x', 'y', 'z', 'all']);
const FILL_ORIENTATION_SET = new Set(['vertical', 'horizontal', 'arc']);
const SEVERITY_SET = new Set(['critical', 'high', 'medium', 'low']);

const ISA_PALETTES = Object.freeze({
  isa101_high_perf: Object.freeze({
    neutral: '#8f98a3',
    running: '#f5f7fa',
    stopped: '#6c7580',
    alarmCritical: '#d92d20',
    alarmHigh: '#f79009',
    alarmMedium: '#eab308',
    alarmLow: '#0284c7',
    badQuality: '#a855f7',
    staleQuality: '#f59e0b',
    liquidDefault: '#38bdf8',
  }),
  industrial_color: Object.freeze({
    neutral: '#475569',
    running: '#22c55e',
    stopped: '#64748b',
    alarmCritical: '#ef4444',
    alarmHigh: '#f97316',
    alarmMedium: '#facc15',
    alarmLow: '#38bdf8',
    badQuality: '#c084fc',
    staleQuality: '#f59e0b',
    liquidDefault: '#22c3e6',
  }),
});

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function asTrimmedString(val) {
  return typeof val === 'string' ? val.trim() : '';
}

function asFiniteNumber(val) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function getPalette(isaProfile) {
  const key = asTrimmedString(isaProfile);
  return ISA_PALETTES[key] || ISA_PALETTES.isa101_high_perf;
}

function lookupLiveEntry(liveMap, tagKey) {
  if (!tagKey || !liveMap) return null;
  if (liveMap instanceof Map) {
    return liveMap.get(tagKey) || null;
  }
  if (typeof liveMap === 'object' && Object.prototype.hasOwnProperty.call(liveMap, tagKey)) {
    return liveMap[tagKey] || null;
  }
  return null;
}

/**
 * Strict industrial live value usability check.
 * Returns false if entry is missing, quality !== 'GOOD' (case-insensitive),
 * timestampMs is stale (when timestampMs > 0 && nowMs - timestampMs > staleAfterMs),
 * or value is null / undefined / NaN / +/-Infinity.
 *
 * @param {any} entry
 * @param {number} [nowMs=Date.now()]
 * @param {number} [staleAfterMs=15000]
 * @returns {boolean}
 */
export function isLiveValueUsable(entry, nowMs = Date.now(), staleAfterMs = DEFAULT_STALE_AFTER_MS) {
  if (!entry || typeof entry !== 'object') return false;
  const quality = typeof entry.quality === 'string' ? entry.quality.trim().toUpperCase() : '';
  if (quality !== 'GOOD') return false;

  const val = entry.value;
  if (val === null || val === undefined) return false;
  if (typeof val === 'number' && !Number.isFinite(val)) return false;

  const ts = Number(entry.timestampMs);
  const effectiveNow = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const effectiveStale = Number.isFinite(Number(staleAfterMs)) && Number(staleAfterMs) > 0
    ? Number(staleAfterMs)
    : DEFAULT_STALE_AFTER_MS;

  if (Number.isFinite(ts) && ts > 0 && (effectiveNow - ts) > effectiveStale) {
    return false;
  }
  return true;
}

/**
 * Classify a live telemetry entry into 'GOOD' | 'STALE' | 'BAD'.
 *
 * @param {any} entry
 * @param {number} [nowMs=Date.now()]
 * @param {number} [staleAfterMs=15000]
 * @returns {'GOOD' | 'STALE' | 'BAD'}
 */
export function classifyLiveQuality(entry, nowMs = Date.now(), staleAfterMs = DEFAULT_STALE_AFTER_MS) {
  if (isLiveValueUsable(entry, nowMs, staleAfterMs)) return 'GOOD';
  if (!entry || typeof entry !== 'object') return 'BAD';

  const quality = typeof entry.quality === 'string' ? entry.quality.trim().toUpperCase() : '';
  const val = entry.value;
  const valuePresent = val !== null && val !== undefined && !(typeof val === 'number' && !Number.isFinite(val));

  if (quality === 'STALE' || quality === 'UNCERTAIN') {
    return 'STALE';
  }
  if (quality === 'GOOD' && valuePresent) {
    const ts = Number(entry.timestampMs);
    const effectiveNow = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    const effectiveStale = Number.isFinite(Number(staleAfterMs)) && Number(staleAfterMs) > 0
      ? Number(staleAfterMs)
      : DEFAULT_STALE_AFTER_MS;
    if (Number.isFinite(ts) && ts > 0 && (effectiveNow - ts) > effectiveStale) {
      return 'STALE';
    }
  }
  return 'BAD';
}

/**
 * Convert a runtime value into 3-valued logic truthiness: true | false | UNKNOWN.
 */
export function toTriBool(value) {
  if (value === UNKNOWN || value === null || value === undefined) return UNKNOWN;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return UNKNOWN;
    return value !== 0;
  }
  if (typeof value === 'string') {
    const s = value.trim().toLowerCase();
    if (!s) return false;
    if (s === 'true' || s === '1' || s === 'on' || s === 'run' || s === 'running' || s === 'open' || s === 'active') {
      return true;
    }
    if (s === 'false' || s === '0' || s === 'off' || s === 'stop' || s === 'stopped' || s === 'closed' || s === 'inactive') {
      return false;
    }
    const n = Number(s);
    if (Number.isFinite(n)) return n !== 0;
    return true;
  }
  return UNKNOWN;
}

/**
 * Convert a runtime value into a finite number or UNKNOWN.
 */
function toNumericOrUnknown(value) {
  if (value === UNKNOWN || value === null || value === undefined) return UNKNOWN;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : UNKNOWN;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return UNKNOWN;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : UNKNOWN;
  }
  return UNKNOWN;
}

function recordQuality(ctx, tagKey, quality) {
  if (!ctx || !tagKey) return;
  if (quality === 'BAD') {
    ctx.hasBad = true;
    if (ctx.badTags && !ctx.badTags.includes(tagKey)) ctx.badTags.push(tagKey);
  } else if (quality === 'STALE') {
    ctx.hasStale = true;
    if (ctx.staleTags && !ctx.staleTags.includes(tagKey)) ctx.staleTags.push(tagKey);
  }
}

// ---------------------------------------------------------------------------
// Bounded AST Validation & Tag Extraction
// ---------------------------------------------------------------------------

/**
 * Validate a bounded JSON AST expression node (enforcing MAX_AST_DEPTH = 6, MAX_AST_NODES = 32).
 *
 * @param {unknown} node
 * @param {{ depth?: number, counter?: { count: number }, field?: string }} [state]
 * @returns {{ ok: boolean, node: any, errors: Array<{ field: string, code: string, message: string }> }}
 */
export function validateAst(node, state = {}) {
  const depth = state.depth ?? 1;
  const counter = state.counter ?? { count: 0 };
  const field = state.field ?? 'expr';
  const errors = [];

  if (depth > MAX_AST_DEPTH) {
    errors.push({
      field,
      code: 'AST_DEPTH_EXCEEDED',
      message: `Expression depth exceeds maximum allowed depth of ${MAX_AST_DEPTH}.`,
    });
    return { ok: false, node: null, errors };
  }

  counter.count += 1;
  if (counter.count > MAX_AST_NODES) {
    errors.push({
      field,
      code: 'AST_NODE_LIMIT_EXCEEDED',
      message: `Expression node count exceeds maximum allowed limit of ${MAX_AST_NODES}.`,
    });
    return { ok: false, node: null, errors };
  }

  // Allow primitive literal shorthand inside sub-expressions (e.g. min: 0, max: 100)
  if (typeof node === 'number') {
    if (!Number.isFinite(node)) {
      errors.push({ field, code: 'INVALID_CONST', message: 'Numeric constant must be finite.' });
      return { ok: false, node: null, errors };
    }
    return { ok: true, node: { kind: 'const', value: node }, errors };
  }
  if (typeof node === 'boolean' || typeof node === 'string') {
    return { ok: true, node: { kind: 'const', value: node }, errors };
  }

  if (!isPlainObject(node)) {
    errors.push({ field, code: 'INVALID_AST_NODE', message: 'AST node must be an object or literal.' });
    return { ok: false, node: null, errors };
  }

  const kind = asTrimmedString(node.kind);

  if (kind === 'const') {
    const val = node.value;
    if (typeof val === 'number' && !Number.isFinite(val)) {
      errors.push({ field: `${field}.value`, code: 'INVALID_CONST', message: 'Constant numeric value must be finite.' });
      return { ok: false, node: null, errors };
    }
    if (typeof val !== 'number' && typeof val !== 'boolean' && typeof val !== 'string') {
      errors.push({ field: `${field}.value`, code: 'INVALID_CONST', message: 'Constant value must be a finite number, boolean, or string.' });
      return { ok: false, node: null, errors };
    }
    return { ok: true, node: { kind: 'const', value: val }, errors };
  }

  if (kind === 'tag') {
    const tagKey = asTrimmedString(node.tagKey ?? node.tag);
    if (!tagKey) {
      errors.push({ field: `${field}.tagKey`, code: 'REQUIRED', message: 'Tag AST node requires a non-empty tagKey.' });
      return { ok: false, node: null, errors };
    }
    return { ok: true, node: { kind: 'tag', tagKey }, errors };
  }

  if (kind === 'var') {
    const name = asTrimmedString(node.name);
    if (!name) {
      errors.push({ field: `${field}.name`, code: 'REQUIRED', message: 'Variable AST node requires a non-empty name.' });
      return { ok: false, node: null, errors };
    }
    if (node.expr !== undefined) {
      const sub = validateAst(node.expr, { depth: depth + 1, counter, field: `${field}.expr` });
      errors.push(...sub.errors);
      return { ok: errors.length === 0, node: { kind: 'var', name, expr: sub.node }, errors };
    }
    return { ok: true, node: { kind: 'var', name }, errors };
  }

  if (kind === 'unary') {
    const op = asTrimmedString(node.op);
    if (!UNARY_OP_SET.has(op)) {
      errors.push({
        field: `${field}.op`,
        code: 'INVALID_UNARY_OP',
        message: `Unsupported unary operator "${op}". Allowed: ${UNARY_OPERATORS.join(', ')}.`,
      });
    }
    const rawArg = node.arg !== undefined ? node.arg : node.operand;
    const sub = validateAst(rawArg, { depth: depth + 1, counter, field: `${field}.arg` });
    errors.push(...sub.errors);
    return { ok: errors.length === 0, node: { kind: 'unary', op, arg: sub.node }, errors };
  }

  if (kind === 'binary') {
    const op = asTrimmedString(node.op);
    if (!BINARY_OP_SET.has(op)) {
      errors.push({
        field: `${field}.op`,
        code: 'INVALID_BINARY_OP',
        message: `Unsupported binary operator "${op}". Allowed: ${BINARY_OPERATORS.join(', ')}.`,
      });
    }
    const rawLeft = node.left !== undefined ? node.left : (node.a !== undefined ? node.a : node.args?.[0]);
    const rawRight = node.right !== undefined ? node.right : (node.b !== undefined ? node.b : node.args?.[1]);
    const leftRes = validateAst(rawLeft, { depth: depth + 1, counter, field: `${field}.left` });
    const rightRes = validateAst(rawRight, { depth: depth + 1, counter, field: `${field}.right` });
    errors.push(...leftRes.errors, ...rightRes.errors);
    return {
      ok: errors.length === 0,
      node: { kind: 'binary', op, left: leftRes.node, right: rightRes.node },
      errors,
    };
  }

  if (kind === 'clamp') {
    const valRes = validateAst(node.value, { depth: depth + 1, counter, field: `${field}.value` });
    const minRes = validateAst(node.min, { depth: depth + 1, counter, field: `${field}.min` });
    const maxRes = validateAst(node.max, { depth: depth + 1, counter, field: `${field}.max` });
    errors.push(...valRes.errors, ...minRes.errors, ...maxRes.errors);
    return {
      ok: errors.length === 0,
      node: { kind: 'clamp', value: valRes.node, min: minRes.node, max: maxRes.node },
      errors,
    };
  }

  if (kind === 'scale') {
    const valRes = validateAst(node.value, { depth: depth + 1, counter, field: `${field}.value` });
    const inMinRes = validateAst(node.inMin, { depth: depth + 1, counter, field: `${field}.inMin` });
    const inMaxRes = validateAst(node.inMax, { depth: depth + 1, counter, field: `${field}.inMax` });
    const outMinRes = validateAst(node.outMin, { depth: depth + 1, counter, field: `${field}.outMin` });
    const outMaxRes = validateAst(node.outMax, { depth: depth + 1, counter, field: `${field}.outMax` });
    errors.push(...valRes.errors, ...inMinRes.errors, ...inMaxRes.errors, ...outMinRes.errors, ...outMaxRes.errors);
    return {
      ok: errors.length === 0,
      node: {
        kind: 'scale',
        value: valRes.node,
        inMin: inMinRes.node,
        inMax: inMaxRes.node,
        outMin: outMinRes.node,
        outMax: outMaxRes.node,
        clamp: node.clamp !== false,
      },
      errors,
    };
  }

  if (kind === 'between') {
    const valRes = validateAst(node.value, { depth: depth + 1, counter, field: `${field}.value` });
    const minRes = validateAst(node.min, { depth: depth + 1, counter, field: `${field}.min` });
    const maxRes = validateAst(node.max, { depth: depth + 1, counter, field: `${field}.max` });
    errors.push(...valRes.errors, ...minRes.errors, ...maxRes.errors);
    return {
      ok: errors.length === 0,
      node: {
        kind: 'between',
        value: valRes.node,
        min: minRes.node,
        max: maxRes.node,
        inclusive: node.inclusive !== false,
      },
      errors,
    };
  }

  errors.push({
    field: `${field}.kind`,
    code: 'UNKNOWN_AST_KIND',
    message: `Unsupported AST node kind "${kind}".`,
  });
  return { ok: false, node: null, errors };
}

/**
 * Evaluate a bounded JSON AST with strict 3-valued industrial safety logic.
 * Any comparison or arithmetic involving an unusable/BAD/STALE operand yields UNKNOWN.
 *
 * @param {any} node
 * @param {{
 *   liveMap?: Map<string, any> | Record<string, any>,
 *   vars?: Record<string, any>,
 *   nowMs?: number,
 *   staleAfterMs?: number,
 *   hasBad?: boolean,
 *   hasStale?: boolean,
 *   badTags?: string[],
 *   staleTags?: string[],
 *   nodeCount?: number,
 * }} [ctx]
 * @param {number} [depth=1]
 * @returns {any}
 */
export function evaluateAst(node, ctx = {}, depth = 1) {
  if (depth > MAX_AST_DEPTH) return UNKNOWN;

  if (ctx && typeof ctx === 'object') {
    ctx.nodeCount = (ctx.nodeCount || 0) + 1;
    if (ctx.nodeCount > MAX_AST_NODES) return UNKNOWN;
  }

  if (node === null || node === undefined) return UNKNOWN;
  if (typeof node === 'number') return Number.isFinite(node) ? node : UNKNOWN;
  if (typeof node === 'boolean' || typeof node === 'string') return node;
  if (!isPlainObject(node)) return UNKNOWN;

  const nowMs = Number.isFinite(Number(ctx?.nowMs)) ? Number(ctx.nowMs) : Date.now();
  const staleAfterMs = Number.isFinite(Number(ctx?.staleAfterMs)) && Number(ctx.staleAfterMs) > 0
    ? Number(ctx.staleAfterMs)
    : DEFAULT_STALE_AFTER_MS;

  const kind = node.kind;

  if (kind === 'const') {
    const val = node.value;
    if (val === null || val === undefined) return UNKNOWN;
    if (typeof val === 'number' && !Number.isFinite(val)) return UNKNOWN;
    return val;
  }

  if (kind === 'tag') {
    const tagKey = asTrimmedString(node.tagKey ?? node.tag);
    if (!tagKey) return UNKNOWN;
    const entry = lookupLiveEntry(ctx?.liveMap, tagKey);
    const qual = classifyLiveQuality(entry, nowMs, staleAfterMs);
    if (qual !== 'GOOD') {
      recordQuality(ctx, tagKey, qual);
      return UNKNOWN;
    }
    return entry.value;
  }

  if (kind === 'var') {
    const name = asTrimmedString(node.name);
    if (!name) return UNKNOWN;
    if (ctx?.vars && Object.prototype.hasOwnProperty.call(ctx.vars, name)) {
      const v = ctx.vars[name];
      if (v === UNKNOWN || v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v))) {
        return UNKNOWN;
      }
      return v;
    }
    if (node.expr !== undefined) {
      return evaluateAst(node.expr, ctx, depth + 1);
    }
    return UNKNOWN;
  }

  if (kind === 'unary') {
    const op = node.op;
    if (!UNARY_OP_SET.has(op)) return UNKNOWN;
    const rawArg = node.arg !== undefined ? node.arg : node.operand;
    const val = evaluateAst(rawArg, ctx, depth + 1);
    if (val === UNKNOWN) return UNKNOWN;

    if (op === 'not') {
      const b = toTriBool(val);
      return b === UNKNOWN ? UNKNOWN : !b;
    }

    const num = toNumericOrUnknown(val);
    if (num === UNKNOWN) return UNKNOWN;
    let res;
    if (op === 'neg') res = -num;
    else if (op === 'abs') res = Math.abs(num);
    else if (op === 'round') res = Math.round(num);
    else if (op === 'floor') res = Math.floor(num);
    else if (op === 'ceil') res = Math.ceil(num);
    else return UNKNOWN;
    return Number.isFinite(res) ? res : UNKNOWN;
  }

  if (kind === 'binary') {
    const op = node.op;
    if (!BINARY_OP_SET.has(op)) return UNKNOWN;
    const rawLeft = node.left !== undefined ? node.left : (node.a !== undefined ? node.a : node.args?.[0]);
    const rawRight = node.right !== undefined ? node.right : (node.b !== undefined ? node.b : node.args?.[1]);

    // Always evaluate both operands so BAD/STALE quality propagates into ctx!
    const left = evaluateAst(rawLeft, ctx, depth + 1);
    const right = evaluateAst(rawRight, ctx, depth + 1);

    if (op === 'and') {
      const lb = toTriBool(left);
      const rb = toTriBool(right);
      if (lb === false || rb === false) return false;
      if (lb === UNKNOWN || rb === UNKNOWN) return UNKNOWN;
      return lb && rb;
    }

    if (op === 'or') {
      const lb = toTriBool(left);
      const rb = toTriBool(right);
      if (lb === true || rb === true) return true;
      if (lb === UNKNOWN || rb === UNKNOWN) return UNKNOWN;
      return lb || rb;
    }

    if (left === UNKNOWN || right === UNKNOWN) return UNKNOWN;

    if (op === '==' || op === '!=') {
      let equal;
      if (typeof left === typeof right) {
        equal = left === right;
      } else if (typeof left === 'boolean' || typeof right === 'boolean') {
        const lb = toTriBool(left);
        const rb = toTriBool(right);
        if (lb === UNKNOWN || rb === UNKNOWN) return UNKNOWN;
        equal = lb === rb;
      } else {
        const ln = toNumericOrUnknown(left);
        const rn = toNumericOrUnknown(right);
        if (ln !== UNKNOWN && rn !== UNKNOWN) {
          equal = ln === rn;
        } else {
          equal = String(left) === String(right);
        }
      }
      return op === '==' ? equal : !equal;
    }

    const ln = toNumericOrUnknown(left);
    const rn = toNumericOrUnknown(right);
    if (ln === UNKNOWN || rn === UNKNOWN) return UNKNOWN;

    if (op === '>') return ln > rn;
    if (op === '>=') return ln >= rn;
    if (op === '<') return ln < rn;
    if (op === '<=') return ln <= rn;

    let res;
    if (op === '+') res = ln + rn;
    else if (op === '-') res = ln - rn;
    else if (op === '*') res = ln * rn;
    else if (op === '/') {
      if (rn === 0) return UNKNOWN;
      res = ln / rn;
    } else if (op === '%') {
      if (rn === 0) return UNKNOWN;
      res = ln % rn;
    } else if (op === 'min') res = Math.min(ln, rn);
    else if (op === 'max') res = Math.max(ln, rn);
    else return UNKNOWN;

    return Number.isFinite(res) ? res : UNKNOWN;
  }

  if (kind === 'clamp') {
    const val = toNumericOrUnknown(evaluateAst(node.value, ctx, depth + 1));
    const min = toNumericOrUnknown(evaluateAst(node.min, ctx, depth + 1));
    const max = toNumericOrUnknown(evaluateAst(node.max, ctx, depth + 1));
    if (val === UNKNOWN || min === UNKNOWN || max === UNKNOWN) return UNKNOWN;
    const lo = Math.min(min, max);
    const hi = Math.max(min, max);
    return Math.min(hi, Math.max(lo, val));
  }

  if (kind === 'scale') {
    const val = toNumericOrUnknown(evaluateAst(node.value, ctx, depth + 1));
    const inMin = toNumericOrUnknown(evaluateAst(node.inMin, ctx, depth + 1));
    const inMax = toNumericOrUnknown(evaluateAst(node.inMax, ctx, depth + 1));
    const outMin = toNumericOrUnknown(evaluateAst(node.outMin, ctx, depth + 1));
    const outMax = toNumericOrUnknown(evaluateAst(node.outMax, ctx, depth + 1));
    if (val === UNKNOWN || inMin === UNKNOWN || inMax === UNKNOWN || outMin === UNKNOWN || outMax === UNKNOWN) {
      return UNKNOWN;
    }
    if (inMax === inMin) return UNKNOWN;
    let t = (val - inMin) / (inMax - inMin);
    if (node.clamp !== false) {
      t = Math.min(1, Math.max(0, t));
    }
    const res = outMin + t * (outMax - outMin);
    return Number.isFinite(res) ? res : UNKNOWN;
  }

  if (kind === 'between') {
    const val = toNumericOrUnknown(evaluateAst(node.value, ctx, depth + 1));
    const min = toNumericOrUnknown(evaluateAst(node.min, ctx, depth + 1));
    const max = toNumericOrUnknown(evaluateAst(node.max, ctx, depth + 1));
    if (val === UNKNOWN || min === UNKNOWN || max === UNKNOWN) return UNKNOWN;
    const lo = Math.min(min, max);
    const hi = Math.max(min, max);
    return node.inclusive === false ? (val > lo && val < hi) : (val >= lo && val <= hi);
  }

  return UNKNOWN;
}

// ---------------------------------------------------------------------------
// Rule Validation (All 6 Scratch MIT Categories)
// ---------------------------------------------------------------------------

function validateAction(rawAction, field) {
  const errors = [];
  if (!isPlainObject(rawAction)) {
    errors.push({ field, code: 'INVALID_ACTION', message: 'Rule action must be a plain object.' });
    return { ok: false, action: null, errors };
  }

  let type = asTrimmedString(rawAction.type ?? rawAction.action);
  let category = asTrimmedString(rawAction.category).toLowerCase();

  // Support operator control shorthand: { type: 'start', ... } or { type: 'operator_control', controlAction: 'start', ... }
  if (type === 'operator_control' || CONTROL_ACTION_SET.has(type)) {
    const controlAction = type === 'operator_control'
      ? asTrimmedString(rawAction.controlAction ?? rawAction.action ?? rawAction.mode).toLowerCase()
      : type;
    if (!CONTROL_ACTION_SET.has(controlAction)) {
      errors.push({
        field: `${field}.controlAction`,
        code: 'INVALID_CONTROL_ACTION',
        message: `operator_control action must be one of: ${CONTROL_ACTIONS.join(', ')}.`,
      });
    }
    const out = {
      category: 'control',
      type: 'operator_control',
      controlAction: controlAction || 'toggle',
      label: asTrimmedString(rawAction.label),
      bindingId: asTrimmedString(rawAction.bindingId ?? rawAction.binding_id) || null,
      tagKey: asTrimmedString(rawAction.tagKey ?? rawAction.tag_key) || null,
      partKey: asTrimmedString(rawAction.partKey ?? rawAction.part_key),
      targetValue: rawAction.targetValue !== undefined ? rawAction.targetValue : rawAction.value,
      min: asFiniteNumber(rawAction.min),
      max: asFiniteNumber(rawAction.max),
      step: asFiniteNumber(rawAction.step),
      unit: asTrimmedString(rawAction.unit),
      confirmRequired: rawAction.confirmRequired !== undefined ? Boolean(rawAction.confirmRequired) : true,
      enabled: rawAction.enabled !== false,
    };
    return { ok: errors.length === 0, action: out, errors };
  }

  const isMotion = MOTION_ACTION_SET.has(type);
  const isLooks = LOOKS_ACTION_SET.has(type);

  if (!isMotion && !isLooks) {
    errors.push({
      field: `${field}.type`,
      code: 'INVALID_ACTION_TYPE',
      message: `Unsupported action type "${type}".`,
    });
    return { ok: false, action: null, errors };
  }

  category = isMotion ? 'motion' : 'looks';
  const out = {
    category,
    type,
    partKey: asTrimmedString(rawAction.partKey ?? rawAction.part_key),
  };

  if (rawAction.tagKey !== undefined || rawAction.tag_key !== undefined) {
    const tk = asTrimmedString(rawAction.tagKey ?? rawAction.tag_key);
    if (tk) out.tagKey = tk;
  }

  if (rawAction.valueExpr !== undefined && rawAction.valueExpr !== null) {
    const exprRes = validateAst(rawAction.valueExpr, { field: `${field}.valueExpr` });
    if (!exprRes.ok) {
      errors.push(...exprRes.errors);
    } else {
      out.valueExpr = exprRes.node;
    }
  }

  if (type === 'rotate_rpm') {
    const rawAxis = asTrimmedString(rawAction.axis || '').toLowerCase();
    const axis = rawAxis || 'auto';
    if (axis !== 'auto' && !AXIS_SET.has(axis)) {
      errors.push({ field: `${field}.axis`, code: 'INVALID_AXIS', message: 'rotate_rpm axis must be auto, x, y, or z.' });
    }
    const maxRpm = asFiniteNumber(rawAction.maxRpm) ?? 1800;
    if (maxRpm <= 0) {
      errors.push({ field: `${field}.maxRpm`, code: 'INVALID_MAX_RPM', message: 'rotate_rpm maxRpm must be positive.' });
    }
    out.axis = axis === 'auto' || AXIS_SET.has(axis) ? axis : 'auto';
    out.maxRpm = maxRpm > 0 ? maxRpm : 1800;
    if (rawAction.rpm !== undefined) {
      const rpm = asFiniteNumber(rawAction.rpm);
      if (rpm !== null) out.rpm = rpm;
    }
    out.reverse = Boolean(rawAction.reverse);
  } else if (type === 'rotate_angle') {
    const axis = asTrimmedString(rawAction.axis || 'z').toLowerCase();
    if (!AXIS_SET.has(axis)) {
      errors.push({ field: `${field}.axis`, code: 'INVALID_AXIS', message: 'rotate_angle axis must be x, y, or z.' });
    }
    out.axis = AXIS_SET.has(axis) ? axis : 'z';
    out.minDeg = asFiniteNumber(rawAction.minDeg) ?? 0;
    out.maxDeg = asFiniteNumber(rawAction.maxDeg) ?? 90;
    out.min = asFiniteNumber(rawAction.min) ?? 0;
    out.max = asFiniteNumber(rawAction.max) ?? 100;
    if (rawAction.angleDeg !== undefined) {
      const a = asFiniteNumber(rawAction.angleDeg);
      if (a !== null) out.angleDeg = a;
    }
  } else if (type === 'translate') {
    const axis = asTrimmedString(rawAction.axis || 'y').toLowerCase();
    if (!AXIS_SET.has(axis)) {
      errors.push({ field: `${field}.axis`, code: 'INVALID_AXIS', message: 'translate axis must be x, y, or z.' });
    }
    out.axis = AXIS_SET.has(axis) ? axis : 'y';
    out.minOffset = asFiniteNumber(rawAction.minOffset) ?? 0;
    out.maxOffset = asFiniteNumber(rawAction.maxOffset) ?? 1;
    out.min = asFiniteNumber(rawAction.min) ?? 0;
    out.max = asFiniteNumber(rawAction.max) ?? 100;
    if (rawAction.offset !== undefined) {
      const o = asFiniteNumber(rawAction.offset);
      if (o !== null) out.offset = o;
    }
  } else if (type === 'scale') {
    const axis = asTrimmedString(rawAction.axis || 'all').toLowerCase();
    if (!SCALE_AXIS_SET.has(axis)) {
      errors.push({ field: `${field}.axis`, code: 'INVALID_AXIS', message: 'scale axis must be x, y, z, or all.' });
    }
    out.axis = SCALE_AXIS_SET.has(axis) ? axis : 'all';
    out.minScale = asFiniteNumber(rawAction.minScale) ?? 0.5;
    out.maxScale = asFiniteNumber(rawAction.maxScale) ?? 1.5;
    out.min = asFiniteNumber(rawAction.min) ?? 0;
    out.max = asFiniteNumber(rawAction.max) ?? 100;
    if (rawAction.factor !== undefined) {
      const f = asFiniteNumber(rawAction.factor);
      if (f !== null) out.factor = f;
    }
  } else if (type === 'flow_animate') {
    out.speed = asFiniteNumber(rawAction.speed) ?? 1;
    out.reverse = Boolean(rawAction.reverse);
    if (rawAction.active !== undefined) out.active = Boolean(rawAction.active);
  } else if (type === 'color_state') {
    if (rawAction.color !== undefined) out.color = asTrimmedString(rawAction.color);
    if (rawAction.activeColor !== undefined) out.activeColor = asTrimmedString(rawAction.activeColor);
    if (rawAction.inactiveColor !== undefined) out.inactiveColor = asTrimmedString(rawAction.inactiveColor);
    if (rawAction.emissiveIntensity !== undefined) {
      const ei = asFiniteNumber(rawAction.emissiveIntensity);
      if (ei !== null) out.emissiveIntensity = Math.max(0, Math.min(10, ei));
    }
    if (Array.isArray(rawAction.stops)) {
      out.stops = rawAction.stops
        .filter((s) => isPlainObject(s) && asTrimmedString(s.color))
        .map((s) => ({
          ...(s.value !== undefined ? { value: s.value } : {}),
          ...(asFiniteNumber(s.min) !== null ? { min: asFiniteNumber(s.min) } : {}),
          ...(asFiniteNumber(s.max) !== null ? { max: asFiniteNumber(s.max) } : {}),
          color: asTrimmedString(s.color),
          ...(asFiniteNumber(s.emissiveIntensity) !== null ? { emissiveIntensity: asFiniteNumber(s.emissiveIntensity) } : {}),
          ...(asTrimmedString(s.label) ? { label: asTrimmedString(s.label) } : {}),
        }));
    }
  } else if (type === 'liquid_fill') {
    const orientation = asTrimmedString(rawAction.orientation || 'vertical').toLowerCase();
    if (!FILL_ORIENTATION_SET.has(orientation)) {
      errors.push({
        field: `${field}.orientation`,
        code: 'INVALID_ORIENTATION',
        message: 'liquid_fill orientation must be vertical, horizontal, or arc.',
      });
    }
    out.min = asFiniteNumber(rawAction.min) ?? 0;
    out.max = asFiniteNumber(rawAction.max) ?? 100;
    out.orientation = FILL_ORIENTATION_SET.has(orientation) ? orientation : 'vertical';
    if (rawAction.color !== undefined) out.color = asTrimmedString(rawAction.color);
  } else if (type === 'alarm_blink') {
    const severity = asTrimmedString(rawAction.severity || 'critical').toLowerCase();
    out.active = rawAction.active !== undefined ? Boolean(rawAction.active) : true;
    out.color = asTrimmedString(rawAction.color) || '';
    out.fallbackColor = asTrimmedString(rawAction.fallbackColor) || '';
    out.severity = SEVERITY_SET.has(severity) ? severity : 'critical';
    out.rateHz = Math.max(0.2, Math.min(10, asFiniteNumber(rawAction.rateHz) ?? 2));
    out.message = asTrimmedString(rawAction.message);
  } else if (type === 'visibility_toggle') {
    if (rawAction.visible !== undefined) out.visible = Boolean(rawAction.visible);
    out.invert = Boolean(rawAction.invert);
  } else if (type === 'value_badge') {
    out.badgeId = asTrimmedString(rawAction.badgeId ?? rawAction.id) || '';
    out.label = asTrimmedString(rawAction.label);
    out.unit = asTrimmedString(rawAction.unit);
    const dec = asFiniteNumber(rawAction.decimals);
    out.decimals = dec !== null ? Math.max(0, Math.min(6, Math.floor(dec))) : null;
    if (rawAction.color !== undefined) out.color = asTrimmedString(rawAction.color);
    if (rawAction.pinToCanvas !== undefined) out.pinToCanvas = Boolean(rawAction.pinToCanvas === true);
    if (rawAction.deviceId !== undefined) out.deviceId = asTrimmedString(rawAction.deviceId);
  } else if (type === 'text_display') {
    out.text = rawAction.text !== undefined ? String(rawAction.text) : '';
    out.prefix = rawAction.prefix !== undefined ? String(rawAction.prefix) : '';
    out.suffix = rawAction.suffix !== undefined ? String(rawAction.suffix) : '';
    const dec = asFiniteNumber(rawAction.decimals);
    out.decimals = dec !== null ? Math.max(0, Math.min(6, Math.floor(dec))) : null;
    if (rawAction.color !== undefined) out.color = asTrimmedString(rawAction.color);
  }

  return { ok: errors.length === 0, action: out, errors };
}

/**
 * Validate and normalize a Scratch-style SCADA logic rule.
 *
 * @param {unknown} rawRule
 * @returns {{ ok: boolean, rule: Record<string, any> | null, errors: Array<{ field: string, code: string, message: string }> }}
 */
export function validateLogicRule(rawRule) {
  const errors = [];
  if (!isPlainObject(rawRule)) {
    return {
      ok: false,
      rule: null,
      errors: [{ field: 'rule', code: 'INVALID_OBJECT', message: 'Logic rule must be a plain object.' }],
    };
  }

  // Support both flat rule payload and nested `{ rule: { ... } }` envelope
  const inner = isPlainObject(rawRule.rule) ? rawRule.rule : {};
  const merged = { ...inner, ...rawRule };

  const ruleId = asTrimmedString(merged.ruleId ?? merged.rule_id ?? merged.id) || undefined;
  const nodeId = asTrimmedString(merged.nodeId ?? merged.node_id) || undefined;
  const name = asTrimmedString(merged.name);
  if (name.length > 160) {
    errors.push({ field: 'name', code: 'TOO_LONG', message: 'Logic rule name must be at most 160 characters.' });
  }

  const category = asTrimmedString(merged.category || 'control').toLowerCase();
  if (!LOGIC_CATEGORY_SET.has(category)) {
    errors.push({
      field: 'category',
      code: 'INVALID_LOGIC_CATEGORY',
      message: `category must be one of: ${LOGIC_CATEGORIES.join(', ')}.`,
    });
  }

  const triggerEvent = asTrimmedString(
    merged.triggerEvent ?? merged.trigger_event ?? merged.trigger ?? 'on_tag_change'
  ).toLowerCase();
  if (!EVENT_TRIGGER_SET.has(triggerEvent)) {
    errors.push({
      field: 'triggerEvent',
      code: 'INVALID_TRIGGER_EVENT',
      message: `triggerEvent must be one of: ${EVENT_TRIGGERS.join(', ')}.`,
    });
  }

  const enabled = merged.enabled !== undefined ? Boolean(merged.enabled) : true;
  const rawOrder = merged.sortOrder ?? merged.sort_order ?? 0;
  const parsedOrder = asFiniteNumber(rawOrder);
  if (parsedOrder === null) {
    errors.push({ field: 'sortOrder', code: 'INVALID_NUMBER', message: 'sortOrder must be a finite number.' });
  }

  // Validate optional local/derived variables
  const variables = [];
  if (merged.variables !== undefined) {
    if (!Array.isArray(merged.variables)) {
      errors.push({ field: 'variables', code: 'INVALID_ARRAY', message: 'variables must be an array.' });
    } else if (merged.variables.length > 16) {
      errors.push({ field: 'variables', code: 'TOO_MANY_VARIABLES', message: 'At most 16 local variables are allowed per rule.' });
    } else {
      merged.variables.forEach((v, idx) => {
        if (!isPlainObject(v)) {
          errors.push({ field: `variables[${idx}]`, code: 'INVALID_VARIABLE', message: 'Variable definition must be an object.' });
          return;
        }
        const vName = asTrimmedString(v.name);
        if (!vName) {
          errors.push({ field: `variables[${idx}].name`, code: 'REQUIRED', message: 'Variable name is required.' });
          return;
        }
        const exprRes = validateAst(v.expr, { field: `variables[${idx}].expr` });
        if (!exprRes.ok) {
          errors.push(...exprRes.errors);
        } else {
          variables.push({ kind: 'var', name: vName, expr: exprRes.node });
        }
      });
    }
  }

  // Optional hysteresis / deadband
  let hysteresis = null;
  if (merged.hysteresis !== undefined && merged.hysteresis !== null) {
    if (!isPlainObject(merged.hysteresis)) {
      errors.push({ field: 'hysteresis', code: 'INVALID_HYSTERESIS', message: 'hysteresis must be an object.' });
    } else {
      const deadband = asFiniteNumber(merged.hysteresis.deadband);
      if (deadband !== null && deadband < 0) {
        errors.push({ field: 'hysteresis.deadband', code: 'INVALID_DEADBAND', message: 'hysteresis.deadband must be non-negative.' });
      }
      const highThreshold = asFiniteNumber(merged.hysteresis.highThreshold);
      const lowThreshold = asFiniteNumber(merged.hysteresis.lowThreshold);
      hysteresis = {
        ...(deadband !== null && deadband >= 0 ? { deadband } : {}),
        ...(highThreshold !== null ? { highThreshold } : {}),
        ...(lowThreshold !== null ? { lowThreshold } : {}),
        ...(asTrimmedString(merged.hysteresis.tagKey) ? { tagKey: asTrimmedString(merged.hysteresis.tagKey) } : {}),
      };
    }
  }

  // Branches: support explicit `branches` OR shorthand `when` + `actions` + `elseActions`
  const branches = [];
  if (Array.isArray(merged.branches)) {
    if (merged.branches.length > 16) {
      errors.push({ field: 'branches', code: 'TOO_MANY_BRANCHES', message: 'At most 16 branches are allowed per rule.' });
    }
    merged.branches.forEach((br, bIdx) => {
      if (!isPlainObject(br)) {
        errors.push({ field: `branches[${bIdx}]`, code: 'INVALID_BRANCH', message: 'Branch must be an object.' });
        return;
      }
      const isElse = br.else === true || br.when === null || br.when === undefined;
      let whenAst = null;
      if (!isElse) {
        const whenRes = validateAst(br.when, { field: `branches[${bIdx}].when` });
        if (!whenRes.ok) {
          errors.push(...whenRes.errors);
        } else {
          whenAst = whenRes.node;
        }
      }
      const rawActions = Array.isArray(br.actions) ? br.actions : [];
      if (rawActions.length > 16) {
        errors.push({ field: `branches[${bIdx}].actions`, code: 'TOO_MANY_ACTIONS', message: 'At most 16 actions per branch.' });
      }
      const validActions = [];
      rawActions.forEach((act, aIdx) => {
        const actRes = validateAction(act, `branches[${bIdx}].actions[${aIdx}]`);
        if (!actRes.ok) errors.push(...actRes.errors);
        else validActions.push(actRes.action);
      });
      branches.push({
        ...(isElse ? { else: true, when: null } : { else: false, when: whenAst }),
        actions: validActions,
      });
    });
  } else if (merged.when !== undefined && merged.when !== null) {
    const whenRes = validateAst(merged.when, { field: 'when' });
    if (!whenRes.ok) errors.push(...whenRes.errors);
    const thenActions = [];
    if (Array.isArray(merged.actions)) {
      merged.actions.forEach((act, aIdx) => {
        const actRes = validateAction(act, `actions[${aIdx}]`);
        if (!actRes.ok) errors.push(...actRes.errors);
        else thenActions.push(actRes.action);
      });
    }
    branches.push({ else: false, when: whenRes.node, actions: thenActions });
    if (Array.isArray(merged.elseActions) && merged.elseActions.length > 0) {
      const elseActs = [];
      merged.elseActions.forEach((act, aIdx) => {
        const actRes = validateAction(act, `elseActions[${aIdx}]`);
        if (!actRes.ok) errors.push(...actRes.errors);
        else elseActs.push(actRes.action);
      });
      branches.push({ else: true, when: null, actions: elseActs });
    }
  }

  // Unconditional top-level actions (when `when` was not used as a branch)
  const actions = [];
  if ((merged.when === undefined || merged.when === null) && Array.isArray(merged.actions)) {
    if (merged.actions.length > 16) {
      errors.push({ field: 'actions', code: 'TOO_MANY_ACTIONS', message: 'At most 16 actions are allowed per rule.' });
    }
    merged.actions.forEach((act, aIdx) => {
      const actRes = validateAction(act, `actions[${aIdx}]`);
      if (!actRes.ok) errors.push(...actRes.errors);
      else actions.push(actRes.action);
    });
  }

  const normalized = {
    ...(ruleId ? { ruleId } : {}),
    ...(nodeId ? { nodeId } : {}),
    name: name || 'Rule',
    category: LOGIC_CATEGORY_SET.has(category) ? category : 'control',
    triggerEvent: EVENT_TRIGGER_SET.has(triggerEvent) ? triggerEvent : 'on_tag_change',
    trigger: EVENT_TRIGGER_SET.has(triggerEvent) ? triggerEvent : 'on_tag_change',
    enabled,
    sortOrder: parsedOrder !== null ? Math.floor(parsedOrder) : 0,
    variables,
    ...(hysteresis ? { hysteresis } : {}),
    branches,
    actions,
  };

  return {
    ok: errors.length === 0,
    rule: normalized,
    errors,
  };
}

function collectAstTagKeys(ast, outSet, depth = 1) {
  if (!ast || typeof ast !== 'object' || depth > MAX_AST_DEPTH + 1) return;
  if (ast.kind === 'tag') {
    const tk = asTrimmedString(ast.tagKey ?? ast.tag);
    if (tk) outSet.add(tk);
    return;
  }
  if (ast.kind === 'var') {
    collectAstTagKeys(ast.expr, outSet, depth + 1);
    return;
  }
  if (ast.kind === 'unary') {
    collectAstTagKeys(ast.arg ?? ast.operand, outSet, depth + 1);
    return;
  }
  if (ast.kind === 'binary') {
    collectAstTagKeys(ast.left ?? ast.a ?? ast.args?.[0], outSet, depth + 1);
    collectAstTagKeys(ast.right ?? ast.b ?? ast.args?.[1], outSet, depth + 1);
    return;
  }
  if (ast.kind === 'clamp' || ast.kind === 'between') {
    collectAstTagKeys(ast.value, outSet, depth + 1);
    collectAstTagKeys(ast.min, outSet, depth + 1);
    collectAstTagKeys(ast.max, outSet, depth + 1);
    return;
  }
  if (ast.kind === 'scale') {
    collectAstTagKeys(ast.value, outSet, depth + 1);
    collectAstTagKeys(ast.inMin, outSet, depth + 1);
    collectAstTagKeys(ast.inMax, outSet, depth + 1);
    collectAstTagKeys(ast.outMin, outSet, depth + 1);
    collectAstTagKeys(ast.outMax, outSet, depth + 1);
  }
}

function collectActionTagKeys(action, outSet) {
  if (!action || typeof action !== 'object') return;
  const tk = asTrimmedString(action.tagKey ?? action.tag_key);
  if (tk) outSet.add(tk);
  if (action.valueExpr) collectAstTagKeys(action.valueExpr, outSet, 1);
}

/**
 * Extract all tag keys referenced by a logic rule (for SSE telemetry subscription caching).
 *
 * @param {Record<string, any>} rule
 * @returns {Set<string>}
 */
export function extractRuleTagKeys(rule) {
  const out = new Set();
  if (!isPlainObject(rule)) return out;
  const body = isPlainObject(rule.rule) ? { ...rule.rule, ...rule } : rule;

  if (Array.isArray(body.variables)) {
    for (const v of body.variables) {
      if (v?.expr) collectAstTagKeys(v.expr, out, 1);
    }
  }
  if (body.hysteresis?.tagKey) {
    out.add(String(body.hysteresis.tagKey).trim());
  }
  if (body.when) {
    collectAstTagKeys(body.when, out, 1);
  }
  if (Array.isArray(body.branches)) {
    for (const br of body.branches) {
      if (br?.when) collectAstTagKeys(br.when, out, 1);
      if (Array.isArray(br?.actions)) {
        for (const a of br.actions) collectActionTagKeys(a, out);
      }
    }
  }
  if (Array.isArray(body.actions)) {
    for (const a of body.actions) collectActionTagKeys(a, out);
  }
  if (Array.isArray(body.elseActions)) {
    for (const a of body.elseActions) collectActionTagKeys(a, out);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Unified Node State Evaluator (Consumed identically by 2D & 3D Renderers)
// ---------------------------------------------------------------------------

function formatBadgeValue(value, unit, decimals) {
  if (value === UNKNOWN || value === null || value === undefined) return '—';
  let str;
  if (typeof value === 'boolean') {
    str = value ? 'ON' : 'OFF';
  } else if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '—';
    if (Number.isInteger(decimals) && decimals >= 0) {
      str = value.toFixed(decimals);
    } else if (Math.abs(value) >= 1000) {
      str = value.toFixed(0);
    } else if (Math.abs(value) >= 10) {
      str = value.toFixed(1);
    } else {
      str = value.toFixed(2);
    }
  } else {
    str = String(value);
  }
  return unit ? `${str} ${unit}` : str;
}

function resolveColorFromStops(val, stops) {
  if (!Array.isArray(stops) || stops.length === 0) return null;
  // Exact value match first (enum / string / boolean)
  for (const s of stops) {
    if (s.value !== undefined) {
      if (s.value === val || String(s.value).toLowerCase() === String(val).toLowerCase()) {
        return s;
      }
    }
  }
  // Numeric threshold stops
  const num = toNumericOrUnknown(val);
  if (num !== UNKNOWN) {
    for (const s of stops) {
      const hasMin = s.min !== undefined && s.min !== null;
      const hasMax = s.max !== undefined && s.max !== null;
      if (!hasMin && !hasMax) continue;
      if ((!hasMin || num >= s.min) && (!hasMax || num <= s.max)) {
        return s;
      }
    }
  }
  return null;
}

function getOrCreatePartPatch(partPatches, partKey) {
  const key = partKey || '__node__';
  if (!partPatches[key]) {
    partPatches[key] = {};
  }
  return partPatches[key];
}

function resolveActionValue(action, ctx) {
  if (action.valueExpr) {
    ctx.nodeCount = 0;
    return evaluateAst(action.valueExpr, ctx, 1);
  }
  if (action.tagKey) {
    const entry = lookupLiveEntry(ctx.liveMap, action.tagKey);
    const qual = classifyLiveQuality(entry, ctx.nowMs, ctx.staleAfterMs);
    if (qual !== 'GOOD') {
      recordQuality(ctx, action.tagKey, qual);
      return UNKNOWN;
    }
    return entry.value;
  }
  return undefined;
}

function applyAction(action, state, ctx, palette, sourceId) {
  const partKey = asTrimmedString(action.partKey);
  const target = partKey ? getOrCreatePartPatch(state.partPatches, partKey) : state.nodeStyle;

  if (action.type === 'operator_control' || CONTROL_ACTION_SET.has(action.type)) {
    const controlAction = action.type === 'operator_control' ? action.controlAction : action.type;
    state.operatorControls.push({
      id: `${sourceId}:ctrl:${state.operatorControls.length}`,
      controlAction: controlAction || 'toggle',
      label: action.label || controlAction || 'Control',
      bindingId: action.bindingId || null,
      tagKey: action.tagKey || null,
      partKey,
      targetValue: action.targetValue,
      min: action.min ?? null,
      max: action.max ?? null,
      step: action.step ?? null,
      unit: action.unit || '',
      confirmRequired: action.confirmRequired !== false,
      enabled: action.enabled !== false,
    });
    return;
  }

  if (action.type === 'color_state') {
    const val = resolveActionValue(action, ctx);
    if (val === UNKNOWN) return;
    if (Array.isArray(action.stops) && action.stops.length > 0 && val !== undefined) {
      const hit = resolveColorFromStops(val, action.stops);
      if (hit) {
        target.color = hit.color;
        if (hit.emissiveIntensity !== undefined) target.emissiveIntensity = hit.emissiveIntensity;
        else if (action.emissiveIntensity !== undefined) target.emissiveIntensity = action.emissiveIntensity;
      }
      return;
    }
    if (action.color && val === undefined) {
      target.color = action.color;
      if (action.emissiveIntensity !== undefined) target.emissiveIntensity = action.emissiveIntensity;
      return;
    }
    const boolVal = val !== undefined ? toTriBool(val) : true;
    if (boolVal === UNKNOWN) return;
    target.color = boolVal
      ? (action.activeColor || action.color || palette.running)
      : (action.inactiveColor || palette.stopped);
    if (action.emissiveIntensity !== undefined) {
      target.emissiveIntensity = boolVal ? action.emissiveIntensity : 0;
    }
    return;
  }

  if (action.type === 'alarm_blink') {
    const fallbackColor = action.fallbackColor || palette.neutral;
    const sev = action.severity || 'critical';
    const sevColor = sev === 'high'
      ? palette.alarmHigh
      : sev === 'medium'
        ? palette.alarmMedium
        : sev === 'low'
          ? palette.alarmLow
          : palette.alarmCritical;
    const color = action.color || sevColor;
    const active = Boolean(action.active);

    if (active) {
      target.alarmBlink = { active: true, color, fallbackColor, severity: sev, rateHz: action.rateHz ?? 2 };
      state.activeAlarms.push({
        id: `${sourceId}:alarm:${partKey || 'node'}`,
        partKey,
        severity: sev,
        color,
        fallbackColor,
        rateHz: action.rateHz ?? 2,
        message: action.message || 'Active Alarm',
        source: sourceId,
      });
    } else {
      // Explicit reset so cleared alarms ALWAYS restore fallbackColor cleanly!
      target.alarmBlink = { active: false, color: null, fallbackColor, severity: sev, rateHz: 0 };
      if (!target.color) {
        target.color = fallbackColor;
      }
    }
    return;
  }

  if (action.type === 'liquid_fill') {
    const val = resolveActionValue(action, ctx);
    const min = asFiniteNumber(action.min) ?? 0;
    const max = asFiniteNumber(action.max) ?? 100;
    if (val === UNKNOWN || val === undefined) {
      target.liquidFill = {
        ratio: null,
        percent: null,
        min,
        max,
        orientation: action.orientation || 'vertical',
        color: action.color || palette.liquidDefault,
        quality: (ctx.hasBad || ctx.badTags.length > 0) ? 'BAD' : 'STALE',
      };
      return;
    }
    const num = toNumericOrUnknown(val);
    if (num === UNKNOWN) return;
    const span = max - min;
    const ratio = span !== 0 ? Math.min(1, Math.max(0, (num - min) / span)) : 0;
    target.liquidFill = {
      ratio: Math.round(ratio * 10000) / 10000,
      percent: Math.round(ratio * 10000) / 100,
      min,
      max,
      orientation: action.orientation || 'vertical',
      color: action.color || palette.liquidDefault,
      quality: 'GOOD',
    };
    return;
  }

  if (action.type === 'visibility_toggle') {
    const val = resolveActionValue(action, ctx);
    if (val === UNKNOWN) return;
    let vis;
    if (val !== undefined) {
      const b = toTriBool(val);
      if (b === UNKNOWN) return;
      vis = action.invert ? !b : b;
    } else {
      vis = action.visible !== undefined ? Boolean(action.visible) : true;
    }
    target.visible = vis;
    return;
  }

  if (action.type === 'value_badge') {
    const entry = action.tagKey ? lookupLiveEntry(ctx.liveMap, action.tagKey) : null;
    const val = resolveActionValue(action, ctx);
    const qual = val === UNKNOWN
      ? (action.tagKey ? classifyLiveQuality(entry, ctx.nowMs, ctx.staleAfterMs) : ((ctx.hasBad || ctx.badTags.length > 0) ? 'BAD' : 'STALE'))
      : 'GOOD';
    const unit = action.unit || entry?.unit || '';
    state.badges.push({
      id: action.badgeId || `${sourceId}:badge:${state.badges.length}`,
      partKey,
      label: action.label || action.tagKey || '',
      tagKey: action.tagKey || null,
      value: val === UNKNOWN ? null : val,
      formatted: qual === 'GOOD' ? formatBadgeValue(val, unit, action.decimals) : qual,
      unit,
      decimals: action.decimals ?? null,
      quality: qual,
      color: action.color || null,
      pinToCanvas: Boolean(action.pinToCanvas === true),
      deviceId: asTrimmedString(action.deviceId),
    });
    return;
  }

  if (action.type === 'text_display') {
    const val = resolveActionValue(action, ctx);
    const qual = val === UNKNOWN ? ((ctx.hasBad || ctx.badTags.length > 0) ? 'BAD' : 'STALE') : 'GOOD';
    let text;
    if (val !== undefined) {
      text = qual === 'GOOD'
        ? `${action.prefix || ''}${formatBadgeValue(val, '', action.decimals)}${action.suffix || ''}`
        : `${action.prefix || ''}${qual}${action.suffix || ''}`;
    } else {
      text = `${action.prefix || ''}${action.text || ''}${action.suffix || ''}`;
    }
    target.textDisplay = {
      text,
      color: action.color || null,
      quality: qual,
    };
    return;
  }

  if (action.type === 'rotate_rpm') {
    const maxRpm = asFiniteNumber(action.maxRpm) ?? 1800;
    const rawVal = resolveActionValue(action, ctx);
    if (rawVal === UNKNOWN) return;
    let rpm;
    if (rawVal !== undefined) {
      if (typeof rawVal === 'boolean') {
        rpm = rawVal ? (asFiniteNumber(action.rpm) ?? maxRpm * 0.5) : 0;
      } else {
        const n = toNumericOrUnknown(rawVal);
        if (n === UNKNOWN) return;
        rpm = n;
      }
    } else {
      rpm = asFiniteNumber(action.rpm) ?? 0;
    }
    const clampedRpm = Math.max(-maxRpm, Math.min(maxRpm, rpm));
    const rawAxis = asTrimmedString(action.axis || '').toLowerCase();
    target.rotateRpm = {
      axis: AXIS_SET.has(rawAxis) ? rawAxis : 'auto',
      rpm: action.reverse ? -clampedRpm : clampedRpm,
      maxRpm,
      reverse: Boolean(action.reverse),
    };
    return;
  }

  if (action.type === 'rotate_angle') {
    const minDeg = asFiniteNumber(action.minDeg) ?? 0;
    const maxDeg = asFiniteNumber(action.maxDeg) ?? 90;
    const min = asFiniteNumber(action.min) ?? 0;
    const max = asFiniteNumber(action.max) ?? 100;
    const rawVal = resolveActionValue(action, ctx);
    if (rawVal === UNKNOWN) return;
    let angleDeg;
    if (rawVal !== undefined) {
      const n = toNumericOrUnknown(rawVal);
      if (n === UNKNOWN) return;
      const t = max !== min ? Math.min(1, Math.max(0, (n - min) / (max - min))) : 0;
      angleDeg = minDeg + t * (maxDeg - minDeg);
    } else {
      angleDeg = asFiniteNumber(action.angleDeg) ?? minDeg;
    }
    target.rotateAngle = {
      axis: action.axis || 'z',
      angleDeg: Math.round(angleDeg * 100) / 100,
      minDeg,
      maxDeg,
    };
    return;
  }

  if (action.type === 'translate') {
    const minOffset = asFiniteNumber(action.minOffset) ?? 0;
    const maxOffset = asFiniteNumber(action.maxOffset) ?? 1;
    const min = asFiniteNumber(action.min) ?? 0;
    const max = asFiniteNumber(action.max) ?? 100;
    const rawVal = resolveActionValue(action, ctx);
    if (rawVal === UNKNOWN) return;
    let offset;
    if (rawVal !== undefined) {
      const n = toNumericOrUnknown(rawVal);
      if (n === UNKNOWN) return;
      const t = max !== min ? Math.min(1, Math.max(0, (n - min) / (max - min))) : 0;
      offset = minOffset + t * (maxOffset - minOffset);
    } else {
      offset = asFiniteNumber(action.offset) ?? minOffset;
    }
    target.translate = {
      axis: action.axis || 'y',
      offset: Math.round(offset * 10000) / 10000,
      minOffset,
      maxOffset,
    };
    return;
  }

  if (action.type === 'scale') {
    const minScale = asFiniteNumber(action.minScale) ?? 0.5;
    const maxScale = asFiniteNumber(action.maxScale) ?? 1.5;
    const min = asFiniteNumber(action.min) ?? 0;
    const max = asFiniteNumber(action.max) ?? 100;
    const rawVal = resolveActionValue(action, ctx);
    if (rawVal === UNKNOWN) return;
    let factor;
    if (rawVal !== undefined) {
      const n = toNumericOrUnknown(rawVal);
      if (n === UNKNOWN) return;
      const t = max !== min ? Math.min(1, Math.max(0, (n - min) / (max - min))) : 0;
      factor = minScale + t * (maxScale - minScale);
    } else {
      factor = asFiniteNumber(action.factor) ?? minScale;
    }
    target.scale = {
      axis: action.axis || 'all',
      factor: Math.round(factor * 10000) / 10000,
      minScale,
      maxScale,
    };
    return;
  }

  if (action.type === 'flow_animate') {
    const rawVal = resolveActionValue(action, ctx);
    if (rawVal === UNKNOWN) return;
    let active;
    let speed = asFiniteNumber(action.speed) ?? 1;
    if (rawVal !== undefined) {
      if (typeof rawVal === 'boolean') {
        active = rawVal;
      } else {
        const n = toNumericOrUnknown(rawVal);
        if (n === UNKNOWN) return;
        active = Math.abs(n) > 0;
        speed = Math.abs(n);
      }
    } else {
      active = action.active !== undefined ? Boolean(action.active) : true;
    }
    target.flowAnimate = {
      active,
      speed: active ? speed : 0,
      reverse: Boolean(action.reverse),
    };
  }
}

function evaluateBinding(binding, state, ctx, palette) {
  if (!binding || typeof binding !== 'object') return;
  const behaviorType = asTrimmedString(binding.behaviorType);
  const tagKey = asTrimmedString(binding.tagKey);
  const partKey = asTrimmedString(binding.partKey);
  const cfg = isPlainObject(binding.config) ? binding.config : {};
  const sourceId = binding.bindingId || binding.roleKey || 'binding';

  if (behaviorType === 'write_command') {
    const wg = isPlainObject(binding.writeGuard) ? binding.writeGuard : {};
    state.operatorControls.push({
      id: `${sourceId}:write`,
      controlAction: wg.valueType === 'number' || (wg.min !== undefined && wg.max !== undefined) ? 'setpoint' : 'toggle',
      label: cfg.label || binding.roleKey || tagKey || 'Command',
      bindingId: binding.bindingId || null,
      tagKey: tagKey || null,
      partKey,
      min: asFiniteNumber(wg.min),
      max: asFiniteNumber(wg.max),
      unit: cfg.unit || '',
      confirmRequired: wg.confirmRequired !== false,
      writeGuard: wg,
      enabled: wg.enabled !== false,
    });
    return;
  }

  if (behaviorType === 'logic_rule') {
    return;
  }

  const entry = lookupLiveEntry(ctx.liveMap, tagKey);
  const qual = classifyLiveQuality(entry, ctx.nowMs, ctx.staleAfterMs);
  if (qual !== 'GOOD') {
    recordQuality(ctx, tagKey, qual);
    if (behaviorType === 'value_badge') {
      state.badges.push({
        id: asTrimmedString(cfg.badgeId ?? cfg.id) || `${sourceId}:badge:${state.badges.length}`,
        partKey,
        label: cfg.label || binding.roleKey || tagKey,
        tagKey,
        value: null,
        formatted: qual,
        unit: cfg.unit || entry?.unit || '',
        decimals: asFiniteNumber(cfg.decimals),
        quality: qual,
        color: qual === 'BAD' ? palette.badQuality : palette.staleQuality,
        pinToCanvas: Boolean(binding?.config?.pinToCanvas === true),
        deviceId: String(binding?.config?.deviceId || '').trim(),
      });
    } else if (behaviorType === 'liquid_fill') {
      const target = partKey ? getOrCreatePartPatch(state.partPatches, partKey) : state.nodeStyle;
      target.liquidFill = {
        ratio: null,
        percent: null,
        min: asFiniteNumber(cfg.min) ?? 0,
        max: asFiniteNumber(cfg.max) ?? 100,
        orientation: cfg.orientation || 'vertical',
        color: cfg.color || palette.liquidDefault,
        quality: qual,
      };
    }
    return;
  }

  const val = entry.value;

  if (behaviorType === 'alarm_blink') {
    const bVal = toTriBool(val);
    if (bVal === UNKNOWN) return;
    applyAction(
      {
        type: 'alarm_blink',
        partKey,
        active: bVal,
        color: cfg.color || palette.alarmCritical,
        fallbackColor: cfg.fallbackColor || palette.neutral,
        severity: cfg.severity || 'critical',
        rateHz: cfg.rateHz ?? 2,
        message: cfg.message || `${binding.roleKey || tagKey} Alarm`,
      },
      state,
      ctx,
      palette,
      sourceId
    );
    return;
  }

  if (
    behaviorType === 'color_state' ||
    behaviorType === 'liquid_fill' ||
    behaviorType === 'rotate_rpm' ||
    behaviorType === 'rotate_angle' ||
    behaviorType === 'translate' ||
    behaviorType === 'scale' ||
    behaviorType === 'flow_animate' ||
    behaviorType === 'value_badge' ||
    behaviorType === 'visibility_toggle'
  ) {
    applyAction(
      {
        ...cfg,
        type: behaviorType,
        partKey,
        tagKey,
        ...(behaviorType === 'value_badge'
          ? {
            label: cfg.label || binding.roleKey || tagKey,
            pinToCanvas: Boolean(binding?.config?.pinToCanvas === true),
            deviceId: String(binding?.config?.deviceId || '').trim(),
          }
          : {}),
      },
      state,
      ctx,
      palette,
      sourceId
    );
  }
}

/**
 * Evaluate a node's unified visual & control state from its declarative bindings and Scratch-style logicRules.
 * Produces a single deterministic render patch consumed identically by 2D SVG Canvas and 3D Three.js Viewport.
 *
 * @param {{
 *   node?: Record<string, any>,
 *   bindings?: Array<Record<string, any>>,
 *   logicRules?: Array<Record<string, any>>,
 *   liveMap?: Map<string, any> | Record<string, any>,
 *   isaProfile?: string,
 *   nowMs?: number,
 *   staleAfterMs?: number,
 *   prevState?: Record<string, any> | null,
 * }} params
 */
export function evaluateNodeState({
  node = {},
  bindings = [],
  logicRules = [],
  liveMap = null,
  isaProfile = 'isa101_high_perf',
  nowMs = Date.now(),
  staleAfterMs = DEFAULT_STALE_AFTER_MS,
  prevState = null,
} = {}) {
  const palette = getPalette(isaProfile);
  const ctx = {
    liveMap: liveMap || new Map(),
    vars: Object.create(null),
    nowMs: Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now(),
    staleAfterMs: Number.isFinite(Number(staleAfterMs)) && Number(staleAfterMs) > 0
      ? Number(staleAfterMs)
      : DEFAULT_STALE_AFTER_MS,
    hasBad: false,
    hasStale: false,
    badTags: [],
    staleTags: [],
    nodeCount: 0,
  };

  const state = {
    nodeId: asTrimmedString(node?.nodeId ?? node?.id),
    qualityState: 'GOOD',
    qualityDetails: { badTags: ctx.badTags, staleTags: ctx.staleTags },
    activeAlarms: [],
    badges: [],
    partPatches: Object.create(null),
    nodeStyle: {
      color: null,
      emissiveIntensity: 0,
      visible: true,
      alarmBlink: null,
      qualityBadge: null,
      isaProfile: asTrimmedString(isaProfile) || 'isa101_high_perf',
    },
    operatorControls: [],
    variables: Object.create(null),
  };
  const ruleActive = {};

  // 1. Evaluate declarative tag bindings
  if (Array.isArray(bindings)) {
    for (const binding of bindings) {
      evaluateBinding(binding, state, ctx, palette);
    }
  }

  // 2. Evaluate Scratch-style logic rules in deterministic sortOrder
  const orderedRules = (Array.isArray(logicRules) ? logicRules : [])
    .filter((r) => r && r.enabled !== false)
    .slice()
    .sort((a, b) => (Number(a.sortOrder ?? a.sort_order ?? 0) - Number(b.sortOrder ?? b.sort_order ?? 0)));

  for (let rIdx = 0; rIdx < orderedRules.length; rIdx++) {
    const rawRule = orderedRules[rIdx];
    const body = isPlainObject(rawRule.rule) ? { ...rawRule.rule, ...rawRule } : rawRule;
    const ruleId = asTrimmedString(body.ruleId ?? body.rule_id ?? body.id) || `rule_${rIdx}`;
    let isActive = false;

    // 2a. Evaluate rule local/derived variables
    if (Array.isArray(body.variables)) {
      for (const v of body.variables) {
        if (!v || !v.name || !v.expr) continue;
        ctx.nodeCount = 0;
        const val = evaluateAst(v.expr, ctx, 1);
        ctx.vars[v.name] = val;
        state.variables[v.name] = val;
      }
    }

    // 2b. Evaluate ordered if / else if / else branches with strict 3-valued industrial safety!
    const branches = Array.isArray(body.branches)
      ? body.branches
      : (body.when !== undefined && body.when !== null
        ? [
          { else: false, when: body.when, actions: Array.isArray(body.actions) ? body.actions : [] },
          ...(Array.isArray(body.elseActions) && body.elseActions.length > 0
            ? [{ else: true, when: null, actions: body.elseActions }]
            : []),
        ]
        : []);

    if (branches.length > 0) {
      let sawUnknownCondition = false;
      for (let bIdx = 0; bIdx < branches.length; bIdx++) {
        const br = branches[bIdx];
        if (!br) continue;
        const isElse = br.else === true || br.when === null || br.when === undefined;

        if (isElse) {
          // CRITICAL INDUSTRIAL SAFETY: if any preceding condition evaluated to UNKNOWN,
          // NEVER falsely fall through into an `else` branch!
          if (!sawUnknownCondition && Array.isArray(br.actions)) {
            for (const act of br.actions) {
              applyAction(act, state, ctx, palette, `${ruleId}:else`);
            }
          }
          break;
        }

        // Optional hysteresis deadband check on primary numeric threshold branch
        ctx.nodeCount = 0;
        let condResult = evaluateAst(br.when, ctx, 1);
        let tri = toTriBool(condResult);

        if (
          bIdx === 0 &&
          tri !== UNKNOWN &&
          isPlainObject(body.hysteresis) &&
          prevState &&
          prevState.ruleActive?.[ruleId] === true &&
          tri === false
        ) {
          const deadband = asFiniteNumber(body.hysteresis.deadband);
          const hystTag = asTrimmedString(body.hysteresis.tagKey);
          const lowTh = asFiniteNumber(body.hysteresis.lowThreshold);
          if (hystTag && (lowTh !== null || (deadband !== null && br.when?.kind === 'binary'))) {
            const entry = lookupLiveEntry(ctx.liveMap, hystTag);
            if (isLiveValueUsable(entry, ctx.nowMs, ctx.staleAfterMs)) {
              const curNum = toNumericOrUnknown(entry.value);
              if (curNum !== UNKNOWN) {
                if (lowTh !== null && curNum >= lowTh) {
                  tri = true;
                } else if (deadband !== null && br.when?.kind === 'binary') {
                  ctx.nodeCount = 0;
                  const rhs = toNumericOrUnknown(evaluateAst(br.when.right, ctx, 1));
                  if (rhs !== UNKNOWN) {
                    if ((br.when.op === '>' || br.when.op === '>=') && curNum >= rhs - deadband) {
                      tri = true;
                    } else if ((br.when.op === '<' || br.when.op === '<=') && curNum <= rhs + deadband) {
                      tri = true;
                    }
                  }
                }
              }
            }
          }
        }

        if (tri === UNKNOWN) {
          sawUnknownCondition = true;
          // Continue checking subsequent `else if` branches ONLY if they might be true?
          // Wait: in strict if/else-if, once an earlier branch condition is UNKNOWN we cannot know
          // whether later else-if/else branches would have been reached, so halt cleanly!
          break;
        }
        if (tri === true) {
          if (bIdx === 0 || !isPlainObject(body.hysteresis)) {
            isActive = true;
          }
          if (Array.isArray(br.actions)) {
            for (const act of br.actions) {
              applyAction(act, state, ctx, palette, `${ruleId}:b${bIdx}`);
            }
          }
          break;
        }
      }
    }

    // 2c. Evaluate unconditional rule actions (when no `when` shorthand consumed them)
    if ((body.when === undefined || body.when === null) && Array.isArray(body.actions)) {
      if (branches.length === 0 && body.actions.length > 0) {
        isActive = true;
      }
      for (const act of body.actions) {
        applyAction(act, state, ctx, palette, ruleId);
      }
    }

    ruleActive[ruleId] = isActive;
  }

  // 3. Finalize strict qualityState propagation (BAD > STALE > GOOD)
  const hasBadQuality = Boolean(ctx.hasBad || ctx.badTags.length > 0);
  const hasStaleQuality = Boolean(ctx.hasStale || ctx.staleTags.length > 0);
  if (hasBadQuality) {
    state.qualityState = 'BAD';
    state.nodeStyle.qualityBadge = 'BAD';
  } else if (hasStaleQuality) {
    state.qualityState = 'STALE';
    state.nodeStyle.qualityBadge = 'STALE';
  } else {
    state.qualityState = 'GOOD';
    state.nodeStyle.qualityBadge = null;
  }

  // 4. Deduplicate & prioritize badges for canvas display (pinned first, capped at MAX_CANVAS_BADGES)
  const boundTagKeys = new Set();
  if (Array.isArray(bindings)) {
    for (const binding of bindings) {
      const tk = asTrimmedString(binding?.tagKey ?? binding?.tag_key);
      if (tk) boundTagKeys.add(tk);
    }
  }
  for (const rawRule of orderedRules) {
    const ruleTags = extractRuleTagKeys(rawRule);
    for (const tk of ruleTags) {
      if (tk) boundTagKeys.add(tk);
    }
  }
  const totalBoundTagCount = boundTagKeys.size;

  const dedupedBadges = [];
  const badgeIndexById = new Map();
  for (const rawBadge of state.badges) {
    if (!rawBadge || typeof rawBadge !== 'object') continue;
    const badge = {
      ...rawBadge,
      pinToCanvas: Boolean(rawBadge.pinToCanvas === true),
      deviceId: asTrimmedString(rawBadge.deviceId),
    };
    const dedupeKey = asTrimmedString(badge.id);
    if (dedupeKey && badgeIndexById.has(dedupeKey)) {
      dedupedBadges[badgeIndexById.get(dedupeKey)] = badge;
    } else {
      if (dedupeKey) badgeIndexById.set(dedupeKey, dedupedBadges.length);
      dedupedBadges.push(badge);
    }
  }

  const pinnedBadges = [];
  const unpinnedBadges = [];
  for (const badge of dedupedBadges) {
    if (badge.pinToCanvas === true) {
      pinnedBadges.push(badge);
    } else {
      unpinnedBadges.push(badge);
    }
  }
  const allBadges = [...pinnedBadges, ...unpinnedBadges];
  const canvasBadges = allBadges.slice(0, MAX_CANVAS_BADGES);
  const overflowBadgeCount = Math.max(0, allBadges.length - canvasBadges.length);
  const hiddenTagCount = Math.max(
    overflowBadgeCount,
    Math.max(0, totalBoundTagCount - canvasBadges.length)
  );

  // Convert null-prototype maps to plain objects for clean JSON serialization
  const plainParts = {};
  for (const [k, v] of Object.entries(state.partPatches)) {
    plainParts[k] = v;
  }
  const plainVars = {};
  for (const [k, v] of Object.entries(state.variables)) {
    plainVars[k] = v;
  }

  return {
    nodeId: state.nodeId,
    qualityState: state.qualityState,
    qualityDetails: state.qualityDetails,
    activeAlarms: state.activeAlarms,
    badges: canvasBadges,
    canvasBadges,
    allBadges,
    overflowBadgeCount,
    hiddenTagCount,
    totalBoundTagCount,
    partPatches: plainParts,
    nodeStyle: state.nodeStyle,
    operatorControls: state.operatorControls,
    variables: plainVars,
    ruleActive,
  };
}
