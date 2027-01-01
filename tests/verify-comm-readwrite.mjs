import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initMergeCatalogDb, getMergeCatalogDb, searchCatalogProfiles } from '../server/merge-sqlite-catalog.mjs';
import { createMergeCommunicationHandler } from '../server/merge-comm-api.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(__dirname, '..', 'data');

// Minimal real Modbus TCP slave (FC03 Read Holding + FC06 Write Single Register) on 127.0.0.1 ephemeral port
function startTestModbusSlave() {
  const registers = new Uint16Array(100);
  registers[0] = 425; // e.g., 42.5 Hz (scale 0.1)
  registers[1] = 100;

  const server = net.createServer(socket => {
    socket.on('data', chunk => {
      if (chunk.length < 12) return;
      const txId = chunk.readUInt16BE(0);
      const protoId = chunk.readUInt16BE(2);
      const unitId = chunk.readUInt8(6);
      const fc = chunk.readUInt8(7);
      if (fc === 3) {
        const start = chunk.readUInt16BE(8);
        const qty = chunk.readUInt16BE(10);
        const byteCount = qty * 2;
        const resp = Buffer.alloc(9 + byteCount);
        resp.writeUInt16BE(txId, 0);
        resp.writeUInt16BE(protoId, 2);
        resp.writeUInt16BE(3 + byteCount, 4);
        resp.writeUInt8(unitId, 6);
        resp.writeUInt8(3, 7);
        resp.writeUInt8(byteCount, 8);
        for (let i = 0; i < qty; i++) {
          resp.writeUInt16BE(registers[start + i] || 0, 9 + i * 2);
        }
        socket.write(resp);
      } else if (fc === 6) {
        const addr = chunk.readUInt16BE(8);
        const val = chunk.readUInt16BE(10);
        registers[addr] = val;
        // Echo request per Modbus spec
        socket.write(chunk.subarray(0, 12));
      }
    });
  });

  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port, registers });
    });
  });
}

await initMergeCatalogDb(dataDir);
const comm = createMergeCommunicationHandler();
const slave = await startTestModbusSlave();

const apiServer = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const handled = await comm.handle(req, res, url.pathname, url);
  if (!handled) {
    res.statusCode = 404;
    res.end('Not found');
  }
});

await new Promise(resolve => apiServer.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${apiServer.address().port}`;

async function reqJson(method, route, body) {
  const res = await fetch(baseUrl + route, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json() };
}

try {
  console.log('1. Verifying simulated/generated protocol is strictly rejected...');
  const genRes = await reqJson('POST', '/api/communication/validate', {
    config: { version: 1, devices: [{ id: 'sim1', name: 'Sim', protocol: 'generated' }], mappings: [] },
  });
  assert.equal(genRes.status, 400);
  assert.equal(genRes.data.ok, false);

  console.log('2. Verifying drivers & protocols endpoints...');
  const drvRes = await reqJson('GET', '/api/communication/drivers');
  assert.equal(drvRes.status, 200);
  assert.ok(drvRes.data.drivers.length >= 23, 'Expected native OPC UA + 22+ plugins');

  const protoRes = await reqJson('GET', '/api/communication/protocols');
  assert.equal(protoRes.status, 200);
  assert.ok(protoRes.data.protocols.length >= 26);

  console.log('3. Saving real Modbus TCP device + read-write tag to SQLite...');
  const config = {
    version: 1,
    devices: [
      {
        id: 'plc_test_1',
        name: 'Test PLC 1',
        protocol: 'modbus-tcp',
        host: '127.0.0.1',
        port: slave.port,
        unitId: 1,
        pollMs: 250,
        timeoutMs: 2000,
        staleMs: 5000,
      },
    ],
    mappings: [
      {
        id: 'map_freq',
        deviceId: 'plc_test_1',
        tag: 'Drive1.FrequencyHz',
        displayName: 'Output Frequency',
        unit: 'Hz',
        type: 'uint16',
        area: 'holding',
        address: 0,
        byteOrder: 'ABCD',
        scale: 0.1,
        offset: 0,
        access: 'read-write',
        writeEnabled: true,
        writeFunctionCode: 6,
        writeMin: 0,
        writeMax: 100,
        enabled: true,
      },
    ],
  };

  const saveRes = await reqJson('POST', '/api/communication/settings', { scope: 'comm-verify', config });
  assert.equal(saveRes.status, 200);
  assert.equal(saveRes.data.ok, true);

  console.log('4. Running Port Test & Read Test against live Modbus TCP slave...');
  const portRes = await reqJson('POST', '/api/communication/diagnose', { scope: 'comm-verify', test: 'port', deviceId: 'plc_test_1' });
  assert.equal(portRes.data.passed, true);

  const readRes = await reqJson('POST', '/api/communication/diagnose', { scope: 'comm-verify', test: 'read', deviceId: 'plc_test_1', mappingId: 'map_freq' });
  assert.equal(readRes.data.passed, true);
  assert.equal(Number(readRes.data.value.toFixed(1)), 42.5);

  console.log('5. Connecting device in Live Monitor, polling real value, and executing REAL WRITE + READBACK...');
  const cfgRes = await reqJson('POST', '/api/communication/configure', { scope: 'comm-verify', lease: 'test-lease' });
  const sessionId = cfgRes.data.sessionId;
  assert.ok(sessionId);

  await reqJson('POST', '/api/communication/connect', { sessionId, lease: 'test-lease', deviceId: 'plc_test_1' });

  let snap = null;
  for (let i = 0; i < 20; i++) {
    await new Promise(r => setTimeout(r, 150));
    const st = await reqJson('GET', `/api/communication/status?id=${encodeURIComponent(sessionId)}&lease=test-lease`);
    snap = st.data;
    if (snap.devices[0]?.state === 'connected' && snap.devices[0]?.writeToken && snap.tags['Drive1.FrequencyHz']?.quality === 'good') {
      break;
    }
  }
  assert.equal(snap.devices[0].state, 'connected');
  assert.equal(Number(snap.tags['Drive1.FrequencyHz'].value.toFixed(1)), 42.5);
  assert.ok(snap.devices[0].writeToken, 'Expected live writeToken for real write');

  // Execute real Modbus FC06 write: 50.0 Hz -> raw register value 500
  const writeRes = await reqJson('POST', '/api/communication/modbus-write', {
    sessionId,
    lease: 'test-lease',
    mappingId: 'map_freq',
    value: 50.0,
    writeToken: snap.devices[0].writeToken,
    confirmed: true,
  });
  assert.equal(writeRes.status, 200);
  assert.equal(writeRes.data.acknowledged, true);
  assert.equal(writeRes.data.verified, true);
  assert.equal(slave.registers[0], 500, 'Slave holding register 0 must now equal 500!');
  assert.equal(Number(writeRes.data.actual.toFixed(1)), 50.0);

  console.log('6. Verifying Catalog Profile Import into device mappings (V20 + S7-1200 125 pts with null units)...');
  const v20 = searchCatalogProfiles({ q: 'SINAMICS' }).entries[0];
  const impRes = await reqJson('POST', '/api/communication/profile-import', {
    scope: 'comm-verify',
    deviceId: 'plc_test_1',
    profileId: v20.profileId,
  });
  assert.equal(impRes.status, 200);
  assert.equal(impRes.data.added, 9, 'Should import all 9 Siemens V20 register points');

  const s7Profile = searchCatalogProfiles({ q: '1215C' }).entries.find(e => e.protocolCode === 'MODBUS_TCP' && e.profileId);
  assert.ok(s7Profile, 'Expected Siemens S7-1200 1215C Modbus TCP profile in SQLite catalog');
  const s7Imp = await reqJson('POST', '/api/communication/profile-import', {
    scope: 'comm-verify',
    deviceId: 'plc_test_1',
    profileId: s7Profile.profileId,
    replaceDeviceMappings: true,
  });
  assert.equal(s7Imp.status, 200, `S7-1200 import failed: ${JSON.stringify(s7Imp.data)}`);
  assert.equal(s7Imp.data.added, 125, 'Should import all 125 Siemens S7-1200 Modbus TCP registers');
  assert.equal(s7Imp.data.config.mappings.length, 125, 'replaceDeviceMappings should replace previous device tags cleanly');

  await reqJson('POST', '/api/communication/disconnect', { sessionId, lease: 'test-lease', deviceId: 'plc_test_1' });
  console.log('PASS: Real Modbus TCP Read, Write, Readback, Reject-Simulator, and Catalog Import all passed!');
} finally {
  try { getMergeCatalogDb().prepare('DELETE FROM communication_settings WHERE scope = ?').run('comm-verify'); } catch {}
  await comm.close();
  apiServer.close();
  slave.server.close();
}
