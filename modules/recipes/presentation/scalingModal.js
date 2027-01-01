// Pure HTML renderer for the Batch / Formula Scaling modal.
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
  return String(value);
}

export function renderScalingModalHtml({ modal, canEngineer = false, canOperate = false } = {}) {
  const recipe = modal.recipe || {};
  const template = modal.template || { parameters: [] };
  const form = modal.form || {};
  const selectedSet = new Set(Array.isArray(form.scalableParamKeys) ? form.scalableParamKeys : []);

  const baseNum = Number(form.baseBatchSize);
  const targetNum = Number(form.targetBatchSize);
  const previewFactor = Number.isFinite(baseNum) && baseNum > 0 && Number.isFinite(targetNum) && targetNum > 0
    ? Number((targetNum / baseNum).toFixed(6))
    : null;

  const paramCheckboxes = (template.parameters || [])
    .filter((p) => p.dataType === 'number' || p.dataType === 'integer')
    .map((p) => `
      <label style="display:inline-flex;align-items:center;gap:5px;font-size:11px;padding:3px 7px;border:1px solid var(--border-subtle);border-radius:var(--radius-xs);background:var(--bg-input);cursor:pointer;">
        <input type="checkbox" data-rec-scale-param="${esc(p.paramKey)}"${selectedSet.has(p.paramKey) ? ' checked' : ''} />
        <span>${esc(p.label)}</span>
      </label>
    `)
    .join('');

  const preview = modal.preview?.scaling || null;
  let tableHtml = `<div class="mod-rec-empty">Enter batch sizes and click <strong>Preview Scale</strong> to verify limits before saving or downloading.</div>`;

  if (preview && Array.isArray(preview.items)) {
    const rows = preview.items.map((it) => {
      const chip = it.outOfBounds
        ? `<span class="chip crit">OUT OF BOUNDS</span>`
        : (it.scaled ? `<span class="chip ok">SCALED</span>` : `<span class="chip">FIXED</span>`);
      return `
        <tr>
          <td><strong>${esc(it.label)}</strong><div class="mono" style="font-size:10px;color:var(--text-muted);">${esc(it.tagName)}</div></td>
          <td class="mono">${esc(fmtVal(it.originalValue))}${it.unit ? ` ${esc(it.unit)}` : ''}</td>
          <td class="mono" style="font-weight:700;">${esc(fmtVal(it.scaledValue))}${it.unit ? ` ${esc(it.unit)}` : ''}</td>
          <td>${chip}${it.error ? `<div style="font-size:10px;color:var(--status-crit,#b91c1c);">${esc(it.error)}</div>` : ''}</td>
        </tr>
      `;
    }).join('');

    tableHtml = `
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;flex-wrap:wrap;">
        <span class="chip ${preview.ok ? 'ok' : 'crit'}">${preview.ok ? 'ALL BOUNDS OK' : 'LIMITS EXCEEDED'}</span>
        <span class="mono" style="font-size:11px;color:var(--text-muted);">Factor: x${esc(preview.scaleFactor)}</span>
      </div>
      <div style="max-height:260px;overflow:auto;">
        <table class="data-table compact mod-rec-table">
          <thead>
            <tr>
              <th>Parameter</th>
              <th>Original</th>
              <th>Scaled Target</th>
              <th>Validation</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  }

  const canApply = Boolean(preview?.ok);
  const saveDisabled = !canEngineer || !canApply ? `disabled title="${!canEngineer ? 'Requires Engineer or Admin role' : 'Run a valid Preview Scale first'}"` : '';
  const dlDisabled = !canOperate || !canApply ? `disabled title="${!canOperate ? 'Requires Operator, Engineer, or Admin role' : 'Run a valid Preview Scale first'}"` : '';

  return {
    title: `Scale Batch — ${recipe.name || 'Recipe'} v${recipe.version ?? 1}`,
    bodyHtml: `
      <div class="mod-rec-toolbar" style="margin-bottom:10px;">
        <div class="mod-rec-field" style="width:130px;">
          <label for="recScaleBase">Base Batch Size</label>
          <input class="tb-input mono" id="recScaleBase" type="number" step="any" min="0.0001" value="${esc(form.baseBatchSize ?? '100')}" data-rec-scale-field="baseBatchSize" />
        </div>
        <div class="mod-rec-field" style="width:130px;">
          <label for="recScaleTarget">Target Batch Size</label>
          <input class="tb-input mono" id="recScaleTarget" type="number" step="any" min="0.0001" value="${esc(form.targetBatchSize ?? '100')}" data-rec-scale-field="targetBatchSize" />
        </div>
        <div class="mod-rec-field" style="width:130px;">
          <label>Scale Factor</label>
          <div class="mono" style="height:29px;line-height:29px;font-weight:700;color:var(--flow-cyan);">${previewFactor !== null ? `x${esc(previewFactor)}` : '—'}</div>
        </div>
        <div class="mod-rec-field" style="flex:1 1 160px;min-width:150px;">
          <label for="recScaleBatchCode">Batch Code (for Download)</label>
          <input class="tb-input mono" id="recScaleBatchCode" type="text" placeholder="BATCH-SCALED-01" value="${esc(form.batchCode || '')}" data-rec-scale-field="batchCode" />
        </div>
        <button type="button" class="btn sm primary" data-rec-action="run-scale-preview">Preview Scale</button>
      </div>
      <div style="margin-bottom:10px;">
        <div style="font-size:10px;font-weight:700;text-transform:uppercase;color:var(--text-muted);margin-bottom:4px;">Scalable Parameters (unchecked stay constant)</div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;">${paramCheckboxes || '<span style="font-size:11px;color:var(--text-muted);">No numeric parameters in template.</span>'}</div>
      </div>
      <div class="mod-rec-field" style="margin-bottom:10px;">
        <label for="recScaleName">New Draft Name (optional when saving)</label>
        <input class="tb-input" id="recScaleName" type="text" placeholder="${esc(`${recipe.name || 'Recipe'} (Scaled)`)}" value="${esc(form.name || '')}" data-rec-scale-field="name" />
      </div>
      ${tableHtml}
    `,
    footerHtml: `
      <button type="button" class="btn sm" data-rec-action="close-modal">Cancel</button>
      <button type="button" class="btn sm" data-rec-action="save-scaled-draft" ${saveDisabled}>Save Scaled Draft</button>
      <button type="button" class="btn sm primary" data-rec-action="download-scaled" ${dlDisabled}>Download Scaled to PLC</button>
    `,
  };
}
