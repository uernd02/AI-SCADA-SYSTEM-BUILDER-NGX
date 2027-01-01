// Pure Presentation & View-State Layer for P4 Live 2D/3D Studio & Telemetry.
// Imports ONLY from ../contracts/hostBridge.js, ./api.js, ./domain.js, and ./inspectorView.js.
// Dynamically imports /modules/design-studio/ui.js ONLY on explicit user switch to 'studio' mode
// to guarantee dual-WebGL protection alongside the upper Workstation Console.

import {
  bindProjectSelector,
  buildProjectBannerHtml,
  deviceStateChipClass,
  ensureP4LiveShellStyles,
  escHtml,
  formatLiveVal,
  formatShortTime,
  qualityChipClass,
  resolveActiveProject,
} from '../contracts/hostBridge.js';
import {
  fetchBlueprintMeta,
  fetchDeviceInspectorSnapshot,
  fetchStudioSnapshot,
  writeTagValue,
} from './api.js';
import {
  computeTagRangePct,
  parseWritePayload,
  summarizeDeviceTelemetry,
} from './domain.js';
import { renderLiveDeviceInspector } from './inspectorView.js';

const DESIGN_STUDIO_MODULE_URL = '/modules/design-studio/ui.js';
const INSPECTOR_OWNER_ID = 'p4-live-studio';
const POLL_INTERVAL_MS = 3000;
const MAX_SPARK_SAMPLES = 40;
const mountedPanes = new WeakMap();

function clipText(str, maxChars) {
  const s = String(str ?? '');
  if (s.length <= maxChars) return s;
  return `${s.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function getDeviceVisualState(devState) {
  const s = String(devState || '').toLowerCase();
  if (s === 'connected') {
    return {
      label: 'ONLINE',
      barColor: 'var(--status-ok)',
      wireColor: 'var(--status-ok)',
      markerId: 'p4sFlowArrowOk',
      badgeColor: 'var(--status-ok)',
      breaker: 'closed',
      isOnline: true,
      isError: false,
    };
  }
  if (s === 'connecting' || s === 'stale') {
    return {
      label: s === 'connecting' ? 'CONN' : 'STALE',
      barColor: 'var(--status-warn)',
      wireColor: 'var(--status-warn)',
      markerId: 'p4sFlowArrowWarn',
      badgeColor: 'var(--status-warn)',
      breaker: 'warn',
      isOnline: false,
      isError: false,
    };
  }
  if (s === 'error') {
    return {
      label: 'ERROR',
      barColor: 'var(--alarm-crit)',
      wireColor: 'var(--alarm-crit)',
      markerId: 'p4sFlowArrowCrit',
      badgeColor: 'var(--alarm-crit)',
      breaker: 'open',
      isOnline: false,
      isError: true,
    };
  }
  return {
    label: 'OFFLINE',
    barColor: 'var(--equip-deenergized)',
    wireColor: 'var(--equip-deenergized)',
    markerId: 'p4sFlowArrow',
    badgeColor: 'var(--text-muted)',
    breaker: 'open',
    isOnline: false,
    isError: false,
  };
}

function renderProtocolGlyphSvg(protocol, x, y, stroke) {
  const p = String(protocol || '').toLowerCase();
  if (p.includes('opc')) {
    return `
      <g transform="translate(${x},${y})" fill="none" stroke="${stroke}" stroke-width="1.2">
        <rect x="1" y="2" width="14" height="12" rx="1.5"/>
        <circle cx="5.5" cy="8" r="2"/>
        <path d="M9.5 6 L12.5 8 L9.5 10"/>
      </g>`;
  }
  if (p.includes('mqtt')) {
    return `
      <g transform="translate(${x},${y})" fill="none" stroke="${stroke}" stroke-width="1.2">
        <circle cx="4" cy="12" r="1.5" fill="${stroke}"/>
        <path d="M4 8 A4 4 0 0 1 8 12"/>
        <path d="M4 4 A8 8 0 0 1 12 12"/>
      </g>`;
  }
  if (p.includes('bacnet')) {
    return `
      <g transform="translate(${x},${y})" fill="none" stroke="${stroke}" stroke-width="1.2">
        <rect x="2" y="2" width="12" height="12" rx="1"/>
        <line x1="2" y1="6.5" x2="14" y2="6.5"/>
        <line x1="7" y1="6.5" x2="7" y2="14"/>
      </g>`;
  }
  // Default IEC PLC / Modbus RTU / Field Device glyph
  return `
    <g transform="translate(${x},${y})" fill="none" stroke="${stroke}" stroke-width="1.2">
      <rect x="1.5" y="2" width="13" height="12" rx="1.5"/>
      <line x1="4.5" y1="5.5" x2="11.5" y2="5.5"/>
      <line x1="4.5" y1="8.5" x2="9.5" y2="8.5"/>
      <circle cx="11.5" cy="11" r="1.1" fill="${stroke}"/>
    </g>`;
}

function qualitySvgColor(quality) {
  const q = String(quality || '').toUpperCase();
  if (q === 'GOOD') return 'var(--text-primary)';
  if (q === 'STALE' || q === 'CONNECTING') return 'var(--status-warn)';
  if (q === 'BAD' || q === 'ERROR') return 'var(--alarm-crit)';
  return 'var(--text-secondary)';
}

function buildLiveSynopticSvg(inst) {
  const snap = inst.snapshot;
  const devices = Array.isArray(snap?.devices) ? snap.devices : [];
  const kpis = snap?.kpis || {};
  const projectLabel = snap?.projectName || inst.projectName || inst.projectId || 'SCADA Project';

  const maxVisibleDevices = 16;
  const visibleDevices = devices.slice(0, maxVisibleDevices);
  const hiddenCount = Math.max(0, devices.length - visibleDevices.length);

  const topCount = visibleDevices.length <= 1 ? visibleDevices.length : Math.ceil(visibleDevices.length / 2);
  const botCount = Math.max(0, visibleDevices.length - topCount);
  const maxCols = Math.max(1, topCount, botCount);

  const vbW = maxCols <= 4 ? 780 : maxCols <= 6 ? 960 : 1120;
  const vbH = botCount > 0 ? 416 : 316;
  const padX = 16;
  const busY = botCount > 0 ? 202 : 216;
  const topY = 44;
  const botY = 250;
  const boxH = 112;
  const gap = maxCols <= 4 ? 12 : 9;
  const legY = vbH - 36;

  const devicesTotal = Number(kpis.devicesTotal ?? devices.length);
  const devicesOnline = Number(kpis.devicesOnline ?? devices.filter((d) => String(d.state).toLowerCase() === 'connected').length);
  const goodRatePct = Number(kpis.goodRatePct ?? 0);
  const tagsTotal = Number(kpis.tagsTotal ?? 0);

  const busHealthy = devicesTotal > 0 && devicesOnline === devicesTotal;
  const busStatusTxt = devicesTotal === 0
    ? 'NO DEVICES CONFIGURED'
    : busHealthy
      ? 'RUNTIME BUS · NOMINAL'
      : devicesOnline > 0
        ? `PARTIAL ONLINE (${devicesOnline}/${devicesTotal})`
        : 'DEGRADED · DEVICES OFFLINE';
  const busStatusCol = devicesTotal === 0
    ? 'var(--text-muted)'
    : busHealthy
      ? 'var(--status-ok)'
      : devicesOnline > 0
        ? 'var(--status-warn)'
        : 'var(--alarm-crit)';
  const busStrokeCol = devicesTotal === 0
    ? 'var(--border-strong)'
    : devicesOnline === 0
      ? 'var(--status-warn)'
      : 'var(--flow-cyan)';

  const renderDeviceNode = (dev, x, y, boxW, isTop) => {
    const vis = getDeviceVisualState(dev.state);
    const isFiltered = Boolean(inst.selectedDeviceId && inst.selectedDeviceId === dev.id);
    const isInspected = Boolean(inst.inspectedDeviceId && inst.inspectedDeviceId === dev.id);
    const isSel = isFiltered || isInspected;
    const boxStroke = isSel
      ? 'var(--flow-cyan)'
      : vis.isError
        ? 'var(--alarm-crit)'
        : vis.label === 'CONN' || vis.label === 'STALE'
          ? 'var(--status-warn)'
          : 'var(--equip-stroke)';
    const boxFill = vis.isError ? 'var(--alarm-crit-bg)' : 'var(--equip-fill)';
    const strokeW = isSel || vis.isError ? '2.2' : '1.3';

    const cx = +(x + boxW / 2).toFixed(1);
    const lineY1 = isTop ? y + boxH : busY;
    const lineY2 = isTop ? busY - 4 : y - 4;
    const brkY = Math.round((lineY1 + lineY2) / 2);

    const maxNameChars = Math.max(10, Math.floor((boxW - 76) / 6.3));
    const maxMetaChars = Math.max(14, Math.floor((boxW - 22) / 5.7));
    const maxTagNameChars = Math.max(8, Math.floor((boxW - 88) / 5.6));
    const maxTagValChars = Math.max(7, Math.floor((boxW - 92) / 5.8));

    const devTags = Array.from(inst.synopticTagsByDevice.get(dev.id)?.values() || []).slice(0, 2);
    const tagCountNum = Number(dev.tagCount ?? 0);
    const goodTagNum = Number(dev.goodTagCount ?? 0);
    const protoUpper = String(dev.protocol || 'FIELD').toUpperCase();

    const breakerMark = vis.breaker === 'closed'
      ? '<line x1="6" y1="2" x2="6" y2="10" stroke="var(--status-ok)" stroke-width="1.8"/>'
      : vis.breaker === 'warn'
        ? '<line x1="6" y1="2" x2="6" y2="10" stroke="var(--status-warn)" stroke-width="1.8" stroke-dasharray="2 2"/>'
        : '<line x1="3" y1="9" x2="9" y2="3" stroke="var(--alarm-crit)" stroke-width="1.8"/>';

    let readingsSvg = '';
    if (devTags.length === 0) {
      readingsSvg = `
        <text x="${x + 10}" y="${y + 79}" font-family="var(--font-mono)" font-size="9.2" fill="var(--text-muted)">
          ${tagCountNum > 0 ? `${tagCountNum} mapped tags · click to inspect` : 'No mapped tags'}
        </text>`;
    } else {
      readingsSvg = devTags.map((tg, idx) => {
        const rowY = y + 75 + idx * 16;
        const valTxt = formatLiveVal(tg.value, tg.unit);
        const valColor = qualitySvgColor(tg.quality);
        return `
          <text x="${x + 10}" y="${rowY}" font-family="var(--font-mono)" font-size="9.2" fill="var(--text-secondary)">${escHtml(clipText(tg.tag, maxTagNameChars))}</text>
          <text x="${x + boxW - 8}" y="${rowY}" text-anchor="end" font-family="var(--font-mono)" font-size="9.6" font-weight="700" fill="${valColor}">${escHtml(clipText(valTxt, maxTagValChars))}</text>
        `;
      }).join('');
    }

    const tooltip = `${dev.name || dev.id} (${protoUpper}) · ${vis.label} · ${goodTagNum}/${tagCountNum} GOOD${dev.endpoint ? ` · ${dev.endpoint}` : ''}`;

    return `
      <line x1="${cx}" y1="${lineY1}" x2="${cx}" y2="${lineY2}"
        stroke="${isSel ? 'var(--flow-cyan)' : vis.wireColor}"
        stroke-width="${isSel ? '2.4' : '1.8'}"
        marker-end="url(#${isSel ? 'p4sFlowArrow' : vis.markerId})"
        class="${vis.isOnline ? 'flow-dash' : ''}" />
      <circle cx="${cx}" cy="${busY}" r="3.2" fill="${isSel ? 'var(--flow-cyan)' : vis.wireColor}" />
      <g transform="translate(${cx - 6},${brkY - 6})">
        <rect width="12" height="12" rx="1" fill="var(--bg-panel)" stroke="var(--border-strong)" stroke-width="1"/>
        ${breakerMark}
      </g>
      <g class="sld-node" data-p4s-dev-node="${escHtml(dev.id)}" tabindex="0" role="button" aria-pressed="${isSel ? 'true' : 'false'}" aria-label="Filter telemetry by ${escHtml(dev.name || dev.id)}">
        <title>${escHtml(tooltip)}</title>
        <rect class="node-box" x="${x}" y="${y}" width="${boxW}" height="${boxH}" rx="2" fill="${boxFill}" stroke="${boxStroke}" stroke-width="${strokeW}" />
        <rect x="${x}" y="${y}" width="4" height="${boxH}" fill="${vis.barColor}" />
        ${renderProtocolGlyphSvg(dev.protocol, x + 9, y + 8, isSel ? 'var(--flow-cyan)' : 'var(--text-secondary)')}
        <text x="${x + 29}" y="${y + 20}" font-family="var(--font-mono)" font-size="11" font-weight="700" fill="var(--text-primary)">${escHtml(clipText(dev.name || dev.id, maxNameChars))}</text>
        <text x="${x + boxW - 8}" y="${y + 19}" text-anchor="end" font-family="var(--font-mono)" font-size="8.8" font-weight="700" fill="${vis.badgeColor}">${escHtml(vis.label)}</text>
        <text x="${x + 10}" y="${y + 39}" font-family="var(--font-mono)" font-size="9.2" fill="var(--text-secondary)">${escHtml(clipText(`${protoUpper} · ${goodTagNum}/${tagCountNum} GOOD`, maxMetaChars))}</text>
        ${isSel ? `<text x="${x + boxW - 8}" y="${y + 39}" text-anchor="end" font-family="var(--font-mono)" font-size="8.2" font-weight="700" fill="var(--flow-cyan)">${isFiltered ? 'FILTERED' : 'INSPECTING'}</text>` : ''}
        <line x1="${x + 8}" y1="${y + 50}" x2="${x + boxW - 8}" y2="${y + 50}" stroke="var(--border-hairline)" stroke-width="1" />
        ${readingsSvg}
      </g>
    `;
  };

  let nodesSvg = '';
  if (visibleDevices.length === 0) {
    nodesSvg = `
      <rect x="${vbW / 2 - 190}" y="${busY - 94}" width="380" height="62" rx="2" fill="var(--bg-panel)" stroke="var(--border-subtle)" stroke-width="1" />
      <text x="${vbW / 2}" y="${busY - 66}" text-anchor="middle" font-family="var(--font-mono)" font-size="11.5" font-weight="700" fill="var(--text-secondary)">No Field Devices Connected in This Project</text>
      <text x="${vbW / 2}" y="${busY - 48}" text-anchor="middle" font-family="var(--font-mono)" font-size="9.5" fill="var(--text-muted)">Add devices &amp; tag mappings or launch Full 2D/3D Studio above</text>
    `;
  } else {
    const topDevs = visibleDevices.slice(0, topCount);
    const botDevs = visibleDevices.slice(topCount);

    const layoutRow = (row, y, isTop) => {
      if (!row.length) return '';
      const n = row.length;
      const usableW = vbW - padX * 2;
      const rawBoxW = Math.floor((usableW - gap * (n - 1)) / n);
      const boxW = Math.max(132, Math.min(260, rawBoxW));
      const rowTotalW = n * boxW + (n - 1) * gap;
      const startX = Math.round(padX + Math.max(0, (usableW - rowTotalW) / 2));
      return row.map((dev, idx) => renderDeviceNode(dev, startX + idx * (boxW + gap), y, boxW, isTop)).join('');
    };

    nodesSvg = layoutRow(topDevs, topY, true) + layoutRow(botDevs, botY, false);
  }

  const busSummaryTxt = `${devicesOnline}/${devicesTotal} ONLINE · ${tagsTotal} TAGS · ${goodRatePct.toFixed(0)}% GOOD`;
  const rightLegendTxt = hiddenCount > 0
    ? `+${hiddenCount} MORE IN DEVICE FILTER · CLICK NODE TO INSPECT & FILTER · 0 WEBGL`
    : 'CLICK DEVICE NODE TO INSPECT & FILTER · ZERO EXTRA WEBGL';

  return `
    <svg class="sld-svg" id="p4sSldSvg" viewBox="0 0 ${vbW} ${vbH}" preserveAspectRatio="xMidYMid meet" style="min-height:${botCount > 0 ? 368 : 286}px;">
      <defs>
        <pattern id="p4sGridPat" width="20" height="20" patternUnits="userSpaceOnUse">
          <path d="M 20 0 L 0 0 0 20" fill="none" stroke="var(--sld-grid)" stroke-width="0.7" />
        </pattern>
        <marker id="p4sFlowArrow" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto">
          <path d="M 0 1.5 L 9 5 L 0 8.5 z" style="fill:var(--flow-cyan);" />
        </marker>
        <marker id="p4sFlowArrowOk" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto">
          <path d="M 0 1.5 L 9 5 L 0 8.5 z" style="fill:var(--status-ok);" />
        </marker>
        <marker id="p4sFlowArrowWarn" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto">
          <path d="M 0 1.5 L 9 5 L 0 8.5 z" style="fill:var(--status-warn);" />
        </marker>
        <marker id="p4sFlowArrowCrit" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto">
          <path d="M 0 1.5 L 9 5 L 0 8.5 z" style="fill:var(--alarm-crit);" />
        </marker>
      </defs>
      <rect x="0" y="0" width="${vbW}" height="${vbH}" fill="url(#p4sGridPat)" />
      <text x="${padX}" y="22" font-family="var(--font-mono)" font-size="11" font-weight="700" fill="var(--text-secondary)">
        IEC 60617 LIVE SYNOPTIC · ${escHtml(clipText(projectLabel, 44))} (${devicesTotal} ${devicesTotal === 1 ? 'Device' : 'Devices'})
      </text>
      <text x="${vbW - padX}" y="22" text-anchor="end" font-family="var(--font-mono)" font-size="10" font-weight="700" fill="${busStatusCol}">
        ${escHtml(busStatusTxt)}
      </text>
      <line x1="${padX}" y1="${busY}" x2="${vbW - padX}" y2="${busY}" stroke="${busStrokeCol}" stroke-width="4" />
      ${nodesSvg}
      <g pointer-events="none">
        <rect x="${padX}" y="${busY - 19}" width="212" height="14" rx="2" fill="var(--sld-bg)" stroke="var(--border-hairline)" stroke-width="0.8" fill-opacity="0.96" />
        <text x="${padX + 6}" y="${busY - 9}" font-family="var(--font-mono)" font-size="8.8" fill="var(--text-muted)">
          LIVE FIELD BUS · ${escHtml(clipText(projectLabel, 20))}
        </text>
        <rect x="${vbW - padX - 224}" y="${busY - 19}" width="224" height="14" rx="2" fill="var(--sld-bg)" stroke="var(--border-hairline)" stroke-width="0.8" fill-opacity="0.96" />
        <text x="${vbW - padX - 6}" y="${busY - 9}" text-anchor="end" font-family="var(--font-mono)" font-size="8.8" fill="var(--flow-cyan)">
          ${escHtml(busSummaryTxt)}
        </text>
      </g>
      <rect x="${padX}" y="${legY}" width="${vbW - padX * 2}" height="26" rx="2" fill="var(--bg-panel)" stroke="var(--border-subtle)" stroke-width="1" />
      <rect x="${padX + 10}" y="${legY + 8}" width="3.5" height="10" fill="var(--status-ok)" />
      <text x="${padX + 19}" y="${legY + 16.5}" font-family="var(--font-mono)" font-size="9.2" fill="var(--text-secondary)">Online</text>
      <rect x="${padX + 68}" y="${legY + 8}" width="3.5" height="10" fill="var(--status-warn)" />
      <text x="${padX + 77}" y="${legY + 16.5}" font-family="var(--font-mono)" font-size="9.2" fill="var(--text-secondary)">Conn/Stale</text>
      <rect x="${padX + 146}" y="${legY + 8}" width="3.5" height="10" fill="var(--alarm-crit)" />
      <text x="${padX + 155}" y="${legY + 16.5}" font-family="var(--font-mono)" font-size="9.2" fill="var(--text-secondary)">Error</text>
      <rect x="${padX + 198}" y="${legY + 8}" width="3.5" height="10" fill="var(--equip-deenergized)" />
      <text x="${padX + 207}" y="${legY + 16.5}" font-family="var(--font-mono)" font-size="9.2" fill="var(--text-secondary)">Offline</text>
      <rect x="${padX + 258}" y="${legY + 8}" width="3.5" height="10" fill="var(--flow-cyan)" />
      <text x="${padX + 267}" y="${legY + 16.5}" font-family="var(--font-mono)" font-size="9.2" fill="var(--text-secondary)">Selected</text>
      <text x="${vbW - padX - 10}" y="${legY + 16.5}" text-anchor="end" font-family="var(--font-mono)" font-size="8.8" fill="var(--text-muted)">
        ${escHtml(rightLegendTxt)}
      </text>
    </svg>
  `;
}

function unmountDesignStudio(inst) {
  if (!inst) return;
  inst.studioMountSeq += 1;
  const active = inst.designStudioMount;
  inst.designStudioMount = null;
  if (active) {
    try {
      active.mod?.unmountModule?.(active.hostEl);
    } catch {
      // ignore design-studio unmount error
    }
    if (active.hostEl) {
      active.hostEl.innerHTML = '';
    }
  }
}

async function mountDesignStudio(inst) {
  const stageHost = inst.pane.querySelector('[data-p4s-studio-host]');
  if (!stageHost) return;

  unmountDesignStudio(inst);
  const mySeq = ++inst.studioMountSeq;

  stageHost.innerHTML = `
    <div class="p4-live-empty" style="margin:14px;">
      Lazily loading Full 2D/3D Design Studio for <strong>${escHtml(inst.projectName || inst.projectId)}</strong>…
    </div>
  `;

  try {
    const mod = await import(DESIGN_STUDIO_MODULE_URL);
    if (inst.disposed || inst.mode !== 'studio' || inst.studioMountSeq !== mySeq) {
      return;
    }
    if (typeof mod?.renderModule !== 'function') {
      throw new Error('Design Studio module does not export renderModule().');
    }

    stageHost.innerHTML = '';
    const studioCtx = {
      ...inst.ctx,
      projectId: inst.projectId,
      runtimeProjectId: inst.projectId,
      projectName: inst.projectName,
      role: inst.role,
      actor: inst.actor,
      getProjectId: () => inst.projectId,
      getProjectName: () => inst.projectName,
    };

    inst.designStudioMount = { mod, hostEl: stageHost };
    await mod.renderModule(stageHost, studioCtx);

    if (inst.disposed || inst.mode !== 'studio' || inst.studioMountSeq !== mySeq) {
      try {
        mod.unmountModule?.(stageHost);
      } catch {
        // ignore cleanup error
      }
      stageHost.innerHTML = '';
      if (inst.designStudioMount?.hostEl === stageHost) {
        inst.designStudioMount = null;
      }
    }
  } catch (err) {
    if (inst.disposed || inst.mode !== 'studio' || inst.studioMountSeq !== mySeq) return;
    inst.designStudioMount = null;
    stageHost.innerHTML = `
      <div class="p4-live-err" style="margin:12px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
        <span>Failed to mount Full 2D/3D Design Studio: ${escHtml(err?.message || 'Unknown error')}</span>
        <div style="display:flex;gap:6px;">
          <button type="button" class="btn sm" data-p4s-retry-studio>Retry Mount</button>
          <button type="button" class="btn sm primary" data-p4s-fallback-2d>Return to 2D Live Synoptic</button>
        </div>
      </div>
    `;
    stageHost.querySelector('[data-p4s-retry-studio]')?.addEventListener('click', () => {
      void mountDesignStudio(inst);
    });
    stageHost.querySelector('[data-p4s-fallback-2d]')?.addEventListener('click', () => {
      switchStageMode(inst, '2d-live');
    });
  }
}

function renderStagePanel(inst) {
  const titleEl = inst.pane.querySelector('[data-p4s-stage-title]');
  const actionsEl = inst.pane.querySelector('[data-p4s-stage-actions]');
  const body2dEl = inst.pane.querySelector('[data-p4s-stage-2d]');
  const bodyStudioEl = inst.pane.querySelector('[data-p4s-stage-studio]');

  inst.pane.querySelectorAll('[data-p4s-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.p4sMode === inst.mode);
  });

  if (inst.mode === 'studio') {
    if (titleEl) titleEl.textContent = 'Full 2D / 3D Design Studio · On-Demand Lazy Mount';
    if (actionsEl) {
      actionsEl.innerHTML = `
        <span class="chip warn">WEBGL ACTIVE · SWITCH TO 2D TO FREE GPU</span>
        <button type="button" class="btn sm" data-p4s-back-2d>← Return to 2D Synoptic</button>
      `;
      actionsEl.querySelector('[data-p4s-back-2d]')?.addEventListener('click', () => {
        switchStageMode(inst, '2d-live');
      });
    }
    if (body2dEl) body2dEl.style.display = 'none';
    if (bodyStudioEl) bodyStudioEl.style.display = 'block';
    return;
  }

  // Default 2d-live mode (Zero extra WebGL context)
  if (titleEl) titleEl.textContent = '2D Live Synoptic Schematic · Real Project Devices & Tags';
  if (actionsEl) {
    const selDev = (inst.snapshot?.devices || []).find((d) => d.id === inst.selectedDeviceId);
    const hasInspector = Boolean(inst.ctx?.liveInspector || inst.inspectorSlot);
    const inspOpen = Boolean(inst.ctx?.liveInspector ? inst.ctx.liveInspector.isOpen() : inst.ctx?.inspector?.isOpen?.());
    actionsEl.innerHTML = `
      <span class="chip ok">0 EXTRA WEBGL</span>
      ${selDev
        ? `<span class="chip cyan">Selected: ${escHtml(selDev.name || selDev.id)}</span>
           <button type="button" class="btn sm" data-p4s-stage-clear>Clear Filter</button>`
        : '<span class="chip">Click any device box to inspect &amp; filter</span>'}
      ${hasInspector && !inspOpen
        ? '<button type="button" class="btn sm" data-p4s-open-insp title="Open Right Device Inspector">Open Inspector</button>'
        : ''}
    `;
    actionsEl.querySelector('[data-p4s-stage-clear]')?.addEventListener('click', () => {
      setSelectedDevice(inst, '', { syncInspector: false });
    });
    actionsEl.querySelector('[data-p4s-open-insp]')?.addEventListener('click', () => {
      if (inst.ctx?.liveInspector) {
        inst.ctx.liveInspector.open();
      } else {
        inst.ctx?.inspector?.open?.();
        syncRightInspector(inst);
      }
      renderStagePanel(inst);
    });
  }
  if (bodyStudioEl) bodyStudioEl.style.display = 'none';
  if (body2dEl) {
    body2dEl.style.display = 'block';
    body2dEl.innerHTML = buildLiveSynopticSvg(inst);
    body2dEl.querySelectorAll('[data-p4s-dev-node]').forEach((nodeEl) => {
      const devId = nodeEl.getAttribute('data-p4s-dev-node') || '';
      const selectNode = () => {
        setSelectedDevice(inst, devId, { openInspector: true, syncInspector: true });
      };
      nodeEl.addEventListener('click', selectNode);
      nodeEl.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          selectNode();
        }
      });
    });
  }
}

function switchStageMode(inst, nextMode) {
  const normalized = nextMode === 'studio' ? 'studio' : '2d-live';
  if (inst.mode === normalized) return;
  inst.mode = normalized;

  if (normalized === '2d-live') {
    // CRITICAL DUAL-WEBGL PROTECTION: immediately free Design Studio WebGL & SSE resources
    unmountDesignStudio(inst);
    renderStagePanel(inst);
  } else {
    renderStagePanel(inst);
    void mountDesignStudio(inst);
  }
  syncRightInspector(inst);
}

function showFeedback(inst, kind, text) {
  inst.feedback = text ? { kind, text } : null;
  if (inst.feedbackTimer) {
    clearTimeout(inst.feedbackTimer);
    inst.feedbackTimer = null;
  }
  renderFeedbackSlot(inst);
  if (text && kind === 'ok') {
    inst.feedbackTimer = setTimeout(() => {
      inst.feedbackTimer = null;
      if (!inst.disposed) {
        inst.feedback = null;
        renderFeedbackSlot(inst);
      }
    }, 4500);
  }
}

function renderFeedbackSlot(inst) {
  const slot = inst.pane.querySelector('[data-p4s-feedback]');
  if (!slot) return;
  if (!inst.feedback?.text) {
    slot.innerHTML = '';
    return;
  }
  const cls = inst.feedback.kind === 'err' ? 'p4-live-err' : 'p4-live-ok';
  slot.innerHTML = `
    <div class="${cls}" style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
      <span>${escHtml(inst.feedback.text)}</span>
      <button type="button" class="btn sm" data-p4s-dismiss-fb>Dismiss</button>
    </div>
  `;
  slot.querySelector('[data-p4s-dismiss-fb]')?.addEventListener('click', () => {
    inst.feedback = null;
    renderFeedbackSlot(inst);
  });
}

function renderWriteBar(inst) {
  const slot = inst.pane.querySelector('[data-p4s-write-bar]');
  if (!slot) return;
  const target = inst.writeTarget;
  if (!target || inst.isViewer) {
    slot.innerHTML = '';
    return;
  }

  const busy = inst.writeBusyIds.has(target.mappingId);
  const hasMin = target.writeMin !== null && target.writeMin !== undefined && Number.isFinite(Number(target.writeMin));
  const hasMax = target.writeMax !== null && target.writeMax !== undefined && Number.isFinite(Number(target.writeMax));
  const boundsTxt = hasMin || hasMax
    ? `Range: ${hasMin ? target.writeMin : '−∞'} .. ${hasMax ? target.writeMax : '+∞'}`
    : `Type: ${target.dataType || 'string'}`;
  const isBool = ['bool', 'boolean'].includes(String(target.dataType || '').toLowerCase());

  slot.innerHTML = `
    <div class="p4-live-toolbar" style="background:var(--bg-elevated);border-bottom:1px solid var(--flow-cyan-border);justify-content:space-between;">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:11px;">
        <span class="chip cyan">WRITE TAG</span>
        <strong class="num" style="color:var(--text-primary);">${escHtml(target.tag)}</strong>
        <span style="color:var(--text-muted);">${escHtml(target.deviceName || target.deviceId)} · ${escHtml(boundsTxt)}</span>
        <span style="color:var(--text-secondary);">Current: <strong class="num">${escHtml(formatLiveVal(target.value, target.unit))}</strong></span>
      </div>
      <form data-p4s-write-form style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
        ${isBool
          ? `<select class="tb-select" data-p4s-write-input style="height:24px;min-width:100px;font-size:11px;" ${busy ? 'disabled' : ''}>
               <option value="true" ${target.value === true ? 'selected' : ''}>TRUE</option>
               <option value="false" ${target.value === false ? 'selected' : ''}>FALSE</option>
             </select>`
          : `<input class="input num" type="text" data-p4s-write-input value="${escHtml(inst.writeDraft)}" placeholder="${escHtml(`New value${target.unit ? ` (${target.unit})` : ''}`)}" style="width:140px;height:24px;font-size:11px;padding:2px 6px;" ${busy ? 'disabled' : ''} />`}
        <button type="submit" class="btn sm primary" ${busy ? 'disabled' : ''}>${busy ? 'Writing…' : 'Send Write'}</button>
        <button type="button" class="btn sm" data-p4s-write-cancel ${busy ? 'disabled' : ''}>Cancel</button>
      </form>
    </div>
  `;

  const inputEl = slot.querySelector('[data-p4s-write-input]');
  if (inputEl && inputEl.tagName === 'INPUT') {
    inputEl.addEventListener('input', () => {
      inst.writeDraft = inputEl.value;
    });
    inputEl.focus();
    inputEl.select();
  }

  slot.querySelector('[data-p4s-write-cancel]')?.addEventListener('click', () => {
    inst.writeTarget = null;
    inst.writeDraft = '';
    renderWriteBar(inst);
  });

  slot.querySelector('[data-p4s-write-form]')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (inst.isViewer || inst.disposed) return;
    const rawVal = inputEl ? inputEl.value : inst.writeDraft;
    const parsed = parseWritePayload(rawVal, target.dataType, target.writeMin, target.writeMax);
    if (!parsed.ok) {
      showFeedback(inst, 'err', parsed.error);
      return;
    }

    inst.writeBusyIds.add(target.mappingId);
    renderWriteBar(inst);

    if (inst.writeAbort) {
      try { inst.writeAbort.abort(); } catch { /* ignore */ }
    }
    const ctrl = new AbortController();
    inst.writeAbort = ctrl;

    try {
      await writeTagValue({
        projectId: inst.projectId,
        mappingId: target.mappingId,
        value: parsed.value,
        actor: inst.actor,
        signal: ctrl.signal,
      });
      if (inst.disposed) return;
      inst.writeBusyIds.delete(target.mappingId);
      const writtenTag = target.tag;
      const writtenUnit = target.unit || '';
      inst.writeTarget = null;
      inst.writeDraft = '';
      renderWriteBar(inst);
      showFeedback(inst, 'ok', `Write command accepted for ${writtenTag} → ${formatLiveVal(parsed.value, writtenUnit)}.`);
      await loadSnapshot(inst, { silent: true });
    } catch (err) {
      inst.writeBusyIds.delete(target.mappingId);
      if (err?.name === 'AbortError' || inst.disposed) return;
      renderWriteBar(inst);
      showFeedback(inst, 'err', `Write failed for ${target.tag}: ${err?.message || 'Request rejected'}`);
    }
  });
}

function updateHeaderAndMetrics(inst) {
  const snap = inst.snapshot;
  const kpis = snap?.kpis || {};
  const devicesTotal = Number(kpis.devicesTotal ?? 0);
  const devicesOnline = Number(kpis.devicesOnline ?? 0);
  const tagsTotal = Number(kpis.tagsTotal ?? 0);
  const tagsGood = Number(kpis.tagsGood ?? 0);
  const goodRatePct = Number(kpis.goodRatePct ?? 0);
  const writableOnline = Number(kpis.writableOnlineTags ?? 0);

  const projTitleEl = inst.pane.querySelector('[data-p4s-title-name]');
  if (projTitleEl) {
    projTitleEl.textContent = snap?.projectName || inst.projectName || inst.projectId;
  }

  const countsChip = inst.pane.querySelector('[data-p4s-counts]');
  if (countsChip) {
    countsChip.textContent = `${devicesOnline}/${devicesTotal} DEV · ${tagsGood}/${tagsTotal} TAGS GOOD`;
  }

  const bpChip = inst.pane.querySelector('[data-p4s-bp-chip]');
  if (bpChip) {
    const bp = inst.blueprintMeta?.blueprint;
    const is2dOnly = Boolean(bp && (bp.deploymentMode === '2d-only' || bp.scene?.deploymentMode === '2d-only'));
    if (is2dOnly) {
      bpChip.style.display = 'inline-flex';
      bpChip.className = 'chip cyan';
      bpChip.textContent = '2D-ONLY DEPLOYMENT';
    } else if (inst.blueprintMeta?.ok && bp) {
      bpChip.style.display = 'inline-flex';
      bpChip.className = 'chip vision';
      bpChip.textContent = 'BLUEPRINT LINKED';
    } else {
      bpChip.style.display = 'none';
    }
  }

  const degradedChip = inst.pane.querySelector('[data-p4s-degraded]');
  if (degradedChip) {
    const isDegraded = devicesTotal > 0 && (devicesOnline < devicesTotal || goodRatePct < 100);
    degradedChip.style.display = isDegraded ? 'inline-flex' : 'none';
    degradedChip.textContent = devicesOnline === 0 && devicesTotal > 0
      ? 'ALL DEVICES OFFLINE'
      : `DEGRADED · ${goodRatePct.toFixed(0)}% GOOD`;
  }

  const seqEl = inst.pane.querySelector('[data-p4s-seq]');
  if (seqEl) {
    seqEl.textContent = `seq #${inst.lastSeq}`;
  }

  const qualChip = inst.pane.querySelector('[data-p4s-qual-chip]');
  if (qualChip) {
    const qCls = tagsTotal === 0 ? '' : goodRatePct >= 95 ? 'ok' : goodRatePct >= 60 ? 'warn' : 'crit';
    qualChip.className = `chip num ${qCls}`;
    qualChip.textContent = tagsTotal === 0 ? 'NO TAGS' : `${goodRatePct.toFixed(1)}% GOOD`;
  }

  const roleChip = inst.pane.querySelector('[data-p4s-role-chip]');
  if (roleChip) {
    if (inst.isViewer) {
      roleChip.className = 'chip warn';
      roleChip.textContent = 'RBAC: VIEWER (READ-ONLY)';
    } else {
      roleChip.className = 'chip ok';
      roleChip.textContent = `RBAC: ${inst.role.toUpperCase()} · ${writableOnline} WRITABLE`;
    }
  }
}

function renderTelemetryTable(inst) {
  const snap = inst.snapshot;
  const devices = Array.isArray(snap?.devices) ? snap.devices : [];
  const tagsObj = snap?.tags || {};
  const items = Array.isArray(tagsObj.items) ? tagsObj.items : [];
  const total = Number(tagsObj.total ?? items.length);
  const page = Number(tagsObj.page ?? inst.page);
  const limit = Number(tagsObj.limit ?? inst.limit);
  const totalPages = Math.max(1, Number(tagsObj.totalPages ?? Math.ceil(total / Math.max(1, limit))));

  // Update device filter badge in table panel head
  const filterSlot = inst.pane.querySelector('[data-p4s-table-dev-badge]');
  if (filterSlot) {
    const selDev = devices.find((d) => d.id === inst.selectedDeviceId);
    if (selDev) {
      filterSlot.innerHTML = `
        <span class="chip cyan">Device: ${escHtml(selDev.name || selDev.id)}</span>
        <button type="button" class="btn sm" data-p4s-clear-dev>Clear Filter</button>
      `;
      filterSlot.querySelector('[data-p4s-clear-dev]')?.addEventListener('click', () => {
        setSelectedDevice(inst, '', { syncInspector: false });
      });
    } else {
      filterSlot.innerHTML = '';
    }
  }

  const totalChip = inst.pane.querySelector('[data-p4s-total-chip]');
  if (totalChip) {
    totalChip.textContent = `${total} ${total === 1 ? 'tag' : 'tags'}`;
  }

  // Synchronize device dropdown options without losing selection
  const devSelect = inst.pane.querySelector('[data-p4s-device-sel]');
  if (devSelect) {
    const curSig = devices.map((d) => `${d.id}:${d.name}:${d.state}:${d.tagCount}`).join('|');
    if (devSelect.dataset.sig !== curSig) {
      devSelect.dataset.sig = curSig;
      devSelect.innerHTML = `
        <option value="">All Devices (${devices.length})</option>
        ${devices.map((d) => `<option value="${escHtml(d.id)}" ${d.id === inst.selectedDeviceId ? 'selected' : ''}>${escHtml(d.name || d.id)} · ${escHtml(String(d.protocol || '').toUpperCase())} (${Number(d.tagCount || 0)})</option>`).join('')}
      `;
    }
    if (devSelect.value !== inst.selectedDeviceId) {
      devSelect.value = inst.selectedDeviceId;
    }
  }

  const tbody = inst.pane.querySelector('[data-p4s-tbody]');
  if (tbody) {
    if (!snap) {
      tbody.innerHTML = `
        <tr>
          <td colspan="6" style="text-align:center;padding:16px;color:var(--text-muted);">
            Loading live project telemetry…
          </td>
        </tr>`;
    } else if (items.length === 0) {
      const hasFilter = Boolean(inst.selectedDeviceId || inst.q || inst.quality);
      tbody.innerHTML = `
        <tr>
          <td colspan="6" style="text-align:center;padding:16px;color:var(--text-muted);">
            ${hasFilter
              ? 'No tags match the current device/search/quality filter.'
              : 'No mapped tags available in this project yet.'}
          </td>
        </tr>`;
    } else {
      tbody.innerHTML = items.map((item) => {
        const isSelRow = Boolean(inst.selectedDeviceId && item.deviceId === inst.selectedDeviceId);
        const qCls = qualityChipClass(item.quality);
        const dCls = deviceStateChipClass(item.deviceState);
        const barPct = computeTagRangePct(item);
        const canWrite = Boolean(item.canWrite);
        const isEditing = inst.writeTarget?.mappingId === item.mappingId;

        const microBarHtml = barPct !== null
          ? `<span class="micro-bar-track" title="${barPct.toFixed(0)}% of range"><span class="micro-bar-fill" style="width:${barPct.toFixed(1)}%;"></span></span>`
          : '';

        const writeBtnHtml = canWrite
          ? `<button type="button" class="btn sm ${isEditing ? 'primary' : ''}" data-p4s-write-btn="${escHtml(item.mappingId)}" ${inst.isViewer ? 'disabled title="Viewer role is read-only"' : `title="Write setpoint to ${escHtml(item.tag)}"`} style="height:20px;padding:0 6px;font-size:9.5px;margin-left:4px;">Write</button>`
          : '';

        return `
          <tr class="${isSelRow ? 'selected' : ''}" data-p4s-row-dev="${escHtml(item.deviceId)}">
            <td>
              <div class="num" style="font-weight:700;color:var(--text-primary);">${escHtml(item.tag)}</div>
              <div class="con-bus-sub">${escHtml(item.dataType || '—')}${item.access ? ` · ${escHtml(item.access)}` : ''}</div>
            </td>
            <td>
              <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                <span>${escHtml(item.deviceName || item.deviceId || '—')}</span>
                <span class="chip ${dCls}" style="font-size:8.5px;padding:0 4px;">${escHtml(String(item.deviceState || 'offline').toUpperCase())}</span>
              </div>
              <div class="con-bus-sub">${escHtml(String(item.protocol || '—').toUpperCase())}</div>
            </td>
            <td><code>${escHtml(item.addressDisplay || '—')}</code></td>
            <td class="num-col">
              <div class="kw-cell">
                ${microBarHtml}
                <span class="tag-val num" style="font-weight:700;color:${qualitySvgColor(item.quality)};">${escHtml(formatLiveVal(item.value, item.unit))}</span>
                ${writeBtnHtml}
              </div>
            </td>
            <td><span class="chip ${qCls}">${escHtml(String(item.quality || 'UNKNOWN').toUpperCase())}</span></td>
            <td class="num-col"><span class="ts num">${escHtml(formatShortTime(item.timestampMs))}</span></td>
          </tr>
        `;
      }).join('');

      // Bind inline write buttons
      tbody.querySelectorAll('[data-p4s-write-btn]').forEach((btn) => {
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          if (inst.isViewer) return;
          const mappingId = btn.getAttribute('data-p4s-write-btn');
          const found = items.find((it) => String(it.mappingId) === String(mappingId));
          if (!found) return;
          inst.writeTarget = found;
          inst.writeDraft = found.value === null || found.value === undefined ? '' : String(found.value);
          renderWriteBar(inst);
          renderTelemetryTable(inst);
        });
      });

      // Clicking a row selects/highlights its device in the 2D Synoptic & Right Device Inspector
      tbody.querySelectorAll('tr[data-p4s-row-dev]').forEach((tr) => {
        tr.addEventListener('click', () => {
          const devId = tr.getAttribute('data-p4s-row-dev') || '';
          if (!devId) return;
          setSelectedDevice(inst, devId, { openInspector: true, syncInspector: true });
        });
      });
    }
  }

  // Update pager
  const pagerEl = inst.pane.querySelector('[data-p4s-pager]');
  if (pagerEl) {
    const startIdx = total === 0 ? 0 : (page - 1) * limit + 1;
    const endIdx = Math.min(total, page * limit);
    const updatedStr = snap?.tsMs ? `Updated ${formatShortTime(snap.tsMs)}` : 'Waiting for snapshot…';
    pagerEl.innerHTML = `
      <span class="num">Showing ${startIdx}–${endIdx} of ${total} tags · ${escHtml(updatedStr)}</span>
      <div style="display:flex;align-items:center;gap:6px;">
        <button type="button" class="btn sm" data-p4s-prev ${page <= 1 ? 'disabled' : ''}>← Prev</button>
        <span class="num">Page ${page} / ${totalPages}</span>
        <button type="button" class="btn sm" data-p4s-next ${page >= totalPages ? 'disabled' : ''}>Next →</button>
      </div>
    `;
    pagerEl.querySelector('[data-p4s-prev]')?.addEventListener('click', () => {
      if (inst.page > 1) {
        inst.page -= 1;
        void loadSnapshot(inst);
      }
    });
    pagerEl.querySelector('[data-p4s-next]')?.addEventListener('click', () => {
      if (inst.page < totalPages) {
        inst.page += 1;
        void loadSnapshot(inst);
      }
    });
  }
}

function recordTagSamples(inst, items) {
  if (!Array.isArray(items) || items.length === 0) return;
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    if (String(item.quality || '').toUpperCase() === 'DISCONNECTED') continue;
    const num = typeof item.value === 'number' ? item.value : Number(item.value);
    if (item.value === null || item.value === undefined || item.value === '' || !Number.isFinite(num)) continue;
    const key = String(item.mappingId || `${item.deviceId || ''}:${item.tag || ''}`);
    let arr = inst.tagSparkHistory.get(key);
    if (!arr) {
      arr = [];
      inst.tagSparkHistory.set(key, arr);
    }
    arr.push(num);
    if (arr.length > MAX_SPARK_SAMPLES) {
      arr.splice(0, arr.length - MAX_SPARK_SAMPLES);
    }
  }
}

function getInspectorTagsForDevice(inst, deviceId) {
  if (!deviceId) return { items: [], total: 0 };
  const dedicated = inst.inspectorTagsByDevice.get(deviceId);
  if (dedicated && Array.isArray(dedicated.items)) {
    return dedicated;
  }
  const cachedMap = inst.synopticTagsByDevice.get(deviceId);
  const cachedItems = cachedMap ? Array.from(cachedMap.values()) : [];
  return { items: cachedItems, total: cachedItems.length };
}

function syncRightInspector(inst) {
  if (inst.disposed) return;
  if (inst.ctx?.liveInspector) {
    inst.ctx.liveInspector.refreshView?.();
    return;
  }
  if (!inst.inspectorSlot) return;
  const devices = Array.isArray(inst.snapshot?.devices) ? inst.snapshot.devices : [];
  const activeDevId = inst.inspectedDeviceId || '';
  const device = activeDevId ? (devices.find((d) => d.id === activeDevId) || null) : null;
  const tagBundle = device ? getInspectorTagsForDevice(inst, device.id) : { items: [], total: 0 };
  const focusedKey = device ? (inst.focusedTagByDevice.get(device.id) || '') : '';
  const summary = device ? summarizeDeviceTelemetry(device, tagBundle.items, focusedKey) : null;
  const heroKey = summary?.heroTag ? String(summary.heroTag.mappingId || summary.heroTag.tag) : '';
  const sparkSamples = heroKey ? (inst.tagSparkHistory.get(heroKey) || []) : [];

  renderLiveDeviceInspector(
    inst.inspectorSlot,
    {
      projectName: inst.snapshot?.projectName || inst.projectName || inst.projectId,
      devices,
      device,
      deviceTags: tagBundle.items,
      deviceTagsTotal: Math.max(tagBundle.total, Number(device?.tagCount || 0)),
      loadingTags: inst.inspectorTagLoading,
      focusedTagKey: heroKey,
      sparkSamples,
      tagQuery: inst.inspectorTagQuery,
      tagFilter: inst.inspectorTagFilter,
      isViewer: inst.isViewer,
      lastSeq: inst.lastSeq,
      stageMode: inst.mode,
    },
    {
      onSelectDevice: (devId) => {
        setSelectedDevice(inst, devId, { openInspector: Boolean(devId), syncInspector: true });
      },
      onFocusTag: (tagKey) => {
        if (!device) return;
        inst.focusedTagByDevice.set(device.id, tagKey);
        syncRightInspector(inst);
      },
      onTagQueryChange: (q) => {
        inst.inspectorTagQuery = String(q || '');
        syncRightInspector(inst);
      },
      onTagFilterChange: (flt) => {
        inst.inspectorTagFilter = String(flt || 'all');
        syncRightInspector(inst);
      },
      onRequestWriteTag: (tagItem) => {
        if (inst.isViewer || !tagItem) return;
        inst.writeTarget = tagItem;
        inst.writeDraft = tagItem.value === null || tagItem.value === undefined ? '' : String(tagItem.value);
        renderWriteBar(inst);
        renderTelemetryTable(inst);
        inst.pane.querySelector('[data-p4s-write-bar]')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      },
      onToggleStudioMode: () => {
        switchStageMode(inst, inst.mode === 'studio' ? '2d-live' : 'studio');
      },
      onRefresh: () => {
        void loadSnapshot(inst);
        if (inst.inspectedDeviceId) {
          void loadDeviceInspectorTags(inst, inst.inspectedDeviceId);
        }
      },
    }
  );
}

async function loadDeviceInspectorTags(inst, deviceId, { silent = false } = {}) {
  const targetId = String(deviceId || '');
  if (inst.disposed || !inst.projectId || !targetId) return;

  if (inst.inspectorAbort) {
    try { inst.inspectorAbort.abort(); } catch { /* ignore */ }
  }
  const ctrl = new AbortController();
  inst.inspectorAbort = ctrl;

  if (!silent) {
    inst.inspectorTagLoading = true;
    syncRightInspector(inst);
  }

  try {
    const devSnap = await fetchDeviceInspectorSnapshot({
      projectId: inst.projectId,
      deviceId: targetId,
      page: 1,
      limit: 250,
      signal: ctrl.signal,
    });
    if (inst.disposed || ctrl.signal.aborted) return;

    const items = Array.isArray(devSnap?.tags?.items) ? devSnap.tags.items : [];
    const total = Number(devSnap?.tags?.total ?? items.length);
    inst.inspectorTagsByDevice.set(targetId, { items, total });
    recordTagSamples(inst, items);
    cacheSynopticTags(inst, devSnap);

    inst.inspectorTagLoading = false;
    syncRightInspector(inst);
  } catch (err) {
    if (err?.name === 'AbortError' || inst.disposed) return;
    inst.inspectorTagLoading = false;
    syncRightInspector(inst);
  }
}

function setSelectedDevice(inst, devId, { openInspector = false, syncInspector = true } = {}) {
  const next = String(devId || '');
  const prevSelected = inst.selectedDeviceId;
  const prevInspected = inst.inspectedDeviceId;

  inst.selectedDeviceId = next;
  if (syncInspector) {
    inst.inspectedDeviceId = next;
    if (prevInspected !== next) {
      inst.inspectorTagQuery = '';
      inst.inspectorTagFilter = 'all';
    }
  }

  if (openInspector && next) {
    if (inst.ctx?.liveInspector) {
      inst.ctx.liveInspector.setDevice(next, { open: true });
    } else if (inst.inspectorSlot) {
      inst.ctx?.inspector?.open?.();
    }
  } else if (syncInspector && inst.ctx?.liveInspector) {
    inst.ctx.liveInspector.setDevice(next, { open: false });
  }

  if (prevSelected !== next) {
    inst.page = 1;
    if (inst.mode === '2d-live') {
      renderStagePanel(inst);
    }
    void loadSnapshot(inst);
  } else if (inst.mode === '2d-live') {
    renderStagePanel(inst);
  }

  if (syncInspector && !inst.ctx?.liveInspector) {
    syncRightInspector(inst);
    if (next) {
      void loadDeviceInspectorTags(inst, next);
    }
  }
}

function cacheSynopticTags(inst, snap) {
  const items = Array.isArray(snap?.tags?.items) ? snap.tags.items : [];
  const validDeviceIds = new Set((snap?.devices || []).map((d) => d.id));

  // Prune stale devices no longer in project
  for (const devId of [...inst.synopticTagsByDevice.keys()]) {
    if (!validDeviceIds.has(devId)) {
      inst.synopticTagsByDevice.delete(devId);
    }
  }
  for (const devId of [...inst.inspectorTagsByDevice.keys()]) {
    if (!validDeviceIds.has(devId)) {
      inst.inspectorTagsByDevice.delete(devId);
    }
  }

  for (const item of items) {
    if (!item?.deviceId) continue;
    let map = inst.synopticTagsByDevice.get(item.deviceId);
    if (!map) {
      map = new Map();
      inst.synopticTagsByDevice.set(item.deviceId, map);
    }
    map.set(item.mappingId || item.tag, item);
  }
}

async function loadSnapshot(inst, { silent = false } = {}) {
  if (inst.disposed || !inst.projectId) return;

  if (inst.snapshotAbort) {
    try { inst.snapshotAbort.abort(); } catch { /* ignore */ }
  }
  const ctrl = new AbortController();
  inst.snapshotAbort = ctrl;

  const refreshBtn = inst.pane.querySelector('[data-p4s-refresh]');
  if (refreshBtn && !silent) refreshBtn.disabled = true;

  try {
    const snap = await fetchStudioSnapshot({
      projectId: inst.projectId,
      page: inst.page,
      limit: inst.limit,
      q: inst.q,
      deviceId: inst.selectedDeviceId,
      quality: inst.quality,
      signal: ctrl.signal,
    });
    if (inst.disposed || ctrl.signal.aborted) return;

    inst.snapshot = snap;
    inst.lastSeq += 1;
    if (snap?.projectName) {
      inst.projectName = snap.projectName;
    }

    const devices = Array.isArray(snap?.devices) ? snap.devices : [];

    // If selected or inspected device disappeared from project, reset gracefully
    if (inst.selectedDeviceId && !devices.some((d) => d.id === inst.selectedDeviceId)) {
      inst.selectedDeviceId = '';
    }
    if (inst.inspectedDeviceId && !devices.some((d) => d.id === inst.inspectedDeviceId)) {
      inst.inspectedDeviceId = '';
    }

    // Auto-focus first device on initial mount so Right Inspector populates immediately (like Demo Console)
    const shouldAutoInspect = !inst.hasAutoInspected && !inst.inspectedDeviceId && devices.length > 0;
    if (shouldAutoInspect) {
      inst.hasAutoInspected = true;
      inst.inspectedDeviceId = devices[0].id;
    }

    cacheSynopticTags(inst, snap);
    recordTagSamples(inst, snap?.tags?.items || []);

    // If the main snapshot already represents an unfiltered single-device query, keep inspector tag cache in sync directly
    const isExactSingleDeviceSnap = Boolean(
      inst.selectedDeviceId &&
      inst.selectedDeviceId === inst.inspectedDeviceId &&
      !inst.q &&
      !inst.quality &&
      inst.page === 1 &&
      Number(snap?.tags?.total ?? 0) <= Number(snap?.tags?.items?.length ?? 0)
    );
    if (inst.ctx?.liveInspector) {
      inst.ctx.liveInspector.syncSnapshot(snap, {
        exactDeviceId: isExactSingleDeviceSnap ? inst.selectedDeviceId : '',
      });
      const syncedDevId = inst.ctx.liveInspector.getDeviceId();
      if (syncedDevId) inst.inspectedDeviceId = syncedDevId;
    } else if (isExactSingleDeviceSnap) {
      inst.inspectorTagsByDevice.set(inst.selectedDeviceId, {
        items: Array.isArray(snap?.tags?.items) ? snap.tags.items : [],
        total: Number(snap?.tags?.total ?? 0),
      });
    } else if (inst.inspectedDeviceId) {
      void loadDeviceInspectorTags(inst, inst.inspectedDeviceId, { silent: !shouldAutoInspect });
    }

    // Keep write target's live value updated if write strip is open
    if (inst.writeTarget) {
      const updatedTarget = (snap?.tags?.items || []).find((it) => it.mappingId === inst.writeTarget.mappingId);
      if (updatedTarget) {
        inst.writeTarget = updatedTarget;
      }
    }

    updateHeaderAndMetrics(inst);
    if (inst.mode === '2d-live') {
      renderStagePanel(inst);
    }
    renderTelemetryTable(inst);
    syncRightInspector(inst);
  } catch (err) {
    if (err?.name === 'AbortError' || inst.disposed) return;
    showFeedback(inst, 'err', `Telemetry snapshot error: ${err?.message || 'Unable to reach server'}`);
  } finally {
    if (refreshBtn) refreshBtn.disabled = false;
  }
}

function syncPollTimer(inst) {
  if (inst.pollTimer) {
    clearInterval(inst.pollTimer);
    inst.pollTimer = null;
  }
  const pollBtn = inst.pane.querySelector('[data-p4s-poll-toggle]');
  if (pollBtn) {
    pollBtn.classList.toggle('ok', inst.autoPoll);
    pollBtn.textContent = inst.autoPoll ? '● Auto-Poll: ON' : '○ Auto-Poll: OFF';
  }
  if (inst.autoPoll && !inst.disposed && inst.projectId) {
    inst.pollTimer = setInterval(() => {
      if (inst.disposed) return;
      void loadSnapshot(inst, { silent: true });
    }, POLL_INTERVAL_MS);
  }
}

function renderEmptyProjectShell(inst) {
  const projects = Array.isArray(inst.ctx?.projects) ? inst.ctx.projects : [];
  inst.pane.innerHTML = `
    <div class="p4-live-host" style="margin-top:0;padding-top:0;border-top:none;">
      ${buildProjectBannerHtml({
        sectionBadge: 'P3 LIVE · 2D/3D STUDIO & TELEMETRY',
        projects,
        activeProjectId: '',
        activeProjectName: '',
      })}
      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">Live Project 2D / 3D Studio &amp; Telemetry</span>
          <span class="chip">NO ACTIVE PROJECT</span>
        </div>
        <div class="panel-body">
          <div class="p4-live-empty">
            <div style="font-weight:700;color:var(--text-primary);margin-bottom:6px;">No Active SCADA Project Selected</div>
            <div style="margin-bottom:10px;">Select a live project from the banner above to view its real-time 2D Synoptic schematic, on-demand 2D/3D Design Studio, and live field telemetry tags.</div>
            <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;">
              <button type="button" class="btn sm primary" data-p4s-go-projects>Open Existing Projects</button>
              <button type="button" class="btn sm" data-p4s-go-builder>Launch AI Prompt Builder</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  bindProjectSelector(inst.pane, projects, (proj) => {
    if (!proj) return;
    if (typeof inst.ctx?.selectLiveProject === 'function') {
      inst.ctx.selectLiveProject(proj);
    } else {
      void renderModule(inst.pane, { ...inst.ctx, projectId: proj.id, projectName: proj.name });
    }
  });

  inst.pane.querySelector('[data-p4s-go-projects]')?.addEventListener('click', () => {
    (inst.ctx?.setView || inst.ctx?.navigate)?.('existing-projects');
  });
  inst.pane.querySelector('[data-p4s-go-builder]')?.addEventListener('click', () => {
    (inst.ctx?.setView || inst.ctx?.navigate)?.('builder');
  });
}

export async function renderModule(pane, ctx = {}) {
  if (!pane) return;
  unmountModule(pane);
  ensureP4LiveShellStyles(pane.ownerDocument || document);

  const resolved = resolveActiveProject(ctx);
  const inst = {
    pane,
    ctx,
    projectId: resolved.projectId,
    projectName: resolved.projectName,
    role: resolved.role,
    actor: resolved.actor,
    isViewer: resolved.role === 'viewer',
    disposed: false,
    masterAbort: new AbortController(),
    snapshotAbort: null,
    inspectorAbort: null,
    writeAbort: null,
    pollTimer: null,
    searchTimer: null,
    feedbackTimer: null,
    autoPoll: true,
    mode: '2d-live', // CRITICAL: Always default to zero-WebGL 2D Live Synoptic
    selectedDeviceId: '',
    inspectedDeviceId: ctx?.liveInspector?.getDeviceId?.() || '',
    hasAutoInspected: Boolean(ctx?.liveInspector?.getDeviceId?.()),
    inspectorSlot: null,
    inspectorTagLoading: false,
    inspectorTagQuery: '',
    inspectorTagFilter: 'all',
    inspectorTagsByDevice: new Map(),
    focusedTagByDevice: new Map(),
    tagSparkHistory: new Map(),
    q: '',
    quality: '',
    page: 1,
    limit: 50,
    snapshot: null,
    synopticTagsByDevice: new Map(),
    blueprintMeta: null,
    designStudioMount: null,
    studioMountSeq: 0,
    writeTarget: null,
    writeDraft: '',
    writeBusyIds: new Set(),
    feedback: null,
    lastSeq: 0,
  };

  mountedPanes.set(pane, inst);

  if (!inst.projectId) {
    if (!ctx?.liveInspector) ctx?.inspector?.release?.(INSPECTOR_OWNER_ID);
    renderEmptyProjectShell(inst);
    return;
  }

  // Register with shared P4 Live Inspector Coordinator (or claim directly in standalone mode)
  if (ctx?.liveInspector) {
    ctx.liveInspector.registerBridge({
      getStageMode: () => inst.mode,
      isAutoPolling: () => Boolean(inst.autoPoll),
      onSelectDevice: (devId) => {
        setSelectedDevice(inst, devId, { openInspector: Boolean(devId), syncInspector: false });
      },
      onRequestWriteTag: (tagItem) => {
        if (inst.isViewer || !tagItem) return;
        inst.writeTarget = tagItem;
        inst.writeDraft = tagItem.value === null || tagItem.value === undefined ? '' : String(tagItem.value);
        renderWriteBar(inst);
        renderTelemetryTable(inst);
        inst.pane.querySelector('[data-p4s-write-bar]')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      },
      onToggleStudioMode: () => {
        switchStageMode(inst, inst.mode === 'studio' ? '2d-live' : 'studio');
      },
      onRefresh: () => {
        void loadSnapshot(inst);
      },
    });
  } else {
    inst.inspectorSlot = ctx?.inspector?.claim?.(INSPECTOR_OWNER_ID, { open: true }) || null;
  }

  const projects = Array.isArray(ctx?.projects) ? ctx.projects : [];
  const bannerExtraHtml = `
    <button type="button" class="btn sm ok" data-p4s-poll-toggle title="Toggle 3s Live Telemetry Auto-Polling">● Auto-Poll: ON</button>
    <button type="button" class="btn sm" data-p4s-refresh title="Refresh Live Project Snapshot">↻ Refresh</button>
  `;

  pane.innerHTML = `
    <div class="p4-live-host" style="margin-top:0;padding-top:0;border-top:none;">
      ${buildProjectBannerHtml({
        sectionBadge: 'P3 LIVE · 2D/3D STUDIO & TELEMETRY',
        projects,
        activeProjectId: inst.projectId,
        activeProjectName: inst.projectName,
        extraHtml: bannerExtraHtml,
      })}

      <div class="view-header">
        <div>
          <div class="view-title">
            <span>Live Project 2D / 3D Studio &amp; Telemetry · <span data-p4s-title-name>${escHtml(inst.projectName || inst.projectId)}</span></span>
            <span class="chip ok">REAL PROJECT TAGS</span>
            <span class="chip cyan num" data-p4s-counts>0/0 DEV · 0/0 TAGS GOOD</span>
            <span class="chip" data-p4s-bp-chip style="display:none;"></span>
            <span class="chip warn" data-p4s-degraded style="display:none;">DEGRADED</span>
          </div>
          <div class="view-sub">
            Zero-WebGL 2D IEC 60617 Live Synoptic Schematic &amp; On-Demand Full 2D/3D Design Studio · Real Project Devices &amp; Tags
          </div>
        </div>
        <div style="display:flex;gap:5px;align-items:center;flex-wrap:wrap;">
          <div class="seg-group" role="tablist" aria-label="Studio Stage Mode">
            <button type="button" class="seg-btn active" data-p4s-mode="2d-live">2D Live Synoptic</button>
            <button type="button" class="seg-btn" data-p4s-mode="studio">Full 2D/3D Studio</button>
          </div>
          <button type="button" class="btn sm primary" data-p4s-standalone title="Open Full Standalone Design Studio View">Open Standalone Studio ↗</button>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <span class="pane-title" data-p4s-stage-title>2D Live Synoptic Schematic · Real Project Devices &amp; Tags</span>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;" data-p4s-stage-actions></div>
        </div>
        <div data-p4s-stage-2d style="background:var(--sld-bg);border-top:1px solid var(--border-hairline);min-height:300px;"></div>
        <div data-p4s-stage-studio style="display:none;min-height:560px;height:640px;position:relative;background:var(--bg-canvas);border-top:1px solid var(--border-hairline);overflow:hidden;">
          <div data-p4s-studio-host style="width:100%;height:100%;"></div>
        </div>
      </div>

      <div class="panel" style="margin-top:2px;">
        <div class="panel-head">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <span class="pane-title">Live Project Tag Telemetry Table</span>
            <span style="display:inline-flex;align-items:center;gap:5px;" data-p4s-table-dev-badge></span>
            <span class="chip num" data-p4s-total-chip>0 tags</span>
          </div>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <span class="chip cyan num" data-p4s-seq>seq #0</span>
            <span class="chip num" data-p4s-qual-chip>—</span>
          </div>
        </div>

        <div class="p4-live-toolbar">
          <input type="search" class="input" data-p4s-search placeholder="Search tag, address, device…" aria-label="Search live tags" style="max-width:240px;height:24px;font-size:11px;padding:2px 8px;" />
          <select class="tb-select" data-p4s-device-sel aria-label="Filter by device" style="height:24px;min-width:150px;max-width:230px;font-size:11px;">
            <option value="">All Devices</option>
          </select>
          <select class="tb-select" data-p4s-quality-sel aria-label="Filter by quality" style="height:24px;min-width:110px;font-size:11px;">
            <option value="">All Quality</option>
            <option value="GOOD">GOOD</option>
            <option value="STALE">STALE</option>
            <option value="BAD">BAD</option>
          </select>
          <select class="tb-select" data-p4s-limit-sel aria-label="Rows per page" style="height:24px;min-width:86px;font-size:11px;">
            <option value="25">25 / page</option>
            <option value="50" selected>50 / page</option>
            <option value="100">100 / page</option>
          </select>
          <span style="margin-left:auto;"></span>
          <span class="chip ${inst.isViewer ? 'warn' : 'ok'}" data-p4s-role-chip>
            ${inst.isViewer ? 'RBAC: VIEWER (READ-ONLY)' : `RBAC: ${escHtml(inst.role.toUpperCase())}`}
          </span>
        </div>

        <div data-p4s-feedback></div>
        <div data-p4s-write-bar></div>

        <div class="table-wrap">
          <table class="data-table compact con-table">
            <thead>
              <tr>
                <th>Tag</th>
                <th>Device &amp; Protocol</th>
                <th>Address</th>
                <th class="num-col">Live Value</th>
                <th>Quality</th>
                <th class="num-col">Timestamp</th>
              </tr>
            </thead>
            <tbody data-p4s-tbody>
              <tr>
                <td colspan="6" style="text-align:center;padding:16px;color:var(--text-muted);">
                  Loading live project telemetry…
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="p4-live-pager" data-p4s-pager>
          <span class="num">Loading…</span>
        </div>
      </div>
    </div>
  `;

  // Bind project selector in banner
  bindProjectSelector(pane, projects, (proj) => {
    if (!proj) return;
    if (typeof ctx?.selectLiveProject === 'function') {
      ctx.selectLiveProject(proj);
    } else {
      void renderModule(pane, { ...ctx, projectId: proj.id, projectName: proj.name });
    }
  });

  // Bind banner poll toggle & manual refresh
  pane.querySelector('[data-p4s-poll-toggle]')?.addEventListener('click', () => {
    inst.autoPoll = !inst.autoPoll;
    syncPollTimer(inst);
  });

  pane.querySelector('[data-p4s-refresh]')?.addEventListener('click', () => {
    void loadSnapshot(inst);
    if (inst.inspectedDeviceId) {
      void loadDeviceInspectorTags(inst, inst.inspectedDeviceId);
    }
  });

  // Bind stage mode toggle (2D Live Synoptic | Full 2D/3D Studio)
  pane.querySelectorAll('[data-p4s-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      switchStageMode(inst, btn.dataset.p4sMode);
    });
  });

  // Bind Open Standalone Studio button
  pane.querySelector('[data-p4s-standalone]')?.addEventListener('click', () => {
    if (typeof ctx?.openProjectModule === 'function') {
      ctx.openProjectModule('design-studio');
    } else if (typeof ctx?.setView === 'function') {
      ctx.setView('design-studio');
    } else if (typeof ctx?.navigate === 'function') {
      ctx.navigate('design-studio');
    } else {
      showFeedback(inst, 'err', 'Standalone Design Studio navigation is unavailable in this host.');
    }
  });

  // Bind toolbar filters
  const searchInput = pane.querySelector('[data-p4s-search]');
  if (searchInput) {
    searchInput.addEventListener('input', () => {
      inst.q = searchInput.value.trim();
      inst.page = 1;
      if (inst.searchTimer) clearTimeout(inst.searchTimer);
      inst.searchTimer = setTimeout(() => {
        inst.searchTimer = null;
        if (!inst.disposed) void loadSnapshot(inst);
      }, 240);
    });
  }

  pane.querySelector('[data-p4s-device-sel]')?.addEventListener('change', (ev) => {
    const val = String(ev.target.value || '');
    setSelectedDevice(inst, val, { openInspector: Boolean(val), syncInspector: true });
  });

  pane.querySelector('[data-p4s-quality-sel]')?.addEventListener('change', (ev) => {
    inst.quality = String(ev.target.value || '');
    inst.page = 1;
    void loadSnapshot(inst);
  });

  pane.querySelector('[data-p4s-limit-sel]')?.addEventListener('change', (ev) => {
    const nextLim = Number(ev.target.value);
    if (Number.isFinite(nextLim) && nextLim > 0) {
      inst.limit = nextLim;
      inst.page = 1;
      void loadSnapshot(inst);
    }
  });

  // Initial render of default 2d-live stage + right inspector + start polling
  renderStagePanel(inst);
  syncRightInspector(inst);
  syncPollTimer(inst);

  // Fire initial snapshot & optional lightweight blueprint check in parallel
  const bpPromise = fetchBlueprintMeta({
    projectId: inst.projectId,
    signal: inst.masterAbort.signal,
  }).then((meta) => {
    if (inst.disposed) return;
    inst.blueprintMeta = meta;
    updateHeaderAndMetrics(inst);
  }).catch(() => {
    // Gracefully ignore optional blueprint errors
  });

  await Promise.all([loadSnapshot(inst), bpPromise]);
}

export function unmountModule(pane) {
  if (!pane) return;
  const inst = mountedPanes.get(pane);
  if (!inst) return;

  inst.disposed = true;

  if (inst.pollTimer) {
    clearInterval(inst.pollTimer);
    inst.pollTimer = null;
  }
  if (inst.searchTimer) {
    clearTimeout(inst.searchTimer);
    inst.searchTimer = null;
  }
  if (inst.feedbackTimer) {
    clearTimeout(inst.feedbackTimer);
    inst.feedbackTimer = null;
  }

  if (inst.snapshotAbort) {
    try { inst.snapshotAbort.abort(); } catch { /* ignore */ }
    inst.snapshotAbort = null;
  }
  if (inst.inspectorAbort) {
    try { inst.inspectorAbort.abort(); } catch { /* ignore */ }
    inst.inspectorAbort = null;
  }
  if (inst.writeAbort) {
    try { inst.writeAbort.abort(); } catch { /* ignore */ }
    inst.writeAbort = null;
  }
  if (inst.masterAbort) {
    try { inst.masterAbort.abort(); } catch { /* ignore */ }
  }

  // Unregister studio section bridge (host.js keeps right inspector alive across all LIVE OPS sections)
  if (inst.ctx?.liveInspector) {
    try {
      inst.ctx.liveInspector.unregisterBridge();
    } catch {
      // ignore unregister error
    }
  } else if (inst.inspectorSlot) {
    inst.inspectorSlot = null;
    try {
      inst.ctx?.inspector?.release?.(INSPECTOR_OWNER_ID);
    } catch {
      // ignore inspector release error
    }
  }
  inst.inspectorTagsByDevice?.clear?.();
  inst.focusedTagByDevice?.clear?.();
  inst.tagSparkHistory?.clear?.();

  // Immediately unmount any lazy-mounted Design Studio instance to release WebGL/SSE
  unmountDesignStudio(inst);

  mountedPanes.delete(pane);
}
