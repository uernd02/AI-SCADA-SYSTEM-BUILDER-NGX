// Pure domain contracts, module catalog, presets, normalization, and deterministic pre-flight checks.
// STRICTLY PURE: zero I/O, zero DB, zero external dependencies, zero artificial item caps.

let _redundancySchema = null;
try {
  _redundancySchema = await import('../redundancy/domain/schema.mjs');
} catch {
  _redundancySchema = null;
}

// Optional zero-coupling import of the pure startup-view domain contract.
// Falls back cleanly if a stripped build omits modules/startup-view/.
let _startupViewContract = null;
try {
  _startupViewContract = await import('../startup-view/domain/startupViewContract.js');
} catch {
  _startupViewContract = null;
}

const normalizeStartupView =
  _startupViewContract?.normalizeStartupViewConfig ||
  ((raw) => ({
    version: 1,
    targetViewId: typeof raw?.targetViewId === 'string' && raw.targetViewId.trim() ? raw.targetViewId.trim() : null,
    sidebarCollapsed: typeof raw?.sidebarCollapsed === 'boolean' ? raw.sidebarCollapsed : true,
  }));

/**
 * Re-exported pure zone summary normalizer so Builder services never need
 * sibling-module imports across module directories.
 */
export const normalizeStartupDesignZones =
  _startupViewContract?.normalizeDesignZoneSummaries ||
  ((rawZones) => (Array.isArray(rawZones) ? rawZones : []));

const SECRET_KEY_RE = /(secret|password|passwd|token|api_?key|hmac_?key|private_?key|signing_?key|preshared_?key|credentials?)$/i;
const SAFE_SECRET_REF_KEYS = new Set(['secretenvvar']);
const FORBIDDEN_CLONE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isSecretLikeKey(key) {
  const k = String(key || '').trim();
  if (!k) return false;
  if (SAFE_SECRET_REF_KEYS.has(k.toLowerCase())) return false;
  return SECRET_KEY_RE.test(k);
}

export function fallbackStripSecrets(value) {
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => fallbackStripSecrets(item));
  }
  const out = {};
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_CLONE_KEYS.has(key) || isSecretLikeKey(key)) continue;
    out[key] = fallbackStripSecrets(value[key]);
  }
  return out;
}

const defaultRedundancyConfig = _redundancySchema?.defaultRedundancyConfig || (() => ({
  enabled: false,
  mode: 'standalone',
  clusterId: 'cluster-default',
  nodes: [],
}));
const validateRedundancyConfig = _redundancySchema?.validateRedundancyConfig || ((raw) => ({
  ok: true,
  config: { ...defaultRedundancyConfig(), ...(raw && typeof raw === 'object' ? raw : {}) },
}));
const stripSecretsForExport = (cfg) => {
  const stripped = typeof _redundancySchema?.stripSecretsForExport === 'function'
    ? _redundancySchema.stripSecretsForExport(cfg)
    : cfg;
  return fallbackStripSecrets(stripped);
};

export const MODULE_CATALOG = Object.freeze([
  Object.freeze({
    id: 'real-time-overview',
    name: 'Real-Time Overview',
    order: 10,
    defaultOn: true,
    group: 'Operations',
    description: 'Live device health, real-time KPI cards, and current tag telemetry monitor.',
  }),
  Object.freeze({
    id: 'alarms',
    name: 'Alarms (ISA-18.2)',
    order: 20,
    defaultOn: true,
    group: 'Operations',
    description: 'ISA-18.2 alarm lifecycle (UNACK, ACK, SHELVED, RTN), threshold rules, and acknowledgement.',
  }),
  Object.freeze({
    id: 'historian',
    name: 'Historian',
    order: 30,
    defaultOn: true,
    group: 'Data & Analytics',
    description: 'Compact SQLite time-series archival with COV deadband, retention pruning, and CSV export.',
  }),
  Object.freeze({
    id: 'trends',
    name: 'Trends',
    order: 40,
    defaultOn: true,
    group: 'Data & Analytics',
    softDepends: Object.freeze(['historian']),
    description: 'Multi-pen interactive historical trend charts backed by Historian.',
  }),
  Object.freeze({
    id: 'reports',
    name: 'Reports',
    order: 50,
    defaultOn: true,
    group: 'Data & Analytics',
    description: 'Operational shift/daily summary reports, alarm statistics, and formula-safe CSV/HTML export.',
  }),
  Object.freeze({
    id: 'event-log',
    name: 'Event Log',
    order: 60,
    defaultOn: true,
    group: 'Governance',
    description: 'Immutable operational audit trail for writes, alarms, schedules, and configuration revisions.',
  }),
  Object.freeze({
    id: 'tag-list',
    name: 'Tag List',
    order: 70,
    defaultOn: true,
    group: 'Engineering',
    description: 'Engineering tag directory, live quality diagnostics, and safety-bounded manual writes.',
  }),
  Object.freeze({
    id: 'scheduler',
    name: 'Scheduler',
    order: 80,
    defaultOn: false,
    group: 'Automation',
    description: 'Time-based setpoint and command schedules with safety validation and audit logging.',
  }),
  Object.freeze({
    id: 'recipes',
    name: 'Recipes',
    order: 90,
    defaultOn: false,
    group: 'Automation',
    description: 'ISA-88 setpoint recipe templates, versioned approval lifecycle, interlock-guarded PLC download, and readback verification.',
  }),
  Object.freeze({
    id: 'ask-ai',
    name: 'Ask AI',
    order: 100,
    defaultOn: false,
    group: 'Intelligence',
    description: 'Read-only SCADA AI assistant with built-in local SQLite (default, zero setup) or optional PostgreSQL 16 enterprise storage, full-text RAG, ISA-95/ISA-18.2/OPC-UA analytics, encrypted provider settings, and handover cleanup.',
  }),
  Object.freeze({
    id: 'redundancy',
    name: 'High Availability & Redundancy',
    order: 110,
    defaultOn: false,
    group: 'High Availability',
    description: 'N-node High Availability, Hot/Warm Standby failover, Active-Active deterministic device sharding, quorum split-brain fencing, HMAC-SHA256 peer auth, and Store-and-Forward historian resilience.',
  }),
  Object.freeze({
    id: 'design-studio',
    name: 'Design (2D / 3D Studio)',
    order: 120,
    defaultOn: false,
    group: 'Engineering',
    description: 'Unified 2D P&ID and 3D Digital Twin HMI with selectable 2D, 3D, or 2D + 3D view mode, multi-device bindings, and live operator faceplates.',
  }),
]);

export const ASK_AI_DB_ENGINES = Object.freeze(['sqlite', 'postgres']);

export function normalizeAskAiDbEngine(raw, fallback = 'sqlite') {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === 'sqlite' || s === 'sqlite3' || s === 'local') return 'sqlite';
  if (s === 'postgres' || s === 'postgresql' || s === 'pg') return 'postgres';
  return fallback;
}

export const DESIGN_VIEW_MODES = Object.freeze(['2d', '3d', 'both']);

export function normalizeDesignViewMode(raw, fallback = 'both') {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === '2d') return '2d';
  if (s === '3d') return '3d';
  if (s === 'both' || s === 'split' || s === '2d+3d' || s === '2d_3d') return 'both';
  return fallback;
}

export function designViewModeToSceneMode(viewMode) {
  const mode = normalizeDesignViewMode(viewMode, 'both');
  if (mode === '2d') return '2d';
  if (mode === '3d') return '3d';
  return 'split';
}

export function resolveDesignViewCapabilities(viewMode) {
  const mode = normalizeDesignViewMode(viewMode, 'both');
  return Object.freeze({
    viewMode: mode,
    enable2d: mode === '2d' || mode === 'both',
    enable3d: mode === '3d' || mode === 'both',
    enableSplit: mode === 'both',
  });
}

export const MODULE_IDS = Object.freeze(MODULE_CATALOG.map((m) => m.id));

export const MODULE_BY_ID = Object.freeze(
  Object.fromEntries(MODULE_CATALOG.map((m) => [m.id, m]))
);

export const FEATURE_PRESETS = Object.freeze({
  'full-scada': Object.freeze({
    id: 'full-scada',
    name: 'Full SCADA',
    description: 'Core 8 SCADA operational, analytics, governance, engineering, and scheduling modules (excluding batch recipes).',
    modules: Object.freeze([
      'real-time-overview',
      'alarms',
      'historian',
      'trends',
      'reports',
      'event-log',
      'tag-list',
      'scheduler',
    ]),
  }),
  'energy-utility': Object.freeze({
    id: 'energy-utility',
    name: 'Energy & Utility',
    description: 'Real-time monitoring, ISA-18.2 alarms, historian, trends, reports, audit trail, and tag directory.',
    modules: Object.freeze([
      'real-time-overview',
      'alarms',
      'historian',
      'trends',
      'reports',
      'event-log',
      'tag-list',
    ]),
  }),
  'bms-hvac': Object.freeze({
    id: 'bms-hvac',
    name: 'BMS / HVAC',
    description: 'Building automation monitoring, alarms, historian, trends, time-based scheduler, and event log.',
    modules: Object.freeze([
      'real-time-overview',
      'alarms',
      'historian',
      'trends',
      'scheduler',
      'event-log',
    ]),
  }),
  'edge-logger': Object.freeze({
    id: 'edge-logger',
    name: 'Edge Logger',
    description: 'Lightweight edge telemetry acquisition, SQLite historian, tag list, and automated reports.',
    modules: Object.freeze([
      'real-time-overview',
      'historian',
      'tag-list',
      'reports',
    ]),
  }),
  'batch-manufacturing': Object.freeze({
    id: 'batch-manufacturing',
    name: 'Batch Manufacturing',
    description: 'Full SCADA monitoring, alarms, historian, trends, reports, scheduler, and ISA-88 recipe setpoint management.',
    modules: Object.freeze([
      'real-time-overview',
      'alarms',
      'historian',
      'trends',
      'reports',
      'event-log',
      'tag-list',
      'scheduler',
      'recipes',
    ]),
  }),
});

export const NUMERIC_DATA_TYPES = Object.freeze(
  new Set(['uint16', 'int16', 'uint32', 'int32', 'float32', 'float64', 'number'])
);

export const ORDERED_ALARM_OPERATORS = Object.freeze(
  new Set(['>', '<', '>=', '<=', 'gt', 'lt', 'gte', 'lte'])
);

export const VALID_TREND_RANGES = Object.freeze(
  new Set(['5m', '15m', '30m', '1h', '6h', '12h', '24h', '7d', '30d'])
);

function dedupeNonEmptyStrings(items) {
  if (!Array.isArray(items)) return [];
  const seen = new Set();
  const out = [];
  for (const item of items) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function normalizeAlarmRule(raw, idx) {
  if (!raw || typeof raw !== 'object') return null;
  const tag = typeof raw.tag === 'string' ? raw.tag.trim() : '';
  const id = typeof raw.id === 'string' && raw.id.trim()
    ? raw.id.trim()
    : `rule_${idx + 1}`;
  const name = typeof raw.name === 'string' && raw.name.trim()
    ? raw.name.trim()
    : (tag ? `${tag} Alarm` : `Alarm Rule ${idx + 1}`);
  const operator = typeof raw.operator === 'string' && raw.operator.trim()
    ? raw.operator.trim()
    : '>';
  const threshold = raw.threshold === undefined || raw.threshold === null || raw.threshold === ''
    ? null
    : (typeof raw.threshold === 'boolean'
        ? raw.threshold
        : Number.isFinite(Number(raw.threshold))
          ? Number(raw.threshold)
          : raw.threshold);
  const deadband = Number.isFinite(Number(raw.deadband)) && Number(raw.deadband) >= 0
    ? Number(raw.deadband)
    : 0;
  const delayMs = Number.isFinite(Number(raw.delayMs)) && Number(raw.delayMs) >= 0
    ? Math.floor(Number(raw.delayMs))
    : 0;
  const rawPriority = String(raw.priority || raw.severity || 'MEDIUM').toUpperCase();
  const priority = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'DIAGNOSTIC'].includes(rawPriority)
    ? rawPriority
    : 'MEDIUM';

  const normalized = {
    id,
    name,
    tag,
    operator,
    threshold,
    deadband,
    delayMs,
    priority,
    message: typeof raw.message === 'string' ? raw.message.trim() : '',
    enabled: raw.enabled !== false,
    latching: raw.latching === true,
  };

  if (raw.highLimit !== undefined && raw.highLimit !== null && Number.isFinite(Number(raw.highLimit))) {
    normalized.highLimit = Number(raw.highLimit);
  }
  if (raw.lowLimit !== undefined && raw.lowLimit !== null && Number.isFinite(Number(raw.lowLimit))) {
    normalized.lowLimit = Number(raw.lowLimit);
  }
  if (raw.unit !== undefined && raw.unit !== null) {
    normalized.unit = String(raw.unit).trim();
  }

  return normalized;
}

function normalizeTagOverrides(rawOverrides) {
  const out = {};
  if (!rawOverrides || typeof rawOverrides !== 'object' || Array.isArray(rawOverrides)) {
    return out;
  }
  for (const [rawTag, cfg] of Object.entries(rawOverrides)) {
    const tag = String(rawTag || '').trim();
    if (!tag || !cfg || typeof cfg !== 'object' || Array.isArray(cfg)) continue;
    const entry = {};
    if (cfg.enabled !== undefined) entry.enabled = Boolean(cfg.enabled);
    if (cfg.intervalMs !== undefined && Number.isFinite(Number(cfg.intervalMs)) && Number(cfg.intervalMs) >= 250) {
      entry.intervalMs = Math.floor(Number(cfg.intervalMs));
    }
    if (cfg.covDeadband !== undefined && Number.isFinite(Number(cfg.covDeadband)) && Number(cfg.covDeadband) >= 0) {
      entry.covDeadband = Number(cfg.covDeadband);
    }
    out[tag] = entry;
  }
  return out;
}

function normalizeFeatureTags(rawFeatureTags) {
  if (!rawFeatureTags || typeof rawFeatureTags !== 'object' || Array.isArray(rawFeatureTags)) {
    return undefined;
  }
  const out = {};
  for (const [rawFid, rawVal] of Object.entries(rawFeatureTags)) {
    const fid = String(rawFid || '').trim();
    if (!fid) continue;
    if (typeof rawVal === 'string' && rawVal.trim().toUpperCase() === 'ALL') {
      out[fid] = 'ALL';
    } else if (Array.isArray(rawVal)) {
      out[fid] = dedupeNonEmptyStrings(rawVal);
    }
  }
  return out;
}

/**
 * Normalize raw feature configuration into a canonical v1 contract with ZERO artificial caps.
 *
 * @param {Record<string, any> | null | undefined} rawConfig
 */
export function normalizeFeatureConfig(rawConfig) {
  const src = rawConfig && typeof rawConfig === 'object' ? rawConfig : {};

  const rawPreset = typeof src.preset === 'string' ? src.preset.trim() : '';
  const hasKnownPreset = Object.prototype.hasOwnProperty.call(FEATURE_PRESETS, rawPreset);
  const presetDef = hasKnownPreset ? FEATURE_PRESETS[rawPreset] : null;
  const presetSet = presetDef ? new Set(presetDef.modules) : null;

  const rawModules = src.modules && typeof src.modules === 'object' && !Array.isArray(src.modules)
    ? src.modules
    : null;

  const modules = {};
  for (const entry of MODULE_CATALOG) {
    if (rawModules && typeof rawModules[entry.id] === 'boolean') {
      modules[entry.id] = rawModules[entry.id];
    } else if (presetSet) {
      modules[entry.id] = presetSet.has(entry.id);
    } else {
      modules[entry.id] = entry.defaultOn;
    }
  }

  let preset = hasKnownPreset ? rawPreset : 'custom';
  if (!hasKnownPreset && !rawModules) {
    preset = 'energy-utility';
  }

  // Historian config (no caps on tags or tagOverrides)
  const rawHist = src.historian && typeof src.historian === 'object' ? src.historian : {};
  const rawInterval = Number(rawHist.intervalMs);
  const intervalMs = Number.isFinite(rawInterval) && rawInterval >= 250
    ? Math.floor(rawInterval)
    : 5000;
  const rawDeadband = Number(rawHist.covDeadband);
  const covDeadband = Number.isFinite(rawDeadband) && rawDeadband >= 0
    ? rawDeadband
    : 0;
  const rawRetention = Number(rawHist.retentionDays);
  const retentionDays = Number.isFinite(rawRetention) && rawRetention >= 1
    ? Math.floor(rawRetention)
    : 90;

  let historianTags = 'ALL_NUMERIC';
  const rawHistMode = typeof rawHist.mode === 'string' ? rawHist.mode.trim().toUpperCase() : '';
  if (rawHist.tags === 'ALL' || rawHist.tags === 'ALL_NUMERIC') {
    historianTags = rawHist.tags;
  } else if (Array.isArray(rawHist.tags)) {
    historianTags = dedupeNonEmptyStrings(rawHist.tags);
  } else if (rawHistMode === 'ALL' || rawHistMode === 'ALL_NUMERIC') {
    historianTags = rawHistMode;
  }

  const tagOverrides = normalizeTagOverrides(rawHist.tagOverrides);

  // Alarms config (no cap on rules)
  const rawAlarms = src.alarms && typeof src.alarms === 'object' ? src.alarms : {};
  const rules = Array.isArray(rawAlarms.rules)
    ? rawAlarms.rules.map((r, i) => normalizeAlarmRule(r, i)).filter(Boolean)
    : [];

  // Trends config (no cap on defaultTags)
  const rawTrends = src.trends && typeof src.trends === 'object' ? src.trends : {};
  const defaultRange = typeof rawTrends.defaultRange === 'string' && VALID_TREND_RANGES.has(rawTrends.defaultRange.trim())
    ? rawTrends.defaultRange.trim()
    : '1h';
  const defaultTags = dedupeNonEmptyStrings(rawTrends.defaultTags);

  // Reports config
  const rawReports = src.reports && typeof src.reports === 'object' ? src.reports : {};
  const dailyEnabled = rawReports.dailyEnabled !== false;
  const timezone = typeof rawReports.timezone === 'string' && rawReports.timezone.trim()
    ? rawReports.timezone.trim()
    : 'UTC';

  // Scheduler config
  const rawScheduler = src.scheduler && typeof src.scheduler === 'object' ? src.scheduler : {};
  const schedulerEnabled = typeof rawScheduler.enabled === 'boolean'
    ? rawScheduler.enabled
    : modules.scheduler === true;

  // Recipes config
  const rawRecipes = src.recipes && typeof src.recipes === 'object' ? src.recipes : {};
  const recipesEnabled = typeof rawRecipes.enabled === 'boolean'
    ? rawRecipes.enabled
    : modules.recipes === true;

  // Ask AI config (modules['ask-ai'] is the single source of truth; defaults to local SQLite)
  const rawAskAi =
    src.askAi && typeof src.askAi === 'object' && !Array.isArray(src.askAi)
      ? src.askAi
      : {};
  const askAiEnabled = modules['ask-ai'] === true;

  // Design Studio config (modules['design-studio'] is the single source of truth)
  const rawDesign =
    src.designStudio && typeof src.designStudio === 'object' && !Array.isArray(src.designStudio)
      ? src.designStudio
      : (src.design && typeof src.design === 'object' && !Array.isArray(src.design) ? src.design : {});
  const designEnabled = modules['design-studio'] === true;

  // Redundancy config (pure domain normalization + secret stripping; defaults cleanly when omitted)
  let redundancyConfig;
  if (src.redundancy && typeof src.redundancy === 'object' && !Array.isArray(src.redundancy)) {
    const validatedRedundancy = validateRedundancyConfig(src.redundancy);
    if (validatedRedundancy.ok && validatedRedundancy.config) {
      redundancyConfig = stripSecretsForExport(validatedRedundancy.config);
    } else {
      const strippedFallback = stripSecretsForExport(src.redundancy);
      redundancyConfig = stripSecretsForExport({
        ...defaultRedundancyConfig(),
        ...(strippedFallback && typeof strippedFallback === 'object' ? strippedFallback : {}),
      });
    }
  } else {
    redundancyConfig = stripSecretsForExport(defaultRedundancyConfig());
  }

  // Optional enterprise PG modules list (e.g. mod_auth, mod_design, mod_integrations, mod_redundancy)
  const enterpriseModules = Array.isArray(src.enterpriseModules)
    ? dedupeNonEmptyStrings(src.enterpriseModules)
    : (Array.isArray(src.pgModules) ? dedupeNonEmptyStrings(src.pgModules) : undefined);

  // Optional per-feature tag selection map (Record<string, string[] | 'ALL'>)
  const featureTags = normalizeFeatureTags(src.featureTags);

  // Client Runtime Startup View & Initial Left Sidebar State (WinCC / Ignition style).
  // Normalized strictly via modules/startup-view/domain/startupViewContract.js (zero business logic here).
  const startupView = normalizeStartupView(src.startupView);

  const normalized = {
    version: 1,
    preset,
    modules,
    historian: {
      intervalMs,
      covDeadband,
      retentionDays,
      tags: historianTags,
      tagOverrides,
    },
    alarms: {
      rules,
    },
    trends: {
      defaultRange,
      defaultTags,
    },
    reports: {
      dailyEnabled,
      timezone,
    },
    scheduler: {
      enabled: schedulerEnabled,
    },
    recipes: {
      enabled: recipesEnabled,
    },
    askAi: {
      enabled: askAiEnabled,
      dbEngine: normalizeAskAiDbEngine(rawAskAi.dbEngine ?? rawAskAi.databaseEngine, 'sqlite'),
    },
    designStudio: {
      enabled: designEnabled,
      viewMode: normalizeDesignViewMode(rawDesign.viewMode, 'both'),
    },
    redundancy: redundancyConfig,
    startupView,
  };

  if (featureTags !== undefined) {
    normalized.featureTags = featureTags;
  }
  if (enterpriseModules !== undefined) {
    normalized.enterpriseModules = enterpriseModules;
  }

  return normalized;
}

function modbusRegisterWidth(mapping) {
  const area = String(mapping?.area || mapping?.driverFields?.area || 'holding').toLowerCase();
  if (area === 'coil' || area === 'discrete') return 1;
  const type = String(mapping?.type || 'uint16').toLowerCase();
  if (type === 'float64') return 4;
  if (type === 'uint32' || type === 'int32' || type === 'float32') return 2;
  return 1;
}

function modbusEndpointKey(device, area) {
  const proto = String(device?.protocol || '').toLowerCase();
  const unitId = device?.unitId ?? 1;
  if (proto === 'modbus-rtu' || proto === 'modbus-ascii') {
    const serial = String(device?.serialPath || device?.id || '').trim().toUpperCase();
    return `serial:${serial}:unit=${unitId}:area=${area}`;
  }
  const host = String(device?.host || device?.id || '').trim().toLowerCase();
  const port = device?.port ?? 502;
  return `tcp:${host}:${port}:unit=${unitId}:area=${area}`;
}

function isWritableMapping(mapping) {
  if (!mapping || typeof mapping !== 'object') return false;
  return (
    mapping.writeEnabled === true ||
    mapping.access === 'write' ||
    mapping.access === 'read-write'
  );
}

/**
 * Run deterministic pre-flight validation against the project's feature config and real communication mappings.
 *
 * @param {{ projectId?: string, config?: Record<string, any>, commConfig?: { devices?: any[], mappings?: any[] } }} params
 */
export function runPreflightChecks({ projectId = '', config, commConfig } = {}) {
  const normalized = normalizeFeatureConfig(config);
  const devices = Array.isArray(commConfig?.devices) ? commConfig.devices : [];
  const mappings = Array.isArray(commConfig?.mappings) ? commConfig.mappings : [];

  const deviceById = new Map(devices.map((d) => [d.id, d]));
  const mappingByTag = new Map();
  for (const m of mappings) {
    if (m && typeof m.tag === 'string' && m.tag.trim()) {
      mappingByTag.set(m.tag, m);
    }
  }

  const blockers = [];
  const warnings = [];
  const info = [];

  const enabledModules = MODULE_CATALOG
    .filter((m) => normalized.modules[m.id] === true)
    .map((m) => m.id);

  // 1. Trends enabled without Historian -> warning with auto-suggestion
  if (normalized.modules.trends === true && normalized.modules.historian !== true) {
    warnings.push({
      code: 'TRENDS_WITHOUT_HISTORIAN',
      severity: 'warning',
      module: 'trends',
      message: 'Trends is enabled while Historian is disabled. Trends requires Historian to query historical data.',
      suggestion: {
        action: 'enable_module',
        moduleId: 'historian',
        label: 'Enable Historian module',
      },
    });
  }

  // 2. Check Alarm rules: unknown tags + operator/type compatibility
  for (const rule of normalized.alarms.rules) {
    if (!rule.tag) {
      blockers.push({
        code: 'ALARM_MISSING_TAG',
        severity: 'blocker',
        module: 'alarms',
        ruleId: rule.id,
        message: `Alarm rule "${rule.name}" has no bound tag.`,
      });
      continue;
    }

    const mapping = mappingByTag.get(rule.tag);
    if (!mapping) {
      blockers.push({
        code: 'UNKNOWN_ALARM_TAG',
        severity: 'blocker',
        module: 'alarms',
        ruleId: rule.id,
        tag: rule.tag,
        message: `Alarm rule "${rule.name}" references unknown tag "${rule.tag}" (not found in saved project mappings).`,
      });
      continue;
    }

    const op = String(rule.operator || '').toLowerCase();
    const dataType = String(mapping.type || '').toLowerCase();
    if (ORDERED_ALARM_OPERATORS.has(op)) {
      if (!NUMERIC_DATA_TYPES.has(dataType)) {
        blockers.push({
          code: 'ALARM_OPERATOR_TYPE_MISMATCH',
          severity: 'blocker',
          module: 'alarms',
          ruleId: rule.id,
          tag: rule.tag,
          message: `Alarm rule "${rule.name}" uses ordered operator "${rule.operator}" on non-numeric tag "${rule.tag}" (type: ${mapping.type || 'unknown'}).`,
        });
      } else if (rule.threshold === null || typeof rule.threshold !== 'number' || !Number.isFinite(rule.threshold)) {
        blockers.push({
          code: 'ALARM_INVALID_THRESHOLD',
          severity: 'blocker',
          module: 'alarms',
          ruleId: rule.id,
          tag: rule.tag,
          message: `Alarm rule "${rule.name}" requires a finite numeric threshold for operator "${rule.operator}".`,
        });
      }
    }
  }

  // 3. Check Historian explicit tag references & overrides against exact mapping tags
  if (Array.isArray(normalized.historian.tags)) {
    for (const tagName of normalized.historian.tags) {
      if (!mappingByTag.has(tagName)) {
        blockers.push({
          code: 'UNKNOWN_HISTORIAN_TAG',
          severity: 'blocker',
          module: 'historian',
          tag: tagName,
          message: `Historian tag list references unknown tag "${tagName}" (not found in saved project mappings).`,
        });
      }
    }
  }

  for (const tagName of Object.keys(normalized.historian.tagOverrides)) {
    if (!mappingByTag.has(tagName)) {
      warnings.push({
        code: 'UNKNOWN_HISTORIAN_OVERRIDE_TAG',
        severity: 'warning',
        module: 'historian',
        tag: tagName,
        message: `Historian per-tag override references unknown tag "${tagName}".`,
      });
    }
  }

  // 4. Check Trends defaultTags against exact mapping tags
  for (const tagName of normalized.trends.defaultTags) {
    if (!mappingByTag.has(tagName)) {
      warnings.push({
        code: 'UNKNOWN_TREND_TAG',
        severity: 'warning',
        module: 'trends',
        tag: tagName,
        message: `Trends default tag "${tagName}" is not present in saved project mappings.`,
      });
    }
  }

  // 5. Check write-enabled numeric tags for safe writeMin / writeMax bounds
  let writableTagCount = 0;
  for (const mapping of mappings) {
    if (!mapping || mapping.enabled === false) continue;
    if (!isWritableMapping(mapping)) continue;
    writableTagCount++;

    const dataType = String(mapping.type || '').toLowerCase();
    if (!NUMERIC_DATA_TYPES.has(dataType)) continue;

    const hasMin = mapping.writeMin !== undefined && mapping.writeMin !== null && mapping.writeMin !== '' && Number.isFinite(Number(mapping.writeMin));
    const hasMax = mapping.writeMax !== undefined && mapping.writeMax !== null && mapping.writeMax !== '' && Number.isFinite(Number(mapping.writeMax));

    if (!hasMin || !hasMax) {
      warnings.push({
        code: 'WRITE_TAG_MISSING_BOUNDS',
        severity: 'warning',
        module: 'tag-list',
        tag: mapping.tag,
        deviceId: mapping.deviceId,
        message: `Writable numeric tag "${mapping.tag}" does not define both writeMin and writeMax safety limits.`,
      });
    } else if (Number(mapping.writeMin) > Number(mapping.writeMax)) {
      blockers.push({
        code: 'WRITE_TAG_INVALID_BOUNDS',
        severity: 'blocker',
        module: 'tag-list',
        tag: mapping.tag,
        deviceId: mapping.deviceId,
        message: `Writable tag "${mapping.tag}" has writeMin (${mapping.writeMin}) greater than writeMax (${mapping.writeMax}).`,
      });
    }
  }

  if (normalized.modules.scheduler === true && writableTagCount === 0) {
    warnings.push({
      code: 'SCHEDULER_NO_WRITABLE_TAGS',
      severity: 'warning',
      module: 'scheduler',
      message: 'Scheduler is enabled, but this project currently has no writable tags configured.',
    });
  }

  if (normalized.modules.recipes === true && writableTagCount === 0) {
    warnings.push({
      code: 'RECIPES_NO_WRITABLE_TAGS',
      severity: 'warning',
      module: 'recipes',
      message: 'Recipes is enabled, but this project currently has no writable tags configured.',
    });
  }

  // 6. Check Modbus register/coil address collisions across same device/endpoint/area
  const modbusGroups = new Map();
  for (const mapping of mappings) {
    if (!mapping || mapping.enabled === false) continue;
    const device = deviceById.get(mapping.deviceId);
    if (!device || !String(device.protocol || '').toLowerCase().startsWith('modbus')) continue;

    const area = String(mapping.area || mapping.driverFields?.area || 'holding').toLowerCase();
    const rawAddr = mapping.address ?? mapping.driverFields?.address;
    const start = Number(rawAddr);
    if (!Number.isInteger(start) || start < 0) continue;

    const width = modbusRegisterWidth(mapping);
    const end = start + width - 1;
    const groupKey = modbusEndpointKey(device, area);
    if (!modbusGroups.has(groupKey)) modbusGroups.set(groupKey, []);
    modbusGroups.get(groupKey).push({
      mapping,
      device,
      area,
      start,
      end,
      writable: isWritableMapping(mapping),
    });
  }

  let collisionCount = 0;
  for (const [, entries] of modbusGroups) {
    entries.sort((a, b) => a.start - b.start || a.end - b.end);
    for (let i = 0; i < entries.length; i++) {
      const a = entries[i];
      for (let j = i + 1; j < entries.length; j++) {
        const b = entries[j];
        if (b.start > a.end) break;
        collisionCount++;
        const bothWriteConflict = a.writable || b.writable;
        const rangeA = a.start === a.end ? `${a.start}` : `${a.start}-${a.end}`;
        const rangeB = b.start === b.end ? `${b.start}` : `${b.start}-${b.end}`;
        const detail = `Modbus ${a.area} address overlap between "${a.mapping.tag}" (${rangeA}) and "${b.mapping.tag}" (${rangeB}) on ${a.device.name || a.device.id}.`;

        if (bothWriteConflict) {
          blockers.push({
            code: 'MODBUS_ADDRESS_COLLISION',
            severity: 'blocker',
            module: 'tag-list',
            deviceId: a.device.id,
            tag: a.mapping.tag,
            message: `${detail} Overlapping writable registers can cause conflicting PLC writes.`,
          });
        } else {
          warnings.push({
            code: 'MODBUS_ADDRESS_COLLISION',
            severity: 'warning',
            module: 'tag-list',
            deviceId: a.device.id,
            tag: a.mapping.tag,
            message: detail,
          });
        }
      }
    }
  }

  // 7. Informational context
  if (devices.length === 0) {
    info.push({
      code: 'NO_DEVICES_CONFIGURED',
      severity: 'info',
      module: 'real-time-overview',
      message: 'No industrial devices are configured in this project yet. Add real devices in Communication Setup.',
    });
  } else if (mappings.length === 0) {
    info.push({
      code: 'NO_TAGS_MAPPED',
      severity: 'info',
      module: 'tag-list',
      message: `${devices.length} device(s) configured, but no tag mappings are registered yet.`,
    });
  }

  // 8. Deterministic 90-day SQLite historian storage estimate
  let boundHistorianTagCount = 0;
  if (normalized.modules.historian === true) {
    const readableMappings = mappings.filter((m) => m && m.enabled !== false && m.access !== 'write');
    if (normalized.historian.tags === 'ALL') {
      boundHistorianTagCount = readableMappings.length;
    } else if (normalized.historian.tags === 'ALL_NUMERIC') {
      boundHistorianTagCount = readableMappings.filter((m) => NUMERIC_DATA_TYPES.has(String(m.type || '').toLowerCase())).length;
    } else if (Array.isArray(normalized.historian.tags)) {
      boundHistorianTagCount = normalized.historian.tags.filter((t) => mappingByTag.has(t)).length;
    }
  }

  // Compact schema (integer tag_id + ts_ms + val_num + quality + B-tree index) ~ 48 bytes/sample
  const BYTES_PER_SAMPLE = 48;
  const MS_IN_90_DAYS = 90 * 24 * 60 * 60 * 1000;
  const samplesPerTag90d = MS_IN_90_DAYS / Math.max(250, normalized.historian.intervalMs);
  const estimatedStorageMbPer90d = Number(
    ((boundHistorianTagCount * samplesPerTag90d * BYTES_PER_SAMPLE) / (1024 * 1024)).toFixed(2)
  );

  if (estimatedStorageMbPer90d > 2048) {
    warnings.push({
      code: 'HIGH_HISTORIAN_STORAGE_ESTIMATE',
      severity: 'warning',
      module: 'historian',
      message: `Estimated 90-day Historian storage is ${estimatedStorageMbPer90d} MB (${boundHistorianTagCount} tags at ${normalized.historian.intervalMs} ms). Consider increasing intervalMs or configuring a COV deadband.`,
    });
  }

  return {
    ok: blockers.length === 0,
    projectId,
    blockers,
    warnings,
    info,
    summary: {
      deviceCount: devices.length,
      tagCount: mappings.length,
      enabledModules,
      boundHistorianTagCount,
      estimatedStorageMbPer90d,
      collisionCount,
    },
  };
}
