// Thin Lifecycle Orchestrator for P4 Live Project Modules.
// Dynamically loads each independent section module under /modules/p4-live/<section>/ui.js
// with strict mount/unmount isolation and zero cross-module dependencies.

import { ensureP4LiveShellStyles, escHtml, fetchLiveProjects } from './contracts/hostBridge.js';
import {
  attachLiveInspector,
  getInspectedDeviceId,
  isInspectorOpen,
  openLiveInspector,
  registerSectionBridge,
  renderCurrentInspector,
  setInspectedDevice,
  stopLiveInspector,
  syncExternalSnapshot,
  unregisterSectionBridge,
} from './inspector.js';

const SECTION_MODULES = Object.freeze({
  overview: './overview/ui.js',
  console: './studio/ui.js',
  alarms: './alarms/ui.js',
  historian: './historian/ui.js',
  reports: './reports/ui.js',
  recipes: './recipes/ui.js',
  'ask-ai': '../ask-ai/ui.js',
  'device-config': './device-config/ui.js',
  'tag-list': './tag-list/ui.js',
  'role-management': './role-management/ui.js',
  'user-management': './user-management/ui.js',
  'admin-dashboard': './admin-dashboard/ui.js',
});

export const P4_LIVE_VIEW_IDS = Object.freeze(Object.keys(SECTION_MODULES));

const mountedState = new Map(); // viewId -> { seq, container, cleanup, projectId, role, controller }
let mountSeqCounter = 0;

export function isP4LiveView(viewId) {
  return Object.prototype.hasOwnProperty.call(SECTION_MODULES, viewId);
}

export function unmountP4Live(viewId) {
  const entry = mountedState.get(viewId);
  if (!entry) return;
  if (entry.controller) {
    try { entry.controller.abort(); } catch { /* ignore abort error */ }
  }
  if (typeof entry.cleanup === 'function') {
    try { entry.cleanup(); } catch { /* ignore cleanup error */ }
  }
  entry.cleanup = null;
  entry.controller = null;
  entry.projectId = null;
  entry.role = null;
  mountedState.delete(viewId);
}

export function unmountAllP4Live(exceptViewId = null) {
  for (const vid of [...mountedState.keys()]) {
    if (exceptViewId && vid === exceptViewId) continue;
    unmountP4Live(vid);
  }
  if (!exceptViewId) {
    stopLiveInspector();
  }
}

const INSPECTOR_SKIP_VIEWS = new Set(['role-management', 'user-management', 'admin-dashboard']);

export async function mountP4Live(viewId, container, hostCtx = {}) {
  if (!isP4LiveView(viewId) || !container) return;
  ensureP4LiveShellStyles(container.ownerDocument || document);

  const prev = mountedState.get(viewId);
  const currentProjectId = String(
    (typeof hostCtx.getProjectId === 'function' ? hostCtx.getProjectId() : hostCtx.projectId) || ''
  ).trim();
  const currentRole = String(
    (typeof hostCtx.getRole === 'function' ? hostCtx.getRole() : hostCtx.role) || 'operator'
  ).toLowerCase();
  const forceRemount = Boolean(hostCtx.forceRemount);

  // Skip redundant remount if already mounted for the same view, project, and RBAC role
  if (
    !forceRemount
    && prev
    && prev.container === container
    && prev.projectId === currentProjectId
    && prev.role === currentRole
    && prev.cleanup
  ) {
    return;
  }

  if (INSPECTOR_SKIP_VIEWS.has(viewId)) {
    stopLiveInspector();
  }

  unmountP4Live(viewId);
  const seq = ++mountSeqCounter;
  const controller = new AbortController();
  const record = { seq, container, cleanup: null, projectId: currentProjectId, role: currentRole, controller };
  mountedState.set(viewId, record);

  const modulePath = SECTION_MODULES[viewId];
  container.innerHTML = `
    <div class="panel">
      <div class="panel-body" style="padding:14px;color:var(--text-muted);font-size:11.5px;">
        Loading Live Project module for <strong>${escHtml(viewId)}</strong>…
      </div>
    </div>`;

  try {
    const mod = await import(modulePath);
    if (mountedState.get(viewId)?.seq !== seq || controller.signal.aborted) return;
    if (typeof mod?.renderModule !== 'function') {
      throw new Error(`Module ${modulePath} does not export renderModule().`);
    }

    // Auto-discover available projects once so the user can pick one seamlessly if none is open yet
    const projects = await fetchLiveProjects(controller.signal);
    if (mountedState.get(viewId)?.seq !== seq || controller.signal.aborted) return;

    let effectiveProjectId = currentProjectId;
    let effectiveProjectName = String(
      (typeof hostCtx.getProjectName === 'function' ? hostCtx.getProjectName() : hostCtx.projectName) || ''
    ).trim();

    if (!effectiveProjectId && hostCtx.allowAutoSelectFirst && projects.length > 0) {
      effectiveProjectId = projects[0].id;
      effectiveProjectName = projects[0].name || projects[0].id;
      if (typeof hostCtx.onAutoSelectLiveProject === 'function') {
        hostCtx.onAutoSelectLiveProject(projects[0]);
      }
      record.projectId = effectiveProjectId;
    }

    if (!INSPECTOR_SKIP_VIEWS.has(viewId) && effectiveProjectId) {
      attachLiveInspector({
        sectionId: viewId,
        projectId: effectiveProjectId,
        projectName: effectiveProjectName,
        role: currentRole,
        inspector: hostCtx.inspector,
        openP4LiveSection: hostCtx.openP4LiveSection,
      });
    } else {
      stopLiveInspector();
    }

    const liveInspector = Object.freeze({
      getDeviceId: getInspectedDeviceId,
      setDevice: setInspectedDevice,
      syncSnapshot: syncExternalSnapshot,
      refreshView: renderCurrentInspector,
      isOpen: isInspectorOpen,
      open: openLiveInspector,
      registerBridge: (handlers) => registerSectionBridge(viewId, handlers),
      unregisterBridge: () => unregisterSectionBridge(viewId),
    });

    const modCtx = {
      ...hostCtx,
      liveInspector,
      projectId: effectiveProjectId,
      runtimeProjectId: effectiveProjectId,
      projectName: effectiveProjectName,
      projects,
      getProjectId: () => {
        const live = typeof hostCtx.getProjectId === 'function' ? hostCtx.getProjectId() : '';
        return String(live || effectiveProjectId || '').trim();
      },
      getProjectName: () => {
        const live = typeof hostCtx.getProjectName === 'function' ? hostCtx.getProjectName() : '';
        return String(live || effectiveProjectName || effectiveProjectId || '').trim();
      },
      selectLiveProject: (proj) => {
        if (typeof hostCtx.onSelectLiveProject === 'function') {
          hostCtx.onSelectLiveProject(proj, viewId);
        } else {
          void mountP4Live(viewId, container, {
            ...hostCtx,
            projectId: proj?.id || '',
            projectName: proj?.name || '',
            forceRemount: true,
          });
        }
      },
    };

    if (typeof mod.unmountModule === 'function') {
      record.cleanup = () => mod.unmountModule(container);
    }

    await mod.renderModule(container, modCtx);
    const activeEntry = mountedState.get(viewId);
    if (activeEntry?.seq !== seq) {
      // Only unmount container if no newer mount now owns it (prevents clobbering a concurrent replacement mount)
      const containerOwnedByNewer = [...mountedState.values()].some((e) => e.container === container && e.seq !== seq);
      if (!containerOwnedByNewer && typeof mod.unmountModule === 'function') {
        try { mod.unmountModule(container); } catch { /* ignore */ }
      }
    }
  } catch (err) {
    if (mountedState.get(viewId)?.seq !== seq) return;
    container.innerHTML = `
      <div class="panel" style="border-color:var(--alarm-crit-border);">
        <div class="panel-head">
          <span class="pane-title">Live Project Module Error · ${escHtml(viewId)}</span>
          <button type="button" class="btn sm" data-p4-retry>Retry</button>
        </div>
        <div class="panel-body" style="color:var(--alarm-crit);font-size:11.5px;">
          ${escHtml(err?.message || 'Failed to load P4 live module.')}
        </div>
      </div>`;
    container.querySelector('[data-p4-retry]')?.addEventListener('click', () => {
      void mountP4Live(viewId, container, { ...hostCtx, forceRemount: true });
    });
  }
}
