// Pure HTML renderer for Step 3 — SIMATIC WinCC Runtime Advanced Recipe view
// Matching the exact runtime workflow:
//   - Left: Signed +0 / +20 I/O Fields (auto-commit on Enter / Tab; synced when Synchronize tags is ON)
//   - Center: Recipe view control with unified Data Record Name combo box, directly editable
//             Entry Name | Value grid (min 6 rows, WinCC blue active row highlight),
//             6 classic SVG icon buttons (New/Blank, Save, Delete, Rename, To PLC ↓, From PLC ↑),
//             and exact WinCC Status bar (Ready / Data record read / Data record saved / Transfer completed)
//   - Right: Print button (+ optional Advanced enterprise actions)
// Zero DOM mutation, zero business rules, zero inline onclick handlers.

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtVal(value) {
  if (value === null || value === undefined) return '0';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '0';
  return String(value);
}

function fmtWinccSignedVal(val) {
  if (val === null || val === undefined || val === '') return '+0';
  if (typeof val === 'boolean') return val ? '1' : '0';
  const n = Number(val);
  if (Number.isFinite(n)) {
    return n >= 0 ? `+${n}` : String(n);
  }
  return String(val);
}

function statusChipClass(status) {
  const s = String(status || '').toUpperCase();
  if (s === 'APPROVED' || s === 'VERIFIED' || s === 'GOOD' || s === 'IN SYNC') return 'ok';
  if (s === 'DRAFT' || s === 'PARTIAL' || s === 'DIFF' || s === 'WARN') return 'warn';
  if (s === 'FAILED' || s === 'MISMATCH' || s === 'BLOCKED' || s === 'BAD' || s === 'DISCONNECTED') return 'crit';
  return '';
}

// Crisp 16x16 inline SVG icons matching the 6 classic WinCC Runtime Recipe view toolbar buttons
const SVG_NEW = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 2h5l3 3v9H4z"/><path d="M9 2v3h3"/><path d="M8 7.5v4M6 9.5h4"/></svg>`;
const SVG_SAVE = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 2h8l2 2v10H3z"/><path d="M5 2v4h5V2"/><rect x="5" y="9" width="6" height="5"/></svg>`;
const SVG_DELETE = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4.5h10"/><path d="M6 4.5V3h4v1.5"/><path d="M4.5 4.5l.6 9h5.8l.6-9"/><path d="M6.8 7v4M9.2 7v4"/></svg>`;
const SVG_RENAME = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="3" width="11" height="10" rx="1"/><path d="M2.5 6h11"/><path d="M6.5 6v7"/><path d="M9 9.5h2.5"/></svg>`;
const SVG_TO_PLC = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="9" width="11" height="4.5" rx="0.8"/><path d="M8 2.5v6"/><path d="M5.5 6l2.5 2.5L10.5 6"/><path d="M5.5 11.2h5"/></svg>`;
const SVG_FROM_PLC = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="9" width="11" height="4.5" rx="0.8"/><path d="M8 8.5v-6"/><path d="M5.5 5L8 2.5 10.5 5"/><path d="M5.5 11.2h5"/></svg>`;

export function renderOperatorRecipeViewHtml({
  templates = [],
  recipes = [],
  selectedTemplateId = '',
  selectedRecipeId = '',
  batchCode = '',
  preview = null,
  liveTagMap = new Map(),
  internalTags = [],
  allTags = [],
  viewMode = 'simple',
  ioScope = 'recipe',
  syncTags = true,
  isNewBuffer = false,
  blankInitial = false,
  dirty = false,
  comboOpen = false,
  selectedRowIdx = 0,
  recordNameInput = '',
  recordNumInput = '',
  bufferValues = null,
  statusOverride = '',
  activeInfo = null,
  lastExecutionHtml = '',
  interlockPanelHtml = '',
  canOperate = false,
  canEngineer = false,
  busy = false,
} = {}) {
  const mode = viewMode === 'advanced' ? 'advanced' : 'simple';
  const isSimple = mode === 'simple';
  const activeIoScope = ioScope === 'all' ? 'all' : 'recipe';

  const getLive = (tagName) => (liveTagMap instanceof Map ? liveTagMap.get(tagName) : liveTagMap?.[tagName]);

  const sortedTpls = [...templates].sort(
    (a, b) => Number(a.templateNumber ?? 999999) - Number(b.templateNumber ?? 999999) || a.name.localeCompare(b.name)
  );
  const selectedTpl = sortedTpls.find((t) => t.id === selectedTemplateId) || sortedTpls[0] || null;
  const tplRecipes = selectedTpl
    ? recipes
        .filter((r) => r.templateId === selectedTpl.id)
        .sort((a, b) => Number(a.recordNumber ?? 999999) - Number(b.recordNumber ?? 999999) || a.name.localeCompare(b.name))
    : [];
  const selectedRec = !isNewBuffer && !blankInitial && selectedRecipeId
    ? (tplRecipes.find((r) => r.id === selectedRecipeId) || null)
    : null;

  const tplOpts = sortedTpls.length === 0
    ? '<option value="">— No Recipes —</option>'
    : sortedTpls
        .map((t) => `<option value="${esc(t.id)}"${selectedTpl && t.id === selectedTpl.id ? ' selected' : ''}>${esc(t.displayName || t.name)}</option>`)
        .join('');

  const isAllowed = preview?.interlocks?.allowed === true;
  const diffItems = Array.isArray(preview?.diff?.items) ? preview.diff.items : [];
  const diffByKey = new Map(diffItems.map((it) => [it.paramKey, it]));
  const params = Array.isArray(selectedTpl?.parameters) ? selectedTpl.parameters : [];
  const internalByName = new Map((internalTags || []).map((it) => [it.tagName, it]));

  // Left Column: Signed +0 / +20 I/O Fields
  let ioItems = [];
  if (activeIoScope === 'recipe' && params.length > 0) {
    ioItems = params.map((p) => ({
      label: p.label,
      tagName: p.tagName,
      unit: p.unit || '',
      live: getLive(p.tagName),
      internalTag: internalByName.get(p.tagName) || null,
      diffItem: diffByKey.get(p.paramKey) || null,
    }));
  } else {
    const internalRows = (internalTags || []).map((it) => ({
      label: it.tagName,
      tagName: it.tagName,
      unit: it.unit || '',
      live: getLive(it.tagName) || { value: it.currentValue, quality: 'GOOD', isInternal: true, protocol: 'internal' },
      internalTag: it,
      diffItem: null,
    }));
    const plcRows = (allTags || [])
      .filter((t) => !t.isInternal && !internalByName.has(t.tag))
      .map((t) => ({
        label: t.tag,
        tagName: t.tag,
        unit: t.unit || '',
        live: getLive(t.tag) || t,
        internalTag: null,
        diffItem: null,
      }));
    ioItems = [...internalRows, ...plcRows];
  }

  let ioFieldsHtml = '';
  if (ioItems.length === 0) {
    const placeholders = [0, 1, 2, 3, 4].map((idx) => (
      isSimple
        ? `<div class="mono" style="height:30px;line-height:28px;padding:0 9px;background:var(--bg-input);border:1px solid var(--border-subtle);border-radius:var(--radius-xs);font-size:13.5px;font-weight:700;text-align:left;color:var(--text-muted);" title="I/O Field ${idx + 1} (unbound)">+0</div>`
        : `
          <div style="display:flex;flex-direction:column;gap:3px;padding:6px 8px;background:var(--bg-elevated);border:1px solid var(--border-subtle);border-radius:var(--radius-xs);">
            <div style="display:flex;align-items:center;justify-content:space-between;font-size:9.5px;color:var(--text-muted);">
              <span class="mono">I/O Field ${idx + 1}</span><span>Unbound</span>
            </div>
            <div class="mono" style="height:28px;line-height:26px;padding:0 8px;background:var(--bg-input);border:1px solid var(--border-hairline);border-radius:var(--radius-xs);font-size:13.5px;font-weight:700;text-align:right;color:var(--text-muted);">+0</div>
          </div>
        `
    )).join('');
    ioFieldsHtml = `
      ${placeholders}
      <button type="button" class="btn sm primary" style="margin-top:4px;width:100%;" data-rec-tab-jump="tags">Open HMI Tags</button>
    `;
  } else {
    ioFieldsHtml = ioItems.map((item) => {
      const live = item.live;
      const isInternal = Boolean(item.internalTag) || live?.isInternal === true || live?.protocol === 'internal';
      const liveQ = String(live?.quality || (isInternal ? 'GOOD' : 'DISCONNECTED')).toUpperCase();
      const addrLabel = isInternal
        ? '<Internal tag>'
        : `${live?.protocol || 'PLC'}${live?.addressDisplay ? ` · ${live.addressDisplay}` : ''}`;
      const rawLiveVal = live?.value !== undefined && live?.value !== null
        ? live.value
        : (item.internalTag ? item.internalTag.currentValue : 0);
      const signedStr = fmtWinccSignedVal(rawLiveVal);
      const diffItem = item.diffItem;
      const inSync = diffItem ? diffItem.inSync : false;
      const deltaStr = diffItem && diffItem.delta !== null && diffItem.delta !== undefined && !inSync
        ? `Δ ${diffItem.delta > 0 ? '+' : ''}${diffItem.delta}`
        : '';

      if (isSimple) {
        if (item.internalTag && canOperate) {
          return `
            <input type="text" class="tb-input mono" style="width:100%;height:30px;padding:0 8px;font-size:13.5px;font-weight:700;text-align:left;" value="${esc(signedStr)}" data-rec-rv-io-input="${esc(item.internalTag.id)}" ${busy ? 'disabled' : ''} title="${esc(item.label)} (${esc(addrLabel)}) — Enter or Tab to write" />
          `;
        }
        return `
          <div class="mono" style="height:30px;line-height:28px;padding:0 8px;background:var(--bg-input);border:1px solid var(--border-subtle);border-radius:var(--radius-xs);font-size:13.5px;font-weight:700;text-align:left;color:var(--text-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(item.label)} (${esc(addrLabel)})">${esc(signedStr)}</div>
        `;
      }

      const advControlHtml = item.internalTag && canOperate
        ? `
          <div style="display:flex;align-items:center;gap:4px;">
            <input type="text" class="tb-input mono" style="flex:1;min-width:0;height:28px;font-size:13.5px;font-weight:700;text-align:right;" value="${esc(signedStr)}" data-rec-rv-io-input="${esc(item.internalTag.id)}" ${busy ? 'disabled' : ''} title="Enter or Tab to write" />
            ${item.unit ? `<span class="mono" style="font-size:10px;color:var(--text-muted);white-space:nowrap;">${esc(item.unit)}</span>` : ''}
            <button type="button" class="btn sm" style="height:28px;padding:0 7px;" data-rec-action="rv-io-write" data-rec-id="${esc(item.internalTag.id)}" ${busy ? 'disabled' : ''}>Set</button>
          </div>
        `
        : `
          <div style="display:flex;align-items:center;gap:5px;">
            <div class="mono" style="flex:1;min-width:0;height:28px;line-height:26px;padding:0 8px;background:var(--bg-input);border:1px solid var(--border-subtle);border-radius:var(--radius-xs);font-size:13.5px;font-weight:700;text-align:right;color:var(--text-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(signedStr)}</div>
            ${item.unit ? `<span class="mono" style="font-size:10px;color:var(--text-muted);white-space:nowrap;">${esc(item.unit)}</span>` : ''}
          </div>
        `;

      return `
        <div style="padding:6px 8px;background:var(--bg-elevated);border:1px solid var(--border-subtle);border-radius:var(--radius-xs);display:flex;flex-direction:column;gap:4px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:5px;">
            <strong style="font-size:11px;color:var(--text-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${esc(item.tagName)}">${esc(item.label)}</strong>
            <div style="display:flex;align-items:center;gap:3px;flex-shrink:0;">
              <span class="chip ${isInternal ? 'cyan' : 'ok'}" style="font-size:8.5px;padding:0 4px;">${isInternal ? 'INT' : 'PLC'}</span>
              <span class="chip ${statusChipClass(liveQ)}" style="font-size:8.5px;padding:0 4px;">${esc(liveQ)}</span>
            </div>
          </div>
          ${advControlHtml}
          <div style="display:flex;align-items:center;justify-content:space-between;gap:4px;font-size:9.5px;">
            <span class="mono" style="color:var(--text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${esc(addrLabel)}">${esc(addrLabel)}</span>
            ${diffItem && selectedRec ? `<span class="mono" style="color:${inSync ? 'var(--status-ok,#16a34a)' : 'var(--status-warn,#d97706)'};white-space:nowrap;">${inSync ? 'IN SYNC' : (deltaStr || 'DIFF')}</span>` : ''}
          </div>
        </div>
      `;
    }).join('');
  }

  // Unified WinCC Data Record Name combo dropdown
  const comboListHtml = comboOpen ? `
    <div style="position:absolute;top:100%;left:0;right:0;z-index:45;max-height:220px;overflow-y:auto;background:var(--bg-panel);border:1px solid var(--border-strong);border-radius:var(--radius-xs);box-shadow:0 10px 26px rgba(0,0,0,0.45);margin-top:2px;display:flex;flex-direction:column;">
      ${tplRecipes.length === 0
        ? `<div style="padding:8px 10px;font-size:11px;color:var(--text-muted);">No saved data records</div>`
        : tplRecipes.map((r) => {
            const isActive = selectedRec && r.id === selectedRec.id && !isNewBuffer;
            const bg = isActive ? 'background:#0066cc;color:#ffffff;' : 'background:transparent;color:var(--text-primary);';
            return `
              <button type="button" style="${bg}border:none;border-bottom:1px solid var(--border-hairline);padding:6px 10px;text-align:left;cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11.5px;width:100%;" data-rec-action="rv-pick-record" data-rec-id="${esc(r.id)}">
                <span style="font-weight:${isActive ? '700' : '500'};overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(r.name)}</span>
                <span class="mono" style="font-size:10px;opacity:0.8;white-space:nowrap;">#${esc(r.recordNumber ?? '—')}${isSimple ? '' : ` · ${esc(r.status)}`}</span>
              </button>
            `;
          }).join('')}
    </div>
  ` : '';

  // Directly Editable Entry Name | Value Grid (minimum 6 visible rows, classic WinCC blue active row)
  const colCount = isSimple ? 2 : 4;
  const entryHeaderHtml = isSimple
    ? `
      <tr>
        <th style="width:62%;">Entry Name</th>
        <th style="width:38%;text-align:right;">Value</th>
      </tr>
    `
    : `
      <tr>
        <th>Entry Name</th>
        <th style="width:140px;text-align:right;">Value</th>
        <th style="width:110px;text-align:right;">Live Value</th>
        <th style="width:88px;">Sync</th>
      </tr>
    `;

  const canEditGrid = Boolean(selectedTpl && canEngineer && !busy);
  const dataRows = params.map((p, idx) => {
    const diffItem = diffByKey.get(p.paramKey);
    const live = getLive(p.tagName);
    const rawTarget = bufferValues && Object.prototype.hasOwnProperty.call(bufferValues, p.paramKey)
      ? bufferValues[p.paramKey]
      : (selectedRec?.valuesMap?.[p.paramKey] ?? p.defaultValue ?? 0);
    const isRowActive = idx === selectedRowIdx;
    const inSync = diffItem ? diffItem.inSync : false;
    const syncChip = !selectedRec || isNewBuffer
      ? '<span class="chip">—</span>'
      : (inSync ? '<span class="chip ok">IN SYNC</span>' : '<span class="chip warn">DIFF</span>');

    const activeInputStyle = isRowActive
      ? 'background:#0066cc;color:#ffffff;border-color:#0052a3;font-weight:700;'
      : 'background:var(--bg-input);color:var(--text-primary);font-weight:700;';

    const valueCell = canEditGrid
      ? `<input type="text" class="tb-input mono" style="width:100%;height:26px;text-align:right;padding:0 7px;border-radius:0;${activeInputStyle}" value="${esc(fmtVal(rawTarget))}" data-rec-rv-val="${esc(p.paramKey)}" data-rec-rv-row-idx="${idx}" />`
      : `<div class="mono" style="text-align:right;font-weight:700;padding:0 6px;">${esc(fmtVal(rawTarget))}</div>`;

    if (isSimple) {
      return `
        <tr style="height:29px;">
          <td style="padding:2px 8px;font-weight:600;${isRowActive ? 'background:var(--bg-elevated);' : ''}">${esc(p.label)}</td>
          <td style="padding:0;">${valueCell}</td>
        </tr>
      `;
    }
    return `
      <tr style="height:29px;">
        <td style="padding:2px 8px;${isRowActive ? 'background:var(--bg-elevated);' : ''}">
          <strong>${esc(p.label)}</strong>
          <div class="mono" style="font-size:9.5px;color:var(--text-muted);">${esc(p.tagName)}${p.unit ? ` (${esc(p.unit)})` : ''}</div>
        </td>
        <td style="padding:0;">${valueCell}</td>
        <td class="mono" style="text-align:right;">${esc(fmtVal(live?.value))}${p.unit ? ` <span style="font-size:10px;color:var(--text-muted);">${esc(p.unit)}</span>` : ''}</td>
        <td>${syncChip}</td>
      </tr>
    `;
  });

  const fillerCount = Math.max(0, 6 - params.length);
  const fillerRows = Array.from({ length: fillerCount }, () => {
    const cells = Array.from({ length: colCount }, () => '<td>&nbsp;</td>').join('');
    return `<tr style="height:29px;opacity:0.35;">${cells}</tr>`;
  });

  const entryRowsHtml = [...dataRows, ...fillerRows].join('');

  const statusText = statusOverride || (
    sortedTpls.length === 0
      ? 'No recipes configured — add tags in 1. HMI Tags and create a Recipe in 2. Recipes.'
      : 'Ready'
  );

  const row2GridStyle = isSimple
    ? 'display:grid;grid-template-columns:minmax(0,1fr) 86px;gap:8px;align-items:end;'
    : 'display:grid;grid-template-columns:minmax(0,1fr) 86px 140px;gap:8px;align-items:end;';

  const canSave = Boolean(selectedTpl && canEngineer && !busy);
  const canDelete = Boolean(selectedRec && !isNewBuffer && canEngineer && !busy);
  const canTransfer = Boolean(selectedTpl && canOperate && !busy && (selectedRec || isNewBuffer || dirty || recordNameInput.trim() !== ''));

  const leftColWidth = isSimple ? '132px' : '236px';
  const mainGridStyle = `display:grid;grid-template-columns:${leftColWidth} minmax(340px, ${isSimple ? '470px' : '1fr'}) auto;gap:14px;align-items:start;`;

  return `
    <div style="display:flex;flex-direction:column;gap:10px;">
      <!-- Top Compact Control Strip -->
      <div class="mod-rec-toolbar" style="justify-content:space-between;align-items:center;">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <strong style="font-size:12px;">Step 3 — Recipe View</strong>
          ${selectedRec && !isNewBuffer ? `<span class="chip ${statusChipClass(selectedRec.status)}" style="font-size:9.5px;">#${esc(selectedRec.recordNumber ?? '—')} · ${esc(selectedRec.status)}</span>` : (isNewBuffer ? `<span class="chip cyan" style="font-size:9.5px;">NEW #${esc(recordNumInput || 'Auto')}</span>` : '')}
          ${dirty ? `<span class="chip warn" style="font-size:9.5px;">UNSAVED</span>` : ''}
          ${activeInfo && !isSimple ? `<span class="chip ${activeInfo.inSync ? 'ok' : 'warn'}" style="font-size:9.5px;">Active: ${esc(activeInfo.recipeName)} (${activeInfo.inSync ? 'IN SYNC' : 'DRIFT'})</span>` : ''}
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <div class="seg-group" role="tablist" aria-label="Recipe View Style">
            <button type="button" class="seg-btn${isSimple ? ' active' : ''}" data-rec-action="rv-mode" data-rec-rv-mode="simple">Standard</button>
            <button type="button" class="seg-btn${!isSimple ? ' active' : ''}" data-rec-action="rv-mode" data-rec-rv-mode="advanced">Advanced</button>
          </div>
          <button type="button" class="btn sm ${syncTags ? 'ok' : ''}" data-rec-action="rv-toggle-sync-tags" title="When ON, loading, blanking, or saving a Data Record immediately updates <Internal tag> I/O fields (Synchronize tags)">Sync Tags: ${syncTags ? 'ON' : 'Offline'}</button>
          <div class="seg-group" role="tablist" aria-label="I/O Fields Scope">
            <button type="button" class="seg-btn${activeIoScope === 'recipe' ? ' active' : ''}" data-rec-action="rv-io-scope" data-rec-io-scope="recipe">I/O: Recipe</button>
            <button type="button" class="seg-btn${activeIoScope === 'all' ? ' active' : ''}" data-rec-action="rv-io-scope" data-rec-io-scope="all">I/O: All</button>
          </div>
          <button type="button" class="btn sm" data-rec-tab-jump="studio">← Step 2: Recipes</button>
          <button type="button" class="btn sm" data-rec-tab-jump="tags">Step 1: HMI Tags</button>
        </div>
      </div>

      <!-- 3-Column Runtime Recipe View Canvas -->
      <div style="${mainGridStyle}padding:14px;background:var(--bg-elevated);border:1px solid var(--border-subtle);border-radius:var(--radius-xs);overflow-x:auto;">
        <!-- LEFT: Signed +0 / +20 I/O Fields -->
        <div style="display:flex;flex-direction:column;gap:8px;padding-top:${isSimple ? '18px' : '0'};">
          ${isSimple ? '' : `<div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:var(--text-muted);display:flex;justify-content:space-between;"><span>I/O Fields</span><span class="mono">${ioItems.length}</span></div>`}
          ${ioFieldsHtml}
        </div>

        <!-- CENTER: Authentic Recipe view Control -->
        <div class="panel" style="min-width:0;box-shadow:0 2px 10px rgba(0,0,0,0.18);">
          <div class="panel-body" style="display:flex;flex-direction:column;gap:10px;padding:12px;">
            <!-- Stacked 2-Row Selector Header -->
            <div style="display:flex;flex-direction:column;gap:7px;">
              <div style="display:grid;grid-template-columns:minmax(0,1fr) 86px;gap:8px;align-items:end;">
                <div class="mod-rec-field">
                  <label for="recRvTplSel">Recipe Name:</label>
                  <select class="tb-select" id="recRvTplSel" data-rec-console-template ${sortedTpls.length === 0 || busy ? 'disabled' : ''}>${tplOpts}</select>
                </div>
                <div class="mod-rec-field">
                  <label for="recRvTplNum">No.:</label>
                  <input type="number" min="1" class="tb-input mono" id="recRvTplNum" value="${esc(selectedTpl?.templateNumber ?? '')}" placeholder="-----" data-rec-rv-tpl-num="1" title="Enter Recipe No. and press Enter" ${sortedTpls.length === 0 || busy ? 'disabled' : ''} />
                </div>
              </div>

              <div style="${row2GridStyle}">
                <div class="mod-rec-field" data-rec-rv-combo-wrap="1" style="position:relative;">
                  <label for="recRvRecName">Data Record Name:</label>
                  <div style="display:flex;align-items:stretch;">
                    <input type="text" class="tb-input" id="recRvRecName" style="flex:1;min-width:0;border-top-right-radius:0;border-bottom-right-radius:0;" maxlength="120" value="${esc(recordNameInput)}" placeholder="" autocomplete="off" data-rec-rv-recname="1" ${!selectedTpl || busy ? 'disabled' : (!canEngineer ? 'readonly' : '')} />
                    <button type="button" class="btn sm" style="height:29px;padding:0 9px;border-top-left-radius:0;border-bottom-left-radius:0;margin-left:-1px;" data-rec-action="rv-toggle-combo" ${!selectedTpl || busy ? 'disabled' : ''} aria-label="Select Data Record" title="Open saved Data Records">▼</button>
                  </div>
                  ${comboListHtml}
                </div>
                <div class="mod-rec-field">
                  <label for="recRvRecNum">No.:</label>
                  <input type="number" min="1" class="tb-input mono" id="recRvRecNum" value="${esc(recordNumInput)}" placeholder="-----" data-rec-rv-rec-num="1" title="Data Record No." ${!selectedTpl || busy ? 'disabled' : ''} />
                </div>
                ${isSimple ? '' : `
                  <div class="mod-rec-field">
                    <label for="recRvBatch">Batch Code</label>
                    <input type="text" class="tb-input mono" id="recRvBatch" maxlength="64" placeholder="BATCH-001" data-rec-console-batch value="${esc(batchCode)}" />
                  </div>
                `}
              </div>
            </div>

            <!-- Directly Editable Entry Name | Value Grid (min 6 visible rows) -->
            <div style="overflow-x:auto;border:1px solid var(--border-subtle);border-radius:var(--radius-xs);">
              <table class="data-table compact mod-rec-table" style="width:100%;">
                <thead>${entryHeaderHtml}</thead>
                <tbody>${entryRowsHtml}</tbody>
              </table>
            </div>

            <!-- 6-Button Recipe View Icon Toolbar -->
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:4px;border-top:1px solid var(--border-hairline);">
              <div style="display:flex;align-items:center;gap:5px;">
                <button type="button" class="btn sm" style="width:32px;height:28px;padding:0;display:inline-flex;align-items:center;justify-content:center;" data-rec-action="rv-start-new" ${!selectedTpl || !canEngineer || busy ? 'disabled' : ''} title="New data record (Blank)" aria-label="New data record">${SVG_NEW}</button>
                <button type="button" class="btn sm${dirty ? ' primary' : ''}" style="width:32px;height:28px;padding:0;display:inline-flex;align-items:center;justify-content:center;" data-rec-action="rv-save-record" ${!canSave ? 'disabled' : ''} title="Save data record" aria-label="Save data record">${SVG_SAVE}</button>
                <button type="button" class="btn sm" style="width:32px;height:28px;padding:0;display:inline-flex;align-items:center;justify-content:center;" data-rec-action="delete-recipe" data-rec-id="${esc(selectedRec?.id || '')}" ${!canDelete ? 'disabled' : ''} title="Delete data record" aria-label="Delete data record">${SVG_DELETE}</button>
                <button type="button" class="btn sm" style="width:32px;height:28px;padding:0;display:inline-flex;align-items:center;justify-content:center;" data-rec-action="rv-focus-rename" ${!selectedTpl || !canEngineer || busy ? 'disabled' : ''} title="Rename / edit data record name" aria-label="Rename data record">${SVG_RENAME}</button>
              </div>
              <div style="display:flex;align-items:center;gap:5px;">
                <button type="button" class="btn sm${isAllowed || isNewBuffer || dirty ? ' primary' : ''}" style="width:32px;height:28px;padding:0;display:inline-flex;align-items:center;justify-content:center;" data-rec-action="rv-direct-download" ${!canTransfer ? 'disabled' : ''} title="Write data record to PLC (Transfer)" aria-label="To PLC">${SVG_TO_PLC}</button>
                <button type="button" class="btn sm" style="width:32px;height:28px;padding:0;display:inline-flex;align-items:center;justify-content:center;" data-rec-action="rv-direct-upload" ${!selectedTpl || !canOperate || busy ? 'disabled' : ''} title="Read data record from PLC" aria-label="From PLC">${SVG_FROM_PLC}</button>
              </div>
            </div>

            <!-- Recipe View Status Bar -->
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:2px;font-size:11.5px;min-height:18px;">
              <span style="color:var(--text-primary);font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(statusText)}">${esc(statusText)}</span>
              <span class="mono" style="font-size:10px;color:var(--text-muted);white-space:nowrap;">#${esc(selectedTpl?.templateNumber ?? '—')} / #${esc(recordNumInput || '—')}</span>
            </div>
          </div>
        </div>

        <!-- RIGHT: Print Button (+ Advanced Enterprise Tools) -->
        <div style="display:flex;flex-direction:column;gap:7px;padding-top:${isSimple ? '36px' : '0'};min-width:108px;">
          <button type="button" class="btn" style="min-width:96px;height:34px;font-weight:600;" data-rec-action="rv-print-record" ${!selectedTpl ? 'disabled' : ''}>Print</button>
          ${isSimple ? '' : `
            <div style="height:1px;background:var(--border-hairline);margin:2px 0;"></div>
            ${selectedRec && !isNewBuffer && String(selectedRec.status).toUpperCase() === 'DRAFT' && canEngineer
              ? `<button type="button" class="btn sm ok" data-rec-action="approve-recipe" data-rec-id="${esc(selectedRec.id)}" ${busy ? 'disabled' : ''}>Approve</button>`
              : ''}
            <button type="button" class="btn sm" data-rec-action="open-scale" data-recipe-id="${esc(selectedRec?.id || '')}" ${!selectedRec || isNewBuffer || busy ? 'disabled' : ''}>Scale</button>
            <button type="button" class="btn sm" data-rec-action="open-compare" data-template-id="${esc(selectedTpl?.id || '')}" data-left-id="${esc(selectedRec?.id || '')}" ${tplRecipes.length < 2 ? 'disabled' : ''}>Compare</button>
            <button type="button" class="btn sm" data-rec-action="clone-recipe" data-rec-id="${esc(selectedRec?.id || '')}" ${!selectedRec || isNewBuffer || !canEngineer || busy ? 'disabled' : ''}>Clone</button>
            <button type="button" class="btn sm" data-rec-action="refresh-preview" ${!selectedRec || isNewBuffer ? 'disabled' : ''}>Sync Check</button>
            <button type="button" class="btn sm" data-rec-action="open-upload-modal" ${!selectedTpl || !canOperate || busy ? 'disabled' : ''}>Upload Options…</button>
          `}
        </div>
      </div>

      ${isSimple ? '' : `
        <div data-rec-console-exec-banner>${lastExecutionHtml}</div>
        <div data-rec-console-interlocks>${interlockPanelHtml}</div>
      `}
    </div>
  `;
}
