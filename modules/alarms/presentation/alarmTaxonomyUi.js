// Pure browser presentation helpers for Alarm Types, Alarm Classes (+ Add Class), and Priorities.
// Strictly .js ES module for Standalone Runtime parity. Zero inline onclick=, zero host store imports.

export const ALARM_TYPE_OPTIONS = Object.freeze([
  Object.freeze({ id: 'analog', label: 'Analog', badgeCls: 'cyan' }),
  Object.freeze({ id: 'discrete', label: 'Discrete', badgeCls: 'info' }),
  Object.freeze({ id: 'system', label: 'System', badgeCls: 'purple' }),
  Object.freeze({ id: 'diagnostic', label: 'Diagnostic', badgeCls: 'warn' }),
]);

export const BUILTIN_ALARM_CLASSES_UI = Object.freeze([
  Object.freeze({ id: 'error', name: 'Error', color: 'crit', acknowledgeRequired: true, builtin: true }),
  Object.freeze({ id: 'warning', name: 'Warning', color: 'warn', acknowledgeRequired: true, builtin: true }),
  Object.freeze({ id: 'ack', name: 'Ack', color: 'info', acknowledgeRequired: true, builtin: true }),
  Object.freeze({ id: 'unack', name: 'Unack', color: 'muted', acknowledgeRequired: false, builtin: true }),
]);

export const CLASS_COLOR_OPTIONS = Object.freeze([
  Object.freeze({ id: 'crit', label: 'Red (Critical / Error)' }),
  Object.freeze({ id: 'warn', label: 'Amber (Warning)' }),
  Object.freeze({ id: 'info', label: 'Blue (Ack / Info)' }),
  Object.freeze({ id: 'cyan', label: 'Cyan (Process)' }),
  Object.freeze({ id: 'purple', label: 'Purple (System)' }),
  Object.freeze({ id: 'ok', label: 'Green (Advisory)' }),
  Object.freeze({ id: 'muted', label: 'Gray (Unack / Log)' }),
]);

function escHtml(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function mapColorToChipCls(color) {
  const c = String(color || 'info').toLowerCase();
  if (c === 'crit') return 'crit';
  if (c === 'warn') return 'warn';
  if (c === 'ok') return 'ok';
  if (c === 'cyan') return 'cyan';
  if (c === 'info') return 'alm-chip-info';
  if (c === 'purple') return 'alm-chip-purple';
  return '';
}

export function renderPriorityChip(priority) {
  const p = String(priority || 'high').toLowerCase();
  if (p === 'critical') return '<span class="chip crit">CRITICAL</span>';
  if (p === 'high') return '<span class="chip warn">HIGH</span>';
  if (p === 'medium') return '<span class="chip cyan">MEDIUM</span>';
  return '<span class="chip">LOW</span>';
}

export function renderAlarmTypeChip(alarmType) {
  const key = String(alarmType || 'analog').toLowerCase();
  const meta = ALARM_TYPE_OPTIONS.find((t) => t.id === key) || ALARM_TYPE_OPTIONS[0];
  const cls = mapColorToChipCls(meta.badgeCls);
  return `<span class="chip ${cls}">${escHtml(meta.label)}</span>`;
}

export function renderAlarmClassChip({ alarmClass, alarmClassName, alarmClassColor, classes = [] } = {}) {
  const list = Array.isArray(classes) && classes.length ? classes : BUILTIN_ALARM_CLASSES_UI;
  const key = String(alarmClass || 'error').toLowerCase();
  const found = list.find((c) => String(c.id || '').toLowerCase() === key) || null;
  const label = String(alarmClassName || found?.name || alarmClass || 'Error');
  const color = String(alarmClassColor || found?.color || 'crit');
  const cls = mapColorToChipCls(color);
  return `<span class="chip ${cls}">${escHtml(label)}</span>`;
}

export function renderAlarmTypeOptionsHtml(selected = '', { includeAllLabel = '' } = {}) {
  const sel = String(selected || '').toLowerCase();
  const opts = [];
  if (includeAllLabel) {
    opts.push(`<option value=""${sel === '' ? ' selected' : ''}>${escHtml(includeAllLabel)}</option>`);
  }
  for (const t of ALARM_TYPE_OPTIONS) {
    opts.push(`<option value="${escHtml(t.id)}"${sel === t.id ? ' selected' : ''}>${escHtml(t.label)}</option>`);
  }
  return opts.join('');
}

export function renderAlarmClassOptionsHtml(classes = [], selected = '', { includeAllLabel = '' } = {}) {
  const list = Array.isArray(classes) && classes.length ? classes : BUILTIN_ALARM_CLASSES_UI;
  const sel = String(selected || '').toLowerCase();
  const opts = [];
  if (includeAllLabel) {
    opts.push(`<option value=""${sel === '' ? ' selected' : ''}>${escHtml(includeAllLabel)}</option>`);
  }
  for (const c of list) {
    const cid = String(c.id || '').toLowerCase();
    opts.push(`<option value="${escHtml(cid)}"${sel === cid ? ' selected' : ''}>${escHtml(c.name)}</option>`);
  }
  return opts.join('');
}

export function renderAddAlarmClassModalBodyHtml({ classes = [], error = '', busy = false } = {}) {
  const list = Array.isArray(classes) && classes.length ? classes : BUILTIN_ALARM_CLASSES_UI;
  const colorOpts = CLASS_COLOR_OPTIONS.map(
    (c) => `<option value="${escHtml(c.id)}">${escHtml(c.label)}</option>`
  ).join('');

  const classRows = list.map((c) => {
    const chip = renderAlarmClassChip({
      alarmClass: c.id,
      alarmClassName: c.name,
      alarmClassColor: c.color,
      classes: list,
    });
    const ackText = c.acknowledgeRequired === false ? 'No Ack' : 'Ack Required';
    const actionCell = c.builtin
      ? '<span class="chip" style="opacity:0.75;">Built-in</span>'
      : `<button type="button" class="btn sm danger" data-alm-del-class="${escHtml(c.id)}" ${busy ? 'disabled' : ''}>Remove</button>`;
    return `
      <tr>
        <td>${chip}</td>
        <td>${escHtml(ackText)}</td>
        <td style="text-align:right;">${actionCell}</td>
      </tr>
    `;
  }).join('');

  return `
    ${error ? `<div class="alm-feedback err show" style="margin-bottom:8px;">${escHtml(error)}</div>` : ''}
    <form data-alm-add-class-form style="display:flex;flex-direction:column;gap:10px;">
      <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;">
        <div class="alm-field">
          <label for="almNewClassName">Class Name</label>
          <input id="almNewClassName" type="text" class="input" maxlength="40" placeholder="e.g. Safety, Maintenance, Trip" data-alm-cls-name required ${busy ? 'disabled' : ''} />
        </div>
        <div class="alm-field">
          <label for="almNewClassColor">Badge Color</label>
          <select id="almNewClassColor" class="tb-select" data-alm-cls-color ${busy ? 'disabled' : ''}>${colorOpts}</select>
        </div>
      </div>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
        <label class="alm-check-label">
          <input type="checkbox" data-alm-cls-ack checked ${busy ? 'disabled' : ''} />
          <span>Requires Operator Acknowledgment</span>
        </label>
        <button type="submit" class="btn primary sm" data-alm-cls-submit ${busy ? 'disabled' : ''}>+ Add Alarm Class</button>
      </div>
    </form>
    <div style="margin-top:12px;border-top:1px solid var(--border-subtle);padding-top:10px;">
      <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:var(--text-muted);margin-bottom:6px;">
        Available Alarm Classes (${list.length})
      </div>
      <div class="table-wrap" style="max-height:190px;overflow-y:auto;">
        <table class="data-table compact">
          <thead>
            <tr>
              <th>Alarm Class</th>
              <th>Ack Policy</th>
              <th style="text-align:right;">Manage</th>
            </tr>
          </thead>
          <tbody>${classRows}</tbody>
        </table>
      </div>
    </div>
  `;
}
