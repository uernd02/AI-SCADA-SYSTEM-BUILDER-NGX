// MERGE AI SCADA SYSTEM BUILDER — Per-Project Device Config & Tag Limit View
// Reuses AI SCADA System Builder's DeviceConfig + Tag Limit Bar UX in MERGE's design tokens.
// Backed by /api/projects, /api/projects/:id/tag-limit, /api/device-config, and /api/v1/catalog/overview.

import { escHtml } from './utils.js';
import { showToast } from './store.js';
import { winccIcon } from './wincc-icons.js';

const STANDARD_PROTOCOLS = [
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
];

const STANDARD_BAUD_RATES = [
  300, 600, 1200, 2400, 4800, 9600, 14400, 19200, 38400, 57600, 115200, 230400, 460800, 921600,
];

const INTEGER_FIELDS = new Set([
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

const dcUi = {
  projects: [],
  selectedProjectId: null,
  lastExternalProjectId: null,
  loadingProjects: false,
  loadedProjects: false,
  loadingConfig: false,
  busy: false,
  savingLimit: false,
  devices: [],
  customColumns: [],
  incomplete: 0,
  tagSummary: { totalTags: 0, tagLimit: null, revision: 1 },
  tagLimitInput: '',
  catalogTypes: [],
  catalogLoaded: false,
  protocolOptions: [...STANDARD_PROTOCOLS],
  protocolsLoaded: false,
  addingColumn: false,
  columnLabelInput: '',
  editDevice: null, // null | { ...deviceDraft }
  error: null,
  statusMsg: null,
  lastPane: null,
  lastCtx: null,
};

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
    id: dev.id,
    revision: dev.revision,
    device_name: dev.device_name ?? '',
    device_type: dev.device_type ?? '',
    brand: dev.brand ?? '',
    model: dev.model ?? '',
    protocol: dev.protocol ?? '',
    slave_id: dev.slave_id ?? '',
    device_host: dev.device_host ?? '',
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
    enabled: dev.enabled === false ? 'false' : 'true',
    custom_values: { ...(dev.custom_values || {}) },
  };
}

function getSelectedProjectRecord() {
  return dcUi.projects.find(p => p.id === dcUi.selectedProjectId) || null;
}

async function loadCatalogAndProtocols() {
  if (!dcUi.catalogLoaded) {
    dcUi.catalogLoaded = true;
    try {
      const data = await fetchJson('/api/v1/catalog/overview');
      const types = new Set();
      if (Array.isArray(data.entries)) {
        for (const e of data.entries) {
          if (e.typeName) types.add(String(e.typeName));
        }
      }
      if (Array.isArray(data.deviceTypes)) {
        for (const t of data.deviceTypes) {
          const name = typeof t === 'string' ? t : t?.name;
          if (name) types.add(String(name));
        }
      }
      dcUi.catalogTypes = [...types].sort((a, b) => a.localeCompare(b));
    } catch {
      dcUi.catalogLoaded = false;
    }
  }

  if (!dcUi.protocolsLoaded) {
    dcUi.protocolsLoaded = true;
    try {
      const res = await fetch('/api/communication/drivers', { credentials: 'same-origin' });
      if (res.ok) {
        const data = await res.json();
        const drivers = Array.isArray(data.drivers) ? data.drivers : [];
        const byId = new Map(STANDARD_PROTOCOLS.map(p => [p.id, p]));
        for (const drv of drivers) {
          const pid = drv?.manifest?.protocolId;
          const label = drv?.manifest?.displayName || pid;
          if (pid && !byId.has(pid)) {
            byId.set(pid, { id: pid, label: `${label} (${pid})` });
          }
        }
        dcUi.protocolOptions = [...byId.values()];
      }
    } catch {
      dcUi.protocolsLoaded = false;
    }
  }
}

async function loadProjectDeviceConfig(projectId, pane, ctx) {
  if (!projectId) {
    dcUi.devices = [];
    dcUi.customColumns = [];
    dcUi.incomplete = 0;
    dcUi.tagSummary = { totalTags: 0, tagLimit: null, revision: 1 };
    dcUi.tagLimitInput = '';
    if (pane?.isConnected) paintView(pane, ctx);
    return;
  }

  dcUi.loadingConfig = true;
  dcUi.error = null;
  if (pane?.isConnected) paintView(pane, ctx);

  try {
    const [cfgData, limitData] = await Promise.all([
      fetchJson(`/api/device-config?project_id=${encodeURIComponent(projectId)}`),
      fetchJson(`/api/projects/${encodeURIComponent(projectId)}/tag-limit`),
    ]);

    if (dcUi.selectedProjectId !== projectId) return;

    dcUi.devices = Array.isArray(cfgData.devices) ? cfgData.devices : [];
    dcUi.customColumns = Array.isArray(cfgData.custom_columns) ? cfgData.custom_columns : [];
    dcUi.incomplete = Number(
      cfgData.incomplete ?? dcUi.devices.filter(d => d.configuration_status === 'incomplete').length,
    );
    dcUi.tagSummary = {
      totalTags: Number(limitData.totalTags ?? 0),
      tagLimit: limitData.tagLimit ?? null,
      revision: Number(limitData.revision ?? 1),
    };
    dcUi.tagLimitInput = dcUi.tagSummary.tagLimit !== null ? String(dcUi.tagSummary.tagLimit) : '';

    const rec = getSelectedProjectRecord();
    if (rec) {
      rec.tagLimit = dcUi.tagSummary.tagLimit;
      rec.tagCount = dcUi.tagSummary.totalTags;
      rec.deviceCount = dcUi.devices.length;
    }
    if (window.__mergeActiveAiProject?.id === projectId) {
      window.__mergeActiveAiProject = {
        ...window.__mergeActiveAiProject,
        tagLimit: dcUi.tagSummary.tagLimit,
        revision: dcUi.tagSummary.revision,
      };
    }
  } catch (err) {
    dcUi.error = err.message || 'Failed to load device configuration.';
  } finally {
    dcUi.loadingConfig = false;
    if (pane?.isConnected) paintView(pane, ctx);
  }
}

async function loadProjectsAndConfig(pane, ctx, { preferProjectId = null } = {}) {
  dcUi.loadingProjects = true;
  dcUi.error = null;
  if (pane?.isConnected) paintView(pane, ctx);

  try {
    const [projData] = await Promise.all([
      fetchJson('/api/projects'),
      loadCatalogAndProtocols(),
    ]);
    dcUi.projects = Array.isArray(projData.projects) ? projData.projects : [];
    dcUi.loadedProjects = true;

    const extId = window.__mergeActiveAiProject?.id || null;
    const candidateId = preferProjectId || extId || dcUi.selectedProjectId || dcUi.projects[0]?.id || null;
    const resolved = dcUi.projects.some(p => p.id === candidateId)
      ? candidateId
      : (dcUi.projects[0]?.id || null);

    dcUi.selectedProjectId = resolved;
    dcUi.lastExternalProjectId = extId;

    if (resolved) {
      const chosen = dcUi.projects.find(p => p.id === resolved);
      if (chosen && (!window.__mergeActiveAiProject || window.__mergeActiveAiProject.id !== resolved)) {
        window.__mergeActiveAiProject = { ...chosen };
        dcUi.lastExternalProjectId = resolved;
        void window.__winccShell?.syncProject?.(chosen, { isExisting: true });
      }
      dcUi.loadingProjects = false;
      await loadProjectDeviceConfig(resolved, pane, ctx);
      return;
    }

    dcUi.devices = [];
    dcUi.customColumns = [];
    dcUi.tagSummary = { totalTags: 0, tagLimit: null, revision: 1 };
    dcUi.tagLimitInput = '';
  } catch (err) {
    dcUi.error = err.message || 'Failed to load projects.';
  } finally {
    dcUi.loadingProjects = false;
    if (pane?.isConnected) paintView(pane, ctx);
  }
}

async function openProjectInCollectors(projectId, selectDeviceId, ctx) {
  if (!projectId) return;
  try {
    const data = await fetchJson(`/api/projects/${encodeURIComponent(projectId)}`);
    const fullProject = data.project || getSelectedProjectRecord();
    if (!fullProject) throw new Error('Project not found.');
    window.__mergeActiveAiProject = fullProject;
    if (selectDeviceId) {
      window.__mergeSelectDeviceId = selectDeviceId;
      window.__mergeSingleDeviceFocus = selectDeviceId;
    } else {
      window.__mergeSelectDeviceId = null;
      window.__mergeSingleDeviceFocus = null;
    }
    if (typeof ctx?.openAiProject === 'function') {
      ctx.openAiProject(fullProject, 'collectors', selectDeviceId || null);
    } else {
      ctx?.setView?.('collectors');
    }
  } catch (err) {
    showToast(`Failed to open project in Connectivity: ${err.message}`);
  }
}

async function handleSaveTagLimit(pane, ctx) {
  const projectId = dcUi.selectedProjectId;
  if (!projectId || dcUi.savingLimit) return;

  const raw = String(dcUi.tagLimitInput ?? '').trim();
  let tagLimit = null;
  if (raw !== '') {
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100000) {
      dcUi.error = 'Tag limit must be an integer between 1 and 100000, or blank for Unlimited.';
      paintView(pane, ctx);
      return;
    }
    tagLimit = parsed;
  }

  dcUi.savingLimit = true;
  dcUi.error = null;
  paintView(pane, ctx);
  try {
    const data = await fetchJson(`/api/projects/${encodeURIComponent(projectId)}/tag-limit`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tagLimit }),
    });
    dcUi.tagSummary = {
      totalTags: Number(data.totalTags ?? dcUi.tagSummary.totalTags),
      tagLimit: data.tagLimit ?? null,
      revision: Number(data.revision ?? dcUi.tagSummary.revision),
    };
    dcUi.tagLimitInput = dcUi.tagSummary.tagLimit !== null ? String(dcUi.tagSummary.tagLimit) : '';

    const rec = getSelectedProjectRecord();
    if (rec) {
      rec.tagLimit = dcUi.tagSummary.tagLimit;
      rec.revision = dcUi.tagSummary.revision;
    }
    if (window.__mergeActiveAiProject?.id === projectId) {
      window.__mergeActiveAiProject = {
        ...window.__mergeActiveAiProject,
        tagLimit: dcUi.tagSummary.tagLimit,
        revision: dcUi.tagSummary.revision,
      };
    }
    const limitToast = dcUi.tagSummary.tagLimit !== null
      ? `Project tag limit updated to ${dcUi.tagSummary.tagLimit} tags.`
      : 'Project tag limit set to Unlimited.';
    showToast(limitToast);
    try {
      const logFn = window.__winccShell?.logInfo || window.__winccShell?.winccLogInfo;
      logFn?.('ok', limitToast);
      window.__winccShell?.setStatusText?.(limitToast, 'ok');
      window.__winccShell?.renderDetailsView?.();
    } catch {}
  } catch (err) {
    dcUi.error = err.message || 'Failed to save project tag limit.';
  } finally {
    dcUi.savingLimit = false;
    if (pane?.isConnected) paintView(pane, ctx);
  }
}

async function mutateDeviceConfig(payload, pane, ctx, successToast = null) {
  const projectId = dcUi.selectedProjectId;
  if (!projectId || dcUi.busy) return;

  dcUi.busy = true;
  dcUi.error = null;
  dcUi.statusMsg = 'Validating and saving…';
  paintView(pane, ctx);

  try {
    const data = await fetchJson(`/api/device-config?project_id=${encodeURIComponent(projectId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    dcUi.devices = Array.isArray(data.devices) ? data.devices : [];
    dcUi.customColumns = Array.isArray(data.custom_columns) ? data.custom_columns : [];
    dcUi.incomplete = Number(
      data.incomplete ?? dcUi.devices.filter(d => d.configuration_status === 'incomplete').length,
    );
    if (data.tagSummary) {
      dcUi.tagSummary = {
        totalTags: Number(data.tagSummary.totalTags ?? dcUi.tagSummary.totalTags),
        tagLimit: data.tagSummary.tagLimit ?? dcUi.tagSummary.tagLimit,
        revision: Number(data.tagSummary.revision ?? dcUi.tagSummary.revision),
      };
    }
    dcUi.addingColumn = false;
    dcUi.columnLabelInput = '';
    dcUi.editDevice = null;
    dcUi.statusMsg = `Saved and verified (${dcUi.devices.length} devices, ${dcUi.incomplete} incomplete).`;

    const rec = getSelectedProjectRecord();
    if (rec) {
      rec.deviceCount = dcUi.devices.length;
      rec.tagCount = dcUi.tagSummary.totalTags;
    }
    if (successToast) showToast(successToast);
    try {
      if (typeof window.__winccShell?.refreshDevices === 'function') {
        void window.__winccShell.refreshDevices(projectId);
      } else {
        window.dispatchEvent(new CustomEvent('merge:devices-updated'));
      }
      const logFn = window.__winccShell?.logInfo || window.__winccShell?.winccLogInfo;
      logFn?.('ok', successToast || dcUi.statusMsg);
      window.__winccShell?.setStatusText?.(dcUi.statusMsg, 'ok');
    } catch {}
  } catch (err) {
    dcUi.error = err.message || 'Failed to save device configuration.';
    dcUi.statusMsg = null;
  } finally {
    dcUi.busy = false;
    if (pane?.isConnected) paintView(pane, ctx);
  }
}

function readDeviceFormValues(formEl) {
  const draft = dcUi.editDevice;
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

  const customValues = {};
  for (const col of dcUi.customColumns) {
    const el = formEl.querySelector(`[data-custom-col-input="${col.id}"]`);
    const raw = el ? el.value : '';
    customValues[col.id] = raw === '' ? null : raw;
  }
  values.custom_values = customValues;

  return {
    action: draft?.id ? 'update' : 'create',
    ...(draft?.id ? { id: draft.id, revision: draft.revision } : {}),
    values,
  };
}

function renderTagLimitBarHtml() {
  const { totalTags, tagLimit } = dcUi.tagSummary;
  const isOver = tagLimit !== null && totalTags > tagLimit;
  const isAt = tagLimit !== null && totalTags === tagLimit;
  const chipCls = isOver ? 'crit' : isAt ? 'warn' : 'info';
  const limitLabel = tagLimit !== null ? String(tagLimit) : 'Unlimited';

  return `
    <div class="tia-alert-banner info" style="margin-bottom:8px;">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <span style="display:inline-flex;align-items:center;gap:5px;font-size:11px;font-weight:700;color:#2c3d52;text-transform:uppercase;letter-spacing:0.03em;">
          ${winccIcon('tags', 13)}<span>Project Tag Limit</span>
        </span>
        <span class="tia-badge ${chipCls} num">
          ${totalTags} / ${escHtml(limitLabel)} tags
        </span>
        ${isOver ? '<span class="tia-badge crit">Over limit</span>' : ''}
      </div>

      <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
        <button class="tia-btn sm" type="button" id="dcLimitMinusBtn" title="Decrease limit by 10" ${dcUi.savingLimit ? 'disabled' : ''}>-</button>
        <input
          class="tia-input num"
          id="dcTagLimitInput"
          type="number"
          min="1"
          max="100000"
          step="1"
          placeholder="Unlimited"
          aria-label="Project tag limit"
          value="${escHtml(dcUi.tagLimitInput)}"
          style="width:104px;height:20px;text-align:center;"
          ${dcUi.savingLimit ? 'disabled' : ''}
        />
        <button class="tia-btn sm" type="button" id="dcLimitPlusBtn" title="Increase limit by 10" ${dcUi.savingLimit ? 'disabled' : ''}>+</button>
        <button class="tia-btn sm" type="button" id="dcLimitUnlimitedBtn" ${dcUi.savingLimit ? 'disabled' : ''}>Unlimited</button>
        <button class="tia-btn sm primary" type="button" id="dcLimitSaveBtn" ${dcUi.savingLimit ? 'disabled' : ''}>
          ${winccIcon('save', 12)}<span>${dcUi.savingLimit ? 'Saving…' : 'Save Limit'}</span>
        </button>
      </div>
    </div>
  `;
}

function renderAddColumnFormHtml() {
  if (!dcUi.addingColumn) return '';
  return `
    <form id="dcAddColForm" class="tia-fieldset" style="background:#f8fafc;margin-bottom:8px;display:flex;align-items:flex-end;gap:8px;flex-wrap:wrap;">
      <div class="builder-field" style="flex:1 1 240px;min-width:180px;">
        <label for="dcNewColInput">New Custom Column Label</label>
        <input
          class="input"
          id="dcNewColInput"
          type="text"
          maxlength="80"
          required
          placeholder="e.g. Panel ID, Zone, Serial Number, Cabinet…"
          value="${escHtml(dcUi.columnLabelInput)}"
          ${dcUi.busy ? 'disabled' : ''}
        />
      </div>
      <button class="tia-btn sm primary" type="submit" ${dcUi.busy ? 'disabled' : ''}>${winccIcon('save', 12)}<span>Save Column</span></button>
      <button class="tia-btn sm" type="button" id="dcCancelColBtn" ${dcUi.busy ? 'disabled' : ''}>${winccIcon('close', 12)}<span>Cancel</span></button>
    </form>
  `;
}

function renderDeviceFormHtml() {
  const ed = dcUi.editDevice;
  if (!ed) return '';

  const typeList = [...dcUi.catalogTypes];
  if (ed.device_type && !typeList.includes(ed.device_type)) {
    typeList.unshift(ed.device_type);
  }

  const protoList = [...dcUi.protocolOptions];
  if (ed.protocol && !protoList.some(p => p.id === ed.protocol)) {
    protoList.unshift({ id: ed.protocol, label: ed.protocol });
  }

  const baudList = [...STANDARD_BAUD_RATES];
  const curBaud = ed.baud_rate !== '' && ed.baud_rate !== null ? Number(ed.baud_rate) : null;
  if (curBaud && !baudList.includes(curBaud)) {
    baudList.unshift(curBaud);
  }

  return `
    <form id="dcDeviceForm" style="padding:10px;margin-bottom:10px;border:1px solid var(--flow-cyan-border);background:var(--bg-elevated);border-radius:var(--radius-xs);">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;flex-wrap:wrap;">
        <strong style="font-size:12px;color:var(--text-primary);">
          ${ed.id ? `Edit Device — ${escHtml(ed.device_name || ed.id)}` : 'Add Draft Device'}
        </strong>
        <span style="font-size:10.5px;color:var(--text-muted);">Leave optional fields blank to keep them unconfigured.</span>
      </div>

      <div style="display:grid;grid-template-columns:repeat(auto-fill, minmax(175px, 1fr));gap:8px;margin-bottom:10px;">
        <div class="builder-field">
          <label>Device Name *</label>
          <input class="input" name="device_name" type="text" required maxlength="160" placeholder="e.g. VFD-Pump-01" value="${escHtml(String(ed.device_name ?? ''))}" ${dcUi.busy ? 'disabled' : ''} />
        </div>

        <div class="builder-field">
          <label>Device Type</label>
          <select class="tb-select" name="device_type" style="max-width:none;width:100%;" ${dcUi.busy ? 'disabled' : ''}>
            <option value="">Not configured</option>
            ${typeList.map(t => `<option value="${escHtml(t)}" ${ed.device_type === t ? 'selected' : ''}>${escHtml(t)}</option>`).join('')}
          </select>
        </div>

        <div class="builder-field">
          <label>Brand</label>
          <input class="input" name="brand" type="text" maxlength="160" placeholder="e.g. ABB, Siemens, Delta" value="${escHtml(String(ed.brand ?? ''))}" ${dcUi.busy ? 'disabled' : ''} />
        </div>

        <div class="builder-field">
          <label>Model</label>
          <input class="input" name="model" type="text" maxlength="160" placeholder="e.g. ACS380, V20" value="${escHtml(String(ed.model ?? ''))}" ${dcUi.busy ? 'disabled' : ''} />
        </div>

        <div class="builder-field">
          <label>Protocol</label>
          <select class="tb-select" name="protocol" style="max-width:none;width:100%;" ${dcUi.busy ? 'disabled' : ''}>
            <option value="">Not configured</option>
            ${protoList.map(p => `<option value="${escHtml(p.id)}" ${ed.protocol === p.id ? 'selected' : ''}>${escHtml(p.label)}</option>`).join('')}
          </select>
        </div>

        <div class="builder-field">
          <label>Slave / Unit ID</label>
          <input class="input num" name="slave_id" type="number" step="1" min="0" placeholder="e.g. 1" value="${escHtml(String(ed.slave_id ?? ''))}" ${dcUi.busy ? 'disabled' : ''} />
        </div>

        <div class="builder-field">
          <label>Host / IP</label>
          <input class="input num" name="device_host" type="text" maxlength="254" placeholder="e.g. 192.168.1.50" value="${escHtml(String(ed.device_host ?? ''))}" ${dcUi.busy ? 'disabled' : ''} />
        </div>

        <div class="builder-field">
          <label>Port</label>
          <input class="input num" name="port" type="number" step="1" min="1" max="65535" placeholder="e.g. 502" value="${escHtml(String(ed.port ?? ''))}" ${dcUi.busy ? 'disabled' : ''} />
        </div>

        <div class="builder-field">
          <label>COM Port</label>
          <input class="input num" name="com_port" type="text" maxlength="200" placeholder="e.g. COM3 or /dev/ttyUSB0" value="${escHtml(String(ed.com_port ?? ''))}" ${dcUi.busy ? 'disabled' : ''} />
        </div>

        <div class="builder-field">
          <label>Baud Rate</label>
          <select class="tb-select num" name="baud_rate" style="max-width:none;width:100%;" ${dcUi.busy ? 'disabled' : ''}>
            <option value="">Not configured</option>
            ${baudList.map(b => `<option value="${b}" ${String(ed.baud_rate ?? '') === String(b) ? 'selected' : ''}>${b}</option>`).join('')}
          </select>
        </div>

        <div class="builder-field">
          <label>Parity</label>
          <select class="tb-select" name="parity" style="max-width:none;width:100%;" ${dcUi.busy ? 'disabled' : ''}>
            <option value="">Not configured</option>
            ${['none', 'even', 'odd'].map(v => `<option value="${v}" ${String(ed.parity || '').toLowerCase() === v ? 'selected' : ''}>${v}</option>`).join('')}
          </select>
        </div>

        <div class="builder-field">
          <label>Data Bits</label>
          <select class="tb-select num" name="data_bits" style="max-width:none;width:100%;" ${dcUi.busy ? 'disabled' : ''}>
            <option value="">Not configured</option>
            <option value="7" ${String(ed.data_bits ?? '') === '7' ? 'selected' : ''}>7</option>
            <option value="8" ${String(ed.data_bits ?? '') === '8' ? 'selected' : ''}>8</option>
          </select>
        </div>

        <div class="builder-field">
          <label>Stop Bits</label>
          <select class="tb-select num" name="stop_bits" style="max-width:none;width:100%;" ${dcUi.busy ? 'disabled' : ''}>
            <option value="">Not configured</option>
            <option value="1" ${String(ed.stop_bits ?? '') === '1' ? 'selected' : ''}>1</option>
            <option value="2" ${String(ed.stop_bits ?? '') === '2' ? 'selected' : ''}>2</option>
          </select>
        </div>

        <div class="builder-field">
          <label>Response Timeout (ms)</label>
          <input class="input num" name="response_timeout_ms" type="number" step="1" min="0" placeholder="e.g. 2000" value="${escHtml(String(ed.response_timeout_ms ?? ''))}" ${dcUi.busy ? 'disabled' : ''} />
        </div>

        <div class="builder-field">
          <label>Inter-Request Gap (ms)</label>
          <input class="input num" name="inter_request_gap_ms" type="number" step="1" min="0" placeholder="e.g. 50" value="${escHtml(String(ed.inter_request_gap_ms ?? ''))}" ${dcUi.busy ? 'disabled' : ''} />
        </div>

        <div class="builder-field">
          <label>Read Retries</label>
          <input class="input num" name="read_retries" type="number" step="1" min="0" placeholder="e.g. 2" value="${escHtml(String(ed.read_retries ?? ''))}" ${dcUi.busy ? 'disabled' : ''} />
        </div>

        <div class="builder-field">
          <label>Backoff (ms)</label>
          <input class="input num" name="backoff_ms" type="number" step="1" min="0" placeholder="e.g. 500" value="${escHtml(String(ed.backoff_ms ?? ''))}" ${dcUi.busy ? 'disabled' : ''} />
        </div>

        <div class="builder-field">
          <label>Enabled</label>
          <select class="tb-select" name="enabled" style="max-width:none;width:100%;" ${dcUi.busy ? 'disabled' : ''}>
            <option value="true" ${ed.enabled !== 'false' ? 'selected' : ''}>true (Enabled)</option>
            <option value="false" ${ed.enabled === 'false' ? 'selected' : ''}>false (Disabled)</option>
          </select>
        </div>

        ${dcUi.customColumns.map(col => `
          <div class="builder-field">
            <label>${escHtml(col.label)}</label>
            <input
              class="input"
              type="text"
              maxlength="2000"
              data-custom-col-input="${escHtml(col.id)}"
              placeholder="Custom value…"
              value="${escHtml(String(ed.custom_values?.[col.id] ?? ''))}"
              ${dcUi.busy ? 'disabled' : ''}
            />
          </div>
        `).join('')}
      </div>

      <div style="display:flex;justify-content:flex-end;gap:6px;">
        <button class="tia-btn sm" type="button" id="dcCancelDevBtn" ${dcUi.busy ? 'disabled' : ''}>${winccIcon('close', 12)}<span>Cancel</span></button>
        <button class="tia-btn sm primary" type="submit" ${dcUi.busy ? 'disabled' : ''}>
          ${winccIcon('save', 12)}<span>${dcUi.busy ? 'Saving…' : 'Save Configuration'}</span>
        </button>
      </div>
    </form>
  `;
}

function renderDeviceTableHtml() {
  const colCount = 14 + dcUi.customColumns.length;
  return `
    <div class="table-wrap" style="overflow-x:auto;">
      <table class="tia-grid">
        <thead>
          <tr>
            <th>DEVICE NAME</th>
            <th>DEVICE TYPE</th>
            <th>BRAND</th>
            <th>MODEL</th>
            <th>PROTOCOL</th>
            <th>SLAVE / UNIT</th>
            <th>HOST / IP</th>
            <th>PORT</th>
            <th>COM PORT</th>
            <th>BAUD</th>
            <th>TIMEOUT (ms)</th>
            <th>TAGS</th>
            ${dcUi.customColumns.map(col => `
              <th>
                <span style="display:inline-flex;align-items:center;gap:4px;">
                  <span>${escHtml(col.label)}</span>
                  <button
                    class="tia-pane-action-btn"
                    type="button"
                    data-dc-del-col="${escHtml(col.id)}"
                    title="Delete column ${escHtml(col.label)}"
                    aria-label="Delete column ${escHtml(col.label)}"
                    ${dcUi.busy ? 'disabled' : ''}
                  >${winccIcon('close', 11)}</button>
                </span>
              </th>
            `).join('')}
            <th>STATUS</th>
            <th>ACTIONS</th>
          </tr>
        </thead>
        <tbody>
          ${dcUi.loadingConfig && !dcUi.devices.length
            ? `<tr><td colspan="${colCount}" style="text-align:center;padding:18px;color:#596678;">Loading project devices…</td></tr>`
            : dcUi.devices.map(dev => {
              const isComplete = dev.configuration_status === 'complete';
              return `
                <tr class="${dcUi.editDevice?.id === dev.id ? 'selected' : ''}">
                  <td style="white-space:nowrap;">
                    <strong>${escHtml(dev.device_name)}</strong>
                    ${dev.enabled === false ? ' <span class="tia-badge warn" style="font-size:9px;">Disabled</span>' : ''}
                  </td>
                  <td>${displayCell(dev.device_type)}</td>
                  <td>${displayCell(dev.brand)}</td>
                  <td>${displayCell(dev.model)}</td>
                  <td class="num">${displayCell(dev.protocol)}</td>
                  <td class="num">${displayCell(dev.slave_id)}</td>
                  <td class="num">${displayCell(dev.device_host)}</td>
                  <td class="num">${displayCell(dev.port)}</td>
                  <td class="num">${displayCell(dev.com_port)}</td>
                  <td class="num">${displayCell(dev.baud_rate)}</td>
                  <td class="num">${displayCell(dev.response_timeout_ms)}</td>
                  <td class="num"><strong>${Number(dev.tag_count || 0)}</strong></td>
                  ${dcUi.customColumns.map(col => `<td>${displayCell(dev.custom_values?.[col.id])}</td>`).join('')}
                  <td>
                    <span class="tia-badge ${isComplete ? 'ok' : 'warn'}">
                      ${isComplete ? 'Complete' : 'Incomplete'}
                    </span>
                  </td>
                  <td style="white-space:nowrap;">
                    <div style="display:inline-flex;gap:4px;align-items:center;">
                      <button class="tia-btn sm primary" type="button" data-dc-configure="${escHtml(dev.id)}" ${dcUi.busy ? 'disabled' : ''}>${winccIcon('comm', 12)}<span>Configure</span></button>
                      <button class="tia-btn sm" type="button" data-dc-edit="${escHtml(dev.id)}" ${dcUi.busy ? 'disabled' : ''}>${winccIcon('edit', 12)}<span>Edit</span></button>
                      <button class="tia-btn sm danger" type="button" data-dc-delete="${escHtml(dev.id)}" ${dcUi.busy ? 'disabled' : ''}>${winccIcon('delete', 12)}<span>Delete</span></button>
                    </div>
                  </td>
                </tr>
              `;
            }).join('') || `<tr><td colspan="${colCount}" style="text-align:center;padding:18px;color:#596678;">No saved device instances yet. Click "Add Draft Device" to add one.</td></tr>`}
        </tbody>
      </table>
    </div>
  `;
}

function paintView(pane, ctx) {
  const activeProj = getSelectedProjectRecord();
  const completeCount = dcUi.devices.filter(d => d.configuration_status === 'complete').length;

  pane.innerHTML = `
    <div class="tia-subbar" style="margin:-8px -10px 8px -10px;">
      <div class="tia-subbar-group">
        <span style="display:inline-flex;align-items:center;gap:6px;font-weight:700;color:#1d242e;">
          ${winccIcon('devices', 15)}
          <span>Device Configuration Table</span>
        </span>
        ${activeProj ? `<span class="tia-badge info">${escHtml(activeProj.name)}</span>` : ''}
      </div>
      <div class="tia-subbar-group">
        ${dcUi.projects.length ? `
          <select class="tb-select" id="dcProjectSelect" aria-label="Select project" style="width:auto;min-width:190px;max-width:280px;height:22px;">
            ${dcUi.projects.map(p => `<option value="${escHtml(p.id)}" ${p.id === dcUi.selectedProjectId ? 'selected' : ''}>${escHtml(p.name)} (${escHtml(p.type || 'SCADA')})</option>`).join('')}
          </select>
          <button class="tia-btn sm primary" type="button" id="dcGoCollectorsBtn">${winccIcon('comm', 12)}<span>Communication &amp; Tags</span></button>
        ` : ''}
        <button class="tia-btn sm" type="button" id="dcRefreshBtn">${winccIcon('refresh', 12)}<span>Refresh</span></button>
      </div>
    </div>

    ${dcUi.error ? `<div class="tia-alert-banner crit" role="alert"><span style="display:inline-flex;align-items:center;gap:6px;">${winccIcon('error', 14, 'tia-icon-crit')}<span>${escHtml(dcUi.error)}</span></span></div>` : ''}

    ${dcUi.loadingProjects && !dcUi.loadedProjects
      ? '<div class="tia-empty-state">Loading saved projects…</div>'
      : !dcUi.projects.length
        ? `
          <div class="tia-empty-state" style="padding:24px 14px;">
            <div style="font-size:13px;font-weight:700;color:#1d242e;">No saved projects yet</div>
            <div>Create a project using AI Prompt or open an existing project to manage device configurations and tag limits.</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center;margin-top:4px;">
              <button class="tia-btn sm primary" type="button" id="dcEmptyBuilderBtn">${winccIcon('new-project', 12)}<span>Create Project via AI Prompt</span></button>
              <button class="tia-btn sm" type="button" id="dcEmptyExistingBtn">${winccIcon('existing-project', 12)}<span>Open Existing Projects</span></button>
            </div>
          </div>
        `
        : `
          ${renderTagLimitBarHtml()}

          <div class="tia-fieldset">
            <div class="tia-fieldset-title" style="flex-wrap:wrap;gap:8px;">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                ${winccIcon('devices', 14)}
                <span>Project Devices</span>
                <span class="tia-badge num">${dcUi.devices.length} ${dcUi.devices.length === 1 ? 'device' : 'devices'}</span>
                <span class="tia-badge ok num">${completeCount} Complete</span>
                ${dcUi.incomplete > 0 ? `<span class="tia-badge warn num">${dcUi.incomplete} Incomplete</span>` : ''}
              </div>
              <div style="display:flex;gap:5px;align-items:center;flex-wrap:wrap;">
                <button class="tia-btn sm primary" type="button" id="dcAddDevBtn" ${dcUi.busy ? 'disabled' : ''}>${winccIcon('add', 12)}<span>Add Draft Device</span></button>
                <button class="tia-btn sm" type="button" id="dcAddColBtn" ${(dcUi.busy || dcUi.customColumns.length >= 50) ? 'disabled' : ''}>${winccIcon('add', 12)}<span>Add Column</span></button>
              </div>
            </div>

            <div>
              <div style="font-size:11px;color:#596678;margin-bottom:7px;">
                Project device configuration · blank fields remain unconfigured. Times are in milliseconds (ms). Click Configure on any device to open its dedicated configuration editor.
              </div>
              ${dcUi.statusMsg ? `<div role="status" class="tia-alert-banner ok" style="padding:4px 8px;margin-bottom:8px;"><span style="display:inline-flex;align-items:center;gap:5px;">${winccIcon('check', 13, 'tia-icon-ok')}<span>${escHtml(dcUi.statusMsg)}</span></span></div>` : ''}

              ${renderAddColumnFormHtml()}
              ${renderDeviceFormHtml()}
              ${renderDeviceTableHtml()}
            </div>
          </div>
        `}
  `;

  // Wire top-level actions
  pane.querySelector('#dcRefreshBtn')?.addEventListener('click', () => {
    void loadProjectsAndConfig(pane, ctx, { preferProjectId: dcUi.selectedProjectId });
  });
  pane.querySelector('#dcEmptyBuilderBtn')?.addEventListener('click', () => ctx?.setView?.('builder'));
  pane.querySelector('#dcEmptyExistingBtn')?.addEventListener('click', () => ctx?.setView?.('existing-projects'));

  pane.querySelector('#dcProjectSelect')?.addEventListener('change', (e) => {
    const nextId = e.target.value;
    dcUi.selectedProjectId = nextId;
    dcUi.lastExternalProjectId = nextId;
    dcUi.addingColumn = false;
    dcUi.editDevice = null;
    dcUi.statusMsg = null;
    const chosen = dcUi.projects.find(p => p.id === nextId);
    if (chosen) {
      window.__mergeActiveAiProject = { ...chosen };
      window.__winccShell?.syncProject?.(chosen, { isExisting: true });
    }
    void loadProjectDeviceConfig(nextId, pane, ctx);
  });

  pane.querySelector('#dcGoCollectorsBtn')?.addEventListener('click', () => {
    void openProjectInCollectors(dcUi.selectedProjectId, null, ctx);
  });

  // Wire Tag Limit Bar
  const limitInput = pane.querySelector('#dcTagLimitInput');
  limitInput?.addEventListener('input', (e) => {
    dcUi.tagLimitInput = e.target.value;
  });
  limitInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void handleSaveTagLimit(pane, ctx);
    }
  });
  pane.querySelector('#dcLimitMinusBtn')?.addEventListener('click', () => {
    const cur = dcUi.tagLimitInput.trim() === '' ? null : Number(dcUi.tagLimitInput);
    const next = cur !== null && Number.isFinite(cur)
      ? Math.max(1, Math.floor(cur) - 10)
      : Math.max(1, dcUi.tagSummary.totalTags || 10);
    dcUi.tagLimitInput = String(next);
    if (limitInput) limitInput.value = dcUi.tagLimitInput;
  });
  pane.querySelector('#dcLimitPlusBtn')?.addEventListener('click', () => {
    const cur = dcUi.tagLimitInput.trim() === '' ? null : Number(dcUi.tagLimitInput);
    const next = cur !== null && Number.isFinite(cur)
      ? Math.min(100000, Math.floor(cur) + 10)
      : Math.min(100000, (Math.ceil((dcUi.tagSummary.totalTags || 0) / 10) * 10) + 10);
    dcUi.tagLimitInput = String(next);
    if (limitInput) limitInput.value = dcUi.tagLimitInput;
  });
  pane.querySelector('#dcLimitUnlimitedBtn')?.addEventListener('click', () => {
    dcUi.tagLimitInput = '';
    if (limitInput) limitInput.value = '';
  });
  pane.querySelector('#dcLimitSaveBtn')?.addEventListener('click', () => {
    void handleSaveTagLimit(pane, ctx);
  });

  // Wire Add Column & Add Device buttons
  pane.querySelector('#dcAddColBtn')?.addEventListener('click', () => {
    dcUi.addingColumn = !dcUi.addingColumn;
    dcUi.columnLabelInput = '';
    dcUi.error = null;
    paintView(pane, ctx);
    pane.querySelector('#dcNewColInput')?.focus();
  });
  pane.querySelector('#dcCancelColBtn')?.addEventListener('click', () => {
    dcUi.addingColumn = false;
    dcUi.columnLabelInput = '';
    paintView(pane, ctx);
  });
  pane.querySelector('#dcAddColForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const label = (pane.querySelector('#dcNewColInput')?.value || '').trim();
    dcUi.columnLabelInput = label;
    if (!label) {
      dcUi.error = 'Column label is required.';
      paintView(pane, ctx);
      return;
    }
    void mutateDeviceConfig(
      { changes: [], column_changes: [{ action: 'create', label }] },
      pane,
      ctx,
      `Added custom column "${label}".`,
    );
  });

  pane.querySelector('#dcAddDevBtn')?.addEventListener('click', () => {
    dcUi.editDevice = emptyDeviceDraft();
    dcUi.error = null;
    paintView(pane, ctx);
    pane.querySelector('#dcDeviceForm [name="device_name"]')?.focus();
  });
  pane.querySelector('#dcCancelDevBtn')?.addEventListener('click', () => {
    dcUi.editDevice = null;
    dcUi.error = null;
    paintView(pane, ctx);
  });
  pane.querySelector('#dcDeviceForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    try {
      const change = readDeviceFormValues(e.currentTarget);
      const actionVerb = change.action === 'update' ? 'Updated' : 'Added';
      void mutateDeviceConfig(
        { changes: [change], column_changes: [] },
        pane,
        ctx,
        `${actionVerb} device "${change.values.device_name}".`,
      );
    } catch (err) {
      dcUi.error = err.message || 'Invalid device configuration values.';
      paintView(pane, ctx);
    }
  });

  // Wire Table actions
  pane.querySelectorAll('[data-dc-del-col]').forEach(btn => {
    btn.addEventListener('click', () => {
      const colId = btn.dataset.dcDelCol;
      const col = dcUi.customColumns.find(c => c.id === colId);
      if (!col) return;
      if (!window.confirm(`Delete custom column "${col.label}" and all its values in this project?`)) return;
      void mutateDeviceConfig(
        { changes: [], column_changes: [{ action: 'delete', id: col.id, revision: col.revision }] },
        pane,
        ctx,
        `Deleted custom column "${col.label}".`,
      );
    });
  });

  pane.querySelectorAll('[data-dc-configure]').forEach(btn => {
    btn.addEventListener('click', () => {
      const devId = btn.dataset.dcConfigure;
      void openProjectInCollectors(dcUi.selectedProjectId, devId, ctx);
    });
  });

  pane.querySelectorAll('[data-dc-edit]').forEach(btn => {
    btn.addEventListener('click', () => {
      const dev = dcUi.devices.find(d => d.id === btn.dataset.dcEdit);
      if (!dev) return;
      dcUi.editDevice = deviceToDraft(dev);
      dcUi.error = null;
      paintView(pane, ctx);
      pane.querySelector('#dcDeviceForm')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  });

  pane.querySelectorAll('[data-dc-delete]').forEach(btn => {
    btn.addEventListener('click', () => {
      const dev = dcUi.devices.find(d => d.id === btn.dataset.dcDelete);
      if (!dev) return;
      if (!window.confirm(`Delete device "${dev.device_name}" and its saved tags from this project?`)) return;
      void mutateDeviceConfig(
        { changes: [{ action: 'delete', id: dev.id, revision: dev.revision }], column_changes: [] },
        pane,
        ctx,
        `Deleted device "${dev.device_name}".`,
      );
    });
  });
}

export function renderDeviceConfig(pane, ctx) {
  if (!pane) return;
  dcUi.lastPane = pane;
  dcUi.lastCtx = ctx;

  const extId = window.__mergeActiveAiProject?.id || null;
  const externalChanged = Boolean(extId && extId !== dcUi.lastExternalProjectId);
  if (externalChanged) {
    dcUi.selectedProjectId = extId;
    dcUi.lastExternalProjectId = extId;
    dcUi.editDevice = null;
    dcUi.addingColumn = false;
    dcUi.statusMsg = null;
  }

  paintView(pane, ctx);
  void loadProjectsAndConfig(pane, ctx, { preferProjectId: externalChanged ? extId : dcUi.selectedProjectId });
}
