// Pure Domain Engine for AI Plant Auto-Builder (modules/plant-orchestrator).
// STRICTLY PURE: zero I/O, zero DB, zero network, zero external dependencies.
// Purely data-driven from catalog metadata & project comm mappings — zero hardcoded plant names.

export const DEFAULT_ISA_PROFILE = 'ISA-101-HIGH-PERF';

export const ISA_ZONES = Object.freeze([
  Object.freeze({
    id: 'ground',
    name: 'Ground Process Floor',
    level: 0,
    elevation3d: 0,
    visible: true,
    locked: false,
    zoneType: 'process',
  }),
  Object.freeze({
    id: 'mezzanine',
    name: 'Mezzanine Electrical & Control',
    level: 1,
    elevation3d: 4.5,
    visible: true,
    locked: false,
    zoneType: 'electrical',
  }),
  Object.freeze({
    id: 'rooftop',
    name: 'Rooftop Utilities & Generation',
    level: 2,
    elevation3d: 9.0,
    visible: true,
    locked: false,
    zoneType: 'utilities',
  }),
]);

export const ZONE_BY_ID = Object.freeze(
  Object.fromEntries(ISA_ZONES.map((z) => [z.id, z]))
);

const NUMERIC_TYPES = new Set([
  'number',
  'numeric',
  'float',
  'float32',
  'float64',
  'double',
  'int',
  'int16',
  'int32',
  'uint16',
  'uint32',
  'integer',
  'analog',
  'real',
]);

const BOOLEAN_TYPES = new Set([
  'bool',
  'boolean',
  'bit',
  'coil',
  'discrete',
  'digital',
  'binary',
]);

const ROOFTOP_HINTS = [
  'solar',
  'photovoltaic',
  'pv',
  'hvac',
  'ahu',
  'rooftop',
  'cooling_tower',
  'cooling-tower',
  'cooling tower',
  'exhaust',
  'weather',
  'wind',
  'condenser',
  'air_handling',
  'air-handling',
];

const MEZZANINE_HINTS = [
  'switchgear',
  'transformer',
  'meter',
  'power_meter',
  'power-meter',
  'energy_meter',
  'energy-meter',
  'mcc',
  'breaker',
  'substation',
  'ups',
  'panel',
  'cabinet',
  'busbar',
  'distribution',
  'plc',
  'rtu',
  'relay',
  'electrical',
];

const PROCESS_STAGE_ORDER = [
  { stage: 0, tokens: ['source', 'intake', 'raw', 'feed_tank', 'supply', 'storage', 'tank', 'silo', 'vessel', 'basin', 'reservoir'] },
  { stage: 1, tokens: ['pump', 'compressor', 'blower', 'fan', 'feeder', 'booster'] },
  { stage: 2, tokens: ['valve', 'damper', 'actuator', 'regulator', 'choke'] },
  { stage: 3, tokens: ['heater', 'boiler', 'chiller', 'exchanger', 'reactor', 'mixer', 'filter', 'separator', 'motor', 'vfd', 'drive', 'conveyor', 'crusher'] },
  { stage: 4, tokens: ['product', 'outlet', 'discharge', 'treated', 'finished', 'effluent', 'destination'] },
];

const DEFAULT_2D_SIZE = Object.freeze({ w: 120, h: 90 });
const DEFAULT_3D_FOOTPRINT = Object.freeze({ w: 2.2, h: 2.4, d: 2.2 });

// Unified 2D <-> 3D coordinate projection matching Design Studio UI (40px = 1m, center = (500, 320))
export const WORLD_SCALE_PX_PER_M = 40;
export const CANVAS_CENTER_2D_X = 500;
export const CANVAS_CENTER_2D_Y = 320;

// ---------------------------------------------------------------------------
// Generic String / Token / Number Helpers
// ---------------------------------------------------------------------------

function isFiniteNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function toFiniteNumber(v, fallback) {
  if (v === null || v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeText(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase();
}

function normalizeIdentifier(value) {
  return normalizeText(value)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function tokenize(value) {
  if (Array.isArray(value)) {
    const out = [];
    for (const item of value) {
      out.push(...tokenize(item));
    }
    return [...new Set(out)];
  }
  const str = String(value ?? '')
    // Split camelCase / PascalCase boundaries (e.g. "solarInverter" -> "solar Inverter")
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase();
  const tokens = str.split(/[^a-z0-9]+/).filter((t) => t.length >= 2);
  return [...new Set(tokens)];
}

function getTagKey(mapping) {
  if (!mapping || typeof mapping !== 'object') return '';
  return String(mapping.tag ?? mapping.tagKey ?? mapping.name ?? '').trim();
}

function getComponentId(comp) {
  if (!comp || typeof comp !== 'object') return '';
  return String(comp.id ?? comp.componentId ?? '').trim();
}

function isWritableMapping(mapping) {
  if (!mapping || typeof mapping !== 'object') return false;
  const access = normalizeText(mapping.access);
  return (
    mapping.writeEnabled === true ||
    mapping.writable === true ||
    access === 'write' ||
    access === 'read-write' ||
    access === 'rw'
  );
}

function classifyDataType(rawType) {
  const t = normalizeText(rawType);
  if (!t) return 'unknown';
  if (BOOLEAN_TYPES.has(t)) return 'boolean';
  if (NUMERIC_TYPES.has(t)) return 'numeric';
  if (t === 'string' || t === 'text' || t === 'ascii') return 'string';
  return t;
}

function sanitizeIdFragment(raw, fallback = 'item') {
  const cleaned = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || fallback;
}

function shortDeterministicScope(seed) {
  const raw = String(seed ?? '').trim();
  if (!raw) return 'sc';
  let h = 0x811c9dc5;
  for (let i = 0; i < raw.length; i++) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  const hash36 = (h >>> 0).toString(36).slice(0, 6);
  const prefix = sanitizeIdFragment(raw, 'sc').slice(0, 12);
  return `${prefix}_${hash36}`;
}

function roundCoord(val) {
  return Math.round(Number(val) * 100) / 100;
}

// ---------------------------------------------------------------------------
// Reference Topology Parsers (Process Flow Text & Simplified DEXPI XML)
// ---------------------------------------------------------------------------

/**
 * Parse single-line or multi-line process flow text such as:
 *   "Tank-1 -> Pump-1 -> Valve-1 -> Tank-2"
 *   "Raw Tank -[water]-> Feed Pump => Control Valve"
 *   "Switchgear-1 -> Motor-1, Motor-2"
 *
 * @param {string} text
 * @returns {{ nodes: string[], edges: Array<{ from: string, to: string, medium: string, lineType: string, label: string, source: string }>, warnings: string[] }}
 */
export function parseProcessFlowText(text) {
  const nodes = [];
  const nodeSet = new Set();
  const edges = [];
  const edgeKeys = new Set();
  const warnings = [];

  if (typeof text !== 'string' || !text.trim()) {
    return { nodes, edges, warnings };
  }

  const addNode = (name) => {
    const clean = String(name || '').trim();
    if (!clean) return;
    if (!nodeSet.has(clean)) {
      nodeSet.add(clean);
      nodes.push(clean);
    }
  };

  // Split by newlines or semicolons
  const rawLines = text
    .replace(/\r\n/g, '\n')
    .split(/[\n;]+/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#') && !line.startsWith('//'));

  // Tokenizes labeled arrows like `-[water]->`, `--(steam)-->`, `->`, `-->`, `=>`, `==>`, `→`, `⟶`
  const arrowRegex = /\s*(?:--?\[([^\]]*)\]--?>|--?\(([^)]*)\)--?>|--?>|==?>|→|⟶)\s*/g;

  for (let lineIdx = 0; lineIdx < rawLines.length; lineIdx++) {
    let line = rawLines[lineIdx];
    let defaultMedium = 'process';

    // Optional medium prefix: "[water] A -> B" or "power: A -> B"
    const bracketPrefix = line.match(/^\[([a-zA-Z0-9_\-/\s]+)\]\s+(.+)$/);
    if (bracketPrefix) {
      defaultMedium = normalizeText(bracketPrefix[1]) || 'process';
      line = bracketPrefix[2].trim();
    } else {
      const colonPrefix = line.match(/^([a-zA-Z][a-zA-Z0-9_-]{1,20})\s*:\s*(.+)$/);
      if (colonPrefix && /(?:->|=>|→|⟶)/.test(colonPrefix[2])) {
        defaultMedium = normalizeText(colonPrefix[1]) || 'process';
        line = colonPrefix[2].trim();
      }
    }

    const segments = [];
    const arrowLabels = [];
    let lastIndex = 0;
    arrowRegex.lastIndex = 0;
    let m;
    while ((m = arrowRegex.exec(line)) !== null) {
      segments.push(line.slice(lastIndex, m.index).trim());
      const inlineLabel = String(m[1] || m[2] || '').trim();
      arrowLabels.push(inlineLabel);
      lastIndex = m.index + m[0].length;
    }
    segments.push(line.slice(lastIndex).trim());

    if (segments.length < 2) {
      if (segments[0]) {
        addNode(segments[0]);
      }
      continue;
    }

    for (let i = 0; i < segments.length - 1; i++) {
      const fromGroup = segments[i]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const toGroup = segments[i + 1]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      if (fromGroup.length === 0 || toGroup.length === 0) {
        warnings.push(`Skipped incomplete process flow segment on line ${lineIdx + 1}: "${rawLines[lineIdx]}".`);
        continue;
      }

      const label = arrowLabels[i] || '';
      const medium = label ? normalizeText(label) : defaultMedium;
      const lineType = inferLineTypeFromMedium(medium);

      for (const fromName of fromGroup) {
        addNode(fromName);
        for (const toName of toGroup) {
          addNode(toName);
          if (normalizeIdentifier(fromName) === normalizeIdentifier(toName)) continue;
          const dedupeKey = `${normalizeIdentifier(fromName)}=>${normalizeIdentifier(toName)}:${medium}`;
          if (edgeKeys.has(dedupeKey)) continue;
          edgeKeys.add(dedupeKey);
          edges.push({
            from: fromName,
            to: toName,
            medium,
            lineType,
            label: label || (medium !== 'process' ? medium : ''),
            source: 'processFlowText',
          });
        }
      }
    }
  }

  return { nodes, edges, warnings };
}

function inferLineTypeFromMedium(medium) {
  const m = normalizeText(medium);
  if (/(power|electric|elec|bus|cable|mv|lv|hv|ac|dc|grid|feeder)/.test(m)) return 'conduit';
  if (/(signal|comm|data|control|modbus|opc|bus|4-20|analog|digital)/.test(m)) return 'signal';
  if (/(air|hvac|duct|vent|exhaust|gas_duct)/.test(m)) return 'duct';
  return 'pipe';
}

function parseXmlAttributes(attrString) {
  const attrs = {};
  if (!attrString) return attrs;
  const attrRegex = /([A-Za-z_][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = attrRegex.exec(attrString)) !== null) {
    const key = m[1];
    const value = (m[2] !== undefined ? m[2] : m[3] || '').trim();
    attrs[key] = value;
  }
  return attrs;
}

function getAttrCI(attrs, ...names) {
  if (!attrs || typeof attrs !== 'object') return '';
  for (const name of names) {
    if (attrs[name] !== undefined && attrs[name] !== '') return attrs[name];
  }
  const lowerEntries = Object.entries(attrs);
  for (const name of names) {
    const target = name.toLowerCase();
    const found = lowerEntries.find(([k]) => k.toLowerCase() === target);
    if (found && found[1] !== '') return found[1];
  }
  return '';
}

/**
 * Parse simplified DEXPI / Proteus XML (P&ID exchange format) without external XML dependencies.
 * Extracts <Equipment>, nested <Nozzle>, <Position><Location>, <PipingNetworkSegment>,
 * <Connection FromID="..." ToID="..."/>, and <ProcessConnection>.
 *
 * @param {string} xml
 * @returns {{ equipment: Array<Record<string, any>>, edges: Array<Record<string, any>>, nodes: string[], warnings: string[] }}
 */
export function parseDexpiXml(xml) {
  const equipment = [];
  const edges = [];
  const nodes = [];
  const warnings = [];

  if (typeof xml !== 'string' || !xml.trim()) {
    return { equipment, edges, nodes, warnings };
  }

  const trimmed = xml.trim();
  if (!trimmed.includes('<') || !trimmed.includes('>')) {
    warnings.push('DEXPI XML input did not contain valid XML tags.');
    return { equipment, edges, nodes, warnings };
  }

  // Strip XML comments
  const cleaned = trimmed.replace(/<!--[\s\S]*?-->/g, '');

  const equipmentById = new Map();
  const nozzleToEquipmentId = new Map();
  const nodeSet = new Set();

  const registerNodeName = (name) => {
    const clean = String(name || '').trim();
    if (clean && !nodeSet.has(clean)) {
      nodeSet.add(clean);
      nodes.push(clean);
    }
  };

  // 1. Parse <Equipment ...>...</Equipment> and self-closing <Equipment .../>
  const equipmentRegex = /<Equipment\b([^>]*?)(?:\/>|>([\s\S]*?)<\/Equipment>)/gi;
  let eqMatch;
  while ((eqMatch = equipmentRegex.exec(cleaned)) !== null) {
    const attrs = parseXmlAttributes(eqMatch[1]);
    const inner = eqMatch[2] || '';

    const id = getAttrCI(attrs, 'ID', 'id', 'EquipmentID') || `eq_${equipment.length + 1}`;
    const tagName = getAttrCI(attrs, 'TagName', 'Tag', 'ComponentName', 'Name') || id;
    const componentClass = getAttrCI(attrs, 'ComponentClass', 'Class', 'Type', 'ComponentClassURI');

    // Parse optional nested <GenericAttribute Name="..." Value="..."/>
    const genericAttributes = {};
    const gaRegex = /<GenericAttribute\b([^>]*?)\/?>/gi;
    let gaMatch;
    while ((gaMatch = gaRegex.exec(inner)) !== null) {
      const gaAttrs = parseXmlAttributes(gaMatch[1]);
      const k = getAttrCI(gaAttrs, 'Name');
      const v = getAttrCI(gaAttrs, 'Value');
      if (k) genericAttributes[k] = v;
    }

    // Parse optional <Location X="..." Y="..." Z="..."/>
    let position = null;
    const locMatch = inner.match(/<Location\b([^>]*?)\/?>/i);
    if (locMatch) {
      const locAttrs = parseXmlAttributes(locMatch[1]);
      const x = toFiniteNumber(getAttrCI(locAttrs, 'X'), NaN);
      const y = toFiniteNumber(getAttrCI(locAttrs, 'Y'), NaN);
      const z = toFiniteNumber(getAttrCI(locAttrs, 'Z'), 0);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        position = { x, y, z: Number.isFinite(z) ? z : 0 };
      }
    }

    // Parse nested <Nozzle ID="..." .../> so connections referencing nozzles map back to parent equipment
    const nozzles = [];
    const nozzleRegex = /<Nozzle\b([^>]*?)\/?>/gi;
    let nozMatch;
    while ((nozMatch = nozzleRegex.exec(inner)) !== null) {
      const nozAttrs = parseXmlAttributes(nozMatch[1]);
      const nozId = getAttrCI(nozAttrs, 'ID', 'id', 'TagName');
      if (nozId) {
        nozzles.push(nozId);
        nozzleToEquipmentId.set(nozId, id);
      }
    }

    const eqObj = {
      id,
      tagName,
      componentClass,
      genericAttributes,
      position,
      nozzles,
    };
    equipment.push(eqObj);
    equipmentById.set(id, eqObj);
    equipmentById.set(tagName, eqObj);
    registerNodeName(tagName);
  }

  const resolveEndpoint = (rawRef) => {
    const ref = String(rawRef || '').trim();
    if (!ref) return '';
    if (nozzleToEquipmentId.has(ref)) {
      const parentId = nozzleToEquipmentId.get(ref);
      const parent = equipmentById.get(parentId);
      return parent ? parent.tagName : parentId;
    }
    const eq = equipmentById.get(ref);
    return eq ? eq.tagName : ref;
  };

  const edgeKeys = new Set();
  const addDexpiEdge = ({ fromRaw, toRaw, fromPort, toPort, medium, label }) => {
    const from = resolveEndpoint(fromRaw);
    const to = resolveEndpoint(toRaw);
    if (!from || !to) return;
    if (normalizeIdentifier(from) === normalizeIdentifier(to)) return;
    registerNodeName(from);
    registerNodeName(to);
    const med = normalizeText(medium) || 'process';
    const key = `${normalizeIdentifier(from)}=>${normalizeIdentifier(to)}:${med}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push({
      from,
      to,
      fromPort: fromPort || undefined,
      toPort: toPort || undefined,
      medium: med,
      lineType: inferLineTypeFromMedium(med),
      label: label || (med !== 'process' ? med : ''),
      source: 'dexpiXml',
    });
  };

  // 2. Parse <PipingNetworkSegment ...>...</PipingNetworkSegment> and self-closing <PipingNetworkSegment .../>
  const segmentRegex = /<PipingNetworkSegment\b([^>]*?)(?:\/>|>([\s\S]*?)<\/PipingNetworkSegment>)/gi;
  let segMatch;
  while ((segMatch = segmentRegex.exec(cleaned)) !== null) {
    const attrs = parseXmlAttributes(segMatch[1]);
    const inner = segMatch[2] || '';
    const segLabel = getAttrCI(attrs, 'TagName', 'Name', 'ID');
    const segMedium = getAttrCI(attrs, 'Medium', 'Fluid', 'Service', 'LineClass') || 'process';

    // Direct FromID/ToID on segment element
    const directFrom = getAttrCI(attrs, 'FromID', 'From', 'SourceID', 'Source', 'FromEquipment');
    const directTo = getAttrCI(attrs, 'ToID', 'To', 'TargetID', 'Target', 'ToEquipment');
    if (directFrom && directTo) {
      addDexpiEdge({
        fromRaw: directFrom,
        toRaw: directTo,
        fromPort: getAttrCI(attrs, 'FromNode', 'FromPort'),
        toPort: getAttrCI(attrs, 'ToNode', 'ToPort'),
        medium: segMedium,
        label: segLabel,
      });
    }

    // Nested <Connection FromID="..." ToID="..." .../> inside segment
    const connRegex = /<Connection\b([^>]*?)\/?>/gi;
    let connMatch;
    while ((connMatch = connRegex.exec(inner)) !== null) {
      const cAttrs = parseXmlAttributes(connMatch[1]);
      const cFrom = getAttrCI(cAttrs, 'FromID', 'From', 'SourceID', 'Source');
      const cTo = getAttrCI(cAttrs, 'ToID', 'To', 'TargetID', 'Target');
      if (cFrom && cTo) {
        addDexpiEdge({
          fromRaw: cFrom,
          toRaw: cTo,
          fromPort: getAttrCI(cAttrs, 'FromNode', 'FromPort'),
          toPort: getAttrCI(cAttrs, 'ToNode', 'ToPort'),
          medium: getAttrCI(cAttrs, 'Medium', 'Service') || segMedium,
          label: getAttrCI(cAttrs, 'Label', 'TagName') || segLabel,
        });
      }
    }
  }

  // 3. Also support top-level <ProcessConnection .../> or <SignalLine .../>
  const extraConnRegex = /<(ProcessConnection|SignalLine|ElectricalConnection)\b([^>]*?)\/?>/gi;
  let extraMatch;
  while ((extraMatch = extraConnRegex.exec(cleaned)) !== null) {
    const tagType = extraMatch[1].toLowerCase();
    const attrs = parseXmlAttributes(extraMatch[2]);
    const fromRaw = getAttrCI(attrs, 'FromID', 'From', 'SourceID', 'Source');
    const toRaw = getAttrCI(attrs, 'ToID', 'To', 'TargetID', 'Target');
    if (fromRaw && toRaw) {
      const defaultMed = tagType.includes('signal')
        ? 'signal'
        : tagType.includes('electrical')
          ? 'power'
          : 'process';
      addDexpiEdge({
        fromRaw,
        toRaw,
        fromPort: getAttrCI(attrs, 'FromPort', 'FromNode'),
        toPort: getAttrCI(attrs, 'ToPort', 'ToNode'),
        medium: getAttrCI(attrs, 'Medium', 'Service') || defaultMed,
        label: getAttrCI(attrs, 'Label', 'TagName', 'ID'),
      });
    }
  }

  if (equipment.length === 0 && edges.length === 0) {
    warnings.push('DEXPI XML parsed cleanly but contained no <Equipment> or <PipingNetworkSegment> elements.');
  }

  return { equipment, edges, nodes, warnings };
}

/**
 * Combine all optional reference inputs (`processFlowText`, `processFlowEdges`, `dexpiXml`)
 * into a single normalized topology.
 *
 * @param {Record<string, any>} [references={}]
 */
export function parseReferenceTopology(references = {}) {
  const refs = references && typeof references === 'object' ? references : {};
  const nodes = [];
  const nodeSet = new Set();
  const edges = [];
  const edgeKeys = new Set();
  const equipment = [];
  const sources = [];
  const warnings = [];

  const addNode = (name) => {
    const clean = String(name || '').trim();
    if (clean && !nodeSet.has(clean)) {
      nodeSet.add(clean);
      nodes.push(clean);
    }
  };

  const addEdge = (edge) => {
    const from = String(edge?.from ?? edge?.fromNodeId ?? edge?.source ?? '').trim();
    const to = String(edge?.to ?? edge?.toNodeId ?? edge?.target ?? '').trim();
    if (!from || !to) return;
    if (normalizeIdentifier(from) === normalizeIdentifier(to)) return;
    addNode(from);
    addNode(to);
    const medium = normalizeText(edge?.medium) || 'process';
    const key = `${normalizeIdentifier(from)}=>${normalizeIdentifier(to)}:${medium}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push({
      from,
      to,
      fromPort: edge?.fromPort || undefined,
      toPort: edge?.toPort || undefined,
      medium,
      lineType: edge?.lineType || inferLineTypeFromMedium(medium),
      label: String(edge?.label ?? '').trim(),
      source: edge?.source || 'processFlowEdges',
    });
  };

  // 1. Explicit processFlowEdges array
  if (Array.isArray(refs.processFlowEdges) && refs.processFlowEdges.length > 0) {
    sources.push('processFlowEdges');
    for (const e of refs.processFlowEdges) {
      addEdge({ ...e, source: 'processFlowEdges' });
    }
  }

  // 2. Process flow text
  if (typeof refs.processFlowText === 'string' && refs.processFlowText.trim()) {
    sources.push('processFlowText');
    const parsedFlow = parseProcessFlowText(refs.processFlowText);
    for (const n of parsedFlow.nodes) addNode(n);
    for (const e of parsedFlow.edges) addEdge(e);
    warnings.push(...parsedFlow.warnings);
  }

  // 3. DEXPI XML
  if (typeof refs.dexpiXml === 'string' && refs.dexpiXml.trim()) {
    sources.push('dexpiXml');
    const parsedDexpi = parseDexpiXml(refs.dexpiXml);
    equipment.push(...parsedDexpi.equipment);
    for (const n of parsedDexpi.nodes) addNode(n);
    for (const e of parsedDexpi.edges) addEdge(e);
    warnings.push(...parsedDexpi.warnings);
  }

  return {
    nodes,
    edges,
    equipment,
    sources,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Data-Driven Catalog Scoring & Device-to-Component Matching
// ---------------------------------------------------------------------------

function extractContractPatterns(contract) {
  if (!contract || typeof contract !== 'object') return [];
  const raw = [
    ...(Array.isArray(contract.matchPatterns) ? contract.matchPatterns : []),
    ...(Array.isArray(contract.patterns) ? contract.patterns : []),
    ...(Array.isArray(contract.tagPatterns) ? contract.tagPatterns : []),
    ...(Array.isArray(contract.keywords) ? contract.keywords : []),
  ];
  return raw
    .map((p) => String(p ?? '').trim())
    .filter(Boolean);
}

function globMatchLinear(pat, str) {
  let pi = 0;
  let si = 0;
  let starIdx = -1;
  let matchIdx = 0;
  while (si < str.length) {
    if (pi < pat.length && (pat[pi] === '?' || pat[pi] === str[si])) {
      pi++;
      si++;
    } else if (pi < pat.length && pat[pi] === '*') {
      starIdx = pi;
      matchIdx = si;
      pi++;
    } else if (starIdx !== -1) {
      pi = starIdx + 1;
      matchIdx++;
      si = matchIdx;
    } else {
      return false;
    }
  }
  while (pi < pat.length && pat[pi] === '*') {
    pi++;
  }
  return pi === pat.length;
}

function matchesPattern(targetText, rawPattern) {
  if (!targetText || !rawPattern) return false;
  const pattern = String(rawPattern).trim();
  if (!pattern || pattern.length > 160) return false;
  if (pattern === '*') return true;

  let body = pattern;
  let isSlashPattern = false;
  if (body.startsWith('/') && body.lastIndexOf('/') > 0) {
    const lastSlash = body.lastIndexOf('/');
    const flags = body.slice(lastSlash + 1);
    if (/^[gimsuy]*$/i.test(flags)) {
      body = body.slice(1, lastSlash);
      isSlashPattern = true;
    }
  }
  if (!body) return false;

  const normTarget = normalizeText(targetText);
  if (!isSlashPattern && !/[*?|^$]/.test(body)) {
    return normTarget.includes(normalizeText(body));
  }

  const alternatives = body.split('|');
  for (let alt of alternatives) {
    alt = alt.trim();
    if (!alt) continue;
    let anchoredStart = false;
    let anchoredEnd = false;
    if (alt.startsWith('^')) {
      anchoredStart = true;
      alt = alt.slice(1);
    }
    if (alt.endsWith('$')) {
      anchoredEnd = true;
      alt = alt.slice(0, -1);
    }
    let glob = alt.toLowerCase();
    if (isSlashPattern) {
      glob = glob.replace(/\\\./g, '.').replace(/\.\*/g, '*').replace(/\.\+/g, '?*');
    }
    let collapsed = '';
    for (let i = 0; i < glob.length; i++) {
      if (glob[i] === '*' && collapsed.endsWith('*')) continue;
      collapsed += glob[i];
    }
    const effective = `${anchoredStart || collapsed.startsWith('*') ? '' : '*'}${collapsed}${anchoredEnd || collapsed.endsWith('*') ? '' : '*'}`;
    if (globMatchLinear(effective, normTarget)) {
      return true;
    }
  }
  return false;
}

function getComponentKeywords(comp) {
  const kw = [];
  const rawLists = [comp?.keywords, comp?.aliases, comp?.tags];
  for (const list of rawLists) {
    if (Array.isArray(list)) {
      for (const item of list) {
        const s = normalizeText(item);
        if (s) kw.push(s);
      }
    } else if (typeof list === 'string') {
      for (const part of list.split(/[,;]+/)) {
        const s = normalizeText(part);
        if (s) kw.push(s);
      }
    }
  }
  return [...new Set(kw)];
}

/**
 * Score a candidate component from `componentsCatalog` against a project device and its tags.
 * Purely data-driven from catalog metadata (`isaRole`, `keywords`, `categoryName`, `tagContracts`).
 */
export function scoreComponentForDevice(component, device, deviceMappings = [], dexpiEquipment = null) {
  if (!component || !device) {
    return { score: 0, matchedContracts: 0, reasons: [] };
  }

  const reasons = [];
  let score = 0;

  const deviceTextParts = [
    device.name,
    device.type,
    device.deviceType,
    device.category,
    device.role,
    device.isaRole,
    device.model,
    device.manufacturer,
    device.description,
    device.id,
    dexpiEquipment?.componentClass,
    dexpiEquipment?.tagName,
  ].filter(Boolean);

  const deviceFullText = normalizeText(deviceTextParts.join(' '));
  const deviceTokens = new Set(tokenize(deviceTextParts));
  const deviceTagTexts = deviceMappings.map((m) =>
    normalizeText([getTagKey(m), m?.description, m?.label, m?.unit].filter(Boolean).join(' '))
  );

  // 1. ISA Role / Equipment Class / DEXPI Class match
  const roleFields = [
    component.isaRole,
    component.isaType,
    component.equipmentClass,
    component.dexpiClass,
  ].filter(Boolean);

  for (const roleVal of roleFields) {
    const normRole = normalizeIdentifier(roleVal);
    if (!normRole) continue;
    if (deviceFullText.includes(normRole)) {
      score += 32;
      reasons.push(`isaRole:${normRole}`);
    } else {
      const roleTokens = tokenize(roleVal);
      const hits = roleTokens.filter((t) => deviceTokens.has(t));
      if (hits.length > 0) {
        const ratio = hits.length / roleTokens.length;
        const pts = Math.round(24 * ratio);
        score += pts;
        reasons.push(`isaRoleTokens:${hits.join('+')}`);
      }
    }
  }

  // 2. Keywords / Aliases match
  const keywords = getComponentKeywords(component);
  let keywordHits = 0;
  for (const kw of keywords) {
    const normKw = normalizeIdentifier(kw);
    if (!normKw) continue;
    if (deviceTokens.has(normKw)) {
      score += 18;
      keywordHits++;
      reasons.push(`keyword:${normKw}`);
    } else if (normKw.includes(' ') && deviceFullText.includes(normKw)) {
      score += 24;
      keywordHits++;
      reasons.push(`keywordPhrase:${normKw}`);
    } else if (normKw.length >= 4 && deviceFullText.includes(normKw)) {
      score += 11;
      keywordHits++;
      reasons.push(`keywordSub:${normKw}`);
    }
  }

  // 3. Category & Component Name match
  const catText = [component.categoryName, component.category, component.group].filter(Boolean);
  const catTokens = tokenize(catText);
  for (const ct of catTokens) {
    if (deviceTokens.has(ct)) {
      score += 12;
      reasons.push(`category:${ct}`);
    }
  }

  const nameTokens = tokenize([component.name, component.label, component.title, component.slug].filter(Boolean));
  let nameHitCount = 0;
  for (const nt of nameTokens) {
    if (deviceTokens.has(nt)) {
      nameHitCount++;
      score += 14;
      reasons.push(`name:${nt}`);
    }
  }
  // Multi-word exact name phrase bonus (e.g. "solar inverter" vs generic "inverter")
  if (nameTokens.length >= 2 && nameHitCount === nameTokens.length) {
    score += 16;
    reasons.push('exactNameTokens');
  }

  // 4. Tag contract pattern match against device's real tags
  const contracts = Array.isArray(component.tagContracts) ? component.tagContracts : [];
  let matchedContracts = 0;
  if (contracts.length > 0 && deviceTagTexts.length > 0) {
    for (const contract of contracts) {
      const patterns = extractContractPatterns(contract);
      if (patterns.length === 0) continue;
      const hit = deviceTagTexts.some((txt) => patterns.some((p) => p !== '*' && matchesPattern(txt, p)));
      if (hit) {
        matchedContracts++;
      }
    }
    if (matchedContracts > 0) {
      const contractScore = Math.min(28, matchedContracts * 7);
      score += contractScore;
      reasons.push(`tagContracts:${matchedContracts}/${contracts.length}`);
    }
  }

  // 5. Optional protocol hint bonus from catalog metadata
  if (Array.isArray(component.protocols) && device.protocol) {
    const devProto = normalizeText(device.protocol);
    if (component.protocols.some((p) => normalizeText(p) === devProto)) {
      score += 4;
      reasons.push(`protocol:${devProto}`);
    }
  }

  // Slight specificity bonus if both metadata AND tag contracts align
  if ((keywordHits > 0 || nameHitCount > 0) && matchedContracts > 0) {
    score += 5;
  }

  return {
    score,
    matchedContracts,
    contractRatio: contracts.length > 0 ? matchedContracts / contracts.length : 0,
    reasons,
  };
}

/**
 * Find the best matching component in `componentsCatalog` for a device.
 */
export function matchDeviceToComponent(device, deviceMappings, componentsCatalog, dexpiEquipment = null) {
  if (!Array.isArray(componentsCatalog) || componentsCatalog.length === 0) {
    return null;
  }

  let best = null;
  for (const comp of componentsCatalog) {
    const compId = getComponentId(comp);
    if (!compId) continue;
    const evaluation = scoreComponentForDevice(comp, device, deviceMappings, dexpiEquipment);
    if (evaluation.score <= 0) continue;

    if (
      !best ||
      evaluation.score > best.score ||
      (evaluation.score === best.score && evaluation.contractRatio > best.contractRatio) ||
      (evaluation.score === best.score && evaluation.contractRatio === best.contractRatio && compId.localeCompare(best.componentId) < 0)
    ) {
      best = {
        component: comp,
        componentId: compId,
        ...evaluation,
      };
    }
  }

  return best;
}

// ---------------------------------------------------------------------------
// ISA-95 Zone Inference & Auto-Layout Solver (Zero-Overlap 2D + 3D)
// ---------------------------------------------------------------------------

function normalizeZoneId(rawZone) {
  const z = normalizeText(rawZone);
  if (!z) return null;
  if (z === 'ground' || z === 'floor' || z === 'process' || z === 'level0' || z === 'level-0') return 'ground';
  if (z === 'mezzanine' || z === 'electrical' || z === 'control' || z === 'level1' || z === 'level-1') return 'mezzanine';
  if (z === 'rooftop' || z === 'roof' || z === 'utilities' || z === 'generation' || z === 'level2' || z === 'level-2') return 'rooftop';
  return null;
}

function lookupFloorPlanZone(device, floorPlanZones) {
  if (!floorPlanZones || typeof floorPlanZones !== 'object') return null;

  const devId = String(device?.id ?? '').trim();
  const devName = normalizeIdentifier(device?.name ?? '');

  // Format A: { deviceZoneMap: { [deviceIdOrName]: 'ground' | 'mezzanine' | 'rooftop' } }
  if (floorPlanZones.deviceZoneMap && typeof floorPlanZones.deviceZoneMap === 'object') {
    for (const [key, zoneVal] of Object.entries(floorPlanZones.deviceZoneMap)) {
      if (key === devId || normalizeIdentifier(key) === devName) {
        const z = normalizeZoneId(zoneVal);
        if (z) return z;
      }
    }
  }

  // Format B: Array of zone specs [{ id/layer: 'rooftop', devices: ['dev1', 'Solar Inverter'] }]
  if (Array.isArray(floorPlanZones)) {
    for (const entry of floorPlanZones) {
      if (!entry || typeof entry !== 'object') continue;
      const z = normalizeZoneId(entry.layer ?? entry.zone ?? entry.id);
      if (!z || !Array.isArray(entry.devices)) continue;
      const hit = entry.devices.some((d) => String(d).trim() === devId || normalizeIdentifier(d) === devName);
      if (hit) return z;
    }
  }

  // Format C: { ground: { devices: [...] }, mezzanine: { devices: [...] }, rooftop: { devices: [...] } }
  for (const zoneId of ['ground', 'mezzanine', 'rooftop']) {
    const spec = floorPlanZones[zoneId];
    if (spec && Array.isArray(spec.devices)) {
      const hit = spec.devices.some((d) => String(d).trim() === devId || normalizeIdentifier(d) === devName);
      if (hit) return zoneId;
    }
  }

  return null;
}

/**
 * Infer ISA-95 functional zone (`ground` | `mezzanine` | `rooftop`) from floorPlanZones,
 * catalog metadata, and device/component tokens.
 */
export function inferEquipmentZone(device, component, floorPlanZones = null) {
  const explicit = lookupFloorPlanZone(device, floorPlanZones);
  if (explicit) return explicit;

  const fromDevice = normalizeZoneId(device?.zone ?? device?.layer);
  if (fromDevice) return fromDevice;

  const fromCatalog = normalizeZoneId(
    component?.zone ?? component?.defaultZone ?? component?.layer ?? component?.defaultLayer
  );
  if (fromCatalog) return fromCatalog;

  const combinedText = normalizeText([
    component?.isaRole,
    component?.categoryName,
    component?.category,
    component?.name,
    ...(getComponentKeywords(component)),
    device?.type,
    device?.deviceType,
    device?.category,
    device?.name,
  ].filter(Boolean).join(' '));

  const combinedTokens = new Set(tokenize(combinedText));

  // Check rooftop first so e.g. "solar inverter" routes to rooftop rather than electrical mezzanine
  for (const hint of ROOFTOP_HINTS) {
    if (hint.includes(' ') || hint.includes('_') || hint.includes('-')) {
      if (combinedText.includes(hint.replace(/[_-]/g, ' ')) || combinedText.includes(hint)) {
        return 'rooftop';
      }
    } else if (combinedTokens.has(hint)) {
      return 'rooftop';
    }
  }

  for (const hint of MEZZANINE_HINTS) {
    if (hint.includes(' ') || hint.includes('_') || hint.includes('-')) {
      if (combinedText.includes(hint.replace(/[_-]/g, ' ')) || combinedText.includes(hint)) {
        return 'mezzanine';
      }
    } else if (combinedTokens.has(hint)) {
      return 'mezzanine';
    }
  }

  return 'ground';
}

function getComponentSize2d(component) {
  const src = component?.size2d ?? component?.defaultSize2d ?? component?.dimensions?.size2d ?? component?.bounds2d;
  const w = toFiniteNumber(src?.w ?? src?.width ?? component?.defaultWidth, DEFAULT_2D_SIZE.w);
  const h = toFiniteNumber(src?.h ?? src?.height ?? component?.defaultHeight, DEFAULT_2D_SIZE.h);
  return {
    w: Math.max(48, Math.min(400, w)),
    h: Math.max(40, Math.min(320, h)),
  };
}

function getComponentSize3d(component) {
  const src = component?.size3d ?? component?.defaultSize3d ?? component?.dimensions?.size3d ?? component?.bounds3d;
  const w = toFiniteNumber(src?.w ?? src?.width ?? src?.x, DEFAULT_3D_FOOTPRINT.w);
  const h = toFiniteNumber(src?.h ?? src?.height ?? src?.y, DEFAULT_3D_FOOTPRINT.h);
  const d = toFiniteNumber(src?.d ?? src?.depth ?? src?.z, DEFAULT_3D_FOOTPRINT.d);
  return {
    w: Math.max(0.8, Math.min(12, w)),
    h: Math.max(0.8, Math.min(3.4, h)),
    d: Math.max(0.8, Math.min(12, d)),
  };
}

function inferProcessStage(device, component) {
  const combinedTokens = new Set(tokenize([
    component?.isaRole,
    component?.categoryName,
    component?.name,
    ...(getComponentKeywords(component)),
    device?.type,
    device?.name,
  ].filter(Boolean)));

  for (const entry of PROCESS_STAGE_ORDER) {
    if (entry.tokens.some((tok) => combinedTokens.has(tok))) {
      return entry.stage;
    }
  }
  return 3;
}

/**
 * Resolve a reference label (e.g., "Raw Tank", "T-101") to a node ID in `nodes`.
 */
function resolveRefToNodeId(refName, nodes) {
  if (!refName || !Array.isArray(nodes) || nodes.length === 0) return null;
  const rawTrim = String(refName).trim();
  const normRef = normalizeIdentifier(rawTrim);
  const refTokens = tokenize(rawTrim);

  // 1. Exact ID or deviceId or label match
  for (const n of nodes) {
    if (n.id === rawTrim || n.deviceId === rawTrim) return n.id;
    if (normalizeIdentifier(n.label) === normRef || normalizeIdentifier(n.deviceName) === normRef) {
      return n.id;
    }
  }

  // 2. Substring match on normalized names
  let bestSub = null;
  for (const n of nodes) {
    const normLabel = normalizeIdentifier(n.label || n.deviceName || '');
    if (!normLabel || !normRef) continue;
    if (normLabel.includes(normRef) || normRef.includes(normLabel)) {
      const lenDiff = Math.abs(normLabel.length - normRef.length);
      if (!bestSub || lenDiff < bestSub.lenDiff) {
        bestSub = { id: n.id, lenDiff };
      }
    }
  }
  if (bestSub) return bestSub.id;

  // 3. Token overlap match (Jaccard / recall)
  if (refTokens.length === 0) return null;
  let bestTok = null;
  for (const n of nodes) {
    const nodeTokens = new Set(tokenize([n.label, n.deviceName, n.deviceId, n.isaRole].filter(Boolean)));
    const overlap = refTokens.filter((t) => nodeTokens.has(t)).length;
    if (overlap === 0) continue;
    const recall = overlap / refTokens.length;
    const jaccard = overlap / (new Set([...refTokens, ...nodeTokens]).size);
    const score = recall * 0.7 + jaccard * 0.3;
    if (score >= 0.45 && (!bestTok || score > bestTok.score)) {
      bestTok = { id: n.id, score };
    }
  }
  return bestTok ? bestTok.id : null;
}

/**
 * Compute topological column ranks (cycle-safe) for a subset of nodes within a zone.
 */
function computeTopologicalColumns(zoneNodeIds, resolvedEdges) {
  const idSet = new Set(zoneNodeIds);
  const adj = new Map();
  const inDegree = new Map();

  for (const id of zoneNodeIds) {
    adj.set(id, []);
    inDegree.set(id, 0);
  }

  for (const e of resolvedEdges) {
    if (!idSet.has(e.fromNodeId) || !idSet.has(e.toNodeId)) continue;
    if (e.fromNodeId === e.toNodeId) continue;
    const list = adj.get(e.fromNodeId);
    if (!list.includes(e.toNodeId)) {
      list.push(e.toNodeId);
      inDegree.set(e.toNodeId, (inDegree.get(e.toNodeId) || 0) + 1);
    }
  }

  // Kahn's topological layering with longest-path rank assignment
  const col = new Map();
  const queue = [];
  for (const id of zoneNodeIds) {
    if (inDegree.get(id) === 0) {
      queue.push(id);
      col.set(id, 0);
    }
  }

  const visited = new Set();
  while (queue.length > 0) {
    const current = queue.shift();
    visited.add(current);
    const curCol = col.get(current) || 0;
    for (const next of adj.get(current) || []) {
      const candidate = curCol + 1;
      if ((col.get(next) ?? -1) < candidate) {
        col.set(next, candidate);
      }
      const nextIn = (inDegree.get(next) || 1) - 1;
      inDegree.set(next, nextIn);
      if (nextIn === 0) {
        queue.push(next);
      }
    }
  }

  // Break any remaining cycles deterministically
  let maxAssigned = -1;
  for (const v of col.values()) {
    if (v > maxAssigned) maxAssigned = v;
  }
  for (const id of zoneNodeIds) {
    if (!visited.has(id)) {
      maxAssigned += 1;
      col.set(id, maxAssigned);
    }
  }

  return col;
}

/**
 * Check whether any two nodes overlap in 2D canvas space (with optional padding).
 */
export function has2dOverlap(nodes, padding = 0) {
  if (!Array.isArray(nodes) || nodes.length < 2) return false;
  for (let i = 0; i < nodes.length; i++) {
    const a = nodes[i]?.pos2d;
    if (!a) continue;
    for (let j = i + 1; j < nodes.length; j++) {
      const b = nodes[j]?.pos2d;
      if (!b) continue;
      const overlapX = a.x < b.x + b.w + padding && a.x + a.w + padding > b.x;
      const overlapY = a.y < b.y + b.h + padding && a.y + a.h + padding > b.y;
      if (overlapX && overlapY) return true;
    }
  }
  return false;
}

/**
 * Check whether any two nodes overlap in 3D space using bounding boxes derived from transform3d.
 */
export function has3dOverlap(nodes, padding = 0) {
  if (!Array.isArray(nodes) || nodes.length < 2) return false;
  for (let i = 0; i < nodes.length; i++) {
    const a = nodes[i]?.transform3d;
    const sa = nodes[i]?._size3d || DEFAULT_3D_FOOTPRINT;
    if (!a) continue;
    const aw = (sa.w * Math.abs(a.sx || 1)) / 2;
    const ah = (sa.h * Math.abs(a.sy || 1));
    const ad = (sa.d * Math.abs(a.sz || 1)) / 2;

    for (let j = i + 1; j < nodes.length; j++) {
      const b = nodes[j]?.transform3d;
      const sb = nodes[j]?._size3d || DEFAULT_3D_FOOTPRINT;
      if (!b) continue;
      const bw = (sb.w * Math.abs(b.sx || 1)) / 2;
      const bh = (sb.h * Math.abs(b.sy || 1));
      const bd = (sb.d * Math.abs(b.sz || 1)) / 2;

      const overlapX = Math.abs(a.x - b.x) < aw + bw + padding;
      const overlapZ = Math.abs(a.z - b.z) < ad + bd + padding;
      const overlapY = a.y < b.y + bh + padding && a.y + ah + padding > b.y;
      if (overlapX && overlapY && overlapZ) return true;
    }
  }
  return false;
}

/**
 * Project a 2D node bounding box onto synchronized 3D digital-twin world coordinates
 * using WORLD_SCALE_PX_PER_M = 40 and 2D center (500, 320).
 */
export function align3dFromPos2d(pos2d, elevation3d = 0) {
  const w = toFiniteNumber(pos2d?.w ?? pos2d?.width, DEFAULT_2D_SIZE.w);
  const h = toFiniteNumber(pos2d?.h ?? pos2d?.height, DEFAULT_2D_SIZE.h);
  const cx = toFiniteNumber(pos2d?.x, 0) + w / 2;
  const cy = toFiniteNumber(pos2d?.y, 0) + h / 2;
  return {
    x: roundCoord((cx - CANVAS_CENTER_2D_X) / WORLD_SCALE_PX_PER_M),
    y: roundCoord(toFiniteNumber(elevation3d, 0)),
    z: roundCoord((cy - CANVAS_CENTER_2D_Y) / WORLD_SCALE_PX_PER_M),
  };
}

/**
 * Deterministic collision resolver guaranteeing ZERO 2D and ZERO 3D overlaps
 * while keeping 2D and 3D coordinates synchronized via WORLD_SCALE_PX_PER_M.
 */
function resolveAnyOverlaps(nodes) {
  const pad2d = 24;
  const maxPasses = Math.max(10, nodes.length * 4);

  // 2D AABB collision resolution (re-syncs 3D X/Z whenever a node shifts in 2D)
  for (let pass = 0; pass < maxPasses; pass++) {
    let moved = false;
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i].pos2d;
        const b = nodes[j].pos2d;
        const overlapX = a.x < b.x + b.w + pad2d && a.x + a.w + pad2d > b.x;
        const overlapY = a.y < b.y + b.h + pad2d && a.y + a.h + pad2d > b.y;
        if (overlapX && overlapY) {
          b.x = roundCoord(a.x + a.w + pad2d + 16);
          if (nodes[j].transform3d) {
            const aligned = align3dFromPos2d(b, nodes[j].transform3d.y);
            nodes[j].transform3d.x = aligned.x;
            nodes[j].transform3d.z = aligned.z;
          }
          moved = true;
        }
      }
    }
    if (!moved) break;
  }

  // 3D bounding box collision resolution (shifts BOTH 3D and 2D together so coordinates never diverge)
  const pad3d = 1.2;
  for (let pass = 0; pass < maxPasses; pass++) {
    let moved = false;
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i].transform3d;
      const sa = nodes[i]._size3d || DEFAULT_3D_FOOTPRINT;
      const aw = (sa.w * Math.abs(a.sx || 1)) / 2;
      const ah = sa.h * Math.abs(a.sy || 1);
      const ad = (sa.d * Math.abs(a.sz || 1)) / 2;

      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j].transform3d;
        const sb = nodes[j]._size3d || DEFAULT_3D_FOOTPRINT;
        const bw = (sb.w * Math.abs(b.sx || 1)) / 2;
        const bh = sb.h * Math.abs(b.sy || 1);
        const bd = (sb.d * Math.abs(b.sz || 1)) / 2;

        const overlapX = Math.abs(a.x - b.x) < aw + bw + pad3d;
        const overlapZ = Math.abs(a.z - b.z) < ad + bd + pad3d;
        const overlapY = a.y < b.y + bh + 0.2 && a.y + ah + 0.2 > b.y;
        if (overlapX && overlapY && overlapZ) {
          const nextX3 = roundCoord(a.x + aw + bw + pad3d + 0.5);
          b.x = nextX3;
          if (nodes[j].pos2d) {
            const w2 = nodes[j].pos2d.w ?? DEFAULT_2D_SIZE.w;
            nodes[j].pos2d.x = roundCoord(nextX3 * WORLD_SCALE_PX_PER_M + CANVAS_CENTER_2D_X - w2 / 2);
          }
          moved = true;
        }
      }
    }
    if (!moved) break;
  }
}

/**
 * Run ISA-95 Zoned Auto-Layout Solver across `ground`, `mezzanine`, `rooftop`.
 * Places nodes cleanly along topological columns/rows with zero 2D and zero 3D overlaps.
 */
export function computeZonedAutoLayout(draftNodes, rawTopologyEdges = [], floorPlanZones = null) {
  // Resolve topology edges against draft nodes so topological layering can order columns
  const resolvedEdges = [];
  for (const edge of rawTopologyEdges) {
    const fromNodeId = resolveRefToNodeId(edge.from, draftNodes);
    const toNodeId = resolveRefToNodeId(edge.to, draftNodes);
    if (fromNodeId && toNodeId && fromNodeId !== toNodeId) {
      resolvedEdges.push({ ...edge, fromNodeId, toNodeId });
    }
  }

  // Group nodes by zone
  const byZone = new Map([
    ['ground', []],
    ['mezzanine', []],
    ['rooftop', []],
  ]);

  for (const node of draftNodes) {
    const zoneId = ZONE_BY_ID[node.layerId] ? node.layerId : 'ground';
    byZone.get(zoneId).push(node);
  }

  const MARGIN_X_2D = 100;
  const GAP_X_2D = 110;
  const GAP_Y_2D = 90;
  const ZONE_GAP_Y_2D = 150;
  const STEP_X_3D = 5.0;
  const STEP_Z_3D = 4.8;
  const MAX_COLS_PER_ROW = 6;

  let currentBandY2d = 100;

  for (const zone of ISA_ZONES) {
    const zoneNodes = byZone.get(zone.id) || [];
    if (zoneNodes.length === 0) continue;

    // Sort zone nodes deterministically by process stage, then label, before topological ranking
    zoneNodes.sort((a, b) => {
      const stageDiff = (a._stage ?? 3) - (b._stage ?? 3);
      if (stageDiff !== 0) return stageDiff;
      return String(a.label || a.id).localeCompare(String(b.label || b.id));
    });

    // Check if any nodes in this zone participate in topology edges
    const zoneNodeIds = zoneNodes.map((n) => n.id);
    const zoneIdSet = new Set(zoneNodeIds);
    const zoneEdges = resolvedEdges.filter((e) => zoneIdSet.has(e.fromNodeId) && zoneIdSet.has(e.toNodeId));
    const connectedIds = new Set();
    for (const e of zoneEdges) {
      connectedIds.add(e.fromNodeId);
      connectedIds.add(e.toNodeId);
    }

    const colMap = computeTopologicalColumns(zoneNodeIds, zoneEdges);

    // Group into columns; unconnected nodes get spread horizontally instead of piling into col 0
    const columnBuckets = new Map();
    let unconnectedIdx = 0;
    const maxConnectedCol = zoneEdges.length > 0
      ? Math.max(0, ...[...connectedIds].map((id) => colMap.get(id) ?? 0))
      : -1;

    for (const node of zoneNodes) {
      let colIdx;
      if (zoneEdges.length > 0 && connectedIds.has(node.id)) {
        colIdx = colMap.get(node.id) ?? 0;
      } else if (zoneEdges.length > 0) {
        // Place unconnected equipment cleanly in columns after or beside the main chain
        colIdx = unconnectedIdx % Math.max(MAX_COLS_PER_ROW, maxConnectedCol + 1);
        unconnectedIdx++;
      } else {
        // No explicit edges in this zone: arrange cleanly left-to-right in rows of up to MAX_COLS_PER_ROW
        colIdx = unconnectedIdx % MAX_COLS_PER_ROW;
        unconnectedIdx++;
      }

      if (!columnBuckets.has(colIdx)) columnBuckets.set(colIdx, []);
      columnBuckets.get(colIdx).push(node);
    }

    // If there are both connected and unconnected nodes in the same column, push unconnected to lower rows
    const sortedCols = [...columnBuckets.keys()].sort((a, b) => a - b);
    const colWidths = new Map();
    const rowHeights = new Map();

    // Compute grid cell (col, row) for every node in this zone
    const placements = [];
    for (const colIdx of sortedCols) {
      const bucket = columnBuckets.get(colIdx);
      // Put connected nodes before unconnected nodes within the same column
      bucket.sort((a, b) => {
        const ac = connectedIds.has(a.id) ? 0 : 1;
        const bc = connectedIds.has(b.id) ? 0 : 1;
        if (ac !== bc) return ac - bc;
        return (a._stage ?? 3) - (b._stage ?? 3) || String(a.label).localeCompare(String(b.label));
      });

      let rowOffset = 0;
      for (const node of bucket) {
        // If no edges at all and many nodes, wrap into rows cleanly
        const gridCol = zoneEdges.length === 0 ? colIdx : colIdx;
        const gridRow = rowOffset;
        rowOffset++;

        const sz2d = node._size2d || DEFAULT_2D_SIZE;
        colWidths.set(gridCol, Math.max(colWidths.get(gridCol) || DEFAULT_2D_SIZE.w, sz2d.w));
        rowHeights.set(gridRow, Math.max(rowHeights.get(gridRow) || DEFAULT_2D_SIZE.h, sz2d.h));
        placements.push({ node, gridCol, gridRow });
      }
    }

    // Optional user floorPlanZones band offset
    const customBand = floorPlanZones && !Array.isArray(floorPlanZones) ? floorPlanZones[zone.id] : null;
    const bandStartX = toFiniteNumber(customBand?.x, MARGIN_X_2D);
    const bandStartY = toFiniteNumber(customBand?.y, currentBandY2d);

    // Precompute X offsets per column and Y offsets per row
    const maxCol = Math.max(0, ...placements.map((p) => p.gridCol));
    const maxRow = Math.max(0, ...placements.map((p) => p.gridRow));

    const colX = [];
    let accX = bandStartX;
    for (let c = 0; c <= maxCol; c++) {
      colX[c] = accX;
      accX += (colWidths.get(c) || DEFAULT_2D_SIZE.w) + GAP_X_2D;
    }

    const rowY = [];
    let accY = bandStartY;
    for (let r = 0; r <= maxRow; r++) {
      rowY[r] = accY;
      accY += (rowHeights.get(r) || DEFAULT_2D_SIZE.h) + GAP_Y_2D;
    }

    for (const { node, gridCol, gridRow } of placements) {
      const sz2d = node._size2d || DEFAULT_2D_SIZE;
      node.pos2d = {
        x: roundCoord(colX[gridCol]),
        y: roundCoord(rowY[gridRow]),
        w: roundCoord(sz2d.w),
        h: roundCoord(sz2d.h),
        rot: 0,
      };

      const aligned3d = align3dFromPos2d(node.pos2d, zone.elevation3d);
      node.transform3d = {
        x: aligned3d.x,
        y: aligned3d.y,
        z: aligned3d.z,
        rx: 0,
        ry: 0,
        rz: 0,
        sx: 1,
        sy: 1,
        sz: 1,
      };
    }

    currentBandY2d = Math.max(currentBandY2d, accY - GAP_Y_2D + ZONE_GAP_Y_2D);
  }

  resolveAnyOverlaps(draftNodes);
  return resolvedEdges;
}

// ---------------------------------------------------------------------------
// Port Selection & Orthogonal 2D / 3D Edge Waypoints
// ---------------------------------------------------------------------------

function getPortKey(port, fallback = '') {
  if (!port || typeof port !== 'object') return fallback;
  return String(port.portKey ?? port.id ?? port.key ?? fallback).trim() || fallback;
}

function pickComponentPort(component, directionWanted, preferredPortId, medium) {
  const ports = Array.isArray(component?.ports) ? component.ports : [];
  if (preferredPortId) {
    const exact = ports.find(
      (p) => p && (
        p.portKey === preferredPortId ||
        p.id === preferredPortId ||
        p.key === preferredPortId ||
        p.name === preferredPortId
      )
    );
    if (exact) return exact;
  }

  const wanted = directionWanted === 'out'
    ? new Set(['out', 'output', 'source', 'discharge', 'bidirectional', 'inout'])
    : new Set(['in', 'input', 'sink', 'suction', 'inlet', 'bidirectional', 'inout']);

  // Prefer matching direction + matching medium/type
  const medNorm = normalizeText(medium);
  const byDirAndMed = ports.find((p) => {
    if (!p) return false;
    const dir = normalizeText(p.direction ?? p.dir);
    const pType = normalizeText(p.type ?? p.medium);
    return wanted.has(dir) && pType && medNorm && (pType.includes(medNorm) || medNorm.includes(pType));
  });
  if (byDirAndMed) return byDirAndMed;

  // Fallback: matching direction
  const byDir = ports.find((p) => p && wanted.has(normalizeText(p.direction ?? p.dir)));
  if (byDir) return byDir;

  // Fallback: first port or synthetic default
  if (ports.length > 0) {
    return directionWanted === 'out' ? ports[ports.length - 1] : ports[0];
  }
  return {
    portKey: directionWanted === 'out' ? 'out' : 'in',
    id: directionWanted === 'out' ? 'out' : 'in',
    direction: directionWanted,
    side: directionWanted === 'out' ? 'right' : 'left',
  };
}

function getPortAnchor2d(node, port, fallbackSide) {
  const { x, y, w, h } = node.pos2d;
  const p2 = port?.position2d ?? port?.pos2d;
  if (p2 && isFiniteNum(Number(p2.x)) && isFiniteNum(Number(p2.y))) {
    const rawX = Number(p2.x);
    const rawY = Number(p2.y);
    // Support normalized [0..1] port coordinates or pixel offsets
    const px = rawX >= 0 && rawX <= 1 && rawY >= 0 && rawY <= 1 ? x + w * rawX : x + rawX;
    const py = rawX >= 0 && rawX <= 1 && rawY >= 0 && rawY <= 1 ? y + h * rawY : y + rawY;
    return { x: roundCoord(px), y: roundCoord(py) };
  }
  const side = normalizeText(port?.side) || fallbackSide;
  if (side === 'left') return { x: roundCoord(x), y: roundCoord(y + h / 2) };
  if (side === 'right') return { x: roundCoord(x + w), y: roundCoord(y + h / 2) };
  if (side === 'top') return { x: roundCoord(x + w / 2), y: roundCoord(y) };
  if (side === 'bottom') return { x: roundCoord(x + w / 2), y: roundCoord(y + h) };
  return fallbackSide === 'right'
    ? { x: roundCoord(x + w), y: roundCoord(y + h / 2) }
    : { x: roundCoord(x), y: roundCoord(y + h / 2) };
}

function buildOrthogonalWaypoints2d(fromNode, fromPort, toNode, toPort) {
  const start = getPortAnchor2d(fromNode, fromPort, 'right');
  const end = getPortAnchor2d(toNode, toPort, 'left');

  if (Math.abs(start.y - end.y) < 1 && end.x >= start.x) {
    return [start, end];
  }

  if (end.x >= start.x + 20) {
    const midX = roundCoord((start.x + end.x) / 2);
    return [
      start,
      { x: midX, y: start.y },
      { x: midX, y: end.y },
      end,
    ];
  }

  // Backward / wrap-around routing with clean vertical clearance
  const stub = 28;
  const clearanceY = roundCoord(
    Math.min(fromNode.pos2d.y, toNode.pos2d.y) - 36
  );
  return [
    start,
    { x: roundCoord(start.x + stub), y: start.y },
    { x: roundCoord(start.x + stub), y: clearanceY },
    { x: roundCoord(end.x - stub), y: clearanceY },
    { x: roundCoord(end.x - stub), y: end.y },
    end,
  ];
}

function readPortPos3d(port) {
  const raw = port?.position3d ?? port?.pos3d;
  if (Array.isArray(raw) && raw.length >= 3) {
    return { x: raw[0], y: raw[1], z: raw[2] };
  }
  if (raw && typeof raw === 'object') {
    return raw;
  }
  return null;
}

function buildWaypoints3d(fromNode, fromPort, toNode, toPort) {
  const ft = fromNode.transform3d;
  const tt = toNode.transform3d;
  const fsz = fromNode._size3d || DEFAULT_3D_FOOTPRINT;
  const tsz = toNode._size3d || DEFAULT_3D_FOOTPRINT;
  const fp3 = readPortPos3d(fromPort);
  const tp3 = readPortPos3d(toPort);

  const portHeightF = toFiniteNumber(fp3?.y, fsz.h * 0.45);
  const portHeightT = toFiniteNumber(tp3?.y, tsz.h * 0.45);

  const start = {
    x: roundCoord(ft.x + toFiniteNumber(fp3?.x, fsz.w * 0.5)),
    y: roundCoord(ft.y + portHeightF),
    z: roundCoord(ft.z + toFiniteNumber(fp3?.z, 0)),
  };

  const end = {
    x: roundCoord(tt.x + toFiniteNumber(tp3?.x, -tsz.w * 0.5)),
    y: roundCoord(tt.y + portHeightT),
    z: roundCoord(tt.z + toFiniteNumber(tp3?.z, 0)),
  };

  const midX = roundCoord((start.x + end.x) / 2);
  const pts = [start];

  if (Math.abs(start.y - end.y) > 0.25) {
    // Inter-layer vertical conduit / pipe riser
    pts.push({ x: midX, y: start.y, z: start.z });
    pts.push({ x: midX, y: end.y, z: start.z });
    if (Math.abs(start.z - end.z) > 0.05) {
      pts.push({ x: midX, y: end.y, z: end.z });
    }
  } else if (Math.abs(start.z - end.z) > 0.05) {
    pts.push({ x: midX, y: start.y, z: start.z });
    pts.push({ x: midX, y: end.y, z: end.z });
  }

  pts.push(end);
  return pts;
}

/**
 * Build port-to-port edges with clean 2D and 3D waypoints.
 * Uses explicit/parsed topology edges, or infers a clean logical process chain when `autoConnect !== false`.
 */
function buildBlueprintEdges(nodes, componentById, topologyEdges, { autoConnect = true, idScope = '' } = {}) {
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const edges = [];
  const dedupe = new Set();
  const edgeIdPrefix = idScope ? `edge_${idScope}` : 'edge';

  const appendEdge = (fromNodeId, toNodeId, meta = {}) => {
    if (!fromNodeId || !toNodeId || fromNodeId === toNodeId) return;
    const fromNode = nodeById.get(fromNodeId);
    const toNode = nodeById.get(toNodeId);
    if (!fromNode || !toNode) return;

    const medium = normalizeText(meta.medium) || 'process';
    const key = `${fromNodeId}->${toNodeId}:${medium}`;
    if (dedupe.has(key)) return;
    dedupe.add(key);

    const fromComp = componentById.get(fromNode.componentId);
    const toComp = componentById.get(toNode.componentId);
    const fromPortObj = pickComponentPort(fromComp, 'out', meta.fromPort, medium);
    const toPortObj = pickComponentPort(toComp, 'in', meta.toPort, medium);

    const fromPort = getPortKey(fromPortObj, 'out');
    const toPort = getPortKey(toPortObj, 'in');

    edges.push({
      id: `${edgeIdPrefix}_${edges.length + 1}`,
      fromNodeId,
      fromPort,
      toNodeId,
      toPort,
      medium,
      lineType: meta.lineType || inferLineTypeFromMedium(medium),
      label: String(meta.label || '').trim(),
      waypoints2d: buildOrthogonalWaypoints2d(fromNode, fromPortObj, toNode, toPortObj),
      waypoints3d: buildWaypoints3d(fromNode, fromPortObj, toNode, toPortObj),
      source: meta.source || 'inferred',
    });
  };

  // 1. Add resolved explicit/parsed edges
  for (const e of topologyEdges) {
    appendEdge(e.fromNodeId, e.toNodeId, e);
  }

  // 2. Infer logical process chain when no explicit edges exist and autoConnect !== false
  if (edges.length === 0 && autoConnect !== false && nodes.length >= 2) {
    const groundNodes = nodes
      .filter((n) => n.layerId === 'ground')
      .sort((a, b) => (a._stage ?? 3) - (b._stage ?? 3) || a.pos2d.x - b.pos2d.x);

    for (let i = 0; i < groundNodes.length - 1; i++) {
      appendEdge(groundNodes[i].id, groundNodes[i + 1].id, {
        medium: 'process',
        lineType: 'pipe',
        label: 'process flow',
        source: 'inferred',
      });
    }

    // If electrical mezzanine exists, connect primary electrical feeder to first powered ground equipment
    const electricalNodes = nodes.filter((n) => n.layerId === 'mezzanine');
    if (electricalNodes.length > 0 && groundNodes.length > 0) {
      const feeder = electricalNodes[0];
      const driven = groundNodes.find((n) => (n._stage ?? 3) === 1 || (n._stage ?? 3) === 3) || groundNodes[0];
      appendEdge(feeder.id, driven.id, {
        medium: 'power',
        lineType: 'conduit',
        label: 'power feed',
        source: 'inferred',
      });
    }
  }

  return edges;
}

// ---------------------------------------------------------------------------
// Semantic Tag Binding (tagContracts -> bindings[] with safe writeGuard)
// ---------------------------------------------------------------------------

function getContractRoleKey(contract, fallback = 'telemetry') {
  if (!contract || typeof contract !== 'object') return fallback;
  return String(contract.role ?? contract.roleKey ?? contract.role_key ?? contract.key ?? fallback).trim() || fallback;
}

function buildSafeWriteGuard(mapping, contract) {
  const writable = isWritableMapping(mapping);
  const accessNorm = normalizeText(contract?.access ?? contract?.direction);
  const contractWantsWrite = Boolean(
    contract?.writable === true ||
    contract?.isWritable === true ||
    accessNorm === 'write' ||
    accessNorm === 'read-write' ||
    accessNorm === 'rw'
  );

  if (!writable) {
    if (contractWantsWrite) {
      return {
        enabled: false,
        readOnly: true,
        reason: 'Mapping is read-only; write guard disabled for safety.',
      };
    }
    return null;
  }

  const minVal = toFiniteNumber(mapping.writeMin ?? contract?.writeGuard?.min ?? contract?.min, null);
  const maxVal = toFiniteNumber(mapping.writeMax ?? contract?.writeGuard?.max ?? contract?.max, null);

  return {
    enabled: true,
    requireConfirmation: contract?.writeGuard?.requireConfirmation !== false,
    minRole: String(contract?.writeGuard?.minRole || 'operator'),
    min: minVal,
    max: maxVal,
    dataType: String(mapping.type || 'number'),
  };
}

function scoreTagForContract(mapping, contract) {
  const tagKey = getTagKey(mapping);
  if (!tagKey || !contract) return 0;

  const tagFullText = [tagKey, mapping.description, mapping.label, mapping.name]
    .filter(Boolean)
    .join(' ');
  const tagTokens = new Set(tokenize(tagFullText));

  let score = 0;

  // 1. matchPatterns (primary contract signal)
  const patterns = extractContractPatterns(contract);
  let patternMatched = false;
  let wildcardOnly = false;
  for (const pat of patterns) {
    if (pat === '*') {
      wildcardOnly = true;
      continue;
    }
    if (matchesPattern(tagFullText, pat)) {
      score += 30;
      patternMatched = true;
      break;
    }
  }

  // 2. role / roleKey / partKey / behaviorType token alignment
  const roleTokens = tokenize([contract.role, contract.roleKey, contract.key, contract.partKey].filter(Boolean));
  for (const rt of roleTokens) {
    if (tagTokens.has(rt)) {
      score += 12;
    }
  }

  // 3. Unit alignment
  const expectedUnits = Array.isArray(contract.units)
    ? contract.units
    : (Array.isArray(contract.expectedUnits) ? contract.expectedUnits : (contract.unit ? [contract.unit] : []));
  if (expectedUnits.length > 0 && mapping.unit) {
    const mUnit = normalizeText(mapping.unit);
    if (expectedUnits.some((u) => normalizeText(u) === mUnit)) {
      score += 14;
    }
  }

  // 4. Data type compatibility
  const mapType = classifyDataType(mapping.type ?? mapping.dataType);
  const expectedTypes = Array.isArray(contract.dataTypes)
    ? contract.dataTypes
    : (Array.isArray(contract.expectedTypes)
      ? contract.expectedTypes
      : (contract.dataType ? [contract.dataType] : (contract.valueType ? [contract.valueType] : [])));
  if (expectedTypes.length > 0 && mapType !== 'unknown') {
    const normalizedExpected = expectedTypes.map(classifyDataType);
    if (normalizedExpected.includes(mapType)) {
      score += 8;
    } else if (!patternMatched) {
      // Type mismatch without strong pattern match
      return 0;
    } else {
      score -= 8;
    }
  }

  // 5. Writability alignment
  const writable = isWritableMapping(mapping);
  const cAccess = normalizeText(contract.access ?? contract.direction);
  const contractWritable = Boolean(
    contract.writable === true ||
    contract.isWritable === true ||
    cAccess === 'write' ||
    cAccess === 'read-write' ||
    cAccess === 'rw'
  );
  if (contractWritable && writable) {
    score += 10;
  } else if (contractWritable && !writable) {
    score -= 6;
  }

  if (score <= 0 && wildcardOnly) {
    score = 2;
  }

  return score;
}

function inferFallbackBehavior(mapping) {
  const writable = isWritableMapping(mapping);
  const dt = classifyDataType(mapping.type);
  if (writable) {
    return {
      roleKey: dt === 'boolean' ? 'command' : 'setpoint',
      partKey: 'control_panel',
      behaviorType: dt === 'boolean' ? 'command_toggle' : 'setpoint_control',
    };
  }
  if (dt === 'boolean') {
    return {
      roleKey: 'status',
      partKey: 'indicator',
      behaviorType: 'status_color',
    };
  }
  return {
    roleKey: 'telemetry',
    partKey: 'readout',
    behaviorType: 'kpi_readout',
  };
}

/**
 * Bind a device's actual tags (`mappings`) against the chosen component's `tagContracts`.
 */
export function bindDeviceTagsToComponent(node, device, deviceMappings, component) {
  const bindings = [];
  const warnings = [];
  const contracts = Array.isArray(component?.tagContracts) ? component.tagContracts : [];

  const validMappings = (Array.isArray(deviceMappings) ? deviceMappings : [])
    .filter((m) => m && m.enabled !== false && getTagKey(m));

  if (validMappings.length === 0) {
    return { bindings, warnings };
  }

  // Build candidate (mappingIdx, contractIdx, score) pairs
  const candidates = [];
  for (let mi = 0; mi < validMappings.length; mi++) {
    for (let ci = 0; ci < contracts.length; ci++) {
      const s = scoreTagForContract(validMappings[mi], contracts[ci]);
      if (s > 0) {
        candidates.push({ mi, ci, score: s });
      }
    }
  }

  // Greedy highest-score assignment so each tag and each non-multi contract binds cleanly
  candidates.sort((a, b) => b.score - a.score || a.mi - b.mi || a.ci - b.ci);

  const usedMappings = new Set();
  const usedContracts = new Set();

  for (const cand of candidates) {
    const contract = contracts[cand.ci];
    if (usedMappings.has(cand.mi)) continue;
    if (usedContracts.has(cand.ci) && contract.multiple !== true) continue;

    usedMappings.add(cand.mi);
    usedContracts.add(cand.ci);

    const mapping = validMappings[cand.mi];
    const tagKey = getTagKey(mapping);
    const writeGuard = buildSafeWriteGuard(mapping, contract);
    const resolvedRoleKey = getContractRoleKey(contract, 'telemetry');

    if (writeGuard && writeGuard.readOnly) {
      warnings.push(`Tag "${tagKey}" matched writable contract "${resolvedRoleKey}" on "${node.label}" but mapping is read-only; writeGuard kept disabled.`);
    }

    const matchedPart = Array.isArray(component?.parts)
      ? component.parts.find((p) => p && (p.tagRole === resolvedRoleKey || p.partKey === contract.partKey))
      : null;

    bindings.push({
      id: `bind_${sanitizeIdFragment(node.id)}_${bindings.length + 1}`,
      nodeId: node.id,
      deviceId: device.id,
      componentId: node.componentId,
      tagKey,
      roleKey: resolvedRoleKey,
      partKey: String(contract.partKey ?? contract.part ?? contract.targetPart ?? matchedPart?.partKey ?? 'body'),
      behaviorType: String(contract.behaviorType ?? contract.behavior ?? 'kpi_readout'),
      config: {
        ...(contract.defaultConfig && typeof contract.defaultConfig === 'object' ? contract.defaultConfig : {}),
        ...(contract.config && typeof contract.config === 'object' ? contract.config : {}),
        ...(mapping.unit ? { unit: mapping.unit } : {}),
        ...(mapping.min !== undefined ? { min: mapping.min } : {}),
        ...(mapping.max !== undefined ? { max: mapping.max } : {}),
      },
      writeGuard,
      unit: mapping.unit || '',
      dataType: mapping.type || 'number',
      matchedContract: true,
    });
  }

  // Bind any remaining real device tags cleanly as telemetry readout / control so no real tag is silently lost
  for (let mi = 0; mi < validMappings.length; mi++) {
    if (usedMappings.has(mi)) continue;
    const mapping = validMappings[mi];
    const tagKey = getTagKey(mapping);
    const fallback = inferFallbackBehavior(mapping);
    const writeGuard = buildSafeWriteGuard(mapping, null);

    bindings.push({
      id: `bind_${sanitizeIdFragment(node.id)}_${bindings.length + 1}`,
      nodeId: node.id,
      deviceId: device.id,
      componentId: node.componentId,
      tagKey,
      roleKey: fallback.roleKey,
      partKey: fallback.partKey,
      behaviorType: fallback.behaviorType,
      config: {
        ...(mapping.unit ? { unit: mapping.unit } : {}),
      },
      writeGuard,
      unit: mapping.unit || '',
      dataType: mapping.type || 'number',
      matchedContract: false,
    });
  }

  return { bindings, warnings };
}

// ---------------------------------------------------------------------------
// Deterministic Whole-Plant Planner (Offline / Zero-LLM Resilient)
// ---------------------------------------------------------------------------

/**
 * Deterministic whole-plant SCADA scene planner.
 *
 * @param {{
 *   projectName?: string,
 *   devices?: Array<Record<string, any>>,
 *   mappings?: Array<Record<string, any>>,
 *   componentsCatalog?: Array<Record<string, any>>,
 *   references?: {
 *     processFlowText?: string,
 *     processFlowEdges?: Array<Record<string, any>>,
 *     dexpiXml?: string,
 *     isaProfile?: string,
 *     floorPlanZones?: any,
 *     autoConnect?: boolean,
 *   },
 *   autoConnect?: boolean,
 * }} input
 */
export function planPlantDeterministic(input = {}) {
  const projectName = String(input.projectName || 'SCADA Plant').trim() || 'SCADA Plant';
  const devices = Array.isArray(input.devices) ? input.devices : [];
  const mappings = Array.isArray(input.mappings) ? input.mappings : [];
  const componentsCatalog = Array.isArray(input.componentsCatalog) ? input.componentsCatalog : [];
  const references = input.references && typeof input.references === 'object' ? input.references : {};
  const isaProfile = String(references.isaProfile || input.isaProfile || DEFAULT_ISA_PROFILE).trim() || DEFAULT_ISA_PROFILE;
  const autoConnect = input.autoConnect !== false && references.autoConnect !== false;

  const warnings = [];
  const unmatchedDevices = [];

  // 1. Parse references (processFlowText, processFlowEdges, dexpiXml)
  const topology = parseReferenceTopology(references);
  warnings.push(...topology.warnings);

  // Index components by ID
  const componentById = new Map();
  for (const c of componentsCatalog) {
    const cid = getComponentId(c);
    if (cid) componentById.set(cid, c);
  }

  // Group mappings by deviceId
  const mappingsByDevice = new Map();
  for (const m of mappings) {
    if (!m || m.enabled === false) continue;
    const did = String(m.deviceId || '').trim();
    if (!did) continue;
    if (!mappingsByDevice.has(did)) mappingsByDevice.set(did, []);
    mappingsByDevice.get(did).push(m);
  }

  // Index DEXPI equipment hints by normalized tagName / ID
  const dexpiByNorm = new Map();
  for (const eq of topology.equipment) {
    if (eq.id) dexpiByNorm.set(normalizeIdentifier(eq.id), eq);
    if (eq.tagName) dexpiByNorm.set(normalizeIdentifier(eq.tagName), eq);
  }

  // 2. Match each device against componentsCatalog
  const draftNodes = [];
  const usedNodeIds = new Set();

  for (let i = 0; i < devices.length; i++) {
    const device = devices[i];
    if (!device || typeof device !== 'object') continue;
    const devId = String(device.id ?? `dev_${i + 1}`).trim();
    const devName = String(device.name ?? devId).trim();
    const devMappings = mappingsByDevice.get(devId) || [];

    const dexpiHint = dexpiByNorm.get(normalizeIdentifier(devName))
      || dexpiByNorm.get(normalizeIdentifier(devId))
      || null;

    const match = matchDeviceToComponent(device, devMappings, componentsCatalog, dexpiHint);

    if (!match) {
      unmatchedDevices.push({
        deviceId: devId,
        deviceName: devName,
        reason: componentsCatalog.length === 0
          ? 'Component catalog is empty.'
          : 'No component in catalog matched device metadata or tags.',
      });
      warnings.push(`No matching catalog component found for device "${devName}" (${devId}).`);
      continue;
    }

    const baseNodeId = `node_${sanitizeIdFragment(devId, `dev_${i + 1}`)}`;
    let nodeId = baseNodeId;
    let suffix = 2;
    while (usedNodeIds.has(nodeId)) {
      nodeId = `${baseNodeId}_${suffix++}`;
    }
    usedNodeIds.add(nodeId);

    const layerId = inferEquipmentZone(device, match.component, references.floorPlanZones);
    const size2d = getComponentSize2d(match.component);
    const size3d = getComponentSize3d(match.component);
    const stage = inferProcessStage(device, match.component);

    draftNodes.push({
      id: nodeId,
      deviceId: devId,
      deviceName: devName,
      label: devName,
      componentId: match.componentId,
      componentName: match.component.name || match.componentId,
      isaRole: match.component.isaRole || match.component.categoryName || '',
      layerId,
      zone: layerId,
      protocol: device.protocol || '',
      matchScore: match.score,
      pos2d: { x: 0, y: 0, w: size2d.w, h: size2d.h, rot: 0 },
      transform3d: { x: 0, y: ZONE_BY_ID[layerId]?.elevation3d ?? 0, z: 0, rx: 0, ry: 0, rz: 0, sx: 1, sy: 1, sz: 1 },
      _size2d: size2d,
      _size3d: size3d,
      _stage: stage,
      _device: device,
      _mappings: devMappings,
      _component: match.component,
    });
  }

  // 3. ISA-95 Zoned Auto-Layout Solver (2D + 3D, zero overlaps)
  const resolvedEdges = computeZonedAutoLayout(draftNodes, topology.edges, references.floorPlanZones);

  // 4. Port-to-port edges with orthogonal 2D and 3D waypoints (project/scene-scoped edge IDs)
  const edgeScopeSeed = input.projectId || input.sceneId || (
    projectName !== 'SCADA Plant'
      ? projectName
      : (draftNodes.map((n) => n.id).join('|') || projectName)
  );
  const edgeScope = shortDeterministicScope(edgeScopeSeed);
  const edges = buildBlueprintEdges(draftNodes, componentById, resolvedEdges, {
    autoConnect,
    idScope: edgeScope,
  });

  // 5. Semantic tag bindings against component tagContracts
  const bindings = [];
  for (const node of draftNodes) {
    const bound = bindDeviceTagsToComponent(node, node._device, node._mappings, node._component);
    bindings.push(...bound.bindings);
    warnings.push(...bound.warnings);
  }

  // Strip private layout scratch fields before returning clean blueprint nodes
  const cleanNodes = draftNodes.map(({ _size2d, _size3d, _stage, _device, _mappings, _component, ...pub }) => pub);

  const usedZones = new Set(cleanNodes.map((n) => n.layerId));
  const layers = ISA_ZONES.map((z) => ({
    ...z,
    nodeCount: cleanNodes.filter((n) => n.layerId === z.id).length,
    active: usedZones.has(z.id),
  }));

  const uniqueBoundTags = new Set(bindings.map((b) => b.tagKey));

  return {
    blueprint: {
      sceneName: `${projectName} - Plant Overview`,
      isaProfile,
      layers,
      nodes: cleanNodes,
      edges,
      bindings,
    },
    summary: {
      deviceCount: devices.length,
      matchedCount: cleanNodes.length,
      boundTagCount: uniqueBoundTags.size,
      bindingCount: bindings.length,
      edgeCount: edges.length,
      unmatchedDevices,
      warnings,
    },
  };
}

// ---------------------------------------------------------------------------
// LLM Blueprint Validator & Sanitizer (Zero-Hallucination Guardrails)
// ---------------------------------------------------------------------------

/**
 * Strictly validate and sanitize a blueprint proposed by an LLM:
 *  - Every `node.componentId` MUST exist in `componentsCatalog` (rejects hallucinated components)
 *  - Every `binding.tagKey` MUST exist in `mappings` (rejects hallucinated tags!)
 *  - Every `edge.fromNodeId`, `edge.toNodeId`, and `binding.nodeId` MUST reference a surviving valid node
 *  - Every coordinate in `pos2d` and `transform3d` MUST be a finite number (sanitized & overlap-resolved)
 *  - Enforces safe `writeGuard` based on real mapping writability (never lets an LLM enable writes on read-only tags!)
 *
 * @param {Record<string, any>} rawBlueprint
 * @param {{
 *   projectName?: string,
 *   devices?: Array<Record<string, any>>,
 *   mappings?: Array<Record<string, any>>,
 *   componentsCatalog?: Array<Record<string, any>>,
 *   references?: Record<string, any>,
 * }} context
 */
export function validateAndSanitizeLlmBlueprint(rawBlueprint, context = {}) {
  const warnings = [];
  const rejected = {
    componentIds: [],
    tagKeys: [],
    nodes: [],
    edges: [],
    bindings: [],
  };

  const componentsCatalog = Array.isArray(context.componentsCatalog) ? context.componentsCatalog : [];
  const mappings = Array.isArray(context.mappings) ? context.mappings : [];
  const devices = Array.isArray(context.devices) ? context.devices : [];
  const projectName = String(context.projectName || 'SCADA Plant').trim();
  const references = context.references && typeof context.references === 'object' ? context.references : {};

  const componentById = new Map();
  for (const c of componentsCatalog) {
    const cid = getComponentId(c);
    if (cid) componentById.set(cid, c);
  }

  const mappingByTag = new Map();
  for (const m of mappings) {
    const tk = getTagKey(m);
    if (tk) mappingByTag.set(tk, m);
  }

  const deviceById = new Map();
  for (const d of devices) {
    if (d && d.id !== undefined) deviceById.set(String(d.id), d);
  }

  // Unwrap `{ blueprint: { ... } }` if LLM wrapped its response
  const bp = rawBlueprint && typeof rawBlueprint === 'object' && !Array.isArray(rawBlueprint)
    ? (rawBlueprint.blueprint && typeof rawBlueprint.blueprint === 'object' ? rawBlueprint.blueprint : rawBlueprint)
    : null;

  if (!bp) {
    warnings.push('LLM response was not a valid blueprint JSON object.');
    return {
      ok: false,
      blueprint: {
        sceneName: `${projectName} - Plant Overview`,
        isaProfile: references.isaProfile || DEFAULT_ISA_PROFILE,
        layers: ISA_ZONES.map((z) => ({ ...z, nodeCount: 0, active: false })),
        nodes: [],
        edges: [],
        bindings: [],
      },
      warnings,
      rejected,
      stats: {
        acceptedNodeCount: 0,
        rejectedNodeCount: 0,
        acceptedEdgeCount: 0,
        rejectedEdgeCount: 0,
        acceptedBindingCount: 0,
        rejectedBindingCount: 0,
      },
    };
  }

  const rawNodes = Array.isArray(bp.nodes) ? bp.nodes : [];
  const rawEdges = Array.isArray(bp.edges) ? bp.edges : [];
  const rawBindings = Array.isArray(bp.bindings) ? bp.bindings : [];

  // 1. Validate nodes & reject hallucinated componentIds
  const validNodes = [];
  const validNodeById = new Map();
  const seenNodeIds = new Set();

  for (let i = 0; i < rawNodes.length; i++) {
    const rn = rawNodes[i];
    if (!rn || typeof rn !== 'object') {
      rejected.nodes.push({ index: i, reason: 'Invalid node entry (not an object).' });
      warnings.push(`Rejected malformed LLM node at index ${i}.`);
      continue;
    }

    const compId = String(rn.componentId ?? '').trim();
    const comp = componentById.get(compId);
    if (!compId || !comp) {
      if (compId && !rejected.componentIds.includes(compId)) {
        rejected.componentIds.push(compId);
      }
      rejected.nodes.push({
        id: rn.id || `node_${i + 1}`,
        componentId: compId || '(missing)',
        reason: `Hallucinated or unknown componentId "${compId}".`,
      });
      warnings.push(`Rejected LLM node "${rn.id || i}": componentId "${compId}" does not exist in componentsCatalog.`);
      continue;
    }

    let nodeId = String(rn.id || `node_${i + 1}`).trim();
    if (!nodeId || seenNodeIds.has(nodeId)) {
      nodeId = `${sanitizeIdFragment(nodeId || 'node')}_${i + 1}`;
    }
    seenNodeIds.add(nodeId);

    const deviceId = rn.deviceId !== undefined && rn.deviceId !== null ? String(rn.deviceId).trim() : '';
    const device = deviceById.get(deviceId) || null;
    if (deviceId && devices.length > 0 && !device) {
      warnings.push(`LLM node "${nodeId}" referenced unknown deviceId "${deviceId}"; cleared deviceId link.`);
    }

    const layerId = normalizeZoneId(rn.layerId ?? rn.zone) || inferEquipmentZone(device || {}, comp, references.floorPlanZones);
    const zoneDef = ZONE_BY_ID[layerId] || ZONE_BY_ID.ground;
    const defaultSz2d = getComponentSize2d(comp);
    const defaultSz3d = getComponentSize3d(comp);

    // Sanitize pos2d (require finite coordinates; fallback cleanly if NaN/Infinity/missing)
    const rawPos2d = rn.pos2d && typeof rn.pos2d === 'object' ? rn.pos2d : {};
    const fallbackX = 100 + (validNodes.length % 6) * 230;
    const fallbackY = 100 + Math.floor(validNodes.length / 6) * 180;
    const x2 = toFiniteNumber(rawPos2d.x, fallbackX);
    const y2 = toFiniteNumber(rawPos2d.y, fallbackY);
    const w2 = Math.max(48, Math.min(400, toFiniteNumber(rawPos2d.w, defaultSz2d.w)));
    const h2 = Math.max(40, Math.min(320, toFiniteNumber(rawPos2d.h, defaultSz2d.h)));
    const rot2 = toFiniteNumber(rawPos2d.rot, 0);

    if (rawPos2d.x !== undefined && !Number.isFinite(Number(rawPos2d.x))) {
      warnings.push(`Sanitized non-finite pos2d.x on node "${nodeId}".`);
    }
    if (rawPos2d.y !== undefined && !Number.isFinite(Number(rawPos2d.y))) {
      warnings.push(`Sanitized non-finite pos2d.y on node "${nodeId}".`);
    }

    // Sanitize transform3d (defaulting to synchronized WORLD_SCALE_PX_PER_M projection from pos2d)
    const rawT3d = rn.transform3d && typeof rn.transform3d === 'object' ? rn.transform3d : {};
    const alignedT3d = align3dFromPos2d({ x: x2, y: y2, w: w2, h: h2 }, zoneDef.elevation3d);
    const t3 = {
      x: roundCoord(toFiniteNumber(rawT3d.x, alignedT3d.x)),
      y: roundCoord(toFiniteNumber(rawT3d.y, alignedT3d.y)),
      z: roundCoord(toFiniteNumber(rawT3d.z, alignedT3d.z)),
      rx: roundCoord(toFiniteNumber(rawT3d.rx, 0)),
      ry: roundCoord(toFiniteNumber(rawT3d.ry, 0)),
      rz: roundCoord(toFiniteNumber(rawT3d.rz, 0)),
      sx: roundCoord(Math.max(0.1, Math.min(10, toFiniteNumber(rawT3d.sx, 1)))),
      sy: roundCoord(Math.max(0.1, Math.min(10, toFiniteNumber(rawT3d.sy, 1)))),
      sz: roundCoord(Math.max(0.1, Math.min(10, toFiniteNumber(rawT3d.sz, 1)))),
    };

    const sanitizedNode = {
      id: nodeId,
      deviceId: device ? device.id : '',
      deviceName: device ? (device.name || device.id) : String(rn.label || nodeId),
      label: String(rn.label || device?.name || comp.name || nodeId).trim(),
      componentId: compId,
      componentName: comp.name || compId,
      isaRole: comp.isaRole || comp.categoryName || '',
      layerId,
      zone: layerId,
      protocol: device?.protocol || '',
      pos2d: {
        x: roundCoord(x2),
        y: roundCoord(y2),
        w: roundCoord(w2),
        h: roundCoord(h2),
        rot: roundCoord(rot2),
      },
      transform3d: t3,
      _size3d: defaultSz3d,
    };

    validNodes.push(sanitizedNode);
    validNodeById.set(nodeId, sanitizedNode);
  }

  // Ensure zero coordinate overlaps on surviving nodes
  if (validNodes.length > 1) {
    resolveAnyOverlaps(validNodes);
  }

  // 2. Validate edges (both endpoints must exist in surviving validNodes; no self-loops)
  const validEdges = [];
  const edgeDedupe = new Set();
  const llmEdgeScope = shortDeterministicScope(
    context.projectId || context.sceneId || projectName
  );

  for (let i = 0; i < rawEdges.length; i++) {
    const re = rawEdges[i];
    if (!re || typeof re !== 'object') {
      rejected.edges.push({ index: i, reason: 'Malformed edge entry.' });
      continue;
    }
    const fromNodeId = String(re.fromNodeId ?? re.from ?? '').trim();
    const toNodeId = String(re.toNodeId ?? re.to ?? '').trim();

    if (!validNodeById.has(fromNodeId) || !validNodeById.has(toNodeId)) {
      rejected.edges.push({
        id: re.id || `edge_${i + 1}`,
        fromNodeId,
        toNodeId,
        reason: 'Edge references missing or rejected nodeId.',
      });
      warnings.push(`Rejected LLM edge "${re.id || i}": invalid node reference (${fromNodeId} -> ${toNodeId}).`);
      continue;
    }

    if (fromNodeId === toNodeId) {
      rejected.edges.push({
        id: re.id || `edge_${i + 1}`,
        fromNodeId,
        toNodeId,
        reason: 'Self-loop edge rejected.',
      });
      warnings.push(`Rejected self-loop LLM edge on node "${fromNodeId}".`);
      continue;
    }

    const medium = normalizeText(re.medium) || 'process';
    const dKey = `${fromNodeId}->${toNodeId}:${medium}`;
    if (edgeDedupe.has(dKey)) continue;
    edgeDedupe.add(dKey);

    const fromNode = validNodeById.get(fromNodeId);
    const toNode = validNodeById.get(toNodeId);
    const fromComp = componentById.get(fromNode.componentId);
    const toComp = componentById.get(toNode.componentId);
    const fromPortObj = pickComponentPort(fromComp, 'out', re.fromPort, medium);
    const toPortObj = pickComponentPort(toComp, 'in', re.toPort, medium);

    // Validate/sanitize waypoints or regenerate clean orthogonal waypoints
    const rawWp2d = Array.isArray(re.waypoints2d)
      ? re.waypoints2d.filter((p) => p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)))
          .map((p) => ({ x: roundCoord(Number(p.x)), y: roundCoord(Number(p.y)) }))
      : [];
    const waypoints2d = rawWp2d.length >= 2
      ? rawWp2d
      : buildOrthogonalWaypoints2d(fromNode, fromPortObj, toNode, toPortObj);

    const rawWp3d = Array.isArray(re.waypoints3d)
      ? re.waypoints3d.filter((p) => p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)) && Number.isFinite(Number(p.z)))
          .map((p) => ({ x: roundCoord(Number(p.x)), y: roundCoord(Number(p.y)), z: roundCoord(Number(p.z)) }))
      : [];
    const waypoints3d = rawWp3d.length >= 2
      ? rawWp3d
      : buildWaypoints3d(fromNode, fromPortObj, toNode, toPortObj);

    const rawEdgeId = typeof re.id === 'string' ? re.id.trim() : '';
    const scopedEdgeId =
      rawEdgeId && !/^edge_\d+$/i.test(rawEdgeId)
        ? rawEdgeId
        : `edge_${llmEdgeScope}_${validEdges.length + 1}`;

    validEdges.push({
      id: scopedEdgeId,
      fromNodeId,
      fromPort: getPortKey(fromPortObj, re.fromPort || 'out'),
      toNodeId,
      toPort: getPortKey(toPortObj, re.toPort || 'in'),
      medium,
      lineType: re.lineType || inferLineTypeFromMedium(medium),
      label: String(re.label || '').trim(),
      waypoints2d,
      waypoints3d,
      source: 'llm',
    });
  }

  // 3. Validate bindings (nodeId MUST exist in validNodes AND tagKey MUST exist in real mappings!)
  const validBindings = [];
  const bindingDedupe = new Set();

  for (let i = 0; i < rawBindings.length; i++) {
    const rb = rawBindings[i];
    if (!rb || typeof rb !== 'object') {
      rejected.bindings.push({ index: i, reason: 'Malformed binding entry.' });
      continue;
    }

    const nodeId = String(rb.nodeId || '').trim();
    const tagKey = String(rb.tagKey ?? rb.tag ?? '').trim();

    if (!validNodeById.has(nodeId)) {
      rejected.bindings.push({
        nodeId,
        tagKey,
        reason: `Binding references missing or rejected nodeId "${nodeId}".`,
      });
      warnings.push(`Rejected LLM binding for tag "${tagKey}": nodeId "${nodeId}" does not exist.`);
      continue;
    }

    const realMapping = mappingByTag.get(tagKey);
    if (!tagKey || !realMapping) {
      if (tagKey && !rejected.tagKeys.includes(tagKey)) {
        rejected.tagKeys.push(tagKey);
      }
      rejected.bindings.push({
        nodeId,
        tagKey: tagKey || '(missing)',
        reason: `Hallucinated or unknown tagKey "${tagKey}" (not present in project mappings).`,
      });
      warnings.push(`Rejected hallucinated LLM tagKey "${tagKey}" on node "${nodeId}".`);
      continue;
    }

    const bKey = `${nodeId}:${tagKey}:${rb.roleKey || ''}`;
    if (bindingDedupe.has(bKey)) continue;
    bindingDedupe.add(bKey);

    const node = validNodeById.get(nodeId);
    const comp = componentById.get(node.componentId);
    const matchedContract = Array.isArray(comp?.tagContracts)
      ? comp.tagContracts.find((c) => c && (
        getContractRoleKey(c, '') === rb.roleKey ||
        c.partKey === rb.partKey
      ))
      : null;

    // Enforce real writability safety — never trust LLM to enable writes on read-only tags
    const writeGuard = buildSafeWriteGuard(realMapping, matchedContract || null);

    validBindings.push({
      id: String(rb.id || `bind_${sanitizeIdFragment(nodeId)}_${validBindings.length + 1}`).trim(),
      nodeId,
      deviceId: realMapping.deviceId || node.deviceId || '',
      componentId: node.componentId,
      tagKey,
      roleKey: String(rb.roleKey || (matchedContract ? getContractRoleKey(matchedContract, 'telemetry') : 'telemetry')).trim(),
      partKey: String(rb.partKey || matchedContract?.partKey || 'body').trim(),
      behaviorType: String(rb.behaviorType || matchedContract?.behaviorType || 'kpi_readout').trim(),
      config: {
        ...(rb.config && typeof rb.config === 'object' && !Array.isArray(rb.config) ? rb.config : {}),
        ...(realMapping.unit ? { unit: realMapping.unit } : {}),
      },
      writeGuard,
      unit: realMapping.unit || '',
      dataType: realMapping.type || 'number',
      matchedContract: Boolean(matchedContract),
    });
  }

  // Strip internal scratch field
  const cleanNodes = validNodes.map(({ _size3d, ...pub }) => pub);
  const usedZones = new Set(cleanNodes.map((n) => n.layerId));
  const layers = ISA_ZONES.map((z) => ({
    ...z,
    nodeCount: cleanNodes.filter((n) => n.layerId === z.id).length,
    active: usedZones.has(z.id),
  }));

  return {
    ok: cleanNodes.length > 0,
    blueprint: {
      sceneName: String(bp.sceneName || `${projectName} - Plant Overview`).trim(),
      isaProfile: String(bp.isaProfile || references.isaProfile || DEFAULT_ISA_PROFILE).trim(),
      layers,
      nodes: cleanNodes,
      edges: validEdges,
      bindings: validBindings,
    },
    warnings,
    rejected,
    stats: {
      acceptedNodeCount: cleanNodes.length,
      rejectedNodeCount: rejected.nodes.length,
      acceptedEdgeCount: validEdges.length,
      rejectedEdgeCount: rejected.edges.length,
      acceptedBindingCount: validBindings.length,
      rejectedBindingCount: rejected.bindings.length,
    },
  };
}
