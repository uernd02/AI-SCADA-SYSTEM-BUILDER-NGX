/**
 * UI Theme Presentation Layer — Industrial Theme Dropdown Component
 *
 * Renders a compact industrial theme selector dropdown inside a host container
 * (such as the 44px SCADA topbar) and binds it to an injected ThemeService.
 *
 * Architecture invariant:
 *   - Imports from domain/ ONLY (zero infrastructure, application, or host app imports)
 *   - Pure ES module runnable in modern browsers and testable in Node.js with mock DOM
 */

import { DEFAULT_THEME_ID, getThemeById, listThemes } from '../domain/themes.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const TRIGGER_ID = 'uiThemeTriggerBtn';
const MENU_ID = 'uiThemeMenu';
const MENU_TITLE_ID = 'uiThemeMenuTitle';

/**
 * Safely creates an SVG element in browser DOMs, falling back to plain element
 * creation when running under lightweight DOM mocks without createElementNS.
 *
 * @param {Document} doc
 * @param {string} tag
 * @param {Record<string, string>} attrs
 * @returns {Element}
 */
function createSvgNode(doc, tag, attrs = {}) {
  const el =
    typeof doc.createElementNS === 'function'
      ? doc.createElementNS(SVG_NS, tag)
      : doc.createElement(tag);
  const keys = Object.keys(attrs);
  for (let i = 0; i < keys.length; i += 1) {
    el.setAttribute(keys[i], attrs[keys[i]]);
  }
  return el;
}

/**
 * Builds the subtle dropdown chevron SVG icon.
 *
 * @param {Document} doc
 * @returns {Element}
 */
function createChevronIcon(doc) {
  const svg = createSvgNode(doc, 'svg', {
    class: 'ui-theme-chevron-svg',
    width: '10',
    height: '10',
    viewBox: '0 0 12 12',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '1.8',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
    focusable: 'false',
  });
  const poly = createSvgNode(doc, 'polyline', {
    points: '2.5,4.5 6,8 9.5,4.5',
  });
  svg.appendChild(poly);
  return svg;
}

/**
 * Builds the active option checkmark SVG icon.
 *
 * @param {Document} doc
 * @returns {Element}
 */
function createCheckIcon(doc) {
  const svg = createSvgNode(doc, 'svg', {
    class: 'ui-theme-check-svg',
    width: '13',
    height: '13',
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '2.1',
    'stroke-linecap': 'square',
    'stroke-linejoin': 'miter',
    'aria-hidden': 'true',
    focusable: 'false',
  });
  const poly = createSvgNode(doc, 'polyline', {
    points: '3.2,8.4 6.5,11.6 12.8,4.6',
  });
  svg.appendChild(poly);
  return svg;
}

/**
 * Builds a 3-swatch preview element (3-dot strip in trigger or 3-bar palette in menu).
 *
 * @param {Document} doc
 * @param {readonly string[]} swatches
 * @param {string} extraClass
 * @returns {{ el: HTMLElement, dots: HTMLElement[] }}
 */
function createSwatchStrip(doc, swatches, extraClass) {
  const wrap = doc.createElement('span');
  wrap.className = extraClass ? `ui-theme-swatches ${extraClass}` : 'ui-theme-swatches';
  wrap.setAttribute('aria-hidden', 'true');

  const colors = Array.isArray(swatches) ? swatches : [];
  /** @type {HTMLElement[]} */
  const dots = [];

  for (let i = 0; i < 3; i += 1) {
    const dot = doc.createElement('span');
    dot.className = 'ui-theme-swatch';
    const color = typeof colors[i] === 'string' ? colors[i] : 'transparent';
    if (dot.style) {
      dot.style.backgroundColor = color;
    }
    wrap.appendChild(dot);
    dots.push(dot);
  }

  return { el: wrap, dots };
}

/**
 * Resolves a valid UiThemeDescriptor from arbitrary service state.
 *
 * @param {unknown} candidate
 * @returns {import('../domain/themes.js').UiThemeDescriptor}
 */
function resolveThemeDescriptor(candidate) {
  if (candidate && typeof candidate === 'object' && typeof candidate.id === 'string') {
    return /** @type {import('../domain/themes.js').UiThemeDescriptor} */ (candidate);
  }
  return getThemeById(typeof candidate === 'string' ? candidate : DEFAULT_THEME_ID);
}

/**
 * Mounts the industrial UI Theme Dropdown component into `container`.
 *
 * @param {object} options
 * @param {Element | null | undefined} options.container
 * @param {{
 *   listThemes?: () => import('../domain/themes.js').UiThemeDescriptor[],
 *   getActiveTheme?: () => import('../domain/themes.js').UiThemeDescriptor,
 *   selectTheme: (themeId: string) => unknown,
 *   subscribe?: (listener: (theme: import('../domain/themes.js').UiThemeDescriptor) => void) => (() => void)
 * }} options.themeService
 * @param {Document} [options.doc]
 * @param {Window} [options.win]
 * @returns {{ destroy: () => void }}
 */
export function mountThemeDropdown({
  container,
  themeService,
  doc = globalThis.document,
  win = globalThis.window,
} = {}) {
  if (!container || !doc || !themeService || typeof themeService.selectTheme !== 'function') {
    return Object.freeze({ destroy() {} });
  }

  const themes =
    typeof themeService.listThemes === 'function' ? themeService.listThemes() : listThemes();

  // Replace any prior mounted dropdown inside the same container to stay idempotent
  if (typeof container.querySelector === 'function') {
    const existing = container.querySelector('.ui-theme-dd');
    if (existing && existing.parentNode) {
      existing.parentNode.removeChild(existing);
    }
  }

  let isOpen = false;
  let focusedIndex = -1;
  let destroyed = false;
  let activeTheme = resolveThemeDescriptor(
    typeof themeService.getActiveTheme === 'function'
      ? themeService.getActiveTheme()
      : DEFAULT_THEME_ID
  );

  // Root wrapper
  const rootEl = doc.createElement('div');
  rootEl.className = 'ui-theme-dd';
  rootEl.setAttribute('data-open', 'false');

  // Trigger button
  const triggerBtn = doc.createElement('button');
  triggerBtn.id = TRIGGER_ID;
  triggerBtn.type = 'button';
  triggerBtn.className = 'ui-theme-trigger';
  triggerBtn.setAttribute('aria-haspopup', 'listbox');
  triggerBtn.setAttribute('aria-expanded', 'false');
  triggerBtn.setAttribute('aria-controls', MENU_ID);
  triggerBtn.setAttribute('aria-label', 'Select Industrial UI Theme');

  const triggerSwatches = createSwatchStrip(
    doc,
    activeTheme.swatches,
    'ui-theme-trigger-swatches'
  );
  triggerBtn.appendChild(triggerSwatches.el);

  const labelWrap = doc.createElement('span');
  labelWrap.className = 'ui-theme-trigger-label';

  const prefixEl = doc.createElement('span');
  prefixEl.className = 'ui-theme-trigger-prefix';
  prefixEl.textContent = 'UI: ';

  const shortNameEl = doc.createElement('span');
  shortNameEl.className = 'ui-theme-trigger-name';
  shortNameEl.textContent = activeTheme.shortLabel;

  labelWrap.appendChild(prefixEl);
  labelWrap.appendChild(shortNameEl);
  triggerBtn.appendChild(labelWrap);

  const chevronWrap = doc.createElement('span');
  chevronWrap.className = 'ui-theme-chevron';
  chevronWrap.setAttribute('aria-hidden', 'true');
  chevronWrap.appendChild(createChevronIcon(doc));
  triggerBtn.appendChild(chevronWrap);

  // Floating popover menu
  const menuEl = doc.createElement('div');
  menuEl.id = MENU_ID;
  menuEl.className = 'ui-theme-menu';
  menuEl.setAttribute('role', 'listbox');
  menuEl.setAttribute('aria-labelledby', MENU_TITLE_ID);
  menuEl.hidden = true;

  // Menu header
  const headEl = doc.createElement('div');
  headEl.className = 'ui-theme-menu-head';

  const headTitle = doc.createElement('span');
  headTitle.id = MENU_TITLE_ID;
  headTitle.className = 'ui-theme-menu-title';
  headTitle.textContent = 'INDUSTRIAL UI THEME';

  const headBadge = doc.createElement('span');
  headBadge.className = 'ui-theme-menu-badge';
  headBadge.textContent = 'CLEAN LAYER';

  headEl.appendChild(headTitle);
  headEl.appendChild(headBadge);
  menuEl.appendChild(headEl);

  // Menu options list container
  const listEl = doc.createElement('div');
  listEl.className = 'ui-theme-menu-list';
  menuEl.appendChild(listEl);

  /** @type {Array<{ id: string, button: HTMLButtonElement }>} */
  const optionEntries = [];

  for (let i = 0; i < themes.length; i += 1) {
    const theme = themes[i];
    const optBtn = doc.createElement('button');
    optBtn.type = 'button';
    optBtn.className = 'ui-theme-opt';
    optBtn.setAttribute('role', 'option');
    optBtn.setAttribute('data-theme-id', theme.id);
    optBtn.setAttribute('aria-selected', 'false');
    optBtn.setAttribute('tabindex', '-1');

    const swatchStrip = createSwatchStrip(doc, theme.swatches, 'ui-theme-opt-swatches');
    optBtn.appendChild(swatchStrip.el);

    const infoEl = doc.createElement('span');
    infoEl.className = 'ui-theme-opt-info';

    const titleEl = doc.createElement('span');
    titleEl.className = 'ui-theme-opt-label';
    titleEl.textContent = theme.label;

    const subEl = doc.createElement('span');
    subEl.className = 'ui-theme-opt-sub';
    subEl.textContent = theme.description
      ? `${theme.vendor} · ${theme.description}`
      : theme.vendor;

    infoEl.appendChild(titleEl);
    infoEl.appendChild(subEl);
    optBtn.appendChild(infoEl);

    const checkEl = doc.createElement('span');
    checkEl.className = 'ui-theme-opt-check';
    checkEl.setAttribute('aria-hidden', 'true');
    checkEl.appendChild(createCheckIcon(doc));
    optBtn.appendChild(checkEl);

    listEl.appendChild(optBtn);
    optionEntries.push({ id: theme.id, button: optBtn });
  }

  rootEl.appendChild(triggerBtn);
  rootEl.appendChild(menuEl);
  container.appendChild(rootEl);

  /**
   * Returns the option index matching the active theme ID.
   *
   * @returns {number}
   */
  function getActiveOptionIndex() {
    for (let i = 0; i < optionEntries.length; i += 1) {
      if (optionEntries[i].id === activeTheme.id) {
        return i;
      }
    }
    return optionEntries.length > 0 ? 0 : -1;
  }

  /**
   * Moves keyboard focus to a specific option index inside the open menu.
   *
   * @param {number} index
   */
  function focusOptionAt(index) {
    if (optionEntries.length === 0) {
      focusedIndex = -1;
      return;
    }

    const normalized = ((index % optionEntries.length) + optionEntries.length) % optionEntries.length;
    focusedIndex = normalized;

    for (let i = 0; i < optionEntries.length; i += 1) {
      const entry = optionEntries[i];
      const isFocused = i === focusedIndex;
      entry.button.setAttribute('tabindex', isFocused ? '0' : '-1');
      if (entry.button.classList) {
        entry.button.classList.toggle('focused', isFocused);
      }
    }

    const target = optionEntries[focusedIndex].button;
    if (typeof target.focus === 'function') {
      target.focus();
    }
  }

  /**
   * Updates trigger swatches, trigger label, and active option markers to reflect `theme`.
   *
   * @param {import('../domain/themes.js').UiThemeDescriptor | string} nextTheme
   */
  function renderState(nextTheme) {
    if (destroyed) {
      return;
    }

    activeTheme = resolveThemeDescriptor(nextTheme);

    // Update 3-dot swatch preview in trigger
    const swatches = Array.isArray(activeTheme.swatches) ? activeTheme.swatches : [];
    for (let i = 0; i < triggerSwatches.dots.length; i += 1) {
      const dot = triggerSwatches.dots[i];
      if (dot && dot.style) {
        dot.style.backgroundColor = typeof swatches[i] === 'string' ? swatches[i] : 'transparent';
      }
    }

    // Update trigger short label and accessible metadata
    shortNameEl.textContent = activeTheme.shortLabel;
    triggerBtn.setAttribute('data-active-theme', activeTheme.id);
    triggerBtn.setAttribute('title', `UI Theme: ${activeTheme.label}`);

    // Sync active option state in menu
    for (let i = 0; i < optionEntries.length; i += 1) {
      const entry = optionEntries[i];
      const selected = entry.id === activeTheme.id;
      entry.button.setAttribute('aria-selected', selected ? 'true' : 'false');
      if (entry.button.classList) {
        entry.button.classList.toggle('active', selected);
      }
    }
  }

  /**
   * Opens the floating popover menu.
   *
   * @param {{ focusOption?: boolean, initialIndex?: number }} [opts]
   */
  function openMenu({ focusOption = false, initialIndex } = {}) {
    if (destroyed || isOpen) {
      return;
    }

    isOpen = true;
    menuEl.hidden = false;
    rootEl.setAttribute('data-open', 'true');
    if (rootEl.classList) {
      rootEl.classList.add('open');
    }
    triggerBtn.setAttribute('aria-expanded', 'true');

    const startIndex =
      typeof initialIndex === 'number' ? initialIndex : getActiveOptionIndex();

    if (focusOption) {
      focusOptionAt(startIndex);
    } else {
      focusedIndex = startIndex;
      for (let i = 0; i < optionEntries.length; i += 1) {
        optionEntries[i].button.setAttribute('tabindex', i === focusedIndex ? '0' : '-1');
        if (optionEntries[i].button.classList) {
          optionEntries[i].button.classList.remove('focused');
        }
      }
    }
  }

  /**
   * Closes the floating popover menu.
   *
   * @param {{ restoreFocus?: boolean }} [opts]
   */
  function closeMenu({ restoreFocus = false } = {}) {
    if (destroyed || !isOpen) {
      return;
    }

    isOpen = false;
    focusedIndex = -1;
    menuEl.hidden = true;
    rootEl.setAttribute('data-open', 'false');
    if (rootEl.classList) {
      rootEl.classList.remove('open');
    }
    triggerBtn.setAttribute('aria-expanded', 'false');

    for (let i = 0; i < optionEntries.length; i += 1) {
      optionEntries[i].button.setAttribute('tabindex', '-1');
      if (optionEntries[i].button.classList) {
        optionEntries[i].button.classList.remove('focused');
      }
    }

    if (restoreFocus && typeof triggerBtn.focus === 'function') {
      triggerBtn.focus();
    }
  }

  /**
   * Handles clicks on the dropdown trigger button.
   *
   * @param {MouseEvent} event
   */
  function handleTriggerClick(event) {
    if (destroyed) {
      return;
    }
    if (event && typeof event.stopPropagation === 'function') {
      event.stopPropagation();
    }
    if (isOpen) {
      closeMenu({ restoreFocus: false });
    } else {
      openMenu({ focusOption: false });
    }
  }

  /**
   * Handles keyboard interaction directly on the trigger button.
   *
   * @param {KeyboardEvent} event
   */
  function handleTriggerKeyDown(event) {
    if (destroyed || !event) {
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (typeof event.stopPropagation === 'function') {
        event.stopPropagation();
      }
      if (!isOpen) {
        openMenu({ focusOption: true, initialIndex: getActiveOptionIndex() });
      } else {
        focusOptionAt(focusedIndex < 0 ? 0 : focusedIndex + 1);
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (typeof event.stopPropagation === 'function') {
        event.stopPropagation();
      }
      if (!isOpen) {
        openMenu({ focusOption: true, initialIndex: optionEntries.length - 1 });
      } else {
        focusOptionAt(focusedIndex < 0 ? optionEntries.length - 1 : focusedIndex - 1);
      }
    } else if (event.key === 'Escape' && isOpen) {
      event.preventDefault();
      if (typeof event.stopPropagation === 'function') {
        event.stopPropagation();
      }
      closeMenu({ restoreFocus: true });
    }
  }

  /**
   * Handles delegated clicks on menu options.
   *
   * @param {MouseEvent} event
   */
  function handleMenuClick(event) {
    if (destroyed || !event) {
      return;
    }
    const target = /** @type {Element | null} */ (event.target);
    const optEl =
      target && typeof target.closest === 'function'
        ? target.closest('.ui-theme-opt[data-theme-id]')
        : null;

    if (!optEl) {
      return;
    }

    const themeId = optEl.getAttribute('data-theme-id');
    if (themeId) {
      themeService.selectTheme(themeId);
    }
    closeMenu({ restoreFocus: true });
  }

  /**
   * Handles document-level outside clicks to close the open menu.
   *
   * @param {MouseEvent} event
   */
  function handleDocumentClick(event) {
    if (destroyed || !isOpen) {
      return;
    }
    const target = event ? /** @type {Node | null} */ (event.target) : null;
    if (target && typeof rootEl.contains === 'function' && rootEl.contains(target)) {
      return;
    }
    closeMenu({ restoreFocus: false });
  }

  /**
   * Handles document-level keyboard navigation (Escape, ArrowUp, ArrowDown, Home, End, Tab)
   * while the dropdown menu is open.
   *
   * @param {KeyboardEvent} event
   */
  function handleDocumentKeyDown(event) {
    if (destroyed || !isOpen || !event) {
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      closeMenu({ restoreFocus: true });
      return;
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      const nextIdx = focusedIndex < 0 ? getActiveOptionIndex() : focusedIndex + 1;
      focusOptionAt(nextIdx);
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      const prevIdx =
        focusedIndex < 0 ? getActiveOptionIndex() : focusedIndex - 1;
      focusOptionAt(prevIdx);
      return;
    }

    if (event.key === 'Home') {
      event.preventDefault();
      focusOptionAt(0);
      return;
    }

    if (event.key === 'End') {
      event.preventDefault();
      focusOptionAt(optionEntries.length - 1);
      return;
    }

    if (event.key === 'Tab') {
      closeMenu({ restoreFocus: false });
    }
  }

  /**
   * Closes the popover if the browser window loses focus.
   */
  function handleWindowBlur() {
    if (!destroyed && isOpen) {
      closeMenu({ restoreFocus: false });
    }
  }

  // Bind DOM listeners
  triggerBtn.addEventListener('click', handleTriggerClick);
  triggerBtn.addEventListener('keydown', handleTriggerKeyDown);
  menuEl.addEventListener('click', handleMenuClick);

  if (typeof doc.addEventListener === 'function') {
    doc.addEventListener('click', handleDocumentClick);
    doc.addEventListener('keydown', handleDocumentKeyDown);
  }
  if (win && typeof win.addEventListener === 'function') {
    win.addEventListener('blur', handleWindowBlur);
  }

  // Initial render + subscribe to theme service updates (local, remote tab sync, external request)
  renderState(activeTheme);
  const unsubscribeService =
    typeof themeService.subscribe === 'function'
      ? themeService.subscribe(renderState)
      : () => {};

  /**
   * Unsubscribes from ThemeService, removes all listeners, and unmounts DOM nodes.
   */
  function destroy() {
    if (destroyed) {
      return;
    }
    destroyed = true;
    isOpen = false;

    if (typeof unsubscribeService === 'function') {
      try {
        unsubscribeService();
      } catch {
        // Ignore unsubscribe errors during teardown
      }
    }

    triggerBtn.removeEventListener('click', handleTriggerClick);
    triggerBtn.removeEventListener('keydown', handleTriggerKeyDown);
    menuEl.removeEventListener('click', handleMenuClick);

    if (typeof doc.removeEventListener === 'function') {
      doc.removeEventListener('click', handleDocumentClick);
      doc.removeEventListener('keydown', handleDocumentKeyDown);
    }
    if (win && typeof win.removeEventListener === 'function') {
      win.removeEventListener('blur', handleWindowBlur);
    }

    if (rootEl.parentNode) {
      rootEl.parentNode.removeChild(rootEl);
    }
  }

  return Object.freeze({
    destroy,
  });
}
