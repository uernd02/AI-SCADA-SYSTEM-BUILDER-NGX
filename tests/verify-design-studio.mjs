// Automated verification suite for Build Design (2D/3D Studio) backend.
// Runs in an isolated temporary directory with zero external npm dependencies.

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import {
  computeAutoBindings,
  evaluateWriteGuard,
  validateSceneGraph,
} from '../modules/design-studio/domain/validators.mjs';
import { createDesignStudioService } from '../modules/design-studio/service/designService.mjs';
import {
  createDesignStudioMcpTools,
  invokeDesignStudioMcpTool,
} from '../modules/design-studio/mcp.tools.mjs';
import { startStandaloneServer } from '../modules/design-studio/standalone.mjs';

function createMockTagBus({ devices = [], mappings = [], initialValues = {} } = {}) {
  const emitter = new EventEmitter();
  const values = new Map(Object.entries(initialValues));
  const writeCalls = [];
  const auditEvents = [];

  function buildSnapshot(projectId) {
    const now = Date.now();
    return {
      projectId,
      tsMs: now,
      devices: devices.map((d) => ({ ...d, state: 'connected', lastUpdatedMs: now })),
      tags: mappings.map((m) => ({
        mappingId: m.id,
        tag: m.tag,
        deviceId: m.deviceId,
        deviceName: devices.find((d) => d.id === m.deviceId)?.name || m.deviceId,
        protocol: devices.find((d) => d.id === m.deviceId)?.protocol || 'modbus-tcp',
        dataType: m.type,
        unit: m.unit || '',
        access: m.access || 'read',
        writeEnabled: Boolean(m.writeEnabled || m.access === 'write' || m.access === 'read-write'),
        writeMin: m.writeMin ?? null,
        writeMax: m.writeMax ?? null,
        value: values.has(m.tag) ? values.get(m.tag) : null,
        quality: values.has(m.tag) ? 'GOOD' : 'DISCONNECTED',
        timestampMs: values.has(m.tag) ? now : null,
        error: '',
      })),
    };
  }

  return {
    on: (ev, fn) => emitter.on(ev, fn),
    off: (ev, fn) => emitter.off(ev, fn),
    removeListener: (ev, fn) => emitter.removeListener(ev, fn),
    listenerCount: (ev) => emitter.listenerCount(ev),
    getLiveSnapshot: (projectId) => buildSnapshot(projectId),
    pushTagUpdates: (projectId, patch) => {
      for (const [k, v] of Object.entries(patch)) {
        values.set(k, v);
      }
      const frame = buildSnapshot(projectId);
      emitter.emit('frame', { projectId, frame });
      return frame;
    },
    writeTag: async (payload) => {
      writeCalls.push(payload);
      if (payload.tagKey) {
        values.set(payload.tagKey, payload.value);
      }
      return { ok: true, writtenAt: Date.now(), mappingId: payload.mappingId, value: payload.value };
    },
    emitEvent: (projectId, event) => {
      auditEvents.push({ projectId, ...event });
    },
    writeCalls,
    auditEvents,
  };
}

async function httpJson(baseUrl, reqPath, { method = 'GET', body, headers = {} } = {}) {
  const url = `${baseUrl}${reqPath}`;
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
  const res = await fetch(url, init);
  const data = await res.json();
  return { status: res.status, data };
}

function readSseEvents(url, { expectedCount, onOpen }) {
  return new Promise((resolve, reject) => {
    const events = [];
    const req = http.get(url, (res) => {
      if (res.statusCode !== 200) {
        reject(new Error(`SSE failed with HTTP ${res.statusCode}`));
        return;
      }
      let buffer = '';
      let opened = false;
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buffer += chunk;
        const blocks = buffer.split('\n\n');
        buffer = blocks.pop() || '';
        for (const block of blocks) {
          const lines = block.split('\n');
          let eventName = 'message';
          const dataLines = [];
          for (const line of lines) {
            if (line.startsWith(':')) continue;
            if (line.startsWith('event:')) eventName = line.slice(6).trim();
            if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
          }
          if (dataLines.length > 0) {
            events.push({
              event: eventName,
              data: JSON.parse(dataLines.join('\n')),
            });
            if (!opened && events.length === 1) {
              opened = true;
              onOpen?.();
            }
            if (events.length >= expectedCount) {
              req.destroy();
              resolve(events);
            }
          }
        }
      });
      res.on('error', (err) => {
        if (events.length < expectedCount) reject(err);
      });
    });

    req.on('error', (err) => {
      if (events.length < expectedCount) reject(err);
    });

    setTimeout(() => {
      if (events.length < expectedCount) {
        req.destroy();
        reject(new Error(`Timed out waiting for ${expectedCount} SSE events (got ${events.length})`));
      }
    }, 5000).unref();
  });
}

const PUMP_TAG_CONTRACTS = [
  {
    roleKey: 'run_status',
    dataType: 'boolean',
    access: 'read',
    matchPatterns: ['RUN', 'RUNNING'],
    behaviorType: 'color_state',
    partKey: 'body',
    required: true,
  },
  {
    roleKey: 'rpm',
    dataType: 'number',
    access: 'read',
    matchPatterns: ['RPM', 'SPEED'],
    behaviorType: 'rotate_rpm',
    partKey: 'impeller',
  },
  {
    roleKey: 'fault',
    dataType: 'boolean',
    access: 'read',
    matchPatterns: ['FAULT', 'TRIP', 'ALARM'],
    behaviorType: 'alarm_blink',
    partKey: 'status_led',
  },
  {
    roleKey: 'cmd_start',
    dataType: 'boolean',
    access: 'write',
    matchPatterns: ['CMD_START', 'START'],
    behaviorType: 'write_command',
    partKey: 'control',
    writeGuard: { confirmRequired: true },
  },
];

const SAMPLE_DEVICES = [
  { id: 'dev-pump-1', name: 'Centrifugal Pump PLC', protocol: 'modbus-tcp' },
  { id: 'dev-tank-1', name: 'Storage Tank Sensor', protocol: 'modbus-tcp' },
];

const SAMPLE_MAPPINGS = [
  { id: 'map-run', deviceId: 'dev-pump-1', tag: 'PMP1_RUN', type: 'boolean', access: 'read' },
  { id: 'map-rpm', deviceId: 'dev-pump-1', tag: 'PMP1_RPM', type: 'float32', access: 'read', unit: 'RPM' },
  { id: 'map-flt', deviceId: 'dev-pump-1', tag: 'PMP1_FAULT', type: 'boolean', access: 'read' },
  { id: 'map-cmd', deviceId: 'dev-pump-1', tag: 'PMP1_CMD_START', type: 'boolean', access: 'write', writeEnabled: true },
  { id: 'map-sp', deviceId: 'dev-pump-1', tag: 'PMP1_SPEED_SP', type: 'float32', access: 'read-write', writeEnabled: true, writeMin: 0, writeMax: 3000, unit: 'RPM' },
  { id: 'map-lvl', deviceId: 'dev-tank-1', tag: 'TNK1_LEVEL', type: 'float32', access: 'read', unit: '%' },
];

async function run() {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'ngx-design-studio-test-'));
  let standalone = null;
  let service = null;

  try {
    console.log('1. Testing pure domain validators, semantic auto-binder, and write guard...');
    {
      const autoRes = computeAutoBindings({
        node: { nodeId: 'n-pump', componentId: 'pump-centrifugal', deviceId: 'dev-pump-1' },
        device: SAMPLE_DEVICES[0],
        mappings: SAMPLE_MAPPINGS,
        tagContracts: PUMP_TAG_CONTRACTS,
      });
      const byRole = Object.fromEntries(autoRes.bindings.map((b) => [b.roleKey, b]));
      assert.equal(autoRes.bindings.length, 4, 'Should auto-bind all 4 pump contracts');
      assert.equal(byRole.run_status.tagKey, 'PMP1_RUN');
      assert.equal(byRole.run_status.behaviorType, 'color_state');
      assert.equal(byRole.rpm.tagKey, 'PMP1_RPM');
      assert.equal(byRole.rpm.behaviorType, 'rotate_rpm');
      assert.equal(byRole.fault.tagKey, 'PMP1_FAULT');
      assert.equal(byRole.fault.behaviorType, 'alarm_blink');
      assert.equal(byRole.cmd_start.tagKey, 'PMP1_CMD_START');
      assert.equal(byRole.cmd_start.behaviorType, 'write_command');
      assert.equal(autoRes.unmatchedContracts.length, 0);

      // Pure scene validator detects dangling edges & invalid write guards
      const badGraph = validateSceneGraph({
        isaProfile: 'isa101_high_perf',
        layers: [{ id: 'l1', layerKey: 'floor-0' }],
        nodes: [{ nodeId: 'n1', componentId: 'unknown-comp' }],
        edges: [{ edgeId: 'e1', fromNodeId: 'n1', toNodeId: 'ghost-node', medium: 'fluid' }],
        bindings: [
          {
            bindingId: 'b1',
            nodeId: 'n1',
            roleKey: 'sp',
            tagKey: 'PMP1_SPEED_SP',
            behaviorType: 'write_command',
            writeGuard: { min: 100, max: 10 },
          },
        ],
      }, { availableComponentIds: ['pump-centrifugal'] });
      assert.equal(badGraph.ok, false);
      assert.ok(badGraph.errors.some((e) => e.code === 'MISSING_COMPONENT'));
      assert.ok(badGraph.errors.some((e) => e.code === 'DANGLING_EDGE'));
      assert.ok(badGraph.errors.some((e) => e.code === 'INVALID_WRITE_GUARD'));

      // Pure write guard evaluator
      const guardBinding = {
        bindingId: 'b-sp',
        roleKey: 'speed_sp',
        tagKey: 'PMP1_SPEED_SP',
        behaviorType: 'write_command',
        writeGuard: { enabled: true, min: 100, max: 2500, confirmRequired: true },
      };
      assert.equal(evaluateWriteGuard({ binding: guardBinding, value: 1200, role: 'viewer', confirmed: true }).status, 403);
      assert.equal(evaluateWriteGuard({ binding: guardBinding, value: 5000, role: 'operator', confirmed: true }).status, 400);
      assert.equal(evaluateWriteGuard({ binding: guardBinding, value: 1200, role: 'operator', confirmed: false }).status, 409);
      assert.equal(evaluateWriteGuard({ binding: guardBinding, value: 1200, role: 'operator', confirmed: true }).ok, true);
    }
    console.log('   PASS: Pure domain logic verified.');

    console.log('2. Testing SQLite scene CRUD, 3-node graph, and isolated middle-node CASCADE delete...');
    const auditLog = [];
    const mockTagBus = createMockTagBus({
      devices: SAMPLE_DEVICES,
      mappings: SAMPLE_MAPPINGS,
      initialValues: {
        PMP1_RUN: true,
        PMP1_RPM: 1450,
        PMP1_FAULT: false,
        TNK1_LEVEL: 68.5,
      },
    });
    const mockComponentService = {
      getComponent: (id) => {
        if (id === 'pump-centrifugal') {
          return { id, name: 'Centrifugal Pump', tagContracts: PUMP_TAG_CONTRACTS };
        }
        return { id, name: id, tagContracts: [] };
      },
      listComponents: () => [
        { id: 'tank-vertical', name: 'Tank', tagContracts: [] },
        { id: 'pump-centrifugal', name: 'Pump', tagContracts: PUMP_TAG_CONTRACTS },
        { id: 'valve-motorized', name: 'Valve', tagContracts: [] },
      ],
    };

    service = createDesignStudioService({
      dataDir: tmpDir,
      tagBus: mockTagBus,
      getProjectComm: () => ({ devices: SAMPLE_DEVICES, mappings: SAMPLE_MAPPINGS }),
      getProjectMeta: (pid) => ({ id: pid, name: 'Water Treatment Plant' }),
      componentService: mockComponentService,
      onAudit: (action, detail, meta) => auditLog.push({ action, detail, meta }),
    });

    const scene = service.createScene({
      projectId: 'proj-alpha',
      name: 'Process Line A',
      isaProfile: 'isa101_high_perf',
    });
    assert.ok(scene.id);
    assert.equal(scene.layers.length, 1);

    const nTank = service.addNode(scene.id, {
      nodeId: 'node-tank-1',
      componentId: 'tank-vertical',
      deviceId: 'dev-tank-1',
      label: 'Feed Tank 1',
      pos2d: { x: 100, y: 120, width: 140, height: 180 },
    });
    const nPump = service.addNode(scene.id, {
      nodeId: 'node-pump-1',
      componentId: 'pump-centrifugal',
      deviceId: 'dev-pump-1',
      label: 'Transfer Pump 1',
      pos2d: { x: 340, y: 160, width: 120, height: 100 },
    });
    const nValve = service.addNode(scene.id, {
      nodeId: 'node-valve-1',
      componentId: 'valve-motorized',
      label: 'Outlet Valve 1',
      pos2d: { x: 560, y: 160, width: 90, height: 80 },
    });

    const e1 = service.addEdge(scene.id, {
      edgeId: 'edge-tank-pump',
      fromNodeId: nTank.nodeId,
      fromPortKey: 'outlet',
      toNodeId: nPump.nodeId,
      toPortKey: 'suction',
      medium: 'fluid',
      flowTagKey: 'PMP1_RPM',
    });
    const e2 = service.addEdge(scene.id, {
      edgeId: 'edge-pump-valve',
      fromNodeId: nPump.nodeId,
      fromPortKey: 'discharge',
      toNodeId: nValve.nodeId,
      toPortKey: 'inlet',
      medium: 'fluid',
    });
    assert.ok(e1.edgeId && e2.edgeId);

    const bTank = service.upsertBinding(scene.id, nTank.nodeId, {
      roleKey: 'level',
      tagKey: 'TNK1_LEVEL',
      partKey: 'liquid_column',
      behaviorType: 'liquid_fill',
      config: { min: 0, max: 100 },
    });
    const bPump = service.upsertBinding(scene.id, nPump.nodeId, {
      roleKey: 'run_status',
      tagKey: 'PMP1_RUN',
      partKey: 'body',
      behaviorType: 'color_state',
    });
    const bValve = service.upsertBinding(scene.id, nValve.nodeId, {
      roleKey: 'valve_state',
      tagKey: 'PMP1_RUN',
      partKey: 'disc',
      behaviorType: 'color_state',
    });
    assert.ok(bTank.bindingId && bPump.bindingId && bValve.bindingId);

    // Check component reference lookup BEFORE delete
    const refsBefore = service.findComponentReferences('pump-centrifugal');
    assert.equal(refsBefore.referenceCount, 1);
    assert.equal(refsBefore.references[0].nodeId, 'node-pump-1');

    // Save revision #2 before deleting middle node
    const revBeforeDelete = service.saveRevision(scene.id, {
      author: 'lead-eng',
      comment: 'Full 3-node baseline',
    });
    assert.equal(revBeforeDelete.revisionNumber, 2);

    // Delete middle node (node-pump-1): MUST cascade ONLY its edges & bindings!
    const delRes = service.deleteNode(scene.id, nPump.nodeId);
    assert.equal(delRes.deleted, true);
    assert.equal(delRes.remainingNodes, 2);
    assert.equal(delRes.remainingEdges, 0);
    assert.equal(delRes.remainingBindings, 2);

    const afterDelete = service.getScene(scene.id);
    assert.deepEqual(
      afterDelete.nodes.map((n) => n.nodeId).sort(),
      ['node-tank-1', 'node-valve-1'],
      'Remaining 2 nodes must be 100% intact'
    );
    assert.equal(afterDelete.edges.length, 0, 'Both edges attached to deleted middle node must cascade-delete');
    assert.deepEqual(
      afterDelete.bindings.map((b) => b.bindingId).sort(),
      [bTank.bindingId, bValve.bindingId].sort(),
      'Bindings of untouched nodes must stay 100% intact'
    );
    assert.equal(service.findComponentReferences('pump-centrifugal').referenceCount, 0);
    console.log('   PASS: Middle-node CASCADE delete preserved remaining 2 nodes and bindings 100% intact.');

    console.log('3. Testing Semantic Auto-Bind via service + componentService...');
    const pump2 = service.addNode(scene.id, {
      nodeId: 'node-pump-auto',
      componentId: 'pump-centrifugal',
      label: 'Auto-Bound Pump',
    });
    const autoBindRes = await service.autoBindNode(scene.id, pump2.nodeId, {
      deviceId: 'dev-pump-1',
    });
    assert.equal(autoBindRes.count, 4);
    const persistedByRole = Object.fromEntries(autoBindRes.bindings.map((b) => [b.roleKey, b]));
    assert.equal(persistedByRole.run_status.tagKey, 'PMP1_RUN');
    assert.equal(persistedByRole.rpm.tagKey, 'PMP1_RPM');
    assert.equal(persistedByRole.fault.tagKey, 'PMP1_FAULT');
    assert.equal(persistedByRole.cmd_start.tagKey, 'PMP1_CMD_START');
    assert.equal(persistedByRole.cmd_start.writeGuard.confirmRequired, true);
    console.log('   PASS: Semantic Auto-Bind persisted all 4 real pump tags cleanly.');

    console.log('4. Testing atomic applyBlueprint + revision backup + rollback...');
    // Verify invalid blueprint fails atomically without corrupting existing scene
    await assert.rejects(
      async () => service.applyBlueprint(scene.id, {
        nodes: [{ nodeId: 'bp-only', componentId: 'tank-vertical' }],
        edges: [{ fromNodeId: 'bp-only', toNodeId: 'non-existent', medium: 'fluid' }],
      }),
      (err) => err.status === 400 && err.code === 'DANGLING_BLUEPRINT_EDGE'
    );
    assert.equal(service.getScene(scene.id).nodes.length, 3, 'Failed blueprint must not modify scene');

    // Apply valid replacement blueprint
    const bpApplied = service.applyBlueprint(scene.id, {
      name: 'Process Line A — AI Blueprint',
      isaProfile: 'industrial_color',
      layers: [
        { layerKey: 'floor-0', name: 'Ground Floor', elevationM: 0, visible: true, sortOrder: 0 },
        { layerKey: 'mezzanine', name: 'Mezzanine', elevationM: 4.5, visible: true, sortOrder: 1 },
      ],
      nodes: [
        {
          nodeId: 'bp-tank',
          componentId: 'tank-vertical',
          deviceId: 'dev-tank-1',
          label: 'BP Tank',
          bindings: [
            { roleKey: 'level', tagKey: 'TNK1_LEVEL', behaviorType: 'liquid_fill' },
          ],
        },
        {
          nodeId: 'bp-pump',
          componentId: 'pump-centrifugal',
          deviceId: 'dev-pump-1',
          label: 'BP Pump',
          bindings: [
            { roleKey: 'run_status', tagKey: 'PMP1_RUN', behaviorType: 'color_state' },
            {
              bindingId: 'bind-speed-sp',
              roleKey: 'speed_sp',
              tagKey: 'PMP1_SPEED_SP',
              behaviorType: 'write_command',
              writeGuard: { enabled: true, min: 100, max: 2500, confirmRequired: true },
            },
          ],
        },
      ],
      edges: [
        { edgeId: 'bp-edge-1', fromNodeId: 'bp-tank', toNodeId: 'bp-pump', medium: 'fluid' },
      ],
    }, { mode: 'replace', author: 'ai-orchestrator', comment: 'Generated process blueprint' });

    assert.equal(bpApplied.scene.nodes.length, 2);
    assert.equal(bpApplied.scene.edges.length, 1);
    assert.equal(bpApplied.scene.bindings.length, 3);
    assert.equal(bpApplied.scene.isaProfile, 'industrial_color');
    assert.ok(bpApplied.previousRevision < bpApplied.activeRevision);

    // Roll back to revision #2 (original 3-node baseline with tank, pump, valve, 2 edges, 3 bindings)
    const rolled = service.rollbackRevision(scene.id, revBeforeDelete.revisionNumber, { author: 'lead-eng' });
    assert.equal(rolled.rolledBackTo, revBeforeDelete.revisionNumber);
    assert.equal(rolled.scene.nodes.length, 3);
    assert.equal(rolled.scene.edges.length, 2);
    assert.equal(rolled.scene.bindings.length, 3);
    assert.equal(rolled.scene.isaProfile, 'isa101_high_perf');
    assert.deepEqual(
      rolled.scene.nodes.map((n) => n.nodeId).sort(),
      ['node-pump-1', 'node-tank-1', 'node-valve-1']
    );

    // Roll forward back to the applied blueprint revision so we can test write guards on bind-speed-sp
    service.rollbackRevision(scene.id, bpApplied.activeRevision);
    assert.equal(service.getScene(scene.id).nodes.length, 2);
    console.log('   PASS: Atomic applyBlueprint + revision save + rollback verified.');

    console.log('5. Testing standalone HTTP server, RBAC, protected writes, and SSE live stream...');
    // Close direct service first or use a fresh DB in standalone server? We can point standalone server to the same tmpDir!
    service.close();
    service = null;

    standalone = await startStandaloneServer({
      port: 0,
      host: '127.0.0.1',
      dataDir: tmpDir,
      tagBus: mockTagBus,
      getProjectComm: () => ({ devices: SAMPLE_DEVICES, mappings: SAMPLE_MAPPINGS }),
      getProjectMeta: (pid) => ({ id: pid, name: 'Water Treatment Plant' }),
      componentService: mockComponentService,
      onAudit: (action, detail, meta) => auditLog.push({ action, detail, meta }),
      keepaliveMs: 15_000,
    });

    // Both /health and /api/design-studio/health must return 200 running
    const h1 = await httpJson(standalone.url, '/health');
    assert.equal(h1.status, 200);
    assert.equal(h1.data.ok, true);
    assert.equal(h1.data.status, 'running');
    assert.equal(h1.data.module, 'design-studio');
    assert.equal(h1.data.version, '1.0.0');
    assert.equal(h1.data.db, 'ok');
    assert.equal(h1.data.sceneCount, 1);

    const h2 = await httpJson(standalone.url, '/api/design-studio/health');
    assert.equal(h2.status, 200);
    assert.equal(h2.data.status, 'running');

    // RBAC on mutating route: viewer -> 403 FORBIDDEN
    const viewerMut = await httpJson(standalone.url, `/api/design-studio/scenes/${scene.id}/nodes`, {
      method: 'POST',
      headers: { 'x-user-role': 'viewer' },
      body: { componentId: 'tank-vertical', label: 'Blocked' },
    });
    assert.equal(viewerMut.status, 403);
    assert.equal(viewerMut.data.code, 'FORBIDDEN');

    // Protected write 1: viewer -> 403 FORBIDDEN
    const wViewer = await httpJson(standalone.url, `/api/design-studio/scenes/${scene.id}/write`, {
      method: 'POST',
      headers: { 'x-user-role': 'viewer' },
      body: { bindingId: 'bind-speed-sp', value: 1200, confirmed: true },
    });
    assert.equal(wViewer.status, 403);
    assert.equal(wViewer.data.code, 'FORBIDDEN');

    // Protected write 2: out-of-range value -> 400
    const wOor = await httpJson(standalone.url, `/api/design-studio/scenes/${scene.id}/write`, {
      method: 'POST',
      headers: { 'x-user-role': 'operator' },
      body: { bindingId: 'bind-speed-sp', value: 4500, confirmed: true },
    });
    assert.equal(wOor.status, 400);
    assert.equal(wOor.data.code, 'VALUE_OUT_OF_RANGE');

    // Protected write 3: missing SBO confirmation when confirmRequired: true -> 409 CONFIRMATION_REQUIRED
    const wNoConfirm = await httpJson(standalone.url, `/api/design-studio/scenes/${scene.id}/write`, {
      method: 'POST',
      headers: { 'x-user-role': 'operator' },
      body: { bindingId: 'bind-speed-sp', value: 1500, confirmed: false },
    });
    assert.equal(wNoConfirm.status, 409);
    assert.equal(wNoConfirm.data.code, 'CONFIRMATION_REQUIRED');
    assert.equal(mockTagBus.writeCalls.length, 0, 'Denied writes must NEVER reach tagBus.writeTag');

    // Protected write 4: valid operator write with SBO confirmation -> 200, calls tagBus.writeTag & logs audit
    const auditCountBefore = auditLog.length;
    const busAuditBefore = mockTagBus.auditEvents.length;
    const wOk = await httpJson(standalone.url, `/api/design-studio/scenes/${scene.id}/write`, {
      method: 'POST',
      headers: { 'x-user-role': 'operator', 'x-user-actor': 'shift-op-1' },
      body: { bindingId: 'bind-speed-sp', value: 1500, confirmed: true },
    });
    assert.equal(wOk.status, 200);
    assert.equal(wOk.data.ok, true);
    assert.equal(wOk.data.verified, true);
    assert.equal(wOk.data.auditLogged, true);
    assert.equal(wOk.data.value, 1500);
    assert.equal(mockTagBus.writeCalls.length, 1);
    assert.equal(mockTagBus.writeCalls[0].mappingId, 'map-sp');
    assert.equal(mockTagBus.writeCalls[0].value, 1500);
    assert.ok(auditLog.length > auditCountBefore, 'onAudit hook must record protected write');
    assert.ok(mockTagBus.auditEvents.length > busAuditBefore, 'tagBus.emitEvent must record protected write');

    // Live JSON snapshot endpoint
    const liveJson = await httpJson(standalone.url, `/api/design-studio/scenes/${scene.id}/live`);
    assert.equal(liveJson.status, 200);
    assert.equal(liveJson.data.tags.TNK1_LEVEL.value, 68.5);
    assert.equal(liveJson.data.tags.PMP1_RUN.value, true);

    // Live SSE stream: initial snapshot + dirty-only delta on tagBus frame event
    const listenersBefore = mockTagBus.listenerCount('frame');
    const sseEvents = await readSseEvents(
      `${standalone.url}/api/design-studio/scenes/${scene.id}/live-stream`,
      {
        expectedCount: 2,
        onOpen: () => {
          // Wait a tick then emit a tagBus frame changing ONLY TNK1_LEVEL
          setTimeout(() => {
            mockTagBus.pushTagUpdates('proj-alpha', { TNK1_LEVEL: 74.2 });
          }, 40);
        },
      }
    );
    assert.equal(sseEvents[0].event, 'snapshot');
    assert.equal(sseEvents[0].data.tags.TNK1_LEVEL.value, 68.5);
    assert.equal(sseEvents[0].data.tags.PMP1_RUN.value, true);
    assert.equal(sseEvents[1].event, 'delta');
    assert.equal(sseEvents[1].data.tags.TNK1_LEVEL.value, 74.2);
    assert.equal(
      Object.prototype.hasOwnProperty.call(sseEvents[1].data.tags, 'PMP1_RUN'),
      false,
      'Dirty-only SSE delta must omit unchanged tags'
    );

    // Additional HTTP route smoke checks: project scene convenience, validate, layers, revisions
    const projScene = await httpJson(standalone.url, '/api/design-studio/project/proj-alpha/scene');
    assert.equal(projScene.status, 200);
    assert.equal(projScene.data.scene.id, scene.id);
    assert.equal(projScene.data.devices.length, 2);
    assert.equal(projScene.data.mappings.length, 6);

    const valHttp = await httpJson(standalone.url, `/api/design-studio/scenes/${scene.id}/validate`, {
      method: 'POST',
    });
    assert.equal(valHttp.status, 200);
    assert.equal(valHttp.data.valid, true);

    const layerAdd = await httpJson(standalone.url, `/api/design-studio/scenes/${scene.id}/layers`, {
      method: 'POST',
      body: { layerKey: 'roof', name: 'Roof Utility', elevationM: 9.0, sortOrder: 2 },
    });
    assert.equal(layerAdd.status, 201);
    const layerDel = await httpJson(
      standalone.url,
      `/api/design-studio/scenes/${scene.id}/layers/${layerAdd.data.layer.id}`,
      { method: 'DELETE' }
    );
    assert.equal(layerDel.status, 200);
    assert.equal(layerDel.data.deleted, true);

    const revsHttp = await httpJson(standalone.url, `/api/design-studio/scenes/${scene.id}/revisions`);
    assert.equal(revsHttp.status, 200);
    assert.ok(revsHttp.data.revisions.length >= 3);

    // Give server a moment to process close event & verify listener cleanup
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(
      mockTagBus.listenerCount('frame'),
      listenersBefore,
      'SSE disconnect must remove tagBus frame listener with zero leaks'
    );
    console.log('   PASS: Standalone HTTP, RBAC, protected writes, and SSE dirty-delta stream verified.');

    console.log('6. Testing all 11 MCP tools...');
    const mcpTools = createDesignStudioMcpTools(standalone.service);
    const expectedToolNames = [
      'design_get_or_create_scene',
      'design_get_scene',
      'design_apply_blueprint',
      'design_add_node',
      'design_update_node',
      'design_delete_node',
      'design_connect_ports',
      'design_bind_tag',
      'design_auto_bind_device',
      'design_validate_scene',
      'design_rollback_revision',
    ];
    assert.deepEqual(
      mcpTools.map((t) => t.name).sort(),
      [...expectedToolNames].sort()
    );

    const mcpSceneRes = await invokeDesignStudioMcpTool(mcpTools, 'design_get_or_create_scene', {
      projectId: 'proj-mcp',
      name: 'MCP Test Scene',
    });
    assert.equal(mcpSceneRes.created, true);
    const mcpSid = mcpSceneRes.scene.id;

    const mcpN1 = await invokeDesignStudioMcpTool(mcpTools, 'design_add_node', {
      sceneId: mcpSid,
      nodeId: 'mcp-n1',
      componentId: 'tank-vertical',
      label: 'MCP Tank',
    });
    const mcpN2 = await invokeDesignStudioMcpTool(mcpTools, 'design_add_node', {
      sceneId: mcpSid,
      nodeId: 'mcp-n2',
      componentId: 'pump-centrifugal',
      label: 'MCP Pump',
    });
    assert.equal(mcpN1.node.nodeId, 'mcp-n1');
    assert.equal(mcpN2.node.nodeId, 'mcp-n2');

    const mcpUpd = await invokeDesignStudioMcpTool(mcpTools, 'design_update_node', {
      sceneId: mcpSid,
      nodeId: 'mcp-n1',
      label: 'MCP Tank Renamed',
    });
    assert.equal(mcpUpd.node.label, 'MCP Tank Renamed');

    const mcpEdge = await invokeDesignStudioMcpTool(mcpTools, 'design_connect_ports', {
      sceneId: mcpSid,
      fromNodeId: 'mcp-n1',
      toNodeId: 'mcp-n2',
      medium: 'fluid',
    });
    assert.ok(mcpEdge.edge.edgeId);

    const mcpBind = await invokeDesignStudioMcpTool(mcpTools, 'design_bind_tag', {
      sceneId: mcpSid,
      nodeId: 'mcp-n1',
      roleKey: 'level',
      tagKey: 'TNK1_LEVEL',
      behaviorType: 'liquid_fill',
    });
    assert.ok(mcpBind.binding.bindingId);

    const mcpAuto = await invokeDesignStudioMcpTool(mcpTools, 'design_auto_bind_device', {
      sceneId: mcpSid,
      nodeId: 'mcp-n2',
      deviceId: 'dev-pump-1',
    });
    assert.equal(mcpAuto.count, 4);

    const mcpVal = await invokeDesignStudioMcpTool(mcpTools, 'design_validate_scene', {
      sceneId: mcpSid,
    });
    assert.equal(mcpVal.ok, true);

    const mcpBp = await invokeDesignStudioMcpTool(mcpTools, 'design_apply_blueprint', {
      sceneId: mcpSid,
      mode: 'replace',
      blueprint: {
        nodes: [{ nodeId: 'mcp-bp-1', componentId: 'tank-vertical', label: 'BP Only' }],
      },
    });
    assert.equal(mcpBp.scene.nodes.length, 1);

    const mcpRollback = await invokeDesignStudioMcpTool(mcpTools, 'design_rollback_revision', {
      sceneId: mcpSid,
      revisionNumber: mcpBp.previousRevision,
    });
    assert.equal(mcpRollback.scene.nodes.length, 2);

    const mcpGet = await invokeDesignStudioMcpTool(mcpTools, 'design_get_scene', {
      sceneId: mcpSid,
    });
    assert.equal(mcpGet.scene.nodes.length, 2);

    const mcpDel = await invokeDesignStudioMcpTool(mcpTools, 'design_delete_node', {
      sceneId: mcpSid,
      nodeId: 'mcp-n2',
    });
    assert.equal(mcpDel.deleted, true);
    assert.equal(mcpDel.remainingNodes, 1);
    console.log('   PASS: All 11 MCP tools executed cleanly.');

    console.log('\nALL DESIGN STUDIO VERIFICATION CHECKS PASSED!');
  } finally {
    if (standalone) await standalone.close();
    if (service) service.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('\nDESIGN STUDIO VERIFICATION FAILED:', err);
  process.exit(1);
});
