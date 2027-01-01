// Domain Data: Multi-Site Topologies, 30-Profile Part 1 Catalog, 16-Protocol Hub, 5 Contracts, 12 CAD Symbols, Site-Scoped Bilingual SOPs, Auto-Discovery Candidates, Edge Fleet, BDT Tariffs

export const MODULES = [
  { id: 'builder',        group: 'Builder',     personas: ['operator','engineer','architect'], key: 'G N', icon: '<rect x="1.5" y="1.5" width="13" height="13" rx="2"/><line x1="8" y1="4.5" x2="8" y2="11.5"/><line x1="4.5" y1="8" x2="11.5" y2="8"/>' },
  { id: 'overview',       group: 'Operations',  personas: ['operator','engineer','architect'], key: 'G O', icon: '<rect x="1.5" y="1.5" width="5.5" height="5.5"/><rect x="9" y="1.5" width="5.5" height="5.5"/><rect x="1.5" y="9" width="5.5" height="5.5"/><rect x="9" y="9" width="5.5" height="5.5"/>' },
  { id: 'console',        group: 'Operations',  personas: ['operator','engineer','architect'], key: 'G C', icon: '<rect x="1.5" y="2.5" width="13" height="9"/><line x1="5" y1="14" x2="11" y2="14"/><polyline points="3.5,8.5 6,6 8.5,8 12.5,4.5"/>' },
  { id: 'alarms',         group: 'Operations',  personas: ['operator','engineer','architect'], key: 'G L', icon: '<polygon points="8,2 14.5,13.5 1.5,13.5"/><line x1="8" y1="6.5" x2="8" y2="9.5"/><circle cx="8" cy="11.5" r="0.6" fill="currentColor"/>' },
  { id: 'historian',      group: 'Operations',  personas: ['operator','engineer','architect'], key: 'G H', icon: '<line x1="2" y1="13.5" x2="14.5" y2="13.5"/><line x1="2" y1="2" x2="2" y2="13.5"/><polyline points="3.5,10.5 6.5,7 9.5,8.5 13.5,4"/>' },
  { id: 'reports',        group: 'Operations',  personas: ['operator','engineer','architect'], key: 'G R', icon: '<path d="M3.5 1.5h6l3 3v10h-9z"/><polyline points="9.5,1.5 9.5,4.5 12.5,4.5"/><line x1="5.5" y1="8" x2="10.5" y2="8"/><line x1="5.5" y1="11" x2="9" y2="11"/>' },
  { id: 'enterprise-ops', group: 'Operations',  personas: ['engineer','architect'],            key: 'G E', icon: '<rect x="1.5" y="2" width="13" height="4"/><rect x="1.5" y="8" width="5.5" height="6"/><rect x="9" y="8" width="5.5" height="6"/>' },
  { id: 'catalog',        group: 'Engineering', personas: ['operator','engineer','architect'], key: 'G K', icon: '<ellipse cx="8" cy="3.5" rx="5.5" ry="2"/><path d="M2.5 3.5v9c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2v-9"/><path d="M2.5 8c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2"/>' },
  { id: 'comm-protocol',  group: 'Engineering', personas: ['operator','engineer','architect'], key: 'G P', icon: '<path d="M2 5h4v4H2zM10 7h4v4h-4z"/><path d="M6 7h2v2h2"/>' },
  { id: 'collectors',     group: 'Data Plane',  personas: ['operator','engineer','architect'], key: 'G B', icon: '<rect x="2" y="2" width="12" height="4.5"/><rect x="2" y="9.5" width="12" height="4.5"/><circle cx="4.5" cy="4.25" r="0.7" fill="currentColor"/><circle cx="4.5" cy="11.75" r="0.7" fill="currentColor"/>' },
  { id: 'device-config',  group: 'Data Plane',  personas: ['operator','engineer','architect'], key: 'G X', icon: '<rect x="2" y="2" width="12" height="12" rx="1.5"/><line x1="2" y1="6" x2="14" y2="6"/><line x1="6" y1="6" x2="6" y2="14"/>' },
  { id: 'designer',       group: 'Engineering', personas: ['operator','engineer','architect'], key: 'G D', icon: '<rect x="2" y="2" width="5" height="5"/><rect x="9" y="9" width="5" height="5"/><path d="M7 4.5h4.5V9"/>' },
  { id: 'studio',         group: 'Engineering', personas: ['operator','engineer','architect'], key: 'G A', icon: '<polyline points="4.5,5 1.5,8 4.5,11"/><polyline points="11.5,5 14.5,8 11.5,11"/><line x1="9" y1="3" x2="7" y2="13"/>' },
  { id: 'fleet-gis',      group: 'Data Plane',  personas: ['engineer','architect'],            key: 'G M', icon: '<circle cx="8" cy="8" r="6"/><ellipse cx="8" cy="8" rx="2.6" ry="6"/><line x1="2" y1="8" x2="14" y2="8"/>' },
  { id: 'cyber-vision',   group: 'Governance',  personas: ['operator','engineer','architect'], key: 'G V', icon: '<path d="M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8s-2.5 4.5-6.5 4.5S1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>' },
  { id: 'admin',          group: 'Governance',  personas: ['operator','engineer','architect'], key: 'G S', icon: '<path d="M8 1.5l5.5 2.2v4.3c0 3.2-2.2 5.4-5.5 6.5-3.3-1.1-5.5-3.3-5.5-6.5V3.7z"/><polyline points="5.5,8 7.3,9.8 10.8,6.2"/>' },
  { id: 'deploy-fleet',   group: 'Governance',  personas: ['operator','engineer','architect'], key: 'G F', icon: '<path d="M2.5 11.5h11a2.5 2.5 0 0 0 .3-5A4.2 4.2 0 0 0 5.6 5a3.2 3.2 0 0 0-3.1 6.5z"/>' },
];

export const BD_TARIFF = {
  peakRateBdt: 13.20,       // BPDB/REB Industrial HT Peak (17:00–23:00)
  offPeakRateBdt: 9.85,     // Off-Peak
  mdChargePerKwBdt: 90.0,   // Monthly Maximum Demand charge
  contractedMdKw: 900.0,
  pfPenaltyThreshold: 0.95,
  gridCo2KgPerKwh: 0.62,    // Bangladesh grid emission factor (Scope 2)
  yarnKgPerDay: 14200,
};

// GENUINELY DISTINCT MULTI-SITE TOPOLOGIES WITH STATIC ratedKw & SITE ESG UNITS
export const SITE_BLUEPRINTS = {
  'gazipur-01': {
    id: 'gazipur-01',
    name: 'Gazipur Textile · Utility Pilot 01',
    sector: 'RMG Textile Spinning & Dyeing',
    region: 'Gazipur, Dhaka Division · REB 11kV HT',
    contractedMdKw: 900,
    kwh24h: 18640,
    subKwh24h: 18562,
    esgDenom: 14200,
    esgUnit: 'kg CO₂e / kg yarn',
    esgLabel: 'RMG Buyer Scope 2 Intensity',
    hallTitle: 'Gazipur Substation & Chiller Bay (7 Assets)',
    busbarY: 168,
    assets: {
      'TX-01':  { kind: 'transformer', name: '11kV / 415V Sub TX-01',  model: 'Utility Sub TX 1250kVA', uid: 'pt_00a19c4412b08a10', ratedKw: 1250, kw: 782.4, loadPct: 62, volt: 11.02, unit: 'kV',  quality: 'GOOD', tagSeq: 410, bus: 'Modbus TCP 10.10.1.10',      breaker: 'CLOSED', vibMmS: 1.4, rulDays: 410, sld: { x: 75,  y: 44 },  pos3d: [-7.5, 0, -4.0] },
      'MTR-01': { kind: 'incomer',     name: 'Main Incomer ACB-01',    model: 'Siemens SICAM Q100',     uid: 'pt_1f88a309e512b0a1', ratedKw: 900,  kw: 782.4, pf: 0.94, volt: 414.2, amps: 1152.4, kwh: 18640, quality: 'GOOD', tagSeq: 882, bus: 'Modbus TCP 10.10.1.10:502',  breaker: 'CLOSED', vibMmS: 0.9, rulDays: 520, sld: { x: 310, y: 44 },  pos3d: [-2.2, 0, -4.0] },
      'PV-01':  { kind: 'solar',       name: 'Rooftop Solar PV-01',    model: 'Huawei SUN2000-180KTL',  uid: 'pt_88b2e741c094f511', ratedKw: 180,  kw: -112.5, irrad: 760, kwh: 1420,  quality: 'GOOD', tagSeq: 615, bus: 'Modbus TCP 10.10.1.60:502',  breaker: 'CLOSED', vibMmS: 0.2, rulDays: 980, sld: { x: 565, y: 44 },  pos3d: [5.6,  0, -4.5], visionAddon: true },
      'MTR-02': { kind: 'feeder',      name: 'Feeder 1 · Spinning',    model: 'Schneider PM3200',       uid: 'pt_7a9f2c11e402b8d1', ratedKw: 450,  kw: 342.1, amps: -12.345, kwh: 8150, quality: 'GOOD', tagSeq: 882, bus: 'RS-485 COM3 #2',             breaker: 'CLOSED', vibMmS: 2.3, rulDays: 195, sld: { x: 52,  y: 235 }, pos3d: [-6.6, 0,  3.2] },
      'MTR-03': { kind: 'feeder',      name: 'Feeder 2 · Dyeing',      model: 'Schneider PM3200',       uid: 'pt_7a9f2c11e402b8d2', ratedKw: 350,  kw: 248.6, amps: 24.680,  kwh: 5920, quality: 'GOOD', tagSeq: 882, bus: 'RS-485 COM3 #3',             breaker: 'CLOSED', vibMmS: 2.8, rulDays: 148, sld: { x: 242, y: 235 }, pos3d: [-1.8, 0,  3.2] },
      'CHL-01': { kind: 'chiller',     name: 'Chiller Plant · CHL-01', model: 'Thermokon + ABB M4M',    uid: 'pt_9b41d002f319e118', ratedKw: 200,  kw: 128.2, temp: 7.4, retTemp: 12.1, cop: 4.32, kwh: 3052, quality: 'GOOD', tagSeq: 882, bus: 'OPC UA 10.10.1.20:4840', breaker: 'CLOSED', vibMmS: 4.6, rulDays: 42,  sld: { x: 432, y: 235 }, pos3d: [3.2,  0,  2.8] },
      'MTR-04': { kind: 'pump',        name: 'Condenser Pump MTR-04',  model: 'Schneider iEM3000',      uid: 'pt_3c18e904a711c402', ratedKw: 90,   kw: 60.2,  flow: 44.0, kwh: 1440, quality: 'GOOD', tagSeq: 882, bus: 'RS-485 COM3 #4',             breaker: 'CLOSED', vibMmS: 3.1, rulDays: 88,  sld: { x: 622, y: 235 }, pos3d: [7.8,  0,  2.8] },
    },
    rcaDag: [
      { id: 'N1', asset: 'MTR-04', label: 'RS-485 COM3 #4 Drop',       sub: 'Slave #4 Backoff CB', x: 24,  y: 80  },
      { id: 'N2', asset: 'MTR-04', label: 'Condenser Flow Dip',        sub: '44 → 18 m³/h',        x: 248, y: 80  },
      { id: 'N3', asset: 'CHL-01', label: 'CHL-01 Overtemp Hi-Hi',     sub: 'Supply > 12.0 °C',    x: 472, y: 38  },
      { id: 'N4', asset: 'MTR-01', label: 'MD Spike Risk (895 kW)',    sub: 'Peak BDT Tariff',     x: 472, y: 128 },
      { id: 'N5', asset: 'MTR-02', label: 'Spinning Hall HVAC Impact', sub: 'Humidity Drift',      x: 704, y: 80  },
    ],
    rcaEdges: [['N1','N2'], ['N2','N3'], ['N3','N5'], ['N3','N4']],
  },
  'ctg-02': {
    id: 'ctg-02',
    name: 'Chattogram Pharma · Cleanroom Complex',
    sector: 'GMP Sterile Pharma & ISO-7 HVAC',
    region: 'Kalurghat, Chattogram · BPDB 33kV HT',
    contractedMdKw: 650,
    kwh24h: 12340,
    subKwh24h: 12294,
    esgDenom: 48,
    esgUnit: 'kg CO₂e / batch',
    esgLabel: 'GMP Pharma Scope 2 Intensity',
    hallTitle: 'Chattogram Pharma GMP Chiller & Cleanroom Wing (7 Assets)',
    busbarY: 168,
    assets: {
      'TX-P1':  { kind: 'transformer', name: '33kV / 415V Pharma TX',  model: 'ABB Oil-Immersed 1000kVA', uid: 'pt_p101a449e100c910', ratedKw: 1000, kw: 514.2, loadPct: 51, volt: 32.94, unit: 'kV', quality: 'GOOD', tagSeq: 312, bus: 'Modbus TCP 10.20.1.10',      breaker: 'CLOSED', vibMmS: 1.1, rulDays: 560, sld: { x: 75,  y: 44 },  pos3d: [-7.5, 0, -4.2] },
      'MTR-P1': { kind: 'incomer',     name: 'GMP Main Incomer ACB',   model: 'Siemens PAC4200',          uid: 'pt_p102b882a331d004', ratedKw: 650,  kw: 514.2, pf: 0.97, volt: 415.1, amps: 738.0, kwh: 12340, quality: 'GOOD', tagSeq: 720, bus: 'Modbus TCP 10.20.1.10:502',  breaker: 'CLOSED', vibMmS: 0.7, rulDays: 610, sld: { x: 310, y: 44 },  pos3d: [-2.0, 0, -4.2] },
      'PV-P1':  { kind: 'solar',       name: 'Pharma Solar 120kWp',    model: 'SMA Sunny Tripower 120',   uid: 'pt_p107f330c812e991', ratedKw: 120,  kw: -76.4, irrad: 710, kwh: 960,   quality: 'GOOD', tagSeq: 490, bus: 'Modbus TCP 10.20.1.60:502',  breaker: 'CLOSED', vibMmS: 0.2, rulDays: 990, sld: { x: 565, y: 44 },  pos3d: [5.8,  0, -4.2], visionAddon: true },
      'AHU-01': { kind: 'feeder',      name: 'ISO-7 Cleanroom AHU-01', model: 'Siemens S7-1500 + BACnet', uid: 'pt_p103c771f420a112', ratedKw: 220,  kw: 164.5, amps: 242.1,  kwh: 3948, quality: 'GOOD', tagSeq: 720, bus: 'BACnet/IP 10.20.1.40:47808', breaker: 'CLOSED', vibMmS: 1.9, rulDays: 240, sld: { x: 52,  y: 235 }, pos3d: [-6.4, 0,  3.0] },
      'CHL-P1': { kind: 'chiller',     name: 'Glycol Chiller Primary', model: 'Carrier 30XA + OPC UA',    uid: 'pt_p104d219e550b214', ratedKw: 250,  kw: 192.4, temp: 5.2, retTemp: 9.8, cop: 4.55, kwh: 4618, quality: 'GOOD', tagSeq: 720, bus: 'OPC UA 10.20.1.20:4840',    breaker: 'CLOSED', vibMmS: 3.8, rulDays: 64,  sld: { x: 242, y: 235 }, pos3d: [-1.2, 0,  3.0] },
      'CHL-P2': { kind: 'chiller',     name: 'Glycol Chiller Standby', model: 'Carrier 30XA + OPC UA',    uid: 'pt_p105e911c320d315', ratedKw: 250,  kw: 78.6,  temp: 6.1, retTemp: 10.4, cop: 4.48, kwh: 1886, quality: 'GOOD', tagSeq: 720, bus: 'OPC UA 10.20.1.21:4840',    breaker: 'CLOSED', vibMmS: 1.6, rulDays: 310, sld: { x: 432, y: 235 }, pos3d: [3.8,  0,  3.0] },
      'WFI-01': { kind: 'pump',        name: 'WFI Distiller & Loop',   model: 'Endress+Hauser Promag',    uid: 'pt_p106a118b740f416', ratedKw: 110,  kw: 76.2,  flow: 28.5, kwh: 1842, quality: 'GOOD', tagSeq: 720, bus: 'RS-485 COM3 #4',             breaker: 'CLOSED', vibMmS: 2.2, rulDays: 175, sld: { x: 622, y: 235 }, pos3d: [8.0,  0,  3.0] },
    },
    rcaDag: [
      { id: 'P1', asset: 'WFI-01', label: 'WFI Loop Flow Sensor Stall', sub: 'RS-485 COM3 #4',     x: 34,  y: 80  },
      { id: 'P2', asset: 'CHL-P1', label: 'Primary Glycol Temp Drift',  sub: '5.2 → 13.8 °C',      x: 300, y: 38  },
      { id: 'P3', asset: 'CHL-P2', label: 'Standby Chiller Ramp-Up',    sub: 'Auto-Assist Load',   x: 300, y: 128 },
      { id: 'P4', asset: 'AHU-01', label: 'ISO-7 Cleanroom DP Alert',   sub: 'GMP Batch Hold Risk',x: 600, y: 80  },
    ],
    rcaEdges: [['P1','P2'], ['P2','P3'], ['P2','P4'], ['P3','P4']],
  },
};

// 5 FROZEN CONTRACTS (ngx-contracts v1)
export const CONTRACTS = [
  {
    id: 'ngx.catalog.v1',
    title: 'Contract 1 · ngx.catalog.v1',
    owner: 'Part 1 SCADA-DB → Part 2 & Part 3',
    summary: 'Read-only catalog.sqlite v2 (11,492 profiles / 910,179 points) with immutable pt_<16-hex> point_uid ledger, certification_tier, firmware_matcher, options[], and FTS5 (<5 ms).',
    schema: `{
  "$id": "ngx.catalog.v1",
  "contract_version": 1,
  "db_semver": "0.120.0",
  "point_uid": "pt_7a9f2c11e402b8d1",
  "deprecated_to_point_uid": null,
  "certification_tier": "pilot_certified",
  "firmware_matcher": "^v3\\\\.[2-9]",
  "options": ["3P4W", "CT_5A", "kWh_64bit"],
  "protocol_key": "modbus_rtu",
  "address": 3059, "data_type": "float32", "word_order": "BE",
  "max_pdu_registers": 64, "coalesce_group": "blk_meter_3p",
  "access": "read_only"
}`,
  },
  {
    id: 'ngx.driver.v1',
    title: 'Contract 2 · ngx.driver.v1 + Telemetry v1',
    owner: 'Part 2 ngx-collector (Python) → Part 3 & PG',
    summary: 'Canonical telemetry 5-tuple+ envelope with split stream_seq & per-tag tag_seq, plus WIT-isomorphic 5-verb DriverAdapter ABC across all 16 protocols.',
    schema: `{
  "$id": "ngx.telemetry.v1",
  "point_uid": "pt_7a9f2c11e402b8d1",
  "tag_id": 1042, "device_id": "MTR-02",
  "ts_source_ms": 1796295842120, "ts_recv_ms": 1796295842138,
  "value": 342.15, "quality_code": "GOOD", "origin_mode": "SIMULATED",
  "stream_seq": 10482, "tag_seq": 884, "unit": "kW"
}`,
  },
  {
    id: 'HistorianStore.v1',
    title: 'Contract 3 · HistorianStore v1',
    owner: 'Part 2 asyncpg COPY ↔ PG 18 ↔ Part 3 pg',
    summary: '4 frozen methods (writeBatch, queryRange, queryEnergySummary, pruneBefore) over PG 18 weekly + T+4 + DEFAULT partitions with TIMESTAMPTZ(3) & ON CONFLICT DO NOTHING.',
    schema: `{
  "$id": "ngx.historian.v1",
  "engine": "postgresql-18",
  "writer": "asyncpg.copy_records_to_table (Apache-2.0)",
  "primary_key": ["tag_id", "bucket_ts_utc"],
  "timestamp_precision": "TIMESTAMPTZ(3)",
  "partitions": ["weekly", "T+4 pre-created", "DEFAULT (0 rows)"],
  "rollups": ["rollup_1m", "rollup_15m", "rollup_1h"],
  "cold_archive_p3": "DuckDB Parquet (MIT)"
}`,
  },
  {
    id: 'ngx.plant-ir.v1',
    title: 'Contract 4 · ngx.plant-ir.v1 (Layered)',
    owner: 'AI Studio / Designer → ngx-scada-compiler → Part 2',
    summary: 'Compact semantic topology.ir.json separated from view-2d.json (ISA-101) and view-3d.json (Three.js GLB/PBR bindings). Zero secrets; Ed25519 signed runtime-bundle.json.',
    schema: `{
  "$id": "ngx.plant-ir.v1",
  "site_id": "gazipur-01", "revision_id": "rev-014",
  "topology_ir": { "assets": 7, "points": 28, "writes": 0 },
  "view_2d": { "renderer": "DOMParser-safeSvg+widgets", "isa101_red": "alarms_only" },
  "view_3d": { "renderer": "three@0.180.0-MIT", "fallback": "2.5d-iso-canvas" },
  "signature": { "alg": "Ed25519", "bundle_push": "POST /v1/runtime-bundle" }
}`,
  },
  {
    id: 'ScadaTools.v1',
    title: 'Contract 5 · ScadaTools v1 / Industrial MCP',
    owner: 'Part 3 REST (/api/part3/v1/tools/*) → Phase 2 MIT MCP',
    summary: '8 Zod-validated read-only AI tools strictly filtered by caller userId & per-device RBAC ACL, consumed by the 5-Agent HITL Swarm Copilot.',
    schema: `{
  "$id": "ngx.scada-tools.v1",
  "tools": [
    "search_catalog", "get_plant_topology", "get_live_values",
    "query_trend", "get_energy_reconciliation", "list_active_alarms",
    "get_first_out_alarms", "validate_plant_ir"
  ],
  "rbac_enforced": true, "write_tools_registered": 0,
  "llm_policy": "paid_api_enabled=false · local Qwen3-1.7B Q4"
}`,
  },
];

// 30 MULTI-CATEGORY OEM PROFILES (Part 1 catalog.sqlite FTS5 Simulation)
export const CATALOG_30 = [
  { oem: 'Siemens SICAM Q100',      cat: 'Power Meter',  conflict: 'Resolved #419', uid: 'pt_1f88a309e512b0a1', alias: 'legacy:sicam_q100:3', fw: '^v2\\.[4-9]', opts: ['3P4W','CT_5A'],         proto: 'Modbus TCP',      reg: '40001 · F32 BE', scale: '×1.0 kW',   pdu: '64 · blk_power_a', tier: 'pilot_certified', pinned: true },
  { oem: 'Schneider PM3200',        cat: 'Power Meter',  conflict: 'Resolved OEM',  uid: 'pt_7a9f2c11e402b8d1', alias: 'legacy:pm3200:12',    fw: '^v3\\.[2-9]', opts: ['3P4W','kWh_64'],        proto: 'Modbus RTU',      reg: '3059 · F32 BE',  scale: '×1.0 kW',   pdu: '60 · blk_meter_3p',tier: 'pilot_certified', pinned: true },
  { oem: 'Schneider iEM3000',       cat: 'Power Meter',  conflict: 'Resolved OEM',  uid: 'pt_3c18e904a711c402', alias: 'legacy:iem3000:8',    fw: '^v1\\.[8-9]', opts: ['MID','I64_kWh'],        proto: 'Modbus RTU',      reg: '3203 · I64 BE',  scale: '×0.001 kWh',pdu: '48 · blk_energy',  tier: 'pilot_certified', pinned: true },
  { oem: 'Thermokon WRF06',         cat: 'HVAC/Chiller', conflict: 'Resolved OEM',  uid: 'pt_5e20a771c903d410', alias: 'legacy:thermokon:1',  fw: '^v2\\.1',     opts: ['PT1000','RS485'],       proto: 'Modbus RTU',      reg: '0001 · I16 BE',  scale: '×0.1 °C',   pdu: '32 · blk_temp',    tier: 'pilot_certified', pinned: true },
  { oem: 'ABB M4M 20 Network',      cat: 'Power Meter',  conflict: 'Clean',         uid: 'pt_9b41d002f319e118', alias: '—',                   fw: '^v1\\.5',     opts: ['TCP','THD'],            proto: 'Modbus TCP',      reg: '23296 · U32 BE', scale: '×0.01 kW',  pdu: '64 · blk_power',   tier: 'pilot_certified', pinned: true },
  { oem: 'Siemens SENTRON PAC4200', cat: 'Power Meter',  conflict: 'Clean',         uid: 'pt_p102b882a331d004', alias: '—',                   fw: '^v2\\.2',     opts: ['PQ','Harmonics'],       proto: 'Modbus TCP',      reg: '65 · F32 BE',    scale: '×0.001 kW', pdu: '64 · blk_pac42',   tier: 'pilot_certified', pinned: true },
  { oem: 'Siemens S7-1200 CPU',     cat: 'PLC',          conflict: 'Clean',         uid: 'pt_8c44f120b701a099', alias: '—',                   fw: '^v4\\.6',     opts: ['Basic256Sha256'],       proto: 'OPC UA',          reg: 'ns=3;s="DB1".Hz',scale: '×1.0 Hz',   pdu: 'sub 1000ms',       tier: 'oem_verified',    pinned: false },
  { oem: 'Siemens S7-1500 1515-2PN',cat: 'PLC',          conflict: 'Clean',         uid: 'pt_4d11a892c304b208', alias: '—',                   fw: '^v3\\.1',     opts: ['ISO-TCP','RO'],         proto: 'Siemens S7',      reg: 'DB10.DBD0 · F32',scale: '×1.0 bar',  pdu: '222B PDU',         tier: 'oem_verified',    pinned: false },
  { oem: 'Delta VFD-MS300',         cat: 'VFD/Drive',    conflict: 'Clean',         uid: 'pt_2b19d804e113f620', alias: '—',                   fw: '^v1\\.12',    opts: ['RS485','Freq'],         proto: 'Modbus RTU',      reg: '2103H · U16',    scale: '×0.01 Hz',  pdu: '24 · blk_drive',   tier: 'oem_verified',    pinned: false },
  { oem: 'ABB ACS580 Drive',        cat: 'VFD/Drive',    conflict: 'Clean',         uid: 'pt_7c22f910d445a801', alias: '—',                   fw: '^v2\\.11',    opts: ['ModbusTCP','Torque'],   proto: 'Modbus TCP',      reg: '40101 · I16 BE', scale: '×0.1 Hz',   pdu: '32 · blk_acs',     tier: 'oem_verified',    pinned: false },
  { oem: 'Danfoss VLT FC-302',      cat: 'VFD/Drive',    conflict: 'Clean',         uid: 'pt_9e04b612a773c310', alias: '—',                   fw: '^v4\\.8',     opts: ['RS485','PID'],          proto: 'Modbus RTU',      reg: '1613 · U16 BE',  scale: '×0.1 Hz',   pdu: '20 · blk_vlt',     tier: 'oem_verified',    pinned: false },
  { oem: 'Huawei SUN2000-180KTL',   cat: 'Solar PV',     conflict: 'Clean',         uid: 'pt_88b2e741c094f511', alias: '—',                   fw: '^V100R001',   opts: ['SunSpec','MPPT12'],     proto: 'Modbus TCP',      reg: '32080 · I32 BE', scale: '×0.001 kW', pdu: '50 · blk_pv',      tier: 'pilot_certified', pinned: true },
  { oem: 'SMA Sunny Tripower 120',  cat: 'Solar PV',     conflict: 'Clean',         uid: 'pt_p107f330c812e991', alias: '—',                   fw: '^v3\\.10',    opts: ['SunSpec','TCP'],        proto: 'Modbus TCP',      reg: '30775 · I32 BE', scale: '×0.001 kW', pdu: '48 · blk_sma',     tier: 'oem_verified',    pinned: false },
  { oem: 'Carrier 30XA AquaForce',  cat: 'HVAC/Chiller', conflict: 'Clean',         uid: 'pt_p104d219e550b214', alias: '—',                   fw: '^v6\\.0',     opts: ['BACnet','OPCUA'],       proto: 'OPC UA',          reg: 'ns=2;s=Chl.Supply',scale: '×0.1 °C', pdu: 'sub 1000ms',       tier: 'pilot_certified', pinned: true },
  { oem: 'Trane CenTraVac CVHF',    cat: 'HVAC/Chiller', conflict: 'Clean',         uid: 'pt_5a31d800e229b412', alias: '—',                   fw: '^v4\\.2',     opts: ['BACnetIP','COP'],       proto: 'BACnet / JSON-L', reg: 'AI:104 · F32',   scale: '×1.0 °C',   pdu: 'COV Sub',          tier: 'oem_verified',    pinned: false },
  { oem: 'York YVAA Air Chiller',   cat: 'HVAC/Chiller', conflict: 'Clean',         uid: 'pt_6d48a112f809c513', alias: '—',                   fw: '^v3\\.4',     opts: ['BACnetIP','VSD'],       proto: 'BACnet / JSON-L', reg: 'AI:201 · F32',   scale: '×1.0 kW',   pdu: 'COV Sub',          tier: 'oem_verified',    pinned: false },
  { oem: 'Endress+Hauser Promag W', cat: 'Flow/Water',   conflict: 'Clean',         uid: 'pt_p106a118b740f416', alias: '—',                   fw: '^v2\\.06',    opts: ['MagFlow','Totalizer'],  proto: 'Modbus RTU',      reg: '2007 · F32 BE',  scale: '×1.0 m³/h', pdu: '32 · blk_flow',    tier: 'pilot_certified', pinned: true },
  { oem: 'KROHNE OPTIFLUX 4300',    cat: 'Flow/Water',   conflict: 'Clean',         uid: 'pt_3f92c118e401d714', alias: '—',                   fw: '^v4\\.1',     opts: ['RS485','HART'],         proto: 'Modbus RTU',      reg: '30001 · F32 BE', scale: '×1.0 m³/h', pdu: '32 · blk_krohne',  tier: 'oem_verified',    pinned: false },
  { oem: 'Grundfos Hydro MPC-E',    cat: 'Flow/Water',   conflict: 'Clean',         uid: 'pt_1a66b920d314e815', alias: '—',                   fw: '^v3\\.0',     opts: ['CIM200','Bar'],         proto: 'Modbus RTU',      reg: '00301 · U16 BE', scale: '×0.01 bar', pdu: '24 · blk_pump',    tier: 'oem_verified',    pinned: false },
  { oem: 'Sparkplug B Edge Node',   cat: 'Edge Gateway', conflict: 'Clean',         uid: 'pt_f112c388a904e201', alias: '—',                   fw: 'spBv1.0',     opts: ['TLS1.3','QoS1'],        proto: 'MQTT Sparkplug B',reg: 'spBv1.0/NGX',    scale: 'metric kW', pdu: 'TLS 1.3',          tier: 'oem_verified',    pinned: false },
  { oem: 'Forlinx RK3568J NGX Edge',cat: 'Edge Gateway', conflict: 'Rev 0 Thermal', uid: 'pt_e019c774a208f901', alias: '—',                   fw: 'NGX-OS-0.1',  opts: ['ARM64','RS485x4'],      proto: 'NGX JSON-L',      reg: 'sys.cpu_temp',   scale: '×0.1 °C',   pdu: 'NDJSON 1Hz',       tier: 'draft',           pinned: false },
  { oem: 'STM32H743 NGX Soft-IO',   cat: 'Edge Gateway', conflict: 'Rev 0 Unval.',  uid: 'pt_e020d885b319a902', alias: '—',                   fw: 'RTOS-0.1',    opts: ['CAN-FD','ETH'],         proto: 'NGX JSON-L',      reg: 'io.di_mask',     scale: 'bitmask',   pdu: 'SPI Bridge',       tier: 'draft',           pinned: false },
  { oem: 'Advantech ADAM-6017',     cat: 'I/O Module',   conflict: 'Clean',         uid: 'pt_4b77e201c519d108', alias: '—',                   fw: '^v6\\.0',     opts: ['8xAI','4-20mA'],        proto: 'Modbus TCP',      reg: '30001 · U16 BE', scale: '×0.001 mA', pdu: '16 · blk_ai',      tier: 'oem_verified',    pinned: false },
  { oem: 'Moxa ioLogik E1214',      cat: 'I/O Module',   conflict: 'Clean',         uid: 'pt_5c88f312d620e209', alias: '—',                   fw: '^v3\\.5',     opts: ['6xDI','RO'],            proto: 'Modbus TCP',      reg: '10001 · BOOL',   scale: 'discrete',  pdu: '16 · blk_di',      tier: 'oem_verified',    pinned: false },
  { oem: 'Rockwell ControlLogix',   cat: 'PLC',          conflict: 'Clean',         uid: 'pt_a190c422e731f310', alias: '—',                   fw: '^v35\\.0',    opts: ['CIP-EIP','Cached'],     proto: 'CIP / EtherNet-IP',reg:'Program:Main.kW',scale: '×1.0 kW',   pdu: 'CIP Multi-Read',   tier: 'oem_verified',    pinned: false },
  { oem: 'Beckhoff CX5140 TwinCAT', cat: 'PLC',          conflict: 'Clean',         uid: 'pt_b201d533f842a411', alias: '—',                   fw: '^TC3\\.1',    opts: ['ADS-TCP','Stdlib'],     proto: 'Beckhoff ADS',    reg: 'GVL.rPlantKw',   scale: '×1.0 kW',   pdu: 'ADS SumRead',      tier: 'oem_verified',    pinned: false },
  { oem: 'Universal Robots UR10e',  cat: 'Cobot/Robot',  conflict: 'Clean',         uid: 'pt_c312e644a953b512', alias: '—',                   fw: '^Poly5\\.15', opts: ['RTDE-30004','RO'],      proto: 'UR RTDE',         reg: 'actual_q[0..5]', scale: 'rad',       pdu: 'RTDE 10Hz',        tier: 'oem_verified',    pinned: false },
  { oem: 'Mitsubishi FX5U-32MT',    cat: 'PLC',          conflict: 'Pending OEM',   uid: 'pt_6a03e559c210b774', alias: '—',                   fw: '^v1\\.28',    opts: ['SLMP_3E'],              proto: 'WASM .ngxdriver', reg: 'D100 · I16 LE',  scale: '×1.0 rpm',  pdu: '32 · blk_dreg',    tier: 'draft',           pinned: false },
  { oem: 'Janitza UMG 96RM-E',      cat: 'Power Meter',  conflict: 'Clean',         uid: 'pt_d423f755b064c613', alias: '—',                   fw: '^v5\\.0',     opts: ['PQ','THD_U'],           proto: 'Modbus TCP',      reg: '19026 · F32 BE', scale: '×0.001 kW', pdu: '64 · blk_umg',     tier: 'oem_verified',    pinned: false },
  { oem: 'IFM VVB001 Vibration IO', cat: 'PdM Sensor',   conflict: 'Clean',         uid: 'pt_e534a866c175d714', alias: '—',                   fw: '^v1\\.4',     opts: ['RMS_mm_s','FFT'],       proto: 'Modbus TCP',      reg: '40501 · F32 BE', scale: '×0.01 mm/s',pdu: '32 · blk_vib',     tier: 'pilot_certified', pinned: true },
];

// AUTO-DISCOVERY COMMISSIONING CANDIDATES (Network / RS-485 / CSV Scan)
export const DISCOVERY_CANDIDATES = [
  { id: 'MTR-05', kind: 'feeder',  name: 'Feeder 3 · Spinning Ext',  model: 'Schneider PM3200',       uid: 'pt_7a9f2c11e402b8d1', proto: 'Modbus RTU', bus: 'RS-485 COM3 #5',           ratedKw: 450, initKw: 142.0, evidenceType: 'catalog_pin',         confidence: '99.4% · pilot_certified', alarmHi: 410 },
  { id: 'VFD-01', kind: 'feeder',  name: 'Spinning Air Compressor',  model: 'Delta VFD-MS300',        uid: 'pt_2b19d804e113f620', proto: 'Modbus RTU', bus: 'RS-485 COM3 #7',           ratedKw: 160, initKw: 94.5,  evidenceType: 'catalog_pin',         confidence: '97.8% · oem_verified',    alarmHi: 145 },
  { id: 'PV-02',  kind: 'solar',   name: 'Roof Annex Solar PV-02',   model: 'SMA Sunny Tripower 120', uid: 'pt_p107f330c812e991', proto: 'Modbus TCP', bus: 'Modbus TCP 10.10.1.62:502', ratedKw: 120, initKw: -68.4, evidenceType: 'catalog_pin',         confidence: '98.6% · oem_verified',    alarmHi: 115 },
  { id: 'PMP-02', kind: 'pump',    name: 'Makeup Water Booster',     model: 'Grundfos Hydro MPC-E',   uid: 'pt_1a66b920d314e815', proto: 'Modbus RTU', bus: 'RS-485 COM3 #8',           ratedKw: 75,  initKw: 41.2,  evidenceType: 'catalog_pin',         confidence: '96.2% · oem_verified',    alarmHi: 68 },
  { id: 'PLC-05', kind: 'feeder',  name: 'Legacy Dyeing PLC-05',     model: 'Mitsubishi FX5U-32MT',   uid: 'pt_6a03e559c210b774', proto: 'WASM .ngxdriver', bus: 'SLMP 10.10.1.75:5000', ratedKw: 110, initKw: 52.8,  evidenceType: 'unverified_override', confidence: '78.0% · QUARANTINED DRAFT', alarmHi: 95 },
];

// 16 INDUSTRIAL PROTOCOLS HUB (P1 + P2 + EXPLICIT GPLv2 BAN)
export const PROTOCOLS_16 = [
  { id: 'P01', proto: 'Modbus TCP',        phase: 'P1', license: 'BSD-3 (pymodbus)', target: '10.10.1.10:502 (Pool N=4)',   device: 'SICAM Q100 / ABB M4M / PV-01', sec: 'RO · Coalesce 64 reg',   rtt: 6,  comp: 99.98, status: 'ONLINE' },
  { id: 'P02', proto: 'Modbus RTU / RS485',phase: 'P1', license: 'BSD-3 (pymodbus)', target: 'COM3 9600-8N1 (Conc=1)',      device: '9 Slaves (PM3200 / iEM3000)',  sec: 'RO · Exp Backoff CB',    rtt: 19, comp: 99.93, status: 'ONLINE' },
  { id: 'P03', proto: 'OPC UA',            phase: 'P1', license: 'LGPL-3* (tracked)',target: 'opc.tcp://10.10.1.20:4840',   device: 'Chiller / S7-1200 / Carrier',  sec: 'Basic256Sha256 · X509',  rtt: 11, comp: 99.97, status: 'ONLINE' },
  { id: 'P04', proto: 'MQTT / Sparkplug B',phase: 'P1', license: 'EPL-2.0 / MIT',    target: 'mqtts://10.10.1.30:8883',     device: 'spBv1.0/NGX/Edge-01 (QoS1)',   sec: 'TLS 1.3 · NBIRTH/DDATA', rtt: 9,  comp: 99.95, status: 'ONLINE' },
  { id: 'P05', proto: 'Siemens S7 (RO)',   phase: 'P1', license: 'MIT (snap7 RO)',   target: '10.10.1.22:102 (R0/S1)',      device: 'S7-1500 DB10/DB20 Read-Only',  sec: 'ISO-on-TCP · READ_ONLY', rtt: 7,  comp: 99.94, status: 'ONLINE' },
  { id: 'P06', proto: 'BACnet / IP',       phase: 'P1', license: 'MIT (bacpypes3)',  target: '10.10.1.40:47808 (UDP)',      device: 'HVAC AHU-01 / Trane Chiller',  sec: 'COV Sub · READ_ONLY',    rtt: 14, comp: 99.91, status: 'ONLINE' },
  { id: 'P07', proto: 'NGX JSON-L Stream', phase: 'P1', license: 'Proprietary NGX',  target: '127.0.0.1:9100 (NDJSON)',     device: 'Forlinx Edge & FAT Simulators',sec: 'X-NGX-Collector-Token',  rtt: 2,  comp: 99.99, status: 'ONLINE' },
  { id: 'P08', proto: 'Signed .ngxdriver WASM', phase: 'P2', license: 'Apache-2.0 (wasmtime)', target: 'wasmtime (fuel+epoch cap)', device: '15 Serial/Vendor Codecs', sec: 'Ed25519 Signed Sandbox', rtt: 0, comp: 0, status: 'PHASE 2' },
  { id: 'P09', proto: 'Beckhoff ADS/TCP',  phase: 'P2', license: 'MIT (stdlib Py)',  target: '10.10.1.51:48898 (AMS)',      device: 'TwinCAT CX5140 PLC',           sec: 'Zero-Dep Python · RO',   rtt: 0,  comp: 0,     status: 'PHASE 2' },
  { id: 'P10', proto: 'Rockwell CIP / EIP',phase: 'P2', license: 'MIT (pycomm3)',    target: '10.10.1.52:44818 (CIP)',      device: 'ControlLogix / CompactLogix',  sec: 'Cached Tag List · RO',   rtt: 0,  comp: 0,     status: 'PHASE 2' },
  { id: 'P11', proto: 'UR Cobot RTDE',     phase: 'P2', license: 'MIT (stdlib Py)',  target: '10.10.1.53:30004 (RTDE)',     device: 'Universal Robots UR10e',       sec: 'Zero-Dep Python · RO',   rtt: 0,  comp: 0,     status: 'PHASE 2' },
  { id: 'P12', proto: 'DNP3 Outstation',   phase: 'P2', license: 'Apache-2.0',       target: '10.10.1.54:20000 (TCP)',      device: 'Substation RTU / Recloser',    sec: 'Secure Auth v5 · RO',    rtt: 0,  comp: 0,     status: 'PHASE 2' },
  { id: 'P13', proto: 'IEC 60870-5-104',   phase: 'P2', license: 'MIT / Apache-2.0', target: '10.10.1.55:2404 (TCP)',       device: 'Grid 33kV/11kV Bay Controller',sec: 'TLS 1.3 · Read-Only',    rtt: 0,  comp: 0,     status: 'PHASE 2' },
  { id: 'P14', proto: 'DLMS / COSEM',      phase: 'P2', license: 'MIT / Apache-2.0', target: 'Optical / RS-485 Utility',    device: 'BPDB / REB Billing Meter',     sec: 'HLS-GMAC · Read-Only',   rtt: 0,  comp: 0,     status: 'PHASE 2' },
  { id: 'P15', proto: 'PROFINET IO (RO)',  phase: 'P2', license: 'MIT (passive)',    target: 'L2 Eth Mirror Tap',           device: 'Siemens ET200SP IO Rack',      sec: 'Passive Read-Only Tap',  rtt: 0,  comp: 0,     status: 'PHASE 2' },
  { id: 'P16', proto: 'Omron FINS (fins==1.0.5)', phase: 'BANNED', license: 'GPLv2 TAINT', target: 'BLOCKED BY CI SBOM GATE', device: 'Team 2 GPLv2 Library — BANNED', sec: 'HARD DENIED · MIT Rewrite Req', rtt: 0, comp: 0, status: 'BANNED' },
];

// 12 IEC 60617 / ISA-101 SYMBOLS FOR STUDIO-GRADE 2D CAD DESIGNER
export const CAD_SYMBOLS_12 = [
  { type: 'transformer', label: 'Transformer',   code: 'TX',  color: '#727B8C', glyph: '<circle cx="14" cy="14" r="7" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="22" cy="14" r="7" fill="none" stroke="currentColor" stroke-width="1.6"/>' },
  { type: 'breaker',     label: 'ACB Breaker',   code: 'CB',  color: '#22C3E6', glyph: '<rect x="8" y="6" width="20" height="16" fill="none" stroke="currentColor" stroke-width="1.6"/><line x1="12" y1="18" x2="24" y2="10" stroke="currentColor" stroke-width="1.8"/>' },
  { type: 'meter',       label: 'Power Meter',   code: 'PM',  color: '#22C3E6', glyph: '<circle cx="18" cy="14" r="10" fill="none" stroke="currentColor" stroke-width="1.6"/><text x="18" y="18" text-anchor="middle" font-size="9" fill="currentColor" font-weight="700">kW</text>' },
  { type: 'motor',       label: 'Motor / VFD',   code: 'M',   color: '#10B981', glyph: '<circle cx="18" cy="14" r="10" fill="none" stroke="currentColor" stroke-width="1.6"/><text x="18" y="18" text-anchor="middle" font-size="11" fill="currentColor" font-weight="700">M</text>' },
  { type: 'chiller',     label: 'Chiller Unit',  code: 'CHL', color: '#10B981', glyph: '<rect x="5" y="5" width="26" height="18" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M10 14h16M18 8v12M13 10l10 8M23 10l-10 8" stroke="currentColor" stroke-width="1.3"/>' },
  { type: 'pump',        label: 'Centrifugal Pump', code: 'PMP', color: '#22C3E6', glyph: '<circle cx="16" cy="14" r="9" fill="none" stroke="currentColor" stroke-width="1.6"/><polygon points="14,9 23,14 14,19" fill="currentColor"/>' },
  { type: 'cooling',     label: 'Cooling Tower', code: 'CT',  color: '#22C3E6', glyph: '<polygon points="8,23 12,5 24,5 28,23" fill="none" stroke="currentColor" stroke-width="1.6"/><line x1="10" y1="14" x2="26" y2="14" stroke="currentColor" stroke-width="1.2"/>' },
  { type: 'solar',       label: 'Solar PV Array',code: 'PV',  color: '#10B981', glyph: '<polygon points="6,21 11,7 30,7 25,21" fill="none" stroke="currentColor" stroke-width="1.6"/><line x1="18" y1="7" x2="15" y2="21" stroke="currentColor" stroke-width="1.2"/><line x1="8.5" y1="14" x2="27.5" y2="14" stroke="currentColor" stroke-width="1.2"/>' },
  { type: 'tank',        label: 'Storage Tank',  code: 'TNK', color: '#727B8C', glyph: '<rect x="9" y="5" width="18" height="18" rx="3" fill="none" stroke="currentColor" stroke-width="1.6"/><line x1="9" y1="16" x2="27" y2="16" stroke="currentColor" stroke-width="1.4"/>' },
  { type: 'valve',       label: 'Control Valve', code: 'VLV', color: '#E5A00D', glyph: '<polygon points="7,8 18,14 7,20" fill="none" stroke="currentColor" stroke-width="1.5"/><polygon points="29,8 18,14 29,20" fill="none" stroke="currentColor" stroke-width="1.5"/><line x1="18" y1="14" x2="18" y2="4" stroke="currentColor" stroke-width="1.5"/>' },
  { type: 'plc',         label: 'PLC / Edge RTU',code: 'PLC', color: '#8B9CF4', glyph: '<rect x="6" y="5" width="24" height="18" fill="none" stroke="currentColor" stroke-width="1.6"/><line x1="12" y1="5" x2="12" y2="23" stroke="currentColor" stroke-width="1.2"/><circle cx="19" cy="11" r="1.5" fill="currentColor"/><circle cx="24" cy="11" r="1.5" fill="currentColor"/>' },
  { type: 'sensor',      label: 'Temp / Flow IO',code: 'TT',  color: '#E5A00D', glyph: '<circle cx="18" cy="12" r="7" fill="none" stroke="currentColor" stroke-width="1.5"/><line x1="18" y1="19" x2="18" y2="25" stroke="currentColor" stroke-width="1.5"/><text x="18" y="15" text-anchor="middle" font-size="8" fill="currentColor">T</text>' },
];

// SITE-SCOPED BILINGUAL OPERATOR SOP CHECKLISTS (ISA-18.2 Guided Response)
export const INITIAL_SOPS = [
  {
    id: 'SOP-CHL-01',
    site: 'gazipur-01',
    title: 'Chiller Overtemp (>12.0 °C) Emergency Response',
    titleBn: 'চিলার ওভারটেম্প (>১২.০ °C) জরুরি করণীয়',
    trigger: 'CHL-01 Supply Temp Hi-Hi',
    steps: [
      { id: 's1', text: 'Verify Condenser Pump MTR-04 flow > 35 m³/h on 2D/3D Twin.', textBn: '2D/3D টুইনে কনডেনসার পাম্প MTR-04 এর ফ্লো > ৩৫ m³/h নিশ্চিত করুন।' },
      { id: 's2', text: 'Inspect RS-485 COM3 Slave #4 health (rule out stale telemetry before dispatch).', textBn: 'RS-485 COM3 স্লেভ #৪ এর স্ট্যাটাস যাচাই করুন (Stale ডেটা বাতিল করুন)।' },
      { id: 's3', text: 'Dispatch utility technician to physically verify condenser strainer & bypass valve (READ_ONLY SCADA).', textBn: 'কনডেনসার স্ট্রেইনার ও বাইপাস ভালভ যাচাইয়ে ফিল্ড টেকনিশিয়ান পাঠান (SCADA রিড-অনলি)।' },
      { id: 's4', text: 'Log RCA findings in Digital Shift Handover and notify Utility Shift Lead.', textBn: 'ডিজিটাল শিফট হ্যান্ডওভারে RCA লগ করুন এবং ইউটিলিটি শিফট লিডকে জানান।' },
    ],
  },
  {
    id: 'SOP-MD-02',
    site: 'gazipur-01',
    title: 'BDT Peak Tariff 15-Min Max Demand Protection (>860 kW)',
    titleBn: 'পিক ট্যারিফ ১৫-মিনিট MD সুরক্ষা (>৮৬০ kW)',
    trigger: '15-min MD Predictor > 95% Contracted Demand',
    steps: [
      { id: 'm1', text: 'Check Rooftop Solar PV-01 contribution & Grid Net Draw in Historian.', textBn: 'হিস্টোরিয়ানে রুফটপ সোলার PV-01 এর উৎপাদন ও নেট গ্রিড লোড দেখুন।' },
      { id: 'm2', text: 'Confirm Power Factor ≥ 0.95 (avoid REB/BPDB reactive power penalty).', textBn: 'পাওয়ার ফ্যাক্টর ≥ ০.৯৫ নিশ্চিত করুন (REB/BPDB পেনাল্টি এড়াতে)।' },
      { id: 'm3', text: 'Issue manual advisory to Dyeing/Compressor bay to stagger non-critical batch start.', textBn: 'ডাইং/কম্প্রেসার বে-তে অপ্রয়োজনীয় ব্যাচ স্টার্ট বিলম্বিত করার পরামর্শ দিন।' },
    ],
  },
  {
    id: 'SOP-PHM-01',
    site: 'ctg-02',
    title: 'GMP Glycol Chiller CHL-P1 Overtemp (>11.0 °C) Response',
    titleBn: 'ফার্মা গ্লাইকল চিলার CHL-P1 ওভারটেম্প (>১১.০ °C) করণীয়',
    trigger: 'CHL-P1 Glycol Supply > 11.0 °C',
    steps: [
      { id: 'p1', text: 'Verify WFI-01 Distiller & Loop flow > 22 m³/h and rule out RS-485 Slave #4 drop.', textBn: 'WFI-01 লুপ ফ্লো > ২২ m³/h এবং RS-485 স্লেভ #৪ স্ট্যাটাস যাচাই করুন।' },
      { id: 'p2', text: 'Confirm Standby Glycol Chiller CHL-P2 load ramp-up on 2D/3D Twin.', textBn: '2D/3D টুইনে স্ট্যান্ডবাই গ্লাইকল চিলার CHL-P2 এর অটো-অ্যাসিস্ট লোড দেখুন।' },
      { id: 'p3', text: 'Check ISO-7 Cleanroom AHU-01 differential pressure & notify QA Batch Lead.', textBn: 'ISO-7 ক্লিনরুম AHU-01 প্রেসার যাচাই করে QA ব্যাচ লিডকে অবহিত করুন।' },
    ],
  },
  {
    id: 'SOP-GMP-02',
    site: 'ctg-02',
    title: 'ISO-7 Cleanroom Power Quality & BPDB MD Guard (>615 kW)',
    titleBn: 'ISO-7 ক্লিনরুম পাওয়ার কোয়ালিটি ও BPDB MD সুরক্ষা (>৬১৫ kW)',
    trigger: 'MTR-P1 Load > 95% Contracted Demand',
    steps: [
      { id: 'g1', text: 'Verify Pharma Solar PV-P1 offset and MTR-P1 Power Factor ≥ 0.96.', textBn: 'ফার্মা সোলার PV-P1 অফসেট এবং MTR-P1 পাওয়ার ফ্যাক্টর ≥ ০.৯৬ যাচাই করুন।' },
      { id: 'g2', text: 'Log GMP deviation preventive note in Digital Shift Handover (READ_ONLY SCADA).', textBn: 'ডিজিটাল শিফট হ্যান্ডওভারে GMP প্রতিরোধমূলক নোট লগ করুন।' },
    ],
  },
];

// EDGE HARDWARE FLEET & SYMPA DUAL-GATEWAY TOPOLOGY
export const INITIAL_EDGE_FLEET = [
  { id: 'EDGE-GZ-01', hw: 'Forlinx OK3568-C (RK3568J ARM64)', role: 'Primary Collector · Gazipur', rev: 'Rev 0 (Thermal Unvalidated)', os: 'Debian 12 ARM64 + tmpfs WAL', ram: '1.1 / 4.0 GB', cpuTemp: 58.4, status: 'ONLINE (SIM)', note: 'physical test pending · grouped 5s eMMC WAL' },
  { id: 'EDGE-GZ-02', hw: 'STM32H743 NGX Deterministic IO',    role: 'Hard Real-Time IO Coprocessor', rev: 'Rev 0 (Thermal Unvalidated)', os: 'FreeRTOS · Zero Windows SoftPLC', ram: '280 / 1024 KB', cpuTemp: 44.2, status: 'BENCH PENDING', note: 'Hardware Soft-PLC boundary (never in Windows SCADA)' },
  { id: 'GW-SYMPA-A', hw: 'Sympa IoT Gateway A (Active)',      role: 'Dual-Gateway Failover Primary', rev: 'NO NEW PLC Architecture',      os: 'ngx-collector v2 + spool.py', ram: '214 MB',       cpuTemp: 47.1, status: 'ACTIVE',      note: 'Active-passive heartbeat lease (150ms failover drill)' },
  { id: 'GW-SYMPA-B', hw: 'Sympa IoT Gateway B (Standby)',     role: 'Dual-Gateway Failover Standby', rev: 'NO NEW PLC Architecture',      os: 'ngx-collector v2 + spool.py', ram: '188 MB',       cpuTemp: 43.0, status: 'HOT STANDBY', note: 'Zero new PLC capex — mirrors existing RS-485/TCP bus' },
];

// MULTI-FACTORY ASIF (TECH) -> RAFAT (CEO) APPROVAL QUEUE
export const INITIAL_APPROVALS = [
  { id: 'APR-2027-01', site: 'Gazipur Textile', title: 'Add Schneider PM3200 (MTR-05) Spinning Extension Bundle rev-015', requester: 'Riya (HMI Lead)', stage: 'PENDING_ASIF', asifNote: 'Awaiting technical register & coalescing check', rafatNote: 'Locked until Asif Tech Sign-Off', risk: 'READ_ONLY · Low' },
  { id: 'APR-2027-02', site: 'Chattogram Pharma', title: 'Enable Carrier 30XA OPC UA Basic256Sha256 Certificate Pinning', requester: 'OMI (Collector Lead)', stage: 'ASIF_APPROVED', asifNote: 'Verified X.509 thumbprint & RO policy', rafatNote: 'Ready for CEO Final Approval', risk: 'READ_ONLY · Low' },
  { id: 'APR-2027-03', site: 'Gazipur Textile', title: 'Q1 2027 Utility Pilot WinSW + Local HTTPS + Edge Kiosk Release', requester: 'Zian (QA Lead)', stage: 'RAFAT_APPROVED', asifNote: '24h soak & atomic restore verified', rafatNote: 'Approved by Sheikh Rafat (CEO)', risk: 'PILOT GO GATE' },
];

// ==================== ENTERPRISE WAVE 0 DATASETS (12 MODULES) ====================

// 1. BANGLADESH GIS MULTI-SITE FLEET (Gazipur, Chattogram, Narayanganj, Savar)
export const INITIAL_GIS_SITES = [
  {
    id: 'gazipur-01',
    name: 'Gazipur Textile · Utility Pilot 01',
    nameBn: 'গাজীপুর টেক্সটাইল · ইউটিলিটি পাইলট ০১',
    city: 'Gazipur',
    division: 'Dhaka',
    sector: 'RMG Textile Spinning & Dyeing',
    utility: 'REB 11kV HT',
    lat: 23.9999,
    lng: 90.4203,
    mapX: 48,
    mapY: 42,
    capacityKw: 900,
    activeKw: 782.4,
    solarKw: 112.5,
    pf: 0.94,
    completenessPct: 99.88,
    alarmsActive: 0,
    assetsCount: 7,
    edgeNodes: 2,
    status: 'ONLINE',
    blueprintId: 'gazipur-01',
    mode: 'SIM ONLY · HW LOCKED',
  },
  {
    id: 'ctg-02',
    name: 'Chattogram Pharma · Cleanroom Complex',
    nameBn: 'চট্টগ্রাম ফার্মা · ক্লিনরুম কমপ্লেক্স',
    city: 'Chattogram',
    division: 'Chattogram',
    sector: 'GMP Sterile Pharma & ISO-7 HVAC',
    utility: 'BPDB 33kV HT',
    lat: 22.3910,
    lng: 91.8742,
    mapX: 78,
    mapY: 76,
    capacityKw: 650,
    activeKw: 514.2,
    solarKw: 76.4,
    pf: 0.97,
    completenessPct: 99.91,
    alarmsActive: 0,
    assetsCount: 7,
    edgeNodes: 2,
    status: 'ONLINE',
    blueprintId: 'ctg-02',
    mode: 'SIM ONLY · HW LOCKED',
  },
  {
    id: 'narayanganj-03',
    name: 'Narayanganj Knit & ETP Utility Hub',
    nameBn: 'নারায়ণগঞ্জ নিট ও ETP ইউটিলিটি হাব',
    city: 'Narayanganj',
    division: 'Dhaka',
    sector: 'Knitwear Dyeing & Boiler ETP',
    utility: 'DPDC 11kV HT',
    lat: 23.6238,
    lng: 90.5000,
    mapX: 52,
    mapY: 54,
    capacityKw: 1100,
    activeKw: 846.0,
    solarKw: 145.0,
    pf: 0.95,
    completenessPct: 99.72,
    alarmsActive: 1,
    assetsCount: 9,
    edgeNodes: 2,
    status: 'SIM_STANDBY',
    blueprintId: 'gazipur-01',
    mode: 'SIM ONLY · HW LOCKED',
  },
  {
    id: 'savar-04',
    name: 'Savar DEPZ Cold-Chain & Solar Park',
    nameBn: 'সাভার DEPZ কোল্ড-চেইন ও সোলার পার্ক',
    city: 'Savar',
    division: 'Dhaka',
    sector: 'Ammonia Cold-Storage & Rooftop PV',
    utility: 'REB 33kV HT',
    lat: 23.8583,
    lng: 90.2667,
    mapX: 42,
    mapY: 47,
    capacityKw: 750,
    activeKw: 492.8,
    solarKw: 98.2,
    pf: 0.96,
    completenessPct: 99.85,
    alarmsActive: 0,
    assetsCount: 6,
    edgeNodes: 1,
    status: 'SIM_STANDBY',
    blueprintId: 'ctg-02',
    mode: 'SIM ONLY · HW LOCKED',
  },
];

// 2. PURDUE MODEL L0-L4 OT NETWORK TOPOLOGY (IEC 62443 ZONES & CONDUITS)
export const INITIAL_PURDUE_TOPOLOGY = {
  levels: [
    { id: 'L4',   name: 'Level 4 · Enterprise IT / ERP / BI',       sl: 'IT-Z4',  color: '#8B9CF4' },
    { id: 'L3.5', name: 'Level 3.5 · Industrial DMZ / Historian',   sl: 'SL-3',   color: '#E5A00D' },
    { id: 'L3',   name: 'Level 3 · Site SCADA / NGX-3 / PG 18',     sl: 'SL-3',   color: '#22C3E6' },
    { id: 'L2',   name: 'Level 2 · Edge Collectors & Sympa GW',     sl: 'SL-2',   color: '#10B981' },
    { id: 'L1',   name: 'Level 1 · PLCs / Chillers / Inverters',    sl: 'SL-2',   color: '#727B8C' },
    { id: 'L0',   name: 'Level 0 · Field Meters & RS-485 Sensors',  sl: 'SL-1',   color: '#6B7484' },
  ],
  nodes: [
    { id: 'IT-ERP',   level: 'L4',   label: 'Enterprise ERP / Buyer ESG', ip: '192.168.100.10', vlan: 'VLAN-400', proto: 'HTTPS RO Export',   status: 'ONLINE', x: 240, y: 36,  zone: 'Enterprise IT' },
    { id: 'IT-BI',    level: 'L4',   label: 'CEO Fleet Dashboard',        ip: '192.168.100.24', vlan: 'VLAN-400', proto: 'HTTPS / SSE RO',    status: 'ONLINE', x: 560, y: 36,  zone: 'Enterprise IT' },
    { id: 'DMZ-FW',   level: 'L3.5', label: 'OT Firewall + Data Diode',   ip: '10.10.35.1',     vlan: 'VLAN-350', proto: 'Unidirectional RO', status: 'ONLINE', x: 240, y: 112, zone: 'OT DMZ' },
    { id: 'DMZ-MQTT', level: 'L3.5', label: 'Sparkplug B TLS Broker',     ip: '10.10.35.30',    vlan: 'VLAN-350', proto: 'MQTTs :8883 TLS1.3',status: 'ONLINE', x: 560, y: 112, zone: 'OT DMZ' },
    { id: 'SCADA-01', level: 'L3',   label: 'NGX-3 Workstation (loopback)',  ip: '127.0.0.1',      vlan: 'VLAN-300', proto: 'HTTP/SSE + Ed25519',status: 'ONLINE', x: 200, y: 194, zone: 'Site Ops' },
    { id: 'PG18-DB',  level: 'L3',   label: 'PG 18 Historian + SQLite',   ip: '127.0.0.1:5432', vlan: 'VLAN-300', proto: 'asyncpg COPY RO',   status: 'ONLINE', x: 560, y: 194, zone: 'Site Ops' },
    { id: 'EDGE-GZ1', level: 'L2',   label: 'Forlinx RK3568J Edge-01',    ip: '10.10.1.5',      vlan: 'VLAN-200', proto: 'JSON-L / tmpfs WAL',status: 'ONLINE', x: 160, y: 276, zone: 'Edge Control' },
    { id: 'GW-SYMPA', level: 'L2',   label: 'Sympa Dual-GW A/B Pair',     ip: '10.10.1.6',      vlan: 'VLAN-200', proto: 'Active-Standby RO', status: 'ONLINE', x: 460, y: 276, zone: 'Edge Control' },
    { id: 'PLC-CHL',  level: 'L1',   label: 'CHL-01 OPC UA / S7-1500',    ip: '10.10.1.20',     vlan: 'VLAN-100', proto: 'OPC UA Basic256',   status: 'ONLINE', x: 160, y: 356, zone: 'Cell Control' },
    { id: 'INV-PV01', level: 'L1',   label: 'Huawei SUN2000 PV-01',       ip: '10.10.1.60',     vlan: 'VLAN-100', proto: 'Modbus TCP RO',     status: 'ONLINE', x: 420, y: 356, zone: 'Cell Control' },
    { id: 'MTR-BUS',  level: 'L0',   label: 'SICAM Q100 + PM3200 (9x)',   ip: 'COM3 9600-8N1',  vlan: 'RS-485',   proto: 'Modbus RTU Conc=1', status: 'ONLINE', x: 220, y: 432, zone: 'Field I/O' },
    { id: 'SNS-IO',   level: 'L0',   label: 'Thermokon + IFM Vib IO',     ip: 'COM3 #4-#9',     vlan: 'RS-485',   proto: 'PT1000 / 4-20mA',   status: 'ONLINE', x: 520, y: 432, zone: 'Field I/O' },
  ],
  links: [
    { from: 'DMZ-FW',   to: 'IT-ERP',   proto: 'HTTPS RO',         port: 443,  encrypted: true,  direction: 'ONE_WAY_OUT', status: 'HEALTHY' },
    { from: 'DMZ-MQTT', to: 'IT-BI',    proto: 'Sparkplug TLS1.3', port: 8883, encrypted: true,  direction: 'ONE_WAY_OUT', status: 'HEALTHY' },
    { from: 'SCADA-01', to: 'DMZ-FW',   proto: 'HTTPS Signed',     port: 443,  encrypted: true,  direction: 'READ_ONLY',   status: 'HEALTHY' },
    { from: 'SCADA-01', to: 'PG18-DB',  proto: 'PG18 / SQLite',    port: 5432, encrypted: true,  direction: 'LOCAL_LOOP',  status: 'HEALTHY' },
    { from: 'EDGE-GZ1', to: 'SCADA-01', proto: 'NDJSON + SSE',     port: 9100, encrypted: true,  direction: 'INGEST_RO',   status: 'HEALTHY' },
    { from: 'GW-SYMPA', to: 'DMZ-MQTT', proto: 'Sparkplug B',      port: 8883, encrypted: true,  direction: 'INGEST_RO',   status: 'HEALTHY' },
    { from: 'PLC-CHL',  to: 'EDGE-GZ1', proto: 'OPC UA Basic256',  port: 4840, encrypted: true,  direction: 'POLL_RO',     status: 'HEALTHY' },
    { from: 'INV-PV01', to: 'GW-SYMPA', proto: 'Modbus TCP RO',    port: 502,  encrypted: false, direction: 'POLL_RO',     status: 'HEALTHY' },
    { from: 'MTR-BUS',  to: 'EDGE-GZ1', proto: 'RS-485 Modbus',    port: 0,    encrypted: false, direction: 'SERIAL_RO',   status: 'HEALTHY' },
    { from: 'SNS-IO',   to: 'GW-SYMPA', proto: 'RS-485 Backoff',   port: 0,    encrypted: false, direction: 'SERIAL_RO',   status: 'HEALTHY' },
  ],
};

// 3. CUSTOMIZABLE DASHBOARD BUILDER PRESETS
export const INITIAL_DASHBOARDS = [
  {
    id: 'dash-ops-kpi',
    name: 'Executive Utility & MD Watch',
    siteScope: 'ALL',
    locked: false,
    widgets: [
      { id: 'w1', type: 'kpi',        title: 'Main Incomer Load',      assetId: 'MTR-01', colSpan: 1, unit: 'kW',   warnAt: 850 },
      { id: 'w2', type: 'gauge',      title: 'Chiller CHL-01 Supply',  assetId: 'CHL-01', colSpan: 1, unit: '°C',   warnAt: 11.5 },
      { id: 'w3', type: 'solar_gauge',title: 'Rooftop PV-01 Offset',   assetId: 'PV-01',  colSpan: 1, unit: 'kW',   warnAt: 0 },
      { id: 'w4', type: 'bdt_meter',  title: 'BDT Peak Tariff Burn',   assetId: 'MTR-01', colSpan: 1, unit: 'BDT/h',warnAt: 11000 },
      { id: 'w5', type: 'trend',      title: 'Feeder Load Trend',      assetId: 'MTR-02', colSpan: 2, unit: 'kW',   warnAt: 420 },
      { id: 'w6', type: 'alarm_feed', title: 'Live ISA-18.2 Standing', assetId: 'ALL',    colSpan: 2, unit: '',     warnAt: 1 },
    ],
  },
  {
    id: 'dash-oee-batch',
    name: 'Production OEE & Batch Energy',
    siteScope: 'gazipur-01',
    locked: false,
    widgets: [
      { id: 'w7', type: 'oee_ring',   title: 'Shift Overall OEE',      assetId: 'MTR-02', colSpan: 2, unit: '%',    warnAt: 75 },
      { id: 'w8', type: 'kpi',        title: 'Dyeing Feeder Power',    assetId: 'MTR-03', colSpan: 1, unit: 'kW',   warnAt: 310 },
      { id: 'w9', type: 'kpi',        title: 'Condenser Loop Flow',    assetId: 'MTR-04', colSpan: 1, unit: 'm³/h', warnAt: 30 },
    ],
  },
];

// 4. ISA-88 BATCH RECIPES, ACTIVE BATCHES & OEE
export const INITIAL_ISA88_BATCH = {
  recipes: [
    {
      id: 'RCP-DYE-01',
      name: 'Cotton Reactive Dyeing 60°C',
      siteId: 'gazipur-01',
      version: 'v2.4',
      targetDurationMin: 140,
      targetTempC: 60.0,
      estEnergyKwh: 318,
      phases: ['WATER_FILL', 'CAUSTIC_DOSE', 'HEAT_60C', 'DYE_HOLD', 'HOT_RINSE', 'DRAIN'],
      mode: 'SIM ONLY · READ_ONLY',
    },
    {
      id: 'RCP-SPN-03',
      name: 'Combed Ring Yarn 30s Lot',
      siteId: 'gazipur-01',
      version: 'v1.9',
      targetDurationMin: 480,
      targetTempC: 24.5,
      estEnergyKwh: 1620,
      phases: ['BLOWROOM', 'CARDING', 'DRAW_FRAME', 'RING_SPIN', 'AUTO_CONER'],
      mode: 'SIM ONLY · READ_ONLY',
    },
    {
      id: 'RCP-GMP-02',
      name: 'WFI Sterile Loop SIP 121°C',
      siteId: 'ctg-02',
      version: 'v3.1-GMP',
      targetDurationMin: 90,
      targetTempC: 121.0,
      estEnergyKwh: 184,
      phases: ['PURGE', 'STEAM_RAMP', 'HOLD_121C', 'COOLDOWN', 'QA_SIGN'],
      mode: 'SIM ONLY · READ_ONLY',
    },
  ],
  activeBatches: [
    { id: 'B-2026-1204-01', recipeId: 'RCP-DYE-01', siteId: 'gazipur-01', lotCode: 'LOT-RMG-8841', currentPhase: 'DYE_HOLD', progressPct: 64, state: 'RUNNING (SIM)', operator: 'Tariqul (Op-A)', startedAt: '14:10', energyKwh: 204.5 },
    { id: 'B-2026-1204-02', recipeId: 'RCP-SPN-03', siteId: 'gazipur-01', lotCode: 'LOT-YRN-3042', currentPhase: 'RING_SPIN', progressPct: 78, state: 'RUNNING (SIM)', operator: 'Kamrul (Op-B)', startedAt: '08:00', energyKwh: 1265.0 },
    { id: 'B-2026-1204-03', recipeId: 'RCP-GMP-02', siteId: 'ctg-02',     lotCode: 'GMP-WFI-119',  currentPhase: 'HOLD_121C', progressPct: 52, state: 'RUNNING (SIM)', operator: 'Nadia (GMP)',   startedAt: '15:05', energyKwh: 96.2 },
  ],
  oee: {
    availabilityPct: 100.0,
    performancePct: 89.2,
    qualityPct: 98.6,
    overallPct: 88.0,
    plannedProductionMinutes: 480,
    shiftId: 'SHIFT-A-DAY',
    shiftDate: '2026-12-05',
    timezone: 'Asia/Dhaka',
    scopeAsset: 'ALL',
    excludePlannedStops: false,
    calculationMode: 'MANUAL_LOG_DEMO_SIM',
    status: 'SIM_DEMO_SCOPED',
    countedStopMinutes: 0,
    excessStopMinutes: 0,
    shiftTargetUnits: 14200,
    actualUnits: 12680,
    unitLabel: 'kg yarn / shift',
    downtimeLog: [
      { ts: '11:18', asset: 'MTR-03', durationMin: 12, reason: 'Dye vessel fabric reload changeover', category: 'Planned', scoped: false, legacyUnscoped: true },
      { ts: '13:42', asset: 'CHL-01', durationMin: 8,  reason: 'Condenser strainer inspection advisory', category: 'Minor Stop', scoped: false, legacyUnscoped: true },
    ],
  },
};

// 5. ESCALATION RULES & ON-CALL ROSTER (STRICTLY SIMULATED / PAUSED)
export const INITIAL_ESCALATION_RULES = {
  deliveryBanner: 'SIMULATED / PAUSED — Zero external WhatsApp/SMS/Email dispatches (paid_api_enabled: false · PRO WhatsApp paused)',
  channels: {
    whatsapp: { enabled: false, status: 'SIMULATED / PAUSED', note: 'Standing Guardrail: PRO WhatsApp paused' },
    sms:      { enabled: false, status: 'SIMULATED / PAUSED', note: 'paid_api_enabled: false' },
    email:    { enabled: false, status: 'SIMULATED / PAUSED', note: 'Offline air-gapped local pilot' },
    webhook:  { enabled: true,  status: 'LOCAL_LOOPBACK_SIM', note: '127.0.0.1 audit log only' },
  },
  rules: [
    { id: 'ESC-01', tier: 'Tier 1 (0–5 min)',   severity: 'HIGH / CRIT', targetRole: 'Floor Operator On-Duty',   channel: 'Local Annunciator + Audit', delayMin: 0,  status: 'SIMULATED / PAUSED', active: true },
    { id: 'ESC-02', tier: 'Tier 2 (5–15 min)',  severity: 'CRIT UNACK',  targetRole: 'Utility Shift Lead',       channel: 'WhatsApp / Email (PAUSED)', delayMin: 5,  status: 'SIMULATED / PAUSED', active: true },
    { id: 'ESC-03', tier: 'Tier 3 (>15 min)',   severity: 'CRIT / FAT',  targetRole: 'Asif (Tech) → Rafat (CEO)',channel: 'Escalation Ledger (SIM)',   delayMin: 15, status: 'SIMULATED / PAUSED', active: true },
  ],
  roster: [
    { id: 'ONC-1', shift: 'Shift A (07:00–15:00 Asia/Dhaka)', primary: 'Tariqul Islam (Op-A)', backup: 'Asif (Tech Lead)', status: 'ON_DUTY (SIM)', deliveryMode: 'SIMULATED / PAUSED' },
    { id: 'ONC-2', shift: 'Shift B (15:00–23:00 Asia/Dhaka)', primary: 'Kamrul Hasan (Op-B)',  backup: 'OMI (Collector)',  status: 'STANDBY (SIM)', deliveryMode: 'SIMULATED / PAUSED' },
    { id: 'ONC-3', shift: 'Shift C (23:00–07:00 Asia/Dhaka)', primary: 'Mahmudul Haque (Op-C)',backup: 'Zian (QA Lead)',   status: 'OFF_SHIFT',     deliveryMode: 'SIMULATED / PAUSED' },
  ],
};

// 6. CMMS ASSET VAULT, WORK ORDERS, SPARE PARTS & CALIBRATION CERTS
export const INITIAL_CMMS = {
  assets: [
    { assetId: 'TX-01',  siteId: 'gazipur-01', serial: 'ABB-TX1250-2023-088', qrCode: 'NGX-QR-TX01',  installed: '2023-04-12', runtimeHrs: 18420, nextPm: '2027-01-15', healthPct: 94, criticality: 'Tier-A' },
    { assetId: 'MTR-01', siteId: 'gazipur-01', serial: 'SIE-Q100-2024-419',   qrCode: 'NGX-QR-MTR01', installed: '2024-02-01', runtimeHrs: 14110, nextPm: '2027-03-01', healthPct: 98, criticality: 'Tier-A' },
    { assetId: 'PV-01',  siteId: 'gazipur-01', serial: 'HUA-180KTL-2025-112', qrCode: 'NGX-QR-PV01',  installed: '2025-01-18', runtimeHrs: 6240,  nextPm: '2027-02-10', healthPct: 96, criticality: 'Tier-B' },
    { assetId: 'CHL-01', siteId: 'gazipur-01', serial: 'THM-CHL200-2022-041', qrCode: 'NGX-QR-CHL01', installed: '2022-09-05', runtimeHrs: 22980, nextPm: '2026-12-20', healthPct: 72, criticality: 'Tier-A' },
    { assetId: 'MTR-04', siteId: 'gazipur-01', serial: 'SCH-IEM3K-2023-711',  qrCode: 'NGX-QR-MTR04', installed: '2023-06-14', runtimeHrs: 17320, nextPm: '2026-12-28', healthPct: 84, criticality: 'Tier-B' },
    { assetId: 'CHL-P1', siteId: 'ctg-02',     serial: 'CAR-30XA-2024-009',   qrCode: 'NGX-QR-CHLP1', installed: '2024-05-11', runtimeHrs: 12140, nextPm: '2027-01-05', healthPct: 81, criticality: 'GMP-A' },
    { assetId: 'PV-P1',  siteId: 'ctg-02',     serial: 'SMA-STP120-2025-034', qrCode: 'NGX-QR-PVP1',  installed: '2025-03-04', runtimeHrs: 5410,  nextPm: '2027-04-12', healthPct: 99, criticality: 'Tier-B' },
  ],
  workOrders: [
    { id: 'WO-401', assetId: 'CHL-01', title: 'Inspect Condenser Bearing (BPFO 4.6 mm/s)', priority: 'HIGH',   assignee: 'Utility Tech-01', due: '2026-12-10', status: 'OPEN (HITL)', parts: 'SKF-6310-2Z' },
    { id: 'WO-402', assetId: 'MTR-04', title: 'RS-485 Shield Grounding & Strainer Flush',  priority: 'MEDIUM', assignee: 'Field Eng-02',    due: '2026-12-14', status: 'SCHEDULED',   parts: 'RS485-TVS-02' },
    { id: 'WO-403', assetId: 'PV-01',  title: 'Thermal Hotspot Wash — String B4 Panels',   priority: 'LOW',    assignee: 'Solar Crew-A',    due: '2026-12-18', status: 'SCHEDULED',   parts: 'NONE' },
  ],
  spareParts: [
    { sku: 'SKF-6310-2Z',   name: 'SKF 6310 Deep Groove Bearing (Chiller)', qty: 4,  minQty: 2, unitBdt: 4850,  bin: 'GZ-STORE-A2' },
    { sku: 'RS485-TVS-02',  name: 'RS-485 Surge Arrestor + 120Ω Term',      qty: 12, minQty: 5, unitBdt: 920,   bin: 'GZ-ELEC-B1' },
    { sku: 'PT1000-WRF',    name: 'Thermokon PT1000 Immersion Probe',       qty: 2,  minQty: 3, unitBdt: 6400,  bin: 'GZ-INST-C4' },
    { sku: 'HUA-DC-FUSE30', name: '1500V DC PV String Fuse 30A',            qty: 18, minQty: 6, unitBdt: 680,   bin: 'GZ-SOL-D1' },
    { sku: 'GSK-STR-100',   name: 'DN100 Condenser Strainer EPDM Gasket',   qty: 5,  minQty: 2, unitBdt: 1450,  bin: 'GZ-MECH-A4' },
  ],
  calibrations: [
    { certNo: 'BSTI-CAL-2026-0812', assetId: 'MTR-01', standard: 'IEC 62053-22 Class 0.2S', lab: 'BSTI Metrology Dhaka', issued: '2026-02-15', expires: '2027-02-15', status: 'VALID' },
    { certNo: 'ISO17025-THM-441',   assetId: 'CHL-01', standard: 'PT1000 ±0.1°C Traceable', lab: 'BUET Thermal Lab',     issued: '2026-01-10', expires: '2027-01-10', status: 'EXPIRING_SOON' },
    { certNo: 'GMP-CAL-CTG-209',    assetId: 'WFI-01', standard: 'Promag Flow ±0.2% GMP',   lab: 'SGS Chattogram',       issued: '2026-06-01', expires: '2027-06-01', status: 'VALID' },
  ],
};

// 7. VISIONOS CAMERA AI METADATA (LINKED TO PV-01 & PV-P1 + CHL-01 + TX-01)
export const INITIAL_VISION_CAMERAS = [
  {
    id: 'CAM-PV-01',
    name: 'Roof Solar PV-01 Thermal IR',
    siteId: 'gazipur-01',
    assetId: 'PV-01',
    type: 'THERMAL_IR',
    fps: 15,
    resolution: '640×480 LWIR',
    status: 'SIM_STREAM',
    maxTempC: 68.4,
    ambientC: 31.2,
    alertThresholdC: 72.0,
    detections: [
      { label: 'PV String B4 Hotspot', conf: 0.94, severity: 'WARN', box: [0.58, 0.34, 0.22, 0.20] },
      { label: 'Soiling Band Row 2',   conf: 0.87, severity: 'INFO', box: [0.16, 0.52, 0.32, 0.16] },
    ],
    rtspSimNote: 'Offline synthetic LWIR palette — 0 external streams',
  },
  {
    id: 'CAM-CHL-01',
    name: 'Chiller Bay CHL-01 Thermal + PPE',
    siteId: 'gazipur-01',
    assetId: 'CHL-01',
    type: 'OPTICAL_CCTV',
    fps: 25,
    resolution: '1920×1080 Edge AI',
    status: 'SIM_STREAM',
    maxTempC: 46.8,
    ambientC: 29.5,
    alertThresholdC: 65.0,
    detections: [
      { label: 'Compressor Bearing Housing', conf: 0.96, severity: 'OK', box: [0.35, 0.38, 0.28, 0.26] },
      { label: 'PPE Helmet Compliant',       conf: 0.99, severity: 'OK', box: [0.72, 0.25, 0.14, 0.34] },
    ],
    rtspSimNote: 'Local VisionOS edge inference (SIM ONLY)',
  },
  {
    id: 'CAM-TX-01',
    name: '11kV Substation TX-01 Bushing IR',
    siteId: 'gazipur-01',
    assetId: 'TX-01',
    type: 'THERMAL_IR',
    fps: 10,
    resolution: '640×480 LWIR',
    status: 'SIM_STREAM',
    maxTempC: 54.2,
    ambientC: 32.0,
    alertThresholdC: 75.0,
    detections: [
      { label: 'HV Bushing Phase B Nominal', conf: 0.95, severity: 'OK', box: [0.42, 0.22, 0.18, 0.28] },
    ],
    rtspSimNote: 'Offline thermal inspection overlay',
  },
  {
    id: 'CAM-PVP-01',
    name: 'Pharma Solar PV-P1 Thermal Array',
    siteId: 'ctg-02',
    assetId: 'PV-P1',
    type: 'THERMAL_IR',
    fps: 15,
    resolution: '640×480 LWIR',
    status: 'SIM_STREAM',
    maxTempC: 59.1,
    ambientC: 30.4,
    alertThresholdC: 70.0,
    detections: [
      { label: 'Array A1–A6 Uniform', conf: 0.97, severity: 'OK', box: [0.22, 0.28, 0.54, 0.36] },
    ],
    rtspSimNote: 'Chattogram Pharma Roof PV VisionOS Add-On (SIM)',
  },
];

// 8. IEC 62443 CYBER OPS (ZONES, CERTS, FIREWALL, USB POLICY, FAILED LOGINS)
export const INITIAL_CYBER_OPS = {
  compliancePct: 94,
  standard: 'IEC 62443-3-3 SL-2 / SL-3 Ready',
  zones: [
    { zone: 'Zone L0 · Field Meters',   sl: 'SL-1', controlsPass: '8/8',   status: 'PASS', note: 'RS-485 physical isolation + Read-Only coils blocked' },
    { zone: 'Zone L2 · Edge Collector', sl: 'SL-2', controlsPass: '14/15', status: 'PASS', note: 'Split DPAPI + tmpfs WAL; Rev 0 thermal bench pending' },
    { zone: 'Zone L3 · NGX-3 SCADA',    sl: 'SL-3', controlsPass: '19/20', status: 'PASS', note: 'PBKDF2-240k PIN + HttpOnly HMAC sessions + Ed25519' },
    { zone: 'Zone L3.5 · OT DMZ',       sl: 'SL-3', controlsPass: '12/12', status: 'PASS', note: 'Unidirectional export + GPLv2 SBOM CI deny gate' },
  ],
  certificates: [
    { id: 'CERT-ED25519', cn: 'ngx3-bundle-signer.local',    alg: 'Ed25519',        issuer: 'NGX Local Root CA', expires: '2028-12-04', daysLeft: 730, status: 'VALID' },
    { id: 'CERT-HTTPS',   cn: 'scada.gazipur.ngx.local',     alg: 'ECDSA P-256',    issuer: 'NGX Local Root CA', expires: '2027-06-30', daysLeft: 208, status: 'VALID' },
    { id: 'CERT-MQTT',    cn: 'edge-gz-01.spbv1.ngx.local',  alg: 'RSA-3072 TLS1.3',issuer: 'NGX OT Sub-CA',     expires: '2027-03-15', daysLeft: 101, status: 'VALID' },
    { id: 'CERT-OPCUA',   cn: 'ngx-collector-opcua-client',  alg: 'Basic256Sha256', issuer: 'Self-Pinned X.509', expires: '2027-01-20', daysLeft: 47,  status: 'ROTATE_SOON' },
  ],
  firewallPorts: [
    { port: '4700/tcp', bind: '127.0.0.1',    service: 'NGX-3 Local Workstation',   policy: 'ALLOW_LOOPBACK', zone: 'L3' },
    { port: '502/tcp',  bind: '10.10.1.0/24', service: 'Modbus TCP (FC03/FC04 RO)', policy: 'ALLOW_RO',       zone: 'L1' },
    { port: '4840/tcp', bind: '10.10.1.20',   service: 'OPC UA Basic256Sha256',     policy: 'ALLOW_RO',       zone: 'L1' },
    { port: '102/tcp',  bind: '10.10.1.22',   service: 'Siemens S7 ISO-TCP (RO)',   policy: 'ALLOW_RO',       zone: 'L1' },
    { port: '8883/tcp', bind: '10.10.35.30',  service: 'MQTT Sparkplug B TLS 1.3',  policy: 'ALLOW_MTLS',     zone: 'L3.5' },
    { port: '22/tcp',   bind: '0.0.0.0/0',    service: 'SSH Remote Shell',          policy: 'DENY_ALL',       zone: 'ALL' },
    { port: '3389/tcp', bind: '0.0.0.0/0',    service: 'Windows RDP',               policy: 'DENY_ALL',       zone: 'ALL' },
  ],
  usbPolicy: {
    removableStorage: 'DENY_WRITE_AND_EXEC (GPO + udev)',
    authorizedTokens: ['NGX-YUBI-ADMIN-01', 'NGX-BACKUP-ENC-02'],
    lastBlockedEvent: '2026-12-03 18:14:22 — Blocked unknown USB Mass Storage VID:0781 on EDGE-GZ-01 (SIM)',
    autoLockTimeoutMin: 15,
  },
  failedLogins: [
    { ts: '15:42:09', userId: 'u3', source: '127.0.0.1', reason: 'Invalid PIN attempt (1/5)', action: 'LOGGED' },
  ],
};

// 9. OPC UA X.509 CERTIFICATE TRUST STORE
export const INITIAL_OPCUA_CERTS = [
  { id: 'OPC-01', subject: 'CN=CHL-01-Carrier-OPCUA@10.10.1.20',    thumbprint: 'A4:91:C0:2B:77:E4:19:0F:D3:8A', policy: 'Basic256Sha256',  mode: 'SignAndEncrypt', status: 'TRUSTED',  expires: '2028-04-01' },
  { id: 'OPC-02', subject: 'CN=S7-1200-CPU-Gazipur@10.10.1.21',     thumbprint: '7E:30:F1:8C:44:12:99:A1:05:C2', policy: 'Basic256Sha256',  mode: 'SignAndEncrypt', status: 'TRUSTED',  expires: '2027-11-18' },
  { id: 'OPC-03', subject: 'CN=CHL-P1-Pharma-OPCUA@10.20.1.20',     thumbprint: '19:D8:44:6A:B0:F2:33:E7:61:4B', policy: 'Basic256Sha256',  mode: 'SignAndEncrypt', status: 'TRUSTED',  expires: '2028-01-12' },
  { id: 'OPC-04', subject: 'CN=Unknown-Laptop-OpcClient@10.10.1.99',thumbprint: 'FF:02:11:9A:00:4C:88:7D:12:E0', policy: 'None (Insecure)', mode: 'None',           status: 'REJECTED', expires: '2026-12-31' },
];

// 10. SIGNED .NGXDRIVER WASM SANDBOX DRIVERS (PHASE 2)
export const INITIAL_WASM_DRIVERS = [
  { id: 'DRV-WASM-01', name: 'mitsubishi-slmp-ro.ngxdriver',     version: '0.2.1', license: 'MIT',        ed25519Signed: true,  fuelCap: 250000, memCapMb: 16, writeCap: false, status: 'VERIFIED_PHASE2', sha256: '9f84a2c1...77e0' },
  { id: 'DRV-WASM-02', name: 'omron-fins-mit-cleanroom.ngxdriver',version: '0.1.0',license: 'MIT',        ed25519Signed: true,  fuelCap: 200000, memCapMb: 16, writeCap: false, status: 'VERIFIED_PHASE2', sha256: '4b12e8d9...31a4' },
  { id: 'DRV-WASM-03', name: 'dlms-cosem-reb-meter.ngxdriver',   version: '0.3.0', license: 'Apache-2.0', ed25519Signed: true,  fuelCap: 300000, memCapMb: 24, writeCap: false, status: 'VERIFIED_PHASE2', sha256: '7c90f3b5...92d1' },
  { id: 'DRV-WASM-04', name: 'unsigned-legacy-serial.ngxdriver', version: '0.0.1', license: 'UNKNOWN',    ed25519Signed: false, fuelCap: 0,      memCapMb: 0,  writeCap: false, status: 'QUARANTINED',     sha256: '0000dead...beef' },
];

// 11. LOCKED PHASE 2 SBO (SELECT-BEFORE-OPERATE) PREVIEW
export const INITIAL_SBO_PREVIEW = {
  locked: true,
  readOnlyMode: true,
  physicalTestPending: true,
  banner: 'PHASE 2 PREVIEW — LOCKED (SIM ONLY · HW LOCKED · READ_ONLY_MODE=true · 0 PLC/VFD WRITES)',
  requirements: [
    { id: 'SBO-1', label: 'Two-Person Select → Confirm → Execute Workflow', status: 'DESIGN_READY' },
    { id: 'SBO-2', label: 'Hardware Interlock & Physical E-Stop Verification', status: 'physical test pending' },
    { id: 'SBO-3', label: 'Signed Ed25519 Write Lease + 10s Dead-Man Timeout', status: 'LOCKED_PHASE2' },
    { id: 'SBO-4', label: 'Explicit Per-Task CEO Permission (Sheikh Rafat)', status: 'REQUIRED' },
  ],
};

