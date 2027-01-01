// Siemens WinCC RT Professional Phase 5 Workbench:
//   Step 1: RBAC-Gated Offline Hybrid-PQC `Unlock Tag Limit` (100% Dynamic Quotas — Zero Hardcoded Limits!)
//   Step 2: Multi-Device Draft Tag Selection with Live Quota Counter, Auto-Lock at Cap & Permanent Commit Confirmation
//   Step 3: Standalone `Continue to Feature Builder` (Built-In Features Only, Existing Assignments Locked, Zero Restart!)
// Strictly self-contained browser ES module: zero external deps, strict XSS escaping.

const MODAL_ID = 'ngxPhase5TagUnlockModal';
const STYLE_ID = 'ngxPhase5TagUnlockStyle';

function escHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function injectStyles() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
#${MODAL_ID}, #${MODAL_ID} *, #${MODAL_ID} *::before, #${MODAL_ID} *::after { box-sizing: border-box; }
#${MODAL_ID} {
  position: fixed;
  inset: 0;
  z-index: 99995;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(15, 23, 36, 0.56);
  padding: 16px;
  font-family: "Segoe UI", Tahoma, Arial, sans-serif;
  font-size: 12px;
  color: #1b222c;
}
#${MODAL_ID} .p5-card {
  width: min(1060px, 96vw);
  max-height: 90vh;
  display: flex;
  flex-direction: column;
  background: #f4f6f9;
  border: 1px solid #596678;
  box-shadow: 0 12px 32px rgba(15, 23, 36, 0.38);
  overflow: hidden;
}
#${MODAL_ID} .p5-hdr {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 9px 14px;
  background: linear-gradient(180deg, #2b4464 0%, #1d314a 100%);
  color: #f4f7fb;
  gap: 10px;
}
#${MODAL_ID} .p5-hdr-title { font-size: 13px; font-weight: 700; letter-spacing: 0.02em; }
#${MODAL_ID} .p5-hdr-sub { font-size: 10.5px; color: #c7d6ea; margin-top: 2px; }
#${MODAL_ID} .p5-close {
  border: 1px solid rgba(255,255,255,0.35);
  background: rgba(255,255,255,0.1);
  color: #ffffff;
  font-weight: 700;
  padding: 3px 9px;
  cursor: pointer;
}
#${MODAL_ID} .p5-steps {
  display: flex;
  background: #e5ebf3;
  border-bottom: 1px solid #9aa7b8;
  padding: 0 10px;
  gap: 4px;
}
#${MODAL_ID} .p5-step-btn {
  padding: 8px 14px;
  border: 1px solid transparent;
  border-bottom: none;
  background: transparent;
  font-size: 11.5px;
  font-weight: 600;
  color: #3d4e63;
  cursor: pointer;
}
#${MODAL_ID} .p5-step-btn.active {
  background: #f4f6f9;
  border-color: #9aa7b8;
  color: #162a42;
  margin-bottom: -1px;
  border-bottom: 1px solid #f4f6f9;
}
#${MODAL_ID} .p5-quota-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  padding: 8px 14px;
  background: #ffffff;
  border-bottom: 1px solid #c5cedb;
  font-size: 11.5px;
}
#${MODAL_ID} .p5-kpi-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
#${MODAL_ID} .p5-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border: 1px solid #9aa7b8;
  background: #eef2f7;
  font-family: Consolas, monospace;
  font-size: 11px;
  font-weight: 700;
  color: #1c3554;
}
#${MODAL_ID} .p5-pill.ok { border-color: #3b9358; background: #e9f7ee; color: #155c2d; }
#${MODAL_ID} .p5-pill.warn { border-color: #c98c24; background: #fff7e6; color: #754a06; }
#${MODAL_ID} .p5-pill.crit { border-color: #c43636; background: #fff0f0; color: #8c1919; }
#${MODAL_ID} .p5-body {
  flex: 1;
  overflow-y: auto;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
#${MODAL_ID} .p5-banner {
  padding: 8px 10px;
  border: 1px solid #9aa7b8;
  background: #eef3fa;
  color: #1c3554;
  font-size: 11.5px;
}
#${MODAL_ID} .p5-banner.ok { border-color: #3b9358; background: #edf9f1; color: #14572a; }
#${MODAL_ID} .p5-banner.crit { border-color: #c43636; background: #fff0f0; color: #8c1919; }
#${MODAL_ID} .p5-banner.warn { border-color: #c98c24; background: #fff8e6; color: #6e4506; }
#${MODAL_ID} .p5-box {
  background: #ffffff;
  border: 1px solid #b5c0cf;
  padding: 10px 12px;
}
#${MODAL_ID} .p5-box-title {
  font-size: 11.5px;
  font-weight: 700;
  color: #1d314a;
  margin-bottom: 8px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
#${MODAL_ID} .p5-input, #${MODAL_ID} .p5-textarea, #${MODAL_ID} .p5-select {
  width: 100%;
  padding: 6px 8px;
  border: 1px solid #8c97a8;
  background: #ffffff;
  color: #16202c;
  font-family: Consolas, monospace;
  font-size: 11.5px;
}
#${MODAL_ID} .p5-textarea { min-height: 74px; resize: vertical; }
#${MODAL_ID} .p5-btn {
  padding: 6px 12px;
  border: 1px solid #6b7a8f;
  background: linear-gradient(180deg, #f8f9fb 0%, #dce2ec 100%);
  color: #1b222c;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
}
#${MODAL_ID} .p5-btn.primary {
  border-color: #1d4a7a;
  background: linear-gradient(180deg, #2f69a8 0%, #1f4f85 100%);
  color: #ffffff;
}
#${MODAL_ID} .p5-btn.success {
  border-color: #1d6b39;
  background: linear-gradient(180deg, #2e8c50 0%, #1f6f3c 100%);
  color: #ffffff;
}
#${MODAL_ID} .p5-btn:disabled { opacity: 0.55; cursor: not-allowed; }
#${MODAL_ID} .p5-dev-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-bottom: 8px;
}
#${MODAL_ID} .p5-dev-tab {
  padding: 5px 10px;
  border: 1px solid #8c97a8;
  background: #eef2f7;
  color: #1d314a;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
#${MODAL_ID} .p5-dev-tab.active {
  border-color: #1d4a7a;
  background: #245488;
  color: #ffffff;
}
#${MODAL_ID} .p5-table-wrap {
  max-height: 290px;
  overflow-y: auto;
  border: 1px solid #c5cedb;
}
#${MODAL_ID} table.p5-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 11px;
}
#${MODAL_ID} table.p5-table th, #${MODAL_ID} table.p5-table td {
  padding: 5px 8px;
  border-bottom: 1px solid #dde3ec;
  text-align: left;
}
#${MODAL_ID} table.p5-table th {
  position: sticky;
  top: 0;
  background: #e9eef5;
  color: #24364a;
  font-weight: 700;
}
#${MODAL_ID} tr.p5-locked-row { background: #f7f9fc; color: #4e5e72; }
#${MODAL_ID} tr.p5-selected-row { background: #e8f4ff; }
#${MODAL_ID} .p5-fb-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 8px;
}
#${MODAL_ID} .p5-fb-card {
  border: 1px solid #b5c0cf;
  background: #fafbfd;
  padding: 8px 10px;
}
#${MODAL_ID} .p5-alm-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 7px;
  margin: 2px 4px 2px 0;
  border: 1px solid #9aa7b8;
  background: #eef3fa;
  font-family: Consolas, monospace;
  font-size: 11px;
}
#${MODAL_ID} .p5-alm-rm {
  border: none;
  background: transparent;
  color: #8c1919;
  font-weight: 700;
  cursor: pointer;
  padding: 0 2px;
}
#${MODAL_ID} .p5-footer {
  padding: 8px 14px;
  border-top: 1px solid #c5cedb;
  background: #e8edf4;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
`;
  document.head.appendChild(style);
}

async function apiGet(url) {
  try {
    const res = await fetch(url, { cache: 'no-store', credentials: 'same-origin' });
    const data = await res.json().catch(() => null);
    return { ok: res.ok && Boolean(data?.ok), status: res.status, data };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      data: { ok: false, code: 'NETWORK_ERROR', error: String(err?.message || 'Network request failed.') },
    };
  }
}

async function apiPost(url, payload) {
  try {
    const res = await fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload || {}),
    });
    const data = await res.json().catch(() => null);
    return { ok: res.ok && Boolean(data?.ok), status: res.status, data };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      data: { ok: false, code: 'NETWORK_ERROR', error: String(err?.message || 'Network request failed.') },
    };
  }
}

function isBooleanTagType(dataType) {
  const dt = String(dataType || '').trim().toLowerCase();
  return dt === 'boolean' || dt === 'bool';
}

/**
 * Open the Phase 5 Dynamic Tag Limit Unlock, Multi-Device Selection & Standalone Feature Builder Workbench.
 */
export async function openTagLimitUnlockWorkbench({
  initialStep = 'unlock',
  onCommitted = null,
  onFeatureBuilderApplied = null,
  showToast = null,
} = {}) {
  injectStyles();
  document.getElementById(MODAL_ID)?.remove();

  const overlay = document.createElement('div');
  overlay.id = MODAL_ID;
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  document.body.appendChild(overlay);

  const st = {
    step: initialStep, // 'unlock' | 'select' | 'feature-builder'
    busy: false,
    banner: null, // { tone, text }
    licStatus: null,
    catalog: null,
    fbState: null,
    activeDeviceId: '',
    searchQuery: '',
    // Map<selectionKey, { deviceId, pointId, tagName, mapping, displayAddress, name }>
    draftMap: new Map(),
    confirmPermanentCommit: false,
    lastCommitResult: null,
    // Feature Builder additive draft: Map<featureId, Set<tagName>>
    fbAddByFeature: new Map(),
    fbNewAlarmRules: [],
    fbSelectedAlarmTag: '',
  };

  function closeModal() {
    document.removeEventListener('keydown', onKeyDown);
    overlay.remove();
  }

  function onKeyDown(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeModal();
    }
  }
  document.addEventListener('keydown', onKeyDown);

  async function refreshAllData() {
    const [licRes, catRes, fbRes] = await Promise.all([
      apiGet('/api/runtime-license/status'),
      apiGet('/api/runtime-license/tag-quota/catalog'),
      apiGet('/api/runtime-license/feature-builder/state'),
    ]);
    if (licRes.ok) st.licStatus = licRes.data;
    if (catRes.ok) {
      st.catalog = catRes.data;
      if (
        (!st.activeDeviceId || !catRes.data.devices?.some((d) => d.deviceId === st.activeDeviceId)) &&
        Array.isArray(catRes.data.devices) &&
        catRes.data.devices.length > 0
      ) {
        st.activeDeviceId = catRes.data.devices[0].deviceId;
      }
    }
    if (fbRes.ok) st.fbState = fbRes.data;
    if (!licRes.ok && !catRes.ok && !fbRes.ok) {
      st.banner = {
        tone: 'crit',
        text: licRes.data?.error || catRes.data?.error || 'Unable to load runtime license data.',
      };
    }
  }

  function getDynamicQuotaNumbers() {
    const quota = Number(st.catalog?.verifiedTagQuota ?? st.licStatus?.seat?.verifiedTagLimit ?? 0);
    const committed = Number(st.catalog?.committedCount ?? 0);
    const draft = st.draftMap.size;
    const projected = committed + draft;
    const remaining = Math.max(0, quota - projected);
    return { quota, committed, draft, projected, remaining, capReached: quota > 0 && projected >= quota };
  }

  function buildDeviceTableRowsHtml(activeDev, q) {
    if (!activeDev) {
      return '<tr><td colspan="6" style="text-align:center;color:#596678;padding:10px;">No devices configured.</td></tr>';
    }
    const qLower = st.searchQuery.trim().toLowerCase();
    const committedRows = (activeDev.committedTags || [])
      .filter((t) => !qLower || t.tagName.toLowerCase().includes(qLower) || String(t.addressDisplay || '').toLowerCase().includes(qLower))
      .map(
        (t) => `
        <tr class="p5-locked-row">
          <td><input type="checkbox" checked disabled title="Permanently committed — cannot be unselected or swapped" /></td>
          <td style="font-family:Consolas,monospace;font-weight:700;">${escHtml(t.tagName)}</td>
          <td>${escHtml(t.dataType)}</td>
          <td style="font-family:Consolas,monospace;">${escHtml(t.addressDisplay)}</td>
          <td>${escHtml(t.unit || '—')}</td>
          <td><span class="p5-pill">COMMITTED (LOCKED)</span></td>
        </tr>`
      );

    const availableRows = (activeDev.availablePoints || [])
      .filter((pt) => !qLower || pt.tagName.toLowerCase().includes(qLower) || String(pt.name || '').toLowerCase().includes(qLower) || String(pt.displayAddress || '').toLowerCase().includes(qLower))
      .map((pt) => {
        const selKey = `${activeDev.deviceId}::pt::${pt.pointId}`;
        const isChecked = st.draftMap.has(selKey);
        const disabled = !isChecked && q.capReached;
        return `
        <tr class="${isChecked ? 'p5-selected-row' : ''}">
          <td><input type="checkbox" class="p5-pt-cb" data-sel-key="${escHtml(selKey)}" data-dev-id="${escHtml(activeDev.deviceId)}" data-point-id="${escHtml(pt.pointId)}" data-tag-name="${escHtml(pt.tagName)}" ${isChecked ? 'checked' : ''} ${disabled ? 'disabled title="Tag quota cap reached — uncheck another draft tag or apply another +N unlock key"' : ''} /></td>
          <td style="font-family:Consolas,monospace;font-weight:600;">${escHtml(pt.tagName)}<div style="font-size:10px;color:#596678;font-family:Segoe UI,sans-serif;">${escHtml(pt.name)}</div></td>
          <td>${escHtml(pt.dataType)}</td>
          <td style="font-family:Consolas,monospace;">${escHtml(pt.displayAddress)}</td>
          <td>${escHtml(pt.unit || '—')}</td>
          <td>${isChecked ? '<span class="p5-pill ok">DRAFT SELECTED</span>' : (disabled ? '<span class="p5-pill warn">CAP REACHED</span>' : '<span style="color:#4a5c72;">Available</span>')}</td>
        </tr>`;
      });

    const customDraftRows = [...st.draftMap.entries()]
      .filter(([, v]) => v.deviceId === activeDev.deviceId && !v.pointId)
      .filter(([, v]) => !qLower || v.tagName.toLowerCase().includes(qLower) || String(v.displayAddress || '').toLowerCase().includes(qLower))
      .map(
        ([k, v]) => `
        <tr class="p5-selected-row">
          <td><input type="checkbox" class="p5-custom-remove-cb" data-sel-key="${escHtml(k)}" checked /></td>
          <td style="font-family:Consolas,monospace;font-weight:600;">${escHtml(v.tagName)} <span style="font-size:10px;color:#356;">(Custom · ${escHtml(v.mapping?.access || 'read')})</span></td>
          <td>${escHtml(v.mapping?.type || 'uint16')}</td>
          <td style="font-family:Consolas,monospace;">${escHtml(v.displayAddress || '')}</td>
          <td>${escHtml(v.mapping?.unit || '—')}</td>
          <td><span class="p5-pill ok">DRAFT SELECTED</span></td>
        </tr>`
      );

    const rowsHtml = [...committedRows, ...customDraftRows, ...availableRows].join('');
    return rowsHtml || '<tr><td colspan="6" style="text-align:center;color:#596678;padding:10px;">No catalog points match the filter for this device. Use manual tag entry below if needed.</td></tr>';
  }

  function wireSelectTableCheckboxes() {
    overlay.querySelectorAll('.p5-pt-cb').forEach((cb) => {
      cb.addEventListener('change', () => {
        const key = cb.getAttribute('data-sel-key');
        const deviceId = cb.getAttribute('data-dev-id');
        const pointId = cb.getAttribute('data-point-id');
        const tagName = cb.getAttribute('data-tag-name');
        if (cb.checked) {
          const q = getDynamicQuotaNumbers();
          if (q.capReached) {
            cb.checked = false;
            return;
          }
          st.draftMap.set(key, { deviceId, pointId, tagName });
        } else {
          st.draftMap.delete(key);
        }
        render();
      });
    });

    overlay.querySelectorAll('.p5-custom-remove-cb').forEach((cb) => {
      cb.addEventListener('change', () => {
        const key = cb.getAttribute('data-sel-key');
        if (!cb.checked && key) st.draftMap.delete(key);
        render();
      });
    });
  }

  function render() {
    const q = getDynamicQuotaNumbers();
    const bannerHtml = st.banner
      ? `<div class="p5-banner ${escHtml(st.banner.tone || '')}">${escHtml(st.banner.text)}</div>`
      : '';
    const tamperBanner = st.catalog?.tamperDetected
      ? `<div class="p5-banner crit"><strong>TAMPER GUARD ACTIVE:</strong> ${escHtml((st.catalog.reasons || []).join(' ; '))}</div>`
      : '';

    let stepHtml = '';
    if (st.step === 'unlock') {
      stepHtml = renderUnlockStep(q);
    } else if (st.step === 'select') {
      stepHtml = renderSelectStep(q);
    } else {
      stepHtml = renderFeatureBuilderStep(q);
    }

    overlay.innerHTML = `
      <div class="p5-card">
        <div class="p5-hdr">
          <div>
            <div class="p5-hdr-title">Unlock Tag Limit · Multi-Device Selection &amp; Standalone Feature Builder</div>
            <div class="p5-hdr-sub">Offline Triple-Hybrid PQC Quota Verification · Append-Only Committed Tags · Zero-Restart Live Hot-Reload</div>
          </div>
          <button type="button" class="p5-close" id="p5CloseBtn" aria-label="Close">✕ Close</button>
        </div>

        <div class="p5-steps" role="tablist">
          <button type="button" class="p5-step-btn ${st.step === 'unlock' ? 'active' : ''}" data-step="unlock">1. Unlock Tag Limit (PQC Key)</button>
          <button type="button" class="p5-step-btn ${st.step === 'select' ? 'active' : ''}" data-step="select">2. Multi-Device Tag Selection (${q.draft > 0 ? `+${q.draft} draft` : `${q.remaining} avail`})</button>
          <button type="button" class="p5-step-btn ${st.step === 'feature-builder' ? 'active' : ''}" data-step="feature-builder">3. Continue to Feature Builder</button>
        </div>

        <div class="p5-quota-bar">
          <div class="p5-kpi-row">
            <span class="p5-pill">VERIFIED QUOTA: ${q.quota} TAGS</span>
            <span class="p5-pill">COMMITTED: ${q.committed}</span>
            <span class="p5-pill ${q.draft > 0 ? 'warn' : ''}">DRAFT: +${q.draft}</span>
            <span class="p5-pill ${q.capReached ? 'warn' : 'ok'}">PROJECTED: ${q.projected} / ${q.quota} (REMAINING: ${q.remaining})</span>
          </div>
          <div class="p5-kpi-row">
            <span class="p5-pill ok">OFFLINE PQC ENFORCER</span>
            ${st.licStatus?.redundancyPair?.configured
              ? `<span class="p5-pill ${st.licStatus.redundancyPair.status === 'PAIR_VERIFIED' ? 'ok' : 'warn'}">HA PAIR: ${escHtml(st.licStatus.redundancyPair.status)}</span>`
              : ''}
          </div>
        </div>

        <div class="p5-body">
          ${tamperBanner}
          ${bannerHtml}
          ${stepHtml}
        </div>

        <div class="p5-footer">
          <span style="font-size:10.5px;color:#46576c;">All tag quotas are enforced dynamically from compiled native Rust <code>license-vault.sqlite</code> + DPAPI-HMAC <code>ngx_committed_tags</code>.</span>
          <div style="display:flex;gap:8px;">
            <button type="button" class="p5-btn" id="p5RefreshBtn" ${st.busy ? 'disabled' : ''}>Refresh</button>
            <button type="button" class="p5-btn" id="p5DoneBtn">Close</button>
          </div>
        </div>
      </div>
    `;

    wireEvents();
  }

  function renderUnlockStep(q) {
    const unlocks = Array.isArray(st.licStatus?.appliedTagUnlocks) ? st.licStatus.appliedTagUnlocks : [];
    const historyRows = unlocks.length
      ? unlocks
          .slice()
          .reverse()
          .map(
            (u) => `
          <tr>
            <td style="font-family:Consolas,monospace;font-weight:700;">${escHtml(u.grantId)}</td>
            <td>#${escHtml(u.unlockSeq)}</td>
            <td style="font-family:Consolas,monospace;">${escHtml(u.previousTagLimit)} → <strong>${escHtml(u.newTagLimit)}</strong> (+${escHtml(u.deltaTags)})</td>
            <td>${escHtml(u.scope)}</td>
            <td>${escHtml(u.appliedBy)}</td>
            <td style="font-family:Consolas,monospace;">${escHtml(u.appliedAt ? new Date(u.appliedAt).toLocaleString() : '')}</td>
          </tr>`
          )
          .join('')
      : `<tr><td colspan="6" style="color:#596678;text-align:center;padding:10px;">No +N Tag Limit Unlock keys applied yet on this runtime.</td></tr>`;

    return `
      <div class="p5-box">
        <div class="p5-box-title">
          <span>Apply Offline Hybrid-PQC Signed Tag Limit Unlock Key (+N Dynamic Quota)</span>
          <span style="font-size:10.5px;font-weight:500;color:#4a5c72;">Admin / Engineer Only · One-Time Replay Guard · Auto-Syncs to Standby</span>
        </div>
        <div style="margin-bottom:8px;">
          <label style="display:block;font-weight:600;margin-bottom:4px;">Upload Signed Unlock File (<code>.ngxtagunlock</code> / <code>.json</code> / <code>.txt</code>)</label>
          <input type="file" id="p5UnlockFile" accept=".ngxtagunlock,.json,.txt" class="p5-input" style="padding:4px;" />
        </div>
        <div style="margin-bottom:8px;">
          <label style="display:block;font-weight:600;margin-bottom:4px;">Offline Hybrid-PQC Quota Token (<code>NGX-PQC-QUOTA-V2....</code>)</label>
          <textarea id="p5UnlockToken" class="p5-textarea" placeholder="Paste NGX-PQC-QUOTA-V2.<checksum>.<payload> token generated from Mother System Unlock Tag Limit..."></textarea>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <button type="button" class="p5-btn primary" id="p5ApplyUnlockBtn" ${st.busy ? 'disabled' : ''}>
            Verify &amp; Apply Offline Tag Limit Unlock
          </button>
          ${q.remaining > 0
            ? `<button type="button" class="p5-btn success" id="p5GoSelectBtn">Proceed to Multi-Device Tag Selection (${q.remaining} slot${q.remaining === 1 ? '' : 's'} available) →</button>`
            : ''}
        </div>
      </div>

      <div class="p5-box">
        <div class="p5-box-title">
          <span>Applied Tag Limit Unlock History</span>
          <span class="p5-pill">${unlocks.length} APPLIED</span>
        </div>
        <div class="p5-table-wrap">
          <table class="p5-table">
            <thead>
              <tr><th>Grant ID</th><th>Seq</th><th>Dynamic Quota Change</th><th>Scope</th><th>Applied By</th><th>Applied At</th></tr>
            </thead>
            <tbody>${historyRows}</tbody>
          </table>
        </div>
      </div>
    `;
  }

  function renderSelectStep(q) {
    const devices = Array.isArray(st.catalog?.devices) ? st.catalog.devices : [];
    const activeDev = devices.find((d) => d.deviceId === st.activeDeviceId) || devices[0] || null;
    if (activeDev && st.activeDeviceId !== activeDev.deviceId) st.activeDeviceId = activeDev.deviceId;

    const perDeviceDraftCounts = {};
    for (const item of st.draftMap.values()) {
      perDeviceDraftCounts[item.deviceId] = (perDeviceDraftCounts[item.deviceId] || 0) + 1;
    }

    const devTabsHtml = devices
      .map((d) => {
        const dDraft = perDeviceDraftCounts[d.deviceId] || 0;
        const activeCls = activeDev && d.deviceId === activeDev.deviceId ? ' active' : '';
        return `<button type="button" class="p5-dev-tab${activeCls}" data-dev-id="${escHtml(d.deviceId)}">
          ${escHtml(d.deviceName)} (${d.committedCount} committed${dDraft > 0 ? ` · +${dDraft} draft` : ''})
        </button>`;
      })
      .join('');

    const rowsHtml = buildDeviceTableRowsHtml(activeDev, q);

    const draftBreakdown = devices
      .filter((d) => (perDeviceDraftCounts[d.deviceId] || 0) > 0)
      .map((d) => `${d.deviceName}: +${perDeviceDraftCounts[d.deviceId]}`)
      .join(' · ');

    const activeProto = String(activeDev?.protocol || '').toLowerCase();
    const isModbus = activeProto.startsWith('modbus');
    const isOpcUa = activeProto === 'opc-ua' || activeProto === 'opc-ua-native';
    const isMqtt = activeProto === 'mqtt';
    const isTcpJson = activeProto === 'tcp-json';

    let manualAddrFields = '';
    if (isModbus) {
      manualAddrFields = `
        <select id="p5ManualArea" class="p5-select" ${q.capReached ? 'disabled' : ''}>
          <option value="holding">holding</option>
          <option value="input">input</option>
          <option value="coil">coil</option>
          <option value="discrete">discrete</option>
        </select>
        <input type="number" id="p5ManualAddr" class="p5-input" placeholder="Addr (0..65535)" min="0" max="65535" step="1" ${q.capReached ? 'disabled' : ''} />`;
    } else if (isOpcUa) {
      manualAddrFields = `<input type="text" id="p5ManualNodeId" class="p5-input" style="grid-column:span 2;" placeholder="OPC UA nodeId (e.g. ns=2;s=Tag1)" ${q.capReached ? 'disabled' : ''} />`;
    } else if (isMqtt) {
      manualAddrFields = `
        <input type="text" id="p5ManualTopic" class="p5-input" placeholder="Exact MQTT topic" ${q.capReached ? 'disabled' : ''} />
        <input type="text" id="p5ManualPath" class="p5-input" placeholder="JSON path (optional)" ${q.capReached ? 'disabled' : ''} />`;
    } else if (isTcpJson) {
      manualAddrFields = `<input type="text" id="p5ManualPath" class="p5-input" style="grid-column:span 2;" placeholder="JSON value path" ${q.capReached ? 'disabled' : ''} />`;
    } else {
      manualAddrFields = `
        <input type="text" id="p5ManualArea" class="p5-input" placeholder="area / nodeId" value="" ${q.capReached ? 'disabled' : ''} />
        <input type="number" id="p5ManualAddr" class="p5-input" placeholder="Addr" min="0" max="65535" step="1" ${q.capReached ? 'disabled' : ''} />`;
    }

    return `
      <div class="p5-box">
        <div class="p5-box-title">
          <span>Select New Tags Across Multiple Devices (Append-Only up to Dynamic Quota: ${q.quota})</span>
          <span class="p5-pill ${q.capReached ? 'warn' : 'ok'}">${q.committed} + ${q.draft} = ${q.projected} / ${q.quota}</span>
        </div>

        <div class="p5-dev-tabs">${devTabsHtml || '<span style="color:#596678;">No devices configured.</span>'}</div>

        <div style="display:flex;gap:8px;margin-bottom:8px;align-items:center;flex-wrap:wrap;">
          <input type="text" id="p5SearchInput" class="p5-input" style="max-width:320px;" placeholder="Filter tags / registers..." value="${escHtml(st.searchQuery)}" />
          ${draftBreakdown ? `<span style="font-size:11px;font-weight:600;color:#1d4a7a;">Multi-Device Draft Split: ${escHtml(draftBreakdown)}</span>` : '<span style="font-size:11px;color:#596678;">Check points across one or more devices to build your draft selection.</span>'}
        </div>

        <div class="p5-table-wrap">
          <table class="p5-table">
            <thead>
              <tr><th style="width:34px;">Sel</th><th>Tag Name</th><th>Type</th><th>Register / Address</th><th>Unit</th><th>Status</th></tr>
            </thead>
            <tbody id="p5SelectTbody">${rowsHtml}</tbody>
          </table>
        </div>

        ${activeDev ? `
        <div style="margin-top:10px;padding-top:8px;border-top:1px dashed #b5c0cf;">
          <div style="font-size:11px;font-weight:700;color:#2c3d52;margin-bottom:5px;">Add Custom Register Tag to ${escHtml(activeDev.deviceName)} (${escHtml(activeDev.protocol || 'device')})</div>
          <div style="display:grid;grid-template-columns:1.8fr 1fr 1fr 0.9fr 0.9fr 0.8fr auto;gap:6px;align-items:center;">
            <input type="text" id="p5ManualTag" class="p5-input" placeholder="e.g. DEV.NewTag" ${q.capReached ? 'disabled' : ''} />
            ${manualAddrFields}
            <select id="p5ManualType" class="p5-select" ${q.capReached ? 'disabled' : ''}>
              <option value="uint16">uint16</option>
              <option value="int16">int16</option>
              <option value="uint32">uint32</option>
              <option value="float32">float32</option>
              <option value="boolean">boolean</option>
            </select>
            <select id="p5ManualAccess" class="p5-select" ${q.capReached ? 'disabled' : ''}>
              <option value="read">read</option>
              <option value="read-write">read-write</option>
            </select>
            <input type="text" id="p5ManualUnit" class="p5-input" placeholder="Unit" ${q.capReached ? 'disabled' : ''} />
            <button type="button" class="p5-btn" id="p5AddManualBtn" ${q.capReached ? 'disabled' : ''}>+ Stage</button>
          </div>
        </div>` : ''}
      </div>

      <div class="p5-box" style="background:#fffdf7;border-color:#c99438;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
          <label style="display:flex;align-items:center;gap:7px;font-size:11.5px;font-weight:600;color:#5c3a04;cursor:pointer;">
            <input type="checkbox" id="p5ConfirmCommitCb" ${st.confirmPermanentCommit ? 'checked' : ''} />
            <span>I confirm this permanent commit: committed tags are append-only and cannot be unselected, deleted, or register-swapped.</span>
          </label>
          <div style="display:flex;gap:8px;align-items:center;">
            <button type="button" class="p5-btn primary" id="p5CommitBtn" ${st.busy || st.draftMap.size === 0 || !st.confirmPermanentCommit ? 'disabled' : ''}>
              Commit ${st.draftMap.size} Tag${st.draftMap.size === 1 ? '' : 's'} Live (Zero Restart)
            </button>
            ${st.lastCommitResult ? `<button type="button" class="p5-btn success" id="p5ContinueFbBtn">Continue to Feature Builder →</button>` : ''}
          </div>
        </div>
      </div>
    `;
  }

  function renderFeatureBuilderStep() {
    const fb = st.fbState;
    if (!fb) {
      return `<div class="p5-banner warn">Loading Standalone Feature Builder state...</div>`;
    }
    const builtIn = (Array.isArray(fb.builtInModules) ? fb.builtInModules : []).filter(
      (m) => m.supportsTagAssignment !== false
    );
    const newTags = Array.isArray(fb.newlyCommittedTags) ? fb.newlyCommittedTags : [];
    const allTags = Array.isArray(fb.committedTags) ? fb.committedTags : [];
    const lockedMap = fb.lockedAssignments || {};

    const cardsHtml = builtIn
      .map((mod) => {
        const lockedTags = Array.isArray(lockedMap[mod.id]) ? lockedMap[mod.id] : [];
        const addSet = st.fbAddByFeature.get(mod.id) || new Set();
        const tagCheckboxes = newTags.length
          ? newTags
              .map((t) => {
                const isAlreadyLocked = lockedTags.includes(t.tag);
                const checked = isAlreadyLocked || addSet.has(t.tag);
                return `
                <label style="display:flex;align-items:center;gap:5px;font-size:11px;margin-top:4px;font-family:Consolas,monospace;">
                  <input type="checkbox" class="p5-fb-tag-cb" data-fid="${escHtml(mod.id)}" data-tag="${escHtml(t.tag)}" ${checked ? 'checked' : ''} ${isAlreadyLocked ? 'disabled' : ''} />
                  <span>${escHtml(t.tag)}</span>
                  ${isAlreadyLocked ? '<span style="font-size:9.5px;color:#596678;">(LOCKED)</span>' : '<span style="font-size:9.5px;color:#155c2d;">(NEW)</span>'}
                </label>`;
              })
              .join('')
          : `<div style="font-size:10.5px;color:#596678;margin-top:4px;">All ${lockedTags.length} existing committed tag(s) active &amp; locked.</div>`;

        return `
        <div class="p5-fb-card">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
            <strong style="font-size:11.5px;color:#1d314a;">${escHtml(mod.name || mod.id)}</strong>
            <span class="p5-pill ok" style="font-size:9.5px;padding:1px 5px;">BUILT-IN</span>
          </div>
          <div style="font-size:10px;color:#596678;margin-top:2px;">Existing locked: ${lockedTags.length} tag(s)</div>
          <div style="margin-top:5px;max-height:130px;overflow-y:auto;">${tagCheckboxes}</div>
        </div>`;
      })
      .join('');

    const hasAlarms = (fb.builtInModuleIds || []).includes('alarms');
    const alarmChoices = newTags.length ? newTags : allTags;
    const selectedAlmTagObj =
      alarmChoices.find((t) => t.tag === st.fbSelectedAlarmTag) || alarmChoices[0] || null;
    if (selectedAlmTagObj && st.fbSelectedAlarmTag !== selectedAlmTagObj.tag) {
      st.fbSelectedAlarmTag = selectedAlmTagObj.tag;
    }
    const isBoolAlm = isBooleanTagType(selectedAlmTagObj?.dataType);

    const almOpOptions = isBoolAlm
      ? '<option value="==">==</option><option value="!=">!=</option>'
      : '<option value=">">&gt;</option><option value=">=">&gt;=</option><option value="<">&lt;</option><option value="<=">&lt;=</option><option value="==">==</option><option value="!=">!=</option>';

    const almThreshControl = isBoolAlm
      ? '<select id="p5AlmThresh" class="p5-select"><option value="true">true</option><option value="false">false</option></select>'
      : '<input type="number" id="p5AlmThresh" class="p5-input" placeholder="Threshold" step="any" />';

    const queuedChips = st.fbNewAlarmRules.length
      ? `<div style="margin-top:6px;">${st.fbNewAlarmRules
          .map(
            (r, idx) =>
              `<span class="p5-alm-chip">${escHtml(r.tag)} ${escHtml(r.operator)} ${escHtml(r.threshold)} (${escHtml(r.priority)}) <button type="button" class="p5-alm-rm" data-alm-idx="${idx}" title="Remove queued rule">×</button></span>`
          )
          .join('')}</div>`
      : '';

    const alarmSection = hasAlarms
      ? `
      <div class="p5-box">
        <div class="p5-box-title">
          <span>Add Optional ISA-18.2 Alarm Rules for Newly Committed Tags</span>
          <span style="font-size:10.5px;color:#596678;">Existing ${(fb.lockedAlarmRules || []).length} rule(s) remain permanently locked</span>
        </div>
        <div style="display:grid;grid-template-columns:2fr 1fr 1fr 1fr auto;gap:6px;align-items:center;margin-bottom:4px;">
          <select id="p5AlmTag" class="p5-select">
            ${alarmChoices.map((t) => `<option value="${escHtml(t.tag)}" ${t.tag === st.fbSelectedAlarmTag ? 'selected' : ''}>${escHtml(t.tag)} (${escHtml(t.dataType)})</option>`).join('')}
          </select>
          <select id="p5AlmOp" class="p5-select">${almOpOptions}</select>
          ${almThreshControl}
          <select id="p5AlmPrio" class="p5-select">
            <option value="HIGH">HIGH</option><option value="CRITICAL">CRITICAL</option><option value="MEDIUM">MEDIUM</option><option value="LOW">LOW</option>
          </select>
          <button type="button" class="p5-btn" id="p5AddAlarmBtn">+ Queue Rule</button>
        </div>
        ${queuedChips}
      </div>`
      : '';

    return `
      <div class="p5-box">
        <div class="p5-box-title">
          <span>Standalone Feature Builder — Built-In Runtime Modules Only</span>
          <span style="font-size:10.5px;color:#4a5c72;">Existing assignments locked · New tags go live with zero restart</span>
        </div>
        <div class="p5-fb-grid">${cardsHtml}</div>
      </div>
      ${alarmSection}
      <div style="display:flex;justify-content:flex-end;gap:8px;">
        <button type="button" class="p5-btn success" id="p5ApplyFbBtn" ${st.busy ? 'disabled' : ''}>
          Apply Feature Assignments Live (Zero Restart)
        </button>
      </div>
    `;
  }

  function wireEvents() {
    overlay.querySelector('#p5CloseBtn')?.addEventListener('click', closeModal);
    overlay.querySelector('#p5DoneBtn')?.addEventListener('click', closeModal);
    overlay.querySelector('#p5RefreshBtn')?.addEventListener('click', async () => {
      st.busy = true;
      render();
      try {
        await refreshAllData();
      } finally {
        st.busy = false;
        render();
      }
    });

    overlay.querySelectorAll('.p5-step-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        st.step = btn.getAttribute('data-step') || 'unlock';
        st.banner = null;
        render();
      });
    });

    // Step 1 events
    const fileEl = overlay.querySelector('#p5UnlockFile');
    const tokEl = overlay.querySelector('#p5UnlockToken');
    fileEl?.addEventListener('change', async () => {
      const f = fileEl.files?.[0];
      if (!f) return;
      if (f.size > 128 * 1024) {
        st.banner = { tone: 'crit', text: 'Unlock file exceeds 128KB maximum size.' };
        render();
        return;
      }
      try {
        const txt = await f.text();
        if (tokEl) tokEl.value = txt.trim();
      } catch {
        st.banner = { tone: 'crit', text: 'Failed to read selected unlock file.' };
        render();
      }
    });

    overlay.querySelector('#p5ApplyUnlockBtn')?.addEventListener('click', async () => {
      const rawTok = String(overlay.querySelector('#p5UnlockToken')?.value || '').trim();
      if (!rawTok) {
        st.banner = { tone: 'crit', text: 'Upload a .ngxtagunlock file or paste a signed NGX-PQC-QUOTA-V2 token first.' };
        render();
        return;
      }
      st.busy = true;
      st.banner = { tone: '', text: 'Verifying Triple-Hybrid PQC signature offline in compiled native Rust vault...' };
      render();
      try {
        const res = await apiPost('/api/runtime-license/unlock-tag-limit', { offlineQuotaToken: rawTok });
        if (!res.ok) {
          const extra = res.data?.code === 'ALREADY_USED' && res.data?.appliedBy
            ? ` (applied by ${res.data.appliedBy} at ${res.data.appliedAt || 'unknown'})`
            : '';
          st.banner = { tone: 'crit', text: `[${res.data?.code || `HTTP ${res.status}`}] ${res.data?.error || 'Unlock failed.'}${extra}` };
          return;
        }
        const r = res.data.receipt;
        await refreshAllData();
        st.banner = {
          tone: 'ok',
          text: `Tag Limit Unlocked Live: ${r.previousTagLimit} → ${r.newTagLimit} (+${r.deltaTags} tags, grant ${r.grantId}). Zero restart.`,
        };
        showToast?.(`Tag limit upgraded: ${r.previousTagLimit} → ${r.newTagLimit} (+${r.deltaTags})`, 4500);
      } finally {
        st.busy = false;
        render();
      }
    });

    overlay.querySelector('#p5GoSelectBtn')?.addEventListener('click', () => {
      st.step = 'select';
      st.banner = null;
      render();
    });

    // Step 2 events
    overlay.querySelectorAll('.p5-dev-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        st.activeDeviceId = btn.getAttribute('data-dev-id') || '';
        render();
      });
    });

    // In-place tbody update on search input so focus and manual entry fields are NEVER wiped!
    const searchInput = overlay.querySelector('#p5SearchInput');
    searchInput?.addEventListener('input', () => {
      st.searchQuery = searchInput.value;
      const devices = Array.isArray(st.catalog?.devices) ? st.catalog.devices : [];
      const activeDev = devices.find((d) => d.deviceId === st.activeDeviceId) || devices[0] || null;
      const tbody = overlay.querySelector('#p5SelectTbody');
      if (tbody) {
        tbody.innerHTML = buildDeviceTableRowsHtml(activeDev, getDynamicQuotaNumbers());
        wireSelectTableCheckboxes();
      }
    });

    wireSelectTableCheckboxes();

    overlay.querySelector('#p5AddManualBtn')?.addEventListener('click', () => {
      const q = getDynamicQuotaNumbers();
      if (q.capReached) return;
      const devices = Array.isArray(st.catalog?.devices) ? st.catalog.devices : [];
      const activeDev = devices.find((d) => d.deviceId === st.activeDeviceId) || null;
      if (!activeDev) return;

      const tagName = String(overlay.querySelector('#p5ManualTag')?.value || '').trim();
      const type = String(overlay.querySelector('#p5ManualType')?.value || 'uint16').trim();
      const access = String(overlay.querySelector('#p5ManualAccess')?.value || 'read').trim();
      const unit = String(overlay.querySelector('#p5ManualUnit')?.value || '').trim();

      if (!tagName) {
        st.banner = { tone: 'crit', text: 'Enter a valid tag name.' };
        render();
        return;
      }

      // Check duplicate tag name against all committed tags and current draft selections
      const alreadyCommitted = devices.some((d) => (d.committedTags || []).some((t) => t.tagName === tagName));
      const alreadyDrafted = [...st.draftMap.values()].some((v) => v.tagName === tagName);
      if (alreadyCommitted || alreadyDrafted) {
        st.banner = { tone: 'crit', text: `Tag "${tagName}" already exists in committed or draft tags.` };
        render();
        return;
      }

      const proto = String(activeDev.protocol || '').toLowerCase();
      const mapping = {
        tag: tagName,
        type,
        scale: 1,
        offset: 0,
        access,
        ...(unit ? { unit } : {}),
      };
      let displayAddress = '';

      if (proto.startsWith('modbus')) {
        const area = String(overlay.querySelector('#p5ManualArea')?.value || 'holding').trim().toLowerCase();
        const addrRaw = overlay.querySelector('#p5ManualAddr')?.value;
        const addrNum = Number(addrRaw);
        if (addrRaw === '' || !Number.isInteger(addrNum) || addrNum < 0 || addrNum > 65535) {
          st.banner = { tone: 'crit', text: 'Enter a valid Modbus integer register address (0..65535).' };
          render();
          return;
        }
        if ((area === 'coil' || area === 'discrete') && type !== 'boolean') {
          st.banner = { tone: 'crit', text: `Modbus ${area} registers require boolean data type.` };
          render();
          return;
        }
        if ((access === 'write' || access === 'read-write') && (area === 'input' || area === 'discrete')) {
          st.banner = { tone: 'crit', text: `Modbus ${area} registers are read-only.` };
          render();
          return;
        }
        mapping.area = area;
        mapping.address = addrNum;
        mapping.byteOrder = 'ABCD';
        displayAddress = `${area}:${addrNum}`;
      } else if (proto === 'opc-ua' || proto === 'opc-ua-native') {
        const nodeId = String(overlay.querySelector('#p5ManualNodeId')?.value || '').trim();
        if (!nodeId) {
          st.banner = { tone: 'crit', text: 'Enter a valid OPC UA nodeId.' };
          render();
          return;
        }
        mapping.nodeId = nodeId;
        displayAddress = nodeId;
      } else if (proto === 'mqtt') {
        const topic = String(overlay.querySelector('#p5ManualTopic')?.value || '').trim();
        const pathVal = String(overlay.querySelector('#p5ManualPath')?.value || '').trim();
        if (!topic || /[+#]/.test(topic)) {
          st.banner = { tone: 'crit', text: 'Enter an exact non-wildcard MQTT topic.' };
          render();
          return;
        }
        mapping.topic = topic;
        if (pathVal) mapping.path = pathVal;
        displayAddress = pathVal ? `${topic} (${pathVal})` : topic;
      } else if (proto === 'tcp-json') {
        const pathVal = String(overlay.querySelector('#p5ManualPath')?.value || '').trim();
        if (!pathVal) {
          st.banner = { tone: 'crit', text: 'Enter a JSON value path.' };
          render();
          return;
        }
        mapping.path = pathVal;
        displayAddress = pathVal;
      } else {
        const area = String(overlay.querySelector('#p5ManualArea')?.value || '').trim();
        const addrRaw = overlay.querySelector('#p5ManualAddr')?.value;
        if (addrRaw !== '' && addrRaw !== undefined) {
          const addrNum = Number(addrRaw);
          if (!Number.isInteger(addrNum) || addrNum < 0 || addrNum > 65535) {
            st.banner = { tone: 'crit', text: 'Address must be a non-negative integer (0..65535).' };
            render();
            return;
          }
          mapping.address = addrNum;
        }
        if (area) mapping.area = area;
        displayAddress = `${area || 'addr'}:${addrRaw || ''}`;
      }

      const key = `${st.activeDeviceId}::custom::${tagName}`;
      st.draftMap.set(key, {
        deviceId: st.activeDeviceId,
        pointId: null,
        tagName,
        displayAddress,
        mapping,
      });
      st.banner = null;
      render();
    });

    overlay.querySelector('#p5ConfirmCommitCb')?.addEventListener('change', (e) => {
      st.confirmPermanentCommit = Boolean(e.target.checked);
      render();
    });

    overlay.querySelector('#p5CommitBtn')?.addEventListener('click', async () => {
      if (st.draftMap.size === 0 || !st.confirmPermanentCommit) return;
      st.busy = true;
      st.banner = { tone: '', text: 'Committing tags permanently (append-only) & hot-reloading PLC sessions...' };
      render();
      try {
        const selections = [...st.draftMap.values()].map((item) => ({
          deviceId: item.deviceId,
          ...(item.pointId ? { pointId: item.pointId } : {}),
          ...(item.tagName ? { tagName: item.tagName } : {}),
          ...(item.mapping ? { mapping: item.mapping } : {}),
        }));
        const res = await apiPost('/api/runtime-license/tag-quota/commit', {
          selections,
          confirmPermanentCommit: true,
        });
        if (!res.ok) {
          st.banner = { tone: 'crit', text: `[${res.data?.code || `HTTP ${res.status}`}] ${res.data?.error || 'Tag commit failed.'}` };
          return;
        }
        st.lastCommitResult = res.data;
        st.draftMap.clear();
        st.confirmPermanentCommit = false;
        await refreshAllData();
        // Pre-select newly committed tags strictly for tag-target built-in features in Step 3
        const targetIds = st.fbState?.tagTargetModuleIds || [];
        for (const fid of targetIds) {
          const set = st.fbAddByFeature.get(fid) || new Set();
          for (const t of res.data.committedTags || []) {
            set.add(t.tag);
          }
          st.fbAddByFeature.set(fid, set);
        }
        st.banner = {
          tone: 'ok',
          text: `Committed ${res.data.addedCount} tag(s) permanently (${res.data.committedCount}/${res.data.verifiedTagQuota}) with ZERO restart! Click "Continue to Feature Builder" to assign features.`,
        };
        showToast?.(`Committed ${res.data.addedCount} new tag(s) live (zero restart).`, 4500);
        onCommitted?.(res.data);
      } finally {
        st.busy = false;
        render();
      }
    });

    overlay.querySelector('#p5ContinueFbBtn')?.addEventListener('click', () => {
      st.step = 'feature-builder';
      st.banner = null;
      render();
    });

    // Step 3 events
    overlay.querySelectorAll('.p5-fb-tag-cb').forEach((cb) => {
      cb.addEventListener('change', () => {
        const fid = cb.getAttribute('data-fid');
        const tag = cb.getAttribute('data-tag');
        if (!fid || !tag) return;
        let set = st.fbAddByFeature.get(fid);
        if (!set) {
          set = new Set();
          st.fbAddByFeature.set(fid, set);
        }
        if (cb.checked) set.add(tag);
        else set.delete(tag);
      });
    });

    overlay.querySelector('#p5AlmTag')?.addEventListener('change', (e) => {
      st.fbSelectedAlarmTag = String(e.target.value || '').trim();
      render();
    });

    overlay.querySelectorAll('.p5-alm-rm').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-alm-idx'));
        if (Number.isInteger(idx) && idx >= 0 && idx < st.fbNewAlarmRules.length) {
          st.fbNewAlarmRules.splice(idx, 1);
          render();
        }
      });
    });

    overlay.querySelector('#p5AddAlarmBtn')?.addEventListener('click', () => {
      const tag = String(overlay.querySelector('#p5AlmTag')?.value || '').trim();
      const operator = String(overlay.querySelector('#p5AlmOp')?.value || '>').trim();
      const threshVal = overlay.querySelector('#p5AlmThresh')?.value;
      const priority = String(overlay.querySelector('#p5AlmPrio')?.value || 'HIGH').trim();
      const allTags = st.fbState?.committedTags || [];
      const tagObj = allTags.find((t) => t.tag === tag) || null;
      const isBool = isBooleanTagType(tagObj?.dataType);

      if (!tag) {
        st.banner = { tone: 'crit', text: 'Select a committed tag for the alarm rule.' };
        render();
        return;
      }
      let parsedThreshold;
      if (isBool) {
        parsedThreshold = String(threshVal).toLowerCase() === 'true';
      } else {
        if (threshVal === '' || !Number.isFinite(Number(threshVal))) {
          st.banner = { tone: 'crit', text: 'Enter a finite numeric threshold for the alarm rule.' };
          render();
          return;
        }
        parsedThreshold = Number(threshVal);
      }

      st.fbNewAlarmRules.push({
        tag,
        operator,
        threshold: parsedThreshold,
        priority,
        enabled: true,
      });
      st.banner = null;
      render();
    });

    overlay.querySelector('#p5ApplyFbBtn')?.addEventListener('click', async () => {
      st.busy = true;
      st.banner = { tone: '', text: 'Applying additive feature assignments live across built-in SCADA modules...' };
      render();
      try {
        const lockedMap = st.fbState?.lockedAssignments || {};
        const allowedTargets = new Set(st.fbState?.tagTargetModuleIds || []);
        const featureTags = {};
        const histAdd = [];
        const trendAdd = [];

        for (const [fid, addSet] of st.fbAddByFeature.entries()) {
          if (!allowedTargets.has(fid)) continue;
          const merged = [...new Set([...(lockedMap[fid] || []), ...addSet])];
          if (merged.length > 0) featureTags[fid] = merged;
          if (fid === 'historian') histAdd.push(...addSet);
          if (fid === 'trends') trendAdd.push(...addSet);
        }

        const payload = {
          featureTags,
          ...(histAdd.length > 0 && st.fbState?.builtInModuleIds?.includes('historian') ? { historian: { addTags: histAdd } } : {}),
          ...(trendAdd.length > 0 && st.fbState?.builtInModuleIds?.includes('trends') ? { trends: { addTags: trendAdd } } : {}),
          ...(st.fbNewAlarmRules.length > 0 ? { alarmsToAdd: st.fbNewAlarmRules } : {}),
        };

        const res = await apiPost('/api/runtime-license/feature-builder/apply', payload);
        if (!res.ok) {
          st.banner = { tone: 'crit', text: `[${res.data?.code || `HTTP ${res.status}`}] ${res.data?.error || 'Feature Builder apply failed.'}` };
          return;
        }
        st.fbNewAlarmRules = [];
        st.fbAddByFeature.clear();
        await refreshAllData();
        st.banner = {
          tone: 'ok',
          text: `Standalone Feature Builder applied live across ${(res.data.builtInModuleIds || []).length} built-in module(s) with ZERO restart!`,
        };
        showToast?.('Feature Builder assignments active live across all modules (zero restart).', 4500);
        onFeatureBuilderApplied?.(res.data);
      } finally {
        st.busy = false;
        render();
      }
    });
  }

  st.busy = true;
  render();
  try {
    await refreshAllData();
  } finally {
    st.busy = false;
    render();
  }
}
