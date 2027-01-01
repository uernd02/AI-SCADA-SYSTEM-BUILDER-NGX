// Pure Presentation & View-State Layer for P4 Live · Tag List Management Module.
// STRICTLY imports ONLY from ../contracts/hostBridge.js and ./api.js.
// ZERO /js/store.js imports, ZERO sibling module imports, ZERO raw fetch().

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
  triggerUrlDownload,
} from '../contracts/hostBridge.js';

import {
  buildTagListExportCsvUrl,
  buildTagListExportJsonUrl,
  fetchTagList,
  saveTagNote,
} from './api.js';

const PANE_STATES = new WeakMap();
const DEFAULT_POLL_MS = 3000;
const SEARCH_DEBOUNCE_MS = 220;
const FALLBACK_QUALITIES = Object.freeze(['GOOD', 'STALE', 'BAD', 'DISCONNECTED']);
const FALLBACK_ACCESSES = Object.freeze(['read', 'read-write', 'write']);
const POLL_OPTIONS = Object.freeze([
  { ms: 3000, label: '3s' },
  { ms: 5000, label: '5s' },
  { ms: 0, label: 'Paused' },
]);

function isAbortError(err) {
  return err?.name === 'AbortError' || err?.code === 20;
}

function abortAndClear(st, key) {
  if (st[key]) {
    try {
      st[key].abort();
    } catch {
      /* ignore abort error */
    }
    st[key] = null;
  }
}

function clearTimer(st, key, isInterval = false) {
  if (st[key] !== null && st[key] !== undefined) {
    if (isInterval) clearInterval(st[key]);
    else clearTimeout(st[key]);
    st[key] = null;
  }
}

function isViewerRole(st) {
  return String(st.role || '').toLowerCase() === 'viewer';
}

function buildPollingControlsHtml(pollMs) {
  return `
    <div class="seg-group" data-tl-poll-group role="group" aria-label="Auto-poll interval">
      ${POLL_OPTIONS.map(
        (o) =>
          `<button type="button" class="seg-btn ${pollMs === o.ms ? 'active' : ''}" data-tl-poll-ms="${o.ms}">${escHtml(o.label)}</button>`
      ).join('')}
    </div>
    <button type="button" class="btn sm" data-tl-refresh title="Refresh tag list now">↻ Refresh</button>`;
}

function buildAccessChipHtml(access, writeEnabled) {
  const acc = String(access || (writeEnabled ? 'read-write' : 'read')).toLowerCase();
  if (acc === 'read-write' || acc === 'rw' || acc === 'write' || acc === 'wo' || writeEnabled) {
    return `<span class="chip cyan">${escHtml(acc.toUpperCase())}</span>`;
  }
  return `<span class="chip">${escHtml(acc.toUpperCase())}</span>`;
}

function formatRangeSummary(page, limit, total, countOnPage) {
  const safeTotal = Math.max(0, Number(total) || 0);
  if (safeTotal === 0 || countOnPage === 0) return '0 of 0';
  const start = (Math.max(1, Number(page) || 1) - 1) * Math.max(1, Number(limit) || 50) + 1;
  const end = Math.min(safeTotal, start + countOnPage - 1);
  return `${start}–${end} of ${safeTotal}`;
}

function hasActiveFilters(query) {
  return Boolean(
    query.q ||
      query.deviceId ||
      query.protocol ||
      query.quality ||
      query.access ||
      query.groupLabel
  );
}

function setFeedback(pane, st, type, message, autoHideMs = 0) {
  if (st.destroyed) return;
  clearTimer(st, 'feedbackTimer', false);
  st.feedback = message ? { type, message } : null;
  renderFeedbackSlot(pane, st);

  if (message && autoHideMs > 0) {
    st.feedbackTimer = setTimeout(() => {
      if (st.destroyed) return;
      st.feedback = null;
      renderFeedbackSlot(pane, st);
    }, autoHideMs);
  }
}

function renderFeedbackSlot(pane, st) {
  const slot = pane.querySelector('[data-tl-feedback]');
  if (!slot) return;
  if (!st.feedback?.message) {
    slot.innerHTML = '';
    return;
  }
  const cls = st.feedback.type === 'ok' ? 'p4-live-ok' : 'p4-live-err';
  slot.innerHTML = `
    <div class="${cls}" role="${st.feedback.type === 'ok' ? 'status' : 'alert'}" style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;">
      <span>${escHtml(st.feedback.message)}</span>
      <button type="button" class="btn sm" data-tl-fb-close aria-label="Dismiss message" style="height:20px;padding:0 6px;">×</button>
    </div>`;
}

function renderHeaderAndKpis(pane, st) {
  const sum = st.data?.summary || {};
  const totalTags = Number(sum.totalTags || 0);
  const totalDevices = Number(sum.totalDevices || 0);
  const connectedDevices = Number(sum.connectedDevices || 0);
  const readableTags = Number(sum.readableTags || 0);
  const writableTags = Number(sum.writableTags || 0);
  const goodQualityNow = Number(sum.goodQualityNow || 0);
  const staleCount = Number(sum.staleCount || 0);
  const badCount = Number(sum.badCount || 0);
  const disconnectedCount = Number(sum.disconnectedCount || 0);
  const annotatedCount = Number(sum.annotatedCount || 0);

  const headChips = pane.querySelector('[data-tl-header-chips]');
  if (headChips) {
    const devChipCls =
      totalDevices === 0
        ? ''
        : connectedDevices === totalDevices
          ? 'ok'
          : connectedDevices === 0
            ? 'crit'
            : 'warn';
    headChips.innerHTML = `
      <span class="chip cyan num">${totalTags} Tags</span>
      <span class="chip ${devChipCls} num">${connectedDevices}/${totalDevices} Dev</span>`;
  }

  const syncedEl = pane.querySelector('[data-tl-synced]');
  if (syncedEl) {
    syncedEl.textContent = st.data?.tsMs ? ` · Synced ${formatShortTime(st.data.tsMs)}` : '';
  }

  const kpiSlot = pane.querySelector('[data-tl-kpis]');
  if (!kpiSlot) return;

  const goodPct = totalTags > 0 ? Math.round((goodQualityNow / totalTags) * 100) : 0;
  const qualChipCls =
    totalTags === 0 ? '' : goodPct >= 95 ? 'ok' : goodPct >= 75 ? 'warn' : 'crit';
  const qualChipLabel =
    totalTags === 0 ? 'NO TAGS' : `${goodPct}% GOOD`;
  const qualCardCls =
    totalTags > 0 && goodPct < 75 ? 'crit' : totalTags > 0 && goodPct < 95 ? 'warn' : '';

  const devChipCls =
    totalDevices === 0
      ? ''
      : connectedDevices === totalDevices
        ? 'ok'
        : connectedDevices === 0
          ? 'crit'
          : 'warn';
  const devChipLabel =
    totalDevices === 0
      ? 'NO DEV'
      : connectedDevices === totalDevices
        ? 'ALL ONLINE'
        : connectedDevices === 0
          ? 'OFFLINE'
          : 'PARTIAL';
  const devCardCls =
    totalDevices > 0 && connectedDevices === 0
      ? 'crit'
      : totalDevices > 0 && connectedDevices < totalDevices
        ? 'warn'
        : '';

  const notePct = totalTags > 0 ? Math.round((annotatedCount / totalTags) * 100) : 0;

  kpiSlot.innerHTML = `
    <div class="kpi-card">
      <div class="kpi-label">
        <span>Total Tags</span>
        <span class="chip ${writableTags > 0 ? 'cyan' : ''}">${writableTags > 0 ? `${writableTags} RW` : 'READ ONLY'}</span>
      </div>
      <div class="kpi-value num">${totalTags}</div>
      <div class="kpi-meta num">${readableTags} R / ${writableTags} RW</div>
    </div>

    <div class="kpi-card ${qualCardCls}">
      <div class="kpi-label">
        <span>Good Quality Now</span>
        <span class="chip ${qualChipCls}">${escHtml(qualChipLabel)}</span>
      </div>
      <div class="kpi-value num">${goodQualityNow}</div>
      <div class="kpi-meta num">${staleCount} stale · ${badCount} bad · ${disconnectedCount} off</div>
    </div>

    <div class="kpi-card ${devCardCls}">
      <div class="kpi-label">
        <span>Connected Devices</span>
        <span class="chip ${devChipCls}">${escHtml(devChipLabel)}</span>
      </div>
      <div class="kpi-value num">${connectedDevices} / ${totalDevices}</div>
      <div class="kpi-meta num">${Math.max(0, totalDevices - connectedDevices)} disconnected / standby</div>
    </div>

    <div class="kpi-card">
      <div class="kpi-label">
        <span>Annotated Tags</span>
        <span class="chip ${annotatedCount > 0 ? 'vision' : ''}">${notePct}% NOTED</span>
      </div>
      <div class="kpi-value num">${annotatedCount}</div>
      <div class="kpi-meta">Tags with group / description notes</div>
    </div>`;
}

function syncSelectOptions(selectEl, options, selectedValue, placeholder, cacheKey, sigCache) {
  if (!selectEl) return;
  const normalized = options.map((opt) =>
    typeof opt === 'string'
      ? { value: opt, label: opt }
      : { value: String(opt.value ?? ''), label: String(opt.label ?? opt.value ?? '') }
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
  const facets = st.data?.facets || {};
  const q = st.query;

  const deviceOptions = (Array.isArray(facets.devices) ? facets.devices : []).map((d) =>
    typeof d === 'string'
      ? { value: d, label: d }
      : {
          value: d.id,
          label: `${d.name || d.id}${d.tagCount !== undefined ? ` (${d.tagCount})` : ''}`,
        }
  );
  const protocols = Array.isArray(facets.protocols) ? facets.protocols : [];
  const qualities =
    Array.isArray(facets.qualities) && facets.qualities.length
      ? facets.qualities
      : FALLBACK_QUALITIES;
  const accesses =
    Array.isArray(facets.accesses) && facets.accesses.length
      ? facets.accesses
      : FALLBACK_ACCESSES;
  const groups = Array.isArray(facets.groups) ? facets.groups : [];

  syncSelectOptions(
    pane.querySelector('[data-tl-filter-device]'),
    deviceOptions,
    q.deviceId,
    'All Devices',
    'devices',
    st.selectSigCache
  );
  syncSelectOptions(
    pane.querySelector('[data-tl-filter-protocol]'),
    protocols,
    q.protocol,
    'All Protocols',
    'protocols',
    st.selectSigCache
  );
  syncSelectOptions(
    pane.querySelector('[data-tl-filter-quality]'),
    qualities,
    q.quality,
    'All Qualities',
    'qualities',
    st.selectSigCache
  );
  syncSelectOptions(
    pane.querySelector('[data-tl-filter-access]'),
    accesses,
    q.access,
    'All Access',
    'accesses',
    st.selectSigCache
  );
  syncSelectOptions(
    pane.querySelector('[data-tl-filter-group]'),
    groups,
    q.groupLabel,
    'All Groups',
    'groups',
    st.selectSigCache
  );

  const limitSel = pane.querySelector('[data-tl-limit-sel]');
  if (limitSel && String(limitSel.value) !== String(q.limit)) {
    limitSel.value = String(q.limit);
  }

  const resetBtn = pane.querySelector('[data-tl-reset-filters]');
  if (resetBtn) {
    resetBtn.style.display = hasActiveFilters(q) ? 'inline-flex' : 'none';
  }
}

function patchLiveCellsInPlace(pane, items) {
  for (const item of items) {
    const key = CSS.escape(String(item.mappingId || item.tag || ''));
    const valCell = pane.querySelector(`[data-tl-val="${key}"]`);
    if (valCell) {
      valCell.textContent = formatLiveVal(item.value, item.unit);
    }
    const qCell = pane.querySelector(`[data-tl-qual="${key}"]`);
    if (qCell) {
      qCell.className = `chip ${qualityChipClass(item.quality)}`;
      qCell.textContent = String(item.quality || 'DISCONNECTED');
    }
    const tsCell = pane.querySelector(`[data-tl-ts="${key}"]`);
    if (tsCell) {
      tsCell.textContent = formatShortTime(item.timestampMs);
    }
  }
}

function renderTableAndPager(pane, st, { isBackgroundPoll = false } = {}) {
  const tableSlot = pane.querySelector('[data-tl-table-slot]');
  const pagerSlot = pane.querySelector('[data-tl-pager]');
  const countChip = pane.querySelector('[data-tl-panel-count]');
  if (!tableSlot || !pagerSlot) return;

  const items = Array.isArray(st.data?.items) ? st.data.items : [];
  const pg = st.data?.pagination || {};
  const page = Number(pg.page || st.query.page || 1);
  const limit = Number(pg.limit || st.query.limit || 50);
  const total = Number(pg.total || 0);
  const totalPages = Math.max(1, Number(pg.totalPages || 1));
  const hasPrev = Boolean(pg.hasPrev ?? page > 1);
  const hasNext = Boolean(pg.hasNext ?? page < totalPages);

  if (countChip) {
    countChip.textContent = `${total} ${total === 1 ? 'tag' : 'tags'}`;
  }

  // While user is actively editing a note, avoid clobbering the inline editor inputs during background polls
  if (isBackgroundPoll && st.editingNote) {
    patchLiveCellsInPlace(pane, items);
    return;
  }

  const viewer = isViewerRole(st);
  const sortCol = st.query.sort || 'tag';
  const sortDir = st.query.dir || 'asc';
  const arrow = (col) => (sortCol === col ? (sortDir === 'desc' ? ' ▼' : ' ▲') : '');

  if (st.loading && !st.loadedOnce) {
    tableSlot.innerHTML = `<div class="p4-live-empty">Loading live project tag directory…</div>`;
  } else {
    const rowsHtml = items.length
      ? items
          .map((item) => {
            const mappingId = String(item.mappingId || item.tag || '');
            const tagName = String(item.tag || '');
            const devClass = deviceStateChipClass(item.deviceState);
            const qClass = qualityChipClass(item.quality);
            const isEditing = st.editingNote && st.editingNote.tagName === tagName;
            const isSaving = isEditing && st.savingNote;

            const noteDisplayHtml = `
              <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:6px;">
                <div style="min-width:0;flex:1;">
                  ${item.groupLabel ? `<span class="chip vision" style="margin-bottom:2px;">${escHtml(item.groupLabel)}</span>` : ''}
                  <div style="font-size:10.5px;color:${item.description ? 'var(--text-secondary)' : 'var(--text-muted)'};overflow-wrap:anywhere;">
                    ${item.description ? escHtml(item.description) : '—'}
                  </div>
                </div>
                <button
                  type="button"
                  class="btn sm ${isEditing ? 'primary' : ''}"
                  data-tl-note-edit="${escHtml(tagName)}"
                  data-tl-note-group-init="${escHtml(item.groupLabel || '')}"
                  data-tl-note-desc-init="${escHtml(item.description || '')}"
                  title="${viewer ? 'Viewer role — Read Only' : 'Edit group & description note'}"
                  ${viewer ? 'disabled' : ''}
                >${isEditing ? 'Editing' : 'Edit'}</button>
              </div>`;

            const editorRowHtml = isEditing
              ? `
                <tr style="background:var(--bg-elevated);">
                  <td colspan="7" style="padding:8px;">
                    <form data-tl-note-form style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                      <span class="chip cyan">Edit Note · ${escHtml(tagName)}</span>
                      <input
                        type="text"
                        class="input"
                        data-tl-note-group
                        maxlength="80"
                        value="${escHtml(st.editingNote.groupLabel)}"
                        placeholder="Group label (e.g. Chiller Plant, Electrical)"
                        style="height:24px;font-size:11px;flex:1 1 150px;min-width:140px;"
                        ${viewer || isSaving ? 'disabled' : ''}
                      />
                      <input
                        type="text"
                        class="input"
                        data-tl-note-desc
                        maxlength="400"
                        value="${escHtml(st.editingNote.description)}"
                        placeholder="Engineering description or scaling note"
                        style="height:24px;font-size:11px;flex:2 1 240px;min-width:180px;"
                        ${viewer || isSaving ? 'disabled' : ''}
                      />
                      <button type="submit" class="btn sm ok" ${viewer || isSaving ? 'disabled' : ''}>
                        ${isSaving ? 'Saving…' : 'Save Note'}
                      </button>
                      <button type="button" class="btn sm" data-tl-note-cancel ${isSaving ? 'disabled' : ''}>Cancel</button>
                    </form>
                  </td>
                </tr>`
              : '';

            const errLine = item.error
              ? `<div style="font-size:9.5px;color:var(--alarm-crit);margin-top:2px;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escHtml(item.error)}">${escHtml(item.error)}</div>`
              : '';

            return `
              <tr data-tl-row="${escHtml(mappingId)}">
                <td style="white-space:nowrap;">
                  <div class="num" style="font-weight:700;color:var(--text-primary);">${escHtml(tagName)}</div>
                  ${item.unit ? `<div style="font-size:9.5px;color:var(--text-muted);">Unit: ${escHtml(item.unit)}</div>` : ''}
                </td>
                <td>
                  <div style="font-weight:600;color:var(--text-primary);">${escHtml(item.deviceName || item.deviceId || '—')}</div>
                  <div style="display:flex;align-items:center;gap:4px;margin-top:2px;font-size:10px;color:var(--text-muted);">
                    <span class="sdot ${devClass}"></span>
                    <span>${escHtml(item.protocol || '—')}</span>
                    ${item.deviceState ? `<span>· ${escHtml(item.deviceState)}</span>` : ''}
                  </div>
                </td>
                <td><code>${escHtml(item.addressDisplay || '—')}</code></td>
                <td>
                  <div class="num" style="font-size:10.5px;">${escHtml(item.dataType || '—')}</div>
                  <div style="margin-top:2px;">${buildAccessChipHtml(item.access, item.writeEnabled)}</div>
                </td>
                <td style="white-space:nowrap;">
                  <div class="num" data-tl-val="${escHtml(mappingId)}" style="font-weight:700;">
                    ${escHtml(formatLiveVal(item.value, item.unit))}
                  </div>
                  ${errLine}
                </td>
                <td>
                  <span class="chip ${qClass}" data-tl-qual="${escHtml(mappingId)}">${escHtml(item.quality || 'DISCONNECTED')}</span>
                  <div class="num" data-tl-ts="${escHtml(mappingId)}" style="font-size:9.5px;color:var(--text-muted);margin-top:2px;">
                    ${escHtml(formatShortTime(item.timestampMs))}
                  </div>
                </td>
                <td style="min-width:190px;">${noteDisplayHtml}</td>
              </tr>
              ${editorRowHtml}`;
          })
          .join('')
      : `
        <tr>
          <td colspan="7" style="text-align:center;padding:18px;color:var(--text-muted);">
            ${
              hasActiveFilters(st.query)
                ? 'No tags match the current search and filter criteria.'
                : 'No live tags configured in this project yet. Use "Communication & Tags →" to map device tags.'
            }
          </td>
        </tr>`;

    tableSlot.innerHTML = `
      <div class="table-wrap" style="overflow-x:auto;">
        <table class="data-table compact">
          <thead>
            <tr>
              <th data-tl-sort="tag" style="cursor:pointer;">Tag${arrow('tag')}</th>
              <th data-tl-sort="deviceName" style="cursor:pointer;">Device &amp; Protocol${arrow('deviceName')}</th>
              <th data-tl-sort="addressDisplay" style="cursor:pointer;">Address${arrow('addressDisplay')}</th>
              <th data-tl-sort="dataType" style="cursor:pointer;">Type &amp; Access${arrow('dataType')}</th>
              <th>Live Value</th>
              <th data-tl-sort="quality" style="cursor:pointer;">Quality${arrow('quality')}</th>
              <th data-tl-sort="groupLabel" style="cursor:pointer;">Group / Description Note${arrow('groupLabel')}</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>`;
  }

  const rangeText = formatRangeSummary(page, limit, total, items.length);
  pagerSlot.innerHTML = `
    <div class="num">Showing ${escHtml(rangeText)} tags</div>
    <div style="display:flex;align-items:center;gap:4px;flex-wrap:wrap;">
      <button type="button" class="btn sm" data-tl-page="1" ${!hasPrev ? 'disabled' : ''}>« First</button>
      <button type="button" class="btn sm" data-tl-page="${Math.max(1, page - 1)}" ${!hasPrev ? 'disabled' : ''}>‹ Prev</button>
      <span class="chip num">Page ${page} / ${totalPages}</span>
      <button type="button" class="btn sm" data-tl-page="${Math.min(totalPages, page + 1)}" ${!hasNext ? 'disabled' : ''}>Next ›</button>
      <button type="button" class="btn sm" data-tl-page="${totalPages}" ${!hasNext ? 'disabled' : ''}>Last »</button>
    </div>`;
}

async function loadTags(pane, st, { isBackgroundPoll = false } = {}) {
  if (!st.projectId) {
    st.data = null;
    st.loadedOnce = true;
    renderHeaderAndKpis(pane, st);
    return;
  }

  abortAndClear(st, 'pollController');
  const controller = new AbortController();
  st.pollController = controller;
  const { signal } = controller;

  if (!isBackgroundPoll) {
    st.loading = true;
    if (!st.loadedOnce) renderTableAndPager(pane, st);
  }

  try {
    const resp = await fetchTagList(
      {
        projectId: st.projectId,
        q: st.query.q,
        deviceId: st.query.deviceId,
        protocol: st.query.protocol,
        access: st.query.access,
        quality: st.query.quality,
        groupLabel: st.query.groupLabel,
        sort: st.query.sort,
        dir: st.query.dir,
        page: st.query.page,
        limit: st.query.limit,
      },
      { signal }
    );
    if (st.destroyed || signal.aborted) return;

    st.data = resp;
    st.loadedOnce = true;
    renderHeaderAndKpis(pane, st);
    syncToolbarControls(pane, st);
    renderTableAndPager(pane, st, { isBackgroundPoll });
  } catch (err) {
    if (isAbortError(err) || st.destroyed || signal.aborted) return;
    if (!isBackgroundPoll || !st.loadedOnce) {
      setFeedback(pane, st, 'err', err?.message || 'Failed to load live tag list.');
    }
  } finally {
    if (st.pollController === controller) {
      st.pollController = null;
    }
    if (!st.destroyed && !signal.aborted) {
      st.loading = false;
    }
  }
}

function schedulePolling(pane, st) {
  clearTimer(st, 'pollTimer', true);
  if (st.destroyed || !st.projectId || st.pollMs <= 0) return;

  st.pollTimer = setInterval(() => {
    if (st.destroyed || !pane.isConnected) return;
    void loadTags(pane, st, { isBackgroundPoll: true });
  }, st.pollMs);
}

async function handleSaveNote(pane, st) {
  if (!st.projectId || !st.editingNote || st.savingNote || isViewerRole(st)) return;

  const { tagName, groupLabel, description } = st.editingNote;
  abortAndClear(st, 'noteController');
  const controller = new AbortController();
  st.noteController = controller;
  const { signal } = controller;

  st.savingNote = true;
  renderTableAndPager(pane, st);

  let succeeded = false;
  try {
    await saveTagNote(
      {
        projectId: st.projectId,
        tagName,
        groupLabel: String(groupLabel ?? '').trim(),
        description: String(description ?? '').trim(),
      },
      { signal }
    );
    if (st.destroyed || signal.aborted) return;

    succeeded = true;
    st.editingNote = null;
    setFeedback(pane, st, 'ok', `Saved engineering note for "${tagName}".`, 4000);
  } catch (err) {
    if (isAbortError(err) || st.destroyed || signal.aborted) return;
    setFeedback(pane, st, 'err', err?.message || 'Failed to save tag note.');
  } finally {
    if (st.noteController === controller) {
      st.noteController = null;
    }
    if (!st.destroyed && !signal.aborted) {
      st.savingNote = false;
      if (!succeeded) {
        renderTableAndPager(pane, st);
      }
    }
  }

  if (succeeded && !st.destroyed && !signal.aborted) {
    await loadTags(pane, st, { isBackgroundPoll: false });
  }
}

function getExportParams(st) {
  return {
    projectId: st.projectId,
    q: st.query.q,
    deviceId: st.query.deviceId,
    protocol: st.query.protocol,
    access: st.query.access,
    quality: st.query.quality,
    groupLabel: st.query.groupLabel,
    sort: st.query.sort,
    dir: st.query.dir,
  };
}

function openCommView(st) {
  if (typeof st.ctx?.openCommView === 'function') {
    st.ctx.openCommView(st.projectId);
  } else if (typeof st.ctx?.navigate === 'function') {
    st.ctx.navigate('comm');
  } else if (typeof st.ctx?.setView === 'function') {
    st.ctx.setView('collectors');
  }
}

function wireEvents(pane, st) {
  const signal = st.uiEventsController.signal;

  pane.addEventListener(
    'click',
    (ev) => {
      if (st.destroyed) return;
      const target = ev.target instanceof Element ? ev.target : null;
      if (!target) return;

      if (target.closest('[data-tl-fb-close]')) {
        setFeedback(pane, st, 'ok', '');
        return;
      }

      if (target.closest('[data-tl-refresh]')) {
        void loadTags(pane, st, { isBackgroundPoll: false });
        return;
      }

      const pollBtn = target.closest('[data-tl-poll-ms]');
      if (pollBtn) {
        const ms = Number(pollBtn.dataset.tlPollMs || 0);
        st.pollMs = Number.isFinite(ms) ? ms : DEFAULT_POLL_MS;
        pane.querySelectorAll('[data-tl-poll-ms]').forEach((b) => {
          b.classList.toggle('active', Number(b.dataset.tlPollMs) === st.pollMs);
        });
        schedulePolling(pane, st);
        return;
      }

      if (target.closest('[data-tl-export-csv]')) {
        if (!st.projectId) return;
        triggerUrlDownload(buildTagListExportCsvUrl(getExportParams(st)));
        return;
      }

      if (target.closest('[data-tl-export-json]')) {
        if (!st.projectId) return;
        triggerUrlDownload(buildTagListExportJsonUrl(getExportParams(st)));
        return;
      }

      if (target.closest('[data-tl-open-comm]')) {
        openCommView(st);
        return;
      }

      if (target.closest('[data-tl-reset-filters]')) {
        st.query.q = '';
        st.query.deviceId = '';
        st.query.protocol = '';
        st.query.quality = '';
        st.query.access = '';
        st.query.groupLabel = '';
        st.query.page = 1;
        const searchEl = pane.querySelector('[data-tl-search]');
        if (searchEl) searchEl.value = '';
        syncToolbarControls(pane, st);
        void loadTags(pane, st, { isBackgroundPoll: false });
        return;
      }

      const sortTh = target.closest('[data-tl-sort]');
      if (sortTh) {
        const col = sortTh.dataset.tlSort;
        if (!col) return;
        if (st.query.sort === col) {
          st.query.dir = st.query.dir === 'asc' ? 'desc' : 'asc';
        } else {
          st.query.sort = col;
          st.query.dir = 'asc';
        }
        st.query.page = 1;
        void loadTags(pane, st, { isBackgroundPoll: false });
        return;
      }

      const pageBtn = target.closest('[data-tl-page]');
      if (pageBtn && !pageBtn.disabled) {
        const nextPage = Math.max(1, Number(pageBtn.dataset.tlPage || 1));
        if (nextPage !== st.query.page) {
          st.query.page = nextPage;
          st.editingNote = null;
          void loadTags(pane, st, { isBackgroundPoll: false });
        }
        return;
      }

      const editNoteBtn = target.closest('[data-tl-note-edit]');
      if (editNoteBtn) {
        if (isViewerRole(st)) return;
        const tagName = editNoteBtn.dataset.tlNoteEdit || '';
        if (!tagName) return;
        if (st.editingNote?.tagName === tagName) {
          st.editingNote = null;
        } else {
          st.editingNote = {
            tagName,
            groupLabel: editNoteBtn.dataset.tlNoteGroupInit || '',
            description: editNoteBtn.dataset.tlNoteDescInit || '',
          };
        }
        renderTableAndPager(pane, st);
        if (st.editingNote) {
          pane.querySelector('[data-tl-note-group]')?.focus();
        }
        return;
      }

      if (target.closest('[data-tl-note-cancel]')) {
        st.editingNote = null;
        renderTableAndPager(pane, st);
      }
    },
    { signal }
  );

  pane.addEventListener(
    'input',
    (ev) => {
      if (st.destroyed) return;
      const target = ev.target instanceof HTMLElement ? ev.target : null;
      if (!target) return;

      if (target.matches('[data-tl-search]')) {
        st.query.q = target.value;
        st.query.page = 1;
        clearTimer(st, 'searchDebounceTimer', false);
        st.searchDebounceTimer = setTimeout(() => {
          if (!st.destroyed) {
            void loadTags(pane, st, { isBackgroundPoll: false });
          }
        }, SEARCH_DEBOUNCE_MS);
        return;
      }

      if (target.matches('[data-tl-note-group]') && st.editingNote) {
        st.editingNote.groupLabel = target.value;
        return;
      }

      if (target.matches('[data-tl-note-desc]') && st.editingNote) {
        st.editingNote.description = target.value;
      }
    },
    { signal }
  );

  pane.addEventListener(
    'change',
    (ev) => {
      if (st.destroyed) return;
      const target = ev.target instanceof HTMLSelectElement ? ev.target : null;
      if (!target) return;

      if (target.matches('[data-tl-filter-device]')) {
        st.query.deviceId = target.value;
        st.query.page = 1;
      } else if (target.matches('[data-tl-filter-protocol]')) {
        st.query.protocol = target.value;
        st.query.page = 1;
      } else if (target.matches('[data-tl-filter-quality]')) {
        st.query.quality = target.value;
        st.query.page = 1;
      } else if (target.matches('[data-tl-filter-access]')) {
        st.query.access = target.value;
        st.query.page = 1;
      } else if (target.matches('[data-tl-filter-group]')) {
        st.query.groupLabel = target.value;
        st.query.page = 1;
      } else if (target.matches('[data-tl-limit-sel]')) {
        const parsed = Number(target.value);
        st.query.limit = [25, 50, 100].includes(parsed) ? parsed : 50;
        st.query.page = 1;
      } else {
        return;
      }

      st.editingNote = null;
      void loadTags(pane, st, { isBackgroundPoll: false });
    },
    { signal }
  );

  pane.addEventListener(
    'submit',
    (ev) => {
      if (st.destroyed) return;
      const form = ev.target instanceof HTMLFormElement ? ev.target : null;
      if (!form || !form.matches('[data-tl-note-form]')) return;
      ev.preventDefault();
      void handleSaveNote(pane, st);
    },
    { signal }
  );
}

export function unmountModule(pane) {
  if (!pane) return;
  const st = PANE_STATES.get(pane);
  if (!st) return;

  st.destroyed = true;
  abortAndClear(st, 'uiEventsController');
  abortAndClear(st, 'pollController');
  abortAndClear(st, 'noteController');
  clearTimer(st, 'pollTimer', true);
  clearTimer(st, 'searchDebounceTimer', false);
  clearTimer(st, 'feedbackTimer', false);

  PANE_STATES.delete(pane);
}

export async function renderModule(pane, ctx = {}) {
  if (!pane) return;
  unmountModule(pane);
  ensureP4LiveShellStyles(pane.ownerDocument || document);

  const resolved = resolveActiveProject(ctx);
  const projects = Array.isArray(ctx.projects) ? ctx.projects : [];
  const activeProjRecord = projects.find((p) => p.id === resolved.projectId) || null;
  const activeProjectName =
    activeProjRecord?.name || resolved.projectName || resolved.projectId || 'No Project Selected';

  const st = {
    ctx,
    projects,
    projectId: resolved.projectId,
    projectName: activeProjectName,
    role: resolved.role || 'operator',
    actor: resolved.actor || 'operator',
    destroyed: false,
    loading: false,
    loadedOnce: false,
    pollMs: DEFAULT_POLL_MS,
    data: null,
    query: {
      q: '',
      deviceId: '',
      protocol: '',
      quality: '',
      access: '',
      groupLabel: '',
      sort: 'tag',
      dir: 'asc',
      page: 1,
      limit: 50,
    },
    editingNote: null,
    savingNote: false,
    feedback: null,
    selectSigCache: new Map(),
    uiEventsController: new AbortController(),
    pollController: null,
    noteController: null,
    pollTimer: null,
    searchDebounceTimer: null,
    feedbackTimer: null,
  };
  PANE_STATES.set(pane, st);

  const isStandalone = ctx?.mode === 'standalone';
  const bannerHtml = buildProjectBannerHtml({
    sectionBadge: 'LIVE OPS · TAG LIST MANAGEMENT',
    projects: isStandalone ? [] : projects,
    activeProjectId: st.projectId,
    activeProjectName: st.projectName,
    extraHtml: buildPollingControlsHtml(st.pollMs),
  });

  pane.innerHTML = `
    ${bannerHtml}
    <div class="view-header">
      <div>
        <div class="view-title" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <span>Tag List Management · ${escHtml(st.projectName)}</span>
          <span data-tl-header-chips style="display:inline-flex;align-items:center;gap:5px;flex-wrap:wrap;"></span>
        </div>
        <div class="view-sub">
          Live project tag directory, quality diagnostics, engineering notes, and CSV/JSON export<span data-tl-synced></span>
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
        <button type="button" class="btn sm" data-tl-export-csv ${!st.projectId ? 'disabled' : ''}>⬇ Export CSV</button>
        <button type="button" class="btn sm" data-tl-export-json ${!st.projectId ? 'disabled' : ''}>⬇ Export JSON</button>
        <button type="button" class="btn sm primary" data-tl-open-comm ${!st.projectId ? 'disabled' : ''}>Communication &amp; Tags →</button>
      </div>
    </div>

    <div data-tl-feedback></div>

    ${
      !st.projectId
        ? `
          <div class="panel">
            <div class="panel-body">
              <div class="p4-live-empty">
                Select an active SCADA project from the top bar above to inspect real-time tag values, quality states, and engineering notes.
              </div>
            </div>
          </div>`
        : `
          <div class="grid-4" data-tl-kpis style="margin-bottom:10px;"></div>

          <div class="panel">
            <div class="panel-head" style="flex-wrap:wrap;gap:8px;">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <span class="pane-title">Engineering Tag Directory</span>
                <span class="chip num" data-tl-panel-count>0 tags</span>
              </div>
              <span style="font-size:10.5px;color:var(--text-muted);">
                ${isViewerRole(st) ? 'Viewer role — Read Only' : 'Click column headers to sort · Edit notes inline'}
              </span>
            </div>

            <div class="p4-live-toolbar">
              <input
                type="search"
                class="input"
                data-tl-search
                placeholder="Search tag, device, address, group, note…"
                aria-label="Search project tag list"
                style="height:24px;font-size:11px;flex:1 1 170px;min-width:140px;max-width:250px;"
              />
              <select class="tb-select" data-tl-filter-device aria-label="Filter by device" style="height:24px;font-size:11px;min-width:115px;max-width:175px;">
                <option value="">All Devices</option>
              </select>
              <select class="tb-select" data-tl-filter-protocol aria-label="Filter by protocol" style="height:24px;font-size:11px;min-width:105px;max-width:150px;">
                <option value="">All Protocols</option>
              </select>
              <select class="tb-select" data-tl-filter-quality aria-label="Filter by quality" style="height:24px;font-size:11px;min-width:100px;max-width:140px;">
                <option value="">All Qualities</option>
              </select>
              <select class="tb-select" data-tl-filter-access aria-label="Filter by access" style="height:24px;font-size:11px;min-width:95px;max-width:135px;">
                <option value="">All Access</option>
              </select>
              <select class="tb-select" data-tl-filter-group aria-label="Filter by group" style="height:24px;font-size:11px;min-width:100px;max-width:150px;">
                <option value="">All Groups</option>
              </select>
              <select class="tb-select" data-tl-limit-sel aria-label="Rows per page" style="height:24px;font-size:11px;width:82px;min-width:74px;">
                <option value="25">25 / pg</option>
                <option value="50" selected>50 / pg</option>
                <option value="100">100 / pg</option>
              </select>
              <button type="button" class="btn sm" data-tl-reset-filters style="display:none;">Reset</button>
            </div>

            <div class="panel-body" style="padding:0;">
              <div data-tl-table-slot></div>
            </div>

            <div class="p4-live-pager" data-tl-pager></div>
          </div>`
    }`;

  const projSelect = pane.querySelector('[data-p4-proj-select]');
  if (isStandalone) {
    if (projSelect) {
      projSelect.disabled = true;
    }
  } else {
    bindProjectSelector(pane, projects, (chosen) => {
      if (typeof ctx.selectLiveProject === 'function') {
        ctx.selectLiveProject(chosen);
      }
    });
  }

  wireEvents(pane, st);
  renderHeaderAndKpis(pane, st);

  if (st.projectId) {
    await loadTags(pane, st, { isBackgroundPoll: false });
    schedulePolling(pane, st);
  }
}
