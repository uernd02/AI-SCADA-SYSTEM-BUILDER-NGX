// Pure IEEE 1815 (DNP3) Protocol Session & Discovery Client.
// Zero SCADA/UI/DB logic. Operates on any transport link exposing { send, readFrame, close }.

import {
  DNP3_CONTROL_STATUS,
  buildLinkFrame,
  encodeAnalogOutObject,
  encodeCrobObject,
  formatIinErrors,
  parseDnp3DeviceAttributes,
  parseDnp3Objects,
} from './dnp3Frame.mjs';

const MAX_TP_PAYLOAD = 249; // 250 link userData bytes minus 1-byte transport header
const MAX_TP_SEGMENTS_PER_FRAGMENT = 64;
const MAX_APP_FRAGMENTS = 64;

const LINK_CTRL_MASTER_UNCONFIRMED = 0xC4; // DIR=1, PRM=1, FC=4 (Unconfirmed User Data)
const LINK_CTRL_MASTER_ACK = 0x80;         // DIR=1, PRM=0, FC=0 (ACK)
const LINK_CTRL_MASTER_STATUS = 0x8B;      // DIR=1, PRM=0, FC=11 (Link Status)

const FC_CONFIRM = 0x00;
const FC_READ = 0x01;
const FC_SELECT = 0x03;
const FC_OPERATE = 0x04;
const FC_DIRECT_OPERATE = 0x05;
const FC_RESPONSE = 0x81;
const FC_UNSOLICITED_RESPONSE = 0x82;

const IIN2_ERROR_MASK = 0x0700; // NO_FUNC_CODE_SUPPORT | OBJECT_UNKNOWN | PARAMETER_ERROR

export class Dnp3RequestError extends Error {
  /**
   * @param {string} message
   * @param {'rejected' | 'unknown'} [outcome='rejected']
   * @param {{ iin?: number, statusCode?: number, cause?: unknown }} [meta]
   */
  constructor(message, outcome = 'rejected', meta = {}) {
    super(message, meta?.cause !== undefined ? { cause: meta.cause } : undefined);
    this.name = 'Dnp3RequestError';
    this.outcome = outcome;
    if (meta?.iin !== undefined) this.iin = meta.iin;
    if (meta?.statusCode !== undefined) this.statusCode = meta.statusCode;
  }
}

function validateLinkAddress(value, label) {
  if (!Number.isInteger(value) || value < 0 || value > 65519) {
    throw new RangeError(`${label} must be an integer from 0 to 65519.`);
  }
  return value;
}

export class Dnp3Client {
  /**
   * @param {{ send: (buf: Buffer) => Promise<void>, readFrame: (timeoutMs?: number, signal?: AbortSignal) => Promise<object>, close: () => Promise<void> }} link
   * @param {{ masterAddress?: number, outstationAddress?: number, controlMode?: 'direct' | 'sbo', timeoutMs?: number }} [options]
   */
  constructor(link, {
    masterAddress = 1,
    outstationAddress = 4,
    controlMode = 'direct',
    timeoutMs = 3000,
  } = {}) {
    if (!link || typeof link.send !== 'function' || typeof link.readFrame !== 'function' || typeof link.close !== 'function') {
      throw new TypeError('Dnp3Client requires a valid transport link.');
    }
    this._masterAddress = validateLinkAddress(masterAddress, 'DNP3 masterAddress');
    this._outstationAddress = validateLinkAddress(outstationAddress, 'DNP3 outstationAddress');
    if (this._masterAddress === this._outstationAddress) {
      throw new RangeError('DNP3 masterAddress and outstationAddress must differ.');
    }
    const mode = String(controlMode ?? 'direct').trim().toLowerCase();
    if (mode !== 'direct' && mode !== 'sbo') {
      throw new RangeError('DNP3 controlMode must be "direct" or "sbo".');
    }
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new RangeError('DNP3 timeoutMs must be a positive number.');
    }

    this._link = link;
    this._controlMode = mode;
    this._timeoutMs = timeoutMs;
    this._appSeq = 0;
    this._tpSeq = 0;
    this._queue = Promise.resolve();
    this._closed = false;
    this._closingPromise = null;
  }

  get masterAddress() { return this._masterAddress; }
  get outstationAddress() { return this._outstationAddress; }
  get controlMode() { return this._controlMode; }

  _runExclusive(task, signal) {
    if (this._closed) return Promise.reject(new Error('DNP3 client is closed.'));
    if (signal?.aborted) return Promise.reject(signal.reason ?? new Error('DNP3 operation aborted.'));

    const run = async () => {
      if (this._closed) throw new Error('DNP3 client is closed.');
      signal?.throwIfAborted();
      return await task();
    };

    const result = this._queue.then(run, run);
    this._queue = result.then(() => {}, () => {});
    return result;
  }

  async _sendTpduFrames(apdu) {
    const payload = Buffer.isBuffer(apdu) ? apdu : Buffer.from(apdu);
    if (payload.length === 0) {
      throw new Error('Cannot transmit an empty DNP3 APDU.');
    }
    let offset = 0;
    while (offset < payload.length) {
      const end = Math.min(payload.length, offset + MAX_TP_PAYLOAD);
      const chunk = payload.subarray(offset, end);
      const fir = offset === 0 ? 0x40 : 0x00;
      const fin = end >= payload.length ? 0x80 : 0x00;
      const tpByte = fir | fin | (this._tpSeq & 0x3F);
      this._tpSeq = (this._tpSeq + 1) & 0x3F;

      const tpdu = Buffer.allocUnsafe(1 + chunk.length);
      tpdu[0] = tpByte;
      chunk.copy(tpdu, 1);

      const frame = buildLinkFrame(
        LINK_CTRL_MASTER_UNCONFIRMED,
        this._outstationAddress,
        this._masterAddress,
        tpdu,
      );
      await this._link.send(frame);
      offset = end;
    }
  }

  async _sendApplicationConfirm(seq, unsolicited = false) {
    const ac = 0xC0 | (unsolicited ? 0x10 : 0x00) | (seq & 0x0F);
    const confirmApdu = Buffer.from([ac, FC_CONFIRM]);
    await this._sendTpduFrames(confirmApdu);
  }

  async _readRelevantLinkPayload(deadlineMs, signal) {
    while (true) {
      signal?.throwIfAborted();
      const remaining = deadlineMs - Date.now();
      if (remaining <= 0) {
        const err = new Error('DNP3 response timed out.');
        err.code = 'ETIMEDOUT';
        throw err;
      }

      const frame = await this._link.readFrame(remaining, signal);

      // Ignore master-originated frames (DIR=1, e.g., RS-485 local echo) and traffic for other stations.
      if ((frame.ctrl & 0x80) !== 0) continue;
      if (frame.dest !== this._masterAddress || frame.src !== this._outstationAddress) continue;

      const prmFc = frame.ctrl & 0x4F;
      if (prmFc === 0x43) {
        // Confirmed User Data from outstation: reply immediately with Link Layer ACK.
        await this._link.send(buildLinkFrame(LINK_CTRL_MASTER_ACK, frame.src, frame.dest));
        if (frame.payload.length > 0) return frame.payload;
        continue;
      }
      if (prmFc === 0x40) {
        // Reset of Remote Link from outstation: reply with Link ACK and keep waiting.
        await this._link.send(buildLinkFrame(LINK_CTRL_MASTER_ACK, frame.src, frame.dest));
        continue;
      }
      if (prmFc === 0x49) {
        // Request Link Status from outstation: reply with Link Status and keep waiting.
        await this._link.send(buildLinkFrame(LINK_CTRL_MASTER_STATUS, frame.src, frame.dest));
        continue;
      }
      if (frame.payload.length === 0) {
        // Link-layer control frame without transport user data (e.g., Link ACK).
        continue;
      }
      return frame.payload;
    }
  }

  async _readApduFragment(deadlineMs, signal) {
    const parts = [];
    let started = false;
    let expectedTpSeq = 0;

    for (let segCount = 0; segCount < MAX_TP_SEGMENTS_PER_FRAGMENT; segCount++) {
      const tpdu = await this._readRelevantLinkPayload(deadlineMs, signal);
      if (tpdu.length === 0) continue;

      const tpByte = tpdu[0];
      const fir = Boolean(tpByte & 0x40);
      const fin = Boolean(tpByte & 0x80);
      const seq = tpByte & 0x3F;

      if (!started) {
        if (!fir) continue; // Discard stray continuation segment before FIR
        started = true;
        expectedTpSeq = (seq + 1) & 0x3F;
        parts.push(tpdu.subarray(1));
        if (fin) return Buffer.concat(parts);
        continue;
      }

      if (fir) {
        // Outstation restarted transport stream with a fresh FIR segment
        parts.length = 0;
        expectedTpSeq = (seq + 1) & 0x3F;
        parts.push(tpdu.subarray(1));
        if (fin) return Buffer.concat(parts);
        continue;
      }

      if (seq !== expectedTpSeq) {
        throw new Error(`DNP3 transport sequence mismatch (got ${seq}, expected ${expectedTpSeq}).`);
      }

      expectedTpSeq = (seq + 1) & 0x3F;
      parts.push(tpdu.subarray(1));
      if (fin) return Buffer.concat(parts);
    }

    throw new Error('DNP3 transport fragment exceeded maximum segment limit.');
  }

  async _sendApduUnlocked(fc, objBytes = Buffer.alloc(0), signal) {
    const objBuf = objBytes ? (Buffer.isBuffer(objBytes) ? objBytes : Buffer.from(objBytes)) : Buffer.alloc(0);
    const isWriteExecute = fc === FC_OPERATE || fc === FC_DIRECT_OPERATE;
    const isControlFc = fc === FC_SELECT || isWriteExecute;

    signal?.throwIfAborted();
    if (this._closed) throw new Error('DNP3 client is closed.');

    const seq = this._appSeq;
    this._appSeq = (this._appSeq + 1) & 0x0F;
    const reqAc = 0xC0 | seq;
    const reqApdu = Buffer.allocUnsafe(2 + objBuf.length);
    reqApdu[0] = reqAc;
    reqApdu[1] = fc;
    objBuf.copy(reqApdu, 2);

    let transmitted = false;
    try {
      await this._sendTpduFrames(reqApdu);
      transmitted = true;
    } catch (err) {
      if (isWriteExecute) {
        throw new Dnp3RequestError(
          `DNP3 write transmit error: ${err?.message ?? String(err)}`,
          'unknown',
          { cause: err },
        );
      }
      throw err;
    }

    const payloadParts = [];
    let expectedAppSeq = seq;
    let lastIin = 0;
    let firstFragment = true;
    let receivedSolicitedFin = false;

    for (let fragCount = 0; fragCount < MAX_APP_FRAGMENTS; fragCount++) {
      const deadlineMs = Date.now() + this._timeoutMs;
      let frag;
      try {
        frag = await this._readApduFragment(deadlineMs, signal);
      } catch (err) {
        if (isWriteExecute && transmitted) {
          throw new Dnp3RequestError(
            `DNP3 write outcome unconfirmed: ${err?.message ?? String(err)}`,
            'unknown',
            { cause: err },
          );
        }
        throw err;
      }

      if (frag.length < 4) {
        throw new Dnp3RequestError(
          'Truncated DNP3 Application Response.',
          isWriteExecute ? 'unknown' : 'rejected',
        );
      }

      const respAc = frag[0];
      const respFc = frag[1];
      const iin = frag.readUInt16LE(2);
      const respSeq = respAc & 0x0F;

      // Handle interleaved Unsolicited Response (FC 0x82) gracefully without failing solicited request.
      if (respFc === FC_UNSOLICITED_RESPONSE || (respAc & 0x10) !== 0) {
        if (respAc & 0x20) {
          try {
            await this._sendApplicationConfirm(respSeq, true);
          } catch (err) {
            if (isWriteExecute) {
              throw new Dnp3RequestError(
                `DNP3 write outcome unconfirmed during unsolicited confirm: ${err?.message ?? String(err)}`,
                'unknown',
                { cause: err },
              );
            }
            throw err;
          }
        }
        continue;
      }

      if (respFc !== FC_RESPONSE) {
        throw new Dnp3RequestError(
          `Unexpected DNP3 response function code 0x${respFc.toString(16).toUpperCase().padStart(2, '0')}.`,
          isWriteExecute ? 'unknown' : 'rejected',
          { iin },
        );
      }

      if (respSeq !== expectedAppSeq) {
        throw new Dnp3RequestError(
          `Unexpected DNP3 response sequence ${respSeq} (expected ${expectedAppSeq}).`,
          isWriteExecute ? 'unknown' : 'rejected',
          { iin },
        );
      }

      if (firstFragment && (respAc & 0x80) === 0) {
        throw new Dnp3RequestError(
          'DNP3 response missing FIR bit on initial fragment.',
          isWriteExecute ? 'unknown' : 'rejected',
          { iin },
        );
      }

      // Send Application Layer Confirm when CON bit (0x20) is set.
      if (respAc & 0x20) {
        try {
          await this._sendApplicationConfirm(respSeq, false);
        } catch (err) {
          if (isWriteExecute) {
            throw new Dnp3RequestError(
              `DNP3 write response confirm failed: ${err?.message ?? String(err)}`,
              'unknown',
              { cause: err },
            );
          }
          throw err;
        }
      }

      lastIin = iin;

      if (iin & IIN2_ERROR_MASK) {
        throw new Dnp3RequestError(
          `DNP3 outstation rejected request: ${formatIinErrors(iin)}`,
          'rejected',
          { iin },
        );
      }

      payloadParts.push(frag.subarray(4));

      // FIN bit (0x40) marks final fragment of this application response.
      if (respAc & 0x40) {
        receivedSolicitedFin = true;
        break;
      }

      firstFragment = false;
      expectedAppSeq = (expectedAppSeq + 1) & 0x0F;

      if (fragCount + 1 >= MAX_APP_FRAGMENTS) {
        throw new Dnp3RequestError(
          'DNP3 multi-fragment application response exceeded maximum fragment count.',
          isWriteExecute ? 'unknown' : 'rejected',
          { iin },
        );
      }
    }

    if (!receivedSolicitedFin) {
      throw new Dnp3RequestError(
        'DNP3 outstation sent excessive unsolicited frames without answering the solicited request.',
        isWriteExecute ? 'unknown' : 'rejected',
        { iin: lastIin },
      );
    }

    const responsePayload = Buffer.concat(payloadParts);

    if (isControlFc) {
      let echoMatched = false;
      if (
        responsePayload.length === objBuf.length &&
        objBuf.length >= 1 &&
        responsePayload.subarray(0, responsePayload.length - 1).equals(objBuf.subarray(0, objBuf.length - 1))
      ) {
        echoMatched = true;
      } else if (
        // Some IEEE 1815 outstations echo single-object Qualifier 0x28 requests using Qualifier 0x17 (1B count + 1B index).
        objBuf.length >= 8 &&
        objBuf[2] === 0x28 &&
        responsePayload.length === objBuf.length - 2 &&
        responsePayload[0] === objBuf[0] &&
        responsePayload[1] === objBuf[1] &&
        responsePayload[2] === 0x17 &&
        responsePayload[3] === 1 &&
        objBuf.readUInt16LE(3) === 1 &&
        responsePayload[4] === objBuf.readUInt16LE(5) &&
        responsePayload.subarray(5, responsePayload.length - 1).equals(objBuf.subarray(7, objBuf.length - 1))
      ) {
        echoMatched = true;
      }
      if (!echoMatched) {
        throw new Dnp3RequestError(
          'DNP3 outstation did not confirm the requested control object.',
          isWriteExecute ? 'unknown' : 'rejected',
          { iin: lastIin },
        );
      }
      const status = responsePayload[responsePayload.length - 1];
      if (status !== 0) {
        const desc = DNP3_CONTROL_STATUS[status] ?? 'UNKNOWN';
        throw new Dnp3RequestError(
          `DNP3 outstation rejected command (status ${status}: ${desc}).`,
          'rejected',
          { iin: lastIin, statusCode: status },
        );
      }
    }

    return { fc: FC_RESPONSE, iin: lastIin, payload: responsePayload };
  }

  /**
   * Send a single serialized Application Layer request and await its complete response.
   * @param {number} fc DNP3 Application Function Code
   * @param {Uint8Array | Buffer} [objBytes]
   * @param {AbortSignal} [signal]
   * @returns {Promise<{ fc: number, iin: number, payload: Buffer }>}
   */
  sendApdu(fc, objBytes = Buffer.alloc(0), signal) {
    return this._runExclusive(() => this._sendApduUnlocked(fc, objBytes, signal), signal);
  }

  /**
   * Perform a Class 0 Static Data Integrity Poll (Group 60 Var 1 Qual 0x06).
   * @param {AbortSignal} [signal]
   * @returns {Promise<{ points: Record<string, object>, iin: number }>}
   */
  async integrityPoll(signal) {
    const resp = await this.sendApdu(FC_READ, Buffer.from([0x3C, 0x01, 0x06]), signal);
    const points = parseDnp3Objects(resp.payload);
    return { points, iin: resp.iin };
  }

  /**
   * Best-effort read of Group 0 Device Attributes (Group 0 Var 254 Qual 0x06).
   * Returns null if outstation does not support Group 0; never fails the session.
   * @param {AbortSignal} [signal]
   * @returns {Promise<{ vendor?: string, product?: string, serial?: string, firmware?: string, hardware?: string } | null>}
   */
  async readDeviceAttributes(signal) {
    try {
      const resp = await this.sendApdu(FC_READ, Buffer.from([0x00, 0xFE, 0x06]), signal);
      return parseDnp3DeviceAttributes(resp.payload);
    } catch (err) {
      if (signal?.aborted) throw err;
      return null;
    }
  }

  /**
   * Write a Binary Output point using CROB (Group 12 Var 1).
   * Supports Direct Operate (FC 0x05) and atomic Select-Before-Operate (FC 0x03 -> FC 0x04).
   * @param {number} index
   * @param {boolean} value
   * @param {{ controlVariation?: string | number, pulseOnMs?: number, pulseOffMs?: number }} [opts]
   * @param {AbortSignal} [signal]
   */
  writeBinary(index, value, opts = {}, signal) {
    const resolvedSignal = opts instanceof AbortSignal ? opts : signal;
    const resolvedOpts = opts instanceof AbortSignal ? {} : (opts ?? {});
    const obj = encodeCrobObject(index, value, resolvedOpts);

    return this._runExclusive(async () => {
      if (this._controlMode === 'sbo') {
        await this._sendApduUnlocked(FC_SELECT, obj, resolvedSignal);
        return await this._sendApduUnlocked(FC_OPERATE, obj, resolvedSignal);
      }
      return await this._sendApduUnlocked(FC_DIRECT_OPERATE, obj, resolvedSignal);
    }, resolvedSignal);
  }

  /**
   * Write an Analog Output point using Group 41 (Var 1..4).
   * Supports Direct Operate (FC 0x05) and atomic Select-Before-Operate (FC 0x03 -> FC 0x04).
   * @param {number} index
   * @param {number} value
   * @param {number | string} [variation=2]
   * @param {object | AbortSignal} [opts]
   * @param {AbortSignal} [signal]
   */
  writeAnalog(index, value, variation = 2, opts = {}, signal) {
    const resolvedSignal = opts instanceof AbortSignal ? opts : signal;
    const obj = encodeAnalogOutObject(index, value, variation);

    return this._runExclusive(async () => {
      if (this._controlMode === 'sbo') {
        await this._sendApduUnlocked(FC_SELECT, obj, resolvedSignal);
        return await this._sendApduUnlocked(FC_OPERATE, obj, resolvedSignal);
      }
      return await this._sendApduUnlocked(FC_DIRECT_OPERATE, obj, resolvedSignal);
    }, resolvedSignal);
  }

  /**
   * Idempotently close the client and its underlying transport link.
   * @returns {Promise<void>}
   */
  close() {
    if (this._closingPromise) return this._closingPromise;
    this._closed = true;
    this._closingPromise = Promise.resolve().then(() => this._link.close());
    return this._closingPromise;
  }
}
