// Pure Domain Layer — Design Studio Workspace Layout State & Viewport Geometry
// Zero DOM, zero browser/Node globals, zero external dependencies, zero business logic.

export const LEFT_SIDEBAR_TABS = Object.freeze(['tree', 'design-tool']);
export const RIGHT_DRAWER_TABS = Object.freeze(['none', 'lib', 'insp']);

export const STUDIO_SIDEBAR_SECTIONS = Object.freeze([
  Object.freeze({ id: 'zones', title: 'Zone & Overview', defaultOpen: true }),
  Object.freeze({ id: 'view', title: 'View & Mode', defaultOpen: true }),
  Object.freeze({ id: 'viewport', title: 'Client Viewport', defaultOpen: true }),
  Object.freeze({ id: 'scope', title: 'Scope & Floors', defaultOpen: true }),
  Object.freeze({ id: 'build', title: 'Build & Templates', defaultOpen: true }),
  Object.freeze({ id: 'quality', title: 'Quality & Revisions', defaultOpen: true }),
]);

export const ISA101_SAFE_HEADER_DEFAULTS = Object.freeze({
  minHeightPx: 44,
  maxHeightPx: 72,
  ratioOfTargetHeight: 0.056,
  touchMinHeightPx: 54,
});

export function createInitialLayoutState(overrides = {}) {
  const safe = overrides && typeof overrides === 'object' ? overrides : {};
  const collapsedSections = {};
  for (const sec of STUDIO_SIDEBAR_SECTIONS) {
    collapsedSections[sec.id] = !sec.defaultOpen;
  }
  if (safe.collapsedSections && typeof safe.collapsedSections === 'object') {
    for (const [k, v] of Object.entries(safe.collapsedSections)) {
      if (Object.prototype.hasOwnProperty.call(collapsedSections, k)) {
        collapsedSections[k] = Boolean(v);
      }
    }
  }

  return Object.freeze({
    focusMode: safe.focusMode !== false,
    leftTab: LEFT_SIDEBAR_TABS.includes(safe.leftTab) ? safe.leftTab : 'design-tool',
    leftCollapsed: Boolean(safe.leftCollapsed),
    rightDrawer: RIGHT_DRAWER_TABS.includes(safe.rightDrawer) ? safe.rightDrawer : 'none',
    legendVisible: safe.legendVisible !== false,
    clientPreview: Boolean(safe.clientPreview),
    prePreviewSnapshot: null,
    fullscreen: Boolean(safe.fullscreen),
    collapsedSections: Object.freeze(collapsedSections),
  });
}

export function reduceLayoutState(prevState, action) {
  const state = prevState && typeof prevState === 'object' ? prevState : createInitialLayoutState();
  if (!action || typeof action !== 'object' || typeof action.type !== 'string') {
    return state;
  }

  switch (action.type) {
    case 'SET_FOCUS_MODE': {
      const nextFocus = Boolean(action.value);
      if (nextFocus === state.focusMode) return state;
      return Object.freeze({ ...state, focusMode: nextFocus });
    }

    case 'SET_LEFT_TAB': {
      const tab = LEFT_SIDEBAR_TABS.includes(action.tab) ? action.tab : state.leftTab;
      // Clicking the already-active tab when open toggles collapse cleanly (WinCC/VSCode rail ergonomics)
      if (action.toggleIfActive && tab === state.leftTab && !state.leftCollapsed) {
        return Object.freeze({ ...state, leftCollapsed: true });
      }
      if (tab === state.leftTab && !state.leftCollapsed) return state;
      return Object.freeze({ ...state, leftTab: tab, leftCollapsed: false });
    }

    case 'SET_LEFT_COLLAPSED': {
      const collapsed = Boolean(action.collapsed);
      if (collapsed === state.leftCollapsed) return state;
      return Object.freeze({ ...state, leftCollapsed: collapsed });
    }

    case 'SET_RIGHT_DRAWER': {
      const requested = RIGHT_DRAWER_TABS.includes(action.tab) ? action.tab : 'none';
      const nextDrawer = action.toggle && requested === state.rightDrawer ? 'none' : requested;
      if (nextDrawer === state.rightDrawer) return state;
      return Object.freeze({ ...state, rightDrawer: nextDrawer });
    }

    case 'TOGGLE_LEGEND': {
      const nextVisible = typeof action.visible === 'boolean'
        ? action.visible
        : !state.legendVisible;
      if (nextVisible === state.legendVisible) return state;
      return Object.freeze({ ...state, legendVisible: nextVisible });
    }

    case 'TOGGLE_SECTION': {
      const secId = String(action.sectionId || '').trim();
      if (!secId || !Object.prototype.hasOwnProperty.call(state.collapsedSections, secId)) {
        return state;
      }
      const nextCollapsed = {
        ...state.collapsedSections,
        [secId]: typeof action.collapsed === 'boolean'
          ? action.collapsed
          : !state.collapsedSections[secId],
      };
      return Object.freeze({ ...state, collapsedSections: Object.freeze(nextCollapsed) });
    }

    case 'SET_CLIENT_PREVIEW': {
      const enabled = Boolean(action.enabled);
      if (enabled === state.clientPreview) return state;
      if (enabled) {
        const snapshot = Object.freeze({
          leftTab: state.leftTab,
          leftCollapsed: state.leftCollapsed,
          rightDrawer: state.rightDrawer,
        });
        return Object.freeze({
          ...state,
          clientPreview: true,
          prePreviewSnapshot: snapshot,
          leftCollapsed: true,
          rightDrawer: 'none',
        });
      }
      const snap = state.prePreviewSnapshot;
      return Object.freeze({
        ...state,
        clientPreview: false,
        prePreviewSnapshot: null,
        leftTab: snap && LEFT_SIDEBAR_TABS.includes(snap.leftTab) ? snap.leftTab : state.leftTab,
        leftCollapsed: snap ? Boolean(snap.leftCollapsed) : false,
        rightDrawer: snap && RIGHT_DRAWER_TABS.includes(snap.rightDrawer) ? snap.rightDrawer : 'none',
      });
    }

    case 'SET_FULLSCREEN': {
      const fs = Boolean(action.enabled);
      if (fs === state.fullscreen) return state;
      return Object.freeze({ ...state, fullscreen: fs });
    }

    default:
      return state;
  }
}

/**
 * Compute ISA-101 Client Runtime Header + Alarm Summary Safe Zone band height
 * scaled proportionally to the rendered safe-frame rectangle height.
 */
export function computeClientSafeHeaderBand({
  targetHeight = 1080,
  scaledHeight = 720,
  inputProfile = 'desktop',
} = {}) {
  const th = Math.max(360, Number(targetHeight) || 1080);
  const sh = Math.max(120, Number(scaledHeight) || 720);
  const minH = inputProfile === 'touch'
    ? ISA101_SAFE_HEADER_DEFAULTS.touchMinHeightPx
    : ISA101_SAFE_HEADER_DEFAULTS.minHeightPx;
  const logicalHeaderPx = Math.max(
    minH,
    Math.min(ISA101_SAFE_HEADER_DEFAULTS.maxHeightPx, Math.round(th * ISA101_SAFE_HEADER_DEFAULTS.ratioOfTargetHeight))
  );
  const scale = sh / th;
  const renderedBandPx = Math.max(20, Math.round(logicalHeaderPx * scale));
  return Object.freeze({
    logicalHeaderPx,
    renderedBandPx,
    ratioPct: Math.round((logicalHeaderPx / th) * 1000) / 10,
  });
}

/**
 * Pure threshold guard deciding whether a container resize should trigger
 * automatic proportional viewport refit (ignores 1-3px subpixel jitter and
 * zero-size hidden containers).
 */
export function shouldAutoFitOnResize(prevRect, nextRect, { minDeltaPx = 6 } = {}) {
  const nw = Number(nextRect?.width) || 0;
  const nh = Number(nextRect?.height) || 0;
  if (nw < 80 || nh < 80) return false;
  if (!prevRect) return true;
  const pw = Number(prevRect.width) || 0;
  const ph = Number(prevRect.height) || 0;
  if (pw < 80 || ph < 80) return true;
  const threshold = Math.max(1, Number(minDeltaPx) || 6);
  return Math.abs(nw - pw) >= threshold || Math.abs(nh - ph) >= threshold;
}
