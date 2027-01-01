// MERGE AI SCADA SYSTEM BUILDER — Sub-SCADA Device Assignment & Pick-and-Place Workspace
// Thin presentation layer (WinCC TIA Portal style, zero emojis, winccIcon() SVGs only).
// Consumes /api/projects/:id/hierarchy and /api/projects/:id/sub-scadas/* endpoints.

import { escHtml } from './utils.js';
import { showToast } from './store.js';
import { winccIcon } from './wincc-icons.js';
import {
  groupDevicesForTree,
  normalizeProtocolLabel,
} from './project-tree-grouping.js';

const assignUi = {
  mainProjectId: '',
  hierarchy: null, // { mainProject, subScadas, assignmentsByMainDeviceId }
  loading: false,
  busy: false,
  error: null,
  poolMode: 'device', // 'device' | 'protocol'
  search: '',
  collapsedFolders: new Set(),
  selectedMainDeviceIds: new Set(),
  checkedTargetSubScadaIds: new Set(),
  addingSubScada: false,
  newSubScadaName: '',
  renamingSubScadaId: null,
  renameSubScadaName: '',
  collapsedCards: new Set(),
  fetchSeq: 0,
  lastPane: null,
  lastCtx: null,
};

function resolveRootMainProjectId() {
  const hier = window.__winccShell?.getHierarchyState?.();
  if (hier?.mainProject?.id) return String(hier.mainProject.id);
  const active = window.__mergeActiveAiProject || null;
  if (active?.parentProjectId) return String(active.parentProjectId);
  if (active?.id) return String(active.id);
  return '';
}

async function apiJson(method, url, body) {
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `Request failed (HTTP ${res.status})`);
  }
  return data;
}

function applyHierarchyPayload(payload) {
  if (!payload || !payload.mainProject) return;
  const mainProject = payload.mainProject;
  const subScadas = Array.isArray(payload.subScadas) ? payload.subScadas : [];
  const assignmentsByMainDeviceId = payload.assignmentsByMainDeviceId && typeof payload.assignmentsByMainDeviceId === 'object'
    ? payload.assignmentsByMainDeviceId
    : {};

  assignUi.hierarchy = { mainProject, subScadas, assignmentsByMainDeviceId };
  assignUi.mainProjectId = String(mainProject.id || assignUi.mainProjectId || '');

  // Keep only valid selected device IDs
  const validDevIds = new Set((mainProject.devices || []).map((d) => String(d.id)));
  for (const id of Array.from(assignUi.selectedMainDeviceIds)) {
    if (!validDevIds.has(id)) assignUi.selectedMainDeviceIds.delete(id);
  }

  // Keep only valid checked target Sub-SCADA IDs
  const validSubIds = new Set(subScadas.map((s) => String(s.id)));
  for (const id of Array.from(assignUi.checkedTargetSubScadaIds)) {
    if (!validSubIds.has(id)) assignUi.checkedTargetSubScadaIds.delete(id);
  }
}

async function loadHierarchy(pane, ctx, { silent = false } = {}) {
  const mainId = resolveRootMainProjectId();
  if (!mainId) {
    assignUi.mainProjectId = '';
    assignUi.hierarchy = null;
    assignUi.loading = false;
    assignUi.error = null;
    if (pane?.isConnected) paintSubScadaAssign(pane, ctx);
    return;
  }

  const switchedProject = assignUi.mainProjectId !== mainId;
  if (switchedProject) {
    assignUi.mainProjectId = mainId;
    assignUi.hierarchy = null;
    assignUi.selectedMainDeviceIds.clear();
    assignUi.checkedTargetSubScadaIds.clear();
    assignUi.collapsedFolders.clear();
    assignUi.collapsedCards.clear();
    assignUi.search = '';
    assignUi.addingSubScada = false;
    assignUi.newSubScadaName = '';
    assignUi.renamingSubScadaId = null;
  }

  const seq = ++assignUi.fetchSeq;
  if (!silent) {
    assignUi.loading = true;
    assignUi.error = null;
    if (pane?.isConnected) paintSubScadaAssign(pane, ctx);
  }

  try {
    const data = await apiJson('GET', `/api/projects/${encodeURIComponent(mainId)}/hierarchy`);
    if (seq !== assignUi.fetchSeq) return;
    applyHierarchyPayload(data);
    assignUi.error = null;
  } catch (err) {
    if (seq !== assignUi.fetchSeq) return;
    assignUi.error = err?.message || 'Failed to load Main & Sub-SCADA hierarchy.';
  } finally {
    if (seq === assignUi.fetchSeq) {
      assignUi.loading = false;
      if (pane?.isConnected) paintSubScadaAssign(pane, ctx);
    }
  }
}

function getFilteredMainDevices() {
  const all = Array.isArray(assignUi.hierarchy?.mainProject?.devices)
    ? assignUi.hierarchy.mainProject.devices
    : [];
  const q = String(assignUi.search || '').trim().toLowerCase();
  if (!q) return all;
  return all.filter((d) => {
    const hay = [
      d.name,
      d.device_name,
      d.deviceType,
      d.device_type,
      d.brand,
      d.model,
      d.protocol,
      normalizeProtocolLabel(d.protocol || d.driver || ''),
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  });
}

function pickMiniDeviceIcon(dev) {
  const hay = [dev?.deviceType, dev?.device_type, dev?.name, dev?.model]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  if (/vfd|inverter|drive|servo|motor|pump|chiller/.test(hay)) return 'device-vfd';
  if (/meter|energy|power|analyzer|breaker|relay|ups|gen/.test(hay)) return 'device-meter';
  if (/sensor|transmitter|temp|pressure|flow|level/.test(hay)) return 'device-sensor';
  if (/plc|hmi|vav|controller|s7|remote/.test(hay)) return 'device-plc';
  return 'devices';
}

function openScopeView(projectObj, targetView, ctx, opts = {}) {
  if (!projectObj?.id) return;
  if (typeof ctx?.switchScopeProject === 'function') {
    ctx.switchScopeProject(projectObj, targetView, opts);
    return;
  }
  window.__mergeActiveAiProject = projectObj;
  window.__mergeAiProjectReload = true;
  window.__winccShell?.setActiveScopeProject?.(projectObj);
  if (opts.unlockFeatures) {
    window.__winccShell?.unlockFeatures?.(projectObj.id);
  }
  if (targetView === 'feature-builder') {
    ctx?.openProjectModule?.('feature-builder', { focusFeatureId: 'overview-matrix' });
  } else {
    ctx?.setView?.(targetView);
  }
}

function syncShellHierarchy(hierarchy, mainId) {
  if (hierarchy && typeof window.__winccShell?.applyHierarchy === 'function') {
    window.__winccShell.applyHierarchy(hierarchy);
  } else if (mainId) {
    void window.__winccShell?.refreshHierarchy?.(mainId);
  }
}

async function performAssignDevices({ deviceIds, targetSubScadaIds = [], assignToAll = false }, pane, ctx) {
  const mainId = assignUi.hierarchy?.mainProject?.id;
  if (!mainId) return;
  const cleanIds = Array.from(new Set((deviceIds || []).map((id) => String(id).trim()).filter(Boolean)));
  if (cleanIds.length === 0) {
    showToast('Select at least one device from the Main Device Pool first.');
    return;
  }
  if (!assignToAll && (!targetSubScadaIds || targetSubScadaIds.length === 0)) {
    showToast('Check at least one target Sub-SCADA on the right first.');
    return;
  }

  assignUi.busy = true;
  paintSubScadaAssign(pane, ctx);
  try {
    const body = assignToAll
      ? { deviceIds: cleanIds, assignToAll: true }
      : { deviceIds: cleanIds, targetSubScadaIds };
    const res = await apiJson('POST', `/api/projects/${encodeURIComponent(mainId)}/sub-scadas/assign-devices`, body);
    if (res.hierarchy) {
      applyHierarchyPayload(res.hierarchy);
    } else {
      await loadHierarchy(pane, ctx, { silent: true });
    }
    const targetCount = Array.isArray(res.targetSubScadaIds)
      ? res.targetSubScadaIds.length
      : (assignToAll ? (assignUi.hierarchy?.subScadas?.length || 0) : targetSubScadaIds.length);
    const msg = `Assigned ${cleanIds.length} device${cleanIds.length === 1 ? '' : 's'} to ${targetCount} Sub-SCADA${targetCount === 1 ? '' : 's'}.`;
    showToast(msg);
    window.__winccShell?.winccLogInfo?.('ok', msg);
    window.__winccShell?.setStatusText?.(msg, 'ok');
    syncShellHierarchy(res.hierarchy, mainId);
  } catch (err) {
    showToast(err?.message || 'Failed to assign devices to Sub-SCADA.');
  } finally {
    assignUi.busy = false;
    if (pane?.isConnected) paintSubScadaAssign(pane, ctx);
  }
}

async function performUnassignDevice(subId, devId, pane, ctx) {
  const mainId = assignUi.hierarchy?.mainProject?.id;
  if (!mainId || !subId || !devId) return;
  assignUi.busy = true;
  paintSubScadaAssign(pane, ctx);
  try {
    const res = await apiJson(
      'DELETE',
      `/api/projects/${encodeURIComponent(mainId)}/sub-scadas/${encodeURIComponent(subId)}/devices/${encodeURIComponent(devId)}`,
    );
    if (res.hierarchy) {
      applyHierarchyPayload(res.hierarchy);
    } else {
      await loadHierarchy(pane, ctx, { silent: true });
    }
    showToast('Removed device from Sub-SCADA.');
    syncShellHierarchy(res.hierarchy, mainId);
  } catch (err) {
    showToast(err?.message || 'Failed to remove device from Sub-SCADA.');
  } finally {
    assignUi.busy = false;
    if (pane?.isConnected) paintSubScadaAssign(pane, ctx);
  }
}

async function performCreateSubScada(rawName, pane, ctx) {
  const mainId = assignUi.hierarchy?.mainProject?.id;
  const name = String(rawName || '').trim();
  if (!mainId) return;
  if (!name) {
    showToast('Enter a Sub-SCADA name (e.g. ETP SCADA, Power SCADA, Machine SCADA).');
    return;
  }
  assignUi.busy = true;
  paintSubScadaAssign(pane, ctx);
  try {
    const res = await apiJson('POST', `/api/projects/${encodeURIComponent(mainId)}/sub-scadas`, { name });
    assignUi.addingSubScada = false;
    assignUi.newSubScadaName = '';
    if (res.hierarchy) {
      applyHierarchyPayload(res.hierarchy);
    } else {
      await loadHierarchy(pane, ctx, { silent: true });
    }
    if (res.subScada?.id) {
      assignUi.checkedTargetSubScadaIds.add(String(res.subScada.id));
    }
    showToast(`Created Sub-SCADA "${res.subScada?.name || name}".`);
    window.__winccShell?.winccLogInfo?.('ok', `Created Sub-SCADA: ${res.subScada?.name || name}`);
    syncShellHierarchy(res.hierarchy, mainId);
  } catch (err) {
    showToast(err?.message || 'Failed to create Sub-SCADA.');
  } finally {
    assignUi.busy = false;
    if (pane?.isConnected) paintSubScadaAssign(pane, ctx);
  }
}

async function performRenameSubScada(subId, rawName, pane, ctx) {
  const mainId = assignUi.hierarchy?.mainProject?.id;
  const name = String(rawName || '').trim();
  if (!mainId || !subId) return;
  if (!name) {
    showToast('Sub-SCADA name cannot be empty.');
    return;
  }
  assignUi.busy = true;
  paintSubScadaAssign(pane, ctx);
  try {
    const res = await apiJson(
      'PATCH',
      `/api/projects/${encodeURIComponent(mainId)}/sub-scadas/${encodeURIComponent(subId)}`,
      { name },
    );
    assignUi.renamingSubScadaId = null;
    assignUi.renameSubScadaName = '';
    if (res.hierarchy) {
      applyHierarchyPayload(res.hierarchy);
    } else {
      await loadHierarchy(pane, ctx, { silent: true });
    }
    showToast(`Renamed Sub-SCADA to "${name}".`);
    syncShellHierarchy(res.hierarchy, mainId);
  } catch (err) {
    showToast(err?.message || 'Failed to rename Sub-SCADA.');
  } finally {
    assignUi.busy = false;
    if (pane?.isConnected) paintSubScadaAssign(pane, ctx);
  }
}

async function performDeleteSubScada(sub, pane, ctx) {
  const mainId = assignUi.hierarchy?.mainProject?.id;
  if (!mainId || !sub?.id) return;
  const confirmed = typeof window.confirm === 'function'
    ? window.confirm(`Delete Sub-SCADA "${sub.name}"? Main SCADA devices will remain intact.`)
    : true;
  if (!confirmed) return;

  assignUi.busy = true;
  paintSubScadaAssign(pane, ctx);
  try {
    const res = await apiJson(
      'DELETE',
      `/api/projects/${encodeURIComponent(mainId)}/sub-scadas/${encodeURIComponent(sub.id)}`,
    );
    assignUi.checkedTargetSubScadaIds.delete(String(sub.id));
    if (res.hierarchy) {
      applyHierarchyPayload(res.hierarchy);
    } else {
      await loadHierarchy(pane, ctx, { silent: true });
    }
    // If active scope was the deleted Sub-SCADA, return scope cleanly to Main Project
    if (window.__mergeActiveAiProject?.id === sub.id && assignUi.hierarchy?.mainProject) {
      window.__mergeActiveAiProject = assignUi.hierarchy.mainProject;
      window.__winccShell?.setActiveScopeProject?.(assignUi.hierarchy.mainProject);
    }
    showToast(`Deleted Sub-SCADA "${sub.name}".`);
    syncShellHierarchy(res.hierarchy, mainId);
  } catch (err) {
    showToast(err?.message || 'Failed to delete Sub-SCADA.');
  } finally {
    assignUi.busy = false;
    if (pane?.isConnected) paintSubScadaAssign(pane, ctx);
  }
}

function renderLeftPoolHtml() {
  const mainProj = assignUi.hierarchy?.mainProject;
  const allDevices = Array.isArray(mainProj?.devices) ? mainProj.devices : [];
  const filtered = getFilteredMainDevices();
  const groups = groupDevicesForTree(filtered, assignUi.poolMode);
  const assignmentsMap = assignUi.hierarchy?.assignmentsByMainDeviceId || {};
  const selectedCount = assignUi.selectedMainDeviceIds.size;

  const foldersHtml = groups.length === 0
    ? `
      <div class="tia-empty-state" style="min-height:160px;justify-content:center;">
        ${winccIcon('devices', 20)}
        <div>${allDevices.length === 0 ? 'No devices in Main SCADA yet.' : 'No devices match your filter.'}</div>
      </div>
    `
    : groups.map((grp) => {
        const folderId = `${assignUi.poolMode}:${grp.key}`;
        const isCollapsed = assignUi.collapsedFolders.has(folderId);
        const grpDevIds = grp.devices.map((d) => String(d.id));
        const selectedInFolder = grpDevIds.filter((id) => assignUi.selectedMainDeviceIds.has(id)).length;
        const allChecked = grpDevIds.length > 0 && selectedInFolder === grpDevIds.length;
        const partial = selectedInFolder > 0 && selectedInFolder < grpDevIds.length;

        const devRowsHtml = isCollapsed
          ? ''
          : grp.devices.map((dev) => {
              const devId = String(dev.id);
              const isChecked = assignUi.selectedMainDeviceIds.has(devId);
              const protoLabel = normalizeProtocolLabel(dev.protocol || dev.driver || '');
              const assignedList = Array.isArray(assignmentsMap[devId]) ? assignmentsMap[devId] : [];
              return `
                <div class="tia-assign-dev-row ${isChecked ? 'selected' : ''}"
                     draggable="true"
                     data-drag-dev-ids="${escHtml(JSON.stringify([devId]))}"
                     data-row-dev-id="${escHtml(devId)}">
                  <input type="checkbox" class="tia-assign-cb" data-assign-dev="${escHtml(devId)}" ${isChecked ? 'checked' : ''} aria-label="Select ${escHtml(dev.name || devId)}" />
                  <span class="tia-tree-icon">${winccIcon(pickMiniDeviceIcon(dev), 13)}</span>
                  <span class="tia-assign-dev-name" title="${escHtml(dev.name || devId)}">${escHtml(dev.name || devId)}</span>
                  <span class="tia-badge ${protoLabel === 'Unassigned' ? '' : 'info'}" style="height:15px;font-size:9.5px;padding:0 4px;">${escHtml(protoLabel)}</span>
                  ${assignedList.length > 0 ? `
                    <span class="tia-assign-sub-tags">
                      ${assignedList.map((a) => `<span class="tia-badge ok" style="height:15px;font-size:9px;padding:0 4px;" title="Assigned to ${escHtml(a.subScadaName)}">${escHtml(a.subScadaName)}</span>`).join('')}
                    </span>
                  ` : ''}
                </div>
              `;
            }).join('');

        return `
          <div class="tia-assign-folder">
            <div class="tia-assign-folder-head"
                 draggable="true"
                 data-drag-dev-ids="${escHtml(JSON.stringify(grpDevIds))}">
              <button type="button" class="tia-assign-folder-toggle" data-toggle-folder="${escHtml(folderId)}" aria-expanded="${!isCollapsed}" title="${isCollapsed ? 'Expand folder' : 'Collapse folder'}">
                ${winccIcon(isCollapsed ? 'chevron-right' : 'chevron-down', 11)}
              </button>
              <input type="checkbox"
                     class="tia-assign-cb"
                     data-assign-folder="${escHtml(folderId)}"
                     data-folder-dev-ids="${escHtml(JSON.stringify(grpDevIds))}"
                     data-indeterminate="${partial ? '1' : '0'}"
                     ${allChecked ? 'checked' : ''}
                     aria-label="Select all in ${escHtml(grp.label)}" />
              <span class="tia-tree-icon">${winccIcon(grp.icon || 'devices', 13)}</span>
              <span class="tia-assign-folder-label">${escHtml(grp.label)}</span>
              <span class="tia-badge ${selectedInFolder > 0 ? 'info' : ''}" style="height:15px;font-size:9.5px;">${selectedInFolder > 0 ? `${selectedInFolder}/` : ''}${grp.count}</span>
            </div>
            ${!isCollapsed ? `<div class="tia-assign-folder-body">${devRowsHtml}</div>` : ''}
          </div>
        `;
      }).join('');

  return `
    <section class="tia-fieldset tia-assign-pool" style="margin-bottom:0;">
      <div class="tia-fieldset-title">
        <span style="display:inline-flex;align-items:center;gap:6px;">
          ${winccIcon('devices', 14)}
          <span>Main Device Pool — Select Devices to Assign</span>
        </span>
        <span class="tia-badge ${selectedCount > 0 ? 'info' : ''}">${selectedCount} / ${allDevices.length} selected</span>
      </div>

      <div class="tia-assign-pool-toolbar">
        <div class="tia-subbar-group" role="tablist" aria-label="Pool Grouping Mode">
          <button type="button" class="tia-sub-tab ${assignUi.poolMode === 'device' ? 'active' : ''}" data-pool-mode="device" role="tab" aria-selected="${assignUi.poolMode === 'device'}">
            ${winccIcon('devices', 12)}
            <span>Device-wise</span>
          </button>
          <button type="button" class="tia-sub-tab ${assignUi.poolMode === 'protocol' ? 'active' : ''}" data-pool-mode="protocol" role="tab" aria-selected="${assignUi.poolMode === 'protocol'}">
            ${winccIcon('protocol', 12)}
            <span>Protocol-wise</span>
          </button>
        </div>

        <div class="tia-assign-pool-search-row">
          <div class="tia-tb-search" style="flex:1;max-width:none;height:22px;">
            ${winccIcon('search', 12)}
            <input type="search" id="assignPoolSearch" value="${escHtml(assignUi.search)}" placeholder="Filter device name, type, or protocol..." />
          </div>
          <button type="button" class="tia-btn sm" id="assignSelectAllBtn" ${filtered.length === 0 ? 'disabled' : ''}>Select All</button>
          <button type="button" class="tia-btn sm" id="assignClearSelBtn" ${selectedCount === 0 ? 'disabled' : ''}>Clear Selection</button>
        </div>
      </div>

      <div class="tia-assign-pool-list" id="assignPoolList">
        ${foldersHtml}
      </div>
    </section>
  `;
}

function renderRightTargetsHtml() {
  const mainProj = assignUi.hierarchy?.mainProject;
  const subScadas = Array.isArray(assignUi.hierarchy?.subScadas) ? assignUi.hierarchy.subScadas : [];
  const selectedDevCount = assignUi.selectedMainDeviceIds.size;
  const checkedSubCount = assignUi.checkedTargetSubScadaIds.size;

  const targetChipsHtml = subScadas.length === 0
    ? `
      <div style="font-size:11px;color:var(--text-muted);padding:4px 0;">
        No Sub-SCADAs created yet. Click <strong>+ Add Sub-SCADA</strong> above (e.g. <em>ETP SCADA</em>, <em>Power SCADA</em>, <em>Machine SCADA</em>).
      </div>
    `
    : `
      <div class="tia-sub-target-list" role="group" aria-label="Target Sub-SCADAs">
        ${subScadas.map((sub) => {
          const sid = String(sub.id);
          const isChecked = assignUi.checkedTargetSubScadaIds.has(sid);
          const devLen = Array.isArray(sub.devices) ? sub.devices.length : Number(sub.deviceCount || 0);
          return `
            <label class="tia-sub-target-chip ${isChecked ? 'checked' : ''}" data-target-chip="${escHtml(sid)}">
              <input type="checkbox" data-target-sub-cb="${escHtml(sid)}" ${isChecked ? 'checked' : ''} />
              ${winccIcon('project', 12)}
              <span class="tia-sub-target-chip-name">${escHtml(sub.name)}</span>
              <span class="tia-badge ${devLen > 0 ? 'ok' : ''}" style="height:15px;font-size:9.5px;">${devLen}</span>
            </label>
          `;
        }).join('')}
      </div>
    `;

  const subCardsHtml = subScadas.length === 0
    ? `
      <div class="tia-empty-state" style="min-height:130px;justify-content:center;">
        ${winccIcon('project', 20)}
        <div style="font-weight:700;color:var(--text-primary);">No Sub-SCADA Projects Yet</div>
        <div style="color:var(--text-muted);font-size:11px;">Create Sub-SCADAs above or from the AI Prompt, then assign selected devices from the Main Device Pool or drag &amp; drop them here.</div>
      </div>
    `
    : subScadas.map((sub) => {
        const sid = String(sub.id);
        const subDevs = Array.isArray(sub.devices) ? sub.devices : [];
        const tagCnt = Array.isArray(sub.mappings) ? sub.mappings.length : Number(sub.tagCount || 0);
        const typeGroups = groupDevicesForTree(subDevs, 'device');
        const protoGroups = groupDevicesForTree(subDevs, 'protocol');
        const isRenaming = assignUi.renamingSubScadaId === sid;
        const isCollapsed = assignUi.collapsedCards.has(sid);

        return `
          <article class="tia-sub-card" data-sub-drop-card="${escHtml(sid)}">
            <div class="tia-sub-card-head">
              <div class="tia-sub-card-title-row">
                <button type="button" class="tia-assign-folder-toggle" data-toggle-card="${escHtml(sid)}" title="${isCollapsed ? 'Expand device list' : 'Collapse device list'}">
                  ${winccIcon(isCollapsed ? 'chevron-right' : 'chevron-down', 11)}
                </button>
                <span class="tia-tree-icon">${winccIcon('project', 14)}</span>
                ${isRenaming ? `
                  <input type="text" class="tia-input" id="assignRenameSubInp" value="${escHtml(assignUi.renameSubScadaName)}" style="height:20px;width:180px;font-size:11px;" />
                  <button type="button" class="tia-btn sm primary" data-save-rename-sub="${escHtml(sid)}" ${assignUi.busy ? 'disabled' : ''}>Save</button>
                  <button type="button" class="tia-btn sm" data-cancel-rename-sub="1">Cancel</button>
                ` : `
                  <strong class="tia-sub-card-name">${escHtml(sub.name)}</strong>
                  <span class="tia-badge ${subDevs.length > 0 ? 'ok' : ''}">${subDevs.length} dev</span>
                  ${tagCnt > 0 ? `<span class="tia-badge info">${tagCnt} tags</span>` : ''}
                `}
              </div>
              ${!isRenaming ? `
                <div class="tia-sub-card-head-actions">
                  <button type="button" class="tia-btn sm" data-start-rename-sub="${escHtml(sid)}" title="Rename Sub-SCADA" ${assignUi.busy ? 'disabled' : ''}>
                    ${winccIcon('edit', 12)}
                  </button>
                  <button type="button" class="tia-btn sm danger" data-delete-sub="${escHtml(sid)}" title="Delete Sub-SCADA" ${assignUi.busy ? 'disabled' : ''}>
                    ${winccIcon('delete', 12)}
                  </button>
                </div>
              ` : ''}
            </div>

            <div class="tia-sub-card-summary">
              ${typeGroups.length > 0
                ? typeGroups.map((g) => `<span class="tia-badge" style="height:16px;font-size:9.5px;">${escHtml(g.label)} (${g.count})</span>`).join('')
                : '<span style="font-size:10.5px;color:var(--text-muted);">No devices assigned yet — select devices on the left or drag &amp; drop here.</span>'}
              ${protoGroups.filter((p) => p.label !== 'Unassigned').map((p) => `<span class="tia-badge info" style="height:16px;font-size:9.5px;">${escHtml(p.label)} (${p.count})</span>`).join('')}
            </div>

            ${!isCollapsed && subDevs.length > 0 ? `
              <div class="tia-sub-card-dev-list">
                ${subDevs.map((dev) => {
                  const protoLabel = normalizeProtocolLabel(dev.protocol || dev.driver || '');
                  return `
                    <div class="tia-sub-card-dev-row">
                      <span class="tia-tree-icon">${winccIcon(pickMiniDeviceIcon(dev), 12)}</span>
                      <span class="tia-sub-card-dev-name" title="${escHtml(dev.name || dev.id)}">${escHtml(dev.name || dev.id)}</span>
                      <span class="tia-badge ${protoLabel === 'Unassigned' ? '' : 'info'}" style="height:15px;font-size:9px;padding:0 4px;">${escHtml(protoLabel)}</span>
                      <button type="button"
                              class="tia-sub-remove-dev-btn"
                              data-unassign-sub="${escHtml(sid)}"
                              data-unassign-dev="${escHtml(String(dev.id))}"
                              title="Remove ${escHtml(dev.name || dev.id)} from ${escHtml(sub.name)}"
                              ${assignUi.busy ? 'disabled' : ''}>
                        ${winccIcon('close', 10)}
                      </button>
                    </div>
                  `;
                }).join('')}
              </div>
            ` : ''}

            <div class="tia-sub-card-footer">
              <button type="button" class="tia-btn sm" data-open-sub-comm="${escHtml(sid)}">
                ${winccIcon('comm', 12)}
                <span>Configure Devices &amp; Comm</span>
              </button>
              <button type="button" class="tia-btn sm primary" data-open-sub-fb="${escHtml(sid)}">
                ${winccIcon('features', 12)}
                <span>Continue to Feature Builder</span>
              </button>
            </div>
          </article>
        `;
      }).join('');

  const mainDevCount = Array.isArray(mainProj?.devices) ? mainProj.devices.length : 0;
  const mainTagCount = Array.isArray(mainProj?.mappings) ? mainProj.mappings.length : Number(mainProj?.tagCount || 0);

  return `
    <div class="tia-assign-targets">
      <section class="tia-fieldset" style="margin-bottom:0;">
        <div class="tia-fieldset-title">
          <span style="display:inline-flex;align-items:center;gap:6px;">
            ${winccIcon('compile', 14)}
            <span>Multi-Target Sub-SCADA Selector</span>
          </span>
          <span class="tia-badge ${checkedSubCount > 0 ? 'info' : ''}">${checkedSubCount} of ${subScadas.length} target(s) checked</span>
        </div>

        <div style="font-size:11px;color:var(--text-secondary);margin-bottom:6px;">
          Check one, several, or all Sub-SCADAs below, then assign the <strong>${selectedDevCount}</strong> selected Main device${selectedDevCount === 1 ? '' : 's'}.
        </div>

        ${targetChipsHtml}

        <div class="tia-assign-action-row">
          <button type="button"
                  class="tia-btn primary"
                  id="assignToCheckedBtn"
                  ${assignUi.busy || selectedDevCount === 0 || checkedSubCount === 0 ? 'disabled' : ''}>
            ${winccIcon('check', 13)}
            <span>Assign Selected to Checked Sub-SCADAs${checkedSubCount > 0 ? ` (${checkedSubCount})` : ''}</span>
          </button>
          <button type="button"
                  class="tia-btn"
                  id="assignToAllBtn"
                  ${assignUi.busy || selectedDevCount === 0 || subScadas.length === 0 ? 'disabled' : ''}>
            ${winccIcon('project', 13)}
            <span>Assign Selected to All Sub-SCADAs (${subScadas.length})</span>
          </button>
        </div>
      </section>

      <section class="tia-fieldset" style="margin-bottom:0;display:flex;flex-direction:column;gap:8px;">
        <div class="tia-fieldset-title">
          <span style="display:inline-flex;align-items:center;gap:6px;">
            ${winccIcon('project', 14)}
            <span>Target Sub-SCADA Projects &amp; Feature Builder (${subScadas.length})</span>
          </span>
          <span style="font-size:10px;color:var(--text-muted);">Drop devices on any card or use buttons above</span>
        </div>

        <div class="tia-sub-cards-stack">
          ${subCardsHtml}
        </div>
      </section>

      <section class="tia-fieldset tia-main-scada-summary-card" style="margin-bottom:0;">
        <div class="tia-fieldset-title">
          <span style="display:inline-flex;align-items:center;gap:6px;">
            ${winccIcon('network', 14)}
            <span>Main SCADA Project — ${escHtml(mainProj?.name || mainProj?.id || 'Main SCADA')}</span>
          </span>
          <span class="tia-badge ok">${mainDevCount} dev · ${mainTagCount} tags</span>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <span style="font-size:11px;color:var(--text-secondary);">
            Main SCADA retains its own independent Communication &amp; Tags, Feature Matrix, and Design Studio alongside all Sub-SCADAs.
          </span>
          <div style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <button type="button" class="tia-btn sm" id="assignOpenMainCommCardBtn">
              ${winccIcon('comm', 12)}
              <span>Open Main Comm &amp; Tags</span>
            </button>
            <button type="button" class="tia-btn sm primary" id="assignOpenMainFbCardBtn">
              ${winccIcon('features', 12)}
              <span>Continue to Main Feature Builder</span>
            </button>
          </div>
        </div>
      </section>
    </div>
  `;
}

function paintSubScadaAssign(pane, ctx) {
  if (!pane) return;
  const mainProj = assignUi.hierarchy?.mainProject || null;
  const subScadas = Array.isArray(assignUi.hierarchy?.subScadas) ? assignUi.hierarchy.subScadas : [];

  if (!assignUi.mainProjectId && !assignUi.loading) {
    pane.innerHTML = `
      <div class="tia-fieldset" style="max-width:720px;margin:16px auto;">
        <div class="tia-fieldset-title">
          <span style="display:inline-flex;align-items:center;gap:6px;">${winccIcon('project', 14)}<span>Sub-SCADA Device Assignment</span></span>
        </div>
        <div class="tia-empty-state" style="padding:24px;">
          ${winccIcon('info', 20)}
          <div style="font-weight:700;color:var(--text-primary);">No Active SCADA Project Selected</div>
          <div style="color:var(--text-muted);">Create a project via AI Engineering Prompt or open an existing project first.</div>
          <div style="display:flex;gap:6px;margin-top:6px;">
            <button type="button" class="tia-btn primary" id="assignNoProjBuilderBtn">${winccIcon('ai-prompt', 13)}<span>AI Engineering Prompt</span></button>
            <button type="button" class="tia-btn" id="assignNoProjExistingBtn">${winccIcon('existing-project', 13)}<span>Existing Projects</span></button>
          </div>
        </div>
      </div>
    `;
    pane.querySelector('#assignNoProjBuilderBtn')?.addEventListener('click', () => ctx?.setView?.('builder'));
    pane.querySelector('#assignNoProjExistingBtn')?.addEventListener('click', () => ctx?.setView?.('existing-projects'));
    return;
  }

  pane.innerHTML = `
    <div class="tia-assign-workspace">
      <div class="tia-subbar" style="margin:-8px -10px 8px -10px;">
        <div class="tia-subbar-group">
          <span style="display:inline-flex;align-items:center;gap:6px;font-weight:700;color:var(--text-primary);">
            ${winccIcon('project', 14)}
            <span>${escHtml(mainProj?.name || 'Main SCADA')} &rsaquo; Sub-SCADA Device Assignment</span>
          </span>
          ${mainProj ? `<span class="tia-badge info">${(mainProj.devices || []).length} Main Devices · ${subScadas.length} Sub-SCADA${subScadas.length === 1 ? '' : 's'}</span>` : ''}
        </div>
        <div class="tia-subbar-group">
          ${assignUi.addingSubScada ? `
            <div style="display:inline-flex;align-items:center;gap:4px;">
              <input type="text" class="tia-input" id="assignNewSubNameInp" value="${escHtml(assignUi.newSubScadaName)}" placeholder="e.g. ETP SCADA" style="height:21px;width:165px;font-size:11px;" />
              <button type="button" class="tia-btn sm primary" id="assignConfirmNewSubBtn" ${assignUi.busy ? 'disabled' : ''}>${winccIcon('check', 12)}<span>Create</span></button>
              <button type="button" class="tia-btn sm" id="assignCancelNewSubBtn">Cancel</button>
            </div>
          ` : `
            <button type="button" class="tia-btn sm primary" id="assignAddSubBtn" ${assignUi.busy ? 'disabled' : ''}>
              ${winccIcon('add', 12)}
              <span>Add Sub-SCADA</span>
            </button>
          `}
          <button type="button" class="tia-btn sm" id="assignRefreshBtn" ${assignUi.loading || assignUi.busy ? 'disabled' : ''}>
            ${winccIcon('refresh', 12)}
            <span>Refresh</span>
          </button>
          <button type="button" class="tia-btn sm" id="assignBackPromptBtn">
            ${winccIcon('ai-prompt', 12)}
            <span>Back to AI Prompt</span>
          </button>
          <button type="button" class="tia-btn sm" id="assignOpenMainCommBtn">
            ${winccIcon('comm', 12)}
            <span>Open Main Comm &amp; Tags</span>
          </button>
        </div>
      </div>

      ${assignUi.error ? `
        <div class="tia-alert-banner crit" role="alert">
          <span style="display:inline-flex;align-items:center;gap:6px;">
            ${winccIcon('error', 14)}
            <span>${escHtml(assignUi.error)}</span>
          </span>
          <button type="button" class="tia-btn sm" id="assignRetryLoadBtn">Retry</button>
        </div>
      ` : ''}

      ${assignUi.loading && !mainProj ? `
        <div class="tia-alert-banner info">
          <span style="display:inline-flex;align-items:center;gap:6px;">
            ${winccIcon('refresh', 14)}
            <span>Loading Main &amp; Sub-SCADA hierarchy from SQLite...</span>
          </span>
        </div>
      ` : mainProj ? `
        <div class="tia-assign-grid">
          ${renderLeftPoolHtml()}
          ${renderRightTargetsHtml()}
        </div>
      ` : ''}
    </div>
  `;

  // Set indeterminate state on partial folder checkboxes
  pane.querySelectorAll('[data-assign-folder][data-indeterminate="1"]').forEach((cb) => {
    cb.indeterminate = true;
  });

  wireSubScadaAssignEvents(pane, ctx);
}

function wireSubScadaAssignEvents(pane, ctx) {
  const mainProj = assignUi.hierarchy?.mainProject || null;
  const subScadas = Array.isArray(assignUi.hierarchy?.subScadas) ? assignUi.hierarchy.subScadas : [];

  pane.querySelector('#assignRetryLoadBtn')?.addEventListener('click', () => {
    void loadHierarchy(pane, ctx);
  });
  pane.querySelector('#assignRefreshBtn')?.addEventListener('click', () => {
    void loadHierarchy(pane, ctx);
  });
  pane.querySelector('#assignBackPromptBtn')?.addEventListener('click', () => {
    ctx?.setView?.('builder');
  });
  pane.querySelector('#assignOpenMainCommBtn')?.addEventListener('click', () => {
    if (mainProj) openScopeView(mainProj, 'collectors', ctx);
  });
  pane.querySelector('#assignOpenMainCommCardBtn')?.addEventListener('click', () => {
    if (mainProj) openScopeView(mainProj, 'collectors', ctx);
  });
  pane.querySelector('#assignOpenMainFbCardBtn')?.addEventListener('click', () => {
    if (mainProj) openScopeView(mainProj, 'feature-builder', ctx, { unlockFeatures: true });
  });

  // Inline Add Sub-SCADA
  pane.querySelector('#assignAddSubBtn')?.addEventListener('click', () => {
    assignUi.addingSubScada = true;
    assignUi.newSubScadaName = '';
    paintSubScadaAssign(pane, ctx);
    pane.querySelector('#assignNewSubNameInp')?.focus();
  });
  const newSubInp = pane.querySelector('#assignNewSubNameInp');
  newSubInp?.addEventListener('input', (e) => {
    assignUi.newSubScadaName = e.target.value;
  });
  newSubInp?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void performCreateSubScada(newSubInp.value, pane, ctx);
    } else if (e.key === 'Escape') {
      assignUi.addingSubScada = false;
      paintSubScadaAssign(pane, ctx);
    }
  });
  pane.querySelector('#assignConfirmNewSubBtn')?.addEventListener('click', () => {
    void performCreateSubScada(newSubInp ? newSubInp.value : assignUi.newSubScadaName, pane, ctx);
  });
  pane.querySelector('#assignCancelNewSubBtn')?.addEventListener('click', () => {
    assignUi.addingSubScada = false;
    paintSubScadaAssign(pane, ctx);
  });

  // Left pool mode tabs
  pane.querySelectorAll('[data-pool-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.getAttribute('data-pool-mode') === 'protocol' ? 'protocol' : 'device';
      if (assignUi.poolMode !== next) {
        assignUi.poolMode = next;
        paintSubScadaAssign(pane, ctx);
      }
    });
  });

  // Pool search input (preserve cursor)
  const searchInp = pane.querySelector('#assignPoolSearch');
  searchInp?.addEventListener('input', (e) => {
    const pos = e.target.selectionStart;
    assignUi.search = e.target.value;
    paintSubScadaAssign(pane, ctx);
    const nextInp = pane.querySelector('#assignPoolSearch');
    if (nextInp) {
      nextInp.focus();
      try { nextInp.setSelectionRange(pos, pos); } catch { /* ignore */ }
    }
  });

  // Select All / Clear Selection
  pane.querySelector('#assignSelectAllBtn')?.addEventListener('click', () => {
    for (const dev of getFilteredMainDevices()) {
      assignUi.selectedMainDeviceIds.add(String(dev.id));
    }
    paintSubScadaAssign(pane, ctx);
  });
  pane.querySelector('#assignClearSelBtn')?.addEventListener('click', () => {
    assignUi.selectedMainDeviceIds.clear();
    paintSubScadaAssign(pane, ctx);
  });

  // Folder expand/collapse
  pane.querySelectorAll('[data-toggle-folder]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const fid = btn.getAttribute('data-toggle-folder');
      if (!fid) return;
      if (assignUi.collapsedFolders.has(fid)) assignUi.collapsedFolders.delete(fid);
      else assignUi.collapsedFolders.add(fid);
      paintSubScadaAssign(pane, ctx);
    });
  });

  // Folder master checkbox
  pane.querySelectorAll('[data-assign-folder]').forEach((cb) => {
    cb.addEventListener('change', () => {
      let ids = [];
      try { ids = JSON.parse(cb.getAttribute('data-folder-dev-ids') || '[]'); } catch { ids = []; }
      if (cb.checked) {
        for (const id of ids) assignUi.selectedMainDeviceIds.add(String(id));
      } else {
        for (const id of ids) assignUi.selectedMainDeviceIds.delete(String(id));
      }
      paintSubScadaAssign(pane, ctx);
    });
  });

  // Individual device checkbox + row click
  pane.querySelectorAll('[data-assign-dev]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const id = String(cb.getAttribute('data-assign-dev') || '');
      if (!id) return;
      if (cb.checked) assignUi.selectedMainDeviceIds.add(id);
      else assignUi.selectedMainDeviceIds.delete(id);
      paintSubScadaAssign(pane, ctx);
    });
  });
  pane.querySelectorAll('[data-row-dev-id]').forEach((row) => {
    row.addEventListener('click', (e) => {
      if (e.target.closest('input, button')) return;
      const id = String(row.getAttribute('data-row-dev-id') || '');
      if (!id) return;
      if (assignUi.selectedMainDeviceIds.has(id)) assignUi.selectedMainDeviceIds.delete(id);
      else assignUi.selectedMainDeviceIds.add(id);
      paintSubScadaAssign(pane, ctx);
    });
  });

  // HTML5 Drag start from pool folders or rows
  pane.querySelectorAll('[data-drag-dev-ids]').forEach((el) => {
    el.addEventListener('dragstart', (e) => {
      if (!mainProj?.id) return;
      let ids = [];
      try { ids = JSON.parse(el.getAttribute('data-drag-dev-ids') || '[]'); } catch { ids = []; }
      // If dragging one of multiple selected rows, carry the full selection
      if (ids.length === 1 && assignUi.selectedMainDeviceIds.has(ids[0]) && assignUi.selectedMainDeviceIds.size > 1) {
        ids = Array.from(assignUi.selectedMainDeviceIds);
      }
      const payload = JSON.stringify({
        type: 'main-devices',
        mainProjectId: mainProj.id,
        deviceIds: ids,
      });
      e.dataTransfer?.setData('application/x-merge-devices', payload);
      e.dataTransfer?.setData('text/plain', payload);
      if (e.dataTransfer) e.dataTransfer.effectAllowed = 'copy';
    });
  });

  // Multi-target Sub-SCADA checkboxes
  pane.querySelectorAll('[data-target-sub-cb]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const sid = String(cb.getAttribute('data-target-sub-cb') || '');
      if (!sid) return;
      if (cb.checked) assignUi.checkedTargetSubScadaIds.add(sid);
      else assignUi.checkedTargetSubScadaIds.delete(sid);
      paintSubScadaAssign(pane, ctx);
    });
  });

  // Assign buttons
  pane.querySelector('#assignToCheckedBtn')?.addEventListener('click', () => {
    void performAssignDevices({
      deviceIds: Array.from(assignUi.selectedMainDeviceIds),
      targetSubScadaIds: Array.from(assignUi.checkedTargetSubScadaIds),
      assignToAll: false,
    }, pane, ctx);
  });
  pane.querySelector('#assignToAllBtn')?.addEventListener('click', () => {
    void performAssignDevices({
      deviceIds: Array.from(assignUi.selectedMainDeviceIds),
      assignToAll: true,
    }, pane, ctx);
  });

  // Sub-SCADA card collapse, rename, delete, unassign, comm, feature builder, and drag drop
  pane.querySelectorAll('[data-toggle-card]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sid = btn.getAttribute('data-toggle-card');
      if (!sid) return;
      if (assignUi.collapsedCards.has(sid)) assignUi.collapsedCards.delete(sid);
      else assignUi.collapsedCards.add(sid);
      paintSubScadaAssign(pane, ctx);
    });
  });

  pane.querySelectorAll('[data-start-rename-sub]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sid = btn.getAttribute('data-start-rename-sub');
      const sub = subScadas.find((s) => String(s.id) === String(sid));
      if (!sub) return;
      assignUi.renamingSubScadaId = String(sub.id);
      assignUi.renameSubScadaName = sub.name || '';
      paintSubScadaAssign(pane, ctx);
      const inp = pane.querySelector('#assignRenameSubInp');
      inp?.focus();
      inp?.select();
    });
  });

  const renameInp = pane.querySelector('#assignRenameSubInp');
  renameInp?.addEventListener('input', (e) => {
    assignUi.renameSubScadaName = e.target.value;
  });
  renameInp?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && assignUi.renamingSubScadaId) {
      e.preventDefault();
      void performRenameSubScada(assignUi.renamingSubScadaId, renameInp.value, pane, ctx);
    } else if (e.key === 'Escape') {
      assignUi.renamingSubScadaId = null;
      paintSubScadaAssign(pane, ctx);
    }
  });
  pane.querySelectorAll('[data-save-rename-sub]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sid = btn.getAttribute('data-save-rename-sub');
      void performRenameSubScada(sid, renameInp ? renameInp.value : assignUi.renameSubScadaName, pane, ctx);
    });
  });
  pane.querySelectorAll('[data-cancel-rename-sub]').forEach((btn) => {
    btn.addEventListener('click', () => {
      assignUi.renamingSubScadaId = null;
      paintSubScadaAssign(pane, ctx);
    });
  });

  pane.querySelectorAll('[data-delete-sub]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sid = btn.getAttribute('data-delete-sub');
      const sub = subScadas.find((s) => String(s.id) === String(sid));
      if (sub) void performDeleteSubScada(sub, pane, ctx);
    });
  });

  pane.querySelectorAll('[data-unassign-sub]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sid = btn.getAttribute('data-unassign-sub');
      const did = btn.getAttribute('data-unassign-dev');
      void performUnassignDevice(sid, did, pane, ctx);
    });
  });

  pane.querySelectorAll('[data-open-sub-comm]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sid = btn.getAttribute('data-open-sub-comm');
      const sub = subScadas.find((s) => String(s.id) === String(sid));
      if (sub) openScopeView(sub, 'collectors', ctx);
    });
  });

  pane.querySelectorAll('[data-open-sub-fb]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sid = btn.getAttribute('data-open-sub-fb');
      const sub = subScadas.find((s) => String(s.id) === String(sid));
      if (sub) openScopeView(sub, 'feature-builder', ctx, { unlockFeatures: true });
    });
  });

  // Drop zones on Sub-SCADA cards
  pane.querySelectorAll('[data-sub-drop-card]').forEach((card) => {
    const sid = card.getAttribute('data-sub-drop-card');
    card.addEventListener('dragover', (e) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      card.classList.add('tia-tree-drop-active');
    });
    card.addEventListener('dragleave', (e) => {
      if (!card.contains(e.relatedTarget)) {
        card.classList.remove('tia-tree-drop-active');
      }
    });
    card.addEventListener('drop', (e) => {
      e.preventDefault();
      card.classList.remove('tia-tree-drop-active');
      const raw = e.dataTransfer?.getData('application/x-merge-devices') || e.dataTransfer?.getData('text/plain') || '';
      if (!raw || !sid) return;
      try {
        const parsed = JSON.parse(raw);
        if (parsed?.type === 'main-devices' && Array.isArray(parsed.deviceIds) && parsed.deviceIds.length > 0) {
          void performAssignDevices({
            deviceIds: parsed.deviceIds,
            targetSubScadaIds: [sid],
            assignToAll: false,
          }, pane, ctx);
        }
      } catch { /* ignore non-device drag payloads */ }
    });
  });
}

export function renderSubScadaAssign(pane, ctx) {
  if (!pane) return;
  assignUi.lastPane = pane;
  assignUi.lastCtx = ctx;
  void loadHierarchy(pane, ctx);
}
