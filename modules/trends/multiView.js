// Sub-Section 2: Multi Device & Multi Parameter — Cross-Plant Correlation Workbench.
// ISA-101 compliant multi-pen analysis:
//   - Unlimited cross-device tag browser grouped by Device with live status
//   - 3 true multi-axis layouts: Stacked Lanes (ISA-101 zero-overlap default), Unit-Grouped Multi-Y, Normalized 0-100%
//   - Industrial Pen Table (visibility toggle, color, device, tag, unit, live value, cursor value, min/avg/max, quality)
//   - Synchronized Dual-Cursor A/B Delta, Drag-to-Zoom, Live Freeze, Saved Multi Views, CSV & PNG Export.

import { createTrendChart, formatDuration, formatNum, SERIES_PALETTE } from './chartEngine.js';

const PRESET_RANGES = [
  { key: '5m', label: '5m' },
  { key: '15m', label: '15m' },
  { key: '30m', label: '30m' },
  { key: '1h', label: '1h' },
  { key: '6h', label: '6h' },
  { key: '24h', label: '24h' },
  { key: '7d', label: '7d' },
  { key: '30d', label: '30d' },
  { key: 'custom', label: 'Custom' },
];

const LAYOUT_OPTIONS = [
  { key: 'stacked', label: 'Stacked Lanes', title: 'ISA-101 synchronized horizontal lanes (best for mixed engineering units)' },
  { key: 'multi-y', label: 'Multi-Y (By Unit)', title: 'Overlay pens with unit-grouped Y-axes' },
  { key: 'normalized', label: 'Normalized %', title: 'Normalize each pen 0-100% for phase/shape correlation' },
];

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function qualityClass(q) {
  const s = String(q || '').toUpperCase();
  if (s === 'GOOD') return 'ok';
  if (s === 'STALE') return 'warn';
  if (s === 'BAD' || s === 'DISCONNECTED') return 'crit';
  return '';
}

function toMsFromLocal(val) {
  if (!val) return '';
  const ms = Date.parse(val);
  return Number.isFinite(ms) ? String(ms) : '';
}

/**
 * Mount the Multi Device & Multi Parameter Correlation Workbench inside a host container.
 */
export function mountMultiTrendView(host, { projectId, api, onStatus = null }) {
  const st = {
    disposed: false,
    devices: [],
    tags: [],
    selectedTags: [],
    hiddenTags: new Set(),
    tagColorMap: new Map(),
    expandedDevices: new Set(),
    search: '',
    deviceFilter: '',
    layout: 'stacked', // 'stacked' | 'multi-y' | 'normalized'
    rangeKey: '1h',
    customFrom: '',
    customTo: '',
    liveFrozen: false,
    pausedByZoom: false,
    fetchSeq: 0,
    pollTicks: 0,
    showAlarms: true,
    views: [],
    activeViewId: '',
    seriesPayload: null,
    hoverByTag: new Map(),
    pollTimer: null,
    chart: null,
  };

  function getColorForTag(tag) {
    if (!st.tagColorMap.has(tag)) {
      st.tagColorMap.set(tag, SERIES_PALETTE[st.tagColorMap.size % SERIES_PALETTE.length]);
    }
    return st.tagColorMap.get(tag);
  }

  host.innerHTML = `
    <div class="trd-multi-root">
      <!-- Time Range, Multi-Axis Layout, Freeze, Alarms, Views & Export Toolbar -->
      <div class="trd-toolbar">
        <div class="trd-tb-group">
          <div class="seg-group" id="trdMRangeGroup">
            ${PRESET_RANGES.map((r) => `
              <button type="button" class="seg-btn${r.key === '1h' ? ' active' : ''}" data-range="${r.key}">${r.label}</button>
            `).join('')}
          </div>
          <div class="seg-group" id="trdMLayoutGroup">
            ${LAYOUT_OPTIONS.map((l) => `
              <button type="button" class="seg-btn${l.key === 'stacked' ? ' active' : ''}" data-layout="${l.key}" title="${esc(l.title)}">${esc(l.label)}</button>
            `).join('')}
          </div>
          <button type="button" class="btn sm" id="trdMFreezeBtn">Live</button>
          <button type="button" class="btn sm" id="trdMResetZoomBtn" style="display:none;">Reset Zoom</button>
        </div>

        <div class="trd-tb-group">
          <label class="trd-chk-pill" title="Overlay red vertical alarm event markers">
            <input type="checkbox" id="trdMAlarmsChk" checked />
            <span>Alarm Events</span>
          </label>
          <select class="tb-select" id="trdMViewsSel" style="min-width:130px;height:24px;font-size:11px;">
            <option value="">Saved Views (0)</option>
          </select>
          <button type="button" class="btn sm primary" id="trdMSaveViewBtn">Save View</button>
          <button type="button" class="btn sm danger" id="trdMDelViewBtn" disabled>Delete</button>
          <button type="button" class="btn sm" id="trdMCsvBtn">CSV</button>
          <button type="button" class="btn sm" id="trdMPngBtn">PNG</button>
        </div>
      </div>

      <div class="trd-custom-bar" id="trdMCustomBar">
        <label>From <input class="input" type="datetime-local" id="trdMFromInput" /></label>
        <label>To <input class="input" type="datetime-local" id="trdMToInput" /></label>
        <button type="button" class="btn sm primary" id="trdMApplyCustomBtn">Apply Range</button>
      </div>

      <!-- Two-Column Industrial Workspace: Left Cross-Device Picker | Right Multi-Axis Chart + Pen Table -->
      <div class="trd-workspace">
        <div class="panel trd-picker-panel">
          <div class="panel-head">
            <span class="pane-title">DEVICES &amp; PARAMETERS (<span id="trdMPenCount">0</span>/<span id="trdMTotalCount">0</span>)</span>
            <div class="trd-tb-group">
              <button type="button" class="btn sm" id="trdMAllNumericBtn" title="Add up to 12 numeric tags across devices">Top Numeric</button>
              <button type="button" class="btn sm" id="trdMClearBtn">Clear</button>
            </div>
          </div>
          <div class="panel-body trd-picker-body">
            <input class="input" id="trdMSearchInput" type="search" placeholder="Search device, tag, or unit..." />
            <select class="tb-select trd-full-select" id="trdMDevFilter" style="height:24px;font-size:11px;">
              <option value="">All Devices</option>
            </select>
            <div class="trd-ergo-note" id="trdMErgoNote" style="display:none;"></div>
            <div class="trd-dev-tree" id="trdMDevTree">
              <div class="trd-empty">Loading registered project tags...</div>
            </div>
          </div>
        </div>

        <div class="trd-chart-col">
          <div class="panel">
            <div class="panel-head trd-panel-head-wrap">
              <span class="pane-title" id="trdMChartTitle">MULTI-DEVICE CORRELATION CHART</span>
              <div class="trd-tb-group">
                <span class="chip cyan" id="trdMLayoutChip">Stacked Lanes</span>
                <span class="chip" id="trdMRangeChip">1h</span>
                <span style="font-size:10.5px;color:var(--text-muted);">Click: A/B Cursors · Drag: Zoom · Dbl-click: Reset</span>
              </div>
            </div>
            <div class="panel-body">
              <div class="trd-canvas-wrap" id="trdMCanvasWrap">
                <canvas id="trdMCanvas" style="width:100%;height:380px;display:block;cursor:crosshair;"></canvas>
                <div class="trd-tooltip" id="trdMTooltip"></div>
                <div class="trd-canvas-empty" id="trdMEmpty">Select parameters from one or more devices on the left to correlate trends.</div>
              </div>

              <div class="trd-cursor-bar" id="trdMCursorBar" style="display:none;">
                <span class="trd-cursor-info" id="trdMCursorInfo"></span>
                <button type="button" class="btn sm" id="trdMClearCursorsBtn">Clear Cursors</button>
              </div>
            </div>
          </div>

          <!-- Industrial Pen Table / Live & Cursor Statistics -->
          <div class="panel">
            <div class="panel-head">
              <span class="pane-title">ACTIVE PENS &amp; STATISTICS</span>
              <span style="font-size:11px;color:var(--text-muted);" id="trdMPenSummary">0 active pens</span>
            </div>
            <div class="panel-body" style="padding:0;">
              <div class="table-wrap">
                <table class="data-table compact">
                  <thead>
                    <tr>
                      <th style="width:32px;">Vis</th>
                      <th>Device</th>
                      <th>Parameter / Tag</th>
                      <th class="num-col">Live</th>
                      <th class="num-col">Cursor</th>
                      <th class="num-col">Min</th>
                      <th class="num-col">Avg</th>
                      <th class="num-col">Max</th>
                      <th>Quality</th>
                      <th>Source</th>
                      <th style="width:42px;"></th>
                    </tr>
                  </thead>
                  <tbody id="trdMPenTbody">
                    <tr><td colspan="11" style="text-align:center;color:var(--text-muted);padding:14px;">No active pens selected.</td></tr>
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  const $ = (id) => host.querySelector(`#${id}`);

  st.chart = createTrendChart({
    canvas: $('trdMCanvas'),
    tooltipEl: $('trdMTooltip'),
    onHover: (readout) => {
      st.hoverByTag.clear();
      if (readout && Array.isArray(readout.rows)) {
        for (const r of readout.rows) {
          st.hoverByTag.set(r.tag, r);
        }
      }
      updateCursorCellsInPenTable();
    },
    onCursorsChange: ({ a, b, values }) => {
      const bar = $('trdMCursorBar');
      const info = $('trdMCursorInfo');
      if (!bar || !info) return;
      if (a === null && b === null) {
        bar.style.display = 'none';
        return;
      }
      bar.style.display = 'flex';
      const parts = [];
      if (a !== null) parts.push(`<strong>Cursor A:</strong> ${new Date(a).toLocaleTimeString([], { hour12: false })}`);
      if (b !== null) {
        parts.push(`<strong>Cursor B:</strong> ${new Date(b).toLocaleTimeString([], { hour12: false })}`);
        parts.push(`<strong>Δt:</strong> ${esc(formatDuration(b - a))}`);
        const deltas = Object.entries(values || {})
          .filter(([, v]) => v && v.deltaY !== null)
          .slice(0, 4)
          .map(([tag, v]) => `${esc(tag)}: ${v.deltaY > 0 ? '+' : ''}${formatNum(v.deltaY, 2)}${v.unit ? ` ${esc(v.unit)}` : ''}`);
        if (deltas.length) parts.push(`<strong>Δy:</strong> ${deltas.join(' · ')}`);
      }
      info.innerHTML = parts.join(' &nbsp;·&nbsp; ');
    },
    onZoomRange: (zoom) => {
      const btn = $('trdMResetZoomBtn');
      if (btn) btn.style.display = zoom ? 'inline-flex' : 'none';
      if (zoom && !st.liveFrozen) {
        st.liveFrozen = true;
        st.pausedByZoom = true;
        updateFreezeButton();
      } else if (!zoom && st.pausedByZoom) {
        st.liveFrozen = false;
        st.pausedByZoom = false;
        updateFreezeButton();
      }
    },
  });

  function updateFreezeButton() {
    const btn = $('trdMFreezeBtn');
    if (!btn) return;
    btn.textContent = st.liveFrozen ? 'Paused' : 'Live';
    btn.classList.toggle('warn', st.liveFrozen);
    btn.classList.toggle('ok', !st.liveFrozen);
  }

  function renderDeviceFilterDropdown() {
    const sel = $('trdMDevFilter');
    if (!sel) return;
    const prev = st.deviceFilter;
    sel.innerHTML = `<option value="">All Devices (${st.devices.length})</option>` + st.devices.map((d) =>
      `<option value="${esc(d.deviceId)}"${d.deviceId === prev ? ' selected' : ''}>${esc(d.deviceName)} (${d.tags.length})</option>`
    ).join('');
  }

  function renderDevicePicker() {
    const tree = $('trdMDevTree');
    const penCnt = $('trdMPenCount');
    const totCnt = $('trdMTotalCount');
    const ergo = $('trdMErgoNote');
    if (penCnt) penCnt.textContent = String(st.selectedTags.length);
    if (totCnt) totCnt.textContent = String(st.tags.length);

    if (ergo) {
      if (st.selectedTags.length > 8 && st.layout === 'multi-y') {
        ergo.textContent = `ISA-101 Advisory: ${st.selectedTags.length} pens overlaid. Switch to Stacked Lanes or Normalized % for clearer correlation.`;
        ergo.style.display = 'block';
      } else if (st.selectedTags.length > 16) {
        ergo.textContent = `High pen density (${st.selectedTags.length} active). Hide non-essential pens in the table below for optimal clarity.`;
        ergo.style.display = 'block';
      } else {
        ergo.style.display = 'none';
      }
    }

    if (!tree) return;
    const q = st.search.trim().toLowerCase();
    const selSet = new Set(st.selectedTags);
    const filteredDevs = st.devices.filter((d) => !st.deviceFilter || d.deviceId === st.deviceFilter);

    if (filteredDevs.length === 0) {
      tree.innerHTML = '<div class="trd-empty">No trendable devices/tags found for this project yet.</div>';
      return;
    }

    const htmlParts = [];
    for (const dev of filteredDevs) {
      const matchedTags = (dev.tags || []).filter((t) => {
        if (!q) return true;
        return (
          t.tag.toLowerCase().includes(q) ||
          String(dev.deviceName || '').toLowerCase().includes(q) ||
          String(t.unit || '').toLowerCase().includes(q)
        );
      });
      if (matchedTags.length === 0) continue;

      const isOpen = st.expandedDevices.has(dev.deviceId) || Boolean(q);
      const selInDev = matchedTags.filter((t) => selSet.has(t.tag)).length;
      const dotCls = dev.state === 'connected' ? 'ok' : 'off';

      htmlParts.push(`
        <div class="trd-dev-group">
          <div class="trd-dev-head" data-toggle-dev="${esc(dev.deviceId)}">
            <span class="trd-dev-caret">${isOpen ? '▾' : '▸'}</span>
            <span class="trd-dev-dot ${dotCls}"></span>
            <span class="trd-dev-name" title="${esc(dev.deviceName)}">${esc(dev.deviceName)}</span>
            <span class="trd-dev-meta">${selInDev}/${matchedTags.length}</span>
            <button type="button" class="trd-mini-btn" data-add-dev="${esc(dev.deviceId)}" title="Toggle all tags from this device">${selInDev === matchedTags.length ? '−' : '+'}</button>
          </div>
          ${isOpen ? `
            <div class="trd-dev-tags">
              ${matchedTags.map((t) => {
                const checked = selSet.has(t.tag);
                const swatch = checked ? getColorForTag(t.tag) : 'transparent';
                const valTxt = t.liveValue !== null && t.liveValue !== undefined
                  ? `${formatNum(t.liveValue, 2)}${t.unit ? ` ${t.unit}` : ''}`
                  : t.liveQuality;
                return `
                  <label class="trd-tag-item${checked ? ' checked' : ''}" title="${esc(dev.deviceName)} · ${esc(t.tag)}">
                    <input type="checkbox" data-pick-tag="${esc(t.tag)}" ${checked ? 'checked' : ''} />
                    <span class="trd-swatch" style="background:${swatch};border-color:${checked ? swatch : 'var(--border-subtle)'};"></span>
                    <span class="trd-tag-name">${esc(t.tag)}</span>
                    <span class="trd-tag-val num">${esc(valTxt)}</span>
                  </label>
                `;
              }).join('')}
            </div>
          ` : ''}
        </div>
      `);
    }

    tree.innerHTML = htmlParts.length ? htmlParts.join('') : '<div class="trd-empty">No tags match your search filter.</div>';
  }

  function updateCursorCellsInPenTable() {
    host.querySelectorAll('[data-cursor-tag]').forEach((td) => {
      const tag = td.getAttribute('data-cursor-tag');
      const r = st.hoverByTag.get(tag);
      if (!r) {
        td.textContent = '—';
      } else if (r.value !== null) {
        td.textContent = `${formatNum(r.value, 3)}${r.unit ? ` ${r.unit}` : ''}`;
      } else {
        td.textContent = r.quality || '—';
      }
    });
  }

  function renderPenTableAndChart() {
    const seriesList = Array.isArray(st.seriesPayload?.series) ? st.seriesPayload.series : [];
    const tbody = $('trdMPenTbody');
    const summary = $('trdMPenSummary');
    const emptyEl = $('trdMEmpty');
    const layoutChip = $('trdMLayoutChip');
    const rangeChip = $('trdMRangeChip');

    const layoutObj = LAYOUT_OPTIONS.find((l) => l.key === st.layout) || LAYOUT_OPTIONS[0];
    if (layoutChip) layoutChip.textContent = layoutObj.label;
    if (rangeChip) rangeChip.textContent = st.rangeKey === 'custom' ? 'Custom' : st.rangeKey;

    const distinctDevices = new Set(seriesList.map((s) => s.deviceName || s.deviceId).filter(Boolean)).size;
    if (summary) {
      summary.textContent = `${seriesList.length} pen(s) across ${distinctDevices} device(s)`;
    }

    if (tbody) {
      if (seriesList.length === 0) {
        tbody.innerHTML = '<tr><td colspan="11" style="text-align:center;color:var(--text-muted);padding:14px;">Select one or more parameters from the left browser to inspect multi-device trends.</td></tr>';
      } else {
        tbody.innerHTML = seriesList.map((s) => {
          const color = getColorForTag(s.tag);
          const visible = !st.hiddenTags.has(s.tag);
          const unit = s.unit ? ` ${s.unit}` : '';
          const stats = s.stats || {};
          const qCls = qualityClass(s.liveQuality);
          return `
            <tr style="${visible ? '' : 'opacity:0.5;'}">
              <td>
                <input type="checkbox" data-vis-tag="${esc(s.tag)}" ${visible ? 'checked' : ''} title="Show/hide pen on chart" />
              </td>
              <td>${esc(s.deviceName || s.deviceId || '—')}</td>
              <td>
                <span style="display:inline-flex;align-items:center;gap:6px;font-weight:600;">
                  <span style="width:9px;height:9px;border-radius:2px;background:${color};flex:none;"></span>
                  <span>${esc(s.tag)}</span>
                  ${s.unit ? `<span class="chip">${esc(s.unit)}</span>` : ''}
                  ${s.discrete ? '<span class="chip">DIG</span>' : ''}
                </span>
              </td>
              <td class="num-col num">${s.liveValue !== null && s.liveValue !== undefined ? `${formatNum(s.liveValue, 3)}${esc(unit)}` : '—'}</td>
              <td class="num-col num" data-cursor-tag="${esc(s.tag)}">—</td>
              <td class="num-col num">${formatNum(stats.min, 2)}</td>
              <td class="num-col num">${formatNum(stats.avg, 2)}</td>
              <td class="num-col num">${formatNum(stats.max, 2)}</td>
              <td><span class="chip ${qCls}">${esc(s.liveQuality || 'DISCONNECTED')}</span></td>
              <td style="font-size:10.5px;color:var(--text-muted);">${esc(s.source || 'empty')}</td>
              <td><button type="button" class="trd-mini-btn" data-remove-pen="${esc(s.tag)}" title="Remove pen">×</button></td>
            </tr>
          `;
        }).join('');
      }
    }

    const visibleSeries = seriesList.filter((s) => !st.hiddenTags.has(s.tag));
    const hasAnyPoints = visibleSeries.some((s) => Array.isArray(s.points) && s.points.length > 0);
    if (emptyEl) {
      emptyEl.style.display = hasAnyPoints ? 'none' : 'flex';
      if (!hasAnyPoints) {
        emptyEl.textContent = st.selectedTags.length === 0
          ? 'Select parameters from one or more devices on the left to correlate trends.'
          : `No samples recorded yet for the selected ${st.selectedTags.length} pen(s) in the ${st.rangeKey} window.`;
      }
    }

    // Ensure canvas resets height cleanly when leaving stacked mode
    const canvasEl = $('trdMCanvas');
    if (canvasEl && (st.layout !== 'stacked' || visibleSeries.length <= 1)) {
      canvasEl.style.height = '380px';
    }

    st.chart?.update({
      mode: st.layout,
      series: seriesList,
      alarmMarkers: st.seriesPayload?.alarmMarkers || [],
      range: st.seriesPayload?.range,
      showAlarms: st.showAlarms,
      showAlarmBands: false,
      colorsByTag: st.tagColorMap,
      hiddenTags: st.hiddenTags,
    });
  }

  function renderViewsSelect() {
    const sel = $('trdMViewsSel');
    const delBtn = $('trdMDelViewBtn');
    if (!sel) return;
    sel.innerHTML = `<option value="">Saved Views (${st.views.length})</option>` + st.views.map((v) =>
      `<option value="${esc(v.id)}"${v.id === st.activeViewId ? ' selected' : ''}>${esc(v.name)} (${v.tags.length} pens · ${esc(v.rangeKey)})</option>`
    ).join('');
    if (delBtn) delBtn.disabled = !st.activeViewId;
  }

  async function refreshCatalog({ autoSeed = false } = {}) {
    const data = await api.getTags();
    if (st.disposed) return;
    st.devices = Array.isArray(data.devices) ? data.devices : [];
    st.tags = Array.isArray(data.tags) ? data.tags : [];

    // Expand first 3 devices by default for immediate discoverability
    if (st.expandedDevices.size === 0) {
      for (const d of st.devices.slice(0, 3)) {
        st.expandedDevices.add(d.deviceId);
      }
    }

    // Seed smart multi-device default pens once on initial load if empty
    if (autoSeed && st.selectedTags.length === 0 && st.tags.length > 0) {
      if (Array.isArray(data.defaultTags) && data.defaultTags.length > 0) {
        st.selectedTags = [...data.defaultTags];
      } else {
        // Pick up to 1 numeric tag per device (up to 4 pens) to demonstrate multi-device correlation immediately
        const picked = [];
        for (const d of st.devices) {
          const numTag = (d.tags || []).find((t) => t.numeric) || d.tags?.[0];
          if (numTag) picked.push(numTag.tag);
          if (picked.length >= 4) break;
        }
        if (picked.length < 2) {
          for (const t of st.tags) {
            if (!picked.includes(t.tag)) picked.push(t.tag);
            if (picked.length >= 3) break;
          }
        }
        st.selectedTags = picked;
      }
      for (const t of st.selectedTags) getColorForTag(t);
    }

    renderDeviceFilterDropdown();
    renderDevicePicker();
  }

  async function refreshSeries() {
    if (st.disposed) return;
    if (st.selectedTags.length === 0) {
      st.seriesPayload = null;
      renderPenTableAndChart();
      return;
    }
    const seq = ++st.fetchSeq;
    try {
      const params = {
        mode: 'multi',
        tags: st.selectedTags.join(','),
        range: st.rangeKey,
        maxPoints: 1000,
        alarms: st.showAlarms ? '1' : '0',
        alarmBands: '0',
      };
      if (st.rangeKey === 'custom') {
        const f = toMsFromLocal(st.customFrom);
        const t = toMsFromLocal(st.customTo);
        if (f) params.from = f;
        if (t) params.to = t;
      }
      const data = await api.getSeries(params);
      if (st.disposed || seq !== st.fetchSeq) return;
      st.seriesPayload = data;
      renderPenTableAndChart();
      onStatus?.('', '');
    } catch (err) {
      if (!st.disposed && seq === st.fetchSeq) onStatus?.(`Multi Trend error: ${err.message}`, 'err');
    }
  }

  async function refreshViews() {
    try {
      const data = await api.listViews('multi');
      if (st.disposed) return;
      st.views = Array.isArray(data.views) ? data.views : [];
      renderViewsSelect();
    } catch {
      // Non-fatal
    }
  }

  // Event wiring
  $('trdMSearchInput')?.addEventListener('input', (e) => {
    st.search = e.target.value || '';
    renderDevicePicker();
  });

  $('trdMDevFilter')?.addEventListener('change', (e) => {
    st.deviceFilter = e.target.value || '';
    renderDevicePicker();
  });

  $('trdMAllNumericBtn')?.addEventListener('click', () => {
    const nums = st.tags.filter((t) => t.numeric).slice(0, 12).map((t) => t.tag);
    st.selectedTags = nums;
    st.hiddenTags.clear();
    for (const t of nums) getColorForTag(t);
    renderDevicePicker();
    void refreshSeries();
  });

  $('trdMClearBtn')?.addEventListener('click', () => {
    st.selectedTags = [];
    st.hiddenTags.clear();
    st.chart?.clearCursors();
    renderDevicePicker();
    void refreshSeries();
  });

  $('trdMDevTree')?.addEventListener('click', (e) => {
    const addBtn = e.target.closest('button[data-add-dev]');
    if (addBtn) {
      e.stopPropagation();
      const devId = addBtn.getAttribute('data-add-dev');
      const dev = st.devices.find((d) => d.deviceId === devId);
      if (!dev) return;
      const devTags = (dev.tags || []).map((t) => t.tag);
      const selSet = new Set(st.selectedTags);
      const allSelected = devTags.every((t) => selSet.has(t));
      if (allSelected) {
        st.selectedTags = st.selectedTags.filter((t) => !devTags.includes(t));
      } else {
        for (const t of devTags) {
          if (!selSet.has(t)) {
            st.selectedTags.push(t);
            getColorForTag(t);
          }
        }
      }
      renderDevicePicker();
      void refreshSeries();
      return;
    }

    const head = e.target.closest('[data-toggle-dev]');
    if (head) {
      const devId = head.getAttribute('data-toggle-dev');
      if (st.expandedDevices.has(devId)) st.expandedDevices.delete(devId);
      else st.expandedDevices.add(devId);
      renderDevicePicker();
    }
  });

  $('trdMDevTree')?.addEventListener('change', (e) => {
    const chk = e.target.closest('input[data-pick-tag]');
    if (!chk) return;
    const tag = chk.getAttribute('data-pick-tag');
    if (chk.checked) {
      if (!st.selectedTags.includes(tag)) {
        st.selectedTags.push(tag);
        getColorForTag(tag);
      }
      st.hiddenTags.delete(tag);
    } else {
      st.selectedTags = st.selectedTags.filter((t) => t !== tag);
      st.hiddenTags.delete(tag);
    }
    renderDevicePicker();
    void refreshSeries();
  });

  $('trdMPenTbody')?.addEventListener('change', (e) => {
    const chk = e.target.closest('input[data-vis-tag]');
    if (!chk) return;
    const tag = chk.getAttribute('data-vis-tag');
    if (chk.checked) st.hiddenTags.delete(tag);
    else st.hiddenTags.add(tag);
    renderPenTableAndChart();
  });

  $('trdMPenTbody')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-remove-pen]');
    if (!btn) return;
    const tag = btn.getAttribute('data-remove-pen');
    st.selectedTags = st.selectedTags.filter((t) => t !== tag);
    st.hiddenTags.delete(tag);
    renderDevicePicker();
    void refreshSeries();
  });

  $('trdMRangeGroup')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-range]');
    if (!btn) return;
    st.rangeKey = btn.dataset.range || '1h';
    $('trdMRangeGroup').querySelectorAll('button[data-range]').forEach((b) => {
      b.classList.toggle('active', b.dataset.range === st.rangeKey);
    });
    $('trdMCustomBar')?.classList.toggle('open', st.rangeKey === 'custom');
    st.chart?.resetZoom();
    if (st.rangeKey !== 'custom') void refreshSeries();
  });

  $('trdMLayoutGroup')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-layout]');
    if (!btn) return;
    st.layout = btn.dataset.layout || 'stacked';
    $('trdMLayoutGroup').querySelectorAll('button[data-layout]').forEach((b) => {
      b.classList.toggle('active', b.dataset.layout === st.layout);
    });
    renderDevicePicker();
    renderPenTableAndChart();
  });

  $('trdMApplyCustomBtn')?.addEventListener('click', () => {
    st.customFrom = $('trdMFromInput')?.value || '';
    st.customTo = $('trdMToInput')?.value || '';
    st.chart?.resetZoom();
    void refreshSeries();
  });

  $('trdMFreezeBtn')?.addEventListener('click', () => {
    st.liveFrozen = !st.liveFrozen;
    st.pausedByZoom = false;
    updateFreezeButton();
    if (!st.liveFrozen) {
      st.chart?.resetZoom();
      void refreshSeries();
    }
  });

  $('trdMResetZoomBtn')?.addEventListener('click', () => st.chart?.resetZoom());
  $('trdMClearCursorsBtn')?.addEventListener('click', () => st.chart?.clearCursors());

  $('trdMAlarmsChk')?.addEventListener('change', (e) => {
    st.showAlarms = Boolean(e.target.checked);
    void refreshSeries();
  });

  $('trdMViewsSel')?.addEventListener('change', (e) => {
    const vid = e.target.value || '';
    st.activeViewId = vid;
    if ($('trdMDelViewBtn')) $('trdMDelViewBtn').disabled = !vid;
    const view = st.views.find((v) => v.id === vid);
    if (!view) return;
    st.selectedTags = Array.isArray(view.tags) ? [...view.tags] : [];
    st.hiddenTags.clear();
    for (const t of st.selectedTags) getColorForTag(t);
    st.rangeKey = view.rangeKey || '1h';
    if (view.config?.layout && LAYOUT_OPTIONS.some((l) => l.key === view.config.layout)) {
      st.layout = view.config.layout;
    }
    $('trdMRangeGroup')?.querySelectorAll('button[data-range]').forEach((b) => {
      b.classList.toggle('active', b.dataset.range === st.rangeKey);
    });
    $('trdMLayoutGroup')?.querySelectorAll('button[data-layout]').forEach((b) => {
      b.classList.toggle('active', b.dataset.layout === st.layout);
    });
    renderDevicePicker();
    void refreshSeries();
  });

  $('trdMSaveViewBtn')?.addEventListener('click', async () => {
    if (st.selectedTags.length === 0) {
      onStatus?.('Select at least one parameter before saving a multi-trend view.', 'err');
      return;
    }
    const defaultName = `Multi Trend (${st.selectedTags.length} pens · ${st.rangeKey})`;
    const name = typeof window.prompt === 'function' ? window.prompt('Save Multi-Device Trend View as:', defaultName) : defaultName;
    if (!name || !name.trim()) return;
    try {
      const res = await api.saveView({
        projectId,
        name: name.trim(),
        mode: 'multi',
        tags: st.selectedTags,
        rangeKey: st.rangeKey,
        config: {
          layout: st.layout,
          showAlarms: st.showAlarms,
        },
      });
      st.activeViewId = res.view?.id || '';
      await refreshViews();
      onStatus?.(`Saved Multi-Device view "${name.trim()}".`, 'ok');
    } catch (err) {
      onStatus?.(`Save failed: ${err.message}`, 'err');
    }
  });

  $('trdMDelViewBtn')?.addEventListener('click', async () => {
    if (!st.activeViewId) return;
    try {
      await api.deleteView(st.activeViewId);
      st.activeViewId = '';
      await refreshViews();
      onStatus?.('Deleted saved multi-trend view.', 'ok');
    } catch (err) {
      onStatus?.(`Delete failed: ${err.message}`, 'err');
    }
  });

  $('trdMCsvBtn')?.addEventListener('click', () => {
    if (st.selectedTags.length === 0) return;
    const url = api.buildExportCsvUrl({
      mode: 'multi',
      tags: st.selectedTags.join(','),
      range: st.rangeKey,
      from: st.rangeKey === 'custom' ? toMsFromLocal(st.customFrom) : '',
      to: st.rangeKey === 'custom' ? toMsFromLocal(st.customTo) : '',
    });
    window.open(url, '_blank', 'noopener');
  });

  $('trdMPngBtn')?.addEventListener('click', () => {
    const dataUrl = st.chart?.exportPngDataUrl();
    if (!dataUrl) return;
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `trend-multi-${st.selectedTags.length}pens.png`;
    a.click();
  });

  updateFreezeButton();

  async function init() {
    try {
      await Promise.all([refreshCatalog({ autoSeed: true }), refreshViews()]);
      await refreshSeries();
    } catch (err) {
      if (!st.disposed) onStatus?.(`Multi Trends init error: ${err.message}`, 'err');
    }
    if (!st.disposed) {
      st.pollTimer = setInterval(async () => {
        if (st.disposed || st.liveFrozen || st.rangeKey === 'custom') return;
        st.pollTicks += 1;
        if (st.devices.length === 0 || st.pollTicks % 4 === 0) {
          try { await refreshCatalog({ autoSeed: st.selectedTags.length === 0 }); } catch { /* retry next tick */ }
        }
        await refreshSeries();
      }, 2500);
    }
  }
  void init();

  return {
    async refresh() {
      await refreshCatalog({ autoSeed: false });
      await refreshSeries();
    },
    destroy() {
      st.disposed = true;
      if (st.pollTimer) {
        clearInterval(st.pollTimer);
        st.pollTimer = null;
      }
      st.chart?.destroy();
      st.chart = null;
    },
  };
}
