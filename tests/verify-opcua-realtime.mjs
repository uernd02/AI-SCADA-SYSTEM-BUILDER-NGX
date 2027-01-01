import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { OPCUAServer, OPCUACertificateManager, Variant, DataType, StatusCodes } from 'node-opcua';
import { initMergeCatalogDb, getMergeCatalogDb } from '../server/merge-sqlite-catalog.mjs';
import { createMergeCommunicationHandler } from '../server/merge-comm-api.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(__dirname, '..', 'data');

async function startTestOpcUaServer() {
  const serverCertificateManager = new OPCUACertificateManager({
    rootFolder: path.join(os.tmpdir(), 'merge-opcua-realtime-test-pki'),
    automaticallyAcceptUnknownCertificate: true,
    disableFileWatchers: true,
  });
  const userCertificateManager = new OPCUACertificateManager({
    rootFolder: path.join(os.tmpdir(), 'merge-opcua-realtime-test-user-pki'),
    automaticallyAcceptUnknownCertificate: true,
    disableFileWatchers: true,
  });
  await serverCertificateManager.initialize();
  await userCertificateManager.initialize();
  const server = new OPCUAServer({
    port: 0,
    hostname: '127.0.0.1',
    resourcePath: '/UA/TestGazipur',
    serverCertificateManager,
    userCertificateManager,
    buildInfo: { productName: 'MERGE-OPCUA-Test-Server', buildNumber: '1', buildDate: new Date() },
  });
  await server.initialize();

  const addressSpace = server.engine.addressSpace;
  const namespace = addressSpace.getOwnNamespace();
  const rootFolder = namespace.addFolder(addressSpace.rootFolder.objects, { browseName: 'GazipurGateway' });

  const state = new Map();
  let getCalls = 0;
  let setCalls = 0;

  // Create 10 logical devices x 5 tags = 50 nodes (simulating multi-device Gazipur gateway)
  for (let d = 1; d <= 10; d++) {
    const devFolder = namespace.addFolder(rootFolder, { browseName: `VFD_${d}` });
    for (let t = 0; t < 5; t++) {
      const key = `VFD_${d}_T${t}`;
      const isReadOnly = d === 10 && t === 4;
      const isPlcOverwritten = d === 9 && t === 4; // Accepts write ACK, but PLC overwrites back to 999
      const isDelayedDevice = d === 9 && t === 3;  // Applies write to device after 150ms
      state.set(key, isPlcOverwritten ? 999 : (d * 100 + t));
      namespace.addVariable({
        componentOf: devFolder,
        nodeId: `s=${key}`,
        browseName: key,
        dataType: 'Int16',
        minimumSamplingInterval: 50,
        accessLevel: isReadOnly ? 'CurrentRead' : 'CurrentRead | CurrentWrite',
        userAccessLevel: isReadOnly ? 'CurrentRead' : 'CurrentRead | CurrentWrite',
        value: {
          get: () => {
            getCalls++;
            return new Variant({ dataType: DataType.Int16, value: state.get(key) });
          },
          set: (variant) => {
            if (isReadOnly) return StatusCodes.BadUserAccessDenied;
            setCalls++;
            const nextVal = Number(variant.value);
            if (isPlcOverwritten) {
              // Simulate PLC logic holding value at 999 even though OPC UA write ACK succeeded
              return StatusCodes.Good;
            }
            if (isDelayedDevice) {
              setTimeout(() => state.set(key, nextVal), 150);
              return StatusCodes.Good;
            }
            state.set(key, nextVal);
            return StatusCodes.Good;
          },
        },
      });
    }
  }

  await server.start();
  const endpointUrl = server.getEndpointUrl();
  const parsed = new URL(endpointUrl.replace(/^opc\.tcp:/, 'http:'));
  return {
    server,
    endpointUrl,
    host: parsed.hostname,
    port: Number(parsed.port),
    endpointPath: parsed.pathname === '/' ? '' : parsed.pathname,
    namespaceIndex: namespace.index,
    namespaceUri: namespace.namespaceUri,
    state,
    getCounts: () => ({ getCalls, setCalls }),
    resetCounts: () => { getCalls = 0; setCalls = 0; },
  };
}

await initMergeCatalogDb(dataDir);
const opc = await startTestOpcUaServer();
const comm = createMergeCommunicationHandler();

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
  const devices = [];
  const mappings = [];
  for (let d = 1; d <= 10; d++) {
    const devId = `dev_vfd_${d}`;
    devices.push({
      id: devId,
      name: `VFD ${d}`,
      protocol: 'opc-ua-native',
      protocolVersion: '1.0.0',
      host: opc.host,
      port: opc.port,
      driverConfig: { endpointPath: opc.endpointPath },
      pollMs: 250,
      timeoutMs: 5000,
      staleMs: 1000, // Short staleMs to prove subscription push does NOT false-stale!
    });
    for (let t = 0; t < 5; t++) {
      const key = `VFD_${d}_T${t}`;
      mappings.push({
        id: `map_${key}`,
        deviceId: devId,
        tag: `VFD_${d}.T${t}`,
        displayName: key,
        type: 'int16',
        scale: 1,
        offset: 0,
        driverFields: {
          nodeId: `ns=${opc.namespaceIndex};s=${key}`,
          namespaceUri: opc.namespaceUri,
        },
        access: 'read-write',
        enabled: true,
      });
    }
  }

  const scope = 'opcua-realtime-verify';
  const saveRes = await reqJson('POST', '/api/communication/settings', {
    scope,
    config: { version: 1, devices, mappings },
  });
  assert.equal(saveRes.status, 200, `Save settings failed: ${JSON.stringify(saveRes.data)}`);

  console.log('1. Verifying OPC UA browse & diagnose readTest...');
  const browseRes = await reqJson('POST', '/api/communication/opc-ua/browse', { device: devices[0] });
  assert.equal(browseRes.status, 200, `Browse failed: ${JSON.stringify(browseRes.data)}`);
  assert.ok(browseRes.data.nodes.length >= 50, `Expected >=50 browsed nodes, got ${browseRes.data.nodes.length}`);

  const diagRes = await reqJson('POST', '/api/communication/diagnose', {
    scope,
    test: 'read',
    deviceId: 'dev_vfd_1',
    mappingId: 'map_VFD_1_T0',
  });
  assert.equal(diagRes.status, 200);
  assert.equal(diagRes.data.passed, true, `Read test failed: ${JSON.stringify(diagRes.data)}`);
  assert.equal(diagRes.data.value, 100);

  console.log('2. Connecting 10 logical OPC UA devices sharing 1 endpoint (50 tags)...');
  const cfgRes = await reqJson('POST', '/api/communication/configure', { scope, lease: 'opcua-lease' });
  const sessionId = cfgRes.data.sessionId;
  assert.ok(sessionId);

  await Promise.all(
    devices.map(d => reqJson('POST', '/api/communication/connect', { sessionId, lease: 'opcua-lease', deviceId: d.id }))
  );

  let snap = null;
  for (let i = 0; i < 40; i++) {
    await new Promise(r => setTimeout(r, 100));
    const st = await reqJson('GET', `/api/communication/status?id=${encodeURIComponent(sessionId)}&lease=opcua-lease`);
    snap = st.data;
    const allConnected = snap.devices.every(d => d.state === 'connected' && d.opcUaSubscribed === true && d.writeToken);
    const allGood = Object.values(snap.tags).length === 50 && Object.values(snap.tags).every(t => t.quality === 'good');
    if (allConnected && allGood) break;
  }
  assert.ok(snap.devices.every(d => d.state === 'connected'), 'All 10 devices must be connected');
  assert.ok(snap.devices.every(d => d.opcUaSubscribed === true), 'All 10 devices must be using OPC UA Subscription push');
  assert.equal(snap.tags['VFD_1.T0'].value, 100);
  assert.equal(snap.tags['VFD_5.T2'].value, 502);
  console.log('   All 10 devices connected & subscribed via shared OPC UA Subscription!');

  console.log('3. Opening SSE stream (/api/communication/stream) and measuring real-time push latency...');
  const sseAbort = new AbortController();
  let sseSnapshots = [];
  const sseDone = (async () => {
    const res = await fetch(`${baseUrl}/api/communication/stream?id=${encodeURIComponent(sessionId)}&lease=opcua-lease`, {
      signal: sseAbort.signal,
    });
    assert.equal(res.status, 200);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const dataLine = block.split('\n').find(l => l.startsWith('data: '));
        if (dataLine) {
          try {
            sseSnapshots.push({ at: Date.now(), snap: JSON.parse(dataLine.slice(6)) });
          } catch {}
        }
      }
    }
  })().catch(() => {});

  // Wait for initial SSE snapshot
  for (let i = 0; i < 20 && sseSnapshots.length === 0; i++) {
    await new Promise(r => setTimeout(r, 25));
  }
  assert.ok(sseSnapshots.length >= 1, 'Expected initial SSE snapshot');

  // Simulate PLC changing a value on the server and measure SSE push latency
  const changeStart = Date.now();
  opc.state.set('VFD_3_T1', 777);
  let pushLatencyMs = null;
  for (let i = 0; i < 40; i++) {
    const match = sseSnapshots.find(x => x.snap.tags?.['VFD_3.T1']?.value === 777);
    if (match) {
      pushLatencyMs = match.at - changeStart;
      break;
    }
    await new Promise(r => setTimeout(r, 30));
  }
  assert.ok(pushLatencyMs !== null, 'Expected PLC value change to arrive via OPC UA Subscription + SSE');
  assert.ok(pushLatencyMs < 1000, `Expected push latency < 1000ms, got ${pushLatencyMs}ms`);
  console.log(`   PLC -> Subscription -> SSE push latency: ${pushLatencyMs} ms`);

  console.log('4. Executing 5 rapid back-to-back OPC UA writes (UA Expert fast path, parallel & sequential)...');
  const token1 = snap.devices.find(d => d.id === 'dev_vfd_1').writeToken;
  const writeStart = Date.now();
  // Fire 2 concurrent writes on the SAME device (e.g. VFD Freq + Run Command) without re-fetching writeToken!
  const [w1, w2] = await Promise.all([
    reqJson('POST', '/api/communication/opc-ua-write', {
      sessionId, lease: 'opcua-lease', deviceId: 'dev_vfd_1', mappingId: 'map_VFD_1_T0',
      nodeId: `ns=${opc.namespaceIndex};s=VFD_1_T0`, value: 500, writeToken: token1, confirmed: true,
    }),
    reqJson('POST', '/api/communication/opc-ua-write', {
      sessionId, lease: 'opcua-lease', deviceId: 'dev_vfd_1', mappingId: 'map_VFD_1_T1',
      nodeId: `ns=${opc.namespaceIndex};s=VFD_1_T1`, value: 1, writeToken: token1, confirmed: true,
    }),
  ]);
  assert.equal(w1.status, 200, `Write 1 failed: ${JSON.stringify(w1.data)}`);
  assert.equal(w2.status, 200, `Write 2 failed: ${JSON.stringify(w2.data)}`);
  assert.equal(w1.data.acknowledged, true);
  assert.equal(w2.data.acknowledged, true);
  assert.equal(opc.state.get('VFD_1_T0'), 500);
  assert.equal(opc.state.get('VFD_1_T1'), 1);

  // Follow-up write on cached nodeId (should be 1 single OPC UA WriteRequest, 0 extra reads!)
  const tWarmStart = Date.now();
  for (let v = 501; v <= 503; v++) {
    const wr = await reqJson('POST', '/api/communication/opc-ua-write', {
      sessionId, lease: 'opcua-lease', deviceId: 'dev_vfd_1', mappingId: 'map_VFD_1_T0',
      nodeId: `ns=${opc.namespaceIndex};s=VFD_1_T0`, value: v, writeToken: token1, confirmed: true,
    });
    assert.equal(wr.status, 200);
    assert.equal(wr.data.actual, v);
  }
  const warm3Ms = Date.now() - tWarmStart;
  assert.equal(opc.state.get('VFD_1_T0'), 503);
  console.log(`   5 writes completed (total=${Date.now() - writeStart}ms, 3 sequential warm writes=${warm3Ms}ms)`);

  console.log('5. Verifying read-only OPC UA node write is still properly rejected...');
  const token10 = snap.devices.find(d => d.id === 'dev_vfd_10').writeToken;
  const roRes = await reqJson('POST', '/api/communication/opc-ua-write', {
    sessionId, lease: 'opcua-lease', deviceId: 'dev_vfd_10', mappingId: 'map_VFD_10_T4',
    nodeId: `ns=${opc.namespaceIndex};s=VFD_10_T4`, value: 99, writeToken: token10, confirmed: true,
  });
  assert.equal(roRes.status, 400);
  assert.equal(roRes.data.ok, false);
  assert.match(roRes.data.error, /CurrentWrite|rejected/i);

  console.log('5b. Verifying strict PLC readback (NEVER optimistic WRITE VERIFIED before device confirms)...');
  const token9 = snap.devices.find(d => d.id === 'dev_vfd_9').writeToken;
  const mismatchRes = await reqJson('POST', '/api/communication/opc-ua-write', {
    sessionId, lease: 'opcua-lease', deviceId: 'dev_vfd_9', mappingId: 'map_VFD_9_T4',
    nodeId: `ns=${opc.namespaceIndex};s=VFD_9_T4`, value: 123, writeToken: token9, confirmed: true,
  });
  assert.equal(mismatchRes.status, 200);
  assert.equal(mismatchRes.data.acknowledged, true);
  assert.equal(mismatchRes.data.verified, false, 'Must NOT report verified=true when PLC readback does not match written value!');
  assert.equal(mismatchRes.data.actual, 999, 'Must return real PLC readback value (999), not optimistic 123');
  assert.equal(mismatchRes.data.snapshot.tags['VFD_9.T4'].value, 999, 'Live snapshot must show real PLC value (999), never fake written value');

  const delayedRes = await reqJson('POST', '/api/communication/opc-ua-write', {
    sessionId, lease: 'opcua-lease', deviceId: 'dev_vfd_9', mappingId: 'map_VFD_9_T3',
    nodeId: `ns=${opc.namespaceIndex};s=VFD_9_T3`, value: 321, writeToken: token9, confirmed: true,
  });
  assert.equal(delayedRes.status, 200);
  assert.equal(delayedRes.data.acknowledged, true);
  assert.equal(delayedRes.data.verified, true, 'Must report verified=true once delayed device applies 321 on readback');
  assert.equal(delayedRes.data.actual, 321);
  console.log('   Strict readback verified: mismatch rejected (verified=false, actual=999), delayed device confirmed (verified=true, actual=321)!');

  console.log('6. Verifying static subscribed tags do NOT turn STALE after staleMs (1000ms)...');
  await new Promise(r => setTimeout(r, 1400));
  const afterIdle = await reqJson('GET', `/api/communication/status?id=${encodeURIComponent(sessionId)}&lease=opcua-lease`);
  assert.equal(afterIdle.data.tags['VFD_2.T0'].quality, 'good', 'Subscribed static tag must stay good, not stale!');

  sseAbort.abort();
  await sseDone;
  await reqJson('POST', '/api/communication/disconnect', { sessionId, lease: 'opcua-lease' });

  console.log('7. Simulating S7-1200 MonitoredItem cap (max 20 items on server vs 50 mapped tags)...');
  const cappedCert = new OPCUACertificateManager({
    rootFolder: path.join(os.tmpdir(), 'merge-opcua-capped-test-pki'),
    automaticallyAcceptUnknownCertificate: true,
    disableFileWatchers: true,
  });
  const cappedUserCert = new OPCUACertificateManager({
    rootFolder: path.join(os.tmpdir(), 'merge-opcua-capped-user-pki'),
    automaticallyAcceptUnknownCertificate: true,
    disableFileWatchers: true,
  });
  await cappedCert.initialize();
  await cappedUserCert.initialize();
  const cappedServer = new OPCUAServer({
    port: 0,
    hostname: '127.0.0.1',
    resourcePath: '/UA/S71200Cap',
    serverCertificateManager: cappedCert,
    userCertificateManager: cappedUserCert,
    serverCapabilities: { maxMonitoredItems: 20, maxMonitoredItemsPerSubscription: 20 },
  });
  await cappedServer.initialize();
  const capNs = cappedServer.engine.addressSpace.getOwnNamespace();
  const capRoot = capNs.addFolder(cappedServer.engine.addressSpace.rootFolder.objects, { browseName: 'S71200' });
  const capState = new Map();
  for (let d = 1; d <= 10; d++) {
    for (let t = 0; t < 5; t++) {
      const k = `CAPPED_VFD_${d}_T${t}`;
      capState.set(k, d * 10 + t);
      capNs.addVariable({
        componentOf: capRoot,
        nodeId: `s=${k}`,
        browseName: k,
        dataType: 'Int16',
        minimumSamplingInterval: 100,
        accessLevel: 'CurrentRead | CurrentWrite',
        userAccessLevel: 'CurrentRead | CurrentWrite',
        value: {
          get: () => new Variant({ dataType: DataType.Int16, value: capState.get(k) }),
          set: (v) => { capState.set(k, Number(v.value)); return StatusCodes.Good; },
        },
      });
    }
  }
  await cappedServer.start();
  try {
    const capUrl = new URL(cappedServer.getEndpointUrl().replace(/^opc\.tcp:/, 'http:'));
    const capDevices = [];
    const capMappings = [];
    for (let d = 1; d <= 10; d++) {
      const devId = `cap_vfd_${d}`;
      capDevices.push({
        id: devId,
        name: `Siemens VFD ${d}`,
        protocol: 'opc-ua-native',
        protocolVersion: '1.0.0',
        host: capUrl.hostname,
        port: Number(capUrl.port),
        driverConfig: { endpointPath: capUrl.pathname === '/' ? '' : capUrl.pathname },
        pollMs: 1500,
        timeoutMs: 5000,
        staleMs: 10000,
      });
      for (let t = 0; t < 5; t++) {
        const k = `CAPPED_VFD_${d}_T${t}`;
        capMappings.push({
          id: `map_${k}`,
          deviceId: devId,
          tag: `CapVFD_${d}.T${t}`,
          type: 'int16',
          scale: 1,
          offset: 0,
          driverFields: { nodeId: `ns=${capNs.index};s=${k}`, namespaceUri: capNs.namespaceUri },
          access: 'read-write',
          enabled: true,
        });
      }
    }
    const capScope = 'opcua-s71200-cap-verify';
    await reqJson('POST', '/api/communication/settings', { scope: capScope, config: { version: 1, devices: capDevices, mappings: capMappings } });
    const capCfg = await reqJson('POST', '/api/communication/configure', { scope: capScope, lease: 'cap-lease' });
    const capSid = capCfg.data.sessionId;
    await Promise.all(capDevices.map(d => reqJson('POST', '/api/communication/connect', { sessionId: capSid, lease: 'cap-lease', deviceId: d.id })));
    let capSnap = null;
    for (let i = 0; i < 40; i++) {
      await new Promise(r => setTimeout(r, 120));
      const st = await reqJson('GET', `/api/communication/status?id=${encodeURIComponent(capSid)}&lease=cap-lease`);
      capSnap = st.data;
      if (Object.keys(capSnap.tags).length === 50 && Object.values(capSnap.tags).every(t => t.quality === 'good')) break;
    }
    const badTags = Object.entries(capSnap.tags).filter(([, t]) => t.quality !== 'good');
    assert.equal(badTags.length, 0, `Expected ALL 50 tags GOOD despite 20-item server cap, bad: ${JSON.stringify(badTags.slice(0, 5))}`);
    assert.equal(capSnap.tags['CapVFD_10.T4'].value, 104, 'Overflow tag (VFD 10) must have live value');

    // Write to an overflow tag (Siemens VFD 10) and verify fast write + server update!
    const capTok10 = capSnap.devices.find(d => d.id === 'cap_vfd_10').writeToken;
    const tCapW = Date.now();
    const capWr = await reqJson('POST', '/api/communication/opc-ua-write', {
      sessionId: capSid, lease: 'cap-lease', deviceId: 'cap_vfd_10', mappingId: 'map_CAPPED_VFD_10_T0',
      nodeId: `ns=${capNs.index};s=CAPPED_VFD_10_T0`, value: 450, writeToken: capTok10, confirmed: true,
    });
    assert.equal(capWr.status, 200, `Overflow write failed: ${JSON.stringify(capWr.data)}`);
    assert.equal(capState.get('CAPPED_VFD_10_T0'), 450, 'Server must immediately receive overflow tag write!');
    console.log(`   Capped S7-1200 simulation: ALL 50/50 tags GOOD (20 sub + 30 hybrid overflow), overflow write took ${Date.now() - tCapW}ms!`);
    await reqJson('POST', '/api/communication/disconnect', { sessionId: capSid, lease: 'cap-lease' });
    try { getMergeCatalogDb().prepare('DELETE FROM communication_settings WHERE scope = ?').run(capScope); } catch {}
  } finally {
    await cappedServer.shutdown();
  }

  console.log('PASS: OPC UA Shared Subscription, Hybrid S7-1200 Overflow Reader, Real-Time SSE Push, Fast 1-Trip Concurrent Writes, Read-Only Guard, and Anti-Stale all passed!');
} finally {
  try { getMergeCatalogDb().prepare('DELETE FROM communication_settings WHERE scope = ?').run('opcua-realtime-verify'); } catch {}
  await comm.close();
  apiServer.close();
  await opc.server.shutdown();
}
