// MERGE AI SCADA SYSTEM BUILDER — High Availability & N-Node Redundancy Module UI
// Siemens TIA Portal / WinCC RT Professional Engineering & Runtime Workbench.
// Conventions:
//   - Exports renderModule(pane, ctx) and unmountModule(pane)
//   - ZERO store imports (self-contained pane state via WeakMap)
//   - WeakMap pane state with clean SSE / timer / AbortController teardown
//   - WinCC TIA CSS tokens + winccIcon() 16x16 technical line-art SVGs (ZERO emojis)
//   - N-node generalized (arbitrary N >= 2 nodes)
//   - IEC 62443 safe: generated cluster secrets live strictly in ephemeral memory & .env helper snippets; NEVER saved to project.json

import { winccIcon } from '../../js/wincc-icons.js';

const paneStates = new WeakMap();

const REDUNDANCY_MODES = [
  { value: 'standalone', label: 'Standalone (Disabled)' },
  { value: 'hot-standby', label: 'Hot Standby (Active / Warm-Synced Standby)' },
  { value: 'warm-standby', label: 'Warm Standby (Cold Standby Activation)' },
  { value: 'active-active', label: 'Active-Active (Deterministic Device Sharding)' },
];

const FAILBACK_POLICIES = [
  { value: 'manual', label: 'Manual Operator Failback (Recommended)' },
  { value: 'delayed-auto', label: 'Delayed Auto-Failback (Hold-Down)' },
];

const POLLING_POLICIES = [
  { value: 'active-only', label: 'Active Owner Only (Single PLC Connection)' },
  { value: 'standby-passive', label: 'Standby Passive Read (Hot Read-Only)' },
];

const DB_TOPOLOGIES = [
  { value: 'local-sqlite-replicated', label: 'Local node:sqlite WAL + LAN Peer Replication (100% Offline)' },
  { value: 'shared-postgres', label: 'Shared PostgreSQL (On-Prem LAN / VPS / AWS / Azure)' },
  { value: 'edge-sqlite-cloud-sync', label: 'Edge Local node:sqlite/PG + Cloud Async Sync (VPS / AWS / Azure)' },
];

const CLOUD_SYNC_PROVIDERS = [
  { value: 'none', label: 'None (Local Edge Only — Pause Cloud Sync)' },
  { value: 'postgres', label: 'Cloud PostgreSQL (VPS / AWS RDS / Azure PG via .env)' },
  { value: 'http-api', label: 'Cloud HTTPS Ingest API' },
];

const WITNESS_MODES = [
  { value: 'none', label: 'None (Use 3+ Odd Nodes for Native Quorum)' },
  { value: 'http-witness', label: 'HTTP Witness Server (Recommended for 2-Node HA)' },
  { value: 'gateway-tcp', label: 'Industrial Gateway TCP Reachability Check' },
  { value: 'pg-lease', label: 'PostgreSQL Advisory / Lease Table Witness' },
];

function escHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function deepClone(obj) {
  try {
    return JSON.parse(JSON.stringify(obj));
  } catch {
    return {};
  }
}

function defaultClientConfig() {
  return {
    enabled: false,
    mode: 'standalone',
    clusterId: 'cluster-default',
    heartbeatIntervalMs: 1000,
    failoverTimeoutMs: 4000,
    failbackPolicy: 'manual',
    failbackHoldDownMs: 60000,
    clockDriftWarnMs: 1000,
    pollingPolicy: 'active-only',
    dbTopology: 'local-sqlite-replicated',
    secretEnvVar: 'REDUNDANCY_CLUSTER_SECRET',
    nodes: [],
    witness: {
      mode: 'none',
      url: '',
      host: '',
      port: 0,
      timeoutMs: 1500,
      secretEnvVar: 'REDUNDANCY_WITNESS_SECRET',
    },
    health: {
      minHealthyScore: 60,
      degradedScore: 80,
      maxDiskUsedRatio: 0.95,
      maxEventLoopLagMs: 500,
    },
    sharding: {
      deviceAssignments: {},
    },
    storeAndForward: {
      enabled: true,
      maxBufferBytes: 50 * 1024 * 1024,
      maxItems: 50000,
      backfillBatchSize: 200,
      backfillIntervalMs: 1000,
    },
    clientLoadBalancing: {
      routeReadOnlyToStandby: false,
    },
    security: {
      replayWindowMs: 30000,
      secretEnvVar: 'REDUNDANCY_CLUSTER_SECRET',
    },
    cloudSync: {
      enabled: false,
      provider: 'none', // 'none' | 'http-api' | 'postgres'
      targetUrl: '', // HTTPS API URL when provider === 'http-api'
      tokenEnvVar: 'REDUNDANCY_CLOUD_SYNC_TOKEN',
      databaseUrlEnvVar: 'REDUNDANCY_CLOUD_DATABASE_URL',
      flushIntervalMs: 5000,
      batchSize: 200,
      allowInsecureHttp: false,
    },
  };
}

function normalizeCloudSyncConfig(rawCs, fallback) {
  const src = rawCs && typeof rawCs === 'object' ? rawCs : {};
  const rawProvider = String(src.provider || fallback.provider || 'none').trim();
  const provider = rawProvider === 'http-api' || rawProvider === 'postgres' ? rawProvider : 'none';
  return {
    enabled: Boolean(src.enabled),
    provider,
    targetUrl: String(src.targetUrl || ''),
    tokenEnvVar: String(src.tokenEnvVar || fallback.tokenEnvVar).trim() || fallback.tokenEnvVar,
    databaseUrlEnvVar: String(src.databaseUrlEnvVar || fallback.databaseUrlEnvVar).trim() || fallback.databaseUrlEnvVar,
    flushIntervalMs: Number.isFinite(Number(src.flushIntervalMs))
      ? Math.max(1000, Math.min(300000, Math.trunc(Number(src.flushIntervalMs))))
      : fallback.flushIntervalMs,
    batchSize: Number.isFinite(Number(src.batchSize))
      ? Math.max(10, Math.min(2000, Math.trunc(Number(src.batchSize))))
      : fallback.batchSize,
    allowInsecureHttp: Boolean(src.allowInsecureHttp),
  };
}

function normalizeDraftConfig(raw) {
  const base = defaultClientConfig();
  if (!raw || typeof raw !== 'object') return base;
  return {
    ...base,
    ...raw,
    nodes: Array.isArray(raw.nodes)
      ? raw.nodes.map((n, idx) => ({
          id: String(n?.id || `node-${idx + 1}`),
          name: String(n?.name || n?.id || `Node ${idx + 1}`),
          priority: Number.isFinite(Number(n?.priority)) ? Math.trunc(Number(n.priority)) : (idx + 1) * 10,
          baseUrl: String(n?.baseUrl || ''),
          syncUrl: String(n?.syncUrl || ''),
          group: String(n?.group || ''),
        }))
      : [],
    witness: {
      ...base.witness,
      ...(raw.witness && typeof raw.witness === 'object' ? raw.witness : {}),
    },
    health: {
      ...base.health,
      ...(raw.health && typeof raw.health === 'object' ? raw.health : {}),
    },
    sharding: {
      deviceAssignments:
        raw.sharding && raw.sharding.deviceAssignments && typeof raw.sharding.deviceAssignments === 'object'
          ? deepClone(raw.sharding.deviceAssignments)
          : {},
    },
    storeAndForward: {
      ...base.storeAndForward,
      ...(raw.storeAndForward && typeof raw.storeAndForward === 'object' ? raw.storeAndForward : {}),
    },
    clientLoadBalancing: {
      ...base.clientLoadBalancing,
      ...(raw.clientLoadBalancing && typeof raw.clientLoadBalancing === 'object' ? raw.clientLoadBalancing : {}),
    },
    security: {
      ...base.security,
      ...(raw.security && typeof raw.security === 'object' ? raw.security : {}),
    },
    cloudSync: normalizeCloudSyncConfig(raw.cloudSync, base.cloudSync),
  };
}

function sanitizeConfigForSave(draft) {
  const cleanNodes = (Array.isArray(draft.nodes) ? draft.nodes : []).map((n, idx) => {
    const entry = {
      id: String(n.id || '').trim(),
      name: String(n.name || n.id || `Node ${idx + 1}`).trim(),
      priority: Math.max(1, Math.min(1000, Math.trunc(Number(n.priority) || (idx + 1) * 10))),
      baseUrl: String(n.baseUrl || '').trim(),
    };
    const syncUrl = String(n.syncUrl || '').trim();
    if (syncUrl) entry.syncUrl = syncUrl;
    const group = String(n.group || '').trim();
    if (group) entry.group = group;
    return entry;
  });

  const cleanAssignments = {};
  const rawAssign = draft.sharding?.deviceAssignments || {};
  for (const [devId, entry] of Object.entries(rawAssign)) {
    const pref = String(entry?.preferredNodeId || '').trim();
    if (!pref) continue;
    const order = Array.isArray(entry?.failoverOrder)
      ? entry.failoverOrder.map((s) => String(s || '').trim()).filter(Boolean)
      : [];
    cleanAssignments[devId] = {
      preferredNodeId: pref,
      ...(order.length > 0 ? { failoverOrder: order } : {}),
    };
  }

  const secretEnvVar = String(draft.security?.secretEnvVar || draft.secretEnvVar || 'REDUNDANCY_CLUSTER_SECRET').trim() || 'REDUNDANCY_CLUSTER_SECRET';
  const witnessMode = String(draft.witness?.mode || 'none');
  const witness = {
    mode: witnessMode,
    url: witnessMode === 'http-witness' ? String(draft.witness?.url || '').trim() : '',
    host: witnessMode === 'gateway-tcp' ? String(draft.witness?.host || '').trim() : '',
    port: witnessMode === 'gateway-tcp' ? Math.max(1, Math.min(65535, Math.trunc(Number(draft.witness?.port) || 502))) : 0,
    timeoutMs: Math.max(200, Math.min(10000, Math.trunc(Number(draft.witness?.timeoutMs) || 1500))),
    secretEnvVar: String(draft.witness?.secretEnvVar || 'REDUNDANCY_WITNESS_SECRET').trim() || 'REDUNDANCY_WITNESS_SECRET',
  };

  const rawCloud = draft.cloudSync && typeof draft.cloudSync === 'object' ? draft.cloudSync : {};
  const cloudProvider = ['none', 'http-api', 'postgres'].includes(String(rawCloud.provider || '').trim())
    ? String(rawCloud.provider).trim()
    : 'none';
  // Strictly secret-free cloudSync payload (env var names only — zero raw tokens/passwords/connection strings)
  const cloudSync = {
    enabled: Boolean(rawCloud.enabled),
    provider: cloudProvider,
    targetUrl: cloudProvider === 'http-api' ? String(rawCloud.targetUrl || '').trim() : '',
    tokenEnvVar: String(rawCloud.tokenEnvVar || 'REDUNDANCY_CLOUD_SYNC_TOKEN').trim() || 'REDUNDANCY_CLOUD_SYNC_TOKEN',
    databaseUrlEnvVar: String(rawCloud.databaseUrlEnvVar || 'REDUNDANCY_CLOUD_DATABASE_URL').trim() || 'REDUNDANCY_CLOUD_DATABASE_URL',
    flushIntervalMs: Math.max(1000, Math.min(300000, Math.trunc(Number(rawCloud.flushIntervalMs) || 5000))),
    batchSize: Math.max(10, Math.min(2000, Math.trunc(Number(rawCloud.batchSize) || 200))),
    allowInsecureHttp: Boolean(rawCloud.allowInsecureHttp),
  };

  return {
    enabled: Boolean(draft.enabled),
    mode: draft.enabled ? (draft.mode === 'standalone' ? 'hot-standby' : String(draft.mode || 'hot-standby')) : String(draft.mode || 'standalone'),
    clusterId: String(draft.clusterId || '').trim() || 'cluster-default',
    heartbeatIntervalMs: Math.max(200, Math.min(10000, Math.trunc(Number(draft.heartbeatIntervalMs) || 1000))),
    failoverTimeoutMs: Math.max(1000, Math.min(60000, Math.trunc(Number(draft.failoverTimeoutMs) || 4000))),
    failbackPolicy: String(draft.failbackPolicy || 'manual'),
    failbackHoldDownMs: Math.max(5000, Math.min(3600000, Math.trunc(Number(draft.failbackHoldDownMs) || 60000))),
    clockDriftWarnMs: Math.max(100, Math.min(60000, Math.trunc(Number(draft.clockDriftWarnMs) || 1000))),
    pollingPolicy: String(draft.pollingPolicy || 'active-only'),
    dbTopology: String(draft.dbTopology || 'local-sqlite-replicated'),
    secretEnvVar,
    nodes: cleanNodes,
    witness,
    health: {
      minHealthyScore: Math.max(10, Math.min(95, Number(draft.health?.minHealthyScore) || 60)),
      degradedScore: Math.max(20, Math.min(99, Number(draft.health?.degradedScore) || 80)),
      maxDiskUsedRatio: Math.max(0.5, Math.min(0.99, Number(draft.health?.maxDiskUsedRatio) || 0.95)),
      maxEventLoopLagMs: Math.max(50, Math.min(10000, Number(draft.health?.maxEventLoopLagMs) || 500)),
    },
    sharding: {
      deviceAssignments: cleanAssignments,
    },
    storeAndForward: {
      enabled: draft.storeAndForward?.enabled !== false,
      maxBufferBytes: Math.max(1024 * 1024, Math.min(2 * 1024 * 1024 * 1024, Math.trunc(Number(draft.storeAndForward?.maxBufferBytes) || 50 * 1024 * 1024))),
      maxItems: Math.max(100, Math.min(500000, Math.trunc(Number(draft.storeAndForward?.maxItems) || 50000))),
      backfillBatchSize: Math.max(10, Math.min(2000, Math.trunc(Number(draft.storeAndForward?.backfillBatchSize) || 200))),
      backfillIntervalMs: Math.max(200, Math.min(60000, Math.trunc(Number(draft.storeAndForward?.backfillIntervalMs) || 1000))),
    },
    clientLoadBalancing: {
      routeReadOnlyToStandby: Boolean(draft.clientLoadBalancing?.routeReadOnlyToStandby),
    },
    security: {
      replayWindowMs: Math.max(5000, Math.min(120000, Math.trunc(Number(draft.security?.replayWindowMs) || 30000))),
      secretEnvVar,
    },
    cloudSync,
  };
}

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return String(ts);
  return d.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function formatDateTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return String(ts);
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

function extractPortFromUrl(rawUrl, fallback = '4800') {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    if (parsed.port) return parsed.port;
    return parsed.protocol === 'https:' ? '443' : '80';
  } catch {
    return fallback;
  }
}

function randomSlugId() {
  const arr = new Uint8Array(6);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(arr);
  } else {
    for (let i = 0; i < arr.length; i += 1) arr[i] = Math.floor(Math.random() * 256);
  }
  return `cluster-${Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

async function copyTextToClipboard(text) {
  if (navigator?.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  document.execCommand('copy');
  ta.remove();
}

async function apiJson(url, options = {}) {
  const res = await fetch(url, { credentials: 'same-origin', cache: 'no-store', ...options });
  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  if (!res.ok || data.ok === false) {
    const err = new Error(data.error || `Request failed (HTTP ${res.status})`);
    err.status = res.status;
    err.code = data.code || '';
    err.data = data;
    throw err;
  }
  return data;
}

function healthModeVisuals(clusterHealthMode) {
  switch (String(clusterHealthMode || 'STANDALONE').toUpperCase()) {
    case 'REDUNDANT_HEALTHY':
      return { cls: 'ok', icon: 'check', label: 'REDUNDANT HEALTHY', desc: 'Cluster has full quorum and ready hot standby failover protection.' };
    case 'DEGRADED_SIMPLEX':
      return { cls: 'warn', icon: 'warning', label: 'DEGRADED SIMPLEX', desc: 'Running without full standby redundancy. Inspect offline or degraded peer nodes.' };
    case 'SYNCING':
      return { cls: 'info', icon: 'refresh', label: 'SYNCING / CATCH-UP', desc: 'Local node is synchronizing runtime state snapshot from active leader.' };
    case 'SPLIT_BRAIN_FENCED':
      return { cls: 'crit', icon: 'error', label: 'SPLIT-BRAIN FENCED', desc: 'Node is fenced (writes and PLC polling blocked) to prevent split-brain.' };
    default:
      return { cls: 'offline', icon: 'info', label: 'STANDALONE', desc: 'High Availability clustering is disabled or running in single-node mode.' };
  }
}

function nodeStateBadge(state) {
  switch (String(state || '').toUpperCase()) {
    case 'ACTIVE_LEADER':
      return { cls: 'ok', label: 'ACTIVE LEADER' };
    case 'STANDBY_READY':
      return { cls: 'info', label: 'STANDBY READY' };
    case 'SYNCING':
      return { cls: 'warn', label: 'SYNCING' };
    case 'FENCED':
      return { cls: 'crit', label: 'FENCED' };
    case 'OFFLINE':
      return { cls: 'crit', label: 'OFFLINE' };
    case 'STANDALONE':
      return { cls: 'offline', label: 'STANDALONE' };
    default:
      return { cls: 'offline', label: String(state || 'UNKNOWN').toUpperCase() };
  }
}

function healthBarColor(score) {
  const n = Number(score || 0);
  if (n >= 80) return 'var(--status-ok, #1f7a3e)';
  if (n >= 60) return 'var(--status-warn, #b8610d)';
  return 'var(--alarm-crit, #c42b2b)';
}

function ensureScopedStyles(pane) {
  if (pane.querySelector('style[data-redundancy-style="1"]')) return;
  const style = document.createElement('style');
  style.setAttribute('data-redundancy-style', '1');
  style.textContent = `
    .rd-root {
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-width: 0;
      padding-bottom: 12px;
      font-family: var(--font-sans, "Segoe UI", Tahoma, Arial, sans-serif);
      font-size: 11.5px;
      color: var(--text-primary, #1b222c);
    }
    .rd-mono {
      font-family: var(--font-mono, Consolas, "Courier New", monospace);
    }
    .rd-muted {
      color: var(--text-muted, #596678);
      font-size: 11px;
    }
    .rd-inline {
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }
    .rd-subbar {
      border: 1px solid var(--border-strong, #7d8898);
      background: var(--tia-toolbar-bg, linear-gradient(180deg, #eef1f6 0%, #dce3ed 100%));
      border-radius: 1px;
    }
    .rd-title {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      font-weight: 700;
      color: var(--text-primary, #1b222c);
    }
    .rd-sep {
      width: 1px;
      height: 16px;
      background: var(--border-subtle, #a4afbe);
      margin: 0 3px;
      flex-shrink: 0;
    }
    .rd-health-banner {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
      padding: 8px 11px;
      background: var(--bg-elevated, #ffffff);
      border: 1px solid var(--border-subtle, #a4afbe);
      border-left: 4px solid var(--flow-cyan, #2d5991);
      border-radius: 1px;
    }
    .rd-health-banner.ok {
      background: var(--status-ok-bg, #e6f4ea);
      border-color: var(--status-ok-border, #7ec495);
      border-left-color: var(--status-ok, #1f7a3e);
    }
    .rd-health-banner.warn {
      background: var(--status-warn-bg, #fdf2e3);
      border-color: var(--status-warn-border, #df9a4c);
      border-left-color: var(--status-warn, #b8610d);
    }
    .rd-health-banner.crit {
      background: var(--alarm-crit-bg, #fceaea);
      border-color: var(--alarm-crit-border, #df8686);
      border-left-color: var(--alarm-crit, #c42b2b);
    }
    .rd-health-banner.info {
      background: var(--flow-cyan-bg, #cde1f8);
      border-color: var(--flow-cyan-border, #76a3d8);
      border-left-color: var(--flow-cyan, #2d5991);
    }
    .rd-health-banner.offline {
      background: var(--bg-panel, #f4f6f9);
      border-color: var(--border-subtle, #a4afbe);
      border-left-color: var(--border-strong, #7d8898);
    }
    .rd-kpi-grid {
      display: grid;
      grid-template-columns: repeat(6, minmax(0, 1fr));
      gap: 6px;
    }
    @media (max-width: 1120px) {
      .rd-kpi-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
    }
    @media (max-width: 680px) {
      .rd-kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
    .rd-kpi-card {
      padding: 6px 8px;
      background: var(--bg-panel, #f4f6f9);
      border: 1px solid var(--border-subtle, #a4afbe);
      border-radius: 1px;
      min-width: 0;
    }
    .rd-kpi-k {
      font-size: 9.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--text-muted, #596678);
      margin-bottom: 2px;
    }
    .rd-kpi-v {
      font-size: 12.5px;
      font-weight: 700;
      color: var(--text-primary, #1b222c);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .rd-kpi-sub {
      font-size: 10px;
      color: var(--text-secondary, #364252);
      margin-top: 2px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .rd-score-wrap {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 96px;
    }
    .rd-score-bar {
      flex: 1;
      height: 8px;
      background: var(--bg-panel, #f4f6f9);
      border: 1px solid var(--border-subtle, #a4afbe);
      border-radius: 1px;
      overflow: hidden;
    }
    .rd-score-fill {
      height: 100%;
      transition: width 160ms ease;
    }
    .rd-table-wrap {
      overflow-x: auto;
      border: 1px solid var(--border-subtle, #a4afbe);
      background: var(--bg-elevated, #ffffff);
    }
    .rd-table-wrap .tia-grid {
      border: none;
    }
    .rd-events-wrap {
      max-height: 240px;
      overflow: auto;
      border: 1px solid var(--border-subtle, #a4afbe);
      background: var(--bg-elevated, #ffffff);
    }
    .rd-events-wrap .tia-grid {
      border: none;
    }
    .rd-events-wrap thead th {
      position: sticky;
      top: 0;
      z-index: 2;
    }
    .rd-form-grid-4 {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 8px;
    }
    .rd-form-grid-3 {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 8px;
    }
    .rd-form-grid-2 {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
    }
    @media (max-width: 960px) {
      .rd-form-grid-4 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .rd-form-grid-3 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
    @media (max-width: 620px) {
      .rd-form-grid-4, .rd-form-grid-3, .rd-form-grid-2 { grid-template-columns: 1fr; }
    }
    .rd-field-lbl {
      display: block;
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.03em;
      color: var(--text-secondary, #364252);
      margin-bottom: 3px;
    }
    .rd-check-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 24px;
      padding: 0 9px;
      background: var(--bg-elevated, #ffffff);
      border: 1px solid var(--border-strong, #7d8898);
      border-radius: 1px;
      font-size: 11px;
      font-weight: 600;
      color: var(--text-primary, #1b222c);
      cursor: pointer;
      user-select: none;
    }
    .rd-check-pill.is-on {
      background: var(--status-ok-bg, #e6f4ea);
      border-color: var(--status-ok-border, #7ec495);
      color: var(--status-ok, #1f7a3e);
    }
    .rd-check-pill input[type="checkbox"] {
      margin: 0;
      accent-color: var(--flow-cyan, #2d5991);
      cursor: pointer;
    }
    .rd-cell-inp {
      height: 22px !important;
      font-size: 11px !important;
      padding: 2px 5px !important;
    }
    .rd-confirm-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      margin-top: 8px;
      padding: 7px 9px;
      background: var(--status-warn-bg, #fdf2e3);
      border: 1px solid var(--status-warn-border, #df9a4c);
      border-left: 3px solid var(--status-warn, #b8610d);
      border-radius: 1px;
    }
    .rd-env-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
      gap: 8px;
      margin-top: 8px;
    }
    .rd-env-card {
      border: 1px solid var(--border-subtle, #a4afbe);
      background: var(--bg-panel, #f4f6f9);
      border-radius: 1px;
      display: flex;
      flex-direction: column;
    }
    .rd-env-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 4px 8px;
      background: var(--tia-chrome-alt, #e8edf4);
      border-bottom: 1px solid var(--border-subtle, #a4afbe);
      font-size: 10.5px;
      font-weight: 700;
      color: var(--text-secondary, #364252);
    }
    .rd-env-pre {
      margin: 0;
      padding: 7px 8px;
      font-family: var(--font-mono, Consolas, "Courier New", monospace);
      font-size: 10.5px;
      line-height: 1.45;
      color: var(--text-primary, #1b222c);
      background: var(--bg-elevated, #ffffff);
      overflow-x: auto;
      white-space: pre;
    }
    .rd-action-bar {
      position: sticky;
      bottom: 0;
      z-index: 15;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      padding: 7px 10px;
      background: var(--tia-toolbar-bg, linear-gradient(180deg, #eef1f6 0%, #d9e0ea 100%));
      border: 1px solid var(--border-strong, #7d8898);
      border-radius: 1px;
      box-shadow: 0 -2px 8px rgba(27, 34, 44, 0.08);
    }
    .rd-ctrl-row {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .rd-url-cell {
      display: flex;
      align-items: center;
      gap: 4px;
      min-width: 230px;
    }
    .rd-url-cell .rd-cell-inp {
      flex: 1;
      min-width: 145px;
    }
    .rd-detect-btn {
      flex-shrink: 0;
      height: 22px !important;
      padding: 0 6px !important;
      font-size: 10.5px !important;
      white-space: nowrap;
    }
    .rd-nic-picker {
      display: flex;
      flex-direction: column;
      gap: 6px;
      margin-top: 7px;
      padding: 7px 9px;
      background: var(--flow-cyan-bg, #cde1f8);
      border: 1px solid var(--flow-cyan-border, #76a3d8);
      border-left: 3px solid var(--flow-cyan, #2d5991);
      border-radius: 1px;
    }
    .rd-nic-picker-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      font-size: 11px;
      font-weight: 600;
      color: var(--text-primary, #1b222c);
    }
    .rd-nic-chips {
      display: flex;
      align-items: center;
      gap: 5px;
      flex-wrap: wrap;
    }
    .rd-nic-chip {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      height: 23px;
      padding: 0 8px;
      background: var(--bg-elevated, #ffffff);
      border: 1px solid var(--border-strong, #7d8898);
      border-radius: 1px;
      font-size: 11px;
      color: var(--text-primary, #1b222c);
      cursor: pointer;
    }
    .rd-nic-chip:hover {
      border-color: var(--flow-cyan, #2d5991);
      background: var(--bg-panel, #f4f6f9);
    }
    .rd-nic-chip.is-active {
      background: var(--status-ok-bg, #e6f4ea);
      border-color: var(--status-ok-border, #7ec495);
      color: var(--status-ok, #1f7a3e);
      font-weight: 700;
    }
    .rd-table-hint {
      margin-top: 6px;
      font-size: 10.5px;
      color: var(--text-secondary, #364252);
      line-height: 1.4;
    }
  `;
  pane.appendChild(style);
}

/**
 * Clean up SSE stream, polling timers, AbortController, ephemeral secrets, event listeners, and pane state.
 * @param {HTMLElement} pane
 */
export function unmountModule(pane) {
  if (!pane) return;
  const st = paneStates.get(pane);
  if (!st) return;
  st.mounted = false;
  st.generatedClusterSecret = '';
  st.generatedWitnessSecret = '';
  if (st.onOriginSwitched && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
    window.removeEventListener('redundancy:origin-switched', st.onOriginSwitched);
    st.onOriginSwitched = null;
  }
  if (st.eventSource) {
    try {
      st.eventSource.close();
    } catch {
      // Ignore SSE close errors
    }
    st.eventSource = null;
  }
  if (st.pollTimer) {
    clearInterval(st.pollTimer);
    st.pollTimer = null;
  }
  if (st.eventsTimer) {
    clearInterval(st.eventsTimer);
    st.eventsTimer = null;
  }
  if (st.copyTimer) {
    clearTimeout(st.copyTimer);
    st.copyTimer = null;
  }
  if (st.abortController) {
    try {
      st.abortController.abort();
    } catch {
      // Ignore abort errors
    }
    st.abortController = null;
  }
  paneStates.delete(pane);
}

/**
 * Render and mount the High Availability & N-Node Redundancy module inside the target pane.
 * @param {HTMLElement} pane
 * @param {Record<string, any>} [ctx]
 */
export async function renderModule(pane, ctx = {}) {
  if (!pane) return;
  unmountModule(pane);

  const isStandalone = ctx?.mode === 'standalone';
  const isAdmin = Boolean(ctx?.isAdmin === true || String(ctx?.role || ctx?.user?.role || '').toLowerCase() === 'admin');
  const canEditTopology = Boolean(isAdmin);
  const projectId = String(ctx?.projectId || ctx?.getProjectId?.() || '').trim();
  const apiBase = String(ctx?.apiBase || '/api/modules/redundancy').replace(/\/$/, '');

  const st = {
    mounted: true,
    isStandalone,
    isAdmin,
    canEditTopology,
    projectId,
    apiBase,
    ctx,
    activeTab: (isStandalone || !canEditTopology) ? 'live' : 'topology',
    loading: true,
    saving: false,
    actionBusy: false,
    dirty: false,
    banner: null, // { type: 'ok' | 'warn' | 'crit' | 'info', text: string }
    status: null,
    configHash: '',
    secretConfigured: false,
    witnessSecretConfigured: false,
    draft: defaultClientConfig(),
    devices: [], // { id, name, protocol }
    events: [],
    selectedSwitchoverNodeId: '',
    pendingConfirm: null, // { action: 'switchover' | 'failback', targetNodeId?: string }
    // Ephemeral browser memory ONLY — NEVER sent in POST /config or stored in project.json!
    generatedClusterSecret: '',
    generatedWitnessSecret: '',
    copiedEnvKey: '',
    copyTimer: null,
    // 1-click local LAN IP detection state (ephemeral UI state)
    detectedNetwork: null, // Cached GET /network-interfaces payload
    detectingNetwork: false,
    activeNicPickerNodeIdx: null, // Active row index showing inline multi-NIC picker
    streamState: isStandalone ? 'connecting' : 'builder', // 'sse' | 'polling' | 'connecting' | 'builder'
    eventSource: null,
    pollTimer: null,
    eventsTimer: null,
    onOriginSwitched: null,
    liveShellMounted: false,
    lastSwitchTargetSig: '__INIT__',
    abortController: new AbortController(),
  };
  paneStates.set(pane, st);

  pane.innerHTML = '';
  ensureScopedStyles(pane);

  const root = document.createElement('div');
  root.className = 'rd-root';
  pane.appendChild(root);

  function setBanner(type, text) {
    const allowed = type === 'ok' || type === 'warn' || type === 'crit' || type === 'info' ? type : 'info';
    st.banner = text ? { type: allowed, text: String(text) } : null;
  }

  function renderAlertBannerSlot() {
    const slot = root.querySelector('[data-rd-alert-banner-slot]');
    if (!slot) return;
    slot.innerHTML = renderBannerHtml();
    slot.querySelector('[data-rd-dismiss-banner]')?.addEventListener('click', () => {
      setBanner(null, '');
      renderAlertBannerSlot();
    });
  }

  function qsProject() {
    return st.projectId ? `?projectId=${encodeURIComponent(st.projectId)}` : '';
  }

  function closeEventSourceCleanly() {
    if (st.eventSource) {
      try {
        st.eventSource.close();
      } catch {
        // Ignore close error
      }
      st.eventSource = null;
    }
  }

  function stopLiveStreams() {
    closeEventSourceCleanly();
    if (st.pollTimer) {
      clearInterval(st.pollTimer);
      st.pollTimer = null;
    }
    if (st.eventsTimer) {
      clearInterval(st.eventsTimer);
      st.eventsTimer = null;
    }
  }

  async function fetchStatusOnce() {
    if (!st.mounted) return;
    try {
      const data = await apiJson(`${st.apiBase}/status${qsProject()}`, {
        signal: st.abortController?.signal,
      });
      if (!st.mounted) return;
      st.status = data;
      if (st.activeTab === 'live') {
        renderLiveDynamicOrFull();
      }
    } catch {
      // Retain last known status snapshot on transient network hiccup
    }
  }

  async function fetchEventsOnce() {
    if (!st.mounted) return;
    try {
      const data = await apiJson(`${st.apiBase}/events?limit=50${st.projectId ? `&projectId=${encodeURIComponent(st.projectId)}` : ''}`, {
        signal: st.abortController?.signal,
      });
      if (!st.mounted) return;
      st.events = Array.isArray(data.events) ? data.events : [];
      if (st.activeTab === 'live') {
        renderEventsSlot();
      }
    } catch {
      // Keep last known events
    }
  }

  async function fetchProjectDevices() {
    const byId = new Map();
    const urls = [];
    if (st.projectId) {
      urls.push(`/api/communication/settings?scope=${encodeURIComponent(`ai-proj:${st.projectId}`)}`);
      urls.push(`/api/device-config?project_id=${encodeURIComponent(st.projectId)}`);
    } else if (st.isStandalone) {
      urls.push('/api/communication/settings');
      urls.push('/api/device-config');
    }

    for (const u of urls) {
      try {
        const res = await fetch(u, { credentials: 'same-origin', cache: 'no-store', signal: st.abortController?.signal });
        if (!res.ok) continue;
        const json = await res.json();
        const commList = Array.isArray(json?.config?.devices)
          ? json.config.devices
          : (Array.isArray(json?.devices) ? json.devices : []);
        for (const d of commList) {
          if (!d || typeof d !== 'object') continue;
          const id = String(d.id || d.deviceId || '').trim();
          if (!id) continue;
          const name = String(d.name || d.device_name || id).trim();
          const protocol = String(d.protocol || '').trim();
          if (!byId.has(id)) {
            byId.set(id, { id, name, protocol });
          } else {
            const cur = byId.get(id);
            if (!cur.protocol && protocol) cur.protocol = protocol;
            if (cur.name === cur.id && name !== id) cur.name = name;
          }
        }
      } catch {
        // Device config endpoint may be restricted for non-admin users in standalone mode; degrade cleanly
      }
    }

    // Include any device IDs present in live sharding status or saved sharding config
    const assignList = Array.isArray(st.status?.sharding?.assignments) ? st.status.sharding.assignments : [];
    for (const a of assignList) {
      if (a?.deviceId && !byId.has(a.deviceId)) {
        byId.set(a.deviceId, { id: a.deviceId, name: a.deviceId, protocol: '' });
      }
    }
    const cfgAssign = st.draft?.sharding?.deviceAssignments || {};
    for (const devId of Object.keys(cfgAssign)) {
      if (devId && !byId.has(devId)) {
        byId.set(devId, { id: devId, name: devId, protocol: '' });
      }
    }

    st.devices = [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  function startPollingFallback() {
    if (!st.mounted || st.pollTimer) return;
    st.streamState = 'polling';
    updateStreamBadge();
    st.pollTimer = setInterval(() => {
      void fetchStatusOnce();
    }, 3000);
  }

  function isUsingLocalOrigin() {
    if (typeof window === 'undefined' || !window.location) return true;
    const activeOrigin = window.__ngxRedundancyFailover?.getActiveOrigin?.();
    return !activeOrigin || activeOrigin === window.location.origin;
  }

  const handleOriginSwitched = () => {
    if (!st.mounted) return;
    closeEventSourceCleanly();
    if (st.activeTab === 'live') {
      if (st.isStandalone) {
        startPollingFallback();
      }
      void Promise.all([fetchStatusOnce(), fetchEventsOnce()]);
    }
  };
  st.onOriginSwitched = handleOriginSwitched;
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('redundancy:origin-switched', handleOriginSwitched);
  }

  function startLiveStreams() {
    stopLiveStreams();
    if (!st.mounted || st.activeTab !== 'live') return;

    if (!st.isStandalone) {
      st.streamState = 'builder';
      void fetchStatusOnce();
      void fetchEventsOnce();
      return;
    }

    if (typeof EventSource === 'function' && isUsingLocalOrigin()) {
      try {
        st.streamState = 'connecting';
        const es = new EventSource(`${st.apiBase}/stream${qsProject()}`);
        st.eventSource = es;

        es.addEventListener('status', (evt) => {
          if (!st.mounted || st.eventSource !== es) return;
          try {
            const parsed = JSON.parse(evt.data);
            st.status = parsed;
            st.streamState = 'sse';
            if (st.pollTimer) {
              clearInterval(st.pollTimer);
              st.pollTimer = null;
            }
            if (st.activeTab === 'live') {
              renderLiveDynamicOrFull();
            }
          } catch {
            // Ignore malformed frame
          }
        });

        es.onerror = () => {
          if (!st.mounted) return;
          try {
            es.close();
          } catch {
            // Ignore close errors
          }
          if (st.eventSource === es) {
            st.eventSource = null;
          }
          startPollingFallback();
          void fetchStatusOnce();
        };
      } catch {
        startPollingFallback();
      }
    } else {
      startPollingFallback();
      void fetchStatusOnce();
    }

    st.eventsTimer = setInterval(() => {
      if (st.mounted && st.activeTab === 'live') {
        void fetchEventsOnce();
      }
    }, 6000);
  }

  function updateStreamBadge() {
    const el = root.querySelector('[data-rd-stream-badge]');
    if (!el) return;
    if (st.streamState === 'sse') {
      el.className = 'tia-badge ok';
      el.textContent = 'SSE LIVE';
    } else if (st.streamState === 'polling') {
      el.className = 'tia-badge info';
      el.textContent = 'POLLING 3s';
    } else if (st.streamState === 'builder') {
      el.className = 'tia-badge';
      el.textContent = 'BUILDER PREVIEW';
    } else {
      el.className = 'tia-badge warn';
      el.textContent = 'CONNECTING...';
    }
  }

  function getHealthyReadyTargetNodes(status) {
    const nodes = Array.isArray(status?.nodes) ? status.nodes : [];
    return nodes.filter((n) => {
      if (!n || !n.id) return false;
      if (n.isLeader) return false;
      if (!n.reachable) return false;
      if (n.syncReady === false) return false;
      if (n.configMatched === false) return false;
      if (n.state === 'FENCED' || n.state === 'OFFLINE') return false;
      return true;
    });
  }

  async function executeSwitchover(targetNodeId) {
    if (st.actionBusy) return;
    st.actionBusy = true;
    st.pendingConfirm = null;
    setBanner(null, '');
    renderAlertBannerSlot();
    renderConfirmBarSlot();
    patchLiveControlsSlot();
    try {
      const res = await apiJson(`${st.apiBase}/switchover`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: st.projectId || undefined,
          targetNodeId,
        }),
      });
      if (!st.mounted) return;
      setBanner('ok', `Planned switchover requested for "${targetNodeId}" (leader=${res.leaderNodeId || targetNodeId}, epoch=${res.epoch ?? '—'}).`);
      st.ctx?.showToast?.(`Switchover to ${targetNodeId} initiated.`);
      await Promise.all([fetchStatusOnce(), fetchEventsOnce()]);
    } catch (err) {
      if (!st.mounted) return;
      setBanner('crit', err.message || 'Manual switchover failed.');
    } finally {
      if (st.mounted) {
        st.actionBusy = false;
        renderAlertBannerSlot();
        renderConfirmBarSlot();
        patchLiveSlots();
      }
    }
  }

  async function executeFailback() {
    if (st.actionBusy) return;
    st.actionBusy = true;
    st.pendingConfirm = null;
    setBanner(null, '');
    renderAlertBannerSlot();
    renderConfirmBarSlot();
    patchLiveControlsSlot();
    try {
      const res = await apiJson(`${st.apiBase}/failback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: st.projectId || undefined }),
      });
      if (!st.mounted) return;
      setBanner('ok', `Manual failback executed (active leader=${res.leaderNodeId || '—'}, epoch=${res.epoch ?? '—'}).`);
      st.ctx?.showToast?.('Manual failback completed.');
      await Promise.all([fetchStatusOnce(), fetchEventsOnce()]);
    } catch (err) {
      if (!st.mounted) return;
      setBanner('crit', err.message || 'Manual failback failed.');
    } finally {
      if (st.mounted) {
        st.actionBusy = false;
        renderAlertBannerSlot();
        renderConfirmBarSlot();
        patchLiveSlots();
      }
    }
  }

  async function executeSpoolFlush() {
    if (st.actionBusy) return;
    st.actionBusy = true;
    setBanner(null, '');
    renderAlertBannerSlot();
    patchLiveControlsSlot();
    try {
      const res = await apiJson(`${st.apiBase}/spool/flush`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: st.projectId || undefined }),
      });
      if (!st.mounted) return;
      setBanner('ok', `Offline spool flushed: ${Number(res.flushed || 0)} record(s) replayed, ${Number(res.remaining || 0)} remaining.`);
      st.ctx?.showToast?.(`Flushed ${Number(res.flushed || 0)} spooled record(s).`);
      await Promise.all([fetchStatusOnce(), fetchEventsOnce()]);
    } catch (err) {
      if (!st.mounted) return;
      setBanner('crit', err.message || 'Spool flush failed.');
    } finally {
      if (st.mounted) {
        st.actionBusy = false;
        renderAlertBannerSlot();
        patchLiveSlots();
      }
    }
  }

  async function handleGenerateSecret() {
    if (st.actionBusy) return;
    st.actionBusy = true;
    setBanner(null, '');
    renderAlertBannerSlot();
    const genBtn = root.querySelector('[data-rd-gen-secret]');
    if (genBtn) genBtn.disabled = true;
    try {
      const [clusterRes, witnessRes] = await Promise.all([
        apiJson(`${st.apiBase}/generate-secret${qsProject()}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ projectId: st.projectId || undefined, purpose: 'cluster' }),
        }),
        apiJson(`${st.apiBase}/generate-secret${qsProject()}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ projectId: st.projectId || undefined, purpose: 'witness' }),
        }),
      ]);
      if (!st.mounted) return;
      st.generatedClusterSecret = String(clusterRes.secret || '');
      st.generatedWitnessSecret = String(witnessRes.secret || '');
      setBanner(
        'info',
        'Generated TWO independent 256-bit CSPRNG secrets in memory (separate Cluster Peer-Sync Secret and Witness Secret). Copy into each host .env file — NEVER stored in project.json.'
      );
      st.ctx?.showToast?.('Generated separate cluster & witness secrets (in memory only — copy into .env).');
    } catch (err) {
      if (!st.mounted) return;
      setBanner('crit', err.message || 'Failed to generate cluster & witness secrets.');
    } finally {
      if (st.mounted) {
        st.actionBusy = false;
        renderAlertBannerSlot();
        renderEnvPreviewSlot();
        const btnAfter = root.querySelector('[data-rd-gen-secret]');
        if (btnAfter) btnAfter.disabled = false;
      }
    }
  }

  async function fetchNetworkInterfaces({ forceRefresh = false } = {}) {
    if (!forceRefresh && st.detectedNetwork) {
      return st.detectedNetwork;
    }
    st.detectingNetwork = true;
    renderAll();
    try {
      const data = await apiJson(`${st.apiBase}/network-interfaces`, {
        signal: st.abortController?.signal,
      });
      if (!st.mounted) return null;
      const protocol = String(data?.protocol || 'http');
      const listeningPort = Number(data?.listeningPort) || 4800;
      const normalized = {
        hostname: String(data?.hostname || ''),
        listeningPort,
        bindHost: String(data?.bindHost || '0.0.0.0'),
        protocol,
        recommendedBaseUrl: String(data?.recommendedBaseUrl || ''),
        interfaces: Array.isArray(data?.interfaces)
          ? data.interfaces
              .filter((nic) => nic && typeof nic === 'object' && nic.address)
              .map((nic) => ({
                interfaceName: String(nic.interfaceName || 'NIC'),
                address: String(nic.address || ''),
                netmask: String(nic.netmask || ''),
                cidr: String(nic.cidr || ''),
                kind: String(nic.kind || 'lan'),
                isPrivate: Boolean(nic.isPrivate),
                suggestedBaseUrl: String(
                  nic.suggestedBaseUrl || `${protocol}://${nic.address}:${listeningPort}`
                ),
              }))
          : [],
      };
      st.detectedNetwork = normalized;
      return normalized;
    } finally {
      if (st.mounted) {
        st.detectingNetwork = false;
      }
    }
  }

  async function handleDetectAllNics() {
    if (st.detectingNetwork) return;
    try {
      const net = await fetchNetworkInterfaces({ forceRefresh: true });
      if (!st.mounted || !net) return;
      const ifaces = net.interfaces || [];
      if (ifaces.length === 0) {
        st.activeNicPickerNodeIdx = null;
        setBanner(
          'warn',
          `No active non-loopback IPv4 NIC detected on ${net.hostname || 'this PC'}. Enter a LAN IP or VPS / AWS / Azure https://... URL manually.`
        );
      } else {
        const listText = ifaces.map((nic) => `${nic.interfaceName} (${nic.address})`).join(', ');
        setBanner(
          'ok',
          `Detected ${ifaces.length} active NIC${ifaces.length === 1 ? '' : 's'} on ${net.hostname || 'this PC'}: ${listText}. Click "Detect IP" on any node row to fill its Base URL.`
        );
      }
      renderAll();
    } catch (err) {
      if (!st.mounted || err?.name === 'AbortError') return;
      setBanner('crit', err.message || 'Failed to detect network interfaces on this PC.');
      renderAll();
    }
  }

  async function handleDetectIpForNode(idx) {
    if (st.detectingNetwork) return;
    if (!Number.isInteger(idx) || idx < 0 || idx >= st.draft.nodes.length) return;
    try {
      const net = await fetchNetworkInterfaces({ forceRefresh: false });
      if (!st.mounted || !net) return;
      const ifaces = net.interfaces || [];
      const node = st.draft.nodes[idx];
      if (!node) return;

      if (ifaces.length === 0) {
        st.activeNicPickerNodeIdx = null;
        setBanner(
          'warn',
          `No active non-loopback IPv4 NIC was found on ${net.hostname || 'this PC'}. You can enter a VPS / AWS / Azure https://... URL manually.`
        );
        renderAll();
        return;
      }

      if (ifaces.length === 1) {
        const nic = ifaces[0];
        node.baseUrl = nic.suggestedBaseUrl;
        st.activeNicPickerNodeIdx = null;
        st.dirty = true;
        setBanner('ok', `Detected ${nic.interfaceName}: ${nic.suggestedBaseUrl}`);
        st.ctx?.showToast?.(`Detected ${nic.interfaceName}: ${nic.suggestedBaseUrl}`);
        renderAll();
        return;
      }

      // Multiple NICs: fill recommendedBaseUrl immediately and display inline 1-click NIC picker
      const chosenUrl = net.recommendedBaseUrl || ifaces[0].suggestedBaseUrl;
      node.baseUrl = chosenUrl;
      st.activeNicPickerNodeIdx = idx;
      st.dirty = true;
      setBanner(
        'ok',
        `Detected ${ifaces.length} active NICs on ${net.hostname || 'this PC'} — filled recommended URL (${chosenUrl}). Pick another NIC chip below if needed.`
      );
      st.ctx?.showToast?.(`Detected ${ifaces.length} NICs — filled ${chosenUrl}`);
      renderAll();
    } catch (err) {
      if (!st.mounted || err?.name === 'AbortError') return;
      setBanner('crit', err.message || 'Failed to auto-detect local IPv4 address.');
      renderAll();
    }
  }

  function applyPreset2VmWitness() {
    st.activeNicPickerNodeIdx = null;
    const curClusterId = st.draft.clusterId && st.draft.clusterId !== 'cluster-default'
      ? st.draft.clusterId
      : randomSlugId();
    st.draft = normalizeDraftConfig({
      ...st.draft,
      enabled: true,
      mode: 'hot-standby',
      clusterId: curClusterId,
      heartbeatIntervalMs: 1000,
      failoverTimeoutMs: 4000,
      failbackPolicy: 'manual',
      failbackHoldDownMs: 60000,
      pollingPolicy: 'active-only',
      dbTopology: 'local-sqlite-replicated',
      nodes: [
        {
          id: 'node-a',
          name: 'Primary SCADA (VM-A)',
          priority: 10,
          baseUrl: 'http://192.168.10.11:4800',
          syncUrl: 'http://10.10.0.11:4800',
          group: 'rack-a',
        },
        {
          id: 'node-b',
          name: 'Standby SCADA (VM-B)',
          priority: 20,
          baseUrl: 'http://192.168.10.12:4800',
          syncUrl: 'http://10.10.0.12:4800',
          group: 'rack-b',
        },
      ],
      witness: {
        mode: 'http-witness',
        url: 'http://192.168.10.10:4899',
        host: '',
        port: 0,
        timeoutMs: 1500,
        secretEnvVar: 'REDUNDANCY_WITNESS_SECRET',
      },
    });
    st.dirty = true;
    setBanner('info', 'Loaded 2-VM + Witness Lab Preset. Adjust IP addresses for your Plant LAN, Sync LAN, and Witness host, then Save Configuration.');
    renderAll();
  }

  function applyPreset3NodeQuorum() {
    st.activeNicPickerNodeIdx = null;
    const curClusterId = st.draft.clusterId && st.draft.clusterId !== 'cluster-default'
      ? st.draft.clusterId
      : randomSlugId();
    st.draft = normalizeDraftConfig({
      ...st.draft,
      enabled: true,
      mode: 'hot-standby',
      clusterId: curClusterId,
      heartbeatIntervalMs: 1000,
      failoverTimeoutMs: 4000,
      failbackPolicy: 'manual',
      failbackHoldDownMs: 60000,
      pollingPolicy: 'active-only',
      dbTopology: 'local-sqlite-replicated',
      nodes: [
        {
          id: 'node-1',
          name: 'SCADA Server 1 (Primary)',
          priority: 10,
          baseUrl: 'http://192.168.10.11:4800',
          syncUrl: 'http://10.10.0.11:4800',
          group: 'zone-1',
        },
        {
          id: 'node-2',
          name: 'SCADA Server 2 (Standby A)',
          priority: 20,
          baseUrl: 'http://192.168.10.12:4800',
          syncUrl: 'http://10.10.0.12:4800',
          group: 'zone-2',
        },
        {
          id: 'node-3',
          name: 'SCADA Server 3 (Standby B)',
          priority: 30,
          baseUrl: 'http://192.168.10.13:4800',
          syncUrl: 'http://10.10.0.13:4800',
          group: 'zone-3',
        },
      ],
      witness: {
        mode: 'none',
        url: '',
        host: '',
        port: 0,
        timeoutMs: 1500,
        secretEnvVar: 'REDUNDANCY_WITNESS_SECRET',
      },
    });
    st.dirty = true;
    setBanner('info', 'Loaded 3-Node Quorum Preset (native 2-of-3 majority quorum — no external witness required). Adjust IPs and Save Configuration.');
    renderAll();
  }

  async function handleSaveConfig() {
    if (st.saving) return;
    const payloadConfig = sanitizeConfigForSave(st.draft);

    // Lightweight client-side pre-validation for immediate clear UX
    if (payloadConfig.enabled) {
      if (payloadConfig.mode === 'standalone') {
        setBanner('crit', 'Select a cluster mode (hot-standby, warm-standby, or active-active) when Redundancy is enabled.');
        renderAll();
        return;
      }
      if (payloadConfig.nodes.length < 2) {
        setBanner('crit', 'At least 2 cluster nodes are required when Redundancy is enabled. Add nodes or load a preset.');
        renderAll();
        return;
      }
      if (payloadConfig.failoverTimeoutMs < 3 * payloadConfig.heartbeatIntervalMs) {
        setBanner('crit', `Failover Timeout (${payloadConfig.failoverTimeoutMs} ms) must be at least 3x Heartbeat Interval (${3 * payloadConfig.heartbeatIntervalMs} ms).`);
        renderAll();
        return;
      }
    }

    if (
      payloadConfig.dbTopology === 'edge-sqlite-cloud-sync' &&
      payloadConfig.cloudSync?.enabled &&
      payloadConfig.cloudSync?.provider === 'http-api'
    ) {
      if (!payloadConfig.cloudSync.targetUrl) {
        setBanner('crit', 'Enter a Cloud HTTPS Ingest API URL when Cloud Async Sync is enabled with provider "http-api".');
        renderAll();
        return;
      }
      if (!payloadConfig.cloudSync.allowInsecureHttp && !/^https:\/\//i.test(payloadConfig.cloudSync.targetUrl)) {
        setBanner('crit', 'Cloud API URL must start with https:// (or explicitly enable Allow HTTP for lab/dev testing).');
        renderAll();
        return;
      }
    }

    st.saving = true;
    setBanner(null, '');
    renderAll();

    try {
      const res = await apiJson(`${st.apiBase}/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: st.projectId || undefined,
          config: payloadConfig,
        }),
      });
      if (!st.mounted) return;
      st.draft = normalizeDraftConfig(res.config || payloadConfig);
      st.configHash = String(res.configHash || '');
      st.dirty = false;
      setBanner(
        'ok',
        st.isStandalone
          ? `Redundancy configuration saved locally to runtime.sqlite (mode=${st.draft.mode}, nodes=${st.draft.nodes.length}, hash=${st.configHash.slice(0, 12) || '—'}). Signed project.json untouched; zero secrets persisted.`
          : `Redundancy configuration saved (mode=${st.draft.mode}, nodes=${st.draft.nodes.length}, hash=${st.configHash.slice(0, 12) || '—'}). Zero secrets persisted in project.json.`
      );
      st.ctx?.showToast?.('Redundancy topology saved.');
      st.ctx?.onFeatureSaved?.();
      window.__winccShell?.refreshFeaturePlan?.();
      await fetchStatusOnce();
    } catch (err) {
      if (!st.mounted) return;
      setBanner('crit', err.message || 'Failed to save redundancy configuration.');
    } finally {
      if (st.mounted) {
        st.saving = false;
        renderAll();
      }
    }
  }

  function renderBannerHtml() {
    if (!st.banner) return '';
    const bType = st.banner.type === 'ok' || st.banner.type === 'crit' || st.banner.type === 'warn' || st.banner.type === 'info'
      ? st.banner.type
      : 'info';
    const iconName = bType === 'ok'
      ? 'check'
      : bType === 'crit'
        ? 'error'
        : bType === 'warn'
          ? 'warning'
          : 'info';
    return `
      <div class="tia-alert-banner ${bType}" style="margin-bottom:0;" role="status">
        <span class="rd-inline">${winccIcon(iconName, 13)}<span>${escHtml(st.banner.text)}</span></span>
        <button type="button" class="tia-btn sm" data-rd-dismiss-banner title="Dismiss">${winccIcon('close', 11)}</button>
      </div>
    `;
  }

  function renderSubbarHtml() {
    const status = st.status;
    const modeLbl = String(status?.mode || st.draft?.mode || 'standalone').toUpperCase();
    const nodeCount = Array.isArray(st.draft?.nodes) ? st.draft.nodes.length : (Array.isArray(status?.nodes) ? status.nodes.length : 0);

    return `
      <div class="tia-subbar rd-subbar">
        <div class="tia-subbar-group">
          <span class="rd-title">
            ${winccIcon('redundancy', 15)}
            <span>High Availability &amp; N-Node Redundancy</span>
          </span>
          <span class="tia-badge info" data-rd-subbar-mode>${escHtml(modeLbl)}</span>
          <span class="tia-badge" data-rd-subbar-node-count>${Number(nodeCount) || 0} NODE${nodeCount === 1 ? '' : 'S'}</span>
          <span class="rd-sep"></span>
          <button type="button" class="tia-sub-tab ${st.activeTab === 'live' ? 'active' : ''}" data-rd-tab="live">
            ${winccIcon('diagnostics', 12)}<span>Live Cluster &amp; Diagnostics</span>
          </button>
          ${st.canEditTopology ? `
            <button type="button" class="tia-sub-tab ${st.activeTab === 'topology' ? 'active' : ''}" data-rd-tab="topology">
              ${winccIcon('topology', 12)}<span data-rd-topology-tab-label>Cluster Topology &amp; Configuration${st.dirty ? ' *' : ''}</span>
            </button>
          ` : ''}
        </div>
        <div class="tia-subbar-group">
          ${st.activeTab === 'live' ? `
            <span class="tia-badge" data-rd-stream-badge>CONNECTING...</span>
            <button type="button" class="tia-btn sm" data-rd-refresh-live>${winccIcon('refresh', 12)}<span>Refresh</span></button>
          ` : ''}
          ${!st.isStandalone && typeof st.ctx?.openProjectModule === 'function' ? `
            <button type="button" class="tia-btn sm" data-rd-open-matrix>${winccIcon('feature-preflight', 12)}<span>Feature Matrix</span></button>
          ` : ''}
        </div>
      </div>
    `;
  }

  function renderEventsHtml() {
    if (!Array.isArray(st.events) || st.events.length === 0) {
      return '<div class="tia-empty-state" style="border:none;padding:14px;">No redundancy audit events recorded yet.</div>';
    }
    return `
      <table class="tia-grid">
        <thead>
          <tr>
            <th style="width:136px;">Timestamp</th>
            <th style="width:74px;">Severity</th>
            <th style="width:160px;">Action</th>
            <th style="width:104px;">Node ID</th>
            <th style="width:92px;">Actor</th>
            <th>Detail</th>
          </tr>
        </thead>
        <tbody>
          ${st.events.map((ev) => {
            const sev = String(ev?.severity || 'info').toLowerCase();
            const sevCls = sev === 'critical' || sev === 'error' ? 'crit' : sev === 'warning' || sev === 'warn' ? 'warn' : 'info';
            return `
              <tr>
                <td class="rd-mono" style="color:var(--text-muted, #596678);">${escHtml(formatDateTime(ev.timestamp || ev.tsMs))}</td>
                <td><span class="tia-badge ${sevCls}">${escHtml(sev.toUpperCase())}</span></td>
                <td class="rd-mono" style="font-weight:600;">${escHtml(ev.action || 'EVENT')}</td>
                <td class="rd-mono">${escHtml(ev.nodeId || '—')}</td>
                <td>${escHtml(ev.actor || 'system')}</td>
                <td>${escHtml(ev.detail || '')}</td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>
    `;
  }

  function renderEventsSlot() {
    const slot = root.querySelector('[data-rd-slot="events"]') || root.querySelector('[data-rd-events-slot]');
    if (!slot) return;
    const prevScrollTop = slot.scrollTop;
    slot.innerHTML = renderEventsHtml();
    slot.scrollTop = prevScrollTop;
  }

  function renderLiveBannerSlotHtml(s) {
    if (!s) {
      return '<div class="tia-empty-state">Querying cluster coordinator status...</div>';
    }
    const hv = healthModeVisuals(s.clusterHealthMode);
    const localBadge = nodeStateBadge(s.state);
    return `
      <div style="display:flex;flex-direction:column;gap:8px;">
        ${!st.isStandalone ? `
          <div class="tia-alert-banner info" style="margin-bottom:0;">
            <span class="rd-inline">${winccIcon('info', 13)}<span><strong>Builder Designer Mode:</strong> Live cluster heartbeat polling activates automatically in exported Standalone Runtime nodes.${st.canEditTopology ? ' Switch to <strong>Cluster Topology &amp; Configuration</strong> to design your N-node cluster.' : ''}</span></span>
          </div>
        ` : (st.canEditTopology ? `
          <div class="tia-alert-banner info" style="margin-bottom:0;">
            <span class="rd-inline">${winccIcon('topology', 13)}<span><strong>Standalone Client Admin:</strong> Open <strong>Cluster Topology &amp; Configuration</strong> to auto-detect this PC's LAN IP or configure Cloud / VPS URLs directly in local <code>runtime.sqlite</code> (zero Mother System dependency).</span></span>
          </div>
        ` : '')}

        ${s.identityError ? `
          <div class="tia-alert-banner crit" style="margin-bottom:0;">
            <span class="rd-inline">${winccIcon('error', 13)}<span><strong>Node Identity Error (FENCED):</strong> ${escHtml(s.identityError)} — Set <code>REDUNDANCY_NODE_ID</code> in this node's <code>.env</code> file.</span></span>
          </div>
        ` : ''}

        ${s.configMismatch ? `
          <div class="tia-alert-banner warn" style="margin-bottom:0;">
            <span class="rd-inline">${winccIcon('warning', 13)}<span><strong>Cluster Config Hash Mismatch:</strong> One or more peers have a different cluster topology configuration. Deploy identical <code>project.json</code> across all N nodes.</span></span>
          </div>
        ` : ''}

        ${s.quorumWarning ? `
          <div class="tia-alert-banner warn" style="margin-bottom:0;">
            <span class="rd-inline">${winccIcon('warning', 13)}<span><strong>Quorum Advisory:</strong> ${escHtml(s.quorumWarning)}</span></span>
          </div>
        ` : ''}

        <div class="rd-health-banner ${hv.cls}">
          <div style="display:flex;align-items:center;gap:8px;min-width:0;">
            <span>${winccIcon(hv.icon, 18)}</span>
            <div style="min-width:0;">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <strong style="font-size:12.5px;">${escHtml(hv.label)}</strong>
                <span class="tia-badge ${localBadge.cls}">${escHtml(localBadge.label)}</span>
                ${s.fencedReason ? `<span class="tia-badge crit">FENCE: ${escHtml(s.fencedReason)}</span>` : ''}
              </div>
              <div class="rd-muted" style="margin-top:2px;">${escHtml(hv.desc)}</div>
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <span class="tia-badge info">CLUSTER: ${escHtml(s.clusterId || '—')}</span>
            <span class="tia-badge">HASH: ${escHtml(String(s.configHash || '').slice(0, 10) || '—')}</span>
            <span class="tia-badge">UPDATED: ${escHtml(formatTime(s.updatedAtMs))}</span>
          </div>
        </div>
      </div>
    `;
  }

  function renderLiveKpisSlotHtml(s) {
    if (!s) return '';
    const q = s.quorum || { votes: 0, quorumRequired: 1, totalVoters: 1, hasQuorum: true };
    const sp = s.spool || { totalItems: 0, totalBytes: 0, liveCount: 0, backfillCount: 0, alarmCount: 0 };
    const driftMs = Number.isFinite(Number(s.maxClockDriftMs)) ? Math.round(Number(s.maxClockDriftMs)) : 0;
    const localScore = Number.isFinite(Number(s.localHealth?.score)) ? Math.round(Number(s.localHealth.score)) : 100;
    const witnessSummary = s.witness?.enabled
      ? `Witness: ${s.witness.granted ? 'GRANTED' : (s.witness.holderNodeId ? `held by ${escHtml(s.witness.holderNodeId)}` : 'NO VOTE')}`
      : 'No Witness';

    return `
      <div class="rd-kpi-grid">
        <div class="rd-kpi-card">
          <div class="rd-kpi-k">Active Leader</div>
          <div class="rd-kpi-v rd-mono">${escHtml(s.leaderNodeId || 'NONE')}</div>
          <div class="rd-kpi-sub">${s.isLeader ? 'This node holds leadership' : (s.leaderNodeId ? 'Remote peer is leader' : 'No active leader')}</div>
        </div>
        <div class="rd-kpi-card">
          <div class="rd-kpi-k">Current Node ID</div>
          <div class="rd-kpi-v rd-mono">${escHtml(s.localNodeId || '—')}</div>
          <div class="rd-kpi-sub">Health Score: ${localScore} / 100</div>
        </div>
        <div class="rd-kpi-card">
          <div class="rd-kpi-k">Epoch / Fencing Token</div>
          <div class="rd-kpi-v rd-mono">Epoch ${Number(s.epoch) || 0}</div>
          <div class="rd-kpi-sub rd-mono" title="${escHtml(s.fencingToken || 'none')}">${escHtml(s.fencingToken || 'No active token')}</div>
        </div>
        <div class="rd-kpi-card">
          <div class="rd-kpi-k">Quorum Votes</div>
          <div class="rd-kpi-v rd-mono" style="color:${q.hasQuorum ? 'var(--status-ok, #1f7a3e)' : 'var(--alarm-crit, #c42b2b)'};">
            ${Number(q.votes) || 0} / ${Number(q.quorumRequired) || 1} req
          </div>
          <div class="rd-kpi-sub">Voters: ${Number(q.totalVoters) || 1} · ${witnessSummary}</div>
        </div>
        <div class="rd-kpi-card">
          <div class="rd-kpi-k">Clock Drift</div>
          <div class="rd-kpi-v rd-mono" style="color:${s.clockDriftWarning ? 'var(--status-warn, #b8610d)' : 'var(--text-primary, #1b222c)'};">
            ${driftMs} ms ${s.clockDriftWarning ? '(WARN)' : ''}
          </div>
          <div class="rd-kpi-sub">${s.clockDriftWarning ? 'Check NTP/PTP time sync' : 'Within drift threshold'}</div>
        </div>
        <div class="rd-kpi-card">
          <div class="rd-kpi-k">Spool Queue (S&amp;F)</div>
          <div class="rd-kpi-v rd-mono">${Number(sp.liveCount) || 0}L / ${Number(sp.backfillCount) || 0}B / ${Number(sp.alarmCount) || 0}A</div>
          <div class="rd-kpi-sub">${Number(sp.totalItems) || 0} items · ${escHtml(formatBytes(sp.totalBytes))}</div>
        </div>
      </div>
    `;
  }

  function renderLiveNodesSlotHtml(s) {
    if (!s) return '';
    const nodes = Array.isArray(s.nodes) ? s.nodes : [];
    return `
      <section class="tia-fieldset" style="margin-bottom:0;">
        <div class="tia-fieldset-title">
          <span class="rd-inline">${winccIcon('network', 14)}<span>Cluster N-Node Health &amp; Dual-Path Links (${nodes.length} Node${nodes.length === 1 ? '' : 's'})</span></span>
          <span class="rd-muted">Supports arbitrary N &ge; 2 nodes</span>
        </div>
        ${nodes.length === 0 ? `
          <div class="tia-empty-state" style="padding:14px;">
            <div>No cluster nodes configured.${st.canEditTopology ? ' Open <strong>Cluster Topology &amp; Configuration</strong> to define 2, 3, or N nodes.' : ''}</div>
          </div>
        ` : `
          <div class="rd-table-wrap">
            <table class="tia-grid">
              <thead>
                <tr>
                  <th>Node ID</th>
                  <th>Name</th>
                  <th style="width:58px;text-align:right;">Priority</th>
                  <th style="width:118px;">Role / State</th>
                  <th style="width:138px;">Health Score</th>
                  <th style="width:82px;text-align:center;">Plant Link</th>
                  <th style="width:84px;text-align:center;">Sync Link</th>
                  <th style="width:74px;text-align:right;">Latency</th>
                  <th style="width:86px;text-align:right;">Clock Offset</th>
                  <th style="width:86px;text-align:center;">Config Hash</th>
                </tr>
              </thead>
              <tbody>
                ${nodes.map((n) => {
                  const stBadge = nodeStateBadge(n.state);
                  const score = Math.max(0, Math.min(100, Math.round(Number(n.healthScore ?? 0))));
                  const plantUp = n.isLocal ? true : Boolean(n.viaPlant || n.reachable);
                  const syncBadge = n.syncUrl
                    ? (n.isLocal
                        ? '<span class="tia-badge info">LOCAL</span>'
                        : (n.viaSync
                            ? '<span class="tia-badge ok">UP</span>'
                            : '<span class="tia-badge warn">DOWN</span>'))
                    : '<span class="tia-badge offline">N/A</span>';
                  const latStr = n.isLocal ? '0 ms' : (n.latencyMs !== null && n.latencyMs !== undefined ? `${Math.round(Number(n.latencyMs))} ms` : '—');
                  const offsetVal = Number.isFinite(Number(n.clockDriftMs)) ? Math.round(Number(n.clockDriftMs)) : 0;
                  return `
                    <tr class="${n.isLeader ? 'selected' : ''}">
                      <td class="rd-mono" style="font-weight:700;">
                        <span>${escHtml(n.id)}</span>
                        ${n.isLocal ? ' <span class="tia-badge info">LOCAL</span>' : ''}
                        ${n.isLeader ? ' <span class="tia-badge ok">LEADER</span>' : ''}
                      </td>
                      <td>
                        <div>${escHtml(n.name || n.id)}</div>
                        <div class="rd-mono rd-muted" style="font-size:10px;">${escHtml(n.baseUrl || '')}</div>
                      </td>
                      <td class="rd-mono" style="text-align:right;">${escHtml(String(n.priority ?? '—'))}</td>
                      <td><span class="tia-badge ${stBadge.cls}">${escHtml(stBadge.label)}</span></td>
                      <td>
                        <div class="rd-score-wrap">
                          <div class="rd-score-bar">
                            <div class="rd-score-fill" style="width:${score}%;background:${healthBarColor(score)};"></div>
                          </div>
                          <span class="rd-mono" style="width:28px;text-align:right;font-weight:700;">${score}</span>
                        </div>
                      </td>
                      <td style="text-align:center;">
                        <span class="tia-badge ${plantUp ? 'ok' : 'crit'}">${plantUp ? 'UP' : 'DOWN'}</span>
                      </td>
                      <td style="text-align:center;">${syncBadge}</td>
                      <td class="rd-mono" style="text-align:right;">${escHtml(latStr)}</td>
                      <td class="rd-mono" style="text-align:right;">${escHtml(`${offsetVal} ms`)}</td>
                      <td style="text-align:center;">
                        <span class="tia-badge ${n.configMatched !== false ? 'ok' : 'crit'}">${n.configMatched !== false ? 'MATCH' : 'MISMATCH'}</span>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        `}
      </section>
    `;
  }

  function renderLiveShardingSlotHtml(s) {
    if (!s) return '';
    const assignments = Array.isArray(s.sharding?.assignments) ? s.sharding.assignments : [];
    const devById = new Map(st.devices.map((d) => [d.id, d]));
    return `
      <section class="tia-fieldset" style="margin-bottom:0;">
        <div class="tia-fieldset-title">
          <span class="rd-inline">${winccIcon('devices', 14)}<span>Device Sharding &amp; Ownership (${assignments.length})</span></span>
          <span class="tia-badge">${escHtml(String(s.mode || 'standalone').toUpperCase())}</span>
        </div>
        ${assignments.length === 0 ? `
          <div class="tia-empty-state" style="padding:14px;">
            <div>No industrial devices currently assigned to cluster ownership.</div>
          </div>
        ` : `
          <div class="rd-table-wrap">
            <table class="tia-grid">
              <thead>
                <tr>
                  <th>Device</th>
                  <th>Active Owner</th>
                  <th style="width:110px;">Polling Status</th>
                  <th style="width:118px;">Fencing Status</th>
                </tr>
              </thead>
              <tbody>
                ${assignments.map((a) => {
                  const dev = devById.get(a.deviceId);
                  const pMode = String(a.pollingMode || 'idle');
                  const pollCls = pMode === 'active' ? 'ok' : pMode === 'standby-passive' ? 'info' : pMode === 'fenced' ? 'crit' : 'offline';
                  const fenceCls = pMode === 'fenced' || !a.ownerNodeId ? 'crit' : (a.canWrite ? 'ok' : 'warn');
                  const fenceLbl = pMode === 'fenced' || !a.ownerNodeId ? 'FENCED' : (a.canWrite ? 'WRITABLE' : 'STANDBY RO');
                  return `
                    <tr>
                      <td>
                        <div style="font-weight:600;">${escHtml(dev?.name || a.deviceId)}</div>
                        <div class="rd-mono rd-muted" style="font-size:10px;">${escHtml(a.deviceId)}${dev?.protocol ? ` · ${escHtml(dev.protocol)}` : ''}</div>
                      </td>
                      <td class="rd-mono" style="font-weight:700;">
                        ${escHtml(a.ownerNodeId || 'UNASSIGNED')}
                        ${a.isLocalOwner ? ' <span class="tia-badge info">LOCAL</span>' : ''}
                      </td>
                      <td><span class="tia-badge ${pollCls}">${escHtml(pMode.toUpperCase())}</span></td>
                      <td>
                        <span class="tia-badge ${fenceCls}">${fenceLbl}</span>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        `}
      </section>
    `;
  }

  function renderConfirmBarHtml() {
    if (!st.pendingConfirm) return '';
    return `
      <div class="rd-confirm-bar" role="alertdialog" aria-label="Confirm cluster control action">
        <span class="rd-inline">
          ${winccIcon('warning', 14)}
          <span>
            ${st.pendingConfirm.action === 'switchover'
              ? `Confirm planned leadership switchover to <strong>${escHtml(st.pendingConfirm.targetNodeId)}</strong>? Active PLC sessions will hand over atomically.`
              : 'Confirm manual failback to highest-priority healthy node?'}
          </span>
        </span>
        <div style="display:flex;gap:5px;">
          <button type="button" class="tia-btn sm danger" data-rd-confirm-yes>${winccIcon('check', 11)}<span>Confirm</span></button>
          <button type="button" class="tia-btn sm" data-rd-confirm-no>${winccIcon('close', 11)}<span>Cancel</span></button>
        </div>
      </div>
    `;
  }

  function renderConfirmBarSlot() {
    const slot = root.querySelector('[data-rd-confirm-slot]');
    if (!slot) return;
    slot.innerHTML = renderConfirmBarHtml();
    slot.querySelector('[data-rd-confirm-yes]')?.addEventListener('click', () => {
      const p = st.pendingConfirm;
      if (!p) return;
      if (p.action === 'switchover') void executeSwitchover(p.targetNodeId);
      else if (p.action === 'failback') void executeFailback();
    });
    slot.querySelector('[data-rd-confirm-no]')?.addEventListener('click', () => {
      st.pendingConfirm = null;
      renderConfirmBarSlot();
    });
  }

  function renderLiveShellHtml() {
    return `
      <div data-rd-slot="banner"></div>
      <div data-rd-slot="kpis"></div>
      <div data-rd-slot="nodes"></div>

      <div class="tia-split-two">
        <div data-rd-slot="sharding"></div>

        <section class="tia-fieldset" data-rd-slot="controls" style="margin-bottom:0;">
          <div class="tia-fieldset-title">
            <span class="rd-inline">${winccIcon('feature-rbac', 14)}<span>Operator / Admin Cluster Control Actions</span></span>
            <span class="tia-badge ${st.isAdmin ? 'ok' : 'offline'}">${st.isAdmin ? 'ADMIN AUTHORIZED' : 'READ-ONLY (ADMIN REQUIRED)'}</span>
          </div>

          ${!st.isAdmin ? `
            <div class="tia-alert-banner info" style="margin-bottom:8px;">
              <span class="rd-inline">${winccIcon('lock', 13)}<span>Manual switchover, failback, and spool flush controls require Administrator privileges.</span></span>
            </div>
          ` : ''}

          <div style="display:flex;flex-direction:column;gap:8px;">
            <div>
              <label class="rd-field-lbl" for="rdSwitchTargetSel">Planned Manual Switchover (Target Ready Node)</label>
              <div class="rd-ctrl-row">
                <select class="tia-select" id="rdSwitchTargetSel" data-rd-switch-target style="flex:1;min-width:170px;" disabled>
                  <option value="">No healthy synced standby target available</option>
                </select>
                <button type="button" class="tia-btn primary" data-rd-ask-switchover disabled>
                  ${winccIcon('redundancy', 13)}<span>Planned Switchover</span>
                </button>
              </div>
            </div>

            <div class="rd-ctrl-row" style="padding-top:6px;border-top:1px solid var(--border-hairline, #c8d0dc);">
              <button type="button" class="tia-btn" data-rd-ask-failback disabled title="Fail back leadership to highest-priority healthy cluster node">
                ${winccIcon('refresh', 13)}<span>Manual Failback</span>
              </button>
              <button type="button" class="tia-btn" data-rd-flush-spool ${!st.isAdmin || st.actionBusy ? 'disabled' : ''} title="Replay queued Store-and-Forward records now">
                ${winccIcon('compile', 13)}<span>Flush Offline Spool (<span data-rd-spool-count>0</span>)</span>
              </button>
            </div>

            <div data-rd-confirm-slot></div>
          </div>
        </section>
      </div>

      <section class="tia-fieldset" style="margin-bottom:0;">
        <div class="tia-fieldset-title">
          <span class="rd-inline">${winccIcon('feature-event-log', 14)}<span>Recent Redundancy Audit Events</span></span>
          <button type="button" class="tia-btn sm" data-rd-refresh-events>${winccIcon('refresh', 11)}<span>Reload Events</span></button>
        </div>
        <div class="rd-events-wrap" data-rd-slot="events" data-rd-events-slot></div>
      </section>
    `;
  }

  function patchLiveControlsSlot() {
    const s = st.status;
    const readyTargets = getHealthyReadyTargetNodes(s);
    const targetSig = readyTargets.map((n) => n.id).join(',');

    if (
      st.selectedSwitchoverNodeId &&
      !readyTargets.some((n) => n.id === st.selectedSwitchoverNodeId)
    ) {
      st.selectedSwitchoverNodeId = readyTargets[0]?.id || '';
    } else if (!st.selectedSwitchoverNodeId && readyTargets.length > 0) {
      st.selectedSwitchoverNodeId = readyTargets[0].id;
    }

    const canRunControls = st.isAdmin && Boolean(s?.enabled) && !st.actionBusy;
    const sel = root.querySelector('#rdSwitchTargetSel');
    if (sel) {
      // NEVER destroy/recreate <select id="rdSwitchTargetSel"> unless the comma-joined ready target IDs actually changed!
      if (targetSig !== st.lastSwitchTargetSig) {
        st.lastSwitchTargetSig = targetSig;
        sel.innerHTML = readyTargets.length === 0
          ? '<option value="">No healthy synced standby target available</option>'
          : readyTargets.map((n) => `
              <option value="${escHtml(n.id)}" ${st.selectedSwitchoverNodeId === n.id ? 'selected' : ''}>
                ${escHtml(n.id)} — ${escHtml(n.name)} (prio ${escHtml(String(Number(n.priority) || 0))}, score ${Math.round(Number(n.healthScore || 0))})
              </option>
            `).join('');
      }
      if (st.selectedSwitchoverNodeId && sel.value !== st.selectedSwitchoverNodeId) {
        sel.value = st.selectedSwitchoverNodeId;
      }
      sel.disabled = !canRunControls || readyTargets.length === 0;
    }

    const askSwBtn = root.querySelector('[data-rd-ask-switchover]');
    if (askSwBtn) askSwBtn.disabled = !canRunControls || readyTargets.length === 0;

    const askFbBtn = root.querySelector('[data-rd-ask-failback]');
    if (askFbBtn) askFbBtn.disabled = !canRunControls;

    const flushBtn = root.querySelector('[data-rd-flush-spool]');
    if (flushBtn) flushBtn.disabled = !st.isAdmin || st.actionBusy;

    const spoolCountEl = root.querySelector('[data-rd-spool-count]');
    if (spoolCountEl) spoolCountEl.textContent = String(Number(s?.spool?.totalItems || 0));
  }

  function patchLiveSlots() {
    if (!st.mounted || st.activeTab !== 'live') return;
    const s = st.status;

    const modeBadge = root.querySelector('[data-rd-subbar-mode]');
    if (modeBadge) {
      modeBadge.textContent = String(s?.mode || st.draft?.mode || 'standalone').toUpperCase();
    }
    const nodeCountBadge = root.querySelector('[data-rd-subbar-node-count]');
    if (nodeCountBadge) {
      const cnt = Array.isArray(s?.nodes) && s.nodes.length > 0
        ? s.nodes.length
        : (Array.isArray(st.draft?.nodes) ? st.draft.nodes.length : 0);
      nodeCountBadge.textContent = `${cnt} NODE${cnt === 1 ? '' : 'S'}`;
    }

    const bannerSlot = root.querySelector('[data-rd-slot="banner"]');
    if (bannerSlot) bannerSlot.innerHTML = renderLiveBannerSlotHtml(s);

    const kpisSlot = root.querySelector('[data-rd-slot="kpis"]');
    if (kpisSlot) kpisSlot.innerHTML = renderLiveKpisSlotHtml(s);

    const nodesSlot = root.querySelector('[data-rd-slot="nodes"]');
    if (nodesSlot) nodesSlot.innerHTML = renderLiveNodesSlotHtml(s);

    const shardingSlot = root.querySelector('[data-rd-slot="sharding"]');
    if (shardingSlot) shardingSlot.innerHTML = renderLiveShardingSlotHtml(s);

    patchLiveControlsSlot();
    updateStreamBadge();
  }

  function buildNodeEnvSnippet(node) {
    const cfg = st.draft;
    const secretVar = String(cfg.security?.secretEnvVar || cfg.secretEnvVar || 'REDUNDANCY_CLUSTER_SECRET').trim() || 'REDUNDANCY_CLUSTER_SECRET';
    const clusterSecretVal = st.generatedClusterSecret || '<PASTE_64_HEX_CLUSTER_SECRET_HERE>';
    const port = extractPortFromUrl(node.baseUrl, '4800');
    const lines = [
      `# MERGE SCADA HA Node: ${node.name || node.id} (${node.id})`,
      'HOST=0.0.0.0',
      `PORT=${port}`,
      `REDUNDANCY_NODE_ID=${node.id}`,
      `${secretVar}=${clusterSecretVal}`,
    ];
    if (cfg.witness?.mode === 'http-witness') {
      const wVar = String(cfg.witness?.secretEnvVar || 'REDUNDANCY_WITNESS_SECRET').trim() || 'REDUNDANCY_WITNESS_SECRET';
      const witnessSecretVal = st.generatedWitnessSecret || '<PASTE_64_HEX_WITNESS_SECRET_HERE>';
      lines.push(`${wVar}=${witnessSecretVal}`);
    }
    if (cfg.dbTopology === 'edge-sqlite-cloud-sync') {
      const cs = cfg.cloudSync || {};
      const dbUrlVar = String(cs.databaseUrlEnvVar || 'REDUNDANCY_CLOUD_DATABASE_URL').trim() || 'REDUNDANCY_CLOUD_DATABASE_URL';
      const tokenVar = String(cs.tokenEnvVar || 'REDUNDANCY_CLOUD_SYNC_TOKEN').trim() || 'REDUNDANCY_CLOUD_SYNC_TOKEN';
      if (cs.provider === 'postgres') {
        lines.push('# Edge-to-Cloud Async Sync (VPS / AWS RDS / Azure PostgreSQL)');
        lines.push(`${dbUrlVar}=postgres://user:password@cloud-pg-host:5432/scada_historian?sslmode=require`);
      } else if (cs.provider === 'http-api') {
        lines.push('# Edge-to-Cloud Async Sync (Cloud HTTPS Ingest API)');
        lines.push(`${tokenVar}=<PASTE_CLOUD_SYNC_API_TOKEN_HERE>`);
      } else {
        lines.push('# Edge-to-Cloud Async Sync (set provider above, then supply secret in .env)');
        lines.push(`# ${dbUrlVar}=postgres://user:password@cloud-pg-host:5432/scada_historian?sslmode=require`);
        lines.push(`# ${tokenVar}=<PASTE_CLOUD_SYNC_API_TOKEN_HERE>`);
      }
    }
    return lines.join('\n');
  }

  function buildWitnessEnvSnippet() {
    const cfg = st.draft;
    const wVar = String(cfg.witness?.secretEnvVar || 'REDUNDANCY_WITNESS_SECRET').trim() || 'REDUNDANCY_WITNESS_SECRET';
    const witnessSecretVal = st.generatedWitnessSecret || '<PASTE_64_HEX_WITNESS_SECRET_HERE>';
    const wPort = extractPortFromUrl(cfg.witness?.url, '4899');
    const allowedIds = (cfg.nodes || []).map((n) => String(n.id || '').trim()).filter(Boolean).join(',');
    return [
      '# MERGE SCADA Standalone Witness Server (Run START_WITNESS.cmd or start-witness.sh)',
      'WITNESS_HOST=0.0.0.0',
      `REDUNDANCY_WITNESS_PORT=${wPort}`,
      `${wVar}=${witnessSecretVal}`,
      ...(allowedIds ? [`WITNESS_ALLOWED_NODES=${allowedIds}`] : []),
    ].join('\n');
  }

  function renderShardingEditorTableHtml() {
    const cfg = st.draft;
    const nodes = Array.isArray(cfg.nodes) ? cfg.nodes : [];
    const nodeIds = nodes.map((n) => String(n.id || '').trim()).filter(Boolean);
    const assignments = cfg.sharding?.deviceAssignments || {};

    if (st.devices.length === 0) {
      return `
        <div class="tia-empty-state" style="padding:12px;">
          <div>No industrial devices found in this project yet. Add devices in <strong>Communication &amp; Tags</strong> to configure Active-Active device ownership.</div>
        </div>
      `;
    }

    return `
      <div class="rd-table-wrap">
        <table class="tia-grid">
          <thead>
            <tr>
              <th>Project Device</th>
              <th style="width:120px;">Protocol</th>
              <th style="width:210px;">Preferred Owner Node</th>
              <th>Failover Order (Comma-Separated Node IDs)</th>
            </tr>
          </thead>
          <tbody>
            ${st.devices.map((dev) => {
              const cur = assignments[dev.id] || {};
              const pref = String(cur.preferredNodeId || '');
              const fo = Array.isArray(cur.failoverOrder) ? cur.failoverOrder.join(', ') : '';
              return `
                <tr data-rd-shard-dev="${escHtml(dev.id)}">
                  <td>
                    <div style="font-weight:600;">${escHtml(dev.name)}</div>
                    <div class="rd-mono rd-muted" style="font-size:10px;">${escHtml(dev.id)}</div>
                  </td>
                  <td><span class="tia-badge info">${escHtml(dev.protocol || 'unassigned')}</span></td>
                  <td>
                    <select class="tia-select rd-cell-inp" data-rd-shard-pref>
                      <option value="">(Auto Deterministic Hash)</option>
                      ${pref && !nodeIds.includes(pref) ? `<option value="${escHtml(pref)}" selected>[Missing] ${escHtml(pref)}</option>` : ''}
                      ${nodeIds.map((nid) => `<option value="${escHtml(nid)}" ${pref === nid ? 'selected' : ''}>${escHtml(nid)}</option>`).join('')}
                    </select>
                  </td>
                  <td>
                    <input class="tia-input rd-mono rd-cell-inp" data-rd-shard-order value="${escHtml(fo)}" placeholder="${escHtml(nodeIds.filter((id) => id !== pref).join(', ') || 'node-b, node-c')}" ${!pref ? 'disabled' : ''} />
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  function wireShardingEditorSlot() {
    const slot = root.querySelector('[data-rd-sharding-editor-slot]');
    if (!slot) return;
    slot.querySelectorAll('tr[data-rd-shard-dev]').forEach((row) => {
      const devId = row.dataset.rdShardDev;
      const prefEl = row.querySelector('[data-rd-shard-pref]');
      const orderEl = row.querySelector('[data-rd-shard-order]');

      const syncShardRow = () => {
        const pref = String(prefEl?.value || '').trim();
        if (!st.draft.sharding) st.draft.sharding = { deviceAssignments: {} };
        if (!pref) {
          delete st.draft.sharding.deviceAssignments[devId];
        } else {
          const order = String(orderEl?.value || '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
          st.draft.sharding.deviceAssignments[devId] = {
            preferredNodeId: pref,
            ...(order.length > 0 ? { failoverOrder: order } : {}),
          };
        }
        markDirtyUi();
      };

      prefEl?.addEventListener('change', () => {
        syncShardRow();
        renderShardingEditorSlot();
      });
      orderEl?.addEventListener('change', syncShardRow);
    });
  }

  function renderShardingEditorSlot() {
    const slot = root.querySelector('[data-rd-sharding-editor-slot]');
    if (!slot) return;
    slot.innerHTML = renderShardingEditorTableHtml();
    wireShardingEditorSlot();
  }

  function renderEnvCardsHtml() {
    const cfg = st.draft;
    const nodes = Array.isArray(cfg.nodes) ? cfg.nodes : [];
    const witnessMode = String(cfg.witness?.mode || 'none');

    if (nodes.length === 0) {
      return '<div class="rd-muted" style="margin-top:8px;">Add at least 2 nodes above to generate per-node <code>.env</code> deployment snippets.</div>';
    }

    return `
      <div class="rd-env-grid">
        ${nodes.map((n, idx) => {
          const key = `node-idx:${idx}`;
          const snippet = buildNodeEnvSnippet(n);
          return `
            <div class="rd-env-card">
              <div class="rd-env-head">
                <span class="rd-mono">${escHtml(n.id || `node-${idx + 1}`)} · .env</span>
                <button type="button" class="tia-btn sm" data-rd-copy-env="${escHtml(key)}">
                  ${winccIcon(st.copiedEnvKey === key ? 'check' : 'edit', 11)}<span>${st.copiedEnvKey === key ? 'Copied' : 'Copy .env'}</span>
                </button>
              </div>
              <pre class="rd-env-pre" data-rd-env-text="${escHtml(key)}">${escHtml(snippet)}</pre>
            </div>
          `;
        }).join('')}
        ${witnessMode === 'http-witness' ? `
          <div class="rd-env-card">
            <div class="rd-env-head">
              <span class="rd-mono">WITNESS HOST · .env</span>
              <button type="button" class="tia-btn sm" data-rd-copy-env="witness">
                ${winccIcon(st.copiedEnvKey === 'witness' ? 'check' : 'edit', 11)}<span>${st.copiedEnvKey === 'witness' ? 'Copied' : 'Copy .env'}</span>
              </button>
            </div>
            <pre class="rd-env-pre" data-rd-env-text="witness">${escHtml(buildWitnessEnvSnippet())}</pre>
          </div>
        ` : ''}
      </div>
    `;
  }

  function wireEnvPreviewCopyButtons() {
    const slot = root.querySelector('[data-rd-env-grid-slot]');
    if (!slot) return;
    slot.querySelectorAll('[data-rd-copy-env]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const key = btn.dataset.rdCopyEnv;
        const pre = slot.querySelector(`[data-rd-env-text="${CSS.escape(key)}"]`);
        const txt = pre?.textContent || '';
        if (!txt) return;
        try {
          await copyTextToClipboard(txt);
          st.copiedEnvKey = key;
          st.ctx?.showToast?.('Copied .env snippet to clipboard.');
          renderEnvPreviewSlot();
          if (st.copyTimer) {
            clearTimeout(st.copyTimer);
            st.copyTimer = null;
          }
          st.copyTimer = setTimeout(() => {
            st.copyTimer = null;
            if (st.mounted && st.copiedEnvKey === key) {
              st.copiedEnvKey = '';
              renderEnvPreviewSlot();
            }
          }, 2200);
        } catch {
          setBanner('warn', 'Clipboard access denied by browser. Select and copy the .env snippet manually.');
          renderAlertBannerSlot();
        }
      });
    });
  }

  function renderEnvPreviewSlot() {
    const slot = root.querySelector('[data-rd-env-grid-slot]');
    if (!slot) return;
    slot.innerHTML = renderEnvCardsHtml();
    wireEnvPreviewCopyButtons();
  }

  function updateDirtyIndicators() {
    const tabLbl = root.querySelector('[data-rd-topology-tab-label]');
    if (tabLbl) {
      tabLbl.textContent = `Cluster Topology & Configuration${st.dirty ? ' *' : ''}`;
    }
    const dirtyStatus = root.querySelector('[data-rd-dirty-status]');
    if (dirtyStatus) {
      dirtyStatus.textContent = st.dirty ? ' · Unsaved draft changes' : '';
    }
    const saveLbl = root.querySelector('[data-rd-save-label]');
    if (saveLbl) {
      saveLbl.textContent = st.saving
        ? 'Saving Configuration...'
        : (st.dirty ? 'Save Configuration *' : 'Save Configuration');
    }
  }

  function markDirtyUi() {
    st.dirty = true;
    updateDirtyIndicators();
  }

  function renderTopologyTabContentHtml() {
    const cfg = st.draft;
    const nodes = Array.isArray(cfg.nodes) ? cfg.nodes : [];
    const bufferMb = Math.max(1, Math.round(Number(cfg.storeAndForward?.maxBufferBytes || 50 * 1024 * 1024) / (1024 * 1024)));
    const witnessMode = String(cfg.witness?.mode || 'none');
    const cs = cfg.cloudSync || defaultClientConfig().cloudSync;
    const cloudProvider = String(cs.provider || 'none');
    const net = st.detectedNetwork;
    const detectedIfaces = Array.isArray(net?.interfaces) ? net.interfaces : [];
    const activePickerIdx =
      Number.isInteger(st.activeNicPickerNodeIdx) &&
      st.activeNicPickerNodeIdx >= 0 &&
      st.activeNicPickerNodeIdx < nodes.length &&
      detectedIfaces.length > 1
        ? st.activeNicPickerNodeIdx
        : null;
    const pickerNode = activePickerIdx !== null ? nodes[activePickerIdx] : null;

    return `
      ${st.isStandalone && st.canEditTopology ? `
        <div class="tia-alert-banner info" style="margin-bottom:0;">
          <span class="rd-inline">
            ${winccIcon('topology', 13)}
            <span><strong>Standalone Local Admin Mode:</strong> Editing <strong>Plant LAN / Cloud Base URL</strong>, peers, or Cloud Sync saves directly to local <code>runtime.sqlite</code> on this PC — zero Mother System dependency and signed <code>project.json</code> remains untouched.</span>
          </span>
        </div>
      ` : ''}

      <section class="tia-fieldset" style="margin-bottom:0;">
        <div class="tia-fieldset-title">
          <span class="rd-inline">${winccIcon('redundancy', 14)}<span>Cluster Mode &amp; Identity</span></span>
          <div style="display:flex;gap:5px;flex-wrap:wrap;">
            <button type="button" class="tia-btn sm" data-rd-preset-2vm>${winccIcon('topology', 11)}<span>Load 2-VM + Witness Lab Preset</span></button>
            <button type="button" class="tia-btn sm" data-rd-preset-3node>${winccIcon('network', 11)}<span>Load 3-Node Quorum Preset</span></button>
          </div>
        </div>

        <div class="rd-form-grid-3" style="align-items:end;">
          <div>
            <span class="rd-field-lbl">Cluster Status</span>
            <label class="rd-check-pill ${cfg.enabled ? 'is-on' : ''}">
              <input type="checkbox" data-rd-field="enabled" ${cfg.enabled ? 'checked' : ''} />
              <span>${cfg.enabled ? 'High Availability ENABLED' : 'High Availability DISABLED (Standalone)'}</span>
            </label>
          </div>
          <div>
            <label class="rd-field-lbl" for="rdModeSel">Redundancy Architecture Mode</label>
            <select class="tia-select" id="rdModeSel" data-rd-field="mode">
              ${REDUNDANCY_MODES.map((m) => `
                <option value="${escHtml(m.value)}" ${cfg.mode === m.value ? 'selected' : ''}>${escHtml(m.label)}</option>
              `).join('')}
            </select>
          </div>
          <div>
            <label class="rd-field-lbl" for="rdClusterIdInp">Cluster ID</label>
            <div style="display:flex;gap:4px;">
              <input class="tia-input rd-mono" id="rdClusterIdInp" data-rd-field="clusterId" value="${escHtml(cfg.clusterId || '')}" placeholder="cluster-plant-ha" />
              <button type="button" class="tia-btn sm" data-rd-regen-cid title="Generate unique cluster ID">${winccIcon('refresh', 11)}</button>
            </div>
          </div>
        </div>
      </section>

      <section class="tia-fieldset" style="margin-bottom:0;">
        <div class="tia-fieldset-title">
          <span class="rd-inline">${winccIcon('network', 14)}<span>Dynamic N-Node Topology (${nodes.length} Node${nodes.length === 1 ? '' : 's'})</span></span>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            ${net ? (
              detectedIfaces.length > 0
                ? `<span class="tia-badge ok rd-mono" title="Detected on ${escHtml(net.hostname || 'this PC')} (${escHtml(detectedIfaces.map((i) => `${i.interfaceName}: ${i.address}`).join(', '))})">${detectedIfaces.length} NIC${detectedIfaces.length === 1 ? '' : 's'} · ${escHtml(net.recommendedBaseUrl || detectedIfaces[0].suggestedBaseUrl)}</span>`
                : `<span class="tia-badge warn" title="No active non-loopback IPv4 NIC found on ${escHtml(net.hostname || 'this PC')}">0 LAN NICs</span>`
            ) : '<span class="rd-muted">Min 2 nodes when enabled · Supports arbitrary N nodes</span>'}
            <button type="button" class="tia-btn sm" data-rd-detect-nics ${st.detectingNetwork ? 'disabled' : ''} title="Scan active IPv4 network interfaces on this PC">
              ${winccIcon('network', 11)}<span>${st.detectingNetwork ? 'Detecting...' : (net ? 'Refresh NICs' : 'Detect This PC NICs')}</span>
            </button>
            <button type="button" class="tia-btn sm primary" data-rd-add-node>${winccIcon('add', 11)}<span>Add Node</span></button>
          </div>
        </div>

        ${nodes.length === 0 ? `
          <div class="tia-empty-state" style="padding:14px;">
            <div>No cluster nodes defined yet. Click <strong>Add Node</strong> or load a lab preset above.</div>
          </div>
        ` : `
          <div class="rd-table-wrap">
            <table class="tia-grid">
              <thead>
                <tr>
                  <th style="width:112px;">Node ID</th>
                  <th style="width:148px;">Display Name</th>
                  <th style="width:66px;">Priority</th>
                  <th>Plant LAN / Cloud Base URL</th>
                  <th>Dedicated Sync / Heartbeat URL (Optional)</th>
                  <th style="width:90px;">Group / Zone</th>
                  <th style="width:40px;text-align:center;">Del</th>
                </tr>
              </thead>
              <tbody>
                ${nodes.map((n, idx) => {
                  const cannotRemove = cfg.enabled && nodes.length <= 2;
                  return `
                    <tr data-rd-node-idx="${idx}">
                      <td><input class="tia-input rd-mono rd-cell-inp" data-rd-node-field="id" value="${escHtml(n.id)}" placeholder="node-${idx + 1}" /></td>
                      <td><input class="tia-input rd-cell-inp" data-rd-node-field="name" value="${escHtml(n.name)}" placeholder="SCADA Node ${idx + 1}" /></td>
                      <td><input class="tia-input rd-mono rd-cell-inp" type="number" min="1" max="1000" data-rd-node-field="priority" value="${escHtml(String(n.priority))}" /></td>
                      <td>
                        <div class="rd-url-cell">
                          <input class="tia-input rd-mono rd-cell-inp" data-rd-node-field="baseUrl" value="${escHtml(n.baseUrl)}" placeholder="http://192.168.1.11:4800 or https://node1.cloud.com" />
                          <button type="button" class="tia-btn sm rd-detect-btn" data-rd-detect-ip="${idx}" ${st.detectingNetwork ? 'disabled' : ''} title="Auto-detect this PC's LAN IPv4 address (no typing needed)">
                            ${winccIcon('network', 11)}<span>Detect IP</span>
                          </button>
                        </div>
                      </td>
                      <td><input class="tia-input rd-mono rd-cell-inp" data-rd-node-field="syncUrl" value="${escHtml(n.syncUrl || '')}" placeholder="http://10.10.0.${11 + idx}:4800" /></td>
                      <td><input class="tia-input rd-cell-inp" data-rd-node-field="group" value="${escHtml(n.group || '')}" placeholder="zone-${idx + 1}" /></td>
                      <td style="text-align:center;">
                        <button type="button" class="tia-btn sm danger" data-rd-del-node="${idx}" ${cannotRemove ? 'disabled' : ''} title="${cannotRemove ? 'Minimum 2 nodes required when Redundancy is enabled' : 'Remove node'}">
                          ${winccIcon('delete', 11)}
                        </button>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>

          ${activePickerIdx !== null && pickerNode ? `
            <div class="rd-nic-picker" role="region" aria-label="Select detected network interface">
              <div class="rd-nic-picker-head">
                <span class="rd-inline">
                  ${winccIcon('network', 13)}
                  <span>Multiple NICs detected on <strong>${escHtml(net.hostname || 'this PC')}</strong> — pick exact NIC for <code class="rd-mono">${escHtml(pickerNode.id || `node-${activePickerIdx + 1}`)}</code>:</span>
                </span>
                <button type="button" class="tia-btn sm" data-rd-close-nic-picker title="Close NIC picker">${winccIcon('close', 11)}</button>
              </div>
              <div class="rd-nic-chips">
                ${detectedIfaces.map((nic) => {
                  const isActive = String(pickerNode.baseUrl || '').trim() === nic.suggestedBaseUrl;
                  return `
                    <button
                      type="button"
                      class="rd-nic-chip ${isActive ? 'is-active' : ''}"
                      data-rd-pick-nic-url="${escHtml(nic.suggestedBaseUrl)}"
                      data-rd-pick-nic-idx="${activePickerIdx}"
                      data-rd-pick-nic-name="${escHtml(nic.interfaceName)}"
                      title="${escHtml(`${nic.interfaceName} · ${nic.cidr || nic.address} → ${nic.suggestedBaseUrl}`)}"
                    >
                      ${winccIcon(isActive ? 'check' : 'network', 11)}
                      <span>${escHtml(nic.interfaceName)} &middot; <span class="rd-mono">${escHtml(nic.address)}</span></span>
                    </button>
                  `;
                }).join('')}
              </div>
            </div>
          ` : ''}

          <div class="rd-table-hint">
            ${winccIcon('info', 11)} Local LAN: click <strong>"Detect IP"</strong> on each PC (no <code>ipconfig</code> typing needed). Cloud / VPS / AWS / Azure: type <code>https://...</code> directly. Changes save locally to <code>runtime.sqlite</code> without modifying signed <code>project.json</code>.
          </div>
        `}
      </section>

      <div class="tia-split-two">
        <section class="tia-fieldset" style="margin-bottom:0;">
          <div class="tia-fieldset-title">
            <span class="rd-inline">${winccIcon('diagnostics', 14)}<span>Heartbeat, Failover &amp; Storage Policy</span></span>
          </div>
          <div class="rd-form-grid-2">
            <div>
              <label class="rd-field-lbl" for="rdHbMs">Heartbeat Interval (ms)</label>
              <input class="tia-input rd-mono" id="rdHbMs" type="number" min="200" max="10000" step="100" data-rd-field="heartbeatIntervalMs" value="${escHtml(String(cfg.heartbeatIntervalMs))}" />
            </div>
            <div>
              <label class="rd-field-lbl" for="rdFailoverMs">Failover Timeout (ms, &ge; 3&times;HB)</label>
              <input class="tia-input rd-mono" id="rdFailoverMs" type="number" min="1000" max="60000" step="500" data-rd-field="failoverTimeoutMs" value="${escHtml(String(cfg.failoverTimeoutMs))}" />
            </div>
            <div>
              <label class="rd-field-lbl" for="rdFailbackPol">Failback Policy</label>
              <select class="tia-select" id="rdFailbackPol" data-rd-field="failbackPolicy">
                ${FAILBACK_POLICIES.map((p) => `<option value="${escHtml(p.value)}" ${cfg.failbackPolicy === p.value ? 'selected' : ''}>${escHtml(p.label)}</option>`).join('')}
              </select>
            </div>
            <div>
              <label class="rd-field-lbl" for="rdHoldDownMs">Failback Hold-Down (ms)</label>
              <input class="tia-input rd-mono" id="rdHoldDownMs" type="number" min="5000" max="3600000" step="1000" data-rd-field="failbackHoldDownMs" value="${escHtml(String(cfg.failbackHoldDownMs))}" />
            </div>
            <div>
              <label class="rd-field-lbl" for="rdDriftWarnMs">Clock Drift Warn (ms)</label>
              <input class="tia-input rd-mono" id="rdDriftWarnMs" type="number" min="100" max="60000" step="100" data-rd-field="clockDriftWarnMs" value="${escHtml(String(cfg.clockDriftWarnMs))}" />
            </div>
            <div>
              <label class="rd-field-lbl" for="rdPollPol">PLC Polling Policy</label>
              <select class="tia-select" id="rdPollPol" data-rd-field="pollingPolicy">
                ${POLLING_POLICIES.map((p) => `<option value="${escHtml(p.value)}" ${cfg.pollingPolicy === p.value ? 'selected' : ''}>${escHtml(p.label)}</option>`).join('')}
              </select>
            </div>
            <div style="grid-column:1 / -1;">
              <label class="rd-field-lbl" for="rdDbTopo">Database Topology</label>
              <select class="tia-select" id="rdDbTopo" data-rd-field="dbTopology">
                ${DB_TOPOLOGIES.map((t) => `<option value="${escHtml(t.value)}" ${cfg.dbTopology === t.value ? 'selected' : ''}>${escHtml(t.label)}</option>`).join('')}
              </select>
            </div>
          </div>
        </section>

        <section class="tia-fieldset" style="margin-bottom:0;">
          <div class="tia-fieldset-title">
            <span class="rd-inline">${winccIcon('feature-rbac', 14)}<span>Split-Brain Witness &amp; Quorum Arbiter</span></span>
            ${nodes.length === 2 && witnessMode === 'none' && cfg.enabled
              ? '<span class="tia-badge warn">2-NODE: WITNESS RECOMMENDED</span>'
              : `<span class="tia-badge info">${escHtml(witnessMode.toUpperCase())}</span>`}
          </div>
          <div class="rd-form-grid-2">
            <div style="grid-column:1 / -1;">
              <label class="rd-field-lbl" for="rdWitnessMode">Witness Mode</label>
              <select class="tia-select" id="rdWitnessMode" data-rd-witness-field="mode">
                ${WITNESS_MODES.map((w) => `<option value="${escHtml(w.value)}" ${witnessMode === w.value ? 'selected' : ''}>${escHtml(w.label)}</option>`).join('')}
              </select>
            </div>
            ${witnessMode === 'http-witness' ? `
              <div style="grid-column:1 / -1;">
                <label class="rd-field-lbl" for="rdWitnessUrl">Witness Server URL</label>
                <input class="tia-input rd-mono" id="rdWitnessUrl" data-rd-witness-field="url" value="${escHtml(cfg.witness?.url || '')}" placeholder="http://192.168.10.10:4899" />
              </div>
            ` : ''}
            ${witnessMode === 'gateway-tcp' ? `
              <div>
                <label class="rd-field-lbl" for="rdWitnessHost">Gateway Host / IP</label>
                <input class="tia-input rd-mono" id="rdWitnessHost" data-rd-witness-field="host" value="${escHtml(cfg.witness?.host || '')}" placeholder="192.168.10.1" />
              </div>
              <div>
                <label class="rd-field-lbl" for="rdWitnessPort">Gateway TCP Port</label>
                <input class="tia-input rd-mono" id="rdWitnessPort" type="number" min="1" max="65535" data-rd-witness-field="port" value="${escHtml(String(cfg.witness?.port || 502))}" />
              </div>
            ` : ''}
            <div>
              <label class="rd-field-lbl" for="rdWitnessTimeout">Witness Timeout (ms)</label>
              <input class="tia-input rd-mono" id="rdWitnessTimeout" type="number" min="200" max="10000" step="100" data-rd-witness-field="timeoutMs" value="${escHtml(String(cfg.witness?.timeoutMs ?? 1500))}" />
            </div>
            <div>
              <label class="rd-field-lbl" for="rdWitnessEnvVar">Witness Secret Env Var</label>
              <input class="tia-input rd-mono" id="rdWitnessEnvVar" data-rd-witness-field="secretEnvVar" value="${escHtml(cfg.witness?.secretEnvVar || 'REDUNDANCY_WITNESS_SECRET')}" />
            </div>
          </div>
          ${witnessMode === 'pg-lease' ? `
            <div class="tia-alert-banner info" style="margin-top:8px;margin-bottom:0;">
              <span class="rd-inline">${winccIcon('info', 13)}<span>Uses atomic PostgreSQL 16 lease arbitration table (<code>mod_redundancy</code>) when Shared PostgreSQL is configured.</span></span>
            </div>
          ` : ''}
        </section>
      </div>

      ${cfg.dbTopology === 'edge-sqlite-cloud-sync' ? `
        <section class="tia-fieldset" style="margin-bottom:0;">
          <div class="tia-fieldset-title">
            <span class="rd-inline">${winccIcon('comm', 14)}<span>Edge-to-Cloud Async Sync (VPS / AWS / Azure &mdash; Store-and-Forward)</span></span>
            <span class="tia-badge ${cs.enabled ? 'ok' : 'offline'}">${cs.enabled ? `CLOUD SYNC ON · ${escHtml(cloudProvider.toUpperCase())}` : 'CLOUD SYNC PAUSED'}</span>
          </div>

          <div class="rd-form-grid-4" style="align-items:end;">
            <div>
              <span class="rd-field-lbl">Cloud Async Uplink</span>
              <label class="rd-check-pill ${cs.enabled ? 'is-on' : ''}">
                <input type="checkbox" data-rd-cloud-field="enabled" ${cs.enabled ? 'checked' : ''} />
                <span>Enable Cloud Async Sync</span>
              </label>
            </div>
            <div style="grid-column:span 2;">
              <label class="rd-field-lbl" for="rdCloudProvider">Cloud Backend Provider</label>
              <select class="tia-select" id="rdCloudProvider" data-rd-cloud-field="provider">
                ${CLOUD_SYNC_PROVIDERS.map((p) => `<option value="${escHtml(p.value)}" ${cloudProvider === p.value ? 'selected' : ''}>${escHtml(p.label)}</option>`).join('')}
              </select>
            </div>
            <div>
              <label class="rd-field-lbl" for="rdCloudFlushMs">Flush Interval (ms)</label>
              <input class="tia-input rd-mono" id="rdCloudFlushMs" type="number" min="1000" max="300000" step="500" data-rd-cloud-field="flushIntervalMs" value="${escHtml(String(cs.flushIntervalMs ?? 5000))}" />
            </div>

            ${cloudProvider === 'http-api' ? `
              <div style="grid-column:span 2;">
                <label class="rd-field-lbl" for="rdCloudTargetUrl">Cloud API URL (HTTPS)</label>
                <input class="tia-input rd-mono" id="rdCloudTargetUrl" data-rd-cloud-field="targetUrl" value="${escHtml(cs.targetUrl || '')}" placeholder="https://scada-cloud.example.com/api/edge-sync" />
              </div>
              <div>
                <label class="rd-field-lbl" for="rdCloudTokenEnv">Token Env Var</label>
                <input class="tia-input rd-mono" id="rdCloudTokenEnv" data-rd-cloud-field="tokenEnvVar" value="${escHtml(cs.tokenEnvVar || 'REDUNDANCY_CLOUD_SYNC_TOKEN')}" placeholder="REDUNDANCY_CLOUD_SYNC_TOKEN" />
              </div>
              <div>
                <label class="rd-field-lbl" for="rdCloudBatchSize">Batch Size</label>
                <input class="tia-input rd-mono" id="rdCloudBatchSize" type="number" min="10" max="2000" step="10" data-rd-cloud-field="batchSize" value="${escHtml(String(cs.batchSize ?? 200))}" />
              </div>
              <div style="grid-column:1 / -1;">
                <label class="rd-check-pill ${cs.allowInsecureHttp ? 'is-on' : ''}" title="Only allow plain http:// Cloud API URLs in isolated lab/dev networks">
                  <input type="checkbox" data-rd-cloud-field="allowInsecureHttp" ${cs.allowInsecureHttp ? 'checked' : ''} />
                  <span>Allow Insecure HTTP Target (Dev / Lab Only)</span>
                </label>
              </div>
            ` : ''}

            ${cloudProvider === 'postgres' ? `
              <div style="grid-column:span 2;">
                <label class="rd-field-lbl" for="rdCloudDbUrlEnv">Database URL Env Var</label>
                <input class="tia-input rd-mono" id="rdCloudDbUrlEnv" data-rd-cloud-field="databaseUrlEnvVar" value="${escHtml(cs.databaseUrlEnvVar || 'REDUNDANCY_CLOUD_DATABASE_URL')}" placeholder="REDUNDANCY_CLOUD_DATABASE_URL" />
              </div>
              <div>
                <label class="rd-field-lbl" for="rdCloudBatchSize">Batch Size</label>
                <input class="tia-input rd-mono" id="rdCloudBatchSize" type="number" min="10" max="2000" step="10" data-rd-cloud-field="batchSize" value="${escHtml(String(cs.batchSize ?? 200))}" />
              </div>
              <div class="rd-muted" style="align-self:center;">
                Credentials stay strictly in host <code>.env</code> under <code class="rd-mono">${escHtml(cs.databaseUrlEnvVar || 'REDUNDANCY_CLOUD_DATABASE_URL')}</code>.
              </div>
            ` : ''}

            ${cloudProvider === 'none' ? `
              <div>
                <label class="rd-field-lbl" for="rdCloudBatchSize">Batch Size</label>
                <input class="tia-input rd-mono" id="rdCloudBatchSize" type="number" min="10" max="2000" step="10" data-rd-cloud-field="batchSize" value="${escHtml(String(cs.batchSize ?? 200))}" />
              </div>
              <div style="grid-column:span 3;align-self:center;" class="rd-muted">
                Select <strong>Cloud PostgreSQL</strong> or <strong>Cloud HTTPS Ingest API</strong> above to configure cloud uplink target and <code>.env</code> credential reference.
              </div>
            ` : ''}
          </div>

          <div class="tia-alert-banner ok" style="margin-top:8px;margin-bottom:0;">
            <span class="rd-inline">
              ${winccIcon('feature-rbac', 13)}
              <span><strong>IEC 62443 Edge-First Guarantee:</strong> Plant PC always writes locally first (<code>node:sqlite</code> WAL). If internet drops, Store-and-Forward buffers locally and auto-syncs when cloud reconnects.</span>
            </span>
          </div>
        </section>
      ` : ''}

      <section class="tia-fieldset" style="margin-bottom:0;">
        <div class="tia-fieldset-title">
          <span class="rd-inline">${winccIcon('devices', 14)}<span>Active-Active Device Sharding Editor (${st.devices.length} Project Device${st.devices.length === 1 ? '' : 's'})</span></span>
          <span class="rd-muted">${cfg.mode === 'active-active' ? 'Deterministic sharding active — assign preferred owners or leave Auto' : 'Applies when mode is Active-Active (safe to pre-configure now)'}</span>
        </div>
        <div data-rd-sharding-editor-slot>
          ${renderShardingEditorTableHtml()}
        </div>
      </section>

      <section class="tia-fieldset" style="margin-bottom:0;">
        <div class="tia-fieldset-title">
          <span class="rd-inline">${winccIcon('feature-historian', 14)}<span>Store-and-Forward Spool &amp; Client Load Balancing</span></span>
        </div>
        <div class="rd-form-grid-4" style="align-items:end;">
          <div>
            <span class="rd-field-lbl">Offline Buffering</span>
            <label class="rd-check-pill ${cfg.storeAndForward?.enabled !== false ? 'is-on' : ''}">
              <input type="checkbox" data-rd-sf-field="enabled" ${cfg.storeAndForward?.enabled !== false ? 'checked' : ''} />
              <span>Store-and-Forward ON</span>
            </label>
          </div>
          <div>
            <label class="rd-field-lbl" for="rdSfMaxMb">Max Buffer Size (MB)</label>
            <input class="tia-input rd-mono" id="rdSfMaxMb" type="number" min="1" max="2048" data-rd-sf-field="maxBufferMb" value="${escHtml(String(bufferMb))}" />
          </div>
          <div>
            <label class="rd-field-lbl" for="rdSfMaxItems">Max Queued Items</label>
            <input class="tia-input rd-mono" id="rdSfMaxItems" type="number" min="100" max="500000" step="1000" data-rd-sf-field="maxItems" value="${escHtml(String(cfg.storeAndForward?.maxItems ?? 50000))}" />
          </div>
          <div>
            <label class="rd-field-lbl" for="rdSfBatch">Backfill Batch Size</label>
            <input class="tia-input rd-mono" id="rdSfBatch" type="number" min="10" max="2000" step="10" data-rd-sf-field="backfillBatchSize" value="${escHtml(String(cfg.storeAndForward?.backfillBatchSize ?? 200))}" />
          </div>
          <div>
            <label class="rd-field-lbl" for="rdSfInterval">Backfill Interval (ms)</label>
            <input class="tia-input rd-mono" id="rdSfInterval" type="number" min="200" max="60000" step="100" data-rd-sf-field="backfillIntervalMs" value="${escHtml(String(cfg.storeAndForward?.backfillIntervalMs ?? 1000))}" />
          </div>
          <div>
            <label class="rd-field-lbl" for="rdReplayWin">HMAC Replay Window (ms)</label>
            <input class="tia-input rd-mono" id="rdReplayWin" type="number" min="5000" max="120000" step="1000" data-rd-sec-field="replayWindowMs" value="${escHtml(String(cfg.security?.replayWindowMs ?? 30000))}" />
          </div>
          <div>
            <label class="rd-field-lbl" for="rdSecretEnvVar">Cluster Secret Env Var</label>
            <input class="tia-input rd-mono" id="rdSecretEnvVar" data-rd-sec-field="secretEnvVar" value="${escHtml(cfg.security?.secretEnvVar || 'REDUNDANCY_CLUSTER_SECRET')}" />
          </div>
          <div>
            <span class="rd-field-lbl">Read-Only HMI Routing</span>
            <label class="rd-check-pill ${cfg.clientLoadBalancing?.routeReadOnlyToStandby ? 'is-on' : ''}">
              <input type="checkbox" data-rd-lb-field="routeReadOnlyToStandby" ${cfg.clientLoadBalancing?.routeReadOnlyToStandby ? 'checked' : ''} />
              <span>Route Read-Only to Standby</span>
            </label>
          </div>
        </div>
      </section>

      <section class="tia-fieldset" style="margin-bottom:0;">
        <div class="tia-fieldset-title">
          <span class="rd-inline">${winccIcon('lock', 14)}<span>IEC 62443 Security &amp; Per-Node .env Deployment Helper</span></span>
          <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
            ${st.isStandalone ? `
              <span class="tia-badge ${st.secretConfigured ? 'ok' : 'warn'}">${st.secretConfigured ? 'CLUSTER SECRET LOADED' : 'NO SECRET IN ENV'}</span>
            ` : ''}
            <button type="button" class="tia-btn sm primary" data-rd-gen-secret ${st.actionBusy ? 'disabled' : ''}>
              ${winccIcon('unlock', 11)}<span>Generate Cluster &amp; Witness Secrets</span>
            </button>
          </div>
        </div>

        <div class="tia-alert-banner ok" style="margin-bottom:0;">
          <span class="rd-inline">
            ${winccIcon('feature-rbac', 13)}
            <span><strong>Zero-Secret Export Guarantee:</strong> Cluster peer-sync and Witness HMAC-SHA256 secrets are <strong>independent 256-bit keys</strong> and are <strong>NEVER</strong> stored in <code>project.json</code> or SQLite. Copy each host's snippet below into its local <code>.env</code> file.</span>
          </span>
        </div>

        <div data-rd-env-grid-slot>
          ${renderEnvCardsHtml()}
        </div>
      </section>

      <footer class="rd-action-bar">
        <div class="rd-inline rd-muted">
          ${winccIcon('info', 12)}
          <span>Config Hash: <code class="rd-mono">${escHtml(st.configHash ? st.configHash.slice(0, 16) : 'unsaved')}</code><span data-rd-dirty-status>${st.dirty ? ' · Unsaved draft changes' : ''}</span></span>
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <button type="button" class="tia-btn" data-rd-reload-cfg ${st.saving ? 'disabled' : ''}>
            ${winccIcon('refresh', 12)}<span>Reload Saved</span>
          </button>
          <button type="button" class="tia-btn primary" data-rd-save-cfg ${st.saving ? 'disabled' : ''}>
            ${winccIcon('save', 13)}<span data-rd-save-label>${st.saving ? 'Saving Configuration...' : (st.dirty ? 'Save Configuration *' : 'Save Configuration')}</span>
          </button>
        </div>
      </footer>
    `;
  }

  function renderLiveDynamicOrFull() {
    if (!st.mounted || st.activeTab !== 'live' || st.loading) return;
    if (!st.liveShellMounted || !root.querySelector('[data-rd-slot="banner"]')) {
      renderAll();
      return;
    }
    patchLiveSlots();
  }

  function renderAll() {
    if (!st.mounted) return;

    if (st.loading) {
      st.liveShellMounted = false;
      st.lastSwitchTargetSig = '__INIT__';
      root.innerHTML = `
        ${renderSubbarHtml()}
        <div class="tia-empty-state">Loading High Availability &amp; N-Node Redundancy state...</div>
      `;
      return;
    }

    if (st.activeTab === 'live') {
      root.innerHTML = `
        ${renderSubbarHtml()}
        <div data-rd-alert-banner-slot>${renderBannerHtml()}</div>
        ${renderLiveShellHtml()}
      `;
      st.liveShellMounted = true;
      st.lastSwitchTargetSig = '__INIT__';
      wireEvents();
      patchLiveSlots();
      renderConfirmBarSlot();
      renderEventsSlot();
      updateStreamBadge();
      return;
    }

    st.liveShellMounted = false;
    st.lastSwitchTargetSig = '__INIT__';
    root.innerHTML = `
      ${renderSubbarHtml()}
      <div data-rd-alert-banner-slot>${renderBannerHtml()}</div>
      ${renderTopologyTabContentHtml()}
    `;

    updateStreamBadge();
    wireEvents();
  }

  function wireEvents() {
    root.querySelector('[data-rd-dismiss-banner]')?.addEventListener('click', () => {
      setBanner(null, '');
      renderAlertBannerSlot();
    });

    root.querySelectorAll('[data-rd-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextTab = btn.dataset.rdTab;
        if (!nextTab || nextTab === st.activeTab) return;
        if (nextTab === 'topology' && !st.canEditTopology) return;
        st.activeTab = nextTab;
        st.pendingConfirm = null;
        if (nextTab === 'live') {
          startLiveStreams();
          void fetchEventsOnce();
        } else {
          stopLiveStreams();
        }
        renderAll();
      });
    });

    root.querySelector('[data-rd-open-matrix]')?.addEventListener('click', () => {
      st.ctx?.openProjectModule?.('feature-builder', { focusFeatureId: 'overview-matrix' });
    });

    // Live Tab Events (wired ONCE on static shell!)
    root.querySelector('[data-rd-refresh-live]')?.addEventListener('click', () => {
      void Promise.all([fetchStatusOnce(), fetchEventsOnce()]);
    });
    root.querySelector('[data-rd-refresh-events]')?.addEventListener('click', () => {
      void fetchEventsOnce();
    });
    root.querySelector('[data-rd-switch-target]')?.addEventListener('change', (e) => {
      st.selectedSwitchoverNodeId = e.target.value;
    });
    root.querySelector('[data-rd-ask-switchover]')?.addEventListener('click', () => {
      const targetId = st.selectedSwitchoverNodeId || root.querySelector('[data-rd-switch-target]')?.value || '';
      if (!targetId) {
        setBanner('warn', 'Select a healthy synced standby node before initiating switchover.');
        renderAlertBannerSlot();
        return;
      }
      st.pendingConfirm = { action: 'switchover', targetNodeId: targetId };
      renderConfirmBarSlot();
    });
    root.querySelector('[data-rd-ask-failback]')?.addEventListener('click', () => {
      st.pendingConfirm = { action: 'failback' };
      renderConfirmBarSlot();
    });
    root.querySelector('[data-rd-flush-spool]')?.addEventListener('click', () => {
      void executeSpoolFlush();
    });

    // Topology Tab Events
    root.querySelector('[data-rd-preset-2vm]')?.addEventListener('click', applyPreset2VmWitness);
    root.querySelector('[data-rd-preset-3node]')?.addEventListener('click', applyPreset3NodeQuorum);

    root.querySelector('[data-rd-regen-cid]')?.addEventListener('click', () => {
      st.draft.clusterId = randomSlugId();
      const cidInp = root.querySelector('#rdClusterIdInp');
      if (cidInp) cidInp.value = st.draft.clusterId;
      markDirtyUi();
    });

    root.querySelectorAll('[data-rd-field]').forEach((el) => {
      const field = el.dataset.rdField;
      el.addEventListener('change', () => {
        if (field === 'enabled') {
          st.draft.enabled = el.checked;
          if (st.draft.enabled && st.draft.mode === 'standalone') {
            st.draft.mode = 'hot-standby';
          } else if (!st.draft.enabled) {
            st.draft.mode = 'standalone';
          }
          st.dirty = true;
          renderAll();
        } else if (field === 'mode') {
          st.draft.mode = el.value;
          st.draft.enabled = el.value !== 'standalone';
          st.dirty = true;
          renderAll();
        } else if (field === 'dbTopology') {
          st.draft.dbTopology = el.value;
          st.dirty = true;
          renderAll();
        } else if (
          field === 'heartbeatIntervalMs' ||
          field === 'failoverTimeoutMs' ||
          field === 'failbackHoldDownMs' ||
          field === 'clockDriftWarnMs'
        ) {
          st.draft[field] = Math.trunc(Number(el.value) || st.draft[field]);
          markDirtyUi();
        } else {
          st.draft[field] = el.value;
          markDirtyUi();
        }
      });
    });

    root.querySelector('[data-rd-detect-nics]')?.addEventListener('click', () => {
      void handleDetectAllNics();
    });

    root.querySelectorAll('[data-rd-detect-ip]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.rdDetectIp);
        void handleDetectIpForNode(idx);
      });
    });

    root.querySelectorAll('[data-rd-pick-nic-url]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pickIdx = Number(btn.dataset.rdPickNicIdx);
        const pickUrl = String(btn.dataset.rdPickNicUrl || '').trim();
        const pickName = String(btn.dataset.rdPickNicName || 'NIC');
        if (!Number.isInteger(pickIdx) || pickIdx < 0 || pickIdx >= st.draft.nodes.length || !pickUrl) return;
        const node = st.draft.nodes[pickIdx];
        node.baseUrl = pickUrl;
        st.dirty = true;
        setBanner('ok', `Selected ${pickName} (${pickUrl}) for node "${node.id || `node-${pickIdx + 1}`}".`);
        renderAll();
      });
    });

    root.querySelector('[data-rd-close-nic-picker]')?.addEventListener('click', () => {
      st.activeNicPickerNodeIdx = null;
      renderAll();
    });

    root.querySelector('[data-rd-add-node]')?.addEventListener('click', () => {
      const nextNum = st.draft.nodes.length + 1;
      const existingIds = new Set(st.draft.nodes.map((n) => n.id));
      let candidateId = `node-${nextNum}`;
      let suffix = nextNum;
      while (existingIds.has(candidateId)) {
        suffix += 1;
        candidateId = `node-${suffix}`;
      }
      const maxPrio = st.draft.nodes.reduce((acc, n) => Math.max(acc, Number(n.priority || 0)), 0);
      st.draft.nodes.push({
        id: candidateId,
        name: `SCADA Node ${suffix}`,
        priority: Math.min(1000, maxPrio + 10),
        baseUrl: `http://192.168.10.${10 + suffix}:4800`,
        syncUrl: '',
        group: `zone-${suffix}`,
      });
      st.dirty = true;
      renderAll();
    });

    root.querySelectorAll('[data-rd-del-node]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.rdDelNode);
        if (!Number.isInteger(idx) || idx < 0 || idx >= st.draft.nodes.length) return;
        if (st.draft.enabled && st.draft.nodes.length <= 2) return;
        st.draft.nodes.splice(idx, 1);
        if (st.activeNicPickerNodeIdx === idx) {
          st.activeNicPickerNodeIdx = null;
        } else if (Number.isInteger(st.activeNicPickerNodeIdx) && st.activeNicPickerNodeIdx > idx) {
          st.activeNicPickerNodeIdx -= 1;
        }
        st.dirty = true;
        renderAll();
      });
    });

    // Node inputs: NEVER call renderAll() on change — update ONLY .env preview slot, sharding dropdowns (if id changed), and dirty indicator so Tab focus is NEVER stolen!
    root.querySelectorAll('tr[data-rd-node-idx]').forEach((row) => {
      const idx = Number(row.dataset.rdNodeIdx);
      row.querySelectorAll('[data-rd-node-field]').forEach((inp) => {
        const field = inp.dataset.rdNodeField;
        inp.addEventListener('change', () => {
          const node = st.draft.nodes[idx];
          if (!node) return;
          if (field === 'priority') {
            node.priority = Math.max(1, Math.min(1000, Math.trunc(Number(inp.value) || 10)));
            inp.value = String(node.priority);
          } else {
            node[field] = inp.value.trim();
          }
          markDirtyUi();
          if (field === 'id' || field === 'baseUrl' || field === 'name') {
            renderEnvPreviewSlot();
          }
          if (field === 'id') {
            renderShardingEditorSlot();
          }
        });
      });
    });

    root.querySelectorAll('[data-rd-witness-field]').forEach((el) => {
      const field = el.dataset.rdWitnessField;
      el.addEventListener('change', () => {
        if (!st.draft.witness) st.draft.witness = defaultClientConfig().witness;
        if (field === 'port' || field === 'timeoutMs') {
          st.draft.witness[field] = Math.trunc(Number(el.value) || 0);
          markDirtyUi();
        } else if (field === 'mode') {
          st.draft.witness[field] = el.value.trim();
          st.dirty = true;
          renderAll();
        } else {
          st.draft.witness[field] = el.value.trim();
          markDirtyUi();
          if (field === 'url' || field === 'secretEnvVar') {
            renderEnvPreviewSlot();
          }
        }
      });
    });

    wireShardingEditorSlot();

    root.querySelectorAll('[data-rd-sf-field]').forEach((el) => {
      const field = el.dataset.rdSfField;
      el.addEventListener('change', () => {
        if (!st.draft.storeAndForward) st.draft.storeAndForward = defaultClientConfig().storeAndForward;
        if (field === 'enabled') {
          st.draft.storeAndForward.enabled = el.checked;
          st.dirty = true;
          renderAll();
        } else if (field === 'maxBufferMb') {
          const mb = Math.max(1, Math.min(2048, Math.trunc(Number(el.value) || 50)));
          st.draft.storeAndForward.maxBufferBytes = mb * 1024 * 1024;
          markDirtyUi();
        } else {
          st.draft.storeAndForward[field] = Math.trunc(Number(el.value) || st.draft.storeAndForward[field]);
          markDirtyUi();
        }
      });
    });

    root.querySelectorAll('[data-rd-sec-field]').forEach((el) => {
      const field = el.dataset.rdSecField;
      el.addEventListener('change', () => {
        if (!st.draft.security) st.draft.security = defaultClientConfig().security;
        if (field === 'replayWindowMs') {
          st.draft.security.replayWindowMs = Math.trunc(Number(el.value) || 30000);
          markDirtyUi();
        } else if (field === 'secretEnvVar') {
          const v = el.value.trim() || 'REDUNDANCY_CLUSTER_SECRET';
          st.draft.security.secretEnvVar = v;
          st.draft.secretEnvVar = v;
          markDirtyUi();
          renderEnvPreviewSlot();
        }
      });
    });

    root.querySelectorAll('[data-rd-lb-field]').forEach((el) => {
      const field = el.dataset.rdLbField;
      el.addEventListener('change', () => {
        if (!st.draft.clientLoadBalancing) st.draft.clientLoadBalancing = { routeReadOnlyToStandby: false };
        st.draft.clientLoadBalancing[field] = el.checked;
        st.dirty = true;
        renderAll();
      });
    });

    root.querySelectorAll('[data-rd-cloud-field]').forEach((el) => {
      const field = el.dataset.rdCloudField;
      el.addEventListener('change', () => {
        if (!st.draft.cloudSync) st.draft.cloudSync = defaultClientConfig().cloudSync;
        if (field === 'enabled' || field === 'allowInsecureHttp') {
          st.draft.cloudSync[field] = el.checked;
          st.dirty = true;
          renderAll();
        } else if (field === 'provider') {
          st.draft.cloudSync.provider = el.value.trim();
          st.dirty = true;
          renderAll();
        } else if (field === 'flushIntervalMs') {
          const val = Math.max(1000, Math.min(300000, Math.trunc(Number(el.value) || 5000)));
          st.draft.cloudSync.flushIntervalMs = val;
          el.value = String(val);
          markDirtyUi();
        } else if (field === 'batchSize') {
          const val = Math.max(10, Math.min(2000, Math.trunc(Number(el.value) || 200)));
          st.draft.cloudSync.batchSize = val;
          el.value = String(val);
          markDirtyUi();
        } else if (field === 'tokenEnvVar') {
          const v = el.value.trim() || 'REDUNDANCY_CLOUD_SYNC_TOKEN';
          st.draft.cloudSync.tokenEnvVar = v;
          el.value = v;
          markDirtyUi();
          renderEnvPreviewSlot();
        } else if (field === 'databaseUrlEnvVar') {
          const v = el.value.trim() || 'REDUNDANCY_CLOUD_DATABASE_URL';
          st.draft.cloudSync.databaseUrlEnvVar = v;
          el.value = v;
          markDirtyUi();
          renderEnvPreviewSlot();
        } else if (field === 'targetUrl') {
          st.draft.cloudSync.targetUrl = el.value.trim();
          markDirtyUi();
        }
      });
    });

    root.querySelector('[data-rd-gen-secret]')?.addEventListener('click', () => {
      void handleGenerateSecret();
    });

    wireEnvPreviewCopyButtons();

    root.querySelector('[data-rd-reload-cfg]')?.addEventListener('click', () => {
      void loadInitialData();
    });
    root.querySelector('[data-rd-save-cfg]')?.addEventListener('click', () => {
      void handleSaveConfig();
    });
  }

  async function loadInitialData() {
    st.loading = true;
    st.activeNicPickerNodeIdx = null;
    renderAll();

    try {
      const [cfgRes, statusRes, eventsRes] = await Promise.all([
        apiJson(`${st.apiBase}/config${qsProject()}`, { signal: st.abortController?.signal }).catch(() => null),
        apiJson(`${st.apiBase}/status${qsProject()}`, { signal: st.abortController?.signal }).catch(() => null),
        apiJson(`${st.apiBase}/events?limit=50${st.projectId ? `&projectId=${encodeURIComponent(st.projectId)}` : ''}`, { signal: st.abortController?.signal }).catch(() => null),
      ]);
      if (!st.mounted) return;

      if (cfgRes?.config) {
        st.draft = normalizeDraftConfig(cfgRes.config);
        st.configHash = String(cfgRes.configHash || '');
        st.secretConfigured = Boolean(cfgRes.secretConfigured);
        st.witnessSecretConfigured = Boolean(cfgRes.witnessSecretConfigured);
      } else if (statusRes?.config) {
        st.draft = normalizeDraftConfig(statusRes.config);
        st.configHash = String(statusRes.configHash || '');
      }

      if (statusRes) {
        st.status = statusRes;
      }
      if (Array.isArray(eventsRes?.events)) {
        st.events = eventsRes.events;
      }

      await fetchProjectDevices();
      if (!st.mounted) return;
      st.dirty = false;
    } catch (err) {
      if (!st.mounted || err?.name === 'AbortError') return;
      setBanner('crit', err.message || 'Failed to load redundancy module data.');
    } finally {
      if (st.mounted) {
        st.loading = false;
        renderAll();
        if (st.activeTab === 'live') {
          startLiveStreams();
        }
      }
    }
  }

  await loadInitialData();
}
