// PURE Presentation & View-State Layer for P4 Live Role Management.
// Imports ONLY from ../contracts/hostBridge.js and ./api.js.
// Zero business logic, zero store imports, zero sibling module imports, zero raw HTTP calls.

import {
  bindProjectSelector,
  buildProjectBannerHtml,
  ensureP4LiveShellStyles,
  escHtml,
  fetchLiveProjects,
  formatDateTime,
  resolveActiveProject,
} from '../contracts/hostBridge.js';

import {
  createRole,
  deleteRole,
  fetchRoles,
  updateRole,
} from './api.js';

import { winccIcon } from '/js/wincc-icons.js';

/** @type {WeakMap<HTMLElement, any>} */
const paneSessions = new WeakMap();

const AUTH_REQUIRED_MSG = 'Admin Privileges Required — Sign in as an Admin to manage roles and users.';
const ROLE_NAME_MIN_LEN = 2;
const ROLE_NAME_MAX_LEN = 64;
const ROLE_DESC_MAX_LEN_PROJECT = 400;
const ROLE_DESC_MAX_LEN_BUILDER = 500;

function getRoleDescMaxLen(scope) {
  return scope === 'builder' ? ROLE_DESC_MAX_LEN_BUILDER : ROLE_DESC_MAX_LEN_PROJECT;
}

function isAbortError(err) {
  return err?.name === 'AbortError' || String(err?.message || '').toLowerCase().includes('abort');
}

function isAuthDenied(err) {
  const status = Number(err?.status || 0);
  return status === 401 || status === 403;
}

function fmtTimestamp(raw) {
  if (raw === null || raw === undefined || raw === '') return '—';
  if (typeof raw === 'number') return formatDateTime(raw);
  const parsed = Date.parse(String(raw));
  if (Number.isFinite(parsed) && parsed > 0) return formatDateTime(parsed);
  return String(raw);
}

function normalizeRoleItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const isAdmin = Boolean(raw.is_admin === true || raw.is_admin === 1 || raw.isAdmin === true);
  const seeded = Boolean(raw.seeded === true || raw.seeded === 1);
  return {
    id: String(raw.id || ''),
    name: String(raw.name || ''),
    description: String(raw.description || ''),
    is_admin: isAdmin,
    seeded,
    isProtected: isAdmin || seeded,
    userCount: Number(raw.userCount ?? raw.user_count ?? 0) || 0,
    created_at: String(raw.created_at ?? raw.createdAt ?? ''),
    updated_at: String(raw.updated_at ?? raw.updatedAt ?? ''),
  };
}

function ensureRoleMgmtStyles(rootDoc = document) {
  if (!rootDoc?.head || rootDoc.head.querySelector('style[data-p4-role-mgmt]')) return;
  const style = rootDoc.createElement('style');
  style.setAttribute('data-p4-role-mgmt', '1');
  style.textContent = `
    .p4rm-root {
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-width: 0;
      padding-bottom: 12px;
      font-family: var(--font-sans, "Segoe UI", Tahoma, Arial, sans-serif);
      font-size: 11.5px;
      color: #1b222c;
    }
    .p4rm-header-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .p4rm-form { display: flex; flex-direction: column; gap: 9px; }
    .p4rm-field { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
    .p4rm-field-label {
      display: flex; align-items: center; justify-content: space-between; gap: 6px;
      font-size: 10.5px; font-weight: 700; text-transform: uppercase;
      letter-spacing: 0.04em; color: #364252;
    }
    .p4rm-field-hint {
      font-size: 10px; color: #596678; font-weight: 400;
      text-transform: none; letter-spacing: 0;
      font-family: var(--font-mono, Consolas, "Courier New", monospace);
    }
    .p4rm-form-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; padding-top: 2px; }
    .p4rm-row-actions { display: inline-flex; align-items: center; gap: 4px; flex-wrap: wrap; justify-content: flex-end; }
    .p4rm-name-cell { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
    .p4rm-name-text { font-weight: 600; color: #1b222c; }
    .p4rm-desc-text { color: #364252; max-width: 340px; word-break: break-word; }
    .p4rm-banner-row {
      display: flex; align-items: center; justify-content: space-between;
      gap: 8px; flex-wrap: wrap;
    }
    .p4rm-banner-msg {
      display: inline-flex; align-items: center; gap: 6px; min-width: 0;
    }
    .p4rm-table tbody tr { cursor: default; }
    .p4rm-table tbody tr.selected { background: var(--tia-sel-bg, #cde1f8); color: #0f294a; }
    .p4rm-kv-box {
      margin-top: 10px;
      margin-bottom: 0;
      border: 1px solid var(--tia-border-light, #c8d0dc);
      background: var(--tia-panel, #f4f6f9);
      border-radius: 1px;
    }
  `;
  rootDoc.head.appendChild(style);
}

function buildStandaloneBannerHtml(projectName, projectId) {
  return `
    <div class="p4-live-divider-bar tia-subbar">
      <div class="p4-live-divider-left">
        ${winccIcon('project', 14)}
        <span class="chip ok">STANDALONE PROJECT RBAC</span>
        <strong class="p4-live-divider-title">${escHtml(projectName || projectId || 'Active Project')}</strong>
        <span class="p4-live-divider-sub">Per-Project SQLite Access Control · Scope Locked</span>
      </div>
      <div class="p4-live-divider-right">
        <span class="chip">PROJECT SCOPE</span>
      </div>
    </div>`;
}

function buildBuilderScopeBannerHtml() {
  return `
    <div class="p4-live-divider-bar tia-subbar">
      <div class="p4-live-divider-left">
        ${winccIcon('feature-rbac', 14)}
        <span class="chip cyan">MAIN SYSTEM BUILDER RBAC</span>
        <strong class="p4-live-divider-title">System Builder Roles &amp; Governance</strong>
        <span class="p4-live-divider-sub">Global Builder SQLite Store · Independent of Per-Project RBAC</span>
      </div>
      <div class="p4-live-divider-right">
        <span class="chip cyan">BUILDER SCOPE</span>
      </div>
    </div>`;
}

function renderRolesTableMarkup(state) {
  if (state.loading && state.roles.length === 0) {
    return `<div class="p4-live-empty">Loading configured roles…</div>`;
  }

  if (state.scope === 'project' && !state.projectId) {
    return `<div class="p4-live-empty">Select an active SCADA project above to manage its Project RBAC roles, or switch to <strong>Main System Builder RBAC</strong>.</div>`;
  }

  if (state.authError) {
    return `<div class="p4-live-empty">Sign in with an Administrator account to view and manage roles.</div>`;
  }

  const q = state.searchQuery.trim().toLowerCase();
  const filtered = q
    ? state.roles.filter((r) =>
      r.name.toLowerCase().includes(q) || r.description.toLowerCase().includes(q))
    : state.roles;

  if (filtered.length === 0) {
    return `<div class="p4-live-empty">${q ? 'No roles match your filter.' : 'No roles configured in this scope yet.'}</div>`;
  }

  const isViewer = state.role === 'viewer';
  const rowsHtml = filtered.map((r) => {
    const isEditing = state.editingRoleId === r.id;
    const isConfirming = state.confirmDeleteId === r.id;
    const badges = [];
    if (r.is_admin) badges.push('<span class="chip crit">ADMIN</span>');
    if (r.seeded) badges.push('<span class="chip cyan">SYSTEM</span>');

    let actionsHtml;
    if (r.isProtected) {
      actionsHtml = `<span class="chip">${winccIcon('lock', 11)} Protected</span>`;
    } else if (isConfirming) {
      actionsHtml = `
        <div class="p4rm-row-actions">
          <span style="font-size:10px;color:#c42b2b;font-weight:700;">Delete?</span>
          <button type="button" class="btn tia-btn sm crit danger" data-action="confirm-delete" data-role-id="${escHtml(r.id)}" ${isViewer || state.saving ? 'disabled' : ''}>${winccIcon('check', 11)} <span>Confirm</span></button>
          <button type="button" class="btn tia-btn sm" data-action="cancel-delete" ${state.saving ? 'disabled' : ''}>${winccIcon('close', 11)} <span>Cancel</span></button>
        </div>`;
    } else {
      const delDisabled = isViewer || state.saving;
      const delTitle = isViewer
        ? 'Viewer role cannot delete roles'
        : (r.userCount > 0 ? 'Reassign users before deleting this role' : 'Delete role');
      actionsHtml = `
        <div class="p4rm-row-actions">
          <button type="button" class="btn tia-btn sm ${isEditing ? 'primary' : ''}" data-action="edit-role" data-role-id="${escHtml(r.id)}" ${isViewer || state.saving ? 'disabled' : ''} title="${isViewer ? 'Viewer role cannot edit roles' : 'Edit role'}">${winccIcon('edit', 11)} <span>Edit</span></button>
          <button type="button" class="btn tia-btn sm crit danger" data-action="ask-delete" data-role-id="${escHtml(r.id)}" ${delDisabled ? 'disabled' : ''} title="${escHtml(delTitle)}">${winccIcon('delete', 11)} <span>Delete</span></button>
        </div>`;
    }

    return `
      <tr class="${isEditing ? 'selected' : ''}">
        <td>
          <div class="p4rm-name-cell">
            <span class="p4rm-name-text">${escHtml(r.name)}</span>
            ${badges.join('')}
          </div>
        </td>
        <td><div class="p4rm-desc-text">${r.description ? escHtml(r.description) : '<span style="color:#596678;">—</span>'}</div></td>
        <td class="num-col num">${escHtml(String(r.userCount))}</td>
        <td class="num" style="white-space:nowrap;color:#49576a;">${escHtml(fmtTimestamp(r.created_at))}</td>
        <td style="text-align:right;white-space:nowrap;">${actionsHtml}</td>
      </tr>`;
  }).join('');

  return `
    <div class="table-wrap">
      <table class="data-table compact tia-grid p4rm-table">
        <thead>
          <tr>
            <th>Role Name</th>
            <th>Description</th>
            <th class="num-col">Users</th>
            <th>Created</th>
            <th style="text-align:right;">Actions</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>`;
}

function renderAll(pane, state) {
  if (!pane || state.unmounted) return;

  const isViewer = state.role === 'viewer';
  const totalRoles = state.roles.length;
  const adminRoles = state.roles.filter((r) => r.is_admin).length;
  const customRoles = state.roles.filter((r) => !r.isProtected).length;
  const assignedUsers = state.roles.reduce((sum, r) => sum + (Number(r.userCount) || 0), 0);

  const editingRole = state.editingRoleId
    ? state.roles.find((r) => r.id === state.editingRoleId) || null
    : null;

  const projectLabel = state.projectName || state.projectId || 'Select Project';
  const topBannerHtml = state.scope === 'builder'
    ? buildBuilderScopeBannerHtml()
    : (state.isStandalone
      ? buildStandaloneBannerHtml(state.projectName, state.projectId)
      : buildProjectBannerHtml({
        sectionBadge: 'PROJECT RBAC',
        projects: state.projects,
        activeProjectId: state.projectId,
        activeProjectName: state.projectName,
      }));

  const scopeSwitcherHtml = state.isStandalone
    ? ''
    : `
      <div class="seg-group" role="group" aria-label="RBAC Scope Switcher">
        <button type="button" class="seg-btn ${state.scope === 'project' ? 'active' : ''}" data-scope="project" ${state.saving ? 'disabled' : ''}>
          Project RBAC (${escHtml(projectLabel)})
        </button>
        <button type="button" class="seg-btn ${state.scope === 'builder' ? 'active' : ''}" data-scope="builder" ${state.saving ? 'disabled' : ''}>
          Main System Builder RBAC
        </button>
      </div>`;

  const bannerFeedbackHtml = [
    state.authError
      ? `<div class="p4-live-err p4rm-banner-row" role="alert">
          <span class="p4rm-banner-msg">${winccIcon('warning', 14)} <span>${escHtml(AUTH_REQUIRED_MSG)}</span></span>
          <button type="button" class="btn tia-btn sm" data-action="refresh" ${state.loading || state.saving ? 'disabled' : ''}>${winccIcon('refresh', 11)} <span>Retry</span></button>
        </div>`
      : '',
    !state.authError && state.error
      ? `<div class="p4-live-err p4rm-banner-row" role="alert">
          <span class="p4rm-banner-msg">${winccIcon('error', 14)} <span>${escHtml(state.error)}</span></span>
          <button type="button" class="btn tia-btn sm" data-action="dismiss-error">${winccIcon('close', 11)} <span>Dismiss</span></button>
        </div>`
      : '',
    state.notice
      ? `<div class="p4-live-ok p4rm-banner-row" role="status">
          <span class="p4rm-banner-msg">${winccIcon('check', 14)} <span>${escHtml(state.notice)}</span></span>
          <button type="button" class="btn tia-btn sm" data-action="dismiss-notice">${winccIcon('close', 11)} <span>Dismiss</span></button>
        </div>`
      : '',
  ].filter(Boolean).join('');

  const roleDescMaxLen = getRoleDescMaxLen(state.scope);
  const formDisabled = isViewer || state.saving || Boolean(state.authError) || (state.scope === 'project' && !state.projectId);
  const scopeSub = state.scope === 'builder'
    ? 'Manage global roles for Main System Builder authentication and authorization.'
    : `Manage runtime roles for project "${projectLabel}". System & Admin roles are protected.`;

  pane.innerHTML = `
    <div class="p4rm-root p4-live-host">
      ${topBannerHtml}

      <div class="view-header">
        <div>
          <div class="view-title">
            ${winccIcon('feature-rbac', 15)}
            <span>Role Management</span>
            <span class="chip crit">ADMIN ONLY</span>
            ${isViewer ? `<span class="chip warn">${winccIcon('lock', 11)} READ-ONLY</span>` : ''}
          </div>
          <div class="view-sub">${escHtml(scopeSub)}</div>
        </div>
        <div class="p4rm-header-actions">
          ${scopeSwitcherHtml}
          <button type="button" class="btn tia-btn sm" data-action="refresh" ${state.loading || state.saving ? 'disabled' : ''}>
            ${winccIcon('refresh', 12)} <span>${state.loading ? 'Loading…' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      ${bannerFeedbackHtml}

      <div class="grid-4">
        <div class="kpi-card">
          <div class="kpi-label"><span>Total Roles</span></div>
          <div class="kpi-value">${escHtml(String(totalRoles))}</div>
          <div class="kpi-meta">${state.scope === 'builder' ? 'Main System Builder scope' : 'Active project scope'}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>Admin Roles</span><span class="chip crit">SYSTEM</span></div>
          <div class="kpi-value">${escHtml(String(adminRoles))}</div>
          <div class="kpi-meta">Unrestricted · Immutable</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>Custom Roles</span></div>
          <div class="kpi-value">${escHtml(String(customRoles))}</div>
          <div class="kpi-meta">Editable &amp; removable</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>Assigned Users</span></div>
          <div class="kpi-value">${escHtml(String(assignedUsers))}</div>
          <div class="kpi-meta">Accounts bound to roles</div>
        </div>
      </div>

      <div class="grid-2-1">
        <div class="panel tia-fieldset" style="padding:0;">
          <div class="panel-head">
            <span class="pane-title">${winccIcon('properties', 14)} Configured Roles</span>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <input
                type="search"
                class="input tia-input"
                data-role-search
                value="${escHtml(state.searchQuery)}"
                placeholder="Filter roles…"
                aria-label="Filter configured roles"
                style="width:170px;height:22px;font-size:11px;padding:2px 7px;"
              />
              <span class="chip" data-role-count-chip>${escHtml(String(totalRoles))} total</span>
            </div>
          </div>
          <div class="panel-body" style="padding:0;" data-roles-table-host>
            ${renderRolesTableMarkup(state)}
          </div>
        </div>

        <div class="panel tia-fieldset" style="padding:0;">
          <div class="panel-head">
            <span class="pane-title">${winccIcon(editingRole ? 'edit' : 'add', 14)} ${editingRole ? `Edit Role · ${escHtml(editingRole.name)}` : 'Create Role'}</span>
            <span class="chip ${editingRole ? 'warn' : 'cyan'}">${editingRole ? 'EDIT MODE' : 'NEW ROLE'}</span>
          </div>
          <div class="panel-body">
            <form class="p4rm-form" data-role-form novalidate>
              <div class="p4rm-field">
                <label class="p4rm-field-label" for="p4rmRoleName">
                  <span>Role Name *</span>
                  <span class="p4rm-field-hint">${ROLE_NAME_MIN_LEN}–${ROLE_NAME_MAX_LEN} chars</span>
                </label>
                <input
                  id="p4rmRoleName"
                  name="name"
                  type="text"
                  class="input tia-input"
                  required
                  minlength="${ROLE_NAME_MIN_LEN}"
                  maxlength="${ROLE_NAME_MAX_LEN}"
                  value="${escHtml(state.formName)}"
                  placeholder="e.g. Shift Supervisor"
                  autocomplete="off"
                  ${formDisabled ? 'disabled' : ''}
                />
              </div>

              <div class="p4rm-field">
                <label class="p4rm-field-label" for="p4rmRoleDesc">
                  <span>Description</span>
                  <span class="p4rm-field-hint">Optional · Max ${roleDescMaxLen} chars</span>
                </label>
                <textarea
                  id="p4rmRoleDesc"
                  name="description"
                  class="textarea tia-textarea"
                  rows="3"
                  maxlength="${roleDescMaxLen}"
                  placeholder="Define operational responsibilities and access scope…"
                  ${formDisabled ? 'disabled' : ''}
                >${escHtml(state.formDescription)}</textarea>
              </div>

              <div class="p4rm-form-actions">
                <button type="submit" class="btn tia-btn primary" ${formDisabled ? 'disabled' : ''}>
                  ${winccIcon(editingRole ? 'save' : 'add', 12)} <span>${state.saving ? 'Saving…' : (editingRole ? 'Save Changes' : 'Create Role')}</span>
                </button>
                <button type="button" class="btn tia-btn" data-action="cancel-form" ${state.saving ? 'disabled' : ''}>
                  ${winccIcon('close', 11)} <span>Cancel</span>
                </button>
              </div>

              ${isViewer ? '<div class="chip warn" style="white-space:normal;">Viewer role — role creation, editing, and deletion are disabled.</div>' : ''}
            </form>

            <div class="kv-table p4rm-kv-box">
              <div class="kv-item">
                <span class="k">Active Scope</span>
                <span class="v num">${escHtml(state.scope === 'builder' ? 'MAIN BUILDER' : (state.projectId || 'UNSELECTED'))}</span>
              </div>
              <div class="kv-item">
                <span class="k">Protection Policy</span>
                <span class="v">Admin &amp; seeded system roles are read-only</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>`;

  bindEvents(pane, state);
}

function updateTableHostOnly(pane, state) {
  const host = pane.querySelector('[data-roles-table-host]');
  if (!host) return;
  host.innerHTML = renderRolesTableMarkup(state);
  bindTableRowEvents(pane, state);
}

function bindTableRowEvents(pane, state) {
  const host = pane.querySelector('[data-roles-table-host]');
  if (!host) return;

  host.querySelectorAll('[data-action="edit-role"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.role === 'viewer' || state.saving) return;
      const roleId = btn.getAttribute('data-role-id') || '';
      const found = state.roles.find((r) => r.id === roleId);
      if (!found || found.isProtected) return;
      state.editingRoleId = found.id;
      state.formName = found.name;
      state.formDescription = found.description;
      state.confirmDeleteId = null;
      state.error = '';
      state.notice = '';
      renderAll(pane, state);
      pane.querySelector('#p4rmRoleName')?.focus();
    });
  });

  host.querySelectorAll('[data-action="ask-delete"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.role === 'viewer' || state.saving) return;
      state.confirmDeleteId = btn.getAttribute('data-role-id') || null;
      state.error = '';
      updateTableHostOnly(pane, state);
    });
  });

  host.querySelectorAll('[data-action="cancel-delete"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.confirmDeleteId = null;
      updateTableHostOnly(pane, state);
    });
  });

  host.querySelectorAll('[data-action="confirm-delete"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const roleId = btn.getAttribute('data-role-id') || '';
      if (!roleId) return;
      void handleDeleteRole(pane, state, roleId);
    });
  });
}

function bindEvents(pane, state) {
  if (!state.isStandalone && state.scope === 'project') {
    bindProjectSelector(pane, state.projects, (selectedProj) => {
      if (typeof state.ctx?.selectLiveProject === 'function') {
        state.ctx.selectLiveProject(selectedProj);
        return;
      }
      state.projectId = selectedProj?.id || '';
      state.projectName = selectedProj?.name || selectedProj?.id || '';
      resetForm(state);
      void loadRoles(pane, state);
    });
  }

  pane.querySelectorAll('[data-scope]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.isStandalone || state.saving) return;
      const nextScope = btn.getAttribute('data-scope') === 'builder' ? 'builder' : 'project';
      if (nextScope === state.scope) return;
      abortLoad(state);
      abortMutation(state);
      state.saving = false;
      state.scope = nextScope;
      state.roles = [];
      state.authError = false;
      state.error = '';
      state.notice = '';
      resetForm(state);
      void loadRoles(pane, state);
    });
  });

  pane.querySelectorAll('[data-action="refresh"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.saving) return;
      state.notice = '';
      void loadRoles(pane, state);
    });
  });

  pane.querySelector('[data-action="dismiss-error"]')?.addEventListener('click', () => {
    state.error = '';
    renderAll(pane, state);
  });

  pane.querySelector('[data-action="dismiss-notice"]')?.addEventListener('click', () => {
    state.notice = '';
    renderAll(pane, state);
  });

  const searchInput = pane.querySelector('[data-role-search]');
  if (searchInput) {
    searchInput.addEventListener('input', () => {
      state.searchQuery = searchInput.value;
      updateTableHostOnly(pane, state);
    });
  }

  const nameInput = pane.querySelector('#p4rmRoleName');
  if (nameInput) {
    nameInput.addEventListener('input', () => {
      state.formName = nameInput.value;
    });
  }

  const descInput = pane.querySelector('#p4rmRoleDesc');
  if (descInput) {
    descInput.addEventListener('input', () => {
      state.formDescription = descInput.value;
    });
  }

  pane.querySelector('[data-action="cancel-form"]')?.addEventListener('click', () => {
    resetForm(state);
    state.error = '';
    renderAll(pane, state);
  });

  const form = pane.querySelector('[data-role-form]');
  if (form) {
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      void handleSubmitForm(pane, state);
    });
  }

  bindTableRowEvents(pane, state);
}

function resetForm(state) {
  state.editingRoleId = null;
  state.formName = '';
  state.formDescription = '';
  state.confirmDeleteId = null;
}

function abortLoad(state) {
  if (state.loadController) {
    try { state.loadController.abort(); } catch { /* ignore */ }
    state.loadController = null;
  }
}

function abortMutation(state) {
  if (state.mutationController) {
    try { state.mutationController.abort(); } catch { /* ignore */ }
    state.mutationController = null;
  }
}

function createLoadController(state) {
  abortLoad(state);
  const ctrl = new AbortController();
  state.loadController = ctrl;
  if (state.unmounted) ctrl.abort();
  return ctrl;
}

function createMutationController(state) {
  abortMutation(state);
  const ctrl = new AbortController();
  state.mutationController = ctrl;
  if (state.unmounted) ctrl.abort();
  return ctrl;
}

async function loadRoles(pane, state) {
  if (state.unmounted) return;
  if (state.scope === 'project' && !state.projectId) {
    abortLoad(state);
    state.loading = false;
    state.roles = [];
    state.authError = false;
    state.error = '';
    renderAll(pane, state);
    return;
  }

  const ctrl = createLoadController(state);
  const { signal } = ctrl;
  state.loading = true;
  state.error = '';
  renderAll(pane, state);

  try {
    const res = await fetchRoles({
      scope: state.scope,
      projectId: state.projectId,
      signal,
    });
    if (state.unmounted || signal.aborted) return;
    const rawItems = Array.isArray(res?.items) ? res.items : (Array.isArray(res?.roles) ? res.roles : []);
    state.roles = rawItems.map(normalizeRoleItem).filter(Boolean);
    state.authError = false;
    state.error = '';

    if (state.editingRoleId && !state.roles.some((r) => r.id === state.editingRoleId && !r.isProtected)) {
      resetForm(state);
    }
  } catch (err) {
    if (isAbortError(err) || state.unmounted || signal.aborted) return;
    state.roles = [];
    if (isAuthDenied(err)) {
      state.authError = true;
      state.error = '';
    } else {
      state.authError = false;
      state.error = err?.message || 'Failed to load roles.';
    }
  } finally {
    if (state.loadController === ctrl) {
      state.loadController = null;
    }
    if (!state.unmounted && !signal.aborted) {
      state.loading = false;
      renderAll(pane, state);
    }
  }
}

async function handleSubmitForm(pane, state) {
  if (state.unmounted || state.role === 'viewer' || state.saving) return;
  const name = String(state.formName || '').trim();
  const description = String(state.formDescription || '').trim();
  const roleDescMaxLen = getRoleDescMaxLen(state.scope);

  if (!name) {
    state.error = 'Role name is required.';
    renderAll(pane, state);
    pane.querySelector('#p4rmRoleName')?.focus();
    return;
  }
  if (name.length < ROLE_NAME_MIN_LEN) {
    state.error = `Role name must be at least ${ROLE_NAME_MIN_LEN} characters.`;
    renderAll(pane, state);
    pane.querySelector('#p4rmRoleName')?.focus();
    return;
  }
  if (name.length > ROLE_NAME_MAX_LEN) {
    state.error = `Role name must be ${ROLE_NAME_MAX_LEN} characters or fewer.`;
    renderAll(pane, state);
    pane.querySelector('#p4rmRoleName')?.focus();
    return;
  }
  if (description.length > roleDescMaxLen) {
    state.error = `Description must be ${roleDescMaxLen} characters or fewer.`;
    renderAll(pane, state);
    pane.querySelector('#p4rmRoleDesc')?.focus();
    return;
  }
  if (state.scope === 'project' && !state.projectId) {
    state.error = 'Select an active SCADA project first.';
    renderAll(pane, state);
    return;
  }

  const ctrl = createMutationController(state);
  const { signal } = ctrl;
  const isEdit = Boolean(state.editingRoleId);
  state.saving = true;
  state.error = '';
  state.notice = '';
  renderAll(pane, state);

  let succeeded = false;
  try {
    if (isEdit) {
      await updateRole({
        scope: state.scope,
        projectId: state.projectId,
        id: state.editingRoleId,
        name,
        description,
        signal,
      });
    } else {
      await createRole({
        scope: state.scope,
        projectId: state.projectId,
        name,
        description,
        signal,
      });
    }
    if (state.unmounted || signal.aborted) return;
    succeeded = true;
    resetForm(state);
    state.notice = isEdit ? `Role "${name}" updated.` : `Role "${name}" created.`;
  } catch (err) {
    if (isAbortError(err) || state.unmounted || signal.aborted) return;
    if (isAuthDenied(err)) {
      state.authError = true;
      state.error = '';
    } else {
      state.error = err?.message || (isEdit ? 'Failed to update role.' : 'Failed to create role.');
    }
  } finally {
    const isCurrent = state.mutationController === ctrl;
    if (isCurrent) {
      state.mutationController = null;
    }
    if (!state.mutationController) {
      state.saving = false;
    }
    if (!state.unmounted && isCurrent && !succeeded && !signal.aborted) {
      renderAll(pane, state);
    }
  }

  if (succeeded && !state.unmounted && !signal.aborted) {
    await loadRoles(pane, state);
  }
}

async function handleDeleteRole(pane, state, roleId) {
  if (state.unmounted || state.role === 'viewer' || state.saving) return;
  const target = state.roles.find((r) => r.id === roleId);
  if (!target || target.isProtected) return;

  const ctrl = createMutationController(state);
  const { signal } = ctrl;
  state.saving = true;
  state.error = '';
  state.notice = '';
  renderAll(pane, state);

  let succeeded = false;
  try {
    await deleteRole({
      scope: state.scope,
      projectId: state.projectId,
      id: roleId,
      signal,
    });
    if (state.unmounted || signal.aborted) return;
    succeeded = true;
    if (state.editingRoleId === roleId) resetForm(state);
    state.confirmDeleteId = null;
    state.notice = `Role "${target.name}" deleted.`;
  } catch (err) {
    if (isAbortError(err) || state.unmounted || signal.aborted) return;
    state.confirmDeleteId = null;
    if (isAuthDenied(err)) {
      state.authError = true;
      state.error = '';
    } else {
      state.error = err?.message || 'Failed to delete role.';
    }
  } finally {
    const isCurrent = state.mutationController === ctrl;
    if (isCurrent) {
      state.mutationController = null;
    }
    if (!state.mutationController) {
      state.saving = false;
    }
    if (!state.unmounted && isCurrent && !succeeded && !signal.aborted) {
      renderAll(pane, state);
    }
  }

  if (succeeded && !state.unmounted && !signal.aborted) {
    await loadRoles(pane, state);
  }
}

export async function renderModule(pane, ctx = {}) {
  if (!pane) return;
  unmountModule(pane);

  const ownerDoc = pane.ownerDocument || document;
  ensureP4LiveShellStyles(ownerDoc);
  ensureRoleMgmtStyles(ownerDoc);

  const resolved = resolveActiveProject(ctx);
  const isStandalone = ctx?.mode === 'standalone';
  const initialScope = isStandalone
    ? 'project'
    : (ctx?.initialScope === 'builder'
      ? 'builder'
      : (resolved.projectId ? 'project' : 'builder'));

  const controller = new AbortController();
  const state = {
    ctx,
    controller,
    loadController: null,
    mutationController: null,
    timers: new Set(),
    unmounted: false,
    isStandalone,
    scope: initialScope,
    projectId: resolved.projectId,
    projectName: resolved.projectName,
    projects: Array.isArray(ctx?.projects) ? ctx.projects : [],
    role: resolved.role,
    actor: resolved.actor,
    roles: [],
    loading: false,
    saving: false,
    authError: false,
    error: '',
    notice: '',
    searchQuery: '',
    editingRoleId: null,
    formName: '',
    formDescription: '',
    confirmDeleteId: null,
  };

  paneSessions.set(pane, state);

  if (!isStandalone && state.projects.length === 0) {
    try {
      const discovered = await fetchLiveProjects(controller.signal);
      if (state.unmounted || controller.signal.aborted) return;
      state.projects = discovered;
    } catch (err) {
      if (isAbortError(err)) return;
    }
  }

  await loadRoles(pane, state);
}

export function unmountModule(pane) {
  if (!pane) return;
  const state = paneSessions.get(pane);
  if (!state) return;
  state.unmounted = true;
  abortLoad(state);
  abortMutation(state);
  if (state.controller) {
    try { state.controller.abort(); } catch { /* ignore */ }
    state.controller = null;
  }
  if (state.timers) {
    for (const id of state.timers) {
      clearTimeout(id);
      clearInterval(id);
    }
    state.timers.clear();
  }
  paneSessions.delete(pane);
}
