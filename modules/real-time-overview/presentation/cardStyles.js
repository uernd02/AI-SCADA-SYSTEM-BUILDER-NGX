// Scoped presentation styles for Real-Time Overview SCADA live cards.
// Strictly uses MERGE AI SCADA SYSTEM BUILDER tokens from /css/tokens.css
// and aligns with both Light/WinCC and Dark Graphite themes.
// ZERO business logic, ZERO cross-module imports.

/**
 * Inject idempotent scoped styles for the Real-Time Overview pane.
 *
 * @param {HTMLElement} pane
 */
export function ensureScopedStyles(pane) {
  if (!pane || typeof pane.querySelector !== 'function') return;
  if (pane.querySelector('style[data-rto-style]')) return;

  const style = document.createElement('style');
  style.setAttribute('data-rto-style', '1');
  style.textContent = `
    /* ==================== ROOT & SHARED LAYOUT ==================== */
    .rto-root {
      --rto-low: #b58900;
      --rto-low-bg: rgba(202, 138, 4, 0.12);
      --rto-low-border: rgba(202, 138, 4, 0.50);
      display: flex;
      flex-direction: column;
      gap: 10px;
      min-width: 0;
      font-family: var(--font-sans);
    }

    [data-theme="dark"] .rto-root {
      --rto-low: #eab308;
      --rto-low-bg: rgba(234, 179, 8, 0.14);
      --rto-low-border: rgba(234, 179, 8, 0.50);
    }

    .rto-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }

    .rto-live-chip {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-weight: 700;
      letter-spacing: 0.04em;
    }

    @keyframes rto-live-pulse {
      0%, 100% {
        opacity: 1;
        transform: scale(1);
        box-shadow: 0 0 0 0 var(--status-ok-border);
      }
      50% {
        opacity: 0.72;
        transform: scale(0.92);
        box-shadow: 0 0 0 4px transparent;
      }
    }

    .rto-live-dot {
      animation: rto-live-pulse 1.8s ease-in-out infinite;
    }

    .rto-kpi-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 10px;
    }

    @media (max-width: 900px) {
      .rto-kpi-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }

    @media (max-width: 560px) {
      .rto-kpi-grid {
        grid-template-columns: 1fr;
      }
    }

    .rto-head-pills {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }

    .rto-toolbar {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      padding: 8px 10px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-elevated);
    }

    .rto-search {
      flex: 1 1 200px;
      min-width: 150px;
      max-width: 300px;
      height: 27px;
    }

    .rto-filter-select {
      height: 27px;
      max-width: 175px;
    }
    .rto-filter-select[hidden] {
      display: none;
    }

    .rto-limit-select {
      height: 27px;
      width: 96px;
    }

    .rto-banner-err {
      padding: 7px 10px;
      border: 1px solid var(--alarm-crit-border);
      background: var(--alarm-crit-bg);
      color: var(--alarm-crit);
      border-radius: var(--radius-xs);
      font-size: 11.5px;
      display: none;
    }
    .rto-banner-err.show {
      display: block;
    }

    .rto-empty {
      padding: 28px 16px;
      text-align: center;
      color: var(--text-muted);
      font-size: 12px;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 8px;
      grid-column: 1 / -1;
    }

    .rto-kpi-subval {
      font-size: 13px;
      color: var(--text-muted);
      font-weight: 500;
    }

    .rto-alarm-pill {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 10px;
      font-weight: 700;
      letter-spacing: 0.04em;
      padding: 1px 6px;
      border-radius: var(--radius-xs);
      border: 1px solid var(--alarm-crit-border);
      background: var(--alarm-crit-bg);
      color: var(--alarm-crit);
      white-space: nowrap;
    }

    .rto-alarm-pill--ok {
      border-color: var(--status-ok-border);
      background: var(--status-ok-bg);
      color: var(--status-ok);
    }

    /* ==================== RESPONSIVE CARD GRID ==================== */
    .rto-card-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(295px, 1fr));
      gap: 10px;
      padding: 10px;
      background: var(--bg-canvas);
      min-height: 120px;
      align-items: start;
    }

    /* ==================== SCADA TELEMETRY CARD ==================== */
    .rto-card {
      background: var(--bg-elevated);
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-sm);
      display: flex;
      flex-direction: column;
      min-width: 0;
      overflow: hidden;
      position: relative;
      box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06);
      transition: border-color 150ms ease, box-shadow 150ms ease;
    }

    [data-theme="dark"] .rto-card {
      box-shadow: 0 2px 6px rgba(0, 0, 0, 0.28);
    }

    .rto-card:hover {
      border-color: var(--border-strong);
    }

    /* Tier 1: Favorite / Pinned watch tag in normal state */
    .rto-card--fav {
      border-top: 2px solid var(--status-warn);
    }

    /* Tier 0: ISA-101 / IEC 62682 Active Unacknowledged Alarms (Blinking) */
    @keyframes rto-blink-crit {
      0%, 100% {
        border-color: var(--alarm-crit);
        box-shadow: 0 0 0 1px var(--alarm-crit), 0 0 10px rgba(196, 43, 43, 0.36);
      }
      50% {
        border-color: var(--alarm-crit-border);
        box-shadow: 0 0 0 1px transparent, 0 0 2px rgba(196, 43, 43, 0.12);
      }
    }

    @keyframes rto-blink-warn {
      0%, 100% {
        border-color: var(--status-warn);
        box-shadow: 0 0 0 1px var(--status-warn), 0 0 9px rgba(229, 160, 13, 0.34);
      }
      50% {
        border-color: var(--status-warn-border);
        box-shadow: 0 0 0 1px transparent, 0 0 2px rgba(229, 160, 13, 0.10);
      }
    }

    @keyframes rto-blink-low {
      0%, 100% {
        border-color: var(--rto-low);
        box-shadow: 0 0 0 1px var(--rto-low), 0 0 8px rgba(202, 138, 4, 0.30);
      }
      50% {
        border-color: var(--rto-low-border);
        box-shadow: 0 0 0 1px transparent, 0 0 2px rgba(202, 138, 4, 0.10);
      }
    }

    @keyframes rto-bell-shake {
      0%, 100% { transform: rotate(0deg); }
      18% { transform: rotate(-14deg); }
      36% { transform: rotate(14deg); }
      54% { transform: rotate(-9deg); }
      72% { transform: rotate(9deg); }
      88% { transform: rotate(0deg); }
    }

    .rto-card--alarm-unack-crit,
    .rto-card--alarm-unack-high {
      border-color: var(--alarm-crit);
      animation: rto-blink-crit 1.15s ease-in-out infinite;
    }

    .rto-card--alarm-unack-crit .rto-card-head,
    .rto-card--alarm-unack-high .rto-card-head {
      background: var(--alarm-crit-bg);
      border-bottom-color: var(--alarm-crit-border);
    }

    .rto-card--alarm-unack-medium {
      border-color: var(--status-warn);
      animation: rto-blink-warn 1.3s ease-in-out infinite;
    }

    .rto-card--alarm-unack-medium .rto-card-head {
      background: var(--status-warn-bg);
      border-bottom-color: var(--status-warn-border);
    }

    .rto-card--alarm-unack-low {
      border-color: var(--rto-low);
      animation: rto-blink-low 1.5s ease-in-out infinite;
    }

    .rto-card--alarm-unack-low .rto-card-head {
      background: var(--rto-low-bg);
      border-bottom-color: var(--rto-low-border);
    }

    /* Tier 0: HIGH/CRITICAL Acknowledged but still unsafe — steady crimson, NO blink */
    .rto-card--alarm-acked-high {
      border-color: var(--alarm-ack, var(--alarm-crit));
      box-shadow: inset 3px 0 0 var(--alarm-ack, var(--alarm-crit));
      animation: none;
    }

    .rto-card--alarm-acked-high .rto-card-head {
      background: var(--alarm-crit-bg);
      border-bottom-color: var(--alarm-crit-border);
    }

    .rto-card--offline .rto-live-val {
      color: var(--text-muted);
    }

    /* ==================== CARD HEADER ==================== */
    .rto-card-head {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 6px;
      padding: 7px 9px;
      background: var(--bg-panel);
      border-bottom: 1px solid var(--border-hairline);
      min-width: 0;
    }

    .rto-card-ident {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
      flex: 1 1 auto;
    }

    .rto-card-tag-row {
      display: flex;
      align-items: center;
      gap: 5px;
      min-width: 0;
    }

    .rto-card-tag {
      font-family: var(--font-mono);
      font-size: 11.5px;
      font-weight: 700;
      color: var(--text-primary);
      background: var(--bg-input);
      border: 1px solid var(--border-hairline);
      border-radius: var(--radius-xs);
      padding: 0 5px;
      line-height: 17px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      max-width: 100%;
    }

    .rto-card-sub {
      font-size: 10.5px;
      color: var(--text-muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .rto-card-head-right {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
    }

    .rto-bell {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 18px;
      height: 18px;
      color: var(--alarm-crit);
      flex-shrink: 0;
    }
    .rto-bell[hidden] {
      display: none;
    }
    .rto-bell--warn {
      color: var(--status-warn);
    }
    .rto-bell--low {
      color: var(--rto-low);
    }
    .rto-bell--ack {
      color: var(--alarm-ack, var(--alarm-crit));
    }
    .rto-bell-ringing {
      animation: rto-bell-shake 0.9s ease-in-out infinite;
      transform-origin: top center;
    }

    .rto-badge {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      font-size: 9.5px;
      font-weight: 700;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      padding: 1px 5px;
      border-radius: var(--radius-xs);
      border: 1px solid var(--border-subtle);
      background: var(--bg-elevated);
      color: var(--text-secondary);
      white-space: nowrap;
      line-height: 15px;
    }
    .rto-badge--ok {
      border-color: var(--status-ok-border);
      background: var(--status-ok-bg);
      color: var(--status-ok);
    }
    .rto-badge--warn {
      border-color: var(--status-warn-border);
      background: var(--status-warn-bg);
      color: var(--status-warn);
    }
    .rto-badge--low {
      border-color: var(--rto-low-border);
      background: var(--rto-low-bg);
      color: var(--rto-low);
    }
    .rto-badge--crit {
      border-color: var(--alarm-crit-border);
      background: var(--alarm-crit-bg);
      color: var(--alarm-crit);
    }
    .rto-badge--ack {
      border-color: var(--alarm-ack, var(--alarm-crit-border));
      background: var(--alarm-crit-bg);
      color: var(--alarm-ack, var(--alarm-crit));
    }
    .rto-badge--offline {
      border-color: var(--border-subtle);
      background: var(--bg-input);
      color: var(--text-muted);
    }

    .rto-pin-btn {
      background: transparent;
      border: 1px solid transparent;
      color: var(--text-muted);
      cursor: pointer;
      font-size: 13px;
      line-height: 1;
      padding: 2px 4px;
      border-radius: var(--radius-xs);
      flex-shrink: 0;
    }
    .rto-pin-btn:hover {
      color: var(--status-warn);
      border-color: var(--border-subtle);
      background: var(--bg-hover);
    }
    .rto-pin-btn.pinned {
      color: var(--status-warn);
    }

    /* ==================== CARD MAIN BODY ==================== */
    .rto-card-body {
      display: flex;
      align-items: stretch;
      justify-content: space-between;
      gap: 10px;
      padding: 9px 10px 8px;
      flex: 1 1 auto;
      min-width: 0;
    }

    .rto-card-metric {
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      gap: 5px;
      min-width: 0;
      flex: 1 1 auto;
    }

    .rto-val-line {
      display: flex;
      align-items: baseline;
      gap: 5px;
      flex-wrap: wrap;
      min-width: 0;
    }

    .rto-live-val {
      font-family: var(--font-mono);
      font-variant-numeric: tabular-nums lining-nums slashed-zero;
      font-size: 22px;
      font-weight: 700;
      line-height: 1.15;
      color: var(--text-primary);
      max-width: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .rto-live-val--crit { color: var(--alarm-crit); }
    .rto-live-val--warn { color: var(--status-warn); }
    .rto-live-val--low  { color: var(--rto-low); }
    .rto-live-val--ack  { color: var(--alarm-ack, var(--alarm-crit)); }

    .rto-unit {
      font-size: 11px;
      color: var(--text-secondary);
      font-weight: 600;
      white-space: nowrap;
    }

    .rto-trend-arrow {
      font-size: 10px;
      font-weight: 700;
      line-height: 1;
      padding: 1px 3px;
      border-radius: var(--radius-xs);
      color: var(--text-muted);
    }
    .rto-trend-arrow--up   { color: var(--flow-cyan); }
    .rto-trend-arrow--down { color: var(--status-warn); }
    .rto-trend-arrow--flat { color: var(--text-disabled); }
    .rto-trend-arrow[hidden] { display: none; }

    .rto-alarm-msg {
      font-size: 10.5px;
      line-height: 1.3;
      color: var(--alarm-crit);
      font-weight: 500;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .rto-alarm-msg--warn { color: var(--status-warn); }
    .rto-alarm-msg--low  { color: var(--rto-low); }
    .rto-alarm-msg--ack  { color: var(--alarm-ack, var(--alarm-crit)); }
    .rto-alarm-msg[hidden] { display: none; }

    .rto-meta-row {
      display: flex;
      align-items: center;
      gap: 5px;
      flex-wrap: wrap;
      font-size: 10px;
      color: var(--text-muted);
    }

    .rto-proto-tag {
      font-family: var(--font-mono);
      font-size: 9.5px;
      padding: 0 4px;
      border-radius: var(--radius-xs);
      background: var(--bg-panel);
      border: 1px solid var(--border-hairline);
      color: var(--text-secondary);
      white-space: nowrap;
    }

    .rto-addr-text {
      font-family: var(--font-mono);
      font-size: 10px;
      color: var(--text-muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      max-width: 145px;
    }

    /* ==================== RIGHT VISUAL COLUMN ==================== */
    .rto-card-visual {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      flex-shrink: 0;
    }

    /* Vertical Graduated Level Scale Bar (ISA-101 / IEC 62682) */
    .rto-level-widget {
      display: flex;
      align-items: stretch;
      gap: 5px;
      height: 68px;
    }

    .rto-level-track {
      position: relative;
      width: 28px;
      height: 68px;
      background: var(--bg-input);
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-xs);
      overflow: hidden;
      display: flex;
      align-items: flex-end;
      box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.10);
    }

    .rto-level-fill {
      width: 100%;
      height: 0%;
      transition: height 280ms ease, background-color 220ms ease;
      background: var(--flow-cyan);
      position: relative;
      z-index: 1;
    }

    .rto-level-fill--ok {
      background: linear-gradient(180deg, var(--flow-cyan) 0%, var(--status-ok) 100%);
    }
    .rto-level-fill--warn {
      background: var(--status-warn);
    }
    .rto-level-fill--low {
      background: var(--rto-low);
    }
    .rto-level-fill--crit {
      background: var(--alarm-crit);
    }
    .rto-level-fill--offline {
      background: var(--text-disabled);
    }

    .rto-level-graduation {
      position: absolute;
      inset: 0;
      pointer-events: none;
      z-index: 2;
      background-image: repeating-linear-gradient(
        to top,
        transparent 0,
        transparent 16px,
        var(--border-hairline) 16px,
        var(--border-hairline) 17px
      );
      opacity: 0.65;
    }

    .rto-level-markers {
      position: absolute;
      inset: 0;
      pointer-events: none;
      z-index: 3;
    }

    .rto-level-marker {
      position: absolute;
      left: 0;
      right: 0;
      height: 2px;
      transform: translateY(50%);
    }
    .rto-level-marker--crit { background: var(--alarm-crit); }
    .rto-level-marker--warn { background: var(--status-warn); }

    .rto-level-ticks {
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      align-items: flex-start;
      height: 68px;
      font-family: var(--font-mono);
      font-size: 9px;
      line-height: 1;
      color: var(--text-muted);
      min-width: 28px;
      user-select: none;
    }

    /* Non-level contextual industrial SVG icon badge */
    .rto-kind-icon {
      width: 40px;
      height: 40px;
      border-radius: var(--radius-xs);
      border: 1px solid var(--border-hairline);
      background: var(--bg-panel);
      display: flex;
      align-items: center;
      justify-content: center;
      color: var(--text-muted);
    }
    .rto-kind-icon--ok   { color: var(--flow-cyan); border-color: var(--flow-cyan-border); background: var(--flow-cyan-bg); }
    .rto-kind-icon--warn { color: var(--status-warn); border-color: var(--status-warn-border); background: var(--status-warn-bg); }
    .rto-kind-icon--low  { color: var(--rto-low); border-color: var(--rto-low-border); background: var(--rto-low-bg); }
    .rto-kind-icon--crit,
    .rto-kind-icon--ack  { color: var(--alarm-crit); border-color: var(--alarm-crit-border); background: var(--alarm-crit-bg); }
    .rto-kind-icon--offline { color: var(--text-disabled); }

    /* ==================== INLINE ACK & SUBMIT PANEL ==================== */
    .rto-ack-box {
      padding: 7px 9px;
      background: var(--bg-panel);
      border-top: 1px dashed var(--border-subtle);
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .rto-ack-box[hidden] {
      display: none;
    }

    .rto-ack-bar {
      display: flex;
      align-items: center;
      gap: 5px;
      min-width: 0;
    }
    .rto-ack-bar[hidden] {
      display: none;
    }

    .rto-ack-input {
      flex: 1 1 auto;
      min-width: 0;
      height: 26px;
      font-size: 11px;
      padding: 0 7px;
    }

    .rto-ack-btn {
      flex-shrink: 0;
      height: 26px;
      padding: 0 8px;
      font-size: 10.5px;
      font-weight: 700;
      white-space: nowrap;
      border-color: var(--alarm-crit-border);
      background: var(--alarm-crit);
      color: #ffffff;
    }
    .rto-ack-btn:hover:not(:disabled) {
      filter: brightness(1.08);
    }
    .rto-ack-btn:disabled {
      opacity: 0.6;
      cursor: not-allowed;
    }

    .rto-card--alarm-unack-medium .rto-ack-btn {
      border-color: var(--status-warn-border);
      background: var(--status-warn);
      color: #ffffff;
    }
    [data-theme="dark"] .rto-card--alarm-unack-medium .rto-ack-btn {
      color: #111419;
    }
    .rto-card--alarm-unack-low .rto-ack-btn {
      border-color: var(--rto-low-border);
      background: var(--rto-low);
      color: #111419;
    }

    .rto-ack-err {
      font-size: 10.5px;
      color: var(--alarm-crit);
      line-height: 1.25;
      font-weight: 500;
    }
    .rto-ack-err[hidden] {
      display: none;
    }

    .rto-ack-hint {
      font-size: 10px;
      color: var(--text-muted);
      line-height: 1.2;
    }
    .rto-ack-hint[hidden] {
      display: none;
    }

    /* ==================== CARD FOOTER (SPARKLINE + META + WRITE) ==================== */
    .rto-card-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 5px 9px;
      background: var(--bg-panel);
      border-top: 1px solid var(--border-hairline);
      min-height: 36px;
    }

    .rto-spark-wrap {
      flex: 1 1 110px;
      min-width: 72px;
      max-width: 170px;
      height: 26px;
      display: flex;
      align-items: center;
    }

    .rto-spark-svg {
      width: 100%;
      height: 26px;
      display: block;
      overflow: visible;
    }

    .rto-spark-line {
      fill: none;
      stroke: var(--flow-cyan);
      stroke-width: 1.6;
      stroke-linejoin: round;
      stroke-linecap: round;
    }
    .rto-spark-area {
      fill: var(--flow-cyan);
      fill-opacity: 0.14;
      stroke: none;
    }
    .rto-spark-dot {
      fill: var(--flow-cyan);
    }

    .rto-spark-svg--crit .rto-spark-line,
    .rto-spark-svg--ack .rto-spark-line { stroke: var(--alarm-crit); }
    .rto-spark-svg--crit .rto-spark-area,
    .rto-spark-svg--ack .rto-spark-area { fill: var(--alarm-crit); }
    .rto-spark-svg--crit .rto-spark-dot,
    .rto-spark-svg--ack .rto-spark-dot  { fill: var(--alarm-crit); }

    .rto-spark-svg--warn .rto-spark-line { stroke: var(--status-warn); }
    .rto-spark-svg--warn .rto-spark-area { fill: var(--status-warn); }
    .rto-spark-svg--warn .rto-spark-dot  { fill: var(--status-warn); }

    .rto-spark-svg--low .rto-spark-line { stroke: var(--rto-low); }
    .rto-spark-svg--low .rto-spark-area { fill: var(--rto-low); }
    .rto-spark-svg--low .rto-spark-dot  { fill: var(--rto-low); }

    .rto-spark-svg--offline .rto-spark-line { stroke: var(--text-disabled); }
    .rto-spark-svg--offline .rto-spark-area { fill: var(--text-disabled); fill-opacity: 0.08; }
    .rto-spark-svg--offline .rto-spark-dot  { fill: var(--text-disabled); }

    .rto-spark-empty {
      stroke: var(--border-hairline);
      stroke-width: 1;
      stroke-dasharray: 3 3;
    }

    .rto-footer-right {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }

    .rto-card-ts {
      font-family: var(--font-mono);
      font-size: 10px;
      color: var(--text-muted);
      white-space: nowrap;
    }

    .rto-ro-label {
      font-size: 9.5px;
      font-weight: 600;
      color: var(--text-disabled);
      text-transform: uppercase;
      letter-spacing: 0.04em;
      white-space: nowrap;
    }

    /* ==================== NUMBERED PAGINATION BAR ==================== */
    .rto-pager {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      padding: 7px 10px;
      background: var(--bg-elevated);
      border-top: 1px solid var(--border-hairline);
      font-size: 11px;
      color: var(--text-secondary);
    }

    .rto-pager-btns {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-wrap: wrap;
    }

    .rto-page-nums {
      display: inline-flex;
      align-items: center;
      gap: 3px;
    }

    .rto-page-btn {
      min-width: 26px;
      height: 24px;
      padding: 0 6px;
      font-family: var(--font-mono);
      font-size: 11px;
      font-weight: 600;
      border: 1px solid var(--border-subtle);
      background: var(--bg-input);
      color: var(--text-secondary);
      border-radius: var(--radius-xs);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }

    .rto-page-btn:hover:not(.active) {
      background: var(--bg-hover);
      color: var(--text-primary);
      border-color: var(--border-strong);
    }

    .rto-page-btn.active {
      background: var(--flow-cyan-bg);
      border-color: var(--flow-cyan-border);
      color: var(--flow-cyan);
      font-weight: 700;
    }

    :root:not([data-theme="dark"]) .rto-page-btn.active,
    [data-theme="light"] .rto-page-btn.active,
    [data-theme="wincc"] .rto-page-btn.active {
      background: var(--flow-cyan);
      border-color: var(--flow-cyan-muted);
      color: #ffffff;
    }

    .rto-page-ellipsis {
      padding: 0 4px;
      color: var(--text-muted);
      font-size: 11px;
      user-select: none;
    }

    /* ==================== LIVE TAG WRITE MODAL ==================== */
    .rto-modal-scrim {
      position: fixed;
      inset: 0;
      background: var(--bg-scrim);
      display: flex;
      align-items: center;
      justify-content: center;
      z-index: 90;
      padding: 16px;
    }

    .rto-modal {
      width: 100%;
      max-width: 430px;
      background: var(--bg-panel);
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-sm);
      overflow: hidden;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.35);
    }

    .rto-modal-head {
      padding: 9px 12px;
      background: var(--bg-elevated);
      border-bottom: 1px solid var(--border-subtle);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    .rto-modal-body {
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    .rto-modal-foot {
      padding: 9px 12px;
      background: var(--bg-elevated);
      border-top: 1px solid var(--border-hairline);
      display: flex;
      justify-content: flex-end;
      gap: 6px;
    }

    .rto-field-label {
      display: block;
      font-size: 10.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--text-secondary);
      margin-bottom: 4px;
    }

    .rto-status-msg {
      font-size: 11px;
      padding: 6px 8px;
      border-radius: var(--radius-xs);
      display: none;
    }

    .rto-status-msg.ok {
      display: block;
      color: var(--status-ok);
      background: var(--status-ok-bg);
      border: 1px solid var(--status-ok-border);
    }

    .rto-status-msg.err {
      display: block;
      color: var(--alarm-crit);
      background: var(--alarm-crit-bg);
      border: 1px solid var(--alarm-crit-border);
    }

    @media (prefers-reduced-motion: reduce) {
      .rto-live-dot,
      .rto-card--alarm-unack-crit,
      .rto-card--alarm-unack-high,
      .rto-card--alarm-unack-medium,
      .rto-card--alarm-unack-low,
      .rto-bell-ringing {
        animation: none;
      }
      .rto-level-fill {
        transition: none;
      }
    }
  `;

  pane.appendChild(style);
}
