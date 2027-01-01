// MERGE AI SCADA SYSTEM BUILDER — Device Knowledge Catalog (WinCC TIA Portal Layout)
// Preserves GET /api/v1/catalog/overview, GET /api/v1/catalog/profile/:id, and window.__mergePendingCatalogProfile.

import { escHtml } from './utils.js';
import { showToast } from './store.js';
import { winccIcon } from './wincc-icons.js';
import { openAddDeviceModal } from '../modules/catalog-manager/ui/addDeviceModal.js';

const catUi = {
  loaded: false,
  loading: false,
  error: null,
  overview: null,
  q: '',
  typeFilter: 'all',
  protoFilter: 'all',
  selectedProfileId: null,
  profileDetail: null,
  detailLoading: false,
  detailTab: 'registers', // registers | values | commands | sources
  pointSearch: '',
  pointPage: 1,
};

async function loadCatalogOverview(pane, ctx) {
  catUi.loading = true;
  catUi.error = null;
  try {
    const res = await fetch('/api/v1/catalog/overview', { credentials: 'same-origin' });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
    catUi.overview = data;
    catUi.loaded = true;
  } catch (err) {
    catUi.error = err.message || 'Failed to load Device Knowledge Catalog.';
  } finally {
    catUi.loading = false;
    if (pane && pane.isConnected) renderCatalog(pane, ctx);
  }
}

async function loadProfileDetail(profileId, pane, ctx) {
  catUi.selectedProfileId = Number(profileId);
  catUi.detailLoading = true;
  catUi.detailTab = 'registers';
  catUi.pointSearch = '';
  catUi.pointPage = 1;
  renderCatalog(pane, ctx);
  try {
    const res = await fetch(`/api/v1/catalog/profile/${encodeURIComponent(profileId)}`, { credentials: 'same-origin' });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
    catUi.profileDetail = data;
  } catch (err) {
    catUi.profileDetail = { ok: false, error: err.message };
  } finally {
    catUi.detailLoading = false;
    if (pane && pane.isConnected) renderCatalog(pane, ctx);
  }
}

function renderProfileInspectorHtml() {
  if (!catUi.selectedProfileId) return '';
  if (catUi.detailLoading) {
    return `
      <section class="tia-fieldset" id="catRegisterInspector" style="border-color:#76a3d8;margin-bottom:0;">
        <div class="tia-fieldset-title">
          <span style="display:inline-flex;align-items:center;gap:5px;">
            ${winccIcon('properties', 13)}
            <span>Loading Profile Registers…</span>
          </span>
        </div>
        <div style="color:#596678;font-size:11.5px;padding:6px 0;">
          Reading profile #${escHtml(String(catUi.selectedProfileId))} from local SQLite…
        </div>
      </section>`;
  }

  const d = catUi.profileDetail;
  if (!d || !d.ok) {
    return `
      <section class="tia-fieldset" id="catRegisterInspector" style="margin-bottom:0;">
        <div class="tia-fieldset-title">
          <span style="display:inline-flex;align-items:center;gap:5px;">
            ${winccIcon('error', 13)}
            <span>Profile Inspection Error</span>
          </span>
          <button type="button" class="tia-btn sm" id="catCloseDetailBtn">
            ${winccIcon('close', 11)}
            <span>Close</span>
          </button>
        </div>
        <div class="tia-alert-banner crit" style="margin-bottom:0;">${escHtml(d?.error || 'Profile not found')}</div>
      </section>`;
  }

  const p = d.profile;
  const qPt = catUi.pointSearch.trim().toLowerCase();
  const filteredPts = (d.points || []).filter((pt) => {
    if (!qPt) return true;
    return `${pt.name} ${pt.pointCode} ${pt.displayAddress} ${pt.dataType} ${pt.unit} ${pt.notes}`.toLowerCase().includes(qPt);
  });

  let bodyHtml = '';
  if (catUi.detailTab === 'registers') {
    const pageSize = 100;
    const totalPages = Math.max(1, Math.ceil(filteredPts.length / pageSize));
    const page = Math.max(1, Math.min(catUi.pointPage || 1, totalPages));
    catUi.pointPage = page;
    const startIdx = (page - 1) * pageSize;
    const pagePts = filteredPts.slice(startIdx, startIdx + pageSize);

    bodyHtml = `
      <div style="display:flex;gap:6px;align-items:center;margin-bottom:7px;flex-wrap:wrap;">
        <input class="tia-input" id="catPointSearchInput" type="text" value="${escHtml(catUi.pointSearch)}" placeholder="Filter register points by name, code, address, data type…" style="flex:1 1 220px;min-width:190px;" />
        <span class="tia-badge info">${filteredPts.length.toLocaleString()} / ${(d.points || []).length.toLocaleString()} Points</span>
        ${totalPages > 1 ? `
          <div style="display:inline-flex;gap:4px;align-items:center;">
            <button type="button" class="tia-btn sm" id="catPtPrevBtn" ${page <= 1 ? 'disabled' : ''}>Prev</button>
            <span class="mono" style="font-size:10.5px;color:#364252;">Page ${page} / ${totalPages}</span>
            <button type="button" class="tia-btn sm" id="catPtNextBtn" ${page >= totalPages ? 'disabled' : ''}>Next</button>
          </div>` : ''}
        <button type="button" class="tia-btn sm primary" id="catUseInP2Btn" data-profile-id="${p.id}" data-proto="${escHtml(p.adapter_id || '')}">
          ${winccIcon('comm', 12)}
          <span>Use in Communication &amp; Tags</span>
        </button>
      </div>
      <div style="max-height:340px;overflow:auto;border:1px solid #a4afbe;background:#ffffff;">
        <table class="tia-grid" style="border:none;">
          <thead>
            <tr>
              <th>Point Name / Code</th>
              <th>Wire / Native Address</th>
              <th>Data Type</th>
              <th>Unit</th>
              <th>Access</th>
              <th>Scale</th>
              <th>Notes</th>
            </tr>
          </thead>
          <tbody>
            ${pagePts.map((pt) => {
              const acc = pt.readAllowed && pt.writeAllowed ? 'Read / Write' : pt.writeAllowed ? 'Write Only' : 'Read Only';
              const accCls = pt.readAllowed && pt.writeAllowed ? 'rw' : pt.writeAllowed ? 'warn' : 'ok';
              const subAddr = pt.modbus
                ? (() => {
                    const rFc = pt.modbus.readFunctionCode;
                    const wFc = pt.modbus.writeFunctionCode;
                    const fcLabel =
                      rFc != null && wFc != null
                        ? `FC${rFc}/FC${wFc}`
                        : `FC${rFc ?? wFc ?? '—'}`;
                    return `${pt.modbus.memoryArea} · ${fcLabel} · ${pt.modbus.wordOrder}`;
                  })()
                : (pt.nativeMapping ? Object.entries(pt.nativeMapping.mappingFields || {}).map(([k, v]) => `${k}=${v}`).join(', ') : '');
              return `<tr>
                <td>
                  <strong>${escHtml(pt.name)}</strong>
                  <div class="mono" style="font-size:10px;color:#596678;">${escHtml(pt.pointCode)}</div>
                </td>
                <td class="mono">
                  <strong>${escHtml(pt.displayAddress || '—')}</strong>
                  ${subAddr ? `<div style="font-size:10px;color:#596678;">${escHtml(subAddr)}</div>` : ''}
                </td>
                <td class="mono">${escHtml(pt.dataType)}</td>
                <td class="mono">${escHtml(pt.unit || '—')}</td>
                <td><span class="tia-badge ${accCls}">${acc}</span></td>
                <td class="mono">x ${escHtml(String(pt.scale ?? 1))}${pt.offset ? ` (+${pt.offset})` : ''}</td>
                <td style="font-size:10.5px;color:#4a5869;max-width:300px;">${escHtml(pt.notes || '—')}</td>
              </tr>`;
            }).join('') || '<tr><td colspan="7" style="text-align:center;color:#596678;padding:14px;">No matching register points.</td></tr>'}
          </tbody>
        </table>
      </div>`;
  } else if (catUi.detailTab === 'values') {
    bodyHtml = `
      <div style="max-height:320px;overflow:auto;border:1px solid #a4afbe;background:#ffffff;">
        <table class="tia-grid" style="border:none;">
          <thead>
            <tr>
              <th>Point</th>
              <th>Definition Code</th>
              <th>Kind</th>
              <th>Raw Value / Bit</th>
              <th>Meaning</th>
              <th>Usage</th>
            </tr>
          </thead>
          <tbody>
            ${(d.values || []).map((v) => `<tr>
              <td class="mono"><strong>${escHtml(v.point_name)}</strong><div style="font-size:10px;color:#596678;">${escHtml(v.point_code)}</div></td>
              <td class="mono">${escHtml(v.definition_code)}</td>
              <td><span class="tia-badge info">${escHtml(v.definition_kind)}</span></td>
              <td class="mono">${v.bit_offset !== null && v.bit_offset !== undefined ? `Bit ${v.bit_offset} (w=${v.bit_width ?? 1}) = ${v.raw_value}` : escHtml(String(v.raw_value))}</td>
              <td>${escHtml(v.meaning)}</td>
              <td><span class="tia-badge ${v.source_usage === 'excluded' ? 'warn' : 'ok'}">${escHtml(v.source_usage)}</span></td>
            </tr>`).join('') || '<tr><td colspan="6" style="text-align:center;color:#596678;padding:14px;">No value definitions recorded for this profile.</td></tr>'}
          </tbody>
        </table>
      </div>`;
  } else if (catUi.detailTab === 'commands') {
    bodyHtml = (d.commands || []).length ? d.commands.map((c) => `
      <div style="border:1px solid #c8d0dc;background:#f8fafc;padding:7px 9px;margin-bottom:6px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px;">
          <strong>${escHtml(c.name)} <span class="mono" style="font-size:10.5px;color:#2d5991;">${escHtml(c.command_code)}</span></strong>
          <span class="tia-badge info">${(c.steps || []).length} step(s) · ${escHtml(c.source_completeness)}</span>
        </div>
        ${c.description ? `<div style="font-size:11px;color:#4a5869;margin-bottom:5px;">${escHtml(c.description)}</div>` : ''}
        <ol style="margin:0;padding-left:18px;font-size:11px;color:#1b222c;">
          ${(c.steps || []).map((st) => `<li style="margin-bottom:3px;"><span class="tia-badge">${escHtml(st.step_kind)}</span> <code class="mono">${escHtml(st.point_code)}</code> — ${escHtml(st.instruction)}</li>`).join('')}
        </ol>
      </div>
    `).join('') : '<div style="color:#596678;font-size:11px;padding:10px;">No command sequences recorded for this profile.</div>';
  } else if (catUi.detailTab === 'sources') {
    bodyHtml = (d.sources || []).length ? d.sources.map((s) => `
      <div style="border:1px solid #c8d0dc;background:#f8fafc;padding:7px 9px;margin-bottom:6px;font-size:11px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px;">
          <strong>${escHtml(s.title)}</strong>
          <span class="tia-badge ok">${escHtml(s.source_kind)} · ${escHtml(s.source_code)}</span>
        </div>
        ${s.url ? `<div style="margin-bottom:3px;word-break:break-all;">URL: <a href="${escHtml(s.url)}" target="_blank" rel="noopener noreferrer" style="color:#2d5991;">${escHtml(s.url)}</a></div>` : ''}
        ${s.evidence_filename ? `<div class="mono" style="font-size:10px;color:#596678;">File: ${escHtml(s.evidence_filename)} · SHA-256: ${escHtml(String(s.evidence_sha256 || '').slice(0, 16))}…</div>` : ''}
        ${s.notes ? `<div style="color:#4a5869;margin-top:4px;">${escHtml(s.notes)}</div>` : ''}
      </div>
    `).join('') : '<div style="color:#596678;font-size:11px;padding:10px;">No sources recorded.</div>';
  }

  return `
    <section class="tia-fieldset" id="catRegisterInspector" style="border-color:#76a3d8;margin-bottom:0;">
      <div class="tia-subbar" style="margin:-8px -10px 8px -10px;border-bottom:1px solid #a4afbe;">
        <div class="tia-subbar-group">
          ${winccIcon('properties', 13)}
          <strong style="color:#1d242e;">${escHtml(p.brand_name)} ${escHtml(p.model_name)} — ${escHtml(p.name)}</strong>
          <span class="tia-badge info">${escHtml(p.protocol_name)} · ${escHtml(p.interface_name)}</span>
          <span class="tia-badge ok">v${escHtml(String(p.version))} · ${escHtml(p.profile_code)}</span>
        </div>
        <div class="tia-subbar-group">
          <button type="button" class="tia-sub-tab ${catUi.detailTab === 'registers' ? 'active' : ''}" data-cat-tab="registers">Registers (${(d.points || []).length})</button>
          <button type="button" class="tia-sub-tab ${catUi.detailTab === 'values' ? 'active' : ''}" data-cat-tab="values">Values (${(d.values || []).length})</button>
          <button type="button" class="tia-sub-tab ${catUi.detailTab === 'commands' ? 'active' : ''}" data-cat-tab="commands">Commands (${(d.commands || []).length})</button>
          <button type="button" class="tia-sub-tab ${catUi.detailTab === 'sources' ? 'active' : ''}" data-cat-tab="sources">Sources (${(d.sources || []).length})</button>
          <button type="button" class="tia-btn sm" id="catCloseDetailBtn" title="Close profile inspector">
            ${winccIcon('close', 11)}
            <span>Close</span>
          </button>
        </div>
      </div>
      ${p.support_notes ? `<div style="font-size:11px;color:#364252;margin-bottom:7px;padding:5px 8px;border:1px solid #c8d0dc;background:#f4f6f9;">${escHtml(p.support_notes)}</div>` : ''}
      ${bodyHtml}
    </section>
  `;
}

export function renderCatalog(pane, ctx) {
  if (!pane) return;
  if (!catUi.loaded && !catUi.loading && !catUi.error) {
    loadCatalogOverview(pane, ctx);
  }

  const ov = catUi.overview;
  const s = ov?.summary || {
    deviceTypes: 0,
    brands: 0,
    models: 0,
    profiles: 0,
    registerPoints: 0,
    protocols: 0,
    protocolPackages: 0,
    sources: 0,
    valueDefinitions: 0,
    commands: 0,
  };
  const allEntries = ov?.entries || [];
  const qLow = catUi.q.trim().toLowerCase();

  const filtered = allEntries.filter((e) => {
    if (qLow) {
      const hay = `${e.brandName} ${e.modelName} ${e.modelCode} ${e.typeName} ${e.protocolName} ${e.profileName} ${e.interfaceName}`.toLowerCase();
      if (!hay.includes(qLow)) return false;
    }
    if (catUi.typeFilter !== 'all' && e.typeName !== catUi.typeFilter) return false;
    if (catUi.protoFilter !== 'all' && e.protocolName !== catUi.protoFilter) return false;
    return true;
  });

  const uniqueTypes = [...new Set(allEntries.map((e) => e.typeName).filter(Boolean))].sort();
  const uniqueProtos = [...new Set(allEntries.map((e) => e.protocolName).filter(Boolean))].sort();

  pane.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:8px;min-width:0;">
      <div class="tia-subbar" style="border:1px solid #a4afbe;">
        <div class="tia-subbar-group">
          <span style="display:inline-flex;align-items:center;gap:5px;font-weight:700;color:#1d242e;">
            ${winccIcon('catalog', 14)}
            <span>Device Knowledge Catalog</span>
          </span>
          <span class="tia-badge ok">SQLite v4 · Auto-Seeded</span>
          <span class="tia-badge info">${s.models} Models · ${s.registerPoints.toLocaleString()} Points</span>
        </div>
        <div class="tia-subbar-group">
          <button type="button" class="tia-btn sm primary" id="catAddDeviceBtn">
            ${winccIcon('add', 12)}
            <span>Add Device / CSV</span>
          </button>
          <button type="button" class="tia-btn sm" id="catRefreshBtn">
            ${winccIcon('refresh', 12)}
            <span>Refresh</span>
          </button>
        </div>
      </div>

      ${catUi.error ? `<div class="tia-alert-banner crit" role="alert"><span style="display:inline-flex;align-items:center;gap:6px;">${winccIcon('error', 14)}<span>${escHtml(catUi.error)}</span></span></div>` : ''}

      <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(210px, 1fr));gap:8px;">
        <div class="tia-fieldset" style="margin-bottom:0;">
          <div class="tia-fieldset-title">
            <span>1. Device Types &amp; Brands</span>
            <span class="tia-badge ok">SQLITE V4</span>
          </div>
          <div class="mono" style="font-size:16px;font-weight:700;color:#1b222c;">${s.deviceTypes} Types · ${s.brands} Brands</div>
          <div style="font-size:10.5px;color:#596678;margin-top:2px;">VFDs, VAV Controllers, Instruments &amp; OEMs</div>
        </div>

        <div class="tia-fieldset" style="margin-bottom:0;">
          <div class="tia-fieldset-title">
            <span>2. Device Models &amp; Profiles</span>
            <span class="tia-badge info">SEEDED</span>
          </div>
          <div class="mono" style="font-size:16px;font-weight:700;color:#1b222c;">${s.models} Models</div>
          <div style="font-size:10.5px;color:#596678;margin-top:2px;">${s.profiles} Register Profiles · Local SQLite DB</div>
        </div>

        <div class="tia-fieldset" style="margin-bottom:0;">
          <div class="tia-fieldset-title">
            <span>3. Register Points</span>
            <span class="tia-badge ok">ATTACHED</span>
          </div>
          <div class="mono" style="font-size:16px;font-weight:700;color:#1b222c;">${s.registerPoints.toLocaleString()} Points</div>
          <div style="font-size:10.5px;color:#596678;margin-top:2px;">${(ov?.counts?.modbus_point_mappings ?? 0).toLocaleString()} Modbus · ${(ov?.counts?.native_point_mappings ?? 0).toLocaleString()} Native</div>
        </div>

        <div class="tia-fieldset" style="margin-bottom:0;">
          <div class="tia-fieldset-title">
            <span>4. Knowledge &amp; Protocols</span>
            <span class="tia-badge info">LOCAL</span>
          </div>
          <div class="mono" style="font-size:16px;font-weight:700;color:#1b222c;">${s.protocolPackages} Protocols</div>
          <div style="font-size:10.5px;color:#596678;margin-top:2px;">${s.sources} Sources · ${s.valueDefinitions} Values · ${s.commands} Commands</div>
        </div>
      </div>

      <section class="tia-fieldset" style="margin-bottom:0;">
        <div class="tia-fieldset-title">
          <span style="display:inline-flex;align-items:center;gap:5px;">
            ${winccIcon('search', 13)}
            <span>Device Knowledge Catalog Search (Local SQLite)</span>
          </span>
          <span class="tia-badge ok">${filtered.length} matched / ${allEntries.length} models</span>
        </div>

        <div style="display:flex;gap:6px;align-items:center;margin-bottom:8px;flex-wrap:wrap;">
          <input class="tia-input" id="catSearchInput" type="text" value="${escHtml(catUi.q)}" placeholder="Search brand, model, device type, protocol…" style="flex:1 1 220px;min-width:190px;" />
          <select class="tia-select" id="catTypeSelect" style="width:165px;">
            <option value="all" ${catUi.typeFilter === 'all' ? 'selected' : ''}>All Device Types</option>
            ${uniqueTypes.map((t) => `<option value="${escHtml(t)}" ${catUi.typeFilter === t ? 'selected' : ''}>${escHtml(t)}</option>`).join('')}
          </select>
          <select class="tia-select" id="catProtoSelect" style="width:170px;">
            <option value="all" ${catUi.protoFilter === 'all' ? 'selected' : ''}>All Protocols</option>
            ${uniqueProtos.map((p) => `<option value="${escHtml(p)}" ${catUi.protoFilter === p ? 'selected' : ''}>${escHtml(p)}</option>`).join('')}
          </select>
          <button type="button" class="tia-btn primary" id="catSearchBtn">
            ${winccIcon('search', 12)}
            <span>Search</span>
          </button>
        </div>

        <div style="max-height:390px;overflow:auto;border:1px solid #a4afbe;background:#ffffff;">
          <table class="tia-grid" style="border:none;">
            <thead>
              <tr>
                <th>Vendor / Model</th>
                <th>Family / Type</th>
                <th>Protocol</th>
                <th>Interface</th>
                <th>Status</th>
                <th style="width:68px;">Points</th>
                <th style="width:136px;">Actions</th>
              </tr>
            </thead>
            <tbody>
              ${catUi.loading && !allEntries.length
                ? '<tr><td colspan="7" style="text-align:center;padding:16px;color:#596678;">Loading Device Knowledge Catalog from SQLite…</td></tr>'
                : filtered.map((e) => `
                  <tr class="${catUi.selectedProfileId && e.profileId === catUi.selectedProfileId ? 'selected' : ''}">
                    <td>
                      <strong>${escHtml(e.brandName)} ${escHtml(e.modelName)}</strong>
                      <div class="mono" style="font-size:10px;color:#596678;">${escHtml(e.modelCode)}${e.profileCode ? ` · ${escHtml(e.profileCode)} v${e.version}` : ''}</div>
                    </td>
                    <td>${escHtml(e.typeName)}</td>
                    <td>
                      <strong>${escHtml(e.protocolName)}</strong>
                      ${e.protocolFamily ? `<div style="font-size:10px;color:#596678;">${escHtml(e.protocolFamily)}</div>` : ''}
                    </td>
                    <td class="mono">${escHtml(e.interfaceName)}</td>
                    <td><span class="tia-badge ${e.pointCount > 0 ? 'ok' : 'info'}">${e.pointCount > 0 ? 'documented_points' : 'identity_only'}</span></td>
                    <td class="mono"><strong>${e.pointCount}</strong></td>
                    <td>
                      ${e.profileId
                        ? `<button type="button" class="tia-btn sm primary" data-inspect-profile="${e.profileId}">${winccIcon('properties', 12)}<span>Inspect Registers</span></button>`
                        : '<span style="font-size:10.5px;color:#596678;">Reference Only</span>'}
                    </td>
                  </tr>
                `).join('') || '<tr><td colspan="7" style="text-align:center;padding:16px;color:#596678;">No matching devices found.</td></tr>'}
            </tbody>
          </table>
        </div>
      </section>

      ${renderProfileInspectorHtml()}
    </div>
  `;

  pane.querySelector('#catAddDeviceBtn')?.addEventListener('click', () => {
    openAddDeviceModal({
      onSaved: async (result) => {
        await loadCatalogOverview(pane, ctx);
        if (result?.created?.profileId) {
          await loadProfileDetail(result.created.profileId, pane, ctx);
        }
      },
    });
  });
  pane.querySelector('#catRefreshBtn')?.addEventListener('click', () => loadCatalogOverview(pane, ctx));
  const searchInput = pane.querySelector('#catSearchInput');
  const triggerSearch = () => {
    catUi.q = searchInput?.value || '';
    renderCatalog(pane, ctx);
  };
  pane.querySelector('#catSearchBtn')?.addEventListener('click', triggerSearch);
  searchInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') triggerSearch();
  });
  pane.querySelector('#catTypeSelect')?.addEventListener('change', (e) => {
    catUi.typeFilter = e.target.value;
    renderCatalog(pane, ctx);
  });
  pane.querySelector('#catProtoSelect')?.addEventListener('change', (e) => {
    catUi.protoFilter = e.target.value;
    renderCatalog(pane, ctx);
  });
  pane.querySelectorAll('[data-inspect-profile]').forEach((btn) => {
    btn.addEventListener('click', () => loadProfileDetail(btn.getAttribute('data-inspect-profile'), pane, ctx));
  });
  pane.querySelector('#catCloseDetailBtn')?.addEventListener('click', () => {
    catUi.selectedProfileId = null;
    catUi.profileDetail = null;
    renderCatalog(pane, ctx);
  });
  pane.querySelectorAll('[data-cat-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      catUi.detailTab = btn.getAttribute('data-cat-tab');
      renderCatalog(pane, ctx);
    });
  });
  pane.querySelector('#catPointSearchInput')?.addEventListener('input', (e) => {
    const selStart = e.target.selectionStart;
    catUi.pointSearch = e.target.value;
    catUi.pointPage = 1;
    renderCatalog(pane, ctx);
    const nextInp = pane.querySelector('#catPointSearchInput');
    if (nextInp) {
      nextInp.focus();
      if (typeof selStart === 'number') nextInp.setSelectionRange(selStart, selStart);
    }
  });
  pane.querySelector('#catPtPrevBtn')?.addEventListener('click', () => {
    catUi.pointPage = Math.max(1, (catUi.pointPage || 1) - 1);
    renderCatalog(pane, ctx);
  });
  pane.querySelector('#catPtNextBtn')?.addEventListener('click', () => {
    catUi.pointPage = (catUi.pointPage || 1) + 1;
    renderCatalog(pane, ctx);
  });
  pane.querySelector('#catUseInP2Btn')?.addEventListener('click', (e) => {
    const profileId = e.currentTarget.getAttribute('data-profile-id');
    const proto = e.currentTarget.getAttribute('data-proto');
    window.__mergePendingCatalogProfile = { profileId: Number(profileId), protocolId: proto };
    showToast('Switched to Communication & Tags — select or save a device to import these registers.');
    ctx?.setView?.('collectors');
  });
}
