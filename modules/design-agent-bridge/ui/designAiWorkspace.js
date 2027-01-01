// Multi-Chat Non-Blocking Design Builder AI Workspace & Interactive Preview/Library/Template/Download UI
// Connects to the Design Builder AI Python sidecar via the authenticated MERGE reverse proxy (`/api/design-agent/*`).
// Security Invariants:
// - Strict XSS hygiene: ALL dynamic text is escaped via `escHtml()`; NEVER injects raw HTML or raw `<svg>` markup.
// - PNG & SVG previews render strictly through sanitized base64 `<img src="data:...">` so embedded scripts cannot run.
// - Cloud API keys are sent only to RAM-only server endpoints and never persisted in localStorage/sessionStorage.
// - All fetch calls send `credentials: 'same-origin'` and `X-Requested-With: XMLHttpRequest` (and JSON Content-Type on mutations).

const AGENT_API_BASE = '/api/design-agent';
const STYLE_ELEMENT_ID = 'daiWorkspaceScopedStyles';

const QUICK_PROMPTS = Object.freeze([
  {
    label: 'Siemens V20 VFD + Run/Stop/Reset/Hz Faceplate',
    prompt: 'Build a Siemens SINAMICS V20 VFD drive station with an IEC 62443 write-guarded Run/Stop/Reset/Hz Speed Setpoint faceplate (0..50 Hz scaled to 0..16384), telemetry KPIs, and proposed Modbus register mappings.',
  },
  {
    label: '6-DOF Robotic Palletizing Cell (3D GLB)',
    prompt: 'Design a 6-DOF industrial robotic palletizing workcell with articulated 3D GLB model (JOINT_* / PART_* / PORT_* nodes), conveyor infeed, safety interlock status, and ISA-101 HMI overview.',
  },
  {
    label: 'Pump & Tank ISA-101 Digital Twin',
    prompt: 'Create a Pump & Tank ISA-101 High-Performance SCADA Digital Twin with level transmitter, feed pump, control valve, 2D+3D layout, pipe routing, and live tag bindings.',
  },
  {
    label: 'Custom ISA-101 SVG Industrial Symbol',
    prompt: 'Craft a custom ISA-101 sanitized 2D SVG industrial heat exchanger symbol with semantic part-* animation hooks and inlet/outlet/signal data-port anchors.',
  },
]);

const BREAKDOWN_META = Object.freeze([
  { key: 'structural', label: 'Structural Integrity', max: 25 },
  { key: 'spatial', label: 'Spatial Hygiene (2D/3D)', max: 25 },
  { key: 'safety_and_faceplate', label: 'Safety & Faceplate Guards', max: 25 },
  { key: 'assets', label: 'Asset Quality (SVG/GLB/PNG)', max: 15 },
  { key: 'completeness', label: 'Completeness & Richness', max: 10 },
]);

const CLOUD_SECRET_PROVIDERS = Object.freeze([
  { id: 'gemini', label: 'Google Gemini', placeholder: 'AIza... (RAM only)' },
  { id: 'openai', label: 'OpenAI', placeholder: 'sk-... (RAM only)' },
  { id: 'groq_free', label: 'Groq Cloud', placeholder: 'gsk_... (RAM only)' },
  { id: 'openrouter', label: 'OpenRouter', placeholder: 'sk-or-... (RAM only)' },
  { id: 'deepseek', label: 'DeepSeek', placeholder: 'sk-... (RAM only)' },
]);

// ---------------------------------------------------------------------------
// Strict XSS & Encoding Utilities
// ---------------------------------------------------------------------------

function cssEscape(value) {
  const s = String(value || '');
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(s);
  }
  return s.replace(/[^A-Za-z0-9_-]/g, '\\$&');
}

function escHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeBase64(b64) {
  return String(b64 || '').replace(/[^A-Za-z0-9+/=]/g, '');
}

function utf8ToBase64(text) {
  const bytes = new TextEncoder().encode(String(text || ''));
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function assetToSafeImgSrc(asset) {
  if (!asset || typeof asset !== 'object') return '';
  if (asset.kind === 'png' && asset.content_base64) {
    const clean = sanitizeBase64(asset.content_base64);
    return clean ? `data:image/png;base64,${clean}` : '';
  }
  if (asset.kind === 'svg') {
    if (asset.content_base64) {
      const clean = sanitizeBase64(asset.content_base64);
      return clean ? `data:image/svg+xml;base64,${clean}` : '';
    }
    if (asset.content_text) {
      const encoded = sanitizeBase64(utf8ToBase64(asset.content_text));
      return encoded ? `data:image/svg+xml;base64,${encoded}` : '';
    }
  }
  return '';
}

function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTimeShort(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '';
  }
}

function makeClientThreadId() {
  const rand = Math.random().toString(36).slice(2, 8);
  return `thr_${Date.now().toString(36)}${rand}`;
}

function parseFilenameFromDisposition(headerVal, fallbackName) {
  const raw = String(headerVal || '');
  const match = raw.match(/filename\*?=(?:UTF-8'')?["']?([^"';\r\n]+)["']?/i);
  if (match && match[1]) {
    try {
      return decodeURIComponent(match[1].trim());
    } catch {
      return match[1].trim();
    }
  }
  return fallbackName;
}

function getStatusMeta(status) {
  const s = String(status || 'idle').toLowerCase();
  if (s === 'running' || s === 'queued') {
    return { cls: 'running', label: s === 'queued' ? 'Queued' : 'Running', pulsing: true };
  }
  if (s === 'preview_ready' || s === 'completed') {
    return { cls: 'ready', label: 'Preview Ready', pulsing: false };
  }
  if (s === 'failed') {
    return { cls: 'failed', label: 'Failed', pulsing: false };
  }
  if (s === 'cancelled') {
    return { cls: 'cancelled', label: 'Cancelled', pulsing: false };
  }
  return { cls: 'idle', label: 'Idle', pulsing: false };
}

function clampNum(val, min, max) {
  const n = Number(val);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

// ---------------------------------------------------------------------------
// Scoped CSS (Dark Industrial WinCC TIA / Antigravity Aesthetic)
// ---------------------------------------------------------------------------

function injectScopedStylesOnce() {
  if (typeof document === 'undefined') return;
  if (document.getElementById(STYLE_ELEMENT_ID)) return;

  const style = document.createElement('style');
  style.id = STYLE_ELEMENT_ID;
  style.textContent = `
    .dai-backdrop {
      position: fixed;
      inset: 0;
      z-index: 12000;
      background: rgba(4, 8, 14, 0.78);
      backdrop-filter: blur(5px);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
      font-family: var(--font-sans, 'Inter', 'Segoe UI', system-ui, -apple-system, sans-serif);
      color: var(--text-primary, #e6edf3);
    }
    .dai-backdrop *, .dai-backdrop *::before, .dai-backdrop *::after {
      box-sizing: border-box;
    }
    .dai-modal {
      width: 94vw;
      height: 90vh;
      max-width: 1780px;
      min-width: 320px;
      background: var(--bg-canvas, #0b1017);
      border: 1px solid var(--border-strong, #263445);
      border-radius: 10px;
      box-shadow: 0 24px 80px rgba(0, 0, 0, 0.65), 0 0 0 1px rgba(34, 195, 230, 0.14);
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }

    /* Top Header */
    .dai-topbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 10px 14px;
      background: linear-gradient(180deg, #131c27 0%, #0e151f 100%);
      border-bottom: 1px solid #223042;
      flex-shrink: 0;
    }
    .dai-brand {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }
    .dai-brand-accent {
      width: 4px;
      height: 24px;
      border-radius: 2px;
      background: linear-gradient(180deg, #22c3e6 0%, #0ea5e9 100%);
      box-shadow: 0 0 10px rgba(34, 195, 230, 0.55);
      flex-shrink: 0;
    }
    .dai-brand-title {
      font-size: 13.5px;
      font-weight: 700;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: #f0f6fc;
      white-space: nowrap;
    }
    .dai-brand-sub {
      font-size: 11px;
      color: #8ba0b8;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .dai-topbar-meta {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .dai-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 3px 8px;
      border-radius: 4px;
      font-size: 11px;
      font-family: var(--font-mono, ui-monospace, 'Cascadia Code', monospace);
      background: #141f2d;
      border: 1px solid #28384c;
      color: #b5c7db;
      white-space: nowrap;
    }
    .dai-pill.cyan {
      color: #4dd8f5;
      background: rgba(34, 195, 230, 0.12);
      border-color: rgba(34, 195, 230, 0.35);
    }
    .dai-pill.ok {
      color: #34d399;
      background: rgba(16, 185, 129, 0.12);
      border-color: rgba(16, 185, 129, 0.35);
    }
    .dai-pill.warn {
      color: #fbbf24;
      background: rgba(245, 158, 11, 0.12);
      border-color: rgba(245, 158, 11, 0.35);
    }
    .dai-pill.err {
      color: #f87171;
      background: rgba(239, 68, 68, 0.12);
      border-color: rgba(239, 68, 68, 0.35);
    }

    /* Buttons & Inputs */
    .dai-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      padding: 6px 10px;
      border-radius: 5px;
      border: 1px solid #2a3b4f;
      background: #16212f;
      color: #dce6f2;
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
      transition: background 0.14s, border-color 0.14s, color 0.14s, transform 0.08s;
      white-space: nowrap;
    }
    .dai-btn:hover:not(:disabled) {
      background: #1e2d40;
      border-color: #3d5673;
      color: #ffffff;
    }
    .dai-btn:active:not(:disabled) {
      transform: translateY(1px);
    }
    .dai-btn:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }
    .dai-btn.primary {
      background: linear-gradient(180deg, #1b95b8 0%, #127494 100%);
      border-color: #2bc4eb;
      color: #ffffff;
    }
    .dai-btn.primary:hover:not(:disabled) {
      background: linear-gradient(180deg, #22add4 0%, #1786ab 100%);
    }
    .dai-btn.success {
      background: linear-gradient(180deg, #0d9468 0%, #097350 100%);
      border-color: #10b981;
      color: #ffffff;
    }
    .dai-btn.success:hover:not(:disabled) {
      background: linear-gradient(180deg, #10b981 0%, #0b875e 100%);
    }
    .dai-btn.danger {
      background: rgba(239, 68, 68, 0.16);
      border-color: rgba(239, 68, 68, 0.5);
      color: #fca5a5;
    }
    .dai-btn.danger:hover:not(:disabled) {
      background: rgba(239, 68, 68, 0.28);
      color: #fff;
    }
    .dai-btn.sm {
      padding: 4px 8px;
      font-size: 11px;
    }
    .dai-btn.xs {
      padding: 3px 6px;
      font-size: 10.5px;
    }
    .dai-select, .dai-input, .dai-textarea {
      background: #0c131c;
      border: 1px solid #28394d;
      border-radius: 5px;
      color: #e6edf3;
      font-size: 12px;
      padding: 6px 8px;
      outline: none;
      font-family: inherit;
    }
    .dai-select:focus, .dai-input:focus, .dai-textarea:focus {
      border-color: #22c3e6;
      box-shadow: 0 0 0 2px rgba(34, 195, 230, 0.16);
    }

    /* 3-Column Body */
    .dai-columns {
      display: grid;
      grid-template-columns: 256px minmax(0, 1fr) 420px;
      flex: 1 1 0;
      min-height: 0;
      overflow: hidden;
    }
    @media (max-width: 1220px) {
      .dai-columns {
        grid-template-columns: 220px minmax(0, 1fr) 360px;
      }
    }
    @media (max-width: 960px) {
      .dai-columns {
        grid-template-columns: 1fr;
        overflow-y: auto;
      }
    }

    .dai-col {
      display: flex;
      flex-direction: column;
      min-height: 0;
      min-width: 0;
      overflow: hidden;
    }
    .dai-col-left {
      background: #0d141d;
      border-right: 1px solid #1f2d3e;
    }
    .dai-col-center {
      background: #0b1017;
      border-right: 1px solid #1f2d3e;
    }
    .dai-col-right {
      background: #0e1620;
    }

    .dai-col-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 9px 12px;
      background: #111a26;
      border-bottom: 1px solid #1f2d3e;
      flex-shrink: 0;
    }
    .dai-col-title {
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: #93a8c0;
    }

    /* Left Column: Threads */
    .dai-thread-list {
      flex: 1 1 0;
      overflow-y: auto;
      padding: 8px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .dai-thread-item {
      padding: 9px 10px;
      border-radius: 6px;
      border: 1px solid #1c2a3a;
      background: #111a26;
      cursor: pointer;
      transition: background 0.12s, border-color 0.12s;
      display: flex;
      flex-direction: column;
      gap: 5px;
      text-align: left;
      width: 100%;
      color: inherit;
    }
    .dai-thread-item:hover {
      background: #162231;
      border-color: #2f455e;
    }
    .dai-thread-item.active {
      background: rgba(34, 195, 230, 0.11);
      border-color: rgba(34, 195, 230, 0.55);
      box-shadow: inset 3px 0 0 #22c3e6;
    }
    .dai-thread-title {
      font-size: 12px;
      font-weight: 600;
      color: #e6edf3;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .dai-thread-meta {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      font-size: 10.5px;
      color: #7d93ab;
    }
    .dai-status-badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 1px 6px;
      border-radius: 999px;
      font-size: 10px;
      font-weight: 600;
      letter-spacing: 0.02em;
    }
    .dai-status-badge.running {
      background: rgba(34, 195, 230, 0.16);
      color: #4dd8f5;
      border: 1px solid rgba(34, 195, 230, 0.4);
    }
    .dai-status-badge.ready {
      background: rgba(16, 185, 129, 0.16);
      color: #34d399;
      border: 1px solid rgba(16, 185, 129, 0.4);
    }
    .dai-status-badge.failed {
      background: rgba(239, 68, 68, 0.16);
      color: #f87171;
      border: 1px solid rgba(239, 68, 68, 0.4);
    }
    .dai-status-badge.cancelled {
      background: rgba(245, 158, 11, 0.16);
      color: #fbbf24;
      border: 1px solid rgba(245, 158, 11, 0.4);
    }
    .dai-status-badge.idle {
      background: rgba(148, 163, 184, 0.12);
      color: #94a3b8;
      border: 1px solid rgba(148, 163, 184, 0.25);
    }
    .dai-pulse-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: #22c3e6;
      animation: daiPulse 1.15s ease-in-out infinite;
    }
    @keyframes daiPulse {
      0%, 100% { opacity: 1; transform: scale(1); }
      50% { opacity: 0.35; transform: scale(0.7); }
    }
    .dai-thread-foot {
      padding: 8px 10px;
      border-top: 1px solid #1f2d3e;
      background: #0a1018;
      font-size: 10.5px;
      color: #7c93ad;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      flex-shrink: 0;
    }

    /* Center Column: Tabs, Chat, Swarm, Settings */
    .dai-tab-bar {
      display: inline-flex;
      background: #0a1018;
      border: 1px solid #223246;
      border-radius: 6px;
      padding: 2px;
      gap: 2px;
    }
    .dai-tab-btn {
      padding: 4px 10px;
      border: none;
      border-radius: 4px;
      background: transparent;
      color: #8ea4bc;
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
    }
    .dai-tab-btn:hover {
      color: #e6edf3;
    }
    .dai-tab-btn.active {
      background: #1b2a3c;
      color: #4dd8f5;
      box-shadow: inset 0 0 0 1px rgba(34, 195, 230, 0.35);
    }

    .dai-quick-chips {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      padding: 8px 12px;
      border-bottom: 1px solid #1a2636;
      background: #0d141e;
      flex-shrink: 0;
    }
    .dai-chip-btn {
      padding: 4px 9px;
      border-radius: 999px;
      border: 1px solid #25384e;
      background: #121d2b;
      color: #a9c0d8;
      font-size: 11px;
      cursor: pointer;
      transition: border-color 0.12s, background 0.12s, color 0.12s;
    }
    .dai-chip-btn:hover {
      border-color: #22c3e6;
      background: rgba(34, 195, 230, 0.12);
      color: #e6f8fd;
    }

    .dai-climb-banner {
      padding: 8px 12px;
      background: linear-gradient(90deg, rgba(16, 185, 129, 0.08) 0%, rgba(34, 195, 230, 0.08) 100%);
      border-bottom: 1px solid #1f3344;
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
      font-size: 11.5px;
      flex-shrink: 0;
    }
    .dai-trajectory {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      font-family: var(--font-mono, monospace);
      font-size: 11px;
    }
    .dai-traj-step {
      padding: 2px 6px;
      border-radius: 4px;
      background: #132030;
      border: 1px solid #294158;
      color: #dce6f2;
    }
    .dai-traj-step.passed {
      border-color: rgba(16, 185, 129, 0.55);
      color: #34d399;
      background: rgba(16, 185, 129, 0.12);
    }

    .dai-stream-scroll {
      flex: 1 1 0;
      overflow-y: auto;
      padding: 12px 14px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    .dai-msg {
      border-radius: 8px;
      padding: 10px 12px;
      font-size: 12.5px;
      line-height: 1.5;
      border: 1px solid #1f2e40;
      max-width: 96%;
      word-break: break-word;
      white-space: pre-wrap;
    }
    .dai-msg.user {
      align-self: flex-end;
      background: linear-gradient(180deg, #163047 0%, #122639 100%);
      border-color: rgba(34, 195, 230, 0.38);
      color: #eef7ff;
    }
    .dai-msg.assistant {
      align-self: flex-start;
      background: #121b27;
      border-color: #243548;
      color: #dce6f2;
    }
    .dai-msg-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 4px;
      font-size: 10px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: #7c95b0;
    }

    .dai-event-card {
      border-radius: 6px;
      padding: 7px 10px;
      background: #0f1823;
      border: 1px solid #1e2e40;
      border-left: 3px solid #22c3e6;
      font-size: 11.5px;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .dai-event-card.kind-routed { border-left-color: #38bdf8; }
    .dai-event-card.kind-agent_step { border-left-color: #818cf8; }
    .dai-event-card.kind-tool_call { border-left-color: #a78bfa; }
    .dai-event-card.kind-review { border-left-color: #f59e0b; }
    .dai-event-card.kind-hill_climb { border-left-color: #22d3ee; }
    .dai-event-card.kind-preview_ready,
    .dai-event-card.kind-completed { border-left-color: #10b981; }
    .dai-event-card.kind-error { border-left-color: #ef4444; background: rgba(239, 68, 68, 0.07); }

    .dai-event-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .dai-event-badges {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      flex-wrap: wrap;
    }
    .dai-badge-tag {
      padding: 1px 6px;
      border-radius: 3px;
      font-size: 10px;
      font-family: var(--font-mono, monospace);
      font-weight: 600;
      background: #172434;
      border: 1px solid #293e55;
      color: #8fd3e8;
    }
    .dai-event-msg {
      color: #cbd8e6;
      line-height: 1.4;
      word-break: break-word;
    }
    .dai-event-fixes {
      margin: 2px 0 0 14px;
      padding: 0;
      color: #93c5fd;
      font-size: 11px;
    }

    /* Composer */
    .dai-composer {
      padding: 10px 12px;
      background: #101823;
      border-top: 1px solid #1f2d3e;
      display: flex;
      flex-direction: column;
      gap: 8px;
      flex-shrink: 0;
    }
    .dai-composer-input {
      width: 100%;
      min-height: 64px;
      max-height: 160px;
      resize: vertical;
      line-height: 1.45;
    }
    .dai-composer-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .dai-composer-left, .dai-composer-right {
      display: flex;
      align-items: center;
      gap: 7px;
      flex-wrap: wrap;
    }

    /* Right Column: Preview Sandbox */
    .dai-preview-body {
      flex: 1 1 0;
      overflow-y: auto;
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .dai-card {
      background: #121c28;
      border: 1px solid #223246;
      border-radius: 7px;
      padding: 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .dai-card-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 11.5px;
      font-weight: 700;
      color: #dce6f2;
    }
    .dai-img-frame {
      background: #080d13;
      border: 1px solid #1e2e40;
      border-radius: 6px;
      padding: 8px;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 140px;
      overflow: hidden;
    }
    .dai-img-frame img {
      max-width: 100%;
      max-height: 280px;
      object-fit: contain;
      display: block;
      border-radius: 4px;
    }
    .dai-svg-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(156px, 1fr));
      gap: 8px;
    }
    .dai-svg-card {
      background: #0c141d;
      border: 1px solid #213246;
      border-radius: 6px;
      padding: 8px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .dai-svg-card img {
      width: 100%;
      height: 106px;
      object-fit: contain;
      background: #070b10;
      border-radius: 4px;
      padding: 4px;
    }
    .dai-stats-row {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 6px;
    }
    .dai-stat-box {
      background: #0c141e;
      border: 1px solid #1f2f42;
      border-radius: 5px;
      padding: 6px 8px;
      text-align: center;
    }
    .dai-stat-num {
      font-size: 15px;
      font-weight: 700;
      font-family: var(--font-mono, monospace);
      color: #4dd8f5;
    }
    .dai-stat-lbl {
      font-size: 9.5px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: #7d94ad;
    }

    /* Node chips for GLB */
    .dai-chip-wrap {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
    }
    .dai-node-chip {
      font-size: 10px;
      font-family: var(--font-mono, monospace);
      padding: 2px 6px;
      border-radius: 3px;
      background: #142231;
      border: 1px solid #263b52;
      color: #b4c8dd;
    }
    .dai-node-chip.joint { border-color: rgba(34, 195, 230, 0.55); color: #4dd8f5; }
    .dai-node-chip.part { border-color: rgba(129, 140, 248, 0.5); color: #a5b4fc; }
    .dai-node-chip.port { border-color: rgba(16, 185, 129, 0.5); color: #34d399; }

    /* Interactive Faceplate Sandbox Card */
    .dai-fp-card {
      background: linear-gradient(180deg, #131e2c 0%, #0d1520 100%);
      border: 1px solid #2a3e55;
      border-radius: 8px;
      padding: 11px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .dai-fp-kpi-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 6px;
    }
    .dai-fp-kpi {
      background: #0a111a;
      border: 1px solid #1e2e40;
      border-radius: 5px;
      padding: 7px 8px;
    }
    .dai-fp-kpi-lbl {
      font-size: 10px;
      color: #8299b3;
      text-transform: uppercase;
    }
    .dai-fp-kpi-val {
      font-size: 15px;
      font-weight: 700;
      font-family: var(--font-mono, monospace);
      color: #22c3e6;
      margin-top: 2px;
    }
    .dai-fp-kpi-tag {
      font-size: 10px;
      font-family: var(--font-mono, monospace);
      color: #6b8199;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .dai-fp-cmds {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .dai-fp-cmd-btn {
      flex: 1 1 90px;
      padding: 7px 9px;
      border-radius: 5px;
      border: 1px solid #324a64;
      background: #172638;
      color: #e6edf3;
      font-size: 11.5px;
      font-weight: 700;
      cursor: pointer;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 3px;
    }
    .dai-fp-cmd-btn.style-run,
    .dai-fp-cmd-btn.style-start {
      border-color: rgba(16, 185, 129, 0.6);
      background: rgba(16, 185, 129, 0.14);
      color: #6ee7b7;
    }
    .dai-fp-cmd-btn.style-stop {
      border-color: rgba(239, 68, 68, 0.6);
      background: rgba(239, 68, 68, 0.14);
      color: #fca5a5;
    }
    .dai-fp-cmd-btn.style-reset,
    .dai-fp-cmd-btn.style-warn {
      border-color: rgba(245, 158, 11, 0.6);
      background: rgba(245, 158, 11, 0.14);
      color: #fcd34d;
    }
    .dai-fp-slider-box {
      background: #0a111a;
      border: 1px solid #1e2e40;
      border-radius: 6px;
      padding: 8px 10px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .dai-fp-slider-box input[type="range"] {
      width: 100%;
      accent-color: #22c3e6;
      cursor: pointer;
    }

    /* Tables */
    .dai-table-wrap {
      overflow-x: auto;
      border: 1px solid #1e2d3f;
      border-radius: 5px;
    }
    .dai-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 11px;
    }
    .dai-table th, .dai-table td {
      padding: 5px 7px;
      border-bottom: 1px solid #1a2736;
      text-align: left;
      vertical-align: top;
    }
    .dai-table th {
      background: #0c141e;
      color: #879eb6;
      font-weight: 600;
      text-transform: uppercase;
      font-size: 10px;
      letter-spacing: 0.04em;
    }
    .dai-table td {
      color: #d2dfec;
      font-family: var(--font-mono, monospace);
      font-size: 10.5px;
    }

    /* Scorecard Bars */
    .dai-bar-row {
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .dai-bar-head {
      display: flex;
      justify-content: space-between;
      font-size: 11px;
      color: #c6d5e4;
    }
    .dai-bar-track {
      height: 7px;
      border-radius: 999px;
      background: #0a111a;
      border: 1px solid #1e2e40;
      overflow: hidden;
    }
    .dai-bar-fill {
      height: 100%;
      border-radius: 999px;
      background: linear-gradient(90deg, #0ea5e9 0%, #10b981 100%);
    }
    .dai-issue-row {
      padding: 7px 9px;
      border-radius: 5px;
      border: 1px solid #223246;
      background: #0b131c;
      font-size: 11px;
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .dai-issue-row.sev-critical { border-left: 3px solid #ef4444; }
    .dai-issue-row.sev-high { border-left: 3px solid #f97316; }
    .dai-issue-row.sev-medium { border-left: 3px solid #f59e0b; }
    .dai-issue-row.sev-low { border-left: 3px solid #38bdf8; }

    /* Action Bar at bottom of Right Column */
    .dai-action-bar {
      padding: 10px 12px;
      background: #101925;
      border-top: 1px solid #213145;
      display: flex;
      flex-direction: column;
      gap: 8px;
      flex-shrink: 0;
    }
    .dai-action-row {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .dai-action-feedback {
      font-size: 11px;
      padding: 6px 8px;
      border-radius: 5px;
      border: 1px solid transparent;
    }
    .dai-action-feedback.ok {
      background: rgba(16, 185, 129, 0.12);
      border-color: rgba(16, 185, 129, 0.38);
      color: #6ee7b7;
    }
    .dai-action-feedback.err {
      background: rgba(239, 68, 68, 0.12);
      border-color: rgba(239, 68, 68, 0.38);
      color: #fca5a5;
    }

    /* Settings / Platform Inspector Panel */
    .dai-settings-scroll {
      flex: 1 1 0;
      overflow-y: auto;
      padding: 12px 14px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .dai-grid-2 {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
    }
    @media (max-width: 1100px) {
      .dai-grid-2 { grid-template-columns: 1fr; }
    }
    .dai-field {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .dai-field-lbl {
      font-size: 10.5px;
      font-weight: 600;
      color: #8ca3bc;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .dai-empty {
      padding: 24px 16px;
      text-align: center;
      color: #7c93ad;
      font-size: 12px;
      border: 1px dashed #233448;
      border-radius: 8px;
      background: rgba(15, 24, 35, 0.55);
    }
  `;
  document.head.appendChild(style);
}

// ---------------------------------------------------------------------------
// Authenticated Same-Origin API Client
// ---------------------------------------------------------------------------

async function agentFetchJson(path, { method = 'GET', body = undefined, signal = undefined } = {}) {
  const upper = String(method || 'GET').toUpperCase();
  const isMutating = upper !== 'GET' && upper !== 'HEAD' && upper !== 'OPTIONS';
  const headers = {
    'X-Requested-With': 'XMLHttpRequest',
  };
  if (isMutating) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(`${AGENT_API_BASE}${path}`, {
    method: upper,
    credentials: 'same-origin',
    headers,
    signal,
    ...(isMutating ? { body: JSON.stringify(body !== undefined ? body : {}) } : {}),
  });

  const text = await res.text();
  let parsed = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { raw: text };
    }
  }

  if (!res.ok) {
    const detail = parsed?.detail || parsed?.error || parsed?.message || `HTTP ${res.status}`;
    const err = new Error(typeof detail === 'string' ? detail : JSON.stringify(detail));
    err.status = res.status;
    err.payload = parsed;
    throw err;
  }
  return parsed || {};
}

// ---------------------------------------------------------------------------
// Main Workspace Export
// ---------------------------------------------------------------------------

export function openDesignAiWorkspace({ store, api, toast, onApplied } = {}) {
  injectScopedStylesOnce();

  const projectId = store?.state?.projectId || null;
  const projectName = store?.state?.projectName || projectId || 'Active SCADA Project';
  const sceneId = store?.state?.scene?.id || null;
  const sceneName = store?.state?.scene?.name || sceneId || 'Default Scene';
  const activeZone = store?.getActiveZone?.() || null;
  const activeZoneId = activeZone?.zoneId || store?.state?.activeZoneId || null;

  // Workspace State
  let closed = false;
  let centerTab = 'chat'; // 'chat' | 'platform'
  let previewTab = 'preview'; // 'preview' | 'faceplate' | 'scorecard'
  let selectedThreadId = null;
  let selectedProfile = 'balanced';
  let userSelectedProfile = false;
  let applyMode = 'merge';
  let sidecarHealth = null;
  let actionFeedback = null; // { kind: 'ok'|'err', text: string } | null
  let actionBusy = false;

  // Non-blocking multi-chat state maps
  /** @type {Map<string, any>} */
  const threads = new Map();
  /** @type {Map<string, { controller: AbortController, threadId: string, taskId: string }>} */
  const activeStreams = new Map();
  /** @type {Map<string, Promise<void>>} */
  const pendingThreadRefreshes = new Map();

  // Platform Inspector cache
  const platformState = {
    loading: false,
    loaded: false,
    models: null,
    modelsHealth: null,
    probingHealth: false,
    skills: [],
    rules: [],
    routes: [],
    tools: [],
    protocols: [],
    channels: [],
    statusNote: null,
  };

  function ensureThreadState(threadId, patch = {}) {
    const id = String(threadId || '').trim() || makeClientThreadId();
    let t = threads.get(id);
    if (!t) {
      t = {
        thread_id: id,
        title: patch.title || 'New Design Chat',
        project_id: patch.project_id ?? projectId,
        scene_id: patch.scene_id ?? sceneId,
        updated_at: patch.updated_at || new Date().toISOString(),
        message_count: Number(patch.message_count || 0),
        messages: [],
        events: [],
        eventIds: new Set(),
        activeTaskId: null,
        taskStatus: 'idle',
        routeInfo: null,
        hillClimbSteps: [],
        previews: [],
        selectedPreviewId: null,
        draftPrompt: '',
        loaded: false,
        isLocalOnly: Boolean(patch.isLocalOnly),
      };
      threads.set(id, t);
    } else {
      if (patch.title && (t.title === 'New Design Chat' || !patch.preserveExistingTitle)) {
        t.title = patch.title;
      }
      if (patch.project_id !== undefined) t.project_id = patch.project_id;
      if (patch.scene_id !== undefined) t.scene_id = patch.scene_id;
      if (patch.updated_at) t.updated_at = patch.updated_at;
      if (patch.message_count !== undefined) t.message_count = Number(patch.message_count);
      if (patch.isLocalOnly === false) t.isLocalOnly = false;
    }
    return t;
  }

  function getActiveThread() {
    if (!selectedThreadId || !threads.has(selectedThreadId)) return null;
    return threads.get(selectedThreadId);
  }

  function getActivePreview(thread = getActiveThread()) {
    if (!thread || !Array.isArray(thread.previews) || thread.previews.length === 0) return null;
    if (thread.selectedPreviewId) {
      const found = thread.previews.find((p) => p.preview_id === thread.selectedPreviewId);
      if (found) return found;
    }
    return thread.previews[0] || null;
  }

  function collectAllFaceplates(blueprint) {
    if (!blueprint || typeof blueprint !== 'object') return [];
    const list = [];
    if (Array.isArray(blueprint.faceplates)) {
      for (const fp of blueprint.faceplates) {
        if (fp && typeof fp === 'object') list.push(fp);
      }
    }
    if (Array.isArray(blueprint.nodes)) {
      for (const n of blueprint.nodes) {
        if (n?.faceplate && typeof n.faceplate === 'object') {
          const dup = list.some((x) => x.nodeId && x.nodeId === n.faceplate.nodeId && x.title === n.faceplate.title);
          if (!dup) list.push(n.faceplate);
        }
      }
    }
    return list;
  }

  // -------------------------------------------------------------------------
  // Modal DOM Skeleton
  // -------------------------------------------------------------------------

  const backdrop = document.createElement('div');
  backdrop.className = 'dai-backdrop';
  backdrop.innerHTML = `
    <div class="dai-modal" role="dialog" aria-modal="true" aria-label="Design Builder AI Workspace">
      <div class="dai-topbar">
        <div class="dai-brand">
          <div class="dai-brand-accent"></div>
          <div>
            <div class="dai-brand-title">Design Builder AI Workspace</div>
            <div class="dai-brand-sub">Multi-Chat Non-Blocking Agentic Swarm &bull; Hill-Climbing Verifier &bull; Preview-Before-Apply Sandbox</div>
          </div>
        </div>
        <div class="dai-topbar-meta">
          <span class="dai-pill cyan" title="Active MERGE SCADA Project">Project: ${escHtml(projectName)}</span>
          <span class="dai-pill" title="Active Design Studio Scene">Scene: ${escHtml(sceneName)}</span>
          ${activeZone?.name ? `<span class="dai-pill" title="Active Zone">Zone: ${escHtml(activeZone.name)}</span>` : ''}
          <span class="dai-pill" id="daiHealthPill">Connecting…</span>
          <button type="button" class="dai-btn sm" id="daiCloseBtn" title="Close Workspace (Esc)">✕ Close</button>
        </div>
      </div>

      <div class="dai-columns">
        <!-- LEFT COLUMN: Concurrent Chat Threads -->
        <aside class="dai-col dai-col-left">
          <div class="dai-col-head">
            <span class="dai-col-title">Chat Threads</span>
            <div style="display:flex;gap:5px;">
              <button type="button" class="dai-btn xs" id="daiRefreshThreadsBtn" title="Refresh Threads">↻</button>
              <button type="button" class="dai-btn xs primary" id="daiNewChatBtn">+ New Chat</button>
            </div>
          </div>
          <div class="dai-thread-list" id="daiThreadList"></div>
          <div class="dai-thread-foot">
            <span id="daiBgTaskSummary">0 active background tasks</span>
            <span>Non-blocking</span>
          </div>
        </aside>

        <!-- CENTER COLUMN: Chat + Swarm Stream OR Platform Inspector -->
        <main class="dai-col dai-col-center">
          <div class="dai-col-head">
            <div style="display:flex;align-items:center;gap:8px;min-width:0;">
              <span class="dai-col-title" id="daiCenterHeaderTitle" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">Chat &amp; Swarm</span>
            </div>
            <div class="dai-tab-bar" role="tablist">
              <button type="button" class="dai-tab-btn active" id="daiTabChat" role="tab" aria-selected="true">Chat &amp; Swarm</button>
              <button type="button" class="dai-tab-btn" id="daiTabPlatform" role="tab" aria-selected="false">Models, Skills, Rules &amp; Protocols</button>
            </div>
          </div>

          <div id="daiCenterChatPane" style="display:flex;flex-direction:column;flex:1 1 0;min-height:0;">
            <div class="dai-quick-chips" id="daiQuickChips"></div>
            <div class="dai-climb-banner" id="daiClimbBanner" style="display:none;"></div>
            <div class="dai-stream-scroll" id="daiStreamScroll"></div>
            <div class="dai-composer">
              <textarea
                class="dai-textarea dai-composer-input"
                id="daiPromptInput"
                placeholder="Describe a SCADA screen, VFD faceplate, 3D robotics workcell, or custom ISA-101 SVG symbol… (Enter to send, Shift+Enter for newline)"
              ></textarea>
              <div class="dai-composer-bar">
                <div class="dai-composer-left">
                  <label style="font-size:11px;color:#8ba0b8;display:inline-flex;align-items:center;gap:5px;">
                    Profile
                    <select class="dai-select" id="daiProfileSel" style="padding:4px 7px;font-size:11.5px;">
                      <option value="balanced">balanced</option>
                      <option value="local_first">local_first</option>
                      <option value="openai_first">openai_first</option>
                    </select>
                  </label>
                  <span style="font-size:10.5px;color:#6e86a0;">Switching threads keeps running tasks alive</span>
                </div>
                <div class="dai-composer-right">
                  <button type="button" class="dai-btn sm danger" id="daiCancelTaskBtn" style="display:none;">■ Cancel Run</button>
                  <button type="button" class="dai-btn sm primary" id="daiSendBtn">➤ Send</button>
                </div>
              </div>
            </div>
          </div>

          <div id="daiCenterPlatformPane" style="display:none;flex-direction:column;flex:1 1 0;min-height:0;">
            <div class="dai-settings-scroll" id="daiPlatformScroll"></div>
          </div>
        </main>

        <!-- RIGHT COLUMN: Interactive Preview Sandbox & Actions -->
        <section class="dai-col dai-col-right">
          <div class="dai-col-head">
            <div style="display:flex;align-items:center;gap:6px;min-width:0;">
              <span class="dai-col-title">Preview Sandbox</span>
              <span class="dai-pill" id="daiPreviewScoreBadge" style="display:none;"></span>
            </div>
            <div class="dai-tab-bar" role="tablist">
              <button type="button" class="dai-tab-btn active" data-prv-tab="preview">Preview</button>
              <button type="button" class="dai-tab-btn" data-prv-tab="faceplate">Faceplate &amp; Tags</button>
              <button type="button" class="dai-tab-btn" data-prv-tab="scorecard">Scorecard</button>
            </div>
          </div>

          <div id="daiPreviewSelectorBar" style="display:none;padding:6px 12px;border-bottom:1px solid #1e2d3f;background:#0c141d;align-items:center;justify-content:space-between;gap:8px;">
            <select class="dai-select" id="daiPreviewSel" style="flex:1 1 0;min-width:0;padding:4px 6px;font-size:11px;"></select>
            <span class="dai-pill" id="daiPreviewStatusPill"></span>
          </div>

          <div class="dai-preview-body" id="daiPreviewBody"></div>
          <div class="dai-action-bar" id="daiActionBar"></div>
        </section>
      </div>
    </div>
  `;

  // Cached DOM references
  const healthPillEl = backdrop.querySelector('#daiHealthPill');
  const closeBtn = backdrop.querySelector('#daiCloseBtn');
  const refreshThreadsBtn = backdrop.querySelector('#daiRefreshThreadsBtn');
  const newChatBtn = backdrop.querySelector('#daiNewChatBtn');
  const threadListEl = backdrop.querySelector('#daiThreadList');
  const bgTaskSummaryEl = backdrop.querySelector('#daiBgTaskSummary');
  const centerHeaderTitleEl = backdrop.querySelector('#daiCenterHeaderTitle');
  const tabChatBtn = backdrop.querySelector('#daiTabChat');
  const tabPlatformBtn = backdrop.querySelector('#daiTabPlatform');
  const centerChatPane = backdrop.querySelector('#daiCenterChatPane');
  const centerPlatformPane = backdrop.querySelector('#daiCenterPlatformPane');
  const quickChipsEl = backdrop.querySelector('#daiQuickChips');
  const climbBannerEl = backdrop.querySelector('#daiClimbBanner');
  const streamScrollEl = backdrop.querySelector('#daiStreamScroll');
  const promptInputEl = backdrop.querySelector('#daiPromptInput');
  const profileSelEl = backdrop.querySelector('#daiProfileSel');
  const cancelTaskBtn = backdrop.querySelector('#daiCancelTaskBtn');
  const sendBtn = backdrop.querySelector('#daiSendBtn');
  const platformScrollEl = backdrop.querySelector('#daiPlatformScroll');
  const previewScoreBadgeEl = backdrop.querySelector('#daiPreviewScoreBadge');
  const previewSelectorBarEl = backdrop.querySelector('#daiPreviewSelectorBar');
  const previewSelEl = backdrop.querySelector('#daiPreviewSel');
  const previewStatusPillEl = backdrop.querySelector('#daiPreviewStatusPill');
  const previewBodyEl = backdrop.querySelector('#daiPreviewBody');
  const actionBarEl = backdrop.querySelector('#daiActionBar');
  const previewTabBtns = Array.from(backdrop.querySelectorAll('[data-prv-tab]'));

  // Populate quick-start chips
  quickChipsEl.innerHTML = QUICK_PROMPTS.map(
    (q, idx) => `<button type="button" class="dai-chip-btn" data-quick-idx="${idx}">${escHtml(q.label)}</button>`
  ).join('');

  function syncProfileSelector(modelsConfig, { preferDefault = false } = {}) {
    const rawProfiles =
      modelsConfig && typeof modelsConfig.routing_profiles === 'object' && modelsConfig.routing_profiles !== null
        ? Object.keys(modelsConfig.routing_profiles).filter((k) => String(k || '').trim())
        : [];
    const profileList = rawProfiles.length > 0 ? rawProfiles : ['balanced', 'local_first', 'openai_first'];
    const serverDefault = String(modelsConfig?.default_profile || '').trim();

    let nextProfile = selectedProfile;
    if (preferDefault && serverDefault && profileList.includes(serverDefault)) {
      nextProfile = serverDefault;
    } else if (!profileList.includes(nextProfile)) {
      nextProfile = serverDefault && profileList.includes(serverDefault) ? serverDefault : profileList[0];
    }

    selectedProfile = nextProfile;
    profileSelEl.innerHTML = profileList
      .map((p) => `<option value="${escHtml(p)}"${p === selectedProfile ? ' selected' : ''}>${escHtml(p)}</option>`)
      .join('');
    profileSelEl.value = selectedProfile;
  }

  // -------------------------------------------------------------------------
  // Render Functions (Strict escHtml everywhere)
  // -------------------------------------------------------------------------

  function renderHealthPill() {
    if (!sidecarHealth) {
      healthPillEl.className = 'dai-pill warn';
      healthPillEl.textContent = 'Sidecar Offline';
      return;
    }
    const mockTag = sidecarHealth.mock_llm ? ' (Mock LLM)' : '';
    healthPillEl.className = 'dai-pill ok';
    healthPillEl.textContent = `AI Ready · ${Number(sidecarHealth.agents_count || 0)} agents · ${Number(sidecarHealth.tools_count || 0)} tools${mockTag}`;
  }

  function renderThreadSidebar() {
    const sorted = Array.from(threads.values()).sort((a, b) => {
      const ta = Date.parse(a.updated_at || '') || 0;
      const tb = Date.parse(b.updated_at || '') || 0;
      return tb - ta;
    });

    if (sorted.length === 0) {
      threadListEl.innerHTML = `<div class="dai-empty">No chat threads yet.<br/>Click <strong>+ New Chat</strong> to start.</div>`;
    } else {
      threadListEl.innerHTML = sorted
        .map((t) => {
          const isActive = t.thread_id === selectedThreadId;
          const statusMeta = getStatusMeta(t.taskStatus);
          const msgCount = Math.max(t.message_count || 0, t.messages.length);
          const previewCount = t.previews.length;
          return `
            <button type="button" class="dai-thread-item${isActive ? ' active' : ''}" data-thread-id="${escHtml(t.thread_id)}">
              <div class="dai-thread-title" title="${escHtml(t.title)}">${escHtml(t.title || 'New Design Chat')}</div>
              <div class="dai-thread-meta">
                <span>${msgCount} msg${msgCount === 1 ? '' : 's'}${previewCount ? ` · ${previewCount} prv` : ''}</span>
                <span class="dai-status-badge ${escHtml(statusMeta.cls)}">
                  ${statusMeta.pulsing ? '<span class="dai-pulse-dot"></span>' : ''}
                  ${escHtml(statusMeta.label)}
                </span>
              </div>
            </button>
          `;
        })
        .join('');
    }

    const activeCount = activeStreams.size;
    bgTaskSummaryEl.textContent = `${activeCount} active background task${activeCount === 1 ? '' : 's'}`;
  }

  function renderClimbBanner(thread) {
    if (!thread) {
      climbBannerEl.style.display = 'none';
      return;
    }
    const preview = getActivePreview(thread);
    const history = (thread.hillClimbSteps && thread.hillClimbSteps.length > 0)
      ? thread.hillClimbSteps
      : (Array.isArray(preview?.hill_climb_history) ? preview.hill_climb_history : []);
    const route = thread.routeInfo;

    if (!route && history.length === 0) {
      climbBannerEl.style.display = 'none';
      return;
    }

    const routeHtml = route
      ? `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
           <span class="dai-badge-tag">Route: ${escHtml(route.route_id || route.id || 'auto')}</span>
           ${(Array.isArray(route.agents) ? route.agents : [])
             .map((a) => `<span class="dai-badge-tag" style="color:#c4b5fd;">${escHtml(a)}</span>`)
             .join('')}
         </div>`
      : '<div></div>';

    const trajHtml = history.length > 0
      ? `<div class="dai-trajectory">
           <span style="color:#8ba0b8;font-size:10.5px;">Hill-Climb:</span>
           ${history
             .map((h, i) => {
               const iter = Number(h.iteration ?? i + 1);
               const sc = Number(h.score ?? h.best_score ?? 0);
               const passed = Boolean(h.passed);
               return `${i > 0 ? '<span style="color:#4dd8f5;">→</span>' : ''}<span class="dai-traj-step${passed ? ' passed' : ''}">Iter ${iter}: ${sc}/100</span>`;
             })
             .join('')}
         </div>`
      : '';

    climbBannerEl.style.display = 'flex';
    climbBannerEl.innerHTML = `${routeHtml}${trajHtml}`;
  }

  function renderChatAndSwarm() {
    const thread = getActiveThread();
    if (!thread) {
      centerHeaderTitleEl.textContent = 'Chat & Swarm';
      climbBannerEl.style.display = 'none';
      streamScrollEl.innerHTML = `<div class="dai-empty">Select or create a chat thread to start designing.</div>`;
      cancelTaskBtn.style.display = 'none';
      return;
    }

    centerHeaderTitleEl.textContent = `${thread.title || 'New Design Chat'} (${thread.thread_id})`;
    renderClimbBanner(thread);

    const isRunning = thread.taskStatus === 'running' || thread.taskStatus === 'queued';
    cancelTaskBtn.style.display = isRunning && thread.activeTaskId ? 'inline-flex' : 'none';

    const chunks = [];

    if (thread.messages.length === 0 && thread.events.length === 0) {
      chunks.push(`
        <div class="dai-empty">
          <div style="font-size:13px;font-weight:700;color:#dce6f2;margin-bottom:6px;">Design Builder AI Multi-Agent Swarm Ready</div>
          <div>Pick a quick-start chip above or enter any SCADA engineering prompt below.</div>
          <div style="margin-top:6px;color:#6f87a1;">Outputs always stage into a verified <strong>Preview Bundle</strong> before touching your live scene.</div>
        </div>
      `);
    } else {
      for (const msg of thread.messages) {
        const role = msg.role === 'user' ? 'user' : 'assistant';
        const who = role === 'user' ? 'Engineer' : 'Design Builder AI';
        chunks.push(`
          <div class="dai-msg ${role}">
            <div class="dai-msg-head">
              <span>${escHtml(who)}</span>
              <span>${escHtml(formatTimeShort(msg.timestamp))}</span>
            </div>
            <div>${escHtml(msg.content)}</div>
          </div>
        `);
      }

      if (thread.events.length > 0) {
        chunks.push(`<div style="font-size:10.5px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#6e88a3;margin-top:4px;">Live Swarm &amp; Verifier Stream (${thread.events.length} events)</div>`);
        for (const evt of thread.events) {
          const kind = String(evt.kind || 'agent_step');
          const safeKindCls = kind.replace(/[^a-z0-9_-]/gi, '');
          const data = evt.data && typeof evt.data === 'object' ? evt.data : {};
          const extraBadges = [];
          if (data.score !== undefined && data.score !== null) {
            extraBadges.push(`<span class="dai-badge-tag" style="color:${Number(data.score) >= 88 ? '#34d399' : '#fbbf24'};">Score ${escHtml(data.score)}/100</span>`);
          }
          if (data.iteration !== undefined && data.iteration !== null) {
            extraBadges.push(`<span class="dai-badge-tag">Iter ${escHtml(data.iteration)}</span>`);
          }
          if (data.preview_id) {
            extraBadges.push(`<span class="dai-badge-tag" style="color:#34d399;">${escHtml(data.preview_id)}</span>`);
          }
          if (Array.isArray(data.issue_codes) && data.issue_codes.length > 0) {
            extraBadges.push(`<span class="dai-badge-tag" style="color:#fbbf24;">Issues: ${escHtml(data.issue_codes.join(', '))}</span>`);
          }
          const fixesHtml = Array.isArray(data.fixes) && data.fixes.length > 0
            ? `<ul class="dai-event-fixes">${data.fixes.map((f) => `<li>${escHtml(f)}</li>`).join('')}</ul>`
            : '';

          chunks.push(`
            <div class="dai-event-card kind-${escHtml(safeKindCls)}">
              <div class="dai-event-top">
                <div class="dai-event-badges">
                  <span class="dai-badge-tag">${escHtml(kind)}</span>
                  <span class="dai-badge-tag" style="color:#c4b5fd;">${escHtml(evt.agent || 'orchestrator')}</span>
                  ${extraBadges.join('')}
                </div>
                <span style="font-size:10px;color:#6d849e;">${escHtml(formatTimeShort(evt.timestamp))}</span>
              </div>
              <div class="dai-event-msg">${escHtml(evt.message)}</div>
              ${fixesHtml}
            </div>
          `);
        }
      }
    }

    const wasNearBottom = streamScrollEl.scrollHeight - streamScrollEl.scrollTop - streamScrollEl.clientHeight < 90;
    streamScrollEl.innerHTML = chunks.join('');
    if (wasNearBottom) {
      streamScrollEl.scrollTop = streamScrollEl.scrollHeight;
    }
  }

  function renderPreviewPanel() {
    const thread = getActiveThread();
    const preview = getActivePreview(thread);

    previewTabBtns.forEach((btn) => {
      const isAct = btn.dataset.prvTab === previewTab;
      btn.classList.toggle('active', isAct);
    });

    if (!preview) {
      previewScoreBadgeEl.style.display = 'none';
      previewSelectorBarEl.style.display = 'none';
      const isRunning = thread && (thread.taskStatus === 'running' || thread.taskStatus === 'queued');
      previewBodyEl.innerHTML = `
        <div class="dai-empty" style="margin-top:16px;">
          ${isRunning
            ? `<div style="display:inline-flex;align-items:center;gap:8px;color:#4dd8f5;font-weight:600;"><span class="dai-pulse-dot"></span> Swarm is synthesizing &amp; verifying your Preview Bundle…</div>`
            : `<div>No staged Preview Bundle in this thread yet.</div><div style="margin-top:6px;color:#6a829c;">Send a prompt to generate 2D/3D blueprints, faceplates, SVG symbols, GLB models &amp; quality scorecards.</div>`}
        </div>
      `;
      renderActionBar(null);
      return;
    }

    // Score & Selector header
    const scoreVal = Number(preview.scorecard?.total_score ?? 0);
    const passed = Boolean(preview.scorecard?.passed);
    previewScoreBadgeEl.style.display = 'inline-flex';
    previewScoreBadgeEl.className = `dai-pill ${passed ? 'ok' : scoreVal >= 70 ? 'warn' : 'err'}`;
    previewScoreBadgeEl.textContent = `${scoreVal}/100`;

    if (thread && thread.previews.length > 0) {
      previewSelectorBarEl.style.display = 'flex';
      previewSelEl.innerHTML = thread.previews
        .map((p) => {
          const sel = p.preview_id === preview.preview_id ? ' selected' : '';
          const sc = Number(p.scorecard?.total_score ?? 0);
          return `<option value="${escHtml(p.preview_id)}"${sel}>${escHtml(p.title || p.preview_id)} (${sc}/100)</option>`;
        })
        .join('');
      const st = String(preview.status || 'staged');
      previewStatusPillEl.className = `dai-pill ${st === 'applied' || st === 'saved_library' || st === 'saved_template' ? 'ok' : 'cyan'}`;
      previewStatusPillEl.textContent = st;
    } else {
      previewSelectorBarEl.style.display = 'none';
    }

    if (previewTab === 'preview') {
      renderPreviewAssetsTab(preview);
    } else if (previewTab === 'faceplate') {
      renderFaceplateAndTagsTab(preview);
    } else {
      renderScorecardTab(preview);
    }
    renderActionBar(preview);
  }

  function renderPreviewAssetsTab(preview) {
    const bp = preview.blueprint || {};
    const assets = Array.isArray(preview.assets) ? preview.assets : [];
    const pngAssets = assets.filter((a) => a.kind === 'png');
    const svgAssets = assets.filter((a) => a.kind === 'svg');
    const glbAssets = assets.filter((a) => a.kind === 'glb');
    const faceplates = collectAllFaceplates(bp);

    const parts = [];

    // Summary Card
    parts.push(`
      <div class="dai-card">
        <div class="dai-card-head">
          <span>${escHtml(preview.title || 'Staged Preview')}</span>
          <span class="dai-badge-tag">${escHtml(preview.kind || 'scene_blueprint')}</span>
        </div>
        <div style="font-size:11.5px;color:#a9bfd6;line-height:1.45;">${escHtml(preview.summary || '')}</div>
        <div class="dai-stats-row">
          <div class="dai-stat-box"><div class="dai-stat-num">${(bp.nodes || []).length}</div><div class="dai-stat-lbl">Nodes</div></div>
          <div class="dai-stat-box"><div class="dai-stat-num">${(bp.edges || []).length}</div><div class="dai-stat-lbl">Edges</div></div>
          <div class="dai-stat-box"><div class="dai-stat-num">${(bp.bindings || []).length}</div><div class="dai-stat-lbl">Bindings</div></div>
          <div class="dai-stat-box"><div class="dai-stat-num">${faceplates.length}</div><div class="dai-stat-lbl">Faceplates</div></div>
        </div>
      </div>
    `);

    // PNG Render Card
    if (pngAssets.length > 0) {
      parts.push(
        pngAssets
          .map((png) => {
            const src = assetToSafeImgSrc(png);
            return `
              <div class="dai-card">
                <div class="dai-card-head">
                  <span>Rendered Schematic / Preview PNG</span>
                  <span class="dai-badge-tag">${escHtml(png.filename || 'preview.png')}</span>
                </div>
                <div class="dai-img-frame">
                  ${src
                    ? `<img src="${src}" alt="${escHtml(png.name || 'Preview Render')}" />`
                    : `<span style="color:#7c93ad;font-size:11.5px;">PNG data unavailable</span>`}
                </div>
              </div>
            `;
          })
          .join('')
      );
    }

    // SVG Symbol Cards (rendered strictly via <img src="data:image/svg+xml;base64,...">)
    if (svgAssets.length > 0) {
      parts.push(`
        <div class="dai-card">
          <div class="dai-card-head">
            <span>2D ISA-101 SVG Symbols (${svgAssets.length})</span>
            <span class="dai-badge-tag">Sandboxed &lt;img&gt;</span>
          </div>
          <div class="dai-svg-grid">
            ${svgAssets
              .map((svg) => {
                const src = assetToSafeImgSrc(svg);
                const role = svg.metadata?.isa_role || '';
                const ports = Array.isArray(svg.metadata?.ports) ? svg.metadata.ports : [];
                return `
                  <div class="dai-svg-card">
                    ${src
                      ? `<img src="${src}" alt="${escHtml(svg.name || 'SVG Symbol')}" />`
                      : `<div style="height:96px;display:flex;align-items:center;justify-content:center;color:#7a90a8;font-size:11px;">No SVG data</div>`}
                    <div style="font-size:11.5px;font-weight:600;color:#e6edf3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escHtml(svg.name)}">${escHtml(svg.name || svg.filename)}</div>
                    <div style="font-size:10px;color:#7f96af;font-family:monospace;">${escHtml(svg.filename || '')}${role ? ` · ${escHtml(role)}` : ''}</div>
                    ${ports.length ? `<div class="dai-chip-wrap">${ports.map((p) => `<span class="dai-node-chip port">${escHtml(p)}</span>`).join('')}</div>` : ''}
                  </div>
                `;
              })
              .join('')}
          </div>
        </div>
      `);
    }

    // 3D GLB Metadata Cards
    if (glbAssets.length > 0) {
      parts.push(`
        <div class="dai-card">
          <div class="dai-card-head">
            <span>3D CAD &amp; Robotics Models (.glb) (${glbAssets.length})</span>
            <span class="dai-badge-tag">glTF 2.0 Binary</span>
          </div>
          ${glbAssets
            .map((glb) => {
              const meta = glb.metadata || {};
              const triangles = Number(meta.triangles ?? 0);
              const byteLen = Number(meta.byte_length ?? 0);
              const archetype = meta.archetype || 'industrial';
              const nodes = Array.isArray(meta.nodes) ? meta.nodes : [];
              const joints = nodes.filter((n) => String(n).startsWith('JOINT_'));
              const partsList = nodes.filter((n) => String(n).startsWith('PART_'));
              const portsList = nodes.filter((n) => String(n).startsWith('PORT_'));
              const otherNodes = nodes.filter(
                (n) => !String(n).startsWith('JOINT_') && !String(n).startsWith('PART_') && !String(n).startsWith('PORT_')
              );

              return `
                <div style="background:#0c141d;border:1px solid #213347;border-radius:6px;padding:9px;display:flex;flex-direction:column;gap:7px;">
                  <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                    <strong style="font-size:12px;color:#e6edf3;">${escHtml(glb.name || glb.filename)}</strong>
                    <span class="dai-badge-tag">${escHtml(glb.filename || 'model.glb')}</span>
                  </div>
                  <div class="dai-stats-row" style="grid-template-columns:repeat(3,minmax(0,1fr));">
                    <div class="dai-stat-box"><div class="dai-stat-num">${triangles.toLocaleString()}</div><div class="dai-stat-lbl">Triangles</div></div>
                    <div class="dai-stat-box"><div class="dai-stat-num">${nodes.length}</div><div class="dai-stat-lbl">Scene Nodes</div></div>
                    <div class="dai-stat-box"><div class="dai-stat-num" style="font-size:12.5px;">${escHtml(formatBytes(byteLen))}</div><div class="dai-stat-lbl">${escHtml(archetype)}</div></div>
                  </div>
                  ${nodes.length > 0 ? `
                    <div class="dai-chip-wrap">
                      ${joints.map((n) => `<span class="dai-node-chip joint">${escHtml(n)}</span>`).join('')}
                      ${partsList.map((n) => `<span class="dai-node-chip part">${escHtml(n)}</span>`).join('')}
                      ${portsList.map((n) => `<span class="dai-node-chip port">${escHtml(n)}</span>`).join('')}
                      ${otherNodes.map((n) => `<span class="dai-node-chip">${escHtml(n)}</span>`).join('')}
                    </div>
                  ` : ''}
                </div>
              `;
            })
            .join('')}
        </div>
      `);
    }

    if (pngAssets.length === 0 && svgAssets.length === 0 && glbAssets.length === 0) {
      parts.push(`<div class="dai-empty">No PNG, SVG, or GLB assets attached to this preview.</div>`);
    }

    previewBodyEl.innerHTML = parts.join('');
  }

  function renderFaceplateAndTagsTab(preview) {
    const bp = preview.blueprint || {};
    const faceplates = collectAllFaceplates(bp);
    const bindings = Array.isArray(bp.bindings) ? bp.bindings : [];
    const proposed = Array.isArray(bp.proposedTagMappings) ? bp.proposedTagMappings : [];

    const parts = [];

    if (faceplates.length > 0) {
      faceplates.forEach((fp, fpIdx) => {
        const kpis = Array.isArray(fp.kpis) ? fp.kpis : [];
        const slots = Array.isArray(fp.slots) ? fp.slots : [];
        const cmdSlots = slots.filter((s) => s.kind !== 'setpoint');
        const spSlots = slots.filter((s) => s.kind === 'setpoint');

        parts.push(`
          <div class="dai-fp-card" data-fp-idx="${fpIdx}">
            <div class="dai-card-head">
              <div>
                <div style="font-size:12.5px;color:#f0f6fc;">${escHtml(fp.title || 'Equipment Faceplate')}</div>
                <div style="font-size:10.5px;color:#7f96af;font-weight:500;">
                  Profile: ${escHtml(fp.profileId || 'generic')}
                  ${fp.deviceModel ? ` · Model: ${escHtml(fp.deviceModel)}` : ''}
                  ${fp.nodeId ? ` · Node: ${escHtml(fp.nodeId)}` : ''}
                </div>
              </div>
              <span class="dai-pill cyan">Sandbox Mockup</span>
            </div>

            ${kpis.length > 0 ? `
              <div class="dai-fp-kpi-grid">
                ${kpis
                  .map((k, kIdx) => {
                    const simVal = kIdx === 0 ? '42.5' : kIdx === 1 ? '14.2' : kIdx === 2 ? '398.0' : '1.0';
                    return `
                      <div class="dai-fp-kpi">
                        <div class="dai-fp-kpi-lbl">${escHtml(k.label || k.id)}</div>
                        <div class="dai-fp-kpi-val">${escHtml(simVal)} <span style="font-size:11px;color:#8ba5bf;">${escHtml(k.unit || '')}</span></div>
                        <div class="dai-fp-kpi-tag" title="${escHtml(k.tagKey)}">${escHtml(k.tagKey || '')} (${escHtml(k.dataType || 'FLOAT32')})</div>
                      </div>
                    `;
                  })
                  .join('')}
              </div>
            ` : ''}

            ${cmdSlots.length > 0 ? `
              <div>
                <div style="font-size:10px;text-transform:uppercase;letter-spacing:0.05em;color:#7f96af;margin-bottom:5px;">Command Controls (IEC 62443 Guarded)</div>
                <div class="dai-fp-cmds">
                  ${cmdSlots
                    .map((slot) => {
                      const stCls = String(slot.style || 'run').toLowerCase().replace(/[^a-z0-9_-]/g, '');
                      return `
                        <button
                          type="button"
                          class="dai-fp-cmd-btn style-${escHtml(stCls)}"
                          data-fp-sim-cmd="${escHtml(slot.label || slot.slotId)}"
                          data-fp-sim-tag="${escHtml(slot.tagKey || '')}"
                          data-fp-sim-val="${escHtml(slot.writeValue ?? '')}"
                          data-fp-sim-confirm="${slot.confirm ? '1' : '0'}"
                        >
                          <span>${escHtml(slot.label || slot.slotId)}</span>
                          <span style="font-size:9.5px;opacity:0.85;font-family:monospace;">
                            ${slot.confirm ? '🛡 Confirm · ' : ''}${escHtml(slot.writeMode || 'direct')}${slot.writeValue !== null && slot.writeValue !== undefined ? `=${escHtml(slot.writeValue)}` : ''}
                          </span>
                        </button>
                      `;
                    })
                    .join('')}
                </div>
              </div>
            ` : ''}

            ${spSlots.length > 0 ? `
              <div style="display:flex;flex-direction:column;gap:7px;">
                ${spSlots
                  .map((slot, sIdx) => {
                    const minVal = Number.isFinite(Number(slot.min)) ? Number(slot.min) : 0;
                    const maxVal = Number.isFinite(Number(slot.max)) ? Number(slot.max) : 100;
                    const midVal = Number(((minVal + maxVal) / 2).toFixed(1));
                    const hasScaling = Boolean(slot.useScaling) || (slot.rawMin !== null && slot.rawMin !== undefined && slot.rawMax !== null && slot.rawMax !== undefined);
                    const rawMin = Number.isFinite(Number(slot.rawMin)) ? Number(slot.rawMin) : 0;
                    const rawMax = Number.isFinite(Number(slot.rawMax)) ? Number(slot.rawMax) : 16384;
                    const span = maxVal - minVal || 1;
                    const rawVal = Math.round(rawMin + ((midVal - minVal) / span) * (rawMax - rawMin));
                    const sliderId = `daiSp_${fpIdx}_${sIdx}`;
                    return `
                      <div class="dai-fp-slider-box">
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
                          <span style="font-size:11.5px;font-weight:600;color:#e6edf3;">${escHtml(slot.label || slot.slotId)}</span>
                          <div style="display:flex;align-items:center;gap:5px;">
                            ${slot.confirm ? '<span class="dai-pill warn" style="padding:1px 5px;font-size:9.5px;">🛡 Confirm</span>' : ''}
                            <span class="dai-badge-tag" id="${escHtml(sliderId)}_val">${escHtml(midVal)} ${escHtml(slot.unit || '')}</span>
                          </div>
                        </div>
                        <input
                          type="range"
                          class="dai-fp-range"
                          id="${escHtml(sliderId)}"
                          min="${escHtml(minVal)}"
                          max="${escHtml(maxVal)}"
                          step="${escHtml(maxVal - minVal <= 10 ? 0.1 : 0.5)}"
                          value="${escHtml(midVal)}"
                          data-target-val="${escHtml(sliderId)}_val"
                          data-target-raw="${escHtml(sliderId)}_raw"
                          data-unit="${escHtml(slot.unit || '')}"
                          data-min="${escHtml(minVal)}"
                          data-max="${escHtml(maxVal)}"
                          data-raw-min="${escHtml(rawMin)}"
                          data-raw-max="${escHtml(rawMax)}"
                          data-has-scaling="${hasScaling ? '1' : '0'}"
                        />
                        <div style="display:flex;justify-content:space-between;font-size:10px;color:#7f96af;font-family:monospace;">
                          <span>Range: ${escHtml(minVal)}..${escHtml(maxVal)} ${escHtml(slot.unit || '')}</span>
                          <span id="${escHtml(sliderId)}_raw">${hasScaling ? `Raw ${escHtml(rawMin)}..${escHtml(rawMax)} -> ${escHtml(rawVal)}` : `Tag: ${escHtml(slot.tagKey || '')}`}</span>
                        </div>
                      </div>
                    `;
                  })
                  .join('')}
              </div>
            ` : ''}

            ${fp.notes ? `<div style="font-size:10.5px;color:#8ba0b8;">${escHtml(fp.notes)}</div>` : ''}
          </div>
        `);
      });
    } else {
      parts.push(`<div class="dai-empty">No faceplates defined in this preview blueprint.</div>`);
    }

    // Bound Tags Table
    parts.push(`
      <div class="dai-card">
        <div class="dai-card-head">
          <span>Bound Live Tags (${bindings.length})</span>
          <span class="dai-badge-tag">Scene Bindings</span>
        </div>
        ${bindings.length > 0 ? `
          <div class="dai-table-wrap">
            <table class="dai-table">
              <thead><tr><th>Node</th><th>Tag Key</th><th>Behavior</th><th>Write Guard</th></tr></thead>
              <tbody>
                ${bindings
                  .map((b) => {
                    const wg = b.writeGuard;
                    const guardText = wg && wg.enabled
                      ? `${wg.confirmRequired ? 'Confirm · ' : ''}${wg.min ?? '-∞'}..${wg.max ?? '+∞'} (${(wg.allowedRoles || []).join('/')})`
                      : 'Read-only';
                    return `
                      <tr>
                        <td>${escHtml(b.nodeId || '')}</td>
                        <td>${escHtml(b.tagKey || '')}</td>
                        <td>${escHtml(b.behaviorType || '')}</td>
                        <td>${escHtml(guardText)}</td>
                      </tr>
                    `;
                  })
                  .join('')}
              </tbody>
            </table>
          </div>
        ` : `<div style="font-size:11px;color:#7f96af;">No tag bindings staged.</div>`}
      </div>
    `);

    // Proposed Catalog Register Mappings Table
    if (proposed.length > 0) {
      parts.push(`
        <div class="dai-card">
          <div class="dai-card-head">
            <span>Proposed Catalog Register Mappings (${proposed.length})</span>
            <span class="dai-pill warn" style="padding:1px 6px;font-size:10px;">Pending Comm Setup</span>
          </div>
          <div class="dai-table-wrap">
            <table class="dai-table">
              <thead><tr><th>Tag Key</th><th>Register</th><th>Type / Access</th><th>Scale / Unit</th></tr></thead>
              <tbody>
                ${proposed
                  .map((m) => `
                    <tr>
                      <td title="${escHtml(m.description || '')}">${escHtml(m.tagKey || '')}<div style="color:#6d849e;font-size:9.5px;">${escHtml(m.deviceModel || '')}</div></td>
                      <td>${escHtml(m.registerAddress || '')}<div style="color:#6d849e;font-size:9.5px;">${escHtml(m.functionCode || '')}</div></td>
                      <td>${escHtml(m.dataType || '')} · <strong>${escHtml(m.access || 'R')}</strong></td>
                      <td>×${escHtml(m.scale ?? 1)} ${escHtml(m.unit || '')}</td>
                    </tr>
                  `)
                  .join('')}
              </tbody>
            </table>
          </div>
        </div>
      `);
    }

    previewBodyEl.innerHTML = parts.join('');
  }

  function renderScorecardTab(preview) {
    const sc = preview.scorecard || {};
    const total = Number(sc.total_score ?? 0);
    const passed = Boolean(sc.passed);
    const breakdown = sc.breakdown && typeof sc.breakdown === 'object' ? sc.breakdown : {};
    const issues = Array.isArray(sc.issues) ? sc.issues : [];
    const history = Array.isArray(preview.hill_climb_history) ? preview.hill_climb_history : [];

    const parts = [];

    parts.push(`
      <div class="dai-card">
        <div class="dai-card-head">
          <span>Hill-Climbing Quality Scorecard</span>
          <span class="dai-pill ${passed ? 'ok' : total >= 70 ? 'warn' : 'err'}">${passed ? 'PASSED' : 'REVIEW'} · ${total}/100</span>
        </div>
        <div style="display:flex;flex-direction:column;gap:8px;">
          ${BREAKDOWN_META.map((dim) => {
            const val = Number(breakdown[dim.key] ?? 0);
            const pct = clampNum((val / dim.max) * 100, 0, 100);
            return `
              <div class="dai-bar-row">
                <div class="dai-bar-head">
                  <span>${escHtml(dim.label)}</span>
                  <span style="font-family:monospace;">${escHtml(val)} / ${dim.max}</span>
                </div>
                <div class="dai-bar-track">
                  <div class="dai-bar-fill" style="width:${pct.toFixed(1)}%;"></div>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `);

    if (history.length > 0) {
      parts.push(`
        <div class="dai-card">
          <div class="dai-card-head">
            <span>Hill-Climbing Trajectory (${history.length} iteration${history.length === 1 ? '' : 's'})</span>
          </div>
          <div class="dai-trajectory">
            ${history
              .map((h, i) => {
                const iter = Number(h.iteration ?? i + 1);
                const s = Number(h.score ?? 0);
                const delta = Number(h.delta ?? 0);
                const deltaStr = i > 0 ? ` (${delta >= 0 ? '+' : ''}${delta})` : '';
                return `${i > 0 ? '<span style="color:#4dd8f5;">→</span>' : ''}<span class="dai-traj-step${h.passed ? ' passed' : ''}">Iter ${iter}: ${s}/100${escHtml(deltaStr)}</span>`;
              })
              .join('')}
          </div>
        </div>
      `);
    }

    parts.push(`
      <div class="dai-card">
        <div class="dai-card-head">
          <span>Verification Findings (${issues.length})</span>
          <span class="dai-pill ${issues.length === 0 ? 'ok' : 'warn'}">${issues.length === 0 ? 'Zero Issues' : `${issues.length} item${issues.length === 1 ? '' : 's'}`}</span>
        </div>
        ${issues.length === 0
          ? `<div style="font-size:11.5px;color:#6ee7b7;">All structural, spatial, safety, faceplate, and asset checks passed.</div>`
          : issues
              .map((iss) => {
                const sev = String(iss.severity || 'low').toLowerCase().replace(/[^a-z]/g, '');
                return `
                  <div class="dai-issue-row sev-${escHtml(sev)}">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                      <strong style="color:#e6edf3;">${escHtml(iss.code || 'ISSUE')}</strong>
                      <span class="dai-badge-tag">${escHtml(sev.toUpperCase())}${iss.target ? ` · ${escHtml(iss.target)}` : ''}</span>
                    </div>
                    <div style="color:#cbd8e6;">${escHtml(iss.message || '')}</div>
                    ${iss.suggested_fix ? `<div style="color:#7dd3fc;font-size:10.5px;">Fix: ${escHtml(iss.suggested_fix)}</div>` : ''}
                  </div>
                `;
              })
              .join('')}
      </div>
    `);

    previewBodyEl.innerHTML = parts.join('');
  }

  function renderActionBar(preview) {
    if (!preview) {
      actionBarEl.innerHTML = `
        <div style="font-size:11px;color:#738ba5;text-align:center;">
          Preview actions unlock automatically when a Preview Bundle is staged.
        </div>
      `;
      return;
    }

    const assets = Array.isArray(preview.assets) ? preview.assets : [];
    const hasSvg = assets.some((a) => a.kind === 'svg');
    const hasGlb = assets.some((a) => a.kind === 'glb');
    const hasPng = assets.some((a) => a.kind === 'png');

    actionBarEl.innerHTML = `
      ${actionFeedback ? `<div class="dai-action-feedback ${escHtml(actionFeedback.kind)}">${escHtml(actionFeedback.text)}</div>` : ''}
      <div class="dai-action-row">
        <select class="dai-select" id="daiApplyModeSel" style="padding:5px 7px;font-size:11px;" title="Scene Apply Mode"${actionBusy ? ' disabled' : ''}>
          <option value="merge"${applyMode === 'merge' ? ' selected' : ''}>Merge into Scene</option>
          <option value="replace"${applyMode === 'replace' ? ' selected' : ''}>Replace Scene</option>
        </select>
        <button type="button" class="dai-btn sm success" id="daiApplySceneBtn" style="flex:1 1 auto;"${actionBusy ? ' disabled' : ''}>
          ✓ Apply to Scene
        </button>
      </div>
      <div class="dai-action-row">
        <button type="button" class="dai-btn sm" id="daiSaveLibraryBtn" style="flex:1 1 0;"${actionBusy ? ' disabled' : ''}>
          + Save to Design Library
        </button>
        <button type="button" class="dai-btn sm" id="daiSaveTemplateBtn" style="flex:1 1 0;"${actionBusy ? ' disabled' : ''}>
          + Save to Template Library
        </button>
      </div>
      <div class="dai-action-row" style="justify-content:space-between;">
        <span style="font-size:10px;text-transform:uppercase;letter-spacing:0.05em;color:#7f96af;">Download:</span>
        <div style="display:flex;gap:4px;flex-wrap:wrap;">
          <button type="button" class="dai-btn xs primary" data-dl-fmt="zip">ZIP Bundle</button>
          <button type="button" class="dai-btn xs" data-dl-fmt="json">JSON</button>
          <button type="button" class="dai-btn xs" data-dl-fmt="svg"${hasSvg ? '' : ' disabled title="No SVG asset in this preview"'}>SVG</button>
          <button type="button" class="dai-btn xs" data-dl-fmt="glb"${hasGlb ? '' : ' disabled title="No GLB asset in this preview"'}>GLB</button>
          <button type="button" class="dai-btn xs" data-dl-fmt="png"${hasPng ? '' : ' disabled title="No PNG asset in this preview"'}>PNG</button>
        </div>
      </div>
    `;
  }

  function renderPlatformInspector() {
    if (platformState.loading && !platformState.loaded) {
      platformScrollEl.innerHTML = `<div class="dai-empty">Loading Model Router, Skills, Rules, Routes, Tools, Protocols &amp; Channels…</div>`;
      return;
    }

    const modelsCfg = platformState.models || {};
    const providers = modelsCfg.providers || {};
    const profiles = Object.keys(modelsCfg.routing_profiles || { balanced: 1, local_first: 1, openai_first: 1 });
    const defaultProf = modelsCfg.default_profile || selectedProfile || 'balanced';
    const ollama = providers.ollama_local || {};
    const healthProviders = platformState.modelsHealth?.providers || {};

    platformScrollEl.innerHTML = `
      ${platformState.statusNote ? `<div class="dai-action-feedback ${escHtml(platformState.statusNote.kind)}">${escHtml(platformState.statusNote.text)}</div>` : ''}

      <!-- 1. Model Router & Health -->
      <div class="dai-card">
        <div class="dai-card-head">
          <span>Model Router &amp; Local Ollama (WiFi LAN)</span>
          <div style="display:flex;gap:6px;">
            <button type="button" class="dai-btn xs" id="daiRefreshPlatformBtn">↻ Refresh All</button>
            <button type="button" class="dai-btn xs primary" id="daiProbeHealthBtn"${platformState.probingHealth ? ' disabled' : ''}>
              ${platformState.probingHealth ? 'Probing…' : '⚡ Probe Health'}
            </button>
          </div>
        </div>

        <div class="dai-grid-2">
          <div class="dai-field">
            <label class="dai-field-lbl">Default Routing Profile</label>
            <div style="display:flex;gap:6px;">
              <select class="dai-select" id="daiDefaultProfileSel" style="flex:1 1 0;">
                ${profiles.map((p) => `<option value="${escHtml(p)}"${p === defaultProf ? ' selected' : ''}>${escHtml(p)}</option>`).join('')}
              </select>
              <button type="button" class="dai-btn sm" id="daiSaveProfileBtn">Set Default</button>
            </div>
          </div>
          <div class="dai-field">
            <label class="dai-field-lbl">Router Mode</label>
            <div style="display:flex;align-items:center;gap:6px;padding-top:4px;flex-wrap:wrap;">
              <span class="dai-pill ${modelsCfg.mock_mode ? 'warn' : 'ok'}">${modelsCfg.mock_mode ? 'Mock Mode' : 'Live Failover Router'}</span>
              ${platformState.modelsHealth ? `<span class="dai-pill cyan">Health: ${escHtml(platformState.modelsHealth.status || 'unknown')}</span>` : ''}
            </div>
          </div>
        </div>

        <div class="dai-grid-2" style="margin-top:4px;">
          <div class="dai-field">
            <label class="dai-field-lbl">Ollama LAN Base URL</label>
            <input type="text" class="dai-input" id="daiOllamaUrlInput" value="${escHtml(ollama.api_base || 'http://127.0.0.1:11434')}" placeholder="http://192.168.1.50:11434" />
          </div>
          <div class="dai-field">
            <label class="dai-field-lbl">Ollama Default Model</label>
            <div style="display:flex;gap:6px;">
              <input type="text" class="dai-input" id="daiOllamaModelInput" style="flex:1 1 0;" value="${escHtml(ollama.default_model || 'ollama/qwen2.5:7b')}" placeholder="ollama/qwen2.5:7b" />
              <button type="button" class="dai-btn sm primary" id="daiSaveOllamaBtn">Save Ollama</button>
            </div>
          </div>
        </div>

        ${Object.keys(providers).length > 0 ? `
          <div class="dai-table-wrap" style="margin-top:4px;">
            <table class="dai-table">
              <thead><tr><th>Provider</th><th>Model</th><th>Key Source</th><th>Health Probe</th></tr></thead>
              <tbody>
                ${Object.values(providers).map((p) => {
                  const hp = healthProviders[p.provider_id] || null;
                  const hpText = hp
                    ? `${hp.status || 'unknown'}${hp.latency_ms !== undefined ? ` (${hp.latency_ms}ms)` : ''}${Array.isArray(hp.models) && hp.models.length ? ` · ${hp.models.length} models` : ''}`
                    : 'Not probed';
                  return `
                    <tr>
                      <td><strong>${escHtml(p.display_name || p.provider_id)}</strong><div style="color:#6d849e;font-size:9.5px;">${escHtml(p.provider_id)}</div></td>
                      <td>${escHtml(p.default_model || '-')}</td>
                      <td><span class="dai-pill ${p.secret_configured ? 'ok' : 'warn'}" style="padding:1px 5px;font-size:9.5px;">${escHtml(p.secret_source || 'none')}</span></td>
                      <td>${escHtml(hpText)}</td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        ` : ''}
      </div>

      <!-- 2. RAM-Only Cloud API Secrets -->
      <div class="dai-card">
        <div class="dai-card-head">
          <span>Cloud LLM API Keys (Server Process RAM Only)</span>
          <span class="dai-pill ok">Never Written to Disk/SQLite/YAML</span>
        </div>
        <div style="display:flex;flex-direction:column;gap:6px;">
          ${CLOUD_SECRET_PROVIDERS.map((sp) => {
            const pub = providers[sp.id] || {};
            const isCfg = Boolean(pub.secret_configured);
            return `
              <div style="display:grid;grid-template-columns:145px minmax(0,1fr) auto auto;gap:6px;align-items:center;">
                <div style="font-size:11.5px;">
                  <strong>${escHtml(sp.label)}</strong>
                  <div style="font-size:9.5px;color:${isCfg ? '#34d399' : '#7f96af'};">${isCfg ? `Configured (${escHtml(pub.secret_source || 'ram')})` : 'Not configured'}</div>
                </div>
                <input type="password" class="dai-input" data-secret-input="${escHtml(sp.id)}" autocomplete="off" placeholder="${escHtml(sp.placeholder)}" />
                <button type="button" class="dai-btn sm primary" data-secret-save="${escHtml(sp.id)}">Set RAM Key</button>
                <button type="button" class="dai-btn sm danger" data-secret-clear="${escHtml(sp.id)}">Clear</button>
              </div>
            `;
          }).join('')}
        </div>
      </div>

      <!-- 3. Skills & Rules (Hot-Reloadable) -->
      <div class="dai-grid-2">
        <div class="dai-card">
          <div class="dai-card-head">
            <span>Skills Registry (${platformState.skills.length})</span>
            <button type="button" class="dai-btn xs" id="daiReloadSkillsBtn">↻ Hot-Reload</button>
          </div>
          <div style="display:flex;flex-direction:column;gap:6px;max-height:220px;overflow-y:auto;">
            ${platformState.skills.length === 0
              ? '<div style="font-size:11px;color:#7f96af;">No skills loaded.</div>'
              : platformState.skills.map((s) => `
                  <div style="background:#0c141d;border:1px solid #1e2d3f;border-radius:5px;padding:7px;">
                    <div style="display:flex;justify-content:space-between;gap:6px;font-size:11.5px;">
                      <strong>${escHtml(s.name || s.id)}</strong>
                      <span class="dai-badge-tag">v${escHtml(s.version || '1.0')}</span>
                    </div>
                    <div style="font-size:10.5px;color:#93a8c0;margin-top:2px;">${escHtml(s.description || '')}</div>
                    ${Array.isArray(s.triggers) && s.triggers.length ? `<div class="dai-chip-wrap" style="margin-top:4px;">${s.triggers.slice(0, 6).map((tr) => `<span class="dai-node-chip">${escHtml(tr)}</span>`).join('')}</div>` : ''}
                  </div>
                `).join('')}
          </div>
        </div>

        <div class="dai-card">
          <div class="dai-card-head">
            <span>Engineering Rules (${platformState.rules.length})</span>
            <button type="button" class="dai-btn xs" id="daiReloadRulesBtn">↻ Hot-Reload</button>
          </div>
          <div class="dai-table-wrap" style="max-height:220px;overflow-y:auto;">
            <table class="dai-table">
              <thead><tr><th>Pri</th><th>Rule</th><th>Scope</th><th>Mode</th></tr></thead>
              <tbody>
                ${platformState.rules.map((r) => `
                  <tr>
                    <td>${escHtml(r.priority)}</td>
                    <td title="${escHtml(r.title || r.id)}">${escHtml(r.id)}</td>
                    <td>${escHtml(r.scope)}</td>
                    <td>${escHtml(r.enforcement)}</td>
                  </tr>
                `).join('') || '<tr><td colspan="4">No rules loaded.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <!-- 4. Intent Routes & Unified Tools -->
      <div class="dai-grid-2">
        <div class="dai-card">
          <div class="dai-card-head"><span>Intent Routes (${platformState.routes.length})</span></div>
          <div class="dai-table-wrap" style="max-height:200px;overflow-y:auto;">
            <table class="dai-table">
              <thead><tr><th>Route</th><th>Target</th><th>Agents</th></tr></thead>
              <tbody>
                ${platformState.routes.map((rt) => `
                  <tr>
                    <td><strong>${escHtml(rt.id)}</strong></td>
                    <td>${escHtml(rt.hill_climb_target_score ?? 88)}</td>
                    <td>${escHtml((rt.agents || []).join(', '))}</td>
                  </tr>
                `).join('') || '<tr><td colspan="3">No routes.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>

        <div class="dai-card">
          <div class="dai-card-head"><span>Unified Tools (${platformState.tools.length})</span></div>
          <div class="dai-table-wrap" style="max-height:200px;overflow-y:auto;">
            <table class="dai-table">
              <thead><tr><th>Tool</th><th>Risk</th><th>Tags</th></tr></thead>
              <tbody>
                ${platformState.tools.map((tl) => `
                  <tr>
                    <td title="${escHtml(tl.description || '')}">${escHtml(tl.name)}</td>
                    <td><span class="dai-badge-tag">${escHtml(tl.risk_level || 'read')}</span></td>
                    <td>${escHtml((tl.tags || []).join(', '))}</td>
                  </tr>
                `).join('') || '<tr><td colspan="3">No tools.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <!-- 5. Protocols (MCP / A2A / OpenAI) & Channels -->
      <div class="dai-grid-2">
        <div class="dai-card">
          <div class="dai-card-head"><span>Interop Protocols (${platformState.protocols.length})</span></div>
          <div style="display:flex;flex-direction:column;gap:6px;">
            ${platformState.protocols.map((pr) => {
              const endpoints = pr.endpoints && typeof pr.endpoints === 'object'
                ? Object.entries(pr.endpoints).map(([k, v]) => `${k}: ${v}`).join(' · ')
                : '';
              return `
                <div style="background:#0c141d;border:1px solid #1e2d3f;border-radius:5px;padding:7px;">
                  <div style="display:flex;justify-content:space-between;gap:6px;font-size:11.5px;">
                    <strong>${escHtml(pr.display_name || pr.protocol_id)}</strong>
                    <span class="dai-badge-tag">v${escHtml(pr.version || '1.0')}</span>
                  </div>
                  ${endpoints ? `<div style="font-size:10px;color:#7dd3fc;font-family:monospace;margin-top:3px;">${escHtml(endpoints)}</div>` : ''}
                </div>
              `;
            }).join('') || '<div style="font-size:11px;color:#7f96af;">No protocols reported.</div>'}
          </div>
        </div>

        <div class="dai-card">
          <div class="dai-card-head"><span>Omni-Channel Gateway (${platformState.channels.length})</span></div>
          <div style="display:flex;flex-direction:column;gap:6px;">
            ${platformState.channels.map((ch) => `
              <div style="display:flex;align-items:center;justify-content:space-between;padding:6px 8px;background:#0c141d;border:1px solid #1e2d3f;border-radius:5px;font-size:11.5px;">
                <span><strong>${escHtml(ch.display_name || ch.channel_id)}</strong> <span style="color:#6d849e;font-family:monospace;font-size:10px;">(${escHtml(ch.channel_id)})</span></span>
                <span class="dai-pill ${ch.enabled ? 'ok' : ''}" style="padding:1px 6px;font-size:10px;">${ch.enabled ? 'Enabled' : 'Disabled'}</span>
              </div>
            `).join('') || '<div style="font-size:11px;color:#7f96af;">No channels reported.</div>'}
          </div>
        </div>
      </div>
    `;
  }

  function renderCenterMode() {
    const isChat = centerTab === 'chat';
    tabChatBtn.classList.toggle('active', isChat);
    tabChatBtn.setAttribute('aria-selected', isChat ? 'true' : 'false');
    tabPlatformBtn.classList.toggle('active', !isChat);
    tabPlatformBtn.setAttribute('aria-selected', !isChat ? 'true' : 'false');
    centerChatPane.style.display = isChat ? 'flex' : 'none';
    centerPlatformPane.style.display = isChat ? 'none' : 'flex';
    if (isChat) {
      renderChatAndSwarm();
    } else {
      centerHeaderTitleEl.textContent = 'Platform Control Plane — Models, Skills, Rules & Protocols';
      renderPlatformInspector();
    }
  }

  function renderAll() {
    if (closed) return;
    renderHealthPill();
    renderThreadSidebar();
    renderCenterMode();
    renderPreviewPanel();
  }

  // -------------------------------------------------------------------------
  // Background Non-Blocking SSE Stream Reader (Per-Task Map)
  // -------------------------------------------------------------------------

  function detachThreadStreams(threadId, { keepTaskId = null } = {}) {
    let detached = false;
    for (const [tid, entry] of Array.from(activeStreams.entries())) {
      if (entry.threadId === threadId && tid !== keepTaskId) {
        try {
          entry.controller.abort();
        } catch {
          // ignore
        }
        activeStreams.delete(tid);
        detached = true;
      }
    }
    if (detached) {
      renderThreadSidebar();
    }
  }

  async function refreshThreadData(threadId, { quiet = true } = {}) {
    const t = threads.get(threadId);
    if (!t || t.isLocalOnly) return;
    if (pendingThreadRefreshes.has(threadId)) {
      return pendingThreadRefreshes.get(threadId);
    }

    const reqPromise = (async () => {
      try {
        const [msgRes, prvRes] = await Promise.all([
          agentFetchJson(`/api/v1/threads/${encodeURIComponent(threadId)}/messages?limit=120`),
          agentFetchJson(`/api/v1/previews?thread_id=${encodeURIComponent(threadId)}&limit=30`),
        ]);
        if (closed) return;
        if (Array.isArray(msgRes.messages)) {
          t.messages = msgRes.messages;
          t.message_count = msgRes.messages.length;
        }
        if (Array.isArray(prvRes.previews)) {
          t.previews = prvRes.previews;
          if (t.previews.length > 0 && (!t.selectedPreviewId || !t.previews.some((p) => p.preview_id === t.selectedPreviewId))) {
            t.selectedPreviewId = t.previews[0].preview_id;
          }
          if (t.previews.length > 0 && t.taskStatus === 'idle') {
            t.taskStatus = 'preview_ready';
          }
        }
        t.loaded = true;
        renderThreadSidebar();
        if (selectedThreadId === threadId) {
          if (centerTab === 'chat') renderChatAndSwarm();
          renderPreviewPanel();
        }
      } catch (err) {
        if (!quiet) toast?.(`Could not load thread ${threadId}: ${err.message}`);
      } finally {
        pendingThreadRefreshes.delete(threadId);
      }
    })();

    pendingThreadRefreshes.set(threadId, reqPromise);
    return reqPromise;
  }

  function handleIncomingAgentEvent(threadId, taskId, evt) {
    const t = ensureThreadState(threadId);
    // Ignore stale events from an older/superseded task on the same thread
    if (t.activeTaskId && taskId && taskId !== t.activeTaskId) return;
    const eventId = String(evt.event_id || `${taskId}_${evt.kind}_${evt.timestamp}_${t.events.length}`);
    if (t.eventIds.has(eventId)) return;
    t.eventIds.add(eventId);
    t.events.push(evt);
    t.updated_at = evt.timestamp || new Date().toISOString();

    const kind = String(evt.kind || '');
    const data = evt.data && typeof evt.data === 'object' ? evt.data : {};

    if (kind === 'task_started') {
      t.taskStatus = 'running';
    } else if (kind === 'routed' && data.route) {
      t.routeInfo = data.route;
    } else if (kind === 'review' && data.score !== undefined) {
      const iter = Number(data.iteration ?? t.hillClimbSteps.length + 1);
      const existingIdx = t.hillClimbSteps.findIndex((s) => s.iteration === iter);
      const stepObj = {
        iteration: iter,
        score: Number(data.score),
        passed: Boolean(data.passed),
        accepted: Boolean(data.accepted),
        issueCount: Array.isArray(data.issue_codes) ? data.issue_codes.length : 0,
      };
      if (existingIdx >= 0) t.hillClimbSteps[existingIdx] = stepObj;
      else t.hillClimbSteps.push(stepObj);
    } else if (kind === 'preview_ready') {
      t.taskStatus = 'preview_ready';
      if (data.preview_id) {
        t.selectedPreviewId = String(data.preview_id);
      }
    } else if (kind === 'completed') {
      t.taskStatus = String(data.status || 'preview_ready');
      if (data.preview_id) {
        t.selectedPreviewId = String(data.preview_id);
      }
      if (t.activeTaskId === taskId) {
        t.activeTaskId = null;
      }
    } else if (kind === 'error') {
      t.taskStatus = data.cancelled ? 'cancelled' : 'failed';
      if (t.activeTaskId === taskId) {
        t.activeTaskId = null;
      }
    }

    renderThreadSidebar();
    if (selectedThreadId === threadId) {
      if (centerTab === 'chat') renderChatAndSwarm();
      if (kind === 'preview_ready' || kind === 'completed' || kind === 'error') {
        renderPreviewPanel();
      }
    }
  }

  function attachTaskEventStream(threadId, taskId) {
    if (!taskId || activeStreams.has(taskId) || closed) return;

    // Ensure any previous stream on this same thread is cleanly detached first
    detachThreadStreams(threadId, { keepTaskId: taskId });

    const controller = new AbortController();
    activeStreams.set(taskId, { controller, threadId, taskId });
    renderThreadSidebar();

    (async () => {
      try {
        const res = await fetch(`${AGENT_API_BASE}/api/v1/tasks/${encodeURIComponent(taskId)}/events`, {
          method: 'GET',
          credentials: 'same-origin',
          headers: {
            Accept: 'text/event-stream',
            'X-Requested-With': 'XMLHttpRequest',
          },
          signal: controller.signal,
        });

        if (!res.ok || !res.body) {
          throw new Error(`SSE stream failed (HTTP ${res.status})`);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';

        const flushFrame = (frameText) => {
          if (controller.signal.aborted || closed) return;
          const lines = frameText.split(/\r?\n/);
          let eventName = '';
          const dataLines = [];
          for (const line of lines) {
            if (!line || line.startsWith(':')) continue;
            if (line.startsWith('event:')) {
              eventName = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              dataLines.push(line.slice(5).trimStart());
            }
          }
          if (dataLines.length === 0) return;
          const rawJson = dataLines.join('\n');
          try {
            const evt = JSON.parse(rawJson);
            if (!evt.kind && eventName) evt.kind = eventName;
            handleIncomingAgentEvent(threadId, taskId, evt);
          } catch {
            // ignore malformed heartbeat chunk
          }
        };

        while (!closed && !controller.signal.aborted) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split(/\r?\n\r?\n/);
          buffer = frames.pop() || '';
          for (const frame of frames) {
            if (frame.trim()) flushFrame(frame);
          }
        }
        if (buffer.trim() && !closed && !controller.signal.aborted) {
          flushFrame(buffer);
        }
      } catch (err) {
        if (!closed && !controller.signal.aborted && err?.name !== 'AbortError') {
          handleIncomingAgentEvent(threadId, taskId, {
            event_id: `err_${taskId}_${Date.now()}`,
            thread_id: threadId,
            task_id: taskId,
            kind: 'error',
            agent: 'stream_client',
            message: err?.message || 'Event stream disconnected.',
            data: { error: err?.message || 'stream error' },
            timestamp: new Date().toISOString(),
          });
        }
      } finally {
        if (activeStreams.get(taskId)?.controller === controller) {
          activeStreams.delete(taskId);
        }
        const t = threads.get(threadId);
        const superseded = controller.signal.aborted || Boolean(t?.activeTaskId && t.activeTaskId !== taskId);
        if (!closed && !superseded) {
          // Reconcile final task status once at terminal state and perform a single clean refresh
          try {
            const st = await agentFetchJson(`/api/v1/tasks/${encodeURIComponent(taskId)}`);
            if (!closed && t && (!t.activeTaskId || t.activeTaskId === taskId) && st?.status) {
              t.taskStatus = st.status;
              if (st.preview_id) t.selectedPreviewId = st.preview_id;
              if (t.activeTaskId === taskId && !['running', 'queued'].includes(st.status)) {
                t.activeTaskId = null;
              }
            }
          } catch {
            // ignore reconciliation failure
          }
          if (!closed && (!t?.activeTaskId || t.activeTaskId === taskId)) {
            await refreshThreadData(threadId);
          }
          renderThreadSidebar();
          if (selectedThreadId === threadId && centerTab === 'chat') {
            renderChatAndSwarm();
          }
        } else if (!closed) {
          renderThreadSidebar();
        }
      }
    })();
  }

  // -------------------------------------------------------------------------
  // Actions: Threads, Tasks, Previews, Downloads, Platform Control Plane
  // -------------------------------------------------------------------------

  function selectThread(threadId) {
    const prev = getActiveThread();
    if (prev) {
      prev.draftPrompt = promptInputEl.value;
    }
    selectedThreadId = threadId;
    actionFeedback = null;
    const next = getActiveThread();
    promptInputEl.value = next?.draftPrompt || '';
    renderAll();
    if (next && !next.loaded && !next.isLocalOnly) {
      refreshThreadData(threadId);
    }
  }

  function createNewChatThread() {
    const id = makeClientThreadId();
    ensureThreadState(id, {
      title: 'New Design Chat',
      project_id: projectId,
      scene_id: sceneId,
      isLocalOnly: true,
    });
    selectThread(id);
    if (centerTab !== 'chat') {
      centerTab = 'chat';
      renderCenterMode();
    }
    promptInputEl.focus();
  }

  async function submitPrompt() {
    const prompt = promptInputEl.value.trim();
    if (!prompt) {
      promptInputEl.focus();
      return;
    }

    let thread = getActiveThread();
    if (!thread) {
      const id = makeClientThreadId();
      thread = ensureThreadState(id, { title: prompt.slice(0, 64), isLocalOnly: true });
      selectedThreadId = id;
    }

    const threadId = thread.thread_id;
    // Detach/abort any older active SSE stream on this thread before starting a new run
    detachThreadStreams(threadId);
    thread.activeTaskId = null;
    const submitSeq = (thread.submitSeq || 0) + 1;
    thread.submitSeq = submitSeq;

    if (thread.title === 'New Design Chat') {
      thread.title = prompt.split(/\r?\n/)[0].slice(0, 72) || 'Design Chat';
    }
    thread.draftPrompt = '';
    promptInputEl.value = '';
    actionFeedback = null;

    // Optimistic user message & running status (non-blocking — user can switch threads immediately!)
    thread.messages.push({
      role: 'user',
      content: prompt,
      timestamp: new Date().toISOString(),
    });
    thread.message_count = thread.messages.length;
    thread.events = [];
    thread.eventIds = new Set();
    thread.hillClimbSteps = [];
    thread.routeInfo = null;
    thread.taskStatus = 'queued';
    thread.updated_at = new Date().toISOString();
    renderAll();

    try {
      const res = await agentFetchJson('/api/v1/tasks', {
        method: 'POST',
        body: {
          prompt,
          thread_id: threadId,
          project_id: projectId,
          scene_id: sceneId,
          zone_id: activeZoneId,
          channel: 'web_studio',
          model_profile: selectedProfile || 'balanced',
          metadata: {
            projectName,
            sceneName,
            ...(activeZoneId ? { activeZoneId } : {}),
          },
        },
      });
      if (closed || thread.submitSeq !== submitSeq) return;
      thread.isLocalOnly = false;
      thread.activeTaskId = res.task_id || null;
      thread.taskStatus = res.status || 'queued';
      renderThreadSidebar();
      if (selectedThreadId === threadId) renderChatAndSwarm();

      if (res.task_id) {
        attachTaskEventStream(threadId, res.task_id);
      }
    } catch (err) {
      if (closed || thread.submitSeq !== submitSeq) return;
      thread.taskStatus = 'failed';
      thread.events.push({
        event_id: `submit_err_${Date.now()}`,
        thread_id: threadId,
        task_id: 'submit',
        kind: 'error',
        agent: 'transport',
        message: err?.message || 'Failed to submit task to Design Builder AI.',
        data: {},
        timestamp: new Date().toISOString(),
      });
      toast?.(`Design Builder AI submit failed: ${err.message}`);
      renderAll();
    }
  }

  async function cancelActiveThreadTask() {
    const thread = getActiveThread();
    const taskId = thread?.activeTaskId;
    if (!thread || !taskId) return;
    try {
      await agentFetchJson(`/api/v1/tasks/${encodeURIComponent(taskId)}/cancel`, {
        method: 'POST',
        body: {},
      });
      const streamEntry = activeStreams.get(taskId);
      if (streamEntry) {
        streamEntry.controller.abort();
        activeStreams.delete(taskId);
      }
      thread.taskStatus = 'cancelled';
      thread.activeTaskId = null;
      toast?.(`Cancelled task ${taskId}.`);
      renderAll();
    } catch (err) {
      toast?.(`Cancel failed: ${err.message}`);
    }
  }

  async function applyCurrentPreview() {
    const preview = getActivePreview();
    if (!preview || actionBusy) return;
    actionBusy = true;
    actionFeedback = null;
    renderActionBar(preview);
    try {
      const res = await agentFetchJson(`/api/v1/previews/${encodeURIComponent(preview.preview_id)}/apply`, {
        method: 'POST',
        body: {
          mode: applyMode,
          project_id: projectId,
          scene_id: sceneId,
          comment: `Applied from Design Builder AI preview ${preview.preview_id} (${applyMode})`,
        },
      });
      if (closed) return;
      if (res.ok === false) {
        throw new Error(res.error || 'Apply to scene returned failure.');
      }
      preview.status = res.status || 'applied';
      actionFeedback = {
        kind: 'ok',
        text: `Applied "${preview.title}" to scene (${applyMode}). Reloading Design Studio 2D+3D…`,
      };
      toast?.(`Design Builder AI applied "${preview.title}" to live scene.`);
      renderPreviewPanel();
      await onApplied?.({ ...res, activeZoneId });
    } catch (err) {
      actionFeedback = { kind: 'err', text: `Apply failed: ${err.message}` };
      toast?.(`Apply to Scene failed: ${err.message}`);
    } finally {
      actionBusy = false;
      if (!closed) renderPreviewPanel();
    }
  }

  async function saveCurrentPreviewToLibrary() {
    const preview = getActivePreview();
    if (!preview || actionBusy) return;
    actionBusy = true;
    actionFeedback = null;
    renderActionBar(preview);
    try {
      const res = await agentFetchJson(`/api/v1/previews/${encodeURIComponent(preview.preview_id)}/save-library`, {
        method: 'POST',
        body: {
          component_name: preview.title || 'AI SCADA Component',
          category: 'ai-generated',
        },
      });
      if (closed) return;
      if (res.ok === false) {
        throw new Error(res.error || 'Failed to save to Design Library.');
      }
      preview.status = res.status || 'saved_library';
      actionFeedback = {
        kind: 'ok',
        text: `Saved "${res.component_name || preview.title}" to Design Component Library.`,
      };
      toast?.(`Saved "${res.component_name || preview.title}" to Design Library.`);
    } catch (err) {
      actionFeedback = { kind: 'err', text: `Save Library failed: ${err.message}` };
      toast?.(`Save to Design Library failed: ${err.message}`);
    } finally {
      actionBusy = false;
      if (!closed) renderPreviewPanel();
    }
  }

  async function saveCurrentPreviewToTemplate() {
    const preview = getActivePreview();
    if (!preview || actionBusy) return;
    actionBusy = true;
    actionFeedback = null;
    renderActionBar(preview);
    try {
      const res = await agentFetchJson(`/api/v1/previews/${encodeURIComponent(preview.preview_id)}/save-template`, {
        method: 'POST',
        body: {
          template_name: preview.title || 'AI SCADA Template',
          category: 'ai-generated',
        },
      });
      if (closed) return;
      if (res.ok === false) {
        throw new Error(res.error || 'Failed to save to Template Library.');
      }
      preview.status = res.status || 'saved_template';
      actionFeedback = {
        kind: 'ok',
        text: `Saved "${res.template_name || preview.title}" to Plant Template Library.`,
      };
      toast?.(`Saved "${res.template_name || preview.title}" to Template Library.`);
    } catch (err) {
      actionFeedback = { kind: 'err', text: `Save Template failed: ${err.message}` };
      toast?.(`Save to Template Library failed: ${err.message}`);
    } finally {
      actionBusy = false;
      if (!closed) renderPreviewPanel();
    }
  }

  async function downloadCurrentPreview(fmt) {
    const preview = getActivePreview();
    if (!preview) return;
    const normFmt = String(fmt || 'zip').toLowerCase();
    try {
      const url = `${AGENT_API_BASE}/api/v1/previews/${encodeURIComponent(preview.preview_id)}/download/${encodeURIComponent(normFmt)}`;
      const res = await fetch(url, {
        method: 'GET',
        credentials: 'same-origin',
        headers: { 'X-Requested-With': 'XMLHttpRequest' },
      });
      if (!res.ok) {
        let msg = `Download failed (HTTP ${res.status})`;
        try {
          const j = await res.json();
          msg = j.detail || j.error || msg;
        } catch {
          // ignore
        }
        throw new Error(msg);
      }
      const blob = await res.blob();
      const fallback = `${preview.preview_id}.${normFmt}`;
      const filename = parseFilenameFromDisposition(res.headers.get('content-disposition'), fallback);
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(objUrl), 2000);
      actionFeedback = { kind: 'ok', text: `Downloaded ${filename}` };
      renderActionBar(preview);
    } catch (err) {
      actionFeedback = { kind: 'err', text: `Download (${normFmt}) failed: ${err.message}` };
      toast?.(`Download failed: ${err.message}`);
      renderActionBar(preview);
    }
  }

  // -------------------------------------------------------------------------
  // Platform Control Plane Loader & Mutations
  // -------------------------------------------------------------------------

  async function loadPlatformInspector({ force = false } = {}) {
    if (platformState.loading && !force) return;
    platformState.loading = true;
    if (centerTab === 'platform') renderPlatformInspector();
    try {
      const [models, skills, rules, routes, tools, protocols, channels] = await Promise.all([
        agentFetchJson('/api/v1/models'),
        agentFetchJson('/api/v1/skills'),
        agentFetchJson('/api/v1/rules'),
        agentFetchJson('/api/v1/routes'),
        agentFetchJson('/api/v1/tools'),
        agentFetchJson('/api/v1/protocols'),
        agentFetchJson('/api/v1/channels'),
      ]);
      if (closed) return;
      platformState.models = models;
      platformState.skills = Array.isArray(skills.skills) ? skills.skills : [];
      platformState.rules = Array.isArray(rules.rules) ? rules.rules : [];
      platformState.routes = Array.isArray(routes.routes) ? routes.routes : [];
      platformState.tools = Array.isArray(tools.tools) ? tools.tools : [];
      platformState.protocols = Array.isArray(protocols.protocols) ? protocols.protocols : [];
      platformState.channels = Array.isArray(channels.channels) ? channels.channels : [];
      platformState.loaded = true;
      syncProfileSelector(models, { preferDefault: !userSelectedProfile });
    } catch (err) {
      platformState.statusNote = { kind: 'err', text: `Failed to load platform control plane: ${err.message}` };
    } finally {
      platformState.loading = false;
      if (!closed && centerTab === 'platform') renderPlatformInspector();
    }
  }

  async function loadInitialWorkspace() {
    try {
      const [healthRes, threadsRes, tasksRes, modelsRes] = await Promise.all([
        agentFetchJson('/health').catch(() => null),
        agentFetchJson('/api/v1/threads?limit=50').catch(() => ({ threads: [] })),
        agentFetchJson('/api/v1/tasks').catch(() => ({ tasks: [] })),
        agentFetchJson('/api/v1/models').catch(() => null),
      ]);
      if (closed) return;

      sidecarHealth = healthRes;
      if (modelsRes) {
        platformState.models = modelsRes;
        syncProfileSelector(modelsRes, { preferDefault: !userSelectedProfile });
      }

      const serverThreads = Array.isArray(threadsRes?.threads) ? threadsRes.threads : [];
      for (const st of serverThreads) {
        ensureThreadState(st.thread_id, {
          title: st.title,
          project_id: st.project_id,
          scene_id: st.scene_id,
          updated_at: st.updated_at,
          message_count: st.message_count,
          isLocalOnly: false,
        });
      }

      // Re-attach SSE streams for any currently running/queued background tasks
      const serverTasks = Array.isArray(tasksRes?.tasks) ? tasksRes.tasks : [];
      for (const tk of serverTasks) {
        const t = ensureThreadState(tk.thread_id, { isLocalOnly: false });
        if (tk.status === 'running' || tk.status === 'queued') {
          t.activeTaskId = tk.task_id;
          t.taskStatus = tk.status;
          attachTaskEventStream(tk.thread_id, tk.task_id);
        } else if (t.taskStatus === 'idle' && tk.status) {
          t.taskStatus = tk.status;
          if (tk.preview_id && !t.selectedPreviewId) t.selectedPreviewId = tk.preview_id;
        }
      }

      if (threads.size === 0) {
        createNewChatThread();
      } else if (!selectedThreadId || !threads.has(selectedThreadId)) {
        const first = Array.from(threads.values()).sort(
          (a, b) => (Date.parse(b.updated_at || '') || 0) - (Date.parse(a.updated_at || '') || 0)
        )[0];
        selectThread(first.thread_id);
      } else {
        renderAll();
      }
    } catch (err) {
      if (!closed) {
        toast?.(`Design Builder AI initialization warning: ${err.message}`);
        if (threads.size === 0) createNewChatThread();
        else renderAll();
      }
    }
  }

  // -------------------------------------------------------------------------
  // Event Listeners (Delegated for Clean Lifecycle)
  // -------------------------------------------------------------------------

  function close() {
    if (closed) return;
    closed = true;
    for (const entry of activeStreams.values()) {
      try {
        entry.controller.abort();
      } catch {
        // ignore
      }
    }
    activeStreams.clear();
    window.removeEventListener('keydown', onKeyDown);
    backdrop.remove();
  }

  function onKeyDown(ev) {
    if (ev.key === 'Escape') {
      close();
    }
  }
  window.addEventListener('keydown', onKeyDown);

  closeBtn.addEventListener('click', close);
  backdrop.addEventListener('click', (ev) => {
    if (ev.target === backdrop) close();
  });

  newChatBtn.addEventListener('click', createNewChatThread);
  refreshThreadsBtn.addEventListener('click', async () => {
    try {
      const res = await agentFetchJson('/api/v1/threads?limit=50');
      for (const st of res.threads || []) {
        ensureThreadState(st.thread_id, {
          title: st.title,
          project_id: st.project_id,
          scene_id: st.scene_id,
          updated_at: st.updated_at,
          message_count: st.message_count,
          isLocalOnly: false,
          preserveExistingTitle: false,
        });
      }
      renderThreadSidebar();
      if (selectedThreadId) await refreshThreadData(selectedThreadId);
    } catch (err) {
      toast?.(`Refresh threads failed: ${err.message}`);
    }
  });

  threadListEl.addEventListener('click', (ev) => {
    const btn = ev.target.closest?.('[data-thread-id]');
    if (!btn) return;
    selectThread(btn.dataset.threadId);
  });

  tabChatBtn.addEventListener('click', () => {
    centerTab = 'chat';
    renderCenterMode();
  });
  tabPlatformBtn.addEventListener('click', () => {
    centerTab = 'platform';
    renderCenterMode();
    if (!platformState.loaded) {
      loadPlatformInspector();
    }
  });

  quickChipsEl.addEventListener('click', (ev) => {
    const btn = ev.target.closest?.('[data-quick-idx]');
    if (!btn) return;
    const item = QUICK_PROMPTS[Number(btn.dataset.quickIdx)];
    if (!item) return;
    promptInputEl.value = item.prompt;
    promptInputEl.focus();
  });

  profileSelEl.addEventListener('change', () => {
    selectedProfile = profileSelEl.value;
    userSelectedProfile = true;
  });

  sendBtn.addEventListener('click', submitPrompt);
  cancelTaskBtn.addEventListener('click', cancelActiveThreadTask);

  promptInputEl.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault();
      submitPrompt();
    }
  });

  // Preview tabs & selector
  previewTabBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      previewTab = btn.dataset.prvTab || 'preview';
      renderPreviewPanel();
    });
  });

  previewSelEl.addEventListener('change', () => {
    const t = getActiveThread();
    if (!t) return;
    t.selectedPreviewId = previewSelEl.value;
    actionFeedback = null;
    renderPreviewPanel();
  });

  // Interactive Faceplate Sandbox mockup interactions (zero live PLC writes)
  previewBodyEl.addEventListener('click', (ev) => {
    const cmdBtn = ev.target.closest?.('[data-fp-sim-cmd]');
    if (!cmdBtn) return;
    const label = cmdBtn.dataset.fpSimCmd || 'Command';
    const tag = cmdBtn.dataset.fpSimTag || '';
    const val = cmdBtn.dataset.fpSimVal || '';
    const needsConfirm = cmdBtn.dataset.fpSimConfirm === '1';
    const msg = `Sandbox simulation only (no live write): ${label} -> ${tag}${val ? ` = ${val}` : ''}${needsConfirm ? ' [Confirmation Required]' : ''}`;
    toast?.(msg);
  });

  previewBodyEl.addEventListener('input', (ev) => {
    const range = ev.target.closest?.('.dai-fp-range');
    if (!range) return;
    const val = Number(range.value);
    const unit = range.dataset.unit || '';
    const valEl = previewBodyEl.querySelector(`#${cssEscape(range.dataset.targetVal || '')}`);
    if (valEl) valEl.textContent = `${val} ${unit}`.trim();

    if (range.dataset.hasScaling === '1') {
      const minV = Number(range.dataset.min || 0);
      const maxV = Number(range.dataset.max || 100);
      const rMin = Number(range.dataset.rawMin || 0);
      const rMax = Number(range.dataset.rawMax || 16384);
      const span = maxV - minV || 1;
      const raw = Math.round(rMin + ((val - minV) / span) * (rMax - rMin));
      const rawEl = previewBodyEl.querySelector(`#${cssEscape(range.dataset.targetRaw || '')}`);
      if (rawEl) rawEl.textContent = `Raw ${rMin}..${rMax} -> ${raw}`;
    }
  });

  // Right Column Action Bar delegation
  actionBarEl.addEventListener('change', (ev) => {
    if (ev.target?.id === 'daiApplyModeSel') {
      applyMode = ev.target.value;
    }
  });

  actionBarEl.addEventListener('click', (ev) => {
    const target = ev.target.closest?.('button');
    if (!target || target.disabled) return;
    if (target.id === 'daiApplySceneBtn') {
      applyCurrentPreview();
    } else if (target.id === 'daiSaveLibraryBtn') {
      saveCurrentPreviewToLibrary();
    } else if (target.id === 'daiSaveTemplateBtn') {
      saveCurrentPreviewToTemplate();
    } else if (target.dataset.dlFmt) {
      downloadCurrentPreview(target.dataset.dlFmt);
    }
  });

  // Platform Inspector delegation
  platformScrollEl.addEventListener('click', async (ev) => {
    const btn = ev.target.closest?.('button');
    if (!btn || btn.disabled) return;

    if (btn.id === 'daiRefreshPlatformBtn') {
      platformState.statusNote = null;
      await loadPlatformInspector({ force: true });
      return;
    }

    if (btn.id === 'daiProbeHealthBtn') {
      platformState.probingHealth = true;
      renderPlatformInspector();
      try {
        platformState.modelsHealth = await agentFetchJson('/api/v1/models/health');
        platformState.statusNote = {
          kind: 'ok',
          text: `Health probe complete (${platformState.modelsHealth.status || 'ok'}). Ready: ${(platformState.modelsHealth.ready_providers || []).join(', ') || 'none'}.`,
        };
      } catch (err) {
        platformState.statusNote = { kind: 'err', text: `Health probe failed: ${err.message}` };
      } finally {
        platformState.probingHealth = false;
        if (!closed && centerTab === 'platform') renderPlatformInspector();
      }
      return;
    }

    if (btn.id === 'daiSaveProfileBtn') {
      const sel = platformScrollEl.querySelector('#daiDefaultProfileSel');
      const prof = sel?.value;
      if (!prof) return;
      try {
        const res = await agentFetchJson('/api/v1/models/config', {
          method: 'POST',
          body: { default_profile: prof },
        });
        platformState.models = res;
        userSelectedProfile = false;
        syncProfileSelector(res, { preferDefault: true });
        platformState.statusNote = { kind: 'ok', text: `Default model profile updated to "${prof}".` };
      } catch (err) {
        platformState.statusNote = { kind: 'err', text: `Update profile failed: ${err.message}` };
      }
      if (!closed && centerTab === 'platform') renderPlatformInspector();
      return;
    }

    if (btn.id === 'daiSaveOllamaBtn') {
      const urlEl = platformScrollEl.querySelector('#daiOllamaUrlInput');
      const modelEl = platformScrollEl.querySelector('#daiOllamaModelInput');
      const apiBase = urlEl?.value?.trim();
      const defaultModel = modelEl?.value?.trim();
      try {
        const patch = {};
        if (apiBase) patch.api_base = apiBase;
        if (defaultModel) patch.default_model = defaultModel;
        const res = await agentFetchJson('/api/v1/models/config', {
          method: 'POST',
          body: { provider_id: 'ollama_local', patch },
        });
        platformState.models = res;
        platformState.statusNote = { kind: 'ok', text: `Updated Ollama LAN config (${apiBase || ''} · ${defaultModel || ''}).` };
      } catch (err) {
        platformState.statusNote = { kind: 'err', text: `Ollama config update failed: ${err.message}` };
      }
      if (!closed && centerTab === 'platform') renderPlatformInspector();
      return;
    }

    if (btn.dataset.secretSave) {
      const pid = btn.dataset.secretSave;
      const inp = platformScrollEl.querySelector(`[data-secret-input="${cssEscape(pid)}"]`);
      const keyVal = inp?.value?.trim() || '';
      if (!keyVal) {
        platformState.statusNote = { kind: 'err', text: `Enter an API key for ${pid} first, or click Clear.` };
        renderPlatformInspector();
        return;
      }
      try {
        await agentFetchJson('/api/v1/models/secrets', {
          method: 'POST',
          body: { provider_id: pid, api_key: keyVal },
        });
        if (inp) inp.value = '';
        platformState.models = await agentFetchJson('/api/v1/models');
        platformState.statusNote = { kind: 'ok', text: `Stored ${pid} API key in server process RAM only.` };
      } catch (err) {
        platformState.statusNote = { kind: 'err', text: `Set secret failed (${pid}): ${err.message}` };
      }
      if (!closed && centerTab === 'platform') renderPlatformInspector();
      return;
    }

    if (btn.dataset.secretClear) {
      const pid = btn.dataset.secretClear;
      try {
        await agentFetchJson('/api/v1/models/secrets', {
          method: 'POST',
          body: { provider_id: pid, api_key: '' },
        });
        platformState.models = await agentFetchJson('/api/v1/models');
        platformState.statusNote = { kind: 'ok', text: `Cleared runtime RAM secret for ${pid}.` };
      } catch (err) {
        platformState.statusNote = { kind: 'err', text: `Clear secret failed (${pid}): ${err.message}` };
      }
      if (!closed && centerTab === 'platform') renderPlatformInspector();
      return;
    }

    if (btn.id === 'daiReloadSkillsBtn') {
      try {
        const res = await agentFetchJson('/api/v1/skills/reload', { method: 'POST', body: {} });
        platformState.skills = Array.isArray(res.skills) ? res.skills : [];
        platformState.statusNote = { kind: 'ok', text: `Hot-reloaded ${platformState.skills.length} skill(s).` };
      } catch (err) {
        platformState.statusNote = { kind: 'err', text: `Skills reload failed: ${err.message}` };
      }
      if (!closed && centerTab === 'platform') renderPlatformInspector();
      return;
    }

    if (btn.id === 'daiReloadRulesBtn') {
      try {
        const res = await agentFetchJson('/api/v1/rules/reload', { method: 'POST', body: {} });
        platformState.rules = Array.isArray(res.rules) ? res.rules : [];
        platformState.statusNote = { kind: 'ok', text: `Hot-reloaded ${platformState.rules.length} rule(s).` };
      } catch (err) {
        platformState.statusNote = { kind: 'err', text: `Rules reload failed: ${err.message}` };
      }
      if (!closed && centerTab === 'platform') renderPlatformInspector();
    }
  });

  document.body.appendChild(backdrop);
  renderAll();
  loadInitialWorkspace();

  return { close };
}
