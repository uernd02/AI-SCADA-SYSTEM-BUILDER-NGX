// Standard (non-optimized) Siemens DB addresses, using zero-based byte offsets.
export const s7Types = Object.freeze({
  boolean: { code: 'X', bytes: 1 },
  uint16: { code: 'WORD', bytes: 2, min: 0, max: 65535 },
  int16: { code: 'INT', bytes: 2, min: -32768, max: 32767 },
  uint32: { code: 'DWORD', bytes: 4, min: 0, max: 4294967295 },
  int32: { code: 'DINT', bytes: 4, min: -2147483648, max: 2147483647 },
  float32: { code: 'REAL', bytes: 4 },
});
export function s7Address(mapping) {
  const type = s7Types[mapping.type];
  if (!type) throw new Error('Siemens S7 needs BOOL, INT, WORD, DINT, DWORD or REAL.');
  return `DB${mapping.dbNumber},${type.code}${mapping.byteOffset}${mapping.type === 'boolean' ? '.' + mapping.bitOffset : ''}`;
}
// Catalog uploads can carry a TIA absolute address instead of separate driver fields.
export function s7Coordinates(values, type) {
  if (!values.address) return values;
  const address = String(values.address).trim().toUpperCase().replace(/^%/, '');
  const db = /^DB(\d+)\.DB([XWD])(\d+)(?:\.(\d+))?$/.exec(address);
  const memory = /^([IQM])([XWD]?)(\d+)(?:\.(\d+))?$/.exec(address);
  const match = db || memory;
  if (!match) {
    throw new Error('Specify an absolute S7 address or its area and byte offset.');
  }
  const [, area, size, byte, bit] = match;
  const width = type === 'boolean' ? 'X' : ({2:'W',4:'D'})[s7Types[type]?.bytes];
  if (!width || (size || 'X') !== width || (bit !== undefined) !== (width === 'X')) {
    throw new Error('S7 address width does not match the data type: ' + address);
  }
  const fields = {s7Area: db ? 'DB' : area, byteOffset: Number(byte)};
  if (db) fields.dbNumber = Number(area);
  if (bit !== undefined) fields.bitOffset = Number(bit);
  for (const [key, value] of Object.entries(fields)) {
    if (values[key] != null && (key === 's7Area' ? String(values[key]).toUpperCase() : Number(values[key])) !== value)
      throw new Error('S7 address conflicts with ' + key + ': ' + address);
  }
  return {...values, ...fields};
}
export function validS7Read(raw, mapping) {
  const type = s7Types[mapping.type];
  if (mapping.type === 'boolean') return typeof raw === 'boolean';
  return typeof raw === 'number' && Number.isFinite(raw) && (mapping.type === 'float32'
    ? Number.isFinite(Math.fround(raw)) : Number.isInteger(raw) && raw >= type.min && raw <= type.max);
}
export function s7WriteValue(value, mapping) {
  if (mapping.type === 'boolean') {
    if (typeof value !== 'boolean') throw new Error('BOOL writes require true or false.');
    return value;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Enter a finite numeric write value.');
  if (value < mapping.writeMin || value > mapping.writeMax) throw new Error('Value is outside the configured S7 write limits.');
  let raw = (value - mapping.offset) / mapping.scale;
  const type = s7Types[mapping.type];
  if (!type) throw new Error('Unsupported S7 data type.');
  if (mapping.type === 'float32') {
    raw = Math.fround(raw);
    if (!Number.isFinite(raw)) throw new Error('Value exceeds the REAL / Float32 range after scaling.');
  } else {
    const rounded = Math.round(raw);
    if (!Number.isFinite(raw) || Math.abs(raw - rounded) > Number.EPSILON * Math.max(1, Math.abs(raw)) * 8 || rounded < type.min || rounded > type.max) {
      throw new Error(`${type.code} requires a raw whole number from ${type.min} to ${type.max}. Raw value = (entered value - offset) / scale.`);
    }
    raw = rounded;
  }
  return raw;
}
