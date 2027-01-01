import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { initMergeCatalogDb } from '../server/merge-sqlite-catalog.mjs';
import { createMergeCommunicationHandler } from '../server/merge-comm-api.mjs';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-mqtt-test-'));

// Minimal real MQTT 3.1.1 broker on 127.0.0.1 ephemeral port (supports CONNECT, SUBSCRIBE, PUBLISH QoS 0, PINGREQ, DISCONNECT)
function encodeVarInt(n) {
  const bytes = [];
  let x = n;
  do {
    let encoded = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) encoded |= 128;
    bytes.push(encoded);
  } while (x > 0);
  return Buffer.from(bytes);
}

function buildPublishPacket(topic, message) {
  const tBuf = Buffer.from(topic, 'utf8');
  const mBuf = Buffer.from(message, 'utf8');
  const lenBuf = Buffer.alloc(2);
  lenBuf.writeUInt16BE(tBuf.length, 0);
  const body = Buffer.concat([lenBuf, tBuf, mBuf]);
  return Buffer.concat([Buffer.from([0x30]), encodeVarInt(body.length), body]);
}

function startTestMqttBroker() {
  const clients = new Set();
  const receivedPublishes = [];

  function broadcast(topic, message) {
    const pkt = buildPublishPacket(topic, message);
    for (const c of clients) {
      if (!c.destroyed) c.write(pkt);
    }
  }

  const server = net.createServer(socket => {
    clients.add(socket);
    let buf = Buffer.alloc(0);

    socket.on('close', () => clients.delete(socket));
    socket.on('error', () => clients.delete(socket));
    socket.on('data', chunk => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 2) {
        const type = buf[0] >> 4;
        const flags = buf[0] & 0x0f;
        let mult = 1;
        let remLen = 0;
        let idx = 1;
        let done = false;
        while (idx < buf.length) {
          const b = buf[idx++];
          remLen += (b & 127) * mult;
          if ((b & 128) === 0) {
            done = true;
            break;
          }
          mult *= 128;
        }
        if (!done || buf.length < idx + remLen) break;
        const payload = buf.subarray(idx, idx + remLen);
        buf = buf.subarray(idx + remLen);

        if (type === 1) {
          // CONNECT -> CONNACK (sessionPresent=0, rc=0)
          socket.write(Buffer.from([0x20, 0x02, 0x00, 0x00]));
        } else if (type === 8) {
          // SUBSCRIBE -> SUBACK (granted QoS 0)
          const packetId = payload.readUInt16BE(0);
          socket.write(Buffer.from([0x90, 0x03, packetId >> 8, packetId & 0xff, 0x00]));
        } else if (type === 3) {
          // PUBLISH
          const topicLen = payload.readUInt16BE(0);
          const topic = payload.subarray(2, 2 + topicLen).toString('utf8');
          const qos = (flags >> 1) & 0x03;
          let pos = 2 + topicLen;
          if (qos > 0) pos += 2;
          const message = payload.subarray(pos).toString('utf8');
          receivedPublishes.push({ topic, message });
          // Echo back to all subscribers just like EMQX/Mosquitto
          broadcast(topic, message);
        } else if (type === 12) {
          // PINGREQ -> PINGRESP
          socket.write(Buffer.from([0xd0, 0x00]));
        } else if (type === 14) {
          // DISCONNECT
          socket.end();
        }
      }
    });
  });

  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port, broadcast, receivedPublishes });
    });
  });
}

await initMergeCatalogDb(dataDir);
const comm = createMergeCommunicationHandler();
const broker = await startTestMqttBroker();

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
  console.log('1. Saving MQTT device + pointer tag mapping with short staleMs=1000...');
  const config = {
    version: 1,
    devices: [
      {
        id: 'mqtt_test_1',
        name: 'MQTT test',
        protocol: 'mqtt',
        host: '127.0.0.1',
        port: broker.port,
        topic: '/evt/Android89a',
        qos: 0,
        pollMs: 1000,
        timeoutMs: 3000,
        staleMs: 1000,
      },
    ],
    mappings: [
      {
        id: 'map_mqtt_val',
        deviceId: 'mqtt_test_1',
        tag: 'MQTT.d_value_0',
        type: 'number',
        topic: '/evt/Android89a',
        path: '/d/value/0',
        pathFormat: 'pointer',
        scale: 1,
        offset: 0,
        access: 'read',
        enabled: true,
      },
    ],
  };

  const saveRes = await reqJson('POST', '/api/communication/settings', { scope: 'mqtt-verify', config });
  assert.equal(saveRes.status, 200);

  const cfgRes = await reqJson('POST', '/api/communication/configure', { scope: 'mqtt-verify', lease: 'mqtt-lease' });
  const sessionId = cfgRes.data.sessionId;
  await reqJson('POST', '/api/communication/connect', { sessionId, lease: 'mqtt-lease', deviceId: 'mqtt_test_1' });

  let snap = null;
  for (let i = 0; i < 30; i++) {
    await new Promise(r => setTimeout(r, 100));
    const st = await reqJson('GET', `/api/communication/status?id=${encodeURIComponent(sessionId)}&lease=mqtt-lease`);
    snap = st.data;
    if (snap.devices[0]?.state === 'connected' && snap.devices[0]?.writeToken) break;
  }
  assert.equal(snap.devices[0].state, 'connected');
  assert.ok(snap.devices[0].writeToken, 'Connected MQTT device must provide writeToken for Publish');

  console.log('2. Streaming full telemetry payload and verifying immediate real-time discovery...');
  broker.broadcast('/evt/Android89a', JSON.stringify({
    ts: '2026-12-10T08:22:54.000000',
    d: { value: [2345], Start: [false], Stop: [false] },
  }));

  await new Promise(r => setTimeout(r, 100));
  snap = (await reqJson('GET', `/api/communication/status?id=${encodeURIComponent(sessionId)}&lease=mqtt-lease`)).data;
  const pubMap = new Map((snap.devices[0].published || []).map(p => [p.name, p]));
  assert.equal(pubMap.get('ts')?.value, '2026-12-10T08:22:54.000000');
  assert.equal(pubMap.get('ts')?.quality, 'good');
  assert.equal(pubMap.get('d/value/0')?.value, 2345);
  assert.equal(pubMap.get('d/value/0')?.quality, 'good');
  assert.equal(pubMap.get('d/Start/0')?.value, false);
  assert.equal(pubMap.get('d/Stop/0')?.value, false);
  assert.equal(snap.tags['MQTT.d_value_0']?.value, 2345);
  assert.equal(snap.tags['MQTT.d_value_0']?.quality, 'good');

  console.log('3. Waiting past staleMs (1300ms) with heartbeat-only {"ts": ...} payload to verify ZERO false stale/bad...');
  await new Promise(r => setTimeout(r, 1300));
  broker.broadcast('/evt/Android89a', JSON.stringify({ ts: '2026-12-10T08:27:14.442808' }));
  await new Promise(r => setTimeout(r, 100));

  snap = (await reqJson('GET', `/api/communication/status?id=${encodeURIComponent(sessionId)}&lease=mqtt-lease`)).data;
  const pubMapAfter = new Map((snap.devices[0].published || []).map(p => [p.name, p]));
  assert.equal(pubMapAfter.get('ts')?.value, '2026-12-10T08:27:14.442808');
  assert.equal(pubMapAfter.get('ts')?.quality, 'good');
  assert.equal(pubMapAfter.get('d/value/0')?.quality, 'good', 'd/value/0 must stay good (not stale) while MQTT is connected');
  assert.equal(pubMapAfter.get('d/Start/0')?.quality, 'good', 'd/Start/0 must stay good (not stale) while MQTT is connected');
  assert.equal(pubMapAfter.get('d/Stop/0')?.quality, 'good', 'd/Stop/0 must stay good (not stale) while MQTT is connected');
  assert.equal(snap.tags['MQTT.d_value_0']?.value, 2345, 'Partial heartbeat payload must not wipe registered MQTT tag');
  assert.equal(snap.tags['MQTT.d_value_0']?.quality, 'good', 'Registered MQTT tag must stay good (not bad/stale)');

  console.log('4. Executing MQTT Publish (2 consecutive publishes) and verifying live real-time echo...');
  const pub1 = await reqJson('POST', '/api/communication/mqtt-publish', {
    sessionId,
    lease: 'mqtt-lease',
    writeToken: snap.devices[0].writeToken,
    deviceId: 'mqtt_test_1',
    topic: '/evt/Android89a',
    message: JSON.stringify({ d: { value: [9999], Start: [true], Stop: [false] } }),
  });
  assert.equal(pub1.status, 200);
  assert.equal(pub1.data.ok, true);
  assert.ok(pub1.data.snapshot?.devices?.[0]?.writeToken, 'Publish response must return rotated writeToken');

  await new Promise(r => setTimeout(r, 100));
  snap = (await reqJson('GET', `/api/communication/status?id=${encodeURIComponent(sessionId)}&lease=mqtt-lease`)).data;
  const pubMapUpdated = new Map((snap.devices[0].published || []).map(p => [p.name, p]));
  assert.equal(pubMapUpdated.get('d/value/0')?.value, 9999);
  assert.equal(pubMapUpdated.get('d/Start/0')?.value, true);
  assert.equal(pubMapUpdated.get('d/value/0')?.quality, 'good');
  assert.equal(snap.tags['MQTT.d_value_0']?.value, 9999);

  // Immediately issue a 2nd publish using the rotated writeToken from pub1.data.snapshot
  const pub2 = await reqJson('POST', '/api/communication/mqtt-publish', {
    sessionId,
    lease: 'mqtt-lease',
    writeToken: pub1.data.snapshot.devices[0].writeToken,
    deviceId: 'mqtt_test_1',
    topic: '/evt/Android89a',
    message: JSON.stringify({ d: { value: [1234], Start: [false], Stop: [true] } }),
  });
  assert.equal(pub2.status, 200);

  await new Promise(r => setTimeout(r, 150));
  assert.equal(broker.receivedPublishes.length, 2);
  snap = (await reqJson('GET', `/api/communication/status?id=${encodeURIComponent(sessionId)}&lease=mqtt-lease`)).data;
  assert.equal(snap.tags['MQTT.d_value_0']?.value, 1234);

  await reqJson('POST', '/api/communication/disconnect', { sessionId, lease: 'mqtt-lease', deviceId: 'mqtt_test_1' });
  console.log('PASS: MQTT real-time telemetry, zero false stale, partial-payload preservation, and consecutive Publish all passed!');
} finally {
  await comm.close();
  apiServer.close();
  broker.server.close();
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
}
