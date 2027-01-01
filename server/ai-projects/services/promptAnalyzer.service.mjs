// Prompt Analyzer Service — Clean Application Layer
// Parses English, Bangla, and Banglish industrial SCADA prompts using the configured AIProvider
// and strictly verifies extracted device types, brands, models, and protocols against the
// Device Knowledge Catalogue (SQLite) & Protocol Catalog.

import {
  extractSubScadaNamesFromPrompt,
  extractProtocolRangesFromPrompt,
  applyProtocolRangesToDevices,
  getProtocolLabel,
} from '../domain/promptRangeParser.mjs';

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

const MAX_PER_GROUP = 200;
const MAX_TOTAL_DEVICES = 500;

const DEVICE_TYPE_SYNONYMS = [
  {
    canonical: 'VFD',
    aliases: [
      'vfd', 'vfds', 'inverter', 'inverters', 'frequency drive', 'variable frequency drive',
      'ac drive', 'vsd', 'motor drive', 'drive', 'drives',
      'ভিএফডি', 'ইনভার্টার', 'ড্রাইভ', 'ফ্রিকোয়েন্সি ড্রাইভ',
    ],
  },
  {
    canonical: 'Energy Meter',
    aliases: [
      'energy meter', 'energy meters', 'power meter', 'power meters', 'smart meter', 'kwh meter',
      'electrical meter', 'meter', 'meters', 'multimeter', 'panel meter', 'analyzer', 'power analyzer',
      'এনার্জি মিটার', 'পাওয়ার মিটার', 'মিটার', 'বিদ্যুৎ মিটার',
    ],
  },
  {
    canonical: 'PLC',
    aliases: [
      'plc', 'plcs', 'programmable logic controller', 'logic controller',
      'পিএলসি',
    ],
  },
  {
    canonical: 'VAV controller',
    aliases: [
      'vav', 'vav controller', 'vav box', 'damper actuator', 'actuator', 'damper',
      'ভিএভি', 'ড্যাম্পার', 'অ্যাকচুয়েটর',
    ],
  },
  {
    canonical: 'HMI',
    aliases: [
      'hmi', 'hmis', 'touch panel', 'operator panel', 'display panel',
      'এইচএমআই',
    ],
  },
  {
    canonical: 'Temperature Controller',
    aliases: [
      'temperature controller', 'temp controller', 'pid controller', 'thermostat',
      'তাপমাত্রা কন্ট্রোলার',
    ],
  },
  {
    canonical: 'Sensor',
    aliases: [
      'sensor', 'sensors', 'temperature sensor', 'humidity sensor', 'pressure sensor',
      'level sensor', 'flow sensor', 'flow meter', 'transmitter', 'transmitters',
      'সেন্সর', 'ট্রান্সমিটার',
    ],
  },
  {
    canonical: 'Chiller',
    aliases: ['chiller', 'chillers', 'ahu', 'hvac', 'চিলার'],
  },
  {
    canonical: 'UPS',
    aliases: ['ups', 'uninterruptible power supply', 'ইউপিএস'],
  },
  {
    canonical: 'Protection Relay',
    aliases: ['relay', 'relays', 'protection relay', 'breaker', 'circuit breaker', 'রিলে', 'ব্রেকার'],
  },
  {
    canonical: 'Remote I/O',
    aliases: ['remote io', 'remote i/o', 'io module', 'i/o module', 'digital io', 'analog io', 'আইও'],
  },
  {
    canonical: 'Generator',
    aliases: ['generator', 'generators', 'genset', 'diesel generator', 'জেনারেটর'],
  },
  {
    canonical: 'Pump',
    aliases: ['pump', 'pumps', 'water pump', 'booster pump', 'পাম্প'],
  },
];

const PROTOCOL_SYNONYMS = [
  { id: 'modbus-tcp', aliases: ['modbus tcp', 'modbus tcp ip', 'modbus tcp/ip', 'modbustcp', 'modbus-tcp', 'modbus_tcp', 'mb tcp', 'modbus/tcp'] },
  { id: 'modbus-rtu', aliases: ['modbus rtu', 'modbus rtu 485', 'modbus rtu rs485', 'modbus rtu rs-485', 'modbus-rtu-485', 'modbus 485', 'modbus rs485', 'modbus rs-485', 'modbusrtu', 'modbus-rtu', 'modbus_rtu', 'modbus-rtu-rs485', 'rs485', 'rs-485', 'rtu'] },
  { id: 'modbus-ascii', aliases: ['modbus ascii', 'modbusascii', 'modbus-ascii', 'modbus_ascii'] },
  { id: 'siemens-s7', aliases: ['siemens s7', 'siemens-s7', 's7', 's7comm', 's7 protocol', 's7 communication'] },
  { id: 'opc-ua-native', aliases: ['opc ua', 'opcua', 'opc-ua', 'opc_ua', 'opc-ua-native'] },
  { id: 'mqtt', aliases: ['mqtt', 'mqtts'] },
  { id: 'bacnet-mstp', aliases: ['bacnet', 'bacnet mstp', 'bacnet ms/tp', 'bacnet-mstp', 'bacnet/mstp'] },
  { id: 'dnp3-tcp', aliases: ['dnp3', 'dnp3 tcp', 'dnp3-tcp', 'dnp3 over ip', 'dnp3/ip', 'ieee 1815'] },
  { id: 'dnp3-serial', aliases: ['dnp3 serial', 'dnp3-serial', 'dnp3 rs485', 'dnp3 rs-485'] },
  { id: 'ethernet-ip', aliases: ['ethernet/ip', 'ethernet-ip', 'ethernet ip', 'enip', 'cip', 'allen-bradley', 'controllogix', 'compactlogix', 'micrologix'] },
  { id: 'slmp-tcp', aliases: ['slmp', 'slmp tcp', 'slmp-tcp', 'mc protocol', 'mitsubishi slmp'] },
  { id: 'ethercat', aliases: ['ethercat', 'ether cat'] },
  { id: 'raw-tcp', aliases: ['raw tcp', 'raw-tcp', 'rawtcp', 'raw_tcp'] },
  { id: 'tcp-json', aliases: ['tcp json', 'tcp-json', 'tcpjson', 'json lines'] },
];

/**
 * Convert Bangla numerals (০-৯) in text to ASCII digits (0-9).
 * @param {unknown} value
 * @returns {string}
 */
export function convertBanglaNumerals(value) {
  return String(value ?? '').replace(/[০-৯]/g, ch => BANGLA_DIGITS[ch] ?? ch);
}

function normalizeAsciiToken(value) {
  return convertBanglaNumerals(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function compactAsciiToken(value) {
  return convertBanglaNumerals(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

function normalizeUnicodeToken(value) {
  return convertBanglaNumerals(value)
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ')
    .trim();
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  const curr = new Array(b.length + 1);
  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j += 1) prev[j] = curr[j];
  }
  return prev[b.length];
}

function similarityScore(query, candidate) {
  const q = compactAsciiToken(query);
  const c = compactAsciiToken(candidate);
  if (!q || !c) return 0;
  if (q === c) return 1.0;
  if (c.includes(q) || q.includes(c)) {
    const ratio = Math.min(q.length, c.length) / Math.max(q.length, c.length);
    return 0.78 + ratio * 0.2;
  }
  const qTokens = new Set(normalizeAsciiToken(query).split(' ').filter(Boolean));
  const cTokens = new Set(normalizeAsciiToken(candidate).split(' ').filter(Boolean));
  let overlap = 0;
  for (const tok of qTokens) {
    if (cTokens.has(tok)) overlap += 1;
  }
  const tokenScore = qTokens.size && cTokens.size ? (2 * overlap) / (qTokens.size + cTokens.size) : 0;
  const dist = levenshtein(q, c);
  const editScore = Math.max(0, 1 - dist / Math.max(q.length, c.length));
  return Math.max(tokenScore * 0.9, editScore * 0.92);
}

function parsePositiveInt(value, fallback = null) {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'boolean') return fallback;
  const converted = convertBanglaNumerals(value).trim();
  const match = converted.match(/\d+/);
  if (!match) return fallback;
  const num = Number.parseInt(match[0], 10);
  return Number.isInteger(num) && num > 0 ? num : fallback;
}

function cleanOptionalString(value, maxLen = 120) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (['null', 'none', 'n/a', 'na', 'unknown', 'unspecified', 'tbd', '-'].includes(lower)) {
    return null;
  }
  return trimmed.slice(0, maxLen);
}

/**
 * Resolve a raw deviceType label (English / Bangla / Banglish) against `catalogOverview.types`.
 *
 * @param {string} rawType
 * @param {Array<{ id: number, code?: string, name: string }>} catalogTypes
 * @returns {{ typeId: number | null, typeName: string, verifiedInCatalog: boolean }}
 */
export function verifyDeviceTypeAgainstCatalog(rawType, catalogTypes = []) {
  const cleaned = cleanOptionalString(rawType, 100);
  if (!cleaned) {
    return { typeId: null, typeName: 'Device', verifiedInCatalog: false };
  }

  const uniNorm = normalizeUnicodeToken(cleaned);
  const asciiNorm = normalizeAsciiToken(cleaned);
  const asciiCompact = compactAsciiToken(cleaned);

  // 1. Check synonym table to find canonical industrial label
  let canonicalHint = null;
  for (const group of DEVICE_TYPE_SYNONYMS) {
    for (const alias of group.aliases) {
      const aliasUni = normalizeUnicodeToken(alias);
      const aliasCompact = compactAsciiToken(alias);
      if (
        uniNorm === aliasUni ||
        (aliasCompact && asciiCompact === aliasCompact) ||
        (aliasUni.length >= 3 && uniNorm.includes(aliasUni))
      ) {
        canonicalHint = group.canonical;
        break;
      }
    }
    if (canonicalHint) break;
  }

  const searchCandidates = canonicalHint ? [canonicalHint, cleaned] : [cleaned];

  // 2. Exact / compact match against catalog types
  for (const candidate of searchCandidates) {
    const cCompact = compactAsciiToken(candidate);
    if (!cCompact) continue;
    const exact = catalogTypes.find(
      t => compactAsciiToken(t.name) === cCompact || compactAsciiToken(t.code) === cCompact,
    );
    if (exact) {
      return { typeId: exact.id, typeName: exact.name, verifiedInCatalog: true };
    }
  }

  // 3. Fuzzy / substring match against catalog types
  let best = null;
  let bestScore = 0;
  for (const candidate of searchCandidates) {
    for (const t of catalogTypes) {
      const score = Math.max(
        similarityScore(candidate, t.name),
        similarityScore(candidate, t.code || ''),
      );
      if (score > bestScore) {
        bestScore = score;
        best = t;
      }
    }
  }

  if (best && bestScore >= 0.72) {
    return { typeId: best.id, typeName: best.name, verifiedInCatalog: true };
  }

  // 4. Preserve clean canonical / fallback name (not yet in catalog)
  return {
    typeId: null,
    typeName: canonicalHint || cleaned,
    verifiedInCatalog: false,
  };
}

function verifyBrandAgainstCatalog(rawBrand, catalogBrands = []) {
  const cleaned = cleanOptionalString(rawBrand, 100);
  if (!cleaned) return null;

  const target = compactAsciiToken(cleaned);
  if (!target) return null;

  const exact = catalogBrands.find(
    b => compactAsciiToken(b.name) === target || compactAsciiToken(b.code) === target,
  );
  if (exact) return { brandId: exact.id, brandName: exact.name };

  let best = null;
  let bestScore = 0;
  for (const b of catalogBrands) {
    const score = Math.max(
      similarityScore(cleaned, b.name),
      similarityScore(cleaned, b.code || ''),
    );
    if (score > bestScore) {
      bestScore = score;
      best = b;
    }
  }

  if (best && bestScore >= 0.82) {
    return { brandId: best.id, brandName: best.name };
  }
  return null;
}

function verifyModelAgainstCatalog(rawModel, verifiedBrand, verifiedType, catalogEntries = []) {
  const cleaned = cleanOptionalString(rawModel, 120);
  if (!cleaned) return null;

  const target = compactAsciiToken(cleaned);
  if (!target) return null;

  // Prefer entries matching verified brand/type, fall back to full entries if brand wasn't specified
  const pool = verifiedBrand
    ? catalogEntries.filter(e => e.brandId === verifiedBrand.brandId)
    : catalogEntries;

  let best = null;
  let bestScore = 0;

  for (const entry of pool) {
    const candidates = [entry.modelName, entry.modelCode, entry.series].filter(Boolean);
    let score = 0;
    for (const cand of candidates) {
      const s = similarityScore(cleaned, cand);
      if (s > score) score = s;
    }
    if (verifiedType?.typeId && entry.typeId === verifiedType.typeId) {
      score = Math.min(1, score + 0.04);
    }
    // Prefer entries that actually have a profileId with points
    if (entry.profileId) score = Math.min(1, score + 0.01);

    if (score > bestScore) {
      bestScore = score;
      best = entry;
    }
  }

  if (best && bestScore >= 0.78) {
    return {
      modelId: best.modelId ?? null,
      modelName: best.modelName,
      profileId: best.profileId ?? null,
      brandId: best.brandId ?? verifiedBrand?.brandId ?? null,
      brandName: best.brandName ?? verifiedBrand?.brandName ?? null,
      typeId: best.typeId ?? verifiedType?.typeId ?? null,
      typeName: best.typeName ?? verifiedType?.typeName ?? null,
    };
  }
  return null;
}

function verifyProtocolAgainstCatalog(rawProtocol, catalogProtocols = [], protocolCatalog = []) {
  const cleaned = cleanOptionalString(rawProtocol, 80);
  if (!cleaned) return null;

  const norm = normalizeAsciiToken(cleaned);
  const compact = compactAsciiToken(cleaned);

  // 1. Check canonical synonym table first
  for (const entry of PROTOCOL_SYNONYMS) {
    for (const alias of entry.aliases) {
      if (norm === normalizeAsciiToken(alias) || compact === compactAsciiToken(alias)) {
        if (Array.isArray(protocolCatalog) && protocolCatalog.length > 0) {
          const pkgMatch = protocolCatalog.find(
            pkg => compactAsciiToken(pkg.protocolId) === compactAsciiToken(entry.id),
          );
          if (pkgMatch?.protocolId) return String(pkgMatch.protocolId);
        }
        return entry.id;
      }
    }
  }

  // 2. Check registered protocol packages from `getProtocolCatalogList()`
  if (Array.isArray(protocolCatalog)) {
    for (const pkg of protocolCatalog) {
      if (
        compactAsciiToken(pkg.protocolId) === compact ||
        compactAsciiToken(pkg.name) === compact ||
        compactAsciiToken(pkg.code) === compact
      ) {
        return String(pkg.protocolId || pkg.code || pkg.name).toLowerCase().replace(/_/g, '-');
      }
    }
  }

  // 3. Fallback check against catalog protocols table
  for (const p of catalogProtocols) {
    if (
      compactAsciiToken(p.name) === compact ||
      compactAsciiToken(p.code) === compact
    ) {
      for (const entry of PROTOCOL_SYNONYMS) {
        if (entry.aliases.some(a => compactAsciiToken(a) === compactAsciiToken(p.code) || compactAsciiToken(a) === compactAsciiToken(p.name))) {
          return entry.id;
        }
      }
      return String(p.code || p.name).toLowerCase().replace(/_/g, '-');
    }
  }

  return null;
}

function formatNamePrefix(rawPrefix, fallbackTypeName) {
  const source = cleanOptionalString(rawPrefix, 60) || fallbackTypeName || 'Device';
  // Preserve uppercase acronyms like VFD, PLC, HMI, UPS, VAV; Title-Case words joined by '-'
  const tokens = convertBanglaNumerals(source)
    .replace(/[^A-Za-z0-9\s-]+/g, ' ')
    .trim()
    .split(/[\s-]+/)
    .filter(Boolean);

  if (!tokens.length) return 'Device';

  return tokens
    .map(tok => {
      if (/^[A-Z0-9]{2,6}$/.test(tok)) return tok;
      if (/^(vfd|plc|hmi|ups|vav|ahu|rtu|io)$/i.test(tok)) return tok.toUpperCase();
      return tok.charAt(0).toUpperCase() + tok.slice(1);
    })
    .join('-')
    .slice(0, 60);
}

function buildSystemPrompt(catalogOverview, protocolCatalog = []) {
  const types = Array.isArray(catalogOverview?.types) ? catalogOverview.types : [];
  const typeList = types.length
    ? types.map(t => t.name).join(', ')
    : 'VFD, Energy Meter, PLC, VAV controller';

  const protocolsList = Array.isArray(protocolCatalog) && protocolCatalog.length
    ? [...new Set(protocolCatalog.map(p => `${p.name} (${p.protocolId})`))].join(', ')
    : 'Modbus RTU (modbus-rtu), Modbus TCP (modbus-tcp), Siemens S7 (siemens-s7), OPC UA (opc-ua-native), MQTT (mqtt)';

  return [
    'You are an industrial SCADA project requirement extractor.',
    'Parse the user prompt (which may be in English, Bangla, or Banglish) into a single strict JSON object.',
    '',
    'Verified catalog device types: ' + typeList,
    'Verified protocols: ' + protocolsList,
    '',
    'Required JSON schema (return ONLY this JSON object, no markdown or extra text):',
    '{',
    '  "projectName": "exact project name from user prompt if given, else short descriptive title",',
    '  "projectType": "exact project type from user prompt if given (e.g. Commercial, Industrial, DEF, BMS), else concise SCADA category",',
    '  "tagLimit": number_or_null,',
    '  "subScadas": ["exact Sub-SCADA names if explicitly mentioned in user prompt, else []"],',
    '  "devices": [',
    '    {',
    '      "deviceType": "device type name (prefer verified catalog type when matching)",',
    '      "count": positive_integer,',
    '      "brand": "brand name ONLY if explicitly stated in user prompt, else null",',
    '      "model": "model name ONLY if explicitly stated in user prompt, else null",',
    '      "protocol": "protocol name ONLY if explicitly stated for the entire group, else null",',
    '      "namePrefix": "short prefix ONLY if user asked for a custom prefix, else null"',
    '    }',
    '  ],',
    '  "protocolAssignments": [',
    '    {',
    '      "deviceType": "device type name matching devices[]",',
    '      "startIndex": 1,',
    '      "endIndex": 20,',
    '      "protocol": "protocol name or ID from prompt (e.g. modbus-rtu, modbus-tcp)"',
    '    }',
    '  ]',
    '}',
    '',
    'Strict rules:',
    '1. Convert all Bangla numerals (০-৯) to standard ASCII integers.',
    '2. ONLY fill "brand", "model", or "protocol" if explicitly mentioned in the user prompt. Otherwise set them to null. NEVER guess or invent brands, models, or protocols.',
    '3. ONLY fill "tagLimit" if the user explicitly specifies a tag limit/cap; otherwise set it to null.',
    '4. If a device quantity is not mentioned, default "count" to 1.',
    '5. When the user assigns protocols to numbered ranges (e.g., "40 VFD ... VFD 1 to 20 in Modbus RTU, VFD 21 to 25 in Modbus TCP"), put the full count (40) in "devices" with "protocol": null, and list each numbered range in "protocolAssignments".',
    '6. ONLY populate "subScadas" if the user explicitly asks for Sub-SCADA projects (e.g., sub scada "ETP SCADA", "Power SCADA"). Otherwise return [].',
    '7. If the user explicitly specifies a project name or project type (e.g., project name "ABC", project type "Commercial"), preserve those exact strings verbatim.',
    '8. Output valid JSON only.',
  ].join('\n');
}

/**
 * Analyze a user prompt (English / Bangla / Banglish) using the configured AIProvider
 * and strictly verify extracted devices against the SQLite Device Knowledge Catalogue
 * and Protocol Catalog.
 *
 * @param {object} params
 * @param {string} params.prompt
 * @param {object} params.providerManager
 * @param {string} [params.providerOverride]
 * @param {string} [params.modelOverride]
 * @param {object} params.catalogOverview
 * @param {Array<object>} [params.protocolCatalog]
 */
export async function analyzePromptWithAI({
  prompt,
  providerManager,
  providerOverride,
  modelOverride,
  catalogOverview,
  protocolCatalog = [],
} = {}) {
  const trimmedPrompt = typeof prompt === 'string' ? prompt.trim() : '';
  if (!trimmedPrompt) {
    throw Object.assign(new Error('Prompt text is required.'), { status: 400 });
  }
  if (!providerManager || typeof providerManager.getProvider !== 'function') {
    throw Object.assign(new Error('AI provider manager is not configured.'), { status: 500 });
  }

  const catalogTypes = Array.isArray(catalogOverview?.types) ? catalogOverview.types : [];
  const catalogBrands = Array.isArray(catalogOverview?.brands) ? catalogOverview.brands : [];
  const catalogEntries = Array.isArray(catalogOverview?.entries) ? catalogOverview.entries : [];
  const catalogProtocols = Array.isArray(catalogOverview?.protocols) ? catalogOverview.protocols : [];
  const safeProtocolCatalog = Array.isArray(protocolCatalog) ? protocolCatalog : [];

  const resolveProtocol = rawProto =>
    verifyProtocolAgainstCatalog(rawProto, catalogProtocols, safeProtocolCatalog);

  const systemPrompt = buildSystemPrompt(catalogOverview, safeProtocolCatalog);
  const provider = providerManager.getProvider(
    providerOverride,
    modelOverride ? { model: modelOverride } : {},
  );

  const startedAt = Date.now();
  const aiResult = await provider.jsonChat({
    systemPrompt,
    userPrompt: trimmedPrompt,
    model: modelOverride || undefined,
    maxTokens: 1600,
  });
  const durationMs = Number.isFinite(aiResult?.durationMs)
    ? aiResult.durationMs
    : Math.max(0, Date.now() - startedAt);

  const raw = aiResult?.json && typeof aiResult.json === 'object' ? aiResult.json : {};

  const projectName =
    cleanOptionalString(raw.projectName, 160) ||
    `SCADA Project ${new Date().toISOString().slice(0, 10)}`;

  const projectType = cleanOptionalString(raw.projectType, 80) || 'SCADA';

  let tagLimit = parsePositiveInt(raw.tagLimit, null);
  if (tagLimit !== null && tagLimit > 100000) {
    tagLimit = 100000;
  }

  const rawDevices = Array.isArray(raw.devices) ? raw.devices : [];
  const expandedDevices = [];
  const usedNames = new Set();
  const byType = [];
  const unmatchedTypes = [];
  let verifiedTypeCount = 0;

  for (const item of rawDevices) {
    if (!item || typeof item !== 'object') continue;
    if (expandedDevices.length >= MAX_TOTAL_DEVICES) break;

    const rawCount = parsePositiveInt(item.count, 1) || 1;
    const clampedCount = Math.min(MAX_PER_GROUP, Math.max(1, rawCount));
    const remainingBudget = MAX_TOTAL_DEVICES - expandedDevices.length;
    const finalCount = Math.min(clampedCount, remainingBudget);
    if (finalCount <= 0) break;

    let typeMatch = verifyDeviceTypeAgainstCatalog(item.deviceType, catalogTypes);
    let brandMatch = verifyBrandAgainstCatalog(item.brand, catalogBrands);
    const modelMatch = verifyModelAgainstCatalog(item.model, brandMatch, typeMatch, catalogEntries);

    // If a catalog model matched cleanly, align brand & type from the verified catalog entry
    if (modelMatch) {
      if (!brandMatch && modelMatch.brandName) {
        brandMatch = { brandId: modelMatch.brandId, brandName: modelMatch.brandName };
      }
      if (!typeMatch.verifiedInCatalog && modelMatch.typeName) {
        typeMatch = {
          typeId: modelMatch.typeId,
          typeName: modelMatch.typeName,
          verifiedInCatalog: Boolean(modelMatch.typeId),
        };
      }
    }

    const verifiedProtocol = resolveProtocol(item.protocol);

    if (typeMatch.verifiedInCatalog) {
      verifiedTypeCount += finalCount;
    } else if (!unmatchedTypes.includes(typeMatch.typeName)) {
      unmatchedTypes.push(typeMatch.typeName);
    }

    const prefix = formatNamePrefix(item.namePrefix, typeMatch.typeName);
    const padWidth = Math.max(2, String(finalCount).length);

    let seq = 1;
    for (let i = 0; i < finalCount; i += 1) {
      let candidateName = `${prefix}-${String(seq).padStart(padWidth, '0')}`;
      while (usedNames.has(candidateName.toLowerCase())) {
        seq += 1;
        candidateName = `${prefix}-${String(seq).padStart(padWidth, '0')}`;
      }
      usedNames.add(candidateName.toLowerCase());
      seq += 1;

      expandedDevices.push({
        name: candidateName,
        deviceType: typeMatch.typeName,
        catalogTypeId: typeMatch.typeId,
        verifiedInCatalog: typeMatch.verifiedInCatalog,
        brand: brandMatch ? brandMatch.brandName : null,
        brandId: brandMatch ? brandMatch.brandId : null,
        model: modelMatch ? modelMatch.modelName : null,
        modelId: modelMatch ? modelMatch.modelId : null,
        profileId: modelMatch ? modelMatch.profileId : null,
        protocol: verifiedProtocol,
        protocolLabel: verifiedProtocol ? getProtocolLabel(verifiedProtocol) : null,
        configured: false,
      });
    }

    byType.push({
      deviceType: typeMatch.typeName,
      catalogTypeId: typeMatch.typeId,
      verifiedInCatalog: typeMatch.verifiedInCatalog,
      count: finalCount,
      brand: brandMatch ? brandMatch.brandName : null,
      model: modelMatch ? modelMatch.modelName : null,
      protocol: verifiedProtocol,
    });
  }

  // Deterministic + AI hybrid Sub-SCADA extraction & range-based protocol assignment
  const subScadas = extractSubScadaNamesFromPrompt(trimmedPrompt, raw.subScadas);
  const protocolRanges = extractProtocolRangesFromPrompt(
    trimmedPrompt,
    raw.protocolAssignments,
    resolveProtocol,
  );
  const { devices: finalDevices, summary: protocolAssignmentsSummary } = applyProtocolRangesToDevices(
    expandedDevices,
    protocolRanges,
    resolveProtocol,
  );

  return {
    projectName,
    projectType,
    tagLimit,
    devices: finalDevices,
    subScadas,
    protocolAssignmentsSummary,
    verifiedSummary: {
      totalDevices: finalDevices.length,
      groupCount: byType.length,
      verifiedTypeCount,
      unmatchedTypes,
      byType,
    },
    aiMeta: {
      provider: aiResult?.provider || provider.name,
      model: aiResult?.model || modelOverride || '',
      durationMs,
    },
  };
}
