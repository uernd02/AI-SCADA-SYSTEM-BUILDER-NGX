// Clean-Layer Composition Root — Non-Blocking Docked Designer AI View Module.
// Wires Pure Domain + HTTP/SSE Adapter + Persistent Non-Blocking Controller + Presentation View.
// Mounts ONCE into `#view-designer-ai`; `activate()` / `deactivate()` never cancel background SSE streams.

import { createDesignAgentApi } from './adapters/designAgentApi.js';
import { createDesignerAiController } from './application/designerAiController.js';
import { createDesignerAiView } from './presentation/designerAiView.js';

function triggerBrowserDownload({ blob, filename } = {}) {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || !blob) return;
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objUrl;
  a.download = filename || 'design-preview.zip';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => {
    try {
      URL.revokeObjectURL(objUrl);
    } catch {
      // ignore
    }
  }, 2000);
}

function readContextSafe(getProjectContext) {
  if (typeof getProjectContext !== 'function') return {};
  try {
    const ctx = getProjectContext();
    return ctx && typeof ctx === 'object' ? ctx : {};
  } catch {
    return {};
  }
}

/**
 * Mount the Non-Blocking Docked Designer AI workspace ONCE into `containerEl`.
 * Switching away via `deactivate()` keeps all running background SSE streams and thread state alive.
 *
 * @param {HTMLElement} containerEl
 * @param {{
 *   getProjectContext?: () => Record<string, any>,
 *   toast?: (msg: string) => void,
 *   onApplied?: (res: any) => Promise<void> | void,
 *   onRequestClose?: () => void,
 *   onActivityChange?: (activity: { runningCount: number, readyCount: number, hasRunning: boolean, hasReady: boolean }) => void,
 *   api?: ReturnType<typeof createDesignAgentApi>,
 * }} [options]
 */
export function mountDesignerAiView(
  containerEl,
  {
    getProjectContext = undefined,
    toast = undefined,
    onApplied = undefined,
    onRequestClose = undefined,
    onActivityChange = undefined,
    api = undefined,
  } = {}
) {
  if (!containerEl) {
    throw new Error('mountDesignerAiView requires a valid container element.');
  }

  const transportApi = api || createDesignAgentApi();
  const initialCtx = readContextSafe(getProjectContext);

  const controller = createDesignerAiController({
    api: transportApi,
    projectContext: initialCtx,
    toast,
    onApplied,
    onDownload: triggerBrowserDownload,
  });

  const view = createDesignerAiView(containerEl, {
    controller,
    onRequestClose,
    toast,
  });

  const unsubActivity =
    typeof onActivityChange === 'function'
      ? controller.subscribeActivity(onActivityChange)
      : () => {};

  let disposed = false;

  // Kick off initial hydration once (idempotent)
  controller.init();

  function syncProjectContext(nextCtx = undefined) {
    if (disposed) return;
    const resolved =
      nextCtx && typeof nextCtx === 'object' ? nextCtx : readContextSafe(getProjectContext);
    controller.syncProjectContext(resolved);
  }

  function activate() {
    if (disposed) return;
    const wasVisible = Boolean(controller.getState().isVisible);
    const ctx = readContextSafe(getProjectContext);
    controller.activate(ctx);
    // HIGH-1: focus composer ONLY on false -> true transition and NEVER steal focus inside the view
    if (
      !wasVisible &&
      (typeof document === 'undefined' || !containerEl.contains(document.activeElement))
    ) {
      view.focusComposer();
    }
  }

  function deactivate() {
    if (disposed) return;
    // Never kills SSE streams or clears thread state
    controller.deactivate();
  }

  function getActivity() {
    return controller.getActivity();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    unsubActivity();
    view.dispose();
    controller.dispose();
  }

  return {
    activate,
    deactivate,
    syncProjectContext,
    getActivity,
    dispose,
  };
}

/**
 * Backward-compatible entrypoint for legacy callers expecting `openDesignAiWorkspace({ store, api, toast, onApplied }) -> { close }`.
 * Delegates cleanly to `mountDesignerAiView` inside a lightweight host shell.
 */
export function openDesignAiWorkspace({ store, toast, onApplied } = {}) {
  if (typeof document === 'undefined') {
    return { close() {} };
  }

  const getProjectContext = () => {
    const activeZone = store?.getActiveZone?.() || null;
    return {
      projectId: store?.state?.projectId || null,
      projectName: store?.state?.projectName || store?.state?.projectId || 'Active SCADA Project',
      sceneId: store?.state?.scene?.id || null,
      sceneName: store?.state?.scene?.name || store?.state?.scene?.id || 'Default Scene',
      activeZoneId: activeZone?.zoneId || store?.state?.activeZoneId || null,
      activeZoneName: activeZone?.name || null,
    };
  };

  const host = document.createElement('div');
  host.style.cssText =
    'position:fixed;inset:0;z-index:12000;background:rgba(4,8,14,0.74);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:14px;';

  const frame = document.createElement('div');
  frame.style.cssText =
    'width:95vw;height:91vh;max-width:1780px;border-radius:12px;overflow:hidden;border:1px solid #263549;box-shadow:0 24px 80px rgba(0,0,0,0.68);';
  host.appendChild(frame);
  document.body.appendChild(host);

  let closed = false;
  let mounted = null;

  function close() {
    if (closed) return;
    closed = true;
    window.removeEventListener('keydown', onKeyDown);
    mounted?.dispose();
    host.remove();
  }

  function onKeyDown(ev) {
    if (ev.key === 'Escape') {
      close();
    }
  }
  window.addEventListener('keydown', onKeyDown);

  host.addEventListener('click', (ev) => {
    if (ev.target === host) close();
  });

  mounted = mountDesignerAiView(frame, {
    getProjectContext,
    toast,
    onApplied,
    onRequestClose: close,
  });
  mounted.activate();

  return { close };
}

export { createDesignAgentApi } from './adapters/designAgentApi.js';
export { createDesignerAiController } from './application/designerAiController.js';
export { createDesignerAiView } from './presentation/designerAiView.js';
