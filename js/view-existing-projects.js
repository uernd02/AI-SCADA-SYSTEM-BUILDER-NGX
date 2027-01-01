// MERGE AI SCADA SYSTEM BUILDER — Existing Projects View (WinCC TIA Portal Table Layout)
// Displays saved SCADA projects stored in local SQLite (ngx-projects.sqlite)
// with search, sector/type filter, Refresh, + New Project, and Open | Rename | Builds/ZIP | Delete actions.

import { escHtml } from './utils.js';
import { showToast } from './store.js';
import { winccIcon } from './wincc-icons.js';

const epUi = {
  projects: [],
  loading: false,
  loaded: false,
  error: null,
  q: '',
  typeFilter: '',
  busyId: null,
  lastPane: null,
  lastCtx: null,
};

function formatProjectDate(iso) {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '—';
  return dt.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function getFilteredProjects() {
  const qLow = epUi.q.trim().toLowerCase();
  const typeVal = epUi.typeFilter;
  return epUi.projects.filter((p) => {
    if (typeVal && p.type !== typeVal) return false;
    if (qLow) {
      const hay = `${p.name || ''} ${p.type || ''} ${p.id || ''}`.toLowerCase();
      if (!hay.includes(qLow)) return false;
    }
    return true;
  });
}

async function fetchJson(url, options = {}) {
  const res = await fetch(url, { credentials: 'same-origin', ...options });
  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

async function loadProjectsList(pane, ctx, { silent = false } = {}) {
  if (epUi.loading) return;
  epUi.loading = true;
  if (!silent) epUi.error = null;
  if (pane && pane.isConnected) {
    updateProjectsTable(pane, ctx);
  }
  try {
    const data = await fetchJson('/api/projects');
    epUi.projects = Array.isArray(data.projects) ? data.projects : [];
    epUi.loaded = true;
    epUi.error = null;
  } catch (err) {
    epUi.error = err.message || 'Failed to load saved projects from SQLite.';
  } finally {
    epUi.loading = false;
    if (pane && pane.isConnected) {
      syncTypeSelectOptions(pane);
      updateProjectsTable(pane, ctx);
    }
  }
}

function syncTypeSelectOptions(pane) {
  const sel = pane.querySelector('#epTypeSelect');
  if (!sel) return;
  const types = [...new Set(epUi.projects.map((p) => p.type).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b));
  if (epUi.typeFilter && !types.includes(epUi.typeFilter)) {
    epUi.typeFilter = '';
  }
  sel.innerHTML = `<option value="">All Types</option>${types
    .map((t) => `<option value="${escHtml(t)}"${epUi.typeFilter === t ? ' selected' : ''}>${escHtml(t)}</option>`)
    .join('')}`;
  sel.value = epUi.typeFilter;
}

function openRenameModal(project, pane, ctx) {
  const existing = document.getElementById('epRenameScrim');
  if (existing) existing.remove();

  const scrim = document.createElement('div');
  scrim.id = 'epRenameScrim';
  scrim.className = 'scrim open';
  scrim.innerHTML = `
    <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="epRenameTitle"
         style="background:#f4f6f9;border:1px solid #7d8898;border-radius:1px;overflow:hidden;color:#1b222c;">
      <div class="tia-pane-header active-editor">
        <span class="tia-pane-header-left" id="epRenameTitle">
          ${winccIcon('edit', 13)}
          <span>Rename Project</span>
        </span>
        <button class="tia-pane-action-btn" type="button" id="epRenameCloseBtn" aria-label="Close" title="Close">
          ${winccIcon('close', 12)}
        </button>
      </div>
      <form id="epRenameForm" style="padding:10px;display:flex;flex-direction:column;gap:8px;">
        <div class="tia-fieldset" style="margin-bottom:0;">
          <div class="tia-fieldset-title">Project Identification</div>
          <label for="epRenameInput" style="display:block;font-size:11px;font-weight:600;color:#2c3d52;margin-bottom:4px;">Project Name</label>
          <input class="tia-input" id="epRenameInput" type="text" maxlength="160" required value="${escHtml(project.name || '')}" />
        </div>
        <div id="epRenameErr" class="tia-alert-banner crit" style="display:none;margin-bottom:0;" role="alert"></div>
        <div style="display:flex;justify-content:flex-end;gap:6px;padding-top:4px;border-top:1px solid #c8d0dc;">
          <button class="tia-btn" type="button" id="epRenameCancelBtn">Cancel</button>
          <button class="tia-btn primary" type="submit" id="epRenameSaveBtn">
            ${winccIcon('save', 12)}
            <span>Save Name</span>
          </button>
        </div>
      </form>
    </div>
  `;

  document.body.appendChild(scrim);
  const input = scrim.querySelector('#epRenameInput');
  const errBox = scrim.querySelector('#epRenameErr');
  const saveBtn = scrim.querySelector('#epRenameSaveBtn');

  const close = () => {
    document.removeEventListener('keydown', onKey);
    scrim.remove();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') close();
  };
  document.addEventListener('keydown', onKey);

  scrim.addEventListener('click', (e) => {
    if (e.target === scrim) close();
  });
  scrim.querySelector('#epRenameCloseBtn')?.addEventListener('click', close);
  scrim.querySelector('#epRenameCancelBtn')?.addEventListener('click', close);

  scrim.querySelector('#epRenameForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const nextName = (input?.value || '').trim();
    if (!nextName) {
      if (errBox) {
        errBox.textContent = 'Project name is required.';
        errBox.style.display = 'flex';
      }
      return;
    }
    if (nextName === project.name) {
      close();
      return;
    }
    if (saveBtn) saveBtn.disabled = true;
    if (errBox) errBox.style.display = 'none';
    try {
      const data = await fetchJson(`/api/projects/${encodeURIComponent(project.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: nextName, revision: project.revision }),
      });
      if (window.__mergeActiveAiProject?.id === project.id) {
        window.__mergeActiveAiProject = {
          ...window.__mergeActiveAiProject,
          name: data.name || nextName,
          revision: data.revision ?? window.__mergeActiveAiProject.revision,
        };
        void window.__winccShell?.syncProject?.(window.__mergeActiveAiProject, { isExisting: true });
      }
      showToast(`Project renamed to "${data.name || nextName}".`);
      close();
      await loadProjectsList(pane, ctx);
    } catch (err) {
      if (errBox) {
        errBox.textContent = err.message || 'Failed to rename project.';
        errBox.style.display = 'flex';
      }
      if (saveBtn) saveBtn.disabled = false;
    }
  });

  setTimeout(() => {
    input?.focus();
    input?.select();
  }, 15);
}

function openBuildsModal(project, builds) {
  const existing = document.getElementById('epBuildsScrim');
  if (existing) existing.remove();

  const scrim = document.createElement('div');
  scrim.id = 'epBuildsScrim';
  scrim.className = 'scrim open';
  scrim.innerHTML = `
    <div class="modal-card wide" role="dialog" aria-modal="true" aria-labelledby="epBuildsTitle"
         style="background:#f4f6f9;border:1px solid #7d8898;border-radius:1px;overflow:hidden;color:#1b222c;max-height:80vh;display:flex;flex-direction:column;">
      <div class="tia-pane-header active-editor">
        <span class="tia-pane-header-left" id="epBuildsTitle">
          ${winccIcon('download', 13)}
          <span>Saved Builds &amp; Runnable ZIP Archives · ${escHtml(project.name || project.id)}</span>
        </span>
        <button class="tia-pane-action-btn" type="button" id="epBuildsCloseBtn" aria-label="Close" title="Close">
          ${winccIcon('close', 12)}
        </button>
      </div>
      <div style="padding:10px;overflow-y:auto;flex:1;display:flex;flex-direction:column;gap:8px;">
        ${builds.length
          ? `
            <table class="tia-grid">
              <thead>
                <tr>
                  <th>Archive Filename</th>
                  <th style="width:120px;">Created</th>
                  <th style="width:120px;">Action</th>
                </tr>
              </thead>
              <tbody>
                ${builds.map((b) => `
                  <tr>
                    <td class="mono"><strong>${escHtml(b.filename || 'scada-runtime.zip')}</strong></td>
                    <td class="mono">${escHtml(formatProjectDate(b.created_at))}</td>
                    <td>
                      <button type="button" class="tia-btn sm primary" data-ep-dl-build="${escHtml(b.id)}" data-ep-dl-name="${escHtml(b.filename || 'scada-runtime.zip')}">
                        ${winccIcon('download', 12)}
                        <span>Download ZIP</span>
                      </button>
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          `
          : `
            <div class="tia-empty-state">
              ${winccIcon('info', 18)}
              <div><strong>No saved ZIP builds for this project yet.</strong></div>
              <div>Open the project, complete Communication &amp; Tags, and export a Runnable ZIP from Feature Builder.</div>
            </div>
          `}
      </div>
      <div style="padding:7px 10px;border-top:1px solid #a4afbe;background:#e8edf4;display:flex;justify-content:flex-end;">
        <button class="tia-btn" type="button" id="epBuildsDoneBtn">Close</button>
      </div>
    </div>
  `;

  document.body.appendChild(scrim);
  const close = () => {
    document.removeEventListener('keydown', onKey);
    scrim.remove();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') close();
  };
  document.addEventListener('keydown', onKey);
  scrim.addEventListener('click', (e) => {
    if (e.target === scrim) close();
  });
  scrim.querySelector('#epBuildsCloseBtn')?.addEventListener('click', close);
  scrim.querySelector('#epBuildsDoneBtn')?.addEventListener('click', close);
  scrim.querySelectorAll('[data-ep-dl-build]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const buildId = btn.getAttribute('data-ep-dl-build');
      const filename = btn.getAttribute('data-ep-dl-name') || 'scada-runtime.zip';
      const a = document.createElement('a');
      a.href = `/api/feature-builder/builds/${encodeURIComponent(buildId)}/download?projectId=${encodeURIComponent(project.id)}`;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      showToast(`Downloading ${filename}...`);
    });
  });
}

async function handleOpenProject(projectId, pane, ctx) {
  if (epUi.busyId) return;
  epUi.busyId = projectId;
  updateProjectsTable(pane, ctx);
  try {
    const data = await fetchJson(`/api/projects/${encodeURIComponent(projectId)}`);
    const fullProject = data.project;
    if (!fullProject) throw new Error('Project payload missing from server response.');
    window.__mergeActiveAiProject = fullProject;
    if (typeof ctx?.openAiProject === 'function') {
      ctx.openAiProject(fullProject, 'collectors', null, { isExisting: true });
    }
    ctx?.refreshProjectModulesNav?.();
  } catch (err) {
    showToast(`Failed to open project: ${err.message}`);
  } finally {
    epUi.busyId = null;
    if (pane && pane.isConnected) updateProjectsTable(pane, ctx);
  }
}

async function handleInspectBuilds(project, ctx) {
  try {
    const data = await fetchJson(`/api/projects/${encodeURIComponent(project.id)}/builds`);
    const builds = Array.isArray(data.builds) ? data.builds : [];
    if (!builds.length && typeof ctx?.downloadProjectZip === 'function' && Number(project.builds || 0) > 0) {
      void ctx.downloadProjectZip(project.id);
      return;
    }
    openBuildsModal(project, builds);
  } catch (err) {
    showToast(`Failed to fetch saved builds: ${err.message}`);
  }
}

async function handleDeleteProject(project, pane, ctx) {
  const ok = window.confirm(
    `Delete project "${project.name}" and all its saved devices, tags, and custom columns? This cannot be undone.`,
  );
  if (!ok) return;
  epUi.busyId = project.id;
  updateProjectsTable(pane, ctx);
  try {
    await fetchJson(`/api/projects/${encodeURIComponent(project.id)}`, {
      method: 'DELETE',
    });
    if (window.__mergeActiveAiProject?.id === project.id) {
      window.__mergeActiveAiProject = null;
      await window.__winccShell?.syncProject?.(null);
      ctx?.refreshProjectModulesNav?.();
    }
    showToast(`Deleted project "${project.name}".`);
    await loadProjectsList(pane, ctx);
  } catch (err) {
    showToast(`Failed to delete project: ${err.message}`);
  } finally {
    epUi.busyId = null;
    if (pane && pane.isConnected) updateProjectsTable(pane, ctx);
  }
}

function updateProjectsTable(pane, ctx) {
  const errSlot = pane.querySelector('#epErrorSlot');
  const countChip = pane.querySelector('#epCountChip');
  const tableWrap = pane.querySelector('#epGridWrap');
  if (!tableWrap) return;

  if (errSlot) {
    errSlot.innerHTML = epUi.error
      ? `<div class="tia-alert-banner crit" role="alert"><span style="display:inline-flex;align-items:center;gap:6px;">${winccIcon('error', 14)}<span>${escHtml(epUi.error)}</span></span></div>`
      : '';
  }

  const filtered = getFilteredProjects();
  if (countChip) {
    const total = epUi.projects.length;
    const isFiltered = Boolean(epUi.q.trim() || epUi.typeFilter);
    countChip.textContent = isFiltered
      ? `${filtered.length} / ${total} ${total === 1 ? 'Project' : 'Projects'}`
      : `${total} ${total === 1 ? 'Project' : 'Projects'}`;
  }

  if (epUi.loading && !epUi.loaded) {
    tableWrap.innerHTML = `
      <div class="tia-empty-state">
        ${winccIcon('refresh', 18)}
        <div>Loading saved projects from ngx-projects.sqlite...</div>
      </div>
    `;
    return;
  }

  if (!epUi.projects.length) {
    tableWrap.innerHTML = `
      <div class="tia-empty-state">
        ${winccIcon('existing-project', 22)}
        <div style="font-size:12px;font-weight:700;color:#1d242e;">No Saved Projects in SQLite</div>
        <div>Create your first AI-analyzed SCADA project to populate devices, tags, and communication settings.</div>
        <button class="tia-btn primary" type="button" id="epEmptyCreateBtn">
          ${winccIcon('new-project', 13)}
          <span>New Project (AI Prompt)</span>
        </button>
      </div>
    `;
    tableWrap.querySelector('#epEmptyCreateBtn')?.addEventListener('click', () => ctx?.setView?.('builder'));
    return;
  }

  if (!filtered.length) {
    tableWrap.innerHTML = `
      <div class="tia-empty-state">
        ${winccIcon('search', 18)}
        <div>No saved projects match the current search or sector filter.</div>
        <button class="tia-btn sm" type="button" id="epClearFilterBtn">Clear Filters</button>
      </div>
    `;
    tableWrap.querySelector('#epClearFilterBtn')?.addEventListener('click', () => {
      epUi.q = '';
      epUi.typeFilter = '';
      const sInput = pane.querySelector('#epSearchInput');
      const tSelect = pane.querySelector('#epTypeSelect');
      if (sInput) sInput.value = '';
      if (tSelect) tSelect.value = '';
      updateProjectsTable(pane, ctx);
    });
    return;
  }

  const activeId = window.__mergeActiveAiProject?.id || null;

  tableWrap.innerHTML = `
    <div style="overflow:auto;border:1px solid #a4afbe;background:#ffffff;">
      <table class="tia-grid" style="border:none;">
        <thead>
          <tr>
            <th>Project Name</th>
            <th style="width:140px;">Sector / Type</th>
            <th style="width:74px;">Devices</th>
            <th style="width:120px;">Tag Limit</th>
            <th style="width:116px;">Revision</th>
            <th style="width:108px;">Updated</th>
            <th style="width:276px;">Actions</th>
          </tr>
        </thead>
        <tbody>
          ${filtered.map((p) => {
            const isActive = Boolean(activeId && activeId === p.id);
            const isBusy = epUi.busyId === p.id;
            const tagLimitLabel = p.tagLimit !== null && p.tagLimit !== undefined ? String(p.tagLimit) : 'Unlimited';
            const buildsCount = Number(p.builds || 0);
            const hasBuilds = buildsCount > 0;
            return `
              <tr class="${isActive ? 'selected' : ''}" data-ep-row="${escHtml(p.id)}">
                <td>
                  <div style="display:flex;align-items:center;gap:6px;min-width:0;flex-wrap:wrap;">
                    <span style="display:inline-flex;color:#2c3d52;">${winccIcon('project', 13)}</span>
                    <strong style="color:#1b222c;overflow-wrap:anywhere;">${escHtml(p.name)}</strong>
                    ${isActive ? '<span class="tia-badge ok">ACTIVE</span>' : ''}
                  </div>
                </td>
                <td><span class="tia-badge info">${escHtml(p.type || 'SCADA')}</span></td>
                <td class="mono">${Number(p.deviceCount || 0)}</td>
                <td class="mono">${Number(p.tagCount || 0)} / ${escHtml(tagLimitLabel)}</td>
                <td class="mono">
                  Rev ${Number(p.revision || 1)}
                  ${hasBuilds ? ` <span class="tia-badge ok" title="${buildsCount} saved ZIP build(s)">ZIP (${buildsCount})</span>` : ''}
                </td>
                <td class="mono">${escHtml(formatProjectDate(p.updated_at))}</td>
                <td>
                  <div style="display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap;">
                    <button class="tia-btn sm primary" type="button" data-ep-open="${escHtml(p.id)}" ${isBusy ? 'disabled' : ''}>
                      ${winccIcon('folder-open', 12)}
                      <span>${isBusy ? 'Opening…' : 'Open'}</span>
                    </button>
                    <button class="tia-btn sm" type="button" data-ep-rename="${escHtml(p.id)}" ${isBusy ? 'disabled' : ''} title="Rename project">
                      ${winccIcon('edit', 12)}
                      <span>Rename</span>
                    </button>
                    <button class="tia-btn sm" type="button" data-ep-builds="${escHtml(p.id)}" ${isBusy ? 'disabled' : ''} title="Inspect saved builds and download ZIP">
                      ${winccIcon('download', 12)}
                      <span>Builds/ZIP</span>
                    </button>
                    <button class="tia-btn sm danger" type="button" data-ep-delete="${escHtml(p.id)}" ${isBusy ? 'disabled' : ''} title="Delete project">
                      ${winccIcon('delete', 12)}
                      <span>Delete</span>
                    </button>
                  </div>
                </td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>
    </div>
  `;

  tableWrap.querySelectorAll('[data-ep-open]').forEach((btn) => {
    btn.addEventListener('click', () => {
      void handleOpenProject(btn.getAttribute('data-ep-open'), pane, ctx);
    });
  });
  tableWrap.querySelectorAll('[data-ep-rename]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const proj = epUi.projects.find((p) => p.id === btn.getAttribute('data-ep-rename'));
      if (proj) openRenameModal(proj, pane, ctx);
    });
  });
  tableWrap.querySelectorAll('[data-ep-builds]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const proj = epUi.projects.find((p) => p.id === btn.getAttribute('data-ep-builds'));
      if (proj) void handleInspectBuilds(proj, ctx);
    });
  });
  tableWrap.querySelectorAll('[data-ep-delete]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const proj = epUi.projects.find((p) => p.id === btn.getAttribute('data-ep-delete'));
      if (proj) void handleDeleteProject(proj, pane, ctx);
    });
  });
}

export function renderExistingProjects(pane, ctx) {
  if (!pane) return;
  epUi.lastPane = pane;
  epUi.lastCtx = ctx;

  // Build static shell once to preserve search input focus across updates
  if (!pane.querySelector('#epShell')) {
    pane.innerHTML = `
      <div id="epShell" style="display:flex;flex-direction:column;gap:8px;min-width:0;">
        <div class="tia-subbar" style="border:1px solid #a4afbe;">
          <div class="tia-subbar-group">
            <span style="display:inline-flex;align-items:center;gap:5px;font-weight:700;color:#1d242e;">
              ${winccIcon('existing-project', 14)}
              <span>Existing Projects</span>
            </span>
            <span class="tia-badge ok">SQLite · ngx-projects.sqlite</span>
            <input
              class="tia-input"
              id="epSearchInput"
              type="text"
              aria-label="Search project name"
              placeholder="Search project name..."
              value="${escHtml(epUi.q)}"
              style="width:210px;"
            />
            <select class="tia-select" id="epTypeSelect" aria-label="Filter by project type" style="width:155px;">
              <option value="">All Types</option>
            </select>
            <span class="tia-badge info" id="epCountChip">0 Projects</span>
          </div>
          <div class="tia-subbar-group">
            <button class="tia-btn sm" type="button" id="epRefreshBtn">
              ${winccIcon('refresh', 12)}
              <span>Refresh</span>
            </button>
            <button class="tia-btn sm" type="button" id="epAgentSettingsBtn">
              ${winccIcon('agent-settings', 12)}
              <span>Agent Settings</span>
            </button>
            <button class="tia-btn sm primary" type="button" id="epNewProjectBtn">
              ${winccIcon('add', 12)}
              <span>New Project</span>
            </button>
          </div>
        </div>

        <div id="epErrorSlot"></div>

        <section class="tia-fieldset" style="margin-bottom:0;">
          <div class="tia-fieldset-title">
            <span style="display:inline-flex;align-items:center;gap:5px;">
              ${winccIcon('project', 13)}
              <span>Saved SCADA Projects Registry</span>
            </span>
            <span style="font-size:10px;color:#596678;font-weight:500;">OPENING LOADS DEVICES &amp; SAVED FEATURE STATE</span>
          </div>
          <div id="epGridWrap"></div>
        </section>
      </div>
    `;

    pane.querySelector('#epNewProjectBtn')?.addEventListener('click', () => {
      epUi.lastCtx?.setView?.('builder');
    });
    pane.querySelector('#epAgentSettingsBtn')?.addEventListener('click', () => {
      epUi.lastCtx?.openAgentSettings?.();
    });
    pane.querySelector('#epRefreshBtn')?.addEventListener('click', () => {
      void loadProjectsList(pane, epUi.lastCtx);
    });
    pane.querySelector('#epSearchInput')?.addEventListener('input', (e) => {
      epUi.q = e.target.value;
      updateProjectsTable(pane, epUi.lastCtx);
    });
    pane.querySelector('#epTypeSelect')?.addEventListener('change', (e) => {
      epUi.typeFilter = e.target.value;
      updateProjectsTable(pane, epUi.lastCtx);
    });
  }

  syncTypeSelectOptions(pane);
  updateProjectsTable(pane, ctx);
  void loadProjectsList(pane, ctx, { silent: epUi.loaded });
}
