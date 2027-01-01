import net from 'node:net';

export const EIP_HEADER_SIZE = 24;
export const EIP_MAX_FRAME_SIZE = 65536;

export const EIP_CMD = Object.freeze({
  LIST_IDENTITY: 0x0063,
  REGISTER_SESSION: 0x0065,
  UNREGISTER_SESSION: 0x0066,
  SEND_RR_DATA: 0x006F,
  SEND_UNIT_DATA: 0x0070,
});

export const CPF_ITEM = Object.freeze({
  NULL_ADDR: 0x0000,
  LIST_IDENTITY_RESP: 0x000C,
  CONNECTED_ADDR: 0x00A1,
  CONNECTED_DATA: 0x00B1,
  UNCONNECTED_DATA: 0x00B2,
});

const ENCAP_STATUS_TEXT = Object.freeze({
  0x0000: 'Success',
  0x0001: 'Invalid or unsupported encapsulation command',
  0x0002: 'Insufficient memory resources',
  0x0003: 'Poorly formed or incorrect data in encapsulation message',
  0x0064: 'Invalid session handle',
  0x0065: 'Invalid message length',
  0x0069: 'Unsupported encapsulation protocol revision',
});

export function describeEncapStatus(status) {
  const hex = '0x' + (status >>> 0).toString(16).padStart(4, '0');
  const text = ENCAP_STATUS_TEXT[status];
  return text ? `${text} (${hex})` : `Encapsulation error ${hex}`;
}

export function buildEncapPacket(command, sessionHandle = 0, data = Buffer.alloc(0), senderContext) {
  const payload = Buffer.isBuffer(data) ? data : Buffer.from(data ?? []);
  if (payload.length > EIP_MAX_FRAME_SIZE - EIP_HEADER_SIZE) {
    throw new Error(`EtherNet/IP encapsulation payload exceeds ${EIP_MAX_FRAME_SIZE - EIP_HEADER_SIZE} bytes.`);
  }
  const header = Buffer.alloc(EIP_HEADER_SIZE);
  header.writeUInt16LE(command & 0xFFFF, 0);
  header.writeUInt16LE(payload.length, 2);
  header.writeUInt32LE(sessionHandle >>> 0, 4);
  header.writeUInt32LE(0, 8);
  if (senderContext) {
    const ctx = Buffer.isBuffer(senderContext) ? senderContext : Buffer.from(senderContext);
    ctx.copy(header, 12, 0, Math.min(8, ctx.length));
  }
  header.writeUInt32LE(0, 20);
  return payload.length ? Buffer.concat([header, payload]) : header;
}

export function parseEncapHeader(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < EIP_HEADER_SIZE) {
    throw new Error('Truncated EtherNet/IP encapsulation header.');
  }
  return {
    command: buf.readUInt16LE(0),
    length: buf.readUInt16LE(2),
    sessionHandle: buf.readUInt32LE(4),
    status: buf.readUInt32LE(8),
    senderContext: Buffer.from(buf.subarray(12, 20)),
    options: buf.readUInt32LE(20),
  };
}

export function buildCpfPacket(items) {
  if (!Array.isArray(items) || items.length > 0xFFFF) {
    throw new Error('CPF item list must be an array.');
  }
  const parts = [Buffer.alloc(2)];
  parts[0].writeUInt16LE(items.length, 0);
  for (const item of items) {
    const payload = Buffer.isBuffer(item.data) ? item.data : Buffer.from(item.data ?? []);
    if (payload.length > 0xFFFF) {
      throw new Error('CPF item payload exceeds 65535 bytes.');
    }
    const hdr = Buffer.alloc(4);
    hdr.writeUInt16LE(item.typeId & 0xFFFF, 0);
    hdr.writeUInt16LE(payload.length, 2);
    parts.push(hdr);
    if (payload.length) parts.push(payload);
  }
  return Buffer.concat(parts);
}

export function parseCpfPacket(buf, offset = 0) {
  if (!Buffer.isBuffer(buf) || offset + 2 > buf.length) {
    throw new Error('Truncated EtherNet/IP CPF packet.');
  }
  const itemCount = buf.readUInt16LE(offset);
  let pos = offset + 2;
  const items = [];
  for (let i = 0; i < itemCount; i++) {
    if (pos + 4 > buf.length) {
      throw new Error('Truncated EtherNet/IP CPF item header.');
    }
    const typeId = buf.readUInt16LE(pos);
    const length = buf.readUInt16LE(pos + 2);
    pos += 4;
    if (pos + length > buf.length) {
      throw new Error('Truncated EtherNet/IP CPF item payload.');
    }
    items.push({ typeId, data: buf.subarray(pos, pos + length) });
    pos += length;
  }
  return items;
}

export function parseListIdentityItem(data) {
  if (!Buffer.isBuffer(data) || data.length < 33) {
    throw new Error('Truncated EtherNet/IP ListIdentity response item.');
  }
  const encapProtocolVersion = data.readUInt16LE(0);
  // Bytes 2..17: sockaddr_in (family 2B BE, port 2B BE, ip 4B, zero 8B)
  const vendorId = data.readUInt16LE(18);
  const deviceType = data.readUInt16LE(20);
  const productCode = data.readUInt16LE(22);
  const revisionMajor = data.readUInt8(24);
  const revisionMinor = data.readUInt8(25);
  const status = data.readUInt16LE(26);
  const serialNumber = data.readUInt32LE(28);
  const nameLen = data.readUInt8(32);
  if (33 + nameLen > data.length) {
    throw new Error('Truncated EtherNet/IP ListIdentity product name.');
  }
  const productName = data.subarray(33, 33 + nameLen).toString('utf8').replace(/\0+$/g, '').trim();
  const state = 33 + nameLen < data.length ? data.readUInt8(33 + nameLen) : 0;
  return {
    encapProtocolVersion,
    vendorId,
    deviceType,
    productCode,
    revisionMajor,
    revisionMinor,
    status,
    serialNumber,
    productName,
    state,
  };
}

function makeWireError(message, { transmitted = false, uncertain = false, rejected = false, encapStatus } = {}) {
  const err = new Error(message);
  err.transmitted = transmitted;
  err.uncertain = uncertain;
  err.rejected = rejected;
  if (encapStatus !== undefined) err.encapStatus = encapStatus;
  return err;
}

function waitForConnect(socket, timeoutMs, signal) {
  if (socket.connecting === false || (socket.connecting === undefined && socket.writable !== false)) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      socket.removeListener('connect', onConnect);
      socket.removeListener('error', onError);
      socket.removeListener('close', onClose);
      signal?.removeEventListener('abort', onAbort);
    };
    const done = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err) {
        try { socket.destroy(); } catch {}
        reject(err);
      } else {
        resolve();
      }
    };
    const onConnect = () => done();
    const onError = (err) => done(new Error(`EtherNet/IP TCP connection failed: ${err.message}`));
    const onClose = () => done(new Error('EtherNet/IP TCP socket closed before connecting.'));
    const onAbort = () => done(new Error('EtherNet/IP connection cancelled.'));
    const timer = setTimeout(() => done(new Error(`EtherNet/IP TCP connection timed out after ${timeoutMs} ms.`)), timeoutMs);
    timer.unref?.();

    socket.once('connect', onConnect);
    socket.once('error', onError);
    socket.once('close', onClose);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

export async function openEipTransport({ host, port = 44818, timeoutMs = 3000 } = {}, signal, dependencies = {}) {
  if (typeof host !== 'string' || !host.trim()) {
    throw new Error('EtherNet/IP host is required.');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('EtherNet/IP port must be an integer from 1 to 65535.');
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error('EtherNet/IP timeoutMs must be a positive number.');
  }
  signal?.throwIfAborted();

  const connectSocket = dependencies.connectSocket ?? net.createConnection;
  const socket = await connectSocket({ host: host.trim(), port });
  socket.setNoDelay?.(true);

  await waitForConnect(socket, timeoutMs, signal);
  if (signal?.aborted) {
    try { socket.destroy(); } catch {}
    signal.throwIfAborted();
  }

  let sessionHandle = 0;
  let contextCounter = 0n;
  let closed = false;
  let closeError = null;
  let buffered = Buffer.alloc(0);
  let pending = null;
  let queue = Promise.resolve();

  function failTransport(err) {
    if (closed) return;
    closed = true;
    closeError = err;
    sessionHandle = 0;
    signal?.removeEventListener('abort', onLifetimeAbort);
    socket.removeListener('data', onData);
    socket.removeListener('error', onSocketError);
    socket.removeListener('close', onSocketClose);
    try { socket.destroy(); } catch {}
    if (pending) {
      const current = pending;
      pending = null;
      current.reject(makeWireError(err.message, {
        transmitted: current.transmitted,
        uncertain: current.transmitted,
      }));
    }
  }

  function onLifetimeAbort() {
    failTransport(new Error('EtherNet/IP transport closed or aborted.'));
  }

  function onSocketError(err) {
    failTransport(new Error(`EtherNet/IP socket error: ${err.message}`));
  }

  function onSocketClose() {
    failTransport(new Error('EtherNet/IP TCP connection closed by remote host.'));
  }

  function onData(chunk) {
    if (closed) return;
    buffered = buffered.length ? Buffer.concat([buffered, chunk]) : Buffer.from(chunk);
    while (buffered.length >= EIP_HEADER_SIZE) {
      const payloadLength = buffered.readUInt16LE(2);
      const frameSize = EIP_HEADER_SIZE + payloadLength;
      if (frameSize > EIP_MAX_FRAME_SIZE) {
        failTransport(new Error(`EtherNet/IP encapsulation frame size ${frameSize} exceeds ${EIP_MAX_FRAME_SIZE} bytes.`));
        return;
      }
      if (buffered.length < frameSize) return;
      const frame = Buffer.from(buffered.subarray(0, frameSize));
      buffered = buffered.subarray(frameSize);
      if (!pending) {
        failTransport(new Error('Unexpected unsolicited EtherNet/IP frame received.'));
        return;
      }
      const current = pending;
      pending = null;
      current.resolve(frame);
    }
  }

  signal?.addEventListener('abort', onLifetimeAbort, { once: true });
  socket.on('data', onData);
  socket.on('error', onSocketError);
  socket.on('close', onSocketClose);

  function nextSenderContext() {
    contextCounter = (contextCounter + 1n) & 0xFFFFFFFFFFFFFFFFn;
    const ctx = Buffer.alloc(8);
    ctx.writeBigUInt64LE(contextCounter, 0);
    return ctx;
  }

  function enqueue(task) {
    const run = queue.catch(() => {}).then(task);
    queue = run.catch(() => {});
    return run;
  }

  function sendCommand(command, payload = Buffer.alloc(0), reqSignal, overrideSessionHandle) {
    return enqueue(async () => {
      if (closed) {
        throw makeWireError(closeError?.message ?? 'EtherNet/IP transport is closed.', { transmitted: false });
      }
      if (signal?.aborted) {
        throw makeWireError('EtherNet/IP transport aborted.', { transmitted: false });
      }
      if (reqSignal?.aborted) {
        throw makeWireError('EtherNet/IP request cancelled before transmission.', { transmitted: false });
      }

      const handle = overrideSessionHandle !== undefined ? overrideSessionHandle : sessionHandle;
      const ctx = nextSenderContext();
      const packet = buildEncapPacket(command, handle, payload, ctx);

      const frame = await new Promise((resolve, reject) => {
        let settled = false;
        const finish = (err, value) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reqSignal?.removeEventListener('abort', onReqAbort);
          if (pending === entry) pending = null;
          if (err) reject(err);
          else resolve(value);
        };

        const entry = {
          transmitted: false,
          resolve: (f) => finish(null, f),
          reject: (e) => finish(e),
        };
        pending = entry;

        const onReqAbort = () => {
          const err = makeWireError('EtherNet/IP request aborted while awaiting response.', {
            transmitted: entry.transmitted,
            uncertain: entry.transmitted,
          });
          // Retire socket if aborted mid-flight so a late reply cannot satisfy a later transaction.
          if (entry.transmitted) failTransport(err);
          finish(err);
        };

        const timer = setTimeout(() => {
          const err = makeWireError(`EtherNet/IP command 0x${command.toString(16)} timed out after ${timeoutMs} ms.`, {
            transmitted: entry.transmitted,
            uncertain: entry.transmitted,
          });
          failTransport(err);
          finish(err);
        }, timeoutMs);
        timer.unref?.();

        reqSignal?.addEventListener('abort', onReqAbort, { once: true });

        try {
          entry.transmitted = true;
          socket.write(packet, (writeErr) => {
            if (writeErr && !settled) {
              const err = makeWireError(`EtherNet/IP socket write failed: ${writeErr.message}`, {
                transmitted: true,
                uncertain: true,
              });
              failTransport(err);
              finish(err);
            }
          });
        } catch (writeErr) {
          const err = makeWireError(`EtherNet/IP socket write failed: ${writeErr.message}`, {
            transmitted: entry.transmitted,
            uncertain: entry.transmitted,
          });
          failTransport(err);
          finish(err);
        }
      });

      const header = parseEncapHeader(frame);
      if (header.command !== command) {
        const mismatchErr = makeWireError(
          `EtherNet/IP command mismatch: expected 0x${command.toString(16)}, received 0x${header.command.toString(16)}.`,
          { transmitted: true, uncertain: true },
        );
        failTransport(mismatchErr);
        throw mismatchErr;
      }
      if (header.status !== 0) {
        throw makeWireError(describeEncapStatus(header.status), {
          transmitted: true,
          uncertain: false,
          rejected: true,
          encapStatus: header.status,
        });
      }
      return { header, data: frame.subarray(EIP_HEADER_SIZE) };
    });
  }

  async function listIdentity(reqSignal) {
    const { data } = await sendCommand(EIP_CMD.LIST_IDENTITY, Buffer.alloc(0), reqSignal, 0);
    if (!data.length) return null;
    const items = parseCpfPacket(data, 0);
    const idItem = items.find((item) => item.typeId === CPF_ITEM.LIST_IDENTITY_RESP);
    return idItem ? parseListIdentityItem(idItem.data) : null;
  }

  async function registerSession(reqSignal) {
    const regPayload = Buffer.from([0x01, 0x00, 0x00, 0x00]); // Protocol version 1, options 0
    const { header } = await sendCommand(EIP_CMD.REGISTER_SESSION, regPayload, reqSignal, 0);
    if (!header.sessionHandle) {
      throw makeWireError('EtherNet/IP target returned zero session handle on RegisterSession.', {
        transmitted: true,
        rejected: true,
      });
    }
    sessionHandle = header.sessionHandle;
    return sessionHandle;
  }

  function unregisterSession() {
    if (closed || !sessionHandle) return;
    const handle = sessionHandle;
    sessionHandle = 0;
    try {
      if (!socket.destroyed && socket.writable) {
        socket.write(buildEncapPacket(EIP_CMD.UNREGISTER_SESSION, handle));
      }
    } catch {
      // Best-effort per ODVA spec (UnregisterSession has no reply).
    }
  }

  async function sendRRData(cipMessage, reqSignal) {
    if (!sessionHandle) {
      throw makeWireError('EtherNet/IP session is not registered.', { transmitted: false });
    }
    const cipBuf = Buffer.isBuffer(cipMessage) ? cipMessage : Buffer.from(cipMessage);
    const rrHeader = Buffer.alloc(6);
    rrHeader.writeUInt32LE(0, 0); // Interface Handle = 0 (CIP)
    rrHeader.writeUInt16LE(0, 4); // Encapsulation timeout = 0 (transport/CIP manages timeout)
    const cpf = buildCpfPacket([
      { typeId: CPF_ITEM.NULL_ADDR, data: Buffer.alloc(0) },
      { typeId: CPF_ITEM.UNCONNECTED_DATA, data: cipBuf },
    ]);
    const { data } = await sendCommand(EIP_CMD.SEND_RR_DATA, Buffer.concat([rrHeader, cpf]), reqSignal);
    if (data.length < 6) {
      throw makeWireError('Truncated EtherNet/IP SendRRData reply.', { transmitted: true, uncertain: true });
    }
    let items;
    try {
      items = parseCpfPacket(data, 6);
    } catch (err) {
      throw makeWireError(`Malformed EtherNet/IP SendRRData CPF reply: ${err.message}`, {
        transmitted: true,
        uncertain: true,
      });
    }
    const dataItem = items.find((item) => item.typeId === CPF_ITEM.UNCONNECTED_DATA);
    if (!dataItem) {
      throw makeWireError('EtherNet/IP SendRRData reply missing Unconnected Data item (0x00B2).', {
        transmitted: true,
        uncertain: true,
      });
    }
    return dataItem.data;
  }

  function close() {
    if (closed) return Promise.resolve();
    unregisterSession();
    failTransport(new Error('EtherNet/IP transport closed.'));
    return Promise.resolve();
  }

  return {
    sendCommand,
    listIdentity,
    registerSession,
    unregisterSession,
    sendRRData,
    close,
    get sessionHandle() {
      return sessionHandle;
    },
  };
}
