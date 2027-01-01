// Pure HTML renderer for the WinCC Professional Data-Record Matrix tab.
// Zero DOM mutation, zero business rules, zero inline onclick handlers.
// Strictly reuses WinCC TIA Portal CSS tokens & workstation classes.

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
  const s = String(value);
  return s === '' ? '""' : s;
}

function fmtLimits(minValue, maxValue, tolerance) {
  const hasMin = minValue !== null && minValue !== undefined && minValue !== '';
  const hasMax = maxValue !== null && maxValue !== undefined && maxValue !== '';
  const range = hasMin || hasMax
    ? `[${hasMin ? minValue : '-∞'} .. ${hasMax ? maxValue : '+∞'}]`
    : 'Unbounded';
  const tol = Number(tolerance || 0);
  return tol > 0 ? `${range} ±${tol}` : range;
}

function statusChipClass(status) {
  const s = String(status || '').toUpperCase();
  if (s === 'APPROVED' || s === 'VERIFIED' || s === 'GOOD') return 'ok';
  if (s === 'DRAFT' || s === 'PARTIAL' || s === 'WARN') return 'warn';
  if (s === 'FAILED' || s === 'MISMATCH' || s === 'BLOCKED' || s === 'BAD' || s === 'DISCONNECTED') return 'crit';
  return '';
}

function valuesDiffer(a, b, dataType, tolerance = 0) {
  if (a === null || a === undefined || b === null || b === undefined) return true;
  if (dataType === 'number' || dataType === 'integer') {
    const na = Number(a);
    const nb = Number(b);
    if (!Number.isFinite(na) || !Number.isFinite(nb)) return true;
    const tol = Number(tolerance || 0);
    return Math.abs(na - nb) > (tol > 0 ? tol : 1e-9);
  }
  if (dataType === 'boolean') {
    const ba = a === true || a === 1 || String(a).toLowerCase() === 'true' || String(a) === '1';
    const bb = b === true || b === 1 || String(b).toLowerCase() === 'true' || String(b) === '1';
    return ba !== bb;
  }
  return String(a).trim() !== String(b).trim();
}

export function renderMatrixTabHtml({
  templates = [],
  recipes = [],
  selectedTemplateId = '',
  liveTagMap = new Map(),
  canEngineer = false,
  canOperate = false,
} = {}) {
  if (!templates.length) {
    return `
      <div class="panel">
        <div class="panel-body">
          <div class="mod-rec-empty">
            No recipe templates exist yet. Create a template in <strong>Templates &amp; Tags</strong> to open the Data-Record Matrix.
          </div>
        </div>
      </div>
    `;
  }

  const tpl = templates.find((t) => t.id === selectedTemplateId) || templates[0];
  const tplRecipes = recipes
    .filter((r) => r.templateId === tpl.id)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) || (b.version - a.version));

  const tplOptions = templates
    .map((t) => `<option value="${esc(t.id)}"${t.id === tpl.id ? ' selected' : ''}>${esc(t.name)} (${t.parameters.length} params)</option>`)
    .join('');

  const engDisabled = canEngineer ? '' : 'disabled title="Requires Engineer or Admin role"';
  const opDisabled = canOperate ? '' : 'disabled title="Requires Operator, Engineer, or Admin role"';

  const toolbarHtml = `
    <div class="mod-rec-toolbar">
      <div class="mod-rec-field" style="min-width:220px;flex:1 1 220px;">
        <label for="recMatrixTemplateSel">Recipe Template</label>
        <select class="tb-select" id="recMatrixTemplateSel" data-rec-matrix-tpl="1">${tplOptions}</select>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
        <button type="button" class="btn sm" data-rec-action="open-compare" data-template-id="${esc(tpl.id)}" ${tplRecipes.length < 2 ? 'disabled title="Create at least 2 records to compare"' : ''}>Compare 2 Versions</button>
        <button type="button" class="btn sm" data-rec-action="export-records-csv" data-template-id="${esc(tpl.id)}">Export Records CSV</button>
        <button type="button" class="btn sm primary" data-rec-action="open-import-csv" data-template-id="${esc(tpl.id)}" ${engDisabled}>Import Records CSV</button>
      </div>
    </div>
  `;

  if (!tplRecipes.length) {
    return `
      ${toolbarHtml}
      <div class="panel">
        <div class="panel-body">
          <div class="mod-rec-empty">
            Template <strong>${esc(tpl.name)}</strong> has no data records yet. Create a recipe or use <strong>Import Records CSV</strong>.
          </div>
        </div>
      </div>
    `;
  }

  const headerCols = tplRecipes.map((r) => {
    const isActive = tpl.activeRecipeId === r.id;
    return `
      <th style="min-width:155px;vertical-align:top;">
        <div style="display:flex;flex-direction:column;gap:4px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:4px;">
            <span style="font-weight:700;color:var(--text-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${esc(r.name)}">${esc(r.name)}</span>
            <span class="chip ${statusChipClass(r.status)}" style="font-size:9px;padding:1px 5px;">v${esc(r.version)} ${esc(r.status)}</span>
          </div>
          ${r.code ? `<span class="mono" style="font-size:10px;color:var(--text-muted);">${esc(r.code)}${isActive ? ' · ACTIVE' : ''}</span>` : (isActive ? `<span class="mono" style="font-size:10px;color:var(--status-ok);">ACTIVE ON PLC</span>` : '')}
          <div style="display:flex;gap:4px;margin-top:2px;">
            <button type="button" class="btn sm" style="height:22px;padding:0 6px;font-size:10px;" data-rec-action="open-scale" data-recipe-id="${esc(r.id)}">Scale</button>
            <button type="button" class="btn sm primary" style="height:22px;padding:0 6px;font-size:10px;" data-rec-action="quick-download" data-recipe-id="${esc(r.id)}" ${opDisabled}>Download</button>
          </div>
        </div>
      </th>
    `;
  }).join('');

  const bodyRows = tpl.parameters.map((p) => {
    const live = liveTagMap instanceof Map ? liveTagMap.get(p.tagName) : liveTagMap?.[p.tagName];
    const liveQuality = String(live?.quality || 'DISCONNECTED').toUpperCase();
    const liveVal = live?.value;

    const recordCells = tplRecipes.map((r) => {
      const val = r.valuesMap?.[p.paramKey];
      const differs = liveQuality === 'GOOD' && valuesDiffer(val, liveVal, p.dataType, p.tolerance);
      const cellBg = differs ? 'background:var(--status-warn-bg, rgba(245,158,11,0.12));' : '';
      return `
        <td class="mono" style="${cellBg}white-space:nowrap;">
          ${esc(fmtVal(val))}${p.unit ? ` <span style="color:var(--text-muted);font-size:10px;">${esc(p.unit)}</span>` : ''}
        </td>
      `;
    }).join('');

    return `
      <tr>
        <td style="min-width:170px;position:sticky;left:0;background:var(--bg-panel);z-index:1;">
          <div style="font-weight:600;color:var(--text-primary);">${esc(p.label)}</div>
          <div class="mono" style="font-size:10px;color:var(--text-muted);">${esc(p.tagName)} · ${esc(fmtLimits(p.minValue, p.maxValue, p.tolerance))}</div>
        </td>
        <td class="mono" style="min-width:120px;background:var(--bg-elevated);white-space:nowrap;">
          <span style="font-weight:700;">${esc(fmtVal(liveVal))}</span>
          ${p.unit ? `<span style="color:var(--text-muted);font-size:10px;"> ${esc(p.unit)}</span>` : ''}
          <div><span class="chip ${statusChipClass(liveQuality)}" style="font-size:9px;padding:0 4px;">${esc(liveQuality)}</span></div>
        </td>
        ${recordCells}
      </tr>
    `;
  }).join('');

  return `
    ${toolbarHtml}
    <div class="panel">
      <div class="panel-head">
        <span class="panel-title">Data-Record Matrix — ${esc(tpl.name)}</span>
        <span class="mono" style="font-size:11px;color:var(--text-muted);">${tpl.parameters.length} parameter(s) · ${tplRecipes.length} record(s) · Highlighted cells differ from live PLC</span>
      </div>
      <div style="overflow-x:auto;">
        <table class="data-table compact mod-rec-table" style="width:100%;">
          <thead>
            <tr>
              <th style="min-width:170px;position:sticky;left:0;background:var(--bg-elevated);z-index:2;">Entry Name / Tag</th>
              <th style="min-width:120px;background:var(--bg-elevated);">Live Value</th>
              ${headerCols}
            </tr>
          </thead>
          <tbody>
            ${bodyRows}
          </tbody>
        </table>
      </div>
    </div>
  `;
}
