export const maxPayload = 65536;

// Encode one or more reviewed Send Area fields into a copy of the current command frame buffer.
// Untouched and unmapped bytes keep their previous sent value (or 0 before first send).
function encodeRawField(frame, m, value) {
  const {byteOffset, byteOrder = 'BE', byteLength, bitIndex} = m.driverFields || {};
  const width = byteLength ?? widths[m.type];
  const label = m.displayName || m.tag;
  if (!width) throw new Error('Enter the text field width in bytes for ' + label + '.');
  if (m.type !== 'string' && width !== widths[m.type] && !(width === 1 && ['int16', 'uint16'].includes(m.type))) {
    throw new Error('Value width does not match ' + m.type + ' for ' + label + '.');
  }
  if (bitIndex !== undefined && m.type !== 'boolean') throw new Error('Bit index applies only to Boolean tags.');
  if (!Number.isInteger(byteOffset) || byteOffset < 0 || byteOffset + width > frame.length) {
    throw new Error('Raw TCP command tag extends beyond the send frame size for ' + label + '.');
  }
  if (m.type === 'boolean') {
    if (typeof value !== 'boolean') throw new Error('Enter true or false for ' + label + '.');
    if (bitIndex !== undefined) {
      if (!Number.isInteger(bitIndex) || bitIndex < 0 || bitIndex > 7) throw new Error('Invalid bit index for ' + label + '.');
      if (value) frame[byteOffset] |= 1 << bitIndex;
      else frame[byteOffset] &= ~(1 << bitIndex);
    } else {
      frame[byteOffset] = value ? 1 : 0;
    }
    return;
  }
  if (m.type === 'string') {
    if (typeof value !== 'string') throw new Error('Enter a text value for ' + label + '.');
    const encoded = Buffer.from(value, 'utf8');
    if (encoded.length > width) throw new Error('Text value exceeds the ' + width + '-byte limit for ' + label + '.');
    frame.fill(0, byteOffset, byteOffset + width);
    encoded.copy(frame, byteOffset);
    return;
  }
  if (!['int16', 'uint16', 'int32', 'uint32', 'float32', 'number'].includes(m.type)) {
    throw new Error('Unsupported command data type for ' + label + '.');
  }
  if (width > 1 && !['LE', 'BE', 'LE_SWAP', 'BE_SWAP'].includes(byteOrder)) {
    throw new Error('Unsupported byte order for ' + label + '.');
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error('Enter a valid numeric value for ' + label + '.');
  }
  const raw = (value - m.offset) / m.scale;
  if (!Number.isFinite(raw) || (m.writeMin !== undefined && value < m.writeMin) || (m.writeMax !== undefined && value > m.writeMax)) {
    throw new Error('Value outside engineering limits for ' + label + '.');
  }
  const bytes = frame.subarray(byteOffset, byteOffset + width);
  const le = byteOrder.startsWith('LE');
  if (m.type === 'float32') {
    if (!Number.isFinite(Math.fround(raw))) throw new Error('Value exceeds Float32 range.');
    if (le) bytes.writeFloatLE(raw); else bytes.writeFloatBE(raw);
  } else if (m.type === 'number') {
    if (le) bytes.writeDoubleLE(raw); else bytes.writeDoubleBE(raw);
  } else {
    if (!Number.isInteger(raw)) throw new Error('The scaled value must be an integer for ' + m.tag + '.');
    const unsigned = m.type.startsWith('uint');
    const min = unsigned ? 0 : -(2 ** (width * 8 - 1));
    const max = unsigned ? (2 ** (width * 8)) - 1 : (2 ** (width * 8 - 1)) - 1;
    if (raw < min || raw > max) throw new Error('Scaled value is outside the ' + (width * 8) + '-bit range for ' + label + '.');
    if (width === 1) {
      if (unsigned) bytes.writeUInt8(raw, 0); else bytes.writeInt8(raw, 0);
    } else if (unsigned) {
      if (le) bytes.writeUIntLE(raw, 0, width); else bytes.writeUIntBE(raw, 0, width);
    } else {
      if (le) bytes.writeIntLE(raw, 0, width); else bytes.writeIntBE(raw, 0, width);
    }
  }
  if (byteOrder.endsWith('_SWAP') && width > 2) {
    const source = Buffer.from(bytes);
    for (let i = 0; i < width; i += 2) source.copy(bytes, width - i - 2, i, i + 2);
  }
}

export function rawCommandFrame(group, values, baseFrame) {
  if (!Array.isArray(group) || !group.length || !values || typeof values !== 'object' || Array.isArray(values)) {
    throw new Error('Enter a command value to send.');
  }
  const entries = Object.entries(values);
  if (!entries.length) throw new Error('Enter a command value to send.');
  const byId = new Map(group.map(m => [m.id, m]));
  const first = byId.get(entries[0][0]);
  if (!first?.streamWrite?.frameBytes) throw new Error('Select a writable Raw TCP tag.');
  const size = first.streamWrite.frameBytes;
  if (!Number.isInteger(size) || size < 1 || size > maxPayload) throw new Error('Invalid Raw TCP send frame size.');
  if (group.some(m => m.streamWrite?.frameBytes !== size)) {
    throw new Error('Set every tag in this send area to the same PLC TRCV frame length before writing.');
  }
  const frame = Buffer.isBuffer(baseFrame) && baseFrame.length === size ? Buffer.from(baseFrame) : Buffer.alloc(size);
  const targets = entries.map(([id, value]) => {
    const m = byId.get(id);
    if (!m || !m.writeEnabled || m.enabled === false || m.access === 'read' || m.streamWrite?.frameBytes !== size) {
      throw new Error('Select a writable Raw TCP tag in this send area.');
    }
    return {m, value};
  }).sort((a, b) => (a.m.driverFields?.byteOffset ?? 0) - (b.m.driverFields?.byteOffset ?? 0));
  for (const {m, value} of targets) encodeRawField(frame, m, value);
  return frame;
}
const widths = {boolean:1, int16:2, uint16:2, int32:4, uint32:4, float32:4, number:8};
const utf8 = new TextDecoder('utf-8', {fatal:true});

export function catalogByteOffset(fields) {
  if (fields?.byteOffset !== undefined) return fields.byteOffset;
  if (/^\d+$/.test(String(fields?.address ?? ''))) return Number(fields.address);
}

export function rawProfileLayout(points) {
  let bytes = 0, usesAddress = false;
  for (const entry of points.filter(row => row.mapping?.read_allowed)) {
    const fields = entry.nativeMapping?.mapping_fields;
    const offset = catalogByteOffset(fields);
    if (offset === undefined) return null;
    const width = fields.byteLength ?? widths[entry.point.data_type.toLowerCase().replace(/^bool$/,'boolean')];
    if (!Number.isInteger(width) || width < 1 || !Number.isInteger(offset) || offset < 0) return null;
    bytes = Math.max(bytes, offset + width);
    usesAddress ||= fields.byteOffset === undefined;
  }
  return bytes > 0 && bytes <= maxPayload ? {bytes,usesAddress} : null;
}

function hex(value, label) {
  if (!value) return Buffer.alloc(0);
  if (!/^(?:[a-f0-9]{2})+$/i.test(value)) throw new Error(label+' must contain complete HEX byte pairs without spaces.');
  return Buffer.from(value, 'hex');
}

export function rawFraming(config) {
  const {framing,frameBytes,delimiterHex} = config;
  if (framing === 'fixed' && !frameBytes) throw new Error('Enter the documented fixed frame size.');
  if (frameBytes && framing !== 'fixed') throw new Error('Fixed payload size applies only to fixed framing.');
  if (framing === 'delimiter' && !delimiterHex) throw new Error('Enter the frame delimiter in HEX.');
  if (delimiterHex && framing !== 'delimiter') throw new Error('Delimiter HEX applies only to delimited frames.');
  return {framing,frameBytes,delimiter:hex(delimiterHex,'Delimiter')};
}

export function rawPoint(config, mapping) {
  const {byteOffset,byteOrder,byteLength,bitIndex,requestHex,replyBytes,prefixHex} = mapping.driverFields;
  const {type} = mapping;
  const width = byteLength ?? widths[type];
  if (!width) throw new Error('Enter the text field width in bytes.');
  if (type !== 'string' && width !== widths[type] && !(width === 1 && ['int16','uint16'].includes(type))) {
    throw new Error('Value width does not match '+type+'.');
  }
  if (bitIndex !== undefined && type !== 'boolean') throw new Error('Bit index applies only to Boolean tags.');
  if (config.mode === 'receive' && requestHex) throw new Error('Remove the read request for receive mode.');
  if (config.mode !== 'receive' && !requestHex) throw new Error('Enter the documented read-only request in HEX.');
  if (replyBytes && (config.mode === 'receive' || config.framing !== 'fixed')) throw new Error('Reply size overrides require fixed request/response framing.');
  const framing = rawFraming(config);
  framing.frameBytes = replyBytes ?? framing.frameBytes;
  const prefix = hex(prefixHex,'Expected prefix');
  const limit = framing.frameBytes ?? maxPayload;
  if (byteOffset + width > limit || prefix.length > limit) throw new Error('Raw TCP tag or prefix extends beyond the payload.');
  return {mapping,type,byteOffset,byteOrder,width,bitIndex,prefix,request:hex(requestHex,'Read request'),framing};
}

export function decodeRawPoint(payload, point) {
  const {type,byteOffset,byteOrder,width,bitIndex,prefix} = point;
  if (!payload.subarray(0,prefix.length).equals(prefix)) throw new Error('Raw TCP payload prefix mismatch.');
  if (byteOffset + width > payload.length) throw new Error('Raw TCP payload is too short for the mapped field.');
  const bytes = payload.subarray(byteOffset,byteOffset+width);
  if (type === 'boolean') {
    if (bitIndex !== undefined) return Boolean(bytes[0] & (1 << bitIndex));
    if (bytes[0] > 1) throw new Error('Boolean byte must be 0 or 1, or specify a bit index.');
    return bytes[0] === 1;
  }
  if (type === 'string') return utf8.decode(bytes).replace(/\0+$/u,'');
  if (width === 1) return type === 'int16' ? bytes.readInt8() : bytes.readUInt8();
  // Swap 16-bit word order while keeping the configured byte order within a word.
  let data = bytes;
  if (byteOrder.endsWith('_SWAP') && width > 2) {
    data = Buffer.allocUnsafe(width);
    for (let i=0; i<width; i+=2) bytes.copy(data,width-i-2,i,i+2);
  }
  const little = byteOrder.startsWith('LE');
  if (type === 'float32') return little ? data.readFloatLE() : data.readFloatBE();
  if (type === 'number') return little ? data.readDoubleLE() : data.readDoubleBE();
  if (type.startsWith('uint')) return little ? data.readUIntLE(0,width) : data.readUIntBE(0,width);
  return little ? data.readIntLE(0,width) : data.readIntBE(0,width);
}
