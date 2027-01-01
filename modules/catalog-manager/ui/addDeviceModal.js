// MERGE AI SCADA SYSTEM BUILDER — Add Device to Catalog (with Optional CSV) Modal
// WinCC TIA Portal design system, vanilla ES module, zero XSS.

import { escHtml, downloadFile } from '../../../js/utils.js';
import { showToast } from '../../../js/store.js';
import { winccIcon } from '../../../js/wincc-icons.js';

const MODAL_ID = 'tiaAddDeviceModalBackdrop';
let activeModalCleanup = null;

const SAMPLE_MODBUS_CSV = [
  'name,address,addressing,data_type,unit,access,scale,notes',
  'Motor Speed Feedback,40001,one_based,uint16,RPM,Read Only,1,Actual measured motor shaft speed',
  'Motor Current,40002,one_based,uint16,A,Read Only,0.1,RMS phase output current',
  'Frequency Setpoint,40010,one_based,uint16,Hz,Read / Write,0.01,Target output frequency setpoint',
  'Torque Limit,40011,one_based,uint16,%,Read / Write,0.1,Adjustable drive torque limit',
  'Drive Command Word,40020,one_based,uint16,,Write Only,1,Start/Stop/Reset control command register',
  'Fault Reset Trigger,40021,one_based,uint16,,Write Only,1,Write 1 to clear latched drive faults',
].join('\n');

const SAMPLE_S7_CSV = [
  'name,address,data_type,unit,access,scale,notes',
  'Line Speed Feedback,DB1.DBD0,float32,m/min,Read Only,1,Measured conveyor speed',
  'Zone Temperature,DB1.DBW4,int16,degC,Read Only,0.1,Process temperature sensor',
  'Speed Setpoint,DB1.DBD8,float32,m/min,Read/Write,1,Target line speed setpoint',
  'Mode Select,DB1.DBW12,uint16,,Read/Write,1,0=Manual 1=Auto',
  'Cycle Start Command,DB1.DBX14.0,bool,,Write Only,1,Pulse true to start cycle',
  'Alarm Reset Command,DB1.DBX14.1,bool,,Write Only,1,Pulse true to acknowledge fault',
].join('\n');

const SAMPLE_OPCUA_CSV = [
  'name,address,data_type,unit,access,scale,notes',
  'Reactor Temperature,ns=2;s=Reactor.TempPV,float32,degC,Read Only,1,Live temperature sensor',
  'Reactor Pressure,ns=2;s=Reactor.PressPV,float32,bar,Read Only,1,Live pressure transmitter',
  'Temperature Setpoint,ns=2;s=Reactor.TempSP,float32,degC,Read/Write,1,PID controller setpoint',
  'Valve Position SP,ns=2;s=Reactor.ValveSP,float32,%,Read/Write,1,Control valve target opening',
  'Batch Start Trigger,ns=2;s=Reactor.CmdStart,bool,,Write Only,1,Start new batch sequence',
  'Emergency Stop Reset,ns=2;s=Reactor.CmdReset,bool,,Write Only,1,Reset interlock latch',
].join('\n');

function inferClientAutoInterface(protocolValue, protocolOptions) {
  const raw = String(protocolValue || '').trim();
  if (!raw) return 'Ethernet';
  const low = raw.toLowerCase();

  if (Array.isArray(protocolOptions)) {
    const match = protocolOptions.find((p) => {
      const n = String(p?.name || '').trim().toLowerCase();
      const c = String(p?.code || '').trim().toLowerCase();
      return n === low || c === low;
    });
    if (match?.defaultInterface?.name) {
      return match.defaultInterface.name;
    }
  }

  const upper = raw.toUpperCase();
  if (
    upper.includes('RTU') ||
    upper.includes('ASCII') ||
    upper.includes('RS-485') ||
    upper.includes('RS485') ||
    upper.includes('SERIAL') ||
    upper.includes('MSTP') ||
    upper.includes('MS/TP')
  ) {
    return 'RS-485';
  }
  if (upper.includes('ETHERCAT')) return 'EtherCAT';
  if (upper.includes('MP-BUS') || upper.includes('MP_BUS') || upper.includes('MPBUS')) return 'MP-Bus';
  return 'Ethernet';
}

function resolveAccessBadge(pt) {
  const r = Boolean(pt?.readAllowed);
  const w = Boolean(pt?.writeAllowed);
  if (r && w) return { label: 'Read / Write', cls: 'rw' };
  if (w) return { label: 'Write Only', cls: 'warn' };
  return { label: 'Read Only', cls: 'ok' };
}

function pickSampleCsvForProtocol(protocolValue) {
  const upper = String(protocolValue || '').trim().toUpperCase();
  if (upper.includes('S7')) {
    return { fileName: 'sample-s7-registers.csv', content: SAMPLE_S7_CSV };
  }
  if (upper.includes('OPC')) {
    return { fileName: 'sample-opcua-nodes.csv', content: SAMPLE_OPCUA_CSV };
  }
  return { fileName: 'sample-device-registers.csv', content: SAMPLE_MODBUS_CSV };
}

/**
 * Open the WinCC TIA Portal "Add Device to Catalog (with CSV)" modal.
 * @param {{ onSaved?: (result: any) => void | Promise<void> }} [opts]
 */
export function openAddDeviceModal({ onSaved } = {}) {
  if (typeof activeModalCleanup === 'function') {
    activeModalCleanup();
  }
  const existing = document.getElementById(MODAL_ID);
  if (existing) existing.remove();

  const state = {
    options: { types: [], brands: [], protocols: [], interfaces: [] },
    csvText: '',
    fileName: '',
    preview: null,
    previewLoading: false,
    previewError: '',
    previewSeq: 0,
    saving: false,
    advOpen: false,
    protoDebounceTimer: null,
  };

  const backdrop = document.createElement('div');
  backdrop.id = MODAL_ID;
  backdrop.className = 'tia-modal-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-labelledby', 'addDevModalTitle');

  backdrop.innerHTML = `
    <div class="tia-modal">
      <div class="tia-modal-head">
        <span class="tia-modal-title" id="addDevModalTitle">
          ${winccIcon('catalog', 14)}
          <span>Add New Device to Catalog</span>
        </span>
        <button type="button" class="tia-modal-close" id="addDevCloseBtn" title="Close (Esc)" aria-label="Close">
          ${winccIcon('close', 12)}
        </button>
      </div>

      <div class="tia-modal-body">
        <div id="addDevErrorSlot"></div>

        <section class="tia-fieldset" style="margin-bottom:0;">
          <div class="tia-fieldset-title">
            <span style="display:inline-flex;align-items:center;gap:5px;">
              ${winccIcon('devices', 13)}
              <span>Device Identity (4 Fields)</span>
            </span>
            <span class="tia-badge info">Pick existing or type new</span>
          </div>

          <div class="tia-field-grid-2">
            <div class="tia-field">
              <label class="tia-field-label" for="addDevTypeInput">
                <span>Device Type <span class="tia-field-req">*</span></span>
              </label>
              <input class="tia-input" id="addDevTypeInput" list="addDevTypeList" type="text" autocomplete="off" placeholder="e.g. VFD, PLC, Energy Meter, Sensor" />
              <datalist id="addDevTypeList"></datalist>
            </div>

            <div class="tia-field">
              <label class="tia-field-label" for="addDevBrandInput">
                <span>Brand <span class="tia-field-req">*</span></span>
              </label>
              <input class="tia-input" id="addDevBrandInput" list="addDevBrandList" type="text" autocomplete="off" placeholder="e.g. ABB, Siemens, Delta, Schneider" />
              <datalist id="addDevBrandList"></datalist>
            </div>

            <div class="tia-field">
              <label class="tia-field-label" for="addDevModelInput">
                <span>Model <span class="tia-field-req">*</span></span>
              </label>
              <input class="tia-input" id="addDevModelInput" type="text" autocomplete="off" placeholder="e.g. ACS580, S7-1200" />
            </div>

            <div class="tia-field">
              <label class="tia-field-label" for="addDevProtoInput">
                <span>Protocol <span class="tia-field-req">*</span></span>
              </label>
              <input class="tia-input" id="addDevProtoInput" list="addDevProtoList" type="text" autocomplete="off" placeholder="e.g. Modbus RTU (RS-485), Modbus TCP, Siemens S7" />
              <datalist id="addDevProtoList"></datalist>
              <div class="tia-field-hint" id="addDevAutoIfaceHint">Auto interface: Ethernet</div>
            </div>
          </div>

          <div style="margin-top:8px;display:flex;flex-direction:column;gap:6px;">
            <button type="button" class="tia-collapse-toggle" id="addDevAdvToggle" aria-expanded="false">
              <span id="addDevAdvChevron" style="display:inline-flex;">${winccIcon('chevron-right', 11)}</span>
              <span>Advanced (Optional Interface / Notes)</span>
            </button>

            <div id="addDevAdvPanel" class="tia-field-grid-2" hidden>
              <div class="tia-field">
                <label class="tia-field-label" for="addDevIfaceInput">
                  <span>Physical Interface (Optional)</span>
                </label>
                <input class="tia-input" id="addDevIfaceInput" list="addDevIfaceList" type="text" autocomplete="off" placeholder="Leave blank for auto interface" />
                <datalist id="addDevIfaceList"></datalist>
              </div>

              <div class="tia-field">
                <label class="tia-field-label" for="addDevNotesInput">
                  <span>Notes (Optional)</span>
                </label>
                <input class="tia-input" id="addDevNotesInput" type="text" autocomplete="off" placeholder="Optional manual reference or notes" />
              </div>
            </div>
          </div>
        </section>

        <section class="tia-fieldset" style="margin-bottom:0;">
          <div class="tia-fieldset-title">
            <span style="display:inline-flex;align-items:center;gap:5px;">
              ${winccIcon('properties', 13)}
              <span>Register Map CSV (Optional)</span>
            </span>
            <button type="button" class="tia-btn sm" id="addDevSampleCsvBtn" title="Download sample CSV with Read Only, Write Only, and Read / Write points">
              ${winccIcon('download', 11)}
              <span>Download Sample CSV</span>
            </button>
          </div>

          <div class="tia-dropzone" id="addDevCsvDropzone">
            <input type="file" id="addDevCsvFileInput" accept=".csv,text/csv" style="display:none;" />
            <div class="tia-dropzone-actions">
              <button type="button" class="tia-btn" id="addDevChooseCsvBtn">
                ${winccIcon('folder-open', 12)}
                <span>Choose CSV File</span>
              </button>
              <span class="tia-dropzone-sub" id="addDevDropLabel">or drag &amp; drop a register map <code>.csv</code> here (Read Only, Write Only, Read / Write)</span>
            </div>
          </div>

          <div id="addDevCsvPreviewSlot" style="margin-top:8px;"></div>
        </section>
      </div>

      <div class="tia-modal-foot">
        <button type="button" class="tia-btn" id="addDevCancelBtn">Cancel</button>
        <button type="button" class="tia-btn primary" id="addDevSaveBtn">
          ${winccIcon('save', 12)}
          <span>Save to Catalog</span>
        </button>
      </div>
    </div>
  `;

  document.body.appendChild(backdrop);

  const typeInput = backdrop.querySelector('#addDevTypeInput');
  const brandInput = backdrop.querySelector('#addDevBrandInput');
  const modelInput = backdrop.querySelector('#addDevModelInput');
  const protoInput = backdrop.querySelector('#addDevProtoInput');
  const ifaceInput = backdrop.querySelector('#addDevIfaceInput');
  const notesInput = backdrop.querySelector('#addDevNotesInput');
  const autoIfaceHint = backdrop.querySelector('#addDevAutoIfaceHint');
  const advToggle = backdrop.querySelector('#addDevAdvToggle');
  const advChevron = backdrop.querySelector('#addDevAdvChevron');
  const advPanel = backdrop.querySelector('#addDevAdvPanel');
  const errorSlot = backdrop.querySelector('#addDevErrorSlot');
  const dropzone = backdrop.querySelector('#addDevCsvDropzone');
  const fileInput = backdrop.querySelector('#addDevCsvFileInput');
  const chooseCsvBtn = backdrop.querySelector('#addDevChooseCsvBtn');
  const sampleCsvBtn = backdrop.querySelector('#addDevSampleCsvBtn');
  const dropLabel = backdrop.querySelector('#addDevDropLabel');
  const previewSlot = backdrop.querySelector('#addDevCsvPreviewSlot');
  const closeBtn = backdrop.querySelector('#addDevCloseBtn');
  const cancelBtn = backdrop.querySelector('#addDevCancelBtn');
  const saveBtn = backdrop.querySelector('#addDevSaveBtn');

  function setError(message) {
    if (!message) {
      errorSlot.innerHTML = '';
      return;
    }
    errorSlot.innerHTML = `
      <div class="tia-alert-banner crit" role="alert" style="margin-bottom:0;">
        <span style="display:inline-flex;align-items:center;gap:6px;">
          ${winccIcon('error', 14)}
          <span>${escHtml(message)}</span>
        </span>
      </div>`;
  }

  function updateAutoInterfaceHint() {
    const inferred = inferClientAutoInterface(protoInput.value, state.options.protocols);
    autoIfaceHint.textContent = `Auto interface: ${inferred}`;
  }

  function updateSaveButtonState() {
    const disabled = state.saving || state.previewLoading || Boolean(state.csvText && state.previewError);
    saveBtn.disabled = disabled;
    cancelBtn.disabled = state.saving;
    closeBtn.disabled = state.saving;
    saveBtn.innerHTML = state.saving
      ? `${winccIcon('refresh', 12)}<span>Saving…</span>`
      : `${winccIcon('save', 12)}<span>Save to Catalog</span>`;
  }

  function renderCsvPreview() {
    if (!state.csvText) {
      dropLabel.innerHTML = 'or drag &amp; drop a register map <code>.csv</code> here (Read Only, Write Only, Read / Write)';
      previewSlot.innerHTML = '';
      updateSaveButtonState();
      return;
    }

    dropLabel.innerHTML = `Attached: <strong class="mono">${escHtml(state.fileName || 'upload.csv')}</strong>`;

    if (state.previewLoading) {
      previewSlot.innerHTML = `
        <div class="tia-alert-banner info" style="margin-bottom:0;">
          <span style="display:inline-flex;align-items:center;gap:6px;">
            ${winccIcon('refresh', 13)}
            <span>Parsing and validating register CSV (${escHtml(state.fileName || 'upload.csv')})…</span>
          </span>
        </div>`;
      updateSaveButtonState();
      return;
    }

    if (state.previewError) {
      previewSlot.innerHTML = `
        <div class="tia-alert-banner crit" role="alert" style="margin-bottom:0;">
          <span style="display:inline-flex;align-items:center;gap:6px;">
            ${winccIcon('error', 14)}
            <span>${escHtml(state.previewError)}</span>
          </span>
          <button type="button" class="tia-btn sm" id="addDevClearCsvBtn">
            ${winccIcon('close', 11)}
            <span>Remove CSV</span>
          </button>
        </div>`;
      previewSlot.querySelector('#addDevClearCsvBtn')?.addEventListener('click', clearCsv);
      updateSaveButtonState();
      return;
    }

    const p = state.preview;
    if (!p) {
      previewSlot.innerHTML = '';
      updateSaveButtonState();
      return;
    }

    const acc = p.accessSummary || { readOnly: 0, writeOnly: 0, readWrite: 0 };
    const warnings = Array.isArray(p.warnings) ? p.warnings : [];
    const samplePoints = Array.isArray(p.samplePoints) ? p.samplePoints : [];

    previewSlot.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:6px;">
        <div class="tia-modal-summary-bar">
          <div class="tia-modal-summary-badges">
            <span class="tia-badge info">${Number(p.totalPoints || 0).toLocaleString()} Points</span>
            <span class="tia-badge ok">Read Only: ${Number(acc.readOnly || 0).toLocaleString()}</span>
            <span class="tia-badge warn">Write Only: ${Number(acc.writeOnly || 0).toLocaleString()}</span>
            <span class="tia-badge rw">Read / Write: ${Number(acc.readWrite || 0).toLocaleString()}</span>
            ${p.format ? `<span class="tia-badge info">Format: ${escHtml(p.format)}</span>` : ''}
          </div>
          <button type="button" class="tia-btn sm" id="addDevClearCsvBtn" title="Remove attached CSV and save device identity only">
            ${winccIcon('close', 11)}
            <span>Clear CSV</span>
          </button>
        </div>

        ${warnings.length ? `
          <div class="tia-alert-banner warn" style="margin-bottom:0;align-items:flex-start;flex-direction:column;gap:3px;">
            <div style="display:inline-flex;align-items:center;gap:5px;font-weight:700;">
              ${winccIcon('warning', 13)}
              <span>CSV Validation Warnings (${warnings.length})</span>
            </div>
            <ul style="margin:0;padding-left:18px;font-size:10.5px;">
              ${warnings.slice(0, 6).map((w) => `<li>${escHtml(w)}</li>`).join('')}
              ${warnings.length > 6 ? `<li>…and ${warnings.length - 6} more warning(s)</li>` : ''}
            </ul>
          </div>` : ''}

        <div class="tia-modal-preview-wrap">
          <table class="tia-grid" style="border:none;">
            <thead>
              <tr>
                <th>Point Name</th>
                <th>Address</th>
                <th>Type</th>
                <th>Access</th>
                <th>Unit</th>
                <th>Scale</th>
              </tr>
            </thead>
            <tbody>
              ${samplePoints.map((pt) => {
                const badge = resolveAccessBadge(pt);
                const scaleStr = `x ${pt.scale ?? 1}${pt.offset ? ` (+${pt.offset})` : ''}`;
                return `
                  <tr>
                    <td><strong>${escHtml(pt.name)}</strong></td>
                    <td class="mono">${escHtml(pt.displayAddress || pt.address || '—')}</td>
                    <td class="mono">${escHtml(pt.dataType || '—')}</td>
                    <td><span class="tia-badge ${badge.cls}">${badge.label}</span></td>
                    <td class="mono">${escHtml(pt.unit || '—')}</td>
                    <td class="mono">${escHtml(scaleStr)}</td>
                  </tr>`;
              }).join('') || '<tr><td colspan="6" style="text-align:center;padding:10px;color:#596678;">No preview rows returned.</td></tr>'}
            </tbody>
          </table>
        </div>

        ${p.truncated ? `<div class="tia-field-hint">Showing first ${samplePoints.length.toLocaleString()} of ${Number(p.totalPoints || 0).toLocaleString()} register points. All points will be saved.</div>` : ''}
      </div>
    `;

    previewSlot.querySelector('#addDevClearCsvBtn')?.addEventListener('click', clearCsv);
    updateSaveButtonState();
  }

  function clearCsv() {
    state.csvText = '';
    state.fileName = '';
    state.preview = null;
    state.previewError = '';
    state.previewLoading = false;
    state.previewSeq += 1;
    fileInput.value = '';
    renderCsvPreview();
  }

  function resolveMatchedProtocolCode(protocolValue) {
    const low = String(protocolValue || '').trim().toLowerCase();
    if (!low || !Array.isArray(state.options?.protocols)) return null;
    const match = state.options.protocols.find((p) => {
      const n = String(p?.name || '').trim().toLowerCase();
      const c = String(p?.code || '').trim().toLowerCase();
      return n === low || c === low;
    });
    return match?.code || null;
  }

  async function requestCsvPreview() {
    if (!state.csvText) return;
    const seq = ++state.previewSeq;
    state.previewLoading = true;
    state.previewError = '';
    renderCsvPreview();

    try {
      const protoText = protoInput.value.trim() || 'Modbus TCP';
      const matchedCode = resolveMatchedProtocolCode(protoText);
      const previewPayload = {
        csvText: state.csvText,
        protocol: protoText,
        fileName: state.fileName || 'upload.csv',
      };
      if (matchedCode) previewPayload.protocolCode = matchedCode;

      const res = await fetch('/api/v1/catalog/csv/preview', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(previewPayload),
      });
      const data = await res.json().catch(() => ({}));
      if (seq !== state.previewSeq || !backdrop.isConnected) return;
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `CSV preview failed (HTTP ${res.status}).`);
      }
      state.preview = data;
      state.previewError = '';
    } catch (err) {
      if (seq !== state.previewSeq || !backdrop.isConnected) return;
      state.preview = null;
      state.previewError = err?.message || 'Failed to parse CSV file.';
    } finally {
      if (seq === state.previewSeq && backdrop.isConnected) {
        state.previewLoading = false;
        renderCsvPreview();
      }
    }
  }

  async function handleCsvFile(file) {
    if (!file) return;
    setError('');
    try {
      const text = await file.text();
      if (!text.trim()) {
        state.csvText = '';
        state.fileName = '';
        state.preview = null;
        state.previewError = 'Selected CSV file is empty.';
        setError('Selected CSV file is empty.');
        renderCsvPreview();
        return;
      }
      state.csvText = text;
      state.fileName = file.name || 'upload.csv';
      await requestCsvPreview();
    } catch (err) {
      setError(err?.message || 'Unable to read selected CSV file.');
    }
  }

  function populateDatalists(options) {
    const typeList = backdrop.querySelector('#addDevTypeList');
    const brandList = backdrop.querySelector('#addDevBrandList');
    const protoList = backdrop.querySelector('#addDevProtoList');
    const ifaceList = backdrop.querySelector('#addDevIfaceList');

    const types = Array.isArray(options?.types) ? options.types : [];
    const brands = Array.isArray(options?.brands) ? options.brands : [];
    const protocols = Array.isArray(options?.protocols) ? options.protocols : [];
    const interfaces = Array.isArray(options?.interfaces) ? options.interfaces : [];

    state.options = { types, brands, protocols, interfaces };

    if (typeList) {
      typeList.innerHTML = types.map((t) => `<option value="${escHtml(t.name)}"></option>`).join('');
    }
    if (brandList) {
      brandList.innerHTML = brands.map((b) => `<option value="${escHtml(b.name)}"></option>`).join('');
    }
    if (protoList) {
      protoList.innerHTML = protocols.map((p) => `<option value="${escHtml(p.name)}"></option>`).join('');
    }
    if (ifaceList) {
      ifaceList.innerHTML = interfaces.map((i) => `<option value="${escHtml(i.name)}"></option>`).join('');
    }
    updateAutoInterfaceHint();
  }

  async function loadOptions() {
    try {
      const res = await fetch('/api/v1/catalog/options', { credentials: 'same-origin' });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok && backdrop.isConnected) {
        populateDatalists(data);
      }
    } catch {
      // Non-fatal: users can still type values freely into all 4 fields.
    }
  }

  function cleanupModal() {
    clearTimeout(state.protoDebounceTimer);
    document.removeEventListener('keydown', onKeyDown);
    if (activeModalCleanup === cleanupModal) {
      activeModalCleanup = null;
    }
    backdrop.remove();
  }

  function closeModal() {
    if (state.saving) return;
    cleanupModal();
  }

  activeModalCleanup = cleanupModal;

  function onKeyDown(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeModal();
    }
  }

  async function handleSave() {
    if (state.saving || state.previewLoading) return;
    setError('');

    const deviceType = typeInput.value.trim();
    const brand = brandInput.value.trim();
    const model = modelInput.value.trim();
    const protocol = protoInput.value.trim();
    const interfaceName = ifaceInput.value.trim();
    const notes = notesInput.value.trim();

    if (!deviceType) {
      setError('Device Type is required (e.g. VFD, PLC, Energy Meter, Sensor).');
      typeInput.focus();
      return;
    }
    if (!brand) {
      setError('Brand is required (e.g. ABB, Siemens, Delta, Schneider).');
      brandInput.focus();
      return;
    }
    if (!model) {
      setError('Model is required (e.g. ACS580, S7-1200).');
      modelInput.focus();
      return;
    }
    if (!protocol) {
      setError('Protocol is required (e.g. Modbus RTU (RS-485), Modbus TCP, Siemens S7).');
      protoInput.focus();
      return;
    }
    if (state.csvText && state.previewError) {
      setError('Please fix or clear the attached CSV before saving.');
      return;
    }

    const matchedProtoCode = resolveMatchedProtocolCode(protocol);
    const payload = {
      deviceType,
      brand,
      model,
      protocol,
    };
    if (matchedProtoCode) payload.protocolCode = matchedProtoCode;
    if (interfaceName) payload.interfaceName = interfaceName;
    if (notes) payload.notes = notes;
    if (state.csvText) {
      payload.csvText = state.csvText;
      payload.fileName = state.fileName || 'upload.csv';
    }

    state.saving = true;
    updateSaveButtonState();

    try {
      const res = await fetch('/api/v1/catalog/devices', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `Failed to save device (HTTP ${res.status}).`);
      }

      const ptCount = Number(data?.created?.pointCount || 0);
      const toastMsg = ptCount > 0
        ? `Added ${brand} ${model} to Catalog with ${ptCount.toLocaleString()} register points.`
        : `Added ${brand} ${model} to Device Catalog.`;

      state.saving = false;
      closeModal();
      showToast(toastMsg);
      if (typeof onSaved === 'function') {
        await onSaved(data);
      }
    } catch (err) {
      state.saving = false;
      if (backdrop.isConnected) {
        setError(err?.message || 'Unexpected error while saving device to catalog.');
        updateSaveButtonState();
      }
    }
  }

  // Event wiring
  document.addEventListener('keydown', onKeyDown);
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeModal();
  });
  closeBtn.addEventListener('click', closeModal);
  cancelBtn.addEventListener('click', closeModal);
  saveBtn.addEventListener('click', handleSave);

  advToggle.addEventListener('click', () => {
    state.advOpen = !state.advOpen;
    advPanel.hidden = !state.advOpen;
    advToggle.setAttribute('aria-expanded', state.advOpen ? 'true' : 'false');
    advChevron.innerHTML = winccIcon(state.advOpen ? 'chevron-down' : 'chevron-right', 11);
  });

  protoInput.addEventListener('input', () => {
    updateAutoInterfaceHint();
    if (state.csvText) {
      clearTimeout(state.protoDebounceTimer);
      state.protoDebounceTimer = setTimeout(() => {
        requestCsvPreview();
      }, 250);
    }
  });

  chooseCsvBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (file) handleCsvFile(file);
  });

  sampleCsvBtn.addEventListener('click', () => {
    const sample = pickSampleCsvForProtocol(protoInput.value);
    downloadFile(sample.fileName, sample.content, 'text/csv;charset=utf-8');
    showToast(`Downloaded ${sample.fileName} (Read Only, Write Only, Read / Write sample).`);
  });

  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('is-dragover');
  });
  dropzone.addEventListener('dragleave', (e) => {
    if (!dropzone.contains(e.relatedTarget)) {
      dropzone.classList.remove('is-dragover');
    }
  });
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('is-dragover');
    const file = e.dataTransfer?.files?.[0];
    if (file) handleCsvFile(file);
  });

  // Allow Enter inside single-line text inputs to submit cleanly
  [typeInput, brandInput, modelInput, protoInput, ifaceInput, notesInput].forEach((inp) => {
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleSave();
      }
    });
  });

  updateAutoInterfaceHint();
  updateSaveButtonState();
  loadOptions();
  typeInput.focus();
}
