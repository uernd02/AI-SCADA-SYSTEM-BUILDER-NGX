// Presentation Layer — WinCC-Styled Export / Download Dropdown Popover
// Imports strictly from ../domain/featureWorkspaceLayout.js and ../../../js/wincc-icons.js.

import { normalizeExportMode } from '../domain/featureWorkspaceLayout.js';
import { winccIcon } from '../../../js/wincc-icons.js';

const STYLE_ATTR = 'data-fb-export-dropdown-style';

function escHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const EXPORT_DROPDOWN_STYLES = `
  .fb-export-dd {
    position: relative;
    display: inline-flex;
    align-items: center;
  }
  .fb-export-toggle {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .fb-export-toggle .fb-export-caret {
    margin-left: 1px;
    opacity: 0.8;
    transition: transform 0.12s ease;
  }
  .fb-export-dd.is-open .fb-export-toggle .fb-export-caret {
    transform: rotate(180deg);
  }
  .fb-export-popover {
    position: fixed;
    z-index: 120;
    width: 288px;
    max-width: calc(100vw - 16px);
    max-height: calc(100vh - 24px);
    overflow-y: auto;
    background: #f4f6f9;
    border: 1px solid #7d8898;
    border-radius: 1px;
    box-shadow: 0 6px 18px rgba(27, 34, 44, 0.18);
    color: #1b222c;
    font-family: "Segoe UI", Tahoma, Arial, sans-serif;
    font-size: 11px;
  }
  .fb-export-popover[hidden] {
    display: none !important;
  }
  .fb-export-pop-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 5px 9px;
    background: linear-gradient(180deg, #e7ecf3 0%, #d4dce7 100%);
    border-bottom: 1px solid #a4afbe;
    font-size: 10.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.03em;
    color: #1d242e;
  }
  .fb-export-pop-body {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 9px 10px 10px;
    background: #ffffff;
  }
  .fb-export-group {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .fb-export-group-lbl {
    font-size: 10px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: #4f5e71;
  }
  .fb-export-opt {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    padding: 5px 7px;
    border: 1px solid #c8d0dc;
    border-radius: 1px;
    background: #f8fafc;
    cursor: pointer;
    user-select: none;
  }
  .fb-export-opt:hover {
    border-color: #76a3d8;
    background: #eef5fc;
  }
  .fb-export-opt input {
    margin: 2px 0 0;
    accent-color: #2d5991;
    cursor: pointer;
    flex-shrink: 0;
  }
  .fb-export-opt-text {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
  }
  .fb-export-opt-title {
    font-size: 11px;
    font-weight: 600;
    color: #1b222c;
    line-height: 1.3;
  }
  .fb-export-opt-desc {
    font-size: 10px;
    color: #596678;
    line-height: 1.3;
  }
  .fb-export-divider {
    height: 1px;
    background: #dce2ea;
    margin: 0;
  }
  .fb-export-check {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    font-weight: 500;
    color: #1b222c;
    cursor: pointer;
    user-select: none;
  }
  .fb-export-check input {
    margin: 0;
    accent-color: #2d5991;
    cursor: pointer;
  }
  .fb-export-hint {
    display: flex;
    align-items: flex-start;
    gap: 5px;
    padding: 5px 7px;
    border: 1px solid #c8d0dc;
    border-radius: 1px;
    background: #f4f6f9;
    font-size: 10.5px;
    color: #4f5e71;
    line-height: 1.35;
  }
  .fb-export-action-btn {
    width: 100%;
    justify-content: center;
  }
`;

export function ensureExportDropdownStyles(targetEl) {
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
  style.textContent = EXPORT_DROPDOWN_STYLES;
  host.appendChild(style);
}

/**
 * Render the compact WinCC Export / Download button and right-aligned floating options popover.
 */
export function renderExportDropdownHtml({
  exportMode = 'standard',
  includeCatalog = true,
  exporting = false,
  disabled = false,
} = {}) {
  const mode = normalizeExportMode(exportMode);
  const catalogChecked = includeCatalog !== false;
  const isBusy = Boolean(exporting);
  const isDisabled = Boolean(disabled) || isBusy;
  const actionLabel = isBusy ? 'Packaging ZIP...' : 'Download Runnable Project (.ZIP)';
  const toggleLabel = isBusy ? 'Packaging ZIP...' : 'Export / Download';

  return `
    <div class="fb-export-dd" data-fb-export-dropdown>
      <button
        type="button"
        class="tia-btn fb-export-toggle"
        data-fb-export-toggle
        aria-haspopup="dialog"
        aria-expanded="false"
        title="Configure export package format and download runnable SCADA ZIP"
      >
        ${winccIcon('download', 13)}
        <span data-fb-export-toggle-label>${escHtml(toggleLabel)}</span>
        ${winccIcon('chevron-down', 11, 'fb-export-caret')}
      </button>

      <div
        class="fb-export-popover"
        data-fb-export-popover
        role="dialog"
        aria-label="Export and Download Options"
        hidden
      >
        <div class="fb-export-pop-head">
          <span>Runtime Export Package</span>
          ${winccIcon('download', 12)}
        </div>
        <div class="fb-export-pop-body">
          <div class="fb-export-group">
            <span class="fb-export-group-lbl">Package Mode</span>
            <label class="fb-export-opt">
              <input
                type="radio"
                name="fbExportMode"
                value="standard"
                ${mode === 'standard' ? 'checked' : ''}
              />
              <span class="fb-export-opt-text">
                <span class="fb-export-opt-title">Standard Runnable ZIP</span>
                <span class="fb-export-opt-desc">Lightweight runtime package for online plant hosts.</span>
              </span>
            </label>
            <label class="fb-export-opt">
              <input
                type="radio"
                name="fbExportMode"
                value="offline-bundle"
                ${mode === 'offline-bundle' ? 'checked' : ''}
              />
              <span class="fb-export-opt-text">
                <span class="fb-export-opt-title">Offline Plant Bundle ZIP</span>
                <span class="fb-export-opt-desc">Air-gapped plant bundle with bundled dependencies.</span>
              </span>
            </label>
          </div>

          <hr class="fb-export-divider" />

          <label class="fb-export-check">
            <input
              type="checkbox"
              data-fb-include-catalog
              ${catalogChecked ? 'checked' : ''}
            />
            <span>Include Device Catalog</span>
          </label>

          <div class="fb-export-hint">
            ${winccIcon('info', 12)}
            <span>Top toolbar Download is also ready once saved.</span>
          </div>

          <button
            type="button"
            class="tia-btn primary fb-export-action-btn"
            data-fb-export-zip
            ${isDisabled ? 'disabled' : ''}
          >
            ${winccIcon('download', 13)}
            <span>${escHtml(actionLabel)}</span>
          </button>
        </div>
      </div>
    </div>
  `;
}

/**
 * Sync radio/checkbox/button state inside the Export / Download dropdown without re-rendering DOM.
 */
export function updateExportDropdownState(
  rootEl,
  { exportMode, includeCatalog, exporting, disabled } = {}
) {
  if (!rootEl) return;
  const hostEl = rootEl.matches?.('[data-fb-export-dropdown]')
    ? rootEl
    : rootEl.querySelector('[data-fb-export-dropdown]');
  if (!hostEl) return;

  if (exportMode !== undefined) {
    const mode = normalizeExportMode(exportMode);
    hostEl.querySelectorAll('input[name="fbExportMode"]').forEach((rad) => {
      rad.checked = rad.value === mode;
    });
  }

  if (typeof includeCatalog === 'boolean') {
    const cb = hostEl.querySelector('[data-fb-include-catalog]');
    if (cb) {
      cb.checked = includeCatalog;
    }
  }

  const isBusy = Boolean(exporting);
  const isDisabled = Boolean(disabled) || isBusy;

  const toggleLabelEl = hostEl.querySelector('[data-fb-export-toggle-label]');
  if (toggleLabelEl) {
    toggleLabelEl.textContent = isBusy ? 'Packaging ZIP...' : 'Export / Download';
  }

  const zipBtn = hostEl.querySelector('[data-fb-export-zip]');
  if (zipBtn) {
    zipBtn.disabled = isDisabled;
    const actionLabel = isBusy ? 'Packaging ZIP...' : 'Download Runnable Project (.ZIP)';
    zipBtn.innerHTML = `${winccIcon('download', 13)}<span>${escHtml(actionLabel)}</span>`;
  }
}

/**
 * Wire open/close toggle, outside-click dismissal, Escape key dismissal, and export callbacks.
 * Returns a controller with destroy() to remove all document and element listeners.
 */
export function wireExportDropdown(
  rootEl,
  { onExportModeChange, onIncludeCatalogChange, onExportZip } = {}
) {
  if (!rootEl) {
    return {
      open: () => {},
      close: () => {},
      toggle: () => {},
      isOpen: () => false,
      destroy: () => {},
    };
  }

  ensureExportDropdownStyles(rootEl);

  const ddEl = rootEl.matches?.('[data-fb-export-dropdown]')
    ? rootEl
    : rootEl.querySelector('[data-fb-export-dropdown]');
  const toggleBtn = ddEl?.querySelector('[data-fb-export-toggle]') || null;
  const popoverEl = ddEl?.querySelector('[data-fb-export-popover]') || null;

  let openState = false;
  let viewportListenersAttached = false;

  function positionPopover() {
    if (!openState || !popoverEl || !toggleBtn || typeof window === 'undefined') return;
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;
    const margin = 8;
    const gap = 4;
    const rect = toggleBtn.getBoundingClientRect();
    const measuredW = popoverEl.offsetWidth || popoverEl.getBoundingClientRect().width || 288;
    const popW = Math.min(Math.max(measuredW, 200), Math.max(200, vw - margin * 2));
    const popH =
      popoverEl.scrollHeight || popoverEl.offsetHeight || popoverEl.getBoundingClientRect().height || 260;

    const maxLeft = Math.max(margin, vw - popW - margin);
    const left = Math.min(Math.max(margin, rect.right - popW), maxLeft);

    const spaceBelow = Math.max(0, vh - rect.bottom - gap - margin);
    const spaceAbove = Math.max(0, rect.top - gap - margin);
    const flipAbove = popH > spaceBelow && spaceAbove > spaceBelow;

    let top;
    let availHeight;
    if (flipAbove) {
      availHeight = Math.min(vh - margin * 2, spaceAbove);
      const effectiveH = Math.min(popH, availHeight);
      top = Math.max(margin, rect.top - effectiveH - gap);
    } else {
      top = Math.max(margin, rect.bottom + gap);
      availHeight = Math.max(0, vh - top - margin);
    }

    popoverEl.style.left = `${Math.round(left)}px`;
    popoverEl.style.top = `${Math.round(top)}px`;
    popoverEl.style.right = 'auto';
    if (availHeight > 0) {
      popoverEl.style.maxHeight = `${Math.round(Math.min(vh - margin * 2, availHeight))}px`;
    }
  }

  const onViewportChange = () => {
    if (!openState) return;
    positionPopover();
  };

  function attachViewportListeners() {
    if (viewportListenersAttached || typeof window === 'undefined') return;
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, true);
    viewportListenersAttached = true;
  }

  function detachViewportListeners() {
    if (!viewportListenersAttached || typeof window === 'undefined') return;
    window.removeEventListener('resize', onViewportChange);
    window.removeEventListener('scroll', onViewportChange, true);
    viewportListenersAttached = false;
  }

  function setOpen(next) {
    openState = Boolean(next);
    if (!ddEl || !popoverEl || !toggleBtn) {
      if (!openState) detachViewportListeners();
      return;
    }
    popoverEl.hidden = !openState;
    ddEl.classList.toggle('is-open', openState);
    toggleBtn.setAttribute('aria-expanded', openState ? 'true' : 'false');
    if (openState) {
      positionPopover();
      attachViewportListeners();
    } else {
      detachViewportListeners();
    }
  }

  function open() {
    setOpen(true);
  }

  function close() {
    setOpen(false);
  }

  function toggle() {
    setOpen(!openState);
  }

  const onToggleClick = (e) => {
    e.stopPropagation();
    toggle();
  };

  const onPopoverChange = (e) => {
    const target = e.target;
    if (!target) return;
    if (target.matches('input[name="fbExportMode"]') && target.checked) {
      const nextMode = normalizeExportMode(target.value);
      if (typeof onExportModeChange === 'function') {
        onExportModeChange(nextMode);
      }
      return;
    }
    if (target.matches('[data-fb-include-catalog]')) {
      if (typeof onIncludeCatalogChange === 'function') {
        onIncludeCatalogChange(Boolean(target.checked));
      }
    }
  };

  const onPopoverClick = (e) => {
    const zipBtn = e.target?.closest?.('[data-fb-export-zip]');
    if (!zipBtn || zipBtn.disabled) return;
    close();
    if (typeof onExportZip === 'function') {
      onExportZip();
    }
  };

  const onDocumentPointerDown = (e) => {
    if (!openState || !ddEl) return;
    if (!ddEl.contains(e.target)) {
      close();
    }
  };

  const onDocumentKeyDown = (e) => {
    if (!openState) return;
    if (e.key === 'Escape') {
      close();
      toggleBtn?.focus?.();
    }
  };

  toggleBtn?.addEventListener('click', onToggleClick);
  popoverEl?.addEventListener('change', onPopoverChange);
  popoverEl?.addEventListener('click', onPopoverClick);
  if (typeof document !== 'undefined') {
    document.addEventListener('pointerdown', onDocumentPointerDown);
    document.addEventListener('keydown', onDocumentKeyDown);
  }

  return {
    open,
    close,
    toggle,
    isOpen: () => openState,
    destroy() {
      detachViewportListeners();
      toggleBtn?.removeEventListener('click', onToggleClick);
      popoverEl?.removeEventListener('change', onPopoverChange);
      popoverEl?.removeEventListener('click', onPopoverClick);
      if (typeof document !== 'undefined') {
        document.removeEventListener('pointerdown', onDocumentPointerDown);
        document.removeEventListener('keydown', onDocumentKeyDown);
      }
    },
  };
}
