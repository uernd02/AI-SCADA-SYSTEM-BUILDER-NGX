// LAN Sync Module — Presentation Layer (Self-Contained Browser Widget)
// Zero imports outside modules/lan-sync/*; communicates exclusively via /api/lan-sync/* & SSE.

const SCOPES = ['catalog', 'protocols', 'projects', 'designs', 'components', 'features'];

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

async function apiFetch(url, options = {}) {
  const res = await fetch(url, {
    headers: {
      Accept: 'application/json',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...options,
  });
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

export function mountLanSyncWidget({ slotEl, doc = document, win = window }) {
  if (!slotEl || !doc) return null;

  let status = null;
  let eventSource = null;
  let bannerTimer = null;

  // 1. Topbar Pill
  const pillBtn = doc.createElement('button');
  pillBtn.type = 'button';
  pillBtn.className = 'lansync-pill';
  pillBtn.id = 'lanSyncOpenBtn';
  pillBtn.title = 'Wi-Fi Multi-Peer SQLite & Protocol Sync';
  pillBtn.innerHTML = '<span class="lansync-dot" id="lanSyncDot"></span><span id="lanSyncPillText">Wi-Fi Sync</span>';
  slotEl.replaceChildren(pillBtn);

  // 2. Modal Backdrop
  const backdrop = doc.createElement('div');
  backdrop.className = 'lansync-backdrop';
  backdrop.id = 'lanSyncBackdrop';
  backdrop.innerHTML = `
    <div class="lansync-modal" role="dialog" aria-modal="true" aria-label="Wi-Fi Multi-Peer Sync">
      <div class="lansync-head">
        <div class="lansync-head-title">
          <span class="lansync-dot" id="lsModalDot"></span>
          <span>Wi-Fi Multi-Peer Live Sync (SQLite + Protocols + Projects)</span>
        </div>
        <button type="button" class="lansync-btn" id="lsCloseBtn">Close</button>
      </div>
      <div class="lansync-body">
        <div id="lsMsg" class="lansync-msg"></div>

        <div class="lansync-card">
          <div class="lansync-card-title">This PC (Share this Wi-Fi Peer URL with teammates)</div>
          <div class="lansync-row" id="lsLocalIps">Detecting Wi-Fi IP...</div>
          <div style="margin-top:6px;font-size:11px;color:var(--text-muted,#94a3b8);" id="lsListenerState"></div>
        </div>

        <div class="lansync-card">
          <div class="lansync-card-title">Sync Configuration &amp; Security (HMAC-SHA256 · Private LAN Only)</div>
          <div class="lansync-grid">
            <div class="lansync-field">
              <label for="lsNodeName">PC Name</label>
              <input class="lansync-input" id="lsNodeName" type="text" placeholder="e.g. Riya-PC" />
            </div>
            <div class="lansync-field">
              <label for="lsSyncPort">Dedicated LAN Sync Port</label>
              <input class="lansync-input" id="lsSyncPort" type="number" min="1024" max="65535" value="4780" />
            </div>
            <div class="lansync-field">
              <label for="lsSecret">Shared Sync Secret (same on all teammates' PCs, min 8 chars)</label>
              <input class="lansync-input" id="lsSecret" type="password" placeholder="Enter shared secret..." autocomplete="off" />
            </div>
            <div class="lansync-field" style="display:flex;flex-direction:column;justify-content:flex-end;gap:6px;">
              <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                <input type="checkbox" id="lsEnabled" />
                <strong>Enable Wi-Fi Sync Listener</strong>
              </label>
              <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                <input type="checkbox" id="lsDiscovery" checked />
                <span>Auto-Discover Peers on same Wi-Fi (UDP 4781)</span>
              </label>
            </div>
          </div>
          <div style="margin-top:8px;">
            <div style="font-size:11px;color:var(--text-muted,#94a3b8);">Synced Data Scopes (Add / Edit / Delete):</div>
            <div class="lansync-scopes" id="lsScopes"></div>
          </div>
          <div class="lansync-row" style="margin-top:10px;justify-content:flex-end;">
            <button type="button" class="lansync-btn primary" id="lsSaveCfgBtn">Save &amp; Apply</button>
          </div>
        </div>

        <div class="lansync-card">
          <div class="lansync-card-title">Connected Teammate Peers (Supports 2 to 64 PCs on same Wi-Fi)</div>
          <div class="lansync-row">
            <input class="lansync-input" id="lsPeerUrl" style="flex:2;min-width:190px;" type="text" placeholder="e.g. http://192.168.1.25:4780" />
            <input class="lansync-input" id="lsPeerName" style="flex:1;min-width:110px;" type="text" placeholder="Teammate name" />
            <button type="button" class="lansync-btn primary" id="lsAddPeerBtn">Add Peer</button>
          </div>
          <div class="lansync-peer-list" id="lsPeerList"></div>
          <div class="lansync-row" style="margin-top:10px;">
            <button type="button" class="lansync-btn" id="lsSyncNowBtn">Sync Now</button>
            <button type="button" class="lansync-btn" id="lsReconcileBtn">Full Reconcile</button>
          </div>
        </div>

        <div class="lansync-card">
          <div class="lansync-card-title">Recent Sync Activity</div>
          <div class="lansync-audit" id="lsAuditLog">No sync events yet.</div>
        </div>
      </div>
    </div>
  `;
  doc.body.appendChild(backdrop);

  // 3. Live Remote Update Toast Banner
  const banner = doc.createElement('div');
  banner.className = 'lansync-banner';
  banner.id = 'lanSyncBanner';
  banner.innerHTML = `
    <span id="lsBannerText">Remote update synced over Wi-Fi</span>
    <button type="button" class="lansync-btn primary" id="lsBannerReload">Refresh View</button>
    <button type="button" class="lansync-btn" id="lsBannerDismiss">✕</button>
  `;
  doc.body.appendChild(banner);

  const $ = (id) => doc.getElementById(id);

  function showMessage(text, isError = false) {
    const box = $('lsMsg');
    if (!box) return;
    box.textContent = text;
    box.className = `lansync-msg ${isError ? 'err' : 'ok'}`;
  }

  function showBanner(text) {
    const bText = $('lsBannerText');
    if (bText) bText.textContent = text;
    banner.classList.add('show');
    if (bannerTimer) clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => banner.classList.remove('show'), 12_000);
  }

  function renderPill() {
    const dot = $('lanSyncDot');
    const txt = $('lanSyncPillText');
    const modalDot = $('lsModalDot');
    if (!status || !dot || !txt) return;

    const connectedCount = (status.peers || []).filter((p) => p.status === 'connected').length;
    const totalPeers = (status.peers || []).length;
    const active = Boolean(status.enabled && status.listener?.listening);

    dot.className = `lansync-dot ${active ? 'on' : (status.enabled ? 'warn' : '')}`;
    if (modalDot) modalDot.className = dot.className;

    if (active) {
      txt.textContent = totalPeers > 0
        ? `Wi-Fi Sync · ${connectedCount}/${totalPeers}`
        : 'Wi-Fi Sync · ON';
    } else {
      txt.textContent = 'Wi-Fi Sync · OFF';
    }
  }

  function renderModal() {
    if (!status) return;
    renderPill();

    const ipsBox = $('lsLocalIps');
    if (ipsBox) {
      const addrs = status.localAddresses || [];
      if (addrs.length === 0) {
        ipsBox.innerHTML = '<span style="color:var(--text-muted,#94a3b8);">No private Wi-Fi/LAN IPv4 detected. Connect to Wi-Fi first.</span>';
      } else {
        ipsBox.innerHTML = addrs.map((a) => `
          <span class="lansync-ip-chip">
            <span>${escapeHtml(a.interface)}: <strong>${escapeHtml(a.peerUrl)}</strong></span>
            <button type="button" class="lansync-btn" data-copy-url="${escapeHtml(a.peerUrl)}" style="height:22px;padding:0 6px;font-size:10px;">Copy</button>
          </span>
        `).join('');
      }
    }

    const listenerEl = $('lsListenerState');
    if (listenerEl) {
      listenerEl.textContent = status.listener?.listening
        ? `Listening on 0.0.0.0:${status.listener.port} · Node ID: ${status.nodeId} · Seq: ${status.latestSeq}`
        : (status.listener?.error
          ? `Listener error: ${status.listener.error}`
          : `Listener OFF · Node ID: ${status.nodeId} · Set Shared Secret and check Enable to start.`);
    }

    if ($('lsNodeName')) $('lsNodeName').value = status.nodeName || '';
    if ($('lsSyncPort')) $('lsSyncPort').value = String(status.syncPort || 4780);
    if ($('lsEnabled')) $('lsEnabled').checked = Boolean(status.enabled);
    if ($('lsDiscovery')) $('lsDiscovery').checked = Boolean(status.discoveryEnabled);
    if ($('lsSecret')) {
      $('lsSecret').placeholder = status.hasSecret
        ? 'Secret is saved (leave blank to keep existing)'
        : 'Enter shared secret (min 8 chars)...';
    }

    const scopesEl = $('lsScopes');
    if (scopesEl) {
      scopesEl.innerHTML = SCOPES.map((s) => `
        <label>
          <input type="checkbox" data-sync-scope="${s}" ${status.scopes?.[s] !== false ? 'checked' : ''} />
          <span>${s}</span>
        </label>
      `).join('');
    }

    const peerListEl = $('lsPeerList');
    if (peerListEl) {
      const peers = status.peers || [];
      if (peers.length === 0) {
        peerListEl.innerHTML = '<div style="color:var(--text-muted,#94a3b8);font-size:11px;">No teammate peers added yet. Paste teammate Wi-Fi Peer URL above (or enable Auto-Discover with the same Secret).</div>';
      } else {
        peerListEl.innerHTML = peers.map((p) => `
          <div class="lansync-peer-item">
            <div>
              <strong>${escapeHtml(p.peerName || p.peerUrl)}</strong>
              <span class="lansync-badge ${escapeHtml(p.status || 'idle')}">${escapeHtml(p.status || 'idle')}</span>
              ${p.autoDiscovered ? '<span class="lansync-badge idle">auto</span>' : ''}
              <div style="font-size:10.5px;color:var(--text-muted,#94a3b8);">
                ${escapeHtml(p.peerUrl)} · seq ${Number(p.lastRemoteSeq || 0)}
                ${p.lastError ? ` · <span style="color:#f87171;">${escapeHtml(p.lastError)}</span>` : ''}
              </div>
            </div>
            <button type="button" class="lansync-btn danger" data-remove-peer="${escapeHtml(p.peerUrl)}">Remove</button>
          </div>
        `).join('');
      }
    }

    const auditEl = $('lsAuditLog');
    if (auditEl) {
      const logs = status.recentAudit || [];
      auditEl.innerHTML = logs.length
        ? logs.slice(0, 15).map((l) => `<div>[${escapeHtml(String(l.ts || '').slice(11, 19))}] <strong>${escapeHtml(l.action)}</strong> ${escapeHtml(l.detail)}</div>`).join('')
        : 'No sync events yet.';
    }
  }

  async function refreshStatus() {
    try {
      status = await apiFetch('/api/lan-sync/status');
      renderModal();
    } catch {
      // Server may still be starting
    }
  }

  function connectSse() {
    if (eventSource) {
      try { eventSource.close(); } catch {}
    }
    try {
      const es = new win.EventSource('/api/lan-sync/events');
      es.addEventListener('lan-sync', (ev) => {
        try {
          const payload = JSON.parse(ev.data || '{}');
          if (payload.type === 'connected' && payload.status) {
            status = payload.status;
            renderPill();
          } else if (payload.type === 'remote-applied') {
            const scopes = (payload.scopes || []).join(', ');
            showBanner(`Synced ${payload.count} change(s) from ${payload.fromPeer || 'teammate'} [${scopes}]`);
            win.dispatchEvent(new CustomEvent('ngx:lan-sync-applied', { detail: payload }));
            refreshStatus();
          } else if (payload.type === 'status-changed' || payload.type === 'peers-changed' || payload.type === 'peer-discovered') {
            refreshStatus();
          }
        } catch {}
      });
      eventSource = es;
    } catch {}
  }

  // Event wiring
  pillBtn.addEventListener('click', () => {
    backdrop.classList.add('open');
    refreshStatus();
  });

  $('lsCloseBtn')?.addEventListener('click', () => backdrop.classList.remove('open'));
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) backdrop.classList.remove('open');
  });

  backdrop.addEventListener('click', async (e) => {
    const copyUrl = e.target?.getAttribute?.('data-copy-url');
    if (copyUrl) {
      try {
        await win.navigator.clipboard.writeText(copyUrl);
        showMessage(`Copied ${copyUrl}`);
      } catch {
        showMessage(`Peer URL: ${copyUrl}`);
      }
      return;
    }
    const removeUrl = e.target?.getAttribute?.('data-remove-peer');
    if (removeUrl) {
      try {
        await apiFetch('/api/lan-sync/peers', {
          method: 'DELETE',
          body: JSON.stringify({ peerUrl: removeUrl }),
        });
        showMessage(`Removed peer ${removeUrl}`);
        await refreshStatus();
      } catch (err) {
        showMessage(err.message, true);
      }
    }
  });

  $('lsSaveCfgBtn')?.addEventListener('click', async () => {
    try {
      const scopes = {};
      backdrop.querySelectorAll('[data-sync-scope]').forEach((el) => {
        scopes[el.getAttribute('data-sync-scope')] = Boolean(el.checked);
      });
      const body = {
        nodeName: $('lsNodeName')?.value || '',
        syncPort: Number($('lsSyncPort')?.value || 4780),
        enabled: Boolean($('lsEnabled')?.checked),
        discoveryEnabled: Boolean($('lsDiscovery')?.checked),
        scopes,
      };
      const secretVal = String($('lsSecret')?.value || '').trim();
      if (secretVal) body.syncSecret = secretVal;

      status = await apiFetch('/api/lan-sync/config', {
        method: 'PUT',
        body: JSON.stringify(body),
      });
      if ($('lsSecret')) $('lsSecret').value = '';
      renderModal();
      showMessage(status.enabled ? `Wi-Fi Sync active on port ${status.syncPort}` : 'Wi-Fi Sync configuration saved (OFF).');
    } catch (err) {
      showMessage(err.message, true);
    }
  });

  $('lsAddPeerBtn')?.addEventListener('click', async () => {
    try {
      const peerUrl = String($('lsPeerUrl')?.value || '').trim();
      const peerName = String($('lsPeerName')?.value || '').trim();
      const res = await apiFetch('/api/lan-sync/peers', {
        method: 'POST',
        body: JSON.stringify({ peerUrl, peerName }),
      });
      if ($('lsPeerUrl')) $('lsPeerUrl').value = '';
      if ($('lsPeerName')) $('lsPeerName').value = '';
      await refreshStatus();
      if (res.syncResult && !res.syncResult.ok) {
        showMessage(`Peer added, waiting to connect: ${res.syncResult.error}`, true);
      } else {
        showMessage(`Peer added & synced: ${res.peer?.peerUrl}`);
      }
    } catch (err) {
      showMessage(err.message, true);
    }
  });

  $('lsSyncNowBtn')?.addEventListener('click', async () => {
    try {
      const res = await apiFetch('/api/lan-sync/sync-now', {
        method: 'POST',
        body: JSON.stringify({ forceReconcile: false }),
      });
      await refreshStatus();
      showMessage(`Sync completed: pushed ${res.localOps} local op(s) across ${res.peers?.length || 0} peer(s).`);
    } catch (err) {
      showMessage(err.message, true);
    }
  });

  $('lsReconcileBtn')?.addEventListener('click', async () => {
    try {
      const res = await apiFetch('/api/lan-sync/sync-now', {
        method: 'POST',
        body: JSON.stringify({ forceReconcile: true }),
      });
      await refreshStatus();
      showMessage(`Full reconcile completed across ${res.peers?.length || 0} peer(s).`);
    } catch (err) {
      showMessage(err.message, true);
    }
  });

  $('lsBannerReload')?.addEventListener('click', () => win.location.reload());
  $('lsBannerDismiss')?.addEventListener('click', () => banner.classList.remove('show'));

  refreshStatus();
  connectSse();

  return {
    refreshStatus,
    destroy() {
      if (eventSource) {
        try { eventSource.close(); } catch {}
      }
      if (bannerTimer) clearTimeout(bannerTimer);
      backdrop.remove();
      banner.remove();
    },
  };
}
