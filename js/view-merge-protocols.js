// MERGE AI SCADA SYSTEM BUILDER — Communication Protocols Directory (WinCC TIA Portal Layout)
// Preserves GET /api/v1/protocols and window.__mergePreselectProtocol handoff.

import { escHtml } from './utils.js';
import { showToast } from './store.js';
import { winccIcon } from './wincc-icons.js';
import { openInstallProtocolModal } from '../modules/protocol-installer/ui/installProtocolModal.js';

const CORE_PROTO_IDS = new Set([
  'modbus-rtu', 'modbus-ascii', 'modbus-tcp', 'raw-tcp', 'mqtt',
  'siemens-s7', 'opc-ua-native', 'opc-ua', 'bacnet-mstp', 'dnp3-tcp', 'dnp3-serial', 'ethernet-ip', 'slmp-tcp', 'ethercat', 'tcp-json',
]);

const protoUi = {
  loaded: false,
  loading: false,
  error: null,
  protocols: [],
  q: '',
  filter: 'ALL', // ALL | CORE | BUILTIN | PLUGIN | RW
  expandedKey: null,
};

async function loadProtocols(pane, ctx) {
  protoUi.loading = true;
  protoUi.error = null;
  try {
    const res = await fetch('/api/v1/protocols', { credentials: 'same-origin' });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
    protoUi.protocols = data.protocols || [];
    protoUi.loaded = true;
  } catch (err) {
    protoUi.error = err.message || 'Failed to load Communication Protocols.';
  } finally {
    protoUi.loading = false;
    if (pane && pane.isConnected) renderCommProtocol(pane, ctx);
  }
}

export function renderCommProtocol(pane, ctx) {
  if (!pane) return;
  if (!protoUi.loaded && !protoUi.loading && !protoUi.error) {
    loadProtocols(pane, ctx);
  }

  const all = protoUi.protocols || [];
  const builtinsCount = all.filter((p) => String(p.kind || '').startsWith('Built-in')).length;
  const pluginsCount = all.filter((p) => String(p.kind || '').includes('.ngxdriver')).length;
  const rwCount = all.filter((p) => p.canWrite).length;
  const coreCount = all.filter((p) => CORE_PROTO_IDS.has(p.protocolId)).length;

  const qLow = protoUi.q.trim().toLowerCase();
  const filtered = all.filter((p) => {
    if (protoUi.filter === 'CORE' && !CORE_PROTO_IDS.has(p.protocolId)) return false;
    if (protoUi.filter === 'BUILTIN' && !String(p.kind || '').startsWith('Built-in')) return false;
    if (protoUi.filter === 'PLUGIN' && !String(p.kind || '').includes('.ngxdriver')) return false;
    if (protoUi.filter === 'RW' && !p.canWrite) return false;
    if (qLow) {
      const hay = `${p.name} ${p.protocolId} ${p.code} ${p.family} ${p.transport} ${p.kind} ${p.publisher}`.toLowerCase();
      if (!hay.includes(qLow)) return false;
    }
    return true;
  });

  pane.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:8px;min-width:0;">
      <div class="tia-subbar" style="border:1px solid #a4afbe;">
        <div class="tia-subbar-group">
          <span style="display:inline-flex;align-items:center;gap:5px;font-weight:700;color:#1d242e;">
            ${winccIcon('protocol', 14)}
            <span>Communication Protocols</span>
          </span>
          <span class="tia-badge ok">Real Device Drivers · Read &amp; Write</span>
        </div>
        <div class="tia-subbar-group">
          ${[
            ['ALL', `All (${all.length})`],
            ['CORE', `Core (${coreCount})`],
            ['BUILTIN', `Built-in (${builtinsCount})`],
            ['PLUGIN', `.ngxdriver (${pluginsCount})`],
            ['RW', `Read / Write (${rwCount})`],
          ].map(([id, lbl]) => `
            <button type="button" class="tia-sub-tab ${protoUi.filter === id ? 'active' : ''}" data-pfilter="${id}">${escHtml(lbl)}</button>
          `).join('')}
          <button type="button" class="tia-btn sm primary" id="protoInstallBtn">
            ${winccIcon('add', 12)}
            <span>Install Protocol</span>
          </button>
          <button type="button" class="tia-btn sm" id="protoRefreshBtn">
            ${winccIcon('refresh', 12)}
            <span>Refresh</span>
          </button>
        </div>
      </div>

      ${protoUi.error ? `<div class="tia-alert-banner crit" role="alert"><span style="display:inline-flex;align-items:center;gap:6px;">${winccIcon('error', 14)}<span>${escHtml(protoUi.error)}</span></span></div>` : ''}

      <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(210px, 1fr));gap:8px;">
        <div class="tia-fieldset" style="margin-bottom:0;">
          <div class="tia-fieldset-title">
            <span>1. Supported Protocols</span>
            <span class="tia-badge ok">SQLITE SEEDED</span>
          </div>
          <div class="mono" style="font-size:16px;font-weight:700;color:#1b222c;">${all.length} Packages</div>
          <div style="font-size:10.5px;color:#596678;margin-top:2px;">Industrial drivers pre-loaded in local SQLite</div>
        </div>

        <div class="tia-fieldset" style="margin-bottom:0;">
          <div class="tia-fieldset-title">
            <span>2. Core Industrial Stack</span>
            <span class="tia-badge info">READY</span>
          </div>
          <div class="mono" style="font-size:14px;font-weight:700;color:#1b222c;">Modbus · S7 · OPC UA · EtherCAT</div>
          <div style="font-size:10.5px;color:#596678;margin-top:2px;">RTU RS-485, ASCII, TCP, MQTT, BACnet MS/TP, SLMP</div>
        </div>

        <div class="tia-fieldset" style="margin-bottom:0;">
          <div class="tia-fieldset-title">
            <span>3. Signed .ngxdriver Plugins</span>
            <span class="tia-badge ok">ED25519</span>
          </div>
          <div class="mono" style="font-size:16px;font-weight:700;color:#1b222c;">${pluginsCount} Plugins</div>
          <div style="font-size:10.5px;color:#596678;margin-top:2px;">Verified automatically from SQLite artifacts</div>
        </div>

        <div class="tia-fieldset" style="margin-bottom:0;">
          <div class="tia-fieldset-title">
            <span>4. Real-Time Read &amp; Write</span>
            <span class="tia-badge ok">BI-DIRECTIONAL</span>
          </div>
          <div class="mono" style="font-size:16px;font-weight:700;color:#1b222c;">${rwCount} Read / Write</div>
          <div style="font-size:10.5px;color:#596678;margin-top:2px;">Live hardware polling + confirmed write readback</div>
        </div>
      </div>

      <section class="tia-fieldset" style="margin-bottom:0;">
        <div class="tia-fieldset-title">
          <span style="display:inline-flex;align-items:center;gap:5px;">
            ${winccIcon('comm', 13)}
            <span>Supported Communication Protocol Registry</span>
          </span>
          <span class="tia-badge ok">${filtered.length} / ${all.length} Shown</span>
        </div>

        <div style="display:flex;gap:6px;align-items:center;margin-bottom:8px;flex-wrap:wrap;">
          <input class="tia-input" id="protoSearchInput" type="text" value="${escHtml(protoUi.q)}" placeholder="Filter by protocol name, driver ID, transport (tcp, serial, ethercat)…" style="flex:1 1 240px;min-width:200px;" />
          <span style="font-size:10.5px;color:#596678;">Click any row to inspect supported data types and connection fields</span>
        </div>

        <div style="max-height:480px;overflow:auto;border:1px solid #a4afbe;background:#ffffff;">
          <table class="tia-grid" style="border:none;">
            <thead>
              <tr>
                <th>Protocol</th>
                <th>Driver ID / Version</th>
                <th style="width:94px;">Transport</th>
                <th>Driver Type</th>
                <th style="width:108px;">Access</th>
                <th style="width:74px;">Status</th>
                <th style="width:142px;">Action</th>
              </tr>
            </thead>
            <tbody>
              ${protoUi.loading && !all.length
                ? '<tr><td colspan="7" style="text-align:center;padding:16px;color:#596678;">Loading communication protocols…</td></tr>'
                : filtered.map((p) => {
                  const key = `${p.protocolId}@${p.version}`;
                  const isExp = protoUi.expandedKey === key;
                  const connFields = p.connectionSchema?.properties ? Object.keys(p.connectionSchema.properties) : [];
                  const isBuiltin = String(p.kind || '').startsWith('Built-in') && p.protocolId !== 'opc-ua-native';
                  return `
                    <tr class="${isExp ? 'selected' : ''}" data-proto-row="${escHtml(key)}" style="cursor:pointer;">
                      <td>
                        <div style="display:inline-flex;align-items:center;gap:5px;">
                          <span style="color:#4f5e71;display:inline-flex;">${winccIcon(isExp ? 'chevron-down' : 'chevron-right', 11)}</span>
                          <div>
                            <strong>${escHtml(p.name)}</strong>
                            <div class="mono" style="font-size:10px;color:#596678;">${escHtml(p.family)} · ${p.linkedModelsCount} catalog model(s)</div>
                          </div>
                        </div>
                      </td>
                      <td class="mono"><strong>${escHtml(p.protocolId)}</strong> <span style="color:#596678;">v${escHtml(p.version)}</span></td>
                      <td class="mono"><span class="tia-badge info">${escHtml(String(p.transport || 'tcp').toUpperCase())}</span></td>
                      <td>${escHtml(p.kind)}</td>
                      <td>
                        <span class="tia-badge ${p.canWrite ? 'ok' : 'info'}">${p.canWrite ? 'READ / WRITE' : 'READ ONLY'}</span>
                      </td>
                      <td><span class="tia-badge ok">READY</span></td>
                      <td>
                        <button type="button" class="tia-btn sm primary" data-configure-proto="${escHtml(key)}" data-is-builtin="${isBuiltin ? '1' : '0'}" data-proto-id="${escHtml(p.protocolId)}">
                          ${winccIcon('comm', 12)}
                          <span>Setup in Comm</span>
                        </button>
                      </td>
                    </tr>
                    ${isExp ? `
                      <tr>
                        <td colspan="7" style="background:#f4f6f9;padding:8px 10px;">
                          <dl class="tia-prop-grid">
                            <dt>Data Types</dt><dd class="mono">${escHtml((p.dataTypes || []).join(', ') || 'Default')}</dd>
                            <dt>Operations</dt><dd class="mono">${escHtml((p.operations || []).join(', ') || '—')}</dd>
                            <dt>Publisher</dt><dd class="mono">${escHtml(p.publisher || '—')}</dd>
                            ${p.sha256 ? `<dt>Archive SHA-256</dt><dd class="mono">${escHtml(p.sha256.slice(0, 28))}…</dd>` : ''}
                            ${connFields.length ? `<dt>Connection Fields</dt><dd class="mono">${escHtml(connFields.join(', '))}</dd>` : ''}
                          </dl>
                        </td>
                      </tr>
                    ` : ''}
                  `;
                }).join('') || '<tr><td colspan="7" style="text-align:center;padding:16px;color:#596678;">No matching protocols found.</td></tr>'}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  `;

  pane.querySelectorAll('[data-pfilter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      protoUi.filter = btn.getAttribute('data-pfilter');
      renderCommProtocol(pane, ctx);
    });
  });
  pane.querySelector('#protoSearchInput')?.addEventListener('input', (e) => {
    const selStart = e.target.selectionStart;
    protoUi.q = e.target.value;
    renderCommProtocol(pane, ctx);
    const nextInp = pane.querySelector('#protoSearchInput');
    if (nextInp) {
      nextInp.focus();
      if (typeof selStart === 'number') nextInp.setSelectionRange(selStart, selStart);
    }
  });
  pane.querySelector('#protoInstallBtn')?.addEventListener('click', () => {
    openInstallProtocolModal({
      onInstalled: async () => {
        await loadProtocols(pane, ctx);
      },
    });
  });
  pane.querySelector('#protoRefreshBtn')?.addEventListener('click', () => loadProtocols(pane, ctx));
  pane.querySelectorAll('[data-proto-row]').forEach((tr) => {
    tr.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      const k = tr.getAttribute('data-proto-row');
      protoUi.expandedKey = protoUi.expandedKey === k ? null : k;
      renderCommProtocol(pane, ctx);
    });
  });
  pane.querySelectorAll('[data-configure-proto]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const choice = btn.getAttribute('data-is-builtin') === '1'
        ? btn.getAttribute('data-proto-id')
        : btn.getAttribute('data-configure-proto');
      window.__mergePreselectProtocol = choice;
      showToast(`Opening Communication & Tags with ${choice} selected.`);
      ctx?.setView?.('collectors');
    });
  });
}
