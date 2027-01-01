/**
 * ============================================================================
 * MODULE: startup-view / presentation / startupViewPicker.js
 * LAYER:  Thin Presentation Layer (Builder Browser UI)
 * ============================================================================
 *
 * ARCHITECTURAL CONTRACT:
 *   - Pure presentation widget: renders HTML and emits normalized config diffs
 *     via `onChange(nextStartupView)`.
 *   - ZERO direct API/fetch calls, ZERO database access, ZERO business logic,
 *     ZERO imports from other SCADA modules (imports ONLY its own domain layer).
 *   - All user/project-supplied strings (zone names, IDs) are HTML-escaped.
 */

import {
  buildStartupViewOptions,
  describeStartupViewTarget,
  normalizeStartupViewConfig,
} from '../domain/startupViewContract.js';

function escHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Mount the WinCC / Ignition-style "Client Runtime Startup View" selector
 * inside a host DOM container.
 *
 * @param {HTMLElement | null} containerEl
 * @param {{
 *   startupView?: Record<string, any> | null,
 *   enabledModules?: Array<string | { id: string }> | Record<string, boolean>,
 *   designZones?: Array<Record<string, any>>,
 *   designViewMode?: string,
 *   onChange?: (nextConfig: { version: number, targetViewId: string | null, sidebarCollapsed: boolean }) => void,
 * }} props
 */
export function renderStartupViewPicker(containerEl, props = {}) {
  if (!containerEl) return;

  const {
    startupView = null,
    enabledModules = {},
    designZones = [],
    designViewMode = 'both',
    onChange = null,
  } = props;

  // Normalize through pure domain contract so the UI never sees invalid shapes.
  const current = normalizeStartupViewConfig(startupView);
  const optionGroups = buildStartupViewOptions({
    enabledModules,
    designZones,
    designViewMode,
  });

  // Check whether the currently saved target is present in the available options.
  const allOptionIds = new Set();
  for (const grp of optionGroups) {
    for (const opt of grp.options) {
      allOptionIds.add(opt.id);
    }
  }
  const hasStaleSelection = Boolean(current.targetViewId && !allOptionIds.has(current.targetViewId));
  const selectedLabel = describeStartupViewTarget(current.targetViewId, designZones);

  containerEl.innerHTML = `
    <section class="tia-fieldset" data-startup-view-card>
      <div class="tia-fieldset-title">
        <span style="display:inline-flex;align-items:center;gap:6px;">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">
            <rect x="1.5" y="2.5" width="13" height="11" rx="1"/>
            <line x1="5" y1="2.5" x2="5" y2="13.5"/>
            <polyline points="8.5,6.2 11.2,8 8.5,9.8"/>
          </svg>
          <span>Client Runtime Startup View (WinCC / Ignition Launch Screen)</span>
        </span>
        <span class="tia-badge ${hasStaleSelection ? 'warn' : 'info'}" data-sv-status-badge>
          ${hasStaleSelection ? 'FALLBACK WARNING' : escHtml(current.targetViewId ? selectedLabel : 'AUTO DEFAULT')}
        </span>
      </div>

      <div style="display:grid;grid-template-columns:minmax(260px,1.5fr) minmax(220px,1fr);gap:10px;align-items:end;">
        <div>
          <label class="fb-field-lbl" for="svTargetViewSelect">
            Initial Open View on Client PC Launch
          </label>
          <select class="tia-select" id="svTargetViewSelect" data-sv-target-select style="width:100%;">
            <option value="" ${!current.targetViewId ? 'selected' : ''}>
              Auto — First Enabled Operational View (Default)
            </option>
            ${hasStaleSelection ? `
              <option value="${escHtml(current.targetViewId)}" selected>
                [Unavailable / Disabled] ${escHtml(selectedLabel)}
              </option>
            ` : ''}
            ${optionGroups.map((grp) => `
              <optgroup label="${escHtml(grp.group)}">
                ${grp.options.map((opt) => `
                  <option value="${escHtml(opt.id)}" ${current.targetViewId === opt.id ? 'selected' : ''}>
                    ${escHtml(opt.label)}
                  </option>
                `).join('')}
              </optgroup>
            `).join('')}
          </select>
        </div>

        <div>
          <label class="fb-field-lbl" for="svSidebarStateSelect">
            Left Project Tree Sidebar on Launch
          </label>
          <select class="tia-select" id="svSidebarStateSelect" data-sv-sidebar-select style="width:100%;">
            <option value="collapsed" ${current.sidebarCollapsed ? 'selected' : ''}>
              Collapsed (Default — Click "Project Tree" to Open)
            </option>
            <option value="expanded" ${!current.sidebarCollapsed ? 'selected' : ''}>
              Expanded (Show Navigation Tree Immediately)
            </option>
          </select>
        </div>
      </div>

      ${hasStaleSelection ? `
        <div class="tia-alert-banner warn" style="margin-top:8px;margin-bottom:0;">
          <span>
            <strong>Notice:</strong> Selected startup view <code>${escHtml(current.targetViewId)}</code> is currently disabled or removed.
            Client runtime will automatically fall back to a safe operational view unless you re-enable it or pick another view.
          </span>
        </div>
      ` : `
        <div class="fb-muted" style="margin-top:6px;font-size:10.5px;">
          Applied automatically to Standalone Go/Run, Runnable ZIP exports, and Windows Installers.
          Individual SCADA modules remain untouched; if a user's RBAC role hides the selected screen, runtime falls back safely.
        </div>
      `}
    </section>
  `;

  const targetSelect = containerEl.querySelector('[data-sv-target-select]');
  const sidebarSelect = containerEl.querySelector('[data-sv-sidebar-select]');

  const emitChange = () => {
    if (typeof onChange !== 'function') return;
    const rawTarget = targetSelect ? targetSelect.value : '';
    const rawSidebar = sidebarSelect ? sidebarSelect.value : 'collapsed';
    const next = normalizeStartupViewConfig({
      targetViewId: rawTarget || null,
      sidebarCollapsed: rawSidebar !== 'expanded',
    });
    onChange(next);
  };

  targetSelect?.addEventListener('change', emitChange);
  sidebarSelect?.addEventListener('change', emitChange);
}
