// Pure HTML renderer for the side-by-side Recipe/Version Comparison modal.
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
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '—';
  const s = String(value);
  return s === '' ? '""' : s;
}

export function renderCompareModalHtml({ modal, templates = [], recipes = [] } = {}) {
  const tplId = modal.templateId || templates[0]?.id || '';
  const tplRecipes = recipes
    .filter((r) => !tplId || r.templateId === tplId)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) || (b.version - a.version));

  const tplOptions = templates
    .map((t) => `<option value="${esc(t.id)}"${t.id === tplId ? ' selected' : ''}>${esc(t.name)}</option>`)
    .join('');

  const leftOptions = tplRecipes
    .map((r) => `<option value="${esc(r.id)}"${r.id === modal.leftRecipeId ? ' selected' : ''}>${esc(r.name)} (v${esc(r.version)} · ${esc(r.status)})</option>`)
    .join('');

  const rightOptions = tplRecipes
    .map((r) => `<option value="${esc(r.id)}"${r.id === modal.rightRecipeId ? ' selected' : ''}>${esc(r.name)} (v${esc(r.version)} · ${esc(r.status)})</option>`)
    .join('');

  const diff = modal.diff;
  const changedOnly = Boolean(modal.changedOnly);
  let tableHtml = '';

  if (modal.loading) {
    tableHtml = `<div class="mod-rec-empty">Comparing selected recipe versions...</div>`;
  } else if (diff && Array.isArray(diff.items)) {
    const visibleItems = changedOnly ? diff.items.filter((it) => it.changed) : diff.items;
    const rows = visibleItems.length === 0
      ? `<tr><td colspan="6" style="text-align:center;padding:16px;color:var(--text-muted);">No differences found between selected versions.</td></tr>`
      : visibleItems.map((it) => {
          const deltaText = it.delta === null || it.delta === undefined
            ? '—'
            : `${it.delta > 0 ? '+' : ''}${it.delta}${it.pctDelta !== null && it.pctDelta !== undefined ? ` (${it.pctDelta > 0 ? '+' : ''}${it.pctDelta}%)` : ''}`;
          return `
            <tr style="${it.changed ? 'background:var(--status-warn-bg, rgba(245,158,11,0.10));' : ''}">
              <td><strong>${esc(it.label)}</strong><div class="mono" style="font-size:10px;color:var(--text-muted);">${esc(it.tagName)}</div></td>
              <td class="mono">${esc(fmtVal(it.leftValue))}${it.unit ? ` ${esc(it.unit)}` : ''}</td>
              <td class="mono">${esc(fmtVal(it.rightValue))}${it.unit ? ` ${esc(it.unit)}` : ''}</td>
              <td class="mono">${esc(deltaText)}</td>
              <td><span class="chip ${it.changed ? 'warn' : 'ok'}">${it.changed ? 'CHANGED' : 'IDENTICAL'}</span></td>
            </tr>
          `;
        }).join('');

    tableHtml = `
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <span class="chip">${diff.summary.totalParams} params</span>
          <span class="chip ok">${diff.summary.identicalCount} identical</span>
          <span class="chip ${diff.summary.changedCount > 0 ? 'warn' : 'ok'}">${diff.summary.changedCount} changed</span>
        </div>
        <label style="display:inline-flex;align-items:center;gap:6px;font-size:11.5px;cursor:pointer;">
          <input type="checkbox" data-rec-compare-changed-only="1"${changedOnly ? ' checked' : ''} />
          Show changed only
        </label>
      </div>
      <div style="max-height:360px;overflow:auto;">
        <table class="data-table compact mod-rec-table">
          <thead>
            <tr>
              <th>Parameter</th>
              <th>Left: ${esc(diff.left.name)} v${esc(diff.left.version)}</th>
              <th>Right: ${esc(diff.right.name)} v${esc(diff.right.version)}</th>
              <th>Delta</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  } else {
    tableHtml = `<div class="mod-rec-empty">Select two recipes from the same template and click <strong>Compare</strong>.</div>`;
  }

  return {
    title: 'Compare Recipes / Versions',
    bodyHtml: `
      <div class="mod-rec-toolbar" style="margin-bottom:10px;">
        <div class="mod-rec-field" style="min-width:160px;flex:1 1 160px;">
          <label for="recCmpTpl">Template</label>
          <select class="tb-select" id="recCmpTpl" data-rec-compare-tpl="1">${tplOptions}</select>
        </div>
        <div class="mod-rec-field" style="min-width:180px;flex:1 1 180px;">
          <label for="recCmpLeft">Left Recipe (Baseline)</label>
          <select class="tb-select" id="recCmpLeft" data-rec-compare-left="1">${leftOptions}</select>
        </div>
        <div class="mod-rec-field" style="min-width:180px;flex:1 1 180px;">
          <label for="recCmpRight">Right Recipe (Candidate)</label>
          <select class="tb-select" id="recCmpRight" data-rec-compare-right="1">${rightOptions}</select>
        </div>
        <button type="button" class="btn sm primary" data-rec-action="run-compare" ${tplRecipes.length < 2 ? 'disabled' : ''}>Compare</button>
      </div>
      ${tableHtml}
    `,
    footerHtml: `
      <button type="button" class="btn sm" data-rec-action="close-modal">Close</button>
    `,
  };
}
