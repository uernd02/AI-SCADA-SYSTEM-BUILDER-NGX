/**
 * UI Theme Infrastructure Layer — DOM & CustomEvent Adapter
 *
 * Applies the active theme attribute to documentElement, dispatches browser
 * CustomEvents for cross-module integration, listens for external theme
 * switch requests, and resolves DOM mount targets safely.
 *
 * Architecture invariant:
 *   - Imports from domain/ ONLY (zero external module imports)
 *   - Runs safely in modern browsers and Node.js (when doc/win are absent or mocked)
 */

import { DEFAULT_THEME_ID, UI_THEMES, getThemeById } from '../domain/themes.js';

const THEME_CHANGE_EVENT = 'merge:ui-theme-change';
const THEME_POLARITY_EVENT = 'merge:theme-polarity';
const THEME_REQUEST_EVENT = 'merge:ui-theme-request';
const UI_SKIN_ATTRIBUTE = 'data-ui-skin';

/**
 * Safely resolves the global document object when running in a browser.
 *
 * @returns {Document | null}
 */
function resolveDefaultDocument() {
  return typeof globalThis !== 'undefined' && globalThis.document ? globalThis.document : null;
}

/**
 * Safely resolves the global window object when running in a browser.
 *
 * @returns {Window | null}
 */
function resolveDefaultWindow() {
  return typeof globalThis !== 'undefined' && globalThis.window ? globalThis.window : null;
}

/**
 * Creates a CustomEvent instance using the target window's constructor when
 * available, falling back to globalThis.CustomEvent or a plain event object.
 *
 * @param {Window | null | undefined} win
 * @param {string} type
 * @param {Record<string, unknown>} detail
 * @returns {Event | { type: string, detail: Record<string, unknown> }}
 */
function buildCustomEvent(win, type, detail) {
  const CustomEventCtor =
    (win && typeof win.CustomEvent === 'function' && win.CustomEvent) ||
    (typeof globalThis !== 'undefined' && typeof globalThis.CustomEvent === 'function'
      ? globalThis.CustomEvent
      : null);

  if (CustomEventCtor) {
    return new CustomEventCtor(type, { detail });
  }

  return { type, detail };
}

/**
 * Creates a DOM and CustomEvent adapter for the UI theme subsystem.
 *
 * @param {object} [options]
 * @param {Document | null} [options.doc]
 * @param {Window | null} [options.win]
 */
export function createDomAdapter({
  doc = resolveDefaultDocument(),
  win = resolveDefaultWindow(),
} = {}) {
  /**
   * Applies the given theme descriptor to `document.documentElement` and
   * dispatches `merge:ui-theme-change` and `merge:theme-polarity` events.
   *
   * @param {import('../domain/themes.js').UiThemeDescriptor | string} theme
   */
  function applyTheme(theme) {
    const resolvedTheme =
      theme && typeof theme === 'object' && typeof theme.id === 'string'
        ? theme
        : getThemeById(theme);

    const skinAttrValue =
      typeof resolvedTheme.cssAttrValue === 'string' && resolvedTheme.cssAttrValue.length > 0
        ? resolvedTheme.cssAttrValue
        : resolvedTheme.id;

    const root = doc && doc.documentElement ? doc.documentElement : null;
    if (root) {
      if (typeof root.setAttribute === 'function') {
        root.setAttribute(UI_SKIN_ATTRIBUTE, skinAttrValue);
      }

      if (root.classList && typeof root.classList.remove === 'function') {
        for (let i = 0; i < UI_THEMES.length; i += 1) {
          const candidateId = UI_THEMES[i].id;
          root.classList.remove(`ui-skin-${candidateId}`);
          root.classList.remove(`merge-ui-skin-${candidateId}`);
        }
        if (resolvedTheme.id === DEFAULT_THEME_ID) {
          root.classList.remove('ui-skin-active');
        }
      }
    }

    if (win && typeof win.dispatchEvent === 'function') {
      win.dispatchEvent(
        buildCustomEvent(win, THEME_CHANGE_EVENT, {
          themeId: resolvedTheme.id,
          theme: resolvedTheme,
        })
      );

      win.dispatchEvent(
        buildCustomEvent(win, THEME_POLARITY_EVENT, {
          skinId: resolvedTheme.id,
          polarity: resolvedTheme.basePolarity,
        })
      );
    }
  }

  /**
   * Subscribes to external `merge:ui-theme-request` CustomEvents on `win`.
   *
   * @param {(themeId: string, event: Event) => void} callback
   * @returns {() => void} Unsubscribe function
   */
  function onExternalRequest(callback) {
    if (!win || typeof win.addEventListener !== 'function' || typeof callback !== 'function') {
      return () => {};
    }

    /** @param {CustomEvent<{ themeId?: unknown }>} event */
    function handleRequest(event) {
      const requestedId = event && event.detail ? event.detail.themeId : undefined;
      if (typeof requestedId === 'string' && requestedId.trim().length > 0) {
        callback(requestedId, event);
      }
    }

    win.addEventListener(THEME_REQUEST_EVENT, handleRequest);

    let active = true;
    return () => {
      if (!active) {
        return;
      }
      active = false;
      if (typeof win.removeEventListener === 'function') {
        win.removeEventListener(THEME_REQUEST_EVENT, handleRequest);
      }
    };
  }

  /**
   * Resolves a mount target element safely by element reference, ID, or CSS selector.
   *
   * @param {string | Element | null | undefined} selectorOrId
   * @returns {Element | null}
   */
  function getMountTarget(selectorOrId) {
    if (!selectorOrId) {
      return null;
    }

    if (typeof selectorOrId === 'object') {
      return typeof selectorOrId.appendChild === 'function' ? selectorOrId : null;
    }

    if (typeof selectorOrId !== 'string' || !doc) {
      return null;
    }

    const query = selectorOrId.trim();
    if (query.length === 0) {
      return null;
    }

    if (typeof doc.getElementById === 'function') {
      const byId = doc.getElementById(query);
      if (byId) {
        return byId;
      }
      if (query.startsWith('#') && !/[\s>+~.[,:]/.test(query.slice(1))) {
        const byHashId = doc.getElementById(query.slice(1));
        if (byHashId) {
          return byHashId;
        }
      }
    }

    if (typeof doc.querySelector === 'function') {
      try {
        return doc.querySelector(query) ?? null;
      } catch {
        return null;
      }
    }

    return null;
  }

  return Object.freeze({
    applyTheme,
    onExternalRequest,
    getMountTarget,
  });
}
