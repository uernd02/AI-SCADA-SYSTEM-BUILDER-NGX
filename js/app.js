// NGX-3 Main Orchestrator: Progressive Personas, Dual Themes (SVG Chrome), Complete EN/বাংলা i18n,
// Hero Inspector, Machined DVR + Incident Pips, Real PBKDF2 Auth Lock, ISA-18.2 Alarm Modal,
// Revision Diff Modal, QR/NFC Field Asset Scanner, Multi-Monitor Popouts (BroadcastChannel) & Mobile Nav

import { MODULES, SITE_BLUEPRINTS } from './data.js';
import {
  state, savePref, isAssetAllowed, getEffectiveQuality, getEffectiveSnapshot,
  getEffectiveSeries, switchSite, loadChillerCascadeReplay, togglePinTag,
  lockSession, unlockSession, loginToBackend, switchRoleWithBackend, hydrateFromBackend, syncFatFlagsToBackend,
  raiseAlarm, ackAlarm, shelveAlarm, rollbackToRevision, logAudit,
  getActiveClientProject, getActiveBlueprint, saveAndActivateBuilderProject,
  selectBuilderProject, updateActiveProjectWorkspaceState, openBuilderForEdit, openBuilderForNew,
  restoreActiveProjectSync, persistActiveCadDraft,
  subscribe, notify, showToast, startSimulator,
} from './store.js';
import { escHtml, renderMAI, playAlarmChime, tr } from './utils.js';
import { twin3D } from './twin3d.js';
import { renderCopilot, handleCopilotQuery } from './copilot.js';
import { renderBuilder } from './views-builder.js';
import { renderDeployFleet } from './views-parts78.js';
import {
  renderOverview, patchOverview, renderConsole, patchConsole,
  renderAlarms, patchAlarmsTick, renderHistorian, patchHistorianTick, renderReports,
} from './views-ops.js';
import { renderStudio, renderDesigner, patchDesignerTick } from './views-eng.js';
import { renderCatalog } from './view-merge-catalog.js';
import { renderCommProtocol } from './view-merge-protocols.js';
import { renderCollectors, patchCollectorsTick } from './view-merge-comm.js';
import { renderExistingProjects } from './view-existing-projects.js';
import { renderDeviceConfig } from './view-device-config.js';
import { renderSubScadaAssign } from './view-sub-scada-assign.js';
import {
  openAgentSettingsModal,
  fetchAgentSettingsSummary,
  getCachedAgentSettings,
} from './view-agent-settings.js';
import {
  openStandaloneRunnerModal,
  syncStandaloneRunnerStatus,
} from './view-standalone-runner.js';
import { renderAdmin } from './views-gov.js';
import {
  renderFleetGis, renderEnterpriseOps, renderCyberVision, patchEnterpriseTick,
} from './views-enterprise.js';
import {
  isP4LiveView, mountP4Live, unmountAllP4Live,
} from '../modules/p4-live/host.js';
import {
  renderP4LiveSidebar, syncP4LiveSidebarActive,
} from '../modules/p4-live/sidebar.js';
import { runBuilderAuthGate } from '../modules/builder-auth/bootGate.js';
import { initWinccShell, winccLogInfo } from './wincc-shell.js';
import { winccIcon } from './wincc-icons.js';
const patchCatalogDynamic = () => {};

const SUN_SVG = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="8" cy="8" r="3"/><line x1="8" y1="1.5" x2="8" y2="3.2"/><line x1="8" y1="12.8" x2="8" y2="14.5"/><line x1="1.5" y1="8" x2="3.2" y2="8"/><line x1="12.8" y1="8" x2="14.5" y2="8"/><line x1="3.4" y1="3.4" x2="4.6" y2="4.6"/><line x1="11.4" y1="11.4" x2="12.6" y2="12.6"/><line x1="12.6" y1="3.4" x2="11.4" y2="4.6"/><line x1="4.6" y1="11.4" x2="3.4" y2="12.6"/></svg>';
const MOON_SVG = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M13.2 10.2A5.6 5.6 0 0 1 5.8 2.8a5.6 5.6 0 1 0 7.4 7.4z"/></svg>';
const AUDIO_MUTED_SVG = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><polygon points="2.5,6 5.5,6 9,3 9,13 5.5,10 2.5,10"/><line x1="11.5" y1="6" x2="14.5" y2="10"/><line x1="14.5" y1="6" x2="11.5" y2="10"/></svg>';
const AUDIO_LIVE_SVG = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><polygon points="2.5,6 5.5,6 9,3 9,13 5.5,10 2.5,10"/><path d="M11.5 5.5a3.5 3.5 0 0 1 0 5"/><path d="M13.5 3.8a6 6 0 0 1 0 8.4"/></svg>';

// ==================== POPOUT MODE & BROADCASTCHANNEL SYNC ====================
const POPOUT_KIND = (() => {
  try {
    const p = new URLSearchParams(window.location.search).get('popout');
    return ['3d', 'alarms', 'trends'].includes(p) ? p : null;
  } catch {
    return null;
  }
})();

const bcChannel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('ngx-scada-v3') : null;
const bcSenderId = 'win-' + Math.random().toString(36).slice(2, 9);
let receivingBc = false;

function broadcastSync(type, payload = {}) {
  if (!bcChannel || receivingBc) return;
  try {
    bcChannel.postMessage({ sender: bcSenderId, type, ts: Date.now(), ...payload });
  } catch { /* ignore */ }
}

function buildFullSyncPayload() {
  return {
    siteId: state.activeSite,
    selectedGisSiteId: state.selectedGisSiteId,
    selectedAsset: state.selectedAsset,
    theme: state.theme,
    lang: state.lang,
    dvrMode: state.dvrMode,
    dvrCursor: state.dvrCursor,
    dvrPlaying: state.dvrPlaying,
    alarms: state.alarms,
    flags: {
      pgOffline: state.pgOffline,
      rs485Fault: state.rs485Fault,
      chillerOvertemp: state.chillerOvertemp,
      connectionDegraded: state.connectionDegraded,
      collectorBrownout: state.collectorBrownout,
    },
  };
}

function openPopout(kind = '3d') {
  const valid = ['3d', 'alarms', 'trends'].includes(kind) ? kind : '3d';
  const url = `/?popout=${encodeURIComponent(valid)}`;
  const win = window.open(url, `ngx-popout-${valid}`, 'width=1120,height=740,menubar=no,toolbar=no,location=no');
  if (!win) {
    showToast(`Popout blocked by browser — allow popups or open ${url} manually.`);
  } else {
    showToast(`Opened synced multi-monitor popout: ${valid.toUpperCase()} (BroadcastChannel ngx-scada-v3).`);
    setTimeout(() => broadcastSync('FULL_SYNC', buildFullSyncPayload()), 650);
  }
}

let welcomeDbStats = { loaded: false, projectCount: null, catalogCount: null };

function renderWelcome(pane, ctxArg) {
  if (!pane) return;
  const user = builderAuthSession.user || null;
  const roleLabel = user ? String(user.role || (user.is_admin ? 'Admin' : 'User')) : '—';
  const aiLabel = formatAgentProviderShortLabel(getCachedAgentSettings());
  const activeProj = window.__mergeActiveAiProject || null;

  pane.innerHTML = `
    <div style="max-width:980px;margin:0 auto;display:flex;flex-direction:column;gap:10px;">
      <div class="tia-alert-banner info" style="margin-bottom:0;">
        <div style="display:flex;align-items:center;gap:8px;min-width:0;">
          <span class="tia-icon-info" style="display:inline-flex;">${winccIcon('brand', 20)}</span>
          <div>
            <div style="font-size:13px;font-weight:700;color:#1d242e;">MERGE AI SCADA SYSTEM BUILDER · Engineering Start Workspace</div>
            <div style="font-size:11px;color:#4a5869;">Real SQLite persistence &amp; live industrial device Read/Write I/O — select an engineering task below to begin.</div>
          </div>
        </div>
        <span class="tia-badge ok">SQLITE CONNECTED</span>
      </div>

      ${activeProj ? `
        <div class="tia-alert-banner ok" style="margin-bottom:0;">
          <div style="display:flex;align-items:center;gap:6px;">
            ${winccIcon('project', 14)}
            <span>Active Project: <strong>${escHtml(activeProj.name || activeProj.id)}</strong></span>
          </div>
          <div style="display:flex;gap:6px;">
            <button type="button" class="tia-btn sm primary" id="welcomeOpenCommBtn">${winccIcon('comm', 13)}<span>Open Communication &amp; Tags</span></button>
            <button type="button" class="tia-btn sm" id="welcomeDownloadBtn">${winccIcon('download', 13)}<span>Download ZIP</span></button>
          </div>
        </div>
      ` : ''}

      <div class="tia-split-two">
        <div class="tia-fieldset" style="margin-bottom:0;">
          <div class="tia-fieldset-title">
            <span style="display:inline-flex;align-items:center;gap:6px;">${winccIcon('project', 14)}<span>Start Engineering</span></span>
            <span class="tia-badge info">STEP 1</span>
          </div>
          <p style="margin:0 0 10px 0;font-size:11.5px;color:#364252;">
            Create a new SCADA project by describing your plant devices and protocols in plain language, or open an existing project stored in SQLite.
          </p>
          <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px;">
            <button type="button" class="tia-btn primary" id="welcomeNewProjBtn">
              ${winccIcon('new-project', 14)}<span>New Project (AI Prompt)</span>
            </button>
            <button type="button" class="tia-btn" id="welcomeExistingProjBtn">
              ${winccIcon('existing-project', 14)}<span>Existing Projects</span>
            </button>
          </div>
          <div style="border-top:1px solid #d5dce6;padding-top:8px;display:flex;flex-wrap:wrap;gap:6px;">
            <button type="button" class="tia-btn sm" id="welcomeCatalogBtn">
              ${winccIcon('catalog', 13)}<span>Device Catalog</span>
            </button>
            <button type="button" class="tia-btn sm" id="welcomeProtocolBtn">
              ${winccIcon('protocol', 13)}<span>Protocols</span>
            </button>
            <button type="button" class="tia-btn sm" id="welcomeAgentBtn">
              ${winccIcon('agent-settings', 13)}<span>Agent Settings</span>
            </button>
          </div>
        </div>

        <div class="tia-fieldset" style="margin-bottom:0;">
          <div class="tia-fieldset-title">
            <span style="display:inline-flex;align-items:center;gap:6px;">${winccIcon('diagnostics', 14)}<span>System &amp; Database Status</span></span>
            <span class="tia-badge ok">ONLINE</span>
          </div>
          <dl class="tia-prop-grid">
            <dt>Database</dt><dd><span class="tia-badge ok">SQLite Connected</span></dd>
            <dt>Saved Projects</dt><dd class="mono" id="welcomeProjCount">${welcomeDbStats.projectCount !== null ? escHtml(String(welcomeDbStats.projectCount)) : 'Checking…'}</dd>
            <dt>AI Engineering Provider</dt><dd class="mono">${escHtml(aiLabel)}</dd>
            <dt>Live Device I/O</dt><dd><span class="tia-badge online">READ / WRITE ENABLED</span></dd>
            <dt>Authenticated User</dt><dd>${escHtml(user?.username || '—')} (${escHtml(roleLabel)})</dd>
          </dl>
        </div>
      </div>

      <div class="tia-fieldset" style="margin-bottom:0;">
        <div class="tia-fieldset-title">
          <span style="display:inline-flex;align-items:center;gap:6px;">${winccIcon('compile', 14)}<span>Engineering Workflow</span></span>
          <span style="font-size:10px;color:#596678;font-weight:500;">4-STEP PIPELINE</span>
        </div>
        <table class="tia-grid">
          <thead>
            <tr>
              <th style="width:70px;">Step</th>
              <th style="width:210px;">Stage</th>
              <th>Engineering Action</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td class="mono"><strong>01</strong></td>
              <td>${winccIcon('ai-prompt', 13)} <strong>AI Engineering Prompt</strong></td>
              <td>Define plant devices, brands, models, protocols, and tag limits via AI analysis.</td>
            </tr>
            <tr>
              <td class="mono"><strong>02</strong></td>
              <td>${winccIcon('devices', 13)} <strong>Devices &amp; Networks</strong></td>
              <td>Inspect and configure each analyzed device individually from the Project Tree.</td>
            </tr>
            <tr>
              <td class="mono"><strong>03</strong></td>
              <td>${winccIcon('comm', 13)} <strong>Communication &amp; Live Tags</strong></td>
              <td>Map device registers, verify live Read/Write I/O values, then click Continue to Feature Builder.</td>
            </tr>
            <tr>
              <td class="mono"><strong>04</strong></td>
              <td>${winccIcon('features', 13)} <strong>Features &amp; Runnable Export</strong></td>
              <td>Configure feature-wise tags (Overview, Alarms, Historian, Trends, Reports, Design Studio) and Download Runnable ZIP.</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  `;

  pane.querySelector('#welcomeNewProjBtn')?.addEventListener('click', () => startNewAiProject());
  pane.querySelector('#welcomeExistingProjBtn')?.addEventListener('click', () => setView('existing-projects'));
  pane.querySelector('#welcomeCatalogBtn')?.addEventListener('click', () => setView('catalog'));
  pane.querySelector('#welcomeProtocolBtn')?.addEventListener('click', () => setView('comm-protocol'));
  pane.querySelector('#welcomeAgentBtn')?.addEventListener('click', () => openAgentSettings());
  pane.querySelector('#welcomeOpenCommBtn')?.addEventListener('click', () => {
    window.__mergeSingleDeviceFocus = null;
    setView('collectors');
  });
  pane.querySelector('#welcomeDownloadBtn')?.addEventListener('click', () => {
    void downloadProjectZip(activeProj?.id);
  });

  if (!welcomeDbStats.loaded) {
    welcomeDbStats.loaded = true;
    fetch('/api/projects', { credentials: 'same-origin', cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data && Array.isArray(data.projects)) {
          welcomeDbStats.projectCount = data.projects.length;
          const el = document.getElementById('welcomeProjCount');
          if (el) el.textContent = String(welcomeDbStats.projectCount);
        }
      })
      .catch(() => {
        welcomeDbStats.loaded = false;
      });
  }
}

function startNewAiProject() {
  state.builderScreen = 'entry';
  setView('builder');
}

const RENDERERS = {
  welcome: renderWelcome,
  builder: renderBuilder,
  'existing-projects': renderExistingProjects,
  overview: renderOverview,
  console: renderConsole,
  alarms: renderAlarms,
  historian: renderHistorian,
  reports: renderReports,
  studio: renderStudio,
  designer: renderDesigner,
  catalog: renderCatalog,
  'comm-protocol': renderCommProtocol,
  collectors: renderCollectors,
  'device-config': renderDeviceConfig,
  'sub-scada-assign': renderSubScadaAssign,
  'fleet-gis': renderFleetGis,
  'enterprise-ops': renderEnterpriseOps,
  'cyber-vision': renderCyberVision,
  admin: renderAdmin,
  'deploy-fleet': renderDeployFleet,
  'mod-host': renderModHost,
  'p4-live-host': renderP4LiveHost,
  'designer-ai': renderDesignerAiHost,
};

// ==================== DYNAMIC PROJECT MODULES HOST & SIDEBAR ====================
let activeModuleId = 'feature-builder';
let activeModuleOptions = {};
let activeModuleCleanup = null;
let mountedModuleId = null;
let mountedModuleProjectId = '';
let modHostMountSeq = 0;
let libraryDropdownOpen = true;
let activeP4LiveSection = 'overview';
let externalInspectorOwner = null;
let designerAiHandle = null;
let designerAiMountPromise = null;

function shouldHideInspectorForView(id) {
  if (externalInspectorOwner) return false;
  return id === 'catalog' || id === 'comm-protocol' || id === 'existing-projects' || id === 'device-config' || id === 'sub-scada-assign' || id === 'mod-host' || id === 'p4-live-host' || id === 'designer-ai';
}

function getDesignerAiProjectContext() {
  const proj = window.__mergeActiveAiProject || getActiveClientProject?.() || null;
  const shellSt = window.__winccShell?.getState?.() || {};
  return {
    projectId: proj?.id || state.activeProjectId || null,
    projectName: proj?.name || proj?.id || null,
    sceneId: proj?.sceneId || null,
    activeZoneId: shellSt.activeDesignZoneId || 'main',
    zoneId: shellSt.activeDesignZoneId || 'main',
  };
}

function renderDesignerAiHost(pane) {
  const hostPane = pane || document.getElementById('view-designer-ai');
  if (!hostPane) return;
  const ctx = getDesignerAiProjectContext();

  if (designerAiHandle) {
    designerAiHandle.syncProjectContext?.(ctx);
    designerAiHandle.activate?.();
    return;
  }

  if (designerAiMountPromise) return;
  hostPane.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;background:#0f141c;color:#94a3b8;font-size:13px;">Loading Designer AI workspace…</div>';

  designerAiMountPromise = import('../modules/design-agent-bridge/ui/index.js')
    .then((mod) => {
      if (typeof mod?.mountDesignerAiView !== 'function') {
        throw new Error('Designer AI module did not export mountDesignerAiView.');
      }
      hostPane.innerHTML = '';
      designerAiHandle = mod.mountDesignerAiView(hostPane, {
        getProjectContext: getDesignerAiProjectContext,
        toast: (msg, level) => showToast(String(msg || ''), level),
        onApplied: () => {
          try {
            window.dispatchEvent(new CustomEvent('merge:design-scene-updated', { detail: getDesignerAiProjectContext() }));
          } catch { /* ignore */ }
          window.__winccShell?.refreshFeaturePlan?.(getDesignerAiProjectContext().projectId, { allowAutoUnlock: false });
        },
        onRequestClose: () => {
          window.__winccShell?.closeDesignerAi?.();
        },
        onActivityChange: (activity) => {
          window.__winccShell?.setDesignerAiActivity?.(activity);
        },
      });
      designerAiHandle.syncProjectContext?.(getDesignerAiProjectContext());
      if (state.activeView === 'designer-ai') {
        designerAiHandle.activate?.();
      } else {
        designerAiHandle.deactivate?.();
      }
    })
    .catch((err) => {
      designerAiMountPromise = null;
      hostPane.innerHTML = `<div style="padding:24px;color:#f87171;background:#0f141c;height:100%;">Failed to load Designer AI workspace: ${escHtml(err?.message || String(err))}</div>`;
    });
}

const hostInspectorPort = Object.freeze({
  claim(ownerId, { open = true } = {}) {
    if (!ownerId || POPOUT_KIND) return null;
    externalInspectorOwner = String(ownerId);
    const shell = document.getElementById('appShell');
    const titleEl = document.getElementById('inspTitle');
    const badgeEl = document.getElementById('inspBadge');
    const bodyEl = document.getElementById('inspBody');
    if (!bodyEl) return null;
    delete bodyEl.dataset.inspKey;
    shell?.setAttribute('data-hide-inspector', 'false');
    shell?.setAttribute('data-inspector-mode', 'live-device');
    state.activeDock = 'inspector';
    document.getElementById('dockTabInsp')?.classList.add('active');
    document.getElementById('dockTabCopilot')?.classList.remove('active');
    document.getElementById('dockInspector')?.classList.add('active');
    document.getElementById('dockCopilot')?.classList.remove('active');
    if (open) {
      shell?.classList.remove('inspector-closed');
      document.getElementById('toggleInspectorBtn')?.classList.add('active');
    }
    return { titleEl, badgeEl, bodyEl };
  },
  open() {
    if (!externalInspectorOwner || POPOUT_KIND) return;
    const shell = document.getElementById('appShell');
    shell?.setAttribute('data-hide-inspector', 'false');
    shell?.classList.remove('inspector-closed');
    document.getElementById('toggleInspectorBtn')?.classList.add('active');
    state.activeDock = 'inspector';
    document.getElementById('dockTabInsp')?.classList.add('active');
    document.getElementById('dockTabCopilot')?.classList.remove('active');
    document.getElementById('dockInspector')?.classList.add('active');
    document.getElementById('dockCopilot')?.classList.remove('active');
  },
  close() {
    const shell = document.getElementById('appShell');
    shell?.classList.add('inspector-closed');
    document.getElementById('toggleInspectorBtn')?.classList.remove('active');
  },
  isOpen() {
    const shell = document.getElementById('appShell');
    return Boolean(
      shell &&
      shell.getAttribute('data-hide-inspector') !== 'true' &&
      !shell.classList.contains('inspector-closed')
    );
  },
  release(ownerId) {
    if (ownerId && externalInspectorOwner && externalInspectorOwner !== String(ownerId)) return;
    externalInspectorOwner = null;
    const shell = document.getElementById('appShell');
    const bodyEl = document.getElementById('inspBody');
    if (bodyEl) {
      delete bodyEl.dataset.p4siKey;
      delete bodyEl.dataset.inspKey;
    }
    shell?.removeAttribute('data-inspector-mode');
    const hide = shouldHideInspectorForView(state.activeView);
    shell?.setAttribute('data-hide-inspector', hide ? 'true' : 'false');
    if (!POPOUT_KIND && !hide && state.activeDock === 'inspector') {
      renderInspector(true);
    }
  },
});

function unmountActiveProjectModule() {
  if (typeof activeModuleCleanup === 'function') {
    try { activeModuleCleanup(); } catch { /* ignore */ }
  }
  activeModuleCleanup = null;
  mountedModuleId = null;
  mountedModuleProjectId = '';
}

function syncProjectModulesActiveState() {
  const isModHost = state.activeView === 'mod-host';
  document.querySelectorAll('#projectModulesNav [data-proj-mod]').forEach(btn => {
    btn.classList.toggle('active', isModHost && btn.dataset.projMod === activeModuleId);
  });
  const activeLibFilter = String(activeModuleOptions?.initialFilter || 'all');
  document.querySelectorAll('#sidebarNav [data-lib-filter]').forEach(btn => {
    btn.classList.toggle(
      'active',
      isModHost && activeModuleId === 'component-library' && btn.dataset.libFilter === activeLibFilter
    );
  });
  syncP4LiveSidebarActive(document.getElementById('p4LiveOpsNav'), {
    isActiveView: state.activeView === 'p4-live-host',
    activeSectionId: activeP4LiveSection,
  });
}

async function renderModHost(pane) {
  if (!pane) return;
  const seq = ++modHostMountSeq;
  unmountActiveProjectModule();

  const moduleId = String(activeModuleId || 'feature-builder').trim();
  const activeProj = window.__mergeActiveAiProject || null;

  pane.innerHTML = `
    <div class="panel">
      <div class="panel-body" style="padding:18px;color:var(--text-muted);font-size:12px;">
        Loading module <strong>${escHtml(moduleId)}</strong>…
      </div>
    </div>
  `;

  try {
    const mod = await import(`/modules/${encodeURIComponent(moduleId)}/ui.js`);
    if (seq !== modHostMountSeq || state.activeView !== 'mod-host') return;
    if (typeof mod?.renderModule !== 'function') {
      throw new Error(`Module "${moduleId}" UI does not export renderModule().`);
    }

    const modOpts = { ...activeModuleOptions };
    if (typeof modOpts.activeZoneId === 'string' && modOpts.activeZoneId.trim()) {
      modOpts.activeZoneId = modOpts.activeZoneId.trim();
    }
    delete activeModuleOptions.loadTemplateId;
    const effectiveRole = getEffectiveBuilderRole();
    const effectiveActor = builderAuthSession?.user?.username || effectiveRole;
    const isAdmin = moduleId === 'license-manager'
      ? Boolean(builderAuthSession?.user?.is_admin)
      : Boolean(builderAuthSession?.user?.is_admin || state?.role === 'admin');

    const modCtx = {
      projectId: activeProj?.id || '',
      runtimeProjectId: activeProj?.id || '',
      projectName: activeProj?.name || '',
      getProjectId: () => window.__mergeActiveAiProject?.id || '',
      actor: effectiveActor,
      role: effectiveRole,
      isAdmin,
      showToast,
      toast: showToast,
      setView,
      navigate: setView,
      onNavigate: setView,
      openCommView: () => setView('collectors'),
      openCommSetup: () => setView('collectors'),
      openProjectModule,
      openDesignStudioWithTemplate: (templateId) => openProjectModule('design-studio', { loadTemplateId: templateId }),
      focusFeatureId: modOpts?.focusFeatureId || null,
      // Thin shell bridge callback: Design Studio pushes dynamic zones + ISA-18.2 rollups to WinCC sidebar without coupling
      onDesignZonesChanged: (payload) => window.__winccShell?.setDesignZones?.(payload),
      onFeatureSaved: () => {
        void window.__winccShell?.refreshFeaturePlan?.();
        void renderProjectModulesNav();
      },
      moduleOptions: modOpts,
      refreshProjectModulesNav: () => {
        void window.__winccShell?.refreshFeaturePlan?.();
        void renderProjectModulesNav();
      },
      downloadProjectZip,
    };

    let myCleanup = null;
    if (typeof mod.unmountModule === 'function') {
      myCleanup = () => mod.unmountModule(pane);
      activeModuleCleanup = myCleanup;
    }
    await mod.renderModule(pane, modCtx);
    if (seq !== modHostMountSeq || state.activeView !== 'mod-host') {
      if (myCleanup && activeModuleCleanup === myCleanup) {
        unmountActiveProjectModule();
      }
      return;
    }
    mountedModuleId = moduleId;
    mountedModuleProjectId = activeProj?.id || '';
    syncProjectModulesActiveState();
  } catch (err) {
    if (seq !== modHostMountSeq) return;
    pane.innerHTML = `
      <div class="panel" style="border-color:var(--alarm-crit-border);">
        <div class="panel-head">
          <span class="pane-title">Module Load Error · ${escHtml(moduleId)}</span>
          <button type="button" class="btn sm" id="modHostBackCommBtn">Open Communication &amp; Tags</button>
        </div>
        <div class="panel-body" style="color:var(--alarm-crit);font-size:12px;">
          ${escHtml(err?.message || 'Failed to mount feature module.')}
        </div>
      </div>
    `;
    pane.querySelector('#modHostBackCommBtn')?.addEventListener('click', () => setView('collectors'));
  }
}

function openProjectModule(moduleId = 'feature-builder', options = {}) {
  const nextModuleId = String(moduleId || 'feature-builder').trim() || 'feature-builder';
  const nextOptions = options && typeof options === 'object' ? { ...options } : {};
  const currentProjectId = window.__mergeActiveAiProject?.id || '';
  const nextZoneId = typeof nextOptions.activeZoneId === 'string' ? nextOptions.activeZoneId.trim() : '';

  // Fast-path zone switching: when Design Studio is already mounted for the same project in #view-mod-host,
  // invoke the direct pane hook (when available) and broadcast the lightweight CustomEvent instead of
  // unmounting/remounting 2D/3D canvases (idempotent on the studio store, instant, zero flicker).
  if (
    state.activeView === 'mod-host' &&
    mountedModuleId === 'design-studio' &&
    nextModuleId === 'design-studio' &&
    mountedModuleProjectId === currentProjectId &&
    nextZoneId &&
    !nextOptions.loadTemplateId &&
    nextOptions.forceRemount !== true
  ) {
    activeModuleId = nextModuleId;
    activeModuleOptions = { ...activeModuleOptions, ...nextOptions, activeZoneId: nextZoneId };
    document.getElementById('view-mod-host')?.__dsSetActiveZone?.(nextZoneId);
    window.dispatchEvent(new CustomEvent('merge:design-zone-select', { detail: { zoneId: nextZoneId } }));
    syncProjectModulesActiveState();
    window.__winccShell?.setActiveView('mod-host', {
      moduleId: activeModuleId,
      focusFeatureId: activeModuleOptions?.focusFeatureId || 'design-studio',
      activeZoneId: nextZoneId,
    });
    return;
  }

  activeModuleId = nextModuleId;
  activeModuleOptions = nextOptions;
  if (activeModuleId === 'feature-builder' && currentProjectId) {
    window.__winccShell?.unlockFeatures(currentProjectId);
  }
  setView('mod-host');
  syncProjectModulesActiveState();
  window.__winccShell?.setActiveView('mod-host', {
    moduleId: activeModuleId,
    focusFeatureId: activeModuleOptions?.focusFeatureId || null,
    activeZoneId: nextZoneId || null,
  });
}

async function downloadProjectZip(projectId, { exportMode = 'standard', includeCatalog = true } = {}) {
  const pid = String(projectId || window.__mergeActiveAiProject?.id || '').trim();
  if (!pid) {
    showToast('Open an AI Project first to download its Runnable ZIP.');
    return { ok: false };
  }
  showToast('Packaging Runnable SCADA ZIP…');
  try {
    const res = await fetch('/api/feature-builder/export-zip', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: pid, exportMode, includeCatalog }),
    });
    if (!res.ok) {
      let msg = `ZIP export failed (HTTP ${res.status})`;
      try {
        const errData = await res.json();
        if (errData?.error) msg = errData.error;
      } catch { /* ignore */ }
      throw new Error(msg);
    }
    const blob = await res.blob();
    const disp = res.headers.get('content-disposition') || '';
    const fnMatch = disp.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
    const filename = fnMatch?.[1] ? decodeURIComponent(fnMatch[1].trim()) : `${pid}-scada-runtime.zip`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    showToast(`Downloaded Runnable ZIP: ${filename}`);
    return { ok: true, filename };
  } catch (err) {
    showToast(err?.message || 'Failed to download Runnable ZIP.');
    return { ok: false, error: err?.message };
  }
}

async function renderProjectModulesNav() {
  const host = document.getElementById('projectModulesNav');
  const p4LiveNavHost = document.getElementById('p4LiveOpsNav');
  const proj = window.__mergeActiveAiProject || null;
  if (p4LiveNavHost) {
    void renderP4LiveSidebar(p4LiveNavHost, {
      project: proj,
      isActiveView: state.activeView === 'p4-live-host',
      activeSectionId: activeP4LiveSection,
      isAdmin: Boolean(builderAuthSession.user?.is_admin),
      allowedFeatures: builderAuthSession.user?.is_admin ? null : (builderAuthSession.user?.features || []),
      onOpenSection: (secId) => openP4LiveSection(secId),
      getCurrentProjectId: () => window.__mergeActiveAiProject?.id || '',
    });
  }
  if (!host) return;
  if (!proj || !proj.id) {
    host.innerHTML = '';
    return;
  }

  let summary = null;
  try {
    const res = await fetch(`/api/modules/project/${encodeURIComponent(proj.id)}/summary`, {
      credentials: 'same-origin',
    });
    if (res.ok) summary = await res.json();
  } catch {
    summary = null;
  }

  // Re-check active project in case user switched while fetch was in-flight
  if (window.__mergeActiveAiProject?.id !== proj.id) return;

  const isModHost = state.activeView === 'mod-host';
  const enabledMods = summary?.configured && Array.isArray(summary.enabledModules)
    ? summary.enabledModules
    : [];
  const activeAlarms = Number(summary?.activeAlarmCount || 0);

  host.innerHTML = `
    <div class="sb-group" title="${escHtml(proj.name || proj.id)}" style="margin-top:6px;border-top:1px solid var(--border-hairline);padding-top:8px;">
      PROJECT FEATURES · ${escHtml(proj.name || proj.id)}
    </div>
    <button class="sb-item ${isModHost && activeModuleId === 'feature-builder' ? 'active' : ''}" data-proj-mod="feature-builder">
      <span class="sb-item-left">
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" style="flex-shrink:0;opacity:0.88;"><rect x="2" y="2" width="5" height="5"/><rect x="9" y="2" width="5" height="5"/><rect x="2" y="9" width="5" height="5"/><path d="M11.5 9v5M9 11.5h5"/></svg>
        <span class="sb-item-label">Feature Builder</span>
      </span>
      <span class="num" style="font-size:9.5px;color:var(--flow-cyan);white-space:nowrap;flex-shrink:0;">${summary?.configured ? `r${summary.configRevision}` : 'SETUP'}</span>
    </button>
    <button class="sb-item ${isModHost && activeModuleId === 'design-studio' ? 'active' : ''}" data-proj-mod="design-studio" title="Open 2D/3D Build Design Studio for this project">
      <span class="sb-item-left">
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" style="flex-shrink:0;opacity:0.88;"><path d="M8 1.5 14 5v6l-6 3.5L2 11V5l6-3.5z"/><path d="M2 5l6 3.5L14 5"/><path d="M8 8.5v6"/></svg>
        <span class="sb-item-label">Build Design</span>
      </span>
      <span class="num" style="font-size:9.5px;color:var(--flow-cyan);white-space:nowrap;flex-shrink:0;">2D/3D</span>
    </button>
    ${enabledMods.map(m => `
      <button class="sb-item ${isModHost && activeModuleId === m.id ? 'active' : ''}" data-proj-mod="${escHtml(m.id)}">
        <span class="sb-item-left">
          ${m.id === 'ask-ai'
            ? '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" style="flex-shrink:0;opacity:0.9;color:var(--flow-cyan);"><path d="M8 2l1.6 3.9L13.5 7.5l-3.9 1.6L8 13l-1.6-3.9L2.5 7.5l3.9-1.6L8 2z"/></svg>'
            : `<span class="sdot ${m.id === 'alarms' && activeAlarms > 0 ? 'crit' : 'ok'}" style="flex-shrink:0;"></span>`}
          <span class="sb-item-label">${escHtml(m.name)}</span>
        </span>
        ${m.id === 'alarms' && activeAlarms > 0
          ? `<span class="chip crit num" style="padding:0 5px;font-size:9.5px;line-height:15px;">${activeAlarms}</span>`
          : m.id === 'ask-ai'
            ? '<span class="num" style="font-size:9.5px;color:var(--flow-cyan);white-space:nowrap;flex-shrink:0;">AI · RO</span>'
            : ''}
      </button>
    `).join('')}
    ${summary?.configured ? `
      <button class="sb-item" id="sbDownloadRunnableZipBtn" style="color:var(--status-ok);margin-top:2px;">
        <span class="sb-item-left">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" style="flex-shrink:0;"><path d="M8 2v8m0 0l-3-3m3 3l3-3M2.5 12.5v1.5h11v-1.5"/></svg>
          <span class="sb-item-label">Download Runnable ZIP</span>
        </span>
      </button>
    ` : ''}
  `;

  host.querySelectorAll('[data-proj-mod]').forEach(btn => {
    btn.addEventListener('click', () => openProjectModule(btn.dataset.projMod));
  });
  host.querySelector('#sbDownloadRunnableZipBtn')?.addEventListener('click', () => {
    void downloadProjectZip(proj.id);
  });
}

if (typeof window !== 'undefined') {
  window.__mergeRefreshProjectModulesNav = renderProjectModulesNav;
  window.__mergeOpenProjectModule = openProjectModule;
}

async function buildAndOpenProject(payload) {
  const res = await saveAndActivateBuilderProject(payload);
  if (!res || res.ok === false) {
    renderActiveProjectBar();
    return res;
  }
  state.builderScreen = 'workspace';
  populateSiteSelect();
  const siteSel = document.getElementById('siteSelect');
  if (siteSel) siteSel.value = state.activeSite;
  setView('builder');
  renderActiveProjectBar();
  renderInspector(true);
  showToast(`Built SIM ONLY workspace: ${res.project.name} (${res.blueprint.template.name} · ${res.blueprint.counts.totalDevices} devices / ${res.blueprint.counts.totalTags} tags)`);
  return res;
}

let _switchCaptureInstalled = false;
function ensureSwitchCaptureBlocker() {
  if (_switchCaptureInstalled) return;
  _switchCaptureInstalled = true;
  const blockWhileSwitching = (ev) => {
    if (!state.projectSwitchPending) return;
    const target = ev.target;
    if (!target || typeof target.closest !== 'function') return;
    if (target.closest('#mainStage, #activeProjectBar, #view-builder, #view-reports, #view-designer, #view-sim-fat')) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      showToast('Project switch in progress — wait for commit.');
    }
  };
  document.addEventListener('click', blockWhileSwitching, true);
  document.addEventListener('submit', blockWhileSwitching, true);
  document.addEventListener('change', blockWhileSwitching, true);
}

function setProjectSwitchBusyUi(busy) {
  ensureSwitchCaptureBlocker();
  state.projectSwitchPending = !!busy;
  if (typeof document !== 'undefined' && document.body) {
    document.body.classList.toggle('ngx-project-switching', !!busy);
  }
  const stage = typeof document !== 'undefined' ? document.getElementById('mainStage') : null;
  if (stage) {
    stage.inert = !!busy;
    stage.setAttribute('aria-busy', busy ? 'true' : 'false');
  }
  const sel = typeof document !== 'undefined' ? document.getElementById('pcbProjectSelect') : null;
  if (sel) {
    sel.disabled = !!busy;
    sel.setAttribute('aria-busy', busy ? 'true' : 'false');
  }
}

async function selectClientProject(projectId, targetScreen = 'workspace') {
  if (state.projectSwitchPending) {
    showToast('Project switch already in progress.');
    return { ok: false, busy: true, code: 'SWITCH_IN_PROGRESS' };
  }
  setProjectSwitchBusyUi(true);
  try {
    const res = await selectBuilderProject(projectId, targetScreen);
    if (!res || res.ok === false) {
      return res;
    }
    if (state.activeView === 'builder') state.builderScreen = targetScreen;
    populateSiteSelect();
    const siteSel = document.getElementById('siteSelect');
    if (siteSel) siteSel.value = state.activeSite;
    return res;
  } finally {
    setProjectSwitchBusyUi(false);
    renderActiveProjectBar();
    renderActiveView();
    renderInspector(true);
  }
}

function editClientProject(projectId = state.activeProjectId) {
  openBuilderForEdit(projectId);
  setView('builder');
  renderActiveProjectBar();
}

function startNewClientProject() {
  openBuilderForNew();
  setView('builder');
  renderActiveProjectBar();
}

async function updateActiveProjectState(patch) {
  const res = await updateActiveProjectWorkspaceState(patch);
  renderActiveProjectBar();
  return res;
}

function formatAgentProviderShortLabel(settings) {
  const p = String(settings?.provider || 'ollama').toLowerCase();
  if (p === 'gemini') return `Gemini (${settings?.geminiModel || 'gemini-2.5-flash'})`;
  if (p === 'openai') return `OpenAI (${settings?.openaiModel || 'gpt-4o-mini'})`;
  return `Ollama (${settings?.ollamaModel || 'qwen2.5:3b'})`;
}

const builderAuthSession = {
  user: null,
  logo: '',
  logout: null,
};
let activeP4LiveOptions = {};

async function handleBuilderSignOut() {
  try {
    if (typeof builderAuthSession.logout === 'function') {
      await builderAuthSession.logout();
    } else {
      await fetch('/api/builder-auth/logout', { method: 'POST', credentials: 'same-origin' });
    }
  } catch { /* ignore */ }
  window.location.reload();
}

const BUILDER_ADMIN_ONLY_SECTIONS = new Set(['device-config', 'role-management', 'user-management', 'admin-dashboard']);
const BUILDER_VIEW_FEATURE_MAP = Object.freeze({
  builder: 'project-builder',
  'sub-scada-assign': 'project-builder',
  'existing-projects': 'existing-projects',
  overview: 'overview',
  console: 'studio',
  'designer-ai': 'studio',
  alarms: 'alarms',
  historian: 'historian',
  reports: 'reports',
  recipes: 'recipes',
  'ask-ai': 'ask-ai',
  catalog: 'catalog',
  'comm-protocol': 'comm-protocol',
  collectors: 'collectors',
  'device-config': 'device-config',
  'tag-list': 'tag-list',
  'role-management': 'role-management',
  'user-management': 'user-management',
  'admin-dashboard': 'admin-dashboard',
});

function canBuilderFeature(viewOrFeatureId) {
  const u = builderAuthSession.user;
  if (!u) return false;
  if (viewOrFeatureId === 'welcome') return true;
  if (u.is_admin) return true;
  if (BUILDER_ADMIN_ONLY_SECTIONS.has(viewOrFeatureId)) return false;
  const featureKey = BUILDER_VIEW_FEATURE_MAP[viewOrFeatureId] || viewOrFeatureId;
  if (BUILDER_ADMIN_ONLY_SECTIONS.has(featureKey)) return false;
  const granted = Array.isArray(u.features) ? u.features : [];
  if (viewOrFeatureId === 'sub-scada-assign') {
    return granted.includes('project-builder') || granted.includes('collectors') || granted.includes('sub-scada-assign');
  }
  return granted.includes(featureKey) || granted.includes(viewOrFeatureId);
}

function getEffectiveBuilderRole() {
  const u = builderAuthSession.user;
  if (!u) return 'viewer';
  if (u.is_admin) return 'admin';
  return String(u.role || u.roleName || 'viewer').toLowerCase();
}

function renderBuilderAuthTopbarSlot() {
  const slot = document.getElementById('builderAuthSlot');
  if (!slot) return;
  const u = builderAuthSession.user;
  if (!u) {
    slot.innerHTML = '';
    return;
  }
  const roleLabel = String(u.role || (u.is_admin ? 'Admin' : 'User'));
  const btnStyle = 'display:inline-flex;align-items:center;gap:4px;height:18px;padding:0 6px;background:#2a313c;border:1px solid #4e5a6b;border-radius:1px;color:#e6ecf4;font-family:inherit;font-size:10.5px;font-weight:600;cursor:pointer;';
  const userPillStyle = 'display:inline-flex;align-items:center;gap:4px;height:18px;padding:0 7px;background:#222831;border:1px solid #414c5c;border-radius:1px;color:#dbe4ef;font-size:10.5px;font-weight:600;';
  slot.innerHTML = `
    <span style="${userPillStyle}" title="Main System Builder Account (${escHtml(u.username)} · ${escHtml(roleLabel)})">
      ${winccIcon('user', 12)}
      <span>${escHtml(u.username)} · ${escHtml(roleLabel)}</span>
    </span>
    ${u.is_admin ? `<button type="button" id="tbBuilderAdminBtn" style="${btnStyle}" title="Main System Builder Admin Dashboard (Roles, Users, Logo &amp; Password)">${winccIcon('feature-rbac', 12)}<span>Admin</span></button>` : ''}
    <button type="button" id="tbBuilderLogoutBtn" style="${btnStyle}" title="Sign out of MERGE AI SCADA System Builder">${winccIcon('logout', 12)}<span>Logout</span></button>
  `;
  slot.querySelector('#tbBuilderAdminBtn')?.addEventListener('click', () => {
    openP4LiveSection('admin-dashboard', true, { initialScope: 'builder' });
  });
  slot.querySelector('#tbBuilderLogoutBtn')?.addEventListener('click', () => {
    void handleBuilderSignOut();
  });

  // Sync/lock legacy demo #roleSelect for non-admin builder accounts so viewers cannot self-escalate
  const roleSel = document.getElementById('roleSelect');
  if (roleSel && !u.is_admin) {
    const mappedRole = String(u.role || 'viewer').toLowerCase();
    const safeRole = ['engineer', 'operator', 'viewer'].includes(mappedRole) ? mappedRole : 'viewer';
    state.role = safeRole;
    roleSel.value = safeRole;
    roleSel.disabled = true;
    roleSel.title = `Role locked by authenticated Main System Builder account (${u.username} · ${roleLabel})`;
  }
}

function renderP4LiveHost(pane, opts = null) {
  const hostPane = pane || document.getElementById('view-p4-live-host');
  if (!hostPane || POPOUT_KIND) {
    unmountAllP4Live();
    return;
  }
  const forceRemount = opts === true || Boolean(opts && opts.forceRemount === true);
  const secId = isP4LiveView(activeP4LiveSection) ? activeP4LiveSection : 'overview';
  if (!canBuilderFeature(secId)) {
    unmountAllP4Live();
    hostPane.innerHTML = `
      <div class="panel" style="border-color:var(--alarm-crit-border);">
        <div class="panel-head"><span class="pane-title">Access Denied</span><span class="chip crit">RBAC ENFORCED</span></div>
        <div class="panel-body" style="color:var(--alarm-crit);font-size:12px;">Your account does not have permission to open <strong>${escHtml(secId)}</strong>.</div>
      </div>`;
    return;
  }
  const authUser = builderAuthSession.user;
  const isBuilderAdmin = Boolean(authUser?.is_admin);
  const oneShotInitialScope = activeP4LiveOptions?.initialScope || undefined;
  if (oneShotInitialScope) {
    activeP4LiveOptions = { ...activeP4LiveOptions, initialScope: undefined };
  }
  hostPane.classList.add('p4-live-host');
  unmountAllP4Live(secId);
  void mountP4Live(secId, hostPane, {
    forceRemount,
    mode: 'builder',
    initialScope: oneShotInitialScope,
    user: authUser,
    isAdmin: isBuilderAdmin,
    onLogout: handleBuilderSignOut,
    getProjectId: () => window.__mergeActiveAiProject?.id || '',
    getProjectName: () => window.__mergeActiveAiProject?.name || '',
    getRole: () => getEffectiveBuilderRole(),
    getActor: () => authUser?.username || getEffectiveBuilderRole(),
    showToast,
    toast: showToast,
    setView,
    navigate: setView,
    onNavigate: setView,
    openCommView: () => setView('collectors'),
    openCommSetup: () => setView('collectors'),
    openProjectModule,
    openP4LiveSection,
    inspector: hostInspectorPort,
    onSelectLiveProject: (proj) => {
      window.__mergeActiveAiProject = proj || null;
      void window.__winccShell?.syncProject?.(proj || null, { isExisting: true });
      activeP4LiveOptions = { ...activeP4LiveOptions, initialScope: 'project' };
      void renderProjectModulesNav();
      if (state.activeView === 'p4-live-host') {
        renderP4LiveHost(hostPane, true);
      }
    },
  });
}

function openP4LiveSection(sectionId = 'overview', forceRemount = false, options = {}) {
  const targetId = isP4LiveView(sectionId) ? sectionId : 'overview';
  if (!canBuilderFeature(targetId)) {
    showToast(`Access denied: "${targetId}" requires permission or Admin privileges.`);
    return;
  }
  activeP4LiveSection = targetId;
  activeP4LiveOptions = options && typeof options === 'object' ? { ...options } : {};
  if (state.activeView === 'p4-live-host') {
    renderP4LiveHost(document.getElementById('view-p4-live-host'), true);
    syncProjectModulesActiveState();
  } else {
    setView('p4-live-host');
  }
}

function openAiProject(project, targetView = 'collectors', selectDeviceId = null, opts = {}) {
  const inferredIsExisting = typeof opts?.isExisting === 'boolean'
    ? opts.isExisting
    : (state.activeView !== 'builder');

  window.__mergeActiveAiProject = project || null;
  window.__mergeSelectDeviceId = selectDeviceId || null;
  window.__mergeSingleDeviceFocus = selectDeviceId || null;
  window.__mergeAiProjectReload = true;

  void window.__winccShell?.syncProject(project, {
    isExisting: inferredIsExisting,
    devicesFromAi: Array.isArray(opts?.devicesFromAi) ? opts.devicesFromAi : null,
  });

  if (targetView === 'feature-builder') {
    openProjectModule('feature-builder', opts?.moduleOptions || {});
  } else if (targetView === 'design-studio') {
    openProjectModule('design-studio', opts?.moduleOptions || {});
  } else {
    setView(targetView);
  }
  if (state.activeView === 'p4-live-host') {
    renderP4LiveHost(document.getElementById('view-p4-live-host'), true);
  }
  renderActiveProjectBar();
  void renderProjectModulesNav();
}

function switchScopeProject(projectObj, targetView = 'collectors', opts = {}) {
  if (!projectObj || !projectObj.id) return;
  const selectDeviceId = opts?.selectDeviceId || null;

  window.__mergeActiveAiProject = projectObj;
  window.__mergeSelectDeviceId = selectDeviceId;
  window.__mergeSingleDeviceFocus = selectDeviceId;
  window.__mergeAiProjectReload = true;

  window.__winccShell?.setActiveScopeProject?.(projectObj);
  if (opts?.unlockFeatures === true) {
    window.__winccShell?.unlockFeatures?.(projectObj.id);
  }

  if (targetView === 'feature-builder') {
    openProjectModule('feature-builder', { focusFeatureId: 'overview-matrix', ...(opts?.moduleOptions || {}) });
  } else if (targetView === 'design-studio') {
    openProjectModule('design-studio', { focusFeatureId: 'design-studio', ...(opts?.moduleOptions || {}) });
  } else if (targetView === 'redundancy') {
    openProjectModule('redundancy', { focusFeatureId: 'redundancy', ...(opts?.moduleOptions || {}) });
  } else if (targetView === 'mod-host') {
    openProjectModule(opts?.moduleId || 'feature-builder', opts?.moduleOptions || {});
  } else {
    setView(targetView);
  }
  if (state.activeView === 'p4-live-host') {
    renderP4LiveHost(document.getElementById('view-p4-live-host'), true);
  }
  renderActiveProjectBar();
  void renderProjectModulesNav();
}

function openAgentSettings() {
  openAgentSettingsModal(() => {
    renderActiveProjectBar();
    if (state.activeView === 'builder' || state.activeView === 'welcome') renderActiveView();
    winccLogInfo('info', `AI Agent settings updated (${formatAgentProviderShortLabel(getCachedAgentSettings())})`);
  });
}

const ctx = {
  setView,
  renderInspector,
  openCopilot,
  askCopilot,
  flyTo3DAsset,
  flyToAsset: flyTo3DAsset,
  triggerCascadeReplay,
  syncSiteSelect,
  openAlarmModal,
  openLockScreen,
  openPopout,
  openRevDiff,
  openQrScan,
  buildAndOpenProject,
  selectClientProject,
  editClientProject,
  startNewClientProject,
  updateActiveProjectState,
  persistActiveCadDraft,
  openAiProject,
  switchScopeProject,
  openAgentSettings,
  openProjectModule,
  refreshProjectModulesNav: renderProjectModulesNav,
  downloadProjectZip,
};

// ==================== FOCUS PRESERVATION ACROSS NON-TICK RE-RENDERS ====================
function withPreservedFocus(container, renderFn) {
  const active = document.activeElement;
  const shouldPreserve = active && container && container.contains(active) &&
    ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName);

  let snapFocus = null;
  if (shouldPreserve) {
    snapFocus = {
      id: active.id || null,
      tag: active.tagName,
      name: active.getAttribute('name') || null,
      dataAttr: Array.from(active.attributes).find(a => a.name.startsWith('data-')) || null,
      selStart: typeof active.selectionStart === 'number' ? active.selectionStart : null,
      selEnd: typeof active.selectionEnd === 'number' ? active.selectionEnd : null,
    };
  }

  renderFn();

  if (snapFocus && container) {
    let target = snapFocus.id ? document.getElementById(snapFocus.id) : null;
    if (!target && snapFocus.name) target = container.querySelector(`${snapFocus.tag.toLowerCase()}[name="${(typeof CSS !== "undefined" && CSS.escape ? CSS.escape(snapFocus.name) : snapFocus.name)}"]`);
    if (!target && snapFocus.dataAttr) {
      target = container.querySelector(`${snapFocus.tag.toLowerCase()}[${snapFocus.dataAttr.name}="${(typeof CSS !== "undefined" && CSS.escape ? CSS.escape(snapFocus.dataAttr.value) : snapFocus.dataAttr.value)}"]`);
    }
    if (target) {
      try {
        target.focus({ preventScroll: true });
        if (snapFocus.selStart !== null && typeof target.setSelectionRange === 'function') {
          target.setSelectionRange(snapFocus.selStart, snapFocus.selEnd ?? snapFocus.selStart);
        }
      } catch { /* ignore */ }
    }
  }
}

// ==================== DYNAMIC SITE SELECT (BUILT-IN + CUSTOM/GIS SITES + BANGLA) ====================
function getAllSiteOptions() {
  const seen = new Set();
  const out = [];
  const customList = Array.isArray(state.customSites) ? state.customSites : [];
  const gisList = Array.isArray(state.gisSites) ? state.gisSites : [];

  for (const [id, bp] of Object.entries(SITE_BLUEPRINTS)) {
    seen.add(id);
    const gisMatch = gisList.find(g => g.id === id);
    out.push({
      id,
      blueprintId: id,
      nameEn: bp.name,
      nameBn: gisMatch?.nameBn || tr('bn', `site.${id}`),
    });
  }
  for (const s of [...gisList, ...customList]) {
    if (!s?.id || seen.has(s.id)) continue;
    seen.add(s.id);
    out.push({
      id: s.id,
      blueprintId: s.blueprintId && SITE_BLUEPRINTS[s.blueprintId] ? s.blueprintId : 'gazipur-01',
      nameEn: s.name || s.id,
      nameBn: s.nameBn || tr('bn', `site.${s.id}`) || s.name || s.id,
    });
  }
  return out;
}

function populateSiteSelect() {
  const sel = document.getElementById('siteSelect');
  if (!sel) return;
  const opts = getAllSiteOptions();
  const preferred = opts.some(o => o.id === state.activeSite)
    ? state.activeSite
    : (opts.some(o => o.id === state.selectedGisSiteId) ? state.selectedGisSiteId : opts[0]?.id || state.activeSite);
  sel.innerHTML = opts.map(o => {
    const lbl = state.lang === 'bn' ? (o.nameBn || o.nameEn) : o.nameEn;
    return `<option value="${escHtml(o.id)}" data-blueprint="${escHtml(o.blueprintId)}">${escHtml(lbl)}</option>`;
  }).join('');
  sel.value = preferred;
}

// ==================== APPLY THEME, LANG & PERSONA ====================
function applyTheme() {
  state.theme = 'light';
  document.documentElement.setAttribute('data-theme', 'light');
  document.documentElement.removeAttribute('data-ui-skin');
  const btn = document.getElementById('toggleThemeBtn');
  if (btn) btn.innerHTML = MOON_SVG;
  try { twin3D.update(getEffectiveSnapshot()); } catch { /* safe when 3D unmounted */ }
  if (state.activeView === 'designer' && state.designerViewTab === '3d') {
    patchDesignerTick(document.getElementById('view-designer'));
  }
}

let defaultThemePolarity = state.theme === 'light' ? 'light' : 'dark';
let uiThemeMounted = document.documentElement.hasAttribute('data-ui-skin');
let suppressNextUiThemeToast = false;

function readSavedDefaultPolarity() {
  try {
    const raw = localStorage.getItem('ngx3_theme');
    if (raw !== null) {
      const parsed = JSON.parse(raw);
      if (parsed === 'light' || parsed === 'dark') return parsed;
    }
  } catch { /* ignore */ }
  return defaultThemePolarity;
}

window.addEventListener('merge:theme-polarity', (e) => {
  const detail = e?.detail || {};
  const skinId = detail.skinId || 'default';
  const targetPolarity =
    skinId === 'default'
      ? readSavedDefaultPolarity()
      : (detail.polarity === 'light' || detail.polarity === 'dark'
          ? detail.polarity
          : readSavedDefaultPolarity());
  if (state.theme !== targetPolarity) {
    state.theme = targetPolarity;
    applyTheme();
  }
}, { passive: true });

window.addEventListener('merge:ui-theme-change', (e) => {
  if (!uiThemeMounted) {
    uiThemeMounted = true;
    return;
  }
  if (suppressNextUiThemeToast) {
    suppressNextUiThemeToast = false;
    return;
  }
  const label = e?.detail?.theme?.label || e?.detail?.themeId || 'Existing UI (Default)';
  showToast(`UI Theme → ${label}.`);
}, { passive: true });

function applyAudioButton() {
  const btn = document.getElementById('toggleAudioBtn');
  if (!btn) return;
  btn.innerHTML = state.audioMuted ? AUDIO_MUTED_SVG : AUDIO_LIVE_SVG;
  btn.classList.toggle('active', !state.audioMuted);
  btn.title = tr(state.lang, state.audioMuted ? 'tb.audioMuted' : 'tb.audioLive');
}

function applyModalLocalization() {
  const bn = state.lang === 'bn';
  const setTxt = (id, key) => { const el = document.getElementById(id); if (el) el.textContent = tr(state.lang, key); };

  const shelveLbl = document.querySelector('#almShelveRow > div:first-child');
  if (shelveLbl) shelveLbl.textContent = tr(state.lang, 'almMod.shelveDur');
  const causeChips = document.getElementById('almCauseChips');
  if (causeChips) {
    const causeHead = causeChips.previousElementSibling;
    if (causeHead) causeHead.textContent = tr(state.lang, 'almMod.quickCause');
    const bnCauses = [
      'কনডেনসার স্ট্রেইনার জ্যাম — ফিল্ড টেকনিশিয়ান পাঠানো হয়েছে',
      'RS-485 স্লেভ #৪ কমিউনিকেশন টাইমআউট — ক্যাবল যাচাই',
      'পিক BDT ডিমান্ড নিরাপদে সমন্বয় করা হয়েছে',
      'ফিল্ড গেজ যাচাইকৃত — ক্ষণস্থায়ী স্পাইক',
    ];
    const enCauses = [
      'Condenser strainer fouling — field tech dispatched',
      'RS-485 Slave #4 comms backoff — cable inspection',
      'Peak BDT demand staggered cleanly',
      'Field gauge verified — transient spike',
    ];
    causeChips.querySelectorAll('[data-cause]').forEach((chip, i) => {
      chip.textContent = tr(state.lang, `almMod.cause${i + 1}`);
      chip.dataset.cause = bn ? (bnCauses[i] || enCauses[i]) : (enCauses[i] || chip.dataset.cause);
    });
  }
  const commentInp = document.getElementById('almCommentInput');
  if (commentInp) {
    commentInp.placeholder = tr(state.lang, 'almMod.commentPh');
    const commentLbl = commentInp.previousElementSibling;
    if (commentLbl && commentLbl.tagName === 'LABEL') commentLbl.textContent = tr(state.lang, 'almMod.commentLbl');
  }
  setTxt('almModalCancel', 'almMod.cancel');

  setTxt('revDiffTitle', 'diff.title');
  setTxt('qrScanTitle', 'qr.title');
  setTxt('qrScanConfirm', 'qr.locate');
  setTxt('qrScanCancel', 'almMod.cancel');
  const qrHint = document.getElementById('qrScanHint');
  if (qrHint) {
    qrHint.textContent = bn
      ? 'লাইভ টেলিমেট্রি, 3D টুইন ও CMMS ভল্টে সরাসরি যেতে ফ্যাক্টরি যন্ত্রের QR / NFC কোড বাছাই করুন বা লিখুন।'
      : 'Scan or pick a factory equipment QR / NFC plate to jump directly to its Live Telemetry, 3D Twin & CMMS Vault.';
  }
  const qrLbl = document.getElementById('qrScanCodeLbl');
  if (qrLbl) qrLbl.textContent = bn ? 'QR / NFC ট্যাগ কোড' : 'QR / NFC Tag Code';

  const mobMap = {
    overview: bn ? 'ওভারভিউ' : 'Overview',
    console:  '2D+3D',
    alarms:   bn ? 'অ্যালার্ম' : 'Alarms',
    historian: bn ? 'ট্রেন্ড' : 'Trend',
  };
  document.querySelectorAll('#mobileBottomNav [data-mob-nav]').forEach(btn => {
    const sp = btn.querySelector('span');
    if (sp && mobMap[btn.dataset.mobNav]) sp.textContent = mobMap[btn.dataset.mobNav];
  });
}

function applyBenchModeChips() {
  const tbSim = document.getElementById('tbSimChip');
  const tbRo = document.getElementById('tbRoChip');
  const pcbSim = document.getElementById('pcbSimHwChip');
  if (tbSim) { tbSim.className = 'chip ok'; tbSim.textContent = tr(state.lang, 'tb.simOnly'); }
  if (tbRo) { tbRo.className = 'chip cyan kiosk-hide'; tbRo.textContent = tr(state.lang, 'tb.readOnly'); }
  if (pcbSim) { pcbSim.className = 'chip ok'; pcbSim.textContent = 'LIVE DEVICE I/O · READ/WRITE'; }
}
if (typeof window !== 'undefined') window.ngxApplyBenchModeChips = applyBenchModeChips;

function applyLang() {
  document.documentElement.lang = state.lang === 'bn' ? 'bn' : 'en';
  const setTxt = (id, key) => { const el = document.getElementById(id); if (el) el.textContent = tr(state.lang, key); };

  const langBtn = document.getElementById('toggleLangBtn');
  if (langBtn) langBtn.textContent = state.lang === 'bn' ? 'EN' : 'বাংলা';

  setTxt('palPlaceholder', 'pal.placeholder');
  setTxt('pBtnOp', 'persona.operator');
  setTxt('pBtnEng', 'persona.engineer');
  setTxt('pBtnArch', 'persona.architect');
  setTxt('dockTabInsp', 'dock.inspector');
  const copTab = document.getElementById('dockTabCopilot');
  if (copTab) copTab.innerHTML = `${escHtml(tr(state.lang, 'dock.copilot'))} <kbd>^J</kbd>`;

  setTxt('tbSimChip', 'tb.simOnly');
  setTxt('tbRoChip', 'tb.readOnly');
  applyBenchModeChips(state.benchStatus);
  setTxt('tbFatLbl', 'tb.fat');
  setTxt('tbAiLbl', 'tb.ai');
  setTxt('exitKioskBtn', 'tb.exitKiosk');
  const lockBtn = document.getElementById('lockScreenBtn');
  if (lockBtn) lockBtn.title = tr(state.lang, 'tb.lockTitle');
  const wlBtn = document.getElementById('toggleWatchlistBtn');
  if (wlBtn) wlBtn.title = tr(state.lang, 'tb.watchlist');

  const roleSel = document.getElementById('roleSelect');
  if (roleSel) {
    for (const opt of roleSel.options) opt.textContent = tr(state.lang, `role.${opt.value}`);
  }
  populateSiteSelect();

  setTxt('sbPersonaTitle', `persona.${state.persona}.sub`);
  setTxt('sbTplLbl', 'sb.template');
  setTxt('sbStreamLbl', 'sb.stream');
  setTxt('dvrLiveBtn', 'dvr.returnLive');
  setTxt('dvrCascadeBtn', 'dvr.cascadeBtn');

  setTxt('fatTitle', 'fat.title');
  setTxt('fatIntro', 'fat.intro');
  setTxt('fatLbl1', 'fat.1');
  setTxt('fatLbl2', 'fat.2');
  setTxt('fatLbl3', 'fat.3');
  setTxt('fatLbl4', 'fat.4');
  setTxt('fatLbl5', 'fat.5');
  setTxt('fatLbl6', 'fat.6');
  setTxt('fatLbl7a', 'fat.7a');
  setTxt('fatLbl7b', 'fat.7b');

  const palInp = document.getElementById('palInput');
  if (palInp) palInp.placeholder = tr(state.lang, 'pal.searchPlaceholder');
  setTxt('palScAll', 'pal.scopeAll');
  setTxt('palScViews', 'pal.scopeViews');
  setTxt('palScAssets', 'pal.scopeAssets');
  setTxt('palScAi', 'pal.scopeAi');
  setTxt('palFoot', 'pal.foot');
  setTxt('authModalTitle', 'auth.title');
  setTxt('authDemoHead', 'auth.demoHead');
  setTxt('authAcctLbl', 'auth.acctLbl');
  setTxt('authPinLbl', 'auth.pinLbl');
  setTxt('authUnlockBtn', 'auth.unlockBtn');
  applyModalLocalization();

  applyAudioButton();
  if (!POPOUT_KIND) {
    buildNav();
    renderWatchlistStrip();
    renderActiveView();
    renderInspector(true);
    renderCopilotDock();
    syncDvrBar();
  }
}

function applyPersona() {
  document.body.classList.toggle('persona-operator', state.persona === 'operator');
  document.querySelectorAll('[data-persona]').forEach(b => b.classList.toggle('active', b.dataset.persona === state.persona));
  const titleEl = document.getElementById('sbPersonaTitle');
  if (titleEl) titleEl.textContent = tr(state.lang, `persona.${state.persona}.sub`);

  const curMod = MODULES.find(m => m.id === state.activeView);
  if (curMod && !curMod.personas.includes(state.persona)) {
    state.activeView = 'overview';
  }
  buildNav();
  setView(state.activeView);
}

// ==================== ICON RAIL & CONTEXT SIDEBAR ====================
function buildNav() {
  const rail = document.getElementById('iconRail');
  const sb = document.getElementById('sidebarNav');
  if (!rail || !sb) return;
  const allowedMods = MODULES.filter((m) => {
    if (!m.personas.includes(state.persona)) return false;
    if (builderAuthSession.user && !builderAuthSession.user.is_admin && BUILDER_VIEW_FEATURE_MAP[m.id]) {
      return canBuilderFeature(m.id);
    }
    return true;
  });

  rail.innerHTML = allowedMods.map((m, idx) => {
    const sep = idx > 0 && allowedMods[idx - 1].group !== m.group ? '<div class="rail-sep"></div>' : '';
    const alarmDot = m.id === 'alarms' ? '<span class="rail-badge" id="railAlarmBadge">0</span>' : '';
    const label = tr(state.lang, `mod.${m.id}`);
    return `${sep}<button class="rail-btn ${m.id === state.activeView ? 'active' : ''}" data-nav="${m.id}" title="${escHtml(label)} (${m.key})">
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter">${m.icon}</svg>
      ${alarmDot}
    </button>`;
  }).join('');

  const groups = ['Builder', 'Operations', 'Engineering', 'Data Plane', 'Governance'];
  sb.innerHTML = groups.map(g => {
    const items = allowedMods.filter(m => m.group === g);
    if (!items.length) return '';
    const hasReports = g === 'Operations' && items.some(m => m.id === 'reports');
    return `<div class="sb-group">${escHtml(tr(state.lang, `group.${g}`))}</div>` + items.map(m => `
      <button class="sb-item ${m.id === state.activeView ? 'active' : ''}" data-nav="${m.id}">
        <span class="sb-item-left">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" style="flex-shrink:0;opacity:0.88;">${m.icon}</svg>
          <span class="sb-item-label">${escHtml(tr(state.lang, `mod.${m.id}`))}</span>
        </span>
        <span class="num" style="font-size:9.5px;color:var(--text-muted);white-space:nowrap;flex-shrink:0;">${m.key}</span>
      </button>${m.id === 'reports' ? '<div id="p4LiveOpsNav"></div>' : ''}
    `).join('') + (g === 'Operations' && !hasReports ? '<div id="p4LiveOpsNav"></div>' : '');
  }).join('') + `
    <div id="sbDesignLibrarySection" style="margin-top:6px;border-top:1px solid var(--border-hairline);padding-top:6px;">
      <button type="button" class="sb-item" id="sbLibDropdownToggle" aria-expanded="${libraryDropdownOpen ? 'true' : 'false'}" style="font-weight:600;">
        <span class="sb-item-left">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" style="flex-shrink:0;opacity:0.9;"><path d="M8 1.8L13.8 5v6L8 14.2 2.2 11V5L8 1.8z"/><path d="M2.2 5L8 8.2 13.8 5M8 8.2v6"/></svg>
          <span class="sb-item-label">2D/3D Library</span>
        </span>
        <span id="sbLibChevron" class="num" style="font-size:10px;color:var(--text-muted);">${libraryDropdownOpen ? '▾' : '▸'}</span>
      </button>
      <div id="sbLibDropdownMenu" style="display:${libraryDropdownOpen ? 'flex' : 'none'};flex-direction:column;gap:2px;padding-left:14px;margin-top:2px;">
        <button type="button" class="sb-item" data-lib-filter="2d" style="padding:4px 8px;font-size:11.5px;">
          <span class="sb-item-left">
            <span class="sdot" style="background:var(--flow-cyan);flex-shrink:0;"></span>
            <span class="sb-item-label">2D Components</span>
          </span>
          <span class="num" style="font-size:9px;color:var(--flow-cyan);">SVG</span>
        </button>
        <button type="button" class="sb-item" data-lib-filter="3d" style="padding:4px 8px;font-size:11.5px;">
          <span class="sb-item-left">
            <span class="sdot" style="background:var(--status-ok);flex-shrink:0;"></span>
            <span class="sb-item-label">3D Components</span>
          </span>
          <span class="num" style="font-size:9px;color:var(--status-ok);">GLB</span>
        </button>
        <button type="button" class="sb-item" data-lib-filter="all" style="padding:4px 8px;font-size:11.5px;">
          <span class="sb-item-left">
            <span class="sdot" style="background:var(--text-muted);flex-shrink:0;"></span>
            <span class="sb-item-label">All / Twin Catalog</span>
          </span>
          <span class="num" style="font-size:9px;color:var(--text-muted);">ALL</span>
        </button>
      </div>
    </div>
    <div id="projectModulesNav"></div>
  `;

  // Strictly scoped to #iconRail and #sidebarNav (fixes Wave 0 duplicate #mobileBottomNav listener issue)
  document.querySelectorAll('#iconRail [data-nav], #sidebarNav [data-nav]').forEach(btn => {
    btn.addEventListener('click', () => setView(btn.dataset.nav));
  });
  const libToggle = sb.querySelector('#sbLibDropdownToggle');
  const libMenu = sb.querySelector('#sbLibDropdownMenu');
  const libChev = sb.querySelector('#sbLibChevron');
  libToggle?.addEventListener('click', () => {
    libraryDropdownOpen = !libraryDropdownOpen;
    if (libMenu) libMenu.style.display = libraryDropdownOpen ? 'flex' : 'none';
    if (libChev) libChev.textContent = libraryDropdownOpen ? '▾' : '▸';
    libToggle.setAttribute('aria-expanded', libraryDropdownOpen ? 'true' : 'false');
  });
  sb.querySelectorAll('[data-lib-filter]').forEach(btn => {
    btn.addEventListener('click', () => {
      openProjectModule('component-library', { initialFilter: btn.dataset.libFilter || 'all' });
    });
  });
  void renderProjectModulesNav();
  syncProjectModulesActiveState();
  syncChrome();
}

function setView(id) {
  if (builderAuthSession.user && !builderAuthSession.user.is_admin && id !== 'p4-live-host' && id !== 'mod-host') {
    if (BUILDER_VIEW_FEATURE_MAP[id] && !canBuilderFeature(id)) {
      showToast(`Access denied: "${id}" is restricted by your Main System Builder role.`);
      return;
    }
  }
  if (id === 'design-studio') {
    openProjectModule('design-studio');
    return;
  }
  if (id === 'component-library') {
    openProjectModule('component-library', { initialFilter: 'all' });
    return;
  }
  if (!RENDERERS[id]) return;
  const mod = MODULES.find(m => m.id === id);
  if (!POPOUT_KIND && mod && !mod.personas.includes(state.persona)) {
    state.persona = mod.personas.includes('engineer') ? 'engineer' : 'architect';
    savePref('persona', state.persona);
    document.body.classList.toggle('persona-operator', state.persona === 'operator');
    document.querySelectorAll('[data-persona]').forEach(b => b.classList.toggle('active', b.dataset.persona === state.persona));
    const titleEl = document.getElementById('sbPersonaTitle');
    if (titleEl) titleEl.textContent = tr(state.lang, `persona.${state.persona}.sub`);
    buildNav();
  }

  if (state.activeView === 'mod-host' && id !== 'mod-host') {
    unmountActiveProjectModule();
  }
  if (state.activeView === 'p4-live-host' && id !== 'p4-live-host') {
    unmountAllP4Live();
    if (externalInspectorOwner) hostInspectorPort.release();
  }
  if (state.activeView === 'designer-ai' && id !== 'designer-ai') {
    // Non-blocking: NEVER destroy or cancel background Designer AI streams on view switch!
    designerAiHandle?.deactivate?.();
  }
  state.activeView = id;
  const hideInspector = shouldHideInspectorForView(id);
  document.getElementById('appShell')?.setAttribute('data-hide-inspector', hideInspector ? 'true' : 'false');
  document.querySelectorAll('.view-pane').forEach(p => p.classList.toggle('active', p.id === `view-${id}`));
  document.querySelectorAll('#iconRail [data-nav], #sidebarNav [data-nav]').forEach(b => b.classList.toggle('active', b.dataset.nav === id));
  document.querySelectorAll('#mobileBottomNav [data-mob-nav]').forEach(b => b.classList.toggle('active', b.dataset.mobNav === id));
  syncProjectModulesActiveState();

  window.__winccShell?.setActiveView(id, {
    moduleId: id === 'mod-host' ? activeModuleId : null,
    focusFeatureId: id === 'mod-host' ? (activeModuleOptions?.focusFeatureId || null) : null,
    activeZoneId: id === 'mod-host' ? (activeModuleOptions?.activeZoneId || null) : null,
    p4Section: id === 'p4-live-host' ? activeP4LiveSection : null,
  });

  if (id !== 'console') {
    try { twin3D.pause(); } catch { /* safe */ }
  }
  renderActiveView();
  if (!POPOUT_KIND) renderActiveProjectBar();
  if (id === 'console' && state.consoleMode !== '2d') {
    setTimeout(() => { twin3D.resize(); twin3D.resume(); }, 30);
  }
  if (!POPOUT_KIND && !hideInspector) renderInspector(false);
}

const PART_PILLS = [
  { id: 'p1', label: 'P1 Catalogue', view: 'catalog', views: ['catalog'] },
  { id: 'comm-proto', label: 'Comm Protocol', view: 'comm-protocol', views: ['comm-protocol'] },
  { id: 'p2', label: 'P2 Conn/Tags', view: 'collectors', views: ['collectors', 'fleet-gis'] },
  { id: 'device-config', label: 'Device Config', view: 'device-config', views: ['device-config'] },
  { id: 'p3', label: 'P3 Studio 2D/3D', view: 'console', views: ['console', 'designer'] },
  { id: 'p4', label: 'P4 Runtime/Hist/Reports', view: 'overview', views: ['overview', 'alarms', 'historian', 'reports', 'enterprise-ops'] },
  { id: 'p5', label: 'P5 AI', view: 'studio', views: ['studio'] },
  { id: 'p6', label: 'P6 Security/Audit', view: 'admin', views: ['admin', 'cyber-vision'] },
  { id: 'p7', label: 'P7 Deploy/Recovery', view: 'deploy-fleet', views: ['deploy-fleet'] },
];

function renderActiveProjectBar() {
  const bar = document.getElementById('activeProjectBar');
  if (!bar) return;
  const proj = getActiveClientProject();
  const bp = proj ? getActiveBlueprint() : null;
  const projects = Array.isArray(state.builderProjects) ? state.builderProjects : [];
  const providerShortLabel = formatAgentProviderShortLabel(getCachedAgentSettings());

  const projSelector = projects.length > 0 ? `
    <select class="tb-select" id="pcbProjectSelect" aria-label="Switch Active Client Project" ${state.projectSwitchPending ? 'disabled aria-busy="true"' : ''} title="Switch Client Project (Isolated Local Demo State)" style="max-width:210px;height:24px;font-size:11px;">
      ${!proj ? `<option value="" selected>— Seeded GIS Site (${escHtml(state.activeSite)}) —</option>` : ''}
      ${projects.map(p => `<option value="${escHtml(p.id)}" ${p.id === state.activeProjectId ? 'selected' : ''}>${escHtml(p.name)} (${escHtml(p.templateId)} · ${escHtml(String(p.id).slice(-4))})</option>`).join('')}
    </select>` : '';

  bar.innerHTML = `
    <div class="pcb-left">
      <button class="btn sm ${state.activeView === 'builder' && state.builderScreen === 'workspace' ? 'primary' : ''}" id="pcbOpenBuilderBtn" title="Project Builder Workspace (G N)">⚡ Builder</button>
      ${proj && bp ? `
        <span class="chip cyan" id="pcbActiveSector">${escHtml(bp.template.category)} · ${escHtml(bp.template.name)}</span>
        <span class="num" id="pcbScaleBadge" style="font-size:11px;color:var(--text-primary);font-weight:700;">${bp.counts.totalDevices} dev · ${bp.counts.totalTags.toLocaleString()} tags</span>
        <span class="chip warn" id="pcbSimHwChip">SIM ONLY · HW LOCKED</span>
        ${projSelector}
        <button class="btn sm" id="pcbBackEditBtn" title="Edit Client Requirements & Rebuild">← Back / Edit</button>
      ` : projects.length > 0 ? `
        <span class="chip warn" id="pcbActiveSector">SEEDED GIS SITE · ${escHtml(state.activeSite)} (PROJECT DETACHED)</span>
        <span class="chip warn" id="pcbSimHwChip">SIM ONLY · HW LOCKED</span>
        ${projSelector}
      ` : `
        <span style="font-size:11px;color:var(--text-secondary);">No client project built yet — use <strong>New Client Project</strong> to assemble a sector workspace.</span>
        <span class="chip warn" id="pcbSimHwChip">SIM ONLY · HW LOCKED</span>
      `}
      <button class="btn sm ok" id="pcbNewProjBtn">+ New Project</button>
      <button class="btn sm ${state.activeView === 'existing-projects' ? 'primary' : ''}" id="pcbExistingProjBtn" title="View Existing Real SCADA Projects (SQLite)">Existing Project</button>
      <button class="btn sm" id="pcbAgentSettingsBtn" title="Configure Local Ollama Qwen / Gemini / OpenAI API Settings">Agent/API · ${escHtml(providerShortLabel)}</button>
    </div>
    <div class="pcb-right">
      <div class="pcb-parts" id="pcbPartsNav" aria-label="Parts 1 to 8 Navigation">
        ${PART_PILLS.filter((p) => !builderAuthSession.user || builderAuthSession.user.is_admin || !BUILDER_VIEW_FEATURE_MAP[p.view] || canBuilderFeature(p.view)).map(p => `<button class="pcb-part-pill ${p.views.includes(state.activeView) ? 'active' : ''}" data-pcb-view="${p.view}" data-part="${p.id}">${escHtml(p.label)}</button>`).join('')}
      </div>
    </div>
  `;

  applyBenchModeChips(state.benchStatus);
  document.getElementById('pcbOpenBuilderBtn')?.addEventListener('click', () => {
    if (getActiveClientProject()) state.builderScreen = 'workspace';
    else state.builderScreen = 'entry';
    setView('builder');
  });
  document.getElementById('pcbBackEditBtn')?.addEventListener('click', () => editClientProject(state.activeProjectId));
  document.getElementById('pcbNewProjBtn')?.addEventListener('click', () => startNewClientProject());
  document.getElementById('pcbExistingProjBtn')?.addEventListener('click', () => setView('existing-projects'));
  document.getElementById('pcbAgentSettingsBtn')?.addEventListener('click', () => ctx.openAgentSettings());
  document.getElementById('pcbProjectSelect')?.addEventListener('change', (e) => {
    const nextId = e.target.value;
    if (nextId) selectClientProject(nextId, state.activeView === 'builder' ? 'workspace' : state.builderScreen);
  });
  bar.querySelectorAll('[data-pcb-view]').forEach(btn => {
    btn.addEventListener('click', () => setView(btn.dataset.pcbView));
  });
}

function renderActiveView() {
  const pane = document.getElementById(`view-${state.activeView}`);
  if (pane && RENDERERS[state.activeView]) {
    withPreservedFocus(pane, () => RENDERERS[state.activeView](pane, ctx));
  }
}
// ==================== PINNED LIVE TAG WATCHLIST STRIP ====================
function renderWatchlistStrip() {
  const el = document.getElementById('watchlistStrip');
  const btn = document.getElementById('toggleWatchlistBtn');
  if (!el) return;
  if (btn) btn.classList.toggle('active', !!state.watchlistOpen);
  el.style.display = state.watchlistOpen ? 'flex' : 'none';
  if (!state.watchlistOpen) return;

  const snap = getEffectiveSnapshot();
  const validPins = state.pinnedTags.filter(id => snap.assets[id]);
  if (!validPins.length) {
    el.innerHTML = `<span class="pane-title" style="margin-right:6px;">📌 ${escHtml(tr(state.lang, 'wl.title'))}</span><span style="font-size:11px;color:var(--text-muted);">${escHtml(tr(state.lang, 'wl.empty'))}</span>`;
    return;
  }

  el.innerHTML = `<span class="pane-title" style="margin-right:4px;">📌 ${escHtml(tr(state.lang, 'wl.title'))}</span>` +
    validPins.map(id => `
      <span class="wl-pill ${state.selectedAsset === id ? 'selected' : ''}" data-wl-select="${escHtml(id)}">
        <span class="sdot ok" id="wl-dot-${escHtml(id)}"></span>
        <strong>${escHtml(id)}</strong>
        <span class="num" id="wl-val-${escHtml(id)}">—</span>
        <button class="wl-unpin" data-wl-unpin="${escHtml(id)}" title="Unpin">×</button>
      </span>
    `).join('');

  el.querySelectorAll('[data-wl-select]').forEach(p => {
    p.addEventListener('click', (e) => {
      if (e.target.closest('[data-wl-unpin]')) return;
      state.selectedAsset = p.dataset.wlSelect;
      broadcastSync('SELECT_ASSET', { assetId: state.selectedAsset });
      renderInspector(true);
      patchWatchlistStrip();
      if (state.activeView === 'console') {
        twin3D.flyToAsset(state.selectedAsset);
        patchConsole(document.getElementById('view-console'), ctx);
      }
    });
  });
  el.querySelectorAll('[data-wl-unpin]').forEach(b => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      togglePinTag(b.dataset.wlUnpin);
    });
  });
  patchWatchlistStrip();
}

function patchWatchlistStrip() {
  if (!state.watchlistOpen) return;
  const snap = getEffectiveSnapshot();
  state.pinnedTags.forEach(id => {
    const a = snap.assets[id];
    if (!a) return;
    const allowed = isAssetAllowed(id);
    const q = getEffectiveQuality(id, snap);
    const hasCrit = allowed && snap.alarms.some(al => al.asset === id && al.status === 'ACTIVE');
    const dot = document.getElementById(`wl-dot-${id}`);
    if (dot) dot.className = `sdot ${!allowed ? '' : hasCrit ? 'crit' : q === 'GOOD' ? 'ok' : 'warn'}`;
    const val = document.getElementById(`wl-val-${id}`);
    if (val) val.textContent = allowed ? `${a.kw.toFixed(1)} kW` : 'ACL';
  });
}

// ==================== RIGHT DOCK: HERO INSPECTOR + 5-AGENT COPILOT ====================
function setDock(tab) {
  if (externalInspectorOwner) {
    if (tab === 'inspector') hostInspectorPort.open();
    return;
  }
  if (shouldHideInspectorForView(state.activeView)) return;
  state.activeDock = tab;
  const shell = document.getElementById('appShell');
  shell?.classList.remove('inspector-closed');
  document.getElementById('toggleInspectorBtn')?.classList.add('active');
  document.getElementById('dockTabInsp')?.classList.toggle('active', tab === 'inspector');
  document.getElementById('dockTabCopilot')?.classList.toggle('active', tab === 'copilot');
  document.getElementById('dockInspector')?.classList.toggle('active', tab === 'inspector');
  document.getElementById('dockCopilot')?.classList.toggle('active', tab === 'copilot');
  if (tab === 'inspector') renderInspector(true);
  else renderCopilotDock();
}

function openCopilot() {
  setDock('copilot');
  setTimeout(() => document.getElementById('swarmInput')?.focus(), 40);
}

function askCopilot(promptText) {
  openCopilot();
  handleCopilotQuery(promptText, { onFlyAsset: flyTo3DAsset, onNavigate: setView });
}

function renderCopilotDock() {
  const el = document.getElementById('dockCopilot');
  if (!el) return;
  renderCopilot(el, { onFlyAsset: flyTo3DAsset, onNavigate: setView });
}

function flyTo3DAsset(assetId) {
  if (!state.assets[assetId]) return;
  state.selectedAsset = assetId;
  broadcastSync('SELECT_ASSET', { assetId });
  if (POPOUT_KIND === '3d') {
    twin3D.flyToAsset(assetId);
    twin3D.update(getEffectiveSnapshot());
    return;
  }
  if (state.consoleMode === '2d') {
    state.consoleMode = 'split';
    savePref('consoleMode', 'split');
  }
  setView('console');
  setTimeout(() => {
    twin3D.resize();
    twin3D.flyToAsset(assetId);
    twin3D.update(getEffectiveSnapshot());
  }, 50);
}

function triggerCascadeReplay() {
  loadChillerCascadeReplay();
  syncDvrBar();
  broadcastSync('DVR_CASCADE', { siteId: state.activeSite });
  showToast('Time-Machine DVR: Playing 60-frame Chiller Trip Cascade across 2D + 3D + Telemetry + Alarms + Trends!');
}

function syncSiteSelect() {
  populateSiteSelect();
}

function buildSparklineGeometry(spark) {
  const arr = spark.length ? spark : [0, 0];
  const minV = Math.min(...arr);
  const maxV = Math.max(...arr);
  const avgV = arr.reduce((a, b) => a + b, 0) / arr.length;
  const pad = Math.max(2, (maxV - minV) * 0.25);
  const lo = Math.max(0, minV - pad);
  const hi = maxV + pad;
  const span = Math.max(1, hi - lo);
  const pts = arr.map((v, i) => {
    const x = arr.length > 1 ? (i / (arr.length - 1)) * 272 + 4 : 140;
    const y = 46 - ((v - lo) / span) * 36;
    return [x, y];
  });
  const lineD = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const areaD = `${lineD} L${pts[pts.length - 1][0].toFixed(1)},50 L${pts[0][0].toFixed(1)},50 Z`;
  const last = pts[pts.length - 1];
  return { lineD, areaD, lastX: last[0].toFixed(1), lastY: last[1].toFixed(1), minV, avgV, maxV };
}

function renderInspector(forceRebuild = false) {
  if (externalInspectorOwner) return;
  const body = document.getElementById('inspBody');
  if (!body) return;
  const snap = getEffectiveSnapshot();
  const id = snap.assets[state.selectedAsset] ? state.selectedAsset : Object.keys(snap.assets)[0];
  state.selectedAsset = id;
  const a = snap.assets[id];
  if (!a) return;

  const allowed = isAssetAllowed(id);
  const isPinned = state.pinnedTags.includes(id);
  const isBess = a.assetClass === 'bess' || a.socPct !== undefined;
  const inspKey = `${state.activeSite}:${id}:${state.role}:${state.lang}:${state.rev}:${isPinned}:${isBess}:${state.revisions.length}`;

  if (forceRebuild || body.dataset.inspKey !== inspKey) {
    body.dataset.inspKey = inspKey;
    const rated = a.ratedKw || 250;
    body.innerHTML = `
      <div style="font-size:13px;font-weight:700;color:var(--text-primary);margin-bottom:2px;">${allowed ? escHtml(a.name) : 'Restricted Device'}</div>
      <div style="font-size:10.5px;color:var(--text-muted);margin-bottom:8px;">${allowed ? escHtml(a.model) : `Masked by ${escHtml(state.role.toUpperCase())} ACL`} · ${escHtml(state.rev)}</div>

      ${allowed ? `
        <div class="insp-hero">
          <div class="insp-hero-top">
            <span class="insp-hero-kw num" id="inspHeroKw">—</span>
            <span class="insp-hero-util num" id="inspUtilPct">—% of ${rated} kW</span>
          </div>
          <div style="font-size:10px;color:var(--text-muted);">${escHtml(tr(state.lang, 'insp.mai'))}</div>
          ${renderMAI(Math.abs(a.kw), 0, rated, rated * 0.15, rated * 0.85, rated * 0.96, true, 'inspMai')}
        </div>
      ` : ''}

      <div class="kv-table">
        <div class="kv-item eng-only"><span class="k">point_uid</span><span class="v num" style="color:var(--flow-cyan);font-size:10px;">${allowed ? escHtml(a.uid) : '••••••••••••'}</span></div>
        <div class="kv-item"><span class="k">${escHtml(tr(state.lang, 'insp.ratedCap'))}</span><span class="v num">${allowed ? rated + ' kW' : 'MASKED'}</span></div>
        ${allowed && isBess ? `<div class="kv-item"><span class="k">${state.lang === 'bn' ? 'ব্যাটারি SOC' : 'Battery SOC'}</span><span class="v num" id="inspSocVal">—</span></div>` : ''}
        ${allowed && !isBess && a.temp !== undefined ? `<div class="kv-item"><span class="k">${escHtml(tr(state.lang, 'insp.supplyTemp'))}</span><span class="v num" id="inspTempVal">—</span></div>` : ''}
        ${allowed && a.flow !== undefined ? `<div class="kv-item"><span class="k">${escHtml(tr(state.lang, 'insp.loopFlow'))}</span><span class="v num" id="inspFlowVal">—</span></div>` : ''}
        ${allowed && a.pf !== undefined ? `<div class="kv-item"><span class="k">${escHtml(tr(state.lang, 'insp.voltPf'))}</span><span class="v num" id="inspVoltVal">—</span></div>` : ''}
        ${allowed && a.vibMmS !== undefined ? `<div class="kv-item"><span class="k">${escHtml(tr(state.lang, 'insp.pdmVib'))}</span><span class="v num">${a.vibMmS} mm/s · ${a.rulDays}d</span></div>` : ''}
        <div class="kv-item"><span class="k">${escHtml(tr(state.lang, 'insp.bus'))}</span><span class="v num" style="font-size:10px;">${allowed ? escHtml(a.bus) : 'ACL Masked'}</span></div>
        <div class="kv-item eng-only"><span class="k">${escHtml(tr(state.lang, 'insp.tagSeq'))}</span><span class="v num" id="inspSeqVal">—</span></div>
        <div class="kv-item"><span class="k">${escHtml(tr(state.lang, 'insp.writeCtrl'))}</span><span class="v"><span class="chip ok">READ_ONLY</span></span></div>
      </div>

      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
        <span class="pane-title">${escHtml(tr(state.lang, 'insp.trendTitle'))} · ${escHtml(id)}</span>
        <span class="num" id="inspSparkStats" style="font-size:9.5px;color:var(--text-muted);">—</span>
      </div>
      ${allowed ? `
        <svg viewBox="0 0 280 54" style="width:100%;height:56px;background:var(--bg-input);border:1px solid var(--border-subtle);margin-bottom:8px;display:block;">
          <defs>
            <linearGradient id="inspAreaGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="var(--flow-cyan)" stop-opacity="0.34"/>
              <stop offset="100%" stop-color="var(--flow-cyan)" stop-opacity="0.02"/>
            </linearGradient>
          </defs>
          <path id="inspSparkArea" d="" fill="url(#inspAreaGrad)"/>
          <path id="inspSparkLine" d="" fill="none" stroke="var(--flow-cyan)" stroke-width="1.7"/>
          <circle id="inspSparkDot" cx="276" cy="26" r="3" fill="var(--flow-cyan)" stroke="var(--bg-canvas)" stroke-width="1.2"/>
        </svg>` : `<div style="padding:14px;text-align:center;background:var(--bg-input);border:1px solid var(--border-subtle);color:var(--text-muted);font-size:11px;margin-bottom:8px;">Trend masked by ${escHtml(state.role.toUpperCase())} ACL</div>`}

      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:5px;margin-bottom:6px;">
        <button class="btn sm primary" id="inspFly3d">${escHtml(tr(state.lang, 'insp.fly3d'))}</button>
        <button class="btn sm" id="inspAskAi">${escHtml(tr(state.lang, 'insp.askAi'))}</button>
        <button class="btn sm ${isPinned ? 'ok' : ''}" id="inspPinBtn">${escHtml(tr(state.lang, isPinned ? 'insp.pinned' : 'insp.pin'))}</button>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:5px;margin-bottom:8px;">
        <button class="btn sm" id="inspQrScanBtn">▦ ${escHtml(tr(state.lang, 'act.scanQr'))}</button>
        <button class="btn sm" id="inspPop3dBtn">↗ Popout 3D</button>
      </div>

      <details class="insp-rev-details eng-only" id="inspRevDetails">
        <summary>${escHtml(tr(state.lang, 'insp.revisions'))} (${state.revisions.length})</summary>
        <div class="kv-table" style="margin:6px 0 0;">
          ${state.revisions.slice(0, 4).map(r => `
            <div class="kv-item">
              <span class="k num">${escHtml(r.id)}</span>
              <span class="v" style="display:inline-flex;gap:4px;align-items:center;">
                <button class="btn sm" data-rev-diff="${escHtml(r.id)}" title="${escHtml(tr(state.lang, 'act.diff'))}">Diff</button>
                ${r.status === 'ACTIVE'
                  ? '<span class="chip ok">ACTIVE</span>'
                  : `<button class="btn sm" data-rollback="${escHtml(r.id)}" ${state.role !== 'publisher' ? 'disabled' : ''}>${escHtml(tr(state.lang, 'insp.rollback'))}</button>`}
              </span>
            </div>
          `).join('')}
        </div>
      </details>
    `;

    document.getElementById('inspFly3d')?.addEventListener('click', () => flyTo3DAsset(id));
    document.getElementById('inspAskAi')?.addEventListener('click', () => askCopilot(`Analyze live health and telemetry of ${id}`));
    document.getElementById('inspPinBtn')?.addEventListener('click', () => {
      togglePinTag(id);
      renderInspector(true);
    });
    document.getElementById('inspQrScanBtn')?.addEventListener('click', () => openQrScan(''));
    document.getElementById('inspPop3dBtn')?.addEventListener('click', () => openPopout('3d'));

    body.querySelectorAll('button[data-rev-diff]').forEach(btn => {
      btn.addEventListener('click', () => openRevDiff(btn.dataset.revDiff, state.rev));
    });
    body.querySelectorAll('button[data-rollback]').forEach(btn => {
      btn.addEventListener('click', () => {
        const targetRev = rollbackToRevision(btn.dataset.rollback);
        if (!targetRev) return;
        showToast(`Rolled back active signed bundle cleanly to ${state.rev}!`);
      });
    });
  }

  patchInspectorTick();
}

function patchInspectorTick() {
  if (externalInspectorOwner) return;
  const snap = getEffectiveSnapshot();
  const id = snap.assets[state.selectedAsset] ? state.selectedAsset : Object.keys(snap.assets)[0];
  const a = snap.assets[id];
  if (!a) return;
  const allowed = isAssetAllowed(id);
  const effQ = getEffectiveQuality(id, snap);
  const hasCrit = allowed && snap.alarms.some(al => al.asset === id && al.status === 'ACTIVE');
  const qCls = !allowed ? '' : hasCrit ? 'crit' : effQ === 'GOOD' ? 'ok' : 'warn';

  const titleEl = document.getElementById('inspTitle');
  if (titleEl) titleEl.textContent = `${tr(state.lang, 'insp.assetPrefix')} · ${id}`;
  const b = document.getElementById('inspBadge');
  if (b) { b.className = `chip ${qCls}`; b.textContent = allowed ? (hasCrit ? 'CRIT' : effQ) : 'ACL MASKED'; }

  if (!allowed) return;
  const rated = a.ratedKw || 250;
  const utilPct = Math.min(120, Math.round((Math.abs(a.kw) / rated) * 100));
  const setTxt = (elId, v) => { const el = document.getElementById(elId); if (el) el.textContent = v; };

  setTxt('inspHeroKw', `${Number(a.kw || 0).toFixed(1)} kW`);
  setTxt('inspUtilPct', `${utilPct}% of ${rated} kW`);
  const ptr = document.getElementById('inspMai-ptr');
  if (ptr) {
    const pos = Math.max(0, Math.min(100, (Math.abs(a.kw || 0) / rated) * 100));
    ptr.style.left = `${pos.toFixed(1)}%`;
    ptr.className = `mai-pointer ${pos >= 96 ? 'crit' : pos > 85 ? 'warn' : ''}`;
  }
  const isBess = a.assetClass === 'bess' || a.socPct !== undefined;
  if (isBess) {
    const socStr = Number.isFinite(Number(a.socPct)) ? `${Number(a.socPct).toFixed(0)}%` : '—';
    const tempSuffix = Number.isFinite(Number(a.temp)) ? ` · ${Number(a.temp).toFixed(1)} °C` : '';
    setTxt('inspSocVal', `${socStr}${tempSuffix}`);
  } else if (a.temp !== undefined && a.temp !== null && Number.isFinite(Number(a.temp))) {
    const hasCop = a.cop !== undefined && a.cop !== null && Number.isFinite(Number(a.cop));
    setTxt('inspTempVal', hasCop ? `${Number(a.temp).toFixed(1)} °C · COP ${a.cop}` : `${Number(a.temp).toFixed(1)} °C`);
  }
  if (a.flow !== undefined && a.flow !== null && Number.isFinite(Number(a.flow))) setTxt('inspFlowVal', `${Number(a.flow).toFixed(1)} m³/h`);
  if (a.pf !== undefined && a.pf !== null && Number.isFinite(Number(a.pf))) setTxt('inspVoltVal', `${a.volt ?? '—'} V · PF ${Number(a.pf).toFixed(3)}`);
  setTxt('inspSeqVal', `#${a.tagSeq ?? 0}`);

  const spark = getEffectiveSeries(id, 20);
  const g = buildSparklineGeometry(spark);
  const area = document.getElementById('inspSparkArea');
  const line = document.getElementById('inspSparkLine');
  const dot = document.getElementById('inspSparkDot');
  if (area) area.setAttribute('d', g.areaD);
  if (line) line.setAttribute('d', g.lineD);
  if (dot) { dot.setAttribute('cx', g.lastX); dot.setAttribute('cy', g.lastY); }
  setTxt('inspSparkStats', `MIN ${g.minV.toFixed(0)} · AVG ${g.avgV.toFixed(0)} · MAX ${g.maxV.toFixed(0)}`);
}

// ==================== TOPBAR CHROME & MACHINED DVR BAR + ALARM PIPS ====================
function syncChrome() {
  const snap = getEffectiveSnapshot();
  const revEl = document.getElementById('sbRevBadge');
  if (revEl) revEl.textContent = state.rev;
  const clkEl = document.getElementById('tbClock');
  if (clkEl) clkEl.textContent = snap.ts;
  const popClk = document.getElementById('popoutClock');
  if (popClk) popClk.textContent = snap.ts;

  const staleCount = Object.keys(snap.assets).filter(id => isAssetAllowed(id) && getEffectiveQuality(id, snap) !== 'GOOD').length;
  syncFatPopover();
  const seqChip = document.getElementById('sbSeqChip');
  if (seqChip) {
    seqChip.textContent = `#${snap.seq} · ${staleCount} stale`;
    seqChip.style.color = staleCount ? 'var(--status-warn)' : 'var(--status-ok)';
  }

  const critCount = snap.alarms.filter(a => a.status === 'ACTIVE' && isAssetAllowed(a.asset)).length;
  const tbChip = document.getElementById('tbAlarmChip');
  const tbDot = document.getElementById('tbAlarmDot');
  const tbText = document.getElementById('tbAlarmText');
  const railBadge = document.getElementById('railAlarmBadge');
  if (tbText) tbText.textContent = `${critCount} ${tr(state.lang, 'tb.crit')}`;
  if (tbChip) tbChip.className = critCount > 0 ? 'chip crit' : 'chip';
  if (tbDot) tbDot.className = critCount > 0 ? 'sdot crit' : 'sdot ok';
  if (railBadge) {
    railBadge.textContent = critCount;
    railBadge.classList.toggle('show', critCount > 0);
  }
  syncDvrBar();
}

function syncDvrBar() {
  const bar = document.getElementById('dvrBar');
  const chip = document.getElementById('dvrModeChip');
  const slider = document.getElementById('dvrSlider');
  const playBtn = document.getElementById('dvrPlayBtn');
  const liveBtn = document.getElementById('dvrLiveBtn');
  const pipsEl = document.getElementById('dvrPips');
  const lbl = document.getElementById('dvrTimeLabel');
  if (!bar || !slider) return;

  const buf = state.dvrScenarioBuffer || state.dvrBuffer;
  const maxIdx = Math.max(0, buf.length - 1);
  slider.max = String(maxIdx);

  if (state.dvrMode === 'replay') {
    bar.classList.add('replay-active');
    chip.className = 'chip warn';
    chip.textContent = tr(state.lang, 'dvr.modeReplay');
    if (liveBtn) liveBtn.style.display = 'inline-flex';
    slider.value = String(Math.min(maxIdx, state.dvrCursor));
    playBtn.textContent = state.dvrPlaying ? '⏸' : '▶';
    const frame = buf[Math.min(maxIdx, state.dvrCursor)];
    lbl.textContent = `${frame ? frame.ts : '--:--:--'} · ${state.dvrCursor + 1}/${buf.length}f`;
  } else {
    bar.classList.remove('replay-active');
    chip.className = 'chip ok';
    chip.textContent = tr(state.lang, 'dvr.modeLive');
    if (liveBtn) liveBtn.style.display = 'none';
    slider.value = String(maxIdx);
    playBtn.textContent = '▶';
    lbl.textContent = `${tr(state.lang, 'dvr.lblLive')} · ${state.dvrBuffer.length}/120f`;
  }

  if (pipsEl && buf.length > 1) {
    const step = Math.max(1, Math.floor(buf.length / 40));
    const pips = [];
    for (let i = 0; i < buf.length; i += step) {
      const f = buf[i];
      const hasCrit = f.chillerOvertemp || (f.alarms && f.alarms.some(a => a.status === 'ACTIVE' && a.rule.includes('Temp')));
      const hasWarn = !hasCrit && (f.rs485Fault || f.connectionDegraded || (f.alarms && f.alarms.length > 0));
      if (hasCrit || hasWarn) {
        const pct = ((i / Math.max(1, buf.length - 1)) * 100).toFixed(1);
        pips.push(`<span class="dvr-pip ${hasCrit ? 'crit' : 'warn'}" style="left:${pct}%;"></span>`);
      }
    }
    pipsEl.innerHTML = pips.join('');
  } else if (pipsEl) {
    pipsEl.innerHTML = '';
  }
}

function syncFatPopover() {
  const setBtn = (btnId, cls, on, valId, text) => {
    const btn = document.getElementById(btnId);
    if (btn && cls) btn.classList.toggle(cls, !!on);
    const v = valId && document.getElementById(valId);
    if (v) v.textContent = text;
  };
  setBtn('fatPgOutage', 'warn-on', state.pgOffline, 'fatPgVal', state.pgOffline ? 'DOWN' : 'OFF');
  setBtn('fatRs485', 'warn-on', state.rs485Fault, 'fatRsVal', state.rs485Fault ? '2/9' : 'OFF');
  setBtn('fatChiller', 'crit-on', state.chillerOvertemp, 'fatChVal', state.chillerOvertemp ? 'CRIT' : 'OFF');
  setBtn('fatNetDrop', 'crit-on', state.connectionDegraded, 'fatNetVal', state.connectionDegraded ? 'DEG' : 'OFF');
  setBtn('fatBrownout', 'warn-on', state.collectorBrownout, 'fatBrVal', state.collectorBrownout ? 'BOOT' : 'RUN');
  setBtn('fatBrowserOff', 'warn-on', state.browserClosedSim, 'fatBwVal', state.browserClosedSim ? 'REC' : 'OFF');
  setBtn('fatTagGap', 'warn-on', state.tagSeqGapActive, null, null);
}

// ==================== AUTH LOCK SCREEN MODAL (CTRL+L) ====================
function openLockScreen(reason = 'Workstation locked by operator (Ctrl+L)') {
  lockSession(reason);
  syncAuthModal();
}

function syncAuthModal() {
  const scrim = document.getElementById('authLockScrim');
  if (!scrim) return;
  scrim.classList.toggle('open', !!state.sessionLocked);
  if (!state.sessionLocked) return;

  const reasonEl = document.getElementById('authLockReason');
  if (reasonEl) reasonEl.textContent = state.lockReason || 'Workstation locked. Authenticate to resume.';
  const errEl = document.getElementById('authErrMsg');
  if (errEl) { errEl.style.display = 'none'; errEl.textContent = ''; }

  const sel = document.getElementById('authUserSelect');
  if (sel) {
    sel.innerHTML = state.users.map(u => `<option value="${escHtml(u.id)}" ${u.id === state.activeUserId ? 'selected' : ''}>${escHtml(u.name)} — ${escHtml(u.role.toUpperCase())} [${escHtml(u.status)}]</option>`).join('');
  }
  const demoWrap = document.getElementById('authDemoBtns');
  if (demoWrap) {
    demoWrap.innerHTML = state.users.slice(0, 4).map(u => `
      <button type="button" class="btn sm" data-demo-uid="${escHtml(u.id)}" data-demo-pin="${escHtml(u.pin || '2027')}" ${u.status === 'PAUSED' ? 'disabled' : ''}>
        ${escHtml(u.role.toUpperCase())} (${escHtml(u.pin || '2027')})
      </button>
    `).join('');
    demoWrap.querySelectorAll('[data-demo-uid]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (sel) sel.value = btn.dataset.demoUid;
        const pinInp = document.getElementById('authPinInput');
        if (pinInp) { pinInp.value = btn.dataset.demoPin; pinInp.focus(); }
      });
    });
  }
  setTimeout(() => document.getElementById('authPinInput')?.focus(), 40);
}

// ==================== ISA-18.2 ALARM ACK / SHELVE MODAL ====================
let selectedShelveMin = 15;

function ensureAlarmModalErrorEl() {
  let errEl = document.getElementById('almCommentErr');
  if (!errEl) {
    const inp = document.getElementById('almCommentInput');
    if (inp && inp.parentElement) {
      errEl = document.createElement('div');
      errEl.id = 'almCommentErr';
      errEl.setAttribute('role', 'alert');
      errEl.style.cssText = 'color:var(--alarm-crit);font-size:11px;margin:-6px 0 8px;display:none;font-weight:600;';
      inp.insertAdjacentElement('afterend', errEl);
    }
  }
  return errEl;
}

function setAlarmModalError(msg = '') {
  const errEl = ensureAlarmModalErrorEl();
  if (!errEl) return;
  if (msg) {
    errEl.textContent = msg;
    errEl.style.display = 'block';
  } else {
    errEl.textContent = '';
    errEl.style.display = 'none';
  }
}

function openAlarmModal(alarmId, mode = 'ack') {
  const a = state.alarms.find(x => x.id === alarmId);
  if (!a) return;
  state.alarmModal = { alarmId, mode };
  selectedShelveMin = 15;
  const bn = state.lang === 'bn';

  const scrim = document.getElementById('alarmModalScrim');
  if (!scrim) return;
  const titleEl = document.getElementById('almModalTitle');
  if (titleEl) {
    titleEl.textContent = mode === 'shelve'
      ? `${tr(state.lang, 'almMod.shelveTitle')} · ${a.id}`
      : `${tr(state.lang, 'almMod.ackTitle')} · ${a.id}`;
  }
  const sumEl = document.getElementById('almModalSummary');
  if (sumEl) {
    sumEl.innerHTML = `
      <div class="kv-item"><span class="k">${bn ? 'অ্যাসেট ও নিয়ম' : 'Asset / Rule'}</span><span class="v"><strong>${escHtml(a.asset)}</strong> · ${escHtml(a.rule)}</span></div>
      <div class="kv-item"><span class="k">${bn ? 'লাইভ মান ও সময়' : 'Live Value / Time'}</span><span class="v num">${escHtml(a.val)} · ${escHtml(a.time)}</span></div>
    `;
  }
  const shelveRow = document.getElementById('almShelveRow');
  if (shelveRow) shelveRow.style.display = mode === 'shelve' ? 'block' : 'none';
  document.querySelectorAll('#almDurSeg .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.shelveMin === '15'));
  const inp = document.getElementById('almCommentInput');
  if (inp) inp.value = '';
  setAlarmModalError('');
  const confBtn = document.getElementById('almModalConfirm');
  if (confBtn) confBtn.textContent = tr(state.lang, mode === 'shelve' ? 'almMod.confirmShelve' : 'almMod.confirmAck');
  applyModalLocalization();
  scrim.classList.add('open');
  setTimeout(() => inp?.focus(), 40);
}

function closeAlarmModal() {
  state.alarmModal = null;
  setAlarmModalError('');
  document.getElementById('alarmModalScrim')?.classList.remove('open');
}

// ==================== SIDE-BY-SIDE REVISION DIFF MODAL (ctx.openRevDiff) ====================
function serializeRevisionDoc(revObj) {
  if (!revObj) return ['{}'];
  const doc = {
    rev_id: revObj.id || revObj.revId,
    status: revObj.status,
    site_id: revObj.siteId || state.activeSite,
    author: revObj.author,
    time: revObj.time,
    note: revObj.note,
    alg: revObj.alg || 'Ed25519',
    verified: revObj.verified !== false,
    sha256: revObj.sha256 || 'local-ed25519-verified',
    payload: revObj.payload || {
      $id: 'ngx.plant-ir.v1',
      read_only_mode: true,
      write_ops: 0,
      assets: Object.keys(state.assets),
    },
  };
  return JSON.stringify(doc, null, 2).split('\n');
}

function renderRevDiffContent() {
  const leftSel = document.getElementById('revDiffLeft');
  const rightSel = document.getElementById('revDiffRight');
  const bodyEl = document.getElementById('revDiffBody');
  const statsEl = document.getElementById('revDiffStats');
  const sigChip = document.getElementById('revDiffSigChip');
  if (!leftSel || !rightSel || !bodyEl) return;

  const revA = state.revisions.find(r => r.id === leftSel.value) || state.revisions[1] || state.revisions[0];
  const revB = state.revisions.find(r => r.id === rightSel.value) || state.revisions[0];
  const linesA = serializeRevisionDoc(revA);
  const linesB = serializeRevisionDoc(revB);
  const maxLen = Math.max(linesA.length, linesB.length);

  let changed = 0;
  let added = 0;
  let removed = 0;
  const rowsHtml = [];
  for (let i = 0; i < maxLen; i++) {
    const l = linesA[i] ?? '';
    const r = linesB[i] ?? '';
    let clsL = '';
    let clsR = '';
    if (l !== r) {
      changed += 1;
      if (!l && r) { clsR = 'add'; added += 1; }
      else if (l && !r) { clsL = 'del'; removed += 1; }
      else { clsL = 'del'; clsR = 'add'; added += 1; removed += 1; }
    }
    rowsHtml.push(`
      <div style="display:grid;grid-template-columns:1fr 1fr;border-bottom:1px solid var(--border-hairline);">
        <div class="m-line ${clsL}" style="overflow:hidden;text-overflow:ellipsis;"><span class="m-ln">${i < linesA.length ? i + 1 : ''}</span><span class="m-gt">${clsL === 'del' ? '-' : ' '}</span><span class="m-code">${escHtml(l)}</span></div>
        <div class="m-line ${clsR}" style="border-left:1px solid var(--border-subtle);overflow:hidden;text-overflow:ellipsis;"><span class="m-ln">${i < linesB.length ? i + 1 : ''}</span><span class="m-gt">${clsR === 'add' ? '+' : ' '}</span><span class="m-code">${escHtml(r)}</span></div>
      </div>
    `);
  }

  bodyEl.innerHTML = rowsHtml.join('');
  if (statsEl) statsEl.textContent = `${changed} diffs (+${added} / -${removed})`;
  if (sigChip) {
    const ok = revA?.verified !== false && revB?.verified !== false;
    sigChip.className = `chip ${ok ? 'ok' : 'crit'}`;
    sigChip.textContent = ok ? 'Ed25519 VERIFIED' : 'SIGNATURE CHECK FAILED';
  }

  let footer = document.getElementById('revDiffFooter');
  if (!footer) {
    footer = document.createElement('div');
    footer.id = 'revDiffFooter';
    footer.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:10px;flex-wrap:wrap;';
    bodyEl.parentElement?.appendChild(footer);
  }
  const targetId = (revA?.id && revA.id !== state.rev) ? revA.id : ((revB?.id && revB.id !== state.rev) ? revB.id : (revA?.id || ''));
  const canRollback = state.role === 'publisher' && targetId && targetId !== state.rev;
  const bn = state.lang === 'bn';
  footer.innerHTML = `
    <span style="font-size:10.5px;color:var(--text-muted);" class="num">
      Base: ${escHtml(revA?.id || '—')} (${escHtml(revA?.status || '')}) ↔ Target: ${escHtml(revB?.id || '—')} (${escHtml(revB?.status || '')})
    </span>
    <div style="display:flex;gap:6px;">
      <button type="button" class="btn" id="revDiffCancelBtn">${escHtml(tr(state.lang, 'almMod.cancel'))}</button>
      <button type="button" class="btn warn" id="revDiffRollbackBtn" ${canRollback ? '' : 'disabled'}>
        ↺ ${bn ? `রোলব্যাক নিশ্চিত করুন (${escHtml(targetId)})` : `Confirm Rollback to ${escHtml(targetId)}`}
      </button>
    </div>
  `;
  footer.querySelector('#revDiffCancelBtn')?.addEventListener('click', closeRevDiff);
  footer.querySelector('#revDiffRollbackBtn')?.addEventListener('click', () => {
    if (!canRollback) return;
    const res = rollbackToRevision(targetId);
    if (res) {
      showToast(tr(state.lang, 'toast.rolledBack') + ` (${targetId})`);
      closeRevDiff();
    }
  });
}

function openRevDiff(revA = null, revB = null) {
  const scrim = document.getElementById('revDiffScrim');
  const leftSel = document.getElementById('revDiffLeft');
  const rightSel = document.getElementById('revDiffRight');
  if (!scrim || !leftSel || !rightSel) return;

  const optsHtml = state.revisions.map(r => `<option value="${escHtml(r.id)}">${escHtml(r.id)} [${escHtml(r.status)}]</option>`).join('');
  leftSel.innerHTML = optsHtml;
  rightSel.innerHTML = optsHtml;

  const defaultA = revA && state.revisions.some(r => r.id === revA)
    ? revA : (state.revisions[1]?.id || state.revisions[0]?.id || '');
  const defaultB = revB && state.revisions.some(r => r.id === revB)
    ? revB : (state.revisions[0]?.id || '');
  leftSel.value = defaultA;
  rightSel.value = defaultB;

  renderRevDiffContent();
  scrim.classList.add('open');
}

function closeRevDiff() {
  document.getElementById('revDiffScrim')?.classList.remove('open');
}

// ==================== QR / NFC FIELD ASSET SCANNER MODAL ====================
function openQrScan(prefillCode = '') {
  const scrim = document.getElementById('qrScanScrim');
  const body = document.getElementById('qrScanBody');
  const inp = document.getElementById('qrScanInput');
  if (!scrim || !body || !inp) return;

  const cmmsList = state.cmms?.assets || [];
  const badges = [];
  const seen = new Set();
  cmmsList.forEach(a => {
    seen.add(a.assetId);
    badges.push({ code: a.qrCode, assetId: a.assetId, siteId: a.siteId });
  });
  Object.keys(state.assets).forEach(id => {
    if (!seen.has(id)) badges.push({ code: `NGX-QR-${id.replace(/[^A-Z0-9]/gi, '')}`, assetId: id, siteId: state.activeSite });
  });

  body.innerHTML = badges.map(b => `
    <button type="button" class="ghost-chip num" data-qr-pick="${escHtml(b.code)}">
      ▦ ${escHtml(b.code)} (${escHtml(b.assetId)})
    </button>
  `).join('');
  body.querySelectorAll('[data-qr-pick]').forEach(btn => {
    btn.addEventListener('click', () => {
      inp.value = btn.dataset.qrPick;
      inp.focus();
    });
  });

  inp.value = prefillCode || '';
  applyModalLocalization();
  scrim.classList.add('open');
  setTimeout(() => inp.focus(), 40);
}

function closeQrScan() {
  document.getElementById('qrScanScrim')?.classList.remove('open');
}

async function executeQrScanLookup() {
  const inp = document.getElementById('qrScanInput');
  const raw = (inp?.value || '').trim().toUpperCase();
  if (!raw) return showToast('Enter or pick a QR / NFC equipment code.');

  const cmmsList = state.cmms?.assets || [];
  let targetAssetId = null;
  let targetSiteId = state.activeSite;
  let expectedUid = null;

  const cmmsHit = cmmsList.find(a => String(a.qrCode || '').toUpperCase() === raw || String(a.assetId || '').toUpperCase() === raw);
  if (cmmsHit) {
    targetAssetId = cmmsHit.assetId;
    targetSiteId = cmmsHit.siteId || state.activeSite;
    expectedUid = cmmsHit.uid || null;
  } else {
    const stripped = raw.replace(/^NGX-QR-/i, '');
    const activeHit = Object.keys(state.assets || {}).find(k => k.toUpperCase() === raw || k.replace(/[^A-Z0-9]/gi, '').toUpperCase() === stripped);
    if (activeHit) {
      targetAssetId = activeHit;
      targetSiteId = state.activeSite;
    } else {
      for (const [sId, bp] of Object.entries(SITE_BLUEPRINTS)) {
        const hit = Object.keys(bp.assets || {}).find(k => k.toUpperCase() === raw || k.replace(/[^A-Z0-9]/gi, '').toUpperCase() === stripped);
        if (hit) { targetAssetId = hit; targetSiteId = sId; break; }
      }
    }
  }

  if (!targetAssetId) {
    return showToast(`QR / NFC plate "${raw}" not found in Plant Asset Registry.`);
  }
  if (targetSiteId !== state.activeSite) {
    const matchedProj = (state.builderProjects || []).find(p => p && p.siteId === targetSiteId);
    if (matchedProj) {
      const swRes = await selectClientProject(matchedProj.id, state.builderScreen || 'workspace');
      if (!swRes || swRes.ok === false) {
        return showToast(`Cannot switch to project site "${targetSiteId}" for "${raw}".`);
      }
    } else if (SITE_BLUEPRINTS[targetSiteId]) {
      switchSite(targetSiteId);
      syncSiteSelect();
    } else {
      return showToast(`QR / NFC target site "${targetSiteId}" for "${raw}" is unavailable.`);
    }
  }
  let resolvedId = state.assets[targetAssetId] ? targetAssetId : null;
  if (expectedUid) {
    const byUid = Object.keys(state.assets || {}).find(k => state.assets[k]?.uid === expectedUid);
    if (byUid) resolvedId = byUid;
    else if (resolvedId && state.assets[resolvedId]?.uid && state.assets[resolvedId].uid !== expectedUid) {
      return showToast(`QR / NFC UID mismatch for ${targetAssetId} in "${state.activeSite}" (expected ${expectedUid}, found ${state.assets[resolvedId].uid}).`);
    }
  }
  if (!resolvedId || !state.assets[resolvedId]) {
    return showToast(`Asset "${targetAssetId}" not found in site "${targetSiteId}".`);
  }
  logAudit('QR_NFC_SCAN', resolvedId, `Located field plate "${raw}" on ${state.activeSite} → Fly 3D Twin & Inspector`);
  closeQrScan();
  flyTo3DAsset(resolvedId);
  showToast(`QR / NFC Verified: Located ${resolvedId} (${raw} · ${state.activeSite}) → 3D Twin & Inspector!`);
}
// ==================== WIRE SHELL, DVR, FAT POPOVER, MODALS & MOBILE NAV ====================
function wireShellControls() {
  const shell = document.getElementById('appShell');

  document.querySelectorAll('[data-persona]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.persona = btn.dataset.persona;
      savePref('persona', state.persona);
      applyPersona();
      showToast(`Switched workspace persona → ${state.persona.toUpperCase()}.`);
    });
  });

  document.getElementById('siteSelect')?.addEventListener('change', async (e) => {
    const val = e.target.value;
    const matchedProj = (state.builderProjects || []).find(p => p.siteId === val);
    if (matchedProj) {
      await selectClientProject(matchedProj.id, state.activeView === 'builder' ? 'workspace' : state.builderScreen);
      return;
    }
    const opt = e.target.options[e.target.selectedIndex];
    const bpId = opt?.dataset?.blueprint || (SITE_BLUEPRINTS[val] ? val : 'gazipur-01');
    switchSite(bpId);
    state.selectedGisSiteId = val;
    broadcastSync('SITE_SWITCH', { siteId: bpId, selectedGisSiteId: val });
    showToast(`Switched factory topology → ${opt ? opt.text : val}`);
  });

  document.getElementById('roleSelect')?.addEventListener('change', async (e) => {
    const nextRole = e.target.value;
    const res = await switchRoleWithBackend(nextRole);
    if (!res || !res.ok) {
      e.target.value = state.role;
      showToast(res?.error || `Failed to switch server session to ${nextRole}.`);
      return;
    }
    showToast(`RBAC role → ${state.role.toUpperCase()} (Server HttpOnly session & Device ACL enforced across 2D, 3D, Table, Inspector, Alarms & ScadaTools).`);
    if (state.activeView === 'p4-live-host') {
      renderP4LiveHost(document.getElementById('view-p4-live-host'), true);
    }
  });

  document.getElementById('toggleThemeBtn')?.addEventListener('click', () => {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    defaultThemePolarity = state.theme;
    savePref('theme', state.theme);
    const activeSkin = document.documentElement.getAttribute('data-ui-skin');
    if (activeSkin && activeSkin !== 'default') {
      suppressNextUiThemeToast = true;
      window.dispatchEvent(new CustomEvent('merge:ui-theme-request', { detail: { themeId: 'default' } }));
      suppressNextUiThemeToast = false;
    }
    applyTheme();
    broadcastSync('THEME', { theme: state.theme });
    showToast(`Theme switched → ${state.theme === 'dark' ? 'Control Room Dark Graphite' : 'Factory Floor Daylight Slate'}.`);
  });

  document.getElementById('toggleLangBtn')?.addEventListener('click', () => {
    state.lang = state.lang === 'en' ? 'bn' : 'en';
    savePref('lang', state.lang);
    applyLang();
    broadcastSync('LANG', { lang: state.lang });
    showToast(state.lang === 'bn' ? 'ভাষা বাংলায় পরিবর্তন করা হয়েছে।' : 'Language switched to English.');
  });

  document.getElementById('toggleAudioBtn')?.addEventListener('click', () => {
    state.audioMuted = !state.audioMuted;
    applyAudioButton();
    if (!state.audioMuted) {
      playAlarmChime();
      showToast('Web Audio Critical Alarm Annunciator ARMED.');
    } else {
      showToast('Alarm Audio Muted.');
    }
  });

  document.getElementById('toggleWatchlistBtn')?.addEventListener('click', () => {
    state.watchlistOpen = !state.watchlistOpen;
    savePref('watchlistOpen', state.watchlistOpen);
    renderWatchlistStrip();
    setTimeout(() => twin3D.resize(), 40);
  });

  document.getElementById('lockScreenBtn')?.addEventListener('click', () => {
    openLockScreen('Workstation locked by operator (Topbar Lock / Ctrl+L)');
  });

  const setKiosk = (on) => {
    state.kioskMode = !!on;
    document.body.classList.toggle('kiosk-mode', state.kioskMode);
    document.getElementById('toggleKioskBtn')?.classList.toggle('active', state.kioskMode);
    setTimeout(() => twin3D.resize(), 60);
    if (state.kioskMode) showToast('Control-Room Wall Kiosk Mode ON — press Esc to exit.');
  };
  document.getElementById('toggleKioskBtn')?.addEventListener('click', () => setKiosk(!state.kioskMode));
  document.getElementById('exitKioskBtn')?.addEventListener('click', () => setKiosk(false));

  document.getElementById('toggleSidebarBtn')?.addEventListener('click', function () {
    const closed = shell.classList.toggle('sidebar-closed');
    this.classList.toggle('active', !closed);
    setTimeout(() => twin3D.resize(), 50);
  });

  document.getElementById('toggleInspectorBtn')?.addEventListener('click', function () {
    const closed = shell.classList.toggle('inspector-closed');
    this.classList.toggle('active', !closed);
    setTimeout(() => twin3D.resize(), 50);
  });

  document.getElementById('closeInspectorBtn')?.addEventListener('click', () => {
    shell.classList.add('inspector-closed');
    document.getElementById('toggleInspectorBtn')?.classList.remove('active');
    setTimeout(() => twin3D.resize(), 50);
  });

  document.getElementById('toggleCopilotBtn')?.addEventListener('click', () => {
    if (state.activeDock === 'copilot' && !shell.classList.contains('inspector-closed')) {
      setDock('inspector');
    } else {
      openCopilot();
    }
  });

  document.querySelectorAll('[data-dock]').forEach(btn => {
    btn.addEventListener('click', () => setDock(btn.dataset.dock));
  });

  document.getElementById('tbAlarmChip')?.addEventListener('click', () => setView('alarms'));

  // Mobile Bottom Nav (<980px) wired cleanly ONCE here (never inside buildNav!)
  document.querySelectorAll('#mobileBottomNav [data-mob-nav]').forEach(btn => {
    btn.addEventListener('click', () => setView(btn.dataset.mobNav));
  });
  document.getElementById('mobAiBtn')?.addEventListener('click', () => {
    if (state.activeDock === 'copilot' && !shell.classList.contains('inspector-closed')) {
      shell.classList.add('inspector-closed');
      document.getElementById('toggleInspectorBtn')?.classList.remove('active');
    } else {
      openCopilot();
    }
  });

  // Real Server Auth Form (POST /api/v1/auth/login with clean offline fallback)
  document.getElementById('authUnlockForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const uid = document.getElementById('authUserSelect').value;
    const pin = document.getElementById('authPinInput').value;
    const errEl = document.getElementById('authErrMsg');
    const submitBtn = document.getElementById('authUnlockBtn');
    if (errEl) { errEl.style.display = 'none'; errEl.textContent = ''; }
    if (submitBtn) submitBtn.disabled = true;

    try {
      const srv = await loginToBackend(uid, pin);
      if (srv && srv.ok && srv.user) {
        state.activeUserId = srv.user.id;
        state.role = srv.user.role;
        state.activeSessionGen = srv.user.gen || 1;
        state.sessionLocked = false;
        state.lockReason = '';
        const idx = state.users.findIndex(u => u.id === srv.user.id);
        if (idx >= 0) state.users[idx] = { ...state.users[idx], ...srv.user };
        const roleSel = document.getElementById('roleSelect');
        if (roleSel) roleSel.value = state.role;
        document.getElementById('authPinInput').value = '';
        notify('auth');
        notify('all');
        showToast(`${tr(state.lang, 'toast.unlocked')} (${srv.user.name} · ${srv.user.role.toUpperCase()})`);
        hydrateFromBackend();
        return;
      }
      if (srv && !srv.offline) {
        if (errEl) {
          errEl.textContent = srv.error || 'Authentication rejected by server.';
          errEl.style.display = 'block';
        }
        hydrateFromBackend();
        return;
      }

      const localRes = unlockSession(uid, pin);
      if (!localRes.ok) {
        if (errEl) {
          errEl.textContent = localRes.error;
          errEl.style.display = 'block';
        }
        return;
      }
      const roleSel = document.getElementById('roleSelect');
      if (roleSel) roleSel.value = state.role;
      document.getElementById('authPinInput').value = '';
      showToast(`${tr(state.lang, 'toast.unlocked')} (${localRes.user.name} · offline)`);
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  // Alarm Ack/Shelve Modal handlers
  document.getElementById('almModalClose')?.addEventListener('click', closeAlarmModal);
  document.getElementById('almModalCancel')?.addEventListener('click', closeAlarmModal);
  document.getElementById('alarmModalScrim')?.addEventListener('click', (e) => {
    if (e.target.id === 'alarmModalScrim') closeAlarmModal();
  });
  document.querySelectorAll('#almDurSeg .seg-btn').forEach(b => {
    b.addEventListener('click', () => {
      selectedShelveMin = Number(b.dataset.shelveMin || 15);
      document.querySelectorAll('#almDurSeg .seg-btn').forEach(x => x.classList.toggle('active', x === b));
    });
  });
  document.querySelectorAll('#almCauseChips [data-cause]').forEach(b => {
    b.addEventListener('click', () => {
      const inp = document.getElementById('almCommentInput');
      if (inp) { inp.value = b.dataset.cause; inp.focus(); }
      setAlarmModalError('');
    });
  });
  document.getElementById('almCommentInput')?.addEventListener('input', () => {
    setAlarmModalError('');
  });
  document.getElementById('almModalConfirm')?.addEventListener('click', () => {
    if (!state.alarmModal) return;
    const { alarmId, mode } = state.alarmModal;
    const inp = document.getElementById('almCommentInput');
    const comment = (inp?.value || '').trim();
    if (!comment) {
      setAlarmModalError(state.lang === 'bn'
        ? 'ISA-18.2 অডিট মন্তব্য বাধ্যতামূলক — নিশ্চিত করার আগে কারণ লিখুন।'
        : 'Mandatory ISA-18.2 audit comment is required before confirming.');
      inp?.focus();
      return;
    }
    const res = mode === 'shelve'
      ? shelveAlarm(alarmId, selectedShelveMin, comment)
      : ackAlarm(alarmId, comment);
    if (!res || res.ok === false) {
      const errMsg = res?.error || 'Action denied.';
      setAlarmModalError(errMsg);
      showToast(errMsg);
      return;
    }
    showToast(mode === 'shelve'
      ? `Shelved ${alarmId} for ${selectedShelveMin}m (audit logged).`
      : `Acknowledged ${alarmId} (audit logged).`);
    broadcastSync('ALARMS_SYNC', { alarms: state.alarms });
    closeAlarmModal();
  });

  // Revision Diff Modal handlers
  document.getElementById('revDiffClose')?.addEventListener('click', closeRevDiff);
  document.getElementById('revDiffScrim')?.addEventListener('click', (e) => {
    if (e.target.id === 'revDiffScrim') closeRevDiff();
  });
  document.getElementById('revDiffLeft')?.addEventListener('change', renderRevDiffContent);
  document.getElementById('revDiffRight')?.addEventListener('change', renderRevDiffContent);

  // QR / NFC Field Asset Scanner Modal handlers
  document.getElementById('qrScanClose')?.addEventListener('click', closeQrScan);
  document.getElementById('qrScanCancel')?.addEventListener('click', closeQrScan);
  document.getElementById('qrScanScrim')?.addEventListener('click', (e) => {
    if (e.target.id === 'qrScanScrim') closeQrScan();
  });
  document.getElementById('qrScanConfirm')?.addEventListener('click', executeQrScanLookup);
  document.getElementById('qrScanInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); executeQrScanLookup(); }
  });

  // Time-Machine DVR Controls
  document.getElementById('dvrSlider')?.addEventListener('input', (e) => {
    const buf = state.dvrScenarioBuffer || state.dvrBuffer;
    if (!buf.length) return;
    state.dvrMode = 'replay';
    state.dvrPlaying = false;
    state.dvrCursor = Number(e.target.value);
    broadcastSync('DVR_SYNC', { dvrMode: state.dvrMode, dvrCursor: state.dvrCursor, dvrPlaying: state.dvrPlaying });
    notify('all');
  });
  document.getElementById('dvrPlayBtn')?.addEventListener('click', () => {
    const buf = state.dvrScenarioBuffer || state.dvrBuffer;
    if (!buf.length) return;
    if (state.dvrMode === 'live') {
      state.dvrMode = 'replay';
      state.dvrCursor = Math.max(0, buf.length - 15);
      state.dvrPlaying = true;
    } else {
      state.dvrPlaying = !state.dvrPlaying;
    }
    broadcastSync('DVR_SYNC', { dvrMode: state.dvrMode, dvrCursor: state.dvrCursor, dvrPlaying: state.dvrPlaying });
    notify('all');
  });
  document.getElementById('dvrLiveBtn')?.addEventListener('click', () => {
    state.dvrMode = 'live';
    state.dvrPlaying = false;
    state.dvrScenarioBuffer = null;
    broadcastSync('DVR_SYNC', { dvrMode: 'live', dvrCursor: 0, dvrPlaying: false });
    notify('all');
    showToast('Returned to Live Conflated SSE Stream.');
  });
  document.getElementById('dvrCascadeBtn')?.addEventListener('click', () => triggerCascadeReplay());

  // Collapsible FAT Chaos Lab Popover
  const fatPop = document.getElementById('fatPopover');
  document.getElementById('toggleFatBtn')?.addEventListener('click', () => fatPop?.classList.toggle('open'));
  document.getElementById('closeFatBtn')?.addEventListener('click', () => fatPop?.classList.remove('open'));

  const pushFatSync = () => {
    syncFatFlagsToBackend();
    broadcastSync('FAT_SYNC', {
      alarms: state.alarms,
      flags: {
        pgOffline: state.pgOffline,
        rs485Fault: state.rs485Fault,
        chillerOvertemp: state.chillerOvertemp,
        connectionDegraded: state.connectionDegraded,
        collectorBrownout: state.collectorBrownout,
      },
    });
  };

  document.getElementById('fatPgOutage')?.addEventListener('click', () => {
    state.pgOffline = !state.pgOffline;
    logAudit('FAT_PG_OUTAGE', 'PG 18', state.pgOffline ? 'PG Offline -> WAL spooling' : 'PG Restored -> asyncpg flush');
    showToast(state.pgOffline ? 'PG Historian OFFLINE: spool.py buffering WAL; Auth/Alarms stay 100% online!' : 'PG Restored: asyncpg flushing WAL with 0 duplicates.');
    pushFatSync();
    notify('all');
  });

  document.getElementById('fatRs485')?.addEventListener('click', () => {
    state.rs485Fault = !state.rs485Fault;
    const defaultPump = state.activeSite === 'ctg-02' ? 'WFI-01' : 'MTR-04';
    const pumpId = state.assets[defaultPump]
      ? defaultPump
      : (Object.keys(state.assets).find(k => state.assets[k]?.kind === 'pump') || Object.keys(state.assets)[0]);
    if (state.rs485Fault) {
      if (pumpId && state.assets[pumpId]) state.assets[pumpId].quality = 'STALE';
      raiseAlarm({
        id: 'ALM-' + Math.floor(100 + Math.random() * 899),
        asset: pumpId || 'COMM-BUS', rule: 'Comm Quality != GOOD (RS-485 Slave #4)',
        val: 'STALE', quality: 'STALE', rev: state.rev, tagSeq: state.assets[pumpId]?.tagSeq || 0,
        status: 'ACTIVE', time: new Date().toTimeString().slice(0, 8),
      });
      showToast(`RS-485 Slaves #4 & #9 offline: ${pumpId || 'COMM-BUS'} marked STALE identically across 2D + 3D + Table + Alarms!`);
    } else {
      if (pumpId && state.assets[pumpId]) state.assets[pumpId].quality = 'GOOD';
      state.alarms.forEach(a => { if (a.asset === (pumpId || 'COMM-BUS') && (a.status === 'ACTIVE' || a.status === 'ACK')) a.status = 'RETIRED'; });
      if (getActiveClientProject() && state.role !== 'viewer') {
        updateActiveProjectWorkspaceState({ alarms: structuredClone(state.alarms) });
      }
      showToast('All 9 RS-485 slaves back online cleanly.');
    }
    pushFatSync();
    notify('all');
  });

  document.getElementById('fatChiller')?.addEventListener('click', () => {
    state.chillerOvertemp = !state.chillerOvertemp;
    const defaultChl = state.activeSite === 'ctg-02' ? 'CHL-P1' : 'CHL-01';
    const chlId = state.assets[defaultChl]
      ? defaultChl
      : (Object.keys(state.assets).find(k => state.assets[k]?.kind === 'chiller' || state.assets[k]?.temp !== undefined) || Object.keys(state.assets)[0]);
    if (state.chillerOvertemp) {
      if (chlId && state.assets[chlId]) {
        state.assets[chlId].temp = 14.7;
        state.assets[chlId].kw = state.activeSite === 'ctg-02' ? 226.4 : 158.2;
      }
      raiseAlarm({
        id: 'ALM-' + Math.floor(100 + Math.random() * 899),
        asset: chlId || 'CHL-01', rule: 'Supply Temp Hi-Hi > 12.0 °C',
        val: '14.7 °C', quality: 'GOOD', rev: state.rev, tagSeq: state.assets[chlId]?.tagSeq || 0,
        status: 'ACTIVE', time: new Date().toTimeString().slice(0, 8),
      });
      showToast(`CRITICAL ISA-18.2 ALARM: ${chlId || 'CHL-01'} Overtemp (14.7 °C) — check 2D/3D Twin & Causal RCA!`);
    } else {
      if (chlId && state.assets[chlId]) state.assets[chlId].temp = state.activeSite === 'ctg-02' ? 5.2 : 7.4;
      state.alarms.forEach(a => { if (a.asset === (chlId || 'CHL-01') && (a.status === 'ACTIVE' || a.status === 'ACK')) a.status = 'RETIRED'; });
      if (getActiveClientProject() && state.role !== 'viewer') {
        updateActiveProjectWorkspaceState({ alarms: structuredClone(state.alarms) });
      }
      showToast(`${chlId || 'CHL-01'} supply temperature normalized.`);
    }
    pushFatSync();
    notify('all');
  });

  document.getElementById('fatNetDrop')?.addEventListener('click', () => {
    state.connectionDegraded = !state.connectionDegraded;
    showToast(state.connectionDegraded
      ? '3m Network Degraded ON: STALE propagated identically to 2D SVG, 3D Twin, Table, Inspector & Alarms!'
      : 'Network recovered cleanly: all quality badges restored to GOOD.');
    pushFatSync();
    notify('all');
  });

  document.getElementById('fatBrownout')?.addEventListener('click', () => {
    if (state.collectorBrownout) return;
    state.collectorBrownout = true;
    showToast('Collector Brownout simulated (3.5s) — WAL buffering, 0 reconnect duplicates!');
    pushFatSync();
    notify('all');
    setTimeout(() => {
      state.collectorBrownout = false;
      logAudit('FAT_BROWNOUT_RECOVERY', 'ngx-collector', 'Collector restarted cleanly; 0 duplicates');
      showToast('ngx-collector recovered from brownout — 0 lost samples!');
      pushFatSync();
      notify('all');
    }, 3500);
  });

  document.getElementById('fatBrowserOff')?.addEventListener('click', () => {
    state.browserClosedSim = !state.browserClosedSim;
    showToast(state.browserClosedSim
      ? 'Browser Closed Simulation ON: Python ngx-collector + asyncpg recording server-side!'
      : `Browser re-opened — server recorded +${state.browserClosedSamples} continuous rows while closed!`);
    pushFatSync();
    notify('all');
  });

  document.getElementById('fatTagGap')?.addEventListener('click', () => {
    state.tagSeqGapActive = !state.tagSeqGapActive;
    showToast(state.tagSeqGapActive ? 'Injected per-tag tag_seq gap (+4) → dwell timer reset & UNCERTAIN!' : 'Per-tag tag_seq continuity restored.');
    pushFatSync();
    notify('all');
  });

  document.getElementById('fatRollover')?.addEventListener('click', () => {
    const incId = state.activeSite === 'ctg-02' ? 'MTR-P1' : 'MTR-01';
    state.rolloverEvents.unshift({
      time: new Date().toTimeString().slice(0, 8), asset: incId,
      type: '32-bit kWh Wrap (2^32)', delta: '+9.41 kWh', quality: 'GOOD', action: 'Exact wrapped delta computed cleanly',
    });
    showToast('32-bit kWh rollover handled cleanly (exact wrapped delta computed).');
    notify('all');
  });
}
// ==================== CTRL+K COMMAND PALETTE & KEYBOARD SHORTCUTS ====================
let palScope = 'ALL';
let palIndex = 0;
let pendingG = false;
let pendingGTimer = null;

function getPaletteItems() {
  const palInp = document.getElementById('palInput');
  const q = (palInp?.value || '').trim().toLowerCase();
  const bn = state.lang === 'bn';
  const items = [];
  if (palScope === 'ALL' || palScope === 'VIEWS') {
    MODULES.forEach(m => items.push({ group: tr(state.lang, 'pal.grpViews'), label: tr(state.lang, `mod.${m.id}`), meta: m.key, run: () => setView(m.id) }));
  }
  if (palScope === 'ALL' || palScope === 'ASSETS') {
    Object.entries(state.assets).forEach(([id, a]) => items.push({
      group: tr(state.lang, 'pal.grpAssets'), label: `${id} — ${isAssetAllowed(id) ? a.name : 'ACL MASKED'}`, meta: isAssetAllowed(id) ? a.uid.slice(0, 12) + '…' : 'MASKED',
      run: () => flyTo3DAsset(id),
    }));
  }
  if (palScope === 'ALL' || palScope === 'AI') {
    items.push({ group: tr(state.lang, 'pal.grpAi'), label: bn ? '৫-এজেন্ট AI সোয়ার্ম খুলুন' : 'Open 5-Agent Swarm Copilot', meta: 'Ctrl+J', run: () => openCopilot() });
    items.push({ group: tr(state.lang, 'pal.grpAi'), label: bn ? 'QR / NFC ফিল্ড অ্যাসেট স্ক্যানার খুলুন' : 'Open QR / NFC Field Asset Scanner', meta: 'QR/NFC', run: () => openQrScan('') });
    items.push({ group: tr(state.lang, 'pal.grpAi'), label: bn ? 'স্বাক্ষরিত বান্ডল রিভিশন তুলনা (Diff)' : 'Compare Signed Bundle Revisions (Diff)', meta: 'Ed25519', run: () => openRevDiff() });
    items.push({ group: tr(state.lang, 'pal.grpAi'), label: bn ? 'পপআউট উইন্ডো: 3D ডিজিটাল টুইন' : 'Multi-Monitor Popout: 3D Digital Twin', meta: 'POPOUT', run: () => openPopout('3d') });
    items.push({ group: tr(state.lang, 'pal.grpAi'), label: bn ? 'পপআউট উইন্ডো: অ্যালার্ম কনসোল' : 'Multi-Monitor Popout: ISA-18.2 Alarms', meta: 'POPOUT', run: () => openPopout('alarms') });
    items.push({ group: tr(state.lang, 'pal.grpAi'), label: bn ? 'পপআউট উইন্ডো: হিস্টোরিয়ান ট্রেন্ড' : 'Multi-Monitor Popout: Historian Trends', meta: 'POPOUT', run: () => openPopout('trends') });
    items.push({ group: tr(state.lang, 'pal.grpAi'), label: bn ? '৬০-ফ্রেম চিলার ট্রিপ রিপ্লে চালান' : 'Replay 60-Frame Chiller Trip Cascade (DVR)', meta: 'DVR', run: () => triggerCascadeReplay() });
    items.push({ group: tr(state.lang, 'pal.grpAi'), label: bn ? 'RCA এজেন্ট: চিলার কেন গরম?' : 'Ask RCA Agent: Chiller Overtemp Analysis', meta: 'AI', run: () => askCopilot('chiller keno gorom?') });
    items.push({ group: tr(state.lang, 'pal.grpAi'), label: bn ? 'ওয়ার্কস্টেশন লক / সেশন পরিবর্তন' : 'Lock Workstation / Switch Role', meta: 'Ctrl+L', run: () => openLockScreen('Locked via Command Palette') });
    items.push({ group: tr(state.lang, 'pal.grpAi'), label: bn ? 'ওয়াল কিয়স্ক মোড টগল করুন' : 'Toggle Wall Kiosk Mode', meta: 'KIOSK', run: () => document.getElementById('toggleKioskBtn')?.click() });
  }
  return items.filter(it => !q || it.label.toLowerCase().includes(q) || it.meta.toLowerCase().includes(q));
}

function renderPalette() {
  const list = document.getElementById('palList');
  if (!list) return;
  const items = getPaletteItems();
  palIndex = Math.min(palIndex, Math.max(0, items.length - 1));
  let lastGroup = '';
  list.innerHTML = items.map((it, idx) => {
    const grp = it.group !== lastGroup ? `<div class="pal-group">${escHtml(it.group)}</div>` : '';
    lastGroup = it.group;
    return `${grp}<div class="pal-item ${idx === palIndex ? 'selected' : ''}" data-pidx="${idx}"><span>${escHtml(it.label)}</span><span class="num" style="font-size:10px;opacity:0.75;">${escHtml(it.meta)}</span></div>`;
  }).join('') || `<div style="padding:14px;text-align:center;color:var(--text-muted);">${escHtml(tr(state.lang, 'pal.noMatch'))}</div>`;

  list.querySelectorAll('.pal-item').forEach(el => {
    el.addEventListener('click', () => {
      const it = items[Number(el.dataset.pidx)];
      closePalette();
      it?.run();
    });
  });
}

function openPalette() {
  const scrim = document.getElementById('paletteScrim');
  const inp = document.getElementById('palInput');
  if (!scrim || !inp) return;
  scrim.classList.add('open');
  inp.value = '';
  palIndex = 0;
  renderPalette();
  inp.focus();
}
function closePalette() { document.getElementById('paletteScrim')?.classList.remove('open'); }

function wirePaletteAndKeys() {
  document.getElementById('openPaletteBtn')?.addEventListener('click', openPalette);
  document.getElementById('paletteScrim')?.addEventListener('click', (e) => { if (e.target.id === 'paletteScrim') closePalette(); });
  document.getElementById('palInput')?.addEventListener('input', () => { palIndex = 0; renderPalette(); });
  document.querySelectorAll('#palScopes .seg-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      palScope = btn.dataset.scope;
      document.querySelectorAll('#palScopes .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.scope === palScope));
      palIndex = 0;
      renderPalette();
    });
  });

  window.addEventListener('keydown', (e) => {
    const inField = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') {
      if (document.getElementById('authLockScrim')) {
        e.preventDefault();
        openLockScreen('Workstation locked via Ctrl+L shortcut');
      }
      return;
    }
    if (state.sessionLocked) return;

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      const palScrim = document.getElementById('paletteScrim');
      if (palScrim) {
        e.preventDefault();
        palScrim.classList.contains('open') ? closePalette() : openPalette();
      } else {
        const projSearch = document.getElementById('tiaProjectSearch');
        if (projSearch) {
          e.preventDefault();
          projSearch.focus();
          projSearch.select();
        }
      }
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'j') {
      if (document.getElementById('dockCopilot')) {
        e.preventDefault();
        openCopilot();
      }
      return;
    }
    if (e.key === 'Escape') {
      closePalette();
      closeAlarmModal();
      closeRevDiff();
      closeQrScan();
      document.getElementById('fatPopover')?.classList.remove('open');
      if (window.innerWidth <= 1240) {
        document.getElementById('appShell')?.classList.add('inspector-closed');
        document.getElementById('toggleInspectorBtn')?.classList.remove('active');
      }
      if (state.kioskMode) {
        state.kioskMode = false;
        document.body.classList.remove('kiosk-mode');
        document.getElementById('toggleKioskBtn')?.classList.remove('active');
        setTimeout(() => twin3D.resize(), 60);
      }
      return;
    }

    if (document.getElementById('paletteScrim')?.classList.contains('open')) {
      const items = getPaletteItems();
      if (e.key === 'Tab') {
        e.preventDefault();
        const scopes = ['ALL', 'VIEWS', 'ASSETS', 'AI'];
        palScope = scopes[(scopes.indexOf(palScope) + 1) % scopes.length];
        document.querySelectorAll('#palScopes .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.scope === palScope));
        palIndex = 0;
        renderPalette();
      }
      else if (e.key === 'ArrowDown') { e.preventDefault(); palIndex = (palIndex + 1) % Math.max(1, items.length); renderPalette(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); palIndex = (palIndex - 1 + items.length) % Math.max(1, items.length); renderPalette(); }
      else if (e.key === 'Enter' && items[palIndex]) { e.preventDefault(); closePalette(); items[palIndex].run(); }
      return;
    }

    if (inField || POPOUT_KIND) return;
    if (e.key.toLowerCase() === 'g' && !pendingG) {
      pendingG = true;
      clearTimeout(pendingGTimer);
      pendingGTimer = setTimeout(() => { pendingG = false; }, 900);
      return;
    }
    if (pendingG) {
      pendingG = false;
      const map = {
        n: 'builder', o: 'overview', c: 'console', l: 'alarms', h: 'historian', r: 'reports',
        e: 'enterprise-ops', a: 'studio', d: 'designer', k: 'catalog', p: 'comm-protocol',
        m: 'fleet-gis', b: 'collectors', x: 'device-config', v: 'cyber-vision', s: 'admin',
        f: 'deploy-fleet',
      };
      if (map[e.key.toLowerCase()]) setView(map[e.key.toLowerCase()]);
    }
  });
}

// ==================== BROADCASTCHANNEL LISTENER (MAIN ↔ POPOUT SYNC) ====================
if (bcChannel) {
  bcChannel.onmessage = (ev) => {
    const msg = ev.data;
    if (!msg || msg.sender === bcSenderId) return;
    receivingBc = true;
    try {
      if (msg.type === 'REQUEST_SYNC' && !POPOUT_KIND) {
        receivingBc = false;
        broadcastSync('FULL_SYNC', buildFullSyncPayload());
        return;
      }
      if (msg.type === 'FULL_SYNC') {
        if (msg.theme && msg.theme !== state.theme) { state.theme = msg.theme; applyTheme(); }
        if (msg.lang && msg.lang !== state.lang) { state.lang = msg.lang; applyLang(); }
        if (msg.siteId && msg.siteId !== state.activeSite && SITE_BLUEPRINTS[msg.siteId]) {
          switchSite(msg.siteId);
          syncSiteSelect();
        }
        if (msg.selectedAsset && state.assets[msg.selectedAsset]) state.selectedAsset = msg.selectedAsset;
        if (Array.isArray(msg.alarms)) state.alarms = msg.alarms;
        if (msg.flags) Object.assign(state, msg.flags);
        if (msg.dvrMode) { state.dvrMode = msg.dvrMode; state.dvrCursor = msg.dvrCursor || 0; state.dvrPlaying = !!msg.dvrPlaying; }
        notify('all');
        if (POPOUT_KIND === '3d' && state.selectedAsset) twin3D.flyToAsset(state.selectedAsset);
      } else if (msg.type === 'SELECT_ASSET' && msg.assetId && state.assets[msg.assetId]) {
        state.selectedAsset = msg.assetId;
        if (POPOUT_KIND === '3d' || state.activeView === 'console') {
          twin3D.flyToAsset(msg.assetId);
          twin3D.update(getEffectiveSnapshot());
        }
        if (!POPOUT_KIND) renderInspector(true);
      } else if (msg.type === 'SITE_SWITCH' && msg.siteId && SITE_BLUEPRINTS[msg.siteId]) {
        if (msg.siteId !== state.activeSite) switchSite(msg.siteId);
        if (msg.selectedGisSiteId) state.selectedGisSiteId = msg.selectedGisSiteId;
        syncSiteSelect();
        const popSite = document.getElementById('popoutSiteBadge');
        if (popSite) popSite.textContent = state.activeSite.toUpperCase();
      } else if (msg.type === 'FAT_SYNC' || msg.type === 'ALARMS_SYNC') {
        if (Array.isArray(msg.alarms)) state.alarms = msg.alarms;
        if (msg.flags) Object.assign(state, msg.flags);
        notify('all');
      } else if (msg.type === 'DVR_SYNC') {
        state.dvrMode = msg.dvrMode || 'live';
        state.dvrCursor = Number(msg.dvrCursor || 0);
        state.dvrPlaying = !!msg.dvrPlaying;
        if (state.dvrMode === 'live') state.dvrScenarioBuffer = null;
        notify('all');
      } else if (msg.type === 'DVR_CASCADE') {
        loadChillerCascadeReplay();
        syncDvrBar();
      } else if (msg.type === 'THEME' && msg.theme) {
        state.theme = msg.theme;
        applyTheme();
      } else if (msg.type === 'LANG' && msg.lang) {
        state.lang = msg.lang;
        applyLang();
      }
    } finally {
      receivingBc = false;
    }
  };
}

// ==================== ZERO-JANK REACTIVE SUBSCRIPTION ====================
subscribe((topic) => {
  syncChrome();
  if (topic === 'auth') {
    syncAuthModal();
    return;
  }
  if (topic === 'watchlist') {
    if (!POPOUT_KIND) renderWatchlistStrip();
    return;
  }
  if (topic === 'site') {
    populateSiteSelect();
    const siteSel = document.getElementById('siteSelect');
    if (siteSel && Array.from(siteSel.options).some(o => o.value === state.activeSite)) {
      siteSel.value = state.activeSite;
    }
    try { twin3D.rebuildSite(); } catch { /* headless/unmounted 3D canvas safe */ }
    if (!POPOUT_KIND) {
      renderActiveProjectBar();
      renderWatchlistStrip();
    }
    renderActiveView();
    if (!POPOUT_KIND) {
      renderInspector(true);
      if (state.activeDock === 'copilot') renderCopilotDock();
    }
    return;
  }
  if (topic === 'copilot') {
    if (!POPOUT_KIND) renderCopilotDock();
    return;
  }

  const isTick = topic === 'tick';
  if (isTick) {
    if (!POPOUT_KIND) patchWatchlistStrip();
    if (state.activeView === 'overview') patchOverview(document.getElementById('view-overview'));
    else if (state.activeView === 'console') patchConsole(document.getElementById('view-console'), ctx);
    else if (state.activeView === 'alarms') patchAlarmsTick(document.getElementById('view-alarms'), ctx);
    else if (state.activeView === 'historian') patchHistorianTick(document.getElementById('view-historian'));
    else if (state.activeView === 'catalog') patchCatalogDynamic(document.getElementById('view-catalog'), true);
    else if (state.activeView === 'collectors') patchCollectorsTick(document.getElementById('view-collectors'), ctx);
    else if (state.activeView === 'designer') patchDesignerTick(document.getElementById('view-designer'));
    else if (state.activeView === 'fleet-gis' || state.activeView === 'enterprise-ops' || state.activeView === 'cyber-vision') {
      patchEnterpriseTick(state.activeView, document.getElementById(`view-${state.activeView}`));
    }

    if (!POPOUT_KIND && state.activeDock === 'inspector') patchInspectorTick();
    return;
  }

  // Non-tick state mutation (preserves focused inputs inside active view!)
  if (!POPOUT_KIND) {
    renderActiveProjectBar();
    renderWatchlistStrip();
  }
  if (state.activeView === 'console') patchConsole(document.getElementById('view-console'), ctx);
  else if (state.activeView === 'catalog') patchCatalogDynamic(document.getElementById('view-catalog'), false);
  else if (state.activeView === 'p4-live-host') renderP4LiveHost(document.getElementById('view-p4-live-host'));
  else renderActiveView();

  if (!POPOUT_KIND) {
    if (state.activeDock === 'inspector') renderInspector(true);
    else if (state.activeDock === 'copilot') renderCopilotDock();
  }
});

// ==================== BOOTSTRAP (CHROME-FREE POPOUT OR FULL WORKSTATION) ====================
function bootstrapPopoutMode(kind) {
  document.body.classList.add('kiosk-mode');
  const shell = document.getElementById('appShell');
  const topbar = shell?.querySelector('.topbar');
  const titleMap = {
    '3d':     'NGX SCADA · POPOUT 3D DIGITAL TWIN',
    alarms:   'NGX SCADA · POPOUT ISA-18.2 ALARMS',
    trends:   'NGX SCADA · POPOUT HISTORIAN TRENDS',
  };
  if (topbar) {
    topbar.innerHTML = `
      <div class="tb-left">
        <div class="brand-sig">
          <span class="brand-bar"></span>
          <span class="brand-name">${escHtml(titleMap[kind] || 'NGX SCADA POPOUT')}</span>
        </div>
        <span class="chip cyan num" id="popoutSiteBadge">${escHtml(state.activeSite.toUpperCase())}</span>
        <span class="chip ok">● BroadcastChannel SYNCED</span>
      </div>
      <div class="tb-right">
        <span class="chip warn">SIM ONLY · READ_ONLY</span>
        <button class="icon-btn" id="popThemeBtn" title="Switch Theme">${state.theme === 'dark' ? SUN_SVG : MOON_SVG}</button>
        <span class="tb-clock num" id="popoutClock">00:00:00</span>
      </div>
    `;
    document.getElementById('popThemeBtn')?.addEventListener('click', () => {
      state.theme = state.theme === 'dark' ? 'light' : 'dark';
      savePref('theme', state.theme);
      applyTheme();
      document.getElementById('popThemeBtn').innerHTML = state.theme === 'dark' ? SUN_SVG : MOON_SVG;
    });
  }
  const mobNav = document.getElementById('mobileBottomNav');
  if (mobNav) mobNav.style.display = 'none';

  applyTheme();
  wireShellControls();

  if (kind === '3d') {
    state.consoleMode = '3d';
    setView('console');
    setTimeout(() => {
      const wrap = document.querySelector('#view-console .twin-3d-wrap');
      const host = document.querySelector('#view-console .twin-3d-host');
      if (wrap) wrap.style.height = 'calc(100vh - 150px)';
      if (host) host.style.height = 'calc(100vh - 150px)';
      twin3D.resize();
      twin3D.resume();
    }, 80);
  } else if (kind === 'alarms') {
    setView('alarms');
  } else {
    setView('historian');
  }

  startSimulator();
  broadcastSync('REQUEST_SYNC', { kind });
}

function renderFailClosedAuthOverlay(reason) {
  const existing = document.getElementById('ngxBuilderFailClosedOverlay');
  if (existing) existing.remove();
  const overlay = document.createElement('div');
  overlay.id = 'ngxBuilderFailClosedOverlay';
  overlay.style.cssText = 'position:fixed;inset:0;z-index:100000;background:var(--bg-canvas);display:flex;align-items:center;justify-content:center;padding:24px;';
  overlay.innerHTML = `
    <div class="panel" style="max-width:440px;width:100%;border-color:var(--alarm-crit-border);">
      <div class="panel-head">
        <span class="pane-title">MERGE AI SCADA · Authentication Required</span>
        <span class="chip crit">LOCKED</span>
      </div>
      <div class="panel-body">
        <p style="font-size:12px;color:var(--alarm-crit);margin:0 0 12px 0;">${escHtml(reason || 'Main System Builder authentication could not be verified.')}</p>
        <button type="button" class="btn primary" id="ngxFailClosedRetryBtn">Retry Sign-In</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  overlay.querySelector('#ngxFailClosedRetryBtn')?.addEventListener('click', () => window.location.reload());
}

(async function bootWorkstationWithAuthGate() {
  // Enforce WinCC TIA Portal engineering light theme
  state.theme = 'light';
  document.documentElement.setAttribute('data-theme', 'light');
  document.documentElement.removeAttribute('data-ui-skin');

  try {
    const gateResult = await runBuilderAuthGate({
      onThemeCheck: () => {
        state.theme = 'light';
        document.documentElement.setAttribute('data-theme', 'light');
      },
    });
    if (!gateResult?.user) {
      renderFailClosedAuthOverlay('No authenticated Main System Builder session established.');
      return;
    }
    builderAuthSession.user = gateResult.user;
    builderAuthSession.logo = gateResult.logo || '';
    builderAuthSession.logout = typeof gateResult.logout === 'function' ? gateResult.logout : null;
  } catch (err) {
    builderAuthSession.user = null;
    renderFailClosedAuthOverlay(err?.message || 'Authentication gate failed to initialize.');
    return;
  }

  // Re-assert WinCC light theme after login gate completes
  state.theme = 'light';
  document.documentElement.setAttribute('data-theme', 'light');
  document.documentElement.removeAttribute('data-ui-skin');

  if (POPOUT_KIND) {
    bootstrapPopoutMode(POPOUT_KIND);
    return;
  }

  wireShellControls();
  wirePaletteAndKeys();
  renderBuilderAuthTopbarSlot();

  initWinccShell({
    setView,
    openAiProject,
    switchScopeProject,
    openSubScadaScope: (proj, targetView = 'collectors', opts = {}) => switchScopeProject(proj, targetView, opts),
    openSubScadaAssign: () => setView('sub-scada-assign'),
    openProjectModule,
    openAgentSettings,
    runActiveProject: (proj) => {
      const rootMain = window.__winccShell?.getHierarchyState?.()?.mainProject || null;
      return openStandaloneRunnerModal(rootMain || proj || window.__mergeActiveAiProject, {
        onStatusChange: (st) => window.__winccShell?.setStandaloneRunStatus?.(st),
      });
    },
    downloadActiveProject: (proj) => {
      const rootMain = window.__winccShell?.getHierarchyState?.()?.mainProject || null;
      return downloadProjectZip(rootMain?.id || proj?.id || window.__mergeActiveAiProject?.id);
    },
    newProject: () => startNewAiProject(),
    openDeviceConfig: (dev, scopeProject = null) => {
      if (scopeProject?.id && String(window.__mergeActiveAiProject?.id || '') !== String(scopeProject.id)) {
        window.__mergeActiveAiProject = scopeProject;
        window.__mergeAiProjectReload = true;
      }
      window.__mergeSelectDeviceId = dev?.id || null;
      window.__mergeSingleDeviceFocus = dev?.id || null;
      setView('collectors');
    },
    openAdmin: () => openP4LiveSection('admin-dashboard', true, { initialScope: 'builder' }),
    isAdmin: () => Boolean(builderAuthSession.user?.is_admin),
    canOpenDesignerAi: () => canBuilderFeature('designer-ai'),
    showToast,
    getAuthSummary: () => ({
      username: builderAuthSession.user?.username || '—',
      role: String(builderAuthSession.user?.role || (builderAuthSession.user?.is_admin ? 'Admin' : 'User')),
    }),
  });

  void syncStandaloneRunnerStatus({
    onStatusChange: (st) => window.__winccShell?.setStandaloneRunStatus?.(st),
  });

  const initView = new URLSearchParams(window.location.search).get('view');
  const preferredView = initView && RENDERERS[initView] ? initView : 'welcome';
  const safeInitView = canBuilderFeature(preferredView) ? preferredView : 'welcome';
  setView(safeInitView);

  fetch('/health', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((h) => {
      if (h) {
        state.benchStatus = h;
        applyBenchModeChips(h);
        window.__winccShell?.setStatusText('MERGE AI SCADA SYSTEM BUILDER ready · SQLite Connected', 'ok');
      }
    })
    .catch(() => {
      window.__winccShell?.setStatusText('Backend health check pending', 'warn');
    });

  fetchAgentSettingsSummary()
    .then(() => {
      if (state.activeView === 'builder' || state.activeView === 'welcome') renderActiveView();
    })
    .catch(() => {});
})();
