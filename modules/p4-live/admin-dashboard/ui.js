// PURE Presentation & View-State Layer for P4 Live · Admin Dashboard.
// Imports ONLY from ../contracts/hostBridge.js and ./api.js.
// Zero business logic, zero store imports, zero sibling module imports, zero raw fetch().

import {
  bindProjectSelector,
  buildProjectBannerHtml,
  ensureP4LiveShellStyles,
  escHtml,
  fetchLiveProjects,
  resolveActiveProject,
} from '../contracts/hostBridge.js';

import {
  changeBuilderAdminPassword,
  changeProjectAdminPassword,
  fetchBuilderAdminOverview,
  fetchProjectAdminOverview,
  updateBuilderAdminLogo,
  updateProjectAdminLogo,
} from './api.js';

import { winccIcon } from '/js/wincc-icons.js';

/** @type {WeakMap<HTMLElement, any>} */
const paneSessions = new WeakMap();

const ALLOWED_LOGO_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_LOGO_FILE_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_LOGO_WIDTH = 600;
const MAX_LOGO_HEIGHT = 240;
const PASSWORD_MIN_LENGTH = 10;
const PASSWORD_MAX_LENGTH = 256;
const SAFE_LOGO_DATA_URL_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+$/i;

function isAbortError(err) {
  return err?.name === 'AbortError' || String(err?.message || '').toLowerCase().includes('abort');
}

function isSafeLogoDataUrl(value) {
  return typeof value === 'string' && SAFE_LOGO_DATA_URL_RE.test(value.trim());
}

function estimateBase64DecodedBytes(dataUrl) {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) return 0;
  const b64 = dataUrl.slice(commaIdx + 1).replace(/\s+/g, '');
  let pad = 0;
  if (b64.endsWith('==')) pad = 2;
  else if (b64.endsWith('=')) pad = 1;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - pad);
}

function ensureAdminDashboardStyles(rootDoc = document) {
  if (!rootDoc?.head || rootDoc.head.querySelector('style[data-p4-admin-dash-style]')) return;
  const style = rootDoc.createElement('style');
  style.setAttribute('data-p4-admin-dash-style', '1');
  style.textContent = `
    .p4ad-root {
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-width: 0;
      padding-bottom: 12px;
      font-family: var(--font-sans, "Segoe UI", Tahoma, Arial, sans-serif);
      font-size: 11.5px;
      color: #1b222c;
    }
    .p4ad-header-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .p4ad-admin-chip {
      color: #9c1f1f;
      background: #fceaea;
      border-color: #df8686;
    }
    .p4ad-logo-stage {
      background: var(--tia-panel, #f4f6f9);
      border: 1px solid var(--tia-border-mid, #a4afbe);
      border-radius: 1px;
      padding: 16px;
      min-height: 144px;
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
      margin-bottom: 8px;
    }
    .p4ad-logo-img {
      max-width: 100%;
      max-height: 112px;
      width: auto;
      height: auto;
      object-fit: contain;
      display: block;
    }
    .p4ad-actions-row {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      margin-bottom: 8px;
    }
    .p4ad-note {
      font-size: 11px;
      color: #596678;
      line-height: 1.45;
    }
    .p4ad-form {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .p4ad-field {
      display: flex;
      flex-direction: column;
      gap: 3px;
      min-width: 0;
    }
    .p4ad-field-head {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 8px;
    }
    .p4ad-field label {
      font-size: 10.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: #364252;
    }
    .p4ad-field-hint {
      font-size: 10px;
      color: #596678;
      font-family: var(--font-mono, Consolas, "Courier New", monospace);
    }
    .p4ad-security-meta {
      margin-top: 8px;
      padding: 7px 9px;
      background: var(--tia-panel, #f4f6f9);
      border: 1px solid var(--tia-border-light, #c8d0dc);
      border-left: 3px solid #2d5991;
      border-radius: 1px;
      font-size: 11px;
      color: #364252;
      line-height: 1.48;
    }
    .p4ad-shortcut-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 8px;
    }
    @media (max-width: 1080px) {
      .p4ad-shortcut-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }
    @media (max-width: 600px) {
      .p4ad-shortcut-grid {
        grid-template-columns: minmax(0, 1fr);
      }
    }
    .p4ad-shortcut-card {
      appearance: none;
      width: 100%;
      text-align: left;
      background: var(--tia-panel, #f4f6f9);
      border: 1px solid var(--tia-border-mid, #a4afbe);
      border-radius: 1px;
      padding: 8px 10px;
      display: flex;
      flex-direction: column;
      gap: 5px;
      cursor: pointer;
      color: #1b222c;
      font-family: inherit;
      transition: background 100ms ease, border-color 100ms ease;
    }
    .p4ad-shortcut-card:hover {
      background: #e4eef9;
      border-color: #76a3d8;
    }
    .p4ad-shortcut-card:active {
      background: #cde1f8;
      border-color: #3366aa;
    }
    .p4ad-shortcut-card:focus-visible {
      outline: 1px solid #3366aa;
      outline-offset: 1px;
    }
    .p4ad-shortcut-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .p4ad-shortcut-title {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 11.5px;
      font-weight: 700;
      color: #1d242e;
      min-width: 0;
    }
    .p4ad-shortcut-title .tia-icon {
      color: #2d5991;
    }
    .p4ad-shortcut-desc {
      font-size: 10.5px;
      color: #49576a;
      line-height: 1.4;
    }
    .p4ad-shortcut-arrow {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      font-family: var(--font-mono, Consolas, "Courier New", monospace);
      font-size: 10px;
      font-weight: 700;
      color: #2d5991;
      flex-shrink: 0;
      margin-top: auto;
    }
    .p4ad-status-slot {
      margin-top: 6px;
    }
    .p4ad-inline-msg {
      display: flex;
      align-items: center;
      gap: 6px;
    }
  `;
  rootDoc.head.appendChild(style);
}

function renderDefaultMergeEmblemSvg() {
  return `
    <div style="display:flex;align-items:center;gap:14px;max-width:100%;">
      <svg width="52" height="52" viewBox="0 0 52 52" fill="none" xmlns="http://www.w3.org/2000/svg" aria-label="MERGE SCADA Emblem" style="flex-shrink:0;">
        <rect x="2" y="2" width="48" height="48" rx="1" fill="#ffffff" stroke="#7d8898" stroke-width="1.5"/>
        <rect x="7" y="10" width="4.5" height="32" fill="#2d5991"/>
        <path d="M16 37V15L26 27L36 15V37" stroke="#1b222c" stroke-width="3" stroke-linecap="square" stroke-linejoin="miter"/>
        <path d="M39 14H44V38H39" stroke="#2d5991" stroke-width="2.2" stroke-linecap="square"/>
        <rect x="24" y="34" width="4" height="4" fill="#df8220"/>
      </svg>
      <div style="display:flex;flex-direction:column;gap:2px;min-width:0;">
        <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
          <span style="font-size:16px;font-weight:800;letter-spacing:0.08em;color:#1d242e;line-height:1.1;">MERGE</span>
          <span style="font-size:10.5px;font-weight:700;letter-spacing:0.10em;color:#1d406b;background:#cde1f8;border:1px solid #76a3d8;padding:1px 6px;border-radius:1px;font-family:var(--font-mono, Consolas, monospace);">SCADA</span>
        </div>
        <span style="font-size:10.5px;color:#49576a;letter-spacing:0.03em;font-family:var(--font-mono, Consolas, monospace);">NGX INDUSTRIAL AUTOMATION SUITE</span>
      </div>
    </div>`;
}

function resizeLogoFileToPngDataUrl(file, ownerDoc = document) {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    const cleanup = () => {
      try {
        URL.revokeObjectURL(objectUrl);
      } catch {
        // Ignore revoke errors
      }
    };

    img.onload = () => {
      try {
        const srcW = Number(img.naturalWidth || img.width || 0);
        const srcH = Number(img.naturalHeight || img.height || 0);
        if (srcW <= 0 || srcH <= 0) {
          cleanup();
          reject(new Error('Selected file could not be decoded as a valid image.'));
          return;
        }

        const scale = Math.min(1, MAX_LOGO_WIDTH / srcW, MAX_LOGO_HEIGHT / srcH);
        const targetW = Math.max(1, Math.round(srcW * scale));
        const targetH = Math.max(1, Math.round(srcH * scale));

        const canvas = ownerDoc.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx2d = canvas.getContext('2d');
        if (!ctx2d) {
          cleanup();
          reject(new Error('HTML5 Canvas 2D context is unavailable in this browser.'));
          return;
        }
        ctx2d.imageSmoothingEnabled = true;
        ctx2d.imageSmoothingQuality = 'high';
        ctx2d.clearRect(0, 0, targetW, targetH);
        ctx2d.drawImage(img, 0, 0, targetW, targetH);

        const pngDataUrl = canvas.toDataURL('image/png');
        cleanup();

        if (!isSafeLogoDataUrl(pngDataUrl)) {
          reject(new Error('Failed to encode resized logo as a valid PNG image.'));
          return;
        }
        if (estimateBase64DecodedBytes(pngDataUrl) > MAX_LOGO_FILE_BYTES) {
          reject(new Error('Resized PNG image exceeds the 2 MB maximum size limit.'));
          return;
        }
        resolve(pngDataUrl);
      } catch (err) {
        cleanup();
        reject(err instanceof Error ? err : new Error('Failed to process logo image.'));
      }
    };

    img.onerror = () => {
      cleanup();
      reject(new Error('Unable to read image file. Please select a valid PNG, JPEG, or WebP file.'));
    };

    img.src = objectUrl;
  });
}

function getShortcutItems(scope) {
  const items = [
    {
      id: 'role-management',
      label: 'Role Management',
      desc: 'Create, edit, and review RBAC roles and administrative privileges.',
      badge: 'RBAC',
      iconName: 'feature-rbac',
    },
    {
      id: 'user-management',
      label: 'User Management',
      desc: 'Manage operator accounts, status, feature grants, and credentials.',
      badge: 'USERS',
      iconName: 'user',
    },
    {
      id: 'device-config',
      label: 'Device Config',
      desc: 'Configure industrial field devices, protocols, and polling parameters.',
      badge: 'ADMIN',
      iconName: 'devices',
    },
    {
      id: 'tag-list',
      label: 'Tag List Management',
      desc: 'Inspect live tag bindings, metadata notes, and CSV/JSON exports.',
      badge: 'TAGS',
      iconName: 'feature-tag-list',
    },
  ];

  if (scope === 'project') {
    items.push({
      id: 'event-log',
      label: 'Event Log',
      desc: 'Review immutable RBAC, configuration, alarm, and operator audit records.',
      badge: 'AUDIT',
      iconName: 'feature-event-log',
    });
  }

  return items;
}

function navigateToShortcut(session, shortcutId) {
  const { ctx, isStandalone, state } = session;

  if (shortcutId === 'role-management' || shortcutId === 'user-management') {
    if (isStandalone) {
      if (typeof ctx?.navigate === 'function') {
        ctx.navigate(shortcutId);
        return;
      }
      if (typeof ctx?.setView === 'function') {
        ctx.setView(shortcutId);
        return;
      }
    }
    if (typeof ctx?.openP4LiveSection === 'function') {
      ctx.openP4LiveSection(shortcutId, true, { initialScope: state.scope });
      return;
    }
    if (typeof ctx?.navigate === 'function') {
      ctx.navigate(shortcutId);
      return;
    }
    if (typeof ctx?.setView === 'function') {
      ctx.setView(shortcutId);
      return;
    }
    return;
  }

  if (shortcutId === 'device-config' || shortcutId === 'tag-list') {
    if (isStandalone) {
      if (typeof ctx?.navigate === 'function') {
        ctx.navigate(shortcutId);
        return;
      }
      if (typeof ctx?.setView === 'function') {
        ctx.setView(shortcutId);
        return;
      }
      return;
    }
    if (typeof ctx?.openP4LiveSection === 'function') {
      ctx.openP4LiveSection(shortcutId);
      return;
    }
    if (shortcutId === 'device-config' && typeof ctx?.openDeviceConfig === 'function') {
      ctx.openDeviceConfig();
      return;
    }
    if (typeof ctx?.openProjectModule === 'function' && state.projectId) {
      ctx.openProjectModule(shortcutId);
      return;
    }
    if (typeof ctx?.navigate === 'function') {
      ctx.navigate(shortcutId);
      return;
    }
    if (typeof ctx?.setView === 'function') {
      ctx.setView(shortcutId);
      return;
    }
    return;
  }

  if (shortcutId === 'event-log') {
    if (isStandalone) {
      if (typeof ctx?.navigate === 'function') {
        ctx.navigate('event-log');
        return;
      }
    }
    if (typeof ctx?.openP4LiveSection === 'function') {
      ctx.openP4LiveSection('reports');
      return;
    }
    if (typeof ctx?.openProjectModule === 'function' && state.projectId) {
      ctx.openProjectModule('event-log');
      return;
    }
    if (typeof ctx?.navigate === 'function') {
      ctx.navigate('event-log');
    }
  }
}

function abortControllerSafe(ctrl) {
  if (!ctrl) return;
  try {
    ctrl.abort();
  } catch {
    // Ignore abort errors
  }
}

function clearSessionResources(session) {
  session.disposed = true;
  abortControllerSafe(session.overviewController);
  abortControllerSafe(session.projectsController);
  abortControllerSafe(session.logoController);
  abortControllerSafe(session.passwordController);
  session.overviewController = null;
  session.projectsController = null;
  session.logoController = null;
  session.passwordController = null;
}

function createSession(pane, ctx) {
  const identity = resolveActiveProject(ctx);
  const isStandalone = ctx?.mode === 'standalone';
  const projects = Array.isArray(ctx?.projects) ? ctx.projects : [];
  const matchedProj = projects.find((p) => p.id === identity.projectId);
  const projectName = matchedProj?.name || identity.projectName || identity.projectId;

  let initialScope = 'project';
  if (!isStandalone) {
    initialScope = (ctx?.initialScope === 'builder' || !identity.projectId) ? 'builder' : 'project';
  }

  return {
    pane,
    ctx,
    isStandalone,
    isViewer: identity.role === 'viewer',
    disposed: false,
    overviewController: null,
    projectsController: null,
    logoController: null,
    passwordController: null,
    state: {
      scope: initialScope,
      projectId: identity.projectId,
      projectName,
      projects,
      loading: false,
      overview: null,
      error: null, // { status, code, message }
      logoSaving: false,
      logoNotice: null, // { type: 'ok' | 'err', text: string }
      passwordSaving: false,
      passwordNotice: null, // { type: 'ok' | 'err', text: string }
      passwordForm: {
        currentPassword: '',
        newPassword: '',
        confirmPassword: '',
      },
    },
  };
}

function notifyToast(ctx, message, level = 'info') {
  const fn = typeof ctx?.showToast === 'function'
    ? ctx.showToast
    : (typeof ctx?.toast === 'function' ? ctx.toast : null);
  if (fn) {
    try {
      fn(message, level);
    } catch {
      // Ignore host toast signature mismatches
    }
  }
}

function renderTopBannerHtml(session) {
  const { state, isStandalone } = session;
  if (state.scope === 'project') {
    const resolvedName = state.overview?.projectName || state.projectName || state.projectId;
    return buildProjectBannerHtml({
      sectionBadge: isStandalone ? 'PROJECT ADMIN · STANDALONE' : 'PROJECT ADMIN · LIVE',
      projects: isStandalone ? [] : state.projects,
      activeProjectId: state.projectId,
      activeProjectName: resolvedName,
      extraHtml: '<span class="chip ok">HTTPONLY · SCRYPT</span>',
    });
  }

  const bgProjectChip = state.projectId
    ? `<span class="chip" title="Active background project">${escHtml(state.projectName || state.projectId)}</span>`
    : '';

  return `
    <div class="p4-live-divider-bar tia-subbar">
      <div class="p4-live-divider-left">
        ${winccIcon('brand', 14)}
        <span class="chip cyan">MAIN SYSTEM BUILDER</span>
        <strong class="p4-live-divider-title">MERGE AI SCADA · Global Builder Security</strong>
        <span class="p4-live-divider-sub">SQLite Auth · Login Branding &amp; RBAC Governance</span>
      </div>
      <div class="p4-live-divider-right">
        ${bgProjectChip}
        <span class="chip ok">HTTPONLY · SCRYPT</span>
      </div>
    </div>`;
}

function renderViewHeaderHtml(session) {
  const { state, isStandalone, isViewer, ctx } = session;
  const isBuilderScope = state.scope === 'builder';
  const resolvedProjectName = state.overview?.projectName || state.projectName || state.projectId || 'No Project';
  const scopeSubtitle = isBuilderScope
    ? 'Main System Builder scope · Manage global login branding, administrator password & RBAC security posture.'
    : (state.projectId
      ? `Project scope: ${resolvedProjectName} (${state.projectId}) · Manage login branding, administrator password & project security overview.`
      : 'Project scope · Select a SCADA project above to manage its login branding, admin password, and RBAC summary.');

  const scopeSwitcherHtml = isStandalone
    ? ''
    : `
      <div class="seg-group" role="tablist" aria-label="Administration Scope">
        <button
          type="button"
          class="seg-btn ${!isBuilderScope ? 'active' : ''}"
          data-scope-btn="project"
          role="tab"
          aria-selected="${!isBuilderScope ? 'true' : 'false'}"
          title="Switch to Project RBAC Admin scope"
        >Project Admin (${escHtml(resolvedProjectName)})</button>
        <button
          type="button"
          class="seg-btn ${isBuilderScope ? 'active' : ''}"
          data-scope-btn="builder"
          role="tab"
          aria-selected="${isBuilderScope ? 'true' : 'false'}"
          title="Switch to Main System Builder Admin scope"
        >Main System Builder Admin</button>
      </div>`;

  const signOutHtml = typeof ctx?.onLogout === 'function'
    ? `<button type="button" class="btn tia-btn sm crit danger" data-action="logout" title="Sign out of current admin session">${winccIcon('logout', 12)} <span>Sign Out</span></button>`
    : '';

  const viewerChipHtml = isViewer
    ? `<span class="chip warn" title="Write actions are disabled for Viewer role">${winccIcon('lock', 11)} VIEWER · READ-ONLY</span>`
    : '';

  return `
    <div class="view-header">
      <div>
        <div class="view-title">
          ${winccIcon('feature-rbac', 15)}
          <span>Admin Dashboard</span>
          <span class="chip p4ad-admin-chip">ADMIN ONLY</span>
          ${viewerChipHtml}
        </div>
        <div class="view-sub">${escHtml(scopeSubtitle)}</div>
      </div>
      <div class="p4ad-header-actions">
        ${scopeSwitcherHtml}
        <button type="button" class="btn tia-btn sm" data-action="refresh" ${state.loading ? 'disabled' : ''}>
          ${winccIcon('refresh', 12)} <span>${state.loading ? 'Refreshing…' : 'Refresh'}</span>
        </button>
        ${signOutHtml}
      </div>
    </div>`;
}

function renderAuthOrErrorStateHtml(session) {
  const { state, ctx, isStandalone } = session;
  const err = state.error;
  if (!err) return '';

  const status = Number(err.status || 0);
  const isAuth = status === 401;
  const isForbidden = status === 403;
  const title = isAuth
    ? 'Authentication Required'
    : (isForbidden ? 'Administrator Privileges Required' : 'Unable to Load Admin Overview');
  const badgeText = status ? `HTTP ${status}` : 'ERROR';
  const badgeClass = isAuth ? 'warn' : 'crit';
  const guidance = isAuth
    ? 'Your session is missing or has expired. Sign in with an Administrator account to manage branding and security settings.'
    : (isForbidden
      ? 'This view is restricted to accounts assigned to an Administrator role. Contact a system administrator if you require elevated access.'
      : 'Check that the backend server is reachable and retry loading the administrative overview.');

  const signInActionHtml = isAuth && (typeof ctx?.onAuthRequired === 'function' || typeof ctx?.onLogout === 'function')
    ? `<button type="button" class="btn tia-btn sm primary" data-action="auth-signin">${winccIcon('unlock', 12)} <span>Sign In</span></button>`
    : '';

  const switchScopeHtml = !isStandalone && state.scope === 'project'
    ? `<button type="button" class="btn tia-btn sm" data-scope-btn="builder">${winccIcon('feature-rbac', 12)} <span>Switch to Main System Builder Admin</span></button>`
    : '';

  return `
    <div class="panel tia-fieldset" style="padding:0;border-color:${isAuth ? '#df9a4c' : '#df8686'};">
      <div class="panel-head">
        <span class="pane-title">${winccIcon(isAuth ? 'warning' : 'error', 14)} ${escHtml(title)}</span>
        <span class="chip ${badgeClass}">${escHtml(badgeText)}</span>
      </div>
      <div class="panel-body">
        <div class="p4-live-err" style="${isAuth ? 'border-color:#df9a4c;border-left-color:#b8610d;background:#fef8ef;color:#8c4a0a;' : ''}">
          ${escHtml(err.message || title)}
        </div>
        <p class="p4ad-note" style="margin-top:8px;">${escHtml(guidance)}</p>
        <div class="p4ad-actions-row" style="margin-top:10px;margin-bottom:0;">
          <button type="button" class="btn tia-btn sm" data-action="refresh">${winccIcon('refresh', 12)} <span>Retry</span></button>
          ${signInActionHtml}
          ${switchScopeHtml}
        </div>
      </div>
    </div>`;
}

function renderNoProjectStateHtml(session) {
  const { isStandalone } = session;
  return `
    <div class="panel tia-fieldset" style="padding:0;">
      <div class="panel-head">
        <span class="pane-title">${winccIcon('project', 14)} Project Scope Required</span>
        <span class="chip warn">NO ACTIVE PROJECT</span>
      </div>
      <div class="panel-body">
        <div class="p4-live-empty">
          Select an existing SCADA project from the <strong>Active Project</strong> dropdown above to view and manage its per-project Admin Dashboard.
        </div>
        ${!isStandalone ? `
          <div class="p4ad-actions-row" style="margin-top:10px;margin-bottom:0;justify-content:center;">
            <button type="button" class="btn tia-btn sm primary" data-scope-btn="builder">${winccIcon('feature-rbac', 12)} <span>Open Main System Builder Admin</span></button>
          </div>` : ''}
      </div>
    </div>`;
}

function renderKpiStripHtml(session) {
  const { state } = session;
  const ov = state.overview || {};
  const counts = ov.counts || {};
  const isBuilderScope = state.scope === 'builder';

  const rolesTotal = Number(counts.rolesTotal ?? 0);
  const usersTotal = Number(counts.usersTotal ?? 0);
  const usersActive = Number(counts.usersActive ?? 0);
  const usersDisabled = Number(counts.usersDisabled ?? 0);
  const activeSessions = Number(counts.activeSessions ?? 0);
  const devicesTotal = Number(counts.devicesTotal ?? 0);
  const featuresTotal = Number(counts.featuresTotal ?? 0);
  const adminOnlyCount = Array.isArray(ov.adminOnlyFeatures) ? ov.adminOnlyFeatures.length : 0;

  const scopeValueHtml = isBuilderScope
    ? `${featuresTotal} <span style="font-size:12px;font-weight:500;color:var(--text-secondary);">features</span>`
    : `${devicesTotal} <span style="font-size:12px;font-weight:500;color:var(--text-secondary);">dev</span> · ${featuresTotal} <span style="font-size:12px;font-weight:500;color:var(--text-secondary);">feat</span>`;

  const scopeMetaText = isBuilderScope
    ? `${adminOnlyCount} admin-only features · Main Builder`
    : `${adminOnlyCount} admin-only features · ${ov.projectName || state.projectName || state.projectId}`;

  return `
    <div class="grid-4">
      <div class="kpi-card">
        <div class="kpi-label">
          <span>Configured Roles</span>
          <span class="chip cyan">RBAC</span>
        </div>
        <div class="kpi-value num">${rolesTotal}</div>
        <div class="kpi-meta">Seeded &amp; custom role definitions</div>
      </div>

      <div class="kpi-card">
        <div class="kpi-label">
          <span>User Accounts</span>
          <span class="chip ok">ACCOUNTS</span>
        </div>
        <div class="kpi-value num">${usersActive} <span style="font-size:12px;font-weight:500;color:var(--text-secondary);">active / ${usersTotal} total</span></div>
        <div class="kpi-meta">${usersDisabled} disabled</div>
      </div>

      <div class="kpi-card">
        <div class="kpi-label">
          <span>Active Sessions</span>
          <span class="chip ok">HTTPONLY · SCRYPT</span>
        </div>
        <div class="kpi-value num">${activeSessions}</div>
        <div class="kpi-meta">Server-side SQLite sessions · 24h TTL</div>
      </div>

      <div class="kpi-card">
        <div class="kpi-label">
          <span>Security Scope</span>
          <span class="chip">${isBuilderScope ? 'BUILDER' : 'PROJECT'}</span>
        </div>
        <div class="kpi-value num">${scopeValueHtml}</div>
        <div class="kpi-meta" title="${escHtml(scopeMetaText)}">${escHtml(scopeMetaText)}</div>
      </div>
    </div>`;
}

function renderBrandingPanelHtml(session) {
  const { state, isViewer } = session;
  const rawLogo = String(state.overview?.logo || '').trim();
  const hasCustomLogo = isSafeLogoDataUrl(rawLogo);
  const writeDisabled = state.logoSaving || isViewer;
  const viewerTitle = isViewer ? ' title="Disabled in Viewer (read-only) role"' : '';

  const previewHtml = hasCustomLogo
    ? `<img class="p4ad-logo-img" src="${escHtml(rawLogo)}" alt="Saved Login Brand Logo">`
    : renderDefaultMergeEmblemSvg();

  const noticeHtml = state.logoNotice
    ? `<div class="p4ad-status-slot"><div class="${state.logoNotice.type === 'ok' ? 'p4-live-ok' : 'p4-live-err'} p4ad-inline-msg">${winccIcon(state.logoNotice.type === 'ok' ? 'check' : 'error', 13)} <span>${escHtml(state.logoNotice.text)}</span></div></div>`
    : '';

  return `
    <div class="panel tia-fieldset" style="padding:0;margin-bottom:0;">
      <div class="panel-head">
        <span class="pane-title">${winccIcon('brand', 14)} Login Logo &amp; Branding</span>
        <span class="chip ${hasCustomLogo ? 'ok' : ''}">${hasCustomLogo ? 'CUSTOM LOGO' : 'DEFAULT NGX'}</span>
      </div>
      <div class="panel-body">
        <div class="p4ad-logo-stage" data-logo-preview>
          ${previewHtml}
        </div>

        <input
          type="file"
          accept="image/png,image/jpeg,image/webp"
          data-logo-file-input
          style="display:none;"
          aria-label="Upload login brand logo"
        >

        <div class="p4ad-actions-row">
          <button
            type="button"
            class="btn tia-btn primary"
            data-action="edit-logo"
            ${writeDisabled ? 'disabled' : ''}${viewerTitle}
          >${winccIcon('edit', 13)} <span>${state.logoSaving ? 'Saving Logo…' : 'Edit Logo'}</span></button>
          ${hasCustomLogo ? `
            <button
              type="button"
              class="btn tia-btn"
              data-action="reset-logo"
              ${writeDisabled ? 'disabled' : ''}${viewerTitle}
            >${winccIcon('refresh', 13)} <span>Reset to NGX</span></button>` : ''}
        </div>

        <div class="p4ad-note">
          Logo is saved in SQLite for this scope and displayed on the Login screen.<br>
          Accepted formats: <code>PNG</code>, <code>JPEG</code>, <code>WebP</code> · max <code>2 MB</code> · automatically fitted to <code>600×240</code> PNG.
        </div>

        ${noticeHtml}
      </div>
    </div>`;
}

function renderPasswordPanelHtml(session) {
  const { state, isViewer } = session;
  const defaultUsername = String(state.overview?.defaultUsername || 'admin').trim() || 'admin';
  const writeDisabled = state.passwordSaving || isViewer;
  const viewerTitle = isViewer ? ' title="Disabled in Viewer (read-only) role"' : '';
  const formVals = state.passwordForm;
  const newLen = formVals.newPassword.length;

  const noticeHtml = state.passwordNotice
    ? `<div class="p4ad-status-slot"><div class="${state.passwordNotice.type === 'ok' ? 'p4-live-ok' : 'p4-live-err'} p4ad-inline-msg">${winccIcon(state.passwordNotice.type === 'ok' ? 'check' : 'error', 13)} <span>${escHtml(state.passwordNotice.text)}</span></div></div>`
    : '';

  return `
    <div class="panel tia-fieldset" style="padding:0;margin-bottom:0;">
      <div class="panel-head">
        <span class="pane-title">${winccIcon('lock', 14)} Admin Password Management</span>
        <span class="chip cyan">SCRYPT · ${PASSWORD_MIN_LENGTH}–${PASSWORD_MAX_LENGTH} CHARS</span>
      </div>
      <div class="panel-body">
        <form class="p4ad-form" data-password-form novalidate>
          <div class="p4ad-field">
            <div class="p4ad-field-head">
              <label for="p4ad-cur-pwd">Current Password</label>
              <span class="p4ad-field-hint">Required</span>
            </div>
            <input
              id="p4ad-cur-pwd"
              class="input tia-input"
              type="password"
              name="currentPassword"
              autocomplete="current-password"
              required
              value="${escHtml(formVals.currentPassword)}"
              placeholder="Enter current password"
              ${writeDisabled ? 'disabled' : ''}
            >
          </div>

          <div class="p4ad-field">
            <div class="p4ad-field-head">
              <label for="p4ad-new-pwd">New Password</label>
              <span class="p4ad-field-hint" data-pwd-len-hint>${newLen > 0 ? `${newLen} / ${PASSWORD_MAX_LENGTH} chars` : `${PASSWORD_MIN_LENGTH}–${PASSWORD_MAX_LENGTH} chars`}</span>
            </div>
            <input
              id="p4ad-new-pwd"
              class="input tia-input"
              type="password"
              name="newPassword"
              autocomplete="new-password"
              required
              minlength="${PASSWORD_MIN_LENGTH}"
              maxlength="${PASSWORD_MAX_LENGTH}"
              value="${escHtml(formVals.newPassword)}"
              placeholder="Minimum ${PASSWORD_MIN_LENGTH} characters"
              ${writeDisabled ? 'disabled' : ''}
            >
          </div>

          <div class="p4ad-field">
            <div class="p4ad-field-head">
              <label for="p4ad-cfm-pwd">Confirm New Password</label>
              <span class="p4ad-field-hint">Must match</span>
            </div>
            <input
              id="p4ad-cfm-pwd"
              class="input tia-input"
              type="password"
              name="confirmPassword"
              autocomplete="new-password"
              required
              minlength="${PASSWORD_MIN_LENGTH}"
              maxlength="${PASSWORD_MAX_LENGTH}"
              value="${escHtml(formVals.confirmPassword)}"
              placeholder="Re-enter new password"
              ${writeDisabled ? 'disabled' : ''}
            >
          </div>

          <div class="p4ad-actions-row" style="margin-top:2px;margin-bottom:0;">
            <button
              type="submit"
              class="btn tia-btn primary"
              data-action="submit-password"
              ${writeDisabled ? 'disabled' : ''}${viewerTitle}
            >${winccIcon('check', 13)} <span>${state.passwordSaving ? 'Updating Password…' : 'Update Password'}</span></button>
          </div>
        </form>

        ${noticeHtml}

        <div class="p4ad-security-meta">
          Default seeded administrator username: <code>${escHtml(defaultUsername)}</code><br>
          All other active sessions for this account are automatically revoked when the password is changed.
        </div>
      </div>
    </div>`;
}

function renderShortcutsPanelHtml(session) {
  const { state } = session;
  const shortcuts = getShortcutItems(state.scope);

  return `
    <div class="panel tia-fieldset" style="padding:0;margin-bottom:0;">
      <div class="panel-head">
        <span class="pane-title">${winccIcon('features', 14)} Quick Administration Shortcuts</span>
        <span class="chip">${state.scope === 'builder' ? 'BUILDER NAVIGATION' : 'PROJECT NAVIGATION'}</span>
      </div>
      <div class="panel-body">
        <div class="p4ad-shortcut-grid">
          ${shortcuts.map((item) => `
            <button type="button" class="p4ad-shortcut-card" data-shortcut-id="${escHtml(item.id)}" title="Open ${escHtml(item.label)}">
              <div class="p4ad-shortcut-top">
                <span class="p4ad-shortcut-title">
                  ${winccIcon(item.iconName, 14)}
                  <span>${escHtml(item.label)}</span>
                </span>
                <span class="chip" style="min-height:17px;padding:0 5px;font-size:9px;">${escHtml(item.badge)}</span>
              </div>
              <div class="p4ad-shortcut-desc">${escHtml(item.desc)}</div>
              <div class="p4ad-shortcut-arrow"><span>Open</span> ${winccIcon('chevron-right', 11)}</div>
            </button>
          `).join('')}
        </div>
      </div>
    </div>`;
}

function renderBodyHtml(session) {
  const { state } = session;

  if (state.scope === 'project' && !state.projectId) {
    return renderNoProjectStateHtml(session);
  }

  if (state.error) {
    return renderAuthOrErrorStateHtml(session);
  }

  if (state.loading && !state.overview) {
    return `
      <div class="panel">
        <div class="panel-body" style="padding:18px;color:var(--text-muted);font-size:11.5px;">
          Loading Admin Dashboard overview for <strong>${escHtml(state.scope === 'builder' ? 'Main System Builder' : (state.projectName || state.projectId))}</strong>…
        </div>
      </div>`;
  }

  return `
    ${renderKpiStripHtml(session)}
    <div class="grid-2" style="margin-bottom:0;">
      ${renderBrandingPanelHtml(session)}
      ${renderPasswordPanelHtml(session)}
    </div>
    ${renderShortcutsPanelHtml(session)}
  `;
}

function render(session) {
  if (session.disposed || !session.pane) return;
  const { pane } = session;

  pane.innerHTML = `
    <div class="p4ad-root p4-live-host">
      ${renderTopBannerHtml(session)}
      ${renderViewHeaderHtml(session)}
      ${renderBodyHtml(session)}
    </div>
  `;

  bindEvents(session);
}

async function loadOverview(session, { silent = false } = {}) {
  if (session.disposed) return;
  const { state } = session;

  if (state.scope === 'project' && !state.projectId) {
    state.loading = false;
    state.overview = null;
    state.error = null;
    render(session);
    return;
  }

  abortControllerSafe(session.overviewController);
  const controller = new AbortController();
  session.overviewController = controller;

  if (!silent) {
    state.loading = true;
    state.error = null;
    render(session);
  }

  try {
    const data = state.scope === 'builder'
      ? await fetchBuilderAdminOverview({ signal: controller.signal })
      : await fetchProjectAdminOverview({ projectId: state.projectId }, { signal: controller.signal });

    if (session.disposed || controller.signal.aborted) return;

    state.overview = data;
    if (state.scope === 'project' && data?.projectName) {
      state.projectName = String(data.projectName);
    }
    state.error = null;
    state.loading = false;
    render(session);
  } catch (err) {
    if (session.disposed || controller.signal.aborted || isAbortError(err)) return;
    state.loading = false;
    state.overview = null;
    state.error = {
      status: Number(err?.status || 0),
      code: String(err?.code || ''),
      message: String(err?.message || 'Failed to load Admin Dashboard overview.'),
    };
    render(session);
  } finally {
    if (session.overviewController === controller) {
      session.overviewController = null;
    }
  }
}

async function handleLogoFileSelected(session, file) {
  if (session.disposed || session.isViewer || !file) return;
  const { state, ctx, pane } = session;

  const mime = String(file.type || '').toLowerCase();
  if (!ALLOWED_LOGO_MIMES.has(mime)) {
    state.logoNotice = {
      type: 'err',
      text: 'Invalid image format. Only PNG, JPEG, and WebP files are allowed (SVG is prohibited).',
    };
    render(session);
    return;
  }

  if (!Number.isFinite(file.size) || file.size <= 0) {
    state.logoNotice = { type: 'err', text: 'Selected image file is empty.' };
    render(session);
    return;
  }

  if (file.size > MAX_LOGO_FILE_BYTES) {
    state.logoNotice = {
      type: 'err',
      text: 'Selected image exceeds the 2 MB maximum file size.',
    };
    render(session);
    return;
  }

  abortControllerSafe(session.logoController);
  const controller = new AbortController();
  session.logoController = controller;

  state.logoSaving = true;
  state.logoNotice = null;
  render(session);

  try {
    const pngDataUrl = await resizeLogoFileToPngDataUrl(file, pane.ownerDocument || document);
    if (session.disposed || controller.signal.aborted) return;

    const res = state.scope === 'builder'
      ? await updateBuilderAdminLogo({ logo: pngDataUrl }, { signal: controller.signal })
      : await updateProjectAdminLogo({ projectId: state.projectId, logo: pngDataUrl }, { signal: controller.signal });

    if (session.disposed || controller.signal.aborted) return;

    const savedLogo = typeof res?.logo === 'string' ? res.logo : pngDataUrl;
    state.overview = { ...(state.overview || {}), logo: savedLogo };
    state.logoSaving = false;
    state.logoNotice = {
      type: 'ok',
      text: 'Login logo updated and saved to SQLite for this scope.',
    };
    notifyToast(ctx, 'Login logo saved.', 'ok');
    if (typeof ctx?.onLogoUpdated === 'function') {
      try {
        ctx.onLogoUpdated(savedLogo, state.scope);
      } catch {
        // Ignore callback errors
      }
    }
    render(session);
  } catch (err) {
    if (session.disposed || controller.signal.aborted || isAbortError(err)) return;
    state.logoSaving = false;
    if (err?.status === 401 || err?.status === 403) {
      state.error = {
        status: Number(err.status),
        code: String(err.code || ''),
        message: String(err.message || 'Authorization failed while updating logo.'),
      };
    } else {
      state.logoNotice = {
        type: 'err',
        text: String(err?.message || 'Failed to save login logo.'),
      };
    }
    render(session);
  } finally {
    if (session.logoController === controller) {
      session.logoController = null;
    }
  }
}

async function handleResetLogo(session) {
  if (session.disposed || session.isViewer) return;
  const { state, ctx } = session;

  abortControllerSafe(session.logoController);
  const controller = new AbortController();
  session.logoController = controller;

  state.logoSaving = true;
  state.logoNotice = null;
  render(session);

  try {
    await (state.scope === 'builder'
      ? updateBuilderAdminLogo({ logo: '' }, { signal: controller.signal })
      : updateProjectAdminLogo({ projectId: state.projectId, logo: '' }, { signal: controller.signal }));

    if (session.disposed || controller.signal.aborted) return;

    state.overview = { ...(state.overview || {}), logo: '' };
    state.logoSaving = false;
    state.logoNotice = {
      type: 'ok',
      text: 'Login logo reset to default MERGE SCADA (NGX) emblem.',
    };
    notifyToast(ctx, 'Login logo reset to default NGX emblem.', 'ok');
    if (typeof ctx?.onLogoUpdated === 'function') {
      try {
        ctx.onLogoUpdated('', state.scope);
      } catch {
        // Ignore callback errors
      }
    }
    render(session);
  } catch (err) {
    if (session.disposed || controller.signal.aborted || isAbortError(err)) return;
    state.logoSaving = false;
    if (err?.status === 401 || err?.status === 403) {
      state.error = {
        status: Number(err.status),
        code: String(err.code || ''),
        message: String(err.message || 'Authorization failed while resetting logo.'),
      };
    } else {
      state.logoNotice = {
        type: 'err',
        text: String(err?.message || 'Failed to reset login logo.'),
      };
    }
    render(session);
  } finally {
    if (session.logoController === controller) {
      session.logoController = null;
    }
  }
}

async function handlePasswordSubmit(session) {
  if (session.disposed || session.isViewer) return;
  const { state, ctx } = session;
  const { currentPassword, newPassword, confirmPassword } = state.passwordForm;

  if (!currentPassword) {
    state.passwordNotice = { type: 'err', text: 'Current password is required.' };
    render(session);
    return;
  }

  if (newPassword.includes('\0')) {
    state.passwordNotice = { type: 'err', text: 'New password contains invalid control characters.' };
    render(session);
    return;
  }

  if (newPassword.length < PASSWORD_MIN_LENGTH || newPassword.length > PASSWORD_MAX_LENGTH) {
    state.passwordNotice = {
      type: 'err',
      text: `New password must be between ${PASSWORD_MIN_LENGTH} and ${PASSWORD_MAX_LENGTH} characters.`,
    };
    render(session);
    return;
  }

  if (newPassword !== confirmPassword) {
    state.passwordNotice = { type: 'err', text: 'New password and confirmation do not match.' };
    render(session);
    return;
  }

  abortControllerSafe(session.passwordController);
  const controller = new AbortController();
  session.passwordController = controller;

  state.passwordSaving = true;
  state.passwordNotice = null;
  render(session);

  try {
    const res = state.scope === 'builder'
      ? await changeBuilderAdminPassword(
        { currentPassword, password: newPassword },
        { signal: controller.signal }
      )
      : await changeProjectAdminPassword(
        { projectId: state.projectId, currentPassword, password: newPassword },
        { signal: controller.signal }
      );

    if (session.disposed || controller.signal.aborted) return;

    state.passwordSaving = false;
    state.passwordForm = { currentPassword: '', newPassword: '', confirmPassword: '' };
    state.passwordNotice = {
      type: 'ok',
      text: String(res?.message || 'Password updated successfully. All other active sessions have been revoked.'),
    };
    notifyToast(ctx, 'Admin password updated.', 'ok');
    render(session);

    // Silently refresh active session count since other sessions were revoked
    void loadOverview(session, { silent: true });
  } catch (err) {
    if (session.disposed || controller.signal.aborted || isAbortError(err)) return;
    state.passwordSaving = false;
    state.passwordForm.currentPassword = '';
    if (err?.status === 401 && err?.code === 'UNAUTHORIZED') {
      state.error = {
        status: 401,
        code: String(err.code || ''),
        message: String(err.message || 'Authentication required.'),
      };
    } else if (err?.status === 403) {
      state.error = {
        status: 403,
        code: String(err.code || ''),
        message: String(err.message || 'Administrator privileges required.'),
      };
    } else {
      state.passwordNotice = {
        type: 'err',
        text: String(err?.message || 'Failed to update password.'),
      };
    }
    render(session);
  } finally {
    if (session.passwordController === controller) {
      session.passwordController = null;
    }
  }
}

function switchScope(session, nextScope) {
  if (session.disposed || session.isStandalone) return;
  const target = nextScope === 'builder' ? 'builder' : 'project';
  if (session.state.scope === target) return;

  abortControllerSafe(session.overviewController);
  abortControllerSafe(session.logoController);
  abortControllerSafe(session.passwordController);

  session.state.scope = target;
  session.state.overview = null;
  session.state.error = null;
  session.state.logoSaving = false;
  session.state.logoNotice = null;
  session.state.passwordSaving = false;
  session.state.passwordNotice = null;
  session.state.passwordForm = { currentPassword: '', newPassword: '', confirmPassword: '' };

  void loadOverview(session);
}

function bindEvents(session) {
  const { pane, ctx, isStandalone, state } = session;

  // Project banner selector (locked in standalone mode)
  const projSelect = pane.querySelector('[data-p4-proj-select]');
  if (projSelect) {
    if (isStandalone) {
      projSelect.disabled = true;
    } else {
      bindProjectSelector(pane, state.projects, (proj) => {
        if (session.disposed) return;
        const nextId = String(proj?.id || '').trim();
        const nextName = String(proj?.name || nextId).trim();
        if (typeof ctx?.selectLiveProject === 'function') {
          ctx.selectLiveProject(proj);
        }
        state.projectId = nextId;
        state.projectName = nextName;
        state.overview = null;
        state.error = null;
        state.logoNotice = null;
        state.passwordNotice = null;
        void loadOverview(session);
      });
    }
  }

  // Scope Switcher buttons (Builder mode only)
  pane.querySelectorAll('[data-scope-btn]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextScope = String(btn.getAttribute('data-scope-btn') || '');
      switchScope(session, nextScope);
    });
  });

  // Refresh / Retry
  pane.querySelectorAll('[data-action="refresh"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      void loadOverview(session);
    });
  });

  // Sign Out
  const logoutBtn = pane.querySelector('[data-action="logout"]');
  if (logoutBtn && typeof ctx?.onLogout === 'function') {
    logoutBtn.addEventListener('click', () => {
      ctx.onLogout();
    });
  }

  // Auth Sign-In action (on 401 panel)
  const signInBtn = pane.querySelector('[data-action="auth-signin"]');
  if (signInBtn) {
    signInBtn.addEventListener('click', () => {
      if (typeof ctx?.onAuthRequired === 'function') {
        ctx.onAuthRequired();
      } else if (typeof ctx?.onLogout === 'function') {
        ctx.onLogout();
      }
    });
  }

  // Logo upload & reset
  const fileInput = pane.querySelector('[data-logo-file-input]');
  const editLogoBtn = pane.querySelector('[data-action="edit-logo"]');
  if (editLogoBtn && fileInput) {
    editLogoBtn.addEventListener('click', () => {
      if (session.isViewer || state.logoSaving) return;
      fileInput.value = '';
      fileInput.click();
    });
    fileInput.addEventListener('change', () => {
      const file = fileInput.files && fileInput.files[0];
      fileInput.value = '';
      if (file) {
        void handleLogoFileSelected(session, file);
      }
    });
  }

  const resetLogoBtn = pane.querySelector('[data-action="reset-logo"]');
  if (resetLogoBtn) {
    resetLogoBtn.addEventListener('click', () => {
      void handleResetLogo(session);
    });
  }

  // Password form
  const pwdForm = pane.querySelector('[data-password-form]');
  if (pwdForm) {
    const curInput = pwdForm.querySelector('input[name="currentPassword"]');
    const newInput = pwdForm.querySelector('input[name="newPassword"]');
    const cfmInput = pwdForm.querySelector('input[name="confirmPassword"]');
    const lenHint = pwdForm.querySelector('[data-pwd-len-hint]');

    curInput?.addEventListener('input', () => {
      state.passwordForm.currentPassword = curInput.value;
    });
    newInput?.addEventListener('input', () => {
      state.passwordForm.newPassword = newInput.value;
      if (lenHint) {
        const len = newInput.value.length;
        lenHint.textContent = len > 0
          ? `${len} / ${PASSWORD_MAX_LENGTH} chars`
          : `${PASSWORD_MIN_LENGTH}–${PASSWORD_MAX_LENGTH} chars`;
      }
    });
    cfmInput?.addEventListener('input', () => {
      state.passwordForm.confirmPassword = cfmInput.value;
    });

    pwdForm.addEventListener('submit', (ev) => {
      ev.preventDefault();
      state.passwordForm.currentPassword = curInput ? curInput.value : '';
      state.passwordForm.newPassword = newInput ? newInput.value : '';
      state.passwordForm.confirmPassword = cfmInput ? cfmInput.value : '';
      void handlePasswordSubmit(session);
    });
  }

  // Quick Administration Shortcuts
  pane.querySelectorAll('[data-shortcut-id]').forEach((card) => {
    card.addEventListener('click', () => {
      const targetId = String(card.getAttribute('data-shortcut-id') || '').trim();
      if (targetId) {
        navigateToShortcut(session, targetId);
      }
    });
  });
}

async function hydrateProjectsIfNeeded(session) {
  if (session.disposed || session.isStandalone || session.state.projects.length > 0) return;
  const controller = new AbortController();
  session.projectsController = controller;
  try {
    const list = await fetchLiveProjects(controller.signal);
    if (session.disposed || controller.signal.aborted) return;
    if (Array.isArray(list) && list.length > 0) {
      session.state.projects = list;
      if (session.state.projectId) {
        const match = list.find((p) => p.id === session.state.projectId);
        if (match?.name) session.state.projectName = match.name;
      }
      if (session.state.scope === 'project') {
        render(session);
      }
    }
  } catch (err) {
    if (!isAbortError(err)) {
      // Non-fatal: keep existing project state
    }
  } finally {
    if (session.projectsController === controller) {
      session.projectsController = null;
    }
  }
}

export function unmountModule(pane) {
  if (!pane) return;
  const session = paneSessions.get(pane);
  if (session) {
    clearSessionResources(session);
    paneSessions.delete(pane);
  }
}

export async function renderModule(pane, ctx = {}) {
  if (!pane) return;
  unmountModule(pane);
  const ownerDoc = pane.ownerDocument || document;
  ensureP4LiveShellStyles(ownerDoc);
  ensureAdminDashboardStyles(ownerDoc);

  const session = createSession(pane, ctx);
  paneSessions.set(pane, session);

  render(session);
  void hydrateProjectsIfNeeded(session);
  await loadOverview(session);
}
