// Pure Presentation Layer — Bottom-Center Floating Canvas Quick Tools Pill
// Zero external dependencies, zero business logic, zero unsafe innerHTML, zero emojis.

const SVG_NS = 'http://www.w3.org/2000/svg';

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
  svg.classList.add('ds-ws-pill-icon');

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
  undo: () =>
    createSvgIcon([
      { d: 'M3.5 6.5H10a3.5 3.5 0 1 1 0 7H7.5' },
      { d: 'M6 4L3.5 6.5L6 9' },
    ]),
  redo: () =>
    createSvgIcon([
      { d: 'M12.5 6.5H6a3.5 3.5 0 1 0 0 7h2.5' },
      { d: 'M10 4l2.5 2.5L10 9' },
    ]),
  pan: () =>
    createSvgIcon([
      { d: 'M8 2v12' },
      { d: 'M2 8h12' },
      { d: 'M6 4l2-2 2 2' },
      { d: 'M6 12l2 2 2-2' },
      { d: 'M4 6L2 8l2 2' },
      { d: 'M12 6l2 2-2 2' },
    ]),
  grid: () =>
    createSvgIcon([
      { tag: 'rect', x: 2.5, y: 2.5, width: 11, height: 11, rx: 1.2 },
      { d: 'M6.2 2.5v11' },
      { d: 'M9.8 2.5v11' },
      { d: 'M2.5 6.2h11' },
      { d: 'M2.5 9.8h11' },
    ]),
  snap: () =>
    createSvgIcon([
      { d: 'M4.5 3v5a3.5 3.5 0 0 0 7 0V3' },
      { d: 'M3.5 3h2.5' },
      { d: 'M10 3h2.5' },
      { d: 'M4.5 5.5h1.5' },
      { d: 'M10 5.5h1.5' },
    ]),
  zoomOut: () => createSvgIcon([{ d: 'M3.5 8h9' }]),
  zoomIn: () => createSvgIcon([{ d: 'M8 3.5v9' }, { d: 'M3.5 8h9' }]),
  fit: () =>
    createSvgIcon([
      { d: 'M2.5 6V3.5a1 1 0 0 1 1-1H6' },
      { d: 'M10 2.5h2.5a1 1 0 0 1 1 1V6' },
      { d: 'M13.5 10v2.5a1 1 0 0 1-1 1H10' },
      { d: 'M6 13.5H3.5a1 1 0 0 1-1-1V10' },
      { tag: 'rect', x: 5.5, y: 5.5, width: 5, height: 5, rx: 0.6 },
    ]),
};

/**
 * Mount a floating bottom-center quick tools pill inside `hostEl`.
 *
 * @param {HTMLElement|null} hostEl
 * @param {object} [ports]
 * @returns {{ sync: (state?: object) => void, dispose: () => void }}
 */
export function createFloatingCanvasPill(hostEl, ports = {}) {
  if (!hostEl || typeof document === 'undefined') {
    return {
      sync() {},
      dispose() {},
    };
  }

  const safePorts = ports && typeof ports === 'object' ? ports : {};
  const listeners = [];
  let disposed = false;

  const listen = (el, type, fn, options) => {
    el.addEventListener(type, fn, options);
    listeners.push(() => el.removeEventListener(type, fn, options));
  };

  const root = document.createElement('div');
  root.className = 'ds-ws-float-pill';
  root.setAttribute('role', 'toolbar');
  root.setAttribute('aria-label', 'Canvas Quick Tools');

  // Prevent canvas pan, selection clear, or zoom hijack when interacting with the pill
  const stopBubble = (ev) => {
    ev.stopPropagation();
  };
  listen(root, 'pointerdown', stopBubble);
  listen(root, 'mousedown', stopBubble);
  listen(root, 'click', stopBubble);
  listen(root, 'dblclick', stopBubble);
  listen(root, 'wheel', stopBubble, { passive: true });

  const makeButton = ({ action, title, ariaLabel, iconKey, toggle = false, text = '', onClick }) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ds-ws-pill-btn';
    btn.dataset.pillAction = action;
    btn.title = title;
    btn.setAttribute('aria-label', ariaLabel);
    if (toggle) {
      btn.setAttribute('aria-pressed', 'false');
    }
    if (iconKey && typeof ICONS[iconKey] === 'function') {
      btn.appendChild(ICONS[iconKey]());
    }
    if (text) {
      const span = document.createElement('span');
      span.className = 'ds-ws-pill-btn-text';
      span.textContent = text;
      btn.appendChild(span);
    }
    listen(btn, 'click', (ev) => {
      ev.stopPropagation();
      if (disposed || btn.disabled) return;
      onClick?.();
    });
    return btn;
  };

  const makeDivider = () => {
    const div = document.createElement('span');
    div.className = 'ds-ws-pill-divider';
    div.setAttribute('role', 'separator');
    div.setAttribute('aria-orientation', 'vertical');
    return div;
  };

  const undoBtn = makeButton({
    action: 'undo',
    title: 'Undo (Ctrl+Z)',
    ariaLabel: 'Undo',
    iconKey: 'undo',
    onClick: () => safePorts.onUndo?.(),
  });
  const redoBtn = makeButton({
    action: 'redo',
    title: 'Redo (Ctrl+Y)',
    ariaLabel: 'Redo',
    iconKey: 'redo',
    onClick: () => safePorts.onRedo?.(),
  });

  const panBtn = makeButton({
    action: 'pan',
    title: 'Pan Canvas (Space / Hand)',
    ariaLabel: 'Toggle Pan Mode',
    iconKey: 'pan',
    toggle: true,
    onClick: () => safePorts.onTogglePan?.(),
  });
  const gridBtn = makeButton({
    action: 'grid',
    title: 'Toggle Grid',
    ariaLabel: 'Toggle Grid',
    iconKey: 'grid',
    toggle: true,
    onClick: () => safePorts.onToggleGrid?.(),
  });
  const snapBtn = makeButton({
    action: 'snap',
    title: 'Toggle Snap to Grid',
    ariaLabel: 'Toggle Snap to Grid',
    iconKey: 'snap',
    toggle: true,
    onClick: () => safePorts.onToggleSnap?.(),
  });

  const zoomOutBtn = makeButton({
    action: 'zoom-out',
    title: 'Zoom Out (-)',
    ariaLabel: 'Zoom Out',
    iconKey: 'zoomOut',
    onClick: () => safePorts.onZoomOut?.(),
  });
  const zoomLabel = document.createElement('span');
  zoomLabel.className = 'ds-ws-pill-zoom';
  zoomLabel.textContent = '100%';
  const zoomInBtn = makeButton({
    action: 'zoom-in',
    title: 'Zoom In (+)',
    ariaLabel: 'Zoom In',
    iconKey: 'zoomIn',
    onClick: () => safePorts.onZoomIn?.(),
  });
  const fitBtn = makeButton({
    action: 'fit',
    title: 'Fit Canvas to Viewport',
    ariaLabel: 'Fit to Viewport',
    iconKey: 'fit',
    text: 'Fit',
    onClick: () => safePorts.onFit?.(),
  });

  root.append(
    undoBtn,
    redoBtn,
    makeDivider(),
    panBtn,
    gridBtn,
    snapBtn,
    makeDivider(),
    zoomOutBtn,
    zoomLabel,
    zoomInBtn,
    fitBtn
  );

  hostEl.appendChild(root);

  function sync(state = {}) {
    if (disposed) return;
    const s = state && typeof state === 'object' ? state : {};
    const visible = s.visible !== false;
    const isLive = Boolean(s.isLive);
    const canUndo = Boolean(s.canUndo) && !isLive;
    const canRedo = Boolean(s.canRedo) && !isLive;
    const panActive = Boolean(s.panActive);
    const gridActive = Boolean(s.gridActive);
    const snapActive = Boolean(s.snapActive) && !isLive;
    const rawZoom = Number(s.zoomPct);
    const zoomPct = Number.isFinite(rawZoom) && rawZoom > 0 ? Math.round(rawZoom) : 100;

    root.hidden = !visible;
    root.classList.toggle('is-hidden', !visible);
    root.classList.toggle('is-live', isLive);

    undoBtn.disabled = !canUndo;
    redoBtn.disabled = !canRedo;
    snapBtn.disabled = isLive;

    panBtn.classList.toggle('is-active', panActive);
    panBtn.setAttribute('aria-pressed', panActive ? 'true' : 'false');

    gridBtn.classList.toggle('is-active', gridActive);
    gridBtn.setAttribute('aria-pressed', gridActive ? 'true' : 'false');

    snapBtn.classList.toggle('is-active', snapActive);
    snapBtn.setAttribute('aria-pressed', snapActive ? 'true' : 'false');

    zoomLabel.textContent = `${zoomPct}%`;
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
    root.remove();
  }

  return { sync, dispose };
}
