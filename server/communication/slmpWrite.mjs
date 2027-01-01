import {getDriverPlugin} from './pluginRegistry.mjs';
import {s7WriteValue} from './s7Values.mjs';

// The shipped, signed SLMP package only supplies the read codec. The host owns
// the write command and only pairs it with that exact, verified release.
export function canWriteSlmp(device) {
  return device?.protocol === 'slmp-tcp' &&
    getDriverPlugin(device.protocol, device.protocolVersion)?.sha256 ===
      'ea9cb6fa445aa54a45e980f5ff4777f7d51ae6b28723faa658ce0bda919e576d';
}

export function slmpRange(mapping) {
  const address = /^([DM])(\d{1,8})$/i.exec(mapping.driverFields?.address ?? '');
  const bit = mapping.type === 'boolean';
  const type = mapping.type;
  if (!address || (bit ? address[1].toUpperCase() !== 'M' :
    address[1].toUpperCase() !== 'D' || !['uint16','int16','uint32','int32'].includes(type))) {
    throw new Error('SLMP writes require a decimal D word address or an M bit address matching the data type.');
  }
  const start = Number(address[2]);
  const count = type === 'uint32' || type === 'int32' ? 2 : 1;
  if (start + count > 0x1000000) throw new Error('SLMP device address range is too large.');
  return {bit,start,count};
}

export function slmpWriteRequest(device, mapping, value, sequence) {
  const {bit,start,count} = slmpRange(mapping);
  if (value < mapping.writeMin || value > mapping.writeMax) throw new Error('Value is outside the configured SLMP write limits.');
  const raw = s7WriteValue(value,mapping);
  const route = device.driverConfig.frame === '4E' ? 6 : 2;
  const header = route + 7;
  const bytes = Buffer.alloc(header + 12 + (bit ? 1 : count * 2));
  bytes[0] = route === 6 ? 0x54 : 0x50;
  if (route === 6) bytes.writeUInt16LE(sequence,2);
  bytes.set([0,0xff,0xff,3,0],route);
  bytes.writeUInt16LE(bytes.length - header,header - 2);
  bytes.writeUInt16LE(16,header);
  bytes.writeUInt16LE(0x1401,header + 2);
  bytes.writeUInt16LE(bit ? 1 : 0,header + 4);
  bytes.writeUIntLE(start,header + 6,3);
  bytes[header + 9] = bit ? 0x90 : 0xa8;
  bytes.writeUInt16LE(count,header + 10);
  if (bit) bytes[header + 12] = raw ? 0x10 : 0;
  else bytes.writeUIntLE(count === 1 ? raw & 0xffff : raw >>> 0,header + 12,count * 2);
  return {wire:bytes,raw,decode(reply) {
    if (reply.length < header) return {more:true};
    if (reply[0] !== (route === 6 ? 0xd4 : 0xd0) || reply[1] ||
        route === 6 && (reply.readUInt16LE(2) !== sequence || reply.readUInt16LE(4)) ||
        !reply.subarray(route,route + 5).equals(bytes.subarray(route,route + 5))) {
      throw new Error('SLMP acknowledgement does not match the request.');
    }
    const length = reply.readUInt16LE(header - 2);
    if (length < 2 || length > 11) throw new Error('Invalid SLMP acknowledgement length.');
    if (reply.length < header + length) return {more:true};
    const code = reply.readUInt16LE(header);
    if (code) throw Object.assign(new Error('PLC rejected the SLMP write with end code 0x'+code.toString(16).padStart(4,'0')+'.'),{slmpEndCode:code});
    if (length !== 2 || reply.length !== header + length) throw new Error('Unexpected SLMP acknowledgement data.');
    return {value:true};
  }};
}
