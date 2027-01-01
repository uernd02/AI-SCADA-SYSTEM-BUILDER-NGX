// Pure Presentation Layer — Far-Right Vertical Edge Rail + Single Slide-In Utility Drawer
// Zero external dependencies, zero business logic, zero unsafe innerHTML, zero emojis.

const SVG_NS = 'http://www.w3.org/2000/svg';
const VALID_TABS = new Set(['none', 'lib', 'insp']);

function createSvgIcon(paths, { viewBox = '0 0 16 16', size = 14 } = {}) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.6');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  for (const spec of paths) {
    const el = document.createElementNS(SVG_NS, spec.tag || 'path');
    for (const [attr, val] of Object.entries(spec)) {
      if (attr === 'tag') continue;
      el.setAttribute(attr, String(val));
    }
    svg.appendChild(el);
  }
  return svg;
}

const ICONS = {
  lib: () =>
    createSvgIcon([
      { tag: 'rect', x: 2, y: 2, width: 5, height: 5, rx: 1 },
      { tag: 'rect', x: 9, y: 2, width: 5, height: 5, rx: 1 },
      { tag: 'rect', x: 2, y: 9, width: 5, height: 5, rx: 1 },
      { tag: 'rect', x: 9, y: 9, width: 5, height: 5, rx: 1 },
    ]),
  insp: () =>
    createSvgIcon([
      { d: 'M2.5 4h11' },
      { d: 'M2.5 8h11' },
      { d: 'M2.5 12h11' },
      { tag: 'circle', cx: 6, cy: 4, r: 1.4, fill: 'currentColor' },
      { tag: 'circle', cx: 10.5, cy: 8, r: 1.4, fill: 'currentColor' },
      { tag: 'circle', cx: 5, cy: 12, r: 1.4, fill: 'currentColor' },
    ]),
  close: () =>
    createSvgIcon([
      { d: 'M4 4l8 8' },
      { d: 'M12 4l-8 8' },
    ]),
  legend: () =>
    createSvgIcon([
      { tag: 'circle', cx: 3.5, cy: 4, r: 1.3, fill: 'currentColor' },
      { d: 'M7 4h6.5' },
      { tag: 'circle', cx: 3.5, cy: 8, r: 1.3, fill: 'currentColor' },
      { d: 'M7 8h6.5' },
      { tag: 'circle', cx: 3.5, cy: 12, r: 1.3, fill: 'currentColor' },
      { d: 'M7 12h6.5' },
    ]),
};

function captureMountOrigin(el) {
  if (!el || !el.parentNode) return null;
  return {
    el,
    parent: el.parentNode,
    nextSibling: el.nextSibling,
  };
}

function restoreMountOrigin(origin) {
  if (!origin || !origin.el || !origin.parent) return;
  try {
    if (origin.nextSibling && origin.nextSibling.parentNode === origin.parent) {
      origin.parent.insertBefore(origin.el, origin.nextSibling);
    } else {
      origin.parent.appendChild(origin.el);
    }
  } catch {
    // Original parent may have already been detached during host teardown
  }
}

/**
 * Mount a slim far-right vertical edge rail and a single collapsible utility drawer
 * that hosts `libDockEl` and `inspDockEl` mutually exclusively.
 *
 * @param {HTMLElement|null} hostEl
 * @param {object} [options]
 * @returns {{ sync: (state?: object) => void, getWidth: () => number, dispose: () => void }}
 */
export function createRightUtilityDrawer(
  hostEl,
  { libDockEl = null, inspDockEl = null, onSelectTab, onToggleLegend, onClose } = {}
) {
  if (!hostEl || typeof document === 'undefined') {
    return {
      sync() {},
      getWidth() {
        return 0;
      },
      dispose() {},
    };
  }

  const listeners = [];
  let disposed = false;
  let currentTab = 'none';
  let isDisabled = false;

  const listen = (el, type, fn, options) => {
    el.addEventListener(type, fn, options);
    listeners.push(() => el.removeEventListener(type, fn, options));
  };

  // Capture original DOM anchors so dispose() restores existing docks cleanly
  const libOrigin = captureMountOrigin(libDockEl);
  const inspOrigin = captureMountOrigin(inspDockEl);

  // 1. Single Collapsible Right Drawer
  const drawerEl = document.createElement('aside');
  drawerEl.className = 'ds-ws-right-drawer';
  drawerEl.setAttribute('role', 'complementary');
  drawerEl.setAttribute('aria-label', 'Studio Utility Drawer');
  drawerEl.setAttribute('aria-hidden', 'true');
  drawerEl.dataset.activeTab = 'none';

  const headerEl = document.createElement('div');
  headerEl.className = 'ds-ws-right-drawer-hdr';

  const headerTabsEl = document.createElement('div');
  headerTabsEl.className = 'ds-ws-right-drawer-tabs';
  headerTabsEl.setAttribute('role', 'tablist');
  headerTabsEl.setAttribute('aria-label', 'Drawer Panels');

  const makeHeaderTab = (tabId, label, iconKey) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ds-ws-right-drawer-tab';
    btn.dataset.drawerTab = tabId;
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', 'false');
    btn.appendChild(ICONS[iconKey]());
    const textSpan = document.createElement('span');
    textSpan.textContent = label;
    btn.appendChild(textSpan);
    listen(btn, 'click', (ev) => {
      ev.stopPropagation();
      if (disposed || isDisabled) return;
      onSelectTab?.(tabId);
    });
    return btn;
  };

  const hdrLibTab = makeHeaderTab('lib', 'Lib', 'lib');
  const hdrInspTab = makeHeaderTab('insp', 'Insp', 'insp');
  headerTabsEl.append(hdrLibTab, hdrInspTab);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'ds-ws-right-drawer-close';
  closeBtn.title = 'Close Drawer';
  closeBtn.setAttribute('aria-label', 'Close Drawer');
  closeBtn.appendChild(ICONS.close());
  listen(closeBtn, 'click', (ev) => {
    ev.stopPropagation();
    if (disposed) return;
    onClose?.();
  });

  headerEl.append(headerTabsEl, closeBtn);

  const bodyEl = document.createElement('div');
  bodyEl.className = 'ds-ws-right-drawer-body';

  const libPaneEl = document.createElement('div');
  libPaneEl.className = 'ds-ws-right-drawer-pane';
  libPaneEl.dataset.drawerPane = 'lib';
  libPaneEl.setAttribute('role', 'tabpanel');
  libPaneEl.hidden = true;
  if (libDockEl) {
    libPaneEl.appendChild(libDockEl);
  }

  const inspPaneEl = document.createElement('div');
  inspPaneEl.className = 'ds-ws-right-drawer-pane';
  inspPaneEl.dataset.drawerPane = 'insp';
  inspPaneEl.setAttribute('role', 'tabpanel');
  inspPaneEl.hidden = true;
  if (inspDockEl) {
    inspPaneEl.appendChild(inspDockEl);
  }

  bodyEl.append(libPaneEl, inspPaneEl);
  drawerEl.append(headerEl, bodyEl);

  // 2. Slim Far-Right Vertical Edge Rail
  const railEl = document.createElement('div');
  railEl.className = 'ds-ws-right-rail';
  railEl.setAttribute('role', 'tablist');
  railEl.setAttribute('aria-label', 'Right Utility Rail');
  railEl.setAttribute('aria-orientation', 'vertical');
  railEl.dataset.activeTab = 'none';

  const makeRailBtn = (tabId, label, title, iconKey) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ds-ws-right-rail-btn';
    btn.dataset.railTab = tabId;
    btn.title = title;
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', 'false');
    btn.setAttribute('aria-label', title);
    btn.appendChild(ICONS[iconKey]());
    const textSpan = document.createElement('span');
    textSpan.className = 'ds-ws-right-rail-label';
    textSpan.textContent = label;
    btn.appendChild(textSpan);
    listen(btn, 'click', (ev) => {
      ev.stopPropagation();
      if (disposed || isDisabled) return;
      onSelectTab?.(tabId);
    });
    return btn;
  };

  const railLibBtn = makeRailBtn('lib', 'Lib', 'Components Library', 'lib');
  const railInspBtn = makeRailBtn('insp', 'Insp', 'Properties Inspector', 'insp');

  const railLegendBtn = document.createElement('button');
  railLegendBtn.type = 'button';
  railLegendBtn.className = 'ds-ws-right-rail-btn ds-ws-right-rail-legend is-active';
  railLegendBtn.dataset.railToggle = 'legend';
  railLegendBtn.title = 'Toggle Status & Line Legend';
  railLegendBtn.setAttribute('aria-pressed', 'true');
  railLegendBtn.setAttribute('aria-label', 'Toggle Status and Line Legend');
  railLegendBtn.appendChild(ICONS.legend());
  const legendSpan = document.createElement('span');
  legendSpan.className = 'ds-ws-right-rail-label';
  legendSpan.textContent = 'Legend';
  railLegendBtn.appendChild(legendSpan);
  listen(railLegendBtn, 'click', (ev) => {
    ev.stopPropagation();
    if (disposed || isDisabled) return;
    onToggleLegend?.();
  });

  railEl.append(railLibBtn, railInspBtn, railLegendBtn);

  // Mount drawer immediately to the left of the far-right rail
  hostEl.append(drawerEl, railEl);

  function sync(state = {}) {
    if (disposed) return;
    const s = state && typeof state === 'object' ? state : {};
    isDisabled = Boolean(s.disabled);
    const isLive = Boolean(s.isLive);
    const requested = VALID_TABS.has(s.activeTab) ? s.activeTab : 'none';
    currentTab = isDisabled ? 'none' : requested;

    const isOpen = !isDisabled && currentTab !== 'none';
    const isLib = currentTab === 'lib';
    const isInsp = currentTab === 'insp';

    railEl.hidden = isDisabled;
    railEl.classList.toggle('is-disabled', isDisabled);
    railEl.classList.toggle('is-live', isLive);
    railEl.dataset.activeTab = currentTab;

    drawerEl.hidden = isDisabled;
    drawerEl.classList.toggle('is-open', isOpen);
    drawerEl.classList.toggle('is-disabled', isDisabled);
    drawerEl.classList.toggle('is-live', isLive);
    drawerEl.dataset.activeTab = currentTab;
    drawerEl.setAttribute('aria-hidden', isOpen ? 'false' : 'true');

    libPaneEl.hidden = !isLib;
    libPaneEl.classList.toggle('is-active', isLib);
    inspPaneEl.hidden = !isInsp;
    inspPaneEl.classList.toggle('is-active', isInsp);

    railLibBtn.classList.toggle('is-active', isLib);
    railLibBtn.setAttribute('aria-selected', isLib ? 'true' : 'false');
    railInspBtn.classList.toggle('is-active', isInsp);
    railInspBtn.setAttribute('aria-selected', isInsp ? 'true' : 'false');
    const isLegendOn = s.legendVisible !== false;
    railLegendBtn.classList.toggle('is-active', isLegendOn);
    railLegendBtn.setAttribute('aria-pressed', isLegendOn ? 'true' : 'false');

    hdrLibTab.classList.toggle('is-active', isLib);
    hdrLibTab.setAttribute('aria-selected', isLib ? 'true' : 'false');
    hdrInspTab.classList.toggle('is-active', isInsp);
    hdrInspTab.setAttribute('aria-selected', isInsp ? 'true' : 'false');
  }

  function getWidth() {
    if (disposed || isDisabled) return 0;
    const railRect = railEl.hidden ? null : railEl.getBoundingClientRect();
    const drawerRect =
      drawerEl.hidden || !drawerEl.classList.contains('is-open')
        ? null
        : drawerEl.getBoundingClientRect();
    const railW = railRect ? railRect.width : 0;
    const drawerW = drawerRect ? drawerRect.width : 0;
    return Math.round(railW + drawerW);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    while (listeners.length > 0) {
      const off = listeners.pop();
      try {
        off();
      } catch {
        // ignore listener cleanup errors
      }
    }
    restoreMountOrigin(libOrigin);
    restoreMountOrigin(inspOrigin);
    drawerEl.remove();
    railEl.remove();
  }

  return { sync, getWidth, dispose };
}
