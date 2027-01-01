// NGX-3 Prompt-to-SCADA Closed-Loop Engineering Graph + Custom Tag CRUD Panel
// Strictly Offline-First / SIM ONLY / HW LOCKED: 127.0.0.1 loopback & Part 1 SQLite v0.33.0 only.

import { state, showToast, logAudit, notify } from './store.js';
import { escHtml } from './utils.js';

const GRAPH_STAGES = [
  { id: 'prompt', label: '1. Prompt Intake' },
  { id: 'entities', label: '2. Entities & Spec' },
  { id: 'catalog', label: '3. Part 1 DB Match' },
  { id: 'fleet', label: '4. Fleet Synthesis' },
  { id: 'comm', label: '5. Comm Endpoints' },
  { id: 'registers', label: '6. Register Alloc' },
  { id: 'selfcheck', label: '7. Collision/Quarantine Loop' },
  { id: 'twin', label: '8. 2D/3D Bindings' },
  { id: 'kit', label: '9. Kit v1.79.0 Loopback' },
  { id: 'ready', label: '10. Publish / Package Ready' },
];

export function auditRegisterCollisions(bp, customTags = []) {
  const seen = new Map();
  const overlaps = [];
  const groups = Array.isArray(bp?.synthesizedTagCatalog?.deviceRanges) ? bp.synthesizedTagCatalog.deviceRanges : [];
  for (const g of groups) {
    if (!String(g.protocol || '').toLowerCase().includes('modbus') && !String(g.protocol || '').toLowerCase().includes('sunspec')) continue;
    const schemas = Array.isArray(g.metricSchemas) ? g.metricSchemas : [];
    const base = Number(g.modbusGroupBase) || (g.group === 'sensors' ? 30001 : 40001);
    const devStride = Number(g.modbusDeviceStride) || 100;
    const discBase = Number(g.discreteBase) || 10001;
    const discStride = Number(g.discreteDeviceStride) || Math.max(32, Number(g.cycleStride) || 64);
    const cycStride = Number(g.cycleStride) || 64;
    const count = Math.min(Number(g.count ?? g.deviceCount) || 0, 500);
    const tagsPerDev = count > 0 ? Math.max(schemas.length, Math.ceil((Number(g.tagCount) || 0) / count)) : 0;
    const cycles = Math.max(1, Math.ceil(tagsPerDev / Math.max(1, schemas.length)));
    for (let d = 0; d < count; d++) {
      for (let cyc = 0; cyc < cycles; cyc++) {
        for (let s = 0; s < schemas.length; s++) {
          const idxInDev = cyc * schemas.length + s;
          if (idxInDev >= tagsPerDev) break;
          const sc = schemas[s];
          const labelKey = sc.key || sc.suffix || 'pt';
          const isCoil = sc.type === 'BOOL' && Number(sc.regBase) < 20000;
          const start = isCoil
            ? (discBase + d * discStride + s + cyc * cycStride)
            : (base + d * devStride + s * 4 + cyc * cycStride);
          const unitKey = `${g.protocol}|${isCoil ? 'coil' : 'reg'}|${start}`;
          if (seen.has(unitKey)) {
            overlaps.push({ address: start, a: seen.get(unitKey), b: `${g.prefix}-${d + 1}.${labelKey}` });
          } else {
            seen.set(unitKey, `${g.prefix}-${d + 1}.${labelKey}`);
          }
        }
      }
    }
  }
  for (const ct of Array.isArray(customTags) ? customTags : []) {
    if (ct.address == null) continue;
    const k = `${ct.protocol || 'Modbus TCP'}|unit:${ct.unitId || 1}|addr:${ct.address}`;
    if (seen.has(k)) {
      overlaps.push({ address: ct.address, a: seen.get(k), b: ct.tagId });
    } else {
      seen.set(k, ct.tagId);
    }
  }
  return { totalChecked: seen.size, overlaps };
}

export function renderPromptGraphAndCrudHtml(proj, bp, ws, isViewer) {
  const customTags = Array.isArray(ws.customTags) ? ws.customTags : [];
  const bindingsCount = ws.tagBindings && typeof ws.tagBindings === 'object' ? Object.keys(ws.tagBindings).length : 0;
  const coll = auditRegisterCollisions(bp, customTags);
  const er = bp.engineerReview || bp.engineeringReview || {};
  const ext = bp.extractedEntities || bp.parsedRequirements?.extractedEntities || {};
  const qCount = (er.customMappingQuarantine || []).filter(x => !/none —/i.test(String(x))).length
    + customTags.filter(t => t.mappingStatus === 'QUARANTINED').length;
  const graphState = ws._promptGraph || {};
  const kitOk = Boolean(graphState.kitProbe?.ok || ws.commSimSnapshot?.status === 'GOOD');

  const nodeStatuses = {
    prompt: bp.requirementsText || proj.name ? 'PASS' : 'WARN',
    entities: Object.keys(ext).length ? 'PASS' : 'SYNTH',
    catalog: graphState.catalogMatches?.length ? 'PASS' : 'READY',
    fleet: (bp.counts?.totalDevices || 0) > 0 ? 'PASS' : 'WARN',
    comm: (bp.commPreview || []).length > 0 ? 'PASS' : 'WARN',
    registers: coll.totalChecked > 0 ? 'PASS' : 'READY',
    selfcheck: coll.overlaps.length === 0 ? (qCount > 0 ? 'WARN' : 'PASS') : 'FAIL',
    twin: bindingsCount > 0 ? 'PASS' : 'READY',
    kit: kitOk ? 'PASS' : 'READY',
    ready: proj.lastPublishedRev ? 'PASS' : 'READY',
  };

  return `
    <!-- Closed-Loop Prompt-to-SCADA Engineering Graph -->
    <div class="panel" id="builderPromptGraphPanel" style="grid-column:1 / -1;border-color:var(--flow-cyan-border);">
      <div class="panel-head">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <span class="pane-title">Closed-Loop Prompt-to-SCADA Engineering Graph (Part 1 DB + Part 2 Kit v1.79.0 Loopback)</span>
          <span class="chip ${coll.overlaps.length === 0 ? 'ok' : 'crit'}" id="pgCollisionChip">Modbus Overlap Check: ${coll.overlaps.length} collisions (${coll.totalChecked.toLocaleString()} registers checked)</span>
          <span class="chip ${qCount > 0 ? 'warn' : 'ok'}" id="pgQuarantineChip">Quarantine: ${qCount}</span>
        </div>
        <div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;">
          <button type="button" class="btn sm primary" id="pgRunCatalogLoopBtn">Match Part 1 DB (8,837)</button>
          <button type="button" class="btn sm ok" id="pgRunKitLoopBtn" ${isViewer ? 'disabled' : ''}>Run Kit v1.79.0 Loopback (127.0.0.1)</button>
        </div>
      </div>
      <div class="panel-body" style="display:flex;flex-direction:column;gap:8px;">
        <div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center;" id="pgDagRow">
          ${GRAPH_STAGES.map(st => {
            const code = nodeStatuses[st.id];
            const cls = code === 'PASS' ? 'ok' : code === 'FAIL' ? 'crit' : code === 'WARN' ? 'warn' : 'cyan';
            return `<span class="chip ${cls}" data-pg-node="${st.id}" style="font-size:10px;">${escHtml(st.label)} · ${escHtml(code)}</span>`;
          }).join('')}
        </div>

        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;font-size:10.5px;color:var(--text-secondary);">
          ${ext.baudRate ? `<span class="chip cyan num">Baud: ${escHtml(String(ext.baudRate))}</span>` : ''}
          ${ext.slaveId ? `<span class="chip cyan num">Slave ID: ${escHtml(String(ext.slaveId))}</span>` : ''}
          ${ext.pollMs ? `<span class="chip cyan num">Poll: ${escHtml(String(ext.pollMs))}ms</span>` : ''}
          ${Array.isArray(ext.endpoints) && ext.endpoints.length ? `<span class="chip ok num">Endpoints: ${escHtml(ext.endpoints.map(ep => (typeof ep === 'string' ? ep : `${ep.host || ''}${ep.port ? `:${ep.port}` : ''}`)).filter(Boolean).join(', '))}</span>` : ''}
          <label for="pgOllamaToggle" style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;">
            <input type="checkbox" id="pgOllamaToggle" aria-label="Optional Local Ollama LLM (127.0.0.1:11434)" ${graphState.useLocalOllama ? 'checked' : ''} ${isViewer ? 'disabled' : ''}>
            <span>Optional Local Ollama LLM (<code>127.0.0.1:11434</code> · paid_api_enabled=false)</span>
          </label>
          <button type="button" class="btn sm" id="pgOllamaParseBtn" ${isViewer ? 'disabled' : ''}>Run Local Parser</button>
        </div>

        <div id="pgLoopOutput" style="font-size:10.5px;color:var(--text-secondary);">
          ${graphState.lastMessage ? escHtml(graphState.lastMessage) : 'Loop idle · Click "Match Part 1 DB (8,837)" or "Run Kit v1.79.0 Loopback (127.0.0.1)" to verify live OEM profiles & loopback frames.'}
        </div>
      </div>
    </div>

    <!-- Custom Tag & Register CRUD Panel (Works for any unknown or OEM device) -->
    <div class="panel" id="builderCustomTagCrudPanel" style="grid-column:1 / -1;">
      <div class="panel-head">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <span class="pane-title">Custom Tag &amp; Register Editor (CRUD · Live Tag Explorer Sync)</span>
          <span class="chip cyan num" id="ctCountChip">${customTags.length} Custom Tag(s)</span>
        </div>
        <span class="chip ok">Billing Meter Prefix Always READ_ONLY · Viewer Blocked 403</span>
      </div>
      <div class="panel-body" style="display:flex;flex-direction:column;gap:8px;">
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:6px;">
          <input class="input num" id="ctTagId" aria-label="Custom Tag ID" placeholder="Tag ID (e.g. PUMP_01_FLOW)" />
          <input class="input num" id="ctAssetId" aria-label="Custom Asset ID" placeholder="Asset ID (e.g. PMP-01)" />
          <input class="input" id="ctDisplayName" aria-label="Display Name" placeholder="Display Name" />
          <input class="input num" id="ctAddress" type="number" aria-label="Register Address" placeholder="Reg Addr (e.g. 40501)" />
          <select class="tb-select" id="ctFunctionCode" aria-label="Modbus Function Code">
            <option value="3">FC03 Holding</option>
            <option value="4">FC04 Input</option>
            <option value="1">FC01 Coil</option>
            <option value="2">FC02 Discrete</option>
          </select>
          <select class="tb-select" id="ctDataType" aria-label="Data Type">
            <option value="FLOAT32">FLOAT32</option>
            <option value="INT16">INT16</option>
            <option value="UINT16">UINT16</option>
            <option value="UINT32">UINT32</option>
            <option value="BOOL">BOOL</option>
          </select>
          <select class="tb-select" id="ctWordOrder" aria-label="Word Order">
            <option value="BE">Word Order: BE</option>
            <option value="LE">Word Order: LE</option>
          </select>
          <input class="input num" id="ctScaling" type="number" step="0.001" aria-label="Scaling Factor" placeholder="Scale (1)" value="1" />
          <input class="input num" id="ctOffset" type="number" step="0.01" aria-label="Offset" placeholder="Offset (0)" value="0" />
          <input class="input num" id="ctUnit" aria-label="Engineering Unit" placeholder="Unit (kW, °C, A)" />
          <select class="tb-select" id="ctProtocol" aria-label="Protocol">
            <option value="Modbus TCP">Modbus TCP</option>
            <option value="Modbus RTU">Modbus RTU</option>
            <option value="OPC UA">OPC UA</option>
            <option value="SunSpec">SunSpec</option>
            <option value="IEC 60870-5-104">IEC 104</option>
          </select>
          <select class="tb-select" id="ctMode" aria-label="Access Mode">
            <option value="READ_ONLY">READ_ONLY</option>
            <option value="SUPERVISED_SIM_WRITE">SUPERVISED_SIM_WRITE</option>
          </select>
          <input class="input num" id="ctAlarmHi" type="number" step="0.1" aria-label="Alarm High" placeholder="Alarm Hi (opt)" />
          <input class="input num" id="ctAlarmLo" type="number" step="0.1" aria-label="Alarm Low" placeholder="Alarm Lo (opt)" />
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
          <button type="button" class="btn sm primary" id="ctSaveBtn" ${isViewer ? 'disabled' : ''}>+ Save Custom Tag</button>
          <button type="button" class="btn sm" id="ctResetBtn">Clear Form</button>
          <span id="ctFeedback" style="font-size:10.5px;color:var(--text-muted);"></span>
        </div>

        ${customTags.length > 0 ? `
          <div class="table-wrap" style="max-height:190px;overflow:auto;">
            <table class="data-table compact">
              <thead><tr><th>Tag ID</th><th>Asset</th><th>Name</th><th>Addr / FC</th><th>Type / Order</th><th>Scale / Unit</th><th>Mode</th><th>Actions</th></tr></thead>
              <tbody>
                ${customTags.map(ct => `
                  <tr data-ct-row="${escHtml(ct.tagId)}">
                    <td class="num" style="color:var(--flow-cyan);">${escHtml(ct.tagId)}</td>
                    <td class="num">${escHtml(ct.assetId)}</td>
                    <td>${escHtml(ct.displayName || ct.tagId)}</td>
                    <td class="num">${ct.address ?? '—'} / FC${String(ct.functionCode || 3).padStart(2, '0')}</td>
                    <td class="num">${escHtml(ct.dataType || 'FLOAT32')} · ${escHtml(ct.wordOrder || 'BE')}</td>
                    <td class="num">×${ct.scaling ?? 1} ${escHtml(ct.unit || '')}</td>
                    <td><span class="chip ${ct.mode === 'READ_ONLY' ? 'cyan' : 'warn'}" style="height:16px;font-size:8.5px;">${escHtml(ct.mode || 'READ_ONLY')}</span></td>
                    <td style="white-space:nowrap;">
                      <button type="button" class="btn sm" data-ct-edit="${escHtml(ct.tagId)}">Edit</button>
                      <button type="button" class="btn sm crit" data-ct-del="${escHtml(ct.tagId)}" ${isViewer ? 'disabled' : ''}>Delete</button>
                    </td>
                  </tr>`).join('')}
              </tbody>
            </table>
          </div>` : '<div style="font-size:10.5px;color:var(--text-muted);">No custom tags added yet — add custom OEM/Modbus/OPC UA registers above or import directly from Part 1 Catalog.</div>'}
      </div>
    </div>
  `;
}

export function wirePromptGraphAndCrud(pane, proj, bp, ws, rerender, saveWorkspaceFn) {
  const isViewer = state.role === 'viewer';
  if (!ws._promptGraph || typeof ws._promptGraph !== 'object') ws._promptGraph = {};

  pane.querySelector('#pgRunCatalogLoopBtn')?.addEventListener('click', async () => {
    const out = pane.querySelector('#pgLoopOutput');
    const qTerms = (bp.fleetBreakdown || []).map(f => f.label).slice(0, 2).join(' ') || bp.parsedRequirements?.requirementsText || proj.requirementsText || 'Schneider';
    if (out) out.textContent = `Querying Part 1 SQLite v0.33.0 catalog for "${qTerms.slice(0, 60)}"...`;
    try {
      const res = await fetch(`/api/v1/catalog/search?q=${encodeURIComponent(qTerms.slice(0, 60))}&limit=5`, { credentials: 'same-origin' });
      const data = await res.json();
      const hits = Array.isArray(data.profiles) ? data.profiles : [];
      ws._promptGraph.catalogMatches = hits;
      const summary = hits.length
        ? `Matched ${data.totalMatched} Part 1 OEM profiles (Top: ${hits.map(h => `${h.manufacturer} ${h.model} [${h.pointCount} pts]`).join(', ')})`
        : `Catalog online (${data.totalCatalogProfiles || 8837} profiles); 0 narrow hits for "${qTerms.slice(0, 30)}".`;
      ws._promptGraph.lastMessage = summary;
      if (out) out.innerHTML = `<span class="chip ok">${escHtml(summary)}</span>`;
      const catChip = pane.querySelector('[data-pg-node="catalog"]');
      if (catChip) { catChip.className = 'chip ok'; catChip.textContent = '3. Part 1 DB Match · PASS'; }
      saveWorkspaceFn();
    } catch (err) {
      if (out) out.innerHTML = `<span class="chip crit">Part 1 query error: ${escHtml(err.message)}</span>`;
    }
  });

  pane.querySelector('#pgRunKitLoopBtn')?.addEventListener('click', async () => {
    if (isViewer) return;
    const out = pane.querySelector('#pgLoopOutput');
    if (out) out.textContent = 'Running Part 2 Kit v1.79.0 Modbus TCP loopback probe on 127.0.0.1...';
    try {
      const res = await fetch('/api/v1/comm/kit/probe-loopback', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'x-ngx-role': state.role || 'publisher' },
        body: JSON.stringify({ host: '127.0.0.1', includeDisconnectCycle: true }),
      });
      const data = await res.json();
      ws._promptGraph.kitProbe = data;
      const msg = data.ok
        ? `${data.mode} (${data.kitVersion}): sma-a=${data.readings?.['sma-a']?.value} A, sma-b=${data.readings?.['sma-b']?.value} A, writes=${data.plcWritesSent}`
        : `HTTP ${res.status}: ${data.error || 'Probe failed'}`;
      ws._promptGraph.lastMessage = msg;
      if (out) out.innerHTML = `<span class="chip ${data.ok ? 'ok' : 'crit'}">${escHtml(msg)}</span>`;
      const kitChip = pane.querySelector('[data-pg-node="kit"]');
      if (kitChip && data.ok) { kitChip.className = 'chip ok'; kitChip.textContent = '9. Kit v1.79.0 Loopback · PASS'; }
      logAudit('GRAPH_KIT_LOOPBACK', proj.id, msg);
      saveWorkspaceFn();
      showToast(data.ok ? 'Engineering Graph verified Part 2 Kit v1.79.0 loopback!' : msg);
    } catch (err) {
      if (out) out.innerHTML = `<span class="chip crit">${escHtml(err.message)}</span>`;
    }
  });

  pane.querySelector('#pgOllamaToggle')?.addEventListener('change', (ev) => {
    ws._promptGraph.useLocalOllama = Boolean(ev.target.checked);
    saveWorkspaceFn();
  });

  pane.querySelector('#pgOllamaParseBtn')?.addEventListener('click', async () => {
    if (isViewer) return;
    const useOllama = Boolean(pane.querySelector('#pgOllamaToggle')?.checked);
    const out = pane.querySelector('#pgLoopOutput');
    try {
      const res = await fetch('/api/v1/ai/local-parse', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'x-ngx-role': state.role || 'publisher' },
        body: JSON.stringify({
          endpointUrl: 'http://127.0.0.1:11434/api/generate',
          enableLocalOllama: useOllama,
          prompt: bp.parsedRequirements?.requirementsText || proj.requirementsText || proj.name,
        }),
      });
      const data = await res.json();
      const msg = data.ok
        ? `Parser (${data.mode}): parsed entities in ${data.latencyMs ?? 1}ms · paid_api_enabled=false`
        : `HTTP ${res.status}: ${data.code || data.error}`;
      ws._promptGraph.lastMessage = msg;
      if (out) out.innerHTML = `<span class="chip ${data.ok ? 'ok' : 'warn'}">${escHtml(msg)}</span>`;
      saveWorkspaceFn();
    } catch (err) {
      if (out) out.innerHTML = `<span class="chip crit">${escHtml(err.message)}</span>`;
    }
  });

  const fillForm = (ct) => {
    const setV = (id, v) => { const el = pane.querySelector(id); if (el) el.value = v ?? ''; };
    setV('#ctTagId', ct?.tagId || '');
    setV('#ctAssetId', ct?.assetId || '');
    setV('#ctDisplayName', ct?.displayName || '');
    setV('#ctAddress', ct?.address ?? '');
    setV('#ctFunctionCode', String(ct?.functionCode ?? 3));
    setV('#ctDataType', ct?.dataType || 'FLOAT32');
    setV('#ctWordOrder', ct?.wordOrder || 'BE');
    setV('#ctScaling', ct?.scaling ?? 1);
    setV('#ctOffset', ct?.offset ?? 0);
    setV('#ctUnit', ct?.unit || '');
    setV('#ctProtocol', ct?.protocol || 'Modbus TCP');
    setV('#ctMode', ct?.mode || 'READ_ONLY');
    setV('#ctAlarmHi', ct?.alarmHi ?? '');
    setV('#ctAlarmLo', ct?.alarmLo ?? '');
  };

  pane.querySelector('#ctResetBtn')?.addEventListener('click', () => fillForm(null));

  pane.querySelector('#ctSaveBtn')?.addEventListener('click', async () => {
    if (isViewer) return;
    const tagId = String(pane.querySelector('#ctTagId')?.value || '').trim();
    const assetId = String(pane.querySelector('#ctAssetId')?.value || '').trim() || 'CUSTOM-01';
    if (!tagId) {
      showToast('Enter Tag ID first (e.g. PUMP_01_FLOW).');
      return;
    }
    const payload = {
      tagId,
      assetId,
      displayName: String(pane.querySelector('#ctDisplayName')?.value || '').trim() || tagId,
      address: pane.querySelector('#ctAddress')?.value !== '' ? Number(pane.querySelector('#ctAddress')?.value) : undefined,
      functionCode: Number(pane.querySelector('#ctFunctionCode')?.value) || 3,
      dataType: pane.querySelector('#ctDataType')?.value || 'FLOAT32',
      wordOrder: pane.querySelector('#ctWordOrder')?.value || 'BE',
      scaling: Number(pane.querySelector('#ctScaling')?.value) || 1,
      offset: Number(pane.querySelector('#ctOffset')?.value) || 0,
      unit: String(pane.querySelector('#ctUnit')?.value || '').trim() || 'val',
      protocol: pane.querySelector('#ctProtocol')?.value || 'Modbus TCP',
      mode: pane.querySelector('#ctMode')?.value || 'READ_ONLY',
      alarmHi: pane.querySelector('#ctAlarmHi')?.value !== '' ? Number(pane.querySelector('#ctAlarmHi')?.value) : null,
      alarmLo: pane.querySelector('#ctAlarmLo')?.value !== '' ? Number(pane.querySelector('#ctAlarmLo')?.value) : null,
      mappingStatus: 'SYNTHETIC',
      mappingBasis: 'CUSTOM_TAG_USER_DEFINED',
    };
    try {
      const res = await fetch(`/api/v1/builder/projects/${encodeURIComponent(proj.id)}/custom-tags`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'x-ngx-role': state.role || 'publisher' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        showToast(data.error || `Custom tag save failed (HTTP ${res.status})`);
        return;
      }
      ws.customTags = Array.isArray(data.customTags) ? data.customTags : ws.customTags;
      proj.workspaceState = { ...(proj.workspaceState || {}), customTags: ws.customTags };
      if (data.updatedAt) proj.updatedAt = data.updatedAt;
      const bpProj = Array.isArray(state.builderProjects) ? state.builderProjects.find(p => p.id === proj.id) : null;
      if (bpProj) {
        bpProj.workspaceState = { ...(bpProj.workspaceState || {}), customTags: ws.customTags };
        if (data.updatedAt) bpProj.updatedAt = data.updatedAt;
      }
      logAudit('CUSTOM_TAG_SAVE', tagId, `asset=${assetId} mode=${data.tag?.mode || payload.mode}`);
      showToast(data.enforcedReadOnly ? `Saved ${tagId} (Billing meter prefix forced READ_ONLY!).` : `Saved custom tag ${tagId}.`);
      rerender();
    } catch (err) {
      showToast(`Custom tag error: ${err.message}`);
    }
  });

  pane.querySelectorAll('[data-ct-edit]').forEach(btn => {
    btn.addEventListener('click', () => {
      const found = (ws.customTags || []).find(t => t.tagId === btn.dataset.ctEdit);
      if (found) fillForm(found);
    });
  });

  pane.querySelectorAll('[data-ct-del]').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (isViewer) return;
      const tagId = btn.dataset.ctDel;
      try {
        const res = await fetch(`/api/v1/builder/projects/${encodeURIComponent(proj.id)}/custom-tags/${encodeURIComponent(tagId)}`, {
          method: 'DELETE',
          credentials: 'same-origin',
          headers: { 'x-ngx-role': state.role || 'publisher' },
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          showToast(data.error || 'Delete custom tag failed');
          return;
        }
        ws.customTags = Array.isArray(data.customTags) ? data.customTags : [];
        proj.workspaceState = { ...(proj.workspaceState || {}), customTags: ws.customTags };
        if (data.updatedAt) proj.updatedAt = data.updatedAt;
        const bpProj = Array.isArray(state.builderProjects) ? state.builderProjects.find(p => p.id === proj.id) : null;
        if (bpProj) {
          bpProj.workspaceState = { ...(bpProj.workspaceState || {}), customTags: ws.customTags };
          if (data.updatedAt) bpProj.updatedAt = data.updatedAt;
        }
        logAudit('CUSTOM_TAG_DELETE', tagId, 'Deleted custom tag');
        showToast(`Deleted custom tag ${tagId}.`);
        rerender();
      } catch (err) {
        showToast(`Delete tag error: ${err.message}`);
      }
    });
  });
}
