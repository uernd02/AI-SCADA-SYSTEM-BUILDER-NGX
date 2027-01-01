// Left Dock: Component Library Browser + "+ Import Component" Modal (GLB / SVG + UDT Contracts)
// Queries /api/component-library/search & /categories, supports drag-and-drop onto 2D/3D canvas,
// Safe Delete with clear 409 COMPONENT_IN_USE feedback, and full asset upload inspection.

import { resolveAssetUrl } from './api.js';
import { escHtml, sync2dTo3d } from './store.js';

const MAX_GLB_BYTES = 25 * 1024 * 1024; // 25 MiB
const MAX_SVG_BYTES = 2 * 1024 * 1024;  // 2 MiB
const ULTRA_LIGHT_GLB_THRESHOLD_BYTES = 220 * 1024; // <= 220 KB (matches 150-200 KB target budget)

function formatBytesToKb(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '';
  const kb = n / 1024;
  return kb < 10 ? `${kb.toFixed(1)} KB` : `${Math.round(kb)} KB`;
}

function formatMiB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error(`Failed to read file "${file?.name || ''}".`));
    reader.readAsDataURL(file);
  });
}

const DEFAULT_CONTRACT_PRESETS = [
  { role: 'run_status', label: 'Running Status', dataType: 'boolean', unit: '', access: 'read' },
  { role: 'fault_alarm', label: 'Fault / Trip Alarm', dataType: 'boolean', unit: '', access: 'read' },
];

export function createLibraryPanel(container, store, api, actions, { toast }) {
  let disposed = false;
  let activeCategory = '';
  let searchQuery = '';
  let searchTimer = null;
  let filteredComponents = [];
  let activeModalBackdrop = null;

  container.innerHTML = `
    <div class="ds-dock-head">
      <span class="ds-dock-title">Component Library</span>
      <button type="button" class="ds-btn primary xs" id="dsImportCompBtn">+ Import</button>
    </div>
    <div class="ds-lib-search-row">
      <input type="search" class="ds-input sm" id="dsLibSearchInput" placeholder="Search pumps, valves, tanks, GLB…" />
      <div class="ds-cat-chips" id="dsLibCatChips"></div>
    </div>
    <div class="ds-dock-scroll">
      <div class="ds-lib-grid" id="dsLibGrid"></div>
    </div>
  `;

  const searchInput = container.querySelector('#dsLibSearchInput');
  const catChipsEl = container.querySelector('#dsLibCatChips');
  const gridEl = container.querySelector('#dsLibGrid');
  const importBtn = container.querySelector('#dsImportCompBtn');

  function renderCategories() {
    const cats = store.state.categories || [];
    const html = [
      `<button type="button" class="ds-chip${activeCategory === '' ? ' active' : ''}" data-cat="">All</button>`,
      ...cats.map(
        (c) =>
          `<button type="button" class="ds-chip${activeCategory === c.slug ? ' active' : ''}" data-cat="${escHtml(c.slug)}" title="${escHtml(c.description || c.name)}">${escHtml(c.name)}</button>`
      ),
    ].join('');
    catChipsEl.innerHTML = html;
  }

  const V6_FAMILY_ORDER = [
    'meter', 'valve', 'transmitter', 'cabinet', 'filter', 'pump', 'tank', 'switchgear',
    'crane', 'hoist', 'drive', 'conveyor', 'camera', 'robot', 'transformer', 'feeder',
    'mill', 'separator', 'fan', 'filler', 'mixer', 'heater', 'boiler', 'roller',
    'dryer', 'ahu', 'room', 'chiller', 'generator', 'battery', 'inverter', 'solar', 'compressor',
  ];
  const V6_FAMILY_RANK = new Map(V6_FAMILY_ORDER.map((k, i) => [k, i]));

  function sortComponentsV2Order(list) {
    return [...list].sort((a, b) => {
      const av6 = a?.metadata?.v6;
      const bv6 = b?.metadata?.v6;
      if (av6 && bv6) {
        const ra = V6_FAMILY_RANK.has(av6.kind) ? V6_FAMILY_RANK.get(av6.kind) : 999;
        const rb = V6_FAMILY_RANK.has(bv6.kind) ? V6_FAMILY_RANK.get(bv6.kind) : 999;
        if (ra !== rb) return ra - rb;
        return (Number(av6.variant) || 0) - (Number(bv6.variant) || 0);
      }
      if (av6 && !bv6) return -1;
      if (!av6 && bv6) return 1;
      return String(a?.name || '').localeCompare(String(b?.name || ''));
    });
  }

  function renderGrid(list) {
    const rawList = Array.isArray(list) ? list : store.state.components || [];
    filteredComponents = searchQuery ? rawList : sortComponentsV2Order(rawList);
    if (filteredComponents.length === 0) {
      gridEl.innerHTML = `<div class="ds-muted-note" style="padding:12px 4px;text-align:center;">No components match your filter. Click <strong>+ Import</strong> to add custom GLB/SVG symbols.</div>`;
      return;
    }

    const isLive = store.state.studioMode === 'live';
    gridEl.innerHTML = filteredComponents
      .map((c) => {
        const isV6 = Boolean(c.metadata?.v6 || String(c.slug || c.id || '').startsWith('v6-'));
        const thumbUrl = resolveAssetUrl(c.assets?.thumb || c.assets?.['2d']);
        const thumbHtml = thumbUrl
          ? `<img src="${escHtml(thumbUrl)}" alt="${escHtml(c.name)}" draggable="false" loading="lazy" />`
          : `<span class="ds-badge">${escHtml((c.isaRole || 'EQ').slice(0, 4))}</span>`;
        const glbBytes = Number(c.assets?.['3d']?.bytes || 0);
        const glbKbLabel = formatBytesToKb(glbBytes);
        const isUltraLight = c.has3d && glbBytes > 0 && glbBytes <= ULTRA_LIGHT_GLB_THRESHOLD_BYTES;
        const dimBadges = isV6
          ? `${c.has2d ? '<span class="ds-badge b2d">2D</span>' : ''}<span class="ds-badge b3d" title="Procedural 3D Equipment Twin">3D</span>`
          : c.has2d && c.has3d
            ? '<span class="ds-badge b-pair" title="Synchronized 2D SVG + 3D GLB Pair">2D+3D</span>'
            : `${c.has2d ? '<span class="ds-badge b2d">2D</span>' : ''}${c.has3d ? '<span class="ds-badge b3d">3D</span>' : ''}`;
        return `
          <div class="ds-comp-card" draggable="${isLive ? 'false' : 'true'}" data-comp-id="${escHtml(c.id)}" title="Drag onto 2D or 3D canvas to place">
            <div class="ds-comp-thumb">${thumbHtml}</div>
            <div class="ds-comp-meta">
              <div class="ds-comp-name">${escHtml(c.name)}</div>
              <div class="ds-comp-sub">
                ${dimBadges}
                ${glbKbLabel ? `<span class="ds-badge b-size" title="3D GLB binary size">${escHtml(glbKbLabel)}</span>` : ''}
                ${isUltraLight ? '<span class="ds-badge b-ultra" title="Ultra-lightweight WebGL asset (&le;220 KB)">ULTRA-LIGHT</span>' : ''}
                <span>${escHtml(c.isaRole || c.categorySlug || 'generic')}</span>
              </div>
              <div class="ds-comp-actions">
                <button type="button" class="ds-btn xs" data-place-comp="${escHtml(c.id)}" ${isLive ? 'disabled' : ''}>+ Place</button>
                <button type="button" class="ds-btn xs danger" data-del-comp="${escHtml(c.id)}" ${isLive ? 'disabled' : ''} title="Safe Delete Component">Del</button>
              </div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  async function runSearch() {
    try {
      const res = await api.componentLibrary.search({
        q: searchQuery,
        category: activeCategory,
        limit: 500,
      });
      if (disposed) return;
      const items = res.components || res.items || [];
      // Merge into global catalog cache so canvas always resolves every component
      for (const item of items) {
        store.state.componentsById.set(item.id, item);
        if (item.slug) store.state.componentsById.set(item.slug, item);
      }
      renderGrid(items);
    } catch (err) {
      toast?.(`Component search failed: ${err.message}`);
    }
  }

  async function handleSafeDelete(compId) {
    const comp = store.getComponent(compId);
    if (!comp) return;
    if (!window.confirm(`Delete component "${comp.name}" from the library?`)) return;
    try {
      await api.componentLibrary.deleteComponent(comp.id, { force: false });
      store.removeComponentFromCatalog(comp.id);
      toast?.(`Deleted component "${comp.name}".`);
      await runSearch();
    } catch (err) {
      if (err.status === 409 || err.code === 'COMPONENT_IN_USE') {
        const refCount = Array.isArray(err.references) ? err.references.length : 1;
        toast?.(`Cannot delete "${comp.name}": currently referenced by ${refCount} scene node(s). Remove it from scenes first.`);
      } else {
        toast?.(`Delete failed: ${err.message}`);
      }
    }
  }

  function quickPlaceComponent(compId) {
    if (store.state.studioMode === 'live') {
      toast?.('Switch to Edit mode to place components.');
      return;
    }
    const comp = store.getComponent(compId);
    // Respect active zone's layer first so "+ Place" inside Zone N places assets directly into Zone N
    const activeZone = store.getActiveZone?.() || null;
    const targetLayerId = activeZone?.layerId
      || (store.state.activeLayerId !== 'all' ? store.state.activeLayerId : null);
    const activeLayer = store.getLayer(targetLayerId);
    const existingCount = activeZone
      ? (store.getZoneNodes?.(activeZone.zoneId)?.length || 0)
      : (store.state.scene?.nodes?.length || 0);
    const w = Number(comp?.defaultWidth) || 120;
    const h = Number(comp?.defaultHeight) || 90;
    const col = existingCount % 4;
    const row = Math.floor(existingCount / 4);
    const pos2d = {
      x: 100 + col * 200,
      y: 100 + row * 160,
      width: w,
      height: h,
      rotation: 0,
    };
    const transform3d = sync2dTo3d(pos2d, null, activeLayer?.elevationM ?? 0, comp);
    actions.addNode({
      componentId: comp?.id || compId,
      layerId: activeLayer?.id || targetLayerId || null,
      label: comp?.name || 'Equipment',
      pos2d,
      transform3d,
    });
  }

  // ==================== "+ IMPORT COMPONENT" MODAL ====================
  function openImportModal() {
    closeImportModal();
    const cats = store.state.categories || [];
    let contracts = DEFAULT_CONTRACT_PRESETS.map((c) => ({ ...c }));
    let createdComponent = null;

    const backdrop = document.createElement('div');
    backdrop.className = 'ds-modal-backdrop';
    backdrop.innerHTML = `
      <div class="ds-modal" role="dialog" aria-modal="true" aria-label="Import Custom Component">
        <div class="ds-modal-head">
          <div class="ds-modal-title">
            <span class="ds-badge b3d">GLB / SVG</span>
            <span>Import Industrial Component</span>
          </div>
          <button type="button" class="ds-btn xs" id="dsImpCloseBtn">Close</button>
        </div>
        <div class="ds-modal-body">
          <div id="dsImpMsg"></div>
          <div class="ds-grid-2">
            <div class="ds-field">
              <label class="ds-label">Component Name *</label>
              <input type="text" class="ds-input" id="dsImpName" placeholder="e.g. High-Pressure Booster Pump" />
            </div>
            <div class="ds-field">
              <label class="ds-label">Category</label>
              <select class="ds-select" id="dsImpCategory">
                ${cats.map((c) => `<option value="${escHtml(c.slug)}">${escHtml(c.name)}</option>`).join('') || '<option value="rotating-equipment">Rotating Equipment</option>'}
              </select>
            </div>
          </div>
          <div class="ds-grid-3">
            <div class="ds-field">
              <label class="ds-label">ISA Role</label>
              <input type="text" class="ds-input" id="dsImpIsaRole" value="pump" placeholder="pump, vessel, valve…" />
            </div>
            <div class="ds-field">
              <label class="ds-label">Manufacturer</label>
              <input type="text" class="ds-input" id="dsImpMfg" placeholder="Siemens / Grundfos" />
            </div>
            <div class="ds-field">
              <label class="ds-label">Model Number</label>
              <input type="text" class="ds-input" id="dsImpModel" placeholder="CR-32-4" />
            </div>
          </div>
          <div class="ds-field">
            <label class="ds-label">Description &amp; Search Keywords (comma-separated)</label>
            <input type="text" class="ds-input" id="dsImpKeywords" placeholder="booster, centrifugal, feedwater, fluid" />
          </div>

          <div class="ds-section">
            <div class="ds-section-title"><span>Upload Assets (Auto-Extracts PART_* &amp; PORT_*)</span></div>
            <div class="ds-grid-2">
              <div class="ds-field">
                <label class="ds-label">3D Model (.glb up to 25MB)</label>
                <input type="file" class="ds-input sm" id="dsImpGlbFile" accept=".glb,model/gltf-binary" />
              </div>
              <div class="ds-field">
                <label class="ds-label">2D Symbol (.svg up to 2MB)</label>
                <input type="file" class="ds-input sm" id="dsImpSvgFile" accept=".svg,image/svg+xml" />
              </div>
            </div>
            <div id="dsImpExtracted" class="ds-muted-note" style="margin-top:6px;">
              Upload a .glb or .svg file and click <strong>Create &amp; Upload</strong> to inspect extracted PART_* / PORT_* nodes.
            </div>
          </div>

          <div class="ds-section">
            <div class="ds-section-title">
              <span>Tag Contracts (UDT Roles for Auto-Bind)</span>
              <button type="button" class="ds-btn xs" id="dsImpAddContractBtn">+ Add Role</button>
            </div>
            <div id="dsImpContractsList"></div>
          </div>
        </div>
        <div class="ds-modal-foot">
          <button type="button" class="ds-btn" id="dsImpCancelBtn">Cancel</button>
          <button type="button" class="ds-btn primary" id="dsImpSubmitBtn">Create &amp; Upload Component</button>
        </div>
      </div>
    `;

    const msgEl = backdrop.querySelector('#dsImpMsg');
    const extractedEl = backdrop.querySelector('#dsImpExtracted');
    const contractsListEl = backdrop.querySelector('#dsImpContractsList');
    const submitBtn = backdrop.querySelector('#dsImpSubmitBtn');
    const glbInput = backdrop.querySelector('#dsImpGlbFile');
    const svgInput = backdrop.querySelector('#dsImpSvgFile');

    function validateSelectedFiles(glbFile, svgFile) {
      if (glbFile && glbFile.size > MAX_GLB_BYTES) {
        return `3D GLB file "${glbFile.name}" (${formatMiB(glbFile.size)}) exceeds the 25 MiB maximum upload limit.`;
      }
      if (svgFile && svgFile.size > MAX_SVG_BYTES) {
        return `2D SVG file "${svgFile.name}" (${formatMiB(svgFile.size)}) exceeds the 2 MiB maximum upload limit.`;
      }
      return '';
    }

    glbInput?.addEventListener('change', () => {
      const f = glbInput.files?.[0];
      if (f && f.size > MAX_GLB_BYTES) {
        const errText = validateSelectedFiles(f, null);
        msgEl.innerHTML = `<div class="ds-inline-error">${escHtml(errText)}</div>`;
        glbInput.value = '';
      } else {
        msgEl.innerHTML = '';
      }
    });

    svgInput?.addEventListener('change', () => {
      const f = svgInput.files?.[0];
      if (f && f.size > MAX_SVG_BYTES) {
        const errText = validateSelectedFiles(null, f);
        msgEl.innerHTML = `<div class="ds-inline-error">${escHtml(errText)}</div>`;
        svgInput.value = '';
      } else {
        msgEl.innerHTML = '';
      }
    });

    function renderContractsEditor() {
      contractsListEl.innerHTML = contracts
        .map(
          (c, i) => `
          <div class="ds-grid-3" style="margin-bottom:5px;align-items:center;" data-c-idx="${i}">
            <input type="text" class="ds-input sm" data-c-field="role" value="${escHtml(c.role)}" placeholder="role (e.g. speed_rpm)" />
            <select class="ds-select sm" data-c-field="dataType">
              ${['boolean', 'float', 'integer', 'number', 'string'].map((t) => `<option value="${t}"${c.dataType === t ? ' selected' : ''}>${t}</option>`).join('')}
            </select>
            <div style="display:flex;gap:4px;">
              <select class="ds-select sm" data-c-field="access" style="flex:1;">
                ${['read', 'read-write', 'write'].map((a) => `<option value="${a}"${c.access === a ? ' selected' : ''}>${a}</option>`).join('')}
              </select>
              <button type="button" class="ds-btn xs danger" data-c-del="${i}">×</button>
            </div>
          </div>
        `
        )
        .join('');
    }

    contractsListEl.addEventListener('input', (ev) => {
      const row = ev.target.closest('[data-c-idx]');
      if (!row) return;
      const idx = Number(row.dataset.cIdx);
      const field = ev.target.dataset.cField;
      if (contracts[idx] && field) contracts[idx][field] = ev.target.value;
    });
    contractsListEl.addEventListener('change', (ev) => {
      const row = ev.target.closest('[data-c-idx]');
      if (!row) return;
      const idx = Number(row.dataset.cIdx);
      const field = ev.target.dataset.cField;
      if (contracts[idx] && field) contracts[idx][field] = ev.target.value;
    });
    contractsListEl.addEventListener('click', (ev) => {
      const del = ev.target.closest('[data-c-del]');
      if (!del) return;
      contracts.splice(Number(del.dataset.cDel), 1);
      renderContractsEditor();
    });

    backdrop.querySelector('#dsImpAddContractBtn').addEventListener('click', () => {
      contracts.push({ role: 'speed_rpm', label: 'Speed RPM', dataType: 'float', unit: 'RPM', access: 'read' });
      renderContractsEditor();
    });

    submitBtn.addEventListener('click', async () => {
      const name = backdrop.querySelector('#dsImpName').value.trim();
      if (!name) {
        msgEl.innerHTML = `<div class="ds-inline-error">Component Name is required.</div>`;
        return;
      }

      const cleanContracts = contracts
        .filter((c) => c.role && c.role.trim())
        .map((c) => ({
          role: c.role.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_'),
          label: c.label || c.role.trim(),
          dataType: c.dataType || 'float',
          unit: c.unit || '',
          access: c.access || 'read',
        }));

      const glbFile = glbInput?.files?.[0] || null;
      const svgFile = svgInput?.files?.[0] || null;
      const fileLimitErr = validateSelectedFiles(glbFile, svgFile);
      if (fileLimitErr) {
        msgEl.innerHTML = `<div class="ds-inline-error">${escHtml(fileLimitErr)}</div>`;
        return;
      }

      submitBtn.disabled = true;
      submitBtn.textContent = 'Saving…';
      msgEl.innerHTML = '';

      try {
        if (!createdComponent) {
          const createRes = await api.componentLibrary.createComponent({
            name,
            categorySlug: backdrop.querySelector('#dsImpCategory').value,
            isaRole: backdrop.querySelector('#dsImpIsaRole').value.trim() || 'generic',
            manufacturer: backdrop.querySelector('#dsImpMfg').value.trim(),
            modelNumber: backdrop.querySelector('#dsImpModel').value.trim(),
            keywords: backdrop.querySelector('#dsImpKeywords').value.trim(),
            tagContracts: cleanContracts,
          });
          createdComponent = createRes.component;
        } else {
          const updRes = await api.componentLibrary.updateComponent(createdComponent.id, {
            name,
            tagContracts: cleanContracts,
          });
          createdComponent = updRes.component;
        }

        const extractedParts = [];
        const extractedPorts = [];

        if (glbFile) {
          const contentBase64 = await fileToBase64(glbFile);
          const up3d = await api.componentLibrary.uploadAsset(createdComponent.id, {
            kind: '3d',
            filename: glbFile.name,
            contentBase64,
            autoExtract: true,
          });
          createdComponent = up3d.component;
          extractedParts.push(...(up3d.extracted?.parts || []));
          extractedPorts.push(...(up3d.extracted?.ports || []));
        }

        if (svgFile) {
          const contentBase64 = await fileToBase64(svgFile);
          const up2d = await api.componentLibrary.uploadAsset(createdComponent.id, {
            kind: '2d',
            filename: svgFile.name,
            contentBase64,
            autoExtract: true,
          });
          createdComponent = up2d.component;
          extractedParts.push(...(up2d.extracted?.parts || []));
          extractedPorts.push(...(up2d.extracted?.ports || []));
        }

        store.upsertComponentInCatalog(createdComponent);
        const partsSummary = (createdComponent.parts || []).map((p) => p.partKey || p.targetNode).join(', ') || 'none';
        const portsSummary = (createdComponent.ports || []).map((p) => p.portKey).join(', ') || 'none';
        extractedEl.innerHTML = `
          <div class="ds-inline-ok">
            <strong>Imported "${escHtml(createdComponent.name)}"</strong><br/>
            Extracted Parts: <code>${escHtml(partsSummary)}</code> · Extracted Ports: <code>${escHtml(portsSummary)}</code>
          </div>
        `;
        submitBtn.textContent = 'Update Contracts & Assets';
        submitBtn.disabled = false;
        toast?.(`Component "${createdComponent.name}" added to library.`);
        await runSearch();
      } catch (err) {
        msgEl.innerHTML = `<div class="ds-inline-error">${escHtml(err.message)}</div>`;
        submitBtn.disabled = false;
        submitBtn.textContent = createdComponent ? 'Update Contracts & Assets' : 'Create & Upload Component';
      }
    });

    backdrop.querySelector('#dsImpCloseBtn').addEventListener('click', closeImportModal);
    backdrop.querySelector('#dsImpCancelBtn').addEventListener('click', closeImportModal);
    backdrop.addEventListener('click', (ev) => {
      if (ev.target === backdrop) closeImportModal();
    });

    renderContractsEditor();
    document.body.appendChild(backdrop);
    activeModalBackdrop = backdrop;
  }

  function closeImportModal() {
    if (activeModalBackdrop) {
      activeModalBackdrop.remove();
      activeModalBackdrop = null;
    }
  }

  // ==================== EVENTS ====================
  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value.trim();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(runSearch, 180);
  });

  catChipsEl.addEventListener('click', (ev) => {
    const chip = ev.target.closest('[data-cat]');
    if (!chip) return;
    activeCategory = chip.dataset.cat || '';
    renderCategories();
    runSearch();
  });

  gridEl.addEventListener('dragstart', (ev) => {
    const card = ev.target.closest('[data-comp-id]');
    if (!card || store.state.studioMode === 'live') return;
    const compId = card.dataset.compId;
    ev.dataTransfer.setData('application/x-ds-component', compId);
    ev.dataTransfer.setData('text/plain', compId);
    ev.dataTransfer.effectAllowed = 'copy';
  });

  gridEl.addEventListener('click', (ev) => {
    const placeBtn = ev.target.closest('[data-place-comp]');
    if (placeBtn) {
      ev.stopPropagation();
      quickPlaceComponent(placeBtn.dataset.placeComp);
      return;
    }
    const delBtn = ev.target.closest('[data-del-comp]');
    if (delBtn) {
      ev.stopPropagation();
      handleSafeDelete(delBtn.dataset.delComp);
    }
  });

  importBtn.addEventListener('click', openImportModal);

  const unsubs = [
    store.on('categories', renderCategories),
    store.on('components', () => renderGrid(store.state.components)),
    store.on('studioMode', () => renderGrid(filteredComponents)),
  ];

  renderCategories();
  renderGrid(store.state.components);

  return {
    refresh: runSearch,
    openImportModal,
    dispose() {
      disposed = true;
      clearTimeout(searchTimer);
      closeImportModal();
      unsubs.forEach((u) => u());
    },
  };
}
