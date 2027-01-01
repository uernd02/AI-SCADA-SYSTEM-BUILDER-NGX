// Pure domain logic for MERGE AI SCADA Event Log module.
// STRICTLY PURE: zero DB, zero HTTP, zero fs, zero cross-module imports, zero external packages.

export const EVENT_CATEGORIES = Object.freeze([
  'COMM',
  'WRITE',
  'ALARM',
  'CONFIG',
  'ENTITLEMENT',
  'REPORT',
  'SCHEDULER',
  'SYSTEM',
]);

export const EVENT_SEVERITIES = Object.freeze([
  'info',
  'warn',
  'error',
  'critical',
]);

export const DEFAULT_TIMEZONE = 'Asia/Dhaka';

const CATEGORY_SET = new Set(EVENT_CATEGORIES);

const CATEGORY_ALIASES = Object.freeze({
  COMM: 'COMM',
  COMMUNICATION: 'COMM',
  DEVICE: 'COMM',
  CONNECTION: 'COMM',
  WRITE: 'WRITE',
  CONTROL: 'WRITE',
  COMMAND: 'WRITE',
  TAG_WRITE: 'WRITE',
  ALARM: 'ALARM',
  ALARMS: 'ALARM',
  ALERT: 'ALARM',
  CONFIG: 'CONFIG',
  BUILD: 'CONFIG',
  FEATURE: 'CONFIG',
  PROJECT: 'CONFIG',
  ENTITLEMENT: 'ENTITLEMENT',
  ENTITLEMENTS: 'ENTITLEMENT',
  LICENSE: 'ENTITLEMENT',
  GRANT: 'ENTITLEMENT',
  UNLOCK: 'ENTITLEMENT',
  REPORT: 'REPORT',
  REPORTS: 'REPORT',
  EXPORT: 'REPORT',
  SCHEDULER: 'SCHEDULER',
  SCHEDULE: 'SCHEDULER',
  AUTOMATION: 'SCHEDULER',
  SYSTEM: 'SYSTEM',
  AUDIT: 'SYSTEM',
  OPERATOR: 'SYSTEM',
  SHIFT: 'SYSTEM',
});

/**
 * Normalize an event category into one of the canonical SCADA Event Log categories.
 *
 * @param {unknown} raw
 * @returns {'COMM' | 'WRITE' | 'ALARM' | 'CONFIG' | 'ENTITLEMENT' | 'REPORT' | 'SCHEDULER' | 'SYSTEM'}
 */
export function normalizeCategory(raw) {
  const up = String(raw || '').trim().toUpperCase();
  if (CATEGORY_SET.has(up)) return /** @type {any} */ (up);
  if (Object.prototype.hasOwnProperty.call(CATEGORY_ALIASES, up)) {
    return CATEGORY_ALIASES[up];
  }
  return 'SYSTEM';
}

/**
 * Normalize an event severity into info | warn | error | critical.
 *
 * @param {unknown} raw
 * @returns {'info' | 'warn' | 'error' | 'critical'}
 */
export function normalizeSeverity(raw) {
  const low = String(raw || 'info').trim().toLowerCase();
  if (low === 'critical' || low === 'crit' || low === 'high' || low === 'fatal') return 'critical';
  if (low === 'error' || low === 'err' || low === 'bad' || low === 'fail' || low === 'failed') return 'error';
  if (low === 'warn' || low === 'warning' || low === 'medium' || low === 'stale') return 'warn';
  return 'info';
}

/**
 * Parse a timestamp query parameter (epoch ms or ISO string).
 *
 * @param {unknown} raw
 * @returns {number | null}
 */
export function parseTimestampParam(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.floor(raw);
  const str = String(raw).trim();
  if (!str) return null;
  if (/^-?\d+(?:\.\d+)?$/.test(str)) {
    const n = Number(str);
    return Number.isFinite(n) ? Math.floor(n) : null;
  }
  const parsed = Date.parse(str);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Validate timezone string safely.
 *
 * @param {unknown} rawTz
 * @returns {string}
 */
export function normalizeTimezone(rawTz) {
  const candidate = typeof rawTz === 'string' ? rawTz.trim() : '';
  if (!candidate) return DEFAULT_TIMEZONE;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate }).format(new Date(0));
    return candidate;
  } catch {
    return DEFAULT_TIMEZONE;
  }
}

/**
 * Format an epoch millisecond timestamp in the given IANA timezone.
 *
 * @param {number | null | undefined} ms
 * @param {string} [timezone='Asia/Dhaka']
 * @returns {string}
 */
export function formatTimestampInTz(ms, timezone = DEFAULT_TIMEZONE) {
  if (ms === null || ms === undefined || !Number.isFinite(Number(ms))) return '';
  const date = new Date(Number(ms));
  if (Number.isNaN(date.getTime())) return '';
  const tz = normalizeTimezone(timezone);
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    const hour = map.hour === '24' ? '00' : (map.hour || '00');
    return `${map.year}-${map.month}-${map.day} ${hour}:${map.minute}:${map.second}`;
  } catch {
    return date.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  }
}

/**
 * Pure event normalizer producing a canonical immutable operational event record.
 *
 * @param {{
 *   projectId: string,
 *   category?: string,
 *   severity?: string,
 *   action?: string,
 *   target?: string | null,
 *   actor?: string | null,
 *   detail?: string | null,
 *   metadata?: unknown,
 *   tsMs?: number | string | null,
 * }} raw
 */
export function normalizeEvent({
  projectId,
  category = 'SYSTEM',
  severity = 'info',
  action = 'EVENT',
  target = null,
  actor = null,
  detail = null,
  metadata = null,
  tsMs = null,
} = {}) {
  const pid = String(projectId || '').trim();
  if (!pid) {
    throw Object.assign(new Error('Event projectId is required.'), { status: 400 });
  }

  const cleanAction = String(action || '').trim().slice(0, 120);
  if (!cleanAction) {
    throw Object.assign(new Error('Event action is required.'), { status: 400 });
  }

  const parsedTs = parseTimestampParam(tsMs);
  const resolvedTsMs = parsedTs !== null ? parsedTs : Date.now();

  const cleanCategory = normalizeCategory(category);
  const cleanSeverity = normalizeSeverity(severity);
  const cleanTarget = target !== null && target !== undefined && String(target).trim()
    ? String(target).trim().slice(0, 255)
    : null;
  const cleanActor = actor !== null && actor !== undefined && String(actor).trim()
    ? String(actor).trim().slice(0, 120)
    : 'system';
  const cleanDetail = detail !== null && detail !== undefined && String(detail).trim()
    ? String(detail).trim().slice(0, 2000)
    : null;

  let metadataObj = null;
  let metadataJson = null;
  if (metadata !== null && metadata !== undefined) {
    if (typeof metadata === 'string') {
      const trimmed = metadata.trim();
      if (trimmed) {
        try {
          metadataObj = JSON.parse(trimmed);
          metadataJson = JSON.stringify(metadataObj);
        } catch {
          metadataObj = { raw: trimmed.slice(0, 2000) };
          metadataJson = JSON.stringify(metadataObj);
        }
      }
    } else if (typeof metadata === 'object') {
      try {
        metadataJson = JSON.stringify(metadata);
        metadataObj = metadata;
      } catch {
        metadataJson = null;
        metadataObj = null;
      }
    }
  }

  return {
    projectId: pid,
    tsMs: resolvedTsMs,
    category: cleanCategory,
    severity: cleanSeverity,
    action: cleanAction,
    target: cleanTarget,
    actor: cleanActor,
    detail: cleanDetail,
    metadata: metadataObj,
    metadataJson,
  };
}

/**
 * Pure detector for real device communication state transitions from tagBus frames.
 *
 * @param {Map<string, { state: string, error: string, name: string }> | null | undefined} prevStates
 * @param {{ projectId: string, tsMs?: number, devices?: Array<Record<string, any>> }} frame
 * @returns {{ nextStates: Map<string, { state: string, error: string, name: string }>, events: Array<ReturnType<typeof normalizeEvent>> }}
 */
export function detectDeviceTransitions(prevStates, frame) {
  const prev = prevStates instanceof Map ? prevStates : new Map();
  const nextStates = new Map();
  const events = [];

  const devices = Array.isArray(frame?.devices) ? frame.devices : [];
  const projectId = String(frame?.projectId || '').trim();
  const tsMs = Number.isFinite(Number(frame?.tsMs)) ? Number(frame.tsMs) : Date.now();

  if (!projectId) {
    return { nextStates, events };
  }

  for (const dev of devices) {
    if (!dev || !dev.id) continue;
    const id = String(dev.id);
    const name = String(dev.name || dev.id);
    const state = String(dev.state || 'disconnected').toLowerCase();
    const error = String(dev.error || '').trim();
    const protocol = String(dev.protocol || '').trim();

    nextStates.set(id, { state, error, name });

    const prior = prev.get(id);
    if (!prior) {
      // First observation: record active connected or error state; stay quiet for baseline disconnected devices.
      if (state === 'connected' || state === 'error') {
        events.push(normalizeEvent({
          projectId,
          tsMs,
          category: 'COMM',
          severity: state === 'connected' ? 'info' : 'error',
          action: state === 'connected' ? 'DEVICE_CONNECTED' : 'DEVICE_COMM_ERROR',
          target: name,
          actor: 'comm-observer',
          detail: state === 'connected'
            ? `Device "${name}" (${protocol || 'unknown'}) observed CONNECTED`
            : `Device "${name}" (${protocol || 'unknown'}) communication error${error ? `: ${error}` : ''}`,
          metadata: { deviceId: id, protocol, fromState: null, toState: state, error: error || null },
        }));
      }
      continue;
    }

    if (prior.state !== state) {
      let action = 'DEVICE_STATE_CHANGED';
      let severity = 'info';
      if (state === 'connected') {
        action = 'DEVICE_CONNECTED';
        severity = 'info';
      } else if (state === 'disconnected') {
        action = 'DEVICE_DISCONNECTED';
        severity = prior.state === 'connected' ? 'warn' : 'info';
      } else if (state === 'error') {
        action = 'DEVICE_COMM_ERROR';
        severity = 'error';
      } else if (state === 'stale') {
        action = 'DEVICE_STALE';
        severity = 'warn';
      } else if (state === 'connecting') {
        action = 'DEVICE_CONNECTING';
        severity = 'info';
      }

      const detailParts = [
        `Device "${name}" transitioned ${prior.state.toUpperCase()} -> ${state.toUpperCase()}`,
      ];
      if (protocol) detailParts.push(`(${protocol})`);
      if (error) detailParts.push(`— ${error}`);

      events.push(normalizeEvent({
        projectId,
        tsMs,
        category: 'COMM',
        severity,
        action,
        target: name,
        actor: 'comm-observer',
        detail: detailParts.join(' '),
        metadata: {
          deviceId: id,
          protocol,
          fromState: prior.state,
          toState: state,
          error: error || null,
        },
      }));
    } else if (state === 'error' && error && error !== prior.error) {
      events.push(normalizeEvent({
        projectId,
        tsMs,
        category: 'COMM',
        severity: 'error',
        action: 'DEVICE_COMM_ERROR',
        target: name,
        actor: 'comm-observer',
        detail: `Device "${name}" error updated: ${error}`,
        metadata: {
          deviceId: id,
          protocol,
          fromState: prior.state,
          toState: state,
          error,
        },
      }));
    }
  }

  return { nextStates, events };
}

/**
 * Formula-injection safe CSV cell encoder.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function safeCsvCell(value) {
  if (value === null || value === undefined) return '""';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? `"${String(value)}"` : '""';
  }
  let text = String(value);
  const trimmed = text.trimStart();
  const isPureSignedNumber = /^[+-]?\d+(?:\.\d+)?$/.test(trimmed);
  if (!isPureSignedNumber && (/^[=+\-@\t\r]/.test(text) || /^[=+\-@]/.test(trimmed))) {
    text = `'${text}`;
  }
  return `"${text.replace(/"/g, '""')}"`;
}

function csvRow(cells) {
  return cells.map(safeCsvCell).join(',');
}

/**
 * Pure formula-safe UTF-8 CSV Event Report generator.
 *
 * @param {{
 *   projectId: string,
 *   projectName: string,
 *   timezone?: string,
 *   generatedAtMs?: number,
 *   filters?: Record<string, any>,
 *   events: Array<Record<string, any>>,
 * }} model
 * @returns {string}
 */
export function buildEventReportCsv(model) {
  const tz = normalizeTimezone(model.timezone);
  const genMs = model.generatedAtMs || Date.now();
  const filters = model.filters || {};
  const events = Array.isArray(model.events) ? model.events : [];

  const lines = [
    csvRow(['EVENT LOG REPORT', model.projectName || model.projectId]),
    csvRow(['Project ID', model.projectId]),
    csvRow(['Timezone', tz]),
    csvRow(['Generated At', formatTimestampInTz(genMs, tz)]),
    csvRow(['Filter Category', filters.category || 'ALL']),
    csvRow(['Filter Severity', filters.severity || 'ALL']),
    csvRow(['Filter Search', filters.q || '']),
    csvRow(['Filter From', filters.fromMs ? formatTimestampInTz(filters.fromMs, tz) : 'ALL']),
    csvRow(['Filter To', filters.toMs ? formatTimestampInTz(filters.toMs, tz) : 'ALL']),
    csvRow(['Total Matching Events', events.length]),
    '',
    csvRow(['ID', `Timestamp (${tz})`, 'Category', 'Severity', 'Action', 'Target', 'Actor', 'Detail', 'Metadata']),
  ];

  for (const ev of events) {
    lines.push(csvRow([
      ev.id ?? '',
      formatTimestampInTz(ev.tsMs, tz),
      ev.category || '',
      ev.severity || '',
      ev.action || '',
      ev.target || '',
      ev.actor || '',
      ev.detail || '',
      ev.metadata ? JSON.stringify(ev.metadata) : '',
    ]));
  }

  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Pure ISA-101 Print-to-PDF HTML Event Report generator.
 *
 * @param {{
 *   projectId: string,
 *   projectName: string,
 *   timezone?: string,
 *   generatedAtMs?: number,
 *   filters?: Record<string, any>,
 *   events: Array<Record<string, any>>,
 * }} model
 * @returns {string}
 */
export function buildEventReportHtml(model) {
  const tz = normalizeTimezone(model.timezone);
  const genMs = model.generatedAtMs || Date.now();
  const filters = model.filters || {};
  const events = Array.isArray(model.events) ? model.events : [];

  const byCat = Object.fromEntries(EVENT_CATEGORIES.map((c) => [c, 0]));
  for (const ev of events) {
    const cat = normalizeCategory(ev.category);
    byCat[cat] = (byCat[cat] || 0) + 1;
  }

  const kpiCards = [
    ['Total Events', events.length],
    ['COMM', byCat.COMM],
    ['WRITE', byCat.WRITE],
    ['ALARM', byCat.ALARM],
    ['CONFIG', byCat.CONFIG],
    ['ENTITLEMENT', byCat.ENTITLEMENT],
    ['REPORT', byCat.REPORT],
  ].map(([label, val]) => `
    <div class="kpi">
      <div class="kpi-label">${escapeHtml(label)}</div>
      <div class="kpi-value">${val}</div>
    </div>`).join('');

  const rowsHtml = events.length
    ? events.map((ev) => `
      <tr>
        <td class="num">${escapeHtml(ev.id ?? '—')}</td>
        <td class="mono nowrap">${escapeHtml(formatTimestampInTz(ev.tsMs, tz))}</td>
        <td><span class="pill pill-cat-${escapeHtml(String(ev.category || 'system').toLowerCase())}">${escapeHtml(ev.category)}</span></td>
        <td><span class="pill pill-sev-${escapeHtml(String(ev.severity || 'info').toLowerCase())}">${escapeHtml(String(ev.severity || 'info').toUpperCase())}</span></td>
        <td class="mono">${escapeHtml(ev.action)}</td>
        <td class="mono">${escapeHtml(ev.target || '—')}</td>
        <td>${escapeHtml(ev.actor || '—')}</td>
        <td>${escapeHtml(ev.detail || '—')}</td>
      </tr>`).join('')
    : `<tr><td colspan="8" class="empty">No recorded operational events match the selected filters.</td></tr>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Event Log Report — ${escapeHtml(model.projectName || model.projectId)}</title>
  <style>
    @page { size: A4 landscape; margin: 12mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 20px 24px;
      font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;
      font-size: 12px;
      line-height: 1.45;
      color: #0F172A;
      background: #FFFFFF;
    }
    .no-print {
      display: flex;
      justify-content: space-between;
      align-items: center;
      background: #F1F5F9;
      border: 1px solid #CBD5E1;
      padding: 10px 14px;
      margin-bottom: 16px;
      border-radius: 3px;
    }
    .print-btn {
      background: #0369A1;
      color: #FFFFFF;
      border: 1px solid #075985;
      padding: 6px 14px;
      font-size: 12px;
      font-weight: 600;
      border-radius: 3px;
      cursor: pointer;
    }
    .header {
      border-top: 4px solid #B91C1C;
      border-bottom: 2px solid #0F172A;
      padding: 10px 0;
      margin-bottom: 14px;
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 16px;
      flex-wrap: wrap;
    }
    h1 { font-size: 19px; margin: 0 0 4px; }
    .sub { color: #475569; margin: 0; font-size: 12px; }
    .meta {
      display: grid;
      grid-template-columns: auto auto;
      gap: 3px 14px;
      font-size: 11px;
      text-align: right;
    }
    .meta-k { color: #64748B; font-weight: 700; text-transform: uppercase; }
    .meta-v { font-family: Consolas, ui-monospace, monospace; font-weight: 600; }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(7, minmax(0, 1fr));
      gap: 8px;
      margin-bottom: 14px;
    }
    .kpi {
      border: 1px solid #CBD5E1;
      background: #F8FAFC;
      padding: 7px 10px;
      border-radius: 2px;
    }
    .kpi-label { font-size: 10px; text-transform: uppercase; color: #475569; font-weight: 700; }
    .kpi-value { font-family: Consolas, ui-monospace, monospace; font-size: 17px; font-weight: 700; margin-top: 2px; }
    table { width: 100%; border-collapse: collapse; font-size: 11px; }
    thead { display: table-header-group; }
    tr { page-break-inside: avoid; }
    th {
      background: #F1F5F9;
      color: #334155;
      font-size: 10px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      text-align: left;
      padding: 6px 7px;
      border: 1px solid #CBD5E1;
    }
    td { padding: 5px 7px; border: 1px solid #E2E8F0; vertical-align: top; }
    tbody tr:nth-child(even) { background: #FAFBFD; }
    .mono { font-family: Consolas, ui-monospace, monospace; }
    .num { font-family: Consolas, ui-monospace, monospace; text-align: right; white-space: nowrap; }
    .nowrap { white-space: nowrap; }
    .empty { text-align: center; color: #64748B; font-style: italic; padding: 16px; }
    .pill {
      display: inline-block;
      padding: 1px 6px;
      border-radius: 2px;
      font-family: Consolas, ui-monospace, monospace;
      font-size: 10px;
      font-weight: 700;
      border: 1px solid #CBD5E1;
      background: #F1F5F9;
      color: #334155;
    }
    .pill-sev-info { background: #F0F9FF; border-color: #7DD3FC; color: #0369A1; }
    .pill-sev-warn { background: #FFFBEB; border-color: #FCD34D; color: #B45309; }
    .pill-sev-error, .pill-sev-critical { background: #FEF2F2; border-color: #FCA5A5; color: #B91C1C; }
    .pill-cat-comm { background: #ECFDF5; border-color: #6EE7B7; color: #047857; }
    .pill-cat-write { background: #EEF2FF; border-color: #A5B4FC; color: #4338CA; }
    .pill-cat-alarm { background: #FEF2F2; border-color: #FCA5A5; color: #B91C1C; }
    .pill-cat-config { background: #FFFBEB; border-color: #FCD34D; color: #B45309; }
    .pill-cat-entitlement { background: #ECFEFF; border-color: #67E8F9; color: #0E7490; }
    .footer {
      margin-top: 18px;
      padding-top: 8px;
      border-top: 1px solid #CBD5E1;
      font-size: 10px;
      color: #64748B;
      display: flex;
      justify-content: space-between;
    }
    @media print {
      body { padding: 0; }
      .no-print { display: none !important; }
    }
  </style>
</head>
<body>
  <div class="no-print">
    <div><strong>Immutable Operational Event Log Report</strong> — Print or Save as PDF for governance audit archival.</div>
    <button class="print-btn" onclick="window.print()">Print / Save as PDF</button>
  </div>

  <header class="header">
    <div>
      <h1>Immutable Operational Event Report</h1>
      <p class="sub">Project: <strong>${escapeHtml(model.projectName || model.projectId)}</strong> (<code>${escapeHtml(model.projectId)}</code>)</p>
    </div>
    <div class="meta">
      <span class="meta-k">Category</span><span class="meta-v">${escapeHtml(filters.category || 'ALL')}</span>
      <span class="meta-k">Severity</span><span class="meta-v">${escapeHtml(filters.severity || 'ALL')}</span>
      <span class="meta-k">Period</span><span class="meta-v">${escapeHtml(filters.fromMs ? formatTimestampInTz(filters.fromMs, tz) : 'Beginning')} → ${escapeHtml(filters.toMs ? formatTimestampInTz(filters.toMs, tz) : 'Now')}</span>
      <span class="meta-k">Generated</span><span class="meta-v">${escapeHtml(formatTimestampInTz(genMs, tz))} (${escapeHtml(tz)})</span>
    </div>
  </header>

  <section class="kpi-grid">${kpiCards}</section>

  <table>
    <thead>
      <tr>
        <th style="text-align:right">ID</th>
        <th>Timestamp (${escapeHtml(tz)})</th>
        <th>Category</th>
        <th>Severity</th>
        <th>Action</th>
        <th>Target</th>
        <th>Actor</th>
        <th>Detail</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>

  <footer class="footer">
    <span>MERGE AI SCADA — Immutable Event Log Governance Module</span>
    <span>${events.length} record(s) · Generated ${escapeHtml(formatTimestampInTz(genMs, tz))} (${escapeHtml(tz)})</span>
  </footer>
</body>
</html>`;
}

export function sanitizeFilenameSegment(input) {
  const cleaned = String(input || 'event-log')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return cleaned || 'event-log';
}
