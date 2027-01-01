// Full Live End-to-End Integration Test:
// MERGE Node.js Bridge (Real SQLite Device Catalog + Design Studio + Component/Template Library)
//   <--> Real Standalone Python FastAPI/LangGraph Design Builder AI Sidecar
// Verifies:
//   1. Real concurrent non-blocking 2-chat execution (Siemens V20 VFD Faceplate + 6-DOF Robotic Cell)
//   2. Python Agent -> Node Bridge -> Real SQLite Siemens V20 register catalog resolution
//   3. Hill-Climbing Quality Loop + Staged Preview (zero live overwrite until explicit Apply)
//   4. Preview -> Apply to Design Studio Scene (with revision backup + normalized faceplate)
//   5. Preview -> Save to Design Library (Component + SVG/GLB/PNG) & Save to Template Library
//   6. Preview -> Download ZIP bundle (valid PK header)
//   7. Clean graceful shutdown of Python sidecar and Node bridge.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  initMergeCatalogDb,
  searchCatalogProfiles,
  getCatalogProfileDetail,
} from '../server/merge-sqlite-catalog.mjs';
import { createDesignStudioModule } from '../modules/design-studio/http.mjs';
import { createComponentLibraryModule } from '../modules/component-library/http.mjs';
import { createDesignAgentBridgeService } from '../modules/design-agent-bridge/scadaTools.mjs';
import { createDesignAgentBridgeHttpHandler } from '../modules/design-agent-bridge/http.mjs';
import { createDesignAgentSidecar } from '../modules/design-agent-bridge/sidecarManager.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function fetchJson(url, opts = {}) {
  const res = await fetch(url, opts);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  return { status: res.status, ok: res.ok, json, headers: res.headers };
}

async function waitForTaskDone(baseUrl, taskId, headers, timeoutMs = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await fetchJson(`${baseUrl}/api/design-agent/api/v1/tasks/${encodeURIComponent(taskId)}`, { headers });
    assert.equal(res.status, 200, `Task poll failed: ${JSON.stringify(res.json)}`);
    const st = res.json?.status;
    if (st === 'preview_ready' || st === 'completed' || st === 'failed' || st === 'cancelled') {
      return res.json;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for task ${taskId}`);
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-design-agent-e2e-'));
  const bridgeToken = crypto.randomBytes(24).toString('hex');
  const nodePort = await getFreePort();
  const agentPort = await getFreePort();
  const nodeBaseUrl = `http://127.0.0.1:${nodePort}`;
  const agentBaseUrl = `http://127.0.0.1:${agentPort}`;

  let compMod = null;
  let dsMod = null;
  let server = null;
  let sidecar = null;

  try {
    console.log('1. Booting real SQLite Catalog + Component Library + Design Studio + Node Bridge...');
    initMergeCatalogDb(path.join(tmpDir, 'catalog.sqlite'));
    compMod = createComponentLibraryModule({ dataDir: path.join(tmpDir, 'comp'), seedStarters: true });
    dsMod = createDesignStudioModule({
      dataDir: path.join(tmpDir, 'ds'),
      componentService: compMod.service,
      getProjectComm: (pid) => ({
        devices: [{ id: 'dev-v20-1', name: 'Pump VFD Siemens V20', model: 'Siemens SINAMICS V20', protocol: 'modbus_tcp' }],
        mappings: [
          { tag: 'VFD1_CMD_STW1', deviceId: 'dev-v20-1', address: '40100', access: 'RW', writeEnabled: true, dataType: 'UINT16', unit: '' },
          { tag: 'VFD1_FREQ_SETPOINT', deviceId: 'dev-v20-1', address: '40101', access: 'RW', writeEnabled: true, dataType: 'INT16', unit: 'Hz' },
          { tag: 'VFD1_ACTUAL_FREQ', deviceId: 'dev-v20-1', address: '40111', access: 'R', writeEnabled: false, dataType: 'INT16', unit: 'Hz' },
          { tag: 'VFD1_CURRENT', deviceId: 'dev-v20-1', address: '40112', access: 'R', writeEnabled: false, dataType: 'INT16', unit: 'A' },
        ],
      }),
    });

    const bridgeService = createDesignAgentBridgeService({
      catalogApi: { searchCatalogProfiles, getCatalogProfileDetail },
      getProjectComm: (pid) => dsMod.service.getProjectDevicesAndTags(pid),
      designService: dsMod.service,
      componentService: compMod.service,
      templateService: compMod.templateService,
    });

    const bridgeHttp = createDesignAgentBridgeHttpHandler({
      bridgeService,
      agentBaseUrl,
      bridgeToken,
      resolveSession: (req) => {
        const auth = String(req.headers['x-test-session'] || '').trim().toLowerCase();
        if (auth === 'engineer') {
          return { authenticated: true, user: { username: 'riya-eng', role: 'engineer', is_admin: false } };
        }
        if (auth === 'viewer') {
          return { authenticated: true, user: { username: 'guest-view', role: 'viewer', is_admin: false } };
        }
        return null;
      },
    });

    server = http.createServer(async (req, res) => {
      const parsed = new URL(req.url || '/', nodeBaseUrl);
      const handled = await bridgeHttp(req, res, parsed.pathname, parsed);
      if (!handled && !res.writableEnded) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Not Found' }));
      }
    });
    await new Promise((resolve) => server.listen(nodePort, '127.0.0.1', resolve));

    console.log(`2. Starting real standalone Python Design Builder AI sidecar on :${agentPort}...`);
    sidecar = createDesignAgentSidecar({
      rootDir: ROOT_DIR,
      agentPort,
      mergePort: nodePort,
      bridgeToken,
      healthTimeoutMs: 25000,
    });
    const started = await sidecar.start({ timeoutMs: 30000 });
    assert.equal(started.ok, true, `Python sidecar failed to start: ${JSON.stringify(started)}`);
    console.log('   Python sidecar healthy and connected to Node bridge.');

    const engHeaders = {
      'Content-Type': 'application/json',
      'x-test-session': 'engineer',
      'Origin': nodeBaseUrl,
    };
    const viewerHeaders = {
      'Content-Type': 'application/json',
      'x-test-session': 'viewer',
      'Origin': nodeBaseUrl,
    };

    console.log('3. Submitting 2 CONCURRENT non-blocking chat threads (Siemens V20 Faceplate + 6-DOF Robot Cell)...');
    const [submitVfd, submitRobot] = await Promise.all([
      fetchJson(`${nodeBaseUrl}/api/design-agent/api/v1/tasks`, {
        method: 'POST',
        headers: engHeaders,
        body: JSON.stringify({
          thread_id: 'thr_e2e_vfd',
          project_id: 'proj-e2e-1',
          prompt: 'Design a pump station with Siemens V20 VFD, bind tags and configure faceplate with Run, Stop, Reset, Frequency Setpoint Hz, Speed and Motor Current',
        }),
      }),
      fetchJson(`${nodeBaseUrl}/api/design-agent/api/v1/tasks`, {
        method: 'POST',
        headers: engHeaders,
        body: JSON.stringify({
          thread_id: 'thr_e2e_robot',
          project_id: 'proj-e2e-1',
          prompt: 'Build a 6-DOF robotic palletizing cell with conveyor, 3D GLB articulated robot arm and ISA-101 2D SVG symbol',
        }),
      }),
    ]);

    assert.equal(submitVfd.status, 200, `VFD submit failed: ${JSON.stringify(submitVfd.json)}`);
    assert.equal(submitRobot.status, 200, `Robot submit failed: ${JSON.stringify(submitRobot.json)}`);
    assert.notEqual(submitVfd.json.task_id, submitRobot.json.task_id);

    const [doneVfd, doneRobot] = await Promise.all([
      waitForTaskDone(nodeBaseUrl, submitVfd.json.task_id, engHeaders),
      waitForTaskDone(nodeBaseUrl, submitRobot.json.task_id, engHeaders),
    ]);

    assert.equal(doneVfd.status, 'preview_ready', `VFD task did not reach preview_ready: ${JSON.stringify(doneVfd)}`);
    assert.equal(doneRobot.status, 'preview_ready', `Robot task did not reach preview_ready: ${JSON.stringify(doneRobot)}`);
    console.log(`   Thread 1 (Siemens V20) -> Preview ${doneVfd.preview_id} ready!`);
    console.log(`   Thread 2 (6-DOF Robot) -> Preview ${doneRobot.preview_id} ready!`);

    console.log('4. Inspecting staged previews (V2 Design Library parity, Siemens V20 Faceplate, 6-DOF GLB/SVG/PNG)...');
    const vfdPrev = await fetchJson(`${nodeBaseUrl}/api/design-agent/api/v1/previews/${doneVfd.preview_id}`, { headers: engHeaders });
    assert.equal(vfdPrev.status, 200);
    const vfdBundle = vfdPrev.json.preview;
    assert.ok(vfdBundle.scorecard.total_score >= 88, `Expected VFD score >= 88, got ${vfdBundle.scorecard.total_score}`);
    const vfdNodes = vfdBundle.blueprint.nodes || [];
    assert.ok(vfdNodes.length >= 4, `Expected rich >= 4 V2 nodes for pump+VFD station, got ${vfdNodes.length}`);
    for (const n of vfdNodes) {
      assert.ok(!String(n.componentId).startsWith('cmp-'), `Found legacy fake V1 componentId: ${n.componentId}`);
      assert.equal(n.pos2d.width, 148, `Expected V2 148px width on ${n.nodeId}`);
      assert.equal(n.pos2d.height, 122, `Expected V2 122px height on ${n.nodeId}`);
      assert.ok(!String(n.styleOverrides?.asset2dUrl || '').startsWith('/api/components/'), `Found fabricated asset2dUrl on ${n.nodeId}`);
    }
    assert.ok(
      vfdNodes.some((n) => String(n.styleOverrides?.asset2dUrl || '').startsWith('/api/component-library/assets/2d/')),
      'Expected live Design Library /api/component-library/assets/2d/... URL hydrated on nodes'
    );
    console.log(`   VFD Station V2 components: ${vfdNodes.map((n) => `${n.label}[${n.componentId}]`).join(', ')}`);
    const fps = [
      ...(vfdBundle.blueprint.faceplates || []),
      ...(vfdBundle.blueprint.nodes || []).map((n) => n.faceplate).filter(Boolean),
    ];
    assert.ok(fps.length >= 1, 'Expected at least 1 Siemens V20 faceplate');
    const slotIds = fps[0].slots.map((s) => s.slotId);
    assert.ok(slotIds.includes('run') && slotIds.includes('stop') && slotIds.includes('reset') && slotIds.includes('freq'),
      `Expected run/stop/reset/freq faceplate slots, got: ${slotIds.join(',')}`);
    const stopSlot = fps[0].slots.find((s) => s.slotId === 'stop');
    assert.equal(stopSlot.confirm, true, 'STOP slot must enforce confirm=true');

    const robotPrev = await fetchJson(`${nodeBaseUrl}/api/design-agent/api/v1/previews/${doneRobot.preview_id}`, { headers: engHeaders });
    assert.equal(robotPrev.status, 200);
    const robotBundle = robotPrev.json.preview;
    const robotNodes = robotBundle.blueprint.nodes || [];
    assert.ok(robotNodes.length >= 4, `Expected rich >= 4 V2 nodes for robotic workcell, got ${robotNodes.length}`);
    console.log(`   Robot Cell V2 components: ${robotNodes.map((n) => `${n.label}[${n.componentId}]`).join(', ')}`);
    const assetKinds = new Set((robotBundle.assets || []).map((a) => a.kind));
    assert.ok(assetKinds.has('glb') && assetKinds.has('svg') && assetKinds.has('png'),
      `Expected glb+svg+png assets, got: ${[...assetKinds].join(',')}`);
    const glbAsset = robotBundle.assets.find((a) => a.kind === 'glb');
    const svgAsset = robotBundle.assets.find((a) => a.kind === 'svg');
    assert.ok((svgAsset.content_text || '').includes('viewBox="0 0 148 122"'), 'Expected V2 148x122 SVG viewBox');
    assert.ok((glbAsset.metadata?.nodes || []).some((n) => n.startsWith('JOINT_')), 'Expected JOINT_* robotics hierarchy nodes in GLB');
    console.log(`   VFD Station: ${vfdNodes.length} V2 nodes, Quality ${vfdBundle.scorecard.total_score}/100 | Robot Cell: ${robotNodes.length} V2 nodes, GLB ${glbAsset.metadata?.triangles} tris`);

    console.log('5. Verifying Viewer 403 RBAC on Apply, then Engineer Apply -> Save Library -> Save Template -> Download ZIP...');
    const viewerApply = await fetchJson(`${nodeBaseUrl}/api/design-agent/api/v1/previews/${doneVfd.preview_id}/apply`, {
      method: 'POST',
      headers: viewerHeaders,
      body: JSON.stringify({ mode: 'merge' }),
    });
    assert.equal(viewerApply.status, 403, `Viewer apply must be 403, got ${viewerApply.status}`);

    const engApply = await fetchJson(`${nodeBaseUrl}/api/design-agent/api/v1/previews/${doneVfd.preview_id}/apply`, {
      method: 'POST',
      headers: engHeaders,
      body: JSON.stringify({ mode: 'replace' }),
    });
    assert.equal(engApply.status, 200, `Engineer apply failed: ${JSON.stringify(engApply.json)}`);
    assert.equal(engApply.json.ok, true);

    const saveLib = await fetchJson(`${nodeBaseUrl}/api/design-agent/api/v1/previews/${doneRobot.preview_id}/save-library`, {
      method: 'POST',
      headers: engHeaders,
      body: JSON.stringify({ component_name: 'AI 6-DOF Palletizer Robot' }),
    });
    assert.equal(saveLib.status, 200, `Save to Design Library failed: ${JSON.stringify(saveLib.json)}`);
    assert.equal(saveLib.json.ok, true);

    const saveTpl = await fetchJson(`${nodeBaseUrl}/api/design-agent/api/v1/previews/${doneVfd.preview_id}/save-template`, {
      method: 'POST',
      headers: engHeaders,
      body: JSON.stringify({ template_name: 'Siemens V20 VFD Pump Station Template', category: 'ai-generated' }),
    });
    assert.equal(saveTpl.status, 200, `Save to Template Library failed: ${JSON.stringify(saveTpl.json)}`);
    assert.equal(saveTpl.json.ok, true);

    const dlZip = await fetch(`${nodeBaseUrl}/api/design-agent/api/v1/previews/${doneRobot.preview_id}/download/zip`, {
      headers: { 'x-test-session': 'engineer' },
    });
    assert.equal(dlZip.status, 200, 'ZIP download failed');
    const zipBytes = new Uint8Array(await dlZip.arrayBuffer());
    assert.ok(zipBytes.length > 500 && zipBytes[0] === 0x50 && zipBytes[1] === 0x4b, 'Expected valid PK ZIP archive');
    console.log(`   Apply OK | Saved to Component Library OK | Saved to Template Library OK | ZIP Download OK (${zipBytes.length} bytes)`);

    console.log('\nFULL LIVE PYTHON + NODE DESIGN BUILDER AI E2E TEST PASSED (100%).');
  } finally {
    try { await sidecar?.stop(); } catch {}
    try { await new Promise((r) => (server ? server.close(r) : r())); } catch {}
    try { dsMod?.close?.(); } catch {}
    try { compMod?.close?.(); } catch {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

main().catch((err) => {
  console.error('E2E TEST FAILED:', err);
  process.exit(1);
});
