// Pure domain logic for WinCC-style bulk CSV Data-Record Export & Import.
// STRICTLY PURE: zero I/O, zero SQLite, zero HTTP, zero DOM, zero external imports.

const FORBIDDEN_PROTO_KEYS = Object.freeze(['__proto__', 'constructor', 'prototype']);
const PURE_SIGNED_NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;

function escapeCsvCell(value) {
  if (value === null || value === undefined) return '""';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? `"${String(value)}"` : '""';
  }
  if (typeof value === 'boolean') {
    return `"${value ? 'true' : 'false'}"`;
  }
  let str = String(value);
  const trimmed = str.trimStart();
  if (!PURE_SIGNED_NUMBER_RE.test(trimmed) && (/^[=+\-@\t\r\n]/.test(str) || /^[=+\-@]/.test(trimmed))) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

function buildValueLookup(recipe) {
  const byKey = new Map();
  const byTag = new Map();
  if (Array.isArray(recipe?.values)) {
    for (let i = 0; i < recipe.values.length; i++) {
      const entry = recipe.values[i];
      if (!entry || typeof entry !== 'object') continue;
      if (entry.paramKey) byKey.set(entry.paramKey, entry.value);
      if (entry.tagName) byTag.set(entry.tagName, entry.value);
    }
  }
  if (recipe?.valuesMap && typeof recipe.valuesMap === 'object' && !Array.isArray(recipe.valuesMap)) {
    for (const [k, v] of Object.entries(recipe.valuesMap)) {
      if (!byKey.has(k)) byKey.set(k, v);
    }
  }
  return { byKey, byTag };
}

/**
 * Export all data records (recipes) for a template into a formula-injection-safe RFC-4180 CSV.
 *
 * @param {Record<string, any>} template
 * @param {Array<Record<string, any>>} recipes
 * @returns {string}
 */
export function exportDataRecordsCsv(template, recipes = []) {
  const params = Array.isArray(template?.parameters) ? template.parameters : [];
  const headers = [
    'RecipeName',
    'Code',
    'Version',
    'Status',
    'Description',
    'Notes',
    ...params.map((p) => p.paramKey),
  ];

  const sorted = [...(Array.isArray(recipes) ? recipes : [])].sort((a, b) => {
    const nameCmp = String(a?.name || '').localeCompare(String(b?.name || ''), undefined, {
      numeric: true,
      sensitivity: 'base',
    });
    if (nameCmp !== 0) return nameCmp;
    return Number(b?.version ?? 0) - Number(a?.version ?? 0);
  });

  const lines = [headers.map(escapeCsvCell).join(',')];

  for (let i = 0; i < sorted.length; i++) {
    const rec = sorted[i] || {};
    const { byKey, byTag } = buildValueLookup(rec);
    const paramCells = params.map((p) => {
      if (byKey.has(p.paramKey)) return byKey.get(p.paramKey);
      if (byTag.has(p.tagName)) return byTag.get(p.tagName);
      return '';
    });

    lines.push(
      [
        rec.name ?? '',
        rec.code ?? '',
        rec.version ?? 1,
        rec.status ?? 'DRAFT',
        rec.description ?? '',
        rec.notes ?? '',
        ...paramCells,
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }

  return `${lines.join('\r\n')}\r\n`;
}

/**
 * Pure RFC-4180 CSV state-machine parser handling quoted fields, escaped quotes (""),
 * embedded commas, and embedded CRLF/LF newlines.
 *
 * @param {string} text
 * @returns {{ ok: boolean, rows: string[][], error?: string }}
 */
function parseRfc4180Csv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let fieldStartedQuoted = false;
  let i = 0;
  const len = text.length;

  while (i < len) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < len && text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }

    if (ch === '"' && field.length === 0 && !fieldStartedQuoted) {
      inQuotes = true;
      fieldStartedQuoted = true;
      i++;
      continue;
    }

    if (ch === ',') {
      row.push(field);
      field = '';
      fieldStartedQuoted = false;
      i++;
      continue;
    }

    if (ch === '\r') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      fieldStartedQuoted = false;
      if (i + 1 < len && text[i + 1] === '\n') {
        i += 2;
      } else {
        i++;
      }
      continue;
    }

    if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      fieldStartedQuoted = false;
      i++;
      continue;
    }

    field += ch;
    i++;
  }

  if (inQuotes) {
    return { ok: false, rows: [], error: 'Malformed CSV: unclosed quoted field.' };
  }

  if (field.length > 0 || fieldStartedQuoted || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return { ok: true, rows };
}

function unescapeFormulaPrefixIfSafe(raw, { isStringField = false } = {}) {
  if (typeof raw !== 'string') return raw;
  if (raw.length >= 2 && raw[0] === "'" && /^[=+\-@\t\r\n]/.test(raw.slice(1).trimStart())) {
    if (!isStringField) {
      return raw.slice(1);
    }
    return raw.slice(1);
  }
  return raw;
}

/**
 * Parse a bulk CSV Data-Record import file against a recipe template.
 *
 * @param {string} csvText
 * @param {Record<string, any>} template
 * @param {{ maxRows?: number }} [options]
 */
export function parseDataRecordsCsv(csvText, template, { maxRows = 500 } = {}) {
  const errors = [];

  if (typeof csvText !== 'string') {
    return { ok: false, errors: ['csvText must be a string.'], matchedColumns: [], rows: [] };
  }

  if (!template || !Array.isArray(template.parameters) || template.parameters.length === 0) {
    return { ok: false, errors: ['Valid recipe template with parameters is required.'], matchedColumns: [], rows: [] };
  }

  const stripped = csvText.startsWith('\uFEFF') ? csvText.slice(1) : csvText;
  if (!stripped.trim()) {
    return { ok: false, errors: ['CSV file is empty.'], matchedColumns: [], rows: [] };
  }

  const parsed = parseRfc4180Csv(stripped);
  if (!parsed.ok) {
    return { ok: false, errors: [parsed.error], matchedColumns: [], rows: [] };
  }

  // Filter trailing/completely blank rows while preserving logical row numbers
  const indexedRows = [];
  for (let i = 0; i < parsed.rows.length; i++) {
    const r = parsed.rows[i];
    const hasNonEmpty = r.some((cell) => String(cell ?? '').trim() !== '');
    if (hasNonEmpty) {
      indexedRows.push({ rowNumber: i + 1, cells: r });
    }
  }

  if (indexedRows.length < 2) {
    return {
      ok: false,
      errors: ['CSV must include a header row and at least one data record row.'],
      matchedColumns: [],
      rows: [],
    };
  }

  const headerCells = indexedRows[0].cells.map((h) => String(h ?? '').trim());
  const dataRows = indexedRows.slice(1);

  if (dataRows.length > maxRows) {
    return {
      ok: false,
      errors: [`CSV exceeds maximum allowed row count of ${maxRows} (found ${dataRows.length}).`],
      matchedColumns: [],
      rows: [],
    };
  }

  const paramByKey = new Map();
  const paramByTag = new Map();
  for (let i = 0; i < template.parameters.length; i++) {
    const p = template.parameters[i];
    paramByKey.set(p.paramKey, p);
    paramByTag.set(p.tagName, p);
  }

  let nameCol = -1;
  let codeCol = -1;
  let descCol = -1;
  let notesCol = -1;
  const paramCols = []; // { colIdx, header, param }
  const seenParams = new Set();

  for (let c = 0; c < headerCells.length; c++) {
    const h = headerCells[c];
    if (!h) continue;
    if (FORBIDDEN_PROTO_KEYS.includes(h)) {
      errors.push(`Forbidden CSV header "${h}" rejected (prototype pollution guard).`);
      continue;
    }
    const lower = h.toLowerCase();
    if (lower === 'recipename' || lower === 'name' || lower === 'recipe_name') {
      if (nameCol === -1) nameCol = c;
      continue;
    }
    if (lower === 'code' || lower === 'recipecode' || lower === 'recipe_code') {
      if (codeCol === -1) codeCol = c;
      continue;
    }
    if (lower === 'description' || lower === 'desc') {
      if (descCol === -1) descCol = c;
      continue;
    }
    if (lower === 'notes' || lower === 'note') {
      if (notesCol === -1) notesCol = c;
      continue;
    }
    if (lower === 'version' || lower === 'status') {
      // Metadata columns emitted on export; ignored safely on import (always creates DRAFT auto-versioned).
      continue;
    }

    const matchedParam = paramByKey.get(h) || paramByTag.get(h) || null;
    if (matchedParam) {
      if (seenParams.has(matchedParam.paramKey)) {
        errors.push(`Duplicate parameter column "${h}" maps to already-mapped parameter "${matchedParam.paramKey}".`);
      } else {
        seenParams.add(matchedParam.paramKey);
        paramCols.push({ colIdx: c, header: h, param: matchedParam });
      }
    }
  }

  if (nameCol === -1) {
    errors.push('CSV header must include a "RecipeName" (or "Name") column.');
  }
  if (paramCols.length === 0) {
    errors.push('CSV header must match at least one template parameter key or PLC tag name.');
  }

  if (errors.length > 0) {
    return { ok: false, errors, matchedColumns: paramCols.map((pc) => pc.param.paramKey), rows: [] };
  }

  const rows = [];
  for (let i = 0; i < dataRows.length; i++) {
    const { rowNumber, cells } = dataRows[i];
    const name = unescapeFormulaPrefixIfSafe(String(cells[nameCol] ?? '').trim(), { isStringField: true });
    const code = codeCol >= 0 ? unescapeFormulaPrefixIfSafe(String(cells[codeCol] ?? '').trim(), { isStringField: true }) : '';
    const description = descCol >= 0 ? unescapeFormulaPrefixIfSafe(String(cells[descCol] ?? '').trim(), { isStringField: true }) : '';
    const notes = notesCol >= 0 ? unescapeFormulaPrefixIfSafe(String(cells[notesCol] ?? '').trim(), { isStringField: true }) : '';

    const values = Object.create(null);
    for (let j = 0; j < paramCols.length; j++) {
      const { colIdx, param } = paramCols[j];
      const rawCell = cells[colIdx] !== undefined ? String(cells[colIdx]).trim() : '';
      if (rawCell === '') continue;
      values[param.paramKey] = unescapeFormulaPrefixIfSafe(rawCell, { isStringField: param.dataType === 'string' });
    }

    rows.push({
      rowNumber,
      name,
      code,
      description,
      notes,
      values,
    });
  }

  return {
    ok: true,
    errors: [],
    matchedColumns: paramCols.map((pc) => pc.param.paramKey),
    rows,
  };
}
