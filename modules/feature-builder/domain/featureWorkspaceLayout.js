// Pure Domain Model — Feature Builder Split Workspace Layout & Runtime Preview Specification
// Isomorphic browser + Node ESM: ZERO imports, ZERO DOM, ZERO window/fetch/timers.

export const DEFAULT_BOTTOM_PANEL_HEIGHT = 270;
export const MIN_BOTTOM_PANEL_HEIGHT = 150;
export const MIN_PREVIEW_HEIGHT = 180;

export const VALID_EXPORT_MODES = Object.freeze(['standard', 'offline-bundle']);
export const VALID_PREVIEW_THEMES = Object.freeze(['light', 'dark']);
export const VALID_DESIGN_VIEW_MODES = Object.freeze(['2d', '3d', 'both']);

const BOTTOM_TABS_TAGS_ONLY = Object.freeze([
  Object.freeze({ id: 'tags', label: 'Tag Selection' }),
]);

const BOTTOM_TABS_ASK_AI = Object.freeze([
  Object.freeze({ id: 'database', label: 'Database Engine' }),
  Object.freeze({ id: 'tags', label: 'Tag Selection' }),
]);

const BOTTOM_TABS_CONFIG_ONLY = Object.freeze([
  Object.freeze({ id: 'config', label: 'Configuration' }),
]);

const BOTTOM_TABS_BY_FEATURE = Object.freeze({
  historian: Object.freeze([
    Object.freeze({ id: 'tags', label: 'Tag Selection' }),
    Object.freeze({ id: 'policy', label: 'Historian Policy' }),
  ]),
  alarms: Object.freeze([
    Object.freeze({ id: 'tags', label: 'Tag Selection' }),
    Object.freeze({ id: 'policy', label: 'Alarm Rules' }),
  ]),
  'real-time-overview': BOTTOM_TABS_TAGS_ONLY,
  'tag-list': BOTTOM_TABS_TAGS_ONLY,
  trends: BOTTOM_TABS_TAGS_ONLY,
  reports: BOTTOM_TABS_TAGS_ONLY,
  scheduler: BOTTOM_TABS_TAGS_ONLY,
  recipes: BOTTOM_TABS_TAGS_ONLY,
  'ask-ai': BOTTOM_TABS_ASK_AI,
  'design-studio': BOTTOM_TABS_CONFIG_ONLY,
  redundancy: BOTTOM_TABS_CONFIG_ONLY,
  'event-log': BOTTOM_TABS_CONFIG_ONLY,
});

export const FEATURE_PREVIEW_CATALOG = Object.freeze({
  'real-time-overview': Object.freeze({
    featureId: 'real-time-overview',
    runtimeModuleId: 'real-time-overview',
    title: 'Real-Time Overview',
    subtitle: 'Live plant telemetry dashboard, KPIs, and device connection status.',
    icon: 'feature-overview',
    group: 'Visualization',
    hasTags: true,
    previewThemeDefault: 'light',
  }),
  'tag-list': Object.freeze({
    featureId: 'tag-list',
    runtimeModuleId: 'tag-list',
    title: 'Tag List',
    subtitle: 'Tabular live tag monitor with engineering units, quality flags, and write controls.',
    icon: 'feature-tag-list',
    group: 'Engineering',
    hasTags: true,
    previewThemeDefault: 'light',
  }),
  alarms: Object.freeze({
    featureId: 'alarms',
    runtimeModuleId: 'alarms',
    title: 'Alarms',
    subtitle: 'ISA-18.2 active alarm summary, acknowledgement, shelving, and rule status.',
    icon: 'feature-alarms',
    group: 'Alarming (ISA-18.2)',
    hasTags: true,
    previewThemeDefault: 'light',
  }),
  historian: Object.freeze({
    featureId: 'historian',
    runtimeModuleId: 'historian',
    title: 'Historian',
    subtitle: 'SQLite time-series archival status, sampling telemetry, and recorded history.',
    icon: 'feature-historian',
    group: 'Time-Series Storage',
    hasTags: true,
    previewThemeDefault: 'light',
  }),
  trends: Object.freeze({
    featureId: 'trends',
    runtimeModuleId: 'trends',
    title: 'Trends',
    subtitle: 'Interactive single and multi-pen live and historical curve viewer.',
    icon: 'feature-trends',
    group: 'Analytics',
    hasTags: true,
    previewThemeDefault: 'light',
  }),
  reports: Object.freeze({
    featureId: 'reports',
    runtimeModuleId: 'reports',
    title: 'Reports',
    subtitle: 'Scheduled shift/daily and on-demand CSV/HTML engineering telemetry reports.',
    icon: 'feature-reports',
    group: 'Reporting',
    hasTags: true,
    previewThemeDefault: 'light',
  }),
  'event-log': Object.freeze({
    featureId: 'event-log',
    runtimeModuleId: 'event-log',
    title: 'Event Log',
    subtitle: 'Immutable operator and system audit trail of writes, acknowledgements, and events.',
    icon: 'feature-event-log',
    group: 'Audit & Compliance',
    hasTags: false,
    previewThemeDefault: 'light',
  }),
  scheduler: Object.freeze({
    featureId: 'scheduler',
    runtimeModuleId: 'scheduler',
    title: 'Scheduler',
    subtitle: 'Automated time-based setpoint and control schedules bound to writable tags.',
    icon: 'feature-scheduler',
    group: 'Automation',
    hasTags: true,
    previewThemeDefault: 'light',
  }),
  recipes: Object.freeze({
    featureId: 'recipes',
    runtimeModuleId: 'recipes',
    title: 'Recipes',
    subtitle: 'Parameterized batch recipe sets and setpoint download controls.',
    icon: 'feature-recipes',
    group: 'Batch Control',
    hasTags: true,
    previewThemeDefault: 'light',
  }),
  'ask-ai': Object.freeze({
    featureId: 'ask-ai',
    runtimeModuleId: 'ask-ai',
    title: 'Ask AI',
    subtitle: 'Read-only plant diagnostics and telemetry Q&A assistant scoped to authorized tags.',
    icon: 'feature-ask-ai',
    group: 'AI Assistant',
    hasTags: true,
    previewThemeDefault: 'light',
  }),
  redundancy: Object.freeze({
    featureId: 'redundancy',
    runtimeModuleId: 'redundancy',
    title: 'Redundancy (HA)',
    subtitle: 'High Availability cluster health, standby failover status, and Store-and-Forward telemetry.',
    icon: 'redundancy',
    group: 'High Availability',
    hasTags: false,
    previewThemeDefault: 'light',
  }),
  'design-studio': Object.freeze({
    featureId: 'design-studio',
    runtimeModuleId: 'design-studio',
    title: 'Design (2D / 3D Studio)',
    subtitle: 'Locked operator runtime view of the 2D P&ID / HMI canvas and 3D Digital Twin.',
    icon: 'feature-design',
    group: 'HMI & Digital Twin',
    hasTags: false,
    previewThemeDefault: 'light',
  }),
});

export function normalizeExportMode(raw) {
  const val = String(raw || '').trim().toLowerCase();
  return val === 'offline-bundle' ? 'offline-bundle' : 'standard';
}

export function normalizePreviewTheme(raw) {
  const val = String(raw || '').trim().toLowerCase();
  return val === 'dark' ? 'dark' : 'light';
}

export function normalizeDesignViewMode(raw) {
  const val = String(raw || '').trim().toLowerCase();
  if (val === '2d' || val === '3d' || val === 'both') return val;
  if (val === 'split') return 'both';
  return 'both';
}

function formatDesignModeLabel(viewMode) {
  if (viewMode === '2d') return '2D Only';
  if (viewMode === '3d') return '3D Only';
  return '2D + 3D';
}

/**
 * Clamp a requested bottom drawer height so both preview and drawer keep minimum usable space.
 */
export function clampBottomPanelHeight(requestedHeight, containerHeight) {
  const req = Number(requestedHeight);
  const base = Number.isFinite(req) && req > 0 ? Math.round(req) : DEFAULT_BOTTOM_PANEL_HEIGHT;
  const total = Number(containerHeight);
  if (!Number.isFinite(total) || total <= 0) {
    return Math.max(MIN_BOTTOM_PANEL_HEIGHT, base);
  }
  const maxAllowed = Math.max(MIN_BOTTOM_PANEL_HEIGHT, Math.floor(total - MIN_PREVIEW_HEIGHT));
  return Math.max(MIN_BOTTOM_PANEL_HEIGHT, Math.min(maxAllowed, base));
}

/**
 * Return ordered bottom configuration panel tabs for an individual feature.
 */
export function getBottomPanelTabs(featureId) {
  const id = String(featureId || '').trim();
  const tabs = BOTTOM_TABS_BY_FEATURE[id] || BOTTOM_TABS_CONFIG_ONLY;
  return tabs.map((t) => ({ id: t.id, label: t.label }));
}

/**
 * Resolve a valid active bottom tab id for the given feature.
 */
export function resolveActiveBottomTab(featureId, requestedTab) {
  const tabs = getBottomPanelTabs(featureId);
  const req = String(requestedTab || '').trim();
  if (req && tabs.some((t) => t.id === req)) {
    return req;
  }
  return tabs[0]?.id || 'config';
}

/**
 * Resolve immutable preview metadata and status framing for any individual SCADA feature.
 */
export function resolvePreviewSpec(
  featureId,
  {
    isEnabled = false,
    selectedTagCount = 0,
    eligibleTagCount = 0,
    designViewMode = 'both',
  } = {}
) {
  const id = String(featureId || '').trim();
  const entry = Object.prototype.hasOwnProperty.call(FEATURE_PREVIEW_CATALOG, id)
    ? FEATURE_PREVIEW_CATALOG[id]
    : null;

  const enabled = Boolean(isEnabled);
  const normalizedDesignMode = normalizeDesignViewMode(designViewMode);
  const selCount = Number.isFinite(Number(selectedTagCount)) ? Math.max(0, Math.floor(Number(selectedTagCount))) : 0;
  const eligCount = Number.isFinite(Number(eligibleTagCount)) ? Math.max(0, Math.floor(Number(eligibleTagCount))) : 0;

  if (!entry) {
    return {
      featureId: id,
      runtimeModuleId: '',
      title: id || 'Unknown Feature',
      subtitle: 'Live client runtime preview is not available for this view.',
      icon: 'info',
      group: 'General',
      hasTags: false,
      isEnabled: enabled,
      supportsLivePreview: false,
      previewThemeDefault: 'light',
      statusTone: 'muted',
      statusLabel: 'PREVIEW UNAVAILABLE',
      hint: 'Select an individual SCADA feature from the Project Tree to inspect its client runtime preview.',
      designViewMode: normalizedDesignMode,
    };
  }

  let hint = entry.subtitle;
  if (!enabled) {
    hint = 'Feature is currently disabled for runtime export — check Enable Feature above to include it in builds. Preview shows how it appears once enabled.';
  } else if (entry.featureId === 'design-studio') {
    hint = `Client HMI preview (${formatDesignModeLabel(normalizedDesignMode)} mode) rendered in locked live operator shell.`;
  } else if (entry.hasTags) {
    if (eligCount === 0) {
      hint = 'No eligible project tags registered yet. Add device tags in Communication to populate live runtime data.';
    } else if (selCount === 0) {
      hint = `0 of ${eligCount} eligible tags currently selected for ${entry.title}. Select tags below and Save to scope runtime output.`;
    } else {
      hint = `${selCount} of ${eligCount} eligible tag${eligCount === 1 ? '' : 's'} assigned to ${entry.title}.`;
    }
  }

  return {
    featureId: entry.featureId,
    runtimeModuleId: entry.runtimeModuleId,
    title: entry.title,
    subtitle: entry.subtitle,
    icon: entry.icon,
    group: entry.group,
    hasTags: entry.hasTags,
    isEnabled: enabled,
    supportsLivePreview: true,
    previewThemeDefault: entry.previewThemeDefault || 'light',
    statusTone: enabled ? 'ok' : 'muted',
    statusLabel: enabled ? 'LIVE PREVIEW' : 'PREVIEW (FEATURE OFF)',
    hint,
    designViewMode: normalizedDesignMode,
  };
}
