// NGX-3 Builder UI Enhancements: Sample Library Loader, CSV Requirements Importer,
// Real-Data Replay Panel, Full Filterable/Sortable/Paginated Tag Explorer (up to 50k tags),
// Per-Device Overrides, Change Impact Preview, Publish/Rollback & Package Export/Import.

import { state, notify, showToast, logAudit } from './store.js';
import { escHtml, tr } from './utils.js';

let samplesCache = null;
let samplesFetched = false;
let replayCatalogCache = null;
let replayCatalogFetched = false;

export async function fetchSampleIndex(force = false) {
  if (!force && samplesFetched && Array.isArray(samplesCache)) return samplesCache;
  samplesFetched = true;
  try {
    const res = await fetch('/api/v1/samples', { credentials: 'same-origin' });
    if (res.ok) {
      const data = await res.json();
      samplesCache = Array.isArray(data.samples) ? data.samples : [];
      return samplesCache;
    }
  } catch { /* ignore */ }
  samplesCache = [];
  return samplesCache;
}

export async function fetchReplayCatalog(force = false) {
  if (!force && replayCatalogFetched && Array.isArray(replayCatalogCache)) return replayCatalogCache;
  replayCatalogFetched = true;
  try {
    const res = await fetch('/api/v1/replay/catalog', { credentials: 'same-origin' });
    if (res.ok) {
      const data = await res.json();
      replayCatalogCache = Array.isArray(data.slices) ? data.slices : [];
      return replayCatalogCache;
    }
  } catch { /* ignore */ }
  replayCatalogCache = [];
  return replayCatalogCache;
}

// ---------------------------------------------------------------------------
// 1. Entry Screen Add-Ons: Sample Library Loader + Deployment Mode + CSV Importer
// ---------------------------------------------------------------------------
export function renderEntryEnhancementsHtml(draft, isViewer) {
  const lang = state.lang || 'en';
  const samples = Array.isArray(samplesCache) ? samplesCache : [];
  const depMode = draft.deploymentMode === '2d-only' ? '2d-only' : '2d-3d';

  return `
    <div class="panel" id="builderSampleLibraryPanel">
      <div class="panel-head">
        <span class="pane-title">${escHtml(tr(lang, 'b.sampleLibTitle'))}</span>
        <span class="chip cyan">${samples.length > 0 ? `${samples.length} Samples` : 'NGX-3 Sample Library'}</span>
      </div>
      <div class="panel-body" style="display:flex;flex-direction:column;gap:8px;">
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <select class="tb-select" id="builderSampleSelect" aria-label="Select NGX-3 Sample Project" style="flex:1;min-width:220px;max-width:460px;">
            <option value="">${samples.length ? '— Select a Sample Project (20 Sectors) —' : 'Loading sample-library/index.json...'}</option>
            ${samples.map(s => `<option value="${escHtml(s.slug || s.id)}">${escHtml(s.title || s.name || s.slug)} · ${escHtml(s.dataClass || 'SIMULATED')}</option>`).join('')}
          </select>
          <button type="button" class="btn sm primary" id="builderLoadSampleBtn" ${isViewer ? 'disabled title="Viewer Read-Only"' : ''}>${escHtml(tr(lang, 'b.loadSample'))}</button>
          <div style="display:flex;align-items:center;gap:5px;margin-left:auto;">
            <label for="builderDeploymentMode" style="font-size:10.5px;color:var(--text-muted);font-weight:700;">${escHtml(tr(lang, 'b.deployMode'))}:</label>
            <select class="tb-select" id="builderDeploymentMode" aria-label="Deployment Mode" style="min-width:130px;">
              <option value="2d-3d" ${depMode === '2d-3d' ? 'selected' : ''}>2D + 3D Twin</option>
              <option value="2d-only" ${depMode === '2d-only' ? 'selected' : ''}>2D-Only Deployment</option>
            </select>
          </div>
        </div>

        <details style="border:1px solid var(--border-subtle);border-radius:2px;padding:6px 8px;background:var(--bg-0,var(--bg-input));">
          <summary style="cursor:pointer;font-size:11px;font-weight:700;color:var(--flow-cyan);">${escHtml(tr(lang, 'b.csvImportTitle'))}</summary>
          <div style="display:flex;flex-direction:column;gap:6px;margin-top:6px;">
            <textarea class="textarea" id="builderReqCsvInput" rows="3" placeholder="device_id,model,protocol,tags&#10;MTR-01,Schneider PM3200,Modbus TCP,24&#10;PLC-01,OmegaX-9900,CustomBus,16"></textarea>
            <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
              <button type="button" class="btn sm" id="builderReqCsvBtn" ${isViewer ? 'disabled' : ''}>${escHtml(tr(lang, 'b.csvValidateBtn'))}</button>
              <button type="button" class="btn sm primary" id="builderReqCsvCreateBtn" ${isViewer ? 'disabled' : ''}>Create Project From CSV</button>
              <span id="builderReqCsvFeedback" style="font-size:11px;color:var(--text-secondary);"></span>
            </div>
          </div>
        </details>
      </div>
    </div>
  `;
}

export function wireEntryEnhancements(pane, draft, ctx, rerender) {
  const isViewer = state.role === 'viewer';

  if (!replayCatalogFetched) {
    fetchReplayCatalog(false).catch(() => {});
  }
  if (!samplesFetched) {
    fetchSampleIndex(false).then((list) => {
      if (!pane.isConnected) return;
      const sel = pane.querySelector('#builderSampleSelect');
      if (sel && list.length > 0) {
        sel.innerHTML = `<option value="">— Select a Sample Project (${list.length}) —</option>` +
          list.map(s => `<option value="${escHtml(s.slug || s.id)}">${escHtml(s.title || s.name || s.slug)} · ${escHtml(s.dataClass || 'SIMULATED')}</option>`).join('');
      }
    }).catch(() => {});
  }

  pane.querySelector('#builderDeploymentMode')?.addEventListener('change', (ev) => {
    draft.deploymentMode = ev.target.value === '2d-only' ? '2d-only' : '2d-3d';
  });

  pane.querySelector('#builderLoadSampleBtn')?.addEventListener('click', async () => {
    if (isViewer) return;
    const slug = pane.querySelector('#builderSampleSelect')?.value;
    if (!slug) {
      showToast('Select a sample project from the dropdown first.');
      return;
    }
    try {
      const res = await fetch('/api/v1/samples/load', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        showToast(data.error || `Failed to load sample "${slug}" (HTTP ${res.status}).`);
        return;
      }
      if (Array.isArray(data.projects)) state.builderProjects = data.projects;
      state.activeProjectId = data.project?.id || data.activeProjectId;
      state.builderScreen = 'workspace';
      notify('all');
      if (typeof ctx?.selectClientProject === 'function') {
        ctx.selectClientProject(state.activeProjectId, 'workspace');
      } else {
        rerender();
      }
      showToast(`Loaded sample "${data.project?.name || slug}" (${data.project?.counts?.totalTags || 0} tags).`);
    } catch (err) {
      showToast(`Sample load error: ${err.message}`);
    }
  });

  pane.querySelector('#builderReqCsvBtn')?.addEventListener('click', async () => {
    if (isViewer) return;
    const csvText = pane.querySelector('#builderReqCsvInput')?.value || '';
    const fb = pane.querySelector('#builderReqCsvFeedback');
    if (!csvText.trim()) {
      if (fb) fb.textContent = 'Paste CSV rows first (header: device_id,model,protocol).';
      return;
    }
    try {
      const res = await fetch('/api/v1/builder/projects/import', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ format: 'csv', csvText }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        if (fb) fb.innerHTML = `<span style="color:var(--alarm-crit);">⛔ ${escHtml(data.error || 'CSV import failed')}</span>`;
        return;
      }
      const warnParts = [];
      if (data.missingCols?.length) warnParts.push(`Missing cols: ${data.missingCols.join(', ')}`);
      if (data.unknownModels?.length) warnParts.push(`Unknown OEM models flagged: ${data.unknownModels.join(', ')}`);
      if (fb) {
        fb.innerHTML = `<span style="color:${warnParts.length ? 'var(--status-warn)' : 'var(--status-ok)'};">` +
          `Parsed ${data.rowCount} CSV rows${warnParts.length ? ` · ⚠ ${escHtml(warnParts.join(' | '))}` : ' · All required columns & OEMs recognized'}` +
          `</span>`;
      }
      showToast(`CSV requirements validated (${data.rowCount} rows).`);
    } catch (err) {
      if (fb) fb.textContent = `CSV error: ${err.message}`;
    }
  });

  pane.querySelector('#builderReqCsvCreateBtn')?.addEventListener('click', async () => {
    if (isViewer) return;
    const csvText = pane.querySelector('#builderReqCsvInput')?.value || '';
    const fb = pane.querySelector('#builderReqCsvFeedback');
    if (!csvText.trim()) {
      if (fb) fb.textContent = 'Paste CSV rows first (header: device_id,model,protocol).';
      return;
    }
    try {
      const res = await fetch('/api/v1/builder/projects/import', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ format: 'csv', csvText }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        if (fb) fb.innerHTML = `<span style="color:var(--alarm-crit);">⛔ ${escHtml(data.error || 'CSV import failed')}</span>`;
        return;
      }
      const rows = Array.isArray(data.rows) ? data.rows : [];
      const protoSet = Array.from(new Set(rows.map(r => r.protocol).filter(Boolean)));
      const meters = rows.filter(r => /mtr|meter|pm3|dts|inc/i.test(`${r.device_id} ${r.model}`)).length || rows.length;
      const plcs = rows.filter(r => /plc|rtu|vfd|scada/i.test(`${r.device_id} ${r.model}`)).length;
      const projId = `prj_csv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const projName = (pane.querySelector('#builderProjName')?.value || '').trim() || `CSV Import (${rows[0]?.device_id || 'Multi-Device'})`;
      const payload = {
        id: projId,
        siteId: `site-${projId}`,
        name: projName,
        clientName: (pane.querySelector('#builderClientName')?.value || '').trim() || 'CSV Imported Client',
        location: (pane.querySelector('#builderLocation')?.value || '').trim() || 'Dhaka, Bangladesh',
        templateId: draft.templateId || 'ind-factory',
        deploymentMode: draft.deploymentMode === '2d-only' ? '2d-only' : '2d-3d',
        requirementsText: `CSV Imported Fleet (${rows.length} rows): ` + rows.map(r => `${r.device_id}:${r.model}[${r.protocol}]`).join(', '),
        structured: {
          meters,
          plcs,
          protocols: protoSet.join(', ') || 'Modbus TCP',
          targetTags: rows.reduce((s, r) => s + (Number(r.tags) || 8), 0),
        },
        workspaceState: {
          customTags: rows.map((r, i) => {
            const isKnown = Boolean(r.catalogMatched ?? r.isKnownOem);
            return {
              tagId: `CSV_${String(r.device_id || `DEV_${i + 1}`).replace(/[^A-Z0-9_-]/gi, '_').toUpperCase()}_VAL`,
              assetId: String(r.device_id || `CSV-DEV-${i + 1}`).toUpperCase(),
              displayName: `${r.model || 'Unknown OEM'} Primary`,
              unit: /meter|pm3|mtr/i.test(`${r.device_id} ${r.model}`) ? 'kW' : 'val',
              protocol: r.protocol || 'Modbus TCP',
              address: 40001 + i * 2,
              functionCode: 3,
              dataType: 'FLOAT32',
              wordOrder: 'BE',
              scaling: 1,
              offset: 0,
              mappingStatus: isKnown ? 'VERIFIED' : 'QUARANTINED',
              mappingBasis: isKnown ? 'PART1_SQLITE_MATCH' : 'CSV_UNKNOWN_OEM_QUARANTINED',
              catalogProfileId: r.catalogProfileId || null,
              mode: 'READ_ONLY',
            };
          }),
        },
      };
      const createRes = await fetch('/api/v1/builder/projects', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'x-ngx-role': state.role || 'publisher' },
        body: JSON.stringify({ project: payload, setActive: true }),
      });
      const created = await createRes.json();
      if (!createRes.ok || !created.ok) {
        if (fb) fb.innerHTML = `<span style="color:var(--alarm-crit);">⛔ ${escHtml(created.error || 'Project creation failed')}</span>`;
        return;
      }
      if (Array.isArray(created.projects)) state.builderProjects = created.projects;
      state.activeProjectId = created.project?.id || created.activeProjectId;
      state.builderScreen = 'workspace';
      notify('all');
      if (typeof ctx?.selectClientProject === 'function') ctx.selectClientProject(state.activeProjectId, 'workspace');
      else rerender();
      showToast(`Created project "${projName}" from ${rows.length} CSV rows (${data.unknownModels?.length || 0} unknown OEM quarantined).`);
    } catch (err) {
      if (fb) fb.textContent = `CSV create error: ${err.message}`;
    }
  });
}

// ---------------------------------------------------------------------------
// 2. Workspace Add-Ons: Tag Explorer, Replay Panel, Device Overrides, Publish/Package Bar
// ---------------------------------------------------------------------------
function ensureTagExplorerState(ws) {
  if (!ws.tagExplorer || typeof ws.tagExplorer !== 'object') {
    ws.tagExplorer = {
      site: '',
      assetId: '',
      search: '',
      unit: '',
      protocol: '',
      mappingStatus: '',
      quality: '',
      mode: '',
      dataClass: '',
      usedInHmi: 'all',
      sortBy: 'index',
      sortDir: 'asc',
      page: 1,
      pageSize: 25,
    };
  }
  if (typeof ws.tagExplorer.dataClass !== 'string') ws.tagExplorer.dataClass = '';
  return ws.tagExplorer;
}

export function renderTagExplorerPanelHtml(bp, ws) {
  const lang = state.lang || 'en';
  const cat = bp.synthesizedTagCatalog;
  const customTags = Array.isArray(ws.customTags) ? ws.customTags : [];
  const f = ensureTagExplorerState(ws);
  const res = typeof cat?.filterTags === 'function'
    ? cat.filterTags({ ...f, customTags })
    : { items: [...customTags, ...(cat?.previewHead || [])].slice(0, 25), totalMatched: (cat?.totalTags || 0) + customTags.length, page: 1, totalPages: 1, totalTags: (cat?.totalTags || 0) + customTags.length };

  const siteOpts = Array.isArray(bp.sites) && bp.sites.length > 0
    ? bp.sites.map(s => ({ id: s.id, label: s.name }))
    : [{ id: bp.siteId, label: bp.siteId }];
  const protoOpts = [...new Set([...(bp.fleetBreakdown || []).map(r => r.protocol), ...customTags.map(t => t.protocol)].filter(Boolean))];
  const allSampleTags = [...customTags, ...(cat?.previewHead || []), ...(cat?.previewTail || []), ...(cat?.previewRows || [])];
  const groupUnitFallback = (cat?.deviceRanges || []).flatMap(r => Array.isArray(r.metricSchemas) ? r.metricSchemas.map(m => m.unit) : []);
  const unitOpts = [...new Set([...allSampleTags.map(t => t.unit), ...groupUnitFallback].filter(Boolean))];

  const sortArrow = (col) => (f.sortBy === col ? (f.sortDir === 'asc' ? ' ▲' : ' ▼') : '');
  const ariaSort = (col) => (f.sortBy === col ? (f.sortDir === 'asc' ? 'ascending' : 'descending') : 'none');
  const bindings = ws.tagBindings && typeof ws.tagBindings === 'object' ? ws.tagBindings : {};

  const rowsHtml = res.items.length > 0
    ? res.items.map(t => {
        const isBound = Boolean(bindings[t.tagId]);
        const addrDisp = t.address != null ? `${t.address}${t.functionCode ? ` / FC${String(t.functionCode).padStart(2, '0')}` : ''}` : '—';
        return `
        <tr data-tag-row="${escHtml(t.tagId)}">
          <td class="num" style="font-size:10px;color:var(--text-muted);">#${t.index}</td>
          <td style="font-family:var(--font-mono);font-size:10.5px;color:var(--flow-cyan);">${escHtml(t.tagId)}</td>
          <td style="font-family:var(--font-mono);font-size:9.5px;color:var(--text-muted);" title="${escHtml(t.pointUid || '')}">${escHtml(t.pointUid || '—')}</td>
          <td style="font-family:var(--font-mono);font-size:10px;">${escHtml(t.siteId || bp.siteId)}</td>
          <td style="font-family:var(--font-mono);font-size:10.5px;font-weight:700;">${escHtml(t.assetId || t.deviceId)}</td>
          <td style="font-size:10.5px;">${escHtml(t.displayName || t.label)}</td>
          <td style="font-family:var(--font-mono);font-size:9.5px;color:var(--text-secondary);" title="${escHtml(t.mappingBasis || '')}">${escHtml(addrDisp)}</td>
          <td style="font-family:var(--font-mono);font-size:10px;">${escHtml(t.unit || '—')}</td>
          <td style="font-size:10px;">${escHtml(t.protocol || '—')}</td>
          <td><span class="chip ${t.mappingStatus === 'VERIFIED' ? 'ok' : (t.mappingStatus === 'SYNTHETIC' ? 'cyan' : 'warn')}" style="height:17px;font-size:8.5px;" title="${escHtml(t.mappingBasis || '')}">${escHtml(t.mappingStatus || 'SYNTHETIC')}</span></td>
          <td><span class="chip ${t.quality === 'GOOD' ? 'ok' : 'warn'}" style="height:17px;font-size:8.5px;">${escHtml(t.quality || 'GOOD')}</span></td>
          <td><span class="chip ${t.dataClass === 'PUBLIC FIELD REPLAY' ? 'ok' : (t.dataClass === 'AGGREGATE DATA' ? 'cyan' : '')}" style="height:17px;font-size:8.5px;">${escHtml(t.dataClass || 'SIMULATED')}</span></td>
          <td><span class="chip ${t.mode === 'SUPERVISED_SIM_WRITE' ? 'warn' : 'cyan'}" style="height:17px;font-size:8.5px;">${escHtml(t.mode || 'READ_ONLY')}</span></td>
          <td><span class="chip ${t.usedInHmi || isBound ? 'ok' : ''}" style="height:17px;font-size:8.5px;">${t.usedInHmi || isBound ? 'HMI' : 'UNUSED'}</span></td>
          <td><button type="button" class="btn sm ${isBound ? 'ok' : ''}" data-bind-tag="${escHtml(t.assetId || t.deviceId)}" data-tag-id="${escHtml(t.tagId)}" data-point-uid="${escHtml(t.pointUid || '')}" style="height:20px;font-size:9.5px;padding:0 5px;">${isBound ? '✓ Bound' : 'Bind 2D/3D'}</button></td>
        </tr>`;
      }).join('')
    : `<tr><td colspan="15" style="text-align:center;padding:16px;color:var(--status-warn);">No tags match the active filters (${res.totalTags.toLocaleString()} total tags in project). Click <strong>Reset Filters</strong> to clear.</td></tr>`;

  return `
    <div class="panel" id="builderTagExplorer" style="grid-column: 1 / -1;">
      <div class="panel-head">
        <span class="pane-title">${escHtml(tr(lang, 'b.tagExplorerTitle'))}</span>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
          <span class="chip ok" id="builderTagCountBadge">Showing ${res.items.length} of ${res.totalMatched.toLocaleString()} matched (${res.totalTags.toLocaleString()} total)</span>
          <button type="button" class="btn sm" id="tagExportCsvBtn">Export Filtered CSV</button>
          <button type="button" class="btn sm" id="tagExportJsonBtn">Export Filtered JSON</button>
        </div>
      </div>
      <div class="panel-body" style="display:flex;flex-direction:column;gap:8px;">
        <div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;">
          <input class="input" id="builderTagSearch" aria-label="Filter synthesized tags" type="search" value="${escHtml(f.search)}" style="width:170px;min-width:130px;" placeholder="Search tag / asset / UID...">
          <select class="tb-select" id="tagFilterSite" aria-label="Filter by Site" style="min-width:110px;">
            <option value="">Site: All</option>
            ${siteOpts.map(s => `<option value="${escHtml(s.id)}" ${f.site === s.id ? 'selected' : ''}>${escHtml(s.label)}</option>`).join('')}
          </select>
          <input class="input" id="tagFilterAsset" aria-label="Filter by Asset" type="text" value="${escHtml(f.assetId)}" style="width:105px;" placeholder="Asset ID...">
          <select class="tb-select" id="tagFilterUnit" aria-label="Filter by Unit" style="min-width:84px;">
            <option value="">Unit: All</option>
            ${unitOpts.map(u => `<option value="${escHtml(u)}" ${f.unit === u ? 'selected' : ''}>${escHtml(u)}</option>`).join('')}
          </select>
          <select class="tb-select" id="tagFilterProto" aria-label="Filter by Protocol" style="min-width:110px;">
            <option value="">Proto: All</option>
            ${protoOpts.map(p => `<option value="${escHtml(p)}" ${f.protocol === p ? 'selected' : ''}>${escHtml(p)}</option>`).join('')}
          </select>
          <select class="tb-select" id="tagFilterMapping" aria-label="Filter by Mapping" style="min-width:108px;">
            <option value="">Map: All</option>
            ${['VERIFIED', 'SYNTHETIC', 'UNVERIFIED', 'QUARANTINED'].map(m => `<option value="${m}" ${f.mappingStatus === m ? 'selected' : ''}>${m}</option>`).join('')}
          </select>
          <select class="tb-select" id="tagFilterQuality" aria-label="Filter by Quality" style="min-width:96px;">
            <option value="">Qual: All</option>
            ${['GOOD', 'STALE', 'BAD', 'GAP_FILLED'].map(q => `<option value="${q}" ${f.quality === q ? 'selected' : ''}>${q}</option>`).join('')}
          </select>
          <select class="tb-select" id="tagFilterDataClass" aria-label="Filter by Data Class" style="min-width:118px;">
            <option value="">Class: All</option>
            ${['PUBLIC FIELD REPLAY', 'AGGREGATE DATA', 'SIMULATED', 'LAB DATA', 'NGX BENCH'].map(dc => `<option value="${dc}" ${f.dataClass === dc ? 'selected' : ''}>${dc}</option>`).join('')}
          </select>
          <select class="tb-select" id="tagFilterMode" aria-label="Filter by Mode" style="min-width:110px;">
            <option value="">Mode: All</option>
            <option value="READ_ONLY" ${f.mode === 'READ_ONLY' ? 'selected' : ''}>READ_ONLY</option>
            <option value="SUPERVISED_SIM_WRITE" ${f.mode === 'SUPERVISED_SIM_WRITE' ? 'selected' : ''}>SIM_WRITE</option>
          </select>
          <select class="tb-select" id="tagFilterUsed" aria-label="Filter by HMI Usage" style="min-width:95px;">
            <option value="all" ${f.usedInHmi === 'all' ? 'selected' : ''}>HMI: All</option>
            <option value="used" ${f.usedInHmi === 'used' ? 'selected' : ''}>HMI Used</option>
            <option value="unused" ${f.usedInHmi === 'unused' ? 'selected' : ''}>Unused</option>
          </select>
          <button type="button" class="btn sm" id="tagResetBtn">Reset Filters</button>
        </div>

        <div class="table-wrap" style="max-height:360px;overflow-y:auto;">
          <table class="data-table compact">
            <thead>
              <tr>
                <th id="tagSort-index" data-tag-sort="index" tabindex="0" role="button" aria-sort="${ariaSort('index')}" style="cursor:pointer;">#${sortArrow('index')}</th>
                <th id="tagSort-tagId" data-tag-sort="tagId" tabindex="0" role="button" aria-sort="${ariaSort('tagId')}" style="cursor:pointer;">Tag ID${sortArrow('tagId')}</th>
                <th id="tagSort-pointUid" data-tag-sort="pointUid" tabindex="0" role="button" aria-sort="${ariaSort('pointUid')}" style="cursor:pointer;">Point UID${sortArrow('pointUid')}</th>
                <th id="tagSort-siteId" data-tag-sort="siteId" tabindex="0" role="button" aria-sort="${ariaSort('siteId')}" style="cursor:pointer;">Site${sortArrow('siteId')}</th>
                <th id="tagSort-assetId" data-tag-sort="assetId" tabindex="0" role="button" aria-sort="${ariaSort('assetId')}" style="cursor:pointer;">Asset${sortArrow('assetId')}</th>
                <th id="tagSort-displayName" data-tag-sort="displayName" tabindex="0" role="button" aria-sort="${ariaSort('displayName')}" style="cursor:pointer;">Display Name${sortArrow('displayName')}</th>
                <th id="tagSort-address" data-tag-sort="address" tabindex="0" role="button" aria-sort="${ariaSort('address')}" style="cursor:pointer;">Addr / FC${sortArrow('address')}</th>
                <th id="tagSort-unit" data-tag-sort="unit" tabindex="0" role="button" aria-sort="${ariaSort('unit')}" style="cursor:pointer;">Unit${sortArrow('unit')}</th>
                <th id="tagSort-protocol" data-tag-sort="protocol" tabindex="0" role="button" aria-sort="${ariaSort('protocol')}" style="cursor:pointer;">Protocol${sortArrow('protocol')}</th>
                <th id="tagSort-mappingStatus" data-tag-sort="mappingStatus" tabindex="0" role="button" aria-sort="${ariaSort('mappingStatus')}" style="cursor:pointer;">Mapping${sortArrow('mappingStatus')}</th>
                <th id="tagSort-quality" data-tag-sort="quality" tabindex="0" role="button" aria-sort="${ariaSort('quality')}" style="cursor:pointer;">Quality${sortArrow('quality')}</th>
                <th id="tagSort-dataClass" data-tag-sort="dataClass" tabindex="0" role="button" aria-sort="${ariaSort('dataClass')}" style="cursor:pointer;">Data Class${sortArrow('dataClass')}</th>
                <th id="tagSort-mode" data-tag-sort="mode" tabindex="0" role="button" aria-sort="${ariaSort('mode')}" style="cursor:pointer;">Mode${sortArrow('mode')}</th>
                <th id="tagSort-usedInHmi" data-tag-sort="usedInHmi" tabindex="0" role="button" aria-sort="${ariaSort('usedInHmi')}" style="cursor:pointer;">HMI${sortArrow('usedInHmi')}</th>
                <th>2D/3D</th>
              </tr>
            </thead>
            <tbody id="builderTagTableBody">${rowsHtml}</tbody>
          </table>
        </div>

        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;font-size:11px;">
          <div style="display:flex;gap:6px;align-items:center;">
            <label for="tagPageSize" style="color:var(--text-muted);">Rows/page:</label>
            <select class="tb-select" id="tagPageSize" style="min-width:64px;">
              ${[15, 25, 50, 100].map(n => `<option value="${n}" ${Number(f.pageSize) === n ? 'selected' : ''}>${n}</option>`).join('')}
            </select>
          </div>
          <div style="display:flex;gap:6px;align-items:center;">
            <button type="button" class="btn sm" id="tagPrevBtn" ${res.page <= 1 ? 'disabled' : ''}>← Prev</button>
            <span class="num" id="tagPageInfo">Page ${res.page} / ${res.totalPages}</span>
            <button type="button" class="btn sm" id="tagNextBtn" ${res.page >= res.totalPages ? 'disabled' : ''}>Next →</button>
          </div>
        </div>
      </div>
    </div>
  `;
}

export function renderWorkspaceGovernanceAndReplayHtml(proj, bp, ws, isViewer) {
  const lang = state.lang || 'en';
  const slices = Array.isArray(replayCatalogCache) ? replayCatalogCache : [];
  const replay = ws.replay || null;
  const overrides = ws.deviceOverrides && typeof ws.deviceOverrides === 'object' ? ws.deviceOverrides : {};
  const assetsList = Object.entries(bp.siteBlueprint?.assets || {});
  const rev = proj.rev || 'rev-001';
  const lastPub = proj.lastPublishedRev || rev;
  const revs = Array.isArray(proj.publishedRevisions) ? proj.publishedRevisions : [];

  return `
    <!-- Publish, Impact Preview, Rollback & Package Bar -->
    <div class="panel" id="builderLifecyclePanel">
      <div class="panel-head">
        <span class="pane-title">${escHtml(tr(lang, 'b.lifecycleTitle'))}</span>
        <div style="display:flex;gap:5px;align-items:center;flex-wrap:wrap;">
          <span class="chip cyan num">Active Rev: ${escHtml(rev)}</span>
          <span class="chip ok num">Last Published: ${escHtml(lastPub)} (${revs.length} saved)</span>
        </div>
      </div>
      <div class="panel-body" style="display:flex;flex-direction:column;gap:8px;">
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
          <button type="button" class="btn sm" id="builderImpactBtn" ${isViewer ? 'disabled' : ''}>${escHtml(tr(lang, 'b.impactBtn'))}</button>
          <button type="button" class="btn sm primary" id="builderPublishBtn" ${isViewer || state.role === 'operator' ? 'disabled' : ''}>${escHtml(tr(lang, 'b.publishBtn'))}</button>
          <button type="button" class="btn sm warn" id="builderRollbackBtn" ${isViewer || state.role === 'operator' ? 'disabled' : ''}>${escHtml(tr(lang, 'b.rollbackBtn'))}</button>
          <button type="button" class="btn sm ok" id="builderPkgExportBtn">${escHtml(tr(lang, 'b.pkgExportBtn'))}</button>
          <button type="button" class="btn sm" id="builderPkgImportBtn" ${isViewer ? 'disabled' : ''}>${escHtml(tr(lang, 'b.pkgImportBtn'))}</button>
          <input type="file" id="builderPkgImportInput" accept=".json" style="display:none;" />
        </div>
        <div id="builderImpactResult" style="display:none;padding:7px 9px;border:1px solid var(--flow-cyan-border);background:var(--flow-cyan-bg);border-radius:2px;font-size:11px;"></div>
      </div>
    </div>

    <!-- Real-Data Replay Panel -->
    <div class="panel" id="builderReplayPanel">
      <div class="panel-head">
        <span class="pane-title">${escHtml(tr(lang, 'b.replayTitle'))}</span>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
          <span class="chip ${replay ? 'ok' : 'warn'}">${replay ? `ATTACHED: ${escHtml(replay.sliceId)} · ${escHtml(replay.dataClass || 'PUBLIC FIELD REPLAY')}` : 'NO REPLAY ATTACHED (SIMULATED)'}</span>
        </div>
      </div>
      <div class="panel-body" style="display:flex;flex-direction:column;gap:8px;">
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
          <select class="tb-select" id="builderReplaySliceSelect" aria-label="Select Real-Data Replay Slice" style="flex:1;min-width:210px;max-width:440px;">
            <option value="">${slices.length ? '— Select Real-Data Replay Slice —' : 'Loading real-data/REAL-DATA-REGISTER.json...'}</option>
            ${slices.map(s => {
              const sid = s.sliceId || s.id;
              return `<option value="${escHtml(sid)}" ${(replay?.sliceId || proj.replaySliceId) === sid ? 'selected' : ''}>${escHtml(sid)} · ${escHtml(s.dataClass || s.publisher || 'Public Slice')}</option>`;
            }).join('')}
          </select>
          <button type="button" class="btn sm primary" id="builderReplayRunBtn" ${isViewer ? 'disabled' : ''}>${escHtml(tr(lang, 'b.replayBtn'))}</button>
        </div>
        ${replay ? `
          <div class="kv-table" style="font-size:10.5px;">
            <div class="kv-item"><span class="k">Publisher / Licence</span><span class="v">${escHtml(replay.sourcePublisher || '—')} · ${escHtml(replay.licence || '—')}</span></div>
            <div class="kv-item"><span class="k">Raw SHA-256</span><span class="v num" style="font-size:9.5px;word-break:break-all;">${escHtml(replay.rawSha256 || '—')}</span></div>
            <div class="kv-item"><span class="k">Expected Totals</span><span class="v num">count=${replay.totals?.count ?? 0} · valid=${replay.totals?.validCount ?? 0} · gaps=${replay.totals?.gapCount ?? 0} · sum=${replay.totals?.sum ?? 0} ${escHtml(replay.totals?.unit || '')} · avg=${replay.totals?.avg ?? 0}</span></div>
            <div class="kv-item"><span class="k">Idempotency</span><span class="v num">replays=${replay.replayCount || 1} · duplicateIgnored=${replay.duplicateReplayIgnored ? 'true' : 'false'}</span></div>
          </div>
          ${Array.isArray(replay.sampleRows) && replay.sampleRows.length > 0 ? `
            <div class="table-wrap" style="max-height:160px;overflow-y:auto;">
              <table class="data-table compact" style="font-size:10px;">
                <thead><tr><th>#</th><th>Timestamp</th><th>Raw / Normalized Value</th><th>Quality</th></tr></thead>
                <tbody>
                  ${replay.sampleRows.slice(0, 8).map((r, idx) => `
                    <tr>
                      <td class="num">${idx + 1}</td>
                      <td class="num">${escHtml(r.ts || r.timestamp || r.time || '—')}</td>
                      <td class="num">${escHtml(String(r.value ?? r.val ?? r.kw ?? r.mw ?? '—'))} ${escHtml(replay.totals?.unit || '')}</td>
                      <td><span class="chip ${r.gap ? 'warn' : 'ok'}" style="height:16px;font-size:8.5px;">${escHtml(r.quality || (r.gap ? 'GAP' : 'GOOD'))}</span></td>
                    </tr>`).join('')}
                </tbody>
              </table>
            </div>` : ''}
        ` : `<div style="font-size:11px;color:var(--text-muted);">Attach a read-only public dataset slice to reconcile raw-to-normalized totals in CSV, JSON, XLSX (3rd sheet) and Bangla PDF reports.</div>`}
      </div>
    </div>

    <!-- Per-Device Template Reuse & Override Controls -->
    <div class="panel" id="builderDeviceOverridesPanel">
      <div class="panel-head">
        <span class="pane-title">Per-Device Template Reuse &amp; Overrides</span>
        <span class="chip cyan">${Object.keys(overrides).length} Override(s) Saved</span>
      </div>
      <div class="panel-body">
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
          <select class="tb-select" id="devOvrAssetSel" aria-label="Select Device for Override" style="min-width:140px;">
            ${Array.from(new Map([
              ...assetsList.map(([id, a]) => [id, `${id} · ${a.model || a.name}`]),
              ...((Array.isArray(ws.customTags) ? ws.customTags : []).map(t => [t.assetId, `${t.assetId} · Custom Tag Device`])),
            ])).map(([id, lbl]) => `<option value="${escHtml(id)}">${escHtml(lbl)}</option>`).join('')}
          </select>
          <select class="tb-select" id="devOvrProto" aria-label="Device Protocol Override" style="min-width:120px;">
            <option value="">Proto: Default</option>
            <option value="Modbus TCP">Modbus TCP</option>
            <option value="Modbus RTU">Modbus RTU</option>
            <option value="OPC UA">OPC UA</option>
            <option value="SunSpec">SunSpec</option>
            <option value="IEC 60870-5-104">IEC 104</option>
            <option value="BACnet/IP">BACnet/IP</option>
          </select>
          <input class="input num" id="devOvrHost" aria-label="Device Host or COM" type="text" placeholder="127.0.0.1" style="width:110px;">
          <input class="input num" id="devOvrPort" aria-label="Device TCP Port" type="number" min="1" max="65535" placeholder="port (502)" style="width:92px;">
          <input class="input num" id="devOvrPollMs" aria-label="Device Poll Interval ms" type="number" min="250" max="60000" placeholder="pollMs (e.g. 1000)" style="width:120px;">
          <input class="input num" id="devOvrUnitId" aria-label="Device Modbus Unit ID" type="number" min="1" max="247" placeholder="unitId (1-247)" style="width:105px;">
          <input class="input" id="devOvrAlias" aria-label="Device Alias Override" type="text" placeholder="Alias (e.g. Incomer-A)" style="width:145px;">
          <button type="button" class="btn sm primary" id="devOvrSaveBtn" ${isViewer ? 'disabled' : ''}>Save Device Override</button>
          <button type="button" class="btn sm" id="devOvrClearBtn" ${isViewer ? 'disabled' : ''}>Clear Override</button>
        </div>
        ${Object.keys(overrides).length > 0 ? `
          <div style="margin-top:6px;display:flex;gap:5px;flex-wrap:wrap;font-size:10px;font-family:var(--font-mono);">
            ${Object.entries(overrides).map(([aid, ov]) => `<span class="chip cyan">${escHtml(aid)}: ${ov.protocol ? `${escHtml(ov.protocol)} ` : ''}${ov.host ? `${escHtml(ov.host)}:${ov.port || 502} ` : ''}poll=${escHtml(String(ov.pollMs))}ms unit=${escHtml(String(ov.unitId))}${ov.alias ? ` alias=${escHtml(ov.alias)}` : ''}</span>`).join('')}
          </div>` : ''}
      </div>
    </div>
  `;
}

export function wireWorkspaceEnhancements(pane, proj, bp, ws, ctx, rerender, saveWorkspaceFn) {
  const isViewer = state.role === 'viewer';
  const f = ensureTagExplorerState(ws);

  const updateTagExplorer = () => {
    const host = pane.querySelector('#builderTagExplorer');
    if (!host) return;
    const active = document.activeElement;
    const activeId = active && host.contains(active) ? active.id : null;
    const selStart = active && typeof active.selectionStart === 'number' ? active.selectionStart : null;
    const selEnd = active && typeof active.selectionEnd === 'number' ? active.selectionEnd : null;
    const tmp = document.createElement('div');
    tmp.innerHTML = renderTagExplorerPanelHtml(bp, ws);
    const nextEl = tmp.firstElementChild;
    if (nextEl) {
      host.replaceWith(nextEl);
      wireTagExplorerControls();
      if (activeId) {
        const refocused = pane.querySelector(`#${CSS.escape(activeId)}`);
        if (refocused) {
          refocused.focus({ preventScroll: true });
          if (selStart !== null && typeof refocused.setSelectionRange === 'function') {
            try { refocused.setSelectionRange(selStart, selEnd ?? selStart); } catch { /* ignore */ }
          }
        }
      }
    }
  };

  const wireTagExplorerControls = () => {
    const bindVal = (sel, key, resetPage = true) => {
      const el = pane.querySelector(sel);
      if (!el) return;
      const evt = el.tagName === 'INPUT' ? 'input' : 'change';
      el.addEventListener(evt, () => {
        f[key] = el.value;
        if (resetPage) f.page = 1;
        updateTagExplorer();
      });
    };
    bindVal('#builderTagSearch', 'search');
    bindVal('#tagFilterSite', 'site');
    bindVal('#tagFilterAsset', 'assetId');
    bindVal('#tagFilterUnit', 'unit');
    bindVal('#tagFilterProto', 'protocol');
    bindVal('#tagFilterMapping', 'mappingStatus');
    bindVal('#tagFilterQuality', 'quality');
    bindVal('#tagFilterDataClass', 'dataClass');
    bindVal('#tagFilterMode', 'mode');
    bindVal('#tagFilterUsed', 'usedInHmi');
    bindVal('#tagPageSize', 'pageSize');

    pane.querySelector('#tagResetBtn')?.addEventListener('click', () => {
      Object.assign(f, { site: '', assetId: '', search: '', unit: '', protocol: '', mappingStatus: '', quality: '', dataClass: '', mode: '', usedInHmi: 'all', sortBy: 'index', sortDir: 'asc', page: 1 });
      updateTagExplorer();
    });
    pane.querySelector('#tagPrevBtn')?.addEventListener('click', () => {
      f.page = Math.max(1, (f.page || 1) - 1);
      updateTagExplorer();
    });
    pane.querySelector('#tagNextBtn')?.addEventListener('click', () => {
      f.page = (f.page || 1) + 1;
      updateTagExplorer();
    });
    pane.querySelectorAll('[data-tag-sort]').forEach(th => {
      const toggleSort = () => {
        const col = th.dataset.tagSort;
        if (f.sortBy === col) f.sortDir = f.sortDir === 'asc' ? 'desc' : 'asc';
        else { f.sortBy = col; f.sortDir = 'asc'; }
        updateTagExplorer();
      };
      th.addEventListener('click', toggleSort);
      th.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); toggleSort(); }
      });
    });
    pane.querySelectorAll('[data-bind-tag]').forEach(btn => {
      btn.addEventListener('click', () => {
        const assetId = btn.dataset.bindTag;
        const tagId = btn.dataset.tagId;
        const pointUid = btn.dataset.pointUid || '';
        state.selectedAsset = assetId;
        if (!ws.tagBindings || typeof ws.tagBindings !== 'object') ws.tagBindings = {};
        ws.tagBindings[tagId] = {
          tagId,
          pointUid,
          assetId,
          boundAt: new Date().toISOString(),
          mode: '2D_3D_BOUND',
        };
        const svgNode = pane.querySelector(`#sld-box-${CSS.escape(assetId)}`)
          || pane.querySelector(`.builder-svg-node[data-select-asset="${CSS.escape(assetId)}"]`);
        if (svgNode) {
          svgNode.setAttribute('stroke', 'var(--flow-cyan)');
          svgNode.setAttribute('stroke-width', '2.6');
        }
        btn.textContent = '✓ Bound';
        btn.classList.add('ok');
        if (typeof saveWorkspaceFn === 'function') saveWorkspaceFn();
        logAudit('TAG_BIND_2D_3D', tagId, `Bound to ${assetId}`);
        notify('selection');
        showToast(`Bound ${tagId} → 2D SVG (${assetId}) & 3D mesh-${assetId}`);
      });
    });
    const csvSafeCell = (v) => {
      const s = String(v ?? '');
      const safe = (/^[=+\-@\t\r]/.test(s) && !/^[+-]?\d+(\.\d+)?$/.test(s)) ? `'${s}` : s;
      return `"${safe.replace(/"/g, '""')}"`;
    };
    const exportFiltered = (asJson) => {
      const cat = bp.synthesizedTagCatalog;
      const customTags = Array.isArray(ws.customTags) ? ws.customTags : [];
      const allRes = typeof cat?.filterTags === 'function' ? cat.filterTags({ ...f, customTags, exportAll: true, page: 1, pageSize: 50000 }) : { items: customTags, totalMatched: customTags.length };
      const projDataClass = ws.replay?.dataClass || proj.dataClass || bp.dataClass || 'SIMULATED';
      let blob;
      let filename;
      if (asJson) {
        blob = new Blob([JSON.stringify({ projectId: proj.id, dataClass: projDataClass, totalMatched: allRes.totalMatched, items: allRes.items }, null, 2)], { type: 'application/json' });
        filename = `ngx3-tags-${proj.id}.json`;
      } else {
        const hdr = 'index,tagId,pointUid,siteId,assetId,displayName,unit,protocol,mappingStatus,quality,mode,usedInHmi,dataClass,address,functionCode,dataType,scaling,mappingBasis';
        const rows = allRes.items.map(t => [t.index, t.tagId, t.pointUid, t.siteId, t.assetId, t.displayName, t.unit, t.protocol, t.mappingStatus, t.quality, t.mode, t.usedInHmi, t.dataClass || projDataClass, t.address ?? '', t.functionCode ?? '', t.dataType ?? '', t.scaling ?? 1, t.mappingBasis ?? ''].map(csvSafeCell).join(','));
        blob = new Blob(['\uFEFF' + [hdr, ...rows].join('\r\n')], { type: 'text/csv;charset=utf-8' });
        filename = `ngx3-tags-${proj.id}.csv`;
      }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    };
    pane.querySelector('#tagExportCsvBtn')?.addEventListener('click', () => exportFiltered(false));
    pane.querySelector('#tagExportJsonBtn')?.addEventListener('click', () => exportFiltered(true));
  };

  wireTagExplorerControls();

  // Mixed Multi-Site Filter wiring
  pane.querySelector('#builderSiteFilterSelect')?.addEventListener('change', (ev) => {
    const val = ev.target.value;
    ws.activeSiteFilter = val;
    f.site = val;
    f.page = 1;
    updateTagExplorer();
    // Update export links with optional &siteFilter=
    pane.querySelectorAll('a[data-builder-export], a[data-export-fmt]').forEach(a => {
      const rawHref = a.dataset.baseHref || a.getAttribute('href') || '';
      if (!a.dataset.baseHref) a.dataset.baseHref = rawHref;
      try {
        const u = new URL(a.dataset.baseHref, 'http://127.0.0.1');
        if (val) u.searchParams.set('siteFilter', val);
        else u.searchParams.delete('siteFilter');
        a.setAttribute('href', `${u.pathname}${u.search}`);
      } catch {
        a.setAttribute('href', val ? `${a.dataset.baseHref}&siteFilter=${encodeURIComponent(val)}` : a.dataset.baseHref);
      }
    });
    if (typeof saveWorkspaceFn === 'function') saveWorkspaceFn();
  });

  // Hydrate Replay Catalog dropdown once
  if (!replayCatalogFetched) {
    fetchReplayCatalog(false).then((list) => {
      if (!pane.isConnected) return;
      const sel = pane.querySelector('#builderReplaySliceSelect');
      if (sel && list.length > 0) {
        const cur = ws.replay?.sliceId || proj.replaySliceId || '';
        sel.innerHTML = `<option value="">— Select Real-Data Replay Slice (${list.length}) —</option>` +
          list.map(s => {
            const sid = s.sliceId || s.id;
            return `<option value="${escHtml(sid)}" ${cur === sid ? 'selected' : ''}>${escHtml(sid)} · ${escHtml(s.dataClass || s.publisher || 'Public Slice')}</option>`;
          }).join('');
      }
    }).catch(() => {});
  }

  // Replay Slice button
  pane.querySelector('#builderReplayRunBtn')?.addEventListener('click', async () => {
    if (isViewer) return;
    const sliceId = pane.querySelector('#builderReplaySliceSelect')?.value || proj.replaySliceId;
    if (!sliceId) { showToast('Select a replay slice first.'); return; }
    try {
      const res = await fetch(`/api/v1/builder/projects/${encodeURIComponent(proj.id)}/replay`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sliceId }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) { showToast(data.error || 'Replay failed.'); return; }
      ws.replay = data.replay;
      proj.dataClass = data.replay.dataClass || proj.dataClass;
      proj.replaySliceId = sliceId;
      rerender();
      showToast(data.duplicateReplayIgnored ? `Idempotent replay: ${sliceId} already attached (totals unchanged).` : `Attached replay slice ${sliceId} (${data.totals?.count || 0} rows).`);
    } catch (err) {
      showToast(`Replay error: ${err.message}`);
    }
  });

  // Device override save + prefill + clear
  const hydrateOvrInputs = () => {
    const assetId = pane.querySelector('#devOvrAssetSel')?.value;
    const cur = (assetId && ws.deviceOverrides?.[assetId]) || {};
    const setV = (sel, v) => { const el = pane.querySelector(sel); if (el) el.value = v; };
    setV('#devOvrProto', cur.protocol || '');
    setV('#devOvrHost', cur.host || '');
    setV('#devOvrPort', cur.port ?? '');
    setV('#devOvrPollMs', cur.pollMs ?? '');
    setV('#devOvrUnitId', cur.unitId ?? '');
    setV('#devOvrAlias', cur.alias || '');
  };
  pane.querySelector('#devOvrAssetSel')?.addEventListener('change', hydrateOvrInputs);
  hydrateOvrInputs();

  pane.querySelector('#devOvrSaveBtn')?.addEventListener('click', () => {
    if (isViewer) return;
    const assetId = pane.querySelector('#devOvrAssetSel')?.value;
    if (!assetId) return;
    const rawPoll = Number(pane.querySelector('#devOvrPollMs')?.value);
    const rawUnit = Number(pane.querySelector('#devOvrUnitId')?.value);
    const rawPort = Number(pane.querySelector('#devOvrPort')?.value);
    const pollMs = Math.max(250, Math.min(60000, Number.isFinite(rawPoll) && rawPoll > 0 ? rawPoll : 1000));
    const unitId = Math.max(1, Math.min(247, Number.isFinite(rawUnit) && rawUnit > 0 ? rawUnit : 1));
    const port = Number.isFinite(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : undefined;
    const protocol = String(pane.querySelector('#devOvrProto')?.value || '').trim();
    const host = String(pane.querySelector('#devOvrHost')?.value || '').trim();
    const alias = String(pane.querySelector('#devOvrAlias')?.value || '').trim();
    if (!ws.deviceOverrides || typeof ws.deviceOverrides !== 'object') ws.deviceOverrides = {};
    ws.deviceOverrides[assetId] = {
      ...(protocol ? { protocol } : {}),
      ...(host ? { host } : {}),
      ...(port ? { port } : {}),
      pollMs,
      unitId,
      alias,
      updatedAt: new Date().toISOString(),
    };
    saveWorkspaceFn();
    logAudit('DEVICE_OVERRIDE', assetId, `proto=${protocol || 'default'} host=${host || 'default'}:${port || '-'} pollMs=${pollMs}, unitId=${unitId}, alias=${alias || '—'}`);
    rerender();
    showToast(`Saved per-device override for ${assetId}.`);
  });

  pane.querySelector('#devOvrClearBtn')?.addEventListener('click', () => {
    if (isViewer) return;
    const assetId = pane.querySelector('#devOvrAssetSel')?.value;
    if (!assetId || !ws.deviceOverrides?.[assetId]) return;
    delete ws.deviceOverrides[assetId];
    saveWorkspaceFn();
    logAudit('DEVICE_OVERRIDE_CLEAR', assetId, 'Cleared per-device override');
    rerender();
    showToast(`Cleared device override for ${assetId}.`);
  });

  // Impact Preview
  pane.querySelector('#builderImpactBtn')?.addEventListener('click', async () => {
    if (isViewer) return;
    const box = pane.querySelector('#builderImpactResult');
    try {
      const res = await fetch(`/api/v1/builder/projects/${encodeURIComponent(proj.id)}/impact-preview`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'renameTag', target: state.selectedAsset || 'MTR-01' }),
      });
      const data = await res.json();
      if (box && data.ok) {
        box.style.display = 'block';
        box.innerHTML = `<strong>Impact Preview (${escHtml(data.action)} → ${escHtml(data.target)}) · Risk: ${escHtml(data.riskLevel)}</strong><br>` +
          `HMI Bindings: ${escHtml((data.hmiBindings || []).join(', '))} · 2D/3D Objects: ${(data.scene2d3dObjects || []).length} · Alarms: ${(data.alarms || []).length} · Reports: ${escHtml((data.reports || []).join(', '))}`;
      }
    } catch (err) {
      showToast(`Impact preview error: ${err.message}`);
    }
  });

  // Publish
  pane.querySelector('#builderPublishBtn')?.addEventListener('click', async () => {
    try {
      const res = await fetch(`/api/v1/builder/projects/${encodeURIComponent(proj.id)}/publish`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: `Published from NGX-3 Builder (${proj.name})` }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) { showToast(data.error || `Publish failed (${res.status}).`); return; }
      Object.assign(proj, data.project);
      rerender();
      showToast(`Published immutable revision ${data.rev}.`);
    } catch (err) {
      showToast(`Publish error: ${err.message}`);
    }
  });

  // Rollback
  pane.querySelector('#builderRollbackBtn')?.addEventListener('click', async () => {
    try {
      const res = await fetch(`/api/v1/builder/projects/${encodeURIComponent(proj.id)}/rollback`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) { showToast(data.error || `Rollback failed (${res.status}).`); return; }
      Object.assign(proj, data.project);
      rerender();
      showToast(`Rolled back project to ${data.rev}.`);
    } catch (err) {
      showToast(`Rollback error: ${err.message}`);
    }
  });

  // Package Export
  pane.querySelector('#builderPkgExportBtn')?.addEventListener('click', () => {
    window.location.href = `/api/v1/builder/projects/${encodeURIComponent(proj.id)}/package`;
  });

  // Package Import
  const impInput = pane.querySelector('#builderPkgImportInput');
  pane.querySelector('#builderPkgImportBtn')?.addEventListener('click', () => impInput?.click());
  impInput?.addEventListener('change', async () => {
    const file = impInput.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await fetch('/api/v1/builder/projects/import', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsed),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) { showToast(data.error || `Import rejected (${res.status}).`); return; }
      if (Array.isArray(data.projects)) state.builderProjects = data.projects;
      state.activeProjectId = data.project?.id || state.activeProjectId;
      rerender();
      showToast(data.migratedFrom ? `Migrated legacy ${data.migratedFrom} package "${data.project?.name}" to NGX-3!` : `Imported verified package "${data.project?.name}".`);
    } catch (err) {
      showToast(`Corrupt package rejected: ${err.message}`);
    }
    impInput.value = '';
  });
}
