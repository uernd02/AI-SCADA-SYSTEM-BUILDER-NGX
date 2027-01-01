// Pure domain logic for the Modular Feature Builder workbench.
// STRICTLY PURE: zero DB, zero HTTP, zero fs, zero cross-module imports, zero invented tags.

import {
  MODULE_CATALOG,
  MODULE_IDS,
  FEATURE_PRESETS,
  NUMERIC_DATA_TYPES,
  ORDERED_ALARM_OPERATORS,
  normalizeAskAiDbEngine,
  normalizeDesignViewMode,
  normalizeFeatureConfig,
} from '../_core/moduleContracts.mjs';

const VALID_MODULE_ID_SET = new Set(MODULE_IDS);

function slugifyId(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48) || 'tag';
}

function isReadableMapping(mapping) {
  return Boolean(mapping && typeof mapping === 'object' && mapping.enabled !== false && mapping.access !== 'write');
}

function isNumericType(type) {
  return NUMERIC_DATA_TYPES.has(String(type || '').trim().toLowerCase());
}

function isBooleanType(type) {
  const t = String(type || '').trim().toLowerCase();
  return t === 'boolean' || t === 'bool';
}

/**
 * Apply a predefined feature preset cleanly to the current feature config.
 * Preserves existing historian bindings, alarm rules, trends, and reports.
 *
 * @param {Record<string, any> | null | undefined} currentConfig
 * @param {string} presetId
 */
export function applyPresetToConfig(currentConfig, presetId) {
  const key = String(presetId || '').trim();
  const preset = Object.prototype.hasOwnProperty.call(FEATURE_PRESETS, key)
    ? FEATURE_PRESETS[key]
    : null;

  if (!preset) {
    throw Object.assign(new Error(`Unknown feature preset "${presetId}".`), { status: 400 });
  }

  const base = normalizeFeatureConfig(currentConfig);
  const presetSet = new Set(preset.modules);
  const modules = {};
  for (const mod of MODULE_CATALOG) {
    modules[mod.id] = presetSet.has(mod.id);
  }
  if (base.redundancy?.enabled === true) {
    modules.redundancy = true;
  }

  return normalizeFeatureConfig({
    ...base,
    preset: preset.id,
    modules,
    scheduler: {
      ...base.scheduler,
      enabled: modules.scheduler === true,
    },
    recipes: {
      ...base.recipes,
      enabled: modules.recipes === true,
    },
    askAi: {
      ...base.askAi,
      enabled: modules['ask-ai'] === true,
      dbEngine: normalizeAskAiDbEngine(base.askAi?.dbEngine, 'sqlite'),
    },
    designStudio: {
      enabled: modules['design-studio'] === true,
      viewMode: normalizeDesignViewMode(base.designStudio?.viewMode, 'both'),
    },
  });
}

// Module keyword rules supporting English + Bangla / Banglish
const MODULE_KEYWORD_RULES = Object.freeze([
  { id: 'real-time-overview', re: /\b(real[\s-]?time|overview|live\s+overview|live\s+monitor|dashboard)\b|লাইভ|ওভারভিউ|ড্যাশবোর্ড/i },
  { id: 'alarms', re: /\b(alarms?|alerts?|isa[\s-]?18|faults?|trips?)\b|অ্যালার্ম|এলার্ম|সতর্কতা|ফল্ট/i },
  { id: 'historian', re: /\b(historian|history|logging|logger|archive|record(?:ing)?|time[\s-]?series)\b|হিস্টোরিয়ান|হিস্ট্রি|লগার|লগিং|রেকর্ড/i },
  { id: 'trends', re: /\b(trends?|charts?|graphs?|plots?)\b|ট্রেন্ড|চার্ট|গ্রাফ/i },
  { id: 'reports', re: /\b(reports?|shift\s+report|daily\s+report|csv\s+export|summary\s+report)\b|রিপোর্ট|প্রতিবেদন/i },
  { id: 'event-log', re: /\b(event[\s-]?log|audit[\s-]?log|audit\s+trail|events?)\b|ইভেন্ট|অডিট/i },
  { id: 'tag-list', re: /\b(tag[\s-]?list|tag\s+directory|tags?\s+table)\b|ট্যাগ\s*লিস্ট|ট্যাগ\s*তালিকা/i },
  { id: 'scheduler', re: /\b(scheduler|schedule[sd]?|cron|timed\s+control|automation\s+schedule)\b|শিডিউলার|শিডিউল|সম[য়য]সূচী/i },
  { id: 'recipes', re: /\b(recipes?|receipes?|batch\s+recipes?|setpoint\s+profiles?|formula[s]?)\b|রেসিপি|ব্যাচ/i },
  { id: 'ask-ai', re: /\b(ask[\s-]?ai|ngx[\s-]?ai|ai\s+rag|rag\s+search|ai\s+assistant|copilot|ai\s+chat)\b|এআই\s*অ্যাসিস্ট্যান্ট|আস্ক\s*এআই/i },
  { id: 'design-studio', re: /\b(design[\s-]?studio|design[\s-]?feature|2d[\s/+]*3d|digital\s+twin|p&id|hmi\s+design)\b|ডিজাইন/i },
]);

const DISABLE_CONTEXT_RE = /\b(disable|turn\s+off|switch\s+off|remove|without|no|exclude|off)\b|বন্ধ|বাদ|ছাড়া|ছাড়া|দরকার\s*নেই|লাগবে\s*না/i;
const ENABLE_CONTEXT_RE = /\b(enable|turn\s+on|switch\s+on|add|include|with|keep|on|activate)\b|চালু|অন|যুক্ত|রাখুন|দাও|দিন/i;

function convertBanglaDigits(text) {
  const map = { '০': '0', '১': '1', '২': '2', '৩': '3', '৪': '4', '৫': '5', '৬': '6', '৭': '7', '৮': '8', '৯': '9' };
  return String(text || '').replace(/[০-৯]/g, (ch) => map[ch] ?? ch);
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function detectModuleIntent(clause, keywordRe) {
  const match = keywordRe.exec(clause);
  if (!match) return null;
  const idx = match.index;
  const windowBefore = clause.slice(Math.max(0, idx - 36), idx);
  const windowAfter = clause.slice(idx + match[0].length, Math.min(clause.length, idx + match[0].length + 24));
  const localText = `${windowBefore} ${windowAfter}`;
  if (DISABLE_CONTEXT_RE.test(localText)) return false;
  if (ENABLE_CONTEXT_RE.test(localText)) return true;
  return true;
}

function extractPriorityFromText(text) {
  if (/\b(critical|crit|emergency|trip)\b|জরুরি|ক্রিটিক্যাল/i.test(text)) return 'CRITICAL';
  if (/\b(high|severe|major)\b|উচ্চ|হাই/i.test(text)) return 'HIGH';
  if (/\b(low|minor|info)\b|কম\s*গুরুত্ব|লো/i.test(text)) return 'LOW';
  return 'MEDIUM';
}

function normalizeOperatorToken(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === '>' || s === 'gt' || s === 'above' || s === 'over' || s === 'exceeds' || s === 'greater') return '>';
  if (s === '>=' || s === 'gte') return '>=';
  if (s === '<' || s === 'lt' || s === 'below' || s === 'under' || s === 'less') return '<';
  if (s === '<=' || s === 'lte') return '<=';
  if (s === '==' || s === '=' || s === 'eq' || s === 'equals') return '==';
  if (s === '!=' || s === '<>' || s === 'neq') return '!=';
  return null;
}

/**
 * Deterministic local parser (English + Bangla/Banglish) proposing a structured feature diff.
 * STRICTLY matches ONLY exact existing tags from `commConfig.mappings` — NEVER invents tags.
 *
 * @param {string} prompt
 * @param {{ devices?: any[], mappings?: any[] } | null | undefined} commConfig
 * @param {Record<string, any> | null | undefined} currentConfig
 */
export function parseLocalFeaturePrompt(prompt, commConfig, currentConfig) {
  const rawPrompt = String(prompt || '').trim();
  const normalizedText = convertBanglaDigits(rawPrompt);
  const baseConfig = normalizeFeatureConfig(currentConfig);
  const mappings = Array.isArray(commConfig?.mappings) ? commConfig.mappings : [];
  const validMappings = mappings.filter((m) => m && typeof m.tag === 'string' && m.tag.trim());

  const diff = {
    modules: {},
    historian: {},
    alarmsToAdd: [],
    notes: [],
    warnings: [],
  };

  if (!rawPrompt) {
    diff.warnings.push('Prompt is empty. Enter a feature requirement in English or Bangla/Banglish.');
    return diff;
  }

  // 1. Preset detection
  let matchedPreset = null;
  if (/\b(batch[\s-]?manufacturing|batch\s+scada|recipe\s+scada)\b|ব্যাচ\s*ম্যানুফ্যাকচারিং/i.test(normalizedText)) {
    matchedPreset = 'batch-manufacturing';
  } else if (/\b(full\s+scada|all\s+modules|everything)\b|সব\s*মডিউল|ফুল\s*স্কাডা/i.test(normalizedText)) {
    matchedPreset = 'full-scada';
  } else if (/\b(energy|utility|power\s+monitoring|substation|ems)\b|এনার্জি|বিদ্যুৎ|পাওয়ার|পাওয়ার/i.test(normalizedText)) {
    matchedPreset = 'energy-utility';
  } else if (/\b(bms|hvac|chiller|ahu|building\s+automation)\b|বিএমএস|এইচভিএসি|চিলার/i.test(normalizedText)) {
    matchedPreset = 'bms-hvac';
  } else if (/\b(edge\s+logger|lightweight|minimal|data\s+logger)\b|এজ\s*লগার|হালকা/i.test(normalizedText)) {
    matchedPreset = 'edge-logger';
  }

  if (matchedPreset && FEATURE_PRESETS[matchedPreset]) {
    const presetSet = new Set(FEATURE_PRESETS[matchedPreset].modules);
    diff.preset = matchedPreset;
    for (const mod of MODULE_CATALOG) {
      diff.modules[mod.id] = mod.id === 'redundancy' && baseConfig.redundancy?.enabled === true
        ? true
        : presetSet.has(mod.id);
    }
    diff.notes.push(`Matched preset "${FEATURE_PRESETS[matchedPreset].name}".`);
  }

  // 2. Clause-level module enable/disable detection
  const clauses = normalizedText.split(/[,;\n।]+|\band\b|\bbut\b|এবং|কিন্তু/i).map((c) => c.trim()).filter(Boolean);
  for (const clause of clauses) {
    for (const rule of MODULE_KEYWORD_RULES) {
      const intent = detectModuleIntent(clause, rule.re);
      if (intent !== null) {
        diff.modules[rule.id] = intent;
      }
    }
  }

  // Soft dependency auto-hint: if trends requested ON and historian not explicitly OFF
  if (diff.modules.trends === true && diff.modules.historian === undefined && baseConfig.modules.historian !== true) {
    diff.modules.historian = true;
    diff.notes.push('Enabled Historian automatically to back Trends.');
  }

  // 3. Historian interval, retention, deadband, and tag scope
  const intervalMatch = normalizedText.match(/(?:every|interval|log(?:ging)?|sample|প্রতি)\s*(\d+(?:\.\d+)?)\s*(ms|millisec(?:ond)?s?|s|sec(?:ond)?s?|m|min(?:ute)?s?|সেকেন্ড|মিনিট)/i)
    || normalizedText.match(/(\d+(?:\.\d+)?)\s*(ms|sec(?:ond)?s?|min(?:ute)?s?|সেকেন্ড|মিনিট)\s*(?:interval|historian|logging|sample|লগ)/i);
  if (intervalMatch) {
    const num = Number(intervalMatch[1]);
    const unit = intervalMatch[2].toLowerCase();
    let ms = null;
    if (unit.startsWith('ms') || unit.startsWith('milli')) ms = Math.round(num);
    else if (unit === 's' || unit.startsWith('sec') || unit === 'সেকেন্ড') ms = Math.round(num * 1000);
    else if (unit === 'm' || unit.startsWith('min') || unit === 'মিনিট') ms = Math.round(num * 60_000);
    if (Number.isFinite(ms) && ms >= 250) {
      diff.historian.intervalMs = ms;
      diff.modules.historian = true;
      diff.notes.push(`Set Historian recording interval to ${ms} ms.`);
    }
  }

  const retentionMatch = normalizedText.match(/(?:retention|keep|store|save|রখুন|রাখুন|রিটেনশন)?\s*(\d+)\s*(days?|d|দিন)\b/i);
  if (retentionMatch) {
    const days = Number(retentionMatch[1]);
    if (Number.isInteger(days) && days >= 1) {
      diff.historian.retentionDays = days;
      diff.modules.historian = true;
      diff.notes.push(`Set Historian retention to ${days} days.`);
    }
  }

  const deadbandMatch = normalizedText.match(/(?:deadband|cov(?:\s+deadband)?|ডেডব্যান্ড)\s*[:=]?\s*(\d+(?:\.\d+)?)/i);
  if (deadbandMatch) {
    const db = Number(deadbandMatch[1]);
    if (Number.isFinite(db) && db >= 0) {
      diff.historian.covDeadband = db;
      diff.modules.historian = true;
      diff.notes.push(`Set Historian COV deadband to ${db}.`);
    }
  }

  if (/\ball\s+numeric\b|সব\s*নিউমেরিক/i.test(normalizedText)) {
    diff.historian.tags = 'ALL_NUMERIC';
    diff.modules.historian = true;
    diff.notes.push('Bound Historian to ALL_NUMERIC registered tags.');
  } else if (/\ball\s+tags\b|সব\s*ট্যাগ/i.test(normalizedText)) {
    diff.historian.tags = 'ALL';
    diff.modules.historian = true;
    diff.notes.push('Bound Historian to ALL registered tags.');
  }

  // 4. Exact registered tag matching for alarm proposals (NEVER invents tags)
  const mentionedMappings = [];
  const lowerPrompt = normalizedText.toLowerCase();
  for (const m of validMappings) {
    const exactTag = m.tag.trim();
    const tagLower = exactTag.toLowerCase();
    // Exact full tag name match (case-insensitive word/boundary check)
    const exactRe = new RegExp(`(^|[^a-z0-9_./-])${escapeRegExp(tagLower)}($|[^a-z0-9_./-])`, 'i');
    if (exactRe.test(lowerPrompt)) {
      mentionedMappings.push({ mapping: m, matchText: exactTag });
      continue;
    }
    // Also allow matching the short suffix after '.' if unambiguous across project mappings
    const dotIdx = exactTag.lastIndexOf('.');
    if (dotIdx > 0 && dotIdx < exactTag.length - 2) {
      const suffix = exactTag.slice(dotIdx + 1);
      if (suffix.length >= 3) {
        const suffixRe = new RegExp(`\\b${escapeRegExp(suffix.toLowerCase())}\\b`, 'i');
        if (suffixRe.test(lowerPrompt)) {
          const sameSuffixCount = validMappings.filter((other) => {
            const oTag = other.tag.trim();
            const oDot = oTag.lastIndexOf('.');
            return oDot > 0 && oTag.slice(oDot + 1).toLowerCase() === suffix.toLowerCase();
          }).length;
          if (sameSuffixCount === 1) {
            mentionedMappings.push({ mapping: m, matchText: suffix });
          }
        }
      }
    }
  }

  // Check for threshold comparisons near each matched real tag
  const alarmPriority = extractPriorityFromText(normalizedText);
  const addedRuleKeys = new Set();

  for (const { mapping, matchText } of mentionedMappings) {
    const escaped = escapeRegExp(matchText);
    const numPattern = new RegExp(
      `${escaped}[^,;\\n।]{0,32}?(>=|<=|!=|==|>|<|above|over|exceeds|below|under|greater\\s+than|less\\s+than|বেশি|উপরে|কম|নিচে)\\s*(?:than\\s*)?(-?\\d+(?:\\.\\d+)?)`,
      'i'
    );
    const banglaAfterNum = new RegExp(
      `${escaped}[^,;\\n।]{0,24}?(-?\\d+(?:\\.\\d+)?)\\s*(?:এর\\s*)?(বেশি|উপরে|কম|নিচে)`,
      'i'
    );
    const boolPattern = new RegExp(
      `${escaped}[^,;\\n।]{0,24}?(?:==|=|is|becomes|হলে)?\\s*(true|false|on|off|fault|trip|চালু|ফল্ট)`,
      'i'
    );

    const mNum = normalizedText.match(numPattern);
    const mBn = !mNum ? normalizedText.match(banglaAfterNum) : null;

    if (mNum || mBn) {
      let rawOp = mNum ? mNum[1].toLowerCase() : mBn[2];
      const rawVal = Number(mNum ? mNum[2] : mBn[1]);
      if (rawOp.startsWith('greater') || rawOp === 'বেশি' || rawOp === 'উপরে') rawOp = '>';
      if (rawOp.startsWith('less') || rawOp === 'কম' || rawOp === 'নিচে') rawOp = '<';
      const op = normalizeOperatorToken(rawOp);

      if (op && Number.isFinite(rawVal)) {
        if (ORDERED_ALARM_OPERATORS.has(op) && !isNumericType(mapping.type)) {
          diff.warnings.push(`Skipped numeric alarm on non-numeric tag "${mapping.tag}" (type: ${mapping.type || 'unknown'}).`);
          continue;
        }
        const key = `${mapping.tag}|${op}|${rawVal}`;
        if (!addedRuleKeys.has(key)) {
          addedRuleKeys.add(key);
          diff.alarmsToAdd.push({
            id: `alm_${slugifyId(mapping.tag)}_${op === '>' || op === '>=' ? 'hi' : 'lo'}_${Math.abs(Math.round(rawVal * 100))}`,
            name: `${mapping.tag} ${op} ${rawVal}${mapping.unit ? ' ' + mapping.unit : ''}`,
            tag: mapping.tag,
            deviceId: mapping.deviceId || null,
            operator: op,
            threshold: rawVal,
            deadband: 0,
            delayMs: 3000,
            priority: alarmPriority,
            unit: mapping.unit || '',
            message: `${mapping.tag} crossed ${op} ${rawVal}${mapping.unit ? ' ' + mapping.unit : ''}`,
            enabled: false,
          });
          diff.modules.alarms = true;
        }
      }
      continue;
    }

    if (isBooleanType(mapping.type)) {
      const mBool = normalizedText.match(boolPattern);
      if (mBool) {
        const tok = mBool[1].toLowerCase();
        const boolVal = !(tok === 'false' || tok === 'off');
        const key = `${mapping.tag}|==|${boolVal}`;
        if (!addedRuleKeys.has(key)) {
          addedRuleKeys.add(key);
          diff.alarmsToAdd.push({
            id: `alm_${slugifyId(mapping.tag)}_bool_${boolVal ? '1' : '0'}`,
            name: `${mapping.tag} == ${boolVal ? 'TRUE' : 'FALSE'}`,
            tag: mapping.tag,
            deviceId: mapping.deviceId || null,
            operator: '==',
            threshold: boolVal,
            deadband: 0,
            delayMs: 0,
            priority: alarmPriority,
            unit: '',
            message: `${mapping.tag} entered ${boolVal ? 'ACTIVE/FAULT' : 'INACTIVE'} state`,
            enabled: false,
          });
          diff.modules.alarms = true;
        }
      }
    }
  }

  // Warn if prompt mentioned alarm thresholds/comparisons but matched zero real project tags
  const looksLikeAlarmCondition = /(>=|<=|>|<|\babove\b|\bover\b|\bbelow\b|\bunder\b|বেশি|কম)/i.test(normalizedText)
    && /\b(alarm|alert|trip|fault|limit)\b|অ্যালার্ম|এলার্ম|সতর্কতা/i.test(normalizedText);
  if (looksLikeAlarmCondition && diff.alarmsToAdd.length === 0) {
    if (validMappings.length === 0) {
      diff.warnings.push('No tags are registered in this project yet. Register real device tags in Communication Setup before creating alarm rules.');
    } else {
      diff.warnings.push('No exact registered project tag matched the alarm condition in your prompt. Use an exact tag name from this project (e.g. ' + validMappings.slice(0, 3).map((m) => m.tag).join(', ') + ').');
    }
  }

  // If historian specifically mentions exact registered tags (and not ALL/ALL_NUMERIC)
  if (
    diff.historian.tags === undefined
    && /\b(log|record|historian|archive|trend)\b|লগ|রেকর্ড|ট্রেন্ড/i.test(normalizedText)
    && mentionedMappings.length > 0
    && diff.alarmsToAdd.length === 0
  ) {
    const readableMentioned = mentionedMappings
      .map((x) => x.mapping)
      .filter(isReadableMapping)
      .map((m) => m.tag);
    if (readableMentioned.length > 0) {
      diff.historian.tags = [...new Set(readableMentioned)];
      diff.modules.historian = true;
      diff.notes.push(`Bound Historian to ${diff.historian.tags.length} matched registered tag(s).`);
    }
  }

  if (
    Object.keys(diff.modules).length === 0
    && Object.keys(diff.historian).length === 0
    && diff.alarmsToAdd.length === 0
  ) {
    diff.warnings.push('No concrete module, historian, or alarm changes were recognized from the prompt. Try specifying a preset (e.g. "Energy & Utility"), module names, historian interval (e.g. "5s"), or an exact tag threshold.');
  }

  return diff;
}

/**
 * Create draft (`enabled: false`) alarm rules for real tags of a device (or all devices).
 * STRICTLY uses exact registered tags from `commConfig.mappings` — NEVER invents tags.
 *
 * @param {{
 *   deviceId?: string,
 *   commConfig?: { devices?: any[], mappings?: any[] },
 *   templateType?: 'high-limit' | 'low-limit' | 'bool-fault',
 *   existingRules?: any[],
 * }} params
 */
export function buildBulkAlarmDrafts({
  deviceId = '__ALL__',
  commConfig = {},
  templateType = 'high-limit',
  existingRules = [],
} = {}) {
  const mappings = Array.isArray(commConfig?.mappings) ? commConfig.mappings : [];
  const devices = Array.isArray(commConfig?.devices) ? commConfig.devices : [];
  const deviceById = new Map(devices.map((d) => [d.id, d]));

  const targetMappings = mappings.filter((m) => {
    if (!isReadableMapping(m) || typeof m.tag !== 'string' || !m.tag.trim()) return false;
    if (deviceId && deviceId !== '__ALL__' && m.deviceId !== deviceId) return false;
    return true;
  });

  const existingKeys = new Set(
    (Array.isArray(existingRules) ? existingRules : []).map((r) => `${r.tag}|${r.operator}`)
  );

  const drafts = [];
  for (const m of targetMappings) {
    const devName = deviceById.get(m.deviceId)?.name || m.deviceId || 'Device';
    const unit = typeof m.unit === 'string' ? m.unit.trim() : '';

    if (templateType === 'high-limit') {
      if (!isNumericType(m.type)) continue;
      if (existingKeys.has(`${m.tag}|>`)) continue;
      const defaultThreshold = (m.writeMax !== undefined && m.writeMax !== null && m.writeMax !== '' && Number.isFinite(Number(m.writeMax)))
        ? Number(m.writeMax)
        : 100;
      drafts.push({
        id: `draft_${slugifyId(m.tag)}_hi`,
        name: `${m.tag} High Limit`,
        tag: m.tag,
        deviceId: m.deviceId || null,
        operator: '>',
        threshold: defaultThreshold,
        deadband: 0,
        delayMs: 3000,
        priority: 'HIGH',
        unit,
        message: `${devName}: ${m.tag} exceeded high limit (${defaultThreshold}${unit ? ' ' + unit : ''})`,
        enabled: false,
        latching: false,
      });
    } else if (templateType === 'low-limit') {
      if (!isNumericType(m.type)) continue;
      if (existingKeys.has(`${m.tag}|<`)) continue;
      const defaultThreshold = (m.writeMin !== undefined && m.writeMin !== null && m.writeMin !== '' && Number.isFinite(Number(m.writeMin)))
        ? Number(m.writeMin)
        : 0;
      drafts.push({
        id: `draft_${slugifyId(m.tag)}_lo`,
        name: `${m.tag} Low Limit`,
        tag: m.tag,
        deviceId: m.deviceId || null,
        operator: '<',
        threshold: defaultThreshold,
        deadband: 0,
        delayMs: 3000,
        priority: 'MEDIUM',
        unit,
        message: `${devName}: ${m.tag} dropped below low limit (${defaultThreshold}${unit ? ' ' + unit : ''})`,
        enabled: false,
        latching: false,
      });
    } else if (templateType === 'bool-fault') {
      if (!isBooleanType(m.type)) continue;
      if (existingKeys.has(`${m.tag}|==`)) continue;
      drafts.push({
        id: `draft_${slugifyId(m.tag)}_fault`,
        name: `${m.tag} Fault Active`,
        tag: m.tag,
        deviceId: m.deviceId || null,
        operator: '==',
        threshold: true,
        deadband: 0,
        delayMs: 0,
        priority: 'HIGH',
        unit: '',
        message: `${devName}: ${m.tag} fault / trip active`,
        enabled: false,
        latching: false,
      });
    }
  }

  return drafts;
}

/**
 * Purely merge a structured diff into the current feature configuration.
 *
 * @param {Record<string, any> | null | undefined} currentConfig
 * @param {Record<string, any> | null | undefined} diff
 */
export function mergeConfigDiff(currentConfig, diff) {
  const base = normalizeFeatureConfig(currentConfig);
  if (!diff || typeof diff !== 'object') return base;

  const nextModules = { ...base.modules };
  if (diff.modules && typeof diff.modules === 'object') {
    for (const [id, enabled] of Object.entries(diff.modules)) {
      if (VALID_MODULE_ID_SET.has(id) && typeof enabled === 'boolean') {
        nextModules[id] = enabled;
      }
    }
  }

  const nextHistorian = {
    ...base.historian,
    tagOverrides: { ...(base.historian.tagOverrides || {}) },
  };
  if (diff.historian && typeof diff.historian === 'object') {
    if (diff.historian.intervalMs !== undefined) nextHistorian.intervalMs = diff.historian.intervalMs;
    if (diff.historian.covDeadband !== undefined) nextHistorian.covDeadband = diff.historian.covDeadband;
    if (diff.historian.retentionDays !== undefined) nextHistorian.retentionDays = diff.historian.retentionDays;
    if (diff.historian.tags !== undefined) nextHistorian.tags = diff.historian.tags;
    if (diff.historian.tagOverrides && typeof diff.historian.tagOverrides === 'object') {
      nextHistorian.tagOverrides = {
        ...nextHistorian.tagOverrides,
        ...diff.historian.tagOverrides,
      };
    }
  }

  const nextRules = [...base.alarms.rules];
  const seenKeys = new Set(
    nextRules.map((r) => `${r.tag}|${r.operator}|${JSON.stringify(r.threshold)}`)
  );
  const seenIds = new Set(nextRules.map((r) => r.id));

  if (Array.isArray(diff.alarmsToAdd)) {
    for (const rule of diff.alarmsToAdd) {
      if (!rule || typeof rule !== 'object' || !rule.tag) continue;
      const sig = `${rule.tag}|${rule.operator}|${JSON.stringify(rule.threshold)}`;
      if (seenKeys.has(sig)) continue;
      let id = typeof rule.id === 'string' && rule.id.trim() ? rule.id.trim() : `rule_${nextRules.length + 1}`;
      while (seenIds.has(id)) {
        id = `${id}_${nextRules.length + 1}`;
      }
      seenIds.add(id);
      seenKeys.add(sig);
      nextRules.push({ ...rule, id });
    }
  }

  const nextTrends = {
    ...base.trends,
    ...(diff.trends && typeof diff.trends === 'object' ? diff.trends : {}),
  };
  const nextReports = {
    ...base.reports,
    ...(diff.reports && typeof diff.reports === 'object' ? diff.reports : {}),
  };

  // Determine preset label (keep preset if all modules match it, otherwise 'custom')
  let nextPreset = typeof diff.preset === 'string' && Object.prototype.hasOwnProperty.call(FEATURE_PRESETS, diff.preset)
    ? diff.preset
    : base.preset;

  if (nextPreset && Object.prototype.hasOwnProperty.call(FEATURE_PRESETS, nextPreset)) {
    const presetSet = new Set(FEATURE_PRESETS[nextPreset].modules);
    const matchesPreset = MODULE_CATALOG.every((m) => nextModules[m.id] === presetSet.has(m.id));
    if (!matchesPreset) nextPreset = 'custom';
  } else {
    nextPreset = 'custom';
  }

  const rawDiffAskAi =
    diff.askAi && typeof diff.askAi === 'object' && !Array.isArray(diff.askAi)
      ? diff.askAi
      : null;
  const nextAskAi = {
    enabled: nextModules['ask-ai'] === true,
    dbEngine: rawDiffAskAi
      ? normalizeAskAiDbEngine(
          rawDiffAskAi.dbEngine ?? rawDiffAskAi.databaseEngine,
          base.askAi?.dbEngine || 'sqlite',
        )
      : normalizeAskAiDbEngine(base.askAi?.dbEngine, 'sqlite'),
  };

  const rawDiffDesign =
    diff.designStudio && typeof diff.designStudio === 'object' && !Array.isArray(diff.designStudio)
      ? diff.designStudio
      : (diff.design && typeof diff.design === 'object' && !Array.isArray(diff.design) ? diff.design : null);
  const nextDesignStudio = {
    enabled: nextModules['design-studio'] === true,
    viewMode: rawDiffDesign
      ? normalizeDesignViewMode(rawDiffDesign.viewMode, base.designStudio?.viewMode || 'both')
      : normalizeDesignViewMode(base.designStudio?.viewMode, 'both'),
  };

  return normalizeFeatureConfig({
    ...base,
    preset: nextPreset,
    modules: nextModules,
    historian: nextHistorian,
    alarms: { rules: nextRules },
    trends: nextTrends,
    reports: nextReports,
    scheduler: {
      ...base.scheduler,
      enabled: nextModules.scheduler === true,
    },
    recipes: {
      ...base.recipes,
      enabled: nextModules.recipes === true,
    },
    askAi: nextAskAi,
    designStudio: nextDesignStudio,
  });
}

function isWritableMapping(mapping) {
  return Boolean(
    mapping &&
    typeof mapping === 'object' &&
    (mapping.writeEnabled === true || mapping.access === 'write' || mapping.access === 'read-write')
  );
}

/**
 * Filter registered communication mappings to those eligible for a specific feature module.
 * - `scheduler`: writable mappings only (`writeEnabled === true` or `access === 'write' | 'read-write'`).
 * - `trends`: numeric or boolean mappings (`!['string'].includes(type)`).
 * - All other features (`real-time-overview`, `alarms`, `historian`, `reports`, `event-log`, `tag-list`):
 *   all registered mappings.
 *
 * @param {string} featureId
 * @param {Array<Record<string, any>>} commMappings
 * @returns {Array<Record<string, any>>}
 */
export function filterEligibleTagsForFeature(featureId, commMappings) {
  const fid = String(featureId || '').trim();
  const list = Array.isArray(commMappings) ? commMappings : [];
  const seen = new Set();
  const registered = [];

  for (const m of list) {
    if (!m || typeof m !== 'object' || typeof m.tag !== 'string') continue;
    const tag = m.tag.trim();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    registered.push(m);
  }

  if (fid === 'event-log' || fid === 'design-studio') {
    return [];
  }

  if (fid === 'scheduler' || fid === 'recipes') {
    return registered.filter((m) => isWritableMapping(m));
  }

  if (fid === 'trends') {
    return registered.filter((m) => {
      const dt = String(m.type || '').trim().toLowerCase();
      return !['string'].includes(dt);
    });
  }

  return registered;
}

/**
 * Build a normalized per-feature tag enable/disable matrix strictly referencing ONLY exact
 * registered tag names from `commMappings` (NEVER invents or hallucinates tags).
 *
 * - If a feature is NOT explicitly listed in `featureTags` (or is `'ALL'`), defaults to all
 *   eligible registered tags for that feature (writable-only for `scheduler`, numeric/boolean
 *   for `trends`, all registered tags for other features) so legacy callers remain 100% compatible.
 * - If a feature IS explicitly listed as `string[]` (even empty `[]`), ONLY those selected exact
 *   registered tags are placed in `enable`, and all other registered tags are placed in `disable`.
 *
 * @param {Record<string, string[] | 'ALL'> | null | undefined} featureTags
 * @param {Array<Record<string, any>>} commMappings
 * @param {Array<{ id: string }>} [catalog]
 * @returns {Record<string, { enable: string[], disable: string[] }>}
 */
export function buildFeatureTagMatrix(featureTags, commMappings, catalog = MODULE_CATALOG) {
  const mappings = Array.isArray(commMappings) ? commMappings : [];
  const seen = new Set();
  const validMappings = [];
  const allRegisteredTags = [];

  for (const m of mappings) {
    if (!m || typeof m !== 'object' || typeof m.tag !== 'string') continue;
    const tag = m.tag.trim();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    validMappings.push(m);
    allRegisteredTags.push(tag);
  }

  const registeredSet = new Set(allRegisteredTags);
  const srcFeatureTags =
    featureTags && typeof featureTags === 'object' && !Array.isArray(featureTags)
      ? featureTags
      : null;

  const featureIds = [];
  const featureIdSeen = new Set();
  const catalogList = Array.isArray(catalog) && catalog.length > 0 ? catalog : MODULE_CATALOG;

  for (const mod of catalogList) {
    const id = typeof mod?.id === 'string' ? mod.id.trim() : '';
    if (id && !featureIdSeen.has(id)) {
      featureIdSeen.add(id);
      featureIds.push(id);
    }
  }

  if (srcFeatureTags) {
    for (const rawFid of Object.keys(srcFeatureTags)) {
      const id = String(rawFid || '').trim();
      if (id && !featureIdSeen.has(id)) {
        featureIdSeen.add(id);
        featureIds.push(id);
      }
    }
  }

  const matrix = {};
  for (const fid of featureIds) {
    const hasExplicit = Boolean(
      srcFeatureTags &&
      Object.prototype.hasOwnProperty.call(srcFeatureTags, fid) &&
      srcFeatureTags[fid] !== undefined
    );
    const rawVal = hasExplicit ? srcFeatureTags[fid] : 'ALL';

    if (!hasExplicit || (typeof rawVal === 'string' && rawVal.trim().toUpperCase() === 'ALL')) {
      const eligibleTags = filterEligibleTagsForFeature(fid, validMappings).map((m) => m.tag.trim());
      const eligibleSet = new Set(eligibleTags);
      matrix[fid] = {
        enable: eligibleTags,
        disable: allRegisteredTags.filter((t) => !eligibleSet.has(t)),
      };
    } else if (Array.isArray(rawVal)) {
      const selectedSet = new Set();
      for (const item of rawVal) {
        if (typeof item !== 'string') continue;
        const t = item.trim();
        if (t && registeredSet.has(t)) {
          selectedSet.add(t);
        }
      }
      matrix[fid] = {
        enable: allRegisteredTags.filter((t) => selectedSet.has(t)),
        disable: allRegisteredTags.filter((t) => !selectedSet.has(t)),
      };
    } else {
      const eligibleTags = filterEligibleTagsForFeature(fid, validMappings).map((m) => m.tag.trim());
      const eligibleSet = new Set(eligibleTags);
      matrix[fid] = {
        enable: eligibleTags,
        disable: allRegisteredTags.filter((t) => !eligibleSet.has(t)),
      };
    }
  }

  return matrix;
}
