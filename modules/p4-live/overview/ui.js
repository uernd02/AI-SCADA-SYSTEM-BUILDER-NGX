// Pure Presentation & View-State Layer for P4 Live · Real-Time Overview & Tag Directory.
// STRICTLY imports ONLY from ../contracts/hostBridge.js and ./api.js.
// ZERO /js/store.js imports, ZERO sibling module imports, ZERO raw fetch().

import {
  escHtml,
  resolveActiveProject,
  formatLiveVal,
  formatShortTime,
  qualityChipClass,
  deviceStateChipClass,
  renderMaiBar,
  ensureP4LiveShellStyles,
  buildProjectBannerHtml,
  bindProjectSelector,
  triggerUrlDownload,
} from '../contracts/hostBridge.js';

import {
  fetchOverviewSnapshot,
  writeOverviewTag,
  setOverviewTagPin,
  buildOverviewExportCsvUrl,
  fetchTagDirectory,
  saveTagDirectoryNote,
  buildTagDirectoryExportCsvUrl,
  buildTagDirectoryExportJsonUrl,
} from './api.js';

const PANE_STATES = new WeakMap();
const DEFAULT_POLL_MS = 1000;
const SEARCH_DEBOUNCE_MS = 220;
const FALLBACK_QUALITIES = ['GOOD', 'STALE', 'BAD', 'DISCONNECTED'];

function isAbortError(err) {
  return err?.name === 'AbortError' || err?.code === 20;
}

function getActiveQuery(st) {
  return st.mode === 'tag-list' ? st.tagListQuery : st.overviewQuery;
}

function isViewerRole(st) {
  return String(st.role || '').toLowerCase() === 'viewer';
}

function formatRangeSummary(page, limit, total, countOnPage) {
  const safeTotal = Math.max(0, Number(total) || 0);
  if (safeTotal === 0 || countOnPage === 0) return '0 of 0';
  const start = (Math.max(1, Number(page) || 1) - 1) * Math.max(1, Number(limit) || 50) + 1;
  const end = Math.min(safeTotal, start + countOnPage - 1);
  return `${start}–${end} of ${safeTotal}`;
}

function parseWritePayload(rawValue, dataType) {
  const trimmed = String(rawValue ?? '').trim();
  const dt = String(dataType || '').toLowerCase();
  if (dt === 'bool' || dt === 'boolean') {
    const low = trimmed.toLowerCase();
    if (low === 'true' || low === '1' || low === 'on') return true;
    if (low === 'false' || low === '0' || low === 'off') return false;
    return trimmed;
  }
  if (dt !== 'string' && trimmed !== '' && Number.isFinite(Number(trimmed))) {
    return Number(trimmed);
  }
  return trimmed;
}

function buildPollingControlsHtml(pollMs) {
  const opts = [
    { ms: 1000, label: '1s' },
    { ms: 2000, label: '2s' },
    { ms: 3000, label: '3s' },
    { ms: 5000, label: '5s' },
    { ms: 0, label: 'Paused' },
  ];
  return `
    <div class="seg-group" data-p4-poll-group role="group" aria-label="Auto-poll interval">
      ${opts
        .map(
          (o) =>
            `<button type="button" class="seg-btn ${pollMs === o.ms ? 'active' : ''}" data-poll-ms="${o.ms}">${escHtml(o.label)}</button>`
        )
        .join('')}
    </div>
    <button type="button" class="btn sm" data-p4-refresh title="Refresh live telemetry now">↻ Refresh</button>`;
}

function buildAccessChipHtml(access, writeEnabled) {
  const acc = String(access || (writeEnabled ? 'read-write' : 'read')).toLowerCase();
  if (acc === 'read-write' || acc === 'rw' || acc === 'write' || acc === 'wo' || writeEnabled) {
    return `<span class="chip cyan">${escHtml(acc.toUpperCase())}</span>`;
  }
  return `<span class="chip">${escHtml(acc.toUpperCase())}</span>`;
}

function buildKpisHtml(st) {
  const kpis = st.overviewSnapshot?.kpis || null;
  const devicesTotal = Number(kpis?.devicesTotal || 0);
  const devicesOnline = Number(kpis?.devicesOnline || 0);
  const devicesConnecting = Number(kpis?.devicesConnecting || 0);
  const devicesStale = Number(kpis?.devicesStale || 0);
  const devicesError = Number(kpis?.devicesError || 0);
  const devicesDisconnected = Number(kpis?.devicesDisconnected || 0);

  const tagsTotal = Number(kpis?.tagsTotal || 0);
  const tagsGood = Number(kpis?.tagsGood || 0);
  const tagsStale = Number(kpis?.tagsStale || 0);
  const tagsBad = Number(kpis?.tagsBad || 0);
  const tagsUnhealthy = Number(kpis?.tagsUnhealthy || 0);
  const goodRatePct = Number(kpis?.goodRatePct || 0);
  const writableTags = Number(kpis?.writableTags || 0);
  const writableOnlineTags = Number(kpis?.writableOnlineTags || 0);
  const pinnedCount = Number(kpis?.pinnedCount || 0);
  const protocols = Array.isArray(kpis?.protocolBreakdown) ? kpis.protocolBreakdown : [];

  const devChipClass =
    devicesTotal === 0
      ? ''
      : devicesError > 0 || devicesOnline === 0
        ? 'crit'
        : devicesOnline < devicesTotal
          ? 'warn'
          : 'ok';
  const devChipLabel =
    devicesTotal === 0
      ? 'NO DEV'
      : devicesOnline === devicesTotal
        ? 'ALL ONLINE'
        : devicesError > 0
          ? `${devicesError} ERR`
          : 'PARTIAL';

  const qualChipClass =
    tagsTotal === 0 ? '' : goodRatePct >= 95 ? 'ok' : goodRatePct >= 75 ? 'warn' : 'crit';
  const qualChipLabel =
    tagsTotal === 0 ? 'NO TAGS' : goodRatePct >= 95 ? 'GOOD ≥ 95%' : goodRatePct >= 75 ? 'DEGRADED' : 'CRITICAL';

  const devCardClass = devicesError > 0 ? 'crit' : devicesStale > 0 || devicesConnecting > 0 ? 'warn' : '';
  const qualCardClass = tagsTotal > 0 && goodRatePct < 75 ? 'crit' : tagsTotal > 0 && goodRatePct < 95 ? 'warn' : '';

  const viewer = isViewerRole(st);
  const writeChipClass = viewer ? 'warn' : writableOnlineTags > 0 ? 'cyan' : '';
  const writeChipLabel = viewer ? 'VIEWER RO' : writableTags > 0 ? 'RW READY' : 'READ ONLY';

  const protoSummary = protocols.length
    ? protocols
        .slice(0, 3)
        .map((p) => `${p.protocol}: ${Number(p.deviceCount || 0)}d/${Number(p.tagCount || 0)}t`)
        .join(' · ') + (protocols.length > 3 ? ` · +${protocols.length - 3}` : '')
    : 'No active protocols';

  return `
    <div class="kpi-card ${devCardClass}">
      <div class="kpi-label">
        <span>Connected Devices</span>
        <span class="chip ${devChipClass}">${escHtml(devChipLabel)}</span>
      </div>
      <div class="kpi-value num">${devicesOnline} / ${devicesTotal}</div>
      <div class="kpi-meta num">${devicesConnecting} connecting · ${devicesStale} stale · ${devicesError} error${devicesDisconnected ? ` · ${devicesDisconnected} off` : ''}</div>
      ${renderMaiBar(devicesOnline, 0, Math.max(1, devicesTotal), Math.max(1, devicesTotal) * 0.8, Math.max(1, devicesTotal))}
    </div>

    <div class="kpi-card ${qualCardClass}">
      <div class="kpi-label">
        <span>Tag Data Quality</span>
        <span class="chip ${qualChipClass}">${escHtml(qualChipLabel)}</span>
      </div>
      <div class="kpi-value num">${goodRatePct.toFixed(1)}%</div>
      <div class="kpi-meta num">${tagsGood} GOOD · ${tagsUnhealthy} unhealthy (${tagsStale} stale · ${tagsBad} bad)</div>
      ${renderMaiBar(goodRatePct, 0, 100, 90, 100)}
    </div>

    <div class="kpi-card">
      <div class="kpi-label">
        <span>Live Tags &amp; Writable</span>
        <span class="chip ${writeChipClass}">${escHtml(writeChipLabel)}</span>
      </div>
      <div class="kpi-value num">${tagsTotal}</div>
      <div class="kpi-meta num">${writableOnlineTags} / ${writableTags} writable online</div>
      ${renderMaiBar(writableOnlineTags, 0, Math.max(1, writableTags || tagsTotal), 0, Math.max(1, writableTags || tagsTotal))}
    </div>

    <div class="kpi-card">
      <div class="kpi-label">
        <span>Pinned &amp; Protocols</span>
        <span class="chip vision">${protocols.length} PROTO</span>
      </div>
      <div class="kpi-value num">${pinnedCount} Pinned</div>
      <div class="kpi-meta">${escHtml(protoSummary)}</div>
      ${renderMaiBar(pinnedCount, 0, Math.max(1, tagsTotal), 0, Math.max(1, tagsTotal))}
    </div>`;
}

function buildRightPanelHtml(st) {
  const snap = st.overviewSnapshot;
  const devices = Array.isArray(snap?.devices) ? snap.devices : [];
  const kpis = snap?.kpis || {};
  const protocols = Array.isArray(kpis.protocolBreakdown) ? kpis.protocolBreakdown : [];
  const activeDeviceId = getActiveQuery(st).deviceId || '';
  const viewer = isViewerRole(st);

  const devicesHtml = devices.length
    ? devices
        .map((d) => {
          const isSelected = activeDeviceId !== '' && activeDeviceId === String(d.id || '');
          const stateCls = deviceStateChipClass(d.state);
          const tagCount = Number(d.tagCount || 0);
          const goodTagCount = Number(d.goodTagCount || 0);
          return `
            <div
              role="button"
              tabindex="0"
              data-filter-device="${escHtml(d.id)}"
              title="${isSelected ? 'Click to clear device filter' : 'Click to filter tags by this device'}"
              style="border:1px solid ${isSelected ? 'var(--flow-cyan-border)' : 'var(--border-subtle)'};background:${isSelected ? 'var(--flow-cyan-bg)' : 'var(--bg-elevated)'};padding:8px;cursor:pointer;border-radius:var(--radius-xs);"
            >
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:3px;">
                <strong style="font-size:12px;color:var(--text-primary);overflow-wrap:anywhere;">${escHtml(d.name || d.id)}</strong>
                <div style="display:flex;align-items:center;gap:4px;flex-shrink:0;">
                  ${isSelected ? '<span class="chip cyan">FILTERED</span>' : ''}
                  <span class="chip ${stateCls}">${escHtml(String(d.state || 'disconnected').toUpperCase())}</span>
                </div>
              </div>
              <div style="font-size:11px;color:var(--text-secondary);">
                <span>${escHtml(d.protocol || '—')}</span> · <span class="num">${escHtml(d.endpoint || '—')}</span>
              </div>
              <div class="num" style="font-size:10.5px;color:var(--text-muted);margin-top:4px;">
                ${goodTagCount} / ${tagCount} GOOD tags · Updated ${escHtml(formatShortTime(d.lastUpdatedMs))}
              </div>
              ${d.error ? `<div style="font-size:10.5px;color:var(--alarm-crit);margin-top:4px;overflow-wrap:anywhere;">${escHtml(d.error)}</div>` : ''}
            </div>`;
        })
        .join('')
    : `<div class="p4-live-empty" style="padding:12px;">No field devices configured in this project.</div>`;

  const protoRowsHtml = protocols.length
    ? protocols
        .map(
          (p) => `
          <div class="kv-item">
            <span class="k">${escHtml(p.protocol || 'Unknown')}</span>
            <span class="v num">${Number(p.connectedCount || 0)}/${Number(p.deviceCount || 0)} dev · ${Number(p.goodTagCount || 0)}/${Number(p.tagCount || 0)} GOOD</span>
          </div>`
        )
        .join('')
    : `<div class="kv-item"><span class="k">Protocols</span><span class="v">No telemetry mapped</span></div>`;

  const writeSummaryChip = viewer
    ? '<span class="chip warn">VIEWER · READ ONLY</span>'
    : Number(kpis.writableOnlineTags || 0) > 0
      ? `<span class="chip cyan">${Number(kpis.writableOnlineTags || 0)} Writable Online</span>`
      : '<span class="chip">0 Writable Online</span>';

  return `
    ${devicesHtml}
    <div class="kv-table" style="margin-bottom:0;margin-top:2px;">
      ${protoRowsHtml}
      <div class="kv-item">
        <span class="k">RBAC Authority</span>
        <span class="v">${writeSummaryChip}</span>
      </div>
      <div class="kv-item">
        <span class="k">Snapshot Sync</span>
        <span class="v num">${escHtml(formatShortTime(snap?.tsMs))}</span>
      </div>
    </div>`;
}

function buildOverviewTableHtml(st) {
  const items = Array.isArray(st.overviewSnapshot?.tags?.items) ? st.overviewSnapshot.tags.items : [];
  if (!st.overviewSnapshot && st.loading) {
    return `<div class="p4-live-empty">Loading live project tags…</div>`;
  }
  if (items.length === 0) {
    return `<div class="p4-live-empty">No live tags match the current filter criteria.</div>`;
  }

  const viewer = isViewerRole(st);

  const rowsHtml = items
    .map((item) => {
      const mappingId = String(item.mappingId || item.tag || '');
      const tagName = String(item.tag || mappingId);
      const isPinned = Boolean(item.pinned);
      const qClass = qualityChipClass(item.quality);
      const devClass = deviceStateChipClass(item.deviceState);
      const canInlineWrite = Boolean(item.canWrite) && !viewer;
      const draftVal = st.draftWrites.has(mappingId) ? st.draftWrites.get(mappingId) : '';
      const isWriting = st.mutatingKey === `write:${mappingId}`;
      const isPinning = st.mutatingKey === `pin:${tagName}`;
      const rangeHint =
        item.writeMin !== null && item.writeMin !== undefined && item.writeMax !== null && item.writeMax !== undefined
          ? `${item.writeMin}..${item.writeMax}`
          : String(item.dataType || '').toLowerCase() === 'boolean' || String(item.dataType || '').toLowerCase() === 'bool'
            ? 'true/false'
            : 'value';

      const writeControlsHtml = canInlineWrite
        ? `
          <div style="display:inline-flex;align-items:center;gap:4px;margin-top:4px;max-width:190px;">
            <input
              type="text"
              class="input num"
              data-write-input="${escHtml(mappingId)}"
              data-write-dtype="${escHtml(item.dataType || '')}"
              value="${escHtml(draftVal)}"
              placeholder="${escHtml(rangeHint)}"
              aria-label="Write value for ${escHtml(tagName)}"
              style="height:22px;padding:2px 6px;font-size:10.5px;width:96px;"
              ${isWriting ? 'disabled' : ''}
            />
            <button
              type="button"
              class="btn sm primary"
              data-write-submit="${escHtml(mappingId)}"
              data-write-dtype="${escHtml(item.dataType || '')}"
              data-write-tag="${escHtml(tagName)}"
              ${isWriting ? 'disabled' : ''}
            >${isWriting ? '…' : 'Write'}</button>
          </div>`
        : item.writeEnabled && viewer
          ? `<div style="margin-top:2px;"><span class="chip" title="Viewer role is read-only">RO · Viewer</span></div>`
          : '';

      return `
        <tr data-overview-row="${escHtml(mappingId)}">
          <td style="white-space:nowrap;">
            <div style="display:flex;align-items:center;gap:5px;">
              <button
                type="button"
                class="btn sm ${isPinned ? 'warn' : ''}"
                data-pin-toggle="${escHtml(tagName)}"
                data-pinned="${isPinned ? '1' : '0'}"
                title="${viewer ? 'Viewer role is read-only' : isPinned ? 'Unpin tag' : 'Pin tag to top'}"
                style="min-width:24px;padding:0 4px;"
                ${viewer || isPinning ? 'disabled' : ''}
              >${isPinned ? '★' : '☆'}</button>
              <div>
                <div class="num" style="font-weight:700;color:var(--text-primary);">${escHtml(tagName)}</div>
                ${item.unit ? `<div style="font-size:9.5px;color:var(--text-muted);">Unit: ${escHtml(item.unit)}</div>` : ''}
              </div>
            </div>
          </td>
          <td>
            <div style="font-weight:600;color:var(--text-primary);">${escHtml(item.deviceName || item.deviceId || '—')}</div>
            <div style="display:flex;align-items:center;gap:4px;margin-top:2px;font-size:10px;color:var(--text-muted);">
              <span class="sdot ${devClass}"></span>
              <span>${escHtml(item.protocol || '—')}</span>
            </div>
          </td>
          <td>
            <div><code>${escHtml(item.addressDisplay || '—')}</code></div>
            <div style="display:flex;align-items:center;gap:4px;margin-top:3px;font-size:10px;color:var(--text-muted);">
              <span class="num">${escHtml(item.dataType || '—')}</span>
              ${buildAccessChipHtml(item.access, item.writeEnabled)}
            </div>
          </td>
          <td>
            <div class="num" data-live-val-cell="${escHtml(mappingId)}" style="font-weight:700;color:var(--text-primary);white-space:nowrap;">
              ${escHtml(formatLiveVal(item.value, item.unit))}
            </div>
            ${writeControlsHtml}
          </td>
          <td>
            <span class="chip ${qClass}" data-live-q-cell="${escHtml(mappingId)}" title="${escHtml(item.error || item.quality || '')}">
              ${escHtml(item.quality || 'DISCONNECTED')}
            </span>
            ${item.error ? `<div style="font-size:9.5px;color:var(--alarm-crit);max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escHtml(item.error)}">${escHtml(item.error)}</div>` : ''}
          </td>
          <td class="num num-col" data-live-ts-cell="${escHtml(mappingId)}" style="white-space:nowrap;color:var(--text-secondary);">
            ${escHtml(formatShortTime(item.timestampMs))}
          </td>
        </tr>`;
    })
    .join('');

  return `
    <table class="data-table compact">
      <thead>
        <tr>
          <th>Tag</th>
          <th>Device &amp; Protocol</th>
          <th>Address / Type</th>
          <th>Live Value</th>
          <th>Quality</th>
          <th class="num-col">Updated</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>`;
}

function buildTagListTableHtml(st) {
  const items = Array.isArray(st.tagListData?.items) ? st.tagListData.items : [];
  if (!st.tagListData && st.loading) {
    return `<div class="p4-live-empty">Loading project tag directory…</div>`;
  }
  if (items.length === 0) {
    return `<div class="p4-live-empty">No tags match the current directory filters.</div>`;
  }

  const viewer = isViewerRole(st);
  const sort = st.tagListQuery.sort || 'tag';
  const dir = st.tagListQuery.dir === 'desc' ? 'desc' : 'asc';
  const arrow = (col) => (sort === col ? (dir === 'asc' ? ' ▲' : ' ▼') : '');

  const rowsHtml = items
    .map((item) => {
      const mappingId = String(item.mappingId || item.tag || '');
      const tagName = String(item.tag || mappingId);
      const qClass = qualityChipClass(item.quality);
      const devClass = deviceStateChipClass(item.deviceState);
      const isEditing = st.editingNote && st.editingNote.tagName === tagName;
      const isSaving = st.mutatingKey === `note:${tagName}`;

      const noteDisplayHtml = `
        <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:6px;">
          <div style="min-width:0;">
            ${item.groupLabel ? `<span class="chip vision" style="margin-bottom:2px;">${escHtml(item.groupLabel)}</span>` : ''}
            <div style="font-size:10.5px;color:${item.description ? 'var(--text-secondary)' : 'var(--text-muted)'};overflow-wrap:anywhere;">
              ${item.description ? escHtml(item.description) : '—'}
            </div>
          </div>
          <button
            type="button"
            class="btn sm"
            data-note-edit="${escHtml(tagName)}"
            data-note-group-init="${escHtml(item.groupLabel || '')}"
            data-note-desc-init="${escHtml(item.description || '')}"
            title="${viewer ? 'Viewer role is read-only' : 'Edit group & engineering note'}"
            ${viewer ? 'disabled' : ''}
          >${isEditing ? 'Editing' : 'Edit'}</button>
        </div>`;

      const editorRowHtml = isEditing
        ? `
          <tr style="background:var(--bg-elevated);">
            <td colspan="7" style="padding:8px;">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <span class="chip cyan">Edit Note · ${escHtml(tagName)}</span>
                <input
                  type="text"
                  class="input"
                  data-note-group
                  value="${escHtml(st.editingNote.groupLabel)}"
                  placeholder="Group label (e.g. Chiller Plant, Electrical)"
                  style="height:24px;font-size:11px;flex:1 1 150px;min-width:140px;"
                  ${isSaving ? 'disabled' : ''}
                />
                <input
                  type="text"
                  class="input"
                  data-note-desc
                  value="${escHtml(st.editingNote.description)}"
                  placeholder="Engineering description or scaling note"
                  style="height:24px;font-size:11px;flex:2 1 240px;min-width:180px;"
                  ${isSaving ? 'disabled' : ''}
                />
                <button type="button" class="btn sm ok" data-note-save="${escHtml(tagName)}" ${viewer || isSaving ? 'disabled' : ''}>${isSaving ? 'Saving…' : 'Save Note'}</button>
                <button type="button" class="btn sm" data-note-cancel ${isSaving ? 'disabled' : ''}>Cancel</button>
              </div>
            </td>
          </tr>`
        : '';

      return `
        <tr data-taglist-row="${escHtml(mappingId)}">
          <td style="white-space:nowrap;">
            <div class="num" style="font-weight:700;color:var(--text-primary);">${escHtml(tagName)}</div>
            ${item.unit ? `<div style="font-size:9.5px;color:var(--text-muted);">Unit: ${escHtml(item.unit)}</div>` : ''}
          </td>
          <td>
            <div style="font-weight:600;color:var(--text-primary);">${escHtml(item.deviceName || item.deviceId || '—')}</div>
            <div style="display:flex;align-items:center;gap:4px;margin-top:2px;font-size:10px;color:var(--text-muted);">
              <span class="sdot ${devClass}"></span>
              <span>${escHtml(item.protocol || '—')}</span>
            </div>
          </td>
          <td><code>${escHtml(item.addressDisplay || '—')}</code></td>
          <td>
            <div class="num" style="font-size:10.5px;">${escHtml(item.dataType || '—')}</div>
            <div style="margin-top:2px;">${buildAccessChipHtml(item.access, item.writeEnabled)}</div>
          </td>
          <td class="num" data-live-val-cell="${escHtml(mappingId)}" style="font-weight:700;white-space:nowrap;">
            ${escHtml(formatLiveVal(item.value, item.unit))}
          </td>
          <td>
            <span class="chip ${qClass}" data-live-q-cell="${escHtml(mappingId)}">${escHtml(item.quality || 'DISCONNECTED')}</span>
            <div class="num" data-live-ts-cell="${escHtml(mappingId)}" style="font-size:9.5px;color:var(--text-muted);margin-top:2px;">${escHtml(formatShortTime(item.timestampMs))}</div>
          </td>
          <td style="min-width:170px;">${noteDisplayHtml}</td>
        </tr>
        ${editorRowHtml}`;
    })
    .join('');

  return `
    <table class="data-table compact">
      <thead>
        <tr>
          <th data-sort-col="tag" style="cursor:pointer;">Tag${arrow('tag')}</th>
          <th data-sort-col="deviceName" style="cursor:pointer;">Device / Protocol${arrow('deviceName')}</th>
          <th data-sort-col="addressDisplay" style="cursor:pointer;">Address${arrow('addressDisplay')}</th>
          <th data-sort-col="dataType" style="cursor:pointer;">Type / Access${arrow('dataType')}</th>
          <th>Live Value</th>
          <th data-sort-col="quality" style="cursor:pointer;">Quality${arrow('quality')}</th>
          <th data-sort-col="groupLabel" style="cursor:pointer;">Group / Note${arrow('groupLabel')}</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>`;
}

function buildLeftToolbarHtml(st) {
  const q = getActiveQuery(st);
  const hasFilters = Boolean(
    q.q ||
      q.deviceId ||
      q.protocol ||
      q.quality ||
      q.access ||
      (st.mode === 'overview' && q.pinnedOnly)
  );

  if (st.mode === 'overview') {
    return `
      <input
        type="search"
        class="input"
        data-filter-q
        value="${escHtml(q.q)}"
        placeholder="Search tag, device, address…"
        aria-label="Search live tags"
        style="height:24px;font-size:11px;flex:1 1 170px;min-width:140px;max-width:260px;"
      />
      <select class="tb-select" data-filter-device-sel aria-label="Filter by device" style="height:24px;font-size:11px;min-width:120px;max-width:185px;">
        <option value="">All Devices</option>
      </select>
      <select class="tb-select" data-filter-protocol-sel aria-label="Filter by protocol" style="height:24px;font-size:11px;min-width:105px;max-width:155px;">
        <option value="">All Protocols</option>
      </select>
      <select class="tb-select" data-filter-quality-sel aria-label="Filter by quality" style="height:24px;font-size:11px;min-width:105px;max-width:145px;">
        <option value="">All Qualities</option>
      </select>
      <button
        type="button"
        class="btn sm ${q.pinnedOnly ? 'primary' : ''}"
        data-toggle-pinned-only
        aria-pressed="${q.pinnedOnly ? 'true' : 'false'}"
      >★ Pinned Only</button>
      <button
        type="button"
        class="btn sm"
        data-reset-filters
        style="display:${hasFilters ? 'inline-flex' : 'none'};"
      >Reset</button>`;
  }

  return `
    <input
      type="search"
      class="input"
      data-filter-q
      value="${escHtml(q.q)}"
      placeholder="Search tag, address, note…"
      aria-label="Search tag directory"
      style="height:24px;font-size:11px;flex:1 1 160px;min-width:130px;max-width:240px;"
    />
    <select class="tb-select" data-filter-device-sel aria-label="Filter by device" style="height:24px;font-size:11px;min-width:115px;max-width:175px;">
      <option value="">All Devices</option>
    </select>
    <select class="tb-select" data-filter-protocol-sel aria-label="Filter by protocol" style="height:24px;font-size:11px;min-width:100px;max-width:150px;">
      <option value="">All Protocols</option>
    </select>
    <select class="tb-select" data-filter-quality-sel aria-label="Filter by quality" style="height:24px;font-size:11px;min-width:100px;max-width:140px;">
      <option value="">All Qualities</option>
    </select>
    <select class="tb-select" data-filter-access-sel aria-label="Filter by access" style="height:24px;font-size:11px;min-width:95px;max-width:135px;">
      <option value="">All Access</option>
    </select>
    <button
      type="button"
      class="btn sm"
      data-reset-filters
      style="display:${hasFilters ? 'inline-flex' : 'none'};"
    >Reset</button>`;
}

function syncSelectOptions(selectEl, options, selectedValue, placeholder, cacheKey, sigCache) {
  if (!selectEl) return;
  const normalized = options.map((opt) =>
    typeof opt === 'string' ? { value: opt, label: opt } : { value: String(opt.value ?? ''), label: String(opt.label ?? opt.value ?? '') }
  );
  const sig = `${placeholder}|${normalized.map((o) => `${o.value}=${o.label}`).join('|')}`;
  if (sigCache.get(cacheKey) !== sig) {
    sigCache.set(cacheKey, sig);
    selectEl.innerHTML =
      `<option value="">${escHtml(placeholder)}</option>` +
      normalized
        .map((o) => `<option value="${escHtml(o.value)}">${escHtml(o.label)}</option>`)
        .join('');
  }
  const desired = String(selectedValue || '');
  if (selectEl.value !== desired) {
    selectEl.value = desired;
  }
}

function syncToolbarControls(pane, st) {
  const toolbar = pane.querySelector('[data-slot="left-toolbar"]');
  if (!toolbar) return;
  const q = getActiveQuery(st);

  const devicesSource =
    st.mode === 'tag-list'
      ? (st.tagListData?.facets?.devices || st.overviewSnapshot?.availableFilters?.devices || [])
      : (st.overviewSnapshot?.availableFilters?.devices || st.overviewSnapshot?.devices || []);
  const protocolsSource =
    st.mode === 'tag-list'
      ? (st.tagListData?.facets?.protocols || st.overviewSnapshot?.availableFilters?.protocols || [])
      : (st.overviewSnapshot?.availableFilters?.protocols || []);
  const qualitiesSource =
    st.mode === 'tag-list'
      ? (st.tagListData?.facets?.qualities || FALLBACK_QUALITIES)
      : (st.overviewSnapshot?.availableFilters?.qualities || FALLBACK_QUALITIES);
  const accessesSource = st.tagListData?.facets?.accesses || ['read', 'read-write', 'write'];

  const deviceOptions = devicesSource.map((d) =>
    typeof d === 'string' ? { value: d, label: d } : { value: d.id, label: d.name || d.id }
  );

  syncSelectOptions(
    toolbar.querySelector('[data-filter-device-sel]'),
    deviceOptions,
    q.deviceId,
    'All Devices',
    `${st.mode}:devices`,
    st.selectSigCache
  );
  syncSelectOptions(
    toolbar.querySelector('[data-filter-protocol-sel]'),
    protocolsSource,
    q.protocol,
    'All Protocols',
    `${st.mode}:protocols`,
    st.selectSigCache
  );
  syncSelectOptions(
    toolbar.querySelector('[data-filter-quality-sel]'),
    qualitiesSource,
    q.quality,
    'All Qualities',
    `${st.mode}:qualities`,
    st.selectSigCache
  );
  if (st.mode === 'tag-list') {
    syncSelectOptions(
      toolbar.querySelector('[data-filter-access-sel]'),
      accessesSource,
      q.access,
      'All Access',
      `${st.mode}:accesses`,
      st.selectSigCache
    );
  }

  const pinBtn = toolbar.querySelector('[data-toggle-pinned-only]');
  if (pinBtn) {
    pinBtn.classList.toggle('primary', Boolean(q.pinnedOnly));
    pinBtn.setAttribute('aria-pressed', q.pinnedOnly ? 'true' : 'false');
  }

  const hasFilters = Boolean(
    q.q ||
      q.deviceId ||
      q.protocol ||
      q.quality ||
      q.access ||
      (st.mode === 'overview' && q.pinnedOnly)
  );
  const resetBtn = toolbar.querySelector('[data-reset-filters]');
  if (resetBtn) {
    resetBtn.style.display = hasFilters ? 'inline-flex' : 'none';
  }
}

function buildLeftPagerHtml(st) {
  const q = getActiveQuery(st);
  let page = q.page;
  let limit = q.limit;
  let total = 0;
  let totalPages = 1;
  let countOnPage = 0;
  let extraInfo = '';

  if (st.mode === 'overview') {
    const t = st.overviewSnapshot?.tags;
    page = Number(t?.page || q.page || 1);
    limit = Number(t?.limit || q.limit || 50);
    total = Number(t?.total || 0);
    totalPages = Math.max(1, Number(t?.totalPages || 1));
    countOnPage = Array.isArray(t?.items) ? t.items.length : 0;
    const totalUnfiltered = Number(t?.totalUnfiltered ?? total);
    if (totalUnfiltered !== total) {
      extraInfo = ` (${totalUnfiltered} unfiltered)`;
    }
  } else {
    const p = st.tagListData?.pagination;
    page = Number(p?.page || q.page || 1);
    limit = Number(p?.limit || q.limit || 50);
    total = Number(p?.total || 0);
    totalPages = Math.max(1, Number(p?.totalPages || 1));
    countOnPage = Array.isArray(st.tagListData?.items) ? st.tagListData.items.length : 0;
  }

  const hasPrev = page > 1;
  const hasNext = page < totalPages;
  const rangeStr = formatRangeSummary(page, limit, total, countOnPage);

  return `
    <div class="num">Showing ${escHtml(rangeStr)}${escHtml(extraInfo)} · Page ${page} / ${totalPages}</div>
    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
      <label style="font-size:10px;color:var(--text-muted);">Rows:</label>
      <select class="tb-select" data-page-limit aria-label="Rows per page" style="height:22px;font-size:10.5px;min-width:62px;">
        ${[25, 50, 100]
          .map((n) => `<option value="${n}" ${limit === n ? 'selected' : ''}>${n}</option>`)
          .join('')}
      </select>
      <button type="button" class="btn sm" data-page-prev ${hasPrev ? '' : 'disabled'}>← Prev</button>
      <button type="button" class="btn sm" data-page-next ${hasNext ? '' : 'disabled'}>Next →</button>
    </div>`;
}

function patchLiveCellsInPlace(tableSlot, items) {
  if (!tableSlot || !Array.isArray(items)) return;
  for (const item of items) {
    const key = String(item.mappingId || item.tag || '');
    if (!key) continue;
    const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(key) : key.replace(/["\\]/g, '\\$&');
    const valEl = tableSlot.querySelector(`[data-live-val-cell="${escaped}"]`);
    if (valEl) {
      valEl.textContent = formatLiveVal(item.value, item.unit);
    }
    const qEl = tableSlot.querySelector(`[data-live-q-cell="${escaped}"]`);
    if (qEl) {
      const cls = qualityChipClass(item.quality);
      qEl.className = `chip${cls ? ` ${cls}` : ''}`;
      qEl.textContent = String(item.quality || 'DISCONNECTED');
    }
    const tsEl = tableSlot.querySelector(`[data-live-ts-cell="${escaped}"]`);
    if (tsEl) {
      tsEl.textContent = formatShortTime(item.timestampMs);
    }
  }
}

function isUserTypingInsideTable(pane) {
  const active = pane?.ownerDocument?.activeElement;
  if (!active || !pane.contains(active)) return false;
  return Boolean(active.closest('[data-slot="left-table"]')) && active.matches('input, textarea, select');
}

function renderBannerSlot(pane, st) {
  const slot = pane.querySelector('[data-slot="banner"]');
  if (!slot) return;
  if (!st.banner) {
    slot.innerHTML = '';
    return;
  }
  const cls = st.banner.kind === 'err' ? 'p4-live-err' : 'p4-live-ok';
  slot.innerHTML = `
    <div class="${cls}" style="display:flex;align-items:center;justify-content:space-between;gap:8px;border-radius:var(--radius-xs);">
      <span>${escHtml(st.banner.text)}</span>
      <button type="button" class="btn sm" data-dismiss-banner aria-label="Dismiss message">✕</button>
    </div>`;
}

function renderHeaderMeta(pane, st) {
  const titleEl = pane.querySelector('[data-slot="view-title-name"]');
  if (titleEl) {
    const resolvedName = st.overviewSnapshot?.projectName || st.projectName || st.projectId || 'No Project Selected';
    titleEl.textContent = `Real-Time Overview · ${resolvedName}`;
  }

  const tsChip = pane.querySelector('[data-slot="ts-chip"]');
  if (tsChip) {
    const ts = st.overviewSnapshot?.tsMs;
    tsChip.textContent = ts ? `SYNC ${formatShortTime(ts)}` : 'STANDBY';
  }

  const subEl = pane.querySelector('[data-slot="view-sub"]');
  if (subEl) {
    const modeLbl = st.mode === 'tag-list' ? 'Full Tag List Directory' : 'Live Telemetry Matrix';
    subEl.innerHTML = st.projectId
      ? `Project <code>${escHtml(st.projectId)}</code> · ${escHtml(modeLbl)} · RBAC <code>${escHtml(st.role.toUpperCase())}</code>`
      : `Select a live SCADA project from the bar above to inspect real-time field telemetry and tag metadata.`;
  }

  const exportJsonBtn = pane.querySelector('[data-export-json]');
  if (exportJsonBtn) {
    exportJsonBtn.style.display = st.mode === 'tag-list' && st.projectId ? 'inline-flex' : 'none';
  }
  const exportCsvBtn = pane.querySelector('[data-export-csv]');
  if (exportCsvBtn) {
    exportCsvBtn.disabled = !st.projectId;
  }

  pane.querySelectorAll('[data-mode-switch]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.modeSwitch === st.mode);
  });
  pane.querySelectorAll('[data-poll-ms]').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.pollMs) === st.pollMs);
  });
}

function renderDataSections(pane, st, { forceTableRedraw = false } = {}) {
  renderHeaderMeta(pane, st);
  renderBannerSlot(pane, st);

  if (!st.projectId) return;

  const kpiSlot = pane.querySelector('[data-slot="kpi-grid"]');
  if (kpiSlot) {
    kpiSlot.innerHTML = buildKpisHtml(st);
  }

  const leftHead = pane.querySelector('[data-slot="left-head"]');
  if (leftHead) {
    const q = getActiveQuery(st);
    const activeDev = q.deviceId
      ? (st.overviewSnapshot?.devices || []).find((d) => String(d.id) === String(q.deviceId))
      : null;
    const devFilterBadge = q.deviceId
      ? `<span class="chip cyan">Device: ${escHtml(activeDev?.name || q.deviceId)}</span>
         <button type="button" class="btn sm" data-clear-device-filter>× All Devices</button>`
      : '';

    if (st.mode === 'overview') {
      const total = Number(st.overviewSnapshot?.tags?.total || 0);
      const totalUnfiltered = Number(st.overviewSnapshot?.tags?.totalUnfiltered ?? total);
      leftHead.innerHTML = `
        <span class="pane-title">Live Project Tag Matrix</span>
        <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
          ${devFilterBadge}
          <span class="chip cyan num">${total} / ${totalUnfiltered} Tags</span>
        </div>`;
    } else {
      const sum = st.tagListData?.summary || {};
      const total = Number(st.tagListData?.pagination?.total || sum.totalTags || 0);
      leftHead.innerHTML = `
        <span class="pane-title">Searchable Project Tag Directory</span>
        <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
          ${devFilterBadge}
          <span class="chip cyan num">${total} Tags</span>
          <span class="chip vision num">${Number(sum.annotatedCount || 0)} Annotated</span>
        </div>`;
    }
  }

  syncToolbarControls(pane, st);

  const tableSlot = pane.querySelector('[data-slot="left-table"]');
  if (tableSlot) {
    const items =
      st.mode === 'overview'
        ? st.overviewSnapshot?.tags?.items || []
        : st.tagListData?.items || [];

    if (!forceTableRedraw && isUserTypingInsideTable(pane)) {
      patchLiveCellsInPlace(tableSlot, items);
    } else {
      tableSlot.innerHTML = st.mode === 'overview' ? buildOverviewTableHtml(st) : buildTagListTableHtml(st);
    }
  }

  const pagerSlot = pane.querySelector('[data-slot="left-pager"]');
  if (pagerSlot) {
    pagerSlot.innerHTML = buildLeftPagerHtml(st);
  }

  const rightHead = pane.querySelector('[data-slot="right-head"]');
  if (rightHead) {
    const kpis = st.overviewSnapshot?.kpis || {};
    const online = Number(kpis.devicesOnline || 0);
    const total = Number(kpis.devicesTotal || 0);
    const chipCls = total === 0 ? '' : online === total ? 'ok' : online > 0 ? 'warn' : 'crit';
    const hasDevFilter = Boolean(getActiveQuery(st).deviceId);
    rightHead.innerHTML = `
      <span class="pane-title">Connected Field Device Fleet &amp; Protocol Breakdown</span>
      <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
        ${hasDevFilter ? '<button type="button" class="btn sm" data-clear-device-filter>All</button>' : ''}
        <span class="chip ${chipCls} num">${online} / ${total} Online</span>
      </div>`;
  }

  const rightBody = pane.querySelector('[data-slot="right-body"]');
  if (rightBody) {
    rightBody.innerHTML = buildRightPanelHtml(st);
  }
}

function rebuildToolbar(pane, st) {
  const toolbar = pane.querySelector('[data-slot="left-toolbar"]');
  if (!toolbar) return;
  st.selectSigCache.clear();
  toolbar.innerHTML = buildLeftToolbarHtml(st);
  syncToolbarControls(pane, st);
}

function setBanner(pane, st, kind, text, { autoClearMs = 0 } = {}) {
  if (st.bannerTimer) {
    clearTimeout(st.bannerTimer);
    st.bannerTimer = null;
  }
  st.banner = text ? { kind, text } : null;
  renderBannerSlot(pane, st);
  if (autoClearMs > 0 && st.banner) {
    st.bannerTimer = setTimeout(() => {
      if (st.unmounted) return;
      st.banner = null;
      st.bannerTimer = null;
      renderBannerSlot(pane, st);
    }, autoClearMs);
  }
}

function schedulePolling(pane, st) {
  if (st.pollTimer) {
    clearInterval(st.pollTimer);
    st.pollTimer = null;
  }
  if (st.unmounted || !st.projectId || st.pollMs <= 0) return;
  st.pollTimer = setInterval(() => {
    if (st.unmounted || !st.projectId) return;
    void loadData(pane, st, { silent: true });
  }, st.pollMs);
}

async function loadData(pane, st, { silent = false, forceTableRedraw = false } = {}) {
  if (st.unmounted || !st.projectId) return;

  // Cancel superseded in-flight fetch
  if (st.reqController) {
    st.reqController.abort();
  }
  const reqController = new AbortController();
  st.reqController = reqController;
  const seq = ++st.reqSeq;

  if (!silent) {
    st.loading = true;
  }

  try {
    if (st.mode === 'overview') {
      const q = st.overviewQuery;
      const snap = await fetchOverviewSnapshot(
        {
          projectId: st.projectId,
          page: q.page,
          limit: q.limit,
          q: q.q,
          deviceId: q.deviceId,
          protocol: q.protocol,
          quality: q.quality,
          access: q.access,
          pinnedOnly: q.pinnedOnly,
        },
        { signal: reqController.signal }
      );
      if (st.unmounted || st.reqSeq !== seq) return;
      st.overviewSnapshot = snap;
      if (snap?.projectName) {
        st.projectName = snap.projectName;
      }
    } else {
      const q = st.tagListQuery;
      const [snap, tagRes] = await Promise.all([
        fetchOverviewSnapshot(
          {
            projectId: st.projectId,
            page: 1,
            limit: 1,
          },
          { signal: reqController.signal }
        ),
        fetchTagDirectory(
          {
            projectId: st.projectId,
            q: q.q,
            deviceId: q.deviceId,
            protocol: q.protocol,
            access: q.access,
            quality: q.quality,
            sort: q.sort,
            dir: q.dir,
            page: q.page,
            limit: q.limit,
          },
          { signal: reqController.signal }
        ),
      ]);
      if (st.unmounted || st.reqSeq !== seq) return;
      st.overviewSnapshot = snap;
      st.tagListData = tagRes;
      if (snap?.projectName) {
        st.projectName = snap.projectName;
      }
    }

    st.loading = false;
    if (st.banner?.kind === 'err') {
      st.banner = null;
    }
    renderDataSections(pane, st, { forceTableRedraw });
  } catch (err) {
    if (st.unmounted || isAbortError(err) || st.reqSeq !== seq) return;
    st.loading = false;
    setBanner(pane, st, 'err', err?.message || 'Failed to load live project telemetry.');
    renderDataSections(pane, st, { forceTableRedraw: false });
  }
}

async function handleWriteTag(pane, st, mappingId, dataType, tagName) {
  if (st.unmounted || !st.projectId) return;
  if (isViewerRole(st)) {
    setBanner(pane, st, 'err', 'Viewer role is read-only. Tag writes are disabled.');
    return;
  }
  const rawDraft = st.draftWrites.get(mappingId) ?? '';
  if (String(rawDraft).trim() === '') {
    setBanner(pane, st, 'err', `Enter a value before writing to ${tagName || mappingId}.`);
    return;
  }

  const parsedValue = parseWritePayload(rawDraft, dataType);
  st.mutatingKey = `write:${mappingId}`;
  renderDataSections(pane, st, { forceTableRedraw: true });

  try {
    await writeOverviewTag(
      {
        projectId: st.projectId,
        mappingId,
        value: parsedValue,
        actor: st.actor,
      },
      { signal: st.lifecycleController.signal }
    );
    if (st.unmounted) return;
    st.draftWrites.delete(mappingId);
    st.mutatingKey = '';
    setBanner(pane, st, 'ok', `Write dispatched to ${tagName || mappingId} (${String(parsedValue)}).`, {
      autoClearMs: 4000,
    });
    await loadData(pane, st, { silent: true, forceTableRedraw: true });
  } catch (err) {
    if (st.unmounted || isAbortError(err)) return;
    st.mutatingKey = '';
    setBanner(pane, st, 'err', err?.message || `Failed to write to ${tagName || mappingId}.`);
    renderDataSections(pane, st, { forceTableRedraw: true });
  }
}

async function handleTogglePin(pane, st, tagName, currentlyPinned) {
  if (st.unmounted || !st.projectId) return;
  if (isViewerRole(st)) {
    setBanner(pane, st, 'err', 'Viewer role is read-only. Pinning tags is disabled.');
    return;
  }
  const nextPinned = !currentlyPinned;
  st.mutatingKey = `pin:${tagName}`;
  renderDataSections(pane, st, { forceTableRedraw: true });

  try {
    await setOverviewTagPin(
      {
        projectId: st.projectId,
        tagName,
        pinned: nextPinned,
        actor: st.actor,
      },
      { signal: st.lifecycleController.signal }
    );
    if (st.unmounted) return;
    st.mutatingKey = '';
    setBanner(pane, st, 'ok', `${nextPinned ? 'Pinned' : 'Unpinned'} ${tagName}.`, {
      autoClearMs: 3000,
    });
    await loadData(pane, st, { silent: true, forceTableRedraw: true });
  } catch (err) {
    if (st.unmounted || isAbortError(err)) return;
    st.mutatingKey = '';
    setBanner(pane, st, 'err', err?.message || `Failed to update pin for ${tagName}.`);
    renderDataSections(pane, st, { forceTableRedraw: true });
  }
}

async function handleSaveNote(pane, st, tagName) {
  if (st.unmounted || !st.projectId || !st.editingNote) return;
  if (isViewerRole(st)) {
    setBanner(pane, st, 'err', 'Viewer role is read-only. Editing tag notes is disabled.');
    return;
  }

  const groupLabel = String(st.editingNote.groupLabel || '').trim();
  const description = String(st.editingNote.description || '').trim();
  st.mutatingKey = `note:${tagName}`;
  renderDataSections(pane, st, { forceTableRedraw: true });

  try {
    await saveTagDirectoryNote(
      {
        projectId: st.projectId,
        tagName,
        groupLabel,
        description,
      },
      { signal: st.lifecycleController.signal }
    );
    if (st.unmounted) return;
    st.mutatingKey = '';
    st.editingNote = null;
    setBanner(pane, st, 'ok', `Saved engineering note for ${tagName}.`, { autoClearMs: 3500 });
    await loadData(pane, st, { silent: true, forceTableRedraw: true });
  } catch (err) {
    if (st.unmounted || isAbortError(err)) return;
    st.mutatingKey = '';
    setBanner(pane, st, 'err', err?.message || `Failed to save note for ${tagName}.`);
    renderDataSections(pane, st, { forceTableRedraw: true });
  }
}

function mountShell(pane, st, ctx) {
  const bannerHtml = buildProjectBannerHtml({
    sectionBadge: 'P4 LIVE · OVERVIEW & TAGS',
    projects: st.projects,
    activeProjectId: st.projectId,
    activeProjectName: st.projectName,
    extraHtml: buildPollingControlsHtml(st.pollMs),
  });

  const bodyHtml = !st.projectId
    ? `
      <div class="panel">
        <div class="panel-body">
          <div class="p4-live-empty">
            <div style="font-size:12.5px;font-weight:700;color:var(--text-primary);margin-bottom:4px;">No Active Live SCADA Project Selected</div>
            <div style="margin-bottom:10px;">Select a project from the <strong>Active Project</strong> dropdown above to monitor live field devices, tag quality, inline RBAC writes, and engineering tag annotations.</div>
            ${typeof ctx.openCommView === 'function' ? '<button type="button" class="btn sm primary" data-open-comm>Open Communication &amp; Tags →</button>' : ''}
          </div>
        </div>
      </div>`
    : `
      <div class="grid-4" data-slot="kpi-grid">
        ${buildKpisHtml(st)}
      </div>

      <div class="grid-2-1">
        <div class="panel" style="margin-bottom:0;">
          <div class="panel-head" data-slot="left-head">
            <span class="pane-title">Live Project Tag Matrix</span>
            <span class="chip cyan num">Loading…</span>
          </div>
          <div class="p4-live-toolbar" data-slot="left-toolbar"></div>
          <div class="table-wrap" data-slot="left-table">
            <div class="p4-live-empty">Loading live project tags…</div>
          </div>
          <div class="p4-live-pager" data-slot="left-pager"></div>
        </div>

        <div class="panel" style="margin-bottom:0;">
          <div class="panel-head" data-slot="right-head">
            <span class="pane-title">Connected Field Device Fleet &amp; Protocol Breakdown</span>
            <span class="chip num">0 / 0 Online</span>
          </div>
          <div class="panel-body" data-slot="right-body" style="display:flex;flex-direction:column;gap:8px;">
            <div class="p4-live-empty" style="padding:12px;">Loading field devices…</div>
          </div>
        </div>
      </div>`;

  pane.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:10px;">
      ${bannerHtml}

      <div class="view-header" style="margin-bottom:0;">
        <div>
          <div class="view-title">
            <span data-slot="view-title-name">Real-Time Overview · ${escHtml(st.projectName || st.projectId || 'No Project Selected')}</span>
            <span class="chip ok">LIVE REAL DATA</span>
            <span class="chip cyan num" data-slot="ts-chip">STANDBY</span>
          </div>
          <div class="view-sub" data-slot="view-sub"></div>
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <div class="seg-group" role="tablist" aria-label="Overview mode switcher">
            <button type="button" class="seg-btn ${st.mode === 'overview' ? 'active' : ''}" data-mode-switch="overview">Live Overview</button>
            <button type="button" class="seg-btn ${st.mode === 'tag-list' ? 'active' : ''}" data-mode-switch="tag-list">Full Tag List</button>
          </div>
          <button type="button" class="btn sm" data-export-csv ${st.projectId ? '' : 'disabled'}>⬇ Export CSV</button>
          <button type="button" class="btn sm" data-export-json style="display:${st.mode === 'tag-list' && st.projectId ? 'inline-flex' : 'none'};">⬇ Export JSON</button>
          <button type="button" class="btn sm primary" data-open-comm ${typeof ctx.openCommView === 'function' ? '' : 'disabled title="Communication view callback not provided"'}>Communication &amp; Tags →</button>
        </div>
      </div>

      <div data-slot="banner"></div>

      ${bodyHtml}
    </div>`;

  if (st.projectId) {
    rebuildToolbar(pane, st);
  }
  renderHeaderMeta(pane, st);

  bindProjectSelector(pane, st.projects, (proj) => {
    if (typeof ctx.selectLiveProject === 'function') {
      ctx.selectLiveProject(proj);
      return;
    }
    st.projectId = proj?.id || '';
    st.projectName = proj?.name || proj?.id || '';
    st.overviewSnapshot = null;
    st.tagListData = null;
    st.overviewQuery.page = 1;
    st.overviewQuery.deviceId = '';
    st.tagListQuery.page = 1;
    st.tagListQuery.deviceId = '';
    st.draftWrites.clear();
    st.editingNote = null;
    mountShell(pane, st, ctx);
    schedulePolling(pane, st);
    if (st.projectId) {
      void loadData(pane, st, { forceTableRedraw: true });
    }
  });
}

function bindEvents(pane, st, ctx) {
  const signal = st.lifecycleController.signal;

  pane.addEventListener(
    'click',
    (ev) => {
      const target = ev.target instanceof Element ? ev.target : null;
      if (!target) return;

      const dismissBtn = target.closest('[data-dismiss-banner]');
      if (dismissBtn) {
        setBanner(pane, st, 'ok', '');
        return;
      }

      const pollBtn = target.closest('[data-poll-ms]');
      if (pollBtn) {
        st.pollMs = Number(pollBtn.dataset.pollMs) || 0;
        renderHeaderMeta(pane, st);
        schedulePolling(pane, st);
        return;
      }

      if (target.closest('[data-p4-refresh]')) {
        void loadData(pane, st, { forceTableRedraw: true });
        return;
      }

      const modeBtn = target.closest('[data-mode-switch]');
      if (modeBtn) {
        const nextMode = modeBtn.dataset.modeSwitch === 'tag-list' ? 'tag-list' : 'overview';
        if (nextMode !== st.mode) {
          st.mode = nextMode;
          st.editingNote = null;
          renderHeaderMeta(pane, st);
          if (st.projectId) {
            rebuildToolbar(pane, st);
            renderDataSections(pane, st, { forceTableRedraw: true });
            void loadData(pane, st, { forceTableRedraw: true });
          }
        }
        return;
      }

      if (target.closest('[data-export-csv]')) {
        if (!st.projectId) return;
        const url =
          st.mode === 'tag-list'
            ? buildTagDirectoryExportCsvUrl({ projectId: st.projectId, ...st.tagListQuery })
            : buildOverviewExportCsvUrl(st.projectId);
        triggerUrlDownload(url);
        return;
      }

      if (target.closest('[data-export-json]')) {
        if (!st.projectId) return;
        const url = buildTagDirectoryExportJsonUrl({ projectId: st.projectId, ...st.tagListQuery });
        triggerUrlDownload(url);
        return;
      }

      if (target.closest('[data-open-comm]')) {
        if (typeof ctx.openCommView === 'function') {
          ctx.openCommView();
        }
        return;
      }

      if (target.closest('[data-toggle-pinned-only]')) {
        st.overviewQuery.pinnedOnly = !st.overviewQuery.pinnedOnly;
        st.overviewQuery.page = 1;
        syncToolbarControls(pane, st);
        void loadData(pane, st, { forceTableRedraw: true });
        return;
      }

      if (target.closest('[data-reset-filters]')) {
        if (st.mode === 'overview') {
          st.overviewQuery = {
            ...st.overviewQuery,
            q: '',
            deviceId: '',
            protocol: '',
            quality: '',
            access: '',
            pinnedOnly: false,
            page: 1,
          };
        } else {
          st.tagListQuery = {
            ...st.tagListQuery,
            q: '',
            deviceId: '',
            protocol: '',
            quality: '',
            access: '',
            page: 1,
          };
        }
        rebuildToolbar(pane, st);
        void loadData(pane, st, { forceTableRedraw: true });
        return;
      }

      if (target.closest('[data-clear-device-filter]')) {
        const q = getActiveQuery(st);
        q.deviceId = '';
        q.page = 1;
        syncToolbarControls(pane, st);
        void loadData(pane, st, { forceTableRedraw: true });
        return;
      }

      const devCard = target.closest('[data-filter-device]');
      if (devCard) {
        const clickedId = String(devCard.dataset.filterDevice || '');
        const q = getActiveQuery(st);
        q.deviceId = q.deviceId === clickedId ? '' : clickedId;
        q.page = 1;
        syncToolbarControls(pane, st);
        void loadData(pane, st, { forceTableRedraw: true });
        return;
      }

      const pinBtn = target.closest('[data-pin-toggle]');
      if (pinBtn) {
        const tagName = String(pinBtn.dataset.pinToggle || '');
        const currentlyPinned = pinBtn.dataset.pinned === '1';
        void handleTogglePin(pane, st, tagName, currentlyPinned);
        return;
      }

      const writeBtn = target.closest('[data-write-submit]');
      if (writeBtn) {
        const mappingId = String(writeBtn.dataset.writeSubmit || '');
        const dtype = String(writeBtn.dataset.writeDtype || '');
        const tagName = String(writeBtn.dataset.writeTag || mappingId);
        void handleWriteTag(pane, st, mappingId, dtype, tagName);
        return;
      }

      const editNoteBtn = target.closest('[data-note-edit]');
      if (editNoteBtn) {
        if (isViewerRole(st)) return;
        const tagName = String(editNoteBtn.dataset.noteEdit || '');
        if (st.editingNote?.tagName === tagName) {
          st.editingNote = null;
        } else {
          st.editingNote = {
            tagName,
            groupLabel: String(editNoteBtn.dataset.noteGroupInit || ''),
            description: String(editNoteBtn.dataset.noteDescInit || ''),
          };
        }
        renderDataSections(pane, st, { forceTableRedraw: true });
        return;
      }

      if (target.closest('[data-note-cancel]')) {
        st.editingNote = null;
        renderDataSections(pane, st, { forceTableRedraw: true });
        return;
      }

      const saveNoteBtn = target.closest('[data-note-save]');
      if (saveNoteBtn) {
        const tagName = String(saveNoteBtn.dataset.noteSave || '');
        void handleSaveNote(pane, st, tagName);
        return;
      }

      const sortTh = target.closest('[data-sort-col]');
      if (sortTh && st.mode === 'tag-list') {
        const col = String(sortTh.dataset.sortCol || 'tag');
        if (st.tagListQuery.sort === col) {
          st.tagListQuery.dir = st.tagListQuery.dir === 'asc' ? 'desc' : 'asc';
        } else {
          st.tagListQuery.sort = col;
          st.tagListQuery.dir = 'asc';
        }
        st.tagListQuery.page = 1;
        void loadData(pane, st, { forceTableRedraw: true });
        return;
      }

      if (target.closest('[data-page-prev]')) {
        const q = getActiveQuery(st);
        if (q.page > 1) {
          q.page -= 1;
          void loadData(pane, st, { forceTableRedraw: true });
        }
        return;
      }

      if (target.closest('[data-page-next]')) {
        const q = getActiveQuery(st);
        const totalPages =
          st.mode === 'overview'
            ? Number(st.overviewSnapshot?.tags?.totalPages || 1)
            : Number(st.tagListData?.pagination?.totalPages || 1);
        if (q.page < totalPages) {
          q.page += 1;
          void loadData(pane, st, { forceTableRedraw: true });
        }
      }
    },
    { signal }
  );

  pane.addEventListener(
    'input',
    (ev) => {
      const target = ev.target instanceof Element ? ev.target : null;
      if (!target) return;

      if (target.matches('[data-filter-q]')) {
        const q = getActiveQuery(st);
        q.q = String(target.value || '');
        q.page = 1;
        syncToolbarControls(pane, st);
        if (st.searchTimer) clearTimeout(st.searchTimer);
        st.searchTimer = setTimeout(() => {
          st.searchTimer = null;
          if (!st.unmounted) {
            void loadData(pane, st, { forceTableRedraw: true });
          }
        }, SEARCH_DEBOUNCE_MS);
        return;
      }

      if (target.matches('[data-write-input]')) {
        const mappingId = String(target.dataset.writeInput || '');
        st.draftWrites.set(mappingId, String(target.value || ''));
        return;
      }

      if (target.matches('[data-note-group]') && st.editingNote) {
        st.editingNote.groupLabel = String(target.value || '');
        return;
      }

      if (target.matches('[data-note-desc]') && st.editingNote) {
        st.editingNote.description = String(target.value || '');
      }
    },
    { signal }
  );

  pane.addEventListener(
    'change',
    (ev) => {
      const target = ev.target instanceof Element ? ev.target : null;
      if (!target) return;

      if (target.matches('[data-filter-device-sel]')) {
        const q = getActiveQuery(st);
        q.deviceId = String(target.value || '');
        q.page = 1;
        void loadData(pane, st, { forceTableRedraw: true });
        return;
      }
      if (target.matches('[data-filter-protocol-sel]')) {
        const q = getActiveQuery(st);
        q.protocol = String(target.value || '');
        q.page = 1;
        void loadData(pane, st, { forceTableRedraw: true });
        return;
      }
      if (target.matches('[data-filter-quality-sel]')) {
        const q = getActiveQuery(st);
        q.quality = String(target.value || '');
        q.page = 1;
        void loadData(pane, st, { forceTableRedraw: true });
        return;
      }
      if (target.matches('[data-filter-access-sel]')) {
        const q = getActiveQuery(st);
        q.access = String(target.value || '');
        q.page = 1;
        void loadData(pane, st, { forceTableRedraw: true });
        return;
      }
      if (target.matches('[data-page-limit]')) {
        const q = getActiveQuery(st);
        const nextLimit = Number(target.value);
        q.limit = Number.isFinite(nextLimit) && nextLimit > 0 ? nextLimit : 50;
        q.page = 1;
        void loadData(pane, st, { forceTableRedraw: true });
      }
    },
    { signal }
  );

  pane.addEventListener(
    'keydown',
    (ev) => {
      const target = ev.target instanceof Element ? ev.target : null;
      if (!target) return;

      if (ev.key === 'Enter' && target.matches('[data-write-input]')) {
        ev.preventDefault();
        const mappingId = String(target.dataset.writeInput || '');
        const dtype = String(target.dataset.writeDtype || '');
        const rowBtn = target.parentElement?.querySelector('[data-write-submit]');
        const tagName = String(rowBtn?.dataset.writeTag || mappingId);
        void handleWriteTag(pane, st, mappingId, dtype, tagName);
        return;
      }

      if (ev.key === 'Enter' && (target.matches('[data-note-group]') || target.matches('[data-note-desc]')) && st.editingNote) {
        ev.preventDefault();
        void handleSaveNote(pane, st, st.editingNote.tagName);
        return;
      }

      if (ev.key === 'Escape' && (target.matches('[data-note-group]') || target.matches('[data-note-desc]')) && st.editingNote) {
        ev.preventDefault();
        st.editingNote = null;
        renderDataSections(pane, st, { forceTableRedraw: true });
        return;
      }

      if ((ev.key === 'Enter' || ev.key === ' ') && target.matches('[data-filter-device]')) {
        ev.preventDefault();
        const clickedId = String(target.dataset.filterDevice || '');
        const q = getActiveQuery(st);
        q.deviceId = q.deviceId === clickedId ? '' : clickedId;
        q.page = 1;
        syncToolbarControls(pane, st);
        void loadData(pane, st, { forceTableRedraw: true });
      }
    },
    { signal }
  );
}

export function unmountModule(pane) {
  if (!pane) return;
  const st = PANE_STATES.get(pane);
  if (!st) return;

  st.unmounted = true;
  if (st.pollTimer) {
    clearInterval(st.pollTimer);
    st.pollTimer = null;
  }
  if (st.searchTimer) {
    clearTimeout(st.searchTimer);
    st.searchTimer = null;
  }
  if (st.bannerTimer) {
    clearTimeout(st.bannerTimer);
    st.bannerTimer = null;
  }
  if (st.reqController) {
    try { st.reqController.abort(); } catch { /* ignore */ }
    st.reqController = null;
  }
  if (st.lifecycleController) {
    try { st.lifecycleController.abort(); } catch { /* ignore */ }
  }
  PANE_STATES.delete(pane);
}

export async function renderModule(pane, ctx = {}) {
  if (!pane) return;
  unmountModule(pane);
  ensureP4LiveShellStyles(pane.ownerDocument || document);

  const resolved = resolveActiveProject(ctx);
  const st = {
    unmounted: false,
    lifecycleController: new AbortController(),
    reqController: null,
    reqSeq: 0,
    pollTimer: null,
    searchTimer: null,
    bannerTimer: null,
    pollMs: DEFAULT_POLL_MS,
    mode: 'overview',
    projectId: resolved.projectId,
    projectName: resolved.projectName,
    role: resolved.role,
    actor: resolved.actor,
    projects: Array.isArray(ctx.projects) ? ctx.projects : [],
    loading: false,
    mutatingKey: '',
    banner: null,
    overviewSnapshot: null,
    tagListData: null,
    draftWrites: new Map(),
    editingNote: null,
    selectSigCache: new Map(),
    overviewQuery: {
      q: '',
      deviceId: '',
      protocol: '',
      quality: '',
      access: '',
      pinnedOnly: false,
      page: 1,
      limit: 50,
    },
    tagListQuery: {
      q: '',
      deviceId: '',
      protocol: '',
      quality: '',
      access: '',
      sort: 'tag',
      dir: 'asc',
      page: 1,
      limit: 50,
    },
  };

  PANE_STATES.set(pane, st);
  mountShell(pane, st, ctx);
  bindEvents(pane, st, ctx);

  if (st.projectId) {
    schedulePolling(pane, st);
    await loadData(pane, st, { forceTableRedraw: true });
  }
}
