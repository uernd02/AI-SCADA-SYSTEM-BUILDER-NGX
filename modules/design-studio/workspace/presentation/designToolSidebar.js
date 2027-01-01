// Pure Presentation Layer — Vertical Collapsible Design Tool Sidebar
// Zero API, zero store, zero SCADA business logic. Imports only domain layout constants.

import { STUDIO_SIDEBAR_SECTIONS } from '../domain/studioLayoutState.js';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function normalizeAllowedViews(raw) {
  if (Array.isArray(raw)) {
    const set = new Set(raw.map((v) => String(v)));
    return { '2d': set.has('2d'), '3d': set.has('3d'), split: set.has('split') };
  }
  if (raw && typeof raw === 'object') {
    return {
      '2d': raw['2d'] !== false,
      '3d': raw['3d'] !== false,
      split: raw.split !== false,
    };
  }
  return { '2d': true, '3d': true, split: true };
}

function formatLayerLabel(layer) {
  const name = String(layer?.name || layer?.id || 'Floor').trim() || 'Floor';
  const elev = layer?.elevationM;
  if (elev !== undefined && elev !== null && Number.isFinite(Number(elev))) {
    const num = Number(elev);
    const sign = num > 0 ? '+' : '';
    return `${name} (${sign}${num}m)`;
  }
  return name;
}

/**
 * Pure presentation component for the Design Studio vertical tool accordion.
 * @param {HTMLElement} hostEl
 * @param {object} [ports]
 * @returns {{ sync: (viewModel?: object) => void, setCollapsedSections: (map?: object) => void, dispose: () => void }}
 */
export function createDesignToolSidebar(hostEl, ports = {}) {
  if (!hostEl || typeof hostEl.appendChild !== 'function') {
    return {
      sync() {},
      setCollapsedSections() {},
      dispose() {},
    };
  }

  const callbacks = ports && typeof ports === 'object' ? ports : {};
  const cleanups = [];
  let disposed = false;

  const listen = (target, type, handler, options) => {
    target.addEventListener(type, handler, options);
    cleanups.push(() => target.removeEventListener(type, handler, options));
  };

  // Internal state cache for incremental updates & toggle switches
  const collapsedState = {};
  for (const sec of STUDIO_SIDEBAR_SECTIONS) {
    collapsedState[sec.id] = !sec.defaultOpen;
  }

  let currentSyncOn = true;
  let currentSafeFrameOn = false;
  let lastLayersSignature = '';

  // Root container
  const root = el('div', 'ds-ws-tool-panel');
  root.setAttribute('role', 'region');
  root.setAttribute('aria-label', 'Design Tools');

  // Section element registry
  const sectionRefs = new Map();

  for (const sec of STUDIO_SIDEBAR_SECTIONS) {
    const secEl = el('section', 'ds-ws-sec');
    secEl.dataset.sectionId = sec.id;

    const headBtn = el('button', 'ds-ws-sec-head');
    headBtn.type = 'button';
    headBtn.setAttribute('aria-expanded', sec.defaultOpen ? 'true' : 'false');

    const titleSpan = el('span', 'ds-ws-sec-title', sec.title);
    const chevronSpan = el('span', 'ds-ws-sec-chevron', '▾');
    chevronSpan.setAttribute('aria-hidden', 'true');

    headBtn.append(titleSpan, chevronSpan);

    const bodyEl = el('div', 'ds-ws-sec-body');
    secEl.append(headBtn, bodyEl);
    root.appendChild(secEl);

    sectionRefs.set(sec.id, { secEl, headBtn, chevronSpan, bodyEl });

    listen(headBtn, 'click', () => {
      if (disposed) return;
      // Toggle locally first so uncontrolled usage works immediately;
      // controlled hosts calling setCollapsedSections() inside onToggleSection override cleanly.
      const nextCollapsed = !Boolean(collapsedState[sec.id]);
      collapsedState[sec.id] = nextCollapsed;
      applySectionCollapsed(sec.id, nextCollapsed);
      if (typeof callbacks.onToggleSection === 'function') {
        callbacks.onToggleSection(sec.id);
      }
    });
  }

  function applySectionCollapsed(sectionId, isCollapsed) {
    const ref = sectionRefs.get(sectionId);
    if (!ref) return;
    ref.secEl.classList.toggle('is-collapsed', isCollapsed);
    ref.headBtn.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
    ref.chevronSpan.textContent = isCollapsed ? '▸' : '▾';
  }

  // ==================== HELPER BUILDERS ====================

  function createSegmented(ariaLabel, items, onSelect) {
    const group = el('div', 'ds-ws-seg');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', ariaLabel);

    const buttons = new Map();
    for (const item of items) {
      const btn = el('button', 'ds-ws-seg-btn');
      btn.type = 'button';
      btn.dataset.value = item.value;
      if (item.title) btn.title = item.title;
      btn.setAttribute('aria-pressed', 'false');

      if (item.withDot) {
        const dot = el('span', 'ds-ws-sse-dot');
        dot.setAttribute('aria-hidden', 'true');
        btn.appendChild(dot);
      }
      const labelEl = el('span', 'ds-ws-seg-label', item.label);
      btn.appendChild(labelEl);

      listen(btn, 'click', () => {
        if (disposed || btn.disabled) return;
        onSelect?.(item.value);
      });

      buttons.set(item.value, btn);
      group.appendChild(btn);
    }

    return { group, buttons };
  }

  function createToggleRow(labelText, titleText, onToggle) {
    const row = el('button', 'ds-ws-toggle-row');
    row.type = 'button';
    row.setAttribute('role', 'switch');
    row.setAttribute('aria-checked', 'false');
    if (titleText) row.title = titleText;

    const labelEl = el('span', 'ds-ws-toggle-label', labelText);
    const trackEl = el('span', 'ds-ws-switch');
    trackEl.setAttribute('aria-hidden', 'true');
    const thumbEl = el('span', 'ds-ws-switch-thumb');
    trackEl.appendChild(thumbEl);

    row.append(labelEl, trackEl);

    listen(row, 'click', () => {
      if (disposed || row.disabled) return;
      onToggle?.();
    });

    return {
      row,
      setChecked(flag) {
        const on = Boolean(flag);
        row.classList.toggle('is-checked', on);
        row.setAttribute('aria-checked', on ? 'true' : 'false');
      },
    };
  }

  // ==================== SECTION 1: ZONE & OVERVIEW ====================
  const zonesBody = sectionRefs.get('zones').bodyEl;

  // Main View sub-container
  const zonesMainWrap = el('div', 'ds-ws-stack');

  const mainModeSeg = createSegmented(
    'Main View Presentation Mode',
    [
      { value: 'cards', label: 'Cards', title: 'Zone Card Architecture Overview' },
      { value: 'components', label: 'Components', title: 'Full Component Canvas View' },
    ],
    (mode) => callbacks.onMainViewMode?.(mode)
  );
  mainModeSeg.group.hidden = true;

  const zonesSetupBtn = el('button', 'ds-ws-btn ds-ws-btn-full', 'Zones (0)');
  zonesSetupBtn.type = 'button';
  zonesSetupBtn.title = 'Configure Dynamic Zones (0 = Single Main Canvas, or 1..64 Zones)';
  listen(zonesSetupBtn, 'click', () => {
    if (!disposed) callbacks.onOpenZonesSetup?.();
  });

  zonesMainWrap.append(mainModeSeg.group, zonesSetupBtn);

  // Individual Zone View sub-container
  const zonesDetailWrap = el('div', 'ds-ws-stack');
  zonesDetailWrap.hidden = true;

  const zoneHeadRow = el('div', 'ds-ws-zone-head');
  const zoneBreadcrumbPill = el('span', 'ds-ws-zone-pill', 'Zone');
  const backToMainBtn = el('button', 'ds-ws-btn ds-ws-btn-sm ds-ws-btn-back', '← Main View');
  backToMainBtn.type = 'button';
  backToMainBtn.title = 'Return to Main Plant Overview';
  listen(backToMainBtn, 'click', () => {
    if (!disposed) callbacks.onBackToMain?.();
  });
  zoneHeadRow.append(zoneBreadcrumbPill, backToMainBtn);

  const zoneActionsRow = el('div', 'ds-ws-btn-row');
  const renameZoneBtn = el('button', 'ds-ws-btn ds-ws-btn-sm', 'Rename');
  renameZoneBtn.type = 'button';
  renameZoneBtn.title = 'Rename Active Zone';
  listen(renameZoneBtn, 'click', () => {
    if (!disposed) callbacks.onRenameZone?.();
  });

  const publishZoneBtn = el('button', 'ds-ws-btn ds-ws-btn-sm', 'Publish to Main');
  publishZoneBtn.type = 'button';
  publishZoneBtn.title = 'Publish or Unpublish this Zone on Main View';
  listen(publishZoneBtn, 'click', () => {
    if (!disposed) callbacks.onTogglePublishZone?.();
  });

  zoneActionsRow.append(renameZoneBtn, publishZoneBtn);
  zonesDetailWrap.append(zoneHeadRow, zoneActionsRow);

  zonesBody.append(zonesMainWrap, zonesDetailWrap);

  // ==================== SECTION 2: VIEW & MODE ====================
  const viewBody = sectionRefs.get('view').bodyEl;

  const viewModeSeg = createSegmented(
    'Viewport Layout',
    [
      { value: '2d', label: '2D', title: '2D Schematic Viewport' },
      { value: '3d', label: '3D', title: '3D Digital Twin Viewport' },
      { value: 'split', label: 'Split', title: 'Split 2D + 3D Viewport' },
    ],
    (mode) => callbacks.onViewMode?.(mode)
  );

  // Design Mode dropdown
  const featureModeField = el('div', 'ds-ws-field');
  const featureModeLabel = el('label', 'ds-ws-field-label', 'Design Mode');
  const featureModeSelect = el('select', 'ds-ws-select');
  featureModeSelect.setAttribute('aria-label', 'Design Mode');

  const featureModeOptions = [
    { value: '2d', label: '2D Only' },
    { value: '3d', label: '3D Only' },
    { value: 'both', label: '2D + 3D' },
  ];
  for (const opt of featureModeOptions) {
    const optEl = document.createElement('option');
    optEl.value = opt.value;
    optEl.textContent = opt.label;
    featureModeSelect.appendChild(optEl);
  }
  featureModeSelect.value = 'both';

  listen(featureModeSelect, 'change', () => {
    if (!disposed) callbacks.onFeatureMode?.(featureModeSelect.value);
  });
  featureModeField.append(featureModeLabel, featureModeSelect);

  // Sync 2D <-> 3D toggle switch
  const syncToggle = createToggleRow(
    'Sync 2D↔3D',
    'Auto-Synchronize 2D and 3D Component Placement',
    () => {
      callbacks.onToggleSync?.(!currentSyncOn);
    }
  );
  syncToggle.setChecked(true);

  // Edit | Live Monitor segmented control
  const studioModeSeg = createSegmented(
    'Studio Mode',
    [
      { value: 'edit', label: 'Edit', title: 'Engineering Edit Mode' },
      { value: 'live', label: 'Live Monitor', title: 'Live Telemetry Monitor', withDot: true },
    ],
    (mode) => callbacks.onStudioMode?.(mode)
  );
  const liveSseDot = studioModeSeg.buttons.get('live').querySelector('.ds-ws-sse-dot');

  // Compact Live Popup button
  const livePopupBtn = el('button', 'ds-ws-btn ds-ws-btn-sm ds-ws-btn-full', 'Live Popup');
  livePopupBtn.type = 'button';
  livePopupBtn.disabled = true;
  livePopupBtn.title = 'Open Floating Live Faceplate Popup for Selected Component';
  listen(livePopupBtn, 'click', () => {
    if (!disposed && !livePopupBtn.disabled) callbacks.onOpenLivePopup?.();
  });

  viewBody.append(
    viewModeSeg.group,
    featureModeField,
    syncToggle.row,
    studioModeSeg.group,
    livePopupBtn
  );

  // ==================== SECTION 3: CLIENT VIEWPORT ====================
  const viewportBody = sectionRefs.get('viewport').bodyEl;

  const displayRatioBtn = el('button', 'ds-ws-btn ds-ws-ratio-btn');
  displayRatioBtn.type = 'button';
  displayRatioBtn.title = 'Configure Target HMI Screen Resolution, Aspect Ratio & Safe-Frame';

  const ratioValueSpan = el('span', 'ds-ws-ratio-val', '16:9 · 1920×1080');
  const ratioEditHint = el('span', 'ds-ws-ratio-hint', '⚙');
  ratioEditHint.setAttribute('aria-hidden', 'true');
  displayRatioBtn.append(ratioValueSpan, ratioEditHint);

  listen(displayRatioBtn, 'click', () => {
    if (!disposed) callbacks.onOpenDisplayRatio?.();
  });

  const safeFrameToggle = createToggleRow(
    'Client Safe-Frame',
    'Overlay Target Client Viewport Safe-Frame Guide',
    () => {
      callbacks.onToggleSafeFrame?.(!currentSafeFrameOn);
    }
  );

  const isaProfileSeg = createSegmented(
    'Visual Color Profile',
    [
      { value: 'isa101_high_perf', label: 'ISA-101', title: 'ISA-101 High-Performance Grayscale HMI' },
      { value: 'industrial_color', label: 'Color', title: 'Industrial Color Process Graphics' },
    ],
    (profile) => callbacks.onIsaProfile?.(profile)
  );

  viewportBody.append(displayRatioBtn, safeFrameToggle.row, isaProfileSeg.group);

  // ==================== SECTION 4: SCOPE & FLOORS ====================
  const scopeBody = sectionRefs.get('scope').bodyEl;

  const floorField = el('div', 'ds-ws-field');
  const floorLabel = el('label', 'ds-ws-field-label', 'ISA-95 Floor / Layer');
  const floorSelect = el('select', 'ds-ws-select');
  floorSelect.setAttribute('aria-label', 'ISA-95 Floor or Layer Filter');

  const allFloorsOpt = document.createElement('option');
  allFloorsOpt.value = 'all';
  allFloorsOpt.textContent = 'All Floors';
  floorSelect.appendChild(allFloorsOpt);

  listen(floorSelect, 'change', () => {
    if (!disposed) callbacks.onFloorFilter?.(floorSelect.value);
  });
  floorField.append(floorLabel, floorSelect);

  const floorZoneNote = el(
    'div',
    'ds-ws-muted-note',
    'Scoped to active zone. Return to Main View to filter all plant floors.'
  );
  floorZoneNote.hidden = true;

  scopeBody.append(floorField, floorZoneNote);

  // ==================== SECTION 5: BUILD & TEMPLATES ====================
  const buildBody = sectionRefs.get('build').bodyEl;

  const tplRow = el('div', 'ds-ws-btn-row');
  const templatesBtn = el('button', 'ds-ws-btn ds-ws-btn-sm', 'Templates');
  templatesBtn.type = 'button';
  templatesBtn.title = 'Browse & Load Reusable Editable Plant Templates';
  listen(templatesBtn, 'click', () => {
    if (!disposed) callbacks.onOpenTemplates?.();
  });

  const saveTemplateBtn = el('button', 'ds-ws-btn ds-ws-btn-sm', 'Save Template');
  saveTemplateBtn.type = 'button';
  saveTemplateBtn.title = 'Save Current Plant Scene as a Reusable Template';
  listen(saveTemplateBtn, 'click', () => {
    if (!disposed) callbacks.onOpenSaveTemplate?.();
  });
  tplRow.append(templatesBtn, saveTemplateBtn);

  const autoBuildBtn = el('button', 'ds-ws-btn ds-ws-btn-primary ds-ws-btn-full', '✦ AI Auto-Build Plant');
  autoBuildBtn.type = 'button';
  autoBuildBtn.title = 'Generate Full 2D+3D Plant from Project Devices & Reference Topology';
  listen(autoBuildBtn, 'click', () => {
    if (!disposed) callbacks.onOpenAutoBuild?.();
  });

  buildBody.append(tplRow, autoBuildBtn);

  // ==================== SECTION 6: QUALITY & REVISIONS ====================
  const qualityBody = sectionRefs.get('quality').bodyEl;

  const qualityRow = el('div', 'ds-ws-btn-row');
  const validateBtn = el('button', 'ds-ws-btn ds-ws-btn-sm', 'Validate');
  validateBtn.type = 'button';
  validateBtn.title = 'Validate Scene Nodes, Edges & Tag Bindings';
  listen(validateBtn, 'click', () => {
    if (!disposed) callbacks.onValidate?.();
  });

  const saveRevBtn = el('button', 'ds-ws-btn ds-ws-btn-sm', 'Save Rev');
  saveRevBtn.type = 'button';
  saveRevBtn.title = 'Save Immutable Revision Snapshot';
  listen(saveRevBtn, 'click', () => {
    if (!disposed) callbacks.onSaveRevision?.();
  });

  qualityRow.append(validateBtn, saveRevBtn);
  qualityBody.appendChild(qualityRow);

  // Mount root into hostEl
  hostEl.appendChild(root);

  // ==================== INCREMENTAL SYNC HELPERS ====================

  function reconcileFloorOptions(layers, activeLayerId) {
    const safeLayers = Array.isArray(layers) ? layers : [];
    const normalized = safeLayers
      .filter((l) => l && l.id !== undefined && l.id !== null)
      .map((l) => ({
        id: String(l.id),
        label: formatLayerLabel(l),
      }));

    const sig = normalized.map((item) => `${item.id}\u001f${item.label}`).join('\u001e');
    if (sig !== lastLayersSignature) {
      lastLayersSignature = sig;
      const desired = [{ id: 'all', label: 'All Floors' }, ...normalized];

      // Update existing <option> nodes in place to avoid breaking select focus/open menu
      for (let i = 0; i < desired.length; i += 1) {
        let optEl = floorSelect.options[i];
        if (!optEl) {
          optEl = document.createElement('option');
          floorSelect.appendChild(optEl);
        }
        if (optEl.value !== desired[i].id) optEl.value = desired[i].id;
        if (optEl.textContent !== desired[i].label) optEl.textContent = desired[i].label;
      }
      while (floorSelect.options.length > desired.length) {
        floorSelect.remove(floorSelect.options.length - 1);
      }
    }

    const nextActive = String(activeLayerId || 'all');
    const hasMatch = Array.from(floorSelect.options).some((o) => o.value === nextActive);
    const resolvedVal = hasMatch ? nextActive : 'all';
    if (floorSelect.value !== resolvedVal) {
      floorSelect.value = resolvedVal;
    }
  }

  // ==================== PUBLIC HANDLE ====================

  function setCollapsedSections(map) {
    if (disposed || !map || typeof map !== 'object') return;
    for (const sec of STUDIO_SIDEBAR_SECTIONS) {
      if (Object.prototype.hasOwnProperty.call(map, sec.id)) {
        const nextCollapsed = Boolean(map[sec.id]);
        collapsedState[sec.id] = nextCollapsed;
        applySectionCollapsed(sec.id, nextCollapsed);
      }
    }
  }

  function sync(viewModel = {}) {
    if (disposed) return;
    const vm = viewModel && typeof viewModel === 'object' ? viewModel : {};

    if (vm.collapsedSections && typeof vm.collapsedSections === 'object') {
      setCollapsedSections(vm.collapsedSections);
    }

    // 1. Zones & Overview
    const isMainView = vm.isMainView !== false;
    const isCardsView = Boolean(vm.isCardsView);
    const studioMode = vm.studioMode === 'live' ? 'live' : 'edit';
    const isLive = studioMode === 'live';
    const zoneCount = Math.max(0, Math.round(Number(vm.zoneCount) || 0));
    const mainViewMode = vm.mainViewMode === 'components' ? 'components' : 'cards';
    const activeZoneName = String(vm.activeZoneName || vm.zoneName || 'Zone').trim() || 'Zone';
    const isZonePublished = Boolean(vm.isZonePublished ?? vm.publishedToMain);

    zonesMainWrap.hidden = !isMainView;
    zonesDetailWrap.hidden = isMainView;

    mainModeSeg.group.hidden = zoneCount <= 0;
    for (const [val, btn] of mainModeSeg.buttons) {
      const active = val === mainViewMode;
      btn.classList.toggle('is-active', active);
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }

    const zonesText = `Zones (${zoneCount})`;
    if (zonesSetupBtn.textContent !== zonesText) {
      zonesSetupBtn.textContent = zonesText;
    }
    zonesSetupBtn.disabled = isLive;

    if (zoneBreadcrumbPill.textContent !== activeZoneName) {
      zoneBreadcrumbPill.textContent = activeZoneName;
      zoneBreadcrumbPill.title = activeZoneName;
    }
    renameZoneBtn.disabled = isLive;

    const publishLabel = isZonePublished ? '✓ Published' : 'Publish to Main';
    if (publishZoneBtn.textContent !== publishLabel) {
      publishZoneBtn.textContent = publishLabel;
    }
    publishZoneBtn.disabled = isLive;
    publishZoneBtn.classList.toggle('ds-ws-btn-ok', isZonePublished);
    publishZoneBtn.setAttribute('aria-pressed', isZonePublished ? 'true' : 'false');

    // 2. View & Mode
    const allowedViews = normalizeAllowedViews(vm.allowedViews);
    const activeViewMode = String(vm.viewMode || 'split');
    for (const [mode, btn] of viewModeSeg.buttons) {
      const allowed = Boolean(allowedViews[mode]);
      const active = mode === activeViewMode;
      btn.disabled = !allowed;
      btn.classList.toggle('is-disabled', !allowed);
      btn.classList.toggle('is-active', active);
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }

    const featureMode = ['2d', '3d', 'both'].includes(vm.featureMode) ? vm.featureMode : 'both';
    if (featureModeSelect.value !== featureMode) {
      featureModeSelect.value = featureMode;
    }
    const featureDisabled = Boolean(vm.featureModeDisabled) || isLive;
    if (featureModeSelect.disabled !== featureDisabled) {
      featureModeSelect.disabled = featureDisabled;
    }

    currentSyncOn = vm.autoSync !== undefined
      ? Boolean(vm.autoSync)
      : (vm.syncEnabled !== undefined ? Boolean(vm.syncEnabled) : true);
    syncToggle.setChecked(currentSyncOn);
    syncToggle.row.disabled = isLive;

    const sseStatus = String(vm.sseStatus || '');
    for (const [mode, btn] of studioModeSeg.buttons) {
      const active = mode === studioMode;
      btn.classList.toggle('is-active', active);
      btn.classList.toggle('active', active);
      btn.classList.toggle('is-live-on', active && mode === 'live');
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    if (liveSseDot) {
      liveSseDot.classList.toggle('connected', sseStatus === 'connected');
      liveSseDot.classList.toggle('connecting', sseStatus === 'connecting');
      liveSseDot.classList.toggle('error', sseStatus === 'error');
    }

    const hasSelectedNode = Boolean(vm.hasSelectedNode);
    if (livePopupBtn.disabled !== !hasSelectedNode) {
      livePopupBtn.disabled = !hasSelectedNode;
    }

    // 3. Client Viewport
    const ratioLabel = String(vm.displayRatioLabel || '16:9 · 1920×1080').trim() || '16:9 · 1920×1080';
    if (ratioValueSpan.textContent !== ratioLabel) {
      ratioValueSpan.textContent = ratioLabel;
    }
    displayRatioBtn.disabled = isLive;

    currentSafeFrameOn = Boolean(vm.safeFrameVisible ?? vm.showSafeFrame);
    safeFrameToggle.setChecked(currentSafeFrameOn);
    safeFrameToggle.row.disabled = isLive;
    displayRatioBtn.classList.toggle('is-active', currentSafeFrameOn);

    const isaProfile = vm.isaProfile === 'industrial_color' ? 'industrial_color' : 'isa101_high_perf';
    for (const [prof, btn] of isaProfileSeg.buttons) {
      const active = prof === isaProfile;
      btn.disabled = isLive;
      btn.classList.toggle('is-disabled', isLive);
      btn.classList.toggle('is-active', active);
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }

    // 4. Scope & Floors
    const showFloorPicker = isMainView && !isCardsView;
    floorField.hidden = !showFloorPicker;
    floorZoneNote.hidden = showFloorPicker;
    if (showFloorPicker) {
      reconcileFloorOptions(vm.layers, vm.activeLayerId);
    } else {
      const noteText = !isMainView
        ? `Scoped to zone "${activeZoneName}". Return to Main View to filter floors.`
        : 'Floor filter applies in Full Component Canvas mode.';
      if (floorZoneNote.textContent !== noteText) {
        floorZoneNote.textContent = noteText;
      }
    }

    // 5. Build & Templates + Quality & Revisions (Lock authoring actions in Live Monitor)
    templatesBtn.disabled = isLive;
    saveTemplateBtn.disabled = isLive;
    autoBuildBtn.disabled = isLive;
    saveRevBtn.disabled = isLive;

    // 5. Quality & Revisions
    const vStatus = vm.validationStatus === 'valid' || vm.validationStatus === 'invalid'
      ? vm.validationStatus
      : null;
    validateBtn.classList.toggle('ds-ws-btn-ok', vStatus === 'valid');
    validateBtn.classList.toggle('ds-ws-btn-danger', vStatus === 'invalid');

    const vLabel = vStatus === 'valid'
      ? '✓ Valid'
      : (vStatus === 'invalid' ? '! Issues' : 'Validate');
    if (validateBtn.textContent !== vLabel) {
      validateBtn.textContent = vLabel;
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      try {
        fn();
      } catch {
        // Ignore cleanup errors during teardown
      }
    }
    sectionRefs.clear();
    root.remove();
  }

  return {
    sync,
    setCollapsedSections,
    dispose,
  };
}
