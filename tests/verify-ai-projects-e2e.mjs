// End-to-end verification of MERGE AI SCADA SYSTEM BUILDER AI Projects, Agent Settings, Device Config, Editable Register Tags, and Tag Limit Enforcement
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const PORT = 4798;
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = path.resolve('d:\\MERGE AI SCADA SYSTEM BUILDER');

async function waitForServer(timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BASE}/health`);
      if (res.ok) return true;
    } catch {}
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('Server did not start within timeout');
}

async function api(method, urlPath, body) {
  const res = await fetch(`${BASE}${urlPath}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, ok: res.ok, json, text };
}

const server = spawn(process.execPath, ['server.mjs'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT) },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let stderrBuf = '';
server.stderr.on('data', d => { stderrBuf += d.toString(); });

let createdProjectId = null;

try {
  await waitForServer();
  console.log('[1/10] Server booted cleanly on port', PORT);

  // 1. Verify separate SQLite DB file exists
  assert.ok(existsSync(path.join(ROOT, 'data', 'ngx-projects.sqlite')), 'data/ngx-projects.sqlite must exist separately from ngx3-state.sqlite');
  console.log('[2/10] Verified separate SQLite DB: data/ngx-projects.sqlite');

  // 2. Verify all new & edited frontend assets serve HTTP 200
  const assets = [
    '/',
    '/js/app.js',
    '/js/data.js',
    '/js/i18n.js',
    '/js/views-builder.js',
    '/js/view-merge-comm.js',
    '/js/view-existing-projects.js',
    '/js/view-agent-settings.js',
    '/js/view-device-config.js',
  ];
  for (const asset of assets) {
    const res = await fetch(`${BASE}${asset}`);
    assert.equal(res.status, 200, `Expected 200 for ${asset}, got ${res.status}`);
  }
  const html = await (await fetch(`${BASE}/`)).text();
  assert.ok(html.includes('id="view-existing-projects"'), 'index.html missing #view-existing-projects');
  assert.ok(html.includes('id="view-device-config"'), 'index.html missing #view-device-config');
  console.log('[3/10] All frontend assets & view panes served HTTP 200');

  // 3. Verify Agent Settings API (Ollama default + no key leakage)
  const agGet = await api('GET', '/api/agent-settings');
  assert.equal(agGet.status, 200);
  assert.equal(agGet.json.ok, true);
  assert.ok(['ollama', 'gemini', 'openai'].includes(agGet.json.settings.provider));
  assert.equal(agGet.json.settings.geminiApiKey, undefined, 'Must never leak API keys');
  assert.equal(agGet.json.settings.openaiApiKey, undefined, 'Must never leak API keys');
  console.log('[4/10] Agent Settings API verified:', agGet.json.settings.provider, agGet.json.settings.ollamaModel);

  // 4. Verify Catalog DB still intact
  const cat = await api('GET', '/api/v1/catalog/overview');
  assert.equal(cat.status, 200);
  assert.ok(cat.json.entries.length > 0, 'Catalog entries must be intact');
  const sampleProfileEntry = cat.json.entries.find(e => e.profileId && (e.pointCount || 0) >= 4 && /modbus/i.test(e.protocolName || e.protocolCode || ''));
  assert.ok(sampleProfileEntry, 'Need at least one Modbus catalog profile with >=4 points');
  console.log('[5/10] Catalog DB intact:', cat.json.summary.models, 'models,', cat.json.summary.registerPoints, 'points');

  // 5. Create real project in ngx-projects.sqlite with tag limit 3
  const created = await api('POST', '/api/projects', {
    name: 'E2E Verify Factory',
    type: 'Industrial',
    tagLimit: 3,
  });
  assert.equal(created.status, 201);
  createdProjectId = created.json.project.id;
  assert.equal(created.json.project.tagLimit, 3);

  // Rename + search/filter check
  const renamed = await api('PATCH', `/api/projects/${createdProjectId}`, {
    name: 'E2E Verify Factory Renamed',
    revision: created.json.project.revision,
  });
  assert.equal(renamed.status, 200);
  const listed = await api('GET', '/api/projects?q=Renamed&type=Industrial');
  assert.equal(listed.status, 200);
  assert.ok(listed.json.projects.some(p => p.id === createdProjectId));
  console.log('[6/10] Existing Projects CRUD + search/filter verified');

  // 6. Add 2 draft devices + 1 custom column in Device Config
  const dcAdd = await api('POST', `/api/device-config?project_id=${encodeURIComponent(createdProjectId)}`, {
    changes: [
      { action: 'create', values: { device_name: 'VFD-01', device_type: 'VFD' } },
      { action: 'create', values: { device_name: 'MTR-01', device_type: 'Energy Meter' } },
    ],
    column_changes: [
      { action: 'create', label: 'Panel Location' },
    ],
  });
  assert.equal(dcAdd.status, 200);
  assert.equal(dcAdd.json.devices.length, 2);
  assert.equal(dcAdd.json.custom_columns.length, 1);
  const dev1 = dcAdd.json.devices.find(d => d.device_name === 'VFD-01');
  const dev2 = dcAdd.json.devices.find(d => d.device_name === 'MTR-01');
  assert.equal(dev1.configuration_status, 'incomplete');
  assert.equal(dev1.brand, null);
  assert.equal(dev1.model, null);

  // Verify auto-synced into scoped P2 communication settings
  const commScope = `ai-proj:${createdProjectId}`;
  const commGet = await api('GET', `/api/communication/settings?scope=${encodeURIComponent(commScope)}`);
  assert.equal(commGet.status, 200);
  assert.equal(commGet.json.config.devices.length, 2);
  console.log('[7/10] Device Config draft devices + custom column synced to P2 Comm');

  // 7. Fetch profile points for Brand/Model selection
  const ptsRes = await api('GET', `/api/projects/${createdProjectId}/profile-points?profileId=${sampleProfileEntry.profileId}&deviceId=${encodeURIComponent(dev1.id)}`);
  assert.equal(ptsRes.status, 200);
  assert.ok(ptsRes.json.points.length >= 4);
  const p0 = ptsRes.json.points[0];
  const p1 = ptsRes.json.points[1];
  const p2 = ptsRes.json.points[2];
  const p3 = ptsRes.json.points[3];

  // 8. Save dev1 with 2 editable custom tag names -> must succeed & sync to Device Config
  const saveDev1 = await api('POST', `/api/projects/${createdProjectId}/save-device`, {
    device: {
      id: dev1.id,
      name: 'Main_VFD_01',
      deviceType: sampleProfileEntry.typeName,
      brand: sampleProfileEntry.brandName,
      model: sampleProfileEntry.modelName,
      modelId: sampleProfileEntry.modelId,
      profileId: sampleProfileEntry.profileId,
      protocol: 'modbus-tcp',
      host: '192.168.1.50',
      port: 502,
      unitId: 1,
      pollMs: 1000,
      timeoutMs: 3000,
      staleMs: 10000,
      enabled: true,
    },
    selectedPoints: [
      { pointId: p0.pointId, tagName: 'VFD1_Custom_Speed_Hz' },
      { pointId: p1.pointId, tagName: 'VFD1_Custom_Current_A' },
    ],
    replaceDeviceMappings: true,
  });
  assert.equal(saveDev1.status, 200, `saveDev1 failed: ${saveDev1.text}`);
  assert.equal(saveDev1.json.tagSummary.totalTags, 2);
  assert.equal(saveDev1.json.deviceConfig.device_name, 'Main_VFD_01');
  assert.equal(saveDev1.json.deviceConfig.brand, sampleProfileEntry.brandName);
  assert.equal(saveDev1.json.deviceConfig.model, sampleProfileEntry.modelName);
  assert.equal(saveDev1.json.deviceConfig.configuration_status, 'complete');

  // Verify editable tag names persisted on reload
  const ptsReload = await api('GET', `/api/projects/${createdProjectId}/profile-points?profileId=${sampleProfileEntry.profileId}&deviceId=${encodeURIComponent(dev1.id)}`);
  const savedP0 = ptsReload.json.points.find(p => p.pointId === p0.pointId);
  assert.equal(savedP0.alreadySaved, true);
  assert.equal(savedP0.tagName, 'VFD1_Custom_Speed_Hz');
  console.log('[8/10] Per-device save + editable tag names + Device Config auto-sync verified');

  // 9. Enforce Project-Wide Tag Limit (limit=3, dev1 has 2, trying 2 on dev2 -> must block with 400 TAG_LIMIT_EXCEEDED)
  const overflow = await api('POST', `/api/projects/${createdProjectId}/save-device`, {
    device: {
      id: dev2.id,
      name: 'Main_Meter_01',
      deviceType: sampleProfileEntry.typeName,
      brand: sampleProfileEntry.brandName,
      model: sampleProfileEntry.modelName,
      modelId: sampleProfileEntry.modelId,
      profileId: sampleProfileEntry.profileId,
      protocol: 'modbus-tcp',
      host: '192.168.1.51',
      port: 502,
      unitId: 2,
      pollMs: 1000,
      timeoutMs: 3000,
      staleMs: 10000,
      enabled: true,
    },
    selectedPoints: [
      { pointId: p2.pointId, tagName: 'MTR1_Volts' },
      { pointId: p3.pointId, tagName: 'MTR1_Amps' },
    ],
    replaceDeviceMappings: true,
  });
  assert.equal(overflow.status, 400);
  assert.equal(overflow.json.code, 'TAG_LIMIT_EXCEEDED');
  assert.equal(overflow.json.remaining, 1);

  // Increase limit to 10 -> now save dev2 succeeds!
  const incLim = await api('PUT', `/api/projects/${createdProjectId}/tag-limit`, { tagLimit: 10 });
  assert.equal(incLim.status, 200);
  assert.equal(incLim.json.tagLimit, 10);

  const saveDev2 = await api('POST', `/api/projects/${createdProjectId}/save-device`, {
    device: {
      id: dev2.id,
      name: 'Main_Meter_01',
      deviceType: sampleProfileEntry.typeName,
      brand: sampleProfileEntry.brandName,
      model: sampleProfileEntry.modelName,
      modelId: sampleProfileEntry.modelId,
      profileId: sampleProfileEntry.profileId,
      protocol: 'modbus-tcp',
      host: '192.168.1.51',
      port: 502,
      unitId: 2,
      pollMs: 1000,
      timeoutMs: 3000,
      staleMs: 10000,
      enabled: true,
    },
    selectedPoints: [
      { pointId: p2.pointId, tagName: 'MTR1_Volts' },
      { pointId: p3.pointId, tagName: 'MTR1_Amps' },
    ],
    replaceDeviceMappings: true,
  });
  assert.equal(saveDev2.status, 200);
  assert.equal(saveDev2.json.tagSummary.totalTags, 4);

  // Configure live session for ai-proj scope (physical live monitor readiness)
  const confRes = await api('POST', '/api/communication/configure', {
    scope: commScope,
    lease: 'verify-test',
    config: saveDev2.json.config,
  });
  assert.equal(confRes.status, 200, `configure failed: ${confRes.text}`);
  assert.equal(confRes.json.ok, true);
  console.log('[9/10] Tag Limit enforcement, limit increase, and Live Monitor configure verified');

  // 10. Clean up test project
  const delRes = await api('DELETE', `/api/projects/${createdProjectId}`);
  assert.equal(delRes.status, 200);
  createdProjectId = null;
  console.log('[10/10] Cleanup complete — ALL E2E CHECKS PASSED!');
} catch (err) {
  console.error('E2E VERIFICATION FAILED:', err);
  if (stderrBuf) console.error('Server stderr:\n', stderrBuf);
  if (createdProjectId) {
    try { await api('DELETE', `/api/projects/${createdProjectId}`); } catch {}
  }
  process.exitCode = 1;
} finally {
  server.kill();
}
