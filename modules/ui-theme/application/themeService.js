/**
 * UI Theme Application Layer — ThemeService Orchestrator
 *
 * Coordinates theme state transitions, persistence, cross-tab synchronization,
 * DOM application, and subscriber notifications using pure dependency injection.
 *
 * Architecture invariant:
 *   - Imports from domain/ ONLY (zero cross-layer or external imports)
 *   - Pure ES module runnable in modern browsers and Node.js
 */

import {
  DEFAULT_THEME_ID,
  getThemeById,
  listThemes as listDomainThemes,
  normalizeThemeId,
} from '../domain/themes.js';

/**
 * Creates a decoupled UI theme application service.
 *
 * @param {object} [deps]
 * @param {{
 *   read?: () => string | null,
 *   write?: (themeId: string) => unknown,
 *   broadcast?: (themeId: string) => unknown,
 *   onRemoteChange?: (callback: (themeId: string) => void) => (() => void),
 *   destroy?: () => void
 * }} [deps.storage]
 * @param {{
 *   applyTheme?: (theme: import('../domain/themes.js').UiThemeDescriptor) => void,
 *   onExternalRequest?: (callback: (themeId: string) => void) => (() => void)
 * }} [deps.domAdapter]
 */
export function createThemeService({ storage, domAdapter } = {}) {
  let activeTheme = getThemeById(DEFAULT_THEME_ID);
  const subscribers = new Set();

  /** @type {(() => void) | null} */
  let unsubscribeRemote = null;
  /** @type {(() => void) | null} */
  let unsubscribeExternal = null;

  let initialized = false;
  let destroyed = false;
  let isApplying = false;

  /**
   * Applies the active theme via the injected DOM adapter while guarding
   * against re-entrant external request loops.
   *
   * @param {import('../domain/themes.js').UiThemeDescriptor} theme
   */
  function applyToDom(theme) {
    if (!domAdapter || typeof domAdapter.applyTheme !== 'function') {
      return;
    }
    const previousApplying = isApplying;
    isApplying = true;
    try {
      domAdapter.applyTheme(theme);
    } finally {
      isApplying = previousApplying;
    }
  }

  /**
   * Notifies all registered subscribers with the given frozen theme descriptor.
   *
   * @param {import('../domain/themes.js').UiThemeDescriptor} theme
   */
  function notifySubscribers(theme) {
    for (const listener of [...subscribers]) {
      try {
        listener(theme);
      } catch {
        // Isolate subscriber errors so remaining listeners still receive updates
      }
    }
  }

  /**
   * Reads persisted theme state, applies it to the DOM, and wires remote-tab
   * and external CustomEvent listeners without causing sync loops.
   *
   * @returns {import('../domain/themes.js').UiThemeDescriptor}
   */
  function init() {
    if (destroyed) {
      return activeTheme;
    }

    const persistedId =
      storage && typeof storage.read === 'function' ? storage.read() : null;
    const normalizedId = normalizeThemeId(persistedId);
    activeTheme = getThemeById(normalizedId);

    applyToDom(activeTheme);

    if (!initialized) {
      initialized = true;

      if (storage && typeof storage.onRemoteChange === 'function') {
        unsubscribeRemote = storage.onRemoteChange((remoteThemeId) => {
          if (destroyed) {
            return;
          }
          const nextId = normalizeThemeId(remoteThemeId);
          if (nextId === activeTheme.id) {
            return;
          }
          selectTheme(nextId, { persist: false, broadcast: false });
        });
      }

      if (domAdapter && typeof domAdapter.onExternalRequest === 'function') {
        unsubscribeExternal = domAdapter.onExternalRequest((requestedThemeId) => {
          if (destroyed || isApplying) {
            return;
          }
          const nextId = normalizeThemeId(requestedThemeId);
          if (nextId === activeTheme.id) {
            return;
          }
          selectTheme(nextId, { persist: true, broadcast: true });
        });
      }
    }

    return activeTheme;
  }

  /**
   * Lists all supported UI theme descriptors.
   *
   * @returns {import('../domain/themes.js').UiThemeDescriptor[]}
   */
  function listThemes() {
    return listDomainThemes();
  }

  /**
   * Returns the current frozen active theme descriptor.
   *
   * @returns {import('../domain/themes.js').UiThemeDescriptor}
   */
  function getActiveTheme() {
    return activeTheme;
  }

  /**
   * Selects a theme by ID, updates state, applies it to the DOM, optionally
   * persists and broadcasts the change, and notifies subscribers.
   *
   * @param {string} themeId
   * @param {object} [options]
   * @param {boolean} [options.persist=true]
   * @param {boolean} [options.broadcast=true]
   * @returns {import('../domain/themes.js').UiThemeDescriptor}
   */
  function selectTheme(themeId, { persist = true, broadcast = true } = {}) {
    if (destroyed) {
      return activeTheme;
    }

    const normalizedId = normalizeThemeId(themeId);
    activeTheme = getThemeById(normalizedId);

    applyToDom(activeTheme);

    if (persist && storage && typeof storage.write === 'function') {
      storage.write(activeTheme.id);
    }

    if (broadcast && storage && typeof storage.broadcast === 'function') {
      storage.broadcast(activeTheme.id);
    }

    notifySubscribers(activeTheme);

    return activeTheme;
  }

  /**
   * Registers a listener notified whenever the active theme is selected.
   *
   * @param {(theme: import('../domain/themes.js').UiThemeDescriptor) => void} listener
   * @returns {() => void} Unsubscribe function
   */
  function subscribe(listener) {
    if (destroyed || typeof listener !== 'function') {
      return () => {};
    }

    subscribers.add(listener);

    let active = true;
    return () => {
      if (!active) {
        return;
      }
      active = false;
      subscribers.delete(listener);
    };
  }

  /**
   * Cleans up subscribers, remote-tab listener, external event listener,
   * and underlying storage channel resources.
   */
  function destroy() {
    if (destroyed) {
      return;
    }

    destroyed = true;
    initialized = false;
    subscribers.clear();

    if (typeof unsubscribeRemote === 'function') {
      try {
        unsubscribeRemote();
      } catch {
        // Ignore remote unsubscribe errors
      }
      unsubscribeRemote = null;
    }

    if (typeof unsubscribeExternal === 'function') {
      try {
        unsubscribeExternal();
      } catch {
        // Ignore external unsubscribe errors
      }
      unsubscribeExternal = null;
    }

    if (storage && typeof storage.destroy === 'function') {
      try {
        storage.destroy();
      } catch {
        // Ignore storage destroy errors
      }
    }
  }

  return Object.freeze({
    init,
    listThemes,
    getActiveTheme,
    selectTheme,
    subscribe,
    destroy,
  });
}
