// Pure IEEE 1815 (DNP3) Data Link & Application Layer Codec.
// Zero I/O, zero SCADA/business logic.

const CRC_POLY_REFLECTED = 0xA6BC; // Bit-reversed polynomial 0x3D65
const CRC_TABLE = new Uint16Array(256);
for (let i = 0; i < 256; i++) {
  let crc = i;
  for (let bit = 0; bit < 8; bit++) {
    crc = (crc & 1) ? ((crc >>> 1) ^ CRC_POLY_REFLECTED) : (crc >>> 1);
  }
  CRC_TABLE[i] = crc & 0xFFFF;
}

const MAX_LINK_USER_DATA = 250;
const MAX_PARSER_BUFFER = 65536;

export const DNP3_CONTROL_STATUS = Object.freeze({
  0: 'SUCCESS',
  1: 'TIMEOUT',
  2: 'NO_SELECT',
  3: 'FORMAT_ERROR',
  4: 'NOT_SUPPORTED',
  5: 'ALREADY_ACTIVE',
  6: 'HARDWARE_ERROR',
  7: 'LOCAL',
  8: 'TOO_MANY_OPS',
  9: 'NOT_AUTHORIZED',
  10: 'AUTOMATION_INHIBIT',
  11: 'PROCESSING_LIMITED',
  12: 'OUT_OF_RANGE',
  126: 'UNDEFINED',
});

const IIN2_FLAGS = [
  [0x0100, 'Function code not supported (NO_FUNC_CODE_SUPPORT)'],
  [0x0200, 'Object unknown (OBJECT_UNKNOWN)'],
  [0x0400, 'Parameter error (PARAMETER_ERROR)'],
  [0x0800, 'Event buffer overflow (EVENT_BUFFER_OVERFLOW)'],
  [0x1000, 'Already executing (ALREADY_EXECUTING)'],
  [0x2000, 'Configuration corrupt (CONFIG_CORRUPT)'],
  [0x4000, 'Reserved IIN2.6'],
  [0x8000, 'Reserved IIN2.7'],
];

/**
 * Compute IEEE 1815 CRC-16/DNP (poly 0xA6BC reflected, init 0x0000, xorOut 0xFFFF).
 * @param {Uint8Array | Buffer} buf
 * @returns {number} 16-bit unsigned CRC
 */
export function dnp3Crc(buf) {
  let crc = 0x0000;
  for (let i = 0; i < buf.length; i++) {
    crc = ((crc >>> 8) ^ CRC_TABLE[(crc ^ buf[i]) & 0xFF]) & 0xFFFF;
  }
  return (crc ^ 0xFFFF) & 0xFFFF;
}

/**
 * Format active IIN2 error/diagnostic bits from a 16-bit LE Internal Indications word.
 * @param {number} iin
 * @returns {string}
 */
export function formatIinErrors(iin) {
  const value = Number(iin) & 0xFFFF;
  const active = [];
  for (const [mask, label] of IIN2_FLAGS) {
    if (value & mask) active.push(label);
  }
  const hex = '0x' + value.toString(16).toUpperCase().padStart(4, '0');
  if (!active.length) return '';
  return `${active.join(', ')} (IIN ${hex})`;
}

/**
 * Build a complete IEEE 1815 FT3 Data Link Layer frame with header CRC and <=16-byte block CRCs.
 * @param {number} ctrl Link control byte
 * @param {number} dest Destination link address (0..65535)
 * @param {number} src Source link address (0..65535)
 * @param {Uint8Array | Buffer} [userData] Up to 250 bytes of link user data
 * @returns {Buffer}
 */
export function buildLinkFrame(ctrl, dest, src, userData = Buffer.alloc(0)) {
  const payload = userData ? (Buffer.isBuffer(userData) ? userData : Buffer.from(userData)) : Buffer.alloc(0);
  if (payload.length > MAX_LINK_USER_DATA) {
    throw new RangeError(`DNP3 link user data exceeds maximum of ${MAX_LINK_USER_DATA} bytes.`);
  }
  if (!Number.isInteger(ctrl) || ctrl < 0 || ctrl > 0xFF) {
    throw new RangeError('Invalid DNP3 link control byte.');
  }
  if (!Number.isInteger(dest) || dest < 0 || dest > 0xFFFF || !Number.isInteger(src) || src < 0 || src > 0xFFFF) {
    throw new RangeError('DNP3 link addresses must be integers from 0 to 65535.');
  }

  const length = 5 + payload.length;
  const fullBlocks = Math.floor(payload.length / 16);
  const rem = payload.length % 16;
  const totalBytes = 10 + fullBlocks * 18 + (rem > 0 ? rem + 2 : 0);
  const out = Buffer.allocUnsafe(totalBytes);

  out[0] = 0x05;
  out[1] = 0x64;
  out[2] = length;
  out[3] = ctrl;
  out.writeUInt16LE(dest, 4);
  out.writeUInt16LE(src, 6);
  out.writeUInt16LE(dnp3Crc(out.subarray(0, 8)), 8);

  let inOff = 0;
  let outOff = 10;
  while (inOff < payload.length) {
    const chunkLen = Math.min(16, payload.length - inOff);
    payload.copy(out, outOff, inOff, inOff + chunkLen);
    const crc = dnp3Crc(out.subarray(outOff, outOff + chunkLen));
    out.writeUInt16LE(crc, outOff + chunkLen);
    inOff += chunkLen;
    outOff += chunkLen + 2;
  }
  return out;
}

/**
 * Incremental stream parser for IEEE 1815 Data Link Layer frames.
 * Handles arbitrary chunk fragmentation, 0x05 0x64 resynchronization,
 * header CRC validation, data block CRC validation, and bounded buffering.
 */
export class Dnp3LinkParser {
  constructor(maxBufferBytes = MAX_PARSER_BUFFER) {
    this._maxBuffer = Math.max(512, Math.min(MAX_PARSER_BUFFER, maxBufferBytes));
    this._buf = Buffer.alloc(0);
  }

  reset() {
    this._buf = Buffer.alloc(0);
  }

  /**
   * Feed raw bytes from TCP or serial transport and return all valid complete frames.
   * @param {Uint8Array | Buffer} chunk
   * @returns {Array<{ ctrl: number, dest: number, src: number, payload: Buffer }>}
   */
  push(chunk) {
    if (!chunk || chunk.length === 0) return [];
    const incoming = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (this._buf.length === 0) {
      this._buf = incoming.length > this._maxBuffer
        ? Buffer.from(incoming.subarray(incoming.length - this._maxBuffer))
        : Buffer.from(incoming);
    } else {
      const combinedLen = this._buf.length + incoming.length;
      if (combinedLen > this._maxBuffer) {
        const drop = combinedLen - this._maxBuffer;
        if (drop >= this._buf.length) {
          this._buf = Buffer.from(incoming.subarray(incoming.length - this._maxBuffer));
        } else {
          this._buf = Buffer.concat([this._buf.subarray(drop), incoming]);
        }
      } else {
        this._buf = Buffer.concat([this._buf, incoming]);
      }
    }

    const frames = [];

    while (this._buf.length > 0) {
      // Locate 0x05 start byte
      const syncIdx = this._buf.indexOf(0x05);
      if (syncIdx === -1) {
        this._buf = Buffer.alloc(0);
        break;
      }
      if (syncIdx > 0) {
        this._buf = this._buf.subarray(syncIdx);
      }
      if (this._buf.length < 2) {
        break;
      }
      if (this._buf[1] !== 0x64) {
        this._buf = this._buf.subarray(1);
        continue;
      }
      if (this._buf.length < 10) {
        break;
      }

      const length = this._buf[2];
      const expectedHdrCrc = this._buf.readUInt16LE(8);
      if (length < 5 || dnp3Crc(this._buf.subarray(0, 8)) !== expectedHdrCrc) {
        // False sync or corrupted header: resync past 0x05 0x64
        this._buf = this._buf.subarray(2);
        continue;
      }

      const userLen = length - 5;
      const fullBlocks = Math.floor(userLen / 16);
      const rem = userLen % 16;
      const totalFrameLen = 10 + fullBlocks * 18 + (rem > 0 ? rem + 2 : 0);

      if (this._buf.length < totalFrameLen) {
        break;
      }

      const payload = Buffer.allocUnsafe(userLen);
      let inOff = 10;
      let outOff = 0;
      let remaining = userLen;
      let crcOk = true;

      while (remaining > 0) {
        const blockLen = Math.min(16, remaining);
        const blockData = this._buf.subarray(inOff, inOff + blockLen);
        const blockCrc = this._buf.readUInt16LE(inOff + blockLen);
        if (dnp3Crc(blockData) !== blockCrc) {
          crcOk = false;
          break;
        }
        blockData.copy(payload, outOff);
        inOff += blockLen + 2;
        outOff += blockLen;
        remaining -= blockLen;
      }

      if (!crcOk) {
        // Corrupted data block: discard start marker and resync
        this._buf = this._buf.subarray(2);
        continue;
      }

      const ctrl = this._buf[3];
      const dest = this._buf.readUInt16LE(4);
      const src = this._buf.readUInt16LE(6);
      frames.push({ ctrl, dest, src, payload });
      this._buf = this._buf.subarray(totalFrameLen);
    }

    // Release oversized parent slice references when buffer empties
    if (this._buf.length === 0) {
      this._buf = Buffer.alloc(0);
    }

    return frames;
  }
}

// ---------------------------------------------------------------------------
// Application Layer Object Parser (IEEE 1815 Groups 0, 1, 10, 12, 20, 21, 30, 40, 41, ...)
// ---------------------------------------------------------------------------

const GROUP0_ATTR_NAMES = {
  242: 'vendor',
  246: 'product',
  248: 'serial',
  250: 'firmware',
  252: 'hardware',
};

function decodeAttributeValue(buf, offset, length) {
  const slice = buf.subarray(offset, offset + length);
  if (length >= 2) {
    const dataType = slice[0];
    const attrLen = slice[1];
    if (2 + attrLen === length) {
      const valBuf = slice.subarray(2, 2 + attrLen);
      if (dataType === 0x01) {
        return valBuf.toString('ascii').replace(/\0+$/g, '').trim();
      }
      if (dataType === 0x02) {
        if (attrLen === 1) return String(valBuf.readUInt8(0));
        if (attrLen === 2) return String(valBuf.readUInt16LE(0));
        if (attrLen === 4) return String(valBuf.readUInt32LE(0));
      }
      if (dataType === 0x03) {
        if (attrLen === 1) return String(valBuf.readInt8(0));
        if (attrLen === 2) return String(valBuf.readInt16LE(0));
        if (attrLen === 4) return String(valBuf.readInt32LE(0));
      }
      if (dataType === 0x04) {
        if (attrLen === 4) return String(valBuf.readFloatLE(0));
        if (attrLen === 8) return String(valBuf.readDoubleLE(0));
      }
      if (dataType === 0x05) {
        return valBuf.toString('hex');
      }
      return valBuf.toString('ascii').replace(/[^\x20-\x7E]/g, '').trim();
    }
  }
  return slice.toString('ascii').replace(/[^\x20-\x7E]/g, '').trim();
}

function readGroup0Item(buf, offset) {
  if (offset + 2 > buf.length) return null;
  const dataType = buf[offset];
  const len = buf[offset + 1];
  const total = 2 + len;
  if (offset + total > buf.length) return null;
  const text = decodeAttributeValue(buf, offset, total);
  return { text, nextOffset: offset + total };
}

function fixedSkipSize(grp, varNum) {
  switch (grp) {
    case 2: // Binary Input Event
      if (varNum === 1) return 1;
      if (varNum === 2) return 7;
      if (varNum === 3) return 3;
      return -1;
    case 3: // Double-bit Binary Input
      if (varNum === 2) return 1;
      return -1;
    case 4: // Double-bit Binary Input Event
      if (varNum === 1) return 1;
      if (varNum === 2) return 7;
      if (varNum === 3) return 3;
      return -1;
    case 11: // Binary Output Event
      if (varNum === 1) return 1;
      if (varNum === 2) return 7;
      return -1;
    case 21: // Frozen Counter
      if (varNum === 1 || varNum === 3) return 5;
      if (varNum === 2 || varNum === 4) return 3;
      if (varNum === 5 || varNum === 7) return 11;
      if (varNum === 6 || varNum === 8) return 9;
      if (varNum === 9 || varNum === 11) return 4;
      if (varNum === 10 || varNum === 12) return 2;
      return -1;
    case 22: // Counter Event
      if (varNum === 1 || varNum === 3) return 5;
      if (varNum === 2 || varNum === 4) return 3;
      if (varNum === 5 || varNum === 7) return 11;
      if (varNum === 6 || varNum === 8) return 9;
      return -1;
    case 23: // Frozen Counter Event
      if (varNum === 1 || varNum === 3) return 5;
      if (varNum === 2 || varNum === 4) return 3;
      if (varNum === 5 || varNum === 7) return 11;
      if (varNum === 6 || varNum === 8) return 9;
      return -1;
    case 32: // Analog Input Event
      if (varNum === 1 || varNum === 5) return 5;
      if (varNum === 2) return 3;
      if (varNum === 3 || varNum === 7) return 11;
      if (varNum === 4 || varNum === 6) return 9;
      if (varNum === 8) return 15;
      return -1;
    case 42: // Analog Output Event
      if (varNum === 1 || varNum === 5) return 5;
      if (varNum === 2) return 3;
      if (varNum === 3 || varNum === 7) return 11;
      if (varNum === 4 || varNum === 6) return 9;
      if (varNum === 8) return 15;
      return -1;
    case 50: // Time and Date
      if (varNum === 1 || varNum === 3) return 6;
      if (varNum === 2) return 10;
      if (varNum === 4) return 11;
      return -1;
    case 51: // Common Time of Occurrence
      if (varNum === 1 || varNum === 2) return 6;
      return -1;
    case 52: // Time Delay
      if (varNum === 1 || varNum === 2) return 2;
      return -1;
    default:
      return -1;
  }
}

function decodeNumericItem(grp, varNum, buf, offset) {
  if (grp === 20) {
    if (varNum === 1 || varNum === 3) {
      if (offset + 5 > buf.length) return null;
      const flags = buf[offset];
      return { value: buf.readUInt32LE(offset + 1), flags, online: Boolean(flags & 0x01), dataType: 'uint32', size: 5 };
    }
    if (varNum === 2 || varNum === 4) {
      if (offset + 3 > buf.length) return null;
      const flags = buf[offset];
      return { value: buf.readUInt16LE(offset + 1), flags, online: Boolean(flags & 0x01), dataType: 'uint16', size: 3 };
    }
    if (varNum === 5 || varNum === 7) {
      if (offset + 4 > buf.length) return null;
      return { value: buf.readUInt32LE(offset), flags: 0x01, online: true, dataType: 'uint32', size: 4 };
    }
    if (varNum === 6 || varNum === 8) {
      if (offset + 2 > buf.length) return null;
      return { value: buf.readUInt16LE(offset), flags: 0x01, online: true, dataType: 'uint16', size: 2 };
    }
    return null;
  }

  if (grp === 30) {
    if (varNum === 1) {
      if (offset + 5 > buf.length) return null;
      const flags = buf[offset];
      return { value: buf.readInt32LE(offset + 1), flags, online: Boolean(flags & 0x01), dataType: 'int32', size: 5 };
    }
    if (varNum === 2) {
      if (offset + 3 > buf.length) return null;
      const flags = buf[offset];
      return { value: buf.readInt16LE(offset + 1), flags, online: Boolean(flags & 0x01), dataType: 'int16', size: 3 };
    }
    if (varNum === 3) {
      if (offset + 4 > buf.length) return null;
      return { value: buf.readInt32LE(offset), flags: 0x01, online: true, dataType: 'int32', size: 4 };
    }
    if (varNum === 4) {
      if (offset + 2 > buf.length) return null;
      return { value: buf.readInt16LE(offset), flags: 0x01, online: true, dataType: 'int16', size: 2 };
    }
    if (varNum === 5) {
      if (offset + 5 > buf.length) return null;
      const flags = buf[offset];
      return { value: buf.readFloatLE(offset + 1), flags, online: Boolean(flags & 0x01), dataType: 'float32', size: 5 };
    }
    if (varNum === 6) {
      if (offset + 9 > buf.length) return null;
      const flags = buf[offset];
      return { value: buf.readDoubleLE(offset + 1), flags, online: Boolean(flags & 0x01), dataType: 'number', size: 9 };
    }
    return null;
  }

  if (grp === 40) {
    if (varNum === 1) {
      if (offset + 5 > buf.length) return null;
      const flags = buf[offset];
      return { value: buf.readInt32LE(offset + 1), flags, online: Boolean(flags & 0x01), dataType: 'int32', size: 5 };
    }
    if (varNum === 2) {
      if (offset + 3 > buf.length) return null;
      const flags = buf[offset];
      return { value: buf.readInt16LE(offset + 1), flags, online: Boolean(flags & 0x01), dataType: 'int16', size: 3 };
    }
    if (varNum === 3) {
      if (offset + 5 > buf.length) return null;
      const flags = buf[offset];
      return { value: buf.readFloatLE(offset + 1), flags, online: Boolean(flags & 0x01), dataType: 'float32', size: 5 };
    }
    if (varNum === 4) {
      if (offset + 9 > buf.length) return null;
      const flags = buf[offset];
      return { value: buf.readDoubleLE(offset + 1), flags, online: Boolean(flags & 0x01), dataType: 'number', size: 9 };
    }
    return null;
  }

  if (grp === 41) {
    if (varNum === 1) {
      if (offset + 5 > buf.length) return null;
      const status = buf[offset + 4];
      return { value: buf.readInt32LE(offset), flags: status === 0 ? 0x01 : 0x00, online: status === 0, dataType: 'int32', size: 5 };
    }
    if (varNum === 2) {
      if (offset + 3 > buf.length) return null;
      const status = buf[offset + 2];
      return { value: buf.readInt16LE(offset), flags: status === 0 ? 0x01 : 0x00, online: status === 0, dataType: 'int16', size: 3 };
    }
    if (varNum === 3) {
      if (offset + 5 > buf.length) return null;
      const status = buf[offset + 4];
      return { value: buf.readFloatLE(offset), flags: status === 0 ? 0x01 : 0x00, online: status === 0, dataType: 'float32', size: 5 };
    }
    if (varNum === 4) {
      if (offset + 9 > buf.length) return null;
      const status = buf[offset + 8];
      return { value: buf.readDoubleLE(offset), flags: status === 0 ? 0x01 : 0x00, online: status === 0, dataType: 'number', size: 9 };
    }
    return null;
  }

  return null;
}

/**
 * Parse IEEE 1815 Application Response object blocks into structured point records.
 * Enumerable keys are strictly point keys ("BI:0", "BO:0", "AI:0", "AO:0", "CI:0").
 * Non-enumerable `deviceAttributes` and `warnings` properties carry Group 0 attributes and parse warnings.
 * @param {Uint8Array | Buffer} appPayload
 * @returns {Record<string, { key: string, group: string, index: number, value: boolean|number, flags: number, online: boolean, dnpGroup: number, variation: number, dataType: string, writable: boolean }>}
 */
export function parseDnp3Objects(appPayload) {
  const buf = Buffer.isBuffer(appPayload) ? appPayload : Buffer.from(appPayload ?? []);
  const points = {};
  const deviceAttributes = {};
  const warnings = [];
  let i = 0;
  const n = buf.length;

  while (i + 3 <= n) {
    const grp = buf[i];
    const varNum = buf[i + 1];
    const qual = buf[i + 2];
    i += 3;

    let count = 0;
    let startIndex = 0;
    let indexPrefixBytes = 0;
    let freeFormat2B = false;

    if (qual === 0x00) {
      if (i + 2 > n) { warnings.push(`Truncated qualifier 0x00 header for Group ${grp} Var ${varNum}.`); break; }
      const start = buf[i];
      const stop = buf[i + 1];
      i += 2;
      if (stop < start) { warnings.push(`Invalid range ${start}..${stop} for Group ${grp} Var ${varNum}.`); break; }
      startIndex = start;
      count = stop - start + 1;
    } else if (qual === 0x01) {
      if (i + 4 > n) { warnings.push(`Truncated qualifier 0x01 header for Group ${grp} Var ${varNum}.`); break; }
      const start = buf.readUInt16LE(i);
      const stop = buf.readUInt16LE(i + 2);
      i += 4;
      if (stop < start) { warnings.push(`Invalid range ${start}..${stop} for Group ${grp} Var ${varNum}.`); break; }
      startIndex = start;
      count = stop - start + 1;
    } else if (qual === 0x06) {
      // No range field (all objects header with no body)
      count = 0;
      continue;
    } else if (qual === 0x07) {
      if (i + 1 > n) { warnings.push(`Truncated qualifier 0x07 header for Group ${grp} Var ${varNum}.`); break; }
      count = buf[i];
      i += 1;
    } else if (qual === 0x08) {
      if (i + 2 > n) { warnings.push(`Truncated qualifier 0x08 header for Group ${grp} Var ${varNum}.`); break; }
      count = buf.readUInt16LE(i);
      i += 2;
    } else if (qual === 0x17) {
      if (i + 1 > n) { warnings.push(`Truncated qualifier 0x17 header for Group ${grp} Var ${varNum}.`); break; }
      count = buf[i];
      i += 1;
      indexPrefixBytes = 1;
    } else if (qual === 0x28) {
      if (i + 2 > n) { warnings.push(`Truncated qualifier 0x28 header for Group ${grp} Var ${varNum}.`); break; }
      count = buf.readUInt16LE(i);
      i += 2;
      indexPrefixBytes = 2;
    } else if (qual === 0x5B) {
      if (i + 1 > n) { warnings.push(`Truncated qualifier 0x5B header for Group ${grp} Var ${varNum}.`); break; }
      count = buf[i];
      i += 1;
      freeFormat2B = true;
    } else {
      warnings.push(`Skipped unsupported DNP3 qualifier 0x${qual.toString(16).toUpperCase().padStart(2, '0')} for Group ${grp} Var ${varNum}.`);
      break;
    }

    // Free-format variable-length objects (Qualifier 0x5B: 2-byte LE size per object)
    if (freeFormat2B) {
      let aborted = false;
      for (let k = 0; k < count; k++) {
        if (i + 2 > n) { warnings.push(`Truncated free-format object in Group ${grp} Var ${varNum}.`); aborted = true; break; }
        const size = buf.readUInt16LE(i);
        i += 2;
        if (i + size > n) { warnings.push(`Truncated free-format payload in Group ${grp} Var ${varNum}.`); aborted = true; break; }
        if (grp === 0) {
          const attrName = GROUP0_ATTR_NAMES[varNum];
          const text = decodeAttributeValue(buf, i, size);
          if (attrName && text) {
            deviceAttributes[attrName] = text;
          } else if (varNum === 254 && text) {
            deviceAttributes.all ??= [];
            deviceAttributes.all.push(text);
          }
        }
        i += size;
      }
      if (aborted) break;
      continue;
    }

    // Group 0: Device Attributes (non-0x5B qualifiers: 0x00, 0x01, 0x07, 0x08, 0x17, 0x28)
    if (grp === 0) {
      let aborted = false;
      for (let k = 0; k < count; k++) {
        if (indexPrefixBytes > 0) {
          if (i + indexPrefixBytes > n) { aborted = true; break; }
          i += indexPrefixBytes;
        }
        const item = readGroup0Item(buf, i);
        if (!item) {
          warnings.push(`Truncated Group 0 Var ${varNum} device attribute.`);
          aborted = true;
          break;
        }
        i = item.nextOffset;
        const attrName = GROUP0_ATTR_NAMES[varNum];
        if (attrName && item.text) {
          deviceAttributes[attrName] = item.text;
        } else if (varNum === 254 && item.text) {
          deviceAttributes.all ??= [];
          deviceAttributes.all.push(item.text);
        }
      }
      if (aborted) break;
      continue;
    }

    // Packed bit groups without index prefix: Group 1 Var 1, Group 10 Var 1, Group 80 Var 1
    if ((grp === 1 || grp === 10 || grp === 80) && varNum === 1 && indexPrefixBytes === 0) {
      const byteCount = Math.ceil(count / 8);
      if (i + byteCount > n) {
        warnings.push(`Truncated packed bit payload for Group ${grp} Var 1.`);
        break;
      }
      if (grp === 1 || grp === 10) {
        const group = grp === 1 ? 'BI' : 'BO';
        const writable = grp === 10;
        for (let k = 0; k < count; k++) {
          const bitVal = Boolean((buf[i + (k >> 3)] >> (k & 7)) & 1);
          const index = startIndex + k;
          const key = `${group}:${index}`;
          points[key] = {
            key,
            group,
            index,
            value: bitVal,
            flags: bitVal ? 0x81 : 0x01,
            online: true,
            dnpGroup: grp,
            variation: varNum,
            dataType: 'boolean',
            writable,
          };
        }
      }
      i += byteCount;
      continue;
    }

    // Known non-point / frozen / event / time groups: skip cleanly without failing poll
    const skipLen = fixedSkipSize(grp, varNum);
    if (skipLen > 0) {
      const needed = count * (indexPrefixBytes + skipLen);
      if (i + needed > n) {
        warnings.push(`Truncated Group ${grp} Var ${varNum} block.`);
        break;
      }
      i += needed;
      continue;
    }

    // Per-object parsing for Groups 1, 10, 12, 20, 30, 40, 41
    let stopParsing = false;
    for (let k = 0; k < count; k++) {
      let ptIndex;
      if (indexPrefixBytes === 1) {
        if (i + 1 > n) { warnings.push(`Truncated 1-byte index in Group ${grp} Var ${varNum}.`); stopParsing = true; break; }
        ptIndex = buf[i];
        i += 1;
      } else if (indexPrefixBytes === 2) {
        if (i + 2 > n) { warnings.push(`Truncated 2-byte index in Group ${grp} Var ${varNum}.`); stopParsing = true; break; }
        ptIndex = buf.readUInt16LE(i);
        i += 2;
      } else {
        ptIndex = startIndex + k;
      }

      if ((grp === 1 || grp === 10) && varNum === 1) {
        // Indexed single-bit binary
        if (i + 1 > n) { stopParsing = true; break; }
        const bitVal = Boolean(buf[i] & 1);
        i += 1;
        const group = grp === 1 ? 'BI' : 'BO';
        const key = `${group}:${ptIndex}`;
        points[key] = {
          key, group, index: ptIndex, value: bitVal,
          flags: bitVal ? 0x81 : 0x01, online: true,
          dnpGroup: grp, variation: varNum, dataType: 'boolean', writable: grp === 10,
        };
      } else if ((grp === 1 || grp === 10) && varNum === 2) {
        if (i + 1 > n) { warnings.push(`Truncated flags in Group ${grp} Var 2.`); stopParsing = true; break; }
        const flags = buf[i];
        i += 1;
        const group = grp === 1 ? 'BI' : 'BO';
        const key = `${group}:${ptIndex}`;
        points[key] = {
          key, group, index: ptIndex, value: Boolean(flags & 0x80),
          flags, online: Boolean(flags & 0x01),
          dnpGroup: grp, variation: varNum, dataType: 'boolean', writable: grp === 10,
        };
      } else if (grp === 12 && varNum === 1) {
        if (i + 11 > n) { warnings.push('Truncated CROB echo in Group 12 Var 1.'); stopParsing = true; break; }
        const ctrlCode = buf[i];
        const status = buf[i + 10];
        i += 11;
        const opCode = ctrlCode & 0x0F;
        const val = opCode === 0x03 || opCode === 0x01;
        const key = `BO:${ptIndex}`;
        points[key] = {
          key, group: 'BO', index: ptIndex, value: val,
          flags: status === 0 ? (val ? 0x81 : 0x01) : 0x00,
          online: status === 0,
          dnpGroup: 12, variation: 1, dataType: 'boolean', writable: true,
        };
      } else if (grp === 20 || grp === 30 || grp === 40 || grp === 41) {
        const decoded = decodeNumericItem(grp, varNum, buf, i);
        if (!decoded) {
          warnings.push(`Unsupported or truncated Group ${grp} Var ${varNum}.`);
          stopParsing = true;
          break;
        }
        i += decoded.size;
        const group = grp === 20 ? 'CI' : (grp === 30 ? 'AI' : 'AO');
        const key = `${group}:${ptIndex}`;
        points[key] = {
          key,
          group,
          index: ptIndex,
          value: decoded.value,
          flags: decoded.flags,
          online: decoded.online,
          dnpGroup: grp,
          variation: varNum,
          dataType: decoded.dataType,
          writable: grp === 40 || grp === 41,
        };
      } else {
        warnings.push(`Skipped unknown DNP3 Object Group ${grp} Var ${varNum}; stopped parsing remaining objects in fragment.`);
        stopParsing = true;
        break;
      }
    }

    if (stopParsing) break;
  }

  Object.defineProperty(points, 'deviceAttributes', { value: deviceAttributes, enumerable: false });
  Object.defineProperty(points, 'warnings', { value: warnings, enumerable: false });
  return points;
}

/**
 * Convenience helper extracting normalized Group 0 device attributes from an APDU payload.
 * @param {Uint8Array | Buffer} appPayload
 * @returns {{ vendor?: string, product?: string, serial?: string, firmware?: string, hardware?: string } | null}
 */
export function parseDnp3DeviceAttributes(appPayload) {
  const parsed = parseDnp3Objects(appPayload);
  const attrs = parsed.deviceAttributes;
  const out = {};
  for (const field of ['vendor', 'product', 'serial', 'firmware', 'hardware']) {
    if (attrs[field]) out[field] = attrs[field];
  }
  return Object.keys(out).length > 0 ? out : null;
}

// ---------------------------------------------------------------------------
// Control Object Encoders (Group 12 Var 1 CROB & Group 41 Analog Output)
// ---------------------------------------------------------------------------

function resolveCrobCode(boolVal, controlVariation) {
  const mode = typeof controlVariation === 'string' ? controlVariation.trim().toLowerCase() : controlVariation;
  if (mode === undefined || mode === null || mode === '' || mode === 'auto' || mode === 'latch' || mode === 'crob-latch') {
    return boolVal ? 0x03 : 0x04; // LATCH_ON / LATCH_OFF
  }
  if (mode === 'pulse' || mode === 'crob-pulse') {
    return boolVal ? 0x01 : 0x02; // PULSE_ON / PULSE_OFF
  }
  if (mode === 'latch-on') return 0x03;
  if (mode === 'latch-off') return 0x04;
  if (mode === 'pulse-on') return 0x01;
  if (mode === 'pulse-off') return 0x02;
  if (Number.isInteger(mode) && mode >= 1 && mode <= 4) return mode;
  throw new Error(`Unsupported DNP3 CROB control variation: ${controlVariation}`);
}

/**
 * Encode Group 12 Var 1 CROB object with Qualifier 0x28 (2-byte count + 2-byte index).
 * @param {number} index Binary Output point index (0..65535)
 * @param {boolean} boolVal Desired output state
 * @param {{ controlVariation?: string | number, pulseOnMs?: number, pulseOffMs?: number }} [options]
 * @returns {Buffer}
 */
export function encodeCrobObject(index, boolVal, { controlVariation = 'latch', pulseOnMs = 100, pulseOffMs = 0 } = {}) {
  if (!Number.isInteger(index) || index < 0 || index > 0xFFFF) {
    throw new RangeError('DNP3 Binary Output index must be an integer from 0 to 65535.');
  }
  if (typeof boolVal !== 'boolean') {
    throw new TypeError('DNP3 CROB value must be a boolean.');
  }
  if (!Number.isInteger(pulseOnMs) || pulseOnMs < 0 || pulseOnMs > 0xFFFFFFFF) {
    throw new RangeError('DNP3 CROB pulseOnMs must be an unsigned 32-bit integer.');
  }
  if (!Number.isInteger(pulseOffMs) || pulseOffMs < 0 || pulseOffMs > 0xFFFFFFFF) {
    throw new RangeError('DNP3 CROB pulseOffMs must be an unsigned 32-bit integer.');
  }

  const ctrlCode = resolveCrobCode(boolVal, controlVariation);
  const out = Buffer.allocUnsafe(18);
  out[0] = 12; // Group 12
  out[1] = 1;  // Variation 1 (CROB)
  out[2] = 0x28; // Qualifier: 2B count + 2B index
  out.writeUInt16LE(1, 3); // Count = 1
  out.writeUInt16LE(index, 5); // Point Index
  out[7] = ctrlCode; // Control Code
  out[8] = 1; // Count = 1
  out.writeUInt32LE(pulseOnMs, 9); // On-time (ms)
  out.writeUInt32LE(pulseOffMs, 13); // Off-time (ms)
  out[17] = 0; // Status = 0 (REQ)
  return out;
}

function resolveAnalogVariation(variation) {
  if (variation === 1 || variation === 2 || variation === 3 || variation === 4) return variation;
  const key = String(variation ?? 'int16').trim().toLowerCase();
  if (key === '1' || key === 'int32' || key === 'i32' || key === 'ao-int32') return 1;
  if (key === '2' || key === 'int16' || key === 'i16' || key === 'ao-int16') return 2;
  if (key === '3' || key === 'float32' || key === 'f32' || key === 'ao-float32') return 3;
  if (key === '4' || key === 'float64' || key === 'f64' || key === 'number' || key === 'ao-float64') return 4;
  throw new Error(`Unsupported DNP3 Analog Output variation: ${variation}`);
}

/**
 * Encode Group 41 Analog Output Command with Qualifier 0x28 (2-byte count + 2-byte index).
 * Var 1 = int32, Var 2 = int16, Var 3 = float32, Var 4 = float64.
 * @param {number} index Analog Output point index (0..65535)
 * @param {number} numericVal Raw numeric value to write
 * @param {number | string} [variation=2] Variation number (1..4) or type name
 * @returns {Buffer}
 */
export function encodeAnalogOutObject(index, numericVal, variation = 2) {
  if (!Number.isInteger(index) || index < 0 || index > 0xFFFF) {
    throw new RangeError('DNP3 Analog Output index must be an integer from 0 to 65535.');
  }
  if (typeof numericVal !== 'number' || !Number.isFinite(numericVal)) {
    throw new TypeError('DNP3 Analog Output value must be a finite number.');
  }

  const varNum = resolveAnalogVariation(variation);
  const valueSize = varNum === 2 ? 2 : (varNum === 4 ? 8 : 4);
  const out = Buffer.allocUnsafe(7 + valueSize + 1);
  out[0] = 41; // Group 41
  out[1] = varNum;
  out[2] = 0x28; // Qualifier: 2B count + 2B index
  out.writeUInt16LE(1, 3);
  out.writeUInt16LE(index, 5);

  if (varNum === 1) {
    if (!Number.isInteger(numericVal) || numericVal < -2147483648 || numericVal > 2147483647) {
      throw new RangeError('DNP3 Group 41 Var 1 requires a 32-bit signed integer (-2147483648..2147483647).');
    }
    out.writeInt32LE(numericVal, 7);
    out[11] = 0;
  } else if (varNum === 2) {
    if (!Number.isInteger(numericVal) || numericVal < -32768 || numericVal > 32767) {
      throw new RangeError('DNP3 Group 41 Var 2 requires a 16-bit signed integer (-32768..32767).');
    }
    out.writeInt16LE(numericVal, 7);
    out[9] = 0;
  } else if (varNum === 3) {
    out.writeFloatLE(numericVal, 7);
    out[11] = 0;
  } else {
    out.writeDoubleLE(numericVal, 7);
    out[15] = 0;
  }

  return out;
}
