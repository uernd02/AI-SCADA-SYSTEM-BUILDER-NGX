// End-to-End Wire-Level Verification for Universal EtherNet/IP Driver (ethernet-ip)
// Verifies ALL 3 ODVA/Allen-Bradley device families with real TCP loopback wire servers:
//   1. Logix 5000 Symbolic CIP PLC (Class 0x6B/0x55 paged browse + 0x4C read + 0x4D write)
//   2. MicroLogix / SLC PCCC over CIP PLC (0x67/0x4B directory browse + 0xA2 read + 0xAA write + 0xAB atomic masked bit write)
//   3. Generic ODVA CIP Device / VFD (Class 0x0F Parameter Object browse + 0x0E read + 0x10 write)
// Plus full MERGE Communication HTTP API integration (zero CSV auto-discovery + confirmed write + readback).

import assert from 'node:assert/strict';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { initMergeCatalogDb } from '../server/merge-sqlite-catalog.mjs';
import { createMergeCommunicationHandler } from '../server/merge-comm-api.mjs';
import {
  EIP_CMD, CPF_ITEM, buildEncapPacket, parseEncapHeader, buildCpfPacket, parseCpfPacket,
} from '../server/communication/eipEncapsulation.mjs';

function buildListIdentityPayload({ vendorId = 1, deviceType = 14, productCode = 100, serial = 0x01020304, productName = 'TestPLC' }) {
  const nameBuf = Buffer.from(productName, 'ascii');
  const item = Buffer.alloc(34 + nameBuf.length + 1);
  item.writeUInt16LE(1, 0); // encap version
  item.writeUInt16BE(2, 2); // AF_INET
  item.writeUInt16BE(44818, 4);
  item[6] = 127; item[7] = 0; item[8] = 0; item[9] = 1;
  item.writeUInt16LE(vendorId, 18);
  item.writeUInt16LE(deviceType, 20);
  item.writeUInt16LE(productCode, 22);
  item[24] = 20; item[25] = 1; // rev 20.1
  item.writeUInt16LE(0x0030, 26);
  item.writeUInt32LE(serial, 28);
  item[32] = nameBuf.length;
  nameBuf.copy(item, 33);
  item[33 + nameBuf.length] = 3; // state
  return buildCpfPacket([{ typeId: CPF_ITEM.LIST_IDENTITY_RESP, data: item }]);
}

function unwrapUcmCip(cip) {
  // If Service 0x52 (Unconnected Send), unwrap embedded CIP message
  if (cip[0] === 0x52) {
    const pathBytes = cip[1] * 2;
    const msgLenOff = 2 + pathBytes + 2; // + priority/ticks
    const msgLen = cip.readUInt16LE(msgLenOff);
    return cip.subarray(msgLenOff + 2, msgLenOff + 2 + msgLen);
  }
  return cip;
}

function parseSymbolicFromEpath(epath) {
  const parts = [];
  let i = 0;
  while (i < epath.length) {
    const seg = epath[i++];
    if (seg === 0x91) {
      const len = epath[i++];
      parts.push(epath.subarray(i, i + len).toString('ascii'));
      i += len + (len % 2);
    } else if (seg === 0x28) {
      parts[parts.length - 1] += `[${epath[i++]}]`;
    } else break;
  }
  return parts.join('.');
}

function parseLogicalEpath(epath) {
  let classId = 0, instanceId = 0, attributeId = 0;
  let i = 0;
  while (i < epath.length) {
    const seg = epath[i++];
    if (seg === 0x20) classId = epath[i++];
    else if (seg === 0x21) { i++; classId = epath.readUInt16LE(i); i += 2; }
    else if (seg === 0x24) instanceId = epath[i++];
    else if (seg === 0x25) { i++; instanceId = epath.readUInt16LE(i); i += 2; }
    else if (seg === 0x30) attributeId = epath[i++];
    else if (seg === 0x31) { i++; attributeId = epath.readUInt16LE(i); i += 2; }
    else break;
  }
  return { classId, instanceId, attributeId };
}

function cipReply(service, status, data = Buffer.alloc(0)) {
  return Buffer.concat([Buffer.from([service | 0x80, 0x00, status, 0x00]), data]);
}

function startEipWireServer(identityInfo, cipHandler) {
  const sessionHandle = 0x11223344;
  const server = net.createServer(socket => {
    let rx = Buffer.alloc(0);
    socket.on('data', chunk => {
      rx = Buffer.concat([rx, chunk]);
      while (rx.length >= 24) {
        const hdr = parseEncapHeader(rx);
        if (rx.length < 24 + hdr.length) break;
        const body = rx.subarray(24, 24 + hdr.length);
        rx = rx.subarray(24 + hdr.length);

        if (hdr.command === EIP_CMD.LIST_IDENTITY) {
          socket.write(buildEncapPacket(EIP_CMD.LIST_IDENTITY, 0, buildListIdentityPayload(identityInfo), hdr.senderContext));
        } else if (hdr.command === EIP_CMD.REGISTER_SESSION) {
          socket.write(buildEncapPacket(EIP_CMD.REGISTER_SESSION, sessionHandle, Buffer.from([1, 0, 0, 0]), hdr.senderContext));
        } else if (hdr.command === EIP_CMD.UNREGISTER_SESSION) {
          socket.end();
        } else if (hdr.command === EIP_CMD.SEND_RR_DATA) {
          const items = parseCpfPacket(body.subarray(6));
          const reqCip = items.find(x => x.typeId === CPF_ITEM.UNCONNECTED_DATA)?.data;
          const inner = unwrapUcmCip(reqCip);
          const replyCip = cipHandler(inner);
          const cpf = buildCpfPacket([
            { typeId: CPF_ITEM.NULL_ADDR, data: Buffer.alloc(0) },
            { typeId: CPF_ITEM.UNCONNECTED_DATA, data: replyCip },
          ]);
          const rr = Buffer.concat([Buffer.alloc(6), cpf]);
          socket.write(buildEncapPacket(EIP_CMD.SEND_RR_DATA, sessionHandle, rr, hdr.senderContext));
        }
      }
    });
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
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
  console.log('1. Initializing MERGE SQLite catalog & verifying signed ethernet-ip .ngxdriver...');
  await initMergeCatalogDb();
  const comm = createMergeCommunicationHandler({ scope: 'test-eip' });

  const driversRes = await callApi(comm.handle, 'GET', '/api/communication/drivers');
  const eipDef = driversRes.body.drivers.find(d => d.manifest.protocolId === 'ethernet-ip');
  assert.ok(eipDef, 'ethernet-ip .ngxdriver must be loaded');

  // -------------------------------------------------------------------------
  // FAMILY 1: Logix 5000 Symbolic CIP PLC (ControlLogix / CompactLogix)
  // -------------------------------------------------------------------------
  console.log('2. Testing Family 1: Logix 5000 Symbolic CIP (auto-detect, paged 0x6B browse, 0x4C read, 0x4D confirmed write)...');
  const logixTags = {
    Motor_Speed: { type: 0xCA, value: 1450.5 }, // REAL
    Pump_Run: { type: 0xC1, value: false },     // BOOL
    Batch_Count: { type: 0xC4, value: 42 },     // DINT
  };
  const logixSymList = [
    { id: 1, name: '__SYS_INTERNAL', type: 0xC4 }, // must be filtered out!
    { id: 2, name: 'Motor_Speed', type: 0xCA },
    { id: 3, name: 'Pump_Run', type: 0xC1 },
    { id: 4, name: 'Batch_Count', type: 0xC4 },
  ];
  const encodeSymEntry = (s) => {
    const nb = Buffer.from(s.name, 'ascii');
    const b = Buffer.alloc(4 + 2 + nb.length + 2 + 12);
    b.writeUInt32LE(s.id, 0);
    b.writeUInt16LE(nb.length, 4);
    nb.copy(b, 6);
    b.writeUInt16LE(s.type, 6 + nb.length);
    return b;
  };
  const logixSrv = await startEipWireServer({ productName: '1756-L83E ControlLogix' }, (cip) => {
    const svc = cip[0];
    const pathLen = cip[1] * 2;
    const epath = cip.subarray(2, 2 + pathLen);
    const data = cip.subarray(2 + pathLen);
    if (svc === 0x55) {
      const { classId, instanceId } = parseLogicalEpath(epath);
      assert.equal(classId, 0x6B);
      // Page 1: instances 1..2 (status 0x06 partial), Page 2: instances 3..4 (status 0x00)
      const slice = logixSymList.filter(x => x.id >= instanceId);
      const page = slice.slice(0, 2);
      const more = slice.length > 2;
      return cipReply(svc, more ? 0x06 : 0x00, Buffer.concat(page.map(encodeSymEntry)));
    }
    if (svc === 0x4C) {
      const name = parseSymbolicFromEpath(epath);
      const t = logixTags[name];
      if (!t) return cipReply(svc, 0x05);
      let vBuf;
      if (t.type === 0xCA) { vBuf = Buffer.alloc(4); vBuf.writeFloatLE(t.value, 0); }
      else if (t.type === 0xC1) { vBuf = Buffer.from([t.value ? 1 : 0]); }
      else { vBuf = Buffer.alloc(4); vBuf.writeInt32LE(t.value, 0); }
      const hdr = Buffer.alloc(2);
      hdr.writeUInt16LE(t.type, 0);
      return cipReply(svc, 0x00, Buffer.concat([hdr, vBuf]));
    }
    if (svc === 0x4D) {
      const name = parseSymbolicFromEpath(epath);
      const t = logixTags[name];
      if (!t) return cipReply(svc, 0x05);
      const wType = data.readUInt16LE(0);
      assert.equal(wType, t.type);
      if (wType === 0xCA) t.value = Number(data.readFloatLE(4).toFixed(3));
      else if (wType === 0xC1) t.value = data[4] !== 0;
      else t.value = data.readInt32LE(4);
      return cipReply(svc, 0x00);
    }
    return cipReply(svc, 0x08);
  });

  // -------------------------------------------------------------------------
  // FAMILY 2: MicroLogix 1400 / SLC PCCC over CIP PLC
  // -------------------------------------------------------------------------
  console.log('3. Testing Family 2: MicroLogix/SLC PCCC over CIP (auto-detect, table browse, 0xA2 read, 0xAA write, 0xAB atomic masked bit write)...');
  const pcccMem = {
    0x8C: { 1: [0x0005] },       // I:0.0 (File 1 Input) = 5 (bits 0 and 2 ON) — read-only
    0x8B: { 0: [0x0000] },       // O:0.0 (File 0 Output) = 0 — read-write
    0x85: { 3: [0x00A1] },       // B3:0 = 0b10100001 (bits 0, 5, 7 ON)
    0x89: { 7: [100, 200] },     // N7:0 = 100, N7:1 = 200
    0x8A: { 8: [23.5] },         // F8:0 = 23.5
  };
  let maskedBitWritesSeen = 0;
  const pcccSrv = await startEipWireServer({ productName: '1766-L32BWAA MicroLogix 1400' }, (cip) => {
    const svc = cip[0];
    const pathLen = cip[1] * 2;
    const epath = cip.subarray(2, 2 + pathLen);
    const data = cip.subarray(2 + pathLen);
    const { classId } = parseLogicalEpath(epath);
    if (svc === 0x55 && classId === 0x6B) return cipReply(svc, 0x08); // Not Logix!
    if (svc === 0x4B && classId === 0x67) {
      const reqIdLen = data[0];
      const pccc = data.subarray(reqIdLen);
      const tns = pccc.readUInt16LE(2);
      const fnc = pccc[4];
      const byteSize = pccc[5];
      const fileNum = pccc[6];
      const fileType = pccc[7];
      const elem = pccc[8];
      const reqPrefix = data.subarray(0, reqIdLen);
      const table = pcccMem[fileType]?.[fileNum];
      if (!table || elem >= table.length) {
        return cipReply(svc, 0x00, Buffer.concat([reqPrefix, Buffer.from([0x4F, 0x10, tns & 0xFF, tns >> 8])]));
      }
      if (fnc === 0xA2) {
        const val = table[elem];
        const out = Buffer.alloc(byteSize);
        if (fileType === 0x8A) out.writeFloatLE(val, 0);
        else out.writeInt16LE(val > 0x7FFF ? val - 0x10000 : val, 0);
        return cipReply(svc, 0x00, Buffer.concat([reqPrefix, Buffer.from([0x4F, 0x00, tns & 0xFF, tns >> 8]), out]));
      }
      if (fnc === 0xAA) {
        const valBuf = pccc.subarray(10, 10 + byteSize);
        table[elem] = fileType === 0x8A ? Number(valBuf.readFloatLE(0).toFixed(3)) : valBuf.readInt16LE(0);
        return cipReply(svc, 0x00, Buffer.concat([reqPrefix, Buffer.from([0x4F, 0x00, tns & 0xFF, tns >> 8])]));
      }
      if (fnc === 0xAB) {
        // Rockwell PCCC FNC 0xAB: Protected Typed Logical Write with Three Address Fields and Mask
        // mask bit=1 selects bit to update; value supplies the new bit state -> (cur & ~mask) | (val & mask)
        maskedBitWritesSeen++;
        const mask = pccc.readUInt16LE(10);
        const val = pccc.readUInt16LE(12);
        const cur = table[elem] & 0xFFFF;
        table[elem] = (cur & (~mask & 0xFFFF)) | (val & mask);
        return cipReply(svc, 0x00, Buffer.concat([reqPrefix, Buffer.from([0x4F, 0x00, tns & 0xFF, tns >> 8])]));
      }
    }
    return cipReply(svc, 0x08);
  });

  // -------------------------------------------------------------------------
  // FAMILY 3: Generic ODVA CIP Device (PowerFlex VFD Parameter Object 0x0F)
  // -------------------------------------------------------------------------
  console.log('4. Testing Family 3: Generic ODVA CIP VFD (auto-detect, Class 0x0F browse, 0x0E read, 0x10 write)...');
  const vfdParams = {
    1: { name: 'Output Freq', units: 'Hz', type: 0xCA, descriptor: 0x0010, value: 49.5 }, // bit 4 = read-only!
    2: { name: 'Speed Ref', units: 'Hz', type: 0xCA, descriptor: 0x0000, value: 50.0 },   // read-write!
  };
  const cipSrv = await startEipWireServer({ productName: 'PowerFlex 525 VFD' }, (cip) => {
    const svc = cip[0];
    const pathLen = cip[1] * 2;
    const epath = cip.subarray(2, 2 + pathLen);
    const data = cip.subarray(2 + pathLen);
    const { classId, instanceId, attributeId } = parseLogicalEpath(epath);
    if (classId === 0x6B || classId === 0x67) return cipReply(svc, 0x08); // Neither Logix nor PCCC
    if (classId === 0x01 && svc === 0x0E && attributeId === 1) {
      const b = Buffer.alloc(2); b.writeUInt16LE(1, 0);
      return cipReply(svc, 0x00, b);
    }
    if (classId === 0x0F) {
      if (svc === 0x0E && instanceId === 0 && (attributeId === 2 || attributeId === 3)) {
        const b = Buffer.alloc(2); b.writeUInt16LE(2, 0);
        return cipReply(svc, 0x00, b);
      }
      const p = vfdParams[instanceId];
      if (!p) return cipReply(svc, 0x05);
      if (svc === 0x0E) {
        if (attributeId === 1) { const b = Buffer.alloc(4); b.writeFloatLE(p.value, 0); return cipReply(svc, 0x00, b); }
        if (attributeId === 4) { const b = Buffer.alloc(2); b.writeUInt16LE(p.descriptor, 0); return cipReply(svc, 0x00, b); }
        if (attributeId === 5) return cipReply(svc, 0x00, Buffer.from([p.type]));
        if (attributeId === 7) return cipReply(svc, 0x00, Buffer.concat([Buffer.from([p.name.length]), Buffer.from(p.name, 'ascii')]));
        if (attributeId === 9) return cipReply(svc, 0x00, Buffer.concat([Buffer.from([p.units.length]), Buffer.from(p.units, 'ascii')]));
      }
      if (svc === 0x10 && attributeId === 1) {
        if (p.descriptor & 0x0010) return cipReply(svc, 0x0E); // Attribute not settable
        p.value = Number(data.readFloatLE(0).toFixed(3));
        return cipReply(svc, 0x00);
      }
    }
    return cipReply(svc, 0x08);
  });

  try {
    // Configure ALL 3 EtherNet/IP devices in MERGE with ZERO CSV / ZERO manual mappings!
    const devices = [
      { id: 'eip_logix', name: 'ControlLogix', protocol: 'ethernet-ip', protocolVersion: '1.0.0', host: '127.0.0.1', port: logixSrv.port, pollMs: 250, timeoutMs: 3000, staleMs: 10000, driverConfig: { slot: 0, deviceFamily: 'auto' } },
      { id: 'eip_pccc', name: 'MicroLogix 1400', protocol: 'ethernet-ip', protocolVersion: '1.0.0', host: '127.0.0.1', port: pcccSrv.port, pollMs: 250, timeoutMs: 3000, staleMs: 10000, driverConfig: { slot: -1, deviceFamily: 'auto' } },
      { id: 'eip_vfd', name: 'PowerFlex 525', protocol: 'ethernet-ip', protocolVersion: '1.0.0', host: '127.0.0.1', port: cipSrv.port, pollMs: 250, timeoutMs: 3000, staleMs: 10000, driverConfig: { slot: -1, deviceFamily: 'auto' } },
    ];

    // Also add one registered PCCC bit mapping (B3:0/3) to verify atomic masked bit write 0xAB,
    // plus one manually saved mapping targeting read-only CIP Parameter 1 to verify Class 0x0F Attr 4 guard!
    const mappings = [
      { id: 'map_b3_bit3', deviceId: 'eip_pccc', tag: 'ML1400.ValveCmd', type: 'boolean', access: 'read-write', writeEnabled: true, scale: 1, offset: 0, driverFields: { addressMode: 'pccc', pcccAddress: 'B3:0/3', cipDataType: 'BOOL' } },
      { id: 'map_vfd_ro', deviceId: 'eip_vfd', tag: 'VFD.OutputFreq', type: 'float32', access: 'read-write', writeEnabled: true, scale: 1, offset: 0, driverFields: { addressMode: 'cip', cipClass: 15, cipInstance: 1, cipAttribute: 1, cipDataType: 'REAL' } },
    ];

    // Test one-shot /ethernet-ip/browse on Logix
    const b1 = await callApi(comm.handle, 'POST', '/api/communication/ethernet-ip/browse', { device: devices[0] });
    assert.equal(b1.status, 200, JSON.stringify(b1.body));
    assert.equal(b1.body.identity?.family, 'logix');
    assert.ok(!b1.body.nodes.some(n => n.displayName.includes('__SYS_INTERNAL')), 'Internal system tags must be filtered');
    assert.equal(b1.body.nodes.length, 3);

    const cfgRes = await callApi(comm.handle, 'POST', '/api/communication/configure', {
      lease: 'lease-eip-test-1',
      config: { version: 1, devices, mappings },
    });
    assert.equal(cfgRes.status, 200, JSON.stringify(cfgRes.body));
    const sessionId = cfgRes.body.sessionId;

    for (const d of devices) {
      const r = await callApi(comm.handle, 'POST', '/api/communication/connect', {
        sessionId, lease: 'lease-eip-test-1', deviceId: d.id,
      });
      assert.equal(r.status, 200);
    }

    // Wait for all 3 devices to auto-discover, poll good values, and issue writeTokens
    const snap = await waitFor(async () => {
      const s = await callApi(comm.handle, 'GET', `/api/communication/status?id=${sessionId}&lease=lease-eip-test-1`);
      const ready = devices.every(d => {
        const st = s.body?.devices?.find(x => x.id === d.id);
        return st?.state === 'connected' && st.writeToken && st.published?.some(p => p.quality === 'good');
      });
      return ready ? s.body : null;
    });

    // 1) Verify Logix Symbolic discovered write + readback
    const stLogix = snap.devices.find(x => x.id === 'eip_logix');
    assert.equal(stLogix.published.find(p => p.nodeId === 'tag:Motor_Speed').value, 1450.5);
    const wLogix = await callApi(comm.handle, 'POST', '/api/communication/ethernet-ip-write', {
      sessionId, lease: 'lease-eip-test-1', deviceId: 'eip_logix', nodeId: 'tag:Motor_Speed',
      value: 1750.25, writeToken: stLogix.writeToken, confirmed: true,
    });
    assert.equal(wLogix.status, 200, JSON.stringify(wLogix.body));
    assert.equal(wLogix.body.verified, true);
    assert.equal(wLogix.body.actual, 1750.25);
    assert.equal(logixTags.Motor_Speed.value, 1750.25);

    // 2) Verify PCCC word write on auto-discovered N7:0 AND atomic masked bit write (0xAB) on B3:0/3!
    const stPccc = snap.devices.find(x => x.id === 'eip_pccc');
    assert.equal(stPccc.published.find(p => p.nodeId === 'pccc:N7:0').value, 100);
    assert.equal(stPccc.published.find(p => p.nodeId === 'pccc:I:0.0').access, 'read');
    const wPcccWord = await callApi(comm.handle, 'POST', '/api/communication/ethernet-ip-write', {
      sessionId, lease: 'lease-eip-test-1', deviceId: 'eip_pccc', nodeId: 'pccc:N7:0',
      value: 512, writeToken: stPccc.writeToken, confirmed: true,
    });
    assert.equal(wPcccWord.status, 200, JSON.stringify(wPcccWord.body));
    assert.equal(wPcccWord.body.verified, true);
    assert.equal(pcccMem[0x89][7][0], 512);

    const pcccToken2 = wPcccWord.body.snapshot.devices.find(x => x.id === 'eip_pccc').writeToken;
    const wPcccBit = await callApi(comm.handle, 'POST', '/api/communication/ethernet-ip-write', {
      sessionId, lease: 'lease-eip-test-1', mappingId: 'map_b3_bit3',
      value: true, writeToken: pcccToken2, confirmed: true,
    });
    assert.equal(wPcccBit.status, 200, JSON.stringify(wPcccBit.body));
    assert.equal(wPcccBit.body.verified, true);
    assert.equal(wPcccBit.body.actual, true);
    assert.equal(maskedBitWritesSeen, 1, 'Bit write must use atomic PCCC masked write (FNC 0xAB), never RMW');
    assert.equal(pcccMem[0x85][3][0], 0x00A9, 'B3:0 must preserve bits 0,5,7 (0xA1) and set bit 3 -> 0xA9');

    // Reject write to read-only PCCC I:0.0
    const pcccToken3 = wPcccBit.body.snapshot.devices.find(x => x.id === 'eip_pccc').writeToken;
    const badPccc = await callApi(comm.handle, 'POST', '/api/communication/ethernet-ip-write', {
      sessionId, lease: 'lease-eip-test-1', deviceId: 'eip_pccc', nodeId: 'pccc:I:0.0',
      value: 1, writeToken: pcccToken3, confirmed: true,
    });
    assert.equal(badPccc.status, 400, 'Read-only PCCC I:0.0 write must be rejected');

    // 3) Verify Generic CIP Parameter Object write + readback & read-only rejection
    const stVfd = snap.devices.find(x => x.id === 'eip_vfd');
    assert.equal(stVfd.published.find(p => p.nodeId === 'cip:15:2:1').access, 'read-write');
    const wVfd = await callApi(comm.handle, 'POST', '/api/communication/ethernet-ip-write', {
      sessionId, lease: 'lease-eip-test-1', deviceId: 'eip_vfd', nodeId: 'cip:15:2:1',
      value: 37.5, writeToken: stVfd.writeToken, confirmed: true,
    });
    assert.equal(wVfd.status, 200, JSON.stringify(wVfd.body));
    assert.equal(wVfd.body.verified, true);
    assert.equal(wVfd.body.actual, 37.5);
    assert.equal(vfdParams[2].value, 37.5);

    // Manually saved mapping targeting read-only CIP Parameter 1 must be rejected BEFORE authorize!
    const vfdToken2 = wVfd.body.snapshot.devices.find(x => x.id === 'eip_vfd').writeToken;
    const badVfd = await callApi(comm.handle, 'POST', '/api/communication/ethernet-ip-write', {
      sessionId, lease: 'lease-eip-test-1', mappingId: 'map_vfd_ro',
      value: 10, writeToken: vfdToken2, confirmed: true,
    });
    assert.equal(badVfd.status, 400, 'Read-only CIP Parameter 1 write must be rejected');

    await callApi(comm.handle, 'POST', '/api/communication/disconnect', {
      sessionId, lease: 'lease-eip-test-1',
    });

    console.log('PASS: All Universal EtherNet/IP (Logix Symbolic, MicroLogix/SLC PCCC, Generic ODVA CIP) E2E tests passed!');
  } finally {
    comm.close();
    logixSrv.server.close();
    pcccSrv.server.close();
    cipSrv.server.close();
  }
}

main().catch(err => {
  console.error('FAIL:', err);
  process.exit(1);
});
