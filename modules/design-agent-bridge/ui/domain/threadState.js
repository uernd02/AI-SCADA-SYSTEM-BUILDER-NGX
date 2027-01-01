// Pure Domain Layer — Design Builder AI Thread, Activity & Sanitization Helpers.
// STRICT CLEAN-ARCHITECTURE INVARIANT:
//   - ZERO DOM references (no window, no document, no HTMLElement).
//   - ZERO network / fetch / storage I/O.
//   - 100% deterministic, testable in pure Node.js and browsers alike.

export const DEFAULT_THREAD_TITLE = 'New Conversation';

export const QUICK_PROMPTS = Object.freeze([
  {
    id: 'v20-vfd',
    tag: 'Drive & Faceplate',
    label: 'Siemens V20 VFD + Run/Stop/Reset/Hz Faceplate',
    prompt:
      'Build a Siemens SINAMICS V20 VFD drive station with an IEC 62443 write-guarded Run/Stop/Reset/Hz Speed Setpoint faceplate (0..50 Hz scaled to 0..16384), telemetry KPIs, and proposed Modbus register mappings.',
  },
  {
    id: 'robot-cell-3d',
    tag: '3D Robotics GLB',
    label: '6-DOF Robotic Palletizing Cell (3D GLB)',
    prompt:
      'Design a 6-DOF industrial robotic palletizing workcell with articulated 3D GLB model (JOINT_* / PART_* / PORT_* nodes), conveyor infeed, safety interlock status, and ISA-101 HMI overview.',
  },
  {
    id: 'pump-tank-twin',
    tag: 'ISA-101 Digital Twin',
    label: 'Pump & Tank ISA-101 Digital Twin',
    prompt:
      'Create a Pump & Tank ISA-101 High-Performance SCADA Digital Twin with level transmitter, feed pump, control valve, 2D+3D layout, pipe routing, and live tag bindings.',
  },
  {
    id: 'isa101-svg',
    tag: 'Custom 2D SVG',
    label: 'Custom ISA-101 SVG Industrial Symbol',
    prompt:
      'Craft a custom ISA-101 sanitized 2D SVG industrial heat exchanger symbol with semantic part-* animation hooks and inlet/outlet/signal data-port anchors.',
  },
]);

export const BREAKDOWN_META = Object.freeze([
  { key: 'structural', label: 'Structural Integrity', max: 25 },
  { key: 'spatial', label: 'Spatial Hygiene (2D/3D)', max: 25 },
  { key: 'safety_and_faceplate', label: 'Safety & Faceplate Guards', max: 25 },
  { key: 'assets', label: 'Asset Quality (SVG/GLB/PNG)', max: 15 },
  { key: 'completeness', label: 'Completeness & Richness', max: 10 },
]);

export const CLOUD_SECRET_PROVIDERS = Object.freeze([
  { id: 'gemini', label: 'Google Gemini', placeholder: 'AIza... (RAM only)' },
  { id: 'openai', label: 'OpenAI', placeholder: 'sk-... (RAM only)' },
  { id: 'groq_free', label: 'Groq Cloud', placeholder: 'gsk_... (RAM only)' },
  { id: 'openrouter', label: 'OpenRouter', placeholder: 'sk-or-... (RAM only)' },
  { id: 'deepseek', label: 'DeepSeek', placeholder: 'sk-... (RAM only)' },
]);

const BASE64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const DEFAULT_THREAD_TITLES = Object.freeze(
  new Set([
    '',
    'new conversation',
    'new chat',
    'new design chat',
    'new design thread',
    'untitled',
    'untitled chat',
  ])
);

const TITLE_SECRET_PATTERNS = Object.freeze([
  /sk-[A-Za-z0-9_-]{12,}/g,
  /AIza[A-Za-z0-9_-]{12,}/g,
  /gsk_[A-Za-z0-9_-]{12,}/g,
  /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
]);

function redactTitleSecrets(text) {
  let out = String(text ?? '');
  for (const re of TITLE_SECRET_PATTERNS) {
    out = out.replace(re, '[REDACTED]');
  }
  return out;
}

// ---------------------------------------------------------------------------
// Strict XSS & Base64 Hygiene (Pure)
// ---------------------------------------------------------------------------

/**
 * Strictly escape dynamic text for safe HTML interpolation.
 * @param {unknown} str
 * @returns {string}
 */
export function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Strip every character outside the strict RFC 4648 base64 alphabet so base64
 * payloads cannot break out of `data:` URI attributes.
 * @param {unknown} b64
 * @returns {string}
 */
export function sanitizeBase64(b64) {
  return String(b64 ?? '').replace(/[^A-Za-z0-9+/=]/g, '');
}

/**
 * Pure UTF-8 string to base64 encoder (environment-independent, zero DOM).
 * @param {unknown} text
 * @returns {string}
 */
export function utf8ToBase64(text) {
  const bytes = new TextEncoder().encode(String(text ?? ''));
  let out = '';
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < len;
    const has2 = i + 2 < len;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;

    out += BASE64_ALPHABET[(triple >> 18) & 0x3f];
    out += BASE64_ALPHABET[(triple >> 12) & 0x3f];
    out += has1 ? BASE64_ALPHABET[(triple >> 6) & 0x3f] : '=';
    out += has2 ? BASE64_ALPHABET[triple & 0x3f] : '=';
  }
  return out;
}

/**
 * Convert a PNG or SVG asset descriptor into a sandboxed `data:` `<img src>` URI.
 * Never returns raw SVG markup.
 * @param {Record<string, any> | null | undefined} asset
 * @returns {string}
 */
export function assetToSafeImgSrc(asset) {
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

// ---------------------------------------------------------------------------
// Thread Sorting, Auto-Titling & Background Activity Rollups (Pure)
// ---------------------------------------------------------------------------

function toEpochMs(iso) {
  if (typeof iso === 'number' && Number.isFinite(iso)) return iso;
  const parsed = Date.parse(String(iso || ''));
  return Number.isFinite(parsed) ? parsed : 0;
}

function isThreadPinned(thread) {
  return Boolean(thread && (thread.is_pinned === true || thread.is_pinned === 1 || thread.isPinned === true));
}

/**
 * Sort conversation threads with pinned threads first, then most recently updated first.
 * Does not mutate the input collection.
 * @param {Iterable<Record<string, any>> | null | undefined} threads
 * @returns {Array<Record<string, any>>}
 */
export function sortThreadsPinnedFirst(threads) {
  if (!threads) return [];
  const list = Array.isArray(threads) ? threads.slice() : Array.from(threads);
  return list.sort((a, b) => {
    const pinA = isThreadPinned(a) ? 1 : 0;
    const pinB = isThreadPinned(b) ? 1 : 0;
    if (pinA !== pinB) return pinB - pinA;

    const tsA = toEpochMs(a?.updated_at ?? a?.updatedAt);
    const tsB = toEpochMs(b?.updated_at ?? b?.updatedAt);
    if (tsA !== tsB) return tsB - tsA;

    const idA = String(a?.thread_id ?? a?.id ?? '');
    const idB = String(b?.thread_id ?? b?.id ?? '');
    return idA.localeCompare(idB);
  });
}

/**
 * Partition threads into pinned and recent lists, each sorted newest-first.
 * @param {Iterable<Record<string, any>> | null | undefined} threads
 * @returns {{ pinned: Array<Record<string, any>>, recent: Array<Record<string, any>> }}
 */
export function partitionThreads(threads) {
  const sorted = sortThreadsPinnedFirst(threads);
  const pinned = [];
  const recent = [];
  for (const t of sorted) {
    if (isThreadPinned(t)) pinned.push(t);
    else recent.push(t);
  }
  return { pinned, recent };
}

/**
 * Derive a clean, concise sidebar title from an engineering prompt.
 * @param {unknown} prompt
 * @param {number} [maxLength=68]
 * @returns {string}
 */
export function deriveAutoTitle(prompt, maxLength = 68) {
  const limit = Math.max(12, Number(maxLength) || 68);
  const raw = redactTitleSecrets(String(prompt ?? '').trim());
  if (!raw) return DEFAULT_THREAD_TITLE;

  const firstLine = raw
    .split(/\r?\n/)
    .map((line) => line.replace(/^[\s\-*•#>]+/, '').trim())
    .find((line) => line.length > 0);

  if (!firstLine) return DEFAULT_THREAD_TITLE;

  const normalized = firstLine.replace(/\s+/g, ' ').replace(/^["'`]+|["'`]+$/g, '').trim();
  if (!normalized) return DEFAULT_THREAD_TITLE;
  if (normalized.length <= limit) return normalized;

  const slice = normalized.slice(0, limit - 1);
  const lastSpace = slice.lastIndexOf(' ');
  const cut = lastSpace >= Math.floor(limit * 0.55) ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[,;:\-–—]+$/, '').trim()}…`;
}

/**
 * Summarize live background task activity across all threads and active streams.
 * Designed to feed non-blocking indicators (e.g. WinCC left rail pulsing badge).
 *
 * @param {Map<string, any> | Record<string, any> | Array<any> | null | undefined} threadsById
 * @param {Map<string, any> | Set<any> | Array<any> | Record<string, any> | null | undefined} activeTasks
 * @returns {{ runningCount: number, readyCount: number, hasRunning: boolean, hasReady: boolean }}
 */
export function summarizeBackgroundActivity(threadsById, activeTasks) {
  const runningKeys = new Set();
  const readyThreadIds = new Set();

  let threadList = [];
  if (threadsById instanceof Map) {
    threadList = Array.from(threadsById.values());
  } else if (Array.isArray(threadsById)) {
    threadList = threadsById;
  } else if (threadsById && typeof threadsById === 'object') {
    threadList = Object.values(threadsById);
  }

  for (const t of threadList) {
    if (!t || typeof t !== 'object') continue;
    const tid = String(t.thread_id || t.id || '');
    const status = String(t.taskStatus ?? t.status ?? 'idle').toLowerCase();
    if (status === 'running' || status === 'queued') {
      runningKeys.add(tid || String(t.activeTaskId || `running_${runningKeys.size}`));
    } else if (status === 'preview_ready' || status === 'completed') {
      if (tid) readyThreadIds.add(tid);
      else readyThreadIds.add(`ready_${readyThreadIds.size}`);
    }
  }

  let taskEntries = [];
  if (activeTasks instanceof Map) {
    taskEntries = Array.from(activeTasks.entries()).map(([k, v]) => ({ key: k, val: v }));
  } else if (activeTasks instanceof Set) {
    taskEntries = Array.from(activeTasks).map((v, idx) => ({ key: String(idx), val: v }));
  } else if (Array.isArray(activeTasks)) {
    taskEntries = activeTasks.map((v, idx) => ({ key: String(idx), val: v }));
  } else if (activeTasks && typeof activeTasks === 'object') {
    taskEntries = Object.entries(activeTasks).map(([k, v]) => ({ key: k, val: v }));
  }

  for (const { key, val } of taskEntries) {
    if (!val) continue;
    if (typeof val === 'string') {
      runningKeys.add(val);
      continue;
    }
    const status = String(val.status ?? 'running').toLowerCase();
    if (status === 'cancelled' || status === 'failed' || status === 'completed' || status === 'preview_ready') {
      continue;
    }
    const threadId = String(val.threadId ?? val.thread_id ?? '');
    const taskId = String(val.taskId ?? val.task_id ?? key ?? '');
    if (threadId) {
      runningKeys.add(threadId);
      readyThreadIds.delete(threadId);
    } else if (taskId) {
      runningKeys.add(taskId);
    }
  }

  const runningCount = runningKeys.size;
  const readyCount = readyThreadIds.size;
  return {
    runningCount,
    readyCount,
    hasRunning: runningCount > 0,
    hasReady: readyCount > 0,
  };
}

// ---------------------------------------------------------------------------
// Blueprint, Status & Formatting Utilities (Pure)
// ---------------------------------------------------------------------------

/**
 * Collect both top-level and node-attached faceplates from a staged blueprint,
 * deduplicating by (nodeId, title).
 * @param {Record<string, any> | null | undefined} blueprint
 * @returns {Array<Record<string, any>>}
 */
export function collectAllFaceplates(blueprint) {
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
        const dup = list.some(
          (x) => x.nodeId && x.nodeId === n.faceplate.nodeId && x.title === n.faceplate.title
        );
        if (!dup) list.push(n.faceplate);
      }
    }
  }
  return list;
}

/**
 * Normalize a task status into badge metadata.
 * @param {unknown} status
 * @returns {{ cls: string, label: string, pulsing: boolean }}
 */
export function getStatusMeta(status) {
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

/**
 * Check whether a thread title is still a placeholder default (case-insensitive, aligned with backend).
 * @param {unknown} title
 * @returns {boolean}
 */
export function isDefaultThreadTitle(title) {
  return DEFAULT_THREAD_TITLES.has(String(title ?? '').trim().toLowerCase());
}

export function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatTimeShort(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export function clampNum(val, min, max) {
  const n = Number(val);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

export function parseFilenameFromDisposition(headerVal, fallbackName) {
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

export function makeClientThreadId() {
  const rand = Math.random().toString(36).slice(2, 8);
  return `thr_${Date.now().toString(36)}${rand}`;
}
