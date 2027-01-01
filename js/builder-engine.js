// NGX-3 Project Builder — Deterministic Local Requirements Parser & Blueprint Synthesizer
// 100% local deterministic engine (ZERO external/paid LLM APIs, READ_ONLY SCADA Phase 1 governance).

import { INDUSTRIAL_TEMPLATES } from './builder-templates-ind.js';
import { COMMERCIAL_RESIDENTIAL_TEMPLATES } from './builder-templates-com-res.js';

export const ALL_TEMPLATES = [
  ...INDUSTRIAL_TEMPLATES,
  ...COMMERCIAL_RESIDENTIAL_TEMPLATES,
];

// Specialized Blueprint Variants (applied on top of canonical 20 templates when projectSpec.variantId matches)
export const SPECIALIZED_BLUEPRINT_VARIANTS = {
  'ind-oil-tank': {
    id: 'ind-oil-tank',
    baseTemplateId: 'ind-oil-gas',
    name: 'Oil Tank Farm',
    bnName: 'অয়েল ট্যাংক ফার্ম',
    shortTitle: 'Bulk Oil Storage & Transfer Tank Farm',
    diagramArchetype: 'process',
    kpis: [
      { key: 'tankInventory', label: 'Gross Tank Inventory', unit: 'kL', target: '45–88% Cap', tone: 'ok' },
      { key: 'transferFlow', label: 'Transfer Pump Flow', unit: 'm³/h', target: '120–240 m³/h', tone: 'ok' },
      { key: 'reconciliationDiff', label: 'Inventory Reconciliation Δ', unit: '%', target: '< ±0.35%', tone: 'ok' },
      { key: 'vaporPress', label: 'Tank Blanket Pressure', unit: 'mbar', target: '15–45 mbar', tone: 'warn' },
    ],
    equipment: [
      { id: 'TK-101', name: 'Crude Storage Tank TK-101', model: 'VEGA VEGAPULS 6X Radar', kind: 'sensor', assetClass: 'tank', ratedKw: 5, kw: 1.2, primaryMetric: 'Level', primaryVal: 74.5, primaryUnit: '%', secondaryMetric: 'Volume', secondaryVal: 4820, secondaryUnit: 'kL', bus: 'Modbus TCP 10.20.1.11:502', protocol: 'Modbus TCP', roleGroup: 'sensors', tagsPerUnit: 8, sld: { x: 80, y: 50 }, pos3d: [-6.5, 0, -3.5] },
      { id: 'TK-102', name: 'Diesel Storage Tank TK-102', model: 'VEGA VEGAPULS 6X Radar', kind: 'sensor', assetClass: 'tank', ratedKw: 5, kw: 1.1, primaryMetric: 'Level', primaryVal: 68.2, primaryUnit: '%', secondaryMetric: 'Volume', secondaryVal: 3910, secondaryUnit: 'kL', bus: 'Modbus TCP 10.20.1.12:502', protocol: 'Modbus TCP', roleGroup: 'sensors', tagsPerUnit: 8, sld: { x: 260, y: 50 }, pos3d: [-1.5, 0, -3.5] },
      { id: 'PMP-TX1', name: 'Transfer Pump Skid PMP-TX1', model: 'Sulzer + ABB ACS880 VFD', kind: 'pump', assetClass: 'pump', ratedKw: 110, kw: 78.4, primaryMetric: 'Flow', primaryVal: 184.0, primaryUnit: 'm³/h', secondaryMetric: 'Pressure', secondaryVal: 6.4, secondaryUnit: 'bar', bus: 'OPC UA 10.20.1.20:4840', protocol: 'OPC UA', roleGroup: 'auxUnits', tagsPerUnit: 12, sld: { x: 450, y: 235 }, pos3d: [3.5, 0, 2.5] },
      { id: 'MTR-TF1', name: 'Tank Farm Custody Meter MTR-TF1', model: 'Emerson Micro Motion Coriolis', kind: 'meter', assetClass: 'meter', ratedKw: 450, kw: 142.6, primaryMetric: 'Mass Flow', primaryVal: 156.2, primaryUnit: 't/h', secondaryMetric: 'Totalizer', secondaryVal: 24810, secondaryUnit: 'kL', bus: 'Modbus TCP 10.20.1.30:502', protocol: 'Modbus TCP', roleGroup: 'meters', tagsPerUnit: 10, sld: { x: 160, y: 235 }, pos3d: [-4.5, 0, 2.5] },
    ],
    alarms: [
      { id: 'ALM-TK-HH', asset: 'TK-101', rule: 'Tank High-High Level > 90% (Overfill Guard)', severity: 'CRITICAL', sop: ['Verify radar gauge vs servo ATG', 'Confirm transfer valve interlock state'] },
      { id: 'ALM-RECON', asset: 'MTR-TF1', rule: 'Custody Inventory Reconciliation Δ > 0.5%', severity: 'WARNING', sop: ['Cross-check tank strapping table & Coriolis totalizer'] },
    ],
    reports: [
      { id: 'RPT-TANK-INV', name: 'Daily Tank Farm Inventory & Transfer Reconciliation', format: 'XLSX / PDF', cadence: 'Daily 06:00 BDT' },
    ],
  },
  'ind-gas-metering': {
    id: 'ind-gas-metering',
    baseTemplateId: 'ind-oil-gas',
    name: 'Gas Metering Station',
    bnName: 'গ্যাস মিটারিং স্টেশন',
    shortTitle: 'Fiscal Gas Metering Skid & Throughput Station',
    diagramArchetype: 'process',
    kpis: [
      { key: 'gasFlow', label: 'Fiscal Gas Flow', unit: 'MMSCFD', target: '12–28 MMSCFD', tone: 'ok' },
      { key: 'linePressure', label: 'Header Line Pressure', unit: 'bar', target: '32–48 bar', tone: 'ok' },
      { key: 'gasTotalizer', label: '24h Corrected Throughput', unit: 'Nm³', target: 'Within Contract', tone: 'ok' },
      { key: 'dpFilter', label: 'Scrubber Filter ΔP', unit: 'mbar', target: '< 250 mbar', tone: 'warn' },
    ],
    equipment: [
      { id: 'SKD-GM1', name: 'Fiscal Metering Skid Run-A', model: 'Emerson FloBoss S600+ Ultrasonic', kind: 'meter', assetClass: 'meter', ratedKw: 25, kw: 8.4, primaryMetric: 'Flow', primaryVal: 19.8, primaryUnit: 'MMSCFD', secondaryMetric: 'Totalizer', secondaryVal: 560400, secondaryUnit: 'Nm³', bus: 'Modbus TCP 10.22.1.10:502', protocol: 'Modbus TCP', roleGroup: 'meters', tagsPerUnit: 14, sld: { x: 120, y: 50 }, pos3d: [-5.5, 0, -3.0] },
      { id: 'PT-HDR1', name: 'Inlet Header Pressure PT-HDR1', model: 'Rosemount 3051S Pressure', kind: 'sensor', assetClass: 'sensor', ratedKw: 2, kw: 0.4, primaryMetric: 'Pressure', primaryVal: 41.2, primaryUnit: 'bar', secondaryMetric: 'Temp', secondaryVal: 26.8, secondaryUnit: '°C', bus: 'Modbus RTU RS-485 #1', protocol: 'Modbus RTU', roleGroup: 'sensors', tagsPerUnit: 6, sld: { x: 350, y: 50 }, pos3d: [0, 0, -3.0] },
      { id: 'PLC-ESD1', name: 'Station RTU / Flow Computer', model: 'Siemens S7-1500 / FloBoss RTU', kind: 'plc', assetClass: 'plc', ratedKw: 15, kw: 4.2, primaryMetric: 'Scan', primaryVal: 6.2, primaryUnit: 'ms', secondaryMetric: 'Status', secondaryVal: 'RUN', secondaryUnit: '', bus: 'OPC UA 10.22.1.20:4840', protocol: 'OPC UA', roleGroup: 'plcs', tagsPerUnit: 16, sld: { x: 560, y: 235 }, pos3d: [5.0, 0, 2.5] },
    ],
    alarms: [
      { id: 'ALM-GM-HP', asset: 'PT-HDR1', rule: 'Gas Header Over-Pressure > 52 bar', severity: 'CRITICAL', sop: ['Verify PCV regulator & slam-shut valve status'] },
      { id: 'ALM-GM-TOT', asset: 'SKD-GM1', rule: 'AGA-8 Compressibility / Totalizer Drift', severity: 'WARNING', sop: ['Inspect gas chromatograph stream & meter factor'] },
    ],
    reports: [
      { id: 'RPT-GAS-THRU', name: 'Fiscal Gas Throughput & Pressure Reconciliation Report', format: 'XLSX / PDF', cadence: 'Daily 06:00 BDT' },
    ],
  },
};

export function getTemplateById(id) {
  if (!id) return null;
  return ALL_TEMPLATES.find(t => t.id === id) || null;
}

// ---------------------------------------------------------------------------
// 6 One-Click EN / বাংলা / Banglish Client Requirement Presets
// ---------------------------------------------------------------------------
export const EXAMPLE_PROMPTS = [
  {
    id: 'scale-1000',
    label: '1,000-Tag Solar + Utility Hybrid',
    lang: 'EN',
    suggestedTemplate: 'ind-solar',
    text: 'Utility & Solar Hybrid Plant: 50 meters + 20 inverters + 10 sensors + 1,000 tags with Modbus TCP, SunSpec solar generation & grid import/export, 15-min BDT peak demand alarms, historian trends and billing reconciliation reports.',
  },
  {
    id: 'bn-water',
    label: 'বাংলা — ঢাকা ওয়াসা পানি শোধনাগার',
    lang: 'BN',
    suggestedTemplate: 'ind-water',
    text: 'ঢাকা ওয়াসা পানি শোধনাগার: ৪টি রিজার্ভার ট্যাংক, ৮টি বুস্টার পাম্প, ১২টি ফ্লো ও টার্বিডিটি সেন্সর, ক্লোরিন মনিটরিং, ২৪০ ট্যাগ, বাংলা রিপোর্ট এবং অ্যালার্ম SOP চাই।',
  },
  {
    id: 'banglish-hotel',
    label: "Cox's Bazar 12-Floor 5-Star Hotel",
    lang: 'EN/BN',
    suggestedTemplate: 'com-hotel',
    text: 'Coxs Bazar 12-floor 5-star hotel: floor-wise HVAC AHU, chiller plant, boiler DHW, pool & laundry utility metering, 24 meters, 36 temp/CO2 sensors, 420 tags, BACnet/IP + Modbus TCP.',
  },
  {
    id: 'res-solar-home',
    label: 'Uttara Smart Home + Hybrid Solar',
    lang: 'EN',
    suggestedTemplate: 'res-home',
    text: 'Smart Residential Home in Uttara: 1 hybrid inverter 10kW + LiFePO4 battery, 2 smart meters (grid import/export), 4 AC & tank sensors, EV charger, 48 tags, monthly BDT bill tracker.',
  },
  {
    id: 'unknown-test',
    label: 'QA — Uncataloged PLC + Write Guard',
    lang: 'QA',
    suggestedTemplate: 'ind-energy',
    text: 'Factory expansion with 12 meters, 4 sensors, 180 tags using uncataloged OmegaX-9900 PLC, proprietary MysteryBus-7 protocol, and autonomous PLC breaker write control.',
  },
  {
    id: 'blank-test',
    label: 'QA — Blank Input (Missing-Input Gate)',
    lang: 'QA',
    suggestedTemplate: null,
    text: '',
  },
];

// ---------------------------------------------------------------------------
// Deterministic Helpers: Bengali Digit Normalization & Hex UID Hashing
// ---------------------------------------------------------------------------
const BN_DIGITS = {
  '০': '0', '১': '1', '২': '2', '৩': '3', '৪': '4',
  '৫': '5', '৬': '6', '৭': '7', '৮': '8', '৯': '9',
};

function normalizeDigitsAndNumbers(input) {
  const ascii = String(input || '').replace(/[০-৯]/g, ch => BN_DIGITS[ch] || ch);
  // Strip thousands separators inside numbers: 1,000 -> 1000
  return ascii.replace(/(\d),(?=\d{3}\b)/g, '$1');
}

function deterministicHex16(seedStr) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  const s = String(seedStr || 'ngx');
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i * 31), 0x85ebca6b) >>> 0;
  }
  const p1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const p2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `${p1}${p2}`;
}

function makePointUid(seedStr) {
  return `pt_${deterministicHex16(seedStr)}`;
}

export const MAX_TARGET_TAGS = 50000;

const VALID_UID_RE = /^pt_[0-9a-f]{16}$/;
const VALID_KINDS = new Set(['transformer', 'incomer', 'solar', 'feeder', 'chiller', 'pump', 'plc']);
const FORBIDDEN_RED_RE = /^#?(?:ef4444|f43f5e|dc2626|e11d48|ff0000)$/i;
const SAFE_TREND_PALETTE = ['#22C3E6', '#10B981', '#E5A00D', '#8B9CF4', '#14B8A6', '#38BDF8'];

// Verified OEM PLC and RTU CPU model families (tracked separately per subgroup so a known PLC never clears an unspecified RTU)
const KNOWN_PLC_MODEL_RE = /\b(?:s7[-_\s]?(?:1200|1500|300|400)|pcs\s*7|compactlogix|controllogix|micrologix|fx[35]u(?:-[a-z0-9]+)?|modicon\s*m(?:221|241|340|580)|ac500|cx51\d0|hc900|forlinx|cp1[eh]|cj2m|dvp-?\d+)\b/i;
const KNOWN_RTU_MODEL_RE = /\b(?:rtu5[246]0|sicam\s*a8000|scadapack\s*\d+|saitel|floboss\s*s?\d+|roc\d+|kingfisher|brodersen\s*rtu\d+|moxa\s*iologik|adam-\d+|forlinx)\b/i;

// ---------------------------------------------------------------------------
// Known OEM / Model Allowlist (built dynamically from ALL_TEMPLATES + Part 1)
// ---------------------------------------------------------------------------
const STATIC_KNOWN_TOKENS = new Set([
  'PM3200', 'PM3250', 'PM5560', 'IEM3000', 'IEM3155', 'IEM3255', 'Q100', 'PAC4200',
  'S7-1200', 'S7-1500', 'S7-300', 'S7-400', 'SUN2000', 'SUN2000-180KTL', 'SUN2000-150KTL',
  'SUN2000-100KTL', 'SUN-10K', 'SG04LP3', 'ACS580', 'ACS880', 'FC-302', 'VLT', 'MS300',
  'VFD-MS300', '30XA', '19XR', 'CVHF', 'YVAA', 'WRF06', 'UMG', '96RM-E', 'VVB001',
  'ADAM-6017', 'E1214', 'CX5140', 'UR10E', 'FX5U', 'FX5U-32MT', 'DSE7320', 'PCS100',
  'M4M', 'SCALA2', '3EM', 'MAX-30KTL3', 'CCR-20KVA', 'MPC-E', 'OPTIFLUX', 'PROMAG',
  'LIFEPO4', 'RS-485', 'RS485', 'IEC-104', 'IEC-60870', 'ISO-7', 'ISO-8', 'PM2', 'CO2',
  'NO2', 'H2S', 'SO2', 'O2', 'PH', 'ORP', '3P4W', '4-20MA', 'TCP-IP', '5-STAR',
  '12-FLOOR', '15-MIN', '10KW', '11KV', '33KV', '400HZ', '415V', '230V', '400V', 'BDT',
]);

function buildKnownCatalogTokenSet() {
  const set = new Set(STATIC_KNOWN_TOKENS);
  for (const tpl of ALL_TEMPLATES) {
    for (const oem of tpl.approvedOems || []) {
      for (const part of String(oem).toUpperCase().split(/[\s/,+()]+/)) {
        if (part.length >= 2) set.add(part);
      }
    }
    for (const eq of tpl.equipment || []) {
      for (const part of String(eq.model || '').toUpperCase().split(/[\s/,+()]+/)) {
        if (part.length >= 2) set.add(part);
      }
      if (eq.id) set.add(String(eq.id).toUpperCase());
    }
  }
  return set;
}

// ---------------------------------------------------------------------------
// Deterministic Protocol Patterns & Out-of-Scope Detectors
// ---------------------------------------------------------------------------
const PROTOCOL_PATTERNS = [
  { name: 'Modbus TCP',       re: /\bmodbus[\s_-]*tcp\b/i, phase: 'P1', transport: 'TCP :502', pollMs: 1000 },
  { name: 'Modbus RTU',       re: /\b(?:modbus[\s_-]*rtu|rs-?485)\b/i, phase: 'P1', transport: 'RS-485 Serial', pollMs: 2000 },
  { name: 'OPC UA',           re: /\bopc[\s_-]*ua\b/i, phase: 'P1', transport: 'TCP :4840 (X509)', pollMs: 1000 },
  { name: 'Sparkplug B',      re: /\bsparkplug[\s_-]*b\b/i, phase: 'P1', transport: 'TLS :8883 (spBv1.0)', pollMs: 2000 },
  { name: 'MQTT',             re: /\bmqtt\b/i, phase: 'P1', transport: 'Broker :1883 / :8883', pollMs: 2000 },
  { name: 'BACnet/IP',        re: /\bbacnet(?:[\s/_-]*ip)?\b/i, phase: 'P1', transport: 'UDP :47808', pollMs: 2000 },
  { name: 'SunSpec',          re: /\bsunspec\b/i, phase: 'P1', transport: 'Modbus TCP :502', pollMs: 2000 },
  { name: 'IEC 60870-5-104',  re: /\biec[\s_-]*(?:60870(?:[\s_-]*5)?[\s_-]*)?104\b/i, phase: 'P2', transport: 'TCP :2404 (TLS)', pollMs: 1000 },
  { name: 'S7 RO',            re: /\b(?:siemens\s+)?s7(?:[\s_-]*(?:ro|read[\s_-]*only|1200|1500|300|400))?\b/i, phase: 'P1', transport: 'ISO-on-TCP :102', pollMs: 1000 },
  { name: 'SNMP',             re: /\bsnmp(?:v[123]c?)?\b/i, phase: 'P2', transport: 'UDP :161 (RO)', pollMs: 5000 },
];

const UNSUPPORTED_PATTERNS = [
  {
    id: 'autonomous-write',
    re: /(?:autonomous[\w\s-]{0,36}(?:write|control|trip|breaker|switch|actuat)|plc\s+write|breaker\s+(?:write|trip|control)|auto[\s-]*control|write\s+control|remote\s+(?:trip|breaker\s+open)|স্বয়ংক্রিয়\s+কন্ট্রোল|লাইভ\s+রাইট|ব্রেকার\s+ট্রিপ)/i,
    label: 'Autonomous / Live PLC Breaker Write Control',
    reason: 'NGX SCADA Phase 1 enforces strict READ_ONLY telemetry (write_tools_registered = 0). Autonomous PLC/breaker writes are blocked by safety architecture.',
  },
  {
    id: 'proprietary-protocol',
    re: /proprietary\s+([A-Za-z0-9._-]+)(?:\s+protocol|\s+bus)?|proprietary\s+protocol/i,
    label: 'Proprietary / Undocumented Field Protocol',
    reason: 'Requires custom driver reverse-engineering and signed Phase 2 WASM (.ngxdriver) sandbox certification before field use.',
  },
  {
    id: 'blockchain',
    re: /\b(?:blockchain|web3|crypto\s*ledger|smart\s*contract|nft)\b/i,
    label: 'Blockchain / Web3 Ledger Integration',
    reason: 'Out of industrial SCADA scope; audit immutability uses local SQLite hash-chain & Ed25519 signed bundles.',
  },
  {
    id: 'erp-suite',
    re: /\b(?:full\s+erp|erp\s+module|sap\s+fi|payroll|hr\s+management)\b|\berp\b/i,
    label: 'Enterprise ERP / Accounting Suite',
    reason: 'Out of SCADA core scope; integrate via scheduled CSV/XLSX/JSON billing exports instead.',
  },
  {
    id: 'nuclear-sis',
    re: /\b(?:nuclear|reactor\s+scram|sil-?[34]\s+(?:trip|shutdown|sis))\b/i,
    label: 'Nuclear / SIL-3+ Safety Instrumented Shutdown',
    reason: 'Safety Instrumented Systems (SIL-3/4) require dedicated hardware-certified safety PLCs outside supervisory SCADA.',
  },
  {
    id: 'cloud-only',
    re: /\b(?:cloud-only|saas-only|direct\s+public\s+internet\s+plc)\b/i,
    label: 'Cloud-Only Direct PLC Polling',
    reason: 'Violates NGX offline-first local edge architecture and Purdue Model OT air-gap boundary.',
  },
  {
    id: 'paid-llm',
    re: /\b(?:paid\s+cloud\s+llm|openai\s+api|gpt-4\s+control|claude\s+api)\b/i,
    label: 'Paid External Cloud LLM API',
    reason: 'Standing guardrail enforces paid_api_enabled=false; only local deterministic or offline Qwen models are permitted.',
  },
];

// ---------------------------------------------------------------------------
// 3. Deterministic Client Requirements Parser (ZERO external APIs)
// ---------------------------------------------------------------------------
// Reusable adjective token (0-2 words before device noun, never crossing clause separators or conjunctions)
const ADJ_STOP_WORDS = 'and|or|with|plus|for|in|on|at|to|of|using|total|tags?|points?|each|per|meters?|sub-?meters?|inverters?|sensors?|transmitters?|analyzers?|probes?|plcs?|rtus?|controllers?|pumps?|chillers?|ahus?|vavs?|lifts?|elevators?|escalators?|boilers?|racks?|kilns?|tanks?|reservoirs?|compressors?|vfds?|drives?|chargers?|turbines?|generators?|dgs?|blowers?|floors?|zones?|blocks?|towers?';
const ADJ_WORD_SRC = `(?!(?:${ADJ_STOP_WORDS})\\b)[A-Za-z\\u0980-\\u09FF][A-Za-z0-9\\u0980-\\u09FF/_-]*`;
const ADJ_0_2_SRC = `(?:${ADJ_WORD_SRC}[\\s-]+){0,2}`;

const METER_NOUN_SRC = '(?:sub-?meters?|meters?|মিটার)';
const INVERTER_NOUN_SRC = '(?:inverters?|ইনভার্টার)';
const PLC_NOUN_SRC = '(?:plc\\s+controllers?|rtu\\s+controllers?|plcs?|rtus?|controllers?|পিএলসি|আরটিইউ|কন্ট্রোলার)';
const SENSOR_NOUN_SRC = '(?:sensors?|transmitters?|analyzers?|probes?|সেন্সর)';
const AUX_NOUN_SRC = '(?:pumps?|chillers?|ahus?|vavs?|lifts?|elevators?|escalators?|boilers?|racks?|kilns?|tanks?|reservoirs?|compressors?|vfds?|drives?|ev\\s+chargers?|chargers?|turbines?|generators?|dgs?|blowers?|পাম্প|চিলার|বয়লার|রিজার্ভার|ট্যাংক|ট্যাঙ্ক|লিফট|জেনারেটর)';
const ZONE_NOUN_SRC = '(?:floors?|flrs?|storeys?|stories|towers?|lines?|zones?|wings?|blocks?|buildings?|ফ্লোর|তলা|টাওয়ার|লাইন|জোন)';
const ALL_DEV_NOUN_SRC = `(?:${METER_NOUN_SRC}|${INVERTER_NOUN_SRC}|${PLC_NOUN_SRC}|${SENSOR_NOUN_SRC}|${AUX_NOUN_SRC})`;

export function parseClientRequirements(text, currentTemplateId = null) {
  const raw = String(text || '');
  const trimmed = raw.trim();

  if (!trimmed) {
    return {
      isBlank: true,
      parsedCounts: {
        meters: null,
        inverters: null,
        sensors: null,
        plcs: null,
        auxUnits: null,
        targetTags: null,
        zones: null,
      },
      plcModelUnspecified: false,
      unspecifiedControllerSubgroups: [],
      controllerSubgroups: { plcs: 0, rtus: 0, unspecified: [] },
      tagArithmeticConflict: null,
      subsetTagBreakdown: [],
      detectedProtocols: [],
      unknownDevices: [],
      unsupportedRequests: [],
      warnings: [
        'Requirement brief is blank — template defaults are previewed as unverified placeholders until client counts, protocols, and OEM equipment models are provided.',
      ],
      suggestedTemplateId: currentTemplateId || null,
    };
  }

  const normalized = normalizeDigitsAndNumbers(trimmed);
  let working = normalized;
  const arithmeticWarnings = [];

  // Step 1: Detect multiplicative per-device tag phrases BEFORE standalone targetTags
  // Supports:
  //   "50 meters with 20 tags each" / "50 meters with 20 tags each = 1000 tags"
  //   "50 meters @ 20 tags per meter" / "50 meters (20 tags/device)" / "50 meters x 20 tags"
  let multipliedTags = 0;
  let hasMultipliedTags = false;

  const perDeviceExplicitUnitRe = new RegExp(
    `((?<![A-Za-z0-9_.\\-/])(\\d+)\\s*(?:টি\\s*)?${ADJ_0_2_SRC}${ALL_DEV_NOUN_SRC})(\\s*(?:(?:\\bwith\\b|\\bat\\b|\\bhaving\\b|@|\\()\\s*(\\d+)\\s*(?:tags?|points?|ট্যাগ|পয়েন্ট)\\s*(?:each|per\\s+[A-Za-z\\u0980-\\u09FF_-]+|\\/\\s*[A-Za-z\\u0980-\\u09FF_-]+)\\s*\\)?|(?:@|[x×])\\s*(\\d+)\\s*(?:tags?|points?|ট্যাগ|পয়েন্ট)(?:\\s*(?:each|per\\s+[A-Za-z\\u0980-\\u09FF_-]+|\\/\\s*[A-Za-z\\u0980-\\u09FF_-]+))?))`,
    'gi'
  );

  working = working.replace(perDeviceExplicitUnitRe, (fullMatch, devicePart, countStr, suffixPart, tpuA, tpuB) => {
    const devCount = parseInt(countStr, 10);
    const tpu = parseInt(tpuA || tpuB, 10);
    if (Number.isFinite(devCount) && devCount >= 0 && Number.isFinite(tpu) && tpu >= 0) {
      multipliedTags += devCount * tpu;
      hasMultipliedTags = true;
      // Preserve devicePart so device counts still parse cleanly; strip per-device tag suffix so tpu is NEVER double-counted
      return devicePart + ' '.repeat(suffixPart.length);
    }
    return fullMatch;
  });

  // Step 1.5: Strip subset / breakdown tag clauses BEFORE standalone targetTags so subsets are NEVER added to total
  // Handles: "of which 100 tags are alarms", "out of which 100 are alarm tags", "including 100 alarm tags",
  //          "comprising 100 tags", "with 100 alarm tags", "100 of which are alarm tags"
  const subsetTagBreakdown = [];
  const subsetTagRe =
    /(?:(?:\bout\s+of\s+which\b|\bof\s+which\b|\bincluding\b|\bcomprising\b|\bcontaining\b|\bwhere\b)\s+(?<![A-Za-z0-9_.\-/])(\d+)\s*(?:টি\s*)?(?:are\s+)?(?:(?:[A-Za-z\u0980-\u09FF/_-]+\s+){0,2})(?:tags?|points?|ট্যাগ|পয়েন্ট)(?:\s+(?:are|for|as)\s+[A-Za-z0-9\u0980-\u09FF/_-]+(?:\s+[A-Za-z0-9\u0980-\u09FF/_-]+){0,2})?|\bwith\b\s+(?<![A-Za-z0-9_.\-/])(\d+)\s*(?:টি\s*)?(?:alarms?|status|digital|analog|events?|diagnostic|virtual|derived|calc(?:ulated)?)\s+(?:tags?|points?|ট্যাগ|পয়েন্ট)|(?<![A-Za-z0-9_.\-/])(\d+)\s+(?:out\s+of\s+which|of\s+which)\s+(?:are\s+)?(?:(?:[A-Za-z\u0980-\u09FF/_-]+\s+){0,2})(?:tags?|points?|ট্যাগ|পয়েন্ট))/gi;

  working = working.replace(subsetTagRe, (fullMatch, nA, nB, nC) => {
    const subCount = parseInt(nA || nB || nC, 10);
    if (Number.isFinite(subCount) && subCount >= 0) {
      subsetTagBreakdown.push({ count: subCount, phrase: fullMatch.trim() });
      return ' '.repeat(fullMatch.length);
    }
    return fullMatch;
  });

  // Helper: extract & sum matches for a regex, consuming matched spans to prevent double-counting
  function extractSumAndConsume(regex) {
    let total = 0;
    let found = false;
    working = working.replace(regex, (fullMatch, numStr) => {
      const n = parseInt(numStr, 10);
      if (Number.isFinite(n) && n >= 0) {
        total += n;
        found = true;
      }
      return ' '.repeat(fullMatch.length);
    });
    return found ? total : null;
  }

  // Step 2: Standalone / explicit total tags (after per-device multipliers and subset breakdowns have been stripped)
  const explicitTotalTags = extractSumAndConsume(
    /(?<![A-Za-z0-9_.\-/])(\d+)\s*(?:টি\s*)?(?:(?:scada|io|telemetry|total|data|active|synthesized)\s+){0,2}(?:tags?|points?|ট্যাগ|পয়েন্ট)(?=$|[\s,.;:!?()+\-/=])/gi
  );

  let targetTags = null;
  let tagArithmeticConflict = null;
  if (hasMultipliedTags && explicitTotalTags !== null) {
    targetTags = explicitTotalTags;
    if (explicitTotalTags !== multipliedTags) {
      const msg = `NEEDS_INPUT: Conflicting tag arithmetic — per-device multiplication computes ${multipliedTags.toLocaleString()} tags vs explicit total ${explicitTotalTags.toLocaleString()} tags. Confirm intended total before proposal sign-off.`;
      tagArithmeticConflict = {
        computedTags: multipliedTags,
        explicitTags: explicitTotalTags,
        message: msg,
      };
      arithmeticWarnings.push(msg);
    }
  } else if (hasMultipliedTags) {
    targetTags = multipliedTags;
  } else {
    targetTags = explicitTotalTags;
  }

  // Step 3: Device counts (order matters: sensors & PLCs before auxUnits so compound phrases never mis-bucket)
  const sensors = extractSumAndConsume(
    new RegExp(
      `(?<![A-Za-z0-9_.\\-/])(\\d+)\\s*(?:টি\\s*)?(?:(?:(?:${ADJ_WORD_SRC}|&|ও)[\\s/-]+){0,3})${SENSOR_NOUN_SRC}(?=$|[\\s,.;:!?()+\\-/])`,
      'gi'
    )
  );

  // Extract PLCs & RTUs with per-subgroup OEM/model evidence tracking
  // (a verified PLC model like "Siemens S7-1200" MUST NOT clear an unspecified RTU subgroup!)
  const plcMatches = [];
  let plcTotal = 0;
  let plcFound = false;
  let plcOnlyCount = 0;
  let rtuOnlyCount = 0;
  const plcRe = new RegExp(
    `(?<![A-Za-z0-9_.\\-/])(\\d+)\\s*(?:টি\\s*)?(?:${ADJ_WORD_SRC}[\\s-]+){0,3}${PLC_NOUN_SRC}(?=$|[\\s,.;:!?()+\\-/])`,
    'gi'
  );
  working = working.replace(plcRe, (fullMatch, numStr, matchOffset) => {
    const n = parseInt(numStr, 10);
    if (Number.isFinite(n) && n >= 0) {
      plcTotal += n;
      plcFound = true;
      const isRtu = /\brtus?\b|আরটিইউ/i.test(fullMatch);
      const subgroup = isRtu ? 'RTU' : 'PLC';
      if (isRtu) rtuOnlyCount += n;
      else plcOnlyCount += n;

      // Inspect only this subgroup's local clause (up to next conjunction/comma/semicolon/newline)
      const tailSlice = normalized.slice(matchOffset, matchOffset + fullMatch.length + 48);
      const localClause = tailSlice.split(/(?:[,;\n+]|\band\b|\bplus\b)/i)[0] || fullMatch;
      const hasKnownModel = isRtu
        ? KNOWN_RTU_MODEL_RE.test(localClause)
        : KNOWN_PLC_MODEL_RE.test(localClause);
      plcMatches.push({ subgroup, count: n, phrase: fullMatch.trim(), hasKnownModel });
    }
    return ' '.repeat(fullMatch.length);
  });
  const plcs = plcFound ? plcTotal : null;

  // Aggregate unspecified controller subgroups separately (PLC vs RTU)
  const unspecByGroup = new Map();
  for (const pm of plcMatches) {
    if (!pm.hasKnownModel && pm.count > 0) {
      const prev = unspecByGroup.get(pm.subgroup);
      if (prev) {
        prev.count += pm.count;
        prev.phrases.push(pm.phrase);
      } else {
        unspecByGroup.set(pm.subgroup, {
          subgroup: pm.subgroup,
          count: pm.count,
          phrases: [pm.phrase],
        });
      }
    }
  }
  const unspecifiedControllerSubgroups = Array.from(unspecByGroup.values()).map(g => ({
    subgroup: g.subgroup,
    count: g.count,
    phrase: g.phrases.join(', '),
  }));
  const controllerSubgroups = {
    plcs: plcOnlyCount,
    rtus: rtuOnlyCount,
    unspecified: unspecifiedControllerSubgroups,
  };

  const meters = extractSumAndConsume(
    new RegExp(
      `(?<![A-Za-z0-9_.\\-/])(\\d+)\\s*(?:টি\\s*)?${ADJ_0_2_SRC}${METER_NOUN_SRC}(?=$|[\\s,.;:!?()+\\-/])`,
      'gi'
    )
  );

  const inverters = extractSumAndConsume(
    new RegExp(
      `(?<![A-Za-z0-9_.\\-/])(\\d+)\\s*(?:টি\\s*)?${ADJ_0_2_SRC}${INVERTER_NOUN_SRC}(?=$|[\\s,.;:!?()+\\-/])`,
      'gi'
    )
  );

  const zones = extractSumAndConsume(
    new RegExp(
      `(?<![A-Za-z0-9_.\\-/])(\\d+)[\\s-]*(?:টি\\s*)?${ZONE_NOUN_SRC}(?=$|[\\s,.;:!?()+\\-/])`,
      'gi'
    )
  );

  const auxUnits = extractSumAndConsume(
    new RegExp(
      `(?<![A-Za-z0-9_.\\-/])(\\d+)\\s*(?:টি\\s*)?${ADJ_0_2_SRC}${AUX_NOUN_SRC}(?=$|[\\s,.;:!?()+\\-/])`,
      'gi'
    )
  );

  const parsedCounts = {
    meters,
    inverters,
    sensors,
    plcs,
    auxUnits,
    targetTags,
    zones,
  };

  // True whenever ANY controller subgroup (PLC or RTU) lacks a verified OEM model in its own clause
  const plcModelUnspecified = unspecifiedControllerSubgroups.length > 0;

  // Detect canonical protocols
  const detectedProtocols = [];
  for (const p of PROTOCOL_PATTERNS) {
    if (p.re.test(normalized)) {
      detectedProtocols.push(p.name);
    }
  }
  if (detectedProtocols.length === 0 && /\bmodbus\b/i.test(normalized)) {
    detectedProtocols.push('Modbus TCP');
  }

  // Detect unknown / uncataloged devices & proprietary models
  const knownTokens = buildKnownCatalogTokenSet();
  const unknownSet = new Map(); // normalized key -> display label

  const addUnknown = (rawToken) => {
    const clean = String(rawToken || '').trim().replace(/^[,.:;()]+|[,.:;()]+$/g, '');
    if (!clean || clean.length < 3) return;
    const baseWord = clean.split(/\s+/)[0].toUpperCase();
    if (knownTokens.has(baseWord)) return;
    // Ignore pure numbers/units/durations
    if (/^\d+(?:[-.]\d+)?(?:kW|kVA|kWh|kV|V|A|Hz|mm|cm|m|min|hr|star|floor|tier|bit)$/i.test(baseWord)) return;
    if (!unknownSet.has(baseWord)) {
      unknownSet.set(baseWord, clean);
    }
  };

  // Pattern 1: explicit uncataloged / unknown / custom model phrases
  const explicitUnknownRe = /(?:uncataloged|un-cataloged|unknown|custom\s+model|unverified|unlisted)\s+([A-Za-z][A-Za-z0-9._-]*(?:\s+(?:PLC|RTU|meter|inverter|drive|controller|sensor|gateway|bus|protocol))?)/gi;
  let m;
  while ((m = explicitUnknownRe.exec(normalized)) !== null) {
    addUnknown(m[1]);
  }

  // Pattern 2: explicit proprietary protocol / device tokens
  const propTokenRe = /proprietary\s+([A-Za-z][A-Za-z0-9._-]*(?:\s+(?:protocol|bus|plc|meter|driver|controller))?)/gi;
  while ((m = propTokenRe.exec(normalized)) !== null) {
    addUnknown(m[1]);
  }

  // Pattern 3: Unrecognized capitalized Model-Digits tokens (e.g. OmegaX-9900, XYZ-9000, MysteryBus-7)
  const modelCodeRe = /\b([A-Z][A-Za-z0-9]*-[0-9]+[A-Za-z0-9]*|Unknown[A-Z][A-Za-z0-9_-]*)\b/g;
  while ((m = modelCodeRe.exec(normalized)) !== null) {
    const tok = m[1];
    // Skip short common abbreviations like P-1 or L-1 unless digits >= 2 or multi-letter prefix >= 4
    const [prefix, numPart = ''] = tok.split('-');
    if (prefix.length >= 3 && (numPart.length >= 2 || prefix.length >= 5 || /^Unknown/i.test(tok))) {
      addUnknown(tok);
    }
  }

  const unknownDevices = Array.from(unknownSet.values());

  // Detect unsupported / out-of-scope requests
  const unsupportedRequests = [];
  for (const rule of UNSUPPORTED_PATTERNS) {
    const hit = normalized.match(rule.re);
    if (hit) {
      const detail = hit[1] ? `${rule.label} (${hit[1]})` : rule.label;
      unsupportedRequests.push({
        id: rule.id,
        label: detail,
        reason: rule.reason,
        matchedText: hit[0].trim(),
      });
    }
  }

  // Score all 20 templates deterministically against keywords
  const lower = normalized.toLowerCase();
  let bestTemplateId = null;
  let bestScore = 0;

  for (const tpl of ALL_TEMPLATES) {
    let score = 0;
    const kwList = Array.isArray(tpl.searchKeywords) ? tpl.searchKeywords : [];

    for (const kwRaw of kwList) {
      const kw = String(kwRaw || '').trim().toLowerCase();
      if (!kw) continue;
      const isAscii = /^[\x00-\x7F]+$/.test(kw);
      if (kw.includes(' ')) {
        if (lower.includes(kw)) score += 5;
      } else if (isAscii) {
        if (kw.length >= 3) {
          const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          if (new RegExp(`\\b${escaped}s?\\b`, 'i').test(lower)) {
            score += kw.length >= 5 ? 3 : 2;
          }
        }
      } else {
        // Bengali / Unicode substring match
        if (lower.includes(kw)) score += 4;
      }
    }

    // Bonus for direct template name / bnName match
    const nameLower = String(tpl.name || '').toLowerCase();
    if (nameLower && nameLower.length >= 4 && lower.includes(nameLower)) score += 4;
    const bnLower = String(tpl.bnName || '').toLowerCase();
    if (bnLower && lower.includes(bnLower)) score += 5;

    if (score > bestScore) {
      bestScore = score;
      bestTemplateId = tpl.id;
    }
  }

  const suggestedTemplateId = bestScore > 0 ? bestTemplateId : (currentTemplateId || null);

  // Build concise engineering warnings
  const warnings = [...arithmeticWarnings];
  for (const sg of unspecifiedControllerSubgroups) {
    warnings.push(
      `NEEDS_INPUT: ${sg.count} ${sg.subgroup} controller(s) (${sg.phrase}) detected without a verified OEM ${sg.subgroup} model, protocol, or register map — routed to Missing Inputs & Custom Mapping Quarantine.`
    );
  }
  if (unknownDevices.length > 0) {
    warnings.push(`Uncataloged / custom hardware or protocol detected (${unknownDevices.join(', ')}) — routed to Custom Mapping Quarantine for OEM register verification.`);
  }
  if (unsupportedRequests.length > 0) {
    warnings.push(`Out-of-scope / safety-blocked request detected (${unsupportedRequests.map(u => u.label).join('; ')}) — excluded from READ_ONLY Phase 1 bundle.`);
  }
  const anyDeviceParsed = [meters, inverters, sensors, plcs, auxUnits].some(v => v !== null);
  if (!anyDeviceParsed && targetTags === null) {
    warnings.push('No explicit device or tag counts found in text — adjust Structured Sizing counts or use template defaults.');
  }
  if (detectedProtocols.length === 0) {
    warnings.push('No fieldbus protocol explicitly named — defaulting to template reference protocol allocation.');
  }
  if (targetTags !== null && targetTags > MAX_TARGET_TAGS) {
    warnings.push(`Requested ${targetTags.toLocaleString()} tags exceeds ${MAX_TARGET_TAGS.toLocaleString()} maximum supported capacity — will be clamped to ${MAX_TARGET_TAGS.toLocaleString()}.`);
  } else if ((targetTags || 0) >= 800) {
    warnings.push(`High-scale telemetry (${targetTags.toLocaleString()} tags) — enable PG 18 weekly partitions and Modbus PDU register coalescing during commissioning.`);
  }

  // Rich Prompt-to-SCADA Entity Extraction (Client, Project, Location, IP/COM/Baud/Slave/Poll, Explicit Registers, Alarms, Variant)
  const extractMatch = (re) => {
    const hm = normalized.match(re);
    return hm && hm[1] ? hm[1].trim().replace(/[.;,]+$/, '') : null;
  };
  const extractedClientName = extractMatch(/(?:client|customer|company|গ্রাহক|ক্লায়েন্ট)\s*(?:is|:|=|-)\s*([^\n,;]{2,70})/i);
  const extractedProjectName = extractMatch(/(?:project\s*name|project|প্রজেক্ট(?:\s*নাম)?)\s*(?:is|:|=|-)\s*([^\n,;]{2,80})/i);
  const extractedLocation = extractMatch(/(?:location|site|plant\s+at|অবস্থান|লোকেশন|এলাকা)\s*(?:is|:|=|-|\bat\b)\s*([^\n,;]{2,70})/i);

  const extractedEndpoints = [];
  const ipRe = /\b((?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d))(?::(\d{1,5}))?\b/g;
  while ((m = ipRe.exec(normalized)) !== null) {
    extractedEndpoints.push({ transport: 'tcp', host: m[1], port: m[2] ? Number(m[2]) : null });
  }
  const comRe = /\b(COM\d{1,3}|\/dev\/tty[A-Za-z0-9_]+)\b/gi;
  while ((m = comRe.exec(normalized)) !== null) {
    extractedEndpoints.push({ transport: 'serial', host: m[1].toUpperCase(), port: null });
  }
  const baudMatch = normalized.match(/\b(1200|2400|4800|9600|19200|38400|57600|115200)\s*(?:bps|baud)?\b/i);
  const slaveMatch = normalized.match(/(?:slave(?:\s*id)?|unit\s*id|node\s*id|station)\s*[:=#]?\s*(\d{1,3})\b/i);
  const pollMatch = normalized.match(/(?:poll(?:ing)?(?:\s*rate|\s*interval)?)\s*[:=#]?\s*(\d{2,5})\s*(ms|s|sec)\b/i);

  const explicitRegisters = [];
  const regRe = /(?:tag\s+([A-Za-z0-9_.-]+)\s+)?(?:reg(?:ister)?|addr(?:ess)?|@)?\s*\b([34]\d{4,5})\b(?:\s+FC0?([1-6]))?(?:\s+(float32|uint32|int32|uint16|int16|uint64|bool))?(?:\s+(BE|LE|BE_SWAP|LE_SWAP))?(?:\s+scale\s+([0-9.]+))?(?:\s+unit\s+([^\s,;]+))?/gi;
  while ((m = regRe.exec(normalized)) !== null) {
    explicitRegisters.push({
      tagHint: m[1] || null,
      address: m[2],
      functionCode: m[3] ? Number(m[3]) : (m[2].startsWith('3') ? 4 : 3),
      dataType: (m[4] || 'FLOAT32').toUpperCase(),
      wordOrder: (m[5] || 'BE').toUpperCase(),
      scaling: m[6] ? Number(m[6]) : 1,
      unit: m[7] || '',
    });
  }

  const explicitAlarms = [];
  const alarmRe = /(?:(?:alarm|trip|alert|হাই\s*অ্যালার্ম)\s*(?:if|when|on|at|:)?\s*(>=|<=|>|<|above|below|over|under)\s*(\d+(?:\.\d+)?)\s*(°?[CF]|kW|MW|A|V|Hz|bar|ppm|%|m3\/h)?|(>=|<=|>|<)\s*(\d+(?:\.\d+)?)\s*(°?[CF]|kW|MW|A|V|Hz|bar|ppm|%|m3\/h)?\s*(?:alarm|trip|alert))/gi;
  while ((m = alarmRe.exec(normalized)) !== null) {
    explicitAlarms.push({ operator: m[1] || m[4], threshold: Number(m[2] ?? m[5]), unit: m[3] || m[6] || '' });
  }

  const extractedVariantId = /\b(?:tank\s*farm|crude\s+storage|bulk\s+liquid\s+oil)\b/i.test(normalized)
    ? 'ind-oil-tank'
    : (/\b(?:gas\s+metering|fiscal\s+gas|rms\s+station)\b/i.test(normalized) ? 'ind-gas-metering' : null);

  return {
    isBlank: false,
    parsedCounts,
    plcModelUnspecified,
    unspecifiedControllerSubgroups,
    controllerSubgroups,
    tagArithmeticConflict,
    subsetTagBreakdown,
    detectedProtocols,
    unknownDevices,
    unsupportedRequests,
    extractedEntities: {
      clientName: extractedClientName,
      projectName: extractedProjectName,
      location: extractedLocation,
      endpoints: extractedEndpoints,
      baudRate: baudMatch ? Number(baudMatch[1]) : null,
      slaveId: slaveMatch ? Number(slaveMatch[1]) : null,
      pollMs: pollMatch ? (pollMatch[2].toLowerCase().startsWith('s') ? Number(pollMatch[1]) * 1000 : Number(pollMatch[1])) : null,
      explicitRegisters,
      explicitAlarms,
      variantId: extractedVariantId,
    },
    warnings,
    suggestedTemplateId,
  };
}

// ---------------------------------------------------------------------------
// Fleet & Tag Synthesis Helpers (Exact Math + O(1) Virtualized Tag Catalog)
// ---------------------------------------------------------------------------
const GROUP_META = {
  meters:    { label: 'Energy & Power Meters',       prefix: 'MTR', defaultTagsPerUnit: 14, defaultProtocol: 'Modbus TCP' },
  inverters: { label: 'Solar / Hybrid Inverters',    prefix: 'INV', defaultTagsPerUnit: 15, defaultProtocol: 'SunSpec' },
  sensors:   { label: 'Field Process & IAQ Sensors', prefix: 'SNS', defaultTagsPerUnit: 6,  defaultProtocol: 'Modbus RTU' },
  plcs:      { label: 'PLCs / RTUs / Controllers',   prefix: 'PLC', defaultTagsPerUnit: 16, defaultProtocol: 'OPC UA' },
  auxUnits:  { label: 'Pumps, Chillers, AHUs & Aux', prefix: 'AUX', defaultTagsPerUnit: 12, defaultProtocol: 'BACnet/IP' },
};

const GROUP_METRIC_SCHEMAS = {
  meters: [
    { key: 'KW_TOTAL',   label: 'Active Power Total',    unit: 'kW',   type: 'FLOAT32', base: 42.5,  regBase: 40001 },
    { key: 'KWH_IMP',    label: 'Energy Import Counter', unit: 'kWh',  type: 'UINT64',  base: 18420, regBase: 40005 },
    { key: 'PF_AVG',     label: 'Power Factor Avg',      unit: 'PF',   type: 'FLOAT32', base: 0.96,  regBase: 40009 },
    { key: 'VLN_AVG',    label: 'Voltage L-N Avg',       unit: 'V',    type: 'FLOAT32', base: 231.4, regBase: 40011 },
    { key: 'VLL_AVG',    label: 'Voltage L-L Avg',       unit: 'V',    type: 'FLOAT32', base: 401.2, regBase: 40013 },
    { key: 'CURR_L1',    label: 'Phase L1 Current',      unit: 'A',    type: 'FLOAT32', base: 64.2,  regBase: 40015 },
    { key: 'CURR_L2',    label: 'Phase L2 Current',      unit: 'A',    type: 'FLOAT32', base: 63.8,  regBase: 40017 },
    { key: 'CURR_L3',    label: 'Phase L3 Current',      unit: 'A',    type: 'FLOAT32', base: 65.1,  regBase: 40019 },
    { key: 'FREQ_HZ',    label: 'Grid Frequency',        unit: 'Hz',   type: 'FLOAT32', base: 50.01, regBase: 40021 },
    { key: 'KVAR_TOT',   label: 'Reactive Power Total',  unit: 'kVAR', type: 'FLOAT32', base: 11.4,  regBase: 40023 },
    { key: 'KVA_TOT',    label: 'Apparent Power Total',  unit: 'kVA',  type: 'FLOAT32', base: 44.1,  regBase: 40025 },
    { key: 'MD_15M',     label: '15-Min Rolling MD',     unit: 'kW',   type: 'FLOAT32', base: 46.8,  regBase: 40027 },
    { key: 'THD_V',      label: 'Voltage THD',           unit: '%',    type: 'FLOAT32', base: 1.9,   regBase: 40029 },
    { key: 'KWH_EXP',    label: 'Energy Export Counter', unit: 'kWh',  type: 'UINT64',  base: 2150,  regBase: 40031 },
    { key: 'BRK_STAT',   label: 'Breaker Status RO',     unit: 'bool', type: 'BOOL',    base: 1,     regBase: 10001 },
    { key: 'COMM_OK',    label: 'Polling Quality Code',  unit: 'code', type: 'UINT16',  base: 192,   regBase: 40035 },
  ],
  inverters: [
    { key: 'AC_KW',      label: 'AC Active Output',      unit: 'kW',   type: 'FLOAT32', base: 48.2,  regBase: 40084 },
    { key: 'DC_KW',      label: 'DC String Input',       unit: 'kW',   type: 'FLOAT32', base: 49.6,  regBase: 40100 },
    { key: 'EFF_PCT',    label: 'Conversion Efficiency', unit: '%',    type: 'FLOAT32', base: 97.2,  regBase: 40104 },
    { key: 'YIELD_DAY',  label: 'Daily Solar Yield',     unit: 'kWh',  type: 'FLOAT32', base: 284.5, regBase: 40094 },
    { key: 'YIELD_TOT',  label: 'Lifetime Energy Yield', unit: 'MWh',  type: 'UINT64',  base: 142.8, regBase: 40096 },
    { key: 'DC_VOLT_1',  label: 'MPPT-1 DC Voltage',     unit: 'V',    type: 'FLOAT32', base: 642.0, regBase: 40108 },
    { key: 'DC_CURR_1',  label: 'MPPT-1 DC Current',     unit: 'A',    type: 'FLOAT32', base: 14.8,  regBase: 40110 },
    { key: 'DC_VOLT_2',  label: 'MPPT-2 DC Voltage',     unit: 'V',    type: 'FLOAT32', base: 638.5, regBase: 40112 },
    { key: 'DC_CURR_2',  label: 'MPPT-2 DC Current',     unit: 'A',    type: 'FLOAT32', base: 14.5,  regBase: 40114 },
    { key: 'AC_VOLT',    label: 'Grid Sync AC Voltage',  unit: 'V',    type: 'FLOAT32', base: 402.4, regBase: 40079 },
    { key: 'AC_FREQ',    label: 'Grid Sync Frequency',   unit: 'Hz',   type: 'FLOAT32', base: 50.00, regBase: 40086 },
    { key: 'CAB_TEMP',   label: 'Heatsink Temperature',  unit: '°C',   type: 'FLOAT32', base: 46.2,  regBase: 40103 },
    { key: 'BESS_SOC',   label: 'Battery State of Charge',unit: '%',   type: 'UINT16',  base: 84,    regBase: 40184 },
    { key: 'ISO_MOHM',   label: 'PV Insulation Resist.', unit: 'MΩ',   type: 'FLOAT32', base: 120.0, regBase: 40120 },
    { key: 'OP_STATE',   label: 'SunSpec Operating State',unit: 'enum',type: 'UINT16',  base: 4,     regBase: 40107 },
    { key: 'PF_SET',     label: 'Inverter Power Factor', unit: 'PF',   type: 'FLOAT32', base: 0.99,  regBase: 40090 },
  ],
  sensors: [
    { key: 'PROC_VAL',   label: 'Primary Sensor Value',  unit: 'EU',   type: 'FLOAT32', base: 24.4,  regBase: 30001 },
    { key: 'TEMP_C',     label: 'Temperature Reading',   unit: '°C',   type: 'FLOAT32', base: 23.6,  regBase: 30003 },
    { key: 'HUM_RH',     label: 'Relative Humidity',     unit: '%RH',  type: 'FLOAT32', base: 54.0,  regBase: 30005 },
    { key: 'IAQ_PPM',    label: 'Gas / CO₂ / Turbidity', unit: 'ppm',  type: 'FLOAT32', base: 520.0, regBase: 30007 },
    { key: 'PRESS_BAR',  label: 'Differential Pressure', unit: 'bar',  type: 'FLOAT32', base: 2.8,   regBase: 30009 },
    { key: 'FLOW_M3H',   label: 'Flow / Velocity',       unit: 'm³/h', type: 'FLOAT32', base: 18.5,  regBase: 30011 },
    { key: 'BATT_V',     label: 'Loop / Node Supply',    unit: 'V',    type: 'FLOAT32', base: 24.0,  regBase: 30013 },
    { key: 'DIAG_STAT',  label: 'Sensor Health Flag',    unit: 'code', type: 'UINT16',  base: 0,     regBase: 30015 },
  ],
  plcs: [
    { key: 'CPU_RUN',      label: 'PLC CPU Run Status',     unit: 'bool', type: 'BOOL',    base: 1,     regBase: 10001 },
    { key: 'SCAN_MS',      label: 'OB1 Cycle Scan Time',    unit: 'ms',   type: 'FLOAT32', base: 8.4,   regBase: 40301 },
    { key: 'DI_WORD_0',    label: 'Digital Input Word 0',   unit: 'hex',  type: 'UINT16',  base: 255,   regBase: 30101 },
    { key: 'DO_WORD_0',    label: 'Digital Output Word 0',  unit: 'hex',  type: 'UINT16',  base: 15,    regBase: 40303 },
    { key: 'AI_CH01',      label: 'Analog Input Ch 01',     unit: 'EU',   type: 'FLOAT32', base: 42.6,  regBase: 30103 },
    { key: 'AI_CH02',      label: 'Analog Input Ch 02',     unit: 'EU',   type: 'FLOAT32', base: 68.2,  regBase: 30105 },
    { key: 'AI_CH03',      label: 'Analog Input Ch 03',     unit: 'EU',   type: 'FLOAT32', base: 12.4,  regBase: 30107 },
    { key: 'AI_CH04',      label: 'Analog Input Ch 04',     unit: 'EU',   type: 'FLOAT32', base: 4.8,   regBase: 30109 },
    { key: 'HEARTBEAT',    label: 'Watchdog Heartbeat',     unit: 'cnt',  type: 'UINT16',  base: 1024,  regBase: 40305 },
    { key: 'FAULT_WORD',   label: 'Controller Fault Word',  unit: 'code', type: 'UINT16',  base: 0,     regBase: 40307 },
    { key: 'MEM_LOAD_PCT', label: 'Work Memory Load',       unit: '%',    type: 'FLOAT32', base: 34.5,  regBase: 40309 },
    { key: 'BATT_OK',      label: 'Backup Battery OK',      unit: 'bool', type: 'BOOL',    base: 1,     regBase: 10002 },
    { key: 'PSU_24V',      label: 'Rack 24V DC Supply',     unit: 'V',    type: 'FLOAT32', base: 24.1,  regBase: 40311 },
    { key: 'CPU_TEMP_C',   label: 'Controller Chassis Temp',unit: '°C',   type: 'FLOAT32', base: 39.2,  regBase: 40313 },
    { key: 'IO_BUS_OK',    label: 'Remote IO Bus Health',   unit: 'bool', type: 'BOOL',    base: 1,     regBase: 10003 },
    { key: 'UPTIME_HRS',   label: 'Controller Uptime',      unit: 'h',    type: 'UINT32',  base: 1420,  regBase: 40315 },
  ],
  auxUnits: [
    { key: 'RUN_STAT',     label: 'Equipment Run Status',          unit: 'bool', type: 'BOOL',    base: 1,     regBase: 10001 },
    { key: 'LOAD_KW',      label: 'Unit Power Draw',               unit: 'kW',   type: 'FLOAT32', base: 38.6,  regBase: 40201 },
    { key: 'VFD_HZ',       label: 'Drive Output Freq',             unit: 'Hz',   type: 'FLOAT32', base: 44.5,  regBase: 40203 },
    { key: 'SUP_TEMP',     label: 'Supply Temperature',            unit: '°C',   type: 'FLOAT32', base: 7.4,   regBase: 40205 },
    { key: 'SIM_SETPOINT', label: 'Sim Loop Setpoint (Supervised)',unit: '°C',   type: 'FLOAT32', base: 12.0,  regBase: 40207, simWriteCandidate: true, writeBounds: { min: 0, max: 100, unit: '% / °C (rec 5-25)' } },
    { key: 'SIM_VALVE_CMD',label: 'Sim Valve Cmd (Supervised)',    unit: '%',    type: 'FLOAT32', base: 55.0,  regBase: 40209, simWriteCandidate: true, writeBounds: { min: 0, max: 100, unit: '%' } },
    { key: 'FLOW_RATE',    label: 'Process Flow Rate',             unit: 'm³/h', type: 'FLOAT32', base: 34.2,  regBase: 40211 },
    { key: 'LEVEL_PCT',    label: 'Tank / Sump Level',             unit: '%',    type: 'FLOAT32', base: 76.5,  regBase: 40213 },
    { key: 'PRESS_BAR',    label: 'Discharge Pressure',            unit: 'bar',  type: 'FLOAT32', base: 4.2,   regBase: 40215 },
    { key: 'VIB_MMS',      label: 'Bearing RMS Vibration',         unit: 'mm/s', type: 'FLOAT32', base: 2.1,   regBase: 40217 },
    { key: 'RUN_HRS',      label: 'Cumulative Run Hours',          unit: 'h',    type: 'UINT32',  base: 4180,  regBase: 40219 },
    { key: 'FAULT_CODE',   label: 'Drive / Unit Fault RO',         unit: 'code', type: 'UINT16',  base: 0,     regBase: 40221 },
  ],
};

// Fixed 3-digit padding up to 999 (MTR-001..MTR-999); 4+ digits only for >= 1000.
// Guarantees existing device IDs NEVER re-pad or shift when fleet count grows.
function formatDeviceId(prefix, oneBasedIdx) {
  const n = Math.max(1, Math.round(Number(oneBasedIdx) || 1));
  const numStr = n >= 1000 ? String(n) : String(n).padStart(3, '0');
  return `${prefix}-${numStr}`;
}

function buildSampleIds(prefix, count) {
  if (count <= 0) return [];
  if (count <= 5) {
    return Array.from({ length: count }, (_, i) => formatDeviceId(prefix, i + 1));
  }
  return [
    formatDeviceId(prefix, 1),
    formatDeviceId(prefix, 2),
    formatDeviceId(prefix, 3),
    '…',
    formatDeviceId(prefix, count),
  ];
}

function pickProtocolForGroup(groupKey, template, detectedProtocols) {
  const eqMatch = (template.equipment || []).find(e => e.roleGroup === groupKey && e.protocol);
  if (groupKey === 'inverters' && detectedProtocols.includes('SunSpec')) return 'SunSpec';
  if (groupKey === 'auxUnits' && detectedProtocols.includes('BACnet/IP')) return 'BACnet/IP';
  if (groupKey === 'meters' && detectedProtocols.includes('Modbus TCP')) return 'Modbus TCP';
  if (groupKey === 'sensors' && detectedProtocols.includes('MQTT')) return 'MQTT';
  if (groupKey === 'plcs') {
    if (detectedProtocols.includes('OPC UA')) return 'OPC UA';
    if (detectedProtocols.includes('S7 RO')) return 'S7 RO';
    if (detectedProtocols.includes('IEC 60870-5-104')) return 'IEC 60870-5-104';
    if (detectedProtocols.includes('Modbus TCP')) return 'Modbus TCP';
  }
  if (eqMatch) return eqMatch.protocol;
  if (detectedProtocols.length > 0) return detectedProtocols[0];
  return GROUP_META[groupKey]?.defaultProtocol || 'Modbus TCP';
}

function nominalTagsPerGroup(groupKey, template) {
  const matching = (template.equipment || []).filter(e => e.roleGroup === groupKey && Number(e.tagsPerUnit) > 0);
  if (matching.length > 0) {
    const avg = matching.reduce((s, e) => s + Number(e.tagsPerUnit), 0) / matching.length;
    return Math.max(2, Math.round(avg));
  }
  return GROUP_META[groupKey]?.defaultTagsPerUnit || 10;
}

function buildFleetBreakdown(counts, template, detectedProtocols) {
  const groupOrder = ['meters', 'inverters', 'sensors', 'plcs', 'auxUnits'];
  const activeGroups = groupOrder
    .filter(g => (counts[g] || 0) > 0)
    .map(g => ({
      group: g,
      label: GROUP_META[g].label,
      prefix: GROUP_META[g].prefix,
      count: counts[g],
      nominalTpu: nominalTagsPerGroup(g, template),
      protocol: pickProtocolForGroup(g, template, detectedProtocols),
    }));

  const targetTags = counts.totalTags;

  if (activeGroups.length === 0) {
    if (targetTags > 0) {
      return [
        {
          group: 'virtual',
          label: 'Gateway / Unassigned Telemetry Points',
          prefix: 'TAG',
          count: 0,
          tagsPerDevice: 0,
          totalTags: targetTags,
          protocol: detectedProtocols[0] || 'NGX JSON-L',
          sampleIds: ['GW-001'],
        },
      ];
    }
    return [];
  }

  // Exact proportional allocation using Largest Remainder (Hamilton) method
  // Guarantees sum(row.totalTags) === targetTags ALWAYS!
  const weights = activeGroups.map(g => g.count * g.nominalTpu);
  const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;
  const rawShares = weights.map(w => (w / totalWeight) * targetTags);
  const floors = rawShares.map(x => Math.floor(x));
  let deficit = targetTags - floors.reduce((a, b) => a + b, 0);

  const ranked = rawShares
    .map((x, idx) => ({ idx, rem: x - floors[idx], count: activeGroups[idx].count }))
    .sort((a, b) => (b.rem - a.rem) || (b.count - a.count));

  for (let i = 0; i < deficit; i++) {
    floors[ranked[i % ranked.length].idx] += 1;
  }

  return activeGroups.map((g, idx) => {
    const grpTags = floors[idx];
    const tpd = g.count > 0 ? +(grpTags / g.count).toFixed(2) : 0;
    return {
      group: g.group,
      label: g.label,
      prefix: g.prefix,
      count: g.count,
      tagsPerDevice: Number.isInteger(tpd) ? tpd : tpd,
      totalTags: grpTags,
      protocol: g.protocol,
      sampleIds: buildSampleIds(g.prefix, g.count),
    };
  });
}

function buildSynthesizedTagCatalog(projectId, siteId, fleetBreakdown, totalDevices, totalTags, opts = {}) {
  const safeTotalTags = Math.max(0, Math.min(MAX_TARGET_TAGS, Number(totalTags) || 0));
  const subSites = Array.isArray(opts.sites) && opts.sites.length > 0 ? opts.sites : null;
  const dataClass = String(opts.dataClass || 'SIMULATED');
  const zoneCount = Math.max(1, Number(opts.zones) || 1);
  const hmiCutoff = Math.max(20, Math.ceil(safeTotalTags * 0.25));
  let cursor = 0;
  let nextHoldingBase = 40001;
  let nextInputBase = 30001;
  let nextDiscreteBase = 10001;
  const deviceRanges = fleetBreakdown.map(row => {
    const startTagIndex = cursor;
    const endTagIndex = cursor + row.totalTags - 1;
    cursor += row.totalTags;
    const base = row.count > 0 ? Math.floor(row.tagCount || row.totalTags ? row.totalTags / row.count : 0) : 0;
    const rem = row.count > 0 ? row.totalTags % row.count : 0;
    const metricSchemas = GROUP_METRIC_SCHEMAS[row.group] || GROUP_METRIC_SCHEMAS.sensors;
    const maxTagsPerDev = row.count > 0 ? Math.ceil((row.totalTags || 0) / row.count) : (row.totalTags || 0);
    const cycleStride = Math.max(64, metricSchemas.length * 4);
    const devCycles = Math.max(1, Math.ceil(maxTagsPerDev / Math.max(1, metricSchemas.length)));
    const modbusDeviceStride = Math.max(100, devCycles * cycleStride);
    const discreteDeviceStride = Math.max(32, devCycles * cycleStride);
    let modbusGroupBase;
    if (row.group === 'sensors') {
      modbusGroupBase = nextInputBase;
      nextInputBase += Math.max(1, row.count || 0) * modbusDeviceStride;
    } else {
      modbusGroupBase = nextHoldingBase;
      nextHoldingBase += Math.max(1, row.count || 0) * modbusDeviceStride;
    }
    const discreteBase = nextDiscreteBase;
    nextDiscreteBase += Math.max(1, row.count || 0) * discreteDeviceStride;
    return {
      group: row.group,
      label: row.label,
      prefix: row.prefix,
      count: row.count,
      startTagIndex,
      endTagIndex,
      tagCount: row.totalTags,
      protocol: row.protocol,
      metricSchemas,
      modbusGroupBase,
      modbusDeviceStride,
      discreteBase,
      discreteDeviceStride,
      cycleStride,
      base,
      rem,
      pivot: rem * (base + 1),
    };
  });

  // Deterministic, collision-free project-scoped tag prefix derived strictly from projectId
  const scopeKey = String(projectId || siteId || 'PRJ');
  const sitePrefix = `P${deterministicHex16(scopeKey).slice(0, 6).toUpperCase()}`;

  function resolveOffsetInRange(range, offsetInGroup) {
    let devIdx = 0;
    let tagWithinDev = 0;
    let deviceId = 'GW-001';
    if (range.count > 0) {
      if (offsetInGroup < range.pivot) {
        devIdx = Math.floor(offsetInGroup / (range.base + 1));
        tagWithinDev = offsetInGroup % (range.base + 1);
      } else {
        const after = offsetInGroup - range.pivot;
        devIdx = range.base > 0 ? range.rem + Math.floor(after / range.base) : Math.min(range.count - 1, range.rem + after);
        tagWithinDev = range.base > 0 ? after % range.base : 0;
      }
      deviceId = formatDeviceId(range.prefix, devIdx + 1);
    } else {
      tagWithinDev = offsetInGroup;
    }
    return { devIdx, tagWithinDev, deviceId };
  }

  function buildTagFromRange(range, zeroBasedIdx) {
    const offsetInGroup = zeroBasedIdx - range.startTagIndex;
    const schemas = GROUP_METRIC_SCHEMAS[range.group] || GROUP_METRIC_SCHEMAS.sensors;
    const { devIdx, tagWithinDev, deviceId } = resolveOffsetInRange(range, offsetInGroup);

    const schemaIdx = tagWithinDev % schemas.length;
    const schema = schemas[schemaIdx];
    const cycle = Math.floor(tagWithinDev / schemas.length);
    const metricKey = cycle === 0 ? schema.key : `${schema.key}_CH${cycle + 1}`;
    const metricLabel = cycle === 0 ? schema.label : `${schema.label} (Ch ${cycle + 1})`;
    const tagName = `${sitePrefix}.${range.prefix}.${deviceId.replace('-', '_')}.${metricKey}`;
    const jitter = ((devIdx * 7 + tagWithinDev * 3) % 11 - 5) * 0.02;
    const rawVal = schema.type === 'BOOL'
      ? schema.base
      : +(schema.base * (1 + jitter)).toFixed(schema.type.startsWith('UINT') ? 0 : 2);

    // Non-overlapping Modbus register & discrete coil allocation per device
    const modbusGroupBase = Number(range.modbusGroupBase) || (range.group === 'sensors' ? 30001 : 40001);
    const devStride = Number(range.modbusDeviceStride) || 100;
    const discreteBase = Number(range.discreteBase) || 10001;
    const discreteStride = Number(range.discreteDeviceStride) || Math.max(32, Number(range.cycleStride) || 64);
    const cycStride = Number(range.cycleStride) || 64;
    const modbusAddrNum = schema.type === 'BOOL' && schema.regBase < 20000
      ? (discreteBase + devIdx * discreteStride + schemaIdx + cycle * cycStride)
      : (modbusGroupBase + devIdx * devStride + schemaIdx * 4 + cycle * cycStride);

    const address = range.protocol === 'BACnet/IP'
      ? `AI:${100 + devIdx * 20 + tagWithinDev}`
      : range.protocol === 'MQTT' || range.protocol === 'Sparkplug B'
        ? `spBv1.0/${sitePrefix}/${deviceId}/${metricKey}`
        : range.protocol === 'OPC UA'
          ? `ns=2;s=${deviceId}.${metricKey}`
          : String(modbusAddrNum);

    const functionCode = (range.protocol === 'BACnet/IP' || range.protocol === 'MQTT' || range.protocol === 'Sparkplug B' || range.protocol === 'OPC UA')
      ? null
      : (schema.type === 'BOOL' && modbusAddrNum < 20000 ? 2 : (modbusAddrNum >= 30001 && modbusAddrNum < 40000 ? 4 : 3));

    // Strict Read/Write capability policy:
    // - ALL metering, billing, kWh, tariff, inverter & sensor points are strictly READ_ONLY (billingProtected: true)
    // - Only designated non-billing simulator control points on AUX-001 (devIdx === 0, cycle === 0) are SUPERVISED_SIM_WRITE
    const isBillingOrMeasurementGroup = range.group === 'meters' || range.group === 'inverters' || range.group === 'sensors';
    const isBillingMetric = /KWH|KW_|TARIFF|BILL|MD_15M|IMP|EXP/i.test(metricKey);
    const isSupervisedSimWrite =
      !isBillingOrMeasurementGroup &&
      !isBillingMetric &&
      range.group === 'auxUnits' &&
      devIdx === 0 &&
      cycle === 0 &&
      Boolean(schema.simWriteCandidate && schema.writeBounds);

    const accessPolicy = isSupervisedSimWrite ? 'SUPERVISED_SIM_WRITE' : 'READ_ONLY';
    const writeBounds = isSupervisedSimWrite ? { ...schema.writeBounds } : null;
    const billingProtected = isBillingOrMeasurementGroup || isBillingMetric;

    // Resolve multi-site / area identity deterministically so identical displayName/model across sub-sites have unique stable tagId & pointUid
    const subSiteObj = subSites ? subSites[devIdx % subSites.length] : null;
    const resolvedSiteId = subSiteObj ? String(subSiteObj.id || subSiteObj.siteId || `site-${(devIdx % subSites.length) + 1}`) : String(siteId || 'site-default');
    const subSiteSlug = subSiteObj
      ? String(subSiteObj.code || subSiteObj.id || `S${(devIdx % subSites.length) + 1}`).replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 8)
      : '';
    const area = subSiteObj
      ? String(subSiteObj.area || subSiteObj.name || `Zone ${String((devIdx % zoneCount) + 1).padStart(2, '0')}`)
      : `Zone ${String((devIdx % zoneCount) + 1).padStart(2, '0')}`;
    const fullTagId = subSiteSlug
      ? `${sitePrefix}.${subSiteSlug}.${range.prefix}.${deviceId.replace('-', '_')}.${metricKey}`
      : tagName;
    const uidScope = subSiteObj
      ? `${scopeKey}:subsite:${resolvedSiteId}:tag:${range.prefix}:${devIdx + 1}:${metricKey}`
      : `${scopeKey}:tag:${range.prefix}:${devIdx + 1}:${metricKey}`;
    const gateway = `GW-${String(range.protocol || 'SIM').split(/[ /]/)[0].toUpperCase()}-${String((devIdx % Math.max(1, subSites ? subSites.length : 2)) + 1).padStart(2, '0')}`;
    const quarantineFlag = Boolean(opts.hasQuarantine) && (range.group === 'plcs' || (opts.quarantineUnknownAll && zeroBasedIdx >= Math.max(0, safeTotalTags - Math.max(1, opts.unknownTagCount || 1))));
    const mappingStatus = range.group === 'plcs' && opts.plcModelUnspecified
      ? 'UNVERIFIED'
      : (quarantineFlag ? 'QUARANTINED' : (dataClass === 'PUBLIC FIELD REPLAY' ? 'VERIFIED' : 'SYNTHETIC'));
    const mappingBasis = mappingStatus === 'QUARANTINED'
      ? 'QUARANTINED_UNKNOWN_OEM'
      : (mappingStatus === 'UNVERIFIED'
        ? 'UNVERIFIED_PLC'
        : (dataClass === 'PUBLIC FIELD REPLAY' ? 'REPLAY_ALIGNED_SYNTHETIC' : 'SYNTHETIC_TEMPLATE'));
    const quality = 'GOOD';
    const usedInHmi = zeroBasedIdx < hmiCutoff;
    const displayName = `${deviceId} · ${metricLabel}`;

    return {
      index: zeroBasedIdx + 1,
      tagId: fullTagId,
      siteId: resolvedSiteId,
      area,
      deviceId,
      assetId: deviceId,
      displayName,
      group: range.group,
      metric: metricKey,
      measurement: metricKey,
      label: metricLabel,
      unit: schema.unit,
      dataType: schema.type,
      protocol: range.protocol,
      gateway,
      address,
      functionCode,
      wordOrder: 'BE',
      scaling: 1,
      offset: 0,
      unitId: (devIdx % 247) + 1,
      bitmask: null,
      // Immutable index-free pointUid keyed strictly on (projectId, [subSiteId], prefix, deviceOrdinal, metricKey)
      pointUid: makePointUid(uidScope),
      value: rawVal,
      quality,
      mappingStatus,
      mappingBasis,
      mode: accessPolicy,
      access: accessPolicy,
      accessPolicy,
      usedInHmi,
      dataClass,
      bound2d3d: { svgNodeId: `sld-box-${deviceId}`, mesh3dId: `mesh-${deviceId}` },
      writeBounds,
      billingProtected,
      simOnly: true,
      physicalWriteBlocked: true,
    };
  }

  function getTagAt(zeroBasedIdx) {
    if (zeroBasedIdx < 0 || zeroBasedIdx >= totalTags) return null;
    for (let r = 0; r < deviceRanges.length; r++) {
      const range = deviceRanges[r];
      if (zeroBasedIdx >= range.startTagIndex && zeroBasedIdx <= range.endTagIndex) {
        return buildTagFromRange(range, zeroBasedIdx);
      }
    }
    return null;
  }

  const headCount = Math.min(40, totalTags);
  const previewHead = Array.from({ length: headCount }, (_, i) => getTagAt(i)).filter(Boolean);

  const tailStart = Math.max(headCount, totalTags - 5);
  const previewTail = [];
  for (let i = tailStart; i < totalTags; i++) {
    const row = getTagAt(i);
    if (row) previewTail.push(row);
  }

  const previewRows = [...previewHead, ...previewTail];

  // Collect 1-2 designated non-billing supervised simulator write points for this project
  const supervisedSimWritePoints = [
    {
      tagId: `${sitePrefix}.CTRL.SIM_001.SIM_SETPOINT`,
      deviceId: 'SIM-001',
      metric: 'SIM_SETPOINT',
      label: 'Sim Loop Setpoint (Supervised)',
      unit: '°C',
      dataType: 'FLOAT32',
      pointUid: makePointUid(`${scopeKey}:simctrl:SIM_001:SIM_SETPOINT`),
      value: 12.0,
      access: 'SUPERVISED_SIM_WRITE',
      accessPolicy: 'SUPERVISED_SIM_WRITE',
      writeBounds: { min: 0, max: 100, unit: '% / °C (rec 5-25)' },
      billingProtected: false,
      simOnly: true,
      physicalWriteBlocked: true,
    },
    {
      tagId: `${sitePrefix}.CTRL.SIM_001.SIM_VALVE_CMD`,
      deviceId: 'SIM-001',
      metric: 'SIM_VALVE_CMD',
      label: 'Sim Control Valve Position (Supervised)',
      unit: '%',
      dataType: 'FLOAT32',
      pointUid: makePointUid(`${scopeKey}:simctrl:SIM_001:SIM_VALVE_CMD`),
      value: 55.0,
      access: 'SUPERVISED_SIM_WRITE',
      accessPolicy: 'SUPERVISED_SIM_WRITE',
      writeBounds: { min: 0, max: 100, unit: '%' },
      billingProtected: false,
      simOnly: true,
      physicalWriteBlocked: true,
    },
  ];

  function search(query, limit = 50) {
    const rawQ = String(query || '').trim();
    const q = rawQ.toLowerCase();
    if (!q) return previewHead.slice(0, limit);

    // Fast Path 1: O(1) direct index lookup (#1, #25000, #50000)
    const idxMatch = /^#(\d+)$/.exec(q);
    if (idxMatch) {
      const targetIdx = parseInt(idxMatch[1], 10) - 1;
      const hit = getTagAt(targetIdx);
      return hit ? [hit] : [];
    }

    // Fast Path 2: O(1) direct device ID lookup (MTR-500, INV-020, SNS-010, PLC-004, AUX-012)
    const devMatch = /^(mtr|inv|sns|plc|aux|tag)[-_]?(\d+)$/i.exec(q);
    if (devMatch) {
      const prefixUpper = devMatch[1].toUpperCase();
      const targetDevIdx = parseInt(devMatch[2], 10) - 1;
      const range = deviceRanges.find(r => r.prefix === prefixUpper);
      if (range && targetDevIdx >= 0 && targetDevIdx < range.count) {
        let devOffset;
        let devTagCount;
        if (targetDevIdx < range.rem) {
          devOffset = targetDevIdx * (range.base + 1);
          devTagCount = range.base + 1;
        } else {
          devOffset = range.rem * (range.base + 1) + (targetDevIdx - range.rem) * range.base;
          devTagCount = range.base;
        }
        const out = [];
        const start = range.startTagIndex + devOffset;
        const end = Math.min(totalTags, start + devTagCount);
        for (let i = start; i < end && out.length < limit; i++) {
          const row = buildTagFromRange(range, i);
          if (row) out.push(row);
        }
        return out;
      }
    }

    // Fast Path 3: Device token embedded inside a full tagId query (e.g. P4F8A1C.MTR.MTR_500.KW_TOTAL)
    const embeddedDev = /(mtr|inv|sns|plc|aux)[-_](\d+)/i.exec(q);
    if (embeddedDev) {
      const prefixUpper = embeddedDev[1].toUpperCase();
      const targetDevIdx = parseInt(embeddedDev[2], 10) - 1;
      const range = deviceRanges.find(r => r.prefix === prefixUpper);
      if (range && targetDevIdx >= 0 && targetDevIdx < range.count) {
        let devOffset;
        let devTagCount;
        if (targetDevIdx < range.rem) {
          devOffset = targetDevIdx * (range.base + 1);
          devTagCount = range.base + 1;
        } else {
          devOffset = range.rem * (range.base + 1) + (targetDevIdx - range.rem) * range.base;
          devTagCount = range.base;
        }
        const out = [];
        const start = range.startTagIndex + devOffset;
        const end = Math.min(totalTags, start + devTagCount);
        for (let i = start; i < end && out.length < limit; i++) {
          const row = buildTagFromRange(range, i);
          if (
            row &&
            (row.tagId.toLowerCase().includes(q) ||
              row.deviceId.toLowerCase().includes(q) ||
              row.label.toLowerCase().includes(q))
          ) {
            out.push(row);
          }
        }
        if (out.length > 0) return out;
      }
    }

    // Full-range fast scan across the ENTIRE catalog up to 50,000 tags
    // Pre-filters cheaply per range without computing UID hashes on non-matches (<20ms for 50k tags)
    const matches = [];
    const scanCap = Math.min(totalTags, MAX_TARGET_TAGS);
    const isUidQuery = q.startsWith('pt_');
    const sitePrefixLower = sitePrefix.toLowerCase();

    // If pure numeric string matches a valid 1-based tag index, include it first
    const plainNumMatch = /^(\d+)$/.exec(q);
    let exactIndexPicked = -1;
    if (plainNumMatch) {
      const targetIdx = parseInt(plainNumMatch[1], 10) - 1;
      if (targetIdx >= 0 && targetIdx < scanCap) {
        const hit = getTagAt(targetIdx);
        if (hit) {
          matches.push(hit);
          exactIndexPicked = targetIdx;
        }
      }
    }

    for (let r = 0; r < deviceRanges.length && matches.length < limit; r++) {
      const range = deviceRanges[r];
      if (range.startTagIndex >= scanCap) break;
      const rangeEnd = Math.min(range.endTagIndex, scanCap - 1);
      const schemas = GROUP_METRIC_SCHEMAS[range.group] || GROUP_METRIC_SCHEMAS.sensors;
      const protoLower = range.protocol.toLowerCase();
      const groupLower = range.group.toLowerCase();
      const prefixLower = range.prefix.toLowerCase();
      const staticRangeHit = protoLower.includes(q) || groupLower.includes(q) || sitePrefixLower.includes(q);

      for (let i = range.startTagIndex; i <= rangeEnd && matches.length < limit; i++) {
        if (i === exactIndexPicked) continue;
        if (staticRangeHit) {
          matches.push(buildTagFromRange(range, i));
          continue;
        }
        const offsetInGroup = i - range.startTagIndex;
        const { devIdx, tagWithinDev, deviceId } = resolveOffsetInRange(range, offsetInGroup);
        const schema = schemas[tagWithinDev % schemas.length];
        const cycle = Math.floor(tagWithinDev / schemas.length);
        const metricKey = cycle === 0 ? schema.key : `${schema.key}_CH${cycle + 1}`;
        const devIdLower = deviceId.toLowerCase();
        const metricLower = metricKey.toLowerCase();
        const labelLower = schema.label.toLowerCase();
        const tagKeyLower = `${sitePrefixLower}.${prefixLower}.${devIdLower.replace('-', '_')}.${metricLower}`;

        if (
          devIdLower.includes(q) ||
          tagKeyLower.includes(q) ||
          labelLower.includes(q)
        ) {
          matches.push(buildTagFromRange(range, i));
        } else if (isUidQuery) {
          const row = buildTagFromRange(range, i);
          if (row.pointUid.toLowerCase().includes(q)) {
            matches.push(row);
          }
        }
      }
    }

    return matches;
  }

  function filterTags(filters = {}) {
    const fSite = String(filters.site || '').trim().toLowerCase();
    const fArea = String(filters.area || '').trim().toLowerCase();
    const fAsset = String(filters.assetId || '').trim().toLowerCase();
    const fSearch = String(filters.search || '').trim().toLowerCase();
    const fUnit = String(filters.unit || '').trim().toLowerCase();
    const fProto = String(filters.protocol || '').trim().toLowerCase();
    const fMapping = String(filters.mappingStatus || '').trim().toUpperCase();
    const fQuality = String(filters.quality || '').trim().toUpperCase();
    const fMode = String(filters.mode || '').trim().toUpperCase();
    const fDataClass = String(filters.dataClass || '').trim().toUpperCase();
    const fUsed = String(filters.usedInHmi || 'all').trim().toLowerCase();
    const sortBy = String(filters.sortBy || 'index');
    const sortDir = String(filters.sortDir || 'asc').toLowerCase() === 'desc' ? -1 : 1;
    const maxPageCap = filters.exportAll ? MAX_TARGET_TAGS : 200;
    const pageSize = Math.max(1, Math.min(maxPageCap, Number(filters.pageSize) || 25));
    const reqPage = Math.max(1, Number(filters.page) || 1);

    const customTagsList = Array.isArray(filters.customTags) ? filters.customTags : (Array.isArray(opts.customTags) ? opts.customTags : []);
    const hasFilter = Boolean(
      customTagsList.length > 0 || fSite || fArea || fAsset || fSearch || fUnit || fProto || fMapping || fQuality || fMode || fDataClass || (fUsed && fUsed !== 'all')
    );
    const needsCustomSort = sortBy !== 'index' || sortDir === -1;

    // O(pageSize) fast path when unfiltered and default ascending index order
    if (!hasFilter && !needsCustomSort) {
      const totalMatched = safeTotalTags;
      const totalPages = Math.max(1, Math.ceil(totalMatched / pageSize));
      const page = Math.min(reqPage, totalPages);
      const start = (page - 1) * pageSize;
      const end = Math.min(safeTotalTags, start + pageSize);
      const items = [];
      for (let i = start; i < end; i++) {
        const row = getTagAt(i);
        if (row) items.push(row);
      }
      return { items, totalMatched, page, totalPages, totalTags: safeTotalTags };
    }

    // Filtered or sorted scan across up to 50,000 tags with cheap range-level pre-checks
    const matched = [];
    const matchesRow = (row) => {
      if (!row) return false;
      if (fUsed === 'used' && !row.usedInHmi) return false;
      if (fUsed === 'unused' && row.usedInHmi) return false;
      if (fSite && String(row.siteId || '').toLowerCase() !== fSite) return false;
      if (fArea && !String(row.area || '').toLowerCase().includes(fArea)) return false;
      if (fAsset && !String(row.assetId || '').toLowerCase().includes(fAsset)) return false;
      if (fUnit && String(row.unit || '').toLowerCase() !== fUnit) return false;
      if (fMapping && row.mappingStatus !== fMapping) return false;
      if (fQuality && row.quality !== fQuality) return false;
      if (fMode && row.mode !== fMode) return false;
      if (fDataClass && String(row.dataClass || '').toUpperCase() !== fDataClass) return false;
      if (fSearch) {
        const hay = `${row.tagId} ${row.assetId} ${row.displayName} ${row.protocol} ${row.unit} ${row.pointUid} ${row.siteId} ${row.area} ${row.gateway || ''} ${row.address || ''}`.toLowerCase();
        if (!hay.includes(fSearch)) return false;
      }
      return true;
    };

    const scanCap = Math.min(safeTotalTags, MAX_TARGET_TAGS);
    for (let r = 0; r < deviceRanges.length; r++) {
      const range = deviceRanges[r];
      if (range.startTagIndex >= scanCap) break;
      if (fProto && !range.protocol.toLowerCase().includes(fProto)) continue;
      const rangeEnd = Math.min(range.endTagIndex, scanCap - 1);
      for (let i = range.startTagIndex; i <= rangeEnd; i++) {
        if (fUsed === 'used' && i >= hmiCutoff) continue;
        if (fUsed === 'unused' && i < hmiCutoff) continue;
        const row = buildTagFromRange(range, i);
        if (matchesRow(row)) matched.push(row);
      }
    }

    // Merge persisted customTags (from Prompt Graph / Custom Tag CRUD / Part 1 Catalog / CSV)
    customTagsList.forEach((ct, cIdx) => {
      const normCustom = {
        index: safeTotalTags + cIdx + 1,
        ...ct,
        assetId: ct.assetId || ct.deviceId || 'AUX-01',
        deviceId: ct.deviceId || ct.assetId || 'AUX-01',
        siteId: ct.siteId || siteId || 'site-default',
        usedInHmi: ct.usedInHmi !== false,
        quality: ct.quality || 'GOOD',
        mode: ct.mode || ct.accessPolicy || 'READ_ONLY',
        mappingStatus: ct.mappingStatus || 'CUSTOM_ENGINEERED',
        dataClass: ct.dataClass || dataClass,
      };
      if (fProto && !String(normCustom.protocol || '').toLowerCase().includes(fProto)) return;
      if (matchesRow(normCustom)) matched.push(normCustom);
    });

    if (needsCustomSort && matched.length > 1) {
      matched.sort((a, b) => {
        const va = a[sortBy];
        const vb = b[sortBy];
        if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * sortDir;
        if (typeof va === 'boolean' && typeof vb === 'boolean') return ((va ? 1 : 0) - (vb ? 1 : 0)) * sortDir;
        return String(va ?? '').localeCompare(String(vb ?? '')) * sortDir;
      });
    }

    const totalMatched = matched.length;
    const totalPages = Math.max(1, Math.ceil(totalMatched / pageSize));
    const page = Math.min(reqPage, totalPages);
    const start = (page - 1) * pageSize;
    const items = matched.slice(start, start + pageSize);
    return { items, totalMatched, page, totalPages, totalTags: safeTotalTags };
  }

  return {
    sitePrefix,
    totalTags,
    totalDevices,
    previewHead,
    previewTail,
    previewRows,
    deviceRanges,
    supervisedSimWritePoints,
    getTagAt,
    search,
    filterTags,
  };
}

// ---------------------------------------------------------------------------
// Build SITE_BLUEPRINTS-Compatible Object for All Native NGX-3 Views
// ---------------------------------------------------------------------------
const NON_CHILLER_RE = /bess|batt|boiler|furnace|kiln|clinker|filter|separator|dehydrat|radiator|cooling_tower|evap_cooling|crac|ac_zone|cold_room/i;

function buildSiteBlueprint(projectSpec, template, counts, fleetBreakdown, sitePrefix = 'PRJ') {
  const projectId = projectSpec?.id || projectSpec?.siteId || `proj-${template.id}`;
  const siteId = projectSpec?.siteId || `site-${projectId}`;
  const projectName = String(projectSpec?.name || template.name || 'NGX Custom Project').trim();
  const location = String(projectSpec?.location || template.regionDefault || 'Dhaka, Bangladesh').trim();

  const defaultDevTotal = Math.max(
    1,
    (template.defaultCounts?.meters || 0) +
    (template.defaultCounts?.inverters || 0) +
    (template.defaultCounts?.sensors || 0) +
    (template.defaultCounts?.plcs || 0) +
    (template.defaultCounts?.auxUnits || 0)
  );
  const scaleRatio = Math.max(0.25, Math.min(8, (counts.totalDevices || defaultDevTotal) / defaultDevTotal));
  const contractedMdKw = Math.max(10, Math.round((Number(template.contractedMdKw) || 500) * Math.sqrt(scaleRatio)));

  const groupCountsMap = Object.fromEntries(fleetBreakdown.map(f => [f.group, f.count]));
  const allRoleGroups = ['meters', 'inverters', 'sensors', 'plcs', 'auxUnits'];
  const omittedGroups = allRoleGroups.filter(g => (counts[g] || 0) === 0);
  const omittedAssets = [];

  const rawEqList = Array.isArray(template.equipment) ? template.equipment : [];
  const filteredEqList = [];

  // Zero-count groups remove active phantom equipment blocks (including kind === 'solar' when inverters === 0)
  for (const eq of rawEqList) {
    const roleGroup = eq.roleGroup || 'meters';
    const isZeroGroup = allRoleGroups.includes(roleGroup) && (counts[roleGroup] || 0) === 0;
    const isZeroSolar = (counts.inverters || 0) === 0 && (eq.kind === 'solar' || roleGroup === 'inverters');
    if (isZeroGroup || isZeroSolar) {
      omittedAssets.push(eq.id);
      continue;
    }
    filteredEqList.push(eq);
  }

  // If user requested PLCs/RTUs and template has no dedicated PLC node, synthesize one cleanly
  if ((counts.plcs || 0) > 0 && !filteredEqList.some(e => e.roleGroup === 'plcs')) {
    filteredEqList.push({
      id: 'PLC-001',
      name: `PLC / RTU Controller Bank (${counts.plcs} units)`,
      model: 'Unverified PLC/RTU Profile (Pending OEM Map)',
      kind: 'plc',
      assetClass: 'plc',
      ratedKw: Math.max(5, counts.plcs * 2),
      kw: +(counts.plcs * 0.4).toFixed(1),
      primaryMetric: 'CPU Scan',
      primaryVal: 8.4,
      primaryUnit: 'ms',
      secondaryMetric: 'Units',
      secondaryVal: counts.plcs,
      secondaryUnit: 'PLCs',
      bus: 'OPC UA 10.50.1.90:4840 (SIM)',
      protocol: 'OPC UA',
      roleGroup: 'plcs',
      tagsPerUnit: 16,
      sld: { x: 432, y: 235 },
      pos3d: [3.2, 0, 3.0],
    });
  }

  // If user configured 0 field devices across all groups, keep 1 explicitly labeled Baseline Reference Node
  const isZeroDeviceBaseline = filteredEqList.length === 0;
  if (isZeroDeviceBaseline) {
    filteredEqList.push({
      id: 'SYS-BASE-01',
      name: 'Baseline Reference Node (0 field devices configured)',
      model: 'NGX Synthetic Reference Node (SIM ONLY)',
      kind: 'incomer',
      assetClass: 'baseline_ref',
      ratedKw: contractedMdKw,
      kw: 0,
      primaryMetric: 'Configured Devices',
      primaryVal: 0,
      primaryUnit: 'units',
      secondaryMetric: 'Status',
      secondaryVal: 'STANDBY',
      secondaryUnit: '',
      bus: 'Loopback SIM Bus',
      protocol: 'NGX JSON-L',
      roleGroup: 'virtual',
      tagsPerUnit: 0,
      sld: { x: 310, y: 48 },
      pos3d: [0, 0, -4.0],
    });
  }

  const assets = {};
  const supervisedSimWritePoints = [];
  let totalPositiveKw = 0;
  let totalSolarKw = 0;
  let simWriteAssignedCount = 0;

  filteredEqList.forEach((eq, idx) => {
    const isBess = eq.assetClass === 'bess' || /\bbess\b|battery/i.test(`${eq.id} ${eq.name}`);
    let kind = VALID_KINDS.has(eq.kind) ? eq.kind : 'feeder';
    if (isBess && kind === 'chiller') kind = 'feeder';

    const isNonChillerSemantic =
      isBess || NON_CHILLER_RE.test(`${eq.id || ''} ${eq.name || ''} ${eq.assetClass || ''}`);
    const isTrueChiller = kind === 'chiller' && !isNonChillerSemantic;

    // Project-scoped deterministic unique asset UID (never copies raw template eq.uid)
    const uid = makePointUid(`${projectId}:asset:${eq.id}`);
    const templateCatalogRef = VALID_UID_RE.test(eq.uid || '') ? eq.uid : null;

    const baseVal = Number.isFinite(Number(eq.kw)) ? Math.abs(Number(eq.kw)) : Number(eq.primaryVal);
    const fallbackKw = Math.max(1, Math.round(contractedMdKw / Math.max(3, filteredEqList.length)));
    const absKw = isZeroDeviceBaseline
      ? 0
      : Number.isFinite(Number(eq.kw))
        ? +(Math.abs(Number(eq.kw)) * (scaleRatio > 1.5 ? Math.sqrt(scaleRatio) : 1)).toFixed(1)
        : (Number.isFinite(baseVal) && baseVal > 0 && /kW|kVA/i.test(eq.primaryUnit || '')
          ? +(baseVal * (scaleRatio > 1.5 ? Math.sqrt(scaleRatio) : 1)).toFixed(1)
          : +(fallbackKw * (0.45 + (idx % 3) * 0.18)).toFixed(1));

    const kw = kind === 'solar' ? -Math.abs(absKw) : Math.abs(absKw);
    const ratedKw = Math.max(
      Math.ceil(Math.abs(kw) * 1.25),
      Number(eq.ratedKw) || Math.ceil(Math.abs(kw) * 1.3),
      1
    );
    const kwh = isZeroDeviceBaseline
      ? 0
      : Math.max(10, Math.round(Math.abs(kw) * (kind === 'solar' ? 5.8 : 18.4)));

    if (kind === 'incomer' || kind === 'transformer') {
      totalPositiveKw = Math.max(totalPositiveKw, Math.abs(kw));
    } else if (kind === 'solar') {
      totalSolarKw += Math.abs(kw);
    }

    const sld = eq.sld && Number.isFinite(eq.sld.x) && Number.isFinite(eq.sld.y)
      ? { x: eq.sld.x, y: eq.sld.y }
      : { x: idx < 3 ? 75 + idx * 240 : 52 + (idx - 3) * 190, y: idx < 3 ? 44 : 235 };

    const pos3d = Array.isArray(eq.pos3d) && eq.pos3d.length === 3
      ? [...eq.pos3d]
      : [idx < 3 ? -6.5 + idx * 6.0 : -6.6 + (idx - 3) * 4.6, 0, idx < 3 ? -4.2 : 3.0];

    // Strict Read/Write policy per asset:
    // - Metering, billing, incomer, transformer, solar & sensor assets are strictly READ_ONLY (billingProtected: true)
    // - Up to 2 non-billing simulator control assets (chiller, pump, aux, plc) get SUPERVISED_SIM_WRITE with explicit bounds
    const inferredRoleGroup = eq.roleGroup
      || (kind === 'solar' ? 'inverters'
        : (kind === 'pump' || kind === 'chiller') ? 'auxUnits'
          : (isBess ? 'bess' : 'meters'));
    const roleGroup = inferredRoleGroup;
    const isBillingOrProtected =
      isZeroDeviceBaseline ||
      isBess ||
      roleGroup === 'meters' ||
      roleGroup === 'inverters' ||
      roleGroup === 'sensors' ||
      kind === 'incomer' ||
      kind === 'transformer' ||
      kind === 'solar' ||
      /MTR|BIL|TEN|FLT|SUB|INC|TX|BESS|BATT/i.test(eq.id);

    const isSboControlKind = kind === 'chiller' || kind === 'pump' || kind === 'plc' || kind === 'sim_controller';
    const canAssignSimWrite = !isBillingOrProtected && isSboControlKind && simWriteAssignedCount < 2;
    const accessPolicy = canAssignSimWrite ? 'SUPERVISED_SIM_WRITE' : 'READ_ONLY';
    let writeBounds = null;
    const controlPoints = [];

    if (canAssignSimWrite) {
      simWriteAssignedCount += 1;
      if (isTrueChiller) {
        writeBounds = { min: 0, max: 100, unit: '% / °C (rec 5-25)' };
        const cp = {
          tagId: `${sitePrefix}.CTRL.${eq.id.replace('-', '_')}.SIM_SETPOINT`,
          assetId: eq.id,
          metric: 'SIM_SETPOINT',
          label: `${eq.name || eq.id} Chilled Setpoint (Sim Only)`,
          pointUid: makePointUid(`${projectId}:simctrl:${eq.id}:SIM_SETPOINT`),
          accessPolicy: 'SUPERVISED_SIM_WRITE',
          writeBounds,
          billingProtected: false,
          simOnly: true,
          physicalWriteBlocked: true,
        };
        controlPoints.push(cp);
        supervisedSimWritePoints.push(cp);
      } else {
        writeBounds = { min: 0, max: 100, unit: '%' };
        const metricName = simWriteAssignedCount === 1 ? 'SIM_SETPOINT' : 'SIM_VALVE_CMD';
        const cp = {
          tagId: `${sitePrefix}.CTRL.${eq.id.replace('-', '_')}.${metricName}`,
          assetId: eq.id,
          metric: metricName,
          label: `${eq.name || eq.id} ${metricName === 'SIM_SETPOINT' ? 'Sim Setpoint' : 'Sim Valve Cmd'} (Sim Only)`,
          pointUid: makePointUid(`${projectId}:simctrl:${eq.id}:${metricName}`),
          accessPolicy: 'SUPERVISED_SIM_WRITE',
          writeBounds,
          billingProtected: false,
          simOnly: true,
          physicalWriteBlocked: true,
        };
        controlPoints.push(cp);
        supervisedSimWritePoints.push(cp);
      }
    }

    const assetObj = {
      kind,
      assetClass: eq.assetClass || (isBess ? 'bess' : kind),
      name: eq.name || eq.id,
      model: eq.model || 'NGX Reference Profile (SIM ONLY)',
      uid,
      templateCatalogRef,
      ratedKw,
      kw,
      loadPct: isZeroDeviceBaseline ? 0 : Math.min(96, Math.max(12, Math.round((Math.abs(kw) / Math.max(1, ratedKw)) * 100))),
      pf: kind === 'incomer' ? 0.96 : 0.95,
      volt: kind === 'transformer' ? 11.02 : 414.5,
      amps: +(Math.abs(kw) * 1.42).toFixed(1),
      kwh,
      temp: isBess
        ? (Number(eq.temp) || Number(eq.secondaryVal) || 29.4)
        : isTrueChiller
          ? (Number(eq.secondaryVal) || 7.2)
          : 28.5,
      unit: kind === 'transformer' ? 'kV' : (eq.primaryUnit || 'kW'),
      quality: 'GOOD',
      tagSeq: 240 + idx * 37,
      bus: eq.bus || `${eq.protocol || 'Modbus TCP'} 10.50.1.${10 + idx}:502`,
      protocol: eq.protocol || 'Modbus TCP',
      breaker: isZeroDeviceBaseline ? 'OPEN' : 'CLOSED',
      vibMmS: +(0.8 + (idx % 4) * 0.7).toFixed(1),
      rulDays: 140 + idx * 75,
      sld,
      pos3d,
      primaryMetric: eq.primaryMetric || 'Active Power',
      primaryVal: eq.primaryVal ?? Math.abs(kw),
      primaryUnit: eq.primaryUnit || 'kW',
      secondaryMetric: eq.secondaryMetric || 'Status',
      secondaryVal: eq.secondaryVal ?? 'OK',
      secondaryUnit: eq.secondaryUnit || '',
      roleGroup,
      fleetCount: isZeroDeviceBaseline ? 0 : (groupCountsMap[roleGroup] ?? 1),
      accessPolicy,
      writeBounds,
      billingProtected: isBillingOrProtected,
      simOnly: true,
      physicalWriteBlocked: true,
      ...(controlPoints.length > 0 ? { controlPoints } : {}),
    };

    if (isBess) {
      assetObj.socPct = Number(eq.socPct ?? eq.primaryVal ?? 84);
    }
    if (isTrueChiller) {
      assetObj.retTemp = +((Number(eq.secondaryVal) || 7.2) + 4.8).toFixed(1);
      assetObj.cop = Number(eq.cop) || 4.45;
    }
    if (kind === 'pump') {
      assetObj.flow = Number(eq.secondaryVal) || 32.0;
    }
    if (kind === 'solar') {
      assetObj.irrad = 740;
    }

    assets[eq.id] = assetObj;
  });

  // Guarantee at least 1 designated non-billing simulator control asset & point per project (even on meter/solar-only projects)
  if (supervisedSimWritePoints.length === 0) {
    const simCp = {
      tagId: `${sitePrefix}.CTRL.SIM_001.SIM_SETPOINT`,
      assetId: 'SIM-001',
      metric: 'SIM_SETPOINT',
      label: 'Simulator Non-Billing Control Setpoint (Sim Only)',
      pointUid: makePointUid(`${projectId}:simctrl:SIM_001:SIM_SETPOINT`),
      accessPolicy: 'SUPERVISED_SIM_WRITE',
      writeBounds: { min: 0, max: 100, unit: '%' },
      billingProtected: false,
      simOnly: true,
      physicalWriteBlocked: true,
    };
    supervisedSimWritePoints.push(simCp);
    if (!assets['SIM-001']) {
      assets['SIM-001'] = {
        kind: 'sim_controller',
        assetClass: 'sim_controller',
        name: 'Simulator Control Bench (SIM ONLY)',
        model: 'NGX Virtual SBO Test Bench (SIM ONLY)',
        uid: makePointUid(`${projectId}:asset:SIM-001`),
        templateCatalogRef: 'NGX:SIM-CTRL-BENCH',
        ratedKw: 100,
        kw: 0,
        loadPct: 0,
        pf: 1.0,
        volt: 415.0,
        amps: 0,
        kwh: 0,
        temp: 25.0,
        unit: '%',
        quality: 'GOOD',
        tagSeq: 990,
        bus: 'SIM LOOPBACK 127.0.0.1:0',
        protocol: 'SIM LOOPBACK',
        breaker: 'CLOSED',
        vibMmS: 0,
        rulDays: 999,
        sld: { x: 640, y: 235 },
        pos3d: [6.5, 0, 3.0],
        primaryMetric: 'SIM Setpoint',
        primaryVal: 50,
        primaryUnit: '%',
        secondaryMetric: 'Mode',
        secondaryVal: 'SIM ONLY',
        secondaryUnit: '',
        roleGroup: 'sim_control',
        fleetCount: 0,
        accessPolicy: 'SUPERVISED_SIM_WRITE',
        writeBounds: { min: 0, max: 100, unit: '%' },
        billingProtected: false,
        simOnly: true,
        physicalWriteBlocked: true,
        controlPoints: [simCp],
      };
    }
  }

  const kwh24h = isZeroDeviceBaseline
    ? 0
    : Math.max(
      120,
      Math.round((totalPositiveKw || contractedMdKw * 0.68) * 19.2 - totalSolarKw * 2.5)
    );
  const subKwh24h = Math.round(kwh24h * 0.996);

  // Build domain-aligned RCA DAG from actual active assets
  const assetIds = Object.keys(assets);
  const a0 = assetIds[0] || 'SYS-BASE-01';
  const a1 = assetIds[1] || a0;
  const a2 = assetIds[2] || a1;
  const a3 = assetIds[3] || a1;
  const a4 = assetIds[assetIds.length - 1] || a3;

  const rcaDag = [
    { id: 'N1', asset: a4, label: `${a4} Field Telemetry Drift`, sub: assets[a4]?.bus || 'Field Bus', x: 24, y: 80 },
    { id: 'N2', asset: a3, label: `${a3} Process Threshold Warning`, sub: `${assets[a3]?.primaryMetric || 'Load'} Excursion`, x: 248, y: 80 },
    { id: 'N3', asset: a1, label: `${a1} Peak MD / Quality Guard`, sub: `Contract ${contractedMdKw} kW`, x: 472, y: 38 },
    { id: 'N4', asset: a2, label: `${a2} Offset / Standby Balance`, sub: assets[a2]?.protocol || 'SunSpec/Modbus', x: 472, y: 128 },
    { id: 'N5', asset: a0, label: `${a0} Utility Advisory Logged`, sub: 'READ_ONLY Operator SOP', x: 704, y: 80 },
  ];
  const rcaEdges = [['N1', 'N2'], ['N2', 'N3'], ['N2', 'N4'], ['N3', 'N5'], ['N4', 'N5']];

  return {
    id: siteId,
    projectId,
    name: projectName,
    sector: `${template.category} · ${template.shortTitle || template.name}`,
    region: location,
    contractedMdKw,
    kwh24h,
    subKwh24h,
    esgDenom: Math.max(10, Math.round(kwh24h / 1.45)),
    esgUnit: template.esgUnit || 'kg CO₂e / unit',
    esgLabel: template.esgLabel || 'Scope 2 Energy Intensity',
    hallTitle: `${projectName} — ${template.name} (${assetIds.length} Active Nodes · ${counts.totalDevices} Fleet Devices)`,
    busbarY: 168,
    assets,
    omittedGroups,
    omittedAssets,
    supervisedSimWritePoints,
    rcaDag,
    rcaEdges,
    templateId: template.id,
    diagramArchetype: template.diagramArchetype || 'building-floors',
  };
}

// ---------------------------------------------------------------------------
// Comm Preview Table & 3-Bucket Engineer Review Governance Triage
// ---------------------------------------------------------------------------
function buildCommPreview(fleetBreakdown, template, parsed, counts = {}) {
  const byProto = new Map();

  for (const row of fleetBreakdown) {
    const key = row.protocol || 'Modbus TCP';
    if (!byProto.has(key)) {
      const tplProto = (template.protocols || []).find(p =>
        (typeof p === 'string' ? p : (p.proto || p.name || '')).toLowerCase() === key.toLowerCase()
      );
      const spec = PROTOCOL_PATTERNS.find(p => p.name.toLowerCase() === key.toLowerCase());
      const isP2 = spec?.phase === 'P2';
      byProto.set(key, {
        protocol: key,
        devices: 0,
        tags: 0,
        groups: [],
        transport: (tplProto && typeof tplProto === 'object' ? (tplProto.bus || tplProto.transport) : null) || spec?.transport || 'TCP/IP Local (SIM)',
        mode: 'READ_ONLY',
        driverMode: 'LOOPBACK_SIM_ONLY',
        refTier: isP2 ? 'phase2_planned_ref' : 'catalog_ref_only',
        pollMs: (tplProto && typeof tplProto === 'object' ? tplProto.pollMs : null) || spec?.pollMs || 1000,
        phase: spec?.phase || 'P1',
        status: 'SYNTHETIC_REF · SIM ONLY',
      });
    }
    const entry = byProto.get(key);
    entry.devices += row.count;
    entry.tags += row.totalTags;
    entry.groups.push(row.label);
  }

  // Add explicitly requested protocols not yet allocated to a fleet group as synthetic standby refs
  for (const dp of parsed.detectedProtocols || []) {
    if (!byProto.has(dp)) {
      const spec = PROTOCOL_PATTERNS.find(p => p.name === dp);
      const isP2 = spec?.phase === 'P2';
      byProto.set(dp, {
        protocol: dp,
        devices: 0,
        tags: 0,
        groups: ['Requested Protocol Reference (Assign Devices)'],
        transport: spec?.transport || 'Local OT LAN (SIM)',
        mode: 'READ_ONLY',
        driverMode: 'LOOPBACK_SIM_ONLY',
        refTier: isP2 ? 'phase2_planned_ref' : 'catalog_ref_only',
        pollMs: spec?.pollMs || 2000,
        phase: spec?.phase || 'P1',
        status: 'SYNTHETIC_REF · SIM ONLY',
      });
    }
  }

  // Quarantine unspecified PLC/RTU subgroups individually (e.g. known S7-1200 PLCs NEVER clear unspecified RTUs)
  const unspecSubgroups = Array.isArray(parsed.unspecifiedControllerSubgroups) && parsed.unspecifiedControllerSubgroups.length > 0
    ? parsed.unspecifiedControllerSubgroups
    : (parsed.plcModelUnspecified && (counts.plcs || 0) > 0
      ? [{ subgroup: 'PLC/RTU', count: counts.plcs, phrase: `${counts.plcs} PLC/RTU` }]
      : []);

  for (const sg of unspecSubgroups) {
    const key = `Unspecified ${sg.subgroup} Map`;
    byProto.set(key, {
      protocol: key,
      devices: sg.count || 0,
      tags: 0,
      groups: [`${sg.subgroup} Subgroup (${sg.phrase} — OEM Model, Protocol & Register Map Required)`],
      transport: 'Pending OEM Specification',
      mode: 'QUARANTINED',
      driverMode: 'BLOCKED_UNVERIFIED',
      refTier: 'unverified_quarantine',
      pollMs: 0,
      phase: 'CUSTOM',
      status: 'QUARANTINED_UNVERIFIED',
    });
  }

  // Flag unknown proprietary protocols as quarantined
  for (const unk of parsed.unknownDevices || []) {
    if (/protocol|bus/i.test(unk)) {
      byProto.set(unk, {
        protocol: unk,
        devices: 0,
        tags: 0,
        groups: ['Custom Mapping Quarantine'],
        transport: 'Unverified Vendor Codec',
        mode: 'QUARANTINED',
        driverMode: 'BLOCKED_UNVERIFIED',
        refTier: 'unverified_quarantine',
        pollMs: 0,
        phase: 'CUSTOM',
        status: 'QUARANTINED_UNVERIFIED',
      });
    }
  }

  return Array.from(byProto.values());
}

const GOVERNANCE_TAG_CANONICAL = 'SIM ONLY · SYNTHETIC PROPOSAL · NOT PRODUCTION QUALIFIED · PHYSICAL TEST PENDING';

function buildEngineerReview(projectSpec, template, counts, parsed, commPreview, sizingWarnings = []) {
  const supportedNow = [
    `Matched synthetic domain template: ${template.category} / ${template.name} (${template.bnName || template.shortTitle}).`,
    `Deterministic synthetic fleet allocation: ${counts.totalDevices.toLocaleString()} devices (${counts.meters} meters, ${counts.inverters} inverters, ${counts.sensors} sensors, ${counts.plcs} PLCs/RTUs, ${counts.auxUnits} aux) mapped to ${counts.totalTags.toLocaleString()} tags across ${counts.zones} zone(s).`,
    `Synthetic proposal preview workspaces prepared (SIM ONLY): Overview, 2D+3D Console (${template.diagramArchetype}), ISA-18.2 Alarms & SOPs, Historian Trends, Bilingual Reports, 2D CAD & Read-Only Copilot.`,
    `Strict READ_ONLY field boundary enforced (physicalWriteBlocked = true; metering/billing points locked READ_ONLY; ${GOVERNANCE_TAG_CANONICAL}).`,
  ];

  const simRefProtos = commPreview.filter(c => c.status === 'SYNTHETIC_REF · SIM ONLY').map(c => c.protocol);
  if (simRefProtos.length > 0) {
    supportedNow.push(`Loopback simulation protocol references allocated (not live field drivers): ${simRefProtos.join(', ')}.`);
  }

  const unspecSubgroups = Array.isArray(parsed.unspecifiedControllerSubgroups) && parsed.unspecifiedControllerSubgroups.length > 0
    ? parsed.unspecifiedControllerSubgroups
    : (parsed.plcModelUnspecified && (counts.plcs || 0) > 0
      ? [{ subgroup: 'PLC/RTU', count: counts.plcs, phrase: `${counts.plcs} PLC/RTU` }]
      : []);

  const customMappingQuarantine = [];
  for (const sg of unspecSubgroups) {
    customMappingQuarantine.push(
      `Unspecified ${sg.subgroup} subgroup (${sg.count} unit(s): "${sg.phrase}") — quarantined until exact OEM ${sg.subgroup} model, protocol, and verified register/tag address table are supplied.`
    );
  }
  for (const dev of parsed.unknownDevices || []) {
    customMappingQuarantine.push(`Uncataloged OEM / Custom Protocol "${dev}" — quarantined pending Part 1 catalog register verification or Phase 2 signed .ngxdriver WASM bench qualification.`);
  }
  if (parsed.tagArithmeticConflict) {
    customMappingQuarantine.push(parsed.tagArithmeticConflict.message);
  }
  const p2Protos = commPreview.filter(c => c.phase === 'P2').map(c => c.protocol);
  if (p2Protos.length > 0) {
    customMappingQuarantine.push(`Phase 2 collector gate required for: ${p2Protos.join(', ')} (TLS/read-only bench validation pending).`);
  }
  for (const w of sizingWarnings) {
    customMappingQuarantine.push(w);
  }
  for (const note of template.reviewNotes || []) {
    customMappingQuarantine.push(note);
  }

  const outOfScopeChanges = [];
  for (const unsup of parsed.unsupportedRequests || []) {
    outOfScopeChanges.push(`${unsup.label}: ${unsup.reason}`);
  }
  if (outOfScopeChanges.length === 0) {
    outOfScopeChanges.push('No out-of-scope write or unsafe control requests detected. Live PLC/breaker writes remain hard-blocked in all synthetic drafts.');
  }

  const missingInputs = [];
  if (parsed.isBlank) {
    missingInputs.push('Client requirements text is blank — confirm exact equipment models, communication protocols, and target tag schedule with the client.');
  }
  if (parsed.tagArithmeticConflict) {
    missingInputs.push(parsed.tagArithmeticConflict.message);
  }
  for (const sg of unspecSubgroups) {
    missingInputs.push(
      `NEEDS_INPUT: ${sg.count} ${sg.subgroup} controller(s) (${sg.phrase}) lack a verified OEM model, protocol, and register map — collect exact ${sg.subgroup} datasheet & point list from client.`
    );
  }
  if (!String(projectSpec?.clientName || '').trim()) {
    missingInputs.push('Client organization name not yet specified (needed for formal proposal cover & billing header).');
  }
  if (!String(projectSpec?.location || '').trim()) {
    missingInputs.push(`Site location / DISCO utility zone defaulted to "${template.regionDefault}" — verify exact plant address and tariff category.`);
  }
  if ((parsed.detectedProtocols || []).length === 0 && !parsed.isBlank) {
    missingInputs.push('No fieldbus protocol named in client text — verify RS-485 baud rates, Modbus TCP IPs, or BACnet/OPC UA endpoints during site survey.');
  }
  for (const w of sizingWarnings) {
    missingInputs.push(w);
  }

  const hasArithmeticConflict = Boolean(parsed.tagArithmeticConflict);
  const hasUnspecControllers = unspecSubgroups.length > 0;

  let score = 92; // Synthetic draft score capped well below 100 until physical commissioning & FAT sign-off
  if (parsed.isBlank) score -= 36;
  if (hasArithmeticConflict) score -= 18;
  if (hasUnspecControllers) score -= 20;
  score -= Math.min(30, (parsed.unknownDevices || []).length * 14);
  score -= Math.min(35, (parsed.unsupportedRequests || []).length * 18);
  score -= Math.min(18, missingInputs.length * 4);
  score -= Math.min(15, sizingWarnings.length * 10);
  const readinessScore = Math.max(15, Math.min(92, Math.round(score)));

  let readinessBadge = 'SYNTHETIC_DRAFT_OK';
  if ((parsed.unsupportedRequests || []).length > 0 || (parsed.unknownDevices || []).length > 0) {
    readinessBadge = 'ACTION_REQUIRED';
  } else if (
    parsed.isBlank ||
    hasArithmeticConflict ||
    hasUnspecControllers ||
    sizingWarnings.length > 0 ||
    missingInputs.length > 2
  ) {
    readinessBadge = 'NEEDS_INPUT';
  }

  const hasQuarantine =
    (parsed.unknownDevices || []).length > 0 ||
    hasUnspecControllers;

  const checklist = [
    {
      id: 'CHK-TPL',
      label: 'Domain Template Alignment',
      status: parsed.isBlank ? 'WARN' : 'SYNTHETIC',
      detail: `${template.category} · ${template.name} (${template.diagramArchetype})`,
    },
    {
      id: 'CHK-SIZE',
      label: 'Target Sizing & Tag Allocation',
      status: counts.totalTags > 0 && sizingWarnings.length === 0 && !hasArithmeticConflict ? 'SYNTHETIC' : 'WARN',
      detail: hasArithmeticConflict
        ? `CONFLICT: per-device product (${parsed.tagArithmeticConflict.computedTags}) != explicit total (${parsed.tagArithmeticConflict.explicitTags}) — confirm intended tag count`
        : `${counts.totalDevices.toLocaleString()} devices → ${counts.totalTags.toLocaleString()} synthetic tags (100% allocated across active fleet groups)`,
    },
    {
      id: 'CHK-OEM',
      label: 'Synthetic Reference Mapping',
      status: hasQuarantine ? 'WARN' : 'SYNTHETIC',
      detail: hasQuarantine
        ? `Quarantined / unverified: ${[
            ...(parsed.unknownDevices || []),
            ...unspecSubgroups.map(sg => `${sg.count} ${sg.subgroup} (unspecified OEM model/protocol)`),
          ].join(', ')}`
        : `Catalog reference profiles only (unverified on site): ${commPreview.map(c => c.protocol).join(', ') || 'Template Default'}`,
    },
    {
      id: 'CHK-COMM',
      label: 'Loopback Comm Preview (Not Live Field Driver)',
      status: 'SYNTHETIC',
      detail: 'LOOPBACK_SIM_ONLY · Zero live OT sockets opened · Physical driver SAT pending',
    },
    {
      id: 'CHK-RO',
      label: 'READ_ONLY Safety Boundary',
      status: (parsed.unsupportedRequests || []).length > 0 ? 'BLOCK' : 'PASS',
      detail: (parsed.unsupportedRequests || []).length > 0
        ? `Blocked ${parsed.unsupportedRequests.length} unsafe / out-of-scope request(s)`
        : 'All billing/metering/sensor points locked READ_ONLY · Physical writes blocked',
    },
    {
      id: 'CHK-FAT',
      label: 'Physical Hardware Commissioning Gate',
      status: 'PENDING',
      detail: GOVERNANCE_TAG_CANONICAL,
    },
  ];

  return {
    supportedNow,
    customMappingQuarantine,
    outOfScopeChanges,
    missingInputs,
    readinessScore,
    readinessBadge,
    governanceBanner: GOVERNANCE_TAG_CANONICAL,
    checklist,
  };
}

// ---------------------------------------------------------------------------
// 4. Main Deterministic Blueprint Synthesizer
// ---------------------------------------------------------------------------
function hasExplicitCount(obj, key) {
  if (!obj || typeof obj !== 'object') return false;
  const val = obj[key];
  return val !== undefined && val !== null && val !== '' && Number.isFinite(Number(val));
}

// Explicit, unit-checked KPI-to-asset bindings across all 20 sectors (zero label heuristics)
const EXPLICIT_SECTOR_KPI_BINDINGS = Object.freeze({
  'ind-water': {
    turbidity: [{ assetId: 'FLT-SND1', field: 'primaryVal' }],
    chlorine: [{ assetId: 'DOS-CL2', field: 'primaryVal' }],
  },
  'ind-oil-gas': {
    sepPress: [{ assetId: 'SEP-3PH', field: 'primaryVal' }],
    salesGas: [{ assetId: 'MTR-CUST', field: 'primaryVal' }],
    h2sPerimeter: [{ assetId: 'GAS-DET1', field: 'primaryVal' }],
    flareTemp: [{ assetId: 'FLR-KOD1', field: 'primaryVal' }],
  },
  'ind-power': {
    genMw: [{ assetId: 'GT-GEN1', field: 'primaryVal' }, { assetId: 'GT-GEN2', field: 'primaryVal' }],
    busKv: [{ assetId: 'BAY-132L1', field: 'primaryVal' }],
  },
  'ind-solar': {
    pvGenKw: [{ assetId: 'INV-01A', field: 'primaryVal' }, { assetId: 'INV-01B', field: 'primaryVal' }, { assetId: 'INV-01C', field: 'primaryVal' }],
    irradWm2: [{ assetId: 'WMS-POA1', field: 'primaryVal' }],
    gridExport: [{ assetId: 'PPC-GRID', field: 'primaryVal' }],
  },
  'ind-steel': {
    meltTemp: [{ assetId: 'IND-FRN1', field: 'primaryVal' }],
    millDemand: [{ assetId: 'INC-STL1', field: 'primaryVal' }],
    rollSpeed: [{ assetId: 'ROL-ML01', field: 'primaryVal' }],
    coilDeltaT: [{ assetId: 'CLG-WTR1', field: 'primaryVal' }],
  },
  'ind-agro': {
    coldRoomTemp: [{ assetId: 'CLD-RM01', field: 'primaryVal' }],
    nh3Suction: [{ assetId: 'CMP-NH3A', field: 'primaryVal' }],
    grainMoist: [{ assetId: 'SIL-DRY1', field: 'primaryVal' }],
  },
  'ind-pharma': {
    iso7Dp: [{ assetId: 'AHU-ISO7', field: 'primaryVal' }],
    wfiCond: [{ assetId: 'WFI-LOOP', field: 'primaryVal' }],
  },
  'ind-garment': {
    airPress: [{ assetId: 'CMP-AIR1', field: 'primaryVal' }],
    boilerPress: [{ assetId: 'BLR-STM1', field: 'primaryVal' }],
    rmgLoad: [{ assetId: 'INC-RMG1', field: 'kw' }],
  },
  'ind-textile': {
    spinRh: [{ assetId: 'SPN-RNG1', field: 'primaryVal' }],
    dyeSteam: [{ assetId: 'DYE-JET1', field: 'primaryVal' }],
    etpPh: [{ assetId: 'ETP-BIO1', field: 'primaryVal' }],
  },
  'ind-datacenter': {
    itLoadKw: [{ assetId: 'PDU-WH1A', field: 'kw' }],
    coldAisle: [{ assetId: 'CRAC-01', field: 'primaryVal' }],
  },
  'ind-hvac': {
    coolingTr: [{ assetId: 'CHL-CNT1', field: 'primaryVal' }, { assetId: 'CHL-CNT2', field: 'primaryVal' }],
  },
  'ind-energy': {
    rollingMd: [{ assetId: 'INC-EMS1', field: 'primaryVal' }],
    pfTotal: [{ assetId: 'APFC-01', field: 'primaryVal' }],
  },
  'ind-cement': {
    kilnTemp: [{ assetId: 'KLN-ROT1', field: 'primaryVal' }],
    millTph: [{ assetId: 'CMT-GRD1', field: 'primaryVal' }],
    stackDust: [{ assetId: 'ESP-BAG1', field: 'primaryVal' }],
  },
  'com-mall': {
    totalLoad: [{ assetId: 'MTR-ML1', field: 'kw' }],
    chillerCop: [{ assetId: 'CHL-ML1', field: 'cop' }],
  },
  'com-airport': {
    terminalLoad: [{ assetId: 'MTR-AP1', field: 'kw' }],
  },
  'com-hotel': {
    hotelLoad: [{ assetId: 'MTR-HT1', field: 'kw' }],
    dhwTemp: [{ assetId: 'DHW-HT1', field: 'primaryVal' }],
  },
  'com-building': {
    towerLoad: [{ assetId: 'MTR-BL1', field: 'kw' }],
    tankLevel: [{ assetId: 'WTR-BL1', field: 'primaryVal' }],
  },
  'res-home': {
    homeGrid: [{ assetId: 'MTR-HM1', field: 'kw' }],
    bessSoc: [{ assetId: 'INV-HM1', field: 'socPct' }],
    tankLvl: [{ assetId: 'PMP-HM1', field: 'primaryVal' }],
  },
  'res-apartment': {
    aptLoad: [{ assetId: 'TX-AP2', field: 'kw' }],
    pvNet: [{ assetId: 'PV-AP2', field: 'primaryVal' }],
  },
  'res-complex': {
    estateLoad: [{ assetId: 'MTR-RC1', field: 'kw' }],
    wtpFlow: [{ assetId: 'WTP-RC1', field: 'primaryVal' }],
  },
});

export function buildProjectBlueprint(projectSpec = {}) {
  const initialTemplate = getTemplateById(projectSpec.templateId) || ALL_TEMPLATES[0];
  const parsedBase = parseClientRequirements(projectSpec.requirementsText || '', initialTemplate?.id || null);

  // Use explicitly chosen templateId; otherwise allow parsed suggestion
  const baseTemplate =
    getTemplateById(projectSpec.templateId) ||
    getTemplateById(parsedBase.suggestedTemplateId) ||
    ALL_TEMPLATES[0];

  // Apply specialized variant overrides (e.g. ind-oil-tank, ind-gas-metering) without changing ALL_TEMPLATES length (20)
  const effectiveVariantId = projectSpec.variantId || parsedBase.extractedEntities?.variantId || null;
  const variantId = effectiveVariantId && SPECIALIZED_BLUEPRINT_VARIANTS[effectiveVariantId]
    ? effectiveVariantId
    : null;
  const variant = variantId ? SPECIALIZED_BLUEPRINT_VARIANTS[variantId] : null;
  const template = variant
    ? {
        ...baseTemplate,
        name: variant.name || baseTemplate.name,
        bnName: variant.bnName || baseTemplate.bnName,
        shortTitle: variant.shortTitle || baseTemplate.shortTitle,
        diagramArchetype: variant.diagramArchetype || baseTemplate.diagramArchetype,
        kpis: Array.isArray(variant.kpis) ? variant.kpis : baseTemplate.kpis,
        equipment: Array.isArray(variant.equipment) ? variant.equipment : baseTemplate.equipment,
        alarms: Array.isArray(variant.alarms) ? variant.alarms : baseTemplate.alarms,
        reports: Array.isArray(variant.reports) ? variant.reports : baseTemplate.reports,
      }
    : baseTemplate;

  const deploymentMode = projectSpec.deploymentMode === '2d-only' ? '2d-only' : '2d-3d';
  const dataClass = String(projectSpec.dataClass || 'SIMULATED');
  const normalizedSites = Array.isArray(projectSpec.sites) && projectSpec.sites.length > 0
    ? projectSpec.sites.map((s, idx) => ({
        id: String(s.id || s.siteId || `subsite-${idx + 1}`),
        siteId: String(s.siteId || s.id || `subsite-${idx + 1}`),
        name: String(s.name || s.siteName || s.displayName || `Site ${idx + 1}`),
        code: String(s.code || `S${idx + 1}`),
        area: String(s.area || s.location || s.siteName || s.name || `Zone ${idx + 1}`),
        sector: String(s.sector || s.sectorType || template.name),
        timezone: String(s.timezone || 'Asia/Dhaka'),
        replaySliceId: s.replaySliceId || null,
        model: String(s.model || ''),
        displayName: String(s.displayName || s.siteName || s.name || `Site ${idx + 1}`),
      }))
    : null;

  const st = projectSpec.structured || {};
  const pc = parsedBase.parsedCounts;
  const def = template.defaultCounts || { meters: 10, inverters: 2, sensors: 8, plcs: 0, auxUnits: 4, targetTags: 240, zones: 4 };

  const deviceKeys = ['meters', 'inverters', 'sensors', 'plcs', 'auxUnits'];
  const anyStructuredDevice = deviceKeys.some(k => hasExplicitCount(st, k));
  const anyParsedDevice = deviceKeys.some(k => pc[k] !== null && pc[k] !== undefined);
  const sizingWarnings = [];

  const resolveDeviceCount = (key) => {
    if (hasExplicitCount(st, key)) {
      const rawN = Number(st[key]);
      if (rawN < 0) {
        sizingWarnings.push(`Invalid negative count for ${key} (${rawN}) — clamped to 0.`);
      }
      return Math.max(0, Math.round(rawN));
    }
    if (pc[key] !== null && pc[key] !== undefined) return Math.max(0, Math.round(Number(pc[key])));
    if (anyStructuredDevice || anyParsedDevice) return 0;
    return Math.max(0, Math.round(Number(def[key]) || 0));
  };

  const meters = resolveDeviceCount('meters');
  const inverters = resolveDeviceCount('inverters');
  const sensors = resolveDeviceCount('sensors');
  const plcs = resolveDeviceCount('plcs');
  const auxUnits = resolveDeviceCount('auxUnits');
  const totalDevices = meters + inverters + sensors + plcs + auxUnits;

  const zones = hasExplicitCount(st, 'zones')
    ? Math.max(1, Math.round(Number(st.zones)))
    : (pc.zones !== null && pc.zones !== undefined)
      ? Math.max(1, Math.round(Number(pc.zones)))
      : Math.max(1, Math.round(Number(def.zones) || 1));

  let rawTotalTags;
  if (hasExplicitCount(st, 'targetTags')) {
    rawTotalTags = Math.round(Number(st.targetTags));
  } else if (pc.targetTags !== null && pc.targetTags !== undefined) {
    rawTotalTags = Math.round(Number(pc.targetTags));
  } else if (anyStructuredDevice || anyParsedDevice) {
    rawTotalTags =
      meters * nominalTagsPerGroup('meters', template) +
      inverters * nominalTagsPerGroup('inverters', template) +
      sensors * nominalTagsPerGroup('sensors', template) +
      plcs * nominalTagsPerGroup('plcs', template) +
      auxUnits * nominalTagsPerGroup('auxUnits', template);
  } else {
    rawTotalTags = Math.round(Number(def.targetTags) || 120);
  }

  let totalTags = rawTotalTags;
  if (rawTotalTags < 0) {
    sizingWarnings.push(`Invalid negative targetTags (${rawTotalTags}) — clamped to 0.`);
    totalTags = 0;
  } else if (rawTotalTags > MAX_TARGET_TAGS) {
    sizingWarnings.push(
      `Requested ${rawTotalTags.toLocaleString()} tags exceeds maximum supported capacity (${MAX_TARGET_TAGS.toLocaleString()}) — clamped to ${MAX_TARGET_TAGS.toLocaleString()}.`
    );
    totalTags = MAX_TARGET_TAGS;
  }

  // Preserve per-subgroup unspecified controller evidence; also catch structured.plcs > 0 with no text match
  const unspecifiedControllerSubgroups = [...(parsedBase.unspecifiedControllerSubgroups || [])];
  if (
    plcs > 0 &&
    unspecifiedControllerSubgroups.length === 0 &&
    (parsedBase.parsedCounts?.plcs || 0) === 0 &&
    !KNOWN_PLC_MODEL_RE.test(String(projectSpec.requirementsText || '')) &&
    !KNOWN_RTU_MODEL_RE.test(String(projectSpec.requirementsText || ''))
  ) {
    unspecifiedControllerSubgroups.push({
      subgroup: 'PLC/RTU',
      count: plcs,
      phrase: `${plcs} PLC/RTU (structured count)`,
    });
  }
  const plcModelUnspecified = unspecifiedControllerSubgroups.length > 0;

  // If the engineer explicitly set structured.targetTags, that resolves a text arithmetic conflict
  const tagArithmeticConflict = hasExplicitCount(st, 'targetTags')
    ? null
    : (parsedBase.tagArithmeticConflict || null);

  const parsed = {
    ...parsedBase,
    plcModelUnspecified,
    unspecifiedControllerSubgroups,
    tagArithmeticConflict,
    warnings: [...(parsedBase.warnings || []), ...sizingWarnings],
  };

  const counts = {
    meters,
    inverters,
    sensors,
    plcs,
    auxUnits,
    totalDevices,
    totalTags,
    zones,
  };

  const projectId = projectSpec.id || `prj_${deterministicHex16(projectSpec.name || template.id).slice(0, 8)}`;
  const siteId = projectSpec.siteId || `site-${projectId}`;
  const name = String(projectSpec.name || parsedBase.extractedEntities?.projectName || `${template.name} Proposal`).trim();
  const clientName = String(projectSpec.clientName || parsedBase.extractedEntities?.clientName || '').trim();
  const location = String(projectSpec.location || parsedBase.extractedEntities?.location || template.regionDefault || 'Dhaka, Bangladesh').trim();

  const fleetBreakdown = buildFleetBreakdown(counts, template, parsed.detectedProtocols);
  const synthesizedTagCatalog = buildSynthesizedTagCatalog(projectId, siteId, fleetBreakdown, totalDevices, totalTags, {
    sites: normalizedSites,
    dataClass,
    zones,
    plcModelUnspecified,
    hasQuarantine: (parsed.unknownDevices?.length || 0) > 0 || (parsed.unsupportedRequests?.length || 0) > 0,
    quarantineUnknownAll: (parsed.unknownDevices?.length || 0) > 0,
    unknownTagCount: (parsed.unknownDevices?.length || 0) * 2,
    customTags: Array.isArray(projectSpec.customTags) ? projectSpec.customTags : [],
  });
  const siteBlueprint = buildSiteBlueprint(
    { ...projectSpec, id: projectId, siteId, name, clientName, location },
    template,
    counts,
    fleetBreakdown,
    synthesizedTagCatalog.sitePrefix
  );

  // If mixed multi-site sub-sites are configured, ensure each sub-site has a unique stable asset ID & pointUid
  if (normalizedSites && normalizedSites.length > 1) {
    normalizedSites.forEach((sub, idx) => {
      const subAssetId = `SITE-${String(idx + 1).padStart(2, '0')}-MTR`;
      if (!siteBlueprint.assets[subAssetId]) {
        siteBlueprint.assets[subAssetId] = {
          kind: 'incomer',
          assetClass: 'meter',
          name: sub.displayName || sub.name,
          model: sub.model || 'Schneider PM3200',
          uid: makePointUid(`${projectId}:subsite:${sub.id}:asset:${subAssetId}`),
          siteId: sub.id,
          subSiteId: sub.id,
          subSiteName: sub.name,
          ratedKw: Math.round(siteBlueprint.contractedMdKw / normalizedSites.length),
          kw: +(Math.round((siteBlueprint.contractedMdKw * 0.55) / normalizedSites.length)).toFixed(1),
          primaryMetric: 'Active Power',
          primaryVal: +(Math.round((siteBlueprint.contractedMdKw * 0.55) / normalizedSites.length)).toFixed(1),
          primaryUnit: 'kW',
          quality: 'GOOD',
          tagSeq: 100 + idx,
          bus: `Modbus TCP 10.60.${idx + 1}.10:502 (SIM)`,
          protocol: 'Modbus TCP',
          breaker: 'CLOSED',
          accessPolicy: 'READ_ONLY',
          billingProtected: true,
          sld: { x: 80 + (idx % 4) * 175, y: 235 },
          pos3d: [-6 + (idx % 4) * 4, 0, 3.2],
        };
      }
    });
  }
  const commPreview = buildCommPreview(fleetBreakdown, template, parsed, counts);
  const engineerReview = buildEngineerReview(
    { ...projectSpec, id: projectId, siteId, name, clientName, location },
    template,
    counts,
    parsed,
    commPreview,
    sizingWarnings
  );

  // Sanitize trends to guarantee ISA-101 compliance (ZERO red colors)
  const trends = (template.trends || []).map((tr, idx) => {
    const safeColor = tr.color && !FORBIDDEN_RED_RE.test(tr.color)
      ? tr.color
      : SAFE_TREND_PALETTE[idx % SAFE_TREND_PALETTE.length];
    return { ...tr, color: safeColor };
  });

  const sectorBindings = EXPLICIT_SECTOR_KPI_BINDINGS[template.id] || {};
  const kpis = (template.kpis || []).map(k => ({
    ...k,
    sources: Array.isArray(k.sources)
      ? k.sources.map(s => ({ ...s }))
      : (Array.isArray(sectorBindings[k.key]) ? sectorBindings[k.key].map(s => ({ ...s })) : []),
  }));
  const alarms = (template.alarms || []).map(a => ({ ...a, sop: Array.isArray(a.sop) ? [...a.sop] : [] }));
  const reports = (template.reports || []).map(r => ({ ...r }));

  return {
    projectId,
    siteId,
    name,
    clientName,
    location,
    templateId: template.id,
    variantId,
    deploymentMode,
    dataClass,
    sites: normalizedSites,
    replaySliceId: projectSpec.replaySliceId || null,
    expectedResults: projectSpec.expectedResults || null,
    template,
    diagramArchetype: template.diagramArchetype,
    counts,
    omittedGroups: siteBlueprint.omittedGroups,
    supervisedSimWritePoints: siteBlueprint.supervisedSimWritePoints,
    parsedRequirements: parsed,
    extractedEntities: parsed.extractedEntities || {},
    fleetBreakdown,
    synthesizedTagCatalog,
    siteBlueprint,
    engineerReview,
    commPreview,
    kpis,
    alarms,
    trends,
    reports,
    workspaceState: projectSpec.workspaceState || null,
    createdAt: projectSpec.createdAt || new Date().toISOString(),
    updatedAt: projectSpec.updatedAt || new Date().toISOString(),
    governanceTag: GOVERNANCE_TAG_CANONICAL,
  };
}
