// End-to-End Wire-Level Verification for DNP3 over IP (dnp3-tcp) & DNP3 Serial (dnp3-serial)
// Tests real IEEE 1815 wire framing, Class 0 auto-discovery (zero CSV), live polling,
// confirmed Direct & SBO writes + readback, RS-485 echo filtering, Link ACK, multi-fragment APDU,
// exclusive serial port locking, and full MERGE Communication HTTP API integration.

import assert from 'node:assert/strict';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { initMergeCatalogDb } from '../server/merge-sqlite-catalog.mjs';
import { createMergeCommunicationHandler } from '../server/merge-comm-api.mjs';
import { buildLinkFrame, Dnp3LinkParser, dnp3Crc } from '../server/communication/dnp3Frame.mjs';
import { openDnp3SerialDriver } from '../server/communication/dnp3Driver.mjs';

// ---------------------------------------------------------------------------
// Real IEEE 1815 Wire Outstation Harness (TEST ONLY — never shipped in drivers)
// ---------------------------------------------------------------------------
class WireDnp3Outstation {
  constructor({ masterAddr = 1, outstationAddr = 4, requireSbo = false, sendConfirm = false, linkConfirmed = false } = {}) {
    this.masterAddr = masterAddr;
    this.outstationAddr = outstationAddr;
    this.requireSbo = requireSbo;
    this.sendConfirm = sendConfirm;
    this.linkConfirmed = linkConfirmed;
    this.tpSeq = 0;
    this.pendingSelect = null;
    this.linkAcksReceived = 0;
    this.appConfirmsReceived = 0;
    this.state = {
      bi: [true, false],
      bo: [false, true],
      ai: [1234, 42.5], // AI:0 = i32, AI:1 = f32
      ao: [500, 12.25], // AO:0 = i16, AO:1 = f32
      ci: [9001],
    };
  }

  buildClass0Objects() {
    // Group 1 Var 2 (BI with flags), Qual 0x00, range 0..1
    const bi = Buffer.from([1, 2, 0x00, 0, 1, this.state.bi[0] ? 0x81 : 0x01, this.state.bi[1] ? 0x81 : 0x01]);
    // Group 10 Var 2 (BO with flags), Qual 0x00, range 0..1
    const bo = Buffer.from([10, 2, 0x00, 0, 1, this.state.bo[0] ? 0x81 : 0x01, this.state.bo[1] ? 0x81 : 0x01]);
    // Group 30 Var 1 (AI:0 flags+i32) & Var 5 (AI:1 flags+f32)
    const ai0 = Buffer.alloc(10);
    ai0[0] = 30; ai0[1] = 1; ai0[2] = 0x00; ai0[3] = 0; ai0[4] = 0;
    ai0[5] = 0x01; ai0.writeInt32LE(this.state.ai[0], 6);
    const ai1 = Buffer.alloc(10);
    ai1[0] = 30; ai1[1] = 5; ai1[2] = 0x00; ai1[3] = 1; ai1[4] = 1;
    ai1[5] = 0x01; ai1.writeFloatLE(this.state.ai[1], 6);
    // Group 40 Var 2 (AO:0 flags+i16) & Var 3 (AO:1 flags+f32)
    const ao0 = Buffer.alloc(8);
    ao0[0] = 40; ao0[1] = 2; ao0[2] = 0x00; ao0[3] = 0; ao0[4] = 0;
    ao0[5] = 0x01; ao0.writeInt16LE(this.state.ao[0], 6);
    const ao1 = Buffer.alloc(10);
    ao1[0] = 40; ao1[1] = 3; ao1[2] = 0x00; ao1[3] = 1; ao1[4] = 1;
    ao1[5] = 0x01; ao1.writeFloatLE(this.state.ao[1], 6);
    // Group 20 Var 1 (CI:0 flags+u32)
    const ci0 = Buffer.alloc(10);
    ci0[0] = 20; ci0[1] = 1; ci0[2] = 0x00; ci0[3] = 0; ci0[4] = 0;
    ci0[5] = 0x01; ci0.writeUInt32LE(this.state.ci[0], 6);
    return Buffer.concat([bi, bo, ai0, ai1, ao0, ao1, ci0]);
  }

  buildGroup0Attributes() {
    const mkAttr = (variation, str) => {
      const b = Buffer.from(str, 'ascii');
      // Group 0, var, qual 0x5B (free-format), count=1, size=2B, type=1(VSTR), len=b.length
      const hdr = Buffer.alloc(8 + b.length);
      hdr[0] = 0; hdr[1] = variation; hdr[2] = 0x5B; hdr[3] = 1;
      hdr.writeUInt16LE(2 + b.length, 4);
      hdr[6] = 1; // VSTR
      hdr[7] = b.length;
      b.copy(hdr, 8);
      return hdr;
    };
    return Buffer.concat([
      mkAttr(242, 'NGX-Bench-Vendor'),
      mkAttr(246, 'Universal-RTU-1815'),
      mkAttr(248, 'SN-DNP3-001'),
    ]);
  }

  wrapResponse(appSeq, objBytes, { fir = true, fin = true, con = false } = {}) {
    const ac = (fir ? 0x80 : 0) | (fin ? 0x40 : 0) | (con ? 0x20 : 0) | (appSeq & 0x0F);
    const apdu = Buffer.concat([Buffer.from([ac, 0x81, 0x00, 0x00]), objBytes]);
    const tp = Buffer.concat([Buffer.from([0xC0 | (this.tpSeq++ & 0x3F)]), apdu]);
    const linkCtrl = this.linkConfirmed ? 0x43 : 0x44;
    return buildLinkFrame(linkCtrl, this.masterAddr, this.outstationAddr, tp);
  }

  handleFrame(frame) {
    if ((frame.ctrl & 0x0F) === 0x00 && (frame.ctrl & 0x80)) {
      this.linkAcksReceived++;
      return [];
    }
    if (frame.dest !== this.outstationAddr || frame.src !== this.masterAddr) return [];
    const apdu = frame.payload.subarray(1);
    const ac = apdu[0];
    const appSeq = ac & 0x0F;
    const fc = apdu[1];
    const objs = apdu.subarray(2);

    if (fc === 0x00) {
      this.appConfirmsReceived++;
      return [];
    }
    if (fc === 0x01) {
      // Class 0 poll (60, 1, 6)
      if (objs.length >= 3 && objs[0] === 60 && objs[1] === 1) {
        const all = this.buildClass0Objects();
        if (this.sendConfirm) {
          // Split into 2 application fragments; first requests CON
          const mid = 14; // right after BI+BO
          return [
            this.wrapResponse(appSeq, all.subarray(0, mid), { fir: true, fin: false, con: true }),
            this.wrapResponse((appSeq + 1) & 0x0F, all.subarray(mid), { fir: false, fin: true, con: false }),
          ];
        }
        return [this.wrapResponse(appSeq, all)];
      }
      // Group 0 attributes
      if (objs.length >= 3 && objs[0] === 0 && objs[1] === 254) {
        return [this.wrapResponse(appSeq, this.buildGroup0Attributes())];
      }
      return [this.wrapResponse(appSeq, Buffer.alloc(0))];
    }
    if (fc === 0x03) {
      // SELECT
      this.pendingSelect = Buffer.from(objs);
      return [this.wrapResponse(appSeq, Buffer.from(objs))];
    }
    if (fc === 0x04 || fc === 0x05) {
      if (fc === 0x04 && (!this.pendingSelect || !this.pendingSelect.equals(objs))) {
        const rej = Buffer.from(objs);
        rej[rej.length - 1] = 2; // NO_SELECT
        return [this.wrapResponse(appSeq, rej)];
      }
      this.pendingSelect = null;
      const grp = objs[0], vr = objs[1], qual = objs[2];
      assert.equal(qual, 0x28);
      const idx = objs.readUInt16LE(5);
      if (grp === 12 && vr === 1) {
        const code = objs[7] & 0x0F;
        if (code === 3 || code === 1) this.state.bo[idx] = true;
        else if (code === 4 || code === 2) this.state.bo[idx] = false;
      } else if (grp === 41) {
        if (vr === 1) this.state.ao[idx] = objs.readInt32LE(7);
        else if (vr === 2) this.state.ao[idx] = objs.readInt16LE(7);
        else if (vr === 3) this.state.ao[idx] = Number(objs.readFloatLE(7).toFixed(3));
        else if (vr === 4) this.state.ao[idx] = objs.readDoubleLE(7);
      }
      const echo = Buffer.from(objs);
      echo[echo.length - 1] = 0; // SUCCESS
      return [this.wrapResponse(appSeq, echo)];
    }
    return [];
  }
}

async function callApi(handler, method, url, body) {
  let status = 200;
  let chunks = '';
  const req = Readable.from(body !== undefined ? [Buffer.from(JSON.stringify(body))] : []);
  req.method = method;
  req.url = url;
  req.headers = { host: 'localhost' };
  const res = new EventEmitter();
  res.destroyed = false;
  res.setHeader = () => {};
  res.end = (data) => { chunks += data || ''; };
  Object.defineProperty(res, 'statusCode', { get: () => status, set: v => { status = v; } });

  const parsed = new URL(url, 'http://localhost');
  await handler(req, res, parsed.pathname, parsed);
  return { status, body: chunks ? JSON.parse(chunks) : null };
}

async function waitFor(fn, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val) return val;
    await new Promise(r => setTimeout(r, 60));
  }
  throw new Error('Timed out waiting for condition.');
}

async function main() {
  console.log('1. Initializing MERGE SQLite catalog & verifying signed DNP3 .ngxdriver packages...');
  await initMergeCatalogDb();
  const comm = createMergeCommunicationHandler({ scope: 'test-dnp3' });

  // Verify DNP3 CRC-16 standard test vector
  assert.equal(dnp3Crc(Buffer.from('123456789', 'ascii')), 0xEA82, 'CRC-16/DNP vector mismatch');

  const driversRes = await callApi(comm.handle, 'GET', '/api/communication/drivers');
  assert.equal(driversRes.status, 200);
  const dnp3TcpDef = driversRes.body.drivers.find(d => d.manifest.protocolId === 'dnp3-tcp');
  const dnp3SerDef = driversRes.body.drivers.find(d => d.manifest.protocolId === 'dnp3-serial');
  assert.ok(dnp3TcpDef, 'dnp3-tcp .ngxdriver must be loaded');
  assert.ok(dnp3SerDef, 'dnp3-serial .ngxdriver must be loaded');

  console.log('2. Starting real TCP loopback IEEE 1815 DNP3 Outstation (SBO mode)...');
  const outstation = new WireDnp3Outstation({ masterAddr: 1, outstationAddr: 4, requireSbo: true });
  const server = net.createServer(socket => {
    const parser = new Dnp3LinkParser();
    socket.on('data', chunk => {
      for (const frame of parser.push(chunk)) {
        const replies = outstation.handleFrame(frame);
        for (const r of replies) socket.write(r);
      }
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  try {
    console.log('3. Testing zero-CSV live auto-discovery (browse) + polling + SBO confirmed write on discovered points...');
    const device = {
      id: 'dev_dnp3_1',
      name: 'Substation RTU',
      protocol: 'dnp3-tcp',
      protocolVersion: '1.0.0',
      host: '127.0.0.1',
      port,
      pollMs: 250,
      timeoutMs: 3000,
      staleMs: 10000,
      driverConfig: { masterAddress: 1, outstationAddress: 4, controlMode: 'sbo' },
    };

    // One-shot /dnp3/browse endpoint
    const browseRes = await callApi(comm.handle, 'POST', '/api/communication/dnp3/browse', { device });
    assert.equal(browseRes.status, 200, JSON.stringify(browseRes.body));
    assert.equal(browseRes.body.ok, true);
    assert.equal(browseRes.body.identity?.vendor, 'NGX-Bench-Vendor');
    assert.ok(browseRes.body.nodes.some(n => n.nodeId === 'BI:0' && n.writable === false));
    assert.ok(browseRes.body.nodes.some(n => n.nodeId === 'BO:0' && n.writable === true));
    assert.ok(browseRes.body.nodes.some(n => n.nodeId === 'AO:0' && n.writable === true));

    // Configure with ZERO CSV / ZERO manual mappings
    const cfgRes = await callApi(comm.handle, 'POST', '/api/communication/configure', {
      lease: 'lease-dnp3-test-1',
      config: { version: 1, devices: [device], mappings: [] },
    });
    assert.equal(cfgRes.status, 200, JSON.stringify(cfgRes.body));
    const sessionId = cfgRes.body.sessionId;

    const connRes = await callApi(comm.handle, 'POST', '/api/communication/connect', {
      sessionId, lease: 'lease-dnp3-test-1', deviceId: 'dev_dnp3_1',
    });
    assert.equal(connRes.status, 200);

    // Wait for auto-discovery + first good poll + writeToken
    const liveDev = await waitFor(async () => {
      const snap = await callApi(comm.handle, 'GET', `/api/communication/status?id=${sessionId}&lease=lease-dnp3-test-1`);
      const d = snap.body?.devices?.find(x => x.id === 'dev_dnp3_1');
      if (d?.state === 'connected' && d.writeToken && d.published?.some(p => p.nodeId === 'BO:0' && p.quality === 'good')) return d;
      return null;
    });
    assert.equal(liveDev.published.length, 9, 'Should auto-discover all 9 configured outstation points');
    assert.equal(liveDev.published.find(p => p.nodeId === 'AI:0').value, 1234);
    assert.equal(liveDev.published.find(p => p.nodeId === 'BO:0').value, false);

    // Confirmed SBO write on auto-discovered BO:0
    const writeBo = await callApi(comm.handle, 'POST', '/api/communication/dnp3-tcp-write', {
      sessionId, lease: 'lease-dnp3-test-1', deviceId: 'dev_dnp3_1', nodeId: 'BO:0',
      value: true, writeToken: liveDev.writeToken, confirmed: true,
    });
    assert.equal(writeBo.status, 200, JSON.stringify(writeBo.body));
    assert.equal(writeBo.body.acknowledged, true);
    assert.equal(writeBo.body.verified, true);
    assert.equal(writeBo.body.actual, true);
    assert.equal(outstation.state.bo[0], true);

    // Confirmed SBO write on auto-discovered AO:0
    const nextToken = writeBo.body.snapshot.devices.find(x => x.id === 'dev_dnp3_1').writeToken;
    const writeAo = await callApi(comm.handle, 'POST', '/api/communication/dnp3-tcp-write', {
      sessionId, lease: 'lease-dnp3-test-1', deviceId: 'dev_dnp3_1', nodeId: 'AO:0',
      value: 777, writeToken: nextToken, confirmed: true,
    });
    assert.equal(writeAo.status, 200, JSON.stringify(writeAo.body));
    assert.equal(writeAo.body.verified, true);
    assert.equal(writeAo.body.actual, 777);
    assert.equal(outstation.state.ao[0], 777);

    // Reject write to read-only BI:0
    const token3 = writeAo.body.snapshot.devices.find(x => x.id === 'dev_dnp3_1').writeToken;
    const badWrite = await callApi(comm.handle, 'POST', '/api/communication/dnp3-tcp-write', {
      sessionId, lease: 'lease-dnp3-test-1', deviceId: 'dev_dnp3_1', nodeId: 'BI:0',
      value: false, writeToken: token3, confirmed: true,
    });
    assert.equal(badWrite.status, 400, 'Read-only BI:0 write must be rejected');

    await callApi(comm.handle, 'POST', '/api/communication/disconnect', {
      sessionId, lease: 'lease-dnp3-test-1', deviceId: 'dev_dnp3_1',
    });

    // Also verify saved BO + AO mappings using manifest default controlVariation: "auto" through validateConfig!
    const autoCfgRes = await callApi(comm.handle, 'POST', '/api/communication/configure', {
      lease: 'lease-dnp3-auto-1',
      config: {
        version: 1,
        devices: [device],
        mappings: [
          { id: 'm_auto_bo', deviceId: 'dev_dnp3_1', tag: 'RTU.AutoBO', type: 'boolean', access: 'read-write', driverFields: { pointGroup: 'BO', pointIndex: 1 } },
          { id: 'm_auto_ao', deviceId: 'dev_dnp3_1', tag: 'RTU.AutoAO', type: 'int16', access: 'read-write', driverFields: { pointGroup: 'AO', pointIndex: 0 } },
        ],
      },
    });
    assert.equal(autoCfgRes.status, 200, JSON.stringify(autoCfgRes.body));
    const autoSession = autoCfgRes.body.sessionId;
    await callApi(comm.handle, 'POST', '/api/communication/connect', { sessionId: autoSession, lease: 'lease-dnp3-auto-1', deviceId: 'dev_dnp3_1' });
    const autoDev = await waitFor(async () => {
      const s = await callApi(comm.handle, 'GET', `/api/communication/status?id=${autoSession}&lease=lease-dnp3-auto-1`);
      const d = s.body?.devices?.find(x => x.id === 'dev_dnp3_1');
      return (d?.state === 'connected' && d.writeToken && s.body?.tags?.['RTU.AutoBO']?.quality === 'good') ? d : null;
    });
    const wAutoBo = await callApi(comm.handle, 'POST', '/api/communication/dnp3-tcp-write', {
      sessionId: autoSession, lease: 'lease-dnp3-auto-1', mappingId: 'm_auto_bo',
      value: false, writeToken: autoDev.writeToken, confirmed: true,
    });
    assert.equal(wAutoBo.status, 200, JSON.stringify(wAutoBo.body));
    assert.equal(wAutoBo.body.verified, true);
    const autoToken2 = wAutoBo.body.snapshot.devices.find(x => x.id === 'dev_dnp3_1').writeToken;
    const wAutoAo = await callApi(comm.handle, 'POST', '/api/communication/dnp3-tcp-write', {
      sessionId: autoSession, lease: 'lease-dnp3-auto-1', mappingId: 'm_auto_ao',
      value: 321, writeToken: autoToken2, confirmed: true,
    });
    assert.equal(wAutoAo.status, 200, JSON.stringify(wAutoAo.body));
    assert.equal(wAutoAo.body.verified, true);
    await callApi(comm.handle, 'POST', '/api/communication/disconnect', { sessionId: autoSession, lease: 'lease-dnp3-auto-1', deviceId: 'dev_dnp3_1' });

    console.log('4. Testing DNP3 Serial (RS-485) with local echo rejection, Link ACK, multi-fragment CON, SBO write & exclusive port lock...');
    const serOutstation = new WireDnp3Outstation({
      masterAddr: 1, outstationAddr: 10, requireSbo: false, sendConfirm: true, linkConfirmed: true,
    });
    const makeVirtualSerialStream = () => {
      const ee = new EventEmitter();
      const parser = new Dnp3LinkParser();
      let closed = false;
      return {
        on: (ev, fn) => ee.on(ev, fn),
        off: (ev, fn) => ee.off(ev, fn),
        once: (ev, fn) => ee.once(ev, fn),
        write(buf, cb) {
          if (closed) { cb?.(new Error('closed')); return; }
          cb?.(null);
          // Simulate RS-485 local transmit echo + foreign station noise before real outstation reply!
          const echo = Buffer.from(buf);
          const foreignNoise = buildLinkFrame(0x44, 99, 55, Buffer.from([0xC0, 0xC0, 0x81, 0x00, 0x00]));
          setTimeout(() => {
            if (closed) return;
            ee.emit('data', echo);
            ee.emit('data', foreignNoise);
            for (const f of parser.push(buf)) {
              const replies = serOutstation.handleFrame(f);
              for (const r of replies) {
                // Deliver in fragmented chunks
                ee.emit('data', r.subarray(0, 7));
                ee.emit('data', r.subarray(7));
              }
            }
          }, 5);
        },
        close(cb) {
          closed = true;
          process.nextTick(() => { ee.emit('close'); cb?.(); });
        },
      };
    };

    const serDevice = {
      id: 'dev_dnp3_ser_1',
      name: 'RS485 Field RTU',
      protocol: 'dnp3-serial',
      protocolVersion: '1.0.0',
      serialPath: 'COM9',
      baudRate: 19200,
      parity: 'none',
      dataBits: 8,
      stopBits: 1,
      pollMs: 500,
      timeoutMs: 3000,
      staleMs: 10000,
      driverConfig: { masterAddress: 1, outstationAddress: 10, controlMode: 'direct', turnaroundMs: 5 },
    };
    const serMappings = [
      { id: 'm_bo', deviceId: 'dev_dnp3_ser_1', tag: 'RTU.Breaker', type: 'boolean', access: 'read-write', writeEnabled: true, scale: 1, offset: 0, driverFields: { pointGroup: 'BO', pointIndex: 0, controlVariation: 'latch', pulseOnMs: 100, pulseOffMs: 0 } },
      { id: 'm_ao', deviceId: 'dev_dnp3_ser_1', tag: 'RTU.Setpoint', type: 'float32', access: 'read-write', writeEnabled: true, scale: 1, offset: 0, writeMin: 0, writeMax: 100, driverFields: { pointGroup: 'AO', pointIndex: 1, controlVariation: 'float32' } },
    ];
    const samples = new Map();
    const serDriver = await openDnp3SerialDriver(
      serDevice,
      serMappings,
      (m, val, err) => samples.set(m.tag, { val, err }),
      undefined,
      { openStream: async () => makeVirtualSerialStream() }
    );
    // Exclusive port lock must reject second concurrent open on COM9!
    await assert.rejects(
      () => openDnp3SerialDriver(serDevice, [], () => {}, undefined, { openStream: async () => makeVirtualSerialStream() }),
      /already in use/i
    );

    const serBrowse = await serDriver.browse();
    assert.equal(serBrowse.nodes.length, 9);
    assert.ok(serOutstation.linkAcksReceived > 0, 'Must send Link ACK 0x80 on confirmed user data 0x43');
    assert.ok(serOutstation.appConfirmsReceived > 0, 'Must send App Confirm FC 0x00 on CON fragment');

    await serDriver.poll();
    assert.equal(samples.get('RTU.Breaker').val, false);
    assert.equal(samples.get('RTU.Setpoint').val, 12.25);

    let authCalled = false;
    const wRes = await serDriver.write(serMappings[1], 55.5, async () => { authCalled = true; });
    assert.equal(authCalled, true);
    assert.equal(wRes.acknowledged, true);
    assert.equal(wRes.verified, true);
    assert.equal(wRes.actual, 55.5);

    // Range violation must fail BEFORE authorize()
    let authCalled2 = false;
    await assert.rejects(
      () => serDriver.write(serMappings[1], 999, async () => { authCalled2 = true; }),
      /range|limit/i
    );
    assert.equal(authCalled2, false, 'authorize() must NOT be called when value fails range validation');

    await serDriver.close();
    // After close, COM9 exclusive port claim must be released so reconnect succeeds!
    const serDriver2 = await openDnp3SerialDriver(serDevice, [], () => {}, undefined, { openStream: async () => makeVirtualSerialStream() });
    await serDriver2.close();

    console.log('PASS: All DNP3 over IP & DNP3 Serial (RS-485) wire-level & MERGE API E2E tests passed!');
  } finally {
    comm.close();
    server.close();
  }
}

main().catch(err => {
  console.error('FAIL:', err);
  process.exit(1);
});
