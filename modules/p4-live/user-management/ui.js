// PURE Presentation & View-State Layer for P4 Live User Management.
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
  createUser,
  deleteUser,
  fetchPermissionsCatalog,
  fetchRoles,
  fetchUsers,
  updateUser,
} from './api.js';

import { winccIcon } from '/js/wincc-icons.js';

/** @type {WeakMap<HTMLElement, any>} */
const paneSessions = new WeakMap();

const AUTH_REQUIRED_MSG = 'Admin Privileges Required — Sign in as an Admin to manage roles and users.';
const USERNAME_MIN_LEN_PROJECT = 2;
const USERNAME_MIN_LEN_BUILDER = 3;
const USERNAME_MAX_LEN = 64;
const PASSWORD_MIN_LEN = 10;

function getUsernameMinLen(scope) {
  return scope === 'builder' ? USERNAME_MIN_LEN_BUILDER : USERNAME_MIN_LEN_PROJECT;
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
  return {
    id: String(raw.id || ''),
    name: String(raw.name || ''),
    description: String(raw.description || ''),
    is_admin: isAdmin,
    seeded: Boolean(raw.seeded === true || raw.seeded === 1),
  };
}

function normalizeUserItem(raw, rolesById) {
  if (!raw || typeof raw !== 'object') return null;
  const roleId = String(raw.roleId ?? raw.role_id ?? '');
  const roleObj = rolesById.get(roleId) || null;
  const isAdmin = Boolean(
    raw.is_admin === true
    || raw.is_admin === 1
    || raw.isAdmin === true
    || roleObj?.is_admin === true
  );
  const roleName = String(raw.roleName || raw.role || roleObj?.name || (isAdmin ? 'Admin' : '—'));
  const features = Array.isArray(raw.features) ? raw.features.map((f) => String(f)) : [];
  const devices = Array.isArray(raw.devices) ? raw.devices.map((d) => String(d)) : [];
  const seeded = Boolean(raw.seeded === true || raw.seeded === 1);
  return {
    id: String(raw.id || ''),
    username: String(raw.username || ''),
    roleId,
    roleName,
    is_admin: isAdmin,
    active: raw.active === undefined ? true : Boolean(raw.active === true || raw.active === 1),
    seeded,
    features,
    devices,
    created_at: String(raw.created_at ?? raw.createdAt ?? ''),
    updated_at: String(raw.updated_at ?? raw.updatedAt ?? ''),
  };
}

function normalizeCatalog(raw) {
  const adminOnlyFeatures = Array.isArray(raw?.adminOnlyFeatures)
    ? raw.adminOnlyFeatures.map((id) => String(id))
    : [];
  const adminOnlySet = new Set(adminOnlyFeatures);
  const features = Array.isArray(raw?.features)
    ? raw.features
      .filter((f) => f && typeof f === 'object' && f.id)
      .map((f) => {
        const id = String(f.id);
        return {
          id,
          name: String(f.name || f.label || id),
          adminOnly: Boolean(f.adminOnly) || adminOnlySet.has(id),
        };
      })
    : [];
  const devices = Array.isArray(raw?.devices)
    ? raw.devices
      .filter((d) => d && typeof d === 'object' && d.id)
      .map((d) => ({
        id: String(d.id),
        name: String(d.name || d.id),
        protocol: String(d.protocol || ''),
      }))
    : [];
  return { features, devices, adminOnlyFeatures, adminOnlySet };
}

function ensureUserMgmtStyles(rootDoc = document) {
  if (!rootDoc?.head || rootDoc.head.querySelector('style[data-p4-user-mgmt]')) return;
  const style = rootDoc.createElement('style');
  style.setAttribute('data-p4-user-mgmt', '1');
  style.textContent = `
    .p4um-root {
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-width: 0;
      padding-bottom: 12px;
      font-family: var(--font-sans, "Segoe UI", Tahoma, Arial, sans-serif);
      font-size: 11.5px;
      color: #1b222c;
    }
    .p4um-header-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .p4um-banner-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
    .p4um-banner-msg { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
    .p4um-form { display: flex; flex-direction: column; gap: 9px; }
    .p4um-field { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
    .p4um-field-label {
      display: flex; align-items: center; justify-content: space-between; gap: 6px;
      font-size: 10.5px; font-weight: 700; text-transform: uppercase;
      letter-spacing: 0.04em; color: #364252;
    }
    .p4um-field-hint {
      font-size: 10px; color: #596678; font-weight: 400;
      text-transform: none; letter-spacing: 0;
      font-family: var(--font-mono, Consolas, "Courier New", monospace);
    }
    .p4um-field .tb-select { width: 100%; max-width: 100%; height: 24px; line-height: 18px; }
    .p4um-active-row {
      display: flex; align-items: center; gap: 7px; padding: 5px 8px;
      border: 1px solid var(--tia-border-mid, #a4afbe); border-radius: 1px;
      background: var(--tia-panel, #f4f6f9); font-size: 11px; color: #1b222c; cursor: pointer;
    }
    .p4um-active-row input[type="checkbox"] { accent-color: #3366aa; }
    .p4um-perm-box {
      border: 1px solid var(--tia-border-mid, #a4afbe); border-radius: 1px;
      background: var(--tia-surface, #ffffff); overflow: hidden;
    }
    .p4um-perm-head {
      display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap;
      min-height: 24px;
      padding: 3px 8px;
      background: linear-gradient(180deg, #e8edf4 0%, #dce3ec 100%);
      border-bottom: 1px solid var(--tia-border-mid, #a4afbe);
    }
    .p4um-perm-title {
      display: inline-flex; align-items: center; gap: 5px;
      font-size: 10.5px; font-weight: 700; text-transform: uppercase;
      letter-spacing: 0.04em; color: #1d242e;
    }
    .p4um-perm-body { padding: 7px 8px; display: flex; flex-direction: column; gap: 6px; background: var(--tia-panel, #f4f6f9); }
    .p4um-perm-actions { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
    .p4um-check-grid {
      display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px 6px;
      max-height: 220px; overflow-y: auto; padding-right: 2px;
    }
    @media (max-width: 560px) { .p4um-check-grid { grid-template-columns: minmax(0, 1fr); } }
    .p4um-check-item {
      display: flex; align-items: flex-start; gap: 6px; padding: 4px 6px;
      border: 1px solid var(--tia-border-light, #c8d0dc); border-radius: 1px;
      background: var(--tia-surface, #ffffff); font-size: 11px; color: #1b222c;
      cursor: pointer; min-width: 0; line-height: 1.3;
    }
    .p4um-check-item:hover:not(.disabled) { border-color: #76a3d8; background: #e4eef9; }
    .p4um-check-item.disabled { opacity: 0.65; cursor: not-allowed; background: #edf1f6; }
    .p4um-check-item input[type="checkbox"] {
      margin-top: 2px; flex-shrink: 0; accent-color: #3366aa; cursor: pointer;
    }
    .p4um-check-item.disabled input[type="checkbox"] { cursor: not-allowed; }
    .p4um-check-label { display: flex; flex-direction: column; gap: 1px; min-width: 0; overflow-wrap: anywhere; }
    .p4um-admin-only-tag {
      font-size: 9.5px; color: #596678; font-family: var(--font-mono, Consolas, "Courier New", monospace);
    }
    .p4um-dev-list {
      display: flex; flex-direction: column; gap: 4px;
      max-height: 190px; overflow-y: auto; padding-right: 2px;
    }
    .p4um-dev-item {
      display: flex; align-items: center; justify-content: space-between; gap: 6px;
      padding: 4px 7px; border: 1px solid var(--tia-border-light, #c8d0dc); border-radius: 1px;
      background: var(--tia-surface, #ffffff); font-size: 11px; color: #1b222c; cursor: pointer;
    }
    .p4um-dev-item:hover:not(.disabled) { border-color: #76a3d8; background: #e4eef9; }
    .p4um-dev-item.disabled { opacity: 0.65; cursor: not-allowed; background: #edf1f6; }
    .p4um-dev-left { display: flex; align-items: center; gap: 6px; min-width: 0; }
    .p4um-dev-left input[type="checkbox"] { flex-shrink: 0; accent-color: #3366aa; }
    .p4um-dev-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .p4um-form-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; padding-top: 2px; }
    .p4um-user-cell { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
    .p4um-row-actions { display: inline-flex; align-items: center; gap: 4px; flex-wrap: wrap; justify-content: flex-end; }
    .p4um-table tbody tr { cursor: default; }
    .p4um-table tbody tr.selected { background: var(--tia-sel-bg, #cde1f8); color: #0f294a; }
    .p4um-filter-bar { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; width: 100%; }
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
        <span class="p4-live-divider-sub">Per-Project User Accounts &amp; Device ACL · Scope Locked</span>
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
        ${winccIcon('user', 14)}
        <span class="chip cyan">MAIN SYSTEM BUILDER RBAC</span>
        <strong class="p4-live-divider-title">System Builder Accounts &amp; Feature Permissions</strong>
        <span class="p4-live-divider-sub">Global Builder SQLite Store · Independent of Per-Project RBAC</span>
      </div>
      <div class="p4-live-divider-right">
        <span class="chip cyan">BUILDER SCOPE</span>
      </div>
    </div>`;
}

function getSelectedRole(state) {
  return state.roles.find((r) => r.id === state.formRoleId) || null;
}

function pickDefaultRoleId(roles) {
  if (!Array.isArray(roles) || roles.length === 0) return '';
  const nonAdmin = roles.find((r) => !r.is_admin);
  return (nonAdmin || roles[0]).id;
}

function renderFeatureAccessSectionHtml(state, formDisabled) {
  const selectedRole = getSelectedRole(state);
  const isAdminRole = Boolean(selectedRole?.is_admin);
  const features = state.catalog.features;
  const selectableFeatures = features.filter((f) => !f.adminOnly);
  const selectedCount = isAdminRole
    ? features.length
    : selectableFeatures.filter((f) => state.formFeatures.has(f.id)).length;

  const badgeText = isAdminRole
    ? `ALL (${features.length})`
    : `${selectedCount} / ${selectableFeatures.length}`;

  let innerHtml = '';
  if (features.length === 0) {
    innerHtml = `<div class="p4-live-empty">No feature catalog entries loaded for this scope.</div>`;
  } else if (isAdminRole) {
    const items = features.map((f) => `
      <label class="p4um-check-item disabled">
        <input type="checkbox" checked disabled />
        <span class="p4um-check-label">
          <span>${escHtml(f.name)}</span>
          ${f.adminOnly ? '<span class="p4um-admin-only-tag">(Admin only)</span>' : ''}
        </span>
      </label>`).join('');
    innerHtml = `
      <div class="chip cyan" style="white-space:normal;line-height:1.35;">
        Admin automatically has full access to all current and future features.
      </div>
      <div class="p4um-check-grid">${items}</div>`;
  } else {
    const items = features.map((f) => {
      const disabled = f.adminOnly || formDisabled;
      const checked = !f.adminOnly && state.formFeatures.has(f.id);
      return `
        <label class="p4um-check-item ${disabled ? 'disabled' : ''}">
          <input
            type="checkbox"
            data-feature-id="${escHtml(f.id)}"
            ${checked ? 'checked' : ''}
            ${disabled ? 'disabled' : ''}
          />
          <span class="p4um-check-label">
            <span>${escHtml(f.name)}${f.adminOnly ? ' <span class="p4um-admin-only-tag">(Admin only)</span>' : ''}</span>
          </span>
        </label>`;
    }).join('');
    innerHtml = `
      <div class="p4um-perm-actions">
        <button type="button" class="btn tia-btn sm" data-action="select-all-features" ${formDisabled ? 'disabled' : ''}>${winccIcon('check', 11)} <span>Select all features</span></button>
        <button type="button" class="btn tia-btn sm" data-action="unselect-all-features" ${formDisabled ? 'disabled' : ''}>${winccIcon('close', 11)} <span>Unselect all features</span></button>
      </div>
      <div class="p4um-check-grid">${items}</div>`;
  }

  return `
    <div class="p4um-perm-box">
      <div class="p4um-perm-head">
        <span class="p4um-perm-title">${winccIcon('features', 13)} Feature Access</span>
        <span class="chip ${isAdminRole ? 'ok' : ''}" data-feature-count-chip>${escHtml(badgeText)}</span>
      </div>
      <div class="p4um-perm-body">${innerHtml}</div>
    </div>`;
}

function renderDeviceAccessSectionHtml(state, formDisabled) {
  const devices = state.catalog.devices;
  const showDevices = state.scope === 'project' || devices.length > 0;
  if (!showDevices) return '';

  const selectedRole = getSelectedRole(state);
  const isAdminRole = Boolean(selectedRole?.is_admin);
  const selectedCount = isAdminRole
    ? devices.length
    : devices.filter((d) => state.formDevices.has(d.id)).length;
  const badgeText = isAdminRole ? `ALL (${devices.length})` : `${selectedCount} / ${devices.length}`;

  let innerHtml = '';
  if (isAdminRole) {
    const devRows = devices.length > 0
      ? `<div class="p4um-dev-list">
          ${devices.map((d) => `
            <label class="p4um-dev-item disabled">
              <span class="p4um-dev-left">
                <input type="checkbox" checked disabled />
                <span class="p4um-dev-name">${escHtml(d.name)}</span>
              </span>
              ${d.protocol ? `<span class="chip">${escHtml(d.protocol)}</span>` : ''}
            </label>`).join('')}
        </div>`
      : '';
    innerHtml = `
      <div class="chip cyan" style="white-space:normal;line-height:1.35;">
        Admin automatically has access to all current and future devices.
      </div>
      ${devRows}`;
  } else if (devices.length === 0) {
    innerHtml = `<div class="p4-live-empty">No devices configured in this project yet.</div>`;
  } else {
    const devRows = devices.map((d) => {
      const checked = state.formDevices.has(d.id);
      return `
        <label class="p4um-dev-item ${formDisabled ? 'disabled' : ''}">
          <span class="p4um-dev-left">
            <input
              type="checkbox"
              data-device-id="${escHtml(d.id)}"
              ${checked ? 'checked' : ''}
              ${formDisabled ? 'disabled' : ''}
            />
            <span class="p4um-dev-name" title="${escHtml(d.name)}">${escHtml(d.name)}</span>
          </span>
          ${d.protocol ? `<span class="chip">${escHtml(d.protocol)}</span>` : ''}
        </label>`;
    }).join('');
    innerHtml = `
      <div class="p4um-perm-actions">
        <button type="button" class="btn tia-btn sm" data-action="select-all-devices" ${formDisabled ? 'disabled' : ''}>${winccIcon('check', 11)} <span>Select all devices</span></button>
        <button type="button" class="btn tia-btn sm" data-action="unselect-all-devices" ${formDisabled ? 'disabled' : ''}>${winccIcon('close', 11)} <span>Unselect all devices</span></button>
      </div>
      <div class="p4um-dev-list">${devRows}</div>`;
  }

  return `
    <div class="p4um-perm-box">
      <div class="p4um-perm-head">
        <span class="p4um-perm-title">${winccIcon('devices', 13)} Device Access</span>
        <span class="chip ${isAdminRole ? 'ok' : ''}" data-device-count-chip>${escHtml(badgeText)}</span>
      </div>
      <div class="p4um-perm-body">${innerHtml}</div>
    </div>`;
}

function getFilteredUsers(state) {
  const q = state.searchQuery.trim().toLowerCase();
  return state.users.filter((u) => {
    if (state.filterRoleId && u.roleId !== state.filterRoleId) return false;
    if (state.filterStatus === 'active' && !u.active) return false;
    if (state.filterStatus === 'disabled' && u.active) return false;
    if (q) {
      const hay = `${u.username} ${u.roleName}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderUsersTableMarkup(state) {
  if (state.loading && state.users.length === 0) {
    return `<div class="p4-live-empty">Loading user accounts…</div>`;
  }

  if (state.scope === 'project' && !state.projectId) {
    return `<div class="p4-live-empty">Select an active SCADA project above to manage Project RBAC users, or switch to <strong>Main System Builder RBAC</strong>.</div>`;
  }

  if (state.authError) {
    return `<div class="p4-live-empty">Sign in with an Administrator account to view and manage users.</div>`;
  }

  const filtered = getFilteredUsers(state);
  if (filtered.length === 0) {
    const hasFilters = Boolean(state.searchQuery.trim() || state.filterRoleId || state.filterStatus);
    return `<div class="p4-live-empty">${hasFilters ? 'No user accounts match the current filters.' : 'No user accounts configured in this scope yet.'}</div>`;
  }

  const isViewer = state.role === 'viewer';
  const currentActorLower = String(state.actor || '').trim().toLowerCase();
  const showDeviceCounts = state.scope === 'project' || state.catalog.devices.length > 0;

  const rowsHtml = filtered.map((u) => {
    const isEditing = state.editingUserId === u.id;
    const isConfirming = state.confirmDeleteId === u.id;
    const isSelf = Boolean(currentActorLower && u.username.toLowerCase() === currentActorLower);
    const isProtected = u.seeded || u.username.toLowerCase() === 'admin';

    const userBadges = [];
    if (isProtected) userBadges.push('<span class="chip cyan">PROTECTED</span>');
    if (isSelf) userBadges.push('<span class="chip ok">YOU</span>');

    let permHtml;
    if (u.is_admin) {
      permHtml = '<span class="chip ok">All Access</span>';
    } else if (showDeviceCounts) {
      const fCount = u.features.length;
      const dCount = u.devices.filter((d) => d !== '*').length;
      permHtml = `<span class="num" style="color:var(--text-secondary);">${escHtml(String(fCount))} feature${fCount === 1 ? '' : 's'} · ${escHtml(String(dCount))} device${dCount === 1 ? '' : 's'}</span>`;
    } else {
      const fCount = u.features.length;
      permHtml = `<span class="num" style="color:var(--text-secondary);">${escHtml(String(fCount))} feature${fCount === 1 ? '' : 's'}</span>`;
    }

    let actionsHtml;
    if (isProtected) {
      actionsHtml = `<span class="chip">${winccIcon('lock', 11)} Protected</span>`;
    } else if (isConfirming) {
      actionsHtml = `
        <div class="p4um-row-actions">
          <span style="font-size:10px;color:#c42b2b;font-weight:700;">Delete?</span>
          <button type="button" class="btn tia-btn sm crit danger" data-action="confirm-delete" data-user-id="${escHtml(u.id)}" ${isViewer || state.saving ? 'disabled' : ''}>${winccIcon('check', 11)} <span>Confirm</span></button>
          <button type="button" class="btn tia-btn sm" data-action="cancel-delete" ${state.saving ? 'disabled' : ''}>${winccIcon('close', 11)} <span>Cancel</span></button>
        </div>`;
    } else {
      const delDisabled = isViewer || state.saving || isSelf;
      const delTitle = isViewer
        ? 'Viewer role cannot delete users'
        : (isSelf ? 'Cannot delete your own active account' : 'Delete user account');
      actionsHtml = `
        <div class="p4um-row-actions">
          <button type="button" class="btn tia-btn sm ${isEditing ? 'primary' : ''}" data-action="edit-user" data-user-id="${escHtml(u.id)}" ${isViewer || state.saving ? 'disabled' : ''} title="${isViewer ? 'Viewer role cannot edit users' : 'Edit user'}">${winccIcon('edit', 11)} <span>Edit</span></button>
          <button type="button" class="btn tia-btn sm crit danger" data-action="ask-delete" data-user-id="${escHtml(u.id)}" ${delDisabled ? 'disabled' : ''} title="${escHtml(delTitle)}">${winccIcon('delete', 11)} <span>Delete</span></button>
        </div>`;
    }

    return `
      <tr class="${isEditing ? 'selected' : ''}">
        <td>
          <div class="p4um-user-cell">
            <strong style="color:#1b222c;">${escHtml(u.username)}</strong>
            ${userBadges.join('')}
          </div>
        </td>
        <td><span class="chip ${u.is_admin ? 'crit' : ''}">${escHtml(u.roleName)}</span></td>
        <td><span class="chip ${u.active ? 'ok' : 'warn'}">${u.active ? 'ACTIVE' : 'DISABLED'}</span></td>
        <td style="white-space:nowrap;">${permHtml}</td>
        <td class="num" style="white-space:nowrap;color:#49576a;">${escHtml(fmtTimestamp(u.created_at))}</td>
        <td style="text-align:right;white-space:nowrap;">${actionsHtml}</td>
      </tr>`;
  }).join('');

  return `
    <div class="table-wrap">
      <table class="data-table compact tia-grid p4um-table">
        <thead>
          <tr>
            <th>Username</th>
            <th>Role</th>
            <th>Status</th>
            <th>Permissions</th>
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
  const totalUsers = state.users.length;
  const activeCount = state.users.filter((u) => u.active).length;
  const disabledCount = totalUsers - activeCount;
  const featTotal = state.catalog.features.length;
  const devTotal = state.catalog.devices.length;
  const showDeviceCounts = state.scope === 'project' || devTotal > 0;

  const editingUser = state.editingUserId
    ? state.users.find((u) => u.id === state.editingUserId) || null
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
      ? `<div class="p4-live-err p4um-banner-row" role="alert">
          <span class="p4um-banner-msg">${winccIcon('warning', 14)} <span>${escHtml(AUTH_REQUIRED_MSG)}</span></span>
          <button type="button" class="btn tia-btn sm" data-action="refresh" ${state.loading || state.saving ? 'disabled' : ''}>${winccIcon('refresh', 11)} <span>Retry</span></button>
        </div>`
      : '',
    !state.authError && state.error
      ? `<div class="p4-live-err p4um-banner-row" role="alert">
          <span class="p4um-banner-msg">${winccIcon('error', 14)} <span>${escHtml(state.error)}</span></span>
          <button type="button" class="btn tia-btn sm" data-action="dismiss-error">${winccIcon('close', 11)} <span>Dismiss</span></button>
        </div>`
      : '',
    state.notice
      ? `<div class="p4-live-ok p4um-banner-row" role="status">
          <span class="p4um-banner-msg">${winccIcon('check', 14)} <span>${escHtml(state.notice)}</span></span>
          <button type="button" class="btn tia-btn sm" data-action="dismiss-notice">${winccIcon('close', 11)} <span>Dismiss</span></button>
        </div>`
      : '',
  ].filter(Boolean).join('');

  const usernameMinLen = getUsernameMinLen(state.scope);
  const formDisabled = isViewer
    || state.saving
    || Boolean(state.authError)
    || (state.scope === 'project' && !state.projectId);

  const roleOptionsHtml = state.roles.length
    ? state.roles.map((r) => `<option value="${escHtml(r.id)}" ${r.id === state.formRoleId ? 'selected' : ''}>${escHtml(r.name)}${r.is_admin ? ' (Admin)' : ''}</option>`).join('')
    : '<option value="">— No roles available —</option>';

  const filterRoleOptionsHtml = state.roles.map((r) => `<option value="${escHtml(r.id)}" ${r.id === state.filterRoleId ? 'selected' : ''}>${escHtml(r.name)}</option>`).join('');

  const filteredCount = getFilteredUsers(state).length;
  const scopeSub = state.scope === 'builder'
    ? 'Provision Main System Builder accounts and granular feature permissions.'
    : `Provision runtime accounts, feature access, and device ACLs for project "${projectLabel}".`;

  pane.innerHTML = `
    <div class="p4um-root p4-live-host">
      ${topBannerHtml}

      <div class="view-header">
        <div>
          <div class="view-title">
            ${winccIcon('user', 15)}
            <span>User Management</span>
            <span class="chip cyan">ROLE-BASED ACCESS</span>
            ${isViewer ? `<span class="chip warn">${winccIcon('lock', 11)} READ-ONLY</span>` : ''}
          </div>
          <div class="view-sub">${escHtml(scopeSub)}</div>
        </div>
        <div class="p4um-header-actions">
          ${scopeSwitcherHtml}
          <button type="button" class="btn tia-btn sm" data-action="refresh" ${state.loading || state.saving ? 'disabled' : ''}>
            ${winccIcon('refresh', 12)} <span>${state.loading ? 'Loading…' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      ${bannerFeedbackHtml}

      <div class="grid-4">
        <div class="kpi-card">
          <div class="kpi-label"><span>Total Users</span></div>
          <div class="kpi-value">${escHtml(String(totalUsers))}</div>
          <div class="kpi-meta">${state.scope === 'builder' ? 'Main System Builder scope' : 'Active project scope'}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>Active Accounts</span><span class="chip ok">ONLINE</span></div>
          <div class="kpi-value">${escHtml(String(activeCount))}</div>
          <div class="kpi-meta">Authorized for sign-in</div>
        </div>
        <div class="kpi-card ${disabledCount > 0 ? 'warn' : ''}">
          <div class="kpi-label"><span>Disabled Accounts</span></div>
          <div class="kpi-value">${escHtml(String(disabledCount))}</div>
          <div class="kpi-meta">Suspended credentials</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>${showDeviceCounts ? 'Features / Devices' : 'Available Features'}</span></div>
          <div class="kpi-value">${escHtml(showDeviceCounts ? `${featTotal} / ${devTotal}` : String(featTotal))}</div>
          <div class="kpi-meta">${escHtml(showDeviceCounts ? 'Catalog features · project devices' : `${state.catalog.adminOnlyFeatures.length} admin-only protected`)}</div>
        </div>
      </div>

      <div class="grid-1-2">
        <div class="panel tia-fieldset" style="padding:0;">
          <div class="panel-head">
            <span class="pane-title">${winccIcon(editingUser ? 'edit' : 'add', 14)} ${editingUser ? `Edit User · ${escHtml(editingUser.username)}` : 'Create User'}</span>
            <span class="chip ${editingUser ? 'warn' : 'cyan'}">${editingUser ? 'EDIT MODE' : 'NEW USER'}</span>
          </div>
          <div class="panel-body">
            <form class="p4um-form" data-user-form novalidate>
              <div class="p4um-field">
                <label class="p4um-field-label" for="p4umUsername">
                  <span>Username *</span>
                  <span class="p4um-field-hint">${usernameMinLen}–${USERNAME_MAX_LEN} chars</span>
                </label>
                <input
                  id="p4umUsername"
                  name="username"
                  type="text"
                  class="input tia-input"
                  required
                  minlength="${usernameMinLen}"
                  maxlength="${USERNAME_MAX_LEN}"
                  value="${escHtml(state.formUsername)}"
                  placeholder="e.g. operator_shift1"
                  autocomplete="off"
                  ${formDisabled ? 'disabled' : ''}
                />
              </div>

              <div class="p4um-field">
                <label class="p4um-field-label" for="p4umRole">
                  <span>Role *</span>
                  <span class="p4um-field-hint">Assigned RBAC role</span>
                </label>
                <select id="p4umRole" name="roleId" class="tb-select tia-select" required ${formDisabled ? 'disabled' : ''}>
                  ${roleOptionsHtml}
                </select>
              </div>

              <div class="p4um-field">
                <label class="p4um-field-label" for="p4umPassword">
                  <span>${editingUser ? 'New Password' : 'Password *'}</span>
                  <span class="p4um-field-hint">${editingUser ? `${PASSWORD_MIN_LEN}+ chars · leave blank to keep` : `${PASSWORD_MIN_LEN}+ chars`}</span>
                </label>
                <input
                  id="p4umPassword"
                  name="password"
                  type="password"
                  class="input tia-input"
                  minlength="${PASSWORD_MIN_LEN}"
                  ${editingUser ? '' : 'required'}
                  value="${escHtml(state.formPassword)}"
                  placeholder="${editingUser ? 'Leave blank to keep current password' : 'Minimum 10 characters'}"
                  autocomplete="new-password"
                  ${formDisabled ? 'disabled' : ''}
                />
              </div>

              ${editingUser ? `
                <label class="p4um-active-row">
                  <input
                    id="p4umActive"
                    type="checkbox"
                    ${state.formActive ? 'checked' : ''}
                    ${formDisabled ? 'disabled' : ''}
                  />
                  <span>Account is active (allowed to sign in)</span>
                </label>
              ` : ''}

              <div data-permissions-host style="display:flex;flex-direction:column;gap:8px;">
                ${renderFeatureAccessSectionHtml(state, formDisabled)}
                ${renderDeviceAccessSectionHtml(state, formDisabled)}
              </div>

              <div class="p4um-form-actions">
                <button type="submit" class="btn tia-btn primary" ${formDisabled || state.roles.length === 0 ? 'disabled' : ''}>
                  ${winccIcon(editingUser ? 'save' : 'add', 12)} <span>${state.saving ? 'Saving…' : (editingUser ? 'Save Changes' : 'Create User')}</span>
                </button>
                <button type="button" class="btn tia-btn" data-action="cancel-form" ${state.saving ? 'disabled' : ''}>
                  ${winccIcon('close', 11)} <span>Cancel</span>
                </button>
              </div>

              ${isViewer ? '<div class="chip warn" style="white-space:normal;">Viewer role — user creation, editing, and deletion are disabled.</div>' : ''}
            </form>
          </div>
        </div>

        <div class="panel tia-fieldset" style="padding:0;">
          <div class="panel-head">
            <span class="pane-title">${winccIcon('properties', 14)} User Accounts Directory</span>
            <span class="chip" data-user-count-chip>${escHtml(String(filteredCount))} of ${escHtml(String(totalUsers))}</span>
          </div>
          <div class="p4-live-toolbar tia-subbar">
            <div class="p4um-filter-bar">
              <input
                type="search"
                class="input tia-input"
                data-user-search
                value="${escHtml(state.searchQuery)}"
                placeholder="Search username or role…"
                aria-label="Search user accounts"
                style="flex:1 1 160px;min-width:140px;height:23px;font-size:11px;padding:2px 7px;"
              />
              <select class="tb-select tia-select" data-filter-role aria-label="Filter by role" style="height:23px;font-size:11px;min-width:120px;width:auto;">
                <option value="">All Roles</option>
                ${filterRoleOptionsHtml}
              </select>
              <select class="tb-select tia-select" data-filter-status aria-label="Filter by status" style="height:23px;font-size:11px;min-width:110px;width:auto;">
                <option value="" ${state.filterStatus === '' ? 'selected' : ''}>All Status</option>
                <option value="active" ${state.filterStatus === 'active' ? 'selected' : ''}>Active</option>
                <option value="disabled" ${state.filterStatus === 'disabled' ? 'selected' : ''}>Disabled</option>
              </select>
            </div>
          </div>
          <div class="panel-body" style="padding:0;" data-users-table-host>
            ${renderUsersTableMarkup(state)}
          </div>
        </div>
      </div>
    </div>`;

  bindEvents(pane, state);
}

function updatePermissionsHostOnly(pane, state) {
  const host = pane.querySelector('[data-permissions-host]');
  if (!host) return;
  const isViewer = state.role === 'viewer';
  const formDisabled = isViewer
    || state.saving
    || Boolean(state.authError)
    || (state.scope === 'project' && !state.projectId);
  host.innerHTML = `${renderFeatureAccessSectionHtml(state, formDisabled)}${renderDeviceAccessSectionHtml(state, formDisabled)}`;
  bindPermissionsEvents(pane, state);
}

function updateDirectoryOnly(pane, state) {
  const host = pane.querySelector('[data-users-table-host]');
  if (!host) return;
  host.innerHTML = renderUsersTableMarkup(state);
  const countChip = pane.querySelector('[data-user-count-chip]');
  if (countChip) {
    countChip.textContent = `${getFilteredUsers(state).length} of ${state.users.length}`;
  }
  bindTableRowEvents(pane, state);
}

function updatePermissionCountChipsInPlace(pane, state) {
  const host = pane.querySelector('[data-permissions-host]');
  if (!host) return;
  const selectedRole = getSelectedRole(state);
  const isAdminRole = Boolean(selectedRole?.is_admin);

  const featChip = host.querySelector('[data-feature-count-chip]');
  if (featChip) {
    const features = state.catalog.features;
    const selectableFeatures = features.filter((f) => !f.adminOnly);
    const selectedCount = isAdminRole
      ? features.length
      : selectableFeatures.filter((f) => state.formFeatures.has(f.id)).length;
    featChip.textContent = isAdminRole
      ? `ALL (${features.length})`
      : `${selectedCount} / ${selectableFeatures.length}`;
  }

  const devChip = host.querySelector('[data-device-count-chip]');
  if (devChip) {
    const devices = state.catalog.devices;
    const selectedCount = isAdminRole
      ? devices.length
      : devices.filter((d) => state.formDevices.has(d.id)).length;
    devChip.textContent = isAdminRole
      ? `ALL (${devices.length})`
      : `${selectedCount} / ${devices.length}`;
  }
}

function bindPermissionsEvents(pane, state) {
  const host = pane.querySelector('[data-permissions-host]');
  if (!host) return;

  host.querySelectorAll('input[data-feature-id]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const fid = cb.getAttribute('data-feature-id') || '';
      if (!fid || state.catalog.adminOnlySet.has(fid)) return;
      if (cb.checked) state.formFeatures.add(fid);
      else state.formFeatures.delete(fid);
      updatePermissionCountChipsInPlace(pane, state);
    });
  });

  host.querySelectorAll('input[data-device-id]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const did = cb.getAttribute('data-device-id') || '';
      if (!did) return;
      if (cb.checked) state.formDevices.add(did);
      else state.formDevices.delete(did);
      updatePermissionCountChipsInPlace(pane, state);
    });
  });

  host.querySelector('[data-action="select-all-features"]')?.addEventListener('click', () => {
    for (const f of state.catalog.features) {
      if (!f.adminOnly) state.formFeatures.add(f.id);
    }
    host.querySelectorAll('input[data-feature-id]').forEach((cb) => {
      if (!cb.disabled) cb.checked = true;
    });
    updatePermissionCountChipsInPlace(pane, state);
  });

  host.querySelector('[data-action="unselect-all-features"]')?.addEventListener('click', () => {
    state.formFeatures.clear();
    host.querySelectorAll('input[data-feature-id]').forEach((cb) => {
      if (!cb.disabled) cb.checked = false;
    });
    updatePermissionCountChipsInPlace(pane, state);
  });

  host.querySelector('[data-action="select-all-devices"]')?.addEventListener('click', () => {
    for (const d of state.catalog.devices) {
      state.formDevices.add(d.id);
    }
    host.querySelectorAll('input[data-device-id]').forEach((cb) => {
      if (!cb.disabled) cb.checked = true;
    });
    updatePermissionCountChipsInPlace(pane, state);
  });

  host.querySelector('[data-action="unselect-all-devices"]')?.addEventListener('click', () => {
    state.formDevices.clear();
    host.querySelectorAll('input[data-device-id]').forEach((cb) => {
      if (!cb.disabled) cb.checked = false;
    });
    updatePermissionCountChipsInPlace(pane, state);
  });
}

function bindTableRowEvents(pane, state) {
  const host = pane.querySelector('[data-users-table-host]');
  if (!host) return;

  host.querySelectorAll('[data-action="edit-user"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.role === 'viewer' || state.saving) return;
      const userId = btn.getAttribute('data-user-id') || '';
      const found = state.users.find((u) => u.id === userId);
      if (!found || found.seeded) return;
      state.editingUserId = found.id;
      state.formUsername = found.username;
      state.formPassword = '';
      state.formRoleId = found.roleId || pickDefaultRoleId(state.roles);
      state.formActive = Boolean(found.active);
      state.formFeatures = new Set(found.features.filter((fid) => !state.catalog.adminOnlySet.has(fid)));
      state.formDevices = new Set(found.devices.filter((did) => did !== '*'));
      state.confirmDeleteId = null;
      state.error = '';
      state.notice = '';
      renderAll(pane, state);
      pane.querySelector('#p4umUsername')?.focus();
    });
  });

  host.querySelectorAll('[data-action="ask-delete"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.role === 'viewer' || state.saving) return;
      state.confirmDeleteId = btn.getAttribute('data-user-id') || null;
      state.error = '';
      updateDirectoryOnly(pane, state);
    });
  });

  host.querySelectorAll('[data-action="cancel-delete"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.confirmDeleteId = null;
      updateDirectoryOnly(pane, state);
    });
  });

  host.querySelectorAll('[data-action="confirm-delete"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const userId = btn.getAttribute('data-user-id') || '';
      if (!userId) return;
      void handleDeleteUser(pane, state, userId);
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
      void loadAllData(pane, state);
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
      state.users = [];
      state.roles = [];
      state.catalog = normalizeCatalog(null);
      state.filterRoleId = '';
      state.filterStatus = '';
      state.searchQuery = '';
      state.authError = false;
      state.error = '';
      state.notice = '';
      resetForm(state);
      void loadAllData(pane, state);
    });
  });

  pane.querySelectorAll('[data-action="refresh"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.saving) return;
      state.notice = '';
      void loadAllData(pane, state);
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

  const usernameInput = pane.querySelector('#p4umUsername');
  if (usernameInput) {
    usernameInput.addEventListener('input', () => {
      state.formUsername = usernameInput.value;
    });
  }

  const passwordInput = pane.querySelector('#p4umPassword');
  if (passwordInput) {
    passwordInput.addEventListener('input', () => {
      state.formPassword = passwordInput.value;
    });
  }

  const roleSelect = pane.querySelector('#p4umRole');
  if (roleSelect) {
    roleSelect.addEventListener('change', () => {
      state.formRoleId = roleSelect.value;
      updatePermissionsHostOnly(pane, state);
    });
  }

  const activeCheckbox = pane.querySelector('#p4umActive');
  if (activeCheckbox) {
    activeCheckbox.addEventListener('change', () => {
      state.formActive = Boolean(activeCheckbox.checked);
    });
  }

  pane.querySelector('[data-action="cancel-form"]')?.addEventListener('click', () => {
    resetForm(state);
    state.error = '';
    renderAll(pane, state);
  });

  const form = pane.querySelector('[data-user-form]');
  if (form) {
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      void handleSubmitForm(pane, state);
    });
  }

  const searchInput = pane.querySelector('[data-user-search]');
  if (searchInput) {
    searchInput.addEventListener('input', () => {
      state.searchQuery = searchInput.value;
      updateDirectoryOnly(pane, state);
    });
  }

  const filterRoleSel = pane.querySelector('[data-filter-role]');
  if (filterRoleSel) {
    filterRoleSel.addEventListener('change', () => {
      state.filterRoleId = filterRoleSel.value;
      updateDirectoryOnly(pane, state);
    });
  }

  const filterStatusSel = pane.querySelector('[data-filter-status]');
  if (filterStatusSel) {
    filterStatusSel.addEventListener('change', () => {
      state.filterStatus = filterStatusSel.value;
      updateDirectoryOnly(pane, state);
    });
  }

  bindPermissionsEvents(pane, state);
  bindTableRowEvents(pane, state);
}

function resetForm(state) {
  state.editingUserId = null;
  state.formUsername = '';
  state.formPassword = '';
  state.formRoleId = pickDefaultRoleId(state.roles);
  state.formActive = true;
  state.formFeatures = new Set();
  state.formDevices = new Set();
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

async function loadAllData(pane, state) {
  if (state.unmounted) return;
  if (state.scope === 'project' && !state.projectId) {
    abortLoad(state);
    state.loading = false;
    state.users = [];
    state.roles = [];
    state.catalog = normalizeCatalog(null);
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
    const [usersRes, rolesRes, catalogRes] = await Promise.all([
      fetchUsers({ scope: state.scope, projectId: state.projectId, signal }),
      fetchRoles({ scope: state.scope, projectId: state.projectId, signal }),
      fetchPermissionsCatalog({ scope: state.scope, projectId: state.projectId, signal }),
    ]);
    if (state.unmounted || signal.aborted) return;

    const rawRoles = Array.isArray(rolesRes?.items) ? rolesRes.items : (Array.isArray(rolesRes?.roles) ? rolesRes.roles : []);
    state.roles = rawRoles.map(normalizeRoleItem).filter(Boolean);
    const rolesById = new Map(state.roles.map((r) => [r.id, r]));

    const rawUsers = Array.isArray(usersRes?.items) ? usersRes.items : (Array.isArray(usersRes?.users) ? usersRes.users : []);
    state.users = rawUsers.map((u) => normalizeUserItem(u, rolesById)).filter(Boolean);
    state.catalog = normalizeCatalog(catalogRes);

    if (!state.formRoleId || !rolesById.has(state.formRoleId)) {
      state.formRoleId = pickDefaultRoleId(state.roles);
    }
    if (state.editingUserId && !state.users.some((u) => u.id === state.editingUserId && !u.seeded)) {
      resetForm(state);
    }

    state.authError = false;
    state.error = '';
  } catch (err) {
    if (isAbortError(err) || state.unmounted || signal.aborted) return;
    state.users = [];
    state.roles = [];
    state.catalog = normalizeCatalog(null);
    if (isAuthDenied(err)) {
      state.authError = true;
      state.error = '';
    } else {
      state.authError = false;
      state.error = err?.message || 'Failed to load user management data.';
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

  const isEdit = Boolean(state.editingUserId);
  const username = String(state.formUsername || '').trim();
  const password = String(state.formPassword || '');
  const roleId = String(state.formRoleId || '').trim();
  const selectedRole = getSelectedRole(state);
  const usernameMinLen = getUsernameMinLen(state.scope);

  if (!username) {
    state.error = 'Username is required.';
    renderAll(pane, state);
    pane.querySelector('#p4umUsername')?.focus();
    return;
  }
  if (username.length < usernameMinLen) {
    state.error = `Username must be at least ${usernameMinLen} characters.`;
    renderAll(pane, state);
    pane.querySelector('#p4umUsername')?.focus();
    return;
  }
  if (username.length > USERNAME_MAX_LEN) {
    state.error = `Username must be ${USERNAME_MAX_LEN} characters or fewer.`;
    renderAll(pane, state);
    pane.querySelector('#p4umUsername')?.focus();
    return;
  }
  if (!roleId || !selectedRole) {
    state.error = 'Please select a valid role.';
    renderAll(pane, state);
    pane.querySelector('#p4umRole')?.focus();
    return;
  }
  if (!isEdit && password.length < PASSWORD_MIN_LEN) {
    state.error = `Password must be at least ${PASSWORD_MIN_LEN} characters.`;
    renderAll(pane, state);
    pane.querySelector('#p4umPassword')?.focus();
    return;
  }
  if (isEdit && password.length > 0 && password.length < PASSWORD_MIN_LEN) {
    state.error = `New password must be at least ${PASSWORD_MIN_LEN} characters (or leave blank to keep current).`;
    renderAll(pane, state);
    pane.querySelector('#p4umPassword')?.focus();
    return;
  }
  if (state.scope === 'project' && !state.projectId) {
    state.error = 'Select an active SCADA project first.';
    renderAll(pane, state);
    return;
  }

  const features = selectedRole.is_admin
    ? state.catalog.features.map((f) => f.id)
    : [...state.formFeatures].filter((fid) => !state.catalog.adminOnlySet.has(fid));

  const devices = selectedRole.is_admin
    ? ['*']
    : [...state.formDevices].filter((did) => did && did !== '*');

  const ctrl = createMutationController(state);
  const { signal } = ctrl;
  state.saving = true;
  state.error = '';
  state.notice = '';
  renderAll(pane, state);

  let succeeded = false;
  try {
    if (isEdit) {
      await updateUser({
        scope: state.scope,
        projectId: state.projectId,
        id: state.editingUserId,
        username,
        password,
        roleId,
        active: state.formActive,
        features,
        devices,
        signal,
      });
    } else {
      await createUser({
        scope: state.scope,
        projectId: state.projectId,
        username,
        password,
        roleId,
        active: true,
        features,
        devices,
        signal,
      });
    }
    if (state.unmounted || signal.aborted) return;
    succeeded = true;
    resetForm(state);
    state.notice = isEdit ? `User "${username}" updated.` : `User "${username}" created.`;
  } catch (err) {
    if (isAbortError(err) || state.unmounted || signal.aborted) return;
    if (isAuthDenied(err)) {
      state.authError = true;
      state.error = '';
    } else {
      state.error = err?.message || (isEdit ? 'Failed to update user.' : 'Failed to create user.');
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
    await loadAllData(pane, state);
  }
}

async function handleDeleteUser(pane, state, userId) {
  if (state.unmounted || state.role === 'viewer' || state.saving) return;
  const target = state.users.find((u) => u.id === userId);
  if (!target || target.seeded) return;

  const ctrl = createMutationController(state);
  const { signal } = ctrl;
  state.saving = true;
  state.error = '';
  state.notice = '';
  renderAll(pane, state);

  let succeeded = false;
  try {
    await deleteUser({
      scope: state.scope,
      projectId: state.projectId,
      id: userId,
      signal,
    });
    if (state.unmounted || signal.aborted) return;
    succeeded = true;
    if (state.editingUserId === userId) resetForm(state);
    state.confirmDeleteId = null;
    state.notice = `User "${target.username}" deleted.`;
  } catch (err) {
    if (isAbortError(err) || state.unmounted || signal.aborted) return;
    state.confirmDeleteId = null;
    if (isAuthDenied(err)) {
      state.authError = true;
      state.error = '';
    } else {
      state.error = err?.message || 'Failed to delete user.';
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
    await loadAllData(pane, state);
  }
}

export async function renderModule(pane, ctx = {}) {
  if (!pane) return;
  unmountModule(pane);

  const ownerDoc = pane.ownerDocument || document;
  ensureP4LiveShellStyles(ownerDoc);
  ensureUserMgmtStyles(ownerDoc);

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
    users: [],
    roles: [],
    catalog: normalizeCatalog(null),
    loading: false,
    saving: false,
    authError: false,
    error: '',
    notice: '',
    searchQuery: '',
    filterRoleId: '',
    filterStatus: '',
    editingUserId: null,
    formUsername: '',
    formPassword: '',
    formRoleId: '',
    formActive: true,
    formFeatures: new Set(),
    formDevices: new Set(),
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

  await loadAllData(pane, state);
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
