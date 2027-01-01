// Independent Modular Sidebar Renderer for Live Project P4 Ops.
// Renders right under "P4 · Reports & Shift" ONLY when an Existing Project is opened.
// First entry (no active project) renders empty — keeping initial demo UI 100% untouched.
// ZERO imports from /js/store.js, ZERO business logic.

import { apiJson, escHtml } from './contracts/hostBridge.js';

export const P4_LIVE_SIDEBAR_ITEMS = Object.freeze([
  {
    id: 'overview',
    label: 'Runtime Overview',
    shortBadge: 'LIVE',
    title: 'Real-Time Overview & Tag Directory (Live Project Data)',
    icon: '<rect x="1.5" y="1.5" width="5.5" height="5.5"/><rect x="9" y="1.5" width="5.5" height="5.5"/><rect x="1.5" y="9" width="5.5" height="5.5"/><rect x="9" y="9" width="5.5" height="5.5"/>',
  },
  {
    id: 'console',
    label: 'Studio 2D / 3D',
    shortBadge: 'LIVE',
    title: 'Live Project 2D Synoptic, Build Design 2D/3D Studio & Telemetry Table',
    icon: '<rect x="1.5" y="2.5" width="13" height="9"/><line x1="5" y1="14" x2="11" y2="14"/><polyline points="3.5,8.5 6,6 8.5,8 12.5,4.5"/>',
  },
  {
    id: 'alarms',
    label: 'Alarms & Log',
    shortBadge: 'LIVE',
    title: 'ISA-18.2 Alarm Setup, Triggered Monitoring & Alarm Log (Live Project)',
    icon: '<polygon points="8,2 14.5,13.5 1.5,13.5"/><line x1="8" y1="6.5" x2="8" y2="9.5"/><circle cx="8" cy="11.5" r="0.6" fill="currentColor"/>',
  },
  {
    id: 'historian',
    label: 'History & Trends',
    shortBadge: 'LIVE',
    title: 'Live/Historical Single & Multi-Device Trends + SQLite WAL Historian',
    icon: '<line x1="2" y1="13.5" x2="14.5" y2="13.5"/><line x1="2" y1="2" x2="2" y2="13.5"/><polyline points="3.5,10.5 6.5,7 9.5,8.5 13.5,4"/>',
  },
  {
    id: 'reports',
    label: 'Reports & Events',
    shortBadge: 'LIVE',
    title: 'Live Reports (XLSX/PDF/CSV), Scheduler & Immutable Event Log / Event Report',
    icon: '<path d="M3.5 1.5h6l3 3v10h-9z"/><polyline points="9.5,1.5 9.5,4.5 12.5,4.5"/><line x1="5.5" y1="8" x2="10.5" y2="8"/><line x1="5.5" y1="11" x2="9" y2="11"/>',
  },
  {
    id: 'recipes',
    label: 'Recipes',
    shortBadge: 'LIVE',
    title: 'ISA-88 Recipe Templates, Versioned Setpoints, Interlock-Guarded PLC Download/Upload & Batch Audit',
    icon: '<path d="M5.5 2h5M6.5 2v4.2L3.2 12.2a1.2 1.2 0 0 0 1 1.8h7.6a1.2 1.2 0 0 0 1-1.8L9.5 6.2V2"/><line x1="4.8" y1="10.2" x2="11.2" y2="10.2"/>',
  },
  {
    id: 'ask-ai',
    label: 'Ask AI',
    shortBadge: 'AI · RO',
    title: 'Read-Only SCADA AI Assistant with Full-Tag RAG, ISA-95/ISA-18.2/OPC-UA Analytics & Handover Cleanup',
    icon: '<path d="M8 2l1.6 3.9L13.5 7.5l-3.9 1.6L8 13l-1.6-3.9L2.5 7.5l3.9-1.6L8 2z"/>',
  },
  {
    id: 'tag-list',
    label: 'Tag List Management',
    shortBadge: 'LIVE',
    title: 'High-Scale Searchable Tag Directory, Live Quality, Notes & CSV/JSON Export',
    icon: '<line x1="3" y1="4" x2="13" y2="4"/><line x1="3" y1="8" x2="13" y2="8"/><line x1="3" y1="12" x2="10" y2="12"/>',
  },
]);

export const P4_LIVE_ADMIN_ITEMS = Object.freeze([
  {
    id: 'device-config',
    label: 'Device Config',
    shortBadge: 'ADMIN',
    title: 'Per-Project Field Device Inventory, Protocols, Custom Columns & Tag Limits (Admin Only)',
    icon: '<rect x="2" y="2" width="12" height="12" rx="1.5"/><line x1="2" y1="6" x2="14" y2="6"/><line x1="6" y1="6" x2="6" y2="14"/>',
  },
  {
    id: 'role-management',
    label: 'Role Management',
    shortBadge: 'ADMIN',
    title: 'Create & Manage Roles for Project RBAC and Main System Builder',
    icon: '<path d="M8 1.5l5.5 2.2v4.3c0 3.2-2.2 5.4-5.5 6.5-3.3-1.1-5.5-3.3-5.5-6.5V3.7z"/>',
  },
  {
    id: 'user-management',
    label: 'User Management',
    shortBadge: 'ADMIN',
    title: 'Create Users & Assign Roles, Feature Access & Device Access',
    icon: '<circle cx="6.2" cy="5.2" r="2.5"/><path d="M2 13.5c.4-2.5 2-4 4.2-4s3.8 1.5 4.2 4"/><circle cx="11.5" cy="6" r="1.8"/><path d="M10.8 9.8c1.5.2 2.7 1.3 3.2 3.4"/>',
  },
  {
    id: 'admin-dashboard',
    label: 'Admin Dashboard',
    shortBadge: 'ADMIN',
    title: 'Login Logo Branding, Admin Password Management & RBAC Security Overview',
    icon: '<rect x="2" y="2" width="12" height="12" rx="1.5"/><path d="M5 10.5V7.5M8 10.5V5.5M11 10.5V8.5"/>',
  },
]);

let sidebarRenderSeq = 0;

export function syncP4LiveSidebarActive(hostEl, { isActiveView = false, activeSectionId = '' } = {}) {
  if (!hostEl) return;
  hostEl.querySelectorAll('[data-p4-live-nav]').forEach((btn) => {
    btn.classList.toggle('active', Boolean(isActiveView && btn.dataset.p4LiveNav === activeSectionId));
  });
}

const SIDEBAR_FEATURE_ALIAS = Object.freeze({
  overview: 'overview',
  console: 'studio',
  alarms: 'alarms',
  historian: 'historian',
  reports: 'reports',
  recipes: 'recipes',
  'ask-ai': 'ask-ai',
  'tag-list': 'tag-list',
});

export async function renderP4LiveSidebar(
  hostEl,
  {
    project = null,
    isActiveView = false,
    activeSectionId = '',
    isAdmin = false,
    allowedFeatures = null,
    onOpenSection = null,
    getCurrentProjectId = null,
  } = {}
) {
  if (!hostEl) return;
  const seq = ++sidebarRenderSeq;

  const projectId = String(project?.id || '').trim();
  if (!projectId) {
    hostEl.innerHTML = '';
    return;
  }

  const projectName = String(project?.name || projectId).trim();
  const featureSet = Array.isArray(allowedFeatures)
    ? new Set(allowedFeatures.map((f) => String(f || '').trim()))
    : (allowedFeatures instanceof Set ? allowedFeatures : null);
  const visibleOpsItems = isAdmin || !featureSet
    ? P4_LIVE_SIDEBAR_ITEMS
    : P4_LIVE_SIDEBAR_ITEMS.filter((item) => {
        const key = SIDEBAR_FEATURE_ALIAS[item.id] || item.id;
        return featureSet.has(key) || featureSet.has(item.id);
      });

  const renderMarkup = (activeAlarmCount = 0) => {
    const adminGroupHtml = isAdmin
      ? `
      <div class="sb-group" title="RBAC & Administration · ${escHtml(projectName)}" style="margin-top:6px;border-top:1px solid var(--border-hairline);padding-top:7px;color:var(--text-secondary);">
        LIVE ADMIN · ${escHtml(projectName)}
      </div>
      ${P4_LIVE_ADMIN_ITEMS.map((item) => {
        const isActive = Boolean(isActiveView && activeSectionId === item.id);
        return `
          <button type="button" class="sb-item ${isActive ? 'active' : ''}" data-p4-live-nav="${escHtml(item.id)}" title="${escHtml(item.title)}">
            <span class="sb-item-left">
              <svg data-p4-live-icon width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" style="flex-shrink:0;color:var(--flow-cyan);opacity:0.95;">${item.icon}</svg>
              <span class="sb-item-label">${escHtml(item.label)}</span>
            </span>
            <span data-p4-live-badge><span class="num" style="font-size:9px;color:var(--flow-cyan);white-space:nowrap;flex-shrink:0;">${escHtml(item.shortBadge)}</span></span>
          </button>`;
      }).join('')}`
      : '';

    const opsGroupHtml = visibleOpsItems.length > 0
      ? `
      <div class="sb-group" title="Live Real-Time Project Runtime · ${escHtml(projectName)}" style="margin-top:6px;border-top:1px solid var(--flow-cyan-border);padding-top:7px;color:var(--flow-cyan);">
        LIVE OPS · ${escHtml(projectName)}
      </div>
      ${visibleOpsItems.map((item) => {
        const isActive = Boolean(isActiveView && activeSectionId === item.id);
        const isAlarmCrit = item.id === 'alarms' && activeAlarmCount > 0;
        const badgeHtml = isAlarmCrit
          ? `<span class="chip crit num" style="padding:0 5px;font-size:9px;line-height:15px;">${activeAlarmCount}</span>`
          : `<span class="num" style="font-size:9px;color:var(--status-ok);white-space:nowrap;flex-shrink:0;">${escHtml(item.shortBadge)}</span>`;
        return `
          <button type="button" class="sb-item ${isActive ? 'active' : ''}" data-p4-live-nav="${escHtml(item.id)}" title="${escHtml(item.title)}">
            <span class="sb-item-left">
              <svg data-p4-live-icon width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" style="flex-shrink:0;color:${isAlarmCrit ? 'var(--alarm-crit)' : 'var(--flow-cyan)'};opacity:0.95;">${item.icon}</svg>
              <span class="sb-item-label">${escHtml(item.label)}</span>
            </span>
            <span data-p4-live-badge>${badgeHtml}</span>
          </button>`;
      }).join('')}`
      : '';

    hostEl.innerHTML = `${opsGroupHtml}${adminGroupHtml}`;

    hostEl.querySelectorAll('[data-p4-live-nav]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const secId = String(btn.dataset.p4LiveNav || '').trim();
        if (secId && typeof onOpenSection === 'function') {
          onOpenSection(secId);
        }
      });
    });
  };

  // Render immediately so sidebar updates without waiting on network latency
  renderMarkup(0);

  // Hydrate active alarm count badge in-place (preserves live .active highlight & listeners)
  try {
    const summary = await apiJson(`/api/modules/project/${encodeURIComponent(projectId)}/summary`);
    if (seq !== sidebarRenderSeq) return;
    if (typeof getCurrentProjectId === 'function' && String(getCurrentProjectId() || '').trim() !== projectId) return;
    const activeAlarms = Number(summary?.activeAlarmCount || 0);
    if (activeAlarms > 0) {
      const almBtn = hostEl.querySelector('[data-p4-live-nav="alarms"]');
      const iconEl = almBtn?.querySelector('[data-p4-live-icon]');
      const badgeHost = almBtn?.querySelector('[data-p4-live-badge]');
      if (iconEl) iconEl.style.color = 'var(--alarm-crit)';
      if (badgeHost) {
        badgeHost.innerHTML = `<span class="chip crit num" style="padding:0 5px;font-size:9px;line-height:15px;">${activeAlarms}</span>`;
      }
    }
  } catch {
    // Keep immediate render cleanly if summary endpoint is temporarily unreachable
  }
}
