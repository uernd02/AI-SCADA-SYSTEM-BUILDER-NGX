// Strictly pure domain definition for the Flagship 65-Device Composite Textile, Utility & Solar Hybrid Plant.
// STRICTLY PURE: zero filesystem I/O, zero SQLite access, zero DOM, zero cross-module imports.

export const FLAGSHIP_65_TEMPLATE_SEED_KEY = 'v2-flagship-textile-65dev-template-v1';
export const FLAGSHIP_65_TEMPLATE_REFRESH_KEY = 'v2-flagship-textile-65dev-real-scada-v5';
export const FLAGSHIP_65_TEMPLATE_VERSION = '2.5.0';
export const FLAGSHIP_65_ZONE_TEMPLATES_SEED_KEY = 'v2-flagship-textile-65dev-zone-templates-v1';
export const FLAGSHIP_65_ZONE_TEMPLATES_REFRESH_KEY = 'v2-flagship-textile-65dev-zone-templates-refresh-v1';
export const FLAGSHIP_65_ZONE_TEMPLATES_VERSION = '2.5.0';

export const FLAGSHIP_65_SITE_CAMPUS = Object.freeze({
  id: 'flagship-textile-65-campus',
  mainSlab: Object.freeze({ x: 5.5, z: 0, width: 67, depth: 38, topY: 0.08, thickness: 0.26 }),
  walkways: Object.freeze([
    // Horizontal paved avenues separating North, Center, and South sectors
    Object.freeze({ x: 5.5, z: -6.0, width: 64, depth: 2.0 }),
    Object.freeze({ x: 5.5, z: 5.75, width: 64, depth: 2.4 }),
    // Vertical paved aisles separating adjacent zones
    Object.freeze({ x: 1.0, z: -11.75, width: 1.8, depth: 9.5 }),
    Object.freeze({ x: -3.0, z: -0.25, width: 1.8, depth: 9.5 }),
    Object.freeze({ x: 19.875, z: -0.25, width: 1.55, depth: 9.5 }),
    Object.freeze({ x: -6.625, z: 11.75, width: 2.05, depth: 9.5 }),
    // Paved avenue separating Z07B Solar PV Yard (outside fence) from Z07A Fenced HV Substation
    Object.freeze({ x: 9.5, z: 11.75, width: 1.8, depth: 9.5 }),
  ]),
  zones: Object.freeze([
    Object.freeze({
      id: 'zone-water-etp',
      code: 'Z01',
      title: 'WATER & ETP',
      x: -12.5,
      z: -11.75,
      width: 25.0,
      depth: 9.5,
      topY: 0.22,
      style: 'water-etp',
      accent: 'blue',
    }),
    Object.freeze({
      id: 'zone-thermal',
      code: 'Z02',
      title: 'BOILER & CHILLER',
      x: 14.5,
      z: -11.75,
      width: 25.0,
      depth: 9.5,
      topY: 0.22,
      style: 'thermal-canopy',
      accent: 'red',
    }),
    Object.freeze({
      id: 'zone-dyeing',
      code: 'Z03',
      title: 'DYEING HALL',
      x: -14.5,
      z: -0.25,
      width: 21.0,
      depth: 9.5,
      topY: 0.22,
      style: 'dyeing-curb',
      accent: 'aqua',
    }),
    Object.freeze({
      id: 'zone-finishing',
      code: 'Z04',
      title: 'STENTER & ROLLING',
      x: 8.5,
      z: -0.25,
      width: 21.0,
      depth: 9.5,
      topY: 0.22,
      style: 'rolling-mill',
      accent: 'amber',
    }),
    Object.freeze({
      id: 'zone-packaging',
      code: 'Z05',
      title: 'ROBOTICS & DISPATCH',
      x: 28.5,
      z: -0.25,
      width: 15.5,
      depth: 9.5,
      topY: 0.22,
      style: 'dispatch-gantry',
      accent: 'gold',
    }),
    Object.freeze({
      id: 'zone-hvac-air',
      code: 'Z06',
      title: 'AIR & HVAC LAB',
      x: -16.5,
      z: 11.75,
      width: 17.5,
      depth: 9.5,
      topY: 0.22,
      style: 'hvac-pad',
      accent: 'sky',
    }),
    Object.freeze({
      id: 'zone-solar-yard',
      code: 'Z07B',
      title: 'SOLAR PV YARD',
      x: 1.5,
      z: 11.75,
      width: 14.0,
      depth: 9.5,
      topY: 0.22,
      style: 'solar-yard',
      accent: 'green',
    }),
    Object.freeze({
      id: 'zone-substation',
      code: 'Z07A',
      title: 'HV SUBSTATION',
      x: 17.5,
      z: 11.75,
      width: 14.0,
      depth: 9.5,
      topY: 0.22,
      style: 'substation-fence',
      accent: 'amber',
    }),
  ]),
  // Clean open-sightline campus (no cluttering overhead pipe-rack bridges across walkways)
  pipeRacks: Object.freeze([]),
});

const PLANT_LAYERS = Object.freeze([
  Object.freeze({
    id: 'zone-water-etp',
    layerKey: 'zone-water-etp',
    name: 'Z01 · Water Intake, WTP & ETP Recycling',
    elevationM: 0,
    visible: true,
    locked: false,
  }),
  Object.freeze({
    id: 'zone-thermal',
    layerKey: 'zone-thermal',
    name: 'Z02 · Steam Boiler House & Chiller Utility',
    elevationM: 0,
    visible: true,
    locked: false,
  }),
  Object.freeze({
    id: 'zone-dyeing',
    layerKey: 'zone-dyeing',
    name: 'Z03 · Dyeing, Chemical Dosing & Agitator Hall',
    elevationM: 0,
    visible: true,
    locked: false,
  }),
  Object.freeze({
    id: 'zone-finishing',
    layerKey: 'zone-finishing',
    name: 'Z04 · Stenter Drying, Tension Rolling & Finishing',
    elevationM: 0,
    visible: true,
    locked: false,
  }),
  Object.freeze({
    id: 'zone-packaging',
    layerKey: 'zone-packaging',
    name: 'Z05 · Automated Robotics, Packing & Gantry Dispatch',
    elevationM: 0,
    visible: true,
    locked: false,
  }),
  Object.freeze({
    id: 'zone-hvac-air',
    layerKey: 'zone-hvac-air',
    name: 'Z06 · Compressed Air, HVAC & Textile Lab',
    elevationM: 0,
    visible: true,
    locked: false,
  }),
  Object.freeze({
    id: 'zone-solar-yard',
    layerKey: 'zone-solar-yard',
    name: 'Z07B · Outdoor Solar PV Yard & Inverters',
    elevationM: 0,
    visible: true,
    locked: false,
  }),
  Object.freeze({
    id: 'zone-substation',
    layerKey: 'zone-substation',
    name: 'Z07A · Fenced HV Substation, BESS & Standby Genset',
    elevationM: 0,
    visible: true,
    locked: false,
  }),
]);

const ZONE_LAYER_BY_CODE = Object.freeze({
  Z01: 'zone-water-etp',
  Z02: 'zone-thermal',
  Z03: 'zone-dyeing',
  Z04: 'zone-finishing',
  Z05: 'zone-packaging',
  Z06: 'zone-hvac-air',
  Z07B: 'zone-solar-yard',
  Z07A: 'zone-substation',
});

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

// Authentic 61 physical field machines binding ALL 65/65 unique database devices truthfully:
// 53 single-device field machines + 6 multi-device master skids (controller + co-bound Local HMI)
// + 2 passive outdoor Solar PV arrays feeding grid-tie & hybrid inverters.
const MACHINE_SPECS = Object.freeze([
  // ── Z01 · Water Intake, WTP & ETP Recycling (10 nodes -> 11 DB devices) ──
  // Top row (WTP): Intake -> Parallel Pumps -> Media Filtration -> RO Soft Water Storage
  Object.freeze({
    zone: 'Z01',
    tag: 'WTP-101',
    componentId: 'v6-tank-05',
    shortName: 'Raw Water Intake Package',
    pos2d: [80, 80],
    pos3d: [-22.5, -14.2],
    devices: [
      dev('Controlled by PLC', 'dev_mxx4w23k', 'plc-kinco-k6155-ip-022', 'PLC', 'Kinco', 'K615S-16DT', 'modbus-tcp', 'Modbus TCP', '192.168.0.22:502'),
    ],
  }),
  Object.freeze({
    zone: 'Z01',
    tag: 'P-101',
    componentId: 'v6-pump-01',
    shortName: 'Raw Water Pump A',
    pos2d: [300, 80],
    pos3d: [-17.5, -14.2],
    devices: [
      dev('Driven by VFD', 'dev_mxx2swym', 'vfd-siemens-v20-slave-2', 'VFD', 'Siemens', 'SINAMICS V20', 'modbus-rtu', 'Modbus RTU', 'COM4 · Slave 2'),
    ],
  }),
  Object.freeze({
    zone: 'Z01',
    tag: 'P-102',
    componentId: 'v6-pump-01',
    shortName: 'Raw Water Pump B',
    pos2d: [520, 80],
    pos3d: [-12.5, -14.2],
    devices: [
      dev('Driven by VFD', 'dev_mxx5hlot', 'vfd-siemens-v20-slave-3', 'VFD', 'Siemens', 'SINAMICS V20', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 3'),
    ],
  }),
  Object.freeze({
    zone: 'Z01',
    tag: 'WTP-102',
    componentId: 'v6-filter-01',
    shortName: 'Sand & Carbon Filtration Skid',
    pos2d: [740, 80],
    pos3d: [-7.5, -14.2],
    devices: [
      dev('Controlled by PLC', 'dev_mxx53x39', 'plc-siemens-s71200-1215-ip-33', 'PLC', 'Siemens', 'S7-1200 1215C', 'modbus-tcp', 'Modbus TCP', '192.168.0.33:502'),
    ],
  }),
  Object.freeze({
    zone: 'Z01',
    tag: 'RO-101',
    componentId: 'v6-tank-04',
    shortName: 'Softener & RO Storage Skid',
    pos2d: [960, 80],
    pos3d: [-2.0, -14.2],
    devices: [
      dev('Controlled by PLC', 'dev_mxyan4u1', 'PLc-s7-1200-Ip-34', 'PLC', 'Siemens', 'S7-1200 1215C', 'modbus-tcp', 'Modbus TCP', '192.168.0.34:502'),
    ],
  }),
  // Bottom row (ETP): Aeration Blower -> Clarifier (Master+HMI) -> Effluent Pump -> Polishing -> Reuse Booster
  Object.freeze({
    zone: 'Z01',
    tag: 'ETP-101',
    componentId: 'v6-separator-05',
    shortName: 'ETP Primary Clarifier Skid',
    pos2d: [300, 320],
    pos3d: [-18.5, -9.0],
    devices: [
      dev('Controlled by PLC', 'dev_mxx51e99', 'plc-siemens-s71200-1215-ip-31', 'PLC', 'Siemens', 'S7-1200 1215C', 'modbus-tcp', 'Modbus TCP', '192.168.0.31:502'),
      dev('Operated via Local HMI', 'dev_mxx36v36', 'hmi-delta-dop107bv-slave-24', 'HMI', 'Delta', 'DOP-107BV', 'modbus-rtu', 'Modbus RTU', 'COM4 · Slave 24'),
    ],
  }),
  Object.freeze({
    zone: 'Z01',
    tag: 'FN-101',
    componentId: 'v6-fan-02',
    shortName: 'ETP Aeration Blower',
    pos2d: [80, 320],
    pos3d: [-22.5, -9.0],
    devices: [
      dev('Driven by VFD', 'dev_mxxbsald', 'holip', 'VFD', 'HOLIP', 'HLP-C100', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 6'),
    ],
  }),
  Object.freeze({
    zone: 'Z01',
    tag: 'P-103',
    componentId: 'v6-pump-02',
    shortName: 'ETP Effluent Transfer Pump',
    pos2d: [520, 320],
    pos3d: [-14.5, -9.0],
    devices: [
      dev('Driven by VFD', 'dev_mxx5itds', 'vfd-siemens-v20-slave-4', 'VFD', 'Siemens', 'SINAMICS V20', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 4'),
    ],
  }),
  Object.freeze({
    zone: 'Z01',
    tag: 'ETP-102',
    componentId: 'v6-separator-02',
    shortName: 'ETP Polishing & Sludge Skid',
    pos2d: [740, 320],
    pos3d: [-10.5, -9.0],
    devices: [
      dev('Controlled by PLC', 'dev_mxx49twj', 'PLC-Siemens-s71200-slave-05', 'PLC', 'Siemens', 'S7-1200 1215C', 'modbus-tcp', 'Modbus TCP', '192.168.0.5:502'),
    ],
  }),
  Object.freeze({
    zone: 'Z01',
    tag: 'P-104',
    componentId: 'v6-pump-03',
    shortName: 'Treated Water Reuse Booster',
    pos2d: [960, 320],
    pos3d: [-6.5, -9.0],
    devices: [
      dev('Driven by VFD', 'dev_mxx5jdsp', 'vfd-siemens-v20-slave-5', 'VFD', 'Siemens', 'SINAMICS V20', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 5'),
    ],
  }),

  // ── Z02 · Steam Boiler House & Chiller Utility (10 nodes -> 11 DB devices) ──
  // Back row (under canopy): Paired Feed Pumps -> Side-by-side Boilers -> ID Fan -> Waste-Heat Recovery
  Object.freeze({
    zone: 'Z02',
    tag: 'P-201',
    componentId: 'v6-pump-05',
    shortName: 'Boiler Feed Pump A',
    pos2d: [1440, 80],
    pos3d: [3.8, -14.2],
    devices: [
      dev('Driven by VFD', 'dev_mxx3txqn', 'vfd-ABB-ACS380-Slave-7', 'VFD', 'ABB', 'ACS380', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 7'),
    ],
  }),
  Object.freeze({
    zone: 'Z02',
    tag: 'P-202',
    componentId: 'v6-pump-05',
    shortName: 'Boiler Feed Pump B',
    pos2d: [1660, 80],
    pos3d: [7.5, -14.2],
    devices: [
      dev('Driven by VFD', 'dev_mxx3vxoc', 'vfd-WECON-VC-2S2R2B-E-Salve-8', 'VFD', 'WECON', 'VC-2S2R2B-E', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 8'),
    ],
  }),
  Object.freeze({
    zone: 'Z02',
    tag: 'BLR-201',
    componentId: 'v6-boiler-05',
    shortName: 'Main Steam Boiler 1',
    pos2d: [2100, 80],
    pos3d: [15.8, -14.2],
    devices: [
      dev('Controlled by PLC', 'dev_mxx6brh0', 'plc-siemens-s7-1500-com-opc-ip-01', 'PLC', 'Siemens', 'S7-1500 1513-PN', 'opc-ua-native', 'OPC UA', '192.168.0.1:4840'),
      dev('Operated via Local HMI', 'dev_mxx7qze4', 'hmi-delta-dop107bv-slave-26', 'HMI', 'Delta', 'DOP-107BV', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 26'),
    ],
  }),
  Object.freeze({
    zone: 'Z02',
    tag: 'BLR-202',
    componentId: 'v6-boiler-01',
    shortName: 'Standby Steam Boiler 2',
    pos2d: [1880, 80],
    pos3d: [11.5, -14.2],
    devices: [
      dev('Controlled by PLC', 'dev_mxx6dk5p', 'plc-siemens-s7-1200-com-opc-ip-02', 'PLC', 'Siemens', 'S7-1200 1215C', 'opc-ua-native', 'OPC UA', '192.168.0.2:4840'),
    ],
  }),
  Object.freeze({
    zone: 'Z02',
    tag: 'FN-201',
    componentId: 'v6-fan-05',
    shortName: 'Boiler ID Exhaust Fan',
    pos2d: [2320, 80],
    pos3d: [20.3, -14.2],
    devices: [
      dev('Driven by VFD', 'dev_mxx5ncu2', 'vfd-siemens-v20-slave-11', 'VFD', 'Siemens', 'SINAMICS V20', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 11'),
    ],
  }),
  Object.freeze({
    zone: 'Z02',
    tag: 'HX-201',
    componentId: 'v6-heater-03',
    shortName: 'Waste-Heat Recovery Skid',
    pos2d: [2540, 80],
    pos3d: [24.8, -14.2],
    devices: [
      dev('Controlled by PLC', 'dev_mxx7w6gt', 'PLC 53', 'PLC', 'OPC-UA', 'Remote Controller', 'opc-ua-native', 'OPC UA', '27.147.202.153:4850'),
    ],
  }),
  // Front row: Side-by-side Chillers + Paired Cooling Pumps (open West steam corridor for BLR-202 -> ST-401)
  Object.freeze({
    zone: 'Z02',
    tag: 'CH-201',
    componentId: 'v6-chiller-05',
    shortName: 'Centrifugal Chiller 1',
    pos2d: [1880, 320],
    pos3d: [13.8, -9.0],
    devices: [
      dev('Controlled by PLC', 'dev_mxx6fc3t', 'plc-siemens-s7-1200-com-opc-ip-29', 'PLC', 'Siemens', 'S7-1200 1215C', 'opc-ua-native', 'OPC UA', '192.168.0.29:4840'),
    ],
  }),
  Object.freeze({
    zone: 'Z02',
    tag: 'CH-202',
    componentId: 'v6-chiller-01',
    shortName: 'Process Chiller 2',
    pos2d: [2100, 320],
    pos3d: [17.6, -9.0],
    devices: [
      dev('Controlled by PLC', 'dev_mxx6hup2', 'plc-siemens-s7-1200-com-opc-ip-30', 'PLC', 'Siemens', 'S7-1200 1215C', 'opc-ua-native', 'OPC UA', '192.168.0.30:4840'),
    ],
  }),
  Object.freeze({
    zone: 'Z02',
    tag: 'P-203',
    componentId: 'v6-pump-01',
    shortName: 'Chilled Water Pump A',
    pos2d: [2320, 320],
    pos3d: [21.4, -9.0],
    devices: [
      dev('Driven by VFD', 'dev_mxx5knlo', 'vfd-siemens-v20-slave-9', 'VFD', 'Siemens', 'SINAMICS V20', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 9'),
    ],
  }),
  Object.freeze({
    zone: 'Z02',
    tag: 'P-204',
    componentId: 'v6-pump-01',
    shortName: 'Condenser Water Pump B',
    pos2d: [2540, 320],
    pos3d: [25.0, -9.0],
    devices: [
      dev('Driven by VFD', 'dev_mxx5mo5t', 'vfd-siemens-v20-slave-10', 'VFD', 'Siemens', 'SINAMICS V20', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 10'),
    ],
  }),

  // ── Z03 · Dyeing, Chemical Dosing & Agitator Hall (10 nodes -> 11 DB devices) ──
  // North Dye Kitchen row (with DY-305 on North-West facing ETP-101, DY-303 on North-East facing RO-101)
  Object.freeze({
    zone: 'Z03',
    tag: 'DY-303',
    componentId: 'v6-heater-01',
    shortName: 'Hot Process Water Skid',
    pos2d: [960, 660],
    pos3d: [-5.8, -2.8],
    devices: [
      dev('Controlled by PLC', 'dev_mxx62eyl', 'plc-siemens-s7-com-s7-1200-ip-27', 'PLC', 'Siemens', 'S7-1200 1215C', 'siemens-s7', 'Siemens S7', '192.168.0.27:102'),
    ],
  }),
  Object.freeze({
    zone: 'Z03',
    tag: 'FD-301',
    componentId: 'v6-feeder-01',
    shortName: 'Salt & Soda Bulk Feeder',
    pos2d: [300, 660],
    pos3d: [-18.5, -2.8],
    devices: [
      dev('Driven by VFD', 'dev_mxx65aro', 'vfd-Delta-L-16', 'VFD', 'Delta', 'VFD-L', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 16'),
    ],
  }),
  Object.freeze({
    zone: 'Z03',
    tag: 'MX-301',
    componentId: 'v6-mixer-01',
    shortName: 'Reactive Dye Agitator A',
    pos2d: [740, 660],
    pos3d: [-10.0, -2.8],
    devices: [
      dev('Driven by VFD', 'dev_mxx5owfi', 'vfd-siemens-v20-slave-13', 'VFD', 'Siemens', 'SINAMICS V20', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 13'),
    ],
  }),
  Object.freeze({
    zone: 'Z03',
    tag: 'MX-302',
    componentId: 'v6-mixer-03',
    shortName: 'Alkali Chemical Mixer B',
    pos2d: [520, 660],
    pos3d: [-14.2, -2.8],
    devices: [
      dev('Driven by VFD', 'dev_mxx5prkg', 'vfd-siemens-v20-slave-14', 'VFD', 'Siemens', 'SINAMICS V20', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 14'),
    ],
  }),
  Object.freeze({
    zone: 'Z03',
    tag: 'MX-303',
    componentId: 'v6-mixer-02',
    shortName: 'Softener Batch Mixer',
    pos2d: [80, 900],
    pos3d: [-22.8, 2.0],
    devices: [
      dev('Driven by VFD', 'dev_mxx66e9j', 'vfd-Delta-L-17', 'VFD', 'Delta', 'VFD-L', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 17'),
    ],
  }),
  // South Main Dye Bay (DY-304 -> P-301 -> DY-301 Master+HMI & DY-302 across from CV-401)
  Object.freeze({
    zone: 'Z03',
    tag: 'DY-301',
    componentId: 'v6-tank-01',
    shortName: 'HT Jet Dyeing Vessel #1',
    pos2d: [740, 900],
    pos3d: [-10.0, 2.0],
    devices: [
      dev('Controlled by PLC', 'dev_mxx5pghj', 'plc-siemens-s7com-1200-mtcp-ip-12', 'PLC', 'Siemens', 'S7-1200 1215C', 'siemens-s7', 'Siemens S7', '192.168.0.12:102'),
      dev('Operated via Local HMI', 'dev_mxx3fjjl', 'HMI-WECON-PI8043IG(W)-Slave-25', 'HMI', 'WECON', 'PI8043ig(w)', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 25'),
    ],
  }),
  Object.freeze({
    zone: 'Z03',
    tag: 'DY-302',
    componentId: 'v6-tank-02',
    shortName: 'HT Jet Dyeing Vessel #2',
    pos2d: [960, 900],
    pos3d: [-5.8, 2.0],
    devices: [
      dev('Controlled by PLC', 'dev_mxx6445p', 'plc-siemens-s7-com-s7-1200-ip-32', 'PLC', 'Siemens', 'S7-1200 1215C', 'siemens-s7', 'Siemens S7', '192.168.0.32:102'),
    ],
  }),
  Object.freeze({
    zone: 'Z03',
    tag: 'DY-304',
    componentId: 'v6-mixer-05',
    shortName: 'Dye Liquor Dosing Skid',
    pos2d: [300, 900],
    pos3d: [-18.5, 2.0],
    devices: [
      dev('Controlled by PLC', 'dev_mxx6kaei', 'plc-siemens-s7-1200-com-raw-tcp-ip-18', 'PLC', 'Siemens', 'S7-1200 1215C', 'raw-tcp', 'Raw TCP', '192.168.0.18:2000'),
    ],
  }),
  Object.freeze({
    zone: 'Z03',
    tag: 'P-301',
    componentId: 'v6-pump-02',
    shortName: 'Dye Circulation Pump',
    pos2d: [520, 900],
    pos3d: [-14.2, 2.0],
    devices: [
      dev('Driven by VFD', 'dev_mxx5ggoa', 'vfd-siemens-v20-slave-15', 'VFD', 'Siemens', 'SINAMICS V20', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 15'),
    ],
  }),
  Object.freeze({
    zone: 'Z03',
    tag: 'DY-305',
    componentId: 'v6-filter-02',
    shortName: 'Dye Bath Lint Filtration Skid',
    pos2d: [80, 660],
    pos3d: [-22.8, -2.8],
    devices: [
      dev('Controlled by PLC', 'dev_mxy7q6hl', 'PLC-WECON-LX3V-39', 'PLC', 'WECON', 'LX3V-1208MR-A2', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 39'),
    ],
  }),

  // ── Z04 · Stenter Drying, Tension Rolling & Finishing (9 nodes -> 10 DB devices) ──
  // Top thermal drying line: CV-401 -> ST-401 -> DR-401 (Master+HMI) -> DR-402 -> FN-401
  Object.freeze({
    zone: 'Z04',
    tag: 'CV-401',
    componentId: 'v6-conveyor-03',
    shortName: 'Wet Fabric Feed Conveyor',
    pos2d: [1400, 660],
    pos3d: [0.0, -2.8],
    devices: [
      dev('Driven by VFD', 'dev_mxx6287p', 'vfd-SHINEE-EM730-21', 'VFD', 'SINEE', 'EM730', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 21'),
    ],
  }),
  Object.freeze({
    zone: 'Z04',
    tag: 'ST-401',
    componentId: 'v6-heater-02',
    shortName: 'Stenter Gas Burner Skid',
    pos2d: [1620, 660],
    pos3d: [4.3, -2.8],
    devices: [
      dev('Controlled by PLC', 'dev_mxx6qw6r', 'plc-siemens-s7-200-com-raw-tcp-ip-26', 'PLC', 'Siemens', 'S7-200 SMART ST40', 'raw-tcp', 'Raw TCP', '192.168.0.26:2010'),
    ],
  }),
  Object.freeze({
    zone: 'Z04',
    tag: 'DR-401',
    componentId: 'v6-dryer-05',
    shortName: 'Stenter Rotary Dryer A',
    pos2d: [1840, 660],
    pos3d: [8.6, -2.8],
    devices: [
      dev('Driven by VFD', 'dev_mxx3y8kq', 'vfd-SHINEE-EM730-18', 'VFD', 'SINEE', 'EM730', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 18'),
      dev('Operated via Local HMI', 'dev_mxx3aep8', 'hmi-FLEXEM-FS608X-slave-27', 'HMI', 'FLEXEM', 'FS608X', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 27'),
    ],
  }),
  Object.freeze({
    zone: 'Z04',
    tag: 'DR-402',
    componentId: 'v6-dryer-01',
    shortName: 'Relax Tumble Dryer B',
    pos2d: [2060, 660],
    pos3d: [12.9, -2.8],
    devices: [
      dev('Driven by VFD', 'dev_mxx5y6gc', 'vfd-SHINEE-EM730-19', 'VFD', 'SINEE', 'EM730', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 19'),
    ],
  }),
  Object.freeze({
    zone: 'Z04',
    tag: 'FN-401',
    componentId: 'v6-fan-03',
    shortName: 'Stenter Exhaust Blower',
    pos2d: [2280, 660],
    pos3d: [17.2, -2.8],
    devices: [
      dev('Driven by VFD', 'dev_mxx60y82', 'vfd-SHINEE-EM730-20', 'VFD', 'SINEE', 'EM730', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 20'),
    ],
  }),
  // Bottom EtherCAT continuous tension rolling line: RL-401 -> RL-402 -> RL-403 -> ML-401
  Object.freeze({
    zone: 'Z04',
    tag: 'RL-401',
    componentId: 'v6-roller-01',
    shortName: 'Infeed Tension Roller 1',
    pos2d: [1400, 900],
    pos3d: [1.6, 2.0],
    devices: [
      dev('Motion by Servo', 'dev_mxx71a9w', 'servo-drive-wecon-com-ethercat-1', 'Servo Drive', 'WECON', 'VD3E-014SA1G', 'ethercat', 'EtherCAT', 'EtherCAT · Pos 1'),
    ],
  }),
  Object.freeze({
    zone: 'Z04',
    tag: 'RL-402',
    componentId: 'v6-roller-03',
    shortName: 'Calender Compactor Roller 2',
    pos2d: [1680, 900],
    pos3d: [6.8, 2.0],
    devices: [
      dev('Motion by Servo', 'dev_mxx74vja', 'servo-drive-flex-fv3-pos-2', 'Servo Drive', 'FLEXEM', 'FV3-R3-NA2R8', 'ethercat', 'EtherCAT', 'EtherCAT · Pos 2'),
    ],
  }),
  Object.freeze({
    zone: 'Z04',
    tag: 'RL-403',
    componentId: 'v6-roller-01',
    shortName: 'Outfeed Tension Roller 3',
    pos2d: [1980, 900],
    pos3d: [12.0, 2.0],
    devices: [
      dev('Motion by Servo', 'dev_mxx789np', 'servo-drive-ethercat-flex-fv5-pos-3', 'Servo Drive', 'FLEXEM', 'FV5-R3-NA2R8', 'ethercat', 'EtherCAT', 'EtherCAT · Pos 3'),
    ],
  }),
  Object.freeze({
    zone: 'Z04',
    tag: 'ML-401',
    componentId: 'v6-mill-02',
    shortName: 'Fabric Shearing Mill',
    pos2d: [2280, 900],
    pos3d: [17.2, 2.0],
    devices: [
      dev('Motion by Servo', 'dev_mxx7a0i8', 'servo-drive-ethercat-flex-fv5-pos-4', 'Servo Drive', 'FLEXEM', 'FV5-R3-NA2R8', 'ethercat', 'EtherCAT', 'EtherCAT · Pos 4'),
    ],
  }),

  // ── Z05 · Automated Robotics, Packing & Gantry Dispatch (6 nodes -> 7 DB devices) ──
  // Continuous roll-packing conveyor -> Auto Roll Packer (Master+HMI) -> Twin Robots -> Hoist -> Gantry Crane
  Object.freeze({
    zone: 'Z05',
    tag: 'CV-501',
    componentId: 'v6-conveyor-01',
    shortName: 'Roll Packing Conveyor',
    pos2d: [2740, 900],
    pos3d: [22.8, 2.0],
    devices: [
      dev('Driven by VFD', 'dev_mxx62v73', 'vfd-SHINEE-EM730-22', 'VFD', 'SINEE', 'EM730', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 22'),
    ],
  }),
  Object.freeze({
    zone: 'Z05',
    tag: 'PK-501',
    componentId: 'v6-filler-01',
    shortName: 'Auto Roll Packing Station',
    pos2d: [3000, 900],
    pos3d: [28.5, 2.0],
    devices: [
      dev('Motion by Servo', 'dev_mxx7fl03', 'servo-drive-ethercat-flex-fv5-pos-7', 'Servo Drive', 'FLEXEM', 'FV5-R3-NA2R8', 'ethercat', 'EtherCAT', 'EtherCAT · Pos 7'),
      dev('Operated via Local HMI', 'dev_mxxa25en', 'hmi-FLEXEM-FS608X-slave-28', 'HMI', 'FLEXEM', 'FS608X', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 28'),
    ],
  }),
  Object.freeze({
    zone: 'Z05',
    tag: 'RB-501',
    componentId: 'v6-robot-01',
    shortName: 'Roll Palletize Robot A',
    pos2d: [2740, 660],
    pos3d: [22.8, -2.6],
    devices: [
      dev('Motion by Servo', 'dev_mxx7bryn', 'servo-drive-ethercat-flex-fv5-pos-5', 'Servo Drive', 'FLEXEM', 'FV5-R3-NA2R8', 'ethercat', 'EtherCAT', 'EtherCAT · Pos 5'),
    ],
  }),
  Object.freeze({
    zone: 'Z05',
    tag: 'RB-502',
    componentId: 'v6-robot-05',
    shortName: 'Carton Case-Pack Robot B',
    pos2d: [3260, 900],
    pos3d: [34.2, 2.0],
    devices: [
      dev('Motion by Servo', 'dev_mxx7d98g', 'servo-drive-ethercat-flex-fv5-pos-6', 'Servo Drive', 'FLEXEM', 'FV5-R3-NA2R8', 'ethercat', 'EtherCAT', 'EtherCAT · Pos 6'),
    ],
  }),
  Object.freeze({
    zone: 'Z05',
    tag: 'HS-501',
    componentId: 'v6-hoist-01',
    shortName: 'Dispatch Electric Hoist',
    pos2d: [3000, 660],
    pos3d: [28.5, -2.6],
    devices: [
      dev('Motion by Servo', 'dev_mxy89d6z', 'Srervo-v90-Slave-12', 'Servo', 'Siemens', 'SINAMICS V90', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 12'),
    ],
  }),
  Object.freeze({
    zone: 'Z05',
    tag: 'CR-501',
    componentId: 'v6-crane-05',
    shortName: 'Warehouse Gantry Crane',
    pos2d: [3260, 660],
    pos3d: [34.2, -2.6],
    devices: [
      dev('Controlled by PLC', 'dev_mxx5c41o', 'plc-mitsubihi-fx5u-ip-15', 'PLC', 'Mitsubishi', 'FX5U-32', 'slmp-tcp', 'SLMP TCP', '192.168.0.15:5001'),
    ],
  }),

  // ── Z06 · Compressed Air, HVAC & Textile Lab (8 nodes -> 8 DB devices) ──
  // Sequential Compressed Air Line: Compressors -> Receiver -> Refrigerated Dryer -> Header Filtration
  Object.freeze({
    zone: 'Z06',
    tag: 'CMP-601',
    componentId: 'v6-compressor-05',
    shortName: 'Main Screw Compressor A',
    pos2d: [80, 1240],
    pos3d: [-23.6, 9.2],
    devices: [
      dev('Driven by VFD', 'dev_mxx63t5l', 'vfd-SHINEE-EM730-23', 'VFD', 'SINEE', 'EM730', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 23'),
    ],
  }),
  Object.freeze({
    zone: 'Z06',
    tag: 'CMP-602',
    componentId: 'v6-compressor-01',
    shortName: 'Instrument Compressor B',
    pos2d: [300, 1240],
    pos3d: [-20.0, 9.2],
    devices: [
      dev('Driven by VFD', 'dev_mxy888d4', 'vfd-v90-slave-30', 'VFD', 'Siemens', 'SINAMICS V20', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 30'),
    ],
  }),
  Object.freeze({
    zone: 'Z06',
    tag: 'AIR-601',
    componentId: 'v6-tank-03',
    shortName: 'Compressed Air Receiver Skid',
    pos2d: [520, 1240],
    pos3d: [-16.4, 9.2],
    devices: [
      dev('Controlled by PLC', 'dev_mxx6cxcm', 'plc-FLEXEM-FL7-37', 'PLC', 'FLEXEM', 'FL721-0808N-D', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 37'),
    ],
  }),
  Object.freeze({
    zone: 'Z06',
    tag: 'AIR-602',
    componentId: 'v6-dryer-02',
    shortName: 'Refrigerated Air Dryer Skid',
    pos2d: [740, 1240],
    pos3d: [-12.8, 9.2],
    devices: [
      dev('Controlled by PLC', 'dev_mxygmezk', 'PLc-s71200-35', 'PLC', 'Siemens', 'S7-1200 1214C', 'raw-tcp', 'Raw TCP', '192.168.0.35:2000'),
    ],
  }),
  Object.freeze({
    zone: 'Z06',
    tag: 'AIR-603',
    componentId: 'v6-filter-03',
    shortName: 'Plant Air Filtration & Header Skid',
    pos2d: [960, 1240],
    pos3d: [-9.2, 9.2],
    devices: [
      dev('Controlled by PLC', 'dev_mxy7od51', 'Plc-Delta-DVP28SV1-38', 'PLC', 'Delta', 'DVP 28SV', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 38'),
    ],
  }),
  // Front HVAC & Textile Lab row: AHU-601 -> AHU-602 -> ZN-601 Control Room HMI
  Object.freeze({
    zone: 'Z06',
    tag: 'AHU-601',
    componentId: 'v6-ahu-05',
    shortName: 'Dyeing Hall AHU 1',
    pos2d: [160, 1480],
    pos3d: [-22.5, 14.2],
    devices: [
      dev('Controlled by PLC', 'dev_mxx69qa7', 'plc-delta-DVP-EX2-34', 'PLC', 'Delta', 'DVP EX2', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 34'),
    ],
  }),
  Object.freeze({
    zone: 'Z06',
    tag: 'AHU-602',
    componentId: 'v6-ahu-01',
    shortName: 'Finishing & QC AHU 2',
    pos2d: [520, 1480],
    pos3d: [-16.5, 14.2],
    devices: [
      dev('Controlled by PLC', 'dev_mxx81nmd', 'plc-delta-DVP-EX2-35', 'PLC', 'Delta', 'DVP EX2', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 35'),
    ],
  }),
  Object.freeze({
    zone: 'Z06',
    tag: 'ZN-601',
    componentId: 'v6-room-01',
    shortName: 'Climate Textile Lab Control Room',
    pos2d: [880, 1480],
    pos3d: [-10.5, 14.2],
    devices: [
      dev('Operated via Local HMI', 'dev_mxx3d9jv', 'hmi-KINCO-M2O70HE-slave-1', 'HMI', 'Kinco', 'Kinco-M2070HE', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 1'),
    ],
  }),

  // ── Z07B · Outdoor Solar PV Yard — OUTSIDE HV Fence (4 nodes -> 2 DB devices + 2 Passive PV Arrays) ──
  // West: Passive DC Arrays -> East (facing Substation): Grid-Tie & Hybrid Inverters
  Object.freeze({
    zone: 'Z07B',
    tag: 'PV-701',
    componentId: 'v6-solar-05',
    shortName: 'Ground Solar PV Array A',
    pos2d: [1400, 1240],
    pos3d: [-2.0, 9.4],
    passive: true,
    passiveSummary: 'Passive DC Array → Feeds INV-701 (PLC-ascii-slave31 · Modbus ASCII)',
    devices: [],
  }),
  Object.freeze({
    zone: 'Z07B',
    tag: 'PV-702',
    componentId: 'v6-solar-03',
    shortName: 'Ground Solar PV Array B',
    pos2d: [1400, 1480],
    pos3d: [-2.0, 14.2],
    passive: true,
    passiveSummary: 'Passive DC Array → Feeds INV-702 (plc-ascii-slave32 · Modbus ASCII)',
    devices: [],
  }),
  Object.freeze({
    zone: 'Z07B',
    tag: 'INV-701',
    componentId: 'v6-inverter-05',
    shortName: 'Grid-Tie Solar Inverter 1',
    pos2d: [1680, 1240],
    pos3d: [5.5, 9.4],
    devices: [
      dev('Controlled by PLC', 'dev_my5bgd89', 'PLC-ascii-slave31', 'PLC', 'Delta', 'DVP_14ES_287S', 'modbus-ascii', 'Modbus ASCII', 'COM5 · Slave 31'),
    ],
  }),
  Object.freeze({
    zone: 'Z07B',
    tag: 'INV-702',
    componentId: 'v6-inverter-01',
    shortName: 'Hybrid Solar/BESS Inverter 2',
    pos2d: [1680, 1480],
    pos3d: [5.5, 14.2],
    devices: [
      dev('Controlled by PLC', 'dev_my5bif7d', 'plc-ascii-slave32', 'PLC', 'Delta', 'DVP_14ES_287S', 'modbus-ascii', 'Modbus ASCII', 'COM5 · Slave 32'),
    ],
  }),

  // ── Z07A · Fenced HV Substation ONLY (4 nodes -> 5 DB devices) ──
  // Clean 2x2 fenced utility yard facing Solar Inverters across the Z07B|Z07A avenue
  Object.freeze({
    zone: 'Z07A',
    tag: 'BESS-701',
    componentId: 'v6-battery-05',
    shortName: 'Peak-Shave Battery Storage',
    pos2d: [2100, 1480],
    pos3d: [13.8, 14.2],
    devices: [
      dev('Controlled by PLC', 'dev_my5bjt9o', 'plc-ascii-slave33', 'PLC', 'Delta', 'DVP_14ES_287S', 'modbus-ascii', 'Modbus ASCII', 'COM5 · Slave 33'),
    ],
  }),
  Object.freeze({
    zone: 'Z07A',
    tag: 'TR-701',
    componentId: 'v6-transformer-05',
    shortName: '11kV/415V Power Transformer',
    pos2d: [2380, 1240],
    pos3d: [21.2, 9.4],
    devices: [
      dev('Monitored via RTU/PLC', 'dev_mxx7r3rc', 'plc-allen-DNP3-over-ip', 'PLC', 'Allen-Bradley', 'MicroLogix', 'dnp3-tcp', 'DNP3 TCP', '192.168.0.100:20000'),
    ],
  }),
  Object.freeze({
    zone: 'Z07A',
    tag: 'GEN-701',
    componentId: 'v6-generator-05',
    shortName: '1500kVA Standby Genset',
    pos2d: [2380, 1480],
    pos3d: [21.2, 14.2],
    devices: [
      dev('Controlled by PLC', 'dev_mxx7my12', 'plc-allen-bradley-ethernet-ip', 'PLC', 'Allen-Bradley', 'MicroLogix', 'ethernet-ip', 'EtherNet/IP', '192.168.0.100:44818'),
    ],
  }),
  Object.freeze({
    zone: 'Z07A',
    tag: 'SWG-701',
    componentId: 'v6-switchgear-05',
    shortName: 'Main HT/LT Switchgear',
    pos2d: [2100, 1240],
    pos3d: [13.8, 9.4],
    devices: [
      dev('Metered by Energy Meter', 'dev_mxx3j96z', 'DMETER-Slave-36', 'Energy meter', 'DMeter', 'DM-1000', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 36'),
      dev('Operated via Local HMI', 'dev_mxyhc9b7', 'HMI-WECON-PI3070ig-29', 'HMI', 'WECON', 'PI3070ig-C', 'modbus-rtu', 'Modbus RTU', 'COM3 · Slave 29'),
    ],
  }),
]);

function parseV6KindAndVariant(componentId) {
  const match = /^v6-([a-z0-9-]+)-(\d{2})$/.exec(componentId);
  return {
    kind: match ? match[1] : 'asset',
    variant: match ? Number.parseInt(match[2], 10) : 1,
  };
}

function round2(n) {
  return Math.round(Number(n) * 100) / 100;
}

const ZONE_CAMPUS_BY_CODE = Object.freeze(
  Object.fromEntries(FLAGSHIP_65_SITE_CAMPUS.zones.map((z) => [z.code, z]))
);

const PLANT_LAYER_BY_ID = Object.freeze(
  Object.fromEntries(PLANT_LAYERS.map((l) => [l.id, l]))
);

export function buildSingleZoneCampusSpec(zoneSpec, { centered = true } = {}) {
  const cx = centered ? 0 : round2(zoneSpec.x);
  const cz = centered ? 0 : round2(zoneSpec.z);
  const slabMargin = 2.8;
  return Object.freeze({
    id: `flagship-textile-65-${zoneSpec.id}`,
    singleZone: true,
    zoneCode: zoneSpec.code,
    mainSlab: Object.freeze({
      x: cx,
      z: cz,
      width: round2(zoneSpec.width + slabMargin),
      depth: round2(zoneSpec.depth + slabMargin),
      topY: FLAGSHIP_65_SITE_CAMPUS.mainSlab.topY,
      thickness: FLAGSHIP_65_SITE_CAMPUS.mainSlab.thickness,
    }),
    walkways: Object.freeze([]),
    zones: Object.freeze([
      Object.freeze({
        ...zoneSpec,
        x: cx,
        z: cz,
      }),
    ]),
    pipeRacks: Object.freeze([]),
  });
}

function buildNodes() {
  const plinthY = 0.22;
  const attachedZoneCampusCodes = new Set();

  return Object.freeze(
    MACHINE_SPECS.map((spec, idx) => {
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
          projectId: 18,
          areaId: zone,
          assetId: tag,
          index: idx,
          variant,
          name: shortName,
        }),
        proofNote,
      };
      if (idx === 0) {
        styleOverrides.siteCampus = FLAGSHIP_65_SITE_CAMPUS;
      }
      if (!attachedZoneCampusCodes.has(zone) && ZONE_CAMPUS_BY_CODE[zone]) {
        attachedZoneCampusCodes.add(zone);
        styleOverrides.zoneCampus = buildSingleZoneCampusSpec(ZONE_CAMPUS_BY_CODE[zone], { centered: false });
      }

      const deviceIds = Object.freeze(devices.map((d) => d.deviceId));

      return Object.freeze({
        id: `fl65-${tag}`,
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
        layer: ZONE_LAYER_BY_CODE[zone],
        ...(primary ? { deviceId: primary.deviceId } : {}),
        deviceIds,
        styleOverrides: Object.freeze(styleOverrides),
        bindings: Object.freeze({}),
        logicRules: Object.freeze([]),
      });
    })
  );
}

// 100% physically authentic process, thermal, air, mechanical, and electrical edges across all 8 sectors.
// Tuple: [sourceTag, targetTag, medium, label, targetPortKey?]
const EDGE_SPECS = Object.freeze([
  // Z01 · Water Intake & WTP
  ['WTP-101', 'P-101', 'fluid', 'Raw Water Suction A'],
  ['WTP-101', 'P-102', 'fluid', 'Raw Water Suction B'],
  ['P-101', 'WTP-102', 'fluid', 'Pump A Discharge'],
  ['P-102', 'WTP-102', 'fluid', 'Pump B Discharge'],
  ['WTP-102', 'RO-101', 'fluid', 'Filtered Feed to RO'],

  // Z01 · ETP & Reclaimed Water Loop
  ['FN-101', 'ETP-101', 'air', 'Aeration Air'],
  ['ETP-101', 'P-103', 'fluid', 'Clarified Effluent'],
  ['P-103', 'ETP-102', 'fluid', 'Polishing Feed'],
  ['ETP-102', 'P-104', 'fluid', 'Treated Water Reclaim'],
  ['P-104', 'RO-101', 'fluid', 'Reclaimed Water'],

  // Z01 -> Z02 & Z03 Short Adjacent Water Supply
  ['RO-101', 'P-201', 'fluid', 'Boiler Makeup'],
  ['RO-101', 'DY-303', 'fluid', 'Soft Process Water'],

  // Z02 · Steam Boiler House & Chiller Utility
  ['P-201', 'BLR-201', 'fluid', 'Boiler 1 Feedwater'],
  ['P-202', 'BLR-202', 'fluid', 'Boiler 2 Feedwater'],
  ['BLR-201', 'FN-201', 'air', 'Flue Gas Exhaust'],
  ['FN-201', 'HX-201', 'thermal', 'Waste Heat Recovery'],
  ['CH-201', 'P-203', 'fluid', 'Chilled Water Supply'],
  ['CH-202', 'P-204', 'fluid', 'Condenser Water Loop'],
  ['P-204', 'CH-201', 'fluid', 'Cooling Return'],

  // Z02 -> Z04 True Boiler Process Steam Supply
  ['BLR-202', 'ST-401', 'thermal', 'Process Steam'],

  // Z03 · Dyeing, Chemical Dosing & Agitator Hall
  ['DY-303', 'DY-301', 'thermal', 'Hot Water Feed'],
  ['DY-303', 'DY-302', 'thermal', 'Hot Water Feed'],
  ['FD-301', 'MX-302', 'mechanical', 'Salt & Soda Feed'],
  ['MX-301', 'DY-304', 'fluid', 'Reactive Dye Liquor'],
  ['MX-302', 'DY-304', 'fluid', 'Alkali Chemical Feed'],
  ['MX-303', 'DY-304', 'fluid', 'Softener Batch Feed'],
  ['DY-304', 'P-301', 'fluid', 'Dosed Dye Liquor'],
  ['P-301', 'DY-301', 'fluid', 'Dye Circulation #1'],
  ['P-301', 'DY-302', 'fluid', 'Dye Circulation #2'],
  ['DY-301', 'DY-305', 'fluid', 'Spent Dye Bath'],
  ['DY-302', 'DY-305', 'fluid', 'Spent Dye Bath'],

  // Z03 -> Z01 True Dye Effluent Return to ETP Clarifier
  ['DY-305', 'ETP-101', 'fluid', 'Dye Effluent to ETP'],

  // Z03 -> Z04 Fabric Transfer
  ['DY-302', 'CV-401', 'mechanical', 'Dyed Wet Fabric'],

  // Z04 · Stenter Drying, Tension Rolling & Finishing
  ['CV-401', 'DR-401', 'mechanical', 'Wet Fabric Feed'],
  ['ST-401', 'DR-401', 'thermal', 'Stenter Heating'],
  ['DR-401', 'DR-402', 'thermal', 'Pre-Dried Web'],
  ['DR-401', 'FN-401', 'air', 'Stenter Exhaust'],
  ['DR-402', 'RL-401', 'mechanical', 'Dried Fabric Web'],
  ['RL-401', 'RL-402', 'mechanical', 'Tensioned Web'],
  ['RL-402', 'RL-403', 'mechanical', 'Compacted Web'],
  ['RL-403', 'ML-401', 'mechanical', 'Shearing Feed'],

  // Z04 -> Z05 Dispatch & Automated Robotics
  ['ML-401', 'CV-501', 'mechanical', 'Finished Fabric Rolls'],
  ['CV-501', 'PK-501', 'mechanical', 'Roll Transfer'],
  ['PK-501', 'RB-501', 'mechanical', 'Wrapped Rolls'],
  ['PK-501', 'RB-502', 'mechanical', 'Export Cartons'],
  ['RB-501', 'HS-501', 'mechanical', 'Pallet Lift'],
  ['RB-502', 'CR-501', 'mechanical', 'Carton Staging'],
  ['HS-501', 'CR-501', 'mechanical', 'Dispatch Bay Crane'],

  // Z06 · Compressed Air (Strict Sequence) & HVAC Lab
  ['CMP-601', 'AIR-601', 'air', 'Compressed Air A'],
  ['CMP-602', 'AIR-601', 'air', 'Instrument Air B'],
  ['AIR-601', 'AIR-602', 'air', 'Wet Air to Dryer'],
  ['AIR-602', 'AIR-603', 'air', 'Dry Air Filtration'],
  ['AHU-601', 'AHU-602', 'air', 'Conditioned Air'],
  ['AHU-602', 'ZN-601', 'air', 'Lab Climate Supply'],

  // Z07B Outdoor Solar PV Yard -> Z07A Fenced HV Substation
  ['PV-701', 'INV-701', 'electrical', 'PV String A DC'],
  ['PV-702', 'INV-702', 'electrical', 'PV String B DC'],
  ['INV-701', 'SWG-701', 'electrical', 'Solar AC Feed 1'],
  ['INV-702', 'SWG-701', 'electrical', 'Hybrid AC Feed 2'],
  ['BESS-701', 'INV-702', 'electrical', 'BESS DC Link'],
  ['TR-701', 'SWG-701', 'electrical', '415V Utility Incomer'],
  ['GEN-701', 'SWG-701', 'electrical', '415V Standby ATS'],
]);

function buildEdges() {
  return Object.freeze(
    EDGE_SPECS.map(([sourceTag, targetTag, medium, label, targetPortKey], idx) =>
      Object.freeze({
        id: `fl65-e-${String(idx + 1).padStart(2, '0')}`,
        sourceNodeId: `fl65-${sourceTag}`,
        sourcePortKey: 'out',
        targetNodeId: `fl65-${targetTag}`,
        targetPortKey: targetPortKey || 'in',
        medium,
        label,
        waypoints: Object.freeze([]),
      })
    )
  );
}

export const FLAGSHIP_65_PLANT_TEMPLATES = Object.freeze([
  Object.freeze({
    id: 'tpl-v2-flagship-textile-65dev',
    slug: 'v2-flagship-textile-65dev-factory',
    name: 'Flagship · 65-Device Composite Textile, Utility & Solar Hybrid Plant',
    category: 'textile',
    industry: 'Textile — Composite Dyeing, Finishing, ETP, HVAC & Solar Hybrid Factory (65 Devices)',
    description:
      'Realistic 8-sector 2D + 3D composite textile factory with 61 physical field machines binding all 65/65 database devices truthfully (22 VFD motors, 8 Servo motion axes, 27 PLC packaged skids, 6 co-bound Local HMIs + 1 Lab Control Room HMI, 1 Substation Energy Meter, plus 2 passive Solar PV arrays in a dedicated outdoor Solar Yard).',
    defaultViewMode: 'split',
    isaProfile: 'industrial_color',
    template: Object.freeze({
      canvas: Object.freeze({
        width: 3680,
        height: 1760,
        gridSize: 20,
      }),
      layers: PLANT_LAYERS,
      nodes: buildNodes(),
      edges: buildEdges(),
      defaultLogicRules: Object.freeze([]),
      defaultBindings: Object.freeze({}),
    }),
  }),
]);

const FLAGSHIP_ZONE_TEMPLATE_META = Object.freeze([
  Object.freeze({
    code: 'Z01',
    id: 'tpl-v2-flagship-textile-z01-water-etp',
    slug: 'v2-flagship-textile-z01-water-etp',
    name: 'Flagship Zone Z01 · Water Intake, WTP & ETP Recycling',
    industry: 'Textile Utility — Water Intake, Filtration, RO & ETP Recycling',
  }),
  Object.freeze({
    code: 'Z02',
    id: 'tpl-v2-flagship-textile-z02-boiler-chiller',
    slug: 'v2-flagship-textile-z02-boiler-chiller',
    name: 'Flagship Zone Z02 · Steam Boiler House & Chiller Utility',
    industry: 'Textile Utility — Steam Boilers, Waste-Heat Recovery & Chillers',
  }),
  Object.freeze({
    code: 'Z03',
    id: 'tpl-v2-flagship-textile-z03-dyeing-hall',
    slug: 'v2-flagship-textile-z03-dyeing-hall',
    name: 'Flagship Zone Z03 · Dyeing, Chemical Dosing & Agitator Hall',
    industry: 'Textile Wet Processing — HT Jet Dyeing & Chemical Dosing Hall',
  }),
  Object.freeze({
    code: 'Z04',
    id: 'tpl-v2-flagship-textile-z04-stenter-finishing',
    slug: 'v2-flagship-textile-z04-stenter-finishing',
    name: 'Flagship Zone Z04 · Stenter Drying, Tension Rolling & Finishing',
    industry: 'Textile Finishing — Stenter Dryers, Servo Tension Rollers & Shearing Mill',
  }),
  Object.freeze({
    code: 'Z05',
    id: 'tpl-v2-flagship-textile-z05-robotics-dispatch',
    slug: 'v2-flagship-textile-z05-robotics-dispatch',
    name: 'Flagship Zone Z05 · Automated Robotics, Packing & Gantry Dispatch',
    industry: 'Textile Packaging — Automated Roll Packing, Palletize Robots & Gantry Crane',
  }),
  Object.freeze({
    code: 'Z06',
    id: 'tpl-v2-flagship-textile-z06-air-hvac-lab',
    slug: 'v2-flagship-textile-z06-air-hvac-lab',
    name: 'Flagship Zone Z06 · Compressed Air, HVAC & Textile Lab',
    industry: 'Textile Plant Utilities — Compressed Air Header, AHUs & Climate Lab',
  }),
  Object.freeze({
    code: 'Z07B',
    id: 'tpl-v2-flagship-textile-z07b-solar-yard',
    slug: 'v2-flagship-textile-z07b-solar-yard',
    name: 'Flagship Zone Z07B · Outdoor Solar PV Yard & Inverters',
    industry: 'Textile Renewable Energy — Ground Solar PV Arrays & Grid-Tie/Hybrid Inverters',
  }),
  Object.freeze({
    code: 'Z07A',
    id: 'tpl-v2-flagship-textile-z07a-hv-substation',
    slug: 'v2-flagship-textile-z07a-hv-substation',
    name: 'Flagship Zone Z07A · Fenced HV Substation, BESS & Standby Genset',
    industry: 'Textile Power Distribution — Fenced HV Substation, Transformer, BESS & Genset',
  }),
]);

function buildIndividualZoneTemplate(meta) {
  const plinthY = 0.22;
  const zoneSpec = ZONE_CAMPUS_BY_CODE[meta.code];
  const layerId = ZONE_LAYER_BY_CODE[meta.code];
  const zoneLayer = PLANT_LAYER_BY_ID[layerId];
  const zoneMachines = MACHINE_SPECS.filter((m) => m.zone === meta.code);
  const tagSet = new Set(zoneMachines.map((m) => m.tag));
  const codeLower = meta.code.toLowerCase();

  const minX2d = Math.min(...zoneMachines.map((m) => m.pos2d[0]));
  const minY2d = Math.min(...zoneMachines.map((m) => m.pos2d[1]));
  const maxX2d = Math.max(...zoneMachines.map((m) => m.pos2d[0]));
  const maxY2d = Math.max(...zoneMachines.map((m) => m.pos2d[1]));

  const singleZoneCampus = buildSingleZoneCampusSpec(zoneSpec, { centered: true });

  let deviceTotal = 0;
  let passiveCount = 0;

  const nodes = Object.freeze(
    zoneMachines.map((spec, idx) => {
      const { zone, tag, componentId, shortName, pos2d, pos3d, passive, passiveSummary, devices } = spec;
      const x = Math.round(pos2d[0] - minX2d + 100);
      const y = Math.round(pos2d[1] - minY2d + 100);
      const x3 = round2(pos3d[0] - zoneSpec.x);
      const z3 = round2(pos3d[1] - zoneSpec.z);
      const { kind, variant } = parseV6KindAndVariant(componentId);
      const isPassive = Boolean(passive) || devices.length === 0;
      const primary = isPassive ? null : devices[0];

      if (isPassive) passiveCount += 1;
      deviceTotal += devices.length;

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
          projectId: 18,
          areaId: zone,
          assetId: tag,
          index: idx,
          variant,
          name: shortName,
        }),
        proofNote,
      };
      if (idx === 0) {
        styleOverrides.siteCampus = singleZoneCampus;
        styleOverrides.zoneCampus = singleZoneCampus;
      }

      const deviceIds = Object.freeze(devices.map((d) => d.deviceId));

      return Object.freeze({
        id: `fl65-${codeLower}-${tag}`,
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
        layer: layerId,
        ...(primary ? { deviceId: primary.deviceId } : {}),
        deviceIds,
        styleOverrides: Object.freeze(styleOverrides),
        bindings: Object.freeze({}),
        logicRules: Object.freeze([]),
      });
    })
  );

  const internalEdges = EDGE_SPECS.filter(([src, dst]) => tagSet.has(src) && tagSet.has(dst));
  const edges = Object.freeze(
    internalEdges.map(([sourceTag, targetTag, medium, label, targetPortKey], idx) =>
      Object.freeze({
        id: `fl65-${codeLower}-e-${String(idx + 1).padStart(2, '0')}`,
        sourceNodeId: `fl65-${codeLower}-${sourceTag}`,
        sourcePortKey: 'out',
        targetNodeId: `fl65-${codeLower}-${targetTag}`,
        targetPortKey: targetPortKey || 'in',
        medium,
        label,
        waypoints: Object.freeze([]),
      })
    )
  );

  const passiveNote = passiveCount > 0 ? ` + ${passiveCount} passive field asset${passiveCount === 1 ? '' : 's'}` : '';

  return Object.freeze({
    id: meta.id,
    slug: meta.slug,
    name: meta.name,
    category: 'textile',
    industry: meta.industry,
    description:
      `Dedicated 2D + 3D zone template extracted from the Flagship 65-Device Textile Hybrid Plant (${zoneLayer.name}): ` +
      `${nodes.length} physical machines binding ${deviceTotal} DB devices${passiveNote}, complete with exact ${zoneSpec.style} raised concrete ground plinth and zone architecture (no plain grid floor).`,
    defaultViewMode: 'split',
    isaProfile: 'industrial_color',
    template: Object.freeze({
      canvas: Object.freeze({
        width: Math.max(1200, Math.round(maxX2d - minX2d + 360)),
        height: Math.max(720, Math.round(maxY2d - minY2d + 320)),
        gridSize: 20,
      }),
      layers: Object.freeze([zoneLayer]),
      nodes,
      edges,
      defaultLogicRules: Object.freeze([]),
      defaultBindings: Object.freeze({}),
    }),
  });
}

export const FLAGSHIP_65_ZONE_TEMPLATES = Object.freeze(
  FLAGSHIP_ZONE_TEMPLATE_META.map(buildIndividualZoneTemplate)
);
