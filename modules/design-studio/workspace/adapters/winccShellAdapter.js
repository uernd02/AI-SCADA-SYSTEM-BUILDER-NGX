// Thin Host-Shell Adapter — Optional window.__winccShell Bridge
// Zero hard dependency on window.__winccShell; degrades gracefully in standalone / operator runtimes.

function getWinccShell() {
  if (typeof window === 'undefined') return null;
  const shell = window.__winccShell;
  return shell && typeof shell === 'object' ? shell : null;
}

/**
 * Create a defensive adapter around the optional host `window.__winccShell` focus API.
 *
 * @param {object} [callbacks]
 * @returns {{
 *   isAvailable: () => boolean,
 *   enterFocus: (initialState?: object) => HTMLElement|null,
 *   updateFocusState: (meta?: object) => void,
 *   setSidebarTab: (tab: string, options?: object) => void,
 *   setSidebarCollapsed: (collapsed: boolean) => void,
 *   onSidebarLayoutChange: (fn: Function) => () => void,
 *   dispose: () => void,
 * }}
 */
export function createWinccShellAdapter(callbacks = {}) {
  const safeCallbacks = callbacks && typeof callbacks === 'object' ? callbacks : {};
  const unsubscribers = new Set();
  let ownerId = null;
  let entered = false;
  let disposed = false;

  const guarded = (fn) => (...args) => {
    if (disposed || typeof fn !== 'function') return;
    return fn(...args);
  };

  function isAvailable() {
    const shell = getWinccShell();
    return Boolean(shell && typeof shell.enterDesignFocus === 'function');
  }

  function enterFocus(initialState = {}) {
    if (disposed) return null;
    const shell = getWinccShell();
    if (!shell || typeof shell.enterDesignFocus !== 'function') {
      return null;
    }

    const init = initialState && typeof initialState === 'object' ? initialState : {};
    const result = shell.enterDesignFocus({
      ...init,
      onToggleClientPreview: guarded(safeCallbacks.onToggleClientPreview),
      onSave: guarded(safeCallbacks.onSave),
      onSidebarTabChange: guarded(safeCallbacks.onSidebarTabChange),
      onSidebarCollapseChange: guarded(safeCallbacks.onSidebarCollapseChange),
    });

    ownerId = result && typeof result === 'object' && result.ownerId ? result.ownerId : null;
    entered = true;

    if (result && typeof result === 'object' && result.designToolHostEl) {
      return result.designToolHostEl;
    }
    return typeof shell.getDesignToolHostEl === 'function' ? shell.getDesignToolHostEl() : null;
  }

  function updateFocusState(meta = {}) {
    if (disposed || !entered) return;
    const shell = getWinccShell();
    if (typeof shell?.updateDesignFocusState === 'function') {
      shell.updateDesignFocusState(meta && typeof meta === 'object' ? meta : {});
    }
  }

  function setSidebarTab(tab, options) {
    if (disposed) return;
    const shell = getWinccShell();
    if (typeof shell?.setDesignSidebarTab === 'function') {
      shell.setDesignSidebarTab(tab, options);
    }
  }

  function setSidebarCollapsed(collapsed) {
    if (disposed) return;
    const shell = getWinccShell();
    if (typeof shell?.setSidebarCollapsed === 'function') {
      shell.setSidebarCollapsed(Boolean(collapsed));
    }
  }

  function onSidebarLayoutChange(fn) {
    if (disposed || typeof fn !== 'function') return () => {};
    const shell = getWinccShell();
    if (typeof shell?.onSidebarLayoutChange !== 'function') {
      return () => {};
    }

    const wrapped = guarded(fn);
    const rawUnsub = shell.onSidebarLayoutChange(wrapped);
    if (typeof rawUnsub !== 'function') {
      return () => {};
    }

    let active = true;
    const unsub = () => {
      if (!active) return;
      active = false;
      unsubscribers.delete(unsub);
      try {
        rawUnsub();
      } catch {
        // ignore host shell unsubscribe errors
      }
    };
    unsubscribers.add(unsub);
    return unsub;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;

    for (const unsub of Array.from(unsubscribers)) {
      unsub();
    }
    unsubscribers.clear();

    if (entered) {
      const currentOwnerId = ownerId;
      entered = false;
      ownerId = null;
      const shell = getWinccShell();
      if (typeof shell?.exitDesignFocus === 'function') {
        shell.exitDesignFocus(currentOwnerId);
      }
    }
  }

  return {
    isAvailable,
    enterFocus,
    updateFocusState,
    setSidebarTab,
    setSidebarCollapsed,
    onSidebarLayoutChange,
    dispose,
  };
}
