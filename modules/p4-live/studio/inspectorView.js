// Pure Presentation Layer for the Right-Side Live Device Inspector (ISA-101 / IEC 60617).
// Imports ONLY from ./domain.js and ../contracts/hostBridge.js.
// ZERO fetch calls, ZERO store.js imports, ZERO business logic.

import {
  escHtml,
  formatLiveVal,
  formatShortTime,
  qualityChipClass,
  renderMaiBar,
} from '../contracts/hostBridge.js';
import {
  buildSparklineGeometry,
  classifyDeviceCategory,
  computeTagRangePct,
  filterDeviceTags,
  getDeviceStatusMeta,
  normalizeTagQuality,
  summarizeDeviceTelemetry,
} from './domain.js';

function clipText(str, maxChars) {
  const s = String(str ?? '');
  if (s.length <= maxChars) return s;
  return `${s.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function qualityValueColor(quality) {
  const q = normalizeTagQuality(quality);
  if (q === 'GOOD') return 'var(--text-primary)';
  if (q === 'STALE') return 'var(--status-warn)';
  if (q === 'BAD') return 'var(--alarm-crit)';
  return 'var(--text-muted)';
}

function formatStatNum(val) {
  if (val === null || val === undefined || !Number.isFinite(Number(val))) return '—';
  const n = Number(val);
  return Math.abs(n) >= 100 ? n.toFixed(1) : Number(n.toFixed(2)).toString();
}

function buildHeroHtml(device, summary) {
  const { heroTag, counts, statusMeta } = summary;
  const heroRangePct = heroTag ? computeTagRangePct(heroTag) : null;
  const heroValText = heroTag ? formatLiveVal(heroTag.value, heroTag.unit) : '—';
  const heroHasLiveVal = heroTag && heroTag.value !== null && heroTag.value !== undefined && heroTag.value !== '';

  let rightMetricHtml = '';
  let subLabel = '';
  let maiBarHtml = '';
  let scaleLeft = '0%';
  let scaleMid = '85%';
  let scaleRight = '100%';

  if (heroTag && heroRangePct !== null) {
    const hasBounds = heroTag.writeMin !== null && heroTag.writeMin !== undefined && heroTag.writeMax !== null && heroTag.writeMax !== undefined;
    rightMetricHtml = hasBounds
      ? `${heroRangePct.toFixed(0)}% of ${escHtml(`${heroTag.writeMin}..${heroTag.writeMax}${heroTag.unit ? ` ${heroTag.unit}` : ''}`)}`
      : `${heroRangePct.toFixed(0)}%`;
    subLabel = `Primary Telemetry · ${heroTag.tag}`;
    maiBarHtml = renderMaiBar(heroRangePct, 0, 100, 15, 85);
    scaleLeft = hasBounds ? String(heroTag.writeMin) : '0%';
    scaleMid = 'NOMINAL';
    scaleRight = hasBounds ? String(heroTag.writeMax) : '100%';
  } else {
    const healthColor = counts.total === 0
      ? 'var(--text-muted)'
      : counts.goodPct >= 95
        ? 'var(--status-ok)'
        : counts.goodPct > 0
          ? 'var(--status-warn)'
          : 'var(--text-muted)';
    rightMetricHtml = `<span style="color:${healthColor};">${counts.good}/${counts.total} GOOD (${counts.goodPct.toFixed(0)}%)</span>`;
    subLabel = heroTag
      ? `Focused Tag · ${heroTag.tag}${heroTag.addressDisplay ? ` (${heroTag.addressDisplay})` : ''}`
      : 'Tag Quality Health Ratio';
    maiBarHtml = renderMaiBar(counts.goodPct, 0, 100, 80, 100);
    scaleLeft = '0%';
    scaleMid = '80%';
    scaleRight = '100%';
  }

  const errHtml = device?.error
    ? `<div class="p4s-insp-err"><strong>COMM FAULT:</strong> ${escHtml(device.error)}</div>`
    : (!statusMeta.isOnline
      ? `<div style="margin-top:5px;font-size:9.5px;color:var(--text-muted);font-family:var(--font-mono);">Device is ${escHtml(statusMeta.code)} · Waiting for live field telemetry</div>`
      : '');

  return `
    <div class="insp-hero">
      <div class="insp-hero-top">
        <span class="insp-hero-kw num" style="color:${heroHasLiveVal ? qualityValueColor(heroTag?.quality) : 'var(--text-muted)'};">${escHtml(heroValText)}</span>
        <span class="insp-hero-util num">${rightMetricHtml}</span>
      </div>
      <div style="font-size:10px;color:var(--text-muted);margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escHtml(subLabel)}">${escHtml(subLabel)}</div>
      ${maiBarHtml}
      <div style="display:flex;justify-content:space-between;font-size:9px;color:var(--text-muted);font-family:var(--font-mono);margin-top:2px;">
        <span>${escHtml(scaleLeft)}</span>
        <span>${escHtml(scaleMid)}</span>
        <span>${escHtml(scaleRight)}</span>
      </div>
      ${errHtml}
    </div>
  `;
}

function buildDiagnosticsKvHtml(device, summary, { isViewer, lastSeq }) {
  const { category, statusMeta, counts, latestTimestampMs } = summary;
  const protoUpper = String(device?.protocol || 'FIELD').toUpperCase();
  const endpointTxt = device?.endpoint && device.endpoint !== '—'
    ? `${protoUpper} · ${device.endpoint}`
    : (device?.unitId !== null && device?.unitId !== undefined && device?.unitId !== ''
      ? `${protoUpper} · Unit ${device.unitId}`
      : protoUpper);

  let writeBadgeHtml;
  if (isViewer) {
    writeBadgeHtml = '<span class="chip warn">VIEWER · READ_ONLY</span>';
  } else if (counts.writable > 0) {
    const cls = counts.writableOnline > 0 ? 'ok' : 'cyan';
    writeBadgeHtml = `<span class="chip ${cls}">READ/WRITE (${counts.writable})</span>`;
  } else {
    writeBadgeHtml = '<span class="chip">READ_ONLY</span>';
  }

  const qualBreakdown = `${counts.good} GOOD · ${counts.stale} STALE · ${counts.bad + counts.disconnected} OFF/BAD`;
  const updatedTxt = latestTimestampMs ? `${formatShortTime(latestTimestampMs)} · #${lastSeq}` : `seq #${lastSeq}`;

  return `
    <div class="kv-table">
      <div class="kv-item"><span class="k">Device ID</span><span class="v num" style="color:var(--flow-cyan);font-size:10px;">${escHtml(device?.id || '—')}</span></div>
      <div class="kv-item"><span class="k">Device Category</span><span class="v" style="font-size:10.5px;font-weight:600;">${escHtml(category.label)}</span></div>
      <div class="kv-item"><span class="k">Transport / Bus</span><span class="v num" style="font-size:10px;">${escHtml(endpointTxt)}</span></div>
      <div class="kv-item"><span class="k">Comm State</span><span class="v"><span class="chip ${statusMeta.chipClass}">${escHtml(statusMeta.code)}</span></span></div>
      <div class="kv-item"><span class="k">Tag Quality</span><span class="v num" style="font-size:10px;">${escHtml(qualBreakdown)}</span></div>
      <div class="kv-item"><span class="k">Write Control</span><span class="v">${writeBadgeHtml}</span></div>
      <div class="kv-item"><span class="k">Last Poll / Seq</span><span class="v num" style="font-size:10px;">${escHtml(updatedTxt)}</span></div>
    </div>
  `;
}

function buildSparklineHtml(summary, samples) {
  const { heroTag } = summary;
  const geom = buildSparklineGeometry(samples, { width: 280, height: 54 });
  const label = heroTag ? clipText(heroTag.tag, 22) : 'NO TAG';
  const unitSuffix = heroTag?.unit ? ` ${heroTag.unit}` : '';
  const statsTxt = geom.hasData
    ? `MIN ${formatStatNum(geom.minV)} · AVG ${formatStatNum(geom.avgV)} · MAX ${formatStatNum(geom.maxV)}${unitSuffix}`
    : 'WAITING FOR LIVE SAMPLES';

  const svgInner = geom.hasData
    ? `
      <defs>
        <linearGradient id="p4siAreaGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="var(--flow-cyan)" stop-opacity="0.34"/>
          <stop offset="100%" stop-color="var(--flow-cyan)" stop-opacity="0.02"/>
        </linearGradient>
      </defs>
      ${geom.areaD ? `<path d="${geom.areaD}" fill="url(#p4siAreaGrad)"/>` : ''}
      ${geom.lineD ? `<path d="${geom.lineD}" fill="none" stroke="var(--flow-cyan)" stroke-width="1.7"/>` : ''}
      <circle cx="${geom.lastX}" cy="${geom.lastY}" r="3" fill="var(--flow-cyan)" stroke="var(--bg-canvas)" stroke-width="1.2"/>
    `
    : `
      <line x1="8" y1="27" x2="272" y2="27" stroke="var(--border-subtle)" stroke-width="1" stroke-dasharray="3 3"/>
      <text x="140" y="31" text-anchor="middle" font-family="var(--font-mono)" font-size="9" fill="var(--text-muted)">
        ${heroTag ? 'No live numeric telemetry yet' : 'No numeric tag mapped'}
      </text>
    `;

  return `
    <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:4px;">
      <span class="pane-title" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escHtml(heroTag?.tag || '')}">TAG TREND · ${escHtml(label)}</span>
      <span class="num" style="font-size:9px;color:var(--text-muted);white-space:nowrap;">${escHtml(statsTxt)}</span>
    </div>
    <svg viewBox="0 0 280 54" style="width:100%;height:56px;background:var(--bg-input);border:1px solid var(--border-subtle);margin-bottom:8px;display:block;">
      ${svgInner}
    </svg>
  `;
}

function buildTagListHtml(filteredTags, { focusedTagKey, isViewer, loading, totalForDevice, totalLoaded, activeFilter, query }) {
  if (loading && totalLoaded === 0) {
    return `<div style="padding:14px 10px;text-align:center;color:var(--text-muted);font-size:10.5px;">Loading device tags…</div>`;
  }
  if (filteredTags.length === 0) {
    const hasSubFilter = Boolean(query || (activeFilter && activeFilter !== 'all'));
    return `
      <div style="padding:14px 10px;text-align:center;color:var(--text-muted);font-size:10.5px;">
        ${hasSubFilter ? 'No tags match this inspector filter.' : 'No mapped tags configured for this device.'}
      </div>
    `;
  }

  const rowsHtml = filteredTags.map((item) => {
    const key = String(item.mappingId || item.tag);
    const isFocused = Boolean(focusedTagKey && String(focusedTagKey) === key);
    const q = normalizeTagQuality(item.quality);
    const qCls = qualityChipClass(q);
    const valTxt = formatLiveVal(item.value, item.unit);
    const valCol = qualityValueColor(q);
    const canWrite = Boolean(item.canWrite);
    const accessTxt = item.access ? String(item.access).toUpperCase() : (canWrite ? 'RW' : 'RO');
    const writeBtnHtml = canWrite
      ? `<button type="button" class="btn sm" data-p4si-write-tag="${escHtml(item.mappingId || item.tag)}" ${isViewer ? 'disabled title="Viewer role is read-only"' : `title="Write setpoint to ${escHtml(item.tag)}"`} style="height:18px;padding:0 5px;font-size:9px;">Write</button>`
      : '';

    return `
      <div class="p4s-insp-tag-row ${isFocused ? 'focused' : ''}" data-p4si-tag-key="${escHtml(key)}" title="Click to focus ${escHtml(item.tag)} in KPI & Trend">
        <div class="p4s-insp-tag-top">
          <span class="p4s-insp-tag-name" title="${escHtml(item.tag)}">${escHtml(item.tag)}</span>
          <span class="p4s-insp-tag-val num" style="color:${valCol};">${escHtml(valTxt)}</span>
        </div>
        <div class="p4s-insp-tag-meta">
          <span style="display:inline-flex;align-items:center;gap:4px;min-width:0;">
            ${item.addressDisplay ? `<code style="font-size:9px;">${escHtml(item.addressDisplay)}</code>` : ''}
            <span>${escHtml(item.dataType || '—')} · ${escHtml(accessTxt)}</span>
          </span>
          <span style="display:inline-flex;align-items:center;gap:4px;">
            <span class="chip ${qCls}" style="font-size:8.5px;padding:0 4px;">${escHtml(q)}</span>
            ${writeBtnHtml}
          </span>
        </div>
      </div>
    `;
  }).join('');

  const truncatedNote = totalForDevice > totalLoaded
    ? `<div style="padding:5px 7px;font-size:9.5px;color:var(--text-muted);background:var(--bg-elevated);border-top:1px solid var(--border-hairline);text-align:center;">
         Loaded ${totalLoaded} of ${totalForDevice} tags · See Telemetry Table for full pagination
       </div>`
    : '';

  return rowsHtml + truncatedNote;
}

function renderOverviewMode(slot, state, callbacks) {
  const { devices = [], projectName = '', lastSeq = 0 } = state;
  const totalDev = devices.length;
  const onlineDev = devices.filter((d) => getDeviceStatusMeta(d.state).isOnline).length;
  const badgeCls = totalDev === 0 ? '' : onlineDev === totalDev ? 'ok' : onlineDev > 0 ? 'warn' : '';
  const badgeTxt = totalDev === 0 ? 'NO DEVICES' : onlineDev === totalDev ? 'ALL ONLINE' : `${onlineDev}/${totalDev} ONLINE`;

  if (slot.titleEl) slot.titleEl.textContent = `PROJECT DEVICES · ${totalDev}`;
  if (slot.badgeEl) {
    slot.badgeEl.className = `chip ${badgeCls}`;
    slot.badgeEl.textContent = badgeTxt;
  }

  slot.bodyEl.dataset.p4siKey = `overview:${projectName}`;
  if (totalDev === 0) {
    slot.bodyEl.innerHTML = `
      <div class="p4-live-empty" style="margin-top:4px;">
        <div style="font-weight:700;color:var(--text-primary);margin-bottom:4px;">No Field Devices Configured</div>
        <div>Add devices and register tags in Device Config or P2 Conn/Tags to inspect live telemetry here.</div>
      </div>
    `;
    return;
  }

  slot.bodyEl.innerHTML = `
    <div style="font-size:12px;font-weight:700;color:var(--text-primary);margin-bottom:2px;">${escHtml(projectName || 'Active Project')}</div>
    <div class="p4s-insp-dev-sub">Click any 2D Synoptic card or device below to inspect all tags · seq #${lastSeq}</div>
    ${devices.map((dev) => {
      const st = getDeviceStatusMeta(dev.state);
      const cat = classifyDeviceCategory(dev, []);
      const proto = String(dev.protocol || 'FIELD').toUpperCase();
      return `
        <div class="p4s-insp-overview-card" data-p4si-pick-dev="${escHtml(dev.id)}" role="button" tabindex="0">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:3px;">
            <strong class="num" style="font-size:11px;color:var(--text-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(dev.name || dev.id)}</strong>
            <span class="chip ${st.chipClass}" style="font-size:8.5px;padding:0 5px;">${escHtml(st.code)}</span>
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;font-size:9.5px;color:var(--text-muted);font-family:var(--font-mono);">
            <span>${escHtml(cat.shortLabel)} · ${escHtml(proto)}</span>
            <span>${Number(dev.goodTagCount || 0)}/${Number(dev.tagCount || 0)} GOOD</span>
          </div>
        </div>
      `;
    }).join('')}
  `;

  slot.bodyEl.querySelectorAll('[data-p4si-pick-dev]').forEach((el) => {
    const devId = el.getAttribute('data-p4si-pick-dev') || '';
    const pick = () => callbacks?.onSelectDevice?.(devId);
    el.addEventListener('click', pick);
    el.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        pick();
      }
    });
  });
}

/**
 * Render or incrementally patch the Right-Side Live Device Inspector.
 * Preserves tag search input focus & scroll position across 3s live telemetry polls.
 *
 * @param {{ titleEl?: HTMLElement | null, badgeEl?: HTMLElement | null, bodyEl?: HTMLElement | null }} slot
 * @param {Record<string, any>} viewState
 * @param {Record<string, Function>} callbacks
 */
export function renderLiveDeviceInspector(slot, viewState, callbacks = {}) {
  if (!slot?.bodyEl) return;

  const {
    projectName = '',
    devices = [],
    device = null,
    deviceTags = [],
    deviceTagsTotal = 0,
    loadingTags = false,
    focusedTagKey = '',
    sparkSamples = [],
    tagQuery = '',
    tagFilter = 'all',
    isViewer = false,
    lastSeq = 0,
    stageMode = '2d-live',
  } = viewState || {};

  if (!device) {
    renderOverviewMode(slot, { devices, projectName, lastSeq }, callbacks);
    return;
  }

  const summary = summarizeDeviceTelemetry(device, deviceTags, focusedTagKey);
  const { category, statusMeta, counts, heroTag } = summary;
  const effectiveFocusKey = heroTag ? String(heroTag.mappingId || heroTag.tag) : '';
  const filteredTags = filterDeviceTags(deviceTags, { query: tagQuery, filter: tagFilter });
  const totalForDevice = Math.max(counts.total, Number(deviceTagsTotal || 0));

  // Update dock header
  if (slot.titleEl) {
    slot.titleEl.textContent = `DEVICE · ${clipText(device.name || device.id, 26)}`;
  }
  if (slot.badgeEl) {
    slot.badgeEl.className = `chip ${statusMeta.chipClass}`;
    slot.badgeEl.textContent = statusMeta.code;
  }

  const shellKey = `dev:${device.id}:${isViewer ? 'v' : 'rw'}`;
  const needsShellRebuild = slot.bodyEl.dataset.p4siKey !== shellKey;

  if (needsShellRebuild) {
    slot.bodyEl.dataset.p4siKey = shellKey;
    const protoUpper = String(device.protocol || 'FIELD').toUpperCase();
    const epStr = device.endpoint && device.endpoint !== '—' ? device.endpoint : (device.unitId != null ? `Unit ${device.unitId}` : 'Field Device');

    slot.bodyEl.innerHTML = `
      <div class="p4s-insp-dev-name" data-p4si-dev-name>${escHtml(device.name || device.id)}</div>
      <div class="p4s-insp-dev-sub" data-p4si-dev-sub>${escHtml(`${category.label} · ${protoUpper} · ${epStr}`)}</div>

      <div data-p4si-hero></div>
      <div data-p4si-kv></div>
      <div data-p4si-spark></div>

      <div class="p4s-insp-tags-head">
        <span class="pane-title" data-p4si-tags-title>DEVICE TAGS · ${totalForDevice}</span>
        <span class="num" style="font-size:9.5px;color:var(--text-muted);" data-p4si-tags-sub></span>
      </div>

      <div class="p4s-insp-tag-tools">
        <input type="search" class="input" data-p4si-tag-search value="${escHtml(tagQuery)}" placeholder="Filter tags, register, unit…" aria-label="Filter device tags" style="height:24px;font-size:10.5px;padding:2px 7px;" />
        <div class="p4s-insp-filter-row" data-p4si-filter-pills>
          <button type="button" class="p4s-insp-fpill ${tagFilter === 'all' ? 'active' : ''}" data-p4si-filter="all">ALL</button>
          <button type="button" class="p4s-insp-fpill ${tagFilter === 'good' ? 'active' : ''}" data-p4si-filter="good">GOOD</button>
          <button type="button" class="p4s-insp-fpill ${tagFilter === 'issue' ? 'active' : ''}" data-p4si-filter="issue">BAD/OFF</button>
          <button type="button" class="p4s-insp-fpill ${tagFilter === 'rw' ? 'active' : ''}" data-p4si-filter="rw">WRITABLE</button>
        </div>
      </div>

      <div class="p4s-insp-tag-list" data-p4si-tag-list></div>

      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:5px;margin-bottom:6px;">
        <button type="button" class="btn sm primary" data-p4si-open-studio>${stageMode === 'studio' ? '← 2D View' : '2D/3D Studio'}</button>
        <button type="button" class="btn sm" disabled title="Live Project AI (NGX AI + RAG) — Coming Soon">Ask AI</button>
        <button type="button" class="btn sm" data-p4si-refresh-dev>↻ Refresh</button>
      </div>
    `;

    // Bind static shell interactions once per device
    const searchEl = slot.bodyEl.querySelector('[data-p4si-tag-search]');
    searchEl?.addEventListener('input', () => {
      callbacks?.onTagQueryChange?.(searchEl.value);
    });

    slot.bodyEl.querySelectorAll('[data-p4si-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        callbacks?.onTagFilterChange?.(btn.getAttribute('data-p4si-filter') || 'all');
      });
    });

    slot.bodyEl.querySelector('[data-p4si-open-studio]')?.addEventListener('click', () => {
      callbacks?.onToggleStudioMode?.();
    });

    slot.bodyEl.querySelector('[data-p4si-refresh-dev]')?.addEventListener('click', () => {
      callbacks?.onRefresh?.();
    });
  }

  // Patch dynamic subtitle & button label without disturbing search focus
  const devSubEl = slot.bodyEl.querySelector('[data-p4si-dev-sub]');
  if (devSubEl) {
    const protoUpper = String(device.protocol || 'FIELD').toUpperCase();
    const epStr = device.endpoint && device.endpoint !== '—' ? device.endpoint : (device.unitId != null ? `Unit ${device.unitId}` : 'Field Device');
    devSubEl.textContent = `${category.label} · ${protoUpper} · ${epStr}`;
  }

  const studioBtn = slot.bodyEl.querySelector('[data-p4si-open-studio]');
  if (studioBtn) {
    studioBtn.textContent = stageMode === 'studio' ? '← 2D View' : '2D/3D Studio';
  }

  // Sync filter pills active class
  slot.bodyEl.querySelectorAll('[data-p4si-filter]').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-p4si-filter') === tagFilter);
  });

  // Update Hero KPI
  const heroSlot = slot.bodyEl.querySelector('[data-p4si-hero]');
  if (heroSlot) {
    heroSlot.innerHTML = buildHeroHtml(device, summary);
  }

  // Update KV Diagnostics
  const kvSlot = slot.bodyEl.querySelector('[data-p4si-kv]');
  if (kvSlot) {
    kvSlot.innerHTML = buildDiagnosticsKvHtml(device, summary, { isViewer, lastSeq });
  }

  // Update Sparkline
  const sparkSlot = slot.bodyEl.querySelector('[data-p4si-spark]');
  if (sparkSlot) {
    sparkSlot.innerHTML = buildSparklineHtml(summary, sparkSamples);
  }

  // Update Tag List header & rows while preserving scrollTop
  const tagsTitle = slot.bodyEl.querySelector('[data-p4si-tags-title]');
  if (tagsTitle) {
    tagsTitle.textContent = `DEVICE TAGS · ${totalForDevice}`;
  }
  const tagsSub = slot.bodyEl.querySelector('[data-p4si-tags-sub]');
  if (tagsSub) {
    tagsSub.textContent = loadingTags
      ? 'Syncing…'
      : (filteredTags.length !== deviceTags.length
        ? `${filteredTags.length} / ${deviceTags.length} shown`
        : `${deviceTags.length} tags`);
  }

  const tagListEl = slot.bodyEl.querySelector('[data-p4si-tag-list]');
  if (tagListEl) {
    const prevScrollTop = tagListEl.scrollTop;
    tagListEl.innerHTML = buildTagListHtml(filteredTags, {
      focusedTagKey: effectiveFocusKey,
      isViewer,
      loading: loadingTags,
      totalForDevice,
      totalLoaded: deviceTags.length,
      activeFilter: tagFilter,
      query: tagQuery,
    });
    tagListEl.scrollTop = prevScrollTop;

    tagListEl.querySelectorAll('[data-p4si-tag-key]').forEach((row) => {
      row.addEventListener('click', () => {
        const key = row.getAttribute('data-p4si-tag-key') || '';
        if (key) callbacks?.onFocusTag?.(key);
      });
    });

    tagListEl.querySelectorAll('[data-p4si-write-tag]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (isViewer) return;
        const mapId = btn.getAttribute('data-p4si-write-tag') || '';
        const found = deviceTags.find((t) => String(t.mappingId || t.tag) === String(mapId));
        if (found) callbacks?.onRequestWriteTag?.(found);
      });
    });
  }
}
