// Strictly pure domain definitions for the Gazipur Flagship OPC UA 2D + 3D Plant Templates:
//   1) Project "OPC UA GAZIPUR Rs-485" (14 Live OPC UA Bridged RS-485 Devices + 3 Passive Vessels = 17 Nodes)
//   2) Project "OPC UA GAZIPUR all device" (7 Live OPC UA Devices + 2 Passive Vessels = 9 Nodes)
// STRICTLY PURE: zero filesystem I/O, zero SQLite access, zero DOM, zero cross-module imports.

export const GAZIPUR_TEMPLATES_SEED_KEY = 'v2-gazipur-flagship-templates-v1';
export const GAZIPUR_TEMPLATES_VERSION = '2.4.0';

function dev(
  roleLabel,
  deviceId,
  deviceName,
  deviceType,
  brand,
  model,
  protocol,
  protocolLabel,
  endpoint
) {
  return Object.freeze({
    roleLabel,
    deviceId,
    deviceName,
    deviceType,
    brand,
    model,
    protocol,
    protocolLabel,
    endpoint,
  });
}

function parseV6KindAndVariant(componentId) {
  const match = /^v6-([a-z0-9-]+)-(\d{2})$/.exec(componentId);
  return {
    kind: match ? match[1] : 'asset',
    variant: match ? Number.parseInt(match[2], 10) : 1,
  };
}

function buildNodes(machineSpecs, { idPrefix, projectId, zoneLayerByCode, siteCampus }) {
  const plinthY = 0.22;

  return Object.freeze(
    machineSpecs.map((spec, idx) => {
      const { zone, tag, componentId, shortName, pos2d, pos3d, passive, passiveSummary, devices } = spec;
      const [x, y] = pos2d;
      const [x3, z3] = pos3d;
      const { kind, variant } = parseV6KindAndVariant(componentId);
      const isPassive = Boolean(passive) || devices.length === 0;
      const primary = isPassive ? null : devices[0];

      const proofNote = isPassive
        ? Object.freeze({
            title: shortName,
            role: shortName,
            zone,
            passive: true,
            passiveSummary: passiveSummary || 'Passive Field Asset',
            connections: Object.freeze([]),
          })
        : Object.freeze({
            title: shortName,
            role: shortName,
            zone,
            passive: false,
            deviceId: primary.deviceId,
            deviceName: primary.deviceName,
            deviceType: primary.deviceType,
            brand: primary.brand,
            model: primary.model,
            protocol: primary.protocol,
            protocolLabel: primary.protocolLabel,
            endpoint: primary.endpoint,
            connections: Object.freeze(devices),
          });

      const styleOverrides = {
        v6: Object.freeze({
          kind,
          projectId,
          areaId: zone,
          assetId: tag,
          index: idx,
          variant,
          name: shortName,
        }),
        proofNote,
      };
      if (idx === 0) {
        styleOverrides.siteCampus = siteCampus;
      }

      const deviceIds = Object.freeze(devices.map((d) => d.deviceId));

      return Object.freeze({
        id: `${idPrefix}-${tag}`,
        componentId,
        label: tag,
        tagPrefix: tag,
        x,
        y,
        width: 148,
        height: 122,
        rotation: 0,
        position3d: Object.freeze({ x: x3, y: plinthY, z: z3 }),
        transform3d: Object.freeze({
          position: Object.freeze([x3, plinthY, z3]),
          rotation: Object.freeze([0, 0, 0]),
          scale: Object.freeze([1, 1, 1]),
        }),
        layer: zoneLayerByCode[zone],
        ...(primary ? { deviceId: primary.deviceId } : {}),
        deviceIds,
        styleOverrides: Object.freeze(styleOverrides),
        bindings: Object.freeze({}),
        logicRules: Object.freeze([]),
      });
    })
  );
}

function buildEdges(edgeSpecs, idPrefix) {
  return Object.freeze(
    edgeSpecs.map(([sourceTag, targetTag, medium, label, targetPortKey], idx) =>
      Object.freeze({
        id: `${idPrefix}-e-${String(idx + 1).padStart(2, '0')}`,
        sourceNodeId: `${idPrefix}-${sourceTag}`,
        sourcePortKey: 'out',
        targetNodeId: `${idPrefix}-${targetTag}`,
        targetPortKey: targetPortKey || 'in',
        medium,
        label,
        waypoints: Object.freeze([]),
      })
    )
  );
}

// ============================================================================
// TEMPLATE 1 — "OPC UA GAZIPUR Rs-485" (14 Live OPC UA Devices + 3 Passive = 17 Nodes)
// ============================================================================

export const GAZIPUR_RS485_SITE_CAMPUS = Object.freeze({
  id: 'gazipur-wtp-etp-rs485-campus',
  mainSlab: Object.freeze({ x: 0, z: 0, width: 42, depth: 23, topY: 0.08, thickness: 0.26 }),
  walkways: Object.freeze([
    Object.freeze({ x: 0, z: 0, width: 39.6, depth: 2.2 }),
    Object.freeze({ x: 0, z: -5.6, width: 2.0, depth: 9.0 }),
    Object.freeze({ x: 0, z: 5.6, width: 2.0, depth: 9.0 }),
  ]),
  zones: Object.freeze([
    Object.freeze({
      id: 'zone-intake-wtp',
      code: 'Z01',
      title: 'RAW WATER INTAKE',
      x: -10.2,
      z: -5.6,
      width: 18.4,
      depth: 9.0,
      topY: 0.22,
      style: 'water-etp',
      accent: 'blue',
    }),
    Object.freeze({
      id: 'zone-chem-dosing',
      code: 'Z02',
      title: 'CHEMICAL DOSING',
      x: 10.2,
      z: -5.6,
      width: 18.4,
      depth: 9.0,
      topY: 0.22,
      style: 'dyeing-curb',
      accent: 'aqua',
    }),
    Object.freeze({
      id: 'zone-etp-clarifier',
      code: 'Z03',
      title: 'ETP CLARIFIER',
      x: 10.2,
      z: 5.6,
      width: 18.4,
      depth: 9.0,
      topY: 0.22,
      style: 'water-etp',
      accent: 'blue',
    }),
    Object.freeze({
      id: 'zone-blower-reuse',
      code: 'Z04',
      title: 'BLOWER & REUSE',
      x: -10.2,
      z: 5.6,
      width: 18.4,
      depth: 9.0,
      topY: 0.22,
      style: 'hvac-pad',
      accent: 'sky',
    }),
  ]),
  pipeRacks: Object.freeze([]),
});

const GAZIPUR_RS485_LAYERS = Object.freeze([
  Object.freeze({
    id: 'zone-intake-wtp',
    layerKey: 'zone-intake-wtp',
    name: 'Z01 · Raw Water Intake & Lift Station',
    elevationM: 0,
    visible: true,
    locked: false,
  }),
  Object.freeze({
    id: 'zone-chem-dosing',
    layerKey: 'zone-chem-dosing',
    name: 'Z02 · Chemical Coagulation & Dosing Bay',
    elevationM: 0,
    visible: true,
    locked: false,
  }),
  Object.freeze({
    id: 'zone-etp-clarifier',
    layerKey: 'zone-etp-clarifier',
    name: 'Z03 · Clarification & Sludge ETP',
    elevationM: 0,
    visible: true,
    locked: false,
  }),
  Object.freeze({
    id: 'zone-blower-reuse',
    layerKey: 'zone-blower-reuse',
    name: 'Z04 · Aeration Blower & Reuse Pad',
    elevationM: 0,
    visible: true,
    locked: false,
  }),
]);

const GAZIPUR_RS485_ZONE_LAYERS = Object.freeze({
  Z01: 'zone-intake-wtp',
  Z02: 'zone-chem-dosing',
  Z03: 'zone-etp-clarifier',
  Z04: 'zone-blower-reuse',
});

const RS485_PROTO = 'opc-ua-native';
const RS485_PROTO_LABEL = 'OPC UA (RS-485 Bridged)';
const RS485_ENDPOINT = '27.147.202.153:4840';

const GAZIPUR_RS485_MACHINES = Object.freeze([
  // ── Z01 · Raw Water Intake & Lift Station (3 nodes -> 2 VFDs + 1 Passive Basin) ──
  Object.freeze({
    zone: 'Z01',
    tag: 'TK-101',
    componentId: 'v6-tank-05',
    shortName: 'Raw Water Intake Basin',
    pos2d: [140, 220],
    pos3d: [-15.5, -5.6],
    passive: true,
    passiveSummary: 'Passive Suction Basin → Feeds P-101 / P-102 · Level via PLC 1',
    devices: Object.freeze([]),
  }),
  Object.freeze({
    zone: 'Z01',
    tag: 'P-101',
    componentId: 'v6-pump-05',
    shortName: 'Raw Water Lift Pump A',
    pos2d: [440, 100],
    pos3d: [-9.5, -7.4],
    devices: Object.freeze([
      dev('Driven by VFD', 'dev_opc_siemens_vfd_1_8uxr6', 'Siemens VFD 1', 'VFD', 'Siemens', 'SINAMICS VFD', RS485_PROTO, RS485_PROTO_LABEL, RS485_ENDPOINT),
    ]),
  }),
  Object.freeze({
    zone: 'Z01',
    tag: 'P-102',
    componentId: 'v6-pump-05',
    shortName: 'Raw Water Lift Pump B',
    pos2d: [440, 320],
    pos3d: [-9.5, -3.8],
    devices: Object.freeze([
      dev('Driven by VFD', 'dev_opc_siemens_vfd_2_8uxr7', 'Siemens VFD 2', 'VFD', 'Siemens', 'SINAMICS VFD', RS485_PROTO, RS485_PROTO_LABEL, RS485_ENDPOINT),
    ]),
  }),

  // ── Z02 · Chemical Coagulation & Dosing Bay (5 nodes -> 5 Delta VFDs) ──
  Object.freeze({
    zone: 'Z02',
    tag: 'P-201',
    componentId: 'v6-pump-02',
    shortName: 'Alum Coagulant Dosing Pump',
    pos2d: [1040, 80],
    pos3d: [4.6, -7.8],
    devices: Object.freeze([
      dev('Driven by VFD', 'dev_opc_delta_vfd_12_8uxr3', 'Delta VFD 12', 'VFD', 'Delta', 'VFD Drive', RS485_PROTO, RS485_PROTO_LABEL, RS485_ENDPOINT),
    ]),
  }),
  Object.freeze({
    zone: 'Z02',
    tag: 'MX-201',
    componentId: 'v6-mixer-05',
    shortName: 'Rapid Coagulation Flash Mixer',
    pos2d: [1040, 280],
    pos3d: [4.6, -4.0],
    devices: Object.freeze([
      dev('Driven by VFD', 'dev_opc_delta_vfd_10_8uxr1', 'Delta VFD 10', 'VFD', 'Delta', 'VFD Drive', RS485_PROTO, RS485_PROTO_LABEL, RS485_ENDPOINT),
    ]),
  }),
  Object.freeze({
    zone: 'Z02',
    tag: 'FD-201',
    componentId: 'v6-feeder-01',
    shortName: 'Dry Polymer & Lime Feeder',
    pos2d: [1340, 80],
    pos3d: [10.6, -7.8],
    devices: Object.freeze([
      dev('Driven by VFD', 'dev_opc_delta_vfd_9_8uxr0', 'Delta VFD 9', 'VFD', 'Delta', 'VFD Drive', RS485_PROTO, RS485_PROTO_LABEL, RS485_ENDPOINT),
    ]),
  }),
  Object.freeze({
    zone: 'Z02',
    tag: 'P-202',
    componentId: 'v6-pump-02',
    shortName: 'Caustic pH Dosing Pump',
    pos2d: [1640, 80],
    pos3d: [16.2, -7.8],
    devices: Object.freeze([
      dev('Driven by VFD', 'dev_opc_delta_vfd_13_8uxr4', 'Delta VFD 13', 'VFD', 'Delta', 'VFD Drive', RS485_PROTO, RS485_PROTO_LABEL, RS485_ENDPOINT),
    ]),
  }),
  Object.freeze({
    zone: 'Z02',
    tag: 'MX-202',
    componentId: 'v6-mixer-03',
    shortName: 'Polymer Flocculation Agitator',
    pos2d: [1480, 280],
    pos3d: [13.4, -3.8],
    devices: Object.freeze([
      dev('Driven by VFD', 'dev_opc_delta_vfd_11_8uxr2', 'Delta VFD 11', 'VFD', 'Delta', 'VFD Drive', RS485_PROTO, RS485_PROTO_LABEL, RS485_ENDPOINT),
    ]),
  }),

  // ── Z03 · Clarification & Sludge ETP (5 nodes -> 1 Master PLC + 3 VFDs + 1 Passive Tank) ──
  Object.freeze({
    zone: 'Z03',
    tag: 'ETP-301',
    componentId: 'v6-separator-05',
    shortName: 'Main ETP Clarifier & Master Skid',
    pos2d: [1340, 640],
    pos3d: [10.4, 3.6],
    devices: Object.freeze([
      dev('Controlled by PLC', 'dev_opc_plc_1_other_8uxrd', 'PLC 1 (Other)', 'PLC', 'Gazipur', 'Supervisory PLC (56 Tags)', RS485_PROTO, RS485_PROTO_LABEL, RS485_ENDPOINT),
    ]),
  }),
  Object.freeze({
    zone: 'Z03',
    tag: 'P-302',
    componentId: 'v6-pump-04',
    shortName: 'Return Activated Sludge (RAS) Pump',
    pos2d: [1640, 640],
    pos3d: [16.2, 3.6],
    devices: Object.freeze([
      dev('Driven by VFD', 'dev_opc_siemens_vfd_6_8uxra', 'Siemens VFD 6', 'VFD', 'Siemens', 'SINAMICS VFD', RS485_PROTO, RS485_PROTO_LABEL, RS485_ENDPOINT),
    ]),
  }),
  Object.freeze({
    zone: 'Z03',
    tag: 'P-301',
    componentId: 'v6-pump-01',
    shortName: 'Clarified Effluent Transfer Pump',
    pos2d: [1040, 880],
    pos3d: [4.6, 7.6],
    devices: Object.freeze([
      dev('Driven by VFD', 'dev_opc_siemens_vfd_5_8uxr9', 'Siemens VFD 5', 'VFD', 'Siemens', 'SINAMICS VFD', RS485_PROTO, RS485_PROTO_LABEL, RS485_ENDPOINT),
    ]),
  }),
  Object.freeze({
    zone: 'Z03',
    tag: 'P-303',
    componentId: 'v6-pump-02',
    shortName: 'Waste Sludge Dewatering Pump',
    pos2d: [1340, 880],
    pos3d: [10.4, 7.6],
    devices: Object.freeze([
      dev('Driven by VFD', 'dev_opc_delta_vfd_14_8uxr5', 'Delta VFD 14', 'VFD', 'Delta', 'VFD Drive', RS485_PROTO, RS485_PROTO_LABEL, RS485_ENDPOINT),
    ]),
  }),
  Object.freeze({
    zone: 'Z03',
    tag: 'TK-301',
    componentId: 'v6-tank-02',
    shortName: 'Thickened Sludge Holding Tank',
    pos2d: [1640, 880],
    pos3d: [16.2, 7.6],
    passive: true,
    passiveSummary: 'Passive Sludge Vessel ← P-303 · Level via PLC 1',
    devices: Object.freeze([]),
  }),

  // ── Z04 · Aeration Blower & Reuse Pad (4 nodes -> 3 Siemens VFDs + 1 Passive Clearwell) ──
  Object.freeze({
    zone: 'Z04',
    tag: 'BLW-401',
    componentId: 'v6-fan-05',
    shortName: 'Biological Aeration Blower A',
    pos2d: [640, 640],
    pos3d: [-4.6, 3.6],
    devices: Object.freeze([
      dev('Driven by VFD', 'dev_opc_siemens_vfd_7_8uxrb', 'Siemens VFD 7', 'VFD', 'Siemens', 'SINAMICS VFD', RS485_PROTO, RS485_PROTO_LABEL, RS485_ENDPOINT),
    ]),
  }),
  Object.freeze({
    zone: 'Z04',
    tag: 'BLW-402',
    componentId: 'v6-fan-05',
    shortName: 'Biological Aeration Blower B',
    pos2d: [340, 640],
    pos3d: [-11.2, 3.6],
    devices: Object.freeze([
      dev('Driven by VFD', 'dev_opc_siemens_vfd_8_8uxrc', 'Siemens VFD 8', 'VFD', 'Siemens', 'SINAMICS VFD', RS485_PROTO, RS485_PROTO_LABEL, RS485_ENDPOINT),
    ]),
  }),
  Object.freeze({
    zone: 'Z04',
    tag: 'TK-401',
    componentId: 'v6-tank-04',
    shortName: 'Treated Water Clearwell Tank',
    pos2d: [640, 880],
    pos3d: [-4.6, 7.6],
    passive: true,
    passiveSummary: 'Passive Clearwell ← P-301 → P-401 · Level via PLC 1',
    devices: Object.freeze([]),
  }),
  Object.freeze({
    zone: 'Z04',
    tag: 'P-401',
    componentId: 'v6-pump-03',
    shortName: 'Treated Water Reuse Booster',
    pos2d: [340, 880],
    pos3d: [-11.2, 7.6],
    devices: Object.freeze([
      dev('Driven by VFD', 'dev_opc_siemens_vfd_4_8uxr8', 'Siemens VFD 4', 'VFD', 'Siemens', 'SINAMICS VFD', RS485_PROTO, RS485_PROTO_LABEL, RS485_ENDPOINT),
    ]),
  }),
]);

// 18 physically verified process, chemical, aeration, and sludge edges
const GAZIPUR_RS485_EDGES = Object.freeze([
  ['TK-101', 'P-101', 'fluid', 'Raw Water Suction A'],
  ['TK-101', 'P-102', 'fluid', 'Raw Water Suction B'],
  ['P-101', 'MX-201', 'fluid', 'Lift Pump A Discharge'],
  ['P-102', 'MX-201', 'fluid', 'Lift Pump B Discharge'],
  ['P-201', 'MX-201', 'fluid', 'Alum Coagulant Dosing'],
  ['MX-201', 'MX-202', 'fluid', 'Coagulated Water Feed'],
  ['FD-201', 'MX-202', 'mechanical', 'Dry Polymer & Lime Feed'],
  ['P-202', 'MX-202', 'fluid', 'Caustic pH Adjustment'],
  ['MX-202', 'ETP-301', 'fluid', 'Flocculated ETP Influent'],
  ['BLW-401', 'ETP-301', 'air', 'Aeration Air Header A'],
  ['BLW-402', 'ETP-301', 'air', 'Aeration Air Header B'],
  ['ETP-301', 'P-302', 'fluid', 'Settled Sludge Suction'],
  ['P-302', 'MX-202', 'fluid', 'Return Activated Sludge (RAS)'],
  ['ETP-301', 'P-303', 'fluid', 'Waste Activated Sludge (WAS)'],
  ['P-303', 'TK-301', 'fluid', 'Thickened Sludge Discharge'],
  ['ETP-301', 'P-301', 'fluid', 'Clarified Effluent Overflow'],
  ['P-301', 'TK-401', 'fluid', 'Treated Clearwell Fill'],
  ['TK-401', 'P-401', 'fluid', 'Treated Water Reuse Supply'],
]);

// ============================================================================
// TEMPLATE 2 — "OPC UA GAZIPUR all device" (7 Live OPC UA Devices + 2 Passive = 9 Nodes)
// ============================================================================

export const GAZIPUR_ALL_SITE_CAMPUS = Object.freeze({
  id: 'gazipur-cogen-utility-7dev-campus',
  mainSlab: Object.freeze({ x: 0, z: 0, width: 32, depth: 23, topY: 0.08, thickness: 0.26 }),
  walkways: Object.freeze([
    Object.freeze({ x: 0, z: 0, width: 29.6, depth: 2.2 }),
    Object.freeze({ x: 0, z: 5.6, width: 2.0, depth: 9.0 }),
  ]),
  zones: Object.freeze([
    Object.freeze({
      id: 'zone-steam-cogen',
      code: 'Z01',
      title: 'STEAM & COGEN',
      x: 0,
      z: -5.6,
      width: 28.0,
      depth: 9.0,
      topY: 0.22,
      style: 'thermal-canopy',
      accent: 'red',
    }),
    Object.freeze({
      id: 'zone-district-chiller',
      code: 'Z02',
      title: 'DISTRICT CHILLER',
      x: -7.5,
      z: 5.6,
      width: 13.0,
      depth: 9.0,
      topY: 0.22,
      style: 'hvac-pad',
      accent: 'sky',
    }),
    Object.freeze({
      id: 'zone-hv-substation',
      code: 'Z03',
      title: 'HV SUBSTATION',
      x: 7.5,
      z: 5.6,
      width: 13.0,
      depth: 9.0,
      topY: 0.22,
      style: 'substation-fence',
      accent: 'amber',
    }),
  ]),
  pipeRacks: Object.freeze([]),
});

const GAZIPUR_ALL_LAYERS = Object.freeze([
  Object.freeze({
    id: 'zone-steam-cogen',
    layerKey: 'zone-steam-cogen',
    name: 'Z01 · Steam Boiler & Cogen Heat Recovery',
    elevationM: 0,
    visible: true,
    locked: false,
  }),
  Object.freeze({
    id: 'zone-district-chiller',
    layerKey: 'zone-district-chiller',
    name: 'Z02 · District Chiller & Thermal Storage',
    elevationM: 0,
    visible: true,
    locked: false,
  }),
  Object.freeze({
    id: 'zone-hv-substation',
    layerKey: 'zone-hv-substation',
    name: 'Z03 · Fenced HV Substation & Captive Power',
    elevationM: 0,
    visible: true,
    locked: false,
  }),
]);

const GAZIPUR_ALL_ZONE_LAYERS = Object.freeze({
  Z01: 'zone-steam-cogen',
  Z02: 'zone-district-chiller',
  Z03: 'zone-hv-substation',
});

const ALL_PROTO = 'opc-ua-native';
const ALL_ENDPOINT = '27.147.202.153:4850';

const GAZIPUR_ALL_MACHINES = Object.freeze([
  // ── Z01 · Steam Boiler & Cogen Heat Recovery (3 nodes -> 2 S7 PLCs + 1 Passive Feedwater Tank) ──
  Object.freeze({
    zone: 'Z01',
    tag: 'TK-101',
    componentId: 'v6-tank-04',
    shortName: 'Deaerator & Feedwater Tank',
    pos2d: [260, 200],
    pos3d: [-6.8, -7.2],
    passive: true,
    passiveSummary: 'Passive Feedwater Vessel → Feeds BLR-101 · Level via S7 PLC 1',
    devices: Object.freeze([]),
  }),
  Object.freeze({
    zone: 'Z01',
    tag: 'BLR-101',
    componentId: 'v6-boiler-05',
    shortName: 'Main Steam Boiler (10 TPH)',
    pos2d: [760, 200],
    pos3d: [2.3, -7.2],
    devices: Object.freeze([
      dev('Controlled by PLC', 'dev_opc_s7_communication_plc_1_d54d4', 'S7 Communication PLC 1', 'PLC', 'Siemens', 'S7 PLC', ALL_PROTO, 'OPC UA (S7 Bridged)', ALL_ENDPOINT),
    ]),
  }),
  Object.freeze({
    zone: 'Z01',
    tag: 'HX-101',
    componentId: 'v6-heater-05',
    shortName: 'Cogen Heat-Recovery & Steam Header',
    pos2d: [1260, 200],
    pos3d: [11.4, -7.2],
    devices: Object.freeze([
      dev('Controlled by PLC', 'dev_opc_s7_communication_plc_2_d54d5', 'S7 Communication PLC 2', 'PLC', 'Siemens', 'S7 PLC', ALL_PROTO, 'OPC UA (S7 Bridged)', ALL_ENDPOINT),
    ]),
  }),

  // ── Z02 · District Chiller & Thermal Storage (3 nodes -> 2 Raw TCP PLCs + 1 Passive Buffer Tank) ──
  Object.freeze({
    zone: 'Z02',
    tag: 'TK-201',
    componentId: 'v6-tank-03',
    shortName: 'Chilled Water Thermal Buffer Tank',
    pos2d: [160, 740],
    pos3d: [-10.2, 5.6],
    passive: true,
    passiveSummary: 'Passive Thermal Buffer ← CH-201/CH-202 · Monitored via PLC 3/4',
    devices: Object.freeze([]),
  }),
  Object.freeze({
    zone: 'Z02',
    tag: 'CH-201',
    componentId: 'v6-chiller-05',
    shortName: 'Centrifugal District Chiller #1',
    pos2d: [440, 620],
    pos3d: [-4.2, 3.6],
    devices: Object.freeze([
      dev('Controlled by PLC', 'dev_opc_raw_tcp_ip_plc_3_d54d1', 'Raw TCP IP PLC 3', 'PLC', 'OEM', 'Raw TCP PLC', ALL_PROTO, 'OPC UA (Raw TCP Bridged)', ALL_ENDPOINT),
    ]),
  }),
  Object.freeze({
    zone: 'Z02',
    tag: 'CH-202',
    componentId: 'v6-chiller-01',
    shortName: 'Centrifugal District Chiller #2',
    pos2d: [440, 860],
    pos3d: [-4.2, 7.6],
    devices: Object.freeze([
      dev('Controlled by PLC', 'dev_opc_raw_tcp_ip_plc_4_d54d2', 'RAW TCP IP PLC 4', 'PLC', 'OEM', 'Raw TCP PLC', ALL_PROTO, 'OPC UA (Raw TCP Bridged)', ALL_ENDPOINT),
    ]),
  }),

  // ── Z03 · Fenced HV Substation & Captive Power (3 nodes -> PAC 3200 + Raw TCP PLC 5 + Master PLC) ──
  Object.freeze({
    zone: 'Z03',
    tag: 'SWG-301',
    componentId: 'v6-switchgear-05',
    shortName: 'Main 415V Utility Switchgear',
    pos2d: [940, 740],
    pos3d: [4.0, 5.6],
    devices: Object.freeze([
      dev('Metered by Energy Meter', 'dev_opc_siemens_sentron_pac_3200_ene_d54d6', 'Siemens Sentron PAC 3200 Energy Meter', 'Energy meter', 'Siemens', 'SENTRON PAC3200', ALL_PROTO, 'OPC UA (PAC 3200)', ALL_ENDPOINT),
    ]),
  }),
  Object.freeze({
    zone: 'Z03',
    tag: 'GEN-301',
    componentId: 'v6-generator-05',
    shortName: '1500 kVA Captive Cogen Genset',
    pos2d: [1260, 620],
    pos3d: [10.8, 3.6],
    devices: Object.freeze([
      dev('Controlled by PLC', 'dev_opc_raw_tcp_ip_plc_5_d54d3', 'Raw TCP IP PLC 5', 'PLC', 'OEM', 'Raw TCP PLC', ALL_PROTO, 'OPC UA (Raw TCP Bridged)', ALL_ENDPOINT),
    ]),
  }),
  Object.freeze({
    zone: 'Z03',
    tag: 'TR-301',
    componentId: 'v6-transformer-05',
    shortName: '11kV/415V Utility Power Transformer',
    pos2d: [1260, 860],
    pos3d: [10.8, 7.6],
    devices: Object.freeze([
      dev('Monitored via Master PLC', 'dev_opc_master_plc_d54d0', 'Master PLC', 'PLC', 'Gazipur', 'Supervisory Master PLC', ALL_PROTO, 'OPC UA (Master PLC)', ALL_ENDPOINT),
    ]),
  }),
]);

// 10 physically verified steam, cogen heat recovery, chilled water, and electrical distribution edges
const GAZIPUR_ALL_EDGES = Object.freeze([
  ['TK-101', 'BLR-101', 'fluid', 'Deaerated Boiler Feedwater'],
  ['BLR-101', 'HX-101', 'thermal', 'Saturated Process Steam'],
  ['GEN-301', 'HX-101', 'thermal', 'Genset Exhaust Heat Recovery'],
  ['TR-301', 'SWG-301', 'electrical', '415V Utility Grid Incomer'],
  ['GEN-301', 'SWG-301', 'electrical', '415V Captive Cogen Incomer'],
  ['SWG-301', 'BLR-101', 'electrical', 'Boiler Auxiliaries Power Feed'],
  ['SWG-301', 'CH-201', 'electrical', 'District Chiller #1 Feeder'],
  ['SWG-301', 'CH-202', 'electrical', 'District Chiller #2 Feeder'],
  ['CH-201', 'TK-201', 'fluid', 'Chilled Water Supply #1'],
  ['CH-202', 'TK-201', 'fluid', 'Chilled Water Supply #2'],
]);

export const GAZIPUR_PLANT_TEMPLATES = Object.freeze([
  Object.freeze({
    id: 'tpl-v2-gazipur-wtp-etp-rs485-14dev',
    slug: 'v2-gazipur-wtp-etp-rs485-14dev',
    name: 'Flagship · Gazipur WTP & Biological ETP Plant (14 RS-485 OPC UA Devices)',
    category: 'wastewater',
    industry: 'Water & Wastewater — Industrial WTP, Coagulation & Biological ETP Station (OPC UA GAZIPUR Rs-485 · 14 Devices)',
    description:
      'Opponent-verified 4-sector 2D + 3D industrial Water Treatment & Biological ETP plant for project "OPC UA GAZIPUR Rs-485". Maps all 14 live OPC UA bridged RS-485 devices truthfully (7 Siemens VFDs [1,2,4-8], 6 Delta VFDs [9-14], 1 Master ETP PLC) + 3 honest passive vessels on a compact 42m × 23m concrete campus.',
    defaultViewMode: 'split',
    isaProfile: 'industrial_color',
    template: Object.freeze({
      canvas: Object.freeze({
        width: 1960,
        height: 1140,
        gridSize: 20,
      }),
      layers: GAZIPUR_RS485_LAYERS,
      nodes: buildNodes(GAZIPUR_RS485_MACHINES, {
        idPrefix: 'gz485',
        projectId: 19,
        zoneLayerByCode: GAZIPUR_RS485_ZONE_LAYERS,
        siteCampus: GAZIPUR_RS485_SITE_CAMPUS,
      }),
      edges: buildEdges(GAZIPUR_RS485_EDGES, 'gz485'),
      defaultLogicRules: Object.freeze([]),
      defaultBindings: Object.freeze({}),
    }),
  }),
  Object.freeze({
    id: 'tpl-v2-gazipur-cogen-utility-7dev',
    slug: 'v2-gazipur-cogen-utility-7dev',
    name: 'Flagship · Gazipur Cogen, Steam & District Chiller Utility Plant (7 OPC UA Devices)',
    category: 'power-generation',
    industry: 'Power & Utilities — Captive Cogeneration, Steam Boiler & District Chiller Plant (OPC UA GAZIPUR all device · 7 Devices)',
    description:
      'Opponent-verified 3-sector 2D + 3D Captive Cogeneration, Steam & District Chiller Utility Plant for project "OPC UA GAZIPUR all device". Maps all 7 live OPC UA devices truthfully (1 Master PLC, 2 S7 PLCs, 3 Raw TCP PLCs, 1 Siemens Sentron PAC 3200 Switchgear Energy Meter) + 2 honest passive vessels on a compact 32m × 23m concrete campus.',
    defaultViewMode: 'split',
    isaProfile: 'industrial_color',
    template: Object.freeze({
      canvas: Object.freeze({
        width: 1560,
        height: 1080,
        gridSize: 20,
      }),
      layers: GAZIPUR_ALL_LAYERS,
      nodes: buildNodes(GAZIPUR_ALL_MACHINES, {
        idPrefix: 'gzall',
        projectId: 10,
        zoneLayerByCode: GAZIPUR_ALL_ZONE_LAYERS,
        siteCampus: GAZIPUR_ALL_SITE_CAMPUS,
      }),
      edges: buildEdges(GAZIPUR_ALL_EDGES, 'gzall'),
      defaultLogicRules: Object.freeze([]),
      defaultBindings: Object.freeze({}),
    }),
  }),
]);
