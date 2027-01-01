// Pure Presentation Layer — Floating Non-Intrusive Status & Line Legend Box
// Shared identically across 2D Canvas, 3D Viewport, Split 2D+3D, All Zones, Client Preview,
// and Standalone .zip / .exe Operator Runtime.
// Zero business logic, zero unsafe innerHTML, zero emojis, zero external dependencies.

import { getDesignLegendModel } from '../../domain/legendModel.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function createSwatchSvg(item) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 12');
  svg.setAttribute('width', '24');
  svg.setAttribute('height', '12');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('ds-legend-swatch');

  if (item.kind === 'dot' || item.kind === 'dot-pulse') {
    const circle = document.createElementNS(SVG_NS, 'circle');
    circle.setAttribute('cx', '12');
    circle.setAttribute('cy', '6');
    circle.setAttribute('r', '4.2');
    circle.setAttribute('fill', item.color);
    if (item.kind === 'dot-pulse') {
      circle.classList.add('ds-legend-pulse');
    }
    svg.appendChild(circle);
  } else if (
    item.kind === 'border-solid' ||
    item.kind === 'border-dashed' ||
    item.kind === 'border-dotted'
  ) {
    const rect = document.createElementNS(SVG_NS, 'rect');
    rect.setAttribute('x', '2');
    rect.setAttribute('y', '1.5');
    rect.setAttribute('width', '20');
    rect.setAttribute('height', '9');
    rect.setAttribute('rx', '4.5');
    rect.setAttribute('fill', 'none');
    rect.setAttribute('stroke', item.color);
    rect.setAttribute('stroke-width', '1.8');
    if (item.dash) {
      rect.setAttribute('stroke-dasharray', item.dash);
    }
    svg.appendChild(rect);
  } else {
    const line = document.createElementNS(SVG_NS, 'line');
    line.setAttribute('x1', '1.5');
    line.setAttribute('y1', '6');
    line.setAttribute('x2', '22.5');
    line.setAttribute('y2', '6');
    line.setAttribute('stroke', item.color);
    line.setAttribute('stroke-width', '2.4');
    line.setAttribute('stroke-linecap', 'round');
    if (item.dash) {
      line.setAttribute('stroke-dasharray', item.dash);
    }
    svg.appendChild(line);
  }
  return svg;
}

/**
 * Mount a compact floating Legend box inside `hostEl` (typically `.ds-stage`) so it floats
 * cleanly over 2D, 3D, Split, and all Zone views without shifting or obstructing the layout.
 *
 * @param {HTMLElement|null} hostEl
 * @param {{ onClose?: () => void }} [options]
 * @returns {{ sync: (state?: object) => void, dispose: () => void }}
 */
export function createLegendOverlay(hostEl, { onClose } = {}) {
  if (!hostEl || typeof document === 'undefined') {
    return { sync() {}, dispose() {} };
  }

  let disposed = false;
  let lastRenderKey = '';

  const root = document.createElement('aside');
  root.className = 'ds-legend-box';
  root.setAttribute('role', 'region');
  root.setAttribute('aria-label', 'SCADA Status and Line Legend');
  root.hidden = false;

  const stopBubble = (ev) => ev.stopPropagation();
  root.addEventListener('pointerdown', stopBubble);
  root.addEventListener('mousedown', stopBubble);
  root.addEventListener('click', stopBubble);
  root.addEventListener('wheel', stopBubble, { passive: true });

  const header = document.createElement('div');
  header.className = 'ds-legend-head';

  const titleWrap = document.createElement('div');
  titleWrap.className = 'ds-legend-title-wrap';

  const titleEl = document.createElement('span');
  titleEl.className = 'ds-legend-title';
  titleEl.textContent = 'Legend';

  const profBadge = document.createElement('span');
  profBadge.className = 'ds-legend-prof';

  titleWrap.append(titleEl, profBadge);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'ds-legend-close';
  closeBtn.title = 'Hide Legend';
  closeBtn.setAttribute('aria-label', 'Hide Legend');
  closeBtn.textContent = '×';
  closeBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    if (!disposed) onClose?.();
  });

  header.append(titleWrap, closeBtn);

  const body = document.createElement('div');
  body.className = 'ds-legend-body';

  root.append(header, body);
  hostEl.appendChild(root);

  function renderContent(isaProfile, isLight) {
    const key = `${isaProfile}:${isLight ? 'L' : 'D'}`;
    if (key === lastRenderKey) return;
    lastRenderKey = key;

    const model = getDesignLegendModel({ isaProfile, isLight });
    profBadge.textContent = model.profileLabel;
    body.replaceChildren();

    for (const sec of model.sections) {
      const secEl = document.createElement('div');
      secEl.className = 'ds-legend-sec';

      const secTitle = document.createElement('div');
      secTitle.className = 'ds-legend-sec-title';
      secTitle.textContent = sec.title;
      secEl.appendChild(secTitle);

      const listEl = document.createElement('div');
      listEl.className = sec.id === 'lines' ? 'ds-legend-grid' : 'ds-legend-list';

      for (const item of sec.items) {
        const row = document.createElement('div');
        row.className = 'ds-legend-item';
        row.appendChild(createSwatchSvg(item));

        const lbl = document.createElement('span');
        lbl.className = 'ds-legend-lbl';
        lbl.textContent = item.label;
        row.appendChild(lbl);

        listEl.appendChild(row);
      }

      secEl.appendChild(listEl);
      body.appendChild(secEl);
    }
  }

  function sync(state = {}) {
    if (disposed) return;
    const s = state && typeof state === 'object' ? state : {};
    const visible = s.visible !== false;
    const isaProfile = s.isaProfile || 'isa101_high_perf';
    const isLight = Boolean(s.isLight);

    root.hidden = !visible;
    root.classList.toggle('is-visible', visible);
    if (visible) {
      renderContent(isaProfile, isLight);
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    root.remove();
  }

  return { sync, dispose };
}
