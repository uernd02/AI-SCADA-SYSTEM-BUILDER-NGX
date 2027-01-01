#!/usr/bin/env node
/**
 * NGX-3 Sector Sample Library Builder (Phase 2)
 * ---------------------------------------------
 * Node 24 ESM — zero external npm packages.
 *
 * Reads:
 *   - ../real-data/expected-totals.json
 *   - ../real-data/REAL-DATA-REGISTER.json
 *
 * Outputs:
 *   - ./index.json
 *   - ./samples/01-water-treatment.json .. 20-mixed-multisite.json
 *   - ./README.md
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const REAL_DATA_DIR = path.resolve(__dirname, '..', 'real-data');
const SAMPLES_DIR = path.join(__dirname, 'samples');

fs.mkdirSync(SAMPLES_DIR, { recursive: true });

const expectedTotals = JSON.parse(
  fs.readFileSync(path.join(REAL_DATA_DIR, 'expected-totals.json'), 'utf8')
);
const realRegister = JSON.parse(
  fs.readFileSync(path.join(REAL_DATA_DIR, 'REAL-DATA-REGISTER.json'), 'utf8')
);

const sliceIndexMap = new Map(
  realRegister.sectorSliceIndex.map((item) => [item.sliceId, item])
);

function mustGetSliceExpected(sliceId) {
  const s = expectedTotals.slices[sliceId];
  if (!s) throw new Error(`Missing expected-totals entry for slice '${sliceId}'`);
  const reg = sliceIndexMap.get(sliceId);
  if (!reg) throw new Error(`Missing REAL-DATA-REGISTER entry for slice '${sliceId}'`);
  const manifest = JSON.parse(
    fs.readFileSync(path.join(REAL_DATA_DIR, 'manifests', `${sliceId}.json`), 'utf8')
  );
  return { expected: s, register: reg, manifest };
}

// ---------------------------------------------------------------------------
// 19 Single-Site Target Sectors Definition
// ---------------------------------------------------------------------------

const SINGLE_SITE_SPECS = [
  {
    order: 1,
    slug: '01-water-treatment',
    title: 'Municipal & Industrial Water Treatment Plant (WTP / RO)',
    sectorCategory: 'Industrial',
    templateId: 'ind-water',
    variantId: null,
    replaySliceId: 'water-treatment',
    companionSliceIds: ['water-swat-tank-sim'],
    clientPrompt:
      'Create a 2D+3D SCADA project for a 25 MLD municipal Water Treatment & RO Plant with river intake pumps, raw water tank LIT-101, rapid sand filters, RO skids, and chlorine dosing. Bind intake flow replay to USGS-01646500 (converted cfs -> m³/h) and keep tank/pump simulation clearly labelled SIMULATED.',
    projectName: 'Dhaka North 25 MLD WTP & RO SCADA',
    clientName: 'Metro Water Utility Authority',
    location: 'Gazipur, Bangladesh',
    sizing: { sites: 1, gateways: 2, plcOrRtu: 3, meters: 8, inverters: 0, equipment: 18, sensors: 24, targetTags: 420 },
    protocol: 'Modbus TCP',
    deviceModel: 'Siemens S7-1500 / Endress+Hauser Promag',
    areaName: 'Intake & RO Process Skid',
    primaryTag: { name: 'INTAKE_FLOW_M3H', addr: '40001', rawUnit: 'ft^3/s', unit: 'm³/h', scale: 101.9406477 },
    secondaryTags: [
      { name: 'RAW_TANK_LIT101_MM', addr: '40003', rawUnit: 'mm', unit: 'mm', scale: 1 },
      { name: 'FEED_PUMP_P101_RUN', addr: '00001', rawUnit: 'bool', unit: 'state', scale: 1 },
      { name: 'RO_PERMEATE_COND_US', addr: '40005', rawUnit: 'uS/cm', unit: 'uS/cm', scale: 1 },
    ],
    scene3dPreset: 'water-treatment-basins-ro',
    alarms: [
      { severity: 'CRITICAL', tag: 'INTAKE_FLOW_M3H', cond: 'LT', threshold: 100000, msg: 'Raw water intake flow critically low' },
      { severity: 'HIGH', tag: 'RAW_TANK_LIT101_MM', cond: 'GT', threshold: 850, msg: 'Raw water tank high level warning' },
    ],
  },
  {
    order: 2,
    slug: '02-oil-tank-farm',
    title: 'Bulk Liquid Oil Tank Farm & Custody Transfer Terminal',
    sectorCategory: 'Industrial',
    templateId: 'ind-oil-gas',
    variantId: 'ind-oil-tank',
    replaySliceId: 'oil-tank-farm',
    companionSliceIds: [],
    clientPrompt:
      'Generate a 2D+3D Oil Tank Farm SCADA terminal with 6 floating-roof crude/HSD storage tanks, ATG radar level gauges, MOV inlet/outlet valves, BS&W analyzers, H2S gas detectors, and ESD interlocks.',
    projectName: 'Chattogram Coastal Oil Terminal SCADA',
    clientName: 'Eastern Petroleum Logistics Ltd.',
    location: 'Patenga, Chattogram',
    sizing: { sites: 1, gateways: 2, plcOrRtu: 2, meters: 6, inverters: 0, equipment: 14, sensors: 30, targetTags: 510 },
    protocol: 'Modbus TCP / OPC UA',
    deviceModel: 'Emerson Rosemount 5900S / Honeywell Enraf',
    areaName: 'Tank Dykes A & B',
    primaryTag: { name: 'TK101_GROSS_VOL_BBL', addr: '40101', rawUnit: 'bbl', unit: 'bbl', scale: 1 },
    secondaryTags: [
      { name: 'TK101_RADAR_LVL_M', addr: '40103', rawUnit: 'm', unit: 'm', scale: 1 },
      { name: 'TK101_H2S_PPM', addr: '40105', rawUnit: 'ppm', unit: 'ppm', scale: 1 },
      { name: 'TK101_INLET_MOV_CMD', addr: '00101', rawUnit: 'bool', unit: 'state', scale: 1 },
    ],
    scene3dPreset: 'tank-farm-floating-roof',
    alarms: [
      { severity: 'CRITICAL', tag: 'TK101_H2S_PPM', cond: 'GT', threshold: 10, msg: 'H2S toxic gas high-high ESD trip' },
      { severity: 'HIGH', tag: 'TK101_RADAR_LVL_M', cond: 'GT', threshold: 13.8, msg: 'Tank 101 high-level overfill warning' },
    ],
  },
  {
    order: 3,
    slug: '03-gas-metering-station',
    title: 'High-Pressure Fiscal Gas Metering & Regulating Station (RMS)',
    sectorCategory: 'Industrial',
    templateId: 'ind-oil-gas',
    variantId: 'ind-gas-metering',
    replaySliceId: 'gas-metering-station',
    companionSliceIds: [],
    clientPrompt:
      'Build a 2D+3D Fiscal Gas Metering & Regulating Station SCADA with dual ultrasonic/orifice meter runs, flow computers (AGA8), pressure regulating valves, gas chromatograph BTU/HHV, and slam-shut safety status.',
    projectName: 'Ashuganj City Gate Gas RMS SCADA',
    clientName: 'Sylhet Gas Transmission Co.',
    location: 'Ashuganj, Brahmanbaria',
    sizing: { sites: 1, gateways: 2, plcOrRtu: 2, meters: 4, inverters: 0, equipment: 10, sensors: 18, targetTags: 340 },
    protocol: 'Modbus RTU/TCP (AGA8)',
    deviceModel: 'Emerson FloBoss S600+ / Daniel Ultrasonic',
    areaName: 'Metering Run A & B',
    primaryTag: { name: 'RUN_A_STD_FLOW_MMSCFD', addr: '40201', rawUnit: 'MMSCFD', unit: 'MMSCFD', scale: 1 },
    secondaryTags: [
      { name: 'RUN_A_STATIC_PRESS_BARG', addr: '40203', rawUnit: 'barg', unit: 'barg', scale: 1 },
      { name: 'RUN_A_ORIFICE_DP_MBAR', addr: '40205', rawUnit: 'mbar', unit: 'mbar', scale: 1 },
      { name: 'GC_GROSS_HHV_BTU_SCF', addr: '40207', rawUnit: 'BTU/scf', unit: 'BTU/scf', scale: 1 },
    ],
    scene3dPreset: 'gas-metering-skid-piping',
    alarms: [
      { severity: 'CRITICAL', tag: 'RUN_A_STATIC_PRESS_BARG', cond: 'GT', threshold: 60, msg: 'High-pressure slam-shut threshold exceeded' },
      { severity: 'MEDIUM', tag: 'GC_GROSS_HHV_BTU_SCF', cond: 'LT', threshold: 1000, msg: 'Gas heating value below contract spec' },
    ],
  },
  {
    order: 4,
    slug: '04-power-distribution',
    title: '33/11 kV Industrial Substation & Feeder Power Distribution',
    sectorCategory: 'Industrial',
    templateId: 'ind-power',
    variantId: null,
    replaySliceId: 'power-distribution',
    companionSliceIds: [],
    clientPrompt:
      'Create a 2D SLD + 3D switchgear twin for a 33/11 kV substation with 2 power transformers, 11 kV bus coupler, 12 outgoing feeders with Schneider PM5560 / protection relays, breaker control status, and harmonic/PF monitoring.',
    projectName: 'Savar 33/11 kV Substation SCADA',
    clientName: 'UE Power Grid Services',
    location: 'Savar EPZ, Dhaka',
    sizing: { sites: 1, gateways: 2, plcOrRtu: 2, meters: 16, inverters: 0, equipment: 14, sensors: 8, targetTags: 640 },
    protocol: 'IEC 61850 / Modbus TCP',
    deviceModel: 'Schneider PM5560 / Easergy P5',
    areaName: '11 kV Switchgear Room',
    primaryTag: { name: 'FDR_11KV_01_ACTIVE_KW', addr: '3000', rawUnit: 'kW', unit: 'kW', scale: 1 },
    secondaryTags: [
      { name: 'FDR_11KV_01_VLL_KV', addr: '3020', rawUnit: 'kV', unit: 'kV', scale: 1 },
      { name: 'FDR_11KV_01_PF', addr: '3084', rawUnit: 'pf', unit: 'pf', scale: 1 },
      { name: 'FDR_11KV_01_CB_CLOSED', addr: '1001', rawUnit: 'bool', unit: 'state', scale: 1 },
    ],
    scene3dPreset: 'substation-33kv-11kv-switchgear',
    alarms: [
      { severity: 'CRITICAL', tag: 'FDR_11KV_01_CB_CLOSED', cond: 'EQ', threshold: 0, msg: '11 kV Feeder 01 breaker tripped open' },
      { severity: 'HIGH', tag: 'FDR_11KV_01_PF', cond: 'LT', threshold: 0.9, msg: 'Power factor below utility penalty limit (0.90)' },
    ],
  },
  {
    order: 5,
    slug: '05-solar-generation',
    title: 'Utility & C&I Solar PV Generation Plant (10 MWp / 20 Inverters)',
    sectorCategory: 'Industrial',
    templateId: 'ind-solar',
    variantId: null,
    replaySliceId: 'solar-generation',
    companionSliceIds: [],
    clientPrompt:
      'Design a 2D SLD + 3D PV array SCADA for a Solar Generation Plant with 50 smart energy meters, 20 string inverters, and 10 weather/irradiance sensors targeting 1,000 SCADA tags, real PVDAQ replay validation, and PR/yield KPIs.',
    projectName: 'N.S Textile 10 MWp Solar PV SCADA',
    clientName: 'N.S Textile Services JV',
    location: 'Mymensingh, Bangladesh',
    // EXACT SIZING REQUIRED BY SPEC: 50 meters, 20 inverters, 10 sensors, 1,000 targetTags
    sizing: { sites: 1, gateways: 4, plcOrRtu: 2, meters: 50, inverters: 20, equipment: 4, sensors: 10, targetTags: 1000 },
    protocol: 'Modbus TCP / SunSpec',
    deviceModel: 'Huawei SUN2000-215KTL / Schneider PM5560 / Kipp&Zonen SMP10',
    areaName: 'PV Array Blocks 1-4 & Inverter Stations',
    primaryTag: { name: 'INV01_AC_POWER_KW', addr: '40084', rawUnit: 'W', unit: 'kW', scale: 0.001 },
    secondaryTags: [
      { name: 'WMS01_POA_IRRADIANCE_WM2', addr: '40001', rawUnit: 'W/m^2', unit: 'W/m^2', scale: 1 },
      { name: 'WMS01_MODULE_TEMP_C', addr: '40003', rawUnit: '°C', unit: '°C', scale: 1 },
      { name: 'MTR01_AC_VOLTAGE_V', addr: '3028', rawUnit: 'V', unit: 'V', scale: 1 },
    ],
    scene3dPreset: 'solar-pv-rooftop-ground-array',
    alarms: [
      { severity: 'CRITICAL', tag: 'INV01_AC_POWER_KW', cond: 'LT', threshold: 0, msg: 'Inverter reverse power / fault state' },
      { severity: 'HIGH', tag: 'WMS01_MODULE_TEMP_C', cond: 'LT', threshold: -50, msg: 'Sensor sentinel (-7999.0) / open-circuit fault detected' },
    ],
  },
  {
    order: 6,
    slug: '06-steel-production',
    title: 'Electric Arc Furnace (EAF) & Rolling Mill Steel Production',
    sectorCategory: 'Industrial',
    templateId: 'ind-steel',
    variantId: null,
    replaySliceId: 'steel-production',
    companionSliceIds: ['manufacturing-mtconnect-sim'],
    clientPrompt:
      'Build a 2D+3D Steel Production SCADA monitoring EAF active kWh, lagging reactive kVarh, power factor, CO2 intensity, rolling mill drive loads, and CNC finishing machine state (MTConnect).',
    projectName: 'Sitakunda Re-Rolling & EAF Steel SCADA',
    clientName: 'Bengal Ispat Steel Ltd.',
    location: 'Sitakunda, Chattogram',
    sizing: { sites: 1, gateways: 3, plcOrRtu: 4, meters: 18, inverters: 0, equipment: 22, sensors: 16, targetTags: 720 },
    protocol: 'OPC UA / Modbus TCP / MTConnect',
    deviceModel: 'ABB Ability Power Meter / Fanuc MTConnect Adapter',
    areaName: 'EAF Melt Shop & Re-Rolling Mill',
    primaryTag: { name: 'EAF_USAGE_KWH', addr: '40501', rawUnit: 'kWh', unit: 'kWh', scale: 1 },
    secondaryTags: [
      { name: 'EAF_LAGGING_KVARH', addr: '40503', rawUnit: 'kVarh', unit: 'kVarh', scale: 1 },
      { name: 'EAF_LAGGING_PF_PCT', addr: '40505', rawUnit: '%', unit: '%', scale: 1 },
      { name: 'VMC01_SPINDLE_LOAD_PCT', addr: 'MTConnect://spindle_load', rawUnit: '%', unit: '%', scale: 1 },
    ],
    scene3dPreset: 'steel-mill-eaf-rolling-bay',
    alarms: [
      { severity: 'CRITICAL', tag: 'EAF_USAGE_KWH', cond: 'GT', threshold: 150, msg: 'EAF 15-min peak demand exceeds transformer thermal limit' },
      { severity: 'HIGH', tag: 'EAF_LAGGING_PF_PCT', cond: 'LT', threshold: 85, msg: 'Lagging power factor capacitor bank compensation alert' },
    ],
  },
  {
    order: 7,
    slug: '07-agro-irrigation-storage',
    title: 'Smart Agro Precision Irrigation & Cold Storage SCADA',
    sectorCategory: 'Industrial',
    templateId: 'ind-agro',
    variantId: null,
    replaySliceId: 'agro-irrigation-storage',
    companionSliceIds: ['agro-scan-temp-c'],
    clientPrompt:
      'Create a 2D+3D Smart Agro SCADA covering multi-depth soil moisture telemetry (2in to 40in), ambient weather (°F converted to °C), solar-powered borehole irrigation pumps, and potato cold-storage rooms.',
    projectName: 'Bogura Precision Irrigation & Cold Storage',
    clientName: 'Barendra Agro Tech',
    location: 'Bogura, Bangladesh',
    sizing: { sites: 1, gateways: 2, plcOrRtu: 2, meters: 4, inverters: 2, equipment: 10, sensors: 20, targetTags: 280 },
    protocol: 'MQTT Sparkplug B / Modbus RTU',
    deviceModel: 'Stevens HydraProbe / LoRaWAN Field Gateway',
    areaName: 'Zone A Drip Fields & Cold Store',
    primaryTag: { name: 'ZONEA_SOIL_MOISTURE_2IN_PCT', addr: '40601', rawUnit: 'pct', unit: '%', scale: 1 },
    secondaryTags: [
      { name: 'FIELD_AIR_TEMP_C', addr: '40603', rawUnit: 'degF', unit: '°C', scale: 1 },
      { name: 'COLDSTORE_01_TEMP_C', addr: '40605', rawUnit: '°C', unit: '°C', scale: 1 },
    ],
    scene3dPreset: 'agro-greenhouse-irrigation-coldstore',
    alarms: [
      { severity: 'HIGH', tag: 'ZONEA_SOIL_MOISTURE_2IN_PCT', cond: 'LT', threshold: 20, msg: 'Root-zone soil moisture below 20% irrigation trigger' },
      { severity: 'CRITICAL', tag: 'COLDSTORE_01_TEMP_C', cond: 'GT', threshold: 6, msg: 'Cold storage chamber temperature excursion' },
    ],
  },
  {
    order: 8,
    slug: '08-pharma-facilities',
    title: 'cGMP Pharmaceutical Cleanroom & Continuous Tablet Press SCADA',
    sectorCategory: 'Industrial',
    templateId: 'ind-pharma',
    variantId: null,
    replaySliceId: 'pharma-facilities',
    companionSliceIds: ['pharma-tablet-press-sim'],
    clientPrompt:
      'Build a 21 CFR Part 11 audit-ready 2D+3D Pharma SCADA separating ISO Class 7 cleanroom HVAC environmental monitoring (Temp, RH, room dP, HEPA dP) from continuous tablet press & LIW feeder process equipment.',
    projectName: 'Tongi cGMP OSD Cleanroom & Tablet Line SCADA',
    clientName: 'Apex BioPharma Ltd.',
    location: 'Tongi BSCIC, Gazipur',
    sizing: { sites: 1, gateways: 2, plcOrRtu: 3, meters: 6, inverters: 0, equipment: 14, sensors: 36, targetTags: 580 },
    protocol: 'OPC UA / BACnet IP',
    deviceModel: 'Siemens Desigo PX / Fette Tablet Press OPC UA',
    areaName: 'ISO Class 7 Compression Suite',
    primaryTag: { name: 'CR07_ROOM_DP_PA', addr: 'AI:101', rawUnit: 'Pa', unit: 'Pa', scale: 1 },
    secondaryTags: [
      { name: 'CR07_TEMP_C', addr: 'AI:102', rawUnit: '°C', unit: '°C', scale: 1 },
      { name: 'CR07_RH_PCT', addr: 'AI:103', rawUnit: '%', unit: '%', scale: 1 },
      { name: 'TP01_MAIN_COMP_FORCE_KN', addr: 'ns=2;s=MainCompForce', rawUnit: 'kN', unit: 'kN', scale: 1 },
    ],
    scene3dPreset: 'pharma-cleanroom-airlock-press',
    alarms: [
      { severity: 'CRITICAL', tag: 'CR07_ROOM_DP_PA', cond: 'LT', threshold: 15, msg: 'Cleanroom positive cascade pressure breach (< 15 Pa)' },
      { severity: 'HIGH', tag: 'CR07_RH_PCT', cond: 'GT', threshold: 50, msg: 'Cleanroom relative humidity out of GMP band' },
    ],
  },
  {
    order: 9,
    slug: '09-garment-factory',
    title: 'RMG Garment Factory Floor KPI & Utility Sub-Metering SCADA',
    sectorCategory: 'Industrial',
    templateId: 'ind-garment',
    variantId: null,
    replaySliceId: 'garment-factory',
    companionSliceIds: [],
    clientPrompt:
      'Generate a 2D+3D Garment Factory SCADA integrating sewing/finishing line shift productivity KPIs (SMV, WIP, target vs actual) with floor electrical power and compressed air utility telemetry.',
    projectName: 'Narayanganj LEED RMG Factory SCADA',
    clientName: 'Padma Apparels Group',
    location: 'Fatullah, Narayanganj',
    sizing: { sites: 1, gateways: 2, plcOrRtu: 2, meters: 20, inverters: 0, equipment: 16, sensors: 18, targetTags: 460 },
    protocol: 'Modbus TCP / MQTT',
    deviceModel: 'Schneider PM2230 / NGX Edge KPI Collector',
    areaName: 'Sewing Floors 1-4 & Finishing',
    primaryTag: { name: 'LINE_ACTUAL_PRODUCTIVITY_PCT', addr: '40701', rawUnit: 'ratio (0..1)', unit: '%', scale: 100 },
    secondaryTags: [
      { name: 'SEWING_FLOOR_KW', addr: '40703', rawUnit: 'kW', unit: 'kW', scale: 1 },
      { name: 'COMP_AIR_HEADER_KPA', addr: '40705', rawUnit: 'kPa', unit: 'kPa', scale: 1 },
    ],
    scene3dPreset: 'garment-sewing-floor-utilities',
    alarms: [
      { severity: 'MEDIUM', tag: 'LINE_ACTUAL_PRODUCTIVITY_PCT', cond: 'LT', threshold: 65, msg: 'Line shift productivity below 65% target alert' },
      { severity: 'HIGH', tag: 'COMP_AIR_HEADER_KPA', cond: 'LT', threshold: 600, msg: 'Compressed air header pressure drop' },
    ],
  },
  {
    order: 10,
    slug: '10-textile-processing',
    title: 'Textile Wet Processing, Dyeing & Steam Boiler Plant SCADA',
    sectorCategory: 'Industrial',
    templateId: 'ind-textile',
    variantId: null,
    replaySliceId: 'textile-processing',
    companionSliceIds: [],
    clientPrompt:
      'Create a 2D+3D Textile Dyeing & Boiler SCADA tracking steam header pressure, steam mass flow (kg/h), soft-water dyeing consumption (m³/h), ETP effluent discharge, and stenter heat-recovery efficiency.',
    projectName: 'Konabari Textile Dyeing & Boiler SCADA',
    clientName: 'N.S Textile Processing Mills',
    location: 'Konabari, Gazipur',
    sizing: { sites: 1, gateways: 2, plcOrRtu: 3, meters: 12, inverters: 0, equipment: 20, sensors: 28, targetTags: 540 },
    protocol: 'Modbus TCP / Profinet',
    deviceModel: 'Siemens S7-1200 / Spirax Sarco Steam Flowmeter',
    areaName: 'Boiler House & Dyeing Range',
    primaryTag: { name: 'BOILER_STEAM_FLOW_KGH', addr: '40801', rawUnit: 'kg/h', unit: 'kg/h', scale: 1 },
    secondaryTags: [
      { name: 'BOILER_STEAM_PRESS_BARG', addr: '40803', rawUnit: 'barg', unit: 'barg', scale: 1 },
      { name: 'DYEING_WATER_FLOW_M3H', addr: '40805', rawUnit: 'm³/h', unit: 'm³/h', scale: 1 },
    ],
    scene3dPreset: 'textile-dyeing-boiler-etp',
    alarms: [
      { severity: 'CRITICAL', tag: 'BOILER_STEAM_PRESS_BARG', cond: 'GT', threshold: 9.5, msg: 'Steam boiler header over-pressure alarm' },
      { severity: 'HIGH', tag: 'BOILER_STEAM_FLOW_KGH', cond: 'GT', threshold: 1800, msg: 'Peak steam demand exceeding single-boiler capacity' },
    ],
  },
  {
    order: 11,
    slug: '11-data-center',
    title: 'Tier-III Data Center DCIM / EPMS & PUE SCADA',
    sectorCategory: 'Industrial',
    templateId: 'ind-datacenter',
    variantId: null,
    replaySliceId: 'data-center',
    companionSliceIds: ['datacenter-rack-ups-sim'],
    clientPrompt:
      'Build a 2D+3D Tier-III Data Center SCADA monitoring IT load, cooling load, live PUE, 2N UPS A/B load %, DC battery bus voltage, CRAC supply temp, and hot/cold aisle rack temperatures.',
    projectName: 'Kaliakoir Tier-III National Data Center DCIM',
    clientName: 'CloudInfra Bangladesh Ltd.',
    location: 'Kaliakoir Hi-Tech Park, Gazipur',
    sizing: { sites: 1, gateways: 4, plcOrRtu: 4, meters: 32, inverters: 0, equipment: 28, sensors: 64, targetTags: 920 },
    protocol: 'SNMP v3 / Modbus TCP / BACnet IP',
    deviceModel: 'Vertiv Liebert NXL UPS / Schneider EcoStruxure PDU',
    areaName: 'White Space Hall A & UPS Room',
    primaryTag: { name: 'DC_IT_LOAD_KW', addr: '40901', rawUnit: 'kW', unit: 'kW', scale: 1 },
    secondaryTags: [
      { name: 'DC_PUE_LIVE', addr: '40903', rawUnit: 'ratio', unit: 'PUE', scale: 1 },
      { name: 'UPS_A1_LOAD_PCT', addr: '1.3.6.1.4.1.476.1', rawUnit: '%', unit: '%', scale: 1 },
      { name: 'RACK_A01_INLET_C', addr: '40907', rawUnit: '°C', unit: '°C', scale: 1 },
    ],
    scene3dPreset: 'datacenter-white-space-crac-ups',
    alarms: [
      { severity: 'CRITICAL', tag: 'RACK_A01_INLET_C', cond: 'GT', threshold: 27, msg: 'ASHRAE A1 rack inlet temperature violation (> 27°C)' },
      { severity: 'HIGH', tag: 'DC_PUE_LIVE', cond: 'GT', threshold: 1.55, msg: 'Facility PUE efficiency degradation alert' },
    ],
  },
  {
    order: 12,
    slug: '12-hvac-plant',
    title: 'Central Chilled Water (CHW) & District Cooling HVAC Plant',
    sectorCategory: 'Industrial',
    templateId: 'ind-hvac',
    variantId: null,
    replaySliceId: 'hvac-plant',
    companionSliceIds: [],
    clientPrompt:
      'Generate a 2D+3D Central HVAC Chiller Plant SCADA with 3 centrifugal chillers, primary/secondary chilled-water pumps, cooling towers, AHU supply/return air loops, CO2 demand-controlled ventilation, and FDD fault alerts.',
    projectName: 'Banani Central Chiller & AHU Plant BMS',
    clientName: 'UE Energy & Control BMS Lab',
    location: 'Banani, Dhaka',
    sizing: { sites: 1, gateways: 2, plcOrRtu: 3, meters: 10, inverters: 0, equipment: 18, sensors: 32, targetTags: 520 },
    protocol: 'BACnet/IP / Modbus TCP',
    deviceModel: 'Delta Controls enteliWEB / York YK Chiller',
    areaName: 'Chiller Plant & Roof Cooling Towers',
    primaryTag: { name: 'CHILLER_PLANT_KW', addr: 'AI:201', rawUnit: 'kW', unit: 'kW', scale: 1 },
    secondaryTags: [
      { name: 'AHU01_SUPPLY_AIR_C', addr: 'AI:202', rawUnit: '°C', unit: '°C', scale: 1 },
      { name: 'AHU01_CHW_VALVE_PCT', addr: 'AO:201', rawUnit: '%', unit: '%', scale: 1 },
      { name: 'ZONE_CO2_PPM', addr: 'AI:205', rawUnit: 'ppm', unit: 'ppm', scale: 1 },
    ],
    scene3dPreset: 'hvac-central-chiller-plant',
    alarms: [
      { severity: 'CRITICAL', tag: 'CHILLER_PLANT_KW', cond: 'GT', threshold: 300, msg: 'Chiller plant kW overload / surge warning' },
      { severity: 'HIGH', tag: 'ZONE_CO2_PPM', cond: 'GT', threshold: 1000, msg: 'Indoor air quality CO2 > 1000 ppm' },
    ],
  },
  {
    order: 13,
    slug: '13-energy-management',
    title: 'Enterprise Grid & Multi-Feeder Energy Management System (EMS)',
    sectorCategory: 'Industrial',
    templateId: 'ind-energy',
    variantId: null,
    replaySliceId: 'energy-management',
    companionSliceIds: ['power-distribution'],
    clientPrompt:
      'Create an Enterprise EMS SCADA tracking utility/grid aggregate demand (EIA-930 AGGREGATE DATA replay in MW), net generation, interchange balance, and sub-plant peak demand tariff optimization.',
    projectName: 'National Industrial Park EMS & Grid Monitor',
    clientName: 'Industrial Zone Energy Authority',
    location: 'Narayanganj Economic Zone',
    sizing: { sites: 1, gateways: 3, plcOrRtu: 2, meters: 24, inverters: 0, equipment: 8, sensors: 12, targetTags: 480 },
    protocol: 'REST / DNP3 / Modbus TCP',
    deviceModel: 'EIA-930 Grid Feed / Schneider ION9000',
    areaName: 'Grid Incomer & EMS Control Desk',
    primaryTag: { name: 'BA_AGGREGATE_DEMAND_MW', addr: 'REST://Demand(MW)', rawUnit: 'MW', unit: 'MW', scale: 1 },
    secondaryTags: [
      { name: 'BA_NET_GENERATION_MW', addr: 'REST://NetGen(MW)', rawUnit: 'MW', unit: 'MW', scale: 1 },
      { name: 'BA_INTERCHANGE_MW', addr: 'REST://Interchange(MW)', rawUnit: 'MW', unit: 'MW', scale: 1 },
    ],
    scene3dPreset: 'ems-control-center-grid-wall',
    alarms: [
      { severity: 'CRITICAL', tag: 'BA_AGGREGATE_DEMAND_MW', cond: 'GT', threshold: 3500, msg: 'Grid balancing demand exceeds peak forecast band' },
      { severity: 'MEDIUM', tag: 'BA_INTERCHANGE_MW', cond: 'LT', threshold: -500, msg: 'High net import interchange deviation' },
    ],
  },
  {
    order: 14,
    slug: '14-cement-plant',
    title: 'Integrated Cement Rotary Kiln & Preheater Calcination SCADA',
    sectorCategory: 'Industrial',
    templateId: 'ind-cement',
    variantId: null,
    replaySliceId: 'cement-plant',
    companionSliceIds: [],
    clientPrompt:
      'Build a 2D+3D Cement Plant SCADA covering raw meal kiln feed rate (t/h), 5-stage preheater cyclone temperatures, calciner coal feed, kiln main drive amps, ID fan current, and clinker free-lime f_CaO quality.',
    projectName: 'Chhatak 5,000 TPD Rotary Kiln SCADA',
    clientName: 'Meghna Cement Works',
    location: 'Chhatak, Sunamganj',
    sizing: { sites: 1, gateways: 3, plcOrRtu: 5, meters: 14, inverters: 0, equipment: 26, sensors: 42, targetTags: 860 },
    protocol: 'OPC UA / Profibus DP / Modbus TCP',
    deviceModel: 'ABB 800xA / Siemens PCS7 Kiln Controller',
    areaName: 'Preheater Tower, Calciner & Rotary Kiln',
    primaryTag: { name: 'KILN_FEED_RATE_TH', addr: 'ns=2;s=KilnFeed', rawUnit: 't/h', unit: 't/h', scale: 1 },
    secondaryTags: [
      { name: 'KILN_DRIVE_AMPS', addr: '41003', rawUnit: 'A', unit: 'A', scale: 1 },
      { name: 'PREHEATER_C4A_TEMP_C', addr: '41005', rawUnit: '°C', unit: '°C', scale: 1 },
      { name: 'CLINKER_FREE_LIME_PCT', addr: '41007', rawUnit: '%', unit: '%', scale: 1 },
    ],
    scene3dPreset: 'cement-rotary-kiln-preheater-tower',
    alarms: [
      { severity: 'CRITICAL', tag: 'KILN_FEED_RATE_TH', cond: 'LT', threshold: 40, msg: 'Kiln raw meal feed starvation interlock' },
      { severity: 'HIGH', tag: 'PREHEATER_C4A_TEMP_C', cond: 'GT', threshold: 900, msg: 'Preheater cyclone C4A coating/over-temperature warning' },
    ],
  },
  {
    order: 15,
    slug: '15-shopping-mall',
    title: 'Mega Shopping Mall BMS, Escalators & Tenant Energy SCADA',
    sectorCategory: 'Commercial',
    templateId: 'com-mall',
    variantId: null,
    replaySliceId: 'shopping-mall',
    companionSliceIds: [],
    clientPrompt:
      'Create a 2D+3D Shopping Mall BMS/SCADA integrating 18 AHUs with CHW valve modulation, atrium CO2/temp control, chiller plant, escalator/elevator run status, and tenant kWh billing meters.',
    projectName: 'Bashundhara Atrium Mall BMS & Energy',
    clientName: 'Capital Retail Properties Ltd.',
    location: 'Dhaka, Bangladesh',
    sizing: { sites: 1, gateways: 3, plcOrRtu: 4, meters: 45, inverters: 0, equipment: 24, sensors: 40, targetTags: 780 },
    protocol: 'BACnet/IP / Modbus TCP',
    deviceModel: 'Honeywell ComfortPoint / Schneider PM5340',
    areaName: 'Atrium AHUs & Tenant Riser Panels',
    primaryTag: { name: 'MALL_AHU01_CHW_VALVE_PCT', addr: 'AO:301', rawUnit: '%', unit: '%', scale: 1 },
    secondaryTags: [
      { name: 'MALL_CHILLER_KW', addr: 'AI:302', rawUnit: 'kW', unit: 'kW', scale: 1 },
      { name: 'ATRIUM_CO2_PPM', addr: 'AI:303', rawUnit: 'ppm', unit: 'ppm', scale: 1 },
    ],
    scene3dPreset: 'commercial-shopping-mall-atrium-bms',
    alarms: [
      { severity: 'HIGH', tag: 'ATRIUM_CO2_PPM', cond: 'GT', threshold: 950, msg: 'Mall food-court / atrium CO2 high occupancy ventilation alert' },
      { severity: 'CRITICAL', tag: 'MALL_CHILLER_KW', cond: 'GT', threshold: 280, msg: 'Chiller electrical demand overload' },
    ],
  },
  {
    order: 16,
    slug: '16-airport-facilities',
    title: 'International Airport Terminal BMS, Baggage & Airfield Lighting SCADA',
    sectorCategory: 'Commercial',
    templateId: 'com-airport',
    variantId: null,
    replaySliceId: 'airport-facilities',
    companionSliceIds: [],
    clientPrompt:
      'Build a 2D+3D Airport Facilities SCADA covering concourse AHUs, jet-bridge 400 Hz GPU power, baggage handling conveyor drives, airfield CCR lighting loops, and emergency DG backup.',
    projectName: 'Hazrat Shahjalal Terminal 3 BMS/SCADA',
    clientName: 'Civil Aviation Facilities Ops',
    location: 'Kurmitola, Dhaka',
    sizing: { sites: 1, gateways: 4, plcOrRtu: 6, meters: 36, inverters: 0, equipment: 34, sensors: 52, targetTags: 940 },
    protocol: 'BACnet/IP / OPC UA / Modbus TCP',
    deviceModel: 'Siemens Desigo CC / Eaton Power Xpert',
    areaName: 'Terminal Concourse & Apron Utility Vault',
    primaryTag: { name: 'CONCOURSE_AHU_SAT_C', addr: 'AI:401', rawUnit: '°C', unit: '°C', scale: 1 },
    secondaryTags: [
      { name: 'CONCOURSE_RAT_C', addr: 'AI:402', rawUnit: '°C', unit: '°C', scale: 1 },
      { name: 'GPU_400HZ_LOAD_KW', addr: '41101', rawUnit: 'kW', unit: 'kW', scale: 1 },
    ],
    scene3dPreset: 'airport-terminal-concourse-apron',
    alarms: [
      { severity: 'CRITICAL', tag: 'CONCOURSE_AHU_SAT_C', cond: 'GT', threshold: 22, msg: 'Departure concourse supply air cooling failure' },
      { severity: 'HIGH', tag: 'GPU_400HZ_LOAD_KW', cond: 'GT', threshold: 180, msg: 'Gate 400 Hz ground power overload' },
    ],
  },
  {
    order: 17,
    slug: '17-hotel',
    title: '5-Star Luxury Hotel BMS, Domestic Hot Water & Energy SCADA',
    sectorCategory: 'Commercial',
    templateId: 'com-hotel',
    variantId: null,
    replaySliceId: 'hotel',
    companionSliceIds: [],
    clientPrompt:
      'Generate a 2D+3D Luxury Hotel BMS/SCADA tracking hourly building electricity replay (BDG2 lodging meter), chiller/heat-pump domestic hot water loops, guestroom FCU occupancy setbacks, and laundry steam.',
    projectName: 'Gulshan Grand 5-Star Hotel BMS',
    clientName: 'Bengal Hospitality Group',
    location: 'Gulshan-2, Dhaka',
    sizing: { sites: 1, gateways: 2, plcOrRtu: 3, meters: 22, inverters: 0, equipment: 16, sensors: 36, targetTags: 560 },
    protocol: 'BACnet/IP / Modbus TCP',
    deviceModel: 'Delta Controls / BDG2 Lodging Meter Profile',
    areaName: 'Guest Tower & Basement MEP Plant',
    primaryTag: { name: 'HOTEL_MAIN_METER_KWH', addr: '41201', rawUnit: 'kWh', unit: 'kWh', scale: 1 },
    secondaryTags: [
      { name: 'DHW_CALORIFIER_TEMP_C', addr: 'AI:501', rawUnit: '°C', unit: '°C', scale: 1 },
      { name: 'BALLROOM_CO2_PPM', addr: 'AI:502', rawUnit: 'ppm', unit: 'ppm', scale: 1 },
    ],
    scene3dPreset: 'hotel-tower-mep-basement',
    alarms: [
      { severity: 'CRITICAL', tag: 'DHW_CALORIFIER_TEMP_C', cond: 'LT', threshold: 60, msg: 'Legionella thermal storage minimum (< 60°C) alert' },
      { severity: 'HIGH', tag: 'HOTEL_MAIN_METER_KWH', cond: 'GT', threshold: 60, msg: 'Hourly hotel demand peak threshold exceeded' },
    ],
  },
  {
    order: 18,
    slug: '18-commercial-building',
    title: 'LEED Platinum Commercial Office Tower BMS & Smart Metering',
    sectorCategory: 'Commercial',
    templateId: 'com-building',
    variantId: null,
    replaySliceId: 'commercial-building',
    companionSliceIds: [],
    clientPrompt:
      'Create a 2D+3D Commercial Office Tower BMS SCADA bound to real BDG2 institutional hourly electricity replay, monitoring VAV boxes, lighting DALI zones, elevator energy, and net-zero rooftop PV offset.',
    projectName: 'Motijheel Corporate Tower BMS',
    clientName: 'Prime Commercial Holdings',
    location: 'Motijheel C/A, Dhaka',
    sizing: { sites: 1, gateways: 2, plcOrRtu: 2, meters: 28, inverters: 2, equipment: 14, sensors: 30, targetTags: 490 },
    protocol: 'BACnet/IP / Modbus TCP',
    deviceModel: 'Schneider EcoStruxure / BDG2 Meter Profile',
    areaName: 'Floors 1-20 Riser & Chiller Roof',
    primaryTag: { name: 'TOWER_ELECTRICITY_KWH', addr: '41301', rawUnit: 'kWh', unit: 'kWh', scale: 1 },
    secondaryTags: [
      { name: 'VAV_FLOOR10_TEMP_C', addr: 'AI:601', rawUnit: '°C', unit: '°C', scale: 1 },
      { name: 'DALI_LIGHTING_KW', addr: '41305', rawUnit: 'kW', unit: 'kW', scale: 1 },
    ],
    scene3dPreset: 'commercial-office-tower-floors',
    alarms: [
      { severity: 'HIGH', tag: 'TOWER_ELECTRICITY_KWH', cond: 'GT', threshold: 165, msg: 'Hourly tower energy consumption exceeding baseline' },
      { severity: 'MEDIUM', tag: 'VAV_FLOOR10_TEMP_C', cond: 'GT', threshold: 25.5, msg: 'Office zone cooling comfort setpoint drift' },
    ],
  },
  {
    order: 19,
    slug: '19-residential',
    title: 'Smart Residential Apartment Complex & Home Energy Management',
    sectorCategory: 'Residential',
    templateId: 'res-complex',
    variantId: null,
    replaySliceId: 'residential',
    companionSliceIds: [],
    clientPrompt:
      'Build a 2D+3D Smart Residential Complex SCADA with appliance-level energy replay (UCI #374 Wh converted to kWh), indoor temperature/RH comfort zones, lift/pump backup DG transfer, and EV charger load balancing.',
    projectName: 'Uttara Lakeview Smart Residences HEMS',
    clientName: 'GreenLiving Estates Ltd.',
    location: 'Uttara Sector 11, Dhaka',
    sizing: { sites: 1, gateways: 2, plcOrRtu: 1, meters: 30, inverters: 1, equipment: 8, sensors: 24, targetTags: 360 },
    protocol: 'MQTT / Modbus TCP',
    deviceModel: 'Eastron SDM630 / Zigbee-to-MQTT Bridge',
    areaName: 'Residential Blocks A-B & Basement EV',
    primaryTag: { name: 'APT_APPLIANCES_KWH', addr: '41401', rawUnit: 'Wh', unit: 'kWh', scale: 0.001 },
    secondaryTags: [
      { name: 'APT_LIVING_TEMP_C', addr: '41403', rawUnit: '°C', unit: '°C', scale: 1 },
      { name: 'APT_LIVING_RH_PCT', addr: '41405', rawUnit: '%', unit: '%', scale: 1 },
    ],
    scene3dPreset: 'residential-apartment-ev-rooftop',
    alarms: [
      { severity: 'HIGH', tag: 'APT_APPLIANCES_KWH', cond: 'GT', threshold: 0.8, msg: '10-min apartment peak appliance draw alert' },
      { severity: 'MEDIUM', tag: 'APT_LIVING_RH_PCT', cond: 'GT', threshold: 65, msg: 'High indoor humidity dehumidification trigger' },
    ],
  },
];

// ---------------------------------------------------------------------------
// Helper to Build Standardized Single-Site Sample JSON
// ---------------------------------------------------------------------------

function buildSingleSiteSample(spec) {
  const { expected, register, manifest } = mustGetSliceExpected(spec.replaySliceId);
  const siteId = `site-${spec.slug}`;
  const gatewayId = `gw-${spec.slug}-01`;
  const primaryDevId = `dev-${spec.slug}-primary-01`;
  const primaryDevUid = `uid-${siteId}-${primaryDevId}`;

  const assetTree = [
    {
      id: `ent-${spec.slug}`,
      uid: `uid-ent-${spec.slug}`,
      siteId,
      parentId: null,
      nodeType: 'ENTERPRISE',
      displayName: spec.clientName,
      children: [
        {
          id: siteId,
          uid: `uid-${siteId}`,
          siteId,
          parentId: `ent-${spec.slug}`,
          nodeType: 'SITE',
          displayName: spec.projectName,
          location: spec.location,
          children: [
            {
              id: `area-${spec.slug}`,
              uid: `uid-area-${spec.slug}`,
              siteId,
              parentId: siteId,
              nodeType: 'AREA',
              displayName: spec.areaName,
              children: [
                {
                  id: gatewayId,
                  uid: `uid-${gatewayId}`,
                  siteId,
                  parentId: `area-${spec.slug}`,
                  nodeType: 'GATEWAY',
                  displayName: 'Primary IoT Edge Gateway 01',
                  model: 'NGX-Forlinx RK3568J Edge Gateway',
                  protocol: spec.protocol,
                },
                {
                  id: primaryDevId,
                  uid: primaryDevUid,
                  siteId,
                  parentId: `area-${spec.slug}`,
                  nodeType: 'DEVICE',
                  displayName: 'Primary Process Instrument / Meter 01',
                  model: spec.deviceModel,
                  protocol: spec.protocol,
                  tagsCount: Math.max(8, Math.round(spec.sizing.targetTags * 0.2)),
                },
                {
                  id: `dev-${spec.slug}-aux-02`,
                  uid: `uid-${siteId}-aux-02`,
                  siteId,
                  parentId: `area-${spec.slug}`,
                  nodeType: 'DEVICE',
                  displayName: 'Secondary Field Controller 02',
                  model: spec.deviceModel,
                  protocol: spec.protocol,
                  tagsCount: Math.max(8, Math.round(spec.sizing.targetTags * 0.15)),
                },
              ],
            },
          ],
        },
      ],
    },
  ];

  // For 05-solar-generation, reflect exact 50 meters + 20 inverters + 10 sensors in summary nodes too
  if (spec.slug === '05-solar-generation') {
    const areaNode = assetTree[0].children[0].children[0];
    areaNode.children.push(
      {
        id: 'grp-solar-inverters-20',
        uid: `uid-${siteId}-inverters-20`,
        siteId,
        parentId: `area-${spec.slug}`,
        nodeType: 'DEVICE_GROUP',
        displayName: 'String Inverter Fleet (20x Huawei SUN2000)',
        count: 20,
        model: 'Huawei SUN2000-215KTL',
        protocol: 'Modbus TCP / SunSpec',
        tagsCount: 400,
      },
      {
        id: 'grp-solar-meters-50',
        uid: `uid-${siteId}-meters-50`,
        siteId,
        parentId: `area-${spec.slug}`,
        nodeType: 'DEVICE_GROUP',
        displayName: 'Smart Feeder & Combiner Meters (50x PM5560)',
        count: 50,
        model: 'Schneider PM5560',
        protocol: 'Modbus TCP',
        tagsCount: 500,
      },
      {
        id: 'grp-solar-sensors-10',
        uid: `uid-${siteId}-sensors-10`,
        siteId,
        parentId: `area-${spec.slug}`,
        nodeType: 'DEVICE_GROUP',
        displayName: 'Weather & Pyranometer Stations (10x WMS)',
        count: 10,
        model: 'Kipp & Zonen SMP10 + Pt100',
        protocol: 'Modbus RTU/TCP',
        tagsCount: 100,
      }
    );
  }

  const tagDictionaryPreview = [
    {
      tagId: `tag-${spec.slug}-01`,
      uid: `uid-tag-${spec.slug}-01`,
      siteId,
      deviceUid: primaryDevUid,
      tagName: spec.primaryTag.name,
      address: spec.primaryTag.addr,
      dataType: 'FLOAT32',
      rawUnit: spec.primaryTag.rawUnit,
      unit: spec.primaryTag.unit,
      scaleFactor: spec.primaryTag.scale,
      dataClass: expected.dataClass,
      replayBinding: `real-data/slices/${spec.replaySliceId}.json`,
    },
    ...spec.secondaryTags.map((st, idx) => ({
      tagId: `tag-${spec.slug}-0${idx + 2}`,
      uid: `uid-tag-${spec.slug}-0${idx + 2}`,
      siteId,
      deviceUid: primaryDevUid,
      tagName: st.name,
      address: st.addr,
      dataType: st.rawUnit === 'bool' ? 'BOOL' : 'FLOAT32',
      rawUnit: st.rawUnit,
      unit: st.unit,
      scaleFactor: st.scale,
      dataClass: expected.dataClass,
      replayBinding: null,
    })),
  ];

  const commDraft = {
    protocols: [spec.protocol],
    pollIntervalMs: expected.count <= 96 ? 5000 : 1000,
    failoverMode: 'Dual IoT Gateway Hot-Standby',
    templateReuse: {
      profileId: `prof-${spec.templateId}`,
      deviceModel: spec.deviceModel,
      registerMapCount: tagDictionaryPreview.length,
      reusedAcrossDevices: Math.max(2, spec.sizing.meters + spec.sizing.inverters),
    },
    perDeviceOverrides: [
      {
        deviceUid: primaryDevUid,
        deviceId: primaryDevId,
        siteId,
        hostOrAddress: '10.10.1.11',
        portOrBaud: spec.protocol.includes('BACnet') ? 47808 : 502,
        unitId: 1,
        pollIntervalMs: 1000,
        scalingOverride: spec.primaryTag.scale !== 1 ? { factor: spec.primaryTag.scale } : null,
      },
      {
        deviceUid: `uid-${siteId}-aux-02`,
        deviceId: `dev-${spec.slug}-aux-02`,
        siteId,
        hostOrAddress: '10.10.1.12',
        portOrBaud: spec.protocol.includes('BACnet') ? 47808 : 502,
        unitId: 2,
        pollIntervalMs: 2000,
        scalingOverride: null,
      },
    ],
  };

  const scene2d3dSpec = {
    mode2d: {
      canvasType: spec.templateId.startsWith('ind-power') || spec.templateId === 'ind-solar' || spec.templateId === 'ind-energy'
        ? 'Single-Line Diagram (SLD) + Process KPI'
        : 'Interactive P&ID / System Schematic',
      layers: ['Background Grid', 'Process Piping / Busbars', 'Equipment Symbols', 'Live Value Badges', 'Alarm Annunciators'],
      theme: { healthy: '#16A34A', flow: '#06B6D4', criticalAlarm: '#DC2626' },
    },
    mode3d: {
      renderer: 'Three.js PBR',
      scenePreset: spec.scene3dPreset,
      cameraDefault: [28, 18, 28],
      cameraTarget: [0, 2, 0],
      assetBindings: [
        { nodeId: primaryDevId, meshName: 'Primary_Equipment_01', bindTag: spec.primaryTag.name },
      ],
    },
  };

  const alarmRules = spec.alarms.map((a, idx) => ({
    ruleId: `alm-${spec.slug}-0${idx + 1}`,
    tagName: a.tag,
    severity: a.severity,
    condition: a.cond,
    threshold: a.threshold,
    deadband: 0.5,
    delaySec: a.severity === 'CRITICAL' ? 2 : 10,
    colorHex: a.severity === 'CRITICAL' ? '#DC2626' : '#F59E0B',
    message: a.msg,
  }));

  const trendSpec = {
    defaultWindow: '48h',
    samplingIntervalSec: manifest.samplingIntervalSec,
    penGroups: [
      {
        groupName: 'Primary Replay KPI',
        tags: [spec.primaryTag.name, ...spec.secondaryTags.slice(0, 2).map((t) => t.name)],
      },
    ],
  };

  const reportSpec = {
    scheduleCron: '0 6 * * *',
    timezone: 'Asia/Dhaka',
    formats: ['PDF', 'CSV'],
    kpis: ['Total / Sum', 'Daily Average', 'Peak Max', 'Gap / Bad-Quality Count'],
  };

  return {
    slug: spec.slug,
    order: spec.order,
    title: spec.title,
    sectorCategory: spec.sectorCategory,
    templateId: spec.templateId,
    variantId: spec.variantId,
    isMultiSite: false,
    clientPrompt: spec.clientPrompt,
    projectName: spec.projectName,
    clientName: spec.clientName,
    location: spec.location,
    deploymentMode: '2d-3d',
    deploymentModesSupported: ['2d-3d', '2d-only'],
    replaySliceId: spec.replaySliceId,
    companionSliceIds: spec.companionSliceIds,
    dataClass: expected.dataClass,
    sizing: spec.sizing,
    sites: [
      {
        siteId,
        siteName: spec.projectName,
        sectorType: spec.templateId,
        timezone: 'Asia/Dhaka',
        replaySliceId: spec.replaySliceId,
      },
    ],
    assetTree,
    commDraft,
    tagDictionaryPreview,
    scene2d3dSpec,
    alarmRules,
    trendSpec,
    reportSpec,
    expectedResults: {
      sliceId: spec.replaySliceId,
      ...expected,
      provenance: {
        exactFile: register.exactFile,
        reuseTerms: register.reuseTerms,
        permissions: register.permissions,
        blocker: register.blocker,
      },
    },
  };
}

// ---------------------------------------------------------------------------
// 20th Sample: Mixed Multi-Site Project (Solar + Power + Commercial/HVAC)
// ---------------------------------------------------------------------------

function buildMixedMultiSiteSample() {
  const solarExp = mustGetSliceExpected('solar-generation');
  const powerExp = mustGetSliceExpected('power-distribution');
  const hvacExp = mustGetSliceExpected('hvac-plant');

  const sites = [
    {
      siteId: 'site-dhaka-solar',
      siteName: 'Dhaka Rooftop Solar Array (2.5 MWp)',
      sectorType: 'ind-solar',
      timezone: 'Asia/Dhaka',
      replaySliceId: 'solar-generation',
    },
    {
      siteId: 'site-gazipur-power',
      siteName: 'Gazipur 33/11 kV Main Receiving Substation',
      sectorType: 'ind-power',
      timezone: 'Asia/Dhaka',
      replaySliceId: 'power-distribution',
    },
    {
      siteId: 'site-gulshan-hvac',
      siteName: 'Gulshan HQ Central Chiller & HVAC Plant',
      sectorType: 'ind-hvac',
      timezone: 'Asia/Dhaka',
      replaySliceId: 'hvac-plant',
    },
  ];

  // CRITICAL: Place identical displayName: "Main Incomer Meter 01" and identical model: "Schneider PM5560"
  // in all 3 sub-sites with strictly unique stable id, uid, and siteId!
  const incomers = [
    {
      siteId: 'site-dhaka-solar',
      id: 'dev-dhaka-incomer-01',
      uid: 'uid-site-dhaka-solar-main-incomer-01',
      parentId: 'area-dhaka-solar-lv',
      host: '10.20.1.11',
      unitId: 1,
    },
    {
      siteId: 'site-gazipur-power',
      id: 'dev-gazipur-incomer-01',
      uid: 'uid-site-gazipur-power-main-incomer-01',
      parentId: 'area-gazipur-11kv-swgr',
      host: '10.20.2.11',
      unitId: 1,
    },
    {
      siteId: 'site-gulshan-hvac',
      id: 'dev-gulshan-incomer-01',
      uid: 'uid-site-gulshan-hvac-main-incomer-01',
      parentId: 'area-gulshan-chiller-mcc',
      host: '10.20.3.11',
      unitId: 1,
    },
  ];

  const assetTree = [
    {
      id: 'ent-ulterior-enterprise',
      uid: 'uid-ent-ulterior-enterprise',
      siteId: 'enterprise-global',
      parentId: null,
      nodeType: 'ENTERPRISE',
      displayName: 'Bengal Industrial & Commercial Group',
      children: [
        {
          id: 'site-dhaka-solar',
          uid: 'uid-site-dhaka-solar',
          siteId: 'site-dhaka-solar',
          parentId: 'ent-ulterior-enterprise',
          nodeType: 'SITE',
          displayName: 'Dhaka Rooftop Solar Array (2.5 MWp)',
          children: [
            {
              id: 'area-dhaka-solar-lv',
              uid: 'uid-area-dhaka-solar-lv',
              siteId: 'site-dhaka-solar',
              parentId: 'site-dhaka-solar',
              nodeType: 'AREA',
              displayName: 'Solar AC Combiner & Inverter Deck',
              children: [
                {
                  id: incomers[0].id,
                  uid: incomers[0].uid,
                  siteId: incomers[0].siteId,
                  parentId: incomers[0].parentId,
                  nodeType: 'DEVICE',
                  displayName: 'Main Incomer Meter 01',
                  model: 'Schneider PM5560',
                  protocol: 'Modbus TCP',
                  tagsCount: 45,
                },
                {
                  id: 'dev-dhaka-inv-01',
                  uid: 'uid-site-dhaka-solar-inv-01',
                  siteId: 'site-dhaka-solar',
                  parentId: 'area-dhaka-solar-lv',
                  nodeType: 'DEVICE',
                  displayName: 'PV String Inverter 01',
                  model: 'Huawei SUN2000-215KTL',
                  protocol: 'Modbus TCP',
                  tagsCount: 30,
                },
              ],
            },
          ],
        },
        {
          id: 'site-gazipur-power',
          uid: 'uid-site-gazipur-power',
          siteId: 'site-gazipur-power',
          parentId: 'ent-ulterior-enterprise',
          nodeType: 'SITE',
          displayName: 'Gazipur 33/11 kV Main Receiving Substation',
          children: [
            {
              id: 'area-gazipur-11kv-swgr',
              uid: 'uid-area-gazipur-11kv-swgr',
              siteId: 'site-gazipur-power',
              parentId: 'site-gazipur-power',
              nodeType: 'AREA',
              displayName: '11 kV Switchgear Bay',
              children: [
                {
                  id: incomers[1].id,
                  uid: incomers[1].uid,
                  siteId: incomers[1].siteId,
                  parentId: incomers[1].parentId,
                  nodeType: 'DEVICE',
                  displayName: 'Main Incomer Meter 01',
                  model: 'Schneider PM5560',
                  protocol: 'Modbus TCP',
                  tagsCount: 45,
                },
                {
                  id: 'dev-gazipur-fdr-01',
                  uid: 'uid-site-gazipur-power-fdr-01',
                  siteId: 'site-gazipur-power',
                  parentId: 'area-gazipur-11kv-swgr',
                  nodeType: 'DEVICE',
                  displayName: '11 kV Feeder Relay FDR-01',
                  model: 'Schneider Easergy P5',
                  protocol: 'IEC 61850',
                  tagsCount: 40,
                },
              ],
            },
          ],
        },
        {
          id: 'site-gulshan-hvac',
          uid: 'uid-site-gulshan-hvac',
          siteId: 'site-gulshan-hvac',
          parentId: 'ent-ulterior-enterprise',
          nodeType: 'SITE',
          displayName: 'Gulshan HQ Central Chiller & HVAC Plant',
          children: [
            {
              id: 'area-gulshan-chiller-mcc',
              uid: 'uid-area-gulshan-chiller-mcc',
              siteId: 'site-gulshan-hvac',
              parentId: 'site-gulshan-hvac',
              nodeType: 'AREA',
              displayName: 'Chiller MCC & AHU Plant',
              children: [
                {
                  id: incomers[2].id,
                  uid: incomers[2].uid,
                  siteId: incomers[2].siteId,
                  parentId: incomers[2].parentId,
                  nodeType: 'DEVICE',
                  displayName: 'Main Incomer Meter 01',
                  model: 'Schneider PM5560',
                  protocol: 'Modbus TCP',
                  tagsCount: 45,
                },
                {
                  id: 'dev-gulshan-chiller-01',
                  uid: 'uid-site-gulshan-hvac-chiller-01',
                  siteId: 'site-gulshan-hvac',
                  parentId: 'area-gulshan-chiller-mcc',
                  nodeType: 'DEVICE',
                  displayName: 'Centrifugal Chiller CH-01',
                  model: 'York YK BACnet Controller',
                  protocol: 'BACnet/IP',
                  tagsCount: 35,
                },
              ],
            },
          ],
        },
      ],
    },
  ];

  const commDraft = {
    protocols: ['Modbus TCP', 'IEC 61850', 'BACnet/IP'],
    pollIntervalMs: 1000,
    failoverMode: 'Multi-Site Edge Gateway Store-and-Forward',
    templateReuse: {
      profileId: 'prof-schneider-pm5560-std',
      deviceModel: 'Schneider PM5560',
      registerMapCount: 45,
      reusedAcrossDevices: 3,
      note: 'Single PM5560 register template instantiated across all 3 sites without ID/UID collision.',
    },
    perDeviceOverrides: incomers.map((inc, idx) => ({
      deviceUid: inc.uid,
      deviceId: inc.id,
      siteId: inc.siteId,
      displayName: 'Main Incomer Meter 01',
      model: 'Schneider PM5560',
      hostOrAddress: inc.host,
      portOrBaud: 502,
      unitId: inc.unitId,
      pollIntervalMs: 1000 + idx * 500,
      scalingOverride: { ctRatio: idx === 1 ? '1200/5' : '600/5' },
    })),
  };

  const tagDictionaryPreview = [
    {
      tagId: 'tag-ms-dhaka-pv-kw',
      uid: 'uid-tag-ms-dhaka-pv-kw',
      siteId: 'site-dhaka-solar',
      deviceUid: 'uid-site-dhaka-solar-inv-01',
      tagName: 'DHAKA_PV_AC_POWER_KW',
      address: '40084',
      dataType: 'FLOAT32',
      rawUnit: 'W',
      unit: 'kW',
      scaleFactor: 0.001,
      dataClass: solarExp.expected.dataClass,
      replayBinding: 'real-data/slices/solar-generation.json',
    },
    {
      tagId: 'tag-ms-dhaka-incomer-kw',
      uid: 'uid-tag-ms-dhaka-incomer-kw',
      siteId: 'site-dhaka-solar',
      deviceUid: incomers[0].uid,
      tagName: 'DHAKA_INCOMER_KW',
      address: '3060',
      dataType: 'FLOAT32',
      rawUnit: 'kW',
      unit: 'kW',
      scaleFactor: 1,
      dataClass: 'SIMULATED',
      replayBinding: null,
    },
    {
      tagId: 'tag-ms-gazipur-fdr-kw',
      uid: 'uid-tag-ms-gazipur-fdr-kw',
      siteId: 'site-gazipur-power',
      deviceUid: incomers[1].uid,
      tagName: 'GAZIPUR_FDR01_ACTIVE_KW',
      address: '3060',
      dataType: 'FLOAT32',
      rawUnit: 'kW',
      unit: 'kW',
      scaleFactor: 1,
      dataClass: powerExp.expected.dataClass,
      replayBinding: 'real-data/slices/power-distribution.json',
    },
    {
      tagId: 'tag-ms-gulshan-chiller-kw',
      uid: 'uid-tag-ms-gulshan-chiller-kw',
      siteId: 'site-gulshan-hvac',
      deviceUid: 'uid-site-gulshan-hvac-chiller-01',
      tagName: 'GULSHAN_CHILLER_KW',
      address: 'AI:201',
      dataType: 'FLOAT32',
      rawUnit: 'kW',
      unit: 'kW',
      scaleFactor: 1,
      dataClass: hvacExp.expected.dataClass,
      replayBinding: 'real-data/slices/hvac-plant.json',
    },
    {
      tagId: 'tag-ms-gulshan-incomer-kw',
      uid: 'uid-tag-ms-gulshan-incomer-kw',
      siteId: 'site-gulshan-hvac',
      deviceUid: incomers[2].uid,
      tagName: 'GULSHAN_INCOMER_KW',
      address: '3060',
      dataType: 'FLOAT32',
      rawUnit: 'kW',
      unit: 'kW',
      scaleFactor: 1,
      dataClass: 'SIMULATED',
      replayBinding: null,
    },
  ];

  return {
    slug: '20-mixed-multisite',
    order: 20,
    title: 'Multi-Site Enterprise SCADA (Solar + 11 kV Power + Commercial HVAC)',
    sectorCategory: 'Multi-Site',
    templateId: 'ind-solar',
    variantId: 'mixed-solar-power-hvac',
    isMultiSite: true,
    clientPrompt:
      'Create a multi-site enterprise 2D+3D SCADA for Bengal Industrial & Commercial Group spanning 3 sub-sites: Dhaka Rooftop Solar (PVDAQ replay), Gazipur 33/11 kV Power Substation, and Gulshan HQ Central HVAC Plant. Reuse Schneider PM5560 as "Main Incomer Meter 01" across all 3 sites with strictly unique id, uid, and siteId.',
    projectName: 'Bengal Group 3-Site Unified Energy & Utility SCADA',
    clientName: 'Bengal Industrial & Commercial Group',
    location: 'Dhaka / Gazipur / Gulshan, Bangladesh',
    deploymentMode: '2d-3d',
    deploymentModesSupported: ['2d-3d', '2d-only'],
    replaySliceId: 'solar-generation',
    replaySliceIds: ['solar-generation', 'power-distribution', 'hvac-plant'],
    dataClass: solarExp.expected.dataClass,
    sizing: {
      sites: 3,
      gateways: 6,
      plcOrRtu: 5,
      meters: 24,
      inverters: 10,
      equipment: 20,
      sensors: 30,
      targetTags: 1200,
    },
    sites,
    assetTree,
    commDraft,
    tagDictionaryPreview,
    scene2d3dSpec: {
      mode2d: {
        canvasType: 'Multi-Site Geo/Enterprise Overview + Per-Site SLD/P&ID',
        layers: ['Enterprise Site Cards', 'Per-Site SLD/P&ID', 'Cross-Site Power Flow', 'Alarm Summary'],
        theme: { healthy: '#16A34A', flow: '#06B6D4', criticalAlarm: '#DC2626' },
      },
      mode3d: {
        renderer: 'Three.js PBR',
        scenePreset: 'multisite-solar-substation-hvac-campus',
        cameraDefault: [38, 24, 38],
        cameraTarget: [0, 2, 0],
        assetBindings: [
          { nodeId: incomers[0].id, meshName: 'Dhaka_Incomer_PM5560', bindTag: 'DHAKA_INCOMER_KW' },
          { nodeId: incomers[1].id, meshName: 'Gazipur_Incomer_PM5560', bindTag: 'GAZIPUR_FDR01_ACTIVE_KW' },
          { nodeId: incomers[2].id, meshName: 'Gulshan_Incomer_PM5560', bindTag: 'GULSHAN_INCOMER_KW' },
        ],
      },
    },
    alarmRules: [
      {
        ruleId: 'alm-ms-01',
        tagName: 'DHAKA_PV_AC_POWER_KW',
        severity: 'CRITICAL',
        condition: 'LT',
        threshold: 0,
        deadband: 0.1,
        delaySec: 2,
        colorHex: '#DC2626',
        message: 'Dhaka Solar inverter fault / reverse power',
      },
      {
        ruleId: 'alm-ms-02',
        tagName: 'GAZIPUR_FDR01_ACTIVE_KW',
        severity: 'HIGH',
        condition: 'GT',
        threshold: 4500,
        deadband: 50,
        delaySec: 5,
        colorHex: '#F59E0B',
        message: 'Gazipur 11 kV feeder high demand alert',
      },
      {
        ruleId: 'alm-ms-03',
        tagName: 'GULSHAN_CHILLER_KW',
        severity: 'CRITICAL',
        condition: 'GT',
        threshold: 300,
        deadband: 5,
        delaySec: 5,
        colorHex: '#DC2626',
        message: 'Gulshan HQ chiller kW overload',
      },
    ],
    trendSpec: {
      defaultWindow: '48h',
      samplingIntervalSec: 900,
      penGroups: [
        {
          groupName: 'Cross-Site Power Balance',
          tags: ['DHAKA_PV_AC_POWER_KW', 'GAZIPUR_FDR01_ACTIVE_KW', 'GULSHAN_CHILLER_KW'],
        },
      ],
    },
    reportSpec: {
      scheduleCron: '0 6 * * *',
      timezone: 'Asia/Dhaka',
      formats: ['PDF', 'CSV'],
      kpis: ['Site-by-Site Total kW/kWh', 'Solar Offset %', 'Multi-Site Peak Coincident Demand'],
    },
    expectedResults: {
      sliceId: 'solar-generation',
      ...solarExp.expected,
      subSites: {
        'site-dhaka-solar': { sliceId: 'solar-generation', ...solarExp.expected },
        'site-gazipur-power': { sliceId: 'power-distribution', ...powerExp.expected },
        'site-gulshan-hvac': { sliceId: 'hvac-plant', ...hvacExp.expected },
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Generate All 20 Samples, index.json, and README.md
// ---------------------------------------------------------------------------

const allSamples = [
  ...SINGLE_SITE_SPECS.map(buildSingleSiteSample),
  buildMixedMultiSiteSample(),
];

// Validate uniqueness of id and uid across every sample's assetTree
for (const sample of allSamples) {
  const seenIds = new Set();
  const seenUids = new Set();
  function walk(nodes) {
    for (const n of nodes) {
      if (seenIds.has(n.id)) throw new Error(`Duplicate assetTree id '${n.id}' in ${sample.slug}`);
      if (seenUids.has(n.uid)) throw new Error(`Duplicate assetTree uid '${n.uid}' in ${sample.slug}`);
      seenIds.add(n.id);
      seenUids.add(n.uid);
      if (n.children) walk(n.children);
    }
  }
  walk(sample.assetTree);

  const outPath = path.join(SAMPLES_DIR, `${sample.slug}.json`);
  fs.writeFileSync(outPath, JSON.stringify(sample, null, 2), 'utf8');
}

const indexDoc = {
  schemaVersion: '1.0.0',
  generatedAtUtc: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
  totalSamples: allSamples.length,
  samples: allSamples.map((s) => ({
    order: s.order,
    slug: s.slug,
    title: s.title,
    sectorCategory: s.sectorCategory,
    templateId: s.templateId,
    variantId: s.variantId,
    isMultiSite: s.isMultiSite,
    replaySliceId: s.replaySliceId,
    dataClass: s.dataClass,
    sizing: s.sizing,
    file: `samples/${s.slug}.json`,
  })),
};

fs.writeFileSync(path.join(__dirname, 'index.json'), JSON.stringify(indexDoc, null, 2), 'utf8');

const readmeLines = [
  '# NGX-3 Sector Sample Library (19 Sectors + 1 Mixed Multi-Site Project)',
  '',
  `Generated: \`${indexDoc.generatedAtUtc}\` | Total Samples: **${indexDoc.totalSamples}**`,
  '',
  '## Sample Catalog',
  '',
  '| # | Slug | Template / Variant | Multi-Site | Replay Slice | Data Class | Expected Valid/Total | Target Tags |',
  '| :---: | :--- | :--- | :---: | :--- | :--- | :---: | :---: |',
];

for (const s of allSamples) {
  const tv = s.variantId ? `${s.templateId} / ${s.variantId}` : s.templateId;
  const er = s.expectedResults;
  readmeLines.push(
    `| ${s.order} | \`${s.slug}\` | \`${tv}\` | ${s.isMultiSite ? 'YES (3 sites)' : 'NO'} | \`${s.replaySliceId}\` | **${s.dataClass}** | ${er.validCount}/${er.count} | ${s.sizing.targetTags} |`
  );
}

readmeLines.push(
  '',
  '## Special Verification Highlights',
  '- **`05-solar-generation`**: Exact sizing enforced (`meters: 50`, `inverters: 20`, `sensors: 10`, `targetTags: 1000`), backed by real DOE/OpenEDI PVDAQ `system_id=4` replay.',
  '- **`20-mixed-multisite`**: 3 sub-sites (`site-dhaka-solar`, `site-gazipur-power`, `site-gulshan-hvac`) reusing `displayName: "Main Incomer Meter 01"` and `model: "Schneider PM5560"` across all 3 sites with strictly unique `id`, `uid`, and `siteId`.',
  '- **Build/Refresh Command:** `node "E:\\SCADA Platform\\NGX-3\\sample-library\\build-samples.mjs"`',
  ''
);

fs.writeFileSync(path.join(__dirname, 'README.md'), readmeLines.join('\n'), 'utf8');

console.log(`=== NGX-3 Sample Library Built: ${allSamples.length} samples ===`);
for (const s of allSamples) {
  console.log(`  [${String(s.order).padStart(2, '0')}] ${s.slug} -> ${s.replaySliceId} (${s.dataClass}, tags=${s.sizing.targetTags})`);
}
