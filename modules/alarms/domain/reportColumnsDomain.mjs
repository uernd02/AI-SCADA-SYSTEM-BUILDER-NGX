// Pure domain logic for Dynamic Alarm Reports (Auto / Manual column selection, renaming, reordering,
// custom blank sign-off columns, reusable report templates, and exact PDF width allocation).
// STRICTLY PURE: zero node:* imports, zero DB, zero HTTP, zero cross-module imports.

export const MAX_REPORT_COLUMNS = 20;
export const MAX_COLUMN_LABEL_LENGTH = 50;
export const MAX_TEMPLATE_NAME_LENGTH = 60;

export const ALARM_REPORT_COLUMN_CATALOG = Object.freeze([
  Object.freeze({ key: 'raisedAtUtc', defaultLabel: 'Raised', defaultVisible: true, xlsxWidth: 22, pdfWeight: 1.25, align: 'left' }),
  Object.freeze({ key: 'clearedAtUtc', defaultLabel: 'Cleared', defaultVisible: true, xlsxWidth: 22, pdfWeight: 1.25, align: 'left' }),
  Object.freeze({ key: 'duration', defaultLabel: 'Duration', defaultVisible: true, xlsxWidth: 14, pdfWeight: 0.75, align: 'right' }),
  Object.freeze({ key: 'priority', defaultLabel: 'Priority', defaultVisible: true, xlsxWidth: 12, pdfWeight: 0.80, align: 'left' }),
  Object.freeze({ key: 'alarmType', defaultLabel: 'Alarm Type', defaultVisible: true, xlsxWidth: 14, pdfWeight: 0.85, align: 'left' }),
  Object.freeze({ key: 'alarmClass', defaultLabel: 'Alarm Class', defaultVisible: true, xlsxWidth: 15, pdfWeight: 0.95, align: 'left' }),
  Object.freeze({ key: 'state', defaultLabel: 'State', defaultVisible: true, xlsxWidth: 16, pdfWeight: 0.95, align: 'left' }),
  Object.freeze({ key: 'alarmName', defaultLabel: 'Alarm Name', defaultVisible: true, xlsxWidth: 26, pdfWeight: 1.50, align: 'left' }),
  Object.freeze({ key: 'tagName', defaultLabel: 'Tag Name', defaultVisible: true, xlsxWidth: 24, pdfWeight: 1.30, align: 'left' }),
  Object.freeze({ key: 'device', defaultLabel: 'Device', defaultVisible: true, xlsxWidth: 20, pdfWeight: 1.05, align: 'left' }),
  Object.freeze({ key: 'triggerValue', defaultLabel: 'Trigger Value', defaultVisible: true, xlsxWidth: 14, pdfWeight: 0.85, align: 'right' }),
  Object.freeze({ key: 'condition', defaultLabel: 'Condition', defaultVisible: true, xlsxWidth: 16, pdfWeight: 0.90, align: 'left' }),
  Object.freeze({ key: 'ackAtUtc', defaultLabel: 'Ack Time', defaultVisible: false, xlsxWidth: 22, pdfWeight: 1.20, align: 'left' }),
  Object.freeze({ key: 'ackBy', defaultLabel: 'Ack By', defaultVisible: false, xlsxWidth: 16, pdfWeight: 0.90, align: 'left' }),
  Object.freeze({ key: 'ackComment', defaultLabel: 'Ack Comment', defaultVisible: true, xlsxWidth: 28, pdfWeight: 1.50, align: 'left' }),
  Object.freeze({ key: 'shelvedUntilUtc', defaultLabel: 'Shelved Until', defaultVisible: false, xlsxWidth: 22, pdfWeight: 1.15, align: 'left' }),
  Object.freeze({ key: 'shelveComment', defaultLabel: 'Shelve Comment', defaultVisible: false, xlsxWidth: 26, pdfWeight: 1.30, align: 'left' }),
  Object.freeze({ key: 'eventId', defaultLabel: 'Event ID', defaultVisible: false, xlsxWidth: 18, pdfWeight: 1.00, align: 'left' }),
]);

export const ALARM_REPORT_COLUMN_BY_KEY = Object.freeze(
  ALARM_REPORT_COLUMN_CATALOG.reduce((acc, col) => {
    acc[col.key] = col;
    return acc;
  }, {})
);

/**
 * Strip control chars/newlines, collapse whitespace, and cap column header length.
 *
 * @param {unknown} raw
 * @param {string} [fallback]
 * @returns {string}
 */
export function sanitizeColumnLabel(raw, fallback = 'Column') {
  const clean = (v) =>
    String(v ?? '')
      .replace(/[\u0000-\u001F\u007F]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, MAX_COLUMN_LABEL_LENGTH)
      .trim();

  const val = clean(raw);
  return val || clean(fallback);
}

/**
 * Build a safe deterministic key for a blank sign-off / remarks column.
 *
 * @param {unknown} label
 * @returns {string}
 */
export function slugifyBlankColumnKey(label) {
  const slug = String(label ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 30);
  return slug ? `blank_${slug}` : '';
}

/**
 * Build a safe deterministic template ID from a template name.
 *
 * @param {unknown} name
 * @returns {string}
 */
function slugifyTemplateId(name) {
  const slug = String(name ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 36);
  return slug ? `tpl_${slug}` : '';
}

/**
 * Return the default Manual mode column selection.
 *
 * @returns {Array<{ key: string, label: string, kind: 'field', defaultValue: string }>}
 */
export function getDefaultManualColumns() {
  return ALARM_REPORT_COLUMN_CATALOG
    .filter((c) => c.defaultVisible)
    .map((c) => ({
      key: c.key,
      label: c.defaultLabel,
      kind: 'field',
      defaultValue: '',
    }));
}

/**
 * Validate and normalize a dynamic report columns array (or JSON-encoded string).
 *
 * @param {unknown} rawColumns
 * @returns {{ ok: boolean, errors: string[], columns: Array<{ key: string, label: string, kind: 'field' | 'blank', defaultValue: string, xlsxWidth: number, pdfWeight: number, align: string }> }}
 */
export function normalizeReportColumnsInput(rawColumns) {
  const errors = [];
  let list = rawColumns;

  if (typeof list === 'string') {
    const trimmed = list.trim();
    if (!trimmed) {
      return { ok: false, errors: ['At least one report column is required.'], columns: [] };
    }
    try {
      list = JSON.parse(trimmed);
    } catch {
      return { ok: false, errors: ['Report columns JSON could not be parsed.'], columns: [] };
    }
  }

  if (!Array.isArray(list)) {
    return { ok: false, errors: ['Report columns must be an array.'], columns: [] };
  }

  if (list.length === 0) {
    return { ok: false, errors: ['Select at least one column for the manual report.'], columns: [] };
  }

  const seen = new Set();
  const normalized = [];

  for (let i = 0; i < list.length; i += 1) {
    const entry = list[i];
    if (!entry || typeof entry !== 'object') {
      errors.push(`Column entry #${i + 1} must be an object.`);
      continue;
    }

    const rawKey = String(entry.key ?? '').trim();
    const isBlankExplicit = String(entry.kind || '').trim().toLowerCase() === 'blank';
    const isBlankKey = rawKey.startsWith('blank_');
    const catalogMeta = rawKey ? ALARM_REPORT_COLUMN_BY_KEY[rawKey] : null;

    if (catalogMeta && !isBlankExplicit) {
      if (seen.has(catalogMeta.key)) continue;
      seen.add(catalogMeta.key);
      normalized.push({
        key: catalogMeta.key,
        label: sanitizeColumnLabel(entry.label, catalogMeta.defaultLabel),
        kind: 'field',
        defaultValue: '',
        xlsxWidth: catalogMeta.xlsxWidth,
        pdfWeight: catalogMeta.pdfWeight,
        align: catalogMeta.align || 'left',
      });
      continue;
    }

    if (isBlankExplicit || isBlankKey) {
      const label = sanitizeColumnLabel(entry.label, '');
      if (!label) {
        errors.push(`Blank column #${i + 1} requires a non-empty header name.`);
        continue;
      }
      let key = '';
      if (rawKey && /^blank_[a-z0-9_]{1,36}$/i.test(rawKey)) {
        key = rawKey.toLowerCase();
      } else {
        key = slugifyBlankColumnKey(label);
      }
      if (!key) {
        errors.push(`Blank column "${label}" must contain at least one letter or digit.`);
        continue;
      }
      if (seen.has(key)) continue;
      seen.add(key);
      normalized.push({
        key,
        label,
        kind: 'blank',
        defaultValue: sanitizeColumnLabel(entry.defaultValue ?? '', ''),
        xlsxWidth: 20,
        pdfWeight: 1.10,
        align: 'left',
      });
      continue;
    }

    errors.push(`Unknown report column key "${rawKey || '(empty)'}".`);
  }

  if (errors.length === 0 && normalized.length === 0) {
    errors.push('Select at least one valid column for the manual report.');
  }
  if (normalized.length > MAX_REPORT_COLUMNS) {
    errors.push(`Manual report supports at most ${MAX_REPORT_COLUMNS} columns (got ${normalized.length}).`);
  }

  return {
    ok: errors.length === 0,
    errors,
    columns: errors.length === 0 ? normalized : [],
  };
}

/**
 * Validate a saved dynamic report template payload.
 *
 * @param {Record<string, any>} rawInput
 * @param {Array<Record<string, any>>} [existingTemplates]
 * @returns {{ ok: boolean, errors: string[], template: Record<string, any> | null }}
 */
export function validateReportTemplateInput(rawInput, existingTemplates = []) {
  const errors = [];
  if (!rawInput || typeof rawInput !== 'object') {
    return { ok: false, errors: ['Report template payload must be an object.'], template: null };
  }

  const name = String(rawInput.name ?? '')
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!name) {
    errors.push('Report template name is required.');
  } else if (name.length > MAX_TEMPLATE_NAME_LENGTH) {
    errors.push(`Report template name must be ${MAX_TEMPLATE_NAME_LENGTH} characters or fewer.`);
  }

  const colCheck = normalizeReportColumnsInput(rawInput.columns);
  if (!colCheck.ok) {
    errors.push(...colCheck.errors);
  }

  const requestedId = String(rawInput.id ?? '').trim().toLowerCase();
  const safeId = (requestedId && /^[a-z0-9_-]{3,48}$/.test(requestedId))
    ? requestedId
    : slugifyTemplateId(name);

  if (name && !safeId) {
    errors.push('Report template name must contain at least one letter or digit.');
  }

  const existing = Array.isArray(existingTemplates) ? existingTemplates : [];
  if (name) {
    const nameLower = name.toLowerCase();
    const conflict = existing.find(
      (t) =>
        String(t?.name || '').trim().toLowerCase() === nameLower &&
        String(t?.id || '').trim().toLowerCase() !== safeId
    );
    if (conflict) {
      errors.push(`A report template named "${name}" already exists.`);
    }
  }

  const description = String(rawInput.description ?? '')
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);

  if (errors.length > 0) {
    return { ok: false, errors, template: null };
  }

  return {
    ok: true,
    errors: [],
    template: {
      id: safeId,
      name,
      columns: colCheck.columns.map((c) => ({
        key: c.key,
        label: c.label,
        kind: c.kind,
        defaultValue: c.defaultValue,
      })),
      description,
    },
  };
}

/**
 * Allocate integer PDF column widths summing to EXACTLY totalWidth (default 786 pt).
 *
 * @param {Array<{ key?: string, pdfWeight?: number }>} columns
 * @param {number} [totalWidth]
 * @returns {number[]}
 */
export function computePdfColumnWidths(columns, totalWidth = 786) {
  const list = Array.isArray(columns) ? columns : [];
  const count = list.length;
  const target = Math.max(1, Math.round(Number(totalWidth) || 786));
  if (count === 0) return [];
  if (count === 1) return [target];

  const minFloor = Math.min(36, Math.floor(target / count));
  const weights = list.map((c) => {
    const w = Number(c?.pdfWeight);
    return Number.isFinite(w) && w > 0 ? w : 1;
  });
  const totalWeight = weights.reduce((acc, w) => acc + w, 0) || count;

  const remaining = Math.max(0, target - minFloor * count);
  const widths = weights.map((w) => minFloor + Math.floor((remaining * w) / totalWeight));

  // Distribute rounding drift onto the widest column(s) so sum === exact totalWidth
  let sum = widths.reduce((acc, w) => acc + w, 0);
  let diff = target - sum;
  if (diff !== 0) {
    let widestIdx = 0;
    for (let i = 1; i < widths.length; i += 1) {
      if (widths[i] > widths[widestIdx]) widestIdx = i;
    }
    if (diff > 0) {
      widths[widestIdx] += diff;
    } else {
      let idx = widestIdx;
      let guard = 0;
      while (diff < 0 && guard < 1000) {
        if (widths[idx] > 1) {
          widths[idx] -= 1;
          diff += 1;
        }
        idx = (idx + 1) % widths.length;
        guard += 1;
      }
    }
  }

  return widths;
}
