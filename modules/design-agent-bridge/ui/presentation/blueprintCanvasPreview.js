// Pure Presentation Helper — Design-Studio-Identical 2D Interactive Schematic Preview.
// Clean Layer Architecture:
//   - Presentation ONLY: zero direct HTTP/fetch logic; resolves Design Library metadata
//     exclusively via the injected `getLibraryComponent` callback.
//   - Strict XSS Hygiene: all text escaped via `escHtml()`; all 2D symbols rendered ONLY
//     inside sandboxed `<img src="...">` elements (NEVER raw `<svg>` DOM injection).
//   - Programmatic SVG namespace elements are used strictly for numeric orthogonal pipes.

import {
  assetToSafeImgSrc,
  collectAllFaceplates,
  escHtml,
} from '../domain/threadState.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const COMPONENT_LIBRARY_URL_PREFIX = '/api/component-library/';
let nextBlueprintCanvasInstanceId = 1;

// Canonical Design Library / Design Studio 2D symbol canvas dimensions
export const SYMBOL_WIDTH = 148;
export const SYMBOL_HEIGHT = 122;

const CARD_PAD_X = 6;
const CARD_HEADER_H = 24;
const CARD_FOOTER_H = 38;
const CARD_W = SYMBOL_WIDTH + CARD_PAD_X * 2; // 160
const CARD_H = CARD_HEADER_H + SYMBOL_HEIGHT + CARD_FOOTER_H; // 184

export const PIPE_MEDIUM_COLORS = Object.freeze({
  fluid: '#0284c7',
  electrical: '#d97706',
  signal: '#6366f1',
  air: '#06b6d4',
  thermal: '#ef4444',
  mechanical: '#64748b',
});

const PIPE_MEDIUM_LABELS = Object.freeze({
  fluid: 'Fluid / Process',
  electrical: 'Electrical / Power',
  signal: 'Signal / Control',
  air: 'Air / Pneumatic',
  thermal: 'Thermal / Steam',
  mechanical: 'Mechanical',
});

export function normalizePipeMedium(raw) {
  const m = String(raw || '').trim().toLowerCase();
  if (!m) return 'fluid';
  if (/(sig|ctrl|control|comm|modbus|opc|profinet|profibus|ethernet|data|analog|digital|\bio\b|plc)/.test(m)) {
    return 'signal';
  }
  if (/(elec|power|pwr|volt|\bac\b|\bdc\b|vfd|motor_power|breaker|busbar)/.test(m)) return 'electrical';
  if (/(air|pneu|gas|nitrogen|oxygen|compressed)/.test(m)) return 'air';
  if (/(therm|steam|heat|hot|chill|coolant|glycol|hvac)/.test(m)) return 'thermal';
  if (/(mech|shaft|belt|convey|torque|drive|gear|robot|arm|pallet)/.test(m)) return 'mechanical';
  return 'fluid';
}

/**
 * Strictly validate a same-origin relative asset URL (e.g. for `.glb` or library assets).
 * Permits ONLY same-origin relative paths starting with `/` (blocks `//`, `data:*`, `javascript:`, etc.).
 */
export function toSafeSameOriginAssetUrl(raw) {
  const s = String(raw ?? '').trim();
  if (!s || !s.startsWith('/') || s.startsWith('//')) return '';
  if (/[\s"'<>\\]/.test(s)) return '';
  return s;
}

/**
 * Returns true only when `raw` is a validated same-origin Design Component Library URL
 * (`/api/component-library/...`). Non-library or legacy URLs are treated as non-authoritative
 * so live `getLibraryComponent()` lookups can cleanly upgrade them.
 */
export function isAuthoritativeLibraryAssetUrl(raw) {
  const safe = toSafeSameOriginAssetUrl(raw);
  return Boolean(safe && safe.startsWith(COMPONENT_LIBRARY_URL_PREFIX));
}

/**
 * Strictly validate an image URL for sandboxed `<img src>` usage.
 * Permits only same-origin relative paths (`/api/...`, `/...`) or base64 image data URIs.
 * Never allows `javascript:`, protocol-relative `//`, or raw unencoded markup.
 */
export function toSafeImgUrl(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  const safeRel = toSafeSameOriginAssetUrl(s);
  if (safeRel) return safeRel;
  if (/^data:image\/(?:svg\+xml|png|webp|jpeg);base64,[A-Za-z0-9+/=]+$/.test(s)) {
    return s;
  }
  return '';
}

function normToken(val) {
  return String(val || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

function elSvg(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) el.setAttribute(k, String(v));
  }
  return el;
}

function findMatchingStagedSvg(node, svgAssets, totalNodes) {
  if (!Array.isArray(svgAssets) || svgAssets.length === 0) return '';
  const compTok = normToken(node?.componentId);
  const labelTok = normToken(node?.label);
  const idTok = normToken(node?.nodeId);

  for (const svg of svgAssets) {
    if (compTok && normToken(svg.component_slug) === compTok) {
      const src = assetToSafeImgSrc(svg);
      if (src) return src;
    }
  }
  for (const svg of svgAssets) {
    const slugTok = normToken(svg.component_slug);
    const nameTok = normToken(svg.name);
    const fileTok = normToken((svg.filename || '').replace(/\.svg$/i, ''));
    if (
      (compTok && (slugTok.includes(compTok) || compTok.includes(slugTok && slugTok.length > 2 ? slugTok : '___') || fileTok.includes(compTok) || nameTok.includes(compTok))) ||
      (labelTok && labelTok.length >= 3 && (nameTok.includes(labelTok) || fileTok.includes(labelTok))) ||
      (idTok && idTok.length >= 3 && fileTok === idTok)
    ) {
      const src = assetToSafeImgSrc(svg);
      if (src) return src;
    }
  }
  if (totalNodes === 1 && svgAssets.length >= 1) {
    return assetToSafeImgSrc(svgAssets[0]);
  }
  return '';
}

function abbreviateMetricToken(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return '';
  if (/(freq|hz|speed_hz|output_freq)/.test(s)) return 'FREQ';
  if (/(run|start|running|active|status|cmd|state)/.test(s)) return 'RUN';
  if (/(level|lvl|fill|tank_pct)/.test(s)) return 'LEVEL';
  if (/(flow|gpm|m3|lpm)/.test(s)) return 'FLOW';
  if (/(press|bar|psi|kpa)/.test(s)) return 'PRESS';
  if (/(temp|deg|celsius)/.test(s)) return 'TEMP';
  if (/(rpm|speed|vel)/.test(s)) return 'RPM';
  if (/(curr|amp)/.test(s)) return 'AMPS';
  if (/(volt|kv)/.test(s)) return 'VOLT';
  if (/(power|kw|mw)/.test(s)) return 'KW';
  if (/(valve|pos|open|pct|opening)/.test(s)) return 'POS';
  if (/(torque|load)/.test(s)) return 'LOAD';
  if (/(fault|alarm|trip|err|estop)/.test(s)) return 'FAULT';
  if (/(cycle|count|pallet|pick|joint|dof)/.test(s)) return 'CYCLE';
  const lastSeg = s.split(/[._:/-]+/).filter(Boolean).pop() || s;
  return lastSeg.slice(0, 6).toUpperCase();
}

function deriveNodeBadgeText(node, bindings, faceplate, libComp) {
  const tokens = [];
  const pushUnique = (tok) => {
    const clean = String(tok || '').trim().toUpperCase();
    if (clean && !tokens.includes(clean)) tokens.push(clean);
  };

  if (faceplate) {
    for (const kpi of Array.isArray(faceplate.kpis) ? faceplate.kpis : []) {
      pushUnique(abbreviateMetricToken(kpi.label || kpi.id || kpi.tagKey));
      if (tokens.length >= 2) break;
    }
    if (tokens.length < 2) {
      for (const slot of Array.isArray(faceplate.slots) ? faceplate.slots : []) {
        pushUnique(abbreviateMetricToken(slot.label || slot.slotId || slot.tagKey));
        if (tokens.length >= 2) break;
      }
    }
  }

  if (tokens.length < 2 && Array.isArray(bindings) && bindings.length > 0) {
    for (const b of bindings) {
      pushUnique(abbreviateMetricToken(b.roleKey || b.tagKey || b.behaviorType));
      if (tokens.length >= 2) break;
    }
  }

  if (tokens.length > 0) {
    return tokens.slice(0, 2).join(' / ');
  }

  const roleHint = libComp?.isaRole || node?.styleOverrides?.isaRole || node?.componentId || 'UNIT';
  const cleanRole = String(roleHint)
    .replace(/^(?:ca|v6|v2|isa|std)[_-]+/i, '')
    .split(/[_-]+/)[0]
    .toUpperCase()
    .slice(0, 10);
  return cleanRole || 'EQUIP';
}

function deriveNodeIsaCode(node) {
  const lbl = String(node?.label || node?.nodeId || 'EQ').trim();
  const m = lbl.match(/^[A-Za-z]{1,4}/);
  return (m ? m[0] : lbl.slice(0, 3)).toUpperCase();
}

/**
 * Compute crisp non-overlapping layout coordinates for all blueprint nodes using
 * canonical `148×122` symbol cards while preserving the blueprint's topology.
 */
function computeBlueprintLayout(nodes) {
  const padX = 52;
  const padY = 44;
  const minClearX = CARD_W + 46;
  const minClearY = CARD_H + 38;

  if (!Array.isArray(nodes) || nodes.length === 0) {
    return {
      rects: new Map(),
      stageWidth: 520,
      stageHeight: 280,
    };
  }

  const rawPoints = nodes.map((n, idx) => {
    const p2 = n?.pos2d && typeof n.pos2d === 'object' ? n.pos2d : {};
    const hasCoords = Number.isFinite(Number(p2.x)) && Number.isFinite(Number(p2.y));
    const w = Number.isFinite(Number(p2.width)) && Number(p2.width) > 0 ? Number(p2.width) : SYMBOL_WIDTH;
    const h = Number.isFinite(Number(p2.height)) && Number(p2.height) > 0 ? Number(p2.height) : SYMBOL_HEIGHT;
    return {
      idx,
      nodeId: String(n?.nodeId || `node_${idx}`),
      hasCoords,
      cx: hasCoords ? Number(p2.x) + w / 2 : 0,
      cy: hasCoords ? Number(p2.y) + h / 2 : 0,
    };
  });

  const allSameSpot =
    rawPoints.length > 1 &&
    rawPoints.every(
      (pt) => Math.abs(pt.cx - rawPoints[0].cx) < 1 && Math.abs(pt.cy - rawPoints[0].cy) < 1
    );
  const missingCoords = rawPoints.some((pt) => !pt.hasCoords) || allSameSpot;

  let centers;
  if (missingCoords) {
    const cols = Math.min(3, Math.max(1, Math.ceil(Math.sqrt(nodes.length))));
    centers = rawPoints.map((pt, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      return {
        nodeId: pt.nodeId,
        cx: col * (CARD_W + 72) + CARD_W / 2,
        cy: row * (CARD_H + 56) + CARD_H / 2,
      };
    });
  } else {
    // Check if nodes are packed too tightly for 148x122 visual cards; gently expand if needed
    let scaleX = 1;
    let scaleY = 1;
    for (let i = 0; i < rawPoints.length; i++) {
      for (let j = i + 1; j < rawPoints.length; j++) {
        const dx = Math.abs(rawPoints[i].cx - rawPoints[j].cx);
        const dy = Math.abs(rawPoints[i].cy - rawPoints[j].cy);
        if (dx < minClearX && dy < minClearY) {
          if (dx >= dy && dx > 4) {
            scaleX = Math.max(scaleX, Math.min(2.1, minClearX / dx));
          } else if (dy > 4) {
            scaleY = Math.max(scaleY, Math.min(2.1, minClearY / dy));
          }
        }
      }
    }

    centers = rawPoints.map((pt) => ({
      nodeId: pt.nodeId,
      cx: pt.cx * scaleX,
      cy: pt.cy * scaleY,
    }));

    // Final gentle collision-resolution pass in case two nodes shared exact X or Y
    for (let pass = 0; pass < 4; pass++) {
      let moved = false;
      for (let i = 0; i < centers.length; i++) {
        for (let j = i + 1; j < centers.length; j++) {
          const dx = centers[j].cx - centers[i].cx;
          const dy = centers[j].cy - centers[i].cy;
          const adx = Math.abs(dx);
          const ady = Math.abs(dy);
          if (adx < minClearX && ady < minClearY) {
            if (adx >= ady) {
              const push = (minClearX - adx) / 2 + 2;
              const sign = dx >= 0 ? 1 : -1;
              centers[i].cx -= sign * push;
              centers[j].cx += sign * push;
            } else {
              const push = (minClearY - ady) / 2 + 2;
              const sign = dy >= 0 ? 1 : -1;
              centers[i].cy -= sign * push;
              centers[j].cy += sign * push;
            }
            moved = true;
          }
        }
      }
      if (!moved) break;
    }
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const c of centers) {
    minX = Math.min(minX, c.cx - CARD_W / 2);
    minY = Math.min(minY, c.cy - CARD_H / 2);
    maxX = Math.max(maxX, c.cx + CARD_W / 2);
    maxY = Math.max(maxY, c.cy + CARD_H / 2);
  }

  const offsetX = padX - minX;
  const offsetY = padY - minY;
  const rects = new Map();
  for (const c of centers) {
    const x = Math.round(c.cx - CARD_W / 2 + offsetX);
    const y = Math.round(c.cy - CARD_H / 2 + offsetY);
    rects.set(c.nodeId, {
      x,
      y,
      w: CARD_W,
      h: CARD_H,
      symX: x + CARD_PAD_X,
      symY: y + CARD_HEADER_H,
      symW: SYMBOL_WIDTH,
      symH: SYMBOL_HEIGHT,
      cx: x + CARD_W / 2,
      cy: y + CARD_HEADER_H + SYMBOL_HEIGHT / 2,
    });
  }

  const stageWidth = Math.max(460, Math.round(maxX - minX + padX * 2));
  const stageHeight = Math.max(260, Math.round(maxY - minY + padY * 2));
  return { rects, stageWidth, stageHeight };
}

function matchLibraryPort(ports, rawPortKey, isSource) {
  if (!Array.isArray(ports) || ports.length === 0) return null;
  const key = String(rawPortKey || '').trim().toLowerCase();
  if (key) {
    const exact = ports.find((p) => String(p.portKey || '').toLowerCase() === key);
    if (exact) return exact;
    const stripped = key.replace(/^port[_-]?/, '');
    const fuzzy = ports.find((p) => {
      const pk = String(p.portKey || '').toLowerCase().replace(/^port[_-]?/, '');
      const lbl = String(p.label || '').toLowerCase();
      return pk === stripped || pk.includes(stripped) || stripped.includes(pk) || lbl.includes(stripped);
    });
    if (fuzzy) return fuzzy;
  }
  const desiredDir = isSource ? 'out' : 'in';
  return ports.find((p) => String(p.direction || '').toLowerCase() === desiredDir) || null;
}

function resolvePortAnchor(rect, libComp, portKey, isSource, otherRect, laneShift = 0) {
  const ports = Array.isArray(libComp?.ports) ? libComp.ports : [];
  const matched = matchLibraryPort(ports, portKey, isSource);

  if (matched?.position2d && Number.isFinite(Number(matched.position2d.x)) && Number.isFinite(Number(matched.position2d.y))) {
    const baseW = Number(libComp?.defaultWidth) > 0 ? Number(libComp.defaultWidth) : SYMBOL_WIDTH;
    const baseH = Number(libComp?.defaultHeight) > 0 ? Number(libComp.defaultHeight) : SYMBOL_HEIGHT;
    const nx = Math.max(0, Math.min(1, Number(matched.position2d.x) / baseW));
    const ny = Math.max(0, Math.min(1, Number(matched.position2d.y) / baseH));

    // Snap anchor cleanly onto card border nearest to the 148x122 library port
    const dLeft = nx;
    const dRight = 1 - nx;
    const dTop = ny;
    const dBottom = 1 - ny;
    const minD = Math.min(dLeft, dRight, dTop, dBottom);

    if (minD === dLeft) {
      return {
        x: rect.x,
        y: Math.round(rect.symY + ny * rect.symH),
        dir: 'left',
      };
    }
    if (minD === dRight) {
      return {
        x: rect.x + rect.w,
        y: Math.round(rect.symY + ny * rect.symH),
        dir: 'right',
      };
    }
    if (minD === dTop) {
      return {
        x: Math.round(rect.symX + nx * rect.symW),
        y: rect.y,
        dir: 'up',
      };
    }
    return {
      x: Math.round(rect.symX + nx * rect.symW),
      y: rect.y + rect.h,
      dir: 'down',
    };
  }

  // Smart fallback anchor based on relative position + port semantics
  const dx = otherRect ? otherRect.cx - rect.cx : isSource ? 1 : -1;
  const dy = otherRect ? otherRect.cy - rect.cy : 0;
  const pk = String(portKey || '').toLowerCase();

  if (/(top|up|north|vent|signal|ctrl)/.test(pk) && Math.abs(dy) > 30) {
    return { x: Math.round(rect.cx + laneShift), y: rect.y, dir: 'up' };
  }
  if (/(bot|down|south|drain|base)/.test(pk) && Math.abs(dy) > 30) {
    return { x: Math.round(rect.cx + laneShift), y: rect.y + rect.h, dir: 'down' };
  }

  if (Math.abs(dx) >= Math.abs(dy) * 0.72) {
    const goRight = dx >= 0;
    return {
      x: goRight ? rect.x + rect.w : rect.x,
      y: Math.round(rect.cy + laneShift),
      dir: goRight ? 'right' : 'left',
    };
  }

  const goDown = dy >= 0;
  return {
    x: Math.round(rect.cx + laneShift),
    y: goDown ? rect.y + rect.h : rect.y,
    dir: goDown ? 'down' : 'up',
  };
}

function buildOrthogonalPathPoints(p1, p2, laneOffset = 0) {
  const stub = 20;
  const outVec = {
    right: [1, 0],
    left: [-1, 0],
    down: [0, 1],
    up: [0, -1],
  };
  const [d1x, d1y] = outVec[p1.dir] || [1, 0];
  const [d2x, d2y] = outVec[p2.dir] || [-1, 0];

  const s1 = { x: p1.x + d1x * stub, y: p1.y + d1y * stub };
  const s2 = { x: p2.x + d2x * stub, y: p2.y + d2y * stub };
  const pts = [{ x: p1.x, y: p1.y }, s1];

  const horizontalStart = d1x !== 0;
  const horizontalEnd = d2x !== 0;

  if (horizontalStart && horizontalEnd) {
    const facing = (d1x > 0 && s2.x >= s1.x) || (d1x < 0 && s2.x <= s1.x);
    if (facing) {
      const midX = Math.round((s1.x + s2.x) / 2 + laneOffset * 0.6);
      pts.push({ x: midX, y: s1.y });
      pts.push({ x: midX, y: s2.y });
    } else {
      const midY = Math.round((s1.y + s2.y) / 2 + (Math.abs(s1.y - s2.y) < 36 ? 95 : 0) + laneOffset);
      pts.push({ x: s1.x, y: midY });
      pts.push({ x: s2.x, y: midY });
    }
  } else if (!horizontalStart && !horizontalEnd) {
    const facing = (d1y > 0 && s2.y >= s1.y) || (d1y < 0 && s2.y <= s1.y);
    if (facing) {
      const midY = Math.round((s1.y + s2.y) / 2 + laneOffset * 0.6);
      pts.push({ x: s1.x, y: midY });
      pts.push({ x: s2.x, y: midY });
    } else {
      const midX = Math.round((s1.x + s2.x) / 2 + (Math.abs(s1.x - s2.x) < 40 ? 110 : 0) + laneOffset);
      pts.push({ x: midX, y: s1.y });
      pts.push({ x: midX, y: s2.y });
    }
  } else if (horizontalStart) {
    pts.push({ x: s2.x, y: s1.y });
  } else {
    pts.push({ x: s1.x, y: s2.y });
  }

  pts.push(s2, { x: p2.x, y: p2.y });
  return pts;
}

function pointsToRoundedSvgPath(pts, radius = 6) {
  if (!pts || pts.length < 2) return '';
  // Collapse consecutive duplicate points
  const clean = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const prev = clean[clean.length - 1];
    if (Math.hypot(pts[i].x - prev.x, pts[i].y - prev.y) > 0.5) {
      clean.push(pts[i]);
    }
  }
  if (clean.length < 2) return '';

  let d = `M ${clean[0].x} ${clean[0].y}`;
  for (let i = 1; i < clean.length - 1; i++) {
    const prev = clean[i - 1];
    const curr = clean[i];
    const next = clean[i + 1];
    const len1 = Math.hypot(curr.x - prev.x, curr.y - prev.y);
    const len2 = Math.hypot(next.x - curr.x, next.y - curr.y);
    const r = Math.min(radius, len1 / 2, len2 / 2);
    if (r < 1) {
      d += ` L ${curr.x} ${curr.y}`;
      continue;
    }
    const ax = curr.x - ((curr.x - prev.x) / len1) * r;
    const ay = curr.y - ((curr.y - prev.y) / len1) * r;
    const bx = curr.x + ((next.x - curr.x) / len2) * r;
    const by = curr.y + ((next.y - curr.y) / len2) * r;
    d += ` L ${ax.toFixed(1)} ${ay.toFixed(1)} Q ${curr.x} ${curr.y} ${bx.toFixed(1)} ${by.toFixed(1)}`;
  }
  const last = clean[clean.length - 1];
  d += ` L ${last.x} ${last.y}`;
  return d;
}

function findLongestSegmentMidpoint(pts) {
  let bestLen = -1;
  let mid = null;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len > bestLen) {
      bestLen = len;
      mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, len };
    }
  }
  return mid;
}

/**
 * Mount the Design-Studio-identical interactive 2D Schematic Preview inside `hostEl`.
 *
 * @param {HTMLElement} hostEl
 * @param {{
 *   preview?: Record<string, any>,
 *   blueprint?: Record<string, any>,
 *   assets?: Array<Record<string, any>>,
 *   getLibraryComponent?: (idOrSlug: string) => Promise<Record<string, any> | null>,
 *   onOpenFaceplate?: (node: Record<string, any>, faceplate: Record<string, any>) => void,
 *   onLibraryResolved?: (resolvedByComponentId: Map<string, Record<string, any>>) => void,
 * }} options
 * @returns {{ dispose: () => void, fitToView: () => void }}
 */
export function mountBlueprintCanvasPreview(
  hostEl,
  {
    preview = null,
    blueprint = null,
    assets = [],
    getLibraryComponent = null,
    onOpenFaceplate = null,
    onLibraryResolved = null,
  } = {}
) {
  if (!hostEl) {
    return { dispose() {}, fitToView() {} };
  }

  let disposed = false;
  const bp = blueprint || preview?.blueprint || {};
  const nodes = Array.isArray(bp.nodes) ? bp.nodes : [];
  const edges = Array.isArray(bp.edges) ? bp.edges : [];
  const bindings = Array.isArray(bp.bindings) ? bp.bindings : [];
  const allFaceplates = collectAllFaceplates(bp);
  const svgAssets = (Array.isArray(assets) ? assets : Array.isArray(preview?.assets) ? preview.assets : []).filter(
    (a) => a && a.kind === 'svg'
  );

  // Map bindings & faceplates by nodeId
  const bindingsByNode = new Map();
  for (const b of bindings) {
    const nid = String(b?.nodeId || '');
    if (!nid) continue;
    if (!bindingsByNode.has(nid)) bindingsByNode.set(nid, []);
    bindingsByNode.get(nid).push(b);
  }

  const faceplateByNode = new Map();
  for (const fp of allFaceplates) {
    if (fp?.nodeId && !faceplateByNode.has(fp.nodeId)) {
      faceplateByNode.set(fp.nodeId, fp);
    }
  }
  for (const n of nodes) {
    if (n?.faceplate && n?.nodeId) {
      faceplateByNode.set(n.nodeId, n.faceplate);
    }
  }

  const instanceId = nextBlueprintCanvasInstanceId++;
  const zoneBadgeRaw =
    String(bp.nodes?.[0]?.styleOverrides?.v6?.areaId || '').trim() ||
    String(bp.layers?.[0]?.name || '').trim() ||
    'Z01';
  const zoneBadgeText = zoneBadgeRaw.length > 16 ? `${zoneBadgeRaw.slice(0, 15)}…` : zoneBadgeRaw;
  const zoneTitle = bp.name || preview?.title || 'SCADA Process Schematic';
  const layout = computeBlueprintLayout(nodes);
  const resolvedComponents = new Map(); // componentId -> library component

  // Present mediums for legend
  const usedMediums = Array.from(new Set(edges.map((e) => normalizePipeMedium(e?.medium))));

  const frameEl = document.createElement('div');
  frameEl.className = 'dai-bp-frame';
  frameEl.innerHTML = `
    <div class="dai-bp-zone-header">
      <div class="dai-bp-zone-title-wrap">
        <span class="dai-bp-zone-code" title="${escHtml(zoneBadgeRaw)}">${escHtml(zoneBadgeText)}</span>
        <span class="dai-bp-zone-sep">·</span>
        <span class="dai-bp-zone-name" title="${escHtml(zoneTitle)}">${escHtml(zoneTitle)}</span>
      </div>
      <div class="dai-bp-zone-meta">
        <span class="dai-bp-count-pill">${nodes.length} Node${nodes.length === 1 ? '' : 's'}</span>
        <span class="dai-bp-count-pill">${edges.length} Edge${edges.length === 1 ? '' : 's'}</span>
        <span class="dai-bp-count-pill">${bindings.length} Bind${bindings.length === 1 ? '' : 's'}</span>
        <div class="dai-bp-zoom-group" role="group" aria-label="Schematic Zoom Controls">
          <button type="button" class="dai-bp-zoom-btn" data-bp-zoom="out" title="Zoom Out">−</button>
          <button type="button" class="dai-bp-zoom-btn" data-bp-zoom="fit" title="Fit to Frame">Fit</button>
          <button type="button" class="dai-bp-zoom-btn" data-bp-zoom="in" title="Zoom In">+</button>
        </div>
      </div>
    </div>

    <div class="dai-bp-viewport" data-bp-viewport="1">
      ${
        nodes.length === 0
          ? `<div class="dai-bp-empty">No 2D schematic nodes staged in this blueprint.</div>`
          : `<div class="dai-bp-stage" data-bp-stage="1" style="width:${layout.stageWidth}px;height:${layout.stageHeight}px;"></div>`
      }
    </div>

    ${
      usedMediums.length > 0 || faceplateByNode.size > 0
        ? `<div class="dai-bp-footer-bar">
             <div class="dai-bp-legend">
               ${usedMediums
                 .map(
                   (m) => `
                     <span class="dai-bp-legend-item">
                       <span class="dai-bp-legend-swatch${m === 'signal' ? ' is-dashed' : ''}" style="--swatch-color:${PIPE_MEDIUM_COLORS[m] || '#0284c7'};"></span>
                       <span>${escHtml(PIPE_MEDIUM_LABELS[m] || m)}</span>
                     </span>
                   `
                 )
                 .join('')}
             </div>
             ${
               faceplateByNode.size > 0
                 ? `<span class="dai-bp-fp-hint">Click highlighted unit → Faceplate</span>`
                 : ''
             }
           </div>`
        : ''
    }
  `;

  hostEl.innerHTML = '';
  hostEl.appendChild(frameEl);

  const viewportEl = frameEl.querySelector('[data-bp-viewport]');
  const stageEl = frameEl.querySelector('[data-bp-stage]');

  // Interactive pan & zoom state
  let scale = 1;
  let fitScale = 1;
  let panX = 0;
  let panY = 0;
  let dragging = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let panStartX = 0;
  let panStartY = 0;

  function applyStageTransform() {
    if (!stageEl) return;
    stageEl.style.transform = `translate(${panX.toFixed(1)}px, ${panY.toFixed(1)}px) scale(${scale.toFixed(4)})`;
  }

  function fitToView() {
    if (!viewportEl || !stageEl || disposed) return;
    const vw = viewportEl.clientWidth || 396;
    const vh = viewportEl.clientHeight || 280;
    const sx = (vw - 16) / layout.stageWidth;
    const sy = (vh - 16) / layout.stageHeight;
    fitScale = Math.max(0.24, Math.min(1.05, Math.min(sx, sy)));
    scale = fitScale;
    panX = Math.round((vw - layout.stageWidth * scale) / 2);
    panY = Math.round((vh - layout.stageHeight * scale) / 2);
    applyStageTransform();
  }

  // Programmatic SVG layer for orthogonal pipes (numeric paths only — zero untrusted SVG)
  let pipesSvgEl = null;
  const nodeCardElements = new Map();

  function renderPipesLayer() {
    if (!stageEl || disposed) return;
    if (pipesSvgEl) {
      pipesSvgEl.remove();
    }

    const svg = elSvg('svg', {
      class: 'dai-bp-pipes-svg',
      width: layout.stageWidth,
      height: layout.stageHeight,
      viewBox: `0 0 ${layout.stageWidth} ${layout.stageHeight}`,
      'aria-hidden': 'true',
    });

    // Arrowhead markers per medium color (scoped per canvas instance to avoid duplicate DOM IDs)
    const defs = elSvg('defs');
    for (const [mediumKey, hex] of Object.entries(PIPE_MEDIUM_COLORS)) {
      const marker = elSvg('marker', {
        id: `daiArrow-${instanceId}-${mediumKey}`,
        viewBox: '0 0 10 10',
        refX: '8.5',
        refY: '5',
        markerWidth: '6.5',
        markerHeight: '6.5',
        orient: 'auto-start-reverse',
      });
      marker.appendChild(
        elSvg('path', {
          d: 'M 0 1.4 L 9 5 L 0 8.6 z',
          fill: hex,
        })
      );
      defs.appendChild(marker);
    }
    svg.appendChild(defs);

    const nodeById = new Map(nodes.map((n) => [String(n.nodeId), n]));
    // Track how many edges touch a node pair so parallel pipes get distinct lane offsets
    const pairCounts = new Map();

    edges.forEach((edge, idx) => {
      const fromId = String(edge?.fromNodeId || '');
      const toId = String(edge?.toNodeId || '');
      const fromRect = layout.rects.get(fromId);
      const toRect = layout.rects.get(toId);
      if (!fromRect || !toRect) return;

      const pairKey = [fromId, toId].sort().join('::');
      const seen = pairCounts.get(pairKey) || 0;
      pairCounts.set(pairKey, seen + 1);
      const laneOffset = seen === 0 ? 0 : (seen % 2 === 1 ? 1 : -1) * Math.ceil(seen / 2) * 14;

      const fromNode = nodeById.get(fromId);
      const toNode = nodeById.get(toId);
      const fromComp = resolvedComponents.get(String(fromNode?.componentId || '')) || null;
      const toComp = resolvedComponents.get(String(toNode?.componentId || '')) || null;

      const p1 = resolvePortAnchor(fromRect, fromComp, edge.fromPortKey, true, toRect, laneOffset);
      const p2 = resolvePortAnchor(toRect, toComp, edge.toPortKey, false, fromRect, laneOffset);
      const pts = buildOrthogonalPathPoints(p1, p2, laneOffset);
      const d = pointsToRoundedSvgPath(pts, 7);
      if (!d) return;

      const medium = normalizePipeMedium(edge.medium);
      const strokeColor = PIPE_MEDIUM_COLORS[medium] || PIPE_MEDIUM_COLORS.fluid;
      const isDashed = medium === 'signal';

      const g = elSvg('g', { 'data-edge-idx': idx, 'data-medium': medium });

      // Crisp white under-halo so crossing pipes separate cleanly on light ISA grid
      g.appendChild(
        elSvg('path', {
          d,
          fill: 'none',
          stroke: 'rgba(248, 250, 252, 0.92)',
          'stroke-width': isDashed ? '4.5' : '5.4',
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        })
      );

      // Main colored orthogonal pipe
      const pipeAttrs = {
        d,
        fill: 'none',
        stroke: strokeColor,
        'stroke-width': isDashed ? '2.1' : '2.7',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        'marker-end': `url(#daiArrow-${instanceId}-${medium})`,
      };
      if (isDashed) {
        pipeAttrs['stroke-dasharray'] = '5 3.5';
      }
      g.appendChild(elSvg('path', pipeAttrs));

      // Port flange anchor dots at source & target
      g.appendChild(
        elSvg('circle', {
          cx: p1.x,
          cy: p1.y,
          r: '4',
          fill: '#ffffff',
          stroke: strokeColor,
          'stroke-width': '2',
        })
      );
      g.appendChild(
        elSvg('circle', {
          cx: p2.x,
          cy: p2.y,
          r: '3.6',
          fill: strokeColor,
          stroke: '#ffffff',
          'stroke-width': '1.4',
        })
      );

      // Flow tag callout pill if edge carries a live flowTagKey
      if (edge.flowTagKey) {
        const mid = findLongestSegmentMidpoint(pts);
        if (mid && mid.len >= 56) {
          const textStr = String(edge.flowTagKey).slice(0, 18);
          const pillW = Math.max(44, textStr.length * 6.2 + 12);
          g.appendChild(
            elSvg('rect', {
              x: (mid.x - pillW / 2).toFixed(1),
              y: (mid.y - 9).toFixed(1),
              width: pillW.toFixed(1),
              height: '18',
              rx: '4',
              fill: '#ffffff',
              stroke: strokeColor,
              'stroke-width': '1',
            })
          );
          const txt = elSvg('text', {
            x: mid.x.toFixed(1),
            y: (mid.y + 3.2).toFixed(1),
            'text-anchor': 'middle',
            'font-size': '9.5',
            'font-family': 'ui-monospace, Cascadia Code, monospace',
            'font-weight': '600',
            fill: '#1e293b',
          });
          txt.textContent = textStr;
          g.appendChild(txt);
        }
      }

      svg.appendChild(g);
    });

    pipesSvgEl = svg;
    stageEl.insertBefore(svg, stageEl.firstChild);
  }

  function resolveInitialNodeImgSrc(node) {
    const rawOverride = node?.styleOverrides?.asset2dUrl;
    if (isAuthoritativeLibraryAssetUrl(rawOverride)) {
      return toSafeSameOriginAssetUrl(rawOverride);
    }
    const cachedComp = resolvedComponents.get(String(node?.componentId || '').trim());
    const compUrl = toSafeImgUrl(cachedComp?.asset2dUrl);
    if (compUrl) return compUrl;
    const tentativeOverride = toSafeImgUrl(rawOverride);
    if (tentativeOverride) return tentativeOverride;
    return toSafeImgUrl(findMatchingStagedSvg(node, svgAssets, nodes.length));
  }

  function renderSymbolFallbackEmblem(symWrap, node) {
    symWrap.innerHTML = `
      <div class="dai-bp-sym-fallback">
        <span class="dai-bp-sym-code">${escHtml(deriveNodeIsaCode(node))}</span>
        <span class="dai-bp-sym-hint">${escHtml(String(node?.componentId || 'symbol').slice(0, 18))}</span>
      </div>
    `;
  }

  function applyNodeSymbolImage(cardEl, node, safeSrc) {
    const symWrap = cardEl.querySelector('[data-bp-sym-wrap]');
    if (!symWrap) return;

    if (!safeSrc) {
      renderSymbolFallbackEmblem(symWrap, node);
      return;
    }

    let triedLibraryFallback = false;
    let triedStagedFallback = false;

    const img = document.createElement('img');
    img.className = 'dai-bp-sym-img';
    img.src = safeSrc;
    img.alt = String(node?.label || node?.componentId || '2D Symbol');
    img.draggable = false;
    img.loading = 'eager';
    img.addEventListener('error', () => {
      if (disposed) return;

      if (!triedLibraryFallback) {
        triedLibraryFallback = true;
        const cid = String(node?.componentId || '').trim();
        const libUrl = toSafeImgUrl(resolvedComponents.get(cid)?.asset2dUrl);
        if (libUrl && libUrl !== safeSrc) {
          img.src = libUrl;
          return;
        }
      }

      if (!triedStagedFallback) {
        triedStagedFallback = true;
        const stagedFallback = toSafeImgUrl(findMatchingStagedSvg(node, svgAssets, nodes.length));
        if (stagedFallback && stagedFallback !== safeSrc) {
          img.src = stagedFallback;
          return;
        }
      }

      renderSymbolFallbackEmblem(symWrap, node);
    });

    symWrap.innerHTML = '';
    symWrap.appendChild(img);
  }

  // Render node cards on the stage
  if (stageEl && nodes.length > 0) {
    nodes.forEach((node, idx) => {
      const nid = String(node?.nodeId || `node_${idx}`);
      const rect = layout.rects.get(nid);
      if (!rect) return;

      const nodeBindings = bindingsByNode.get(nid) || [];
      const fp = faceplateByNode.get(nid) || null;
      const badgeText = deriveNodeBadgeText(node, nodeBindings, fp, null);
      const label = String(node?.label || nid);
      const subtitle = String(node?.componentId || '');
      const hasFaceplate = Boolean(fp);

      const card = document.createElement('div');
      card.className = `dai-bp-node${hasFaceplate ? ' has-faceplate' : ''}`;
      card.style.left = `${rect.x}px`;
      card.style.top = `${rect.y}px`;
      card.style.width = `${rect.w}px`;
      card.style.height = `${rect.h}px`;
      card.dataset.bpNodeId = nid;
      if (hasFaceplate) {
        card.setAttribute('role', 'button');
        card.setAttribute('tabindex', '0');
        card.title = `${label} (${subtitle}) — Click to open Faceplate & Tags`;
      } else {
        card.title = `${label} (${subtitle})`;
      }

      card.innerHTML = `
        <div class="dai-bp-node-top">
          <span class="dai-bp-telemetry-pill">
            <span class="dai-bp-status-dot${hasFaceplate ? ' is-fp' : ''}"></span>
            <span data-bp-badge-text>${escHtml(badgeText)}</span>
          </span>
          ${hasFaceplate ? `<span class="dai-bp-fp-pill">FP ↗</span>` : ''}
        </div>
        <div class="dai-bp-sym-wrap" data-bp-sym-wrap="1"></div>
        <div class="dai-bp-node-foot">
          <div class="dai-bp-node-label" title="${escHtml(label)}">${escHtml(label)}</div>
          <div class="dai-bp-node-sub" title="${escHtml(subtitle)}">${escHtml(subtitle || 'component')}</div>
        </div>
      `;

      applyNodeSymbolImage(card, node, resolveInitialNodeImgSrc(node));

      if (hasFaceplate) {
        const openFp = (ev) => {
          ev.stopPropagation();
          onOpenFaceplate?.(node, fp);
        };
        card.addEventListener('click', openFp);
        card.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter' || ev.key === ' ') {
            ev.preventDefault();
            openFp(ev);
          }
        });
      }

      stageEl.appendChild(card);
      nodeCardElements.set(nid, { card, node, nodeBindings, fp });
    });

    renderPipesLayer();
  }

  // Hydrate real Design Library 2D SVGs + ports asynchronously via cached adapter callback
  if (typeof getLibraryComponent === 'function' && nodes.length > 0) {
    const uniqueIds = Array.from(
      new Set(
        nodes
          .map((n) => String(n?.componentId || '').trim())
          .filter(Boolean)
      )
    );

    if (uniqueIds.length > 0) {
      Promise.all(
        uniqueIds.map(async (cid) => {
          try {
            const comp = await getLibraryComponent(cid);
            return [cid, comp];
          } catch {
            return [cid, null];
          }
        })
      ).then((entries) => {
        if (disposed) return;
        let updatedAny = false;
        for (const [cid, comp] of entries) {
          if (comp && typeof comp === 'object') {
            resolvedComponents.set(cid, comp);
            updatedAny = true;
          }
        }
        if (!updatedAny) return;

        for (const { card, node, nodeBindings, fp } of nodeCardElements.values()) {
          const cid = String(node?.componentId || '').trim();
          const comp = resolvedComponents.get(cid);
          if (!comp) continue;

          // Treat node.styleOverrides.asset2dUrl as authoritative ONLY if it starts with
          // `/api/component-library/`; otherwise ALWAYS upgrade to the resolved library SVG.
          const hasAuthoritativeOverride = isAuthoritativeLibraryAssetUrl(
            node?.styleOverrides?.asset2dUrl
          );
          if (!hasAuthoritativeOverride) {
            const libImgUrl = toSafeImgUrl(comp.asset2dUrl);
            if (libImgUrl) {
              applyNodeSymbolImage(card, node, libImgUrl);
            }
          }

          // Refine fallback badge if node had no faceplate/bindings
          if (!fp && nodeBindings.length === 0) {
            const badgeEl = card.querySelector('[data-bp-badge-text]');
            if (badgeEl) {
              badgeEl.textContent = deriveNodeBadgeText(node, nodeBindings, fp, comp);
            }
          }
        }

        // Re-route pipes to snap onto real Design Library 148x122 port coordinates!
        renderPipesLayer();
        onLibraryResolved?.(resolvedComponents);
      });
    }
  }

  // Zoom toolbar clicks
  function onFrameClick(ev) {
    const btn = ev.target.closest?.('[data-bp-zoom]');
    if (!btn) return;
    const act = btn.dataset.bpZoom;
    if (act === 'fit') {
      fitToView();
      return;
    }
    const factor = act === 'in' ? 1.2 : 1 / 1.2;
    const vw = viewportEl?.clientWidth || 396;
    const vh = viewportEl?.clientHeight || 280;
    const nextScale = Math.max(0.22, Math.min(2.4, scale * factor));
    const ratio = nextScale / scale;
    panX = vw / 2 - (vw / 2 - panX) * ratio;
    panY = vh / 2 - (vh / 2 - panY) * ratio;
    scale = nextScale;
    applyStageTransform();
  }
  frameEl.addEventListener('click', onFrameClick);

  // Smooth drag-to-pan on viewport background
  function onPointerDown(ev) {
    if (ev.button !== 0) return;
    if (ev.target.closest?.('.dai-bp-node.has-faceplate')) return;
    dragging = true;
    dragStartX = ev.clientX;
    dragStartY = ev.clientY;
    panStartX = panX;
    panStartY = panY;
    viewportEl?.classList.add('is-panning');
  }
  function onPointerMove(ev) {
    if (!dragging || disposed) return;
    panX = panStartX + (ev.clientX - dragStartX);
    panY = panStartY + (ev.clientY - dragStartY);
    applyStageTransform();
  }
  function onPointerUp() {
    if (!dragging) return;
    dragging = false;
    viewportEl?.classList.remove('is-panning');
  }

  viewportEl?.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);

  let resizeObserver = null;
  if (typeof ResizeObserver !== 'undefined' && viewportEl) {
    resizeObserver = new ResizeObserver(() => {
      if (!disposed) fitToView();
    });
    resizeObserver.observe(viewportEl);
  }

  // Initial fit on next animation frame so container width is measured accurately
  let fitRaf = requestAnimationFrame(() => {
    fitRaf = null;
    if (!disposed) fitToView();
  });

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (fitRaf !== null) {
      cancelAnimationFrame(fitRaf);
      fitRaf = null;
    }
    resizeObserver?.disconnect();
    resizeObserver = null;
    frameEl.removeEventListener('click', onFrameClick);
    viewportEl?.removeEventListener('pointerdown', onPointerDown);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerUp);
    nodeCardElements.clear();
    if (frameEl.parentNode === hostEl) {
      hostEl.removeChild(frameEl);
    }
  }

  return {
    dispose,
    fitToView,
  };
}
