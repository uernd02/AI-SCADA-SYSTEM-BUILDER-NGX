// Build Design (2D/3D Studio) — Workbench Shell & Module Lifecycle
// Exports renderModule(pane, ctx) and unmountModule(pane).

import { validateLogicRule } from '../domain/behaviorEngine.js';
import { createStudioApi } from './api.js';
import { openAutoBuildModal } from './autoBuildModal.js';
import { createCanvas2D } from './canvas2d.js';
import { openFaceplateConfiguratorModal } from './faceplateConfigurator.js';
import { createFaceplateModalManager } from './faceplateModal.js';
import { createInspectorPanel } from './inspectorPanel.js';
import { createLibraryPanel } from './libraryPanel.js';
import { createLivePatcher } from './livePatcher.js';
import {
  createStudioStore,
  escHtml,
  getNodeDeviceIds,
  normalizePortMediumToEdgeMedium,
  sync2dTo3d,
} from './store.js';
import { createZoneCardsView } from './zoneCardsView.js';
import { mountStudioWorkspace } from '../workspace/index.js';
import { createLegendOverlay } from '../workspace/presentation/legendOverlay.js';

const STYLE_LINK_ID = 'ds-studio-styles-link';
const DISPLAY_PROFILE_STYLE_ID = 'ds-display-profile-styles-link';
const mountedInstances = new WeakMap();
// Track active instances in a Set as well so exported setActiveZone(zoneId) works without a pane reference
const activeInstances = new Set();

// Aligned 1:1 with modules/display-profile/domain/screenPresets.js so fallback profiles never drift
const FALLBACK_DISPLAY_PROFILE = Object.freeze({
  presetId: 'fhd_1080',
  width: 1920,
  height: 1080,
  aspectRatio: '16:9',
  fitMode: 'contain',
  inputProfile: 'desktop',
  minReadableFontPx: 11,
  autoCollapseSidebarBelowPx: 1280,
  showSafeFrame: true,
});

const FALLBACK_SCREEN_PRESETS = Object.freeze([
  Object.freeze({ id: 'fhd_1080', label: 'Full HD Control Room', width: 1920, height: 1080, aspectRatio: '16:9', recommended: true }),
  Object.freeze({ id: 'hd_1366', label: 'Industrial Panel PC / Laptop', width: 1366, height: 768, aspectRatio: '16:9', recommended: false }),
  Object.freeze({ id: 'wxga_1280', label: 'Widescreen Panel PC', width: 1280, height: 800, aspectRatio: '16:10', recommended: false }),
  Object.freeze({ id: 'sxga_1280', label: 'Classic HMI Touch Panel', width: 1280, height: 1024, aspectRatio: '5:4', recommended: false }),
  Object.freeze({ id: 'xga_1024', label: 'Compact Floor Touch HMI', width: 1024, height: 768, aspectRatio: '4:3', recommended: false }),
  Object.freeze({ id: 'qhd_1440', label: 'QHD Control Monitor', width: 2560, height: 1440, aspectRatio: '16:9', recommended: false }),
  Object.freeze({ id: 'uhd_4k', label: '4K Control Room Video Wall', width: 3840, height: 2160, aspectRatio: '16:9', recommended: false }),
  Object.freeze({ id: 'custom', label: 'Custom Resolution', width: 0, height: 0, aspectRatio: 'custom', recommended: false }),
]);

function computeSimpleAspectLabel(w, h) {
  const width = Math.max(1, Math.round(Number(w) || 1920));
  const height = Math.max(1, Math.round(Number(h) || 1080));
  const gcd = (a, b) => (b === 0 ? a : gcd(b, a % b));
  const g = gcd(width, height);
  const rw = Math.round(width / g);
  const rh = Math.round(height / g);
  if (rw === 64 && rh === 27) return '21:9';
  if (rw === 683 && rh === 384) return '16:9';
  if (rw === 8 && rh === 5) return '16:10';
  return rw <= 32 && rh <= 32 ? `${rw}:${rh}` : `${(width / height).toFixed(2)}:1`;
}

function formatDisplayRatioButtonLabel(profile) {
  const p = profile && typeof profile === 'object' ? profile : FALLBACK_DISPLAY_PROFILE;
  const w = Math.round(Number(p.width) || 1920);
  const h = Math.round(Number(p.height) || 1080);
  const ratio = p.aspectRatio || computeSimpleAspectLabel(w, h);
  return `${ratio} · ${w}×${h}`;
}

function ensureDisplayProfileStylesLoaded(basePrefix = '/modules/display-profile') {
  if (typeof document === 'undefined') return;
  const normalizedPrefix = String(basePrefix || '/modules/display-profile').replace(/\/+$/, '');
  const targetHref = `${normalizedPrefix}/presentation/styles.css`;
  const existing = document.getElementById(DISPLAY_PROFILE_STYLE_ID);
  if (existing) {
    // Keep stylesheet href aligned with whichever mount prefix actually resolved (builder vs standalone)
    if (existing.getAttribute('href') !== targetHref) {
      existing.href = targetHref;
    }
    return;
  }
  const link = document.createElement('link');
  link.id = DISPLAY_PROFILE_STYLE_ID;
  link.rel = 'stylesheet';
  link.href = targetHref;
  document.head.appendChild(link);
}

// Optional dynamic import of decoupled display-profile UI (zero hard dependency!)
async function tryLoadDisplayRatioModalModule() {
  const prefixes = ['/modules/display-profile', '/display-profile'];
  for (const prefix of prefixes) {
    try {
      const mod = await import(`${prefix}/presentation/displayRatioModal.js`);
      if (typeof mod?.openDisplayRatioModal === 'function') {
        ensureDisplayProfileStylesLoaded(prefix);
        return mod;
      }
    } catch {
      // Optional module unavailable at this prefix; try next path or clean fallback
    }
  }
  return null;
}

async function tryLoadScreenFrameOverlayModule() {
  const prefixes = ['/modules/display-profile', '/display-profile'];
  for (const prefix of prefixes) {
    try {
      const mod = await import(`${prefix}/presentation/screenFrameOverlay.js`);
      if (typeof mod?.createScreenFrameOverlay === 'function') {
        ensureDisplayProfileStylesLoaded(prefix);
        return mod;
      }
    } catch {
      // Optional module unavailable at this prefix; use clean built-in fallback overlay
    }
  }
  return null;
}

function createFallbackSafeFrameOverlay(hostEl, initialProfile) {
  let profile = { ...FALLBACK_DISPLAY_PROFILE, ...(initialProfile || {}) };
  let visible = Boolean(profile.showSafeFrame);

  const overlayEl = document.createElement('div');
  overlayEl.className = 'ds-safe-frame-overlay';
  overlayEl.setAttribute('aria-hidden', 'true');
  const rectEl = document.createElement('div');
  rectEl.className = 'ds-safe-frame-rect';
  const badgeEl = document.createElement('div');
  badgeEl.className = 'ds-safe-frame-badge';
  rectEl.appendChild(badgeEl);
  overlayEl.appendChild(rectEl);
  hostEl.appendChild(overlayEl);

  function layout() {
    overlayEl.style.display = visible ? 'block' : 'none';
    if (!visible) return;
    const hostW = hostEl.clientWidth || 1280;
    const hostH = hostEl.clientHeight || 720;
    const tw = Number(profile.width) || 1920;
    const th = Number(profile.height) || 1080;
    const scale = Math.min(hostW / tw, hostH / th);
    const sw = Math.max(80, Math.round(tw * scale));
    const sh = Math.max(60, Math.round(th * scale));
    const lx = Math.max(0, Math.round((hostW - sw) / 2));
    const ly = Math.max(0, Math.round((hostH - sh) / 2));
    rectEl.style.left = `${lx}px`;
    rectEl.style.top = `${ly}px`;
    rectEl.style.width = `${sw}px`;
    rectEl.style.height = `${sh}px`;
    const ratio = profile.aspectRatio || computeSimpleAspectLabel(tw, th);
    const fitLbl = String(profile.fitMode || 'contain').toUpperCase();
    badgeEl.textContent = `${tw} × ${th} · ${ratio} · ${fitLbl}`;
  }

  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(layout) : null;
  ro?.observe(hostEl);
  layout();

  return {
    update(nextProfile) {
      profile = { ...FALLBACK_DISPLAY_PROFILE, ...(nextProfile || {}) };
      if (typeof nextProfile?.showSafeFrame === 'boolean') visible = nextProfile.showSafeFrame;
      layout();
    },
    setVisible(flag) {
      visible = Boolean(flag);
      layout();
    },
    dispose() {
      ro?.disconnect();
      overlayEl.remove();
    },
  };
}

function createNoopViewport3D() {
  return {
    render() {},
    resize() {},
    framePlant() {},
    patchLiveTags() {},
    patchEvaluatedNodes() {},
    enterPlant() {},
    exitWalk() {},
    isWalking() { return false; },
    dispose() {},
  };
}

const VIEW_MODE_LABELS = Object.freeze({
  '2d': 'Only 2D',
  '3d': 'Only 3D',
  split: '2D + 3D Split',
});

const FEATURE_MODE_LABELS = Object.freeze({
  '2d': '2D Only',
  '3d': '3D Only',
  both: '2D + 3D',
});

function edgeMediumToTemplateMedium(medium) {
  const m = String(medium || 'fluid').trim().toLowerCase();
  if (m === 'power') return 'electrical';
  if (m === 'steam') return 'thermal';
  if (m === 'fluid' || m === 'air' || m === 'signal') return m;
  return 'generic';
}

function inferBehaviorForRole(roleKey) {
  const r = String(roleKey || '').toLowerCase();
  if (r.includes('alarm') || r.includes('fault') || r.includes('trip')) return 'alarm_blink';
  if (r.includes('level') || r.includes('fill')) return 'liquid_fill';
  if (r.includes('rpm') || r.includes('speed')) return 'rotate_rpm';
  if (r.includes('cmd') || r.includes('command') || r.includes('setpoint')) return 'write_command';
  if (r.includes('run') || r.includes('status') || r.includes('state') || r.includes('open') || r.includes('closed')) {
    return 'color_state';
  }
  return 'value_badge';
}

function convertTemplateActionToNative(rawAct, bindingsMap) {
  if (!rawAct || typeof rawAct !== 'object') return [];
  const type = String(rawAct.type || '').trim();
  const partKey = String(rawAct.partKey || '').trim();
  const resolveTag = (role) => (role && bindingsMap?.[role] ? String(bindingsMap[role]) : '');
  const srcTag = String(rawAct.tagKey || resolveTag(rawAct.sourceTagRole) || '');

  if (type === 'set_part_fill') {
    const rawOrient = String(rawAct.orientation || 'vertical').trim().toLowerCase();
    const orientation = ['horizontal', 'vertical', 'arc'].includes(rawOrient) ? rawOrient : 'vertical';
    return [{
      type: 'liquid_fill',
      partKey,
      ...(srcTag ? { tagKey: srcTag } : {}),
      min: Number.isFinite(Number(rawAct.min)) ? Number(rawAct.min) : 0,
      max: Number.isFinite(Number(rawAct.max)) ? Number(rawAct.max) : 100,
      orientation,
      ...(rawAct.color ? { color: rawAct.color } : {}),
    }];
  }
  if (type === 'blink_part') {
    const intervalMs = Number(rawAct.intervalMs);
    const rateHz = Number.isFinite(intervalMs) && intervalMs > 0
      ? Math.max(0.5, Math.min(5, Math.round((1000 / intervalMs) * 10) / 10))
      : 2;
    return [{
      type: 'alarm_blink',
      partKey,
      active: true,
      color: rawAct.color || '#ef4444',
      severity: rawAct.severity || 'critical',
      rateHz,
    }];
  }
  if (type === 'pulse_part') {
    const intervalMs = Number(rawAct.intervalMs);
    const rateHz = Number.isFinite(intervalMs) && intervalMs > 0
      ? Math.max(0.5, Math.min(5, Math.round((1000 / intervalMs) * 10) / 10))
      : (Number.isFinite(Number(rawAct.rateHz)) ? Number(rawAct.rateHz) : 1.5);
    return [{
      type: 'alarm_blink',
      partKey,
      active: true,
      color: rawAct.color || '#22c55e',
      severity: rawAct.severity || 'low',
      rateHz,
      ...(rawAct.message ? { message: String(rawAct.message) } : {}),
    }];
  }
  if (type === 'emit_alarm') {
    const rawSev = String(rawAct.severity || 'critical').trim().toLowerCase();
    const severity = ['critical', 'high', 'medium', 'low'].includes(rawSev) ? rawSev : 'critical';
    const sevColors = {
      critical: '#ef4444',
      high: '#f97316',
      medium: '#eab308',
      low: '#38bdf8',
    };
    return [{
      type: 'alarm_blink',
      partKey,
      active: true,
      color: rawAct.color || sevColors[severity] || '#ef4444',
      severity,
      rateHz: Number.isFinite(Number(rawAct.rateHz)) ? Number(rawAct.rateHz) : 2,
      ...(rawAct.message ? { message: String(rawAct.message) } : {}),
    }];
  }
  if (type === 'set_part_color') {
    return [{
      type: 'color_state',
      partKey,
      color: rawAct.color || '#64748b',
    }];
  }
  if (type === 'rotate_part') {
    const hasSrcTag = Boolean(srcTag);
    const scaleNum = Number(rawAct.scale);
    const rpm = Number.isFinite(Number(rawAct.speedRpm)) ? Number(rawAct.speedRpm) : 120;
    const act = {
      type: 'rotate_rpm',
      partKey,
      axis: rawAct.axis || 'auto',
      maxRpm: Math.max(1800, Math.abs(rpm)),
    };
    if (hasSrcTag) {
      act.tagKey = srcTag;
      act.valueExpr = Number.isFinite(scaleNum) && scaleNum !== 1
        ? { kind: 'binary', op: '*', left: { kind: 'tag', tagKey: srcTag }, right: { kind: 'const', value: scaleNum } }
        : { kind: 'tag', tagKey: srcTag };
    } else {
      act.rpm = rpm;
    }
    const out = [act];
    if (rawAct.color) {
      out.push({ type: 'color_state', partKey, color: rawAct.color });
    }
    return out;
  }
  if (type === 'stop_part') {
    const out = [{
      type: 'rotate_rpm',
      partKey,
      axis: rawAct.axis || 'auto',
      rpm: 0,
      maxRpm: 1800,
    }];
    if (rawAct.color) {
      out.push({ type: 'color_state', partKey, color: rawAct.color });
    }
    return out;
  }
  if (type === 'set_part_needle') {
    const minDeg = Number.isFinite(Number(rawAct.minDeg)) ? Number(rawAct.minDeg) : -120;
    const maxDeg = Number.isFinite(Number(rawAct.maxDeg)) ? Number(rawAct.maxDeg) : 120;
    const min = Number.isFinite(Number(rawAct.min)) ? Number(rawAct.min) : 0;
    const max = Number.isFinite(Number(rawAct.max)) ? Number(rawAct.max) : 100;
    const out = [{
      type: 'rotate_angle',
      partKey,
      axis: rawAct.axis || 'z',
      ...(srcTag ? { tagKey: srcTag, valueExpr: { kind: 'tag', tagKey: srcTag } } : {}),
      minDeg,
      maxDeg,
      min,
      max,
    }];
    if (rawAct.color) {
      out.push({ type: 'color_state', partKey, color: rawAct.color });
    }
    return out;
  }
  if (type === 'set_part_angle') {
    const hasFixedAngle = rawAct.angleDeg !== undefined && Number.isFinite(Number(rawAct.angleDeg));
    const fixedDeg = hasFixedAngle ? Number(rawAct.angleDeg) : null;
    const act = {
      type: 'rotate_angle',
      partKey,
      axis: rawAct.axis || 'z',
      minDeg: Number.isFinite(Number(rawAct.minDeg)) ? Number(rawAct.minDeg) : (hasFixedAngle ? Math.min(0, fixedDeg) : 0),
      maxDeg: Number.isFinite(Number(rawAct.maxDeg)) ? Number(rawAct.maxDeg) : (hasFixedAngle ? Math.max(90, fixedDeg) : 90),
      min: Number.isFinite(Number(rawAct.min)) ? Number(rawAct.min) : 0,
      max: Number.isFinite(Number(rawAct.max)) ? Number(rawAct.max) : 100,
    };
    if (srcTag && !hasFixedAngle) {
      act.tagKey = srcTag;
      act.valueExpr = { kind: 'tag', tagKey: srcTag };
    } else if (hasFixedAngle) {
      act.angleDeg = fixedDeg;
    }
    const out = [act];
    if (rawAct.color) {
      out.push({ type: 'color_state', partKey, color: rawAct.color });
    }
    return out;
  }
  if (type === 'set_part_visibility' || type === 'visibility_toggle') {
    return [{
      type: 'visibility_toggle',
      partKey,
      visible: rawAct.visible !== false,
    }];
  }
  if (type === 'flow_animate') {
    return [{
      type: 'flow_animate',
      partKey,
      active: rawAct.active !== false,
      speed: Number.isFinite(Number(rawAct.speed)) ? Number(rawAct.speed) : 1,
    }];
  }
  // Pass through already-native actions if recognized
  if ([
    'rotate_rpm', 'rotate_angle', 'translate', 'scale',
    'color_state', 'liquid_fill', 'alarm_blink', 'value_badge', 'text_display', 'operator_control',
  ].includes(type)) {
    return [{ ...rawAct, ...(srcTag && !rawAct.tagKey ? { tagKey: srcTag } : {}) }];
  }
  return [];
}

function remapRuleActionBindingIds(actions, bindingIdMap) {
  if (!Array.isArray(actions) || !bindingIdMap || bindingIdMap.size === 0) return actions;
  return actions.map((a) => {
    if (a && typeof a === 'object' && a.bindingId && bindingIdMap.has(String(a.bindingId))) {
      return { ...a, bindingId: bindingIdMap.get(String(a.bindingId)) };
    }
    return a;
  });
}

function remapNativeRuleIds(candidate, mappedNodeId, uid, idx, bindingIdMap) {
  const origRuleId = String(candidate.ruleId || candidate.id || `rule_${mappedNodeId}_${idx}`);
  const remapped = {
    ...candidate,
    ruleId: `${origRuleId}_${uid}`,
    nodeId: mappedNodeId,
  };
  if (Array.isArray(remapped.actions)) {
    remapped.actions = remapRuleActionBindingIds(remapped.actions, bindingIdMap);
  }
  if (Array.isArray(remapped.branches)) {
    remapped.branches = remapped.branches.map((br) => (
      br && typeof br === 'object'
        ? { ...br, actions: remapRuleActionBindingIds(br.actions, bindingIdMap) }
        : br
    ));
  }
  return remapped;
}

function convertTemplateRuleToNative(rawRule, nodeId, bindingsMap, idx, uid, bindingIdMap) {
  if (!rawRule || typeof rawRule !== 'object') return null;

  // Losslessly unwrap native rule saved from Design Studio
  if (rawRule.action?.type === 'native_behavior_rule' && rawRule.action?.rule) {
    const candidate = remapNativeRuleIds(rawRule.action.rule, nodeId, uid, idx, bindingIdMap);
    const check = validateLogicRule(candidate);
    return check.ok ? check.rule : null;
  }

  // Already native Scratch behavior rule
  if (Array.isArray(rawRule.branches) || Array.isArray(rawRule.actions)) {
    const candidate = remapNativeRuleIds(rawRule, nodeId, uid, idx, bindingIdMap);
    const check = validateLogicRule(candidate);
    return check.ok ? check.rule : null;
  }

  // Convert starter template shorthand { trigger, action, elseAction }
  const trigger = rawRule.trigger || {};
  const primaryActions = convertTemplateActionToNative(rawRule.action, bindingsMap);
  const elseActions = rawRule.elseAction ? convertTemplateActionToNative(rawRule.elseAction, bindingsMap) : [];
  if (primaryActions.length === 0) return null;

  const firstCat = primaryActions[0]?.type?.startsWith('rotate') || primaryActions[0]?.type === 'flow_animate'
    ? 'motion'
    : 'looks';

  const origRuleId = String(rawRule.id || rawRule.ruleId || `rule_${idx + 1}`);
  const mappedRuleId = `${origRuleId}_${uid}`;

  let candidate;
  if (trigger.type === 'condition' && (trigger.tagRole || trigger.tagKey)) {
    const tagKey = (trigger.tagRole && bindingsMap?.[trigger.tagRole]) || trigger.tagKey || trigger.tagRole;
    const opMap = { '==': '==', '===': '==', '!=': '!=', '!==': '!=', '>': '>', '>=': '>=', '<': '<', '<=': '<=' };
    const op = opMap[String(trigger.operator || '==')] || '==';
    const branches = [
      {
        else: false,
        when: {
          kind: 'binary',
          op,
          left: { kind: 'tag', tagKey: String(tagKey) },
          right: { kind: 'const', value: trigger.value !== undefined ? trigger.value : true },
        },
        actions: primaryActions,
      },
    ];
    if (elseActions.length > 0) {
      branches.push({ else: true, when: null, actions: elseActions });
    }
    candidate = {
      ruleId: mappedRuleId,
      nodeId,
      name: rawRule.name || `Rule ${idx + 1}`,
      category: 'control',
      triggerEvent: 'on_tag_change',
      enabled: rawRule.enabled !== false,
      sortOrder: idx,
      branches,
      actions: [],
    };
  } else {
    candidate = {
      ruleId: mappedRuleId,
      nodeId,
      name: rawRule.name || `Rule ${idx + 1}`,
      category: firstCat,
      triggerEvent: 'on_tag_change',
      enabled: rawRule.enabled !== false,
      sortOrder: idx,
      branches: [],
      actions: primaryActions,
    };
  }

  const check = validateLogicRule(candidate);
  return check.ok ? check.rule : null;
}

function buildBlueprintFromPlantTemplate(tpl, store, options = {}) {
  const activeZone = options.activeZone !== undefined
    ? options.activeZone
    : (store?.getActiveZone?.() || null);
  const isZoneScoped = Boolean(activeZone && activeZone.layerId);
  const replaceZoneOnly = Boolean(options.replaceZoneOnly);
  // Unique token ensures multiple zones can import the same template without node/edge/binding/rule PK collisions
  const zoneTag = isZoneScoped
    ? String(activeZone.zoneKey || activeZone.zoneId || 'z').replace(/[^a-z0-9]/gi, '').slice(0, 6)
    : '';
  const uid = `${zoneTag ? `${zoneTag}_` : ''}${Date.now().toString(36).slice(-4)}${Math.random().toString(36).slice(2, 7)}`;
  const graph = tpl?.template && typeof tpl.template === 'object' ? tpl.template : tpl || {};
  const rawLayers = Array.isArray(graph.layers) && graph.layers.length > 0
    ? graph.layers
    : [{ id: 'process', layerKey: 'process', name: 'Process Floor', elevationM: 0, visible: true }];

  const layerIdMap = new Map();
  const usedLayerKeys = new Set();
  const layers = isZoneScoped
    ? [] // NEVER replace scene_layers when authoring inside an individual zone
    : rawLayers.map((l, idx) => {
        const origLayerId = String(l.id || `layer_${idx + 1}`);
        const baseKey = String(l.layerKey || l.id || `floor_${idx + 1}`).trim() || `floor_${idx + 1}`;
        const layerKey = usedLayerKeys.has(baseKey) ? `${baseKey}_${idx + 1}` : baseKey;
        usedLayerKeys.add(layerKey);
        const mappedLayerId = `${origLayerId}_${uid}`;
        layerIdMap.set(origLayerId, mappedLayerId);
        if (!layerIdMap.has(layerKey)) layerIdMap.set(layerKey, mappedLayerId);
        return {
          id: mappedLayerId,
          layerKey,
          name: l.name || l.id || `Layer ${idx + 1}`,
          elevationM: Number.isFinite(Number(l.elevationM)) ? Number(l.elevationM) : 0,
          visible: l.visible !== false,
          sortOrder: idx,
        };
      });
  const zoneTargetLayer = isZoneScoped ? (store?.getLayer?.(activeZone.layerId) || null) : null;
  const defaultLayerId = isZoneScoped ? activeZone.layerId : layers[0].id;
  const layerById = new Map(layers.map((l) => [l.id, l]));
  const defaultLayerObj = isZoneScoped
    ? (zoneTargetLayer || { id: activeZone.layerId, elevationM: 0 })
    : layers[0];

  const rawNodes = Array.isArray(graph.nodes) ? graph.nodes : [];

  // When loading into a specific zone, offset imported nodes cleanly so they never overlap other zones in Main View
  let zoneDx2d = 0;
  let zoneDx3d = 0;
  if (isZoneScoped && rawNodes.length > 0) {
    const allExisting = Array.isArray(store?.state?.scene?.nodes) ? store.state.scene.nodes : [];
    const preservedNodes = replaceZoneOnly
      ? allExisting.filter((n) => n.layerId !== activeZone.layerId && n.zoneId !== activeZone.zoneId)
      : allExisting;
    const zones = store?.getZones?.() || [];
    const zoneIdx = Math.max(0, zones.findIndex((z) => z.zoneId === activeZone.zoneId));

    const minTplX2d = Math.min(
      ...rawNodes.map((n) => (n?.pos2d && typeof n.pos2d === 'object' ? (Number(n.pos2d.x) || 0) : (Number.isFinite(Number(n?.x)) ? Number(n.x) : 100)))
    );
    const minTplX3d = Math.min(
      ...rawNodes.map((n) => {
        if (Array.isArray(n?.transform3d?.position)) return Number(n.transform3d.position[0]) || 0;
        if (Array.isArray(n?.position3d)) return Number(n.position3d[0]) || 0;
        if (n?.position3d && typeof n.position3d === 'object') return Number(n.position3d.x) || 0;
        const p2x = n?.pos2d && typeof n.pos2d === 'object' ? (Number(n.pos2d.x) || 0) : (Number.isFinite(Number(n?.x)) ? Number(n.x) : 100);
        return Math.round(((p2x + 60 - 500) / 40) * 100) / 100;
      })
    );

    if (preservedNodes.length > 0) {
      const maxRight2d = Math.max(
        ...preservedNodes.map((n) => (Number(n?.pos2d?.x) || 0) + (Number(n?.pos2d?.width) || 120))
      );
      const maxX3d = Math.max(
        ...preservedNodes.map((n) => Number(n?.transform3d?.position?.[0]) || 0)
      );
      zoneDx2d = Math.max(0, Math.round(maxRight2d + 220 - minTplX2d));
      zoneDx3d = Math.max(0, Math.round((maxX3d + 16 - minTplX3d) * 100) / 100);
    } else if (zoneIdx > 0) {
      zoneDx2d = zoneIdx * 1100;
      zoneDx3d = zoneIdx * 24;
    }
  }
  const nodeIdMap = new Map();
  const nodes = [];
  const bindings = [];
  const logicRules = [];
  const bindingIdMap = new Map();
  const bindingsMapByNodeId = new Map(); // mappedNodeId -> { roleKey: tagKey }

  const projectDevices = Array.isArray(store?.state?.projectDevices) ? store.state.projectDevices : [];
  const projectDevById = new Map();
  const projectDevByDevId = new Map();
  const projectDevByNameLower = new Map();
  for (const d of projectDevices) {
    if (!d || typeof d !== 'object') continue;
    const canonicalId = String(d.id ?? d.deviceId ?? '').trim();
    if (!canonicalId) continue;
    if (d.id !== undefined && d.id !== null) {
      const k = String(d.id).trim();
      if (k && !projectDevById.has(k)) projectDevById.set(k, canonicalId);
    }
    if (d.deviceId !== undefined && d.deviceId !== null) {
      const k = String(d.deviceId).trim();
      if (k && !projectDevByDevId.has(k)) projectDevByDevId.set(k, canonicalId);
    }
    if (d.name) {
      const k = String(d.name).trim().toLowerCase();
      if (k && !projectDevByNameLower.has(k)) projectDevByNameLower.set(k, canonicalId);
    }
  }
  const matchProjectDeviceId = (rawRef) => {
    const key = String(rawRef ?? '').trim();
    if (!key || projectDevices.length === 0) return null;
    return (
      projectDevById.get(key) ||
      projectDevByDevId.get(key) ||
      projectDevByNameLower.get(key.toLowerCase()) ||
      null
    );
  };

  // Pass 1: Create remapped nodes & nodeId lookup map
  rawNodes.forEach((n, idx) => {
    const origNodeId = String(n.nodeId || n.id || `node_tpl_${idx + 1}`);
    const mappedNodeId = `${origNodeId}_${uid}`;
    nodeIdMap.set(origNodeId, mappedNodeId);
    bindingsMapByNodeId.set(mappedNodeId, {});

    const comp = store.getComponent(n.componentId);
    const resolvedCompId = comp?.id || n.componentId;
    const rawLayerRef = String(n.layerId || n.layer || '');
    // When authoring inside a zone, force every imported node strictly onto activeZone.layerId
    const layerId = isZoneScoped ? activeZone.layerId : (layerIdMap.get(rawLayerRef) || defaultLayerId);
    const layerObj = isZoneScoped ? defaultLayerObj : (layerById.get(layerId) || defaultLayerObj);

    const pos2d = n.pos2d && typeof n.pos2d === 'object'
      ? {
        x: Math.round((Number(n.pos2d.x) || 0) + zoneDx2d),
        y: Number(n.pos2d.y) || 0,
        width: Number(n.pos2d.width) || Number(comp?.defaultWidth) || 120,
        height: Number(n.pos2d.height) || Number(comp?.defaultHeight) || 90,
        rotation: Number(n.pos2d.rotation) || 0,
      }
      : {
        x: Math.round((Number.isFinite(Number(n.x)) ? Number(n.x) : 100) + zoneDx2d),
        y: Number.isFinite(Number(n.y)) ? Number(n.y) : 100,
        width: Number(n.width) || Number(comp?.defaultWidth) || 120,
        height: Number(n.height) || Number(comp?.defaultHeight) || 90,
        rotation: Number(n.rotation) || 0,
      };

    let transform3d;
    if (n.transform3d && typeof n.transform3d === 'object') {
      const basePos = Array.isArray(n.transform3d.position) ? n.transform3d.position : [0, 0, 0];
      transform3d = {
        ...n.transform3d,
        position: [
          Math.round(((Number(basePos[0]) || 0) + zoneDx3d) * 100) / 100,
          Number(basePos[1]) || 0,
          Number(basePos[2]) || 0,
        ],
      };
    } else if (Array.isArray(n.position3d) && n.position3d.length === 3) {
      transform3d = sync2dTo3d(
        pos2d,
        {
          position: [
            Math.round(((Number(n.position3d[0]) || 0) + zoneDx3d) * 100) / 100,
            Number(n.position3d[1]) || 0,
            Number(n.position3d[2]) || 0,
          ],
        },
        layerObj.elevationM,
        comp
      );
    } else if (n.position3d && typeof n.position3d === 'object') {
      transform3d = {
        position: [
          Math.round(((Number(n.position3d.x) || 0) + zoneDx3d) * 100) / 100,
          Number(n.position3d.y) || 0,
          Number(n.position3d.z) || 0,
        ],
        rotation: [0, Math.round((-((pos2d.rotation || 0) * Math.PI) / 180) * 10000) / 10000, 0],
        scale: [1, 1, 1],
      };
    } else {
      transform3d = sync2dTo3d(pos2d, null, layerObj.elevationM, comp);
    }

    const proofNote = n.styleOverrides && typeof n.styleOverrides === 'object'
      ? n.styleOverrides.proofNote
      : null;
    const rawCandidates = Array.isArray(n.deviceIds) && n.deviceIds.length > 0
      ? n.deviceIds
      : (n.deviceId ? [n.deviceId] : []);
    const resolvedDeviceIds = [];
    const seenDevIds = new Set();
    const addDeviceId = (idVal) => {
      const s = String(idVal ?? '').trim();
      if (!s || seenDevIds.has(s)) return;
      seenDevIds.add(s);
      resolvedDeviceIds.push(s);
    };
    const proofNameMatch = proofNote?.deviceName ? matchProjectDeviceId(proofNote.deviceName) : null;
    const proofDevIdStr = String(proofNote?.deviceId ?? '').trim();

    if (rawCandidates.length > 0) {
      for (const cand of rawCandidates) {
        const key = String(cand ?? '').trim();
        if (!key) continue;
        const matched = matchProjectDeviceId(key);
        if (matched) {
          addDeviceId(matched);
        } else if (proofNameMatch && (key === proofDevIdStr || rawCandidates.length === 1)) {
          addDeviceId(proofNameMatch);
        } else {
          addDeviceId(key);
        }
      }
    } else if (proofNote && (proofNote.deviceId || proofNote.deviceName)) {
      const matched =
        (proofNote.deviceId ? matchProjectDeviceId(proofNote.deviceId) : null) ||
        proofNameMatch;
      if (matched) {
        addDeviceId(matched);
      } else {
        addDeviceId(proofNote.deviceId || proofNote.deviceName);
      }
    }

    let styleOverrides = n.styleOverrides && typeof n.styleOverrides === 'object' ? n.styleOverrides : null;
    if (styleOverrides && zoneDx3d !== 0 && (styleOverrides.siteCampus || styleOverrides.zoneCampus)) {
      const shiftCampusX = (spec) => {
        if (!spec || typeof spec !== 'object') return spec;
        const r2 = (v) => Math.round((Number(v) + zoneDx3d) * 100) / 100;
        const shiftRect = (rect) => {
          if (!rect || typeof rect !== 'object') return rect;
          const next = { ...rect };
          if (Number.isFinite(next.x)) next.x = r2(next.x);
          if (Number.isFinite(next.minX)) next.minX = r2(next.minX);
          if (Number.isFinite(next.maxX)) next.maxX = r2(next.maxX);
          if (Array.isArray(next.center) && next.center.length >= 2) {
            next.center = [r2(next.center[0]), next.center[1]];
          }
          return next;
        };
        return {
          ...spec,
          ...(spec.mainSlab ? { mainSlab: shiftRect(spec.mainSlab) } : {}),
          ...(Array.isArray(spec.walkways) ? { walkways: spec.walkways.map(shiftRect) } : {}),
          ...(Array.isArray(spec.zones) ? { zones: spec.zones.map(shiftRect) } : {}),
        };
      };
      styleOverrides = {
        ...styleOverrides,
        ...(styleOverrides.siteCampus ? { siteCampus: shiftCampusX(styleOverrides.siteCampus) } : {}),
        ...(styleOverrides.zoneCampus ? { zoneCampus: shiftCampusX(styleOverrides.zoneCampus) } : {}),
      };
    }

    nodes.push({
      nodeId: mappedNodeId,
      componentId: resolvedCompId,
      layerId,
      label: n.label || comp?.name || origNodeId,
      pos2d,
      transform3d,
      ...(resolvedDeviceIds.length > 0 ? { deviceIds: resolvedDeviceIds, deviceId: resolvedDeviceIds[0] || null } : {}),
      ...(styleOverrides ? { styleOverrides } : {}),
      locked: Boolean(n.locked),
    });
  });

  // Pass 2: Ingest rich top-level graph.defaultBindings FIRST (preserves behaviorType, partKey, config, writeGuard)
  const coveredRoleTagKeys = new Set(); // `${mappedNodeId}:${roleKey}:${tagKey}`
  const seenExactBindings = new Set(); // `${mappedNodeId}:${roleKey}:${tagKey}:${partKey}`
  if (Array.isArray(graph.defaultBindings)) {
    for (const b of graph.defaultBindings) {
      if (!b || typeof b !== 'object' || !b.nodeId || !b.roleKey || !b.tagKey) continue;
      const mappedNodeId = nodeIdMap.get(String(b.nodeId));
      if (!mappedNodeId) continue;
      const roleKey = String(b.roleKey).trim();
      const tagKey = String(b.tagKey).trim();
      if (!roleKey || !tagKey) continue;
      const partKey = String(b.partKey || '');
      const exactKey = `${mappedNodeId}:${roleKey}:${tagKey}:${partKey}`;
      if (seenExactBindings.has(exactKey)) continue;
      seenExactBindings.add(exactKey);
      coveredRoleTagKeys.add(`${mappedNodeId}:${roleKey}:${tagKey}`);

      const origBid = b.bindingId ? String(b.bindingId) : '';
      const mappedBid = origBid ? `${origBid}_${uid}` : `bind_${uid}_${bindings.length + 1}`;
      if (origBid) bindingIdMap.set(origBid, mappedBid);

      bindingsMapByNodeId.get(mappedNodeId)[roleKey] = tagKey;
      bindings.push({
        bindingId: mappedBid,
        nodeId: mappedNodeId,
        roleKey,
        tagKey,
        behaviorType: b.behaviorType || inferBehaviorForRole(roleKey),
        partKey,
        config: b.config && typeof b.config === 'object' ? { ...b.config } : {},
        ...(b.writeGuard && typeof b.writeGuard === 'object' ? { writeGuard: { ...b.writeGuard } } : {}),
      });
    }
  }

  // Pass 3: Fall back to bare n.bindings entries not already covered by defaultBindings
  rawNodes.forEach((n, idx) => {
    const origNodeId = String(n.nodeId || n.id || `node_tpl_${idx + 1}`);
    const mappedNodeId = nodeIdMap.get(origNodeId);
    if (!mappedNodeId) return;
    const bindingsMap = bindingsMapByNodeId.get(mappedNodeId) || {};

    if (Array.isArray(n.bindings)) {
      for (const b of n.bindings) {
        if (!b?.roleKey || !b?.tagKey) continue;
        const roleKey = String(b.roleKey).trim();
        const tagKey = String(b.tagKey).trim();
        if (!roleKey || !tagKey) continue;
        bindingsMap[roleKey] = tagKey;
        const roleTagKey = `${mappedNodeId}:${roleKey}:${tagKey}`;
        if (coveredRoleTagKeys.has(roleTagKey)) continue;
        coveredRoleTagKeys.add(roleTagKey);
        const origBid = b.bindingId ? String(b.bindingId) : '';
        const mappedBid = origBid ? `${origBid}_${uid}` : `bind_${uid}_${bindings.length + 1}`;
        if (origBid) bindingIdMap.set(origBid, mappedBid);
        bindings.push({
          ...b,
          bindingId: mappedBid,
          nodeId: mappedNodeId,
          roleKey,
          tagKey,
          behaviorType: b.behaviorType || inferBehaviorForRole(roleKey),
          partKey: b.partKey || '',
          config: b.config && typeof b.config === 'object' ? { ...b.config } : {},
        });
      }
    } else if (n.bindings && typeof n.bindings === 'object') {
      for (const [rawRoleKey, rawTagKey] of Object.entries(n.bindings)) {
        if (!rawRoleKey || typeof rawTagKey !== 'string' || !rawTagKey.trim()) continue;
        const roleKey = String(rawRoleKey).trim();
        const tagKey = rawTagKey.trim();
        bindingsMap[roleKey] = tagKey;
        const roleTagKey = `${mappedNodeId}:${roleKey}:${tagKey}`;
        if (coveredRoleTagKeys.has(roleTagKey)) continue;
        coveredRoleTagKeys.add(roleTagKey);
        bindings.push({
          bindingId: `bind_${uid}_${bindings.length + 1}`,
          nodeId: mappedNodeId,
          roleKey,
          tagKey,
          behaviorType: inferBehaviorForRole(roleKey),
          partKey: '',
          config: {},
        });
      }
    }
  });

  // Pass 4: Convert node-level logic rules using each node's full bindingsMap & remapped IDs
  const seenRules = new Set();
  rawNodes.forEach((n, idx) => {
    const origNodeId = String(n.nodeId || n.id || `node_tpl_${idx + 1}`);
    const mappedNodeId = nodeIdMap.get(origNodeId);
    if (!mappedNodeId || !Array.isArray(n.logicRules)) return;
    const bindingsMap = bindingsMapByNodeId.get(mappedNodeId) || {};
    n.logicRules.forEach((r, rIdx) => {
      const converted = convertTemplateRuleToNative(r, mappedNodeId, bindingsMap, rIdx, uid, bindingIdMap);
      if (converted) {
        if (converted.ruleId && seenRules.has(converted.ruleId)) {
          converted.ruleId = `${converted.ruleId}_${logicRules.length + 1}`;
        }
        if (converted.ruleId) seenRules.add(converted.ruleId);
        logicRules.push(converted);
      }
    });
  });

  // Pass 5: Top-level defaultLogicRules with target node's bindingsMap (NOT {})
  if (Array.isArray(graph.defaultLogicRules)) {
    graph.defaultLogicRules.forEach((r, rIdx) => {
      const origTargetNid = String(r?.nodeId || r?.action?.rule?.nodeId || '');
      const mappedTargetNid = nodeIdMap.get(origTargetNid);
      if (!mappedTargetNid) return;
      const targetBindingsMap = bindingsMapByNodeId.get(mappedTargetNid) || {};
      const converted = convertTemplateRuleToNative(
        r,
        mappedTargetNid,
        targetBindingsMap,
        logicRules.length + rIdx,
        uid,
        bindingIdMap
      );
      if (converted && (!converted.ruleId || !seenRules.has(converted.ruleId))) {
        if (converted.ruleId) seenRules.add(converted.ruleId);
        logicRules.push(converted);
      }
    });
  }

  const nodeIdSet = new Set(nodes.map((n) => n.nodeId));
  const rawEdges = Array.isArray(graph.edges) ? graph.edges : [];
  const edges = [];
  rawEdges.forEach((e, idx) => {
    const origFrom = String(e.fromNodeId || e.sourceNodeId || '');
    const origTo = String(e.toNodeId || e.targetNodeId || '');
    const fromNodeId = nodeIdMap.get(origFrom) || '';
    const toNodeId = nodeIdMap.get(origTo) || '';
    if (!fromNodeId || !toNodeId || !nodeIdSet.has(fromNodeId) || !nodeIdSet.has(toNodeId)) return;
    const origEdgeId = String(e.edgeId || e.id || `edge_tpl_${idx + 1}`);
    const rawWaypoints = Array.isArray(e.waypoints2d)
      ? e.waypoints2d
      : (Array.isArray(e.waypoints) ? e.waypoints : []);
    const waypoints2d = rawWaypoints.map((pt) => {
      const px = Array.isArray(pt) ? (Number(pt[0]) || 0) : (Number(pt?.x) || 0);
      const py = Array.isArray(pt) ? (Number(pt[1]) || 0) : (Number(pt?.y) || 0);
      return [Math.round(px + zoneDx2d), Math.round(py)];
    });
    edges.push({
      edgeId: `${origEdgeId}_${uid}`,
      fromNodeId,
      fromPortKey: String(e.fromPortKey || e.sourcePortKey || 'out'),
      toNodeId,
      toPortKey: String(e.toPortKey || e.targetPortKey || 'in'),
      medium: normalizePortMediumToEdgeMedium(e.medium),
      waypoints2d,
      ...(e.flowTagKey ? { flowTagKey: String(e.flowTagKey) } : {}),
    });
  });

  const viewMode = ['2d', '3d', 'split'].includes(tpl?.defaultViewMode) ? tpl.defaultViewMode : 'split';
  const isaProfile = ['isa101_high_perf', 'industrial_color'].includes(tpl?.isaProfile)
    ? tpl.isaProfile
    : 'isa101_high_perf';

  if (isZoneScoped) {
    // Strictly zone-scoped merge: never replace scene_layers, design_zones, other zones, or scene.viewMode
    return {
      mode: 'merge',
      layers: [],
      nodes,
      edges,
      bindings,
      logicRules,
      comment: `Loaded template "${tpl?.name || tpl?.slug || 'Plant Template'}" into zone "${activeZone.name}"`,
    };
  }

  return {
    mode: 'replace',
    layers,
    nodes,
    edges,
    bindings,
    logicRules,
    viewMode,
    isaProfile,
    comment: `Loaded editable template: ${tpl?.name || tpl?.slug || 'Plant Template'}`,
  };
}

function buildPlantTemplateFromScene(scene, meta) {
  const layers = (scene?.layers || []).map((l, idx) => ({
    id: l.id || `layer-${idx + 1}`,
    layerKey: l.layerKey || l.id || `floor_${idx + 1}`,
    name: l.name || `Floor ${idx + 1}`,
    elevationM: Number(l.elevationM) || 0,
    visible: l.visible !== false,
    locked: false,
  }));
  const defaultLayerId = layers[0]?.id || 'process';

  const nodes = (scene?.nodes || []).map((n, idx) => {
    const nid = n.nodeId || `node-${idx + 1}`;
    const pos = n.pos2d || {};
    const t3 = n.transform3d || {};
    const p3 = Array.isArray(t3.position) ? t3.position : [0, 0, 0];
    const nodeBindings = (scene?.bindings || []).filter((b) => b.nodeId === nid);
    const bindingsObj = {};
    for (const b of nodeBindings) {
      if (b.roleKey && b.tagKey) bindingsObj[b.roleKey] = b.tagKey;
    }
    const nodeRules = (scene?.logicRules || [])
      .filter((r) => r.nodeId === nid)
      .map((r, rIdx) => ({
        id: r.ruleId || `rule-${idx + 1}-${rIdx + 1}`,
        name: r.name || `Rule ${rIdx + 1}`,
        enabled: r.enabled !== false,
        nodeId: nid,
        trigger: { type: 'native_behavior_rule', triggerEvent: r.triggerEvent || 'on_tag_change', category: r.category || 'control' },
        action: { type: 'native_behavior_rule', rule: r },
        elseAction: null,
      }));

    const nodeDeviceIds = getNodeDeviceIds(n);

    return {
      id: nid,
      componentId: n.componentId,
      label: n.label || nid,
      x: Number(pos.x) || 100,
      y: Number(pos.y) || 100,
      width: Math.max(24, Number(pos.width) || 120),
      height: Math.max(24, Number(pos.height) || 90),
      rotation: Number(pos.rotation) || 0,
      position3d: { x: Number(p3[0]) || 0, y: Number(p3[1]) || 0, z: Number(p3[2]) || 0 },
      transform3d: t3,
      layer: n.layerId || defaultLayerId,
      ...(nodeDeviceIds.length > 0 ? { deviceId: nodeDeviceIds[0], deviceIds: nodeDeviceIds } : {}),
      ...(n.styleOverrides && typeof n.styleOverrides === 'object' ? { styleOverrides: n.styleOverrides } : {}),
      bindings: bindingsObj,
      logicRules: nodeRules,
    };
  });

  const edges = (scene?.edges || []).map((e, idx) => ({
    id: e.edgeId || `edge-${idx + 1}`,
    sourceNodeId: e.fromNodeId,
    sourcePortKey: e.fromPortKey || 'out',
    targetNodeId: e.toNodeId,
    targetPortKey: e.toPortKey || 'in',
    medium: edgeMediumToTemplateMedium(e.medium),
    waypoints: Array.isArray(e.waypoints2d)
      ? e.waypoints2d.map((pt) => (Array.isArray(pt) ? { x: Number(pt[0]) || 0, y: Number(pt[1]) || 0 } : { x: Number(pt?.x) || 0, y: Number(pt?.y) || 0 }))
      : [],
  }));

  const defaultBindings = (scene?.bindings || []).map((b) => ({
    ...(b.bindingId ? { bindingId: b.bindingId } : {}),
    nodeId: b.nodeId,
    roleKey: b.roleKey,
    tagKey: b.tagKey,
    behaviorType: b.behaviorType,
    partKey: b.partKey || '',
    config: b.config || {},
    ...(b.writeGuard ? { writeGuard: b.writeGuard } : {}),
  }));

  return {
    name: meta.name,
    category: meta.category || 'custom',
    industry: meta.industry || 'Industrial Automation',
    description: meta.description || '',
    defaultViewMode: meta.defaultViewMode || 'split',
    isaProfile: scene?.isaProfile || 'isa101_high_perf',
    template: {
      canvas: { width: 1000, height: 640, gridSize: Number(scene?.gridConfig?.size2d) || 20 },
      layers: layers.length > 0 ? layers : [{ id: 'process', layerKey: 'process', name: 'Process & Piping', elevationM: 0, visible: true, locked: false }],
      nodes,
      edges,
      defaultLogicRules: [],
      defaultBindings,
    },
  };
}

function ensureStylesheetLoaded() {
  if (document.getElementById(STYLE_LINK_ID)) return;
  const link = document.createElement('link');
  link.id = STYLE_LINK_ID;
  link.rel = 'stylesheet';
  link.href = '/modules/design-studio/ui/styles.css';
  document.head.appendChild(link);
}

function renderEmptyProjectState(pane, ctx) {
  pane.innerHTML = `
    <div class="ds-root">
      <div class="ds-empty">
        <div class="ds-empty-card">
          <span class="ds-badge b2d">BUILD DESIGN · 2D / 3D STUDIO</span>
          <div class="ds-empty-title">No Active SCADA Project Selected</div>
          <div class="ds-empty-desc">
            Open an existing project or create one with the AI Prompt Builder so Build Design can load its real devices, tag mappings, and synchronized 2D P&amp;ID + 3D Digital Twin scene.
          </div>
          <div style="display:flex;gap:8px;margin-top:6px;flex-wrap:wrap;justify-content:center;">
            <button type="button" class="ds-btn primary" id="dsOpenExistingBtn">Open Existing Projects</button>
            <button type="button" class="ds-btn" id="dsOpenBuilderBtn">Launch AI Prompt Builder</button>
          </div>
        </div>
      </div>
    </div>
  `;
  pane.querySelector('#dsOpenExistingBtn')?.addEventListener('click', () => {
    (ctx?.setView || ctx?.navigate)?.('existing-projects');
  });
  pane.querySelector('#dsOpenBuilderBtn')?.addEventListener('click', () => {
    (ctx?.setView || ctx?.navigate)?.('builder');
  });
}

export async function renderModule(pane, ctx = {}) {
  if (!pane) return;
  unmountModule(pane);
  ensureStylesheetLoaded();

  const isStandaloneRuntime = ctx?.mode === 'standalone';
  const isOperatorOnly = isStandaloneRuntime || ctx?.runtimeMode === 'operator';

  const projectId = String(ctx?.projectId || ctx?.runtimeProjectId || ctx?.getProjectId?.() || '').trim();
  const projectName = String(
    ctx?.projectName
    || projectId
    || (isStandaloneRuntime ? 'Operator Runtime' : '')
  ).trim();
  const toast = (msg) => {
    try {
      (ctx?.showToast || ctx?.toast)?.(msg);
    } catch {
      // ignore toast errors
    }
  };

  if (!projectId && !isStandaloneRuntime) {
    renderEmptyProjectState(pane, ctx);
    return;
  }

  let disposed = false;
  let sseHandle = null;
  let activeAutoBuildModal = null;
  let activeDesignAgentModal = null;
  let activeFaceplateConfigModal = null;
  let activeTemplateModalEl = null;
  let activeZoneSetupModalEl = null;
  let activeDisplayRatioModalHandle = null;
  let safeFrameOverlay = null;
  let studioWorkspace = null;
  let standaloneLegendVisible = true;
  let standaloneLegendOverlay = null;
  let featureBannerDismissed = false;
  let bannerSelectedMode = 'both';
  let featureModeBusy = false;

  const store = createStudioStore();
  if (isOperatorOnly) {
    // Lock Operator Runtime permanently in Live mode with full-bleed HMI viewport
    store.state.studioMode = 'live';
    store.state.showLibDock = false;
    store.state.showInspDock = false;
    store.state.gizmoMode = 'off';
    const origSetStudioMode = store.setStudioMode;
    store.setStudioMode = (mode) => {
      if (mode !== 'live') return;
      origSetStudioMode('live');
    };
  }
  store.setProjectContext({
    projectId,
    projectName,
    role: ctx?.role || (isOperatorOnly ? 'operator' : 'engineer'),
    actor: ctx?.actor || ctx?.role || (isOperatorOnly ? 'operator' : 'engineer'),
  });

  const api = createStudioApi(() => ({
    role: store.state.role || ctx?.role || (isOperatorOnly ? 'operator' : 'engineer'),
    actor: store.state.actor || ctx?.actor || (isOperatorOnly ? 'operator' : 'engineer'),
    commScope: ctx?.commScope || '',
    isStandalone: isStandaloneRuntime,
  }));

  // Render Workbench Shell DOM
  pane.innerHTML = `
    <div class="ds-root ds-workbench${isOperatorOnly ? ' ds-operator-mode' : ''}" id="dsRoot">
      <div class="ds-toolbar">
        <div class="ds-tb-group">
          <div class="ds-title-block">
            <span class="ds-title-accent"></span>
            <span class="ds-title-text">${isOperatorOnly ? '2D/3D HMI' : '2D/3D Studio'}</span>
          </div>
          <span class="ds-project-pill" id="dsProjectPill" title="${escHtml(projectName)}">${escHtml(projectName)}</span>
          ${isOperatorOnly ? `
            <span class="ds-operator-badge" id="dsOperatorBadge" title="Locked Operator Runtime — Live Telemetry &amp; Faceplate Control">
              <span class="ds-sse-dot" id="dsSseDot"></span>
              <span>OPERATOR RUNTIME · LIVE</span>
            </span>
          ` : ''}

          <span class="ds-tb-divider"></span>

          <!-- Main View Hybrid Toggle (Cards | Components) -->
          <div class="ds-seg" id="dsMainViewModeSeg" style="display:none;" title="Switch Main Plant View between Zone Card Architecture and Full Component Canvas">
            <button type="button" class="ds-seg-btn active" data-main-mode="cards">Cards</button>
            <button type="button" class="ds-seg-btn" data-main-mode="components">Components</button>
          </div>

          <!-- Individual Zone Navigation & Controls -->
          <div class="ds-zone-nav-group" id="dsZoneNavGroup" style="display:none;">
            <button type="button" class="ds-btn sm" id="dsBackToMainBtn" title="Return to Main Plant Overview">← Main View</button>
            <span class="ds-zone-breadcrumb" id="dsZoneBreadcrumb"></span>
            <button type="button" class="ds-btn sm ds-authoring-only" id="dsRenameZoneBtn" title="Rename Active Zone">Rename</button>
            <button type="button" class="ds-btn sm ds-authoring-only" id="dsPublishZoneBtn" title="Publish or Unpublish this Zone on Main View">Publish to Main</button>
          </div>

          <!-- Dynamic Zone Setup & Target Screen Ratio (Main View) -->
          <button type="button" class="ds-btn sm ds-authoring-only" id="dsZonesSetupBtn" title="Configure Dynamic Zones (0 = Single Main Canvas, or 1..64 Zones)">
            Zones (0)
          </button>
          <button type="button" class="ds-btn sm ds-authoring-only" id="dsDisplayRatioBtn" title="Configure Target HMI Screen Resolution, Aspect Ratio &amp; Safe-Frame">
            16:9 · 1920×1080
          </button>

          <span class="ds-tb-divider"></span>

          <div class="ds-seg" id="dsViewModeSeg" title="${isOperatorOnly ? 'Switch Allowed HMI Viewport Layout' : 'Viewport Layout (Persisted per Scene)'}">
            <button type="button" class="ds-seg-btn" data-view="2d">2D</button>
            <button type="button" class="ds-seg-btn" data-view="3d">3D</button>
            <button type="button" class="ds-seg-btn active" data-view="split">Split 2D+3D</button>
          </div>

          <div class="ds-feature-mode-ctrl ds-authoring-only" id="dsFeatureModeCtrl" title="Project Build Design Mode (2D / 3D / 2D+3D)">
            <span class="ds-fm-label">Design Mode</span>
            <select class="ds-select sm ds-fm-select" id="dsFeatureModeSel" aria-label="Build Design Mode">
              <option value="2d">2D Only</option>
              <option value="3d">3D Only</option>
              <option value="both" selected>2D + 3D</option>
            </select>
          </div>

          <button type="button" class="ds-btn active sync-on ds-authoring-only" id="dsAutoSyncBtn" title="Auto-Sync 2D ↔ 3D (Zero Double Work)">
            ⇄ Sync 2D↔3D
          </button>

          <div class="ds-seg ds-authoring-only" id="dsStudioModeSeg" title="Switch between Engineering Edit Mode and Live Telemetry Monitor">
            <button type="button" class="ds-seg-btn active" data-mode="edit">Edit</button>
            <button type="button" class="ds-seg-btn" data-mode="live">
              ${isOperatorOnly ? '' : '<span class="ds-sse-dot" id="dsSseDot"></span>'}
              <span>Live Monitor</span>
            </button>
          </div>

          <button type="button" class="ds-btn" id="dsLivePopupBtn" disabled title="Open Floating Live Faceplate Popup for Selected Component">
            Live Popup
          </button>

          <button type="button" class="ds-btn ds-authoring-only" id="dsFaceplateConfigBtn" disabled title="Design Live Popup Faceplate (Profile, Optional Image, KPIs &amp; Fixed Control Slots)">
            ⚙ Faceplate
          </button>

          <select class="ds-select sm" id="dsFloorFilterSel" title="Filter ISA-95 Floor / Layer">
            <option value="all">All Floors</option>
          </select>
        </div>

        <div class="ds-tb-group">
          <button type="button" class="ds-btn ds-authoring-only" id="dsTemplatesBtn" title="Browse &amp; Load Reusable Editable Plant Templates">
            Templates
          </button>
          <button type="button" class="ds-btn ds-authoring-only" id="dsSaveTemplateBtn" title="Save Current Plant Scene as a Reusable Template">
            Save as Template
          </button>
          <button type="button" class="ds-btn primary ds-authoring-only" id="dsAutoBuildBtn" title="Generate Full 2D+3D Plant from Project Devices &amp; Reference Topology">
            ✦ AI Auto-Build Plant
          </button>
          <button type="button" class="ds-btn primary ds-authoring-only" id="dsDesignAgentBtn" title="Open Multi-Chat Agentic Design Builder AI (Swarm, Faceplates, 2D/3D/Robotics, Preview &amp; Library)">🤖 Design Builder AI</button>
          <button type="button" class="ds-btn ds-authoring-only" id="dsValidateBtn" title="Validate Scene Nodes, Edges &amp; Tag Bindings">Validate</button>
          <span class="ds-tb-divider ds-authoring-only"></span>
          <button type="button" class="ds-btn ds-authoring-only" id="dsUndoBtn" disabled title="Undo (Ctrl+Z)">Undo</button>
          <button type="button" class="ds-btn ds-authoring-only" id="dsRedoBtn" disabled title="Redo (Ctrl+Y)">Redo</button>
          <button type="button" class="ds-btn ds-authoring-only" id="dsSaveRevBtn" title="Save Immutable Revision Snapshot">Save Rev</button>
          <span class="ds-tb-divider ds-authoring-only"></span>
          <button type="button" class="ds-btn active" id="dsToggleLegendBtn" aria-pressed="true" title="Toggle Status &amp; Line Legend">Legend</button>
          <button type="button" class="ds-btn active ds-authoring-only" id="dsToggleLibBtn" title="Toggle Component Library Dock">Lib</button>
          <button type="button" class="ds-btn${isOperatorOnly ? '' : ' active'}" id="dsToggleInspBtn" title="Toggle Inspector Dock">${isOperatorOnly ? 'Inspector' : 'Insp'}</button>
        </div>
      </div>

      <div class="ds-feature-mode-banner ds-authoring-only" id="dsFeatureModeBanner" style="display:none;"></div>

      <div class="ds-workspace${isOperatorOnly ? ' hide-lib hide-insp' : ''}" id="dsWorkspace">
        ${isOperatorOnly ? '' : '<aside class="ds-dock" id="dsLibDock"></aside>'}
        <section class="ds-stage" id="dsStage">
          <div class="ds-zone-cards-host" id="dsZoneCardsHost" style="display:none;"></div>
          <div class="ds-stage-panes mode-split" id="dsStagePanes">
            <div class="ds-viewport-pane ds-pane-2d" id="dsPane2d"></div>
            <div class="ds-viewport-pane ds-pane-3d" id="dsPane3d"></div>
          </div>
        </section>
        <aside class="ds-dock" id="dsInspDock"></aside>
      </div>
    </div>
  `;

  const projectPillEl = pane.querySelector('#dsProjectPill');
  const workspaceEl = pane.querySelector('#dsWorkspace');
  const stageEl = pane.querySelector('#dsStage');
  const zoneCardsHostEl = pane.querySelector('#dsZoneCardsHost');
  const stagePanesEl = pane.querySelector('#dsStagePanes');
  const mainViewModeSeg = pane.querySelector('#dsMainViewModeSeg');
  const zoneNavGroupEl = pane.querySelector('#dsZoneNavGroup');
  const backToMainBtn = pane.querySelector('#dsBackToMainBtn');
  const zoneBreadcrumbEl = pane.querySelector('#dsZoneBreadcrumb');
  const renameZoneBtn = pane.querySelector('#dsRenameZoneBtn');
  const publishZoneBtn = pane.querySelector('#dsPublishZoneBtn');
  const zonesSetupBtn = pane.querySelector('#dsZonesSetupBtn');
  const displayRatioBtn = pane.querySelector('#dsDisplayRatioBtn');
  const viewModeSeg = pane.querySelector('#dsViewModeSeg');
  const featureModeCtrl = pane.querySelector('#dsFeatureModeCtrl');
  const featureModeSel = pane.querySelector('#dsFeatureModeSel');
  const featureModeBanner = pane.querySelector('#dsFeatureModeBanner');
  const autoSyncBtn = pane.querySelector('#dsAutoSyncBtn');
  const studioModeSeg = pane.querySelector('#dsStudioModeSeg');
  const livePopupBtn = pane.querySelector('#dsLivePopupBtn');
  const faceplateConfigBtn = pane.querySelector('#dsFaceplateConfigBtn');
  const sseDotEl = pane.querySelector('#dsSseDot');
  const floorFilterSel = pane.querySelector('#dsFloorFilterSel');
  const templatesBtn = pane.querySelector('#dsTemplatesBtn');
  const saveTemplateBtn = pane.querySelector('#dsSaveTemplateBtn');
  const autoBuildBtn = pane.querySelector('#dsAutoBuildBtn');
  const designAgentBtn = pane.querySelector('#dsDesignAgentBtn');
  const validateBtn = pane.querySelector('#dsValidateBtn');
  const undoBtn = pane.querySelector('#dsUndoBtn');
  const redoBtn = pane.querySelector('#dsRedoBtn');
  const saveRevBtn = pane.querySelector('#dsSaveRevBtn');
  const toggleLibBtn = pane.querySelector('#dsToggleLibBtn');
  const toggleInspBtn = pane.querySelector('#dsToggleInspBtn');

  // ==================== FEATURE MODE & SHELL HELPERS ====================
  function notifyWinccShell({ unlock = false, refreshDevices = false, refreshFeaturePlan = false } = {}) {
    try {
      const shell = typeof window !== 'undefined' ? window.__winccShell : null;
      if (!shell) return;
      if (unlock) shell.unlockFeatures?.(projectId);
      if (refreshDevices) shell.refreshDevices?.(projectId);
      if (refreshFeaturePlan) shell.refreshFeaturePlan?.(projectId);
    } catch {
      // ignore host shell hook errors
    }
  }

  function isViewModeAllowed(mode) {
    const df = store.state.designFeature;
    if (!df?.enabled) return true;
    const caps = df.capabilities || {};
    if (mode === '2d') return caps.allow2d !== false;
    if (mode === '3d') return caps.allow3d !== false;
    if (mode === 'split') return caps.allowSplit !== false;
    return true;
  }

  function enforceViewModeForCapabilities() {
    const df = store.state.designFeature;
    if (!df?.enabled) return;
    if (isViewModeAllowed(store.state.viewMode)) return;
    const caps = df.capabilities || {};
    const candidate = ['2d', '3d', 'split'].includes(caps.defaultSceneMode) && isViewModeAllowed(caps.defaultSceneMode)
      ? caps.defaultSceneMode
      : (caps.allow2d !== false ? '2d' : caps.allow3d !== false ? '3d' : 'split');
    store.setViewMode(candidate);
  }

  function renderFeatureModeBanner() {
    if (!featureModeBanner || disposed) return;
    const df = store.state.designFeature;
    if (isOperatorOnly || !df || df.configured || featureBannerDismissed || store.state.studioMode === 'live') {
      featureModeBanner.style.display = 'none';
      featureModeBanner.innerHTML = '';
      return;
    }

    if (!['2d', '3d', 'both'].includes(bannerSelectedMode)) {
      bannerSelectedMode = ['2d', '3d', 'both'].includes(df.viewMode) ? df.viewMode : 'both';
    }

    featureModeBanner.style.display = 'flex';
    featureModeBanner.innerHTML = `
      <div class="ds-fmb-left">
        <span class="ds-badge b-pair">DESIGN MODE</span>
        <span class="ds-fmb-text">Choose how this project renders in Build Design (2D schematic, 3D twin, or synchronized 2D + 3D):</span>
      </div>
      <div class="ds-fmb-actions">
        <div class="ds-seg" id="dsFmbModeSeg">
          <button type="button" class="ds-seg-btn${bannerSelectedMode === '2d' ? ' active' : ''}" data-fmb-mode="2d">2D</button>
          <button type="button" class="ds-seg-btn${bannerSelectedMode === '3d' ? ' active' : ''}" data-fmb-mode="3d">3D</button>
          <button type="button" class="ds-seg-btn${bannerSelectedMode === 'both' ? ' active' : ''}" data-fmb-mode="both">2D + 3D</button>
        </div>
        <button type="button" class="ds-btn sm primary" id="dsFmbApplyBtn" ${featureModeBusy ? 'disabled' : ''}>
          ${featureModeBusy ? 'Applying…' : 'Apply Mode'}
        </button>
        <button type="button" class="ds-btn xs" id="dsFmbDismissBtn" title="Dismiss banner">×</button>
      </div>
    `;

    featureModeBanner.querySelectorAll('[data-fmb-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const m = btn.dataset.fmbMode;
        if (!['2d', '3d', 'both'].includes(m)) return;
        bannerSelectedMode = m;
        renderFeatureModeBanner();
      });
    });

    featureModeBanner.querySelector('#dsFmbApplyBtn')?.addEventListener('click', () => {
      actions.setProjectFeatureMode(bannerSelectedMode);
    });

    featureModeBanner.querySelector('#dsFmbDismissBtn')?.addEventListener('click', () => {
      featureBannerDismissed = true;
      renderFeatureModeBanner();
    });
  }

  // ==================== RELOAD & SSE HELPERS ====================
  async function reloadFullScene({ preserveSelection = true } = {}) {
    if (disposed || isStandaloneRuntime || !store.state.scene?.id) return;
    const prevSel = preserveSelection
      ? { nodeId: store.state.selectedNodeId, edgeId: store.state.selectedEdgeId, tab: store.state.inspectorTab }
      : null;
    const [sceneRes, revRes] = await Promise.all([
      api.designStudio.getScene(store.state.scene.id),
      api.designStudio.listRevisions(store.state.scene.id).catch(() => ({ revisions: [] })),
    ]);
    if (disposed) return;
    store.setScene(sceneRes.scene);
    store.setRevisions(revRes.revisions || []);
    if (prevSel && (prevSel.nodeId || prevSel.edgeId)) {
      store.setSelection(prevSel);
    }
    syncFloorSelect();
  }

  function reconnectLiveStream() {
    if (sseHandle) {
      sseHandle.close();
      sseHandle = null;
    }
    if (disposed) return;
    const handlers = {
      onStatus(status) {
        if (disposed) return;
        store.setSseStatus(status);
      },
      onSnapshot(payload) {
        if (disposed) return;
        livePatcher.ingestSnapshot(payload);
        faceplateModals?.syncFromStore?.();
        zoneCardsView?.patchLive?.();
        if (studioWorkspace?.isClientPreview?.()) {
          studioWorkspace.syncClientPreviewLive();
        }
      },
      onDelta(payload) {
        if (disposed) return;
        livePatcher.ingestDelta(payload);
        faceplateModals?.syncFromStore?.();
        zoneCardsView?.patchLive?.();
        if (studioWorkspace?.isClientPreview?.()) {
          studioWorkspace.syncClientPreviewLive();
        }
      },
    };
    if (isStandaloneRuntime) {
      sseHandle = api.standalone.openLiveStream(handlers);
      return;
    }
    const sceneId = store.state.scene?.id;
    if (!sceneId) return;
    sseHandle = api.openLiveStream(sceneId, handlers);
  }

  // ==================== UNDOABLE ACTIONS LAYER ====================
  const actions = {
    async addNode(payload) {
      if (isOperatorOnly || !store.state.scene?.id) return;
      try {
        const res = await api.designStudio.addNode(store.state.scene.id, payload);
        const created = res.node;
        store.upsertNodeLocal(created);
        store.setSelection({ nodeId: created.nodeId });

        store.pushCommand({
          label: `Add ${created.label || created.nodeId}`,
          async undo() {
            await api.designStudio.deleteNode(store.state.scene.id, created.nodeId);
            store.removeNodeLocal(created.nodeId);
          },
          async redo() {
            const r = await api.designStudio.addNode(store.state.scene.id, created);
            store.upsertNodeLocal(r.node);
          },
        });
      } catch (err) {
        toast(`Add component failed: ${err.message}`);
      }
    },

    async moveNode(nodeId, prevGeom, nextGeom) {
      if (!store.state.scene?.id) return;
      try {
        const res = await api.designStudio.updateNode(store.state.scene.id, nodeId, nextGeom);
        store.upsertNodeLocal(res.node);

        store.pushCommand({
          label: `Move ${nodeId}`,
          async undo() {
            const r = await api.designStudio.updateNode(store.state.scene.id, nodeId, prevGeom);
            store.upsertNodeLocal(r.node);
          },
          async redo() {
            const r = await api.designStudio.updateNode(store.state.scene.id, nodeId, nextGeom);
            store.upsertNodeLocal(r.node);
          },
        });
      } catch (err) {
        toast(`Move failed: ${err.message}`);
        await reloadFullScene();
      }
    },

    async updateNode(nodeId, patch) {
      if (!store.state.scene?.id) return;
      const before = store.getNode(nodeId);
      if (!before) return;
      const prevDeviceIds = getNodeDeviceIds(before);
      const beforeSnapshot = {
        label: before.label,
        layerId: before.layerId,
        deviceId: prevDeviceIds[0] || null,
        deviceIds: prevDeviceIds,
        locked: before.locked,
        pos2d: JSON.parse(JSON.stringify(before.pos2d || {})),
        transform3d: JSON.parse(JSON.stringify(before.transform3d || {})),
        styleOverrides: JSON.parse(JSON.stringify(before.styleOverrides || {})),
      };
      const normalizedPatch = { ...patch };
      if (Array.isArray(normalizedPatch.deviceIds)) {
        const cleaned = getNodeDeviceIds({ deviceIds: normalizedPatch.deviceIds });
        normalizedPatch.deviceIds = cleaned;
        normalizedPatch.deviceId = cleaned[0] || null;
      } else if (normalizedPatch.deviceId !== undefined) {
        const cleaned = normalizedPatch.deviceId ? [String(normalizedPatch.deviceId).trim()].filter(Boolean) : [];
        normalizedPatch.deviceIds = cleaned;
        normalizedPatch.deviceId = cleaned[0] || null;
      }
      try {
        const res = await api.designStudio.updateNode(store.state.scene.id, nodeId, normalizedPatch);
        store.upsertNodeLocal(res.node);
        toast(`Updated "${res.node.label || res.node.nodeId}".`);

        store.pushCommand({
          label: `Update ${nodeId}`,
          async undo() {
            const r = await api.designStudio.updateNode(store.state.scene.id, nodeId, beforeSnapshot);
            store.upsertNodeLocal(r.node);
          },
          async redo() {
            const r = await api.designStudio.updateNode(store.state.scene.id, nodeId, normalizedPatch);
            store.upsertNodeLocal(r.node);
          },
        });
      } catch (err) {
        toast(`Update failed: ${err.message}`);
      }
    },

    async deleteNode(nodeId) {
      if (!store.state.scene?.id) return;
      const existing = store.getNode(nodeId);
      if (!existing) return;
      const savedNode = JSON.parse(JSON.stringify(existing));
      const savedEdges = JSON.parse(
        JSON.stringify(
          (store.state.scene.edges || []).filter((e) => e.fromNodeId === nodeId || e.toNodeId === nodeId)
        )
      );
      const savedBindings = JSON.parse(JSON.stringify(store.getNodeBindings(nodeId)));
      const savedLogicRules = JSON.parse(JSON.stringify(store.getNodeLogicRules(nodeId)));

      try {
        await api.designStudio.deleteNode(store.state.scene.id, nodeId);
        store.removeNodeLocal(nodeId);
        toast(`Removed "${savedNode.label || nodeId}".`);

        store.pushCommand({
          label: `Delete ${nodeId}`,
          async undo() {
            const r = await api.designStudio.addNode(store.state.scene.id, savedNode);
            store.upsertNodeLocal(r.node);
            for (const b of savedBindings) {
              const br = await api.designStudio.upsertBinding(store.state.scene.id, savedNode.nodeId, b);
              store.upsertBindingLocal(br.binding);
            }
            for (const lr of savedLogicRules) {
              const lrr = await api.designStudio.upsertLogicRule(store.state.scene.id, savedNode.nodeId, lr);
              store.upsertLogicRuleLocal(lrr.rule);
            }
            for (const e of savedEdges) {
              if (store.getNode(e.fromNodeId) && store.getNode(e.toNodeId)) {
                const er = await api.designStudio.addEdge(store.state.scene.id, e);
                store.upsertEdgeLocal(er.edge);
              }
            }
            livePatcher.reapplyAll([savedNode.nodeId]);
          },
          async redo() {
            await api.designStudio.deleteNode(store.state.scene.id, savedNode.nodeId);
            store.removeNodeLocal(savedNode.nodeId);
          },
        });
      } catch (err) {
        toast(`Delete failed: ${err.message}`);
      }
    },

    async addEdge(payload) {
      if (!store.state.scene?.id) return;
      try {
        const res = await api.designStudio.addEdge(store.state.scene.id, payload);
        const created = res.edge;
        store.upsertEdgeLocal(created);
        store.setSelection({ edgeId: created.edgeId });

        store.pushCommand({
          label: `Connect ${created.fromNodeId} -> ${created.toNodeId}`,
          async undo() {
            await api.designStudio.deleteEdge(store.state.scene.id, created.edgeId);
            store.removeEdgeLocal(created.edgeId);
          },
          async redo() {
            const r = await api.designStudio.addEdge(store.state.scene.id, created);
            store.upsertEdgeLocal(r.edge);
          },
        });
      } catch (err) {
        toast(`Connection failed: ${err.message}`);
      }
    },

    async updateEdge(edgeId, patch) {
      if (!store.state.scene?.id) return;
      const before = store.getEdge(edgeId);
      if (!before) return;
      const prev = { medium: before.medium, flowTagKey: before.flowTagKey };
      try {
        const res = await api.designStudio.updateEdge(store.state.scene.id, edgeId, patch);
        store.upsertEdgeLocal(res.edge);
        toast('Connection updated.');

        store.pushCommand({
          label: `Update edge ${edgeId}`,
          async undo() {
            const r = await api.designStudio.updateEdge(store.state.scene.id, edgeId, prev);
            store.upsertEdgeLocal(r.edge);
          },
          async redo() {
            const r = await api.designStudio.updateEdge(store.state.scene.id, edgeId, patch);
            store.upsertEdgeLocal(r.edge);
          },
        });
      } catch (err) {
        toast(`Update edge failed: ${err.message}`);
      }
    },

    async deleteEdge(edgeId) {
      if (!store.state.scene?.id) return;
      const saved = JSON.parse(JSON.stringify(store.getEdge(edgeId) || null));
      if (!saved) return;
      try {
        await api.designStudio.deleteEdge(store.state.scene.id, edgeId);
        store.removeEdgeLocal(edgeId);
        toast('Connection deleted.');

        store.pushCommand({
          label: `Delete edge ${edgeId}`,
          async undo() {
            const r = await api.designStudio.addEdge(store.state.scene.id, saved);
            store.upsertEdgeLocal(r.edge);
          },
          async redo() {
            await api.designStudio.deleteEdge(store.state.scene.id, saved.edgeId);
            store.removeEdgeLocal(saved.edgeId);
          },
        });
      } catch (err) {
        toast(`Delete edge failed: ${err.message}`);
      }
    },

    async upsertBinding(nodeId, payload) {
      if (!store.state.scene?.id) return;
      try {
        const res = await api.designStudio.upsertBinding(store.state.scene.id, nodeId, payload);
        if (disposed) return;
        const created = res.binding;
        store.upsertBindingLocal(created);
        livePatcher.reapplyAll([nodeId]);
        toast(`Bound tag "${created.tagKey}" (${created.behaviorType}).`);
        // Refresh live telemetry snapshot so the newly bound tag appears immediately
        api.designStudio.getLiveTelemetry(store.state.scene.id)
          .then((snap) => livePatcher.ingestSnapshot(snap))
          .catch(() => {});
        // Refresh designFeature & notify WinCC Shell so Scenario 1 auto-enables and updates Project Tree immediately
        api.designStudio.getProjectComm(projectId)
          .then((comm) => {
            if (disposed || !comm) return;
            store.setProjectComm({
              devices: comm.devices,
              mappings: comm.mappings,
              designFeature: comm.designFeature,
            });
            enforceViewModeForCapabilities();
            syncToolbarState();
            renderFeatureModeBanner();
          })
          .catch(() => {});
        notifyWinccShell({ unlock: true, refreshFeaturePlan: true });

        store.pushCommand({
          label: `Bind ${created.tagKey}`,
          async undo() {
            await api.designStudio.deleteBinding(store.state.scene.id, created.bindingId);
            store.removeBindingLocal(created.bindingId);
            livePatcher.reapplyAll([nodeId]);
          },
          async redo() {
            const r = await api.designStudio.upsertBinding(store.state.scene.id, nodeId, created);
            store.upsertBindingLocal(r.binding);
            livePatcher.reapplyAll([nodeId]);
          },
        });
      } catch (err) {
        toast(`Tag binding failed: ${err.message}`);
      }
    },

    createBinding(nodeId, payload) {
      return actions.upsertBinding(nodeId, payload);
    },

    async deleteBinding(bindingId) {
      if (!store.state.scene?.id) return;
      const saved = (store.state.scene.bindings || []).find((b) => b.bindingId === bindingId);
      if (!saved) return;
      const copy = JSON.parse(JSON.stringify(saved));
      try {
        await api.designStudio.deleteBinding(store.state.scene.id, bindingId);
        store.removeBindingLocal(bindingId);
        livePatcher.reapplyAll([copy.nodeId]);
        toast(`Unbound tag "${copy.tagKey}".`);

        store.pushCommand({
          label: `Unbind ${copy.tagKey}`,
          async undo() {
            const r = await api.designStudio.upsertBinding(store.state.scene.id, copy.nodeId, copy);
            store.upsertBindingLocal(r.binding);
            livePatcher.reapplyAll([copy.nodeId]);
          },
          async redo() {
            await api.designStudio.deleteBinding(store.state.scene.id, copy.bindingId);
            store.removeBindingLocal(copy.bindingId);
            livePatcher.reapplyAll([copy.nodeId]);
          },
        });
      } catch (err) {
        toast(`Remove binding failed: ${err.message}`);
      }
    },

    async upsertLogicRule(nodeId, rulePayload) {
      if (!store.state.scene?.id || !nodeId) return null;
      const targetId = rulePayload?.ruleId || rulePayload?.id || null;
      const existing = targetId
        ? store.getNodeLogicRules(nodeId).find((r) => (r.ruleId || r.id) === targetId) || null
        : null;
      const beforeCopy = existing ? JSON.parse(JSON.stringify(existing)) : null;

      try {
        const res = await api.designStudio.upsertLogicRule(store.state.scene.id, nodeId, rulePayload);
        const saved = res.rule;
        store.upsertLogicRuleLocal(saved);
        livePatcher.reapplyAll([nodeId]);
        toast(`Saved logic rule "${saved.name || saved.ruleId}".`);
        api.designStudio.getLiveTelemetry(store.state.scene.id)
          .then((snap) => livePatcher.ingestSnapshot(snap))
          .catch(() => {});

        const savedCopy = JSON.parse(JSON.stringify(saved));
        store.pushCommand({
          label: `Logic rule ${saved.name || saved.ruleId}`,
          async undo() {
            if (beforeCopy) {
              const r = await api.designStudio.upsertLogicRule(store.state.scene.id, nodeId, beforeCopy);
              store.upsertLogicRuleLocal(r.rule);
            } else {
              await api.designStudio.deleteLogicRule(store.state.scene.id, nodeId, savedCopy.ruleId);
              store.removeLogicRuleLocal(savedCopy.ruleId);
            }
            livePatcher.reapplyAll([nodeId]);
          },
          async redo() {
            const r = await api.designStudio.upsertLogicRule(store.state.scene.id, nodeId, savedCopy);
            store.upsertLogicRuleLocal(r.rule);
            livePatcher.reapplyAll([nodeId]);
          },
        });
        return saved;
      } catch (err) {
        toast(`Save logic rule failed: ${err.message}`);
        throw err;
      }
    },

    async deleteLogicRule(nodeId, ruleId) {
      if (!store.state.scene?.id || !nodeId || !ruleId) return;
      const existing = store.getNodeLogicRules(nodeId).find((r) => (r.ruleId || r.id) === ruleId);
      const copy = existing ? JSON.parse(JSON.stringify(existing)) : null;
      try {
        await api.designStudio.deleteLogicRule(store.state.scene.id, nodeId, ruleId);
        store.removeLogicRuleLocal(ruleId);
        livePatcher.reapplyAll([nodeId]);
        toast(`Deleted logic rule "${copy?.name || ruleId}".`);

        if (copy) {
          store.pushCommand({
            label: `Delete rule ${copy.name || ruleId}`,
            async undo() {
              const r = await api.designStudio.upsertLogicRule(store.state.scene.id, nodeId, copy);
              store.upsertLogicRuleLocal(r.rule);
              livePatcher.reapplyAll([nodeId]);
            },
            async redo() {
              await api.designStudio.deleteLogicRule(store.state.scene.id, nodeId, copy.ruleId || ruleId);
              store.removeLogicRuleLocal(copy.ruleId || ruleId);
              livePatcher.reapplyAll([nodeId]);
            },
          });
        }
      } catch (err) {
        toast(`Delete logic rule failed: ${err.message}`);
      }
    },

    async autoBindNode(nodeId) {
      if (!store.state.scene?.id) return;
      const node = store.getNode(nodeId);
      const nodeDeviceIds = getNodeDeviceIds(node);
      try {
        const res = await api.designStudio.autoBindNode(store.state.scene.id, nodeId, {
          deviceId: nodeDeviceIds[0] || node?.deviceId || undefined,
          deviceIds: nodeDeviceIds,
          replaceExisting: false,
        });
        if (disposed) return;
        await reloadFullScene({ preserveSelection: true });
        if (disposed) return;
        const count = res.boundCount ?? res.bindings?.length ?? 0;
        toast(count > 0 ? `Auto-bound ${count} tag(s) to "${node?.label || nodeId}".` : 'No matching unmapped device tags found.');
        api.designStudio.getLiveTelemetry(store.state.scene.id)
          .then((snap) => livePatcher.ingestSnapshot(snap))
          .catch(() => {});
        if (count > 0) {
          actions.refreshProjectComm().catch(() => {});
          notifyWinccShell({ unlock: true, refreshFeaturePlan: true });
        }
      } catch (err) {
        toast(`Auto-bind failed: ${err.message}`);
      }
    },

    async setProjectFeatureMode(viewMode, { enabled = true } = {}) {
      if (!projectId || !['2d', '3d', 'both'].includes(viewMode)) return null;
      featureModeBusy = true;
      syncToolbarState();
      renderFeatureModeBanner();
      try {
        const res = await api.designStudio.setProjectFeatureMode(projectId, { enabled, viewMode });
        if (disposed) return null;
        if (res?.designFeature) {
          store.setDesignFeature(res.designFeature);
          bannerSelectedMode = res.designFeature.viewMode || viewMode;
        }
        if (res?.scene) {
          const prevSel = {
            nodeId: store.state.selectedNodeId,
            edgeId: store.state.selectedEdgeId,
            tab: store.state.inspectorTab,
          };
          store.setScene(res.scene);
          if (prevSel.nodeId || prevSel.edgeId) {
            store.setSelection(prevSel);
          }
        }
        enforceViewModeForCapabilities();
        syncToolbarState();
        renderFeatureModeBanner();
        notifyWinccShell({ unlock: true, refreshFeaturePlan: true });
        await loadViewport3D();
        if (disposed) return res;
        setTimeout(() => {
          if (disposed) return;
          canvas2d.fitToPlant();
          viewport3d.framePlant();
          viewport3d.resize();
        }, 40);
        toast(`Design Mode applied: ${FEATURE_MODE_LABELS[viewMode] || viewMode}.`);
        return res;
      } catch (err) {
        toast(`Failed to update Design Mode: ${err.message}`);
        return null;
      } finally {
        featureModeBusy = false;
        if (!disposed) {
          syncToolbarState();
          renderFeatureModeBanner();
        }
      }
    },

    async refreshProjectComm() {
      if (!projectId || disposed) return null;
      try {
        const res = await api.designStudio.getProjectComm(projectId);
        if (disposed) return null;
        store.setProjectComm({
          devices: res?.devices,
          mappings: res?.mappings,
          designFeature: res?.designFeature,
        });
        enforceViewModeForCapabilities();
        syncToolbarState();
        renderFeatureModeBanner();
        notifyWinccShell({ refreshDevices: true, refreshFeaturePlan: true });
        return res;
      } catch (err) {
        toast(`Refresh project communication failed: ${err.message}`);
        return null;
      }
    },

    async quickAddDeviceAndAttach(nodeId, payload) {
      if (!projectId) throw new Error('No active project selected.');
      try {
        const res = await api.projectComm.saveDeviceWithTags(projectId, payload);
        if (disposed) return res;
        const createdDevice = res?.device || res?.deviceConfig || null;
        const newDeviceId = createdDevice?.id || createdDevice?.deviceId || null;

        await actions.refreshProjectComm();
        notifyWinccShell({ unlock: true, refreshDevices: true, refreshFeaturePlan: true });

        if (nodeId && newDeviceId) {
          const curNode = store.getNode(nodeId);
          if (curNode) {
            const mergedIds = [...new Set([...getNodeDeviceIds(curNode), String(newDeviceId)])];
            await actions.updateNode(nodeId, {
              deviceIds: mergedIds,
              deviceId: mergedIds[0] || null,
            });
          }
        }

        const devLabel = createdDevice?.name || payload?.device?.name || 'Device';
        const tagCount = Array.isArray(payload?.selectedPoints) ? payload.selectedPoints.length : 0;
        toast(`Saved "${devLabel}" (${tagCount} tag${tagCount === 1 ? '' : 's'}) & attached to component.`);
        return res;
      } catch (err) {
        if (err?.code === 'TAG_LIMIT_EXCEEDED') {
          toast(`Tag limit exceeded: ${err.message}`);
        } else {
          toast(`Quick add device failed: ${err.message}`);
        }
        throw err;
      }
    },

    async addCatalogTagsToDevice(payload) {
      if (!projectId) throw new Error('No active project selected.');
      try {
        const res = await api.projectComm.saveDeviceWithTags(projectId, {
          ...payload,
          replaceDeviceMappings: false,
        });
        if (disposed) return res;
        await actions.refreshProjectComm();
        const count = Array.isArray(payload?.selectedPoints) ? payload.selectedPoints.length : 0;
        toast(`Added ${count} catalog tag${count === 1 ? '' : 's'} to "${payload?.device?.name || 'device'}".`);
        return res;
      } catch (err) {
        if (err?.code === 'TAG_LIMIT_EXCEEDED') {
          toast(`Tag limit exceeded: ${err.message}`);
        } else {
          toast(`Add catalog tags failed: ${err.message}`);
        }
        throw err;
      }
    },

    async updateSceneMeta(patch) {
      if (!store.state.scene?.id) return;
      try {
        const res = await api.designStudio.updateScene(store.state.scene.id, patch);
        store.setScene(res.scene);
        toast('Scene settings updated.');
      } catch (err) {
        toast(`Update scene failed: ${err.message}`);
      }
    },

    async upsertLayer(layerPayload) {
      if (!store.state.scene?.id) return;
      try {
        await api.designStudio.upsertLayer(store.state.scene.id, layerPayload);
        await reloadFullScene({ preserveSelection: true });
        toast(`Floor layer "${layerPayload.name}" saved.`);
      } catch (err) {
        toast(`Save layer failed: ${err.message}`);
      }
    },

    async deleteLayer(layerId) {
      if (!store.state.scene?.id) return;
      try {
        await api.designStudio.deleteLayer(store.state.scene.id, layerId);
        if (store.state.activeLayerId === layerId) store.setActiveLayerId('all');
        await reloadFullScene({ preserveSelection: false });
        toast('Floor layer removed.');
      } catch (err) {
        toast(`Delete layer failed: ${err.message}`);
      }
    },

    async validateScene() {
      if (!store.state.scene?.id) return;
      try {
        const res = await api.designStudio.validateScene(store.state.scene.id);
        store.setValidationReport(res);
        store.setSelection({ nodeId: null, edgeId: null });
        toast(
          res.valid
            ? `Scene valid (${(res.warnings || []).length} warning(s)).`
            : `Validation found ${(res.errors || []).length} error(s).`
        );
      } catch (err) {
        toast(`Validation failed: ${err.message}`);
      }
    },

    async saveRevision() {
      if (!store.state.scene?.id) return;
      const comment = window.prompt('Revision comment (optional):', 'Engineering checkpoint');
      if (comment === null) return;
      try {
        const res = await api.designStudio.saveRevision(store.state.scene.id, { comment });
        await reloadFullScene({ preserveSelection: true });
        toast(`Saved Revision #${res.revision?.revisionNumber || ''}.`);
      } catch (err) {
        toast(`Save revision failed: ${err.message}`);
      }
    },

    async rollbackRevision(revNum) {
      if (!store.state.scene?.id) return;
      try {
        const res = await api.designStudio.rollbackRevision(store.state.scene.id, revNum);
        store.clearHistory();
        store.setScene(res.scene);
        await reloadFullScene({ preserveSelection: false });
        canvas2d.fitToPlant();
        viewport3d.framePlant();
        toast(`Rolled back scene to Revision #${revNum}.`);
      } catch (err) {
        toast(`Rollback failed: ${err.message}`);
      }
    },

    async setupZones(payload) {
      if (!store.state.scene?.id) return null;
      try {
        const res = await api.designStudio.setupZones(store.state.scene.id, payload);
        await reloadFullScene({ preserveSelection: false });
        if (payload?.mainViewMode && ['cards', 'components'].includes(payload.mainViewMode)) {
          store.setMainViewMode(payload.mainViewMode);
        } else if ((res?.zones?.length || 0) === 0) {
          store.setMainViewMode('components');
        }
        syncZoneStageVisibility();
        syncToolbarState();
        notifyDesignZonesChanged();
        const cnt = store.getZones().length;
        toast(cnt === 0 ? 'Configured single Main Canvas (0 zones).' : `Configured ${cnt} dynamic zone${cnt === 1 ? '' : 's'}.`);
        return res;
      } catch (err) {
        toast(`Zone setup failed: ${err.message}`);
        throw err;
      }
    },

    async createZone(payload) {
      if (!store.state.scene?.id) return null;
      try {
        const res = await api.designStudio.createZone(store.state.scene.id, payload);
        await reloadFullScene({ preserveSelection: true });
        syncZoneStageVisibility();
        syncToolbarState();
        notifyDesignZonesChanged();
        toast(`Created zone "${res?.zone?.name || payload?.name || 'Zone'}".`);
        return res?.zone || null;
      } catch (err) {
        toast(`Create zone failed: ${err.message}`);
        throw err;
      }
    },

    async updateZone(zoneId, patch) {
      if (!store.state.scene?.id || !zoneId) return null;
      try {
        const res = await api.designStudio.updateZone(store.state.scene.id, zoneId, patch);
        if (res?.zone) {
          store.upsertZoneLocal(res.zone);
          // Also sync linked layer name locally if zone was renamed
          if (patch?.name && res.zone.layerId && Array.isArray(store.state.scene?.layers)) {
            const linked = store.state.scene.layers.find((l) => l.id === res.zone.layerId);
            if (linked) linked.name = res.zone.name;
          }
        }
        syncFloorSelect();
        syncToolbarState();
        notifyDesignZonesChanged();
        toast(`Updated zone "${res?.zone?.name || zoneId}".`);
        return res?.zone || null;
      } catch (err) {
        toast(`Update zone failed: ${err.message}`);
        throw err;
      }
    },

    async deleteZone(zoneId) {
      if (!store.state.scene?.id || !zoneId) return null;
      try {
        await api.designStudio.deleteZone(store.state.scene.id, zoneId);
        store.removeZoneLocal(zoneId);
        syncZoneStageVisibility();
        syncToolbarState();
        notifyDesignZonesChanged();
        toast('Zone removed.');
        return { deleted: true, zoneId };
      } catch (err) {
        toast(`Delete zone failed: ${err.message}`);
        throw err;
      }
    },

    async publishZone(zoneId, payload = { published: true }) {
      if (!store.state.scene?.id || !zoneId) return null;
      try {
        const res = await api.designStudio.publishZone(store.state.scene.id, zoneId, payload);
        if (res?.zone) {
          store.upsertZoneLocal(res.zone);
        }
        syncToolbarState();
        notifyDesignZonesChanged();
        toast(
          res?.zone?.publishedToMain
            ? `Published "${res.zone.name}" to Main View.`
            : `Marked "${res?.zone?.name || 'Zone'}" as Draft.`
        );
        return res?.zone || null;
      } catch (err) {
        toast(`Publish zone failed: ${err.message}`);
        throw err;
      }
    },

    async saveZoneLayouts(layouts) {
      if (!store.state.scene?.id || !Array.isArray(layouts) || layouts.length === 0) return null;
      try {
        const res = await api.designStudio.saveZoneLayouts(store.state.scene.id, layouts);
        if (Array.isArray(res?.zones)) {
          store.setZonesLocal(res.zones);
        }
        notifyDesignZonesChanged();
        return res;
      } catch (err) {
        toast(`Save zone layout failed: ${err.message}`);
        return null;
      }
    },

    async switchMainViewMode(mode) {
      if (!['cards', 'components'].includes(mode)) return;
      store.setMainViewMode(mode);
      syncZoneStageVisibility();
      syncToolbarState();
      notifyDesignZonesChanged();
      if (mode === 'components') {
        setTimeout(() => {
          if (disposed) return;
          canvas2d.render();
          canvas2d.fitToPlant();
          viewport3d.resize();
        }, 30);
      }
      const sceneId = store.state.scene?.id;
      if (sceneId && !isOperatorOnly && !isStandaloneRuntime) {
        try {
          await api.designStudio.updateScene(sceneId, { mainViewMode: mode });
        } catch (err) {
          if (err?.status !== 403) {
            toast(`Switched Main View locally (save failed: ${err.message})`);
          }
        }
      }
    },

    async ackZoneAlarms(zoneId, alarms = []) {
      const sceneId = store.state.scene?.id;
      if (!sceneId || !Array.isArray(alarms) || alarms.length === 0) return;
      let ackedCount = 0;
      for (const alarm of alarms) {
        const key = typeof alarm === 'string' ? alarm : String(alarm?.alarmKey || '').trim();
        if (!key) continue;
        try {
          await api.designStudio.ackAlarm(sceneId, key);
          store.markAlarmAcked(key, store.state.actor);
          ackedCount += 1;
        } catch (err) {
          toast(`Alarm ACK failed: ${err.message}`);
          break;
        }
      }
      if (ackedCount > 0) {
        zoneCardsView?.patchLive?.();
        notifyDesignZonesChanged();
        toast(`Acknowledged ${ackedCount} active alarm${ackedCount === 1 ? '' : 's'} (ISA-18.2).`);
      }
    },

    openZonesSetupModal() {
      openZonesSetupModal();
    },
  };

  if (isOperatorOnly) {
    const operatorAllowedActions = new Set(['switchMainViewMode', 'ackZoneAlarms']);
    for (const key of Object.keys(actions)) {
      if (!operatorAllowedActions.has(key)) {
        actions[key] = async () => null;
      }
    }
  }

  // ==================== MOUNT SUB-PANELS ====================
  const libraryPanel = isOperatorOnly
    ? null
    : createLibraryPanel(pane.querySelector('#dsLibDock'), store, api, actions, { toast });
  const canvas2d = createCanvas2D(pane.querySelector('#dsPane2d'), store, actions);
  const zoneCardsView = createZoneCardsView(zoneCardsHostEl, store, actions, {
    isOperatorOnly,
    toast,
    onRollupsUpdated: () => {
      notifyDesignZonesChanged();
    },
  });
  let viewport3d = createNoopViewport3D();
  let viewport3dMounted = false;
  let viewport3dLoadPromise = null;

  const inspectorPanel = createInspectorPanel(pane.querySelector('#dsInspDock'), store, api, actions, {
    toast,
    isOperatorOnly,
    isStandaloneRuntime,
    onOpenFloatingFaceplate: (nodeId) => faceplateModals?.openForNode?.(nodeId),
    onConfigureFaceplate: (nodeId) => openNodeFaceplateConfigurator(nodeId, { isRuntimeAdminEdit: false }),
  });
  const livePatcher = createLivePatcher(store, { canvas2d, viewport3d, inspector: inspectorPanel });

  function shouldMountViewport3D() {
    if (disposed || !store.state.scene) return false;
    const df = store.state.designFeature;
    const allow3d = df?.capabilities?.allow3d;
    if (df?.enabled && allow3d === false) return false;
    if (isOperatorOnly && allow3d === false) return false;
    return true;
  }

  function clearViewport3DFallback(pane3dEl) {
    if (!pane3dEl) return;
    pane3dEl.querySelectorAll('.ds-3d-fallback').forEach((el) => el.remove());
  }

  function renderViewport3DFallback(err) {
    if (disposed) return;
    const pane3dEl = pane.querySelector('#dsPane3d');
    if (!pane3dEl) return;
    const reason = String(err?.message || '').trim() || 'Unable to initialize Three.js 3D viewport.';
    const canFallback2d = isViewModeAllowed('2d');
    pane3dEl.replaceChildren();

    const wrapper = document.createElement('div');
    wrapper.className = 'ds-empty ds-3d-fallback';
    wrapper.setAttribute('role', 'alert');
    wrapper.innerHTML = `
      <div class="ds-empty-card">
        <span class="ds-badge b3d">3D DIAGNOSTIC</span>
        <div class="ds-empty-title">3D Viewport Unavailable</div>
        <div class="ds-empty-desc">${escHtml(reason)}</div>
        <div class="ds-empty-desc">
          Verify WebGL hardware acceleration is enabled in your browser settings and GPU drivers are available, then retry loading 3D.
        </div>
        <div style="display:flex;gap:8px;margin-top:6px;flex-wrap:wrap;justify-content:center;">
          <button type="button" class="ds-btn primary" id="dsRetry3dBtn">Retry 3D</button>
          ${canFallback2d ? '<button type="button" class="ds-btn" id="dsFallback2dBtn">Switch to 2D</button>' : ''}
        </div>
      </div>
    `;
    pane3dEl.appendChild(wrapper);

    wrapper.querySelector('#dsRetry3dBtn')?.addEventListener('click', async () => {
      if (disposed) return;
      clearViewport3DFallback(pane3dEl);
      await loadViewport3D();
      if (!disposed && viewport3dMounted) {
        viewport3d.resize();
        if (!viewport3d?.isWalking?.()) {
          viewport3d.framePlant();
        }
      }
    });

    wrapper.querySelector('#dsFallback2dBtn')?.addEventListener('click', () => {
      if (disposed) return;
      switchViewportMode('2d');
    });
  }

  let viewport3dImportRetry = 0;

  async function loadViewport3D() {
    if (disposed || viewport3dMounted) return viewport3d;
    if (!shouldMountViewport3D()) return viewport3d;
    if (viewport3dLoadPromise) return viewport3dLoadPromise;

    viewport3dLoadPromise = (async () => {
      let instance = null;
      let importFailed = false;
      try {
        let mod;
        try {
          const spec = viewport3dImportRetry > 0
            ? `./viewport3d.js?retry=${viewport3dImportRetry}`
            : './viewport3d.js';
          mod = await import(spec);
        } catch (importErr) {
          importFailed = true;
          throw importErr;
        }
        if (disposed || !shouldMountViewport3D()) return viewport3d;
        const pane3dEl = pane.querySelector('#dsPane3d');
        if (!pane3dEl) {
          return viewport3d;
        }
        if (typeof mod?.createViewport3D !== 'function') {
          throw new Error('3D viewport module did not export createViewport3D().');
        }
        clearViewport3DFallback(pane3dEl);
        instance = mod.createViewport3D(pane3dEl, store, actions);
        if (disposed) {
          instance?.dispose?.();
          instance = null;
          return viewport3d;
        }
        if (store.state.scene) {
          instance.render();
        }
        viewport3d = instance;
        viewport3dMounted = true;
        livePatcher.setTargets({ viewport3d });
        if (store.state.liveValues?.size > 0 || store.state.evaluatedNodes?.size > 0) {
          livePatcher.reapplyAll();
        }
        return viewport3d;
      } catch (err) {
        if (importFailed) {
          viewport3dImportRetry += 1;
        }
        try {
          instance?.dispose?.();
        } catch {
          // ignore cleanup failure on partial mount
        }
        viewport3dMounted = false;
        console.warn('[design-studio] 3D viewport unavailable; falling back to no-op stub:', err?.message || err);
        viewport3d = createNoopViewport3D();
        livePatcher.setTargets({ viewport3d });
        renderViewport3DFallback(err);
        return viewport3d;
      } finally {
        viewport3dLoadPromise = null;
      }
    })();

    return viewport3dLoadPromise;
  }

  function resolveEffectiveRole() {
    return (
      ctx?.getRole?.()
      || ctx?.currentUser?.role
      || ctx?.user?.role
      || ctx?.role
      || (typeof window !== 'undefined' && (window.__mergeCurrentUser?.role || window.__mergeBuilderUser?.role))
      || store.state.role
      || 'viewer'
    );
  }

  function resolveEffectiveActor() {
    return (
      ctx?.getActor?.()
      || ctx?.actor
      || ctx?.user?.username
      || ctx?.currentUser?.username
      || store.state.actor
      || resolveEffectiveRole()
    );
  }

  function resolveEffectiveIsAdmin() {
    if (ctx?.isAdmin === true || ctx?.user?.is_admin === true || ctx?.user?.is_admin === 1) return true;
    const r = String(resolveEffectiveRole() || '').trim().toLowerCase();
    return r === 'admin' || r === 'administrator' || r === 'publisher' || r === 'engineer';
  }

  function openNodeFaceplateConfigurator(nodeId, { model = null, isRuntimeAdminEdit = false } = {}) {
    if (disposed || !nodeId) return;
    const node = store.getNode(nodeId);
    if (!node) {
      toast('Select a component first to configure its Live Popup Faceplate.');
      return;
    }
    if (!resolveEffectiveIsAdmin()) {
      toast('Admin or Engineer role is required to configure Live Popup faceplates.');
      return;
    }
    activeFaceplateConfigModal?.close?.();
    activeFaceplateConfigModal = openFaceplateConfiguratorModal({
      node,
      model,
      projectTags: store.state.projectTags || [],
      isRuntimeAdminEdit: Boolean(isRuntimeAdminEdit || isStandaloneRuntime),
      actor: resolveEffectiveActor(),
      role: resolveEffectiveRole(),
      async onSave(nextConfig, { auditSummary = '' } = {}) {
        if (disposed) return;
        const latestNode = store.getNode(nodeId) || node;
        if (isStandaloneRuntime) {
          const res = await api.designStudio.saveStandaloneFaceplate(nodeId, nextConfig, { auditSummary });
          if (res?.node) {
            store.upsertNodeLocal(res.node);
          } else {
            const nextStyle = { ...(latestNode.styleOverrides || {}), faceplateConfig: nextConfig };
            store.upsertNodeLocal({ ...latestNode, styleOverrides: nextStyle });
          }
          faceplateModals?.syncFromStore?.();
          toast(`Saved faceplate config for "${latestNode.label || nodeId}" (audit logged).`);
          return;
        }
        const nextStyle = {
          ...(latestNode.styleOverrides && typeof latestNode.styleOverrides === 'object' ? latestNode.styleOverrides : {}),
          faceplateConfig: nextConfig,
        };
        await actions.updateNode(nodeId, { styleOverrides: nextStyle });
        faceplateModals?.syncFromStore?.();
      },
      onClose() {
        activeFaceplateConfigModal = null;
      },
    });
  }

  const faceplateModals = createFaceplateModalManager({
    hostEl: stageEl,
    store,
    api,
    projectId,
    isStandaloneRuntime,
    allowOperatorCommWrite: Boolean(ctx?.allowOperatorCommWrite ?? isStandaloneRuntime),
    getCurrentRole: resolveEffectiveRole,
    getCurrentActor: resolveEffectiveActor,
    getIsAdmin: resolveEffectiveIsAdmin,
    onEditFaceplate: (nodeId, model) => {
      openNodeFaceplateConfigurator(nodeId, {
        model,
        isRuntimeAdminEdit: isStandaloneRuntime || store.state.studioMode === 'live',
      });
    },
    onOpenChange: () => {
      if (!disposed) syncToolbarState();
    },
    onCommSnapshot(snap) {
      if (disposed || !snap || typeof snap !== 'object') return;
      const rawTags = snap.tags && typeof snap.tags === 'object' ? snap.tags : null;
      if (!rawTags) return;
      const tagMetaByKey = new Map();
      for (const m of store.state.projectTags || []) {
        const k = m?.tag || m?.tagKey || m?.name;
        if (k) tagMetaByKey.set(k, m);
      }
      const normalizedTags = {};
      for (const [tagKey, entry] of Object.entries(rawTags)) {
        if (!tagKey || !entry || typeof entry !== 'object') continue;
        const meta = tagMetaByKey.get(tagKey);
        const prev = store.state.liveValues.get(tagKey);
        normalizedTags[tagKey] = {
          value: entry.value !== undefined ? entry.value : null,
          quality: String(entry.quality || 'DISCONNECTED').toUpperCase(),
          timestampMs: entry.timestampMs ?? entry.timestamp ?? prev?.timestampMs ?? Date.now(),
          unit: entry.unit || meta?.unit || prev?.unit || '',
          dataType: entry.dataType || meta?.type || prev?.dataType || '',
          deviceId: entry.deviceId || meta?.deviceId || prev?.deviceId || '',
          error: entry.error || '',
        };
      }
      if (Object.keys(normalizedTags).length > 0) {
        if (typeof store.patchLiveValues === 'function') {
          store.patchLiveValues(normalizedTags);
        }
        livePatcher.ingestDelta({ tags: normalizedTags, tsMs: Date.now() });
        // Refresh zone card & WinCC sidebar alarm rollups immediately on faceplate comm snapshots
        zoneCardsView?.patchLive?.();
      }
    },
    onOpenCommSetup(dev) {
      const devId = dev?.id || dev?.deviceId;
      if (devId && typeof window !== 'undefined') {
        try {
          window.__mergeSingleDeviceFocus = String(devId);
        } catch {
          // ignore
        }
      }
      if (typeof ctx?.openCommSetup === 'function') {
        ctx.openCommSetup(dev);
      } else if (typeof ctx?.openCommView === 'function') {
        ctx.openCommView(dev);
      } else {
        (ctx?.setView || ctx?.navigate)?.('collectors');
      }
    },
  });

  // ==================== ZONES, SAFE-FRAME & DISPLAY PROFILE SYNC ====================
  function notifyDesignZonesChanged() {
    if (disposed || typeof ctx?.onDesignZonesChanged !== 'function') return;
    try {
      ctx.onDesignZonesChanged({
        zones: store.getZones(),
        activeZoneId: store.state.activeZoneId || 'main',
        mainViewMode: store.state.mainViewMode || 'components',
        alarmRollups: zoneCardsView?.getAlarmRollups?.() || {},
      });
    } catch {
      // Never let host sidebar hook errors break studio rendering
    }
  }

  function isZoneCardsViewActive() {
    const zones = store.getZones();
    return (
      zones.length > 0 &&
      (store.state.activeZoneId || 'main') === 'main' &&
      store.state.mainViewMode === 'cards'
    );
  }

  function syncZoneStageVisibility() {
    if (disposed) return;
    const showCards = isZoneCardsViewActive();
    if (zoneCardsHostEl) {
      zoneCardsHostEl.style.display = showCards ? 'flex' : 'none';
    }
    if (stagePanesEl) {
      stagePanesEl.style.display = showCards ? 'none' : '';
    }
    if (showCards) {
      zoneCardsView?.render?.();
    }
    syncSafeFrameOverlay();
  }

  let safeFrameMountPromise = null;
  function syncSafeFrameOverlay() {
    if (disposed) return;
    const dp = store.state.displayProfile;
    const shouldShow = Boolean(
      !isOperatorOnly &&
      !studioWorkspace?.isClientPreview?.() &&
      store.state.studioMode === 'edit' &&
      dp?.showSafeFrame &&
      !isZoneCardsViewActive() &&
      store.state.viewMode !== '3d'
    );

    if (!shouldShow) {
      safeFrameOverlay?.setVisible?.(false);
      return;
    }

    const targetHost = pane.querySelector('#dsPane2d .ds-viewport-body') || pane.querySelector('#dsPane2d');
    if (!targetHost) return;

    if (safeFrameOverlay) {
      safeFrameOverlay.update(dp);
      safeFrameOverlay.setVisible(true);
      return;
    }

    if (safeFrameMountPromise) return;
    safeFrameMountPromise = (async () => {
      try {
        const mod = await tryLoadScreenFrameOverlayModule();
        if (disposed) return;
        const latestDp = store.state.displayProfile;
        const factory = mod?.createScreenFrameOverlay || createFallbackSafeFrameOverlay;
        safeFrameOverlay = factory(targetHost, latestDp);
        safeFrameOverlay.setVisible(
          Boolean(
            !isOperatorOnly &&
            !studioWorkspace?.isClientPreview?.() &&
            store.state.studioMode === 'edit' &&
            latestDp?.showSafeFrame &&
            !isZoneCardsViewActive() &&
            store.state.viewMode !== '3d'
          )
        );
      } finally {
        safeFrameMountPromise = null;
      }
    })();
  }

  function closeZoneSetupModal() {
    if (activeZoneSetupModalEl) {
      activeZoneSetupModalEl.remove();
      activeZoneSetupModalEl = null;
    }
  }

  function closeDisplayRatioModal() {
    if (activeDisplayRatioModalHandle) {
      try {
        activeDisplayRatioModalHandle.close?.();
      } catch {
        // ignore close failure
      }
      activeDisplayRatioModalHandle = null;
    }
  }

  function openFallbackDisplayRatioModal(initialProfile, onSave) {
    const seed = { ...FALLBACK_DISPLAY_PROFILE, ...(initialProfile || {}) };
    const backdrop = document.createElement('div');
    backdrop.className = 'ds-modal-backdrop';
    backdrop.innerHTML = `
      <div class="ds-modal" role="dialog" aria-modal="true" aria-label="Target HMI Screen Ratio">
        <div class="ds-modal-head">
          <div class="ds-modal-title">
            <span class="ds-badge b-pair">TARGET DISPLAY</span>
            <span>Target HMI Screen Ratio &amp; Safe-Frame</span>
          </div>
          <button type="button" class="ds-btn xs" id="dsDpCloseBtn">Close</button>
        </div>
        <div class="ds-modal-body">
          <div class="ds-field">
            <label class="ds-label">Screen Preset</label>
            <select class="ds-select" id="dsDpPresetSel">
              ${FALLBACK_SCREEN_PRESETS.map((p) => (
                p.id === 'custom'
                  ? `<option value="custom"${seed.presetId === 'custom' ? ' selected' : ''}>${escHtml(p.label)}…</option>`
                  : `<option value="${escHtml(p.id)}"${p.id === seed.presetId ? ' selected' : ''}>${escHtml(p.label)} (${p.width}×${p.height} · ${escHtml(p.aspectRatio)})</option>`
              )).join('')}
            </select>
          </div>
          <div class="ds-grid-2">
            <div class="ds-field">
              <label class="ds-label">Width (px)</label>
              <input type="number" class="ds-input" id="dsDpW" min="800" max="7680" value="${escHtml(seed.width)}" />
            </div>
            <div class="ds-field">
              <label class="ds-label">Height (px)</label>
              <input type="number" class="ds-input" id="dsDpH" min="600" max="4320" value="${escHtml(seed.height)}" />
            </div>
          </div>
          <div class="ds-grid-2">
            <div class="ds-field">
              <label class="ds-label">Fit Mode</label>
              <select class="ds-select" id="dsDpFit">
                <option value="contain"${seed.fitMode !== 'reflow' ? ' selected' : ''}>Contain (Aspect-Safe)</option>
                <option value="reflow"${seed.fitMode === 'reflow' ? ' selected' : ''}>Reflow</option>
              </select>
            </div>
            <div class="ds-field">
              <label class="ds-label">Input Profile</label>
              <select class="ds-select" id="dsDpInput">
                <option value="desktop"${seed.inputProfile !== 'touch' ? ' selected' : ''}>Desktop</option>
                <option value="touch"${seed.inputProfile === 'touch' ? ' selected' : ''}>Touch HMI (≥40px)</option>
              </select>
            </div>
          </div>
          <label style="display:flex;align-items:center;gap:8px;font-size:11.5px;cursor:pointer;">
            <input type="checkbox" id="dsDpSafeFrame"${seed.showSafeFrame ? ' checked' : ''} />
            <span>Show non-interactive target-screen Safe-Frame overlay on 2D canvas (Edit Mode)</span>
          </label>
        </div>
        <div class="ds-modal-foot">
          <button type="button" class="ds-btn" id="dsDpCancelBtn">Cancel</button>
          <button type="button" class="ds-btn primary" id="dsDpSaveBtn">Save Display Profile</button>
        </div>
      </div>
    `;

    const presetSel = backdrop.querySelector('#dsDpPresetSel');
    const wInput = backdrop.querySelector('#dsDpW');
    const hInput = backdrop.querySelector('#dsDpH');
    presetSel.addEventListener('change', () => {
      const match = FALLBACK_SCREEN_PRESETS.find((p) => p.id === presetSel.value);
      if (match && match.width > 0 && match.height > 0) {
        wInput.value = String(match.width);
        hInput.value = String(match.height);
      }
    });

    const close = () => {
      backdrop.remove();
      if (activeDisplayRatioModalHandle?.el === backdrop) {
        activeDisplayRatioModalHandle = null;
      }
    };

    backdrop.querySelector('#dsDpCloseBtn').addEventListener('click', close);
    backdrop.querySelector('#dsDpCancelBtn').addEventListener('click', close);
    backdrop.addEventListener('click', (ev) => {
      if (ev.target === backdrop) close();
    });
    backdrop.querySelector('#dsDpSaveBtn').addEventListener('click', () => {
      const width = Math.max(800, Math.min(7680, Math.round(Number(wInput.value) || 1920)));
      const height = Math.max(600, Math.min(4320, Math.round(Number(hInput.value) || 1080)));
      onSave({
        presetId: presetSel.value,
        width,
        height,
        aspectRatio: computeSimpleAspectLabel(width, height),
        fitMode: backdrop.querySelector('#dsDpFit').value === 'reflow' ? 'reflow' : 'contain',
        inputProfile: backdrop.querySelector('#dsDpInput').value === 'touch' ? 'touch' : 'desktop',
        showSafeFrame: Boolean(backdrop.querySelector('#dsDpSafeFrame').checked),
        minReadableFontPx: Number(seed.minReadableFontPx) || 11,
        autoCollapseSidebarBelowPx: Number(seed.autoCollapseSidebarBelowPx) || 1280,
      });
      close();
    });

    document.body.appendChild(backdrop);
    return { el: backdrop, close };
  }

  async function openDisplayRatioPicker() {
    if (isOperatorOnly || disposed) return;
    closeDisplayRatioModal();
    const initial = store.state.displayProfile || FALLBACK_DISPLAY_PROFILE;

    const handleSaveProfile = async (nextProfile) => {
      if (disposed || !nextProfile) return;
      store.setDisplayProfile(nextProfile);
      syncToolbarState();
      syncSafeFrameOverlay();
      if (projectId && !isStandaloneRuntime) {
        try {
          const saved = await api.displayProfile.saveDisplayProfile(projectId, nextProfile);
          if (!disposed && saved) {
            store.setDisplayProfile(saved);
            syncToolbarState();
            syncSafeFrameOverlay();
          }
          toast(`Target Display Profile saved: ${formatDisplayRatioButtonLabel(saved || nextProfile)}.`);
        } catch (err) {
          toast(`Display Profile applied locally (save failed: ${err.message})`);
        }
      }
    };

    const mod = await tryLoadDisplayRatioModalModule();
    if (disposed) return;
    if (mod && typeof mod.openDisplayRatioModal === 'function') {
      activeDisplayRatioModalHandle = mod.openDisplayRatioModal({
        initialProfile: initial,
        title: 'Target HMI Screen Ratio',
        subtitle: 'Configure target operator resolution, safe-frame overlay, and aspect-safe 3D camera FOV.',
        saveLabel: 'Apply & Save',
        skipLabel: 'Cancel',
        onSave: handleSaveProfile,
        onSkip: () => {
          activeDisplayRatioModalHandle = null;
        },
      });
    } else {
      activeDisplayRatioModalHandle = openFallbackDisplayRatioModal(initial, handleSaveProfile);
    }
  }

  function openZonesSetupModal() {
    if (isOperatorOnly || disposed) return;
    closeZoneSetupModal();

    const backdrop = document.createElement('div');
    backdrop.className = 'ds-modal-backdrop';

    function renderModalContent() {
      const zones = store.getZones();
      const currentMode = store.state.mainViewMode || 'cards';

      backdrop.innerHTML = `
        <div class="ds-modal wide" role="dialog" aria-modal="true" aria-label="Dynamic Plant Zones Setup">
          <div class="ds-modal-head">
            <div class="ds-modal-title">
              <span class="ds-badge b-pair">DYNAMIC ZONES</span>
              <span>Configure Plant Zones &amp; Main View Mode</span>
            </div>
            <button type="button" class="ds-btn xs" id="dsZonesModalCloseBtn">Close</button>
          </div>
          <div class="ds-modal-body">
            <div id="dsZonesModalMsg"></div>
            <div class="ds-grid-2">
              <div class="ds-field">
                <label class="ds-label">Number of Zones (0 = Single Main Canvas, 1..64 = Dynamic Zones)</label>
                <input type="number" class="ds-input" id="dsZonesCountInput" min="0" max="64" value="${escHtml(zones.length)}" placeholder="0 for single Main Canvas" />
                <span class="ds-muted-note">Empty or <strong>0</strong> defaults cleanly to 1 Main Canvas (no sub-zones). Existing populated zones are never destroyed.</span>
              </div>
              <div class="ds-field">
                <label class="ds-label">Main Plant View Mode</label>
                <select class="ds-select" id="dsZonesMainModeSel">
                  <option value="cards"${currentMode === 'cards' ? ' selected' : ''}>Zone Card Architecture (ISA-101 Cards + ERD Links)</option>
                  <option value="components"${currentMode === 'components' ? ' selected' : ''}>Full Component Canvas (Zone Top Header Framing)</option>
                </select>
                <label style="display:flex;align-items:center;gap:6px;margin-top:6px;font-size:11px;cursor:pointer;">
                  <input type="checkbox" id="dsZonesPruneEmpty" />
                  <span>Prune empty trailing zones when reducing count</span>
                </label>
              </div>
            </div>

            <div style="display:flex;justify-content:flex-end;gap:8px;">
              <button type="button" class="ds-btn primary sm" id="dsZonesApplySetupBtn">Apply Zone Count</button>
            </div>

            <div class="ds-zc-modal-divider"></div>

            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <strong style="font-size:12px;">Existing Zones (${zones.length})</strong>
              <button type="button" class="ds-btn xs" id="dsZonesAddOneBtn">+ Add Named Zone</button>
            </div>

            <div class="ds-zones-manage-list" id="dsZonesManageList">
              ${zones.length === 0
                ? '<div class="ds-muted-note">Currently in Single-Canvas Mode (0 zones). Enter a count above or click <strong>+ Add Named Zone</strong> to split into zones.</div>'
                : zones.map((z, idx) => {
                  const cnt = store.getZoneNodes(z.zoneId).length;
                  return `
                    <div class="ds-zone-manage-row" data-zone-row="${escHtml(z.zoneId)}">
                      <span class="ds-badge">Zone ${idx + 1}</span>
                      <input type="text" class="ds-input sm" data-zone-name-input="${escHtml(z.zoneId)}" value="${escHtml(z.name)}" style="flex:1;" />
                      <span class="ds-muted-note" style="min-width:64px;text-align:right;">${cnt} asset${cnt === 1 ? '' : 's'}</span>
                      <button type="button" class="ds-btn xs" data-zone-save-name="${escHtml(z.zoneId)}">Save</button>
                      <button type="button" class="ds-btn xs${z.publishedToMain ? ' ok' : ''}" data-zone-pub="${escHtml(z.zoneId)}">${z.publishedToMain ? 'Published' : 'Draft'}</button>
                      <button type="button" class="ds-btn xs primary" data-zone-open="${escHtml(z.zoneId)}">Open →</button>
                      <button type="button" class="ds-btn xs danger" data-zone-del="${escHtml(z.zoneId)}" title="Delete Zone">Del</button>
                    </div>
                  `;
                }).join('')}
            </div>
          </div>
          <div class="ds-modal-foot">
            <button type="button" class="ds-btn" id="dsZonesModalDoneBtn">Done</button>
          </div>
        </div>
      `;

      const msgEl = backdrop.querySelector('#dsZonesModalMsg');
      const countInput = backdrop.querySelector('#dsZonesCountInput');
      const modeSel = backdrop.querySelector('#dsZonesMainModeSel');
      const pruneChk = backdrop.querySelector('#dsZonesPruneEmpty');

      backdrop.querySelector('#dsZonesModalCloseBtn').addEventListener('click', closeZoneSetupModal);
      backdrop.querySelector('#dsZonesModalDoneBtn').addEventListener('click', closeZoneSetupModal);

      backdrop.querySelector('#dsZonesApplySetupBtn').addEventListener('click', async (ev) => {
        const btn = ev.currentTarget;
        const rawVal = String(countInput.value ?? '').trim();
        const zoneCount = rawVal === '' ? 0 : Number(rawVal);
        if (!Number.isInteger(zoneCount) || zoneCount < 0 || zoneCount > 64) {
          msgEl.innerHTML = `<div class="ds-inline-error">Zone count must be an integer between 0 and 64.</div>`;
          return;
        }
        btn.disabled = true;
        btn.textContent = 'Applying…';
        try {
          await actions.setupZones({
            zoneCount,
            mainViewMode: zoneCount === 0 ? 'components' : modeSel.value,
            resetEmpty: Boolean(pruneChk.checked),
          });
          renderModalContent();
        } catch (err) {
          msgEl.innerHTML = `<div class="ds-inline-error">${escHtml(err.message)}</div>`;
          btn.disabled = false;
          btn.textContent = 'Apply Zone Count';
        }
      });

      backdrop.querySelector('#dsZonesAddOneBtn').addEventListener('click', async () => {
        const nextNum = store.getZones().length + 1;
        const name = window.prompt('New Zone Name:', `Zone ${nextNum}`);
        if (!name || !name.trim()) return;
        try {
          await actions.createZone({ name: name.trim(), publishedToMain: true });
          renderModalContent();
        } catch (err) {
          msgEl.innerHTML = `<div class="ds-inline-error">${escHtml(err.message)}</div>`;
        }
      });

      backdrop.querySelector('#dsZonesManageList')?.addEventListener('click', async (ev) => {
        const saveBtn = ev.target.closest('[data-zone-save-name]');
        if (saveBtn) {
          const zid = saveBtn.dataset.zoneSaveName;
          const inp = backdrop.querySelector(`[data-zone-name-input="${CSS.escape(zid)}"]`);
          const newName = String(inp?.value || '').trim();
          if (!newName) return;
          await actions.updateZone(zid, { name: newName });
          renderModalContent();
          return;
        }
        const pubBtn = ev.target.closest('[data-zone-pub]');
        if (pubBtn) {
          const zid = pubBtn.dataset.zonePub;
          const z = store.getZoneById(zid);
          if (z) {
            await actions.publishZone(zid, { published: !z.publishedToMain });
            renderModalContent();
          }
          return;
        }
        const openBtn = ev.target.closest('[data-zone-open]');
        if (openBtn) {
          store.setActiveZoneId(openBtn.dataset.zoneOpen);
          closeZoneSetupModal();
          return;
        }
        const delBtn = ev.target.closest('[data-zone-del]');
        if (delBtn) {
          const zid = delBtn.dataset.zoneDel;
          const z = store.getZoneById(zid);
          if (!z) return;
          if (!window.confirm(`Delete zone "${z.name}"? (Underlying equipment nodes remain intact on their layer.)`)) return;
          await actions.deleteZone(zid);
          renderModalContent();
        }
      });
    }

    backdrop.addEventListener('click', (ev) => {
      if (ev.target === backdrop) closeZoneSetupModal();
    });

    renderModalContent();
    document.body.appendChild(backdrop);
    activeZoneSetupModalEl = backdrop;
  }

  // ==================== TOOLBAR SYNC & EVENTS ====================
  function syncFloorSelect() {
    const layers = store.state.scene?.layers || [];
    const cur = store.state.activeLayerId || 'all';
    floorFilterSel.innerHTML = [
      `<option value="all"${cur === 'all' ? ' selected' : ''}>All Floors (${layers.length})</option>`,
      ...layers.map(
        (l) =>
          `<option value="${escHtml(l.id)}"${cur === l.id ? ' selected' : ''}>${escHtml(l.name)} (${Number(l.elevationM || 0).toFixed(1)}m)</option>`
      ),
    ].join('');
  }

  function syncToolbarState() {
    if (isOperatorOnly) {
      store.state.studioMode = 'live';
      store.state.showLibDock = false;
    }

    const df = store.state.designFeature;
    const featureLabel = FEATURE_MODE_LABELS[df?.viewMode] || '2D + 3D';
    const zones = store.getZones();
    const activeZone = store.getActiveZone();
    const isMainView = !activeZone;
    const isLive = store.state.studioMode === 'live';

    // Hybrid Main View controls vs Individual Zone Page controls
    if (mainViewModeSeg) {
      const showMainToggle = isMainView && zones.length > 0;
      mainViewModeSeg.style.display = showMainToggle ? 'inline-flex' : 'none';
      mainViewModeSeg.querySelectorAll('[data-main-mode]').forEach((b) => {
        b.classList.toggle('active', b.dataset.mainMode === store.state.mainViewMode);
      });
    }

    if (zoneNavGroupEl) {
      zoneNavGroupEl.style.display = isMainView ? 'none' : 'inline-flex';
    }
    if (zoneBreadcrumbEl && activeZone) {
      const zIdx = zones.findIndex((z) => z.zoneId === activeZone.zoneId);
      const numLabel = zIdx >= 0 ? `Zone ${zIdx + 1} · ` : '';
      zoneBreadcrumbEl.textContent = `Main › ${numLabel}${activeZone.name || activeZone.zoneKey || 'Zone'}`;
      zoneBreadcrumbEl.title = zoneBreadcrumbEl.textContent;
    }
    if (renameZoneBtn) {
      renameZoneBtn.disabled = isLive || !activeZone;
    }
    if (publishZoneBtn && activeZone) {
      const isPub = Boolean(activeZone.publishedToMain);
      publishZoneBtn.disabled = isLive;
      publishZoneBtn.classList.toggle('ok', isPub);
      publishZoneBtn.classList.toggle('active', isPub);
      publishZoneBtn.textContent = isPub ? '✓ Published to Main' : 'Publish to Main';
    }

    if (zonesSetupBtn) {
      zonesSetupBtn.style.display = isMainView ? '' : 'none';
      zonesSetupBtn.disabled = isLive;
      zonesSetupBtn.textContent = `Zones (${zones.length})`;
    }

    if (displayRatioBtn) {
      displayRatioBtn.style.display = isMainView ? '' : 'none';
      displayRatioBtn.disabled = isLive;
      const dpLabel = formatDisplayRatioButtonLabel(store.state.displayProfile);
      displayRatioBtn.textContent = dpLabel;
      displayRatioBtn.classList.toggle('active', Boolean(store.state.displayProfile?.showSafeFrame));
    }

    // Floor filter is redundant while strictly inside an individual Zone Page
    if (floorFilterSel) {
      floorFilterSel.style.display = isMainView && !isZoneCardsViewActive() ? '' : 'none';
    }

    viewModeSeg.querySelectorAll('[data-view]').forEach((b) => {
      const mode = b.dataset.view;
      const allowed = isViewModeAllowed(mode);
      b.classList.toggle('active', mode === store.state.viewMode);
      b.disabled = !allowed;
      b.classList.toggle('is-disabled', !allowed);
      if (isOperatorOnly) {
        b.hidden = !allowed;
        b.style.display = allowed ? '' : 'none';
      }
      b.title = allowed
        ? `Switch viewport to ${VIEW_MODE_LABELS[mode] || mode}`
        : (isOperatorOnly
          ? `Not enabled in this runtime build (${featureLabel})`
          : `Disabled by Project Design Mode (${featureLabel}) — change Design Mode in toolbar to enable`);
    });
    stagePanesEl.className = `ds-stage-panes mode-${store.state.viewMode}`;

    if (featureModeSel) {
      const fmVal = ['2d', '3d', 'both'].includes(df?.viewMode) ? df.viewMode : 'both';
      if (featureModeSel.value !== fmVal) featureModeSel.value = fmVal;
      featureModeSel.disabled = isLive || featureModeBusy;
    }
    if (featureModeCtrl) {
      featureModeCtrl.classList.toggle('unconfigured', Boolean(df && !df.configured));
    }

    const syncOn = Boolean(store.state.autoSync2d3d);
    if (autoSyncBtn) {
      autoSyncBtn.classList.toggle('active', syncOn);
      autoSyncBtn.classList.toggle('sync-on', syncOn);
      autoSyncBtn.setAttribute('aria-pressed', String(syncOn));
    }

    studioModeSeg?.querySelectorAll('[data-mode]').forEach((b) => {
      const isActive = b.dataset.mode === store.state.studioMode;
      b.classList.toggle('active', isActive);
      b.classList.toggle('live-on', isActive && store.state.studioMode === 'live');
    });

    if (sseDotEl) {
      sseDotEl.className = `ds-sse-dot ${store.state.sseStatus}`;
    }
    if (livePopupBtn) {
      const selNodeId = store.state.selectedNodeId;
      livePopupBtn.disabled = !selNodeId;
      const isOpenForSel = Boolean(selNodeId && faceplateModals.getOpenNodeIds().includes(selNodeId));
      livePopupBtn.classList.toggle('active', isOpenForSel);
    }
    if (faceplateConfigBtn) {
      const selNodeId = store.state.selectedNodeId;
      faceplateConfigBtn.disabled = !selNodeId || isLive;
    }
    if (undoBtn) undoBtn.disabled = !store.canUndo() || isLive;
    if (redoBtn) redoBtn.disabled = !store.canRedo() || isLive;
    if (autoBuildBtn) autoBuildBtn.disabled = isLive;
    if (templatesBtn) templatesBtn.disabled = isLive;
    if (saveTemplateBtn) saveTemplateBtn.disabled = isLive;
    if (saveRevBtn) saveRevBtn.disabled = isLive;

    workspaceEl.classList.toggle('hide-lib', isOperatorOnly || !store.state.showLibDock);
    workspaceEl.classList.toggle('hide-insp', !store.state.showInspDock);
    toggleLibBtn?.classList.toggle('active', !isOperatorOnly && store.state.showLibDock);
    toggleInspBtn?.classList.toggle('active', store.state.showInspDock);
    studioWorkspace?.sync?.();
    syncStandaloneLegend();
  }

  // ==================== EDITABLE PLANT TEMPLATES MODALS ====================
  function closeTemplateModal() {
    if (activeTemplateModalEl) {
      activeTemplateModalEl.remove();
      activeTemplateModalEl = null;
    }
  }

  async function loadTemplateIntoScene(tplSummary, { replaceZoneNodes = true } = {}) {
    if (disposed || !store.state.scene?.id || !tplSummary) return;
    let fullTpl = tplSummary;
    if (!fullTpl.template || !Array.isArray(fullTpl.template.nodes)) {
      const res = await api.componentLibrary.getPlantTemplate(fullTpl.id || fullTpl.slug);
      fullTpl = res.template || fullTpl;
    }
    if (disposed) return;

    const sceneId = store.state.scene.id;
    const activeZone = store.getActiveZone?.() || null;
    const isZoneScoped = Boolean(activeZone && activeZone.layerId);
    const targetZoneId = isZoneScoped ? activeZone.zoneId : null;

    const blueprint = buildBlueprintFromPlantTemplate(fullTpl, store, {
      activeZone,
      replaceZoneOnly: isZoneScoped && replaceZoneNodes,
    });

    if (isZoneScoped && replaceZoneNodes) {
      // Delete ONLY existing nodes belonging to activeZone.layerId so Zones 2..N and all design_zones stay 100% intact
      const existingZoneNodes = store.getZoneNodes(activeZone.zoneId);
      if (existingZoneNodes.length > 0) {
        await api.designStudio.saveRevision(sceneId, {
          comment: `Pre-template backup for zone "${activeZone.name}"`,
        }).catch(() => {});
        for (const n of existingZoneNodes) {
          if (disposed) return;
          await api.designStudio.deleteNode(sceneId, n.nodeId);
        }
      }
    }

    await api.designStudio.applyBlueprint(sceneId, blueprint);
    if (disposed) return;

    store.clearHistory();
    await reloadFullScene({ preserveSelection: false });
    if (disposed) return;

    // Preserve activeZoneId after full reload so user remains inside the target zone
    if (targetZoneId && store.getZoneById(targetZoneId)) {
      store.setActiveZoneId(targetZoneId);
    }

    if (!isZoneScoped && ['2d', '3d', 'split'].includes(blueprint.viewMode) && isViewModeAllowed(blueprint.viewMode)) {
      store.setViewMode(blueprint.viewMode);
    }
    enforceViewModeForCapabilities();
    // Calibrated V2 templates keep independent 2D schematic & 3D physical coordinates unless user explicitly toggles Sync ON
    const hasCalibratedV6 = Array.isArray(blueprint.nodes) && blueprint.nodes.some((n) => n?.styleOverrides?.v6);
    if (hasCalibratedV6 && store.state.autoSync2d3d !== false) {
      store.setAutoSync2d3d?.(false);
      store.state.autoSync2d3d = false;
    }
    syncToolbarState();
    actions.refreshProjectComm().catch(() => {});
    notifyWinccShell({ unlock: true, refreshFeaturePlan: true });
    reconnectLiveStream();
    livePatcher.reapplyAll();
    zoneCardsView?.patchLive?.();
    setTimeout(() => {
      if (disposed) return;
      canvas2d.fitToPlant();
      viewport3d.framePlant();
      viewport3d.resize();
    }, 60);

    if (isZoneScoped) {
      toast(`Loaded template "${fullTpl.name}" into ${activeZone.name} (other zones preserved).`);
    } else {
      toast(`Loaded editable plant "${fullTpl.name}". You can now add, edit, move, or bind any component.`);
    }
  }

  function openTemplatesModal({ preselectId = '' } = {}) {
    closeTemplateModal();
    const activeZone = store.getActiveZone?.() || null;
    const isZoneScoped = Boolean(activeZone && activeZone.layerId);
    const existingZoneNodeCount = isZoneScoped ? (store.getZoneNodes(activeZone.zoneId)?.length || 0) : 0;
    let templates = [];
    let searchText = '';
    let selectedCategory = '';
    let loading = true;
    let loadError = '';
    let busyTemplateId = '';

    const backdrop = document.createElement('div');
    backdrop.className = 'ds-modal-backdrop';
    backdrop.innerHTML = `
      <div class="ds-modal wide" role="dialog" aria-modal="true" aria-label="Editable Plant Templates">
        <div class="ds-modal-head">
          <div class="ds-modal-title">
            <span class="ds-badge b-pair">DESIGN LIBRARY</span>
            <span>${isZoneScoped ? `Load Template into ${escHtml(activeZone.name)}` : 'Reusable Editable Plant Templates'}</span>
          </div>
          <button type="button" class="ds-btn xs" id="dsTplCloseBtn">Close</button>
        </div>
        <div class="ds-modal-body">
          ${isZoneScoped ? `
            <div class="ds-inline-ok" style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
              <span><strong>Target Zone: ${escHtml(activeZone.name)}</strong> — other zones and zone metadata will be preserved.</span>
              ${existingZoneNodeCount > 0 ? `
                <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:11px;">
                  <input type="checkbox" id="dsTplReplaceZoneChk" checked />
                  <span>Replace existing ${existingZoneNodeCount} component(s) in ${escHtml(activeZone.name)}</span>
                </label>
              ` : ''}
            </div>
          ` : ''}
          <div id="dsTplPreselectSlot"></div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <input type="search" class="ds-input sm" id="dsTplSearch" placeholder="Search water, HVAC, substation, refinery…" style="flex:1;min-width:180px;" />
            <select class="ds-select sm" id="dsTplCatSel" style="min-width:150px;">
              <option value="">All Categories</option>
            </select>
          </div>
          <div id="dsTplMsg"></div>
          <div class="ds-tpl-grid" id="dsTplGrid">
            <div class="ds-muted-note">Loading reusable plant templates from Design Library…</div>
          </div>
        </div>
        <div class="ds-modal-foot">
          <span class="ds-muted-note" style="margin-right:auto;">Loading a template creates an automatic revision backup first so you can always Rollback.</span>
          <button type="button" class="ds-btn" id="dsTplCancelBtn">Close</button>
        </div>
      </div>
    `;

    const preselectSlot = backdrop.querySelector('#dsTplPreselectSlot');
    const searchInput = backdrop.querySelector('#dsTplSearch');
    const catSel = backdrop.querySelector('#dsTplCatSel');
    const msgEl = backdrop.querySelector('#dsTplMsg');
    const gridEl = backdrop.querySelector('#dsTplGrid');

    function viewModeBadge(mode) {
      const m = String(mode || 'split').toLowerCase();
      if (m === '2d') return '<span class="ds-badge b2d">2D</span>';
      if (m === '3d') return '<span class="ds-badge b3d">3D</span>';
      return '<span class="ds-badge b-pair">Split 2D+3D</span>';
    }

    function renderPreselectBanner() {
      if (!preselectId) {
        preselectSlot.innerHTML = '';
        return;
      }
      const match = templates.find((t) => t.id === preselectId || t.slug === preselectId);
      if (!match) {
        preselectSlot.innerHTML = '';
        return;
      }
      const existingNodeCount = store.state.scene?.nodes?.length || 0;
      preselectSlot.innerHTML = `
        <div class="ds-tpl-confirm-banner">
          <div>
            <strong>Confirm Loading Template: ${escHtml(match.name)}</strong>
            <div class="ds-muted-note">
              This scene already has <strong>${existingNodeCount}</strong> component(s). Replacing it will save an automatic revision backup first.
            </div>
          </div>
          <button type="button" class="ds-btn primary sm" id="dsTplConfirmPreselectBtn" ${busyTemplateId ? 'disabled' : ''}>
            ${busyTemplateId === match.id ? 'Loading…' : 'Confirm &amp; Load Editable Plant'}
          </button>
        </div>
      `;
      preselectSlot.querySelector('#dsTplConfirmPreselectBtn')?.addEventListener('click', () => {
        triggerLoadTemplate(match);
      });
    }

    function renderCategories() {
      const catCounts = new Map();
      for (const t of templates) {
        if (!t.category) continue;
        catCounts.set(t.category, (catCounts.get(t.category) || 0) + 1);
      }
      const cats = [...catCounts.keys()].sort();
      catSel.innerHTML = [
        `<option value="">All Categories (${templates.length})</option>`,
        ...cats.map((c) => `<option value="${escHtml(c)}"${selectedCategory === c ? ' selected' : ''}>${escHtml(c)} (${catCounts.get(c)})</option>`),
      ].join('');
    }

    function renderList() {
      renderPreselectBanner();
      if (loading) {
        gridEl.innerHTML = `<div class="ds-muted-note">Loading reusable plant templates…</div>`;
        return;
      }
      if (loadError) {
        gridEl.innerHTML = `<div class="ds-inline-error">${escHtml(loadError)}</div>`;
        return;
      }
      const q = searchText.trim().toLowerCase();
      const filtered = templates.filter((t) => {
        if (selectedCategory && t.category !== selectedCategory) return false;
        if (!q) return true;
        return `${t.name || ''} ${t.category || ''} ${t.industry || ''} ${t.description || ''}`
          .toLowerCase()
          .includes(q);
      });

      if (filtered.length === 0) {
        gridEl.innerHTML = `<div class="ds-muted-note">No plant templates match your filter. Use <strong>Save as Template</strong> to add your own reusable plant!</div>`;
        return;
      }

      gridEl.innerHTML = filtered
        .map((t) => {
          const graph = t.template || {};
          const nodes = Array.isArray(graph.nodes) ? graph.nodes : [];
          const edges = Array.isArray(graph.edges) ? graph.edges : [];
          const eqCount = t.nodeCount ?? nodes.length;
          const pipeCount = t.edgeCount ?? edges.length;
          const previewLabels = nodes.slice(0, 5).map((n) => n.label || n.id).join(' · ');
          const isHighlighted = Boolean(preselectId && (t.id === preselectId || t.slug === preselectId));
          const isBusy = busyTemplateId === t.id;
          return `
            <div class="ds-tpl-card${isHighlighted ? ' highlighted' : ''}" data-tpl-id="${escHtml(t.id)}">
              <div class="ds-tpl-card-head">
                <div>
                  <div class="ds-tpl-name">${escHtml(t.name)}</div>
                  <div class="ds-tpl-card-meta">
                    <span class="ds-badge">${escHtml(t.category || 'plant')}</span>
                    ${t.industry ? `<span>${escHtml(t.industry)}</span>` : ''}
                    ${viewModeBadge(t.defaultViewMode)}
                  </div>
                </div>
                <button type="button" class="ds-btn xs danger" data-del-tpl="${escHtml(t.id)}" title="Delete Template" ${busyTemplateId ? 'disabled' : ''}>Del</button>
              </div>
              ${t.description ? `<div class="ds-muted-note">${escHtml(t.description)}</div>` : ''}
              <div class="ds-tpl-stats">
                <span><strong>${eqCount}</strong> Equipment</span>
                <span><strong>${pipeCount}</strong> Pipes/Cables</span>
                <span>Profile: <strong>${escHtml(t.isaProfile || 'isa101_high_perf')}</strong></span>
              </div>
              ${previewLabels ? `<div class="ds-tpl-preview" title="Editable equipment included">${escHtml(previewLabels)}${nodes.length > 5 ? ` +${nodes.length - 5} more` : ''}</div>` : ''}
              <div style="display:flex;justify-content:flex-end;gap:6px;margin-top:4px;">
                <button type="button" class="ds-btn primary sm" data-load-tpl="${escHtml(t.id)}" ${busyTemplateId ? 'disabled' : ''}>
                  ${isBusy ? 'Loading…' : 'Load Editable Plant'}
                </button>
              </div>
            </div>
          `;
        })
        .join('');
    }

    async function triggerLoadTemplate(tpl) {
      if (!tpl || busyTemplateId) return;
      busyTemplateId = tpl.id;
      msgEl.innerHTML = '';
      renderList();
      try {
        const replaceChk = backdrop.querySelector('#dsTplReplaceZoneChk');
        const replaceZoneNodes = replaceChk ? Boolean(replaceChk.checked) : true;
        await loadTemplateIntoScene(tpl, { replaceZoneNodes });
        closeTemplateModal();
      } catch (err) {
        busyTemplateId = '';
        msgEl.innerHTML = `<div class="ds-inline-error">Failed to load template: ${escHtml(err.message)}</div>`;
        renderList();
      }
    }

    async function fetchTemplates() {
      loading = true;
      loadError = '';
      renderList();
      try {
        const res = await api.componentLibrary.listPlantTemplates();
        if (disposed) return;
        templates = Array.isArray(res.templates) ? res.templates : (Array.isArray(res.items) ? res.items : []);
        loading = false;
        renderCategories();
        renderList();
      } catch (err) {
        loading = false;
        loadError = err.message || 'Failed to load templates.';
        renderList();
      }
    }

    searchInput.addEventListener('input', () => {
      searchText = searchInput.value;
      renderList();
    });
    catSel.addEventListener('change', () => {
      selectedCategory = catSel.value;
      renderList();
    });
    gridEl.addEventListener('click', async (ev) => {
      const loadBtn = ev.target.closest('[data-load-tpl]');
      if (loadBtn) {
        const tpl = templates.find((t) => t.id === loadBtn.dataset.loadTpl);
        if (tpl) await triggerLoadTemplate(tpl);
        return;
      }
      const delBtn = ev.target.closest('[data-del-tpl]');
      if (delBtn) {
        const tpl = templates.find((t) => t.id === delBtn.dataset.delTpl);
        if (!tpl) return;
        if (!window.confirm(`Delete plant template "${tpl.name}" from the Design Library?`)) return;
        try {
          await api.componentLibrary.deletePlantTemplate(tpl.id);
          templates = templates.filter((t) => t.id !== tpl.id);
          renderCategories();
          renderList();
          toast(`Deleted template "${tpl.name}".`);
        } catch (err) {
          msgEl.innerHTML = `<div class="ds-inline-error">Delete failed: ${escHtml(err.message)}</div>`;
        }
      }
    });

    backdrop.querySelector('#dsTplCloseBtn').addEventListener('click', closeTemplateModal);
    backdrop.querySelector('#dsTplCancelBtn').addEventListener('click', closeTemplateModal);
    backdrop.addEventListener('click', (ev) => {
      if (ev.target === backdrop) closeTemplateModal();
    });

    document.body.appendChild(backdrop);
    activeTemplateModalEl = backdrop;
    fetchTemplates();
  }

  function openSaveTemplateModal() {
    closeTemplateModal();
    const scene = store.state.scene;
    if (!scene) {
      toast('No active scene to save.');
      return;
    }

    const nodeCount = scene.nodes?.length || 0;
    const edgeCount = scene.edges?.length || 0;
    const layerCount = scene.layers?.length || 0;
    const ruleCount = scene.logicRules?.length || 0;

    const backdrop = document.createElement('div');
    backdrop.className = 'ds-modal-backdrop';
    backdrop.innerHTML = `
      <div class="ds-modal" role="dialog" aria-modal="true" aria-label="Save Scene as Reusable Plant Template">
        <div class="ds-modal-head">
          <div class="ds-modal-title">
            <span class="ds-badge b-pair">SAVE TEMPLATE</span>
            <span>Save Current Scene to Design Library</span>
          </div>
          <button type="button" class="ds-btn xs" id="dsSaveTplCloseBtn">Close</button>
        </div>
        <div class="ds-modal-body">
          <div id="dsSaveTplMsg"></div>
          <div class="ds-stat-strip">
            <div class="ds-stat-box"><div class="ds-stat-lbl">Equipment</div><div class="ds-stat-num">${nodeCount}</div></div>
            <div class="ds-stat-box"><div class="ds-stat-lbl">Pipes/Cables</div><div class="ds-stat-num">${edgeCount}</div></div>
            <div class="ds-stat-box"><div class="ds-stat-lbl">Floors</div><div class="ds-stat-num">${layerCount}</div></div>
            <div class="ds-stat-box"><div class="ds-stat-lbl">Logic Rules</div><div class="ds-stat-num">${ruleCount}</div></div>
          </div>
          <div class="ds-grid-2">
            <div class="ds-field">
              <label class="ds-label">Template Name *</label>
              <input type="text" class="ds-input" id="dsSaveTplName" value="${escHtml(scene.name || projectName || 'Custom Plant')}" placeholder="e.g. Chilled Water Plant v2" />
            </div>
            <div class="ds-field">
              <label class="ds-label">Category *</label>
              <select class="ds-select" id="dsSaveTplCategory">
                <option value="water-wastewater">Water &amp; Wastewater</option>
                <option value="hvac-chiller">HVAC &amp; Chiller Plant</option>
                <option value="power-substation">Power Substation &amp; MCC</option>
                <option value="oil-gas-chemical">Oil, Gas &amp; Chemical</option>
                <option value="manufacturing">Manufacturing &amp; Packaging</option>
                <option value="custom" selected>Custom Industrial Plant</option>
              </select>
            </div>
          </div>
          <div class="ds-grid-2">
            <div class="ds-field">
              <label class="ds-label">Industry</label>
              <input type="text" class="ds-input" id="dsSaveTplIndustry" value="Industrial Automation" placeholder="e.g. Municipal Utilities" />
            </div>
            <div class="ds-field">
              <label class="ds-label">Default View Mode</label>
              <select class="ds-select" id="dsSaveTplViewMode">
                <option value="split"${store.state.viewMode === 'split' ? ' selected' : ''}>Split 2D + 3D</option>
                <option value="2d"${store.state.viewMode === '2d' ? ' selected' : ''}>Only 2D</option>
                <option value="3d"${store.state.viewMode === '3d' ? ' selected' : ''}>Only 3D</option>
              </select>
            </div>
          </div>
          <div class="ds-field">
            <label class="ds-label">Description</label>
            <textarea class="ds-textarea" id="dsSaveTplDesc" placeholder="Describe the process flow, equipment, and pre-configured logic rules…"></textarea>
          </div>
        </div>
        <div class="ds-modal-foot">
          <button type="button" class="ds-btn" id="dsSaveTplCancelBtn">Cancel</button>
          <button type="button" class="ds-btn primary" id="dsSaveTplSubmitBtn">Save to Design Library</button>
        </div>
      </div>
    `;

    const msgEl = backdrop.querySelector('#dsSaveTplMsg');
    const submitBtn = backdrop.querySelector('#dsSaveTplSubmitBtn');

    submitBtn.addEventListener('click', async () => {
      const name = backdrop.querySelector('#dsSaveTplName').value.trim();
      if (!name) {
        msgEl.innerHTML = `<div class="ds-inline-error">Template Name is required.</div>`;
        return;
      }
      submitBtn.disabled = true;
      submitBtn.textContent = 'Saving…';
      msgEl.innerHTML = '';

      try {
        const payload = buildPlantTemplateFromScene(store.state.scene, {
          name,
          category: backdrop.querySelector('#dsSaveTplCategory').value,
          industry: backdrop.querySelector('#dsSaveTplIndustry').value.trim(),
          defaultViewMode: backdrop.querySelector('#dsSaveTplViewMode').value,
          description: backdrop.querySelector('#dsSaveTplDesc').value.trim(),
        });
        await api.componentLibrary.savePlantTemplate(payload);
        closeTemplateModal();
        toast(`Saved reusable template "${name}" to Design Library.`);
      } catch (err) {
        msgEl.innerHTML = `<div class="ds-inline-error">${escHtml(err.message)}</div>`;
        submitBtn.disabled = false;
        submitBtn.textContent = 'Save to Design Library';
      }
    });

    backdrop.querySelector('#dsSaveTplCloseBtn').addEventListener('click', closeTemplateModal);
    backdrop.querySelector('#dsSaveTplCancelBtn').addEventListener('click', closeTemplateModal);
    backdrop.addEventListener('click', (ev) => {
      if (ev.target === backdrop) closeTemplateModal();
    });

    document.body.appendChild(backdrop);
    activeTemplateModalEl = backdrop;
  }

  // ==================== TOOLBAR LISTENERS ====================
  async function switchViewportMode(nextView) {
    if (!['2d', '3d', 'split'].includes(nextView)) return;
    if (!isViewModeAllowed(nextView)) {
      const featureLabel = FEATURE_MODE_LABELS[store.state.designFeature?.viewMode] || 'current';
      toast(`Viewport "${VIEW_MODE_LABELS[nextView]}" is disabled by Project Design Mode (${featureLabel}).`);
      return;
    }

    store.setViewMode(nextView);
    syncToolbarState();
    if (nextView === '3d' || nextView === 'split') {
      loadViewport3D().then(() => {
        if (!disposed) {
          viewport3d.resize();
          if (!viewport3d?.isWalking?.()) {
            viewport3d.framePlant();
          }
        }
      });
    } else {
      setTimeout(() => viewport3d.resize(), 40);
    }

    const sceneId = store.state.scene?.id;
    if (sceneId && !isOperatorOnly) {
      try {
        await api.designStudio.updateScene(sceneId, { viewMode: nextView });
        if (store.state.scene) {
          store.state.scene.viewMode = nextView;
        }
        toast(`View mode saved: ${VIEW_MODE_LABELS[nextView] || nextView}`);
      } catch (err) {
        if (err.status !== 403) {
          toast(`View switched locally (save failed: ${err.message})`);
        }
      }
    }
  }

  viewModeSeg.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-view]');
    if (!btn || btn.disabled) return;
    switchViewportMode(btn.dataset.view);
  });

  mainViewModeSeg?.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-main-mode]');
    if (!btn) return;
    actions.switchMainViewMode(btn.dataset.mainMode);
  });

  backToMainBtn?.addEventListener('click', () => {
    store.setActiveZoneId('main');
  });

  renameZoneBtn?.addEventListener('click', async () => {
    if (isOperatorOnly || store.state.studioMode === 'live') return;
    const activeZone = store.getActiveZone();
    if (!activeZone) return;
    const nextName = window.prompt('Rename Zone:', activeZone.name || '');
    if (nextName === null || !nextName.trim()) return;
    await actions.updateZone(activeZone.zoneId, { name: nextName.trim() });
  });

  publishZoneBtn?.addEventListener('click', async () => {
    if (isOperatorOnly || store.state.studioMode === 'live') return;
    const activeZone = store.getActiveZone();
    if (!activeZone) return;
    await actions.publishZone(activeZone.zoneId, { published: !activeZone.publishedToMain });
  });

  zonesSetupBtn?.addEventListener('click', () => {
    if (isOperatorOnly || store.state.studioMode === 'live') return;
    openZonesSetupModal();
  });

  displayRatioBtn?.addEventListener('click', () => {
    if (isOperatorOnly || store.state.studioMode === 'live') return;
    openDisplayRatioPicker();
  });

  featureModeSel?.addEventListener('change', () => {
    if (isOperatorOnly) return;
    const nextFeatureMode = featureModeSel.value;
    if (!['2d', '3d', 'both'].includes(nextFeatureMode)) return;
    bannerSelectedMode = nextFeatureMode;
    actions.setProjectFeatureMode(nextFeatureMode);
  });

  autoSyncBtn?.addEventListener('click', () => {
    if (isOperatorOnly) return;
    const next = !store.state.autoSync2d3d;
    store.setAutoSync2d3d(next);
    toast(next ? 'Auto-Sync 2D ↔ 3D enabled.' : 'Auto-Sync 2D ↔ 3D paused (independent edits).');
  });

  templatesBtn?.addEventListener('click', () => {
    if (isOperatorOnly) return;
    openTemplatesModal();
  });
  saveTemplateBtn?.addEventListener('click', () => {
    if (isOperatorOnly) return;
    openSaveTemplateModal();
  });

  studioModeSeg?.addEventListener('click', (ev) => {
    if (isOperatorOnly) return;
    const btn = ev.target.closest('[data-mode]');
    if (!btn) return;
    store.setStudioMode(btn.dataset.mode);
    syncToolbarState();
    livePatcher.reapplyAll();
  });

  livePopupBtn?.addEventListener('click', () => {
    const nodeId = store.state.selectedNodeId;
    if (!nodeId) {
      toast('Select a component first to open its Live Faceplate.');
      return;
    }
    faceplateModals.openForNode(nodeId);
    syncToolbarState();
  });

  faceplateConfigBtn?.addEventListener('click', () => {
    if (isOperatorOnly || store.state.studioMode === 'live') return;
    const nodeId = store.state.selectedNodeId;
    if (!nodeId) {
      toast('Select a component first to design its Live Popup Faceplate.');
      return;
    }
    openNodeFaceplateConfigurator(nodeId, { isRuntimeAdminEdit: false });
  });

  floorFilterSel.addEventListener('change', () => {
    store.setActiveLayerId(floorFilterSel.value);
  });

  autoBuildBtn?.addEventListener('click', () => {
    if (isOperatorOnly) return;
    activeAutoBuildModal?.close?.();
    activeDesignAgentModal?.close?.();
    activeDesignAgentModal = null;
    activeFaceplateConfigModal?.close?.();
    activeAutoBuildModal = openAutoBuildModal({
      store,
      api,
      toast,
      async onApplied(res) {
        const keepZoneId = res?.activeZoneId || store.state.activeZoneId || 'main';
        store.clearHistory();
        await reloadFullScene({ preserveSelection: false });
        if (disposed) return;
        // Preserve active zone after full reload when AI Auto-Build targeted an individual zone
        if (keepZoneId && keepZoneId !== 'main' && store.getZoneById(keepZoneId)) {
          store.setActiveZoneId(keepZoneId);
        }
        actions.refreshProjectComm().catch(() => {});
        notifyWinccShell({ unlock: true, refreshFeaturePlan: true });
        reconnectLiveStream();
        livePatcher.reapplyAll();
        zoneCardsView?.patchLive?.();
        setTimeout(() => {
          if (disposed) return;
          canvas2d.fitToPlant();
          viewport3d.framePlant();
        }, 60);
      },
    });
  });

  designAgentBtn?.addEventListener('click', async () => {
    if (isOperatorOnly) return;
    activeAutoBuildModal?.close?.();
    activeAutoBuildModal = null;
    activeDesignAgentModal?.close?.();
    activeDesignAgentModal = null;
    activeFaceplateConfigModal?.close?.();
    // Preferred: open the non-blocking left-rail Designer AI workspace inside WinCC shell
    if (typeof window !== 'undefined' && typeof window.__winccShell?.openDesignerAi === 'function') {
      try {
        if (window.__mergeActiveAiProject && store.state.scene?.id) {
          window.__mergeActiveAiProject.sceneId = store.state.scene.id;
        }
      } catch { /* ignore */ }
      window.__winccShell.openDesignerAi();
      return;
    }
    try {
      const mod = await import('../../design-agent-bridge/ui/index.js');
      if (disposed) return;
      if (typeof mod?.openDesignAiWorkspace !== 'function') {
        throw new Error('Design Builder AI workspace module did not export openDesignAiWorkspace.');
      }
      activeDesignAgentModal = mod.openDesignAiWorkspace({
        store,
        api,
        toast,
        async onApplied(res) {
          const keepZoneId = res?.activeZoneId || store.state.activeZoneId || 'main';
          store.clearHistory();
          await reloadFullScene({ preserveSelection: false });
          if (disposed) return;
          if (keepZoneId && keepZoneId !== 'main' && store.getZoneById(keepZoneId)) {
            store.setActiveZoneId(keepZoneId);
          }
          actions.refreshProjectComm().catch(() => {});
          notifyWinccShell({ unlock: true, refreshFeaturePlan: true });
          reconnectLiveStream();
          livePatcher.reapplyAll();
          zoneCardsView?.patchLive?.();
          setTimeout(() => {
            if (disposed) return;
            canvas2d.fitToPlant();
            viewport3d.framePlant();
          }, 60);
        },
      });
    } catch (err) {
      if (!disposed) {
        toast(`Design Builder AI unavailable: ${err?.message || 'module not installed'}`);
      }
    }
  });

  validateBtn?.addEventListener('click', () => {
    if (isOperatorOnly) return;
    actions.validateScene();
  });
  saveRevBtn?.addEventListener('click', () => {
    if (isOperatorOnly) return;
    actions.saveRevision();
  });

  undoBtn?.addEventListener('click', async () => {
    if (isOperatorOnly) return;
    try {
      await store.undo();
    } catch (err) {
      toast(`Undo failed: ${err.message}`);
    }
  });

  redoBtn?.addEventListener('click', async () => {
    if (isOperatorOnly) return;
    try {
      await store.redo();
    } catch (err) {
      toast(`Redo failed: ${err.message}`);
    }
  });

  toggleLibBtn?.addEventListener('click', () => {
    if (isOperatorOnly) return;
    store.state.showLibDock = !store.state.showLibDock;
    syncToolbarState();
    setTimeout(() => viewport3d.resize(), 40);
  });

  toggleInspBtn.addEventListener('click', () => {
    store.state.showInspDock = !store.state.showInspDock;
    syncToolbarState();
    setTimeout(() => viewport3d.resize(), 40);
  });

  // Keyboard shortcuts (Ctrl+Z, Ctrl+Y, Delete)
  function onWindowKeyDown(ev) {
    if (disposed || isOperatorOnly) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z' && !ev.shiftKey) {
      if (store.state.studioMode === 'edit' && store.canUndo()) {
        ev.preventDefault();
        store.undo().catch((err) => toast(`Undo failed: ${err.message}`));
      }
      return;
    }
    if ((ev.ctrlKey || ev.metaKey) && (ev.key.toLowerCase() === 'y' || (ev.key.toLowerCase() === 'z' && ev.shiftKey))) {
      if (store.state.studioMode === 'edit' && store.canRedo()) {
        ev.preventDefault();
        store.redo().catch((err) => toast(`Redo failed: ${err.message}`));
      }
      return;
    }
    if ((ev.key === 'Delete' || ev.key === 'Backspace') && store.state.studioMode === 'edit') {
      if (viewport3d?.isWalking?.()) return;
      if (store.state.selectedNodeId) {
        ev.preventDefault();
        actions.deleteNode(store.state.selectedNodeId);
      } else if (store.state.selectedEdgeId) {
        ev.preventDefault();
        actions.deleteEdge(store.state.selectedEdgeId);
      }
    }
  }
  window.addEventListener('keydown', onWindowKeyDown);

  const unsubs = [
    store.on('history', syncToolbarState),
    store.on('sseStatus', syncToolbarState),
    store.on('selection', (sel) => {
      syncToolbarState();
      if (
        !disposed
        && sel?.nodeId
        && sel?.tab === 'faceplate'
        && store.state.studioMode === 'live'
      ) {
        faceplateModals.openForNode(sel.nodeId);
        syncToolbarState();
      }
    }),
    store.on('studioMode', () => {
      if (isOperatorOnly && store.state.studioMode !== 'live') {
        store.state.studioMode = 'live';
      }
      syncToolbarState();
      syncSafeFrameOverlay();
      renderFeatureModeBanner();
    }),
    store.on('viewMode', () => {
      syncToolbarState();
      syncSafeFrameOverlay();
    }),
    store.on('syncMode', syncToolbarState),
    store.on('zoneChange', () => {
      syncFloorSelect();
      syncZoneStageVisibility();
      syncToolbarState();
      notifyDesignZonesChanged();
      if (!isZoneCardsViewActive()) {
        setTimeout(() => {
          if (disposed) return;
          canvas2d.fitToPlant();
          viewport3d.resize();
        }, 40);
      }
    }),
    store.on('zones', () => {
      syncZoneStageVisibility();
      syncToolbarState();
      notifyDesignZonesChanged();
    }),
    store.on('mainViewMode', () => {
      syncZoneStageVisibility();
      syncToolbarState();
      notifyDesignZonesChanged();
    }),
    store.on('displayProfile', () => {
      syncToolbarState();
      syncSafeFrameOverlay();
    }),
    store.on('alarmAck', () => {
      notifyDesignZonesChanged();
      studioWorkspace?.sync?.();
    syncStandaloneLegend();
    }),
    store.on('grid', () => {
      studioWorkspace?.sync?.();
    syncStandaloneLegend();
    }),
    store.on('layerFilter', () => {
      studioWorkspace?.sync?.();
    syncStandaloneLegend();
    }),
    store.on('feature', () => {
      enforceViewModeForCapabilities();
      syncToolbarState();
      renderFeatureModeBanner();
    }),
    store.on('comm', () => {
      syncToolbarState();
      renderFeatureModeBanner();
    }),
    store.on('scene', () => {
      syncFloorSelect();
      syncZoneStageVisibility();
      syncToolbarState();
      notifyDesignZonesChanged();
    }),
    store.on('validation', (rep) => {
      if (rep && validateBtn) {
        validateBtn.classList.toggle('ok', Boolean(rep.valid));
        validateBtn.classList.toggle('danger', !rep.valid);
      }
      studioWorkspace?.sync?.();
    syncStandaloneLegend();
    }),
  ];

  // Allow host WinCC sidebar tree and standalone runtime shells to switch zones cleanly
  // on an already-mounted studio without rebuilding WebGL (idempotent when already on that zone).
  const setActiveZoneLocal = (zoneId) => {
    if (disposed) return;
    const zid = String(zoneId || 'main').trim() || 'main';
    if (store.state.scene) {
      const targetZone = zid === 'main' ? null : store.getZoneById(zid);
      const resolvedId = zid === 'main' ? 'main' : (targetZone?.zoneId || targetZone?.id || 'main');
      if ((store.state.activeZoneId || 'main') === resolvedId) return;
    }
    store.setActiveZoneId(zid);
  };
  pane.__dsSetActiveZone = setActiveZoneLocal;

  function onZoneSelectEvent(ev) {
    if (disposed) return;
    const detail = ev?.detail && typeof ev.detail === 'object' ? ev.detail : {};
    const zid = String(detail.zoneId ?? detail.activeZoneId ?? '').trim();
    if (!zid) return;
    setActiveZoneLocal(zid);
  }
  window.addEventListener('merge:design-zone-select', onZoneSelectEvent);

  // Register cleanup handle BEFORE async hydration so unmount during load stays race-free
  let instanceRecord = null;
  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    if (instanceRecord) {
      activeInstances.delete(instanceRecord);
    }
    try {
      delete pane.__dsSetActiveZone;
    } catch {
      // ignore
    }
    window.removeEventListener('merge:design-zone-select', onZoneSelectEvent);
    window.removeEventListener('keydown', onWindowKeyDown);
    unsubs.forEach((u) => u());
    activeAutoBuildModal?.close?.();
    activeDesignAgentModal?.close?.();
    activeFaceplateConfigModal?.close?.();
    activeAutoBuildModal = null;
    activeDesignAgentModal = null;
    closeTemplateModal();
    closeZoneSetupModal();
    closeDisplayRatioModal();
    safeFrameOverlay?.dispose?.();
    safeFrameOverlay = null;
    studioWorkspace?.dispose?.();
    studioWorkspace = null;
    standaloneLegendOverlay?.dispose?.();
    standaloneLegendOverlay = null;
    sseHandle?.close?.();
    sseHandle = null;
    faceplateModals.dispose();
    livePatcher.dispose();
    zoneCardsView.dispose();
    canvas2d.dispose();
    viewport3d.dispose();
    libraryPanel?.dispose?.();
    inspectorPanel.dispose();
  };
  instanceRecord = { pane, cleanup, setActiveZone: setActiveZoneLocal };
  mountedInstances.set(pane, instanceRecord);
  activeInstances.add(instanceRecord);

  const toggleLegendBtn = pane.querySelector('#dsToggleLegendBtn');

  function syncStandaloneLegend() {
    if (!standaloneLegendOverlay || disposed) return;
    const isCards = isZoneCardsViewActive();
    const isLight = typeof document !== 'undefined'
      ? document.documentElement.getAttribute('data-theme') !== 'dark'
      : false;
    standaloneLegendOverlay.sync({
      visible: standaloneLegendVisible && !isCards,
      isaProfile: store.state.scene?.isaProfile || 'isa101_high_perf',
      isLight,
    });
    const btn = pane.querySelector('#dsToggleLegendBtn');
    if (btn) {
      btn.classList.toggle('active', standaloneLegendVisible);
      btn.setAttribute('aria-pressed', standaloneLegendVisible ? 'true' : 'false');
    }
  }

  // Mount decoupled Focus Workspace layer ONLY for Engineering/Authoring mode (never Operator Runtime)
  if (!isOperatorOnly) {
    studioWorkspace = mountStudioWorkspace({
      rootEl: pane.querySelector('#dsRoot'),
      workspaceEl,
      stageEl,
      stagePanesEl,
      pane2dBodyEl: pane.querySelector('#dsPane2d .ds-viewport-body'),
      libDockEl: pane.querySelector('#dsLibDock'),
      inspDockEl: pane.querySelector('#dsInspDock'),
      store,
      canvas2d,
      getViewport3d: () => viewport3d,
      formatDisplayRatioLabel: formatDisplayRatioButtonLabel,
      isViewModeAllowed,
      isZoneCardsViewActive,
      commands: {
        onMainViewMode: (mode) => actions.switchMainViewMode(mode),
        onOpenZonesSetup: () => {
          if (store.state.studioMode !== 'live') openZonesSetupModal();
        },
        onBackToMain: () => store.setActiveZoneId('main'),
        onSelectZone: (zoneId) => setActiveZoneLocal(zoneId),
        onRenameZone: () => renameZoneBtn?.click(),
        onTogglePublishZone: () => publishZoneBtn?.click(),
        onViewMode: (mode) => switchViewportMode(mode),
        onFeatureMode: (mode) => {
          if (!['2d', '3d', 'both'].includes(mode)) return;
          bannerSelectedMode = mode;
          actions.setProjectFeatureMode(mode);
        },
        onToggleSync: () => autoSyncBtn?.click(),
        onStudioMode: (mode) => {
          if (!['edit', 'live'].includes(mode)) return;
          store.setStudioMode(mode);
          syncToolbarState();
          livePatcher.reapplyAll();
        },
        onOpenLivePopup: () => livePopupBtn?.click(),
        onOpenDisplayRatio: () => {
          if (store.state.studioMode !== 'live') openDisplayRatioPicker();
        },
        onToggleSafeFrame: async (checked) => {
          if (disposed || store.state.studioMode === 'live') return;
          const nextProfile = {
            ...FALLBACK_DISPLAY_PROFILE,
            ...(store.state.displayProfile || {}),
            showSafeFrame: Boolean(checked),
          };
          store.setDisplayProfile(nextProfile);
          syncToolbarState();
          syncSafeFrameOverlay();
          if (projectId && !isStandaloneRuntime) {
            try {
              const saved = await api.displayProfile.saveDisplayProfile(projectId, nextProfile);
              if (!disposed && saved) {
                store.setDisplayProfile(saved);
                syncToolbarState();
                syncSafeFrameOverlay();
              }
            } catch (err) {
              toast(`Safe-Frame updated locally (save failed: ${err.message})`);
            }
          }
        },
        onIsaProfile: async (profile) => {
          if (disposed || store.state.studioMode === 'live' || !store.state.scene?.id) return;
          const nextProf = profile === 'industrial_color' ? 'industrial_color' : 'isa101_high_perf';
          const prevProf = store.state.scene.isaProfile || 'isa101_high_perf';
          if (prevProf === nextProf) return;
          store.state.scene.isaProfile = nextProf;
          canvas2d.refreshIsaProfile?.();
          syncToolbarState();
          try {
            const res = await api.designStudio.updateScene(store.state.scene.id, { isaProfile: nextProf });
            if (!disposed && res?.scene) {
              store.setScene(res.scene);
              canvas2d.refreshIsaProfile?.();
            }
          } catch (err) {
            if (!disposed && store.state.scene) {
              store.state.scene.isaProfile = prevProf;
              canvas2d.refreshIsaProfile?.();
              syncToolbarState();
            }
            toast(`Failed to update visual profile: ${err.message}`);
          }
        },
        onFloorFilter: (layerId) => store.setActiveLayerId(layerId),
        onOpenTemplates: () => {
          if (store.state.studioMode !== 'live') openTemplatesModal();
        },
        onOpenSaveTemplate: () => {
          if (store.state.studioMode !== 'live') openSaveTemplateModal();
        },
        onOpenAutoBuild: () => autoBuildBtn?.click(),
        onValidate: async () => {
          await actions.validateScene();
          if (!disposed) {
            studioWorkspace?.openRightDrawer?.('insp');
          }
        },
        onSaveRevision: () => {
          if (store.state.studioMode !== 'live') actions.saveRevision();
        },
        onUndo: () => {
          if (store.state.studioMode === 'edit' && store.canUndo()) {
            store.undo().catch((err) => toast(`Undo failed: ${err.message}`));
          }
        },
        onRedo: () => {
          if (store.state.studioMode === 'edit' && store.canRedo()) {
            store.redo().catch((err) => toast(`Redo failed: ${err.message}`));
          }
        },
        onClientPreviewChanged: () => {
          syncToolbarState();
          syncSafeFrameOverlay();
          livePatcher.reapplyAll();
          zoneCardsView?.patchLive?.();
        },
      },
    });
  }

  // Mount shared Legend overlay in Standalone / Operator (.exe / .zip) and non-focus views
  if (!studioWorkspace?.hasLegendOverlay?.()) {
    standaloneLegendOverlay = createLegendOverlay(stageEl, {
      onClose() {
        standaloneLegendVisible = false;
        syncStandaloneLegend();
      },
    });
    toggleLegendBtn?.addEventListener('click', () => {
      standaloneLegendVisible = !standaloneLegendVisible;
      syncStandaloneLegend();
    });
  }

  syncToolbarState();

  function applyRequestedInitialZone() {
    // Support both Builder host (`ctx.moduleOptions.activeZoneId`) and Standalone host (`ctx.activeZoneId`)
    const requestedZoneId = String(ctx?.moduleOptions?.activeZoneId || ctx?.activeZoneId || '').trim();
    if (requestedZoneId) {
      store.setActiveZoneId(requestedZoneId);
    }
    syncZoneStageVisibility();
    syncToolbarState();
    notifyDesignZonesChanged();
  }

  function renderStandaloneEmptyState() {
    stagePanesEl.style.display = 'none';
    if (zoneCardsHostEl) zoneCardsHostEl.style.display = 'none';
    if (viewModeSeg) viewModeSeg.style.display = 'none';
    if (mainViewModeSeg) mainViewModeSeg.style.display = 'none';
    if (floorFilterSel) floorFilterSel.style.display = 'none';
    if (livePopupBtn) livePopupBtn.style.display = 'none';
    const existingEmpty = stageEl.querySelector('#dsOperatorEmpty');
    if (existingEmpty) existingEmpty.remove();
    const emptyEl = document.createElement('div');
    emptyEl.id = 'dsOperatorEmpty';
    emptyEl.className = 'ds-empty ds-operator-empty';
    emptyEl.innerHTML = `
      <div class="ds-empty-card">
        <span class="ds-operator-badge">OPERATOR RUNTIME · LIVE</span>
        <div class="ds-empty-title">No 2D/3D Design Scene Included</div>
        <div class="ds-empty-desc">
          No 2D/3D design scene was included in this runtime build.
        </div>
      </div>
    `;
    stageEl.appendChild(emptyEl);
  }

  // ==================== INITIAL DATA HYDRATION ====================
  try {
    if (isStandaloneRuntime) {
      const [res, zonesRes] = await Promise.all([
        api.standalone.getScene(),
        api.standalone.listZones().catch(() => ({ zones: [] })),
      ]);
      if (disposed) return;

      if (!res?.scene) {
        renderStandaloneEmptyState();
        return;
      }
      if (Array.isArray(zonesRes?.zones) && zonesRes.zones.length > 0 && (!Array.isArray(res.scene.zones) || res.scene.zones.length === 0)) {
        res.scene.zones = zonesRes.zones;
      }

      if (typeof store.setCatalog === 'function') {
        store.setCatalog({ categories: [], components: res.components || [] });
      } else {
        store.setCategories([]);
        store.setComponents(res.components || []);
      }

      const resolvedProjectId = String(projectId || res.scene?.projectId || '').trim();
      const resolvedProjectName = String(
        res.projectMeta?.name || res.scene?.name || projectName || 'Operator Runtime'
      ).trim();
      store.setProjectContext({
        projectId: resolvedProjectId,
        projectName: resolvedProjectName,
        role: ctx?.role || 'operator',
        actor: ctx?.actor || ctx?.role || 'operator',
      });
      if (projectPillEl) {
        projectPillEl.textContent = resolvedProjectName;
        projectPillEl.title = resolvedProjectName;
      }

      const rawDesignFeature = res.designFeature || ctx?.designFeature || null;
      const effectiveDesignFeature = rawDesignFeature
        ? { ...rawDesignFeature, configured: true, enabled: rawDesignFeature.enabled !== false }
        : undefined;

      store.setProjectComm({
        devices: res.devices || [],
        mappings: res.mappings || [],
        ...(effectiveDesignFeature ? { designFeature: effectiveDesignFeature } : {}),
      });

      // Hydrate displayProfile from standalone scene metadata OR runtime host context so 3D aspect-safe FOV applies
      const initialDp = res.projectMeta?.displayProfile || ctx?.displayProfile || null;
      if (initialDp) {
        store.setDisplayProfile(initialDp);
      }

      store.setScene(res.scene);
      store.state.studioMode = 'live';
      enforceViewModeForCapabilities();
      syncFloorSelect();
      applyRequestedInitialZone();
      renderFeatureModeBanner();
      await loadViewport3D();
      if (disposed) return;
      reconnectLiveStream();
      livePatcher.reapplyAll();
      // Seed sidebar and zone card alarm rollups immediately even before the first SSE delta arrives
      zoneCardsView?.patchLive?.();

      setTimeout(() => {
        if (disposed) return;
        if (!isZoneCardsViewActive()) {
          canvas2d.fitToPlant();
          viewport3d.framePlant();
          viewport3d.resize();
        }
      }, 60);
      return;
    }

    if (isOperatorOnly) {
      const [compsRes, projSceneRes, dpRes] = await Promise.all([
        api.componentLibrary.search({ limit: 500 }),
        api.designStudio.getProjectScene(projectId, { name: projectName }),
        api.displayProfile.getDisplayProfile(projectId).catch(() => null),
      ]);
      if (disposed) return;

      const initialDp = dpRes || projSceneRes.projectMeta?.displayProfile || ctx?.displayProfile || null;
      if (initialDp) store.setDisplayProfile(initialDp);
      store.setCategories([]);
      store.setComponents(compsRes.components || compsRes.items || []);
      const resolvedProjectName = String(
        projSceneRes.projectMeta?.name || projSceneRes.scene?.name || projectName || 'Operator Runtime'
      ).trim();
      store.setProjectContext({
        projectId,
        projectName: resolvedProjectName,
        devices: projSceneRes.devices || [],
        mappings: projSceneRes.mappings || [],
      });
      if (projectPillEl) {
        projectPillEl.textContent = resolvedProjectName;
        projectPillEl.title = resolvedProjectName;
      }
      const rawDesignFeature =
        ctx?.embeddedPreview && ctx?.designFeature
          ? { ...ctx.designFeature, capabilities: undefined }
          : (projSceneRes.designFeature || ctx?.designFeature || null);
      if (rawDesignFeature) {
        store.setDesignFeature({
          ...rawDesignFeature,
          configured: true,
          enabled: rawDesignFeature.enabled !== false,
        });
      }
      if (!projSceneRes.scene) {
        renderStandaloneEmptyState();
        return;
      }
      store.setScene(projSceneRes.scene);
      store.state.studioMode = 'live';
      enforceViewModeForCapabilities();
      if (ctx?.embeddedPreview && ctx?.designFeature?.viewMode) {
        const vm = ctx.designFeature.viewMode;
        const desiredMode = vm === 'both' ? 'split' : (vm === '2d' || vm === '3d' ? vm : null);
        if (desiredMode) store.setViewMode(desiredMode);
      }
      syncFloorSelect();
      applyRequestedInitialZone();
      renderFeatureModeBanner();
      await loadViewport3D();
      if (disposed) return;
      reconnectLiveStream();
      livePatcher.reapplyAll();
      // Seed sidebar and zone card alarm rollups immediately even before the first SSE delta arrives
      zoneCardsView?.patchLive?.();

      setTimeout(() => {
        if (disposed) return;
        if (!isZoneCardsViewActive()) {
          canvas2d.fitToPlant();
          viewport3d.framePlant();
          viewport3d.resize();
        }
      }, 60);
      return;
    }

    const [catsRes, compsRes, projSceneRes, dpRes] = await Promise.all([
      api.componentLibrary.listCategories(),
      api.componentLibrary.search({ limit: 500 }),
      api.designStudio.getProjectScene(projectId, { name: projectName }),
      api.displayProfile.getDisplayProfile(projectId).catch(() => null),
    ]);
    if (disposed) return;

    const initialDp = dpRes || projSceneRes.projectMeta?.displayProfile || ctx?.displayProfile || null;
    if (initialDp) store.setDisplayProfile(initialDp);
    store.setCategories(catsRes.categories || []);
    store.setComponents(compsRes.components || compsRes.items || []);
    store.setProjectContext({
      projectId,
      projectName: projSceneRes.projectMeta?.name || projectName,
      devices: projSceneRes.devices || [],
      mappings: projSceneRes.mappings || [],
    });
    if (projSceneRes.designFeature) {
      store.setDesignFeature(projSceneRes.designFeature);
      bannerSelectedMode = projSceneRes.designFeature.viewMode || 'both';
    }
    store.setScene(projSceneRes.scene);
    try {
      if (typeof window !== 'undefined' && window.__mergeActiveAiProject?.id === projectId && projSceneRes.scene?.id) {
        window.__mergeActiveAiProject.sceneId = projSceneRes.scene.id;
      }
    } catch { /* ignore */ }
    enforceViewModeForCapabilities();
    // Keep calibrated V2 templates' 2D & 3D coordinates independent on open unless user toggles Sync ON
    if (Array.isArray(projSceneRes.scene?.nodes) && projSceneRes.scene.nodes.some((n) => n?.styleOverrides?.v6)) {
      store.setAutoSync2d3d?.(false);
      store.state.autoSync2d3d = false;
    }

    const revRes = await api.designStudio.listRevisions(projSceneRes.scene.id).catch(() => ({ revisions: [] }));
    if (disposed) return;
    store.setRevisions(revRes.revisions || []);

    syncFloorSelect();
    applyRequestedInitialZone();
    syncSafeFrameOverlay();
    renderFeatureModeBanner();
    await loadViewport3D();
    if (disposed) return;
    reconnectLiveStream();
    livePatcher.reapplyAll();
    // Seed sidebar and zone card alarm rollups immediately even before the first SSE delta arrives
    zoneCardsView?.patchLive?.();

    // Honor ctx.moduleOptions.loadTemplateId if launched from Design Library / Templates Hub
    const loadTemplateId = String(ctx?.moduleOptions?.loadTemplateId || '').trim();
    if (loadTemplateId) {
      const existingNodes = store.state.scene?.nodes?.length || 0;
      if (existingNodes === 0) {
        try {
          const tplRes = await api.componentLibrary.getPlantTemplate(loadTemplateId);
          if (!disposed && tplRes?.template) {
            await loadTemplateIntoScene(tplRes.template);
          }
        } catch (tplErr) {
          if (!disposed) toast(`Could not auto-load template: ${tplErr.message}`);
        }
      } else {
        openTemplatesModal({ preselectId: loadTemplateId });
      }
    }

    setTimeout(() => {
      if (disposed) return;
      if (!isZoneCardsViewActive()) {
        canvas2d.fitToPlant();
        viewport3d.framePlant();
        viewport3d.resize();
      }
    }, 60);
  } catch (err) {
    if (disposed) return;
    toast(`Design Studio load error: ${err.message}`);
  }
}

/**
 * Switch the active Design Studio zone without unmounting/remounting the studio.
 * Supports both `setActiveZone(pane, zoneId)` and `setActiveZone(zoneId)`.
 */
export function setActiveZone(paneOrZoneId, maybeZoneId) {
  if (paneOrZoneId && typeof paneOrZoneId === 'object') {
    const targetZoneId = String(maybeZoneId || 'main').trim() || 'main';
    const entry = mountedInstances.get(paneOrZoneId);
    if (typeof entry?.setActiveZone === 'function') {
      entry.setActiveZone(targetZoneId);
      return true;
    }
    if (typeof paneOrZoneId.__dsSetActiveZone === 'function') {
      paneOrZoneId.__dsSetActiveZone(targetZoneId);
      return true;
    }
    return false;
  }

  const targetZoneId = String(paneOrZoneId || 'main').trim() || 'main';
  let handled = false;
  for (const inst of activeInstances) {
    if (typeof inst?.setActiveZone === 'function') {
      inst.setActiveZone(targetZoneId);
      handled = true;
    }
  }
  if (!handled && typeof document !== 'undefined') {
    const host = document.getElementById('view-mod-host');
    if (typeof host?.__dsSetActiveZone === 'function') {
      host.__dsSetActiveZone(targetZoneId);
      handled = true;
    }
  }
  return handled;
}

export function unmountModule(pane) {
  if (!pane) return;
  const entry = mountedInstances.get(pane);
  const cleanup = typeof entry === 'function' ? entry : entry?.cleanup;
  if (typeof cleanup === 'function') {
    try {
      cleanup();
    } catch (err) {
      console.error('[design-studio] unmount error:', err);
    }
    mountedInstances.delete(pane);
    if (entry && typeof entry === 'object') {
      activeInstances.delete(entry);
    }
  }
}
