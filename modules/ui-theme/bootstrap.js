/**
 * UI Theme Module — Composition Root (Bootstrap)
 *
 * Wires infrastructure, application, and presentation layers via dependency
 * injection, initializes persisted theme state immediately, mounts the theme
 * dropdown once the DOM is ready, and exposes a read-only interop handle.
 *
 * Architecture invariant:
 *   - Pure standard ES module runnable in modern browsers and Node.js
 *   - ZERO imports outside modules/ui-theme/* (no ../../js/* or ../../server/*)
 */

import { createThemeStorage } from './infrastructure/themeStorage.js';
import { createDomAdapter } from './infrastructure/domAdapter.js';
import { createThemeService } from './application/themeService.js';
import { mountThemeDropdown } from './presentation/themeDropdown.js';

/**
 * Safely reads `localStorage` from a window-like host object without throwing
 * in restricted browser contexts.
 *
 * @param {Window | null | undefined} win
 * @returns {Storage | undefined}
 */
function resolveWindowStorage(win) {
  try {
    if (win && win.localStorage) {
      return win.localStorage;
    }
  } catch {
    // Restricted storage access (e.g., sandboxed iframe or blocked cookies)
  }
  return undefined;
}

/**
 * Safely reads `BroadcastChannel` from a window-like host object.
 *
 * @param {Window | null | undefined} win
 * @returns {typeof BroadcastChannel | undefined}
 */
function resolveWindowBroadcastChannel(win) {
  try {
    if (win && typeof win.BroadcastChannel === 'function') {
      return win.BroadcastChannel;
    }
  } catch {
    // BroadcastChannel unavailable or blocked
  }
  return undefined;
}

/**
 * Safely invokes `mountThemeDropdown` supporting both positional
 * `(target, themeService, options)` and options-object DI signatures.
 *
 * @param {Element} target
 * @param {ReturnType<typeof createThemeService>} themeService
 * @param {Document | null | undefined} doc
 * @param {Window | null | undefined} win
 * @returns {unknown}
 */
function invokeMountDropdown(target, themeService, doc, win) {
  if (typeof mountThemeDropdown !== 'function') {
    return null;
  }

  if (mountThemeDropdown.length >= 2) {
    return mountThemeDropdown(target, themeService, { doc, win });
  }

  return mountThemeDropdown({
    mountTarget: target,
    container: target,
    target,
    mountEl: target,
    root: target,
    themeService,
    doc,
    win,
  });
}

/**
 * Tears down a mounted dropdown handle regardless of whether it exposes a
 * cleanup function, `.destroy()`, or `.unmount()`.
 *
 * @param {unknown} handle
 */
function teardownDropdownHandle(handle) {
  if (!handle) {
    return;
  }
  try {
    if (typeof handle === 'function') {
      handle();
    } else if (typeof handle === 'object') {
      if (typeof handle.destroy === 'function') {
        handle.destroy();
      } else if (typeof handle.unmount === 'function') {
        handle.unmount();
      }
    }
  } catch {
    // Ignore presentation teardown errors during shutdown
  }
}

/**
 * Composes and starts the decoupled UI Theme module.
 *
 * @param {object} [options]
 * @param {string | Element} [options.mountSelector='#uiThemeDropdownSlot']
 * @param {Document | null} [options.doc=globalThis.document]
 * @param {Window | null} [options.win=globalThis.window]
 */
export function bootstrapUiThemeModule({
  mountSelector = '#uiThemeDropdownSlot',
  doc = globalThis.document,
  win = globalThis.window,
} = {}) {
  const storage = createThemeStorage({
    storage: resolveWindowStorage(win),
    BroadcastChannelCtor: resolveWindowBroadcastChannel(win),
  });
  const domAdapter = createDomAdapter({ doc, win });
  const themeService = createThemeService({ storage, domAdapter });

  // Apply persisted skin immediately (before paint / right on load)
  themeService.init();

  /** @type {unknown} */
  let dropdownHandle = null;
  let destroyed = false;
  let readyListenerAttached = false;

  /**
   * Resolves the mount slot and mounts the theme dropdown if present.
   *
   * @returns {unknown}
   */
  function mountDropdown() {
    if (destroyed) {
      return null;
    }

    const target = domAdapter.getMountTarget(mountSelector);
    if (!target) {
      return null;
    }

    if (dropdownHandle) {
      teardownDropdownHandle(dropdownHandle);
      dropdownHandle = null;
    }

    dropdownHandle = invokeMountDropdown(target, themeService, doc, win);
    return dropdownHandle;
  }

  function handleDomContentLoaded() {
    readyListenerAttached = false;
    mountDropdown();
  }

  if (doc) {
    if (doc.readyState === 'loading' && typeof doc.addEventListener === 'function') {
      readyListenerAttached = true;
      doc.addEventListener('DOMContentLoaded', handleDomContentLoaded, { once: true });
    } else {
      mountDropdown();
    }
  }

  // Expose tiny read-only debug/interop handle on window
  const interopHandle = Object.freeze({
    listThemes: () => themeService.listThemes(),
    getActiveTheme: () => themeService.getActiveTheme(),
    selectTheme: (id) => themeService.selectTheme(id),
  });

  if (win && typeof win === 'object') {
    try {
      win.__MERGE_UI_THEME_MODULE__ = interopHandle;
    } catch {
      // Ignore if host window object is non-extensible or read-only
    }
  }

  /**
   * Unmounts the dropdown, detaches pending DOM listeners, and destroys the
   * theme service and underlying cross-tab storage channel.
   */
  function destroy() {
    if (destroyed) {
      return;
    }
    destroyed = true;

    if (readyListenerAttached && doc && typeof doc.removeEventListener === 'function') {
      try {
        doc.removeEventListener('DOMContentLoaded', handleDomContentLoaded);
      } catch {
        // Ignore listener removal errors
      }
      readyListenerAttached = false;
    }

    if (dropdownHandle) {
      teardownDropdownHandle(dropdownHandle);
      dropdownHandle = null;
    }

    themeService.destroy();
  }

  return Object.freeze({
    themeService,
    storage,
    domAdapter,
    interop: interopHandle,
    mount: mountDropdown,
    destroy,
  });
}

// Auto-invoke when loaded directly in a browser environment
if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  bootstrapUiThemeModule();
}
