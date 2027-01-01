/**
 * ============================================================================
 * MODULE: startup-view / domain / startupViewContract.js
 * LAYER:  Pure Domain Layer (Browser + Node ESM Isomorphic)
 * ============================================================================
 *
 * ARCHITECTURAL CONTRACT:
 *   - ZERO DOM access, ZERO DB calls, ZERO HTTP calls, ZERO filesystem calls.
 *   - ZERO imports from other SCADA feature modules (alarms, historian,
 *     ask-ai, design-studio, trends, display-profile, etc.).
 *   - Single source of truth for:
 *       1. Normalizing & validating the per-project `startupView` configuration.
 *       2. Building grouped, human-readable view options for the Builder UI.
 *       3. Deterministically resolving which view and sidebar state the
 *          client Standalone Runtime (`MERGE SCADA RT`) opens on first boot,
 *          with automatic safe fallback if a module/zone was removed or
 *          blocked by RBAC.
 *
 * SECURITY (IEC 62443 / Fail-Closed):
 *   - Static targets are strictly allowlisted (administration screens are
 *     excluded from startup targets so operator kiosks never boot into Admin).
 *   - Dynamic Design Studio zone IDs are strictly validated against an ASCII
 *     token regex with max length and prototype-pollution key rejection.
 */

export const STARTUP_VIEW_SCHEMA_VERSION = 1;

/**
 * Default startup presentation configuration for every project.
 *   - targetViewId: null  => Auto-select first enabled & authorized runtime view.
 *   - sidebarCollapsed: true => Left Project Tree starts collapsed on runtime launch
 *                               (Siemens WinCC / Ignition operator kiosk standard);
 *                               operator clicks "Project Tree" to expand on demand.
 */
export const DEFAULT_STARTUP_VIEW = Object.freeze({
  version: STARTUP_VIEW_SCHEMA_VERSION,
  targetViewId: null,
  sidebarCollapsed: true,
});

/**
 * Canonical allowlist of static runtime navigation targets selectable as a
 * client startup view. Order mirrors the Runtime Project Tree hierarchy.
 *
 * NOTE: Each entry declares the `requiredModuleId` (or `null` for core
 * connectivity panes) so the pure resolver never needs to import any module.
 */
export const STATIC_STARTUP_VIEW_CATALOG = Object.freeze([
  // --- SCADA Operations / Features ---
  Object.freeze({
    id: 'real-time-overview',
    label: 'Real-Time Overview',
    group: 'SCADA Operations / Features',
    requiredModuleId: 'real-time-overview',
  }),
  Object.freeze({
    id: 'alarms',
    label: 'Alarms (ISA-18.2)',
    group: 'SCADA Operations / Features',
    requiredModuleId: 'alarms',
  }),
  Object.freeze({
    id: 'historian',
    label: 'Historian',
    group: 'SCADA Operations / Features',
    requiredModuleId: 'historian',
  }),
  Object.freeze({
    id: 'trends:single',
    label: 'Trends · Single Device & Parameter',
    group: 'SCADA Operations / Features',
    requiredModuleId: 'trends',
  }),
  Object.freeze({
    id: 'trends:multi',
    label: 'Trends · Multi Device & Parameter',
    group: 'SCADA Operations / Features',
    requiredModuleId: 'trends',
  }),
  Object.freeze({
    id: 'reports',
    label: 'Reports',
    group: 'SCADA Operations / Features',
    requiredModuleId: 'reports',
  }),
  Object.freeze({
    id: 'event-log',
    label: 'Event Log',
    group: 'SCADA Operations / Features',
    requiredModuleId: 'event-log',
  }),
  Object.freeze({
    id: 'tag-list',
    label: 'Tag List',
    group: 'SCADA Operations / Features',
    requiredModuleId: 'tag-list',
  }),
  Object.freeze({
    id: 'scheduler',
    label: 'Scheduler',
    group: 'SCADA Operations / Features',
    requiredModuleId: 'scheduler',
  }),
  Object.freeze({
    id: 'recipes',
    label: 'Recipes',
    group: 'SCADA Operations / Features',
    requiredModuleId: 'recipes',
  }),
  Object.freeze({
    id: 'ask-ai',
    label: 'Ask AI',
    group: 'SCADA Operations / Features',
    requiredModuleId: 'ask-ai',
  }),
  Object.freeze({
    id: 'redundancy',
    label: 'High Availability (Redundancy)',
    group: 'SCADA Operations / Features',
    requiredModuleId: 'redundancy',
  }),
  // --- Design (2D / 3D Studio) ---
  Object.freeze({
    id: 'design-studio:main',
    label: 'Main Plant View (2D / 3D Studio)',
    group: 'Design (2D / 3D Studio)',
    requiredModuleId: 'design-studio',
  }),
  // --- Connectivity (Core Data Plane) ---
  Object.freeze({
    id: 'comm',
    label: 'Communication & Tags',
    group: 'Connectivity',
    requiredModuleId: null,
  }),
  Object.freeze({
    id: 'device-config',
    label: 'Device Config',
    group: 'Connectivity',
    requiredModuleId: null,
  }),
]);

const STATIC_ENTRY_BY_ID = new Map(
  STATIC_STARTUP_VIEW_CATALOG.map((entry) => [entry.id, entry]),
);

// Canonical aliases so shorthand module IDs normalize cleanly to exact nav IDs.
const TARGET_ID_ALIASES = Object.freeze({
  trends: 'trends:single',
  'design-studio': 'design-studio:main',
});

// Strict ASCII token guard for dynamic Design Studio zone IDs (blocks XSS, traversal, whitespace).
const DESIGN_ZONE_PREFIX = 'design-studio:zone:';
const SAFE_ZONE_ID_RE = /^[A-Za-z0-9._-]{1,96}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Validate and extract a safe Design Studio zone ID from a raw zone token.
 * Returns null if the token is empty, malformed, contains traversal sequences,
 * or matches a JS prototype key.
 *
 * @param {unknown} rawZoneId
 * @returns {string | null}
 */
export function sanitizeStartupZoneId(rawZoneId) {
  if (typeof rawZoneId !== 'string') return null;
  const trimmed = rawZoneId.trim();
  if (!trimmed || trimmed.includes('..') || FORBIDDEN_KEYS.has(trimmed)) {
    return null;
  }
  if (!SAFE_ZONE_ID_RE.test(trimmed)) {
    return null;
  }
  return trimmed;
}

/**
 * Build the canonical navigation target ID for a specific Design Studio zone.
 *
 * @param {unknown} rawZoneId
 * @returns {string | null}
 */
export function buildDesignZoneTargetId(rawZoneId) {
  const safeId = sanitizeStartupZoneId(rawZoneId);
  return safeId ? `${DESIGN_ZONE_PREFIX}${safeId}` : null;
}

/**
 * Parse a target view ID to check whether it points to a dynamic Design Studio zone.
 *
 * @param {unknown} targetViewId
 * @returns {string | null} Extracted safe zoneId, or null if not a zone target.
 */
export function extractDesignZoneIdFromTarget(targetViewId) {
  if (typeof targetViewId !== 'string') return null;
  const trimmed = targetViewId.trim();
  if (!trimmed.startsWith(DESIGN_ZONE_PREFIX)) return null;
  return sanitizeStartupZoneId(trimmed.slice(DESIGN_ZONE_PREFIX.length));
}

/**
 * Validate and canonicalize a raw `targetViewId`.
 * Returns `null` for empty/auto/"auto" or any disallowed/malformed value.
 *
 * @param {unknown} rawTargetId
 * @returns {string | null}
 */
export function normalizeStartupTargetViewId(rawTargetId) {
  if (rawTargetId === null || rawTargetId === undefined) return null;
  if (typeof rawTargetId !== 'string') return null;

  const trimmed = rawTargetId.trim();
  if (!trimmed || trimmed.toLowerCase() === 'auto' || FORBIDDEN_KEYS.has(trimmed)) {
    return null;
  }

  // 1. Resolve canonical shorthand aliases (e.g. 'design-studio' -> 'design-studio:main')
  const aliased = Object.prototype.hasOwnProperty.call(TARGET_ID_ALIASES, trimmed)
    ? TARGET_ID_ALIASES[trimmed]
    : trimmed;

  // 2. Allowlisted static runtime view ID
  if (STATIC_ENTRY_BY_ID.has(aliased)) {
    return aliased;
  }

  // 3. Validated dynamic Design Studio zone target ('design-studio:zone:<zoneId>')
  const zoneId = extractDesignZoneIdFromTarget(aliased);
  if (zoneId) {
    return `${DESIGN_ZONE_PREFIX}${zoneId}`;
  }

  // Fail closed: reject unknown or privileged admin view IDs
  return null;
}

/**
 * Normalize raw `startupView` configuration into a clean, serializable v1 object.
 * Backward compatible: missing/null/legacy configs safely default to:
 *   { version: 1, targetViewId: null, sidebarCollapsed: true }
 *
 * @param {Record<string, any> | null | undefined} raw
 * @returns {{ version: number, targetViewId: string | null, sidebarCollapsed: boolean }}
 */
export function normalizeStartupViewConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_STARTUP_VIEW };
  }

  const targetViewId = normalizeStartupTargetViewId(
    raw.targetViewId !== undefined ? raw.targetViewId : raw.defaultViewId,
  );

  // Default is strictly collapsed (true) unless explicitly overridden to false.
  const sidebarCollapsed =
    typeof raw.sidebarCollapsed === 'boolean'
      ? raw.sidebarCollapsed
      : DEFAULT_STARTUP_VIEW.sidebarCollapsed;

  return {
    version: STARTUP_VIEW_SCHEMA_VERSION,
    targetViewId,
    sidebarCollapsed,
  };
}

/**
 * Normalize an arbitrary array of zone records (from Design Studio service or
 * runtime API) into clean, sorted `{ id, name, order }` entries.
 *
 * @param {Array<Record<string, any>> | null | undefined} rawZones
 * @returns {Array<{ id: string, name: string, order: number }>}
 */
export function normalizeDesignZoneSummaries(rawZones) {
  if (!Array.isArray(rawZones)) return [];
  const seen = new Set();
  const list = [];

  for (let i = 0; i < rawZones.length; i++) {
    const z = rawZones[i];
    if (!z || typeof z !== 'object') continue;
    const id = sanitizeStartupZoneId(String(z.zoneId ?? z.id ?? ''));
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const name = String(z.name ?? z.title ?? z.label ?? id).trim().slice(0, 120) || id;
    const rawOrder = Number(z.zoneOrder ?? z.order ?? z.sortOrder);
    const order = Number.isFinite(rawOrder) ? rawOrder : i;
    list.push({ id, name, order });
  }

  list.sort((a, b) => a.order - b.order);
  return list;
}

/**
 * Normalize an enabled modules list (supports either an array of module IDs,
 * an array of `{ id }` objects, or a `{ [moduleId]: boolean }` map) into a Set.
 *
 * @param {Array<string | { id: string }> | Record<string, boolean> | null | undefined} enabledModules
 * @returns {Set<string>}
 */
function toEnabledModuleSet(enabledModules) {
  const set = new Set();
  if (Array.isArray(enabledModules)) {
    for (const item of enabledModules) {
      const id = typeof item === 'string' ? item.trim() : String(item?.id || '').trim();
      if (id) set.add(id);
    }
    return set;
  }
  if (enabledModules && typeof enabledModules === 'object') {
    for (const [id, enabled] of Object.entries(enabledModules)) {
      if (enabled === true && !FORBIDDEN_KEYS.has(id)) {
        set.add(id);
      }
    }
  }
  return set;
}

/**
 * Build grouped, ready-to-render dropdown options for the Builder UI picker.
 * Only exposes targets that are enabled in the project's current feature config
 * so engineers cannot accidentally pick a disabled module.
 *
 * @param {{
 *   enabledModules?: Array<string | { id: string }> | Record<string, boolean>,
 *   designZones?: Array<Record<string, any>>,
 *   designViewMode?: string,
 * }} params
 * @returns {Array<{ group: string, options: Array<{ id: string, label: string, kind: string }> }>}
 */
export function buildStartupViewOptions({
  enabledModules = [],
  designZones = [],
  designViewMode = 'both',
} = {}) {
  const enabledSet = toEnabledModuleSet(enabledModules);
  const zones = normalizeDesignZoneSummaries(designZones);
  const modeTag =
    designViewMode === '3d'
      ? '3D'
      : designViewMode === '2d'
        ? '2D'
        : '2D / 3D';

  const groupsMap = new Map();
  const pushOption = (groupName, option) => {
    if (!groupsMap.has(groupName)) {
      groupsMap.set(groupName, []);
    }
    groupsMap.get(groupName).push(option);
  };

  // 1. Static SCADA Operations, Design Main Plant View, and Connectivity panes
  for (const entry of STATIC_STARTUP_VIEW_CATALOG) {
    if (entry.requiredModuleId && !enabledSet.has(entry.requiredModuleId)) {
      continue;
    }
    const label =
      entry.id === 'design-studio:main'
        ? `Main Plant View (${modeTag} Studio)`
        : entry.label;
    pushOption(entry.group, {
      id: entry.id,
      label,
      kind: entry.id === 'design-studio:main' ? 'design-main' : 'static',
    });
  }

  // 2. Dynamic single-zone targets (only when Design Studio is enabled)
  if (enabledSet.has('design-studio') && zones.length > 0) {
    for (const z of zones) {
      pushOption('Design (2D / 3D Studio)', {
        id: `${DESIGN_ZONE_PREFIX}${z.id}`,
        label: `Zone · ${z.name}`,
        kind: 'design-zone',
      });
    }
  }

  return Array.from(groupsMap.entries()).map(([group, options]) => ({
    group,
    options,
  }));
}

/**
 * Look up a clean human-readable label for any normalized startup target ID.
 *
 * @param {string | null} targetViewId
 * @param {Array<Record<string, any>>} [designZones]
 * @returns {string}
 */
export function describeStartupViewTarget(targetViewId, designZones = []) {
  const normalized = normalizeStartupTargetViewId(targetViewId);
  if (!normalized) {
    return 'Auto (First Enabled Operational View)';
  }
  const staticEntry = STATIC_ENTRY_BY_ID.get(normalized);
  if (staticEntry) {
    return staticEntry.label;
  }
  const zoneId = extractDesignZoneIdFromTarget(normalized);
  if (zoneId) {
    const zones = normalizeDesignZoneSummaries(designZones);
    const match = zones.find((z) => z.id === zoneId);
    return match ? `Design Zone · ${match.name}` : `Design Zone · ${zoneId}`;
  }
  return normalized;
}

/**
 * Pure, deterministic Runtime Shell resolver.
 *
 * Called ONCE during Standalone Runtime (`MERGE SCADA RT`) startup bootstrap.
 * Evaluates the project's configured `startupView` against:
 *   - Modules actually enabled in this build (`enabledModules`)
 *   - Current user's RBAC navigation permissions (`canUserSeeNav`)
 *   - Preloaded Design Studio zones (`designZones`)
 *
 * Fallback guarantees (never crashes, never opens a broken/blank screen):
 *   1. If configured target is valid, enabled, and authorized -> open it.
 *   2. If configured target is a deleted Design Studio zone, but Design Studio
 *      is enabled & authorized -> degrade gracefully to `'design-studio:main'`.
 *   3. Otherwise -> fall back cleanly to the exact legacy priority order:
 *      first visible enabled module -> 'comm' -> 'device-config' -> 'admin-dashboard' -> null.
 *
 * @param {{
 *   startupView?: Record<string, any> | null,
 *   enabledModules?: Array<string | { id: string }>,
 *   designZones?: Array<Record<string, any>>,
 *   canUserSeeNav?: (navId: string) => boolean,
 *   isAdmin?: boolean,
 * }} params
 * @returns {{
 *   viewId: string | null,
 *   sidebarCollapsed: boolean,
 *   configuredTargetId: string | null,
 *   fallbackUsed: boolean,
 *   reason: string,
 * }}
 */
export function resolveRuntimeStartupView({
  startupView = null,
  enabledModules = [],
  designZones = [],
  canUserSeeNav = () => true,
  isAdmin = false,
} = {}) {
  const config = normalizeStartupViewConfig(startupView);
  const enabledList = Array.isArray(enabledModules)
    ? enabledModules
        .map((m) => (typeof m === 'string' ? m.trim() : String(m?.id || '').trim()))
        .filter(Boolean)
    : [];
  const enabledSet = new Set(enabledList);
  const zones = normalizeDesignZoneSummaries(designZones);
  const canSee = typeof canUserSeeNav === 'function' ? canUserSeeNav : () => true;

  // Compute deterministic legacy fallback target first so every exit path is safe.
  const visibleMods = enabledList.filter((id) => canSee(id));
  const legacyFallbackView = visibleMods.length
    ? visibleMods[0]
    : canSee('comm')
      ? 'comm'
      : canSee('device-config')
        ? 'device-config'
        : isAdmin
          ? 'admin-dashboard'
          : null;

  // Case A: Auto mode (no explicit target configured) -> legacy priority order.
  if (!config.targetViewId) {
    return {
      viewId: legacyFallbackView,
      sidebarCollapsed: config.sidebarCollapsed,
      configuredTargetId: null,
      fallbackUsed: false,
      reason: 'auto-default',
    };
  }

  const targetId = config.targetViewId;

  // Case B: Dynamic Design Studio single-zone target ('design-studio:zone:<id>')
  const targetZoneId = extractDesignZoneIdFromTarget(targetId);
  if (targetZoneId) {
    const designReady = enabledSet.has('design-studio') && canSee('design-studio');
    if (designReady) {
      const zoneExists = zones.some((z) => z.id === targetZoneId);
      if (zoneExists) {
        return {
          viewId: targetId,
          sidebarCollapsed: config.sidebarCollapsed,
          configuredTargetId: targetId,
          fallbackUsed: false,
          reason: 'configured-design-zone',
        };
      }
      // Zone was deleted/renamed after startup config was saved -> degrade cleanly to Main Plant View.
      return {
        viewId: 'design-studio:main',
        sidebarCollapsed: config.sidebarCollapsed,
        configuredTargetId: targetId,
        fallbackUsed: true,
        reason: 'zone-missing-fallback-main-plant',
      };
    }
    return {
      viewId: legacyFallbackView,
      sidebarCollapsed: config.sidebarCollapsed,
      configuredTargetId: targetId,
      fallbackUsed: true,
      reason: 'design-studio-unavailable-fallback',
    };
  }

  // Case C: Static allowlisted target (SCADA module, Trends sub-view, Main Plant View, or Connectivity)
  const staticEntry = STATIC_ENTRY_BY_ID.get(targetId);
  if (staticEntry) {
    const moduleReady =
      !staticEntry.requiredModuleId || enabledSet.has(staticEntry.requiredModuleId);
    const navPermissionKey = staticEntry.requiredModuleId || staticEntry.id;
    const authorized = canSee(navPermissionKey);

    if (moduleReady && authorized) {
      return {
        viewId: targetId,
        sidebarCollapsed: config.sidebarCollapsed,
        configuredTargetId: targetId,
        fallbackUsed: false,
        reason: 'configured-static-view',
      };
    }

    return {
      viewId: legacyFallbackView,
      sidebarCollapsed: config.sidebarCollapsed,
      configuredTargetId: targetId,
      fallbackUsed: true,
      reason: moduleReady ? 'unauthorized-fallback' : 'module-disabled-fallback',
    };
  }

  // Defensive fallback (should be unreachable after normalization)
  return {
    viewId: legacyFallbackView,
    sidebarCollapsed: config.sidebarCollapsed,
    configuredTargetId: targetId,
    fallbackUsed: true,
    reason: 'unknown-target-fallback',
  };
}
