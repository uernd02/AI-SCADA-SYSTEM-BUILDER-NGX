// Pure browser presentation helpers for Dynamic Alarm Report Builder (Auto / Manual columns + templates).
// Strictly .js ES module for Standalone Runtime parity. Zero inline onclick=, zero host store imports.

export const REPORT_FIELD_CATALOG = Object.freeze([
  Object.freeze({ key: 'raisedAtUtc', defaultLabel: 'Raised', defaultVisible: true }),
  Object.freeze({ key: 'clearedAtUtc', defaultLabel: 'Cleared', defaultVisible: true }),
  Object.freeze({ key: 'duration', defaultLabel: 'Duration', defaultVisible: true }),
  Object.freeze({ key: 'priority', defaultLabel: 'Priority', defaultVisible: true }),
  Object.freeze({ key: 'alarmType', defaultLabel: 'Alarm Type', defaultVisible: true }),
  Object.freeze({ key: 'alarmClass', defaultLabel: 'Alarm Class', defaultVisible: true }),
  Object.freeze({ key: 'state', defaultLabel: 'State', defaultVisible: true }),
  Object.freeze({ key: 'alarmName', defaultLabel: 'Alarm Name', defaultVisible: true }),
  Object.freeze({ key: 'tagName', defaultLabel: 'Tag Name', defaultVisible: true }),
  Object.freeze({ key: 'device', defaultLabel: 'Device', defaultVisible: true }),
  Object.freeze({ key: 'triggerValue', defaultLabel: 'Trigger Value', defaultVisible: true }),
  Object.freeze({ key: 'condition', defaultLabel: 'Condition', defaultVisible: true }),
  Object.freeze({ key: 'ackAtUtc', defaultLabel: 'Ack Time', defaultVisible: false }),
  Object.freeze({ key: 'ackBy', defaultLabel: 'Ack By', defaultVisible: false }),
  Object.freeze({ key: 'ackComment', defaultLabel: 'Ack Comment', defaultVisible: true }),
  Object.freeze({ key: 'shelvedUntilUtc', defaultLabel: 'Shelved Until', defaultVisible: false }),
  Object.freeze({ key: 'shelveComment', defaultLabel: 'Shelve Comment', defaultVisible: false }),
  Object.freeze({ key: 'eventId', defaultLabel: 'Event ID', defaultVisible: false }),
]);

function escHtml(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function getDefaultManualReportColumns() {
  return REPORT_FIELD_CATALOG
    .filter((f) => f.defaultVisible)
    .map((f) => ({
      key: f.key,
      label: f.defaultLabel,
      kind: 'field',
      defaultValue: '',
    }));
}

export function renderDynamicReportPanelHtml({
  mode = 'auto',
  columns = [],
  templates = [],
  selectedTemplateId = '',
  templateNameInput = '',
  error = '',
  busy = false,
} = {}) {
  const isManual = String(mode || 'auto').toLowerCase() === 'manual';
  const activeCols = Array.isArray(columns) && columns.length ? columns : getDefaultManualReportColumns();
  const activeKeySet = new Set(activeCols.map((c) => c.key));
  const dis = busy ? 'disabled' : '';

  const modeBar = `
    <div class="alm-dyn-bar">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <span class="alm-report-title-label">Report Layout</span>
        <div class="seg-group" role="tablist" aria-label="Alarm Report Column Mode">
          <button type="button" class="seg-btn${!isManual ? ' active' : ''}" data-alm-rep-mode="auto" ${dis}>Auto</button>
          <button type="button" class="seg-btn${isManual ? ' active' : ''}" data-alm-rep-mode="manual" ${dis}>Manual</button>
        </div>
        ${isManual
          ? `<span class="chip cyan">${activeCols.length} column(s) selected</span>`
          : '<span style="font-size:11px;color:var(--text-muted);">Standard column layout — switch to Manual to pick, rename, reorder columns or add sign-off fields.</span>'}
      </div>
      ${isManual && selectedTemplateId ? '<span class="chip ok">Template Loaded</span>' : ''}
    </div>
  `;

  if (!isManual) {
    return modeBar;
  }

  const tplList = Array.isArray(templates) ? templates : [];
  const tplOpts = [
    `<option value=""${!selectedTemplateId ? ' selected' : ''}>— Custom / Unsaved —</option>`,
    ...tplList.map(
      (t) => `<option value="${escHtml(t.id)}"${String(selectedTemplateId) === String(t.id) ? ' selected' : ''}>${escHtml(t.name)} (${Array.isArray(t.columns) ? t.columns.length : 0} cols)</option>`
    ),
  ].join('');

  const fieldPillsHtml = REPORT_FIELD_CATALOG.map((f) => {
    const active = activeKeySet.has(f.key);
    return `<button type="button" class="alm-dyn-pill${active ? ' active' : ''}" data-alm-col-toggle="${escHtml(f.key)}" aria-pressed="${active ? 'true' : 'false'}" ${dis}>${active ? '✓ ' : '+ '}${escHtml(f.defaultLabel)}</button>`;
  }).join('');

  const selectedRowsHtml = activeCols.map((col, idx) => {
    const isBlank = col.kind === 'blank' || String(col.key || '').startsWith('blank_');
    const sourceMeta = isBlank
      ? '<span class="chip warn">Blank Sign-Off</span>'
      : `<span class="chip">${escHtml(REPORT_FIELD_CATALOG.find((f) => f.key === col.key)?.defaultLabel || col.key)}</span>`;
    return `
      <tr>
        <td class="num" style="width:32px;color:var(--text-muted);">${idx + 1}</td>
        <td style="width:140px;">${sourceMeta}</td>
        <td>
          <input
            type="text"
            class="input"
            style="height:25px;width:100%;"
            maxlength="50"
            value="${escHtml(col.label)}"
            data-alm-col-label="${escHtml(col.key)}"
            aria-label="Custom column header for ${escHtml(col.key)}"
            placeholder="Custom header name…"
            ${dis}
          />
        </td>
        <td style="width:76px;text-align:center;">
          <div style="display:inline-flex;gap:3px;">
            <button type="button" class="btn sm" style="padding:0 6px;height:24px;" data-alm-col-up="${escHtml(col.key)}" ${idx === 0 || busy ? 'disabled' : ''} title="Move column left / up" aria-label="Move up">↑</button>
            <button type="button" class="btn sm" style="padding:0 6px;height:24px;" data-alm-col-down="${escHtml(col.key)}" ${idx === activeCols.length - 1 || busy ? 'disabled' : ''} title="Move column right / down" aria-label="Move down">↓</button>
          </div>
        </td>
        <td style="width:52px;text-align:center;">
          <button type="button" class="btn sm" style="padding:0 7px;height:24px;" data-alm-col-remove="${escHtml(col.key)}" ${activeCols.length <= 1 || busy ? 'disabled' : ''} title="Remove column from report" aria-label="Remove column">×</button>
        </td>
      </tr>
    `;
  }).join('');

  return `
    ${modeBar}
    <div class="alm-dyn-panel">
      ${error ? `<div class="alm-feedback err show" style="margin-bottom:8px;">${escHtml(error)}</div>` : ''}

      <div class="alm-dyn-tpl-row">
        <div class="alm-field" style="min-width:180px;flex:0 1 220px;">
          <label>Saved Template</label>
          <select class="tb-select" data-alm-tpl-select ${dis}>${tplOpts}</select>
        </div>
        <div class="alm-field" style="min-width:160px;flex:1 1 200px;">
          <label>Template Name</label>
          <input type="text" class="input" maxlength="60" placeholder="e.g. Shift Handover PDF" value="${escHtml(templateNameInput)}" data-alm-tpl-name ${dis} />
        </div>
        <div style="display:flex;align-items:flex-end;gap:5px;flex-wrap:wrap;">
          <button type="button" class="btn primary sm" style="height:28px;" data-alm-tpl-save ${dis}>Save Template</button>
          <button type="button" class="btn crit sm" style="height:28px;" data-alm-tpl-del ${!selectedTemplateId || busy ? 'disabled' : ''}>Delete</button>
          <button type="button" class="btn sm" style="height:28px;" data-alm-tpl-reset ${dis}>Reset Default</button>
        </div>
      </div>

      <div style="margin-top:8px;">
        <div class="alm-dyn-subhead">Toggle Alarm Fields</div>
        <div class="alm-dyn-fields">${fieldPillsHtml}</div>
      </div>

      <div class="alm-dyn-blank-row">
        <input type="text" class="input" style="height:26px;max-width:260px;" maxlength="50" placeholder="Add blank column (e.g. Remarks, Verified By)…" data-alm-blank-col-name ${dis} />
        <button type="button" class="btn sm" style="height:26px;" data-alm-blank-col-add ${dis}>+ Add Column</button>
      </div>

      <div style="margin-top:8px;">
        <div class="alm-dyn-subhead">Selected Report Columns &amp; Custom Header Names (Preview + CSV / Excel / PDF)</div>
        <div class="table-wrap" style="max-height:220px;overflow-y:auto;">
          <table class="data-table compact alm-dyn-col-table">
            <thead>
              <tr>
                <th style="width:32px;">#</th>
                <th style="width:140px;">Source Field</th>
                <th>Custom Column Header</th>
                <th style="width:76px;text-align:center;">Order</th>
                <th style="width:52px;text-align:center;">Remove</th>
              </tr>
            </thead>
            <tbody>${selectedRowsHtml}</tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

export function renderDynamicPreviewHeaderHtml({ mode = 'auto', columns = [] } = {}) {
  const isManual = String(mode || 'auto').toLowerCase() === 'manual';
  if (!isManual) {
    return `
      <tr>
        <th>Raised</th>
        <th>Cleared</th>
        <th class="num-col">Duration</th>
        <th>Priority</th>
        <th>Type</th>
        <th>Class</th>
        <th>State</th>
        <th>Alarm Name</th>
        <th>Tag Name</th>
        <th>Device</th>
        <th class="num-col">Trigger vs Cond</th>
        <th>Ack / Audit Comment</th>
      </tr>
    `;
  }

  const activeCols = Array.isArray(columns) && columns.length ? columns : getDefaultManualReportColumns();
  return `<tr>${activeCols.map((c) => `<th>${escHtml(c.label || c.key)}</th>`).join('')}</tr>`;
}

export function renderDynamicPreviewRowsHtml({
  events = [],
  mode = 'auto',
  columns = [],
  alarmClasses = [],
  formatDateTime,
  formatDuration,
  renderPriorityChip,
  renderAlarmTypeChip,
  renderAlarmClassChip,
  stateChip,
} = {}) {
  const isManual = String(mode || 'auto').toLowerCase() === 'manual';
  const activeCols = isManual
    ? (Array.isArray(columns) && columns.length ? columns : getDefaultManualReportColumns())
    : null;
  const colCount = isManual ? activeCols.length : 12;

  if (!Array.isArray(events) || events.length === 0) {
    return `<tr><td colspan="${colCount}"><div class="alm-empty">No alarm events match the current report filter.</div></td></tr>`;
  }

  if (!isManual) {
    return events.map((ev) => {
      const auditStr = ev.ackBy
        ? `${ev.ackBy}: ${ev.ackComment || ''}`
        : (ev.shelveComment ? `Shelve: ${ev.shelveComment}` : '—');
      return `
        <tr>
          <td class="ts">${escHtml(formatDateTime(ev.raisedAtMs))}</td>
          <td class="ts">${escHtml(formatDateTime(ev.clearedAtMs))}</td>
          <td class="num-col num">${escHtml(formatDuration(ev.raisedAtMs, ev.clearedAtMs))}</td>
          <td>${renderPriorityChip(ev.priority || ev.severity)}</td>
          <td>${renderAlarmTypeChip(ev.alarmType)}</td>
          <td>${renderAlarmClassChip({ alarmClass: ev.alarmClass, alarmClassName: ev.alarmClassName, alarmClassColor: ev.alarmClassColor, classes: alarmClasses })}</td>
          <td>${stateChip(ev.state, ev.shelvedUntilMs)}</td>
          <td>${escHtml(ev.alarmName || ev.ruleName)}</td>
          <td><code>${escHtml(ev.tagName)}</code></td>
          <td>${escHtml(ev.deviceName || '—')}</td>
          <td class="num-col num">${escHtml(ev.triggerValue ?? '—')} (${escHtml(ev.thresholdText || '')})</td>
          <td><div class="alm-audit-note" title="${escHtml(auditStr)}">${escHtml(auditStr)}</div></td>
        </tr>
      `;
    }).join('');
  }

  return events.map((ev) => {
    const cells = activeCols.map((col) => {
      const isBlank = col.kind === 'blank' || String(col.key || '').startsWith('blank_');
      if (isBlank) {
        return `<td style="color:var(--text-muted);">${escHtml(col.defaultValue || '—')}</td>`;
      }
      switch (col.key) {
        case 'raisedAtUtc':
          return `<td class="ts">${escHtml(formatDateTime(ev.raisedAtMs))}</td>`;
        case 'clearedAtUtc':
          return `<td class="ts">${escHtml(formatDateTime(ev.clearedAtMs))}</td>`;
        case 'duration':
          return `<td class="num">${escHtml(formatDuration(ev.raisedAtMs, ev.clearedAtMs))}</td>`;
        case 'priority':
          return `<td>${renderPriorityChip(ev.priority || ev.severity)}</td>`;
        case 'alarmType':
          return `<td>${renderAlarmTypeChip(ev.alarmType)}</td>`;
        case 'alarmClass':
          return `<td>${renderAlarmClassChip({ alarmClass: ev.alarmClass, alarmClassName: ev.alarmClassName, alarmClassColor: ev.alarmClassColor, classes: alarmClasses })}</td>`;
        case 'state':
          return `<td>${stateChip(ev.state, ev.shelvedUntilMs)}</td>`;
        case 'alarmName':
          return `<td>${escHtml(ev.alarmName || ev.ruleName || '—')}</td>`;
        case 'tagName':
          return `<td><code>${escHtml(ev.tagName || '—')}</code></td>`;
        case 'device':
          return `<td>${escHtml(ev.deviceName || '—')}</td>`;
        case 'triggerValue':
          return `<td class="num">${escHtml(ev.triggerValue ?? '—')}</td>`;
        case 'condition':
          return `<td class="num">${escHtml(ev.thresholdText || '—')}</td>`;
        case 'ackAtUtc':
          return `<td class="ts">${escHtml(formatDateTime(ev.ackAtMs))}</td>`;
        case 'ackBy':
          return `<td>${escHtml(ev.ackBy || '—')}</td>`;
        case 'ackComment': {
          const text = ev.ackComment || '—';
          return `<td><div class="alm-audit-note" title="${escHtml(text)}">${escHtml(text)}</div></td>`;
        }
        case 'shelvedUntilUtc':
          return `<td class="ts">${escHtml(formatDateTime(ev.shelvedUntilMs))}</td>`;
        case 'shelveComment': {
          const text = ev.shelveComment || '—';
          return `<td><div class="alm-audit-note" title="${escHtml(text)}">${escHtml(text)}</div></td>`;
        }
        case 'eventId':
          return `<td class="mono" style="font-size:10.5px;">${escHtml(ev.id || '—')}</td>`;
        default:
          return '<td>—</td>';
      }
    }).join('');
    return `<tr>${cells}</tr>`;
  }).join('');
}
