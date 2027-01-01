// MERGE AI SCADA SYSTEM BUILDER — Enterprise License Manager UI (Phase 3)
// WinCC TIA Portal Industrial Workstation Module (Zero emojis, uniform SVG glyphs, strict XSS escaping).
// Admin-Only (`ctx.isAdmin === true`) — backend independently enforces 401/403 + CSRF.
//
// Supports 3 focused operational modes:
//   Mode A ('install-license'):    Admin Installment License Key Module (3.1)
//   Mode B ('unlock-tag-limit'):   Top-Bar Unlock Tag Limit (+N Hybrid-PQC Quota Key synced to License DB (PostgreSQL / SQLite)) (3.2)
//   Mode C ('hardened-installer'): Separate Hardened Windows Installer Export Action (3.3)

import { winccIcon } from '../../js/wincc-icons.js';

const paneStates = new WeakMap();

function escHtml(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeDownloadHref(rawUrl) {
  const s = String(rawUrl || '').trim();
  return s.startsWith('/api/license-manager/installer/builds/') ? s : '#';
}

function formatBytes(n) {
  const num = Number(n || 0);
  if (!Number.isFinite(num) || num <= 0) return '0 B';
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  return `${(num / (1024 * 1024)).toFixed(2)} MB`;
}

function formatIsoShort(iso) {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toISOString().replace('T', ' ').slice(0, 19) + 'Z';
  } catch {
    return String(iso);
  }
}

function downloadTextFile(filename, content, mime = 'text/plain; charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

async function copyText(text, showToast) {
  try {
    await navigator.clipboard.writeText(String(text || ''));
    showToast?.('Copied to clipboard.');
  } catch {
    showToast?.('Clipboard copy failed — select and copy manually.');
  }
}

async function apiJson(method, url, body = null) {
  const opts = {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: {},
  };
  if (body !== null && body !== undefined && method !== 'GET' && method !== 'HEAD') {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(url, opts);
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const msg = data?.error || `Request failed (HTTP ${res.status})`;
    const err = new Error(msg);
    err.status = res.status;
    err.code = data?.code || '';
    throw err;
  }
  return data;
}

function injectStylesOnce() {
  if (document.getElementById('ngx-licmgr-styles')) return;
  const style = document.createElement('style');
  style.id = 'ngx-licmgr-styles';
  style.textContent = `
    .lm-wrap { max-width: 1260px; margin: 0 auto; display: flex; flex-direction: column; gap: 10px; font-size: 11.5px; color: #1d242e; }
    .lm-topbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 10px; background: #f2f5f9; border: 1px solid #c3cdd9; border-radius: 2px; }
    .lm-tabs { display: inline-flex; gap: 4px; flex-wrap: wrap; }
    .lm-tab { display: inline-flex; align-items: center; gap: 5px; height: 26px; padding: 0 10px; font-size: 11px; font-weight: 600; background: #ffffff; border: 1px solid #b8c4d4; color: #2b3645; cursor: pointer; border-radius: 2px; }
    .lm-tab:hover { background: #e8eff8; border-color: #2d5991; }
    .lm-tab.active { background: #2d5991; border-color: #1f4370; color: #ffffff; }
    .lm-conn-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 10px; background: #ffffff; border: 1px solid #cfd7e2; border-radius: 2px; }
    .lm-grid-2 { display: grid; grid-template-columns: minmax(360px, 1.05fr) minmax(420px, 1.25fr); gap: 10px; align-items: start; }
    @media (max-width: 980px) { .lm-grid-2 { grid-template-columns: 1fr; } }
    .lm-form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
    @media (max-width: 640px) { .lm-form-grid { grid-template-columns: 1fr; } }
    .lm-field { display: flex; flex-direction: column; gap: 3px; }
    .lm-field.full { grid-column: 1 / -1; }
    .lm-field label { font-size: 10.5px; font-weight: 600; color: #364252; }
    .lm-input, .lm-select, .lm-textarea { width: 100%; box-sizing: border-box; border: 1px solid #b8c4d4; border-radius: 2px; padding: 5px 7px; font-size: 11.5px; color: #1d242e; background: #ffffff; }
    .lm-input:focus, .lm-select:focus, .lm-textarea:focus { outline: none; border-color: #2d5991; box-shadow: 0 0 0 1px rgba(45,89,145,0.2); }
    .lm-check-row { display: flex; flex-wrap: wrap; gap: 12px; padding: 4px 0; }
    .lm-check { display: inline-flex; align-items: center; gap: 5px; font-size: 11px; color: #2b3645; cursor: pointer; }
    .lm-secret-box { padding: 10px; background: #f3fbf5; border: 1px solid #62b67b; border-radius: 2px; display: flex; flex-direction: column; gap: 6px; }
    .lm-code-block { font-family: Consolas, 'Courier New', monospace; font-size: 11.5px; background: #1c2026; color: #eef2f6; padding: 7px 9px; border-radius: 2px; word-break: break-all; user-select: all; }
    .lm-presets { display: inline-flex; gap: 4px; flex-wrap: wrap; margin-top: 3px; }
    .lm-preset-btn { height: 20px; padding: 0 7px; font-size: 10px; font-weight: 600; border: 1px solid #b8c4d4; background: #f5f7fa; color: #2d5991; border-radius: 2px; cursor: pointer; }
    .lm-preset-btn:hover { background: #e3ecf7; border-color: #2d5991; }
    .lm-quota-preview { display: inline-flex; align-items: center; gap: 8px; padding: 5px 9px; background: #edf4fc; border: 1px solid #9dbce0; border-radius: 2px; font-weight: 600; color: #1e4270; }
    .lm-table-wrap { overflow-x: auto; max-height: 360px; overflow-y: auto; border: 1px solid #d5dce6; }
    .lm-sec-pills { display: flex; flex-wrap: wrap; gap: 6px; }
    .lm-muted { color: #596678; font-size: 10.5px; }
    .lm-err { padding: 7px 10px; background: #fdf2f2; border: 1px solid #e09c9c; color: #962222; border-radius: 2px; font-size: 11px; }
    .lm-ok { padding: 7px 10px; background: #eef9f1; border: 1px solid #79c48f; color: #1b6533; border-radius: 2px; font-size: 11px; }
  `;
  document.head.appendChild(style);
}

function resolveInitialMode(ctx) {
  const raw = String(
    ctx?.moduleOptions?.mode ||
    ctx?.focusFeatureId ||
    'install-license'
  ).trim().toLowerCase();
  if (raw === 'unlock-tag-limit') return 'unlock-tag-limit';
  if (raw === 'hardened-installer') return 'hardened-installer';
  return 'install-license';
}

export function unmountModule(pane) {
  paneStates.delete(pane);
}

export async function renderModule(pane, ctx = {}) {
  injectStylesOnce();

  if (!ctx?.isAdmin) {
    pane.innerHTML = `
      <div class="lm-wrap">
        <div class="tia-alert-banner crit">
          <div style="display:flex;align-items:center;gap:8px;">
            ${winccIcon('warning', 16)}
            <div>
              <div style="font-weight:700;">Administrator Privileges Required (HTTP 403)</div>
              <div style="font-size:11px;">Installment License Keys, Unlock Tag Limit, and Hardened Installer Export are restricted strictly to Mother System Administrators.</div>
            </div>
          </div>
        </div>
      </div>
    `;
    return;
  }

  const prev = paneStates.get(pane);
  const nextMode = resolveInitialMode(ctx);

  const st = prev || {
    mode: nextMode,
    showConfigDrawer: false,
    loading: false,
    loadAllSeq: 0,
    detailFetchSeq: 0,
    busyAction: '',
    error: '',
    notice: '',
    config: null,
    localProjects: [],
    connTest: null,
    auditVerify: null,
    customers: [],
    licenses: [],
    selectedLicenseId: '',
    selectedLicenseDetails: null,
    filterByActiveProject: Boolean(ctx?.projectId),
    lastIssuedLicense: null,
    lastIssuedTagUnlock: null,
    installerBuilds: [],
    lastExportedBuild: null,
    // Form drafts
    cfgUrl: '',
    cfgToken: '',
    cfgAllowHttp: false,
    custCode: '',
    custCompany: '',
    custContact: '',
    custEmail: '',
    regCustomerId: '',
    regProjectId: ctx?.projectId || '',
    regProjectName: ctx?.projectName || '',
    regDefaultTagLimit: '',
    licCustomerId: '',
    licProjectId: ctx?.projectId || '',
    licRedundancyMode: 'primary_standby',
    licMaxSeats: '2',
    licBaseTagLimit: '',
    licType: 'perpetual',
    licExpiresAt: '',
    licPoNumber: '',
    licNotes: '',
    licAllowOffline: true,
    licAllowAirgap: true,
    licAllowVm: true,
    unlockLicenseId: '',
    unlockScope: 'license_all_seats',
    unlockTargetActivationId: '',
    unlockDeltaTags: '20',
    unlockPoNumber: '',
    unlockNote: '',
    unlockExpiresAt: '',
    instProjectId: ctx?.projectId || '',
    instVersion: '1.0.0',
    instPublisher: 'NGX Industrial Automation',
    instExportMode: 'standard',
    instIncludeCatalog: true,
    instIncludeNative: true,
    instClientAuthorityUrl: '',
    instAllowCustomUrl: false,
    instAllowInsecureHttp: false,
  };

  st.mode = nextMode;
  st.ctx = ctx;
  if (ctx?.projectId) {
    if (!st.regProjectId) st.regProjectId = ctx.projectId;
    if (!st.regProjectName && ctx.projectName) st.regProjectName = ctx.projectName;
    if (!st.licProjectId) st.licProjectId = ctx.projectId;
    if (!st.instProjectId) st.instProjectId = ctx.projectId;
  }
  paneStates.set(pane, st);

  function isMounted() {
    return paneStates.get(pane) === st;
  }

  async function loadAllData() {
    const seq = ++st.loadAllSeq;
    st.loading = true;
    st.error = '';
    render();
    try {
      const cfgRes = await apiJson('GET', '/api/license-manager/config');
      if (!isMounted() || seq !== st.loadAllSeq) return;
      st.config = cfgRes.config || null;
      st.localProjects = Array.isArray(cfgRes.localProjects) ? cfgRes.localProjects : [];
      if (!st.cfgUrl && st.config?.licenseServerUrl) {
        st.cfgUrl = st.config.licenseServerUrl;
        st.cfgAllowHttp = Boolean(st.config.allowInsecureHttp);
      }
      if (!st.config?.configured) {
        st.showConfigDrawer = true;
      }

      // Sync project defaults from active local project if available
      const activePid = st.ctx?.projectId || '';
      const localActive = st.localProjects.find((p) => p.id === activePid) || st.localProjects[0] || null;
      if (localActive) {
        if (!st.regProjectId) st.regProjectId = localActive.id;
        if (!st.regProjectName) st.regProjectName = localActive.name;
        if (!st.licProjectId) st.licProjectId = localActive.id;
        if (!st.instProjectId) st.instProjectId = localActive.id;
        if (localActive.tagLimit) {
          if (!st.regDefaultTagLimit) st.regDefaultTagLimit = String(localActive.tagLimit);
          if (!st.licBaseTagLimit) st.licBaseTagLimit = String(localActive.tagLimit);
        }
      }

      const buildsRes = await apiJson(
        'GET',
        activePid && st.filterByActiveProject
          ? `/api/license-manager/installer/builds?projectId=${encodeURIComponent(activePid)}`
          : '/api/license-manager/installer/builds'
      );
      if (!isMounted() || seq !== st.loadAllSeq) return;
      st.installerBuilds = Array.isArray(buildsRes.builds) ? buildsRes.builds : [];

      if (st.config?.configured) {
        const licQuery = st.filterByActiveProject && activePid
          ? `?projectId=${encodeURIComponent(activePid)}`
          : '';
        const [custRes, licRes] = await Promise.all([
          apiJson('GET', '/api/license-manager/customers'),
          apiJson('GET', `/api/license-manager/licenses${licQuery}`),
        ]);
        if (!isMounted() || seq !== st.loadAllSeq) return;
        st.customers = Array.isArray(custRes.customers) ? custRes.customers : [];
        st.licenses = Array.isArray(licRes.licenses) ? licRes.licenses : [];

        if (st.customers.length > 0) {
          if (!st.regCustomerId) st.regCustomerId = st.customers[0].customerId;
          if (!st.licCustomerId) st.licCustomerId = st.customers[0].customerId;
        }

        const activeLicenses = st.licenses.filter((l) => l.status === 'active');
        if (st.licenses.length > 0) {
          if (!st.selectedLicenseId || !st.licenses.some((l) => l.licenseId === st.selectedLicenseId)) {
            st.selectedLicenseId = st.licenses[0].licenseId;
          }
          if (!st.unlockLicenseId || !activeLicenses.some((l) => l.licenseId === st.unlockLicenseId)) {
            st.unlockLicenseId = activeLicenses[0]?.licenseId || '';
          }
          const detailId = st.mode === 'unlock-tag-limit' ? st.unlockLicenseId : st.selectedLicenseId;
          if (detailId) {
            await loadLicenseDetails(detailId, { silent: true });
          } else {
            st.selectedLicenseDetails = null;
          }
        } else {
          st.selectedLicenseId = '';
          st.unlockLicenseId = '';
          st.selectedLicenseDetails = null;
        }
      }
    } catch (err) {
      if (!isMounted() || seq !== st.loadAllSeq) return;
      st.error = err?.message || 'Failed to load license manager state.';
    } finally {
      if (isMounted() && seq === st.loadAllSeq) {
        st.loading = false;
        render();
      }
    }
  }

  async function loadLicenseDetails(licenseId, { silent = false } = {}) {
    const seq = ++st.detailFetchSeq;
    if (!licenseId) {
      st.selectedLicenseDetails = null;
      if (!silent) render();
      return;
    }
    try {
      const det = await apiJson('GET', `/api/license-manager/licenses/${encodeURIComponent(licenseId)}`);
      if (!isMounted() || seq !== st.detailFetchSeq) return;
      st.selectedLicenseDetails = det;
    } catch (err) {
      if (!isMounted() || seq !== st.detailFetchSeq) return;
      if (!silent) st.error = err?.message || 'Failed to load license details.';
    }
    if (!silent && isMounted() && seq === st.detailFetchSeq) render();
  }

  function renderConnectionBar() {
    const cfg = st.config;
    const isConn = Boolean(cfg?.configured);
    const nativeReady = Boolean(cfg?.nativeBinaries?.addonReady && cfg?.nativeBinaries?.installerStubReady);
    return `
      <div class="lm-conn-bar">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span style="display:inline-flex;align-items:center;gap:5px;font-weight:600;">
            ${winccIcon('network', 14)}
            <span>Central License Server:</span>
          </span>
          <span class="mono" style="font-size:11px;">${escHtml(cfg?.licenseServerUrl || 'Not configured')}</span>
          <span class="tia-badge ${isConn ? 'ok' : 'warn'}">${isConn ? 'CONFIGURED' : 'SETUP REQUIRED'}</span>
          ${st.connTest ? `<span class="tia-badge ${st.connTest.adminAuthVerified ? 'ok' : 'crit'}">${st.connTest.adminAuthVerified ? `VERIFIED · ${escHtml(st.connTest.activeKeyId || 'PQC')}` : 'AUTH ERROR'}</span>` : ''}
          ${st.auditVerify ? `<span class="tia-badge ${st.auditVerify.ok ? 'ok' : 'crit'}">AUDIT CHAIN: ${st.auditVerify.ok ? `OK (${escHtml(Number(st.auditVerify.verifiedCount) || 0)} rows)` : 'BROKEN'}</span>` : ''}
          <span class="tia-badge ${nativeReady ? 'info' : 'warn'}">RUST ENFORCER: ${nativeReady ? 'READY' : 'MISSING'}</span>
        </div>
        <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
          <button type="button" class="tia-btn sm" id="lmToggleConfigBtn">${st.showConfigDrawer ? 'Hide Connection' : 'Connection Settings'}</button>
          <button type="button" class="tia-btn sm" id="lmTestConnBtn" ${st.busyAction ? 'disabled' : ''}>Test Connection</button>
          <button type="button" class="tia-btn sm" id="lmVerifyAuditBtn" ${!isConn || st.busyAction ? 'disabled' : ''}>Verify Audit Chain</button>
          <button type="button" class="tia-btn sm" id="lmRefreshBtn" ${st.loading ? 'disabled' : ''}>${winccIcon('refresh', 12)}<span>Refresh</span></button>
        </div>
      </div>
      ${st.showConfigDrawer ? `
        <div class="tia-fieldset" style="margin:0;">
          <div class="tia-fieldset-title">
            <span>Central License Authority Connection (Encrypted SQLite · Write-Only Bearer Token)</span>
            <span class="lm-muted">Source: ${escHtml(cfg?.source || 'unconfigured')}</span>
          </div>
          <div class="lm-form-grid">
            <div class="lm-field">
              <label for="lmCfgUrl">License Server Base URL (HTTPS or loopback HTTP)</label>
              <input id="lmCfgUrl" class="lm-input mono" type="text" value="${escHtml(st.cfgUrl)}" placeholder="https://license.company.com or http://127.0.0.1:4800" />
            </div>
            <div class="lm-field">
              <label for="lmCfgToken">Admin Bearer Token (Write-Only${cfg?.tokenConfigured ? ` · Saved: ${escHtml(cfg.tokenMasked)}` : ''})</label>
              <input id="lmCfgToken" class="lm-input mono" type="password" value="${escHtml(st.cfgToken)}" placeholder="${cfg?.tokenConfigured ? 'Leave blank to keep existing encrypted token' : 'Paste >=32 char Admin API Token'}" autocomplete="new-password" />
            </div>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-top:8px;">
            <label class="lm-check">
              <input id="lmCfgAllowHttp" type="checkbox" ${st.cfgAllowHttp ? 'checked' : ''} />
              <span>Allow insecure HTTP for trusted private LAN IP (loopback always allowed)</span>
            </label>
            <div style="display:flex;gap:6px;">
              <button type="button" class="tia-btn sm primary" id="lmSaveConfigBtn" ${st.busyAction ? 'disabled' : ''}>Save Connection</button>
            </div>
          </div>
        </div>
      ` : ''}
    `;
  }

  function renderInstallLicenseMode() {
    const activePid = st.ctx?.projectId || '';
    const details = st.selectedLicenseDetails;
    const activeLic = details?.license || null;
    const activations = Array.isArray(details?.activations) ? details.activations : [];
    const unlocks = Array.isArray(details?.tagUnlocks) ? details.tagUnlocks : [];

    return `
      ${st.lastIssuedLicense ? `
        <div class="lm-secret-box">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <strong style="color:#1b6533;">Installment License Key Issued (ONE-TIME DISPLAY — Copy &amp; Store Securely Now!)</strong>
            <button type="button" class="tia-btn sm" id="lmDismissIssuedLicBtn">Dismiss</button>
          </div>
          <div class="lm-code-block" id="lmIssuedLicKeyText">${escHtml(st.lastIssuedLicense.licenseKey)}</div>
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;">
            <span class="lm-muted">
              License ID: <span class="mono">${escHtml(st.lastIssuedLicense.license?.licenseId || '')}</span> ·
              Project: <strong>${escHtml(st.lastIssuedLicense.license?.projectId || '')}</strong> ·
              Seats: <strong>${escHtml(st.lastIssuedLicense.license?.maxSeats)} (${escHtml(st.lastIssuedLicense.license?.redundancyMode)})</strong> ·
              Base Tag Limit: <strong>${escHtml(st.lastIssuedLicense.license?.baseTagLimit)}</strong>
            </span>
            <div style="display:flex;gap:6px;">
              <button type="button" class="tia-btn sm primary" id="lmCopyIssuedLicBtn">Copy License Key</button>
              <button type="button" class="tia-btn sm" id="lmDlIssuedLicBtn">Download Key Summary (.txt)</button>
            </div>
          </div>
        </div>
      ` : ''}

      <div class="lm-grid-2">
        <!-- LEFT COLUMN: Customer + Project Register + Issue Install License -->
        <div style="display:flex;flex-direction:column;gap:10px;">
          <div class="tia-fieldset" style="margin:0;">
            <div class="tia-fieldset-title">
              <span>1. Customer Registry (e.g. Client A)</span>
              <span class="tia-badge info">${st.customers.length} customers</span>
            </div>
            <div class="lm-form-grid">
              <div class="lm-field">
                <label for="lmCustCode">Customer Code</label>
                <input id="lmCustCode" class="lm-input mono" type="text" value="${escHtml(st.custCode)}" placeholder="CLIENT-A" />
              </div>
              <div class="lm-field">
                <label for="lmCustCompany">Company / Plant Name</label>
                <input id="lmCustCompany" class="lm-input" type="text" value="${escHtml(st.custCompany)}" placeholder="Client A Industrial Plant" />
              </div>
              <div class="lm-field">
                <label for="lmCustContact">Contact Name</label>
                <input id="lmCustContact" class="lm-input" type="text" value="${escHtml(st.custContact)}" placeholder="Plant Engineer" />
              </div>
              <div class="lm-field">
                <label for="lmCustEmail">Contact Email</label>
                <input id="lmCustEmail" class="lm-input" type="email" value="${escHtml(st.custEmail)}" placeholder="ops@client-a.com" />
              </div>
            </div>
            <div style="margin-top:8px;display:flex;justify-content:flex-end;">
              <button type="button" class="tia-btn sm" id="lmCreateCustomerBtn" ${!st.config?.configured || st.busyAction ? 'disabled' : ''}>Create Customer</button>
            </div>
          </div>

          <div class="tia-fieldset" style="margin:0;">
            <div class="tia-fieldset-title">
              <span>2. Register SCADA Project in Central Authority — License DB (PostgreSQL / SQLite)</span>
              ${activePid ? `<span class="tia-badge ok">Active: ${escHtml(activePid)}</span>` : ''}
            </div>
            <div class="lm-form-grid">
              <div class="lm-field">
                <label for="lmRegCustomerId">Customer</label>
                <select id="lmRegCustomerId" class="lm-select">
                  <option value="">-- Select Customer --</option>
                  ${st.customers.map((c) => `<option value="${escHtml(c.customerId)}" ${st.regCustomerId === c.customerId ? 'selected' : ''}>${escHtml(c.customerCode)} · ${escHtml(c.companyName)}</option>`).join('')}
                </select>
              </div>
              <div class="lm-field">
                <label for="lmRegProjectId">Mother System Project ID</label>
                <input id="lmRegProjectId" class="lm-input mono" type="text" list="lmLocalProjectsList" value="${escHtml(st.regProjectId)}" placeholder="project-id" />
                <datalist id="lmLocalProjectsList">
                  ${st.localProjects.map((p) => `<option value="${escHtml(p.id)}">${escHtml(p.name)}</option>`).join('')}
                </datalist>
              </div>
              <div class="lm-field">
                <label for="lmRegProjectName">Project Display Name</label>
                <input id="lmRegProjectName" class="lm-input" type="text" value="${escHtml(st.regProjectName)}" placeholder="Client A HVAC & Chiller SCADA" />
              </div>
              <div class="lm-field">
                <label for="lmRegDefaultTagLimit">Base / Default Tag Limit</label>
                <input id="lmRegDefaultTagLimit" class="lm-input mono" type="number" min="1" max="1000000" value="${escHtml(st.regDefaultTagLimit)}" />
              </div>
            </div>
            <div style="margin-top:8px;display:flex;justify-content:flex-end;">
              <button type="button" class="tia-btn sm" id="lmRegisterProjectBtn" ${!st.config?.configured || st.busyAction ? 'disabled' : ''}>Register / Update Project</button>
            </div>
          </div>

          <div class="tia-fieldset" style="margin:0;">
            <div class="tia-fieldset-title">
              <span>3. Issue Installment License Key (Single or Primary + Standby HA)</span>
              <span class="tia-badge info">Hybrid PQC</span>
            </div>
            <div class="lm-form-grid">
              <div class="lm-field">
                <label for="lmLicCustomerId">Customer</label>
                <select id="lmLicCustomerId" class="lm-select">
                  <option value="">-- Select Customer --</option>
                  ${st.customers.map((c) => `<option value="${escHtml(c.customerId)}" ${st.licCustomerId === c.customerId ? 'selected' : ''}>${escHtml(c.customerCode)} · ${escHtml(c.companyName)}</option>`).join('')}
                </select>
              </div>
              <div class="lm-field">
                <label for="lmLicProjectId">Registered Project ID</label>
                <input id="lmLicProjectId" class="lm-input mono" type="text" list="lmLocalProjectsList" value="${escHtml(st.licProjectId)}" />
              </div>
              <div class="lm-field">
                <label for="lmLicRedundancyMode">Redundancy Mode</label>
                <select id="lmLicRedundancyMode" class="lm-select">
                  <option value="primary_standby" ${st.licRedundancyMode === 'primary_standby' ? 'selected' : ''}>Primary + Standby HA (2+ Seats)</option>
                  <option value="single" ${st.licRedundancyMode === 'single' ? 'selected' : ''}>Single PC (1 Seat)</option>
                  <option value="multi_node" ${st.licRedundancyMode === 'multi_node' ? 'selected' : ''}>Multi-Node Cluster</option>
                </select>
              </div>
              <div class="lm-field">
                <label for="lmLicMaxSeats">Max Hardware Seats</label>
                <input id="lmLicMaxSeats" class="lm-input mono" type="number" min="1" max="128" value="${escHtml(st.licMaxSeats)}" ${st.licRedundancyMode === 'single' ? 'readonly' : ''} />
              </div>
              <div class="lm-field">
                <label for="lmLicBaseTagLimit">Base Tag Limit (e.g. 340)</label>
                <input id="lmLicBaseTagLimit" class="lm-input mono" type="number" min="1" max="1000000" value="${escHtml(st.licBaseTagLimit)}" />
              </div>
              <div class="lm-field">
                <label for="lmLicType">License Type</label>
                <select id="lmLicType" class="lm-select">
                  <option value="perpetual" ${st.licType === 'perpetual' ? 'selected' : ''}>Perpetual (Offline Forever)</option>
                  <option value="subscription" ${st.licType === 'subscription' ? 'selected' : ''}>Subscription (Time-Bound)</option>
                  <option value="trial" ${st.licType === 'trial' ? 'selected' : ''}>Trial / FAT Evaluation</option>
                </select>
              </div>
              ${st.licType !== 'perpetual' ? `
                <div class="lm-field full">
                  <label for="lmLicExpiresAt">Expires At (ISO-8601 UTC)</label>
                  <input id="lmLicExpiresAt" class="lm-input mono" type="text" value="${escHtml(st.licExpiresAt)}" placeholder="2027-12-31T23:59:59Z" />
                </div>
              ` : ''}
              <div class="lm-field">
                <label for="lmLicPoNumber">PO / Contract Number</label>
                <input id="lmLicPoNumber" class="lm-input mono" type="text" value="${escHtml(st.licPoNumber)}" placeholder="PO-2026-001" />
              </div>
              <div class="lm-field">
                <label for="lmLicNotes">Notes</label>
                <input id="lmLicNotes" class="lm-input" type="text" value="${escHtml(st.licNotes)}" placeholder="Client A Primary + Standby commissioning" />
              </div>
              <div class="lm-field full">
                <div class="lm-check-row">
                  <label class="lm-check"><input id="lmLicAllowOffline" type="checkbox" ${st.licAllowOffline ? 'checked' : ''} /><span>Allow Offline Forever</span></label>
                  <label class="lm-check"><input id="lmLicAllowAirgap" type="checkbox" ${st.licAllowAirgap ? 'checked' : ''} /><span>Allow Air-Gap (.req/.ngxlic)</span></label>
                  <label class="lm-check"><input id="lmLicAllowVm" type="checkbox" ${st.licAllowVm ? 'checked' : ''} /><span>Allow VM</span></label>
                </div>
              </div>
            </div>
            <div style="margin-top:8px;display:flex;justify-content:flex-end;">
              <button type="button" class="tia-btn primary" id="lmIssueLicenseBtn" ${!st.config?.configured || st.busyAction ? 'disabled' : ''}>
                ${winccIcon('feature-unlock', 13)}<span>Issue Installment License Key</span>
              </button>
            </div>
          </div>
        </div>

        <!-- RIGHT COLUMN: Issued Licenses Table + Seat Inspector & RMA Reset -->
        <div style="display:flex;flex-direction:column;gap:10px;">
          <div class="tia-fieldset" style="margin:0;">
            <div class="tia-fieldset-title">
              <span>Issued Install Licenses</span>
              <div style="display:flex;align-items:center;gap:8px;">
                ${activePid ? `
                  <label class="lm-check" style="font-weight:500;">
                    <input id="lmFilterActiveProj" type="checkbox" ${st.filterByActiveProject ? 'checked' : ''} />
                    <span>Active project only</span>
                  </label>
                ` : ''}
                <span class="tia-badge info">${st.licenses.length}</span>
              </div>
            </div>
            <div class="lm-table-wrap">
              <table class="tia-grid">
                <thead>
                  <tr>
                    <th>Key Prefix</th>
                    <th>Project</th>
                    <th>Mode / Seats</th>
                    <th>Tag Limit</th>
                    <th>Status</th>
                    <th style="width:140px;">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  ${st.licenses.length === 0 ? `
                    <tr><td colspan="6" style="text-align:center;color:#596678;padding:14px;">No install licenses found. Register a customer &amp; project on the left to issue one.</td></tr>
                  ` : st.licenses.map((l) => `
                    <tr class="${st.selectedLicenseId === l.licenseId ? 'selected' : ''}" data-select-lic="${escHtml(l.licenseId)}" style="cursor:pointer;">
                      <td class="mono"><strong>${escHtml(l.keyPrefix)}</strong></td>
                      <td class="mono">${escHtml(l.projectId)}</td>
                      <td>${escHtml(l.redundancyMode)} · <strong>${escHtml(l.maxSeats)}</strong></td>
                      <td class="mono">${escHtml(l.baseTagLimit)} → <strong>${escHtml(l.currentTagLimit)}</strong></td>
                      <td><span class="tia-badge ${l.status === 'active' ? 'ok' : 'crit'}">${escHtml(String(l.status || '').toUpperCase())}</span></td>
                      <td>
                        <div style="display:flex;gap:4px;">
                          <button type="button" class="tia-btn sm" data-inspect-lic="${escHtml(l.licenseId)}">Seats</button>
                          <button type="button" class="tia-btn sm" data-goto-unlock="${escHtml(l.licenseId)}" ${l.status !== 'active' ? 'disabled' : ''}>+Tags</button>
                          <button type="button" class="tia-btn sm" data-revoke-lic="${escHtml(l.licenseId)}" ${l.status !== 'active' ? 'disabled' : ''}>Revoke</button>
                        </div>
                      </td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          </div>

          <div class="tia-fieldset" style="margin:0;">
            <div class="tia-fieldset-title">
              <span>Seat Activations &amp; RMA / Rehost Reset</span>
              ${details?.seatsSummary ? `
                <span class="tia-badge ${Number(details.seatsSummary.remainingSeats) > 0 ? 'ok' : 'warn'}">
                  Active ${escHtml(Number(details.seatsSummary.activeSeats) || 0)} / ${escHtml(Number(details.seatsSummary.maxSeats) || 0)} Seats (${escHtml(Number(details.seatsSummary.remainingSeats) || 0)} Free)
                </span>
              ` : '<span class="lm-muted">Select a license above</span>'}
            </div>
            ${!activeLic ? `
              <div class="lm-muted" style="padding:10px;">Select an Install License to inspect activated PCs (Primary / Standby), hardware fingerprints, IP/ISP telemetry, and RMA seat reset controls.</div>
            ` : `
              <div style="margin-bottom:8px;display:flex;flex-wrap:wrap;gap:10px;font-size:11px;color:#364252;">
                <span>Prefix: <strong class="mono">${escHtml(activeLic.keyPrefix)}</strong></span>
                <span>Project: <strong class="mono">${escHtml(activeLic.projectId)}</strong></span>
                <span>Quota: <strong class="mono">${escHtml(activeLic.baseTagLimit)} base / ${escHtml(activeLic.currentTagLimit)} current</strong></span>
                <span>PO: <strong class="mono">${escHtml(activeLic.poNumber || '—')}</strong></span>
              </div>
              <div class="lm-table-wrap">
                <table class="tia-grid">
                  <thead>
                    <tr>
                      <th>Seat</th>
                      <th>Role</th>
                      <th>Host / HW Hash</th>
                      <th>Tag Limit</th>
                      <th>IP / Telemetry</th>
                      <th>Status</th>
                      <th>RMA Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${activations.length === 0 ? `
                      <tr><td colspan="7" style="text-align:center;color:#596678;padding:12px;">No PCs activated on this license yet. Ready for first-run online or air-gap activation.</td></tr>
                    ` : activations.map((a) => `
                      <tr>
                        <td class="mono">#${escHtml(a.seatNumber)}</td>
                        <td><span class="tia-badge info">${escHtml(String(a.seatRole || '').toUpperCase())}</span></td>
                        <td>
                          <div><strong>${escHtml(a.machineHostname || 'Unknown Host')}</strong></div>
                          <div class="mono lm-muted">${escHtml(String(a.hwFingerprintHash || '').slice(0, 16))}…</div>
                        </td>
                        <td class="mono"><strong>${escHtml(a.effectiveTagLimit)}</strong></td>
                        <td class="mono lm-muted">${escHtml(a.ipAddress || '—')}${a.ispOrg ? ` · ${escHtml(a.ispOrg)}` : ''}</td>
                        <td><span class="tia-badge ${a.status === 'active' ? 'ok' : 'offline'}">${escHtml(String(a.status || '').toUpperCase())}</span></td>
                        <td>
                          ${a.status === 'active'
                            ? `<button type="button" class="tia-btn sm" data-rma-seat="${escHtml(a.activationId)}" ${st.busyAction ? 'disabled' : ''}>RMA Reset</button>`
                            : `<span class="lm-muted">${escHtml(formatIsoShort(a.deactivatedAt))}</span>`}
                        </td>
                      </tr>
                    `).join('')}
                  </tbody>
                </table>
              </div>
              ${unlocks.length > 0 ? `
                <div style="margin-top:8px;">
                  <div style="font-size:10.5px;font-weight:700;color:#364252;margin-bottom:4px;">Issued Tag Limit Unlocks (${unlocks.length})</div>
                  <div class="lm-table-wrap" style="max-height:160px;">
                    <table class="tia-grid">
                      <thead><tr><th>Seq</th><th>Grant ID</th><th>Delta</th><th>Target Limit</th><th>PO #</th><th>Status</th></tr></thead>
                      <tbody>
                        ${unlocks.map((u) => `
                          <tr>
                            <td class="mono">#${escHtml(u.unlockSeq)}</td>
                            <td class="mono">${escHtml(u.grantId)}</td>
                            <td class="mono">+${escHtml(u.deltaTags)}</td>
                            <td class="mono">${escHtml(u.previousTagLimit)} → <strong>${escHtml(u.newTagLimit)}</strong></td>
                            <td class="mono">${escHtml(u.poNumber || '—')}</td>
                            <td><span class="tia-badge ${u.status === 'applied' ? 'ok' : 'info'}">${escHtml(String(u.status || '').toUpperCase())}</span></td>
                          </tr>
                        `).join('')}
                      </tbody>
                    </table>
                  </div>
                </div>
              ` : ''}
            `}
          </div>
        </div>
      </div>
    `;
  }

  function renderUnlockTagLimitMode() {
    const selectedLic = st.licenses.find((l) => l.licenseId === st.unlockLicenseId) || null;
    const details = st.selectedLicenseDetails && st.selectedLicenseDetails.license?.licenseId === st.unlockLicenseId
      ? st.selectedLicenseDetails
      : null;
    const activeSeats = (details?.activations || []).filter((a) => a.status === 'active');
    const history = details?.tagUnlocks || [];

    const computedBase = computeProjectedQuotaBase();
    const baseForPreview = computedBase !== null ? computedBase : 0;
    const deltaVal = Math.max(0, parseInt(st.unlockDeltaTags, 10) || 0);
    const projectedLimit = baseForPreview + deltaVal;

    return `
      <div class="tia-alert-banner info" style="margin:0;">
        <div style="display:flex;align-items:center;gap:8px;">
          ${winccIcon('feature-unlock', 16)}
          <div>
            <div style="font-weight:700;">Unlock Tag Limit — Hybrid Post-Quantum Quota Key Generator (Synced to License DB (PostgreSQL / SQLite))</div>
            <div style="font-size:11px;">Generates a cryptographically signed <strong>+N</strong> Tag Limit Quota Key (<code>Ed25519 + ML-DSA-65 + SLH-DSA-SHA2-128s</code>) with one-time monotonic <code>grantId</code>. Existing <strong>Tag Unlock Keys</strong> workflow remains untouched.</div>
          </div>
        </div>
        <span class="tia-badge info">ADMIN ONLY</span>
      </div>

      ${st.lastIssuedTagUnlock ? `
        <div class="lm-secret-box">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <strong style="color:#1b6533;">Hybrid-PQ Signed Tag Quota Unlock Key Generated &amp; Synced to License DB (PostgreSQL / SQLite)!</strong>
            <button type="button" class="tia-btn sm" id="lmDismissUnlockOutBtn">Dismiss</button>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:12px;font-size:11px;">
            <span>Grant ID: <strong class="mono">${escHtml(st.lastIssuedTagUnlock.unlock?.grantId)}</strong></span>
            <span>Seq: <strong class="mono">#${escHtml(st.lastIssuedTagUnlock.unlock?.unlockSeq)}</strong></span>
            <span>Quota Upgrade: <strong class="mono">${escHtml(st.lastIssuedTagUnlock.unlock?.previousTagLimit)} → ${escHtml(st.lastIssuedTagUnlock.unlock?.newTagLimit)} (+${escHtml(st.lastIssuedTagUnlock.unlock?.deltaTags)})</strong></span>
            <span>PO #: <strong class="mono">${escHtml(st.lastIssuedTagUnlock.unlock?.poNumber || '—')}</strong></span>
          </div>
          <div>
            <div style="font-size:10.5px;font-weight:600;margin-bottom:2px;">Online Unlock PIN (One-Time Display):</div>
            <div class="lm-code-block">${escHtml(st.lastIssuedTagUnlock.unlockPinKey)}</div>
          </div>
          <div>
            <div style="font-size:10.5px;font-weight:600;margin-bottom:2px;">Offline Triple-Hybrid PQC Opaque Quota Token (for Air-Gapped / Offline Sites):</div>
            <div class="lm-code-block" style="max-height:76px;overflow-y:auto;">${escHtml(st.lastIssuedTagUnlock.offlineQuotaToken)}</div>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button type="button" class="tia-btn sm primary" id="lmCopyUnlockPinBtn">Copy Online PIN</button>
            <button type="button" class="tia-btn sm" id="lmCopyOfflineTokenBtn">Copy Offline PQC Token</button>
            <button type="button" class="tia-btn sm" id="lmDlOfflineTokenBtn">Download .ngxtagunlock File</button>
          </div>
        </div>
      ` : ''}

      <div class="lm-grid-2">
        <div class="tia-fieldset" style="margin:0;">
          <div class="tia-fieldset-title">
            <span>Issue +N Extra Tags Quota Key</span>
            ${st.ctx?.projectId ? `
              <label class="lm-check" style="font-weight:500;">
                <input id="lmUnlockFilterActiveProj" type="checkbox" ${st.filterByActiveProject ? 'checked' : ''} />
                <span>Active project only</span>
              </label>
            ` : ''}
          </div>
          <div class="lm-form-grid">
            <div class="lm-field full">
              <label for="lmUnlockLicenseId">Target Install License (Customer / Project)</label>
              <select id="lmUnlockLicenseId" class="lm-select">
                <option value="">-- Select Active Install License --</option>
                ${st.licenses.filter((l) => l.status === 'active').map((l) => `
                  <option value="${escHtml(l.licenseId)}" ${st.unlockLicenseId === l.licenseId ? 'selected' : ''}>
                    ${escHtml(l.keyPrefix)} · ${escHtml(l.projectId)} (${escHtml(l.redundancyMode)}, ${escHtml(l.maxSeats)} seats · Base ${escHtml(l.baseTagLimit)} / Cur ${escHtml(l.currentTagLimit)})
                  </option>
                `).join('')}
              </select>
            </div>

            <div class="lm-field">
              <label for="lmUnlockDeltaTags">Extra Tags (+N)</label>
              <input id="lmUnlockDeltaTags" class="lm-input mono" type="number" min="1" max="1000000" value="${escHtml(st.unlockDeltaTags)}" />
              <div class="lm-presets">
                ${[10, 20, 50, 100, 250].map((n) => `<button type="button" class="lm-preset-btn" data-delta-preset="${n}">+${n}</button>`).join('')}
              </div>
            </div>

            <div class="lm-field">
              <label for="lmUnlockScope">Redemption Scope</label>
              <select id="lmUnlockScope" class="lm-select">
                <option value="license_all_seats" ${st.unlockScope === 'license_all_seats' ? 'selected' : ''}>All Seats on License (Primary + Standby Pair)</option>
                <option value="single_seat" ${st.unlockScope === 'single_seat' ? 'selected' : ''}>Single Active Seat Only</option>
              </select>
            </div>

            ${st.unlockScope === 'single_seat' ? `
              <div class="lm-field full">
                <label for="lmUnlockTargetSeat">Target Active Seat</label>
                <select id="lmUnlockTargetSeat" class="lm-select">
                  <option value="">-- Select Active Seat --</option>
                  ${activeSeats.map((a) => `
                    <option value="${escHtml(a.activationId)}" ${st.unlockTargetActivationId === a.activationId ? 'selected' : ''}>
                      Seat #${escHtml(a.seatNumber)} (${escHtml(a.seatRole)}) · ${escHtml(a.machineHostname || a.activationId)} · Current ${escHtml(a.effectiveTagLimit)} tags
                    </option>
                  `).join('')}
                </select>
              </div>
            ` : ''}

            <div class="lm-field">
              <label for="lmUnlockPoNumber">PO / Invoice Reference</label>
              <input id="lmUnlockPoNumber" class="lm-input mono" type="text" value="${escHtml(st.unlockPoNumber)}" placeholder="PO-2026-Y1-020" />
            </div>

            <div class="lm-field">
              <label for="lmUnlockExpiresAt">Optional Expiry (ISO-8601 UTC)</label>
              <input id="lmUnlockExpiresAt" class="lm-input mono" type="text" value="${escHtml(st.unlockExpiresAt)}" placeholder="Leave empty for perpetual" />
            </div>

            <div class="lm-field full">
              <label for="lmUnlockNote">Engineering Note / Commercial Justification</label>
              <textarea id="lmUnlockNote" class="lm-textarea" rows="2" placeholder="Year-1 expansion: +20 tags across Device 1 and Device 2">${escHtml(st.unlockNote)}</textarea>
            </div>
          </div>

          <div style="margin-top:10px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
            <div class="lm-quota-preview">
              <span>Projected Tag Quota:</span>
              <span class="mono">${selectedLic ? `${baseForPreview} → ${projectedLimit} (+${deltaVal})` : 'Select a license'}</span>
            </div>
            <button type="button" class="tia-btn primary" id="lmGenerateUnlockBtn" ${!st.config?.configured || !st.unlockLicenseId || st.busyAction ? 'disabled' : ''}>
              ${winccIcon('feature-unlock', 13)}<span>Generate Hybrid-PQ Quota Key</span>
            </button>
          </div>
        </div>

        <div class="tia-fieldset" style="margin:0;">
          <div class="tia-fieldset-title">
            <span>Issued Quota Unlock Ledger — License DB (PostgreSQL / SQLite) Synced</span>
            <span class="tia-badge info">${history.length} grants</span>
          </div>
          <div class="lm-table-wrap">
            <table class="tia-grid">
              <thead>
                <tr>
                  <th>Seq</th>
                  <th>Grant ID / Prefix</th>
                  <th>Quota Upgrade</th>
                  <th>Scope</th>
                  <th>PO / Note</th>
                  <th>Status</th>
                  <th>Issued</th>
                </tr>
              </thead>
              <tbody>
                ${history.length === 0 ? `
                  <tr><td colspan="7" style="text-align:center;color:#596678;padding:14px;">No +N tag limit unlock keys issued for this license yet.</td></tr>
                ` : history.map((u) => `
                  <tr>
                    <td class="mono">#${escHtml(u.unlockSeq)}</td>
                    <td>
                      <div class="mono"><strong>${escHtml(u.grantId)}</strong></div>
                      <div class="mono lm-muted">${escHtml(u.unlockKeyPrefix)}</div>
                    </td>
                    <td class="mono">${escHtml(u.previousTagLimit)} → <strong>${escHtml(u.newTagLimit)}</strong> (+${escHtml(u.deltaTags)})</td>
                    <td>${escHtml(u.scope === 'single_seat' ? 'Single Seat' : 'All Seats')}</td>
                    <td>
                      <div class="mono">${escHtml(u.poNumber || '—')}</div>
                      <div class="lm-muted">${escHtml(u.note || '')}</div>
                    </td>
                    <td><span class="tia-badge ${u.status === 'applied' ? 'ok' : u.status === 'revoked' ? 'crit' : 'info'}">${escHtml(String(u.status || '').toUpperCase())}</span></td>
                    <td class="mono lm-muted">${escHtml(formatIsoShort(u.issuedAt))}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;
  }

  function renderHardenedInstallerMode() {
    const cfg = st.config;
    const nativeReady = Boolean(cfg?.nativeBinaries?.addonReady && cfg?.nativeBinaries?.installerStubReady);
    return `
      <div class="tia-alert-banner ok" style="margin:0;">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          ${winccIcon('compile', 16)}
          <div>
            <div style="font-weight:700;">Separate Hardened Windows Installer Export Pipeline (.EXE + .ngxbundle + WiX v4 .wxs)</div>
            <div style="font-size:11px;">Completely isolated from existing <strong>Download Runnable Project (.ZIP)</strong>. No active license (<code>.ngxlic</code>) or <code>.env</code> is bundled; Triple-Hybrid PQC signing is performed remotely inside the Central License Server (Vendor Private Key never enters Mother System).</div>
          </div>
        </div>
        <div class="lm-sec-pills">
          <span class="tia-badge ok">ZIP EXPORT UNTOUCHED</span>
          <span class="tia-badge ok">NO ACTIVE LICENSE BUNDLED</span>
          <span class="tia-badge info">REMOTE PQC SIGNING</span>
        </div>
      </div>

      ${st.lastExportedBuild ? `
        <div class="lm-secret-box">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <strong style="color:#1b6533;">Hardened Windows Installer Built &amp; Verified by Native Rust Enforcer!</strong>
            <button type="button" class="tia-btn sm" id="lmDismissBuildBtn">Dismiss</button>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:12px;font-size:11px;">
            <span>Build ID: <strong class="mono">${escHtml(st.lastExportedBuild.buildId)}</strong></span>
            <span>Signing Key: <strong class="mono">${escHtml(st.lastExportedBuild.signingKeyId)}</strong></span>
            <span>Files: <strong class="mono">${escHtml(st.lastExportedBuild.fileCount)}</strong></span>
            <span>Installer Size: <strong class="mono">${escHtml(formatBytes(st.lastExportedBuild.installerBytes))}</strong></span>
          </div>
          <div class="lm-muted mono">EXE SHA-256: ${escHtml(st.lastExportedBuild.installerSha256)}</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <a class="tia-btn sm primary" href="${escHtml(safeDownloadHref(st.lastExportedBuild.downloads?.exe))}" download>Download Setup .EXE</a>
            <a class="tia-btn sm" href="${escHtml(safeDownloadHref(st.lastExportedBuild.downloads?.bundle))}" download>Download .ngxbundle</a>
            <a class="tia-btn sm" href="${escHtml(safeDownloadHref(st.lastExportedBuild.downloads?.wxs))}" download>Download WiX v4 .wxs</a>
          </div>
        </div>
      ` : ''}

      <div class="lm-grid-2">
        <div class="tia-fieldset" style="margin:0;">
          <div class="tia-fieldset-title">
            <span>Build Hardened Installer</span>
            <span class="tia-badge ${nativeReady ? 'ok' : 'crit'}">${nativeReady ? 'NATIVE STUB + ADDON READY' : 'NATIVE BINARIES MISSING'}</span>
          </div>
          <div class="lm-form-grid">
            <div class="lm-field full">
              <label for="lmInstProjectId">Target Mother System Project</label>
              <select id="lmInstProjectId" class="lm-select">
                <option value="">-- Select Local SCADA Project --</option>
                ${st.localProjects.map((p) => `
                  <option value="${escHtml(p.id)}" ${st.instProjectId === p.id ? 'selected' : ''}>${escHtml(p.name)} (${escHtml(p.id)})</option>
                `).join('')}
              </select>
            </div>
            <div class="lm-field">
              <label for="lmInstVersion">Installer Version</label>
              <input id="lmInstVersion" class="lm-input mono" type="text" value="${escHtml(st.instVersion)}" placeholder="1.0.0" />
            </div>
            <div class="lm-field">
              <label for="lmInstPublisher">Publisher</label>
              <input id="lmInstPublisher" class="lm-input" type="text" value="${escHtml(st.instPublisher)}" />
            </div>
            <div class="lm-field">
              <label for="lmInstExportMode">Runtime Mode</label>
              <select id="lmInstExportMode" class="lm-select">
                <option value="standard" ${st.instExportMode === 'standard' ? 'selected' : ''}>Standard Standalone Runtime</option>
                <option value="offline" ${st.instExportMode === 'offline' ? 'selected' : ''}>Offline-Hardened Bundle</option>
              </select>
            </div>
            <div class="lm-field" style="justify-content:flex-end;">
              <div class="lm-check-row">
                <label class="lm-check"><input id="lmInstIncludeCatalog" type="checkbox" ${st.instIncludeCatalog ? 'checked' : ''} /><span>Include Device Catalog</span></label>
                <label class="lm-check"><input id="lmInstIncludeNative" type="checkbox" ${st.instIncludeNative ? 'checked' : ''} /><span>Embed Native Rust Enforcer</span></label>
              </div>
            </div>
            <div class="lm-field full">
              <label for="lmInstClientAuthorityUrl">Client Activation Server URL (Optional — defaults to Mother Authority URL)</label>
              <input id="lmInstClientAuthorityUrl" class="lm-input mono" type="text" value="${escHtml(st.instClientAuthorityUrl)}" placeholder="https://license.yourcompany.com" />
            </div>
            <div class="lm-field full">
              <div class="lm-check-row">
                <label class="lm-check"><input id="lmInstAllowCustomUrl" type="checkbox" ${st.instAllowCustomUrl ? 'checked' : ''} /><span>Allow Custom Activation URL at Client Site</span></label>
                <label class="lm-check"><input id="lmInstAllowInsecureHttp" type="checkbox" ${st.instAllowInsecureHttp ? 'checked' : ''} /><span>Allow Lab LAN HTTP (Non-HTTPS)</span></label>
              </div>
            </div>
          </div>
          <div style="margin-top:10px;display:flex;justify-content:flex-end;">
            <button type="button" class="tia-btn primary" id="lmBuildInstallerBtn" ${!st.config?.configured || !nativeReady || !st.instProjectId || st.busyAction ? 'disabled' : ''}>
              ${winccIcon('download', 13)}<span>${st.busyAction === 'export-installer' ? 'Building & Remote PQC Signing…' : 'Export Hardened Windows Installer (.EXE)'}</span>
            </button>
          </div>
        </div>

        <div class="tia-fieldset" style="margin:0;">
          <div class="tia-fieldset-title">
            <span>Hardened Installer Build History</span>
            <span class="tia-badge info">${st.installerBuilds.length} builds</span>
          </div>
          <div class="lm-table-wrap">
            <table class="tia-grid">
              <thead>
                <tr>
                  <th>Build / Project</th>
                  <th>Ver / Key ID</th>
                  <th>Size / Verified</th>
                  <th>Artifacts</th>
                </tr>
              </thead>
              <tbody>
                ${st.installerBuilds.length === 0 ? `
                  <tr><td colspan="4" style="text-align:center;color:#596678;padding:14px;">No hardened Windows installers exported yet.</td></tr>
                ` : st.installerBuilds.map((b) => `
                  <tr>
                    <td>
                      <div class="mono"><strong>${escHtml(b.buildId)}</strong></div>
                      <div class="lm-muted">${escHtml(b.projectName)} (${escHtml(b.projectId)})</div>
                    </td>
                    <td>
                      <div class="mono">v${escHtml(b.version)}</div>
                      <div class="mono lm-muted">${escHtml(b.signingKeyId)}</div>
                    </td>
                    <td>
                      <div class="mono">${escHtml(formatBytes(b.installerBytes))} · ${escHtml(b.fileCount)}f</div>
                      <span class="tia-badge ${b.rustVerified ? 'ok' : 'warn'}">${b.rustVerified ? 'RUST PQC OK' : 'UNVERIFIED'}</span>
                    </td>
                    <td>
                      <div style="display:flex;gap:4px;flex-wrap:wrap;">
                        <a class="tia-btn sm primary" href="${escHtml(safeDownloadHref(b.downloads?.exe))}" download>.EXE</a>
                        <a class="tia-btn sm" href="${escHtml(safeDownloadHref(b.downloads?.bundle))}" download>.bundle</a>
                        <a class="tia-btn sm" href="${escHtml(safeDownloadHref(b.downloads?.wxs))}" download>.wxs</a>
                      </div>
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;
  }

  function computeProjectedQuotaBase() {
    const selectedLic = st.licenses.find((l) => l.licenseId === st.unlockLicenseId && l.status === 'active') || null;
    if (!selectedLic) return null;
    const details = st.selectedLicenseDetails && st.selectedLicenseDetails.license?.licenseId === st.unlockLicenseId
      ? st.selectedLicenseDetails
      : null;
    const history = Array.isArray(details?.tagUnlocks) ? details.tagUnlocks : [];
    const activeSeats = Array.isArray(details?.activations)
      ? details.activations.filter((a) => a.status === 'active')
      : [];

    if (st.unlockScope === 'single_seat' && st.unlockTargetActivationId) {
      const seat = activeSeats.find((a) => a.activationId === st.unlockTargetActivationId);
      let base = seat ? Number(seat.effectiveTagLimit || selectedLic.currentTagLimit || selectedLic.baseTagLimit || 0) : Number(selectedLic.currentTagLimit || 0);
      for (const u of history) {
        if (u.status !== 'revoked' && (u.scope === 'license_all_seats' || u.targetActivationId === st.unlockTargetActivationId)) {
          if (Number(u.newTagLimit) > base) base = Number(u.newTagLimit);
        }
      }
      return base;
    }

    let base = Number(selectedLic.currentTagLimit || selectedLic.baseTagLimit || 0);
    for (const u of history) {
      if (u.status !== 'revoked' && u.scope === 'license_all_seats' && Number(u.newTagLimit) > base) {
        base = Number(u.newTagLimit);
      }
    }
    return base;
  }

  function render() {
    if (!isMounted()) return;
    pane.innerHTML = `
      <div class="lm-wrap">
        <div class="lm-topbar">
          <div class="lm-tabs" role="tablist">
            <button type="button" class="lm-tab ${st.mode === 'install-license' ? 'active' : ''}" data-lm-mode="install-license">
              ${winccIcon('feature-rbac', 13)}<span>Installment License Key</span>
            </button>
            <button type="button" class="lm-tab ${st.mode === 'unlock-tag-limit' ? 'active' : ''}" data-lm-mode="unlock-tag-limit">
              ${winccIcon('feature-unlock', 13)}<span>Unlock Tag Limit (+N)</span>
            </button>
            <button type="button" class="lm-tab ${st.mode === 'hardened-installer' ? 'active' : ''}" data-lm-mode="hardened-installer">
              ${winccIcon('download', 13)}<span>Hardened Installer Export (.EXE)</span>
            </button>
          </div>
          <div class="lm-muted">
            Admin: <strong>${escHtml(st.ctx?.actor || 'admin')}</strong> · Post-Quantum Hybrid Authority (FIPS 203/204/205 + HQC-192)
          </div>
        </div>

        ${renderConnectionBar()}
        ${st.error ? `<div class="lm-err">${escHtml(st.error)}</div>` : ''}
        ${st.notice ? `<div class="lm-ok">${escHtml(st.notice)}</div>` : ''}

        ${st.mode === 'unlock-tag-limit'
          ? renderUnlockTagLimitMode()
          : st.mode === 'hardened-installer'
            ? renderHardenedInstallerMode()
            : renderInstallLicenseMode()}
      </div>
    `;

    wireEvents();
  }

  function syncDraftInputs() {
    const val = (id) => {
      const el = pane.querySelector(`#${id}`);
      return el ? el.value : undefined;
    };
    const chk = (id) => {
      const el = pane.querySelector(`#${id}`);
      return el ? Boolean(el.checked) : undefined;
    };
    if (val('lmCfgUrl') !== undefined) st.cfgUrl = val('lmCfgUrl');
    if (val('lmCfgToken') !== undefined) st.cfgToken = val('lmCfgToken');
    if (chk('lmCfgAllowHttp') !== undefined) st.cfgAllowHttp = chk('lmCfgAllowHttp');
    if (val('lmCustCode') !== undefined) st.custCode = val('lmCustCode');
    if (val('lmCustCompany') !== undefined) st.custCompany = val('lmCustCompany');
    if (val('lmCustContact') !== undefined) st.custContact = val('lmCustContact');
    if (val('lmCustEmail') !== undefined) st.custEmail = val('lmCustEmail');
    if (val('lmRegCustomerId') !== undefined) st.regCustomerId = val('lmRegCustomerId');
    if (val('lmRegProjectId') !== undefined) st.regProjectId = val('lmRegProjectId');
    if (val('lmRegProjectName') !== undefined) st.regProjectName = val('lmRegProjectName');
    if (val('lmRegDefaultTagLimit') !== undefined) st.regDefaultTagLimit = val('lmRegDefaultTagLimit');
    if (val('lmLicCustomerId') !== undefined) st.licCustomerId = val('lmLicCustomerId');
    if (val('lmLicProjectId') !== undefined) st.licProjectId = val('lmLicProjectId');
    if (val('lmLicRedundancyMode') !== undefined) st.licRedundancyMode = val('lmLicRedundancyMode');
    if (val('lmLicMaxSeats') !== undefined) st.licMaxSeats = val('lmLicMaxSeats');
    if (val('lmLicBaseTagLimit') !== undefined) st.licBaseTagLimit = val('lmLicBaseTagLimit');
    if (val('lmLicType') !== undefined) st.licType = val('lmLicType');
    if (val('lmLicExpiresAt') !== undefined) st.licExpiresAt = val('lmLicExpiresAt');
    if (val('lmLicPoNumber') !== undefined) st.licPoNumber = val('lmLicPoNumber');
    if (val('lmLicNotes') !== undefined) st.licNotes = val('lmLicNotes');
    if (chk('lmLicAllowOffline') !== undefined) st.licAllowOffline = chk('lmLicAllowOffline');
    if (chk('lmLicAllowAirgap') !== undefined) st.licAllowAirgap = chk('lmLicAllowAirgap');
    if (chk('lmLicAllowVm') !== undefined) st.licAllowVm = chk('lmLicAllowVm');
    if (val('lmUnlockLicenseId') !== undefined) st.unlockLicenseId = val('lmUnlockLicenseId');
    if (val('lmUnlockDeltaTags') !== undefined) st.unlockDeltaTags = val('lmUnlockDeltaTags');
    if (val('lmUnlockScope') !== undefined) st.unlockScope = val('lmUnlockScope');
    if (val('lmUnlockTargetSeat') !== undefined) st.unlockTargetActivationId = val('lmUnlockTargetSeat');
    if (val('lmUnlockPoNumber') !== undefined) st.unlockPoNumber = val('lmUnlockPoNumber');
    if (val('lmUnlockExpiresAt') !== undefined) st.unlockExpiresAt = val('lmUnlockExpiresAt');
    if (val('lmUnlockNote') !== undefined) st.unlockNote = val('lmUnlockNote');
    if (val('lmInstProjectId') !== undefined) st.instProjectId = val('lmInstProjectId');
    if (val('lmInstVersion') !== undefined) st.instVersion = val('lmInstVersion');
    if (val('lmInstPublisher') !== undefined) st.instPublisher = val('lmInstPublisher');
    if (val('lmInstExportMode') !== undefined) st.instExportMode = val('lmInstExportMode');
    if (chk('lmInstIncludeCatalog') !== undefined) st.instIncludeCatalog = chk('lmInstIncludeCatalog');
    if (chk('lmInstIncludeNative') !== undefined) st.instIncludeNative = chk('lmInstIncludeNative');
    if (val('lmInstClientAuthorityUrl') !== undefined) st.instClientAuthorityUrl = val('lmInstClientAuthorityUrl');
    if (chk('lmInstAllowCustomUrl') !== undefined) st.instAllowCustomUrl = chk('lmInstAllowCustomUrl');
    if (chk('lmInstAllowInsecureHttp') !== undefined) st.instAllowInsecureHttp = chk('lmInstAllowInsecureHttp');
  }

  function wireEvents() {
    // Mode switcher tabs (sync with WinCC Shell breadcrumb, topbar & tabs)
    pane.querySelectorAll('[data-lm-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncDraftInputs();
        st.mode = btn.getAttribute('data-lm-mode') || 'install-license';
        st.error = '';
        st.notice = '';
        window.__winccShell?.setActiveView?.('mod-host', {
          moduleId: 'license-manager',
          focusFeatureId: st.mode,
        });
        render();
        if (st.mode === 'unlock-tag-limit' && st.unlockLicenseId) {
          void loadLicenseDetails(st.unlockLicenseId);
        } else if (st.mode === 'install-license' && st.selectedLicenseId) {
          void loadLicenseDetails(st.selectedLicenseId);
        }
      });
    });

    // Connection Bar actions
    pane.querySelector('#lmToggleConfigBtn')?.addEventListener('click', () => {
      syncDraftInputs();
      st.showConfigDrawer = !st.showConfigDrawer;
      render();
    });
    pane.querySelector('#lmRefreshBtn')?.addEventListener('click', () => {
      syncDraftInputs();
      void loadAllData();
    });
    pane.querySelector('#lmSaveConfigBtn')?.addEventListener('click', async () => {
      syncDraftInputs();
      st.busyAction = 'save-config';
      st.error = '';
      st.notice = '';
      render();
      try {
        const res = await apiJson('PUT', '/api/license-manager/config', {
          licenseServerUrl: st.cfgUrl,
          adminApiToken: st.cfgToken || undefined,
          allowInsecureHttp: st.cfgAllowHttp,
        });
        st.config = res.config;
        st.cfgToken = '';
        st.showConfigDrawer = false;
        st.notice = 'Central License Server connection saved securely (Admin token encrypted at rest).';
        st.ctx?.showToast?.(st.notice);
        await loadAllData();
      } catch (err) {
        st.error = err?.message || 'Failed to save connection settings.';
      } finally {
        st.busyAction = '';
        render();
      }
    });
    pane.querySelector('#lmTestConnBtn')?.addEventListener('click', async () => {
      syncDraftInputs();
      st.busyAction = 'test-conn';
      st.error = '';
      st.notice = '';
      render();
      try {
        const body = st.showConfigDrawer && st.cfgUrl
          ? { licenseServerUrl: st.cfgUrl, adminApiToken: st.cfgToken || undefined, allowInsecureHttp: st.cfgAllowHttp }
          : {};
        st.connTest = await apiJson('POST', '/api/license-manager/connection/test', body);
        st.notice = st.connTest.adminAuthVerified
          ? `Connected to ${st.connTest.service} · Active PQC Key: ${st.connTest.activeKeyId}`
          : `Server reachable, but admin auth failed: ${st.connTest.adminAuthError || 'Check token'}`;
      } catch (err) {
        st.connTest = null;
        st.error = err?.message || 'Connection test failed.';
      } finally {
        st.busyAction = '';
        render();
      }
    });
    pane.querySelector('#lmVerifyAuditBtn')?.addEventListener('click', async () => {
      st.busyAction = 'audit-verify';
      st.error = '';
      st.notice = '';
      render();
      try {
        st.auditVerify = await apiJson('GET', '/api/license-manager/audit/verify');
        st.notice = st.auditVerify.ok
          ? `Audit hash-chain integrity VERIFIED (${st.auditVerify.verifiedCount} immutable entries).`
          : 'WARNING: Audit hash-chain integrity failure detected!';
      } catch (err) {
        st.error = err?.message || 'Audit verification failed.';
      } finally {
        st.busyAction = '';
        render();
      }
    });

    // Mode A: Install License actions
    pane.querySelector('#lmDismissIssuedLicBtn')?.addEventListener('click', () => {
      st.lastIssuedLicense = null;
      render();
    });
    pane.querySelector('#lmCopyIssuedLicBtn')?.addEventListener('click', () => {
      void copyText(st.lastIssuedLicense?.licenseKey, st.ctx?.showToast);
    });
    pane.querySelector('#lmDlIssuedLicBtn')?.addEventListener('click', () => {
      if (!st.lastIssuedLicense) return;
      const lic = st.lastIssuedLicense.license || {};
      const txt = [
        'MERGE AI SCADA — INSTALLMENT LICENSE KEY',
        `License Key: ${st.lastIssuedLicense.licenseKey}`,
        `License ID:  ${lic.licenseId || ''}`,
        `Project ID:  ${lic.projectId || ''}`,
        `Mode/Seats:  ${lic.redundancyMode || ''} (${lic.maxSeats || ''})`,
        `Base Tags:   ${lic.baseTagLimit || ''}`,
        `PO Number:   ${lic.poNumber || ''}`,
        `Issued At:   ${lic.issuedAt || ''}`,
      ].join('\n');
      downloadTextFile(`ngx-install-license-${lic.projectId || 'scada'}.txt`, txt);
    });

    pane.querySelector('#lmCreateCustomerBtn')?.addEventListener('click', async () => {
      syncDraftInputs();
      st.busyAction = 'create-customer';
      st.error = '';
      st.notice = '';
      render();
      try {
        const res = await apiJson('POST', '/api/license-manager/customers', {
          customerCode: st.custCode,
          companyName: st.custCompany,
          contactName: st.custContact,
          contactEmail: st.custEmail,
        });
        st.custCode = '';
        st.custCompany = '';
        st.custContact = '';
        st.custEmail = '';
        if (res?.customer?.customerId) {
          st.regCustomerId = res.customer.customerId;
          st.licCustomerId = res.customer.customerId;
        }
        st.notice = `Customer "${res?.customer?.customerCode}" created in Central License Authority.`;
        await loadAllData();
      } catch (err) {
        st.error = err?.message || 'Failed to create customer.';
      } finally {
        st.busyAction = '';
        render();
      }
    });

    pane.querySelector('#lmRegisterProjectBtn')?.addEventListener('click', async () => {
      syncDraftInputs();
      st.busyAction = 'register-project';
      st.error = '';
      st.notice = '';
      render();
      try {
        const res = await apiJson('POST', '/api/license-manager/projects', {
          customerId: st.regCustomerId,
          projectId: st.regProjectId,
          projectName: st.regProjectName,
          defaultTagLimit: Number(st.regDefaultTagLimit),
        });
        st.licCustomerId = st.regCustomerId;
        st.licProjectId = res?.project?.projectId || st.regProjectId;
        st.licBaseTagLimit = String(res?.project?.defaultTagLimit || st.regDefaultTagLimit);
        st.notice = `Project "${st.licProjectId}" registered & synced with Central License Authority — License DB (PostgreSQL / SQLite).`;
      } catch (err) {
        st.error = err?.message || 'Failed to register project.';
      } finally {
        st.busyAction = '';
        render();
      }
    });

    pane.querySelector('#lmLicRedundancyMode')?.addEventListener('change', () => {
      syncDraftInputs();
      if (st.licRedundancyMode === 'single') st.licMaxSeats = '1';
      else if (Number(st.licMaxSeats) < 2) st.licMaxSeats = '2';
      render();
    });
    pane.querySelector('#lmLicType')?.addEventListener('change', () => {
      syncDraftInputs();
      render();
    });

    pane.querySelector('#lmIssueLicenseBtn')?.addEventListener('click', async () => {
      syncDraftInputs();
      st.busyAction = 'issue-license';
      st.error = '';
      st.notice = '';
      render();
      try {
        const res = await apiJson('POST', '/api/license-manager/licenses', {
          customerId: st.licCustomerId,
          projectId: st.licProjectId,
          redundancyMode: st.licRedundancyMode,
          maxSeats: Number(st.licMaxSeats),
          baseTagLimit: Number(st.licBaseTagLimit),
          licenseType: st.licType,
          expiresAt: st.licType === 'perpetual' ? null : (st.licExpiresAt || null),
          poNumber: st.licPoNumber,
          notes: st.licNotes,
          allowOfflineForever: st.licAllowOffline,
          allowAirgapActivation: st.licAllowAirgap,
          allowVm: st.licAllowVm,
        });
        st.lastIssuedLicense = res;
        st.selectedLicenseId = res?.license?.licenseId || st.selectedLicenseId;
        st.unlockLicenseId = res?.license?.licenseId || st.unlockLicenseId;
        st.notice = `Installment License Key issued (${res?.license?.keyPrefix}). Copy it now — it is never retrievable again!`;
        await loadAllData();
      } catch (err) {
        st.error = err?.message || 'Failed to issue install license.';
      } finally {
        st.busyAction = '';
        render();
      }
    });

    pane.querySelector('#lmFilterActiveProj')?.addEventListener('change', (e) => {
      st.filterByActiveProject = Boolean(e.target.checked);
      void loadAllData();
    });
    pane.querySelector('#lmUnlockFilterActiveProj')?.addEventListener('change', (e) => {
      st.filterByActiveProject = Boolean(e.target.checked);
      void loadAllData();
    });

    pane.querySelectorAll('[data-select-lic], [data-inspect-lic]').forEach((el) => {
      el.addEventListener('click', (e) => {
        if (e.target.closest('[data-revoke-lic], [data-goto-unlock]')) return;
        const id = el.getAttribute('data-inspect-lic') || el.getAttribute('data-select-lic');
        if (!id) return;
        st.selectedLicenseId = id;
        render();
        void loadLicenseDetails(id);
      });
    });

    pane.querySelectorAll('[data-goto-unlock]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-goto-unlock');
        st.unlockLicenseId = id;
        st.mode = 'unlock-tag-limit';
        window.__winccShell?.setActiveView?.('mod-host', {
          moduleId: 'license-manager',
          focusFeatureId: 'unlock-tag-limit',
        });
        render();
        void loadLicenseDetails(id);
      });
    });

    pane.querySelectorAll('[data-revoke-lic]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-revoke-lic');
        const reason = window.prompt('Enter revocation reason (immutable audit trail):', 'Admin revocation');
        if (reason === null) return;
        st.busyAction = 'revoke';
        st.error = '';
        render();
        try {
          await apiJson('POST', `/api/license-manager/licenses/${encodeURIComponent(id)}/revoke`, { reason });
          st.notice = 'License and all active seats revoked.';
          await loadAllData();
        } catch (err) {
          st.error = err?.message || 'Revocation failed.';
        } finally {
          st.busyAction = '';
          render();
        }
      });
    });

    pane.querySelectorAll('[data-rma-seat]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const actId = btn.getAttribute('data-rma-seat');
        const note = window.prompt('Enter RMA / Hardware Replacement note (frees seat slot):', 'RMA hardware replacement');
        if (note === null) return;
        st.busyAction = 'rma';
        st.error = '';
        render();
        try {
          await apiJson('POST', `/api/license-manager/activations/${encodeURIComponent(actId)}/deactivate`, {
            reason: 'rma_replaced',
            note,
          });
          st.notice = 'Seat deactivated via RMA reset. Seat slot is now available for re-activation.';
          if (st.selectedLicenseId) await loadLicenseDetails(st.selectedLicenseId);
        } catch (err) {
          st.error = err?.message || 'Seat RMA reset failed.';
        } finally {
          st.busyAction = '';
          render();
        }
      });
    });

    // Mode B: Unlock Tag Limit actions
    pane.querySelector('#lmUnlockLicenseId')?.addEventListener('change', () => {
      syncDraftInputs();
      st.unlockTargetActivationId = '';
      render();
      if (st.unlockLicenseId) void loadLicenseDetails(st.unlockLicenseId);
    });
    pane.querySelector('#lmUnlockScope')?.addEventListener('change', () => {
      syncDraftInputs();
      render();
    });
    pane.querySelector('#lmUnlockTargetSeat')?.addEventListener('change', () => {
      syncDraftInputs();
      render();
    });
    pane.querySelector('#lmUnlockDeltaTags')?.addEventListener('input', () => {
      syncDraftInputs();
      const prevEl = pane.querySelector('.lm-quota-preview .mono');
      const base = computeProjectedQuotaBase();
      if (prevEl) {
        if (base === null) {
          prevEl.textContent = 'Select a license';
        } else {
          const delta = Math.max(0, parseInt(st.unlockDeltaTags, 10) || 0);
          prevEl.textContent = `${base} → ${base + delta} (+${delta})`;
        }
      }
    });
    pane.querySelectorAll('[data-delta-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncDraftInputs();
        st.unlockDeltaTags = btn.getAttribute('data-delta-preset') || '20';
        render();
      });
    });

    pane.querySelector('#lmGenerateUnlockBtn')?.addEventListener('click', async () => {
      syncDraftInputs();
      if (!st.unlockLicenseId) {
        st.error = 'Select an active Install License before generating a Tag Quota Unlock Key.';
        render();
        return;
      }
      st.busyAction = 'issue-unlock';
      st.error = '';
      st.notice = '';
      render();
      try {
        const res = await apiJson(
          'POST',
          `/api/license-manager/licenses/${encodeURIComponent(st.unlockLicenseId)}/unlock-tags`,
          {
            deltaTags: Number(st.unlockDeltaTags),
            scope: st.unlockScope,
            targetActivationId: st.unlockScope === 'single_seat' ? (st.unlockTargetActivationId || null) : null,
            poNumber: st.unlockPoNumber,
            note: st.unlockNote,
            expiresAt: st.unlockExpiresAt || null,
          }
        );
        st.lastIssuedTagUnlock = res;
        st.notice = `Generated Hybrid-PQ Tag Quota Unlock Key (+${res?.unlock?.deltaTags} tags → ${res?.unlock?.newTagLimit}) synced to License DB (PostgreSQL / SQLite).`;
        st.ctx?.showToast?.(st.notice);
        await loadLicenseDetails(st.unlockLicenseId, { silent: true });
      } catch (err) {
        st.error = err?.message || 'Failed to generate tag quota unlock key.';
      } finally {
        st.busyAction = '';
        render();
      }
    });

    pane.querySelector('#lmDismissUnlockOutBtn')?.addEventListener('click', () => {
      st.lastIssuedTagUnlock = null;
      render();
    });
    pane.querySelector('#lmCopyUnlockPinBtn')?.addEventListener('click', () => {
      void copyText(st.lastIssuedTagUnlock?.unlockPinKey, st.ctx?.showToast);
    });
    pane.querySelector('#lmCopyOfflineTokenBtn')?.addEventListener('click', () => {
      void copyText(st.lastIssuedTagUnlock?.offlineQuotaToken, st.ctx?.showToast);
    });
    pane.querySelector('#lmDlOfflineTokenBtn')?.addEventListener('click', () => {
      if (!st.lastIssuedTagUnlock) return;
      const u = st.lastIssuedTagUnlock.unlock || {};
      const bundle = JSON.stringify(
        {
          schema: 'ngx.scada.tag_quota_unlock_file.v2',
          grantId: u.grantId,
          projectId: u.projectId,
          previousTagLimit: u.previousTagLimit,
          deltaTags: u.deltaTags,
          newTagLimit: u.newTagLimit,
          poNumber: u.poNumber || '',
          note: u.note || '',
          issuedAt: u.issuedAt,
          offlineQuotaToken: st.lastIssuedTagUnlock.offlineQuotaToken,
        },
        null,
        2
      );
      downloadTextFile(`ngx-tag-unlock-${u.projectId || 'scada'}-${u.grantId || 'grant'}.ngxtagunlock`, bundle, 'application/json');
    });

    // Mode C: Hardened Installer Export actions
    pane.querySelector('#lmInstProjectId')?.addEventListener('change', () => {
      syncDraftInputs();
      render();
    });
    pane.querySelector('#lmDismissBuildBtn')?.addEventListener('click', () => {
      st.lastExportedBuild = null;
      render();
    });
    pane.querySelector('#lmBuildInstallerBtn')?.addEventListener('click', async () => {
      syncDraftInputs();
      st.busyAction = 'export-installer';
      st.error = '';
      st.notice = '';
      render();
      try {
        const res = await apiJson('POST', '/api/license-manager/installer/export', {
          projectId: st.instProjectId,
          version: st.instVersion,
          publisher: st.instPublisher,
          exportMode: st.instExportMode,
          includeCatalog: st.instIncludeCatalog,
          includeNativeEnforcer: st.instIncludeNative,
          clientActivationUrl: st.instClientAuthorityUrl.trim(),
          allowCustomAuthorityUrl: st.instAllowCustomUrl,
          allowInsecureHttp: st.instAllowInsecureHttp,
        });
        st.lastExportedBuild = res.build;
        st.notice = `Hardened Windows Installer built (${res.build.installerFilename}) · Remote PQC Signed & Native Rust Verified!`;
        st.ctx?.showToast?.(st.notice);
        await loadAllData();
      } catch (err) {
        st.error = err?.message || 'Hardened installer export failed.';
      } finally {
        st.busyAction = '';
        render();
      }
    });
  }

  render();
  await loadAllData();
}
