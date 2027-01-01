// Pure Domain Layer — Deterministic AI Prompt Sub-SCADA & Range-Based Protocol Parser.
// ZERO DB imports, ZERO HTTP imports, ZERO DOM imports.
// Parses English, Bangla, and Banglish industrial SCADA prompts cleanly and deterministically.

const BANGLA_DIGITS = Object.freeze({
  '০': '0',
  '১': '1',
  '২': '2',
  '৩': '3',
  '৪': '4',
  '৫': '5',
  '৬': '6',
  '৭': '7',
  '৮': '8',
  '৯': '9',
});

const MAX_SUB_SCADAS = 25;
const MAX_SUB_SCADA_NAME_LEN = 160;

const PROTOCOL_LABELS = Object.freeze({
  'modbus-rtu': 'Modbus RTU',
  'modbus-rtu-rs485': 'Modbus RTU',
  'modbus-tcp': 'Modbus TCP',
  'modbus-ascii': 'Modbus ASCII',
  'siemens-s7': 'Siemens S7',
  'opc-ua-native': 'OPC UA (Read / Write)',
  'opc-ua': 'OPC UA (Read / Write)',
  'mqtt': 'MQTT',
  'bacnet-mstp': 'BACnet MS/TP',
  'dnp3-tcp': 'DNP3 TCP',
  'dnp3-serial': 'DNP3 Serial',
  'ethernet-ip': 'EtherNet/IP',
  'slmp-tcp': 'SLMP TCP',
  'ethercat': 'EtherCAT',
  'raw-tcp': 'Raw TCP',
  'tcp-json': 'NGX JSON Lines (TCP)',
});

// Ordered longest / most specific first so multi-word aliases match before substrings.
const PROTOCOL_PATTERNS = Object.freeze([
  { id: 'modbus-rtu', pattern: 'modbus[\\s/_-]*rtu(?:[\\s/_-]*(?:over[\\s/_-]*)?(?:rs[\\s-]*)?485)?' },
  { id: 'modbus-rtu', pattern: 'rs[\\s-]*485[\\s/_-]*modbus(?:[\\s/_-]*rtu)?' },
  { id: 'modbus-rtu', pattern: 'modbus[\\s/_-]*(?:rs[\\s-]*)?485' },
  { id: 'modbus-rtu', pattern: 'rs[\\s-]*485' },
  { id: 'modbus-rtu', pattern: 'মডবাস[\\s/_-]*আরটিইউ(?:[\\s/_-]*(?:(?:rs|আরএস)[\\s-]*)?(?:৪৮৫|485))?' },
  { id: 'modbus-rtu', pattern: 'আরটিইউ(?:[\\s/_-]*(?:(?:rs|আরএস)[\\s-]*)?(?:৪৮৫|485))?' },
  { id: 'modbus-tcp', pattern: 'modbus[\\s/_-]*tcp(?:[\\s/_-]*ip)?' },
  { id: 'modbus-tcp', pattern: 'mb[\\s/_-]*tcp' },
  { id: 'modbus-tcp', pattern: 'মডবাস[\\s/_-]*টিসিপি(?:[\\s/_-]*(?:আইপি|ip))?' },
  { id: 'modbus-ascii', pattern: 'modbus[\\s/_-]*ascii' },
  { id: 'siemens-s7', pattern: 'siemens[\\s/_-]*s7(?:[\\s/_-]*(?:comm|protocol|communication))?' },
  { id: 'siemens-s7', pattern: 's7[\\s/_-]*(?:comm|protocol|communication)' },
  { id: 'siemens-s7', pattern: 'সিমেন্স[\\s/_-]*এস[\\s-]*[৭7]' },
  { id: 'opc-ua-native', pattern: 'opc[\\s/_-]*ua(?:[\\s/_-]*native)?' },
  { id: 'opc-ua-native', pattern: 'ওপিসি[\\s/_-]*ইউএ' },
  { id: 'bacnet-mstp', pattern: 'bacnet(?:[\\s/_-]*ms\\/?tp)?' },
  { id: 'dnp3-serial', pattern: 'dnp3[\\s/_-]*(?:serial|rs[\\s-]*485)' },
  { id: 'dnp3-tcp', pattern: 'dnp3(?:[\\s/_-]*(?:over[\\s/_-]*)?(?:tcp|ip))?' },
  { id: 'ethernet-ip', pattern: 'ethernet[\\s/_-]*ip' },
  { id: 'slmp-tcp', pattern: 'slmp(?:[\\s/_-]*tcp)?' },
  { id: 'slmp-tcp', pattern: 'mc[\\s/_-]*protocol' },
  { id: 'ethercat', pattern: 'ether[\\s_-]*cat' },
  { id: 'mqtt', pattern: 'mqtts?' },
  { id: 'mqtt', pattern: 'এমকিউটিটি' },
  { id: 'raw-tcp', pattern: 'raw[\\s/_-]*tcp' },
  { id: 'tcp-json', pattern: 'tcp[\\s/_-]*json' },
  { id: 'siemens-s7', pattern: 's7(?!\\s*-\\s*\\d)' },
]);

const DEVICE_TYPE_GROUPS = Object.freeze([
  {
    canonical: 'VFD',
    aliases: [
      'variable frequency drives', 'variable frequency drive',
      'frequency drives', 'frequency drive',
      'motor drives', 'motor drive',
      'ac drives', 'ac drive',
      'vfds', 'vfd', 'inverters', 'inverter', 'vsds', 'vsd', 'drives', 'drive',
      'ফ্রিকোয়েন্সি ড্রাইভ', 'ভিএফডি', 'ইনভার্টার', 'ড্রাইভ',
    ],
  },
  {
    canonical: 'Energy Meter',
    aliases: [
      'energy meters', 'energy meter',
      'power meters', 'power meter',
      'smart meters', 'smart meter',
      'kwh meters', 'kwh meter',
      'electrical meters', 'electrical meter',
      'panel meters', 'panel meter',
      'power analyzers', 'power analyzer',
      'multimeters', 'multimeter',
      'analyzers', 'analyzer',
      'meters', 'meter',
      'energy',
      'এনার্জি মিটার', 'পাওয়ার মিটার', 'বিদ্যুৎ মিটার', 'মিটার',
    ],
  },
  {
    canonical: 'PLC',
    aliases: [
      'programmable logic controllers', 'programmable logic controller',
      'logic controllers', 'logic controller',
      'plcs', 'plc',
      'পিএলসি',
    ],
  },
  {
    canonical: 'HMI',
    aliases: [
      'touch panels', 'touch panel',
      'operator panels', 'operator panel',
      'display panels', 'display panel',
      'hmis', 'hmi',
      'এইচএমআই',
    ],
  },
  {
    canonical: 'VAV controller',
    aliases: [
      'vav controllers', 'vav controller',
      'vav boxes', 'vav box',
      'damper actuators', 'damper actuator',
      'actuators', 'actuator',
      'dampers', 'damper',
      'vavs', 'vav',
      'ভিএভি', 'ড্যাম্পার', 'অ্যাকচুয়েটর',
    ],
  },
  {
    canonical: 'Temperature Controller',
    aliases: [
      'temperature controllers', 'temperature controller',
      'temp controllers', 'temp controller',
      'pid controllers', 'pid controller',
      'thermostats', 'thermostat',
      'তাপমাত্রা কন্ট্রোলার',
    ],
  },
  {
    canonical: 'Servo',
    aliases: ['servo drives', 'servo drive', 'servo motors', 'servo motor', 'servos', 'servo'],
  },
  {
    canonical: 'Sensor',
    aliases: [
      'temperature sensors', 'temperature sensor',
      'humidity sensors', 'humidity sensor',
      'pressure sensors', 'pressure sensor',
      'level sensors', 'level sensor',
      'flow sensors', 'flow sensor',
      'flow meters', 'flow meter',
      'transmitters', 'transmitter',
      'sensors', 'sensor',
      'সেন্সর', 'ট্রান্সমিটার',
    ],
  },
  {
    canonical: 'Chiller',
    aliases: ['chillers', 'chiller', 'ahus', 'ahu', 'hvacs', 'hvac', 'চিলার'],
  },
  {
    canonical: 'UPS',
    aliases: ['uninterruptible power supplies', 'uninterruptible power supply', 'upses', 'ups', 'ইউপিএস'],
  },
  {
    canonical: 'Protection Relay',
    aliases: [
      'protection relays', 'protection relay',
      'circuit breakers', 'circuit breaker',
      'relays', 'relay',
      'breakers', 'breaker',
      'রিলে', 'ব্রেকার',
    ],
  },
  {
    canonical: 'Remote I/O',
    aliases: [
      'remote i/os', 'remote i/o', 'remote ios', 'remote io',
      'i/o modules', 'i/o module', 'io modules', 'io module',
      'digital i/o', 'digital io', 'analog i/o', 'analog io',
      'আইও',
    ],
  },
  {
    canonical: 'Generator',
    aliases: [
      'diesel generators', 'diesel generator',
      'generators', 'generator',
      'gensets', 'genset',
      'জেনারেটর',
    ],
  },
  {
    canonical: 'Pump',
    aliases: [
      'water pumps', 'water pump',
      'booster pumps', 'booster pump',
      'pumps', 'pump',
      'পাম্প',
    ],
  },
]);

const NON_DEVICE_WORDS = new Set([
  'from', 'to', 'in', 'on', 'at', 'with', 'via', 'by', 'using', 'use', 'uses',
  'and', 'or', 'the', 'a', 'an', 'of', 'for', 'will', 'connect', 'connected',
  'protocol', 'protocols', 'port', 'ports', 'baud', 'com', 'slave', 'unit',
  'channel', 'bus', 'sub', 'scada', 'project', 'projects', 'factory', 'plant',
  'building', 'floor', 'zone', 'area', 'room', 'panel', 'line', 'there', 'are',
  'is', 'be', 'all', 'total', 'max', 'limit', 'tag', 'tags', 'modbus', 'rtu',
  'tcp', 'ascii', 'rs485', 'rs', 'ip', 'mqtt', 'opc', 'ua', 'bacnet', 'dnp3',
  'slmp', 'ethercat', 'theke', 'hobe', 'thakbe', 'holo', 'number', 'no', 'id',
]);

const SUB_SCADA_NOISE = new Set([
  'null', 'none', 'n/a', 'na', 'unknown', 'unspecified', 'tbd', 'etc',
  'sub scada', 'sub-scada', 'subscada', 'sub scadas', 'sub-scadas',
  'scada', 'project', 'projects', 'system', 'systems',
]);

function convertBanglaDigits(value) {
  return String(value ?? '').replace(/[০-৯]/g, ch => BANGLA_DIGITS[ch] ?? ch);
}

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function compactLower(value) {
  return convertBanglaDigits(value)
    .toLowerCase()
    .replace(/[^a-z0-9\u0980-\u09ff]+/g, '');
}

function normalizeSpaced(value) {
  return convertBanglaDigits(value)
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ')
    .trim();
}

// Build lookup map & sorted regex pattern for known device type aliases.
const ALIAS_TO_CANONICAL = new Map();
const ALL_DEVICE_ALIASES = [];
for (const group of DEVICE_TYPE_GROUPS) {
  ALIAS_TO_CANONICAL.set(compactLower(group.canonical), group.canonical);
  for (const alias of group.aliases) {
    ALIAS_TO_CANONICAL.set(compactLower(alias), group.canonical);
    ALIAS_TO_CANONICAL.set(normalizeSpaced(alias), group.canonical);
    ALL_DEVICE_ALIASES.push(alias);
  }
}
ALL_DEVICE_ALIASES.sort((a, b) => b.length - a.length);

function aliasToPattern(alias) {
  return escapeRegex(alias).replace(/\s+/g, '[\\s-]+');
}

const KNOWN_TYPE_ALTERNATION = ALL_DEVICE_ALIASES.map(aliasToPattern).join('|');

function canonicalizeDeviceType(rawType) {
  if (typeof rawType !== 'string') return '';
  const trimmed = rawType.trim();
  if (!trimmed) return '';
  const spaced = normalizeSpaced(trimmed);
  if (ALIAS_TO_CANONICAL.has(spaced)) return ALIAS_TO_CANONICAL.get(spaced);
  const compact = compactLower(trimmed);
  if (ALIAS_TO_CANONICAL.has(compact)) return ALIAS_TO_CANONICAL.get(compact);
  // Strip simple trailing plural 's' for custom types like "Boilers" -> "Boiler"
  if (compact.length > 3 && compact.endsWith('s')) {
    const singularCompact = compact.slice(0, -1);
    if (ALIAS_TO_CANONICAL.has(singularCompact)) return ALIAS_TO_CANONICAL.get(singularCompact);
  }
  return trimmed;
}

function deviceTypeMatchKey(rawType) {
  const canonical = canonicalizeDeviceType(rawType);
  return compactLower(canonical);
}

/**
 * Resolve a clean display label for a canonical protocol ID.
 * @param {string | null | undefined} protocolId
 * @returns {string}
 */
export function getProtocolLabel(protocolId) {
  if (typeof protocolId !== 'string' || !protocolId.trim()) return '';
  const norm = protocolId.trim().toLowerCase();
  if (PROTOCOL_LABELS[norm]) return PROTOCOL_LABELS[norm];
  return protocolId.trim();
}

function cleanSubScadaName(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/^[\s"'“”‘’`•*\-–—]+|[\s"'“”‘’`,.;:!?\u0964()[\]]+$/g, '')
    .replace(/^\d+[.)]\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || cleaned.length > MAX_SUB_SCADA_NAME_LEN) return null;
  if (/^\d+$/.test(cleaned)) return null;
  if (SUB_SCADA_NOISE.has(cleaned.toLowerCase())) return null;
  return cleaned;
}

/**
 * Extract Sub-SCADA project names from BOTH AI JSON (`subScadas`) and deterministic
 * English / Bangla / Banglish prompt patterns.
 * Deduplicates case-insensitively, preserves clean capitalization/user spelling, caps at 25.
 *
 * @param {string} prompt
 * @param {unknown} [aiSubScadas]
 * @returns {string[]}
 */
export function extractSubScadaNamesFromPrompt(prompt, aiSubScadas = []) {
  const text = typeof prompt === 'string' ? prompt : '';
  const quotedFromPrompt = [];
  const unquotedFromPrompt = [];

  if (text.trim()) {
    // Match introducers like:
    //  sub scada "ETP SCADA", "Power SCADA", "machine scada"
    //  sub-scada: ETP SCADA, Power SCADA and Machine SCADA
    //  3 sub scada projects named "ETP SCADA", "Power SCADA"
    //  sub scada thakbe "ETP SCADA", "Power SCADA"
    //  সাব স্কাডা হলো "ETP SCADA", "Power SCADA"
    const introRegex =
      /(?:sub[\s-]*scadas?(?:\s+(?:projects?|systems?|modules?|panels?|names?))?|সাব[\s-]*স্কাডা(?:গুলো)?)(?:\s+(?:is|are|named|called|name|names|will\s+be|like|include|including|as|with|thakbe|hobe|holo|gulo|নাম|হলো|হবে|থাকবে))*\s*(?:[:=—–-]\s*|\s+)/gi;

    let match;
    while ((match = introRegex.exec(text)) !== null) {
      const afterStart = match.index + match[0].length;
      const tail = text.slice(afterStart);
      if (!tail.trim()) continue;

      // Case 1: Quoted list immediately following the introducer
      const quotedListMatch = tail.match(
        /^(?:["“‘'`][^"”’'`\r\n]{1,160}["”’'`])(?:\s*(?:,|\/|&|\band\b|\bএবং\b|\bও\b)\s*["“‘'`][^"”’'`\r\n]{1,160}["”’'`])*/i,
      );
      if (quotedListMatch && quotedListMatch[0]) {
        const qItemRegex = /["“‘'`]([^"”’'`\r\n]{1,160})["”’'`]/g;
        let qm;
        while ((qm = qItemRegex.exec(quotedListMatch[0])) !== null) {
          const clean = cleanSubScadaName(qm[1]);
          if (clean) quotedFromPrompt.push(clean);
        }
        continue;
      }

      // Case 2: Unquoted comma / "and" separated list up to sentence or major clause break
      const clauseEndMatch = tail.match(
        /[.;!\u0964\r\n]|(?:\b(?:where|which|with\s+\d+|there\s+are|and\s+(?:there|vfd|hmi|plc|energy|\d+))\b)/i,
      );
      const rawClause = clauseEndMatch ? tail.slice(0, clauseEndMatch.index) : tail;
      // Guard against prose like "sub scada for this factory" when no real names appear
      if (/^(?:for|in|of|to|from|on|at|will|should|can|need|needs)\b/i.test(rawClause.trim())) {
        continue;
      }

      const parts = rawClause
        .split(/\s*(?:,|\/|&|\band\b|\bএবং\b|\bও\b)\s*/i)
        .map(cleanSubScadaName)
        .filter(Boolean);

      for (const part of parts) {
        // Avoid accidentally capturing long prose sentences (> 6 words)
        if (part.split(/\s+/).length <= 6) {
          unquotedFromPrompt.push(part);
        }
      }
    }
  }

  const fromAi = Array.isArray(aiSubScadas)
    ? aiSubScadas.map(cleanSubScadaName).filter(Boolean)
    : [];

  // Priority order for preserving spelling/capitalization on case-insensitive dedupe:
  // 1. Explicitly quoted names in user prompt (exact user spelling)
  // 2. AI-extracted clean names
  // 3. Unquoted prompt names
  const orderedCandidates = [...quotedFromPrompt, ...fromAi, ...unquotedFromPrompt];
  const seen = new Set();
  const result = [];

  for (const name of orderedCandidates) {
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(name);
    if (result.length >= MAX_SUB_SCADAS) break;
  }

  return result;
}

function resolveProtocolCandidate(rawText, fallbackCanonicalId, resolveProtocolFn) {
  if (typeof resolveProtocolFn === 'function') {
    if (rawText) {
      const direct = resolveProtocolFn(rawText);
      if (typeof direct === 'string' && direct.trim()) {
        return direct.trim();
      }
    }
    if (fallbackCanonicalId) {
      const viaCanonical = resolveProtocolFn(fallbackCanonicalId);
      if (typeof viaCanonical === 'string' && viaCanonical.trim()) {
        return viaCanonical.trim();
      }
    }
    return null;
  }
  return fallbackCanonicalId || (typeof rawText === 'string' ? rawText.trim().toLowerCase() : null) || null;
}

function findProtocolAnchors(normalizedText, resolveProtocolFn) {
  const combinedSource = PROTOCOL_PATTERNS.map((p, idx) => `(?<p${idx}>${p.pattern})`).join('|');
  const regex = new RegExp(`(?<![A-Za-z0-9])(?:${combinedSource})(?![A-Za-z0-9])`, 'gi');
  const anchors = [];
  let match;

  while ((match = regex.exec(normalizedText)) !== null) {
    let matchedCanonicalId = null;
    if (match.groups) {
      for (let i = 0; i < PROTOCOL_PATTERNS.length; i += 1) {
        if (match.groups[`p${i}`] !== undefined) {
          matchedCanonicalId = PROTOCOL_PATTERNS[i].id;
          break;
        }
      }
    }
    if (!matchedCanonicalId) continue;

    // For bare 's7', require nearby protocol context so we don't match arbitrary tokens
    if (matchedCanonicalId === 'siemens-s7' && /^s7$/i.test(match[0])) {
      const prefix = normalizedText.slice(Math.max(0, match.index - 24), match.index);
      if (!/(?:with|via|using|use|in|on|over|protocol|by|to)\s*$/i.test(prefix)) {
        continue;
      }
    }

    const verifiedProtocol = resolveProtocolCandidate(match[0], matchedCanonicalId, resolveProtocolFn);
    if (!verifiedProtocol) continue;

    anchors.push({
      start: match.index,
      end: match.index + match[0].length,
      raw: match[0],
      protocol: verifiedProtocol,
      protocolLabel: getProtocolLabel(verifiedProtocol),
    });
  }

  return anchors;
}

function isNextWordDeviceType(segment, afterIndex) {
  const rest = segment.slice(afterIndex);
  const nextWordMatch = rest.match(/^\s+([A-Za-z\u0980-\u09ff][A-Za-z0-9/\u0980-\u09ff-]*)/);
  if (!nextWordMatch) return false;
  const word = nextWordMatch[1];
  const key = compactLower(word);
  if (ALIAS_TO_CANONICAL.has(key)) return true;
  // Also check two-word alias like "energy meter"
  const twoWordMatch = rest.match(/^\s+([A-Za-z\u0980-\u09ff]+\s+[A-Za-z\u0980-\u09ff]+)/);
  if (twoWordMatch && ALIAS_TO_CANONICAL.has(normalizeSpaced(twoWordMatch[1]))) return true;
  return false;
}

function extractRangesFromClause(clause) {
  if (!clause || !clause.trim()) return [];
  const results = [];
  const consumed = [];

  const isConsumed = (start, end) =>
    consumed.some(span => start < span.end && end > span.start);

  const markConsumed = (start, end) => {
    consumed.push({ start, end });
  };

  // 1. Known device types — explicit ranges:
  //    e.g., "VFD 1 to vfd 20", "VFD 21 to 25", "energy 1 to energy meter 10", "HMI 1-5", "VFD 1..20", "VFD 1 theke 20"
  const knownRangeRegex = new RegExp(
    `(?<![A-Za-z0-9\\u0980-\\u09ff])(${KNOWN_TYPE_ALTERNATION})\\s*(?:#|-)?\\s*(\\d+)\\s*(?:\\b(?:to|thru|through|theke)\\b|থেকে|\\.\\.|[-–—])\\s*(?:(${KNOWN_TYPE_ALTERNATION})\\s*(?:#|-)?)?\\s*(\\d+)(?!\\d)`,
    'gi',
  );

  let match;
  while ((match = knownRangeRegex.exec(clause)) !== null) {
    const startPos = match.index;
    const endPos = match.index + match[0].length;
    if (isConsumed(startPos, endPos)) continue;

    const rawType1 = match[1];
    const rawType2 = match[3] || '';
    const startNum = Number.parseInt(match[2], 10);
    const endNum = Number.parseInt(match[4], 10);
    if (!Number.isInteger(startNum) || !Number.isInteger(endNum) || startNum < 1 || endNum < 1) {
      continue;
    }

    const canon1 = canonicalizeDeviceType(rawType1);
    const canon2 = rawType2 ? canonicalizeDeviceType(rawType2) : '';
    const deviceType = canon2 && rawType2.length > rawType1.length ? canon2 : (canon1 || canon2);

    results.push({
      deviceType,
      startIndex: Math.min(startNum, endNum),
      endIndex: Math.max(startNum, endNum),
      pos: startPos,
    });
    markConsumed(startPos, endPos);
  }

  // 2. Fallback generic custom device types — explicit ranges:
  //    e.g., "Boiler 1 to 4", "Comp 1-3"
  const genericRangeRegex =
    /(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9_-]{1,30})\s*(?:#|-)?\s*(\d+)\s*(?:\b(?:to|thru|through|theke)\b|থেকে|\.\.|[-–—])\s*(?:([A-Za-z][A-Za-z0-9_-]{1,30})\s*(?:#|-)?)?\s*(\d+)(?!\d)/gi;

  while ((match = genericRangeRegex.exec(clause)) !== null) {
    const startPos = match.index;
    const endPos = match.index + match[0].length;
    if (isConsumed(startPos, endPos)) continue;

    const word1 = match[1];
    if (NON_DEVICE_WORDS.has(word1.toLowerCase())) continue;

    const startNum = Number.parseInt(match[2], 10);
    const endNum = Number.parseInt(match[4], 10);
    if (!Number.isInteger(startNum) || !Number.isInteger(endNum) || startNum < 1 || endNum < 1) {
      continue;
    }

    const deviceType = canonicalizeDeviceType(word1);
    results.push({
      deviceType,
      startIndex: Math.min(startNum, endNum),
      endIndex: Math.max(startNum, endNum),
      pos: startPos,
    });
    markConsumed(startPos, endPos);
  }

  // 3. Known device types — single numbered device index:
  //    e.g., "VFD 5 in Modbus TCP", "HMI #8 with OPC UA"
  const knownSingleRegex = new RegExp(
    `(?<![A-Za-z0-9\\u0980-\\u09ff])(${KNOWN_TYPE_ALTERNATION})\\s*(?:#|-)?\\s*(\\d+)(?!\\d)`,
    'gi',
  );

  while ((match = knownSingleRegex.exec(clause)) !== null) {
    const startPos = match.index;
    const endPos = match.index + match[0].length;
    if (isConsumed(startPos, endPos)) continue;

    // Guard: reject count syntax like "40 VFD 8 HMI" where "8" is followed by another device type
    if (isNextWordDeviceType(clause, endPos)) continue;

    const idxNum = Number.parseInt(match[2], 10);
    if (!Number.isInteger(idxNum) || idxNum < 1) continue;

    const deviceType = canonicalizeDeviceType(match[1]);
    results.push({
      deviceType,
      startIndex: idxNum,
      endIndex: idxNum,
      pos: startPos,
    });
    markConsumed(startPos, endPos);
  }

  // 4. Explicit "all <deviceType>" clause: e.g., "all VFDs in Modbus RTU"
  const allTypeRegex = new RegExp(
    `(?<![A-Za-z0-9\\u0980-\\u09ff])(?:all|সব)\\s+(?:the\\s+)?(${KNOWN_TYPE_ALTERNATION})(?![A-Za-z0-9\\u0980-\\u09ff])`,
    'gi',
  );

  while ((match = allTypeRegex.exec(clause)) !== null) {
    const startPos = match.index;
    const endPos = match.index + match[0].length;
    if (isConsumed(startPos, endPos)) continue;

    const deviceType = canonicalizeDeviceType(match[1]);
    results.push({
      deviceType,
      startIndex: 1,
      endIndex: 100000,
      pos: startPos,
    });
    markConsumed(startPos, endPos);
  }

  results.sort((a, b) => a.pos - b.pos);
  return results.map(({ deviceType, startIndex, endIndex }) => ({
    deviceType,
    startIndex,
    endIndex,
  }));
}

function sliceAfterLastSentenceBoundary(text) {
  // Find the last sentence-ending delimiter (period not inside a number or '..', semicolon, newline, '?', '!', Bangla Dari '।')
  let lastBreak = -1;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === ';' || ch === '\n' || ch === '\r' || ch === '!' || ch === '?' || ch === '\u0964') {
      lastBreak = i;
    } else if (ch === '.') {
      const prev = text[i - 1] || '';
      const next = text[i + 1] || '';
      const isRangeDots = prev === '.' || next === '.';
      const isDecimalOrIp = /\d/.test(prev) && /\d/.test(next);
      if (!isRangeDots && !isDecimalOrIp) {
        lastBreak = i;
      }
    }
  }
  return lastBreak >= 0 ? text.slice(lastBreak + 1) : text;
}

function sliceBeforeNextSentenceBoundary(text) {
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === ';' || ch === '\n' || ch === '\r' || ch === '!' || ch === '?' || ch === '\u0964') {
      return text.slice(0, i);
    }
    if (ch === '.') {
      const prev = text[i - 1] || '';
      const next = text[i + 1] || '';
      const isRangeDots = prev === '.' || next === '.';
      const isDecimalOrIp = /\d/.test(prev) && /\d/.test(next);
      if (!isRangeDots && !isDecimalOrIp) {
        return text.slice(0, i);
      }
    }
  }
  return text;
}

function parsePositiveIndex(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'boolean') return null;
  const converted = convertBanglaDigits(value).trim();
  const num = Number.parseInt(converted, 10);
  return Number.isInteger(num) && num >= 1 ? num : null;
}

/**
 * Parse range-based protocol assignments from BOTH AI JSON (`protocolAssignments`)
 * and a deterministic parser supporting English, Bangla, and Banglish prompts.
 *
 * @param {string} prompt
 * @param {Array<{ deviceType?: string, startIndex?: number, endIndex?: number, protocol?: string }>} [aiProtocolAssignments]
 * @param {(rawProtocol: string) => string | null} [resolveProtocolFn]
 * @returns {Array<{ deviceType: string, startIndex: number, endIndex: number, protocol: string, protocolLabel: string }>}
 */
export function extractProtocolRangesFromPrompt(
  prompt,
  aiProtocolAssignments = [],
  resolveProtocolFn = null,
) {
  const normalizedPrompt = convertBanglaDigits(typeof prompt === 'string' ? prompt : '');
  const deterministicRanges = [];

  if (normalizedPrompt.trim()) {
    const anchors = findProtocolAnchors(normalizedPrompt, resolveProtocolFn);
    let prevEnd = 0;

    for (let i = 0; i < anchors.length; i += 1) {
      const anchor = anchors[i];
      const rawBefore = normalizedPrompt.slice(prevEnd, anchor.start);
      const beforeClause = sliceAfterLastSentenceBoundary(rawBefore);
      let matched = extractRangesFromClause(beforeClause);

      // Support prefix style: "Modbus RTU: VFD 1 to 20, HMI 1 to 5"
      if (matched.length === 0) {
        const nextBoundary = i + 1 < anchors.length ? anchors[i + 1].start : normalizedPrompt.length;
        const rawAfter = normalizedPrompt.slice(anchor.end, nextBoundary);
        if (/^\s*(?:[:—–-]|for\b)/i.test(rawAfter)) {
          const afterClause = sliceBeforeNextSentenceBoundary(rawAfter);
          matched = extractRangesFromClause(afterClause);
          if (matched.length > 0) {
            prevEnd = anchor.end + afterClause.length;
          } else {
            prevEnd = anchor.end;
          }
        } else {
          prevEnd = anchor.end;
        }
      } else {
        prevEnd = anchor.end;
      }

      for (const r of matched) {
        deterministicRanges.push({
          deviceType: r.deviceType,
          startIndex: r.startIndex,
          endIndex: r.endIndex,
          protocol: anchor.protocol,
          protocolLabel: anchor.protocolLabel,
        });
      }
    }
  }

  // Normalize AI-supplied protocolAssignments
  const aiRanges = [];
  if (Array.isArray(aiProtocolAssignments)) {
    for (const item of aiProtocolAssignments) {
      if (!item || typeof item !== 'object') continue;
      const rawType = typeof item.deviceType === 'string' ? item.deviceType.trim() : '';
      if (!rawType) continue;
      const startIdx = parsePositiveIndex(item.startIndex ?? item.start ?? item.from ?? item.index);
      const endIdx = parsePositiveIndex(item.endIndex ?? item.end ?? item.to ?? item.index ?? startIdx);
      if (!startIdx || !endIdx) continue;

      const rawProto = typeof item.protocol === 'string' ? item.protocol.trim() : '';
      if (!rawProto) continue;
      // Find canonical fallback from patterns if rawProto has variants like "MODBUS RTU 485"
      const protoAnchors = findProtocolAnchors(convertBanglaDigits(rawProto), null);
      const fallbackId = protoAnchors.length > 0 ? protoAnchors[0].protocol : null;
      const verified = resolveProtocolCandidate(rawProto, fallbackId, resolveProtocolFn);
      if (!verified) continue;

      aiRanges.push({
        deviceType: canonicalizeDeviceType(rawType),
        startIndex: Math.min(startIdx, endIdx),
        endIndex: Math.max(startIdx, endIdx),
        protocol: verified,
        protocolLabel: getProtocolLabel(verified),
      });
    }
  }

  // Combine AI ranges + deterministic ranges, deduplicating identical entries.
  // Deterministic ranges are placed AFTER AI ranges so on any overlap, deterministic prompt parsing wins.
  const combined = [];
  const seenExact = new Set();

  for (const r of [...aiRanges, ...deterministicRanges]) {
    const key = `${deviceTypeMatchKey(r.deviceType)}|${r.startIndex}|${r.endIndex}|${r.protocol}`;
    if (seenExact.has(key)) continue;
    seenExact.add(key);
    combined.push(r);
  }

  return combined;
}

/**
 * Apply verified range-based protocol assignments to serially generated devices.
 * Pure function: returns new device objects without mutating inputs and NEVER alters `brand` or `model`.
 *
 * @param {Array<object>} devices
 * @param {Array<{ deviceType: string, startIndex: number, endIndex: number, protocol: string, protocolLabel?: string }>} rangeAssignments
 * @param {(rawProtocol: string) => string | null} [resolveProtocolFn]
 * @returns {{ devices: Array<object>, summary: object }}
 */
export function applyProtocolRangesToDevices(
  devices = [],
  rangeAssignments = [],
  resolveProtocolFn = null,
) {
  const inputDevices = Array.isArray(devices) ? devices : [];
  const ranges = Array.isArray(rangeAssignments) ? rangeAssignments : [];

  // Pre-validate ranges and detect canonical deviceTypes governed by explicit partial ranges
  // (excluding wildcard/all rules like startIndex === 1 && endIndex >= 99999) so speculative
  // group-level protocols from an LLM cannot leak onto unassigned tail devices.
  const normalizedRanges = [];
  const partialRangeTypeKeys = new Set();

  for (const range of ranges) {
    if (!range || typeof range !== 'object') continue;
    const targetTypeKey = deviceTypeMatchKey(range.deviceType);
    if (!targetTypeKey) continue;

    const rawStart = parsePositiveIndex(range.startIndex);
    const rawEnd = parsePositiveIndex(range.endIndex);
    if (!rawStart || !rawEnd) continue;

    const startIdx = Math.min(rawStart, rawEnd);
    const endIdx = Math.max(rawStart, rawEnd);

    const verifiedProtocol = resolveProtocolCandidate(range.protocol, range.protocol, resolveProtocolFn);
    if (!verifiedProtocol) continue;
    const protocolLabel = range.protocolLabel || getProtocolLabel(verifiedProtocol);

    const isWildcardAll = startIdx === 1 && endIdx >= 99999;
    if (!isWildcardAll) {
      partialRangeTypeKeys.add(targetTypeKey);
    }

    normalizedRanges.push({
      deviceType: range.deviceType,
      targetTypeKey,
      startIdx,
      endIdx,
      verifiedProtocol,
      protocolLabel,
    });
  }

  // Assign deterministic 1-based serial index per canonical deviceType
  const serialCounters = new Map();
  const clonedDevices = inputDevices.map(dev => {
    const typeKey = deviceTypeMatchKey(dev?.deviceType || dev?.name || '');
    const nextIdx = (serialCounters.get(typeKey) || 0) + 1;
    serialCounters.set(typeKey, nextIdx);

    const hasPartialRangeForType = partialRangeTypeKeys.has(typeKey);
    const existingProtocol = !hasPartialRangeForType && typeof dev?.protocol === 'string' && dev.protocol.trim()
      ? dev.protocol.trim()
      : null;

    return {
      dev: {
        ...dev,
        protocol: existingProtocol,
        protocolLabel: existingProtocol ? (dev?.protocolLabel || getProtocolLabel(existingProtocol)) : null,
      },
      typeKey,
      serialIndex: nextIdx,
    };
  });

  const rangeSummaries = [];

  for (const range of normalizedRanges) {
    let matchedCount = 0;
    for (const entry of clonedDevices) {
      if (
        entry.typeKey === range.targetTypeKey &&
        entry.serialIndex >= range.startIdx &&
        entry.serialIndex <= range.endIdx
      ) {
        entry.dev.protocol = range.verifiedProtocol;
        entry.dev.protocolLabel = range.protocolLabel;
        matchedCount += 1;
      }
    }

    rangeSummaries.push({
      deviceType: range.deviceType,
      startIndex: range.startIdx,
      endIndex: range.endIdx,
      protocol: range.verifiedProtocol,
      protocolLabel: range.protocolLabel,
      matchedCount,
    });
  }

  const finalDevices = clonedDevices.map(entry => entry.dev);
  const byProtocol = {};
  let totalAssigned = 0;
  let totalUnassigned = 0;

  for (const d of finalDevices) {
    if (d.protocol) {
      totalAssigned += 1;
      byProtocol[d.protocol] = (byProtocol[d.protocol] || 0) + 1;
    } else {
      totalUnassigned += 1;
    }
  }

  return {
    devices: finalDevices,
    summary: {
      totalAssigned,
      totalUnassigned,
      byProtocol,
      ranges: rangeSummaries,
    },
  };
}

/**
 * Return safe default connection parameters for a verified protocol ID without fabricating
 * host IPs or COM ports (`host: ''`, `serialPath: ''`) so `configuration_status` stays `'incomplete'`
 * until the engineer selects Brand/Model and fills the endpoint.
 *
 * @param {string | null | undefined} protocolId
 * @param {number} [index=1]
 * @returns {Record<string, unknown>}
 */
export function getDefaultConnectionParamsForProtocol(protocolId, index = 1) {
  if (typeof protocolId !== 'string' || !protocolId.trim()) {
    return {};
  }
  const proto = protocolId.trim().toLowerCase();
  const safeIndex = Number.isInteger(index) && index >= 1 ? index : 1;

  switch (proto) {
    case 'modbus-rtu':
    case 'modbus-rtu-rs485':
      return {
        serialPath: '',
        baudRate: 9600,
        parity: 'none',
        dataBits: 8,
        stopBits: 1,
        unitId: Math.min(247, Math.max(1, safeIndex)),
      };
    case 'modbus-ascii':
      return {
        serialPath: '',
        baudRate: 9600,
        parity: 'even',
        dataBits: 7,
        stopBits: 1,
        unitId: Math.min(247, Math.max(1, safeIndex)),
      };
    case 'modbus-tcp':
      return {
        host: '',
        port: 502,
        unitId: 1,
      };
    case 'siemens-s7':
      return {
        host: '',
        port: 102,
        rack: 0,
        slot: 1,
      };
    case 'opc-ua-native':
    case 'opc-ua':
      return {
        host: '',
        port: 4840,
      };
    case 'mqtt':
      return {
        host: '',
        port: 1883,
      };
    case 'bacnet-mstp':
      return {
        serialPath: '',
        baudRate: 38400,
        parity: 'none',
        dataBits: 8,
        stopBits: 1,
      };
    case 'dnp3-tcp':
      return {
        host: '',
        port: 20000,
      };
    case 'dnp3-serial':
      return {
        serialPath: '',
        baudRate: 9600,
        parity: 'none',
        dataBits: 8,
        stopBits: 1,
      };
    case 'ethernet-ip':
      return {
        host: '',
        port: 44818,
      };
    case 'slmp-tcp':
      return {
        host: '',
        port: 5000,
      };
    case 'ethercat':
      return {};
    case 'raw-tcp':
      return {
        host: '',
        port: 4001,
      };
    case 'tcp-json':
      return {
        host: '',
        port: 9000,
      };
    default:
      return {};
  }
}
