// Pure RFC-4180 CSV parser & universal industrial register normalizer for Catalog Manager.
// STRICTLY PURE: zero Node built-in, database, filesystem, or HTTP imports.

import {
  CATALOG_LIMITS,
  DATA_TYPE_ALIASES,
  MODBUS_MEMORY_AREAS,
  MODBUS_PROTOCOL_CODES,
  WORD_ORDER_ALIASES,
} from './contracts.mjs';
import { CatalogValidationError } from './errors.mjs';
import { inferProtocolCode, toCode } from './catalogIdentity.mjs';

const TRUE_TOKENS = new Set(['true', '1', 'yes', 'y', 'on']);
const FALSE_TOKENS = new Set(['false', '0', 'no', 'n', 'off']);

const READ_WRITE_TOKENS = new Set([
  'read/write',
  'read-write',
  'read_write',
  'readwrite',
  'rw',
  'r/w',
  'r-w',
  'r_w',
  'both',
  'read&write',
  'read & write',
  'read and write',
  'read+write',
  'wr',
  'w/r',
  'w-r',
  'w_r',
]);

const WRITE_ONLY_TOKENS = new Set([
  'write',
  'w',
  'wo',
  'write-only',
  'write_only',
  'writeonly',
  'write only',
  'output',
]);

const READ_ONLY_TOKENS = new Set([
  'read',
  'r',
  'ro',
  'read-only',
  'read_only',
  'readonly',
  'read only',
  'input',
]);

const MODBUS_READ_FCS = new Set([1, 2, 3, 4]);
const MODBUS_WRITE_FCS = new Set([5, 6, 15, 16]);

// Canonical normalized keys consumed by standard point fields so native mapping_fields
// cleanly captures protocol-specific extra columns without duplicating standard metadata.
const STANDARD_COMMON_KEYS = new Set([
  'name',
  'registername',
  'tag',
  'tagname',
  'pointname',
  'parameter',
  'label',
  'datatype',
  'type',
  'valuetype',
  'unit',
  'units',
  'engunit',
  'engineeringunit',
  'scale',
  'multiplier',
  'gain',
  'factor',
  'dividerawby',
  'divisor',
  'offset',
  'valueoffset',
  'bias',
  'readallowed',
  'writeallowed',
  'access',
  'rw',
  'mode',
  'permission',
  'readwrite',
  'enabled',
  'enableddefault',
  'active',
  'pollingms',
  'pollms',
  'intervalms',
  'scanratems',
  'writemin',
  'min',
  'minvalue',
  'writemax',
  'max',
  'maxvalue',
  'confirmationrequired',
  'writerequiresconfirmation',
  'confirm',
  'safetest',
  'notes',
  'note',
  'description',
  'desc',
  'comment',
  'comments',
]);

function normalizeHeaderKey(header) {
  return String(header ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

function toNormalizedLookup(row) {
  if (!row || typeof row !== 'object') return {};
  if (row.normalizedRecord && typeof row.normalizedRecord === 'object') {
    return row.normalizedRecord;
  }
  const map = {};
  for (const [k, v] of Object.entries(row)) {
    map[normalizeHeaderKey(k)] = v === null || v === undefined ? '' : String(v).trim();
  }
  return map;
}

function getField(lookup, aliases) {
  for (const alias of aliases) {
    const val = lookup[alias];
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      return String(val).trim();
    }
  }
  return '';
}

function parseBoolStrict(raw, fieldName, rowNumber) {
  const token = String(raw).trim().toLowerCase();
  if (TRUE_TOKENS.has(token)) return true;
  if (FALSE_TOKENS.has(token)) return false;
  throw new CatalogValidationError(
    `Row ${rowNumber}: Invalid boolean value "${raw}" in column "${fieldName}". Expected true/false, 1/0, or yes/no.`,
    { code: 'INVALID_BOOLEAN', details: { rowNumber, field: fieldName, value: raw } }
  );
}

function parseFunctionCode(raw, fieldName, rowNumber) {
  if (!raw) return null;
  const cleaned = String(raw).trim().toUpperCase().replace(/^FC[\s_-]*/, '');
  if (!/^\d+$/.test(cleaned)) {
    throw new CatalogValidationError(
      `Row ${rowNumber}: Invalid Modbus function code "${raw}" in column "${fieldName}".`,
      { code: 'INVALID_FUNCTION_CODE', details: { rowNumber, field: fieldName, value: raw } }
    );
  }
  const fc = Number.parseInt(cleaned, 10);
  if (!MODBUS_READ_FCS.has(fc) && !MODBUS_WRITE_FCS.has(fc)) {
    throw new CatalogValidationError(
      `Row ${rowNumber}: Unsupported Modbus function code "${raw}" in column "${fieldName}". Supported codes: 1, 2, 3, 4, 5, 6, 15, 16.`,
      { code: 'INVALID_FUNCTION_CODE', details: { rowNumber, field: fieldName, value: raw } }
    );
  }
  return fc;
}

function parseOptionalNumber(raw, fieldName, rowNumber) {
  if (!raw) return null;
  const num = Number(raw);
  if (!Number.isFinite(num)) {
    throw new CatalogValidationError(
      `Row ${rowNumber}: Invalid numeric value "${raw}" in column "${fieldName}".`,
      { code: 'INVALID_NUMBER', details: { rowNumber, field: fieldName, value: raw } }
    );
  }
  return num;
}

/**
 * Strict RFC-4180 CSV parser supporting UTF-8 BOM, CRLF/LF/CR, quoted commas,
 * escaped quotes (`""`), multiline quoted cells, and trailing blank lines.
 *
 * @param {string} text
 * @returns {{ headers: string[], rows: Array<{ rowNumber: number, rawRecord: Record<string, string>, normalizedRecord: Record<string, string> }> }}
 */
export function parseCsvText(text) {
  if (typeof text !== 'string') {
    throw new CatalogValidationError('CSV content must be a string.', { code: 'INVALID_CSV' });
  }

  const cleaned = text.startsWith('\uFEFF') ? text.slice(1) : text;
  if (!cleaned.trim()) {
    throw new CatalogValidationError('CSV file is empty.', { code: 'EMPTY_CSV' });
  }

  const records = [];
  let currentRow = [];
  let currentField = '';
  let inQuotes = false;
  let fieldStartLine = 1;
  let rowStartLine = 1;
  let currentLine = 1;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    const next = cleaned[i + 1];

    if (inQuotes) {
      if (ch === '"') {
        if (next === '"') {
          currentField += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        if (ch === '\r') {
          currentField += '\n';
          if (next === '\n') i++;
          currentLine++;
        } else if (ch === '\n') {
          currentField += '\n';
          currentLine++;
        } else {
          currentField += ch;
        }
      }
      continue;
    }

    if (ch === '"') {
      if (currentField.length === 0) {
        inQuotes = true;
        fieldStartLine = currentLine;
      } else {
        // Tolerate literal quotes inside unquoted text only if not starting quote;
        // RFC-4180 treats stray quote mid-field as malformed.
        throw new CatalogValidationError(
          `Line ${currentLine}: Unexpected quote character inside unquoted CSV field.`,
          { code: 'MALFORMED_CSV', details: { line: currentLine } }
        );
      }
    } else if (ch === ',') {
      currentRow.push(currentField);
      currentField = '';
    } else if (ch === '\r' || ch === '\n') {
      currentRow.push(currentField);
      records.push({ lineNumber: rowStartLine, cells: currentRow });
      currentRow = [];
      currentField = '';
      if (ch === '\r' && next === '\n') i++;
      currentLine++;
      rowStartLine = currentLine;
    } else {
      currentField += ch;
    }
  }

  if (inQuotes) {
    throw new CatalogValidationError(
      `Line ${fieldStartLine}: Unclosed quoted field in CSV.`,
      { code: 'UNCLOSED_CSV_QUOTE', details: { line: fieldStartLine } }
    );
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    records.push({ lineNumber: rowStartLine, cells: currentRow });
  }

  // Filter completely blank rows (e.g., trailing empty newlines)
  const nonEmptyRecords = records.filter((rec) =>
    rec.cells.some((cell) => String(cell).trim() !== '')
  );

  if (nonEmptyRecords.length === 0) {
    throw new CatalogValidationError('CSV file contains no header or data rows.', {
      code: 'EMPTY_CSV',
    });
  }

  const headerRecord = nonEmptyRecords[0];
  const headers = headerRecord.cells.map((cell) => String(cell).trim());
  const seenHeaders = new Set();

  for (let idx = 0; idx < headers.length; idx++) {
    const header = headers[idx];
    if (!header) {
      throw new CatalogValidationError(
        `Header column #${idx + 1} is empty. Every CSV column must have a header name.`,
        { code: 'EMPTY_CSV_HEADER', details: { columnIndex: idx + 1 } }
      );
    }
    const lowerKey = header.toLowerCase();
    if (seenHeaders.has(lowerKey)) {
      throw new CatalogValidationError(
        `Duplicate CSV header column "${header}". Header names must be unique.`,
        { code: 'DUPLICATE_CSV_HEADER', details: { header } }
      );
    }
    seenHeaders.add(lowerKey);
  }

  const dataRecords = nonEmptyRecords.slice(1);
  if (dataRecords.length === 0) {
    throw new CatalogValidationError('CSV file contains headers but no register data rows.', {
      code: 'NO_CSV_DATA_ROWS',
    });
  }

  if (dataRecords.length > CATALOG_LIMITS.MAX_CSV_ROWS) {
    throw new CatalogValidationError(
      `CSV exceeds maximum supported row limit of ${CATALOG_LIMITS.MAX_CSV_ROWS} rows (received ${dataRecords.length}).`,
      {
        code: 'CSV_ROW_LIMIT_EXCEEDED',
        details: { maxRows: CATALOG_LIMITS.MAX_CSV_ROWS, rowCount: dataRecords.length },
      }
    );
  }

  const rows = dataRecords.map((rec) => {
    const rawRecord = {};
    const normalizedRecord = {};
    for (let c = 0; c < headers.length; c++) {
      const h = headers[c];
      const val = c < rec.cells.length ? String(rec.cells[c]).trim() : '';
      rawRecord[h] = val;
      normalizedRecord[normalizeHeaderKey(h)] = val;
    }
    return {
      rowNumber: rec.lineNumber,
      rawRecord,
      normalizedRecord,
    };
  });

  return { headers, rows };
}

function parseAccessText(rawAccess, rowNumber) {
  const token = String(rawAccess)
    .trim()
    .toLowerCase()
    .replace(/\s*([/\-+&])\s*/g, '$1')
    .replace(/\s+/g, ' ');
  if (READ_WRITE_TOKENS.has(token)) {
    return { readAllowed: true, writeAllowed: true };
  }
  if (WRITE_ONLY_TOKENS.has(token)) {
    return { readAllowed: false, writeAllowed: true };
  }
  if (READ_ONLY_TOKENS.has(token)) {
    return { readAllowed: true, writeAllowed: false };
  }
  throw new CatalogValidationError(
    `Row ${rowNumber}: Unrecognized access mode "${rawAccess}". Supported values: read, write, or read/write.`,
    { code: 'INVALID_ACCESS_MODE', details: { rowNumber, value: rawAccess } }
  );
}

/**
 * Resolve exact read/write permissions supporting Read Only, Write Only, and Read/Write (Both).
 *
 * Priority:
 *  a) Explicit boolean columns `readAllowed`/`read_allowed` and/or `writeAllowed`/`write_allowed`
 *  b) Text access column `access` / `rw` / `mode` / `permission` / `read_write`
 *  c) Fallback from Modbus function codes (or default Read Only)
 *
 * @param {Record<string, unknown>} row
 * @param {boolean} [isModbus=true]
 * @param {number} [rowNumber=1]
 * @returns {{ readAllowed: boolean, writeAllowed: boolean }}
 */
export function parseAccessMode(row, isModbus = true, rowNumber = 1) {
  const lookup = toNormalizedLookup(row);
  const resolvedRowNum = Number.isInteger(row?.rowNumber) ? row.rowNumber : rowNumber;

  const rawRead = getField(lookup, ['readallowed']);
  const rawWrite = getField(lookup, ['writeallowed']);
  const rawAccess = getField(lookup, ['access', 'rw', 'mode', 'permission', 'readwrite']);

  // Priority (a): Explicit boolean columns
  if (rawRead !== '' || rawWrite !== '') {
    let readAllowed = rawRead !== '' ? parseBoolStrict(rawRead, 'readAllowed', resolvedRowNum) : null;
    let writeAllowed = rawWrite !== '' ? parseBoolStrict(rawWrite, 'writeAllowed', resolvedRowNum) : null;

    if (readAllowed === null || writeAllowed === null) {
      if (rawAccess !== '') {
        const fromText = parseAccessText(rawAccess, resolvedRowNum);
        if (readAllowed === null) readAllowed = fromText.readAllowed;
        if (writeAllowed === null) writeAllowed = fromText.writeAllowed;
      } else {
        if (readAllowed === null) {
          // If only writeAllowed is specified: if false -> read-only; if true -> infer from FC if present else read/write
          if (writeAllowed === false) {
            readAllowed = true;
          } else if (isModbus) {
            const rawFc = getField(lookup, ['functioncode', 'fc', 'readfunctioncode']);
            const fc = rawFc ? parseFunctionCode(rawFc, 'functionCode', resolvedRowNum) : null;
            readAllowed = fc !== null && MODBUS_WRITE_FCS.has(fc) ? false : true;
          } else {
            readAllowed = true;
          }
        }
        if (writeAllowed === null) {
          writeAllowed = false;
        }
      }
    }

    if (!readAllowed && !writeAllowed) {
      throw new CatalogValidationError(
        `Row ${resolvedRowNum}: Point must allow at least read or write (readAllowed and writeAllowed cannot both be false).`,
        { code: 'INVALID_ACCESS_MODE', details: { rowNumber: resolvedRowNum } }
      );
    }
    return { readAllowed, writeAllowed };
  }

  // Priority (b): Text access / rw / mode / permission / read_write column
  if (rawAccess !== '') {
    return parseAccessText(rawAccess, resolvedRowNum);
  }

  // Priority (c): Fallback inference from function codes
  if (isModbus) {
    const rawFc = getField(lookup, ['functioncode', 'fc']);
    const rawReadFc = getField(lookup, ['readfunctioncode']);
    const rawWriteFc = getField(lookup, ['writefunctioncode', 'writefc']);

    const fc = rawFc ? parseFunctionCode(rawFc, 'functionCode', resolvedRowNum) : null;
    const readFc = rawReadFc ? parseFunctionCode(rawReadFc, 'readFunctionCode', resolvedRowNum) : null;
    const writeFc = rawWriteFc ? parseFunctionCode(rawWriteFc, 'writeFunctionCode', resolvedRowNum) : null;

    const hasReadFc = (readFc !== null && MODBUS_READ_FCS.has(readFc)) || (fc !== null && MODBUS_READ_FCS.has(fc));
    const hasWriteFc = (writeFc !== null && MODBUS_WRITE_FCS.has(writeFc)) || (fc !== null && MODBUS_WRITE_FCS.has(fc));

    if (hasReadFc && hasWriteFc) return { readAllowed: true, writeAllowed: true };
    if (hasWriteFc && !hasReadFc) return { readAllowed: false, writeAllowed: true };
    if (hasReadFc && !hasWriteFc) return { readAllowed: true, writeAllowed: false };
  }

  return { readAllowed: true, writeAllowed: false };
}

function detectCsvStyle(headers) {
  const rawSet = new Set(headers);
  const normSet = new Set(headers.map(normalizeHeaderKey));

  const builder2Signals = ['functionCode', 'registerCount', 'dataType', 'readAllowed', 'writeAllowed', 'pollingMs', 'wordOrder'];
  const legacyVfdSignals = ['register_name', 'divide_raw_by', 'write_requires_confirmation', 'address_format', 'function_code', 'register_count'];

  const b2Score = builder2Signals.filter((k) => rawSet.has(k)).length;
  const vfdScore = legacyVfdSignals.filter((k) => rawSet.has(k)).length;

  if (b2Score >= 2 && b2Score >= vfdScore) return 'builder2';
  if (vfdScore >= 2) return 'legacy_vfd';
  if (normSet.has('registername') && normSet.has('dividerawby')) return 'legacy_vfd';
  if (normSet.has('readallowed') || normSet.has('writeallowed')) return 'builder2';
  return 'generic';
}

function normalizeDataType(rawType, isModbus, rowNumber) {
  if (!rawType) {
    return isModbus ? 'UINT16' : 'FLOAT32';
  }
  const key = String(rawType).trim().toUpperCase().replace(/[\s_-]+/g, '');
  const mapped = DATA_TYPE_ALIASES[key];
  if (mapped) return mapped;
  throw new CatalogValidationError(
    `Row ${rowNumber}: Unsupported data type "${rawType}". Supported types: UINT16, INT16, UINT32, INT32, FLOAT32, FLOAT64, BOOL, STRING.`,
    { code: 'INVALID_DATA_TYPE', details: { rowNumber, value: rawType } }
  );
}

function defaultRegisterCount(dataType) {
  if (dataType === 'FLOAT64') return 4;
  if (dataType === 'UINT32' || dataType === 'INT32' || dataType === 'FLOAT32') return 2;
  return 1;
}

function normalizeWordOrder(rawOrder, rowNumber) {
  if (!rawOrder) return 'BE';
  const key = String(rawOrder).trim().toUpperCase().replace(/[\s-]+/g, '_');
  const mapped = WORD_ORDER_ALIASES[key] || WORD_ORDER_ALIASES[key.replace(/_/g, '')];
  if (mapped) return mapped;
  throw new CatalogValidationError(
    `Row ${rowNumber}: Unsupported word order "${rawOrder}". Supported values: BE (ABCD), LE (DCBA), BE_SWAP (BADC), LE_SWAP (CDAB).`,
    { code: 'INVALID_WORD_ORDER', details: { rowNumber, value: rawOrder } }
  );
}

function normalizeExplicitArea(rawArea, rowNumber) {
  if (!rawArea) return null;
  const key = String(rawArea).trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (['holding', 'holding_register', 'holding_registers', 'hr', '4x'].includes(key)) {
    return MODBUS_MEMORY_AREAS.HOLDING_REGISTER;
  }
  if (['input', 'input_register', 'input_registers', 'ir', '3x'].includes(key)) {
    return MODBUS_MEMORY_AREAS.INPUT_REGISTER;
  }
  if (['coil', 'coils', 'do', '0x'].includes(key)) {
    return MODBUS_MEMORY_AREAS.COIL;
  }
  if (['discrete', 'discrete_input', 'discrete_inputs', 'di', '1x'].includes(key)) {
    return MODBUS_MEMORY_AREAS.DISCRETE_INPUT;
  }
  throw new CatalogValidationError(
    `Row ${rowNumber}: Unsupported Modbus memory area "${rawArea}". Expected holding_register, input_register, coil, or discrete_input.`,
    { code: 'INVALID_MEMORY_AREA', details: { rowNumber, value: rawArea } }
  );
}

function parseModbusAddress(rawAddress, rawFormat, rawAddressing, rowNumber) {
  const originalAddress = String(rawAddress || '').trim();
  if (!originalAddress) {
    throw new CatalogValidationError(
      `Row ${rowNumber}: Modbus register address is required.`,
      { code: 'MISSING_ADDRESS', details: { rowNumber } }
    );
  }

  const formatHint = String(rawFormat || '').trim().toLowerCase();
  const addressingHint = String(rawAddressing || '').trim().toLowerCase();

  let addressFormat = 'dec';
  if (formatHint === 'hex' || formatHint === 'hexadecimal' || formatHint === '16' || formatHint === '0x') {
    addressFormat = 'hex';
  } else if (formatHint === 'dec' || formatHint === 'decimal' || formatHint === '10') {
    addressFormat = 'dec';
  } else if (/^0x/i.test(originalAddress) || /h$/i.test(originalAddress) || /[a-fA-F]/.test(originalAddress)) {
    addressFormat = 'hex';
  }

  let parsedValue;
  if (addressFormat === 'hex') {
    const cleanHex = originalAddress.replace(/^0x/i, '').replace(/h$/i, '');
    if (!/^[0-9a-fA-F]+$/.test(cleanHex)) {
      throw new CatalogValidationError(
        `Row ${rowNumber}: Invalid hexadecimal Modbus address "${originalAddress}".`,
        { code: 'INVALID_ADDRESS', details: { rowNumber, value: originalAddress } }
      );
    }
    parsedValue = Number.parseInt(cleanHex, 16);
  } else {
    if (!/^\d+$/.test(originalAddress)) {
      throw new CatalogValidationError(
        `Row ${rowNumber}: Invalid decimal Modbus address "${originalAddress}".`,
        { code: 'INVALID_ADDRESS', details: { rowNumber, value: originalAddress } }
      );
    }
    parsedValue = Number.parseInt(originalAddress, 10);
  }

  const isOneBased =
    addressingHint === 'one_based' ||
    addressingHint === 'one-based' ||
    addressingHint === '1_based' ||
    addressingHint === '1-based' ||
    addressingHint === '1' ||
    addressingHint === 'one' ||
    addressingHint === 'modicon' ||
    addressingHint === 'plc';

  const isZeroBasedExplicit =
    addressingHint === 'zero_based' ||
    addressingHint === 'zero-based' ||
    addressingHint === '0_based' ||
    addressingHint === '0-based' ||
    addressingHint === '0' ||
    addressingHint === 'zero' ||
    addressingHint === 'wire' ||
    addressingHint === 'protocol';

  let wireAddress = parsedValue;
  let inferredArea = null;
  let originalAddressing = rawAddressing || 'zero_based';

  if (isOneBased) {
    originalAddressing = rawAddressing || 'one_based';
    if (addressFormat === 'dec' && parsedValue >= 400001 && parsedValue <= 465536) {
      wireAddress = parsedValue - 400001;
      inferredArea = MODBUS_MEMORY_AREAS.HOLDING_REGISTER;
    } else if (addressFormat === 'dec' && parsedValue >= 300001 && parsedValue <= 365536) {
      wireAddress = parsedValue - 300001;
      inferredArea = MODBUS_MEMORY_AREAS.INPUT_REGISTER;
    } else if (addressFormat === 'dec' && parsedValue >= 100001 && parsedValue <= 165536) {
      wireAddress = parsedValue - 100001;
      inferredArea = MODBUS_MEMORY_AREAS.DISCRETE_INPUT;
    } else if (addressFormat === 'dec' && parsedValue >= 40001 && parsedValue <= 49999) {
      wireAddress = parsedValue - 40001;
      inferredArea = MODBUS_MEMORY_AREAS.HOLDING_REGISTER;
    } else if (addressFormat === 'dec' && parsedValue >= 30001 && parsedValue <= 39999) {
      wireAddress = parsedValue - 30001;
      inferredArea = MODBUS_MEMORY_AREAS.INPUT_REGISTER;
    } else if (addressFormat === 'dec' && parsedValue >= 10001 && parsedValue <= 19999) {
      wireAddress = parsedValue - 10001;
      inferredArea = MODBUS_MEMORY_AREAS.DISCRETE_INPUT;
    } else if (parsedValue >= 1 && parsedValue <= 65536) {
      wireAddress = parsedValue - 1;
    } else {
      throw new CatalogValidationError(
        `Row ${rowNumber}: One-based Modbus address "${originalAddress}" is out of valid range.`,
        { code: 'ADDRESS_OUT_OF_RANGE', details: { rowNumber, value: originalAddress } }
      );
    }
  } else if (!isZeroBasedExplicit && addressFormat === 'dec' && parsedValue > 65535) {
    // Auto-handle 6-digit Modicon notation when zero_based was not explicitly forced
    if (parsedValue >= 400001 && parsedValue <= 465536) {
      wireAddress = parsedValue - 400001;
      inferredArea = MODBUS_MEMORY_AREAS.HOLDING_REGISTER;
      originalAddressing = 'modicon_one_based';
    } else if (parsedValue >= 300001 && parsedValue <= 365536) {
      wireAddress = parsedValue - 300001;
      inferredArea = MODBUS_MEMORY_AREAS.INPUT_REGISTER;
      originalAddressing = 'modicon_one_based';
    } else if (parsedValue >= 100001 && parsedValue <= 165536) {
      wireAddress = parsedValue - 100001;
      inferredArea = MODBUS_MEMORY_AREAS.DISCRETE_INPUT;
      originalAddressing = 'modicon_one_based';
    }
  }

  if (!Number.isInteger(wireAddress) || wireAddress < 0 || wireAddress > 65535) {
    throw new CatalogValidationError(
      `Row ${rowNumber}: Modbus wire address "${originalAddress}" (resolved ${wireAddress}) must be between 0 and 65535.`,
      { code: 'ADDRESS_OUT_OF_RANGE', details: { rowNumber, value: originalAddress, wireAddress } }
    );
  }

  return {
    originalAddress,
    originalAddressFormat: rawFormat || addressFormat,
    originalAddressing,
    addressFormat,
    addressConvention: 'zero_based',
    wireAddress,
    inferredArea,
  };
}

function areaFromFunctionCode(fc) {
  if (fc === 1 || fc === 5 || fc === 15) return MODBUS_MEMORY_AREAS.COIL;
  if (fc === 2) return MODBUS_MEMORY_AREAS.DISCRETE_INPUT;
  if (fc === 4) return MODBUS_MEMORY_AREAS.INPUT_REGISTER;
  if (fc === 3 || fc === 6 || fc === 16) return MODBUS_MEMORY_AREAS.HOLDING_REGISTER;
  return null;
}

function defaultReadFcForArea(area) {
  if (area === MODBUS_MEMORY_AREAS.COIL) return 1;
  if (area === MODBUS_MEMORY_AREAS.DISCRETE_INPUT) return 2;
  if (area === MODBUS_MEMORY_AREAS.INPUT_REGISTER) return 4;
  return 3;
}

function defaultWriteFcForArea(area, registerCount) {
  if (area === MODBUS_MEMORY_AREAS.COIL) return registerCount > 1 ? 15 : 5;
  return registerCount > 1 ? 16 : 6;
}

function formatAccessLabel(readAllowed, writeAllowed) {
  if (readAllowed && writeAllowed) return 'Read / Write';
  if (writeAllowed) return 'Write Only';
  return 'Read Only';
}

function buildNativePointCode(name, index) {
  const suffix = `_${index + 1}`;
  const prefix = 'NATIVE_';
  const maxBody = Math.max(1, CATALOG_LIMITS.MAX_CODE_LEN - prefix.length - suffix.length);
  const body = toCode(name, 'POINT').slice(0, maxBody).replace(/_+$/g, '') || 'POINT';
  return `${prefix}${body}${suffix}`;
}

/**
 * Parse and normalize an uploaded CSV register map for either Modbus or Native protocols.
 *
 * @param {{ csvText: string, protocolCode?: string, fileName?: string }} params
 */
export function normalizeCatalogCsv({ csvText, protocolCode = 'MODBUS_TCP', fileName = 'upload.csv' } = {}) {
  if (typeof csvText !== 'string' || !csvText.trim()) {
    throw new CatalogValidationError('CSV content is required.', { code: 'EMPTY_CSV' });
  }

  const byteSize = new TextEncoder().encode(csvText).length;
  if (byteSize > CATALOG_LIMITS.MAX_CSV_BYTES) {
    throw new CatalogValidationError(
      `CSV payload exceeds maximum size of ${CATALOG_LIMITS.MAX_CSV_BYTES} bytes.`,
      { code: 'CSV_TOO_LARGE', details: { byteSize, maxBytes: CATALOG_LIMITS.MAX_CSV_BYTES } }
    );
  }

  const { headers, rows } = parseCsvText(csvText);
  const format = detectCsvStyle(headers);
  const resolvedProtocolCode = inferProtocolCode(protocolCode || 'MODBUS_TCP');
  const isModbus = MODBUS_PROTOCOL_CODES.has(resolvedProtocolCode);

  const warnings = [];
  const points = [];
  const seenModbusKeys = new Map();
  const seenNativeKeys = new Map();

  let readOnly = 0;
  let writeOnly = 0;
  let readWrite = 0;

  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    const { rowNumber, rawRecord, normalizedRecord: lookup } = row;

    const name = getField(lookup, [
      'name',
      'registername',
      'tag',
      'tagname',
      'pointname',
      'parameter',
      'label',
    ]);
    if (!name) {
      throw new CatalogValidationError(
        `Row ${rowNumber}: Register/point name is required (provide column "name" or "register_name").`,
        { code: 'MISSING_POINT_NAME', details: { rowNumber } }
      );
    }
    if (name.length > CATALOG_LIMITS.MAX_NAME_LEN) {
      throw new CatalogValidationError(
        `Row ${rowNumber}: Point name "${name.slice(0, 40)}..." exceeds ${CATALOG_LIMITS.MAX_NAME_LEN} characters.`,
        { code: 'FIELD_TOO_LONG', details: { rowNumber, field: 'name' } }
      );
    }

    const rawDataType = getField(lookup, ['datatype', 'type', 'valuetype']);
    const dataType = normalizeDataType(rawDataType, isModbus, rowNumber);
    const { readAllowed, writeAllowed } = parseAccessMode(row, isModbus, rowNumber);

    if (readAllowed && writeAllowed) readWrite++;
    else if (writeAllowed) writeOnly++;
    else readOnly++;

    // Scaling & offset
    const rawScale = getField(lookup, ['scale', 'multiplier', 'gain', 'factor']);
    const rawDivisor = getField(lookup, ['dividerawby', 'divisor']);
    let scale = 1;
    let scalingStatus = 'source_defined';

    if (rawScale !== '') {
      const parsedScale = parseOptionalNumber(rawScale, 'scale', rowNumber);
      if (parsedScale === 0) {
        throw new CatalogValidationError(
          `Row ${rowNumber}: Scale cannot be 0.`,
          { code: 'INVALID_SCALE', details: { rowNumber } }
        );
      }
      scale = parsedScale;
    } else if (rawDivisor !== '') {
      const parsedDivisor = parseOptionalNumber(rawDivisor, 'divide_raw_by', rowNumber);
      if (parsedDivisor === 0) {
        throw new CatalogValidationError(
          `Row ${rowNumber}: divide_raw_by cannot be 0.`,
          { code: 'INVALID_SCALE', details: { rowNumber } }
        );
      }
      scale = 1 / parsedDivisor;
    } else {
      scalingStatus = 'identity';
    }

    const rawOffset = getField(lookup, ['offset', 'valueoffset', 'bias']);
    const valueOffset = rawOffset !== '' ? parseOptionalNumber(rawOffset, 'offset', rowNumber) : null;

    const unit = getField(lookup, ['unit', 'units', 'engunit', 'engineeringunit']) || null;
    const notes = getField(lookup, ['notes', 'note', 'description', 'desc', 'comment', 'comments']) || null;

    // Defaults
    const rawEnabled = getField(lookup, ['enabled', 'enableddefault', 'active']);
    const enabledDefault = rawEnabled !== '' ? parseBoolStrict(rawEnabled, 'enabled', rowNumber) : true;

    const rawPolling = getField(lookup, ['pollingms', 'pollms', 'intervalms', 'scanratems']);
    let pollingMs = 1000;
    if (rawPolling !== '') {
      const parsedPoll = parseOptionalNumber(rawPolling, 'pollingMs', rowNumber);
      if (!Number.isInteger(parsedPoll) || parsedPoll < 50 || parsedPoll > 86400000) {
        throw new CatalogValidationError(
          `Row ${rowNumber}: pollingMs "${rawPolling}" must be an integer between 50 and 86400000.`,
          { code: 'INVALID_POLLING_MS', details: { rowNumber, value: rawPolling } }
        );
      }
      pollingMs = parsedPoll;
    }

    const rawWriteMin = getField(lookup, ['writemin', 'min', 'minvalue']);
    const rawWriteMax = getField(lookup, ['writemax', 'max', 'maxvalue']);
    const writeMin = rawWriteMin !== '' ? parseOptionalNumber(rawWriteMin, 'writeMin', rowNumber) : null;
    const writeMax = rawWriteMax !== '' ? parseOptionalNumber(rawWriteMax, 'writeMax', rowNumber) : null;
    if (writeMin !== null && writeMax !== null && writeMin > writeMax) {
      throw new CatalogValidationError(
        `Row ${rowNumber}: writeMin (${writeMin}) cannot exceed writeMax (${writeMax}).`,
        { code: 'INVALID_WRITE_RANGE', details: { rowNumber, writeMin, writeMax } }
      );
    }

    const rawConfirm = getField(lookup, ['confirmationrequired', 'writerequiresconfirmation', 'confirm']);
    const confirmationRequired = rawConfirm !== ''
      ? parseBoolStrict(rawConfirm, 'confirmationRequired', rowNumber)
      : true;

    const rawSafeTest = getField(lookup, ['safetest']);
    const safeTest = rawSafeTest !== '' ? parseBoolStrict(rawSafeTest, 'safeTest', rowNumber) : false;

    const defaults = {
      enabled_default: enabledDefault ? 1 : 0,
      polling_ms: pollingMs,
      write_min: writeMin,
      write_max: writeMax,
      confirmation_required: confirmationRequired ? 1 : 0,
      safe_test: safeTest ? 1 : 0,
    };

    const mapping = {
      read_allowed: readAllowed,
      write_allowed: writeAllowed,
    };

    if (isModbus) {
      const rawAddress = getField(lookup, [
        'address',
        'register',
        'registeraddress',
        'regaddress',
        'modbusaddress',
        'addr',
        'wireaddress',
      ]);
      const rawAddrFormat = getField(lookup, ['addressformat', 'format']);
      const rawAddressing = getField(lookup, ['addressing', 'addressconvention', 'indexing', 'base']);

      const parsedAddr = parseModbusAddress(rawAddress, rawAddrFormat, rawAddressing, rowNumber);

      const rawRegCount = getField(lookup, ['registercount', 'registers', 'words', 'length', 'count']);
      let registerCount = defaultRegisterCount(dataType);
      if (rawRegCount !== '') {
        const parsedCount = parseOptionalNumber(rawRegCount, 'registerCount', rowNumber);
        if (!Number.isInteger(parsedCount) || parsedCount < 1 || parsedCount > 125) {
          throw new CatalogValidationError(
            `Row ${rowNumber}: registerCount "${rawRegCount}" must be an integer between 1 and 125.`,
            { code: 'INVALID_REGISTER_COUNT', details: { rowNumber, value: rawRegCount } }
          );
        }
        registerCount = parsedCount;
      }

      const rawWordOrder = getField(lookup, ['wordorder', 'byteorder', 'endian', 'endianness']);
      const wordOrder = normalizeWordOrder(rawWordOrder, rowNumber);

      const rawFc = getField(lookup, ['functioncode', 'fc']);
      const rawReadFc = getField(lookup, ['readfunctioncode']);
      const rawWriteFc = getField(lookup, ['writefunctioncode', 'writefc']);
      const fc = rawFc ? parseFunctionCode(rawFc, 'functionCode', rowNumber) : null;
      const explicitReadFc = rawReadFc ? parseFunctionCode(rawReadFc, 'readFunctionCode', rowNumber) : null;
      const explicitWriteFc = rawWriteFc ? parseFunctionCode(rawWriteFc, 'writeFunctionCode', rowNumber) : null;

      const rawArea = getField(lookup, ['area', 'memoryarea', 'registertype']);
      const explicitArea = normalizeExplicitArea(rawArea, rowNumber);
      const areaExplicit = explicitArea !== null;

      let memoryArea =
        explicitArea ||
        parsedAddr.inferredArea ||
        areaFromFunctionCode(explicitReadFc) ||
        areaFromFunctionCode(fc) ||
        areaFromFunctionCode(explicitWriteFc) ||
        (dataType === 'BOOL'
          ? (writeAllowed ? MODBUS_MEMORY_AREAS.COIL : MODBUS_MEMORY_AREAS.DISCRETE_INPUT)
          : MODBUS_MEMORY_AREAS.HOLDING_REGISTER);

      let areaUpgraded = false;
      if (
        writeAllowed &&
        (memoryArea === MODBUS_MEMORY_AREAS.INPUT_REGISTER ||
          memoryArea === MODBUS_MEMORY_AREAS.DISCRETE_INPUT)
      ) {
        if (areaExplicit) {
          throw new CatalogValidationError(
            `Row ${rowNumber}: Memory area "${memoryArea}" is read-only in Modbus and cannot have write access enabled. Change area to "holding_register" or "coil".`,
            { code: 'NON_WRITABLE_AREA', details: { rowNumber, memoryArea } }
          );
        }
        const upgraded =
          memoryArea === MODBUS_MEMORY_AREAS.INPUT_REGISTER
            ? MODBUS_MEMORY_AREAS.HOLDING_REGISTER
            : MODBUS_MEMORY_AREAS.COIL;
        warnings.push(
          `Row ${rowNumber} ("${name}"): Auto-upgraded inferred area "${memoryArea}" to "${upgraded}" because write access is enabled.`
        );
        memoryArea = upgraded;
        areaUpgraded = true;
      }

      let readFunctionCode = null;
      if (readAllowed) {
        if (!areaUpgraded && explicitReadFc !== null && MODBUS_READ_FCS.has(explicitReadFc)) {
          readFunctionCode = explicitReadFc;
        } else if (!areaUpgraded && fc !== null && MODBUS_READ_FCS.has(fc)) {
          readFunctionCode = fc;
        } else {
          readFunctionCode = defaultReadFcForArea(memoryArea);
        }
      }

      let writeFunctionCode = null;
      if (writeAllowed) {
        const allowedWriteFcs =
          memoryArea === MODBUS_MEMORY_AREAS.COIL
            ? [5, 15]
            : registerCount > 1
              ? [16]
              : [6, 16];
        const candidateWriteFc =
          explicitWriteFc !== null && MODBUS_WRITE_FCS.has(explicitWriteFc)
            ? explicitWriteFc
            : fc !== null && MODBUS_WRITE_FCS.has(fc)
              ? fc
              : null;

        if (candidateWriteFc !== null && allowedWriteFcs.includes(candidateWriteFc)) {
          writeFunctionCode = candidateWriteFc;
        } else {
          writeFunctionCode = defaultWriteFcForArea(memoryArea, registerCount);
          if (candidateWriteFc !== null) {
            warnings.push(
              `Row ${rowNumber}: Write function code FC${candidateWriteFc} is incompatible with ${memoryArea} (${registerCount} reg); normalized to FC${writeFunctionCode}.`
            );
          }
        }
      }

      const dedupKey = `${memoryArea}:${parsedAddr.wireAddress}`;
      if (seenModbusKeys.has(dedupKey)) {
        const prevRow = seenModbusKeys.get(dedupKey);
        const hexLabel = `0x${parsedAddr.wireAddress.toString(16).toUpperCase().padStart(4, '0')}`;
        throw new CatalogValidationError(
          `Row ${rowNumber}: Duplicate Modbus address "${parsedAddr.originalAddress}" (${memoryArea} ${hexLabel}) already defined at row ${prevRow}.`,
          {
            code: 'DUPLICATE_MODBUS_ADDRESS',
            details: { rowNumber, previousRow: prevRow, memoryArea, wireAddress: parsedAddr.wireAddress },
          }
        );
      }
      seenModbusKeys.set(dedupKey, rowNumber);

      const pointCode = `MODBUS_${memoryArea.toUpperCase()}_${parsedAddr.wireAddress
        .toString(16)
        .toUpperCase()
        .padStart(4, '0')}`;

      points.push({
        point: {
          point_code: pointCode,
          name,
          data_type: dataType,
          unit,
          scale,
          value_offset: valueOffset,
          scaling_status: scalingStatus,
          review_issues: '[]',
          source_row_number: rowNumber,
          source_record: JSON.stringify(rawRecord),
          notes,
        },
        mapping,
        modbus: {
          memory_area: memoryArea,
          wire_address: parsedAddr.wireAddress,
          original_address: parsedAddr.originalAddress,
          original_address_format: parsedAddr.originalAddressFormat,
          original_addressing: parsedAddr.originalAddressing,
          address_format: parsedAddr.addressFormat,
          address_convention: parsedAddr.addressConvention,
          read_function_code: readFunctionCode,
          write_function_code: writeFunctionCode,
          register_count: registerCount,
          word_order: wordOrder,
        },
        native: null,
        defaults,
      });
    } else {
      // Non-Modbus / Native protocol mapping
      const hasPrimaryNameCol = Boolean(
        getField(lookup, ['name', 'registername', 'pointname', 'parameter', 'label'])
      );
      const rawTagName = getField(lookup, ['tagname']);

      let displayAddress = getField(lookup, [
        'address',
        'nodeid',
        'topic',
        'tagaddress',
        'pcccaddress',
        'item',
        'path',
        'register',
        's7address',
        'device',
      ]);

      if (!displayAddress && hasPrimaryNameCol && rawTagName) {
        displayAddress = rawTagName;
      }

      const objectType = getField(lookup, ['objecttype']);
      const objectInstance = getField(lookup, ['objectinstance']);
      const propertyId = getField(lookup, ['propertyid']);
      const pointGroup = getField(lookup, ['pointgroup']);
      const pointIndex = getField(lookup, ['pointindex']);
      const dbNumber = getField(lookup, ['dbnumber', 'db']);
      const byteOffset = getField(lookup, ['byteoffset']);
      const bitOffset = getField(lookup, ['bitoffset', 'bit']);

      if (!displayAddress) {
        if (objectType && objectInstance) {
          displayAddress = `${objectType}:${objectInstance}${propertyId ? `.${propertyId}` : ''}`;
        } else if (pointGroup && pointIndex !== '') {
          displayAddress = `${pointGroup}:${pointIndex}`;
        } else if (dbNumber && byteOffset) {
          displayAddress = `DB${dbNumber}.DBB${byteOffset}${bitOffset !== '' ? `.${bitOffset}` : ''}`;
        } else if (objectInstance) {
          displayAddress = objectInstance;
        }
      }

      if (!displayAddress) {
        throw new CatalogValidationError(
          `Row ${rowNumber}: Native point "${name}" is missing an address/nodeId/topic/tagName/objectInstance value.`,
          { code: 'MISSING_ADDRESS', details: { rowNumber, name } }
        );
      }

      const mappingFields = { address: displayAddress };
      for (const [origHeader, rawVal] of Object.entries(rawRecord)) {
        if (rawVal === '') continue;
        const norm = normalizeHeaderKey(origHeader);
        // Preserve EtherNet/IP `tagName` inside mappingFields whenever a separate point-name column exists.
        if (norm === 'tagname' && hasPrimaryNameCol) {
          mappingFields[origHeader] = rawVal;
          continue;
        }
        if (STANDARD_COMMON_KEYS.has(norm)) continue;
        mappingFields[origHeader] = rawVal;
      }

      const identityParts = [displayAddress];
      if (objectType) identityParts.push(`ot=${objectType}`);
      if (objectInstance && objectInstance !== displayAddress) identityParts.push(`oi=${objectInstance}`);
      if (propertyId) identityParts.push(`prop=${propertyId}`);
      if (bitOffset !== '') identityParts.push(`bit=${bitOffset}`);
      const identityKey = identityParts.join('|');

      if (seenNativeKeys.has(identityKey)) {
        const prevRow = seenNativeKeys.get(identityKey);
        throw new CatalogValidationError(
          `Row ${rowNumber}: Duplicate native point address "${displayAddress}" already defined at row ${prevRow}.`,
          {
            code: 'DUPLICATE_NATIVE_ADDRESS',
            details: { rowNumber, previousRow: prevRow, displayAddress, identityKey },
          }
        );
      }
      seenNativeKeys.set(identityKey, rowNumber);

      const pointCode = buildNativePointCode(name, index);

      points.push({
        point: {
          point_code: pointCode,
          name,
          data_type: dataType,
          unit,
          scale,
          value_offset: valueOffset,
          scaling_status: scalingStatus,
          review_issues: '[]',
          source_row_number: rowNumber,
          source_record: JSON.stringify(rawRecord),
          notes,
        },
        mapping,
        modbus: null,
        native: {
          display_address: displayAddress,
          identity_key: identityKey,
          mapping_fields: mappingFields,
        },
        defaults,
      });
    }
  }

  const hardwareWritesEnabled = points.some((p) => p.mapping.write_allowed);
  const accessSummary = {
    readOnly,
    writeOnly,
    readWrite,
    writableTotal: writeOnly + readWrite,
  };

  const samplePoints = points.slice(0, CATALOG_LIMITS.PREVIEW_SAMPLE_ROWS).map((entry) => ({
    rowNumber: entry.point.source_row_number,
    pointCode: entry.point.point_code,
    name: entry.point.name,
    address: entry.modbus
      ? entry.modbus.original_address
      : entry.native.display_address,
    displayAddress: entry.modbus
      ? `${entry.modbus.original_address} (0x${entry.modbus.wire_address.toString(16).toUpperCase().padStart(4, '0')})`
      : entry.native.display_address,
    dataType: entry.point.data_type,
    unit: entry.point.unit || '',
    scale: entry.point.scale,
    offset: entry.point.value_offset ?? 0,
    readAllowed: entry.mapping.read_allowed,
    writeAllowed: entry.mapping.write_allowed,
    accessLabel: formatAccessLabel(entry.mapping.read_allowed, entry.mapping.write_allowed),
    memoryArea: entry.modbus ? entry.modbus.memory_area : null,
    wireAddress: entry.modbus ? entry.modbus.wire_address : null,
    readFunctionCode: entry.modbus ? entry.modbus.read_function_code : null,
    writeFunctionCode: entry.modbus ? entry.modbus.write_function_code : null,
    registerCount: entry.modbus ? entry.modbus.register_count : null,
    wordOrder: entry.modbus ? entry.modbus.word_order : null,
    pollingMs: entry.defaults.polling_ms,
    enabled: Boolean(entry.defaults.enabled_default),
    writeMin: entry.defaults.write_min,
    writeMax: entry.defaults.write_max,
    confirmationRequired: Boolean(entry.defaults.confirmation_required),
    safeTest: Boolean(entry.defaults.safe_test),
    notes: entry.point.notes || '',
    nativeMapping: entry.native
      ? {
          displayAddress: entry.native.display_address,
          identityKey: entry.native.identity_key,
          mappingFields: entry.native.mapping_fields,
        }
      : null,
  }));

  return {
    fileName: String(fileName || 'upload.csv').trim() || 'upload.csv',
    protocolCode: resolvedProtocolCode,
    format,
    isModbus,
    totalPoints: points.length,
    accessSummary,
    hardwareWritesEnabled,
    warnings,
    headers,
    points,
    samplePoints,
  };
}
