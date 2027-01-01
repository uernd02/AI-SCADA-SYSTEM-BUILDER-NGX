// MERGE AI SCADA SYSTEM BUILDER — Standalone Runner (.env Configuration & Localhost Launcher)
// Siemens WinCC / TIA Portal industrial modal for configuring isolated project .env variables,
// launching the standalone runtime on localhost in a popup-safe tab, and monitoring/stopping it.

import { escHtml } from './utils.js';
import { winccIcon } from './wincc-icons.js';
import { showToast } from './store.js';

const FALLBACK_ENV_SCHEMA = Object.freeze([
  // Server & Network
  {
    key: 'PORT',
    group: 'server',
    label: 'Standalone Port',
    type: 'number',
    secret: false,
    default: '4800',
    placeholder: '4800',
    hint: 'Localhost port for standalone SCADA runtime (must differ from Builder port).',
  },
  {
    key: 'HOST',
    group: 'server',
    label: 'Bind Host',
    type: 'text',
    secret: false,
    default: '127.0.0.1',
    placeholder: '127.0.0.1',
    hint: 'Use 127.0.0.1 for local testing or 0.0.0.0 for LAN / Redundancy.',
  },
  // Standalone Database
  {
    key: 'RUNTIME_DB_ENGINE',
    group: 'database',
    label: 'Database Engine',
    type: 'select',
    secret: false,
    options: ['', 'sqlite', 'postgres'],
    default: 'sqlite',
    placeholder: 'sqlite',
    hint: 'Isolated per-project SQLite by default, or PostgreSQL 16.',
  },
  {
    key: 'RUNTIME_PG_REQUIRED',
    group: 'database',
    label: 'Require PostgreSQL',
    type: 'select',
    secret: false,
    options: ['', 'false', 'true'],
    default: 'false',
    placeholder: 'false',
    hint: 'Fail fast on boot if PostgreSQL is unreachable.',
  },
  {
    key: 'PGHOST',
    group: 'database',
    label: 'PostgreSQL Host',
    type: 'text',
    secret: false,
    default: '127.0.0.1',
    placeholder: '127.0.0.1',
    hint: 'PostgreSQL hostname (used when Database Engine = postgres).',
  },
  {
    key: 'PGPORT',
    group: 'database',
    label: 'PostgreSQL Port',
    type: 'number',
    secret: false,
    default: '5432',
    placeholder: '5432',
    hint: 'PostgreSQL TCP port (default 5432).',
  },
  {
    key: 'PGUSER',
    group: 'database',
    label: 'PostgreSQL User',
    type: 'text',
    secret: false,
    default: 'postgres',
    placeholder: 'postgres',
    hint: 'PostgreSQL role for this standalone project.',
  },
  {
    key: 'PGPASSWORD',
    group: 'database',
    label: 'PostgreSQL Password',
    type: 'password',
    secret: true,
    default: '',
    placeholder: 'Enter PostgreSQL password',
    hint: 'Password for the standalone PostgreSQL user.',
  },
  {
    key: 'PGDATABASE',
    group: 'database',
    label: 'PostgreSQL Database',
    type: 'text',
    secret: false,
    default: '',
    placeholder: 'ngx_runtime_<project_hash>',
    hint: 'Dedicated per-project database name (leave empty when using SQLite).',
  },
  {
    key: 'PGSSLMODE',
    group: 'database',
    label: 'PostgreSQL SSL Mode',
    type: 'select',
    secret: false,
    options: ['disable', 'prefer', 'require', 'verify-ca', 'verify-full'],
    default: 'disable',
    placeholder: 'disable',
    hint: 'TLS mode for PostgreSQL connections.',
  },
  // Security & Ask AI
  {
    key: 'RUNTIME_ENCRYPTION_MASTER_KEY',
    group: 'security',
    label: 'Runtime Encryption Master Key',
    type: 'password',
    secret: true,
    default: '',
    placeholder: 'Optional 32+ char AES-256-GCM key',
    hint: 'Optional 32+ char AES-256-GCM key for AI keys & webhooks.',
  },
  {
    key: 'ASK_AI_LOCAL_ENDPOINT',
    group: 'security',
    label: 'Ask AI Local Endpoint',
    type: 'text',
    secret: false,
    default: '',
    placeholder: 'http://127.0.0.1:11434',
    hint: 'Optional local LLM endpoint (e.g. http://127.0.0.1:11434).',
  },
  {
    key: 'ASK_AI_LOCAL_HOST_ALLOWLIST',
    group: 'security',
    label: 'Ask AI Host Allowlist',
    type: 'text',
    secret: false,
    default: '',
    placeholder: '127.0.0.1,localhost',
    hint: 'Optional comma-separated allowed local hosts.',
  },
  // Redundancy (HA)
  {
    key: 'REDUNDANCY_NODE_ID',
    group: 'redundancy',
    label: 'Redundancy Node ID',
    type: 'text',
    secret: false,
    default: '',
    placeholder: 'node-a',
    hint: 'Unique identifier for this SCADA runtime node in the redundancy cluster.',
  },
  {
    key: 'REDUNDANCY_CLUSTER_SECRET',
    group: 'redundancy',
    label: 'Cluster Secret',
    type: 'password',
    secret: true,
    default: '',
    placeholder: 'Shared cluster HMAC secret',
    hint: 'Shared secret authenticating heartbeat and replication between cluster peers.',
  },
  {
    key: 'REDUNDANCY_WITNESS_SECRET',
    group: 'redundancy',
    label: 'Witness Secret',
    type: 'password',
    secret: true,
    default: '',
    placeholder: 'Shared witness HMAC secret',
    hint: 'Shared secret authenticating the quorum witness arbiter.',
  },
  {
    key: 'REDUNDANCY_WITNESS_PORT',
    group: 'redundancy',
    label: 'Witness Port',
    type: 'number',
    secret: false,
    default: '',
    placeholder: '4890',
    hint: 'TCP port for the redundancy quorum witness service.',
  },
]);

const PG_FIELD_KEYS = new Set([
  'PGHOST',
  'PGPORT',
  'PGUSER',
  'PGPASSWORD',
  'PGDATABASE',
  'PGSSLMODE',
  'RUNTIME_PG_REQUIRED',
]);

const ENV_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
const SECRET_KEY_PATTERN = /SECRET|PASSWORD|PASSWD|PWD|PASS|TOKEN|API_KEY|PRIVATE_KEY|MASTER_KEY|CREDENTIAL|AUTH|DATABASE_URL|PG_URI|REDIS_URL|CONNECTION_STRING/i;
const FORBIDDEN_ENV_PREFIXES = Object.freeze(['NODE_', 'OPENSSL_', 'NGX_']);
const FORBIDDEN_ENV_KEYS = Object.freeze(new Set([
  'PATH',
  'PATHEXT',
  'COMSPEC',
  'SYSTEMROOT',
  'WINDIR',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'DYLD_INSERT_LIBRARIES',
  'DYLD_LIBRARY_PATH',
  'SHELL',
  'ELECTRON_RUN_AS_NODE',
  'UV_THREADPOOL_SIZE',
  'DATA_DIR',
  '__PROTO__',
  'CONSTRUCTOR',
  'PROTOTYPE',
]));

const SAVED_SECRET_PLACEHOLDER = '•••••••• (saved — leave blank to keep)';
const CLEARED_SECRET_PLACEHOLDER = 'Cleared — enter new value or save to remove';

let customVarSeq = 1;
let cachedRunnerStatus = null;

const modalState = {
  open: false,
  loadSeq: 0,
  project: null,
  onStatusChange: null,
  loading: false,
  saving: false,
  launching: false,
  stopping: false,
  forbidden: false,
  loadError: null, // { message: string, code: string } | null
  decryptionError: false,
  builderPort: null,
  hasSavedEnv: false,
  updatedAt: null,
  schema: [],
  defaults: {},
  draftEnv: {},
  customVars: [],
  configuredSecrets: new Set(),
  clearedSecrets: new Set(),
  revealedSecrets: new Set(),
  haExpanded: false,
  resetRuntimeDb: true,
  status: null,
  error: null,
  errorCode: null,
  fieldErrors: {},
  recentLogs: '',
  notice: null, // { level: 'ok' | 'info' | 'warn', text: string, url?: string }
};

function ensureScopedStyles() {
  if (typeof document === 'undefined') return;
  if (document.getElementById('srRunnerScopedStyles')) return;
  const style = document.createElement('style');
  style.id = 'srRunnerScopedStyles';
  style.textContent = `
    @keyframes sr-spin {
      from { transform: rotate(0deg); }
      to { transform: rotate(360deg); }
    }
    .sr-spinner {
      display: inline-block;
      width: 12px;
      height: 12px;
      border: 2px solid #93b7e2;
      border-top-color: #2d5991;
      border-radius: 50%;
      animation: sr-spin 0.75s linear infinite;
      flex-shrink: 0;
    }
    .sr-pg-highlighted {
      background: #eff6fe !important;
      box-shadow: inset 3px 0 0 #2d5991;
    }
    .sr-pg-dimmed {
      opacity: 0.72;
    }
    .sr-field-err {
      border-color: #c42b2b !important;
      background: #fff8f8 !important;
    }
    .sr-ha-details > summary {
      list-style: none;
      cursor: pointer;
      user-select: none;
    }
    .sr-ha-details > summary::-webkit-details-marker {
      display: none;
    }
    .sr-ha-details .sr-ha-caret {
      display: inline-flex;
      transition: transform 0.14s ease;
    }
    .sr-ha-details[open] .sr-ha-caret {
      transform: rotate(90deg);
    }
    .sr-btn-run-primary {
      background: linear-gradient(180deg, #27914c 0%, #1f7a3e 100%) !important;
      border-color: #15582c !important;
      color: #ffffff !important;
    }
    .sr-btn-run-primary:hover:not(:disabled) {
      background: linear-gradient(180deg, #2ea357 0%, #248a46 100%) !important;
      border-color: #114723 !important;
      color: #ffffff !important;
    }
  `;
  document.head.appendChild(style);
}

function escapeCssAttr(val) {
  const s = String(val ?? '');
  return typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(s)
    : s.replace(/["\\]/g, '\\$&');
}

function isBusy() {
  return Boolean(modalState.loading || modalState.saving || modalState.launching || modalState.stopping);
}

function isFormBlocked() {
  return Boolean(modalState.forbidden || modalState.loadError);
}

function isSecretKeyName(key) {
  return SECRET_KEY_PATTERN.test(String(key || '').trim());
}

function isSecretField(field) {
  return Boolean(field?.secret || field?.type === 'password' || isSecretKeyName(field?.key));
}

function extractStatusObject(data) {
  if (!data || typeof data !== 'object') return null;
  if (data.status && typeof data.status === 'object' && !Array.isArray(data.status)) {
    return { ...data.status };
  }
  if (typeof data.running === 'boolean') {
    const { ok: _ok, ...rest } = data;
    return { ...rest };
  }
  return null;
}

function validateSafeHttpUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
  } catch {
    // Invalid URL
  }
  return null;
}

function normalizeGroupBucket(field) {
  const g = String(field?.group || '').trim().toLowerCase();
  const k = String(field?.key || '').trim().toUpperCase();
  if (g.includes('server') || g.includes('network') || k === 'PORT' || k === 'HOST') {
    return 'server';
  }
  if (g.includes('database') || g.includes('db') || g.includes('postgres') || k.startsWith('PG') || k.includes('DB')) {
    return 'database';
  }
  if (g.includes('security') || g.includes('ai') || g.includes('auth') || k.startsWith('ASK_AI') || k.includes('ENCRYPTION')) {
    return 'security';
  }
  if (g.includes('redundancy') || g === 'ha' || /\bha\b/.test(g) || k.startsWith('HA_') || k.startsWith('REDUNDANCY_') || k.startsWith('PEER_')) {
    return 'redundancy';
  }
  return g ? `other:${g}` : 'other:general';
}

function normalizeFieldErrors(rawErrors) {
  const map = {};
  if (!rawErrors) return map;
  if (Array.isArray(rawErrors)) {
    for (const item of rawErrors) {
      if (item && typeof item === 'object') {
        const k = String(item.key || item.field || '').trim();
        const msg = String(item.message || item.error || '').trim();
        if (k && msg) map[k] = msg;
      } else if (typeof item === 'string') {
        const match = item.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*[:\-]\s*(.+)$/);
        if (match) map[match[1]] = match[2].trim();
      }
    }
    return map;
  }
  if (typeof rawErrors === 'object') {
    for (const [k, v] of Object.entries(rawErrors)) {
      if (v) map[String(k)] = String(v);
    }
  }
  return map;
}

function formatRecentLogs(rawLogs) {
  if (!rawLogs) return '';
  if (Array.isArray(rawLogs)) {
    return rawLogs.map((line) => String(line ?? '')).join('\n').trim();
  }
  return String(rawLogs).trim();
}

function formatTimestamp(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleString();
  } catch {
    return String(iso);
  }
}

function writeSafeLoadingTab(tabWin, projectName) {
  try {
    const doc = tabWin?.document;
    if (!doc) return;
    doc.title = 'Starting Standalone SCADA Runtime...';
    if (!doc.body) return;
    doc.body.textContent = '';
    doc.body.style.margin = '0';
    doc.body.style.minHeight = '100vh';
    doc.body.style.display = 'flex';
    doc.body.style.alignItems = 'center';
    doc.body.style.justifyContent = 'center';
    doc.body.style.background = '#edf1f6';
    doc.body.style.color = '#1b222c';
    doc.body.style.fontFamily = "'Segoe UI', Tahoma, Arial, sans-serif";

    const card = doc.createElement('div');
    card.style.background = '#ffffff';
    card.style.border = '1px solid #8c97a8';
    card.style.borderTop = '3px solid #2d5991';
    card.style.padding = '20px 26px';
    card.style.maxWidth = '480px';
    card.style.boxShadow = '0 8px 24px rgba(20, 26, 36, 0.14)';

    const heading = doc.createElement('div');
    heading.style.fontSize = '14px';
    heading.style.fontWeight = '700';
    heading.style.marginBottom = '6px';
    heading.textContent = 'Starting Standalone SCADA Runtime...';

    const sub = doc.createElement('div');
    sub.style.fontSize = '12px';
    sub.style.lineHeight = '1.45';
    sub.style.color = '#4a5869';
    sub.textContent = projectName
      ? `Packaging "${String(projectName)}" and booting isolated localhost runtime. This tab will open automatically once ready.`
      : 'Packaging runnable project and booting isolated localhost runtime. This tab will open automatically once ready.';

    card.appendChild(heading);
    card.appendChild(sub);
    doc.body.appendChild(card);
  } catch {
    // Ignore restricted/closed tab write failures
  }
}

function notifyStatusChange(status) {
  cachedRunnerStatus = status && typeof status === 'object' ? { ...status } : null;
  modalState.status = cachedRunnerStatus ? { ...cachedRunnerStatus } : null;
  try {
    modalState.onStatusChange?.(cachedRunnerStatus ? { ...cachedRunnerStatus } : null);
  } catch {
    // Ignore callback errors
  }
}

export async function syncStandaloneRunnerStatus({ onStatusChange } = {}) {
  try {
    const res = await fetch('/api/standalone-runner/status', {
      credentials: 'same-origin',
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (!data || data.ok === false) return null;
    const extracted = extractStatusObject(data);
    if (extracted) {
      cachedRunnerStatus = { ...extracted };
      if (modalState.open) {
        modalState.status = { ...extracted };
      }
      if (typeof onStatusChange === 'function') {
        onStatusChange({ ...extracted });
      }
      return { ...extracted };
    }
  } catch {
    // Silently ignore network/403 errors during background sync
  }
  return null;
}

function ensureScrimElement() {
  let scrim = document.getElementById('standaloneRunnerScrim');
  if (!scrim) {
    scrim = document.createElement('div');
    scrim.id = 'standaloneRunnerScrim';
    scrim.className = 'scrim';
    scrim.style.paddingTop = '4vh';
    scrim.style.zIndex = '95';
    document.body.appendChild(scrim);

    scrim.addEventListener('click', (e) => {
      if (e.target === scrim && !modalState.launching && !modalState.stopping && !modalState.saving) {
        closeStandaloneRunnerModal();
      }
    });
  }
  return scrim;
}

function handleEscKey(e) {
  if (e.key === 'Escape' && modalState.open) {
    if (modalState.launching || modalState.stopping || modalState.saving) return;
    e.preventDefault();
    closeStandaloneRunnerModal();
  }
}

function closeStandaloneRunnerModal() {
  if (modalState.launching) return;
  modalState.open = false;
  modalState.loadSeq += 1;
  document.removeEventListener('keydown', handleEscKey);

  // Security: scrub all secrets and form state from DOM and memory on close
  modalState.draftEnv = {};
  modalState.customVars = [];
  modalState.defaults = {};
  modalState.configuredSecrets.clear();
  modalState.clearedSecrets.clear();
  modalState.revealedSecrets.clear();
  modalState.recentLogs = '';
  modalState.fieldErrors = {};
  modalState.error = null;
  modalState.errorCode = null;
  modalState.loadError = null;
  modalState.forbidden = false;
  modalState.decryptionError = false;
  modalState.notice = null;

  const scrim = document.getElementById('standaloneRunnerScrim');
  if (scrim) {
    scrim.classList.remove('open');
    scrim.innerHTML = '';
  }
}

function readDomIntoDraft() {
  if (modalState.loading || modalState.forbidden || modalState.loadError) return;
  const scrim = document.getElementById('standaloneRunnerScrim');
  if (!scrim) return;

  scrim.querySelectorAll('[data-sr-key]').forEach((el) => {
    const key = el.getAttribute('data-sr-key');
    if (!key) return;
    if (el.type === 'checkbox') {
      modalState.draftEnv[key] = el.checked ? 'true' : 'false';
    } else {
      modalState.draftEnv[key] = el.value;
    }
  });

  if (scrim.querySelector('#srCustomVarsBody')) {
    const nextCustom = [];
    scrim.querySelectorAll('[data-sr-custom-row]').forEach((row) => {
      const id = row.getAttribute('data-sr-custom-row') || `cv-${customVarSeq++}`;
      const kEl = row.querySelector('[data-sr-custom-key]');
      const vEl = row.querySelector('[data-sr-custom-val]');
      nextCustom.push({
        id,
        key: kEl ? kEl.value : '',
        value: vEl ? vEl.value : '',
      });
    });
    modalState.customVars = nextCustom;
  }

  const resetChk = scrim.querySelector('#srResetRuntimeDb');
  if (resetChk) {
    modalState.resetRuntimeDb = Boolean(resetChk.checked);
  }

  const haDetails = scrim.querySelector('#srHaDetails');
  if (haDetails) {
    modalState.haExpanded = Boolean(haDetails.open);
  }
}

function buildPayloadEnv() {
  readDomIntoDraft();
  const env = {};
  const standardKeys = new Set(modalState.schema.map((f) => f.key));

  for (const field of modalState.schema) {
    const rawVal = modalState.draftEnv[field.key];
    env[field.key] = rawVal === undefined || rawVal === null ? '' : String(rawVal);
  }

  const customErrors = {};
  for (const row of modalState.customVars) {
    const key = String(row.key || '').trim();
    const val = row.value === undefined || row.value === null ? '' : String(row.value);
    if (!key && !val.trim()) continue;
    if (!key) {
      customErrors[row.id] = 'Custom variable name is required when a value is entered.';
      continue;
    }
    if (!ENV_KEY_PATTERN.test(key)) {
      customErrors[row.id] = `Invalid variable name "${key}". Use uppercase A-Z, 0-9, and underscores (starting with A-Z, max 64 chars, e.g. MY_CUSTOM_VAR).`;
      continue;
    }
    const forbiddenPrefix = FORBIDDEN_ENV_PREFIXES.find((prefix) => key.startsWith(prefix));
    if (forbiddenPrefix) {
      customErrors[row.id] = `Variable "${key}" uses reserved prefix "${forbiddenPrefix}" and is forbidden for security reasons.`;
      continue;
    }
    if (FORBIDDEN_ENV_KEYS.has(key)) {
      customErrors[row.id] = `Variable "${key}" is reserved and forbidden for security reasons.`;
      continue;
    }
    if (standardKeys.has(key)) {
      customErrors[row.id] = `"${key}" is already configured in the standard fields above.`;
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(env, key)) {
      customErrors[row.id] = `Duplicate custom variable "${key}".`;
      continue;
    }
    env[key] = val;
  }

  const preserveSecrets = [...modalState.configuredSecrets].filter(
    (k) => Object.prototype.hasOwnProperty.call(env, k) && !modalState.clearedSecrets.has(k) && !String(env[k] || '').trim(),
  );

  return { env, preserveSecrets, customErrors };
}

function shouldAutoExpandHa(schema, env, defaults, configuredSecrets = new Set()) {
  const haFields = schema.filter((f) => normalizeGroupBucket(f) === 'redundancy');
  for (const f of haFields) {
    if (configuredSecrets.has(f.key)) return true;
    const val = String(env?.[f.key] ?? '').trim();
    if (!val) continue;
    const def = String(defaults?.[f.key] ?? '').trim();
    const low = val.toLowerCase();
    if (val !== def && low !== 'false' && low !== 'off' && low !== 'standalone') {
      return true;
    }
    if (def === '' && low !== 'false' && low !== 'off' && low !== 'standalone') {
      return true;
    }
  }
  return false;
}

function applyDbEngineHighlightInPlace(scrim) {
  if (!scrim) return;
  const engEl = scrim.querySelector('[data-sr-key="RUNTIME_DB_ENGINE"]');
  const engine = String(engEl ? engEl.value : (modalState.draftEnv.RUNTIME_DB_ENGINE || 'sqlite')).trim().toLowerCase();
  const isPg = engine === 'postgres';

  const badge = scrim.querySelector('#srDbEngineBadge');
  if (badge) {
    badge.className = isPg ? 'tia-badge info' : 'tia-badge ok';
    badge.textContent = isPg ? 'POSTGRESQL TARGET' : 'SQLITE · ISOLATED';
  }

  scrim.querySelectorAll('[data-sr-pg-cell="true"]').forEach((cell) => {
    cell.classList.toggle('sr-pg-highlighted', isPg);
    cell.classList.toggle('sr-pg-dimmed', !isPg);
  });
}

function renderStatusStripHtml() {
  const st = modalState.status;
  const proj = modalState.project || {};
  const running = Boolean(st && st.running);
  const safeUrl = running ? validateSafeHttpUrl(st.url) : null;
  const isDifferentProject = running && st.projectId && String(st.projectId) !== String(proj.id || '');
  const busy = isBusy();

  const runningName = st?.projectName || st?.projectId || 'Standalone Instance';
  const displayUrl = safeUrl || (st?.port ? `http://127.0.0.1:${st.port}` : 'localhost');

  return `
    <div style="padding:7px 10px;border-bottom:1px solid #a4afbe;background:#e8edf4;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;flex-shrink:0;">
      <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;min-width:0;">
        <span class="tia-badge ${running ? 'ok' : 'offline'}">
          <span style="display:inline-block;width:6px;height:6px;border-radius:50%;background:${running ? '#1f7a3e' : '#7c8899'};"></span>
          <span>${running ? 'RUNNING' : 'STOPPED'}</span>
        </span>
        ${running ? `
          <span style="font-size:11.5px;color:#1b222c;">
            <strong>${escHtml(runningName)}</strong>
            <span style="color:#596678;">on</span>
            <span class="mono" style="color:#1d406b;font-weight:600;">${escHtml(displayUrl)}</span>
            ${st?.pid ? `<span class="mono" style="font-size:10px;color:#596678;margin-left:4px;">(PID ${escHtml(String(st.pid))})</span>` : ''}
          </span>
        ` : `
          <span style="font-size:11px;color:#4a5869;">No standalone SCADA runtime active.</span>
        `}
        ${modalState.builderPort ? `
          <span class="tia-badge" title="Main Builder Server Port">Builder :${escHtml(String(modalState.builderPort))}</span>
        ` : ''}
      </div>
      <div style="display:flex;align-items:center;gap:5px;flex-shrink:0;">
        ${running && safeUrl ? `
          <a class="tia-btn sm" href="${escHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">
            ${winccIcon('external-link', 12)}
            <span>Open Tab</span>
          </a>
        ` : ''}
        ${running ? `
          <button type="button" class="tia-btn sm danger" id="srStopBtn" ${(busy || modalState.forbidden) ? 'disabled' : ''}>
            ${winccIcon('stop', 11)}
            <span>${modalState.stopping ? 'Stopping…' : 'Stop'}</span>
          </button>
        ` : ''}
      </div>
    </div>
    ${isDifferentProject && !modalState.forbidden ? `
      <div class="tia-alert-banner warn" style="margin:8px 10px 0 10px;flex-shrink:0;">
        <span style="display:inline-flex;align-items:center;gap:6px;">
          ${winccIcon('warning', 14)}
          <span>
            Standalone instance <strong>'${escHtml(runningName)}'</strong> is currently running on port
            <span class="mono">${escHtml(String(st.port || 'unknown'))}</span>.
            Clicking <strong>Save &amp; Run</strong> will stop it automatically and start
            <strong>'${escHtml(proj.name || proj.id || 'this project')}'</strong>.
          </span>
        </span>
      </div>
    ` : ''}
  `;
}

function renderFieldRowHtml(field, { isPgField = false, isPgActive = false } = {}) {
  const key = String(field.key);
  const inputId = `srField_${key.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  const val = modalState.draftEnv[key] !== undefined && modalState.draftEnv[key] !== null
    ? String(modalState.draftEnv[key])
    : '';
  const isSecret = isSecretField(field);
  const revealed = modalState.revealedSecrets.has(key);
  const isConfigured = modalState.configuredSecrets.has(key);
  const isCleared = modalState.clearedSecrets.has(key);
  const hasTypedValue = Boolean(val.trim());
  const showSavedState = isSecret && isConfigured && !isCleared && !hasTypedValue;
  const showClearedState = isSecret && isConfigured && isCleared && !hasTypedValue;
  const errMsg = modalState.fieldErrors[key] || '';
  const busy = isBusy();
  const pgAttr = isPgField ? ' data-sr-pg-cell="true"' : '';
  const pgCls = isPgField ? (isPgActive ? ' sr-pg-highlighted' : ' sr-pg-dimmed') : '';
  const errCls = errMsg ? ' sr-field-err' : '';

  let controlHtml = '';
  const hasOptions = Array.isArray(field.options) && field.options.length > 0;
  if (hasOptions || field.type === 'select' || field.type === 'boolean') {
    const rawOpts = hasOptions ? field.options : ['false', 'true'];
    const normalizedOpts = rawOpts.map((o) => {
      const optVal = o && typeof o === 'object' ? String(o.value ?? '') : String(o ?? '');
      const rawLabel = o && typeof o === 'object' ? String(o.label ?? o.value ?? '') : String(o ?? '');
      return {
        value: optVal,
        label: rawLabel.trim() === '' ? '(Default)' : rawLabel,
      };
    });
    const hasCurrent = normalizedOpts.some((o) => o.value === val);
    controlHtml = `
      <select class="tia-select mono${errCls}" id="${escHtml(inputId)}" data-sr-key="${escHtml(key)}" ${busy ? 'disabled' : ''}>
        ${!hasCurrent && val ? `<option value="${escHtml(val)}" selected>${escHtml(val)}</option>` : ''}
        ${normalizedOpts.map((o) => `
          <option value="${escHtml(o.value)}" ${o.value === val ? 'selected' : ''}>${escHtml(o.label)}</option>
        `).join('')}
      </select>
    `;
  } else if (isSecret) {
    const secretPlaceholder = showSavedState
      ? SAVED_SECRET_PLACEHOLDER
      : (showClearedState ? CLEARED_SECRET_PLACEHOLDER : (field.placeholder || ''));
    // Security: NEVER embed secret value in HTML value="" attribute; assigned via DOM after render.
    controlHtml = `
      <div style="display:flex;align-items:center;gap:5px;width:100%;">
        <input
          class="tia-input mono${errCls}"
          id="${escHtml(inputId)}"
          data-sr-key="${escHtml(key)}"
          data-sr-secret-input="true"
          type="${revealed ? 'text' : 'password'}"
          autocomplete="new-password"
          placeholder="${escHtml(secretPlaceholder)}"
          value=""
          style="flex:1 1 auto;min-width:120px;"
          ${busy ? 'disabled' : ''}
        />
        ${showSavedState ? `
          <span class="tia-badge ok" data-sr-saved-pill="${escHtml(key)}" title="Encrypted secret saved on server">SAVED</span>
          <button type="button" class="tia-btn sm" data-sr-clear-secret="${escHtml(key)}" title="Mark saved secret for removal on save" ${busy ? 'disabled' : ''}>Clear</button>
        ` : ''}
        ${showClearedState ? `
          <span class="tia-badge warn" data-sr-cleared-pill="${escHtml(key)}" title="Will be removed when saved">WILL CLEAR</span>
          <button type="button" class="tia-btn sm" data-sr-undo-clear-secret="${escHtml(key)}" title="Keep previously saved secret" ${busy ? 'disabled' : ''}>Undo</button>
        ` : ''}
        <button type="button" class="tia-btn sm" data-sr-toggle-secret="${escHtml(key)}" data-sr-target-id="${escHtml(inputId)}" ${busy ? 'disabled' : ''}>
          ${revealed ? 'Hide' : 'Show'}
        </button>
      </div>
    `;
  } else {
    const inputType = field.type === 'number' ? 'number' : 'text';
    controlHtml = `
      <input
        class="tia-input mono${errCls}"
        id="${escHtml(inputId)}"
        data-sr-key="${escHtml(key)}"
        type="${escHtml(inputType)}"
        autocomplete="off"
        placeholder="${escHtml(field.placeholder || '')}"
        value="${escHtml(val)}"
        ${busy ? 'disabled' : ''}
      />
    `;
  }

  return `
    <dt class="${pgCls.trim()}"${pgAttr} style="flex-direction:column;align-items:flex-start;justify-content:center;gap:1px;">
      <label for="${escHtml(inputId)}" style="cursor:pointer;font-weight:600;color:#2c3d52;">${escHtml(field.label || key)}</label>
      <span class="mono" style="font-size:9.5px;color:#596678;font-weight:400;">${escHtml(key)}</span>
    </dt>
    <dd class="${pgCls.trim()}"${pgAttr} style="flex-direction:column;align-items:stretch;gap:3px;">
      ${controlHtml}
      ${errMsg ? `<div style="font-size:10px;color:#c42b2b;font-weight:600;">${escHtml(errMsg)}</div>` : ''}
      ${field.hint ? `<div style="font-size:10px;color:#596678;line-height:1.3;">${escHtml(field.hint)}</div>` : ''}
    </dd>
  `;
}

function renderCustomVarsHtml() {
  const busy = isBusy();
  const rows = modalState.customVars;
  return `
    <section class="tia-fieldset" style="margin-bottom:0;">
      <div class="tia-fieldset-title">
        <span style="display:inline-flex;align-items:center;gap:5px;">
          ${winccIcon('tags', 13)}
          <span>Custom .env Variables</span>
        </span>
        <button type="button" class="tia-btn sm" id="srAddCustomVarBtn" ${busy ? 'disabled' : ''}>
          ${winccIcon('add', 11)}
          <span>Add Variable</span>
        </button>
      </div>
      <div id="srCustomVarsBody">
        ${rows.length === 0 ? `
          <div style="font-size:11px;color:#596678;padding:4px 2px;">
            No custom variables added. Click <strong>+ Add Variable</strong> to pass extra environment keys into the standalone project's <span class="mono">.env</span>.
          </div>
        ` : `
          <div style="font-size:10px;color:#596678;margin-bottom:5px;">
            Keys must use <span class="mono">UPPER_SNAKE_CASE</span> (A-Z, 0-9, _). Reserved prefixes (<span class="mono">NODE_</span>, <span class="mono">OPENSSL_</span>, <span class="mono">NGX_</span>) are blocked. Secret-like keys are automatically masked.
          </div>
          <div style="display:flex;flex-direction:column;gap:5px;">
            ${rows.map((row) => {
              const trimmedKey = String(row.key || '').trim();
              const isSecret = isSecretKeyName(trimmedKey);
              const revealKey = `custom:${row.id}`;
              const revealed = modalState.revealedSecrets.has(revealKey);
              const isConfigured = Boolean(trimmedKey && modalState.configuredSecrets.has(trimmedKey));
              const isCleared = Boolean(trimmedKey && modalState.clearedSecrets.has(trimmedKey));
              const hasTypedValue = Boolean(String(row.value || '').trim());
              const showSavedState = isSecret && isConfigured && !isCleared && !hasTypedValue;
              const showClearedState = isSecret && isConfigured && isCleared && !hasTypedValue;
              const valPlaceholder = showSavedState
                ? SAVED_SECRET_PLACEHOLDER
                : (showClearedState ? CLEARED_SECRET_PLACEHOLDER : 'value');
              const valInputId = `srCustomVal_${row.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
              const rowErr = modalState.fieldErrors[row.id] || modalState.fieldErrors[trimmedKey] || '';
              return `
                <div data-sr-custom-row="${escHtml(row.id)}" style="display:flex;flex-direction:column;gap:2px;">
                  <div style="display:grid;grid-template-columns:minmax(140px, 210px) minmax(0, 1fr) auto;gap:5px;align-items:center;">
                    <input
                      type="text"
                      class="tia-input mono${rowErr ? ' sr-field-err' : ''}"
                      data-sr-custom-key
                      placeholder="MY_CUSTOM_VAR"
                      title="Uppercase letters, digits, and underscores (e.g. MY_CUSTOM_VAR)"
                      autocomplete="off"
                      value="${escHtml(row.key || '')}"
                      ${busy ? 'disabled' : ''}
                    />
                    <div style="display:flex;align-items:center;gap:4px;min-width:0;">
                      <input
                        id="${escHtml(valInputId)}"
                        type="${isSecret ? (revealed ? 'text' : 'password') : 'text'}"
                        class="tia-input mono"
                        data-sr-custom-val
                        data-sr-custom-secret="${isSecret ? 'true' : 'false'}"
                        placeholder="${escHtml(valPlaceholder)}"
                        autocomplete="${isSecret ? 'new-password' : 'off'}"
                        value="${isSecret ? '' : escHtml(row.value || '')}"
                        style="flex:1 1 auto;min-width:90px;"
                        ${busy ? 'disabled' : ''}
                      />
                      ${showSavedState ? `
                        <span class="tia-badge ok" data-sr-saved-pill="${escHtml(trimmedKey)}" title="Encrypted secret saved on server">SAVED</span>
                        <button type="button" class="tia-btn sm" data-sr-clear-secret="${escHtml(trimmedKey)}" title="Mark saved secret for removal on save" ${busy ? 'disabled' : ''}>Clear</button>
                      ` : ''}
                      ${showClearedState ? `
                        <span class="tia-badge warn" data-sr-cleared-pill="${escHtml(trimmedKey)}" title="Will be removed when saved">WILL CLEAR</span>
                        <button type="button" class="tia-btn sm" data-sr-undo-clear-secret="${escHtml(trimmedKey)}" title="Keep previously saved secret" ${busy ? 'disabled' : ''}>Undo</button>
                      ` : ''}
                      <button
                        type="button"
                        class="tia-btn sm"
                        data-sr-toggle-secret="${escHtml(revealKey)}"
                        data-sr-target-id="${escHtml(valInputId)}"
                        data-sr-custom-toggle-btn
                        style="${isSecret ? '' : 'display:none;'}"
                        ${busy ? 'disabled' : ''}
                      >
                        ${revealed ? 'Hide' : 'Show'}
                      </button>
                    </div>
                    <button
                      type="button"
                      class="tia-btn sm"
                      data-sr-remove-custom="${escHtml(row.id)}"
                      title="Remove variable"
                      aria-label="Remove variable"
                      ${busy ? 'disabled' : ''}
                    >
                      ${winccIcon('delete', 12)}
                    </button>
                  </div>
                  ${rowErr ? `<div style="font-size:10px;color:#c42b2b;font-weight:600;">${escHtml(rowErr)}</div>` : ''}
                </div>
              `;
            }).join('')}
          </div>
        `}
      </div>
    </section>
  `;
}

function hydrateSecretInputsViaDom(scrim) {
  if (!scrim || modalState.loading || modalState.forbidden || modalState.loadError) return;

  scrim.querySelectorAll('[data-sr-secret-input="true"]').forEach((el) => {
    const key = el.getAttribute('data-sr-key');
    if (!key) return;
    const draftVal = modalState.draftEnv[key];
    el.value = draftVal === undefined || draftVal === null ? '' : String(draftVal);
  });

  const customById = new Map(modalState.customVars.map((r) => [r.id, r]));
  scrim.querySelectorAll('[data-sr-custom-row]').forEach((rowEl) => {
    const id = rowEl.getAttribute('data-sr-custom-row');
    const row = customById.get(id);
    if (!row) return;
    const vEl = rowEl.querySelector('[data-sr-custom-val]');
    if (vEl && vEl.getAttribute('data-sr-custom-secret') === 'true') {
      vEl.value = row.value === undefined || row.value === null ? '' : String(row.value);
    }
  });
}

function renderFormBodyHtml() {
  if (modalState.loading) {
    return `
      <div class="tia-empty-state" style="padding:28px 16px;">
        <span class="sr-spinner" style="width:18px;height:18px;"></span>
        <div style="font-weight:600;color:#2c3d52;">Loading standalone .env configuration…</div>
        <div style="font-size:10.5px;color:#596678;">Reading saved environment &amp; runtime status from builder server.</div>
      </div>
    `;
  }

  if (modalState.forbidden) {
    return `
      <div class="tia-alert-banner crit" role="alert" style="margin-bottom:0;padding:14px 16px;align-items:flex-start;gap:10px;">
        <span style="display:inline-flex;margin-top:1px;flex-shrink:0;">${winccIcon('feature-rbac', 18)}</span>
        <div style="display:flex;flex-direction:column;gap:4px;">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <strong style="font-size:12.5px;">SCADA Access Denied</strong>
            <span class="tia-badge crit">${escHtml(modalState.errorCode || 'ADMIN_REQUIRED')}</span>
          </div>
          <div style="font-size:11.5px;color:#5a1919;line-height:1.45;">
            Administrator privileges required to configure or run Standalone Runtime.
          </div>
        </div>
      </div>
    `;
  }

  if (modalState.loadError) {
    return `
      <div class="tia-alert-banner crit" role="alert" style="margin-bottom:0;padding:14px 16px;flex-direction:column;align-items:stretch;gap:8px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <span style="display:inline-flex;align-items:center;gap:6px;font-weight:700;">
            ${winccIcon('error', 15)}
            <span>Unable to load standalone .env configuration</span>
          </span>
          ${modalState.loadError.code ? `<span class="tia-badge crit">${escHtml(modalState.loadError.code)}</span>` : ''}
        </div>
        <div style="font-size:11.5px;color:#5a1919;line-height:1.45;">
          ${escHtml(modalState.loadError.message)}
        </div>
        <div>
          <button type="button" class="tia-btn sm primary" id="srRetryLoadBtn">
            ${winccIcon('refresh', 12)}
            <span>Retry</span>
          </button>
        </div>
      </div>
    `;
  }

  const schema = modalState.schema.length ? modalState.schema : FALLBACK_ENV_SCHEMA;
  const groups = {
    server: [],
    database: [],
    security: [],
    redundancy: [],
    others: new Map(),
  };

  for (const field of schema) {
    const bucket = normalizeGroupBucket(field);
    if (bucket === 'server' || bucket === 'database' || bucket === 'security' || bucket === 'redundancy') {
      groups[bucket].push(field);
    } else {
      const label = String(field.group || 'Additional Settings').trim() || 'Additional Settings';
      if (!groups.others.has(label)) groups.others.set(label, []);
      groups.others.get(label).push(field);
    }
  }

  const dbEngine = String(modalState.draftEnv.RUNTIME_DB_ENGINE || modalState.defaults.RUNTIME_DB_ENGINE || 'sqlite').trim().toLowerCase();
  const isPgActive = dbEngine === 'postgres';
  const busy = isBusy();

  return `
    ${modalState.decryptionError ? `
      <div class="tia-alert-banner warn" role="alert" style="margin-bottom:0;">
        <span style="display:inline-flex;align-items:center;gap:6px;">
          ${winccIcon('warning', 14)}
          <span>Previously saved encrypted .env could not be decrypted. Defaults have been loaded — click <strong>Save .env</strong> or <strong>Save &amp; Run</strong> to overwrite.</span>
        </span>
      </div>
    ` : ''}

    ${modalState.launching ? `
      <div class="tia-alert-banner info" role="status" style="margin-bottom:0;">
        <span style="display:inline-flex;align-items:center;gap:8px;">
          <span class="sr-spinner"></span>
          <span><strong>Packaging runnable project &amp; starting isolated localhost runtime…</strong> Please keep this window open until the standalone tab loads.</span>
        </span>
      </div>
    ` : ''}

    ${modalState.notice ? `
      <div class="tia-alert-banner ${escHtml(modalState.notice.level || 'info')}" role="status" style="margin-bottom:0;">
        <span style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;">
          ${winccIcon(modalState.notice.level === 'ok' ? 'check' : modalState.notice.level === 'warn' ? 'warning' : 'info', 13)}
          <span>${escHtml(modalState.notice.text)}</span>
        </span>
        ${modalState.notice.url ? `
          <a class="tia-btn sm primary" href="${escHtml(modalState.notice.url)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">
            ${winccIcon('external-link', 12)}
            <span>Open ${escHtml(modalState.notice.url)}</span>
          </a>
        ` : ''}
      </div>
    ` : ''}

    ${modalState.error ? `
      <div class="tia-alert-banner crit" role="alert" style="margin-bottom:0;flex-direction:column;align-items:stretch;gap:6px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <span style="display:inline-flex;align-items:center;gap:6px;font-weight:700;">
            ${winccIcon('error', 14)}
            <span>${escHtml(modalState.error)}</span>
          </span>
          ${modalState.errorCode ? `<span class="tia-badge crit">${escHtml(modalState.errorCode)}</span>` : ''}
        </div>
        ${modalState.recentLogs ? `
          <details style="margin-top:2px;">
            <summary style="cursor:pointer;font-size:10.5px;font-weight:600;color:#7a1c1c;">
              View Recent Runtime Logs (Redacted)
            </summary>
            <pre class="mono" style="margin:5px 0 0 0;padding:7px 8px;background:#1e242d;color:#dce3ec;border:1px solid #4c5666;font-size:10px;line-height:1.4;max-height:180px;overflow:auto;white-space:pre-wrap;word-break:break-word;">${escHtml(modalState.recentLogs)}</pre>
          </details>
        ` : ''}
      </div>
    ` : ''}

    ${groups.server.length ? `
      <section class="tia-fieldset" style="margin-bottom:0;">
        <div class="tia-fieldset-title">
          <span style="display:inline-flex;align-items:center;gap:5px;">
            ${winccIcon('network', 13)}
            <span>Server &amp; Network</span>
          </span>
          <span class="tia-badge">LOCALHOST RUNTIME</span>
        </div>
        <dl class="tia-prop-grid">
          ${groups.server.map((f) => renderFieldRowHtml(f)).join('')}
        </dl>
      </section>
    ` : ''}

    ${groups.database.length ? `
      <section class="tia-fieldset" style="margin-bottom:0;">
        <div class="tia-fieldset-title">
          <span style="display:inline-flex;align-items:center;gap:5px;">
            ${winccIcon('feature-historian', 13)}
            <span>Standalone Database</span>
          </span>
          <span id="srDbEngineBadge" class="tia-badge ${isPgActive ? 'info' : 'ok'}">${isPgActive ? 'POSTGRESQL TARGET' : 'SQLITE · ISOLATED'}</span>
        </div>
        <div class="tia-alert-banner info" style="margin-bottom:7px;padding:5px 8px;font-size:11px;">
          <span style="display:inline-flex;align-items:center;gap:6px;">
            ${winccIcon('info', 13)}
            <span>SQLite runs <strong>100% isolated</strong> from the Mother System database. Select <strong>postgres</strong> to highlight and connect to an external PostgreSQL database.</span>
          </span>
        </div>
        <dl class="tia-prop-grid">
          ${groups.database.map((f) => renderFieldRowHtml(f, {
            isPgField: PG_FIELD_KEYS.has(String(f.key).toUpperCase()),
            isPgActive,
          })).join('')}
        </dl>
      </section>
    ` : ''}

    ${groups.security.length ? `
      <section class="tia-fieldset" style="margin-bottom:0;">
        <div class="tia-fieldset-title">
          <span style="display:inline-flex;align-items:center;gap:5px;">
            ${winccIcon('feature-rbac', 13)}
            <span>Security &amp; Ask AI</span>
          </span>
          <span class="tia-badge">WRITE-ONLY SECRETS</span>
        </div>
        <dl class="tia-prop-grid">
          ${groups.security.map((f) => renderFieldRowHtml(f)).join('')}
        </dl>
      </section>
    ` : ''}

    ${groups.redundancy.length ? `
      <details class="tia-fieldset sr-ha-details" id="srHaDetails" style="margin-bottom:0;" ${modalState.haExpanded ? 'open' : ''}>
        <summary class="tia-fieldset-title" style="margin-bottom:0;border-bottom:none;padding-bottom:0;">
          <span style="display:inline-flex;align-items:center;gap:5px;">
            <span class="sr-ha-caret">${winccIcon('chevron-right', 11)}</span>
            ${winccIcon('redundancy', 13)}
            <span>Redundancy (HA)</span>
          </span>
          <span class="tia-badge">${modalState.haExpanded ? 'EXPANDED' : 'OPTIONAL · COLLAPSED'}</span>
        </summary>
        <div style="margin-top:7px;padding-top:7px;border-top:1px solid #c8d0dc;">
          <dl class="tia-prop-grid">
            ${groups.redundancy.map((f) => renderFieldRowHtml(f)).join('')}
          </dl>
        </div>
      </details>
    ` : ''}

    ${Array.from(groups.others.entries()).map(([grpLabel, grpFields]) => `
      <section class="tia-fieldset" style="margin-bottom:0;">
        <div class="tia-fieldset-title">
          <span style="display:inline-flex;align-items:center;gap:5px;">
            ${winccIcon('properties', 13)}
            <span>${escHtml(grpLabel)}</span>
          </span>
        </div>
        <dl class="tia-prop-grid">
          ${grpFields.map((f) => renderFieldRowHtml(f)).join('')}
        </dl>
      </section>
    `).join('')}

    ${renderCustomVarsHtml()}

    <section class="tia-fieldset" style="margin-bottom:0;background:#f4f6f9;">
      <label style="display:flex;align-items:flex-start;gap:7px;cursor:pointer;font-size:11.5px;color:#1b222c;">
        <input
          type="checkbox"
          id="srResetRuntimeDb"
          style="margin-top:2px;"
          ${modalState.resetRuntimeDb ? 'checked' : ''}
          ${busy ? 'disabled' : ''}
        />
        <span>
          <strong>Fresh standalone database (sync latest devices, tags &amp; features)</strong>
          <span style="display:block;font-size:10px;color:#596678;margin-top:1px;">
            Rebuilds the isolated standalone runtime database from your latest builder devices, tags, and features on launch. Uncheck to preserve existing standalone runtime history and alarms.
          </span>
        </span>
      </label>
    </section>
  `;
}

function renderHeaderBadgeHtml() {
  if (modalState.forbidden) {
    return '<span class="tia-badge crit" style="margin-left:4px;">ACCESS DENIED</span>';
  }
  if (modalState.loadError) {
    return '<span class="tia-badge crit" style="margin-left:4px;">LOAD ERROR</span>';
  }
  if (modalState.loading) {
    return '<span class="tia-badge" style="margin-left:4px;">LOADING</span>';
  }
  if (modalState.hasSavedEnv) {
    return '<span class="tia-badge ok" style="margin-left:4px;">.ENV SAVED</span>';
  }
  return '<span class="tia-badge info" style="margin-left:4px;">DEFAULTS</span>';
}

function renderModal({ preserveScroll = true } = {}) {
  const scrim = ensureScrimElement();
  const prevScrollEl = preserveScroll ? scrim.querySelector('#srModalScrollBody') : null;
  const savedScrollTop = prevScrollEl ? prevScrollEl.scrollTop : 0;

  const proj = modalState.project || {};
  const busy = isBusy();
  const actionsDisabled = busy || isFormBlocked();
  const canClose = !modalState.launching && !modalState.stopping && !modalState.saving;

  scrim.innerHTML = `
    <div class="modal-card wide" role="dialog" aria-modal="true" aria-labelledby="srModalTitle"
         style="width:min(840px, 95vw);max-height:88vh;display:flex;flex-direction:column;background:#f4f6f9;border:1px solid #7d8898;border-radius:1px;overflow:hidden;color:#1b222c;">
      <div class="tia-pane-header active-editor">
        <div class="tia-pane-header-left" style="min-width:0;">
          <span class="tia-icon-ok" style="display:inline-flex;color:#7ee2a0;">${winccIcon('run', 13)}</span>
          <span class="tia-pane-header-title" id="srModalTitle">Run / Go Standalone · ${escHtml(proj.name || proj.id || 'SCADA Project')}</span>
          ${renderHeaderBadgeHtml()}
        </div>
        <button class="tia-pane-action-btn" type="button" id="srCloseBtn" aria-label="Close" title="Close" ${canClose ? '' : 'disabled'}>
          ${winccIcon('close', 12)}
        </button>
      </div>

      ${renderStatusStripHtml()}

      <div id="srModalScrollBody" style="overflow-y:auto;flex:1;padding:10px;display:flex;flex-direction:column;gap:8px;min-height:180px;">
        ${renderFormBodyHtml()}
      </div>

      <div style="padding:7px 10px;border-top:1px solid #a4afbe;background:#e8edf4;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;flex-shrink:0;">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <button type="button" class="tia-btn" id="srResetDefaultsBtn" ${actionsDisabled ? 'disabled' : ''}>
            ${winccIcon('refresh', 12)}
            <span>Reset Defaults</span>
          </button>
          ${modalState.updatedAt && !isFormBlocked() ? `
            <span style="font-size:10px;color:#596678;">Last saved: <span class="mono">${escHtml(formatTimestamp(modalState.updatedAt))}</span></span>
          ` : ''}
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <button type="button" class="tia-btn" id="srCancelBtn" ${canClose ? '' : 'disabled'}>Cancel</button>
          <button type="button" class="tia-btn" id="srSaveEnvBtn" ${actionsDisabled ? 'disabled' : ''}>
            ${winccIcon('save', 12)}
            <span>${modalState.saving ? 'Saving…' : 'Save .env'}</span>
          </button>
          <button type="button" class="tia-btn primary sr-btn-run-primary" id="srSaveAndRunBtn" ${actionsDisabled ? 'disabled' : ''}>
            ${modalState.launching ? '<span class="sr-spinner" style="border-color:rgba(255,255,255,0.4);border-top-color:#ffffff;"></span>' : winccIcon('run', 12)}
            <span>${modalState.launching ? 'Launching…' : 'Save & Run'}</span>
          </button>
        </div>
      </div>
    </div>
  `;

  hydrateSecretInputsViaDom(scrim);

  if (preserveScroll) {
    const nextScrollEl = scrim.querySelector('#srModalScrollBody');
    if (nextScrollEl) nextScrollEl.scrollTop = savedScrollTop;
  }

  wireModalEvents(scrim);
}

function wireModalEvents(scrim) {
  scrim.querySelector('#srCloseBtn')?.addEventListener('click', closeStandaloneRunnerModal);
  scrim.querySelector('#srCancelBtn')?.addEventListener('click', closeStandaloneRunnerModal);

  scrim.querySelector('#srRetryLoadBtn')?.addEventListener('click', () => {
    if (!modalState.project?.id || modalState.loading) return;
    const seq = ++modalState.loadSeq;
    modalState.loading = true;
    modalState.loadError = null;
    modalState.forbidden = false;
    modalState.error = null;
    modalState.errorCode = null;
    renderModal({ preserveScroll: false });
    void loadProjectEnv(modalState.project, seq);
  });

  scrim.querySelector('#srStopBtn')?.addEventListener('click', () => {
    void handleStopStandalone();
  });

  scrim.querySelector('#srResetDefaultsBtn')?.addEventListener('click', () => {
    handleResetDefaults();
  });

  scrim.querySelector('#srSaveEnvBtn')?.addEventListener('click', () => {
    void handleSaveEnvOnly();
  });

  scrim.querySelector('#srSaveAndRunBtn')?.addEventListener('click', () => {
    handleSaveAndRunClick();
  });

  // Live highlight PG fields when RUNTIME_DB_ENGINE changes (in-place, zero scroll jump)
  scrim.querySelector('[data-sr-key="RUNTIME_DB_ENGINE"]')?.addEventListener('change', (e) => {
    modalState.draftEnv.RUNTIME_DB_ENGINE = e.target.value;
    applyDbEngineHighlightInPlace(scrim);
  });

  // Clear saved secret marker (explicit removal on save)
  scrim.querySelectorAll('[data-sr-clear-secret]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-sr-clear-secret');
      if (!key) return;
      readDomIntoDraft();
      modalState.clearedSecrets.add(key);
      if (Object.prototype.hasOwnProperty.call(modalState.draftEnv, key)) {
        modalState.draftEnv[key] = '';
      }
      for (const row of modalState.customVars) {
        if (String(row.key || '').trim() === key) {
          row.value = '';
        }
      }
      renderModal({ preserveScroll: true });
    });
  });

  // Undo clear saved secret
  scrim.querySelectorAll('[data-sr-undo-clear-secret]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-sr-undo-clear-secret');
      if (!key) return;
      readDomIntoDraft();
      modalState.clearedSecrets.delete(key);
      renderModal({ preserveScroll: true });
    });
  });

  // Typing into a secret input hides saved/cleared pills while a replacement value is entered
  scrim.querySelectorAll('[data-sr-secret-input="true"]').forEach((inp) => {
    inp.addEventListener('input', () => {
      const key = inp.getAttribute('data-sr-key');
      if (!key) return;
      modalState.draftEnv[key] = inp.value;
      const hasVal = Boolean(inp.value.trim());
      const rowWrap = inp.parentElement;
      if (rowWrap) {
        const escKey = escapeCssAttr(key);
        const pill = rowWrap.querySelector(`[data-sr-saved-pill="${escKey}"]`);
        const clrBtn = rowWrap.querySelector(`[data-sr-clear-secret="${escKey}"]`);
        const clrPill = rowWrap.querySelector(`[data-sr-cleared-pill="${escKey}"]`);
        const undoBtn = rowWrap.querySelector(`[data-sr-undo-clear-secret="${escKey}"]`);
        if (pill) pill.style.display = hasVal ? 'none' : '';
        if (clrBtn) clrBtn.style.display = hasVal ? 'none' : '';
        if (clrPill) clrPill.style.display = hasVal ? 'none' : '';
        if (undoBtn) undoBtn.style.display = hasVal ? 'none' : '';
      }
    });
  });

  // Dynamically mask custom rows when their key name matches SECRET_KEY_PATTERN
  scrim.querySelectorAll('[data-sr-custom-row]').forEach((rowEl) => {
    const id = rowEl.getAttribute('data-sr-custom-row');
    const kEl = rowEl.querySelector('[data-sr-custom-key]');
    const vEl = rowEl.querySelector('[data-sr-custom-val]');
    const toggleBtn = rowEl.querySelector('[data-sr-custom-toggle-btn]');
    const revealKey = `custom:${id}`;

    kEl?.addEventListener('input', () => {
      const secretNow = isSecretKeyName(kEl.value);
      if (vEl) {
        vEl.setAttribute('data-sr-custom-secret', secretNow ? 'true' : 'false');
        vEl.autocomplete = secretNow ? 'new-password' : 'off';
        vEl.type = secretNow ? (modalState.revealedSecrets.has(revealKey) ? 'text' : 'password') : 'text';
      }
      if (toggleBtn) {
        toggleBtn.style.display = secretNow ? '' : 'none';
      }
    });

    vEl?.addEventListener('input', () => {
      const trimmedKey = String(kEl?.value || '').trim();
      const hasVal = Boolean(vEl.value.trim());
      const wrap = vEl.parentElement;
      if (wrap && trimmedKey) {
        const escKey = escapeCssAttr(trimmedKey);
        const pill = wrap.querySelector(`[data-sr-saved-pill="${escKey}"]`);
        const clrBtn = wrap.querySelector(`[data-sr-clear-secret="${escKey}"]`);
        const clrPill = wrap.querySelector(`[data-sr-cleared-pill="${escKey}"]`);
        const undoBtn = wrap.querySelector(`[data-sr-undo-clear-secret="${escKey}"]`);
        if (pill) pill.style.display = hasVal ? 'none' : '';
        if (clrBtn) clrBtn.style.display = hasVal ? 'none' : '';
        if (clrPill) clrPill.style.display = hasVal ? 'none' : '';
        if (undoBtn) undoBtn.style.display = hasVal ? 'none' : '';
      }
    });
  });

  // Secret show/hide toggle in-place (zero focus loss or scroll jump)
  scrim.querySelectorAll('[data-sr-toggle-secret]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-sr-toggle-secret');
      const targetId = btn.getAttribute('data-sr-target-id');
      if (!key || !targetId) return;
      const inp = document.getElementById(targetId);
      if (modalState.revealedSecrets.has(key)) {
        modalState.revealedSecrets.delete(key);
        if (inp) inp.type = 'password';
        btn.textContent = 'Show';
      } else {
        modalState.revealedSecrets.add(key);
        if (inp) inp.type = 'text';
        btn.textContent = 'Hide';
      }
    });
  });

  // Track HA details open state
  scrim.querySelector('#srHaDetails')?.addEventListener('toggle', (e) => {
    modalState.haExpanded = Boolean(e.currentTarget.open);
    const badge = e.currentTarget.querySelector('summary .tia-badge');
    if (badge) {
      badge.textContent = modalState.haExpanded ? 'EXPANDED' : 'OPTIONAL · COLLAPSED';
    }
  });

  // Add / Remove custom .env variables
  scrim.querySelector('#srAddCustomVarBtn')?.addEventListener('click', () => {
    readDomIntoDraft();
    const newId = `cv-${customVarSeq++}`;
    modalState.customVars.push({ id: newId, key: '', value: '' });
    renderModal({ preserveScroll: true });
    const rows = document.querySelectorAll('#standaloneRunnerScrim [data-sr-custom-row]');
    const newRow = Array.from(rows).find((r) => r.getAttribute('data-sr-custom-row') === newId);
    const newKeyInput = newRow?.querySelector('[data-sr-custom-key]');
    if (newKeyInput) {
      newKeyInput.focus();
      newKeyInput.scrollIntoView({ block: 'nearest' });
    }
  });

  scrim.querySelectorAll('[data-sr-remove-custom]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-sr-remove-custom');
      readDomIntoDraft();
      const targetRow = modalState.customVars.find((r) => r.id === id);
      const removedKey = String(targetRow?.key || '').trim();
      if (removedKey && modalState.configuredSecrets.has(removedKey)) {
        modalState.clearedSecrets.add(removedKey);
      }
      modalState.revealedSecrets.delete(`custom:${id}`);
      modalState.customVars = modalState.customVars.filter((r) => r.id !== id);
      delete modalState.fieldErrors[id];
      renderModal({ preserveScroll: true });
    });
  });
}

function handleResetDefaults() {
  if (isBusy() || isFormBlocked()) return;
  readDomIntoDraft();
  modalState.draftEnv = {};
  for (const field of modalState.schema) {
    const defVal = modalState.defaults[field.key];
    modalState.draftEnv[field.key] = isSecretField(field)
      ? ''
      : (defVal === undefined || defVal === null ? '' : String(defVal));
  }
  modalState.customVars = [];
  modalState.revealedSecrets.clear();
  for (const key of modalState.configuredSecrets) {
    modalState.clearedSecrets.add(key);
  }
  modalState.fieldErrors = {};
  modalState.error = null;
  modalState.errorCode = null;
  modalState.recentLogs = '';
  modalState.notice = {
    level: 'info',
    text: 'Form reset to project defaults. Click Save .env or Save & Run to persist changes.',
  };
  renderModal({ preserveScroll: true });
}

function scrubSavedSecretsFromMemory() {
  for (const field of modalState.schema) {
    if (isSecretField(field)) {
      modalState.draftEnv[field.key] = '';
    }
  }
  for (const row of modalState.customVars) {
    if (isSecretKeyName(row.key)) {
      row.value = '';
    }
  }
  modalState.revealedSecrets.clear();
}

async function handleSaveEnvOnly() {
  const proj = modalState.project;
  if (!proj || !proj.id || isBusy() || isFormBlocked()) return;

  const { env, preserveSecrets, customErrors } = buildPayloadEnv();
  if (Object.keys(customErrors).length > 0) {
    modalState.fieldErrors = customErrors;
    modalState.error = 'Please fix the highlighted custom .env variable names before saving.';
    modalState.errorCode = 'VALIDATION_ERROR';
    modalState.notice = null;
    renderModal({ preserveScroll: true });
    return;
  }

  modalState.saving = true;
  modalState.error = null;
  modalState.errorCode = null;
  modalState.fieldErrors = {};
  modalState.recentLogs = '';
  modalState.notice = null;
  renderModal({ preserveScroll: true });

  try {
    const res = await fetch('/api/standalone-runner/env', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: proj.id, env, preserveSecrets }),
    });
    const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    if (res.status === 403) {
      modalState.forbidden = true;
      modalState.errorCode = data.code || 'ADMIN_REQUIRED';
      modalState.error = null;
      return;
    }
    if (!res.ok || !data.ok) {
      modalState.error = data.error || `Failed to save .env (HTTP ${res.status})`;
      modalState.errorCode = data.code || (res.status === 400 ? 'VALIDATION_ERROR' : `HTTP_${res.status}`);
      modalState.fieldErrors = normalizeFieldErrors(data.errors);
      return;
    }

    modalState.hasSavedEnv = true;
    modalState.decryptionError = false;
    modalState.updatedAt = data.updatedAt || new Date().toISOString();
    if (Array.isArray(data.configuredSecrets)) {
      modalState.configuredSecrets = new Set(data.configuredSecrets.map((k) => String(k)));
    }
    modalState.clearedSecrets.clear();
    if (data.env && typeof data.env === 'object') {
      hydrateEnvIntoDraft(data.env, modalState.configuredSecrets);
    }
    scrubSavedSecretsFromMemory();

    modalState.notice = {
      level: 'ok',
      text: `Saved standalone .env configuration for "${proj.name || proj.id}".`,
    };
    showToast(`Standalone .env saved for ${proj.name || proj.id}.`);
  } catch (err) {
    modalState.error = err?.message || 'Network error while saving .env.';
    modalState.errorCode = 'NETWORK_ERROR';
  } finally {
    modalState.saving = false;
    if (modalState.open) renderModal({ preserveScroll: true });
  }
}

function handleSaveAndRunClick() {
  const proj = modalState.project;
  if (!proj || !proj.id || isBusy() || isFormBlocked()) return;

  const { env, preserveSecrets, customErrors } = buildPayloadEnv();
  if (Object.keys(customErrors).length > 0) {
    modalState.fieldErrors = customErrors;
    modalState.error = 'Please fix the highlighted custom .env variable names before launching.';
    modalState.errorCode = 'VALIDATION_ERROR';
    modalState.notice = null;
    renderModal({ preserveScroll: true });
    return;
  }

  // CRITICAL: Synchronously open a blank tab inside the user click gesture before any await
  // so browser popup blockers allow opening the standalone SCADA URL once ready.
  let launchTab = null;
  try {
    launchTab = window.open('', '_blank');
    if (launchTab) {
      writeSafeLoadingTab(launchTab, proj.name || proj.id);
    }
  } catch {
    launchTab = null;
  }

  void executeSaveAndRun({
    projectId: proj.id,
    projectName: proj.name || proj.id,
    env,
    preserveSecrets,
    resetRuntimeDb: Boolean(modalState.resetRuntimeDb),
    launchTab,
  });
}

async function executeSaveAndRun({ projectId, projectName, env, preserveSecrets, resetRuntimeDb, launchTab }) {
  modalState.launching = true;
  modalState.error = null;
  modalState.errorCode = null;
  modalState.fieldErrors = {};
  modalState.recentLogs = '';
  modalState.notice = null;
  renderModal({ preserveScroll: true });

  const closeLaunchTabSafe = () => {
    if (launchTab && !launchTab.closed) {
      try { launchTab.close(); } catch { /* ignore */ }
    }
  };

  try {
    const res = await fetch('/api/standalone-runner/run', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, env, preserveSecrets, resetRuntimeDb }),
    });
    const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));

    const returnedStatus = extractStatusObject(data);
    if (returnedStatus) {
      notifyStatusChange(returnedStatus);
    }

    if (res.status === 403) {
      closeLaunchTabSafe();
      modalState.forbidden = true;
      modalState.errorCode = data.code || 'ADMIN_REQUIRED';
      modalState.error = null;
      if (!returnedStatus) {
        await syncStandaloneRunnerStatus({ onStatusChange: modalState.onStatusChange });
      }
      return;
    }

    if (!res.ok || !data.ok) {
      closeLaunchTabSafe();
      if (!returnedStatus) {
        await syncStandaloneRunnerStatus({ onStatusChange: modalState.onStatusChange });
      }
      modalState.error = data.error || `Failed to launch standalone runtime (HTTP ${res.status}).`;
      modalState.errorCode = data.code || `HTTP_${res.status}`;
      modalState.fieldErrors = normalizeFieldErrors(data.errors);
      modalState.recentLogs = formatRecentLogs(data.recentLogs ?? data.logs);
      showToast(modalState.error);
      return;
    }

    if (!returnedStatus) {
      await syncStandaloneRunnerStatus({ onStatusChange: modalState.onStatusChange });
    }

    const safeUrl = validateSafeHttpUrl(data.url || returnedStatus?.url || modalState.status?.url);
    if (!safeUrl) {
      closeLaunchTabSafe();
      modalState.error = 'Standalone runtime started, but returned an invalid or unsafe launch URL.';
      modalState.errorCode = 'INVALID_LAUNCH_URL';
      return;
    }

    modalState.hasSavedEnv = true;
    modalState.decryptionError = false;
    modalState.updatedAt = data.updatedAt || new Date().toISOString();
    if (Array.isArray(data.configuredSecrets)) {
      modalState.configuredSecrets = new Set(data.configuredSecrets.map((k) => String(k)));
    } else {
      const nextConfigured = new Set(preserveSecrets);
      const schemaByKey = new Map(modalState.schema.map((f) => [f.key, f]));
      for (const [k, v] of Object.entries(env || {})) {
        const field = schemaByKey.get(k);
        if ((field ? isSecretField(field) : isSecretKeyName(k)) && String(v || '').trim()) {
          nextConfigured.add(k);
        }
      }
      modalState.configuredSecrets = nextConfigured;
    }
    modalState.clearedSecrets.clear();
    scrubSavedSecretsFromMemory();

    let tabNavigated = false;
    if (launchTab && !launchTab.closed) {
      try {
        launchTab.opener = null;
        launchTab.location.replace(safeUrl);
        tabNavigated = true;
      } catch {
        tabNavigated = false;
      }
    }
    if (!tabNavigated) {
      try {
        const fallbackWin = window.open(safeUrl, '_blank', 'noopener,noreferrer');
        tabNavigated = Boolean(fallbackWin);
      } catch {
        tabNavigated = false;
      }
    }

    modalState.notice = {
      level: 'ok',
      text: tabNavigated
        ? `Standalone runtime "${projectName}" is live on ${safeUrl}.`
        : `Standalone runtime "${projectName}" is live on ${safeUrl}. Popup was blocked by the browser — click Open to launch.`,
      url: safeUrl,
    };
    showToast(`Standalone SCADA running: ${projectName} (${safeUrl})`);
  } catch (err) {
    closeLaunchTabSafe();
    await syncStandaloneRunnerStatus({ onStatusChange: modalState.onStatusChange });
    modalState.error = err?.message || 'Network error while launching standalone runtime.';
    modalState.errorCode = 'NETWORK_ERROR';
    showToast(modalState.error);
  } finally {
    modalState.launching = false;
    if (modalState.open) renderModal({ preserveScroll: true });
  }
}

async function handleStopStandalone() {
  if (isBusy() || modalState.forbidden) return;
  readDomIntoDraft();
  modalState.stopping = true;
  modalState.error = null;
  modalState.errorCode = null;
  modalState.recentLogs = '';
  modalState.notice = null;
  renderModal({ preserveScroll: true });

  try {
    const res = await fetch('/api/standalone-runner/stop', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    const returnedStatus = extractStatusObject(data);
    if (returnedStatus) {
      notifyStatusChange(returnedStatus);
    }
    if (res.status === 403) {
      modalState.forbidden = true;
      modalState.errorCode = data.code || 'ADMIN_REQUIRED';
      modalState.error = null;
      return;
    }
    if (!res.ok || !data.ok) {
      if (!returnedStatus) {
        await syncStandaloneRunnerStatus({ onStatusChange: modalState.onStatusChange });
      }
      modalState.error = data.error || `Failed to stop standalone runtime (HTTP ${res.status}).`;
      modalState.errorCode = data.code || `HTTP_${res.status}`;
      return;
    }
    if (!returnedStatus) {
      await syncStandaloneRunnerStatus({ onStatusChange: modalState.onStatusChange });
    }
    modalState.notice = {
      level: 'info',
      text: data.stopped
        ? 'Standalone SCADA runtime stopped cleanly.'
        : 'No standalone SCADA runtime was running.',
    };
    showToast(modalState.notice.text);
  } catch (err) {
    await syncStandaloneRunnerStatus({ onStatusChange: modalState.onStatusChange });
    modalState.error = err?.message || 'Network error while stopping standalone runtime.';
    modalState.errorCode = 'NETWORK_ERROR';
  } finally {
    modalState.stopping = false;
    if (modalState.open) renderModal({ preserveScroll: true });
  }
}

function hydrateEnvIntoDraft(envObj, configuredSecrets = modalState.configuredSecrets) {
  const schemaKeys = new Set(modalState.schema.map((f) => f.key));
  const nextDraft = {};
  for (const f of modalState.schema) {
    if (isSecretField(f)) {
      // Server never returns plaintext secrets; keep secret inputs empty in memory/DOM
      nextDraft[f.key] = '';
    } else {
      const v = Object.prototype.hasOwnProperty.call(envObj || {}, f.key)
        ? envObj[f.key]
        : modalState.defaults[f.key];
      nextDraft[f.key] = v === undefined || v === null ? '' : String(v);
    }
  }

  const nextCustom = [];
  const seenCustomKeys = new Set();
  for (const [k, v] of Object.entries(envObj || {})) {
    if (!schemaKeys.has(k)) {
      seenCustomKeys.add(k);
      const isSecret = isSecretKeyName(k);
      nextCustom.push({
        id: `cv-${customVarSeq++}`,
        key: k,
        value: isSecret ? '' : (v === undefined || v === null ? '' : String(v)),
      });
    }
  }
  for (const secretKey of configuredSecrets || []) {
    const k = String(secretKey || '').trim();
    if (k && !schemaKeys.has(k) && !seenCustomKeys.has(k)) {
      seenCustomKeys.add(k);
      nextCustom.push({
        id: `cv-${customVarSeq++}`,
        key: k,
        value: '',
      });
    }
  }

  modalState.draftEnv = nextDraft;
  modalState.customVars = nextCustom;
}

async function loadProjectEnv(project, seq) {
  try {
    const res = await fetch(`/api/standalone-runner/env?projectId=${encodeURIComponent(project.id)}`, {
      credentials: 'same-origin',
      cache: 'no-store',
    });
    const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    if (!modalState.open || seq !== modalState.loadSeq) return;

    if (res.status === 403) {
      modalState.loading = false;
      modalState.forbidden = true;
      modalState.loadError = null;
      modalState.errorCode = data.code || 'ADMIN_REQUIRED';
      renderModal({ preserveScroll: false });
      return;
    }

    if (!res.ok || !data.ok) {
      modalState.loading = false;
      modalState.forbidden = false;
      const rawErr = String(data.error || '');
      const isStaleServer404 = res.status === 404 && /API endpoint not found/i.test(rawErr);
      modalState.loadError = {
        message: isStaleServer404
          ? `${rawErr}. Restart MERGE AI SCADA System Builder (re-run START-MERGE-SCADA.cmd or npm start) to load the new Standalone Runner backend API, then click Retry.`
          : (rawErr || `Failed to load standalone .env configuration (HTTP ${res.status}).`),
        code: isStaleServer404 ? 'SERVER_RESTART_REQUIRED' : (data.code || `HTTP_${res.status}`),
      };
      renderModal({ preserveScroll: false });
      return;
    }

    const hydratedProject = data.project && data.project.id
      ? { ...project, ...data.project }
      : (data.projectId
          ? { ...project, id: String(data.projectId), name: String(data.projectName || project.name || data.projectId) }
          : modalState.project);
    modalState.project = hydratedProject;
    modalState.builderPort = data.builderPort ?? null;
    modalState.hasSavedEnv = Boolean(data.saved ?? data.hasSavedEnv);
    modalState.updatedAt = data.updatedAt || null;
    modalState.decryptionError = data.decryptionError === true;
    modalState.forbidden = false;
    modalState.loadError = null;
    modalState.schema = Array.isArray(data.schema) && data.schema.length > 0
      ? data.schema
      : [...FALLBACK_ENV_SCHEMA];
    modalState.defaults = data.defaults && typeof data.defaults === 'object' ? { ...data.defaults } : {};
    modalState.configuredSecrets = new Set(
      Array.isArray(data.configuredSecrets) ? data.configuredSecrets.map((k) => String(k)) : [],
    );
    modalState.clearedSecrets.clear();
    modalState.revealedSecrets.clear();

    const effectiveEnv = data.env && typeof data.env === 'object' ? data.env : modalState.defaults;
    hydrateEnvIntoDraft(effectiveEnv, modalState.configuredSecrets);
    modalState.haExpanded = shouldAutoExpandHa(
      modalState.schema,
      effectiveEnv,
      modalState.defaults,
      modalState.configuredSecrets,
    );

    const extractedStatus = extractStatusObject(data);
    if (extractedStatus) {
      notifyStatusChange(extractedStatus);
    }

    modalState.loading = false;
    renderModal({ preserveScroll: false });
  } catch (err) {
    if (!modalState.open || seq !== modalState.loadSeq) return;
    modalState.loading = false;
    modalState.forbidden = false;
    modalState.loadError = {
      message: err?.message || 'Unable to reach standalone runner backend endpoint.',
      code: 'NETWORK_ERROR',
    };
    renderModal({ preserveScroll: false });
  }
}

export function openStandaloneRunnerModal(project, { onStatusChange } = {}) {
  if (!project || !project.id) {
    showToast('Open or create a project first to run standalone.');
    return;
  }

  ensureScopedStyles();

  const seq = ++modalState.loadSeq;
  modalState.open = true;
  modalState.project = { id: String(project.id), name: String(project.name || project.id) };
  modalState.onStatusChange = typeof onStatusChange === 'function' ? onStatusChange : null;
  modalState.loading = true;
  modalState.saving = false;
  modalState.launching = false;
  modalState.stopping = false;
  modalState.forbidden = false;
  modalState.loadError = null;
  modalState.decryptionError = false;
  modalState.builderPort = null;
  modalState.hasSavedEnv = false;
  modalState.updatedAt = null;
  modalState.schema = [...FALLBACK_ENV_SCHEMA];
  modalState.defaults = {};
  modalState.draftEnv = {};
  modalState.customVars = [];
  modalState.configuredSecrets = new Set();
  modalState.clearedSecrets = new Set();
  modalState.revealedSecrets = new Set();
  modalState.haExpanded = false;
  modalState.resetRuntimeDb = true;
  modalState.status = cachedRunnerStatus ? { ...cachedRunnerStatus } : null;
  modalState.error = null;
  modalState.errorCode = null;
  modalState.fieldErrors = {};
  modalState.recentLogs = '';
  modalState.notice = null;

  const scrim = ensureScrimElement();
  scrim.classList.add('open');
  document.addEventListener('keydown', handleEscKey);
  renderModal({ preserveScroll: false });

  void loadProjectEnv(modalState.project, seq);
}
