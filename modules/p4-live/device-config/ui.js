// Pure Presentation & View-State Layer for P4 Live · Device Config Module.
// STRICTLY imports ONLY from ../contracts/hostBridge.js and ./api.js.
// ZERO /js/store.js imports, ZERO sibling module imports, ZERO raw fetch().

import {
  bindProjectSelector,
  buildProjectBannerHtml,
  ensureP4LiveShellStyles,
  escHtml,
  resolveActiveProject,
} from '../contracts/hostBridge.js';

import {
  addCustomColumn,
  createDevice,
  deleteCustomColumn,
  deleteDevice,
  fetchCatalogOverview,
  fetchCommunicationDrivers,
  fetchDeviceConfig,
  fetchProtocols,
  fetchTagLimit,
  updateDevice,
  updateTagLimit,
} from './api.js';

const PANE_STATES = new WeakMap();
const MAX_CUSTOM_COLUMNS = 50;

const STANDARD_PROTOCOLS = Object.freeze([
  { id: 'modbus-tcp', label: 'Modbus TCP (modbus-tcp)' },
  { id: 'modbus-rtu', label: 'Modbus RTU / RS-485 (modbus-rtu)' },
  { id: 'modbus-ascii', label: 'Modbus ASCII (modbus-ascii)' },
  { id: 'siemens-s7', label: 'Siemens S7 (siemens-s7)' },
  { id: 'opc-ua-native', label: 'OPC UA (opc-ua-native)' },
  { id: 'bacnet-mstp', label: 'BACnet MS/TP (bacnet-mstp)' },
  { id: 'dnp3-tcp', label: 'DNP3 over IP (dnp3-tcp)' },
  { id: 'dnp3-serial', label: 'DNP3 Serial / RS-485 (dnp3-serial)' },
  { id: 'ethernet-ip', label: 'EtherNet/IP (ethernet-ip)' },
  { id: 'slmp-tcp', label: 'Mitsubishi SLMP / MC (slmp-tcp)' },
  { id: 'ethercat', label: 'EtherCAT (ethercat)' },
  { id: 'raw-tcp', label: 'Raw TCP (raw-tcp)' },
  { id: 'mqtt', label: 'MQTT / MQTTS (mqtt)' },
  { id: 'tcp-json', label: 'NGX JSON Lines (tcp-json)' },
]);

const STANDARD_BAUD_RATES = Object.freeze([
  300, 600, 1200, 2400, 4800, 9600, 14400, 19200, 38400, 57600, 115200, 230400, 460800, 921600,
]);

const INTEGER_FIELDS = Object.freeze([
  'slave_id',
  'port',
  'baud_rate',
  'data_bits',
  'stop_bits',
  'response_timeout_ms',
  'inter_request_gap_ms',
  'read_retries',
  'backoff_ms',
]);

function isAbortError(err) {
  return err?.name === 'AbortError' || err?.code === 20;
}

function abortAndClear(st, key) {
  if (st[key]) {
    try {
      st[key].abort();
    } catch {
      /* ignore abort error */
    }
    st[key] = null;
  }
}

function clearTimer(st, key) {
  if (st[key] !== null && st[key] !== undefined) {
    clearTimeout(st[key]);
    st[key] = null;
  }
}

function isWriteDisabled(st) {
  return st.role === 'viewer' || st.ctx?.isAdmin === false;
}

function getReadOnlyTitle(st) {
  if (st.role === 'viewer') return 'Viewer role — Read Only';
  if (st.ctx?.isAdmin === false) return 'Admin privilege required to modify device configuration';
  return '';
}

function isDeviceComplete(dev) {
  if (!dev) return false;
  if (dev.configuration_status) return dev.configuration_status === 'complete';
  return dev.is_complete === true;
}

function getDeviceHost(dev) {
  return dev?.device_host ?? dev?.host ?? null;
}

function getDeviceTagCount(dev) {
  return Number(dev?.tag_count ?? dev?.tags_count ?? 0);
}

function displayCell(val) {
  if (val === null || val === undefined || val === '') {
    return '<span style="color:var(--text-muted);">—</span>';
  }
  return escHtml(String(val));
}

function emptyDeviceDraft() {
  return {
    id: null,
    revision: null,
    device_name: '',
    device_type: '',
    brand: '',
    model: '',
    protocol: '',
    slave_id: '',
    device_host: '',
    port: '',
    com_port: '',
    baud_rate: '',
    parity: '',
    data_bits: '',
    stop_bits: '',
    response_timeout_ms: '',
    inter_request_gap_ms: '',
    read_retries: '',
    backoff_ms: '',
    enabled: 'true',
    custom_values: {},
  };
}

function deviceToDraft(dev) {
  return {
    id: dev.id ?? null,
    revision: dev.revision ?? null,
    device_name: dev.device_name ?? '',
    device_type: dev.device_type ?? '',
    brand: dev.brand ?? '',
    model: dev.model ?? '',
    protocol: dev.protocol ?? '',
    slave_id: dev.slave_id ?? '',
    device_host: getDeviceHost(dev) ?? '',
    port: dev.port ?? '',
    com_port: dev.com_port ?? '',
    baud_rate: dev.baud_rate ?? '',
    parity: dev.parity ?? '',
    data_bits: dev.data_bits ?? '',
    stop_bits: dev.stop_bits ?? '',
    response_timeout_ms: dev.response_timeout_ms ?? '',
    inter_request_gap_ms: dev.inter_request_gap_ms ?? '',
    read_retries: dev.read_retries ?? '',
    backoff_ms: dev.backoff_ms ?? '',
    enabled: dev.enabled === false || dev.enabled === 0 ? 'false' : 'true',
    custom_values: { ...(dev.custom_values || {}) },
  };
}

function extractCustomColumns(payload) {
  const list = Array.isArray(payload?.custom_columns)
    ? payload.custom_columns
    : Array.isArray(payload?.customColumns)
      ? payload.customColumns
      : [];
  return list.map((c) => ({
    id: String(c.id || c.key || ''),
    key: String(c.key || c.col_key || c.id || ''),
    label: String(c.label || c.key || c.id || ''),
    revision: c.revision ?? null,
  }));
}

function getFilteredDevices(st) {
  const q = String(st.searchQuery || '').trim().toLowerCase();
  const status = st.statusFilter || 'all';
  return st.devices.filter((dev) => {
    const complete = isDeviceComplete(dev);
    if (status === 'complete' && !complete) return false;
    if (status === 'incomplete' && complete) return false;
    if (!q) return true;

    const parts = [
      dev.device_name,
      dev.device_type,
      dev.brand,
      dev.model,
      dev.protocol,
      getDeviceHost(dev),
      dev.port,
      dev.slave_id,
      dev.com_port,
      dev.baud_rate,
    ];
    if (dev.custom_values && typeof dev.custom_values === 'object') {
      for (const val of Object.values(dev.custom_values)) {
        if (val !== null && val !== undefined) parts.push(val);
      }
    }
    return parts.some((p) => p !== null && p !== undefined && String(p).toLowerCase().includes(q));
  });
}

function syncEditDeviceFromForm(formEl, st) {
  if (!formEl || !st.editDevice) return;
  const ed = st.editDevice;
  const namedFields = [
    'device_name',
    'device_type',
    'brand',
    'model',
    'protocol',
    'device_host',
    'com_port',
    'parity',
    'enabled',
    ...INTEGER_FIELDS,
  ];
  for (const field of namedFields) {
    const el = formEl.querySelector(`[name="${field}"]`);
    if (el) {
      ed[field] = el.value;
    }
  }
  const nextCustom = { ...(ed.custom_values || {}) };
  formEl.querySelectorAll('[data-dc-custom-input]').forEach((el) => {
    const colId = el.dataset.dcCustomInput;
    if (colId) {
      nextCustom[colId] = el.value;
    }
  });
  ed.custom_values = nextCustom;
}

function readDeviceFormPayload(formEl, st) {
  const draft = st.editDevice;
  const values = {};

  const textFields = [
    'device_name',
    'device_type',
    'brand',
    'model',
    'protocol',
    'device_host',
    'com_port',
    'parity',
  ];

  for (const field of textFields) {
    const el = formEl.querySelector(`[name="${field}"]`);
    const raw = el ? el.value.trim() : '';
    values[field] = raw === '' ? null : raw;
  }

  if (!values.device_name) {
    throw new Error('Device Name is required.');
  }

  for (const field of INTEGER_FIELDS) {
    const el = formEl.querySelector(`[name="${field}"]`);
    const raw = el ? el.value.trim() : '';
    if (raw === '') {
      values[field] = null;
    } else {
      const n = Number(raw);
      if (!Number.isInteger(n)) {
        throw new Error(`${field}: enter a valid integer or leave blank.`);
      }
      values[field] = n;
    }
  }

  const enabledEl = formEl.querySelector('[name="enabled"]');
  values.enabled = enabledEl ? enabledEl.value !== 'false' : true;

  const customInputMap = new Map();
  formEl.querySelectorAll('[data-dc-custom-input]').forEach((el) => {
    const colId = el.dataset.dcCustomInput;
    if (colId) {
      customInputMap.set(colId, el.value);
    }
  });
  const customValues = {};
  for (const col of st.customColumns) {
    const raw = customInputMap.has(col.id) ? customInputMap.get(col.id) : '';
    customValues[col.id] = raw === '' ? null : raw;
  }
  values.custom_values = customValues;

  return {
    isUpdate: Boolean(draft?.id),
    id: draft?.id || null,
    revision: draft?.revision ?? null,
    values,
  };
}

function setFeedback(pane, st, type, message, autoHideMs = 0) {
  if (st.destroyed) return;
  clearTimer(st, 'feedbackTimer');
  st.feedback = message ? { type, message } : null;
  renderFeedbackSlot(pane, st);

  if (message && autoHideMs > 0) {
    st.feedbackTimer = setTimeout(() => {
      if (st.destroyed) return;
      st.feedback = null;
      renderFeedbackSlot(pane, st);
    }, autoHideMs);
  }
}

function renderFeedbackSlot(pane, st) {
  const slot = pane.querySelector('[data-dc-feedback]');
  if (!slot) return;
  if (!st.feedback?.message) {
    slot.innerHTML = '';
    return;
  }
  const cls = st.feedback.type === 'ok' ? 'p4-live-ok' : 'p4-live-err';
  slot.innerHTML = `
    <div class="${cls}" role="${st.feedback.type === 'ok' ? 'status' : 'alert'}" style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;">
      <span>${escHtml(st.feedback.message)}</span>
      <button type="button" class="btn sm" data-dc-fb-close aria-label="Dismiss message" style="height:20px;padding:0 6px;">×</button>
    </div>`;
}

function renderHeaderState(pane, st) {
  const total = st.devices.length;
  const completeCount = st.devices.filter(isDeviceComplete).length;
  const incompleteCount = Math.max(0, total - completeCount);

  const chipsEl = pane.querySelector('[data-dc-header-chips]');
  if (chipsEl) {
    chipsEl.innerHTML = `
      <span class="chip cyan num">${total} ${total === 1 ? 'device' : 'devices'}</span>
      <span class="chip ok num">${completeCount} Complete</span>
      <span class="chip ${incompleteCount > 0 ? 'warn' : ''} num">${incompleteCount} Incomplete</span>`;
  }

  const readOnly = isWriteDisabled(st);
  const roTitle = getReadOnlyTitle(st);
  const addDevBtn = pane.querySelector('[data-dc-add-dev]');
  if (addDevBtn) {
    addDevBtn.disabled = readOnly || st.busy || !st.projectId;
    addDevBtn.title = readOnly ? roTitle : 'Add a new draft device instance';
  }
  const addColBtn = pane.querySelector('[data-dc-add-col]');
  if (addColBtn) {
    addColBtn.disabled = readOnly || st.busy || !st.projectId || st.customColumns.length >= MAX_CUSTOM_COLUMNS;
    addColBtn.title = readOnly
      ? roTitle
      : st.customColumns.length >= MAX_CUSTOM_COLUMNS
        ? `Maximum ${MAX_CUSTOM_COLUMNS} custom columns reached`
        : 'Add custom metadata column to project inventory';
  }
}

function renderTagLimitSlot(pane, st) {
  const slot = pane.querySelector('[data-dc-tag-limit]');
  if (!slot) return;
  if (!st.projectId) {
    slot.innerHTML = '';
    return;
  }

  const { totalTags, tagLimit } = st.tagSummary;
  const isOver = tagLimit !== null && totalTags > tagLimit;
  const isAt = tagLimit !== null && totalTags === tagLimit;
  const chipCls = isOver ? 'crit' : isAt ? 'warn' : 'cyan';
  const limitLabel = tagLimit !== null ? String(tagLimit) : 'Unlimited';

  const readOnly = isWriteDisabled(st);
  const roTitle = getReadOnlyTitle(st);
  const disAttr = readOnly || st.savingLimit ? 'disabled' : '';
  const titleAttr = readOnly ? `title="${escHtml(roTitle)}"` : '';

  slot.innerHTML = `
    <div class="panel" style="margin-bottom:10px;">
      <div class="panel-body" style="padding:8px 10px;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span style="font-size:11.5px;font-weight:700;color:var(--text-secondary);text-transform:uppercase;letter-spacing:0.04em;">
            Project Tag Limit
          </span>
          <span class="chip ${chipCls} num">${totalTags} / ${escHtml(limitLabel)} tags</span>
          ${isOver ? '<span class="chip crit">Over Limit</span>' : ''}
          ${readOnly ? `<span class="chip warn">${escHtml(st.role === 'viewer' ? 'VIEWER · READ ONLY' : 'READ ONLY')}</span>` : ''}
        </div>
        <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
          <button type="button" class="btn sm" data-dc-limit-minus ${disAttr} ${titleAttr || 'title="Decrease limit by 10"'}>−</button>
          <input
            type="number"
            class="input num"
            data-dc-limit-input
            min="1"
            max="100000"
            step="1"
            placeholder="Unlimited"
            aria-label="Project tag limit"
            value="${escHtml(st.tagLimitInput)}"
            style="width:112px;height:24px;text-align:center;font-size:11px;"
            ${disAttr}
            ${titleAttr}
          />
          <button type="button" class="btn sm" data-dc-limit-plus ${disAttr} ${titleAttr || 'title="Increase limit by 10"'}>+</button>
          <button type="button" class="btn sm" data-dc-limit-unlimited ${disAttr} ${titleAttr}>Unlimited</button>
          <button type="button" class="btn sm primary" data-dc-limit-save ${disAttr} ${titleAttr}>
            ${st.savingLimit ? 'Saving…' : 'Save Limit'}
          </button>
        </div>
      </div>
    </div>`;
}

function renderAddColumnSlot(pane, st) {
  const slot = pane.querySelector('[data-dc-col-form-slot]');
  if (!slot) return;
  if (!st.addingColumn || isWriteDisabled(st)) {
    slot.innerHTML = '';
    return;
  }

  slot.innerHTML = `
    <form data-dc-add-col-form style="padding:9px 10px;margin-bottom:10px;border:1px solid var(--flow-cyan-border);background:var(--bg-elevated);border-radius:var(--radius-xs);display:flex;align-items:flex-end;gap:8px;flex-wrap:wrap;">
      <div class="builder-field" style="flex:1 1 240px;min-width:180px;">
        <label>New Custom Column Label</label>
        <input
          type="text"
          class="input"
          data-dc-new-col-input
          maxlength="80"
          required
          placeholder="e.g. Panel ID, Zone, Serial Number, Cabinet…"
          value="${escHtml(st.columnLabelInput)}"
          ${st.busy ? 'disabled' : ''}
        />
      </div>
      <button type="submit" class="btn sm primary" ${st.busy ? 'disabled' : ''}>${st.busy ? 'Saving…' : 'Save Column'}</button>
      <button type="button" class="btn sm" data-dc-cancel-col ${st.busy ? 'disabled' : ''}>Cancel</button>
    </form>`;
}

function renderEditDeviceSlot(pane, st) {
  const slot = pane.querySelector('[data-dc-device-form-slot]');
  if (!slot) return;
  const ed = st.editDevice;
  if (!ed || isWriteDisabled(st)) {
    slot.innerHTML = '';
    return;
  }

  const typeList = [...st.catalogTypes];
  if (ed.device_type && !typeList.includes(ed.device_type)) {
    typeList.unshift(ed.device_type);
  }

  const protoList = [...st.protocolOptions];
  if (ed.protocol && !protoList.some((p) => p.id === ed.protocol)) {
    protoList.unshift({ id: ed.protocol, label: ed.protocol });
  }

  const baudList = [...STANDARD_BAUD_RATES];
  const curBaud = ed.baud_rate !== '' && ed.baud_rate !== null ? Number(ed.baud_rate) : null;
  if (curBaud && Number.isFinite(curBaud) && !baudList.includes(curBaud)) {
    baudList.unshift(curBaud);
  }

  const disAttr = st.busy ? 'disabled' : '';

  slot.innerHTML = `
    <form data-dc-device-form style="padding:10px;margin-bottom:10px;border:1px solid var(--flow-cyan-border);background:var(--bg-elevated);border-radius:var(--radius-xs);">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;flex-wrap:wrap;">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <span class="chip cyan">${ed.id ? 'EDIT DEVICE' : 'NEW DRAFT DEVICE'}</span>
          <strong style="font-size:12px;color:var(--text-primary);">
            ${ed.id ? escHtml(ed.device_name || ed.id) : 'Create Device Instance'}
          </strong>
        </div>
        <span style="font-size:10.5px;color:var(--text-muted);">Leave optional communication fields blank to keep them unconfigured.</span>
      </div>

      <div style="display:grid;grid-template-columns:repeat(auto-fill, minmax(172px, 1fr));gap:8px;margin-bottom:10px;">
        <div class="builder-field">
          <label>Device Name *</label>
          <input class="input" name="device_name" type="text" required maxlength="160" placeholder="e.g. VFD-Pump-01" value="${escHtml(String(ed.device_name ?? ''))}" ${disAttr} />
        </div>

        <div class="builder-field">
          <label>Device Type</label>
          <select class="tb-select" name="device_type" style="max-width:none;width:100%;" ${disAttr}>
            <option value="">Not configured</option>
            ${typeList.map((t) => `<option value="${escHtml(t)}" ${ed.device_type === t ? 'selected' : ''}>${escHtml(t)}</option>`).join('')}
          </select>
        </div>

        <div class="builder-field">
          <label>Brand</label>
          <input class="input" name="brand" type="text" maxlength="160" placeholder="e.g. ABB, Siemens, Delta" value="${escHtml(String(ed.brand ?? ''))}" ${disAttr} />
        </div>

        <div class="builder-field">
          <label>Model</label>
          <input class="input" name="model" type="text" maxlength="160" placeholder="e.g. ACS380, V20" value="${escHtml(String(ed.model ?? ''))}" ${disAttr} />
        </div>

        <div class="builder-field">
          <label>Protocol</label>
          <select class="tb-select" name="protocol" style="max-width:none;width:100%;" ${disAttr}>
            <option value="">Not configured</option>
            ${protoList.map((p) => `<option value="${escHtml(p.id)}" ${ed.protocol === p.id ? 'selected' : ''}>${escHtml(p.label)}</option>`).join('')}
          </select>
        </div>

        <div class="builder-field">
          <label>Host / IP</label>
          <input class="input num" name="device_host" type="text" maxlength="254" placeholder="e.g. 192.168.1.50" value="${escHtml(String(ed.device_host ?? ''))}" ${disAttr} />
        </div>

        <div class="builder-field">
          <label>Port</label>
          <input class="input num" name="port" type="number" step="1" min="1" max="65535" placeholder="e.g. 502" value="${escHtml(String(ed.port ?? ''))}" ${disAttr} />
        </div>

        <div class="builder-field">
          <label>Slave / Unit ID</label>
          <input class="input num" name="slave_id" type="number" step="1" min="0" placeholder="e.g. 1" value="${escHtml(String(ed.slave_id ?? ''))}" ${disAttr} />
        </div>

        <div class="builder-field">
          <label>COM Port</label>
          <input class="input num" name="com_port" type="text" maxlength="200" placeholder="e.g. COM3 or /dev/ttyUSB0" value="${escHtml(String(ed.com_port ?? ''))}" ${disAttr} />
        </div>

        <div class="builder-field">
          <label>Baud Rate</label>
          <select class="tb-select num" name="baud_rate" style="max-width:none;width:100%;" ${disAttr}>
            <option value="">Not configured</option>
            ${baudList.map((b) => `<option value="${b}" ${String(ed.baud_rate ?? '') === String(b) ? 'selected' : ''}>${b}</option>`).join('')}
          </select>
        </div>

        <div class="builder-field">
          <label>Parity</label>
          <select class="tb-select" name="parity" style="max-width:none;width:100%;" ${disAttr}>
            <option value="">Not configured</option>
            ${['none', 'even', 'odd'].map((v) => `<option value="${v}" ${String(ed.parity || '').toLowerCase() === v ? 'selected' : ''}>${v}</option>`).join('')}
          </select>
        </div>

        <div class="builder-field">
          <label>Data Bits</label>
          <select class="tb-select num" name="data_bits" style="max-width:none;width:100%;" ${disAttr}>
            <option value="">Not configured</option>
            <option value="7" ${String(ed.data_bits ?? '') === '7' ? 'selected' : ''}>7</option>
            <option value="8" ${String(ed.data_bits ?? '') === '8' ? 'selected' : ''}>8</option>
          </select>
        </div>

        <div class="builder-field">
          <label>Stop Bits</label>
          <select class="tb-select num" name="stop_bits" style="max-width:none;width:100%;" ${disAttr}>
            <option value="">Not configured</option>
            <option value="1" ${String(ed.stop_bits ?? '') === '1' ? 'selected' : ''}>1</option>
            <option value="2" ${String(ed.stop_bits ?? '') === '2' ? 'selected' : ''}>2</option>
          </select>
        </div>

        <div class="builder-field">
          <label>Timeout (ms)</label>
          <input class="input num" name="response_timeout_ms" type="number" step="1" min="0" placeholder="e.g. 2000" value="${escHtml(String(ed.response_timeout_ms ?? ''))}" ${disAttr} />
        </div>

        <div class="builder-field">
          <label>Inter-Request Gap (ms)</label>
          <input class="input num" name="inter_request_gap_ms" type="number" step="1" min="0" placeholder="e.g. 50" value="${escHtml(String(ed.inter_request_gap_ms ?? ''))}" ${disAttr} />
        </div>

        <div class="builder-field">
          <label>Read Retries</label>
          <input class="input num" name="read_retries" type="number" step="1" min="0" placeholder="e.g. 2" value="${escHtml(String(ed.read_retries ?? ''))}" ${disAttr} />
        </div>

        <div class="builder-field">
          <label>Backoff (ms)</label>
          <input class="input num" name="backoff_ms" type="number" step="1" min="0" placeholder="e.g. 500" value="${escHtml(String(ed.backoff_ms ?? ''))}" ${disAttr} />
        </div>

        <div class="builder-field">
          <label>Enabled</label>
          <select class="tb-select" name="enabled" style="max-width:none;width:100%;" ${disAttr}>
            <option value="true" ${ed.enabled !== 'false' ? 'selected' : ''}>Enabled</option>
            <option value="false" ${ed.enabled === 'false' ? 'selected' : ''}>Disabled</option>
          </select>
        </div>

        ${st.customColumns
          .map(
            (col) => `
          <div class="builder-field">
            <label>${escHtml(col.label)}</label>
            <input
              class="input"
              type="text"
              maxlength="2000"
              data-dc-custom-input="${escHtml(col.id)}"
              placeholder="Custom value…"
              value="${escHtml(String(ed.custom_values?.[col.id] ?? ''))}"
              ${disAttr}
            />
          </div>`
          )
          .join('')}
      </div>

      <div style="display:flex;justify-content:flex-end;gap:6px;">
        <button type="button" class="btn sm" data-dc-cancel-dev ${disAttr}>Cancel</button>
        <button type="submit" class="btn sm primary" ${disAttr}>
          ${st.busy ? 'Saving…' : 'Save Configuration'}
        </button>
      </div>
    </form>`;
}

function renderInventoryTableSlot(pane, st) {
  const slot = pane.querySelector('[data-dc-table-slot]');
  const metaEl = pane.querySelector('[data-dc-inv-meta]');
  const resetBtn = pane.querySelector('[data-dc-reset-filters]');
  if (!slot) return;

  const filtered = getFilteredDevices(st);
  const readOnly = isWriteDisabled(st);
  const roTitle = getReadOnlyTitle(st);
  const colCount = 12 + st.customColumns.length;

  if (metaEl) {
    metaEl.textContent =
      filtered.length === st.devices.length
        ? `${st.devices.length} total`
        : `${filtered.length} of ${st.devices.length} shown`;
  }
  if (resetBtn) {
    const hasFilter = Boolean(st.searchQuery || st.statusFilter !== 'all');
    resetBtn.style.display = hasFilter ? 'inline-flex' : 'none';
  }

  pane.querySelectorAll('[data-dc-status-filter]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.dcStatusFilter === st.statusFilter);
  });

  if (st.loading && !st.loadedOnce) {
    slot.innerHTML = `<div class="p4-live-empty">Loading project device inventory…</div>`;
    return;
  }

  const rowsHtml = filtered.length
    ? filtered
        .map((dev) => {
          const complete = isDeviceComplete(dev);
          const brandModel = [dev.brand, dev.model].filter((v) => v !== null && v !== undefined && String(v).trim() !== '').join(' / ');
          const comBaudParts = [];
          if (dev.com_port) comBaudParts.push(String(dev.com_port));
          if (dev.baud_rate !== null && dev.baud_rate !== undefined && dev.baud_rate !== '') {
            comBaudParts.push(`${dev.baud_rate} bps`);
          }
          const comBaud = comBaudParts.join(' · ');
          const isEditing = st.editDevice?.id && st.editDevice.id === dev.id;
          const isConfirmDel = st.confirmDeleteDeviceId === dev.id;
          const disAttr = readOnly || st.busy ? 'disabled' : '';
          const titleAttr = readOnly ? `title="${escHtml(roTitle)}"` : '';

          const actionsHtml = isConfirmDel && !readOnly
            ? `
              <div style="display:inline-flex;gap:4px;align-items:center;">
                <button type="button" class="btn sm crit" data-dc-del-dev-confirm="${escHtml(dev.id)}" ${st.busy ? 'disabled' : ''}>Confirm</button>
                <button type="button" class="btn sm" data-dc-del-dev-cancel ${st.busy ? 'disabled' : ''}>Cancel</button>
              </div>`
            : `
              <div style="display:inline-flex;gap:4px;align-items:center;">
                <button type="button" class="btn sm ${isEditing ? 'primary' : ''}" data-dc-edit-dev="${escHtml(dev.id)}" ${disAttr} ${titleAttr}>Edit</button>
                <button type="button" class="btn sm crit" data-dc-del-dev="${escHtml(dev.id)}" ${disAttr} ${titleAttr}>Delete</button>
              </div>`;

          return `
            <tr class="${isEditing ? 'selected' : ''}">
              <td style="white-space:nowrap;">
                <strong>${escHtml(dev.device_name || dev.id || '—')}</strong>
                ${dev.enabled === false || dev.enabled === 0 ? ' <span class="chip warn" style="font-size:9px;">Disabled</span>' : ''}
              </td>
              <td>${displayCell(dev.device_type)}</td>
              <td>${displayCell(brandModel)}</td>
              <td class="num">${displayCell(dev.protocol)}</td>
              <td class="num">${displayCell(dev.slave_id)}</td>
              <td class="num">${displayCell(getDeviceHost(dev))}</td>
              <td class="num">${displayCell(dev.port)}</td>
              <td class="num">${displayCell(comBaud)}</td>
              <td class="num">${displayCell(dev.response_timeout_ms)}</td>
              <td class="num"><strong>${getDeviceTagCount(dev)}</strong></td>
              <td>
                <span class="chip ${complete ? 'ok' : 'warn'}">${complete ? 'Complete' : 'Incomplete'}</span>
              </td>
              ${st.customColumns
                .map((col) => `<td>${displayCell(dev.custom_values?.[col.id] ?? dev.custom_values?.[col.key])}</td>`)
                .join('')}
              <td style="white-space:nowrap;">${actionsHtml}</td>
            </tr>`;
        })
        .join('')
    : `
      <tr>
        <td colspan="${colCount}" style="text-align:center;padding:18px;color:var(--text-muted);">
          ${
            st.devices.length === 0
              ? 'No saved device instances in this project yet. Click "+ Add Draft Device" to add one.'
              : 'No devices match the current search/status filter.'
          }
        </td>
      </tr>`;

  slot.innerHTML = `
    <div class="table-wrap" style="overflow-x:auto;">
      <table class="data-table compact">
        <thead>
          <tr>
            <th>Device Name</th>
            <th>Type</th>
            <th>Brand / Model</th>
            <th>Protocol</th>
            <th>Slave / Unit</th>
            <th>Host / IP</th>
            <th>Port</th>
            <th>COM / Baud</th>
            <th>Timeout (ms)</th>
            <th>Tags</th>
            <th>Status</th>
            ${st.customColumns
              .map((col) => {
                const isConfirmCol = st.confirmDeleteColId === col.id;
                const colActionHtml = readOnly
                  ? ''
                  : isConfirmCol
                    ? `
                      <button type="button" class="btn sm crit" data-dc-del-col-confirm="${escHtml(col.id)}" style="height:18px;padding:0 5px;font-size:9.5px;" ${st.busy ? 'disabled' : ''}>Del?</button>
                      <button type="button" class="btn sm" data-dc-del-col-cancel style="height:18px;padding:0 4px;font-size:9.5px;" ${st.busy ? 'disabled' : ''}>×</button>`
                    : `<button type="button" class="btn sm" data-dc-del-col="${escHtml(col.id)}" title="Delete column ${escHtml(col.label)}" aria-label="Delete column ${escHtml(col.label)}" style="height:18px;padding:0 5px;font-size:10px;" ${st.busy ? 'disabled' : ''}>×</button>`;
                return `
                  <th>
                    <span style="display:inline-flex;align-items:center;gap:4px;">
                      <span>${escHtml(col.label)}</span>
                      ${colActionHtml}
                    </span>
                  </th>`;
              })
              .join('')}
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>`;
}

function renderAllSlots(pane, st) {
  if (st.destroyed) return;
  renderFeedbackSlot(pane, st);
  renderHeaderState(pane, st);
  renderTagLimitSlot(pane, st);
  renderAddColumnSlot(pane, st);
  renderEditDeviceSlot(pane, st);
  renderInventoryTableSlot(pane, st);
}

function mergeProtocolOptions(st, protocolsResp, driversResp) {
  const byId = new Map(STANDARD_PROTOCOLS.map((p) => [p.id, p]));

  const protocols = Array.isArray(protocolsResp?.protocols) ? protocolsResp.protocols : [];
  for (const p of protocols) {
    const id = typeof p === 'string' ? p : p?.id || p?.protocolId || p?.code;
    const name = typeof p === 'string' ? p : p?.displayName || p?.name || p?.label || id;
    if (id && !byId.has(id)) {
      byId.set(id, { id: String(id), label: name === id ? String(id) : `${name} (${id})` });
    }
  }

  const drivers = Array.isArray(driversResp?.drivers) ? driversResp.drivers : [];
  for (const drv of drivers) {
    const pid = drv?.manifest?.protocolId || drv?.protocolId || drv?.id;
    const label = drv?.manifest?.displayName || drv?.displayName || pid;
    if (pid && !byId.has(pid)) {
      byId.set(pid, { id: String(pid), label: label === pid ? String(pid) : `${label} (${pid})` });
    }
  }

  st.protocolOptions = [...byId.values()];
}

function extractCatalogTypes(catalogResp) {
  const types = new Set();
  if (Array.isArray(catalogResp?.entries)) {
    for (const e of catalogResp.entries) {
      if (e?.typeName) types.add(String(e.typeName));
    }
  }
  if (Array.isArray(catalogResp?.deviceTypes)) {
    for (const t of catalogResp.deviceTypes) {
      const name = typeof t === 'string' ? t : t?.name;
      if (name) types.add(String(name));
    }
  }
  return [...types].sort((a, b) => a.localeCompare(b));
}

async function loadMetaCatalogs(pane, st) {
  abortAndClear(st, 'metaController');
  const controller = new AbortController();
  st.metaController = controller;
  const { signal } = controller;

  try {
    const [protoResp, driverResp, catalogResp] = await Promise.all([
      fetchProtocols({ signal }),
      fetchCommunicationDrivers({ signal }),
      fetchCatalogOverview({ signal }),
    ]);
    if (st.destroyed || signal.aborted) return;

    mergeProtocolOptions(st, protoResp, driverResp);
    st.catalogTypes = extractCatalogTypes(catalogResp);

    if (st.editDevice) {
      renderEditDeviceSlot(pane, st);
    }
  } catch (err) {
    if (!isAbortError(err)) {
      // Non-fatal metadata fetch; standard protocol defaults remain available.
    }
  } finally {
    if (st.metaController === controller) {
      st.metaController = null;
    }
  }
}

async function loadDeviceConfigData(pane, st) {
  if (!st.projectId) {
    st.devices = [];
    st.customColumns = [];
    st.incomplete = 0;
    st.tagSummary = { totalTags: 0, tagLimit: null, revision: 1 };
    st.tagLimitInput = '';
    st.loadedOnce = true;
    renderAllSlots(pane, st);
    return;
  }

  abortAndClear(st, 'loadController');
  const controller = new AbortController();
  st.loadController = controller;
  const { signal } = controller;

  st.loading = true;
  renderAllSlots(pane, st);

  try {
    const [cfgData, limitData] = await Promise.all([
      fetchDeviceConfig(st.projectId, { signal }),
      fetchTagLimit(st.projectId, { signal }),
    ]);
    if (st.destroyed || signal.aborted) return;

    st.devices = Array.isArray(cfgData?.devices) ? cfgData.devices : [];
    st.customColumns = extractCustomColumns(cfgData);
    st.incomplete = Number(
      cfgData?.incomplete ?? st.devices.filter((d) => !isDeviceComplete(d)).length
    );
    st.tagSummary = {
      totalTags: Number(limitData?.totalTags ?? 0),
      tagLimit: limitData?.tagLimit ?? null,
      revision: Number(limitData?.revision ?? 1),
    };
    st.tagLimitInput = st.tagSummary.tagLimit !== null ? String(st.tagSummary.tagLimit) : '';
    st.loadedOnce = true;
    st.confirmDeleteDeviceId = null;
    st.confirmDeleteColId = null;
  } catch (err) {
    if (isAbortError(err) || st.destroyed || signal.aborted) return;
    setFeedback(pane, st, 'err', err?.message || 'Failed to load device configuration.');
  } finally {
    if (st.loadController === controller) {
      st.loadController = null;
    }
    if (!st.destroyed && !signal.aborted) {
      st.loading = false;
      renderAllSlots(pane, st);
    }
  }
}

async function handleSaveTagLimit(pane, st) {
  if (!st.projectId || st.savingLimit || isWriteDisabled(st)) return;

  const raw = String(st.tagLimitInput ?? '').trim();
  let tagLimit = null;
  if (raw !== '') {
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100000) {
      setFeedback(pane, st, 'err', 'Tag limit must be an integer between 1 and 100000, or blank for Unlimited.');
      return;
    }
    tagLimit = parsed;
  }

  abortAndClear(st, 'limitController');
  const controller = new AbortController();
  st.limitController = controller;
  const { signal } = controller;

  st.savingLimit = true;
  renderTagLimitSlot(pane, st);

  try {
    const data = await updateTagLimit(st.projectId, tagLimit, { signal });
    if (st.destroyed || signal.aborted) return;

    st.tagSummary = {
      totalTags: Number(data?.totalTags ?? st.tagSummary.totalTags),
      tagLimit: data?.tagLimit ?? null,
      revision: Number(data?.revision ?? st.tagSummary.revision),
    };
    st.tagLimitInput = st.tagSummary.tagLimit !== null ? String(st.tagSummary.tagLimit) : '';
    setFeedback(
      pane,
      st,
      'ok',
      st.tagSummary.tagLimit !== null
        ? `Project tag limit updated to ${st.tagSummary.tagLimit} tags.`
        : 'Project tag limit set to Unlimited.',
      4000
    );
  } catch (err) {
    if (isAbortError(err) || st.destroyed || signal.aborted) return;
    setFeedback(pane, st, 'err', err?.message || 'Failed to save project tag limit.');
  } finally {
    if (st.limitController === controller) {
      st.limitController = null;
    }
    if (!st.destroyed && !signal.aborted) {
      st.savingLimit = false;
      renderTagLimitSlot(pane, st);
    }
  }
}

async function applyMutationResult(pane, st, data, successMessage) {
  st.devices = Array.isArray(data?.devices) ? data.devices : st.devices;
  st.customColumns = extractCustomColumns(data);
  st.incomplete = Number(
    data?.incomplete ?? st.devices.filter((d) => !isDeviceComplete(d)).length
  );
  if (data?.tagSummary) {
    st.tagSummary = {
      totalTags: Number(data.tagSummary.totalTags ?? st.tagSummary.totalTags),
      tagLimit: data.tagSummary.tagLimit ?? st.tagSummary.tagLimit,
      revision: Number(data.tagSummary.revision ?? st.tagSummary.revision),
    };
    st.tagLimitInput = st.tagSummary.tagLimit !== null ? String(st.tagSummary.tagLimit) : '';
  }
  st.addingColumn = false;
  st.columnLabelInput = '';
  st.editDevice = null;
  st.confirmDeleteDeviceId = null;
  st.confirmDeleteColId = null;

  setFeedback(
    pane,
    st,
    'ok',
    successMessage || `Saved (${st.devices.length} devices, ${st.incomplete} incomplete).`,
    4500
  );
}

async function runMutation(pane, st, executor, successMessage) {
  if (!st.projectId || st.busy || isWriteDisabled(st)) return;

  abortAndClear(st, 'mutationController');
  const controller = new AbortController();
  st.mutationController = controller;
  const { signal } = controller;

  st.busy = true;
  renderAllSlots(pane, st);

  try {
    const data = await executor(signal);
    if (st.destroyed || signal.aborted) return;
    await applyMutationResult(pane, st, data, successMessage);
  } catch (err) {
    if (isAbortError(err) || st.destroyed || signal.aborted) return;
    setFeedback(pane, st, 'err', err?.message || 'Failed to update device configuration.');
  } finally {
    if (st.mutationController === controller) {
      st.mutationController = null;
    }
    if (!st.destroyed && !signal.aborted) {
      st.busy = false;
      renderAllSlots(pane, st);
    }
  }
}

function openCommView(st) {
  if (typeof st.ctx?.openCommView === 'function') {
    st.ctx.openCommView(st.projectId);
  } else if (typeof st.ctx?.navigate === 'function') {
    st.ctx.navigate('comm');
  } else if (typeof st.ctx?.setView === 'function') {
    st.ctx.setView('collectors');
  }
}

function wireEvents(pane, st) {
  const signal = st.uiEventsController.signal;

  pane.addEventListener('click', (ev) => {
    if (st.destroyed) return;
    const target = ev.target instanceof Element ? ev.target : null;
    if (!target) return;

    if (target.closest('[data-dc-fb-close]')) {
      setFeedback(pane, st, 'ok', '');
      return;
    }

    if (target.closest('[data-dc-refresh]')) {
      void loadDeviceConfigData(pane, st);
      return;
    }

    if (target.closest('[data-dc-open-comm]')) {
      openCommView(st);
      return;
    }

    if (target.closest('[data-dc-add-dev]')) {
      if (isWriteDisabled(st) || st.busy) return;
      st.editDevice = emptyDeviceDraft();
      st.addingColumn = false;
      st.confirmDeleteDeviceId = null;
      st.confirmDeleteColId = null;
      renderAddColumnSlot(pane, st);
      renderEditDeviceSlot(pane, st);
      renderInventoryTableSlot(pane, st);
      pane.querySelector('[data-dc-device-form] [name="device_name"]')?.focus();
      return;
    }

    if (target.closest('[data-dc-cancel-dev]')) {
      st.editDevice = null;
      renderEditDeviceSlot(pane, st);
      renderInventoryTableSlot(pane, st);
      return;
    }

    if (target.closest('[data-dc-add-col]')) {
      if (isWriteDisabled(st) || st.busy || st.customColumns.length >= MAX_CUSTOM_COLUMNS) return;
      st.addingColumn = !st.addingColumn;
      st.columnLabelInput = '';
      renderAddColumnSlot(pane, st);
      if (st.addingColumn) {
        pane.querySelector('[data-dc-new-col-input]')?.focus();
      }
      return;
    }

    if (target.closest('[data-dc-cancel-col]')) {
      st.addingColumn = false;
      st.columnLabelInput = '';
      renderAddColumnSlot(pane, st);
      return;
    }

    // Tag Limit Bar buttons
    if (target.closest('[data-dc-limit-minus]')) {
      if (isWriteDisabled(st) || st.savingLimit) return;
      const cur = String(st.tagLimitInput).trim() === '' ? null : Number(st.tagLimitInput);
      const next =
        cur !== null && Number.isFinite(cur)
          ? Math.max(1, Math.floor(cur) - 10)
          : Math.max(1, st.tagSummary.totalTags || 10);
      st.tagLimitInput = String(next);
      const inp = pane.querySelector('[data-dc-limit-input]');
      if (inp) inp.value = st.tagLimitInput;
      return;
    }

    if (target.closest('[data-dc-limit-plus]')) {
      if (isWriteDisabled(st) || st.savingLimit) return;
      const cur = String(st.tagLimitInput).trim() === '' ? null : Number(st.tagLimitInput);
      const next =
        cur !== null && Number.isFinite(cur)
          ? Math.min(100000, Math.floor(cur) + 10)
          : Math.min(100000, Math.ceil((st.tagSummary.totalTags || 0) / 10) * 10 + 10);
      st.tagLimitInput = String(next);
      const inp = pane.querySelector('[data-dc-limit-input]');
      if (inp) inp.value = st.tagLimitInput;
      return;
    }

    if (target.closest('[data-dc-limit-unlimited]')) {
      if (isWriteDisabled(st) || st.savingLimit) return;
      st.tagLimitInput = '';
      const inp = pane.querySelector('[data-dc-limit-input]');
      if (inp) inp.value = '';
      return;
    }

    if (target.closest('[data-dc-limit-save]')) {
      void handleSaveTagLimit(pane, st);
      return;
    }

    // Status filter pills
    const statusBtn = target.closest('[data-dc-status-filter]');
    if (statusBtn) {
      st.statusFilter = statusBtn.dataset.dcStatusFilter || 'all';
      renderInventoryTableSlot(pane, st);
      return;
    }

    if (target.closest('[data-dc-reset-filters]')) {
      st.searchQuery = '';
      st.statusFilter = 'all';
      const searchEl = pane.querySelector('[data-dc-search]');
      if (searchEl) searchEl.value = '';
      renderInventoryTableSlot(pane, st);
      return;
    }

    // Table row actions: Edit / Delete (two-step inline confirmation)
    const editBtn = target.closest('[data-dc-edit-dev]');
    if (editBtn) {
      if (isWriteDisabled(st) || st.busy) return;
      const devId = editBtn.dataset.dcEditDev;
      const dev = st.devices.find((d) => String(d.id) === String(devId));
      if (!dev) return;
      st.editDevice = deviceToDraft(dev);
      st.addingColumn = false;
      st.confirmDeleteDeviceId = null;
      renderAddColumnSlot(pane, st);
      renderEditDeviceSlot(pane, st);
      renderInventoryTableSlot(pane, st);
      pane.querySelector('[data-dc-device-form]')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      return;
    }

    const delBtn = target.closest('[data-dc-del-dev]');
    if (delBtn) {
      if (isWriteDisabled(st) || st.busy) return;
      st.confirmDeleteDeviceId = delBtn.dataset.dcDelDev || null;
      st.confirmDeleteColId = null;
      renderInventoryTableSlot(pane, st);
      return;
    }

    if (target.closest('[data-dc-del-dev-cancel]')) {
      st.confirmDeleteDeviceId = null;
      renderInventoryTableSlot(pane, st);
      return;
    }

    const delConfirmBtn = target.closest('[data-dc-del-dev-confirm]');
    if (delConfirmBtn) {
      const devId = delConfirmBtn.dataset.dcDelDevConfirm;
      const dev = st.devices.find((d) => String(d.id) === String(devId));
      if (!dev) return;
      void runMutation(
        pane,
        st,
        (signal) => deleteDevice(st.projectId, { id: dev.id, revision: dev.revision }, { signal }),
        `Deleted device "${dev.device_name || dev.id}".`
      );
      return;
    }

    // Custom column delete (two-step inline confirmation)
    const delColBtn = target.closest('[data-dc-del-col]');
    if (delColBtn) {
      if (isWriteDisabled(st) || st.busy) return;
      st.confirmDeleteColId = delColBtn.dataset.dcDelCol || null;
      st.confirmDeleteDeviceId = null;
      renderInventoryTableSlot(pane, st);
      return;
    }

    if (target.closest('[data-dc-del-col-cancel]')) {
      st.confirmDeleteColId = null;
      renderInventoryTableSlot(pane, st);
      return;
    }

    const delColConfirmBtn = target.closest('[data-dc-del-col-confirm]');
    if (delColConfirmBtn) {
      const colId = delColConfirmBtn.dataset.dcDelColConfirm;
      const col = st.customColumns.find((c) => String(c.id) === String(colId));
      if (!col) return;
      void runMutation(
        pane,
        st,
        (signal) => deleteCustomColumn(st.projectId, { id: col.id, revision: col.revision }, { signal }),
        `Deleted custom column "${col.label}".`
      );
    }
  }, { signal });

  pane.addEventListener('input', (ev) => {
    if (st.destroyed) return;
    const target = ev.target instanceof HTMLElement ? ev.target : null;
    if (!target) return;

    if (target.matches('[data-dc-limit-input]')) {
      st.tagLimitInput = target.value;
      return;
    }

    if (target.matches('[data-dc-new-col-input]')) {
      st.columnLabelInput = target.value;
      return;
    }

    if (target.matches('[data-dc-search]')) {
      st.searchQuery = target.value;
      clearTimer(st, 'searchDebounceTimer');
      st.searchDebounceTimer = setTimeout(() => {
        if (!st.destroyed) renderInventoryTableSlot(pane, st);
      }, 150);
      return;
    }

    if (st.editDevice && target.closest('[data-dc-device-form]')) {
      const customId = target.dataset.dcCustomInput;
      if (customId) {
        if (!st.editDevice.custom_values || typeof st.editDevice.custom_values !== 'object') {
          st.editDevice.custom_values = {};
        }
        st.editDevice.custom_values[customId] = target.value;
      } else if ('name' in target && target.name && Object.prototype.hasOwnProperty.call(st.editDevice, target.name)) {
        st.editDevice[target.name] = target.value;
      }
    }
  }, { signal });

  pane.addEventListener('change', (ev) => {
    if (st.destroyed || !st.editDevice) return;
    const target = ev.target instanceof HTMLElement ? ev.target : null;
    if (!target || !target.closest('[data-dc-device-form]')) return;
    const customId = target.dataset.dcCustomInput;
    if (customId) {
      if (!st.editDevice.custom_values || typeof st.editDevice.custom_values !== 'object') {
        st.editDevice.custom_values = {};
      }
      st.editDevice.custom_values[customId] = target.value;
    } else if ('name' in target && target.name && Object.prototype.hasOwnProperty.call(st.editDevice, target.name)) {
      st.editDevice[target.name] = target.value;
    }
  }, { signal });

  pane.addEventListener('keydown', (ev) => {
    if (st.destroyed) return;
    const target = ev.target instanceof HTMLElement ? ev.target : null;
    if (!target) return;

    if (target.matches('[data-dc-limit-input]') && ev.key === 'Enter') {
      ev.preventDefault();
      void handleSaveTagLimit(pane, st);
    }
  }, { signal });

  pane.addEventListener('submit', (ev) => {
    if (st.destroyed) return;
    const form = ev.target instanceof HTMLFormElement ? ev.target : null;
    if (!form) return;

    if (form.matches('[data-dc-add-col-form]')) {
      ev.preventDefault();
      if (isWriteDisabled(st) || st.busy) return;
      const label = String(form.querySelector('[data-dc-new-col-input]')?.value || '').trim();
      st.columnLabelInput = label;
      if (!label) {
        setFeedback(pane, st, 'err', 'Column label is required.');
        return;
      }
      void runMutation(
        pane,
        st,
        (signal) => addCustomColumn(st.projectId, label, { signal }),
        `Added custom column "${label}".`
      );
      return;
    }

    if (form.matches('[data-dc-device-form]')) {
      ev.preventDefault();
      if (isWriteDisabled(st) || st.busy) return;
      syncEditDeviceFromForm(form, st);
      try {
        const parsed = readDeviceFormPayload(form, st);
        if (parsed.isUpdate) {
          void runMutation(
            pane,
            st,
            (signal) =>
              updateDevice(
                st.projectId,
                { id: parsed.id, revision: parsed.revision, values: parsed.values },
                { signal }
              ),
            `Updated device "${parsed.values.device_name}".`
          );
        } else {
          void runMutation(
            pane,
            st,
            (signal) => createDevice(st.projectId, parsed.values, { signal }),
            `Added draft device "${parsed.values.device_name}".`
          );
        }
      } catch (err) {
        setFeedback(pane, st, 'err', err?.message || 'Invalid device configuration values.');
      }
    }
  }, { signal });
}

export function unmountModule(pane) {
  if (!pane) return;
  const st = PANE_STATES.get(pane);
  if (!st) return;

  st.destroyed = true;
  abortAndClear(st, 'uiEventsController');
  abortAndClear(st, 'loadController');
  abortAndClear(st, 'metaController');
  abortAndClear(st, 'mutationController');
  abortAndClear(st, 'limitController');
  clearTimer(st, 'feedbackTimer');
  clearTimer(st, 'searchDebounceTimer');

  PANE_STATES.delete(pane);
}

export async function renderModule(pane, ctx = {}) {
  if (!pane) return;
  unmountModule(pane);
  ensureP4LiveShellStyles(pane.ownerDocument || document);

  const resolved = resolveActiveProject(ctx);
  const projects = Array.isArray(ctx.projects) ? ctx.projects : [];
  const activeProjRecord = projects.find((p) => p.id === resolved.projectId) || null;
  const activeProjectName =
    activeProjRecord?.name || resolved.projectName || resolved.projectId || 'No Project Selected';

  const st = {
    ctx,
    projects,
    projectId: resolved.projectId,
    projectName: activeProjectName,
    role: resolved.role || 'operator',
    actor: resolved.actor || 'operator',
    destroyed: false,
    loading: false,
    loadedOnce: false,
    busy: false,
    savingLimit: false,
    devices: [],
    customColumns: [],
    incomplete: 0,
    tagSummary: { totalTags: 0, tagLimit: null, revision: 1 },
    tagLimitInput: '',
    protocolOptions: [...STANDARD_PROTOCOLS],
    catalogTypes: [],
    searchQuery: '',
    statusFilter: 'all',
    addingColumn: false,
    columnLabelInput: '',
    editDevice: null,
    confirmDeleteDeviceId: null,
    confirmDeleteColId: null,
    feedback: null,
    uiEventsController: new AbortController(),
    loadController: null,
    metaController: null,
    mutationController: null,
    limitController: null,
    feedbackTimer: null,
    searchDebounceTimer: null,
  };
  PANE_STATES.set(pane, st);

  const isStandalone = ctx?.mode === 'standalone';
  const readOnly = isWriteDisabled(st);
  const roTitle = getReadOnlyTitle(st);
  const disWriteAttr = readOnly || !st.projectId ? 'disabled' : '';
  const writeTitleAttr = readOnly ? `title="${escHtml(roTitle)}"` : '';

  const bannerHtml = buildProjectBannerHtml({
    sectionBadge: 'LIVE OPS · DEVICE CONFIG',
    projects: isStandalone ? [] : projects,
    activeProjectId: st.projectId,
    activeProjectName: st.projectName,
    extraHtml: '<button type="button" class="btn sm" data-dc-refresh title="Refresh device config">↻ Refresh</button>',
  });

  pane.innerHTML = `
    ${bannerHtml}
    <div class="view-header">
      <div>
        <div class="view-title" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <span>Device Config · ${escHtml(st.projectName)}</span>
          <span data-dc-header-chips style="display:inline-flex;align-items:center;gap:5px;flex-wrap:wrap;"></span>
        </div>
        <div class="view-sub">Per-project device inventory, communication endpoints, custom columns, and tag limits</div>
      </div>
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
        <button type="button" class="btn sm" data-dc-open-comm ${!st.projectId ? 'disabled' : ''}>Configure Communication &amp; Tags →</button>
        <button type="button" class="btn sm primary" data-dc-add-dev ${disWriteAttr} ${writeTitleAttr}>+ Add Draft Device</button>
        <button type="button" class="btn sm" data-dc-add-col ${disWriteAttr} ${writeTitleAttr}>+ Add Column</button>
      </div>
    </div>

    <div data-dc-feedback></div>

    ${
      !st.projectId
        ? `
          <div class="panel">
            <div class="panel-body">
              <div class="p4-live-empty">
                Select an active SCADA project from the top bar above to configure devices, communication endpoints, custom columns, and tag limits.
              </div>
            </div>
          </div>`
        : `
          <div data-dc-tag-limit></div>

          <div class="panel">
            <div class="panel-head" style="flex-wrap:wrap;gap:8px;">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <span class="pane-title">Device Inventory</span>
                <span class="chip num" data-dc-inv-meta>0 total</span>
              </div>
              <span style="font-size:10.5px;color:var(--text-muted);">
                Blank fields remain unconfigured · Times in ms
              </span>
            </div>

            <div class="p4-live-toolbar">
              <input
                type="search"
                class="input"
                data-dc-search
                placeholder="Search device, type, brand, model, protocol, host…"
                aria-label="Search device inventory"
                style="height:24px;font-size:11px;flex:1 1 200px;min-width:150px;max-width:300px;"
              />
              <div class="seg-group" role="group" aria-label="Filter devices by completion status">
                <button type="button" class="seg-btn active" data-dc-status-filter="all">All</button>
                <button type="button" class="seg-btn" data-dc-status-filter="complete">Complete</button>
                <button type="button" class="seg-btn" data-dc-status-filter="incomplete">Incomplete</button>
              </div>
              <button type="button" class="btn sm" data-dc-reset-filters style="display:none;">Reset</button>
            </div>

            <div class="panel-body">
              <div data-dc-col-form-slot></div>
              <div data-dc-device-form-slot></div>
              <div data-dc-table-slot></div>
            </div>
          </div>`
    }`;

  const projSelect = pane.querySelector('[data-p4-proj-select]');
  if (isStandalone) {
    if (projSelect) {
      projSelect.disabled = true;
    }
  } else {
    bindProjectSelector(pane, projects, (chosen) => {
      if (typeof ctx.selectLiveProject === 'function') {
        ctx.selectLiveProject(chosen);
      }
    });
  }

  wireEvents(pane, st);
  renderAllSlots(pane, st);

  if (st.projectId) {
    void loadMetaCatalogs(pane, st);
    await loadDeviceConfigData(pane, st);
  }
}
