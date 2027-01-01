// Hybrid Main View — ISA-101 / ISA-18.2 Zone Card Architecture + Live ERD Orthogonal Connectors.
// Thin presentation module: delegates all alarm rollups, KPI evaluation, auto-layout, and
// inter-zone topology derivation to ../domain/zoneEngine.js. Zero eval, zero unsanitized innerHTML.

import {
  DEFAULT_ZONE_CARD_HEIGHT,
  DEFAULT_ZONE_CARD_WIDTH,
  MAX_CARD_KPIS,
  computeDefaultZoneCardPositions,
  computeZoneAlarmRollup,
  deriveInterZoneLinks,
  evaluateZoneCardKpis,
} from '../domain/zoneEngine.js';
import { EDGE_MEDIUM_COLORS, escHtml } from './store.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const ACK_ALLOWED_ROLES = new Set(['operator', 'engineer', 'admin', 'administrator']);
const SEVERITY_RANK = Object.freeze({ critical: 4, high: 3, medium: 2, low: 1 });

const ISA101_LINK_COLORS = Object.freeze({
  fluid: '#38BDF8',
  power: '#F59E0B',
  steam: '#F87171',
  air: '#94A3B8',
  gas: '#FACC15',
  signal: '#818CF8',
});

function elSvg(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) el.setAttribute(k, String(v));
  }
  return el;
}

function getLinkColor(medium, isaProfile) {
  const m = String(medium || 'fluid').toLowerCase();
  if (isaProfile === 'industrial_color') {
    return EDGE_MEDIUM_COLORS[m] || EDGE_MEDIUM_COLORS.fluid;
  }
  return ISA101_LINK_COLORS[m] || ISA101_LINK_COLORS.fluid;
}

function computeZoneAnchorPair(fromRect, toRect, laneOffset = 0) {
  const fCx = fromRect.x + fromRect.width / 2;
  const fCy = fromRect.y + fromRect.height / 2;
  const tCx = toRect.x + toRect.width / 2;
  const tCy = toRect.y + toRect.height / 2;
  const dx = tCx - fCx;
  const dy = tCy - fCy;

  // Choose horizontal ports when cards sit primarily side-by-side, vertical ports when stacked
  if (Math.abs(dx) >= Math.abs(dy) * 0.75) {
    const goRight = dx >= 0;
    const p1 = {
      x: goRight ? fromRect.x + fromRect.width : fromRect.x,
      y: fCy + laneOffset,
      dir: goRight ? 'right' : 'left',
    };
    const p2 = {
      x: goRight ? toRect.x : toRect.x + toRect.width,
      y: tCy + laneOffset,
      dir: goRight ? 'left' : 'right',
    };
    return { p1, p2, orientation: 'h' };
  }

  const goDown = dy >= 0;
  const p1 = {
    x: fCx + laneOffset,
    y: goDown ? fromRect.y + fromRect.height : fromRect.y,
    dir: goDown ? 'down' : 'up',
  };
  const p2 = {
    x: tCx + laneOffset,
    y: goDown ? toRect.y : toRect.y + toRect.height,
    dir: goDown ? 'up' : 'down',
  };
  return { p1, p2, orientation: 'v' };
}

function buildErdOrthogonalPath(p1, p2, orientation, laneOffset = 0) {
  const stub = 22;
  const pts = [{ x: p1.x, y: p1.y }];

  if (orientation === 'h') {
    const dir = p1.dir === 'right' ? 1 : -1;
    const midX = Math.round((p1.x + p2.x) / 2 + laneOffset * 0.45);
    const hasRoom = dir > 0 ? (p2.x - p1.x >= stub * 2) : (p1.x - p2.x >= stub * 2);
    if (hasRoom) {
      pts.push({ x: midX, y: p1.y });
      pts.push({ x: midX, y: p2.y });
    } else {
      // Wrap cleanly around cards when overlapping horizontally
      const outX = p1.x + dir * stub;
      const midY = Math.round((p1.y + p2.y) / 2 + laneOffset);
      const inX = p2.x - dir * stub;
      pts.push({ x: outX, y: p1.y });
      pts.push({ x: outX, y: midY });
      pts.push({ x: inX, y: midY });
      pts.push({ x: inX, y: p2.y });
    }
  } else {
    const dir = p1.dir === 'down' ? 1 : -1;
    const midY = Math.round((p1.y + p2.y) / 2 + laneOffset * 0.45);
    const hasRoom = dir > 0 ? (p2.y - p1.y >= stub * 2) : (p1.y - p2.y >= stub * 2);
    if (hasRoom) {
      pts.push({ x: p1.x, y: midY });
      pts.push({ x: p2.x, y: midY });
    } else {
      const outY = p1.y + dir * stub;
      const midX = Math.round((p1.x + p2.x) / 2 + laneOffset);
      const inY = p2.y - dir * stub;
      pts.push({ x: p1.x, y: outY });
      pts.push({ x: midX, y: outY });
      pts.push({ x: midX, y: inY });
      pts.push({ x: p2.x, y: inY });
    }
  }

  pts.push({ x: p2.x, y: p2.y });

  const d = pts.map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${Math.round(pt.x)} ${Math.round(pt.y)}`).join(' ');
  const midIdx = Math.floor(pts.length / 2);
  const segA = pts[Math.max(0, midIdx - 1)];
  const segB = pts[Math.min(pts.length - 1, midIdx)];
  const labelPt = {
    x: Math.round((segA.x + segB.x) / 2),
    y: Math.round((segA.y + segB.y) / 2),
  };

  return { d, labelPt, endDir: p2.dir };
}

function buildArrowPoints(p2, endDir) {
  const s = 6;
  const x = Math.round(p2.x);
  const y = Math.round(p2.y);
  if (endDir === 'left') return `${x},${y} ${x - s - 2},${y - s * 0.65} ${x - s - 2},${y + s * 0.65}`;
  if (endDir === 'right') return `${x},${y} ${x + s + 2},${y - s * 0.65} ${x + s + 2},${y + s * 0.65}`;
  if (endDir === 'up') return `${x},${y} ${x - s * 0.65},${y - s - 2} ${x + s * 0.65},${y - s - 2}`;
  return `${x},${y} ${x - s * 0.65},${y + s + 2} ${x + s * 0.65},${y + s + 2}`;
}

export function createZoneCardsView(hostEl, store, actions, { isOperatorOnly = false, toast = () => {}, onRollupsUpdated = null } = {}) {
  let disposed = false;
  let activeKpiModalEl = null;
  let dragState = null;

  // Live rect cache for real-time 60fps ERD connector re-routing while dragging cards
  const cardRectByZoneId = new Map();
  const cardDomByZoneId = new Map();
  let lastAlarmRollups = {};

  hostEl.innerHTML = `
    <div class="ds-zc-header">
      <div class="ds-zc-header-left">
        <span class="ds-badge b-pair">MAIN PLANT VIEW</span>
        <span class="ds-zc-title" id="dsZcTitle">Zone Architecture Overview</span>
        <span class="ds-zc-summary-pills" id="dsZcSummaryPills"></span>
      </div>
      <div class="ds-tb-group">
        ${isOperatorOnly ? '' : `
          <button type="button" class="ds-btn xs ds-authoring-only" id="dsZcAddZoneBtn" title="Add a New Zone Page">+ Add Zone</button>
          <button type="button" class="ds-btn xs ds-authoring-only" id="dsZcAutoArrangeBtn" title="Arrange Zone Cards in Clean Non-Overlapping Grid">Auto-Arrange</button>
        `}
        <button type="button" class="ds-btn xs" id="dsZcSwitchCompBtn" title="Switch to Full Component Canvas View">Full Component View</button>
      </div>
    </div>
    <div class="ds-zc-stage" id="dsZcStage">
      <div class="ds-zc-canvas" id="dsZcCanvas">
        <svg class="ds-zc-links-svg" id="dsZcLinksSvg" xmlns="${SVG_NS}"></svg>
        <div class="ds-zc-cards-layer" id="dsZcCardsLayer"></div>
      </div>
    </div>
  `;

  const titleEl = hostEl.querySelector('#dsZcTitle');
  const summaryPillsEl = hostEl.querySelector('#dsZcSummaryPills');
  const addZoneBtn = hostEl.querySelector('#dsZcAddZoneBtn');
  const autoArrangeBtn = hostEl.querySelector('#dsZcAutoArrangeBtn');
  const switchCompBtn = hostEl.querySelector('#dsZcSwitchCompBtn');
  const stageEl = hostEl.querySelector('#dsZcStage');
  const canvasEl = hostEl.querySelector('#dsZcCanvas');
  const linksSvgEl = hostEl.querySelector('#dsZcLinksSvg');
  const cardsLayerEl = hostEl.querySelector('#dsZcCardsLayer');

  function canEditCards() {
    return !isOperatorOnly && store.state.studioMode !== 'live';
  }

  function canAckAlarms() {
    const role = String(store.state.role || (isOperatorOnly ? 'operator' : 'engineer')).trim().toLowerCase();
    return ACK_ALLOWED_ROLES.has(role);
  }

  function resolveZoneCardRects(zones) {
    const dp = store.state.displayProfile;
    const targetW = Number(dp?.width) > 0 ? Number(dp.width) : 1440;
    const targetH = Number(dp?.height) > 0 ? Number(dp.height) : 820;
    const defaults = computeDefaultZoneCardPositions(zones, Math.min(targetW, 1600), Math.min(targetH, 920));
    const rects = new Map();

    zones.forEach((zone, idx) => {
      const def = defaults[idx] || {
        x: 40 + (idx % 3) * (DEFAULT_ZONE_CARD_WIDTH + 36),
        y: 40 + Math.floor(idx / 3) * (DEFAULT_ZONE_CARD_HEIGHT + 32),
        width: DEFAULT_ZONE_CARD_WIDTH,
        height: DEFAULT_ZONE_CARD_HEIGHT,
      };
      const p2 = zone.mainPos2d && typeof zone.mainPos2d === 'object' ? zone.mainPos2d : {};
      const x = Number.isFinite(Number(p2.x)) ? Number(p2.x) : def.x;
      const y = Number.isFinite(Number(p2.y)) ? Number(p2.y) : def.y;
      const width = Number.isFinite(Number(p2.width)) && Number(p2.width) >= 220
        ? Number(p2.width)
        : DEFAULT_ZONE_CARD_WIDTH;
      const height = Number.isFinite(Number(p2.height)) && Number(p2.height) >= 150
        ? Number(p2.height)
        : DEFAULT_ZONE_CARD_HEIGHT;
      rects.set(zone.zoneId, { x, y, width, height });
    });

    return rects;
  }

  function syncCanvasBounds() {
    let maxX = 1120;
    let maxY = 640;
    for (const r of cardRectByZoneId.values()) {
      maxX = Math.max(maxX, r.x + r.width + 80);
      maxY = Math.max(maxY, r.y + r.height + 80);
    }
    canvasEl.style.width = `${Math.round(maxX)}px`;
    canvasEl.style.height = `${Math.round(maxY)}px`;
    linksSvgEl.setAttribute('width', String(Math.round(maxX)));
    linksSvgEl.setAttribute('height', String(Math.round(maxY)));
    linksSvgEl.setAttribute('viewBox', `0 0 ${Math.round(maxX)} ${Math.round(maxY)}`);
  }

  function renderLinksSvg() {
    if (disposed) return;
    linksSvgEl.replaceChildren();
    const scene = store.state.scene;
    if (!scene) return;
    const zones = store.getZones();
    if (zones.length < 2) return;

    const links = deriveInterZoneLinks({
      zones,
      nodes: scene.nodes || [],
      edges: scene.edges || [],
      explicitInterlinks: scene.interlinks || [],
    });

    const isaProfile = scene.isaProfile || 'isa101_high_perf';
    // Track parallel trunks between the same unordered pair of zones so lines never stack directly on top of each other
    const pairCounts = new Map();
    for (const link of links) {
      const pairKey = [link.fromZoneId, link.toZoneId].sort().join('|');
      pairCounts.set(pairKey, (pairCounts.get(pairKey) || 0) + 1);
    }
    const pairSeen = new Map();

    for (const link of links) {
      const fromRect = cardRectByZoneId.get(link.fromZoneId);
      const toRect = cardRectByZoneId.get(link.toZoneId);
      if (!fromRect || !toRect) continue;

      const pairKey = [link.fromZoneId, link.toZoneId].sort().join('|');
      const totalForPair = pairCounts.get(pairKey) || 1;
      const idxForPair = pairSeen.get(pairKey) || 0;
      pairSeen.set(pairKey, idxForPair + 1);
      const laneOffset = totalForPair > 1 ? (idxForPair - (totalForPair - 1) / 2) * 26 : 0;

      const { p1, p2, orientation } = computeZoneAnchorPair(fromRect, toRect, laneOffset);
      const { d, labelPt, endDir } = buildErdOrthogonalPath(p1, p2, orientation, laneOffset);
      const color = getLinkColor(link.medium, isaProfile);

      const g = elSvg('g', {
        class: 'ds-zc-link-group',
        'data-link-id': link.linkId,
        'data-medium': link.medium,
      });

      const title = elSvg('title');
      const fromZone = store.getZoneById(link.fromZoneId);
      const toZone = store.getZoneById(link.toZoneId);
      const countDesc = link.count > 0 ? `${link.count} connection${link.count === 1 ? '' : 's'}` : 'explicit interlink';
      title.textContent = `${fromZone?.name || link.fromZoneId} → ${toZone?.name || link.toZoneId} (${link.medium.toUpperCase()} · ${countDesc})`;
      g.appendChild(title);

      // Subtle casing underlay for high contrast against grid
      g.appendChild(elSvg('path', {
        d,
        fill: 'none',
        stroke: 'var(--bg-canvas)',
        'stroke-width': 5.5,
        'stroke-linejoin': 'round',
        'stroke-linecap': 'round',
        opacity: 0.75,
      }));

      // Primary colored ERD trunk line
      g.appendChild(elSvg('path', {
        d,
        class: 'ds-zc-link-path',
        fill: 'none',
        stroke: color,
        'stroke-width': link.medium === 'signal' ? 2 : 2.8,
        'stroke-linejoin': 'round',
        'stroke-linecap': 'round',
        ...(link.medium === 'signal' ? { 'stroke-dasharray': '6 4' } : {}),
      }));

      // Source port dot & destination directional arrowhead
      g.appendChild(elSvg('circle', {
        cx: Math.round(p1.x),
        cy: Math.round(p1.y),
        r: 4.2,
        fill: color,
        stroke: 'var(--bg-panel)',
        'stroke-width': 1.4,
      }));

      g.appendChild(elSvg('polygon', {
        points: buildArrowPoints(p2, endDir),
        fill: color,
      }));

      // Centered medium + count badge pill
      const pillLabel = link.label
        ? (link.count > 0 ? `${link.label} (${link.count})` : link.label)
        : (link.count > 0 ? `${link.medium.toUpperCase()} · ${link.count}` : link.medium.toUpperCase());
      const clipped = pillLabel.length > 18 ? `${pillLabel.slice(0, 17)}…` : pillLabel;
      const pillW = Math.max(54, Math.round(clipped.length * 5.8 + 14));
      const pillH = 18;

      g.appendChild(elSvg('rect', {
        x: Math.round(labelPt.x - pillW / 2),
        y: Math.round(labelPt.y - pillH / 2),
        width: pillW,
        height: pillH,
        rx: 9,
        fill: 'var(--bg-elevated)',
        stroke: color,
        'stroke-width': 1.2,
      }));

      const txt = elSvg('text', {
        x: labelPt.x,
        y: labelPt.y + 3.5,
        'text-anchor': 'middle',
        fill: color,
        'font-size': 9.2,
        'font-weight': 700,
        'font-family': 'var(--font-mono)',
      });
      txt.textContent = clipped;
      g.appendChild(txt);

      linksSvgEl.appendChild(g);
    }
  }

  function computeAllRollupsAndKpis() {
    const scene = store.state.scene;
    const zones = store.getZones();
    const nowMs = Date.now();
    const liveMap = store.state.liveValues;
    const ackedAlarmKeys = store.state.ackedAlarmKeys;
    const rollupsByZoneId = {};
    const kpisByZoneId = {};

    let mainTotalActive = 0;
    let mainUnackedCount = 0;
    let mainAckedCount = 0;
    let mainCriticalCount = 0;
    let mainHighCount = 0;
    let mainMediumCount = 0;
    let mainLowCount = 0;
    let mainBadQualityCount = 0;
    let mainStaleCount = 0;
    let mainHighestSeverity = null;
    let mainHighestRank = 0;

    for (const zone of zones) {
      const zoneNodes = store.getZoneNodes(zone.zoneId);
      const rollup = computeZoneAlarmRollup({
        zone,
        zoneNodes,
        bindings: scene?.bindings || [],
        logicRules: scene?.logicRules || [],
        liveMap,
        ackedAlarmKeys,
        nowMs,
      });
      rollupsByZoneId[zone.zoneId] = rollup;

      mainTotalActive += rollup.totalActive || 0;
      mainUnackedCount += rollup.unackedCount || 0;
      mainAckedCount += rollup.ackedCount || 0;
      mainCriticalCount += rollup.criticalCount || 0;
      mainHighCount += rollup.highCount || 0;
      mainMediumCount += rollup.mediumCount || 0;
      mainLowCount += rollup.lowCount || 0;
      mainBadQualityCount += rollup.badQualityCount || 0;
      mainStaleCount += rollup.staleCount || 0;
      const sevRank = rollup.highestSeverity ? (SEVERITY_RANK[rollup.highestSeverity] || 0) : 0;
      if (sevRank > mainHighestRank) {
        mainHighestRank = sevRank;
        mainHighestSeverity = rollup.highestSeverity;
      }

      kpisByZoneId[zone.zoneId] = evaluateZoneCardKpis({
        cardConfig: zone.cardConfig,
        liveMap,
        nowMs,
      });
    }

    // Plant-wide aggregate rollup so the WinCC sidebar "Main Plant View" row shows live ISA-18.2 status
    const mainHasUnacked = mainUnackedCount > 0;
    const mainBlinkState = mainHasUnacked
      ? 'blink'
      : (mainAckedCount > 0 || mainTotalActive > 0 ? 'solid' : 'none');
    let mainColorBlindLabel = 'OK';
    if (mainCriticalCount > 0) mainColorBlindLabel = `▲ CRIT: ${mainCriticalCount}`;
    else if (mainHighCount > 0) mainColorBlindLabel = `◆ HIGH: ${mainHighCount}`;
    else if (mainMediumCount > 0) mainColorBlindLabel = `● MED: ${mainMediumCount}`;
    else if (mainLowCount > 0) mainColorBlindLabel = `▼ LOW: ${mainLowCount}`;
    else if (mainStaleCount > 0) mainColorBlindLabel = `● STALE: ${mainStaleCount}`;
    else if (mainBadQualityCount > 0) mainColorBlindLabel = `■ BAD: ${mainBadQualityCount}`;

    rollupsByZoneId.main = {
      zoneId: 'main',
      totalActive: mainTotalActive,
      unackedCount: mainUnackedCount,
      ackedCount: mainAckedCount,
      hasUnackedAlarm: mainHasUnacked,
      criticalCount: mainCriticalCount,
      highCount: mainHighCount,
      mediumCount: mainMediumCount,
      lowCount: mainLowCount,
      badQualityCount: mainBadQualityCount,
      staleCount: mainStaleCount,
      highestSeverity: mainHighestSeverity,
      blinkState: mainBlinkState,
      colorBlindLabel: mainColorBlindLabel,
    };

    lastAlarmRollups = rollupsByZoneId;
    return { zones, rollupsByZoneId, kpisByZoneId };
  }

  function renderSummaryHeader(zones, rollupsByZoneId) {
    if (titleEl) {
      titleEl.textContent = `${store.state.scene?.name || store.state.projectName || 'Plant'} · Zone Architecture`;
    }
    if (!summaryPillsEl) return;

    let totalCrit = 0;
    let totalHigh = 0;
    let totalUnacked = 0;
    let totalBad = 0;
    let totalStale = 0;
    let publishedCount = 0;
    const totalNodes = store.state.scene?.nodes?.length || 0;

    for (const z of zones) {
      if (z.publishedToMain) publishedCount += 1;
      const r = rollupsByZoneId[z.zoneId];
      if (!r) continue;
      totalCrit += r.criticalCount || 0;
      totalHigh += r.highCount || 0;
      totalUnacked += r.unackedCount || 0;
      totalBad += r.badQualityCount || 0;
      totalStale += r.staleCount || 0;
    }

    const pills = [
      `<span class="ds-badge">${zones.length} Zone${zones.length === 1 ? '' : 's'}</span>`,
      `<span class="ds-badge">${publishedCount} Published</span>`,
      `<span class="ds-badge">${totalNodes} Asset${totalNodes === 1 ? '' : 's'}</span>`,
    ];
    if (totalCrit > 0) {
      pills.push(`<span class="ds-zc-sev-pill sev-critical${totalUnacked > 0 ? ' is-blink' : ''}">▲ CRIT: ${totalCrit}</span>`);
    }
    if (totalHigh > 0) {
      pills.push(`<span class="ds-zc-sev-pill sev-high">◆ HIGH: ${totalHigh}</span>`);
    }
    if (totalBad > 0) {
      pills.push(`<span class="ds-zc-sev-pill sev-bad">■ BAD: ${totalBad}</span>`);
    }
    if (totalStale > 0) {
      pills.push(`<span class="ds-zc-sev-pill sev-stale">● STALE: ${totalStale}</span>`);
    }
    summaryPillsEl.innerHTML = pills.join('');
  }

  function renderAlarmBarHtml(zone, rollup) {
    const badges = [];
    if (rollup.criticalCount > 0) {
      badges.push(`<span class="ds-zc-sev-pill sev-critical">▲ CRIT: ${rollup.criticalCount}</span>`);
    }
    if (rollup.highCount > 0) {
      badges.push(`<span class="ds-zc-sev-pill sev-high">◆ HIGH: ${rollup.highCount}</span>`);
    }
    if (rollup.mediumCount > 0) {
      badges.push(`<span class="ds-zc-sev-pill sev-medium">● MED: ${rollup.mediumCount}</span>`);
    }
    if (rollup.lowCount > 0) {
      badges.push(`<span class="ds-zc-sev-pill sev-low">▼ LOW: ${rollup.lowCount}</span>`);
    }
    if (rollup.badQualityCount > 0) {
      badges.push(`<span class="ds-zc-sev-pill sev-bad" title="${escHtml((rollup.badTags || []).join(', '))}">■ BAD: ${rollup.badQualityCount}</span>`);
    }
    if (rollup.staleCount > 0) {
      badges.push(`<span class="ds-zc-sev-pill sev-stale" title="${escHtml((rollup.staleTags || []).join(', '))}">● STALE: ${rollup.staleCount}</span>`);
    }
    if (badges.length === 0) {
      badges.push(`<span class="ds-zc-sev-pill sev-ok">✓ NORMAL</span>`);
    }

    const showAck = rollup.hasUnackedAlarm && canAckAlarms();
    const ackHtml = showAck
      ? `<button type="button" class="ds-btn xs danger ds-zc-ack-btn" data-ack-zone="${escHtml(zone.zoneId)}" title="Acknowledge Active Alarms in this Zone (ISA-18.2)">ACK (${rollup.unackedCount})</button>`
      : (rollup.blinkState === 'solid'
        ? `<span class="ds-zc-acked-tag" title="Active alarm acknowledged">ACKED</span>`
        : '');

    return `<div class="ds-zc-alarm-badges">${badges.join('')}</div>${ackHtml}`;
  }

  function renderKpisHtml(kpis, editable) {
    if (!Array.isArray(kpis) || kpis.length === 0) {
      return `
        <div class="ds-zc-kpi-empty">
          ${editable
            ? 'No KPIs pinned yet. Click <strong>⚙ KPIs</strong> to bind real live tags from this zone.'
            : 'No KPIs pinned for this zone.'}
        </div>
      `;
    }

    return kpis
      .map((kpi) => {
        const qual = String(kpi.quality || 'BAD').toUpperCase();
        const valClass = qual === 'BAD'
          ? 'ds-zc-kpi-val is-bad'
          : qual === 'STALE'
            ? 'ds-zc-kpi-val is-stale'
            : 'ds-zc-kpi-val is-good';
        return `
          <div class="ds-zc-kpi-row" title="${escHtml(kpi.tagKey || kpi.label)}">
            <span class="ds-zc-kpi-label">${escHtml(kpi.label)}</span>
            <span class="${valClass}">${escHtml(kpi.formatted)}</span>
          </div>
        `;
      })
      .join('');
  }

  function applyCardAlarmState(cardEl, rollup) {
    cardEl.classList.remove(
      'is-alarm-blink',
      'is-alarm-solid',
      'sev-critical',
      'sev-high',
      'sev-medium',
      'sev-low',
      'has-bad-quality',
      'has-stale-quality'
    );
    if (rollup.blinkState === 'blink') {
      cardEl.classList.add('is-alarm-blink');
    } else if (rollup.blinkState === 'solid') {
      cardEl.classList.add('is-alarm-solid');
    }
    if (rollup.highestSeverity) {
      cardEl.classList.add(`sev-${rollup.highestSeverity}`);
    }
    if (rollup.badQualityCount > 0) {
      cardEl.classList.add('has-bad-quality');
    }
    if (rollup.staleCount > 0) {
      cardEl.classList.add('has-stale-quality');
    }
  }

  function render() {
    if (disposed) return;
    const editable = canEditCards();
    const { zones, rollupsByZoneId, kpisByZoneId } = computeAllRollupsAndKpis();
    renderSummaryHeader(zones, rollupsByZoneId);

    cardsLayerEl.replaceChildren();
    cardDomByZoneId.clear();
    cardRectByZoneId.clear();

    if (zones.length === 0) {
      linksSvgEl.replaceChildren();
      cardsLayerEl.innerHTML = `
        <div class="ds-zc-empty-state">
          <div class="ds-empty-title">Single-Canvas Project (0 Zones)</div>
          <div class="ds-empty-desc">Use <strong>Zones</strong> in the toolbar to create dynamic plant zones, or work directly in Full Component View.</div>
        </div>
      `;
      return;
    }

    const rects = resolveZoneCardRects(zones);
    for (const [zid, r] of rects.entries()) {
      cardRectByZoneId.set(zid, { ...r });
    }
    syncCanvasBounds();

    zones.forEach((zone, idx) => {
      const rect = cardRectByZoneId.get(zone.zoneId);
      const zoneNodes = store.getZoneNodes(zone.zoneId);
      const rollup = rollupsByZoneId[zone.zoneId];
      const kpis = kpisByZoneId[zone.zoneId] || [];
      const zoneLabel = `Zone ${idx + 1} · ${zone.name || zone.zoneKey || `Zone ${idx + 1}`}`;

      const card = document.createElement('div');
      card.className = `ds-zc-card${editable ? ' is-editable' : ' is-locked'}${zone.publishedToMain ? ' is-published' : ' is-draft'}`;
      card.dataset.zoneId = zone.zoneId;
      card.style.left = `${Math.round(rect.x)}px`;
      card.style.top = `${Math.round(rect.y)}px`;
      card.style.width = `${Math.round(rect.width)}px`;
      card.style.minHeight = `${Math.round(rect.height)}px`;
      applyCardAlarmState(card, rollup);

      card.innerHTML = `
        <div class="ds-zc-card-head${editable ? ' is-draggable' : ''}" data-drag-handle="${escHtml(zone.zoneId)}" title="${editable ? 'Drag to reposition zone card · Double-click to open zone' : 'Double-click to open zone'}">
          <div class="ds-zc-card-title-wrap">
            ${editable ? '<span class="ds-zc-drag-grip" aria-hidden="true">⋮⋮</span>' : ''}
            <span class="ds-zc-card-title">${escHtml(zoneLabel)}</span>
          </div>
          <div class="ds-zc-card-meta">
            <span class="ds-badge">${zoneNodes.length} asset${zoneNodes.length === 1 ? '' : 's'}</span>
            ${editable ? `<span class="ds-zc-pub-pill${zone.publishedToMain ? ' published' : ''}">${zone.publishedToMain ? 'MAIN' : 'DRAFT'}</span>` : ''}
          </div>
        </div>
        <div class="ds-zc-alarm-bar" data-role="alarm-bar">
          ${renderAlarmBarHtml(zone, rollup)}
        </div>
        <div class="ds-zc-kpis" data-role="kpis">
          ${renderKpisHtml(kpis, editable)}
        </div>
        <div class="ds-zc-card-foot">
          <div class="ds-tb-group">
            ${editable ? `
              <button type="button" class="ds-btn xs" data-config-kpis="${escHtml(zone.zoneId)}" title="Configure Dynamic Live KPIs for this Zone Card">⚙ KPIs</button>
              <button type="button" class="ds-btn xs${zone.publishedToMain ? ' ok' : ''}" data-toggle-publish="${escHtml(zone.zoneId)}" title="${zone.publishedToMain ? 'Published to Main View (click to mark draft)' : 'Publish Zone to Main View'}">${zone.publishedToMain ? '✓ Published' : 'Publish'}</button>
            ` : ''}
          </div>
          <button type="button" class="ds-btn xs primary" data-open-zone="${escHtml(zone.zoneId)}" title="Open Individual Zone Canvas at (0, 0) Origin">Open Zone →</button>
        </div>
      `;

      // Double-click anywhere on card body/header opens individual zone page
      card.addEventListener('dblclick', (ev) => {
        if (ev.target.closest('button')) return;
        store.setActiveZoneId(zone.zoneId);
      });

      // Drag handle in Builder Edit Mode only (strictly locked in Operator / Live Runtime)
      const headEl = card.querySelector('[data-drag-handle]');
      headEl?.addEventListener('pointerdown', (ev) => {
        if (!canEditCards() || ev.button !== 0) return;
        if (ev.target.closest('button')) return;
        ev.preventDefault();
        const curRect = cardRectByZoneId.get(zone.zoneId);
        if (!curRect) return;
        dragState = {
          zoneId: zone.zoneId,
          cardEl: card,
          startClientX: ev.clientX,
          startClientY: ev.clientY,
          origX: curRect.x,
          origY: curRect.y,
          moved: false,
        };
        card.classList.add('is-dragging');
        headEl.setPointerCapture?.(ev.pointerId);
      });

      cardsLayerEl.appendChild(card);
      cardDomByZoneId.set(zone.zoneId, {
        card,
        alarmBar: card.querySelector('[data-role="alarm-bar"]'),
        kpisHost: card.querySelector('[data-role="kpis"]'),
      });
    });

    renderLinksSvg();
    onRollupsUpdated?.(lastAlarmRollups);
  }

  // Zero-rebuild live telemetry & alarm rollup patcher for 60fps SSE updates
  function patchLive() {
    if (disposed || !store.state.scene) return;
    const editable = canEditCards();
    const { zones, rollupsByZoneId, kpisByZoneId } = computeAllRollupsAndKpis();
    renderSummaryHeader(zones, rollupsByZoneId);

    for (const zone of zones) {
      const dom = cardDomByZoneId.get(zone.zoneId);
      if (!dom) continue;
      const rollup = rollupsByZoneId[zone.zoneId];
      const kpis = kpisByZoneId[zone.zoneId] || [];
      applyCardAlarmState(dom.card, rollup);
      if (dom.alarmBar) {
        dom.alarmBar.innerHTML = renderAlarmBarHtml(zone, rollup);
      }
      if (dom.kpisHost) {
        dom.kpisHost.innerHTML = renderKpisHtml(kpis, editable);
      }
    }
    onRollupsUpdated?.(lastAlarmRollups);
  }

  // ==================== DYNAMIC KPI CONFIGURATOR MODAL ====================
  function closeKpiModal() {
    if (activeKpiModalEl) {
      activeKpiModalEl.remove();
      activeKpiModalEl = null;
    }
  }

  function collectZoneAvailableTags(zone) {
    const zoneNodes = store.getZoneNodes(zone.zoneId);
    const nodeMap = new Map(zoneNodes.map((n) => [n.nodeId, n]));
    const seen = new Map();

    // 1. Primary source: real bindings on nodes inside this zone
    for (const b of store.state.scene?.bindings || []) {
      if (!b?.tagKey || !nodeMap.has(b.nodeId)) continue;
      const node = nodeMap.get(b.nodeId);
      if (!seen.has(b.tagKey)) {
        seen.set(b.tagKey, {
          tagKey: b.tagKey,
          suggestedLabel: b.config?.label || `${node?.label || b.nodeId} ${b.roleKey || ''}`.trim(),
          unit: b.config?.unit || store.state.liveValues.get(b.tagKey)?.unit || '',
          source: `Bound (${node?.label || b.nodeId})`,
        });
      }
    }

    // 2. Secondary source: project tags on devices assigned to nodes in this zone
    const zoneDeviceIds = new Set();
    for (const n of zoneNodes) {
      if (Array.isArray(n.deviceIds)) n.deviceIds.forEach((id) => zoneDeviceIds.add(String(id)));
      if (n.deviceId) zoneDeviceIds.add(String(n.deviceId));
    }
    for (const m of store.state.projectTags || []) {
      const tk = String(m?.tag || m?.tagKey || m?.name || '').trim();
      if (!tk || seen.has(tk)) continue;
      const devId = String(m?.deviceId || '').trim();
      if (zoneDeviceIds.size > 0 && devId && !zoneDeviceIds.has(devId)) continue;
      seen.set(tk, {
        tagKey: tk,
        suggestedLabel: m?.label || m?.description || tk,
        unit: m?.unit || '',
        source: devId ? `Device Tag` : 'Project Tag',
      });
    }

    return [...seen.values()];
  }

  function openZoneKpiModal(zone) {
    if (!canEditCards() || !zone) return;
    closeKpiModal();

    const availableTags = collectZoneAvailableTags(zone);
    const draftKpis = Array.isArray(zone.cardConfig?.kpis)
      ? zone.cardConfig.kpis.slice(0, MAX_CARD_KPIS).map((k, idx) => ({
          id: k.id || `kpi_${idx + 1}`,
          label: k.label || '',
          tagKey: k.tagKey || '',
          unit: k.unit || '',
          decimals: k.decimals !== undefined && k.decimals !== null ? String(k.decimals) : '',
          group: k.group || '',
        }))
      : [];

    const backdrop = document.createElement('div');
    backdrop.className = 'ds-modal-backdrop';
    backdrop.innerHTML = `
      <div class="ds-modal wide" role="dialog" aria-modal="true" aria-label="Configure Zone Card KPIs">
        <div class="ds-modal-head">
          <div class="ds-modal-title">
            <span class="ds-badge b-pair">ZONE CARD KPIS</span>
            <span>Configure Dynamic KPIs — ${escHtml(zone.name)}</span>
          </div>
          <button type="button" class="ds-btn xs" id="dsKpiCloseBtn">Close</button>
        </div>
        <div class="ds-modal-body">
          <div class="ds-muted-note">
            Pin up to <strong>${MAX_CARD_KPIS}</strong> live telemetry tags from this zone. Disconnected or BAD-quality tags always render as <strong>--- BAD</strong> or <strong>--- STALE</strong> (ISA-101 3-valued safety).
          </div>
          <div id="dsKpiErrSlot"></div>
          <div class="ds-zc-kpi-editor-list" id="dsKpiRows"></div>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-top:6px;">
            <button type="button" class="ds-btn sm" id="dsKpiAddRowBtn">+ Add KPI Row</button>
            <span class="ds-muted-note" id="dsKpiCountNote"></span>
          </div>
        </div>
        <div class="ds-modal-foot">
          <button type="button" class="ds-btn" id="dsKpiCancelBtn">Cancel</button>
          <button type="button" class="ds-btn primary" id="dsKpiSaveBtn">Save Zone KPIs</button>
        </div>
      </div>
    `;

    const rowsHost = backdrop.querySelector('#dsKpiRows');
    const errSlot = backdrop.querySelector('#dsKpiErrSlot');
    const countNote = backdrop.querySelector('#dsKpiCountNote');
    const addRowBtn = backdrop.querySelector('#dsKpiAddRowBtn');
    const saveBtn = backdrop.querySelector('#dsKpiSaveBtn');

    function renderRows() {
      countNote.textContent = `${draftKpis.length} / ${MAX_CARD_KPIS} KPIs configured (${availableTags.length} zone tag${availableTags.length === 1 ? '' : 's'} detected)`;
      addRowBtn.disabled = draftKpis.length >= MAX_CARD_KPIS;

      if (draftKpis.length === 0) {
        rowsHost.innerHTML = `<div class="ds-muted-note" style="padding:10px 0;">No KPIs pinned yet. Click <strong>+ Add KPI Row</strong> to choose a real tag from this zone.</div>`;
        return;
      }

      const tagOptionsHtml = (selectedTagKey) => {
        const opts = ['<option value="">— Select bound zone tag —</option>'];
        let found = false;
        for (const t of availableTags) {
          const sel = t.tagKey === selectedTagKey ? ' selected' : '';
          if (sel) found = true;
          opts.push(`<option value="${escHtml(t.tagKey)}"${sel}>${escHtml(t.tagKey)} · ${escHtml(t.source)}</option>`);
        }
        if (selectedTagKey && !found) {
          opts.push(`<option value="${escHtml(selectedTagKey)}" selected>${escHtml(selectedTagKey)} (custom)</option>`);
        }
        return opts.join('');
      };

      rowsHost.innerHTML = draftKpis
        .map((row, idx) => `
          <div class="ds-zc-kpi-edit-row" data-kpi-idx="${idx}">
            <div class="ds-field">
              <label class="ds-label">Bound Tag *</label>
              <select class="ds-select sm" data-kpi-field="tagSelect">
                ${tagOptionsHtml(row.tagKey)}
              </select>
            </div>
            <div class="ds-field">
              <label class="ds-label">Tag Key *</label>
              <input type="text" class="ds-input sm" data-kpi-field="tagKey" value="${escHtml(row.tagKey)}" placeholder="e.g. WTP_FLOW_OUT" />
            </div>
            <div class="ds-field">
              <label class="ds-label">Display Label</label>
              <input type="text" class="ds-input sm" data-kpi-field="label" value="${escHtml(row.label)}" placeholder="e.g. Outlet Flow" />
            </div>
            <div class="ds-field" style="max-width:74px;">
              <label class="ds-label">Unit</label>
              <input type="text" class="ds-input sm" data-kpi-field="unit" value="${escHtml(row.unit)}" placeholder="m³/h" />
            </div>
            <div class="ds-field" style="max-width:64px;">
              <label class="ds-label">Dec</label>
              <input type="number" min="0" max="6" class="ds-input sm" data-kpi-field="decimals" value="${escHtml(row.decimals)}" placeholder="1" />
            </div>
            <div class="ds-field" style="max-width:94px;">
              <label class="ds-label">Group</label>
              <input type="text" class="ds-input sm" data-kpi-field="group" value="${escHtml(row.group)}" placeholder="Process" />
            </div>
            <button type="button" class="ds-btn xs danger" data-kpi-remove="${idx}" title="Remove KPI Row" style="align-self:flex-end;">×</button>
          </div>
        `)
        .join('');
    }

    rowsHost.addEventListener('change', (ev) => {
      const rowEl = ev.target.closest('[data-kpi-idx]');
      if (!rowEl) return;
      const idx = Number(rowEl.dataset.kpiIdx);
      const item = draftKpis[idx];
      if (!item) return;

      const field = ev.target.dataset.kpiField;
      if (field === 'tagSelect') {
        const chosen = ev.target.value;
        if (chosen) {
          item.tagKey = chosen;
          const match = availableTags.find((t) => t.tagKey === chosen);
          if (match) {
            if (!item.label) item.label = match.suggestedLabel;
            if (!item.unit && match.unit) item.unit = match.unit;
          }
          renderRows();
        }
      }
    });

    rowsHost.addEventListener('input', (ev) => {
      const rowEl = ev.target.closest('[data-kpi-idx]');
      if (!rowEl) return;
      const idx = Number(rowEl.dataset.kpiIdx);
      const item = draftKpis[idx];
      if (!item) return;
      const field = ev.target.dataset.kpiField;
      if (field && field !== 'tagSelect') {
        item[field] = ev.target.value;
      }
    });

    rowsHost.addEventListener('click', (ev) => {
      const rmBtn = ev.target.closest('[data-kpi-remove]');
      if (!rmBtn) return;
      const idx = Number(rmBtn.dataset.kpiRemove);
      if (Number.isInteger(idx) && idx >= 0 && idx < draftKpis.length) {
        draftKpis.splice(idx, 1);
        renderRows();
      }
    });

    addRowBtn.addEventListener('click', () => {
      if (draftKpis.length >= MAX_CARD_KPIS) return;
      const usedKeys = new Set(draftKpis.map((k) => k.tagKey));
      const nextUnused = availableTags.find((t) => !usedKeys.has(t.tagKey));
      draftKpis.push({
        id: `kpi_${Date.now().toString(36)}_${draftKpis.length + 1}`,
        label: nextUnused?.suggestedLabel || '',
        tagKey: nextUnused?.tagKey || '',
        unit: nextUnused?.unit || '',
        decimals: '',
        group: '',
      });
      renderRows();
    });

    saveBtn.addEventListener('click', async () => {
      errSlot.innerHTML = '';
      const cleaned = [];
      for (let i = 0; i < draftKpis.length; i++) {
        const row = draftKpis[i];
        const tagKey = String(row.tagKey || '').trim();
        if (!tagKey) {
          errSlot.innerHTML = `<div class="ds-inline-error">Row ${i + 1} requires a Tag Key (or remove the empty row).</div>`;
          return;
        }
        const rawDec = String(row.decimals ?? '').trim();
        let decimals = null;
        if (rawDec !== '') {
          const n = Number(rawDec);
          if (!Number.isInteger(n) || n < 0 || n > 6) {
            errSlot.innerHTML = `<div class="ds-inline-error">Row ${i + 1}: Decimals must be an integer between 0 and 6.</div>`;
            return;
          }
          decimals = n;
        }
        cleaned.push({
          id: row.id || `kpi_${i + 1}`,
          label: String(row.label || '').trim() || tagKey,
          tagKey,
          unit: String(row.unit || '').trim(),
          decimals,
          group: String(row.group || '').trim(),
        });
      }

      saveBtn.disabled = true;
      saveBtn.textContent = 'Saving…';
      try {
        await actions.updateZone?.(zone.zoneId, {
          cardConfig: {
            ...(zone.cardConfig || {}),
            kpis: cleaned,
          },
        });
        closeKpiModal();
      } catch (err) {
        errSlot.innerHTML = `<div class="ds-inline-error">${escHtml(err?.message || 'Failed to save KPIs.')}</div>`;
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save Zone KPIs';
      }
    });

    backdrop.querySelector('#dsKpiCloseBtn').addEventListener('click', closeKpiModal);
    backdrop.querySelector('#dsKpiCancelBtn').addEventListener('click', closeKpiModal);
    backdrop.addEventListener('click', (ev) => {
      if (ev.target === backdrop) closeKpiModal();
    });

    document.body.appendChild(backdrop);
    activeKpiModalEl = backdrop;
    renderRows();
  }

  // ==================== EVENT DELEGATION & DRAG PERSISTENCE ====================
  function onPointerMove(ev) {
    if (!dragState || disposed) return;
    const dx = ev.clientX - dragState.startClientX;
    const dy = ev.clientY - dragState.startClientY;
    if (Math.abs(dx) > 2 || Math.abs(dy) > 2) dragState.moved = true;

    const snap = store.state.snapToGrid ? 20 : 1;
    const nx = Math.max(16, Math.round((dragState.origX + dx) / snap) * snap);
    const ny = Math.max(16, Math.round((dragState.origY + dy) / snap) * snap);

    dragState.cardEl.style.left = `${nx}px`;
    dragState.cardEl.style.top = `${ny}px`;

    const rect = cardRectByZoneId.get(dragState.zoneId);
    if (rect) {
      rect.x = nx;
      rect.y = ny;
      syncCanvasBounds();
      renderLinksSvg();
    }
  }

  function onPointerUp() {
    if (!dragState || disposed) return;
    const finished = dragState;
    dragState = null;
    finished.cardEl.classList.remove('is-dragging');

    if (finished.moved) {
      const rect = cardRectByZoneId.get(finished.zoneId);
      if (rect) {
        actions.saveZoneLayouts?.([
          {
            zoneId: finished.zoneId,
            mainPos2d: {
              x: Math.round(rect.x),
              y: Math.round(rect.y),
              width: Math.round(rect.width),
              height: Math.round(rect.height),
            },
          },
        ]);
      }
    }
  }

  cardsLayerEl.addEventListener('click', async (ev) => {
    const openBtn = ev.target.closest('[data-open-zone]');
    if (openBtn) {
      store.setActiveZoneId(openBtn.dataset.openZone);
      return;
    }

    const kpiBtn = ev.target.closest('[data-config-kpis]');
    if (kpiBtn) {
      const zone = store.getZoneById(kpiBtn.dataset.configKpis);
      if (zone) openZoneKpiModal(zone);
      return;
    }

    const pubBtn = ev.target.closest('[data-toggle-publish]');
    if (pubBtn) {
      const zone = store.getZoneById(pubBtn.dataset.togglePublish);
      if (zone) {
        await actions.publishZone?.(zone.zoneId, { published: !zone.publishedToMain });
      }
      return;
    }

    const ackBtn = ev.target.closest('[data-ack-zone]');
    if (ackBtn) {
      if (!canAckAlarms()) {
        toast('Read-only role cannot acknowledge alarms (IEC 62443 RBAC).');
        return;
      }
      const zoneId = ackBtn.dataset.ackZone;
      const rollup = lastAlarmRollups[zoneId];
      const unacked = (rollup?.activeAlarms || []).filter((a) => !a.acked);
      if (unacked.length > 0) {
        ackBtn.disabled = true;
        try {
          await actions.ackZoneAlarms?.(zoneId, unacked);
        } finally {
          // Ensure failed/partial ACK attempts never leave the ACK button permanently disabled
          if (ackBtn.isConnected) {
            ackBtn.disabled = false;
          }
        }
      }
    }
  });

  addZoneBtn?.addEventListener('click', () => {
    if (!canEditCards()) return;
    actions.openZonesSetupModal?.();
  });

  autoArrangeBtn?.addEventListener('click', async () => {
    if (!canEditCards()) return;
    const zones = store.getZones();
    if (zones.length === 0) return;
    const dp = store.state.displayProfile;
    const targetW = Number(dp?.width) > 0 ? Math.min(Number(dp.width), 1600) : 1440;
    const targetH = Number(dp?.height) > 0 ? Math.min(Number(dp.height), 920) : 820;
    const grid = computeDefaultZoneCardPositions(zones, targetW, targetH);
    const layouts = zones.map((z, idx) => ({
      zoneId: z.zoneId,
      mainPos2d: {
        x: grid[idx].x,
        y: grid[idx].y,
        width: grid[idx].width,
        height: grid[idx].height,
      },
    }));
    await actions.saveZoneLayouts?.(layouts);
  });

  switchCompBtn?.addEventListener('click', () => {
    actions.switchMainViewMode?.('components');
  });

  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);

  const unsubs = [
    store.on('scene', render),
    store.on('zones', render),
    store.on('studioMode', render),
    store.on('alarmAck', patchLive),
    store.on('mainViewMode', render),
    store.on('displayProfile', render),
  ];

  return {
    render,
    patchLive,
    getAlarmRollups() {
      return lastAlarmRollups;
    },
    dispose() {
      disposed = true;
      closeKpiModal();
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      unsubs.forEach((u) => u());
      cardRectByZoneId.clear();
      cardDomByZoneId.clear();
    },
  };
}
