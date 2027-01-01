// MERGE AI SCADA — Global ISA-18.2 / Siemens WinCC RT Center-Screen Alarm Annunciator.
// Self-contained browser ES module: ZERO /js/store.js imports, ZERO external deps, ZERO emojis.
// Pure domain state & priority rules live in ./annunciatorDomain.js (strict layer separation).

import {
  ANNUNCIATOR_SEVERITY_META,
  createInitialAnnunciatorState,
  dismissCurrentAnnunciatorAlarms,
  reconcileAnnunciatorState,
  reopenAnnunciatorIfUnack,
  validateAuditComment,
} from './annunciatorDomain.js';
import {
  createInitialHornState,
  getHornToneProfile,
  HORN_MODES,
  reconcileHornState,
  resolveHornDisplaySnapshot,
  silenceCurrentHorn,
  unsilenceHorn,
} from './hornDomain.js';
import { createAlarmSirenAudio } from './sirenAudio.js';

const STYLE_ELEMENT_ID = 'ngxGlobalAlarmAnnunciatorStyles';
const OVERLAY_ELEMENT_ID = 'ngxGlobalAlarmAnnunciator';
const MUTATION_EVENT_NAME = 'ngx-alarms-mutated';

const ALARM_TRIANGLE_SVG =
  '<svg width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">' +
  '<path d="M8 1.6L14.8 13.8H1.2L8 1.6Z"/>' +
  '<line x1="8" y1="6" x2="8" y2="9.8"/>' +
  '<rect x="7.35" y="11.2" width="1.3" height="1.3" fill="currentColor" stroke="none"/>' +
  '</svg>';

const CLOSE_X_SVG =
  '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square" aria-hidden="true">' +
  '<line x1="3.2" y1="3.2" x2="12.8" y2="12.8"/>' +
  '<line x1="12.8" y1="3.2" x2="3.2" y2="12.8"/>' +
  '</svg>';

const CHECK_SVG =
  '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square" aria-hidden="true">' +
  '<polyline points="2.5,8.5 6.2,12.2 13.5,4.2"/>' +
  '</svg>';

const HORN_ON_SVG =
  '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">' +
  '<polygon points="2,6 5.2,6 9.5,2.6 9.5,13.4 5.2,10 2,10"/>' +
  '<path d="M11.6,5.2 C12.8,6.6 12.8,9.4 11.6,10.8"/>' +
  '<path d="M13.4,3.4 C15.2,5.8 15.2,10.2 13.4,12.6"/>' +
  '</svg>';

const HORN_SILENCED_SVG =
  '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">' +
  '<polygon points="2,6 5.2,6 9.5,2.6 9.5,13.4 5.2,10 2,10"/>' +
  '<line x1="11.5" y1="5.5" x2="15" y2="10.5"/>' +
  '<line x1="15" y1="5.5" x2="11.5" y2="10.5"/>' +
  '</svg>';

function escHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDateTime(tsMs) {
  const n = Number(tsMs);
  if (!Number.isFinite(n) || n <= 0) return '—';
  const d = new Date(n);
  return `${d.toLocaleDateString([], { month: '2-digit', day: '2-digit' })} ${d.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })}`;
}

function formatElapsed(raisedAtMs) {
  const n = Number(raisedAtMs);
  if (!Number.isFinite(n) || n <= 0) return '—';
  const sec = Math.max(0, Math.floor((Date.now() - n) / 1000));
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ${sec % 60}s ago`;
  const hr = Math.floor(min / 60);
  return `${hr}h ${min % 60}m ago`;
}

function formatLiveValue(ev) {
  if (!ev) return '—';
  if (String(ev.liveQuality || '').toUpperCase() === 'GOOD' && ev.liveValue !== null && ev.liveValue !== undefined && ev.liveValue !== '') {
    let text;
    if (typeof ev.liveValue === 'boolean') {
      text = ev.liveValue ? 'TRUE' : 'FALSE';
    } else if (typeof ev.liveValue === 'number' && Number.isFinite(ev.liveValue)) {
      text = Number.isInteger(ev.liveValue) ? String(ev.liveValue) : Number(ev.liveValue.toFixed(4)).toString();
    } else {
      text = String(ev.liveValue);
    }
    return ev.unit ? `${text} ${ev.unit}` : text;
  }
  const trig = ev.triggerValue !== null && ev.triggerValue !== undefined && ev.triggerValue !== ''
    ? String(ev.triggerValue)
    : '—';
  const qual = ev.liveQuality ? ` (${ev.liveQuality})` : '';
  return `${trig}${qual}`;
}

function ensureAnnunciatorStyles() {
  if (typeof document === 'undefined') return;
  if (document.getElementById(STYLE_ELEMENT_ID)) return;

  const style = document.createElement('style');
  style.id = STYLE_ELEMENT_ID;
  style.textContent = `
    /* ISA-18.2 / Siemens WinCC RT Professional Global Alarm Annunciator */
    @keyframes ngxAnnBlinkCrit {
      0%   { border-color: #c42b2b; box-shadow: 0 0 0 3px rgba(196, 43, 43, 0.42), 0 18px 46px rgba(15, 21, 30, 0.56); }
      50%  { border-color: #7c1717; box-shadow: 0 0 0 1px rgba(124, 23, 23, 0.25), 0 18px 46px rgba(15, 21, 30, 0.46); }
    }
    @keyframes ngxAnnBlinkHigh {
      0%   { border-color: #c96a0e; box-shadow: 0 0 0 3px rgba(201, 106, 14, 0.38), 0 18px 46px rgba(15, 21, 30, 0.52); }
      50%  { border-color: #7d4006; box-shadow: 0 0 0 1px rgba(125, 64, 6, 0.22), 0 18px 46px rgba(15, 21, 30, 0.44); }
    }
    @keyframes ngxAnnBlinkMed {
      0%   { border-color: #a17c0b; box-shadow: 0 0 0 3px rgba(161, 124, 11, 0.34), 0 18px 46px rgba(15, 21, 30, 0.50); }
      50%  { border-color: #6b5207; box-shadow: 0 0 0 1px rgba(107, 82, 7, 0.20), 0 18px 46px rgba(15, 21, 30, 0.42); }
    }
    @keyframes ngxAnnBlinkLow {
      0%   { border-color: #2d5991; box-shadow: 0 0 0 3px rgba(45, 89, 145, 0.34), 0 18px 46px rgba(15, 21, 30, 0.48); }
      50%  { border-color: #1c3a61; box-shadow: 0 0 0 1px rgba(28, 58, 97, 0.20), 0 18px 46px rgba(15, 21, 30, 0.42); }
    }
    @keyframes ngxAnnHeadBlinkCrit {
      0%   { background: linear-gradient(180deg, #c42b2b 0%, #991f1f 100%); }
      50%  { background: linear-gradient(180deg, #7f1919 0%, #5e1212 100%); }
    }
    @keyframes ngxAnnHeadBlinkHigh {
      0%   { background: linear-gradient(180deg, #c96a0e 0%, #9e5107 100%); }
      50%  { background: linear-gradient(180deg, #8c4807 0%, #6b3605 100%); }
    }
    @keyframes ngxAnnHeadBlinkMed {
      0%   { background: linear-gradient(180deg, #9c790c 0%, #7a5e08 100%); }
      50%  { background: linear-gradient(180deg, #6e5508 0%, #523f06 100%); }
    }
    @keyframes ngxAnnHeadBlinkLow {
      0%   { background: linear-gradient(180deg, #2d5991 0%, #1d406b 100%); }
      50%  { background: linear-gradient(180deg, #21436e 0%, #162e4d 100%); }
    }
    @keyframes ngxAnnDotFlash {
      0%   { opacity: 1; }
      50%  { opacity: 0.22; }
    }

    .ngx-ann-scrim {
      position: fixed;
      inset: 0;
      z-index: 105;
      background: rgba(20, 25, 33, 0.56);
      display: none;
      align-items: center;
      justify-content: center;
      padding: 16px;
      font-family: var(--font-sans, 'Segoe UI', Tahoma, Arial, sans-serif);
      color: #1b222c;
    }
    .ngx-ann-scrim.open {
      display: flex;
    }

    .ngx-ann-dialog {
      width: min(920px, 95vw);
      max-height: 88vh;
      display: flex;
      flex-direction: column;
      background: #f4f6f9;
      border: 3px solid #c42b2b;
      border-radius: 2px;
      overflow: hidden;
    }
    .ngx-ann-dialog.sev-critical { animation: ngxAnnBlinkCrit 1.05s steps(2, start) infinite; }
    .ngx-ann-dialog.sev-high     { animation: ngxAnnBlinkHigh 1.05s steps(2, start) infinite; }
    .ngx-ann-dialog.sev-medium   { animation: ngxAnnBlinkMed  1.05s steps(2, start) infinite; }
    .ngx-ann-dialog.sev-low      { animation: ngxAnnBlinkLow  1.05s steps(2, start) infinite; }

    .ngx-ann-header {
      min-height: 40px;
      padding: 6px 12px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      color: #ffffff;
      border-bottom: 1px solid rgba(0, 0, 0, 0.35);
      user-select: none;
      flex-shrink: 0;
    }
    .ngx-ann-dialog.sev-critical .ngx-ann-header { animation: ngxAnnHeadBlinkCrit 1.05s steps(2, start) infinite; }
    .ngx-ann-dialog.sev-high     .ngx-ann-header { animation: ngxAnnHeadBlinkHigh 1.05s steps(2, start) infinite; }
    .ngx-ann-dialog.sev-medium   .ngx-ann-header { animation: ngxAnnHeadBlinkMed  1.05s steps(2, start) infinite; }
    .ngx-ann-dialog.sev-low      .ngx-ann-header { animation: ngxAnnHeadBlinkLow  1.05s steps(2, start) infinite; }

    .ngx-ann-header-left {
      display: flex;
      align-items: center;
      gap: 9px;
      min-width: 0;
      flex-wrap: wrap;
    }
    .ngx-ann-beacon {
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: #ffffff;
      box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.35);
      animation: ngxAnnDotFlash 1.05s steps(2, start) infinite;
      flex-shrink: 0;
    }
    .ngx-ann-title {
      font-size: 13.5px;
      font-weight: 700;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      white-space: nowrap;
    }
    .ngx-ann-head-pill {
      display: inline-flex;
      align-items: center;
      height: 20px;
      padding: 0 7px;
      border-radius: 1px;
      border: 1px solid rgba(255, 255, 255, 0.45);
      background: rgba(0, 0, 0, 0.26);
      color: #ffffff;
      font-family: var(--font-mono, Consolas, 'Courier New', monospace);
      font-size: 10.5px;
      font-weight: 700;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      white-space: nowrap;
    }
    .ngx-ann-close-x {
      width: 26px;
      height: 26px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      background: rgba(0, 0, 0, 0.24);
      border: 1px solid rgba(255, 255, 255, 0.42);
      border-radius: 1px;
      color: #ffffff;
      cursor: pointer;
      flex-shrink: 0;
    }
    .ngx-ann-close-x:hover:not(:disabled) {
      background: rgba(0, 0, 0, 0.44);
      border-color: #ffffff;
    }

    .ngx-ann-substrip {
      padding: 7px 12px;
      background: #e8edf4;
      border-bottom: 1px solid #a4afbe;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      flex-shrink: 0;
    }
    .ngx-ann-counts {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .ngx-ann-pill {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      height: 20px;
      padding: 0 7px;
      border-radius: 1px;
      border: 1px solid #a4afbe;
      background: #ffffff;
      color: #364252;
      font-family: var(--font-mono, Consolas, 'Courier New', monospace);
      font-size: 10.5px;
      font-weight: 700;
      white-space: nowrap;
    }
    .ngx-ann-pill.p-critical { background: #fceaea; border-color: #df8686; color: #9c1f1f; }
    .ngx-ann-pill.p-high     { background: #fdf2e3; border-color: #df9a4c; color: #9a4f07; }
    .ngx-ann-pill.p-medium   { background: #fbf6e2; border-color: #cfc06d; color: #755906; }
    .ngx-ann-pill.p-low      { background: #e6effa; border-color: #8ab0dd; color: #1d406b; }
    .ngx-ann-pill.p-unack    { background: #fceaea; border-color: #c42b2b; color: #b8242e; }
    .ngx-ann-pill.p-new      { background: #2c3d52; border-color: #1b2736; color: #ffffff; }

    .ngx-ann-body {
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 10px;
      overflow-y: auto;
      min-height: 0;
      flex: 1 1 auto;
    }

    .ngx-ann-hero {
      border: 1px solid #a4afbe;
      border-left: 5px solid #c42b2b;
      background: #ffffff;
      padding: 12px 14px;
      display: flex;
      flex-direction: column;
      gap: 9px;
    }
    .ngx-ann-hero.sev-critical { border-left-color: #c42b2b; background: #fff9f9; }
    .ngx-ann-hero.sev-high     { border-left-color: #c96a0e; background: #fffbf6; }
    .ngx-ann-hero.sev-medium   { border-left-color: #9c790c; background: #fefdf6; }
    .ngx-ann-hero.sev-low      { border-left-color: #2d5991; background: #f8fbff; }

    .ngx-ann-hero-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .ngx-ann-hero-badges {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .ngx-ann-hero-msg {
      font-size: 16px;
      font-weight: 700;
      color: #1b222c;
      line-height: 1.3;
      word-break: break-word;
    }
    .ngx-ann-hero-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 8px;
      padding-top: 8px;
      border-top: 1px solid #d5dce6;
    }
    @media (max-width: 720px) {
      .ngx-ann-hero-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
    .ngx-ann-kv-label {
      font-size: 9.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: #596678;
      margin-bottom: 2px;
    }
    .ngx-ann-kv-val {
      font-size: 12px;
      font-weight: 600;
      color: #1b222c;
      word-break: break-word;
    }
    .ngx-ann-kv-val.mono {
      font-family: var(--font-mono, Consolas, 'Courier New', monospace);
    }
    .ngx-ann-kv-val.big-val {
      font-size: 14.5px;
      font-weight: 700;
      color: #9c1f1f;
    }
    .ngx-ann-hero.sev-high .ngx-ann-kv-val.big-val   { color: #9a4f07; }
    .ngx-ann-hero.sev-medium .ngx-ann-kv-val.big-val { color: #755906; }
    .ngx-ann-hero.sev-low .ngx-ann-kv-val.big-val    { color: #1d406b; }

    .ngx-ann-queue-box {
      border: 1px solid #a4afbe;
      background: #ffffff;
      display: flex;
      flex-direction: column;
    }
    .ngx-ann-queue-head {
      padding: 5px 10px;
      background: linear-gradient(180deg, #dce3ec 0%, #c8d2df 100%);
      border-bottom: 1px solid #a4afbe;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 10.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: #1d242e;
    }
    .ngx-ann-queue-scroll {
      max-height: 220px;
      overflow-y: auto;
    }
    .ngx-ann-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 11px;
    }
    .ngx-ann-table th {
      position: sticky;
      top: 0;
      z-index: 1;
      background: #eef2f7;
      border-bottom: 1px solid #a4afbe;
      padding: 5px 7px;
      text-align: left;
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: #364252;
      white-space: nowrap;
    }
    .ngx-ann-table td {
      padding: 5px 7px;
      border-bottom: 1px solid #e1e6ee;
      color: #1b222c;
      vertical-align: middle;
    }
    .ngx-ann-table tbody tr:hover {
      background: #eef4fb;
    }
    .ngx-ann-table tbody tr.row-sev-critical {
      background: #fff7f7;
    }
    .ngx-ann-table tbody tr.row-sev-critical:hover {
      background: #fdecec;
    }

    .ngx-ann-footer {
      padding: 10px 12px;
      background: #e8edf4;
      border-top: 1px solid #8c97a8;
      display: flex;
      flex-direction: column;
      gap: 8px;
      flex-shrink: 0;
    }
    .ngx-ann-audit-row {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .ngx-ann-audit-label {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 3px 8px;
      background: #fdf2e3;
      border: 1px solid #df9a4c;
      color: #8a4606;
      font-size: 10.5px;
      font-weight: 700;
      letter-spacing: 0.02em;
      white-space: nowrap;
    }
    .ngx-ann-audit-input {
      flex: 1 1 300px;
      min-width: 220px;
      height: 30px;
      padding: 0 8px;
      border: 1px solid #7d8898;
      border-radius: 1px;
      background: #ffffff;
      color: #1b222c;
      font-family: inherit;
      font-size: 12px;
      outline: none;
    }
    .ngx-ann-audit-input:focus {
      border-color: #2d5991;
      box-shadow: 0 0 0 2px rgba(45, 89, 145, 0.22);
    }
    .ngx-ann-audit-input.has-error {
      border-color: #c42b2b;
      background: #fff8f8;
    }

    .ngx-ann-feedback {
      display: none;
      padding: 5px 9px;
      border-radius: 1px;
      font-size: 11px;
      font-weight: 600;
    }
    .ngx-ann-feedback.err {
      display: block;
      background: #fceaea;
      border: 1px solid #df8686;
      color: #9c1f1f;
    }
    .ngx-ann-feedback.ok {
      display: block;
      background: #e6f4ea;
      border: 1px solid #7ec495;
      color: #175c2e;
    }

    .ngx-ann-actions {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .ngx-ann-action-note {
      font-size: 10.5px;
      color: #4a5869;
    }
    .ngx-ann-btn-group {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .ngx-ann-btn {
      height: 28px;
      padding: 0 11px;
      border-radius: 1px;
      border: 1px solid #7d8898;
      background: linear-gradient(180deg, #f8f9fb 0%, #d9e0ea 100%);
      color: #1b222c;
      font-family: inherit;
      font-size: 11.5px;
      font-weight: 600;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      cursor: pointer;
      white-space: nowrap;
    }
    .ngx-ann-btn:hover:not(:disabled) {
      background: linear-gradient(180deg, #ffffff 0%, #e4ebf4 100%);
      border-color: #596678;
    }
    .ngx-ann-btn:disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }
    .ngx-ann-btn.sm {
      height: 22px;
      padding: 0 8px;
      font-size: 10.5px;
    }
    .ngx-ann-btn.ack-primary {
      background: linear-gradient(180deg, #27914c 0%, #1f7a3e 100%);
      border-color: #15582c;
      color: #ffffff;
    }
    .ngx-ann-btn.ack-primary:hover:not(:disabled) {
      background: linear-gradient(180deg, #2ea357 0%, #248a46 100%);
      border-color: #114723;
    }
    .ngx-ann-btn.nav-primary {
      background: linear-gradient(180deg, #4b7bb5 0%, #2d5991 100%);
      border-color: #1d406b;
      color: #ffffff;
    }
    .ngx-ann-btn.nav-primary:hover:not(:disabled) {
      background: linear-gradient(180deg, #5989c4 0%, #3466a3 100%);
    }
    .ngx-ann-btn.horn-active {
      background: linear-gradient(180deg, #d97a19 0%, #b8610d 100%);
      border-color: #7d4006;
      color: #ffffff;
    }
    .ngx-ann-btn.horn-active:hover:not(:disabled) {
      background: linear-gradient(180deg, #e58826 0%, #c96a0e 100%);
      border-color: #633204;
    }
    .ngx-ann-btn.horn-locked {
      background: linear-gradient(180deg, #c42b2b 0%, #991f1f 100%);
      border-color: #6b1414;
      color: #ffffff;
    }
    .ngx-ann-btn.horn-locked:hover:not(:disabled) {
      background: linear-gradient(180deg, #d43535 0%, #ad2424 100%);
    }
    .ngx-ann-btn.horn-silenced {
      background: #e8edf4;
      border-color: #8c97a8;
      color: #4a5869;
    }
    .ngx-ann-substrip-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
  `;
  document.head.appendChild(style);
}

/**
 * Install the Global ISA-18.2 Center-Screen Alarm Annunciator on the active SCADA runtime shell.
 *
 * @param {{
 *   projectId: string,
 *   apiBase?: string,
 *   getActor?: () => string,
 *   canAccessAlarms?: () => boolean,
 *   onOpenAlarmsView?: () => void,
 *   onAlarmMutated?: () => void,
 *   onCountsUpdated?: ((counts: { activeCount?: number, unackCount: number }) => void) | null,
 *   onHornStateChange?: ((hornSnapshot: ReturnType<typeof resolveHornDisplaySnapshot>) => void) | null,
 *   showToast?: ((msg: string, ms?: number) => void) | null,
 *   pollIntervalMs?: number,
 * }} options
 */
export function installGlobalAlarmAnnunciator({
  projectId,
  apiBase = '/api/modules/alarms',
  getActor = () => 'operator',
  canAccessAlarms = () => true,
  onOpenAlarmsView = () => {},
  onAlarmMutated = () => {},
  onCountsUpdated = null,
  onHornStateChange = null,
  showToast = null,
  pollIntervalMs = 2000,
} = {}) {
  const cleanProjectId = String(projectId || '').trim();
  const cleanApiBase = String(apiBase || '/api/modules/alarms').replace(/\/+$/, '');
  if (!cleanProjectId || typeof document === 'undefined') {
    const emptyHorn = resolveHornDisplaySnapshot(createInitialHornState());
    return {
      syncNow: async () => {},
      openIfUnack: () => false,
      silenceHorn: () => emptyHorn,
      unsilenceHorn: () => emptyHorn,
      unlockAudio: async () => false,
      getHornStatus: () => emptyHorn,
      getState: () => createInitialAnnunciatorState(),
      destroy: () => {},
    };
  }

  ensureAnnunciatorStyles();

  // Remove any stale singleton instance if re-initialized
  const existingEl = document.getElementById(OVERLAY_ELEMENT_ID);
  if (existingEl) {
    existingEl.remove();
  }

  let destroyed = false;
  let pollTimer = null;
  let eventSource = null;
  let sseConnected = false;
  let sseEverOpened = false;
  let pollInFlight = false;
  let resyncQueued = false;
  let ackInFlight = false;
  let authHalted = false;
  let activeAbort = null;
  let state = createInitialAnnunciatorState();
  let hornState = createInitialHornState();
  let lastHornSnapshot = resolveHornDisplaySnapshot(hornState);

  const safeFallbackInterval = Number.isFinite(Number(pollIntervalMs)) && Number(pollIntervalMs) >= 1000
    ? Number(pollIntervalMs)
    : 2000;
  const SSE_SAFETY_NET_MS = 10000;

  function stopPollTimer() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function closeEventSource() {
    sseConnected = false;
    if (eventSource) {
      try {
        eventSource.close();
      } catch {
        // Ignore EventSource close errors
      }
      eventSource = null;
    }
  }

  const sirenAudio = createAlarmSirenAudio({
    onStatusChange: () => {
      applyHornOutputAndNotify();
    },
  });

  const scrim = document.createElement('div');
  scrim.id = OVERLAY_ELEMENT_ID;
  scrim.className = 'ngx-ann-scrim';
  scrim.setAttribute('role', 'alertdialog');
  scrim.setAttribute('aria-modal', 'true');
  scrim.setAttribute('aria-labelledby', 'ngxAnnDialogTitle');
  scrim.setAttribute('aria-hidden', 'true');

  scrim.innerHTML = `
    <div class="ngx-ann-dialog sev-critical" data-ann-dialog>
      <div class="ngx-ann-header">
        <div class="ngx-ann-header-left">
          <span class="ngx-ann-beacon" aria-hidden="true"></span>
          <span style="display:inline-flex;align-items:center;" aria-hidden="true">${ALARM_TRIANGLE_SVG}</span>
          <span class="ngx-ann-title" id="ngxAnnDialogTitle">ISA-18.2 Active Alarm Alert</span>
          <span class="ngx-ann-head-pill" data-ann-highest-pill>P1 CRITICAL</span>
          <span class="ngx-ann-head-pill" data-ann-unack-pill>0 UNACKNOWLEDGED</span>
        </div>
        <button type="button" class="ngx-ann-close-x" data-ann-dismiss title="Close alert popup (alarms remain unacknowledged in Alarms section)" aria-label="Dismiss alarm alert popup">
          ${CLOSE_X_SVG}
        </button>
      </div>

      <div class="ngx-ann-substrip">
        <div class="ngx-ann-counts" data-ann-counts></div>
        <div class="ngx-ann-substrip-actions">
          <button type="button" class="ngx-ann-btn sm horn-active" data-ann-horn-btn style="display:none;" title="Silence audible horn without acknowledging alarm (new alarms re-sound automatically)">
            <span data-ann-horn-icon style="display:inline-flex;align-items:center;">${HORN_ON_SVG}</span>
            <span data-ann-horn-label>Silence Horn</span>
          </button>
          <button type="button" class="ngx-ann-btn sm nav-primary" data-ann-open-view>
            Open Alarms (ISA-18.2)
          </button>
        </div>
      </div>

      <div class="ngx-ann-body">
        <div class="ngx-ann-hero sev-critical" data-ann-hero></div>
        <div class="ngx-ann-queue-box">
          <div class="ngx-ann-queue-head">
            <span>Active Unacknowledged Queue (Priority Ordered: Critical → High → Medium → Low)</span>
            <span class="mono" data-ann-queue-count>0 Active</span>
          </div>
          <div class="ngx-ann-queue-scroll">
            <table class="ngx-ann-table">
              <thead>
                <tr>
                  <th>Priority</th>
                  <th>State</th>
                  <th>Rule / Message</th>
                  <th>Tag Name</th>
                  <th>Device</th>
                  <th>Live / Trigger</th>
                  <th>Condition</th>
                  <th>Raised</th>
                  <th style="text-align:right;">Action</th>
                </tr>
              </thead>
              <tbody data-ann-tbody></tbody>
            </table>
          </div>
        </div>
      </div>

      <div class="ngx-ann-footer">
        <div class="ngx-ann-audit-row">
          <label class="ngx-ann-audit-label" for="ngxAnnCommentInput">ISA-18.2 Audit Comment Required *</label>
          <input
            id="ngxAnnCommentInput"
            type="text"
            class="ngx-ann-audit-input"
            data-ann-comment
            maxlength="500"
            autocomplete="off"
            placeholder="Enter mandatory operator audit comment before acknowledging..."
          />
        </div>
        <div class="ngx-ann-feedback" data-ann-feedback role="alert"></div>
        <div class="ngx-ann-actions">
          <span class="ngx-ann-action-note">
            Closing this alert keeps alarms <strong>ACTIVE UNACK</strong> in <strong>Alarms (ISA-18.2) → Active Triggered</strong>. New alarms will re-open this alert automatically.
          </span>
          <div class="ngx-ann-btn-group">
            <button type="button" class="ngx-ann-btn" data-ann-dismiss-btn>Close / Dismiss</button>
            <button type="button" class="ngx-ann-btn ack-primary" data-ann-ack-primary>
              ${CHECK_SVG}
              <span data-ann-ack-primary-label>Acknowledge Alarm</span>
            </button>
            <button type="button" class="ngx-ann-btn ack-primary" data-ann-ack-all style="display:none;">
              ${CHECK_SVG}
              <span data-ann-ack-all-label>Acknowledge All</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(scrim);

  const refs = {
    dialog: scrim.querySelector('[data-ann-dialog]'),
    highestPill: scrim.querySelector('[data-ann-highest-pill]'),
    unackPill: scrim.querySelector('[data-ann-unack-pill]'),
    countsHost: scrim.querySelector('[data-ann-counts]'),
    heroHost: scrim.querySelector('[data-ann-hero]'),
    queueCount: scrim.querySelector('[data-ann-queue-count]'),
    tbody: scrim.querySelector('[data-ann-tbody]'),
    commentInput: scrim.querySelector('[data-ann-comment]'),
    feedback: scrim.querySelector('[data-ann-feedback]'),
    dismissTopBtn: scrim.querySelector('[data-ann-dismiss]'),
    dismissFootBtn: scrim.querySelector('[data-ann-dismiss-btn]'),
    hornBtn: scrim.querySelector('[data-ann-horn-btn]'),
    hornIcon: scrim.querySelector('[data-ann-horn-icon]'),
    hornLabel: scrim.querySelector('[data-ann-horn-label]'),
    openViewBtn: scrim.querySelector('[data-ann-open-view]'),
    ackPrimaryBtn: scrim.querySelector('[data-ann-ack-primary]'),
    ackPrimaryLabel: scrim.querySelector('[data-ann-ack-primary-label]'),
    ackAllBtn: scrim.querySelector('[data-ann-ack-all]'),
    ackAllLabel: scrim.querySelector('[data-ann-ack-all-label]'),
  };

  function renderHornControls(snapshot) {
    const btn = refs.hornBtn;
    if (!btn || !snapshot) return;
    if (snapshot.mode === HORN_MODES.SOUNDING) {
      btn.style.display = 'inline-flex';
      btn.className = 'ngx-ann-btn sm horn-active';
      btn.disabled = false;
      btn.title = `Silence ${snapshot.toneLabel || 'Alarm Horn'} without acknowledging (new alarms re-sound automatically)`;
      if (refs.hornIcon) refs.hornIcon.innerHTML = HORN_ON_SVG;
      if (refs.hornLabel) {
        refs.hornLabel.textContent = snapshot.priorityCode
          ? `Silence Horn (${snapshot.priorityCode})`
          : 'Silence Horn';
      }
    } else if (snapshot.mode === HORN_MODES.AUDIO_LOCKED) {
      btn.style.display = 'inline-flex';
      btn.className = 'ngx-ann-btn sm horn-locked';
      btn.disabled = false;
      btn.title = 'Browser blocked autoplay audio — click to enable alarm horn sound';
      if (refs.hornIcon) refs.hornIcon.innerHTML = HORN_SILENCED_SVG;
      if (refs.hornLabel) refs.hornLabel.textContent = 'Enable Horn Audio';
    } else if (snapshot.mode === HORN_MODES.SILENCED) {
      btn.style.display = 'inline-flex';
      btn.className = 'ngx-ann-btn sm horn-silenced';
      btn.disabled = false;
      btn.title = 'Horn silenced for current alarms (alarms remain ACTIVE UNACK; click to re-test horn)';
      if (refs.hornIcon) refs.hornIcon.innerHTML = HORN_SILENCED_SVG;
      if (refs.hornLabel) refs.hornLabel.textContent = 'Horn Silenced';
    } else {
      btn.style.display = 'none';
    }
  }

  function applyHornOutputAndNotify() {
    if (destroyed) return lastHornSnapshot;
    const toneProfile = hornState.shouldSound ? getHornToneProfile(hornState.activeSeverity) : null;
    sirenAudio.setProfile(toneProfile);
    lastHornSnapshot = resolveHornDisplaySnapshot(hornState, sirenAudio.getStatus());
    renderHornControls(lastHornSnapshot);
    if (typeof onHornStateChange === 'function') {
      try {
        onHornStateChange(lastHornSnapshot);
      } catch {
        // Ignore host horn observer errors
      }
    }
    return lastHornSnapshot;
  }

  function handleSilenceHorn() {
    if (destroyed) return lastHornSnapshot;
    if (!hornState.shouldSound) return lastHornSnapshot;
    hornState = silenceCurrentHorn(hornState);
    const snap = applyHornOutputAndNotify();
    if (typeof showToast === 'function') {
      showToast('Alarm horn silenced for current alarms. Alarms remain ACTIVE UNACK; new alarms will re-sound horn.', 3600);
    }
    return snap;
  }

  function handleUnsilenceHorn() {
    if (destroyed) return lastHornSnapshot;
    if (!hornState.hasUnack) return lastHornSnapshot;
    hornState = unsilenceHorn(hornState);
    void sirenAudio.unlock();
    return applyHornOutputAndNotify();
  }

  async function handleUnlockAudio() {
    if (destroyed) return false;
    const ok = await sirenAudio.unlock();
    applyHornOutputAndNotify();
    return ok;
  }

  function setFeedback(type, message) {
    if (!refs.feedback) return;
    if (!message) {
      refs.feedback.className = 'ngx-ann-feedback';
      refs.feedback.textContent = '';
      refs.commentInput?.classList.remove('has-error');
      return;
    }
    refs.feedback.className = `ngx-ann-feedback ${type === 'ok' ? 'ok' : 'err'}`;
    refs.feedback.textContent = String(message);
    if (type !== 'ok') {
      refs.commentInput?.classList.add('has-error');
    } else {
      refs.commentInput?.classList.remove('has-error');
    }
  }

  function setControlsDisabled(disabled) {
    if (refs.ackPrimaryBtn) refs.ackPrimaryBtn.disabled = disabled;
    if (refs.ackAllBtn) refs.ackAllBtn.disabled = disabled;
    if (refs.dismissTopBtn) refs.dismissTopBtn.disabled = disabled;
    if (refs.dismissFootBtn) refs.dismissFootBtn.disabled = disabled;
    if (refs.tbody) {
      refs.tbody.querySelectorAll('[data-ann-row-ack]').forEach((btn) => {
        btn.disabled = disabled;
      });
    }
  }

  function renderInPlace() {
    const wasOpen = scrim.classList.contains('open');
    if (!state.isOpen || state.alarms.length === 0) {
      scrim.classList.remove('open');
      scrim.setAttribute('aria-hidden', 'true');
      if (wasOpen) {
        setFeedback('', '');
      }
      if (state.alarms.length === 0 && refs.commentInput) {
        refs.commentInput.value = '';
      }
      return;
    }

    const { summary, alarms, undismissedIds } = state;
    const highest = summary.highestSeverity || 'high';
    const highestMeta = ANNUNCIATOR_SEVERITY_META[highest] || ANNUNCIATOR_SEVERITY_META.high;
    const topAlarm = alarms[0];
    const topMeta = ANNUNCIATOR_SEVERITY_META[topAlarm.severity] || ANNUNCIATOR_SEVERITY_META.high;

    // Update blinking frame severity class without replacing DOM shell or comment input
    refs.dialog.className = `ngx-ann-dialog sev-${highest}`;
    refs.highestPill.textContent = `${highestMeta.priorityCode} ${highestMeta.label}`;
    refs.unackPill.textContent = `${summary.total} UNACKNOWLEDGED`;

    refs.countsHost.innerHTML = `
      <span class="ngx-ann-pill ${summary.critical > 0 ? 'p-critical' : ''}">CRITICAL: ${summary.critical}</span>
      <span class="ngx-ann-pill ${summary.high > 0 ? 'p-high' : ''}">HIGH: ${summary.high}</span>
      <span class="ngx-ann-pill ${summary.medium > 0 ? 'p-medium' : ''}">MEDIUM: ${summary.medium}</span>
      <span class="ngx-ann-pill ${summary.low > 0 ? 'p-low' : ''}">LOW: ${summary.low}</span>
    `;

    // Hero focus banner for #1 highest-priority unacknowledged alarm
    const isTopNew = undismissedIds.has(topAlarm.id);
    refs.heroHost.className = `ngx-ann-hero sev-${topAlarm.severity}`;
    refs.heroHost.innerHTML = `
      <div class="ngx-ann-hero-top">
        <div class="ngx-ann-hero-badges">
          <span class="ngx-ann-pill p-${escHtml(topAlarm.severity)}">${escHtml(topMeta.priorityCode)} · ${escHtml(topMeta.label)}</span>
          <span class="ngx-ann-pill p-unack">ACTIVE UNACK</span>
          ${isTopNew ? '<span class="ngx-ann-pill p-new">NEW</span>' : ''}
        </div>
        <span class="mono" style="font-size:11px;color:#4a5869;">Raised ${escHtml(formatDateTime(topAlarm.raisedAtMs))} (${escHtml(formatElapsed(topAlarm.raisedAtMs))})</span>
      </div>
      <div class="ngx-ann-hero-msg">${escHtml(topAlarm.ruleName || topAlarm.tagName || 'Active Alarm')}</div>
      <div class="ngx-ann-hero-grid">
        <div>
          <div class="ngx-ann-kv-label">Tag Name</div>
          <div class="ngx-ann-kv-val mono">${escHtml(topAlarm.tagName || '—')}</div>
        </div>
        <div>
          <div class="ngx-ann-kv-label">Device</div>
          <div class="ngx-ann-kv-val">${escHtml(topAlarm.deviceName || '—')}</div>
        </div>
        <div>
          <div class="ngx-ann-kv-label">Live / Trigger Value</div>
          <div class="ngx-ann-kv-val mono big-val">${escHtml(formatLiveValue(topAlarm))}</div>
        </div>
        <div>
          <div class="ngx-ann-kv-label">Alarm Condition</div>
          <div class="ngx-ann-kv-val mono">${escHtml(topAlarm.thresholdText || '—')}</div>
        </div>
      </div>
    `;

    // Priority-sorted table of all active unacknowledged alarms
    refs.queueCount.textContent = `${alarms.length} Unacknowledged`;
    refs.tbody.innerHTML = alarms.map((ev) => {
      const meta = ANNUNCIATOR_SEVERITY_META[ev.severity] || ANNUNCIATOR_SEVERITY_META.high;
      const isNew = undismissedIds.has(ev.id);
      return `
        <tr class="row-sev-${escHtml(ev.severity)}">
          <td><span class="ngx-ann-pill p-${escHtml(ev.severity)}">${escHtml(meta.priorityCode)} ${escHtml(meta.label)}</span></td>
          <td>
            <span class="ngx-ann-pill p-unack">UNACK</span>
            ${isNew ? '<span class="ngx-ann-pill p-new" style="margin-left:3px;">NEW</span>' : ''}
          </td>
          <td><strong>${escHtml(ev.ruleName || '—')}</strong></td>
          <td class="mono">${escHtml(ev.tagName || '—')}</td>
          <td>${escHtml(ev.deviceName || '—')}</td>
          <td class="mono" style="font-weight:700;">${escHtml(formatLiveValue(ev))}</td>
          <td class="mono">${escHtml(ev.thresholdText || '—')}</td>
          <td class="mono" style="white-space:nowrap;">${escHtml(formatDateTime(ev.raisedAtMs))}</td>
          <td style="text-align:right;">
            <button type="button" class="ngx-ann-btn sm ack-primary" data-ann-row-ack="${escHtml(ev.id)}" ${ackInFlight ? 'disabled' : ''}>
              Ack
            </button>
          </td>
        </tr>
      `;
    }).join('');

    // Primary / Bulk Ack footer buttons
    if (alarms.length === 1) {
      refs.ackPrimaryLabel.textContent = 'Acknowledge Alarm';
      refs.ackAllBtn.style.display = 'none';
    } else {
      refs.ackPrimaryLabel.textContent = `Ack Top (${topMeta.priorityCode})`;
      refs.ackAllBtn.style.display = 'inline-flex';
      refs.ackAllLabel.textContent = `Acknowledge All (${alarms.length})`;
    }

    scrim.classList.add('open');
    scrim.setAttribute('aria-hidden', 'false');
    setControlsDisabled(ackInFlight);

    if (!wasOpen) {
      // Focus audit comment field only on initial open so operator can type immediately
      try {
        refs.commentInput?.focus({ preventScroll: true });
      } catch {
        // Ignore focus errors in restricted environments
      }
    }
  }

  async function apiJson(subPath, options = {}) {
    const res = await fetch(`${cleanApiBase}${subPath}`, {
      credentials: 'same-origin',
      cache: 'no-store',
      ...options,
      headers: {
        Accept: 'application/json',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {}),
      },
    });
    if (res.status === 401 || res.status === 403) {
      const data = await res.json().catch(() => ({}));
      const err = new Error(data?.error || `Alarm API access denied (HTTP ${res.status}).`);
      err.status = res.status;
      throw err;
    }
    const json = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    if (!res.ok || json.ok === false) {
      const err = new Error(json?.error || `Alarm request failed (HTTP ${res.status}).`);
      err.status = res.status;
      throw err;
    }
    return json;
  }

  async function syncNow() {
    if (destroyed || authHalted) return;
    if (pollInFlight) {
      resyncQueued = true;
      return;
    }
    if (typeof canAccessAlarms === 'function' && !canAccessAlarms()) return;

    pollInFlight = true;
    resyncQueued = false;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    activeAbort = controller;

    try {
      const qs = new URLSearchParams({
        projectId: cleanProjectId,
        state: 'unack',
        page: '1',
        limit: '200',
      });
      const data = await apiJson(`/events?${qs.toString()}`, {
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (destroyed) return;

      const items = Array.isArray(data?.items) ? data.items : [];
      state = reconcileAnnunciatorState(state, items);
      hornState = reconcileHornState(hornState, items);
      applyHornOutputAndNotify();
      renderInPlace();

      if (typeof onCountsUpdated === 'function') {
        try {
          onCountsUpdated({ unackCount: state.summary.total });
        } catch {
          // Ignore callback error
        }
      }
    } catch (err) {
      if (destroyed || err?.name === 'AbortError') return;
      if (err?.status === 401 || err?.status === 403) {
        authHalted = true;
        closeEventSource();
        stopPollTimer();
        state = createInitialAnnunciatorState();
        hornState = createInitialHornState();
        applyHornOutputAndNotify();
        renderInPlace();
      }
      // Transient network errors silently retry on next interval tick
    } finally {
      if (activeAbort === controller) {
        activeAbort = null;
      }
      pollInFlight = false;
      if (resyncQueued && !destroyed && !authHalted) {
        resyncQueued = false;
        void syncNow();
      }
    }
  }

  function notifyMutation() {
    try {
      window.dispatchEvent(new CustomEvent(MUTATION_EVENT_NAME, {
        detail: { projectId: cleanProjectId, source: 'annunciator' },
      }));
    } catch {
      // Ignore event dispatch errors
    }
    try {
      onAlarmMutated();
    } catch {
      // Ignore host callback error
    }
  }

  async function acknowledgeSingle(eventId) {
    if (ackInFlight || destroyed || !eventId) return;
    const validation = validateAuditComment(refs.commentInput?.value);
    if (!validation.ok) {
      setFeedback('err', validation.error);
      refs.commentInput?.focus();
      return;
    }

    ackInFlight = true;
    setControlsDisabled(true);
    setFeedback('', '');

    try {
      await apiJson(`/events/${encodeURIComponent(eventId)}/ack`, {
        method: 'POST',
        body: JSON.stringify({
          projectId: cleanProjectId,
          comment: validation.comment,
          actor: String(getActor?.() || 'operator'),
        }),
      });
      if (destroyed) return;
      if (typeof showToast === 'function') {
        showToast('Alarm acknowledged with ISA-18.2 audit comment.', 3200);
      }
      setFeedback('ok', 'Alarm acknowledged with ISA-18.2 audit comment.');
      notifyMutation();
      await syncNow();
      if (!state.isOpen && refs.commentInput) {
        refs.commentInput.value = '';
      }
    } catch (err) {
      if (!destroyed) {
        setFeedback('err', err?.message || 'Failed to acknowledge alarm.');
      }
    } finally {
      ackInFlight = false;
      if (!destroyed) {
        setControlsDisabled(false);
      }
    }
  }

  async function acknowledgeAllVisible() {
    if (ackInFlight || destroyed || state.alarms.length === 0) return;
    const validation = validateAuditComment(refs.commentInput?.value);
    if (!validation.ok) {
      setFeedback('err', validation.error);
      refs.commentInput?.focus();
      return;
    }

    const eventIds = state.alarms.map((a) => a.id);
    ackInFlight = true;
    setControlsDisabled(true);
    setFeedback('', '');

    try {
      const res = await apiJson('/events/ack-bulk', {
        method: 'POST',
        body: JSON.stringify({
          projectId: cleanProjectId,
          eventIds,
          comment: validation.comment,
          actor: String(getActor?.() || 'operator'),
        }),
      });
      if (destroyed) return;
      const count = Number(res?.acknowledgedCount || 0);
      const msg = count > 0
        ? `Acknowledged ${count} alarm(s) with ISA-18.2 audit comment.`
        : 'No unacknowledged alarms remained to acknowledge.';
      if (typeof showToast === 'function') {
        showToast(msg, 3500);
      }
      setFeedback('ok', msg);
      notifyMutation();
      await syncNow();
      if (!state.isOpen && refs.commentInput) {
        refs.commentInput.value = '';
      }
    } catch (err) {
      if (!destroyed) {
        setFeedback('err', err?.message || 'Failed to acknowledge alarms.');
      }
    } finally {
      ackInFlight = false;
      if (!destroyed) {
        setControlsDisabled(false);
      }
    }
  }

  function handleDismiss() {
    if (ackInFlight || destroyed) return;
    // Strict ISA-18.2: closing the center alert NEVER silences the audible horn or acknowledges alarms.
    state = dismissCurrentAnnunciatorAlarms(state);
    renderInPlace();
    if (typeof showToast === 'function') {
      const hornSuffix = hornState.shouldSound
        ? ' Horn remains active until silenced or acknowledged.'
        : '';
      showToast(`Alarm alert dismissed. Alarms remain ACTIVE UNACK in Alarms (ISA-18.2).${hornSuffix}`, 3800);
    }
  }

  function handleOpenAlarmsView() {
    if (ackInFlight || destroyed) return;
    state = dismissCurrentAnnunciatorAlarms(state);
    renderInPlace();
    try {
      onOpenAlarmsView();
    } catch {
      // Ignore navigation callback error
    }
  }

  function handleKeyDown(e) {
    if (destroyed || !state.isOpen) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation?.();
      handleDismiss();
    }
  }

  function handleExternalMutation(e) {
    if (destroyed) return;
    if (e?.detail?.source === 'annunciator') return;
    if (e?.detail?.projectId && String(e.detail.projectId) !== cleanProjectId) return;
    void syncNow();
  }

  // Event wiring
  refs.dismissTopBtn?.addEventListener('click', handleDismiss);
  refs.dismissFootBtn?.addEventListener('click', handleDismiss);
  refs.hornBtn?.addEventListener('click', () => {
    const mode = lastHornSnapshot?.mode;
    if (mode === HORN_MODES.AUDIO_LOCKED) {
      void handleUnlockAudio();
    } else if (mode === HORN_MODES.SOUNDING) {
      handleSilenceHorn();
    } else if (mode === HORN_MODES.SILENCED) {
      handleUnsilenceHorn();
    }
  });
  refs.openViewBtn?.addEventListener('click', handleOpenAlarmsView);
  refs.commentInput?.addEventListener('input', () => {
    if (refs.feedback?.classList.contains('err')) {
      setFeedback('', '');
    }
  });
  refs.commentInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !ackInFlight && state.alarms.length === 1) {
      e.preventDefault();
      void acknowledgeSingle(state.alarms[0].id);
    }
  });
  refs.ackPrimaryBtn?.addEventListener('click', () => {
    if (state.alarms.length > 0) {
      void acknowledgeSingle(state.alarms[0].id);
    }
  });
  refs.ackAllBtn?.addEventListener('click', () => {
    void acknowledgeAllVisible();
  });
  refs.tbody?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-ann-row-ack]');
    if (!btn) return;
    const id = btn.getAttribute('data-ann-row-ack');
    if (id) void acknowledgeSingle(id);
  });

  function scheduleFallbackPoll() {
    stopPollTimer();
    if (destroyed || authHalted) return;
    const intervalMs = sseConnected ? SSE_SAFETY_NET_MS : safeFallbackInterval;
    pollTimer = setInterval(() => {
      if (destroyed || authHalted) {
        stopPollTimer();
        return;
      }
      void syncNow();
    }, intervalMs);
  }

  function connectEventSource() {
    if (destroyed || authHalted) return;
    if (typeof EventSource !== 'function') return;
    if (typeof canAccessAlarms === 'function' && !canAccessAlarms()) return;
    closeEventSource();

    const streamUrl = `${cleanApiBase}/stream?projectId=${encodeURIComponent(cleanProjectId)}`;
    try {
      const es = new EventSource(streamUrl, { withCredentials: true });
      eventSource = es;

      const handleStreamOpen = () => {
        if (destroyed || authHalted || eventSource !== es) return;
        const wasDisconnected = !sseConnected && sseEverOpened;
        sseConnected = true;
        sseEverOpened = true;
        scheduleFallbackPoll();
        if (wasDisconnected) {
          void syncNow();
        }
      };

      es.onopen = handleStreamOpen;
      es.addEventListener('connected', handleStreamOpen);

      es.addEventListener('alarm-change', () => {
        if (destroyed || authHalted || eventSource !== es) return;
        if (!sseConnected) {
          sseConnected = true;
          sseEverOpened = true;
          scheduleFallbackPoll();
        }
        // Instant real-time sync (<50ms) for center blinking popup & audible horn
        void syncNow();
      });

      es.onerror = () => {
        if (destroyed || eventSource !== es) return;
        if (authHalted) {
          closeEventSource();
          stopPollTimer();
          return;
        }
        if (sseConnected) {
          sseConnected = false;
          scheduleFallbackPoll();
        }
      };
    } catch {
      // EventSource initialization failed; fast fallback timer remains active
      sseConnected = false;
    }
  }

  document.addEventListener('keydown', handleKeyDown, true);
  window.addEventListener(MUTATION_EVENT_NAME, handleExternalMutation);

  // Start immediate sync, real-time SSE stream, and fallback safety-net reconciliation timer
  void syncNow();
  scheduleFallbackPoll();
  connectEventSource();

  return {
    syncNow,
    openIfUnack() {
      if (destroyed) return false;
      state = reopenAnnunciatorIfUnack(state);
      renderInPlace();
      return state.isOpen;
    },
    silenceHorn: handleSilenceHorn,
    unsilenceHorn: handleUnsilenceHorn,
    unlockAudio: handleUnlockAudio,
    getHornStatus() {
      return lastHornSnapshot;
    },
    getState() {
      return state;
    },
    destroy() {
      destroyed = true;
      closeEventSource();
      stopPollTimer();
      if (activeAbort) {
        try { activeAbort.abort(); } catch {}
        activeAbort = null;
      }
      sirenAudio.destroy();
      document.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener(MUTATION_EVENT_NAME, handleExternalMutation);
      scrim.remove();
    },
  };
}
