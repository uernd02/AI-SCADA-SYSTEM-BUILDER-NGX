// Automated Verification Suite for AI Plant Auto-Builder (modules/plant-orchestrator)
// Verifies:
//   1. Manifest & strictly pure domain layer invariants (zero I/O / zero external deps)
//   2. Deterministic whole-plant planning (6 realistic devices, 18 real tags, process flow string)
//   3. Zero overlapping 2D & 3D coordinates, ISA-95 zone placement, valid edges, accurate tag bindings, zero hallucinated tags
//   4. Simplified DEXPI / Proteus XML reference parsing (Equipment, Nozzles, PipingNetworkSegment, Connection)
//   5. LLM Prompt Builder + validateAndSanitizeLlmBlueprint anti-hallucination guardrails + LLM fallback resilience
//   6. buildAndApply atomic invocation of mock designService + strict viewer role 403 FORBIDDEN RBAC
//   7. Standalone HTTP server boot on ephemeral port -> GET /health & /api/plant-orchestrator/health 200 OK + all REST routes
//   8. MCP tools execution (plant_plan_from_project, plant_build_and_apply, plant_parse_reference)

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  has2dOverlap,
  has3dOverlap,
  parseDexpiXml,
  parseProcessFlowText,
  planPlantDeterministic,
  validateAndSanitizeLlmBlueprint,
} from '../modules/plant-orchestrator/domain/blueprintPlanner.mjs';
import { buildPlantOrchestratorPrompt } from '../modules/plant-orchestrator/domain/promptBuilder.mjs';
import { createOrchestratorService } from '../modules/plant-orchestrator/service/orchestratorService.mjs';
import { createPlantOrchestratorModule } from '../modules/plant-orchestrator/http.mjs';
import { createPlantOrchestratorMcpTools } from '../modules/plant-orchestrator/mcp.tools.mjs';
import { startStandaloneServer } from '../modules/plant-orchestrator/standalone.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const MODULE_ROOT = path.join(ROOT, 'modules', 'plant-orchestrator');

// ---------------------------------------------------------------------------
// Realistic Industrial Fixtures (6 Devices + 18 Real Tags + Data-Driven Catalog)
// ---------------------------------------------------------------------------

const SAMPLE_CATALOG = [
  {
    id: 'comp-storage-tank',
    name: 'Vertical Storage Tank',
    categoryName: 'Vessels & Tanks',
    isaRole: 'storage_tank',
    keywords: ['tank', 'vessel', 'silo', 'basin', 'reservoir'],
    zone: 'ground',
    size2d: { w: 130, h: 110 },
    size3d: { w: 2.6, h: 3.0, d: 2.6 },
    ports: [
      { id: 'inlet', direction: 'in', type: 'process', side: 'left' },
      { id: 'outlet', direction: 'out', type: 'process', side: 'right' },
    ],
    tagContracts: [
      { roleKey: 'level', partKey: 'fluid_column', behaviorType: 'fill_level', matchPatterns: ['level', 'lvl', 'pct'], units: ['%'], dataTypes: ['numeric'] },
      { roleKey: 'temperature', partKey: 'temp_gauge', behaviorType: 'kpi_readout', matchPatterns: ['temp', 'temperature'], units: ['C', 'degC', 'F'], dataTypes: ['numeric'] },
      { roleKey: 'alarm', partKey: 'alarm_beacon', behaviorType: 'alarm_badge', matchPatterns: ['alarm', 'alm', 'high', 'hh'], dataTypes: ['boolean'] },
    ],
  },
  {
    id: 'comp-centrifugal-pump',
    name: 'Centrifugal Feed Pump',
    categoryName: 'Rotating Equipment',
    isaRole: 'centrifugal_pump',
    keywords: ['pump', 'booster', 'impeller', 'feed pump'],
    zone: 'ground',
    size2d: { w: 120, h: 90 },
    size3d: { w: 2.0, h: 1.8, d: 1.8 },
    ports: [
      { id: 'suction', direction: 'in', type: 'process', side: 'left' },
      { id: 'discharge', direction: 'out', type: 'process', side: 'right' },
    ],
    tagContracts: [
      { roleKey: 'run_status', partKey: 'impeller', behaviorType: 'rotate_impeller', matchPatterns: ['run', 'running', 'status'], dataTypes: ['boolean'] },
      { roleKey: 'flow_rate', partKey: 'flow_badge', behaviorType: 'kpi_readout', matchPatterns: ['flow', 'm3h', 'gpm'], units: ['m3/h', 'L/s'], dataTypes: ['numeric'] },
      { roleKey: 'start_command', partKey: 'start_button', behaviorType: 'command_toggle', matchPatterns: ['cmd', 'start', 'command'], dataTypes: ['boolean'], writable: true },
    ],
  },
  {
    id: 'comp-control-valve',
    name: 'Modulating Control Valve',
    categoryName: 'Valves & Actuators',
    isaRole: 'control_valve',
    keywords: ['valve', 'actuator', 'modulating', 'fcv', 'pcv'],
    zone: 'ground',
    size2d: { w: 110, h: 85 },
    size3d: { w: 1.6, h: 1.8, d: 1.4 },
    ports: [
      { id: 'in', direction: 'in', type: 'process', side: 'left' },
      { id: 'out', direction: 'out', type: 'process', side: 'right' },
    ],
    tagContracts: [
      { roleKey: 'position', partKey: 'valve_stem', behaviorType: 'valve_open', matchPatterns: ['pos', 'position', 'open', 'feedback'], units: ['%'], dataTypes: ['numeric'] },
      { roleKey: 'setpoint', partKey: 'actuator_ctrl', behaviorType: 'setpoint_control', matchPatterns: ['sp', 'setpoint', 'cmd'], units: ['%'], dataTypes: ['numeric'], writable: true },
      { roleKey: 'fault', partKey: 'fault_lamp', behaviorType: 'alarm_badge', matchPatterns: ['fault', 'trip', 'err'], dataTypes: ['boolean'] },
    ],
  },
  {
    id: 'comp-vfd-motor',
    name: 'VFD Driven Motor',
    categoryName: 'Drives & Motors',
    isaRole: 'vfd_motor',
    keywords: ['vfd', 'motor', 'drive', 'frequency drive'],
    zone: 'ground',
    size2d: { w: 125, h: 90 },
    size3d: { w: 2.2, h: 2.0, d: 1.8 },
    ports: [
      { id: 'power_in', direction: 'in', type: 'power', side: 'left' },
      { id: 'shaft_out', direction: 'out', type: 'process', side: 'right' },
    ],
    tagContracts: [
      { roleKey: 'speed', partKey: 'rotor', behaviorType: 'rotate_speed', matchPatterns: ['speed', 'rpm', 'hz'], units: ['Hz', 'RPM'], dataTypes: ['numeric'] },
      { roleKey: 'frequency_setpoint', partKey: 'vfd_keypad', behaviorType: 'setpoint_control', matchPatterns: ['freq_sp', 'sp_hz', 'setpoint'], units: ['Hz'], dataTypes: ['numeric'], writable: true },
      { roleKey: 'current', partKey: 'amp_gauge', behaviorType: 'kpi_readout', matchPatterns: ['current', 'amp', 'amps'], units: ['A'], dataTypes: ['numeric'] },
    ],
  },
  {
    id: 'comp-switchgear',
    name: 'MV/LV Switchgear Panel',
    categoryName: 'Electrical Distribution',
    isaRole: 'switchgear',
    keywords: ['switchgear', 'breaker', 'mcc', 'panel', 'distribution'],
    zone: 'mezzanine',
    size2d: { w: 140, h: 95 },
    size3d: { w: 2.4, h: 2.4, d: 1.6 },
    ports: [
      { id: 'bus_in', direction: 'in', type: 'power', side: 'left' },
      { id: 'feeder_out', direction: 'out', type: 'power', side: 'right' },
    ],
    tagContracts: [
      { roleKey: 'breaker_state', partKey: 'breaker_blade', behaviorType: 'status_color', matchPatterns: ['breaker', 'closed', 'cb'], dataTypes: ['boolean'] },
      { roleKey: 'active_power', partKey: 'power_meter', behaviorType: 'power_gauge', matchPatterns: ['power', 'kw', 'mw'], units: ['kW', 'MW'], dataTypes: ['numeric'] },
      { roleKey: 'voltage', partKey: 'volt_readout', behaviorType: 'kpi_readout', matchPatterns: ['voltage', 'volt', 'kv'], units: ['V', 'kV'], dataTypes: ['numeric'] },
    ],
  },
  {
    id: 'comp-solar-inverter',
    name: 'Rooftop Solar PV Inverter',
    categoryName: 'Renewable Generation',
    isaRole: 'solar_inverter',
    keywords: ['solar', 'pv', 'photovoltaic', 'solar inverter', 'sunspec'],
    zone: 'rooftop',
    size2d: { w: 135, h: 95 },
    size3d: { w: 2.4, h: 2.0, d: 1.5 },
    ports: [
      { id: 'dc_in', direction: 'in', type: 'power', side: 'left' },
      { id: 'ac_out', direction: 'out', type: 'power', side: 'right' },
    ],
    tagContracts: [
      { roleKey: 'ac_power', partKey: 'generation_gauge', behaviorType: 'power_gauge', matchPatterns: ['ac_power', 'power', 'kw'], units: ['kW'], dataTypes: ['numeric'] },
      { roleKey: 'dc_voltage', partKey: 'dc_readout', behaviorType: 'kpi_readout', matchPatterns: ['dc_volt', 'dc_voltage', 'vdc'], units: ['V'], dataTypes: ['numeric'] },
      { roleKey: 'grid_status', partKey: 'sync_led', behaviorType: 'status_color', matchPatterns: ['grid', 'sync', 'status'], dataTypes: ['boolean'] },
    ],
  },
];

const SAMPLE_DEVICES = [
  { id: 'dev-tank-1', name: 'Raw Tank', type: 'Storage Tank', protocol: 'modbus-tcp' },
  { id: 'dev-pump-1', name: 'Feed Pump', type: 'Centrifugal Pump', protocol: 'modbus-tcp' },
  { id: 'dev-valve-1', name: 'Control Valve', type: 'Modulating Control Valve', protocol: 'modbus-tcp' },
  { id: 'dev-vfd-1', name: 'Mixer VFD Motor', type: 'VFD Motor', protocol: 'modbus-tcp' },
  { id: 'dev-swgr-1', name: 'Main Switchgear', type: 'LV Switchgear', protocol: 'modbus-tcp' },
  { id: 'dev-pv-1', name: 'Rooftop Solar Inverter', type: 'PV Solar Inverter', protocol: 'modbus-tcp' },
];

const SAMPLE_MAPPINGS = [
  // Tank (3)
  { deviceId: 'dev-tank-1', tag: 'TANK1_LEVEL_PCT', type: 'float32', unit: '%', access: 'read' },
  { deviceId: 'dev-tank-1', tag: 'TANK1_TEMP_C', type: 'float32', unit: 'C', access: 'read' },
  { deviceId: 'dev-tank-1', tag: 'TANK1_HIGH_ALARM', type: 'boolean', unit: '', access: 'read' },
  // Pump (3)
  { deviceId: 'dev-pump-1', tag: 'PUMP1_RUN_STATUS', type: 'boolean', unit: '', access: 'read' },
  { deviceId: 'dev-pump-1', tag: 'PUMP1_FLOW_M3H', type: 'float32', unit: 'm3/h', access: 'read' },
  { deviceId: 'dev-pump-1', tag: 'PUMP1_START_CMD', type: 'boolean', unit: '', access: 'read-write', writeEnabled: true },
  // Valve (3)
  { deviceId: 'dev-valve-1', tag: 'VALVE1_POS_PCT', type: 'float32', unit: '%', access: 'read' },
  { deviceId: 'dev-valve-1', tag: 'VALVE1_SP_PCT', type: 'float32', unit: '%', access: 'read-write', writeEnabled: true, writeMin: 0, writeMax: 100 },
  { deviceId: 'dev-valve-1', tag: 'VALVE1_FAULT', type: 'boolean', unit: '', access: 'read' },
  // VFD Motor (3)
  { deviceId: 'dev-vfd-1', tag: 'VFD1_SPEED_HZ', type: 'float32', unit: 'Hz', access: 'read' },
  { deviceId: 'dev-vfd-1', tag: 'VFD1_FREQ_SP_HZ', type: 'float32', unit: 'Hz', access: 'read-write', writeEnabled: true, writeMin: 10, writeMax: 60 },
  { deviceId: 'dev-vfd-1', tag: 'VFD1_CURRENT_A', type: 'float32', unit: 'A', access: 'read' },
  // Switchgear (3)
  { deviceId: 'dev-swgr-1', tag: 'SWGR1_BREAKER_CLOSED', type: 'boolean', unit: '', access: 'read' },
  { deviceId: 'dev-swgr-1', tag: 'SWGR1_POWER_KW', type: 'float32', unit: 'kW', access: 'read' },
  { deviceId: 'dev-swgr-1', tag: 'SWGR1_VOLTAGE_V', type: 'float32', unit: 'V', access: 'read' },
  // Solar Inverter (3)
  { deviceId: 'dev-pv-1', tag: 'PV1_AC_POWER_KW', type: 'float32', unit: 'kW', access: 'read' },
  { deviceId: 'dev-pv-1', tag: 'PV1_DC_VOLTAGE_V', type: 'float32', unit: 'V', access: 'read' },
  { deviceId: 'dev-pv-1', tag: 'PV1_GRID_STATUS', type: 'boolean', unit: '', access: 'read' },
];

async function apiJson(base, method, route, body, extraHeaders = {}) {
  const res = await fetch(`${base}${route}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...extraHeaders,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, ok: res.ok, json, text };
}

function logPass(name) {
  console.log(`  [PASS] ${name}`);
}

async function runTests() {
  console.log('=== Verifying modules/plant-orchestrator ===');

  // -------------------------------------------------------------------------
  // 1. Manifest & Pure Domain Boundary Check
  // -------------------------------------------------------------------------
  const manifest = JSON.parse(readFileSync(path.join(MODULE_ROOT, 'manifest.json'), 'utf8'));
  assert.equal(manifest.id, 'plant-orchestrator');
  assert.equal(manifest.name, 'AI Plant Auto-Builder');
  assert.equal(manifest.version, '1.0.0');
  assert.equal(manifest.defaultPort, 4723);

  const plannerSource = readFileSync(path.join(MODULE_ROOT, 'domain', 'blueprintPlanner.mjs'), 'utf8');
  const promptSource = readFileSync(path.join(MODULE_ROOT, 'domain', 'promptBuilder.mjs'), 'utf8');
  for (const [label, src] of [['blueprintPlanner.mjs', plannerSource], ['promptBuilder.mjs', promptSource]]) {
    assert.ok(!/from\s+['"]node:(fs|http|https|net|sqlite|child_process)['"]/.test(src), `${label} must remain strictly pure (no I/O imports)`);
  }
  logPass('1. Manifest contract & strictly pure domain layer verified');

  // -------------------------------------------------------------------------
  // 2. Deterministic Whole-Plant Planning (6 Devices + 18 Real Tags + Process Flow)
  // -------------------------------------------------------------------------
  const t0 = performance.now();
  const planResult = planPlantDeterministic({
    projectName: 'Industrial Process Facility',
    devices: SAMPLE_DEVICES,
    mappings: SAMPLE_MAPPINGS,
    componentsCatalog: SAMPLE_CATALOG,
    references: {
      processFlowText: 'Raw Tank -> Feed Pump -> Control Valve',
      isaProfile: 'ISA-101-HIGH-PERF',
    },
  });
  const elapsedMs = performance.now() - t0;

  assert.ok(elapsedMs < 200, `Deterministic planner should be fast (<200ms), got ${elapsedMs.toFixed(1)}ms`);
  assert.equal(planResult.summary.deviceCount, 6);
  assert.equal(planResult.summary.matchedCount, 6);
  assert.equal(planResult.summary.unmatchedDevices.length, 0);
  assert.equal(planResult.summary.boundTagCount, 18);
  assert.equal(planResult.summary.edgeCount, 2);

  const { blueprint } = planResult;
  assert.equal(blueprint.isaProfile, 'ISA-101-HIGH-PERF');
  assert.equal(blueprint.layers.length, 3);
  assert.equal(blueprint.nodes.length, 6);

  // Check exact component matches & ISA-95 zone assignments
  const nodeByDevice = new Map(blueprint.nodes.map((n) => [n.deviceId, n]));
  assert.equal(nodeByDevice.get('dev-tank-1').componentId, 'comp-storage-tank');
  assert.equal(nodeByDevice.get('dev-pump-1').componentId, 'comp-centrifugal-pump');
  assert.equal(nodeByDevice.get('dev-valve-1').componentId, 'comp-control-valve');
  assert.equal(nodeByDevice.get('dev-vfd-1').componentId, 'comp-vfd-motor');
  assert.equal(nodeByDevice.get('dev-swgr-1').componentId, 'comp-switchgear');
  assert.equal(nodeByDevice.get('dev-pv-1').componentId, 'comp-solar-inverter');

  assert.equal(nodeByDevice.get('dev-tank-1').layerId, 'ground');
  assert.equal(nodeByDevice.get('dev-pump-1').layerId, 'ground');
  assert.equal(nodeByDevice.get('dev-valve-1').layerId, 'ground');
  assert.equal(nodeByDevice.get('dev-vfd-1').layerId, 'ground');
  assert.equal(nodeByDevice.get('dev-swgr-1').layerId, 'mezzanine');
  assert.equal(nodeByDevice.get('dev-pv-1').layerId, 'rooftop');

  assert.equal(nodeByDevice.get('dev-tank-1').transform3d.y, 0);
  assert.equal(nodeByDevice.get('dev-swgr-1').transform3d.y, 4.5);
  assert.equal(nodeByDevice.get('dev-pv-1').transform3d.y, 9.0);

  // Check topological left-to-right flow ordering: Raw Tank -> Feed Pump -> Control Valve
  assert.ok(
    nodeByDevice.get('dev-tank-1').pos2d.x < nodeByDevice.get('dev-pump-1').pos2d.x,
    'Raw Tank should be placed to the left of Feed Pump'
  );
  assert.ok(
    nodeByDevice.get('dev-pump-1').pos2d.x < nodeByDevice.get('dev-valve-1').pos2d.x,
    'Feed Pump should be placed to the left of Control Valve'
  );

  // Verify ZERO 2D & 3D overlaps and all finite coordinates
  for (const n of blueprint.nodes) {
    for (const k of ['x', 'y', 'w', 'h', 'rot']) {
      assert.ok(Number.isFinite(n.pos2d[k]), `Node ${n.id} pos2d.${k} must be finite`);
    }
    for (const k of ['x', 'y', 'z', 'rx', 'ry', 'rz', 'sx', 'sy', 'sz']) {
      assert.ok(Number.isFinite(n.transform3d[k]), `Node ${n.id} transform3d.${k} must be finite`);
    }
  }
  assert.equal(has2dOverlap(blueprint.nodes, 0), false, 'Nodes must have ZERO 2D overlaps');
  assert.equal(has3dOverlap(blueprint.nodes, 0), false, 'Nodes must have ZERO 3D overlaps');

  // Verify edges & waypoints
  const nodeIds = new Set(blueprint.nodes.map((n) => n.id));
  assert.equal(blueprint.edges.length, 2);
  const edge0 = blueprint.edges[0];
  const edge1 = blueprint.edges[1];
  assert.equal(edge0.fromNodeId, nodeByDevice.get('dev-tank-1').id);
  assert.equal(edge0.toNodeId, nodeByDevice.get('dev-pump-1').id);
  assert.equal(edge0.fromPort, 'outlet');
  assert.equal(edge0.toPort, 'suction');
  assert.equal(edge1.fromNodeId, nodeByDevice.get('dev-pump-1').id);
  assert.equal(edge1.toNodeId, nodeByDevice.get('dev-valve-1').id);
  assert.equal(edge1.fromPort, 'discharge');
  assert.equal(edge1.toPort, 'in');

  for (const e of blueprint.edges) {
    assert.ok(nodeIds.has(e.fromNodeId) && nodeIds.has(e.toNodeId));
    assert.ok(Array.isArray(e.waypoints2d) && e.waypoints2d.length >= 2);
    assert.ok(Array.isArray(e.waypoints3d) && e.waypoints3d.length >= 2);
  }

  // Verify semantic tag bindings & ZERO hallucinated tags & safe writeGuard
  const realTagSet = new Set(SAMPLE_MAPPINGS.map((m) => m.tag));
  const bindingByTag = new Map(blueprint.bindings.map((b) => [b.tagKey, b]));
  assert.equal(blueprint.bindings.length, 18);
  for (const b of blueprint.bindings) {
    assert.ok(realTagSet.has(b.tagKey), `Hallucinated tagKey detected: ${b.tagKey}`);
    assert.ok(nodeIds.has(b.nodeId), `Binding references unknown nodeId: ${b.nodeId}`);
    assert.ok(b.matchedContract === true, `Expected tag ${b.tagKey} to match catalog tagContract`);
  }

  assert.equal(bindingByTag.get('TANK1_LEVEL_PCT').behaviorType, 'fill_level');
  assert.equal(bindingByTag.get('TANK1_LEVEL_PCT').partKey, 'fluid_column');
  assert.equal(bindingByTag.get('TANK1_LEVEL_PCT').writeGuard, null);

  assert.equal(bindingByTag.get('PUMP1_RUN_STATUS').behaviorType, 'rotate_impeller');
  assert.equal(bindingByTag.get('PUMP1_START_CMD').writeGuard?.enabled, true);
  assert.equal(bindingByTag.get('PUMP1_START_CMD').writeGuard?.requireConfirmation, true);

  assert.equal(bindingByTag.get('VALVE1_POS_PCT').behaviorType, 'valve_open');
  assert.equal(bindingByTag.get('VALVE1_SP_PCT').behaviorType, 'setpoint_control');
  assert.equal(bindingByTag.get('VALVE1_SP_PCT').writeGuard?.enabled, true);
  assert.equal(bindingByTag.get('VALVE1_SP_PCT').writeGuard?.min, 0);
  assert.equal(bindingByTag.get('VALVE1_SP_PCT').writeGuard?.max, 100);

  assert.equal(bindingByTag.get('VFD1_FREQ_SP_HZ').writeGuard?.enabled, true);
  assert.equal(bindingByTag.get('VFD1_FREQ_SP_HZ').writeGuard?.min, 10);
  assert.equal(bindingByTag.get('VFD1_FREQ_SP_HZ').writeGuard?.max, 60);

  logPass(`2. Deterministic 6-device / 18-tag whole-plant plan verified (${elapsedMs.toFixed(1)}ms, 0 overlaps, 0 hallucinations)`);

  // -------------------------------------------------------------------------
  // 3. Process Flow Multiline & DEXPI XML Reference Parsing
  // -------------------------------------------------------------------------
  const multiFlow = parseProcessFlowText(`
    # Process Water Line
    [water] Raw Tank -> Feed Pump -> Control Valve
    power: Main Switchgear => Feed Pump, Mixer VFD Motor
  `);
  assert.equal(multiFlow.edges.length, 4);
  assert.equal(multiFlow.edges[0].medium, 'water');
  assert.equal(multiFlow.edges[0].lineType, 'pipe');
  assert.equal(multiFlow.edges[2].medium, 'power');
  assert.equal(multiFlow.edges[2].lineType, 'conduit');

  const dexpiSample = `<?xml version="1.0" encoding="UTF-8"?>
  <PlantModel>
    <Equipment ID="EQ-101" TagName="Raw Tank" ComponentClass="StorageTank">
      <Position><Location X="10" Y="20" Z="0" /></Position>
      <Nozzle ID="NOZ-101-OUT" TagName="N2" />
    </Equipment>
    <Equipment ID="EQ-102" TagName="Feed Pump" ComponentClass="CentrifugalPump">
      <Nozzle ID="NOZ-102-IN" TagName="S1" />
      <Nozzle ID="NOZ-102-OUT" TagName="D1" />
    </Equipment>
    <Equipment ID="EQ-103" TagName="Control Valve" ComponentClass="ControlValve" />
    <PipingNetworkSystem ID="PNS-1">
      <PipingNetworkSegment ID="SEG-1" TagName="LINE-100" Medium="water">
        <Connection FromID="NOZ-101-OUT" ToID="NOZ-102-IN" />
      </PipingNetworkSegment>
      <PipingNetworkSegment ID="SEG-2" FromID="EQ-102" ToID="EQ-103" Medium="water" TagName="LINE-101" />
    </PipingNetworkSystem>
  </PlantModel>`;

  const dexpiParsed = parseDexpiXml(dexpiSample);
  assert.equal(dexpiParsed.equipment.length, 3);
  assert.equal(dexpiParsed.equipment[0].position.x, 10);
  assert.equal(dexpiParsed.edges.length, 2);
  assert.equal(dexpiParsed.edges[0].from, 'Raw Tank', 'Nozzle NOZ-101-OUT should resolve to Raw Tank');
  assert.equal(dexpiParsed.edges[0].to, 'Feed Pump', 'Nozzle NOZ-102-IN should resolve to Feed Pump');
  assert.equal(dexpiParsed.edges[1].from, 'Feed Pump');
  assert.equal(dexpiParsed.edges[1].to, 'Control Valve');
  assert.equal(dexpiParsed.edges[0].source, 'dexpiXml');
  logPass('3. Process flow multiline & DEXPI XML (Equipment/Nozzle/PipingNetworkSegment) parsing verified');

  // -------------------------------------------------------------------------
  // 4. Prompt Builder & validateAndSanitizeLlmBlueprint Anti-Hallucination Guardrails
  // -------------------------------------------------------------------------
  const promptBundle = buildPlantOrchestratorPrompt({
    projectName: 'Industrial Process Facility',
    devices: SAMPLE_DEVICES,
    mappings: SAMPLE_MAPPINGS,
    componentsCatalog: SAMPLE_CATALOG,
    references: { processFlowText: 'Raw Tank -> Feed Pump -> Control Valve' },
  });
  assert.ok(promptBundle.systemPrompt.includes('ANTI-HALLUCINATION'));
  assert.ok(promptBundle.userPrompt.includes('comp-storage-tank'));
  assert.ok(promptBundle.userPrompt.includes('TANK1_LEVEL_PCT'));
  assert.equal(promptBundle.stats.deviceCount, 6);
  assert.equal(promptBundle.stats.tagCount, 18);
  assert.equal(promptBundle.stats.componentCount, 6);

  const adversarialLlmBlueprint = {
    sceneName: 'LLM Proposed Plant',
    nodes: [
      {
        id: 'n_tank',
        deviceId: 'dev-tank-1',
        label: 'Raw Tank',
        componentId: 'comp-storage-tank',
        layerId: 'ground',
        pos2d: { x: 100, y: 100, w: 130, h: 110, rot: 0 },
        transform3d: { x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0, sx: 1, sy: 1, sz: 1 },
      },
      {
        id: 'n_pump',
        deviceId: 'dev-pump-1',
        label: 'Feed Pump',
        componentId: 'comp-centrifugal-pump',
        layerId: 'ground',
        // Intentionally non-finite + overlapping coordinates to verify sanitization
        pos2d: { x: Number.NaN, y: 100, w: 120, h: 90, rot: 0 },
        transform3d: { x: Number.POSITIVE_INFINITY, y: 0, z: 0, rx: 0, ry: 0, rz: 0, sx: 1, sy: 1, sz: 1 },
      },
      {
        id: 'n_hallucinated',
        deviceId: 'dev-valve-1',
        label: 'Alien Reactor',
        componentId: 'comp-hallucinated-fusion-core',
        layerId: 'ground',
        pos2d: { x: 500, y: 100, w: 120, h: 90, rot: 0 },
        transform3d: { x: 5, y: 0, z: 0, rx: 0, ry: 0, rz: 0, sx: 1, sy: 1, sz: 1 },
      },
    ],
    edges: [
      { id: 'e_valid', fromNodeId: 'n_tank', toNodeId: 'n_pump', medium: 'water' },
      { id: 'e_dangling', fromNodeId: 'n_pump', toNodeId: 'n_hallucinated', medium: 'water' },
      { id: 'e_self', fromNodeId: 'n_tank', toNodeId: 'n_tank', medium: 'water' },
    ],
    bindings: [
      { nodeId: 'n_tank', tagKey: 'TANK1_LEVEL_PCT', roleKey: 'level', partKey: 'fluid_column', behaviorType: 'fill_level' },
      { nodeId: 'n_tank', tagKey: 'FAKE_HALLUCINATED_TAG_999', roleKey: 'pressure', partKey: 'gauge', behaviorType: 'kpi_readout' },
      { nodeId: 'n_hallucinated', tagKey: 'VALVE1_POS_PCT', roleKey: 'position', partKey: 'stem', behaviorType: 'valve_open' },
    ],
  };

  const sanitized = validateAndSanitizeLlmBlueprint(adversarialLlmBlueprint, {
    projectName: 'Industrial Process Facility',
    devices: SAMPLE_DEVICES,
    mappings: SAMPLE_MAPPINGS,
    componentsCatalog: SAMPLE_CATALOG,
  });

  assert.equal(sanitized.ok, true);
  assert.equal(sanitized.blueprint.nodes.length, 2, 'Hallucinated component node must be rejected');
  assert.ok(sanitized.rejected.componentIds.includes('comp-hallucinated-fusion-core'));
  assert.ok(sanitized.rejected.tagKeys.includes('FAKE_HALLUCINATED_TAG_999'));
  assert.equal(sanitized.blueprint.edges.length, 1, 'Dangling and self-loop edges must be rejected');
  assert.equal(sanitized.blueprint.bindings.length, 1, 'Hallucinated tag & dangling-node bindings must be rejected');
  assert.equal(sanitized.blueprint.bindings[0].tagKey, 'TANK1_LEVEL_PCT');
  assert.equal(has2dOverlap(sanitized.blueprint.nodes), false, 'Sanitized LLM nodes must not overlap in 2D');
  assert.equal(has3dOverlap(sanitized.blueprint.nodes), false, 'Sanitized LLM nodes must not overlap in 3D');
  assert.ok(sanitized.warnings.length >= 4);
  logPass('4. Prompt builder & validateAndSanitizeLlmBlueprint anti-hallucination guardrails verified');

  // -------------------------------------------------------------------------
  // 5. Service Layer: LLM Fallback, buildAndApply, and RBAC Enforcement
  // -------------------------------------------------------------------------
  const applyCalls = [];
  const auditEvents = [];

  const mockComponentService = {
    async listComponents() {
      return { items: SAMPLE_CATALOG };
    },
  };

  const mockDesignService = {
    async getOrCreateProjectScene(projectId, opts) {
      return { id: `scene_${projectId}`, projectId, name: opts?.name || 'Scene' };
    },
    async applyBlueprint(sceneId, bp, opts) {
      applyCalls.push({ sceneId, blueprint: bp, opts });
      return {
        id: sceneId,
        revision: applyCalls.length,
        mode: opts.mode,
        author: opts.author,
        nodeCount: bp.nodes.length,
        edgeCount: bp.edges.length,
        bindingCount: bp.bindings.length,
      };
    },
  };

  const failingProviderManager = {
    async generateJson() {
      throw new Error('Simulated Ollama offline connection refused');
    },
  };

  const service = createOrchestratorService({
    componentService: mockComponentService,
    designService: mockDesignService,
    getProjectComm: (pid) => (pid === 'proj-demo' ? { devices: SAMPLE_DEVICES, mappings: SAMPLE_MAPPINGS } : { devices: [], mappings: [] }),
    getProjectMeta: (pid) => ({ id: pid, name: 'Demo Water & Solar Plant' }),
    providerManager: failingProviderManager,
    onAudit: (action, detail) => auditEvents.push({ action, detail }),
  });

  // LLM offline fallback resilience
  const fallbackPlan = await service.planPlant({
    projectId: 'proj-demo',
    strategy: 'llm',
    references: { processFlowText: 'Raw Tank -> Feed Pump -> Control Valve' },
  });
  assert.equal(fallbackPlan.ok, true);
  assert.equal(fallbackPlan.strategyUsed, 'deterministic-fallback');
  assert.equal(fallbackPlan.summary.matchedCount, 6);
  assert.ok(fallbackPlan.summary.warnings.some((w) => w.includes('fell back to deterministic planner')));

  // buildAndApply as engineer
  const applied = await service.buildAndApply({
    projectId: 'proj-demo',
    mode: 'replace',
    author: 'alice',
    role: 'engineer',
    references: { processFlowText: 'Raw Tank -> Feed Pump -> Control Valve' },
  });
  assert.equal(applied.ok, true);
  assert.equal(applied.sceneId, 'scene_proj-demo');
  assert.equal(applied.scene.nodeCount, 6);
  assert.equal(applied.scene.edgeCount, 2);
  assert.equal(applied.scene.bindingCount, 18);
  assert.equal(applyCalls.length, 1);
  assert.equal(applyCalls[0].opts.mode, 'replace');
  assert.equal(applyCalls[0].opts.author, 'alice');

  // RBAC: viewer MUST be rejected with 403 FORBIDDEN and NOT mutate scene
  await assert.rejects(
    () => service.buildAndApply({
      projectId: 'proj-demo',
      mode: 'replace',
      role: 'viewer',
      author: 'bob',
    }),
    (err) => err?.status === 403 && err?.code === 'FORBIDDEN'
  );
  assert.equal(applyCalls.length, 1, 'Viewer rejection must not invoke applyBlueprint');
  assert.ok(auditEvents.length >= 2);
  logPass('5. Service LLM fallback, atomic buildAndApply, and viewer 403 RBAC verified');

  // -------------------------------------------------------------------------
  // 6. Standalone HTTP Server Boot on Ephemeral Port + REST API + HTTP RBAC
  // -------------------------------------------------------------------------
  const standalone = await startStandaloneServer({
    port: 0,
    host: '127.0.0.1',
    componentService: mockComponentService,
    designService: mockDesignService,
    getProjectComm: (pid) => (pid === 'proj-demo' ? { devices: SAMPLE_DEVICES, mappings: SAMPLE_MAPPINGS } : { devices: [], mappings: [] }),
    getProjectMeta: (pid) => ({ id: pid, name: 'Standalone Plant' }),
  });

  try {
    assert.ok(standalone.port > 0, 'Ephemeral port should be assigned');

    // GET /health AND GET /api/plant-orchestrator/health
    const h1 = await apiJson(standalone.url, 'GET', '/health');
    assert.equal(h1.status, 200);
    assert.equal(h1.json.ok, true);
    assert.equal(h1.json.status, 'running');
    assert.equal(h1.json.module, 'plant-orchestrator');
    assert.equal(h1.json.deterministicReady, true);

    const h2 = await apiJson(standalone.url, 'GET', '/api/plant-orchestrator/health');
    assert.equal(h2.status, 200);
    assert.equal(h2.json.ok, true);
    assert.equal(h2.json.status, 'running');

    // POST /parse-reference
    const parsedRef = await apiJson(standalone.url, 'POST', '/parse-reference', {
      processFlowText: 'Raw Tank -> Feed Pump -> Control Valve',
      dexpiXml: dexpiSample,
    });
    assert.equal(parsedRef.status, 200);
    assert.equal(parsedRef.json.ok, true);
    assert.equal(parsedRef.json.topology.equipment.length, 3);
    assert.ok(parsedRef.json.topology.edges.length >= 2);

    // POST /plan & POST /api/plant-orchestrator/plan
    const planHttp = await apiJson(standalone.url, 'POST', '/api/plant-orchestrator/plan', {
      projectId: 'proj-demo',
      strategy: 'deterministic',
      references: { processFlowText: 'Raw Tank -> Feed Pump -> Control Valve' },
    });
    assert.equal(planHttp.status, 200);
    assert.equal(planHttp.json.ok, true);
    assert.equal(planHttp.json.summary.matchedCount, 6);
    assert.equal(planHttp.json.summary.boundTagCount, 18);

    // POST /build-and-apply as viewer (even attempting body role spoof!) -> 403 FORBIDDEN
    const beforeCalls = applyCalls.length;
    const viewerResp = await apiJson(
      standalone.url,
      'POST',
      '/build-and-apply',
      { projectId: 'proj-demo', mode: 'replace', role: 'admin' },
      { 'x-user-role': 'viewer' }
    );
    assert.equal(viewerResp.status, 403);
    assert.equal(viewerResp.json.ok, false);
    assert.equal(viewerResp.json.code, 'FORBIDDEN');
    assert.equal(applyCalls.length, beforeCalls, 'HTTP viewer 403 must not invoke applyBlueprint');

    // POST /api/plant-orchestrator/build-and-apply as engineer -> 200 OK
    const engResp = await apiJson(
      standalone.url,
      'POST',
      '/api/plant-orchestrator/build-and-apply',
      { projectId: 'proj-demo', mode: 'merge', references: { processFlowText: 'Raw Tank -> Feed Pump -> Control Valve' } },
      { 'x-user-role': 'engineer', 'x-user-name': 'lead-eng' }
    );
    assert.equal(engResp.status, 200);
    assert.equal(engResp.json.ok, true);
    assert.equal(engResp.json.mode, 'merge');
    assert.equal(engResp.json.scene.author, 'lead-eng');
    assert.equal(applyCalls.length, beforeCalls + 1);

    // 404 for unknown route
    const notFound = await apiJson(standalone.url, 'GET', '/nonexistent-route');
    assert.equal(notFound.status, 404);
    assert.equal(notFound.json.ok, false);

    logPass(`6. Standalone HTTP server on ephemeral port ${standalone.port} & all REST + RBAC routes verified`);
  } finally {
    await standalone.close();
  }

  // -------------------------------------------------------------------------
  // 7. Mountable Module Factory & MCP Tools Verification
  // -------------------------------------------------------------------------
  const mod = createPlantOrchestratorModule({
    componentService: mockComponentService,
    designService: mockDesignService,
    getProjectComm: () => ({ devices: SAMPLE_DEVICES, mappings: SAMPLE_MAPPINGS }),
  });
  assert.equal(mod.id, 'plant-orchestrator');
  assert.equal(typeof mod.handle, 'function');
  assert.equal(typeof mod.handleHttp, 'function');
  assert.equal(mod.mcpTools.length, 3);

  const tools = createPlantOrchestratorMcpTools(service);
  const toolByName = new Map(tools.map((t) => [t.name, t]));
  assert.ok(toolByName.has('plant_plan_from_project'));
  assert.ok(toolByName.has('plant_build_and_apply'));
  assert.ok(toolByName.has('plant_parse_reference'));

  // Execute plant_parse_reference
  const mcpRef = await toolByName.get('plant_parse_reference').execute({
    processFlowText: 'Tank-1 -> Pump-1 -> Valve-1 -> Tank-2',
  });
  assert.equal(mcpRef.ok, true);
  assert.equal(mcpRef.topology.edges.length, 3);

  // Execute plant_plan_from_project
  const mcpPlan = await toolByName.get('plant_plan_from_project').execute({
    projectId: 'proj-demo',
    strategy: 'deterministic',
    references: { processFlowText: 'Raw Tank -> Feed Pump -> Control Valve' },
  });
  assert.equal(mcpPlan.ok, true);
  assert.equal(mcpPlan.summary.matchedCount, 6);
  assert.equal(mcpPlan.summary.boundTagCount, 18);

  // Execute plant_build_and_apply (engineer succeeds, viewer rejected)
  const mcpBuild = await toolByName.get('plant_build_and_apply').execute(
    { projectId: 'proj-demo', mode: 'replace', references: { processFlowText: 'Raw Tank -> Feed Pump -> Control Valve' } },
    { role: 'engineer', author: 'mcp-agent' }
  );
  assert.equal(mcpBuild.ok, true);
  assert.equal(mcpBuild.scene.author, 'mcp-agent');

  await assert.rejects(
    () => toolByName.get('plant_build_and_apply').execute(
      { projectId: 'proj-demo', mode: 'replace' },
      { role: 'viewer' }
    ),
    (err) => err?.status === 403 && err?.code === 'FORBIDDEN'
  );
  logPass('7. Mountable module bundle & all 3 MCP tools (with RBAC) verified');

  console.log('\nALL PLANT ORCHESTRATOR VERIFICATION CHECKS PASSED!');
}

runTests().catch((err) => {
  console.error('\n[FAIL] Plant Orchestrator verification failed:', err);
  process.exit(1);
});
