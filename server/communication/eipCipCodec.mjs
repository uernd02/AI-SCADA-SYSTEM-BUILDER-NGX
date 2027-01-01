export const CIP_SERVICE = Object.freeze({
  GET_ATTRIBUTE_SINGLE: 0x0E,
  SET_ATTRIBUTE_SINGLE: 0x10,
  EXECUTE_PCCC: 0x4B,
  READ_TAG: 0x4C,
  WRITE_TAG: 0x4D,
  UNCONNECTED_SEND: 0x52,
  GET_INSTANCE_ATTRIBUTE_LIST: 0x55,
});

export const CIP_CLASS = Object.freeze({
  IDENTITY: 0x01,
  ASSEMBLY: 0x04,
  CONNECTION_MANAGER: 0x06,
  PARAMETER: 0x0F,
  PCCC: 0x67,
  SYMBOL: 0x6B,
});

export const CIP_TYPE = Object.freeze({
  STRUCT: 0x00A0,
  BOOL: 0x00C1,
  SINT: 0x00C2,
  INT: 0x00C3,
  DINT: 0x00C4,
  LINT: 0x00C5,
  USINT: 0x00C6,
  UINT: 0x00C7,
  UDINT: 0x00C8,
  ULINT: 0x00C9,
  REAL: 0x00CA,
  LREAL: 0x00CB,
  STIME: 0x00CC,
  STRING: 0x00D0,
  BYTE: 0x00D1,
  WORD: 0x00D2,
  DWORD: 0x00D3,
  SHORT_STRING: 0x00DA,
  LOGIX_STRING: 0x02A0,
});

export const LOGIX_STRING_STRUCT_HANDLE = 0x0FCE;

export const PCCC_FILE_TYPE = Object.freeze({
  O: 0x8B,
  I: 0x8C,
  S: 0x84,
  B: 0x85,
  T: 0x86,
  C: 0x87,
  R: 0x88,
  N: 0x89,
  F: 0x8A,
  L: 0x91,
});

const PCCC_DEFAULT_FILE_NUMBER = Object.freeze({
  O: 0,
  I: 1,
  S: 2,
  B: 3,
  T: 4,
  C: 5,
  R: 6,
  N: 7,
  F: 8,
  L: 9,
});

const PCCC_TIMER_FIELDS = Object.freeze({
  PRE: { subElement: 1, bitIndex: null, mergeType: 'int16' },
  ACC: { subElement: 2, bitIndex: null, mergeType: 'int16' },
  EN: { subElement: 0, bitIndex: 15, mergeType: 'boolean' },
  TT: { subElement: 0, bitIndex: 14, mergeType: 'boolean' },
  DN: { subElement: 0, bitIndex: 13, mergeType: 'boolean' },
});

const PCCC_COUNTER_FIELDS = Object.freeze({
  PRE: { subElement: 1, bitIndex: null, mergeType: 'int16' },
  ACC: { subElement: 2, bitIndex: null, mergeType: 'int16' },
  CU: { subElement: 0, bitIndex: 15, mergeType: 'boolean' },
  CD: { subElement: 0, bitIndex: 14, mergeType: 'boolean' },
  DN: { subElement: 0, bitIndex: 13, mergeType: 'boolean' },
  OV: { subElement: 0, bitIndex: 12, mergeType: 'boolean' },
  UN: { subElement: 0, bitIndex: 11, mergeType: 'boolean' },
  UA: { subElement: 0, bitIndex: 10, mergeType: 'boolean' },
});

const PCCC_CONTROL_FIELDS = Object.freeze({
  LEN: { subElement: 1, bitIndex: null, mergeType: 'int16' },
  POS: { subElement: 2, bitIndex: null, mergeType: 'int16' },
  EN: { subElement: 0, bitIndex: 15, mergeType: 'boolean' },
  EU: { subElement: 0, bitIndex: 14, mergeType: 'boolean' },
  DN: { subElement: 0, bitIndex: 13, mergeType: 'boolean' },
  EM: { subElement: 0, bitIndex: 12, mergeType: 'boolean' },
  ER: { subElement: 0, bitIndex: 11, mergeType: 'boolean' },
  UL: { subElement: 0, bitIndex: 10, mergeType: 'boolean' },
  IN: { subElement: 0, bitIndex: 9, mergeType: 'boolean' },
  FD: { subElement: 0, bitIndex: 8, mergeType: 'boolean' },
});

const CIP_GENERAL_STATUS_TEXT = Object.freeze({
  0x00: 'Success',
  0x01: 'Connection failure',
  0x02: 'Resource unavailable',
  0x03: 'Invalid parameter value',
  0x04: 'Path segment error',
  0x05: 'Path destination unknown',
  0x06: 'Partial transfer',
  0x07: 'Connection lost',
  0x08: 'Service not supported',
  0x09: 'Invalid attribute value',
  0x0A: 'Attribute list error',
  0x0B: 'Already in requested mode/state',
  0x0C: 'Object state conflict',
  0x0D: 'Object already exists',
  0x0E: 'Attribute not settable',
  0x0F: 'Privilege violation',
  0x10: 'Device state conflict',
  0x11: 'Reply data too large',
  0x12: 'Fragmentation of a primitive value',
  0x13: 'Not enough data',
  0x14: 'Attribute not supported',
  0x15: 'Too much data',
  0x16: 'Object does not exist',
  0x17: 'Service fragmentation sequence not in progress',
  0x18: 'No stored attribute data',
  0x19: 'Store operation failure',
  0x1A: 'Routing failure, request packet too large',
  0x1B: 'Routing failure, response packet too large',
  0x1C: 'Missing attribute list entry data',
  0x1D: 'Invalid attribute value list',
  0x1E: 'Embedded service error',
  0x1F: 'Vendor specific error',
  0x20: 'Invalid parameter',
  0x21: 'Write-once value or medium already written',
  0x22: 'Invalid reply received',
  0x25: 'Key failure in path',
  0x26: 'Path size invalid',
  0x27: 'Unexpected attribute in list',
  0x28: 'Invalid member ID',
  0x29: 'Member not settable',
  0xFF: 'General error',
});

const PCCC_STATUS_TEXT = Object.freeze({
  0x00: 'Success',
  0x10: 'Illegal command or format',
  0x20: 'Host has a problem and will not communicate',
  0x30: 'Remote node host is missing, disconnected, or shut down',
  0x40: 'Host could not complete function due to hardware fault',
  0x50: 'Addressing problem or memory protect rungs',
  0x60: 'Function not allowed due to command protection selection',
  0x70: 'Processor is in Program mode',
  0x80: 'Compatibility mode file missing or communication zone problem',
  0x90: 'Remote node cannot buffer command',
  0xB0: 'Remote node problem due to download',
  0xF0: 'Extended PCCC status error',
});

const PCCC_EXT_STATUS_TEXT = Object.freeze({
  0x01: 'A field has an illegal value',
  0x02: 'Less levels specified in address than minimum for any address',
  0x03: 'More levels specified in address than system supports',
  0x04: 'Symbol not found',
  0x05: 'Symbol is of improper format',
  0x06: 'Address does not point to something usable',
  0x07: 'File is wrong size',
  0x08: 'Cannot complete request, situation has changed',
  0x09: 'Data or file is too large',
  0x0A: 'Transaction size plus word address is too large',
  0x0B: 'Access denied, improper privilege',
  0x0C: 'Condition cannot be generated',
  0x0D: 'Condition already exists',
  0x0E: 'Command cannot be executed',
  0x0F: 'Histogram overflow',
  0x10: 'No access or file/element does not exist',
  0x11: 'Illegal data type',
  0x12: 'Invalid parameter or invalid data',
  0x13: 'Address reference exists to deleted area',
  0x1E: 'Data table element protection violation',
});

const INTERNAL_TAG_RE = /^(?:__|Routine:|Map:|Task:|Module:)/i;

function encodeLogicalSegment(seg8, seg16, value, label) {
  if (!Number.isInteger(value) || value < 0 || value > 0xFFFF) {
    throw new Error(`Invalid CIP ${label}: ${value}`);
  }
  if (value <= 0xFF) {
    return Buffer.from([seg8, value]);
  }
  const buf = Buffer.alloc(4);
  buf[0] = seg16;
  buf[1] = 0x00;
  buf.writeUInt16LE(value, 2);
  return buf;
}

export function encodeLogicalPath({ classId, instanceId, attributeId } = {}) {
  const parts = [];
  if (classId !== undefined) parts.push(encodeLogicalSegment(0x20, 0x21, classId, 'classId'));
  if (instanceId !== undefined) parts.push(encodeLogicalSegment(0x24, 0x25, instanceId, 'instanceId'));
  if (attributeId !== undefined) parts.push(encodeLogicalSegment(0x30, 0x31, attributeId, 'attributeId'));
  if (!parts.length) throw new Error('CIP logical path requires at least one segment.');
  return Buffer.concat(parts);
}

function encodeElementSegment(index) {
  if (!Number.isInteger(index) || index < 0 || index > 0xFFFFFFFF) {
    throw new Error(`Invalid CIP array element index: ${index}`);
  }
  if (index <= 0xFF) return Buffer.from([0x28, index]);
  if (index <= 0xFFFF) {
    const b = Buffer.alloc(4);
    b[0] = 0x29;
    b[1] = 0x00;
    b.writeUInt16LE(index, 2);
    return b;
  }
  const b = Buffer.alloc(6);
  b[0] = 0x2A;
  b[1] = 0x00;
  b.writeUInt32LE(index, 2);
  return b;
}

export function encodeSymbolicPath(tagName) {
  if (typeof tagName !== 'string' || !tagName.trim()) {
    throw new Error('CIP symbolic tag name is required.');
  }
  const trimmed = tagName.trim();
  const segments = trimmed.split('.');
  const chunks = [];

  for (const seg of segments) {
    if (!seg) throw new Error(`Invalid empty segment in CIP tag name: ${tagName}`);
    const match = /^([^[\]]+)((?:\[\d+(?:,\d+)*\])*)$/.exec(seg);
    if (!match) {
      throw new Error(`Invalid CIP symbolic tag segment "${seg}" in "${tagName}".`);
    }
    const symName = match[1];
    const indexPart = match[2];
    const nameBytes = Buffer.from(symName, 'utf8');
    if (!nameBytes.length || nameBytes.length > 0xFF) {
      throw new Error(`CIP symbol segment "${symName}" length must be 1..255 bytes.`);
    }
    const pad = nameBytes.length % 2 === 1 ? 1 : 0;
    const symBuf = Buffer.alloc(2 + nameBytes.length + pad);
    symBuf[0] = 0x91; // ANSI Extended Symbol Segment
    symBuf[1] = nameBytes.length;
    nameBytes.copy(symBuf, 2);
    chunks.push(symBuf);

    if (indexPart) {
      const idxMatches = indexPart.matchAll(/\[(\d+(?:,\d+)*)\]/g);
      for (const m of idxMatches) {
        for (const numStr of m[1].split(',')) {
          chunks.push(encodeElementSegment(Number(numStr)));
        }
      }
    }
  }
  return Buffer.concat(chunks);
}

export function wrapUnconnectedSend(cipMessage, routePath, timeoutTicks = 240) {
  const embedded = Buffer.isBuffer(cipMessage) ? cipMessage : Buffer.from(cipMessage);
  let routeBuf = null;
  if (typeof routePath === 'number') {
    if (routePath < 0) return embedded;
    routeBuf = Buffer.from([0x01, routePath & 0xFF]);
  } else if (routePath && routePath.length > 0) {
    routeBuf = Buffer.isBuffer(routePath) ? routePath : Buffer.from(routePath);
  } else {
    return embedded;
  }

  const routePadded = routeBuf.length % 2 === 1
    ? Buffer.concat([routeBuf, Buffer.from([0x00])])
    : routeBuf;
  const routeWords = routePadded.length / 2;
  const msgPad = embedded.length % 2 === 1 ? Buffer.from([0x00]) : Buffer.alloc(0);

  // Service 0x52, Path Size 2 words, Class 0x06 (Connection Manager), Instance 0x01
  const header = Buffer.alloc(10);
  header[0] = CIP_SERVICE.UNCONNECTED_SEND;
  header[1] = 0x02;
  header[2] = 0x20;
  header[3] = CIP_CLASS.CONNECTION_MANAGER;
  header[4] = 0x24;
  header[5] = 0x01;
  header[6] = 0x05; // Time tick = 2^5 = 32 ms (240 ticks ~= 7.68 s)
  header[7] = Math.max(1, Math.min(255, Number(timeoutTicks) || 240));
  header.writeUInt16LE(embedded.length, 8);

  const routeHeader = Buffer.from([routeWords, 0x00]);
  return Buffer.concat([header, embedded, msgPad, routeHeader, routePadded]);
}

export function describeCipStatus(generalStatus, extendedStatus = []) {
  const genHex = '0x' + (generalStatus & 0xFF).toString(16).padStart(2, '0');
  const genText = CIP_GENERAL_STATUS_TEXT[generalStatus] ?? 'CIP error';
  if (!extendedStatus || !extendedStatus.length) {
    return `${genText} (${genHex})`;
  }
  const extText = extendedStatus.map((w) => '0x' + (w & 0xFFFF).toString(16).padStart(4, '0')).join(', ');
  return `${genText} (${genHex}, ext: ${extText})`;
}

export function parseCipReply(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) {
    throw new Error('Truncated CIP reply message.');
  }
  const rawService = buf[0];
  const service = rawService & 0x7F;
  const generalStatus = buf[2];
  const extWords = buf[3];
  const dataOffset = 4 + extWords * 2;
  if (dataOffset > buf.length) {
    throw new Error('Truncated CIP extended status block.');
  }
  const extendedStatus = [];
  for (let i = 0; i < extWords; i++) {
    extendedStatus.push(buf.readUInt16LE(4 + i * 2));
  }
  return {
    service,
    replyService: rawService,
    generalStatus,
    extendedStatus,
    statusText: describeCipStatus(generalStatus, extendedStatus),
    data: buf.subarray(dataOffset),
  };
}

export function decodeCipAtomicValue(typeCode, buf, offset = 0) {
  if (!Buffer.isBuffer(buf) || offset < 0 || offset > buf.length) {
    throw new Error('Invalid buffer offset while decoding CIP value.');
  }
  const remaining = buf.length - offset;
  switch (typeCode) {
    case CIP_TYPE.BOOL:
      if (remaining < 1) throw new Error('Truncated CIP BOOL value.');
      return buf.readUInt8(offset) !== 0;
    case CIP_TYPE.SINT:
      if (remaining < 1) throw new Error('Truncated CIP SINT value.');
      return buf.readInt8(offset);
    case CIP_TYPE.INT:
      if (remaining < 2) throw new Error('Truncated CIP INT value.');
      return buf.readInt16LE(offset);
    case CIP_TYPE.DINT:
      if (remaining < 4) throw new Error('Truncated CIP DINT value.');
      return buf.readInt32LE(offset);
    case CIP_TYPE.LINT:
      if (remaining < 8) throw new Error('Truncated CIP LINT value.');
      return Number(buf.readBigInt64LE(offset));
    case CIP_TYPE.USINT:
    case CIP_TYPE.BYTE:
      if (remaining < 1) throw new Error('Truncated CIP USINT/BYTE value.');
      return buf.readUInt8(offset);
    case CIP_TYPE.UINT:
    case CIP_TYPE.WORD:
      if (remaining < 2) throw new Error('Truncated CIP UINT/WORD value.');
      return buf.readUInt16LE(offset);
    case CIP_TYPE.UDINT:
    case CIP_TYPE.DWORD:
      if (remaining < 4) throw new Error('Truncated CIP UDINT/DWORD value.');
      return buf.readUInt32LE(offset);
    case CIP_TYPE.ULINT:
      if (remaining < 8) throw new Error('Truncated CIP ULINT value.');
      return Number(buf.readBigUInt64LE(offset));
    case CIP_TYPE.REAL:
      if (remaining < 4) throw new Error('Truncated CIP REAL value.');
      return buf.readFloatLE(offset);
    case CIP_TYPE.LREAL:
      if (remaining < 8) throw new Error('Truncated CIP LREAL value.');
      return buf.readDoubleLE(offset);
    case CIP_TYPE.SHORT_STRING: {
      if (remaining < 1) throw new Error('Truncated CIP SHORT_STRING length.');
      const len = buf.readUInt8(offset);
      if (remaining < 1 + len) throw new Error('Truncated CIP SHORT_STRING payload.');
      return buf.subarray(offset + 1, offset + 1 + len).toString('utf8');
    }
    case CIP_TYPE.STRING: {
      if (remaining < 2) throw new Error('Truncated CIP STRING length.');
      const len = buf.readUInt16LE(offset);
      if (remaining < 2 + len) throw new Error('Truncated CIP STRING payload.');
      return buf.subarray(offset + 2, offset + 2 + len).toString('utf8');
    }
    case CIP_TYPE.LOGIX_STRING:
    case CIP_TYPE.STRUCT: {
      if (remaining < 4) throw new Error('Truncated Logix STRING length.');
      const len = Math.min(buf.readUInt32LE(offset), remaining - 4);
      return buf.subarray(offset + 4, offset + 4 + len).toString('utf8');
    }
    default:
      throw new Error(`Unsupported CIP data type 0x${(typeCode & 0xFFFF).toString(16)}.`);
  }
}

function checkIntRange(value, min, max, label) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${label} requires an integer from ${min} to ${max}.`);
  }
  return value;
}

export function encodeCipAtomicValue(typeCode, value) {
  switch (typeCode) {
    case CIP_TYPE.BOOL: {
      if (typeof value !== 'boolean') throw new Error('CIP BOOL requires a boolean value.');
      return Buffer.from([value ? 1 : 0]);
    }
    case CIP_TYPE.SINT: {
      const b = Buffer.alloc(1);
      b.writeInt8(checkIntRange(value, -128, 127, 'CIP SINT'), 0);
      return b;
    }
    case CIP_TYPE.INT: {
      const b = Buffer.alloc(2);
      b.writeInt16LE(checkIntRange(value, -32768, 32767, 'CIP INT'), 0);
      return b;
    }
    case CIP_TYPE.DINT: {
      const b = Buffer.alloc(4);
      b.writeInt32LE(checkIntRange(value, -2147483648, 2147483647, 'CIP DINT'), 0);
      return b;
    }
    case CIP_TYPE.LINT: {
      if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
        throw new Error('CIP LINT requires a safe integer.');
      }
      const b = Buffer.alloc(8);
      b.writeBigInt64LE(BigInt(value), 0);
      return b;
    }
    case CIP_TYPE.USINT:
    case CIP_TYPE.BYTE: {
      const b = Buffer.alloc(1);
      b.writeUInt8(checkIntRange(value, 0, 255, 'CIP USINT'), 0);
      return b;
    }
    case CIP_TYPE.UINT:
    case CIP_TYPE.WORD: {
      const b = Buffer.alloc(2);
      b.writeUInt16LE(checkIntRange(value, 0, 65535, 'CIP UINT'), 0);
      return b;
    }
    case CIP_TYPE.UDINT:
    case CIP_TYPE.DWORD: {
      const b = Buffer.alloc(4);
      b.writeUInt32LE(checkIntRange(value, 0, 4294967295, 'CIP UDINT'), 0);
      return b;
    }
    case CIP_TYPE.ULINT: {
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
        throw new Error('CIP ULINT requires a non-negative safe integer.');
      }
      const b = Buffer.alloc(8);
      b.writeBigUInt64LE(BigInt(value), 0);
      return b;
    }
    case CIP_TYPE.REAL: {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new Error('CIP REAL requires a finite number.');
      }
      const b = Buffer.alloc(4);
      b.writeFloatLE(value, 0);
      return b;
    }
    case CIP_TYPE.LREAL: {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new Error('CIP LREAL requires a finite number.');
      }
      const b = Buffer.alloc(8);
      b.writeDoubleLE(value, 0);
      return b;
    }
    case CIP_TYPE.SHORT_STRING: {
      if (typeof value !== 'string') throw new Error('CIP SHORT_STRING requires a string.');
      const strBytes = Buffer.from(value, 'utf8');
      if (strBytes.length > 255) throw new Error('CIP SHORT_STRING exceeds 255 bytes.');
      return Buffer.concat([Buffer.from([strBytes.length]), strBytes]);
    }
    case CIP_TYPE.STRING: {
      if (typeof value !== 'string') throw new Error('CIP STRING requires a string.');
      const strBytes = Buffer.from(value, 'utf8');
      if (strBytes.length > 65535) throw new Error('CIP STRING exceeds 65535 bytes.');
      const len = Buffer.alloc(2);
      len.writeUInt16LE(strBytes.length, 0);
      return Buffer.concat([len, strBytes]);
    }
    case CIP_TYPE.LOGIX_STRING:
    case CIP_TYPE.STRUCT: {
      if (typeof value !== 'string') throw new Error('Logix STRING requires a string.');
      const strBytes = Buffer.from(value, 'utf8');
      if (strBytes.length > 82) throw new Error('Logix standard STRING exceeds 82 characters.');
      const buf = Buffer.alloc(88); // 4-byte DINT length + 82-byte SINT[82] + 2-byte struct padding
      buf.writeUInt32LE(strBytes.length, 0);
      strBytes.copy(buf, 4);
      return buf;
    }
    default:
      throw new Error(`Unsupported CIP write data type 0x${(typeCode & 0xFFFF).toString(16)}.`);
  }
}

export function cipTypeToMergeType(typeCode) {
  switch (typeCode) {
    case CIP_TYPE.BOOL:
      return 'boolean';
    case CIP_TYPE.SINT:
    case CIP_TYPE.INT:
      return 'int16';
    case CIP_TYPE.USINT:
    case CIP_TYPE.UINT:
    case CIP_TYPE.BYTE:
    case CIP_TYPE.WORD:
      return 'uint16';
    case CIP_TYPE.DINT:
      return 'int32';
    case CIP_TYPE.UDINT:
    case CIP_TYPE.DWORD:
      return 'uint32';
    case CIP_TYPE.REAL:
      return 'float32';
    case CIP_TYPE.LINT:
    case CIP_TYPE.ULINT:
    case CIP_TYPE.LREAL:
      return 'number';
    case CIP_TYPE.STRING:
    case CIP_TYPE.SHORT_STRING:
    case CIP_TYPE.LOGIX_STRING:
    case CIP_TYPE.STRUCT:
      return 'string';
    default:
      return undefined;
  }
}

export function mergeTypeToDefaultCipType(mergeType) {
  switch (mergeType) {
    case 'boolean': return CIP_TYPE.BOOL;
    case 'int16': return CIP_TYPE.INT;
    case 'uint16': return CIP_TYPE.UINT;
    case 'int32': return CIP_TYPE.DINT;
    case 'uint32': return CIP_TYPE.UDINT;
    case 'float32': return CIP_TYPE.REAL;
    case 'number': return CIP_TYPE.REAL;
    case 'string': return CIP_TYPE.LOGIX_STRING;
    default: return CIP_TYPE.DINT;
  }
}

// ---------- Logix 5000 / Symbolic CIP ----------

export function buildSymbolBrowseRequest(startInstance = 0) {
  const path = encodeLogicalPath({ classId: CIP_CLASS.SYMBOL, instanceId: startInstance });
  const header = Buffer.from([CIP_SERVICE.GET_INSTANCE_ATTRIBUTE_LIST, path.length / 2]);
  // Request 3 attributes: 1 (Name), 2 (Symbol Type), 8 (Dimensions)
  const attrList = Buffer.alloc(8);
  attrList.writeUInt16LE(3, 0);
  attrList.writeUInt16LE(1, 2);
  attrList.writeUInt16LE(2, 4);
  attrList.writeUInt16LE(8, 6);
  return Buffer.concat([header, path, attrList]);
}

export function parseSymbolBrowseReply(data) {
  if (!Buffer.isBuffer(data)) throw new Error('Invalid symbol browse reply buffer.');
  const entries = [];
  let offset = 0;
  let lastInstanceId;

  while (offset + 6 <= data.length) {
    const instanceId = data.readUInt32LE(offset);
    offset += 4;
    const nameLen = data.readUInt16LE(offset);
    offset += 2;
    if (offset + nameLen + 14 > data.length) break;

    const name = data.subarray(offset, offset + nameLen).toString('utf8');
    offset += nameLen;

    const symbolType = data.readUInt16LE(offset);
    offset += 2;

    const dim0 = data.readUInt32LE(offset);
    const dim1 = data.readUInt32LE(offset + 4);
    const dim2 = data.readUInt32LE(offset + 8);
    offset += 12;

    lastInstanceId = instanceId;

    const isSystem = (symbolType & 0x1000) !== 0;
    if (isSystem || !name || INTERNAL_TAG_RE.test(name)) {
      continue;
    }

    const isStruct = (symbolType & 0x8000) !== 0;
    const dimCount = (symbolType >> 13) & 0x03;
    const dimensions = [dim0, dim1, dim2].slice(0, dimCount);
    const templateId = isStruct ? (symbolType & 0x0FFF) : null;
    const atomicType = isStruct
      ? (templateId === LOGIX_STRING_STRUCT_HANDLE ? CIP_TYPE.LOGIX_STRING : null)
      : (symbolType & 0x00FF);

    entries.push({
      instanceId,
      name,
      symbolType,
      isStruct,
      dimensions,
      templateId,
      atomicType,
    });
  }

  Object.defineProperty(entries, 'lastInstanceId', {
    value: lastInstanceId,
    enumerable: false,
  });
  return entries;
}

export function buildReadTagRequest(tagName, elementCount = 1) {
  if (!Number.isInteger(elementCount) || elementCount < 1 || elementCount > 0xFFFF) {
    throw new Error('Read Tag elementCount must be 1..65535.');
  }
  const path = encodeSymbolicPath(tagName);
  const header = Buffer.from([CIP_SERVICE.READ_TAG, path.length / 2]);
  const count = Buffer.alloc(2);
  count.writeUInt16LE(elementCount, 0);
  return Buffer.concat([header, path, count]);
}

export function parseReadTagReply(data) {
  if (!Buffer.isBuffer(data) || data.length < 2) {
    throw new Error('Truncated Logix Read Tag reply.');
  }
  const typeCode = data.readUInt16LE(0);
  if (typeCode === CIP_TYPE.LOGIX_STRING) {
    if (data.length < 4) throw new Error('Truncated Logix structured tag reply.');
    const structHandle = data.readUInt16LE(2);
    if (structHandle !== LOGIX_STRING_STRUCT_HANDLE) {
      throw new Error(`Unsupported Logix structured tag handle 0x${structHandle.toString(16).toUpperCase().padStart(4, '0')} (read individual scalar/string members).`);
    }
    const value = decodeCipAtomicValue(CIP_TYPE.LOGIX_STRING, data, 4);
    return { typeCode, structHandle, value, raw: data.subarray(4) };
  }
  const value = decodeCipAtomicValue(typeCode, data, 2);
  return { typeCode, value, raw: data.subarray(2) };
}

export function buildWriteTagRequest(tagName, typeCode, value, elementCount = 1) {
  if (!Number.isInteger(elementCount) || elementCount < 1 || elementCount > 0xFFFF) {
    throw new Error('Write Tag elementCount must be 1..65535.');
  }
  const path = encodeSymbolicPath(tagName);
  const header = Buffer.from([CIP_SERVICE.WRITE_TAG, path.length / 2]);
  const encoded = encodeCipAtomicValue(typeCode, value);

  if (typeCode === CIP_TYPE.LOGIX_STRING || typeCode === CIP_TYPE.STRUCT) {
    const meta = Buffer.alloc(6);
    meta.writeUInt16LE(CIP_TYPE.LOGIX_STRING, 0);
    meta.writeUInt16LE(LOGIX_STRING_STRUCT_HANDLE, 2);
    meta.writeUInt16LE(elementCount, 4);
    return Buffer.concat([header, path, meta, encoded]);
  }
  const meta = Buffer.alloc(4);
  meta.writeUInt16LE(typeCode & 0xFFFF, 0);
  meta.writeUInt16LE(elementCount, 2);
  return Buffer.concat([header, path, meta, encoded]);
}

// ---------- PCCC over CIP (MicroLogix / SLC 5/05 / PLC-5) ----------

function encodePcccField(value) {
  if (!Number.isInteger(value) || value < 0 || value > 0xFFFF) {
    throw new Error(`Invalid PCCC address field value: ${value}`);
  }
  if (value < 255) return Buffer.from([value]);
  const buf = Buffer.alloc(3);
  buf[0] = 0xFF;
  buf.writeUInt16LE(value, 1);
  return buf;
}

export function parsePcccAddress(address) {
  if (typeof address !== 'string' || !address.trim()) {
    throw new Error('PCCC address is required.');
  }
  const raw = address.trim().toUpperCase();

  // Support flat binary bit notation e.g. B3/17
  const flatBit = /^([B])(\d+)?\/(\d+)$/.exec(raw);
  if (flatBit) {
    const fileType = flatBit[1];
    const fileNumber = flatBit[2] !== undefined ? Number(flatBit[2]) : PCCC_DEFAULT_FILE_NUMBER[fileType];
    const totalBit = Number(flatBit[3]);
    const element = Math.floor(totalBit / 16);
    const bitIndex = totalBit % 16;
    return {
      address: `${fileType}${fileNumber}:${element}/${bitIndex}`,
      fileType,
      fileTypeCode: PCCC_FILE_TYPE[fileType],
      fileNumber,
      element,
      subElement: 0,
      bitIndex,
      byteSize: 2,
      mergeType: 'boolean',
      readOnly: false,
    };
  }

  // Standard SLC / MicroLogix syntax:
  // FileLetter[FileNum]:Element[.SubElementOrField][/BitIndex]
  const match = /^([OISBTCRNFL])(\d+)?:(\d+)(?:\.([A-Z]+|\d+))?(?:\/(\d+))?$/.exec(raw);
  if (!match) {
    throw new Error(`Invalid PCCC address syntax: "${address}".`);
  }

  const fileType = match[1];
  const fileTypeCode = PCCC_FILE_TYPE[fileType];
  const fileNumber = match[2] !== undefined ? Number(match[2]) : PCCC_DEFAULT_FILE_NUMBER[fileType];
  const element = Number(match[3]);
  const subToken = match[4];
  const bitToken = match[5];

  let subElement = 0;
  let bitIndex = bitToken !== undefined ? Number(bitToken) : null;
  let byteSize = (fileType === 'F' || fileType === 'L') ? 4 : 2;
  let mergeType;
  let readOnly = fileType === 'I' || fileType === 'S';

  if (fileType === 'T' || fileType === 'C' || fileType === 'R') {
    const table = fileType === 'T' ? PCCC_TIMER_FIELDS : fileType === 'C' ? PCCC_COUNTER_FIELDS : PCCC_CONTROL_FIELDS;
    if (!subToken) {
      throw new Error(`PCCC ${fileType} address "${address}" requires a sub-element (e.g. .ACC, .PRE, .DN).`);
    }
    if (bitIndex !== null) {
      throw new Error(`PCCC ${fileType} address "${address}" cannot combine field and /bit syntax.`);
    }
    const field = table[subToken];
    if (!field) {
      throw new Error(`Unsupported PCCC ${fileType} sub-element ".${subToken}" in "${address}".`);
    }
    subElement = field.subElement;
    bitIndex = field.bitIndex;
    mergeType = field.mergeType;
    byteSize = 2;
    if (bitIndex !== null) readOnly = true; // Control bits (.DN, .EN, .TT, etc.) are status bits
  } else {
    if (subToken !== undefined) {
      if (!/^\d+$/.test(subToken)) {
        throw new Error(`Invalid numeric sub-element ".${subToken}" in PCCC address "${address}".`);
      }
      subElement = Number(subToken);
    }
    if (bitIndex !== null) {
      if (fileType === 'F') {
        throw new Error(`Bit addressing is not supported on PCCC float file "${address}".`);
      }
      const maxBit = fileType === 'L' ? 31 : 15;
      if (!Number.isInteger(bitIndex) || bitIndex < 0 || bitIndex > maxBit) {
        throw new Error(`PCCC bit index out of range (0..${maxBit}) in "${address}".`);
      }
      mergeType = 'boolean';
    } else if (fileType === 'F') {
      mergeType = 'float32';
    } else if (fileType === 'L') {
      mergeType = 'int32';
    } else if (fileType === 'N') {
      mergeType = 'int16';
    } else {
      mergeType = 'uint16';
    }
  }

  let canonical;
  if (fileType === 'I' || fileType === 'O') {
    canonical = `${fileType}:${element}.${subElement}${bitIndex !== null ? '/' + bitIndex : ''}`;
  } else if (fileType === 'T' || fileType === 'C' || fileType === 'R') {
    canonical = `${fileType}${fileNumber}:${element}.${subToken}`;
  } else {
    canonical = `${fileType}${fileNumber}:${element}${subToken ? '.' + subElement : ''}${bitIndex !== null ? '/' + bitIndex : ''}`;
  }

  return {
    address: canonical,
    fileType,
    fileTypeCode,
    fileNumber,
    element,
    subElement,
    bitIndex,
    byteSize,
    mergeType,
    readOnly,
  };
}

export function buildPcccCipRequest(pcccPayload, { vendorId = 0x0001, serialNumber = 0x12345678 } = {}) {
  const pcccBuf = Buffer.isBuffer(pcccPayload) ? pcccPayload : Buffer.from(pcccPayload);
  // CIP Service 0x4B (Execute PCCC), Path Size 2 words, Class 0x67, Instance 0x01
  const header = Buffer.alloc(13);
  header[0] = CIP_SERVICE.EXECUTE_PCCC;
  header[1] = 0x02;
  header[2] = 0x20;
  header[3] = CIP_CLASS.PCCC;
  header[4] = 0x24;
  header[5] = 0x01;
  header[6] = 0x07; // Requestor ID length (1 + 2 + 4 = 7 bytes)
  header.writeUInt16LE(vendorId & 0xFFFF, 7);
  header.writeUInt32LE(serialNumber >>> 0, 9);
  return Buffer.concat([header, pcccBuf]);
}

export function buildPcccTypedRead(parsedAddr, tns = 1) {
  const addr = typeof parsedAddr === 'string' ? parsePcccAddress(parsedAddr) : parsedAddr;
  const head = Buffer.alloc(6);
  head[0] = 0x0F; // CMD: Protected Typed Logical
  head[1] = 0x00; // STS
  head.writeUInt16LE(tns & 0xFFFF, 2);
  head[4] = 0xA2; // FNC: Protected Typed Logical Read with Three Address Fields
  head[5] = addr.byteSize & 0xFF;

  return Buffer.concat([
    head,
    encodePcccField(addr.fileNumber),
    Buffer.from([addr.fileTypeCode]),
    encodePcccField(addr.element),
    encodePcccField(addr.subElement),
  ]);
}

export function buildPcccTypedWrite(parsedAddr, value, tns = 1) {
  const addr = typeof parsedAddr === 'string' ? parsePcccAddress(parsedAddr) : parsedAddr;
  if (addr.bitIndex !== null) {
    throw new Error('Use buildPcccMaskedBitWrite for atomic PCCC bit writes.');
  }
  const head = Buffer.alloc(6);
  head[0] = 0x0F; // CMD
  head[1] = 0x00; // STS
  head.writeUInt16LE(tns & 0xFFFF, 2);
  head[4] = 0xAA; // FNC: Protected Typed Logical Write with Three Address Fields
  head[5] = addr.byteSize & 0xFF;

  let dataBuf;
  if (addr.fileType === 'F') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error('PCCC Float write requires a finite number.');
    }
    dataBuf = Buffer.alloc(4);
    dataBuf.writeFloatLE(value, 0);
  } else if (addr.fileType === 'L') {
    dataBuf = Buffer.alloc(4);
    dataBuf.writeInt32LE(checkIntRange(value, -2147483648, 2147483647, 'PCCC Long'), 0);
  } else if (addr.fileType === 'N' || addr.fileType === 'T' || addr.fileType === 'C' || addr.fileType === 'R') {
    dataBuf = Buffer.alloc(2);
    dataBuf.writeInt16LE(checkIntRange(value, -32768, 32767, 'PCCC Integer'), 0);
  } else {
    dataBuf = Buffer.alloc(2);
    dataBuf.writeUInt16LE(checkIntRange(value, 0, 65535, 'PCCC Word'), 0);
  }

  return Buffer.concat([
    head,
    encodePcccField(addr.fileNumber),
    Buffer.from([addr.fileTypeCode]),
    encodePcccField(addr.element),
    encodePcccField(addr.subElement),
    dataBuf,
  ]);
}

export function buildPcccMaskedBitWrite(parsedAddr, bitBool, tns = 1) {
  const addr = typeof parsedAddr === 'string' ? parsePcccAddress(parsedAddr) : parsedAddr;
  if (addr.bitIndex === null || addr.bitIndex === undefined) {
    throw new Error(`PCCC masked bit write requires a bit address: "${addr.address}".`);
  }
  const head = Buffer.alloc(6);
  head[0] = 0x0F; // CMD
  head[1] = 0x00; // STS
  head.writeUInt16LE(tns & 0xFFFF, 2);
  head[4] = 0xAB; // FNC: Protected Typed Logical Write with Three Address Fields and Mask (atomic on PLC)
  head[5] = addr.byteSize & 0xFF;

  let maskBuf;
  let valueBuf;
  if (addr.byteSize === 4) {
    const mask = (1 << addr.bitIndex) >>> 0;
    const val = bitBool ? mask : 0;
    maskBuf = Buffer.alloc(4);
    valueBuf = Buffer.alloc(4);
    maskBuf.writeUInt32LE(mask, 0);
    valueBuf.writeUInt32LE(val, 0);
  } else {
    const mask = (1 << addr.bitIndex) & 0xFFFF;
    const val = bitBool ? mask : 0;
    maskBuf = Buffer.alloc(2);
    valueBuf = Buffer.alloc(2);
    maskBuf.writeUInt16LE(mask, 0);
    valueBuf.writeUInt16LE(val, 0);
  }

  return Buffer.concat([
    head,
    encodePcccField(addr.fileNumber),
    Buffer.from([addr.fileTypeCode]),
    encodePcccField(addr.element),
    encodePcccField(addr.subElement),
    maskBuf,
    valueBuf,
  ]);
}

export function describePcccStatus(sts, extSts) {
  const stsHex = '0x' + (sts & 0xFF).toString(16).padStart(2, '0');
  if (sts === 0xF0 && extSts !== undefined) {
    const extHex = '0x' + (extSts & 0xFF).toString(16).padStart(2, '0');
    const extText = PCCC_EXT_STATUS_TEXT[extSts] ?? 'PCCC extended error';
    return `${extText} (STS=${stsHex}, EXT=${extHex})`;
  }
  const text = PCCC_STATUS_TEXT[sts] ?? 'PCCC error';
  return `${text} (STS=${stsHex})`;
}

export function parsePcccReply(cipData, parsedAddr = null) {
  if (!Buffer.isBuffer(cipData) || cipData.length < 1) {
    throw new Error('Truncated CIP Execute PCCC reply.');
  }
  const reqIdLen = cipData[0];
  const pcccOffset = reqIdLen;
  if (reqIdLen < 1 || pcccOffset + 4 > cipData.length) {
    throw new Error('Truncated PCCC reply header inside CIP Execute PCCC response.');
  }

  const cmd = cipData[pcccOffset];
  const sts = cipData[pcccOffset + 1];
  const tns = cipData.readUInt16LE(pcccOffset + 2);
  let dataOffset = pcccOffset + 4;

  if (sts !== 0) {
    let extSts;
    if (sts === 0xF0 && dataOffset < cipData.length) {
      extSts = cipData[dataOffset];
      dataOffset++;
    }
    const err = new Error(describePcccStatus(sts, extSts));
    err.pcccStatus = sts;
    err.pcccExtStatus = extSts;
    err.tns = tns;
    throw err;
  }

  const payload = cipData.subarray(dataOffset);
  if (!parsedAddr) {
    return { cmd, sts, tns, value: undefined, raw: payload };
  }

  const addr = typeof parsedAddr === 'string' ? parsePcccAddress(parsedAddr) : parsedAddr;
  if (payload.length < addr.byteSize) {
    throw new Error(`Truncated PCCC read payload for ${addr.address}: expected ${addr.byteSize} bytes, got ${payload.length}.`);
  }

  let value;
  if (addr.fileType === 'F') {
    value = payload.readFloatLE(0);
  } else if (addr.fileType === 'L') {
    if (addr.bitIndex !== null) {
      value = Boolean((payload.readUInt32LE(0) >>> addr.bitIndex) & 1);
    } else {
      value = payload.readInt32LE(0);
    }
  } else if (addr.bitIndex !== null) {
    value = Boolean((payload.readUInt16LE(0) >>> addr.bitIndex) & 1);
  } else if (addr.fileType === 'N' || addr.fileType === 'T' || addr.fileType === 'C' || addr.fileType === 'R') {
    value = payload.readInt16LE(0);
  } else {
    value = payload.readUInt16LE(0);
  }

  return { cmd, sts, tns, value, raw: payload };
}

// ---------- Generic ODVA CIP Explicit Messaging ----------

export function buildGetAttributeSingle(classId, instanceId, attributeId) {
  const path = encodeLogicalPath({ classId, instanceId, attributeId });
  return Buffer.concat([Buffer.from([CIP_SERVICE.GET_ATTRIBUTE_SINGLE, path.length / 2]), path]);
}

export function buildSetAttributeSingle(classId, instanceId, attributeId, rawBytes) {
  const path = encodeLogicalPath({ classId, instanceId, attributeId });
  const data = Buffer.isBuffer(rawBytes) ? rawBytes : Buffer.from(rawBytes ?? []);
  return Buffer.concat([Buffer.from([CIP_SERVICE.SET_ATTRIBUTE_SINGLE, path.length / 2]), path, data]);
}

export function buildParameterObjectProbe() {
  return {
    maxInstanceRequest: () => buildGetAttributeSingle(CIP_CLASS.PARAMETER, 0, 2),
    numInstancesRequest: () => buildGetAttributeSingle(CIP_CLASS.PARAMETER, 0, 3),
    valueRequest: (instanceId) => buildGetAttributeSingle(CIP_CLASS.PARAMETER, instanceId, 1),
    descriptorRequest: (instanceId) => buildGetAttributeSingle(CIP_CLASS.PARAMETER, instanceId, 4),
    dataTypeRequest: (instanceId) => buildGetAttributeSingle(CIP_CLASS.PARAMETER, instanceId, 5),
    dataSizeRequest: (instanceId) => buildGetAttributeSingle(CIP_CLASS.PARAMETER, instanceId, 6),
    nameRequest: (instanceId) => buildGetAttributeSingle(CIP_CLASS.PARAMETER, instanceId, 7),
    unitsRequest: (instanceId) => buildGetAttributeSingle(CIP_CLASS.PARAMETER, instanceId, 9),
    assemblyDataRequest: (instanceId) => buildGetAttributeSingle(CIP_CLASS.ASSEMBLY, instanceId, 3),
    parseShortString: (buf) => decodeCipAtomicValue(CIP_TYPE.SHORT_STRING, buf, 0),
    parseDescriptor: (buf) => {
      if (!Buffer.isBuffer(buf) || buf.length < 2) return { raw: 0, readOnly: true, monitoring: false };
      const raw = buf.readUInt16LE(0);
      return {
        raw,
        readOnly: (raw & 0x0010) !== 0,
        monitoring: (raw & 0x0020) !== 0,
      };
    },
  };
}
