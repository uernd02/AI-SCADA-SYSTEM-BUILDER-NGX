// PURE Presentation & View-State Layer for P4 Live Recipes (ISA-88).
// Imports ONLY from ../contracts/hostBridge.js and ./api.js.
// Zero business logic, zero store imports, zero sibling module imports, zero raw HTTP calls.

import {
  bindProjectSelector,
  buildProjectBannerHtml,
  ensureP4LiveShellStyles,
  escHtml,
  formatDateTime,
  formatLiveVal,
  qualityChipClass,
  resolveActiveProject,
  triggerUrlDownload,
} from '../contracts/hostBridge.js';

import {
  approveRecipe,
  archiveRecipe,
  buildExecutionsExportUrl,
  cloneRecipe,
  createRecipe,
  createTemplate,
  deleteRecipe,
  deleteTemplate,
  downloadRecipeToPlc,
  exportRecipeJson,
  fetchExecutionDetail,
  fetchExecutions,
  fetchRecipePreview,
  fetchRecipes,
  fetchRecipeSummary,
  fetchRecipeTags,
  fetchTemplates,
  importRecipeJson,
  updateRecipe,
  updateTemplate,
  uploadTemplateFromPlc,
} from './api.js';

/** @type {WeakMap<HTMLElement, any>} */
const paneSessions = new WeakMap();

const INTERLOCK_OPERATORS = Object.freeze(['==', '!=', '<', '<=', '>', '>=']);
const PARAM_DATA_TYPES = Object.freeze(['number', 'integer', 'boolean', 'string']);
const VALID_ROLES = new Set(['viewer', 'operator', 'engineer', 'publisher', 'admin']);
const LIVE_POLL_MS = 4000;
const ENGINEER_ROLE_TITLE = 'Requires Engineer or Publisher role';
const OPERATOR_ROLE_TITLE = 'Requires Operator, Engineer, or Publisher role';

function normalizeRole(rawRole) {
  const r = String(rawRole || '').trim().toLowerCase();
  return VALID_ROLES.has(r) ? r : 'viewer';
}

function formatRoleLabel(role) {
  const r = normalizeRole(role);
  return r.charAt(0).toUpperCase() + r.slice(1);
}

function fmtVal(value, unit = '') {
  if (value === null || value === undefined) return '—';
  if (value === '') return '""';
  return formatLiveVal(value, unit);
}

function fmtTs(raw) {
  if (raw === null || raw === undefined || raw === '') return '—';
  if (typeof raw === 'number') return formatDateTime(raw);
  const parsed = Date.parse(String(raw));
  if (Number.isFinite(parsed) && parsed > 0) return formatDateTime(parsed);
  return String(raw);
}

function fmtLimits(minValue, maxValue, tolerance) {
  const hasMin = minValue !== null && minValue !== undefined && minValue !== '';
  const hasMax = maxValue !== null && maxValue !== undefined && maxValue !== '';
  const range = hasMin || hasMax
    ? `[${hasMin ? minValue : '-∞'} .. ${hasMax ? maxValue : '+∞'}]`
    : 'Unbounded';
  const tol = Number(tolerance || 0);
  return tol > 0 ? `${range} ±${tol}` : range;
}

function inferDataTypeFromTag(rawType) {
  const t = String(rawType || '').trim().toLowerCase();
  if (['bool', 'boolean', 'bit', 'coil'].includes(t)) return 'boolean';
  if (['int', 'integer', 'int8', 'uint8', 'int16', 'uint16', 'int32', 'uint32', 'sint', 'usint', 'dint', 'udint', 'word', 'dword'].includes(t)) {
    return 'integer';
  }
  if (['string', 'str', 'text', 'char', 'ascii'].includes(t)) return 'string';
  return 'number';
}

function slugifyKey(raw) {
  return String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
}

function statusChipClass(status) {
  const s = String(status || '').toUpperCase();
  if (s === 'APPROVED' || s === 'VERIFIED' || s === 'GOOD' || s === 'IN SYNC') return 'ok';
  if (s === 'DRAFT' || s === 'PARTIAL' || s === 'DIFF' || s === 'WARN') return 'warn';
  if (s === 'FAILED' || s === 'MISMATCH' || s === 'BLOCKED' || s === 'BAD' || s === 'DISCONNECTED') return 'crit';
  if (s === 'DOWNLOAD' || s === 'UPLOAD') return 'cyan';
  return '';
}

function isAbortError(err) {
  return err?.name === 'AbortError' || String(err?.message || '').toLowerCase().includes('abort');
}

function triggerBlobDownload(blob, filename, ownerDoc = document) {
  const url = URL.createObjectURL(blob);
  const a = ownerDoc.createElement('a');
  a.href = url;
  a.download = filename;
  ownerDoc.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function openCommAndTags(ctx, projectId) {
  if (typeof ctx?.openCommSetup === 'function') {
    ctx.openCommSetup();
    return;
  }
  if (typeof ctx?.openCommView === 'function') {
    ctx.openCommView();
    return;
  }
  if (typeof ctx?.navigate === 'function') {
    ctx.navigate('comm');
    return;
  }
  if (typeof ctx?.onNavigate === 'function') {
    ctx.onNavigate('comm');
    return;
  }
  if (typeof ctx?.setView === 'function') {
    ctx.setView('comm');
    return;
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('ngx:open-comm-setup', { detail: { projectId: projectId || '' } }));
    const commNav = document.querySelector('[data-view="comm"], [data-view="merge-comm"], #navComm');
    if (commNav && typeof commNav.click === 'function') commNav.click();
  }
}

function ensureRecipeStyles(rootDoc = document) {
  if (!rootDoc?.head || rootDoc.head.querySelector('style[data-p4r-style]')) return;
  const style = rootDoc.createElement('style');
  style.setAttribute('data-p4r-style', '1');
  style.textContent = `
    .p4r-root { display: flex; flex-direction: column; gap: 10px; min-width: 0; padding-bottom: 14px; }
    .p4r-kpi-strip { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
    @media (max-width: 960px) { .p4r-kpi-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    @media (max-width: 560px) { .p4r-kpi-strip { grid-template-columns: minmax(0, 1fr); } }
    .p4r-toolbar {
      display: flex; flex-wrap: wrap; align-items: flex-end; gap: 8px;
      padding: 9px 10px; background: var(--bg-panel);
      border: 1px solid var(--border-subtle); border-radius: var(--radius-xs);
    }
    .p4r-field { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
    .p4r-field label {
      font-size: 10px; font-weight: 700; text-transform: uppercase;
      letter-spacing: 0.05em; color: var(--text-muted);
    }
    .p4r-field .tb-select { width: 100%; max-width: 100%; height: 29px; line-height: 27px; }
    .p4r-field .input { height: 29px; }
    .p4r-console-bar {
      display: grid; grid-template-columns: minmax(180px, 1.1fr) minmax(220px, 1.4fr) minmax(140px, 0.9fr) auto;
      gap: 8px; align-items: end;
    }
    @media (max-width: 1040px) { .p4r-console-bar { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    @media (max-width: 600px) { .p4r-console-bar { grid-template-columns: minmax(0, 1fr); } }
    .p4r-actions { display: inline-flex; align-items: center; gap: 5px; flex-wrap: wrap; }
    .p4r-notice {
      padding: 8px 10px; border-radius: var(--radius-xs); font-size: 11.5px;
      border: 1px solid var(--status-ok-border, var(--border-subtle));
      background: var(--status-ok-bg, var(--bg-elevated));
      color: var(--status-ok);
      display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
    }
    .p4r-warn-banner {
      padding: 8px 10px; border-radius: var(--radius-xs); font-size: 11.5px;
      border: 1px solid var(--status-warn-border, var(--border-subtle));
      background: var(--status-warn-bg, var(--bg-elevated));
      color: var(--status-warn);
      display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
    }
    .p4r-err-banner {
      padding: 8px 10px; border-radius: var(--radius-xs); font-size: 11.5px;
      border: 1px solid var(--alarm-crit-border);
      background: var(--alarm-crit-bg);
      color: var(--alarm-crit);
      display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
    }
    .p4r-interlock-panel {
      display: flex; flex-direction: column; gap: 6px; padding: 9px 10px;
      border-radius: var(--radius-xs); border: 1px solid var(--border-subtle); background: var(--bg-panel);
    }
    .p4r-interlock-panel.ready {
      border-color: var(--status-ok-border, var(--border-subtle));
      background: var(--status-ok-bg, var(--bg-elevated));
    }
    .p4r-interlock-panel.blocked {
      border-color: var(--alarm-crit-border);
      background: var(--alarm-crit-bg);
    }
    .p4r-interlock-head {
      display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
    }
    .p4r-interlock-title {
      font-size: 12px; font-weight: 700; display: inline-flex; align-items: center; gap: 6px;
    }
    .p4r-interlock-panel.ready .p4r-interlock-title { color: var(--status-ok); }
    .p4r-interlock-panel.blocked .p4r-interlock-title { color: var(--alarm-crit); }
    .p4r-blocker-list { display: flex; flex-direction: column; gap: 5px; }
    .p4r-blocker-item {
      display: flex; align-items: flex-start; gap: 7px; flex-wrap: wrap;
      padding: 6px 8px; border-radius: var(--radius-xs);
      border: 1px solid var(--alarm-crit-border); background: var(--bg-panel);
      font-size: 11.5px; color: var(--text-primary);
    }
    .p4r-blocker-item.warn { border-color: var(--status-warn-border, var(--border-subtle)); }
    .p4r-exec-banner {
      padding: 9px 11px; border-radius: var(--radius-xs); border: 1px solid var(--border-subtle);
      background: var(--bg-elevated); display: flex; flex-direction: column; gap: 7px;
    }
    .p4r-exec-banner.ok { border-color: var(--status-ok-border, var(--border-subtle)); }
    .p4r-exec-banner.warn { border-color: var(--status-warn-border, var(--border-subtle)); }
    .p4r-exec-banner.crit { border-color: var(--alarm-crit-border); }
    .p4r-step-pills { display: flex; flex-wrap: wrap; gap: 5px; }
    .p4r-step-pill {
      display: inline-flex; align-items: center; gap: 5px; padding: 3px 7px;
      border-radius: var(--radius-xs); border: 1px solid var(--border-subtle);
      background: var(--bg-input); font-size: 10.5px; font-family: var(--font-mono); color: var(--text-primary);
    }
    .p4r-step-pill.ok { border-color: var(--status-ok-border, var(--border-subtle)); }
    .p4r-step-pill.crit { border-color: var(--alarm-crit-border); }
    .p4r-table tbody tr { cursor: default; }
    .p4r-diff-row { background: var(--status-warn-bg, rgba(245, 158, 11, 0.08)); }
    .p4r-bad-row { background: var(--alarm-crit-bg); }
    .p4r-tpl-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
    @media (max-width: 980px) { .p4r-tpl-grid { grid-template-columns: minmax(0, 1fr); } }
    .p4r-tpl-card {
      background: var(--bg-panel); border: 1px solid var(--border-subtle); border-radius: var(--radius-xs);
      display: flex; flex-direction: column; justify-content: space-between; min-width: 0;
    }
    .p4r-tpl-body { padding: 9px 10px; display: flex; flex-direction: column; gap: 7px; }
    .p4r-tpl-meta { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; }
    .p4r-tpl-foot {
      padding: 7px 10px; border-top: 1px solid var(--border-hairline); background: var(--bg-elevated);
      display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
    }
    .p4r-pager {
      display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px;
      padding: 7px 10px; background: var(--bg-elevated); border-top: 1px solid var(--border-hairline);
      font-size: 11px; color: var(--text-secondary);
    }
    .p4r-empty {
      padding: 24px 14px; text-align: center; color: var(--text-muted); font-size: 12px;
      display: flex; flex-direction: column; align-items: center; gap: 8px;
    }
    .p4r-scrim {
      position: fixed; inset: 0; z-index: 88; background: var(--bg-scrim);
      display: flex; align-items: flex-start; justify-content: center;
      padding: 4.5vh 12px 24px; overflow-y: auto;
    }
    .p4r-modal {
      width: min(620px, 95vw); background: var(--bg-panel);
      border: 1px solid var(--border-strong); border-radius: var(--radius-xs);
      box-shadow: 0 18px 48px rgba(0, 0, 0, 0.55); display: flex; flex-direction: column;
      max-height: 88vh; overflow: hidden;
    }
    .p4r-modal.wide { width: min(980px, 96vw); }
    .p4r-modal-body {
      padding: 12px; overflow-y: auto; display: flex; flex-direction: column; gap: 10px;
      background: var(--bg-panel);
    }
    .p4r-modal-foot {
      padding: 9px 12px; border-top: 1px solid var(--border-hairline); background: var(--bg-elevated);
      display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
    }
    .p4r-form-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
    .p4r-form-grid-3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
    @media (max-width: 720px) {
      .p4r-form-grid-2, .p4r-form-grid-3 { grid-template-columns: minmax(0, 1fr); }
    }
    .p4r-check-grid { display: flex; flex-wrap: wrap; gap: 10px 16px; }
    .p4r-check {
      display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; font-weight: 600;
      color: var(--text-primary); cursor: pointer; user-select: none;
    }
    .p4r-check input { accent-color: var(--flow-cyan); cursor: pointer; }
    .p4r-param-table { width: 100%; border-collapse: collapse; font-size: 11px; }
    .p4r-param-table th {
      text-align: left; font-size: 9.5px; font-weight: 700; text-transform: uppercase;
      letter-spacing: 0.04em; color: var(--text-muted); padding: 5px 4px;
      border-bottom: 1px solid var(--border-subtle); background: var(--bg-elevated); white-space: nowrap;
    }
    .p4r-param-table td { padding: 4px; border-bottom: 1px solid var(--border-hairline); vertical-align: middle; }
    .p4r-param-table .input, .p4r-param-table .tb-select { height: 26px; font-size: 11px; padding: 2px 6px; max-width: 100%; }
    .p4r-param-table .tb-select { padding-right: 20px; line-height: 24px; }
    .p4r-muted { color: var(--text-muted); font-size: 11px; }
  `;
  rootDoc.head.appendChild(style);
}

export function unmountModule(pane) {
  if (!pane) return;
  const session = paneSessions.get(pane);
  if (!session) return;
  session.disposed = true;
  if (session.pollTimer) {
    clearInterval(session.pollTimer);
    session.pollTimer = null;
  }
  if (session.searchTimer) {
    clearTimeout(session.searchTimer);
    session.searchTimer = null;
  }
  if (session.previewAbortController) {
    try {
      session.previewAbortController.abort();
    } catch {
      // ignore abort errors
    }
    session.previewAbortController = null;
  }
  if (session.abortController) {
    try {
      session.abortController.abort();
    } catch {
      // ignore abort errors
    }
    session.abortController = null;
  }
  paneSessions.delete(pane);
  pane.innerHTML = '';
}

export async function renderModule(pane, ctx = {}) {
  if (!pane) return;
  unmountModule(pane);

  const ownerDoc = pane.ownerDocument || document;
  ensureP4LiveShellStyles(ownerDoc);
  ensureRecipeStyles(ownerDoc);

  const identity = resolveActiveProject(ctx);
  const projects = Array.isArray(ctx?.projects) ? ctx.projects : [];
  const projectId = identity.projectId;
  const activeProjObj = projects.find((p) => p.id === projectId);
  const projectName = activeProjObj?.name || identity.projectName || projectId;

  const rawRole = typeof ctx?.getRole === 'function' ? ctx.getRole() : ctx?.role;
  const role = normalizeRole(rawRole);
  const rawActor = typeof ctx?.getActor === 'function' ? ctx.getActor() : ctx?.actor;
  const actor = String(rawActor || '').trim();
  const auth = { role, actor };
  const canOperate = ['operator', 'engineer', 'publisher', 'admin'].includes(role);
  const canEngineer = ['engineer', 'publisher', 'admin'].includes(role);
  const roleChipClass = canEngineer ? 'ok' : (canOperate ? 'cyan' : '');
  const roleLabel = formatRoleLabel(role);

  const session = {
    disposed: false,
    abortController: new AbortController(),
    previewAbortController: null,
    previewSeq: 0,
    execReqSeq: 0,
    modalSeq: 0,
    pollTimer: null,
    searchTimer: null,
    projectId,
    projectName,
    projects,
    role,
    actor,
    auth,
    canOperate,
    canEngineer,
    activeTab: 'console', // 'console' | 'recipes' | 'templates' | 'executions'
    busy: false,
    loadingInitial: true,
    error: '',
    notice: '',
    // Loaded backend payloads
    summary: null,
    tagsCtx: { writableTags: [], allTags: [], connectedDevices: [], entitlementsEnforced: false },
    templates: [],
    recipes: [],
    // Tab 1: Operator Console
    selectedTemplateId: '',
    selectedRecipeId: '',
    batchCode: '',
    preview: null,
    previewLoading: false,
    previewInFlight: false,
    previewError: '',
    lastExecutionResult: null,
    // Tab 2: Recipes filters
    recFilterTemplateId: '',
    recFilterStatus: '',
    recFilterSearch: '',
    // Tab 4: Execution History
    execData: { items: [], total: 0, page: 1, limit: 25 },
    execFilterTemplateId: '',
    execFilterStatus: '',
    execFilterDirection: '',
    execPage: 1,
    execLimit: 25,
    execLoading: false,
    // Modal state
    modalOpen: false,
    modal: null,
  };

  paneSessions.set(pane, session);

  const bannerExtraHtml = `
    <span class="chip ${roleChipClass}" data-p4r-role-chip title="Active RBAC Role">Role: ${escHtml(roleLabel)}</span>
    <button type="button" class="btn sm" data-p4r-action="refresh"${!projectId ? ' disabled' : ''}>Refresh</button>
    <button type="button" class="btn sm" data-p4r-action="open-comm">Comm Setup</button>
  `;

  const bannerHtml = buildProjectBannerHtml({
    sectionBadge: 'RECIPES · ISA-88 LIVE',
    projects,
    activeProjectId: projectId,
    activeProjectName: projectName,
    extraHtml: bannerExtraHtml,
  });

  function guardAttr(allowed, extraDisabled = false, roleTitle = '', extraTitle = '') {
    if (!allowed) return `disabled title="${escHtml(roleTitle)}"`;
    if (extraDisabled) return extraTitle ? `disabled title="${escHtml(extraTitle)}"` : 'disabled';
    return '';
  }

  function toast(msg) {
    if (typeof ctx?.showToast === 'function') {
      ctx.showToast(msg);
    }
  }

  // Empty active project guard (still provides P4 Live project selector banner)
  if (!projectId) {
    pane.innerHTML = `
      <div class="p4r-root">
        ${bannerHtml}
        <div class="panel">
          <div class="panel-body p4r-empty">
            <div style="font-size:13px;font-weight:700;color:var(--text-primary);">No Active Live SCADA Project Selected</div>
            <div>Select a project in the Active Project dropdown above, or open an existing project to manage ISA-88 recipe templates, setpoints, and PLC batch downloads.</div>
            <div class="p4r-actions">
              <button type="button" class="btn primary" data-p4r-action="open-projects">Open Existing Projects</button>
              <button type="button" class="btn" data-p4r-action="open-comm">Open Comm &amp; Tags</button>
            </div>
          </div>
        </div>
      </div>
    `;
    bindProjectSelector(pane, projects, (proj) => ctx?.selectLiveProject?.(proj));
    pane.addEventListener('click', (e) => {
      const btn = e.target?.closest?.('[data-p4r-action]');
      if (!btn || btn.hasAttribute('disabled')) return;
      const act = btn.getAttribute('data-p4r-action');
      if (act === 'open-projects') ctx?.setView?.('existing-projects');
      if (act === 'open-comm') openCommAndTags(ctx, projectId);
    }, { signal: session.abortController.signal });
    return;
  }

  // Render P4 Live Recipes workbench shell
  pane.innerHTML = `
    <div class="p4r-root">
      ${bannerHtml}
      <div class="view-header">
        <div>
          <div class="view-title">
            <span>Recipes</span>
            <span class="chip cyan">ISA-88 SETPOINTS</span>
            <span class="chip" data-p4r-mode-chip style="display:none;"></span>
          </div>
          <div class="view-sub" data-p4r-subtitle>Loading live recipe workbench…</div>
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <div class="seg-group" role="tablist" aria-label="Recipes Sections">
            <button type="button" class="seg-btn active" data-p4r-tab="console" role="tab">Operator Console</button>
            <button type="button" class="seg-btn" data-p4r-tab="recipes" role="tab">Recipes &amp; Versions</button>
            <button type="button" class="seg-btn" data-p4r-tab="templates" role="tab">Templates &amp; Tag Mapping</button>
            <button type="button" class="seg-btn" data-p4r-tab="executions" role="tab">Execution History</button>
          </div>
        </div>
      </div>

      <div data-p4r-no-tags-banner></div>
      <div class="p4r-kpi-strip" data-p4r-kpis></div>
      <div data-p4r-feedback></div>
      <div data-p4r-body><div class="p4-live-empty">Loading Recipes LIVE module…</div></div>
      <div data-p4r-modal-host></div>
    </div>
  `;

  bindProjectSelector(pane, projects, (proj) => ctx?.selectLiveProject?.(proj));

  const subtitleEl = pane.querySelector('[data-p4r-subtitle]');
  const modeChipEl = pane.querySelector('[data-p4r-mode-chip]');
  const noTagsBannerEl = pane.querySelector('[data-p4r-no-tags-banner]');
  const kpisEl = pane.querySelector('[data-p4r-kpis]');
  const feedbackEl = pane.querySelector('[data-p4r-feedback]');
  const bodyEl = pane.querySelector('[data-p4r-body]');
  const modalHostEl = pane.querySelector('[data-p4r-modal-host]');

  function setNotice(msg) {
    session.notice = msg || '';
    session.error = '';
    renderFeedback();
  }

  function setError(msg) {
    session.error = msg || '';
    renderFeedback();
  }

  function openModal(modalObj) {
    session.modal = modalObj;
    session.modalOpen = Boolean(modalObj);
    renderModal();
  }

  function closeModal() {
    session.modal = null;
    session.modalOpen = false;
    renderModal();
  }

  function getTemplateById(id) {
    return session.templates.find((t) => t.id === id) || null;
  }

  function getRecipeById(id) {
    return session.recipes.find((r) => r.id === id) || null;
  }

  function getActiveRecipeInfoMap() {
    const map = new Map();
    const list = Array.isArray(session.summary?.activeRecipes) ? session.summary.activeRecipes : [];
    for (const item of list) {
      map.set(item.templateId, item);
    }
    return map;
  }

  function ensureConsoleSelection() {
    if (session.templates.length === 0) {
      session.selectedTemplateId = '';
      session.selectedRecipeId = '';
      session.preview = null;
      return;
    }
    if (!session.templates.some((t) => t.id === session.selectedTemplateId)) {
      session.selectedTemplateId = session.templates[0].id;
    }
    const tplRecipes = session.recipes.filter((r) => r.templateId === session.selectedTemplateId);
    if (tplRecipes.length === 0) {
      session.selectedRecipeId = '';
      session.preview = null;
      return;
    }
    if (!tplRecipes.some((r) => r.id === session.selectedRecipeId)) {
      const tpl = getTemplateById(session.selectedTemplateId);
      const preferred =
        (tpl?.activeRecipeId && tplRecipes.find((r) => r.id === tpl.activeRecipeId)) ||
        tplRecipes.find((r) => r.status === 'APPROVED') ||
        tplRecipes[0];
      session.selectedRecipeId = preferred?.id || '';
    }
  }

  function renderHeaderMeta() {
    const projLabel = session.summary?.projectName || session.projectName || session.projectId;
    const modeLabel = String(session.summary?.mode || ctx?.mode || 'live').toUpperCase();
    const connected = session.tagsCtx.connectedDevices || [];
    const writableCount = (session.tagsCtx.writableTags || []).length;
    const alarmsUnavailable = session.summary?.alarmCheck?.available === false
      || (session.summary != null && session.summary.criticalAlarmCount === null);
    const critCount = alarmsUnavailable ? 0 : Number(session.summary?.criticalAlarmCount || 0);

    if (modeChipEl) {
      modeChipEl.style.display = 'inline-flex';
      modeChipEl.textContent = modeLabel;
    }
    if (subtitleEl) {
      const devSummary = connected.length > 0
        ? `${connected.length} connected PLC/device(s)`
        : '0 connected PLC/devices';
      const alarmTxt = alarmsUnavailable
        ? ' · ALARMS UNAVAILABLE'
        : (critCount > 0 ? ` · ${critCount} CRITICAL ALARM(S)` : '');
      subtitleEl.textContent = `Project: ${projLabel} · Mode: ${modeLabel} · ${devSummary} · ${writableCount} writable setpoint tag(s)${alarmTxt}`;
    }

    if (noTagsBannerEl) {
      if (!session.loadingInitial && writableCount === 0) {
        noTagsBannerEl.innerHTML = `
          <div class="p4r-warn-banner">
            <span>No writable tags are currently available for Recipes. Configure at least one <strong>read-write</strong> or <strong>write</strong> tag in Communication Setup (and check Feature Tag Entitlements if enforced).</span>
            <button type="button" class="btn sm primary" data-p4r-action="open-comm">Open Comm Setup</button>
          </div>
        `;
      } else {
        noTagsBannerEl.innerHTML = '';
      }
    }
  }

  function renderFeedback() {
    if (!feedbackEl) return;
    if (session.error) {
      feedbackEl.innerHTML = `
        <div class="p4r-err-banner" role="alert">
          <span>${escHtml(session.error)}</span>
          <button type="button" class="btn sm" data-p4r-action="clear-feedback">Dismiss</button>
        </div>
      `;
    } else if (session.notice) {
      feedbackEl.innerHTML = `
        <div class="p4r-notice" role="status">
          <span>${escHtml(session.notice)}</span>
          <button type="button" class="btn sm" data-p4r-action="clear-feedback">Dismiss</button>
        </div>
      `;
    } else {
      feedbackEl.innerHTML = '';
    }
  }

  function renderKpis() {
    if (!kpisEl) return;
    const s = session.summary;
    const tplCount = Number(s?.templateCount ?? session.templates.length);
    const rc = s?.recipeCounts || { total: session.recipes.length, draft: 0, approved: 0, archived: 0 };
    const ec = s?.executionCounts || { total: 0, verified: 0, partial: 0, failed: 0, blocked: 0 };
    const activeList = Array.isArray(s?.activeRecipes) ? s.activeRecipes : [];
    const inSyncCount = activeList.filter((a) => a.inSync).length;
    const driftCount = activeList.length - inSyncCount;
    const writableCount = (session.tagsCtx.writableTags || []).length;
    const connectedCount = (session.tagsCtx.connectedDevices || []).length;

    const syncCardCls = driftCount > 0 ? 'kpi-card warn' : 'kpi-card';
    const execIssues = ec.failed + ec.blocked + ec.partial;
    const execCardCls = ec.failed > 0 ? 'kpi-card crit' : (ec.blocked > 0 || ec.partial > 0 ? 'kpi-card warn' : 'kpi-card');

    kpisEl.innerHTML = `
      <div class="kpi-card">
        <div class="kpi-label"><span>Recipe Templates</span><span class="chip">${writableCount} TAGS</span></div>
        <div class="kpi-value">${tplCount}</div>
        <div class="kpi-meta">${connectedCount} connected device(s)</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label"><span>Approved Recipes</span><span class="chip ok">READY</span></div>
        <div class="kpi-value">${rc.approved} <span style="font-size:12px;color:var(--text-muted);">/ ${rc.total}</span></div>
        <div class="kpi-meta">Draft: ${rc.draft} · Archived: ${rc.archived}</div>
      </div>
      <div class="${syncCardCls}">
        <div class="kpi-label"><span>Active Sync Status</span>${driftCount > 0 ? '<span class="chip warn">DRIFT</span>' : '<span class="chip ok">SYNC</span>'}</div>
        <div class="kpi-value">${inSyncCount} <span style="font-size:12px;color:var(--text-muted);">/ ${activeList.length}</span></div>
        <div class="kpi-meta">${activeList.length === 0 ? 'No active PLC recipes loaded' : (driftCount > 0 ? `${driftCount} active recipe(s) out-of-sync` : 'All active recipes match live PLC')}</div>
      </div>
      <div class="${execCardCls}">
        <div class="kpi-label"><span>Executions</span>${execIssues > 0 ? `<span class="chip ${ec.failed > 0 ? 'crit' : 'warn'}">${execIssues} ISSUES</span>` : '<span class="chip ok">CLEAN</span>'}</div>
        <div class="kpi-value">${ec.verified} <span style="font-size:12px;color:var(--text-muted);">/ ${ec.total}</span></div>
        <div class="kpi-meta">Blocked: ${ec.blocked} · Partial: ${ec.partial} · Failed: ${ec.failed}</div>
      </div>
    `;
  }

  function syncTabButtons() {
    pane.querySelectorAll('[data-p4r-tab]').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-p4r-tab') === session.activeTab);
    });
  }

  // ==================== TAB 1: OPERATOR CONSOLE ====================

  function renderInterlockPanelHtml() {
    if (!session.selectedRecipeId) return '';
    if (session.previewError) {
      return `<div class="p4r-err-banner"><span>Preview error: ${escHtml(session.previewError)}</span></div>`;
    }
    if (!session.preview) {
      return `<div class="p4-live-empty">Evaluating live PLC diff &amp; safety interlocks…</div>`;
    }

    const il = session.preview.interlocks || { allowed: false, blockers: [], warnings: [] };
    const blockers = Array.isArray(il.blockers) ? il.blockers : [];
    const warnings = Array.isArray(il.warnings) ? il.warnings : [];
    const alarmCheck = session.preview.alarmCheck;
    const rawCritAlarms = session.preview.criticalAlarmCount;
    const alarmsUnavailable = alarmCheck?.available === false || rawCritAlarms === null || rawCritAlarms === undefined;
    const critAlarms = alarmsUnavailable ? null : Number(rawCritAlarms);
    const tpl = session.preview.template || getTemplateById(session.selectedTemplateId);

    const critAlarmChipHtml = alarmsUnavailable
      ? '<span class="chip crit">CRIT ALARMS: N/A</span>'
      : `<span class="chip ${critAlarms > 0 ? 'crit' : ''}">CRIT ALARMS: ${critAlarms}</span>`;

    const policyChips = tpl ? `
      <div class="p4r-actions">
        ${tpl.requireApproved ? '<span class="chip">REQUIRE APPROVED</span>' : ''}
        ${tpl.blockOnCriticalAlarms ? critAlarmChipHtml : ''}
        ${tpl.verifyReadback ? '<span class="chip cyan">VERIFY READBACK</span>' : ''}
        ${tpl.interlockTag ? `<span class="chip">INTERLOCK: ${escHtml(tpl.interlockTag)} ${escHtml(tpl.interlockOperator || '==')} ${escHtml(fmtVal(tpl.interlockExpectedValue))}</span>` : ''}
      </div>
    ` : '';

    if (il.allowed) {
      return `
        <div class="p4r-interlock-panel ready">
          <div class="p4r-interlock-head">
            <div class="p4r-interlock-title">
              <span class="sdot ok"></span>
              <span>READY TO DOWNLOAD — All safety interlocks &amp; bounds passed</span>
            </div>
            ${policyChips}
          </div>
          ${warnings.length > 0 ? `
            <div class="p4r-blocker-list">
              ${warnings.map((w) => `
                <div class="p4r-blocker-item warn">
                  <span class="chip warn">${escHtml(w.code)}</span>
                  ${w.tagName ? `<code>${escHtml(w.tagName)}</code>` : ''}
                  <span>${escHtml(w.message)}</span>
                </div>
              `).join('')}
            </div>
          ` : ''}
        </div>
      `;
    }

    return `
      <div class="p4r-interlock-panel blocked">
        <div class="p4r-interlock-head">
          <div class="p4r-interlock-title">
            <span class="sdot crit"></span>
            <span>DOWNLOAD BLOCKED — ${blockers.length} Safety / Interlock Blocker(s)</span>
          </div>
          ${policyChips}
        </div>
        <div class="p4r-blocker-list">
          ${blockers.map((b) => `
            <div class="p4r-blocker-item">
              <span class="chip crit">${escHtml(b.code)}</span>
              ${b.tagName ? `<code>${escHtml(b.tagName)}</code>` : ''}
              <span>${escHtml(b.message)}</span>
            </div>
          `).join('')}
          ${warnings.map((w) => `
            <div class="p4r-blocker-item warn">
              <span class="chip warn">${escHtml(w.code)}</span>
              ${w.tagName ? `<code>${escHtml(w.tagName)}</code>` : ''}
              <span>${escHtml(w.message)}</span>
            </div>
          `).join('')}
        </div>
      </div>
    `;
  }

  function renderLastExecutionBannerHtml() {
    const res = session.lastExecutionResult;
    if (!res) return '';
    const ex = res.execution;
    const status = String(ex?.status || (res.blocked ? 'BLOCKED' : 'FAILED')).toUpperCase();
    const cls = status === 'VERIFIED' ? 'ok' : (status === 'PARTIAL' ? 'warn' : 'crit');
    const steps = Array.isArray(ex?.steps) ? ex.steps : [];
    const blockers = Array.isArray(res.blockers) ? res.blockers : [];

    return `
      <div class="p4r-exec-banner ${cls}">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="chip ${statusChipClass(status)}">${escHtml(status)}</span>
            <strong style="font-size:12px;">
              ${escHtml(ex?.direction || 'DOWNLOAD')}${ex?.recipeName ? `: ${escHtml(ex.recipeName)}${ex.recipeVersion !== undefined && ex.recipeVersion !== null && ex.recipeVersion !== '' ? ` v${escHtml(ex.recipeVersion)}` : ''}` : ''}
            </strong>
            ${ex?.batchCode ? `<span class="chip cyan">BATCH: ${escHtml(ex.batchCode)}</span>` : ''}
            ${ex ? `
              <span class="p4r-muted num">
                ${escHtml(ex.verifiedSteps ?? 0)} / ${escHtml(ex.totalSteps ?? 0)} verified · ${escHtml(ex.durationMs ?? 0)} ms
              </span>
            ` : ''}
          </div>
          <div class="p4r-actions">
            ${ex?.id ? `<button type="button" class="btn sm" data-p4r-action="inspect-execution" data-p4r-id="${escHtml(ex.id)}">Inspect Steps</button>` : ''}
            <button type="button" class="btn sm" data-p4r-action="dismiss-exec-banner">Dismiss</button>
          </div>
        </div>
        ${res.message ? `<div style="font-size:11.5px;color:var(--text-secondary);">${escHtml(res.message)}</div>` : ''}
        ${blockers.length > 0 ? `
          <div class="p4r-blocker-list">
            ${blockers.map((b) => `
              <div class="p4r-blocker-item">
                ${b.code ? `<span class="chip crit">${escHtml(b.code)}</span>` : ''}
                ${b.tagName ? `<code>${escHtml(b.tagName)}</code>` : ''}
                <span>${escHtml(b.message || b.reason || String(b))}</span>
              </div>
            `).join('')}
          </div>
        ` : ''}
        ${steps.length > 0 ? `
          <div class="p4r-step-pills">
            ${steps.map((st) => {
              const sSt = String(st.status || '').toUpperCase();
              const pCls = sSt === 'VERIFIED' ? 'ok' : 'crit';
              return `
                <span class="p4r-step-pill ${pCls}" title="${escHtml(st.errorMessage || `${st.tagName}: target=${fmtVal(st.targetValue)} readback=${fmtVal(st.readbackValue)}`)}">
                  <strong>${escHtml(st.paramKey)}</strong>
                  <span>${escHtml(fmtVal(st.targetValue))} → ${escHtml(fmtVal(st.readbackValue))}</span>
                  <span class="chip ${statusChipClass(sSt)}" style="min-height:16px;padding:0 4px;font-size:9px;">${escHtml(sSt)}</span>
                </span>
              `;
            }).join('')}
          </div>
        ` : ''}
      </div>
    `;
  }

  function renderDiffTableHtml() {
    if (!session.selectedRecipeId) {
      return `
        <div class="panel">
          <div class="panel-body p4r-empty">
            <div>Select a template and recipe above to inspect live PLC comparison and download setpoints.</div>
          </div>
        </div>
      `;
    }
    if (!session.preview) return '';
    const items = Array.isArray(session.preview.diff?.items) ? session.preview.diff.items : [];
    const dSum = session.preview.diff?.summary || { totalParams: 0, inSyncCount: 0, outOfSyncCount: 0, badQualityCount: 0 };
    const rec = session.preview.recipe;

    return `
      <div class="panel">
        <div class="panel-head">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="pane-title">Live PLC Comparison — ${escHtml(rec?.name || '')} v${escHtml(rec?.version ?? '')}</span>
            <span class="chip ${statusChipClass(rec?.status)}">${escHtml(rec?.status || '')}</span>
            ${rec?.code ? `<span class="chip">${escHtml(rec.code)}</span>` : ''}
          </div>
          <div class="p4r-actions">
            <span class="chip ok">IN SYNC: ${dSum.inSyncCount}</span>
            <span class="chip ${dSum.outOfSyncCount > 0 ? 'warn' : ''}">DIFF/OUT: ${dSum.outOfSyncCount}</span>
            ${dSum.badQualityCount > 0 ? `<span class="chip crit">BAD QUALITY: ${dSum.badQualityCount}</span>` : ''}
            <span class="p4r-muted" style="font-size:10px;">Live 4s poll</span>
          </div>
        </div>
        <div class="table-wrap">
          <table class="data-table compact p4r-table">
            <thead>
              <tr>
                <th>Parameter</th>
                <th>Tag</th>
                <th class="num-col">Recipe Target</th>
                <th class="num-col">Live PLC Value</th>
                <th>Quality</th>
                <th>Limits (Min–Max / Tol)</th>
                <th style="text-align:right;">Sync Status</th>
              </tr>
            </thead>
            <tbody>
              ${items.length === 0
                ? `<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:16px;">This template has no parameters.</td></tr>`
                : items.map((item) => {
                    const isBad = item.liveQuality !== 'GOOD';
                    const syncLabel = isBad ? 'BAD' : (item.inSync ? 'IN SYNC' : 'DIFF');
                    const rowCls = isBad ? 'p4r-bad-row' : (!item.inSync ? 'p4r-diff-row' : '');
                    const qCls = qualityChipClass(item.liveQuality) || statusChipClass(item.liveQuality);
                    const deltaStr = !isBad && !item.inSync && item.delta !== null && item.delta !== undefined
                      ? ` (Δ ${item.delta > 0 ? '+' : ''}${item.delta})`
                      : '';
                    return `
                      <tr class="${rowCls}">
                        <td>
                          <div style="font-weight:600;">${escHtml(item.label)}</div>
                          <div class="p4r-muted num" style="font-size:10px;">${escHtml(item.paramKey)} · ${escHtml(item.dataType)}</div>
                        </td>
                        <td><code>${escHtml(item.tagName)}</code></td>
                        <td class="num-col num" style="font-weight:700;">${escHtml(fmtVal(item.targetValue, item.unit || ''))}</td>
                        <td class="num-col num">
                          ${escHtml(fmtVal(item.liveValue, item.liveValue !== null && item.liveValue !== undefined ? (item.unit || '') : ''))}
                          ${deltaStr ? `<span class="p4r-muted">${escHtml(deltaStr)}</span>` : ''}
                        </td>
                        <td><span class="chip ${qCls}">${escHtml(item.liveQuality)}</span></td>
                        <td class="num" style="font-size:10.5px;color:var(--text-secondary);">${escHtml(fmtLimits(item.minValue, item.maxValue, item.tolerance))}</td>
                        <td style="text-align:right;"><span class="chip ${statusChipClass(syncLabel)}">${escHtml(syncLabel)}</span></td>
                      </tr>
                    `;
                  }).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  function renderConsoleTab() {
    ensureConsoleSelection();

    if (session.templates.length === 0) {
      const hasWritable = (session.tagsCtx.writableTags || []).length > 0;
      bodyEl.innerHTML = `
        <div class="panel">
          <div class="panel-body p4r-empty">
            <div style="font-size:13px;font-weight:700;color:var(--text-primary);">No Recipe Templates Configured</div>
            <div>Create your first Recipe Template to map writable PLC setpoint tags, safety bounds, and interlock conditions.</div>
            <div class="p4r-actions">
              <button type="button" class="btn primary" data-p4r-action="new-template" ${guardAttr(canEngineer, !hasWritable, ENGINEER_ROLE_TITLE, 'Configure writable tags in Comm Setup first')}>+ New Recipe Template</button>
              <button type="button" class="btn" data-p4r-tab-jump="templates">Open Templates Tab</button>
            </div>
          </div>
        </div>
      `;
      return;
    }

    const tplRecipes = session.recipes.filter((r) => r.templateId === session.selectedTemplateId);
    const selectedTpl = getTemplateById(session.selectedTemplateId);
    const activeInfo = getActiveRecipeInfoMap().get(session.selectedTemplateId) || null;
    const isAllowed = session.preview?.interlocks?.allowed === true;

    const tplOpts = session.templates.map((t) => {
      const area = t.equipmentArea ? ` · ${t.equipmentArea}` : '';
      const pCount = Array.isArray(t.parameters) ? t.parameters.length : 0;
      return `<option value="${escHtml(t.id)}"${t.id === session.selectedTemplateId ? ' selected' : ''}>${escHtml(t.name)}${escHtml(area)} (${pCount} params)</option>`;
    }).join('');

    const recOpts = tplRecipes.length === 0
      ? `<option value="">— No recipes for this template —</option>`
      : tplRecipes.map((r) => {
          const codeStr = r.code ? ` [${r.code}]` : '';
          return `<option value="${escHtml(r.id)}"${r.id === session.selectedRecipeId ? ' selected' : ''}>[${escHtml(r.status)}] ${escHtml(r.name)} v${r.version}${escHtml(codeStr)}</option>`;
        }).join('');

    bodyEl.innerHTML = `
      <div class="p4r-toolbar">
        <div class="p4r-console-bar" style="width:100%;">
          <div class="p4r-field">
            <label>Recipe Template</label>
            <select class="tb-select" data-p4r-console-template>${tplOpts}</select>
          </div>
          <div class="p4r-field">
            <label>Recipe &amp; Version</label>
            <select class="tb-select" data-p4r-console-recipe ${tplRecipes.length === 0 ? 'disabled' : ''}>${recOpts}</select>
          </div>
          <div class="p4r-field">
            <label>Batch Code (Optional)</label>
            <input type="text" class="input" maxlength="64" placeholder="e.g. BATCH-2026-041" data-p4r-console-batch value="${escHtml(session.batchCode)}" />
          </div>
          <div class="p4r-actions">
            <button type="button" class="btn ${isAllowed ? 'primary' : 'warn'}" data-p4r-action="open-download-modal" ${guardAttr(canOperate, !session.selectedRecipeId || session.busy, OPERATOR_ROLE_TITLE)}>
              Download to PLC
            </button>
            <button type="button" class="btn" data-p4r-action="open-upload-modal" ${guardAttr(canOperate, !selectedTpl || session.busy, OPERATOR_ROLE_TITLE)}>
              Upload from PLC
            </button>
            <button type="button" class="btn sm" data-p4r-action="refresh-preview" ${!session.selectedRecipeId ? 'disabled' : ''}>
              Preview Diff
            </button>
          </div>
        </div>
        ${activeInfo ? `
          <div style="width:100%;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding-top:6px;border-top:1px solid var(--border-hairline);font-size:11px;">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <span class="p4r-muted">Active PLC Recipe on ${escHtml(selectedTpl?.name || '')}:</span>
              <strong>${escHtml(activeInfo.recipeName)} v${escHtml(activeInfo.recipeVersion)}</strong>
              <span class="chip ${activeInfo.inSync ? 'ok' : 'warn'}">${activeInfo.inSync ? 'IN SYNC' : `DRIFT (${activeInfo.syncSummary?.outOfSyncCount || 0})`}</span>
            </div>
            <span class="p4r-muted">Loaded ${escHtml(fmtTs(activeInfo.loadedAt))} by ${escHtml(activeInfo.loadedBy || '—')}</span>
          </div>
        ` : ''}
      </div>

      ${tplRecipes.length === 0 ? `
        <div class="panel">
          <div class="panel-body p4r-empty">
            <div>No recipes exist yet for template <strong>${escHtml(selectedTpl?.name || '')}</strong>.</div>
            <div class="p4r-actions">
              <button type="button" class="btn primary" data-p4r-action="new-recipe" data-p4r-tpl-id="${escHtml(session.selectedTemplateId)}" ${guardAttr(canEngineer, false, ENGINEER_ROLE_TITLE)}>+ New Recipe</button>
              <button type="button" class="btn" data-p4r-action="open-upload-modal" ${guardAttr(canOperate, !selectedTpl || session.busy, OPERATOR_ROLE_TITLE)}>Upload Current PLC Values as Draft</button>
            </div>
          </div>
        </div>
      ` : ''}

      <div data-p4r-console-exec-banner>${renderLastExecutionBannerHtml()}</div>
      <div data-p4r-console-interlocks>${renderInterlockPanelHtml()}</div>
      <div data-p4r-console-diff>${renderDiffTableHtml()}</div>
    `;
  }

  function updateConsoleLiveSections() {
    if (session.activeTab !== 'console') return;
    const ilSlot = bodyEl.querySelector('[data-p4r-console-interlocks]');
    const diffSlot = bodyEl.querySelector('[data-p4r-console-diff]');
    const bannerSlot = bodyEl.querySelector('[data-p4r-console-exec-banner]');
    if (!ilSlot || !diffSlot) {
      renderConsoleTab();
      return;
    }
    ilSlot.innerHTML = renderInterlockPanelHtml();
    diffSlot.innerHTML = renderDiffTableHtml();
    if (bannerSlot) bannerSlot.innerHTML = renderLastExecutionBannerHtml();

    const selectedTpl = getTemplateById(session.selectedTemplateId);
    const dlBtn = bodyEl.querySelector('[data-p4r-action="open-download-modal"]');
    if (dlBtn) {
      const allowed = session.preview?.interlocks?.allowed === true;
      dlBtn.classList.toggle('primary', allowed);
      dlBtn.classList.toggle('warn', !allowed);
      dlBtn.disabled = !canOperate || !session.selectedRecipeId || session.busy;
      if (!canOperate) dlBtn.setAttribute('title', OPERATOR_ROLE_TITLE);
      else dlBtn.removeAttribute('title');
    }
    bodyEl.querySelectorAll('[data-p4r-action="open-upload-modal"]').forEach((ulBtn) => {
      ulBtn.disabled = !canOperate || !selectedTpl || session.busy;
      if (!canOperate) ulBtn.setAttribute('title', OPERATOR_ROLE_TITLE);
      else ulBtn.removeAttribute('title');
    });
  }

  // ==================== TAB 2: RECIPES & VERSIONS ====================

  function getFilteredRecipes() {
    const q = session.recFilterSearch.trim().toLowerCase();
    return session.recipes.filter((r) => {
      if (session.recFilterTemplateId && r.templateId !== session.recFilterTemplateId) return false;
      if (session.recFilterStatus && String(r.status).toUpperCase() !== session.recFilterStatus) return false;
      if (q) {
        const hay = `${r.name} ${r.code || ''} ${r.templateName || ''} ${r.description || ''} ${r.notes || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderRecipesTableInner() {
    const filtered = getFilteredRecipes();
    const tplMap = new Map(session.templates.map((t) => [t.id, t]));

    if (filtered.length === 0) {
      return `
        <div class="p4r-empty">
          <div>${session.recipes.length === 0 ? 'No recipes created yet.' : 'No recipes match your current filters.'}</div>
          ${session.templates.length > 0
            ? `<button type="button" class="btn primary" data-p4r-action="new-recipe" ${guardAttr(canEngineer, false, ENGINEER_ROLE_TITLE)}>+ Create Recipe</button>`
            : `<button type="button" class="btn primary" data-p4r-action="new-template" ${guardAttr(canEngineer, false, ENGINEER_ROLE_TITLE)}>+ Create Template First</button>`}
        </div>
      `;
    }

    return `
      <div class="table-wrap">
        <table class="data-table compact p4r-table">
          <thead>
            <tr>
              <th>Recipe Name</th>
              <th>Code</th>
              <th>Template</th>
              <th>Ver</th>
              <th>Status</th>
              <th>Approved By</th>
              <th style="text-align:right;">Actions</th>
            </tr>
          </thead>
          <tbody>
            ${filtered.map((r) => {
              const tpl = tplMap.get(r.templateId);
              const tplName = r.templateName || tpl?.name || r.templateId;
              const isDraft = r.status === 'DRAFT';
              const isArchived = r.status === 'ARCHIVED';
              const isActiveOnPlc = tpl?.activeRecipeId === r.id;
              return `
                <tr>
                  <td>
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                      <strong>${escHtml(r.name)}</strong>
                      ${isActiveOnPlc ? '<span class="chip cyan">ACTIVE ON PLC</span>' : ''}
                    </div>
                    ${r.description ? `<div class="p4r-muted">${escHtml(r.description)}</div>` : ''}
                  </td>
                  <td class="num">${r.code ? `<code>${escHtml(r.code)}</code>` : '<span class="p4r-muted">—</span>'}</td>
                  <td>${escHtml(tplName)}</td>
                  <td class="num"><strong>v${escHtml(r.version)}</strong></td>
                  <td><span class="chip ${statusChipClass(r.status)}">${escHtml(r.status)}</span></td>
                  <td>
                    ${r.approvedBy
                      ? `<div>${escHtml(r.approvedBy)}</div><div class="p4r-muted" style="font-size:10px;">${escHtml(fmtTs(r.approvedAt))}</div>`
                      : '<span class="p4r-muted">—</span>'}
                  </td>
                  <td style="text-align:right;">
                    <div class="p4r-actions" style="justify-content:flex-end;">
                      <button type="button" class="btn sm primary" data-p4r-action="open-in-console" data-p4r-id="${escHtml(r.id)}">Console</button>
                      ${isDraft ? `<button type="button" class="btn sm" data-p4r-action="edit-recipe" data-p4r-id="${escHtml(r.id)}" ${guardAttr(canEngineer, false, ENGINEER_ROLE_TITLE)}>Edit</button>` : ''}
                      <button type="button" class="btn sm" data-p4r-action="clone-recipe" data-p4r-id="${escHtml(r.id)}" ${guardAttr(canEngineer, false, ENGINEER_ROLE_TITLE)}>Clone</button>
                      ${isDraft ? `<button type="button" class="btn sm ok" data-p4r-action="approve-recipe" data-p4r-id="${escHtml(r.id)}" ${guardAttr(canEngineer, false, ENGINEER_ROLE_TITLE)}>Approve</button>` : ''}
                      ${!isArchived ? `<button type="button" class="btn sm warn" data-p4r-action="archive-recipe" data-p4r-id="${escHtml(r.id)}" ${guardAttr(canEngineer, false, ENGINEER_ROLE_TITLE)}>Archive</button>` : ''}
                      <button type="button" class="btn sm" data-p4r-action="export-recipe" data-p4r-id="${escHtml(r.id)}">Export</button>
                      <button type="button" class="btn sm crit" data-p4r-action="delete-recipe" data-p4r-id="${escHtml(r.id)}" ${guardAttr(canEngineer, false, ENGINEER_ROLE_TITLE)}>Delete</button>
                    </div>
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  function renderRecipesTab() {
    const tplOpts = [
      `<option value="">All Templates (${session.templates.length})</option>`,
      ...session.templates.map((t) => `<option value="${escHtml(t.id)}"${t.id === session.recFilterTemplateId ? ' selected' : ''}>${escHtml(t.name)}</option>`),
    ].join('');

    bodyEl.innerHTML = `
      <div class="p4r-toolbar" style="justify-content:space-between;">
        <div style="display:flex;align-items:flex-end;gap:8px;flex-wrap:wrap;flex:1 1 420px;">
          <div class="p4r-field" style="min-width:170px;">
            <label>Template</label>
            <select class="tb-select" data-p4r-filter="rec-template">${tplOpts}</select>
          </div>
          <div class="p4r-field" style="min-width:130px;">
            <label>Status</label>
            <select class="tb-select" data-p4r-filter="rec-status">
              <option value=""${session.recFilterStatus === '' ? ' selected' : ''}>ALL</option>
              <option value="DRAFT"${session.recFilterStatus === 'DRAFT' ? ' selected' : ''}>DRAFT</option>
              <option value="APPROVED"${session.recFilterStatus === 'APPROVED' ? ' selected' : ''}>APPROVED</option>
              <option value="ARCHIVED"${session.recFilterStatus === 'ARCHIVED' ? ' selected' : ''}>ARCHIVED</option>
            </select>
          </div>
          <div class="p4r-field" style="flex:1 1 180px;min-width:160px;">
            <label>Search</label>
            <input type="search" class="input" placeholder="Filter by name, code, description…" data-p4r-filter="rec-search" value="${escHtml(session.recFilterSearch)}" />
          </div>
        </div>
        <div class="p4r-actions">
          <button type="button" class="btn primary" data-p4r-action="new-recipe" ${guardAttr(canEngineer, session.templates.length === 0, ENGINEER_ROLE_TITLE)}>+ New Recipe</button>
          <button type="button" class="btn" data-p4r-action="import-recipe" ${guardAttr(canEngineer, session.templates.length === 0, ENGINEER_ROLE_TITLE)}>Import JSON</button>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">Versioned Recipes</span>
          <span class="p4r-muted">Approved &amp; Archived recipes are immutable — Clone to create a new Draft version.</span>
        </div>
        <div data-p4r-recipes-table>${renderRecipesTableInner()}</div>
      </div>
    `;
  }

  function updateRecipesTableSlot() {
    const slot = bodyEl.querySelector('[data-p4r-recipes-table]');
    if (slot) slot.innerHTML = renderRecipesTableInner();
  }

  // ==================== TAB 3: TEMPLATES & TAG MAPPING ====================

  function renderTemplatesTab() {
    const activeMap = getActiveRecipeInfoMap();
    const hasWritable = (session.tagsCtx.writableTags || []).length > 0;

    bodyEl.innerHTML = `
      <div class="p4r-toolbar" style="justify-content:space-between;align-items:center;">
        <div>
          <strong style="font-size:12px;">Equipment Templates &amp; PLC Tag Mapping</strong>
          <div class="p4r-muted">Bind writable PLC setpoint tags, min/max engineering bounds, verification tolerances, and safety interlocks.</div>
        </div>
        <div class="p4r-actions">
          <button type="button" class="btn primary" data-p4r-action="new-template" ${guardAttr(canEngineer, !hasWritable, ENGINEER_ROLE_TITLE, 'Configure writable tags in Comm Setup first')}>+ New Template</button>
        </div>
      </div>

      ${session.templates.length === 0 ? `
        <div class="panel">
          <div class="panel-body p4r-empty">
            <div>No recipe templates have been defined yet.</div>
            ${hasWritable
              ? `<button type="button" class="btn primary" data-p4r-action="new-template" ${guardAttr(canEngineer, false, ENGINEER_ROLE_TITLE)}>+ Create First Template</button>`
              : `<button type="button" class="btn primary" data-p4r-action="open-comm">Open Comm Setup to Configure Writable Tags</button>`}
          </div>
        </div>
      ` : `
        <div class="p4r-tpl-grid">
          ${session.templates.map((tpl) => {
            const active = activeMap.get(tpl.id);
            const params = Array.isArray(tpl.parameters) ? tpl.parameters : [];
            return `
              <div class="p4r-tpl-card">
                <div class="panel-head">
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;">
                    <strong style="font-size:12.5px;color:var(--text-primary);">${escHtml(tpl.name)}</strong>
                    ${tpl.equipmentArea ? `<span class="chip cyan">${escHtml(tpl.equipmentArea)}</span>` : ''}
                  </div>
                  <div class="p4r-actions">
                    <span class="chip">${params.length} PARAM${params.length === 1 ? '' : 'S'}</span>
                    <span class="chip">${escHtml(tpl.recipeCount ?? 0)} RECIPES</span>
                  </div>
                </div>

                <div class="p4r-tpl-body">
                  ${tpl.description ? `<div style="font-size:11.5px;color:var(--text-secondary);">${escHtml(tpl.description)}</div>` : ''}

                  <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:6px 8px;background:var(--bg-elevated);border:1px solid var(--border-hairline);border-radius:var(--radius-xs);font-size:11px;">
                    <div>
                      <span class="p4r-muted">Active Recipe: </span>
                      ${active
                        ? `<strong>${escHtml(active.recipeName)} v${escHtml(active.recipeVersion)}</strong>`
                        : '<span class="p4r-muted">None loaded</span>'}
                    </div>
                    ${active
                      ? `<span class="chip ${active.inSync ? 'ok' : 'warn'}">${active.inSync ? 'IN SYNC' : `DRIFT (${active.syncSummary?.outOfSyncCount || 0})`}</span>`
                      : ''}
                  </div>

                  <div class="p4r-tpl-meta">
                    <span class="chip ${tpl.blockOnCriticalAlarms ? 'ok' : ''}">Block Crit Alarms: ${tpl.blockOnCriticalAlarms ? 'ON' : 'OFF'}</span>
                    <span class="chip ${tpl.requireApproved ? 'ok' : ''}">Require Approved: ${tpl.requireApproved ? 'ON' : 'OFF'}</span>
                    <span class="chip ${tpl.stopOnError ? 'ok' : ''}">Stop on Error: ${tpl.stopOnError ? 'ON' : 'OFF'}</span>
                    <span class="chip ${tpl.verifyReadback ? 'cyan' : ''}">Verify Readback: ${tpl.verifyReadback ? 'ON' : 'OFF'}</span>
                    ${tpl.interlockTag ? `<span class="chip warn">Interlock: ${escHtml(tpl.interlockTag)} ${escHtml(tpl.interlockOperator || '==')} ${escHtml(fmtVal(tpl.interlockExpectedValue))}</span>` : ''}
                  </div>

                  <div class="table-wrap" style="max-height:175px;overflow:auto;border:1px solid var(--border-hairline);border-radius:var(--radius-xs);">
                    <table class="data-table compact p4r-table">
                      <thead>
                        <tr>
                          <th>Parameter</th>
                          <th>Writable Tag</th>
                          <th>Type</th>
                          <th>Bounds / Tol</th>
                          <th class="num-col">Default</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${params.map((p) => `
                          <tr>
                            <td><strong>${escHtml(p.label)}</strong> <span class="p4r-muted num">(${escHtml(p.paramKey)})</span></td>
                            <td><code>${escHtml(p.tagName)}</code></td>
                            <td class="num">${escHtml(p.dataType)}${p.unit ? ` (${escHtml(p.unit)})` : ''}</td>
                            <td class="num" style="font-size:10px;color:var(--text-secondary);">${escHtml(fmtLimits(p.minValue, p.maxValue, p.tolerance))}</td>
                            <td class="num-col num">${escHtml(fmtVal(p.defaultValue))}</td>
                          </tr>
                        `).join('')}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div class="p4r-tpl-foot">
                  <span class="p4r-muted">Updated ${escHtml(fmtTs(tpl.updatedAt))}</span>
                  <div class="p4r-actions">
                    <button type="button" class="btn sm primary" data-p4r-action="console-template" data-p4r-id="${escHtml(tpl.id)}">Open Console</button>
                    <button type="button" class="btn sm" data-p4r-action="new-recipe" data-p4r-tpl-id="${escHtml(tpl.id)}" ${guardAttr(canEngineer, false, ENGINEER_ROLE_TITLE)}>+ Recipe</button>
                    <button type="button" class="btn sm" data-p4r-action="edit-template" data-p4r-id="${escHtml(tpl.id)}" ${guardAttr(canEngineer, false, ENGINEER_ROLE_TITLE)}>Edit</button>
                    <button type="button" class="btn sm crit" data-p4r-action="delete-template" data-p4r-id="${escHtml(tpl.id)}" ${guardAttr(canEngineer, false, ENGINEER_ROLE_TITLE)}>Delete</button>
                  </div>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `}
    `;
  }

  // ==================== TAB 4: EXECUTION HISTORY ====================

  function renderExecutionsTableInner() {
    if (session.execLoading) {
      return `<div class="p4-live-empty">Loading execution audit trail…</div>`;
    }
    const items = Array.isArray(session.execData?.items) ? session.execData.items : [];
    const total = Number(session.execData?.total || 0);
    const page = Number(session.execData?.page || session.execPage || 1);
    const limit = Number(session.execData?.limit || session.execLimit || 25);
    const totalPages = Math.max(1, Math.ceil(total / Math.max(1, limit)));

    if (items.length === 0) {
      return `<div class="p4r-empty">No recipe download/upload execution records match the selected filters.</div>`;
    }

    return `
      <div class="table-wrap">
        <table class="data-table compact p4r-table">
          <thead>
            <tr>
              <th>Time</th>
              <th>Direction</th>
              <th>Template</th>
              <th>Recipe</th>
              <th>Batch Code</th>
              <th>Status</th>
              <th>Steps</th>
              <th>Actor</th>
              <th class="num-col">Duration</th>
              <th style="text-align:right;">Details</th>
            </tr>
          </thead>
          <tbody>
            ${items.map((ex) => `
              <tr>
                <td class="num" style="white-space:nowrap;">${escHtml(fmtTs(ex.startedAt))}</td>
                <td><span class="chip ${statusChipClass(ex.direction)}">${escHtml(ex.direction)}</span></td>
                <td>${escHtml(ex.templateName)}</td>
                <td>
                  <strong>${escHtml(ex.recipeName)}</strong>
                  <span class="p4r-muted num">v${escHtml(ex.recipeVersion)}</span>
                </td>
                <td class="num">${ex.batchCode ? `<code>${escHtml(ex.batchCode)}</code>` : '<span class="p4r-muted">—</span>'}</td>
                <td>
                  <span class="chip ${statusChipClass(ex.status)}" title="${escHtml(ex.blockedReason || '')}">${escHtml(ex.status)}</span>
                </td>
                <td class="num">
                  <span style="color:var(--status-ok);font-weight:700;">${escHtml(ex.verifiedSteps)}</span> / ${escHtml(ex.totalSteps)}
                  ${ex.failedSteps > 0 ? ` <span style="color:var(--alarm-crit);">(${escHtml(ex.failedSteps)} err)</span>` : ''}
                </td>
                <td>
                  <span>${escHtml(ex.actor)}</span>
                  ${ex.role ? `<span class="p4r-muted">(${escHtml(ex.role)})</span>` : ''}
                </td>
                <td class="num-col num">${escHtml(ex.durationMs)} ms</td>
                <td style="text-align:right;">
                  <button type="button" class="btn sm" data-p4r-action="inspect-execution" data-p4r-id="${escHtml(ex.id)}">Inspect Steps</button>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
      <div class="p4r-pager">
        <span>Showing ${items.length} of ${total} record(s) · Page ${page} / ${totalPages}</span>
        <div class="p4r-actions">
          <button type="button" class="btn sm" data-p4r-action="exec-prev" ${page <= 1 ? 'disabled' : ''}>Prev</button>
          <button type="button" class="btn sm" data-p4r-action="exec-next" ${page >= totalPages ? 'disabled' : ''}>Next</button>
        </div>
      </div>
    `;
  }

  function renderExecutionsTab() {
    const tplOpts = [
      `<option value="">All Templates</option>`,
      ...session.templates.map((t) => `<option value="${escHtml(t.id)}"${t.id === session.execFilterTemplateId ? ' selected' : ''}>${escHtml(t.name)}</option>`),
    ].join('');

    bodyEl.innerHTML = `
      <div class="p4r-toolbar" style="justify-content:space-between;">
        <div style="display:flex;align-items:flex-end;gap:8px;flex-wrap:wrap;">
          <div class="p4r-field" style="min-width:170px;">
            <label>Template</label>
            <select class="tb-select" data-p4r-filter="exec-template">${tplOpts}</select>
          </div>
          <div class="p4r-field" style="min-width:130px;">
            <label>Status</label>
            <select class="tb-select" data-p4r-filter="exec-status">
              <option value=""${session.execFilterStatus === '' ? ' selected' : ''}>ALL</option>
              <option value="VERIFIED"${session.execFilterStatus === 'VERIFIED' ? ' selected' : ''}>VERIFIED</option>
              <option value="PARTIAL"${session.execFilterStatus === 'PARTIAL' ? ' selected' : ''}>PARTIAL</option>
              <option value="FAILED"${session.execFilterStatus === 'FAILED' ? ' selected' : ''}>FAILED</option>
              <option value="BLOCKED"${session.execFilterStatus === 'BLOCKED' ? ' selected' : ''}>BLOCKED</option>
            </select>
          </div>
          <div class="p4r-field" style="min-width:130px;">
            <label>Direction</label>
            <select class="tb-select" data-p4r-filter="exec-direction">
              <option value=""${session.execFilterDirection === '' ? ' selected' : ''}>ALL</option>
              <option value="DOWNLOAD"${session.execFilterDirection === 'DOWNLOAD' ? ' selected' : ''}>DOWNLOAD</option>
              <option value="UPLOAD"${session.execFilterDirection === 'UPLOAD' ? ' selected' : ''}>UPLOAD</option>
            </select>
          </div>
        </div>
        <div class="p4r-actions">
          <button type="button" class="btn sm" data-p4r-action="export-exec-csv">Export CSV</button>
          <button type="button" class="btn sm primary" data-p4r-action="export-exec-html">Export HTML Audit Report</button>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">Recipe Execution Audit Log</span>
          <span class="p4r-muted">Immutable step-by-step PLC write &amp; readback verification history</span>
        </div>
        <div data-p4r-exec-table>${renderExecutionsTableInner()}</div>
      </div>
    `;
  }

  function updateExecutionsTableSlot() {
    const slot = bodyEl.querySelector('[data-p4r-exec-table]');
    if (slot) slot.innerHTML = renderExecutionsTableInner();
  }

  function renderActiveTab() {
    syncTabButtons();
    renderHeaderMeta();
    renderKpis();
    renderFeedback();
    if (session.activeTab === 'console') renderConsoleTab();
    else if (session.activeTab === 'recipes') renderRecipesTab();
    else if (session.activeTab === 'templates') renderTemplatesTab();
    else if (session.activeTab === 'executions') renderExecutionsTab();
  }

  // ==================== MODALS ====================

  function renderModal() {
    if (!modalHostEl) return;
    const m = session.modal;
    if (!m) {
      modalHostEl.innerHTML = '';
      return;
    }

    const errBanner = m.error
      ? `<div class="p4r-err-banner" role="alert"><span>${escHtml(m.error)}</span></div>`
      : '';

    let contentHtml = '';
    let wide = false;

    if (m.type === 'confirm-download') {
      const rec = m.recipe;
      const tpl = m.template;
      const hasPreview = Boolean(m.preview && m.preview.interlocks);
      const il = hasPreview
        ? m.preview.interlocks
        : { allowed: false, pending: true, blockers: [], warnings: [] };
      const diffSum = m.preview?.diff?.summary || {};
      const paramCount = Array.isArray(tpl?.parameters) ? tpl.parameters.length : 0;

      contentHtml = `
        <div class="pane-head" style="background:var(--bg-rail);">
          <span class="pane-title" style="color:var(--text-primary);">Confirm PLC Recipe Download</span>
          <button type="button" class="icon-btn" data-p4r-action="close-modal" aria-label="Close">✕</button>
        </div>
        <div class="p4r-modal-body">
          ${errBanner}
          ${il.pending ? `
            <div class="p4r-warn-banner">
              <span>Live preview is unavailable — backend safety interlocks will still be enforced on download.</span>
            </div>
          ` : (!il.allowed ? `
            <div class="p4r-err-banner">
              <span><strong>Safety Interlock Warning:</strong> ${il.blockers.length} blocker(s) currently active (${escHtml(il.blockers.map((b) => b.code).join(', '))}). Proceeding will be evaluated &amp; blocked by the backend safety engine and recorded in the audit log.</span>
            </div>
          ` : `
            <div class="p4r-notice">
              <span>All pre-download safety interlocks passed. Parameters will be written sequentially to PLC with ${tpl?.verifyReadback ? 'readback verification' : 'write confirmation'}.</span>
            </div>
          `)}
          <div class="kv-table">
            <div class="kv-item"><span class="k">Template</span><span class="v"><strong>${escHtml(tpl?.name || '')}</strong>${tpl?.equipmentArea ? ` (${escHtml(tpl.equipmentArea)})` : ''}</span></div>
            <div class="kv-item"><span class="k">Recipe</span><span class="v"><strong>${escHtml(rec?.name || '')}</strong> · v${escHtml(rec?.version ?? '')} <span class="chip ${statusChipClass(rec?.status)}">${escHtml(rec?.status || '')}</span></span></div>
            <div class="kv-item"><span class="k">Batch Code</span><span class="v num">${escHtml(m.batchCode || '—')}</span></div>
            <div class="kv-item"><span class="k">Parameters to Write</span><span class="v num">${paramCount} parameter(s) (${hasPreview ? `${escHtml(diffSum.outOfSyncCount ?? 0)} differing from live PLC` : 'live diff unavailable'})</span></div>
            <div class="kv-item"><span class="k">Stop on Error / Verify Readback</span><span class="v">${tpl?.stopOnError ? 'Stop on Error' : 'Continue on Error'} · ${tpl?.verifyReadback ? 'Verify Readback ON' : 'Verify Readback OFF'}</span></div>
          </div>
        </div>
        <div class="p4r-modal-foot">
          <span class="p4r-muted">Actor: ${escHtml(session.actor || 'default')} (${escHtml(roleLabel)})</span>
          <div class="p4r-actions">
            <button type="button" class="btn" data-p4r-action="close-modal" ${session.busy ? 'disabled' : ''}>Cancel</button>
            <button type="button" class="btn ${il.allowed ? 'primary' : (il.pending ? 'warn' : 'crit')}" data-p4r-action="execute-download" ${session.busy ? 'disabled' : ''}>
              ${session.busy ? 'Downloading…' : 'Confirm Download to PLC'}
            </button>
          </div>
        </div>
      `;
    } else if (m.type === 'upload-plc') {
      const tpl = m.template;
      const f = m.form;
      contentHtml = `
        <div class="pane-head" style="background:var(--bg-rail);">
          <span class="pane-title" style="color:var(--text-primary);">Upload Live PLC Setpoints as New Draft</span>
          <button type="button" class="icon-btn" data-p4r-action="close-modal" aria-label="Close">✕</button>
        </div>
        <div class="p4r-modal-body">
          ${errBanner}
          <div class="p4r-muted">
            Captures live GOOD-quality PLC values for all <strong>${tpl?.parameters?.length || 0}</strong> parameter(s) of template <strong>${escHtml(tpl?.name || '')}</strong> and saves them as a new <strong>DRAFT</strong> recipe.
          </div>
          <div class="p4r-form-grid-2">
            <div class="p4r-field">
              <label>New Draft Recipe Name</label>
              <input type="text" class="input" maxlength="120" data-p4r-mfield="name" value="${escHtml(f.name)}" placeholder="Leave blank for timestamped default" />
            </div>
            <div class="p4r-field">
              <label>Recipe Code (Optional)</label>
              <input type="text" class="input" maxlength="64" data-p4r-mfield="code" value="${escHtml(f.code)}" placeholder="e.g. UPL-001" />
            </div>
          </div>
          <div class="p4r-field">
            <label>Batch Code (Optional)</label>
            <input type="text" class="input" maxlength="64" data-p4r-mfield="batchCode" value="${escHtml(f.batchCode)}" placeholder="e.g. BATCH-2026-041" />
          </div>
          <div class="p4r-field">
            <label>Notes (Optional)</label>
            <textarea class="textarea" rows="3" maxlength="1000" data-p4r-mfield="notes" placeholder="Reason for capturing current PLC setpoints…">${escHtml(f.notes)}</textarea>
          </div>
        </div>
        <div class="p4r-modal-foot">
          <span class="p4r-muted">All tags must have GOOD live quality.</span>
          <div class="p4r-actions">
            <button type="button" class="btn" data-p4r-action="close-modal" ${session.busy ? 'disabled' : ''}>Cancel</button>
            <button type="button" class="btn primary" data-p4r-action="execute-upload" ${session.busy ? 'disabled' : ''}>
              ${session.busy ? 'Uploading…' : 'Upload from PLC'}
            </button>
          </div>
        </div>
      `;
    } else if (m.type === 'edit-recipe') {
      wide = true;
      const f = m.form;
      const tpl = getTemplateById(m.templateId);
      const params = Array.isArray(tpl?.parameters) ? tpl.parameters : [];
      const tplOpts = session.templates.map((t) => (
        `<option value="${escHtml(t.id)}"${t.id === m.templateId ? ' selected' : ''}>${escHtml(t.name)}${t.equipmentArea ? ` (${escHtml(t.equipmentArea)})` : ''}</option>`
      )).join('');

      contentHtml = `
        <div class="pane-head" style="background:var(--bg-rail);">
          <span class="pane-title" style="color:var(--text-primary);">${m.mode === 'edit' ? 'Edit Draft Recipe' : 'Create New Draft Recipe'}</span>
          <button type="button" class="icon-btn" data-p4r-action="close-modal" aria-label="Close">✕</button>
        </div>
        <div class="p4r-modal-body">
          ${errBanner}
          <div class="p4r-form-grid-3">
            <div class="p4r-field">
              <label>Template *</label>
              <select class="tb-select" data-p4r-recipe-tpl ${m.mode === 'edit' ? 'disabled' : ''}>${tplOpts}</select>
            </div>
            <div class="p4r-field">
              <label>Recipe Name *</label>
              <input type="text" class="input" maxlength="120" data-p4r-mfield="name" value="${escHtml(f.name)}" placeholder="e.g. Grade-A High Temp" />
            </div>
            <div class="p4r-field">
              <label>Recipe Code</label>
              <input type="text" class="input" maxlength="64" data-p4r-mfield="code" value="${escHtml(f.code)}" placeholder="e.g. RCP-100" />
            </div>
          </div>
          <div class="p4r-form-grid-2">
            <div class="p4r-field">
              <label>Description</label>
              <input type="text" class="input" maxlength="500" data-p4r-mfield="description" value="${escHtml(f.description)}" placeholder="Short product or process summary" />
            </div>
            <div class="p4r-field">
              <label>Operator / Engineering Notes</label>
              <input type="text" class="input" maxlength="1000" data-p4r-mfield="notes" value="${escHtml(f.notes)}" placeholder="Revision notes or SOP guidance" />
            </div>
          </div>

          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding-top:4px;">
            <strong style="font-size:11.5px;text-transform:uppercase;letter-spacing:0.04em;color:var(--text-secondary);">Setpoint Parameter Values (${params.length})</strong>
            <button type="button" class="btn sm" data-p4r-action="fill-recipe-defaults">Fill Template Defaults</button>
          </div>

          <div class="table-wrap" style="border:1px solid var(--border-subtle);border-radius:var(--radius-xs);">
            <table class="p4r-param-table">
              <thead>
                <tr>
                  <th>Parameter</th>
                  <th>PLC Tag</th>
                  <th>Type / Unit</th>
                  <th>Bounds (Min–Max)</th>
                  <th>Default</th>
                  <th style="width:170px;">Target Value *</th>
                </tr>
              </thead>
              <tbody>
                ${params.length === 0
                  ? `<tr><td colspan="6" style="text-align:center;padding:12px;color:var(--text-muted);">Selected template has no parameters.</td></tr>`
                  : params.map((p) => {
                      const val = Object.prototype.hasOwnProperty.call(f.values, p.paramKey)
                        ? f.values[p.paramKey]
                        : p.defaultValue;
                      let inputHtml;
                      if (p.dataType === 'boolean') {
                        const isTrue = val === true || String(val).toLowerCase() === 'true' || String(val) === '1';
                        inputHtml = `
                          <select class="tb-select" data-p4r-pval="${escHtml(p.paramKey)}">
                            <option value="true"${isTrue ? ' selected' : ''}>true</option>
                            <option value="false"${!isTrue ? ' selected' : ''}>false</option>
                          </select>
                        `;
                      } else if (p.dataType === 'number' || p.dataType === 'integer') {
                        const step = p.dataType === 'integer' ? '1' : 'any';
                        inputHtml = `<input type="number" step="${step}" class="input num" data-p4r-pval="${escHtml(p.paramKey)}" value="${escHtml(val ?? '')}" />`;
                      } else {
                        inputHtml = `<input type="text" class="input" maxlength="256" data-p4r-pval="${escHtml(p.paramKey)}" value="${escHtml(val ?? '')}" />`;
                      }
                      return `
                        <tr>
                          <td><strong>${escHtml(p.label)}</strong><div class="p4r-muted num" style="font-size:10px;">${escHtml(p.paramKey)}</div></td>
                          <td><code>${escHtml(p.tagName)}</code></td>
                          <td class="num">${escHtml(p.dataType)}${p.unit ? ` · ${escHtml(p.unit)}` : ''}</td>
                          <td class="num" style="color:var(--text-secondary);">${escHtml(fmtLimits(p.minValue, p.maxValue, 0))}</td>
                          <td class="num" style="color:var(--text-muted);">${escHtml(fmtVal(p.defaultValue))}</td>
                          <td>${inputHtml}</td>
                        </tr>
                      `;
                    }).join('')}
              </tbody>
            </table>
          </div>
        </div>
        <div class="p4r-modal-foot">
          <span class="p4r-muted">Backend validates types, template bounds, and PLC tag write limits.</span>
          <div class="p4r-actions">
            <button type="button" class="btn" data-p4r-action="close-modal" ${session.busy ? 'disabled' : ''}>Cancel</button>
            <button type="button" class="btn primary" data-p4r-action="save-recipe" ${session.busy ? 'disabled' : ''}>
              ${session.busy ? 'Saving…' : (m.mode === 'edit' ? 'Save Draft Changes' : 'Create Draft Recipe')}
            </button>
          </div>
        </div>
      `;
    } else if (m.type === 'clone-recipe') {
      const src = m.sourceRecipe;
      const f = m.form;
      contentHtml = `
        <div class="pane-head" style="background:var(--bg-rail);">
          <span class="pane-title" style="color:var(--text-primary);">Clone Recipe to New Draft Version</span>
          <button type="button" class="icon-btn" data-p4r-action="close-modal" aria-label="Close">✕</button>
        </div>
        <div class="p4r-modal-body">
          ${errBanner}
          <div class="p4r-muted">
            Cloning <strong>${escHtml(src.name)} v${escHtml(src.version)}</strong> (${escHtml(src.status)}). Keeping the same name automatically increments the version number.
          </div>
          <div class="p4r-form-grid-2">
            <div class="p4r-field">
              <label>New Recipe Name</label>
              <input type="text" class="input" maxlength="120" data-p4r-mfield="name" value="${escHtml(f.name)}" />
            </div>
            <div class="p4r-field">
              <label>Recipe Code</label>
              <input type="text" class="input" maxlength="64" data-p4r-mfield="code" value="${escHtml(f.code)}" />
            </div>
          </div>
          <div class="p4r-field">
            <label>Revision Notes</label>
            <textarea class="textarea" rows="3" maxlength="1000" data-p4r-mfield="notes" placeholder="Describe changes for this cloned version…">${escHtml(f.notes)}</textarea>
          </div>
        </div>
        <div class="p4r-modal-foot">
          <span class="p4r-muted">Cloned recipe starts in DRAFT status.</span>
          <div class="p4r-actions">
            <button type="button" class="btn" data-p4r-action="close-modal" ${session.busy ? 'disabled' : ''}>Cancel</button>
            <button type="button" class="btn primary" data-p4r-action="execute-clone" ${session.busy ? 'disabled' : ''}>
              ${session.busy ? 'Cloning…' : 'Clone as New Draft'}
            </button>
          </div>
        </div>
      `;
    } else if (m.type === 'import-recipe') {
      const f = m.form;
      const tplOpts = [
        `<option value="">(Use templateId / templateName from JSON)</option>`,
        ...session.templates.map((t) => `<option value="${escHtml(t.id)}"${t.id === f.fallbackTemplateId ? ' selected' : ''}>${escHtml(t.name)}</option>`),
      ].join('');
      contentHtml = `
        <div class="pane-head" style="background:var(--bg-rail);">
          <span class="pane-title" style="color:var(--text-primary);">Import Recipe JSON</span>
          <button type="button" class="icon-btn" data-p4r-action="close-modal" aria-label="Close">✕</button>
        </div>
        <div class="p4r-modal-body">
          ${errBanner}
          <div class="p4r-form-grid-2">
            <div class="p4r-field">
              <label>Load .json File</label>
              <input type="file" accept=".json,application/json" class="input" style="padding:3px 6px;" data-p4r-import-file />
            </div>
            <div class="p4r-field">
              <label>Target Template (Optional Override)</label>
              <select class="tb-select" data-p4r-mfield="fallbackTemplateId">${tplOpts}</select>
            </div>
          </div>
          <div class="p4r-field">
            <label>Recipe JSON Payload *</label>
            <textarea class="textarea" rows="10" data-p4r-mfield="rawJson" placeholder='Paste exported recipe JSON ({ "templateName": "...", "recipe": { "name": "...", "values": { ... } } })'>${escHtml(f.rawJson)}</textarea>
          </div>
        </div>
        <div class="p4r-modal-foot">
          <span class="p4r-muted">Imported recipes are validated and created in DRAFT status for the active project.</span>
          <div class="p4r-actions">
            <button type="button" class="btn" data-p4r-action="close-modal" ${session.busy ? 'disabled' : ''}>Cancel</button>
            <button type="button" class="btn primary" data-p4r-action="execute-import" ${session.busy ? 'disabled' : ''}>
              ${session.busy ? 'Importing…' : 'Import as Draft'}
            </button>
          </div>
        </div>
      `;
    } else if (m.type === 'edit-template') {
      wide = true;
      const f = m.form;
      const writableTags = session.tagsCtx.writableTags || [];
      const allTags = session.tagsCtx.allTags || [];
      const ilTagOpts = [
        `<option value="">— No Hardware Interlock Tag —</option>`,
        ...allTags.map((t) => `<option value="${escHtml(t.tag)}"${t.tag === f.interlockTag ? ' selected' : ''}>${escHtml(t.tag)} (${escHtml(t.deviceName || t.deviceId)} · ${escHtml(t.dataType)})</option>`),
        ...(f.interlockTag && !allTags.some((t) => t.tag === f.interlockTag)
          ? [`<option value="${escHtml(f.interlockTag)}" selected>${escHtml(f.interlockTag)} (unavailable)</option>`]
          : []),
      ].join('');
      const ilOpOpts = INTERLOCK_OPERATORS.map((op) => (
        `<option value="${escHtml(op)}"${op === (f.interlockOperator || '==') ? ' selected' : ''}>${escHtml(op)}</option>`
      )).join('');

      contentHtml = `
        <div class="pane-head" style="background:var(--bg-rail);">
          <span class="pane-title" style="color:var(--text-primary);">${m.mode === 'edit' ? 'Edit Recipe Template' : 'New Recipe Template'}</span>
          <button type="button" class="icon-btn" data-p4r-action="close-modal" aria-label="Close">✕</button>
        </div>
        <div class="p4r-modal-body">
          ${errBanner}
          <div class="p4r-form-grid-3">
            <div class="p4r-field">
              <label>Template Name *</label>
              <input type="text" class="input" maxlength="120" data-p4r-mfield="name" value="${escHtml(f.name)}" placeholder="e.g. Reactor Vessel R-101" />
            </div>
            <div class="p4r-field">
              <label>Equipment Area</label>
              <input type="text" class="input" maxlength="120" data-p4r-mfield="equipmentArea" value="${escHtml(f.equipmentArea)}" placeholder="e.g. Mixing Line 1" />
            </div>
            <div class="p4r-field">
              <label>Description</label>
              <input type="text" class="input" maxlength="500" data-p4r-mfield="description" value="${escHtml(f.description)}" placeholder="Template purpose &amp; scope" />
            </div>
          </div>

          <div style="padding:8px 10px;border:1px solid var(--border-subtle);border-radius:var(--radius-xs);background:var(--bg-elevated);display:flex;flex-direction:column;gap:8px;">
            <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:var(--text-muted);">Safety Policies &amp; Interlock Gate</div>
            <div class="p4r-check-grid">
              <label class="p4r-check"><input type="checkbox" data-p4r-mcheck="blockOnCriticalAlarms" ${f.blockOnCriticalAlarms ? 'checked' : ''} /><span>Block on Critical Alarms</span></label>
              <label class="p4r-check"><input type="checkbox" data-p4r-mcheck="requireApproved" ${f.requireApproved ? 'checked' : ''} /><span>Require APPROVED Status</span></label>
              <label class="p4r-check"><input type="checkbox" data-p4r-mcheck="stopOnError" ${f.stopOnError ? 'checked' : ''} /><span>Stop Sequential Write on Error</span></label>
              <label class="p4r-check"><input type="checkbox" data-p4r-mcheck="verifyReadback" ${f.verifyReadback ? 'checked' : ''} /><span>Verify PLC Readback</span></label>
            </div>
            <div class="p4r-form-grid-3">
              <div class="p4r-field">
                <label>Interlock Tag (Optional)</label>
                <select class="tb-select" data-p4r-mfield="interlockTag">${ilTagOpts}</select>
              </div>
              <div class="p4r-field">
                <label>Condition Operator</label>
                <select class="tb-select" data-p4r-mfield="interlockOperator">${ilOpOpts}</select>
              </div>
              <div class="p4r-field">
                <label>Expected Value (When Interlock Set)</label>
                <input type="text" class="input" maxlength="128" data-p4r-mfield="interlockExpectedValue" value="${escHtml(f.interlockExpectedValue)}" placeholder="e.g. true, 1, IDLE" />
              </div>
            </div>
          </div>

          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <strong style="font-size:11.5px;text-transform:uppercase;letter-spacing:0.04em;color:var(--text-secondary);">Parameters &amp; Writable PLC Tags (${f.parameters.length})</strong>
            <button type="button" class="btn sm primary" data-p4r-action="tpl-add-param">+ Add Parameter Row</button>
          </div>

          <div class="table-wrap" style="border:1px solid var(--border-subtle);border-radius:var(--radius-xs);">
            <table class="p4r-param-table">
              <thead>
                <tr>
                  <th style="width:115px;">Key *</th>
                  <th style="width:130px;">Label *</th>
                  <th style="min-width:170px;">Writable Tag *</th>
                  <th style="width:92px;">Type</th>
                  <th style="width:65px;">Unit</th>
                  <th style="width:74px;">Min</th>
                  <th style="width:74px;">Max</th>
                  <th style="width:66px;">Tol</th>
                  <th style="width:86px;">Default *</th>
                  <th style="width:42px;"></th>
                </tr>
              </thead>
              <tbody>
                ${f.parameters.map((row, idx) => {
                  const tagOpts = [
                    `<option value="">— Select tag —</option>`,
                    ...writableTags.map((t) => `<option value="${escHtml(t.tag)}"${t.tag === row.tagName ? ' selected' : ''}>${escHtml(t.tag)}${t.unit ? ` [${escHtml(t.unit)}]` : ''}</option>`),
                    ...(row.tagName && !writableTags.some((t) => t.tag === row.tagName)
                      ? [`<option value="${escHtml(row.tagName)}" selected>${escHtml(row.tagName)} (unavailable)</option>`]
                      : []),
                  ].join('');
                  const typeOpts = PARAM_DATA_TYPES.map((dt) => (
                    `<option value="${escHtml(dt)}"${dt === row.dataType ? ' selected' : ''}>${escHtml(dt)}</option>`
                  )).join('');
                  const isNumeric = row.dataType === 'number' || row.dataType === 'integer';
                  return `
                    <tr>
                      <td><input type="text" class="input num" maxlength="64" data-p4r-tparam-idx="${idx}" data-p4r-tparam-key="paramKey" value="${escHtml(row.paramKey)}" placeholder="temp_sp" /></td>
                      <td><input type="text" class="input" maxlength="120" data-p4r-tparam-idx="${idx}" data-p4r-tparam-key="label" value="${escHtml(row.label)}" placeholder="Temperature SP" /></td>
                      <td><select class="tb-select" data-p4r-tparam-idx="${idx}" data-p4r-tparam-key="tagName">${tagOpts}</select></td>
                      <td><select class="tb-select" data-p4r-tparam-idx="${idx}" data-p4r-tparam-key="dataType">${typeOpts}</select></td>
                      <td><input type="text" class="input" maxlength="32" data-p4r-tparam-idx="${idx}" data-p4r-tparam-key="unit" value="${escHtml(row.unit)}" placeholder="°C" /></td>
                      <td><input type="number" step="any" class="input num" data-p4r-tparam-idx="${idx}" data-p4r-tparam-key="minValue" value="${escHtml(row.minValue)}" ${!isNumeric ? 'disabled' : ''} /></td>
                      <td><input type="number" step="any" class="input num" data-p4r-tparam-idx="${idx}" data-p4r-tparam-key="maxValue" value="${escHtml(row.maxValue)}" ${!isNumeric ? 'disabled' : ''} /></td>
                      <td><input type="number" step="any" min="0" class="input num" data-p4r-tparam-idx="${idx}" data-p4r-tparam-key="tolerance" value="${escHtml(row.tolerance)}" ${!isNumeric ? 'disabled' : ''} /></td>
                      <td>
                        ${row.dataType === 'boolean'
                          ? `<select class="tb-select" data-p4r-tparam-idx="${idx}" data-p4r-tparam-key="defaultValue">
                              <option value="true"${String(row.defaultValue) === 'true' ? ' selected' : ''}>true</option>
                              <option value="false"${String(row.defaultValue) !== 'true' ? ' selected' : ''}>false</option>
                            </select>`
                          : `<input type="${isNumeric ? 'number' : 'text'}" step="${row.dataType === 'integer' ? '1' : 'any'}" class="input num" data-p4r-tparam-idx="${idx}" data-p4r-tparam-key="defaultValue" value="${escHtml(row.defaultValue)}" />`}
                      </td>
                      <td style="text-align:center;">
                        <button type="button" class="btn sm crit" data-p4r-action="tpl-remove-param" data-p4r-idx="${idx}" ${f.parameters.length <= 1 ? 'disabled' : ''} title="Remove parameter">✕</button>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        </div>
        <div class="p4r-modal-foot">
          <span class="p4r-muted">Each writable PLC tag can be mapped once per template.</span>
          <div class="p4r-actions">
            <button type="button" class="btn" data-p4r-action="close-modal" ${session.busy ? 'disabled' : ''}>Cancel</button>
            <button type="button" class="btn primary" data-p4r-action="save-template" ${session.busy ? 'disabled' : ''}>
              ${session.busy ? 'Saving…' : (m.mode === 'edit' ? 'Save Template' : 'Create Template')}
            </button>
          </div>
        </div>
      `;
    } else if (m.type === 'inspect-execution') {
      wide = true;
      const ex = m.execution;
      const steps = Array.isArray(ex?.steps) ? ex.steps : [];
      contentHtml = `
        <div class="pane-head" style="background:var(--bg-rail);">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="pane-title" style="color:var(--text-primary);">Execution Step Verification Details</span>
            ${ex ? `<span class="chip ${statusChipClass(ex.status)}">${escHtml(ex.status)}</span>` : ''}
            ${ex ? `<span class="chip ${statusChipClass(ex.direction)}">${escHtml(ex.direction)}</span>` : ''}
          </div>
          <button type="button" class="icon-btn" data-p4r-action="close-modal" aria-label="Close">✕</button>
        </div>
        <div class="p4r-modal-body">
          ${errBanner}
          ${m.loading ? `<div class="p4-live-empty">Loading execution steps…</div>` : (ex ? `
            <div class="p4r-form-grid-3">
              <div class="kv-table" style="margin:0;">
                <div class="kv-item"><span class="k">Template</span><span class="v"><strong>${escHtml(ex.templateName)}</strong></span></div>
                <div class="kv-item"><span class="k">Recipe</span><span class="v"><strong>${escHtml(ex.recipeName)}</strong> v${escHtml(ex.recipeVersion)}</span></div>
              </div>
              <div class="kv-table" style="margin:0;">
                <div class="kv-item"><span class="k">Batch Code</span><span class="v num">${escHtml(ex.batchCode || '—')}</span></div>
                <div class="kv-item"><span class="k">Actor / Role</span><span class="v">${escHtml(ex.actor)} (${escHtml(ex.role || '—')})</span></div>
              </div>
              <div class="kv-table" style="margin:0;">
                <div class="kv-item"><span class="k">Started</span><span class="v num">${escHtml(fmtTs(ex.startedAt))}</span></div>
                <div class="kv-item"><span class="k">Verified / Duration</span><span class="v num">${escHtml(ex.verifiedSteps)} / ${escHtml(ex.totalSteps)} · ${escHtml(ex.durationMs)} ms</span></div>
              </div>
            </div>
            ${ex.blockedReason ? `
              <div class="p4r-err-banner"><span><strong>Blocked Reason:</strong> ${escHtml(ex.blockedReason)}</span></div>
            ` : ''}
            <div class="table-wrap" style="border:1px solid var(--border-subtle);border-radius:var(--radius-xs);">
              <table class="data-table compact p4r-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Parameter</th>
                    <th>PLC Tag</th>
                    <th class="num-col">Target</th>
                    <th class="num-col">Previous Live</th>
                    <th class="num-col">Written</th>
                    <th class="num-col">Readback</th>
                    <th class="num-col">Tol</th>
                    <th>Status</th>
                    <th>Error</th>
                  </tr>
                </thead>
                <tbody>
                  ${steps.length === 0
                    ? `<tr><td colspan="10" style="text-align:center;color:var(--text-muted);padding:14px;">No step records stored.</td></tr>`
                    : steps.map((s) => `
                        <tr>
                          <td class="num">${escHtml((s.stepOrder ?? 0) + 1)}</td>
                          <td class="num"><strong>${escHtml(s.paramKey)}</strong></td>
                          <td><code>${escHtml(s.tagName)}</code></td>
                          <td class="num-col num">${escHtml(fmtVal(s.targetValue))}</td>
                          <td class="num-col num">${escHtml(fmtVal(s.previousValue))}</td>
                          <td class="num-col num">${escHtml(fmtVal(s.writtenValue))}</td>
                          <td class="num-col num">${escHtml(fmtVal(s.readbackValue))}</td>
                          <td class="num-col num">${escHtml(s.tolerance ?? 0)}</td>
                          <td><span class="chip ${statusChipClass(s.status)}">${escHtml(s.status)}</span></td>
                          <td style="font-size:10.5px;color:var(--alarm-crit);">${escHtml(s.errorMessage || '—')}</td>
                        </tr>
                      `).join('')}
                </tbody>
              </table>
            </div>
          ` : '')}
        </div>
        <div class="p4r-modal-foot">
          <span class="p4r-muted num">Execution ID: ${escHtml(ex?.id || '—')}</span>
          <button type="button" class="btn" data-p4r-action="close-modal">Close</button>
        </div>
      `;
    } else if (m.type === 'confirm-action') {
      contentHtml = `
        <div class="pane-head" style="background:var(--bg-rail);">
          <span class="pane-title" style="color:var(--text-primary);">${escHtml(m.title)}</span>
          <button type="button" class="icon-btn" data-p4r-action="close-modal" aria-label="Close">✕</button>
        </div>
        <div class="p4r-modal-body">
          ${errBanner}
          <div style="font-size:12px;color:var(--text-primary);line-height:1.45;">${escHtml(m.message)}</div>
        </div>
        <div class="p4r-modal-foot">
          <span></span>
          <div class="p4r-actions">
            <button type="button" class="btn" data-p4r-action="close-modal" ${session.busy ? 'disabled' : ''}>Cancel</button>
            <button type="button" class="btn ${escHtml(m.confirmClass || 'primary')}" data-p4r-action="execute-confirm" ${session.busy ? 'disabled' : ''}>
              ${session.busy ? 'Working…' : escHtml(m.confirmLabel || 'Confirm')}
            </button>
          </div>
        </div>
      `;
    }

    modalHostEl.innerHTML = `
      <div class="p4r-scrim" role="dialog" aria-modal="true" data-p4r-scrim="1">
        <div class="p4r-modal${wide ? ' wide' : ''}">
          ${contentHtml}
        </div>
      </div>
    `;
  }

  // ==================== DATA LOADERS ====================

  async function loadPreview({ silent = false } = {}) {
    if (session.disposed) return;
    if (!session.selectedRecipeId) {
      if (session.previewAbortController) {
        try {
          session.previewAbortController.abort();
        } catch {
          // ignore abort errors
        }
        session.previewAbortController = null;
      }
      session.previewSeq += 1;
      session.previewInFlight = false;
      session.previewLoading = false;
      session.preview = null;
      session.previewError = '';
      if (!silent) updateConsoleLiveSections();
      return;
    }
    if (silent && session.previewInFlight) return;
    if (!silent && session.previewAbortController) {
      try {
        session.previewAbortController.abort();
      } catch {
        // ignore abort errors
      }
      session.previewAbortController = null;
    }
    const controller = new AbortController();
    session.previewAbortController = controller;
    const seq = ++session.previewSeq;
    const targetId = session.selectedRecipeId;
    session.previewInFlight = true;
    if (!silent) {
      session.previewLoading = true;
      session.previewError = '';
    }
    try {
      const data = await fetchRecipePreview({
        projectId: session.projectId,
        id: targetId,
        auth: session.auth,
        signal: controller.signal,
      });
      if (session.disposed || seq !== session.previewSeq || session.selectedRecipeId !== targetId) return;
      session.preview = data;
      session.previewError = '';
      if (session.summary) {
        session.summary.criticalAlarmCount = data?.criticalAlarmCount ?? null;
        session.summary.alarmCheck = data?.alarmCheck || null;
        renderHeaderMeta();
      }
    } catch (err) {
      if (session.disposed || seq !== session.previewSeq || isAbortError(err)) return;
      session.preview = null;
      session.previewError = err?.message || 'Live preview unavailable.';
    } finally {
      if (seq === session.previewSeq) {
        if (session.previewAbortController === controller) {
          session.previewAbortController = null;
        }
        session.previewInFlight = false;
        if (!session.disposed) {
          session.previewLoading = false;
          updateConsoleLiveSections();
        }
      }
    }
  }

  async function loadExecutions() {
    if (session.disposed) return;
    const seq = ++session.execReqSeq;
    session.execLoading = true;
    if (session.activeTab === 'executions') updateExecutionsTableSlot();
    try {
      const data = await fetchExecutions({
        projectId: session.projectId,
        templateId: session.execFilterTemplateId,
        status: session.execFilterStatus,
        direction: session.execFilterDirection,
        page: session.execPage,
        limit: session.execLimit,
        auth: session.auth,
        signal: session.abortController.signal,
      });
      if (session.disposed || seq !== session.execReqSeq) return;
      session.execData = {
        items: Array.isArray(data.items) ? data.items : [],
        total: Number(data.total || 0),
        page: Number(data.page || session.execPage),
        limit: Number(data.limit || session.execLimit),
      };
    } catch (err) {
      if (session.disposed || seq !== session.execReqSeq || isAbortError(err)) return;
      setError(err.message || 'Failed to load execution history.');
    } finally {
      if (seq === session.execReqSeq && !session.disposed) {
        session.execLoading = false;
        if (session.activeTab === 'executions') updateExecutionsTableSlot();
      }
    }
  }

  async function refreshAll({ preserveTab = true, silent = false } = {}) {
    if (session.disposed) return;
    const signal = session.abortController.signal;
    try {
      const [sumRes, tagsRes, tplRes, recRes] = await Promise.all([
        fetchRecipeSummary({ projectId: session.projectId, auth: session.auth, signal }),
        fetchRecipeTags({ projectId: session.projectId, auth: session.auth, signal }),
        fetchTemplates({ projectId: session.projectId, auth: session.auth, signal }),
        fetchRecipes({ projectId: session.projectId, auth: session.auth, signal }),
      ]);
      if (session.disposed) return;
      session.summary = sumRes;
      session.tagsCtx = {
        writableTags: Array.isArray(tagsRes.writableTags) ? tagsRes.writableTags : [],
        allTags: Array.isArray(tagsRes.allTags) ? tagsRes.allTags : [],
        connectedDevices: Array.isArray(tagsRes.connectedDevices) ? tagsRes.connectedDevices : [],
        entitlementsEnforced: Boolean(tagsRes.entitlementsEnforced),
      };
      session.templates = Array.isArray(tplRes.templates) ? tplRes.templates : [];
      session.recipes = Array.isArray(recRes.recipes) ? recRes.recipes : [];
      session.loadingInitial = false;
      ensureConsoleSelection();
      if (preserveTab) renderActiveTab();

      if (session.activeTab === 'console' && session.selectedRecipeId) {
        await loadPreview({ silent });
      } else if (session.activeTab === 'executions') {
        await loadExecutions();
      }
    } catch (err) {
      if (session.disposed || isAbortError(err)) return;
      session.loadingInitial = false;
      if (!silent) setError(err.message || 'Failed to load Recipes module data.');
      renderActiveTab();
    }
  }

  // ==================== MODAL OPENERS & MUTATIONS ====================

  function createBlankParamRow() {
    const firstTag = (session.tagsCtx.writableTags || [])[0] || null;
    if (!firstTag) {
      return { paramKey: '', label: '', tagName: '', dataType: 'number', unit: '', minValue: '', maxValue: '', tolerance: '0', defaultValue: '0' };
    }
    const dt = inferDataTypeFromTag(firstTag.dataType);
    return {
      paramKey: '',
      label: '',
      tagName: '',
      dataType: dt,
      unit: '',
      minValue: '',
      maxValue: '',
      tolerance: '0',
      defaultValue: dt === 'boolean' ? 'false' : '0',
    };
  }

  function openTemplateEditor(tpl = null) {
    if (tpl) {
      openModal({
        type: 'edit-template',
        mode: 'edit',
        templateId: tpl.id,
        error: '',
        form: {
          name: tpl.name || '',
          equipmentArea: tpl.equipmentArea || '',
          description: tpl.description || '',
          blockOnCriticalAlarms: tpl.blockOnCriticalAlarms !== false,
          requireApproved: tpl.requireApproved !== false,
          stopOnError: tpl.stopOnError !== false,
          verifyReadback: tpl.verifyReadback !== false,
          interlockTag: tpl.interlockTag || '',
          interlockOperator: tpl.interlockOperator || '==',
          interlockExpectedValue: tpl.interlockExpectedValue !== null && tpl.interlockExpectedValue !== undefined
            ? String(tpl.interlockExpectedValue)
            : '',
          parameters: (tpl.parameters || []).map((p) => ({
            paramKey: p.paramKey || '',
            label: p.label || '',
            tagName: p.tagName || '',
            dataType: p.dataType || 'number',
            unit: p.unit || '',
            minValue: p.minValue !== null && p.minValue !== undefined ? String(p.minValue) : '',
            maxValue: p.maxValue !== null && p.maxValue !== undefined ? String(p.maxValue) : '',
            tolerance: p.tolerance !== null && p.tolerance !== undefined ? String(p.tolerance) : '0',
            defaultValue: p.defaultValue !== null && p.defaultValue !== undefined ? String(p.defaultValue) : '',
          })),
        },
      });
    } else {
      openModal({
        type: 'edit-template',
        mode: 'create',
        error: '',
        form: {
          name: '',
          equipmentArea: '',
          description: '',
          blockOnCriticalAlarms: true,
          requireApproved: true,
          stopOnError: true,
          verifyReadback: true,
          interlockTag: '',
          interlockOperator: '==',
          interlockExpectedValue: '',
          parameters: [createBlankParamRow()],
        },
      });
    }
  }

  function buildDefaultRecipeValuesMap(template) {
    const out = {};
    for (const p of (template?.parameters || [])) {
      out[p.paramKey] = p.defaultValue;
    }
    return out;
  }

  function openRecipeEditor({ recipe = null, templateId = '' } = {}) {
    if (recipe) {
      const tpl = getTemplateById(recipe.templateId);
      const valByKey = new Map();
      const valByTag = new Map();
      for (const v of (recipe.values || [])) {
        if (v && v.paramKey) valByKey.set(v.paramKey, v.value);
        if (v && v.tagName) valByTag.set(v.tagName, v.value);
      }
      const values = {};
      for (const p of (tpl?.parameters || [])) {
        values[p.paramKey] = valByKey.get(p.paramKey) ?? valByTag.get(p.tagName) ?? p.defaultValue;
      }
      openModal({
        type: 'edit-recipe',
        mode: 'edit',
        recipeId: recipe.id,
        templateId: recipe.templateId,
        error: '',
        form: {
          name: recipe.name || '',
          code: recipe.code || '',
          description: recipe.description || '',
          notes: recipe.notes || '',
          values,
        },
      });
    } else {
      const tid = templateId || session.recFilterTemplateId || session.selectedTemplateId || session.templates[0]?.id || '';
      const tpl = getTemplateById(tid);
      openModal({
        type: 'edit-recipe',
        mode: 'create',
        templateId: tid,
        error: '',
        form: {
          name: '',
          code: '',
          description: '',
          notes: '',
          values: buildDefaultRecipeValuesMap(tpl),
        },
      });
    }
  }

  async function saveTemplateFromModal() {
    const m = session.modal;
    if (!m || m.type !== 'edit-template' || session.busy) return;
    const f = m.form;

    const payload = {
      name: String(f.name || '').trim(),
      equipmentArea: String(f.equipmentArea || '').trim(),
      description: String(f.description || '').trim(),
      blockOnCriticalAlarms: Boolean(f.blockOnCriticalAlarms),
      requireApproved: Boolean(f.requireApproved),
      stopOnError: Boolean(f.stopOnError),
      verifyReadback: Boolean(f.verifyReadback),
      interlockTag: String(f.interlockTag || '').trim(),
      interlockOperator: f.interlockTag ? String(f.interlockOperator || '==') : null,
      interlockExpectedValue: f.interlockTag ? String(f.interlockExpectedValue ?? '').trim() : null,
      parameters: (f.parameters || []).map((row, idx) => ({
        paramKey: String(row.paramKey || '').trim(),
        label: String(row.label || '').trim(),
        tagName: String(row.tagName || '').trim(),
        dataType: String(row.dataType || 'number'),
        unit: String(row.unit || '').trim(),
        minValue: row.minValue === '' || row.minValue === null || row.minValue === undefined ? null : row.minValue,
        maxValue: row.maxValue === '' || row.maxValue === null || row.maxValue === undefined ? null : row.maxValue,
        tolerance: row.tolerance === '' || row.tolerance === null || row.tolerance === undefined ? 0 : row.tolerance,
        defaultValue: row.dataType === 'boolean'
          ? (String(row.defaultValue).toLowerCase() === 'true')
          : row.defaultValue,
        sortOrder: idx,
      })),
    };

    session.busy = true;
    m.error = '';
    renderModal();
    try {
      const res = m.mode === 'edit'
        ? await updateTemplate({ projectId: session.projectId, id: m.templateId, payload, auth: session.auth, signal: session.abortController.signal })
        : await createTemplate({ projectId: session.projectId, payload, auth: session.auth, signal: session.abortController.signal });
      if (session.disposed) return;
      session.selectedTemplateId = res.template?.id || session.selectedTemplateId;
      closeModal();
      session.busy = false;
      setNotice(`${m.mode === 'edit' ? 'Updated' : 'Created'} recipe template "${res.template?.name || payload.name}".`);
      toast(`Template "${res.template?.name || payload.name}" saved.`);
      await refreshAll();
    } catch (err) {
      if (session.disposed || isAbortError(err)) return;
      m.error = err.message || 'Failed to save template.';
      renderModal();
    } finally {
      session.busy = false;
      if (!session.disposed && session.modal) renderModal();
    }
  }

  async function saveRecipeFromModal() {
    const m = session.modal;
    if (!m || m.type !== 'edit-recipe' || session.busy) return;
    const f = m.form;
    const tpl = getTemplateById(m.templateId);
    const valuesArr = (tpl?.parameters || []).map((p) => {
      const raw = Object.prototype.hasOwnProperty.call(f.values, p.paramKey)
        ? f.values[p.paramKey]
        : p.defaultValue;
      return {
        paramKey: p.paramKey,
        tagName: p.tagName,
        value: p.dataType === 'boolean'
          ? (raw === true || String(raw).toLowerCase() === 'true' || String(raw) === '1')
          : raw,
      };
    });

    const payload = {
      templateId: m.templateId,
      name: String(f.name || '').trim(),
      code: String(f.code || '').trim(),
      description: String(f.description || '').trim(),
      notes: String(f.notes || '').trim(),
      values: valuesArr,
    };

    session.busy = true;
    m.error = '';
    renderModal();
    try {
      const res = m.mode === 'edit'
        ? await updateRecipe({ projectId: session.projectId, id: m.recipeId, payload, auth: session.auth, signal: session.abortController.signal })
        : await createRecipe({ projectId: session.projectId, payload, auth: session.auth, signal: session.abortController.signal });
      if (session.disposed) return;
      if (res.recipe?.id) {
        session.selectedTemplateId = res.recipe.templateId;
        session.selectedRecipeId = res.recipe.id;
      }
      closeModal();
      session.busy = false;
      setNotice(`${m.mode === 'edit' ? 'Updated' : 'Created'} DRAFT recipe "${res.recipe?.name || payload.name}" v${res.recipe?.version ?? 1}.`);
      toast(`Recipe "${res.recipe?.name || payload.name}" saved.`);
      await refreshAll();
    } catch (err) {
      if (session.disposed || isAbortError(err)) return;
      m.error = err.message || 'Failed to save recipe.';
      renderModal();
    } finally {
      session.busy = false;
      if (!session.disposed && session.modal) renderModal();
    }
  }

  async function executeDownloadFromModal() {
    const m = session.modal;
    if (!m || m.type !== 'confirm-download' || session.busy) return;
    session.busy = true;
    m.error = '';
    renderModal();
    try {
      const res = await downloadRecipeToPlc({
        projectId: session.projectId,
        id: m.recipe.id,
        payload: { batchCode: String(m.batchCode || '').trim() },
        auth: session.auth,
        signal: session.abortController.signal,
      });
      if (session.disposed) return;
      session.lastExecutionResult = {
        execution: res.execution,
        activeUpdated: Boolean(res.activeUpdated),
        blocked: false,
        message: res.activeUpdated
          ? 'All setpoint writes succeeded and readback verification passed. Active PLC recipe updated.'
          : 'Download completed with verification or write issues. Inspect individual step results below.',
      };
      closeModal();
      session.busy = false;
      toast(`Recipe download ${res.execution?.status || 'completed'}.`);
      await refreshAll();
    } catch (err) {
      if (session.disposed || isAbortError(err)) return;
      const structuredBlockers = Array.isArray(err?.data?.blockers) ? err.data.blockers : [];
      if (err?.data?.execution || structuredBlockers.length > 0) {
        session.lastExecutionResult = {
          execution: err.data.execution || null,
          blockers: structuredBlockers,
          activeUpdated: false,
          blocked: true,
          message: err.message || 'Recipe download was blocked by safety interlocks.',
        };
        closeModal();
        session.busy = false;
        setError(err.message || 'Recipe download blocked.');
        updateConsoleLiveSections();
        await refreshAll({ silent: true });
      } else {
        m.error = err.message || 'PLC download failed.';
        renderModal();
      }
    } finally {
      session.busy = false;
      if (!session.disposed && session.modal) renderModal();
    }
  }

  async function executeUploadFromModal() {
    const m = session.modal;
    if (!m || m.type !== 'upload-plc' || session.busy) return;
    const f = m.form;
    session.busy = true;
    m.error = '';
    renderModal();
    try {
      const res = await uploadTemplateFromPlc({
        projectId: session.projectId,
        id: m.template.id,
        payload: {
          name: String(f.name || '').trim(),
          code: String(f.code || '').trim(),
          batchCode: String(f.batchCode || '').trim(),
          notes: String(f.notes || '').trim(),
        },
        auth: session.auth,
        signal: session.abortController.signal,
      });
      if (session.disposed) return;
      if (res.recipe?.id) {
        session.selectedTemplateId = res.recipe.templateId;
        session.selectedRecipeId = res.recipe.id;
      }
      session.lastExecutionResult = res.execution
        ? {
            execution: res.execution,
            activeUpdated: false,
            blocked: false,
            message: `Uploaded live PLC values into new DRAFT recipe "${res.recipe?.name || ''}" v${res.recipe?.version ?? 1}.`,
          }
        : null;
      closeModal();
      session.busy = false;
      setNotice(`Uploaded PLC setpoints into new DRAFT recipe "${res.recipe?.name || ''}" v${res.recipe?.version ?? 1}.`);
      toast(`Uploaded PLC recipe "${res.recipe?.name || ''}".`);
      await refreshAll();
    } catch (err) {
      if (session.disposed || isAbortError(err)) return;
      m.error = err.message || 'Failed to upload setpoints from PLC.';
      renderModal();
    } finally {
      session.busy = false;
      if (!session.disposed && session.modal) renderModal();
    }
  }

  async function executeCloneFromModal() {
    const m = session.modal;
    if (!m || m.type !== 'clone-recipe' || session.busy) return;
    const f = m.form;
    session.busy = true;
    m.error = '';
    renderModal();
    try {
      const res = await cloneRecipe({
        projectId: session.projectId,
        id: m.sourceRecipe.id,
        payload: {
          name: String(f.name || '').trim(),
          code: String(f.code || '').trim(),
          notes: String(f.notes || '').trim(),
        },
        auth: session.auth,
        signal: session.abortController.signal,
      });
      if (session.disposed) return;
      closeModal();
      session.busy = false;
      setNotice(`Cloned recipe into new DRAFT "${res.recipe?.name || ''}" v${res.recipe?.version ?? ''}.`);
      toast(`Cloned "${res.recipe?.name || ''}" v${res.recipe?.version ?? ''}.`);
      await refreshAll();
    } catch (err) {
      if (session.disposed || isAbortError(err)) return;
      m.error = err.message || 'Failed to clone recipe.';
      renderModal();
    } finally {
      session.busy = false;
      if (!session.disposed && session.modal) renderModal();
    }
  }

  async function executeImportFromModal() {
    const m = session.modal;
    if (!m || m.type !== 'import-recipe' || session.busy) return;
    let parsed;
    try {
      parsed = JSON.parse(String(m.form.rawJson || '').trim());
    } catch {
      m.error = 'Invalid JSON syntax. Please provide a valid exported recipe JSON object.';
      renderModal();
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      m.error = 'Imported JSON must be a plain object.';
      renderModal();
      return;
    }
    const sourceProjectId = parsed.projectId;
    delete parsed.projectId;
    if (m.form.fallbackTemplateId) {
      parsed.templateId = m.form.fallbackTemplateId;
      delete parsed.templateName;
      parsed.overrideTemplate = true;
    } else if (
      parsed.templateId
      && (
        (sourceProjectId && sourceProjectId !== session.projectId)
        || !session.templates.some((t) => t.id === parsed.templateId)
      )
      && parsed.templateName
    ) {
      delete parsed.templateId;
    }

    session.busy = true;
    m.error = '';
    renderModal();
    try {
      const res = await importRecipeJson({
        projectId: session.projectId,
        payload: parsed,
        auth: session.auth,
        signal: session.abortController.signal,
      });
      if (session.disposed) return;
      closeModal();
      session.busy = false;
      setNotice(`Imported DRAFT recipe "${res.recipe?.name || ''}" v${res.recipe?.version ?? 1}.`);
      toast(`Imported recipe "${res.recipe?.name || ''}".`);
      await refreshAll();
    } catch (err) {
      if (session.disposed || isAbortError(err)) return;
      m.error = err.message || 'Failed to import recipe JSON.';
      renderModal();
    } finally {
      session.busy = false;
      if (!session.disposed && session.modal) renderModal();
    }
  }

  async function executeConfirmModalAction() {
    const m = session.modal;
    if (!m || m.type !== 'confirm-action' || session.busy) return;
    session.busy = true;
    m.error = '';
    renderModal();
    const signal = session.abortController.signal;
    try {
      if (m.action === 'approve-recipe') {
        const res = await approveRecipe({ projectId: session.projectId, id: m.targetId, payload: {}, auth: session.auth, signal });
        if (session.disposed) return;
        closeModal();
        session.busy = false;
        setNotice(`Approved recipe "${res.recipe?.name || ''}" v${res.recipe?.version ?? ''}.`);
        toast('Recipe approved.');
      } else if (m.action === 'archive-recipe') {
        const res = await archiveRecipe({ projectId: session.projectId, id: m.targetId, payload: {}, auth: session.auth, signal });
        if (session.disposed) return;
        closeModal();
        session.busy = false;
        setNotice(`Archived recipe "${res.recipe?.name || ''}" v${res.recipe?.version ?? ''}.`);
        toast('Recipe archived.');
      } else if (m.action === 'delete-recipe') {
        await deleteRecipe({ projectId: session.projectId, id: m.targetId, auth: session.auth, signal });
        if (session.disposed) return;
        if (session.selectedRecipeId === m.targetId) session.selectedRecipeId = '';
        closeModal();
        session.busy = false;
        setNotice('Recipe deleted.');
        toast('Recipe deleted.');
      } else if (m.action === 'delete-template') {
        await deleteTemplate({ projectId: session.projectId, id: m.targetId, auth: session.auth, signal });
        if (session.disposed) return;
        if (session.selectedTemplateId === m.targetId) {
          session.selectedTemplateId = '';
          session.selectedRecipeId = '';
        }
        closeModal();
        session.busy = false;
        setNotice('Recipe template deleted.');
        toast('Template deleted.');
      }
      if (!session.disposed) await refreshAll();
    } catch (err) {
      if (session.disposed || isAbortError(err)) return;
      m.error = err.message || 'Action failed.';
      renderModal();
    } finally {
      session.busy = false;
      if (!session.disposed && session.modal) renderModal();
    }
  }

  async function exportRecipeJsonAction(recipeId) {
    try {
      const exported = await exportRecipeJson({
        projectId: session.projectId,
        id: recipeId,
        auth: session.auth,
        signal: session.abortController.signal,
      });
      if (session.disposed) return;
      const slug = slugifyKey(exported?.recipe?.name || 'recipe');
      const ver = exported?.recipe?.version ?? 1;
      const blob = new Blob([JSON.stringify(exported, null, 2)], { type: 'application/json;charset=utf-8' });
      triggerBlobDownload(blob, `${slug}-v${ver}.json`, ownerDoc);
      toast(`Exported "${exported?.recipe?.name || 'recipe'}" JSON.`);
    } catch (err) {
      if (!session.disposed && !isAbortError(err)) setError(err.message || 'Failed to export recipe JSON.');
    }
  }

  async function inspectExecutionAction(executionId) {
    const seq = ++session.modalSeq;
    openModal({
      type: 'inspect-execution',
      executionId,
      modalSeq: seq,
      execution: null,
      loading: true,
      error: '',
    });
    try {
      const res = await fetchExecutionDetail({
        projectId: session.projectId,
        id: executionId,
        auth: session.auth,
        signal: session.abortController.signal,
      });
      if (
        session.disposed
        || session.modal?.type !== 'inspect-execution'
        || session.modal.executionId !== executionId
        || session.modal.modalSeq !== seq
      ) return;
      session.modal.execution = res.execution;
      session.modal.loading = false;
      renderModal();
    } catch (err) {
      if (
        session.disposed
        || isAbortError(err)
        || session.modal?.type !== 'inspect-execution'
        || session.modal.executionId !== executionId
        || session.modal.modalSeq !== seq
      ) return;
      session.modal.loading = false;
      session.modal.error = err.message || 'Failed to load execution steps.';
      renderModal();
    }
  }

  function exportExecutionsAction(format) {
    const url = buildExecutionsExportUrl({
      projectId: session.projectId,
      format,
      templateId: session.execFilterTemplateId,
      status: session.execFilterStatus,
      direction: session.execFilterDirection,
    });
    triggerUrlDownload(url);
    toast(format === 'html' ? 'Opened HTML batch audit report.' : 'Downloading recipe executions CSV.');
  }

  // ==================== DELEGATED EVENT LISTENERS ====================

  pane.addEventListener('click', (e) => {
    const target = e.target;
    if (!target || !(target instanceof Element)) return;

    if (target.hasAttribute('data-p4r-scrim')) {
      if (!session.busy) closeModal();
      return;
    }

    const tabBtn = target.closest('[data-p4r-tab], [data-p4r-tab-jump]');
    if (tabBtn) {
      const nextTab = tabBtn.getAttribute('data-p4r-tab') || tabBtn.getAttribute('data-p4r-tab-jump');
      if (nextTab && nextTab !== session.activeTab) {
        session.activeTab = nextTab;
        renderActiveTab();
        if (nextTab === 'console' && session.selectedRecipeId) {
          void loadPreview({ silent: false });
        } else if (nextTab === 'executions') {
          void loadExecutions();
        }
      }
      return;
    }

    const actBtn = target.closest('[data-p4r-action]');
    if (!actBtn || actBtn.hasAttribute('disabled')) return;
    const action = actBtn.getAttribute('data-p4r-action');
    const id = actBtn.getAttribute('data-p4r-id') || '';

    switch (action) {
      case 'refresh':
        void refreshAll();
        break;
      case 'open-comm':
        openCommAndTags(ctx, session.projectId);
        break;
      case 'clear-feedback':
        session.error = '';
        session.notice = '';
        renderFeedback();
        break;
      case 'dismiss-exec-banner':
        session.lastExecutionResult = null;
        updateConsoleLiveSections();
        break;
      case 'refresh-preview':
        void loadPreview({ silent: false });
        break;
      case 'close-modal':
        if (!session.busy) closeModal();
        break;
      case 'open-download-modal': {
        if (!canOperate) return;
        const recipe = getRecipeById(session.selectedRecipeId);
        const template = getTemplateById(session.selectedTemplateId);
        if (!recipe || !template) return;
        openModal({
          type: 'confirm-download',
          recipe,
          template,
          batchCode: session.batchCode,
          preview: session.preview?.recipe?.id === recipe.id ? session.preview : null,
          error: '',
        });
        break;
      }
      case 'execute-download':
        if (!canOperate) return;
        void executeDownloadFromModal();
        break;
      case 'open-upload-modal': {
        if (!canOperate) return;
        const template = getTemplateById(session.selectedTemplateId);
        if (!template) return;
        openModal({
          type: 'upload-plc',
          template,
          form: { name: '', code: '', batchCode: session.batchCode || '', notes: '' },
          error: '',
        });
        break;
      }
      case 'execute-upload':
        if (!canOperate) return;
        void executeUploadFromModal();
        break;
      case 'new-template':
        if (!canEngineer) return;
        openTemplateEditor(null);
        break;
      case 'edit-template': {
        if (!canEngineer) return;
        const tpl = getTemplateById(id);
        if (tpl) openTemplateEditor(tpl);
        break;
      }
      case 'delete-template': {
        if (!canEngineer) return;
        const tpl = getTemplateById(id);
        if (!tpl) return;
        openModal({
          type: 'confirm-action',
          title: 'Delete Recipe Template',
          message: `Delete template "${tpl.name}" and all ${tpl.recipeCount ?? 0} associated recipe(s)? Execution history records will remain preserved for audit.`,
          confirmLabel: 'Delete Template',
          confirmClass: 'crit',
          action: 'delete-template',
          targetId: tpl.id,
          error: '',
        });
        break;
      }
      case 'console-template': {
        session.selectedTemplateId = id;
        session.selectedRecipeId = '';
        session.activeTab = 'console';
        ensureConsoleSelection();
        renderActiveTab();
        void loadPreview({ silent: false });
        break;
      }
      case 'tpl-add-param': {
        if (!canEngineer) return;
        if (session.modal?.type === 'edit-template') {
          session.modal.form.parameters.push(createBlankParamRow());
          renderModal();
        }
        break;
      }
      case 'tpl-remove-param': {
        if (!canEngineer) return;
        const idx = Number(actBtn.getAttribute('data-p4r-idx'));
        if (
          session.modal?.type === 'edit-template'
          && session.modal.form.parameters.length > 1
          && Number.isInteger(idx)
          && idx >= 0
          && idx < session.modal.form.parameters.length
        ) {
          session.modal.form.parameters.splice(idx, 1);
          renderModal();
        }
        break;
      }
      case 'save-template':
        if (!canEngineer) return;
        void saveTemplateFromModal();
        break;
      case 'new-recipe': {
        if (!canEngineer) return;
        const tid = actBtn.getAttribute('data-p4r-tpl-id') || '';
        openRecipeEditor({ templateId: tid });
        break;
      }
      case 'edit-recipe': {
        if (!canEngineer) return;
        const r = getRecipeById(id);
        if (r) openRecipeEditor({ recipe: r });
        break;
      }
      case 'fill-recipe-defaults': {
        if (!canEngineer) return;
        if (session.modal?.type === 'edit-recipe') {
          const tpl = getTemplateById(session.modal.templateId);
          session.modal.form.values = buildDefaultRecipeValuesMap(tpl);
          renderModal();
        }
        break;
      }
      case 'save-recipe':
        if (!canEngineer) return;
        void saveRecipeFromModal();
        break;
      case 'clone-recipe': {
        if (!canEngineer) return;
        const r = getRecipeById(id);
        if (!r) return;
        openModal({
          type: 'clone-recipe',
          sourceRecipe: r,
          form: { name: r.name, code: r.code || '', notes: r.notes || '' },
          error: '',
        });
        break;
      }
      case 'execute-clone':
        if (!canEngineer) return;
        void executeCloneFromModal();
        break;
      case 'approve-recipe': {
        if (!canEngineer) return;
        const r = getRecipeById(id);
        if (!r) return;
        openModal({
          type: 'confirm-action',
          title: 'Approve Recipe Version',
          message: `Approve "${r.name}" v${r.version}? Once approved, this recipe version becomes immutable in-place and eligible for production PLC downloads.`,
          confirmLabel: 'Approve Recipe',
          confirmClass: 'ok',
          action: 'approve-recipe',
          targetId: r.id,
          error: '',
        });
        break;
      }
      case 'archive-recipe': {
        if (!canEngineer) return;
        const r = getRecipeById(id);
        if (!r) return;
        openModal({
          type: 'confirm-action',
          title: 'Archive Recipe Version',
          message: `Archive "${r.name}" v${r.version}? Archived recipes cannot be downloaded to PLC or edited in-place (you may still clone them).`,
          confirmLabel: 'Archive Recipe',
          confirmClass: 'warn',
          action: 'archive-recipe',
          targetId: r.id,
          error: '',
        });
        break;
      }
      case 'delete-recipe': {
        if (!canEngineer) return;
        const r = getRecipeById(id);
        if (!r) return;
        openModal({
          type: 'confirm-action',
          title: 'Delete Recipe Version',
          message: `Permanently delete recipe "${r.name}" v${r.version} (${r.status})?`,
          confirmLabel: 'Delete Recipe',
          confirmClass: 'crit',
          action: 'delete-recipe',
          targetId: r.id,
          error: '',
        });
        break;
      }
      case 'execute-confirm':
        if (!canEngineer) return;
        void executeConfirmModalAction();
        break;
      case 'export-recipe':
        if (id) void exportRecipeJsonAction(id);
        break;
      case 'import-recipe':
        if (!canEngineer) return;
        openModal({
          type: 'import-recipe',
          form: { rawJson: '', fallbackTemplateId: '' },
          error: '',
        });
        break;
      case 'execute-import':
        if (!canEngineer) return;
        void executeImportFromModal();
        break;
      case 'open-in-console': {
        const r = getRecipeById(id);
        if (!r) return;
        session.selectedTemplateId = r.templateId;
        session.selectedRecipeId = r.id;
        session.activeTab = 'console';
        renderActiveTab();
        void loadPreview({ silent: false });
        break;
      }
      case 'inspect-execution':
        if (id) void inspectExecutionAction(id);
        break;
      case 'export-exec-csv':
        exportExecutionsAction('csv');
        break;
      case 'export-exec-html':
        exportExecutionsAction('html');
        break;
      case 'exec-prev':
        if (!session.execLoading && session.execPage > 1) {
          session.execPage -= 1;
          void loadExecutions();
        }
        break;
      case 'exec-next': {
        const totalRecords = Number(session.execData?.total || 0);
        const totalPages = Math.max(1, Math.ceil(totalRecords / Math.max(1, session.execLimit)));
        if (!session.execLoading && session.execPage < totalPages) {
          session.execPage += 1;
          void loadExecutions();
        }
        break;
      }
      default:
        break;
    }
  }, { signal: session.abortController.signal });

  pane.addEventListener('change', (e) => {
    const el = e.target;
    if (!el || !(el instanceof Element)) return;

    if (el.hasAttribute('data-p4r-console-template')) {
      session.selectedTemplateId = el.value;
      session.selectedRecipeId = '';
      session.preview = null;
      session.lastExecutionResult = null;
      ensureConsoleSelection();
      renderConsoleTab();
      void loadPreview({ silent: false });
      return;
    }
    if (el.hasAttribute('data-p4r-console-recipe')) {
      session.selectedRecipeId = el.value;
      session.preview = null;
      session.lastExecutionResult = null;
      renderConsoleTab();
      void loadPreview({ silent: false });
      return;
    }

    const filterKey = el.getAttribute('data-p4r-filter');
    if (filterKey) {
      if (filterKey === 'rec-template') {
        session.recFilterTemplateId = el.value;
        updateRecipesTableSlot();
      } else if (filterKey === 'rec-status') {
        session.recFilterStatus = el.value;
        updateRecipesTableSlot();
      } else if (filterKey === 'exec-template') {
        session.execFilterTemplateId = el.value;
        session.execPage = 1;
        void loadExecutions();
      } else if (filterKey === 'exec-status') {
        session.execFilterStatus = el.value;
        session.execPage = 1;
        void loadExecutions();
      } else if (filterKey === 'exec-direction') {
        session.execFilterDirection = el.value;
        session.execPage = 1;
        void loadExecutions();
      }
      return;
    }

    if (!session.modal) return;

    if (el.hasAttribute('data-p4r-import-file') && session.modal.type === 'import-recipe') {
      const file = el.files?.[0];
      if (!file) return;
      if (file.size > 524_288) {
        session.modal.error = 'File exceeds maximum 512 KiB import limit.';
        renderModal();
        return;
      }
      file.text().then((txt) => {
        if (session.disposed || session.modal?.type !== 'import-recipe') return;
        session.modal.form.rawJson = txt;
        session.modal.error = '';
        renderModal();
      }).catch(() => {
        if (session.modal?.type === 'import-recipe') {
          session.modal.error = 'Failed to read selected JSON file.';
          renderModal();
        }
      });
      return;
    }

    if (el.hasAttribute('data-p4r-recipe-tpl') && session.modal.type === 'edit-recipe') {
      session.modal.templateId = el.value;
      const tpl = getTemplateById(el.value);
      session.modal.form.values = buildDefaultRecipeValuesMap(tpl);
      renderModal();
      return;
    }

    if (el.hasAttribute('data-p4r-mcheck') && session.modal.form) {
      const key = el.getAttribute('data-p4r-mcheck');
      session.modal.form[key] = Boolean(el.checked);
      return;
    }

    if (el.hasAttribute('data-p4r-mfield') && session.modal.form) {
      const key = el.getAttribute('data-p4r-mfield');
      session.modal.form[key] = el.value;
      return;
    }

    if (el.hasAttribute('data-p4r-pval') && session.modal.type === 'edit-recipe') {
      const pKey = el.getAttribute('data-p4r-pval');
      session.modal.form.values[pKey] = el.value;
      return;
    }

    if (el.hasAttribute('data-p4r-tparam-idx') && session.modal.type === 'edit-template') {
      const idx = Number(el.getAttribute('data-p4r-tparam-idx'));
      const key = el.getAttribute('data-p4r-tparam-key');
      const row = session.modal.form.parameters[idx];
      if (!row || !key) return;
      row[key] = el.value;

      if (key === 'tagName') {
        const meta = (session.tagsCtx.writableTags || []).find((t) => t.tag === el.value);
        if (meta) {
          const inferred = inferDataTypeFromTag(meta.dataType);
          row.dataType = inferred;
          if (!row.paramKey) row.paramKey = slugifyKey(meta.tag);
          if (!row.label) row.label = meta.tag;
          if (!row.unit && meta.unit) row.unit = meta.unit;
          if (row.minValue === '' && meta.writeMin !== null && meta.writeMin !== undefined) row.minValue = String(meta.writeMin);
          if (row.maxValue === '' && meta.writeMax !== null && meta.writeMax !== undefined) row.maxValue = String(meta.writeMax);
          if (inferred === 'boolean') row.defaultValue = 'false';
          else if (row.defaultValue === '' || row.defaultValue === 'false' || row.defaultValue === 'true') {
            row.defaultValue = meta.writeMin !== null && meta.writeMin !== undefined ? String(meta.writeMin) : '0';
          }
          renderModal();
        }
      } else if (key === 'dataType') {
        if (el.value === 'boolean') {
          row.defaultValue = 'false';
          row.minValue = '';
          row.maxValue = '';
          row.tolerance = '0';
        } else if (el.value === 'string') {
          row.minValue = '';
          row.maxValue = '';
          row.tolerance = '0';
        } else if (el.value === 'number' || el.value === 'integer') {
          const trimmed = String(row.defaultValue ?? '').trim();
          const numVal = Number(trimmed);
          if (trimmed === '' || !Number.isFinite(numVal)) {
            row.defaultValue = '0';
          } else if (el.value === 'integer' && !Number.isInteger(numVal)) {
            row.defaultValue = String(Math.trunc(numVal));
          }
        }
        renderModal();
      }
    }
  }, { signal: session.abortController.signal });

  pane.addEventListener('input', (e) => {
    const el = e.target;
    if (!el || !(el instanceof Element)) return;

    if (el.hasAttribute('data-p4r-console-batch')) {
      session.batchCode = el.value;
      return;
    }

    if (el.getAttribute('data-p4r-filter') === 'rec-search') {
      session.recFilterSearch = el.value;
      if (session.searchTimer) clearTimeout(session.searchTimer);
      session.searchTimer = setTimeout(() => {
        session.searchTimer = null;
        if (!session.disposed && session.activeTab === 'recipes') {
          updateRecipesTableSlot();
        }
      }, 120);
      return;
    }

    if (!session.modal) return;

    if (el.hasAttribute('data-p4r-mfield') && session.modal.form) {
      const key = el.getAttribute('data-p4r-mfield');
      session.modal.form[key] = el.value;
      return;
    }

    if (el.hasAttribute('data-p4r-pval') && session.modal.type === 'edit-recipe') {
      const pKey = el.getAttribute('data-p4r-pval');
      session.modal.form.values[pKey] = el.value;
      return;
    }

    if (el.hasAttribute('data-p4r-tparam-idx') && session.modal.type === 'edit-template') {
      const idx = Number(el.getAttribute('data-p4r-tparam-idx'));
      const key = el.getAttribute('data-p4r-tparam-key');
      const row = session.modal.form.parameters[idx];
      if (row && key) row[key] = el.value;
    }
  }, { signal: session.abortController.signal });

  if (ownerDoc) {
    ownerDoc.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && session.modalOpen && !session.busy) {
        e.stopPropagation();
        closeModal();
      }
    }, { signal: session.abortController.signal });
  }

  // Silent 4s live preview polling on Operator Console when no modal is open and not busy
  session.pollTimer = setInterval(() => {
    if (
      session.disposed ||
      session.busy ||
      session.modalOpen ||
      session.previewInFlight ||
      session.activeTab !== 'console' ||
      !session.selectedRecipeId
    ) {
      return;
    }
    void loadPreview({ silent: true });
  }, LIVE_POLL_MS);

  await refreshAll();
}
