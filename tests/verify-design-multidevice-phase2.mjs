// Automated verification suite for Design Studio Phase 2 Backend:
// - Multi-device nodes (deviceIds + legacy deviceId backward compat + DB migration + revision rollback)
// - Project feature view-mode enforcement (2d / 3d / both -> VIEW_MODE_DISABLED_BY_FEATURE)
// - Scenario 1 blank-project auto-enable on tag binding
// - Device connection completeness diagnostics & GET /project/:projectId/comm
// - Host-injected registry.mjs wiring via featureProjectStore

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  MAX_DEVICES_PER_NODE,
  isDeviceConnectionComplete,
  normalizeDeviceIds,
  normalizeFeatureViewMode,
  resolveAllowedStudioViewModes,
} from '../modules/design-studio/domain/contracts.mjs';
import {
  computeAutoBindings,
  validateBindingInput,
  validateNodeInput,
} from '../modules/design-studio/domain/validators.mjs';
import { createDesignDb } from '../modules/design-studio/repository/designDb.mjs';
import { createDesignRepository } from '../modules/design-studio/repository/designRepository.mjs';
import { createDesignStudioModule } from '../modules/design-studio/http.mjs';
import { createModularRuntime } from '../modules/_core/registry.mjs';

async function httpJson(baseUrl, reqPath, { method = 'GET', body, headers = {} } = {}) {
  const init = {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
  };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
  }
  const res = await fetch(`${baseUrl}${reqPath}`, init);
  const data = await res.json();
  return { status: res.status, data };
}

function startHttpServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      try {
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        const handled = await handler(req, res, url.pathname, url);
        if (!handled && !res.writableEnded) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Not found' }));
        }
      } catch (err) {
        if (!res.writableEnded) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: err?.message || 'Server error' }));
        }
      }
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

async function run() {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'ngx-design-phase2-test-'));
  let runtime = null;
  let runtimeHttp = null;
  let modHttp = null;
  let dsMod = null;

  try {
    // -----------------------------------------------------------------------
    // 1. Pure domain contracts
    // -----------------------------------------------------------------------
    console.log('1. Testing pure domain helpers (contracts.mjs)...');
    assert.equal(MAX_DEVICES_PER_NODE, 32);

    assert.equal(normalizeFeatureViewMode('2d'), '2d');
    assert.equal(normalizeFeatureViewMode(' 3D '), '3d');
    assert.equal(normalizeFeatureViewMode('both'), 'both');
    assert.equal(normalizeFeatureViewMode('split'), 'both');
    assert.equal(normalizeFeatureViewMode('2d+3d'), 'both');
    assert.equal(normalizeFeatureViewMode('2d_3d'), 'both');
    assert.equal(normalizeFeatureViewMode('invalid', '2d'), '2d');
    assert.equal(normalizeFeatureViewMode(null), 'both');

    assert.deepEqual(resolveAllowedStudioViewModes('2d'), {
      featureViewMode: '2d',
      allow2d: true,
      allow3d: false,
      allowSplit: false,
      defaultSceneMode: '2d',
    });
    assert.deepEqual(resolveAllowedStudioViewModes('3d'), {
      featureViewMode: '3d',
      allow2d: false,
      allow3d: true,
      allowSplit: false,
      defaultSceneMode: '3d',
    });
    assert.deepEqual(resolveAllowedStudioViewModes('both'), {
      featureViewMode: 'both',
      allow2d: true,
      allow3d: true,
      allowSplit: true,
      defaultSceneMode: 'split',
    });
    assert.deepEqual(resolveAllowedStudioViewModes('split'), {
      featureViewMode: 'both',
      allow2d: true,
      allow3d: true,
      allowSplit: true,
      defaultSceneMode: 'split',
    });

    // normalizeDeviceIds
    assert.deepEqual(normalizeDeviceIds([' dev-1 ', 'dev-2', 'dev-1', '', '  ', 'dev-3']), ['dev-1', 'dev-2', 'dev-3']);
    assert.deepEqual(normalizeDeviceIds(null, 'dev-fallback'), ['dev-fallback']);
    assert.deepEqual(normalizeDeviceIds(['dev-2', 'dev-3'], 'dev-1'), ['dev-2', 'dev-3', 'dev-1']);
    assert.deepEqual(normalizeDeviceIds([], 'dev-1'), ['dev-1']);
    assert.deepEqual(normalizeDeviceIds([], null), []);
    const overCap = Array.from({ length: 40 }, (_, i) => `dev-${i + 1}`);
    assert.equal(normalizeDeviceIds(overCap).length, MAX_DEVICES_PER_NODE);

    // isDeviceConnectionComplete
    assert.equal(isDeviceConnectionComplete(null), false);
    assert.equal(isDeviceConnectionComplete({ id: 'd0' }), false);
    assert.equal(isDeviceConnectionComplete({ id: 'd1', protocol: 'modbus-tcp', host: '192.168.1.10', port: 502 }), true);
    assert.equal(isDeviceConnectionComplete({ id: 'd2', protocol: 'modbus-tcp', host: '', port: 502 }), false);
    assert.equal(isDeviceConnectionComplete({ id: 'd3', protocol: 'modbus-tcp', host: '192.168.1.10', port: 0 }), false);
    assert.equal(isDeviceConnectionComplete({ id: 'd4', protocol: 'modbus-tcp', host: '192.168.1.10', port: 70000 }), false);
    assert.equal(isDeviceConnectionComplete({ id: 'd5', protocol: 'modbus-tcp', host: '192.168.1.10', port: 'bad' }), false);
    assert.equal(isDeviceConnectionComplete({ id: 'd6', protocol: 'modbus-rtu', comPort: 'COM3' }), true);
    assert.equal(isDeviceConnectionComplete({ id: 'd7', protocol: 'modbus-rtu', serialPath: '/dev/ttyUSB0' }), true);
    assert.equal(isDeviceConnectionComplete({ id: 'd8', protocol: 'modbus-rtu' }), false);
    assert.equal(isDeviceConnectionComplete({ id: 'd9', protocol: 'opcua', endpointUrl: 'opc.tcp://10.0.0.5:4840' }), true);
    assert.equal(isDeviceConnectionComplete({ id: 'd10', protocol: 'opcua', host: '10.0.0.5', port: 4840 }), true);
    assert.equal(isDeviceConnectionComplete({ id: 'd11', protocol: 'opcua' }), false);

    // -----------------------------------------------------------------------
    // 2. Pure validators (validateNodeInput, validateBindingInput, computeAutoBindings)
    // -----------------------------------------------------------------------
    console.log('2. Testing pure validators (validators.mjs)...');
    {
      const resMulti = validateNodeInput({
        componentId: 'pump-centrifugal',
        deviceIds: ['dev-a', 'dev-b', 'dev-a', 'dev-c'],
      });
      assert.equal(resMulti.ok, true);
      assert.deepEqual(resMulti.value.deviceIds, ['dev-a', 'dev-b', 'dev-c']);
      assert.equal(resMulti.value.deviceId, 'dev-a');

      // Non-array deviceIds -> validation error (400)
      const resBadType = validateNodeInput({
        componentId: 'pump-centrifugal',
        deviceIds: 'dev-a',
      });
      assert.equal(resBadType.ok, false);
      assert.equal(resBadType.errors[0].code, 'INVALID_DEVICE_IDS');

      // Exceeds MAX_DEVICES_PER_NODE -> validation error (400)
      const resTooMany = validateNodeInput({
        componentId: 'pump-centrifugal',
        deviceIds: Array.from({ length: MAX_DEVICES_PER_NODE + 1 }, (_, i) => `dev-${i}`),
      });
      assert.equal(resTooMany.ok, false);
      assert.equal(resTooMany.errors[0].code, 'MAX_DEVICES_PER_NODE_EXCEEDED');

      // Legacy single deviceId update
      const resLegacy = validateNodeInput({ deviceId: 'dev-only' }, { partial: true });
      assert.equal(resLegacy.ok, true);
      assert.equal(resLegacy.value.deviceId, 'dev-only');
      assert.deepEqual(resLegacy.value.deviceIds, ['dev-only']);

      const resLegacyClear = validateNodeInput({ deviceId: null }, { partial: true });
      assert.equal(resLegacyClear.ok, true);
      assert.equal(resLegacyClear.value.deviceId, null);
      assert.deepEqual(resLegacyClear.value.deviceIds, []);

      // Partial update touching neither preserves existing
      const resPreserve = validateNodeInput(
        { label: 'Renamed Pump' },
        { partial: true, existing: { nodeId: 'n1', deviceId: 'dev-a', deviceIds: ['dev-a', 'dev-b'] } }
      );
      assert.equal(resPreserve.ok, true);
      assert.equal(resPreserve.value.deviceId, 'dev-a');
      assert.deepEqual(resPreserve.value.deviceIds, ['dev-a', 'dev-b']);

      // Binding config preserves pinToCanvas (boolean) and deviceId (string)
      const bindRes = validateBindingInput({
        nodeId: 'n1',
        roleKey: 'rpm',
        tagKey: 'PMP1_RPM',
        behaviorType: 'value_badge',
        config: { pinToCanvas: 1, deviceId: ' dev-meter-2 ', unit: 'RPM' },
      });
      assert.equal(bindRes.ok, true);
      assert.equal(bindRes.value.config.pinToCanvas, true);
      assert.equal(bindRes.value.config.deviceId, 'dev-meter-2');
      assert.equal(bindRes.value.config.unit, 'RPM');

      // Multi-device computeAutoBindings across 3 devices
      const autoMulti = computeAutoBindings({
        node: { nodeId: 'n-skid', componentId: 'pump-centrifugal', deviceIds: ['dev-1', 'dev-2', 'dev-3'] },
        mappings: [
          { id: 'm1', deviceId: 'dev-1', tag: 'SKID_RUN', type: 'boolean', access: 'read' },
          { id: 'm2', deviceId: 'dev-2', tag: 'SKID_RPM', type: 'float32', access: 'read', unit: 'RPM' },
          { id: 'm3', deviceId: 'dev-3', tag: 'SKID_FAULT', type: 'boolean', access: 'read' },
          { id: 'm4', deviceId: 'dev-other', tag: 'OTHER_RUN', type: 'boolean', access: 'read' },
        ],
        tagContracts: [
          { roleKey: 'run_status', dataType: 'boolean', access: 'read', matchPatterns: ['RUN'], behaviorType: 'color_state' },
          { roleKey: 'rpm', dataType: 'number', access: 'read', matchPatterns: ['RPM'], behaviorType: 'rotate_rpm' },
          { roleKey: 'fault', dataType: 'boolean', access: 'read', matchPatterns: ['FAULT'], behaviorType: 'alarm_blink' },
        ],
      });
      assert.equal(autoMulti.bindings.length, 3);
      assert.equal(autoMulti.bindings.find((b) => b.roleKey === 'run_status').tagKey, 'SKID_RUN');
      assert.equal(autoMulti.bindings.find((b) => b.roleKey === 'rpm').tagKey, 'SKID_RPM');
      assert.equal(autoMulti.bindings.find((b) => b.roleKey === 'fault').tagKey, 'SKID_FAULT');
    }

    // -----------------------------------------------------------------------
    // 3. Idempotent SQLite migration on legacy DB without device_ids_json
    // -----------------------------------------------------------------------
    console.log('3. Testing idempotent SQLite migration on legacy DB...');
    {
      const legacyDbPath = path.join(tmpDir, 'legacy-designs.sqlite');
      const rawDb = new DatabaseSync(legacyDbPath);
      rawDb.exec(`
        CREATE TABLE design_scenes (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          name TEXT NOT NULL,
          isa_profile TEXT NOT NULL DEFAULT 'isa101_high_perf',
          grid_config_json TEXT NOT NULL DEFAULT '{}',
          active_revision INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE scene_nodes (
          node_id TEXT PRIMARY KEY,
          scene_id TEXT NOT NULL,
          component_id TEXT NOT NULL,
          device_id TEXT,
          layer_id TEXT,
          label TEXT NOT NULL DEFAULT '',
          pos2d_json TEXT NOT NULL DEFAULT '{}',
          transform3d_json TEXT NOT NULL DEFAULT '{}',
          style_overrides_json TEXT NOT NULL DEFAULT '{}',
          locked INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO design_scenes (id, project_id, name, created_at, updated_at)
        VALUES ('scene-legacy', 'proj-legacy', 'Legacy Scene', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
        INSERT INTO scene_nodes (node_id, scene_id, component_id, device_id, label, created_at, updated_at)
        VALUES ('node-legacy', 'scene-legacy', 'pump-1', 'plc-legacy-1', 'Old Pump', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
      `);
      rawDb.close();

      const migratedDb1 = createDesignDb({ dbPath: legacyDbPath });
      const repo1 = createDesignRepository(migratedDb1);
      const node1 = repo1.getNode('scene-legacy', 'node-legacy');
      assert.equal(node1.deviceId, 'plc-legacy-1');
      assert.deepEqual(node1.deviceIds, ['plc-legacy-1']);
      migratedDb1.close();

      // Re-open to verify migration is idempotent
      const migratedDb2 = createDesignDb({ dbPath: legacyDbPath });
      const repo2 = createDesignRepository(migratedDb2);
      const node2 = repo2.getNode('scene-legacy', 'node-legacy');
      assert.equal(node2.deviceId, 'plc-legacy-1');
      assert.deepEqual(node2.deviceIds, ['plc-legacy-1']);
      migratedDb2.close();
    }

    // -----------------------------------------------------------------------
    // 4. Multi-device CRUD, revision rollback, feature-mode enforcement & Scenario 1 auto-enable via HTTP
    // -----------------------------------------------------------------------
    console.log('4. Testing Design Studio HTTP endpoints, multi-device CRUD, revision rollback & feature-mode...');
    {
      const featureStateByProject = new Map();
      const saveFeatureCalls = [];

      const commFixtures = {
        devices: [
          { id: 'dev-plc-1', name: 'Main PLC', protocol: 'modbus-tcp', host: '192.168.10.10', port: 502 },
          { id: 'dev-meter-2', name: 'Power Meter', protocol: 'modbus-rtu', comPort: 'COM4' },
          { id: 'dev-sensor-3', name: 'Unconfigured Sensor', protocol: 'modbus-tcp', host: '', port: 502 },
          { id: 'dev-opc-4', name: 'OPC-UA Gateway', protocol: 'opcua', endpointUrl: 'opc.tcp://10.0.0.8:4840' },
        ],
        mappings: [
          { id: 'm-run', deviceId: 'dev-plc-1', tag: 'PMP_RUN', type: 'boolean', access: 'read' },
          { id: 'm-kw', deviceId: 'dev-meter-2', tag: 'MTR_RPM', type: 'float32', access: 'read', unit: 'RPM' },
          { id: 'm-flt', deviceId: 'dev-sensor-3', tag: 'SNS_FAULT', type: 'boolean', access: 'read' },
        ],
      };

      dsMod = createDesignStudioModule({
        dataDir: path.join(tmpDir, 'ds-http'),
        getProjectComm: () => commFixtures,
        getProjectFeatureConfig: (projectId) => {
          const st = featureStateByProject.get(projectId);
          if (!st) return { configured: false, enabled: false, viewMode: 'both', configRevision: 0 };
          return { ...st };
        },
        saveDesignFeatureMode: (projectId, { enabled, viewMode, actor }) => {
          const prev = featureStateByProject.get(projectId);
          const next = {
            configured: true,
            enabled: Boolean(enabled),
            viewMode,
            configRevision: (prev?.configRevision || 0) + 1,
          };
          featureStateByProject.set(projectId, next);
          saveFeatureCalls.push({ projectId, enabled: next.enabled, viewMode, actor });
          return next;
        },
      });

      modHttp = await startHttpServer((req, res, pathname, url) => dsMod.handleHttp(req, res, pathname, url));
      const base = modHttp.baseUrl;

      // 4a. GET /project/:id/comm enriches devices with needsConnectionSetup & configurationStatus
      const commRes = await httpJson(base, '/project/proj-blank/comm');
      assert.equal(commRes.status, 200);
      assert.equal(commRes.data.ok, true);
      assert.equal(commRes.data.designFeature.enabled, false);
      assert.equal(commRes.data.designFeature.capabilities.allowSplit, true);
      const devById = Object.fromEntries(commRes.data.devices.map((d) => [d.id, d]));
      assert.equal(devById['dev-plc-1'].needsConnectionSetup, false);
      assert.equal(devById['dev-plc-1'].configurationStatus, 'complete');
      assert.equal(devById['dev-meter-2'].needsConnectionSetup, false);
      assert.equal(devById['dev-meter-2'].configurationStatus, 'complete');
      assert.equal(devById['dev-sensor-3'].needsConnectionSetup, true);
      assert.equal(devById['dev-sensor-3'].configurationStatus, 'incomplete');
      assert.equal(devById['dev-opc-4'].needsConnectionSetup, false);
      assert.equal(devById['dev-opc-4'].configurationStatus, 'complete');

      // 4b. Scenario 1: Blank project (design-studio disabled) -> create scene + create node with 3 devices + bind -> auto-enables design-studio!
      const sceneRes = await httpJson(base, '/project/proj-blank/scene');
      assert.equal(sceneRes.status, 200);
      assert.equal(sceneRes.data.designFeature.enabled, false);
      const sceneId = sceneRes.data.scene.id;

      const addNodeRes = await httpJson(base, `/scenes/${sceneId}/nodes`, {
        method: 'POST',
        headers: { 'x-scada-role': 'engineer' },
        body: {
          nodeId: 'node-multi-1',
          componentId: 'pump-centrifugal',
          label: 'Multi-Device Skid',
          deviceIds: ['dev-plc-1', 'dev-meter-2', 'dev-sensor-3'],
        },
      });
      assert.equal(addNodeRes.status, 201);
      assert.equal(addNodeRes.data.node.deviceId, 'dev-plc-1');
      assert.deepEqual(addNodeRes.data.node.deviceIds, ['dev-plc-1', 'dev-meter-2', 'dev-sensor-3']);

      // Partial update touching only label preserves deviceIds
      const patchNodeRes = await httpJson(base, `/scenes/${sceneId}/nodes/node-multi-1`, {
        method: 'PATCH',
        headers: { 'x-scada-role': 'engineer' },
        body: { label: 'Multi-Device Skid v2' },
      });
      assert.equal(patchNodeRes.status, 200);
      assert.equal(patchNodeRes.data.node.deviceId, 'dev-plc-1');
      assert.deepEqual(patchNodeRes.data.node.deviceIds, ['dev-plc-1', 'dev-meter-2', 'dev-sensor-3']);

      // Save revision with 3 devices, mutate to 1 device, rollback -> verify 3 devices restored
      const saveRevRes = await httpJson(base, `/scenes/${sceneId}/revisions`, {
        method: 'POST',
        headers: { 'x-scada-role': 'engineer' },
        body: { comment: '3 devices linked' },
      });
      assert.equal(saveRevRes.status, 201);
      const savedRevNum = saveRevRes.data.revision.revisionNumber;

      const mutateSingleRes = await httpJson(base, `/scenes/${sceneId}/nodes/node-multi-1`, {
        method: 'PATCH',
        headers: { 'x-scada-role': 'engineer' },
        body: { deviceId: 'dev-opc-4' },
      });
      assert.equal(mutateSingleRes.status, 200);
      assert.equal(mutateSingleRes.data.node.deviceId, 'dev-opc-4');
      assert.deepEqual(mutateSingleRes.data.node.deviceIds, ['dev-opc-4']);

      const rollbackRes = await httpJson(base, `/scenes/${sceneId}/revisions/${savedRevNum}/rollback`, {
        method: 'POST',
        headers: { 'x-scada-role': 'engineer' },
        body: {},
      });
      assert.equal(rollbackRes.status, 200);
      const restoredNode = rollbackRes.data.scene.nodes.find((n) => n.nodeId === 'node-multi-1');
      assert.equal(restoredNode.deviceId, 'dev-plc-1');
      assert.deepEqual(restoredNode.deviceIds, ['dev-plc-1', 'dev-meter-2', 'dev-sensor-3']);

      // Toggle scene viewport to '2d' while placing equipment on a blank project (enabled: false)
      // Fix #6: binding the first tag must still auto-enable with 'both' (NOT lock out 3D/Split)
      const toggle2dBeforeBind = await httpJson(base, `/scenes/${sceneId}`, {
        method: 'PUT',
        headers: { 'x-scada-role': 'engineer' },
        body: { viewMode: '2d' },
      });
      assert.equal(toggle2dBeforeBind.status, 200);
      assert.equal(toggle2dBeforeBind.data.scene.viewMode, '2d');

      // Bind a tag on blank project -> Scenario 1 auto-enables design-studio with 'both'!
      assert.equal(saveFeatureCalls.length, 0);
      const bindRes = await httpJson(base, `/scenes/${sceneId}/nodes/node-multi-1/bindings`, {
        method: 'POST',
        headers: { 'x-scada-role': 'engineer', 'x-user-actor': 'alice' },
        body: {
          roleKey: 'run_status',
          tagKey: 'PMP_RUN',
          behaviorType: 'color_state',
          config: { pinToCanvas: true, deviceId: 'dev-plc-1' },
        },
      });
      assert.equal(bindRes.status, 201);
      assert.equal(bindRes.data.binding.config.pinToCanvas, true);
      assert.equal(bindRes.data.binding.config.deviceId, 'dev-plc-1');
      assert.equal(saveFeatureCalls.length, 1, 'Scenario 1 should auto-invoke saveDesignFeatureMode on first bind');
      assert.equal(saveFeatureCalls[0].enabled, true);
      assert.equal(saveFeatureCalls[0].viewMode, 'both');

      // Confirm 3D/Split are NOT locked out after auto-enable even though viewport was '2d'
      const switch3dAfterAutoEnable = await httpJson(base, `/scenes/${sceneId}`, {
        method: 'PUT',
        headers: { 'x-scada-role': 'engineer' },
        body: { viewMode: '3d' },
      });
      assert.equal(switch3dAfterAutoEnable.status, 200);
      assert.equal(switch3dAfterAutoEnable.data.scene.viewMode, '3d');

      // Fix #6 edge case: if a narrower mode ('2d') was explicitly configured while disabled, preserve it on auto-enable
      featureStateByProject.set('proj-blank-narrow', {
        configured: true,
        enabled: false,
        viewMode: '2d',
        configRevision: 1,
      });
      const narrowSceneRes = await httpJson(base, '/project/proj-blank-narrow/scene');
      assert.equal(narrowSceneRes.status, 200);
      const narrowSceneId = narrowSceneRes.data.scene.id;
      const narrowNodeRes = await httpJson(base, `/scenes/${narrowSceneId}/nodes`, {
        method: 'POST',
        headers: { 'x-scada-role': 'engineer' },
        body: { nodeId: 'node-narrow-1', componentId: 'pump-centrifugal', deviceId: 'dev-plc-1' },
      });
      assert.equal(narrowNodeRes.status, 201);
      const narrowBindRes = await httpJson(base, `/scenes/${narrowSceneId}/nodes/node-narrow-1/bindings`, {
        method: 'POST',
        headers: { 'x-scada-role': 'engineer' },
        body: { roleKey: 'run_status', tagKey: 'PMP_RUN', behaviorType: 'color_state' },
      });
      assert.equal(narrowBindRes.status, 201);
      assert.equal(saveFeatureCalls.length, 2);
      assert.equal(saveFeatureCalls[1].projectId, 'proj-blank-narrow');
      assert.equal(saveFeatureCalls[1].enabled, true);
      assert.equal(saveFeatureCalls[1].viewMode, '2d');

      // Subsequent bind should NOT redundantly re-save when already enabled
      const bind2Res = await httpJson(base, `/scenes/${sceneId}/nodes/node-multi-1/bindings`, {
        method: 'POST',
        headers: { 'x-scada-role': 'engineer' },
        body: {
          roleKey: 'rpm',
          tagKey: 'MTR_RPM',
          behaviorType: 'value_badge',
          config: { pinToCanvas: false, deviceId: 'dev-meter-2' },
        },
      });
      assert.equal(bind2Res.status, 201);
      assert.equal(saveFeatureCalls.length, 2);

      // 4c. Feature-mode enforcement via PUT /project/:id/feature-mode
      // Viewer cannot change feature-mode (403)
      const viewerModeRes = await httpJson(base, '/project/proj-blank/feature-mode', {
        method: 'PUT',
        headers: { 'x-scada-role': 'viewer' },
        body: { enabled: true, viewMode: '2d' },
      });
      assert.equal(viewerModeRes.status, 403);

      // Set feature-mode to '2d' -> scene viewMode coerced to '2d'
      const set2dRes = await httpJson(base, '/project/proj-blank/feature-mode', {
        method: 'PUT',
        headers: { 'x-scada-role': 'engineer' },
        body: { enabled: true, viewMode: '2d' },
      });
      assert.equal(set2dRes.status, 200);
      assert.equal(set2dRes.data.ok, true);
      assert.equal(set2dRes.data.designFeature.viewMode, '2d');
      assert.equal(set2dRes.data.designFeature.capabilities.allow2d, true);
      assert.equal(set2dRes.data.designFeature.capabilities.allow3d, false);
      assert.equal(set2dRes.data.designFeature.capabilities.allowSplit, false);
      assert.equal(set2dRes.data.scene.viewMode, '2d');

      // Trying to set scene to '3d' or 'split' while feature-mode is '2d' -> 400 VIEW_MODE_DISABLED_BY_FEATURE
      const bad3dRes = await httpJson(base, `/scenes/${sceneId}`, {
        method: 'PUT',
        headers: { 'x-scada-role': 'engineer' },
        body: { viewMode: '3d' },
      });
      assert.equal(bad3dRes.status, 400);
      assert.equal(bad3dRes.data.code, 'VIEW_MODE_DISABLED_BY_FEATURE');

      const badSplitRes = await httpJson(base, `/scenes/${sceneId}`, {
        method: 'PUT',
        headers: { 'x-scada-role': 'engineer' },
        body: { viewMode: 'split' },
      });
      assert.equal(badSplitRes.status, 400);
      assert.equal(badSplitRes.data.code, 'VIEW_MODE_DISABLED_BY_FEATURE');

      // Set feature-mode to '3d' -> scene viewMode coerced to '3d', '2d' rejected
      const set3dRes = await httpJson(base, '/project/proj-blank/feature-mode', {
        method: 'PUT',
        headers: { 'x-scada-role': 'admin' },
        body: { enabled: true, viewMode: '3d' },
      });
      assert.equal(set3dRes.status, 200);
      assert.equal(set3dRes.data.scene.viewMode, '3d');

      const bad2dRes = await httpJson(base, `/scenes/${sceneId}`, {
        method: 'PUT',
        headers: { 'x-scada-role': 'engineer' },
        body: { viewMode: '2d' },
      });
      assert.equal(bad2dRes.status, 400);
      assert.equal(bad2dRes.data.code, 'VIEW_MODE_DISABLED_BY_FEATURE');

      // Set feature-mode to 'both' -> '2d', '3d', 'split' all permitted
      const setBothRes = await httpJson(base, '/project/proj-blank/feature-mode', {
        method: 'PUT',
        headers: { 'x-scada-role': 'engineer' },
        body: { enabled: true, viewMode: 'both' },
      });
      assert.equal(setBothRes.status, 200);
      const okSplitRes = await httpJson(base, `/scenes/${sceneId}`, {
        method: 'PUT',
        headers: { 'x-scada-role': 'engineer' },
        body: { viewMode: 'split' },
      });
      assert.equal(okSplitRes.status, 200);
      assert.equal(okSplitRes.data.scene.viewMode, 'split');

      // 4d. Multi-device autoBindNode across 3 linked devices
      const autoRes = await httpJson(base, `/scenes/${sceneId}/nodes/node-multi-1/auto-bind`, {
        method: 'POST',
        headers: { 'x-scada-role': 'engineer' },
        body: {
          replaceExisting: true,
          tagContracts: [
            { roleKey: 'run_status', dataType: 'boolean', access: 'read', matchPatterns: ['RUN'], behaviorType: 'color_state' },
            { roleKey: 'rpm', dataType: 'number', access: 'read', matchPatterns: ['RPM'], behaviorType: 'rotate_rpm' },
            { roleKey: 'fault', dataType: 'boolean', access: 'read', matchPatterns: ['FAULT'], behaviorType: 'alarm_blink' },
          ],
        },
      });
      assert.equal(autoRes.status, 200);
      assert.equal(autoRes.data.count, 3);
      assert.deepEqual(autoRes.data.deviceIds, ['dev-plc-1', 'dev-meter-2', 'dev-sensor-3']);

      // 4e. Fix #7: applyBlueprint enforces enabled project feature viewMode (coercing disallowed modes)
      const restrict2dRes = await httpJson(base, '/project/proj-blank/feature-mode', {
        method: 'PUT',
        headers: { 'x-scada-role': 'engineer' },
        body: { enabled: true, viewMode: '2d' },
      });
      assert.equal(restrict2dRes.status, 200);
      assert.equal(restrict2dRes.data.scene.viewMode, '2d');

      const bp3dUnder2dRes = await httpJson(base, `/scenes/${sceneId}/apply-blueprint`, {
        method: 'POST',
        headers: { 'x-scada-role': 'engineer' },
        body: {
          mode: 'merge',
          blueprint: {
            viewMode: '3d',
            nodes: [],
          },
        },
      });
      assert.equal(bp3dUnder2dRes.status, 200);
      assert.equal(
        bp3dUnder2dRes.data.scene.viewMode,
        '2d',
        'applyBlueprint should coerce disallowed 3d viewMode to feature defaultSceneMode (2d)'
      );

      const restrict3dRes = await httpJson(base, '/project/proj-blank/feature-mode', {
        method: 'PUT',
        headers: { 'x-scada-role': 'engineer' },
        body: { enabled: true, viewMode: '3d' },
      });
      assert.equal(restrict3dRes.status, 200);
      assert.equal(restrict3dRes.data.scene.viewMode, '3d');

      const bp2dUnder3dRes = await httpJson(base, `/scenes/${sceneId}/apply-blueprint`, {
        method: 'POST',
        headers: { 'x-scada-role': 'engineer' },
        body: {
          mode: 'merge',
          blueprint: {
            viewMode: '2d',
            nodes: [],
          },
        },
      });
      assert.equal(bp2dUnder3dRes.status, 200);
      assert.equal(
        bp2dUnder3dRes.data.scene.viewMode,
        '3d',
        'applyBlueprint should coerce disallowed 2d viewMode to feature defaultSceneMode (3d)'
      );

      const allowBothRes = await httpJson(base, '/project/proj-blank/feature-mode', {
        method: 'PUT',
        headers: { 'x-scada-role': 'engineer' },
        body: { enabled: true, viewMode: 'both' },
      });
      assert.equal(allowBothRes.status, 200);

      const bpSplitUnderBothRes = await httpJson(base, `/scenes/${sceneId}/apply-blueprint`, {
        method: 'POST',
        headers: { 'x-scada-role': 'engineer' },
        body: {
          mode: 'merge',
          blueprint: {
            viewMode: 'split',
            nodes: [],
          },
        },
      });
      assert.equal(bpSplitUnderBothRes.status, 200);
      assert.equal(bpSplitUnderBothRes.data.scene.viewMode, 'split');
    }

    // -----------------------------------------------------------------------
    // 5. Full registry.mjs integration with featureProjectStore
    // -----------------------------------------------------------------------
    console.log('5. Testing registry.mjs host-injected featureProjectStore wiring...');
    {
      runtime = await createModularRuntime({
        dataDir: path.join(tmpDir, 'runtime-reg'),
        mode: 'builder',
        enablePgRuntime: false,
        getProjectComm: () => ({
          devices: [
            { id: 'dev-1', name: 'PLC 1', protocol: 'modbus-tcp', host: '10.1.1.1', port: 502 },
            { id: 'dev-2', name: 'Draft PLC', protocol: 'modbus-tcp' },
          ],
          mappings: [
            { id: 't1', deviceId: 'dev-1', tag: 'VALVE_OPEN', type: 'boolean', access: 'read' },
          ],
        }),
      });
      runtimeHttp = await startHttpServer((req, res, pathname, url) => runtime.handle(req, res, pathname, url));
      const base = runtimeHttp.baseUrl;

      // Blank project starts with design-studio disabled in featureProjectStore
      const commBefore = await httpJson(base, '/api/design-studio/project/proj-reg-1/comm');
      assert.equal(commBefore.status, 200);
      assert.equal(commBefore.data.designFeature.enabled, false);
      assert.equal(commBefore.data.devices[0].needsConnectionSetup, false);
      assert.equal(commBefore.data.devices[1].needsConnectionSetup, true);

      // Create scene, add node, create binding -> Scenario 1 persists design-studio=true in featureProjectStore
      const scRes = await httpJson(base, '/api/design-studio/project/proj-reg-1/scene');
      assert.equal(scRes.status, 200);
      const sceneId = scRes.data.scene.id;

      await httpJson(base, `/api/design-studio/scenes/${sceneId}/nodes`, {
        method: 'POST',
        headers: { 'x-scada-role': 'engineer' },
        body: { nodeId: 'n-valve', componentId: 'valve-motorized', deviceIds: ['dev-1', 'dev-2'] },
      });

      const bRes = await httpJson(base, `/api/design-studio/scenes/${sceneId}/nodes/n-valve/bindings`, {
        method: 'POST',
        headers: { 'x-scada-role': 'engineer' },
        body: { roleKey: 'open_status', tagKey: 'VALVE_OPEN', behaviorType: 'color_state' },
      });
      assert.equal(bRes.status, 201);

      const commAfter = await httpJson(base, '/api/design-studio/project/proj-reg-1/comm');
      assert.equal(commAfter.status, 200);
      assert.equal(commAfter.data.designFeature.configured, true);
      assert.equal(commAfter.data.designFeature.enabled, true);
      assert.equal(commAfter.data.designFeature.viewMode, 'both');

      // Switch feature mode to 2d via HTTP -> persisted in featureProjectStore & enforced
      const modeRes = await httpJson(base, '/api/design-studio/project/proj-reg-1/feature-mode', {
        method: 'PUT',
        headers: { 'x-scada-role': 'engineer' },
        body: { enabled: true, viewMode: '2d' },
      });
      assert.equal(modeRes.status, 200);
      assert.equal(modeRes.data.designFeature.viewMode, '2d');
      assert.equal(modeRes.data.scene.viewMode, '2d');

      const reject3d = await httpJson(base, `/api/design-studio/scenes/${sceneId}`, {
        method: 'PUT',
        headers: { 'x-scada-role': 'engineer' },
        body: { viewMode: '3d' },
      });
      assert.equal(reject3d.status, 400);
      assert.equal(reject3d.data.code, 'VIEW_MODE_DISABLED_BY_FEATURE');
    }

    console.log('ALL DESIGN STUDIO PHASE 2 MULTI-DEVICE & FEATURE-MODE TESTS PASSED!');
  } finally {
    if (modHttp) await modHttp.close().catch(() => {});
    if (dsMod) {
      try { dsMod.close(); } catch { /* ignore */ }
    }
    if (runtimeHttp) await runtimeHttp.close().catch(() => {});
    if (runtime) await runtime.close().catch(() => {});
    try {
      rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup errors on Windows
    }
  }
}

run().catch((err) => {
  console.error('Phase 2 verification failed:', err);
  process.exit(1);
});
