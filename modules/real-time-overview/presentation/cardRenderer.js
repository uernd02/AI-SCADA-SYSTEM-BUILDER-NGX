// Frontend Presentation Layer renderer for Real-Time Overview SCADA live cards.
// STRICTLY PRESENTATION: zero fetch/network calls, zero business logic, zero cross-module imports.
// Uses keyed in-place DOM patching so live 1s/2s polling never breaks animations, scroll,
// or operator focus while typing inline ISA-18.2 alarm acknowledgment comments.

import {
  buildPaginationModel,
  formatCardAlarmMessage,
  formatTagValue,
  formatTimestamp24h,
} from '../domain/cardDomain.js';

/**
 * Escape untrusted text for safe HTML interpolation.
 *
 * @param {unknown} value
 * @returns {string}
 */
function escHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Crisp ISA-101 subtle inline SVG icon for non-level industrial tag kinds.
 *
 * @param {string} kind
 * @returns {string}
 */
function kindIconSvg(kind) {
  switch (kind) {
    case 'pressure':
      return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="9"/>
        <path d="M12 12l4-4"/>
        <circle cx="12" cy="12" r="1.4" fill="currentColor"/>
        <path d="M6.5 16.5h11"/>
      </svg>`;
    case 'temperature':
      return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M14 14.76V5a2 2 0 1 0-4 0v9.76a4 4 0 1 0 4 0z"/>
        <circle cx="12" cy="17" r="1.6" fill="currentColor"/>
      </svg>`;
    case 'valve':
      return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <polygon points="3,8 12,13 3,18"/>
        <polygon points="21,8 12,13 21,18"/>
        <line x1="12" y1="13" x2="12" y2="5"/>
        <line x1="8" y1="5" x2="16" y2="5"/>
      </svg>`;
    case 'vibration':
      return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <polyline points="2,12 6,12 8,5 11,19 14,8 16,15 18,12 22,12"/>
      </svg>`;
    case 'power':
      return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <polygon points="13,2 4,14 12,14 11,22 20,10 12,10"/>
      </svg>`;
    case 'boolean':
      return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="3" y="7" width="18" height="10" rx="5"/>
        <circle cx="16" cy="12" r="3" fill="currentColor"/>
      </svg>`;
    default:
      return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="3" y="4" width="18" height="16" rx="2"/>
        <polyline points="6,15 10,11 13,13 18,8"/>
      </svg>`;
  }
}

/**
 * Alarm bell SVG icon (ringing or acked).
 *
 * @param {'ringing' | 'acked'} state
 * @returns {string}
 */
function bellIconSvg(state) {
  if (state === 'acked') {
    return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/>
      <path d="M13.73 21a2 2 0 0 1-3.46 0"/>
      <polyline points="9,12 11,14 15,10"/>
    </svg>`;
  }
  return `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/>
    <path d="M13.73 21a2 2 0 0 1-3.46 0" fill="none"/>
  </svg>`;
}

/**
 * Compute root CSS class string for a SCADA telemetry card from its alarm presentation model.
 *
 * @param {any} card
 * @returns {string}
 */
function resolveCardRootClass(card) {
  const classes = ['rto-card'];
  const pres = card?.alarmPres;
  if (pres?.mode === 'TRIGGERED_UNACK') {
    if (pres.severity === 'critical') {
      classes.push('rto-card--alarm-unack-crit');
    } else if (pres.severity === 'high') {
      classes.push('rto-card--alarm-unack-high');
    } else if (pres.severity === 'medium') {
      classes.push('rto-card--alarm-unack-medium');
    } else {
      classes.push('rto-card--alarm-unack-low');
    }
  } else if (pres?.mode === 'HIGH_ACKED_UNSAFE') {
    classes.push('rto-card--alarm-acked-high');
  } else if (pres?.tier === 1 || card?.pinned) {
    classes.push('rto-card--fav');
  }

  if (pres?.tone === 'offline') {
    classes.push('rto-card--offline');
  }
  return classes.join(' ');
}

/**
 * Format compact numeric tick label for graduated level scale.
 *
 * @param {number} val
 * @returns {string}
 */
function formatTickLabel(val) {
  if (!Number.isFinite(val)) return '';
  if (Math.abs(val) >= 1000) return `${Math.round(val)}`;
  return Number(val.toFixed(1)).toString();
}

/**
 * Create the Real-Time Overview presentation renderer bound to `pane`.
 *
 * @param {HTMLElement} pane
 * @param {{
 *   ctx?: Record<string, any>,
 *   onAction?: (action: Record<string, any>) => any,
 * }} [options]
 */
export function createOverviewRenderer(pane, { ctx = {}, onAction = () => {} } = {}) {
  const dispatch = typeof onAction === 'function' ? onAction : () => {};
  const canOpenComm = typeof ctx?.openCommView === 'function';

  const root = document.createElement('div');
  root.className = 'rto-root';
  root.innerHTML = `
    <div class="view-header">
      <div>
        <div class="view-title">
          <span data-rto-proj-name>${escHtml(ctx?.projectName || ctx?.projectId || 'Active Project')}</span>
          <span class="chip ok rto-live-chip" data-rto-live-chip><span class="sdot ok rto-live-dot"></span>LIVE</span>
          <span class="rto-alarm-pill rto-alarm-pill--ok" data-rto-alarm-summary-pill hidden>0 ACTIVE ALARMS</span>
        </div>
        <div class="view-sub" data-rto-sub>High-scale real-time device health, live tag telemetry, alarm triage, and safety-bounded write control</div>
      </div>${
        canOpenComm
          ? `
      <div class="rto-actions">
        <button type="button" class="btn primary" data-rto-comm>Open Communication &amp; Tags</button>
      </div>`
          : ''
      }
    </div>

    <div class="rto-banner-err" data-rto-error></div>

    <div class="rto-kpi-grid" data-rto-kpis>
      <div class="kpi-card">
        <div class="kpi-label"><span>Devices Online</span></div>
        <div class="kpi-value num">—</div>
        <div class="kpi-meta">Waiting for snapshot…</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label"><span>Live Tags Good</span></div>
        <div class="kpi-value num">—</div>
        <div class="kpi-meta">—</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label"><span>Unhealthy / Active Alarms</span></div>
        <div class="kpi-value num">—</div>
        <div class="kpi-meta">—</div>
      </div>
    </div>

    <section class="panel">
      <div class="panel-head">
        <span class="pane-title">Live Tag Overview</span>
        <div class="rto-head-pills">
          <span class="chip cyan" data-rto-tag-range>Showing 0–0 of 0 tags</span>
        </div>
      </div>
      <div class="rto-toolbar">
        <input type="search" class="input rto-search" placeholder="Search exact tag, device, address, unit…" data-rto-search />
        <select class="tb-select rto-filter-select" data-rto-dev-filter aria-label="Filter by device">
          <option value="">All Devices</option>
        </select>
        <select class="tb-select rto-filter-select" data-rto-qual-filter aria-label="Filter by quality">
          <option value="">All Qualities</option>
          <option value="GOOD">GOOD</option>
          <option value="STALE">STALE</option>
          <option value="BAD">BAD</option>
          <option value="DISCONNECTED">DISCONNECTED</option>
          <option value="UNHEALTHY">UNHEALTHY (All Non-Good)</option>
        </select>
        <select class="tb-select rto-filter-select" data-rto-alarm-filter aria-label="Filter by alarm priority">
          <option value="">All Tags</option>
          <option value="active">Active Alarms Only</option>
          <option value="unack">Unacknowledged</option>
          <option value="high">High / Critical</option>
          <option value="medium">Medium</option>
          <option value="low">Low</option>
        </select>
        <button type="button" class="btn sm" data-rto-pinned-toggle title="Show only favorite watch tags">★ Favorites Only</button>
        <select class="tb-select rto-limit-select" data-rto-limit aria-label="Cards per page">
          <option value="12">12 / pg</option>
          <option value="24" selected>24 / pg</option>
          <option value="48">48 / pg</option>
          <option value="50">50 / pg</option>
          <option value="100">100 / pg</option>
        </select>
      </div>
      <div class="rto-card-grid" data-rto-card-grid>
        <div class="rto-empty">Loading live telemetry cards…</div>
      </div>
      <div class="rto-pager">
        <span data-rto-pager-info>Showing 0–0 of 0 tags</span>
        <div class="rto-pager-btns">
          <button type="button" class="btn sm" data-rto-prev disabled>Prev</button>
          <span class="rto-page-nums" data-rto-page-nums></span>
          <button type="button" class="btn sm" data-rto-next disabled>Next</button>
        </div>
      </div>
    </section>
  `;
  pane.appendChild(root);

  const refs = {
    projName: root.querySelector('[data-rto-proj-name]'),
    liveChip: root.querySelector('[data-rto-live-chip]'),
    alarmPill: root.querySelector('[data-rto-alarm-summary-pill]'),
    sub: root.querySelector('[data-rto-sub]'),
    errBanner: root.querySelector('[data-rto-error]'),
    kpis: root.querySelector('[data-rto-kpis]'),
    tagRange: root.querySelector('[data-rto-tag-range]'),
    cardGrid: root.querySelector('[data-rto-card-grid]'),
    search: root.querySelector('[data-rto-search]'),
    devFilter: root.querySelector('[data-rto-dev-filter]'),
    qualFilter: root.querySelector('[data-rto-qual-filter]'),
    alarmFilter: root.querySelector('[data-rto-alarm-filter]'),
    pinnedToggle: root.querySelector('[data-rto-pinned-toggle]'),
    limitSelect: root.querySelector('[data-rto-limit]'),
    pagerInfo: root.querySelector('[data-rto-pager-info]'),
    pageNums: root.querySelector('[data-rto-page-nums]'),
    prevBtn: root.querySelector('[data-rto-prev]'),
    nextBtn: root.querySelector('[data-rto-next]'),
    commBtn: root.querySelector('[data-rto-comm]'),
  };

  /**
   * Keyed DOM card registry: Map<tagName, CardRecord>
   * Preserves DOM identity across live 1s/2s poll ticks.
   */
  const cardNodes = new Map();
  let emptyEl = refs.cardGrid.querySelector('.rto-empty');
  let lastPage = 1;
  let lastTotalPages = 1;
  let modalEl = null;
  let modalKeyHandler = null;
  let modalCloseTimer = null;

  /**
   * Synchronize a `<select>` element's option list only when options change.
   *
   * @param {HTMLSelectElement} selectEl
   * @param {Array<{ value: string, label: string }>} items
   * @param {string} currentValue
   * @param {string} defaultLabel
   */
  function syncSelectOptions(selectEl, items, currentValue, defaultLabel) {
    const sig = items.map((i) => `${i.value}:${i.label}`).join('|');
    if (selectEl.dataset.optSig === sig) {
      if (selectEl.value !== currentValue) selectEl.value = currentValue;
      return;
    }
    selectEl.dataset.optSig = sig;
    const opts = [`<option value="">${escHtml(defaultLabel)}</option>`];
    for (let i = 0; i < items.length; i++) {
      opts.push(`<option value="${escHtml(items[i].value)}">${escHtml(items[i].label)}</option>`);
    }
    selectEl.innerHTML = opts.join('');
    selectEl.value = currentValue;
  }

  /**
   * Build a fresh keyed DOM card element and cache all sub-element references.
   *
   * @param {any} card
   */
  function createCardRecord(card) {
    const el = document.createElement('article');
    el.className = 'rto-card';
    el.dataset.rtoCardTag = card.tag;

    el.innerHTML = `
      <header class="rto-card-head">
        <div class="rto-card-ident">
          <div class="rto-card-tag-row">
            <span class="rto-card-tag" data-c-tag></span>
          </div>
          <div class="rto-card-sub" data-c-sub></div>
        </div>
        <div class="rto-card-head-right">
          <span class="rto-bell" data-c-bell hidden></span>
          <span class="rto-badge" data-c-badge></span>
          <button type="button" class="rto-pin-btn" data-rto-pin="${escHtml(card.tag)}" data-rto-pinned="0" title="Add to favorites">☆</button>
        </div>
      </header>

      <div class="rto-card-body">
        <div class="rto-card-metric">
          <div class="rto-val-line">
            <span class="rto-live-val" data-c-val>—</span>
            <span class="rto-unit" data-c-unit></span>
            <span class="rto-trend-arrow" data-c-trend hidden></span>
          </div>
          <div class="rto-alarm-msg" data-c-alarm-msg hidden></div>
          <div class="rto-meta-row">
            <span class="rto-proto-tag" data-c-proto></span>
            <span class="rto-addr-text" data-c-addr></span>
          </div>
        </div>
        <div class="rto-card-visual" data-c-visual></div>
      </div>

      <div class="rto-ack-box" data-rto-ack-box hidden>
        <div class="rto-ack-bar" data-c-ack-bar>
          <input
            type="text"
            class="input rto-ack-input"
            data-rto-ack-input="${escHtml(card.tag)}"
            placeholder="Enter ack note…"
            maxlength="500"
            aria-label="Alarm acknowledgment comment"
          />
          <button type="button" class="btn sm rto-ack-btn" data-rto-ack-submit="${escHtml(card.tag)}">✓ Ack &amp; Submit</button>
        </div>
        <div class="rto-ack-err" data-c-ack-err hidden></div>
        <div class="rto-ack-hint" data-c-ack-hint></div>
      </div>

      <footer class="rto-card-footer">
        <div class="rto-spark-wrap">
          <svg class="rto-spark-svg" viewBox="0 0 160 28" preserveAspectRatio="none" data-c-spark-svg aria-hidden="true">
            <line class="rto-spark-empty" x1="2" y1="14" x2="158" y2="14" data-c-spark-empty />
            <polygon class="rto-spark-area" points="" data-c-spark-area />
            <polyline class="rto-spark-line" points="" data-c-spark-line />
            <circle class="rto-spark-dot" cx="0" cy="0" r="2.2" data-c-spark-dot />
          </svg>
        </div>
        <div class="rto-footer-right">
          <span class="rto-card-ts" data-c-ts>—</span>
          <span data-c-ctrl></span>
        </div>
      </footer>
    `;

    const cRefs = {
      tag: el.querySelector('[data-c-tag]'),
      sub: el.querySelector('[data-c-sub]'),
      bell: el.querySelector('[data-c-bell]'),
      badge: el.querySelector('[data-c-badge]'),
      pinBtn: el.querySelector('[data-rto-pin]'),
      val: el.querySelector('[data-c-val]'),
      unit: el.querySelector('[data-c-unit]'),
      trend: el.querySelector('[data-c-trend]'),
      alarmMsg: el.querySelector('[data-c-alarm-msg]'),
      proto: el.querySelector('[data-c-proto]'),
      addr: el.querySelector('[data-c-addr]'),
      visual: el.querySelector('[data-c-visual]'),
      ackBox: el.querySelector('[data-rto-ack-box]'),
      ackBar: el.querySelector('[data-c-ack-bar]'),
      ackInput: el.querySelector('[data-rto-ack-input]'),
      ackBtn: el.querySelector('[data-rto-ack-submit]'),
      ackErr: el.querySelector('[data-c-ack-err]'),
      ackHint: el.querySelector('[data-c-ack-hint]'),
      sparkSvg: el.querySelector('[data-c-spark-svg]'),
      sparkEmpty: el.querySelector('[data-c-spark-empty]'),
      sparkArea: el.querySelector('[data-c-spark-area]'),
      sparkLine: el.querySelector('[data-c-spark-line]'),
      sparkDot: el.querySelector('[data-c-spark-dot]'),
      ts: el.querySelector('[data-c-ts]'),
      ctrl: el.querySelector('[data-c-ctrl]'),
    };

    cRefs.tag.textContent = card.tag;
    cRefs.tag.title = card.tag;

    return {
      el,
      refs: cRefs,
      visualMode: '',
      visualSig: '',
      levelRefs: null,
      bellSig: '',
      ctrlSig: '',
    };
  }

  /**
   * Ensure the vertical graduated level scale widget is mounted in `rec.refs.visual`
   * and patch its fill height, zone tone, ticks, and threshold markers in place.
   *
   * @param {any} rec
   * @param {any} levelScale
   */
  function patchLevelVisual(rec, levelScale) {
    if (rec.visualMode !== 'level') {
      rec.visualMode = 'level';
      rec.visualSig = '';
      rec.refs.visual.innerHTML = `
        <div class="rto-level-widget" data-lv-root>
          <div class="rto-level-track">
            <div class="rto-level-fill" data-lv-fill></div>
            <div class="rto-level-graduation"></div>
            <div class="rto-level-markers" data-lv-markers></div>
          </div>
          <div class="rto-level-ticks">
            <span data-lv-t0></span>
            <span data-lv-t2></span>
            <span data-lv-t4></span>
          </div>
        </div>
      `;
      rec.levelRefs = {
        root: rec.refs.visual.querySelector('[data-lv-root]'),
        fill: rec.refs.visual.querySelector('[data-lv-fill]'),
        markers: rec.refs.visual.querySelector('[data-lv-markers]'),
        t0: rec.refs.visual.querySelector('[data-lv-t0]'),
        t2: rec.refs.visual.querySelector('[data-lv-t2]'),
        t4: rec.refs.visual.querySelector('[data-lv-t4]'),
      };
    }

    const lv = rec.levelRefs;
    const pct = Number.isFinite(levelScale.percent) ? levelScale.percent : 0;
    const nextFillHeight = `${pct}%`;
    if (lv.fill.style.height !== nextFillHeight) {
      lv.fill.style.height = nextFillHeight;
    }

    const nextFillClass = `rto-level-fill rto-level-fill--${levelScale.zoneTone || 'ok'}`;
    if (lv.fill.className !== nextFillClass) {
      lv.fill.className = nextFillClass;
    }

    lv.root.title = `Level ${pct}% (${levelScale.min}–${levelScale.max}${levelScale.unit ? ` ${levelScale.unit}` : ''})`;

    const ticks = Array.isArray(levelScale.ticks) ? levelScale.ticks : [];
    const m = levelScale.markers || {};
    const metaSig = `${ticks[0]}|${ticks[2]}|${ticks[4]}|${m.highCritPct}|${m.highWarnPct}|${m.lowWarnPct}|${m.lowCritPct}`;
    if (rec.visualSig !== metaSig) {
      rec.visualSig = metaSig;
      lv.t0.textContent = formatTickLabel(ticks[0]);
      lv.t2.textContent = formatTickLabel(ticks[2]);
      lv.t4.textContent = formatTickLabel(ticks[4]);

      const markerParts = [];
      if (m.highCritPct !== null && m.highCritPct !== undefined) {
        markerParts.push(`<span class="rto-level-marker rto-level-marker--crit" style="bottom:${m.highCritPct}%;" title="High Critical"></span>`);
      }
      if (m.highWarnPct !== null && m.highWarnPct !== undefined) {
        markerParts.push(`<span class="rto-level-marker rto-level-marker--warn" style="bottom:${m.highWarnPct}%;" title="High Warning"></span>`);
      }
      if (m.lowWarnPct !== null && m.lowWarnPct !== undefined) {
        markerParts.push(`<span class="rto-level-marker rto-level-marker--warn" style="bottom:${m.lowWarnPct}%;" title="Low Warning"></span>`);
      }
      if (m.lowCritPct !== null && m.lowCritPct !== undefined) {
        markerParts.push(`<span class="rto-level-marker rto-level-marker--crit" style="bottom:${m.lowCritPct}%;" title="Low Critical"></span>`);
      }
      lv.markers.innerHTML = markerParts.join('');
    }
  }

  /**
   * Ensure subtle non-level industrial kind icon is mounted and toned in place.
   *
   * @param {any} rec
   * @param {string} kind
   * @param {string} tone
   */
  function patchKindIconVisual(rec, kind, tone) {
    const sig = `${kind}|${tone}`;
    if (rec.visualMode === 'icon' && rec.visualSig === sig) return;
    rec.visualMode = 'icon';
    rec.visualSig = sig;
    rec.levelRefs = null;
    rec.refs.visual.innerHTML = `<div class="rto-kind-icon rto-kind-icon--${escHtml(tone)}" title="${escHtml(kind)}">${kindIconSvg(kind)}</div>`;
  }

  /**
   * Patch an existing keyed card DOM record IN PLACE without breaking animations or input focus.
   *
   * @param {any} rec
   * @param {any} card
   * @param {boolean} [canOperate=true]
   */
  function patchCardRecord(rec, card, canOperate = true) {
    const c = rec.refs;
    const pres = card.alarmPres || {
      tier: 2,
      mode: 'NORMAL',
      isBlinking: false,
      showAckForm: false,
      severity: null,
      tone: 'offline',
      badgeText: 'DISCONNECTED',
      statusHint: '',
      bellState: 'none',
      alarmSummaryText: '',
      unackCount: 0,
    };

    // 1. Root classes
    const rootClass = resolveCardRootClass(card);
    if (rec.el.className !== rootClass) {
      rec.el.className = rootClass;
    }

    // 2. Header identity & alarm indicators
    const subText = card.deviceName || 'Unassigned device';
    if (c.sub.textContent !== subText) {
      c.sub.textContent = subText;
      c.sub.title = subText;
    }

    const bellSig = `${pres.bellState}|${pres.tone}`;
    if (rec.bellSig !== bellSig) {
      rec.bellSig = bellSig;
      if (pres.bellState === 'ringing') {
        c.bell.hidden = false;
        c.bell.className = `rto-bell rto-bell--${pres.tone} rto-bell-ringing`;
        c.bell.title = 'Active unacknowledged alarm';
        c.bell.innerHTML = bellIconSvg('ringing');
      } else if (pres.bellState === 'acked') {
        c.bell.hidden = false;
        c.bell.className = 'rto-bell rto-bell--ack';
        c.bell.title = 'Acknowledged alarm — waiting for value to return safe';
        c.bell.innerHTML = bellIconSvg('acked');
      } else {
        c.bell.hidden = true;
        c.bell.innerHTML = '';
      }
    }

    const badgeClass = `rto-badge rto-badge--${pres.tone}`;
    if (c.badge.className !== badgeClass) c.badge.className = badgeClass;
    if (c.badge.textContent !== pres.badgeText) c.badge.textContent = pres.badgeText;

    const isPinned = Boolean(card.pinned);
    c.pinBtn.classList.toggle('pinned', isPinned);
    c.pinBtn.dataset.rtoPinned = isPinned ? '1' : '0';
    c.pinBtn.title = isPinned ? 'Remove from favorites' : 'Add to favorites';
    const starText = isPinned ? '★' : '☆';
    if (c.pinBtn.textContent !== starText) c.pinBtn.textContent = starText;

    // 3. Body metric: live value, unit, trend arrow, alarm message, protocol/address
    const formattedVal = formatTagValue(card.value, card.dataType);
    if (c.val.textContent !== formattedVal) {
      c.val.textContent = formattedVal;
      c.val.title = formattedVal;
    }
    const valClass =
      pres.mode === 'TRIGGERED_UNACK' || pres.mode === 'HIGH_ACKED_UNSAFE'
        ? `rto-live-val rto-live-val--${pres.tone}`
        : 'rto-live-val';
    if (c.val.className !== valClass) c.val.className = valClass;

    const unitText = String(card.unit || '').trim();
    if (c.unit.textContent !== unitText) c.unit.textContent = unitText;
    c.unit.hidden = !unitText;

    const geom = card.sparklineGeom;
    if (geom && geom.hasData) {
      c.trend.hidden = false;
      const dir = geom.direction || 'flat';
      const arrowText = dir === 'up' ? '▲' : (dir === 'down' ? '▼' : '▸');
      const arrowClass = `rto-trend-arrow rto-trend-arrow--${dir}`;
      if (c.trend.textContent !== arrowText) c.trend.textContent = arrowText;
      if (c.trend.className !== arrowClass) c.trend.className = arrowClass;
      c.trend.title = dir === 'up' ? 'Trending up' : (dir === 'down' ? 'Trending down' : 'Steady');
    } else {
      c.trend.hidden = true;
    }

    if (pres.mode === 'TRIGGERED_UNACK' || pres.mode === 'HIGH_ACKED_UNSAFE') {
      const rawSummary =
        typeof pres.alarmSummaryText === 'string'
          ? pres.alarmSummaryText
          : formatCardAlarmMessage(card.alarm || null, pres);
      const msgText =
        pres.showAckForm === true
          ? String(rawSummary || '').trim()
          : String(rawSummary || pres.statusHint || '').trim();
      if (msgText) {
        c.alarmMsg.hidden = false;
        const msgClass = `rto-alarm-msg rto-alarm-msg--${pres.tone}`;
        if (c.alarmMsg.className !== msgClass) c.alarmMsg.className = msgClass;
        if (c.alarmMsg.textContent !== msgText) {
          c.alarmMsg.textContent = msgText;
          c.alarmMsg.title = msgText;
        }
      } else {
        c.alarmMsg.hidden = true;
      }
    } else {
      c.alarmMsg.hidden = true;
    }

    const protoText = String(card.protocol || '—');
    if (c.proto.textContent !== protoText) c.proto.textContent = protoText;

    const addrText = String(card.addressDisplay || '').trim();
    c.addr.hidden = !addrText;
    if (c.addr.textContent !== addrText) {
      c.addr.textContent = addrText;
      c.addr.title = addrText;
    }

    // 4. Right visual column: graduated level scale bar OR subtle kind SVG
    if (card.levelScale) {
      patchLevelVisual(rec, card.levelScale);
    } else {
      patchKindIconVisual(rec, card.tagKind || 'generic', pres.tone);
    }

    // 5. Inline Ack & Submit panel (ONLY when TRIGGERED_UNACK; preserve operator input focus!)
    if (pres.showAckForm === true) {
      c.ackBox.hidden = false;
      if (canOperate) {
        c.ackBar.hidden = false;
        const draft = card.ackDraft || { comment: '', submitting: false, error: '' };
        if (document.activeElement !== c.ackInput) {
          const nextDraftVal = String(draft.comment ?? '');
          if (c.ackInput.value !== nextDraftVal) {
            c.ackInput.value = nextDraftVal;
          }
        }
        c.ackInput.disabled = Boolean(draft.submitting);
        c.ackBtn.disabled = Boolean(draft.submitting);
        const unackCount = Number(pres.unackCount || card.alarm?.unackCount || 1);
        const btnText = draft.submitting
          ? 'Acking…'
          : unackCount > 1
            ? `✓ Ack All (${unackCount})`
            : '✓ Ack & Submit';
        if (c.ackBtn.textContent !== btnText) c.ackBtn.textContent = btnText;

        const errText = String(draft.error || '').trim();
        c.ackErr.hidden = !errText;
        if (c.ackErr.textContent !== errText) c.ackErr.textContent = errText;

        const hintText = String(pres.statusHint || '');
        c.ackHint.hidden = !hintText;
        if (c.ackHint.textContent !== hintText) c.ackHint.textContent = hintText;
      } else {
        c.ackBar.hidden = true;
        c.ackErr.hidden = true;
        c.ackErr.textContent = '';
        const viewerHint = 'Operator role required to acknowledge';
        c.ackHint.hidden = false;
        if (c.ackHint.textContent !== viewerHint) c.ackHint.textContent = viewerHint;
      }
    } else {
      c.ackBox.hidden = true;
      c.ackBar.hidden = false;
      if (document.activeElement !== c.ackInput && c.ackInput.value !== '') {
        c.ackInput.value = '';
      }
      c.ackErr.hidden = true;
      c.ackErr.textContent = '';
    }

    // 6. Footer: Sparkline SVG, 24h timestamp, and Write control
    const svgClass = `rto-spark-svg rto-spark-svg--${pres.tone}`;
    if (c.sparkSvg.getAttribute('class') !== svgClass) {
      c.sparkSvg.setAttribute('class', svgClass);
    }

    if (geom && geom.hasData) {
      c.sparkEmpty.style.display = 'none';
      c.sparkArea.style.display = '';
      c.sparkLine.style.display = '';
      c.sparkDot.style.display = '';
      if (c.sparkArea.getAttribute('points') !== geom.areaPoints) {
        c.sparkArea.setAttribute('points', geom.areaPoints);
      }
      if (c.sparkLine.getAttribute('points') !== geom.linePoints) {
        c.sparkLine.setAttribute('points', geom.linePoints);
      }
      const lx = String(geom.lastX);
      const ly = String(geom.lastY);
      if (c.sparkDot.getAttribute('cx') !== lx) c.sparkDot.setAttribute('cx', lx);
      if (c.sparkDot.getAttribute('cy') !== ly) c.sparkDot.setAttribute('cy', ly);
    } else {
      c.sparkEmpty.style.display = '';
      c.sparkArea.style.display = 'none';
      c.sparkLine.style.display = 'none';
      c.sparkDot.style.display = 'none';
    }

    const tsText = formatTimestamp24h(card.timestampMs);
    if (c.ts.textContent !== tsText) c.ts.textContent = tsText;

    const ctrlSig = card.canWrite
      ? (canOperate ? `write:${card.mappingId}` : 'write-viewer')
      : (card.writeEnabled ? 'offline' : 'ro');
    if (rec.ctrlSig !== ctrlSig) {
      rec.ctrlSig = ctrlSig;
      if (card.canWrite && canOperate) {
        c.ctrl.innerHTML = `<button type="button" class="btn primary sm" data-rto-write="${escHtml(card.mappingId)}">Write</button>`;
      } else if (card.canWrite && !canOperate) {
        c.ctrl.innerHTML = '<button type="button" class="btn sm" disabled title="Operator role required to write live tags">Write</button>';
      } else if (card.writeEnabled) {
        c.ctrl.innerHTML = '<button type="button" class="btn sm" disabled title="Connect device to enable live writes">Offline</button>';
      } else {
        c.ctrl.innerHTML = '<span class="rto-ro-label" title="Read-only tag">RO</span>';
      }
    }
  }

  /**
   * Keyed in-place reconciliation of the Live Tag Overview card grid.
   *
   * @param {any[]} cardModels
   * @param {any} viewModel
   */
  function renderCardGrid(cardModels, viewModel) {
    const gridEl = refs.cardGrid;
    const canOperate = viewModel?.canOperate !== false;

    if (!Array.isArray(cardModels) || cardModels.length === 0) {
      for (const rec of cardNodes.values()) {
        if (rec.el.parentNode === gridEl) {
          gridEl.removeChild(rec.el);
        }
      }
      cardNodes.clear();

      const tagsMeta = viewModel?.tagsMeta || { totalUnfiltered: 0 };
      const msg =
        viewModel?.loading || !viewModel?.snapshot
          ? 'Loading live telemetry cards…'
          : tagsMeta.totalUnfiltered === 0
            ? (viewModel?.snapshot?.entitlementEnforced
                ? "No tags enabled for Real-Time Overview in this project's active license/config."
                : 'No registered tag mappings exist in this project yet. Add tags in Communication & Tags.')
            : 'No tags match the active filter criteria.';

      if (!emptyEl || emptyEl.parentNode !== gridEl) {
        emptyEl = document.createElement('div');
        emptyEl.className = 'rto-empty';
        gridEl.innerHTML = '';
        gridEl.appendChild(emptyEl);
      }
      if (emptyEl.textContent !== msg) {
        emptyEl.textContent = msg;
      }
      return;
    }

    // Remove empty placeholder if present
    if (emptyEl && emptyEl.parentNode === gridEl) {
      gridEl.removeChild(emptyEl);
      emptyEl = null;
    }

    // Capture operator Ack input focus & caret before any DOM insertBefore reorder
    let focusState = null;
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    if (
      activeEl &&
      typeof activeEl.matches === 'function' &&
      activeEl.matches('[data-rto-ack-input]') &&
      gridEl.contains(activeEl)
    ) {
      focusState = {
        tag: activeEl.dataset?.rtoAckInput || '',
        start: typeof activeEl.selectionStart === 'number' ? activeEl.selectionStart : null,
        end: typeof activeEl.selectionEnd === 'number' ? activeEl.selectionEnd : null,
      };
    }

    const nextTagSet = new Set();
    for (let i = 0; i < cardModels.length; i++) {
      nextTagSet.add(cardModels[i].tag);
    }

    // Remove cards no longer on this page
    for (const [tag, rec] of cardNodes.entries()) {
      if (!nextTagSet.has(tag)) {
        if (rec.el.parentNode === gridEl) {
          gridEl.removeChild(rec.el);
        }
        cardNodes.delete(tag);
      }
    }

    // Reuse, patch in place, and reorder ONLY when order differs
    for (let i = 0; i < cardModels.length; i++) {
      const card = cardModels[i];
      let rec = cardNodes.get(card.tag);
      if (!rec) {
        rec = createCardRecord(card);
        cardNodes.set(card.tag, rec);
      }
      patchCardRecord(rec, card, canOperate);

      const currentAtIndex = gridEl.children[i] || null;
      if (currentAtIndex !== rec.el) {
        gridEl.insertBefore(rec.el, currentAtIndex);
      }
    }

    // Restore Ack input focus & caret if insertBefore moved the card
    if (focusState && focusState.tag) {
      const targetRec = cardNodes.get(focusState.tag);
      const targetInput = targetRec?.refs?.ackInput || null;
      if (
        targetInput &&
        !targetInput.disabled &&
        !targetRec.refs.ackBox?.hidden &&
        !targetRec.refs.ackBar?.hidden &&
        document.activeElement !== targetInput
      ) {
        try {
          targetInput.focus({ preventScroll: true });
          if (focusState.start !== null && focusState.end !== null) {
            targetInput.setSelectionRange(focusState.start, focusState.end);
          }
        } catch {
          // Non-fatal focus restoration guard
        }
      }
    }
  }

  /**
   * Render numbered pagination bar using `viewModel.pagination`.
   *
   * @param {any} viewModel
   */
  function renderPagination(viewModel) {
    const meta = viewModel?.tagsMeta || {
      total: 0,
      totalUnfiltered: 0,
      page: 1,
      totalPages: 1,
      startIndex: 0,
      endIndex: 0,
    };
    const page = Math.max(1, Number(meta.page || 1));
    const totalPages = Math.max(1, Number(meta.totalPages || 1));
    lastPage = page;
    lastTotalPages = totalPages;

    const alarmSum = viewModel?.alarmSummary;
    const pinnedAlarms =
      typeof alarmSum?.pinnedAlarmCount === 'number'
        ? Number(alarmSum.pinnedAlarmCount)
        : Number(alarmSum?.activeCount || 0);
    const unackAlarms = Number(alarmSum?.unackCount || 0);
    const favCount = Number(viewModel?.kpis?.pinnedCount || 0);
    const totalStr = Number(meta.total || 0).toLocaleString();
    const unfilteredSuffix =
      meta.total !== meta.totalUnfiltered
        ? ` (filtered from ${Number(meta.totalUnfiltered || 0).toLocaleString()})`
        : '';

    const rangeText = `Showing ${meta.startIndex}–${meta.endIndex} of ${totalStr} tags${unfilteredSuffix}`;
    refs.tagRange.textContent = rangeText;

    const summaryParts = [rangeText];
    if (viewModel?.alarmsAvailable !== false) {
      const alarmText =
        unackAlarms > 0
          ? `${pinnedAlarms} Active Alarm${pinnedAlarms === 1 ? '' : 's'} (${unackAlarms} Unack)`
          : `${pinnedAlarms} Active Alarm${pinnedAlarms === 1 ? '' : 's'}`;
      summaryParts.push(alarmText);
    }
    summaryParts.push(`${favCount} Favorite${favCount === 1 ? '' : 's'}`);
    refs.pagerInfo.textContent = summaryParts.join(' · ');

    refs.prevBtn.disabled = page <= 1;
    refs.nextBtn.disabled = page >= totalPages;

    const items =
      Array.isArray(viewModel?.pagination) && viewModel.pagination.length > 0
        ? viewModel.pagination
        : buildPaginationModel(page, totalPages, 5);

    const html = items
      .map((item) => {
        if (item.type === 'ellipsis') {
          return '<span class="rto-page-ellipsis" aria-hidden="true">…</span>';
        }
        return `<button type="button" class="rto-page-btn${item.active ? ' active' : ''}" data-rto-page="${item.page}"${item.active ? ' aria-current="page"' : ''}>${item.page}</button>`;
      })
      .join('');
    refs.pageNums.innerHTML = html;
  }

  /**
   * Render top KPIs, header state, filters, card grid, and pagination.
   *
   * @param {any} viewModel
   */
  function render(viewModel) {
    if (!viewModel) return;

    // Header project title & always-live indicator badge
    const projTitle = viewModel.projectName || viewModel.projectId || 'Active Project';
    if (refs.projName.textContent !== projTitle) {
      refs.projName.textContent = projTitle;
    }

    const errMsg = String(viewModel.error || '').trim();
    if (errMsg) {
      const nextChipClass = 'chip warn rto-live-chip';
      if (refs.liveChip.className !== nextChipClass) {
        refs.liveChip.className = nextChipClass;
        refs.liveChip.innerHTML = '<span class="sdot warn"></span>RECONNECTING';
      }
    } else {
      const nextChipClass = 'chip ok rto-live-chip';
      if (refs.liveChip.className !== nextChipClass) {
        refs.liveChip.className = nextChipClass;
        refs.liveChip.innerHTML = '<span class="sdot ok rto-live-dot"></span>LIVE';
      }
    }

    // Active alarm summary pill in header (aligned with Option A pinned alarm count)
    const alarmSum = viewModel.alarmSummary;
    if (viewModel.alarmsAvailable !== false && alarmSum) {
      const pinnedCount =
        typeof alarmSum.pinnedAlarmCount === 'number'
          ? Number(alarmSum.pinnedAlarmCount)
          : Number(alarmSum.activeCount || 0);
      const unackCount = Number(alarmSum.unackCount || 0);
      refs.alarmPill.hidden = false;
      if (pinnedCount > 0 || unackCount > 0) {
        refs.alarmPill.className = 'rto-alarm-pill';
        const label = pinnedCount === 1 ? 'ACTIVE ALARM' : 'ACTIVE ALARMS';
        refs.alarmPill.textContent =
          unackCount > 0
            ? `${pinnedCount} ${label} (${unackCount} UNACK)`
            : `${pinnedCount} ${label}`;
      } else {
        refs.alarmPill.className = 'rto-alarm-pill rto-alarm-pill--ok';
        refs.alarmPill.textContent = '0 ACTIVE ALARMS';
      }
    } else {
      refs.alarmPill.hidden = true;
    }

    // Subtitle
    const snap = viewModel.snapshot;
    if (snap) {
      refs.sub.textContent = `Project ${snap.projectId || viewModel.projectId} · Snapshot ${formatTimestamp24h(snap.tsMs)} · ${snap.sessionId ? 'Active comm session' : 'No active comm session'}${viewModel.streamConnected ? ' · Alarm stream live' : ''}`;
    }

    // Error banner
    if (!errMsg) {
      refs.errBanner.textContent = '';
      refs.errBanner.classList.remove('show');
    } else {
      refs.errBanner.textContent = errMsg;
      refs.errBanner.classList.add('show');
    }

    // KPI cards (balanced 3-column grid)
    const k = viewModel.kpis;
    if (k) {
      const unhealthy = Number(k.tagsUnhealthy || 0);
      const pinnedAlarms =
        typeof alarmSum?.pinnedAlarmCount === 'number'
          ? Number(alarmSum.pinnedAlarmCount)
          : Number(alarmSum?.activeCount || 0);
      const unackAlarms = Number(alarmSum?.unackCount || 0);
      const unhealthyCardClass =
        Number(k.tagsBad || 0) > 0 || unackAlarms > 0
          ? 'kpi-card crit'
          : (unhealthy > 0 || pinnedAlarms > 0 ? 'kpi-card warn' : 'kpi-card');

      const protoPills =
        Array.isArray(k.protocolBreakdown) && k.protocolBreakdown.length > 0
          ? k.protocolBreakdown
              .slice(0, 4)
              .map((p) => `${escHtml(p.protocol)}: ${p.connectedCount}/${p.deviceCount}`)
              .join(' · ')
          : 'No protocols configured';

      const alarmBadgeHtml =
        viewModel.alarmsAvailable !== false
          ? `<span class="chip ${pinnedAlarms > 0 ? 'crit' : 'ok'}">${pinnedAlarms} alarm${pinnedAlarms === 1 ? '' : 's'}${unackAlarms > 0 ? ` (${unackAlarms} unack)` : ''}</span>`
          : '';

      refs.kpis.innerHTML = `
        <div class="kpi-card">
          <div class="kpi-label"><span>Devices Online</span><span class="chip ${k.devicesOnline > 0 ? 'ok' : ''}">${k.devicesOnline || 0}/${k.devicesTotal || 0}</span></div>
          <div class="kpi-value num">${k.devicesOnline || 0} <span class="rto-kpi-subval">/ ${k.devicesTotal || 0}</span></div>
          <div class="kpi-meta">${protoPills}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>Live Tags Good</span><span class="chip ${k.tagsGood > 0 ? 'ok' : ''}">${Number(k.goodRatePct || 0).toFixed(1)}%</span></div>
          <div class="kpi-value num">${k.tagsGood || 0} <span class="rto-kpi-subval">/ ${k.tagsTotal || 0}</span></div>
          <div class="kpi-meta">Verified live GOOD quality samples</div>
        </div>
        <div class="${unhealthyCardClass}">
          <div class="kpi-label"><span>Unhealthy / Active Alarms</span>${alarmBadgeHtml}</div>
          <div class="kpi-value num">${unhealthy}</div>
          <div class="kpi-meta">Disc: ${k.tagsDisconnected || 0} · Stale: ${k.tagsStale || 0} · Bad: ${k.tagsBad || 0}${viewModel.alarmsAvailable !== false ? ` · Unack: ${unackAlarms}` : ''}</div>
        </div>
      `;
    }

    // Sync filter controls from viewModel
    const filters = viewModel.filters || {};
    const availDevs = (viewModel.availableFilters?.devices || []).map((d) => ({
      value: d.id,
      label: `${d.name} (${String(d.state || 'disconnected').toUpperCase()})`,
    }));
    syncSelectOptions(refs.devFilter, availDevs, filters.deviceId || '', 'All Devices');

    if (refs.qualFilter.value !== (filters.quality || '')) {
      refs.qualFilter.value = filters.quality || '';
    }
    refs.alarmFilter.hidden = viewModel.alarmsAvailable === false;
    if (refs.alarmFilter.value !== (filters.alarmFilter || '')) {
      refs.alarmFilter.value = filters.alarmFilter || '';
    }
    refs.pinnedToggle.classList.toggle('primary', Boolean(filters.pinnedOnly));

    const limitStr = String(filters.limit || 24);
    if (refs.limitSelect.value !== limitStr) {
      refs.limitSelect.value = limitStr;
    }

    // Keyed in-place tag card grid + numbered pagination
    renderCardGrid(viewModel.cardModels || [], viewModel);
    renderPagination(viewModel);
  }

  /**
   * Close the Live Tag Write Control modal if open.
   */
  function closeWriteModal() {
    if (modalCloseTimer) {
      clearTimeout(modalCloseTimer);
      modalCloseTimer = null;
    }
    if (modalKeyHandler) {
      document.removeEventListener('keydown', modalKeyHandler);
      modalKeyHandler = null;
    }
    if (modalEl && modalEl.parentNode) {
      modalEl.parentNode.removeChild(modalEl);
    }
    modalEl = null;
  }

  /**
   * Open the Live Tag Write Control modal for a writable tag row.
   * Delegates actual write execution via `onAction({ type: 'submitWrite', ... })`.
   *
   * @param {any} tagRow
   */
  function openWriteModal(tagRow) {
    if (!tagRow) return;
    closeWriteModal();

    const isBool = ['boolean', 'bool'].includes(String(tagRow.dataType || '').toLowerCase());
    const isBacnet = String(tagRow.protocol || '').toLowerCase() === 'bacnet-mstp';
    const hasBounds = tagRow.writeMin !== null && tagRow.writeMin !== undefined ||
      tagRow.writeMax !== null && tagRow.writeMax !== undefined;
    const boundsLabel = hasBounds
      ? `Safety Limits: min ${tagRow.writeMin ?? '−∞'} · max ${tagRow.writeMax ?? '+∞'}`
      : 'No writeMin/writeMax safety bounds configured on this tag.';

    const scrim = document.createElement('div');
    scrim.className = 'rto-modal-scrim';
    scrim.innerHTML = `
      <div class="rto-modal" role="dialog" aria-modal="true" aria-label="Write tag value">
        <div class="rto-modal-head">
          <span class="pane-title">Live Tag Write Control</span>
          <button type="button" class="btn sm" data-rto-m-close aria-label="Close modal">✕</button>
        </div>
        <div class="rto-modal-body">
          <div class="kv-table" style="margin-bottom:0;">
            <div class="kv-item"><span class="k">Tag Name</span><span class="v"><code>${escHtml(tagRow.tag)}</code></span></div>
            <div class="kv-item"><span class="k">Device / Protocol</span><span class="v">${escHtml(tagRow.deviceName)} (${escHtml(tagRow.protocol)})</span></div>
            <div class="kv-item"><span class="k">Current Value</span><span class="v num">${escHtml(formatTagValue(tagRow.value, tagRow.dataType))} ${escHtml(tagRow.unit || '')}</span></div>
            <div class="kv-item"><span class="k">Data Type</span><span class="v num">${escHtml(tagRow.dataType)}</span></div>
          </div>
          <div style="font-size:11px;color:var(--text-secondary);">${escHtml(boundsLabel)}</div>
          <div>
            <label class="rto-field-label">Target Value</label>
            ${
              isBool
                ? `<select class="tb-select" style="width:100%;max-width:none;" data-rto-m-val>
                     <option value="true" ${tagRow.value === true ? 'selected' : ''}>TRUE (1 / ON)</option>
                     <option value="false" ${tagRow.value !== true ? 'selected' : ''}>FALSE (0 / OFF)</option>
                   </select>`
                : `<input type="text" class="input num" data-rto-m-val value="${escHtml(tagRow.value ?? '')}" placeholder="Enter target value" />`
            }
          </div>
          ${
            isBacnet
              ? `<div>
                   <label class="rto-field-label">BACnet Priority (1–16, optional)</label>
                   <input type="number" min="1" max="16" class="input num" data-rto-m-prio placeholder="Default (8)" />
                 </div>`
              : ''
          }
          <div class="rto-status-msg" data-rto-m-status></div>
        </div>
        <div class="rto-modal-foot">
          <button type="button" class="btn" data-rto-m-close>Cancel</button>
          <button type="button" class="btn primary" data-rto-m-submit>Confirm &amp; Write</button>
        </div>
      </div>
    `;
    document.body.appendChild(scrim);
    modalEl = scrim;

    const valInput = scrim.querySelector('[data-rto-m-val]');
    const prioInput = scrim.querySelector('[data-rto-m-prio]');
    const statusBox = scrim.querySelector('[data-rto-m-status]');
    const submitBtn = scrim.querySelector('[data-rto-m-submit]');

    valInput?.focus?.();

    modalKeyHandler = (e) => {
      if (e.key === 'Escape') {
        closeWriteModal();
      }
    };
    document.addEventListener('keydown', modalKeyHandler);

    scrim.addEventListener('click', (e) => {
      if (e.target === scrim || e.target.closest('[data-rto-m-close]')) {
        closeWriteModal();
      }
    });

    submitBtn.addEventListener('click', async () => {
      const rawVal = valInput.value;
      const value = isBool ? rawVal === 'true' : rawVal;
      const prioRaw = prioInput ? prioInput.value.trim() : '';
      const priority = prioRaw !== '' ? Number(prioRaw) : undefined;

      submitBtn.disabled = true;
      statusBox.className = 'rto-status-msg';
      statusBox.textContent = '';

      try {
        const res = await dispatch({
          type: 'submitWrite',
          mappingId: tagRow.mappingId,
          value,
          priority,
        });
        if (modalEl !== scrim) return;
        if (!res || res.ok === false) {
          statusBox.className = 'rto-status-msg err';
          statusBox.textContent = res?.error || 'Write failed.';
          submitBtn.disabled = false;
          return;
        }
        statusBox.className = 'rto-status-msg ok';
        statusBox.textContent = `Write confirmed for ${tagRow.tag}.`;
        modalCloseTimer = setTimeout(() => {
          if (modalEl === scrim) closeWriteModal();
        }, 700);
      } catch (err) {
        if (modalEl !== scrim) return;
        statusBox.className = 'rto-status-msg err';
        statusBox.textContent = `Write request error: ${err?.message || 'network failure'}`;
        submitBtn.disabled = false;
      }
    });
  }

  // ==================== STATIC SHELL EVENT WIRING ====================
  if (refs.commBtn) {
    refs.commBtn.addEventListener('click', () => {
      dispatch({ type: 'openCommView' });
    });
  }

  refs.search.addEventListener('input', () => {
    dispatch({ type: 'setSearchQuery', q: refs.search.value });
  });

  refs.devFilter.addEventListener('change', () => {
    dispatch({ type: 'setFilter', patch: { deviceId: refs.devFilter.value } });
  });

  refs.qualFilter.addEventListener('change', () => {
    dispatch({ type: 'setFilter', patch: { quality: refs.qualFilter.value } });
  });

  refs.alarmFilter.addEventListener('change', () => {
    dispatch({ type: 'setFilter', patch: { alarmFilter: refs.alarmFilter.value } });
  });

  refs.pinnedToggle.addEventListener('click', () => {
    dispatch({ type: 'togglePinnedOnly' });
  });

  refs.limitSelect.addEventListener('change', () => {
    dispatch({ type: 'setFilter', patch: { limit: Number(refs.limitSelect.value) || 24 } });
  });

  refs.prevBtn.addEventListener('click', () => {
    if (lastPage > 1) {
      dispatch({ type: 'goToPage', page: lastPage - 1 });
    }
  });

  refs.nextBtn.addEventListener('click', () => {
    if (lastPage < lastTotalPages) {
      dispatch({ type: 'goToPage', page: lastPage + 1 });
    }
  });

  // Delegated card grid & pagination events
  root.addEventListener('input', (e) => {
    const ackInput = e.target.closest('[data-rto-ack-input]');
    if (!ackInput) return;
    const tagName = ackInput.dataset.rtoAckInput || '';
    const cardRec = cardNodes.get(tagName);
    if (cardRec && cardRec.refs.ackErr) {
      cardRec.refs.ackErr.hidden = true;
      cardRec.refs.ackErr.textContent = '';
    }
    dispatch({ type: 'setAckDraftComment', tagName, text: ackInput.value });
  });

  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const ackInput = e.target.closest('[data-rto-ack-input]');
    if (!ackInput) return;
    e.preventDefault();
    const tagName = ackInput.dataset.rtoAckInput || '';
    dispatch({ type: 'setAckDraftComment', tagName, text: ackInput.value });
    dispatch({ type: 'submitAck', tagName });
  });

  root.addEventListener('click', (e) => {
    const pageBtn = e.target.closest('[data-rto-page]');
    if (pageBtn) {
      const targetPage = Number(pageBtn.dataset.rtoPage);
      if (Number.isInteger(targetPage) && targetPage >= 1 && targetPage !== lastPage) {
        dispatch({ type: 'goToPage', page: targetPage });
      }
      return;
    }

    const pinBtn = e.target.closest('[data-rto-pin]');
    if (pinBtn) {
      const tagName = pinBtn.dataset.rtoPin || '';
      const currentlyPinned = pinBtn.dataset.rtoPinned === '1';
      dispatch({ type: 'toggleFavorite', tagName, nextPinned: !currentlyPinned });
      return;
    }

    const ackSubmit = e.target.closest('[data-rto-ack-submit]');
    if (ackSubmit) {
      const tagName = ackSubmit.dataset.rtoAckSubmit || '';
      const cardRec = cardNodes.get(tagName);
      if (cardRec && cardRec.refs.ackInput) {
        dispatch({
          type: 'setAckDraftComment',
          tagName,
          text: cardRec.refs.ackInput.value,
        });
      }
      dispatch({ type: 'submitAck', tagName });
      return;
    }

    const writeBtn = e.target.closest('[data-rto-write]');
    if (writeBtn) {
      const mappingId = writeBtn.dataset.rtoWrite || '';
      dispatch({ type: 'openWrite', mappingId });
    }
  });

  /**
   * Release modal, listeners, and cached keyed DOM references.
   */
  function dispose() {
    closeWriteModal();
    cardNodes.clear();
    emptyEl = null;
    if (root.parentNode) {
      root.parentNode.removeChild(root);
    }
  }

  return {
    render,
    openWriteModal,
    closeWriteModal,
    dispose,
  };
}
