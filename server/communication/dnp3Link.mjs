// Pure IEEE 1815 (DNP3) Transport Layer (TCP/IP and Serial RS-485).
// Zero APDU logic, zero SCADA/business logic.

import net from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { Dnp3LinkParser } from './dnp3Frame.mjs';
import { claimExclusivePort, portKey } from './serialBus.mjs';

const MAX_QUEUED_FRAMES = 256;

function createTimeoutError(message) {
  const err = new Error(message);
  err.code = 'ETIMEDOUT';
  return err;
}

class FrameChannel {
  constructor() {
    this._parser = new Dnp3LinkParser();
    this._frames = [];
    this._waiter = null;
    this._closedError = null;
  }

  pushData(chunk) {
    if (this._closedError) return;
    const frames = this._parser.push(chunk);
    for (const frame of frames) {
      if (this._waiter) {
        const waiter = this._waiter;
        this._waiter = null;
        waiter.cleanup();
        waiter.resolve(frame);
      } else {
        if (this._frames.length >= MAX_QUEUED_FRAMES) {
          this._frames.shift();
        }
        this._frames.push(frame);
      }
    }
  }

  fail(error) {
    if (this._closedError) return;
    this._closedError = error instanceof Error ? error : new Error(String(error));
    if (this._waiter) {
      const waiter = this._waiter;
      this._waiter = null;
      waiter.cleanup();
      waiter.reject(this._closedError);
    }
  }

  readFrame(timeoutMs, signal) {
    if (signal?.aborted) {
      return Promise.reject(signal.reason ?? new Error('DNP3 read aborted.'));
    }
    if (this._frames.length > 0) {
      return Promise.resolve(this._frames.shift());
    }
    if (this._closedError) {
      return Promise.reject(this._closedError);
    }
    if (this._waiter) {
      return Promise.reject(new Error('Concurrent DNP3 readFrame call is not permitted.'));
    }

    const effectiveTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 3000;

    return new Promise((resolve, reject) => {
      const onAbort = () => {
        if (this._waiter?.reject === reject) this._waiter = null;
        cleanup();
        reject(signal.reason ?? new Error('DNP3 read aborted.'));
      };

      const timer = setTimeout(() => {
        if (this._waiter?.reject === reject) this._waiter = null;
        cleanup();
        reject(createTimeoutError('DNP3 response timed out.'));
      }, effectiveTimeout);

      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };

      signal?.addEventListener('abort', onAbort, { once: true });
      this._waiter = { resolve, reject, cleanup };
    });
  }
}

function validateTcpOptions({ host, port = 20000, timeoutMs = 3000 } = {}) {
  const cleanHost = String(host ?? '').trim();
  if (!cleanHost) throw new Error('DNP3 TCP host is required.');
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('DNP3 TCP port must be an integer from 1 to 65535.');
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error('DNP3 TCP timeoutMs must be a positive number.');
  }
  return { host: cleanHost, port, timeoutMs };
}

function validateSerialOptions({
  serialPath,
  baudRate = 9600,
  parity = 'none',
  dataBits = 8,
  stopBits = 1,
  timeoutMs = 3000,
  turnaroundMs = 0,
} = {}) {
  const cleanPath = String(serialPath ?? '').trim();
  if (!cleanPath) throw new Error('DNP3 serial port path is required.');
  if (!Number.isInteger(baudRate) || baudRate < 300 || baudRate > 921600) {
    throw new Error('DNP3 serial baudRate must be an integer from 300 to 921600.');
  }
  if (!['none', 'even', 'odd'].includes(parity)) {
    throw new Error('DNP3 serial parity must be none, even, or odd.');
  }
  if (dataBits !== 7 && dataBits !== 8) {
    throw new Error('DNP3 serial dataBits must be 7 or 8.');
  }
  if (stopBits !== 1 && stopBits !== 2) {
    throw new Error('DNP3 serial stopBits must be 1 or 2.');
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error('DNP3 serial timeoutMs must be a positive number.');
  }
  if (!Number.isFinite(turnaroundMs) || turnaroundMs < 0) {
    throw new Error('DNP3 serial turnaroundMs must be a non-negative number.');
  }
  return { serialPath: cleanPath, baudRate, parity, dataBits, stopBits, timeoutMs, turnaroundMs };
}

/**
 * Open a DNP3 over TCP/IP transport link.
 * @param {{ host: string, port?: number, timeoutMs?: number }} options
 * @param {AbortSignal} [signal]
 * @param {{ createConnection?: Function }} [dependencies]
 * @returns {Promise<{ transport: 'tcp', send: (buf: Buffer) => Promise<void>, readFrame: (timeoutMs?: number, signal?: AbortSignal) => Promise<object>, close: () => Promise<void> }>}
 */
export async function openDnp3TcpLink(options, signal, dependencies = {}) {
  const { host, port, timeoutMs } = validateTcpOptions(options);
  signal?.throwIfAborted();

  const createConnection = dependencies.createConnection ?? net.createConnection;
  const socket = await new Promise((resolve, reject) => {
    let settled = false;
    const sock = createConnection({ host, port });

    const cleanupConnect = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      sock.removeListener('connect', onConnect);
      sock.removeListener('error', onError);
    };

    const failConnect = (err) => {
      if (settled) return;
      settled = true;
      cleanupConnect();
      try { sock.destroy(); } catch { /* ignore */ }
      reject(err);
    };

    const onConnect = () => {
      if (settled) return;
      settled = true;
      cleanupConnect();
      try { sock.setNoDelay?.(true); } catch { /* ignore */ }
      resolve(sock);
    };

    const onError = (err) => failConnect(err);
    const onAbort = () => failConnect(signal.reason ?? new Error('DNP3 TCP connection cancelled.'));
    const timer = setTimeout(() => failConnect(createTimeoutError(`DNP3 TCP connect to ${host}:${port} timed out.`)), timeoutMs);

    sock.once('connect', onConnect);
    sock.once('error', onError);
    signal?.addEventListener('abort', onAbort, { once: true });
  });

  const channel = new FrameChannel();
  let closed = false;
  let closingPromise = null;

  const onData = (chunk) => channel.pushData(chunk);
  const onError = (err) => {
    closed = true;
    channel.fail(err);
  };
  const onEnd = () => {
    closed = true;
    channel.fail(new Error('DNP3 TCP connection closed by peer.'));
  };
  const onClose = () => {
    closed = true;
    channel.fail(new Error('DNP3 TCP socket closed.'));
  };

  socket.on('data', onData);
  socket.on('error', onError);
  socket.on('end', onEnd);
  socket.on('close', onClose);

  const send = (buffer) => {
    if (closed || socket.destroyed) {
      return Promise.reject(new Error('DNP3 TCP link is closed.'));
    }
    return new Promise((resolve, reject) => {
      try {
        socket.write(buffer, (err) => {
          if (err) reject(err);
          else resolve();
        });
      } catch (err) {
        reject(err);
      }
    });
  };

  const readFrame = (readTimeoutMs = timeoutMs, reqSignal) => {
    return channel.readFrame(readTimeoutMs, reqSignal);
  };

  const close = () => {
    if (closingPromise) return closingPromise;
    closed = true;
    channel.fail(new Error('DNP3 TCP link closed.'));
    closingPromise = new Promise((resolve) => {
      const finalize = () => {
        socket.removeListener('data', onData);
        socket.removeListener('error', onError);
        socket.removeListener('end', onEnd);
        socket.removeListener('close', onClose);
        resolve();
      };
      if (socket.destroyed) {
        finalize();
        return;
      }
      socket.once('close', finalize);
      try {
        socket.destroy();
      } catch {
        finalize();
      }
    });
    return closingPromise;
  };

  return { transport: 'tcp', send, readFrame, close };
}

// ---------------------------------------------------------------------------
// Serial RS-485 Transport (mirrors bacnetMstpLink.mjs race-free open/close)
// ---------------------------------------------------------------------------

function closeSerialHandle(serial, release) {
  return new Promise((resolve, reject) => {
    if (!serial.isOpen) {
      release();
      resolve();
      return;
    }
    // Keep the exclusive port claim until OS close is confirmed.
    const timer = setTimeout(
      () => reject(new Error('DNP3 serial close timed out. Port ownership is still reserved.')),
      3000,
    );
    const closed = () => {
      clearTimeout(timer);
      serial.removeListener('close', closed);
      release();
      resolve();
    };
    serial.once('close', closed);
    try {
      serial.close((error) => {
        if (!error) closed();
        else {
          clearTimeout(timer);
          serial.removeListener('close', closed);
          reject(error);
        }
      });
    } catch (error) {
      clearTimeout(timer);
      serial.removeListener('close', closed);
      reject(error);
    }
  });
}

function createSerialLinkWrapper(stream, settings, release, isNativeSerial) {
  const channel = new FrameChannel();
  let closed = false;
  let closingPromise = null;
  let lastRxAt = 0;
  let lastTxAt = 0;
  const closeAbort = new AbortController();

  const onData = (chunk) => {
    lastRxAt = Date.now();
    channel.pushData(chunk);
  };
  const onError = (err) => {
    closed = true;
    channel.fail(err);
    void close().catch(() => {});
  };
  const onClose = (err) => {
    closed = true;
    const detail = err?.message ? `: ${err.message}` : '';
    channel.fail(new Error('DNP3 serial port disconnected' + detail));
    if (!closingPromise) {
      release();
    }
  };

  stream.on('data', onData);
  stream.on('error', onError);
  stream.on('close', onClose);

  const send = async (buffer) => {
    if (closed) throw new Error('DNP3 serial link is closed.');
    if (settings.turnaroundMs > 0) {
      const lastActivity = Math.max(lastRxAt, lastTxAt);
      if (lastActivity > 0) {
        const waitMs = settings.turnaroundMs - (Date.now() - lastActivity);
        if (waitMs > 0) {
          await sleep(waitMs, undefined, { signal: closeAbort.signal });
        }
      }
    }
    if (closed) throw new Error('DNP3 serial link is closed.');
    await new Promise((resolve, reject) => {
      try {
        stream.write(buffer, (writeErr) => {
          if (writeErr) {
            reject(writeErr);
            return;
          }
          if (typeof stream.drain === 'function') {
            stream.drain((drainErr) => {
              if (drainErr) reject(drainErr);
              else resolve();
            });
          } else {
            resolve();
          }
        });
      } catch (err) {
        reject(err);
      }
    });
    lastTxAt = Date.now();
  };

  const readFrame = (readTimeoutMs = settings.timeoutMs, reqSignal) => {
    return channel.readFrame(readTimeoutMs, reqSignal);
  };

  const close = () => {
    if (closingPromise) return closingPromise;
    closed = true;
    closeAbort.abort(new Error('DNP3 serial link closed.'));
    channel.fail(new Error('DNP3 serial link closed.'));
    const offFn = stream.off ?? stream.removeListener;
    if (typeof offFn === 'function') {
      offFn.call(stream, 'data', onData);
      offFn.call(stream, 'error', onError);
      offFn.call(stream, 'close', onClose);
    }

    if (isNativeSerial) {
      closingPromise = closeSerialHandle(stream, release);
    } else {
      closingPromise = new Promise((resolve) => {
        const done = () => {
          release();
          resolve();
        };
        try {
          if (typeof stream.close === 'function') {
            let called = false;
            const onceDone = () => { if (!called) { called = true; done(); } };
            const maybePromise = stream.close(onceDone);
            if (maybePromise && typeof maybePromise.then === 'function') {
              maybePromise.then(onceDone, onceDone);
            } else if (stream.close.length === 0) {
              onceDone();
            }
          } else if (typeof stream.destroy === 'function') {
            stream.destroy();
            done();
          } else {
            done();
          }
        } catch {
          done();
        }
      });
    }
    return closingPromise;
  };

  return { transport: 'serial', send, readFrame, close };
}

function activateSerialPort(settings, serial, release, signal) {
  return new Promise((resolve, reject) => {
    let abandoned = false;
    const openTimeoutMs = Math.max(settings.timeoutMs, 5000);

    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      serial.removeListener('error', stopWaiting);
    };

    const stopWaiting = (reason) => {
      if (abandoned) return;
      abandoned = true;
      cleanup();
      reject(reason);
    };

    const abort = () => stopWaiting(signal?.reason ?? new Error('DNP3 serial open cancelled.'));
    const timer = setTimeout(
      () => stopWaiting(createTimeoutError('DNP3 serial open timed out. Inspect the adapter before retrying.')),
      openTimeoutMs,
    );

    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) {
      release();
      abort();
      return;
    }

    serial.on('error', stopWaiting);

    const opened = (error) => {
      cleanup();
      if (abandoned || error) {
        // A native open may complete after cancellation. Never hand out a live link;
        // keep the exclusive port claim until the OS handle is confirmed closed.
        if (error && !abandoned) reject(error);
        if (serial.isOpen) {
          void closeSerialHandle(serial, release).catch(() => {});
        } else {
          release();
        }
        return;
      }

      serial.removeListener('error', stopWaiting);
      try {
        if (typeof serial.flush === 'function') {
          serial.flush(() => {});
        }
      } catch { /* ignore flush errors on adapters without flush */ }

      resolve(createSerialLinkWrapper(serial, settings, release, true));
    };

    try {
      serial.open(opened);
    } catch (error) {
      opened(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

/**
 * Open a DNP3 over Serial (RS-485 / RS-232) transport link with exclusive port locking.
 * @param {{ serialPath: string, baudRate?: number, parity?: string, dataBits?: number, stopBits?: number, timeoutMs?: number, turnaroundMs?: number }} options
 * @param {AbortSignal} [signal]
 * @param {{ SerialPort?: Function, openStream?: Function }} [dependencies]
 * @returns {Promise<{ transport: 'serial', send: (buf: Buffer) => Promise<void>, readFrame: (timeoutMs?: number, signal?: AbortSignal) => Promise<object>, close: () => Promise<void> }>}
 */
export async function openDnp3SerialLink(options, signal, dependencies = {}) {
  const settings = validateSerialOptions(options);
  signal?.throwIfAborted();

  const path = portKey(settings.serialPath);

  if (typeof dependencies.openStream === 'function') {
    const release = claimExclusivePort(path, signal);
    let stream;
    try {
      stream = await dependencies.openStream({ ...settings, path }, signal);
      if (signal?.aborted) {
        throw signal.reason ?? new Error('DNP3 serial open cancelled.');
      }
      return createSerialLinkWrapper(stream, settings, release, false);
    } catch (error) {
      if (stream) {
        try {
          if (typeof stream.destroy === 'function') stream.destroy();
          else if (typeof stream.close === 'function') stream.close();
        } catch { /* ignore */ }
      }
      release();
      throw error;
    }
  }

  const SerialPortCtor = dependencies.SerialPort ?? (await import('serialport')).SerialPort;
  signal?.throwIfAborted();

  const serial = new SerialPortCtor({
    path,
    baudRate: settings.baudRate,
    dataBits: settings.dataBits,
    parity: settings.parity,
    stopBits: settings.stopBits,
    autoOpen: false,
    lock: true,
    rtscts: false,
    xon: false,
    xoff: false,
  });

  const release = claimExclusivePort(path, signal);
  return activateSerialPort(settings, serial, release, signal);
}
