// Application Layer — Isolated Client Runtime Preview Host for Feature Builder
// Dynamically mounts sibling runtime feature UIs via runtime URL import (zero static cross-module imports).
// Race-safe via monotonic mountSeq token and per-mount isolated DOM slot.

import { resolvePreviewSpec } from '../domain/featureWorkspaceLayout.js';

function resolveProjectId(hostCtx) {
  if (!hostCtx || typeof hostCtx !== 'object') return '';
  if (typeof hostCtx.projectId === 'string' && hostCtx.projectId.trim()) {
    return hostCtx.projectId.trim();
  }
  if (typeof hostCtx.runtimeProjectId === 'string' && hostCtx.runtimeProjectId.trim()) {
    return hostCtx.runtimeProjectId.trim();
  }
  if (typeof hostCtx.getProjectId === 'function') {
    try {
      const dyn = String(hostCtx.getProjectId() || '').trim();
      if (dyn) return dyn;
    } catch {
      // Ignore host getter errors
    }
  }
  return '';
}

function safeUnmountModule(mod, slotEl) {
  if (!mod || !slotEl) return;
  if (typeof mod.unmountModule === 'function') {
    try {
      mod.unmountModule(slotEl);
    } catch (err) {
      console.warn('[feature-builder/preview] unmountModule error:', err);
    }
  }
}

function buildIsolatedPreviewContext(spec, hostCtx, featureConfig) {
  const safeHost = hostCtx && typeof hostCtx === 'object' ? hostCtx : {};
  const projectId = resolveProjectId(safeHost);
  const projectName = String(safeHost.projectName || projectId || 'SCADA Runtime Preview').trim();
  const actor = String(safeHost.actor || safeHost.user?.username || safeHost.role || 'engineer').trim();
  const role = String(safeHost.role || safeHost.user?.role || 'engineer').trim();
  const isAdmin = Boolean(
    safeHost.isAdmin === true || role.toLowerCase() === 'admin'
  );

  const designViewMode =
    featureConfig?.designStudio?.viewMode || spec.designViewMode || 'both';

  const forwardToast = (msg, type) => {
    try {
      const fn = safeHost.showToast || safeHost.toast;
      if (typeof fn === 'function') {
        fn(msg, type);
      }
    } catch {
      // Ignore toast callback failures inside preview
    }
  };

  const containedNavigate = (target) => {
    const label = typeof target === 'string' ? target.trim() : '';
    if (label) {
      forwardToast(`Preview navigation to "${label}" is contained inside Feature Builder.`, 'info');
    }
  };

  // CRITICAL design-studio preview guard:
  // Passing runtimeMode: 'operator' sets isOperatorOnly = true in modules/design-studio/ui/index.js,
  // which skips mountStudioWorkspace() so #appShell is NEVER hijacked into Focus Shell and the
  // engineering sidebar is NEVER mutated. Keeping mode: 'builder' for design-studio ensures
  // hydration calls Builder's live /api/design-studio/projects/:id/scene endpoint instead of
  // standalone-only /api/modules/design-studio/scene (which returns 404 on the Builder server).
  const isDesignStudio = spec.runtimeModuleId === 'design-studio';

  return {
    projectId,
    runtimeProjectId: projectId,
    projectName,
    getProjectId: () => projectId,
    actor,
    role,
    isAdmin,
    showToast: forwardToast,
    toast: forwardToast,
    mode: isDesignStudio ? 'builder' : 'standalone',
    runtimeMode: 'operator',
    previewMode: true,
    embeddedPreview: true,
    designFeature: {
      enabled: true,
      viewMode: designViewMode,
    },
    onDesignZonesChanged: () => {},
    setView: containedNavigate,
    navigate: containedNavigate,
    onNavigate: containedNavigate,
  };
}

/**
 * Create an isolated, race-safe runtime preview host controller for Feature Builder.
 */
export function createRuntimePreviewHost() {
  let mountSeq = 0;
  let activeSlotEl = null;
  let activeContainerEl = null;
  let activeModule = null;
  let lastMountParams = null;

  let state = {
    status: 'idle',
    featureId: '',
    runtimeModuleId: '',
    errorMessage: '',
  };

  function emitState(next, onStateChange) {
    state = {
      status: next.status || 'idle',
      featureId: next.featureId || '',
      runtimeModuleId: next.runtimeModuleId || '',
      errorMessage: next.errorMessage || '',
    };
    if (typeof onStateChange === 'function') {
      try {
        onStateChange({ ...state });
      } catch (err) {
        console.warn('[feature-builder/preview] onStateChange callback error:', err);
      }
    }
  }

  function cleanupActiveMount(clearContainer = true) {
    const prevMod = activeModule;
    const prevSlot = activeSlotEl;
    const prevContainer = activeContainerEl;

    activeModule = null;
    activeSlotEl = null;

    if (prevMod && prevSlot) {
      safeUnmountModule(prevMod, prevSlot);
    }
    if (prevSlot && prevSlot.parentNode) {
      try {
        prevSlot.parentNode.removeChild(prevSlot);
      } catch {
        // Ignore detached DOM errors
      }
    }
    if (clearContainer && prevContainer) {
      try {
        prevContainer.innerHTML = '';
      } catch {
        // Ignore detached container errors
      }
    }
    if (clearContainer) {
      activeContainerEl = null;
    }
  }

  async function mount({
    containerEl,
    featureId,
    hostCtx = {},
    featureConfig = null,
    onStateChange = null,
  } = {}) {
    const seq = ++mountSeq;
    lastMountParams = { containerEl, featureId, hostCtx, featureConfig, onStateChange };

    const isEnabled = Boolean(featureConfig?.modules?.[featureId] === true);
    const spec = resolvePreviewSpec(featureId, {
      isEnabled,
      designViewMode: featureConfig?.designStudio?.viewMode || 'both',
    });

    // Always cleanly tear down the previous mounted runtime module first
    cleanupActiveMount(true);
    if (containerEl) {
      try {
        containerEl.innerHTML = '';
      } catch {
        // Ignore container reset errors
      }
    }
    activeContainerEl = containerEl || null;

    if (!containerEl) {
      emitState(
        {
          status: 'error',
          featureId: spec.featureId,
          runtimeModuleId: spec.runtimeModuleId,
          errorMessage: 'Preview viewport container is not available.',
        },
        onStateChange
      );
      return;
    }

    if (!spec.supportsLivePreview || !spec.runtimeModuleId) {
      emitState(
        {
          status: 'error',
          featureId: spec.featureId,
          runtimeModuleId: '',
          errorMessage: `Live preview is not available for "${spec.featureId || 'unknown'}".`,
        },
        onStateChange
      );
      return;
    }

    emitState(
      {
        status: 'loading',
        featureId: spec.featureId,
        runtimeModuleId: spec.runtimeModuleId,
        errorMessage: '',
      },
      onStateChange
    );

    const moduleUrl = `/modules/${encodeURIComponent(spec.runtimeModuleId)}/ui.js`;
    let mod = null;
    let slotEl = null;

    try {
      mod = await import(moduleUrl);
      if (seq !== mountSeq) return;

      if (!mod || typeof mod.renderModule !== 'function') {
        throw new Error(`Module "${spec.runtimeModuleId}" does not export renderModule().`);
      }

      slotEl = document.createElement('div');
      slotEl.className = 'fb-preview-mount-slot';
      slotEl.dataset.fbPreviewModule = spec.runtimeModuleId;
      containerEl.innerHTML = '';
      containerEl.appendChild(slotEl);

      activeSlotEl = slotEl;
      activeModule = mod;

      const previewCtx = buildIsolatedPreviewContext(spec, hostCtx, featureConfig);
      await mod.renderModule(slotEl, previewCtx);

      if (seq !== mountSeq) {
        // A newer mount or unmount superseded this async render — clean up this stale slot only
        safeUnmountModule(mod, slotEl);
        if (slotEl.parentNode) {
          slotEl.parentNode.removeChild(slotEl);
        }
        return;
      }

      emitState(
        {
          status: 'ready',
          featureId: spec.featureId,
          runtimeModuleId: spec.runtimeModuleId,
          errorMessage: '',
        },
        onStateChange
      );
    } catch (err) {
      if (seq !== mountSeq) {
        if (mod && slotEl) {
          safeUnmountModule(mod, slotEl);
        }
        if (slotEl && slotEl.parentNode) {
          slotEl.parentNode.removeChild(slotEl);
        }
        return;
      }

      if (mod && slotEl) {
        safeUnmountModule(mod, slotEl);
      }
      if (activeSlotEl === slotEl) {
        activeSlotEl = null;
        activeModule = null;
      }
      if (slotEl && slotEl.parentNode) {
        slotEl.parentNode.removeChild(slotEl);
      }

      emitState(
        {
          status: 'error',
          featureId: spec.featureId,
          runtimeModuleId: spec.runtimeModuleId,
          errorMessage: err?.message || `Failed to load preview for "${spec.title}".`,
        },
        onStateChange
      );
    }
  }

  function reload(overrideFeatureConfig = null) {
    if (!lastMountParams || !lastMountParams.containerEl) return Promise.resolve();
    let nextFeatureConfig = lastMountParams.featureConfig;
    if (overrideFeatureConfig && typeof overrideFeatureConfig === 'object') {
      const prevCfg =
        lastMountParams.featureConfig && typeof lastMountParams.featureConfig === 'object'
          ? lastMountParams.featureConfig
          : {};
      nextFeatureConfig = {
        ...prevCfg,
        ...overrideFeatureConfig,
        ...(overrideFeatureConfig.designStudio &&
        typeof overrideFeatureConfig.designStudio === 'object'
          ? {
              designStudio: {
                ...(prevCfg.designStudio && typeof prevCfg.designStudio === 'object'
                  ? prevCfg.designStudio
                  : {}),
                ...overrideFeatureConfig.designStudio,
              },
            }
          : {}),
      };
    }
    return mount({
      ...lastMountParams,
      featureConfig: nextFeatureConfig,
    });
  }

  function unmount() {
    mountSeq += 1;
    cleanupActiveMount(true);
    lastMountParams = null;
    state = {
      status: 'idle',
      featureId: '',
      runtimeModuleId: '',
      errorMessage: '',
    };
  }

  function getState() {
    return { ...state };
  }

  return {
    mount,
    reload,
    unmount,
    getState,
  };
}
