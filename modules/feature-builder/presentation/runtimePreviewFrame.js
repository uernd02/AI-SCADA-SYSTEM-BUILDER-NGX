// Presentation Layer — WinCC-Framed Client Runtime Preview Container
// Imports strictly from ../domain/featureWorkspaceLayout.js and ../../../js/wincc-icons.js.

import {
  normalizePreviewTheme,
  resolvePreviewSpec,
} from '../domain/featureWorkspaceLayout.js';
import { winccIcon } from '../../../js/wincc-icons.js';

const STYLE_ATTR = 'data-fb-preview-frame-style';

function escHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const RUNTIME_PREVIEW_FRAME_STYLES = `
  .fb-preview-frame {
    display: flex;
    flex-direction: column;
    flex: 1 1 0;
    min-height: 180px;
    min-width: 0;
    border: 1px solid #8f9cad;
    border-radius: 1px;
    background: #eef2f6;
    overflow: hidden;
  }
  .fb-preview-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-height: 28px;
    padding: 3px 8px;
    background: linear-gradient(180deg, #e7ecf3 0%, #d5dde8 100%);
    border-bottom: 1px solid #9aa6b7;
    flex-shrink: 0;
  }
  .fb-preview-bar-left {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    flex: 1 1 auto;
  }
  .fb-preview-bar-ico {
    display: inline-flex;
    align-items: center;
    color: #2c3d52;
    flex-shrink: 0;
  }
  .fb-preview-bar-title {
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.03em;
    text-transform: uppercase;
    color: #1d242e;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .fb-preview-status-badge {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 18px;
    padding: 0 6px;
    border-radius: 1px;
    font-size: 9.5px;
    font-weight: 700;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    white-space: nowrap;
    flex-shrink: 0;
    border: 1px solid #a4afbe;
    background: #eef1f6;
    color: #4f5e71;
  }
  .fb-preview-status-badge.is-ok {
    border-color: #7ec495;
    background: #e6f4ea;
    color: #175c2f;
  }
  .fb-preview-status-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #7d8898;
    flex-shrink: 0;
  }
  .fb-preview-status-badge.is-ok .fb-preview-status-dot {
    background: #1f7a3e;
  }
  .fb-preview-bar-right {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }
  .fb-preview-theme-seg {
    display: inline-flex;
    align-items: center;
    border: 1px solid #8c97a8;
    border-radius: 1px;
    background: #f4f6f9;
    overflow: hidden;
  }
  .fb-preview-theme-btn {
    height: 20px;
    padding: 0 7px;
    border: none;
    background: transparent;
    color: #364252;
    font-family: inherit;
    font-size: 10.5px;
    font-weight: 600;
    cursor: pointer;
    line-height: 1;
  }
  .fb-preview-theme-btn + .fb-preview-theme-btn {
    border-left: 1px solid #a4afbe;
  }
  .fb-preview-theme-btn:hover {
    background: #e4eef9;
    color: #163761;
  }
  .fb-preview-theme-btn.active {
    background: #2d5991;
    color: #ffffff;
  }
  .fb-preview-refresh-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 20px;
    padding: 0;
    border: 1px solid #8693a4;
    border-radius: 1px;
    background: linear-gradient(180deg, #f8f9fb 0%, #d9e0ea 100%);
    color: #1d242e;
    cursor: pointer;
  }
  .fb-preview-refresh-btn:hover {
    border-color: #2d5991;
    background: #e4eef9;
    color: #163761;
  }
  .fb-preview-disabled-strip {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 8px;
    background: #fdf6ec;
    border-bottom: 1px solid #dfbe8f;
    color: #7a4610;
    font-size: 10.5px;
    line-height: 1.35;
    flex-shrink: 0;
  }
  .fb-preview-disabled-strip[hidden] {
    display: none !important;
  }
  .fb-preview-body {
    position: relative;
    display: flex;
    flex-direction: column;
    flex: 1 1 0;
    min-height: 0;
    min-width: 0;
    overflow: hidden;
  }
  .fb-preview-viewport {
    position: relative;
    display: flex;
    flex-direction: column;
    flex: 1 1 0;
    min-height: 0;
    min-width: 0;
    overflow: auto;
    padding: 10px;
    background: var(--bg-canvas, #d5dce6);
    color: var(--text-primary, #1b222c);
    font-family: var(--font-sans, "Segoe UI", Tahoma, Arial, sans-serif);
    isolation: isolate;
  }
  .fb-preview-viewport[data-theme="dark"] {
    background: var(--bg-canvas, #0A0C0F);
    color: var(--text-primary, #ECEFF4);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .view-header,
  .fb-preview-viewport[data-theme="dark"] .view-header {
    background: var(--bg-panel, #111419);
    border-color: var(--border-subtle, #252B35);
    border-left-color: var(--flow-cyan, #22C3E6);
    color: var(--text-primary, #ECEFF4);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .view-title,
  .fb-preview-viewport[data-theme="dark"] .view-title {
    color: var(--text-primary, #ECEFF4);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .view-sub,
  .fb-preview-viewport[data-theme="dark"] .view-sub {
    color: var(--text-secondary, #9BA4B2);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .panel,
  .fb-preview-viewport[data-theme="dark"] .panel {
    background: var(--bg-panel, #111419);
    border-color: var(--border-subtle, #252B35);
    color: var(--text-primary, #ECEFF4);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .panel-head,
  .fb-preview-viewport[data-theme="dark"] .panel-head {
    background: var(--bg-elevated, #171B22);
    border-bottom-color: var(--border-subtle, #252B35);
    color: var(--text-primary, #ECEFF4);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .panel-head .pane-title,
  .fb-preview-viewport[data-theme="dark"] .panel-head .pane-title {
    color: var(--text-primary, #ECEFF4);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .panel-body,
  .fb-preview-viewport[data-theme="dark"] .panel-body {
    background: var(--bg-panel, #111419);
    color: var(--text-primary, #ECEFF4);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .kpi-card,
  .fb-preview-viewport[data-theme="dark"] .kpi-card {
    background: var(--bg-panel, #111419);
    border-color: var(--border-subtle, #252B35);
    color: var(--text-primary, #ECEFF4);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .kpi-label,
  .fb-preview-viewport[data-theme="dark"] .kpi-label {
    color: var(--text-muted, #6B7484);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .kpi-value,
  .fb-preview-viewport[data-theme="dark"] .kpi-value {
    color: var(--text-primary, #ECEFF4);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .kpi-sub,
  .fb-preview-viewport[data-theme="dark"] .kpi-sub,
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .kpi-meta,
  .fb-preview-viewport[data-theme="dark"] .kpi-meta {
    color: var(--text-secondary, #9BA4B2);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .data-table,
  .fb-preview-viewport[data-theme="dark"] .data-table {
    background: var(--bg-panel, #111419);
    border-color: var(--border-subtle, #252B35);
    color: var(--text-primary, #ECEFF4);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .data-table th,
  .fb-preview-viewport[data-theme="dark"] .data-table th {
    background: var(--bg-elevated, #171B22);
    border-bottom-color: var(--border-subtle, #252B35);
    border-right-color: var(--border-hairline, #1B2028);
    color: var(--text-secondary, #9BA4B2);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .data-table td,
  .fb-preview-viewport[data-theme="dark"] .data-table td {
    background: transparent;
    border-bottom-color: var(--border-hairline, #1B2028);
    border-right-color: var(--border-hairline, #1B2028);
    color: var(--text-primary, #ECEFF4);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .data-table tbody tr:hover,
  .fb-preview-viewport[data-theme="dark"] .data-table tbody tr:hover {
    background: var(--bg-hover, #1E232C);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .data-table tbody tr.selected,
  .fb-preview-viewport[data-theme="dark"] .data-table tbody tr.selected {
    background: var(--bg-active, #252C37);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .btn,
  .fb-preview-viewport[data-theme="dark"] .btn {
    background: var(--bg-elevated, #171B22);
    border-color: var(--border-subtle, #252B35);
    color: var(--text-primary, #ECEFF4);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .btn:hover:not(:disabled),
  .fb-preview-viewport[data-theme="dark"] .btn:hover:not(:disabled) {
    background: var(--bg-hover, #1E232C);
    border-color: var(--flow-cyan, #22C3E6);
    color: var(--text-primary, #ECEFF4);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .btn.primary,
  .fb-preview-viewport[data-theme="dark"] .btn.primary,
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .btn-primary,
  .fb-preview-viewport[data-theme="dark"] .btn-primary {
    background: var(--flow-cyan, #22C3E6);
    border-color: var(--flow-cyan, #22C3E6);
    color: #0A0C0F;
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .btn.primary:hover:not(:disabled),
  .fb-preview-viewport[data-theme="dark"] .btn.primary:hover:not(:disabled),
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .btn-primary:hover:not(:disabled),
  .fb-preview-viewport[data-theme="dark"] .btn-primary:hover:not(:disabled) {
    background: var(--flow-cyan, #22C3E6);
    border-color: var(--flow-cyan, #22C3E6);
    color: #0A0C0F;
    filter: brightness(1.08);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .input,
  .fb-preview-viewport[data-theme="dark"] .input,
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .textarea,
  .fb-preview-viewport[data-theme="dark"] .textarea,
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .tb-select,
  .fb-preview-viewport[data-theme="dark"] .tb-select,
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .form-input,
  .fb-preview-viewport[data-theme="dark"] .form-input,
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .form-select,
  .fb-preview-viewport[data-theme="dark"] .form-select {
    background-color: var(--bg-input, #0C0E12);
    border-color: var(--border-subtle, #252B35);
    color: var(--text-primary, #ECEFF4);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .input:focus,
  .fb-preview-viewport[data-theme="dark"] .input:focus,
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .tb-select:focus,
  .fb-preview-viewport[data-theme="dark"] .tb-select:focus {
    border-color: var(--flow-cyan, #22C3E6);
    box-shadow: 0 0 0 1px var(--flow-cyan-border, rgba(34, 195, 230, 0.38));
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .seg-group,
  .fb-preview-viewport[data-theme="dark"] .seg-group {
    background: var(--bg-panel, #111419);
    border-color: var(--border-subtle, #252B35);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .seg-btn,
  .fb-preview-viewport[data-theme="dark"] .seg-btn {
    background: transparent;
    color: var(--text-secondary, #9BA4B2);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .seg-btn:hover,
  .fb-preview-viewport[data-theme="dark"] .seg-btn:hover {
    background: var(--bg-hover, #1E232C);
    color: var(--text-primary, #ECEFF4);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .seg-btn.active,
  .fb-preview-viewport[data-theme="dark"] .seg-btn.active {
    background: var(--flow-cyan, #22C3E6);
    color: #0A0C0F;
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .kv-table,
  .fb-preview-viewport[data-theme="dark"] .kv-table {
    background: var(--bg-panel, #111419);
    border-color: var(--border-subtle, #252B35);
    color: var(--text-primary, #ECEFF4);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .kv-item,
  .fb-preview-viewport[data-theme="dark"] .kv-item {
    border-bottom-color: var(--border-hairline, #1B2028);
    color: var(--text-primary, #ECEFF4);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .chip,
  .fb-preview-viewport[data-theme="dark"] .chip {
    background: var(--bg-elevated, #171B22);
    border-color: var(--border-subtle, #252B35);
    color: var(--text-secondary, #9BA4B2);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .tia-subbar,
  .fb-preview-viewport[data-theme="dark"] .tia-subbar {
    background: var(--bg-panel, #111419);
    border-color: var(--border-subtle, #252B35);
    color: var(--text-primary, #ECEFF4);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .tia-fieldset,
  .fb-preview-viewport[data-theme="dark"] .tia-fieldset {
    background: var(--bg-panel, #111419);
    border-color: var(--border-subtle, #252B35);
    color: var(--text-primary, #ECEFF4);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .tia-fieldset-title,
  .fb-preview-viewport[data-theme="dark"] .tia-fieldset-title {
    background: var(--bg-elevated, #171B22);
    border-bottom-color: var(--border-subtle, #252B35);
    color: var(--text-primary, #ECEFF4);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .tia-grid,
  .fb-preview-viewport[data-theme="dark"] .tia-grid {
    background: var(--bg-panel, #111419);
    border-color: var(--border-subtle, #252B35);
    color: var(--text-primary, #ECEFF4);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .tia-grid th,
  .fb-preview-viewport[data-theme="dark"] .tia-grid th {
    background: var(--bg-elevated, #171B22);
    border-bottom-color: var(--border-subtle, #252B35);
    border-right-color: var(--border-hairline, #1B2028);
    color: var(--text-secondary, #9BA4B2);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .tia-grid td,
  .fb-preview-viewport[data-theme="dark"] .tia-grid td {
    border-bottom-color: var(--border-hairline, #1B2028);
    border-right-color: var(--border-hairline, #1B2028);
    color: var(--text-primary, #ECEFF4);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .tia-grid tbody tr:nth-child(even),
  .fb-preview-viewport[data-theme="dark"] .tia-grid tbody tr:nth-child(even) {
    background: var(--bg-elevated, #171B22);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .tia-grid tbody tr:hover,
  .fb-preview-viewport[data-theme="dark"] .tia-grid tbody tr:hover {
    background: var(--bg-hover, #1E232C);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .tia-grid tbody tr.selected,
  .fb-preview-viewport[data-theme="dark"] .tia-grid tbody tr.selected {
    background: var(--bg-active, #252C37);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .tia-input,
  .fb-preview-viewport[data-theme="dark"] .tia-input,
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .tia-select,
  .fb-preview-viewport[data-theme="dark"] .tia-select {
    background-color: var(--bg-input, #0C0E12);
    border-color: var(--border-subtle, #252B35);
    color: var(--text-primary, #ECEFF4);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .tia-input:focus,
  .fb-preview-viewport[data-theme="dark"] .tia-input:focus,
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .tia-select:focus,
  .fb-preview-viewport[data-theme="dark"] .tia-select:focus {
    border-color: var(--flow-cyan, #22C3E6);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .tia-btn,
  .fb-preview-viewport[data-theme="dark"] .tia-btn {
    background: var(--bg-elevated, #171B22);
    border-color: var(--border-subtle, #252B35);
    color: var(--text-primary, #ECEFF4);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .tia-btn:hover:not(:disabled),
  .fb-preview-viewport[data-theme="dark"] .tia-btn:hover:not(:disabled) {
    background: var(--bg-hover, #1E232C);
    border-color: var(--flow-cyan, #22C3E6);
    color: var(--text-primary, #ECEFF4);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .tia-btn.primary,
  .fb-preview-viewport[data-theme="dark"] .tia-btn.primary {
    background: var(--flow-cyan, #22C3E6);
    border-color: var(--flow-cyan, #22C3E6);
    color: #0A0C0F;
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .tia-btn.primary:hover:not(:disabled),
  .fb-preview-viewport[data-theme="dark"] .tia-btn.primary:hover:not(:disabled) {
    background: var(--flow-cyan, #22C3E6);
    border-color: var(--flow-cyan, #22C3E6);
    color: #0A0C0F;
    filter: brightness(1.08);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .ngx-empty-state,
  .fb-preview-viewport[data-theme="dark"] .ngx-empty-state,
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .ngx-loading-state,
  .fb-preview-viewport[data-theme="dark"] .ngx-loading-state {
    background: var(--bg-panel, #111419);
    border-color: var(--border-subtle, #252B35);
    color: var(--text-secondary, #9BA4B2);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .b-banner,
  .fb-preview-viewport[data-theme="dark"] .b-banner,
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .project-ctx-bar,
  .fb-preview-viewport[data-theme="dark"] .project-ctx-bar {
    background: var(--bg-panel, #111419);
    border-color: var(--border-subtle, #252B35);
    border-left-color: var(--flow-cyan, #22C3E6);
    color: var(--text-primary, #ECEFF4);
  }
  .tia-editor-scroll .fb-preview-viewport[data-theme="dark"] .monaco,
  .fb-preview-viewport[data-theme="dark"] .monaco {
    background: var(--bg-canvas, #0A0C0F);
    border-color: var(--border-subtle, #252B35);
    color: var(--text-primary, #ECEFF4);
  }
  .fb-preview-viewport:has(> .fb-preview-mount-slot > .ds-root) {
    padding: 0;
    overflow: hidden;
  }
  .fb-preview-viewport .fb-preview-mount-slot {
    display: flex;
    flex-direction: column;
    flex: 1 0 auto;
    min-height: 100%;
    min-width: 0;
    width: 100%;
  }
  .fb-preview-viewport .fb-preview-mount-slot:has(> .ds-root),
  .fb-preview-viewport .fb-preview-mount-slot:has(> .askai-root) {
    flex: 1 1 0;
    height: 100%;
    min-height: 0;
  }
  .fb-preview-viewport .ds-root {
    min-height: 0 !important;
    height: 100% !important;
    flex: 1 1 0;
  }
  .fb-preview-viewport .askai-root {
    display: flex;
    flex-direction: column;
    flex: 1 1 0;
    min-height: 0;
    height: 100%;
  }
  .fb-preview-viewport .askai-chat-shell {
    height: 100% !important;
    min-height: 240px !important;
    max-height: 100% !important;
    flex: 1 1 0;
  }
  .fb-preview-viewport .rto-root,
  .fb-preview-viewport .tia-subbar {
    min-width: 0;
    max-width: 100%;
  }
  .fb-preview-overlay {
    position: absolute;
    inset: 0;
    z-index: 15;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
    background: rgba(244, 246, 249, 0.88);
    backdrop-filter: blur(1px);
  }
  .fb-preview-overlay[hidden] {
    display: none !important;
  }
  .fb-preview-overlay-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    max-width: 420px;
    padding: 12px 16px;
    border: 1px solid #8f9cad;
    border-radius: 1px;
    background: #ffffff;
    color: #1b222c;
    text-align: center;
    box-shadow: 0 3px 10px rgba(27, 34, 44, 0.12);
  }
  .fb-preview-overlay.is-error .fb-preview-overlay-card {
    border-color: #df8686;
    border-top: 3px solid #c42b2b;
  }
  .fb-preview-overlay-title {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 11.5px;
    font-weight: 700;
    color: #1d242e;
  }
  .fb-preview-overlay-msg {
    font-size: 11px;
    color: #4f5e71;
    line-height: 1.4;
    word-break: break-word;
  }
  .fb-preview-spinner {
    width: 14px;
    height: 14px;
    border: 2px solid #c8d0dc;
    border-top-color: #2d5991;
    border-radius: 50%;
    animation: fbPreviewSpin 0.75s linear infinite;
  }
  @keyframes fbPreviewSpin {
    to { transform: rotate(360deg); }
  }
`;

export function ensureRuntimePreviewFrameStyles(targetEl) {
  if (typeof document === 'undefined') return;
  const head = document.head;
  const host =
    head && typeof head.querySelector === 'function'
      ? head
      : targetEl && typeof targetEl.querySelector === 'function'
        ? targetEl
        : null;
  if (!host || host.querySelector(`style[${STYLE_ATTR}]`)) return;
  const style = document.createElement('style');
  style.setAttribute(STYLE_ATTR, '1');
  style.textContent = RUNTIME_PREVIEW_FRAME_STYLES;
  host.appendChild(style);
}

/**
 * Render the WinCC-framed Client Runtime Preview container HTML.
 */
export function renderRuntimePreviewFrameHtml({
  featureId = '',
  isEnabled = false,
  selectedTagCount = 0,
  eligibleTagCount = 0,
  designViewMode = 'both',
  theme = 'light',
  status = 'idle',
  errorMessage = '',
  spec: providedSpec = null,
} = {}) {
  const spec = providedSpec || resolvePreviewSpec(featureId, {
    isEnabled,
    selectedTagCount,
    eligibleTagCount,
    designViewMode,
  });
  const activeTheme = normalizePreviewTheme(theme || spec.previewThemeDefault);
  const isOk = spec.statusTone === 'ok';
  const isLoading = status === 'loading';
  const isError = status === 'error';

  return `
    <section class="fb-preview-frame" data-fb-preview-frame data-fb-feature="${escHtml(spec.featureId)}">
      <header class="fb-preview-bar">
        <div class="fb-preview-bar-left">
          <span class="fb-preview-bar-ico">${winccIcon(spec.icon || 'feature-overview', 13)}</span>
          <span class="fb-preview-bar-title">CLIENT RUNTIME PREVIEW — ${escHtml(spec.title)}</span>
          <span class="fb-preview-status-badge${isOk ? ' is-ok' : ''}" data-fb-preview-status-badge>
            <span class="fb-preview-status-dot"></span>
            <span data-fb-preview-status-label>${escHtml(spec.statusLabel)}</span>
          </span>
        </div>
        <div class="fb-preview-bar-right">
          <div class="fb-preview-theme-seg" role="group" aria-label="Client Runtime Preview Theme">
            <button
              type="button"
              class="fb-preview-theme-btn${activeTheme === 'light' ? ' active' : ''}"
              data-fb-preview-theme="light"
              aria-pressed="${activeTheme === 'light' ? 'true' : 'false'}"
              title="Preview Client Runtime in Light Theme"
            >Light</button>
            <button
              type="button"
              class="fb-preview-theme-btn${activeTheme === 'dark' ? ' active' : ''}"
              data-fb-preview-theme="dark"
              aria-pressed="${activeTheme === 'dark' ? 'true' : 'false'}"
              title="Preview Client Runtime in Dark Graphite Theme"
            >Dark</button>
          </div>
          <button
            type="button"
            class="fb-preview-refresh-btn"
            data-fb-preview-refresh
            title="Reload Live Runtime Preview"
            aria-label="Reload Live Runtime Preview"
          >${winccIcon('refresh', 12)}</button>
        </div>
      </header>

      <div class="fb-preview-disabled-strip" data-fb-preview-disabled-strip${spec.isEnabled ? ' hidden' : ''}>
        ${winccIcon('info', 12)}
        <span>Feature is currently disabled for runtime export — check Enable Feature above to include it in builds. Preview shows how it appears once enabled.</span>
      </div>

      <div class="fb-preview-body">
        <div
          class="fb-preview-viewport"
          data-fb-preview-viewport
          data-theme="${escHtml(activeTheme)}"
        ></div>

        <div class="fb-preview-overlay is-loading" data-fb-preview-loading${isLoading ? '' : ' hidden'}>
          <div class="fb-preview-overlay-card">
            <div class="fb-preview-overlay-title">
              <span class="fb-preview-spinner" aria-hidden="true"></span>
              <span>Loading ${escHtml(spec.title)} Runtime Preview...</span>
            </div>
            <div class="fb-preview-overlay-msg">Connecting isolated client preview viewport to active project data.</div>
          </div>
        </div>

        <div class="fb-preview-overlay is-error" data-fb-preview-error${isError ? '' : ' hidden'}>
          <div class="fb-preview-overlay-card">
            <div class="fb-preview-overlay-title">
              ${winccIcon('error', 13)}
              <span>Preview Load Error</span>
            </div>
            <div class="fb-preview-overlay-msg" data-fb-preview-error-msg>${escHtml(errorMessage || 'Unable to load client runtime preview.')}</div>
            <button type="button" class="tia-btn sm" data-fb-preview-retry>
              ${winccIcon('refresh', 11)}<span>Retry Preview</span>
            </button>
          </div>
        </div>
      </div>
    </section>
  `;
}

/**
 * Incrementally update badge, disabled strip, theme, or loading/error overlays without
 * unmounting the live module inside [data-fb-preview-viewport].
 */
export function updateRuntimePreviewFrameState(
  rootEl,
  { status, errorMessage, isEnabled, featureId, designViewMode, theme } = {}
) {
  if (!rootEl) return;
  const frameEl = rootEl.matches?.('[data-fb-preview-frame]')
    ? rootEl
    : rootEl.querySelector('[data-fb-preview-frame]');
  if (!frameEl) return;

  if (typeof isEnabled === 'boolean') {
    const resolvedFeatureId = featureId || frameEl.dataset.fbFeature || '';
    const spec = resolvePreviewSpec(resolvedFeatureId, { isEnabled, designViewMode });
    const badge = frameEl.querySelector('[data-fb-preview-status-badge]');
    const labelEl = frameEl.querySelector('[data-fb-preview-status-label]');
    const strip = frameEl.querySelector('[data-fb-preview-disabled-strip]');
    if (badge) {
      badge.classList.toggle('is-ok', spec.statusTone === 'ok');
    }
    if (labelEl) {
      labelEl.textContent = spec.statusLabel;
    }
    if (strip) {
      strip.hidden = spec.isEnabled;
    }
  }

  if (theme !== undefined) {
    const activeTheme = normalizePreviewTheme(theme);
    const viewport = frameEl.querySelector('[data-fb-preview-viewport]');
    if (viewport) {
      viewport.setAttribute('data-theme', activeTheme);
    }
    frameEl.querySelectorAll('[data-fb-preview-theme]').forEach((btn) => {
      const isMatch = btn.dataset.fbPreviewTheme === activeTheme;
      btn.classList.toggle('active', isMatch);
      btn.setAttribute('aria-pressed', isMatch ? 'true' : 'false');
    });
  }

  if (status !== undefined) {
    const loadingEl = frameEl.querySelector('[data-fb-preview-loading]');
    const errorEl = frameEl.querySelector('[data-fb-preview-error]');
    const errorMsgEl = frameEl.querySelector('[data-fb-preview-error-msg]');
    if (loadingEl) {
      loadingEl.hidden = status !== 'loading';
    }
    if (errorEl) {
      errorEl.hidden = status !== 'error';
    }
    if (errorMsgEl && status === 'error') {
      errorMsgEl.textContent = errorMessage || 'Unable to load client runtime preview.';
    }
  }
}

/**
 * Wire preview frame theme toggle and refresh/retry controls; returns a cleanup handle.
 */
export function wireRuntimePreviewFrame(rootEl, { onRefresh, onThemeChange } = {}) {
  if (!rootEl) {
    return {
      getViewportEl: () => null,
      setTheme: () => {},
      updateState: () => {},
      destroy: () => {},
    };
  }

  ensureRuntimePreviewFrameStyles(rootEl);

  const frameEl = rootEl.matches?.('[data-fb-preview-frame]')
    ? rootEl
    : rootEl.querySelector('[data-fb-preview-frame]');

  const onClick = (e) => {
    const themeBtn = e.target?.closest?.('[data-fb-preview-theme]');
    if (themeBtn && frameEl?.contains(themeBtn)) {
      const nextTheme = normalizePreviewTheme(themeBtn.dataset.fbPreviewTheme);
      updateRuntimePreviewFrameState(frameEl, { theme: nextTheme });
      if (typeof onThemeChange === 'function') {
        onThemeChange(nextTheme);
      }
      return;
    }

    const refreshBtn = e.target?.closest?.('[data-fb-preview-refresh], [data-fb-preview-retry]');
    if (refreshBtn && frameEl?.contains(refreshBtn)) {
      if (typeof onRefresh === 'function') {
        onRefresh();
      }
    }
  };

  frameEl?.addEventListener('click', onClick);

  return {
    getViewportEl() {
      return frameEl?.querySelector('[data-fb-preview-viewport]') || null;
    },
    setTheme(nextTheme) {
      updateRuntimePreviewFrameState(frameEl, { theme: normalizePreviewTheme(nextTheme) });
    },
    updateState(patch) {
      updateRuntimePreviewFrameState(frameEl, patch);
    },
    destroy() {
      frameEl?.removeEventListener('click', onClick);
    },
  };
}
