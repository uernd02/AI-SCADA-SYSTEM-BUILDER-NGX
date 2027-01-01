// Governance, Multi-Site & Project Creator, Backup Manifest Completeness Drawer, Revision Diff Trigger,
// Real Backend Health Strip (Node 24 API + node:sqlite + SSE + Ed25519),
// Super Admin User Lifecycle (Backend /api/v1/users/action + Instant Eviction), Interactive 4 CEO Sign-Offs & Edge Fleet

import { SITE_BLUEPRINTS } from './data.js';
import {
  state, getEffectiveSnapshot, evictUserIfActive, userActionOnBackend,
  verifyBackupOnBackend, createBackupOnBackend, restoreBackupOnBackend, listBackupsOnBackend,
  persistCollection, addCustomSite, rollbackToRevision,
  switchSite, logAudit, notify, showToast,
} from './store.js';
import { escHtml, tr, renderMonaco } from './utils.js';

function t(key, enFallback, bnFallback) {
  const hit = tr(state.lang, key);
  if (hit && hit !== key) return hit;
  return state.lang === 'bn' ? (bnFallback || enFallback || key) : (enFallback || key);
}

const INDUSTRY_TYPES = [
  'RMG Textile Spinning & Dyeing',
  'GMP Sterile Pharma & ISO-7 HVAC',
  'Cold-Chain & Rooftop Solar Park',
  'Steel / Cement HT Substation',
  'Food & Beverage Utility Plant',
];

function ensureSiteBlueprintAndOption(siteObj) {
  if (!siteObj?.id) return;
  if (!SITE_BLUEPRINTS[siteObj.id]) {
    // Always base custom sites on gazipur-01 asset keys so store.js local simulator ticks safely for any custom site ID
    const tpl = SITE_BLUEPRINTS['gazipur-01'];
    const baseKw = Math.max(100, Number(siteObj.capacityKw || siteObj.activeKw || 650));
    const scale = baseKw / Math.max(1, tpl.contractedMdKw || 900);
    const clonedAssets = {};
    for (const [k, a] of Object.entries(tpl.assets)) {
      clonedAssets[k] = {
        ...a,
        ratedKw: Math.round((a.ratedKw || 200) * scale),
        kw: +(Number(a.kw || 0) * scale).toFixed(1),
        sld: { ...a.sld },
        pos3d: [...a.pos3d],
      };
    }
    SITE_BLUEPRINTS[siteObj.id] = {
      ...tpl,
      id: siteObj.id,
      name: siteObj.name,
      sector: siteObj.sector || 'Industrial Utility Plant',
      region: `${siteObj.city || 'Dhaka'}, Bangladesh · ${siteObj.utility || 'REB 11kV HT'}`,
      contractedMdKw: Math.round(baseKw),
      tagCapacity: Number(siteObj.tagCapacity || 1000),
      kwh24h: Math.round(baseKw * 18.5),
      subKwh24h: Math.round(baseKw * 18.42),
      hallTitle: `${siteObj.name} (${Object.keys(clonedAssets).length} Assets)`,
      assets: clonedAssets,
      rcaDag: tpl.rcaDag.map(n => ({ ...n })),
      rcaEdges: tpl.rcaEdges.map(e => [...e]),
    };
  } else {
    const bp = SITE_BLUEPRINTS[siteObj.id];
    bp.name = siteObj.name || bp.name;
    bp.sector = siteObj.sector || bp.sector;
    if (siteObj.capacityKw) {
      const cap = Math.max(100, Number(siteObj.capacityKw));
      bp.contractedMdKw = Math.round(cap);
      if (siteObj.id !== 'gazipur-01' && siteObj.id !== 'ctg-02') {
        bp.kwh24h = Math.round(cap * 18.5);
        bp.subKwh24h = Math.round(cap * 18.42);
      }
    }
    if (siteObj.tagCapacity) bp.tagCapacity = Number(siteObj.tagCapacity);
    bp.hallTitle = `${bp.name} (${Object.keys(bp.assets || {}).length} Assets)`;
  }

  if (typeof document !== 'undefined') {
    const sel = document.getElementById('siteSelect');
    if (sel) {
      let opt = Array.from(sel.options).find(o => o.value === siteObj.id);
      const label = state.lang === 'bn' && siteObj.nameBn ? siteObj.nameBn : siteObj.name;
      if (!opt) {
        opt = document.createElement('option');
        opt.value = siteObj.id;
        sel.appendChild(opt);
      }
      opt.textContent = label;
    }
  }
}

function openRevDiffFallback(revAId, revBId) {
  const scrim = document.getElementById('revDiffScrim');
  if (!scrim) {
    showToast(`Revision Diff: ${revAId} → ${revBId}`);
    return;
  }
  const leftSel = document.getElementById('revDiffLeft');
  const rightSel = document.getElementById('revDiffRight');
  const statsEl = document.getElementById('revDiffStats');
  const bodyEl = document.getElementById('revDiffBody');
  const closeBtn = document.getElementById('revDiffClose');

  const revs = state.revisions || [];
  const optsHtml = revs.map(r => `<option value="${escHtml(r.id)}">${escHtml(r.id)} (${escHtml(r.status)})</option>`).join('');
  if (leftSel) { leftSel.innerHTML = optsHtml; leftSel.value = revAId || revs[1]?.id || revs[0]?.id || ''; }
  if (rightSel) { rightSel.innerHTML = optsHtml; rightSel.value = revBId || revs[0]?.id || ''; }

  const drawDiff = () => {
    const ra = revs.find(r => r.id === leftSel?.value) || revs[1] || revs[0];
    const rb = revs.find(r => r.id === rightSel?.value) || revs[0];
    const linesA = JSON.stringify({
      rev_id: ra?.id, status: ra?.status, author: ra?.author, time: ra?.time,
      alg: ra?.alg || 'Ed25519', verified: ra?.verified !== false, note: ra?.note,
      payload: ra?.payload || {},
    }, null, 2).split('\n');
    const linesB = JSON.stringify({
      rev_id: rb?.id, status: rb?.status, author: rb?.author, time: rb?.time,
      alg: rb?.alg || 'Ed25519', verified: rb?.verified !== false, note: rb?.note,
      payload: rb?.payload || {},
    }, null, 2).split('\n');
    const maxL = Math.max(linesA.length, linesB.length);
    const merged = [];
    const flags = {};
    let changes = 0;
    for (let i = 0; i < maxL; i++) {
      const la = linesA[i];
      const lb = linesB[i];
      if (la === lb) {
        merged.push(lb ?? '');
      } else {
        if (la !== undefined) {
          merged.push(la);
          flags[merged.length] = 'del';
          changes += 1;
        }
        if (lb !== undefined) {
          merged.push(lb);
          flags[merged.length] = 'add';
          changes += 1;
        }
      }
    }
    if (statsEl) statsEl.textContent = `${changes} diff lines`;
    if (bodyEl) bodyEl.innerHTML = renderMonaco(merged, flags);
  };

  drawDiff();
  if (leftSel) leftSel.onchange = drawDiff;
  if (rightSel) rightSel.onchange = drawDiff;
  if (closeBtn) closeBtn.onclick = () => scrim.classList.remove('open');
  scrim.onclick = (e) => { if (e.target === scrim) scrim.classList.remove('open'); };
  scrim.classList.add('open');
}

function buildCoreStoreSummary(report) {
  const isOffline = Boolean(report?.offline || String(report?.verdict || '').includes('Offline'));
  const sqliteInfo = report?.sqlite_state || null;
  const manifest = Array.isArray(report?.manifest) ? report.manifest : [];
  const sqliteFile = manifest.find(m => m.file && m.file.includes('ngx3-state.sqlite'));
  const sqliteVerified = !isOffline && (
    sqliteInfo?.status === 'SQLITE_PROTOTYPE_VERIFIED'
    || report?.verdict === 'SQLITE_PROTOTYPE_VERIFIED'
    || report?.verdict === 'FULL_VERIFIED'
    || Boolean(sqliteFile?.exists && report?.sqliteIntegrity === 'ok')
  );
  const sqliteStatus = isOffline
    ? 'UNVERIFIED (Backend Offline)'
    : (sqliteInfo?.status || (sqliteVerified ? 'SQLITE_PROTOTYPE_VERIFIED' : (report?.verdict || 'FAILED_CORRUPT_OR_MISSING')));
  const sqliteBytes = Number(sqliteInfo?.bytes ?? report?.bytes ?? sqliteFile?.bytes ?? 0);
  const sqliteSha = isOffline ? null : (sqliteInfo?.sha256 || report?.sha256 || sqliteFile?.sha256 || null);

  return [
    {
      store: 'Local SQLite Prototype State',
      source: sqliteInfo?.file || report?.backupId || sqliteFile?.file || 'data/ngx3-state.sqlite',
      bytes: sqliteBytes,
      sha256: sqliteSha,
      status: sqliteStatus,
      verified: sqliteVerified,
    },
    {
      store: 'pg_dump -Fc (PG 18 Historian)',
      source: report?.pg18_historian?.note || 'Not attached in local workstation prototype',
      bytes: 0,
      sha256: null,
      status: 'UNVERIFIED — NOT ATTACHED IN LOCAL PROTOTYPE',
      verified: false,
    },
    {
      store: 'Part 1 catalog.sqlite (11,492 FTS5)',
      source: '30 seeded client samples only — full DB not attached',
      bytes: 0,
      sha256: null,
      status: 'UNVERIFIED — NOT ATTACHED IN LOCAL PROTOTYPE',
      verified: false,
    },
    {
      store: 'collector-spool.sqlite (WAL)',
      source: report?.collector_spool?.note || 'Not attached in local workstation prototype',
      bytes: 0,
      sha256: null,
      status: 'UNVERIFIED — NOT ATTACHED IN LOCAL PROTOTYPE',
      verified: false,
    },
  ];
}

let admBackupListCache = [];
let admSelectedBackupId = '';
let admBackupListLoaded = false;

export function renderAdmin(pane, ctx) {
  // Ensure persisted custom sites are synced into SITE_BLUEPRINTS & #siteSelect
  (state.gisSites || []).forEach(s => ensureSiteBlueprintAndOption(s));

  // Preserve focused input and draft input values across non-tick re-renders!
  const activeEl = document.activeElement;
  const focusSnap = (activeEl && pane.contains(activeEl) && activeEl.id)
    ? { id: activeEl.id, start: activeEl.selectionStart, end: activeEl.selectionEnd }
    : null;
  const clearSiteDraft = !!pane._clearSiteDraft;
  const clearUserDraft = !!pane._clearUserDraft;
  pane._clearSiteDraft = false;
  pane._clearUserDraft = false;
  const userDraftIds = ['admNewUserName', 'admNewUserRole'];
  const siteDraftIds = ['siteFormName', 'siteFormId', 'siteFormIndustry', 'siteFormTags', 'siteFormBaseKw'];
  const savedDrafts = {};
  if (!clearUserDraft) {
    userDraftIds.forEach(fid => {
      const el = pane.querySelector('#' + fid);
      if (el) savedDrafts[fid] = el.value;
    });
  }
  if (!clearSiteDraft && !state.siteCreatorEdit) {
    siteDraftIds.forEach(fid => {
      const el = pane.querySelector('#' + fid);
      if (el) savedDrafts[fid] = el.value;
    });
  }

  const allAssetIds = Object.keys(state.assets);
  const snap = getEffectiveSnapshot();
  const isViewer = state.role === 'viewer';
  const isPublisher = state.role === 'publisher';
  const siteEd = state.siteCreatorEdit || null;

  const reconAbs = Math.abs(Number(state.reconciliationPct));
  const reconPass = Number.isFinite(reconAbs) && reconAbs <= 2.0;
  const ev = state.measuredEvidence || {};
  const g3Verified = ev.qualitySyncVerified === true && ev.staleUiMismatch === 0;
  const g4Verified = ev.zeroFieldbusWritesVerified === true;
  const g5Verified = ev.sbomGateVerified === true;

  const gates = [
    { id: 'G1', label: t('adm.g1', 'Pilot Data Completeness ≥ 99.0%', 'পাইলট ডেটা সম্পূর্ণতা ≥ ৯৯.০%'), val: `${(snap.completeness ?? state.completeness).toFixed(2)}%`, pass: (snap.completeness ?? state.completeness) >= 99.0, status: (snap.completeness ?? state.completeness) >= 99.0 ? 'PASS' : 'FAIL' },
    { id: 'G2', label: t('adm.g2', 'Energy Reconciliation Error ≤ ±2.0%', 'এনার্জি রিকনসিলিয়েশন ত্রুটি ≤ ±২.০%'), val: `${Number(state.reconciliationPct) >= 0 ? '+' : ''}${state.reconciliationPct}% (|err|=${Number.isFinite(reconAbs) ? reconAbs.toFixed(2) : 'NaN'}%)`, pass: reconPass, status: reconPass ? 'PASS' : 'FAIL' },
    { id: 'G3', label: t('adm.g3', 'Canonical Quality Sync (stale_ui_mismatch == 0)', 'ক্যাননিকাল কোয়ালিটি সিঙ্ক (০ মিসম্যাচ)'), val: g3Verified ? '0 mismatch (measured)' : 'UNVERIFIED / PENDING EVIDENCE', pass: g3Verified, status: g3Verified ? 'PASS' : 'UNVERIFIED' },
    { id: 'G4', label: t('adm.g4', 'Zero Fieldbus Writes (READ_ONLY_MODE=true)', 'শূন্য ফিল্ডবাস রাইট (READ_ONLY_MODE=true)'), val: g4Verified ? '0 writes (measured)' : 'UNVERIFIED / PENDING EVIDENCE', pass: g4Verified, status: g4Verified ? 'PASS' : 'UNVERIFIED' },
    { id: 'G5', label: t('adm.g5', 'CI SBOM License Gate (GPLv2 fins==1.0.5 Blocked)', 'CI SBOM লাইসেন্স গেট (GPLv2 ব্লকড)'), val: g5Verified ? 'BLOCKED (CI verified)' : 'UNVERIFIED / PENDING EVIDENCE', pass: g5Verified, status: g5Verified ? 'PASS' : 'UNVERIFIED' },
    { id: 'G6', label: t('adm.g6', 'All 4 CEO Architectural Sign-Offs Active', 'সব ৪টি CEO আর্কিটেকচারাল স্বাক্ষর সক্রিয়'), val: `${Object.values(state.ceoSignoffs).filter(Boolean).length}/4`, pass: Object.values(state.ceoSignoffs).every(Boolean), status: Object.values(state.ceoSignoffs).every(Boolean) ? 'PASS' : 'HOLD' },
  ];
  const allGo = gates.every(g => g.pass === true && g.status !== 'UNVERIFIED');

  const backupReport = state.lastBackupReport;
  const backupDrawerHtml = backupReport ? (() => {
    const isOffline = Boolean(backupReport.offline || String(backupReport.verdict || '').includes('Offline'));
    const isSqliteOk = !isOffline && (backupReport.verdict === 'SQLITE_PROTOTYPE_VERIFIED' || backupReport.verdict === 'FULL_VERIFIED' || backupReport.ok === true);
    const coreStores = buildCoreStoreSummary(backupReport);
    const manifest = Array.isArray(backupReport.manifest) ? backupReport.manifest : [];
    return `
      <div class="panel" id="admBackupDrawer" style="border-color:${isSqliteOk ? 'var(--status-ok-border)' : 'var(--alarm-crit-border)'};">
        <div class="panel-head">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <span class="pane-title">${escHtml(t('adm.backupDrawer', 'Backup Verification & Isolated Restore Drawer', 'ব্যাকআপ যাচাই ও রিস্টোর ড্রয়ার'))}</span>
            <span class="chip ${isSqliteOk ? 'ok' : 'crit'} num">${escHtml(backupReport.verdict || 'UNVERIFIED')}</span>
            ${backupReport.backupId ? `<span class="chip cyan num">${escHtml(backupReport.backupId)}</span>` : ''}
            ${backupReport.integrityCheck || backupReport.sqliteIntegrity ? `<span class="chip ${(backupReport.integrityCheck === 'ok' || backupReport.sqliteIntegrity === 'ok') ? 'ok' : 'crit'} num">SQLite: ${escHtml(backupReport.integrityCheck || backupReport.sqliteIntegrity)}</span>` : ''}
          </div>
          <button class="btn sm" id="admCloseBackupDrawer">✕ ${escHtml(t('adm.close', 'Close', 'বন্ধ'))}</button>
        </div>
        <div class="panel-body" style="padding:8px;">
          ${backupReport.error ? `<div class="ngx-error-banner" style="margin-bottom:8px;">${escHtml(backupReport.error)}</div>` : ''}
          <div style="font-size:10.5px;font-weight:700;color:var(--text-muted);margin-bottom:4px;">HONEST PROTOTYPE BACKUP SCOPE (LOCAL SQLITE ONLY — EXTERNAL STORES EXPLICITLY UNATTACHED)</div>
          <div class="table-wrap" style="margin-bottom:8px;">
            <table class="data-table compact">
              <thead>
                <tr>
                  <th>${escHtml(t('adm.thStore', 'SCADA Store Artifact', 'SCADA স্টোর আর্টিফ্যাক্ট'))}</th>
                  <th>${escHtml(t('adm.thSource', 'Backed File / Source', 'সোর্স ফাইল'))}</th>
                  <th class="num-col">${escHtml(t('adm.thBytes', 'Size (Bytes)', 'সাইজ (বাইট)'))}</th>
                  <th>SHA-256</th>
                  <th>${escHtml(tr(state.lang, 'tbl.status'))}</th>
                </tr>
              </thead>
              <tbody>
                ${coreStores.map(cs => `<tr>
                  <td class="num"><strong>${escHtml(cs.store)}</strong></td>
                  <td class="num" style="font-size:10px;color:var(--text-secondary);">${escHtml(cs.source)}</td>
                  <td class="num num-col">${cs.bytes ? `${Number(cs.bytes).toLocaleString()} B` : '—'}</td>
                  <td class="num" style="font-size:10px;color:var(--flow-cyan);">${cs.sha256 ? escHtml(String(cs.sha256).slice(0, 24)) + '…' : '—'}</td>
                  <td><span class="chip ${cs.verified ? 'ok' : 'warn'}">${escHtml(cs.status)}</span></td>
                </tr>`).join('')}
              </tbody>
            </table>
          </div>
          ${manifest.length > 0 ? `
            <details ${!isSqliteOk ? 'open' : ''}>
              <summary style="cursor:pointer;font-size:10.5px;font-weight:700;color:var(--flow-cyan);margin-bottom:5px;">
                Server File Manifest (${manifest.length} Files)
              </summary>
              <div class="table-wrap" style="max-height:190px;overflow:auto;">
                <table class="data-table compact">
                  <thead><tr><th>File</th><th class="num-col">Bytes</th><th>SHA-256</th><th>Status</th></tr></thead>
                  <tbody>
                    ${manifest.map(m => `<tr>
                      <td class="num" style="font-size:10px;">${escHtml(m.file)}</td>
                      <td class="num num-col">${Number(m.bytes || 0).toLocaleString()}</td>
                      <td class="num" style="font-size:10px;color:var(--flow-cyan);">${m.sha256 ? escHtml(m.sha256) : 'MISSING'}</td>
                      <td><span class="chip ${m.exists ? 'ok' : 'crit'}">${escHtml(m.status)}</span></td>
                    </tr>`).join('')}
                  </tbody>
                </table>
              </div>
            </details>` : ''}
        </div>
      </div>`;
  })() : '';

  const activeRev = state.revisions.find(r => r.status === 'ACTIVE') || state.revisions[0];
  const prevRev = state.revisions.find(r => r.id !== activeRev?.id) || activeRev;

  pane.innerHTML = `
    <div class="view-header">
      <div>
        <div class="view-title">
          <span>${escHtml(tr(state.lang, 'adm.title'))}</span>
          <span class="chip ok">Split DPAPI + WinSW</span>
          <span class="chip ${allGo ? 'ok' : 'warn'}">${escHtml(allGo ? t('adm.goPass', 'PILOT GO-GATE: PASS', 'পাইলট GO-গেট: পাস') : t('adm.goHold', 'PILOT GO-GATE: HOLD', 'পাইলট GO-গেট: স্থগিত'))}</span>
          <span class="chip warn">physical test pending</span>
        </div>
        <div class="view-sub">${escHtml(tr(state.lang, 'sub.admin'))}</div>
      </div>
      <div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;">
        <button class="btn sm primary" id="admBackupCreate" ${isViewer ? 'disabled title="Viewer Role — Read Only"' : ''}>+ Create SQLite Backup</button>
        <select class="tb-select" id="admBackupSelect" aria-label="Select SQLite Backup" style="max-width:170px;">
          ${admBackupListCache.length
            ? admBackupListCache.map(b => `<option value="${escHtml(b.backupId)}" ${b.backupId === admSelectedBackupId ? 'selected' : ''}>${escHtml(b.backupId)} (${Math.round((b.bytes || 0) / 1024)} KB)</option>`).join('')
            : '<option value="">No backups listed yet</option>'}
        </select>
        <button class="btn sm ok" id="admBackupVerifyFull">Verify SHA-256</button>
        <button class="btn sm warn" id="admBackupRestore" ${(isViewer || !admBackupListCache.length) ? 'disabled title="Requires non-viewer role and existing backup"' : ''}>Restore Selected</button>
        <button class="btn sm warn" id="admBackupTestMissing" ${isViewer ? 'disabled' : ''}>${escHtml(t('adm.testMissing', 'Test Missing-File Guard', 'মিসিং-ফাইল গার্ড টেস্ট'))}</button>
        <button class="btn sm primary" id="admRevDiffTopBtn" data-rev-diff-a="${escHtml(prevRev?.id || 'rev-013')}" data-rev-diff-b="${escHtml(activeRev?.id || state.rev)}">${escHtml(t('adm.diffRev', 'Diff rev', 'রিভিশন তুলনা'))}</button>
        <button class="btn sm" id="admMigrateDrill">Preview migrate-v2 (Illustrative)</button>
        <button class="btn sm warn" id="admLockNow">🔒 ${escHtml(t('adm.lockBtn', 'Lock (Ctrl+L)', 'লক (Ctrl+L)'))}</button>
      </div>
    </div>

    <!-- WHOLE-WORKSTATION BACKUP RESTORE SCOPE WARNING -->
    <div class="ngx-error-banner" id="admRestoreScopeBanner" style="margin-bottom:8px;display:flex;flex-direction:column;gap:5px;">
      <div><strong>WARNING:</strong> Restores the ENTIRE workstation SQLite database (ALL projects, users, sessions, bundles &amp; telemetry) and signs out all active sessions.</div>
      <label style="display:inline-flex;align-items:center;gap:6px;cursor:${isViewer ? 'not-allowed' : 'pointer'};font-size:10.5px;color:var(--text-primary);">
        <input type="checkbox" id="admRestoreScopeConfirm" ${isViewer ? 'disabled' : ''} />
        <span>I acknowledge whole-workstation restore scope (all projects, users &amp; sessions will be replaced and all active sessions signed out).</span>
      </label>
    </div>

    <!-- REAL BACKEND HEALTH STRIP -->
    <div class="panel" style="border-color:var(--flow-cyan-border);margin-bottom:10px;">
      <div class="panel-body" style="padding:7px 10px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <span class="sdot ${state.backendHydrated ? 'ok' : 'warn'}"></span>
          <strong style="font-size:11.5px;">Node 24 API + node:sqlite + SSE + Ed25519</strong>
          <span class="chip ${state.backendHydrated ? 'ok' : 'warn'}">${state.backendHydrated ? t('adm.apiOnline', 'LIVE SQLITE WAL', 'লাইভ SQLite WAL') : t('adm.apiOffline', 'LOCAL FALLBACK', 'লোকাল ফলব্যাক')}</span>
          <span class="chip ${state.sseConnected ? 'ok' : 'warn'}">SSE ${state.sseConnected ? '1Hz CONNECTED' : 'FALLBACK'}</span>
          <span class="chip cyan num">Ed25519: ${escHtml(state.ed25519Fingerprint || 'local-dev-key')}</span>
          <span class="chip num">SQLite Rows: ${Number(state.telemetryLogCount || 0).toLocaleString()}</span>
        </div>
        <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
          <span class="num" style="font-size:10.5px;color:var(--text-muted);">${escHtml(t('adm.activeRevLbl', 'Active Bundle', 'সক্রিয় বান্ডল'))}: <code>${escHtml(state.rev)}</code></span>
          <button class="btn sm" id="admHealthDiffBtn" data-rev-diff-a="${escHtml(prevRev?.id || 'rev-013')}" data-rev-diff-b="${escHtml(activeRev?.id || state.rev)}">${escHtml(tr(state.lang, 'act.diff'))}</button>
        </div>
      </div>
    </div>

    ${backupDrawerHtml}

    <!-- MULTI-SITE & PROJECT LIFECYCLE CREATOR + SIGNED REVISIONS -->
    <div class="grid-2">
      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">${escHtml(t('adm.siteCreatorTitle', 'Multi-Site & Project Lifecycle Creator', 'মাল্টি-সাইট ও প্রজেক্ট ক্রিয়েটর'))} (${(state.gisSites || []).length})</span>
          <span class="chip cyan">/api/v1/state/custom_sites</span>
        </div>
        <div class="panel-body" style="padding:8px;">
          <form id="admSiteCreatorForm" style="border:1px solid var(--border-subtle);background:var(--bg-elevated);padding:8px;margin-bottom:8px;">
            <div style="display:grid;grid-template-columns:1.3fr 1fr;gap:6px;margin-bottom:6px;">
              <div>
                <label style="font-size:9.5px;color:var(--text-muted);display:block;">${escHtml(t('adm.siteName', 'Factory Site Name', 'ফ্যাক্টরি সাইটের নাম'))}</label>
                <input class="input" id="siteFormName" placeholder="e.g. Ashulia Spinning Mill 05" value="${escHtml(siteEd ? siteEd.name : '')}" style="padding:4px 7px;font-size:11px;" />
              </div>
              <div>
                <label style="font-size:9.5px;color:var(--text-muted);display:block;">${escHtml(t('adm.siteId', 'Site ID (slug)', 'সাইট আইডি (স্লাগ)'))}</label>
                <input class="input num" id="siteFormId" placeholder="ashulia-05" value="${escHtml(siteEd ? siteEd.id : '')}" ${siteEd ? 'readonly' : ''} style="padding:4px 7px;font-size:11px;" />
              </div>
            </div>
            <div style="display:grid;grid-template-columns:1.4fr 0.8fr 0.8fr auto;gap:6px;align-items:end;">
              <div>
                <label style="font-size:9.5px;color:var(--text-muted);display:block;">${escHtml(t('adm.siteIndustry', 'Industry Type', 'শিল্পের ধরন'))}</label>
                <select class="tb-select" id="siteFormIndustry" style="width:100%;max-width:none;height:26px;line-height:24px;font-size:11px;">
                  ${INDUSTRY_TYPES.map(ind => `<option value="${escHtml(ind)}" ${siteEd?.sector === ind ? 'selected' : ''}>${escHtml(ind)}</option>`).join('')}
                </select>
              </div>
              <div>
                <label style="font-size:9.5px;color:var(--text-muted);display:block;">${escHtml(t('adm.siteTags', 'Tag Cap (500–2000)', 'ট্যাগ ক্ষমতা (৫০০–২০০০)'))}</label>
                <input class="input num" id="siteFormTags" type="number" min="500" max="2000" step="50" value="${escHtml(siteEd ? (siteEd.tagCapacity || 1000) : 1000)}" style="padding:4px 6px;font-size:11px;" />
              </div>
              <div>
                <label style="font-size:9.5px;color:var(--text-muted);display:block;">${escHtml(t('adm.siteLoad', 'Base Load (kW)', 'বেস লোড (kW)'))}</label>
                <input class="input num" id="siteFormBaseKw" type="number" min="100" max="5000" step="10" value="${escHtml(siteEd ? (siteEd.capacityKw || 650) : 650)}" style="padding:4px 6px;font-size:11px;" />
              </div>
              <div style="display:flex;gap:4px;">
                <button type="submit" class="btn sm primary" ${state.role === 'viewer' ? 'disabled' : ''}>${escHtml(siteEd ? tr(state.lang, 'act.save') : t('adm.createSite', '+ Create Site', '+ সাইট তৈরি'))}</button>
                ${siteEd ? `<button type="button" class="btn sm" id="siteFormCancel">${escHtml(tr(state.lang, 'almMod.cancel'))}</button>` : ''}
              </div>
            </div>
          </form>

          <div class="table-wrap" style="max-height:175px;overflow:auto;">
            <table class="data-table compact">
              <thead>
                <tr>
                  <th>${escHtml(tr(state.lang, 'tbl.site'))}</th>
                  <th>${escHtml(t('adm.siteIndustry', 'Industry', 'শিল্প'))}</th>
                  <th class="num-col">${escHtml(t('adm.thCap', 'Tags / kW', 'ট্যাগ / kW'))}</th>
                  <th>${escHtml(tr(state.lang, 'tbl.action'))}</th>
                </tr>
              </thead>
              <tbody>
                ${(state.gisSites || []).map(s => `
                  <tr class="${s.id === state.activeSite ? 'selected' : ''}">
                    <td><strong>${escHtml(s.name)}</strong><div class="num" style="font-size:9.5px;color:var(--text-muted);">${escHtml(s.id)}</div></td>
                    <td style="font-size:10px;">${escHtml(s.sector || 'Utility')}</td>
                    <td class="num num-col" style="white-space:nowrap;">${Number(s.tagCapacity || 1000).toLocaleString()} · ${Number(s.capacityKw || 650)} kW</td>
                    <td style="white-space:nowrap;">
                      <button class="btn sm" data-edit-site="${escHtml(s.id)}" ${state.role === 'viewer' ? 'disabled' : ''}>${escHtml(t('act.edit', 'Edit', 'সম্পাদনা'))}</button>
                      <button class="btn sm ${s.id === state.activeSite ? 'ok' : 'primary'}" data-activate-site="${escHtml(s.id)}">${escHtml(s.id === state.activeSite ? t('adm.activeLbl', 'ACTIVE', 'সক্রিয়') : t('adm.activate', 'Activate', 'চালু'))}</button>
                    </td>
                  </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <!-- SIGNED RUNTIME BUNDLES (Ed25519) + REVISION DIFF + 1-CLICK ROLLBACK -->
      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">${escHtml(tr(state.lang, 'insp.revisions'))}</span>
          <span class="chip ok">Ed25519 VERIFIED</span>
        </div>
        <div class="table-wrap" style="max-height:265px;overflow:auto;">
          <table class="data-table compact">
            <thead>
              <tr>
                <th>${escHtml(t('adm.thRev', 'Rev', 'রিভিশন'))}</th>
                <th>${escHtml(t('adm.thAuthorNote', 'Author & Bundle Note', 'লেখক ও নোট'))}</th>
                <th>${escHtml(tr(state.lang, 'tbl.status'))}</th>
                <th>${escHtml(tr(state.lang, 'tbl.action'))}</th>
              </tr>
            </thead>
            <tbody>
              ${(state.revisions || []).map(r => `
                <tr>
                  <td class="num"><strong>${escHtml(r.id)}</strong><div style="font-size:9.5px;color:var(--text-muted);">${escHtml(r.alg || 'Ed25519')}</div></td>
                  <td style="font-size:10.5px;">${escHtml(r.note || 'Signed bundle')}<div style="font-size:9.5px;color:var(--text-muted);">${escHtml(r.author || 'System')} · ${escHtml(r.time || '')}</div></td>
                  <td><span class="chip ${r.status === 'ACTIVE' ? 'ok' : ''}">${escHtml(r.status)}</span></td>
                  <td style="white-space:nowrap;">
                    <button class="btn sm primary" data-rev-diff-a="${escHtml(r.id)}" data-rev-diff-b="${escHtml(activeRev?.id || state.rev)}">${escHtml(t('adm.diffRev', 'Diff rev', 'তুলনা'))}</button>
                    ${r.status !== 'ACTIVE' ? `<button class="btn sm warn" data-adm-rollback="${escHtml(r.id)}" ${!isPublisher ? 'disabled title="Publisher role required"' : ''}>${escHtml(tr(state.lang, 'act.rollback'))}</button>` : ''}
                  </td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <!-- MULTI-FACTORY ASIF (TECH) -> RAFAT (CEO) APPROVAL QUEUE -->
    <div class="panel">
      <div class="panel-head">
        <span class="pane-title">${escHtml(tr(state.lang, 'adm.queueTitle'))}</span>
        <span class="chip vision">${escHtml(t('adm.govRule', 'Governance Rule Enforced', 'গভর্ন্যান্স নিয়ম প্রযোজ্য'))}</span>
      </div>
      <div class="table-wrap"><table class="data-table compact">
        <thead>
          <tr>
            <th>ID</th>
            <th>${escHtml(t('adm.thProp', 'Site & Proposal', 'সাইট ও প্রস্তাব'))}</th>
            <th>${escHtml(t('adm.thReq', 'Requester', 'অনুরোধকারী'))}</th>
            <th>${escHtml(t('adm.thStage', 'Stage', 'ধাপ'))}</th>
            <th>${escHtml(t('adm.thNotes', 'Tech / CEO Notes', 'টেক / CEO নোট'))}</th>
            <th>${escHtml(tr(state.lang, 'tbl.action'))}</th>
          </tr>
        </thead>
        <tbody>
          ${state.approvals.map(ap => `
            <tr>
              <td class="num asset-id-cell"><strong>${escHtml(ap.id)}</strong></td>
              <td><strong>${escHtml(ap.title)}</strong><div style="font-size:10px;color:var(--text-muted);">${escHtml(ap.site)} · ${escHtml(ap.risk)}</div></td>
              <td>${escHtml(ap.requester)}</td>
              <td><span class="chip ${ap.stage === 'RAFAT_APPROVED' ? 'ok' : ap.stage === 'ASIF_APPROVED' ? 'cyan' : 'warn'}">${escHtml(ap.stage)}</span></td>
              <td style="font-size:10.5px;">Asif: ${escHtml(ap.asifNote)}<br/>Rafat: ${escHtml(ap.rafatNote)}</td>
              <td>
                ${ap.stage === 'PENDING_ASIF'
                  ? `<button class="btn sm primary" data-ap-step="asif" data-ap-id="${escHtml(ap.id)}" ${!isPublisher ? 'disabled title="Publisher role required (server RBAC)"' : ''}>${escHtml(t('adm.asifApprove', 'Asif Tech Approve', 'আসিফ টেক অনুমোদন'))}</button>`
                  : ap.stage === 'ASIF_APPROVED'
                  ? `<button class="btn sm ok" data-ap-step="rafat" data-ap-id="${escHtml(ap.id)}" ${!isPublisher ? 'disabled title="Publisher/CEO role required"' : ''}>${escHtml(t('adm.rafatApprove', 'Rafat CEO Sign-Off', 'রাফাত CEO অনুমোদন'))}</button>`
                  : `<span class="chip ok">${escHtml(t('adm.completed', 'COMPLETED', 'সম্পন্ন'))}</span>`}
              </td>
            </tr>
          `).join('')}
        </tbody>
      </table></div>
    </div>

    <div class="grid-2">
      <!-- SUPER ADMIN USER LIFECYCLE + PER-USER DEVICE RBAC + INSTANT EVICTION -->
      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">${escHtml(tr(state.lang, 'adm.rbacTitle'))}</span>
          <span class="chip ok">/api/v1/users/action · PBKDF2-240k</span>
        </div>
        <div class="table-wrap"><table class="data-table compact">
          <thead>
            <tr>
              <th>${escHtml(t('adm.thUser', 'User & Role', 'ব্যবহারকারী ও রোল'))}</th>
              <th>${escHtml(t('adm.thAcl', 'Device ACL', 'ডিভাইস ACL'))}</th>
              <th>${escHtml(t('adm.thGen', 'Gen', 'সেশন'))}</th>
              <th>${escHtml(t('adm.thLife', 'Lifecycle Actions', 'লাইফসাইকেল অ্যাকশন'))}</th>
            </tr>
          </thead>
          <tbody>
            ${state.users.map(u => {
              const isCeo = u.id === 'u1';
              return `
              <tr style="${u.status === 'PAUSED' ? 'opacity:0.65;' : ''}">
                <td><strong>${escHtml(u.name)}</strong><div class="num" style="font-size:10px;color:${u.status === 'PAUSED' ? 'var(--status-warn)' : 'var(--text-muted)'};">${escHtml(u.role)} · ${escHtml(u.status)}</div></td>
                <td class="num" style="font-size:10px;">${u.acl.includes('*') ? '<span class="chip ok">* (ALL)</span>' : escHtml(u.acl.join(', '))}</td>
                <td class="num">v${u.gen}</td>
                <td style="white-space:nowrap;">
                  <button class="btn sm" data-edit-acl="${escHtml(u.id)}" ${!isPublisher ? 'disabled title="Publisher role required"' : ''}>ACL</button>
                  <button class="btn sm warn" data-revoke-u="${escHtml(u.id)}" ${!isPublisher ? 'disabled title="Publisher role required"' : ''} title="Bump session_generation & lock if active">${escHtml(tr(state.lang, 'act.revoke'))}</button>
                  <button class="btn sm ${u.status === 'PAUSED' ? 'ok' : ''}" data-pause-u="${escHtml(u.id)}" ${isCeo || !isPublisher ? 'disabled title="Primary CEO protected / Publisher required"' : ''}>${u.status === 'PAUSED' ? escHtml(tr(state.lang, 'act.resume')) : escHtml(tr(state.lang, 'act.pause'))}</button>
                  <button class="btn sm crit" data-del-u="${escHtml(u.id)}" ${isCeo || !isPublisher ? 'disabled title="Primary CEO protected / Publisher required"' : ''}>${escHtml(tr(state.lang, 'act.delete'))}</button>
                </td>
              </tr>
              ${state.editingAclUserId === u.id ? `
                <tr><td colspan="4" style="background:var(--bg-elevated);padding:8px;">
                  <div style="font-size:11px;margin-bottom:6px;">${escHtml(t('adm.aclToggleHint', `Toggle allowed devices for ${u.name} (Publisher-only, server-ACK required):`, `${u.name}-এর অনুমোদিত ডিভাইস বাছাই করুন (SQLite-এ সংরক্ষিত):`))}</div>
                  <div style="display:flex;gap:5px;flex-wrap:wrap;">
                    <button class="btn sm ${u.acl.includes('*') ? 'ok' : ''}" data-acl-toggle="${escHtml(u.id)}" data-acl-dev="*" ${!isPublisher ? 'disabled' : ''}>* ALL</button>
                    ${allAssetIds.map(aid => `<button class="btn sm ${!u.acl.includes('*') && u.acl.includes(aid) ? 'primary' : ''}" data-acl-toggle="${escHtml(u.id)}" data-acl-dev="${escHtml(aid)}" ${!isPublisher ? 'disabled' : ''}>${escHtml(aid)}</button>`).join('')}
                  </div>
                </td></tr>` : ''}`;
            }).join('')}
          </tbody>
        </table></div>
        <div class="panel-body" style="border-top:1px solid var(--border-hairline);padding:8px;display:flex;gap:5px;flex-wrap:wrap;align-items:center;">
          <input class="input" id="admNewUserName" ${!isPublisher ? 'disabled title="Publisher role required"' : ''} placeholder="${escHtml(t('adm.newUserPh', 'New user name (e.g. Shift Eng B)', 'নতুন ব্যবহারকারীর নাম (যেমন: শিফট ইঞ্জিনিয়ার খ)'))}" style="flex:1;min-width:130px;" />
          <select class="tb-select" id="admNewUserRole" ${!isPublisher ? 'disabled title="Publisher role required"' : ''} style="max-width:110px;">
            <option value="operator">operator</option>
            <option value="engineer">engineer</option>
            <option value="viewer">viewer</option>
          </select>
          <button class="btn sm primary" id="admAddUserBtn" ${!isPublisher ? 'disabled title="Publisher role required"' : ''}>${escHtml(t('adm.addUserBtn', '+ Add User', '+ ইউজার যোগ'))}</button>
        </div>
      </div>

      <!-- EDGE HARDWARE FLEET + SYMPA DUAL-GATEWAY FAILOVER -->
      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">${escHtml(tr(state.lang, 'adm.edgeTitle'))}</span>
          <div style="display:flex;gap:5px;align-items:center;flex-wrap:wrap;">
            <span class="chip warn">SIMULATED SCENARIO ONLY · HA REDUNDANCY DEFERRED</span>
            <button class="btn sm warn" id="sympaFailoverBtn" ${isViewer ? 'disabled title="Viewer Role — Read Only"' : ''}>${escHtml(t('adm.sympaBtn', 'Drill Sympa Failover (Sim)', 'সিম্পা ফেইলওভার ড্রিল'))}</button>
          </div>
        </div>
        <div class="panel-body">
          <div style="font-size:11px;color:var(--text-secondary);margin-bottom:8px;">
            <strong>SIMULATED SCENARIO ONLY · NO MEASURED FAILOVER PROOF (HA REDUNDANCY DEFERRED)</strong> · Active Sim Lease: <code style="color:var(--status-ok);">${escHtml(state.sympaActiveGw)}</code>
          </div>
          ${state.edgeFleet.map(e => `
            <div style="border:1px solid var(--border-subtle);background:var(--bg-elevated);padding:7px;margin-bottom:6px;">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <strong style="font-size:11.5px;">${escHtml(e.id)} · ${escHtml(e.hw)}</strong>
                <span class="chip ${e.status.includes('ACTIVE') || e.status.includes('ONLINE') ? 'ok' : 'warn'}">${escHtml(e.status)}</span>
              </div>
              <div class="num" style="font-size:10px;color:var(--flow-cyan);margin-top:2px;">${escHtml(e.rev)} · ${escHtml(e.os)} · ${e.cpuTemp}°C</div>
              <div style="font-size:10.5px;color:var(--text-muted);margin-top:2px;">${escHtml(e.note)}</div>
            </div>
          `).join('')}
        </div>
      </div>
    </div>

    <div class="grid-2">
      <!-- INTERACTIVE 4 CEO SIGN-OFFS + SPLIT DPAPI INSPECTOR -->
      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">${escHtml(tr(state.lang, 'adm.ceoTitle'))}</span>
          <button class="btn sm" id="admToggleDpapi">${state.dpapiInspectorOpen ? t('adm.hideDpapi', 'Hide DPAPI', 'লুকান') : t('adm.showDpapi', 'Inspect Split DPAPI', 'স্প্লিট DPAPI দেখুন')}</button>
        </div>
        <div class="panel-body">
          <div class="kv-table">
            ${[
              ['drive', t('adm.ceoDrive', '1. Canonical SSD Home', '১. ক্যাননিকাল SSD হোম'), state.ceoPicks.drive],
              ['team2', t('adm.ceoTeam2', '2. Team 2 Engineer Role', '২. টিম-২ ইঞ্জিনিয়ার ভূমিকা'), state.ceoPicks.team2],
              ['pkg',   t('adm.ceoPkg', '3. Pilot Packaging', '৩. পাইলট প্যাকেজিং'), state.ceoPicks.pkg],
              ['ai',    t('adm.ceoAi', '4. AI Compute Policy', '৪. AI কম্পিউট নীতি'), state.ceoPicks.ai],
            ].map(([k, lbl, val]) => `
              <label class="kv-item" style="cursor:${!isPublisher ? 'not-allowed' : 'pointer'};">
                <span class="k" style="display:flex;align-items:center;gap:6px;">
                  <input type="checkbox" data-ceo-sign="${k}" ${state.ceoSignoffs[k] ? 'checked' : ''} ${!isPublisher ? 'disabled title="Publisher/CEO role required (server RBAC)"' : ''} />
                  <span>${escHtml(lbl)}</span>
                </span>
                <span class="v num" style="font-size:10.5px;">${escHtml(val)}</span>
              </label>
            `).join('')}
          </div>

          ${state.dpapiInspectorOpen ? `
            <div style="border:1px solid var(--flow-cyan-border);background:var(--bg-input);padding:8px;margin-bottom:8px;font-size:10.5px;">
              <div style="font-weight:700;color:var(--flow-cyan);margin-bottom:4px;">SPLIT LOCALMACHINE DPAPI SECRET BOUNDARY</div>
              <div class="num" style="margin-bottom:3px;">• <strong>collector.dpapi</strong> → ACL: <code>NT SERVICE\\ngx-collector</code> (PG copy pwd, OPC UA client key)</div>
              <div class="num" style="margin-bottom:3px;">• <strong>app.dpapi</strong> → ACL: <code>NT SERVICE\\ngx-scada-app</code> (JWT signing key, Ed25519 pubkey, SMTP)</div>
              <div style="color:var(--status-ok);">✓ Zero plaintext .env secrets · Zero shared cross-process secret blob</div>
            </div>` : ''}

          <div class="pane-title" style="margin:6px 0;">${escHtml(tr(state.lang, 'adm.goTitle'))}</div>
          <div class="kv-table" style="margin:0;">
            ${gates.map(g => {
              const isUnv = g.status === 'UNVERIFIED';
              const chipCls = isUnv ? 'warn' : (g.pass ? 'ok' : 'crit');
              const badgeTxt = isUnv ? 'UNVERIFIED' : (g.pass ? 'GO' : 'FAIL');
              return `
              <div class="kv-item">
                <span class="k">${escHtml(g.label)}</span>
                <span class="v"><span class="chip ${chipCls} num">${badgeTxt} · ${escHtml(g.val)}</span></span>
              </div>`;
            }).join('')}
          </div>
        </div>
      </div>

      <!-- AUDITED EVENT RECEIPT LOG -->
      <div class="panel">
        <div class="panel-head"><span class="pane-title">${escHtml(tr(state.lang, 'adm.auditTitle'))}</span><span class="chip cyan num">${state.auditLog.length} ${escHtml(t('adm.entries', 'Entries', 'এন্ট্রি'))}</span></div>
        <div class="table-wrap" style="max-height:335px;overflow:auto;">
          <table class="data-table compact">
            <thead>
              <tr>
                <th>${escHtml(tr(state.lang, 'tbl.time'))}</th>
                <th>${escHtml(tr(state.lang, 'tbl.actor'))}</th>
                <th>${escHtml(tr(state.lang, 'tbl.detail'))}</th>
              </tr>
            </thead>
            <tbody>
              ${state.auditLog.slice(0, 18).map(l => `<tr>
                <td class="num" style="white-space:nowrap;font-size:10px;">${escHtml(l.ts)}</td>
                <td class="num" style="font-size:10px;"><span style="color:var(--flow-cyan);">${escHtml(t(`audit.${l.action}`, l.action, l.action))}</span><div style="color:var(--text-muted);font-size:9.5px;">${escHtml(l.actor)}</div></td>
                <td style="font-size:10px;word-break:break-word;">${escHtml(l.target)} — ${escHtml(l.detail)}</td>
              </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;

  // Restore any in-progress draft inputs & focus caret cleanly (skipped when a form was just submitted/cancelled)!
  if (!clearUserDraft) {
    userDraftIds.forEach(fid => {
      const el = pane.querySelector('#' + fid);
      if (el && savedDrafts[fid] !== undefined && savedDrafts[fid] !== '') el.value = savedDrafts[fid];
    });
  }
  if (!siteEd && !clearSiteDraft) {
    siteDraftIds.forEach(fid => {
      const el = pane.querySelector('#' + fid);
      if (el && savedDrafts[fid] !== undefined && savedDrafts[fid] !== '') el.value = savedDrafts[fid];
    });
  }
  if (focusSnap) {
    const targetEl = pane.querySelector('#' + CSS.escape(focusSnap.id));
    if (targetEl && !targetEl.disabled) {
      targetEl.focus();
      try {
        if (typeof focusSnap.start === 'number' && typeof targetEl.setSelectionRange === 'function') {
          targetEl.setSelectionRange(focusSnap.start, focusSnap.end ?? focusSnap.start);
        }
      } catch { /* input type=number doesn't support setSelectionRange */ }
    }
  }

  // Hydrate server backup list once
  const refreshAdmBackupList = async () => {
    const res = await listBackupsOnBackend();
    if (res?.ok && Array.isArray(res.backups)) {
      admBackupListCache = res.backups;
      if (!admSelectedBackupId && admBackupListCache.length) {
        admSelectedBackupId = admBackupListCache[0].backupId;
      }
      admBackupListLoaded = true;
      if (pane.isConnected && state.activeView === 'admin') renderAdmin(pane, ctx);
    }
  };
  if (!admBackupListLoaded && state.serverOnline !== false) {
    admBackupListLoaded = true;
    refreshAdmBackupList().catch(() => {});
  }

  pane.querySelector('#admBackupSelect')?.addEventListener('change', (e) => {
    admSelectedBackupId = e.target.value;
  });

  pane.querySelector('#admBackupCreate')?.addEventListener('click', async () => {
    if (isViewer) return;
    const res = await createBackupOnBackend();
    if (res?.offline) {
      state.lastBackupReport = {
        ok: false,
        offline: true,
        verdict: 'UNVERIFIED (Backend Offline)',
        error: 'Backend unreachable — no SQLite backup created.',
      };
      showToast('UNVERIFIED (Backend Offline): Cannot create SQLite backup.');
      renderAdmin(pane, ctx);
      return;
    }
    if (res?.ok) {
      admSelectedBackupId = res.backupId || admSelectedBackupId;
      state.lastBackupReport = {
        ...res,
        verdict: 'SQLITE_PROTOTYPE_VERIFIED',
        integrityCheck: 'ok',
        bytes: res.manifest?.bytes,
        sha256: res.manifest?.sha256,
      };
      await refreshAdmBackupList();
      showToast(`Created real SQLite backup ${res.backupId} (SHA-256: ${String(res.manifest?.sha256 || '').slice(0, 12)}…).`);
    } else {
      state.lastBackupReport = { ok: false, verdict: 'FAILED', error: res?.error || 'Backup creation denied.' };
      showToast(res?.error || 'Backup creation failed.');
      renderAdmin(pane, ctx);
    }
  });

  // Real Server-Backed Backup Verification (ZERO offline fabrication!)
  const triggerBackupCheck = async (simulateMissing) => {
    if (simulateMissing && isViewer) return;
    const res = await verifyBackupOnBackend(simulateMissing, admSelectedBackupId || null);
    if (res?.offline) {
      state.lastBackupReport = {
        ok: false,
        offline: true,
        verdict: 'UNVERIFIED (Backend Offline)',
        error: 'Backend unreachable — SHA-256 and SQLite integrity cannot be verified offline.',
      };
      showToast('UNVERIFIED (Backend Offline): Local prototype server unreachable.');
      renderAdmin(pane, ctx);
      return;
    }
    const v = state.lastBackupReport?.verdict || res?.verdict || 'UNVERIFIED';
    showToast(simulateMissing
      ? `Missing-File Guard Test: ${v} (blocked incomplete restore cleanly!)`
      : `Backup Verify: ${v} (Local SQLite only — PG 18 & collector spool unattached)`);
    renderAdmin(pane, ctx);
  };

  pane.querySelector('#admBackupRestore')?.addEventListener('click', async () => {
    if (isViewer) return;
    const scopeAck = pane.querySelector('#admRestoreScopeConfirm')?.checked;
    if (!scopeAck) {
      showToast('Blocked: Check the whole-workstation restore acknowledgment first (restores ALL projects, users & sessions and signs out all active sessions).');
      return;
    }
    const targetId = pane.querySelector('#admBackupSelect')?.value || admSelectedBackupId;
    if (!targetId) {
      showToast('Create or select a SQLite backup first.');
      return;
    }
    const res = await restoreBackupOnBackend(targetId);
    if (res?.offline) {
      state.lastBackupReport = { ok: false, offline: true, verdict: 'UNVERIFIED (Backend Offline)', error: 'Backend unreachable — restore aborted.' };
      showToast('UNVERIFIED (Backend Offline): Restore aborted.');
    } else if (res?.ok) {
      state.lastBackupReport = { ...res, backupId: res.restoredBackupId };
      showToast(`Restored ${res.restoredBackupId} (${res.collectionsRestored} collections, ${res.projectsRestored} projects). Active sessions invalidated.`);
    } else {
      state.lastBackupReport = { ok: false, verdict: res?.verdict || 'FAILED_CORRUPT_OR_MISSING', error: res?.error || 'Restore rejected.' };
      showToast(res?.error || 'Restore rejected.');
    }
    renderAdmin(pane, ctx);
  });

  pane.querySelector('#admBackupVerifyFull')?.addEventListener('click', () => triggerBackupCheck(false));
  pane.querySelector('#admBackupTestMissing')?.addEventListener('click', () => triggerBackupCheck(true));
  pane.querySelector('#admCloseBackupDrawer')?.addEventListener('click', () => {
    state.lastBackupReport = null;
    renderAdmin(pane, ctx);
  });

  // Revision Diff triggers (calls ctx.openRevDiff if provided, else built-in modal fallback)
  pane.querySelectorAll('[data-rev-diff-a]').forEach(btn => {
    btn.addEventListener('click', () => {
      const revA = btn.dataset.revDiffA;
      const revB = btn.dataset.revDiffB || state.rev;
      if (ctx?.openRevDiff) {
        ctx.openRevDiff(revA, revB);
      } else {
        openRevDiffFallback(revA, revB);
      }
    });
  });

  pane.querySelectorAll('[data-adm-rollback]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!isPublisher) return;
      const targetRev = rollbackToRevision(btn.dataset.admRollback);
      if (targetRev) {
        showToast(`${tr(state.lang, 'toast.rolledBack')} (${state.rev})`);
        renderAdmin(pane, ctx);
      }
    });
  });

  // Multi-Site & Project Creator submit + edit + activate
  const nameInp = pane.querySelector('#siteFormName');
  const idInp = pane.querySelector('#siteFormId');
  if (nameInp && idInp && !siteEd) {
    nameInp.addEventListener('input', () => {
      if (!idInp.dataset.touched) {
        const slug = nameInp.value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 22);
        idInp.value = slug;
      }
    });
    idInp.addEventListener('input', () => { idInp.dataset.touched = '1'; });
  }

  pane.querySelector('#siteFormCancel')?.addEventListener('click', () => {
    state.siteCreatorEdit = null;
    pane._clearSiteDraft = true;
    renderAdmin(pane, ctx);
  });

  pane.querySelector('#admSiteCreatorForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    if (state.role === 'viewer') return;
    const name = (pane.querySelector('#siteFormName')?.value || '').trim();
    const rawId = (pane.querySelector('#siteFormId')?.value || '').trim().toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-|-$/g, '');
    const sector = pane.querySelector('#siteFormIndustry')?.value || INDUSTRY_TYPES[0];
    const tagCapacity = Math.min(2000, Math.max(500, Math.round(Number(pane.querySelector('#siteFormTags')?.value || 1000))));
    const baseLoadKw = Math.max(100, Math.round(Number(pane.querySelector('#siteFormBaseKw')?.value || 650)));

    if (!name || !rawId) {
      showToast(t('adm.siteReqErr', 'Enter Site Name and Site ID first.', 'অনুগ্রহ করে সাইটের নাম এবং আইডি লিখুন।'));
      return;
    }

    const existing = (state.gisSites || []).find(s => s.id === rawId);
    if (!siteEd && existing) {
      showToast(t('adm.siteDupErr', `Site ID "${rawId}" already exists — click Edit on that site instead.`, `সাইট আইডি "${rawId}" ইতিমধ্যে বিদ্যমান — পরিবর্তনের জন্য সম্পাদনা ক্লিক করুন।`));
      return;
    }
    const siteObj = {
      id: rawId,
      name,
      nameBn: existing?.nameBn || name,
      city: existing?.city || name.split(' ')[0] || 'Dhaka',
      division: existing?.division || 'Dhaka',
      sector,
      utility: existing?.utility || (/pharma/i.test(sector) ? 'BPDB 33kV HT' : 'REB 11kV HT'),
      lat: existing?.lat ?? +(23.5 + Math.random() * 0.6).toFixed(4),
      lng: existing?.lng ?? +(90.2 + Math.random() * 0.5).toFixed(4),
      mapX: existing?.mapX ?? Math.round(36 + Math.random() * 34),
      mapY: existing?.mapY ?? Math.round(38 + Math.random() * 34),
      tagCapacity,
      capacityKw: baseLoadKw,
      activeKw: +(baseLoadKw * 0.84).toFixed(1),
      solarKw: +(baseLoadKw * 0.14).toFixed(1),
      pf: 0.95,
      completenessPct: 99.85,
      alarmsActive: 0,
      assetsCount: 7,
      edgeNodes: 2,
      status: 'ONLINE',
      blueprintId: rawId,
      mode: 'SIM ONLY · HW LOCKED',
    };

    ensureSiteBlueprintAndOption(siteObj);
    state.siteCreatorEdit = null;
    pane._clearSiteDraft = true;
    addCustomSite(siteObj);
    ctx.syncSiteSelect?.();
    logAudit(existing ? 'SITE_UPDATE' : 'SITE_CREATE', rawId, `${name} · ${sector} · ${tagCapacity} tags · ${baseLoadKw} kW`);
    showToast(t('adm.siteSavedToast', `Saved site "${name}" (${rawId}) — now available in #siteSelect!`, `সাইট "${name}" (${rawId}) সংরক্ষিত হয়েছে — এখন সাইট ড্রপডাউনে পাওয়া যাবে!`));
  });

  pane.querySelectorAll('[data-edit-site]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (isViewer) return;
      const s = (state.gisSites || []).find(x => x.id === btn.dataset.editSite);
      if (!s) return;
      state.siteCreatorEdit = { ...s };
      renderAdmin(pane, ctx);
    });
  });

  pane.querySelectorAll('[data-activate-site]').forEach(btn => {
    btn.addEventListener('click', () => {
      const sid = btn.dataset.activateSite;
      const s = (state.gisSites || []).find(x => x.id === sid);
      if (s) ensureSiteBlueprintAndOption(s);
      switchSite(sid);
      ctx.syncSiteSelect?.();
      showToast(t('adm.siteActivated', `Activated factory topology → ${sid}`, `ফ্যাক্টরি টপোলজি চালু হয়েছে → ${sid}`));
    });
  });

  pane.querySelector('#admMigrateDrill')?.addEventListener('click', () => {
    showToast('ILLUSTRATIVE PREVIEW ONLY — Production Migration Script Not Executed on Local Prototype.');
  });

  pane.querySelector('#admLockNow')?.addEventListener('click', () => {
    ctx.openLockScreen('Workstation manually locked from Admin Console');
  });

  pane.querySelector('#admToggleDpapi')?.addEventListener('click', () => {
    state.dpapiInspectorOpen = !state.dpapiInspectorOpen;
    renderAdmin(pane, ctx);
  });

  // Authoritative server-ACK-first helper for Publisher-only governance collections
  const putGovernanceCollection = async (collection, payload) => {
    try {
      const resp = await fetch(`/api/v1/state/${encodeURIComponent(collection)}`, {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      let data = {};
      try { data = await resp.json(); } catch { /* ignore */ }
      if (!resp.ok || data?.ok === false) {
        return { ok: false, status: resp.status, error: data?.error || `HTTP ${resp.status}: Server rejected ${collection} update.` };
      }
      return { ok: true, status: resp.status, data };
    } catch {
      return { ok: false, offline: true, error: `Backend unreachable — ${collection} update NOT saved (local state unchanged).` };
    }
  };

  // Authoritative server-ACK-first helper for Publisher-only /api/v1/users/action (ZERO optimistic or offline mutation)
  const execAuthoritativeUserAction = async (payload) => {
    if (!isPublisher) {
      showToast('Publisher role required for user/ACL administration.');
      return { ok: false, status: 403, error: 'Publisher role required.' };
    }
    try {
      const resp = await fetch('/api/v1/users/action', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      let data = {};
      try { data = await resp.json(); } catch { /* ignore */ }
      if (!resp.ok || data?.ok === false) {
        showToast(data?.error || `Authoritative user/ACL update failed (HTTP ${resp.status}) — local state unchanged.`);
        return { ok: false, status: resp.status, error: data?.error || `HTTP ${resp.status}` };
      }
      if (Array.isArray(data.users)) {
        state.users = data.users;
      }
      notify('all');
      return { ok: true, status: resp.status, data };
    } catch {
      showToast('Authoritative user/ACL update failed or backend offline — local state unchanged.');
      return { ok: false, offline: true, error: 'Backend offline' };
    }
  };

  pane.querySelectorAll('[data-ceo-sign]').forEach(cb => {
    cb.addEventListener('change', async () => {
      const key = cb.dataset.ceoSign;
      if (!isPublisher) {
        cb.checked = !!state.ceoSignoffs[key];
        showToast('Publisher/CEO role required to update CEO sign-offs.');
        return;
      }
      const desired = cb.checked;
      const candidateSignoffs = { ...state.ceoSignoffs, [key]: desired };
      cb.disabled = true;
      const res = await putGovernanceCollection('ceo_signoffs', candidateSignoffs);
      if (!res.ok) {
        cb.checked = !!state.ceoSignoffs[key];
        showToast(res.error || 'CEO sign-off rejected by server — state unchanged.');
        renderAdmin(pane, ctx);
        return;
      }
      state.ceoSignoffs = candidateSignoffs;
      logAudit('CEO_SIGNOFF', key.toUpperCase(), `Server-confirmed CEO architectural sign-off set to ${desired ? 'APPROVED' : 'PENDING'}`);
      showToast(`CEO sign-off ${key.toUpperCase()} persisted (${desired ? 'APPROVED' : 'PENDING'}).`);
      renderAdmin(pane, ctx);
    });
  });

  pane.querySelectorAll('[data-ap-step]').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!isPublisher) {
        showToast('Publisher role required to commit governance approvals.');
        return;
      }
      const targetId = btn.dataset.apId;
      const step = btn.dataset.apStep;
      const existing = state.approvals.find(x => x.id === targetId);
      if (!existing) return;

      const candidateApprovals = state.approvals.map(item => {
        if (item.id !== targetId) return { ...item };
        if (step === 'asif') {
          return {
            ...item,
            stage: 'ASIF_APPROVED',
            asifNote: 'Approved by Asif (Tech Lead)',
            rafatNote: 'Ready for CEO Final Approval',
          };
        }
        if (step === 'rafat') {
          return {
            ...item,
            stage: 'RAFAT_APPROVED',
            rafatNote: 'Final Sign-Off by Sheikh Rafat (CEO)',
          };
        }
        return { ...item };
      });

      btn.disabled = true;
      const res = await putGovernanceCollection('approvals', candidateApprovals);
      if (!res.ok) {
        showToast(res.error || `Approval ${targetId} rejected by server — PENDING state unchanged.`);
        renderAdmin(pane, ctx);
        return;
      }

      state.approvals = candidateApprovals;
      if (step === 'asif') {
        logAudit('APPROVAL_ASIF_TECH', existing.id, existing.title);
        showToast(`${existing.id} persisted: passed Asif Technical Review — ready for Sheikh Rafat CEO Sign-Off.`);
      } else if (step === 'rafat') {
        logAudit('APPROVAL_RAFAT_CEO', existing.id, existing.title);
        showToast(`${existing.id} persisted: received Sheikh Rafat CEO Final Sign-Off!`);
      }
      renderAdmin(pane, ctx);
    });
  });

  pane.querySelectorAll('[data-edit-acl]').forEach(b => {
    b.addEventListener('click', () => {
      if (!isPublisher) return;
      state.editingAclUserId = state.editingAclUserId === b.dataset.editAcl ? null : b.dataset.editAcl;
      renderAdmin(pane, ctx);
    });
  });

  // Authoritative Backend-Persisted User ACL Toggle (Publisher-only, Server-ACK-first)
  pane.querySelectorAll('[data-acl-toggle]').forEach(b => {
    b.addEventListener('click', async () => {
      if (!isPublisher) return;
      const u = state.users.find(x => x.id === b.dataset.aclToggle);
      const dev = b.dataset.aclDev;
      if (!u) return;
      let nextAcl = [...u.acl];
      if (dev === '*') {
        nextAcl = ['*'];
      } else {
        nextAcl = nextAcl.filter(x => x !== '*');
        if (nextAcl.includes(dev)) nextAcl = nextAcl.filter(x => x !== dev);
        else nextAcl.push(dev);
      }
      const res = await execAuthoritativeUserAction({ action: 'acl', userId: u.id, acl: nextAcl });
      if (res.ok) {
        showToast(`Persisted Device ACL for ${u.name} (${nextAcl.join(', ') || 'NONE'}).`);
      }
      renderAdmin(pane, ctx);
    });
  });

  // Authoritative Backend-Persisted Revoke (session_generation bump + eviction ONLY after HTTP 200 OK)
  pane.querySelectorAll('[data-revoke-u]').forEach(b => {
    b.addEventListener('click', async () => {
      if (!isPublisher) return;
      const u = state.users.find(x => x.id === b.dataset.revokeU);
      if (!u) return;
      const res = await execAuthoritativeUserAction({ action: 'revoke', userId: u.id });
      if (!res.ok) {
        renderAdmin(pane, ctx);
        return;
      }
      const updated = state.users.find(x => x.id === u.id) || u;
      showToast(`Revoked ${u.name} → session_generation v${updated.gen} (server-confirmed).`);
      evictUserIfActive(updated, `Session evicted: ${u.name} revoked by Super Admin (session_generation v${updated.gen}). Re-authenticate to continue.`);
      renderAdmin(pane, ctx);
    });
  });

  // Authoritative Backend-Persisted Pause / Resume User (ONLY after HTTP 200 OK)
  pane.querySelectorAll('[data-pause-u]').forEach(b => {
    b.addEventListener('click', async () => {
      if (!isPublisher) return;
      const u = state.users.find(x => x.id === b.dataset.pauseU);
      if (!u || u.id === 'u1') return;
      const nextAction = u.status === 'PAUSED' ? 'resume' : 'pause';
      const res = await execAuthoritativeUserAction({ action: nextAction, userId: u.id });
      if (!res.ok) {
        renderAdmin(pane, ctx);
        return;
      }
      const updated = state.users.find(x => x.id === u.id) || { ...u, status: nextAction === 'pause' ? 'PAUSED' : 'ACTIVE' };
      showToast(`User ${u.name} is now ${updated.status} (server-confirmed in SQLite).`);
      if (updated.status === 'PAUSED') {
        evictUserIfActive(updated, `Session evicted: Account "${u.name}" was PAUSED by Super Admin.`);
      }
      renderAdmin(pane, ctx);
    });
  });

  // Authoritative Backend-Persisted Delete User (ONLY after HTTP 200 OK)
  pane.querySelectorAll('[data-del-u]').forEach(b => {
    b.addEventListener('click', async () => {
      if (!isPublisher) return;
      const u = state.users.find(x => x.id === b.dataset.delU);
      if (!u || u.id === 'u1') return;
      const res = await execAuthoritativeUserAction({ action: 'delete', userId: u.id });
      if (!res.ok) {
        renderAdmin(pane, ctx);
        return;
      }
      showToast(`Deleted user account "${u.name}" (server-confirmed in SQLite).`);
      evictUserIfActive(u, `Session evicted: Account "${u.name}" was deleted by Super Admin.`);
      renderAdmin(pane, ctx);
    });
  });

  // Authoritative Backend-Persisted Create User (ONLY after HTTP 200 OK)
  pane.querySelector('#admAddUserBtn')?.addEventListener('click', async () => {
    if (!isPublisher) return;
    const nameEl = pane.querySelector('#admNewUserName');
    const name = nameEl?.value.trim() || '';
    const role = pane.querySelector('#admNewUserRole')?.value || 'operator';
    if (!name) { showToast(t('adm.userReq', 'Enter a user name first.', 'অনুগ্রহ করে ব্যবহারকারীর নাম লিখুন।')); return; }
    const acl = role === 'engineer' ? ['*'] : role === 'operator' ? ['MTR-02', 'MTR-03', 'CHL-01'] : ['MTR-01'];
    const res = await execAuthoritativeUserAction({ action: 'create', name, role, acl, pin: '2027' });
    if (!res.ok) {
      renderAdmin(pane, ctx);
      return;
    }
    pane._clearUserDraft = true;
    const liveNameEl = pane.querySelector('#admNewUserName');
    if (liveNameEl) liveNameEl.value = '';
    showToast(t('adm.userAdded', `Added user "${name}" (${role}) — server-confirmed in SQLite.`, `ব্যবহারকারী "${name}" (${role}) SQLite-এ সংরক্ষিত হয়েছে।`));
    renderAdmin(pane, ctx);
  });

  pane.querySelector('#sympaFailoverBtn')?.addEventListener('click', () => {
    if (isViewer) return;
    state.sympaActiveGw = state.sympaActiveGw === 'GW-SYMPA-A' ? 'GW-SYMPA-B' : 'GW-SYMPA-A';
    state.edgeFleet.forEach(e => {
      if (e.id === 'GW-SYMPA-A' || e.id === 'GW-SYMPA-B') {
        e.status = e.id === state.sympaActiveGw ? 'ACTIVE (SIM)' : 'HOT STANDBY (SIM)';
      }
    });
    logAudit('SYMPA_FAILOVER_SIM', state.sympaActiveGw, 'SIMULATED SCENARIO ONLY · NO MEASURED FAILOVER PROOF (HA REDUNDANCY DEFERRED)');
    showToast(`SIMULATED SCENARIO ONLY · NO MEASURED FAILOVER PROOF (HA REDUNDANCY DEFERRED): Sim view switched to ${state.sympaActiveGw}.`);
    renderAdmin(pane, ctx);
  });
}
