// Pure HTML renderers for WinCC PLC Handshake config modal, Bulk CSV import modal,
// and Rollback confirmation modal. Zero DOM mutation, zero inline onclick handlers.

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

function buildTagOptions(tags, selected, emptyLabel = '— None —') {
  const opts = [`<option value="">${esc(emptyLabel)}</option>`];
  for (let i = 0; i < tags.length; i++) {
    const t = tags[i];
    const sel = t.tag === selected ? ' selected' : '';
    opts.push(`<option value="${esc(t.tag)}"${sel}>${esc(t.tag)} (${esc(t.deviceName || t.deviceId || 'PLC')})</option>`);
  }
  return opts.join('');
}

export function renderHandshakeModalHtml({ modal, writableTags = [], allTags = [], canEngineer = false } = {}) {
  const f = modal.form || {};
  const readableTags = allTags.filter((t) => String(t.access || '').toLowerCase() !== 'write');
  const ro = canEngineer ? '' : 'disabled';

  return {
    title: `PLC Coordination / Handshake — ${modal.templateName || 'Template'}`,
    bodyHtml: `
      <div style="font-size:11.5px;color:var(--text-secondary);margin-bottom:10px;">
        Coordinated PLC handshake protocol: after all recipe setpoints verify, the runtime writes <strong>Data Record Number</strong>, pulses <strong>Job Trigger</strong>, polls <strong>Ack</strong> / <strong>Error</strong> until acknowledged, then resets the trigger.
      </div>
      <label style="display:inline-flex;align-items:center;gap:8px;font-weight:600;margin-bottom:10px;cursor:pointer;">
        <input type="checkbox" data-rec-hs-field="enabled"${f.enabled ? ' checked' : ''} ${ro} />
        Enable PLC Handshake after verified downloads
      </label>
      <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;">
        <div class="mod-rec-field">
          <label for="recHsDrn">Data Record Number Tag (optional)</label>
          <select class="tb-select" id="recHsDrn" data-rec-hs-field="dataRecordNumberTag" ${ro}>${buildTagOptions(writableTags, f.dataRecordNumberTag, '— Optional —')}</select>
        </div>
        <div class="mod-rec-field">
          <label for="recHsTrig">Job Trigger Tag (required)</label>
          <select class="tb-select" id="recHsTrig" data-rec-hs-field="jobTriggerTag" ${ro}>${buildTagOptions(writableTags, f.jobTriggerTag, '— Select tag —')}</select>
        </div>
        <div class="mod-rec-field">
          <label for="recHsTrigVal">Job Trigger Value</label>
          <input class="tb-input mono" id="recHsTrigVal" type="text" value="${esc(f.jobTriggerValue ?? 1)}" data-rec-hs-field="jobTriggerValue" ${ro} />
        </div>
        <div class="mod-rec-field">
          <label for="recHsAck">Ack Tag (required)</label>
          <select class="tb-select" id="recHsAck" data-rec-hs-field="ackTag" ${ro}>${buildTagOptions(readableTags, f.ackTag, '— Select tag —')}</select>
        </div>
        <div class="mod-rec-field">
          <label for="recHsAckVal">Expected Ack Value</label>
          <input class="tb-input mono" id="recHsAckVal" type="text" value="${esc(f.ackExpectedValue ?? 1)}" data-rec-hs-field="ackExpectedValue" ${ro} />
        </div>
        <div class="mod-rec-field">
          <label for="recHsErr">PLC Error Tag (optional)</label>
          <select class="tb-select" id="recHsErr" data-rec-hs-field="errorTag" ${ro}>${buildTagOptions(readableTags, f.errorTag, '— Optional —')}</select>
        </div>
        <div class="mod-rec-field">
          <label for="recHsTimeout">Timeout (ms, 500–60000)</label>
          <input class="tb-input mono" id="recHsTimeout" type="number" min="500" max="60000" value="${esc(f.timeoutMs ?? 5000)}" data-rec-hs-field="timeoutMs" ${ro} />
        </div>
        <div class="mod-rec-field">
          <label for="recHsPoll">Poll Interval (ms, 100–2000)</label>
          <input class="tb-input mono" id="recHsPoll" type="number" min="100" max="2000" value="${esc(f.pollIntervalMs ?? 200)}" data-rec-hs-field="pollIntervalMs" ${ro} />
        </div>
      </div>
      <label style="display:inline-flex;align-items:center;gap:8px;margin-top:10px;font-size:11.5px;cursor:pointer;">
        <input type="checkbox" data-rec-hs-field="resetTriggerAfterAck"${f.resetTriggerAfterAck !== false ? ' checked' : ''} ${ro} />
        Reset Job Trigger to 0 / false after handshake completes
      </label>
    `,
    footerHtml: `
      <button type="button" class="btn sm" data-rec-action="close-modal">Close</button>
      <button type="button" class="btn sm primary" data-rec-action="save-handshake" ${ro}>Save Handshake Config</button>
    `,
  };
}

export function renderBulkCsvModalHtml({ modal, canEngineer = false } = {}) {
  const preview = modal.preview || null;
  const ro = canEngineer ? '' : 'disabled';

  let previewHtml = '';
  if (preview) {
    const rows = (preview.previewRows || []).slice(0, 25).map((r) => `
      <tr>
        <td class="mono">${esc(r.rowNumber)}</td>
        <td>${esc(r.name || '—')}</td>
        <td class="mono">${esc(r.code || '—')}</td>
        <td><span class="chip ${r.ok ? 'ok' : 'crit'}">${r.ok ? 'VALID' : 'ERROR'}</span></td>
        <td style="font-size:11px;color:var(--text-secondary);">${r.ok ? `${esc(r.valueCount)} value(s)` : esc((r.errors || []).join(' '))}</td>
      </tr>
    `).join('');

    previewHtml = `
      <div style="margin-top:10px;">
        <div style="display:flex;gap:8px;margin-bottom:6px;flex-wrap:wrap;">
          <span class="chip ok">${esc(preview.validCount ?? 0)} valid</span>
          <span class="chip ${(preview.errorCount ?? 0) > 0 ? 'crit' : 'ok'}">${esc(preview.errorCount ?? 0)} error(s)</span>
        </div>
        <div style="max-height:200px;overflow:auto;">
          <table class="data-table compact mod-rec-table">
            <thead><tr><th>Row</th><th>Recipe Name</th><th>Code</th><th>Status</th><th>Detail</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </div>
    `;
  }

  return {
    title: `Bulk Import CSV Data Records — ${modal.templateName || 'Template'}`,
    bodyHtml: `
      <div style="font-size:11.5px;color:var(--text-secondary);margin-bottom:8px;">
        Paste CSV content with columns <code>RecipeName,Code,Description,Notes,&lt;paramKey&gt;...</code>. Imported records are always created as new <strong>DRAFT</strong> versions.
      </div>
      <div class="mod-rec-field">
        <label for="recBulkCsvFile">Load CSV File (optional)</label>
        <input type="file" id="recBulkCsvFile" accept=".csv,text/csv" data-rec-csv-file="1" ${ro} />
      </div>
      <div class="mod-rec-field" style="margin-top:8px;">
        <label for="recBulkCsvText">CSV Content</label>
        <textarea class="tb-input mono" id="recBulkCsvText" rows="7" style="height:auto;padding:8px;" placeholder="RecipeName,Code,Element_1,Element_2&#10;DataRecord_01,REC-01,100,50" data-rec-csv-text="1" ${ro}>${esc(modal.csvText || '')}</textarea>
      </div>
      ${previewHtml}
    `,
    footerHtml: `
      <button type="button" class="btn sm" data-rec-action="close-modal">Cancel</button>
      <button type="button" class="btn sm" data-rec-action="validate-bulk-csv" ${ro}>Validate (Dry Run)</button>
      <button type="button" class="btn sm primary" data-rec-action="commit-bulk-csv" ${!canEngineer ? 'disabled' : ''}>Import All as Drafts</button>
    `,
  };
}

export function renderRollbackModalHtml({ modal } = {}) {
  const exec = modal.execution || {};
  const steps = Array.isArray(exec.steps)
    ? exec.steps
        .filter((s) => s.writtenValue !== null && s.writtenValue !== undefined && s.previousValue !== null && s.previousValue !== undefined)
        .sort((a, b) => Number(b.stepOrder ?? 0) - Number(a.stepOrder ?? 0))
    : [];

  const rowsHtml = steps.length === 0
    ? `<tr><td colspan="4" style="text-align:center;padding:12px;color:var(--text-muted);">No restorable steps found.</td></tr>`
    : steps.map((s) => `
        <tr>
          <td class="mono">#${esc(s.stepOrder)}</td>
          <td><strong>${esc(s.paramKey)}</strong><div class="mono" style="font-size:10px;color:var(--text-muted);">${esc(s.tagName)}</div></td>
          <td class="mono">${esc(fmtVal(s.writtenValue))}</td>
          <td class="mono" style="font-weight:700;color:var(--flow-cyan);">${esc(fmtVal(s.previousValue))}</td>
        </tr>
      `).join('');

  return {
    title: `Confirm Rollback — ${exec.recipeName || 'Recipe'} v${exec.recipeVersion ?? 1}`,
    bodyHtml: `
      <div style="font-size:11.5px;color:var(--text-secondary);margin-bottom:10px;">
        This will restore the previously captured live PLC setpoints in <strong>reverse step order (LIFO)</strong> while enforcing safety interlocks and critical alarm checks.
      </div>
      <div style="max-height:240px;overflow:auto;">
        <table class="data-table compact mod-rec-table">
          <thead>
            <tr><th>Step</th><th>Parameter / Tag</th><th>Written Value</th><th>Restore To</th></tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn sm" data-rec-action="close-modal">Cancel</button>
      <button type="button" class="btn sm primary" data-rec-action="confirm-rollback" ${steps.length === 0 ? 'disabled' : ''}>Rollback to Previous Values</button>
    `,
  };
}
