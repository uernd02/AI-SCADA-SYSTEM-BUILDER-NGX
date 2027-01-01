// NGX-3 Parts 7 & 8: Deployment / Fleet / Recovery & Simulation / FAT / Acceptance
// Exports: renderDeployFleet(pane, ctx), renderSimFat(pane, ctx)
// Strictly ISA-101 compliant, responsive (1440px desktop & 430px mobile), XSS-safe via escHtml.

import {
  state,
  verifyBackupOnBackend,
  createBackupOnBackend,
  restoreBackupOnBackend,
  listBackupsOnBackend,
  sboSelectOnBackend,
  sboOperateOnBackend,
  fetchProjectCommSim,
  triggerProjectCommAction,
  syncFatFlagsToBackend,
  notify,
  showToast,
  logAudit,
} from './store.js';
import { escHtml, tr } from './utils.js';
import { buildProjectBlueprint } from './builder-engine.js';

// ---------------------------------------------------------------------------
// Scoped Responsive Styles (injected once; uses tokens.css variables)
// ---------------------------------------------------------------------------
let p78StylesInjected = false;
function ensureP78Styles() {
  if (p78StylesInjected || typeof document === 'undefined') return;
  p78StylesInjected = true;
  if (document.getElementById('ngx-p78-styles')) return;
  const style = document.createElement('style');
  style.id = 'ngx-p78-styles';
  style.textContent = `
    .p78-wrap { display: flex; flex-direction: column; gap: 10px; min-width: 0; max-width: 100%; }
    .p78-banner {
      display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px;
      padding: 8px 11px;
      background: var(--bg-2, var(--bg-elevated));
      border: 1px solid var(--flow-cyan-border);
      border-left: 3px solid var(--flow-cyan);
      border-radius: var(--radius-xs, 2px);
    }
    .p78-matrix { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
    .p78-card {
      background: var(--bg-0, var(--bg-input));
      border: 1px solid var(--border-1, var(--border-subtle));
      border-radius: var(--radius-xs, 2px);
      padding: 9px 10px;
      display: flex; flex-direction: column; gap: 5px;
      min-width: 0;
    }
    .p78-card.active-drill {
      border-color: var(--status-warn-border);
      background: var(--status-warn-bg);
    }
    .p78-card.deferred {
      border-style: dashed;
      border-color: var(--status-warn-border);
    }
    .p78-chaos-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(195px, 1fr)); gap: 7px; }
    .p78-chaos-btn {
      text-align: left;
      padding: 8px 9px;
      background: var(--bg-0, var(--bg-input));
      border: 1px solid var(--border-1, var(--border-subtle));
      border-radius: var(--radius-xs, 2px);
      cursor: pointer;
      display: flex; flex-direction: column; gap: 4px;
      color: var(--text-primary);
      transition: border-color 0.15s ease, background 0.15s ease;
    }
    .p78-chaos-btn:hover { border-color: var(--border-strong); background: var(--bg-hover); }
    .p78-chaos-btn.on {
      border-color: var(--status-warn);
      background: var(--status-warn-bg);
    }
    .p78-chaos-btn.on.crit {
      border-color: var(--alarm-crit);
      background: var(--alarm-crit-bg);
    }
    .p78-bar-track {
      width: 100%; height: 7px;
      background: var(--bg-0, var(--bg-input));
      border: 1px solid var(--border-1, var(--border-subtle));
      border-radius: 2px; overflow: hidden;
    }
    .p78-bar-fill { height: 100%; background: var(--flow-cyan); transition: width 0.25s ease; }
    .p78-bar-fill.ok { background: var(--status-ok); }
    .p78-bar-fill.warn { background: var(--status-warn); }
    .p78-check-row {
      display: flex; align-items: flex-start; gap: 8px;
      padding: 6px 8px;
      border-bottom: 1px solid var(--border-hairline, var(--border-1, var(--border-subtle)));
      font-size: 11px;
      cursor: pointer;
    }
    .p78-check-row:last-child { border-bottom: none; }
    .p78-sbo-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
    @media (max-width: 780px) {
      .p78-matrix, .p78-sbo-grid { grid-template-columns: minmax(0, 1fr); }
    }
    @media (max-width: 520px) {
      .p78-chaos-grid { grid-template-columns: minmax(0, 1fr); }
    }
  `;
  document.head.appendChild(style);
}

// ---------------------------------------------------------------------------
// Shared Active Project Context Resolution & Switcher Banner
// ---------------------------------------------------------------------------
function resolveActiveContext() {
  const projects = Array.isArray(state.builderProjects) ? state.builderProjects : [];
  let proj = null;
  if (state.activeProjectId) {
    proj = projects.find(p => p.id === state.activeProjectId) || null;
  }
  if (!proj && projects.length > 0) proj = projects[0];

  if (proj) {
    const bp = proj.blueprint?.siteBlueprint?.assets ? proj.blueprint : buildProjectBlueprint(proj);
    proj.blueprint = bp;
    if (!proj.workspaceState || typeof proj.workspaceState !== 'object') proj.workspaceState = {};
    const siteId = bp.siteId || `site-${proj.id}`;
    const gatewayId = `gw-${String(siteId).replace(/^site-/, '').slice(0, 18)}-01`;
    return {
      hasProject: true,
      projectId: proj.id,
      proj,
      bp,
      projects,
      name: bp.name,
      sector: `${bp.template?.category || 'Sector'} · ${bp.template?.name || 'Custom'}`,
      siteId,
      gatewayId,
      standbyGatewayId: gatewayId.replace(/-01$/, '-02'),
      counts: bp.counts,
      ws: proj.workspaceState,
    };
  }

  // Fallback when user navigates to Part 7/8 before creating a Builder project
  const fallbackSite = state.activeSite || 'gazipur-01';
  if (!state._p78FallbackWs) state._p78FallbackWs = {};
  return {
    hasProject: false,
    projectId: null,
    proj: null,
    bp: null,
    projects,
    name: `Active Plant (${fallbackSite})`,
    sector: 'Default Runtime Workspace',
    siteId: fallbackSite,
    gatewayId: `gw-${fallbackSite}-01`,
    standbyGatewayId: `gw-${fallbackSite}-02`,
    counts: {
      meters: Object.keys(state.assets || {}).length,
      inverters: 1,
      sensors: 4,
      auxUnits: 2,
      totalDevices: Object.keys(state.assets || {}).length,
      totalTags: Object.keys(state.assets || {}).length * 14,
      zones: 3,
    },
    ws: state._p78FallbackWs,
  };
}

function saveWs(info, ctx) {
  if (info.hasProject && info.proj) {
    info.proj.workspaceState = info.ws;
    if (info.proj.blueprint) info.proj.blueprint.workspaceState = info.ws;
    if (typeof ctx?.updateActiveProjectState === 'function') {
      ctx.updateActiveProjectState(info.ws);
    }
  }
}

function renderProjectContextBanner(info, partBadge, subtitle) {
  return `
    <div class="p78-banner">
      <div style="min-width:0;flex:1;">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <span style="font-size:14px;font-weight:700;color:var(--text-primary);">${escHtml(partBadge)}</span>
          <span class="chip cyan">${escHtml(info.name)}</span>
          <span class="chip">${escHtml(info.sector)}</span>
          <span class="chip warn">SIM ONLY · PREVIEW</span>
        </div>
        <div style="font-family:var(--font-mono);font-size:10.5px;color:var(--text-secondary);margin-top:3px;">
          site_id: <strong>${escHtml(info.siteId)}</strong> · gateway_id: <strong>${escHtml(info.gatewayId)}</strong> · ${escHtml(subtitle)}
        </div>
      </div>
      <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
        ${info.projects.length > 0 ? `
          <select class="tb-select" id="p78ProjectSwitch" aria-label="Active Client Project">
            ${info.projects.map(p => {
              const pName = p.name || p.blueprint?.name || p.id;
              return `<option value="${escHtml(p.id)}" ${p.id === info.proj?.id ? 'selected' : ''}>${escHtml(pName)}</option>`;
            }).join('')}
          </select>
        ` : `<button type="button" class="btn sm primary" data-p78-nav="builder">+ Open Project Builder</button>`}
        <button type="button" class="btn sm" data-p78-nav="builder">Builder</button>
        <button type="button" class="btn sm" data-p78-nav="deploy-fleet">Part 7</button>
        <button type="button" class="btn sm" data-p78-nav="sim-fat">Part 8</button>
      </div>
    </div>
  `;
}

async function abortSboTokenOnServer(token, projectId, reason = 'Operator UI Abort') {
  if (!token || typeof fetch !== 'function') return { ok: false, offline: true };
  try {
    const res = await fetch('/api/v1/sbo/abort', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, projectId, reason }),
    });
    let data = {};
    try { data = await res.json(); } catch { /* ignore */ }
    return { ok: res.ok && data?.ok !== false, status: res.status, data };
  } catch {
    return { ok: false, offline: true };
  }
}

function wireCommonBanner(pane, ctx, rerender) {
  pane.querySelector('#p78ProjectSwitch')?.addEventListener('change', async (ev) => {
    const nextId = ev.target.value;
    // Invalidate any pending SBO select token of the departing project (SBO-11)
    const prevInfo = resolveActiveContext();
    const prevTok = prevInfo.ws?.sbo?.activeToken;
    if (prevTok?.token && prevInfo.projectId !== nextId) {
      clearSboTicker();
      prevInfo.ws.sbo.activeToken = null;
      prevInfo.ws.sbo.operatorApproved = false;
      saveWs(prevInfo, ctx);
      abortSboTokenOnServer(prevTok.token, prevInfo.projectId, 'Project Switch Invalidation').catch(() => {});
    }
    if (typeof ctx?.selectClientProject === 'function') {
      await ctx.selectClientProject(nextId);
    } else {
      state.activeProjectId = nextId;
    }
    rerender();
  });
  pane.querySelectorAll('[data-p78-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (typeof ctx?.setView === 'function') ctx.setView(btn.dataset.p78Nav);
    });
  });
}

// ---------------------------------------------------------------------------
// PART 7: Deployment / Fleet / Recovery
// ---------------------------------------------------------------------------
const DR_ESCROW_ITEMS = [
  { id: 'dr-site-gw', label: 'site_id & gateway_id Identity Manifest Locked', detail: 'Immutable site_id + gateway_id pair recorded in bare-metal DR binder.' },
  { id: 'dr-sqlite', label: 'SQLite Config & RBAC Snapshot (VACUUM INTO)', detail: 'Atomic consistent backup of ngx3-state.sqlite including users, projects & signed bundles.' },
  { id: 'dr-pg', label: 'PostgreSQL 18 Historian Partition Dump', detail: 'pg_dump / WAL archive verified against weekly telemetry partitions.' },
  { id: 'dr-install-id', label: '.ngx-installation-id Hardware Fingerprint Escrowed', detail: 'Required to re-bind split LocalMachine DPAPI / SecretProvider envelopes on replacement host.' },
  { id: 'dr-passphrase', label: 'Offline Passphrase Key Escrow (2-Person Split Custody)', detail: 'AES-256 recovery passphrase stored offline in sealed physical safe — NEVER in cloud sync.' },
  { id: 'dr-cold-restore', label: 'Verified Isolated Cold-Restore Drill (Cross-Machine)', detail: 'Distinguishes checksum pass from verified clean-machine boot & data completeness proof.' },
];

export function renderDeployFleet(pane, ctx) {
  if (!pane) return;
  ensureP78Styles();
  const info = resolveActiveContext();
  const ws = info.ws;
  if (!ws.deployMode) ws.deployMode = 'offline';
  if (!ws.drChecklist || typeof ws.drChecklist !== 'object') ws.drChecklist = {};
  const isViewer = state.role === 'viewer';
  const canRestore = state.role === 'publisher' || state.role === 'engineer';

  const isWanDrill = ws.deployMode === 'wan-drill';
  const sseAgeMs = state.lastSseAtMs ? Math.max(0, Date.now() - state.lastSseAtMs) : null;
  const heartbeatOk = state.sseConnected && sseAgeMs !== null && sseAgeMs < 5000;
  const heartbeatLabel = heartbeatOk
    ? `LIVE · ${(sseAgeMs / 1000).toFixed(1)}s ago (< 5s Watchdog)`
    : (state.backendHydrated ? 'LOCAL FALLBACK TICK (SSE Reconnect Watchdog 5s)' : 'LOCAL SIM TICK · 1 Hz');

  const backup = state.lastBackupReport;
  const backupList = Array.isArray(state.backupList) ? state.backupList : [];
  if (!state.selectedBackupId && backupList.length > 0) {
    state.selectedBackupId = backupList[0].backupId;
  }
  const drCheckedCount = DR_ESCROW_ITEMS.filter(i => ws.drChecklist[i.id]).length;

  const backupVerdict = !backup
    ? 'NOT RUN YET'
    : backup.offline
      ? 'UNVERIFIED (Backend Offline)'
      : (backup.verdict || (backup.ok ? 'SQLITE_PROTOTYPE_VERIFIED' : 'FAILED_CORRUPT_OR_MISSING'));
  const backupChipCls = !backup
    ? 'warn'
    : (backup.ok && !backup.offline ? 'ok' : 'crit');

  pane.innerHTML = `
    <div class="p78-wrap">
      ${renderProjectContextBanner(info, 'Part 7 · Deployment / Fleet / Recovery', 'Offline-First Edge Qualification & Real SQLite Backup / Restore')}
      ${isViewer ? '<div class="chip crit" style="width:fit-content;">VIEWER READ-ONLY · Backup / Drill / Checklist Mutations Disabled</div>' : ''}

      <!-- 1. Multi-Target Qualification Matrix -->
      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">1. Multi-Target Qualification Matrix</span>
          <span class="chip cyan">ZERO EXTERNAL CDN · LOCAL VENDOR BUNDLE</span>
        </div>
        <div class="panel-body">
          <div class="p78-matrix">
            <div class="p78-card">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
                <strong>Windows Offline Edge</strong>
                <span class="chip ok">PRIMARY TARGET</span>
              </div>
              <div style="font-size:11px;color:var(--text-secondary);">
                <code>WinSW</code> managed Windows services (<code>NGX-Collector</code> + <code>NGX-Web</code>) + Microsoft Edge <code>--app</code> Kiosk mode on healthy NVMe <code>C:\\NGX-SCADA\\</code>.
              </div>
              <div style="font-family:var(--font-mono);font-size:10px;color:var(--text-muted);">
                DPAPI Split LocalMachine ACLs · Auto-restart on boot · Physical test pending
              </div>
            </div>

            <div class="p78-card">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
                <strong>Local Web Workstation</strong>
                <span class="chip ok">ACTIVE NOW</span>
              </div>
              <div style="font-size:11px;color:var(--text-secondary);">
                Loopback-bound <code>127.0.0.1</code> HTTP/HTTPS workstation serving local ES modules, Three.js vendor bundle, and SQLite state with zero outbound calls.
              </div>
              <div style="font-family:var(--font-mono);font-size:10px;color:var(--text-muted);">
                1440px Control Room + Split 2D/3D · 0 external fonts/CDNs
              </div>
            </div>

            <div class="p78-card">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
                <strong>Linux Smoke Target</strong>
                <span class="chip cyan">PORTABLE ABSTRACTION</span>
              </div>
              <div style="font-size:11px;color:var(--text-secondary);">
                <code>SecretProvider</code> interface decouples Windows DPAPI from Linux systemd / keyring credential stores for headless gateway &amp; CI smoke verification.
              </div>
              <div style="font-family:var(--font-mono);font-size:10px;color:var(--text-muted);">
                Ubuntu 24.04 / Debian IPC parity · Node 22+ &amp; Python 3.12+
              </div>
            </div>

            <div class="p78-card">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
                <strong>iPhone / iPad Responsive WebKit Browser</strong>
                <span class="chip ${heartbeatOk ? 'ok' : 'cyan'}">${escHtml(heartbeatLabel)}</span>
              </div>
              <div style="font-size:11px;color:var(--text-secondary);">
                Responsive LAN-only touch layout (430px–1024px, zero horizontal overflow) guarded by a live <strong>5s SSE Heartbeat Watchdog</strong> that flags <code>STALE</code> immediately on Wi-Fi drop.
              </div>
              <div style="font-family:var(--font-mono);font-size:10px;color:var(--text-muted);">
                Watchdog Threshold: 5,000 ms · Seq #${state.seq} · Quality Truth Enforced
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 2. Cloud / Remote Access & Dual-Proof Controls + Deferred Dual-Gateway -->
      <div class="grid-2">
        <div class="panel">
          <div class="panel-head">
            <span class="pane-title">2. Cloud / Remote Access &amp; Dual-Proof Controls</span>
            <span class="chip warn">LOCAL SIMULATION ONLY</span>
          </div>
          <div class="panel-body" style="display:flex;flex-direction:column;gap:9px;">
            <div class="seg-group" style="width:100%;">
              <button type="button" class="seg-btn ${!isWanDrill ? 'active' : ''}" id="p7ModeOffline" style="flex:1;" ${isViewer ? 'disabled' : ''}>Local-Only Prototype Profile (Unverified)</button>
              <button type="button" class="seg-btn ${isWanDrill ? 'active' : ''}" id="p7ModeWanDrill" style="flex:1;" ${isViewer ? 'disabled' : ''}>WAN-Loss Drill (LOCAL SIMULATION ONLY)</button>
            </div>

            <div class="p78-card ${isWanDrill ? 'active-drill' : ''}">
              <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;">
                <strong>${isWanDrill ? 'WAN-Loss Continuity Drill (LOCAL SIMULATION ONLY)' : 'CONFIGURED LOCAL-ONLY PROTOTYPE · PHYSICAL NETWORK ISOLATION UNVERIFIED'}</strong>
                <span class="chip warn">${isWanDrill ? 'LOCAL SIMULATION ONLY' : 'EGRESS UNMEASURED (PROTOTYPE)'}</span>
              </div>
              <div style="font-size:10.5px;color:var(--text-muted);margin-top:2px;">
                CONFIGURED LOCAL-ONLY PROTOTYPE · PHYSICAL NETWORK ISOLATION UNVERIFIED (No OS/Firewall Egress Measurement Implemented).
              </div>
              <div class="kv-table" style="margin:4px 0 0;">
                <div class="kv-item"><span class="k">Network Isolation State</span><span class="v num">${isWanDrill ? 'SIMULATED WAN CUT (LOCAL SIMULATION ONLY)' : 'CONFIGURED LOCAL-ONLY · UNVERIFIED (No OS/Firewall Egress Telemetry)'}</span></div>
                <div class="kv-item"><span class="k">Onsite SCADA HMI &amp; Alarms</span><span class="v" style="color:var(--status-ok);font-weight:700;">100% LOCAL (${info.counts.totalTags.toLocaleString()} synthetic tags)</span></div>
                <div class="kv-item"><span class="k">Duplicate Telemetry Samples</span><span class="v num" style="color:var(--status-warn);font-weight:700;">UNMEASURED (No sample set inspected · sim seq #${state.seq})</span></div>
                <div class="kv-item"><span class="k">WAL Disk Buffer / Completeness</span><span class="v num">${state.walDiskMb} MB · ${state.completeness}%</span></div>
                <div class="kv-item"><span class="k">Active Project Scope</span><span class="v"><code>${escHtml(info.siteId)}</code> / <code>${escHtml(info.gatewayId)}</code></span></div>
              </div>
            </div>
          </div>
        </div>

        <!-- 3. Deferred Dual-Gateway Redundancy Preview -->
        <div class="panel">
          <div class="panel-head">
            <span class="pane-title">3. Dual-Gateway Redundancy Architecture</span>
            <span class="chip warn">DEFERRED TO PHASE 3 · PREVIEW ONLY</span>
          </div>
          <div class="panel-body" style="display:flex;flex-direction:column;gap:8px;">
            <div style="font-size:11px;color:var(--text-secondary);">
              Phase 1 locks immutable <code>gateway_id</code> attribution on every telemetry row and config bundle so future hot-standby failover plugs in without schema rewrites. Active failover is <strong>DEFERRED TO PHASE 3 · PREVIEW ONLY</strong>.
            </div>
            <div class="p78-matrix">
              <div class="p78-card">
                <div style="display:flex;justify-content:space-between;align-items:center;">
                  <strong>Primary Gateway</strong>
                  <span class="chip ok">LOCKED TODAY</span>
                </div>
                <div style="font-family:var(--font-mono);font-size:11px;color:var(--flow-cyan);">${escHtml(info.gatewayId)}</div>
                <div style="font-size:10.5px;color:var(--text-secondary);">Owns Modbus/BACnet read-only poll lease &amp; local SQLite/PG writes.</div>
              </div>
              <div class="p78-card deferred">
                <div style="display:flex;justify-content:space-between;align-items:center;">
                  <strong>Standby Gateway</strong>
                  <span class="chip warn">PHASE 3 · PREVIEW ONLY</span>
                </div>
                <div style="font-family:var(--font-mono);font-size:11px;color:var(--text-muted);">${escHtml(info.standbyGatewayId)}</div>
                <div style="font-size:10.5px;color:var(--text-secondary);">Passive warm replica; promotes only after witness lease fencing quorum.</div>
              </div>
            </div>
            <div style="font-family:var(--font-mono);font-size:10px;color:var(--text-muted);background:var(--bg-0,var(--bg-input));border:1px solid var(--border-hairline);padding:6px 8px;">
              WITNESS FENCING SPEC: Split-brain prevented via monotonic epoch_id + witness lease TTL (15s) + single-writer lock. DEFERRED TO PHASE 3 · PREVIEW ONLY — physical dual-node hardware test pending.
            </div>
          </div>
        </div>
      </div>

      <!-- 4. Real Server-Backed SQLite Backup, SHA-256 Verify & Isolated Restore -->
      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">4. DR Key Escrow &amp; Real SQLite Backup / Verify / Restore</span>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
            <span class="chip ${drCheckedCount === DR_ESCROW_ITEMS.length ? 'ok' : 'cyan'}">${drCheckedCount} / ${DR_ESCROW_ITEMS.length} Escrow Items</span>
            <button type="button" class="btn sm primary" id="p7CreateBackupBtn" ${isViewer ? 'disabled title="Viewer Read-Only"' : ''}>Create SQLite Backup</button>
            <button type="button" class="btn sm ok" id="p7VerifyBackupBtn" ${isViewer ? 'disabled title="Viewer Read-Only"' : ''}>Verify Backup SHA-256</button>
            <button type="button" class="btn sm warn" id="p7VerifyMissingBtn" ${isViewer ? 'disabled title="Viewer Read-Only"' : ''}>Simulate Missing Artifact</button>
          </div>
        </div>
        <div class="panel-body">
          <div class="backup-bar" style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:8px;padding:7px 9px;background:var(--bg-0,var(--bg-input));border:1px solid var(--border-subtle);border-radius:2px;">
            <label for="p7BackupSelect" style="font-size:10.5px;font-weight:700;color:var(--text-secondary);">Saved SQLite Backups (${backupList.length}):</label>
            <select class="tb-select" id="p7BackupSelect" style="flex:1;min-width:200px;max-width:420px;">
              ${backupList.length === 0
                ? '<option value="">No SQLite backups yet — click Create SQLite Backup</option>'
                : backupList.map(b => `<option value="${escHtml(b.backupId)}" ${b.backupId === state.selectedBackupId ? 'selected' : ''}>${escHtml(b.backupId)} · ${Number(b.bytes || 0).toLocaleString()} B · ${escHtml((b.sha256 || '').slice(0, 12))}… (${b.builderProjectsCount ?? 0} proj)</option>`).join('')}
            </select>
            <button type="button" class="btn sm" id="p7RefreshBackupsBtn">↻ Refresh List</button>
            <button type="button" class="btn sm warn" id="p7RestoreBackupBtn" ${(!canRestore || !state.selectedBackupId) ? 'disabled title="Requires Publisher/Engineer role and a created backup"' : ''}>Restore Selected Backup</button>
          </div>
          <div class="ngx-error-banner" id="p7RestoreScopeBanner" style="margin-bottom:10px;display:flex;flex-direction:column;gap:5px;">
            <div><strong>WARNING:</strong> Restores the ENTIRE workstation SQLite database (ALL projects, users, sessions, bundles &amp; telemetry) and signs out all active sessions.</div>
            <label style="display:inline-flex;align-items:center;gap:6px;cursor:${!canRestore ? 'not-allowed' : 'pointer'};font-size:10.5px;color:var(--text-primary);">
              <input type="checkbox" id="p7RestoreScopeConfirm" ${!canRestore ? 'disabled' : ''} />
              <span>I understand this restores the ENTIRE workstation SQLite database (all projects, users &amp; sessions) and signs out all active sessions.</span>
            </label>
          </div>

          <div class="grid-2" style="margin-bottom:0;">
            <div style="border:1px solid var(--border-subtle);border-radius:2px;background:var(--bg-0,var(--bg-input));">
              <div style="padding:5px 8px;border-bottom:1px solid var(--border-hairline);font-size:10px;font-weight:700;text-transform:uppercase;color:var(--text-secondary);">
                Cross-Machine Bare-Metal DR Escrow Checklist (${escHtml(info.siteId)})
              </div>
              ${DR_ESCROW_ITEMS.map(item => `
                <label class="p78-check-row">
                  <input type="checkbox" data-dr-chk="${escHtml(item.id)}" ${ws.drChecklist[item.id] ? 'checked' : ''} ${isViewer ? 'disabled' : ''} style="margin-top:2px;">
                  <div>
                    <div style="font-weight:700;color:var(--text-primary);">${escHtml(item.label)}</div>
                    <div style="font-size:10.5px;color:var(--text-secondary);">${escHtml(item.detail)}</div>
                  </div>
                </label>`).join('')}
            </div>

            <div class="p78-card">
              <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;">
                <strong>Server Backup &amp; SHA-256 Verification Report</strong>
                <span class="chip ${backupChipCls}">${escHtml(backupVerdict)}</span>
              </div>
              <div style="font-size:10.5px;color:var(--text-muted);">
                Honesty boundary: Only the local SQLite prototype store is verified &amp; restorable here. PostgreSQL 18 historian &amp; collector spool are explicitly <code>UNVERIFIED_NOT_ATTACHED_IN_PROTOTYPE</code>.
              </div>
              ${backup ? `
                <div class="kv-table" style="margin-top:4px;">
                  <div class="kv-item"><span class="k">Backup ID</span><span class="v num">${escHtml(backup.backupId || backup.restoredBackupId || 'Manifest Check')}</span></div>
                  <div class="kv-item"><span class="k">SQLite State Store</span><span class="v"><span class="chip ${backup.ok && !backup.offline ? 'ok' : 'crit'}">${escHtml(backup.offline ? 'UNVERIFIED (Backend Offline)' : (backup.sqlite_state?.status || backupVerdict))}</span></span></div>
                  <div class="kv-item"><span class="k">SQLite SHA-256</span><span class="v" style="font-family:var(--font-mono);font-size:10px;word-break:break-all;">${escHtml(backup.sha256 || backup.sqlite_state?.sha256 || backup.manifest?.sha256 || '— (Unverified)')}</span></div>
                  <div class="kv-item"><span class="k">PG 18 Historian</span><span class="v"><span class="chip warn">UNVERIFIED_NOT_ATTACHED_IN_PROTOTYPE</span></span></div>
                  <div class="kv-item"><span class="k">Collector Spool</span><span class="v"><span class="chip warn">UNVERIFIED_NOT_ATTACHED_IN_PROTOTYPE</span></span></div>
                  ${backup.error ? `<div class="kv-item"><span class="k">Detail / Error</span><span class="v" style="color:var(--alarm-crit);">${escHtml(backup.error)}</span></div>` : ''}
                  ${backup.collectionsRestored !== undefined ? `<div class="kv-item"><span class="k">Restore Result</span><span class="v" style="color:var(--status-ok);">Restored ${backup.collectionsRestored} KV collections (${backup.projectsRestored ?? 0} projects)</span></div>` : ''}
                </div>
              ` : `
                <div style="padding:14px 8px;text-align:center;color:var(--text-muted);font-size:11px;">
                  Click <strong>Create SQLite Backup</strong> or <strong>Verify Backup SHA-256</strong> to run real server-backed backup verification.
                </div>
              `}
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  wireCommonBanner(pane, ctx, () => renderDeployFleet(pane, ctx));

  // Auto-load backup list once if not yet fetched
  if (!pane.dataset.backupsLoaded) {
    pane.dataset.backupsLoaded = '1';
    listBackupsOnBackend().then((res) => {
      if (res?.ok && Array.isArray(res.backups)) {
        state.backupList = res.backups;
        if (!state.selectedBackupId && res.backups[0]) state.selectedBackupId = res.backups[0].backupId;
        if (state.activeView === 'deploy-fleet') renderDeployFleet(pane, ctx);
      }
    }).catch(() => {});
  }

  pane.querySelector('#p7ModeOffline')?.addEventListener('click', () => {
    if (isViewer) return;
    ws.deployMode = 'offline';
    saveWs(info, ctx);
    logAudit('DEPLOY_MODE', info.siteId, 'Selected local-only prototype profile (CONFIGURED LOCAL-ONLY PROTOTYPE · PHYSICAL NETWORK ISOLATION UNVERIFIED — no OS/firewall egress measurement)');
    renderDeployFleet(pane, ctx);
  });

  pane.querySelector('#p7ModeWanDrill')?.addEventListener('click', () => {
    if (isViewer) return;
    ws.deployMode = 'wan-drill';
    saveWs(info, ctx);
    logAudit('WAN_LOSS_DRILL', info.siteId, 'Activated WAN-Loss Continuity Drill (LOCAL SIMULATION ONLY)');
    renderDeployFleet(pane, ctx);
    showToast('WAN-Loss Continuity Drill active (LOCAL SIMULATION ONLY).');
  });

  pane.querySelector('#p7BackupSelect')?.addEventListener('change', (ev) => {
    state.selectedBackupId = ev.target.value || null;
    const restoreBtn = pane.querySelector('#p7RestoreBackupBtn');
    if (restoreBtn) restoreBtn.disabled = !canRestore || !state.selectedBackupId;
  });

  pane.querySelector('#p7RefreshBackupsBtn')?.addEventListener('click', async () => {
    const res = await listBackupsOnBackend();
    if (res?.ok) {
      state.backupList = res.backups || [];
      if (!state.backupList.some(b => b.backupId === state.selectedBackupId)) {
        state.selectedBackupId = state.backupList[0]?.backupId || null;
      }
      showToast(`Loaded ${state.backupList.length} SQLite backup(s) from server.`);
    } else {
      showToast(res?.error || 'Could not reach backend to list backups.');
    }
    renderDeployFleet(pane, ctx);
  });

  pane.querySelector('#p7CreateBackupBtn')?.addEventListener('click', async () => {
    if (isViewer) return;
    showToast('Creating atomic SQLite backup on backend…');
    const res = await createBackupOnBackend();
    if (res?.offline) {
      state.lastBackupReport = {
        ok: false,
        offline: true,
        verdict: 'UNVERIFIED (Backend Offline)',
        error: 'Backend unreachable — cannot create SQLite backup offline.',
      };
      showToast('UNVERIFIED (Backend Offline): Backup creation requires running local server.');
    } else if (res?.ok) {
      state.selectedBackupId = res.backupId;
      state.lastBackupReport = {
        ok: true,
        backupId: res.backupId,
        verdict: res.manifest?.verdict || 'SQLITE_PROTOTYPE_VERIFIED',
        sha256: res.manifest?.sha256,
        bytes: res.manifest?.bytes,
        sqlite_state: res.manifest?.sqlite_state,
        pg18_historian: res.manifest?.pg18_historian,
        collector_spool: res.manifest?.collector_spool,
      };
      const listed = await listBackupsOnBackend();
      if (listed?.ok) state.backupList = listed.backups || [];
      showToast(`Created SQLite backup ${res.backupId} (SHA-256 ${(res.manifest?.sha256 || '').slice(0, 12)}…).`);
    } else {
      state.lastBackupReport = { ok: false, verdict: 'FAILED_CORRUPT_OR_MISSING', error: res?.error || 'Backup creation rejected.' };
    }
    renderDeployFleet(pane, ctx);
  });

  pane.querySelector('#p7VerifyBackupBtn')?.addEventListener('click', async () => {
    if (isViewer) return;
    showToast('Running server SHA-256 backup verification…');
    const res = await verifyBackupOnBackend(false, state.selectedBackupId || null);
    if (res?.offline) {
      state.lastBackupReport = {
        ok: false,
        offline: true,
        verdict: 'UNVERIFIED (Backend Offline)',
        error: 'Backend unreachable — backup integrity is UNVERIFIED offline.',
      };
      showToast('UNVERIFIED (Backend Offline) — never fabricating verification pass.');
    } else if (!res?.ok) {
      state.lastBackupReport = { ...res, verdict: res?.verdict || 'FAILED_CORRUPT_OR_MISSING' };
      showToast(res?.error || 'Backup verification failed.');
    } else {
      showToast(`Verified: ${res.verdict || 'SQLITE_PROTOTYPE_VERIFIED'}`);
    }
    renderDeployFleet(pane, ctx);
  });

  pane.querySelector('#p7VerifyMissingBtn')?.addEventListener('click', async () => {
    if (isViewer) return;
    const res = await verifyBackupOnBackend(true, state.selectedBackupId || null);
    if (res?.offline) {
      state.lastBackupReport = {
        ok: false,
        offline: true,
        verdict: 'UNVERIFIED (Backend Offline)',
        error: 'Backend unreachable — missing artifact check requires running server.',
      };
    } else {
      state.lastBackupReport = { ...res, verdict: res?.verdict || 'FAILED_CORRUPT_OR_MISSING' };
    }
    renderDeployFleet(pane, ctx);
    showToast(res?.offline ? 'UNVERIFIED (Backend Offline).' : `Missing artifact guard returned: ${state.lastBackupReport.verdict}`);
  });

  pane.querySelector('#p7RestoreBackupBtn')?.addEventListener('click', async () => {
    if (!canRestore || !state.selectedBackupId) return;
    const scopeAck = pane.querySelector('#p7RestoreScopeConfirm')?.checked;
    if (!scopeAck) {
      showToast('Blocked: Confirm the whole-workstation restore acknowledgment checkbox first (restores ALL projects, users & sessions and signs out all active sessions).');
      return;
    }
    showToast(`Restoring ENTIRE workstation SQLite backup ${state.selectedBackupId}…`);
    const res = await restoreBackupOnBackend(state.selectedBackupId);
    if (res?.offline) {
      state.lastBackupReport = {
        ok: false,
        offline: true,
        verdict: 'UNVERIFIED (Backend Offline)',
        error: 'Backend unreachable — restore aborted.',
      };
      showToast('UNVERIFIED (Backend Offline): Restore aborted.');
    } else if (res?.ok) {
      state.lastBackupReport = { ...res, backupId: res.restoredBackupId };
      showToast(`Restored ${res.restoredBackupId} (${res.collectionsRestored} collections, ${res.projectsRestored} projects). Active sessions invalidated.`);
    } else {
      state.lastBackupReport = { ...res, verdict: res?.verdict || 'FAILED_CORRUPT_OR_MISSING' };
      showToast(res?.error || 'Restore rejected.');
    }
    renderDeployFleet(pane, ctx);
  });

  pane.querySelectorAll('[data-dr-chk]').forEach((chk) => {
    chk.addEventListener('change', () => {
      if (isViewer) { chk.checked = !chk.checked; return; }
      ws.drChecklist[chk.dataset.drChk] = chk.checked;
      saveWs(info, ctx);
      renderDeployFleet(pane, ctx);
    });
  });
}

// ---------------------------------------------------------------------------
// PART 8: Simulation / FAT / Acceptance
// ---------------------------------------------------------------------------
const FAT_CHAOS_CONTROLS = [
  { key: 'pgOffline',          label: '1. PG Outage',       desc: 'Simulate PostgreSQL offline; buffer in local WAL spool', crit: true },
  { key: 'rs485Fault',         label: '2. RS-485 Drop',     desc: 'Simulate serial bus timeout & STALE sensor quality', crit: false },
  { key: 'chillerOvertemp',    label: '3. Chiller Overtemp',desc: 'Inject thermal excursion & ISA-18.2 alarm cascade', crit: true },
  { key: 'connectionDegraded', label: '4. Degraded Net',    desc: 'Degrade SSE/LAN link & assert quality truth = STALE', crit: false },
  { key: 'collectorBrownout',  label: '5. Brownout',        desc: 'Simulate collector brownout & automatic WAL catchup', crit: true },
  { key: 'browserClosedSim',   label: '6. Browser-Closed',  desc: 'Verify headless background ingestion continues', crit: false },
  { key: 'tagSeqGapActive',    label: '7. Tag Seq Gap',     desc: 'Inject sequence gap detection flag on monotonic seq', crit: false },
];

const DELIVERY_STAGES = [
  { id: 'stg-1-survey',   label: '1. Site Survey',                    detail: 'Walk panel rooms, verify OEM models, RS-485 baud rates, IP subnets & tariff zone.' },
  { id: 'stg-2-boq',      label: '2. BOQ & Scope (Asif → Rafat)',     detail: 'Technical BOQ & register review by Asif → final commercial & governance approval by Rafat.' },
  { id: 'stg-3-install',  label: '3. Installation',                   detail: 'Mount edge IPC, wire read-only Modbus/BACnet taps, configure WinSW & local HTTPS.' },
  { id: 'stg-4-sat',      label: '4. Site Acceptance Test (SAT)',     detail: 'Verify live point mapping, >=99.5% completeness, <=0.1% billing math & 0 field writes.' },
  { id: 'stg-5-training', label: '5. Operator Training',              detail: 'Train shift operators on ISA-18.2 alarm ACK/SOPs, Bangla reports & DVR incident replay.' },
  { id: 'stg-6-restore',  label: '6. Verified Cold-Restore Backup',   detail: 'Perform real isolated cross-machine cold restore using escrowed passphrase & manifest.' },
  { id: 'stg-7-handover', label: '7. Handover & DR Binder',           detail: 'Deliver signed commissioning report, Ed25519 public key, DR binder & client sign-off.' },
];

let sboTicker = null;
let sboTickerProjectId = null;
let lastRenderedSimFatProjectId = null;

function computeDuplicateTelemetryStats(commSim) {
  const rawSamples = Array.isArray(commSim?.samples)
    ? commSim.samples
    : Array.isArray(commSim?.trendSamples)
      ? commSim.trendSamples
      : Array.isArray(commSim?.history)
        ? commSim.history
        : null;
  if (!rawSamples || rawSamples.length === 0) {
    return { measured: false, dupCount: null, sampleCount: 0, label: 'UNMEASURED (No sample set loaded)' };
  }
  const seenSeq = new Set();
  const seenTs = new Set();
  let dupCount = 0;
  for (const s of rawSamples) {
    const seqKey = s?.streamSeq ?? s?.seq;
    const tsKey = s?.tsMs;
    const dupSeq = seqKey !== undefined && seqKey !== null && seenSeq.has(seqKey);
    const dupTs = tsKey !== undefined && tsKey !== null && seenTs.has(tsKey);
    if (dupSeq || dupTs) dupCount += 1;
    if (seqKey !== undefined && seqKey !== null) seenSeq.add(seqKey);
    if (tsKey !== undefined && tsKey !== null) seenTs.add(tsKey);
  }
  return {
    measured: true,
    dupCount,
    sampleCount: rawSamples.length,
    label: `${dupCount} dupes (${rawSamples.length} measured samples)`,
  };
}

function clearSboTicker() {
  if (sboTicker) {
    clearInterval(sboTicker);
    sboTicker = null;
    sboTickerProjectId = null;
  }
}

function ensureProjectSboState(ws) {
  if (!ws.sbo || typeof ws.sbo !== 'object') {
    ws.sbo = { activeToken: null, history: [] };
  }
  if (!Array.isArray(ws.sbo.history)) ws.sbo.history = [];
  if (typeof ws.sbo.proposedValue !== 'string' && typeof ws.sbo.proposedValue !== 'number') {
    ws.sbo.proposedValue = '7.0';
  }
  if (!ws.sbo.reason) ws.sbo.reason = 'FAT Bench SBO verification (simulator only)';
  if (!Number.isFinite(Number(ws.sbo.ttlSec))) ws.sbo.ttlSec = 30;
  return ws.sbo;
}

function buildSboPointOptions(info) {
  const options = [];
  const seen = new Set();

  // 1) Writable SIM points from blueprint (SUPERVISED_SIM_WRITE with explicit bounds, verified against authoritative assets)
  const assetsMap = info.bp?.siteBlueprint?.assets || state.assets || {};
  const simPoints = Array.isArray(info.bp?.supervisedSimWritePoints) ? info.bp.supervisedSimWritePoints : [];
  for (const pt of simPoints) {
    const assetId = pt.assetId || 'SIM-001';
    if (info.hasProject && !Object.prototype.hasOwnProperty.call(assetsMap, assetId)) continue;
    const pointKey = pt.metric || 'SIM_SETPOINT';
    const key = `${assetId}::${pointKey}::SUPERVISED_SIM_WRITE`;
    if (seen.has(key)) continue;
    seen.add(key);
    const bMin = pt.writeBounds?.min ?? 0;
    const bMax = pt.writeBounds?.max ?? 100;
    const unit = pt.writeBounds?.unit || '';
    options.push({
      key,
      assetId,
      pointKey,
      accessPolicy: 'SUPERVISED_SIM_WRITE',
      bounds: { min: bMin, max: bMax, unit },
      defaultVal: String(Math.round(((bMin + bMax) / 2) * 10) / 10),
      label: `[SUPERVISED_SIM_WRITE] ${assetId} · ${pointKey} (Bounds: ${bMin}..${bMax} ${unit})`,
    });
  }

  // Fallback writable SIM point ONLY if matching authoritative asset exists in project
  if (options.length === 0) {
    const fallbackCtrl = Object.entries(assetsMap).find(([, a]) => a && (a.accessPolicy === 'SUPERVISED_SIM_WRITE' || a.kind === 'sim_controller' || a.kind === 'pump' || a.kind === 'chiller'));
    const fId = fallbackCtrl ? fallbackCtrl[0] : 'SIM-001';
    const fBounds = fallbackCtrl?.[1]?.writeBounds || { min: 0, max: 100, unit: '%' };
    options.push({
      key: `${fId}::SIM_SETPOINT::SUPERVISED_SIM_WRITE`,
      assetId: fId,
      pointKey: 'SIM_SETPOINT',
      accessPolicy: 'SUPERVISED_SIM_WRITE',
      bounds: fBounds,
      defaultVal: String(Math.round(((fBounds.min + fBounds.max) / 2) * 10) / 10),
      label: `[SUPERVISED_SIM_WRITE] ${fId} · SIM_SETPOINT (Bounds: ${fBounds.min}..${fBounds.max} ${fBounds.unit || ''})`,
    });
  }

  // 2) Read-only billing / metering / sensor points (explicitly included to verify server 403 READ_ONLY_POINT_DENIED)
  const assetsObj = info.bp?.siteBlueprint?.assets || state.assets || {};
  const roCandidates = [];
  for (const [id, a] of Object.entries(assetsObj)) {
    if (a.kind === 'incomer' || a.kind === 'feeder' || /^MTR|^INC/i.test(id)) {
      roCandidates.push({
        assetId: id,
        pointKey: 'BILLING_IMPORT_KWH',
        label: `[READ_ONLY · BILLING] ${id} · BILLING_IMPORT_KWH (${a.name || 'Meter'} — Server 403 Gate)`,
      });
      if (roCandidates.length >= 2) break;
    }
  }
  if (roCandidates.length === 0) {
    roCandidates.push({
      assetId: 'MTR-01',
      pointKey: 'BILLING_IMPORT_KWH',
      label: '[READ_ONLY · BILLING] MTR-01 · BILLING_IMPORT_KWH (Billing Meter — Server 403 Gate)',
    });
  }
  for (const ro of roCandidates) {
    const key = `${ro.assetId}::${ro.pointKey}::READ_ONLY`;
    if (seen.has(key)) continue;
    seen.add(key);
    options.push({
      key,
      assetId: ro.assetId,
      pointKey: ro.pointKey,
      accessPolicy: 'READ_ONLY',
      bounds: null,
      defaultVal: '999',
      label: ro.label,
    });
  }

  return options;
}

// ---------------------------------------------------------------------------
// NGX-3 Pinned Tuple & Capability Qualification Status Cache + Renderer
// ---------------------------------------------------------------------------
let qualCache = null;
let qualFetchInFlight = false;
let qualFetchAttempted = false;

async function fetchQualificationStatus(force = false) {
  if (qualFetchInFlight) return qualCache;
  if (!force && qualFetchAttempted && qualCache) return qualCache;
  qualFetchInFlight = true;
  qualFetchAttempted = true;
  try {
    const res = await fetch('/api/v1/qualification/status', { credentials: 'same-origin' });
    if (res.ok) {
      const data = await res.json();
      if (data && data.ok) {
        qualCache = { ...data, offline: false };
        return qualCache;
      }
    }
    qualCache = { ok: false, offline: true, status: 'ISOLATED_SEED_ONLY', activeTuple: null };
  } catch {
    qualCache = { ok: false, offline: true, status: 'ISOLATED_SEED_ONLY', activeTuple: null };
  } finally {
    qualFetchInFlight = false;
  }
  return qualCache;
}

function tierDisplayInfo(tier, lang) {
  switch (tier) {
    case 'PINNED_LOCAL_SIM_QUALIFIED':
      return { cls: 'ok', label: tr(lang, 'qual.tierPinnedSim') };
    case 'LOCAL_SQLITE_STATE':
      return { cls: 'cyan', label: tr(lang, 'qual.tierSqlite') };
    case 'SYNTHETIC_SIMULATOR':
      return { cls: 'warn', label: tr(lang, 'qual.tierSynthetic') };
    case 'SYNTHETIC_OFFLINE_AI':
      return { cls: 'warn', label: tr(lang, 'qual.tierOfflineAi') };
    default:
      return { cls: '', label: tr(lang, 'qual.tierConfigOnly') };
  }
}

function renderQualificationPanelHtml(lang) {
  const q = qualCache;
  const status = q?.status || 'ISOLATED_SEED_ONLY';
  const isQualified = status === 'PINNED_LOCAL_SIM_QUALIFIED';
  const isBlocked = Boolean(q?.upstreamBlocked || status === 'UPSTREAM_BLOCKED');
  const statusCls = isQualified ? 'ok' : (isBlocked ? 'crit' : 'warn');
  const statusLabel = isQualified
    ? tr(lang, 'qual.qualified')
    : (isBlocked ? tr(lang, 'qual.blocked') : tr(lang, 'qual.seedOnly'));

  const tupleOuter = q?.activeTuple || null;
  const tuple = tupleOuter?.activeTuple || tupleOuter || null;
  const p1 = tuple?.part1 || tuple?.db || (tuple?.dbVersion ? { version: `v${tuple.dbVersion}`, interfaceVersion: `if v${tuple.interfaceVersion || '1'}`, sha256: tuple.dbSha256 } : null);
  const p2 = tuple?.part2 || tuple?.kit || (tuple?.kitVersion ? { version: `v${tuple.kitVersion}`, interfaceVersion: `if v${tuple.interfaceVersion || '1'}`, sha256: tuple.kitSha256 } : null);
  const p3 = tuple?.part3 || tuple?.app || (tuple?.appCommit ? { commit: String(tuple.appCommit).slice(0, 7), interfaceVersion: tuple.aiMode || 'no-qwen', sha256: tuple.bundleSha256 } : null);
  const tupleParts = [
    { label: 'Part 1 · Catalog DB', data: p1 },
    { label: 'Part 2 · Connector Kit', data: p2 },
    { label: 'Part 3 · Runtime App', data: p3 },
  ];

  const ev = q?.evidenceFlags || {};
  const benchMode = q?.benchStatus?.physicalBenchMode || 'LOCKED_SIM_ONLY';
  const physIoNote = benchMode === 'BENCH_SUPERVISED_WRITE'
    ? 'unlocked SBO WRITE (physical test pending)'
    : (benchMode === 'BENCH_READ_ONLY'
        ? 'unlocked READ-ONLY (physical test pending)'
        : 'false (SIM ONLY · HW LOCKED)');
  const evRows = [
    { label: 'Same-Model Distinct Identities', val: Boolean(ev.sameModelDistinctIdentities), expected: true },
    { label: 'Mapping Revision Verified', val: Boolean(ev.mappingRevisionVerified), expected: true },
    { label: 'Disconnect / Stale Quality Verified', val: Boolean(ev.disconnectStaleQualityVerified), expected: true },
    { label: 'Operator HMI Verified', val: Boolean(ev.operatorHmiVerified), expected: true },
    { label: 'ISA-18.2 Alarm ACK Verified', val: Boolean(ev.alarmAckVerified), expected: true },
    { label: 'PDF / XLSX Exports Verified', val: Boolean(ev.pdfXlsxExportsVerified), expected: true },
    { label: 'Clean Local Restore Verified', val: Boolean(ev.cleanLocalRestoreVerified), expected: true },
    { label: 'Second-PC Restore Executed', val: Boolean(q?.secondPcRestoreExecuted), expected: false, note: 'false (not executed)' },
    { label: 'Physical Device I/O', val: Boolean(q?.physicalDeviceIO), expected: false, note: physIoNote },
  ];

  const caps = q?.moduleCapabilities && typeof q.moduleCapabilities === 'object'
    ? Object.entries(q.moduleCapabilities)
    : [];
  const rawBlockers = Array.isArray(tupleOuter?.upstreamBlockers) && tupleOuter.upstreamBlockers.length > 0
    ? tupleOuter.upstreamBlockers
    : (Array.isArray(q?.upstreamBlockers) ? q.upstreamBlockers : []);
  const blockerLines = rawBlockers.map((b) => {
    if (typeof b === 'string') return b;
    if (b && typeof b === 'object') {
      const id = b.id || b.component || 'candidate';
      const st = b.status || 'BLOCKED_UPSTREAM';
      const rsn = b.reason || '';
      return `[${st}] ${id}: ${rsn}`;
    }
    return String(b);
  });

  return `
    <!-- 5. NGX-3 Pinned Tuple & Capability Qualification Matrix -->
    <div class="panel" id="p8QualificationPanel">
      <div class="panel-head">
        <span class="pane-title">${escHtml(tr(lang, 'qual.title'))}</span>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
          <span class="chip ${statusCls}" id="p8QualStatusChip">${escHtml(statusLabel)}</span>
          <button type="button" class="btn sm" id="p8QualRefreshBtn">${escHtml(tr(lang, 'qual.refresh'))}</button>
        </div>
      </div>
      <div class="panel-body" style="display:flex;flex-direction:column;gap:10px;">
        ${q?.offline ? `
          <div style="font-size:11px;color:var(--status-warn);padding:6px 8px;border:1px solid var(--status-warn-border);background:var(--status-warn-bg);border-radius:2px;">
            ${escHtml(tr(lang, 'qual.offlineNote'))}
          </div>` : ''}
        ${q?.parseError ? `
          <div style="font-size:11px;color:var(--alarm-crit);padding:6px 8px;border:1px solid var(--alarm-crit-border);background:var(--alarm-crit-bg);border-radius:2px;">
            ${escHtml(q.parseError)}
          </div>` : ''}
        ${blockerLines.length > 0 ? `
          <div id="p8UpstreamCandidatesBox" style="font-size:10.5px;color:var(--status-warn);padding:7px 9px;border:1px solid var(--status-warn-border);background:var(--status-warn-bg);border-radius:2px;display:flex;flex-direction:column;gap:4px;">
            <strong>Upstream Candidate Status (${blockerLines.length} held / not promoted):</strong>
            ${blockerLines.map(line => `<div>• ${escHtml(line)}</div>`).join('')}
          </div>` : ''}

        <div class="p78-matrix">
          <div class="p78-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
              <strong style="font-size:11.5px;">${escHtml(tr(lang, 'qual.tupleHead'))}</strong>
              <span class="chip ${tuple ? 'cyan' : 'warn'}" style="height:18px;font-size:9px;">${tuple ? escHtml(tuple.id || tuple.tupleId || tuple.mappingRevision || 'PINNED') : 'UNATTACHED'}</span>
            </div>
            <div class="kv-table" style="font-size:10.5px;">
              ${tupleParts.map(tp => {
                const d = tp.data;
                const val = d
                  ? `${d.commit || d.version || '—'} · ${d.interfaceVersion || 'v?'} · ${String(d.sha256 || '').slice(0, 12) || 'no-sha'}`
                  : 'UNATTACHED (Isolated Seed)';
                return `<div class="kv-item"><span class="k">${escHtml(tp.label)}</span><span class="v num">${escHtml(val)}</span></div>`;
              }).join('')}
              <div class="kv-item"><span class="k">Mapping Revision</span><span class="v num">${escHtml(tuple?.mappingRevision || '— (Not Attached)')}</span></div>
              <div class="kv-item"><span class="k">State Store</span><span class="v num">${escHtml(q?.dbFile || 'ngx3-state.sqlite')} (loopback-only)</span></div>
            </div>
          </div>

          <div class="p78-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
              <strong style="font-size:11.5px;">${escHtml(tr(lang, 'qual.evidenceHead'))}</strong>
              <span class="chip warn" style="height:18px;font-size:9px;">HW LOCKED · 0 FIELD I/O</span>
            </div>
            <div class="kv-table" style="font-size:10.5px;">
              ${evRows.map(r => {
                const badgeCls = r.expected ? (r.val ? 'ok' : 'warn') : 'cyan';
                const badgeTxt = r.note || (r.val ? 'VERIFIED' : 'PENDING');
                return `<div class="kv-item"><span class="k">${escHtml(r.label)}</span><span class="v"><span class="chip ${badgeCls}" style="height:17px;font-size:8.5px;">${escHtml(badgeTxt)}</span></span></div>`;
              }).join('')}
            </div>
          </div>
        </div>

        <div>
          <div style="font-size:11px;font-weight:700;color:var(--text-secondary);margin-bottom:5px;">
            ${escHtml(tr(lang, 'qual.modulesHead'))} (${caps.length || 16})
          </div>
          <div class="table-wrap">
            <table class="data-table" style="font-size:10.5px;">
              <thead>
                <tr>
                  <th>${escHtml(tr(lang, 'qual.colModule'))}</th>
                  <th>${escHtml(tr(lang, 'qual.colWorkstream'))}</th>
                  <th>${escHtml(tr(lang, 'qual.colTier'))}</th>
                  <th>${escHtml(tr(lang, 'qual.colScope'))}</th>
                </tr>
              </thead>
              <tbody>
                ${caps.length > 0 ? caps.map(([modId, info]) => {
                  const tInfo = tierDisplayInfo(info.tier, lang);
                  return `
                    <tr>
                      <td class="num"><strong>${escHtml(modId)}</strong></td>
                      <td>${escHtml(info.workstream || '—')}</td>
                      <td><span class="chip ${tInfo.cls}" style="height:18px;font-size:9px;">${escHtml(tInfo.label)}</span></td>
                      <td style="color:var(--text-secondary);">${escHtml(info.note || '')}</td>
                    </tr>`;
                }).join('') : `
                  <tr>
                    <td colspan="4" style="color:var(--text-muted);text-align:center;">Loading qualification capability matrix from /api/v1/qualification/status…</td>
                  </tr>`}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  `;
}

export function renderSimFat(pane, ctx) {
  if (!pane) return;
  ensureP78Styles();
  const info = resolveActiveContext();
  const ws = info.ws;
  const isViewer = state.role === 'viewer';
  if (!ws.deliveryStages || typeof ws.deliveryStages !== 'object') ws.deliveryStages = {};
  if (!ws.fatFlags || typeof ws.fatFlags !== 'object') ws.fatFlags = {};
  const sbo = ensureProjectSboState(ws);

  // If active project switched from another project that still had a pending SBO token, abort it best-effort (SBO-11)
  if (lastRenderedSimFatProjectId && lastRenderedSimFatProjectId !== info.projectId) {
    const prevProj = (state.builderProjects || []).find(p => p.id === lastRenderedSimFatProjectId);
    const prevTok = prevProj?.workspaceState?.sbo?.activeToken;
    if (prevTok?.token) {
      prevProj.workspaceState.sbo.activeToken = null;
      prevProj.workspaceState.sbo.operatorApproved = false;
      abortSboTokenOnServer(prevTok.token, lastRenderedSimFatProjectId, 'Project Switch Invalidation').catch(() => {});
    }
    clearSboTicker();
  }
  lastRenderedSimFatProjectId = info.projectId;

  // Cancel any leftover SBO ticker belonging to a different project
  if (sboTicker && sboTickerProjectId !== info.projectId) {
    clearSboTicker();
  }

  const pointOptions = buildSboPointOptions(info);
  if (!sbo.selectedTargetKey || !pointOptions.some(o => o.key === sbo.selectedTargetKey)) {
    sbo.selectedTargetKey = pointOptions[0].key;
    sbo.proposedValue = pointOptions[0].defaultVal;
  }
  const activeOption = pointOptions.find(o => o.key === sbo.selectedTargetKey) || pointOptions[0];

  const now = Date.now();
  const activeTok = sbo.activeToken;
  const tokMatchesProject = Boolean(activeTok && (!activeTok.projectId || activeTok.projectId === info.projectId));
  const tokenActive = Boolean(tokMatchesProject && activeTok.token && now < Number(activeTok.expiresAtMs || 0));
  const ttlRemainingSec = tokenActive ? Math.max(0, Math.ceil((Number(activeTok.expiresAtMs) - now) / 1000)) : 0;
  if (activeTok && !tokenActive) {
    sbo.activeToken = null;
    sbo.operatorApproved = false;
    clearSboTicker();
  }

  const commSim = state.commSimByProject?.[info.projectId] || null;
  const interlockTripped = Boolean(commSim?.interlockTripped);
  const interlockReason = commSim?.interlockReason || '';

  const activeChaosCount = FAT_CHAOS_CONTROLS.filter(c => Boolean(state[c.key])).length;
  const completedStages = DELIVERY_STAGES.filter(s => Boolean(ws.deliveryStages[s.id])).length;

  const scaleMetrics = [
    { label: 'Total Synthesized Tags', current: info.counts.totalTags, target: 1000, unit: 'tags' },
    { label: 'Energy & Power Meters',  current: info.counts.meters,    target: 50,   unit: 'meters' },
    { label: 'Solar / Hybrid Inverters', current: info.counts.inverters, target: 20, unit: 'inverters' },
    { label: 'Field Process Sensors',  current: info.counts.sensors,   target: 10,   unit: 'sensors' },
  ];

  const canOperate = Boolean(!isViewer && tokenActive && sbo.operatorApproved);

  pane.innerHTML = `
    <div class="p78-wrap">
      ${renderProjectContextBanner(info, 'Part 8 · Simulation / FAT / Acceptance', 'Virtual Plant Chaos Lab, Server-Backed SBO Sim & Turnkey Delivery')}

      ${isViewer ? `
        <div class="p78-card" style="border-color:var(--status-warn);background:rgba(245,158,11,0.08);">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <strong style="color:var(--status-warn);">VIEWER READ-ONLY MODE</strong>
            <span class="chip warn">MUTATIONS DISABLED</span>
          </div>
          <div style="font-size:11px;color:var(--text-secondary);">FAT fault injection, SBO Select/Operate, interlock toggles, and delivery checklist updates require Operator, Engineer, or Admin role.</div>
        </div>` : ''}

      <!-- 1. Virtual Plant Simulator & 7 FAT Chaos Lab Controls -->
      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">1. Virtual Plant Simulator &amp; 7 FAT Chaos Lab Controls</span>
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
            <span class="chip ${activeChaosCount > 0 ? 'warn' : 'ok'}">${activeChaosCount} / 7 Faults Injected</span>
            <span class="chip cyan">WAL Backlog: ${state.walBacklog} · Seq #${state.seq}</span>
            <button type="button" class="btn sm" id="p8ResetChaosBtn" ${isViewer ? 'disabled' : ''}>Reset All 7 Flags</button>
          </div>
        </div>
        <div class="panel-body">
          <div class="p78-chaos-grid">
            ${FAT_CHAOS_CONTROLS.map((c) => {
              const on = Boolean(state[c.key]);
              return `
                <button type="button" class="p78-chaos-btn ${on ? 'on' : ''} ${on && c.crit ? 'crit' : ''}" data-chaos-key="${escHtml(c.key)}" ${isViewer ? 'disabled' : ''}>
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:4px;">
                    <strong style="font-size:11.5px;">${escHtml(c.label)}</strong>
                    <span class="chip ${on ? (c.crit ? 'crit' : 'warn') : 'ok'}" style="height:18px;font-size:9px;">${on ? 'INJECTED' : 'NORMAL'}</span>
                  </div>
                  <div style="font-size:10.5px;color:var(--text-secondary);line-height:1.3;">${escHtml(c.desc)}</div>
                </button>`;
            }).join('')}
          </div>
          ${state.browserClosedSim ? `
            <div style="margin-top:7px;font-family:var(--font-mono);font-size:10.5px;color:var(--flow-cyan);">
              Headless Browser-Closed Ingestion Counter: <strong>${state.browserClosedSamples}</strong> simulated samples logged continuously without UI open.
            </div>` : ''}
        </div>
      </div>

      <!-- 2. Server-Backed Parallel Read + Supervised Write (SBO) Simulator Workflow -->
      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">2. Server-Backed 2-Phase SBO Simulator Workflow</span>
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
            <span class="chip ${interlockTripped ? 'crit' : 'ok'}" id="p8InterlockChip">INTERLOCK: ${interlockTripped ? 'TRIPPED (409 BLOCK)' : 'CLEAR'}</span>
            <button type="button" class="btn sm ${interlockTripped ? 'ok' : ''}" id="p8InterlockToggleBtn" ${isViewer ? 'disabled' : ''}>
              ${interlockTripped ? 'Clear Sim Interlock' : 'Trip Sim Interlock'}
            </button>
            <span class="chip crit">SIMULATOR ONLY · PLC WRITES SENT: 0 · PHYSICAL TEST PENDING</span>
          </div>
        </div>
        <div class="panel-body" style="display:flex;flex-direction:column;gap:9px;">
          <div style="font-size:11px;color:var(--text-secondary);">
            Per-project server-enforced <strong>Select-Before-Operate (SBO)</strong> via <code>POST /api/v1/sbo/select</code> and <code>POST /api/v1/sbo/operate</code>.
            Select a <code>READ_ONLY</code> billing point to observe real HTTP <code>403 READ_ONLY_POINT_DENIED</code>, trip the sim interlock to observe <code>409 INTERLOCK_TRIPPED</code>, or enter an out-of-bounds value to observe <code>422 OUT_OF_BOUNDS</code>.
            Project scope: <code>${escHtml(info.projectId)}</code>.
          </div>

          ${interlockTripped ? `
            <div class="ngx-error-banner" role="alert">
              <strong>SAFETY INTERLOCK TRIPPED (SIM):</strong> ${escHtml(interlockReason || 'Manual FAT interlock trip active')} — Server will block SBO SELECT and OPERATE with HTTP <code>409 INTERLOCK_TRIPPED</code>.
            </div>` : ''}

          ${sbo.lastError ? `
            <div class="ngx-error-banner" id="p8SboErrorBanner" role="alert">
              <strong>SERVER SBO REJECTION (${escHtml(String(sbo.lastError.status || 'ERR'))} · ${escHtml(sbo.lastError.code || 'REJECTED')}):</strong>
              ${escHtml(sbo.lastError.error || 'SBO request rejected by server.')}
            </div>` : ''}

          <div class="p78-sbo-grid">
            <!-- Phase 1: SELECT -->
            <div class="p78-card">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
                <strong>Phase 1 · SELECT (Server Token + Bounds + Interlock)</strong>
                <span class="chip ${tokenActive ? 'warn' : 'cyan'}" id="p8SboTtlChip">${tokenActive ? `TOKEN ACTIVE · ${ttlRemainingSec}s TTL` : 'IDLE · NO TOKEN'}</span>
              </div>
              <div style="display:flex;flex-direction:column;gap:6px;margin-top:3px;">
                <select class="input" id="p8SboPoint" aria-label="SBO Target Point" ${isViewer ? 'disabled' : ''}>
                  ${pointOptions.map(o => `<option value="${escHtml(o.key)}" ${o.key === sbo.selectedTargetKey ? 'selected' : ''}>${escHtml(o.label)}</option>`).join('')}
                </select>
                <div style="font-size:10.5px;color:var(--text-muted);font-family:var(--font-mono);">
                  Policy: <strong style="color:${activeOption.accessPolicy === 'READ_ONLY' ? 'var(--alarm-crit)' : 'var(--status-ok)'};">${escHtml(activeOption.accessPolicy)}</strong>
                  ${activeOption.bounds ? ` · Bounds: [${activeOption.bounds.min}, ${activeOption.bounds.max}] ${escHtml(activeOption.bounds.unit)}` : ' · Billing/Metering Read-Only (Writes Denied 403)'}
                </div>
                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                  <input class="input num" id="p8SboVal" type="number" step="any" value="${escHtml(String(sbo.proposedValue))}" placeholder="Target value" aria-label="SBO Target Value" style="max-width:120px;" ${isViewer ? 'disabled' : ''}>
                  <input class="input num" id="p8SboTtl" type="number" min="5" max="120" value="${escHtml(String(sbo.ttlSec || 30))}" placeholder="TTL (s)" aria-label="SBO TTL Seconds" style="max-width:80px;" title="Token TTL seconds (5-120)" ${isViewer ? 'disabled' : ''}>
                  <input class="input" id="p8SboReason" type="text" value="${escHtml(sbo.reason)}" placeholder="Operator reason" aria-label="SBO Operator Reason" style="flex:1;min-width:140px;" ${isViewer ? 'disabled' : ''}>
                </div>
                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                  <button type="button" class="btn sm primary" id="p8SboSelectBtn" ${(isViewer || !info.projectId) ? 'disabled' : ''}>1. SELECT on Server</button>
                  <button type="button" class="btn sm" id="p8SboAbortBtn" ${(!tokenActive || isViewer || !info.projectId) ? 'disabled' : ''}>Abort / Clear Token</button>
                </div>
                ${!info.projectId ? `<div style="font-size:10.5px;color:var(--status-warn);">Create or open a Client Project first before issuing Server SBO tokens.</div>` : ''}
              </div>
              ${tokenActive ? `
                <div class="kv-table" style="margin-top:6px;">
                  <div class="kv-item"><span class="k">Token (Server-Issued)</span><span class="v" style="font-family:var(--font-mono);font-size:10px;">${escHtml(activeTok.token)}</span></div>
                  <div class="kv-item"><span class="k">Bound Actor / Role</span><span class="v">${escHtml(activeTok.actorId || state.role)} (${escHtml(activeTok.actorRole || state.role)})</span></div>
                  <div class="kv-item"><span class="k">Bound Project / Revision</span><span class="v" style="font-family:var(--font-mono);font-size:10px;">${escHtml(activeTok.projectId)} · ${escHtml(activeTok.revisionId)}</span></div>
                  <div class="kv-item"><span class="k">Bound Asset · Point</span><span class="v" style="font-family:var(--font-mono);">${escHtml(activeTok.assetId)} · ${escHtml(activeTok.pointKey)} → <strong>${escHtml(String(activeTok.targetValue))}</strong></span></div>
                  <div class="kv-item"><span class="k">Server Bounds Check</span><span class="v" style="color:var(--status-ok);">PASS [${activeTok.bounds?.min ?? '—'} .. ${activeTok.bounds?.max ?? '—'}] · PLC WRITES SENT: ${activeTok.plcWritesSent ?? 0}</span></div>
                </div>` : ''}
            </div>

            <!-- Phase 2: OPERATE -->
            <div class="p78-card">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
                <strong>Phase 2 · OPERATE (Server Verify + Sim Readback)</strong>
                <span class="chip ok">PLC WRITES SENT: 0</span>
              </div>
              <label style="display:flex;align-items:flex-start;gap:7px;font-size:11px;color:var(--text-primary);margin-top:4px;cursor:${tokenActive && !isViewer ? 'pointer' : 'not-allowed'};">
                <input type="checkbox" id="p8SboApproveChk" ${sbo.operatorApproved ? 'checked' : ''} ${(!tokenActive || isViewer) ? 'disabled' : ''} style="margin-top:2px;">
                <span>Operator Approval: Confirm server-verified SBO SIM operate on <code>${escHtml(activeTok ? `${activeTok.assetId}.${activeTok.pointKey}` : `${activeOption.assetId}.${activeOption.pointKey}`)}</code> → <code>${escHtml(String(activeTok ? activeTok.targetValue : sbo.proposedValue))}</code> (ZERO physical PLC output).</span>
              </label>
              <div style="margin-top:6px;">
                <button type="button" class="btn sm ok" id="p8SboOperateBtn" ${!canOperate ? 'disabled' : ''}>
                  2. OPERATE on Server (Sim Readback)
                </button>
              </div>
              <div style="margin-top:6px;font-size:10.5px;font-weight:700;color:var(--text-muted);text-transform:uppercase;">
                Project SBO Execution Log (${sbo.history.length} in ${escHtml(info.projectId)})
              </div>
              <div style="display:flex;flex-direction:column;gap:4px;max-height:160px;overflow-y:auto;">
                ${sbo.history.length === 0
                  ? `<div style="font-size:10.5px;color:var(--text-muted);">Run 1. SELECT on Server → tick Operator Approval → click 2. OPERATE within TTL.</div>`
                  : sbo.history.map(h => `
                    <div style="font-family:var(--font-mono);font-size:10px;padding:5px 7px;background:var(--bg-elevated);border:1px solid var(--border-hairline);border-radius:2px;">
                      <span style="color:var(--status-ok);font-weight:700;">[${escHtml(String(h.ts || '').slice(11, 19) || h.ts)}] ${escHtml(h.status || 'SIM_VERIFIED')}</span>
                      · ${escHtml(h.assetId || '')}.${escHtml(h.pointKey || h.point || '')}
                      · Readback=<strong>${escHtml(String(h.readbackValue ?? h.val ?? ''))}</strong>
                      · Actor=${escHtml(h.actorId || '')}
                      · Rev=${escHtml(h.revisionId || '')}
                      · PLC_WRITES=${h.plcWritesSent ?? 0}
                    </div>`).join('')}
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 3. Scale Qualification Tracker + 4. Turnkey Delivery Lifecycle Checklist -->
      <div class="grid-2">
        <div class="panel">
          <div class="panel-head">
            <span class="pane-title">3. Scale Qualification Tracker &amp; Golden Sim KPIs</span>
            <span class="chip cyan">TARGET: 1,000 TAGS · 50M / 20I / 10S</span>
          </div>
          <div class="panel-body" style="display:flex;flex-direction:column;gap:9px;">
            ${scaleMetrics.map(m => {
              const pct = Math.min(100, Math.round((m.current / Math.max(1, m.target)) * 100));
              const met = m.current >= m.target;
              return `
                <div>
                  <div style="display:flex;justify-content:space-between;font-size:11px;margin-bottom:3px;">
                    <span>${escHtml(m.label)}</span>
                    <span class="num" style="font-family:var(--font-mono);"><strong>${m.current.toLocaleString()}</strong> / ${m.target.toLocaleString()} ${escHtml(m.unit)} (${pct}%)</span>
                  </div>
                  <div class="p78-bar-track"><div class="p78-bar-fill ${met ? 'ok' : ''}" style="width:${pct}%;"></div></div>
                </div>`;
            }).join('')}

            <div class="kv-table" style="margin-top:4px;">
              <div class="kv-item"><span class="k">Golden Sim Completeness (Target ≥ 99.5%)</span><span class="v num" style="color:${state.completeness >= 99.5 ? 'var(--status-ok)' : 'var(--status-warn)'};font-weight:700;">${state.completeness}%</span></div>
              <div class="kv-item"><span class="k">Math Reconciliation Error (Target ≤ 0.1% FAT)</span><span class="v num" style="color:var(--flow-cyan);font-weight:700;">${state.reconciliationPct}% (sim live)</span></div>
              ${(() => {
                const dupStats = computeDuplicateTelemetryStats(commSim);
                const col = !dupStats.measured ? 'var(--status-warn)' : dupStats.dupCount === 0 ? 'var(--status-ok)' : 'var(--alarm-crit)';
                return `<div class="kv-item"><span class="k">Duplicate Telemetry Rows</span><span class="v num" id="p8DupStatVal" style="color:${col};font-weight:700;">${escHtml(dupStats.label)}</span></div>`;
              })()}
              <div class="kv-item"><span class="k">Sequence Gap Flag</span><span class="v"><span class="chip ${state.tagSeqGapActive ? 'warn' : 'ok'}" style="height:18px;font-size:9px;">${state.tagSeqGapActive ? 'GAP INJECTED' : 'MONOTONIC OK'}</span></span></div>
            </div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <span class="pane-title">4. Part 8 Turnkey Delivery Lifecycle Checklist</span>
            <span class="chip ${completedStages === DELIVERY_STAGES.length ? 'ok' : 'cyan'}">${completedStages} / ${DELIVERY_STAGES.length} Stages Complete</span>
          </div>
          <div class="panel-body" style="display:flex;flex-direction:column;gap:8px;">
            <div class="p78-bar-track">
              <div class="p78-bar-fill ok" style="width:${Math.round((completedStages / DELIVERY_STAGES.length) * 100)}%;"></div>
            </div>
            <div style="border:1px solid var(--border-subtle);border-radius:2px;background:var(--bg-0,var(--bg-input));">
              ${DELIVERY_STAGES.map(st => {
                const done = Boolean(ws.deliveryStages[st.id]);
                return `
                  <label class="p78-check-row">
                    <input type="checkbox" data-delivery-stage="${escHtml(st.id)}" ${done ? 'checked' : ''} ${isViewer ? 'disabled' : ''} style="margin-top:2px;">
                    <div style="flex:1;min-width:0;">
                      <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
                        <strong style="color:${done ? 'var(--status-ok)' : 'var(--text-primary)'};">${escHtml(st.label)}</strong>
                        <span class="chip ${done ? 'ok' : ''}" style="height:17px;font-size:8.5px;">${done ? 'CHECKED' : 'PENDING'}</span>
                      </div>
                      <div style="font-size:10.5px;color:var(--text-secondary);">${escHtml(st.detail)}</div>
                    </div>
                  </label>`;
              }).join('')}
            </div>
          </div>
        </div>
      </div>

      ${renderQualificationPanelHtml(state.lang || 'en')}
    </div>
  `;

  wireCommonBanner(pane, ctx, () => renderSimFat(pane, ctx));

  // Hydrate NGX-3 Pinned Tuple & Capability Qualification Status once if not yet fetched
  if (!qualFetchAttempted && state.serverOnline !== false) {
    fetchQualificationStatus(false).then(() => {
      if (pane.isConnected && state.activeView === 'sim-fat') {
        renderSimFat(pane, ctx);
      }
    }).catch(() => {});
  }

  pane.querySelector('#p8QualRefreshBtn')?.addEventListener('click', async () => {
    await fetchQualificationStatus(true);
    if (pane.isConnected) renderSimFat(pane, ctx);
    showToast('NGX-3 qualification status refreshed.');
  });

  // Hydrate server comm/interlock state once per project if not yet loaded
  if (info.projectId && !commSim && state.serverOnline !== false) {
    fetchProjectCommSim(info.projectId).then((res) => {
      if (res?.ok && pane.isConnected && resolveActiveContext().projectId === info.projectId) {
        const chip = pane.querySelector('#p8InterlockChip');
        if (chip && Boolean(res.interlockTripped) !== interlockTripped) {
          renderSimFat(pane, ctx);
        }
      }
    }).catch(() => {});
  }

  // Start live TTL countdown ticker if active token exists for this project
  if (tokenActive && (!sboTicker || sboTickerProjectId !== info.projectId)) {
    clearSboTicker();
    sboTickerProjectId = info.projectId;
    const boundProjectId = info.projectId;
    sboTicker = setInterval(() => {
      const chip = document.getElementById('p8SboTtlChip');
      if (!chip || resolveActiveContext().projectId !== boundProjectId) {
        clearSboTicker();
        return;
      }
      const curWs = resolveActiveContext().ws;
      const curTok = curWs?.sbo?.activeToken;
      if (!curTok || !curTok.expiresAtMs) {
        clearSboTicker();
        return;
      }
      const rem = Math.ceil((Number(curTok.expiresAtMs) - Date.now()) / 1000);
      if (rem <= 0) {
        clearSboTicker();
        curWs.sbo.activeToken = null;
        curWs.sbo.operatorApproved = false;
        saveWs(resolveActiveContext(), ctx);
        renderSimFat(pane, ctx);
        showToast('SBO Select token expired — re-run Phase 1 SELECT.');
      } else {
        chip.textContent = `TOKEN ACTIVE · ${rem}s TTL`;
      }
    }, 500);
  }

  // 7 FAT Chaos toggles (persisted both globally and per-project in ws.fatFlags)
  pane.querySelectorAll('[data-chaos-key]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (isViewer) return;
      const k = btn.dataset.chaosKey;
      state[k] = !state[k];
      ws.fatFlags[k] = state[k];
      saveWs(info, ctx);
      syncFatFlagsToBackend();
      logAudit('FAT_CHAOS_TOGGLE', k, `${k} = ${state[k]} (Part 8 FAT Lab · ${info.projectId})`);
      notify('all');
      renderSimFat(pane, ctx);
    });
  });

  pane.querySelector('#p8ResetChaosBtn')?.addEventListener('click', () => {
    if (isViewer) return;
    FAT_CHAOS_CONTROLS.forEach(c => {
      state[c.key] = false;
      ws.fatFlags[c.key] = false;
    });
    saveWs(info, ctx);
    syncFatFlagsToBackend();
    logAudit('FAT_CHAOS_RESET', info.projectId, 'Reset all 7 FAT chaos flags to NORMAL');
    notify('all');
    renderSimFat(pane, ctx);
    showToast('All 7 FAT chaos flags reset to NORMAL.');
  });

  // Safety Interlock Toggle (server-backed)
  pane.querySelector('#p8InterlockToggleBtn')?.addEventListener('click', async () => {
    if (isViewer || !info.projectId) return;
    const boundProjectId = info.projectId;
    const action = interlockTripped ? 'clear_interlock' : 'trip_interlock';
    const res = await triggerProjectCommAction(boundProjectId, {
      action,
      reason: action === 'trip_interlock' ? 'Part 8 FAT Bench Interlock Trip (Sim)' : 'Operator cleared sim interlock',
    });
    const freshInfo = resolveActiveContext();
    if (freshInfo.projectId !== boundProjectId) return;
    const freshSbo = ensureProjectSboState(freshInfo.ws);
    if (!res?.ok) {
      freshSbo.lastError = { status: res?.status || 503, code: res?.code || 'OFFLINE', error: res?.error || 'Backend unreachable — interlock state unchanged.' };
      saveWs(freshInfo, ctx);
      showToast(freshSbo.lastError.error);
    } else {
      freshSbo.lastError = null;
      saveWs(freshInfo, ctx);
      showToast(res.interlockTripped ? 'Sim Safety Interlock TRIPPED (server will return 409 on SBO).' : 'Sim Safety Interlock CLEARED.');
    }
    renderSimFat(pane, ctx);
  });

  // SBO Form bindings (per-project)
  pane.querySelector('#p8SboPoint')?.addEventListener('change', (ev) => {
    sbo.selectedTargetKey = ev.target.value;
    const opt = pointOptions.find(o => o.key === sbo.selectedTargetKey);
    if (opt) sbo.proposedValue = opt.defaultVal;
    sbo.lastError = null;
    saveWs(info, ctx);
    renderSimFat(pane, ctx);
  });
  pane.querySelector('#p8SboVal')?.addEventListener('input', (ev) => {
    sbo.proposedValue = ev.target.value;
  });
  pane.querySelector('#p8SboTtl')?.addEventListener('input', (ev) => {
    const n = Number(ev.target.value);
    if (Number.isFinite(n)) sbo.ttlSec = n;
  });
  pane.querySelector('#p8SboReason')?.addEventListener('input', (ev) => {
    sbo.reason = ev.target.value;
  });

  // Phase 1: SELECT on Server
  pane.querySelector('#p8SboSelectBtn')?.addEventListener('click', async () => {
    if (isViewer || !info.projectId) return;
    const boundProjectId = info.projectId;
    const savedFormFields = {
      selectedTargetKey: sbo.selectedTargetKey,
      proposedValue: sbo.proposedValue,
      ttlSec: sbo.ttlSec,
      reason: sbo.reason,
    };
    const opt = pointOptions.find(o => o.key === savedFormFields.selectedTargetKey) || pointOptions[0];
    const targetValue = Number(savedFormFields.proposedValue);
    if (!Number.isFinite(targetValue)) {
      sbo.lastError = { status: 422, code: 'INVALID_NUMBER', error: 'Target value must be a valid finite number.' };
      saveWs(info, ctx);
      renderSimFat(pane, ctx);
      showToast('Enter a valid numeric setpoint.');
      return;
    }
    const res = await sboSelectOnBackend({
      projectId: boundProjectId,
      assetId: opt.assetId,
      pointKey: opt.pointKey,
      targetValue,
      ttlSec: Math.max(5, Math.min(120, Number(savedFormFields.ttlSec) || 30)),
      accessPolicy: opt.accessPolicy,
    });
    const freshInfo = resolveActiveContext();
    if (freshInfo.projectId !== boundProjectId) {
      // User switched projects while SELECT was in-flight: revoke on server and never pollute new project
      if (res?.ok && res.token) {
        abortSboTokenOnServer(res.token, boundProjectId, 'Project switch during in-flight SELECT').catch(() => {});
      }
      return;
    }
    const freshSbo = ensureProjectSboState(freshInfo.ws);
    // Preserve ONLY the 4 editable form fields without overwriting fresh activeToken/history
    Object.assign(freshSbo, savedFormFields);
    if (res?.ok) {
      if (!freshSbo.activeToken && res.token) {
        freshSbo.activeToken = {
          token: res.token,
          actorId: res.actorId,
          actorRole: res.actorRole,
          projectId: res.projectId || boundProjectId,
          assetId: res.assetId || opt.assetId,
          pointKey: res.pointKey || opt.pointKey,
          targetValue: res.targetValue ?? targetValue,
          revisionId: res.revisionId,
          bounds: res.bounds,
          expiresAtMs: res.expiresAtMs,
          plcWritesSent: res.plcWritesSent ?? 0,
        };
      }
      freshSbo.lastError = null;
      freshSbo.operatorApproved = false;
      saveWs(freshInfo, ctx);
      showToast(`Server SBO Phase 1 SELECT issued (${res.token}, ${res.ttlSec}s TTL, 0 PLC writes).`);
    } else {
      freshSbo.activeToken = null;
      freshSbo.operatorApproved = false;
      freshSbo.lastError = {
        status: res?.status || 503,
        code: res?.code || (res?.offline ? 'BACKEND_OFFLINE' : 'SELECT_REJECTED'),
        error: res?.error || 'SBO SELECT rejected by server.',
      };
      saveWs(freshInfo, ctx);
      showToast(`SBO SELECT rejected (${freshSbo.lastError.status} ${freshSbo.lastError.code}): ${freshSbo.lastError.error}`);
    }
    renderSimFat(pane, ctx);
  });

  // Abort / Clear Token (server-side revocation via POST /api/v1/sbo/abort)
  pane.querySelector('#p8SboAbortBtn')?.addEventListener('click', async () => {
    if (isViewer || !info.projectId) return;
    const boundProjectId = info.projectId;
    const curSbo = ensureProjectSboState(resolveActiveContext().ws);
    const pendingTok = curSbo.activeToken?.token || sbo.activeToken?.token || null;
    const abortRes = pendingTok
      ? await abortSboTokenOnServer(pendingTok, boundProjectId, 'Operator UI Abort')
      : { ok: true };
    clearSboTicker();
    const freshInfo = resolveActiveContext();
    if (freshInfo.projectId !== boundProjectId) return;
    const freshSbo = ensureProjectSboState(freshInfo.ws);
    freshSbo.activeToken = null;
    freshSbo.operatorApproved = false;
    if (abortRes.offline) {
      freshSbo.lastError = {
        status: 503,
        code: 'SERVER_REVOCATION_UNVERIFIED',
        error: 'Client token cleared, but backend unreachable — server revocation unverified.',
      };
      saveWs(freshInfo, ctx);
      renderSimFat(pane, ctx);
      showToast('Client token cleared, but backend unreachable — server revocation unverified.');
      return;
    }
    if (!abortRes.ok) {
      freshSbo.lastError = {
        status: abortRes.status || 409,
        code: abortRes.data?.code || 'ABORT_WARNING',
        error: abortRes.data?.error || 'Client token cleared; server returned non-200 on /api/v1/sbo/abort.',
      };
      saveWs(freshInfo, ctx);
      renderSimFat(pane, ctx);
      showToast(freshSbo.lastError.error);
      return;
    }
    freshSbo.lastError = null;
    saveWs(freshInfo, ctx);
    renderSimFat(pane, ctx);
    showToast('SBO Select token revoked on server and cleared locally.');
  });

  // Operator Approval Checkbox
  pane.querySelector('#p8SboApproveChk')?.addEventListener('change', (ev) => {
    if (isViewer) { ev.target.checked = false; return; }
    const freshInfo = resolveActiveContext();
    const freshSbo = ensureProjectSboState(freshInfo.ws);
    freshSbo.operatorApproved = ev.target.checked;
    const opBtn = pane.querySelector('#p8SboOperateBtn');
    const tok = freshSbo.activeToken;
    if (opBtn) opBtn.disabled = !(tok && Date.now() < Number(tok.expiresAtMs || 0) && freshSbo.operatorApproved);
  });

  // Phase 2: OPERATE on Server
  pane.querySelector('#p8SboOperateBtn')?.addEventListener('click', async () => {
    if (isViewer || !info.projectId) return;
    const boundProjectId = info.projectId;
    const curSbo = ensureProjectSboState(resolveActiveContext().ws);
    const tok = curSbo.activeToken;
    if (!tok || !tok.token) {
      showToast('No active SBO token — run Phase 1 SELECT first.');
      return;
    }
    if (!curSbo.operatorApproved) {
      showToast('Tick Operator Approval before OPERATE.');
      return;
    }
    const res = await sboOperateOnBackend({
      token: tok.token,
      projectId: boundProjectId,
      revisionId: tok.revisionId,
      operatorApproved: true,
      reason: curSbo.reason || 'Part 8 FAT SBO verification (sim only)',
    });
    const freshInfo = resolveActiveContext();
    if (freshInfo.projectId !== boundProjectId) return;
    const freshSbo = ensureProjectSboState(freshInfo.ws);
    if (res?.ok) {
      clearSboTicker();
      freshSbo.activeToken = null;
      freshSbo.operatorApproved = false;
      freshSbo.lastError = null;
      saveWs(freshInfo, ctx);
      const rbVal = res.readbackValue ?? res.feedbackValue ?? tok.targetValue;
      showToast(`Server SBO OPERATE ${res.status || 'SIM_VERIFIED'} on ${res.assetId}.${res.pointKey} (Readback=${rbVal}, PLC WRITES SENT: ${res.plcWritesSent ?? 0}).`);
    } else {
      freshSbo.lastError = {
        status: res?.status || 503,
        code: res?.code || (res?.offline ? 'BACKEND_OFFLINE' : 'OPERATE_REJECTED'),
        error: res?.error || 'SBO OPERATE rejected by server.',
      };
      if (res?.status === 409 && /EXPIRED|CONSUMED|ABORTED|INVALID/i.test(String(res?.code || ''))) {
        clearSboTicker();
        freshSbo.activeToken = null;
        freshSbo.operatorApproved = false;
      }
      saveWs(freshInfo, ctx);
      showToast(`SBO OPERATE rejected (${freshSbo.lastError.status} ${freshSbo.lastError.code}): ${freshSbo.lastError.error}`);
    }
    renderSimFat(pane, ctx);
  });

  // Delivery Lifecycle Checklist persistence (isolated per project)
  pane.querySelectorAll('[data-delivery-stage]').forEach((chk) => {
    chk.addEventListener('change', () => {
      if (isViewer) { chk.checked = !chk.checked; return; }
      ws.deliveryStages[chk.dataset.deliveryStage] = chk.checked;
      saveWs(info, ctx);
      renderSimFat(pane, ctx);
      showToast(`Delivery stage updated for ${info.name}`);
    });
  });
}
