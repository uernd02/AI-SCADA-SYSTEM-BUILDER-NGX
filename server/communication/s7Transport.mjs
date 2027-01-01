import net from 'node:net';
import {s7Types} from './s7Values.mjs';

const areas = {I: 0x81, Q: 0x82, M: 0x83, DB: 0x84};
const encoding = {int16:'Int16BE', uint16:'UInt16BE', int32:'Int32BE', uint32:'UInt32BE', float32:'FloatBE'};
const requestedPdu = 960;

function tpkt(payload) {
  const header = Buffer.from([3, 0, 0, 0]);
  header.writeUInt16BE(payload.length + 4, 2);
  return Buffer.concat([header, payload]);
}

function variable(mapping, writeBit = false) {
  const item = Buffer.from([0x12, 10, 0x10, writeBit ? 1 : 2, 0, 0, 0, 0, 0, 0, 0, 0]);
  item.writeUInt16BE(s7Types[mapping.type].bytes, 4);
  item.writeUInt16BE(mapping.dbNumber ?? 0, 6);
  item[8] = areas[mapping.s7Area ?? 'DB'];
  item.writeUIntBE(mapping.byteOffset * 8 + (writeBit ? mapping.bitOffset : 0), 9, 3);
  return item;
}

// One outstanding transaction per connection. Cancellation, timeout and malformed
// responses retire the socket so a late acknowledgement cannot satisfy a later job.
export async function openS7Transport(device, signal) {
  if (signal?.aborted) throw new Error('S7 connection cancelled.');
  const socket = net.createConnection({host: device.host, port: device.port});
  socket.setNoDelay(true);
  let pending, closed, reference = 0, pdu = requestedPdu;
  let buffered = Buffer.alloc(0);
  function close(error = new Error('S7 connection cancelled or disconnected.')) {
    if (closed) return;
    closed = error;
    signal?.removeEventListener('abort', abort);
    socket.destroy();
    pending?.reject(error);
  }
  const abort = () => close();
  function invalidReply(message) {
    const error = new Error(message);
    close(error);
    throw error;
  }
  signal?.addEventListener('abort', abort, {once:true});
  socket.on('error', close);
  socket.on('close', abort);
  socket.on('data', chunk => {
    buffered = Buffer.concat([buffered, chunk]);
    while (buffered.length >= 4) {
      const size = buffered.readUInt16BE(2);
      if (buffered[0] !== 3 || buffered[1] !== 0 || size < 7 || size > pdu + 7) {
        return close(new Error('Invalid S7 TPKT header or frame length.'));
      }
      if (buffered.length < size) return;
      const frame = buffered.subarray(4, size);
      buffered = buffered.subarray(size);
      if (frame.length === 3 && frame.equals(Buffer.from([2, 0xf0, 0]))) continue;
      if (!pending) return close(new Error('Unexpected S7 response.'));
      const {resolve} = pending;
      pending = undefined;
      resolve(frame);
    }
  });
  async function exchange(payload) {
    if (closed) throw closed;
    if (pending) throw new Error('S7 request already in progress.');
    const timer = setTimeout(() => close(new Error('S7 response timed out.')), device.timeoutMs);
    try {
      return await new Promise((resolve, reject) => {
        pending = {resolve, reject};
        socket.write(tpkt(payload));
      });
    } finally { clearTimeout(timer); }
  }
  async function job(parameters, data = Buffer.alloc(0)) {
    reference = reference % 65535 + 1;
    const header = Buffer.from([2, 0xf0, 0x80, 0x32, 1, 0, 0, 0, 0, 0, 0, 0, 0]);
    header.writeUInt16BE(reference, 7);
    header.writeUInt16BE(parameters.length, 9);
    header.writeUInt16BE(data.length, 11);
    const reply = await exchange(Buffer.concat([header, parameters, data]));
    if (reply.length < 15 || !reply.subarray(0, 7).equals(Buffer.from([2, 0xf0, 0x80, 0x32, 3, 0, 0])) ||
        reply.readUInt16BE(7) !== reference || reply.length !== 15 + reply.readUInt16BE(9) + reply.readUInt16BE(11)) {
      invalidReply('Invalid or mismatched S7 acknowledgement.');
    }
    if (reply.readUInt16BE(13)) throw new Error('S7 controller error 0x' + reply.readUInt16BE(13).toString(16));
    const end = 15 + reply.readUInt16BE(9);
    return {params: reply.subarray(15, end), data: reply.subarray(end)};
  }
  try {
    const confirm = await exchange(Buffer.from([17, 0xe0, 0, 0, 0, 1, 0, 0xc0, 1, 10, 0xc1, 2, 1, 0, 0xc2, 2, 1, device.rack * 32 + device.slot]));
    if (confirm.length < 7 || confirm[0] + 1 !== confirm.length || confirm[1] !== 0xd0 ||
        confirm.readUInt16BE(2) !== 1 || confirm[6] !== 0) throw new Error('Invalid COTP connection confirmation.');
    const setup = await job(Buffer.from([0xf0, 0, 0, 1, 0, 1, requestedPdu >> 8, requestedPdu & 255]));
    if (setup.data.length || setup.params.length !== 8 || setup.params.readUInt16BE(0) !== 0xf000 ||
        !setup.params.readUInt16BE(2) || !setup.params.readUInt16BE(4)) throw new Error('Invalid S7 setup response.');
    pdu = setup.params.readUInt16BE(6);
    if (pdu < 240 || pdu > requestedPdu) throw new Error('Invalid negotiated S7 PDU size.');
  } catch (error) {
    close(error);
    throw new Error('S7 connection failed: ' + error.message);
  }
  // Each request uses 12 bytes per item. Each scalar reply needs at most 8.
  const batchSize = Math.min(20, Math.floor((pdu - 12) / 12));
  async function read(mappings) {
    const values = new Map();
    for (let first = 0; first < mappings.length; first += batchSize) {
      const batch = mappings.slice(first, first + batchSize);
      const command = Buffer.from([4, batch.length]);
      const reply = await job(Buffer.concat([command, ...batch.map(mapping => variable(mapping))]));
      if (!reply.params.equals(command)) invalidReply('Invalid S7 ReadVar reply.');
      let offset = 0;
      for (const [index, mapping] of batch.entries()) {
        const bytes = s7Types[mapping.type].bytes;
        if (reply.data[offset] !== 0xff) throw new Error('S7 read rejected for ' + mapping.tag + '. Check the memory area, address and CPU access settings.');
        if (offset + 4 + bytes > reply.data.length || reply.data[offset + 1] !== 4 || reply.data.readUInt16BE(offset + 2) !== bytes * 8) {
          invalidReply('Invalid S7 read size for ' + mapping.tag);
        }
        offset += 4;
        const value = mapping.type === 'boolean' ? Boolean(reply.data[offset] & (1 << mapping.bitOffset)) : reply.data['read' + encoding[mapping.type]](offset);
        values.set(mapping.id, value);
        offset += bytes;
        if (bytes % 2 && (index < batch.length - 1 || offset < reply.data.length)) offset++;
      }
      if (offset !== reply.data.length) invalidReply('Unexpected trailing S7 read data.');
    }
    return values;
  }
  async function write(mapping, value) {
    if (mapping.s7Area === 'I' || mapping.access === 'read') throw new Error('S7 mapping is read-only.');
    const bit = mapping.type === 'boolean', bytes = s7Types[mapping.type].bytes;
    const data = Buffer.alloc(4 + bytes);
    data[1] = bit ? 3 : 4;
    data.writeUInt16BE(bit ? 1 : bytes * 8, 2);
    if (bit) data[4] = Number(value);
    else data['write' + encoding[mapping.type]](value, 4);
    const command = Buffer.from([5, 1]);
    const reply = await job(Buffer.concat([command, variable(mapping, bit)]), data);
    if (!reply.params.equals(command) || reply.data.length !== 1) invalidReply('Invalid S7 WriteVar reply.');
    if (reply.data[0] !== 0xff) throw new Error('S7 write acknowledgement failed.');
  }
  return {read, write, close: abort};
}
