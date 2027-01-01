// Industrial SCADA Recipes Workbench UI (ISA-88 inspired setpoint management).
// Pure native ES module: zero frameworks, zero external deps, zero host-store imports.
// Works identically in Builder and Standalone Runtime ZIP.
// Strictly uses CSS variables from /css/tokens.css & classes from /css/workstation.css.
// Zero business logic: all validation, interlocks, RBAC, and PLC writes happen on the backend API.

const mountedInstances = new WeakMap();

const INTERLOCK_OPERATORS = ['==', '!=', '<', '<=', '>', '>='];
const PARAM_DATA_TYPES = ['number', 'integer', 'boolean', 'string'];
const LIVE_POLL_MS = 4000;
const VALID_ROLES = new Set(['viewer', 'operator', 'engineer', 'publisher', 'admin']);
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

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtVal(value) {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '—';
  const s = String(value);
  return s === '' ? '""' : s;
}

function fmtTs(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  try {
    return d.toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  } catch {
    return d.toISOString();
  }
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

function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function openCommAndTags(ctx) {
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
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('ngx:open-comm-setup', { detail: { projectId: ctx?.projectId || '' } }));
    const commNav = document.querySelector('[data-view="comm"], [data-view="merge-comm"], #navComm');
    if (commNav && typeof commNav.click === 'function') commNav.click();
  }
}

function buildScopedStyleTag() {
  return `<style data-rec-style="1">
    .mod-rec-root { display: flex; flex-direction: column; gap: 10px; min-width: 0; padding-bottom: 14px; }
    .mod-rec-kpi-strip { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
    @media (max-width: 960px) { .mod-rec-kpi-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    @media (max-width: 560px) { .mod-rec-kpi-strip { grid-template-columns: minmax(0, 1fr); } }
    .mod-rec-toolbar {
      display: flex; flex-wrap: wrap; align-items: flex-end; gap: 8px;
      padding: 9px 10px; background: var(--bg-panel);
      border: 1px solid var(--border-subtle); border-radius: var(--radius-xs);
    }
    .mod-rec-field { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
    .mod-rec-field label {
      font-size: 10px; font-weight: 700; text-transform: uppercase;
      letter-spacing: 0.05em; color: var(--text-muted);
    }
    .mod-rec-field .tb-select { width: 100%; max-width: 100%; height: 29px; line-height: 27px; }
    .mod-rec-field .input { height: 29px; }
    .mod-rec-console-bar {
      display: grid; grid-template-columns: minmax(180px, 1.1fr) minmax(220px, 1.4fr) minmax(140px, 0.9fr) auto;
      gap: 8px; align-items: end;
    }
    @media (max-width: 1040px) { .mod-rec-console-bar { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    @media (max-width: 600px) { .mod-rec-console-bar { grid-template-columns: minmax(0, 1fr); } }
    .mod-rec-actions { display: inline-flex; align-items: center; gap: 5px; flex-wrap: wrap; }
    .mod-rec-notice {
      padding: 8px 10px; border-radius: var(--radius-xs); font-size: 11.5px;
      border: 1px solid var(--status-ok-border); background: var(--status-ok-bg); color: var(--status-ok);
      display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
    }
    .mod-rec-warn-banner {
      padding: 8px 10px; border-radius: var(--radius-xs); font-size: 11.5px;
      border: 1px solid var(--status-warn-border); background: var(--status-warn-bg); color: var(--status-warn);
      display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
    }
    .mod-rec-err-banner {
      padding: 8px 10px; border-radius: var(--radius-xs); font-size: 11.5px;
      border: 1px solid var(--alarm-crit-border); background: var(--alarm-crit-bg); color: var(--alarm-crit);
      display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
    }
    .mod-rec-interlock-panel {
      display: flex; flex-direction: column; gap: 6px; padding: 9px 10px;
      border-radius: var(--radius-xs); border: 1px solid var(--border-subtle); background: var(--bg-panel);
    }
    .mod-rec-interlock-panel.ready { border-color: var(--status-ok-border); background: var(--status-ok-bg); }
    .mod-rec-interlock-panel.blocked { border-color: var(--alarm-crit-border); background: var(--alarm-crit-bg); }
    .mod-rec-interlock-head {
      display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
    }
    .mod-rec-interlock-title {
      font-size: 12px; font-weight: 700; display: inline-flex; align-items: center; gap: 6px;
    }
    .mod-rec-interlock-panel.ready .mod-rec-interlock-title { color: var(--status-ok); }
    .mod-rec-interlock-panel.blocked .mod-rec-interlock-title { color: var(--alarm-crit); }
    .mod-rec-blocker-list { display: flex; flex-direction: column; gap: 5px; }
    .mod-rec-blocker-item {
      display: flex; align-items: flex-start; gap: 7px; flex-wrap: wrap;
      padding: 6px 8px; border-radius: var(--radius-xs);
      border: 1px solid var(--alarm-crit-border); background: var(--bg-panel);
      font-size: 11.5px; color: var(--text-primary);
    }
    .mod-rec-blocker-item.warn { border-color: var(--status-warn-border); }
    .mod-rec-exec-banner {
      padding: 9px 11px; border-radius: var(--radius-xs); border: 1px solid var(--border-subtle);
      background: var(--bg-elevated); display: flex; flex-direction: column; gap: 7px;
    }
    .mod-rec-exec-banner.ok { border-color: var(--status-ok-border); }
    .mod-rec-exec-banner.warn { border-color: var(--status-warn-border); }
    .mod-rec-exec-banner.crit { border-color: var(--alarm-crit-border); }
    .mod-rec-step-pills { display: flex; flex-wrap: wrap; gap: 5px; }
    .mod-rec-step-pill {
      display: inline-flex; align-items: center; gap: 5px; padding: 3px 7px;
      border-radius: var(--radius-xs); border: 1px solid var(--border-subtle);
      background: var(--bg-input); font-size: 10.5px; font-family: var(--font-mono); color: var(--text-primary);
    }
    .mod-rec-step-pill.ok { border-color: var(--status-ok-border); }
    .mod-rec-step-pill.crit { border-color: var(--alarm-crit-border); }
    .mod-rec-table tbody tr { cursor: default; }
    .mod-rec-diff-row { background: var(--status-warn-bg); }
    .mod-rec-bad-row { background: var(--alarm-crit-bg); }
    .mod-rec-tpl-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
    @media (max-width: 980px) { .mod-rec-tpl-grid { grid-template-columns: minmax(0, 1fr); } }
    .mod-rec-tpl-card {
      background: var(--bg-panel); border: 1px solid var(--border-subtle); border-radius: var(--radius-xs);
      display: flex; flex-direction: column; justify-content: space-between; min-width: 0;
    }
    .mod-rec-tpl-body { padding: 9px 10px; display: flex; flex-direction: column; gap: 7px; }
    .mod-rec-tpl-meta { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; }
    .mod-rec-tpl-foot {
      padding: 7px 10px; border-top: 1px solid var(--border-hairline); background: var(--bg-elevated);
      display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
    }
    .mod-rec-pager {
      display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px;
      padding: 7px 10px; background: var(--bg-elevated); border-top: 1px solid var(--border-hairline);
      font-size: 11px; color: var(--text-secondary);
    }
    .mod-rec-empty {
      padding: 24px 14px; text-align: center; color: var(--text-muted); font-size: 12px;
      display: flex; flex-direction: column; align-items: center; gap: 8px;
    }
    .mod-rec-scrim {
      position: fixed; inset: 0; z-index: 88; background: var(--bg-scrim);
      display: flex; align-items: flex-start; justify-content: center;
      padding: 4.5vh 12px 24px; overflow-y: auto;
    }
    .mod-rec-modal {
      width: min(620px, 95vw); background: var(--bg-panel);
      border: 1px solid var(--border-strong); border-radius: var(--radius-xs);
      box-shadow: 0 18px 48px rgba(0, 0, 0, 0.55); display: flex; flex-direction: column;
      max-height: 88vh; overflow: hidden;
    }
    .mod-rec-modal.wide { width: min(980px, 96vw); }
    .mod-rec-modal-body {
      padding: 12px; overflow-y: auto; display: flex; flex-direction: column; gap: 10px;
      background: var(--bg-panel);
    }
    .mod-rec-modal-foot {
      padding: 9px 12px; border-top: 1px solid var(--border-hairline); background: var(--bg-elevated);
      display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
    }
    .mod-rec-form-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
    .mod-rec-form-grid-3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
    @media (max-width: 720px) {
      .mod-rec-form-grid-2, .mod-rec-form-grid-3 { grid-template-columns: minmax(0, 1fr); }
    }
    .mod-rec-check-grid { display: flex; flex-wrap: wrap; gap: 10px 16px; }
    .mod-rec-check {
      display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; font-weight: 600;
      color: var(--text-primary); cursor: pointer; user-select: none;
    }
    .mod-rec-check input { accent-color: var(--flow-cyan); cursor: pointer; }
    .mod-rec-param-table { width: 100%; border-collapse: collapse; font-size: 11px; }
    .mod-rec-param-table th {
      text-align: left; font-size: 9.5px; font-weight: 700; text-transform: uppercase;
      letter-spacing: 0.04em; color: var(--text-muted); padding: 5px 4px;
      border-bottom: 1px solid var(--border-subtle); background: var(--bg-elevated); white-space: nowrap;
    }
    .mod-rec-param-table td { padding: 4px; border-bottom: 1px solid var(--border-hairline); vertical-align: middle; }
    .mod-rec-param-table .input, .mod-rec-param-table .tb-select { height: 26px; font-size: 11px; padding: 2px 6px; max-width: 100%; }
    .mod-rec-param-table .tb-select { padding-right: 20px; line-height: 24px; }
    .mod-rec-muted { color: var(--text-muted); font-size: 11px; }
  </style>`;
}

export function unmountModule(pane) {
  if (!pane) return;
  const inst = mountedInstances.get(pane);
  if (!inst) return;
  inst.destroyed = true;
  if (inst.pollTimer) {
    clearInterval(inst.pollTimer);
    inst.pollTimer = null;
  }
  if (inst.searchTimer) {
    clearTimeout(inst.searchTimer);
    inst.searchTimer = null;
  }
  if (inst.abortController) {
    try {
      inst.abortController.abort();
    } catch {
      // Ignore abort errors
    }
    inst.abortController = null;
  }
  mountedInstances.delete(pane);
  pane.innerHTML = '';
}

export async function renderModule(pane, ctx = {}) {
  if (!pane) return;
  unmountModule(pane);

  const apiBase = String(ctx?.apiBase || '/api/modules/recipes').replace(/\/+$/, '');
  const projectId = String(ctx?.projectId || '').trim();
  const actor = String(ctx?.actor || '').trim();
  const rawRole = String(ctx?.role || '').trim();
  const role = normalizeRole(rawRole);
  const canOperate = ['operator', 'engineer', 'publisher', 'admin'].includes(role);
  const canEngineer = ['engineer', 'publisher', 'admin'].includes(role);
  const roleChipClass = canEngineer ? 'ok' : (canOperate ? 'cyan' : '');
  const roleLabel = formatRoleLabel(role);

  const state = {
    destroyed: false,
    abortController: new AbortController(),
    pollTimer: null,
    searchTimer: null,
    projectId,
    apiBase,
    actor,
    role,
    canOperate,
    canEngineer,
    activeTab: 'console', // 'console' | 'recipes' | 'templates' | 'executions'
    busy: false,
    loadingInitial: true,
    error: '',
    notice: '',
    // Loaded backend state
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
    lastExecutionResult: null, // { execution, blockers, activeUpdated, blocked, message }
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
    // modal shapes:
    //   { type: 'confirm-download', recipe, template, batchCode, preview, error }
    //   { type: 'upload-plc', template, form: { name, code, batchCode, notes }, error }
    //   { type: 'edit-recipe', mode: 'create'|'edit', recipeId?, templateId, form: { name, code, description, notes, values: {} }, error }
    //   { type: 'clone-recipe', sourceRecipe, form: { name, code, notes }, error }
    //   { type: 'import-recipe', form: { rawJson, fallbackTemplateId }, error }
    //   { type: 'edit-template', mode: 'create'|'edit', templateId?, form: { ... }, error }
    //   { type: 'inspect-execution', execution, loading, error }
    //   { type: 'confirm-action', title, message, confirmLabel, confirmClass, action, targetId, error }
  };

  mountedInstances.set(pane, state);

  function guardAttr(allowed, extraDisabled = false, roleTitle = '', extraTitle = '') {
    if (!allowed) return `disabled title="${esc(roleTitle)}"`;
    if (extraDisabled) return extraTitle ? `disabled title="${esc(extraTitle)}"` : 'disabled';
    return '';
  }

  function buildHeaders(extra = {}) {
    const headers = { ...extra };
    if (state.actor) headers['x-user-actor'] = state.actor;
    if (rawRole) headers['x-user-role'] = state.role;
    return headers;
  }

  function buildUrl(subPath, params = {}) {
    const qs = new URLSearchParams();
    if (state.projectId) qs.set('projectId', state.projectId);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && String(v) !== '') {
        qs.set(k, String(v));
      }
    }
    const qStr = qs.toString();
    return `${state.apiBase}${subPath}${qStr ? `?${qStr}` : ''}`;
  }

  async function apiJson(subPath, { method = 'GET', params = {}, body = undefined } = {}) {
    const opts = {
      method,
      credentials: 'same-origin',
      signal: state.abortController.signal,
      headers: buildHeaders(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    };
    if (body !== undefined) {
      opts.body = JSON.stringify(state.projectId ? { ...body, projectId: state.projectId } : body);
    }
    const res = await fetch(buildUrl(subPath, params), opts);
    let data = {};
    try {
      data = await res.json();
    } catch {
      data = {};
    }
    if (!res.ok || data.ok === false) {
      const err = new Error(data.error || `Request failed (HTTP ${res.status})`);
      err.status = res.status;
      err.code = data.code || '';
      err.data = data;
      throw err;
    }
    return data;
  }

  function toast(msg) {
    if (typeof ctx?.showToast === 'function') {
      ctx.showToast(msg);
    }
  }

  function setNotice(msg) {
    state.notice = msg || '';
    state.error = '';
    renderFeedback();
  }

  function setError(msg) {
    state.error = msg || '';
    renderFeedback();
  }

  function openModal(modalObj) {
    state.modal = modalObj;
    state.modalOpen = Boolean(modalObj);
    renderModal();
  }

  function closeModal() {
    state.modal = null;
    state.modalOpen = false;
    renderModal();
  }

  // Empty projectId guard
  if (!projectId) {
    pane.innerHTML = `
      ${buildScopedStyleTag()}
      <div class="mod-rec-root">
        <div class="view-header">
          <div>
            <div class="view-title">
              <span>Recipes</span>
              <span class="chip cyan">ISA-88 SETPOINTS</span>
              <span class="chip ${roleChipClass}" data-rec-role-chip>Role: ${esc(roleLabel)}</span>
            </div>
            <div class="view-sub">Select or open an active SCADA project first to manage recipe templates, setpoints, and PLC batch downloads.</div>
          </div>
        </div>
        <div class="panel">
          <div class="panel-body mod-rec-empty">
            <div style="font-size:13px;font-weight:700;color:var(--text-primary);">No Active Project Selected</div>
            <div>Open a saved project or configure Communication &amp; Tags before launching Recipes.</div>
            <div class="mod-rec-actions">
              <button type="button" class="btn primary" data-rec-action="open-projects">Open Existing Projects</button>
              <button type="button" class="btn" data-rec-action="open-comm">Open Comm &amp; Tags</button>
            </div>
          </div>
        </div>
      </div>
    `;
    pane.addEventListener('click', (e) => {
      const btn = e.target?.closest?.('[data-rec-action]');
      if (!btn) return;
      const act = btn.getAttribute('data-rec-action');
      if (act === 'open-projects') ctx?.setView?.('existing-projects');
      if (act === 'open-comm') openCommAndTags(ctx);
    }, { signal: state.abortController.signal });
    return;
  }

  // Render static workbench shell
  pane.innerHTML = `
    ${buildScopedStyleTag()}
    <div class="mod-rec-root">
      <div class="view-header">
        <div>
          <div class="view-title">
            <span>Recipes</span>
            <span class="chip cyan">ISA-88 SETPOINTS</span>
            <span class="chip" data-rec-mode-chip style="display:none;"></span>
            <span class="chip ${roleChipClass}" data-rec-role-chip title="Active RBAC Role">Role: ${esc(roleLabel)}</span>
          </div>
          <div class="view-sub" data-rec-subtitle>Loading recipe workbench…</div>
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <div class="seg-group" role="tablist" aria-label="Recipes Sections">
            <button type="button" class="seg-btn active" data-rec-tab="console" role="tab">Operator Console</button>
            <button type="button" class="seg-btn" data-rec-tab="recipes" role="tab">Recipes &amp; Versions</button>
            <button type="button" class="seg-btn" data-rec-tab="templates" role="tab">Templates &amp; Tag Mapping</button>
            <button type="button" class="seg-btn" data-rec-tab="executions" role="tab">Execution History</button>
          </div>
          <button type="button" class="btn sm" data-rec-action="refresh">Refresh</button>
        </div>
      </div>

      <div data-rec-no-tags-banner></div>
      <div class="mod-rec-kpi-strip" data-rec-kpis></div>
      <div data-rec-feedback></div>
      <div data-rec-body><div class="ngx-loading-state">Loading Recipes module…</div></div>
      <div data-rec-modal-host></div>
    </div>
  `;

  const subtitleEl = pane.querySelector('[data-rec-subtitle]');
  const modeChipEl = pane.querySelector('[data-rec-mode-chip]');
  const noTagsBannerEl = pane.querySelector('[data-rec-no-tags-banner]');
  const kpisEl = pane.querySelector('[data-rec-kpis]');
  const feedbackEl = pane.querySelector('[data-rec-feedback]');
  const bodyEl = pane.querySelector('[data-rec-body]');
  const modalHostEl = pane.querySelector('[data-rec-modal-host]');

  function getTemplateById(id) {
    return state.templates.find((t) => t.id === id) || null;
  }

  function getRecipeById(id) {
    return state.recipes.find((r) => r.id === id) || null;
  }

  function getActiveRecipeInfoMap() {
    const map = new Map();
    const list = Array.isArray(state.summary?.activeRecipes) ? state.summary.activeRecipes : [];
    for (const item of list) {
      map.set(item.templateId, item);
    }
    return map;
  }

  function ensureConsoleSelection() {
    if (state.templates.length === 0) {
      state.selectedTemplateId = '';
      state.selectedRecipeId = '';
      state.preview = null;
      return;
    }
    if (!state.templates.some((t) => t.id === state.selectedTemplateId)) {
      state.selectedTemplateId = state.templates[0].id;
    }
    const tplRecipes = state.recipes.filter((r) => r.templateId === state.selectedTemplateId);
    if (tplRecipes.length === 0) {
      state.selectedRecipeId = '';
      state.preview = null;
      return;
    }
    if (!tplRecipes.some((r) => r.id === state.selectedRecipeId)) {
      const tpl = getTemplateById(state.selectedTemplateId);
      const preferred =
        (tpl?.activeRecipeId && tplRecipes.find((r) => r.id === tpl.activeRecipeId)) ||
        tplRecipes.find((r) => r.status === 'APPROVED') ||
        tplRecipes[0];
      state.selectedRecipeId = preferred?.id || '';
    }
  }

  function renderHeaderMeta() {
    const projName = state.summary?.projectName || ctx?.projectName || state.projectId;
    const modeLabel = String(state.summary?.mode || ctx?.mode || 'builder').toUpperCase();
    const connected = state.tagsCtx.connectedDevices || [];
    const writableCount = (state.tagsCtx.writableTags || []).length;
    const critCount = Number(state.summary?.criticalAlarmCount || 0);

    if (modeChipEl) {
      modeChipEl.style.display = 'inline-flex';
      modeChipEl.textContent = modeLabel;
    }
    if (subtitleEl) {
      const devSummary = connected.length > 0
        ? `${connected.length} connected PLC/device(s)`
        : '0 connected PLC/devices';
      const alarmTxt = critCount > 0 ? ` · ${critCount} CRITICAL ALARM(S)` : '';
      subtitleEl.textContent = `Project: ${projName} · Mode: ${modeLabel} · ${devSummary} · ${writableCount} writable setpoint tag(s)${alarmTxt}`;
    }

    if (noTagsBannerEl) {
      if (!state.loadingInitial && writableCount === 0) {
        noTagsBannerEl.innerHTML = `
          <div class="mod-rec-warn-banner">
            <span>No writable tags are currently available for Recipes. Configure at least one <strong>read-write</strong> or <strong>write</strong> tag in Communication Setup (and check Feature Tag Entitlements if enforced).</span>
            <button type="button" class="btn sm primary" data-rec-action="open-comm">Open Comm Setup</button>
          </div>
        `;
      } else {
        noTagsBannerEl.innerHTML = '';
      }
    }
  }

  function renderFeedback() {
    if (!feedbackEl) return;
    if (state.error) {
      feedbackEl.innerHTML = `
        <div class="mod-rec-err-banner" role="alert">
          <span>${esc(state.error)}</span>
          <button type="button" class="btn sm" data-rec-action="clear-feedback">Dismiss</button>
        </div>
      `;
    } else if (state.notice) {
      feedbackEl.innerHTML = `
        <div class="mod-rec-notice" role="status">
          <span>${esc(state.notice)}</span>
          <button type="button" class="btn sm" data-rec-action="clear-feedback">Dismiss</button>
        </div>
      `;
    } else {
      feedbackEl.innerHTML = '';
    }
  }

  function renderKpis() {
    if (!kpisEl) return;
    const s = state.summary;
    const tplCount = Number(s?.templateCount ?? state.templates.length);
    const rc = s?.recipeCounts || { total: state.recipes.length, draft: 0, approved: 0, archived: 0 };
    const ec = s?.executionCounts || { total: 0, verified: 0, partial: 0, failed: 0, blocked: 0 };
    const activeList = Array.isArray(s?.activeRecipes) ? s.activeRecipes : [];
    const inSyncCount = activeList.filter((a) => a.inSync).length;
    const driftCount = activeList.length - inSyncCount;
    const writableCount = (state.tagsCtx.writableTags || []).length;
    const connectedCount = (state.tagsCtx.connectedDevices || []).length;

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
    pane.querySelectorAll('[data-rec-tab]').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-rec-tab') === state.activeTab);
    });
  }

  // ==================== TAB 1: OPERATOR CONSOLE ====================

  function renderInterlockPanelHtml() {
    if (!state.selectedRecipeId) {
      return '';
    }
    if (state.previewError) {
      return `<div class="mod-rec-err-banner"><span>Preview error: ${esc(state.previewError)}</span></div>`;
    }
    if (!state.preview) {
      return `<div class="ngx-loading-state">Evaluating live PLC diff &amp; safety interlocks…</div>`;
    }

    const il = state.preview.interlocks || { allowed: false, blockers: [], warnings: [] };
    const blockers = Array.isArray(il.blockers) ? il.blockers : [];
    const warnings = Array.isArray(il.warnings) ? il.warnings : [];
    const critAlarms = Number(state.preview.criticalAlarmCount || 0);
    const tpl = state.preview.template || getTemplateById(state.selectedTemplateId);

    const policyChips = tpl ? `
      <div class="mod-rec-actions">
        ${tpl.requireApproved ? '<span class="chip">REQUIRE APPROVED</span>' : ''}
        ${tpl.blockOnCriticalAlarms ? `<span class="chip ${critAlarms > 0 ? 'crit' : ''}">CRIT ALARMS: ${critAlarms}</span>` : ''}
        ${tpl.verifyReadback ? '<span class="chip cyan">VERIFY READBACK</span>' : ''}
        ${tpl.interlockTag ? `<span class="chip">INTERLOCK: ${esc(tpl.interlockTag)} ${esc(tpl.interlockOperator || '==')} ${esc(fmtVal(tpl.interlockExpectedValue))}</span>` : ''}
      </div>
    ` : '';

    if (il.allowed) {
      return `
        <div class="mod-rec-interlock-panel ready">
          <div class="mod-rec-interlock-head">
            <div class="mod-rec-interlock-title">
              <span class="sdot ok"></span>
              <span>READY TO DOWNLOAD — All safety interlocks &amp; bounds passed</span>
            </div>
            ${policyChips}
          </div>
          ${warnings.length > 0 ? `
            <div class="mod-rec-blocker-list">
              ${warnings.map((w) => `
                <div class="mod-rec-blocker-item warn">
                  <span class="chip warn">${esc(w.code)}</span>
                  <span>${esc(w.message)}</span>
                </div>
              `).join('')}
            </div>
          ` : ''}
        </div>
      `;
    }

    return `
      <div class="mod-rec-interlock-panel blocked">
        <div class="mod-rec-interlock-head">
          <div class="mod-rec-interlock-title">
            <span class="sdot crit"></span>
            <span>DOWNLOAD BLOCKED — ${blockers.length} Safety / Interlock Blocker(s)</span>
          </div>
          ${policyChips}
        </div>
        <div class="mod-rec-blocker-list">
          ${blockers.map((b) => `
            <div class="mod-rec-blocker-item">
              <span class="chip crit">${esc(b.code)}</span>
              ${b.tagName ? `<code>${esc(b.tagName)}</code>` : ''}
              <span>${esc(b.message)}</span>
            </div>
          `).join('')}
          ${warnings.map((w) => `
            <div class="mod-rec-blocker-item warn">
              <span class="chip warn">${esc(w.code)}</span>
              ${w.tagName ? `<code>${esc(w.tagName)}</code>` : ''}
              <span>${esc(w.message)}</span>
            </div>
          `).join('')}
        </div>
      </div>
    `;
  }

  function renderLastExecutionBannerHtml() {
    const res = state.lastExecutionResult;
    if (!res) return '';
    const ex = res.execution;
    const status = String(ex?.status || (res.blocked ? 'BLOCKED' : 'FAILED')).toUpperCase();
    const cls = status === 'VERIFIED' ? 'ok' : (status === 'PARTIAL' ? 'warn' : 'crit');
    const steps = Array.isArray(ex?.steps) ? ex.steps : [];
    const blockers = Array.isArray(res.blockers) ? res.blockers : [];

    return `
      <div class="mod-rec-exec-banner ${cls}">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="chip ${statusChipClass(status)}">${esc(status)}</span>
            <strong style="font-size:12px;">
              ${esc(ex?.direction || 'DOWNLOAD')}${ex?.recipeName ? `: ${esc(ex.recipeName)}${ex.recipeVersion !== undefined && ex.recipeVersion !== null && ex.recipeVersion !== '' ? ` v${esc(ex.recipeVersion)}` : ''}` : ''}
            </strong>
            ${ex?.batchCode ? `<span class="chip cyan">BATCH: ${esc(ex.batchCode)}</span>` : ''}
            ${ex ? `
              <span class="mod-rec-muted num">
                ${esc(ex.verifiedSteps ?? 0)} / ${esc(ex.totalSteps ?? 0)} verified · ${esc(ex.durationMs ?? 0)} ms
              </span>
            ` : ''}
          </div>
          <div class="mod-rec-actions">
            ${ex?.id ? `<button type="button" class="btn sm" data-rec-action="inspect-execution" data-rec-id="${esc(ex.id)}">Inspect Steps</button>` : ''}
            <button type="button" class="btn sm" data-rec-action="dismiss-exec-banner">Dismiss</button>
          </div>
        </div>
        ${res.message ? `<div style="font-size:11.5px;color:var(--text-secondary);">${esc(res.message)}</div>` : ''}
        ${blockers.length > 0 ? `
          <div class="mod-rec-blocker-list">
            ${blockers.map((b) => `
              <div class="mod-rec-blocker-item">
                ${b.code ? `<span class="chip crit">${esc(b.code)}</span>` : ''}
                ${b.tagName ? `<code>${esc(b.tagName)}</code>` : ''}
                <span>${esc(b.message || b.reason || String(b))}</span>
              </div>
            `).join('')}
          </div>
        ` : ''}
        ${steps.length > 0 ? `
          <div class="mod-rec-step-pills">
            ${steps.map((st) => {
              const sSt = String(st.status || '').toUpperCase();
              const pCls = sSt === 'VERIFIED' ? 'ok' : 'crit';
              return `
                <span class="mod-rec-step-pill ${pCls}" title="${esc(st.errorMessage || `${st.tagName}: target=${fmtVal(st.targetValue)} readback=${fmtVal(st.readbackValue)}`)}">
                  <strong>${esc(st.paramKey)}</strong>
                  <span>${esc(fmtVal(st.targetValue))} → ${esc(fmtVal(st.readbackValue))}</span>
                  <span class="chip ${statusChipClass(sSt)}" style="min-height:16px;padding:0 4px;font-size:9px;">${esc(sSt)}</span>
                </span>
              `;
            }).join('')}
          </div>
        ` : ''}
      </div>
    `;
  }

  function renderDiffTableHtml() {
    if (!state.selectedRecipeId) {
      return `
        <div class="panel">
          <div class="panel-body mod-rec-empty">
            <div>Select a template and recipe above to inspect live PLC comparison and download setpoints.</div>
          </div>
        </div>
      `;
    }
    if (!state.preview) {
      return '';
    }
    const items = Array.isArray(state.preview.diff?.items) ? state.preview.diff.items : [];
    const dSum = state.preview.diff?.summary || { totalParams: 0, inSyncCount: 0, outOfSyncCount: 0, badQualityCount: 0 };
    const rec = state.preview.recipe;

    return `
      <div class="panel">
        <div class="panel-head">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="pane-title">Live PLC Comparison — ${esc(rec?.name || '')} v${esc(rec?.version ?? '')}</span>
            <span class="chip ${statusChipClass(rec?.status)}">${esc(rec?.status || '')}</span>
            ${rec?.code ? `<span class="chip">${esc(rec.code)}</span>` : ''}
          </div>
          <div class="mod-rec-actions">
            <span class="chip ok">IN SYNC: ${dSum.inSyncCount}</span>
            <span class="chip ${dSum.outOfSyncCount > 0 ? 'warn' : ''}">DIFF/OUT: ${dSum.outOfSyncCount}</span>
            ${dSum.badQualityCount > 0 ? `<span class="chip crit">BAD QUALITY: ${dSum.badQualityCount}</span>` : ''}
            <span class="mod-rec-muted" style="font-size:10px;">Live 4s poll</span>
          </div>
        </div>
        <div class="table-wrap">
          <table class="data-table compact mod-rec-table">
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
                    const rowCls = isBad ? 'mod-rec-bad-row' : (!item.inSync ? 'mod-rec-diff-row' : '');
                    const unitSuffix = item.unit ? ` ${item.unit}` : '';
                    const deltaStr = !isBad && !item.inSync && item.delta !== null && item.delta !== undefined
                      ? ` (Δ ${item.delta > 0 ? '+' : ''}${item.delta})`
                      : '';
                    return `
                      <tr class="${rowCls}">
                        <td>
                          <div style="font-weight:600;">${esc(item.label)}</div>
                          <div class="mod-rec-muted num" style="font-size:10px;">${esc(item.paramKey)} · ${esc(item.dataType)}</div>
                        </td>
                        <td><code>${esc(item.tagName)}</code></td>
                        <td class="num-col num" style="font-weight:700;">${esc(fmtVal(item.targetValue))}${esc(unitSuffix)}</td>
                        <td class="num-col num">
                          ${esc(fmtVal(item.liveValue))}${item.liveValue !== null && item.liveValue !== undefined ? esc(unitSuffix) : ''}
                          ${deltaStr ? `<span class="mod-rec-muted">${esc(deltaStr)}</span>` : ''}
                        </td>
                        <td><span class="chip ${statusChipClass(item.liveQuality)}">${esc(item.liveQuality)}</span></td>
                        <td class="num" style="font-size:10.5px;color:var(--text-secondary);">${esc(fmtLimits(item.minValue, item.maxValue, item.tolerance))}</td>
                        <td style="text-align:right;"><span class="chip ${statusChipClass(syncLabel)}">${esc(syncLabel)}</span></td>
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

    if (state.templates.length === 0) {
      bodyEl.innerHTML = `
        <div class="panel">
          <div class="panel-body mod-rec-empty">
            <div style="font-size:13px;font-weight:700;color:var(--text-primary);">No Recipe Templates Configured</div>
            <div>Create your first Recipe Template to map writable PLC setpoint tags, safety bounds, and interlock conditions.</div>
            <div class="mod-rec-actions">
              <button type="button" class="btn primary" data-rec-action="new-template" ${guardAttr(canEngineer, false, ENGINEER_ROLE_TITLE)}>+ New Recipe Template</button>
              <button type="button" class="btn" data-rec-tab-jump="templates">Open Templates Tab</button>
            </div>
          </div>
        </div>
      `;
      return;
    }

    const tplRecipes = state.recipes.filter((r) => r.templateId === state.selectedTemplateId);
    const selectedTpl = getTemplateById(state.selectedTemplateId);
    const activeInfo = getActiveRecipeInfoMap().get(state.selectedTemplateId) || null;
    const isAllowed = state.preview?.interlocks?.allowed === true;

    const tplOpts = state.templates.map((t) => {
      const area = t.equipmentArea ? ` · ${t.equipmentArea}` : '';
      return `<option value="${esc(t.id)}"${t.id === state.selectedTemplateId ? ' selected' : ''}>${esc(t.name)}${esc(area)} (${t.parameters.length} params)</option>`;
    }).join('');

    const recOpts = tplRecipes.length === 0
      ? `<option value="">— No recipes for this template —</option>`
      : tplRecipes.map((r) => {
          const codeStr = r.code ? ` [${r.code}]` : '';
          return `<option value="${esc(r.id)}"${r.id === state.selectedRecipeId ? ' selected' : ''}>[${esc(r.status)}] ${esc(r.name)} v${r.version}${esc(codeStr)}</option>`;
        }).join('');

    bodyEl.innerHTML = `
      <div class="mod-rec-toolbar">
        <div class="mod-rec-console-bar" style="width:100%;">
          <div class="mod-rec-field">
            <label>Recipe Template</label>
            <select class="tb-select" data-rec-console-template>${tplOpts}</select>
          </div>
          <div class="mod-rec-field">
            <label>Recipe &amp; Version</label>
            <select class="tb-select" data-rec-console-recipe ${tplRecipes.length === 0 ? 'disabled' : ''}>${recOpts}</select>
          </div>
          <div class="mod-rec-field">
            <label>Batch Code (Optional)</label>
            <input type="text" class="input" maxlength="64" placeholder="e.g. BATCH-2026-041" data-rec-console-batch value="${esc(state.batchCode)}" />
          </div>
          <div class="mod-rec-actions">
            <button type="button" class="btn ${isAllowed ? 'primary' : 'warn'}" data-rec-action="open-download-modal" ${guardAttr(canOperate, !state.selectedRecipeId || state.busy, OPERATOR_ROLE_TITLE)}>
              Download to PLC
            </button>
            <button type="button" class="btn" data-rec-action="open-upload-modal" ${guardAttr(canOperate, !selectedTpl || state.busy, OPERATOR_ROLE_TITLE)}>
              Upload from PLC
            </button>
            <button type="button" class="btn sm" data-rec-action="refresh-preview" ${!state.selectedRecipeId ? 'disabled' : ''}>
              Preview Diff
            </button>
          </div>
        </div>
        ${activeInfo ? `
          <div style="width:100%;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding-top:6px;border-top:1px solid var(--border-hairline);font-size:11px;">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <span class="mod-rec-muted">Active PLC Recipe on ${esc(selectedTpl?.name || '')}:</span>
              <strong>${esc(activeInfo.recipeName)} v${esc(activeInfo.recipeVersion)}</strong>
              <span class="chip ${activeInfo.inSync ? 'ok' : 'warn'}">${activeInfo.inSync ? 'IN SYNC' : `DRIFT (${activeInfo.syncSummary?.outOfSyncCount || 0})`}</span>
            </div>
            <span class="mod-rec-muted">Loaded ${esc(fmtTs(activeInfo.loadedAt))} by ${esc(activeInfo.loadedBy || '—')}</span>
          </div>
        ` : ''}
      </div>

      ${tplRecipes.length === 0 ? `
        <div class="panel">
          <div class="panel-body mod-rec-empty">
            <div>No recipes exist yet for template <strong>${esc(selectedTpl?.name || '')}</strong>.</div>
            <div class="mod-rec-actions">
              <button type="button" class="btn primary" data-rec-action="new-recipe" data-rec-tpl-id="${esc(state.selectedTemplateId)}" ${guardAttr(canEngineer, false, ENGINEER_ROLE_TITLE)}>+ New Recipe</button>
              <button type="button" class="btn" data-rec-action="open-upload-modal" ${guardAttr(canOperate, !selectedTpl || state.busy, OPERATOR_ROLE_TITLE)}>Upload Current PLC Values as Draft</button>
            </div>
          </div>
        </div>
      ` : ''}

      <div data-rec-console-exec-banner>${renderLastExecutionBannerHtml()}</div>
      <div data-rec-console-interlocks>${renderInterlockPanelHtml()}</div>
      <div data-rec-console-diff>${renderDiffTableHtml()}</div>
    `;
  }

  function updateConsoleLiveSections() {
    if (state.activeTab !== 'console') return;
    const ilSlot = bodyEl.querySelector('[data-rec-console-interlocks]');
    const diffSlot = bodyEl.querySelector('[data-rec-console-diff]');
    const bannerSlot = bodyEl.querySelector('[data-rec-console-exec-banner]');
    if (!ilSlot || !diffSlot) {
      renderConsoleTab();
      return;
    }
    ilSlot.innerHTML = renderInterlockPanelHtml();
    diffSlot.innerHTML = renderDiffTableHtml();
    if (bannerSlot) bannerSlot.innerHTML = renderLastExecutionBannerHtml();

    const dlBtn = bodyEl.querySelector('[data-rec-action="open-download-modal"]');
    if (dlBtn) {
      const allowed = state.preview?.interlocks?.allowed === true;
      dlBtn.classList.toggle('primary', allowed);
      dlBtn.classList.toggle('warn', !allowed);
    }
  }

  // ==================== TAB 2: RECIPES & VERSIONS ====================

  function getFilteredRecipes() {
    const q = state.recFilterSearch.trim().toLowerCase();
    return state.recipes.filter((r) => {
      if (state.recFilterTemplateId && r.templateId !== state.recFilterTemplateId) return false;
      if (state.recFilterStatus && String(r.status).toUpperCase() !== state.recFilterStatus) return false;
      if (q) {
        const hay = `${r.name} ${r.code || ''} ${r.templateName || ''} ${r.description || ''} ${r.notes || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderRecipesTableInner() {
    const filtered = getFilteredRecipes();
    const tplMap = new Map(state.templates.map((t) => [t.id, t]));

    if (filtered.length === 0) {
      return `
        <div class="mod-rec-empty">
          <div>${state.recipes.length === 0 ? 'No recipes created yet.' : 'No recipes match your current filters.'}</div>
          ${state.templates.length > 0
            ? `<button type="button" class="btn primary" data-rec-action="new-recipe" ${guardAttr(canEngineer, false, ENGINEER_ROLE_TITLE)}>+ Create Recipe</button>`
            : `<button type="button" class="btn primary" data-rec-action="new-template" ${guardAttr(canEngineer, false, ENGINEER_ROLE_TITLE)}>+ Create Template First</button>`}
        </div>
      `;
    }

    return `
      <div class="table-wrap">
        <table class="data-table compact mod-rec-table">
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
                      <strong>${esc(r.name)}</strong>
                      ${isActiveOnPlc ? '<span class="chip cyan">ACTIVE ON PLC</span>' : ''}
                    </div>
                    ${r.description ? `<div class="mod-rec-muted">${esc(r.description)}</div>` : ''}
                  </td>
                  <td class="num">${r.code ? `<code>${esc(r.code)}</code>` : '<span class="mod-rec-muted">—</span>'}</td>
                  <td>${esc(tplName)}</td>
                  <td class="num"><strong>v${esc(r.version)}</strong></td>
                  <td><span class="chip ${statusChipClass(r.status)}">${esc(r.status)}</span></td>
                  <td>
                    ${r.approvedBy
                      ? `<div>${esc(r.approvedBy)}</div><div class="mod-rec-muted" style="font-size:10px;">${esc(fmtTs(r.approvedAt))}</div>`
                      : '<span class="mod-rec-muted">—</span>'}
                  </td>
                  <td style="text-align:right;">
                    <div class="mod-rec-actions" style="justify-content:flex-end;">
                      <button type="button" class="btn sm primary" data-rec-action="open-in-console" data-rec-id="${esc(r.id)}">Console</button>
                      ${isDraft ? `<button type="button" class="btn sm" data-rec-action="edit-recipe" data-rec-id="${esc(r.id)}" ${guardAttr(canEngineer, false, ENGINEER_ROLE_TITLE)}>Edit</button>` : ''}
                      <button type="button" class="btn sm" data-rec-action="clone-recipe" data-rec-id="${esc(r.id)}" ${guardAttr(canEngineer, false, ENGINEER_ROLE_TITLE)}>Clone</button>
                      ${isDraft ? `<button type="button" class="btn sm ok" data-rec-action="approve-recipe" data-rec-id="${esc(r.id)}" ${guardAttr(canEngineer, false, ENGINEER_ROLE_TITLE)}>Approve</button>` : ''}
                      ${!isArchived ? `<button type="button" class="btn sm warn" data-rec-action="archive-recipe" data-rec-id="${esc(r.id)}" ${guardAttr(canEngineer, false, ENGINEER_ROLE_TITLE)}>Archive</button>` : ''}
                      <button type="button" class="btn sm" data-rec-action="export-recipe" data-rec-id="${esc(r.id)}">Export</button>
                      <button type="button" class="btn sm crit" data-rec-action="delete-recipe" data-rec-id="${esc(r.id)}" ${guardAttr(canEngineer, false, ENGINEER_ROLE_TITLE)}>Delete</button>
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
      `<option value="">All Templates (${state.templates.length})</option>`,
      ...state.templates.map((t) => `<option value="${esc(t.id)}"${t.id === state.recFilterTemplateId ? ' selected' : ''}>${esc(t.name)}</option>`),
    ].join('');

    bodyEl.innerHTML = `
      <div class="mod-rec-toolbar" style="justify-content:space-between;">
        <div style="display:flex;align-items:flex-end;gap:8px;flex-wrap:wrap;flex:1 1 420px;">
          <div class="mod-rec-field" style="min-width:170px;">
            <label>Template</label>
            <select class="tb-select" data-rec-filter="rec-template">${tplOpts}</select>
          </div>
          <div class="mod-rec-field" style="min-width:130px;">
            <label>Status</label>
            <select class="tb-select" data-rec-filter="rec-status">
              <option value=""${state.recFilterStatus === '' ? ' selected' : ''}>ALL</option>
              <option value="DRAFT"${state.recFilterStatus === 'DRAFT' ? ' selected' : ''}>DRAFT</option>
              <option value="APPROVED"${state.recFilterStatus === 'APPROVED' ? ' selected' : ''}>APPROVED</option>
              <option value="ARCHIVED"${state.recFilterStatus === 'ARCHIVED' ? ' selected' : ''}>ARCHIVED</option>
            </select>
          </div>
          <div class="mod-rec-field" style="flex:1 1 180px;min-width:160px;">
            <label>Search</label>
            <input type="search" class="input" placeholder="Filter by name, code, description…" data-rec-filter="rec-search" value="${esc(state.recFilterSearch)}" />
          </div>
        </div>
        <div class="mod-rec-actions">
          <button type="button" class="btn primary" data-rec-action="new-recipe" ${guardAttr(canEngineer, state.templates.length === 0, ENGINEER_ROLE_TITLE)}>+ New Recipe</button>
          <button type="button" class="btn" data-rec-action="import-recipe" ${guardAttr(canEngineer, state.templates.length === 0, ENGINEER_ROLE_TITLE)}>Import JSON</button>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">Versioned Recipes</span>
          <span class="mod-rec-muted">Approved &amp; Archived recipes are immutable — Clone to create a new Draft version.</span>
        </div>
        <div data-rec-recipes-table>${renderRecipesTableInner()}</div>
      </div>
    `;
  }

  function updateRecipesTableSlot() {
    const slot = bodyEl.querySelector('[data-rec-recipes-table]');
    if (slot) slot.innerHTML = renderRecipesTableInner();
  }

  // ==================== TAB 3: TEMPLATES & TAG MAPPING ====================

  function renderTemplatesTab() {
    const activeMap = getActiveRecipeInfoMap();
    const hasWritable = (state.tagsCtx.writableTags || []).length > 0;

    bodyEl.innerHTML = `
      <div class="mod-rec-toolbar" style="justify-content:space-between;align-items:center;">
        <div>
          <strong style="font-size:12px;">Equipment Templates &amp; PLC Tag Mapping</strong>
          <div class="mod-rec-muted">Bind writable PLC setpoint tags, min/max engineering bounds, verification tolerances, and safety interlocks.</div>
        </div>
        <div class="mod-rec-actions">
          <button type="button" class="btn primary" data-rec-action="new-template" ${guardAttr(canEngineer, !hasWritable, ENGINEER_ROLE_TITLE, 'Configure writable tags in Comm Setup first')}>+ New Template</button>
        </div>
      </div>

      ${state.templates.length === 0 ? `
        <div class="panel">
          <div class="panel-body mod-rec-empty">
            <div>No recipe templates have been defined yet.</div>
            ${hasWritable
              ? `<button type="button" class="btn primary" data-rec-action="new-template" ${guardAttr(canEngineer, false, ENGINEER_ROLE_TITLE)}>+ Create First Template</button>`
              : `<button type="button" class="btn primary" data-rec-action="open-comm">Open Comm Setup to Configure Writable Tags</button>`}
          </div>
        </div>
      ` : `
        <div class="mod-rec-tpl-grid">
          ${state.templates.map((tpl) => {
            const active = activeMap.get(tpl.id);
            const params = Array.isArray(tpl.parameters) ? tpl.parameters : [];
            return `
              <div class="mod-rec-tpl-card">
                <div class="panel-head">
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;">
                    <strong style="font-size:12.5px;color:var(--text-primary);">${esc(tpl.name)}</strong>
                    ${tpl.equipmentArea ? `<span class="chip cyan">${esc(tpl.equipmentArea)}</span>` : ''}
                  </div>
                  <div class="mod-rec-actions">
                    <span class="chip">${params.length} PARAM${params.length === 1 ? '' : 'S'}</span>
                    <span class="chip">${esc(tpl.recipeCount ?? 0)} RECIPES</span>
                  </div>
                </div>

                <div class="mod-rec-tpl-body">
                  ${tpl.description ? `<div style="font-size:11.5px;color:var(--text-secondary);">${esc(tpl.description)}</div>` : ''}

                  <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:6px 8px;background:var(--bg-elevated);border:1px solid var(--border-hairline);border-radius:var(--radius-xs);font-size:11px;">
                    <div>
                      <span class="mod-rec-muted">Active Recipe: </span>
                      ${active
                        ? `<strong>${esc(active.recipeName)} v${esc(active.recipeVersion)}</strong>`
                        : '<span class="mod-rec-muted">None loaded</span>'}
                    </div>
                    ${active
                      ? `<span class="chip ${active.inSync ? 'ok' : 'warn'}">${active.inSync ? 'IN SYNC' : `DRIFT (${active.syncSummary?.outOfSyncCount || 0})`}</span>`
                      : ''}
                  </div>

                  <div class="mod-rec-tpl-meta">
                    <span class="chip ${tpl.blockOnCriticalAlarms ? 'ok' : ''}">Block Crit Alarms: ${tpl.blockOnCriticalAlarms ? 'ON' : 'OFF'}</span>
                    <span class="chip ${tpl.requireApproved ? 'ok' : ''}">Require Approved: ${tpl.requireApproved ? 'ON' : 'OFF'}</span>
                    <span class="chip ${tpl.stopOnError ? 'ok' : ''}">Stop on Error: ${tpl.stopOnError ? 'ON' : 'OFF'}</span>
                    <span class="chip ${tpl.verifyReadback ? 'cyan' : ''}">Verify Readback: ${tpl.verifyReadback ? 'ON' : 'OFF'}</span>
                    ${tpl.interlockTag ? `<span class="chip warn">Interlock: ${esc(tpl.interlockTag)} ${esc(tpl.interlockOperator || '==')} ${esc(fmtVal(tpl.interlockExpectedValue))}</span>` : ''}
                  </div>

                  <div class="table-wrap" style="max-height:175px;overflow:auto;border:1px solid var(--border-hairline);border-radius:var(--radius-xs);">
                    <table class="data-table compact mod-rec-table">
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
                            <td><strong>${esc(p.label)}</strong> <span class="mod-rec-muted num">(${esc(p.paramKey)})</span></td>
                            <td><code>${esc(p.tagName)}</code></td>
                            <td class="num">${esc(p.dataType)}${p.unit ? ` (${esc(p.unit)})` : ''}</td>
                            <td class="num" style="font-size:10px;color:var(--text-secondary);">${esc(fmtLimits(p.minValue, p.maxValue, p.tolerance))}</td>
                            <td class="num-col num">${esc(fmtVal(p.defaultValue))}</td>
                          </tr>
                        `).join('')}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div class="mod-rec-tpl-foot">
                  <span class="mod-rec-muted">Updated ${esc(fmtTs(tpl.updatedAt))}</span>
                  <div class="mod-rec-actions">
                    <button type="button" class="btn sm primary" data-rec-action="console-template" data-rec-id="${esc(tpl.id)}">Open Console</button>
                    <button type="button" class="btn sm" data-rec-action="new-recipe" data-rec-tpl-id="${esc(tpl.id)}" ${guardAttr(canEngineer, false, ENGINEER_ROLE_TITLE)}>+ Recipe</button>
                    <button type="button" class="btn sm" data-rec-action="edit-template" data-rec-id="${esc(tpl.id)}" ${guardAttr(canEngineer, false, ENGINEER_ROLE_TITLE)}>Edit</button>
                    <button type="button" class="btn sm crit" data-rec-action="delete-template" data-rec-id="${esc(tpl.id)}" ${guardAttr(canEngineer, false, ENGINEER_ROLE_TITLE)}>Delete</button>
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
    if (state.execLoading) {
      return `<div class="ngx-loading-state">Loading execution audit trail…</div>`;
    }
    const items = Array.isArray(state.execData?.items) ? state.execData.items : [];
    const total = Number(state.execData?.total || 0);
    const page = Number(state.execData?.page || state.execPage || 1);
    const limit = Number(state.execData?.limit || state.execLimit || 25);
    const totalPages = Math.max(1, Math.ceil(total / limit));

    if (items.length === 0) {
      return `<div class="mod-rec-empty">No recipe download/upload execution records match the selected filters.</div>`;
    }

    return `
      <div class="table-wrap">
        <table class="data-table compact mod-rec-table">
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
                <td class="num" style="white-space:nowrap;">${esc(fmtTs(ex.startedAt))}</td>
                <td><span class="chip ${statusChipClass(ex.direction)}">${esc(ex.direction)}</span></td>
                <td>${esc(ex.templateName)}</td>
                <td>
                  <strong>${esc(ex.recipeName)}</strong>
                  <span class="mod-rec-muted num">v${esc(ex.recipeVersion)}</span>
                </td>
                <td class="num">${ex.batchCode ? `<code>${esc(ex.batchCode)}</code>` : '<span class="mod-rec-muted">—</span>'}</td>
                <td>
                  <span class="chip ${statusChipClass(ex.status)}" title="${esc(ex.blockedReason || '')}">${esc(ex.status)}</span>
                </td>
                <td class="num">
                  <span style="color:var(--status-ok);font-weight:700;">${esc(ex.verifiedSteps)}</span> / ${esc(ex.totalSteps)}
                  ${ex.failedSteps > 0 ? ` <span style="color:var(--alarm-crit);">(${esc(ex.failedSteps)} err)</span>` : ''}
                </td>
                <td>
                  <span>${esc(ex.actor)}</span>
                  ${ex.role ? `<span class="mod-rec-muted">(${esc(ex.role)})</span>` : ''}
                </td>
                <td class="num-col num">${esc(ex.durationMs)} ms</td>
                <td style="text-align:right;">
                  <button type="button" class="btn sm" data-rec-action="inspect-execution" data-rec-id="${esc(ex.id)}">Inspect Steps</button>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
      <div class="mod-rec-pager">
        <span>Showing ${items.length} of ${total} record(s) · Page ${page} / ${totalPages}</span>
        <div class="mod-rec-actions">
          <button type="button" class="btn sm" data-rec-action="exec-prev" ${page <= 1 ? 'disabled' : ''}>Prev</button>
          <button type="button" class="btn sm" data-rec-action="exec-next" ${page >= totalPages ? 'disabled' : ''}>Next</button>
        </div>
      </div>
    `;
  }

  function renderExecutionsTab() {
    const tplOpts = [
      `<option value="">All Templates</option>`,
      ...state.templates.map((t) => `<option value="${esc(t.id)}"${t.id === state.execFilterTemplateId ? ' selected' : ''}>${esc(t.name)}</option>`),
    ].join('');

    bodyEl.innerHTML = `
      <div class="mod-rec-toolbar" style="justify-content:space-between;">
        <div style="display:flex;align-items:flex-end;gap:8px;flex-wrap:wrap;">
          <div class="mod-rec-field" style="min-width:170px;">
            <label>Template</label>
            <select class="tb-select" data-rec-filter="exec-template">${tplOpts}</select>
          </div>
          <div class="mod-rec-field" style="min-width:130px;">
            <label>Status</label>
            <select class="tb-select" data-rec-filter="exec-status">
              <option value=""${state.execFilterStatus === '' ? ' selected' : ''}>ALL</option>
              <option value="VERIFIED"${state.execFilterStatus === 'VERIFIED' ? ' selected' : ''}>VERIFIED</option>
              <option value="PARTIAL"${state.execFilterStatus === 'PARTIAL' ? ' selected' : ''}>PARTIAL</option>
              <option value="FAILED"${state.execFilterStatus === 'FAILED' ? ' selected' : ''}>FAILED</option>
              <option value="BLOCKED"${state.execFilterStatus === 'BLOCKED' ? ' selected' : ''}>BLOCKED</option>
            </select>
          </div>
          <div class="mod-rec-field" style="min-width:130px;">
            <label>Direction</label>
            <select class="tb-select" data-rec-filter="exec-direction">
              <option value=""${state.execFilterDirection === '' ? ' selected' : ''}>ALL</option>
              <option value="DOWNLOAD"${state.execFilterDirection === 'DOWNLOAD' ? ' selected' : ''}>DOWNLOAD</option>
              <option value="UPLOAD"${state.execFilterDirection === 'UPLOAD' ? ' selected' : ''}>UPLOAD</option>
            </select>
          </div>
        </div>
        <div class="mod-rec-actions">
          <button type="button" class="btn sm" data-rec-action="export-exec-csv">Export CSV</button>
          <button type="button" class="btn sm primary" data-rec-action="export-exec-html">Export HTML Audit Report</button>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">Recipe Execution Audit Log</span>
          <span class="mod-rec-muted">Immutable step-by-step PLC write &amp; readback verification history</span>
        </div>
        <div data-rec-exec-table>${renderExecutionsTableInner()}</div>
      </div>
    `;
  }

  function updateExecutionsTableSlot() {
    const slot = bodyEl.querySelector('[data-rec-exec-table]');
    if (slot) slot.innerHTML = renderExecutionsTableInner();
  }

  function renderActiveTab() {
    syncTabButtons();
    renderHeaderMeta();
    renderKpis();
    renderFeedback();
    if (state.activeTab === 'console') renderConsoleTab();
    else if (state.activeTab === 'recipes') renderRecipesTab();
    else if (state.activeTab === 'templates') renderTemplatesTab();
    else if (state.activeTab === 'executions') renderExecutionsTab();
  }

  // ==================== MODALS ====================

  function renderModal() {
    if (!modalHostEl) return;
    const m = state.modal;
    if (!m) {
      modalHostEl.innerHTML = '';
      return;
    }

    const errBanner = m.error
      ? `<div class="mod-rec-err-banner" role="alert"><span>${esc(m.error)}</span></div>`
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
          <button type="button" class="icon-btn" data-rec-action="close-modal" aria-label="Close">✕</button>
        </div>
        <div class="mod-rec-modal-body">
          ${errBanner}
          ${il.pending ? `
            <div class="mod-rec-warn-banner">
              <span>Live preview is unavailable — backend safety interlocks will still be enforced on download.</span>
            </div>
          ` : (!il.allowed ? `
            <div class="mod-rec-err-banner">
              <span><strong>Safety Interlock Warning:</strong> ${il.blockers.length} blocker(s) currently active (${esc(il.blockers.map((b) => b.code).join(', '))}). Proceeding will be evaluated &amp; blocked by the backend safety engine and recorded in the audit log.</span>
            </div>
          ` : `
            <div class="mod-rec-notice">
              <span>All pre-download safety interlocks passed. Parameters will be written sequentially to PLC with ${tpl?.verifyReadback ? 'readback verification' : 'write confirmation'}.</span>
            </div>
          `)}
          <div class="kv-table">
            <div class="kv-item"><span class="k">Template</span><span class="v"><strong>${esc(tpl?.name || '')}</strong>${tpl?.equipmentArea ? ` (${esc(tpl.equipmentArea)})` : ''}</span></div>
            <div class="kv-item"><span class="k">Recipe</span><span class="v"><strong>${esc(rec?.name || '')}</strong> · v${esc(rec?.version ?? '')} <span class="chip ${statusChipClass(rec?.status)}">${esc(rec?.status || '')}</span></span></div>
            <div class="kv-item"><span class="k">Batch Code</span><span class="v num">${esc(m.batchCode || '—')}</span></div>
            <div class="kv-item"><span class="k">Parameters to Write</span><span class="v num">${paramCount} parameter(s) (${hasPreview ? `${esc(diffSum.outOfSyncCount ?? 0)} differing from live PLC` : 'live diff unavailable'})</span></div>
            <div class="kv-item"><span class="k">Stop on Error / Verify Readback</span><span class="v">${tpl?.stopOnError ? 'Stop on Error' : 'Continue on Error'} · ${tpl?.verifyReadback ? 'Verify Readback ON' : 'Verify Readback OFF'}</span></div>
          </div>
        </div>
        <div class="mod-rec-modal-foot">
          <span class="mod-rec-muted">Actor: ${esc(state.actor || 'default')} (${esc(roleLabel)})</span>
          <div class="mod-rec-actions">
            <button type="button" class="btn" data-rec-action="close-modal" ${state.busy ? 'disabled' : ''}>Cancel</button>
            <button type="button" class="btn ${il.allowed ? 'primary' : (il.pending ? 'warn' : 'crit')}" data-rec-action="execute-download" ${state.busy ? 'disabled' : ''}>
              ${state.busy ? 'Downloading…' : 'Confirm Download to PLC'}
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
          <button type="button" class="icon-btn" data-rec-action="close-modal" aria-label="Close">✕</button>
        </div>
        <div class="mod-rec-modal-body">
          ${errBanner}
          <div class="mod-rec-muted">
            Captures live GOOD-quality PLC values for all <strong>${tpl?.parameters?.length || 0}</strong> parameter(s) of template <strong>${esc(tpl?.name || '')}</strong> and saves them as a new <strong>DRAFT</strong> recipe.
          </div>
          <div class="mod-rec-form-grid-2">
            <div class="mod-rec-field">
              <label>New Draft Recipe Name</label>
              <input type="text" class="input" maxlength="120" data-rec-mfield="name" value="${esc(f.name)}" placeholder="Leave blank for timestamped default" />
            </div>
            <div class="mod-rec-field">
              <label>Recipe Code (Optional)</label>
              <input type="text" class="input" maxlength="64" data-rec-mfield="code" value="${esc(f.code)}" placeholder="e.g. UPL-001" />
            </div>
          </div>
          <div class="mod-rec-field">
            <label>Batch Code (Optional)</label>
            <input type="text" class="input" maxlength="64" data-rec-mfield="batchCode" value="${esc(f.batchCode)}" placeholder="e.g. BATCH-2026-041" />
          </div>
          <div class="mod-rec-field">
            <label>Notes (Optional)</label>
            <textarea class="textarea" rows="3" maxlength="1000" data-rec-mfield="notes" placeholder="Reason for capturing current PLC setpoints…">${esc(f.notes)}</textarea>
          </div>
        </div>
        <div class="mod-rec-modal-foot">
          <span class="mod-rec-muted">All tags must have GOOD live quality.</span>
          <div class="mod-rec-actions">
            <button type="button" class="btn" data-rec-action="close-modal" ${state.busy ? 'disabled' : ''}>Cancel</button>
            <button type="button" class="btn primary" data-rec-action="execute-upload" ${state.busy ? 'disabled' : ''}>
              ${state.busy ? 'Uploading…' : 'Upload from PLC'}
            </button>
          </div>
        </div>
      `;
    } else if (m.type === 'edit-recipe') {
      wide = true;
      const f = m.form;
      const tpl = getTemplateById(m.templateId);
      const params = Array.isArray(tpl?.parameters) ? tpl.parameters : [];
      const tplOpts = state.templates.map((t) => (
        `<option value="${esc(t.id)}"${t.id === m.templateId ? ' selected' : ''}>${esc(t.name)}${t.equipmentArea ? ` (${esc(t.equipmentArea)})` : ''}</option>`
      )).join('');

      contentHtml = `
        <div class="pane-head" style="background:var(--bg-rail);">
          <span class="pane-title" style="color:var(--text-primary);">${m.mode === 'edit' ? 'Edit Draft Recipe' : 'Create New Draft Recipe'}</span>
          <button type="button" class="icon-btn" data-rec-action="close-modal" aria-label="Close">✕</button>
        </div>
        <div class="mod-rec-modal-body">
          ${errBanner}
          <div class="mod-rec-form-grid-3">
            <div class="mod-rec-field">
              <label>Template *</label>
              <select class="tb-select" data-rec-recipe-tpl ${m.mode === 'edit' ? 'disabled' : ''}>${tplOpts}</select>
            </div>
            <div class="mod-rec-field">
              <label>Recipe Name *</label>
              <input type="text" class="input" maxlength="120" data-rec-mfield="name" value="${esc(f.name)}" placeholder="e.g. Grade-A High Temp" />
            </div>
            <div class="mod-rec-field">
              <label>Recipe Code</label>
              <input type="text" class="input" maxlength="64" data-rec-mfield="code" value="${esc(f.code)}" placeholder="e.g. RCP-100" />
            </div>
          </div>
          <div class="mod-rec-form-grid-2">
            <div class="mod-rec-field">
              <label>Description</label>
              <input type="text" class="input" maxlength="500" data-rec-mfield="description" value="${esc(f.description)}" placeholder="Short product or process summary" />
            </div>
            <div class="mod-rec-field">
              <label>Operator / Engineering Notes</label>
              <input type="text" class="input" maxlength="1000" data-rec-mfield="notes" value="${esc(f.notes)}" placeholder="Revision notes or SOP guidance" />
            </div>
          </div>

          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding-top:4px;">
            <strong style="font-size:11.5px;text-transform:uppercase;letter-spacing:0.04em;color:var(--text-secondary);">Setpoint Parameter Values (${params.length})</strong>
            <button type="button" class="btn sm" data-rec-action="fill-recipe-defaults">Fill Template Defaults</button>
          </div>

          <div class="table-wrap" style="border:1px solid var(--border-subtle);border-radius:var(--radius-xs);">
            <table class="mod-rec-param-table">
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
                          <select class="tb-select" data-rec-pval="${esc(p.paramKey)}">
                            <option value="true"${isTrue ? ' selected' : ''}>true</option>
                            <option value="false"${!isTrue ? ' selected' : ''}>false</option>
                          </select>
                        `;
                      } else if (p.dataType === 'number' || p.dataType === 'integer') {
                        const step = p.dataType === 'integer' ? '1' : 'any';
                        inputHtml = `<input type="number" step="${step}" class="input num" data-rec-pval="${esc(p.paramKey)}" value="${esc(val ?? '')}" />`;
                      } else {
                        inputHtml = `<input type="text" class="input" maxlength="256" data-rec-pval="${esc(p.paramKey)}" value="${esc(val ?? '')}" />`;
                      }
                      return `
                        <tr>
                          <td><strong>${esc(p.label)}</strong><div class="mod-rec-muted num" style="font-size:10px;">${esc(p.paramKey)}</div></td>
                          <td><code>${esc(p.tagName)}</code></td>
                          <td class="num">${esc(p.dataType)}${p.unit ? ` · ${esc(p.unit)}` : ''}</td>
                          <td class="num" style="color:var(--text-secondary);">${esc(fmtLimits(p.minValue, p.maxValue, 0))}</td>
                          <td class="num" style="color:var(--text-muted);">${esc(fmtVal(p.defaultValue))}</td>
                          <td>${inputHtml}</td>
                        </tr>
                      `;
                    }).join('')}
              </tbody>
            </table>
          </div>
        </div>
        <div class="mod-rec-modal-foot">
          <span class="mod-rec-muted">Backend validates types, template bounds, and PLC tag write limits.</span>
          <div class="mod-rec-actions">
            <button type="button" class="btn" data-rec-action="close-modal" ${state.busy ? 'disabled' : ''}>Cancel</button>
            <button type="button" class="btn primary" data-rec-action="save-recipe" ${state.busy ? 'disabled' : ''}>
              ${state.busy ? 'Saving…' : (m.mode === 'edit' ? 'Save Draft Changes' : 'Create Draft Recipe')}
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
          <button type="button" class="icon-btn" data-rec-action="close-modal" aria-label="Close">✕</button>
        </div>
        <div class="mod-rec-modal-body">
          ${errBanner}
          <div class="mod-rec-muted">
            Cloning <strong>${esc(src.name)} v${esc(src.version)}</strong> (${esc(src.status)}). Keeping the same name automatically increments the version number.
          </div>
          <div class="mod-rec-form-grid-2">
            <div class="mod-rec-field">
              <label>New Recipe Name</label>
              <input type="text" class="input" maxlength="120" data-rec-mfield="name" value="${esc(f.name)}" />
            </div>
            <div class="mod-rec-field">
              <label>Recipe Code</label>
              <input type="text" class="input" maxlength="64" data-rec-mfield="code" value="${esc(f.code)}" />
            </div>
          </div>
          <div class="mod-rec-field">
            <label>Revision Notes</label>
            <textarea class="textarea" rows="3" maxlength="1000" data-rec-mfield="notes" placeholder="Describe changes for this cloned version…">${esc(f.notes)}</textarea>
          </div>
        </div>
        <div class="mod-rec-modal-foot">
          <span class="mod-rec-muted">Cloned recipe starts in DRAFT status.</span>
          <div class="mod-rec-actions">
            <button type="button" class="btn" data-rec-action="close-modal" ${state.busy ? 'disabled' : ''}>Cancel</button>
            <button type="button" class="btn primary" data-rec-action="execute-clone" ${state.busy ? 'disabled' : ''}>
              ${state.busy ? 'Cloning…' : 'Clone as New Draft'}
            </button>
          </div>
        </div>
      `;
    } else if (m.type === 'import-recipe') {
      const f = m.form;
      const tplOpts = [
        `<option value="">(Use templateId / templateName from JSON)</option>`,
        ...state.templates.map((t) => `<option value="${esc(t.id)}"${t.id === f.fallbackTemplateId ? ' selected' : ''}>${esc(t.name)}</option>`),
      ].join('');
      contentHtml = `
        <div class="pane-head" style="background:var(--bg-rail);">
          <span class="pane-title" style="color:var(--text-primary);">Import Recipe JSON</span>
          <button type="button" class="icon-btn" data-rec-action="close-modal" aria-label="Close">✕</button>
        </div>
        <div class="mod-rec-modal-body">
          ${errBanner}
          <div class="mod-rec-form-grid-2">
            <div class="mod-rec-field">
              <label>Load .json File</label>
              <input type="file" accept=".json,application/json" class="input" style="padding:3px 6px;" data-rec-import-file />
            </div>
            <div class="mod-rec-field">
              <label>Target Template (Fallback)</label>
              <select class="tb-select" data-rec-mfield="fallbackTemplateId">${tplOpts}</select>
            </div>
          </div>
          <div class="mod-rec-field">
            <label>Recipe JSON Payload *</label>
            <textarea class="textarea" rows="10" data-rec-mfield="rawJson" placeholder='Paste exported recipe JSON ({ "templateName": "...", "recipe": { "name": "...", "values": { ... } } })'>${esc(f.rawJson)}</textarea>
          </div>
        </div>
        <div class="mod-rec-modal-foot">
          <span class="mod-rec-muted">Imported recipes are validated and created in DRAFT status.</span>
          <div class="mod-rec-actions">
            <button type="button" class="btn" data-rec-action="close-modal" ${state.busy ? 'disabled' : ''}>Cancel</button>
            <button type="button" class="btn primary" data-rec-action="execute-import" ${state.busy ? 'disabled' : ''}>
              ${state.busy ? 'Importing…' : 'Import as Draft'}
            </button>
          </div>
        </div>
      `;
    } else if (m.type === 'edit-template') {
      wide = true;
      const f = m.form;
      const writableTags = state.tagsCtx.writableTags || [];
      const allTags = state.tagsCtx.allTags || [];
      const ilTagOpts = [
        `<option value="">— No Hardware Interlock Tag —</option>`,
        ...allTags.map((t) => `<option value="${esc(t.tag)}"${t.tag === f.interlockTag ? ' selected' : ''}>${esc(t.tag)} (${esc(t.deviceName || t.deviceId)} · ${esc(t.dataType)})</option>`),
      ].join('');
      const ilOpOpts = INTERLOCK_OPERATORS.map((op) => (
        `<option value="${esc(op)}"${op === (f.interlockOperator || '==') ? ' selected' : ''}>${esc(op)}</option>`
      )).join('');

      contentHtml = `
        <div class="pane-head" style="background:var(--bg-rail);">
          <span class="pane-title" style="color:var(--text-primary);">${m.mode === 'edit' ? 'Edit Recipe Template' : 'New Recipe Template'}</span>
          <button type="button" class="icon-btn" data-rec-action="close-modal" aria-label="Close">✕</button>
        </div>
        <div class="mod-rec-modal-body">
          ${errBanner}
          <div class="mod-rec-form-grid-3">
            <div class="mod-rec-field">
              <label>Template Name *</label>
              <input type="text" class="input" maxlength="120" data-rec-mfield="name" value="${esc(f.name)}" placeholder="e.g. Reactor Vessel R-101" />
            </div>
            <div class="mod-rec-field">
              <label>Equipment Area</label>
              <input type="text" class="input" maxlength="120" data-rec-mfield="equipmentArea" value="${esc(f.equipmentArea)}" placeholder="e.g. Mixing Line 1" />
            </div>
            <div class="mod-rec-field">
              <label>Description</label>
              <input type="text" class="input" maxlength="500" data-rec-mfield="description" value="${esc(f.description)}" placeholder="Template purpose &amp; scope" />
            </div>
          </div>

          <div style="padding:8px 10px;border:1px solid var(--border-subtle);border-radius:var(--radius-xs);background:var(--bg-elevated);display:flex;flex-direction:column;gap:8px;">
            <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:var(--text-muted);">Safety Policies &amp; Interlock Gate</div>
            <div class="mod-rec-check-grid">
              <label class="mod-rec-check"><input type="checkbox" data-rec-mcheck="blockOnCriticalAlarms" ${f.blockOnCriticalAlarms ? 'checked' : ''} /><span>Block on Critical Alarms</span></label>
              <label class="mod-rec-check"><input type="checkbox" data-rec-mcheck="requireApproved" ${f.requireApproved ? 'checked' : ''} /><span>Require APPROVED Status</span></label>
              <label class="mod-rec-check"><input type="checkbox" data-rec-mcheck="stopOnError" ${f.stopOnError ? 'checked' : ''} /><span>Stop Sequential Write on Error</span></label>
              <label class="mod-rec-check"><input type="checkbox" data-rec-mcheck="verifyReadback" ${f.verifyReadback ? 'checked' : ''} /><span>Verify PLC Readback</span></label>
            </div>
            <div class="mod-rec-form-grid-3">
              <div class="mod-rec-field">
                <label>Interlock Tag (Optional)</label>
                <select class="tb-select" data-rec-mfield="interlockTag">${ilTagOpts}</select>
              </div>
              <div class="mod-rec-field">
                <label>Condition Operator</label>
                <select class="tb-select" data-rec-mfield="interlockOperator">${ilOpOpts}</select>
              </div>
              <div class="mod-rec-field">
                <label>Expected Value (When Interlock Set)</label>
                <input type="text" class="input" maxlength="128" data-rec-mfield="interlockExpectedValue" value="${esc(f.interlockExpectedValue)}" placeholder="e.g. true, 1, IDLE" />
              </div>
            </div>
          </div>

          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <strong style="font-size:11.5px;text-transform:uppercase;letter-spacing:0.04em;color:var(--text-secondary);">Parameters &amp; Writable PLC Tags (${f.parameters.length})</strong>
            <button type="button" class="btn sm primary" data-rec-action="tpl-add-param">+ Add Parameter Row</button>
          </div>

          <div class="table-wrap" style="border:1px solid var(--border-subtle);border-radius:var(--radius-xs);">
            <table class="mod-rec-param-table">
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
                    ...writableTags.map((t) => `<option value="${esc(t.tag)}"${t.tag === row.tagName ? ' selected' : ''}>${esc(t.tag)}${t.unit ? ` [${esc(t.unit)}]` : ''}</option>`),
                    // Preserve currently saved tag if not in current writableTags list so user sees it clearly
                    ...(row.tagName && !writableTags.some((t) => t.tag === row.tagName)
                      ? [`<option value="${esc(row.tagName)}" selected>${esc(row.tagName)} (unavailable)</option>`]
                      : []),
                  ].join('');
                  const typeOpts = PARAM_DATA_TYPES.map((dt) => (
                    `<option value="${esc(dt)}"${dt === row.dataType ? ' selected' : ''}>${esc(dt)}</option>`
                  )).join('');
                  const isNumeric = row.dataType === 'number' || row.dataType === 'integer';
                  return `
                    <tr>
                      <td><input type="text" class="input num" maxlength="64" data-rec-tparam-idx="${idx}" data-rec-tparam-key="paramKey" value="${esc(row.paramKey)}" placeholder="temp_sp" /></td>
                      <td><input type="text" class="input" maxlength="120" data-rec-tparam-idx="${idx}" data-rec-tparam-key="label" value="${esc(row.label)}" placeholder="Temperature SP" /></td>
                      <td><select class="tb-select" data-rec-tparam-idx="${idx}" data-rec-tparam-key="tagName">${tagOpts}</select></td>
                      <td><select class="tb-select" data-rec-tparam-idx="${idx}" data-rec-tparam-key="dataType">${typeOpts}</select></td>
                      <td><input type="text" class="input" maxlength="32" data-rec-tparam-idx="${idx}" data-rec-tparam-key="unit" value="${esc(row.unit)}" placeholder="°C" /></td>
                      <td><input type="number" step="any" class="input num" data-rec-tparam-idx="${idx}" data-rec-tparam-key="minValue" value="${esc(row.minValue)}" ${!isNumeric ? 'disabled' : ''} /></td>
                      <td><input type="number" step="any" class="input num" data-rec-tparam-idx="${idx}" data-rec-tparam-key="maxValue" value="${esc(row.maxValue)}" ${!isNumeric ? 'disabled' : ''} /></td>
                      <td><input type="number" step="any" min="0" class="input num" data-rec-tparam-idx="${idx}" data-rec-tparam-key="tolerance" value="${esc(row.tolerance)}" ${!isNumeric ? 'disabled' : ''} /></td>
                      <td>
                        ${row.dataType === 'boolean'
                          ? `<select class="tb-select" data-rec-tparam-idx="${idx}" data-rec-tparam-key="defaultValue">
                              <option value="true"${String(row.defaultValue) === 'true' ? ' selected' : ''}>true</option>
                              <option value="false"${String(row.defaultValue) !== 'true' ? ' selected' : ''}>false</option>
                            </select>`
                          : `<input type="${isNumeric ? 'number' : 'text'}" step="${row.dataType === 'integer' ? '1' : 'any'}" class="input num" data-rec-tparam-idx="${idx}" data-rec-tparam-key="defaultValue" value="${esc(row.defaultValue)}" />`}
                      </td>
                      <td style="text-align:center;">
                        <button type="button" class="btn sm crit" data-rec-action="tpl-remove-param" data-rec-idx="${idx}" ${f.parameters.length <= 1 ? 'disabled' : ''} title="Remove parameter">✕</button>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        </div>
        <div class="mod-rec-modal-foot">
          <span class="mod-rec-muted">Each writable PLC tag can be mapped once per template.</span>
          <div class="mod-rec-actions">
            <button type="button" class="btn" data-rec-action="close-modal" ${state.busy ? 'disabled' : ''}>Cancel</button>
            <button type="button" class="btn primary" data-rec-action="save-template" ${state.busy ? 'disabled' : ''}>
              ${state.busy ? 'Saving…' : (m.mode === 'edit' ? 'Save Template' : 'Create Template')}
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
            ${ex ? `<span class="chip ${statusChipClass(ex.status)}">${esc(ex.status)}</span>` : ''}
            ${ex ? `<span class="chip ${statusChipClass(ex.direction)}">${esc(ex.direction)}</span>` : ''}
          </div>
          <button type="button" class="icon-btn" data-rec-action="close-modal" aria-label="Close">✕</button>
        </div>
        <div class="mod-rec-modal-body">
          ${errBanner}
          ${m.loading ? `<div class="ngx-loading-state">Loading execution steps…</div>` : (ex ? `
            <div class="mod-rec-form-grid-3">
              <div class="kv-table" style="margin:0;">
                <div class="kv-item"><span class="k">Template</span><span class="v"><strong>${esc(ex.templateName)}</strong></span></div>
                <div class="kv-item"><span class="k">Recipe</span><span class="v"><strong>${esc(ex.recipeName)}</strong> v${esc(ex.recipeVersion)}</span></div>
              </div>
              <div class="kv-table" style="margin:0;">
                <div class="kv-item"><span class="k">Batch Code</span><span class="v num">${esc(ex.batchCode || '—')}</span></div>
                <div class="kv-item"><span class="k">Actor / Role</span><span class="v">${esc(ex.actor)} (${esc(ex.role || '—')})</span></div>
              </div>
              <div class="kv-table" style="margin:0;">
                <div class="kv-item"><span class="k">Started</span><span class="v num">${esc(fmtTs(ex.startedAt))}</span></div>
                <div class="kv-item"><span class="k">Verified / Duration</span><span class="v num">${esc(ex.verifiedSteps)} / ${esc(ex.totalSteps)} · ${esc(ex.durationMs)} ms</span></div>
              </div>
            </div>
            ${ex.blockedReason ? `
              <div class="mod-rec-err-banner"><span><strong>Blocked Reason:</strong> ${esc(ex.blockedReason)}</span></div>
            ` : ''}
            <div class="table-wrap" style="border:1px solid var(--border-subtle);border-radius:var(--radius-xs);">
              <table class="data-table compact mod-rec-table">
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
                          <td class="num">${esc((s.stepOrder ?? 0) + 1)}</td>
                          <td class="num"><strong>${esc(s.paramKey)}</strong></td>
                          <td><code>${esc(s.tagName)}</code></td>
                          <td class="num-col num">${esc(fmtVal(s.targetValue))}</td>
                          <td class="num-col num">${esc(fmtVal(s.previousValue))}</td>
                          <td class="num-col num">${esc(fmtVal(s.writtenValue))}</td>
                          <td class="num-col num">${esc(fmtVal(s.readbackValue))}</td>
                          <td class="num-col num">${esc(s.tolerance ?? 0)}</td>
                          <td><span class="chip ${statusChipClass(s.status)}">${esc(s.status)}</span></td>
                          <td style="font-size:10.5px;color:var(--alarm-crit);">${esc(s.errorMessage || '—')}</td>
                        </tr>
                      `).join('')}
                </tbody>
              </table>
            </div>
          ` : '')}
        </div>
        <div class="mod-rec-modal-foot">
          <span class="mod-rec-muted num">Execution ID: ${esc(ex?.id || '—')}</span>
          <button type="button" class="btn" data-rec-action="close-modal">Close</button>
        </div>
      `;
    } else if (m.type === 'confirm-action') {
      contentHtml = `
        <div class="pane-head" style="background:var(--bg-rail);">
          <span class="pane-title" style="color:var(--text-primary);">${esc(m.title)}</span>
          <button type="button" class="icon-btn" data-rec-action="close-modal" aria-label="Close">✕</button>
        </div>
        <div class="mod-rec-modal-body">
          ${errBanner}
          <div style="font-size:12px;color:var(--text-primary);line-height:1.45;">${esc(m.message)}</div>
        </div>
        <div class="mod-rec-modal-foot">
          <span></span>
          <div class="mod-rec-actions">
            <button type="button" class="btn" data-rec-action="close-modal" ${state.busy ? 'disabled' : ''}>Cancel</button>
            <button type="button" class="btn ${esc(m.confirmClass || 'primary')}" data-rec-action="execute-confirm" ${state.busy ? 'disabled' : ''}>
              ${state.busy ? 'Working…' : esc(m.confirmLabel || 'Confirm')}
            </button>
          </div>
        </div>
      `;
    }

    modalHostEl.innerHTML = `
      <div class="mod-rec-scrim" role="dialog" aria-modal="true" data-rec-scrim="1">
        <div class="mod-rec-modal${wide ? ' wide' : ''}">
          ${contentHtml}
        </div>
      </div>
    `;
  }

  // ==================== DATA FETCHERS ====================

  async function loadPreview({ silent = false } = {}) {
    if (!state.selectedRecipeId) {
      state.preview = null;
      state.previewError = '';
      if (!silent) updateConsoleLiveSections();
      return;
    }
    if (state.previewInFlight) return;
    const targetId = state.selectedRecipeId;
    state.previewInFlight = true;
    if (!silent) {
      state.previewLoading = true;
      state.previewError = '';
    }
    try {
      const data = await apiJson(`/recipes/${encodeURIComponent(targetId)}/preview`);
      if (state.destroyed || state.selectedRecipeId !== targetId) return;
      state.preview = data;
      state.previewError = '';
      if (state.summary && typeof data?.criticalAlarmCount === 'number') {
        state.summary.criticalAlarmCount = data.criticalAlarmCount;
        renderHeaderMeta();
      }
    } catch (err) {
      if (state.destroyed || err?.name === 'AbortError') return;
      if (!silent) {
        state.preview = null;
        state.previewError = err.message || 'Failed to load live recipe preview.';
      }
    } finally {
      state.previewInFlight = false;
      if (!state.destroyed) {
        state.previewLoading = false;
        updateConsoleLiveSections();
      }
    }
  }

  async function loadExecutions() {
    state.execLoading = true;
    if (state.activeTab === 'executions') updateExecutionsTableSlot();
    try {
      const data = await apiJson('/executions', {
        params: {
          templateId: state.execFilterTemplateId,
          status: state.execFilterStatus,
          direction: state.execFilterDirection,
          page: state.execPage,
          limit: state.execLimit,
        },
      });
      if (state.destroyed) return;
      state.execData = {
        items: Array.isArray(data.items) ? data.items : [],
        total: Number(data.total || 0),
        page: Number(data.page || state.execPage),
        limit: Number(data.limit || state.execLimit),
      };
    } catch (err) {
      if (state.destroyed || err?.name === 'AbortError') return;
      setError(err.message || 'Failed to load execution history.');
    } finally {
      if (!state.destroyed) {
        state.execLoading = false;
        if (state.activeTab === 'executions') updateExecutionsTableSlot();
      }
    }
  }

  async function refreshAll({ preserveTab = true, silent = false } = {}) {
    try {
      const [sumRes, tagsRes, tplRes, recRes] = await Promise.all([
        apiJson('/summary'),
        apiJson('/tags'),
        apiJson('/templates'),
        apiJson('/recipes'),
      ]);
      if (state.destroyed) return;
      state.summary = sumRes;
      state.tagsCtx = {
        writableTags: Array.isArray(tagsRes.writableTags) ? tagsRes.writableTags : [],
        allTags: Array.isArray(tagsRes.allTags) ? tagsRes.allTags : [],
        connectedDevices: Array.isArray(tagsRes.connectedDevices) ? tagsRes.connectedDevices : [],
        entitlementsEnforced: Boolean(tagsRes.entitlementsEnforced),
      };
      state.templates = Array.isArray(tplRes.templates) ? tplRes.templates : [];
      state.recipes = Array.isArray(recRes.recipes) ? recRes.recipes : [];
      state.loadingInitial = false;
      ensureConsoleSelection();
      if (preserveTab) renderActiveTab();

      if (state.activeTab === 'console' && state.selectedRecipeId) {
        await loadPreview({ silent });
      } else if (state.activeTab === 'executions') {
        await loadExecutions();
      }
    } catch (err) {
      if (state.destroyed || err?.name === 'AbortError') return;
      state.loadingInitial = false;
      if (!silent) setError(err.message || 'Failed to load Recipes module data.');
      renderActiveTab();
    }
  }

  // ==================== MODAL OPENERS & ACTIONS ====================

  function createBlankParamRow() {
    const firstTag = (state.tagsCtx.writableTags || [])[0] || null;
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
      const tid = templateId || state.recFilterTemplateId || state.selectedTemplateId || state.templates[0]?.id || '';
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
    const m = state.modal;
    if (!m || m.type !== 'edit-template' || state.busy) return;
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

    state.busy = true;
    m.error = '';
    renderModal();
    try {
      const res = m.mode === 'edit'
        ? await apiJson(`/templates/${encodeURIComponent(m.templateId)}`, { method: 'PUT', body: payload })
        : await apiJson('/templates', { method: 'POST', body: payload });
      if (state.destroyed) return;
      state.selectedTemplateId = res.template?.id || state.selectedTemplateId;
      closeModal();
      setNotice(`${m.mode === 'edit' ? 'Updated' : 'Created'} recipe template "${res.template?.name || payload.name}".`);
      toast(`Template "${res.template?.name || payload.name}" saved.`);
      await refreshAll();
    } catch (err) {
      if (state.destroyed) return;
      m.error = err.message || 'Failed to save template.';
      renderModal();
    } finally {
      state.busy = false;
      if (!state.destroyed && state.modal) renderModal();
    }
  }

  async function saveRecipeFromModal() {
    const m = state.modal;
    if (!m || m.type !== 'edit-recipe' || state.busy) return;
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

    state.busy = true;
    m.error = '';
    renderModal();
    try {
      const res = m.mode === 'edit'
        ? await apiJson(`/recipes/${encodeURIComponent(m.recipeId)}`, { method: 'PUT', body: payload })
        : await apiJson('/recipes', { method: 'POST', body: payload });
      if (state.destroyed) return;
      if (res.recipe?.id) {
        state.selectedTemplateId = res.recipe.templateId;
        state.selectedRecipeId = res.recipe.id;
      }
      closeModal();
      setNotice(`${m.mode === 'edit' ? 'Updated' : 'Created'} DRAFT recipe "${res.recipe?.name || payload.name}" v${res.recipe?.version ?? 1}.`);
      toast(`Recipe "${res.recipe?.name || payload.name}" saved.`);
      await refreshAll();
    } catch (err) {
      if (state.destroyed) return;
      m.error = err.message || 'Failed to save recipe.';
      renderModal();
    } finally {
      state.busy = false;
      if (!state.destroyed && state.modal) renderModal();
    }
  }

  async function executeDownloadFromModal() {
    const m = state.modal;
    if (!m || m.type !== 'confirm-download' || state.busy) return;
    state.busy = true;
    m.error = '';
    renderModal();
    try {
      const res = await apiJson(`/recipes/${encodeURIComponent(m.recipe.id)}/download`, {
        method: 'POST',
        body: { batchCode: String(m.batchCode || '').trim() },
      });
      if (state.destroyed) return;
      state.lastExecutionResult = {
        execution: res.execution,
        activeUpdated: Boolean(res.activeUpdated),
        blocked: false,
        message: res.activeUpdated
          ? 'All setpoint writes succeeded and readback verification passed. Active PLC recipe updated.'
          : 'Download completed with verification or write issues. Inspect individual step results below.',
      };
      closeModal();
      toast(`Recipe download ${res.execution?.status || 'completed'}.`);
      await refreshAll();
    } catch (err) {
      if (state.destroyed) return;
      const structuredBlockers = Array.isArray(err?.data?.blockers) ? err.data.blockers : [];
      if (err?.data?.execution || structuredBlockers.length > 0) {
        state.lastExecutionResult = {
          execution: err.data.execution || null,
          blockers: structuredBlockers,
          activeUpdated: false,
          blocked: true,
          message: err.message || 'Recipe download was blocked by safety interlocks.',
        };
        closeModal();
        setError(err.message || 'Recipe download blocked.');
        updateConsoleLiveSections();
        await refreshAll({ silent: true });
      } else {
        m.error = err.message || 'PLC download failed.';
        renderModal();
      }
    } finally {
      state.busy = false;
      if (!state.destroyed && state.modal) renderModal();
    }
  }

  async function executeUploadFromModal() {
    const m = state.modal;
    if (!m || m.type !== 'upload-plc' || state.busy) return;
    const f = m.form;
    state.busy = true;
    m.error = '';
    renderModal();
    try {
      const res = await apiJson(`/templates/${encodeURIComponent(m.template.id)}/upload`, {
        method: 'POST',
        body: {
          name: String(f.name || '').trim(),
          code: String(f.code || '').trim(),
          batchCode: String(f.batchCode || '').trim(),
          notes: String(f.notes || '').trim(),
        },
      });
      if (state.destroyed) return;
      if (res.recipe?.id) {
        state.selectedTemplateId = res.recipe.templateId;
        state.selectedRecipeId = res.recipe.id;
      }
      state.lastExecutionResult = res.execution
        ? {
            execution: res.execution,
            activeUpdated: false,
            blocked: false,
            message: `Uploaded live PLC values into new DRAFT recipe "${res.recipe?.name || ''}" v${res.recipe?.version ?? 1}.`,
          }
        : null;
      closeModal();
      setNotice(`Uploaded PLC setpoints into new DRAFT recipe "${res.recipe?.name || ''}" v${res.recipe?.version ?? 1}.`);
      toast(`Uploaded PLC recipe "${res.recipe?.name || ''}".`);
      await refreshAll();
    } catch (err) {
      if (state.destroyed) return;
      m.error = err.message || 'Failed to upload setpoints from PLC.';
      renderModal();
    } finally {
      state.busy = false;
      if (!state.destroyed && state.modal) renderModal();
    }
  }

  async function executeCloneFromModal() {
    const m = state.modal;
    if (!m || m.type !== 'clone-recipe' || state.busy) return;
    const f = m.form;
    state.busy = true;
    m.error = '';
    renderModal();
    try {
      const res = await apiJson(`/recipes/${encodeURIComponent(m.sourceRecipe.id)}/clone`, {
        method: 'POST',
        body: {
          name: String(f.name || '').trim(),
          code: String(f.code || '').trim(),
          notes: String(f.notes || '').trim(),
        },
      });
      if (state.destroyed) return;
      closeModal();
      setNotice(`Cloned recipe into new DRAFT "${res.recipe?.name || ''}" v${res.recipe?.version ?? ''}.`);
      toast(`Cloned "${res.recipe?.name || ''}" v${res.recipe?.version ?? ''}.`);
      await refreshAll();
    } catch (err) {
      if (state.destroyed) return;
      m.error = err.message || 'Failed to clone recipe.';
      renderModal();
    } finally {
      state.busy = false;
      if (!state.destroyed && state.modal) renderModal();
    }
  }

  async function executeImportFromModal() {
    const m = state.modal;
    if (!m || m.type !== 'import-recipe' || state.busy) return;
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
    delete parsed.projectId;
    if (!parsed.templateId && !parsed.templateName && m.form.fallbackTemplateId) {
      parsed.templateId = m.form.fallbackTemplateId;
    }

    state.busy = true;
    m.error = '';
    renderModal();
    try {
      const res = await apiJson('/recipes/import', { method: 'POST', body: parsed });
      if (state.destroyed) return;
      closeModal();
      setNotice(`Imported DRAFT recipe "${res.recipe?.name || ''}" v${res.recipe?.version ?? 1}.`);
      toast(`Imported recipe "${res.recipe?.name || ''}".`);
      await refreshAll();
    } catch (err) {
      if (state.destroyed) return;
      m.error = err.message || 'Failed to import recipe JSON.';
      renderModal();
    } finally {
      state.busy = false;
      if (!state.destroyed && state.modal) renderModal();
    }
  }

  async function executeConfirmModalAction() {
    const m = state.modal;
    if (!m || m.type !== 'confirm-action' || state.busy) return;
    state.busy = true;
    m.error = '';
    renderModal();
    try {
      if (m.action === 'approve-recipe') {
        const res = await apiJson(`/recipes/${encodeURIComponent(m.targetId)}/approve`, { method: 'POST', body: {} });
        closeModal();
        setNotice(`Approved recipe "${res.recipe?.name || ''}" v${res.recipe?.version ?? ''}.`);
        toast('Recipe approved.');
      } else if (m.action === 'archive-recipe') {
        const res = await apiJson(`/recipes/${encodeURIComponent(m.targetId)}/archive`, { method: 'POST', body: {} });
        closeModal();
        setNotice(`Archived recipe "${res.recipe?.name || ''}" v${res.recipe?.version ?? ''}.`);
        toast('Recipe archived.');
      } else if (m.action === 'delete-recipe') {
        await apiJson(`/recipes/${encodeURIComponent(m.targetId)}`, { method: 'DELETE' });
        if (state.selectedRecipeId === m.targetId) state.selectedRecipeId = '';
        closeModal();
        setNotice('Recipe deleted.');
        toast('Recipe deleted.');
      } else if (m.action === 'delete-template') {
        await apiJson(`/templates/${encodeURIComponent(m.targetId)}`, { method: 'DELETE' });
        if (state.selectedTemplateId === m.targetId) {
          state.selectedTemplateId = '';
          state.selectedRecipeId = '';
        }
        closeModal();
        setNotice('Recipe template deleted.');
        toast('Template deleted.');
      }
      if (!state.destroyed) await refreshAll();
    } catch (err) {
      if (state.destroyed) return;
      m.error = err.message || 'Action failed.';
      renderModal();
    } finally {
      state.busy = false;
      if (!state.destroyed && state.modal) renderModal();
    }
  }

  async function exportRecipeJsonAction(recipeId) {
    try {
      const exported = await apiJson(`/recipes/${encodeURIComponent(recipeId)}/export`);
      if (state.destroyed) return;
      const slug = slugifyKey(exported?.recipe?.name || 'recipe');
      const ver = exported?.recipe?.version ?? 1;
      const blob = new Blob([JSON.stringify(exported, null, 2)], { type: 'application/json;charset=utf-8' });
      triggerBlobDownload(blob, `${slug}-v${ver}.json`);
      toast(`Exported "${exported?.recipe?.name || 'recipe'}" JSON.`);
    } catch (err) {
      if (!state.destroyed) setError(err.message || 'Failed to export recipe JSON.');
    }
  }

  async function inspectExecutionAction(executionId) {
    openModal({ type: 'inspect-execution', execution: null, loading: true, error: '' });
    try {
      const res = await apiJson(`/executions/${encodeURIComponent(executionId)}`);
      if (state.destroyed || state.modal?.type !== 'inspect-execution') return;
      state.modal.execution = res.execution;
      state.modal.loading = false;
      renderModal();
    } catch (err) {
      if (state.destroyed || state.modal?.type !== 'inspect-execution') return;
      state.modal.loading = false;
      state.modal.error = err.message || 'Failed to load execution steps.';
      renderModal();
    }
  }

  async function exportExecutionsAction(format) {
    const subPath = format === 'html' ? '/executions/export.html' : '/executions/export.csv';
    const url = buildUrl(subPath, {
      templateId: state.execFilterTemplateId,
      status: state.execFilterStatus,
      direction: state.execFilterDirection,
    });
    try {
      const res = await fetch(url, {
        method: 'GET',
        credentials: 'same-origin',
        headers: buildHeaders(),
        signal: state.abortController.signal,
      });
      if (!res.ok) {
        let msg = `Export failed (HTTP ${res.status})`;
        try {
          const j = await res.json();
          if (j?.error) msg = j.error;
        } catch { /* ignore */ }
        throw new Error(msg);
      }
      const text = await res.text();
      if (state.destroyed) return;
      const slug = slugifyKey(state.projectId || 'project');
      if (format === 'html') {
        const blob = new Blob([text], { type: 'text/html;charset=utf-8' });
        let blobUrl = '';
        try {
          blobUrl = URL.createObjectURL(blob);
          window.open(blobUrl, '_blank', 'noopener');
          setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
        } catch {
          if (blobUrl) URL.revokeObjectURL(blobUrl);
          triggerBlobDownload(blob, `recipe-audit-report-${slug}.html`);
        }
        toast('Generated HTML batch audit report.');
      } else {
        const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
        triggerBlobDownload(blob, `recipe-executions-${slug}.csv`);
        toast('Downloaded recipe executions CSV.');
      }
    } catch (err) {
      if (!state.destroyed && err?.name !== 'AbortError') {
        setError(err.message || 'Export failed.');
      }
    }
  }

  // ==================== DELEGATED EVENT LISTENERS ====================

  pane.addEventListener('click', (e) => {
    const target = e.target;
    if (!target || !(target instanceof Element)) return;

    // Close modal if clicking directly on scrim backdrop
    if (target.hasAttribute('data-rec-scrim')) {
      if (!state.busy) closeModal();
      return;
    }

    const tabBtn = target.closest('[data-rec-tab], [data-rec-tab-jump]');
    if (tabBtn) {
      const nextTab = tabBtn.getAttribute('data-rec-tab') || tabBtn.getAttribute('data-rec-tab-jump');
      if (nextTab && nextTab !== state.activeTab) {
        state.activeTab = nextTab;
        renderActiveTab();
        if (nextTab === 'console' && state.selectedRecipeId) {
          void loadPreview({ silent: false });
        } else if (nextTab === 'executions') {
          void loadExecutions();
        }
      }
      return;
    }

    const actBtn = target.closest('[data-rec-action]');
    if (!actBtn || actBtn.hasAttribute('disabled')) return;
    const action = actBtn.getAttribute('data-rec-action');
    const id = actBtn.getAttribute('data-rec-id') || '';

    switch (action) {
      case 'refresh':
        void refreshAll();
        break;
      case 'open-comm':
        openCommAndTags(ctx);
        break;
      case 'clear-feedback':
        state.error = '';
        state.notice = '';
        renderFeedback();
        break;
      case 'dismiss-exec-banner':
        state.lastExecutionResult = null;
        updateConsoleLiveSections();
        break;
      case 'refresh-preview':
        void loadPreview({ silent: false });
        break;
      case 'close-modal':
        if (!state.busy) closeModal();
        break;
      case 'open-download-modal': {
        if (!canOperate) return;
        const recipe = getRecipeById(state.selectedRecipeId);
        const template = getTemplateById(state.selectedTemplateId);
        if (!recipe || !template) return;
        openModal({
          type: 'confirm-download',
          recipe,
          template,
          batchCode: state.batchCode,
          preview: state.preview,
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
        const template = getTemplateById(state.selectedTemplateId);
        if (!template) return;
        openModal({
          type: 'upload-plc',
          template,
          form: { name: '', code: '', batchCode: state.batchCode || '', notes: '' },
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
        state.selectedTemplateId = id;
        state.selectedRecipeId = '';
        state.activeTab = 'console';
        ensureConsoleSelection();
        renderActiveTab();
        void loadPreview({ silent: false });
        break;
      }
      case 'tpl-add-param': {
        if (!canEngineer) return;
        if (state.modal?.type === 'edit-template') {
          state.modal.form.parameters.push(createBlankParamRow());
          renderModal();
        }
        break;
      }
      case 'tpl-remove-param': {
        if (!canEngineer) return;
        const idx = Number(actBtn.getAttribute('data-rec-idx'));
        if (state.modal?.type === 'edit-template' && state.modal.form.parameters.length > 1) {
          state.modal.form.parameters.splice(idx, 1);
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
        const tid = actBtn.getAttribute('data-rec-tpl-id') || '';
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
        if (state.modal?.type === 'edit-recipe') {
          const tpl = getTemplateById(state.modal.templateId);
          state.modal.form.values = buildDefaultRecipeValuesMap(tpl);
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
        void exportRecipeJsonAction(id);
        break;
      case 'import-recipe':
        if (!canEngineer) return;
        openModal({
          type: 'import-recipe',
          form: { rawJson: '', fallbackTemplateId: state.recFilterTemplateId || state.selectedTemplateId || '' },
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
        state.selectedTemplateId = r.templateId;
        state.selectedRecipeId = r.id;
        state.activeTab = 'console';
        renderActiveTab();
        void loadPreview({ silent: false });
        break;
      }
      case 'inspect-execution':
        if (id) void inspectExecutionAction(id);
        break;
      case 'export-exec-csv':
        void exportExecutionsAction('csv');
        break;
      case 'export-exec-html':
        void exportExecutionsAction('html');
        break;
      case 'exec-prev':
        if (!state.execLoading && state.execPage > 1) {
          state.execPage -= 1;
          void loadExecutions();
        }
        break;
      case 'exec-next': {
        const totalRecords = Number(state.execData?.total ?? state.executionsTotal ?? 0);
        const totalPages = Math.max(1, Math.ceil(totalRecords / Math.max(1, state.execLimit)));
        if (!state.execLoading && state.execPage < totalPages) {
          state.execPage += 1;
          void loadExecutions();
        }
        break;
      }
      default:
        break;
    }
  }, { signal: state.abortController.signal });

  pane.addEventListener('change', (e) => {
    const el = e.target;
    if (!el || !(el instanceof Element)) return;

    // Console selects
    if (el.hasAttribute('data-rec-console-template')) {
      state.selectedTemplateId = el.value;
      state.selectedRecipeId = '';
      state.preview = null;
      state.lastExecutionResult = null;
      ensureConsoleSelection();
      renderConsoleTab();
      void loadPreview({ silent: false });
      return;
    }
    if (el.hasAttribute('data-rec-console-recipe')) {
      state.selectedRecipeId = el.value;
      state.preview = null;
      state.lastExecutionResult = null;
      renderConsoleTab();
      void loadPreview({ silent: false });
      return;
    }

    // Tab filters
    const filterKey = el.getAttribute('data-rec-filter');
    if (filterKey) {
      if (filterKey === 'rec-template') {
        state.recFilterTemplateId = el.value;
        updateRecipesTableSlot();
      } else if (filterKey === 'rec-status') {
        state.recFilterStatus = el.value;
        updateRecipesTableSlot();
      } else if (filterKey === 'exec-template') {
        state.execFilterTemplateId = el.value;
        state.execPage = 1;
        void loadExecutions();
      } else if (filterKey === 'exec-status') {
        state.execFilterStatus = el.value;
        state.execPage = 1;
        void loadExecutions();
      } else if (filterKey === 'exec-direction') {
        state.execFilterDirection = el.value;
        state.execPage = 1;
        void loadExecutions();
      }
      return;
    }

    // Modal fields
    if (!state.modal) return;

    if (el.hasAttribute('data-rec-import-file') && state.modal.type === 'import-recipe') {
      const file = el.files?.[0];
      if (!file) return;
      file.text().then((txt) => {
        if (state.destroyed || state.modal?.type !== 'import-recipe') return;
        state.modal.form.rawJson = txt;
        state.modal.error = '';
        renderModal();
      }).catch(() => {
        if (state.modal?.type === 'import-recipe') {
          state.modal.error = 'Failed to read selected JSON file.';
          renderModal();
        }
      });
      return;
    }

    if (el.hasAttribute('data-rec-recipe-tpl') && state.modal.type === 'edit-recipe') {
      state.modal.templateId = el.value;
      const tpl = getTemplateById(el.value);
      state.modal.form.values = buildDefaultRecipeValuesMap(tpl);
      renderModal();
      return;
    }

    if (el.hasAttribute('data-rec-mcheck') && state.modal.form) {
      const key = el.getAttribute('data-rec-mcheck');
      state.modal.form[key] = Boolean(el.checked);
      return;
    }

    if (el.hasAttribute('data-rec-mfield') && state.modal.form) {
      const key = el.getAttribute('data-rec-mfield');
      state.modal.form[key] = el.value;
      return;
    }

    if (el.hasAttribute('data-rec-pval') && state.modal.type === 'edit-recipe') {
      const pKey = el.getAttribute('data-rec-pval');
      state.modal.form.values[pKey] = el.value;
      return;
    }

    if (el.hasAttribute('data-rec-tparam-idx') && state.modal.type === 'edit-template') {
      const idx = Number(el.getAttribute('data-rec-tparam-idx'));
      const key = el.getAttribute('data-rec-tparam-key');
      const row = state.modal.form.parameters[idx];
      if (!row || !key) return;
      row[key] = el.value;

      if (key === 'tagName') {
        const meta = (state.tagsCtx.writableTags || []).find((t) => t.tag === el.value);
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
        }
        renderModal();
      }
    }
  }, { signal: state.abortController.signal });

  pane.addEventListener('input', (e) => {
    const el = e.target;
    if (!el || !(el instanceof Element)) return;

    if (el.hasAttribute('data-rec-console-batch')) {
      state.batchCode = el.value;
      return;
    }

    if (el.getAttribute('data-rec-filter') === 'rec-search') {
      state.recFilterSearch = el.value;
      if (state.searchTimer) clearTimeout(state.searchTimer);
      state.searchTimer = setTimeout(() => {
        state.searchTimer = null;
        if (!state.destroyed && state.activeTab === 'recipes') {
          updateRecipesTableSlot();
        }
      }, 120);
      return;
    }

    if (!state.modal) return;

    if (el.hasAttribute('data-rec-mfield') && state.modal.form) {
      const key = el.getAttribute('data-rec-mfield');
      state.modal.form[key] = el.value;
      return;
    }

    if (el.hasAttribute('data-rec-pval') && state.modal.type === 'edit-recipe') {
      const pKey = el.getAttribute('data-rec-pval');
      state.modal.form.values[pKey] = el.value;
      return;
    }

    if (el.hasAttribute('data-rec-tparam-idx') && state.modal.type === 'edit-template') {
      const idx = Number(el.getAttribute('data-rec-tparam-idx'));
      const key = el.getAttribute('data-rec-tparam-key');
      const row = state.modal.form.parameters[idx];
      if (row && key) row[key] = el.value;
    }
  }, { signal: state.abortController.signal });

  if (typeof document !== 'undefined') {
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && state.modalOpen && !state.busy) {
        closeModal();
      }
    }, { signal: state.abortController.signal });
  }

  // Silent live refresh every 4s on Console tab when no modal is open and not busy
  state.pollTimer = setInterval(() => {
    if (
      state.destroyed ||
      state.busy ||
      state.modalOpen ||
      state.activeTab !== 'console' ||
      !state.selectedRecipeId
    ) {
      return;
    }
    void loadPreview({ silent: true });
  }, LIVE_POLL_MS);

  await refreshAll();
}
