// Pure Presentation Layer — ISA-101 Client Runtime Preview Header Strip
// Zero external dependencies, zero business logic, zero unsafe innerHTML, zero emojis.

const SVG_NS = 'http://www.w3.org/2000/svg';

function createSvgIcon(paths, { viewBox = '0 0 16 16', size = 13 } = {}) {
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
  critical: () =>
    createSvgIcon([
      { tag: 'circle', cx: 8, cy: 8, r: 6 },
      { d: 'M8 5v3.5' },
      { d: 'M8 11h.01' },
    ]),
  warning: () =>
    createSvgIcon([
      { d: 'M8 2.4L14 13H2L8 2.4z' },
      { d: 'M8 6.4v3' },
      { d: 'M8 11.4h.01' },
    ]),
  normal: () =>
    createSvgIcon([
      { tag: 'circle', cx: 8, cy: 8, r: 6 },
      { d: 'M5.5 8.2l1.7 1.7 3.3-3.5' },
    ]),
  exit: () =>
    createSvgIcon([
      { d: 'M10 3.5h2.5a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H10' },
      { d: 'M7 5.5L4.5 8L7 10.5' },
      { d: 'M4.5 8H11' },
    ]),
};

function normalizeSseStatus(raw) {
  const val = String(raw || '').trim().toLowerCase();
  if (val === 'connected' || val === 'open' || val === 'online' || val === 'live') {
    return { key: 'connected', label: 'Connected' };
  }
  if (val === 'connecting' || val === 'reconnecting' || val === 'pending') {
    return { key: 'connecting', label: 'Connecting' };
  }
  return { key: 'offline', label: 'Offline' };
}

function normalizeAlarmCounts(summary) {
  const src = summary && typeof summary === 'object' ? summary : {};
  const critical = Math.max(0, Math.floor(Number(src.critical) || 0));
  const warning = Math.max(0, Math.floor(Number(src.warning) || 0));
  return { critical, warning };
}

/**
 * Mount the ISA-101 Client Runtime Preview Header Strip at the top of `hostEl`.
 * Visible ONLY when `sync({ visible: true, ... })` is called.
 *
 * @param {HTMLElement|null} hostEl
 * @param {object} [ports]
 * @returns {{ sync: (state?: object) => void, dispose: () => void }}
 */
export function createClientPreviewOverlay(hostEl, ports = {}) {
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

  const barEl = document.createElement('header');
  barEl.className = 'ds-ws-client-bar';
  barEl.setAttribute('role', 'region');
  barEl.setAttribute('aria-label', 'Client Runtime Preview Header');
  barEl.hidden = true;

  const stopBubble = (ev) => {
    ev.stopPropagation();
  };
  listen(barEl, 'pointerdown', stopBubble);
  listen(barEl, 'mousedown', stopBubble);
  listen(barEl, 'click', stopBubble);

  // Left: Alarm Summary Pills
  const leftEl = document.createElement('div');
  leftEl.className = 'ds-ws-client-bar-left';
  leftEl.setAttribute('aria-live', 'polite');

  // Center: Clickable Zone Navigation Tabs
  const centerEl = document.createElement('nav');
  centerEl.className = 'ds-ws-client-bar-center';
  centerEl.setAttribute('role', 'tablist');
  centerEl.setAttribute('aria-label', 'Plant Zone Navigation');

  listen(centerEl, 'click', (ev) => {
    if (disposed) return;
    const btn = ev.target?.closest?.('button[data-zone-id]');
    if (!btn) return;
    ev.stopPropagation();
    const zoneId = btn.dataset.zoneId || 'main';
    safePorts.onSelectZone?.(zoneId);
  });

  // Right: Resolution Badge + SSE Dot + Exit Preview
  const rightEl = document.createElement('div');
  rightEl.className = 'ds-ws-client-bar-right';

  const resBadgeEl = document.createElement('span');
  resBadgeEl.className = 'ds-ws-client-res-badge';
  resBadgeEl.textContent = '1920 \u00d7 1080 \u00b7 16:9';

  const sseEl = document.createElement('span');
  sseEl.className = 'ds-ws-client-sse is-offline';
  const sseDotEl = document.createElement('span');
  sseDotEl.className = 'ds-ws-client-sse-dot';
  sseDotEl.setAttribute('aria-hidden', 'true');
  const sseLabelEl = document.createElement('span');
  sseLabelEl.className = 'ds-ws-client-sse-label';
  sseLabelEl.textContent = 'Offline';
  sseEl.append(sseDotEl, sseLabelEl);

  const exitBtn = document.createElement('button');
  exitBtn.type = 'button';
  exitBtn.className = 'ds-ws-client-exit-btn';
  exitBtn.setAttribute('aria-label', 'Exit Client Preview');
  exitBtn.appendChild(ICONS.exit());
  const exitText = document.createElement('span');
  exitText.textContent = 'Exit Preview';
  exitBtn.appendChild(exitText);
  listen(exitBtn, 'click', (ev) => {
    ev.stopPropagation();
    if (disposed) return;
    safePorts.onExitPreview?.();
  });

  rightEl.append(resBadgeEl, sseEl, exitBtn);
  barEl.append(leftEl, centerEl, rightEl);

  // Prepend at the top of hostEl so it anchors cleanly above the stage content
  if (hostEl.firstChild) {
    hostEl.insertBefore(barEl, hostEl.firstChild);
  } else {
    hostEl.appendChild(barEl);
  }

  let lastAlarmSig = '';
  let lastZonesSig = '';

  function renderAlarms(alarmSummary) {
    const { critical, warning } = normalizeAlarmCounts(alarmSummary);
    const sig = `${critical}:${warning}`;
    if (sig === lastAlarmSig) return;
    lastAlarmSig = sig;
    leftEl.replaceChildren();

    if (critical > 0) {
      const pill = document.createElement('span');
      pill.className = 'ds-ws-client-alarm-pill is-critical';
      pill.appendChild(ICONS.critical());
      const lbl = document.createElement('span');
      lbl.textContent = `${critical} Critical`;
      pill.appendChild(lbl);
      leftEl.appendChild(pill);
    }

    if (warning > 0) {
      const pill = document.createElement('span');
      pill.className = 'ds-ws-client-alarm-pill is-warning';
      pill.appendChild(ICONS.warning());
      const lbl = document.createElement('span');
      lbl.textContent = `${warning} Warning`;
      pill.appendChild(lbl);
      leftEl.appendChild(pill);
    }

    if (critical === 0 && warning === 0) {
      const pill = document.createElement('span');
      pill.className = 'ds-ws-client-alarm-pill is-normal';
      pill.appendChild(ICONS.normal());
      const lbl = document.createElement('span');
      lbl.textContent = 'All Normal \u00b7 ISA-101';
      pill.appendChild(lbl);
      leftEl.appendChild(pill);
    }
  }

  function renderZones(zones, activeZoneId) {
    const list = Array.isArray(zones) ? zones : [];
    const normalizedActive =
      activeZoneId !== undefined && activeZoneId !== null && String(activeZoneId).trim() !== ''
        ? String(activeZoneId).trim()
        : 'main';

    const hasOverview = list.some((z) => {
      const id = String(z?.id ?? '').trim().toLowerCase();
      return id === 'main' || id === 'overview';
    });

    const entries = hasOverview
      ? list
      : [
          {
            id: 'main',
            name: 'Overview',
            active: normalizedActive === 'main',
            hasAlarm: false,
          },
          ...list,
        ];

    const zonesSig = entries
      .map((item) => {
        if (!item || typeof item !== 'object') return '';
        const id = String(item.id ?? 'main').trim() || 'main';
        const name = String(item.name || (id === 'main' ? 'Overview' : id));
        const isActive = typeof item.active === 'boolean' ? item.active : id === normalizedActive;
        return `${id}\u001f${name}\u001f${isActive ? 1 : 0}\u001f${item.hasAlarm ? 1 : 0}`;
      })
      .join('\u001e');
    if (zonesSig === lastZonesSig) return;
    lastZonesSig = zonesSig;

    const frag = document.createDocumentFragment();
    for (const item of entries) {
      if (!item || typeof item !== 'object') continue;
      const id = String(item.id ?? 'main').trim() || 'main';
      const name = String(item.name || (id === 'main' ? 'Overview' : id));
      const isActive =
        typeof item.active === 'boolean' ? item.active : id === normalizedActive;
      const hasAlarm = Boolean(item.hasAlarm);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ds-ws-client-zone-tab';
      if (isActive) btn.classList.add('is-active');
      if (hasAlarm) btn.classList.add('has-alarm');
      btn.dataset.zoneId = id;
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', isActive ? 'true' : 'false');

      const nameEl = document.createElement('span');
      nameEl.className = 'ds-ws-client-zone-name';
      nameEl.textContent = name;
      btn.appendChild(nameEl);

      if (hasAlarm) {
        const dot = document.createElement('span');
        dot.className = 'ds-ws-client-zone-alarm-dot';
        dot.setAttribute('aria-label', 'Active alarm');
        btn.appendChild(dot);
      }

      frag.appendChild(btn);
    }
    centerEl.replaceChildren(frag);
  }

  function sync(state = {}) {
    if (disposed) return;
    const s = state && typeof state === 'object' ? state : {};
    const visible = Boolean(s.visible);

    barEl.hidden = !visible;
    barEl.classList.toggle('is-visible', visible);
    if (!visible) return;

    renderAlarms(s.alarmSummary);
    renderZones(s.zones, s.activeZoneId);

    const profileLabel =
      typeof s.displayProfileLabel === 'string' && s.displayProfileLabel.trim()
        ? s.displayProfileLabel.trim()
        : '1920 \u00d7 1080 \u00b7 16:9';
    resBadgeEl.textContent = profileLabel;

    const sse = normalizeSseStatus(s.sseStatus);
    sseEl.className = `ds-ws-client-sse is-${sse.key}`;
    sseLabelEl.textContent = sse.label;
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
    barEl.remove();
  }

  return { sync, dispose };
}
