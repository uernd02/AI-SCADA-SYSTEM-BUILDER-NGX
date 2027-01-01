// Siemens WinCC RT Professional First-Run License Activation Wizard & IEC 62443 Safety Grace Banner (Phase 4).
// Strictly self-contained browser ES module: zero external dependencies, strict XSS escaping.
// Communicates ONLY with `/api/runtime-license/*`.

const GATE_ID = 'ngxRuntimeLicenseGate';
const STYLE_ID = 'ngxRuntimeLicenseGateStyle';
const BANNER_ID = 'ngxRuntimeLicenseGraceBanner';

function escHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDurationMs(ms) {
  const safe = Math.max(0, Number(ms || 0));
  const totalSec = Math.floor(safe / 1000);
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  return `${hrs}h ${String(mins).padStart(2, '0')}m`;
}

function injectGateStyles() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
#${GATE_ID}, #${GATE_ID} *, #${GATE_ID} *::before, #${GATE_ID} *::after { box-sizing: border-box; }
#${GATE_ID} {
  position: fixed;
  inset: 0;
  z-index: 100000;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 46px 16px 24px;
  overflow-y: auto;
  font-family: "Segoe UI", Tahoma, Arial, sans-serif;
  font-size: 12px;
  color: #1b222c;
  background-color: #c5cedb;
  background-image:
    linear-gradient(to right, rgba(44, 61, 82, 0.06) 1px, transparent 1px),
    linear-gradient(to bottom, rgba(44, 61, 82, 0.06) 1px, transparent 1px),
    linear-gradient(to right, rgba(44, 61, 82, 0.11) 1px, transparent 1px),
    linear-gradient(to bottom, rgba(44, 61, 82, 0.11) 1px, transparent 1px);
  background-size: 20px 20px, 20px 20px, 100px 100px, 100px 100px;
}
#${GATE_ID} .ngx-lic-topbar {
  position: fixed;
  top: 0; left: 0; right: 0;
  height: 30px;
  padding: 0 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: linear-gradient(180deg, #f3f5f8 0%, #dde2ea 100%);
  border-bottom: 1px solid #8c97a8;
  font-size: 11px;
  font-weight: 600;
  color: #2c3d52;
}
#${GATE_ID} .ngx-lic-card {
  width: 100%;
  max-width: 660px;
  background: #f5f7fa;
  border: 1px solid #6b7a8f;
  box-shadow: 0 10px 28px rgba(15, 25, 40, 0.22);
}
#${GATE_ID} .ngx-lic-hdr {
  padding: 10px 14px;
  background: linear-gradient(180deg, #2b4464 0%, #1d314a 100%);
  color: #f4f7fb;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
#${GATE_ID} .ngx-lic-title {
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.02em;
}
#${GATE_ID} .ngx-lic-sub {
  font-size: 10.5px;
  color: #c7d6ea;
  margin-top: 2px;
}
#${GATE_ID} .ngx-lic-pill {
  padding: 2px 7px;
  border: 1px solid rgba(255,255,255,0.35);
  background: rgba(255,255,255,0.12);
  font-family: Consolas, monospace;
  font-size: 10px;
  font-weight: 700;
  color: #ffffff;
}
#${GATE_ID} .ngx-lic-body { padding: 14px; }
#${GATE_ID} .ngx-lic-alert {
  padding: 8px 10px;
  margin-bottom: 12px;
  border: 1px solid #c99438;
  background: #fff7e6;
  color: #6b4506;
  font-size: 11.5px;
}
#${GATE_ID} .ngx-lic-alert.crit {
  border-color: #c43636;
  background: #fff0f0;
  color: #8c1919;
}
#${GATE_ID} .ngx-lic-alert.ok {
  border-color: #2b8a4b;
  background: #edf9f1;
  color: #16592d;
}
#${GATE_ID} .ngx-lic-hwgrid {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 6px;
  margin: 8px 0 12px;
}
#${GATE_ID} .ngx-lic-hwchip {
  padding: 5px 6px;
  border: 1px solid #b5c0cf;
  background: #edf1f7;
  text-align: center;
  font-size: 10.5px;
  font-weight: 600;
  color: #3d4e63;
}
#${GATE_ID} .ngx-lic-hwchip.ok {
  border-color: #65a87a;
  background: #e9f6ee;
  color: #195c30;
}
#${GATE_ID} .ngx-lic-tabs {
  display: flex;
  border-bottom: 1px solid #9aa7b8;
  margin-bottom: 12px;
}
#${GATE_ID} .ngx-lic-tab {
  padding: 7px 14px;
  border: 1px solid transparent;
  border-bottom: none;
  background: transparent;
  cursor: pointer;
  font-size: 11.5px;
  font-weight: 600;
  color: #46576c;
}
#${GATE_ID} .ngx-lic-tab.active {
  background: #ffffff;
  border-color: #9aa7b8;
  color: #1b2c42;
  margin-bottom: -1px;
  border-bottom: 1px solid #ffffff;
}
#${GATE_ID} .ngx-lic-pane {
  display: none;
  background: #ffffff;
  border: 1px solid #9aa7b8;
  border-top: none;
  padding: 12px;
}
#${GATE_ID} .ngx-lic-pane.active { display: block; }
#${GATE_ID} .ngx-lic-field { margin-bottom: 10px; }
#${GATE_ID} .ngx-lic-field label {
  display: block;
  font-size: 11px;
  font-weight: 600;
  color: #2c3d52;
  margin-bottom: 4px;
}
#${GATE_ID} .ngx-lic-input, #${GATE_ID} .ngx-lic-select, #${GATE_ID} .ngx-lic-textarea {
  width: 100%;
  padding: 6px 8px;
  border: 1px solid #8c97a8;
  background: #ffffff;
  color: #16202c;
  font-family: Consolas, "Courier New", monospace;
  font-size: 12px;
}
#${GATE_ID} .ngx-lic-textarea { min-height: 92px; resize: vertical; font-size: 11px; }
#${GATE_ID} .ngx-lic-row { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
#${GATE_ID} .ngx-lic-actions { display: flex; gap: 8px; align-items: center; margin-top: 10px; flex-wrap: wrap; }
#${GATE_ID} .ngx-lic-btn {
  padding: 6px 14px;
  border: 1px solid #6b7a8f;
  background: linear-gradient(180deg, #f8f9fb 0%, #dce2ec 100%);
  color: #1b222c;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
}
#${GATE_ID} .ngx-lic-btn.primary {
  border-color: #1d4a7a;
  background: linear-gradient(180deg, #2f69a8 0%, #1f4f85 100%);
  color: #ffffff;
}
#${GATE_ID} .ngx-lic-btn:disabled { opacity: 0.6; cursor: not-allowed; }
#${GATE_ID} .ngx-lic-footer {
  padding: 8px 14px;
  border-top: 1px solid #c4cdd9;
  background: #e8edf4;
  display: flex;
  justify-content: space-between;
  font-size: 10.5px;
  color: #46576c;
}
#${BANNER_ID} {
  position: fixed;
  bottom: 26px;
  right: 12px;
  z-index: 99990;
  max-width: 460px;
  padding: 9px 12px;
  border: 1px solid #b82d2d;
  background: #fff2f2;
  color: #7d1515;
  box-shadow: 0 4px 14px rgba(0,0,0,0.18);
  font-family: "Segoe UI", Tahoma, Arial, sans-serif;
  font-size: 11.5px;
}
#${BANNER_ID}.warn {
  border-color: #b87e1b;
  background: #fff8e7;
  color: #6b4506;
}
`;
  document.head.appendChild(style);
}

async function fetchLicenseStatus() {
  const res = await fetch('/api/runtime-license/status', { cache: 'no-store', credentials: 'same-origin' });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) {
    throw new Error(data?.error || `Failed to read runtime license status (HTTP ${res.status})`);
  }
  return data;
}

async function postLicenseJson(url, payload) {
  const res = await fetch(url, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {}),
  });
  const data = await res.json().catch(() => null);
  return { ok: res.ok && Boolean(data?.ok), status: res.status, data };
}

function downloadJsonFile(filename, obj) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json;charset=utf-8' });
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = filename || 'activation.req';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 2000);
}

/**
 * Mounts the full-screen Industrial First-Run License Activation Gate & UI Wizard.
 * Resolves ONLY when the runtime is cryptographically verified & allowed to start!
 */
export async function runRuntimeActivationGate({ projectId = '', projectName = '' } = {}) {
  injectGateStyles();

  const initialStatus = await fetchLicenseStatus();
  if (!initialStatus.enabled || initialStatus.allowRuntimeStart) {
    return initialStatus;
  }

  return new Promise((resolve) => {
    const existing = document.getElementById(GATE_ID);
    if (existing) existing.remove();

    const root = document.createElement('div');
    root.id = GATE_ID;
    const hw = initialStatus.hardwareSummary || {};
    const sigs = hw.signalsPresent || {};
    const isColdBlocked = initialStatus.mode === 'COLD_BOOT_BLOCKED';
    const titleName = initialStatus.projectName || projectName || initialStatus.projectId || projectId || 'SCADA Runtime';

    root.innerHTML = `
      <div class="ngx-lic-topbar">
        <div>MERGE AI SCADA RUNTIME · PQC LICENSE ACTIVATION GATE</div>
        <div style="font-family:Consolas,monospace;">PROJECT: ${escHtml(initialStatus.projectId || projectId)} · SUITE: NGX-PQC-HYBRID-V2</div>
      </div>
      <div class="ngx-lic-card">
        <div class="ngx-lic-hdr">
          <div>
            <div class="ngx-lic-title">${isColdBlocked ? 'License Integrity / Recovery Required' : 'First-Run Industrial License Activation'}</div>
            <div class="ngx-lic-sub">${escHtml(titleName)} — Activate once online or via air-gapped USB (.req / .ngxlic), then operate 100% offline forever.</div>
          </div>
          <span class="ngx-lic-pill">${escHtml(initialStatus.mode)}</span>
        </div>
        <div class="ngx-lic-body">
          <div id="ngxLicStatusBanner" class="ngx-lic-alert ${isColdBlocked ? 'crit' : ''}">
            <strong>${isColdBlocked ? escHtml(initialStatus.blockingCode || 'COLD_BOOT_BLOCKED') : 'Drivers & HMI Gated'}:</strong>
            ${escHtml(initialStatus.blockingReason || 'Enter your Install License Key or import a signed .ngxlic certificate to start SCADA drivers and HMI.')}
          </div>

          <div style="font-size:11px;color:#334559;margin-bottom:4px;">
            <strong>Host Hardware Fingerprint Readiness</strong>
            (${escHtml(hw.hostname || 'Local PC')} · ${escHtml(hw.osInfo || 'Windows')} · ${hw.isVm ? `VM: ${escHtml(hw.hypervisor || 'Detected')}` : 'Bare-Metal'}):
          </div>
          <div class="ngx-lic-hwgrid">
            <div class="ngx-lic-hwchip ${sigs.tpm ? 'ok' : ''}">TPM 2.0 ${sigs.tpm ? 'OK' : '—'}</div>
            <div class="ngx-lic-hwchip ${sigs.smbios ? 'ok' : ''}">SMBIOS ${sigs.smbios ? 'OK' : '—'}</div>
            <div class="ngx-lic-hwchip ${sigs.disk ? 'ok' : ''}">DISK ${sigs.disk ? 'OK' : '—'}</div>
            <div class="ngx-lic-hwchip ${sigs.osGuid ? 'ok' : ''}">OS GUID ${sigs.osGuid ? 'OK' : '—'}</div>
            <div class="ngx-lic-hwchip ${sigs.cpu ? 'ok' : ''}">CPU ${sigs.cpu ? 'OK' : '—'}</div>
          </div>

          <div class="ngx-lic-tabs" role="tablist">
            <button type="button" class="ngx-lic-tab active" data-tab="online">1. Online Activation (License Server)</button>
            <button type="button" class="ngx-lic-tab" data-tab="airgap">2. Air-Gapped Offline (.req / .ngxlic)</button>
          </div>

          <div class="ngx-lic-pane active" id="ngxLicPaneOnline">
            <div class="ngx-lic-field">
              <label for="ngxLicServerUrl">Central License Server URL</label>
              <input id="ngxLicServerUrl" class="ngx-lic-input" type="text" value="${escHtml(initialStatus.licenseAuthorityUrlHint || '')}" placeholder="https://license.your-company.com" />
            </div>
            <div class="ngx-lic-row">
              <div class="ngx-lic-field">
                <label for="ngxLicKeyOnline">Install License Key (NGX-LIC-...)</label>
                <input id="ngxLicKeyOnline" class="ngx-lic-input" type="text" placeholder="NGX-LIC-XXXX-XXXX-XXXX-XXXX" autocomplete="off" />
              </div>
              <div class="ngx-lic-field">
                <label for="ngxLicRoleOnline">Redundancy Seat Role</label>
                <select id="ngxLicRoleOnline" class="ngx-lic-select">
                  <option value="auto">Auto-Assign Seat</option>
                  <option value="primary">Primary Server (Seat 1)</option>
                  <option value="standby">Standby Server (Seat 2)</option>
                  <option value="single">Single Node</option>
                  <option value="node">Multi-Node Cluster Seat</option>
                </select>
              </div>
            </div>
            <div class="ngx-lic-actions">
              <button type="button" id="ngxLicActivateOnlineBtn" class="ngx-lic-btn primary">Activate License Online</button>
              <span id="ngxLicOnlineHint" style="font-size:11px;color:#526378;">One-time online binding; zero internet required afterwards.</span>
            </div>
          </div>

          <div class="ngx-lic-pane" id="ngxLicPaneAirgap">
            <div style="font-weight:700;color:#1d314a;margin-bottom:6px;">Step A — Export Hardware Activation Request (.req)</div>
            <div class="ngx-lic-row">
              <div class="ngx-lic-field">
                <label for="ngxLicKeyAirgap">Install License Key (NGX-LIC-...)</label>
                <input id="ngxLicKeyAirgap" class="ngx-lic-input" type="text" placeholder="NGX-LIC-XXXX-XXXX-XXXX-XXXX" autocomplete="off" />
              </div>
              <div class="ngx-lic-field">
                <label for="ngxLicRoleAirgap">Redundancy Seat Role</label>
                <select id="ngxLicRoleAirgap" class="ngx-lic-select">
                  <option value="auto">Auto-Assign Seat</option>
                  <option value="primary">Primary Server (Seat 1)</option>
                  <option value="standby">Standby Server (Seat 2)</option>
                  <option value="single">Single Node</option>
                  <option value="node">Multi-Node Cluster Seat</option>
                </select>
              </div>
            </div>
            <div class="ngx-lic-actions" style="margin-top:0;margin-bottom:12px;">
              <button type="button" id="ngxLicGenReqBtn" class="ngx-lic-btn">Generate & Download .req File</button>
              <span id="ngxLicReqHint" style="font-size:11px;color:#526378;">Encrypted via Hybrid PQC KEM (X25519 + ML-KEM-768).</span>
            </div>

            <div style="font-weight:700;color:#1d314a;margin:10px 0 6px;border-top:1px solid #d4dde8;padding-top:10px;">Step B — Import Signed Activation Certificate (.ngxlic)</div>
            <div class="ngx-lic-field">
              <label for="ngxLicFileInput">Select .ngxlic File (or paste certificate JSON below)</label>
              <input id="ngxLicFileInput" type="file" accept=".ngxlic,.json,application/json" style="font-size:11px;margin-bottom:6px;" />
              <textarea id="ngxLicImportText" class="ngx-lic-textarea" placeholder='Paste .ngxlic JSON content here...'></textarea>
            </div>
            <div class="ngx-lic-actions">
              <button type="button" id="ngxLicImportBtn" class="ngx-lic-btn primary">Verify & Activate Offline (.ngxlic)</button>
            </div>
          </div>
        </div>
        <div class="ngx-lic-footer">
          <span>Vendor Key: <code>${escHtml(initialStatus.vendorKeyId || 'pinned')}</code></span>
          <span>Compiled Native Rust PQC Enforcer · IEC 62443 Ready</span>
        </div>
      </div>
    `;

    document.body.appendChild(root);

    const bannerEl = root.querySelector('#ngxLicStatusBanner');
    const setBanner = (tone, title, msg) => {
      if (!bannerEl) return;
      bannerEl.className = `ngx-lic-alert${tone === 'crit' ? ' crit' : (tone === 'ok' ? ' ok' : '')}`;
      bannerEl.innerHTML = `<strong>${escHtml(title)}:</strong> ${escHtml(msg)}`;
    };

    // Tab switcher
    root.querySelectorAll('.ngx-lic-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.getAttribute('data-tab');
        root.querySelectorAll('.ngx-lic-tab').forEach((b) => b.classList.toggle('active', b === btn));
        root.querySelector('#ngxLicPaneOnline')?.classList.toggle('active', tab === 'online');
        root.querySelector('#ngxLicPaneAirgap')?.classList.toggle('active', tab === 'airgap');
      });
    });

    // File reader for .ngxlic import (with strict 512KB client size cap)
    const fileInput = root.querySelector('#ngxLicFileInput');
    const importText = root.querySelector('#ngxLicImportText');
    fileInput?.addEventListener('change', async () => {
      const f = fileInput.files?.[0];
      if (!f) return;
      if (f.size > 512 * 1024) {
        setBanner('crit', 'File Too Large', `Selected file (${f.size} bytes) exceeds 512KB license file limit.`);
        return;
      }
      try {
        const txt = await f.text();
        if (importText) importText.value = txt;
        setBanner('info', 'File Loaded', `Loaded "${f.name}" (${f.size} bytes). Click "Verify & Activate Offline" to install.`);
      } catch (err) {
        setBanner('crit', 'File Read Error', err?.message || 'Could not read selected .ngxlic file.');
      }
    });

    // Online Activation handler
    const onlineBtn = root.querySelector('#ngxLicActivateOnlineBtn');
    onlineBtn?.addEventListener('click', async () => {
      const licenseServerUrl = String(root.querySelector('#ngxLicServerUrl')?.value || '').trim();
      const licenseKey = String(root.querySelector('#ngxLicKeyOnline')?.value || '').trim().toUpperCase();
      const seatRole = String(root.querySelector('#ngxLicRoleOnline')?.value || 'auto');
      if (!licenseKey) {
        setBanner('crit', 'Missing Key', 'Please enter your Install License Key (NGX-LIC-...).');
        return;
      }
      onlineBtn.disabled = true;
      let succeeded = false;
      setBanner('info', 'Activating', 'Contacting Central License Server and verifying Triple-Hybrid PQC certificate...');
      try {
        const res = await postLicenseJson('/api/runtime-license/activate/online', {
          licenseServerUrl,
          licenseKey,
          seatRole,
        });
        if (!res.ok || !res.data?.allowRuntimeStart) {
          setBanner(
            'crit',
            res.data?.code || res.data?.status?.blockingCode || 'Activation Denied',
            res.data?.error || res.data?.status?.blockingReason || `HTTP ${res.status}`
          );
          return;
        }
        succeeded = true;
        setBanner('ok', 'Activated Offline-Ready', 'License verified and sealed into OS DPAPI vault. Launching SCADA Runtime...');
        setTimeout(() => {
          root.remove();
          resolve(res.data.status);
        }, 450);
      } catch (err) {
        setBanner('crit', 'Network Error', err?.message || 'Unable to contact runtime activation service.');
      } finally {
        if (!succeeded) onlineBtn.disabled = false;
      }
    });

    // Air-Gap Step A (.req download)
    const genReqBtn = root.querySelector('#ngxLicGenReqBtn');
    genReqBtn?.addEventListener('click', async () => {
      const licenseKey = String(root.querySelector('#ngxLicKeyAirgap')?.value || '').trim().toUpperCase();
      const seatRole = String(root.querySelector('#ngxLicRoleAirgap')?.value || 'auto');
      if (!licenseKey) {
        setBanner('crit', 'Missing Key', 'Enter your Install License Key (NGX-LIC-...) before generating a .req file.');
        return;
      }
      genReqBtn.disabled = true;
      try {
        const res = await postLicenseJson('/api/runtime-license/airgap/request', {
          licenseKey,
          seatRole,
        });
        if (!res.ok) {
          setBanner('crit', res.data?.code || 'Request Failed', res.data?.error || `HTTP ${res.status}`);
          return;
        }
        downloadJsonFile(res.data.filename, res.data.requestDocument);
        setBanner(
          'ok',
          '.req File Downloaded',
          `Saved "${res.data.filename}". Transfer via USB to an internet-connected PC, submit to the License Portal, and import the returned .ngxlic file below.`
        );
      } catch (err) {
        setBanner('crit', 'Error', err?.message || 'Failed to generate .req file.');
      } finally {
        genReqBtn.disabled = false;
      }
    });

    // Air-Gap Step B (.ngxlic import)
    const importBtn = root.querySelector('#ngxLicImportBtn');
    importBtn?.addEventListener('click', async () => {
      const raw = String(importText?.value || '').trim();
      if (!raw) {
        setBanner('crit', 'Missing Certificate', 'Select a .ngxlic file or paste its JSON content.');
        return;
      }
      importBtn.disabled = true;
      let succeeded = false;
      setBanner('info', 'Verifying Offline', 'Verifying Ed25519 + ML-DSA-65 + SLH-DSA Triple-Hybrid PQC signature...');
      try {
        const res = await postLicenseJson('/api/runtime-license/airgap/import', {
          licenseContent: raw,
        });
        if (!res.ok || !res.data?.allowRuntimeStart) {
          setBanner(
            'crit',
            res.data?.code || res.data?.status?.blockingCode || 'Verification Failed',
            res.data?.error || res.data?.status?.blockingReason || `HTTP ${res.status}`
          );
          return;
        }
        succeeded = true;
        setBanner('ok', 'Offline Activation Complete', 'Certificate verified and sealed into OS DPAPI vault. Launching SCADA Runtime...');
        setTimeout(() => {
          root.remove();
          resolve(res.data.status);
        }, 450);
      } catch (err) {
        setBanner('crit', 'Error', err?.message || 'Failed to import .ngxlic certificate.');
      } finally {
        if (!succeeded) importBtn.disabled = false;
      }
    });
  });
}

/**
 * Installs a non-blocking live license status & IEC 62443 Safety-First Grace Alarm monitor
 * in the running SCADA HMI shell (never interrupts PLC I/O or operator controls!).
 */
export function installRuntimeLicenseMonitor({ pillEl = null, pollIntervalMs = 15000 } = {}) {
  injectGateStyles();
  let stopped = false;
  let timer = null;

  function renderStatus(st) {
    if (!st || !st.enabled) return;

    if (pillEl) {
      const seat = st.seat || {};
      const seatText = seat.seatRole ? `${seat.seatRole.toUpperCase()} #${seat.seatNumber || 1}` : 'LICENSED';
      const tagText = seat.verifiedTagLimit ? `${seat.verifiedTagLimit} TAGS` : '';
      if (st.grace?.active) {
        pillEl.style.display = 'inline-flex';
        pillEl.className = 'tia-badge crit';
        pillEl.textContent = `LICENSE GRACE (${formatDurationMs(st.grace.remainingMs)})`;
        pillEl.title = 'IEC 62443 Safety-First Grace Active — PLC I/O remains protected';
      } else {
        pillEl.style.display = 'inline-flex';
        pillEl.className = 'tia-badge ok';
        pillEl.textContent = `OFFLINE · ${seatText}${tagText ? ` · ${tagText}` : ''}`;
        pillEl.title = `Fixed-Offline PQC License Active (Key ${st.vendorKeyId || ''})`;
      }
    }

    let banner = document.getElementById(BANNER_ID);
    const hasGrace = Boolean(st.grace?.active && Array.isArray(st.grace.alarms) && st.grace.alarms.length > 0);
    if (!hasGrace) {
      if (banner) banner.remove();
      return;
    }

    if (!banner) {
      banner = document.createElement('div');
      banner.id = BANNER_ID;
      document.body.appendChild(banner);
    }

    const alarmHtml = st.grace.alarms
      .slice(0, 3)
      .map((a) => `<li><strong>${escHtml(a.code)}:</strong> ${escHtml(a.message)}</li>`)
      .join('');

    banner.innerHTML = `
      <div style="font-weight:700;margin-bottom:4px;">
        IEC 62443 SAFETY-FIRST GRACE ACTIVE · Remaining: ${escHtml(formatDurationMs(st.grace.remainingMs))}
      </div>
      <div style="font-size:11px;margin-bottom:4px;color:#1b5e20;font-weight:600;">
        Live PLC I/O &amp; Safety Monitoring Protected (No Hard-Kill)
      </div>
      <ul style="margin:0;padding-left:16px;font-size:11px;">${alarmHtml}</ul>
    `;
  }

  async function pollOnce() {
    if (stopped) return;
    try {
      const st = await fetchLicenseStatus();
      renderStatus(st);
    } catch {
      // Retry on next tick
    }
  }

  void pollOnce();
  timer = setInterval(() => {
    void pollOnce();
  }, Math.max(3000, Number(pollIntervalMs || 15000)));

  return {
    destroy() {
      stopped = true;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      document.getElementById(BANNER_ID)?.remove();
    },
  };
}
