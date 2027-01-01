// Pure HTML renderer for Step 1 — Siemens WinCC Professional HMI tags table
// (both as a first-class top tab and as a quick-access modal)
// supporting Tag Table grouping (Show all tags, Default tag table, + Add new tag table),
// inline editing of existing <Internal tag> rows, and inline <Add new> creation.
// Zero DOM mutation, zero business rules, zero inline onclick handlers.
// Strictly uses WinCC TIA Portal CSS tokens & workstation classes.

const TAG_TABLE_PREFIX_RE = /^\[Table:\s*([^\]]+)\]\s*/i;

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtVal(value) {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '—';
  return String(value);
}

function fmtWinccDataType(dt) {
  const s = String(dt || '').trim().toLowerCase();
  if (s === 'integer' || s === 'int' || s === 'dint' || s === 'sint' || s === 'uint' || s === 'int16' || s === 'int32' || s === 'uint16' || s === 'uint32') return 'Int';
  if (s === 'number' || s === 'real' || s === 'float' || s === 'double' || s === 'lreal') return 'Real';
  if (s === 'boolean' || s === 'bool' || s === 'bit' || s === 'coil') return 'Bool';
  if (s === 'string' || s === 'str' || s === 'text' || s === 'ascii') return 'String';
  return dt || 'Real';
}

function fmtMinMax(minVal, maxVal) {
  const hasMin = minVal !== null && minVal !== undefined && minVal !== '';
  const hasMax = maxVal !== null && maxVal !== undefined && maxVal !== '';
  if (!hasMin && !hasMax) return '—';
  return `[${hasMin ? minVal : '-∞'} .. ${hasMax ? maxVal : '+∞'}]`;
}

function qualityChipClass(q) {
  const s = String(q || '').toUpperCase();
  if (s === 'GOOD') return 'ok';
  if (s === 'STALE' || s === 'WAITING') return 'warn';
  if (s === 'BAD' || s === 'DISCONNECTED') return 'crit';
  return '';
}

export function parseTagTableMeta(description) {
  const raw = String(description || '');
  const m = raw.match(TAG_TABLE_PREFIX_RE);
  if (!m) {
    return { tableName: 'Default tag table', cleanDesc: raw.trim() };
  }
  const tableName = String(m[1] || '').trim() || 'Default tag table';
  const cleanDesc = raw.slice(m[0].length).trim();
  return { tableName, cleanDesc };
}

export function encodeTagTableDesc(tableName, cleanDesc) {
  const tbl = String(tableName || '').trim();
  const desc = String(cleanDesc || '').trim();
  if (!tbl || tbl === 'Default tag table' || tbl === '__all__') {
    return desc;
  }
  const cleanTbl = tbl.replace(/[\[\]]/g, '').trim().slice(0, 48);
  if (!cleanTbl || cleanTbl === 'Default tag table') return desc;
  return desc ? `[Table: ${cleanTbl}] ${desc}` : `[Table: ${cleanTbl}]`;
}

function collectTagTables(internalTags = [], customTagTables = []) {
  const counts = new Map();
  counts.set('Default tag table', 0);
  for (let i = 0; i < (customTagTables || []).length; i++) {
    const name = String(customTagTables[i] || '').trim();
    if (name && name !== '__all__' && !counts.has(name)) {
      counts.set(name, 0);
    }
  }
  for (let i = 0; i < (internalTags || []).length; i++) {
    const { tableName } = parseTagTableMeta(internalTags[i]?.description);
    counts.set(tableName, (counts.get(tableName) || 0) + 1);
  }
  return Array.from(counts.entries()).map(([name, count]) => ({ name, count }));
}

function renderUnifiedTagTableCoreHtml({
  filter = 'all',
  activeTagTable = '__all__',
  customTagTables = [],
  newTagTableName = '',
  showTagTablesBar = false,
  internalTags = [],
  allTags = [],
  writableTags = [],
  form = null,
  editingTagId = '',
  editingTagForm = null,
  canEngineer = false,
  canOperate = false,
  maxHeight = '',
} = {}) {
  const activeFilter = filter === 'plc' || filter === 'internal' ? filter : 'all';
  const currentTable = String(activeTagTable || '__all__');
  const f = form || {
    tagName: '',
    dataType: 'integer',
    unit: '',
    minValue: '',
    maxValue: '',
    currentValue: '0',
    description: '',
  };
  const engDisabled = canEngineer ? '' : 'disabled title="Requires Engineer or Admin role"';
  const opDisabled = canOperate ? '' : 'disabled title="Requires Operator, Engineer, or Admin role"';

  const internalByName = new Map((internalTags || []).map((it) => [it.tagName, it]));
  const sourcePlcPool = Array.isArray(allTags) && allTags.length > 0 ? allTags : (writableTags || []);
  const plcRows = sourcePlcPool.filter((t) => !t.isInternal && !internalByName.has(t.tag));

  const tagTables = collectTagTables(internalTags, customTagTables);
  const filteredInternalTags = currentTable === '__all__'
    ? (internalTags || [])
    : (internalTags || []).filter((it) => parseTagTableMeta(it.description).tableName === currentTable);

  const showPlcRows = activeFilter === 'plc' || (activeFilter === 'all' && currentTable === '__all__');
  const showInternalRows = activeFilter === 'all' || activeFilter === 'internal';

  const unifiedRows = [];
  if (showPlcRows) {
    for (let i = 0; i < plcRows.length; i++) {
      const t = plcRows[i];
      const isReadOnly = String(t.access || '').toLowerCase() === 'read';
      unifiedRows.push(`
        <tr>
          <td><strong>${esc(t.tag)}</strong></td>
          <td class="mono">${esc(fmtWinccDataType(t.dataType))}</td>
          <td><span class="chip ok">${esc(t.protocol || 'PLC')}</span></td>
          <td class="mono" style="font-size:10.5px;color:var(--text-secondary);">${esc(t.deviceName || t.deviceId || 'PLC')}</td>
          <td class="mono" style="font-size:10.5px;">
            <span>${esc(t.tag)}</span>
            ${isReadOnly ? ` <span class="chip warn" style="font-size:8.5px;padding:0 4px;" title="Read-only in Communication &amp; Tags; enable write access to download via Recipes">read-only</span>` : ''}
          </td>
          <td class="mono" style="font-size:10.5px;color:var(--text-secondary);">${esc(t.addressDisplay || '—')}</td>
          <td class="mono" style="font-size:10.5px;color:var(--text-secondary);">${esc(t.unit || '—')}</td>
          <td class="mono" style="font-size:10.5px;color:var(--text-secondary);white-space:nowrap;">${esc(fmtMinMax(t.writeMin, t.writeMax))}</td>
          <td class="mono" style="white-space:nowrap;">
            <span style="font-weight:700;">${esc(fmtVal(t.value))}</span>
            <span class="chip ${qualityChipClass(t.quality)}" style="font-size:8.5px;padding:0 4px;margin-left:4px;">${esc(String(t.quality || 'DISCONNECTED').toUpperCase())}</span>
          </td>
          <td style="text-align:right;white-space:nowrap;"><span class="mod-rec-muted" style="font-size:10px;">Comm Setup</span></td>
        </tr>
      `);
    }
  }

  if (showInternalRows) {
    for (let i = 0; i < filteredInternalTags.length; i++) {
      const it = filteredInternalTags[i];
      const meta = parseTagTableMeta(it.description);
      const isEditing = Boolean(editingTagId && editingTagId === it.id && editingTagForm);

      if (isEditing) {
        const ef = editingTagForm;
        unifiedRows.push(`
          <tr style="background:var(--flow-cyan-bg, rgba(14,165,233,0.08));">
            <td>
              <input type="text" class="tb-input" style="height:25px;min-width:116px;" value="${esc(ef.tagName ?? '')}" data-rec-it-edit="tagName" ${engDisabled} />
            </td>
            <td>
              <select class="tb-select" style="height:25px;min-width:68px;" data-rec-it-edit="dataType" ${engDisabled}>
                <option value="integer"${ef.dataType === 'integer' ? ' selected' : ''}>Int</option>
                <option value="number"${ef.dataType === 'number' ? ' selected' : ''}>Real</option>
                <option value="boolean"${ef.dataType === 'boolean' ? ' selected' : ''}>Bool</option>
                <option value="string"${ef.dataType === 'string' ? ' selected' : ''}>String</option>
              </select>
            </td>
            <td><span class="chip cyan">&lt;Internal tag&gt;</span></td>
            <td class="mono" style="color:var(--text-muted);">—</td>
            <td class="mono" style="font-size:10.5px;color:var(--text-muted);">&lt;Undefined&gt;</td>
            <td class="mono" style="color:var(--text-muted);">—</td>
            <td>
              <input type="text" class="tb-input" style="height:25px;width:58px;" placeholder="Unit" value="${esc(ef.unit ?? '')}" data-rec-it-edit="unit" ${engDisabled} />
            </td>
            <td>
              <div style="display:flex;align-items:center;gap:4px;">
                <input type="number" step="any" class="tb-input mono" style="height:25px;width:58px;" placeholder="Min" value="${esc(ef.minValue ?? '')}" data-rec-it-edit="minValue" ${engDisabled} />
                <input type="number" step="any" class="tb-input mono" style="height:25px;width:58px;" placeholder="Max" value="${esc(ef.maxValue ?? '')}" data-rec-it-edit="maxValue" ${engDisabled} />
              </div>
            </td>
            <td>
              <input type="text" class="tb-input mono" style="height:25px;width:72px;" value="${esc(ef.currentValue ?? '0')}" data-rec-it-edit="currentValue" ${engDisabled} />
            </td>
            <td style="text-align:right;white-space:nowrap;">
              <button type="button" class="btn sm primary" style="height:24px;padding:0 7px;" data-rec-action="it-save-edit" data-rec-id="${esc(it.id)}" ${engDisabled}>Save</button>
              <button type="button" class="btn sm" style="height:24px;padding:0 7px;" data-rec-action="it-cancel-edit">Cancel</button>
            </td>
          </tr>
        `);
        continue;
      }

      const tableBadge = currentTable === '__all__' && meta.tableName !== 'Default tag table'
        ? ` <span class="chip" style="font-size:8.5px;padding:0 4px;margin-left:4px;">${esc(meta.tableName)}</span>`
        : '';

      unifiedRows.push(`
        <tr>
          <td>
            <strong>${esc(it.tagName)}</strong>${tableBadge}
            ${meta.cleanDesc ? `<div style="font-size:10px;color:var(--text-muted);">${esc(meta.cleanDesc)}</div>` : ''}
          </td>
          <td class="mono">${esc(fmtWinccDataType(it.dataType))}</td>
          <td><span class="chip cyan">&lt;Internal tag&gt;</span></td>
          <td class="mono" style="color:var(--text-muted);">—</td>
          <td class="mono" style="font-size:10.5px;color:var(--text-muted);">&lt;Undefined&gt;</td>
          <td class="mono" style="color:var(--text-muted);">—</td>
          <td class="mono" style="font-size:10.5px;color:var(--text-secondary);">${esc(it.unit || '—')}</td>
          <td class="mono" style="font-size:10.5px;color:var(--text-secondary);white-space:nowrap;">${esc(fmtMinMax(it.minValue, it.maxValue))}</td>
          <td class="mono" style="white-space:nowrap;">
            <div style="display:flex;align-items:center;gap:4px;">
              <input type="text" class="tb-input mono" style="width:76px;height:24px;" value="${esc(fmtVal(it.currentValue))}" data-rec-it-write-val="${esc(it.id)}" ${opDisabled} />
              <button type="button" class="btn sm" style="height:24px;padding:0 7px;" data-rec-action="it-write-value" data-rec-id="${esc(it.id)}" ${opDisabled}>Set</button>
            </div>
          </td>
          <td style="text-align:right;white-space:nowrap;">
            <button type="button" class="btn sm" style="height:24px;padding:0 7px;" data-rec-action="it-start-edit" data-rec-id="${esc(it.id)}" ${engDisabled}>Edit</button>
            <button type="button" class="btn sm crit" style="height:24px;padding:0 7px;" data-rec-action="it-delete" data-rec-id="${esc(it.id)}" ${engDisabled}>Delete</button>
          </td>
        </tr>
      `);
    }
  }

  const totalCount = plcRows.length + internalTags.length;
  const emptyRowHtml = unifiedRows.length === 0
    ? `<tr><td colspan="10" style="text-align:center;padding:10px;color:var(--text-muted);">No matching tags in this view. Configure PLC tags in <strong>Communication &amp; Tags</strong> or add an <strong>&lt;Internal tag&gt;</strong> using the <strong>&lt;Add new&gt;</strong> row below.</td></tr>`
    : '';

  const addNewRowHtml = `
    <tr style="background:var(--bg-elevated);">
      <td>
        <input type="text" class="tb-input" style="height:25px;min-width:120px;" placeholder="<Add new>" value="${esc(f.tagName || '')}" data-rec-it-field="tagName" ${engDisabled} />
      </td>
      <td>
        <select class="tb-select" style="height:25px;min-width:68px;" data-rec-it-field="dataType" ${engDisabled}>
          <option value="integer"${f.dataType === 'integer' ? ' selected' : ''}>Int</option>
          <option value="number"${f.dataType === 'number' ? ' selected' : ''}>Real</option>
          <option value="boolean"${f.dataType === 'boolean' ? ' selected' : ''}>Bool</option>
          <option value="string"${f.dataType === 'string' ? ' selected' : ''}>String</option>
        </select>
      </td>
      <td>
        <span class="chip cyan" style="font-size:9px;white-space:nowrap;">&lt;Internal tag&gt;</span>
      </td>
      <td><span class="mono" style="color:var(--text-muted);">—</span></td>
      <td><span class="mono" style="font-size:10.5px;color:var(--text-muted);">&lt;Undefined&gt;</span></td>
      <td><span class="mono" style="color:var(--text-muted);">—</span></td>
      <td>
        <input type="text" class="tb-input" style="height:25px;width:58px;" placeholder="Unit" value="${esc(f.unit || '')}" data-rec-it-field="unit" title="Engineering unit" ${engDisabled} />
      </td>
      <td>
        <div style="display:flex;align-items:center;gap:4px;">
          <input type="number" step="any" class="tb-input mono" style="height:25px;width:58px;" placeholder="Min" value="${esc(f.minValue ?? '')}" data-rec-it-field="minValue" title="Minimum value" ${engDisabled} />
          <input type="number" step="any" class="tb-input mono" style="height:25px;width:58px;" placeholder="Max" value="${esc(f.maxValue ?? '')}" data-rec-it-field="maxValue" title="Maximum value" ${engDisabled} />
        </div>
      </td>
      <td>
        <input type="text" class="tb-input mono" style="height:25px;width:72px;" placeholder="0" value="${esc(f.currentValue ?? '0')}" data-rec-it-field="currentValue" title="Initial value" ${engDisabled} />
      </td>
      <td style="text-align:right;white-space:nowrap;">
        <button type="button" class="btn sm primary" style="height:25px;padding:0 9px;" data-rec-action="it-create" ${engDisabled}>+ Add</button>
      </td>
    </tr>
  `;

  const tagTablesBarHtml = showTagTablesBar ? `
    <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;padding:6px 8px;margin-bottom:8px;background:var(--bg-elevated);border:1px solid var(--border-hairline);border-radius:var(--radius-xs);">
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
        <span style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:var(--text-muted);">Tag tables</span>
        <div class="seg-group" role="tablist" aria-label="HMI Tag Tables">
          <button type="button" class="seg-btn${currentTable === '__all__' ? ' active' : ''}" data-rec-action="it-select-table" data-rec-table="__all__">Show all tags [${totalCount}]</button>
          ${tagTables.map((tb) => `
            <button type="button" class="seg-btn${currentTable === tb.name ? ' active' : ''}" data-rec-action="it-select-table" data-rec-table="${esc(tb.name)}">${esc(tb.name)} [${tb.count}]</button>
          `).join('')}
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:5px;">
        <input type="text" class="tb-input" style="height:25px;width:150px;" placeholder="Add new tag table" value="${esc(newTagTableName || '')}" data-rec-it-new-table="1" ${engDisabled} />
        <button type="button" class="btn sm" style="height:25px;padding:0 8px;" data-rec-action="it-add-table" ${engDisabled}>+ Table</button>
      </div>
    </div>
  ` : '';

  const scrollStyle = maxHeight
    ? `max-height:${maxHeight};overflow:auto;`
    : 'overflow-x:auto;';

  return {
    totalCount,
    plcCount: plcRows.length,
    internalCount: internalTags.length,
    html: `
      ${tagTablesBarHtml}
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
        <div style="font-size:11.5px;color:var(--text-secondary);">
          ${currentTable === '__all__'
            ? 'Unified <strong>HMI tags</strong> directory for Recipes: bind physical PLC tags or local <strong>&lt;Internal tag&gt;</strong> memory tags.'
            : `Viewing tag table <strong>${esc(currentTable)}</strong> — new tags added below are placed in this table.`}
        </div>
        <div class="seg-group" role="tablist" aria-label="Tag Source Filter">
          <button type="button" class="seg-btn${activeFilter === 'all' ? ' active' : ''}" data-rec-action="it-filter" data-rec-it-filter="all">All Tags [${totalCount}]</button>
          <button type="button" class="seg-btn${activeFilter === 'plc' ? ' active' : ''}" data-rec-action="it-filter" data-rec-it-filter="plc">PLC Tags [${plcRows.length}]</button>
          <button type="button" class="seg-btn${activeFilter === 'internal' ? ' active' : ''}" data-rec-action="it-filter" data-rec-it-filter="internal">&lt;Internal Tags&gt; [${internalTags.length}]</button>
        </div>
      </div>

      <div style="${scrollStyle}border:1px solid var(--border-subtle);border-radius:var(--radius-xs);">
        <table class="data-table compact mod-rec-table" style="width:100%;">
          <thead>
            <tr>
              <th>Name</th>
              <th>Data type</th>
              <th>Connection</th>
              <th>PLC name</th>
              <th>PLC tag</th>
              <th>Address</th>
              <th>Unit</th>
              <th>Min / Max</th>
              <th>Live value</th>
              <th style="text-align:right;">Actions</th>
            </tr>
          </thead>
          <tbody>
            ${emptyRowHtml}
            ${unifiedRows.join('')}
            ${addNewRowHtml}
          </tbody>
        </table>
      </div>
    `,
  };
}

export function renderTagTableTabHtml({
  filter = 'all',
  activeTagTable = '__all__',
  customTagTables = [],
  newTagTableName = '',
  internalTags = [],
  allTags = [],
  writableTags = [],
  form = null,
  editingTagId = '',
  editingTagForm = null,
  canEngineer = false,
  canOperate = false,
} = {}) {
  const core = renderUnifiedTagTableCoreHtml({
    filter,
    activeTagTable,
    customTagTables,
    newTagTableName,
    showTagTablesBar: true,
    internalTags,
    allTags,
    writableTags,
    form,
    editingTagId,
    editingTagForm,
    canEngineer,
    canOperate,
    maxHeight: '',
  });

  return `
    <div style="display:flex;flex-direction:column;gap:10px;">
      <div class="mod-rec-toolbar" style="justify-content:space-between;align-items:center;">
        <div style="display:flex;flex-direction:column;gap:2px;">
          <strong style="font-size:12px;">Step 1 — HMI tags (PLC &amp; &lt;Internal tag&gt; Directory)</strong>
          <span class="mod-rec-muted">Group tags into Tag tables, add local <strong>&lt;Internal tag&gt;</strong> entries via <strong>&lt;Add new&gt;</strong> (press <strong>Enter</strong> or <strong>+ Add</strong>), or manage PLC connections in Communication &amp; Tags.</span>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button type="button" class="btn sm" data-rec-action="open-comm">Open Comm Setup</button>
          <button type="button" class="btn sm primary" data-rec-tab-jump="studio">Next: Step 2 — Recipes →</button>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head" style="justify-content:space-between;flex-wrap:wrap;gap:6px;">
          <span class="panel-title">HMI tags [${core.totalCount}]</span>
          <span class="mono" style="font-size:10.5px;color:var(--text-muted);">PLC: ${core.plcCount} · &lt;Internal tag&gt;: ${core.internalCount}</span>
        </div>
        <div class="panel-body">
          ${core.html}
        </div>
      </div>
    </div>
  `;
}

export function renderInternalTagsModalHtml({
  modal,
  internalTags = [],
  allTags = [],
  writableTags = [],
  editingTagId = '',
  editingTagForm = null,
  canEngineer = false,
  canOperate = false,
} = {}) {
  const core = renderUnifiedTagTableCoreHtml({
    filter: modal?.filter || 'all',
    activeTagTable: '__all__',
    customTagTables: [],
    newTagTableName: '',
    showTagTablesBar: false,
    internalTags,
    allTags,
    writableTags,
    form: modal?.form || null,
    editingTagId,
    editingTagForm,
    canEngineer,
    canOperate,
    maxHeight: '340px',
  });

  return {
    title: `HMI tags [${core.totalCount}] — PLC & <Internal tag>`,
    bodyHtml: core.html,
    footerHtml: `
      <button type="button" class="btn sm" data-rec-action="close-modal">Done</button>
    `,
  };
}
