import {fingerprint} from './mappingImport.mjs';
import {maxPayload} from './rawTcpProfile.mjs';

export const RAW_TCP_TYPE_WIDTHS = {
  boolean: 1,
  int16: 2,
  uint16: 2,
  int32: 4,
  uint32: 4,
  float32: 4,
  number: 8,
};

const TYPE_ALIASES = {
  bool: 'boolean',
  boolean: 'boolean',
  int: 'int16',
  int16: 'int16',
  s16: 'int16',
  short: 'int16',
  uint: 'uint16',
  uint16: 'uint16',
  u16: 'uint16',
  word: 'uint16',
  dint: 'int32',
  int32: 'int32',
  s32: 'int32',
  udint: 'uint32',
  uint32: 'uint32',
  u32: 'uint32',
  dword: 'uint32',
  real: 'float32',
  float: 'float32',
  float32: 'float32',
  f32: 'float32',
  lreal: 'number',
  double: 'number',
  float64: 'number',
  f64: 'number',
  number: 'number',
  string: 'string',
  str: 'string',
  text: 'string',
};

const VALID_ORDERS = new Set(['BE', 'LE', 'BE_SWAP', 'LE_SWAP']);

export function normalizeRawTcpType(raw) {
  const key = String(raw ?? '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  const mapped = TYPE_ALIASES[key];
  if (!mapped) throw new Error('Unsupported Raw TCP data type: ' + String(raw ?? '') + '. Use BOOL, INT, UINT, DINT, UDINT, REAL, LREAL or STRING.');
  return mapped;
}

export function rawTcpByteWidth(type, byteLength) {
  if (type === 'string') {
    const len = byteLength === undefined || byteLength === null || byteLength === '' ? 16 : Number(byteLength);
    if (!Number.isInteger(len) || len < 1 || len > 4096) throw new Error('String byte length must be an integer from 1 to 4096.');
    return len;
  }
  const width = RAW_TCP_TYPE_WIDTHS[type];
  if (!width) throw new Error('Unsupported Raw TCP data type: ' + type);
  return width;
}

function sanitizeIdentifier(value, fallback) {
  const cleaned = String(value ?? '').trim().replace(/[^\w.\-\[\] ]+/g, '_').replace(/\s+/g, '_');
  return cleaned || fallback;
}

// Parses TIA-style type specs from prompts such as:
//   "INT, REAL, DINT, Array[4] of INT"
//   "Array[1..8] of INT"
//   "REAL[4], STRING[12]"
export function parseRawTcpPromptSpec(text, area, defaultType = 'int16', byteOrder = 'BE') {
  const raw = String(text ?? '').trim();
  if (!raw) return [];
  // Pure integer count (e.g. "8") -> 8 scalar rows of defaultType
  if (/^\d+$/.test(raw)) {
    const count = Number(raw);
    if (!Number.isInteger(count) || count < 0 || count > 256) throw new Error('Row count must be between 0 and 256.');
    const type = normalizeRawTcpType(defaultType);
    return Array.from({length: count}, () => ({area, kind: 'scalar', dataType: type, byteOrder}));
  }
  const items = raw.split(/[;,]+/).map(s => s.trim()).filter(Boolean);
  const rows = [];
  for (const item of items) {
    // Pattern 1: "Array[8] of INT" or "Array[1..8] of REAL" or "Array[0..7] of DINT"
    const arrOf = item.match(/^array\s*\[\s*(?:(\d+)\s*\.\.\s*)?(\d+)\s*\]\s*(?:of\s+)?([a-z0-9_]+)(?:\s*\(\s*(\d+)\s*\))?$/i);
    if (arrOf) {
      const start = arrOf[1] !== undefined ? Number(arrOf[1]) : 1;
      const end = Number(arrOf[2]);
      const size = arrOf[1] !== undefined ? (end - start + 1) : end;
      if (!Number.isInteger(size) || size < 1 || size > 256) throw new Error('Array size must be between 1 and 256: ' + item);
      const dataType = normalizeRawTcpType(arrOf[3]);
      const byteLength = dataType === 'string' ? Number(arrOf[4] || 16) : undefined;
      rows.push({area, kind: 'array', dataType, arraySize: size, ...(byteLength ? {byteLength} : {}), byteOrder});
      continue;
    }
    // Pattern 2: "STRING[16]" or "STRING(16)"
    const strLen = item.match(/^(?:string|str|text)\s*[\[(]\s*(\d+)\s*[\])]$/i);
    if (strLen) {
      rows.push({area, kind: 'scalar', dataType: 'string', byteLength: Number(strLen[1]), byteOrder});
      continue;
    }
    // Pattern 3: "INT[8]" or "REAL[4]" (shorthand array)
    const shortArr = item.match(/^([a-z0-9_]+)\s*\[\s*(\d+)\s*\]$/i);
    if (shortArr) {
      const size = Number(shortArr[2]);
      if (!Number.isInteger(size) || size < 1 || size > 256) throw new Error('Array size must be between 1 and 256: ' + item);
      const dataType = normalizeRawTcpType(shortArr[1]);
      rows.push({area, kind: 'array', dataType, arraySize: size, byteOrder});
      continue;
    }
    // Pattern 4: "4x INT" or "4 x REAL"
    const repeat = item.match(/^(\d+)\s*[x×]\s*([a-z0-9_]+)$/i);
    if (repeat) {
      const count = Number(repeat[1]);
      if (!Number.isInteger(count) || count < 1 || count > 256) throw new Error('Row count must be between 1 and 256: ' + item);
      const dataType = normalizeRawTcpType(repeat[2]);
      for (let i = 0; i < count; i++) rows.push({area, kind: 'scalar', dataType, byteOrder});
      continue;
    }
    // Pattern 5: Plain scalar type ("INT", "REAL", "DINT", "BOOL", "STRING", ...)
    const dataType = normalizeRawTcpType(item);
    rows.push({area, kind: 'scalar', dataType, ...(dataType === 'string' ? {byteLength: 16} : {}), byteOrder});
  }
  return rows;
}

export function buildRawTcpLayout(device, spec, existingMappings = []) {
  if (!spec || typeof spec !== 'object' || !Array.isArray(spec.rows)) {
    throw new Error('Raw TCP layout rows are required.');
  }
  const defaultOrder = spec.byteOrder ? String(spec.byteOrder).toUpperCase() : 'BE';
  if (!VALID_ORDERS.has(defaultOrder)) throw new Error('Byte order must be BE, LE, BE_SWAP or LE_SWAP.');
  const tiaAlign = spec.tiaAlign === true;
  const savedWrites = existingMappings.filter(m => m.deviceId === device.id && m.streamWrite);
  const savedGroups = new Set(savedWrites.map(m => m.streamWrite.groupId));
  const previousGroup = savedGroups.size === 1 ? savedWrites[0].streamWrite.groupId : undefined;
  const sendGroupId = spec.sendGroupId || !previousGroup
    ? sanitizeIdentifier(spec.sendGroupId || (device.name + '_send_area'), 'send_area').slice(0, 80)
    : previousGroup;

  let receiveCursor = 0;
  let sendCursor = 0;
  let receiveIndex = 0;
  let sendIndex = 0;
  const pendingMappings = [];
  const usedTags = new Set();

  const makeUniqueTag = base => {
    let candidate = base;
    let suffix = 2;
    while (usedTags.has(candidate)) candidate = `${base}_${suffix++}`;
    usedTags.add(candidate);
    return candidate;
  };

  for (const rawRow of spec.rows) {
    if (!rawRow || typeof rawRow !== 'object') throw new Error('Invalid Raw TCP layout row.');
    const area = rawRow.area === 'send' || rawRow.area === 'write' ? 'send' : 'receive';
    const kind = rawRow.kind === 'array' ? 'array' : 'scalar';
    const dataType = normalizeRawTcpType(rawRow.dataType);
    const width = rawTcpByteWidth(dataType, rawRow.byteLength);
    const order = rawRow.byteOrder ? String(rawRow.byteOrder).toUpperCase() : defaultOrder;
    if (!VALID_ORDERS.has(order)) throw new Error('Byte order must be BE, LE, BE_SWAP or LE_SWAP.');

    let cursor = area === 'receive' ? receiveCursor : sendCursor;
    if (tiaAlign && width >= 2 && cursor % 2 !== 0) cursor += 1;

    const hasExplicitOffset = rawRow.byteOffset !== undefined && rawRow.byteOffset !== null && rawRow.byteOffset !== '';
    let startOffset = cursor;
    if (hasExplicitOffset) {
      const explicit = Number(rawRow.byteOffset);
      if (!Number.isInteger(explicit) || explicit < 0 || explicit > maxPayload) {
        throw new Error('Byte offset must be a non-negative integer.');
      }
      startOffset = explicit;
    }

    const rowNumber = area === 'receive' ? ++receiveIndex : ++sendIndex;
    const defaultLabel = area === 'receive' ? `Recv_${rowNumber}` : `Send_${rowNumber}`;
    const displayBase = String(rawRow.name ?? '').trim() || defaultLabel;
    const tagBase = sanitizeIdentifier(displayBase, defaultLabel);

    if (kind === 'array') {
      const size = Number(rawRow.arraySize);
      if (!Number.isInteger(size) || size < 1 || size > 256) {
        throw new Error('Array size must be an integer from 1 to 256 for ' + displayBase + '.');
      }
      const endOffset = startOffset + size * width;
      if (endOffset > maxPayload) throw new Error('Raw TCP layout exceeds 65536 bytes.');
      for (let i = 1; i <= size; i++) {
        const byteOffset = startOffset + (i - 1) * width;
        const displayName = `${displayBase}[${i}]`;
        const tag = makeUniqueTag(`${device.name}.${tagBase}_${i}`);
        const driverFields = {
          byteOffset,
          byteOrder: order,
          ...(dataType === 'string' ? {byteLength: width} : {}),
        };
        pendingMappings.push({
          area,
          mapping: {
            id: fingerprint([device.id, 'raw-layout', area, tag, byteOffset]).slice(0, 32),
            deviceId: device.id,
            tag,
            displayName,
            type: dataType,
            scale: 1,
            offset: 0,
            enabled: true,
            access: area === 'receive' ? 'read' : 'write',
            driverFields,
          },
        });
      }
      cursor = Math.max(cursor, endOffset);
    } else {
      const endOffset = startOffset + width;
      if (endOffset > maxPayload) throw new Error('Raw TCP layout exceeds 65536 bytes.');
      const tag = makeUniqueTag(`${device.name}.${tagBase}`);
      const driverFields = {
        byteOffset: startOffset,
        byteOrder: order,
        ...(dataType === 'string' ? {byteLength: width} : {}),
        ...(dataType === 'boolean' && rawRow.bitIndex !== undefined && rawRow.bitIndex !== null && rawRow.bitIndex !== ''
          ? {bitIndex: Number(rawRow.bitIndex)} : {}),
      };
      pendingMappings.push({
        area,
        mapping: {
          id: fingerprint([device.id, 'raw-layout', area, tag, startOffset]).slice(0, 32),
          deviceId: device.id,
          tag,
          displayName: displayBase,
          type: dataType,
          scale: 1,
          offset: 0,
          enabled: true,
          access: area === 'receive' ? 'read' : 'write',
          driverFields,
        },
      });
      cursor = Math.max(cursor, endOffset);
    }

    if (area === 'receive') receiveCursor = cursor;
    else sendCursor = cursor;
  }

  const explicitRecv = spec.receiveFrameBytes !== undefined && spec.receiveFrameBytes !== null && spec.receiveFrameBytes !== ''
    ? Number(spec.receiveFrameBytes) : undefined;
  const explicitSend = spec.sendFrameBytes !== undefined && spec.sendFrameBytes !== null && spec.sendFrameBytes !== ''
    ? Number(spec.sendFrameBytes) : undefined;

  if (explicitRecv !== undefined && (!Number.isInteger(explicitRecv) || explicitRecv < Math.max(1, receiveCursor) || explicitRecv > maxPayload)) {
    throw new Error('Receive frame size must cover all Receive Area bytes (' + receiveCursor + '–' + maxPayload + ').');
  }
  if (explicitSend !== undefined && (!Number.isInteger(explicitSend) || explicitSend < Math.max(1, sendCursor) || explicitSend > maxPayload)) {
    throw new Error('Send frame size must cover all Send Area bytes (' + sendCursor + '–' + maxPayload + ').');
  }

  const receiveFrameBytes = explicitRecv ?? (receiveCursor > 0 ? receiveCursor : undefined);
  const savedSend = savedWrites.find(m => m.streamWrite.groupId === sendGroupId)?.streamWrite.frameBytes ?? 0;
  const sendFrameBytes = explicitSend ?? (sendCursor > 0 ? Math.max(sendCursor, savedSend) : undefined);

  const mappings = pendingMappings.map(({area, mapping}) => {
    if (area === 'send' && sendFrameBytes) {
      return {
        ...mapping,
        streamWrite: {groupId: sendGroupId, frameBytes: sendFrameBytes},
        writeEnabled: true,
      };
    }
    return mapping;
  });

  const nextDevice = {
    ...device,
    driverConfig: {
      ...(device.driverConfig || {}),
    },
  };
  if (nextDevice.driverConfig.framing === 'fixed') {
    if (receiveFrameBytes) nextDevice.driverConfig.frameBytes = explicitRecv ?? receiveFrameBytes;
    else if (!nextDevice.driverConfig.frameBytes && sendFrameBytes) nextDevice.driverConfig.frameBytes = sendFrameBytes;
  }

  return {
    device: nextDevice,
    mappings,
    receiveFrameBytes: receiveFrameBytes ?? 0,
    sendFrameBytes: sendFrameBytes ?? 0,
  };
}
