// Siemens TIA Portal / WinCC RT Professional Loading + Login Gate for Main System Builder.
// Strictly self-contained: zero cross-module imports, zero store imports, zero external libraries.
// Talks ONLY to /api/builder-auth/session, /api/builder-auth/login, and /api/builder-auth/logout.

const GATE_ID = 'ngxBuilderBootGate';
const STYLE_ID = 'ngxBuilderBootGateStyle';
const THEME_STORAGE_KEY = 'ngx3_theme';
const COLD_BOOT_DISPLAY_MS = 2300;
const WARM_BOOT_DISPLAY_MS = 1200;
const REDUCED_MOTION_BOOT_MS = 500;
const FADE_OUT_MS = 260;

const SAFE_LOGO_DATA_URL_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+$/i;
const MAX_LOGO_LENGTH = 3_500_000;

const TIA_TITLE_EMBLEM_SVG = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"><rect x="1.5" y="1.5" width="5.5" height="5.5"/><rect x="9" y="1.5" width="5.5" height="5.5"/><rect x="1.5" y="9" width="5.5" height="5.5"/><rect x="9.6" y="9.6" width="4.4" height="4.4" fill="currentColor" stroke="none"/></svg>';
const SUN_ICON_SVG = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="square" aria-hidden="true"><circle cx="8" cy="8" r="2.8"/><line x1="8" y1="1.5" x2="8" y2="3.2"/><line x1="8" y1="12.8" x2="8" y2="14.5"/><line x1="1.5" y1="8" x2="3.2" y2="8"/><line x1="12.8" y1="8" x2="14.5" y2="8"/><line x1="3.4" y1="3.4" x2="4.6" y2="4.6"/><line x1="11.4" y1="11.4" x2="12.6" y2="12.6"/><line x1="12.6" y1="3.4" x2="11.4" y2="4.6"/><line x1="4.6" y1="11.4" x2="3.4" y2="12.6"/></svg>';
const MOON_ICON_SVG = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"><path d="M13.2 9.8A5.6 5.6 0 0 1 6.2 2.8a5.6 5.6 0 1 0 7 7z"/></svg>';
const EYE_OPEN_SVG = '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"><path d="M1.5 8s2.4-4 6.5-4 6.5 4 6.5 4-2.4 4-6.5 4-6.5-4-6.5-4z"/><circle cx="8" cy="8" r="1.8"/></svg>';
const EYE_CLOSED_SVG = '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"><path d="M2 2l12 12"/><path d="M6.4 6.5A2 2 0 0 0 9.5 9.6"/><path d="M3.5 4.8C2.2 6 1.5 8 1.5 8s2.4 4 6.5 4c1.3 0 2.5-.4 3.5-1"/><path d="M6.2 4.2A7 7 0 0 1 8 4c4.1 0 6.5 4 6.5 4a10.4 10.4 0 0 1-1.9 2.3"/></svg>';
const LOCK_ICON_SVG = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"><rect x="3" y="7" width="10" height="7"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/></svg>';
const SHIELD_ICON_SVG = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"><path d="M8 1.8L13.2 4v3.8c0 3.3-2.2 5.6-5.2 6.5-3-.9-5.2-3.2-5.2-6.5V4L8 1.8z"/><polyline points="5.7,8.1 7.3,9.7 10.5,6.4"/></svg>';

const STEP_PENDING_SVG = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="square" aria-hidden="true"><rect x="2.2" y="2.2" width="9.6" height="9.6"/></svg>';
const STEP_RUNNING_SVG = '<svg class="ngx-bgate-spin" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" aria-hidden="true"><circle cx="7" cy="7" r="4.6" stroke-opacity="0.24"/><path d="M7 2.4 A4.6 4.6 0 0 1 11.6 7"/></svg>';
const STEP_OK_SVG = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"><rect x="1.7" y="1.7" width="10.6" height="10.6" stroke-opacity="0.42"/><polyline points="4.1,7.2 6.2,9.3 10.1,4.8"/></svg>';
const STEP_WARN_SVG = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"><polygon points="7,1.8 12.6,11.8 1.4,11.8"/><line x1="7" y1="5.2" x2="7" y2="8.2"/><line x1="7" y1="9.9" x2="7" y2="10.1"/></svg>';
const STEP_CRIT_SVG = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="square" aria-hidden="true"><rect x="1.7" y="1.7" width="10.6" height="10.6"/><line x1="4.6" y1="4.6" x2="9.4" y2="9.4"/><line x1="9.4" y1="4.6" x2="4.6" y2="9.4"/></svg>';

function stepIconForTone(tone) {
  if (tone === 'ok') return STEP_OK_SVG;
  if (tone === 'cyan') return STEP_RUNNING_SVG;
  if (tone === 'warn') return STEP_WARN_SVG;
  if (tone === 'crit') return STEP_CRIT_SVG;
  return STEP_PENDING_SVG;
}

function escHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isSafeLogoDataUrl(val) {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!trimmed || trimmed.length > MAX_LOGO_LENGTH) return false;
  return SAFE_LOGO_DATA_URL_RE.test(trimmed);
}

function sleep(ms) {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

function formatClock(date) {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function resolveCurrentTheme() {
  const attr = document.documentElement.getAttribute('data-theme');
  if (attr === 'light' || attr === 'dark') return attr;
  try {
    const rawSaved = localStorage.getItem(THEME_STORAGE_KEY);
    let saved = rawSaved;
    if (typeof rawSaved === 'string') {
      const trimmed = rawSaved.trim();
      if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
        try {
          const parsed = JSON.parse(trimmed);
          if (typeof parsed === 'string') saved = parsed;
        } catch {
          // Fallback to raw value.
        }
      } else {
        saved = trimmed;
      }
    }
    if (saved === 'light' || saved === 'dark') {
      document.documentElement.setAttribute('data-theme', saved);
      return saved;
    }
  } catch {
    // Ignore storage restriction.
  }
  document.documentElement.setAttribute('data-theme', 'dark');
  return 'dark';
}

function applyThemeChoice(nextTheme, onThemeCheck) {
  const normalized = nextTheme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', normalized);
  try {
    localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // Ignore storage restriction.
  }
  if (typeof onThemeCheck === 'function') {
    try {
      onThemeCheck(normalized);
    } catch {
      // Never allow host callback failure to break auth gate.
    }
  }
  return normalized;
}

async function performLogout() {
  const res = await fetch('/api/builder-auth/logout', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
  });
  let payload = null;
  try {
    payload = await res.json();
  } catch {
    payload = { ok: res.ok };
  }
  return payload || { ok: res.ok };
}

async function fetchBuilderSession() {
  try {
    const res = await fetch('/api/builder-auth/session', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok || !data || data.ok === false) {
      const staleHint = res.status === 404
        ? 'Auth endpoint not loaded (HTTP 404). An older server.mjs process is still running on this port — restart server.mjs (or re-run START-MERGE-SCADA.cmd) and reload.'
        : '';
      return {
        ok: false,
        authenticated: false,
        user: null,
        logo: '',
        error: staleHint || data?.error || `Session verification failed (HTTP ${res.status}).`,
      };
    }
    return {
      ok: true,
      authenticated: Boolean(data.authenticated && data.user),
      user: data.authenticated ? data.user : null,
      logo: typeof data.logo === 'string' ? data.logo : '',
      roles: Array.isArray(data.roles) ? data.roles : [],
      error: '',
    };
  } catch {
    return {
      ok: false,
      authenticated: false,
      user: null,
      logo: '',
      roles: [],
      error: 'Unable to reach authentication service. Verify server connectivity and sign in.',
    };
  }
}

async function submitBuilderLogin(username, password, roleId = '', roleName = '') {
  try {
    const payload = { username, password };
    if (roleId) payload.roleId = roleId;
    if (roleName) payload.role = roleName;
    const res = await fetch('/api/builder-auth/login', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok || !data || data.ok === false || !data.user) {
      const retryHeader = Number(res.headers.get('Retry-After'));
      const retrySec = Number.isFinite(Number(data?.retryAfterSec))
        ? Number(data.retryAfterSec)
        : Number.isFinite(Number(data?.retryAfterSeconds))
          ? Number(data.retryAfterSeconds)
          : Number.isFinite(retryHeader) && retryHeader > 0
            ? retryHeader
            : 0;
      const staleLoginHint = res.status === 404
        ? 'Auth endpoint not loaded (HTTP 404). An older server.mjs process is still running on this port — restart server.mjs (or re-run START-MERGE-SCADA.cmd) and reload.'
        : '';
      return {
        ok: false,
        status: res.status,
        code: typeof data?.code === 'string' ? data.code : '',
        retryAfterSec: retrySec > 0 ? Math.ceil(retrySec) : 0,
        error: staleLoginHint || (typeof data?.error === 'string' && data.error.trim()
          ? data.error.trim()
          : res.status === 429
            ? 'Too many failed login attempts. Please wait before retrying.'
            : res.status === 401
              ? 'Invalid username or password.'
              : `Authentication failed (HTTP ${res.status}).`),
      };
    }
    return {
      ok: true,
      status: res.status,
      user: data.user,
      logo: typeof data.logo === 'string' ? data.logo : '',
    };
  } catch {
    return {
      ok: false,
      status: 0,
      code: 'NETWORK_ERROR',
      retryAfterSec: 0,
      error: 'Network communication error while contacting authentication service.',
    };
  }
}

function buildGateCss() {
  return `
#${GATE_ID},
#${GATE_ID} *,
#${GATE_ID} *::before,
#${GATE_ID} *::after {
  box-sizing: border-box;
}
#${GATE_ID} {
  position: fixed;
  inset: 0;
  z-index: 99999;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 46px 16px 28px;
  overflow-y: auto;
  color: #1b222c;
  font-family: "Segoe UI", Tahoma, Arial, sans-serif;
  font-size: 12px;
  line-height: 1.4;
  background-color: #c7d0dc;
  background-image:
    linear-gradient(to right, rgba(44, 61, 82, 0.06) 1px, transparent 1px),
    linear-gradient(to bottom, rgba(44, 61, 82, 0.06) 1px, transparent 1px),
    linear-gradient(to right, rgba(44, 61, 82, 0.11) 1px, transparent 1px),
    linear-gradient(to bottom, rgba(44, 61, 82, 0.11) 1px, transparent 1px);
  background-size: 20px 20px, 20px 20px, 100px 100px, 100px 100px;
  background-position: -1px -1px;
  opacity: 1;
  transition: opacity ${FADE_OUT_MS}ms ease;
}
#${GATE_ID}.ngx-bgate-closing {
  opacity: 0;
  pointer-events: none;
}
#${GATE_ID}.ngx-bgate-closing .ngx-bgate-card {
  transform: translateY(-2px);
}
#${GATE_ID} .ngx-bgate-topbar {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: 30px;
  padding: 0 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  background: linear-gradient(180deg, #f3f5f8 0%, #dde2ea 100%);
  border-bottom: 1px solid #8c97a8;
  box-shadow: 0 1px 0 rgba(255, 255, 255, 0.6);
  z-index: 2;
}
#${GATE_ID} .ngx-bgate-topmeta {
  display: flex;
  align-items: center;
  gap: 8px;
  font-family: "Segoe UI", Tahoma, Arial, sans-serif;
  font-size: 11px;
  font-weight: 600;
  color: #2c3d52;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
#${GATE_ID} .ngx-bgate-topmeta-sep {
  color: #8c97a8;
}
#${GATE_ID} .ngx-bgate-topmeta-mono {
  font-family: Consolas, "Courier New", monospace;
  font-size: 10.5px;
  font-weight: 600;
  color: #46576c;
  letter-spacing: 0.03em;
}
#${GATE_ID} .ngx-bgate-theme-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 8px;
  background: linear-gradient(180deg, #f8f9fb 0%, #d9e0ea 100%);
  border: 1px solid #8693a4;
  border-radius: 1px;
  color: #1b222c;
  font-family: "Segoe UI", Tahoma, Arial, sans-serif;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
}
#${GATE_ID} .ngx-bgate-theme-btn:hover {
  background: linear-gradient(180deg, #ffffff 0%, #e4eaf2 100%);
  border-color: #5e6c7e;
}
#${GATE_ID} .ngx-bgate-theme-btn:active {
  background: linear-gradient(180deg, #d4dbe5 0%, #e8edf4 100%);
}
#${GATE_ID} .ngx-bgate-theme-btn:focus-visible {
  outline: 1px solid #2d5991;
  outline-offset: 1px;
}
#${GATE_ID} .ngx-bgate-card {
  position: relative;
  width: min(516px, calc(100vw - 24px));
  background: #eef1f6;
  border: 1px solid #5e6c7e;
  border-radius: 1px;
  box-shadow: 0 12px 30px rgba(23, 26, 32, 0.28), 0 2px 6px rgba(23, 26, 32, 0.16);
  overflow: hidden;
  transition: transform ${FADE_OUT_MS}ms ease;
}
#${GATE_ID} .ngx-bgate-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  height: 30px;
  padding: 0 10px;
  background: linear-gradient(180deg, #343942 0%, #1c2026 100%);
  border-bottom: 1px solid #12151a;
  color: #eef2f6;
}
#${GATE_ID} .ngx-bgate-brand {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  color: #eef2f6;
}
#${GATE_ID} .ngx-bgate-brand-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #a9c6e8;
  flex-shrink: 0;
}
#${GATE_ID} .ngx-bgate-brand-title {
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.01em;
  color: #eef2f6;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
#${GATE_ID} .ngx-bgate-ver {
  font-family: Consolas, "Courier New", monospace;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: #cfd9e6;
  background: #252b34;
  border: 1px solid #485364;
  border-radius: 1px;
  padding: 1px 6px;
  white-space: nowrap;
  flex-shrink: 0;
}
#${GATE_ID} .ngx-bgate-subhead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: 24px;
  padding: 0 12px;
  background: linear-gradient(180deg, #445a75 0%, #2c3d52 100%);
  border-bottom: 1px solid #1e2a39;
  color: #f4f7fb;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
}
#${GATE_ID} .ngx-bgate-subhead-code {
  font-family: Consolas, "Courier New", monospace;
  font-size: 10px;
  font-weight: 600;
  color: #c8daee;
}
#${GATE_ID} .ngx-bgate-body {
  padding: 14px 16px 16px;
  background: #eef1f6;
}
#${GATE_ID} .ngx-bgate-phase {
  transition: opacity 160ms ease;
}
#${GATE_ID} .ngx-bgate-phase[hidden] {
  display: none;
}
#${GATE_ID} .ngx-bgate-panel {
  background: #ffffff;
  border: 1px solid #b4bfce;
  border-radius: 1px;
}
#${GATE_ID} .ngx-bgate-panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 10px;
  background: linear-gradient(180deg, #f3f5f8 0%, #dfe5ee 100%);
  border-bottom: 1px solid #b4bfce;
  font-size: 11px;
  font-weight: 600;
  color: #1d242e;
}
#${GATE_ID} .ngx-bgate-boot-banner {
  padding: 11px 12px;
  background: #f4f6f9;
  border: 1px solid #b4bfce;
  border-radius: 1px;
  margin-bottom: 10px;
}
#${GATE_ID} .ngx-bgate-boot-kicker {
  font-family: Consolas, "Courier New", monospace;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.06em;
  color: #3e546e;
  margin-bottom: 2px;
}
#${GATE_ID} .ngx-bgate-boot-title {
  font-size: 14px;
  font-weight: 700;
  color: #18202a;
  letter-spacing: 0.01em;
}
#${GATE_ID} .ngx-bgate-telemetry {
  background: #ffffff;
  border: 1px solid #b4bfce;
  border-radius: 1px;
  margin-bottom: 12px;
}
#${GATE_ID} .ngx-bgate-tline {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 10px;
  border-bottom: 1px solid #d5dce6;
  font-size: 11.5px;
  color: #1d242e;
}
#${GATE_ID} .ngx-bgate-tline:nth-child(even) {
  background: #f8fafc;
}
#${GATE_ID} .ngx-bgate-tline:last-child {
  border-bottom: none;
}
#${GATE_ID} .ngx-bgate-tline-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
#${GATE_ID} .ngx-bgate-step-idx {
  font-family: Consolas, "Courier New", monospace;
  font-size: 10.5px;
  font-weight: 600;
  color: #6b788a;
  flex-shrink: 0;
}
#${GATE_ID} .ngx-bgate-step-name {
  font-family: Consolas, "Courier New", monospace;
  font-size: 11px;
  font-weight: 600;
  color: #1d242e;
  letter-spacing: 0.02em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
#${GATE_ID} .ngx-bgate-led {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  color: #7d8898;
  flex-shrink: 0;
}
#${GATE_ID} .ngx-bgate-led.pending {
  color: #7d8898;
}
#${GATE_ID} .ngx-bgate-led.ok {
  color: #1e7e46;
}
#${GATE_ID} .ngx-bgate-led.cyan {
  color: #2d5991;
}
#${GATE_ID} .ngx-bgate-led.warn {
  color: #b8610d;
}
#${GATE_ID} .ngx-bgate-led.crit {
  color: #b91c1c;
}
#${GATE_ID} .ngx-bgate-spin {
  animation: ngxBgateSpin 0.9s linear infinite;
}
@keyframes ngxBgateSpin {
  0% { transform: rotate(0deg); }
  100% { transform: rotate(360deg); }
}
#${GATE_ID} .ngx-bgate-tline-state {
  font-family: Consolas, "Courier New", monospace;
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.04em;
  color: #6b788a;
  white-space: nowrap;
  flex-shrink: 0;
}
#${GATE_ID} .ngx-bgate-tline-state.pending {
  color: #6b788a;
}
#${GATE_ID} .ngx-bgate-tline-state.ok {
  color: #1e7e46;
}
#${GATE_ID} .ngx-bgate-tline-state.cyan {
  color: #2d5991;
}
#${GATE_ID} .ngx-bgate-tline-state.warn {
  color: #b8610d;
}
#${GATE_ID} .ngx-bgate-tline-state.crit {
  color: #b91c1c;
}
#${GATE_ID} .ngx-bgate-prog-box {
  background: #f4f6f9;
  border: 1px solid #b4bfce;
  border-radius: 1px;
  padding: 9px 10px 10px;
}
#${GATE_ID} .ngx-bgate-prog-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-family: Consolas, "Courier New", monospace;
  font-size: 10.5px;
  color: #364559;
  margin-bottom: 6px;
  letter-spacing: 0.03em;
}
#${GATE_ID} .ngx-bgate-prog-pct {
  color: #1d406b;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}
#${GATE_ID} .ngx-bgate-prog-track {
  position: relative;
  height: 12px;
  width: 100%;
  background: #dfe5ee;
  border: 1px solid #7d8898;
  border-radius: 1px;
  box-shadow: inset 0 1px 2px rgba(28, 32, 38, 0.16);
  overflow: hidden;
}
#${GATE_ID} .ngx-bgate-prog-fill {
  height: 100%;
  width: 0%;
  background: linear-gradient(180deg, #4b7bb5 0%, #2d5991 100%);
  transition: width 60ms linear;
  position: relative;
}
#${GATE_ID} .ngx-bgate-prog-fill.ok {
  background: linear-gradient(180deg, #2f9658 0%, #1e7e46 100%);
}
#${GATE_ID} .ngx-bgate-prog-fill::after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(90deg, transparent 0%, rgba(255, 255, 255, 0.24) 50%, transparent 100%);
  animation: ngxBgateScan 1.4s linear infinite;
}
@keyframes ngxBgateScan {
  0% { transform: translateX(-100%); }
  100% { transform: translateX(100%); }
}
#${GATE_ID} .ngx-bgate-logo-wrap {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: 12px 14px;
  background: #ffffff;
  border: 1px solid #b4bfce;
  border-radius: 1px;
  margin-bottom: 12px;
}
#${GATE_ID} .ngx-bgate-custom-logo {
  max-height: 70px;
  max-width: 280px;
  object-fit: contain;
  display: block;
  margin: 0 auto 6px;
}
#${GATE_ID} .ngx-bgate-emblem {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 4px;
}
#${GATE_ID} .ngx-bgate-emblem-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  background: linear-gradient(180deg, #f5f7fa 0%, #dce3ee 100%);
  border: 1px solid #7d8898;
  border-radius: 1px;
  flex-shrink: 0;
}
#${GATE_ID} .ngx-bgate-emblem-word {
  text-align: left;
}
#${GATE_ID} .ngx-bgate-emblem-main {
  font-size: 15px;
  font-weight: 700;
  letter-spacing: 0.05em;
  color: #1c2430;
  line-height: 1.15;
}
#${GATE_ID} .ngx-bgate-emblem-sub {
  font-family: Consolas, "Courier New", monospace;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
  color: #2d5991;
  margin-top: 2px;
}
#${GATE_ID} .ngx-bgate-sec-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
  padding: 3px 8px;
  font-family: Consolas, "Courier New", monospace;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: #2c3d52;
  background: #f4f6f9;
  border: 1px solid #b4bfce;
  border-radius: 1px;
}
#${GATE_ID} .ngx-bgate-fieldset {
  background: #f4f6f9;
  border: 1px solid #b4bfce;
  border-radius: 1px;
  overflow: hidden;
}
#${GATE_ID} .ngx-bgate-form {
  display: flex;
  flex-direction: column;
  gap: 11px;
  padding: 12px 14px 14px;
}
#${GATE_ID} .ngx-bgate-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
#${GATE_ID} .ngx-bgate-label {
  font-family: "Segoe UI", Tahoma, Arial, sans-serif;
  font-size: 11px;
  font-weight: 600;
  color: #1d242e;
}
#${GATE_ID} .ngx-bgate-input {
  width: 100%;
  height: 30px;
  padding: 0 9px;
  background: #ffffff;
  border: 1px solid #8693a4;
  border-radius: 1px;
  color: #151b23;
  font-family: "Segoe UI", Tahoma, Arial, sans-serif;
  font-size: 12px;
  box-shadow: inset 0 1px 2px rgba(28, 32, 38, 0.06);
  outline: none;
}
#${GATE_ID} .ngx-bgate-input::placeholder {
  color: #7d8898;
}
#${GATE_ID} .ngx-bgate-input:focus {
  border-color: #2d5991;
  box-shadow: 0 0 0 1px #76a3d8 inset;
  background: #ffffff;
}
#${GATE_ID} .ngx-bgate-input:disabled {
  background: #e6ebf2;
  color: #6b788a;
  cursor: not-allowed;
}
#${GATE_ID} .ngx-bgate-select {
  cursor: pointer;
  padding-right: 26px;
}
#${GATE_ID} .ngx-bgate-pw-wrap {
  position: relative;
  display: flex;
  align-items: center;
}
#${GATE_ID} .ngx-bgate-pw-input {
  padding-right: 34px;
}
#${GATE_ID} .ngx-bgate-pw-toggle {
  position: absolute;
  right: 3px;
  top: 50%;
  transform: translateY(-50%);
  width: 26px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: 1px solid transparent;
  border-radius: 1px;
  color: #3e546e;
  cursor: pointer;
}
#${GATE_ID} .ngx-bgate-pw-toggle:hover {
  background: #e4eaf2;
  color: #1b222c;
  border-color: #a4afbe;
}
#${GATE_ID} .ngx-bgate-pw-toggle:focus-visible {
  outline: 1px solid #2d5991;
}
#${GATE_ID} .ngx-bgate-error {
  display: none;
  padding: 8px 10px;
  background: #fef2f2;
  border: 1px solid #b91c1c;
  border-left: 3px solid #b91c1c;
  border-radius: 1px;
  color: #b91c1c;
  font-size: 11.5px;
  line-height: 1.4;
}
#${GATE_ID} .ngx-bgate-error.visible {
  display: block;
}
#${GATE_ID} .ngx-bgate-error-code {
  display: block;
  font-family: Consolas, "Courier New", monospace;
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.04em;
  color: #991b1b;
  margin-bottom: 2px;
}
#${GATE_ID} .ngx-bgate-submit {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  height: 32px;
  width: 100%;
  padding: 0 14px;
  margin-top: 2px;
  background: linear-gradient(180deg, #4b7bb5 0%, #2d5991 100%);
  border: 1px solid #1d406b;
  border-radius: 1px;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.22);
  color: #ffffff;
  font-family: "Segoe UI", Tahoma, Arial, sans-serif;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.02em;
  cursor: pointer;
}
#${GATE_ID} .ngx-bgate-submit:hover:not(:disabled) {
  background: linear-gradient(180deg, #5688c4 0%, #3464a1 100%);
  border-color: #163358;
}
#${GATE_ID} .ngx-bgate-submit:active:not(:disabled) {
  background: linear-gradient(180deg, #2d5991 0%, #23497a 100%);
  box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.25);
}
#${GATE_ID} .ngx-bgate-submit:focus-visible {
  outline: 1px solid #2d5991;
  outline-offset: 2px;
}
#${GATE_ID} .ngx-bgate-submit:disabled {
  background: linear-gradient(180deg, #98a6b8 0%, #7d8da1 100%);
  border-color: #6b7a8e;
  color: #eef2f6;
  cursor: not-allowed;
  box-shadow: none;
}
#${GATE_ID} .ngx-bgate-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 12px;
  background: linear-gradient(180deg, #272c34 0%, #171a20 100%);
  border-top: 1px solid #101318;
  font-family: Consolas, "Courier New", monospace;
  font-size: 10.5px;
  letter-spacing: 0.03em;
  color: #dce3ec;
}
#${GATE_ID} .ngx-bgate-foot-status {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #dce3ec;
}
#${GATE_ID} .ngx-bgate-foot-led {
  width: 7px;
  height: 7px;
  border-radius: 1px;
  background: #7d8898;
  flex-shrink: 0;
}
#${GATE_ID} .ngx-bgate-foot-led.ok {
  background: #34b368;
}
#${GATE_ID} .ngx-bgate-foot-led.cyan {
  background: #5898dc;
}
#${GATE_ID} .ngx-bgate-foot-led.warn {
  background: #e59338;
}
#${GATE_ID} .ngx-bgate-foot-led.crit {
  background: #e05252;
}
#${GATE_ID} .ngx-bgate-foot-status.ok {
  color: #7ee2a8;
  font-weight: 700;
}
#${GATE_ID} .ngx-bgate-foot-status.cyan {
  color: #b7d3f2;
}
#${GATE_ID} .ngx-bgate-foot-status.warn {
  color: #f3c178;
}
#${GATE_ID} .ngx-bgate-foot-status.crit {
  color: #fca5a5;
}
#${GATE_ID} .ngx-bgate-foot-right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
#${GATE_ID} .ngx-bgate-clock {
  color: #dce3ec;
  font-variant-numeric: tabular-nums;
}
#${GATE_ID} .ngx-bgate-foot-sep {
  color: #556173;
}
#${GATE_ID} .ngx-bgate-foot-tag {
  color: #9aa7b8;
  flex-shrink: 0;
}
@media (prefers-reduced-motion: reduce) {
  #${GATE_ID} .ngx-bgate-spin,
  #${GATE_ID} .ngx-bgate-prog-fill::after {
    animation: none;
  }
}
`;
}

function buildDefaultEmblemHtml() {
  return `
    <div class="ngx-bgate-emblem">
      <div class="ngx-bgate-emblem-mark" aria-hidden="true">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke-linecap="square" stroke-linejoin="miter">
          <rect x="2.5" y="2.5" width="7.5" height="7.5" stroke="#2c3d52" stroke-width="1.8" />
          <rect x="14" y="2.5" width="7.5" height="7.5" stroke="#2d5991" stroke-width="1.8" />
          <rect x="2.5" y="14" width="7.5" height="7.5" stroke="#2d5991" stroke-width="1.8" />
          <rect x="14" y="14" width="7.5" height="7.5" fill="#2d5991" />
        </svg>
      </div>
      <div class="ngx-bgate-emblem-word">
        <div class="ngx-bgate-emblem-main">MERGE SCADA</div>
        <div class="ngx-bgate-emblem-sub">TIA ENGINEERING PORTAL</div>
      </div>
    </div>
  `;
}

/**
 * Mount the Siemens TIA Portal / WinCC RT Professional Loading + Login Gate for the Main System Builder.
 *
 * @param {{ onThemeCheck?: ((theme: 'dark' | 'light') => void) | null }} [options]
 * @returns {Promise<{ user: any, logo: string, logout: () => Promise<any> }>}
 */
export async function runBuilderAuthGate({ onThemeCheck } = {}) {
  // Clean up any pre-existing gate nodes before mounting a fresh gate.
  document.getElementById(GATE_ID)?.remove();
  document.getElementById(STYLE_ID)?.remove();

  let activeTheme = resolveCurrentTheme();
  if (typeof onThemeCheck === 'function') {
    try {
      onThemeCheck(activeTheme);
    } catch {
      // Ignore host callback error.
    }
  }

  const styleEl = document.createElement('style');
  styleEl.id = STYLE_ID;
  styleEl.textContent = buildGateCss();
  document.head.appendChild(styleEl);

  const overlay = document.createElement('div');
  overlay.id = GATE_ID;
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', 'MERGE AI SCADA System Builder Authentication');

  overlay.innerHTML = `
    <div class="ngx-bgate-topbar">
      <div class="ngx-bgate-topmeta">
        <span>TIA Engineering Portal</span>
        <span class="ngx-bgate-topmeta-sep" aria-hidden="true">|</span>
        <span class="ngx-bgate-topmeta-mono">ISA-101 CONTROL SHELL</span>
      </div>
      <button type="button" class="ngx-bgate-theme-btn" data-role="themeToggle" aria-label="Switch Theme"></button>
    </div>

    <div class="ngx-bgate-card">
      <div class="ngx-bgate-head">
        <div class="ngx-bgate-brand">
          <span class="ngx-bgate-brand-icon">${TIA_TITLE_EMBLEM_SVG}</span>
          <span class="ngx-bgate-brand-title">MERGE AI SCADA SYSTEM BUILDER — TIA Engineering Portal</span>
        </div>
        <span class="ngx-bgate-ver">TIA · ENT</span>
      </div>

      <div class="ngx-bgate-subhead">
        <span data-role="editorSubhead">System Initialization &amp; Diagnostics</span>
        <span class="ngx-bgate-subhead-code">NODE · LOCAL</span>
      </div>

      <div class="ngx-bgate-body">
        <div class="ngx-bgate-phase" data-role="bootPhase">
          <div class="ngx-bgate-boot-banner">
            <div class="ngx-bgate-boot-kicker">SYS-BOOT · DIAGNOSTIC SEQUENCE</div>
            <div class="ngx-bgate-boot-title">Main System Builder Workstation</div>
          </div>

          <div class="ngx-bgate-telemetry" role="status" aria-live="polite">
            <div class="ngx-bgate-tline" data-step="sqlite">
              <span class="ngx-bgate-tline-left">
                <span class="ngx-bgate-led cyan" data-led="sqlite">${STEP_RUNNING_SVG}</span>
                <span class="ngx-bgate-step-idx">01</span>
                <span class="ngx-bgate-step-name">SQLITE WAL ENGINE</span>
              </span>
              <span class="ngx-bgate-tline-state cyan" data-state="sqlite">INITIALIZING</span>
            </div>
            <div class="ngx-bgate-tline" data-step="drivers">
              <span class="ngx-bgate-tline-left">
                <span class="ngx-bgate-led pending" data-led="drivers">${STEP_PENDING_SVG}</span>
                <span class="ngx-bgate-step-idx">02</span>
                <span class="ngx-bgate-step-name">PROTOCOL DRIVER MATRIX</span>
              </span>
              <span class="ngx-bgate-tline-state pending" data-state="drivers">STANDBY</span>
            </div>
            <div class="ngx-bgate-tline" data-step="rbac">
              <span class="ngx-bgate-tline-left">
                <span class="ngx-bgate-led pending" data-led="rbac">${STEP_PENDING_SVG}</span>
                <span class="ngx-bgate-step-idx">03</span>
                <span class="ngx-bgate-step-name">RBAC SESSION GUARD</span>
              </span>
              <span class="ngx-bgate-tline-state pending" data-state="rbac">PENDING</span>
            </div>
            <div class="ngx-bgate-tline" data-step="shell">
              <span class="ngx-bgate-tline-left">
                <span class="ngx-bgate-led pending" data-led="shell">${STEP_PENDING_SVG}</span>
                <span class="ngx-bgate-step-idx">04</span>
                <span class="ngx-bgate-step-name">ISA-101 WORKSTATION SHELL</span>
              </span>
              <span class="ngx-bgate-tline-state pending" data-state="shell">PENDING</span>
            </div>
          </div>

          <div class="ngx-bgate-prog-box">
            <div class="ngx-bgate-prog-meta">
              <span data-role="progLabel">INITIALIZING WORKSTATION CORE...</span>
              <span class="ngx-bgate-prog-pct" data-role="progPct">0%</span>
            </div>
            <div class="ngx-bgate-prog-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" data-role="progBar">
              <div class="ngx-bgate-prog-fill" data-role="progFill"></div>
            </div>
          </div>
        </div>

        <div class="ngx-bgate-phase" data-role="loginPhase" hidden>
          <div class="ngx-bgate-logo-wrap" data-role="logoSlot"></div>

          <div class="ngx-bgate-fieldset">
            <div class="ngx-bgate-panel-head">
              <span>Operator / Engineer Authentication</span>
              <span class="ngx-bgate-topmeta-mono">SCRYPT · RBAC</span>
            </div>
            <form class="ngx-bgate-form" data-role="loginForm" novalidate>
              <div class="ngx-bgate-field">
                <label class="ngx-bgate-label" for="ngxBuilderAuthRole">Role</label>
                <select
                  id="ngxBuilderAuthRole"
                  class="input ngx-bgate-input ngx-bgate-select"
                  name="roleId"
                  required
                >
                  <option value="">-- Select Role --</option>
                </select>
              </div>

              <div class="ngx-bgate-field">
                <label class="ngx-bgate-label" for="ngxBuilderAuthUser">Username</label>
                <input
                  id="ngxBuilderAuthUser"
                  class="input ngx-bgate-input"
                  type="text"
                  name="username"
                  autocomplete="username"
                  spellcheck="false"
                  autocapitalize="none"
                  placeholder="Enter workstation username"
                  required
                />
              </div>

              <div class="ngx-bgate-field">
                <label class="ngx-bgate-label" for="ngxBuilderAuthPass">Password</label>
                <div class="ngx-bgate-pw-wrap">
                  <input
                    id="ngxBuilderAuthPass"
                    class="input ngx-bgate-input ngx-bgate-pw-input"
                    type="password"
                    name="password"
                    autocomplete="current-password"
                    placeholder="Enter password"
                    required
                  />
                  <button
                    type="button"
                    class="ngx-bgate-pw-toggle"
                    data-role="pwToggle"
                    aria-label="Show password"
                    aria-pressed="false"
                    title="Show / Hide Password"
                  >${EYE_OPEN_SVG}</button>
                </div>
              </div>

              <div class="ngx-bgate-error alarm-crit" data-role="errorBox" role="alert" aria-live="assertive"></div>

              <button type="submit" class="btn primary ngx-bgate-submit" data-role="submitBtn">
                ${LOCK_ICON_SVG}
                <span data-role="submitLabel">Sign In to Workstation</span>
              </button>
            </form>
          </div>
        </div>
      </div>

      <div class="ngx-bgate-foot">
        <span class="ngx-bgate-foot-status cyan" data-role="footStatus">
          <span class="ngx-bgate-foot-led cyan" data-role="footLed"></span>
          <span data-role="footText">VERIFYING BUILDER SESSION...</span>
        </span>
        <span class="ngx-bgate-foot-right">
          <span class="ngx-bgate-clock" data-role="clock">${escHtml(formatClock(new Date()))}</span>
          <span class="ngx-bgate-foot-sep" aria-hidden="true">|</span>
          <span class="ngx-bgate-foot-tag">BUILDER · RBAC</span>
        </span>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);

  const timers = new Set();
  const intervals = new Set();
  let activeRafId = null;
  let rateLimitInterval = null;
  let cleanedUp = false;

  const trackTimeout = (fn, ms) => {
    const id = window.setTimeout(() => {
      timers.delete(id);
      if (!cleanedUp) fn();
    }, ms);
    timers.add(id);
    return id;
  };

  const trackInterval = (fn, ms) => {
    const id = window.setInterval(() => {
      if (!cleanedUp) fn();
    }, ms);
    intervals.add(id);
    return id;
  };

  function clearRateLimitTimer() {
    if (rateLimitInterval !== null) {
      window.clearInterval(rateLimitInterval);
      intervals.delete(rateLimitInterval);
      rateLimitInterval = null;
    }
  }

  function cleanupDom() {
    if (cleanedUp) return;
    cleanedUp = true;
    if (activeRafId !== null && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(activeRafId);
      activeRafId = null;
    }
    for (const id of timers) window.clearTimeout(id);
    timers.clear();
    for (const id of intervals) window.clearInterval(id);
    intervals.clear();
    rateLimitInterval = null;
    overlay.remove();
    styleEl.remove();
  }

  async function fadeOutAndCleanup() {
    overlay.classList.add('ngx-bgate-closing');
    await sleep(FADE_OUT_MS);
    cleanupDom();
  }

  // Element references
  const clockEl = overlay.querySelector('[data-role="clock"]');
  const themeToggleBtn = overlay.querySelector('[data-role="themeToggle"]');
  const editorSubhead = overlay.querySelector('[data-role="editorSubhead"]');
  const bootPhase = overlay.querySelector('[data-role="bootPhase"]');
  const loginPhase = overlay.querySelector('[data-role="loginPhase"]');
  const logoSlot = overlay.querySelector('[data-role="logoSlot"]');
  const progLabel = overlay.querySelector('[data-role="progLabel"]');
  const progPct = overlay.querySelector('[data-role="progPct"]');
  const progBar = overlay.querySelector('[data-role="progBar"]');
  const progFill = overlay.querySelector('[data-role="progFill"]');
  const footStatus = overlay.querySelector('[data-role="footStatus"]');
  const footLed = overlay.querySelector('[data-role="footLed"]');
  const footText = overlay.querySelector('[data-role="footText"]');
  const loginForm = overlay.querySelector('[data-role="loginForm"]');
  const roleSelect = overlay.querySelector('#ngxBuilderAuthRole');
  const userInput = overlay.querySelector('#ngxBuilderAuthUser');
  const passInput = overlay.querySelector('#ngxBuilderAuthPass');
  const pwToggleBtn = overlay.querySelector('[data-role="pwToggle"]');
  const errorBox = overlay.querySelector('[data-role="errorBox"]');
  const submitBtn = overlay.querySelector('[data-role="submitBtn"]');
  const submitLabel = overlay.querySelector('[data-role="submitLabel"]');

  function syncThemeButton() {
    if (!themeToggleBtn) return;
    if (activeTheme === 'dark') {
      themeToggleBtn.innerHTML = `${SUN_ICON_SVG}<span>Daylight</span>`;
      themeToggleBtn.title = 'Switch Workspace to Daylight Theme';
      themeToggleBtn.setAttribute('aria-label', 'Switch Workspace to Daylight Theme');
    } else {
      themeToggleBtn.innerHTML = `${MOON_ICON_SVG}<span>Dark Mode</span>`;
      themeToggleBtn.title = 'Switch Workspace to Control Room Dark Theme';
      themeToggleBtn.setAttribute('aria-label', 'Switch Workspace to Control Room Dark Theme');
    }
  }

  syncThemeButton();
  themeToggleBtn?.addEventListener('click', () => {
    activeTheme = applyThemeChoice(activeTheme === 'dark' ? 'light' : 'dark', onThemeCheck);
    syncThemeButton();
  });

  trackInterval(() => {
    if (clockEl) clockEl.textContent = formatClock(new Date());
  }, 1000);

  function setStepState(stepKey, label, tone) {
    const led = overlay.querySelector(`[data-led="${stepKey}"]`);
    const st = overlay.querySelector(`[data-state="${stepKey}"]`);
    if (led) {
      led.className = `ngx-bgate-led ${tone}`;
      led.innerHTML = stepIconForTone(tone);
    }
    if (st) {
      st.className = `ngx-bgate-tline-state ${tone}`;
      st.textContent = label;
    }
  }

  function setProgress(pct, label, okMode = false) {
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    if (progPct) progPct.textContent = `${clamped}%`;
    if (progBar) progBar.setAttribute('aria-valuenow', String(clamped));
    if (progFill) {
      progFill.style.width = `${clamped}%`;
      progFill.classList.toggle('ok', okMode);
    }
    if (label && progLabel) progLabel.textContent = label;
  }

  function setFooterStatus(text, tone) {
    if (footStatus) footStatus.className = `ngx-bgate-foot-status ${tone}`;
    if (footLed) footLed.className = `ngx-bgate-foot-led ${tone}`;
    if (footText) footText.textContent = text;
  }

  function renderLogoShowcase(logoDataUrl) {
    if (!logoSlot) return;
    logoSlot.innerHTML = '';

    if (isSafeLogoDataUrl(logoDataUrl)) {
      const img = document.createElement('img');
      img.className = 'ngx-bgate-custom-logo';
      img.src = logoDataUrl.trim();
      img.alt = 'MERGE AI SCADA System Builder Logo';
      logoSlot.appendChild(img);

      const subtitle = document.createElement('div');
      subtitle.className = 'ngx-bgate-emblem-sub';
      subtitle.textContent = 'TIA ENGINEERING PORTAL';
      logoSlot.appendChild(subtitle);
    } else {
      const emblemBox = document.createElement('div');
      emblemBox.innerHTML = buildDefaultEmblemHtml();
      logoSlot.appendChild(emblemBox);
    }

    const chip = document.createElement('div');
    chip.className = 'ngx-bgate-sec-chip';
    chip.innerHTML = `${SHIELD_ICON_SVG}<span>SQLITE WAL · SCRYPT AUTH · HTTPONLY SESSION</span>`;
    logoSlot.appendChild(chip);
  }

  function clearError() {
    clearRateLimitTimer();
    if (!errorBox) return;
    errorBox.classList.remove('visible');
    errorBox.innerHTML = '';
  }

  function showError(codeLabel, message, retryAfterSec = 0) {
    clearRateLimitTimer();
    if (!errorBox) return;

    const renderMsg = (remSec) => {
      const suffix = remSec > 0 ? ` Retry available in ${remSec}s.` : '';
      errorBox.innerHTML = `<span class="ngx-bgate-error-code">${escHtml(codeLabel)}</span><span>${escHtml(message + suffix)}</span>`;
      errorBox.classList.add('visible');
    };

    if (retryAfterSec > 0) {
      let remaining = Math.ceil(retryAfterSec);
      renderMsg(remaining);
      if (submitBtn) submitBtn.disabled = true;
      if (submitLabel) submitLabel.textContent = `Locked (${remaining}s)`;
      rateLimitInterval = trackInterval(() => {
        remaining -= 1;
        if (remaining <= 0) {
          clearRateLimitTimer();
          if (submitBtn) submitBtn.disabled = false;
          if (submitLabel) submitLabel.textContent = 'Sign In to Workstation';
          renderMsg(0);
          return;
        }
        renderMsg(remaining);
        if (submitLabel) submitLabel.textContent = `Locked (${remaining}s)`;
      }, 1000);
    } else {
      renderMsg(0);
    }
  }

  // Smooth progressive 0% -> 100% SCADA boot sequence running in parallel with GET /api/builder-auth/session.
  const prefersReducedMotion = Boolean(
    typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  let sessionResolved = false;
  let sessionData = null;
  const sessionPromise = fetchBuilderSession().then((res) => {
    sessionData = res;
    sessionResolved = true;
    return res;
  });

  await new Promise((resolve) => {
    const startTs = performance.now();
    let currentPct = 0;
    let lastMilestone = -1;

    const applyMilestones = (pct) => {
      if (pct >= 10 && lastMilestone < 1) {
        lastMilestone = 1;
        setStepState('sqlite', 'VERIFYING', 'cyan');
        setProgress(pct, 'SQLITE WAL ENGINE · VERIFYING');
      } else if (pct >= 32 && lastMilestone < 2) {
        lastMilestone = 2;
        setStepState('sqlite', 'ONLINE', 'ok');
        setStepState('drivers', 'LOADING', 'cyan');
        setProgress(pct, 'PROTOCOL DRIVER MATRIX · LOADING');
      } else if (pct >= 55 && lastMilestone < 3) {
        lastMilestone = 3;
        setStepState('drivers', 'READY', 'ok');
        setStepState('rbac', 'CHECKING', 'cyan');
        setProgress(pct, 'RBAC SESSION GUARD · VERIFYING');
      } else if (pct >= 74 && lastMilestone < 4) {
        lastMilestone = 4;
        setStepState('shell', 'ARMED', 'ok');
        setProgress(pct, 'ISA-101 WORKSTATION SHELL · ARMED');
      } else if (pct >= 90 && lastMilestone < 5) {
        lastMilestone = 5;
        setProgress(pct, 'FINALIZING SECURITY CLEARANCE...');
      } else {
        setProgress(pct);
      }
    };

    const scheduleNext = (cb) => {
      if (typeof window.requestAnimationFrame === 'function') {
        activeRafId = window.requestAnimationFrame(cb);
      } else {
        trackTimeout(() => cb(performance.now()), 32);
      }
    };

    const tick = (now) => {
      if (cleanedUp) {
        activeRafId = null;
        resolve();
        return;
      }
      const targetDuration = prefersReducedMotion
        ? REDUCED_MOTION_BOOT_MS
        : (sessionResolved && sessionData?.authenticated ? WARM_BOOT_DISPLAY_MS : COLD_BOOT_DISPLAY_MS);
      const elapsed = Math.max(0, now - startTs);
      const linearT = Math.min(1, elapsed / targetDuration);
      // Smooth ease-out curve so percentage ticks naturally: 0% -> 18% -> 35% -> 50% -> 59% -> 68% -> 84% -> 100%
      const eased = 1 - Math.pow(1 - linearT, 2.2);
      const maxCap = sessionResolved ? 100 : 91;
      const desiredPct = Math.min(maxCap, eased * 100);
      const nextPct = desiredPct > currentPct
        ? Math.min(desiredPct, currentPct + (prefersReducedMotion ? 10 : 2.6))
        : currentPct;
      currentPct = nextPct;
      applyMilestones(currentPct);

      if (sessionResolved && linearT >= 1 && currentPct >= 99.5) {
        activeRafId = null;
        setProgress(100);
        resolve();
        return;
      }
      scheduleNext(tick);
    };

    scheduleNext(tick);
  });

  const session = sessionData || await sessionPromise;
  const safeSessionLogo = isSafeLogoDataUrl(session.logo) ? session.logo.trim() : '';

  if (session.authenticated && session.user) {
    setStepState('sqlite', 'ONLINE', 'ok');
    setStepState('drivers', 'READY', 'ok');
    setStepState('rbac', 'VERIFIED', 'ok');
    setStepState('shell', 'ARMED', 'ok');
    setProgress(100, 'ACCESS GRANTED · INITIALIZING WORKSTATION', true);
    setFooterStatus('ACCESS GRANTED · INITIALIZING WORKSTATION', 'ok');
    await sleep(prefersReducedMotion ? 120 : 280);
    await fadeOutAndCleanup();
    return {
      user: session.user,
      logo: safeSessionLogo,
      logout: performLogout,
    };
  }

  // Transition smoothly into Main System Builder Sign-In Console inside the same backdrop.
  setStepState('sqlite', 'ONLINE', 'ok');
  setStepState('drivers', 'READY', 'ok');
  setStepState('rbac', 'AUTH REQUIRED', 'warn');
  setStepState('shell', 'ARMED', 'ok');
  setProgress(100, 'WORKSTATION READY · SIGN IN REQUIRED');
  setFooterStatus('SESSION LOCKED · AUTHENTICATION REQUIRED', 'warn');
  await sleep(prefersReducedMotion ? 80 : 220);
  renderLogoShowcase(safeSessionLogo);

  const availableRoles = Array.isArray(session.roles) ? session.roles : [];
  if (roleSelect) {
    const opts = ['<option value="">-- Select Role --</option>'];
    for (const r of availableRoles) {
      if (!r || !r.id || !r.name) continue;
      opts.push(`<option value="${escHtml(r.id)}" data-role-name="${escHtml(r.name)}">${escHtml(r.name)}</option>`);
    }
    roleSelect.innerHTML = opts.join('');
    if (availableRoles.length === 1) {
      roleSelect.value = String(availableRoles[0].id);
    }
  }

  if (editorSubhead) editorSubhead.textContent = 'Operator / Engineer Authentication';
  if (bootPhase) bootPhase.hidden = true;
  if (loginPhase) loginPhase.hidden = false;

  if (!session.ok && session.error) {
    showError('SESSION CHECK FAULT', session.error);
  }

  trackTimeout(() => {
    if (roleSelect && !roleSelect.value && availableRoles.length > 0) {
      roleSelect.focus();
    } else {
      userInput?.focus();
    }
  }, 40);

  // Show / Hide password toggle
  pwToggleBtn?.addEventListener('click', () => {
    if (!passInput || !pwToggleBtn) return;
    const isRevealed = passInput.type === 'text';
    passInput.type = isRevealed ? 'password' : 'text';
    pwToggleBtn.innerHTML = isRevealed ? EYE_OPEN_SVG : EYE_CLOSED_SVG;
    pwToggleBtn.setAttribute('aria-pressed', isRevealed ? 'false' : 'true');
    pwToggleBtn.setAttribute('aria-label', isRevealed ? 'Show password' : 'Hide password');
  });

  // Resolve promise only once authentication succeeds.
  return new Promise((resolve) => {
    let submitting = false;

    loginForm?.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (submitting || rateLimitInterval !== null) return;

      const selectedRoleId = String(roleSelect?.value || '').trim();
      const selectedRoleOpt = roleSelect?.selectedOptions?.[0] || null;
      const selectedRoleName = String(selectedRoleOpt?.getAttribute('data-role-name') || '').trim();
      const username = String(userInput?.value || '').trim();
      const password = String(passInput?.value || '');

      if (availableRoles.length > 0 && !selectedRoleId) {
        showError('ROLE REQUIRED · 400', 'Please select your assigned role before signing in.');
        roleSelect?.focus();
        return;
      }

      if (!username || !password) {
        showError('INPUT REQUIRED · 400', 'Please enter both username and password.');
        if (!username) {
          userInput?.focus();
        } else {
          passInput?.focus();
        }
        return;
      }

      submitting = true;
      clearError();
      if (submitBtn) submitBtn.disabled = true;
      if (submitLabel) submitLabel.textContent = 'Verifying Credentials...';
      setFooterStatus('VERIFYING SCRYPT CREDENTIALS...', 'cyan');

      const result = await submitBuilderLogin(username, password, selectedRoleId, selectedRoleName);

      if (result.ok && result.user) {
        if (roleSelect) roleSelect.disabled = true;
        if (userInput) userInput.disabled = true;
        if (passInput) passInput.disabled = true;
        if (pwToggleBtn) pwToggleBtn.disabled = true;
        if (submitLabel) submitLabel.textContent = 'Access Granted';
        setFooterStatus('ACCESS GRANTED · INITIALIZING WORKSTATION', 'ok');

        const finalLogo = isSafeLogoDataUrl(result.logo)
          ? result.logo.trim()
          : safeSessionLogo;

        await sleep(300);
        await fadeOutAndCleanup();
        resolve({
          user: result.user,
          logo: finalLogo,
          logout: performLogout,
        });
        return;
      }

      submitting = false;
      if (submitBtn) submitBtn.disabled = false;
      if (submitLabel) submitLabel.textContent = 'Sign In to Workstation';

      const statusTag = result.status === 429
        ? 'RATE LIMIT · 429'
        : result.code === 'ROLE_MISMATCH'
          ? 'ROLE MISMATCH · 403'
          : result.status === 401
            ? 'AUTH DENIED · 401'
            : result.status === 403
              ? 'ACCESS BLOCKED · 403'
              : result.status > 0
                ? `AUTH FAULT · ${result.status}`
                : 'LINK FAULT';

      setFooterStatus('AUTHENTICATION REJECTED · RETRY REQUIRED', 'crit');
      showError(statusTag, result.error, result.status === 429 ? result.retryAfterSec : 0);

      if (result.code === 'ROLE_MISMATCH' && roleSelect) {
        roleSelect.focus();
      } else if (passInput) {
        passInput.value = '';
        passInput.focus();
      }
    });
  });
}
