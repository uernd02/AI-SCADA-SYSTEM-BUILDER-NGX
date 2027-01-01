// Right Dock: Siemens WinCC Faceplate-Style Inspector, Tag Binding Studio & Scratch-MIT Visual Logic Builder
// Handles Scene Settings (ISA-101, Layers, Validation, Revisions/Rollback), Edge Properties,
// Node Properties (with 2D<->3D Sync + 3D Rotation X/Y/Z deg), Tag Bindings,
// Scratch-MIT Style Visual Logic Builder (shared across 2D & 3D), and Two-Phase SBO Operator Faceplate.

import {
  evaluateAst,
  toTriBool,
  UNKNOWN,
  validateLogicRule,
} from '../domain/behaviorEngine.js';
import { formatTelemetryValue, isTagTruthy } from './livePatcher.js';
import {
  escHtml,
  getNodeDeviceIds,
  pos2dTo3dPosition,
  pos3dTo2dOrigin,
  sync2dTo3d,
  sync3dTo2d,
} from './store.js';

const BEHAVIOR_OPTIONS = [
  { id: 'value_badge', label: 'Live Value Badge' },
  { id: 'color_state', label: 'Color State (Run/Stop)' },
  { id: 'alarm_blink', label: 'Alarm Blink Indicator' },
  { id: 'liquid_fill', label: 'Liquid Fill %' },
  { id: 'rotate_rpm', label: 'Rotate RPM (Rotor/Fan)' },
  { id: 'rotate_angle', label: 'Rotate Angle (Valve/Needle)' },
  { id: 'translate', label: 'Translate (Actuator Stem)' },
  { id: 'scale', label: 'Scale Part' },
  { id: 'flow_animate', label: 'Flow Animate' },
  { id: 'visibility_toggle', label: 'Visibility Toggle' },
  { id: 'write_command', label: 'Control Write Command' },
];

const EDGE_MEDIUMS = ['fluid', 'power', 'steam', 'air', 'gas', 'signal'];

// Scratch-MIT Color-Coded Logic Categories
const SCRATCH_CATEGORIES = [
  { id: 'motion', label: 'Motion', color: '#4C97FF' },
  { id: 'looks', label: 'Looks', color: '#9966FF' },
  { id: 'events', label: 'Events', color: '#FFBF00' },
  { id: 'control', label: 'Control', color: '#FFAB19' },
  { id: 'operators', label: 'Operators', color: '#59C059' },
  { id: 'variables', label: 'Variables', color: '#FF8C1A' },
];

const SCRATCH_CAT_MAP = Object.fromEntries(SCRATCH_CATEGORIES.map((c) => [c.id, c]));

const LOGIC_TRIGGERS = [
  { id: 'on_tag_change', label: 'When Tag Changes (on_tag_change)' },
  { id: 'on_alarm_trigger', label: 'When Alarm Triggers (on_alarm_trigger)' },
  { id: 'on_click', label: 'When Operator Clicks (on_click)' },
  { id: 'on_hover', label: 'When Hovering (on_hover)' },
];

const LOGIC_OPERATORS = [
  { id: 'truthy', label: 'is TRUE / ON (truthy)' },
  { id: '>', label: '> (greater than)' },
  { id: '>=', label: '>= (at least)' },
  { id: '<', label: '< (less than)' },
  { id: '<=', label: '<= (at most)' },
  { id: '==', label: '== (equals)' },
  { id: '!=', label: '!= (not equals)' },
  { id: 'between', label: 'between (min .. max)' },
  { id: 'always', label: 'Always (Unconditional / Continuous)' },
];

const LOGIC_ACTION_TYPES = [
  { id: 'color_state', label: 'Color State (Looks)', cat: 'looks' },
  { id: 'alarm_blink', label: 'Alarm Blink (Looks)', cat: 'looks' },
  { id: 'liquid_fill', label: 'Liquid Fill % (Looks)', cat: 'looks' },
  { id: 'rotate_rpm', label: 'Rotate RPM (Motion)', cat: 'motion' },
  { id: 'rotate_angle', label: 'Rotate Angle deg (Motion)', cat: 'motion' },
  { id: 'translate', label: 'Translate Offset (Motion)', cat: 'motion' },
  { id: 'scale', label: 'Scale Part (Motion)', cat: 'motion' },
  { id: 'flow_animate', label: 'Flow Animate (Motion)', cat: 'motion' },
  { id: 'visibility_toggle', label: 'Visibility Toggle (Looks)', cat: 'looks' },
  { id: 'value_badge', label: 'Value Badge (Looks)', cat: 'looks' },
  { id: 'operator_control', label: 'Operator Control (Control · SBO)', cat: 'control' },
];

function radToDeg(rad) {
  const n = Number(rad) || 0;
  return Math.round(((n * 180) / Math.PI) * 10) / 10;
}

function degToRad(deg) {
  const n = Number(deg) || 0;
  return Math.round(((n * Math.PI) / 180) * 10000) / 10000;
}

function isMappingWritable(m) {
  if (!m) return false;
  if (m.writeEnabled === true) return true;
  const acc = String(m.access || '').toLowerCase();
  return acc === 'write' || acc === 'read-write' || acc === 'rw';
}

function isBooleanTag(mapping, binding) {
  const dt = String(
    binding?.writeGuard?.valueType ||
    binding?.config?.valueType ||
    mapping?.dataType ||
    mapping?.type ||
    ''
  ).toLowerCase();
  return ['bool', 'boolean', 'bit', 'coil', 'discrete', 'digital'].includes(dt);
}

function getNodeRulesSafe(store, nodeId) {
  if (typeof store.getNodeLogicRules === 'function') {
    return store.getNodeLogicRules(nodeId) || [];
  }
  return (store.state.scene?.logicRules || []).filter((r) => r.nodeId === nodeId);
}

function parseLiteralInput(raw) {
  const s = String(raw ?? '').trim();
  if (s === 'true') return true;
  if (s === 'false') return false;
  const n = Number(s);
  if (s !== '' && Number.isFinite(n)) return n;
  return s;
}

function buildScaledTagAst(tagKey, gain, offset) {
  const tagNode = { kind: 'tag', tagKey };
  const g = Number(gain);
  const o = Number(offset);
  const useGain = Number.isFinite(g) && g !== 1;
  const useOffset = Number.isFinite(o) && o !== 0;
  let expr = tagNode;
  if (useGain) {
    expr = { kind: 'binary', op: '*', left: expr, right: { kind: 'const', value: g } };
  }
  if (useOffset) {
    expr = { kind: 'binary', op: '+', left: expr, right: { kind: 'const', value: o } };
  }
  return expr;
}

function buildSingleConditionAst({ tagKey, op, value, min, max, gain = 1, offset = 0 }) {
  if (!tagKey || op === 'always') return null;
  const lhs = buildScaledTagAst(tagKey, gain, offset);
  if (op === 'truthy') {
    return lhs;
  }
  if (op === 'between') {
    return {
      kind: 'between',
      value: lhs,
      min: { kind: 'const', value: Number(min) || 0 },
      max: { kind: 'const', value: Number(max) || 100 },
      inclusive: true,
    };
  }
  return {
    kind: 'binary',
    op,
    left: lhs,
    right: { kind: 'const', value: parseLiteralInput(value) },
  };
}

function extractTagAndScaleFromAst(ast) {
  if (!ast || typeof ast !== 'object') return { tagKey: '', gain: 1, offset: 0 };
  if (ast.kind === 'tag') return { tagKey: ast.tagKey || '', gain: 1, offset: 0 };
  if (ast.kind === 'binary' && ast.op === '+' && ast.right?.kind === 'const') {
    const inner = extractTagAndScaleFromAst(ast.left);
    return { tagKey: inner.tagKey, gain: inner.gain, offset: Number(ast.right.value) || 0 };
  }
  if (ast.kind === 'binary' && ast.op === '*' && ast.right?.kind === 'const' && ast.left?.kind === 'tag') {
    return { tagKey: ast.left.tagKey || '', gain: Number(ast.right.value) || 1, offset: 0 };
  }
  return { tagKey: '', gain: 1, offset: 0 };
}

function decomposeConditionAst(ast) {
  const empty = {
    tagKey: '',
    op: 'always',
    value: '0',
    min: '0',
    max: '100',
    gain: '1',
    offset: '0',
    compoundOp: 'none',
    tagKey2: '',
    op2: 'truthy',
    value2: '0',
  };
  if (!ast || typeof ast !== 'object') return empty;

  const parseOne = (node) => {
    if (!node || typeof node !== 'object') return { tagKey: '', op: 'always', value: '0', min: '0', max: '100', gain: 1, offset: 0 };
    if (node.kind === 'between') {
      const ts = extractTagAndScaleFromAst(node.value);
      return {
        tagKey: ts.tagKey,
        op: 'between',
        value: '0',
        min: String(node.min?.value ?? 0),
        max: String(node.max?.value ?? 100),
        gain: ts.gain,
        offset: ts.offset,
      };
    }
    if (node.kind === 'binary' && ['>', '>=', '<', '<=', '==', '!='].includes(node.op)) {
      const ts = extractTagAndScaleFromAst(node.left);
      return {
        tagKey: ts.tagKey,
        op: node.op,
        value: String(node.right?.value ?? 0),
        min: '0',
        max: '100',
        gain: ts.gain,
        offset: ts.offset,
      };
    }
    const ts = extractTagAndScaleFromAst(node);
    if (ts.tagKey) {
      return { tagKey: ts.tagKey, op: 'truthy', value: '1', min: '0', max: '100', gain: ts.gain, offset: ts.offset };
    }
    return { tagKey: '', op: 'always', value: '0', min: '0', max: '100', gain: 1, offset: 0 };
  };

  if (ast.kind === 'binary' && (ast.op === 'and' || ast.op === 'or')) {
    const p1 = parseOne(ast.left);
    const p2 = parseOne(ast.right);
    return {
      tagKey: p1.tagKey,
      op: p1.op,
      value: p1.value,
      min: p1.min,
      max: p1.max,
      gain: String(p1.gain),
      offset: String(p1.offset),
      compoundOp: ast.op,
      tagKey2: p2.tagKey,
      op2: p2.op === 'always' ? 'truthy' : p2.op,
      value2: p2.value,
    };
  }

  const p1 = parseOne(ast);
  return {
    ...empty,
    tagKey: p1.tagKey,
    op: p1.op,
    value: p1.value,
    min: p1.min,
    max: p1.max,
    gain: String(p1.gain),
    offset: String(p1.offset),
  };
}

function evaluateRuleLiveStatus(rule, liveValues) {
  const body = rule?.rule && typeof rule.rule === 'object' ? { ...rule.rule, ...rule } : rule;
  if (!body || body.enabled === false) {
    return { label: 'DISABLED', cls: 'DISCONNECTED' };
  }
  const primaryBranch = Array.isArray(body.branches) && body.branches.length > 0
    ? body.branches.find((b) => b && !b.else && b.when)
    : null;
  const whenAst = primaryBranch?.when || body.when || null;
  if (!whenAst) {
    return { label: 'ALWAYS', cls: 'GOOD' };
  }
  const ctx = {
    liveMap: liveValues,
    vars: Object.create(null),
    nowMs: Date.now(),
    hasBad: false,
    hasStale: false,
    badTags: [],
    staleTags: [],
    nodeCount: 0,
  };
  const raw = evaluateAst(whenAst, ctx, 1);
  const tri = toTriBool(raw);
  if (tri === UNKNOWN) {
    const q = ctx.hasBad ? 'BAD' : ctx.hasStale ? 'STALE' : 'BAD/STALE';
    return { label: `UNKNOWN · ${q}`, cls: ctx.hasBad ? 'BAD' : 'UNCERTAIN' };
  }
  return tri === true
    ? { label: 'TRUE', cls: 'GOOD' }
    : { label: 'FALSE', cls: 'DISCONNECTED' };
}

function summarizeRuleHuman(rule) {
  const body = rule?.rule && typeof rule.rule === 'object' ? { ...rule.rule, ...rule } : rule;
  const branch = Array.isArray(body?.branches) && body.branches.length > 0 ? body.branches[0] : null;
  const elseBranch = Array.isArray(body?.branches) ? body.branches.find((b) => b?.else) : null;
  const thenAct = branch?.actions?.[0] || body?.actions?.[0];
  const elseAct = elseBranch?.actions?.[0];

  let condTxt = 'ALWAYS';
  if (branch?.when || body?.when) {
    const dec = decomposeConditionAst(branch?.when || body?.when);
    if (dec.tagKey) {
      condTxt = dec.op === 'truthy'
        ? `${dec.tagKey} is ON`
        : dec.op === 'between'
          ? `${dec.tagKey} in [${dec.min}..${dec.max}]`
          : `${dec.tagKey} ${dec.op} ${dec.value}`;
      if (dec.compoundOp !== 'none' && dec.tagKey2) {
        condTxt += ` ${dec.compoundOp.toUpperCase()} ${dec.tagKey2} ${dec.op2 === 'truthy' ? 'ON' : `${dec.op2} ${dec.value2}`}`;
      }
    }
  }
  const actTxt = thenAct
    ? `${thenAct.type}${thenAct.partKey ? `(${thenAct.partKey})` : ''}`
    : 'no-op';
  const elseTxt = elseAct ? ` · ELSE ${elseAct.type}` : '';
  return `IF ${condTxt} → ${actTxt}${elseTxt}`;
}

function createDefaultRuleDraft(node, comp, bindings, allTags) {
  const firstTag = bindings[0]?.tagKey || allTags[0]?.tag || '';
  const firstPart = comp?.parts?.[0]?.partKey || '';
  return {
    ruleId: null,
    name: '',
    category: 'looks',
    triggerEvent: 'on_tag_change',
    enabled: true,
    tagKey: firstTag,
    op: 'truthy',
    value: '80',
    min: '20',
    max: '80',
    gain: '1',
    offset: '0',
    compoundOp: 'none',
    tagKey2: '',
    op2: 'truthy',
    value2: '0',
    actionType: 'color_state',
    partKey: firstPart,
    // Action params
    color: '#22C55E',
    fallbackColor: '#64748B',
    emissiveIntensity: '0.35',
    severity: 'critical',
    rateHz: '2',
    message: 'Process Alarm Active',
    orientation: 'vertical',
    inMin: '0',
    inMax: '100',
    axis: 'auto',
    rpm: '120',
    maxRpm: '1800',
    reverse: false,
    minDeg: '0',
    maxDeg: '90',
    minOffset: '0',
    maxOffset: '0.5',
    minScale: '0.75',
    maxScale: '1.25',
    flowSpeed: '1',
    visible: true,
    badgeLabel: '',
    badgeUnit: '',
    badgeDecimals: '1',
    controlAction: 'toggle',
    controlLabel: 'Toggle Equipment',
    controlTargetValue: 'true',
    controlConfirmRequired: true,
    // Else action
    elseMode: 'none',
    elseColor: '#64748B',
    elseAngle: '0',
  };
}

function ruleToDraft(rule, node, comp, bindings, allTags) {
  const base = createDefaultRuleDraft(node, comp, bindings, allTags);
  const body = rule?.rule && typeof rule.rule === 'object' ? { ...rule.rule, ...rule } : rule;
  if (!body) return base;

  const firstBranch = Array.isArray(body.branches) && body.branches.length > 0 && !body.branches[0]?.else
    ? body.branches[0]
    : null;
  const elseBranch = Array.isArray(body.branches)
    ? body.branches.find((b) => b && b.else)
    : null;
  const whenAst = firstBranch?.when || body.when || null;
  const cond = decomposeConditionAst(whenAst);
  const act = firstBranch?.actions?.[0] || body.actions?.[0] || {};
  const elseAct = elseBranch?.actions?.[0] || null;

  const draft = {
    ...base,
    ruleId: body.ruleId || rule.ruleId || null,
    name: body.name || '',
    category: body.category || 'looks',
    triggerEvent: body.triggerEvent || body.trigger || 'on_tag_change',
    enabled: body.enabled !== false,
    tagKey: cond.tagKey || act.tagKey || base.tagKey,
    op: whenAst ? cond.op : 'always',
    value: cond.value,
    min: cond.min,
    max: cond.max,
    gain: cond.gain,
    offset: cond.offset,
    compoundOp: cond.compoundOp,
    tagKey2: cond.tagKey2,
    op2: cond.op2,
    value2: cond.value2,
    actionType: act.type || 'color_state',
    partKey: act.partKey || '',
    color: act.color || act.activeColor || base.color,
    fallbackColor: act.fallbackColor || act.inactiveColor || base.fallbackColor,
    emissiveIntensity: String(act.emissiveIntensity ?? 0.35),
    severity: act.severity || 'critical',
    rateHz: String(act.rateHz ?? 2),
    message: act.message || base.message,
    orientation: act.orientation || 'vertical',
    inMin: String(act.min ?? 0),
    inMax: String(act.max ?? 100),
    axis: act.axis || (act.type === 'rotate_rpm' ? 'auto' : 'x'),
    rpm: String(act.rpm ?? 120),
    maxRpm: String(act.maxRpm ?? 1800),
    reverse: Boolean(act.reverse),
    minDeg: String(act.minDeg ?? 0),
    maxDeg: String(act.maxDeg ?? 90),
    minOffset: String(act.minOffset ?? 0),
    maxOffset: String(act.maxOffset ?? 0.5),
    minScale: String(act.minScale ?? 0.75),
    maxScale: String(act.maxScale ?? 1.25),
    flowSpeed: String(act.speed ?? 1),
    visible: act.visible !== false,
    badgeLabel: act.label || '',
    badgeUnit: act.unit || '',
    badgeDecimals: act.decimals !== null && act.decimals !== undefined ? String(act.decimals) : '1',
    controlAction: act.controlAction || 'toggle',
    controlLabel: act.label || base.controlLabel,
    controlTargetValue: act.targetValue !== undefined ? String(act.targetValue) : 'true',
    controlConfirmRequired: act.confirmRequired !== false,
  };

  if (elseAct) {
    if (elseAct.type === 'color_state') {
      draft.elseMode = 'color_state';
      draft.elseColor = elseAct.color || elseAct.inactiveColor || '#64748B';
    } else if (elseAct.type === 'alarm_blink' && elseAct.active === false) {
      draft.elseMode = 'alarm_clear';
      draft.elseColor = elseAct.fallbackColor || '#64748B';
    } else if (elseAct.type === 'rotate_rpm') {
      draft.elseMode = 'rotate_stop';
    } else if (elseAct.type === 'rotate_angle') {
      draft.elseMode = 'rotate_angle';
      draft.elseAngle = String(elseAct.angleDeg ?? elseAct.minDeg ?? 0);
    } else if (elseAct.type === 'visibility_toggle') {
      draft.elseMode = elseAct.visible === false ? 'visibility_hide' : 'visibility_show';
    } else if (elseAct.type === 'flow_animate') {
      draft.elseMode = 'flow_stop';
    }
  }
  return draft;
}

function buildRulePayloadFromDraft(draft, nodeId) {
  const scaledExpr = draft.tagKey ? buildScaledTagAst(draft.tagKey, draft.gain, draft.offset) : null;
  let whenAst = buildSingleConditionAst({
    tagKey: draft.tagKey,
    op: draft.op,
    value: draft.value,
    min: draft.min,
    max: draft.max,
    gain: draft.gain,
    offset: draft.offset,
  });
  if (whenAst && draft.compoundOp !== 'none' && draft.tagKey2) {
    const secondAst = buildSingleConditionAst({
      tagKey: draft.tagKey2,
      op: draft.op2,
      value: draft.value2,
    });
    if (secondAst) {
      whenAst = { kind: 'binary', op: draft.compoundOp, left: whenAst, right: secondAst };
    }
  }

  const actType = draft.actionType;
  const thenAction = { type: actType, partKey: draft.partKey || '' };
  if (draft.tagKey) thenAction.tagKey = draft.tagKey;

  if (actType === 'color_state') {
    thenAction.color = draft.color || '#22C55E';
    thenAction.activeColor = draft.color || '#22C55E';
    thenAction.inactiveColor = draft.fallbackColor || '#64748B';
    thenAction.emissiveIntensity = Number(draft.emissiveIntensity) || 0.35;
    if (whenAst) delete thenAction.tagKey; // Pure conditional color apply when branch matches
  } else if (actType === 'alarm_blink') {
    thenAction.active = true;
    thenAction.color = draft.color || '#EF4444';
    thenAction.fallbackColor = draft.fallbackColor || '#64748B';
    thenAction.severity = draft.severity || 'critical';
    thenAction.rateHz = Number(draft.rateHz) || 2;
    thenAction.message = draft.message || 'Alarm Active';
  } else if (actType === 'liquid_fill') {
    thenAction.orientation = draft.orientation || 'vertical';
    thenAction.min = Number(draft.inMin) || 0;
    thenAction.max = Number(draft.inMax) || 100;
    thenAction.color = draft.color || '#22C3E6';
    if (scaledExpr) thenAction.valueExpr = scaledExpr;
  } else if (actType === 'rotate_rpm') {
    thenAction.axis = draft.axis || 'auto';
    thenAction.rpm = Number(draft.rpm) || 120;
    thenAction.maxRpm = Number(draft.maxRpm) || 1800;
    thenAction.reverse = Boolean(draft.reverse);
    if (whenAst) delete thenAction.tagKey;
    else if (scaledExpr) thenAction.valueExpr = scaledExpr;
  } else if (actType === 'rotate_angle') {
    thenAction.axis = ['x', 'y', 'z'].includes(draft.axis) ? draft.axis : 'z';
    thenAction.minDeg = Number(draft.minDeg) || 0;
    thenAction.maxDeg = Number(draft.maxDeg) || 90;
    thenAction.min = Number(draft.inMin) || 0;
    thenAction.max = Number(draft.inMax) || 100;
    if (whenAst) {
      thenAction.angleDeg = Number(draft.maxDeg) || 90;
      delete thenAction.tagKey;
    } else if (scaledExpr) {
      thenAction.valueExpr = scaledExpr;
    }
  } else if (actType === 'translate') {
    thenAction.axis = ['x', 'y', 'z'].includes(draft.axis) ? draft.axis : 'y';
    thenAction.minOffset = Number(draft.minOffset) || 0;
    thenAction.maxOffset = Number(draft.maxOffset) || 0.5;
    thenAction.min = Number(draft.inMin) || 0;
    thenAction.max = Number(draft.inMax) || 100;
    if (whenAst) {
      thenAction.offset = Number(draft.maxOffset) || 0.5;
      delete thenAction.tagKey;
    } else if (scaledExpr) {
      thenAction.valueExpr = scaledExpr;
    }
  } else if (actType === 'scale') {
    thenAction.axis = draft.axis || 'all';
    thenAction.minScale = Number(draft.minScale) || 0.75;
    thenAction.maxScale = Number(draft.maxScale) || 1.25;
    thenAction.min = Number(draft.inMin) || 0;
    thenAction.max = Number(draft.inMax) || 100;
    if (whenAst) {
      thenAction.factor = Number(draft.maxScale) || 1.25;
      delete thenAction.tagKey;
    } else if (scaledExpr) {
      thenAction.valueExpr = scaledExpr;
    }
  } else if (actType === 'flow_animate') {
    thenAction.active = true;
    thenAction.speed = Number(draft.flowSpeed) || 1;
    thenAction.reverse = Boolean(draft.reverse);
    if (whenAst) delete thenAction.tagKey;
  } else if (actType === 'visibility_toggle') {
    thenAction.visible = Boolean(draft.visible);
    if (whenAst) delete thenAction.tagKey;
  } else if (actType === 'value_badge') {
    thenAction.label = draft.badgeLabel || draft.tagKey || 'Value';
    thenAction.unit = draft.badgeUnit || '';
    if (draft.badgeDecimals !== '') thenAction.decimals = Number(draft.badgeDecimals);
    if (draft.color) thenAction.color = draft.color;
    if (scaledExpr) thenAction.valueExpr = scaledExpr;
  } else if (actType === 'operator_control') {
    thenAction.controlAction = draft.controlAction || 'toggle';
    thenAction.label = draft.controlLabel || 'Control';
    thenAction.targetValue = parseLiteralInput(draft.controlTargetValue);
    if (draft.inMin !== '') thenAction.min = Number(draft.inMin);
    if (draft.inMax !== '') thenAction.max = Number(draft.inMax);
    thenAction.unit = draft.badgeUnit || '';
    thenAction.confirmRequired = Boolean(draft.controlConfirmRequired);
  }

  // Optional Else Action
  const elseActions = [];
  if (whenAst && draft.elseMode && draft.elseMode !== 'none') {
    const pk = draft.partKey || '';
    if (draft.elseMode === 'color_state') {
      elseActions.push({ type: 'color_state', partKey: pk, color: draft.elseColor || '#64748B', emissiveIntensity: 0 });
    } else if (draft.elseMode === 'alarm_clear') {
      elseActions.push({ type: 'alarm_blink', partKey: pk, active: false, fallbackColor: draft.elseColor || '#64748B' });
    } else if (draft.elseMode === 'rotate_stop') {
      elseActions.push({ type: 'rotate_rpm', partKey: pk, axis: draft.axis || 'x', rpm: 0 });
    } else if (draft.elseMode === 'rotate_angle') {
      elseActions.push({ type: 'rotate_angle', partKey: pk, axis: draft.axis || 'z', angleDeg: Number(draft.elseAngle) || 0 });
    } else if (draft.elseMode === 'visibility_hide') {
      elseActions.push({ type: 'visibility_toggle', partKey: pk, visible: false });
    } else if (draft.elseMode === 'visibility_show') {
      elseActions.push({ type: 'visibility_toggle', partKey: pk, visible: true });
    } else if (draft.elseMode === 'flow_stop') {
      elseActions.push({ type: 'flow_animate', partKey: pk, active: false, speed: 0 });
    }
  }

  const ruleName = (draft.name || '').trim() || `${actType.replace(/_/g, ' ')} rule`;
  const payload = {
    ...(draft.ruleId ? { ruleId: draft.ruleId } : {}),
    nodeId,
    name: ruleName,
    category: draft.category || 'looks',
    triggerEvent: draft.triggerEvent || 'on_tag_change',
    enabled: draft.enabled !== false,
    sortOrder: 0,
  };

  if (whenAst) {
    payload.branches = [
      { else: false, when: whenAst, actions: [thenAction] },
      ...(elseActions.length > 0 ? [{ else: true, when: null, actions: elseActions }] : []),
    ];
    payload.actions = [];
  } else {
    payload.branches = [];
    payload.actions = [thenAction];
  }
  return payload;
}

function findMatchingPartKey(comp, keywords) {
  const parts = comp?.parts || [];
  for (const kw of keywords) {
    const hit = parts.find((p) =>
      `${p.partKey || ''} ${p.label || ''} ${p.svgElementId || ''} ${p.targetNode || ''}`
        .toLowerCase()
        .includes(kw)
    );
    if (hit) return hit.partKey;
  }
  return parts[0]?.partKey || '';
}

function findMatchingTag(bindings, allTags, keywords, { writableOnly = false } = {}) {
  const pool = [
    ...bindings.map((b) => ({ tag: b.tagKey, writable: b.behaviorType === 'write_command' || b.writeGuard?.enabled })),
    ...allTags.map((t) => ({ tag: t.tag, writable: isMappingWritable(t), dataType: t.dataType || t.type || '' })),
  ].filter((x) => x.tag && (!writableOnly || x.writable));

  for (const kw of keywords) {
    const hit = pool.find((t) => String(t.tag).toLowerCase().includes(kw));
    if (hit) return hit.tag;
  }
  return pool[0]?.tag || '';
}

export function createInspectorPanel(
  container,
  store,
  api,
  actions,
  { toast, isOperatorOnly = false, isStandaloneRuntime = false, onOpenFloatingFaceplate = null, onConfigureFaceplate = null } = {}
) {
  let disposed = false;
  let tagSearchFilter = '';
  let showAllProjectTags = false;
  let pendingBindingPrefill = null; // { nodeId, tagKey, behaviorType, roleKey }
  let logicTagFilter = '';
  let logicCategoryFilter = 'all';
  let logicDraft = null; // current visual rule editor form state for selected node
  let logicDraftNodeId = null;
  let cachedCatalogOverview = null;
  let activeQuickDeviceModalEl = null;
  let quickDeviceCleanup = null;
  let activeAddCatalogTagsModalEl = null;

  // Two-Phase Server-Authoritative SBO state & live expiry countdown timer
  let pendingSbo = null; // { nodeId, bindingId, tagKey, value, sboToken, expiresAt, ttlMs }
  let sboTimer = null;

  function closeQuickDeviceModal() {
    if (typeof quickDeviceCleanup === 'function') {
      quickDeviceCleanup();
      quickDeviceCleanup = null;
    }
    if (activeQuickDeviceModalEl) {
      activeQuickDeviceModalEl.remove();
      activeQuickDeviceModalEl = null;
    }
  }

  function closeAddCatalogTagsModal() {
    if (activeAddCatalogTagsModalEl) {
      activeAddCatalogTagsModalEl.remove();
      activeAddCatalogTagsModalEl = null;
    }
  }

  function getDeviceKey(d) {
    return String(d?.id || d?.deviceId || d?.name || '').trim();
  }

  function findDeviceById(devId) {
    const key = String(devId ?? '').trim();
    if (!key) return null;
    const devices = store.state.projectDevices || [];
    return devices.find((d) => String(d?.id || '') === key || String(d?.deviceId || '') === key || String(d?.name || '') === key) || null;
  }

  function resolveTagDevice(tagMapping) {
    if (!tagMapping) return null;
    if (tagMapping.deviceId) {
      const byId = findDeviceById(tagMapping.deviceId);
      if (byId) return byId;
    }
    if (tagMapping.deviceName) {
      const needle = String(tagMapping.deviceName).trim().toLowerCase();
      return (store.state.projectDevices || []).find((d) => String(d?.name || '').trim().toLowerCase() === needle) || null;
    }
    return null;
  }

  function doesTagBelongToDevices(tagMapping, assignedIds, assignedDevices) {
    if (!tagMapping) return false;
    const tagDevId = String(tagMapping.deviceId || '').trim();
    if (tagDevId && assignedIds.includes(tagDevId)) return true;
    const tagDevName = String(tagMapping.deviceName || '').trim().toLowerCase();
    if (tagDevName) {
      return assignedDevices.some((d) => d && String(d.name || '').trim().toLowerCase() === tagDevName);
    }
    return false;
  }

  function formatTagOptionLabel(t) {
    const dev = resolveTagDevice(t);
    const devName = dev?.name || t.deviceName || t.deviceId || '';
    const proto = t.protocol || dev?.protocol || '';
    const rw = isMappingWritable(t) ? ' [R/W]' : ' [R]';
    const unit = t.unit ? ` · ${t.unit}` : '';
    const prefix = devName ? `[${devName}] ` : '';
    const protoPart = proto ? ` (${proto})` : '';
    return `${prefix}${t.tag}${protoPart}${rw}${unit}`;
  }

  function normalizeCatalogEntries(overview) {
    const raw = Array.isArray(overview?.entries) ? overview.entries : [];
    return raw
      .map((e) => {
        const adapterId = String(e?.adapterId || '').trim();
        const protocolLabel = String(e?.protocolName || e?.protocol || e?.protocolCode || adapterId || 'Modbus TCP').trim();
        const protocol = adapterId || String(e?.protocolCode || '').trim().toLowerCase().replace(/_/g, '-') || protocolLabel;
        return {
          profileId: String(e?.profileId ?? e?.id ?? '').trim(),
          modelId: e?.modelId ?? null,
          type: String(e?.typeName || e?.type || e?.deviceType || 'Other').trim(),
          brand: String(e?.brandName || e?.brand || 'Generic').trim(),
          model: String(e?.modelName || e?.model || e?.name || 'Standard').trim(),
          adapterId,
          protocolLabel,
          protocol,
          protocolId: e?.protocolId ?? null,
          interface: String(e?.interfaceName || e?.interface || '').trim(),
        };
      })
      .filter((e) => e.profileId);
  }

  function openQuickAddDeviceModal(node) {
    closeQuickDeviceModal();
    if (!node?.nodeId) return;

    let entries = cachedCatalogOverview ? normalizeCatalogEntries(cachedCatalogOverview) : [];
    let selectedType = '';
    let selectedBrand = '';
    let selectedModel = '';
    let selectedProfileId = '';
    let points = [];
    let selectedPointIds = new Set();
    let tagSummary = null;
    let loadingCatalog = !cachedCatalogOverview;
    let catalogError = '';
    let loadingPoints = false;
    let pointsError = '';
    let saving = false;
    let nameDebounceTimer = null;
    let pointsReqSeq = 0;

    const backdrop = document.createElement('div');
    backdrop.className = 'ds-modal-backdrop';
    backdrop.innerHTML = `
      <div class="ds-modal ds-quick-device-modal" role="dialog" aria-modal="true" aria-label="Quick Add Device from Catalog">
        <div class="ds-modal-head">
          <div class="ds-modal-title">
            <span class="ds-badge b2d">CATALOG DEVICE</span>
            <span>Quick Add Device &amp; Attach to ${escHtml(node.label || node.nodeId)}</span>
          </div>
          <button type="button" class="ds-btn xs" id="dsQadCloseBtn">Close</button>
        </div>
        <div class="ds-modal-body">
          <div id="dsQadErrorSlot"></div>

          <div class="ds-field">
            <label class="ds-label">Device Instance Name *</label>
            <input type="text" class="ds-input sm" id="dsQadName" placeholder="e.g. VFD-01, PLC-01, PUMP-CTRL-01" />
          </div>

          <div class="ds-grid-2">
            <div class="ds-field">
              <label class="ds-label">Device Type *</label>
              <select class="ds-select sm" id="dsQadType"></select>
            </div>
            <div class="ds-field">
              <label class="ds-label">Brand *</label>
              <select class="ds-select sm" id="dsQadBrand"></select>
            </div>
            <div class="ds-field">
              <label class="ds-label">Model *</label>
              <select class="ds-select sm" id="dsQadModel"></select>
            </div>
            <div class="ds-field">
              <label class="ds-label">Protocol *</label>
              <select class="ds-select sm" id="dsQadProtocol"></select>
            </div>
          </div>

          <details class="ds-qad-conn-details" id="dsQadConnDetails">
            <summary class="ds-qad-conn-summary">
              <span>Connection Setup</span>
              <span class="ds-muted-note">Optional now — can be set later in Communication &amp; Tags</span>
            </summary>
            <div class="ds-qad-conn-body" id="dsQadConnFields"></div>
          </details>

          <div class="ds-qad-points-section">
            <div class="ds-section-title" style="margin-bottom:5px;">
              <span id="dsQadPointsHeading">Catalog Tags to Add</span>
              <div style="display:flex;gap:4px;">
                <button type="button" class="ds-btn xs" id="dsQadSelectAllBtn">Select All</button>
                <button type="button" class="ds-btn xs" id="dsQadClearAllBtn">Clear</button>
              </div>
            </div>
            <div id="dsQadTagSummaryNote" class="ds-muted-note" style="margin-bottom:4px;"></div>
            <div class="ds-qad-points-list" id="dsQadPointsList">
              <div class="ds-muted-note">Select a device profile to load catalog tags…</div>
            </div>
          </div>
        </div>
        <div class="ds-modal-foot">
          <button type="button" class="ds-btn" id="dsQadCancelBtn">Cancel</button>
          <button type="button" class="ds-btn primary" id="dsQadSubmitBtn">Save Device &amp; Attach</button>
        </div>
      </div>
    `;

    const errSlot = backdrop.querySelector('#dsQadErrorSlot');
    const nameInp = backdrop.querySelector('#dsQadName');
    const typeSel = backdrop.querySelector('#dsQadType');
    const brandSel = backdrop.querySelector('#dsQadBrand');
    const modelSel = backdrop.querySelector('#dsQadModel');
    const protoSel = backdrop.querySelector('#dsQadProtocol');
    const connFieldsEl = backdrop.querySelector('#dsQadConnFields');
    const pointsHeadingEl = backdrop.querySelector('#dsQadPointsHeading');
    const tagSummaryEl = backdrop.querySelector('#dsQadTagSummaryNote');
    const pointsListEl = backdrop.querySelector('#dsQadPointsList');
    const selectAllBtn = backdrop.querySelector('#dsQadSelectAllBtn');
    const clearAllBtn = backdrop.querySelector('#dsQadClearAllBtn');
    const submitBtn = backdrop.querySelector('#dsQadSubmitBtn');

    function setModalError(msg) {
      errSlot.innerHTML = msg ? `<div class="ds-inline-error">${escHtml(msg)}</div>` : '';
    }

    function getSelectedEntry() {
      return entries.find((e) => e.profileId === selectedProfileId) || null;
    }

    function renderConnectionFields() {
      const entry = getSelectedEntry();
      const protoLower = `${entry?.protocol || ''} ${entry?.protocolLabel || ''} ${entry?.protocolId || ''} ${entry?.interface || ''}`.toLowerCase();
      const isOpcUa = protoLower.includes('opc');
      const isSerial = protoLower.includes('rtu') || protoLower.includes('serial') || protoLower.includes('rs485') || protoLower.includes('rs232');

      const prevHost = connFieldsEl.querySelector('#dsQadHost')?.value || '';
      const prevPort = connFieldsEl.querySelector('#dsQadPort')?.value || '';
      const prevUnit = connFieldsEl.querySelector('#dsQadUnitId')?.value || '';
      const prevEndpoint = connFieldsEl.querySelector('#dsQadEndpointUrl')?.value || '';
      const prevCom = connFieldsEl.querySelector('#dsQadComPort')?.value || '';
      const prevBaud = connFieldsEl.querySelector('#dsQadBaudRate')?.value || '';

      if (isOpcUa) {
        connFieldsEl.innerHTML = `
          <div class="ds-field">
            <label class="ds-label">OPC UA Endpoint URL (Optional)</label>
            <input type="text" class="ds-input sm" id="dsQadEndpointUrl" value="${escHtml(prevEndpoint)}" placeholder="opc.tcp://192.168.1.10:4840" />
          </div>
        `;
      } else if (isSerial) {
        connFieldsEl.innerHTML = `
          <div class="ds-grid-3">
            <div class="ds-field">
              <label class="ds-label">COM Port</label>
              <input type="text" class="ds-input sm" id="dsQadComPort" value="${escHtml(prevCom)}" placeholder="COM3" />
            </div>
            <div class="ds-field">
              <label class="ds-label">Baud Rate</label>
              <input type="number" class="ds-input sm" id="dsQadBaudRate" value="${escHtml(prevBaud)}" placeholder="9600" />
            </div>
            <div class="ds-field">
              <label class="ds-label">Slave / Unit ID</label>
              <input type="number" class="ds-input sm" id="dsQadUnitId" value="${escHtml(prevUnit)}" placeholder="1" />
            </div>
          </div>
        `;
      } else {
        connFieldsEl.innerHTML = `
          <div class="ds-grid-3">
            <div class="ds-field">
              <label class="ds-label">Host / IP</label>
              <input type="text" class="ds-input sm" id="dsQadHost" value="${escHtml(prevHost)}" placeholder="192.168.1.10" />
            </div>
            <div class="ds-field">
              <label class="ds-label">Port</label>
              <input type="number" class="ds-input sm" id="dsQadPort" value="${escHtml(prevPort)}" placeholder="502" />
            </div>
            <div class="ds-field">
              <label class="ds-label">Slave / Unit ID</label>
              <input type="number" class="ds-input sm" id="dsQadUnitId" value="${escHtml(prevUnit)}" placeholder="1" />
            </div>
          </div>
        `;
      }
    }

    function renderPointsList() {
      if (loadingPoints) {
        pointsHeadingEl.textContent = 'Catalog Tags to Add';
        tagSummaryEl.textContent = '';
        pointsListEl.innerHTML = `<div class="ds-muted-note">Loading catalog tags for selected profile…</div>`;
        return;
      }
      if (pointsError) {
        pointsHeadingEl.textContent = 'Catalog Tags to Add';
        pointsListEl.innerHTML = `<div class="ds-inline-error">${escHtml(pointsError)}</div>`;
        return;
      }
      if (!selectedProfileId) {
        pointsHeadingEl.textContent = 'Catalog Tags to Add';
        pointsListEl.innerHTML = `<div class="ds-muted-note">Select a device profile above to view its catalog tags.</div>`;
        return;
      }

      const selCount = points.filter((p) => selectedPointIds.has(String(p.pointId))).length;
      pointsHeadingEl.textContent = `Catalog Tags to Add (${selCount} / ${points.length} selected)`;

      if (tagSummary && (tagSummary.totalTags !== undefined || tagSummary.tagLimit !== undefined || tagSummary.usedTags !== undefined)) {
        const used = tagSummary.totalTags ?? tagSummary.usedTags ?? 0;
        const limit = tagSummary.tagLimit ?? tagSummary.maxTags ?? tagSummary.limit ?? null;
        tagSummaryEl.textContent = limit
          ? `Project tags: ${used} / ${limit} used (${Math.max(0, Number(limit) - Number(used))} remaining).`
          : `Project tags currently registered: ${used}.`;
      } else {
        tagSummaryEl.textContent = '';
      }

      if (points.length === 0) {
        pointsListEl.innerHTML = `<div class="ds-muted-note">No catalog points found for this profile.</div>`;
        return;
      }

      pointsListEl.innerHTML = points
        .map((p) => {
          const pid = String(p.pointId || p.pointCode || '');
          const checked = selectedPointIds.has(pid);
          const tagDisp = p.tagName || p.defaultTagName || p.pointCode || pid;
          const isWritable = p.writeAllowed === true || p.access === 'write' || p.access === 'read-write';
          const rw = isWritable ? 'R/W' : 'R';
          return `
            <label class="ds-qad-point-row">
              <input type="checkbox" data-qad-pid="${escHtml(pid)}"${checked ? ' checked' : ''} />
              <div class="ds-qad-point-info">
                <div class="ds-qad-point-tag">${escHtml(tagDisp)}</div>
                <div class="ds-qad-point-sub">
                  <span>${escHtml(p.name || p.pointCode || '')}</span>
                  ${p.dataType ? `<span class="ds-badge">${escHtml(p.dataType)}</span>` : ''}
                  ${p.unit ? `<span class="ds-badge">${escHtml(p.unit)}</span>` : ''}
                  <span class="ds-badge ${isWritable ? 'b2d' : ''}">${escHtml(rw)}</span>
                </div>
              </div>
            </label>
          `;
        })
        .join('');
    }

    async function loadPointsForProfile({ preserveSelection = false } = {}) {
      const reqId = ++pointsReqSeq;
      if (!selectedProfileId) {
        points = [];
        selectedPointIds = new Set();
        renderPointsList();
        return;
      }
      loadingPoints = true;
      pointsError = '';
      renderPointsList();
      try {
        const devName = nameInp.value.trim();
        const res = await api.projectComm.getProfilePoints(store.state.projectId, selectedProfileId, devName);
        if (disposed || reqId !== pointsReqSeq || !backdrop.isConnected) return;
        const nextPoints = Array.isArray(res?.points) ? res.points : [];
        points = nextPoints;
        tagSummary = res?.tagSummary || null;
        if (!preserveSelection) {
          selectedPointIds = new Set(
            nextPoints
              .slice(0, nextPoints.length <= 20 ? nextPoints.length : 12)
              .map((p) => String(p.pointId || p.pointCode || ''))
              .filter(Boolean)
          );
        } else {
          const validIds = new Set(nextPoints.map((p) => String(p.pointId || p.pointCode || '')));
          selectedPointIds = new Set([...selectedPointIds].filter((id) => validIds.has(id)));
        }
        loadingPoints = false;
        renderPointsList();
      } catch (err) {
        if (disposed || reqId !== pointsReqSeq || !backdrop.isConnected) return;
        loadingPoints = false;
        pointsError = err.message || 'Failed to load catalog profile points.';
        points = [];
        renderPointsList();
      }
    }

    function syncCascadingDropdowns({ triggerPointsLoad = true } = {}) {
      if (loadingCatalog) {
        typeSel.innerHTML = '<option value="">Loading catalog…</option>';
        brandSel.innerHTML = '<option value="">—</option>';
        modelSel.innerHTML = '<option value="">—</option>';
        protoSel.innerHTML = '<option value="">—</option>';
        return;
      }
      if (catalogError || entries.length === 0) {
        typeSel.innerHTML = `<option value="">${escHtml(catalogError || 'No catalog entries available')}</option>`;
        brandSel.innerHTML = '<option value="">—</option>';
        modelSel.innerHTML = '<option value="">—</option>';
        protoSel.innerHTML = '<option value="">—</option>';
        selectedProfileId = '';
        renderConnectionFields();
        renderPointsList();
        return;
      }

      const types = [...new Set(entries.map((e) => e.type))].sort((a, b) => a.localeCompare(b));
      if (!types.includes(selectedType)) selectedType = types[0] || '';
      typeSel.innerHTML = types
        .map((t) => `<option value="${escHtml(t)}"${t === selectedType ? ' selected' : ''}>${escHtml(t)}</option>`)
        .join('');

      const byType = entries.filter((e) => e.type === selectedType);
      const brands = [...new Set(byType.map((e) => e.brand))].sort((a, b) => a.localeCompare(b));
      if (!brands.includes(selectedBrand)) selectedBrand = brands[0] || '';
      brandSel.innerHTML = brands
        .map((b) => `<option value="${escHtml(b)}"${b === selectedBrand ? ' selected' : ''}>${escHtml(b)}</option>`)
        .join('');

      const byBrand = byType.filter((e) => e.brand === selectedBrand);
      const models = [...new Set(byBrand.map((e) => e.model))].sort((a, b) => a.localeCompare(b));
      if (!models.includes(selectedModel)) selectedModel = models[0] || '';
      modelSel.innerHTML = models
        .map((m) => `<option value="${escHtml(m)}"${m === selectedModel ? ' selected' : ''}>${escHtml(m)}</option>`)
        .join('');

      const byModel = byBrand.filter((e) => e.model === selectedModel);
      const prevProfileId = selectedProfileId;
      if (!byModel.some((e) => e.profileId === selectedProfileId)) {
        selectedProfileId = byModel[0]?.profileId || '';
      }
      protoSel.innerHTML = byModel
        .map((e) => {
          const lbl = `${e.protocolLabel}${e.interface ? ` (${e.interface})` : ''}`;
          return `<option value="${escHtml(e.profileId)}"${e.profileId === selectedProfileId ? ' selected' : ''}>${escHtml(lbl)}</option>`;
        })
        .join('');

      renderConnectionFields();
      if (triggerPointsLoad && selectedProfileId !== prevProfileId) {
        loadPointsForProfile({ preserveSelection: false });
      }
    }

    typeSel.addEventListener('change', () => {
      selectedType = typeSel.value;
      selectedBrand = '';
      selectedModel = '';
      selectedProfileId = '';
      syncCascadingDropdowns({ triggerPointsLoad: true });
    });

    brandSel.addEventListener('change', () => {
      selectedBrand = brandSel.value;
      selectedModel = '';
      selectedProfileId = '';
      syncCascadingDropdowns({ triggerPointsLoad: true });
    });

    modelSel.addEventListener('change', () => {
      selectedModel = modelSel.value;
      selectedProfileId = '';
      syncCascadingDropdowns({ triggerPointsLoad: true });
    });

    protoSel.addEventListener('change', () => {
      selectedProfileId = protoSel.value;
      renderConnectionFields();
      loadPointsForProfile({ preserveSelection: false });
    });

    nameInp.addEventListener('input', () => {
      clearTimeout(nameDebounceTimer);
      nameDebounceTimer = setTimeout(() => {
        if (selectedProfileId && backdrop.isConnected) {
          loadPointsForProfile({ preserveSelection: true });
        }
      }, 350);
    });

    pointsListEl.addEventListener('change', (ev) => {
      const chk = ev.target.closest('input[data-qad-pid]');
      if (!chk) return;
      const pid = chk.dataset.qadPid;
      if (chk.checked) selectedPointIds.add(pid);
      else selectedPointIds.delete(pid);
      const selCount = points.filter((p) => selectedPointIds.has(String(p.pointId || p.pointCode || ''))).length;
      pointsHeadingEl.textContent = `Catalog Tags to Add (${selCount} / ${points.length} selected)`;
    });

    selectAllBtn.addEventListener('click', () => {
      selectedPointIds = new Set(points.map((p) => String(p.pointId || p.pointCode || '')).filter(Boolean));
      renderPointsList();
    });

    clearAllBtn.addEventListener('click', () => {
      selectedPointIds = new Set();
      renderPointsList();
    });

    submitBtn.addEventListener('click', async () => {
      if (saving) return;
      setModalError('');
      const devName = nameInp.value.trim();
      const entry = getSelectedEntry();
      if (!devName) {
        setModalError('Device Instance Name is required (e.g. VFD-01, PLC-01).');
        nameInp.focus();
        return;
      }
      if (!entry) {
        setModalError('Select a valid Device Type, Brand, Model, and Protocol from the catalog.');
        return;
      }

      const host = connFieldsEl.querySelector('#dsQadHost')?.value?.trim() || '';
      const portRaw = connFieldsEl.querySelector('#dsQadPort')?.value?.trim() || '';
      const unitRaw = connFieldsEl.querySelector('#dsQadUnitId')?.value?.trim() || '';
      const endpointUrl = connFieldsEl.querySelector('#dsQadEndpointUrl')?.value?.trim() || '';
      const comPort = connFieldsEl.querySelector('#dsQadComPort')?.value?.trim() || '';
      const baudRaw = connFieldsEl.querySelector('#dsQadBaudRate')?.value?.trim() || '';

      let opcHost = '';
      let opcPort = null;
      let opcDriverConfig = null;
      if (endpointUrl) {
        try {
          const u = new URL(endpointUrl.includes('://') ? endpointUrl : 'opc.tcp://' + endpointUrl);
          if (!u.hostname) {
            throw new Error('Missing host');
          }
          opcHost = u.hostname;
          opcPort = Number(u.port) || 4840;
          if (u.pathname && u.pathname !== '/') {
            opcDriverConfig = { endpointPath: u.pathname };
          }
        } catch {
          setModalError('Invalid OPC UA Endpoint URL. Expected format like opc.tcp://192.168.1.10:4840/path');
          connFieldsEl.querySelector('#dsQadEndpointUrl')?.focus();
          return;
        }
      }

      const effectiveHost = opcHost || host;
      const effectivePort = opcPort !== null
        ? opcPort
        : (portRaw !== '' && Number.isFinite(Number(portRaw)) ? Number(portRaw) : null);

      const devicePayload = {
        name: devName,
        type: entry.type,
        deviceType: entry.type,
        brand: entry.brand,
        model: entry.model,
        modelId: entry.modelId,
        protocol: entry.protocol,
        profileId: entry.profileId,
        ...(effectiveHost ? { host: effectiveHost } : {}),
        ...(effectivePort !== null ? { port: effectivePort } : {}),
        ...(unitRaw !== '' && Number.isFinite(Number(unitRaw)) ? { unitId: Number(unitRaw) } : {}),
        ...(opcDriverConfig ? { driverConfig: opcDriverConfig } : {}),
        ...(comPort ? { serialPath: comPort } : {}),
        ...(baudRaw !== '' && Number.isFinite(Number(baudRaw)) ? { baudRate: Number(baudRaw) } : {}),
      };

      const selectedPoints = points
        .filter((p) => selectedPointIds.has(String(p.pointId || p.pointCode || '')))
        .map((p) => ({
          pointId: p.pointId,
        }));

      saving = true;
      submitBtn.disabled = true;
      submitBtn.textContent = 'Saving…';

      try {
        await actions.quickAddDeviceAndAttach(node.nodeId, {
          device: devicePayload,
          selectedPoints,
          replaceDeviceMappings: false,
        });
        closeQuickDeviceModal();
      } catch (err) {
        saving = false;
        submitBtn.disabled = false;
        submitBtn.textContent = 'Save Device & Attach';
        const prefix = err?.code === 'TAG_LIMIT_EXCEEDED' ? 'Tag Limit Exceeded: ' : '';
        setModalError(`${prefix}${err?.message || 'Failed to save device.'}`);
      }
    });

    quickDeviceCleanup = () => clearTimeout(nameDebounceTimer);
    const closeAll = () => {
      closeQuickDeviceModal();
    };
    backdrop.querySelector('#dsQadCloseBtn').addEventListener('click', closeAll);
    backdrop.querySelector('#dsQadCancelBtn').addEventListener('click', closeAll);
    backdrop.addEventListener('click', (ev) => {
      if (ev.target === backdrop) closeAll();
    });

    document.body.appendChild(backdrop);
    activeQuickDeviceModalEl = backdrop;
    nameInp.focus();

    if (!cachedCatalogOverview) {
      syncCascadingDropdowns({ triggerPointsLoad: false });
      api.catalog.getOverview()
        .then((overview) => {
          if (disposed || !backdrop.isConnected) return;
          cachedCatalogOverview = overview;
          entries = normalizeCatalogEntries(overview);
          loadingCatalog = false;
          syncCascadingDropdowns({ triggerPointsLoad: true });
        })
        .catch((err) => {
          if (disposed || !backdrop.isConnected) return;
          loadingCatalog = false;
          catalogError = err.message || 'Failed to load device catalog.';
          setModalError(catalogError);
          syncCascadingDropdowns({ triggerPointsLoad: false });
        });
    } else {
      syncCascadingDropdowns({ triggerPointsLoad: true });
    }
  }

  function openAddCatalogTagsModal(catalogDevices) {
    closeAddCatalogTagsModal();
    if (!Array.isArray(catalogDevices) || catalogDevices.length === 0) return;

    let selectedDev = catalogDevices[0];
    let points = [];
    let selectedPointIds = new Set();
    let loading = false;
    let loadError = '';
    let saving = false;
    let reqSeq = 0;

    const backdrop = document.createElement('div');
    backdrop.className = 'ds-modal-backdrop';
    backdrop.innerHTML = `
      <div class="ds-modal ds-quick-device-modal" role="dialog" aria-modal="true" aria-label="Add More Tags from Catalog">
        <div class="ds-modal-head">
          <div class="ds-modal-title">
            <span class="ds-badge b2d">CATALOG TAGS</span>
            <span>Add More Tags from Device Catalog</span>
          </div>
          <button type="button" class="ds-btn xs" id="dsActCloseBtn">Close</button>
        </div>
        <div class="ds-modal-body">
          <div id="dsActErrorSlot"></div>
          ${
            catalogDevices.length > 1
              ? `
                <div class="ds-field">
                  <label class="ds-label">Assigned Catalog Device</label>
                  <select class="ds-select sm" id="dsActDevSel">
                    ${catalogDevices
                      .map((d) => `<option value="${escHtml(getDeviceKey(d))}">${escHtml(d.name || getDeviceKey(d))} (${escHtml([d.brand, d.model, d.protocol].filter(Boolean).join(' · '))})</option>`)
                      .join('')}
                  </select>
                </div>
              `
              : `<div class="ds-muted-note">Device: <strong>${escHtml(selectedDev.name || getDeviceKey(selectedDev))}</strong> · ${escHtml([selectedDev.brand, selectedDev.model, selectedDev.protocol].filter(Boolean).join(' · '))}</div>`
          }
          <div class="ds-qad-points-section">
            <div class="ds-section-title" style="margin-bottom:5px;">
              <span id="dsActHeading">Available Unregistered Catalog Points</span>
              <div style="display:flex;gap:4px;">
                <button type="button" class="ds-btn xs" id="dsActSelectAllBtn">Select All New</button>
                <button type="button" class="ds-btn xs" id="dsActClearAllBtn">Clear</button>
              </div>
            </div>
            <div class="ds-qad-points-list" id="dsActPointsList">
              <div class="ds-muted-note">Loading profile points…</div>
            </div>
          </div>
        </div>
        <div class="ds-modal-foot">
          <button type="button" class="ds-btn" id="dsActCancelBtn">Cancel</button>
          <button type="button" class="ds-btn primary" id="dsActSubmitBtn">Add Selected Tags</button>
        </div>
      </div>
    `;

    const errSlot = backdrop.querySelector('#dsActErrorSlot');
    const devSel = backdrop.querySelector('#dsActDevSel');
    const headingEl = backdrop.querySelector('#dsActHeading');
    const listEl = backdrop.querySelector('#dsActPointsList');
    const submitBtn = backdrop.querySelector('#dsActSubmitBtn');

    function isPointAlreadyRegistered(p) {
      if (p?.alreadySaved === true) return true;
      const existingTags = store.state.projectTags || [];
      const devIdKey = getDeviceKey(selectedDev);
      const pid = String(p.pointId || '').trim();
      const tName = String(p.tagName || p.defaultTagName || '').trim().toLowerCase();
      return existingTags.some((m) => {
        const sameDev = String(m.deviceId || '') === devIdKey ||
          (m.deviceName && selectedDev.name && String(m.deviceName).toLowerCase() === String(selectedDev.name).toLowerCase());
        const mPid = m.catalogPointId ?? m.profilePointId ?? m.pointId;
        if (pid && mPid !== undefined && mPid !== null && String(mPid) === pid && sameDev) return true;
        if (tName && String(m.tag || '').trim().toLowerCase() === tName) return true;
        return false;
      });
    }

    function renderPoints() {
      if (loading) {
        listEl.innerHTML = `<div class="ds-muted-note">Loading catalog profile points…</div>`;
        return;
      }
      if (loadError) {
        listEl.innerHTML = `<div class="ds-inline-error">${escHtml(loadError)}</div>`;
        return;
      }
      const available = points.filter((p) => !isPointAlreadyRegistered(p));
      const selCount = available.filter((p) => selectedPointIds.has(String(p.pointId))).length;
      headingEl.textContent = `Catalog Points (${selCount} new selected · ${available.length} unregistered)`;

      if (points.length === 0) {
        listEl.innerHTML = `<div class="ds-muted-note">No catalog points found for this device profile.</div>`;
        return;
      }
      if (available.length === 0) {
        listEl.innerHTML = `<div class="ds-muted-note">All ${points.length} catalog points for this device are already registered in the project.</div>`;
        return;
      }

      listEl.innerHTML = points
        .map((p) => {
          const pid = String(p.pointId || '');
          const already = isPointAlreadyRegistered(p);
          const checked = !already && selectedPointIds.has(pid);
          const tagDisp = p.tagName || p.defaultTagName || p.pointCode || pid;
          const isWritable = p.writeAllowed === true || p.access === 'write' || p.access === 'read-write';
          return `
            <label class="ds-qad-point-row${already ? ' is-existing' : ''}">
              <input type="checkbox" data-act-pid="${escHtml(pid)}"${checked ? ' checked' : ''}${already ? ' disabled' : ''} />
              <div class="ds-qad-point-info">
                <div class="ds-qad-point-tag">
                  ${escHtml(tagDisp)}
                  ${already ? '<span class="ds-badge" style="margin-left:5px;">ALREADY ADDED</span>' : ''}
                </div>
                <div class="ds-qad-point-sub">
                  <span>${escHtml(p.name || p.pointCode || '')}</span>
                  ${p.dataType ? `<span class="ds-badge">${escHtml(p.dataType)}</span>` : ''}
                  ${p.unit ? `<span class="ds-badge">${escHtml(p.unit)}</span>` : ''}
                  <span class="ds-badge ${isWritable ? 'b2d' : ''}">${isWritable ? 'R/W' : 'R'}</span>
                </div>
              </div>
            </label>
          `;
        })
        .join('');
    }

    async function loadPoints() {
      const seq = ++reqSeq;
      loading = true;
      loadError = '';
      renderPoints();
      try {
        const res = await api.projectComm.getProfilePoints(
          store.state.projectId,
          selectedDev.profileId,
          selectedDev.name || '',
          selectedDev.id || selectedDev.deviceId || ''
        );
        if (disposed || seq !== reqSeq || !backdrop.isConnected) return;
        points = Array.isArray(res?.points) ? res.points : [];
        selectedPointIds = new Set();
        loading = false;
        renderPoints();
      } catch (err) {
        if (disposed || seq !== reqSeq || !backdrop.isConnected) return;
        loading = false;
        loadError = err.message || 'Failed to load profile points.';
        points = [];
        renderPoints();
      }
    }

    devSel?.addEventListener('change', () => {
      const hit = catalogDevices.find((d) => getDeviceKey(d) === devSel.value);
      if (hit) {
        selectedDev = hit;
        errSlot.innerHTML = '';
        loadPoints();
      }
    });

    listEl.addEventListener('change', (ev) => {
      const chk = ev.target.closest('input[data-act-pid]');
      if (!chk || chk.disabled) return;
      const pid = chk.dataset.actPid;
      if (chk.checked) selectedPointIds.add(pid);
      else selectedPointIds.delete(pid);
      const available = points.filter((p) => !isPointAlreadyRegistered(p));
      const selCount = available.filter((p) => selectedPointIds.has(String(p.pointId))).length;
      headingEl.textContent = `Catalog Points (${selCount} new selected · ${available.length} unregistered)`;
    });

    backdrop.querySelector('#dsActSelectAllBtn')?.addEventListener('click', () => {
      selectedPointIds = new Set(
        points.filter((p) => !isPointAlreadyRegistered(p)).map((p) => String(p.pointId)).filter(Boolean)
      );
      renderPoints();
    });

    backdrop.querySelector('#dsActClearAllBtn')?.addEventListener('click', () => {
      selectedPointIds = new Set();
      renderPoints();
    });

    submitBtn.addEventListener('click', async () => {
      if (saving) return;
      errSlot.innerHTML = '';
      const selectedPoints = points
        .filter((p) => !isPointAlreadyRegistered(p) && selectedPointIds.has(String(p.pointId)))
        .map((p) => ({
          pointId: p.pointId,
        }));
      if (selectedPoints.length === 0) {
        errSlot.innerHTML = `<div class="ds-inline-error">Select at least one unregistered catalog tag to add.</div>`;
        return;
      }

      saving = true;
      submitBtn.disabled = true;
      submitBtn.textContent = 'Adding…';
      try {
        await actions.addCatalogTagsToDevice({
          device: {
            id: selectedDev.id || selectedDev.deviceId,
            name: selectedDev.name,
            type: selectedDev.type,
            brand: selectedDev.brand,
            model: selectedDev.model,
            protocol: selectedDev.protocol,
            profileId: selectedDev.profileId,
          },
          selectedPoints,
          replaceDeviceMappings: false,
        });
        closeAddCatalogTagsModal();
      } catch (err) {
        saving = false;
        submitBtn.disabled = false;
        submitBtn.textContent = 'Add Selected Tags';
        const prefix = err?.code === 'TAG_LIMIT_EXCEEDED' ? 'Tag Limit Exceeded: ' : '';
        errSlot.innerHTML = `<div class="ds-inline-error">${escHtml(`${prefix}${err?.message || 'Failed to add tags.'}`)}</div>`;
      }
    });

    backdrop.querySelector('#dsActCloseBtn').addEventListener('click', closeAddCatalogTagsModal);
    backdrop.querySelector('#dsActCancelBtn').addEventListener('click', closeAddCatalogTagsModal);
    backdrop.addEventListener('click', (ev) => {
      if (ev.target === backdrop) closeAddCatalogTagsModal();
    });

    document.body.appendChild(backdrop);
    activeAddCatalogTagsModalEl = backdrop;
    loadPoints();
  }

  function clearSboState() {
    pendingSbo = null;
    if (sboTimer) {
      clearInterval(sboTimer);
      sboTimer = null;
    }
  }

  function resolveSelectWriteFn() {
    return (
      api?.designStudio?.selectProtectedWrite ||
      api?.selectProtectedWrite ||
      api?.designStudio?.selectWrite ||
      null
    );
  }

  function resolveExecuteWriteFn() {
    return (
      api?.designStudio?.executeProtectedWrite ||
      api?.executeProtectedWrite ||
      api?.designStudio?.executeWrite ||
      null
    );
  }

  container.innerHTML = `
    <div class="ds-dock-head">
      <span class="ds-dock-title" id="dsInspHeaderTitle">Scene Inspector</span>
      <span class="ds-badge" id="dsInspHeaderBadge">SCENE</span>
    </div>
    <div class="ds-tabs" id="dsInspTabs" style="display:none;">
      <button type="button" class="ds-tab" data-tab="properties">Properties</button>
      <button type="button" class="ds-tab" data-tab="bindings">Bindings</button>
      <button type="button" class="ds-tab" data-tab="logic">Logic</button>
      <button type="button" class="ds-tab" data-tab="faceplate">Faceplate</button>
    </div>
    <div class="ds-dock-scroll" id="dsInspBody"></div>
  `;

  const headerTitle = container.querySelector('#dsInspHeaderTitle');
  const headerBadge = container.querySelector('#dsInspHeaderBadge');
  const tabsEl = container.querySelector('#dsInspTabs');
  const bodyEl = container.querySelector('#dsInspBody');

  function render() {
    if (disposed) return;
    const scene = store.state.scene;
    if (!scene) {
      tabsEl.style.display = 'none';
      headerTitle.textContent = 'Inspector';
      headerBadge.textContent = 'IDLE';
      bodyEl.innerHTML = `<div class="ds-muted-note">No active scene loaded.</div>`;
      return;
    }

    const selNode = store.state.selectedNodeId ? store.getNode(store.state.selectedNodeId) : null;
    const selEdge = !selNode && store.state.selectedEdgeId ? store.getEdge(store.state.selectedEdgeId) : null;

    if (selNode) {
      tabsEl.style.display = 'flex';
      const comp = store.getComponent(selNode.componentId);
      headerTitle.textContent = selNode.label || comp?.name || selNode.nodeId;
      headerBadge.textContent = (comp?.isaRole || 'NODE').toUpperCase();
      tabsEl.querySelectorAll('.ds-tab').forEach((t) => {
        t.classList.toggle('active', t.dataset.tab === store.state.inspectorTab);
      });

      if (store.state.inspectorTab === 'bindings') {
        renderNodeBindings(selNode, comp);
      } else if (store.state.inspectorTab === 'logic') {
        renderNodeLogic(selNode, comp);
      } else if (store.state.inspectorTab === 'faceplate') {
        renderNodeFaceplate(selNode, comp);
      } else {
        renderNodeProperties(selNode, comp);
      }
      return;
    }

    tabsEl.style.display = 'none';
    if (selEdge) {
      headerTitle.textContent = 'Connection / Pipe';
      headerBadge.textContent = (selEdge.medium || 'FLUID').toUpperCase();
      renderEdgeInspector(selEdge);
      return;
    }

    headerTitle.textContent = 'Scene Settings';
    headerBadge.textContent = `REV #${scene.activeRevision || 1}`;
    renderSceneInspector(scene);
  }

  // ==================== 1. SCENE SETTINGS ====================
  function renderSceneInspector(scene) {
    const isLive = store.state.studioMode === 'live';
    const layers = scene.layers || [];
    const revisions = store.state.revisions || [];
    const valRep = store.state.validationReport;

    bodyEl.innerHTML = `
      <div class="ds-section">
        <div class="ds-section-title"><span>ISA-101 Scene Profile</span></div>
        <div class="ds-field">
          <label class="ds-label">Scene Name</label>
          <input type="text" class="ds-input sm" id="dsScName" value="${escHtml(scene.name || '')}" ${isLive ? 'disabled' : ''} />
        </div>
        <div class="ds-field">
          <label class="ds-label">Display Profile</label>
          <select class="ds-select sm" id="dsScProfile" ${isLive ? 'disabled' : ''}>
            <option value="isa101_high_perf"${scene.isaProfile !== 'industrial_color' ? ' selected' : ''}>ISA-101 High Performance (Grayscale)</option>
            <option value="industrial_color"${scene.isaProfile === 'industrial_color' ? ' selected' : ''}>Industrial Color</option>
          </select>
        </div>
        <button type="button" class="ds-btn sm primary" id="dsScSaveMetaBtn" ${isLive ? 'disabled' : ''}>Update Scene Settings</button>
      </div>

      <div class="ds-section">
        <div class="ds-section-title">
          <span>ISA-95 Floors / Layers (${layers.length})</span>
        </div>
        <div id="dsLayersList">
          ${layers
            .map(
              (l) => `
              <div class="ds-row-item">
                <div>
                  <strong>${escHtml(l.name)}</strong>
                  <span class="ds-muted-note"> · ${escHtml(Number(l.elevationM || 0).toFixed(1))}m</span>
                </div>
                <div style="display:flex;gap:4px;">
                  <button type="button" class="ds-btn xs${l.visible !== false ? ' ok' : ''}" data-layer-vis="${escHtml(l.id)}" ${isLive ? 'disabled' : ''}>${l.visible !== false ? 'Vis' : 'Hid'}</button>
                  ${layers.length > 1 ? `<button type="button" class="ds-btn xs danger" data-layer-del="${escHtml(l.id)}" ${isLive ? 'disabled' : ''}>×</button>` : ''}
                </div>
              </div>
            `
            )
            .join('')}
        </div>
        ${!isLive ? `
        <div class="ds-grid-2" style="margin-top:6px;">
          <input type="text" class="ds-input sm" id="dsNewLayerName" placeholder="e.g. Mezzanine" />
          <input type="number" step="0.5" class="ds-input sm" id="dsNewLayerElev" value="4.5" placeholder="Elev (m)" />
        </div>
        <button type="button" class="ds-btn sm" id="dsAddLayerBtn" style="margin-top:6px;width:100%;">+ Add Floor Layer</button>
        ` : ''}
      </div>

      ${!isOperatorOnly || valRep ? `
      <div class="ds-section">
        <div class="ds-section-title">
          <span>Scene Validation</span>
          ${isOperatorOnly ? '' : '<button type="button" class="ds-btn xs" id="dsRunValBtn">Validate</button>'}
        </div>
        ${
          !valRep
            ? `<div class="ds-muted-note">Click <strong>Validate</strong> to check dangling tags, orphan edges, and component contracts.</div>`
            : `
            <div style="margin-bottom:6px;display:flex;gap:6px;align-items:center;">
              <span class="ds-chip ${valRep.valid ? 'ok' : 'crit'}">${valRep.valid ? 'VALID' : 'ERRORS FOUND'}</span>
              <span class="ds-muted-note">${escHtml((valRep.errors || []).length)} err · ${escHtml((valRep.warnings || []).length)} warn</span>
            </div>
            ${(valRep.errors || []).map((e) => `<div class="ds-row-item error">${escHtml(e.message || e)}</div>`).join('')}
            ${(valRep.warnings || []).map((w) => `<div class="ds-row-item warn">${escHtml(w.message || w)}</div>`).join('')}
          `
        }
      </div>
      ` : ''}

      <div class="ds-section">
        <div class="ds-section-title">
          <span>Revision History (${revisions.length})</span>
          <button type="button" class="ds-btn xs primary" id="dsSaveRevSideBtn" ${isLive ? 'disabled' : ''}>Save Rev</button>
        </div>
        ${
          revisions.length === 0
            ? `<div class="ds-muted-note">No saved revisions yet.</div>`
            : revisions
                .slice(0, 12)
                .map(
                  (r) => `
                  <div class="ds-row-item">
                    <div style="min-width:0;">
                      <div><strong>Rev #${escHtml(r.revisionNumber)}</strong> · <span class="ds-muted-note">${escHtml(r.author || 'engineer')}</span></div>
                      <div class="ds-muted-note" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(r.comment || 'Snapshot')}</div>
                    </div>
                    <button type="button" class="ds-btn xs warn" data-rollback-rev="${escHtml(r.revisionNumber)}" ${isLive ? 'disabled' : ''}>Rollback</button>
                  </div>
                `
                )
                .join('')
        }
      </div>
    `;

    bodyEl.querySelector('#dsScSaveMetaBtn')?.addEventListener('click', () => {
      const name = bodyEl.querySelector('#dsScName').value.trim();
      const isaProfile = bodyEl.querySelector('#dsScProfile').value;
      actions.updateSceneMeta({ name: name || scene.name, isaProfile });
    });

    bodyEl.querySelector('#dsAddLayerBtn')?.addEventListener('click', () => {
      const name = bodyEl.querySelector('#dsNewLayerName').value.trim();
      const elev = Number(bodyEl.querySelector('#dsNewLayerElev').value) || 0;
      if (!name) return toast?.('Enter a floor/layer name.');
      const layerKey = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || `floor-${layers.length}`;
      actions.upsertLayer({ layerKey, name, elevationM: elev, visible: true, sortOrder: layers.length });
    });

    bodyEl.querySelectorAll('[data-layer-vis]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const layer = layers.find((l) => l.id === btn.dataset.layerVis);
        if (!layer) return;
        actions.upsertLayer({ ...layer, visible: layer.visible === false });
      });
    });

    bodyEl.querySelectorAll('[data-layer-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        actions.deleteLayer(btn.dataset.layerDel);
      });
    });

    if (!isOperatorOnly) {
      bodyEl.querySelector('#dsRunValBtn')?.addEventListener('click', () => actions.validateScene());
    }
    bodyEl.querySelector('#dsSaveRevSideBtn')?.addEventListener('click', () => actions.saveRevision());
    bodyEl.querySelectorAll('[data-rollback-rev]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const revNum = Number(btn.dataset.rollbackRev);
        if (window.confirm(`Rollback entire scene to Revision #${revNum}?`)) {
          actions.rollbackRevision(revNum);
        }
      });
    });
  }

  // ==================== 2. EDGE INSPECTOR ====================
  function renderEdgeInspector(edge) {
    const isLive = store.state.studioMode === 'live';
    const fromNode = store.getNode(edge.fromNodeId);
    const toNode = store.getNode(edge.toNodeId);
    const tags = store.state.projectTags || [];

    bodyEl.innerHTML = `
      <div class="ds-section">
        <div class="ds-section-title"><span>Pipe / Cable Connection</span></div>
        <div class="ds-muted-note" style="margin-bottom:8px;">
          <strong>${escHtml(fromNode?.label || edge.fromNodeId)}</strong> (<code>${escHtml(edge.fromPortKey)}</code>)
          → <strong>${escHtml(toNode?.label || edge.toNodeId)}</strong> (<code>${escHtml(edge.toPortKey)}</code>)
        </div>
        <div class="ds-field">
          <label class="ds-label">Medium / Line Class</label>
          <select class="ds-select sm" id="dsEdgeMedium" ${isLive ? 'disabled' : ''}>
            ${EDGE_MEDIUMS.map((m) => `<option value="${escHtml(m)}"${edge.medium === m ? ' selected' : ''}>${escHtml(m.toUpperCase())}</option>`).join('')}
          </select>
        </div>
        <div class="ds-field">
          <label class="ds-label">Flow Animation Tag (Optional)</label>
          <select class="ds-select sm" id="dsEdgeFlowTag" ${isLive ? 'disabled' : ''}>
            <option value="">(None)</option>
            ${tags.map((t) => `<option value="${escHtml(t.tag)}"${edge.flowTagKey === t.tag ? ' selected' : ''}>${escHtml(t.tag)} ${t.unit ? `(${escHtml(t.unit)})` : ''}</option>`).join('')}
          </select>
        </div>
        <div style="display:flex;gap:6px;margin-top:8px;">
          <button type="button" class="ds-btn sm primary" id="dsEdgeSaveBtn" style="flex:1;" ${isLive ? 'disabled' : ''}>Save Edge</button>
          <button type="button" class="ds-btn sm danger" id="dsEdgeDelBtn" ${isLive ? 'disabled' : ''}>Delete</button>
        </div>
      </div>
    `;

    bodyEl.querySelector('#dsEdgeSaveBtn')?.addEventListener('click', () => {
      const medium = bodyEl.querySelector('#dsEdgeMedium').value;
      const flowTagKey = bodyEl.querySelector('#dsEdgeFlowTag').value || null;
      actions.updateEdge(edge.edgeId, { medium, flowTagKey });
    });

    bodyEl.querySelector('#dsEdgeDelBtn')?.addEventListener('click', () => {
      actions.deleteEdge(edge.edgeId);
    });
  }

  // ==================== 3. NODE PROPERTIES TAB ====================
  function renderNodeProperties(node, comp) {
    const isLive = store.state.studioMode === 'live';
    const layers = store.state.scene?.layers || [];
    const devices = store.state.projectDevices || [];
    const assignedIds = getNodeDeviceIds(node);
    const assignedIdSet = new Set(assignedIds);
    const unassignedDevices = devices.filter((d) => {
      const key = getDeviceKey(d);
      return key && !assignedIdSet.has(key);
    });
    const p2 = node.pos2d || { x: 0, y: 0, width: 120, height: 90, rotation: 0 };
    const t3 = node.transform3d || { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };
    const rxDeg = radToDeg(t3.rotation?.[0]);
    const ryDeg = radToDeg(t3.rotation?.[1]);
    const rzDeg = radToDeg(t3.rotation?.[2]);
    const autoSync = store.state.autoSync2d3d !== false;

    bodyEl.innerHTML = `
      <div class="ds-section">
        <div class="ds-section-title">
          <span>Identity &amp; Device Assignment</span>
          <span class="ds-badge">${escHtml(node.nodeId.slice(0, 12))}</span>
        </div>
        <div class="ds-field">
          <label class="ds-label">Equipment Label</label>
          <input type="text" class="ds-input sm" id="dsNdLabel" value="${escHtml(node.label || '')}" ${isLive ? 'disabled' : ''} />
        </div>
        <div class="ds-field">
          <label class="ds-label">ISA-95 Floor / Layer</label>
          <select class="ds-select sm" id="dsNdLayer" ${isLive ? 'disabled' : ''}>
            ${layers.map((l) => `<option value="${escHtml(l.id)}"${node.layerId === l.id ? ' selected' : ''}>${escHtml(l.name)} (${escHtml(Number(l.elevationM || 0).toFixed(1))}m)</option>`).join('')}
          </select>
        </div>

        <div class="ds-field" style="margin-top:6px;">
          <label class="ds-label">
            <span>Assigned Project Devices (${assignedIds.length})</span>
            <span class="ds-muted-note">Multi-Device</span>
          </label>
          <div class="ds-device-chips" id="dsNdDeviceChips">
            ${
              assignedIds.length === 0
                ? `<div class="ds-muted-note">No project devices assigned. Add an existing device or quick-add from Catalog below.</div>`
                : assignedIds
                    .map((devId) => {
                      const dev = findDeviceById(devId);
                      const devName = dev?.name || devId;
                      const devMeta = dev
                        ? [dev.brand, dev.model, dev.protocol].filter(Boolean).join(' / ')
                        : 'Unresolved device reference';
                      const needsConn = Boolean(dev && (dev.needsConnectionSetup || dev.configurationStatus === 'incomplete'));
                      return `
                        <div class="ds-device-chip" data-chip-dev="${escHtml(devId)}">
                          <div class="ds-device-chip-main">
                            <div class="ds-device-chip-top">
                              <span class="ds-device-chip-name" title="${escHtml(devName)}">${escHtml(devName)}</span>
                              ${needsConn ? `<span class="ds-needs-conn-badge" title="Connection parameters not yet configured — complete in Communication &amp; Tags">Needs Connection</span>` : ''}
                            </div>
                            <div class="ds-device-chip-meta" title="${escHtml(devMeta)}">${escHtml(devMeta || 'Project Device')}</div>
                          </div>
                          <button type="button" class="ds-btn xs danger ds-device-chip-rm" data-remove-dev="${escHtml(devId)}" title="Unassign device from component" ${isLive ? 'disabled' : ''}>×</button>
                        </div>
                      `;
                    })
                    .join('')
            }
          </div>
          ${
            !isLive
              ? `
                <div class="ds-device-add-row">
                  <select class="ds-select sm" id="dsNdAddDeviceSel" style="flex:1;">
                    <option value="">${unassignedDevices.length > 0 ? 'Add existing project device…' : '(No more project devices available)'}</option>
                    ${unassignedDevices
                      .map((d) => {
                        const devKey = getDeviceKey(d);
                        const devLabel = `${d.name || devKey}${d.protocol ? ` · ${d.protocol}` : ''}${d.needsConnectionSetup ? ' [Needs Conn]' : ''}`;
                        return `<option value="${escHtml(devKey)}">${escHtml(devLabel)}</option>`;
                      })
                      .join('')}
                  </select>
                  <button type="button" class="ds-btn sm" id="dsNdAddDeviceBtn" ${unassignedDevices.length === 0 ? 'disabled' : ''}>Add</button>
                </div>
                <button type="button" class="ds-btn sm primary" id="dsNdQuickAddDevBtn" style="width:100%;margin-top:5px;">
                  + Quick Add Device (Catalog)
                </button>
              `
              : ''
          }
        </div>

        <div class="ds-field" style="flex-direction:row;align-items:center;justify-content:space-between;margin-top:6px;">
          <label class="ds-label" style="cursor:pointer;">
            <input type="checkbox" id="dsNdLocked"${node.locked ? ' checked' : ''} ${isLive ? 'disabled' : ''} style="margin-right:6px;" />
            Lock Position (Prevent Drag)
          </label>
          <span class="ds-muted-note">${escHtml(comp?.name || node.componentId)}</span>
        </div>
      </div>

      ${!isOperatorOnly ? `
      <div class="ds-section">
        <div class="ds-section-title">
          <span>Live Popup Faceplate</span>
          <span class="ds-badge b2d">${escHtml(String(node.styleOverrides?.faceplateConfig?.profile || 'AUTO').toUpperCase())}</span>
        </div>
        <div class="ds-muted-note" style="margin-bottom:6px;">
          Configure optional device picture, readback KPIs, editable button labels, data types &amp; write values for Live Monitor and <code>.exe</code> Runtime.
        </div>
        <div style="display:flex;gap:6px;">
          <button type="button" class="ds-btn sm primary" id="dsNdConfigFaceplateBtn" style="flex:1;" ${isLive ? 'disabled' : ''}>⚙ Configure Live Popup</button>
          <button type="button" class="ds-btn sm" id="dsNdOpenFaceplateBtn" title="Preview Live Popup now">Live Popup</button>
        </div>
      </div>
      ` : ''}

      <div class="ds-section">
        <div class="ds-section-title">
          <span>2D Canvas Geometry (px)</span>
          <span class="ds-badge ${autoSync ? 'b2d' : ''}">${autoSync ? 'SYNC ON' : 'SYNC OFF'}</span>
        </div>
        <div class="ds-grid-2">
          <div class="ds-field"><label class="ds-label">X</label><input type="number" class="ds-input sm" id="dsNd2X" value="${escHtml(Number(p2.x) || 0)}" ${isLive ? 'disabled' : ''} /></div>
          <div class="ds-field"><label class="ds-label">Y</label><input type="number" class="ds-input sm" id="dsNd2Y" value="${escHtml(Number(p2.y) || 0)}" ${isLive ? 'disabled' : ''} /></div>
          <div class="ds-field"><label class="ds-label">Width</label><input type="number" class="ds-input sm" id="dsNd2W" value="${escHtml(Number(p2.width) || 120)}" ${isLive ? 'disabled' : ''} /></div>
          <div class="ds-field"><label class="ds-label">Height</label><input type="number" class="ds-input sm" id="dsNd2H" value="${escHtml(Number(p2.height) || 90)}" ${isLive ? 'disabled' : ''} /></div>
        </div>
        <div class="ds-field" style="margin-top:6px;">
          <label class="ds-label">2D Rotation (deg)</label>
          <input type="number" step="5" class="ds-input sm" id="dsNd2Rot" value="${escHtml(Number(p2.rotation) || 0)}" ${isLive ? 'disabled' : ''} />
        </div>
      </div>

      <div class="ds-section">
        <div class="ds-section-title"><span>3D Digital Twin Transform (m / deg)</span></div>
        <div class="ds-grid-3">
          <div class="ds-field"><label class="ds-label">Pos X</label><input type="number" step="0.25" class="ds-input sm" id="dsNd3X" value="${escHtml(Number(t3.position?.[0]) || 0)}" ${isLive ? 'disabled' : ''} /></div>
          <div class="ds-field"><label class="ds-label">Pos Y</label><input type="number" step="0.25" class="ds-input sm" id="dsNd3Y" value="${escHtml(Number(t3.position?.[1]) || 0)}" ${isLive ? 'disabled' : ''} /></div>
          <div class="ds-field"><label class="ds-label">Pos Z</label><input type="number" step="0.25" class="ds-input sm" id="dsNd3Z" value="${escHtml(Number(t3.position?.[2]) || 0)}" ${isLive ? 'disabled' : ''} /></div>
        </div>
        <div class="ds-grid-3" style="margin-top:6px;">
          <div class="ds-field"><label class="ds-label">Rot X (deg)</label><input type="number" step="5" class="ds-input sm" id="dsNd3RX" value="${escHtml(rxDeg)}" ${isLive ? 'disabled' : ''} /></div>
          <div class="ds-field"><label class="ds-label">Rot Y (deg)</label><input type="number" step="5" class="ds-input sm" id="dsNd3RY" value="${escHtml(ryDeg)}" ${isLive ? 'disabled' : ''} /></div>
          <div class="ds-field"><label class="ds-label">Rot Z (deg)</label><input type="number" step="5" class="ds-input sm" id="dsNd3RZ" value="${escHtml(rzDeg)}" ${isLive ? 'disabled' : ''} /></div>
        </div>
        <div class="ds-grid-3" style="margin-top:6px;">
          <div class="ds-field"><label class="ds-label">Scale X</label><input type="number" step="0.1" class="ds-input sm" id="dsNd3SX" value="${escHtml(Number(t3.scale?.[0]) || 1)}" ${isLive ? 'disabled' : ''} /></div>
          <div class="ds-field"><label class="ds-label">Scale Y</label><input type="number" step="0.1" class="ds-input sm" id="dsNd3SY" value="${escHtml(Number(t3.scale?.[1]) || 1)}" ${isLive ? 'disabled' : ''} /></div>
          <div class="ds-field"><label class="ds-label">Scale Z</label><input type="number" step="0.1" class="ds-input sm" id="dsNd3SZ" value="${escHtml(Number(t3.scale?.[2]) || 1)}" ${isLive ? 'disabled' : ''} /></div>
        </div>
      </div>

      <div style="display:flex;gap:6px;">
        <button type="button" class="ds-btn sm primary" id="dsNdSaveBtn" style="flex:1;" ${isLive ? 'disabled' : ''}>Apply Properties</button>
        <button type="button" class="ds-btn sm danger" id="dsNdDeleteBtn" ${isLive ? 'disabled' : ''}>Delete Component</button>
      </div>
    `;

    bodyEl.querySelector('#dsNdSaveBtn')?.addEventListener('click', () => {
      const nextLayerId = bodyEl.querySelector('#dsNdLayer').value || null;
      const layer = store.getLayer(nextLayerId);
      const x2 = Number(bodyEl.querySelector('#dsNd2X').value) || 0;
      const y2 = Number(bodyEl.querySelector('#dsNd2Y').value) || 0;
      const w2 = Math.max(20, Number(bodyEl.querySelector('#dsNd2W').value) || 120);
      const h2 = Math.max(20, Number(bodyEl.querySelector('#dsNd2H').value) || 90);
      const r2 = Number(bodyEl.querySelector('#dsNd2Rot').value) || 0;

      const x3 = Number(bodyEl.querySelector('#dsNd3X').value) || 0;
      const y3 = Number(bodyEl.querySelector('#dsNd3Y').value) || 0;
      const z3 = Number(bodyEl.querySelector('#dsNd3Z').value) || 0;
      const nextRxDeg = Number(bodyEl.querySelector('#dsNd3RX').value) || 0;
      const nextRyDeg = Number(bodyEl.querySelector('#dsNd3RY').value) || 0;
      const nextRzDeg = Number(bodyEl.querySelector('#dsNd3RZ').value) || 0;
      const sx = Math.max(0.1, Number(bodyEl.querySelector('#dsNd3SX').value) || 1);
      const sy = Math.max(0.1, Number(bodyEl.querySelector('#dsNd3SY').value) || 1);
      const sz = Math.max(0.1, Number(bodyEl.querySelector('#dsNd3SZ').value) || 1);

      const geom2dChanged =
        x2 !== (Number(p2.x) || 0) ||
        y2 !== (Number(p2.y) || 0) ||
        w2 !== (Number(p2.width) || 120) ||
        h2 !== (Number(p2.height) || 90) ||
        r2 !== (Number(p2.rotation) || 0);
      const geom3dChanged =
        x3 !== (Number(t3.position?.[0]) || 0) ||
        z3 !== (Number(t3.position?.[2]) || 0) ||
        nextRyDeg !== ryDeg ||
        sx !== (Number(t3.scale?.[0]) || 1) ||
        sz !== (Number(t3.scale?.[2]) || 1);

      let finalPos2d = { x: x2, y: y2, width: w2, height: h2, rotation: r2 };
      let finalTransform3d = {
        position: [x3, y3, z3],
        rotation: [degToRad(nextRxDeg), degToRad(nextRyDeg), degToRad(nextRzDeg)],
        scale: [sx, sy, sz],
      };

      if (store.state.autoSync2d3d !== false) {
        if (geom2dChanged && !geom3dChanged) {
          finalTransform3d = typeof sync2dTo3d === 'function'
            ? sync2dTo3d(finalPos2d, finalTransform3d, layer?.elevationM ?? y3, comp)
            : { ...finalTransform3d, position: pos2dTo3dPosition(finalPos2d, layer?.elevationM ?? y3) };
        } else if (geom3dChanged && !geom2dChanged) {
          finalPos2d = typeof sync3dTo2d === 'function'
            ? sync3dTo2d(finalTransform3d, finalPos2d, comp)
            : { ...finalPos2d, ...pos3dTo2dOrigin(finalTransform3d.position, w2, h2) };
        } else if (nextLayerId !== node.layerId && layer) {
          finalTransform3d.position[1] = Number(layer.elevationM) || 0;
        }
      } else if (nextLayerId !== node.layerId && layer) {
        finalTransform3d.position[1] = Number(layer.elevationM) || 0;
      }

      const latestIds = getNodeDeviceIds(store.getNode(node.nodeId) || node);
      actions.updateNode(node.nodeId, {
        label: bodyEl.querySelector('#dsNdLabel').value.trim(),
        layerId: nextLayerId,
        deviceIds: latestIds,
        deviceId: latestIds[0] || null,
        locked: bodyEl.querySelector('#dsNdLocked').checked,
        pos2d: finalPos2d,
        transform3d: finalTransform3d,
      });
    });

    bodyEl.querySelectorAll('[data-remove-dev]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rmId = btn.dataset.removeDev;
        const latestIds = getNodeDeviceIds(store.getNode(node.nodeId) || node);
        const nextIds = latestIds.filter((id) => id !== rmId);
        actions.updateNode(node.nodeId, {
          deviceIds: nextIds,
          deviceId: nextIds[0] || null,
        });
      });
    });

    bodyEl.querySelector('#dsNdAddDeviceBtn')?.addEventListener('click', () => {
      const selEl = bodyEl.querySelector('#dsNdAddDeviceSel');
      const addId = selEl?.value?.trim();
      if (!addId) return toast?.('Select an existing project device first.');
      const latestIds = getNodeDeviceIds(store.getNode(node.nodeId) || node);
      if (latestIds.includes(addId)) return;
      const nextIds = [...latestIds, addId];
      actions.updateNode(node.nodeId, {
        deviceIds: nextIds,
        deviceId: nextIds[0] || null,
      });
    });

    bodyEl.querySelector('#dsNdQuickAddDevBtn')?.addEventListener('click', () => {
      openQuickAddDeviceModal(node);
    });

    bodyEl.querySelector('#dsNdConfigFaceplateBtn')?.addEventListener('click', () => {
      onConfigureFaceplate?.(node.nodeId);
    });

    bodyEl.querySelector('#dsNdOpenFaceplateBtn')?.addEventListener('click', () => {
      onOpenFloatingFaceplate?.(node.nodeId);
    });

    bodyEl.querySelector('#dsNdDeleteBtn')?.addEventListener('click', () => {
      actions.deleteNode(node.nodeId);
    });
  }

  // ==================== 4. TAG & FUNCTIONALITY BINDINGS TAB ====================
  function renderNodeBindings(node, comp) {
    const isLive = store.state.studioMode === 'live';
    const bindings = store.getNodeBindings(node.nodeId);
    const allTags = store.state.projectTags || [];
    const parts = comp?.parts || [];
    const assignedIds = getNodeDeviceIds(node);
    const assignedDevices = assignedIds.map((id) => findDeviceById(id)).filter(Boolean);
    const catalogDevices = assignedDevices.filter((d) => Boolean(d?.profileId));

    const prefill = pendingBindingPrefill && pendingBindingPrefill.nodeId === node.nodeId
      ? pendingBindingPrefill
      : null;
    if (prefill) {
      pendingBindingPrefill = null;
      tagSearchFilter = '';
    }

    const deviceScopedTags = assignedIds.length > 0
      ? allTags.filter((t) => doesTagBelongToDevices(t, assignedIds, assignedDevices))
      : allTags;
    const basePool = assignedIds.length > 0 && !showAllProjectTags ? deviceScopedTags : allTags;

    const filteredTags = tagSearchFilter
      ? basePool.filter((t) => {
          const dev = resolveTagDevice(t);
          return `${t.tag || ''} ${t.deviceId || ''} ${t.deviceName || ''} ${dev?.name || ''} ${t.protocol || dev?.protocol || ''} ${t.description || ''}`
            .toLowerCase()
            .includes(tagSearchFilter.toLowerCase());
        })
      : basePool;
    const tagSelectList = [...filteredTags];
    if (prefill?.tagKey && !tagSelectList.some((t) => t.tag === prefill.tagKey)) {
      tagSelectList.unshift({ tag: prefill.tagKey, access: 'read-write', unit: '' });
    }
    const initialBehavior = prefill?.behaviorType || 'value_badge';
    const initialRole = prefill?.roleKey || (initialBehavior === 'write_command' ? 'run_command' : 'live_value');

    bodyEl.innerHTML = `
      <div class="ds-section">
        <div class="ds-section-title">
          <span>Active Tag Bindings (${bindings.length})</span>
          <button type="button" class="ds-btn xs primary" id="dsAutoBindBtn" ${isLive ? 'disabled' : ''}>⚡ Auto-Bind</button>
        </div>
        ${
          bindings.length === 0
            ? `<div class="ds-muted-note">No tags bound yet. Assign Project Device(s) in Properties and click <strong>Auto-Bind</strong>, or bind individual tags below.</div>`
            : bindings
                .map((b) => {
                  const live = store.state.liveValues.get(b.tagKey);
                  const qual = live?.quality || 'DISCONNECTED';
                  const isPinned = b.config?.pinToCanvas === true;
                  return `
                    <div class="ds-binding-card" data-binding-id="${escHtml(b.bindingId)}">
                      <div class="ds-binding-top">
                        <span class="ds-binding-tag" title="${escHtml(b.tagKey)}">${escHtml(b.tagKey)}</span>
                        <span class="ds-binding-val" data-live-tag="${escHtml(b.tagKey)}">${escHtml(formatTelemetryValue(live))}</span>
                      </div>
                      <div class="ds-binding-meta">
                        <span class="ds-qual-pill ${escHtml(qual)}" data-live-qual="${escHtml(b.tagKey)}">${escHtml(qual)}</span>
                        <span class="ds-badge b2d">${escHtml(b.behaviorType)}</span>
                        ${isPinned ? '<span class="ds-badge ds-pinned-badge">PINNED</span>' : ''}
                        ${b.partKey ? `<span class="ds-badge">${escHtml(b.partKey)}</span>` : ''}
                        ${b.writeGuard?.confirmRequired ? '<span class="ds-badge">SBO</span>' : ''}
                        <button type="button" class="ds-btn xs danger" style="margin-left:auto;" data-del-binding="${escHtml(b.bindingId)}" ${isLive ? 'disabled' : ''}>×</button>
                      </div>
                    </div>
                  `;
                })
                .join('')
        }
      </div>

      ${!isLive ? `
      <div class="ds-section">
        <div class="ds-section-title">
          <span>+ Add Tag Binding</span>
          ${
            catalogDevices.length > 0
              ? `<button type="button" class="ds-btn xs" id="dsAddMoreCatalogTagsBtn" title="Register additional catalog points for assigned device(s)">+ Add More Tags from Catalog</button>`
              : ''
          }
        </div>
        ${prefill?.tagKey ? `<div class="ds-muted-note" style="margin-bottom:6px;padding:5px 7px;border-left:3px solid #f59e0b;background:rgba(245,158,11,0.08);">Pre-filled for Two-Phase SBO write command on <code>${escHtml(prefill.tagKey)}</code>. Click <strong>Bind Tag to Component</strong> to enable operator execution.</div>` : ''}
        ${
          assignedIds.length > 0
            ? `
              <div class="ds-field" style="flex-direction:row;align-items:center;justify-content:space-between;gap:6px;margin-bottom:6px;">
                <label class="ds-label" style="cursor:pointer;justify-content:flex-start;gap:6px;">
                  <input type="checkbox" id="dsShowAllTagsChk"${showAllProjectTags ? ' checked' : ''} />
                  Show all project tags (${allTags.length})
                </label>
                <span class="ds-badge">${showAllProjectTags ? 'ALL DEVICES' : `${assignedIds.length} ASSIGNED`}</span>
              </div>
            `
            : ''
        }
        <div class="ds-field">
          <label class="ds-label">Filter ${assignedIds.length > 0 && !showAllProjectTags ? 'Assigned Device Tags' : 'Real Project Tags'} (${filteredTags.length}/${basePool.length})</label>
          <input type="search" class="ds-input sm" id="dsTagFilterInput" value="${escHtml(tagSearchFilter)}" placeholder="Search tag name, device, or protocol…" />
        </div>
        <div class="ds-field">
          <label class="ds-label">Project Tag *</label>
          <select class="ds-select sm" id="dsBindTagSel">
            ${
              tagSelectList.length === 0
                ? `<option value="">${
                    assignedIds.length > 0 && !showAllProjectTags
                      ? '(No tags for assigned device(s) — add from Catalog or check "Show all project tags")'
                      : '(No project tags available — quick-add a device or configure tags in Comm & Tags)'
                  }</option>`
                : tagSelectList
                    .map((t) => {
                      const sel = prefill?.tagKey && t.tag === prefill.tagKey ? ' selected' : '';
                      return `<option value="${escHtml(t.tag)}"${sel}>${escHtml(formatTagOptionLabel(t))}</option>`;
                    })
                    .join('')
            }
          </select>
        </div>
        <div class="ds-grid-2">
          <div class="ds-field">
            <label class="ds-label">Behavior Preset</label>
            <select class="ds-select sm" id="dsBindBehavior">
              ${BEHAVIOR_OPTIONS.map((o) => `<option value="${escHtml(o.id)}"${o.id === initialBehavior ? ' selected' : ''}>${escHtml(o.label)}</option>`).join('')}
            </select>
          </div>
          <div class="ds-field">
            <label class="ds-label">Target Part</label>
            <select class="ds-select sm" id="dsBindPart">
              <option value="">(Whole Component)</option>
              ${parts.map((p) => `<option value="${escHtml(p.partKey)}">${escHtml(p.label || p.partKey)}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="ds-field">
          <label class="ds-label">Role Key (UDT Contract)</label>
          <input type="text" class="ds-input sm" id="dsBindRole" value="${escHtml(initialRole)}" placeholder="e.g. run_status, level_pct, cmd_start" />
        </div>
        <label class="ds-label" style="margin-top:4px;cursor:pointer;justify-content:flex-start;gap:6px;">
          <input type="checkbox" id="dsBindPinToCanvas"${initialBehavior === 'value_badge' ? ' checked' : ''} />
          Pin to Canvas (KPI Badge)
        </label>

        <div id="dsWriteGuardSection" style="display:${initialBehavior === 'write_command' ? 'block' : 'none'};margin-top:6px;padding-top:6px;border-top:1px solid var(--border-hairline);">
          <div class="ds-section-title"><span>IEC 62443 Write Guard</span></div>
          <div class="ds-grid-2">
            <div class="ds-field"><label class="ds-label">Safety Min</label><input type="number" step="any" class="ds-input sm" id="dsGuardMin" placeholder="optional" /></div>
            <div class="ds-field"><label class="ds-label">Safety Max</label><input type="number" step="any" class="ds-input sm" id="dsGuardMax" placeholder="optional" /></div>
          </div>
          <label class="ds-label" style="margin-top:4px;cursor:pointer;justify-content:flex-start;gap:6px;">
            <input type="checkbox" id="dsGuardSbo" checked />
            Require Select-Before-Operate (SBO) Confirmation
          </label>
        </div>

        <button type="button" class="ds-btn sm primary" id="dsAddBindingBtn" style="margin-top:8px;width:100%;">Bind Tag to Component</button>
      </div>
      ` : ''}
    `;

    bodyEl.querySelector('#dsAutoBindBtn')?.addEventListener('click', () => {
      actions.autoBindNode(node.nodeId);
    });

    bodyEl.querySelector('#dsAddMoreCatalogTagsBtn')?.addEventListener('click', () => {
      openAddCatalogTagsModal(catalogDevices);
    });

    bodyEl.querySelector('#dsShowAllTagsChk')?.addEventListener('change', (ev) => {
      showAllProjectTags = Boolean(ev.target.checked);
      renderNodeBindings(node, comp);
    });

    bodyEl.querySelectorAll('[data-del-binding]').forEach((btn) => {
      btn.addEventListener('click', () => {
        actions.deleteBinding(btn.dataset.delBinding);
      });
    });

    const filterInput = bodyEl.querySelector('#dsTagFilterInput');
    if (filterInput) {
      filterInput.addEventListener('input', () => {
        tagSearchFilter = filterInput.value;
        const pos = filterInput.selectionStart;
        renderNodeBindings(node, comp);
        const nextInp = bodyEl.querySelector('#dsTagFilterInput');
        if (nextInp) {
          nextInp.focus();
          nextInp.setSelectionRange(pos, pos);
        }
      });
    }

    const behaviorSel = bodyEl.querySelector('#dsBindBehavior');
    const guardBox = bodyEl.querySelector('#dsWriteGuardSection');
    const roleInp = bodyEl.querySelector('#dsBindRole');
    const pinChk = bodyEl.querySelector('#dsBindPinToCanvas');
    behaviorSel?.addEventListener('change', () => {
      const bType = behaviorSel.value;
      if (guardBox) guardBox.style.display = bType === 'write_command' ? 'block' : 'none';
      if (pinChk) {
        pinChk.checked = bType === 'value_badge';
      }
      if (roleInp) {
        const defaultRoles = {
          color_state: 'run_status',
          alarm_blink: 'fault_alarm',
          liquid_fill: 'level_pct',
          rotate_rpm: 'speed_rpm',
          rotate_angle: 'valve_position',
          translate: 'stem_position',
          scale: 'scale_ratio',
          flow_animate: 'flow_rate',
          value_badge: 'process_value',
          visibility_toggle: 'active_flag',
          write_command: 'run_command',
        };
        roleInp.value = defaultRoles[bType] || 'live_value';
      }
    });

    bodyEl.querySelector('#dsAddBindingBtn')?.addEventListener('click', () => {
      const tagKey = bodyEl.querySelector('#dsBindTagSel')?.value;
      if (!tagKey) return toast?.('Select a real project tag first.');
      const behaviorType = bodyEl.querySelector('#dsBindBehavior').value;
      const partKey = bodyEl.querySelector('#dsBindPart').value || '';
      const roleKey = bodyEl.querySelector('#dsBindRole').value.trim() || behaviorType;
      const pinToCanvas = Boolean(bodyEl.querySelector('#dsBindPinToCanvas')?.checked);
      const writeGuard = {};
      if (behaviorType === 'write_command') {
        writeGuard.enabled = true;
        writeGuard.confirmRequired = Boolean(bodyEl.querySelector('#dsGuardSbo')?.checked);
        const minRaw = bodyEl.querySelector('#dsGuardMin')?.value;
        const maxRaw = bodyEl.querySelector('#dsGuardMax')?.value;
        if (minRaw !== '' && minRaw !== undefined) writeGuard.min = Number(minRaw);
        if (maxRaw !== '' && maxRaw !== undefined) writeGuard.max = Number(maxRaw);
      }
      actions.upsertBinding(node.nodeId, {
        roleKey,
        tagKey,
        partKey,
        behaviorType,
        config: { pinToCanvas },
        writeGuard,
      });
    });
  }

  // ==================== 5. SCRATCH-MIT STYLE VISUAL LOGIC BUILDER TAB ====================
  function renderActionParamsHtml(draft, isLive, bindings = []) {
    const dis = isLive ? 'disabled' : '';
    const t = draft.actionType;
    if (t === 'color_state') {
      return `
        <div class="ds-grid-2">
          <div class="ds-field">
            <label class="ds-label">Active Color</label>
            <input type="color" class="ds-input sm" id="dsLgColor" value="${escHtml(draft.color || '#22C55E')}" ${dis} />
          </div>
          <div class="ds-field">
            <label class="ds-label">3D Emissive (0..2)</label>
            <input type="number" step="0.1" min="0" max="2" class="ds-input sm" id="dsLgEmissive" value="${escHtml(draft.emissiveIntensity)}" ${dis} />
          </div>
        </div>
      `;
    }
    if (t === 'alarm_blink') {
      return `
        <div class="ds-grid-2">
          <div class="ds-field">
            <label class="ds-label">Alarm Color</label>
            <input type="color" class="ds-input sm" id="dsLgColor" value="${escHtml(draft.color || '#EF4444')}" ${dis} />
          </div>
          <div class="ds-field">
            <label class="ds-label">Cleared Fallback Color</label>
            <input type="color" class="ds-input sm" id="dsLgFallbackColor" value="${escHtml(draft.fallbackColor || '#64748B')}" ${dis} />
          </div>
          <div class="ds-field">
            <label class="ds-label">Severity</label>
            <select class="ds-select sm" id="dsLgSeverity" ${dis}>
              ${['critical', 'high', 'medium', 'low'].map((s) => `<option value="${escHtml(s)}"${draft.severity === s ? ' selected' : ''}>${escHtml(s.toUpperCase())}</option>`).join('')}
            </select>
          </div>
          <div class="ds-field">
            <label class="ds-label">Blink Rate (Hz)</label>
            <input type="number" step="0.5" min="0.5" max="8" class="ds-input sm" id="dsLgRateHz" value="${escHtml(draft.rateHz)}" ${dis} />
          </div>
        </div>
        <div class="ds-field" style="margin-top:5px;">
          <label class="ds-label">Alarm Message</label>
          <input type="text" class="ds-input sm" id="dsLgMessage" value="${escHtml(draft.message)}" placeholder="High Temp / Fault" ${dis} />
        </div>
      `;
    }
    if (t === 'liquid_fill') {
      return `
        <div class="ds-grid-3">
          <div class="ds-field">
            <label class="ds-label">Orientation</label>
            <select class="ds-select sm" id="dsLgOrient" ${dis}>
              <option value="vertical"${draft.orientation === 'vertical' ? ' selected' : ''}>Vertical</option>
              <option value="horizontal"${draft.orientation === 'horizontal' ? ' selected' : ''}>Horizontal Bar</option>
              <option value="arc"${draft.orientation === 'arc' ? ' selected' : ''}>Arc Gauge</option>
            </select>
          </div>
          <div class="ds-field"><label class="ds-label">Min</label><input type="number" step="any" class="ds-input sm" id="dsLgInMin" value="${escHtml(draft.inMin)}" ${dis} /></div>
          <div class="ds-field"><label class="ds-label">Max</label><input type="number" step="any" class="ds-input sm" id="dsLgInMax" value="${escHtml(draft.inMax)}" ${dis} /></div>
        </div>
        <div class="ds-field" style="margin-top:5px;">
          <label class="ds-label">Liquid / Bar Color</label>
          <input type="color" class="ds-input sm" id="dsLgColor" value="${escHtml(draft.color || '#22C3E6')}" ${dis} />
        </div>
      `;
    }
    if (t === 'rotate_rpm') {
      return `
        <div class="ds-grid-3">
          <div class="ds-field">
            <label class="ds-label">3D Axis</label>
            <select class="ds-select sm" id="dsLgAxis" ${dis}>
              <option value="auto"${!draft.axis || draft.axis === 'auto' ? ' selected' : ''}>AUTO (Shaft)</option>
              ${['x', 'y', 'z'].map((a) => `<option value="${a}"${draft.axis === a ? ' selected' : ''}>${a.toUpperCase()}</option>`).join('')}
            </select>
          </div>
          <div class="ds-field"><label class="ds-label">RPM</label><input type="number" step="10" class="ds-input sm" id="dsLgRpm" value="${escHtml(draft.rpm)}" ${dis} /></div>
          <div class="ds-field"><label class="ds-label">Max RPM</label><input type="number" step="50" class="ds-input sm" id="dsLgMaxRpm" value="${escHtml(draft.maxRpm)}" ${dis} /></div>
        </div>
        <label class="ds-label" style="margin-top:5px;justify-content:flex-start;gap:6px;cursor:pointer;">
          <input type="checkbox" id="dsLgReverse"${draft.reverse ? ' checked' : ''} ${dis} />
          Reverse Spin Direction
        </label>
      `;
    }
    if (t === 'rotate_angle') {
      return `
        <div class="ds-grid-3">
          <div class="ds-field">
            <label class="ds-label">Axis</label>
            <select class="ds-select sm" id="dsLgAxis" ${dis}>
              ${['z', 'y', 'x'].map((a) => `<option value="${a}"${draft.axis === a ? ' selected' : ''}>${a.toUpperCase()}</option>`).join('')}
            </select>
          </div>
          <div class="ds-field"><label class="ds-label">Min Deg</label><input type="number" step="5" class="ds-input sm" id="dsLgMinDeg" value="${escHtml(draft.minDeg)}" ${dis} /></div>
          <div class="ds-field"><label class="ds-label">Max Deg</label><input type="number" step="5" class="ds-input sm" id="dsLgMaxDeg" value="${escHtml(draft.maxDeg)}" ${dis} /></div>
        </div>
        <div class="ds-grid-2" style="margin-top:5px;">
          <div class="ds-field"><label class="ds-label">Tag Input Min</label><input type="number" step="any" class="ds-input sm" id="dsLgInMin" value="${escHtml(draft.inMin)}" ${dis} /></div>
          <div class="ds-field"><label class="ds-label">Tag Input Max</label><input type="number" step="any" class="ds-input sm" id="dsLgInMax" value="${escHtml(draft.inMax)}" ${dis} /></div>
        </div>
      `;
    }
    if (t === 'translate') {
      return `
        <div class="ds-grid-3">
          <div class="ds-field">
            <label class="ds-label">Axis</label>
            <select class="ds-select sm" id="dsLgAxis" ${dis}>
              ${['y', 'x', 'z'].map((a) => `<option value="${a}"${draft.axis === a ? ' selected' : ''}>${a.toUpperCase()}</option>`).join('')}
            </select>
          </div>
          <div class="ds-field"><label class="ds-label">Min Offset</label><input type="number" step="0.1" class="ds-input sm" id="dsLgMinOffset" value="${escHtml(draft.minOffset)}" ${dis} /></div>
          <div class="ds-field"><label class="ds-label">Max Offset</label><input type="number" step="0.1" class="ds-input sm" id="dsLgMaxOffset" value="${escHtml(draft.maxOffset)}" ${dis} /></div>
        </div>
        <div class="ds-grid-2" style="margin-top:5px;">
          <div class="ds-field"><label class="ds-label">Tag Input Min</label><input type="number" step="any" class="ds-input sm" id="dsLgInMin" value="${escHtml(draft.inMin)}" ${dis} /></div>
          <div class="ds-field"><label class="ds-label">Tag Input Max</label><input type="number" step="any" class="ds-input sm" id="dsLgInMax" value="${escHtml(draft.inMax)}" ${dis} /></div>
        </div>
      `;
    }
    if (t === 'scale') {
      return `
        <div class="ds-grid-3">
          <div class="ds-field">
            <label class="ds-label">Axis</label>
            <select class="ds-select sm" id="dsLgAxis" ${dis}>
              ${['all', 'x', 'y', 'z'].map((a) => `<option value="${a}"${draft.axis === a ? ' selected' : ''}>${a.toUpperCase()}</option>`).join('')}
            </select>
          </div>
          <div class="ds-field"><label class="ds-label">Min Scale</label><input type="number" step="0.1" class="ds-input sm" id="dsLgMinScale" value="${escHtml(draft.minScale)}" ${dis} /></div>
          <div class="ds-field"><label class="ds-label">Max Scale</label><input type="number" step="0.1" class="ds-input sm" id="dsLgMaxScale" value="${escHtml(draft.maxScale)}" ${dis} /></div>
        </div>
        <div class="ds-grid-2" style="margin-top:5px;">
          <div class="ds-field"><label class="ds-label">Tag Input Min</label><input type="number" step="any" class="ds-input sm" id="dsLgInMin" value="${escHtml(draft.inMin)}" ${dis} /></div>
          <div class="ds-field"><label class="ds-label">Tag Input Max</label><input type="number" step="any" class="ds-input sm" id="dsLgInMax" value="${escHtml(draft.inMax)}" ${dis} /></div>
        </div>
      `;
    }
    if (t === 'flow_animate') {
      return `
        <div class="ds-grid-2">
          <div class="ds-field"><label class="ds-label">Flow Speed</label><input type="number" step="0.2" min="0.1" max="5" class="ds-input sm" id="dsLgFlowSpeed" value="${escHtml(draft.flowSpeed)}" ${dis} /></div>
          <div class="ds-field" style="justify-content:flex-end;">
            <label class="ds-label" style="justify-content:flex-start;gap:6px;cursor:pointer;">
              <input type="checkbox" id="dsLgReverse"${draft.reverse ? ' checked' : ''} ${dis} />
              Reverse Flow
            </label>
          </div>
        </div>
      `;
    }
    if (t === 'visibility_toggle') {
      return `
        <div class="ds-field">
          <label class="ds-label">Visibility When Matched</label>
          <select class="ds-select sm" id="dsLgVisible" ${dis}>
            <option value="true"${draft.visible ? ' selected' : ''}>Show Part</option>
            <option value="false"${!draft.visible ? ' selected' : ''}>Hide Part</option>
          </select>
        </div>
      `;
    }
    if (t === 'value_badge') {
      return `
        <div class="ds-grid-3">
          <div class="ds-field"><label class="ds-label">Label</label><input type="text" class="ds-input sm" id="dsLgBadgeLbl" value="${escHtml(draft.badgeLabel)}" placeholder="Temp" ${dis} /></div>
          <div class="ds-field"><label class="ds-label">Unit</label><input type="text" class="ds-input sm" id="dsLgBadgeUnit" value="${escHtml(draft.badgeUnit)}" placeholder="°C" ${dis} /></div>
          <div class="ds-field"><label class="ds-label">Decimals</label><input type="number" min="0" max="4" class="ds-input sm" id="dsLgBadgeDec" value="${escHtml(draft.badgeDecimals)}" ${dis} /></div>
        </div>
      `;
    }
    if (t === 'operator_control') {
      const hasSboWriteBinding = Boolean(
        draft.tagKey &&
        bindings.some((b) => (b.behaviorType === 'write_command' || b.writeGuard?.enabled === true) && b.tagKey === draft.tagKey)
      );
      return `
        <div class="ds-grid-2">
          <div class="ds-field">
            <label class="ds-label">Control Action</label>
            <select class="ds-select sm" id="dsLgCtrlAction" ${dis}>
              ${['toggle', 'start', 'stop', 'setpoint', 'momentary'].map((c) => `<option value="${escHtml(c)}"${draft.controlAction === c ? ' selected' : ''}>${escHtml(c.toUpperCase())}</option>`).join('')}
            </select>
          </div>
          <div class="ds-field">
            <label class="ds-label">Target Value</label>
            <input type="text" class="ds-input sm" id="dsLgCtrlVal" value="${escHtml(draft.controlTargetValue)}" placeholder="true / 50" ${dis} />
          </div>
        </div>
        <div class="ds-field" style="margin-top:5px;">
          <label class="ds-label">Button Label</label>
          <input type="text" class="ds-input sm" id="dsLgCtrlLbl" value="${escHtml(draft.controlLabel)}" placeholder="Start Pump" ${dis} />
        </div>
        <label class="ds-label" style="margin-top:4px;justify-content:flex-start;gap:6px;cursor:pointer;">
          <input type="checkbox" id="dsLgCtrlSbo"${draft.controlConfirmRequired ? ' checked' : ''} ${dis} />
          Require Two-Phase SBO Confirmation
        </label>
        ${!hasSboWriteBinding ? `
          <div class="ds-muted-note" style="margin-top:5px;padding:5px 7px;border-left:3px solid #f59e0b;background:rgba(245,158,11,0.08);">
            SBO Requirement: ${draft.tagKey ? `<code>${escHtml(draft.tagKey)}</code>` : 'Selected tag'} needs a guarded <code>write_command</code> binding in the <strong>Bindings</strong> tab to execute from the Faceplate.
          </div>
        ` : ''}
      `;
    }
    return '';
  }

  function readDraftFromLogicForm() {
    if (!logicDraft) return;
    const q = (sel) => bodyEl.querySelector(sel);
    if (q('#dsLgName')) logicDraft.name = q('#dsLgName').value;
    if (q('#dsLgCategory')) logicDraft.category = q('#dsLgCategory').value;
    if (q('#dsLgTrigger')) logicDraft.triggerEvent = q('#dsLgTrigger').value;
    if (q('#dsLgTag')) logicDraft.tagKey = q('#dsLgTag').value;
    if (q('#dsLgOp')) logicDraft.op = q('#dsLgOp').value;
    if (q('#dsLgVal')) logicDraft.value = q('#dsLgVal').value;
    if (q('#dsLgMin')) logicDraft.min = q('#dsLgMin').value;
    if (q('#dsLgMax')) logicDraft.max = q('#dsLgMax').value;
    if (q('#dsLgGain')) logicDraft.gain = q('#dsLgGain').value;
    if (q('#dsLgOffset')) logicDraft.offset = q('#dsLgOffset').value;
    if (q('#dsLgCompOp')) logicDraft.compoundOp = q('#dsLgCompOp').value;
    if (q('#dsLgTag2')) logicDraft.tagKey2 = q('#dsLgTag2').value;
    if (q('#dsLgOp2')) logicDraft.op2 = q('#dsLgOp2').value;
    if (q('#dsLgVal2')) logicDraft.value2 = q('#dsLgVal2').value;
    if (q('#dsLgActionType')) logicDraft.actionType = q('#dsLgActionType').value;
    if (q('#dsLgPart')) logicDraft.partKey = q('#dsLgPart').value;
    if (q('#dsLgColor')) logicDraft.color = q('#dsLgColor').value;
    if (q('#dsLgFallbackColor')) logicDraft.fallbackColor = q('#dsLgFallbackColor').value;
    if (q('#dsLgEmissive')) logicDraft.emissiveIntensity = q('#dsLgEmissive').value;
    if (q('#dsLgSeverity')) logicDraft.severity = q('#dsLgSeverity').value;
    if (q('#dsLgRateHz')) logicDraft.rateHz = q('#dsLgRateHz').value;
    if (q('#dsLgMessage')) logicDraft.message = q('#dsLgMessage').value;
    if (q('#dsLgOrient')) logicDraft.orientation = q('#dsLgOrient').value;
    if (q('#dsLgInMin')) logicDraft.inMin = q('#dsLgInMin').value;
    if (q('#dsLgInMax')) logicDraft.inMax = q('#dsLgInMax').value;
    if (q('#dsLgAxis')) logicDraft.axis = q('#dsLgAxis').value;
    if (q('#dsLgRpm')) logicDraft.rpm = q('#dsLgRpm').value;
    if (q('#dsLgMaxRpm')) logicDraft.maxRpm = q('#dsLgMaxRpm').value;
    if (q('#dsLgReverse')) logicDraft.reverse = q('#dsLgReverse').checked;
    if (q('#dsLgMinDeg')) logicDraft.minDeg = q('#dsLgMinDeg').value;
    if (q('#dsLgMaxDeg')) logicDraft.maxDeg = q('#dsLgMaxDeg').value;
    if (q('#dsLgMinOffset')) logicDraft.minOffset = q('#dsLgMinOffset').value;
    if (q('#dsLgMaxOffset')) logicDraft.maxOffset = q('#dsLgMaxOffset').value;
    if (q('#dsLgMinScale')) logicDraft.minScale = q('#dsLgMinScale').value;
    if (q('#dsLgMaxScale')) logicDraft.maxScale = q('#dsLgMaxScale').value;
    if (q('#dsLgFlowSpeed')) logicDraft.flowSpeed = q('#dsLgFlowSpeed').value;
    if (q('#dsLgVisible')) logicDraft.visible = q('#dsLgVisible').value === 'true';
    if (q('#dsLgBadgeLbl')) logicDraft.badgeLabel = q('#dsLgBadgeLbl').value;
    if (q('#dsLgBadgeUnit')) logicDraft.badgeUnit = q('#dsLgBadgeUnit').value;
    if (q('#dsLgBadgeDec')) logicDraft.badgeDecimals = q('#dsLgBadgeDec').value;
    if (q('#dsLgCtrlAction')) logicDraft.controlAction = q('#dsLgCtrlAction').value;
    if (q('#dsLgCtrlVal')) logicDraft.controlTargetValue = q('#dsLgCtrlVal').value;
    if (q('#dsLgCtrlLbl')) logicDraft.controlLabel = q('#dsLgCtrlLbl').value;
    if (q('#dsLgCtrlSbo')) logicDraft.controlConfirmRequired = q('#dsLgCtrlSbo').checked;
    if (q('#dsLgElseMode')) logicDraft.elseMode = q('#dsLgElseMode').value;
    if (q('#dsLgElseColor')) logicDraft.elseColor = q('#dsLgElseColor').value;
    if (q('#dsLgElseAngle')) logicDraft.elseAngle = q('#dsLgElseAngle').value;
  }

  function renderNodeLogic(node, comp) {
    const isLive = store.state.studioMode === 'live';
    const bindings = store.getNodeBindings(node.nodeId);
    const allTags = store.state.projectTags || [];
    const parts = comp?.parts || [];
    const allRules = getNodeRulesSafe(store, node.nodeId);

    if (!logicDraft || logicDraftNodeId !== node.nodeId) {
      logicDraft = createDefaultRuleDraft(node, comp, bindings, allTags);
      logicDraftNodeId = node.nodeId;
    }

    const filteredRules = logicCategoryFilter === 'all'
      ? allRules
      : allRules.filter((r) => (r.category || r.rule?.category || 'control') === logicCategoryFilter);

    const filteredTags = logicTagFilter
      ? allTags.filter((t) =>
          `${t.tag || ''} ${t.deviceId || ''} ${t.description || ''}`
            .toLowerCase()
            .includes(logicTagFilter.toLowerCase())
        )
      : allTags;

    // Ensure currently selected draft tag stays selectable even if not yet in projectTags
    const tagOptionList = [];
    const seenTags = new Set();
    for (const b of bindings) {
      if (b.tagKey && !seenTags.has(b.tagKey)) {
        seenTags.add(b.tagKey);
        tagOptionList.push({ tag: b.tagKey, label: `★ ${b.tagKey} (Bound)` });
      }
    }
    for (const t of filteredTags) {
      if (t.tag && !seenTags.has(t.tag)) {
        seenTags.add(t.tag);
        tagOptionList.push({ tag: t.tag, label: `${t.tag}${t.unit ? ` (${t.unit})` : ''}` });
      }
    }
    if (logicDraft.tagKey && !seenTags.has(logicDraft.tagKey)) {
      tagOptionList.unshift({ tag: logicDraft.tagKey, label: logicDraft.tagKey });
    }

    const showValInput = !['always', 'truthy', 'between'].includes(logicDraft.op);
    const showBetweenInputs = logicDraft.op === 'between';
    const showConditionFields = logicDraft.op !== 'always';
    const showElse = showConditionFields;

    bodyEl.innerHTML = `
      <div class="ds-section" style="border-left:3px solid #FFBF00;padding:7px 8px;">
        <div style="font-size:10.5px;line-height:1.4;color:var(--text-secondary);">
          <strong style="color:var(--text-primary);">Scratch-Style Unified Logic (2D + 3D)</strong><br/>
          Visual rules run identically on 2D &amp; 3D with 3-valued BAD/STALE safety. Physical PLC writes require explicit operator click + Two-Phase SBO.
        </div>
      </div>

      <div class="ds-section">
        <div class="ds-section-title"><span>Scratch Block Categories</span></div>
        <div class="ds-cat-chips" id="dsLgCatPills">
          <button type="button" class="ds-chip${logicCategoryFilter === 'all' ? ' active' : ''}" data-lg-cat="all">All (${allRules.length})</button>
          ${SCRATCH_CATEGORIES.map((c) => {
            const cnt = allRules.filter((r) => (r.category || r.rule?.category) === c.id).length;
            const active = logicCategoryFilter === c.id;
            return `<button type="button" class="ds-chip${active ? ' active' : ''}" data-lg-cat="${escHtml(c.id)}" style="border-left:3px solid ${escHtml(c.color)};">${escHtml(c.label)}${cnt ? ` (${cnt})` : ''}</button>`;
          }).join('')}
        </div>

        ${!isLive ? `
        <div class="ds-section-title" style="margin-top:9px;"><span>1-Click Industrial Presets</span></div>
        <div class="ds-cat-chips" id="dsLgPresets">
          <button type="button" class="ds-btn xs" data-lg-preset="rotate_run" style="border-left:3px solid #4C97FF;">+ Rotate on Run</button>
          <button type="button" class="ds-btn xs" data-lg-preset="liquid_fill" style="border-left:3px solid #9966FF;">+ Liquid Fill %</button>
          <button type="button" class="ds-btn xs" data-lg-preset="threshold_alarm" style="border-left:3px solid #9966FF;">+ Threshold Color/Alarm</button>
          <button type="button" class="ds-btn xs" data-lg-preset="valve_angle" style="border-left:3px solid #4C97FF;">+ Valve Angle</button>
          <button type="button" class="ds-btn xs" data-lg-preset="click_control" style="border-left:3px solid #FFAB19;">+ Operator Click Control</button>
        </div>
        ` : ''}
      </div>

      <div class="ds-section">
        <div class="ds-section-title">
          <span>Active Logic Blocks (${filteredRules.length})</span>
          ${!isLive ? `<button type="button" class="ds-btn xs primary" id="dsLgNewRuleBtn">+ New Block</button>` : ''}
        </div>
        ${
          filteredRules.length === 0
            ? `<div class="ds-muted-note">No visual logic rules yet. Click a <strong>1-Click Preset</strong> above or build a custom block below.</div>`
            : filteredRules
                .map((r) => {
                  const catId = r.category || r.rule?.category || 'control';
                  const cat = SCRATCH_CAT_MAP[catId] || { label: catId, color: '#64748B' };
                  const evalStatus = evaluateRuleLiveStatus(r, store.state.liveValues);
                  const trig = r.triggerEvent || r.trigger || r.rule?.triggerEvent || 'on_tag_change';
                  const summary = summarizeRuleHuman(r);
                  return `
                    <div class="ds-binding-card" data-rule-card="${escHtml(r.ruleId)}" style="border-left:4px solid ${escHtml(cat.color)};${r.enabled === false ? 'opacity:0.55;' : ''}">
                      <div class="ds-binding-top">
                        <span class="ds-binding-tag" title="${escHtml(r.name)}">${escHtml(r.name || 'Logic Rule')}</span>
                        <span class="ds-qual-pill ${escHtml(evalStatus.cls)}" data-rule-eval="${escHtml(r.ruleId)}">${escHtml(evalStatus.label)}</span>
                      </div>
                      <div class="ds-muted-note" style="font-family:var(--font-mono);font-size:10px;word-break:break-word;">${escHtml(summary)}</div>
                      <div class="ds-binding-meta" style="margin-top:2px;">
                        <span class="ds-badge" style="border-color:${escHtml(cat.color)};color:${escHtml(cat.color)};">${escHtml(cat.label)}</span>
                        <span class="ds-badge">${escHtml(trig)}</span>
                        <button type="button" class="ds-btn xs${r.enabled !== false ? ' ok' : ''}" style="margin-left:auto;" data-lg-toggle="${escHtml(r.ruleId)}" ${isLive ? 'disabled' : ''}>${r.enabled !== false ? 'ON' : 'OFF'}</button>
                        <button type="button" class="ds-btn xs" data-lg-edit="${escHtml(r.ruleId)}" ${isLive ? 'disabled' : ''}>Edit</button>
                        <button type="button" class="ds-btn xs danger" data-lg-del="${escHtml(r.ruleId)}" ${isLive ? 'disabled' : ''}>×</button>
                      </div>
                    </div>
                  `;
                })
                .join('')
        }
      </div>

      ${!isLive ? `
      <div class="ds-section" id="dsLgEditorBox" style="border-top:2px solid ${escHtml(SCRATCH_CAT_MAP[logicDraft.category]?.color || '#4C97FF')};">
        <div class="ds-section-title">
          <span>${logicDraft.ruleId ? 'Edit Visual Rule Block' : '+ Build Visual Rule Block'}</span>
          ${logicDraft.ruleId ? `<button type="button" class="ds-btn xs" id="dsLgCancelEditBtn">Cancel Edit</button>` : ''}
        </div>
        <div id="dsLgErrorSlot"></div>

        <div class="ds-field">
          <label class="ds-label">Rule Name</label>
          <input type="text" class="ds-input sm" id="dsLgName" value="${escHtml(logicDraft.name)}" placeholder="e.g. High Temp Alarm Blink" />
        </div>
        <div class="ds-grid-2">
          <div class="ds-field">
            <label class="ds-label">Scratch Category</label>
            <select class="ds-select sm" id="dsLgCategory">
              ${SCRATCH_CATEGORIES.map((c) => `<option value="${escHtml(c.id)}"${logicDraft.category === c.id ? ' selected' : ''}>${escHtml(c.label)}</option>`).join('')}
            </select>
          </div>
          <div class="ds-field">
            <label class="ds-label">Trigger Event</label>
            <select class="ds-select sm" id="dsLgTrigger">
              ${LOGIC_TRIGGERS.map((tr) => `<option value="${escHtml(tr.id)}"${logicDraft.triggerEvent === tr.id ? ' selected' : ''}>${escHtml(tr.label)}</option>`).join('')}
            </select>
          </div>
        </div>

        <div style="margin-top:8px;padding-top:7px;border-top:1px solid var(--border-hairline);">
          <div class="ds-section-title"><span style="color:#59C059;">1. WHEN Condition (Operators + Tags)</span></div>
          <div class="ds-field">
            <label class="ds-label">Filter Project Tags</label>
            <input type="search" class="ds-input sm" id="dsLgTagSearch" value="${escHtml(logicTagFilter)}" placeholder="Search tag name…" />
          </div>
          <div class="ds-field">
            <label class="ds-label">Source Tag</label>
            <select class="ds-select sm" id="dsLgTag">
              <option value="">(Select Tag)</option>
              ${tagOptionList.map((t) => `<option value="${escHtml(t.tag)}"${logicDraft.tagKey === t.tag ? ' selected' : ''}>${escHtml(t.label)}</option>`).join('')}
            </select>
          </div>
          <div class="ds-field">
            <label class="ds-label">Operator</label>
            <select class="ds-select sm" id="dsLgOp">
              ${LOGIC_OPERATORS.map((o) => `<option value="${escHtml(o.id)}"${logicDraft.op === o.id ? ' selected' : ''}>${escHtml(o.label)}</option>`).join('')}
            </select>
          </div>
          ${showValInput ? `
            <div class="ds-field">
              <label class="ds-label">Compare Value</label>
              <input type="text" class="ds-input sm" id="dsLgVal" value="${escHtml(logicDraft.value)}" placeholder="e.g. 80 or true" />
            </div>
          ` : ''}
          ${showBetweenInputs ? `
            <div class="ds-grid-2">
              <div class="ds-field"><label class="ds-label">Min Threshold</label><input type="number" step="any" class="ds-input sm" id="dsLgMin" value="${escHtml(logicDraft.min)}" /></div>
              <div class="ds-field"><label class="ds-label">Max Threshold</label><input type="number" step="any" class="ds-input sm" id="dsLgMax" value="${escHtml(logicDraft.max)}" /></div>
            </div>
          ` : ''}

          <div class="ds-grid-2" style="margin-top:4px;">
            <div class="ds-field"><label class="ds-label">Scale Gain (raw × g)</label><input type="number" step="any" class="ds-input sm" id="dsLgGain" value="${escHtml(logicDraft.gain)}" /></div>
            <div class="ds-field"><label class="ds-label">Scale Offset (+ b)</label><input type="number" step="any" class="ds-input sm" id="dsLgOffset" value="${escHtml(logicDraft.offset)}" /></div>
          </div>

          ${showConditionFields ? `
            <div class="ds-field" style="margin-top:5px;">
              <label class="ds-label">Compound Condition (Optional)</label>
              <select class="ds-select sm" id="dsLgCompOp">
                <option value="none"${logicDraft.compoundOp === 'none' ? ' selected' : ''}>None (Single Condition)</option>
                <option value="and"${logicDraft.compoundOp === 'and' ? ' selected' : ''}>AND (Both Must Be True)</option>
                <option value="or"${logicDraft.compoundOp === 'or' ? ' selected' : ''}>OR (Either Must Be True)</option>
              </select>
            </div>
            ${logicDraft.compoundOp !== 'none' ? `
              <div class="ds-field">
                <label class="ds-label">2nd Tag</label>
                <select class="ds-select sm" id="dsLgTag2">
                  <option value="">(Select 2nd Tag)</option>
                  ${tagOptionList.map((t) => `<option value="${escHtml(t.tag)}"${logicDraft.tagKey2 === t.tag ? ' selected' : ''}>${escHtml(t.label)}</option>`).join('')}
                </select>
              </div>
              <div class="ds-grid-2">
                <div class="ds-field">
                  <label class="ds-label">2nd Operator</label>
                  <select class="ds-select sm" id="dsLgOp2">
                    ${LOGIC_OPERATORS.filter((o) => o.id !== 'always' && o.id !== 'between').map((o) => `<option value="${escHtml(o.id)}"${logicDraft.op2 === o.id ? ' selected' : ''}>${escHtml(o.label)}</option>`).join('')}
                  </select>
                </div>
                <div class="ds-field">
                  <label class="ds-label">2nd Value</label>
                  <input type="text" class="ds-input sm" id="dsLgVal2" value="${escHtml(logicDraft.value2)}" ${logicDraft.op2 === 'truthy' ? 'disabled' : ''} />
                </div>
              </div>
            ` : ''}
          ` : ''}
        </div>

        <div style="margin-top:8px;padding-top:7px;border-top:1px solid var(--border-hairline);">
          <div class="ds-section-title"><span style="color:#4C97FF;">2. THEN Action (2D + 3D Motion / Looks / Control)</span></div>
          <div class="ds-grid-2">
            <div class="ds-field">
              <label class="ds-label">Action Type</label>
              <select class="ds-select sm" id="dsLgActionType">
                ${LOGIC_ACTION_TYPES.map((a) => `<option value="${escHtml(a.id)}"${logicDraft.actionType === a.id ? ' selected' : ''}>${escHtml(a.label)}</option>`).join('')}
              </select>
            </div>
            <div class="ds-field">
              <label class="ds-label">Target Part (2D + 3D)</label>
              <select class="ds-select sm" id="dsLgPart">
                <option value="">(Whole Component)</option>
                ${parts.map((p) => `<option value="${escHtml(p.partKey)}"${logicDraft.partKey === p.partKey ? ' selected' : ''}>${escHtml(p.label || p.partKey)} (${escHtml(p.partKey)})</option>`).join('')}
              </select>
            </div>
          </div>
          ${renderActionParamsHtml(logicDraft, isLive, bindings)}
        </div>

        ${showElse ? `
        <div style="margin-top:8px;padding-top:7px;border-top:1px solid var(--border-hairline);">
          <div class="ds-section-title"><span style="color:#FFAB19;">3. ELSE Fallback Action (Optional)</span></div>
          <div class="ds-field">
            <label class="ds-label">When Condition Is FALSE</label>
            <select class="ds-select sm" id="dsLgElseMode">
              <option value="none"${logicDraft.elseMode === 'none' ? ' selected' : ''}>None</option>
              <option value="color_state"${logicDraft.elseMode === 'color_state' ? ' selected' : ''}>Restore Fallback Color</option>
              <option value="alarm_clear"${logicDraft.elseMode === 'alarm_clear' ? ' selected' : ''}>Clear Alarm Blink &amp; Restore Color</option>
              <option value="rotate_stop"${logicDraft.elseMode === 'rotate_stop' ? ' selected' : ''}>Stop Rotation (0 RPM)</option>
              <option value="rotate_angle"${logicDraft.elseMode === 'rotate_angle' ? ' selected' : ''}>Reset Angle (deg)</option>
              <option value="visibility_hide"${logicDraft.elseMode === 'visibility_hide' ? ' selected' : ''}>Hide Part</option>
              <option value="visibility_show"${logicDraft.elseMode === 'visibility_show' ? ' selected' : ''}>Show Part</option>
              <option value="flow_stop"${logicDraft.elseMode === 'flow_stop' ? ' selected' : ''}>Stop Flow Animation</option>
            </select>
          </div>
          ${logicDraft.elseMode === 'color_state' || logicDraft.elseMode === 'alarm_clear' ? `
            <div class="ds-field">
              <label class="ds-label">Fallback Color</label>
              <input type="color" class="ds-input sm" id="dsLgElseColor" value="${escHtml(logicDraft.elseColor || '#64748B')}" />
            </div>
          ` : ''}
          ${logicDraft.elseMode === 'rotate_angle' ? `
            <div class="ds-field">
              <label class="ds-label">Reset Angle (deg)</label>
              <input type="number" step="5" class="ds-input sm" id="dsLgElseAngle" value="${escHtml(logicDraft.elseAngle)}" />
            </div>
          ` : ''}
        </div>
        ` : ''}

        <button type="button" class="ds-btn sm primary" id="dsLgSaveRuleBtn" style="margin-top:10px;width:100%;">
          ${logicDraft.ruleId ? 'Update Visual Logic Rule' : 'Save Visual Logic Rule'}
        </button>
      </div>
      ` : ''}
    `;

    // Category filter pills
    bodyEl.querySelectorAll('[data-lg-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        logicCategoryFilter = btn.dataset.lgCat || 'all';
        renderNodeLogic(node, comp);
      });
    });

    // 1-Click Presets
    bodyEl.querySelectorAll('[data-lg-preset]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const preset = btn.dataset.lgPreset;
        const draft = createDefaultRuleDraft(node, comp, bindings, allTags);
        if (preset === 'rotate_run') {
          draft.name = 'Rotate Rotor When Running';
          draft.category = 'motion';
          draft.triggerEvent = 'on_tag_change';
          draft.tagKey = findMatchingTag(bindings, allTags, ['run', 'running', 'speed', 'rpm', 'status', 'motor']);
          draft.op = 'truthy';
          draft.actionType = 'rotate_rpm';
          draft.partKey = findMatchingPartKey(comp, ['rotor', 'impeller', 'fan', 'wheel']);
          draft.axis = 'auto';
          draft.rpm = '140';
          draft.elseMode = 'rotate_stop';
        } else if (preset === 'liquid_fill') {
          draft.name = 'Live Level Fill %';
          draft.category = 'looks';
          draft.triggerEvent = 'on_tag_change';
          draft.tagKey = findMatchingTag(bindings, allTags, ['level', 'fill', 'pct', 'load', 'freq', 'tank']);
          draft.op = 'always';
          draft.actionType = 'liquid_fill';
          draft.partKey = findMatchingPartKey(comp, ['liquid', 'level', 'bar', 'arc', 'fill']);
          draft.orientation = draft.partKey.includes('bar') ? 'horizontal' : draft.partKey.includes('arc') ? 'arc' : 'vertical';
          draft.inMin = '0';
          draft.inMax = '100';
          draft.color = '#22C3E6';
        } else if (preset === 'threshold_alarm') {
          draft.name = 'High Threshold Alarm Blink';
          draft.category = 'looks';
          draft.triggerEvent = 'on_alarm_trigger';
          draft.tagKey = findMatchingTag(bindings, allTags, ['alarm', 'fault', 'trip', 'temp', 'press', 'high']);
          const isBoolLike = /alarm|fault|trip/.test(draft.tagKey.toLowerCase());
          draft.op = isBoolLike ? 'truthy' : '>';
          draft.value = '80';
          draft.actionType = 'alarm_blink';
          draft.partKey = findMatchingPartKey(comp, ['led', 'alarm', 'beacon', 'casing']);
          draft.color = '#EF4444';
          draft.fallbackColor = '#64748B';
          draft.elseMode = 'alarm_clear';
          draft.elseColor = '#64748B';
        } else if (preset === 'valve_angle') {
          draft.name = 'Valve Disc Opening Angle';
          draft.category = 'motion';
          draft.triggerEvent = 'on_tag_change';
          draft.tagKey = findMatchingTag(bindings, allTags, ['pos', 'open', 'valve', 'angle', 'damper']);
          draft.op = 'always';
          draft.actionType = 'rotate_angle';
          draft.partKey = findMatchingPartKey(comp, ['disc', 'valve', 'arm', 'needle', 'flap']);
          draft.axis = 'z';
          draft.minDeg = '0';
          draft.maxDeg = '90';
        } else if (preset === 'click_control') {
          draft.name = 'Operator Click Toggle (SBO)';
          draft.category = 'control';
          draft.triggerEvent = 'on_click';
          draft.tagKey = findMatchingTag(bindings, allTags, ['cmd', 'start', 'run', 'control', 'open'], { writableOnly: true })
            || findMatchingTag(bindings, allTags, ['cmd', 'start', 'run']);
          draft.op = 'always';
          draft.actionType = 'operator_control';
          draft.partKey = '';
          draft.controlAction = 'toggle';
          draft.controlLabel = `Toggle ${node.label || 'Equipment'}`;
          draft.controlConfirmRequired = true;
        }

        const needsWriteBindingNote =
          preset === 'click_control' &&
          Boolean(draft.tagKey) &&
          !bindings.some((b) => (b.behaviorType === 'write_command' || b.writeGuard?.enabled === true) && b.tagKey === draft.tagKey);

        if (!draft.tagKey) {
          logicDraft = draft;
          renderNodeLogic(node, comp);
          toast?.(
            preset === 'click_control'
              ? 'Preset loaded into editor — pick a writable tag (with a write_command binding for SBO) and click Save.'
              : 'Preset loaded into editor — pick a real project tag and click Save.'
          );
          return;
        }

        const payload = buildRulePayloadFromDraft(draft, node.nodeId);
        const check = validateLogicRule(payload);
        if (!check.ok) {
          logicDraft = draft;
          renderNodeLogic(node, comp);
          toast?.(check.errors[0]?.message || 'Preset needs review before saving.');
          return;
        }
        await actions.upsertLogicRule?.(node.nodeId, payload);
        if (needsWriteBindingNote) {
          toast?.(`Note: "${draft.tagKey}" also needs a write_command binding in the Bindings tab for Two-Phase SBO execution.`);
        }
      });
    });

    // Rule card buttons (Toggle / Edit / Delete)
    bodyEl.querySelectorAll('[data-lg-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rule = allRules.find((r) => r.ruleId === btn.dataset.lgToggle);
        if (!rule) return;
        const body = rule.rule && typeof rule.rule === 'object' ? { ...rule.rule, ...rule } : { ...rule };
        body.enabled = rule.enabled === false;
        actions.upsertLogicRule?.(node.nodeId, body);
      });
    });

    bodyEl.querySelectorAll('[data-lg-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rule = allRules.find((r) => r.ruleId === btn.dataset.lgEdit);
        if (!rule) return;
        logicDraft = ruleToDraft(rule, node, comp, bindings, allTags);
        renderNodeLogic(node, comp);
        bodyEl.querySelector('#dsLgEditorBox')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    });

    bodyEl.querySelectorAll('[data-lg-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ruleId = btn.dataset.lgDel;
        if (logicDraft?.ruleId === ruleId) {
          logicDraft = createDefaultRuleDraft(node, comp, bindings, allTags);
        }
        actions.deleteLogicRule?.(node.nodeId, ruleId);
      });
    });

    bodyEl.querySelector('#dsLgNewRuleBtn')?.addEventListener('click', () => {
      logicDraft = createDefaultRuleDraft(node, comp, bindings, allTags);
      renderNodeLogic(node, comp);
      bodyEl.querySelector('#dsLgName')?.focus();
    });

    bodyEl.querySelector('#dsLgCancelEditBtn')?.addEventListener('click', () => {
      logicDraft = createDefaultRuleDraft(node, comp, bindings, allTags);
      renderNodeLogic(node, comp);
    });

    // Reactive form fields that change visible sub-inputs
    const reRenderOn = ['#dsLgCategory', '#dsLgTag', '#dsLgOp', '#dsLgCompOp', '#dsLgOp2', '#dsLgActionType', '#dsLgElseMode'];
    for (const sel of reRenderOn) {
      bodyEl.querySelector(sel)?.addEventListener('change', () => {
        readDraftFromLogicForm();
        if (sel === '#dsLgActionType') {
          const found = LOGIC_ACTION_TYPES.find((a) => a.id === logicDraft.actionType);
          if (found) logicDraft.category = found.cat;
        }
        renderNodeLogic(node, comp);
      });
    }

    const lgSearch = bodyEl.querySelector('#dsLgTagSearch');
    if (lgSearch) {
      lgSearch.addEventListener('input', () => {
        readDraftFromLogicForm();
        logicTagFilter = lgSearch.value;
        const pos = lgSearch.selectionStart;
        renderNodeLogic(node, comp);
        const next = bodyEl.querySelector('#dsLgTagSearch');
        if (next) {
          next.focus();
          next.setSelectionRange(pos, pos);
        }
      });
    }

    // Save Visual Rule button
    bodyEl.querySelector('#dsLgSaveRuleBtn')?.addEventListener('click', async () => {
      readDraftFromLogicForm();
      const errSlot = bodyEl.querySelector('#dsLgErrorSlot');
      if (logicDraft.op !== 'always' && !logicDraft.tagKey) {
        if (errSlot) errSlot.innerHTML = `<div class="ds-inline-error" style="margin-bottom:6px;">Select a Source Tag for the condition (or choose "Always").</div>`;
        return;
      }
      const payload = buildRulePayloadFromDraft(logicDraft, node.nodeId);
      const check = validateLogicRule(payload);
      if (!check.ok) {
        const msg = check.errors.map((e) => e.message).join(' ');
        if (errSlot) errSlot.innerHTML = `<div class="ds-inline-error" style="margin-bottom:6px;">${escHtml(msg)}</div>`;
        return;
      }
      if (typeof actions.upsertLogicRule !== 'function') {
        toast?.('Logic rule action is unavailable.');
        return;
      }
      await actions.upsertLogicRule(node.nodeId, payload);
      logicDraft = createDefaultRuleDraft(node, comp, bindings, allTags);
    });
  }

  // ==================== 6. LIVE OPERATOR FACEPLATE TAB (TWO-PHASE SBO) ====================
  function renderNodeFaceplate(node, comp) {
    const bindings = store.getNodeBindings(node.nodeId);
    const readBindings = bindings.filter((b) => b.behaviorType !== 'write_command');
    const writeBindings = bindings.filter((b) => b.behaviorType === 'write_command' || b.writeGuard?.enabled === true);
    const allTags = store.state.projectTags || [];
    const evalState = store.state.evaluatedNodes?.get?.(node.nodeId) || null;
    const nodeQual = evalState?.qualityState || 'GOOD';
    const evaluatedControls = evalState?.operatorControls || [];
    const logicControls = evaluatedControls.filter(
      (ctrl) => ctrl && ctrl.enabled !== false && !String(ctrl.id || '').endsWith(':write') && !ctrl.writeGuard
    );

    const resolveWriteBindingForControl = (ctrl) => {
      if (!ctrl) return null;
      if (ctrl.bindingId) {
        const byId = writeBindings.find((b) => b.bindingId === ctrl.bindingId);
        if (byId) return byId;
      }
      if (ctrl.tagKey) {
        const byTag = writeBindings.find((b) => b.tagKey === ctrl.tagKey);
        if (byTag) return byTag;
      }
      return null;
    };

    const assignedDevNames = getNodeDeviceIds(node)
      .map((id) => findDeviceById(id)?.name || id)
      .join(', ');

    bodyEl.innerHTML = `
      <div class="ds-faceplate-header">
        <div>
          <div style="font-size:12.5px;font-weight:700;color:var(--text-primary);">${escHtml(node.label || comp?.name || node.nodeId)}</div>
          <div class="ds-muted-note">${escHtml(comp?.name || 'Equipment')} · Device: <code>${escHtml(assignedDevNames || 'unassigned')}</code></div>
        </div>
        <div style="display:flex;gap:4px;align-items:center;">
          ${nodeQual !== 'GOOD' ? `<span class="ds-qual-pill ${escHtml(nodeQual === 'BAD' ? 'BAD' : 'UNCERTAIN')}">${escHtml(nodeQual)}</span>` : ''}
          <span class="ds-chip ${store.state.studioMode === 'live' ? 'ok' : ''}">${store.state.studioMode === 'live' ? 'LIVE' : 'PREVIEW'}</span>
        </div>
      </div>

      <div class="ds-section">
        <div class="ds-section-title"><span>Live Process Telemetry</span></div>
        ${
          readBindings.length === 0
            ? `<div class="ds-muted-note">No read telemetry bindings on this component.</div>`
            : `<div class="ds-fp-kpi-grid">
                ${readBindings
                  .map((b) => {
                    const live = store.state.liveValues.get(b.tagKey);
                    const qual = live?.quality || 'DISCONNECTED';
                    const isAlarm = b.behaviorType === 'alarm_blink' && live && isTagTruthy(live.value);
                    return `
                      <div class="ds-fp-kpi" style="${isAlarm ? 'border-color:var(--alarm-crit);' : ''}">
                        <div class="ds-fp-kpi-lbl" title="${escHtml(b.tagKey)}">${escHtml(b.roleKey || b.tagKey)}</div>
                        <div class="ds-fp-kpi-val" data-live-tag="${escHtml(b.tagKey)}">${escHtml(formatTelemetryValue(live))}</div>
                        <div style="margin-top:3px;"><span class="ds-qual-pill ${escHtml(qual)}" data-live-qual="${escHtml(b.tagKey)}">${escHtml(qual)}</span></div>
                      </div>
                    `;
                  })
                  .join('')}
              </div>`
        }
      </div>

      ${
        isStandaloneRuntime
          ? `
      <div class="ds-section">
        <div class="ds-section-title"><span>Live Operator Controls</span></div>
        ${
          writeBindings.length > 0
            ? `<div class="ds-fp-kpi-grid" style="margin-bottom:8px;">
                ${writeBindings
                  .map((b) => {
                    const live = store.state.liveValues.get(b.tagKey);
                    const qual = live?.quality || 'DISCONNECTED';
                    return `
                      <div class="ds-fp-kpi">
                        <div class="ds-fp-kpi-lbl" title="${escHtml(b.tagKey)}">${escHtml(b.roleKey || b.tagKey)}</div>
                        <div class="ds-fp-kpi-val" data-live-tag="${escHtml(b.tagKey)}">${escHtml(formatTelemetryValue(live))}</div>
                        <div style="margin-top:3px;"><span class="ds-qual-pill ${escHtml(qual)}" data-live-qual="${escHtml(b.tagKey)}">${escHtml(qual)}</span></div>
                      </div>
                    `;
                  })
                  .join('')}
              </div>`
            : ''
        }
        <div class="ds-muted-note" style="margin-bottom:8px;">
          Open the floating Live Control Faceplate to inspect device status and issue authorized operator commands.
        </div>
        <button type="button" class="ds-btn sm primary" style="width:100%;" data-ds-open-floating-fp="${escHtml(node.nodeId)}">
          Open Live Control Faceplate
        </button>
      </div>
          `
          : `
      <div class="ds-section">
        <div class="ds-section-title"><span>Protected Operator Controls (IEC 62443 Two-Phase SBO)</span></div>
        <div id="dsFpWriteFeedback"></div>
        ${
          writeBindings.length === 0 && logicControls.length === 0
            ? `<div class="ds-muted-note">${isOperatorOnly ? 'No writable control commands are bound to this component.' : 'No writable control commands bound. Add a <code>write_command</code> binding in the <strong>Bindings</strong> tab to enable Start/Stop or Setpoint writes.'}</div>`
            : writeBindings
                .map((b) => {
                  const mapping = allTags.find((m) => m.tag === b.tagKey);
                  const isBool = isBooleanTag(mapping, b);
                  const live = store.state.liveValues.get(b.tagKey);
                  const minLbl = b.writeGuard?.min !== undefined && b.writeGuard?.min !== null ? `Min ${b.writeGuard.min}` : '';
                  const maxLbl = b.writeGuard?.max !== undefined && b.writeGuard?.max !== null ? `Max ${b.writeGuard.max}` : '';
                  const boundsTxt = [minLbl, maxLbl].filter(Boolean).join(' · ');
                  return `
                    <div class="ds-fp-ctrl-box" data-ctrl-binding="${escHtml(b.bindingId)}">
                      <div class="ds-binding-top" style="margin-bottom:6px;">
                        <span class="ds-binding-tag">${escHtml(b.roleKey)} · <code>${escHtml(b.tagKey)}</code></span>
                        <span class="ds-binding-val" data-live-tag="${escHtml(b.tagKey)}">${escHtml(formatTelemetryValue(live))}</span>
                      </div>
                      ${
                        isBool
                          ? `<div style="display:flex;gap:5px;">
                              <button type="button" class="ds-btn sm ok" style="flex:1;" data-write-bool="true" data-bid="${escHtml(b.bindingId)}">START (1)</button>
                              <button type="button" class="ds-btn sm danger" style="flex:1;" data-write-bool="false" data-bid="${escHtml(b.bindingId)}">STOP (0)</button>
                              <button type="button" class="ds-btn sm" data-write-toggle="${escHtml(b.bindingId)}" title="Toggle Opposite State">Toggle</button>
                            </div>`
                          : `<div style="display:flex;gap:6px;">
                              <input type="number" step="any" class="ds-input sm" style="flex:1;" data-sp-input="${escHtml(b.bindingId)}" placeholder="Setpoint${boundsTxt ? ` (${escHtml(boundsTxt)})` : ''}" />
                              <button type="button" class="ds-btn sm primary" data-write-sp="${escHtml(b.bindingId)}">Send Setpoint</button>
                            </div>`
                      }
                      ${boundsTxt || b.writeGuard?.confirmRequired !== false ? `<div class="ds-muted-note" style="margin-top:4px;">${escHtml(boundsTxt)}${boundsTxt ? ' · ' : ''}Two-Phase SBO Protected</div>` : ''}
                    </div>
                  `;
                })
                .join('')
        }
        ${
          logicControls.length > 0
            ? `
              <div style="margin-top:8px;padding-top:7px;border-top:1px solid var(--border-hairline);">
                <div class="ds-section-title"><span>Scratch Logic Controls (${logicControls.length})</span></div>
                ${logicControls
                  .map((ctrl, cIdx) => {
                    const matched = resolveWriteBindingForControl(ctrl);
                    const displayTag = matched?.tagKey || ctrl.tagKey || '';
                    const live = displayTag ? store.state.liveValues.get(displayTag) : null;
                    const actMode = String(ctrl.controlAction || 'toggle').toLowerCase();
                    const btnCls = actMode === 'start' ? 'ok' : actMode === 'stop' ? 'danger' : 'primary';
                    const minVal = ctrl.min ?? matched?.writeGuard?.min;
                    const maxVal = ctrl.max ?? matched?.writeGuard?.max;
                    const boundsTxt = [
                      minVal !== undefined && minVal !== null ? `Min ${minVal}` : '',
                      maxVal !== undefined && maxVal !== null ? `Max ${maxVal}` : '',
                    ].filter(Boolean).join(' · ');
                    const defaultSp = ctrl.targetValue !== undefined && ctrl.targetValue !== null && Number.isFinite(Number(ctrl.targetValue))
                      ? String(ctrl.targetValue)
                      : '';
                    return `
                      <div class="ds-fp-ctrl-box" data-logic-ctrl-idx="${cIdx}">
                        <div class="ds-binding-top" style="margin-bottom:6px;">
                          <span class="ds-binding-tag">
                            ${escHtml(ctrl.label || actMode.toUpperCase())}
                            ${displayTag ? ` · <code>${escHtml(displayTag)}</code>` : ''}
                          </span>
                          ${displayTag ? `<span class="ds-binding-val" data-live-tag="${escHtml(displayTag)}">${escHtml(formatTelemetryValue(live))}</span>` : ''}
                        </div>
                        ${
                          matched
                            ? (
                                actMode === 'setpoint'
                                  ? `<div style="display:flex;gap:6px;">
                                      <input type="number" step="any" class="ds-input sm" style="flex:1;" data-lctrl-sp-input="${cIdx}" value="${escHtml(defaultSp)}" placeholder="Setpoint${boundsTxt ? ` (${escHtml(boundsTxt)})` : ''}" />
                                      <button type="button" class="ds-btn sm primary" data-lctrl-exec="${cIdx}">${escHtml(ctrl.label || 'Send Setpoint')}</button>
                                    </div>`
                                  : `<button type="button" class="ds-btn sm ${btnCls}" style="width:100%;" data-lctrl-exec="${cIdx}">${escHtml(ctrl.label || actMode.toUpperCase())}</button>`
                              )
                            : (
                                isOperatorOnly
                                  ? `<div class="ds-muted-note">Control binding is not configured for this equipment.</div>`
                                  : `<div>
                                      <div class="ds-muted-note" style="margin-bottom:5px;">Requires a guarded <code>write_command</code> binding for IEC 62443 Two-Phase SBO execution.</div>
                                      <button type="button" class="ds-btn sm warn" style="width:100%;" data-lctrl-bind="${cIdx}">Bind Writable Tag (SBO Required)</button>
                                    </div>`
                              )
                        }
                        ${matched ? `<div class="ds-muted-note" style="margin-top:4px;">${escHtml(actMode.toUpperCase())}${boundsTxt ? ` · ${escHtml(boundsTxt)}` : ''} · Two-Phase SBO Protected</div>` : ''}
                      </div>
                    `;
                  })
                  .join('')}
              </div>
            `
            : ''
        }
        <div id="dsFpSboSlot"></div>
      </div>
          `
      }
    `;

    if (isStandaloneRuntime) {
      bodyEl.querySelector('[data-ds-open-floating-fp]')?.addEventListener('click', () => {
        onOpenFloatingFaceplate?.(node.nodeId);
      });
      return;
    }

    const fbEl = bodyEl.querySelector('#dsFpWriteFeedback');
    const sboSlot = bodyEl.querySelector('#dsFpSboSlot');

    function updateSboCountdown() {
      if (!pendingSbo || !sboSlot.isConnected) {
        if (sboTimer) {
          clearInterval(sboTimer);
          sboTimer = null;
        }
        return;
      }
      const remMs = Math.max(0, (pendingSbo.expiresAt || 0) - Date.now());
      const cdEl = sboSlot.querySelector('#dsSboCountdown');
      const confirmBtn = sboSlot.querySelector('#dsSboConfirmBtn');
      if (remMs <= 0) {
        if (cdEl) cdEl.textContent = 'EXPIRED — select again';
        if (confirmBtn) confirmBtn.disabled = true;
        clearInterval(sboTimer);
        sboTimer = null;
      } else if (cdEl) {
        cdEl.textContent = `Expires in ${(remMs / 1000).toFixed(1)}s`;
      }
    }

    function renderSboPrompt() {
      if (sboTimer) {
        clearInterval(sboTimer);
        sboTimer = null;
      }
      if (!pendingSbo) {
        sboSlot.innerHTML = '';
        return;
      }
      const tokenShort = pendingSbo.sboToken ? `${String(pendingSbo.sboToken).slice(0, 10)}…` : 'local';
      const remSec = pendingSbo.expiresAt
        ? Math.max(0, (pendingSbo.expiresAt - Date.now()) / 1000).toFixed(1)
        : '15.0';

      sboSlot.innerHTML = `
        <div class="ds-sbo-box">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:4px;">
            <strong style="font-size:11px;">Two-Phase SBO Confirmation</strong>
            <span class="ds-badge" id="dsSboCountdown">Expires in ${escHtml(remSec)}s</span>
          </div>
          <div style="margin-bottom:4px;">
            Execute write <code>${escHtml(pendingSbo.tagKey)} = ${escHtml(JSON.stringify(pendingSbo.value))}</code> on live field device?
          </div>
          <div class="ds-muted-note" style="margin-bottom:6px;font-family:var(--font-mono);font-size:9.5px;">
            Server SBO Token: <code>${escHtml(tokenShort)}</code>
          </div>
          <div style="display:flex;gap:6px;">
            <button type="button" class="ds-btn sm warn" id="dsSboConfirmBtn" style="flex:1;">Confirm &amp; Execute</button>
            <button type="button" class="ds-btn sm" id="dsSboCancelBtn">Cancel</button>
          </div>
        </div>
      `;

      if (pendingSbo.expiresAt) {
        sboTimer = setInterval(updateSboCountdown, 250);
      }

      sboSlot.querySelector('#dsSboCancelBtn')?.addEventListener('click', () => {
        clearSboState();
        renderSboPrompt();
      });

      sboSlot.querySelector('#dsSboConfirmBtn')?.addEventListener('click', async () => {
        const req = pendingSbo;
        if (!req) return;
        if (req.expiresAt && req.expiresAt <= Date.now()) {
          fbEl.innerHTML = `<div class="ds-inline-error" style="margin-bottom:6px;">SBO token expired. Select the control action again.</div>`;
          clearSboState();
          renderSboPrompt();
          return;
        }
        clearSboState();
        renderSboPrompt();
        await executePhase2Write(req);
      });
    }

    async function selectPhase1Write(nodeId, bindingId, tagKey, value) {
      const selectFn = resolveSelectWriteFn();
      clearSboState();
      renderSboPrompt();

      if (!selectFn) {
        // Graceful fallback if selectProtectedWrite is not mounted in standalone test harnesses
        pendingSbo = { nodeId, bindingId, tagKey, value, sboToken: null, expiresAt: Date.now() + 15_000 };
        renderSboPrompt();
        return;
      }

      fbEl.innerHTML = `<div class="ds-muted-note" style="margin-bottom:6px;">Phase 1 (SELECT): Requesting server-authoritative SBO token…</div>`;
      try {
        const sel = await selectFn(store.state.scene.id, { nodeId, bindingId, value });
        fbEl.innerHTML = '';
        pendingSbo = {
          nodeId,
          bindingId,
          tagKey: sel.tagKey || tagKey,
          value: sel.value !== undefined ? sel.value : value,
          sboToken: sel.sboToken || null,
          expiresAt: Number(sel.expiresAt) || (Date.now() + (Number(sel.ttlMs) || 15_000)),
          ttlMs: Number(sel.ttlMs) || 15_000,
        };
        renderSboPrompt();
      } catch (err) {
        fbEl.innerHTML = `<div class="ds-inline-error" style="margin-bottom:6px;">${escHtml(err.message || 'SBO select rejected.')}</div>`;
      }
    }

    async function executePhase2Write(req) {
      const execFn = resolveExecuteWriteFn();
      if (!execFn) {
        fbEl.innerHTML = `<div class="ds-inline-error" style="margin-bottom:6px;">Protected write API is unavailable.</div>`;
        return;
      }
      fbEl.innerHTML = `<div class="ds-muted-note" style="margin-bottom:6px;">Phase 2 (OPERATE): Executing verified protected write…</div>`;
      try {
        const res = await execFn(store.state.scene.id, {
          nodeId: req.nodeId,
          bindingId: req.bindingId,
          value: req.value,
          confirmed: true,
          ...(req.sboToken ? { sboToken: req.sboToken } : {}),
        });
        fbEl.innerHTML = `<div class="ds-inline-ok" style="margin-bottom:6px;">Write verified (SBO): <code>${escHtml(res.tagKey)} = ${escHtml(JSON.stringify(res.value))}</code></div>`;
        toast?.(`Control write executed: ${res.tagKey} = ${res.value}`);
      } catch (err) {
        fbEl.innerHTML = `<div class="ds-inline-error" style="margin-bottom:6px;">${escHtml(err.message || 'Protected write failed.')}</div>`;
      }
    }

    bodyEl.querySelectorAll('[data-write-bool]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bid = btn.dataset.bid;
        const b = writeBindings.find((x) => x.bindingId === bid);
        if (!b) return;
        selectPhase1Write(node.nodeId, bid, b.tagKey, btn.dataset.writeBool === 'true');
      });
    });

    bodyEl.querySelectorAll('[data-write-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bid = btn.dataset.writeToggle;
        const b = writeBindings.find((x) => x.bindingId === bid);
        if (!b) return;
        const live = store.state.liveValues.get(b.tagKey);
        const nextBool = !(live && isTagTruthy(live.value));
        selectPhase1Write(node.nodeId, bid, b.tagKey, nextBool);
      });
    });

    bodyEl.querySelectorAll('[data-write-sp]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bid = btn.dataset.writeSp;
        const b = writeBindings.find((x) => x.bindingId === bid);
        const inp = bodyEl.querySelector(`[data-sp-input="${CSS.escape(bid)}"]`);
        if (!b || !inp || inp.value === '') return toast?.('Enter a numeric setpoint value.');
        selectPhase1Write(node.nodeId, bid, b.tagKey, Number(inp.value));
      });
    });

    bodyEl.querySelectorAll('[data-lctrl-exec]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.lctrlExec);
        const ctrl = logicControls[idx];
        const matched = resolveWriteBindingForControl(ctrl);
        if (!ctrl || !matched) return;
        const actMode = String(ctrl.controlAction || 'toggle').toLowerCase();
        let nextValue;
        if (actMode === 'setpoint') {
          const inp = bodyEl.querySelector(`[data-lctrl-sp-input="${idx}"]`);
          if (!inp || inp.value === '') return toast?.('Enter a numeric setpoint value.');
          nextValue = Number(inp.value);
        } else if (actMode === 'toggle') {
          const live = store.state.liveValues.get(matched.tagKey);
          nextValue = !(live && isTagTruthy(live.value));
        } else if (actMode === 'start' || actMode === 'momentary') {
          nextValue = ctrl.targetValue !== undefined && ctrl.targetValue !== '' ? ctrl.targetValue : true;
        } else if (actMode === 'stop') {
          nextValue = ctrl.targetValue !== undefined && ctrl.targetValue !== '' ? ctrl.targetValue : false;
        } else {
          nextValue = ctrl.targetValue !== undefined ? ctrl.targetValue : true;
        }
        selectPhase1Write(node.nodeId, matched.bindingId, matched.tagKey, nextValue);
      });
    });

    if (!isOperatorOnly) {
      bodyEl.querySelectorAll('[data-lctrl-bind]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.dataset.lctrlBind);
          const ctrl = logicControls[idx];
          if (!ctrl) return;
          const actMode = String(ctrl.controlAction || 'toggle').toLowerCase();
          pendingBindingPrefill = {
            nodeId: node.nodeId,
            tagKey: ctrl.tagKey || '',
            behaviorType: 'write_command',
            roleKey: actMode === 'setpoint' ? 'setpoint_cmd' : 'run_command',
          };
          if (store.state.studioMode === 'live') {
            toast?.('Switch to Edit mode to add a write_command binding in Tag Bindings.');
          }
          store.setInspectorTab('bindings');
        });
      });
    }

    if (pendingSbo && pendingSbo.nodeId === node.nodeId) {
      renderSboPrompt();
    }
  }

  // ==================== ZERO-RE-RENDER LIVE TELEMETRY PATCH ====================
  function patchLiveValues(dirtyMap) {
    if (disposed || !dirtyMap || dirtyMap.size === 0) return;
    for (const [tagKey, entry] of dirtyMap.entries()) {
      const valEls = bodyEl.querySelectorAll(`[data-live-tag="${CSS.escape(tagKey)}"]`);
      const formatted = formatTelemetryValue(entry);
      valEls.forEach((el) => {
        el.textContent = formatted;
      });
      const qualEls = bodyEl.querySelectorAll(`[data-live-qual="${CSS.escape(tagKey)}"]`);
      const qual = entry.quality || 'DISCONNECTED';
      qualEls.forEach((el) => {
        el.textContent = qual;
        el.className = `ds-qual-pill ${qual}`;
      });
    }

    // Live-patch Scratch Logic rule condition status pills without re-rendering form inputs
    if (store.state.inspectorTab === 'logic' && store.state.selectedNodeId) {
      const rules = getNodeRulesSafe(store, store.state.selectedNodeId);
      for (const r of rules) {
        const pill = bodyEl.querySelector(`[data-rule-eval="${CSS.escape(r.ruleId)}"]`);
        if (!pill) continue;
        const st = evaluateRuleLiveStatus(r, store.state.liveValues);
        pill.textContent = st.label;
        pill.className = `ds-qual-pill ${st.cls}`;
      }
    }
  }

  function patchEvaluatedNodes(evaluatedMap) {
    if (disposed || !evaluatedMap || !store.state.selectedNodeId) return;
    if (store.state.inspectorTab === 'logic') {
      const rules = getNodeRulesSafe(store, store.state.selectedNodeId);
      for (const r of rules) {
        const pill = bodyEl.querySelector(`[data-rule-eval="${CSS.escape(r.ruleId)}"]`);
        if (!pill) continue;
        const st = evaluateRuleLiveStatus(r, store.state.liveValues);
        pill.textContent = st.label;
        pill.className = `ds-qual-pill ${st.cls}`;
      }
    }
  }

  tabsEl.addEventListener('click', (ev) => {
    const tabBtn = ev.target.closest('[data-tab]');
    if (!tabBtn) return;
    clearSboState();
    store.setInspectorTab(tabBtn.dataset.tab);
  });

  const unsubs = [
    store.on('scene', render),
    store.on('selection', () => {
      clearSboState();
      render();
    }),
    store.on('studioMode', render),
    store.on('validation', render),
    store.on('revisions', render),
    store.on('components', render),
    store.on('comm', render),
    store.on('feature', render),
    store.on('syncMode', () => {
      if (store.state.inspectorTab === 'properties') render();
    }),
    store.on('autoSync2d3d', () => {
      if (store.state.inspectorTab === 'properties') render();
    }),
  ];

  render();

  return {
    render,
    patchLiveValues,
    patchEvaluatedNodes,
    dispose() {
      disposed = true;
      clearSboState();
      closeQuickDeviceModal();
      closeAddCatalogTagsModal();
      unsubs.forEach((u) => u());
    },
  };
}
