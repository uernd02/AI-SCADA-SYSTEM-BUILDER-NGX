// Clean-Layer Composition Root — Design Studio Focus Workspace Controller
// Wires pure domain state + presentation components + thin adapters without adding SCADA business logic.
// Zero external dependencies; degrades gracefully when host WinCC shell is absent.

import {
  createInitialLayoutState,
  reduceLayoutState,
} from './domain/studioLayoutState.js';
import { createDesignToolSidebar } from './presentation/designToolSidebar.js';
import { createFloatingCanvasPill } from './presentation/floatingCanvasPill.js';
import { createRightUtilityDrawer } from './presentation/rightUtilityDrawer.js';
import { createClientPreviewOverlay } from './presentation/clientPreviewOverlay.js';
import { createLegendOverlay } from './presentation/legendOverlay.js';
import { createWinccShellAdapter } from './adapters/winccShellAdapter.js';
import { createCanvasAutoFitAdapter } from './adapters/canvasAutoFitAdapter.js';

const WORKSPACE_STYLE_ID = 'ds-workspace-styles-link';

function ensureWorkspaceStylesLoaded() {
  if (typeof document === 'undefined') return;
  if (document.getElementById(WORKSPACE_STYLE_ID)) return;
  const link = document.createElement('link');
  link.id = WORKSPACE_STYLE_ID;
  link.rel = 'stylesheet';
  link.href = '/modules/design-studio/workspace/presentation/studioWorkspace.css';
  document.head.appendChild(link);
}

/**
 * Derive a purely presentational alarm summary snapshot from existing store rollups/evaluatedNodes.
 */
function buildAlarmSummarySnapshot(store) {
  let critical = 0;
  let warning = 0;
  const evalMap = store?.state?.evaluatedNodes;
  if (evalMap instanceof Map) {
    for (const ev of evalMap.values()) {
      if (!ev || !Array.isArray(ev.activeAlarms)) continue;
      for (const al of ev.activeAlarms) {
        const sev = String(al?.severity || '').toLowerCase();
        if (sev === 'critical' || sev === 'high') critical += 1;
        else if (sev === 'medium' || sev === 'low' || sev === 'warning') warning += 1;
      }
    }
  }
  return { critical, warning };
}

function buildZonesNavSnapshot(store) {
  const zones = typeof store?.getZones === 'function' ? store.getZones() : [];
  const activeZoneId = String(store?.state?.activeZoneId || 'main');
  const evalMap = store?.state?.evaluatedNodes;

  return zones.map((z) => {
    let hasAlarm = false;
    if (evalMap instanceof Map && typeof store?.getZoneNodes === 'function') {
      const nodes = store.getZoneNodes(z.zoneId);
      for (const n of nodes) {
        const ev = evalMap.get(n.nodeId);
        if (ev && Array.isArray(ev.activeAlarms) && ev.activeAlarms.length > 0) {
          hasAlarm = true;
          break;
        }
      }
    }
    return {
      id: z.zoneId,
      name: z.name || z.zoneKey || z.zoneId,
      active: activeZoneId === z.zoneId,
      hasAlarm,
    };
  });
}

/**
 * Mount the modular Design Studio Focus Workspace around existing Design Studio panes.
 * Only mounted for Engineering/Authoring mode (!isOperatorOnly).
 */
export function mountStudioWorkspace({
  rootEl,
  workspaceEl,
  stageEl,
  stagePanesEl,
  pane2dBodyEl,
  libDockEl,
  inspDockEl,
  store,
  canvas2d,
  getViewport3d,
  formatDisplayRatioLabel,
  isViewModeAllowed,
  isZoneCardsViewActive,
  commands = {},
} = {}) {
  if (!rootEl || !workspaceEl || !stageEl || !store) {
    return {
      sync() {},
      syncClientPreviewLive() {},
      isClientPreview() {
        return false;
      },
      openRightDrawer() {},
      triggerAutoFit() {},
      dispose() {},
    };
  }

  ensureWorkspaceStylesLoaded();

  let disposed = false;
  let layoutState = createInitialLayoutState({
    focusMode: true,
    leftTab: 'design-tool',
    leftCollapsed: false,
    rightDrawer: 'none',
    clientPreview: false,
  });
  let prePreviewStudioMode = null;

  // 1. Thin Host Shell Adapter (optional — zero hard dependency if absent)
  const shellAdapter = createWinccShellAdapter({
    onToggleClientPreview(enabled) {
      if (disposed) return;
      setClientPreview(Boolean(enabled));
    },
    onSave() {
      if (disposed) return;
      commands.onSaveRevision?.();
    },
    onSidebarTabChange(tab) {
      if (disposed) return;
      layoutState = reduceLayoutState(layoutState, { type: 'SET_LEFT_TAB', tab });
      // Width does not change when switching Project Tree <-> Design Tool, so avoid disruptive refit.
    },
    onSidebarCollapseChange(collapsed) {
      if (disposed) return;
      layoutState = reduceLayoutState(layoutState, { type: 'SET_LEFT_COLLAPSED', collapsed });
      // ResizeObserver handles refit automatically once CSS layout settles (no redundant triggerFit).
    },
  });

  const hasHostShell = shellAdapter.isAvailable();
  const designToolHostEl = hasHostShell
    ? shellAdapter.enterFocus({
        initialTab: layoutState.leftTab,
        initialCollapsed: layoutState.leftCollapsed,
        initialClientPreview: layoutState.clientPreview,
        canSave: Boolean(store.state.scene?.id),
      })
    : null;

  // Enable sleek Focus Layout only when host shell provides the left Design Tool slot
  const focusActive = Boolean(hasHostShell && designToolHostEl);
  if (focusActive) {
    rootEl.classList.add('ds-focus-layout');
    // Start with right utility drawer collapsed so canvas gets maximum client-view fidelity
    store.state.showLibDock = false;
    store.state.showInspDock = false;
  }

  // 2. Vertical Left "Design Tool" Accordion Panel
  const designToolSidebar = focusActive
    ? createDesignToolSidebar(designToolHostEl, {
        onToggleSection(sectionId) {
          layoutState = reduceLayoutState(layoutState, { type: 'TOGGLE_SECTION', sectionId });
          designToolSidebar.setCollapsedSections(layoutState.collapsedSections);
        },
        onMainViewMode: (mode) => commands.onMainViewMode?.(mode),
        onOpenZonesSetup: () => commands.onOpenZonesSetup?.(),
        onBackToMain: () => commands.onBackToMain?.(),
        onRenameZone: () => commands.onRenameZone?.(),
        onTogglePublishZone: () => commands.onTogglePublishZone?.(),
        onViewMode: (mode) => commands.onViewMode?.(mode),
        onFeatureMode: (mode) => commands.onFeatureMode?.(mode),
        onToggleSync: () => commands.onToggleSync?.(),
        onStudioMode: (mode) => commands.onStudioMode?.(mode),
        onOpenLivePopup: () => commands.onOpenLivePopup?.(),
        onOpenDisplayRatio: () => commands.onOpenDisplayRatio?.(),
        onToggleSafeFrame: (checked) => commands.onToggleSafeFrame?.(checked),
        onIsaProfile: (profile) => commands.onIsaProfile?.(profile),
        onFloorFilter: (layerId) => commands.onFloorFilter?.(layerId),
        onOpenTemplates: () => commands.onOpenTemplates?.(),
        onOpenSaveTemplate: () => commands.onOpenSaveTemplate?.(),
        onOpenAutoBuild: () => commands.onOpenAutoBuild?.(),
        onValidate: () => commands.onValidate?.(),
        onSaveRevision: () => commands.onSaveRevision?.(),
      })
    : null;

  // 3. Bottom-Center Floating Canvas Quick Tools Pill (mounted inside 2D viewport body so it stays
  //    centered in Split view and never overlaps the 3D pane or the right utility drawer!)
  const floatingPill = focusActive
    ? createFloatingCanvasPill(pane2dBodyEl || stageEl, {
        onUndo: () => commands.onUndo?.(),
        onRedo: () => commands.onRedo?.(),
        onTogglePan: () => {
          canvas2d?.togglePan?.();
          syncAll();
        },
        onToggleGrid: () => {
          store.toggleGrid?.();
          syncAll();
        },
        onToggleSnap: () => {
          store.toggleSnap?.();
          syncAll();
        },
        onZoomOut: () => canvas2d?.zoomOut?.(),
        onZoomIn: () => canvas2d?.zoomIn?.(),
        onFit: () => canvas2d?.fitToPlant?.({ resetZoneOrigin: true }),
      })
    : null;

  // 4. Right Collapsible Edge Rail + Single Slide-In Utility Drawer (Lib / Insp / Legend toggle)
  const rightDrawer = focusActive
    ? createRightUtilityDrawer(workspaceEl, {
        libDockEl,
        inspDockEl,
        onSelectTab(tab) {
          layoutState = reduceLayoutState(layoutState, {
            type: 'SET_RIGHT_DRAWER',
            tab,
            toggle: true,
          });
          applyRightDrawerState();
        },
        onToggleLegend() {
          layoutState = reduceLayoutState(layoutState, { type: 'TOGGLE_LEGEND' });
          applyRightDrawerState();
          syncLegendOverlay();
        },
        onClose() {
          layoutState = reduceLayoutState(layoutState, {
            type: 'SET_RIGHT_DRAWER',
            tab: 'none',
          });
          applyRightDrawerState();
        },
      })
    : null;

  // 4b. Floating Non-Intrusive Status & Line Legend Overlay (ON by default, works in 2D, 3D, Split & all Zones)
  const legendOverlay = focusActive
    ? createLegendOverlay(stageEl, {
        onClose() {
          layoutState = reduceLayoutState(layoutState, {
            type: 'TOGGLE_LEGEND',
            visible: false,
          });
          applyRightDrawerState();
          syncLegendOverlay();
        },
      })
    : null;

  // 5. ISA-101 Client Runtime Preview Header Overlay
  const clientPreviewBar = focusActive
    ? createClientPreviewOverlay(stageEl, {
        onSelectZone(zoneId) {
          commands.onSelectZone?.(zoneId);
        },
        onExitPreview() {
          setClientPreview(false);
        },
      })
    : null;

  // 6. Dynamic Viewport Auto-Fit Adapter (ResizeObserver)
  const autoFitAdapter = createCanvasAutoFitAdapter({
    observeEl: stagePanesEl || stageEl,
    settleMs: 110,
    shouldSkip() {
      if (disposed) return true;
      if (typeof isZoneCardsViewActive === 'function' && isZoneCardsViewActive()) return true;
      if (store.state.viewMode === '3d') return true;
      if (canvas2d?.isInteracting?.()) return true;
      // Preserve intentional manual zoom/pan in Edit Mode; Client Preview always fits cleanly.
      if (!layoutState.clientPreview && canvas2d?.isManualCamera?.()) return true;
      return false;
    },
    onResize3d() {
      getViewport3d?.()?.resize?.();
    },
    onAutoFit() {
      if (disposed) return;
      canvas2d?.fitToPlant?.();
      getViewport3d?.()?.resize?.();
    },
  });

  const unsubShellLayout = shellAdapter.onSidebarLayoutChange((payload) => {
    if (disposed) return;
    getViewport3d?.()?.resize?.();
    // Only trigger explicit refit on fullscreen transitions; sidebar collapse/preview are
    // handled cleanly via ResizeObserver (and Client Preview explicitly refits below).
    if (payload?.reason === 'fullscreen') {
      autoFitAdapter.triggerFit(90);
    }
  });

  const unsubCanvasView = canvas2d?.onViewChange
    ? canvas2d.onViewChange(() => {
        if (!disposed) syncFloatingPill();
      })
    : () => {};

  function syncLegendOverlay() {
    if (!legendOverlay || disposed) return;
    const isCards = typeof isZoneCardsViewActive === 'function' && isZoneCardsViewActive();
    const isLight = typeof document !== 'undefined'
      ? document.documentElement.getAttribute('data-theme') !== 'dark'
      : false;
    legendOverlay.sync({
      visible: layoutState.legendVisible && !isCards,
      isaProfile: store.state.scene?.isaProfile || 'isa101_high_perf',
      isLight,
    });
  }

  function applyRightDrawerState() {
    if (!rightDrawer) return;
    const activeTab = layoutState.clientPreview ? 'none' : layoutState.rightDrawer;
    store.state.showLibDock = activeTab === 'lib';
    store.state.showInspDock = activeTab === 'insp';
    rootEl.classList.toggle('ds-right-drawer-open', activeTab !== 'none');
    rightDrawer.sync({
      activeTab,
      legendVisible: layoutState.legendVisible,
      isLive: store.state.studioMode === 'live',
      disabled: layoutState.clientPreview,
    });
  }

  function setClientPreview(enabled) {
    if (!focusActive || disposed) return;
    const next = Boolean(enabled);
    if (next === layoutState.clientPreview) return;

    layoutState = reduceLayoutState(layoutState, {
      type: 'SET_CLIENT_PREVIEW',
      enabled: next,
    });

    if (next) {
      prePreviewStudioMode = store.state.studioMode || 'edit';
      if (store.state.studioMode !== 'live') {
        store.setStudioMode('live');
      }
      store.setSelection?.({ nodeId: null, edgeId: null });
    } else {
      const restoreMode = prePreviewStudioMode === 'live' ? 'live' : 'edit';
      prePreviewStudioMode = null;
      if (store.state.studioMode !== restoreMode) {
        store.setStudioMode(restoreMode);
      }
      shellAdapter.setSidebarTab(layoutState.leftTab, { expand: !layoutState.leftCollapsed });
      shellAdapter.setSidebarCollapsed(layoutState.leftCollapsed);
    }

    rootEl.classList.toggle('ds-client-preview', next);
    applyRightDrawerState();
    syncAll();
    commands.onClientPreviewChanged?.(next);
    autoFitAdapter.triggerFit(80);
  }

  function syncFloatingPill() {
    if (!floatingPill) return;
    const viewSnap = canvas2d?.getViewState?.() || { zoomPct: 100, panMode: false };
    const isCards = typeof isZoneCardsViewActive === 'function' && isZoneCardsViewActive();
    const is3dOnly = store.state.viewMode === '3d';
    floatingPill.sync({
      visible: !layoutState.clientPreview && !isCards && !is3dOnly,
      canUndo: Boolean(store.canUndo?.()),
      canRedo: Boolean(store.canRedo?.()),
      isLive: store.state.studioMode === 'live',
      panActive: Boolean(viewSnap.panMode),
      gridActive: Boolean(store.state.showGrid),
      snapActive: Boolean(store.state.snapToGrid),
      zoomPct: viewSnap.zoomPct,
    });
  }

  function syncClientPreviewBar() {
    if (!clientPreviewBar || disposed || !focusActive) return;
    const dpLabel = typeof formatDisplayRatioLabel === 'function'
      ? formatDisplayRatioLabel(store.state.displayProfile)
      : '16:9 · 1920×1080';
    clientPreviewBar.sync({
      visible: layoutState.clientPreview,
      zones: buildZonesNavSnapshot(store),
      activeZoneId: store.state.activeZoneId || 'main',
      alarmSummary: buildAlarmSummarySnapshot(store),
      displayProfileLabel: dpLabel,
      sseStatus: store.state.sseStatus || 'idle',
    });
  }

  function syncAll() {
    if (disposed || !focusActive) return;

    const zones = typeof store.getZones === 'function' ? store.getZones() : [];
    const activeZone = typeof store.getActiveZone === 'function' ? store.getActiveZone() : null;
    const isMainView = !activeZone;
    const isCardsView = typeof isZoneCardsViewActive === 'function' && isZoneCardsViewActive();
    const isLive = store.state.studioMode === 'live';
    const dpLabel = typeof formatDisplayRatioLabel === 'function'
      ? formatDisplayRatioLabel(store.state.displayProfile)
      : '16:9 · 1920×1080';

    const breadcrumb = activeZone
      ? activeZone.name || activeZone.zoneKey || 'Zone'
      : 'Main Plant View';

    shellAdapter.updateFocusState({
      breadcrumb,
      clientPreview: layoutState.clientPreview,
      canSave: Boolean(store.state.scene?.id) && !isLive && !layoutState.clientPreview,
      isLive,
    });

    if (designToolSidebar) {
      const rep = store.state.validationReport;
      const validationStatus = rep ? (rep.valid ? 'valid' : 'invalid') : null;
      designToolSidebar.sync({
        collapsedSections: layoutState.collapsedSections,
        isMainView,
        isCardsView,
        zoneCount: zones.length,
        mainViewMode: store.state.mainViewMode || 'cards',
        activeZoneName: activeZone?.name || activeZone?.zoneKey || 'Zone',
        isZonePublished: Boolean(activeZone?.publishedToMain),
        viewMode: store.state.viewMode || 'split',
        allowedViews: {
          '2d': isViewModeAllowed ? isViewModeAllowed('2d') : true,
          '3d': isViewModeAllowed ? isViewModeAllowed('3d') : true,
          split: isViewModeAllowed ? isViewModeAllowed('split') : true,
        },
        featureMode: store.state.designFeature?.viewMode || 'both',
        featureModeDisabled: isLive,
        autoSync: Boolean(store.state.autoSync2d3d),
        studioMode: store.state.studioMode || 'edit',
        sseStatus: store.state.sseStatus || 'idle',
        hasSelectedNode: Boolean(store.state.selectedNodeId),
        displayRatioLabel: dpLabel,
        showSafeFrame: Boolean(store.state.displayProfile?.showSafeFrame),
        isaProfile: store.state.scene?.isaProfile || 'isa101_high_perf',
        layers: store.state.scene?.layers || [],
        activeLayerId: store.state.activeLayerId || 'all',
        validationStatus,
      });
    }

    applyRightDrawerState();
    syncLegendOverlay();
    syncFloatingPill();
    syncClientPreviewBar();
  }

  // Exit Client Preview cleanly on Escape when no modal or host menu is open
  function onKeyDown(ev) {
    if (disposed || !layoutState.clientPreview) return;
    if (ev.key !== 'Escape') return;
    const modalOpen = Boolean(
      document.querySelector(
        '.dp-modal-backdrop, .ds-modal-backdrop, .cl-modal-scrim, .ds-fp-window, .ds-fpc-backdrop, .scrim.open, .ngx-ann-scrim.open, .rto-modal-scrim, .mod-rec-scrim, #tiaFocusMenuWrap.open, dialog[open]'
      )
    );
    if (modalOpen) return;
    ev.preventDefault();
    setClientPreview(false);
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', onKeyDown);
  }

  // Open right Inspector automatically when user clicks a node in Edit Mode?
  // No — keep it non-intrusive per mockup; user opens Insp/Lib on demand via right edge tabs.
  syncAll();

  return {
    sync: syncAll,
    syncClientPreviewLive: syncClientPreviewBar,
    isClientPreview() {
      return layoutState.clientPreview;
    },
    setClientPreview,
    openRightDrawer(tab) {
      if (!focusActive || disposed) return;
      layoutState = reduceLayoutState(layoutState, { type: 'SET_RIGHT_DRAWER', tab });
      applyRightDrawerState();
    },
    hasLegendOverlay() {
      return Boolean(legendOverlay);
    },
    triggerAutoFit(delayMs = 40) {
      autoFitAdapter.triggerFit(delayMs);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (typeof window !== 'undefined') {
        window.removeEventListener('keydown', onKeyDown);
      }
      unsubCanvasView?.();
      unsubShellLayout?.();
      autoFitAdapter.dispose();
      clientPreviewBar?.dispose();
      legendOverlay?.dispose();
      rightDrawer?.dispose();
      floatingPill?.dispose();
      designToolSidebar?.dispose();
      rootEl.classList.remove('ds-focus-layout', 'ds-client-preview', 'ds-right-drawer-open');
      shellAdapter.dispose();
    },
  };
}
