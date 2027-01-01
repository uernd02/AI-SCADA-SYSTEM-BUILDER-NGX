// High-Scale 2D SVG P&ID / HMI Canvas Engine (Phase 3B Hardened)
// Supports strict DOM allowlist SVG sanitization, ISA-101 profiles, rotated 2D port routing,
// live 60fps bi-directional 2D<->3D preview sync, fast selection patching, viewMode RAF pause,
// and unified behaviorEngine.js evaluated state rendering.

import { MAX_CANVAS_BADGES } from '../domain/behaviorEngine.js';
import {
  formatPrimaryBadgeText,
  selectPrimaryComponentBadge,
} from '../domain/primaryBadgeSelector.js';
import {
  ZOOM_MIN,
  ZOOM_MAX,
  ZOOM_STEP_FACTOR,
  PAN_STEP_PX,
  computeAnchoredZoom,
  computeDirectionalPan,
  resolveNavigationCommandFromKey,
} from '../domain/viewportNav2d.js';
import { projectZoneNodesToLocalOrigin } from '../domain/zoneEngine.js';
import { resolveAssetUrl } from './api.js';
import { formatTelemetryValue, isTagTruthy } from './livePatcher.js';
import {
  EDGE_MEDIUM_COLORS,
  getNodeDeviceIds,
  normalizePortMediumToEdgeMedium,
  pos2dTo3dPosition,
  snapVal,
  sync2dTo3d,
} from './store.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

// Strict SVG DOM allowlist (blocks <script>, <style>, <foreignObject>, <iframe>, <animate*>, <set>, <use>, <image>, <a>, etc.)
const ALLOWED_SVG_TAGS = new Set([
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
]);

const ISA101_EDGE_COLORS = Object.freeze({
  fluid: '#64889E',
  power: '#A08956',
  steam: '#A36A6A',
  air: '#7E8A98',
  gas: '#9D935C',
  signal: '#7B85A8',
});

// Shared in-memory sanitized SVG DOM template cache: url -> Promise<{ viewBox: string, templateEl: SVGSVGElement } | null>
// Failed fetches are immediately evicted so transient network errors can recover cleanly.
const svgAssetCache = new Map();

function isSafeSvgAttr(name, value) {
  const lowerName = String(name || '').toLowerCase().trim();
  if (!lowerName) return false;
  // Block all inline event handlers
  if (lowerName.startsWith('on')) return false;
  // Block non-local href / xlink:href references
  if (lowerName === 'href' || lowerName.endsWith(':href') || lowerName === 'src') {
    const v = String(value || '').trim();
    if (!v.startsWith('#')) return false;
  }
  const strVal = String(value || '');
  // Block script schemes & external url(...) references
  if (/(?:javascript|vbscript)\s*:|data\s*:\s*text\/html/i.test(strVal)) return false;
  if (/url\(\s*['"]?(?!#)/i.test(strVal)) return false;
  if (lowerName === 'style' && /(?:expression\s*\(|@import|behavior\s*:)/i.test(strVal)) return false;
  return true;
}

const CANONICAL_SVG_TAG_NAMES = Object.freeze({
  lineargradient: 'linearGradient',
  radialgradient: 'radialGradient',
  clippath: 'clipPath',
});

function sanitizeSvgNode(srcNode) {
  if (!srcNode) return null;
  if (srcNode.nodeType === 3) {
    // Text node (keep inside <text>, <tspan>, <title>, <desc>)
    return document.createTextNode(srcNode.nodeValue || '');
  }
  if (srcNode.nodeType !== 1) return null;

  const tag = String(srcNode.localName || srcNode.tagName || '').toLowerCase();
  if (!ALLOWED_SVG_TAGS.has(tag)) return null;

  const clean = document.createElementNS(SVG_NS, CANONICAL_SVG_TAG_NAMES[tag] || tag);
  for (const attr of Array.from(srcNode.attributes || [])) {
    if (!isSafeSvgAttr(attr.name, attr.value)) continue;
    try {
      if (attr.name.toLowerCase() === 'xlink:href') {
        clean.setAttribute('href', attr.value);
      } else {
        clean.setAttribute(attr.name, attr.value);
      }
    } catch {
      // ignore invalid attribute names
    }
  }

  for (const child of Array.from(srcNode.childNodes || [])) {
    const cleanChild = sanitizeSvgNode(child);
    if (cleanChild) clean.appendChild(cleanChild);
  }
  return clean;
}

async function fetchSvgTemplate(url) {
  if (!url) return null;
  if (svgAssetCache.has(url)) {
    return svgAssetCache.get(url);
  }
  const promise = (async () => {
    try {
      const res = await fetch(url, { credentials: 'same-origin' });
      if (!res.ok) {
        svgAssetCache.delete(url);
        return null;
      }
      const text = await res.text();
      const parser = new DOMParser();
      const doc = parser.parseFromString(text, 'image/svg+xml');
      if (doc.querySelector('parsererror')) {
        svgAssetCache.delete(url);
        return null;
      }
      const rootSvg = doc.querySelector('svg');
      if (!rootSvg) {
        svgAssetCache.delete(url);
        return null;
      }
      const sanitizedRoot = sanitizeSvgNode(rootSvg);
      if (!sanitizedRoot) {
        svgAssetCache.delete(url);
        return null;
      }
      const viewBox = rootSvg.getAttribute('viewBox') || '0 0 120 100';
      return { viewBox, templateEl: sanitizedRoot };
    } catch {
      svgAssetCache.delete(url);
      return null;
    }
  })();
  svgAssetCache.set(url, promise);
  return promise;
}

function elSvg(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) el.setAttribute(k, String(v));
  }
  return el;
}

function getDefaultPorts(width, height) {
  return [
    { portKey: 'in', label: 'Inlet', direction: 'in', medium: 'fluid', position2d: { x: 0, y: height / 2 } },
    { portKey: 'out', label: 'Outlet', direction: 'out', medium: 'fluid', position2d: { x: width, y: height / 2 } },
  ];
}

function computePortWorldPos(node, comp, portKey, pos2dOverride = null) {
  const p2 = pos2dOverride || node?.pos2d || {};
  const x = Number(p2.x) || 0;
  const y = Number(p2.y) || 0;
  const w = Number(p2.width) || Number(comp?.defaultWidth) || 120;
  const h = Number(p2.height) || Number(comp?.defaultHeight) || 90;
  const rot = Number(p2.rotation) || 0;
  const ports = comp?.ports?.length ? comp.ports : getDefaultPorts(w, h);
  const found = ports.find((p) => p.portKey === portKey) || ports[0];

  let px;
  let py;
  if (found?.position2d) {
    const baseW = Number(comp?.defaultWidth) || w || 120;
    const baseH = Number(comp?.defaultHeight) || h || 90;
    px = (Number(found.position2d.x) / baseW) * w;
    py = (Number(found.position2d.y) / baseH) * h;
  } else if (found?.direction === 'out') {
    px = w;
    py = h / 2;
  } else if (found?.direction === 'in') {
    px = 0;
    py = h / 2;
  } else {
    px = w / 2;
    py = h / 2;
  }

  if (!rot) {
    return { x: x + px, y: y + py };
  }

  // Rotate local port coordinate around node center (w/2, h/2) by rotation degrees
  const cx = x + w / 2;
  const cy = y + h / 2;
  const dx = px - w / 2;
  const dy = py - h / 2;
  const rad = (rot * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    x: cx + dx * cos - dy * sin,
    y: cy + dx * sin + dy * cos,
  };
}

function buildOrthogonalPath(p1, p2, waypoints = []) {
  const pts = [p1];
  if (Array.isArray(waypoints) && waypoints.length > 0) {
    for (const wp of waypoints) {
      if (Array.isArray(wp) && wp.length >= 2) {
        pts.push({ x: Number(wp[0]) || 0, y: Number(wp[1]) || 0 });
      } else if (wp && typeof wp === 'object' && wp.x !== undefined && wp.y !== undefined) {
        pts.push({ x: Number(wp.x) || 0, y: Number(wp.y) || 0 });
      }
    }
  } else {
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    if (Math.abs(dx) > 12 && Math.abs(dy) > 12) {
      const midX = p1.x + dx * 0.5;
      pts.push({ x: midX, y: p1.y });
      pts.push({ x: midX, y: p2.y });
    }
  }
  pts.push(p2);
  return pts.map((pt, i) => `${i === 0 ? 'M' : 'L'} ${Math.round(pt.x)} ${Math.round(pt.y)}`).join(' ');
}

function areWaypointsStale(waypoints, p1, p2) {
  if (!Array.isArray(waypoints) || waypoints.length === 0) return false;
  const first = Array.isArray(waypoints[0])
    ? { x: Number(waypoints[0][0]) || 0, y: Number(waypoints[0][1]) || 0 }
    : { x: Number(waypoints[0]?.x) || 0, y: Number(waypoints[0]?.y) || 0 };
  const lastRaw = waypoints[waypoints.length - 1];
  const last = Array.isArray(lastRaw)
    ? { x: Number(lastRaw[0]) || 0, y: Number(lastRaw[1]) || 0 }
    : { x: Number(lastRaw?.x) || 0, y: Number(lastRaw?.y) || 0 };

  // Orthogonal waypoint segments should align horizontally or vertically with start/end ports
  const startAligned = Math.abs(first.x - p1.x) <= 20 || Math.abs(first.y - p1.y) <= 20;
  const endAligned = Math.abs(last.x - p2.x) <= 20 || Math.abs(last.y - p2.y) <= 20;
  return !startAligned || !endAligned;
}

function renderFallbackSymbol(w, h, comp) {
  const role = String(comp?.isaRole || comp?.categorySlug || 'generic').toLowerCase();
  const g = elSvg('g');
  if (role.includes('pump') || role.includes('rotat')) {
    g.appendChild(elSvg('rect', { x: 8, y: h - 18, width: w - 16, height: 12, rx: 2, fill: 'var(--equip-fill)', stroke: 'var(--equip-stroke)', 'stroke-width': 2 }));
    g.appendChild(elSvg('circle', { id: 'part-casing', cx: w / 2, cy: h / 2 - 4, r: Math.min(w, h) * 0.3, fill: 'var(--equip-fill)', stroke: 'var(--equip-stroke)', 'stroke-width': 2.4 }));
    g.appendChild(elSvg('path', { id: 'part-rotor', d: `M ${w / 2} ${h / 2 - 18} L ${w / 2 + 12} ${h / 2 - 4} L ${w / 2} ${h / 2 + 10} L ${w / 2 - 12} ${h / 2 - 4} Z`, fill: 'var(--equip-standby)' }));
  } else if (role.includes('tank') || role.includes('vessel')) {
    g.appendChild(elSvg('rect', { id: 'part-casing', x: 16, y: 12, width: w - 32, height: h - 24, rx: 10, fill: 'var(--equip-fill)', stroke: 'var(--equip-stroke)', 'stroke-width': 2.2 }));
    g.appendChild(elSvg('rect', { id: 'part-liquid', x: 20, y: h * 0.45, width: w - 40, height: h * 0.4, rx: 4, fill: 'var(--flow-cyan)', opacity: 0.65 }));
  } else if (role.includes('valve')) {
    g.appendChild(elSvg('polygon', { id: 'part-valve', points: `14,22 ${w / 2},${h / 2} 14,${h - 22}`, fill: 'var(--equip-fill)', stroke: 'var(--equip-stroke)', 'stroke-width': 2.2 }));
    g.appendChild(elSvg('polygon', { points: `${w - 14},22 ${w / 2},${h / 2} ${w - 14},${h - 22}`, fill: 'var(--equip-fill)', stroke: 'var(--equip-stroke)', 'stroke-width': 2.2 }));
    g.appendChild(elSvg('line', { id: 'part-stem', x1: w / 2, y1: h / 2, x2: w / 2, y2: 14, stroke: 'var(--equip-stroke)', 'stroke-width': 2.2 }));
    g.appendChild(elSvg('rect', { id: 'part-actuator', x: w / 2 - 14, y: 8, width: 28, height: 10, rx: 2, fill: 'var(--equip-standby)' }));
  } else {
    g.appendChild(elSvg('rect', { id: 'part-casing', x: 10, y: 10, width: w - 20, height: h - 20, rx: 4, fill: 'var(--equip-fill)', stroke: 'var(--equip-stroke)', 'stroke-width': 2 }));
    g.appendChild(elSvg('circle', { id: 'part-status-led', cx: w - 22, cy: 22, r: 4.5, fill: 'var(--status-ok)' }));
  }
  return g;
}

// ==================== SVG ELEMENT PAINT / GEOMETRY HELPERS ====================
const PAINTABLE_SELECTOR = 'circle, rect, path, polygon, polyline, ellipse, line';
const NEUTRAL_STOPPED_COLORS = new Set([
  '#64748b',
  '#6c7580',
  '#8f98a3',
  '#475569',
  '#94a3b8',
  'var(--equip-standby)',
]);

function isNeutralStoppedColor(color) {
  if (!color) return false;
  return NEUTRAL_STOPPED_COLORS.has(String(color).trim().toLowerCase());
}

function snapshotOrigPaint(el) {
  if (!el || el.dataset.dsOrigSnap === '1') return;
  el.dataset.dsOrigSnap = '1';
  el.dataset.dsOrigFill = el.hasAttribute('fill') ? el.getAttribute('fill') : '__unset__';
  el.dataset.dsOrigStroke = el.hasAttribute('stroke') ? el.getAttribute('stroke') : '__unset__';
  el.dataset.dsOrigOpacity = el.hasAttribute('opacity') ? el.getAttribute('opacity') : '__unset__';
  el.dataset.dsOrigTransform = el.hasAttribute('transform') ? el.getAttribute('transform') : '';
  el.dataset.dsOrigDasharray = el.hasAttribute('stroke-dasharray') ? el.getAttribute('stroke-dasharray') : '__unset__';
  el.dataset.dsOrigDashoffset = el.hasAttribute('stroke-dashoffset') ? el.getAttribute('stroke-dashoffset') : '__unset__';
}

function getPaintTargets(el) {
  if (!el) return [];
  const tag = String(el.localName || el.tagName || '').toLowerCase();
  if (tag === 'g' || tag === 'svg') {
    const kids = Array.from(el.querySelectorAll(PAINTABLE_SELECTOR)).filter((child) => {
      // Do not clobber nested independent animatable parts (e.g. part-liquid or part-rotor inside part-casing)
      let cur = child;
      while (cur && cur !== el) {
        const cid = cur.getAttribute?.('id') || '';
        if (cid.startsWith('part-')) return false;
        cur = cur.parentNode;
      }
      return true;
    });
    return kids.length > 0 ? kids : [el];
  }
  return [el];
}

function isRichArtworkTarget(targetEl) {
  if (!targetEl) return false;
  const tag = String(targetEl.localName || targetEl.tagName || '').toLowerCase();
  if (tag !== 'g' && tag !== 'svg') return false;
  const id = String(targetEl.getAttribute?.('id') || '').toLowerCase();
  if (id.includes('led') || id.includes('indicator')) return false;

  const targets = getPaintTargets(targetEl);
  if (targets.length < 2) return false;

  const distinctFills = new Set();
  for (const el of targets) {
    snapshotOrigPaint(el);
    const origFill = String(el.dataset.dsOrigFill || '').trim().toLowerCase();
    if (!origFill || origFill === '__unset__' || origFill === 'none' || origFill === 'transparent') continue;
    if (origFill.startsWith('url(')) return true;
    distinctFills.add(origFill);
    if (distinctFills.size >= 2) return true;
  }
  return false;
}

function paintStatusLedIfPresent(svgHolder, color) {
  if (!svgHolder) return;
  const led = svgHolder.querySelector('#part-status-led, [id="part-status-led"]');
  if (!led) return;
  const targets = getPaintTargets(led);
  if (!color) {
    for (const el of targets) {
      if (el.dataset.dsOrigSnap !== '1') continue;
      const origFill = el.dataset.dsOrigFill;
      const origStroke = el.dataset.dsOrigStroke;
      if (origFill === '__unset__') el.removeAttribute('fill');
      else if (origFill !== undefined) el.setAttribute('fill', origFill);
      if (origStroke === '__unset__') el.removeAttribute('stroke');
      else if (origStroke !== undefined) el.setAttribute('stroke', origStroke);
    }
    return;
  }
  for (const el of targets) {
    snapshotOrigPaint(el);
    const tag = String(el.localName || el.tagName || '').toLowerCase();
    const isStrokeOnly = el.dataset.dsOrigFill === 'none' || tag === 'line' || tag === 'polyline';
    if (isStrokeOnly) el.setAttribute('stroke', color);
    else el.setAttribute('fill', color);
  }
}

function restoreRawPaint(targetEl) {
  if (!targetEl) return;
  if (targetEl.style) targetEl.style.filter = '';
  const targets = getPaintTargets(targetEl);
  for (const el of targets) {
    if (el.dataset.dsOrigSnap !== '1') continue;
    const origFill = el.dataset.dsOrigFill;
    const origStroke = el.dataset.dsOrigStroke;
    if (origFill === '__unset__') el.removeAttribute('fill');
    else if (origFill !== undefined) el.setAttribute('fill', origFill);
    if (origStroke === '__unset__') el.removeAttribute('stroke');
    else if (origStroke !== undefined) el.setAttribute('stroke', origStroke);
  }
}

function applyPartPaint(targetEl, color, svgHolder = null) {
  if (!targetEl || !color) return;
  // Protect multi-gradient / multi-tone illustrated SVG artwork (e.g. #part-casing) from being
  // flattened into a solid ash/monochrome silhouette when connected or running.
  if (isRichArtworkTarget(targetEl)) {
    restoreRawPaint(targetEl);
    if (isNeutralStoppedColor(color)) {
      paintStatusLedIfPresent(svgHolder, null);
    } else {
      if (targetEl.style) {
        targetEl.style.filter = `drop-shadow(0 0 3.5px ${color})`;
      }
      paintStatusLedIfPresent(svgHolder, color);
    }
    return;
  }

  if (targetEl.style) targetEl.style.filter = '';
  const targets = getPaintTargets(targetEl);
  for (const el of targets) {
    snapshotOrigPaint(el);
    const tag = String(el.localName || el.tagName || '').toLowerCase();
    const origFill = el.dataset.dsOrigFill;
    const isStrokeOnly = origFill === 'none' || tag === 'line' || tag === 'polyline';
    if (isStrokeOnly) {
      el.setAttribute('stroke', color);
    } else {
      el.setAttribute('fill', color);
    }
  }
}

function restorePartPaint(targetEl, fallbackColor = null, svgHolder = null) {
  if (!targetEl) return;
  if (fallbackColor) {
    if (isRichArtworkTarget(targetEl) && isNeutralStoppedColor(fallbackColor)) {
      restoreRawPaint(targetEl);
      paintStatusLedIfPresent(svgHolder, null);
      return;
    }
    applyPartPaint(targetEl, fallbackColor, svgHolder);
    return;
  }
  restoreRawPaint(targetEl);
  paintStatusLedIfPresent(svgHolder, null);
}

function parseAuthoredSvgPivot(el) {
  if (!el) return null;

  // 1. Explicit data-pivot-x / data-pivot-y attributes on the part element
  const pxAttr = el.getAttribute?.('data-pivot-x') ?? el.dataset?.pivotX;
  const pyAttr = el.getAttribute?.('data-pivot-y') ?? el.dataset?.pivotY;
  if (pxAttr !== null && pxAttr !== undefined && pyAttr !== null && pyAttr !== undefined) {
    const cx = Number(pxAttr);
    const cy = Number(pyAttr);
    if (Number.isFinite(cx) && Number.isFinite(cy)) {
      return { cx, cy, width: 20, height: 20, valid: true };
    }
  }

  // 2. Radial child transforms like <g transform="rotate(45 -18 -3)"> (pumps, fans, AHUs, impellers)
  const children = Array.from(el.children || []);
  const rotateCenters = [];
  for (const child of children) {
    const tf = child.getAttribute?.('transform') || '';
    const m = tf.match(/rotate\(\s*[-+]?\d*\.?\d+(?:e[-+]?\d+)?[\s,]+([-+]?\d*\.?\d+(?:e[-+]?\d+)?)[\s,]+([-+]?\d*\.?\d+(?:e[-+]?\d+)?)\s*\)/i);
    if (m) {
      const cx = Number(m[1]);
      const cy = Number(m[2]);
      if (Number.isFinite(cx) && Number.isFinite(cy)) {
        rotateCenters.push({ cx, cy });
      }
    }
  }
  if (rotateCenters.length >= 2) {
    const first = rotateCenters[0];
    const allMatch = rotateCenters.every(
      (pt) => Math.abs(pt.cx - first.cx) <= 0.5 && Math.abs(pt.cy - first.cy) <= 0.5
    );
    if (allMatch) {
      return { cx: first.cx, cy: first.cy, width: 20, height: 20, valid: true };
    }
  }

  // 3. Concentric rotor hub <circle> / <ellipse> (e.g. servo shafts, dials, wheels)
  const circles = [];
  for (const child of children) {
    const tag = String(child.localName || child.tagName || '').toLowerCase();
    if (tag === 'circle') {
      const cx = Number(child.getAttribute('cx'));
      const cy = Number(child.getAttribute('cy'));
      const r = Number(child.getAttribute('r'));
      if (Number.isFinite(cx) && Number.isFinite(cy) && Number.isFinite(r) && r > 0) {
        circles.push({ cx, cy, r });
      }
    } else if (tag === 'ellipse') {
      const cx = Number(child.getAttribute('cx'));
      const cy = Number(child.getAttribute('cy'));
      const rx = Number(child.getAttribute('rx'));
      const ry = Number(child.getAttribute('ry'));
      if (Number.isFinite(cx) && Number.isFinite(cy) && Number.isFinite(rx) && Number.isFinite(ry) && rx > 0 && ry > 0) {
        circles.push({ cx, cy, r: Math.max(rx, ry) });
      }
    }
  }
  if (circles.length > 0) {
    circles.sort((a, b) => b.r - a.r);
    const main = circles[0];
    const concentric = circles.every(
      (c) => Math.abs(c.cx - main.cx) <= 0.5 && Math.abs(c.cy - main.cy) <= 0.5
    );
    if (concentric) {
      return { cx: main.cx, cy: main.cy, width: main.r * 2, height: main.r * 2, valid: true };
    }
  }

  return null;
}

function getCachedBBoxCenter(el) {
  if (!el) return { cx: 0, cy: 0, width: 0, height: 0, valid: false };
  if (el.dataset.dsBboxValid === '1' && el.dataset.dsBboxCx !== undefined && el.dataset.dsBboxCy !== undefined) {
    return {
      cx: Number(el.dataset.dsBboxCx) || 0,
      cy: Number(el.dataset.dsBboxCy) || 0,
      width: Number(el.dataset.dsBboxW) || 20,
      height: Number(el.dataset.dsBboxH) || 20,
      valid: true,
    };
  }

  // Prefer authored SVG pivot first (exact even when 2D pane is hidden in 3D-only mode)
  const authored = parseAuthoredSvgPivot(el);
  if (authored && authored.valid) {
    let w = authored.width;
    let h = authored.height;
    try {
      const bb = el.getBBox();
      if (bb && (bb.width > 0.01 || bb.height > 0.01)) {
        w = bb.width;
        h = bb.height;
      }
    } catch {
      // Hidden SVG; authored cx/cy is still exact.
    }
    el.dataset.dsBboxCx = String(authored.cx);
    el.dataset.dsBboxCy = String(authored.cy);
    el.dataset.dsBboxW = String(w);
    el.dataset.dsBboxH = String(h);
    el.dataset.dsBboxValid = '1';
    return { cx: authored.cx, cy: authored.cy, width: w, height: h, valid: true };
  }

  try {
    const bb = el.getBBox();
    // Never cache a degenerate 0x0 bbox (happens when 2D pane is display:none in 3D view)
    if (!bb || (bb.width <= 0.01 && bb.height <= 0.01)) {
      return { cx: 0, cy: 0, width: 0, height: 0, valid: false };
    }
    const cx = bb.x + bb.width / 2;
    const cy = bb.y + bb.height / 2;
    el.dataset.dsBboxCx = String(cx);
    el.dataset.dsBboxCy = String(cy);
    el.dataset.dsBboxW = String(bb.width);
    el.dataset.dsBboxH = String(bb.height);
    el.dataset.dsBboxValid = '1';
    return { cx, cy, width: bb.width, height: bb.height, valid: true };
  } catch {
    return { cx: 0, cy: 0, width: 0, height: 0, valid: false };
  }
}

function applyLiquidFill2D(targetEl, liquidFill) {
  if (!targetEl || !liquidFill) return;
  const orientation = String(liquidFill.orientation || 'vertical').toLowerCase();
  const ratio = liquidFill.ratio;
  const isBadOrStale = liquidFill.quality === 'BAD' || liquidFill.quality === 'STALE';

  if (orientation === 'arc') {
    const pathEl = String(targetEl.tagName || '').toLowerCase() === 'g'
      ? (targetEl.querySelector('path, circle, ellipse') || targetEl)
      : targetEl;
    snapshotOrigPaint(pathEl);
    if (typeof pathEl.getTotalLength === 'function') {
      let len = Number(pathEl.dataset.dsOrigPathLen);
      if (!Number.isFinite(len) || len <= 0) {
        try {
          len = pathEl.getTotalLength();
          pathEl.dataset.dsOrigPathLen = String(len);
        } catch {
          len = 100;
        }
      }
      if (ratio !== null && Number.isFinite(ratio)) {
        const clamped = Math.max(0, Math.min(1, ratio));
        pathEl.setAttribute('stroke-dasharray', `${len.toFixed(2)} ${len.toFixed(2)}`);
        pathEl.setAttribute('stroke-dashoffset', (len * (1 - clamped)).toFixed(2));
      }
    }
    if (isBadOrStale) {
      pathEl.setAttribute('stroke', liquidFill.quality === 'BAD' ? '#a855f7' : '#f59e0b');
    } else if (liquidFill.color) {
      pathEl.setAttribute('stroke', liquidFill.color);
    }
    return;
  }

  const rectEl = String(targetEl.tagName || '').toLowerCase() === 'rect'
    ? targetEl
    : (targetEl.querySelector('rect') || targetEl);
  snapshotOrigPaint(rectEl);

  if (orientation === 'horizontal') {
    if (rectEl.dataset.origWidth === undefined) {
      rectEl.dataset.origWidth = String(Number(rectEl.getAttribute('width')) || 48);
    }
    const baseW = Number(rectEl.dataset.origWidth) || 48;
    if (ratio !== null && Number.isFinite(ratio)) {
      const clamped = Math.max(0, Math.min(1, ratio));
      rectEl.setAttribute('width', Math.max(0, baseW * clamped).toFixed(1));
    }
  } else {
    // vertical (default): fill grows upward from bottom
    if (rectEl.dataset.origHeight === undefined) {
      rectEl.dataset.origHeight = String(Number(rectEl.getAttribute('height')) || 48);
      rectEl.dataset.origY = String(Number(rectEl.getAttribute('y')) || 24);
    }
    const baseH = Number(rectEl.dataset.origHeight) || 48;
    const baseY = Number(rectEl.dataset.origY) || 24;
    if (ratio !== null && Number.isFinite(ratio)) {
      const clamped = Math.max(0, Math.min(1, ratio));
      const newH = Math.max(0, baseH * clamped);
      rectEl.setAttribute('height', newH.toFixed(1));
      rectEl.setAttribute('y', (baseY + (baseH - newH)).toFixed(1));
    }
  }

  if (isBadOrStale) {
    rectEl.setAttribute('fill', liquidFill.quality === 'BAD' ? '#a855f7' : '#f59e0b');
    rectEl.setAttribute('opacity', '0.55');
  } else {
    if (liquidFill.color) rectEl.setAttribute('fill', liquidFill.color);
    if (rectEl.dataset.dsOrigOpacity && rectEl.dataset.dsOrigOpacity !== '__unset__') {
      rectEl.setAttribute('opacity', rectEl.dataset.dsOrigOpacity);
    }
  }
}

// Extract short WinCC/ISA-101 Tag ID for canvas display (e.g. "P-102", "WTP-101", "BLR-201").
// Strips long descriptions and PLC driver/protocol/slave suffixes so canvas stays clutter-free;
// full equipment name & communication proof details remain in <title> hover tooltip and Faceplate popup.
function extractCompactTagId(rawLabel, fallbackId = '') {
  const src = String(rawLabel || fallbackId || '').trim();
  if (!src) return '';
  // Split before common SCADA separator delimiters ("·", " - ", " — ", " | ", "(")
  let compact = src.split(/\s*(?:·|—|\||\(|\s-\s)\s*/)[0].trim() || src;
  // Strip trailing protocol/slave noise if concatenated without delimiter
  compact = compact
    .replace(/\b(?:modbus|opc-?ua|s7-\d+|bacnet|dnp3|ethercat|slmp|mqtt|profinet|ethernet[-/]?ip|slave-\d+)\b.*$/i, '')
    .trim() || compact;
  const maxLen = 14;
  return compact.length > maxLen ? `${compact.slice(0, maxLen - 1)}…` : compact;
}

export function createCanvas2D(container, store, actions) {
  let disposed = false;
  let panMode = false;
  let spaceHeld = false;
  let manualCamera = false;
  let view = { x: 0, y: 0, zoom: 1 };
  let panDrag = null;
  let nodeDrag = null;
  let draftLineEl = null;

  // Non-mutating (0, 0) local origin projection offset for individual Zone Pages.
  // Latched per (sceneId, activeZoneId) so dragging a solo/boundary node never recomputes
  // minX/minY on drop and rubber-bands back to (80, 80).
  let currentProjectionOffset = { dx: 0, dy: 0 };
  let latchedZoneOriginId = null;
  let latchedZoneSceneId = null;
  let latchedZoneHadNodes = false;
  let latchedZoneOffset = { dx: 0, dy: 0 };
  const projectedNodePosMap = new Map(); // nodeId -> projected pos2d
  const projectedEdgeWaypointsMap = new Map(); // edgeId -> projected waypoints2d

  // DOM registry for zero-re-render live patching
  const nodeDomMap = new Map(); // nodeId -> { group, frame, svgHolder, lblBg, lblText, badgeStack, qualPillGroup, qualPillRect, qualPillText, width, height, comp, flowActive }
  const edgeDomMap = new Map(); // edgeId -> { group, path, flowPath, hitPath, edge }
  const rpmNodes = new Map(); // key -> { el, cx, cy, angle, rpm, baseTransform }
  const patchedPartsByNode = new Map(); // nodeId -> Set<partKey>
  let rpmRaf = 0;

  container.innerHTML = `
    <div class="ds-viewport-head">
      <span class="ds-viewport-label">
        <span>2D P&amp;ID / HMI Canvas</span>
        <span class="ds-badge" id="ds2dZoomLbl">100%</span>
        <span class="ds-badge" id="ds2dIsaBadge" title="Active ISA-101 Display Profile">ISA-101</span>
      </span>
      <div class="ds-tb-group">
        <button type="button" class="ds-btn xs" id="ds2dPanBtn" title="Pan Canvas (or hold Space / Middle-Drag)">Pan</button>
        <button type="button" class="ds-btn xs active" id="ds2dGridBtn" title="Toggle 20px Engineering Grid">Grid</button>
        <button type="button" class="ds-btn xs active" id="ds2dSnapBtn" title="Snap to 20px Grid">Snap</button>
        <button type="button" class="ds-btn xs" id="ds2dZoomOutBtn" title="Zoom Out (-)">-</button>
        <button type="button" class="ds-btn xs" id="ds2dZoomInBtn" title="Zoom In (+)">+</button>
        <button type="button" class="ds-btn xs" id="ds2dFitBtn" title="Fit Entire Plant to Viewport (Ctrl+0)">Fit</button>
      </div>
    </div>
    <div class="ds-viewport-body" id="ds2dBody">
      <div class="ds-connect-banner" id="ds2dConnectBanner" style="display:none;">
        <span id="ds2dConnectText">Select destination port to connect pipe…</span>
        <button type="button" class="ds-btn xs" id="ds2dCancelConnectBtn">Cancel (Esc)</button>
      </div>
      <svg class="ds-svg-canvas" id="ds2dSvg" xmlns="${SVG_NS}">
        <defs>
          <pattern id="dsGridMinor" width="20" height="20" patternUnits="userSpaceOnUse">
            <path id="dsGridMinorPath" d="M 20 0 L 0 0 0 20" fill="none" stroke="var(--sld-grid)" stroke-width="0.7" />
          </pattern>
          <pattern id="dsGridMajor" width="100" height="100" patternUnits="userSpaceOnUse">
            <rect width="100" height="100" fill="url(#dsGridMinor)" />
            <path id="dsGridMajorPath" d="M 100 0 L 0 0 0 100" fill="none" stroke="var(--border-hairline)" stroke-width="1.1" />
          </pattern>
        </defs>
        <g id="ds2dWorld">
          <rect id="ds2dGridRect" x="-4000" y="-4000" width="8000" height="8000" fill="url(#dsGridMajor)" />
          <g id="ds2dZonesLayer"></g>
          <g id="ds2dEdgesLayer"></g>
          <g id="ds2dDraftLayer"></g>
          <g id="ds2dNodesLayer"></g>
        </g>
      </svg>
      <div class="ds-2d-hover-card" id="ds2dHoverCard" role="tooltip" aria-hidden="true"></div>
      <div class="ds-canvas-hint" id="ds2dHint">Drop components · Drag nodes · Arrows ↑↓←→ · +/- Zoom</div>
      <div class="ds-2d-navpad" id="ds2dNavPad" role="group" aria-label="2D Canvas Navigation">
        <span class="ds-2d-navpad-spacer" aria-hidden="true"></span>
        <button type="button" class="ds-2d-navbtn" data-nav-dir="up" aria-label="Pan Up" title="Pan Up (↑)">▲</button>
        <span class="ds-2d-navpad-spacer" aria-hidden="true"></span>
        <button type="button" class="ds-2d-navbtn" data-nav-dir="left" aria-label="Pan Left" title="Pan Left (←)">◀</button>
        <button type="button" class="ds-2d-navbtn is-fit" data-nav-act="fit" aria-label="Fit to Screen" title="Fit Design to Screen (Ctrl+0)">◎</button>
        <button type="button" class="ds-2d-navbtn" data-nav-dir="right" aria-label="Pan Right" title="Pan Right (→)">▶</button>
        <span class="ds-2d-navpad-spacer" aria-hidden="true"></span>
        <button type="button" class="ds-2d-navbtn" data-nav-dir="down" aria-label="Pan Down" title="Pan Down (↓)">▼</button>
        <span class="ds-2d-navpad-spacer" aria-hidden="true"></span>
      </div>
    </div>
  `;

  const bodyEl = container.querySelector('#ds2dBody');
  const svgEl = container.querySelector('#ds2dSvg');
  const hoverCardEl = container.querySelector('#ds2dHoverCard');
  const worldEl = container.querySelector('#ds2dWorld');
  const gridRect = container.querySelector('#ds2dGridRect');
  const gridMinorPath = container.querySelector('#dsGridMinorPath');
  const gridMajorPath = container.querySelector('#dsGridMajorPath');
  const zonesLayer = container.querySelector('#ds2dZonesLayer');
  const edgesLayer = container.querySelector('#ds2dEdgesLayer');
  const draftLayer = container.querySelector('#ds2dDraftLayer');
  const nodesLayer = container.querySelector('#ds2dNodesLayer');
  const zoomLbl = container.querySelector('#ds2dZoomLbl');
  const isaBadge = container.querySelector('#ds2dIsaBadge');
  const panBtn = container.querySelector('#ds2dPanBtn');
  const gridBtn = container.querySelector('#ds2dGridBtn');
  const snapBtn = container.querySelector('#ds2dSnapBtn');
  const connectBanner = container.querySelector('#ds2dConnectBanner');
  const connectText = container.querySelector('#ds2dConnectText');
  const cancelConnectBtn = container.querySelector('#ds2dCancelConnectBtn');
  const hintEl = container.querySelector('#ds2dHint');
  const navPadEl = container.querySelector('#ds2dNavPad');

  const isLightTheme = () => document.documentElement.getAttribute('data-theme') !== 'dark';

  function getIsaProfile() {
    return store.state.scene?.isaProfile === 'industrial_color'
      ? 'industrial_color'
      : 'isa101_high_perf';
  }

  function getEdgeStrokeColor(medium) {
    const palette = getIsaProfile() === 'isa101_high_perf' ? ISA101_EDGE_COLORS : EDGE_MEDIUM_COLORS;
    return palette[medium] || palette.fluid;
  }

  function applyIsaProfileStyling() {
    const profile = getIsaProfile();
    const isHighPerf = profile === 'isa101_high_perf';
    const isLight = isLightTheme();

    container.dataset.isaProfile = profile;
    svgEl.dataset.isaProfile = profile;
    if (isaBadge) {
      isaBadge.textContent = isHighPerf ? 'ISA-101' : 'COLOR';
      isaBadge.title = isHighPerf
        ? 'ISA-101 High-Performance Grayscale Profile'
        : 'Industrial Color Profile';
    }

    if (isHighPerf) {
      svgEl.style.background = isLight ? '#E2E7EE' : '#161B22';
      svgEl.style.setProperty('--equip-fill', isLight ? '#CBD4DF' : '#323B46');
      svgEl.style.setProperty('--equip-stroke', isLight ? '#526071' : '#8B97A6');
      svgEl.style.setProperty('--equip-standby', isLight ? '#7B8794' : '#64707E');
      gridMinorPath?.setAttribute('stroke', isLight ? 'rgba(82,96,113,0.16)' : 'rgba(139,151,166,0.11)');
      gridMajorPath?.setAttribute('stroke', isLight ? 'rgba(82,96,113,0.28)' : 'rgba(139,151,166,0.22)');
    } else {
      svgEl.style.background = '';
      svgEl.style.removeProperty('--equip-fill');
      svgEl.style.removeProperty('--equip-stroke');
      svgEl.style.removeProperty('--equip-standby');
      gridMinorPath?.setAttribute('stroke', 'var(--sld-grid)');
      gridMajorPath?.setAttribute('stroke', 'var(--border-hairline)');
    }
  }

  function getRenderedPos2d(node) {
    if (!node) return { x: 0, y: 0, width: 120, height: 90, rotation: 0 };
    const projected = projectedNodePosMap.get(node.nodeId);
    if (projected) return projected;
    return {
      x: (Number(node.pos2d?.x) || 0) + currentProjectionOffset.dx,
      y: (Number(node.pos2d?.y) || 0) + currentProjectionOffset.dy,
      width: Number(node.pos2d?.width) || 120,
      height: Number(node.pos2d?.height) || 90,
      rotation: Number(node.pos2d?.rotation) || 0,
    };
  }

  let lastLabelZoom = null;

  function applyZoomAdaptiveLabelSizing({ force = false } = {}) {
    const zoom = Math.max(ZOOM_MIN, Number(view.zoom) || 1);
    if (!force && lastLabelZoom !== null && Math.abs(zoom - lastLabelZoom) < 0.0005) {
      return;
    }
    lastLabelZoom = zoom;
    const minFloor = Math.max(12, Number(store.state.displayProfile?.minReadableFontPx) || 12);
    // Maintain larger, legible Tag ID floor when zoomed out so equipment names stay crisp
    const desiredFontPx = Math.min(28, Math.max(minFloor, 13.4 / zoom));

    for (const dom of nodeDomMap.values()) {
      if (!dom?.lblText || !dom?.lblBg) continue;
      const w = Math.max(20, Number(dom.width) || 120);
      const h = Math.max(20, Number(dom.height) || 90);
      const availW = Math.max(20, Number(dom.labelAvailW) || (w - 6));
      const textLen = Math.max(3, String(dom.lblText.textContent || '').length);
      // Clamp cleanly against node plate width so zoomed-out labels never spill across neighbors
      const widthCapPx = Math.max(11, (availW / textLen) * 1.68);
      const effectiveFontPx = Math.min(desiredFontPx, Math.min(28, widthCapPx));
      const plateTop = h + 6;
      const plateH = Math.max(20, Math.round(effectiveFontPx * 1.66));
      const plateMidY = plateTop + plateH / 2;

      dom.lblBg.setAttribute('y', String(plateTop));
      dom.lblBg.setAttribute('height', String(plateH));
      dom.lblText.setAttribute('font-size', effectiveFontPx.toFixed(1));
      dom.lblText.setAttribute('font-weight', '700');
      dom.lblText.setAttribute('y', (plateTop + plateH * 0.72).toFixed(1));

      // Reposition setup warning dot and multi-device pill relative to the scaled plate
      // so indicators stay vertically centered and never overlap scaled Tag ID text at low zoom.
      if (dom.setupDot && dom.setupDot.style.display !== 'none') {
        const dotR = Math.min(4.8, Math.max(3.2, plateH * 0.16));
        const dotCx = Math.max(dotR + 3, 8);
        dom.setupDot.setAttribute('r', dotR.toFixed(1));
        dom.setupDot.setAttribute('cx', dotCx.toFixed(1));
        dom.setupDot.setAttribute('cy', plateMidY.toFixed(1));
      }
      if (dom.devPillGroup && dom.devPillGroup.style.display !== 'none') {
        const pillH = Number(dom.devPillRect?.getAttribute('height')) || 13;
        const pillW = Number(dom.devPillW) || Number(dom.devPillRect?.getAttribute('width')) || 32;
        const pillX = Math.max(3, w - pillW - 3);
        const pillY = plateTop + Math.max(2, (plateH - pillH) / 2);
        dom.devPillGroup.setAttribute('transform', `translate(${pillX.toFixed(1)}, ${pillY.toFixed(1)})`);
      }
      if (dom.lastBadgeState) {
        renderBadgeStack(dom, dom.lastBadgeState);
      }
    }

    // Also keep Top Zone Header Framing Strip labels crisp at overview zoom
    if (zonesLayer) {
      const stripFontPx = Math.min(24, Math.max(12, 13 / zoom));
      zonesLayer.querySelectorAll('.ds-zone-header-title').forEach((el) => {
        el.setAttribute('font-size', stripFontPx.toFixed(1));
      });
    }
  }

  let hoveredNodeId = null;

  function hideHoverCard() {
    hoveredNodeId = null;
    if (!hoverCardEl) return;
    hoverCardEl.classList.remove('is-visible', 'is-bad', 'is-stale', 'is-good', 'is-passive');
    hoverCardEl.setAttribute('aria-hidden', 'true');
  }

  function formatDeviceEndpointShort(dev) {
    if (!dev || typeof dev !== 'object') return '';
    const ep = String(dev.endpointUrl ?? dev.endpoint ?? dev.brokerUrl ?? dev.url ?? '').trim();
    if (ep) return ep;
    const host = String(dev.host ?? dev.ip ?? '').trim();
    if (host) {
      const port = String(dev.port ?? '').trim();
      return port ? `${host}:${port}` : host;
    }
    return String(dev.serialPath ?? dev.comPort ?? dev.serialPort ?? '').trim();
  }

  function renderHoverCard(nodeId) {
    if (disposed || !hoverCardEl || !bodyEl || !nodeId || nodeDrag || panDrag) {
      hideHoverCard();
      return;
    }
    const dom = nodeDomMap.get(nodeId);
    const node = store.getNode(nodeId);
    if (!dom || !node) {
      hideHoverCard();
      return;
    }

    const proof = node?.styleOverrides?.proofNote && typeof node.styleOverrides.proofNote === 'object'
      ? node.styleOverrides.proofNote
      : null;
    const isPassive = Boolean(proof?.passive === true);
    const conns = Array.isArray(proof?.connections) && proof.connections.length > 0
      ? proof.connections.filter((c) => c && typeof c === 'object')
      : null;
    const hasConns = Boolean(conns && conns.length > 0);
    const roleTitle = proof ? String(proof.title || proof.role || '').trim() : '';

    const fullLabel = String(node.label || dom.comp?.name || node.nodeId || '');
    const compactTag = extractCompactTagId(fullLabel, node.nodeId || '');
    const subtitle = roleTitle || (dom.comp?.name && dom.comp.name !== compactTag ? dom.comp.name : '');

    const evalState = store.state.evaluatedNodes?.get?.(nodeId) || null;
    const badgeState = dom.lastBadgeState || evalState || null;
    const visibleBadges = Array.isArray(badgeState?.canvasBadges)
      ? badgeState.canvasBadges
      : (Array.isArray(badgeState?.badges) ? badgeState.badges : []);
    const totalBoundTagCount = Math.max(
      Number(badgeState?.totalBoundTagCount) || 0,
      store.getNodeBindings(nodeId)?.length || 0
    );
    const hiddenTagCount = Number(badgeState?.hiddenTagCount) || 0;
    const rawQuality = isPassive
      ? 'PASSIVE'
      : String(evalState?.qualityState || dom.lastQualityState || (totalBoundTagCount > 0 ? 'GOOD' : '')).toUpperCase();

    hoverCardEl.replaceChildren();
    hoverCardEl.classList.remove('is-bad', 'is-stale', 'is-good', 'is-passive');
    if (rawQuality === 'BAD') hoverCardEl.classList.add('is-bad');
    else if (rawQuality === 'STALE') hoverCardEl.classList.add('is-stale');
    else if (rawQuality === 'PASSIVE') hoverCardEl.classList.add('is-passive');
    else if (rawQuality === 'GOOD') hoverCardEl.classList.add('is-good');

    // 1. Header row: status dot + Tag ID + single clean quality/value badge
    const headRow = document.createElement('div');
    headRow.className = 'ds-2d-hover-head';

    const dot = document.createElement('span');
    dot.className = `ds-3d-badge-q ${rawQuality || 'GOOD'}`;
    headRow.appendChild(dot);

    const nameEl = document.createElement('span');
    nameEl.className = 'ds-2d-hover-name';
    nameEl.textContent = compactTag;
    headRow.appendChild(nameEl);

    if (rawQuality === 'BAD' || rawQuality === 'STALE') {
      const qPill = document.createElement('span');
      qPill.className = `ds-2d-hover-qual is-${rawQuality.toLowerCase()}`;
      qPill.textContent = rawQuality;
      headRow.appendChild(qPill);
    } else if (rawQuality === 'GOOD' && visibleBadges.length === 1 && visibleBadges[0]?.formatted && visibleBadges[0].formatted !== 'GOOD') {
      const valEl = document.createElement('span');
      valEl.className = 'ds-2d-hover-val';
      valEl.textContent = String(visibleBadges[0].formatted);
      headRow.appendChild(valEl);
    } else if (rawQuality === 'GOOD' && totalBoundTagCount > 0) {
      const qPill = document.createElement('span');
      qPill.className = 'ds-2d-hover-qual is-good';
      qPill.textContent = 'ONLINE';
      headRow.appendChild(qPill);
    }
    hoverCardEl.appendChild(headRow);

    // 2. Subtitle / Equipment Role
    if (subtitle) {
      const subEl = document.createElement('div');
      subEl.className = 'ds-2d-hover-sub';
      subEl.textContent = subtitle;
      hoverCardEl.appendChild(subEl);
    }

    // 3. PLC / Device Proof Block (matches 3D hover card)
    const meta = getNodeDeviceMeta(node);
    const proofBox = document.createElement('div');
    proofBox.className = 'ds-2d-hover-proof';
    let hasProofContent = false;

    const appendConnRow = (rLbl, dLbl, pLbl, epLbl, roleHint = '') => {
      const connRow = document.createElement('div');
      connRow.className = 'ds-3d-badge-conn-row';
      const roleKindText = `${rLbl} ${roleHint}`;
      const isHmi = /\bhmi\b|operator\s+panel|local\s+hmi/i.test(roleKindText);
      const isDrive = !isHmi && /\bvfd\b|\bservo\b|\bdrive\b|motion/i.test(roleKindText);
      const isMeter = !isHmi && !isDrive && /\bmeter\b|energy|power\s+meter/i.test(roleKindText);

      if (rLbl) {
        const roleTag = document.createElement('span');
        roleTag.className = `ds-3d-badge-role-tag${isHmi ? ' is-hmi' : isDrive ? ' is-drive' : isMeter ? ' is-meter' : ' is-plc'}`;
        roleTag.textContent = rLbl;
        connRow.appendChild(roleTag);
      }
      if (dLbl) {
        const devEl = document.createElement('div');
        devEl.className = 'ds-3d-badge-proof-dev';
        devEl.textContent = dLbl;
        connRow.appendChild(devEl);
      }
      if (pLbl || epLbl) {
        const commEl = document.createElement('div');
        commEl.className = 'ds-3d-badge-proof-comm';
        if (pLbl) {
          const protoPill = document.createElement('span');
          protoPill.className = 'ds-3d-badge-proto-pill';
          protoPill.textContent = pLbl;
          commEl.appendChild(protoPill);
        }
        if (epLbl) {
          const epEl = document.createElement('span');
          epEl.className = 'ds-3d-badge-proof-ep';
          epEl.textContent = epLbl;
          commEl.appendChild(epEl);
        }
        connRow.appendChild(commEl);
      }
      proofBox.appendChild(connRow);
      hasProofContent = true;
    };

    if (isPassive) {
      const passiveEl = document.createElement('div');
      passiveEl.className = 'ds-3d-badge-proof-passive';
      passiveEl.textContent = `☀ ${String(proof?.passiveSummary || 'Passive Field Asset').trim() || 'Passive Field Asset'}`;
      proofBox.appendChild(passiveEl);
      hasProofContent = true;
    } else if (hasConns) {
      for (const c of conns.slice(0, 3)) {
        appendConnRow(
          String(c.roleLabel || '').trim(),
          String(c.deviceName || c.deviceId || '').trim(),
          String(c.protocolLabel || c.protocol || '').trim(),
          String(c.endpoint || '').trim(),
          String(c.roleKey || c.kind || '')
        );
      }
    } else if (proof && (proof.deviceName || proof.deviceId || proof.protocolLabel || proof.protocol || proof.endpoint)) {
      appendConnRow(
        'CONTROLLED BY PLC',
        String(proof.deviceName || proof.deviceId || '').trim(),
        String(proof.protocolLabel || proof.protocol || '').trim(),
        String(proof.endpoint || '').trim()
      );
    } else if (meta.assignedDevices.length > 0) {
      for (const dev of meta.assignedDevices.slice(0, 2)) {
        appendConnRow(
          'CONTROLLED BY PLC',
          String(dev.name || dev.id || '').trim(),
          String(dev.protocolLabel || dev.protocol || '').trim(),
          formatDeviceEndpointShort(dev)
        );
      }
    } else if (meta.deviceIds.length > 0) {
      appendConnRow('CONNECTED DEVICE', meta.deviceIds.slice(0, 2).join(', '), '', '');
    }

    if (hasProofContent) {
      hoverCardEl.appendChild(proofBox);
    }

    // 4. Compact Live Values list (when multiple badges exist; single GOOD value is already shown in header)
    if (visibleBadges.length > 1) {
      const linesEl = document.createElement('div');
      linesEl.className = 'ds-3d-badge-lines';
      for (const b of visibleBadges.slice(0, 3)) {
        const line = document.createElement('div');
        line.className = 'ds-3d-badge-line';
        const lbl = document.createElement('span');
        lbl.className = 'ds-3d-badge-line-lbl';
        lbl.textContent = String(b?.label || b?.tagKey || 'Tag');
        const val = document.createElement('span');
        const bq = String(b?.quality || 'GOOD').toUpperCase();
        val.className = `ds-3d-badge-line-val${bq === 'BAD' ? ' ds-3d-val--bad' : bq === 'STALE' ? ' ds-3d-val--stale' : ''}`;
        val.textContent = String(b?.formatted ?? '—');
        line.appendChild(lbl);
        line.appendChild(val);
        linesEl.appendChild(line);
      }
      hoverCardEl.appendChild(linesEl);
    }

    // 5. Footer Tag Count Chip (moved from component top to hover card, matching 3D)
    if (totalBoundTagCount > 0) {
      const footEl = document.createElement('div');
      footEl.className = 'ds-2d-hover-foot';
      const chip = document.createElement('span');
      chip.className = 'ds-2d-hover-tags-chip';
      const chipCount = hiddenTagCount > 0 ? hiddenTagCount : totalBoundTagCount;
      chip.textContent = hiddenTagCount > 0
        ? `+${chipCount} ${chipCount === 1 ? 'tag' : 'tags'}`
        : `${chipCount} ${chipCount === 1 ? 'tag' : 'tags'}`;
      footEl.appendChild(chip);
      hoverCardEl.appendChild(footEl);
    }

    // Position cleanly near the hovered node inside #ds2dBody without clipping
    hoverCardEl.style.left = '0px';
    hoverCardEl.style.top = '0px';
    hoverCardEl.classList.add('is-visible');
    hoverCardEl.setAttribute('aria-hidden', 'false');

    const bodyRect = bodyEl.getBoundingClientRect();
    const nodeRect = dom.frame.getBoundingClientRect();
    const cardW = hoverCardEl.offsetWidth || 220;
    const cardH = hoverCardEl.offsetHeight || 110;
    const pad = 10;

    // Prefer right side of node; flip to left if overflowing right edge
    let left = (nodeRect.right - bodyRect.left) + 10;
    if (left + cardW + pad > bodyRect.width) {
      left = (nodeRect.left - bodyRect.left) - cardW - 10;
    }
    if (left < pad) {
      left = Math.max(pad, Math.min(bodyRect.width - cardW - pad, (nodeRect.left - bodyRect.left) + (nodeRect.width - cardW) / 2));
    }

    // Align near top of node; clamp cleanly within viewport height
    let top = (nodeRect.top - bodyRect.top) - 6;
    if (top + cardH + pad > bodyRect.height) {
      top = bodyRect.height - cardH - pad;
    }
    if (top < pad) {
      top = pad;
    }

    hoverCardEl.style.left = `${Math.round(left)}px`;
    hoverCardEl.style.top = `${Math.round(top)}px`;
  }

  const viewChangeListeners = new Set();

  function notifyViewChange() {
    const snap = {
      x: view.x,
      y: view.y,
      zoom: view.zoom,
      zoomPct: Math.round(view.zoom * 100),
      panMode,
    };
    for (const fn of viewChangeListeners) {
      try {
        fn(snap);
      } catch {
        // ignore listener error
      }
    }
  }

  function applyTransform() {
    hideHoverCard();
    worldEl.setAttribute('transform', `translate(${view.x.toFixed(1)}, ${view.y.toFixed(1)}) scale(${view.zoom.toFixed(3)})`);
    zoomLbl.textContent = `${Math.round(view.zoom * 100)}%`;
    applyZoomAdaptiveLabelSizing();
    notifyViewChange();
  }

  function zoomAtCenter(factor) {
    // Anchor button and keyboard zoom to viewport center so the plant schematic stays pinned
    // instead of drifting away from the top-left origin.
    const rect = svgEl.getBoundingClientRect();
    const anchorX = rect.width / 2;
    const anchorY = rect.height / 2;
    const next = computeAnchoredZoom(view, {
      factor,
      anchorX,
      anchorY,
      minZoom: ZOOM_MIN,
      maxZoom: ZOOM_MAX,
    });
    view.x = next.x;
    view.y = next.y;
    view.zoom = next.zoom;
    manualCamera = true;
    applyTransform();
  }

  function panByDirection(direction, { fast = false, stepPx = PAN_STEP_PX } = {}) {
    // Translate viewport camera only — never mutate persisted node pos2d coordinates.
    const next = computeDirectionalPan(view, direction, { stepPx, fast });
    view.x = next.x;
    view.y = next.y;
    manualCamera = true;
    applyTransform();
  }

  function updateCanvasHint() {
    const isLive = store.state.studioMode === 'live';
    svgEl.classList.toggle('live-pan-ready', isLive);
    if (!hintEl) return;
    hintEl.textContent = isLive
      ? 'Drag Pan · Arrows ↑↓←→ · +/- Zoom · Fit'
      : 'Drop components · Drag nodes · Arrows ↑↓←→ · +/- Zoom';
  }

  function clientToWorld(clientX, clientY) {
    const rect = svgEl.getBoundingClientRect();
    return {
      x: (clientX - rect.left - view.x) / view.zoom,
      y: (clientY - rect.top - view.y) / view.zoom,
    };
  }

  function fitToPlant(opts = {}) {
    // When explicitly triggered by the Fit button inside a Zone Page, re-latch the (0, 0) origin
    // so the zone re-centers cleanly before computing viewport bounds.
    if (opts && opts.resetZoneOrigin === true && store.state.activeZoneId && store.state.activeZoneId !== 'main') {
      latchedZoneOriginId = null;
      latchedZoneHadNodes = false;
      renderScene();
    }
    const nodes = store.getVisibleNodes();
    const rect = svgEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    if (nodes.length === 0) {
      view = { x: 40, y: 40, zoom: 1 };
      applyTransform();
      return;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of nodes) {
      const p2 = getRenderedPos2d(n);
      const x = Number(p2.x) || 0;
      const y = Number(p2.y) || 0;
      const w = Number(p2.width) || 120;
      const h = Number(p2.height) || 90;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + w);
      maxY = Math.max(maxY, y + h);
    }
    const pad = store.state.activeZoneId !== 'main' ? 60 : 75;
    const spanW = Math.max(180, maxX - minX + pad * 2);
    const spanH = Math.max(140, maxY - minY + pad * 2);
    const zoom = Math.max(0.25, Math.min(1.8, Math.min(rect.width / spanW, rect.height / spanH)));
    view.zoom = zoom;
    view.x = (rect.width - (maxX - minX) * zoom) / 2 - minX * zoom;
    view.y = (rect.height - (maxY - minY) * zoom) / 2 - minY * zoom;
    manualCamera = false;
    applyTransform();
  }

  // ISA-101 Top Header Zone Framing Strips for Main View Full Component mode
  function renderZoneFramingStrips() {
    if (!zonesLayer) return;
    zonesLayer.replaceChildren();
    if (store.state.activeZoneId !== 'main' || store.state.mainViewMode !== 'components') {
      return;
    }
    const zones = store.getZones();
    if (!zones.length) return;

    const hasPublished = zones.some((z) => z.publishedToMain);
    const isLight = isLightTheme();
    const visibleNodeIds = new Set(store.getVisibleNodes().map((n) => n.nodeId));

    zones.forEach((zone, idx) => {
      // Frame all published zones; if none are explicitly marked published yet, frame all zones with nodes so overview is clear
      if (hasPublished && !zone.publishedToMain) return;
      const zoneNodes = store.getZoneNodes(zone.zoneId).filter((n) => visibleNodeIds.has(n.nodeId));
      if (zoneNodes.length === 0) return;

      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const n of zoneNodes) {
        const p2 = getRenderedPos2d(n);
        const x = Number(p2.x) || 0;
        const y = Number(p2.y) || 0;
        const w = Number(p2.width) || 120;
        const h = Number(p2.height) || 90;
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x + w);
        maxY = Math.max(maxY, y + h + 24);
      }
      if (!Number.isFinite(minX)) return;

      const padX = 28;
      const headerH = 32;
      // Reserve ample vertical clearance below the Zone header strip so top-row component tag pills
      // (with pillow gap above each node) NEVER overlap or obscure the Zone title label.
      const padTop = headerH + 46;
      const padBottom = 28;
      const boxX = Math.round(minX - padX);
      const boxY = Math.round(minY - padTop);
      const boxW = Math.max(200, Math.round(maxX - minX + padX * 2));
      const boxH = Math.max(120, Math.round(maxY - minY + padTop + padBottom));

      const g = elSvg('g', {
        class: 'ds-zone-frame-group',
        'data-zone-id': zone.zoneId,
      });

      const borderStroke = isLight ? 'rgba(71, 85, 105, 0.45)' : 'rgba(148, 163, 184, 0.34)';
      const bodyFill = isLight ? 'rgba(241, 245, 249, 0.45)' : 'rgba(15, 23, 42, 0.28)';
      const headerFill = isLight ? '#334155' : '#1E293B';
      const headerStroke = isLight ? '#475569' : '#38BDF8';
      const headerTextFill = '#F8FAFC';

      // Subtle dashed zone cluster bounding box
      g.appendChild(elSvg('rect', {
        class: 'ds-zone-frame-rect',
        x: boxX,
        y: boxY,
        width: boxW,
        height: boxH,
        rx: 6,
        fill: bodyFill,
        stroke: borderStroke,
        'stroke-width': 1.4,
        'stroke-dasharray': '7 4',
      }));

      // Solid ISA-101 Top Header Strip (click-to-open-zone!)
      const headerGroup = elSvg('g', {
        class: 'ds-zone-header-strip',
        style: 'cursor:pointer;',
      });
      const hdrTitle = elSvg('title');
      hdrTitle.textContent = `Open Zone ${idx + 1} · ${zone.name} (${zoneNodes.length} assets) at (0, 0) local view`;
      headerGroup.appendChild(hdrTitle);

      headerGroup.appendChild(elSvg('rect', {
        x: boxX,
        y: boxY,
        width: boxW,
        height: headerH,
        rx: 5,
        fill: headerFill,
        stroke: headerStroke,
        'stroke-width': 1.2,
      }));

      // Left accent bar
      headerGroup.appendChild(elSvg('rect', {
        x: boxX + 2,
        y: boxY + 5,
        width: 4,
        height: headerH - 10,
        rx: 2,
        fill: '#38BDF8',
      }));

      const titleTxt = elSvg('text', {
        class: 'ds-zone-header-title',
        x: boxX + 14,
        y: boxY + 19.5,
        fill: headerTextFill,
        'font-size': 12.5,
        'font-weight': 700,
        'font-family': 'var(--font-sans)',
      });
      titleTxt.textContent = `Zone ${idx + 1} · ${zone.name || zone.zoneKey || `Zone ${idx + 1}`}`;
      headerGroup.appendChild(titleTxt);

      const actionTxt = elSvg('text', {
        x: boxX + boxW - 12,
        y: boxY + 19,
        'text-anchor': 'end',
        fill: '#7DD3FC',
        'font-size': 10.5,
        'font-weight': 700,
        'font-family': 'var(--font-mono)',
      });
      actionTxt.textContent = `${zoneNodes.length} assets · Open →`;
      headerGroup.appendChild(actionTxt);

      headerGroup.addEventListener('pointerdown', (ev) => ev.stopPropagation());
      headerGroup.addEventListener('click', (ev) => {
        ev.stopPropagation();
        store.setActiveZoneId(zone.zoneId);
      });

      g.appendChild(headerGroup);
      zonesLayer.appendChild(g);
    });
  }

  function updateGridUi() {
    gridRect.style.display = store.state.showGrid ? '' : 'none';
    gridBtn.classList.toggle('active', store.state.showGrid);
    snapBtn.classList.toggle('active', store.state.snapToGrid);
  }

  function updateConnectBanner() {
    const draft = store.state.connectDraft;
    if (draft) {
      connectBanner.style.display = 'flex';
      connectText.textContent = `Connecting from ${draft.fromNodeId}:${draft.fromPortKey} (${draft.medium}) — click destination port`;
    } else {
      connectBanner.style.display = 'none';
      if (draftLineEl) {
        draftLineEl.remove();
        draftLineEl = null;
      }
    }
  }

  function syncSelectionDom() {
    const selNodeId = store.state.selectedNodeId;
    const selEdgeId = store.state.selectedEdgeId;
    for (const [id, dom] of nodeDomMap.entries()) {
      const sel = selNodeId === id;
      dom.group.classList.toggle('selected', sel);
      if (dom.lblBg) {
        dom.lblBg.setAttribute('stroke', sel ? 'var(--flow-cyan)' : 'var(--border-subtle)');
      }
    }
    for (const [id, entry] of edgeDomMap.entries()) {
      const sel = selEdgeId === id;
      const color = getEdgeStrokeColor(entry.edge.medium);
      const baseWidth = entry.edge.medium === 'signal' ? '1.5' : '3';
      entry.path.setAttribute('stroke', sel ? '#FFFFFF' : color);
      entry.path.setAttribute('stroke-width', sel ? '4.5' : baseWidth);
      entry.group.classList.toggle('selected', sel);
    }
  }

  function renderEdgesOnly() {
    edgesLayer.replaceChildren();
    edgeDomMap.clear();
    const visibleIds = new Set(store.getVisibleNodes().map((n) => n.nodeId));
    const edges = store.state.scene?.edges || [];

    for (const edge of edges) {
      if (!visibleIds.has(edge.fromNodeId) || !visibleIds.has(edge.toNodeId)) continue;
      const fromNode = store.getNode(edge.fromNodeId);
      const toNode = store.getNode(edge.toNodeId);
      if (!fromNode || !toNode) continue;

      const fromComp = store.getComponent(fromNode.componentId);
      const toComp = store.getComponent(toNode.componentId);
      const p1 = computePortWorldPos(fromNode, fromComp, edge.fromPortKey, getRenderedPos2d(fromNode));
      const p2 = computePortWorldPos(toNode, toComp, edge.toPortKey, getRenderedPos2d(toNode));
      const effWaypoints = projectedEdgeWaypointsMap.has(edge.edgeId)
        ? projectedEdgeWaypointsMap.get(edge.edgeId)
        : edge.waypoints2d;
      const useWaypoints = areWaypointsStale(effWaypoints, p1, p2) ? [] : effWaypoints;
      const d = buildOrthogonalPath(p1, p2, useWaypoints);
      const color = getEdgeStrokeColor(edge.medium);
      const isSelected = store.state.selectedEdgeId === edge.edgeId;

      const g = elSvg('g', {
        'data-edge-id': edge.edgeId,
        class: isSelected ? 'selected' : '',
      });
      const hitPath = elSvg('path', { d, class: 'ds-edge-hit' });
      const path = elSvg('path', {
        d,
        class: 'ds-edge-path',
        stroke: isSelected ? '#FFFFFF' : color,
        'stroke-width': isSelected ? 4.5 : (edge.medium === 'signal' ? 1.5 : 3),
        ...(edge.medium === 'signal' ? { 'stroke-dasharray': '5 4' } : {}),
      });
      const flowPath = elSvg('path', {
        d,
        class: 'ds-edge-flow',
        stroke: '#FFFFFF',
        'stroke-width': 1.6,
        opacity: 0,
      });

      const onClickEdge = (ev) => {
        ev.stopPropagation();
        store.setSelection({ edgeId: edge.edgeId });
      };
      hitPath.addEventListener('click', onClickEdge);
      path.addEventListener('click', onClickEdge);

      g.appendChild(path);
      g.appendChild(flowPath);
      g.appendChild(hitPath);
      edgesLayer.appendChild(g);
      edgeDomMap.set(edge.edgeId, { group: g, path, flowPath, hitPath, edge });
    }
  }

  function updateConnectedEdgesForNode(nodeId, { ignoreWaypoints = false, previewPos2d = null, pruneStaleWaypoints = false } = {}) {
    for (const entry of edgeDomMap.values()) {
      const { edge, path, flowPath, hitPath } = entry;
      if (edge.fromNodeId !== nodeId && edge.toNodeId !== nodeId) continue;
      const fromNode = store.getNode(edge.fromNodeId);
      const toNode = store.getNode(edge.toNodeId);
      if (!fromNode || !toNode) continue;

      const fromOverride = edge.fromNodeId === nodeId && previewPos2d ? previewPos2d : getRenderedPos2d(fromNode);
      const toOverride = edge.toNodeId === nodeId && previewPos2d ? previewPos2d : getRenderedPos2d(toNode);
      const p1 = computePortWorldPos(fromNode, store.getComponent(fromNode.componentId), edge.fromPortKey, fromOverride);
      const p2 = computePortWorldPos(toNode, store.getComponent(toNode.componentId), edge.toPortKey, toOverride);

      const baseWaypoints = projectedEdgeWaypointsMap.has(edge.edgeId)
        ? projectedEdgeWaypointsMap.get(edge.edgeId)
        : edge.waypoints2d;
      let waypoints = ignoreWaypoints ? [] : baseWaypoints;
      if (!ignoreWaypoints && areWaypointsStale(baseWaypoints, p1, p2)) {
        waypoints = [];
        if (pruneStaleWaypoints && Array.isArray(edge.waypoints2d) && edge.waypoints2d.length > 0) {
          edge.waypoints2d = [];
          projectedEdgeWaypointsMap.delete(edge.edgeId);
        }
      }
      const d = buildOrthogonalPath(p1, p2, waypoints);
      path.setAttribute('d', d);
      flowPath.setAttribute('d', d);
      hitPath.setAttribute('d', d);
    }
  }

  function getNodeDeviceMeta(node) {
    const deviceIds = getNodeDeviceIds(node);
    const devices = Array.isArray(store.state.projectDevices) ? store.state.projectDevices : [];
    const deviceById = new Map();
    for (const d of devices) {
      if (d?.id) deviceById.set(String(d.id), d);
    }
    for (const d of devices) {
      if (d?.deviceId && !deviceById.has(String(d.deviceId))) {
        deviceById.set(String(d.deviceId), d);
      }
    }
    for (const d of devices) {
      if (d?.name && !deviceById.has(String(d.name))) {
        deviceById.set(String(d.name), d);
      }
    }
    const assignedDevices = deviceIds.map((id) => deviceById.get(String(id))).filter(Boolean);
    const needsSetupDevices = assignedDevices.filter(
      (d) => d.needsConnectionSetup === true || d.configurationStatus === 'incomplete'
    );
    return {
      deviceIds,
      deviceCount: deviceIds.length,
      assignedDevices,
      needsConnectionSetup: needsSetupDevices.length > 0,
    };
  }

  function updateNodeLabelPlate(dom, node) {
    if (!dom) return;
    const w = Math.max(20, Number(dom.width) || 120);
    const h = Math.max(20, Number(dom.height) || 90);
    const proof = node?.styleOverrides?.proofNote && typeof node.styleOverrides.proofNote === 'object'
      ? node.styleOverrides.proofNote
      : null;
    const isPassive = Boolean(proof?.passive === true);
    const conns = Array.isArray(proof?.connections) && proof.connections.length > 0
      ? proof.connections.filter((c) => c && typeof c === 'object')
      : null;
    const hasConns = Boolean(conns && conns.length > 0);
    const proofRole = proof ? String(proof.title || proof.role || '').trim() : '';

    const meta = getNodeDeviceMeta(node);
    const showDevPill = !isPassive && meta.deviceCount > 1;
    const renderDevPill = showDevPill && w >= 54;
    const showSetupDot = !isPassive && meta.needsConnectionSetup;
    const deviceNames = meta.assignedDevices.length > 0
      ? meta.assignedDevices.map((d) => {
        const proto = d.protocol ? ` (${d.protocol})` : '';
        return `${d.name || d.id}${proto}`;
      })
      : meta.deviceIds;
    const devTooltip = deviceNames.length > 0
      ? `${meta.deviceCount} device${meta.deviceCount === 1 ? '' : 's'}: ${deviceNames.join(', ')}`
      : '';

    dom.lblBg.setAttribute('y', String(h + 5));
    dom.lblBg.setAttribute('width', String(w));

    let devPillW = 0;
    if (dom.devPillGroup) {
      if (dom.devPillTitle) {
        dom.devPillTitle.textContent = devTooltip;
      }
      if (renderDevPill) {
        const devLabel = `${meta.deviceCount} dev`;
        devPillW = Math.min(
          Math.max(28, Math.round(devLabel.length * 5.2 + 8)),
          Math.max(26, Math.floor(w * 0.44))
        );
        const pillX = Math.max(3, w - devPillW - 3);
        const pillY = h + 7;
        dom.devPillGroup.style.display = '';
        dom.devPillGroup.setAttribute('transform', `translate(${pillX.toFixed(1)}, ${pillY.toFixed(1)})`);
        dom.devPillRect.setAttribute('width', devPillW.toFixed(1));
        dom.devPillText.setAttribute('x', (devPillW / 2).toFixed(1));
        dom.devPillText.textContent = devLabel;
      } else {
        dom.devPillGroup.style.display = 'none';
      }
    }

    if (dom.setupDot) {
      if (showSetupDot) {
        dom.setupDot.style.display = '';
        dom.setupDot.setAttribute('cx', '8');
        dom.setupDot.setAttribute('cy', (h + 13.5).toFixed(1));
      } else {
        dom.setupDot.style.display = 'none';
      }
    }

    // Compact WinCC/ISA-101 Canvas Label: render ONLY the short Tag ID on canvas (never long PLC/protocol/slave strings!)
    const leftPad = showSetupDot ? 15 : 4;
    const rightPad = renderDevPill ? devPillW + 6 : 4;
    const availW = Math.max(20, w - leftPad - rightPad);
    dom.devPillW = devPillW;
    dom.labelAvailW = availW;

    const fullLabel = String(node?.label || dom.comp?.name || dom.nodeId || '');
    const compactTag = extractCompactTagId(fullLabel, dom.nodeId || '');
    dom.lblText.setAttribute('x', (leftPad + availW / 2).toFixed(1));
    dom.lblText.setAttribute('y', (h + 16.5).toFixed(1));
    dom.lblText.textContent = compactTag;

    // Never render verbose PLC driver/protocol/slave proof plates or giant native SVG <title> tooltips
    // directly on the 2D canvas. All rich communication proof details appear in the compact 3D-style
    // 2D hover popup card and click Faceplate popup.
    if (dom.proofPlateGroup) {
      dom.proofPlateGroup.style.display = 'none';
    }
    if (dom.nodeTitle && dom.nodeTitle.parentNode) {
      dom.nodeTitle.parentNode.removeChild(dom.nodeTitle);
      dom.nodeTitle = null;
    }
  }

  function syncAllNodeLabelPlates() {
    if (disposed) return;
    for (const [nodeId, dom] of nodeDomMap.entries()) {
      const node = store.getNode(nodeId);
      if (node) updateNodeLabelPlate(dom, node);
    }
    applyZoomAdaptiveLabelSizing();
  }

  function applyNodePreview2D(nodeId, pos2d) {
    const dom = nodeDomMap.get(nodeId);
    if (!dom || !pos2d) return;
    const x = (Number(pos2d.x) || 0) + currentProjectionOffset.dx;
    const y = (Number(pos2d.y) || 0) + currentProjectionOffset.dy;
    const w = Math.max(20, Number(pos2d.width) || dom.width || 120);
    const h = Math.max(20, Number(pos2d.height) || dom.height || 90);
    const rot = Number(pos2d.rotation) || 0;

    projectedNodePosMap.set(nodeId, { x, y, width: w, height: h, rotation: rot });
    dom.group.setAttribute('transform', `translate(${x}, ${y}) rotate(${rot}, ${w / 2}, ${h / 2})`);
    if (w !== dom.width || h !== dom.height) {
      dom.width = w;
      dom.height = h;
      dom.frame.setAttribute('width', String(w + 8));
      dom.frame.setAttribute('height', String(h + 8));
      dom.svgHolder.setAttribute('width', String(w));
      dom.svgHolder.setAttribute('height', String(h));
      updateNodeLabelPlate(dom, store.getNode(nodeId));
      applyZoomAdaptiveLabelSizing();
      if (dom.qualPillGroup) {
        dom.qualPillGroup.setAttribute('transform', `translate(${Math.max(0, w - 42)}, -6)`);
      }
      if (dom.lastBadgeState) {
        renderBadgeStack(dom, dom.lastBadgeState);
      }
    }
    updateConnectedEdgesForNode(nodeId, { ignoreWaypoints: true, previewPos2d: { x, y, width: w, height: h, rotation: rot } });
  }

  function handlePortClick(ev, node, comp, port) {
    ev.stopPropagation();
    if (store.state.studioMode === 'live') return;

    const worldPt = computePortWorldPos(node, comp, port.portKey, getRenderedPos2d(node));
    const draft = store.state.connectDraft;
    if (!draft) {
      store.setConnectDraft({
        fromNodeId: node.nodeId,
        fromPortKey: port.portKey,
        medium: normalizePortMediumToEdgeMedium(port.medium),
        x: worldPt.x,
        y: worldPt.y,
      });
      return;
    }

    if (draft.fromNodeId === node.nodeId && draft.fromPortKey === port.portKey) {
      store.setConnectDraft(null);
      return;
    }

    const fromNodeId = draft.fromNodeId;
    const fromPortKey = draft.fromPortKey;
    const medium = draft.medium || normalizePortMediumToEdgeMedium(port.medium);
    store.setConnectDraft(null);

    if (fromNodeId === node.nodeId) return;
    actions.addEdge({
      fromNodeId,
      fromPortKey,
      toNodeId: node.nodeId,
      toPortKey: port.portKey,
      medium,
    });
  }

  function renderScene() {
    if (disposed) return;
    hideHoverCard();
    applyIsaProfileStyling();
    nodesLayer.replaceChildren();
    nodeDomMap.clear();
    rpmNodes.clear();
    patchedPartsByNode.clear();
    projectedNodePosMap.clear();
    projectedEdgeWaypointsMap.clear();
    currentProjectionOffset = { dx: 0, dy: 0 };

    const visibleNodes = store.getVisibleNodes();
    const isLive = store.state.studioMode === 'live';
    const activeZoneId = store.state.activeZoneId || 'main';
    const sceneId = store.state.scene?.id || null;
    const isZonePage = Boolean(activeZoneId && activeZoneId !== 'main');

    // Clear latched zone origin when returning to Main View or loading a brand new scene
    if (!isZonePage || latchedZoneSceneId !== sceneId) {
      latchedZoneOriginId = null;
      latchedZoneSceneId = sceneId;
      latchedZoneHadNodes = false;
      latchedZoneOffset = { dx: 0, dy: 0 };
    }

    // Non-mutating (0, 0) local origin projection when authoring/viewing an individual Zone Page.
    // Recompute projection offset ONLY on zone entry, empty->non-empty transition, or explicit Fit,
    // never on every individual node drop inside the same zone (prevents solo/leftmost rubber-banding).
    let nodesToRender = visibleNodes;
    if (isZonePage) {
      if (visibleNodes.length === 0) {
        latchedZoneOriginId = activeZoneId;
        latchedZoneHadNodes = false;
        latchedZoneOffset = { dx: 0, dy: 0 };
        currentProjectionOffset = { dx: 0, dy: 0 };
      } else {
        const visibleIds = new Set(visibleNodes.map((n) => n.nodeId));
        const zoneEdges = (store.state.scene?.edges || []).filter(
          (e) => visibleIds.has(e.fromNodeId) && visibleIds.has(e.toNodeId)
        );
        if (latchedZoneOriginId !== activeZoneId || !latchedZoneHadNodes) {
          const projected = projectZoneNodesToLocalOrigin(visibleNodes, zoneEdges);
          latchedZoneOriginId = activeZoneId;
          latchedZoneHadNodes = true;
          latchedZoneOffset = projected.offset2d
            ? { dx: Number(projected.offset2d.dx) || 0, dy: Number(projected.offset2d.dy) || 0 }
            : { dx: 0, dy: 0 };
        }
        const { dx, dy } = latchedZoneOffset;
        currentProjectionOffset = { dx, dy };
        nodesToRender = visibleNodes.map((n) => {
          if (!n?.pos2d || typeof n.pos2d !== 'object') return n;
          const projPos2d = {
            ...n.pos2d,
            x: (Number(n.pos2d.x) || 0) + dx,
            y: (Number(n.pos2d.y) || 0) + dy,
          };
          if (n.nodeId) projectedNodePosMap.set(n.nodeId, projPos2d);
          return { ...n, pos2d: projPos2d };
        });
        for (const e of zoneEdges) {
          if (!e?.edgeId || !Array.isArray(e.waypoints2d)) continue;
          const shiftedWps = e.waypoints2d.map((pt) => {
            if (Array.isArray(pt) && pt.length >= 2) {
              return [(Number(pt[0]) || 0) + dx, (Number(pt[1]) || 0) + dy];
            }
            if (pt && typeof pt === 'object' && pt.x !== undefined && pt.y !== undefined) {
              return { ...pt, x: (Number(pt.x) || 0) + dx, y: (Number(pt.y) || 0) + dy };
            }
            return pt;
          });
          projectedEdgeWaypointsMap.set(e.edgeId, shiftedWps);
        }
      }
    }

    for (const node of nodesToRender) {
      const comp = store.getComponent(node.componentId);
      const x = Number(node.pos2d?.x) || 0;
      const y = Number(node.pos2d?.y) || 0;
      const w = Number(node.pos2d?.width) || Number(comp?.defaultWidth) || 120;
      const h = Number(node.pos2d?.height) || Number(comp?.defaultHeight) || 90;
      const rot = Number(node.pos2d?.rotation) || 0;
      const isSelected = store.state.selectedNodeId === node.nodeId;

      const g = elSvg('g', {
        class: `ds-node-group${isSelected ? ' selected' : ''}${node.locked ? ' locked' : ''}${isLive ? ' live-mode' : ''}`,
        'data-node-id': node.nodeId,
        transform: `translate(${x}, ${y}) rotate(${rot}, ${w / 2}, ${h / 2})`,
      });

      const frame = elSvg('rect', {
        class: 'ds-node-frame',
        x: -4,
        y: -4,
        width: w + 8,
        height: h + 8,
        rx: 4,
      });
      g.appendChild(frame);

      // Nested SVG holder for the component symbol
      const svgHolder = elSvg('svg', {
        x: 0,
        y: 0,
        width: w,
        height: h,
        viewBox: `0 0 ${w} ${h}`,
        overflow: 'visible',
      });
      svgHolder.appendChild(renderFallbackSymbol(w, h, comp));
      g.appendChild(svgHolder);

      const url2d = resolveAssetUrl(comp?.assets?.['2d']);
      if (url2d) {
        fetchSvgTemplate(url2d).then((tpl) => {
          if (disposed || !tpl || !svgHolder.isConnected) return;
          svgHolder.setAttribute('viewBox', tpl.viewBox);
          svgHolder.replaceChildren();
          for (const child of Array.from(tpl.templateEl.childNodes)) {
            svgHolder.appendChild(document.importNode(child, true));
          }
          svgHolder.querySelectorAll('title').forEach((t) => t.remove());
          patchedPartsByNode.delete(node.nodeId);
          const evalState = store.state.evaluatedNodes?.get?.(node.nodeId);
          if (evalState) {
            patchSingleEvaluatedNode(node.nodeId, evalState);
          } else {
            patchSingleNodeFallback(node.nodeId);
          }
        });
      }

      // Label plate beneath component
      const lblBg = elSvg('rect', {
        x: 0,
        y: h + 5,
        width: w,
        height: 17,
        rx: 2,
        fill: 'var(--bg-elevated)',
        stroke: isSelected ? 'var(--flow-cyan)' : 'var(--border-subtle)',
        'stroke-width': 1,
      });
      const lblText = elSvg('text', {
        x: w / 2,
        y: h + 16.5,
        'text-anchor': 'middle',
        fill: 'var(--text-primary)',
        'font-size': 10,
        'font-weight': 600,
        'font-family': 'var(--font-sans)',
      });
      lblText.textContent = (node.label || comp?.name || node.nodeId).slice(0, 22);

      // Connection-setup warning dot (shown when any assigned device has needsConnectionSetup === true)
      const setupDot = elSvg('circle', {
        class: 'ds-label-setup-dot',
        cx: 8,
        cy: (h + 13.5).toFixed(1),
        r: 3.2,
        fill: '#f59e0b',
        stroke: 'var(--bg-elevated)',
        'stroke-width': 0.8,
        style: 'display:none;',
      });

      // Compact multi-device count pill (shown when node.deviceIds.length > 1)
      const devPillGroup = elSvg('g', {
        class: 'ds-label-dev-pill',
        style: 'display:none;',
      });
      const devPillRect = elSvg('rect', {
        x: 0,
        y: 0,
        width: 32,
        height: 13,
        rx: 6.5,
        fill: 'var(--bg-panel)',
        stroke: 'var(--flow-cyan-border)',
        'stroke-width': 0.8,
      });
      const devPillText = elSvg('text', {
        x: 16,
        y: 9.2,
        'text-anchor': 'middle',
        fill: 'var(--flow-cyan)',
        'font-size': 7.8,
        'font-weight': 700,
        'font-family': 'var(--font-mono)',
      });
      const devPillTitle = null;
      devPillGroup.appendChild(devPillRect);
      devPillGroup.appendChild(devPillText);

      g.appendChild(lblBg);
      g.appendChild(lblText);
      g.appendChild(setupDot);
      g.appendChild(devPillGroup);

      // Multi-badge stack group above component (populated cleanly via createElementNS + textContent)
      const badgeStack = elSvg('g', { class: 'ds-badge-stack' });
      g.appendChild(badgeStack);

      // ISA-101 BAD / STALE Quality Pill (top-right corner)
      const qualPillGroup = elSvg('g', {
        class: 'ds-qual-pill-svg',
        transform: `translate(${Math.max(0, w - 42)}, -6)`,
        style: 'display:none;',
      });
      const qualPillRect = elSvg('rect', {
        x: 0,
        y: 0,
        width: 44,
        height: 14,
        rx: 2,
        fill: '#a855f7',
        stroke: '#ffffff',
        'stroke-width': 0.8,
      });
      const qualPillText = elSvg('text', {
        x: 22,
        y: 10,
        'text-anchor': 'middle',
        fill: '#ffffff',
        'font-size': 8.5,
        'font-weight': 800,
        'font-family': 'var(--font-mono)',
      });
      qualPillGroup.appendChild(qualPillRect);
      qualPillGroup.appendChild(qualPillText);
      g.appendChild(qualPillGroup);

      // Port pins (interactive in edit mode)
      if (!isLive) {
        const ports = comp?.ports?.length ? comp.ports : getDefaultPorts(w, h);
        const baseW = Number(comp?.defaultWidth) || w || 120;
        const baseH = Number(comp?.defaultHeight) || h || 90;
        for (const port of ports) {
          const px = port.position2d ? (Number(port.position2d.x) / baseW) * w : (port.direction === 'out' ? w : 0);
          const py = port.position2d ? (Number(port.position2d.y) / baseH) * h : h / 2;
          const med = normalizePortMediumToEdgeMedium(port.medium);
          const pColor = getEdgeStrokeColor(med);
          const isDraftSrc =
            store.state.connectDraft?.fromNodeId === node.nodeId &&
            store.state.connectDraft?.fromPortKey === port.portKey;
          const pin = elSvg('circle', {
            class: `ds-port-pin${isDraftSrc ? ' active-source' : ''}`,
            cx: px,
            cy: py,
            r: 5.2,
            fill: pColor,
            stroke: 'var(--bg-canvas)',
            'stroke-width': 1.6,
            'data-port-key': port.portKey,
          });
          const titleEl = elSvg('title');
          titleEl.textContent = `${port.label || port.portKey} (${port.direction || 'io'} · ${port.medium || 'fluid'}) — Click to connect`;
          pin.appendChild(titleEl);
          pin.addEventListener('pointerdown', (ev) => ev.stopPropagation());
          pin.addEventListener('click', (ev) => handlePortClick(ev, node, comp, port));
          g.appendChild(pin);
        }
      }

      // Hover popup card (compact 3D-style equipment info card)
      g.addEventListener('pointerenter', () => {
        if (disposed || nodeDrag || panDrag) return;
        hoveredNodeId = node.nodeId;
        renderHoverCard(node.nodeId);
      });
      g.addEventListener('pointerleave', () => {
        if (hoveredNodeId === node.nodeId) {
          hideHoverCard();
        }
      });

      // Pointer drag & click selection
      g.addEventListener('pointerdown', (ev) => {
        hideHoverCard();
        if (ev.button !== 0) return;
        if (panMode || spaceHeld) return;
        ev.stopPropagation();

        // In Live / Operator mode (Go/Run & .EXE), allow smooth drag-pan starting even on top of
        // a zoomed-in component (>= 5px movement pans); a clean tap (< 5px) still opens the Faceplate.
        if (store.state.studioMode === 'live') {
          ev.preventDefault();
          beginPanDrag(ev, { pendingLiveNodeId: node.nodeId });
          return;
        }

        store.setSelection({ nodeId: node.nodeId });
        if (node.locked) return;

        const worldPt = clientToWorld(ev.clientX, ev.clientY);
        const latestNode = store.getNode(node.nodeId) || node;
        const curW = Number(latestNode.pos2d?.width) || w;
        const curH = Number(latestNode.pos2d?.height) || h;
        const curRot = Number(latestNode.pos2d?.rotation) || rot;
        const curStoredX = Number(latestNode.pos2d?.x) || 0;
        const curStoredY = Number(latestNode.pos2d?.y) || 0;
        const projOff = { dx: currentProjectionOffset.dx, dy: currentProjectionOffset.dy };

        nodeDrag = {
          nodeId: node.nodeId,
          comp,
          startWorld: worldPt,
          origPos2d: { ...latestNode.pos2d, x: curStoredX, y: curStoredY, width: curW, height: curH, rotation: curRot },
          origTransform3d: JSON.parse(JSON.stringify(latestNode.transform3d || { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] })),
          projOffset: projOff,
          curX: curStoredX,
          curY: curStoredY,
          moved: false,
          el: g,
        };
        g.classList.add('dragging');
        svgEl.setPointerCapture?.(ev.pointerId);
      });

      nodesLayer.appendChild(g);
      const domEntry = {
        nodeId: node.nodeId,
        group: g,
        frame,
        svgHolder,
        lblBg,
        lblText,
        setupDot,
        devPillGroup,
        devPillRect,
        devPillText,
        devPillTitle,
        badgeStack,
        qualPillGroup,
        qualPillRect,
        qualPillText,
        width: w,
        height: h,
        comp,
        flowActive: false,
        lastBadgeState: null,
      };
      updateNodeLabelPlate(domEntry, node);
      nodeDomMap.set(node.nodeId, domEntry);
    }

    renderZoneFramingStrips();
    renderEdgesOnly();
    applyZoomAdaptiveLabelSizing({ force: true });
    if (store.state.evaluatedNodes instanceof Map && store.state.evaluatedNodes.size > 0) {
      patchEvaluatedNodes(store.state.evaluatedNodes);
    } else {
      patchLiveTags(store.state.liveValues);
    }
  }

  function findPartElement(svgHolder, partKey, comp) {
    if (!svgHolder) return null;
    if (partKey) {
      const compPart = comp?.parts?.find(
        (p) => p.partKey === partKey || p.svgElementId === partKey || p.targetNode === partKey
      );
      const ids = [
        compPart?.svgElementId,
        partKey,
        `part-${partKey}`,
        `part-${partKey.replace(/_/g, '-')}`,
      ].filter(Boolean);
      for (const id of ids) {
        try {
          const found = svgHolder.querySelector(`[id="${CSS.escape(id)}"]`);
          if (found) return found;
        } catch {
          // ignore malformed selector
        }
      }
    }
    return svgHolder.querySelector('[id^="part-"]') || svgHolder.firstElementChild;
  }

  function renderBadgeStack(dom, evalState) {
    dom.badgeStack.replaceChildren();
    dom.lastBadgeState = evalState || null;

    // Render ONLY the single most important telemetry tag above the component as a detached pillow pill;
    // all bound tags remain accessible inside the Inspector, Hover Card, and Live Popup Faceplate.
    const primaryBadge = selectPrimaryComponentBadge(evalState);
    if (!primaryBadge) return;

    const w = Math.max(20, Number(dom.width) || 120);
    const centerX = w / 2;
    const zoom = Math.max(ZOOM_MIN, Number(view.zoom) || 1);
    const minFloor = Number(store.state.displayProfile?.minReadableFontPx) || 10.5;
    const desiredFontPx = Math.min(22, Math.max(minFloor, 11 / zoom));
    const maxPillW = Math.max(w, Math.min(w + 22, 164));

    const textStr = formatPrimaryBadgeText(primaryBadge, { includeLabel: true, maxLabelChars: 8 });
    const maxChars = Math.max(10, Math.floor((maxPillW - 18) / 5.8));
    const clipped = textStr.length > maxChars
      ? `${textStr.slice(0, Math.max(1, maxChars - 1))}…`
      : textStr;

    const textLen = Math.max(3, clipped.length);
    const pillW = Math.min(
      maxPillW,
      Math.max(Math.min(w, 64), Math.round(textLen * 7.6 + 22))
    );
    const availW = Math.max(20, pillW - 16);
    const widthCapPx = Math.max(9.5, (availW / textLen) * 1.56);
    const effectiveFontPx = Math.min(desiredFontPx, Math.min(20, widthCapPx));
    const pillH = Math.max(19, Math.round(effectiveFontPx * 1.72));
    // Maintain clear vertical distance above the component frame so the pillow pill never touches it
    const clearanceAboveFrame = 10;
    const yTop = -clearanceAboveFrame - pillH;
    const pillowRadius = (pillH / 2).toFixed(1);

    const isLight = isLightTheme();
    const qual = String(primaryBadge?.quality || 'GOOD').toUpperCase();
    const strokeColor = qual === 'BAD'
      ? (isLight ? '#9333ea' : '#a855f7')
      : qual === 'STALE'
        ? (isLight ? '#d97706' : '#f59e0b')
        : (primaryBadge?.color || 'var(--border-subtle)');
    const textFill = qual === 'BAD'
      ? (isLight ? '#6b21a8' : '#e9d5ff')
      : qual === 'STALE'
        ? (isLight ? '#92400e' : '#fde68a')
        : (primaryBadge?.color || 'var(--text-primary)');

    const pillGroup = elSvg('g', { class: 'ds-badge-pill' });

    const rect = elSvg('rect', {
      x: (centerX - pillW / 2).toFixed(1),
      y: yTop.toFixed(1),
      width: pillW.toFixed(1),
      height: String(pillH),
      rx: pillowRadius,
      ry: pillowRadius,
      fill: 'var(--bg-elevated)',
      stroke: strokeColor,
      'stroke-width': qual === 'GOOD' ? 1.15 : 1.5,
    });
    const txt = elSvg('text', {
      x: centerX.toFixed(1),
      y: (yTop + pillH * 0.69).toFixed(1),
      'text-anchor': 'middle',
      fill: textFill,
      'font-size': effectiveFontPx.toFixed(1),
      'font-weight': 700,
      'font-family': 'var(--font-mono)',
    });
    txt.textContent = clipped;
    pillGroup.appendChild(rect);
    pillGroup.appendChild(txt);
    dom.badgeStack.appendChild(pillGroup);
  }

  function applyQualityIndicator(dom, qualityState) {
    const q = String(qualityState || 'GOOD').toUpperCase();
    const isBad = q === 'BAD';
    const isStale = q === 'STALE';

    dom.lastQualityState = q;
    dom.group.classList.toggle('ds-quality-bad', isBad);
    dom.group.classList.toggle('ds-quality-stale', isStale);

    if (isBad || isStale) {
      const color = isBad ? '#a855f7' : '#f59e0b';
      dom.frame.style.stroke = color;
      dom.frame.style.strokeWidth = '2.2';
      dom.frame.style.strokeDasharray = isBad ? '5 3' : '3 3';
    } else {
      dom.frame.style.stroke = '';
      dom.frame.style.strokeWidth = '';
      dom.frame.style.strokeDasharray = '';
    }
    // Keep top-right BAD/STALE corner box hidden: live value badges and dashed frame already
    // communicate quality without duplicating status clutter above the component.
    if (dom.qualPillGroup) {
      dom.qualPillGroup.style.display = 'none';
    }
  }

  function resetPartToBase2D(nodeId, partKey, dom) {
    rpmNodes.delete(`${nodeId}:${partKey}`);
    const targetEl = partKey === '__node__'
      ? findPartElement(dom.svgHolder, '', dom.comp)
      : findPartElement(dom.svgHolder, partKey, dom.comp);
    if (!targetEl) return;

    targetEl.classList.remove('ds-alarm-blink', 'ds-flow-anim');
    targetEl.style.animationDuration = '';
    targetEl.style.display = '';
    targetEl.style.opacity = '';
    if (targetEl.dataset.dsFlowAddedDash === '1') {
      targetEl.removeAttribute('stroke-dasharray');
      delete targetEl.dataset.dsFlowAddedDash;
    }

    restorePartPaint(targetEl, null, dom.svgHolder);

    const restoreSnapEl = (el) => {
      if (!el || el.dataset.dsOrigSnap !== '1') return;
      const origOpacity = el.dataset.dsOrigOpacity;
      if (origOpacity === '__unset__') el.removeAttribute('opacity');
      else if (origOpacity !== undefined) el.setAttribute('opacity', origOpacity);
      if (el.dataset.dsOrigDasharray === '__unset__') el.removeAttribute('stroke-dasharray');
      else if (el.dataset.dsOrigDasharray !== undefined) el.setAttribute('stroke-dasharray', el.dataset.dsOrigDasharray);
      if (el.dataset.dsOrigDashoffset === '__unset__') el.removeAttribute('stroke-dashoffset');
      else if (el.dataset.dsOrigDashoffset !== undefined) el.setAttribute('stroke-dashoffset', el.dataset.dsOrigDashoffset);
    };

    for (const el of getPaintTargets(targetEl)) {
      restoreSnapEl(el);
    }
    restoreSnapEl(targetEl);

    // Restore snapshotted liquid-fill geometry (width / height / y / arc)
    const tag = String(targetEl.localName || targetEl.tagName || '').toLowerCase();
    const rectEl = tag === 'rect' ? targetEl : targetEl.querySelector('rect');
    if (rectEl) {
      if (rectEl.dataset.origWidth !== undefined) rectEl.setAttribute('width', rectEl.dataset.origWidth);
      if (rectEl.dataset.origHeight !== undefined) rectEl.setAttribute('height', rectEl.dataset.origHeight);
      if (rectEl.dataset.origY !== undefined) rectEl.setAttribute('y', rectEl.dataset.origY);
      restorePartPaint(rectEl);
      restoreSnapEl(rectEl);
    }
    const arcEl = tag === 'g' ? targetEl.querySelector('path, circle, ellipse') : targetEl;
    if (arcEl && arcEl.dataset.dsOrigPathLen !== undefined) {
      restorePartPaint(arcEl);
      restoreSnapEl(arcEl);
    }

    // Restore base transform
    if (targetEl.dataset.dsOrigSnap === '1') {
      const baseTransform = targetEl.dataset.dsOrigTransform || '';
      if (baseTransform) targetEl.setAttribute('transform', baseTransform);
      else targetEl.removeAttribute('transform');
    }
    delete targetEl.dataset.dsHadDynamicTransform;
  }

  function applyPartPatch2D(nodeId, partKey, patch, dom) {
    if (!patch || typeof patch !== 'object') return false;
    const targetEl = partKey === '__node__'
      ? findPartElement(dom.svgHolder, '', dom.comp)
      : findPartElement(dom.svgHolder, partKey, dom.comp);
    if (!targetEl) return Boolean(patch.flowAnimate?.active);

    snapshotOrigPaint(targetEl);
    const rpmKey = `${nodeId}:${partKey}`;
    let flowActive = false;

    // 1. Visibility toggle (restore visible if previously hidden and no longer hidden)
    if (patch.visible !== undefined) {
      targetEl.style.display = patch.visible === false ? 'none' : '';
      targetEl.style.opacity = patch.visible === false ? '0' : '';
    } else if (targetEl.style.display === 'none') {
      targetEl.style.display = '';
      targetEl.style.opacity = '';
    }

    // 2. Color state (handles fill AND stroke-only elements like transformer coils!)
    if (patch.color) {
      applyPartPaint(targetEl, patch.color, dom.svgHolder);
    }

    // 3. Alarm blink (defense-in-depth: only apply when alarmBlink is explicitly active or explicitly cleared with severity)
    const hasAlarmBlink = patch.alarmBlink != null && (patch.alarmBlink.active === true || patch.alarmBlink.severity != null);
    if (hasAlarmBlink) {
      if (patch.alarmBlink.active === true) {
        targetEl.classList.add('ds-alarm-blink');
        if (patch.alarmBlink.rateHz && patch.alarmBlink.rateHz > 0) {
          targetEl.style.animationDuration = `${(1 / patch.alarmBlink.rateHz).toFixed(2)}s`;
        }
        applyPartPaint(targetEl, patch.alarmBlink.color || 'var(--alarm-crit)', dom.svgHolder);
      } else {
        targetEl.classList.remove('ds-alarm-blink');
        targetEl.style.animationDuration = '';
        if (patch.color) {
          applyPartPaint(targetEl, patch.color, dom.svgHolder);
        } else if (patch.alarmBlink.fallbackColor) {
          applyPartPaint(targetEl, patch.alarmBlink.fallbackColor, dom.svgHolder);
        } else {
          restorePartPaint(targetEl, null, dom.svgHolder);
        }
      }
    } else if (targetEl.classList.contains('ds-alarm-blink')) {
      targetEl.classList.remove('ds-alarm-blink');
      targetEl.style.animationDuration = '';
    }

    // 4. Liquid fill (vertical, horizontal, arc)
    if (patch.liquidFill) {
      applyLiquidFill2D(targetEl, patch.liquidFill);
    }

    // 5. Text display
    if (patch.textDisplay) {
      const txtEl = String(targetEl.tagName || '').toLowerCase() === 'text' || String(targetEl.tagName || '').toLowerCase() === 'tspan'
        ? targetEl
        : targetEl.querySelector('text, tspan');
      if (txtEl) {
        txtEl.textContent = String(patch.textDisplay.text ?? '');
        if (patch.textDisplay.color) txtEl.setAttribute('fill', patch.textDisplay.color);
      }
    }

    // 6. Flow animate on part
    if (patch.flowAnimate !== undefined) {
      const active = Boolean(patch.flowAnimate.active);
      flowActive = active;
      targetEl.classList.toggle('ds-flow-anim', active);
      if (active) {
        if (!targetEl.hasAttribute('stroke-dasharray')) {
          targetEl.dataset.dsFlowAddedDash = '1';
          targetEl.setAttribute('stroke-dasharray', '6 5');
        }
      } else if (targetEl.dataset.dsFlowAddedDash === '1') {
        targetEl.removeAttribute('stroke-dasharray');
        delete targetEl.dataset.dsFlowAddedDash;
      }
    } else if (targetEl.classList.contains('ds-flow-anim')) {
      targetEl.classList.remove('ds-flow-anim');
      if (targetEl.dataset.dsFlowAddedDash === '1') {
        targetEl.removeAttribute('stroke-dasharray');
        delete targetEl.dataset.dsFlowAddedDash;
      }
    }

    // 7. Continuous Rotation (rotate_rpm) vs Static Geometric Transforms (translate, scale, rotate_angle)
    const transforms = [];
    const baseTransform = targetEl.dataset.dsOrigTransform || '';
    if (baseTransform) transforms.push(baseTransform);

    const hasStaticTransform = Boolean(patch.translate || patch.scale || patch.rotateAngle);
    const bbox = (hasStaticTransform || patch.rotateRpm) ? getCachedBBoxCenter(targetEl) : null;

    if (patch.translate) {
      const axis = String(patch.translate.axis || 'y').toLowerCase();
      const span = Math.abs((patch.translate.maxOffset ?? 1) - (patch.translate.minOffset ?? 0));
      // Small meter ranges (<= 3) map smoothly onto 2D SVG pixels (~18px/m); larger values apply directly as px
      const pxScale = span > 0 && span <= 3 ? 18 : 1;
      const offsetPx = (Number(patch.translate.offset) || 0) * pxScale;
      const dx = axis === 'x' ? offsetPx : 0;
      // Positive Y in engineering/3D lifts stem upward (-Y in SVG)
      const dy = axis === 'y' ? -offsetPx : 0;
      transforms.push(`translate(${dx.toFixed(1)}, ${dy.toFixed(1)})`);
    }

    if (patch.scale && bbox && bbox.valid) {
      const axis = String(patch.scale.axis || 'all').toLowerCase();
      const f = Math.max(0.05, Math.min(5, Number(patch.scale.factor) || 1));
      const sx = axis === 'x' || axis === 'all' ? f : 1;
      const sy = axis === 'y' || axis === 'all' ? f : 1;
      transforms.push(
        `translate(${bbox.cx.toFixed(1)}, ${bbox.cy.toFixed(1)}) scale(${sx.toFixed(3)}, ${sy.toFixed(3)}) translate(${(-bbox.cx).toFixed(1)}, ${(-bbox.cy).toFixed(1)})`
      );
    }

    if (patch.rotateAngle && bbox && bbox.valid) {
      const deg = Number(patch.rotateAngle.angleDeg) || 0;
      transforms.push(`rotate(${deg.toFixed(1)} ${bbox.cx.toFixed(1)} ${bbox.cy.toFixed(1)})`);
    }

    if (patch.rotateRpm && bbox) {
      const rpm = Number(patch.rotateRpm.rpm) || 0;
      if (Math.abs(rpm) > 0.01) {
        const prev = rpmNodes.get(rpmKey);
        const clamped = Math.sign(rpm) * Math.min(360, Math.max(18, Math.abs(rpm)));
        rpmNodes.set(rpmKey, {
          el: targetEl,
          cx: bbox.cx,
          cy: bbox.cy,
          pivotPending: !bbox.valid,
          angle: prev?.angle || 0,
          rpm: clamped,
          baseTransform: transforms.join(' '),
        });
        ensureRpmLoop();
      } else {
        rpmNodes.delete(rpmKey);
        if (transforms.length > 0) targetEl.setAttribute('transform', transforms.join(' '));
        else targetEl.removeAttribute('transform');
      }
    } else {
      rpmNodes.delete(rpmKey);
      if (hasStaticTransform) {
        targetEl.setAttribute('transform', transforms.join(' '));
      } else if (targetEl.dataset.dsHadDynamicTransform === '1') {
        if (baseTransform) targetEl.setAttribute('transform', baseTransform);
        else targetEl.removeAttribute('transform');
        delete targetEl.dataset.dsHadDynamicTransform;
      }
      if (hasStaticTransform) {
        targetEl.dataset.dsHadDynamicTransform = '1';
      }
    }

    return flowActive;
  }

  function patchSingleEvaluatedNode(nodeId, evalState, { skipEdgeUpdate = false } = {}) {
    const dom = nodeDomMap.get(nodeId);
    if (!dom || !evalState) return;

    // 1. Quality indicator (BAD / STALE / GOOD)
    applyQualityIndicator(dom, evalState.qualityState);

    // 2. Multi-badge stack (capped at MAX_CANVAS_BADGES + compact overflow pill)
    renderBadgeStack(dom, evalState);

    // 3. Track active patched parts and reset stale overrides for parts no longer patched
    const prevPatchedParts = patchedPartsByNode.get(nodeId);
    const nextPatchedParts = new Set();
    const activeKeys = new Set();
    let nodeFlowActive = false;

    // Apply node-level style patches only when explicitly present (defense-in-depth on alarmBlink != null)
    const ns = evalState.nodeStyle || {};
    const hasNodeAlarmBlink = ns.alarmBlink != null && (ns.alarmBlink.active === true || ns.alarmBlink.severity != null);
    if (
      ns.color ||
      hasNodeAlarmBlink ||
      ns.liquidFill ||
      ns.rotateRpm ||
      ns.rotateAngle ||
      ns.translate ||
      ns.scale ||
      ns.flowAnimate ||
      ns.textDisplay ||
      ns.visible === false
    ) {
      nextPatchedParts.add('__node__');
      activeKeys.add(`${nodeId}:__node__`);
      if (applyPartPatch2D(nodeId, '__node__', ns, dom)) nodeFlowActive = true;
    }

    // Apply per-part patches
    const partPatches = evalState.partPatches || {};
    for (const [partKey, patch] of Object.entries(partPatches)) {
      nextPatchedParts.add(partKey);
      activeKeys.add(`${nodeId}:${partKey}`);
      if (applyPartPatch2D(nodeId, partKey, patch, dom)) nodeFlowActive = true;
    }

    // Restore snapshotted base SVG attributes for any previously-patched part absent from this tick
    if (prevPatchedParts && prevPatchedParts.size > 0) {
      for (const oldPartKey of prevPatchedParts) {
        if (!nextPatchedParts.has(oldPartKey)) {
          resetPartToBase2D(nodeId, oldPartKey, dom);
        }
      }
    }
    if (nextPatchedParts.size > 0) {
      patchedPartsByNode.set(nodeId, nextPatchedParts);
    } else {
      patchedPartsByNode.delete(nodeId);
    }

    // Prune any previous rpm entries on this node that are no longer active
    for (const k of Array.from(rpmNodes.keys())) {
      if (k.startsWith(`${nodeId}:`) && !activeKeys.has(k)) {
        rpmNodes.delete(k);
      }
    }

    // Node-level alarm blink class (only when activeAlarms > 0)
    const hasActiveAlarm = Array.isArray(evalState.activeAlarms) && evalState.activeAlarms.length > 0;
    dom.group.classList.toggle('ds-alarm-blink', hasActiveAlarm);
    dom.flowActive = nodeFlowActive;

    if (hoveredNodeId === nodeId) {
      renderHoverCard(nodeId);
    }

    // Sync connected edge flow if node drives flow_animate (skipped in batch loop to avoid O(N*E) thrash)
    if (!skipEdgeUpdate) {
      updateEdgeFlowAnimations();
    }
  }

  function patchEvaluatedNodes(evaluatedMap) {
    if (disposed || !evaluatedMap) return;
    const iter = evaluatedMap instanceof Map
      ? evaluatedMap.entries()
      : Object.entries(evaluatedMap);
    for (const [nodeId, evalState] of iter) {
      patchSingleEvaluatedNode(nodeId, evalState, { skipEdgeUpdate: true });
    }
    updateEdgeFlowAnimations();
  }

  // Fallback direct binding patcher when evaluatedNodes isn't populated yet
  function patchSingleNodeFallback(nodeId) {
    const dom = nodeDomMap.get(nodeId);
    if (!dom) return;
    const bindings = store.getNodeBindings(nodeId);
    if (!bindings.length) {
      renderBadgeStack(dom, {
        canvasBadges: [],
        badges: [],
        overflowBadgeCount: 0,
        hiddenTagCount: 0,
        totalBoundTagCount: 0,
      });
      applyQualityIndicator(dom, 'GOOD');
      return;
    }

    const badges = [];
    const boundTagKeys = new Set();
    let hasAlarm = false;
    let worstQual = 'GOOD';

    for (const b of bindings) {
      if (typeof b.tagKey === 'string' && b.tagKey.trim()) {
        boundTagKeys.add(b.tagKey.trim());
      }
      const entry = store.state.liveValues.get(b.tagKey);
      const val = entry?.value;
      const qual = String(entry?.quality || 'DISCONNECTED').toUpperCase();
      if (entry && qual === 'BAD') worstQual = 'BAD';
      else if (entry && (qual === 'STALE' || qual === 'UNCERTAIN') && worstQual !== 'BAD') worstQual = 'STALE';

      if (b.behaviorType === 'value_badge' || (badges.length === 0 && b.behaviorType !== 'write_command')) {
        if (entry) {
          badges.push({
            label: b.config?.label || b.roleKey || b.tagKey,
            tagKey: b.tagKey || null,
            formatted: formatTelemetryValue(entry),
            quality: qual,
            pinToCanvas: Boolean(b.config?.pinToCanvas === true),
            deviceId: String(b.config?.deviceId || '').trim(),
          });
        }
      }

      if (entry === undefined) continue;
      const targetEl = findPartElement(dom.svgHolder, b.partKey, dom.comp);
      if (!targetEl) continue;

      switch (b.behaviorType) {
        case 'color_state': {
          const active = isTagTruthy(val);
          const color = qual === 'BAD'
            ? '#a855f7'
            : active
              ? (b.config?.onColor || 'var(--status-ok)')
              : (b.config?.offColor || 'var(--equip-standby)');
          applyPartPaint(targetEl, color, dom.svgHolder);
          break;
        }
        case 'alarm_blink': {
          const active = isTagTruthy(val);
          if (active) {
            hasAlarm = true;
            targetEl.classList.add('ds-alarm-blink');
            applyPartPaint(targetEl, b.config?.color || 'var(--alarm-crit)', dom.svgHolder);
          } else {
            targetEl.classList.remove('ds-alarm-blink');
            restorePartPaint(targetEl, b.config?.fallbackColor || null, dom.svgHolder);
          }
          break;
        }
        case 'liquid_fill': {
          const min = Number(b.config?.min ?? 0);
          const max = Number(b.config?.max ?? 100);
          const ratio = Math.max(0, Math.min(1, ((Number(val) || 0) - min) / Math.max(0.001, max - min)));
          applyLiquidFill2D(targetEl, {
            ratio,
            orientation: b.config?.orientation || 'vertical',
            color: b.config?.color || null,
            quality: qual,
          });
          break;
        }
        case 'rotate_rpm': {
          const num = typeof val === 'boolean' ? (val ? 60 : 0) : (Number(val) || 0);
          const key = `${nodeId}:${b.bindingId}`;
          if (Math.abs(num) > 0.01) {
            const bbox = getCachedBBoxCenter(targetEl);
            const prev = rpmNodes.get(key);
            rpmNodes.set(key, {
              el: targetEl,
              cx: bbox.cx,
              cy: bbox.cy,
              pivotPending: !bbox.valid,
              angle: prev?.angle || 0,
              rpm: Math.sign(num) * Math.min(360, Math.max(20, Math.abs(num))),
              baseTransform: targetEl.dataset.dsOrigTransform || '',
            });
            ensureRpmLoop();
          } else {
            rpmNodes.delete(key);
          }
          break;
        }
        case 'visibility_toggle': {
          targetEl.style.display = isTagTruthy(val) ? '' : 'none';
          break;
        }
        default:
          break;
      }
    }

    const orderedFallbackBadges = [
      ...badges.filter((b) => b.pinToCanvas === true),
      ...badges.filter((b) => b.pinToCanvas !== true),
    ];
    const canvasBadges = orderedFallbackBadges.slice(0, MAX_CANVAS_BADGES);
    const overflowBadgeCount = Math.max(0, orderedFallbackBadges.length - canvasBadges.length);
    const totalBoundTagCount = boundTagKeys.size;
    const hiddenTagCount = Math.max(
      overflowBadgeCount,
      Math.max(0, totalBoundTagCount - canvasBadges.length)
    );
    renderBadgeStack(dom, {
      badges: canvasBadges,
      canvasBadges,
      allBadges: orderedFallbackBadges,
      overflowBadgeCount,
      hiddenTagCount,
      totalBoundTagCount,
    });
    applyQualityIndicator(dom, worstQual);
    dom.group.classList.toggle('ds-alarm-blink', hasAlarm);
    if (hoveredNodeId === nodeId) {
      renderHoverCard(nodeId);
    }
  }

  function updateEdgeFlowAnimations(dirtyKeys = null) {
    for (const entry of edgeDomMap.values()) {
      const flowTag = entry.edge.flowTagKey;
      const srcDom = nodeDomMap.get(entry.edge.fromNodeId);
      if (flowTag) {
        if (dirtyKeys && !dirtyKeys.has(flowTag) && !srcDom?.flowActive) continue;
        const live = store.state.liveValues.get(flowTag);
        const active = (live && isTagTruthy(live.value)) || Boolean(srcDom?.flowActive);
        entry.flowPath.setAttribute('opacity', active ? '0.88' : '0');
      } else {
        const active = Boolean(srcDom?.flowActive) || store.state.studioMode === 'live';
        entry.flowPath.setAttribute('opacity', srcDom?.flowActive ? '0.88' : active ? '0.45' : '0');
      }
    }
  }

  function is2dLoopAllowed() {
    return !disposed && store.state.viewMode !== '3d' && !document.hidden;
  }

  function ensureRpmLoop() {
    if (rpmRaf || rpmNodes.size === 0 || !is2dLoopAllowed()) return;
    let lastTs = performance.now();
    const tick = (now) => {
      rpmRaf = 0;
      if (rpmNodes.size === 0 || !is2dLoopAllowed()) return;
      const dt = Math.min(0.1, (now - lastTs) / 1000);
      lastTs = now;
      for (const [k, item] of rpmNodes.entries()) {
        if (!item.el.isConnected) {
          rpmNodes.delete(k);
          continue;
        }
        if (item.pivotPending) {
          const resolved = getCachedBBoxCenter(item.el);
          if (!resolved.valid) continue;
          item.cx = resolved.cx;
          item.cy = resolved.cy;
          item.pivotPending = false;
        }
        item.angle = (item.angle + item.rpm * 2.2 * dt) % 360;
        const rotStr = `rotate(${item.angle.toFixed(1)} ${item.cx.toFixed(1)} ${item.cy.toFixed(1)})`;
        const full = item.baseTransform ? `${item.baseTransform} ${rotStr}` : rotStr;
        item.el.setAttribute('transform', full);
      }
      if (rpmNodes.size > 0 && is2dLoopAllowed()) {
        rpmRaf = requestAnimationFrame(tick);
      }
    };
    rpmRaf = requestAnimationFrame(tick);
  }

  function pauseOrResumeRpmLoop() {
    if (!is2dLoopAllowed()) {
      if (rpmRaf) {
        cancelAnimationFrame(rpmRaf);
        rpmRaf = 0;
      }
    } else if (rpmNodes.size > 0) {
      ensureRpmLoop();
    }
  }

  function patchLiveTags(dirtyMap) {
    if (disposed || !store.state.scene) return;
    const dirtyKeys = dirtyMap instanceof Map ? new Set(dirtyMap.keys()) : null;

    // Only run fallback per-binding patch for nodes not already managed by evaluatedNodes
    const evaluatedMap = store.state.evaluatedNodes;
    const touchedNodes = new Set();
    for (const b of store.state.scene.bindings || []) {
      if (!dirtyKeys || dirtyKeys.has(b.tagKey)) {
        if (!evaluatedMap || !evaluatedMap.has(b.nodeId)) {
          touchedNodes.add(b.nodeId);
        }
      }
    }
    for (const nodeId of touchedNodes) {
      patchSingleNodeFallback(nodeId);
    }

    updateEdgeFlowAnimations(dirtyKeys);
  }

  // ==================== INTERACTIONS (PAN / ZOOM / DRAG / DROP) ====================
  const LIVE_PAN_CLICK_THRESHOLD_PX = 5;

  function beginPanDrag(ev, { clearSelectionOnClick = false, pendingLiveNodeId = null } = {}) {
    panDrag = {
      startX: ev.clientX,
      startY: ev.clientY,
      origX: view.x,
      origY: view.y,
      moved: false,
      clearSelectionOnClick,
      pendingLiveNodeId,
    };
    if (!pendingLiveNodeId) {
      svgEl.classList.add('panning');
    }
    try { svgEl.setPointerCapture?.(ev.pointerId); } catch { /* ignore */ }
  }

  function onSvgPointerDown(ev) {
    // Allow natural background drag-panning in Live / Operator mode (Go/Run & .EXE)
    // without requiring the Pan toggle.
    const isLiveBackgroundPan = ev.button === 0 && store.state.studioMode === 'live';
    if (ev.button === 1 || panMode || spaceHeld || isLiveBackgroundPan) {
      ev.preventDefault();
      beginPanDrag(ev, {
        clearSelectionOnClick: isLiveBackgroundPan && !panMode && !spaceHeld,
      });
      return;
    }
    if (ev.button === 0) {
      if (store.state.connectDraft) {
        store.setConnectDraft(null);
      }
      store.setSelection({ nodeId: null, edgeId: null });
    }
  }

  function onSvgPointerMove(ev) {
    if (panDrag) {
      const dx = ev.clientX - panDrag.startX;
      const dy = ev.clientY - panDrag.startY;
      const threshold = panDrag.pendingLiveNodeId ? LIVE_PAN_CLICK_THRESHOLD_PX : 3;
      if (!panDrag.moved) {
        if (Math.hypot(dx, dy) < threshold) {
          return;
        }
        panDrag.moved = true;
        svgEl.classList.add('panning');
      }
      view.x = panDrag.origX + dx;
      view.y = panDrag.origY + dy;
      manualCamera = true;
      applyTransform();
      return;
    }

    if (nodeDrag) {
      const worldPt = clientToWorld(ev.clientX, ev.clientY);
      const dx = worldPt.x - nodeDrag.startWorld.x;
      const dy = worldPt.y - nodeDrag.startWorld.y;
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) nodeDrag.moved = true;
      const step = store.state.scene?.gridConfig?.size2d || 20;
      const offDx = nodeDrag.projOffset?.dx || 0;
      const offDy = nodeDrag.projOffset?.dy || 0;
      // Snap in visual projected space, then invert projection offset so stored coordinates stay exact
      const visNx = snapVal(nodeDrag.origPos2d.x + offDx + dx, step, store.state.snapToGrid);
      const visNy = snapVal(nodeDrag.origPos2d.y + offDy + dy, step, store.state.snapToGrid);
      const storedNx = Math.round((visNx - offDx) * 100) / 100;
      const storedNy = Math.round((visNy - offDy) * 100) / 100;
      nodeDrag.curX = storedNx;
      nodeDrag.curY = storedNy;

      const rot = nodeDrag.origPos2d.rotation || 0;
      const w = nodeDrag.origPos2d.width;
      const h = nodeDrag.origPos2d.height;
      nodeDrag.el.setAttribute('transform', `translate(${visNx}, ${visNy}) rotate(${rot}, ${w / 2}, ${h / 2})`);

      const node = store.getNode(nodeDrag.nodeId);
      const layer = store.getLayer(node?.layerId);
      const draftStoredPos2d = { ...nodeDrag.origPos2d, x: storedNx, y: storedNy };
      const draftVisPos2d = { ...nodeDrag.origPos2d, x: visNx, y: visNy };
      const draftTransform3d = store.state.autoSync2d3d !== false
        ? sync2dTo3d(draftStoredPos2d, nodeDrag.origTransform3d, layer?.elevationM ?? 0, nodeDrag.comp)
        : nodeDrag.origTransform3d;

      // Keep live store node.pos2d immutable during pointer drag; drive visual SVG + edge preview
      // strictly through projectedNodePosMap and previewPos2d so aborted drags never corrupt state.
      projectedNodePosMap.set(nodeDrag.nodeId, draftVisPos2d);
      if (node) {
        // Ignore stale static waypoints while dragging for clean live orthogonal routing
        updateConnectedEdgesForNode(nodeDrag.nodeId, { ignoreWaypoints: true, previewPos2d: draftVisPos2d });
      }
      store.emitNodePreviewTransform?.({
        nodeId: nodeDrag.nodeId,
        source: '2d',
        pos2d: draftStoredPos2d,
        transform3d: draftTransform3d,
      });
      return;
    }

    if (store.state.connectDraft) {
      const worldPt = clientToWorld(ev.clientX, ev.clientY);
      const d = buildOrthogonalPath(
        { x: store.state.connectDraft.x, y: store.state.connectDraft.y },
        worldPt
      );
      if (!draftLineEl) {
        draftLineEl = elSvg('path', {
          fill: 'none',
          stroke: getEdgeStrokeColor(store.state.connectDraft.medium),
          'stroke-width': 2.5,
          'stroke-dasharray': '6 4',
          'pointer-events': 'none',
        });
        draftLayer.appendChild(draftLineEl);
      }
      draftLineEl.setAttribute('d', d);
    }
  }

  function restoreDraggedNodeVisual(drag) {
    if (!drag) return;
    const offDx = drag.projOffset?.dx || 0;
    const offDy = drag.projOffset?.dy || 0;
    const origVisX = drag.origPos2d.x + offDx;
    const origVisY = drag.origPos2d.y + offDy;
    const origVisPos2d = { ...drag.origPos2d, x: origVisX, y: origVisY };
    const rot = drag.origPos2d.rotation || 0;
    const w = drag.origPos2d.width;
    const h = drag.origPos2d.height;

    drag.el.setAttribute('transform', `translate(${origVisX}, ${origVisY}) rotate(${rot}, ${w / 2}, ${h / 2})`);
    if (store.state.activeZoneId && store.state.activeZoneId !== 'main') {
      projectedNodePosMap.set(drag.nodeId, origVisPos2d);
    } else {
      projectedNodePosMap.delete(drag.nodeId);
    }
    updateConnectedEdgesForNode(drag.nodeId, { ignoreWaypoints: false, previewPos2d: origVisPos2d });
    store.emitNodePreviewTransform?.({
      nodeId: drag.nodeId,
      source: '2d',
      pos2d: drag.origPos2d,
      transform3d: drag.origTransform3d,
    });
  }

  function onSvgPointerUp(ev) {
    if (panDrag) {
      const drag = panDrag;
      panDrag = null;
      svgEl.classList.remove('panning');
      try { svgEl.releasePointerCapture?.(ev.pointerId); } catch { /* ignore */ }
      if (!drag.moved) {
        if (drag.pendingLiveNodeId) {
          store.setSelection({ nodeId: drag.pendingLiveNodeId, tab: 'faceplate' });
        } else if (drag.clearSelectionOnClick) {
          store.setSelection({ nodeId: null, edgeId: null });
        }
      }
      return;
    }
    if (nodeDrag) {
      const drag = nodeDrag;
      nodeDrag = null;
      drag.el.classList.remove('dragging');
      try { svgEl.releasePointerCapture?.(ev.pointerId); } catch { /* ignore */ }

      if (drag.moved) {
        const node = store.getNode(drag.nodeId);
        const layer = store.getLayer(node?.layerId);
        const offDx = drag.projOffset?.dx || 0;
        const offDy = drag.projOffset?.dy || 0;
        const nextPos2d = { ...drag.origPos2d, x: drag.curX, y: drag.curY };
        const nextVisPos2d = { ...nextPos2d, x: drag.curX + offDx, y: drag.curY + offDy };
        const nextTransform3d = store.state.autoSync2d3d !== false
          ? sync2dTo3d(nextPos2d, drag.origTransform3d, layer?.elevationM ?? 0, drag.comp)
          : drag.origTransform3d;

        // Clean up stale static waypoints on connected edges so pipes stay snapped cleanly
        updateConnectedEdgesForNode(drag.nodeId, {
          ignoreWaypoints: false,
          previewPos2d: nextVisPos2d,
          pruneStaleWaypoints: true,
        });

        actions.moveNode(
          drag.nodeId,
          { pos2d: drag.origPos2d, transform3d: drag.origTransform3d },
          { pos2d: nextPos2d, transform3d: nextTransform3d }
        );
      } else {
        // Sub-threshold click jitter: restore exact original visual transform & edges
        restoreDraggedNodeVisual(drag);
      }
    }
  }

  function onSvgPointerCancel(ev) {
    if (panDrag) {
      panDrag = null;
      svgEl.classList.remove('panning');
      try { svgEl.releasePointerCapture?.(ev.pointerId); } catch { /* ignore */ }
    }
    if (nodeDrag) {
      const drag = nodeDrag;
      nodeDrag = null;
      drag.el.classList.remove('dragging');
      try { svgEl.releasePointerCapture?.(ev.pointerId); } catch { /* ignore */ }
      // Drag was interrupted (e.g., touch cancel, OS dialog, focus loss) -> restore cleanly
      restoreDraggedNodeVisual(drag);
    }
  }

  function onWheel(ev) {
    ev.preventDefault();
    const rect = svgEl.getBoundingClientRect();
    const mx = ev.clientX - rect.left;
    const my = ev.clientY - rect.top;
    const factor = ev.deltaY < 0 ? 1.12 : 0.89;
    // Delegate cursor-anchored zoom math to pure viewportNav2d.js domain module.
    const next = computeAnchoredZoom(view, {
      factor,
      anchorX: mx,
      anchorY: my,
      minZoom: ZOOM_MIN,
      maxZoom: ZOOM_MAX,
    });
    view.x = next.x;
    view.y = next.y;
    view.zoom = next.zoom;
    manualCamera = true;
    applyTransform();
  }

  function onDragOver(ev) {
    if (store.state.studioMode === 'live') return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = 'copy';
    svgEl.classList.add('drop-active');
  }

  function onDragLeave() {
    svgEl.classList.remove('drop-active');
  }

  function onDrop(ev) {
    ev.preventDefault();
    svgEl.classList.remove('drop-active');
    if (store.state.studioMode === 'live') return;
    const compId = ev.dataTransfer.getData('application/x-ds-component') || ev.dataTransfer.getData('text/plain');
    if (!compId) return;
    const comp = store.getComponent(compId);
    const w = Number(comp?.defaultWidth) || 120;
    const h = Number(comp?.defaultHeight) || 90;
    const pt = clientToWorld(ev.clientX, ev.clientY);
    const step = store.state.scene?.gridConfig?.size2d || 20;
    const visX = snapVal(pt.x - w / 2, step, store.state.snapToGrid);
    const visY = snapVal(pt.y - h / 2, step, store.state.snapToGrid);
    const pos2d = {
      x: Math.round((visX - currentProjectionOffset.dx) * 100) / 100,
      y: Math.round((visY - currentProjectionOffset.dy) * 100) / 100,
      width: w,
      height: h,
      rotation: 0,
    };
    const activeZone = store.getActiveZone?.() || null;
    const targetLayerId = activeZone?.layerId
      || (store.state.activeLayerId !== 'all' ? store.state.activeLayerId : null);
    const activeLayer = store.getLayer(targetLayerId);
    const transform3d = typeof sync2dTo3d === 'function'
      ? sync2dTo3d(pos2d, null, activeLayer?.elevationM ?? 0, comp)
      : {
          position: pos2dTo3dPosition(pos2d, activeLayer?.elevationM ?? 0),
          rotation: [0, 0, 0],
          scale: [1, 1, 1],
        };
    actions.addNode({
      componentId: comp?.id || compId,
      layerId: activeLayer?.id || null,
      label: comp?.name || 'Equipment',
      pos2d,
      transform3d,
    });
  }

  function isEditableElement(el) {
    if (!el || typeof el !== 'object') return false;
    if (el.isContentEditable) return true;
    const tag = String(el.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    return Boolean(
      el.closest?.('input, textarea, select, [contenteditable="true"], [role="textbox"], [role="combobox"], [role="listbox"], [role="slider"], [role="spinbutton"]')
    );
  }

  function onKeyDown(ev) {
    const activeEl = document.activeElement;
    const isEditableTarget = isEditableElement(activeEl) || isEditableElement(ev.target);
    if (ev.key === 'Escape' && store.state.connectDraft) {
      store.setConnectDraft(null);
    }

    // Check every modal/dialog/faceplate selector used across Builder & Standalone Runtime
    // so 2D keyboard navigation never hijacks arrow/zoom keys while a popup or dialog is open.
    const isModalOpen = Boolean(
      document.querySelector(
        '.dp-modal-backdrop, .ds-modal-backdrop, .cl-modal-scrim, .ds-fp-window, .scrim.open, .ngx-ann-scrim.open, .rto-modal-scrim, .mod-rec-scrim, dialog[open]'
      )
    );
    // Match the real Walk3D classes attached by threeViewportWalkAdapter & walkControlsUi.
    const isWalk3dActive = Boolean(
      document.pointerLockElement ||
      document.querySelector('.walk3d-active, .walk3d-bar, .walk3d-pad')
    );
    // Use getBoundingClientRect() because SVGElement.clientWidth can return 0 in Firefox/WebViews.
    const svgRect = svgEl.getBoundingClientRect();
    const is2dActive = Boolean(
      !disposed &&
      svgEl.isConnected &&
      store.state.viewMode !== '3d' &&
      !(
        store.state.activeZoneId === 'main' &&
        store.state.mainViewMode === 'cards' &&
        (store.getZones?.().length || 0) > 0
      ) &&
      svgRect.width > 4 &&
      svgRect.height > 4
    );

    if (
      ev.code === 'Space' &&
      !isEditableTarget &&
      !isModalOpen &&
      !isWalk3dActive &&
      is2dActive &&
      activeEl?.tagName !== 'BUTTON'
    ) {
      spaceHeld = true;
      svgEl.classList.add('panning');
    }

    const cmd = resolveNavigationCommandFromKey({
      key: ev.key,
      code: ev.code,
      ctrlKey: ev.ctrlKey,
      metaKey: ev.metaKey,
      altKey: ev.altKey,
      shiftKey: ev.shiftKey,
      isEditableTarget,
      isModalOpen,
      isWalk3dActive,
      is2dActive,
    });
    if (!cmd) return;
    if (cmd.type === 'pan') {
      ev.preventDefault();
      panByDirection(cmd.direction, { fast: cmd.fast });
    } else if (cmd.type === 'zoom') {
      ev.preventDefault();
      zoomAtCenter(cmd.direction === 'in' ? ZOOM_STEP_FACTOR : 1 / ZOOM_STEP_FACTOR);
    } else if (cmd.type === 'fit') {
      ev.preventDefault();
      fitToPlant({ resetZoneOrigin: true });
    }
  }

  function onKeyUp(ev) {
    if (ev.code === 'Space') {
      spaceHeld = false;
      if (!panDrag) svgEl.classList.remove('panning');
    }
  }

  function onWindowBlur() {
    stopHoldPan();
    spaceHeld = false;
    if (!panDrag) svgEl.classList.remove('panning');
  }

  function onVisibilityChange() {
    if (document.hidden) {
      stopHoldPan();
      spaceHeld = false;
      if (!panDrag) svgEl.classList.remove('panning');
    }
    pauseOrResumeRpmLoop();
  }

  // On-screen D-pad press-and-hold smooth pan controller (stops cleanly on release/blur/hide/dispose).
  let holdPanTimer = 0;
  let holdPanRaf = 0;
  let holdPanDir = null;
  let holdPanBtn = null;

  function stopHoldPan() {
    if (holdPanTimer) {
      clearTimeout(holdPanTimer);
      holdPanTimer = 0;
    }
    if (holdPanRaf) {
      cancelAnimationFrame(holdPanRaf);
      holdPanRaf = 0;
    }
    if (holdPanBtn) {
      holdPanBtn.classList.remove('is-pressed');
      holdPanBtn = null;
    }
    holdPanDir = null;
  }

  function startHoldPan(dir, btn) {
    stopHoldPan();
    holdPanDir = dir;
    holdPanBtn = btn;
    btn.classList.add('is-pressed');
    // Step once immediately so single taps feel crisp and responsive.
    panByDirection(dir);
    // After 180ms hold delay, transition into smooth frame-rate-independent panning.
    holdPanTimer = setTimeout(() => {
      holdPanTimer = 0;
      if (disposed || document.hidden || holdPanDir !== dir) {
        stopHoldPan();
        return;
      }
      let lastTs = performance.now();
      const tick = (now) => {
        holdPanRaf = 0;
        if (disposed || document.hidden || holdPanDir !== dir) {
          stopHoldPan();
          return;
        }
        const dt = Math.min(0.1, Math.max(0, (now - lastTs) / 1000));
        lastTs = now;
        if (dt > 0) {
          panByDirection(dir, { stepPx: dt * 420 });
        }
        holdPanRaf = requestAnimationFrame(tick);
      };
      holdPanRaf = requestAnimationFrame(tick);
    }, 180);
  }

  const themeObs = new MutationObserver(() => {
    applyIsaProfileStyling();
    renderZoneFramingStrips();
    syncAllNodeLabelPlates();
    for (const dom of nodeDomMap.values()) {
      if (dom.lastBadgeState) renderBadgeStack(dom, dom.lastBadgeState);
    }
  });
  themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  function setPanMode(next) {
    panMode = Boolean(next);
    panBtn.classList.toggle('active', panMode);
    svgEl.classList.toggle('panning', panMode);
    notifyViewChange();
  }

  // Toolbar bindings
  panBtn.addEventListener('click', () => {
    setPanMode(!panMode);
  });
  gridBtn.addEventListener('click', () => store.toggleGrid());
  snapBtn.addEventListener('click', () => store.toggleSnap());
  container.querySelector('#ds2dZoomInBtn').addEventListener('click', () => {
    zoomAtCenter(ZOOM_STEP_FACTOR);
  });
  container.querySelector('#ds2dZoomOutBtn').addEventListener('click', () => {
    zoomAtCenter(1 / ZOOM_STEP_FACTOR);
  });
  container.querySelector('#ds2dFitBtn').addEventListener('click', () => fitToPlant({ resetZoneOrigin: true }));
  cancelConnectBtn.addEventListener('click', () => store.setConnectDraft(null));

  // On-screen D-pad bindings (single tap, press-and-hold continuous pan, and center Fit).
  if (navPadEl) {
    // Stop pointerdown propagation so tapping the D-pad never deselects nodes or starts SVG pan drag.
    navPadEl.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    navPadEl.addEventListener('click', (ev) => ev.stopPropagation());
    // Prevent Windows touch long-press from opening browser right-click context menu during hold-pan.
    navPadEl.addEventListener('contextmenu', (ev) => ev.preventDefault());

    navPadEl.querySelectorAll('[data-nav-dir]').forEach((btn) => {
      const dir = btn.getAttribute('data-nav-dir');
      btn.addEventListener('pointerdown', (ev) => {
        if (ev.pointerType === 'mouse' && ev.button !== 0) return;
        if (ev.isPrimary === false) return;
        ev.stopPropagation();
        ev.preventDefault();
        // Capture pointer so slight finger drift during touch hold never cancels continuous pan.
        try { btn.setPointerCapture?.(ev.pointerId); } catch { /* ignore */ }
        startHoldPan(dir, btn);
      });
      btn.addEventListener('pointerup', () => stopHoldPan());
      btn.addEventListener('pointercancel', () => stopHoldPan());
      btn.addEventListener('lostpointercapture', () => stopHoldPan());
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        // Only handle keyboard Enter/Space and programmatic .click() (detail === 0);
        // pointer taps are already handled cleanly on pointerdown (prevents touch double-pan).
        if (ev.detail !== 0) return;
        panByDirection(dir);
      });
    });

    const fitNavBtn = navPadEl.querySelector('[data-nav-act="fit"]');
    if (fitNavBtn) {
      fitNavBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        fitToPlant({ resetZoneOrigin: true });
      });
    }
  }

  svgEl.addEventListener('pointerdown', onSvgPointerDown);
  svgEl.addEventListener('pointermove', onSvgPointerMove);
  svgEl.addEventListener('pointerup', onSvgPointerUp);
  svgEl.addEventListener('pointercancel', onSvgPointerCancel);
  svgEl.addEventListener('pointerleave', hideHoverCard);
  svgEl.addEventListener('wheel', onWheel, { passive: false });
  svgEl.addEventListener('dragover', onDragOver);
  svgEl.addEventListener('dragleave', onDragLeave);
  svgEl.addEventListener('drop', onDrop);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onWindowBlur);
  window.addEventListener('pointerup', stopHoldPan);
  window.addEventListener('pointercancel', stopHoldPan);
  document.addEventListener('visibilitychange', onVisibilityChange);

  const unsubs = [
    store.on('scene', renderScene),
    store.on('components', renderScene),
    store.on('comm', syncAllNodeLabelPlates),
    store.on('project', syncAllNodeLabelPlates),
    store.on('selection', syncSelectionDom),
    store.on('studioMode', () => {
      updateCanvasHint();
      renderScene();
    }),
    store.on('layerFilter', renderScene),
    store.on('zoneChange', () => {
      renderScene();
      setTimeout(() => {
        if (!disposed) fitToPlant();
      }, 25);
    }),
    store.on('mainViewMode', () => {
      renderZoneFramingStrips();
      applyZoomAdaptiveLabelSizing({ force: true });
    }),
    store.on('displayProfile', () => {
      applyZoomAdaptiveLabelSizing({ force: true });
    }),
    store.on('grid', updateGridUi),
    store.on('viewMode', pauseOrResumeRpmLoop),
    store.on('nodePreviewTransform', (payload) => {
      if (disposed || !payload || payload.source !== '3d' || !payload.pos2d) return;
      applyNodePreview2D(payload.nodeId, payload.pos2d);
    }),
    store.on('connectDraft', () => {
      updateConnectBanner();
      // Update port active-source highlight without full rebuild if possible
      const draft = store.state.connectDraft;
      nodesLayer.querySelectorAll('.ds-port-pin').forEach((pin) => {
        const grp = pin.closest('.ds-node-group');
        const isSrc = Boolean(
          draft &&
          grp?.getAttribute('data-node-id') === draft.fromNodeId &&
          pin.getAttribute('data-port-key') === draft.fromPortKey
        );
        pin.classList.toggle('active-source', isSrc);
      });
    }),
  ];

  applyIsaProfileStyling();
  applyTransform();
  updateGridUi();
  updateCanvasHint();

  return {
    render: renderScene,
    fitToPlant,
    zoomIn() {
      zoomAtCenter(ZOOM_STEP_FACTOR);
    },
    zoomOut() {
      zoomAtCenter(1 / ZOOM_STEP_FACTOR);
    },
    togglePan() {
      setPanMode(!panMode);
    },
    setPanMode,
    isPanMode() {
      return panMode;
    },
    isInteracting() {
      return Boolean(nodeDrag || panDrag);
    },
    isManualCamera() {
      return manualCamera;
    },
    getViewState() {
      return {
        x: view.x,
        y: view.y,
        zoom: view.zoom,
        zoomPct: Math.round(view.zoom * 100),
        panMode,
      };
    },
    onViewChange(fn) {
      if (typeof fn !== 'function') return () => {};
      viewChangeListeners.add(fn);
      return () => viewChangeListeners.delete(fn);
    },
    refreshIsaProfile() {
      applyIsaProfileStyling();
      renderScene();
    },
    patchLiveTags,
    patchEvaluatedNodes,
    dispose() {
      disposed = true;
      hideHoverCard();
      viewChangeListeners.clear();
      stopHoldPan();
      if (rpmRaf) {
        cancelAnimationFrame(rpmRaf);
        rpmRaf = 0;
      }
      themeObs.disconnect();
      unsubs.forEach((u) => u());
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('pointerup', stopHoldPan);
      window.removeEventListener('pointercancel', stopHoldPan);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      svgEl.removeEventListener('pointerdown', onSvgPointerDown);
      svgEl.removeEventListener('pointermove', onSvgPointerMove);
      svgEl.removeEventListener('pointerup', onSvgPointerUp);
      svgEl.removeEventListener('pointercancel', onSvgPointerCancel);
      svgEl.removeEventListener('pointerleave', hideHoverCard);
      svgEl.removeEventListener('wheel', onWheel);
      svgEl.removeEventListener('dragover', onDragOver);
      svgEl.removeEventListener('dragleave', onDragLeave);
      svgEl.removeEventListener('drop', onDrop);
      nodeDomMap.clear();
      edgeDomMap.clear();
      rpmNodes.clear();
      patchedPartsByNode.clear();
    },
  };
}
