// Enterprise 2D/3D Component Library Workbench UI
// Exports renderModule(pane, ctx) and unmountModule(pane).
// Strictly scoped (.cl-*), zero external dependencies, honors Dark Graphite & Daylight Slate themes.

import { createPreview3D } from './preview3d.js';

const STYLE_LINK_ID = 'cl-component-library-styles-link';
const API_BASE = '/api/component-library';
const mountedControllers = new WeakMap();

const MAX_GLB_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MiB max GLB
const MAX_SVG_UPLOAD_BYTES = 2 * 1024 * 1024;  // 2 MiB max SVG / thumbnail
const ULTRA_LIGHT_GLB_BYTES = 220 * 1024;      // <= 220 KB -> ULTRA-LIGHT (150-200 KB budget)
const WARN_GLB_BYTES = 500 * 1024;             // > 500 KB -> amber warning

const ALLOWED_SVG_TAGS = Object.freeze(new Set([
  'svg',
  'g',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'text',
  'tspan',
  'defs',
  'lineargradient',
  'radialgradient',
  'stop',
  'clippath',
  'mask',
  'title',
  'desc',
  'symbol',
]));

const ISA_ROLES = [
  'pump',
  'vessel',
  'valve',
  'drive',
  'motor',
  'breaker',
  'transformer',
  'inverter',
  'chiller',
  'sensor',
  'meter',
  'compressor',
  'fan',
  'generic',
];

function ensureStylesheetLoaded() {
  if (typeof document === 'undefined' || document.getElementById(STYLE_LINK_ID)) return;
  const link = document.createElement('link');
  link.id = STYLE_LINK_ID;
  link.rel = 'stylesheet';
  link.href = '/modules/component-library/ui/styles.css';
  document.head.appendChild(link);
}

function escHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function fmtFiniteInt(value) {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  return Number.isFinite(n) ? escHtml(Math.round(n).toLocaleString()) : '—';
}

function clampFiniteInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function formatKbExact(bytes) {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return '0 KB';
  if (n < 1024) return `${Math.round(n)} B`;
  const kb = n / 1024;
  return kb >= 100 ? `${Math.round(kb)} KB` : `${kb.toFixed(1)} KB`;
}

function getGlbBudgetIndicator(byteLength) {
  const bytes = Number(byteLength || 0);
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return { label: 'NO GLB', shortLabel: 'NO GLB', cls: '', hint: 'No 3D GLB file uploaded' };
  }
  if (bytes <= ULTRA_LIGHT_GLB_BYTES) {
    return {
      label: '150–200 KB ULTRA-LIGHT',
      shortLabel: 'ULTRA-LIGHT',
      cls: 'ok',
      hint: `Meets ultra-light industrial 3D budget (${formatKbExact(bytes)} <= 220 KB).`,
    };
  }
  if (bytes <= WARN_GLB_BYTES) {
    return {
      label: 'LIGHTWEIGHT GLB',
      shortLabel: 'LIGHT',
      cls: 'cyan',
      hint: `Standard lightweight GLB (${formatKbExact(bytes)} <= 500 KB).`,
    };
  }
  if (bytes <= 5 * 1024 * 1024) {
    return {
      label: 'ABOVE 500 KB TARGET',
      shortLabel: 'WARN >500 KB',
      cls: 'warn',
      hint: `Exceeds 500 KB industrial GLB budget (${formatBytes(bytes)}). Consider mesh simplification.`,
    };
  }
  return {
    label: 'HEAVY GLB (>5 MB)',
    shortLabel: 'HEAVY',
    cls: 'crit',
    hint: `Large 3D asset (${formatBytes(bytes)}) may reduce multi-plant WebGL frame rate.`,
  };
}

function validateUploadFileSize(file, kind) {
  if (!file) return { ok: false, error: 'No file selected.' };
  const is3d = String(kind || '').toLowerCase() === '3d';
  const maxBytes = is3d ? MAX_GLB_UPLOAD_BYTES : MAX_SVG_UPLOAD_BYTES;
  const maxLabel = is3d ? '25 MiB' : '2 MiB';
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return { ok: false, error: 'Selected file is empty.' };
  }
  if (file.size > maxBytes) {
    return {
      ok: false,
      error: `${is3d ? '3D GLB' : '2D SVG/Thumb'} file "${file.name}" (${formatBytes(file.size)}) exceeds the ${maxLabel} upload limit.`,
    };
  }
  return { ok: true };
}

/**
 * Strict client-side SVG allowlist DOM tree sanitizer.
 * Allows only safe geometric SVG tags, strips all event handlers (on*),
 * non-local href/*:href references, and dangerous URI/CSS expressions.
 */
function sanitizeSvgTree(svgRoot) {
  if (!svgRoot || svgRoot.nodeType !== 1) return null;

  const isSafeLocalRef = (val) => /^#[a-zA-Z0-9_.:-]+$/.test(String(val || '').trim());
  const LOCAL_URL_PRESENTATION_ATTRS = new Set([
    'fill',
    'stroke',
    'clip-path',
    'mask',
    'filter',
    'marker-start',
    'marker-mid',
    'marker-end',
  ]);
  const hasDangerousValue = (val, attrName = '') => {
    const raw = String(val || '');
    // Reject CSS comments (/*...*/) and CSS backslash escapes (\) unconditionally
    if (raw.includes('\\') || /\/\*[\s\S]*?\*\//.test(raw) || raw.includes('/*')) {
      return true;
    }
    const normalized = raw
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/[\u0000-\u0020]+/g, '')
      .toLowerCase();
    if (
      normalized.includes('javascript:') ||
      normalized.includes('vbscript:') ||
      normalized.includes('data:text/html') ||
      normalized.includes('data:image/svg+xml') ||
      normalized.includes('expression(') ||
      normalized.includes('@import') ||
      normalized.includes('behavior:') ||
      normalized.includes('-moz-binding')
    ) {
      return true;
    }
    // Block url( unconditionally in style / non-presentation attributes, and block any non-local or malformed url(
    if (normalized.includes('url(')) {
      const lowerAttr = String(attrName || '').trim().toLowerCase();
      if (!lowerAttr || lowerAttr === 'style' || !LOCAL_URL_PRESENTATION_ATTRS.has(lowerAttr)) {
        return true;
      }
      const urlRe = /url\s*\(\s*(['"]?)([^)'"]+)\1\s*\)/gi;
      let m;
      let matchedCount = 0;
      while ((m = urlRe.exec(raw)) !== null) {
        matchedCount++;
        if (!isSafeLocalRef(m[2])) return true;
      }
      const totalUrlTokens = (raw.match(/url\s*\(/gi) || []).length;
      if (matchedCount === 0 || matchedCount !== totalUrlTokens) {
        return true;
      }
    }
    return false;
  };

  const walk = (node) => {
    const children = Array.from(node.childNodes || []);
    for (const child of children) {
      if (child.nodeType === 1) {
        const tag = String(child.localName || child.nodeName || '').toLowerCase();
        if (!ALLOWED_SVG_TAGS.has(tag)) {
          child.remove();
          continue;
        }
        const attrs = Array.from(child.attributes || []);
        for (const attr of attrs) {
          const name = String(attr.name || '').trim();
          const lowerName = name.toLowerCase();
          const localAttr = String(attr.localName || lowerName).toLowerCase();
          if (/^on/i.test(lowerName) || /^on/i.test(localAttr)) {
            child.removeAttribute(name);
            continue;
          }
          if (localAttr === 'href' || /(^|:)href$/i.test(lowerName)) {
            if (!isSafeLocalRef(attr.value)) {
              child.removeAttribute(name);
              continue;
            }
          }
          if (hasDangerousValue(attr.value, lowerName)) {
            child.removeAttribute(name);
          }
        }
        walk(child);
      } else if (child.nodeType === 7 || child.nodeType === 8) {
        // Strip processing instructions and comments
        child.remove();
      }
    }
  };

  // Sanitize root <svg> attributes too
  for (const attr of Array.from(svgRoot.attributes || [])) {
    const name = String(attr.name || '').trim();
    const lowerName = name.toLowerCase();
    const localAttr = String(attr.localName || lowerName).toLowerCase();
    if (/^on/i.test(lowerName) || /^on/i.test(localAttr) || localAttr === 'href' || /(^|:)href$/i.test(lowerName) || hasDangerousValue(attr.value, lowerName)) {
      svgRoot.removeAttribute(name);
    }
  }
  walk(svgRoot);
  return svgRoot;
}

function formatViewModeLabel(mode) {
  const m = String(mode || 'split').trim().toLowerCase();
  if (m === '2d') return '2D';
  if (m === '3d') return '3D';
  return '2D+3D Split';
}

function getViewModeBadgeClass(mode) {
  const m = String(mode || 'split').trim().toLowerCase();
  if (m === '2d') return 'cyan';
  if (m === '3d') return 'violet';
  return 'ok';
}

function formatDimensionMeters(component) {
  const w = Number(component?.defaultWidth || 120);
  const h = Number(component?.defaultHeight || 120);
  const d = Number(component?.defaultDepth || 120);
  // Starter components store cm/px scale (e.g. 140x120x100 -> 1.40 x 1.20 x 1.00 m); meter values <= 25 stay as-is.
  const toM = (v) => (v > 25 ? (v / 100).toFixed(2) : v.toFixed(2));
  return `${toM(w)} × ${toM(h)} × ${toM(d)} m`;
}

function shortSha(sha) {
  if (!sha || typeof sha !== 'string') return '—';
  return `${sha.slice(0, 12)}…${sha.slice(-6)}`;
}

function slugify(text) {
  return String(text || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 96);
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode.apply(null, slice);
  }
  return btoa(binary);
}

function get3dMetrics(component) {
  const m = component?.metadata?.asset3dMetrics;
  if (m && typeof m === 'object') return m;
  if (!component?.has3d) return null;
  const byteLength = Number(component?.assets?.['3d']?.bytes || 0);
  let performanceTier = 'LIGHT';
  if (byteLength > 5 * 1024 * 1024) performanceTier = 'HEAVY';
  else if (byteLength > 1.5 * 1024 * 1024) performanceTier = 'MEDIUM';
  return {
    byteLength,
    meshCount: null,
    nodeCount: null,
    primitiveCount: null,
    materialCount: null,
    triangleEstimate: null,
    performanceTier,
  };
}

function getTierBadgeClass(tier) {
  const t = String(tier || '').toUpperCase();
  if (t === 'HEAVY') return 'crit';
  if (t === 'MEDIUM') return 'warn';
  return 'ok';
}

const V6_FAMILY_ORDER = [
  'meter', 'valve', 'transmitter', 'cabinet', 'filter', 'pump', 'tank', 'switchgear',
  'crane', 'hoist', 'drive', 'conveyor', 'camera', 'robot', 'transformer', 'feeder',
  'mill', 'separator', 'fan', 'filler', 'mixer', 'heater', 'boiler', 'roller',
  'dryer', 'ahu', 'room', 'chiller', 'generator', 'battery', 'inverter', 'solar', 'compressor',
];
const V6_FAMILY_RANK = new Map(V6_FAMILY_ORDER.map((k, i) => [k, i]));

function sortComponentsV2Order(list) {
  return [...list].sort((a, b) => {
    const av6 = a?.metadata?.v6;
    const bv6 = b?.metadata?.v6;
    if (av6 && bv6) {
      const ra = V6_FAMILY_RANK.has(av6.kind) ? V6_FAMILY_RANK.get(av6.kind) : 999;
      const rb = V6_FAMILY_RANK.has(bv6.kind) ? V6_FAMILY_RANK.get(bv6.kind) : 999;
      if (ra !== rb) return ra - rb;
      return (Number(av6.variant) || 0) - (Number(bv6.variant) || 0);
    }
    if (av6 && !bv6) return -1;
    if (!av6 && bv6) return 1;
    return String(a?.name || '').localeCompare(String(b?.name || ''));
  });
}

function hasProcedural3d(component) {
  return Boolean(component?.metadata?.v6 || String(component?.slug || component?.id || '').startsWith('v6-'));
}

function hasAny3d(component) {
  return Boolean(component?.has3d || hasProcedural3d(component));
}

function getTwinPairingInfo(component) {
  if (component?.has2d && component?.has3d) {
    return { label: '2D SVG + 3D GLB', cls: 'ok' };
  }
  if (component?.has2d && hasProcedural3d(component)) {
    return { label: '2D + 3D', cls: 'ok' };
  }
  if (component?.has2d) {
    return { label: '2D SVG Only', cls: 'cyan' };
  }
  if (hasAny3d(component)) {
    return { label: '3D Model Only', cls: 'warn' };
  }
  return { label: 'Metadata Only', cls: '' };
}

function computeAiReadiness(component) {
  const keywords = Array.isArray(component?.keywords) ? component.keywords.filter(Boolean) : [];
  const isaRole = String(component?.isaRole || '').trim().toLowerCase();
  const ports = Array.isArray(component?.ports) ? component.ports : [];
  const contracts = Array.isArray(component?.tagContracts) ? component.tagContracts : [];
  const twinPaired = Boolean(component?.has2d && hasAny3d(component));

  const checks = [
    {
      key: 'keywords',
      label: 'Search Keywords',
      passed: keywords.length >= 2,
      detail: keywords.length >= 2 ? `${keywords.length} keywords indexed` : 'Add at least 2 domain keywords for FTS5 AI search.',
    },
    {
      key: 'isaRole',
      label: 'ISA-101 Role',
      passed: Boolean(isaRole) && isaRole !== 'generic',
      detail: Boolean(isaRole) && isaRole !== 'generic' ? `Role: ${isaRole}` : 'Assign a specific ISA-101 role (e.g. pump, vessel, valve).',
    },
    {
      key: 'ports',
      label: 'Connection Ports',
      passed: ports.length >= 1,
      detail: ports.length >= 1 ? `${ports.length} port(s) defined` : 'Define or auto-extract at least 1 process/electrical port.',
    },
    {
      key: 'contracts',
      label: 'UDT Tag Contracts',
      passed: contracts.length >= 1,
      detail: contracts.length >= 1 ? `${contracts.length} UDT contract(s)` : 'Add UDT tag contracts so AI can auto-bind PLC tags.',
    },
    {
      key: 'twin',
      label: '2D + 3D Twin Pairing',
      passed: twinPaired,
      detail: twinPaired
        ? 'Paired 2D SVG + 3D GLB digital twin'
        : component?.has2d
          ? 'Upload a 3D (.glb) model to complete 2D+3D twin pairing.'
          : component?.has3d
            ? 'Upload a 2D (.svg) symbol to complete 2D+3D twin pairing.'
            : 'Upload both 2D (.svg) and 3D (.glb) assets for full digital twin pairing.',
    },
  ];

  const passedCount = checks.filter((c) => c.passed).length;
  const score = Math.round((passedCount / checks.length) * 100);
  const tier = score >= 80 ? 'high' : score >= 50 ? 'mid' : 'low';
  return { score, tier, checks };
}

/**
 * Lightweight client-side GLB binary preview inspector for the Import Modal
 * so engineers immediately see PART_* / PORT_* nodes & 3D budget tier before uploading.
 */
function inspectGlbClientSide(arrayBuffer) {
  try {
    if (!arrayBuffer || arrayBuffer.byteLength < 20) {
      return { error: 'File is too small to be a valid glTF 2.0 binary (.glb).' };
    }
    const dv = new DataView(arrayBuffer);
    const magic = dv.getUint32(0, true);
    const version = dv.getUint32(4, true);
    if (magic !== 0x46546c67 || version !== 2) {
      return { error: 'Invalid GLB header (expected glTF 2.0 binary).' };
    }
    const jsonLen = dv.getUint32(12, true);
    const jsonType = dv.getUint32(16, true);
    if (jsonType !== 0x4e4f534a || 20 + jsonLen > arrayBuffer.byteLength) {
      return { error: 'Malformed GLB JSON chunk.' };
    }
    const jsonText = new TextDecoder('utf-8')
      .decode(new Uint8Array(arrayBuffer, 20, jsonLen))
      .replace(/\0+$/g, '')
      .trim();
    const gltf = JSON.parse(jsonText);
    const nodes = Array.isArray(gltf.nodes) ? gltf.nodes : [];
    const meshes = Array.isArray(gltf.meshes) ? gltf.meshes : [];
    const accessors = Array.isArray(gltf.accessors) ? gltf.accessors : [];

    let triangleEstimate = 0;
    for (const mesh of meshes) {
      for (const prim of Array.isArray(mesh?.primitives) ? mesh.primitives : []) {
        const mode = prim?.mode === undefined ? 4 : Number(prim.mode);
        let count = 0;
        if (Number.isInteger(prim?.indices) && accessors[prim.indices]) {
          count = Number(accessors[prim.indices].count) || 0;
        } else if (Number.isInteger(prim?.attributes?.POSITION) && accessors[prim.attributes.POSITION]) {
          count = Number(accessors[prim.attributes.POSITION].count) || 0;
        }
        if (count > 0) {
          if (mode === 4) triangleEstimate += Math.floor(count / 3);
          else if (mode === 5 || mode === 6) triangleEstimate += Math.max(0, count - 2);
        }
      }
    }

    const parts = [];
    const ports = [];
    for (const node of nodes) {
      const name = String(node?.name || '').trim();
      if (!name) continue;
      if (/^port[_-]/i.test(name)) ports.push(name);
      else if (/^part[_-]/i.test(name)) parts.push(name);
    }

    let performanceTier = 'LIGHT';
    if (arrayBuffer.byteLength > 5 * 1024 * 1024 || triangleEstimate > 50000 || meshes.length > 60) {
      performanceTier = 'HEAVY';
    } else if (arrayBuffer.byteLength > 1.5 * 1024 * 1024 || triangleEstimate > 12000 || meshes.length > 20) {
      performanceTier = 'MEDIUM';
    }

    return {
      ok: true,
      byteLength: arrayBuffer.byteLength,
      nodeCount: nodes.length,
      meshCount: meshes.length,
      triangleEstimate,
      performanceTier,
      parts,
      ports,
    };
  } catch {
    return { error: 'Unable to parse GLB metadata.' };
  }
}

function inspectSvgClientSide(svgText) {
  const parts = [];
  const ports = [];
  const idRe = /\bid\s*=\s*["'](part[-_][^"']+)["']/gi;
  let m;
  while ((m = idRe.exec(svgText)) !== null) {
    if (!parts.includes(m[1])) parts.push(m[1]);
  }
  const portRe = /\bdata-port\s*=\s*["']([^"']+)["']/gi;
  while ((m = portRe.exec(svgText)) !== null) {
    if (!ports.includes(m[1])) ports.push(m[1]);
  }
  return { parts, ports };
}

function summarizeUsage(usage) {
  const refs = Array.isArray(usage?.references) ? usage.references : [];
  const sceneSet = new Set();
  for (const ref of refs) {
    const sceneKey =
      ref?.sceneId ||
      ref?.screenId ||
      ref?.sceneName ||
      ref?.projectId ||
      'default-scene';
    sceneSet.add(String(sceneKey));
  }
  return {
    nodeCount: refs.length,
    sceneCount: Math.max(sceneSet.size, refs.length > 0 ? 1 : 0),
    references: refs,
  };
}

function formatUsageRef(ref, idx) {
  if (!ref || typeof ref !== 'object') return `Reference #${idx + 1}`;
  const parts = [];
  if (ref.projectId || ref.projectName) parts.push(`Project: ${ref.projectName || ref.projectId}`);
  if (ref.sceneName || ref.sceneId || ref.screenId) parts.push(`Scene: ${ref.sceneName || ref.sceneId || ref.screenId}`);
  if (ref.nodeLabel || ref.nodeId || ref.instanceId) parts.push(`Node: ${ref.nodeLabel || ref.nodeId || ref.instanceId}`);
  if (parts.length === 0 && ref.reason) return String(ref.reason);
  return parts.join(' · ') || `Reference #${idx + 1}`;
}

export function unmountModule(pane) {
  if (!pane) return;
  const ctrl = mountedControllers.get(pane);
  if (ctrl) {
    ctrl.dispose();
    mountedControllers.delete(pane);
  }
}

export async function renderModule(pane, ctx = {}) {
  if (!pane) return;
  unmountModule(pane);
  ensureStylesheetLoaded();

  const initialFilterRaw = String(ctx?.moduleOptions?.initialFilter || 'all').trim().toLowerCase();
  const initialTab = ['all', '2d', '3d'].includes(initialFilterRaw) ? initialFilterRaw : 'all';
  const initialSectionRaw = String(ctx?.moduleOptions?.initialSection || 'components').trim().toLowerCase();
  const initialSection = initialSectionRaw === 'templates' ? 'templates' : 'components';

  const toast = (msg) => {
    try {
      (ctx?.showToast || ctx?.toast)?.(msg);
    } catch {
      // ignore
    }
  };

  const roleHeader = () => {
    const r = String(ctx?.role || '').trim();
    return r ? { 'x-scada-role': r } : {};
  };

  let disposed = false;
  let searchTimer = null;
  let templateSearchTimer = null;
  let svgQaRaf = null;
  let preview3d = null;
  let activeModalCleanup = null;
  let usageAbort = null;
  let svgFetchAbort = null;
  let svgAnimState = { angle: 0, lastTs: performance.now(), targets: [] };

  const state = {
    activeSection: initialSection,
    activeTab: initialTab,
    searchQuery: '',
    categoryFilter: '',
    categories: [],
    allItems: [],
    filteredItems: [],
    selectedId: null,
    selectedComponent: null,
    previewMode: initialTab === '3d' ? '3d' : '2d',
    preview3dSource: 'procedural',
    usage: null,
    usageLoading: false,
    deleteWarning: null,
    qa: {
      running: false,
      fault: false,
      levelPct: 55,
      rpm: 1450,
    },
    loading: true,
    error: null,
    // Editable Plant Templates state
    templates: [],
    filteredTemplates: [],
    templateSearch: '',
    templateCategory: '',
    selectedTemplateId: null,
    templatesLoading: true,
    templatesError: null,
    deleteConfirmTemplateId: null,
    noProjectPromptTemplateId: null,
  };

  const svgTextCache = new Map();

  async function apiJson(path, options = {}) {
    const res = await fetch(`${API_BASE}${path}`, {
      ...options,
      headers: {
        ...roleHeader(),
        ...(options.headers || {}),
      },
    });
    let json = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    if (!res.ok) {
      const err = new Error(json?.error || `HTTP ${res.status}`);
      err.status = res.status;
      err.code = json?.code;
      err.references = json?.references;
      throw err;
    }
    return json;
  }

  function stopSvgQaLoop() {
    if (svgQaRaf !== null) {
      cancelAnimationFrame(svgQaRaf);
      svgQaRaf = null;
    }
  }

  function disposePreview3D() {
    if (preview3d) {
      preview3d.dispose();
      preview3d = null;
    }
  }

  function closeModal() {
    if (activeModalCleanup) {
      activeModalCleanup();
      activeModalCleanup = null;
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (searchTimer) {
      clearTimeout(searchTimer);
      searchTimer = null;
    }
    if (templateSearchTimer) {
      clearTimeout(templateSearchTimer);
      templateSearchTimer = null;
    }
    if (usageAbort) usageAbort.abort();
    if (svgFetchAbort) svgFetchAbort.abort();
    stopSvgQaLoop();
    disposePreview3D();
    closeModal();
  }

  mountedControllers.set(pane, { dispose });

  // Render outer shell once
  pane.innerHTML = `
    <div class="cl-root" id="clRoot">
      <div class="cl-header-bar">
        <div class="cl-header-left">
          <div class="cl-title-block">
            <span class="cl-title-accent"></span>
            <span class="cl-title-text">Design Library (2D / 3D Reusable Assets &amp; Plant Templates)</span>
          </div>
          <span class="cl-db-badge" title="Stored in dedicated SQLite Design Library DB (ngx-components.sqlite) shared across all SCADA projects">
            <span class="cl-db-dot" aria-hidden="true"></span>
            <span>Dedicated Design DB · Reusable Across Projects</span>
          </span>
        </div>

        <div class="cl-section-tabs" id="clSectionTabs" role="tablist" aria-label="Design Library Sections">
          <button type="button" class="cl-section-tab ${state.activeSection === 'components' ? 'active' : ''}" data-section="components" role="tab" aria-selected="${state.activeSection === 'components' ? 'true' : 'false'}">
            <span>2D + 3D Components</span>
            <span class="cl-seg-count" id="clSecCntComponents">0</span>
          </button>
          <button type="button" class="cl-section-tab ${state.activeSection === 'templates' ? 'active' : ''}" data-section="templates" role="tab" aria-selected="${state.activeSection === 'templates' ? 'true' : 'false'}">
            <span>Editable Plant Templates</span>
            <span class="cl-seg-count" id="clSecCntTemplates">0</span>
          </button>
        </div>
      </div>

      <div class="cl-toolbar" id="clComponentsToolbar">
        <div class="cl-tb-group">
          <div class="cl-seg" id="clViewTabs" role="tablist" aria-label="Component Asset Filter">
            <button type="button" class="cl-seg-btn ${state.activeTab === 'all' ? 'active' : ''}" data-tab="all">
              <span>All / Twin Catalog</span>
              <span class="cl-seg-count" id="clCntAll">0</span>
            </button>
            <button type="button" class="cl-seg-btn ${state.activeTab === '2d' ? 'active' : ''}" data-tab="2d">
              <span>2D Symbols</span>
              <span class="cl-seg-count" id="clCnt2d">0</span>
            </button>
            <button type="button" class="cl-seg-btn ${state.activeTab === '3d' ? 'active' : ''}" data-tab="3d">
              <span>3D Models</span>
              <span class="cl-seg-count" id="clCnt3d">0</span>
            </button>
          </div>
        </div>

        <div class="cl-tb-group cl-tb-search-group">
          <div class="cl-search-wrap">
            <span class="cl-search-icon" aria-hidden="true">
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6">
                <circle cx="7" cy="7" r="4.5"></circle>
                <line x1="10.5" y1="10.5" x2="14" y2="14"></line>
              </svg>
            </span>
            <input
              type="text"
              class="cl-search-input"
              id="clSearchInput"
              placeholder="FTS5 search: pump, vfd, solar, UDT role..."
              autocomplete="off"
            />
            <button type="button" class="cl-search-clear" id="clSearchClear" title="Clear search">✕</button>
          </div>
          <button type="button" class="cl-btn primary" id="clImportBtn">+ Import Component</button>
        </div>
      </div>

      <div class="cl-toolbar" id="clTemplatesToolbar" style="display:none;">
        <div class="cl-tb-group">
          <span class="cl-badge cyan">Reusable 2D + 3D Plant Topologies</span>
          <span style="font-size:11px;color:var(--text-muted);">Select a starter or custom plant template and open it in Design Studio to edit &amp; bind live tags.</span>
        </div>

        <div class="cl-tb-group cl-tb-search-group">
          <div class="cl-search-wrap">
            <span class="cl-search-icon" aria-hidden="true">
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6">
                <circle cx="7" cy="7" r="4.5"></circle>
                <line x1="10.5" y1="10.5" x2="14" y2="14"></line>
              </svg>
            </span>
            <input
              type="text"
              class="cl-search-input"
              id="clTplSearchInput"
              placeholder="Search plant templates: water, boiler, solar, substation..."
              autocomplete="off"
            />
            <button type="button" class="cl-search-clear" id="clTplSearchClear" title="Clear template search">✕</button>
          </div>
          <button type="button" class="cl-btn primary" id="clCreateTplBtn">+ Create Custom Template</button>
        </div>
      </div>

      <div class="cl-filterbar" id="clCategoryBar" aria-label="Category Filter"></div>

      <div class="cl-workspace">
        <section class="cl-catalog-pane">
          <div class="cl-catalog-meta">
            <span id="clCatalogCount">Loading design library…</span>
            <span id="clCatalogHint" class="num">ISA-101 · SHA-256 · FTS5</span>
          </div>
          <div class="cl-grid-scroll" id="clGridScroll">
            <div class="cl-card-grid" id="clCardGrid"></div>
          </div>
        </section>

        <aside class="cl-inspector-pane" id="clInspectorPane">
          <div class="cl-empty">
            <div class="cl-empty-title">Select a Component</div>
            <div>Click any card in the catalog to inspect its 2D/3D twin, UDT tag contracts, performance telemetry, and isolated QA testbench.</div>
          </div>
        </aside>
      </div>
    </div>
  `;

  const elSectionTabs = pane.querySelector('#clSectionTabs');
  const elSecCntComponents = pane.querySelector('#clSecCntComponents');
  const elSecCntTemplates = pane.querySelector('#clSecCntTemplates');
  const elComponentsToolbar = pane.querySelector('#clComponentsToolbar');
  const elTemplatesToolbar = pane.querySelector('#clTemplatesToolbar');
  const elViewTabs = pane.querySelector('#clViewTabs');
  const elCntAll = pane.querySelector('#clCntAll');
  const elCnt2d = pane.querySelector('#clCnt2d');
  const elCnt3d = pane.querySelector('#clCnt3d');
  const elSearchInput = pane.querySelector('#clSearchInput');
  const elSearchClear = pane.querySelector('#clSearchClear');
  const elImportBtn = pane.querySelector('#clImportBtn');
  const elTplSearchInput = pane.querySelector('#clTplSearchInput');
  const elTplSearchClear = pane.querySelector('#clTplSearchClear');
  const elCreateTplBtn = pane.querySelector('#clCreateTplBtn');
  const elCategoryBar = pane.querySelector('#clCategoryBar');
  const elCatalogCount = pane.querySelector('#clCatalogCount');
  const elCatalogHint = pane.querySelector('#clCatalogHint');
  const elCardGrid = pane.querySelector('#clCardGrid');
  const elInspectorPane = pane.querySelector('#clInspectorPane');

  // ==================== CATALOG & COUNTS ====================
  function updateTabCounts() {
    const all = state.allItems.length;
    const c2d = state.allItems.filter((c) => c.has2d).length;
    const c3d = state.allItems.filter((c) => hasAny3d(c)).length;
    elCntAll.textContent = String(all);
    elCnt2d.textContent = String(c2d);
    elCnt3d.textContent = String(c3d);
    elSecCntComponents.textContent = String(all);
    elSecCntTemplates.textContent = String(state.templates.length);
  }

  function renderCategories() {
    if (state.activeSection !== 'components') return;
    const totalAll = state.allItems.length;
    const chips = [
      `<button type="button" class="cl-cat-chip ${!state.categoryFilter ? 'active' : ''}" data-cat="">
        <span>All Categories</span>
        <span class="cl-cat-chip-cnt">${fmtFiniteInt(totalAll)}</span>
      </button>`,
      ...state.categories.map((cat) => `
        <button type="button" class="cl-cat-chip ${state.categoryFilter === cat.slug ? 'active' : ''}" data-cat="${escHtml(cat.slug)}">
          <span>${escHtml(cat.name)}</span>
          <span class="cl-cat-chip-cnt">${fmtFiniteInt(cat.componentCount || 0)}</span>
        </button>
      `),
    ];
    elCategoryBar.innerHTML = chips.join('');
    elCategoryBar.querySelectorAll('[data-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.categoryFilter = btn.dataset.cat || '';
        renderCategories();
        void fetchFilteredCatalog();
      });
    });
  }

  function renderCatalogGrid() {
    if (state.activeSection !== 'components') return;
    elCardGrid.className = 'cl-card-grid';
    elCatalogHint.textContent = 'ISA-101 · SHA-256 · FTS5 · GLB Budget <= 220 KB ULTRA-LIGHT';

    if (state.loading) {
      elCatalogCount.textContent = 'Loading catalog…';
      elCardGrid.innerHTML = `<div class="cl-empty"><div class="cl-empty-title">Loading Component Library…</div></div>`;
      return;
    }

    if (state.error) {
      elCatalogCount.textContent = 'Error loading catalog';
      elCardGrid.innerHTML = `
        <div class="cl-empty">
          <div class="cl-empty-title">Failed to load components</div>
          <div>${escHtml(state.error)}</div>
        </div>`;
      return;
    }

    const items = state.filteredItems;
    const tabLabel =
      state.activeTab === '2d'
        ? '2D Symbols'
        : state.activeTab === '3d'
          ? '3D Models'
          : 'All / Twin Catalog';
    elCatalogCount.textContent = `Showing ${items.length} component${items.length === 1 ? '' : 's'} · ${tabLabel}${state.searchQuery ? ` · "${state.searchQuery}"` : ''}`;

    if (items.length === 0) {
      elCardGrid.innerHTML = `
        <div class="cl-empty" style="grid-column: 1 / -1;">
          <div class="cl-empty-title">No matching components</div>
          <div>${
            state.activeTab === '3d'
              ? 'No 3D (.glb) models uploaded yet. Select any 2D component to pair a .glb model or click "+ Import Component".'
              : 'Adjust your search query or category filter, or import a new component.'
          }</div>
          <button type="button" class="cl-btn primary" id="clEmptyImportBtn">+ Import Component</button>
        </div>`;
      elCardGrid.querySelector('#clEmptyImportBtn')?.addEventListener('click', () => openImportModal());
      return;
    }

    elCardGrid.innerHTML = items.map((comp) => {
      const pairing = getTwinPairingInfo(comp);
      const metrics3d = get3dMetrics(comp);
      const budget3d = metrics3d ? getGlbBudgetIndicator(metrics3d.byteLength) : null;
      const readiness = computeAiReadiness(comp);
      const safeScore = clampFiniteInt(readiness.score, 0, 100, 0);
      const safeTier = readiness.tier === 'high' || readiness.tier === 'mid' ? readiness.tier : 'low';
      const isSelected = comp.id === state.selectedId;
      const svgUrl = comp.has2d ? (comp.assets?.['2d']?.mountedUrl || comp.assets?.['2d']?.url) : '';

      const thumbHtml = comp.has2d && svgUrl
        ? `<img class="cl-card-thumb-img" src="${escHtml(svgUrl)}" alt="${escHtml(comp.name)}" loading="lazy" />`
        : comp.has3d
          ? `<div class="cl-card-cube">
               <svg width="42" height="42" viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2">
                 <polygon points="24,6 42,16 42,34 24,44 6,34 6,16" fill="rgba(229,160,13,0.12)"/>
                 <polyline points="6,16 24,26 42,16"/>
                 <line x1="24" y1="26" x2="24" y2="44"/>
               </svg>
               <span>3D GLB MODEL</span>
             </div>`
          : `<div class="cl-card-cube" style="color:var(--text-muted);">
               <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                 <rect x="3" y="3" width="18" height="18" rx="2"/>
                 <line x1="8" y1="12" x2="16" y2="12"/>
               </svg>
               <span>NO ASSET</span>
             </div>`;

      const glbSizeBadge = metrics3d && budget3d
        ? `<span class="cl-badge ${escHtml(budget3d.cls)}" title="${escHtml(budget3d.hint)}">${escHtml(budget3d.shortLabel)} · ${escHtml(formatKbExact(metrics3d.byteLength))}</span>`
        : '';

      const ultraLightBanner = metrics3d && budget3d && budget3d.cls === 'ok'
        ? `<div class="cl-card-bottom-badges"><span class="cl-badge ok" title="${escHtml(budget3d.hint)}">ULTRA-LIGHT (150–200 KB)</span></div>`
        : '';

      return `
        <button type="button" class="cl-card ${isSelected ? 'selected' : ''}" data-comp-id="${escHtml(comp.id)}">
          <div class="cl-card-thumb">
            <div class="cl-card-top-badges">
              <span class="cl-badge ${escHtml(pairing.cls)}">${escHtml(pairing.label)}</span>
              ${glbSizeBadge}
            </div>
            ${thumbHtml}
            ${ultraLightBanner}
          </div>
          <div class="cl-card-body">
            <div class="cl-card-name" title="${escHtml(comp.name)}">${escHtml(comp.name)}</div>
            <div class="cl-card-sub">
              <span>${escHtml(comp.categoryName || comp.categorySlug || 'Uncategorized')}</span>
              <span class="cl-card-role">${escHtml(comp.isaRole || 'generic')}</span>
            </div>
            <div class="cl-card-stats">
              <span>${fmtFiniteInt((comp.ports || []).length)} Ports</span>
              <span>·</span>
              <span>${fmtFiniteInt((comp.tagContracts || []).length)} Contracts</span>
              <span>·</span>
              <span>${fmtFiniteInt((comp.parts || []).length)} Parts</span>
            </div>
            <div class="cl-ai-bar-wrap">
              <div class="cl-ai-bar-head">
                <span>AI Readiness</span>
                <span class="num" style="color:var(--text-primary);font-weight:700;">${safeScore}%</span>
              </div>
              <div class="cl-ai-bar-track">
                <div class="cl-ai-bar-fill ${safeTier}" style="width:${safeScore}%;"></div>
              </div>
            </div>
          </div>
        </button>
      `;
    }).join('');

    elCardGrid.querySelectorAll('[data-comp-id]').forEach((card) => {
      card.addEventListener('click', () => {
        const id = card.dataset.compId;
        if (id) void selectComponent(id);
      });
    });
  }

  // ==================== 2D SVG LIVE QA SANDBOX ANIMATION ====================
  function prepareSvgQaTargets(svgEl, component) {
    const targets = [];
    if (!svgEl) return targets;

    const partsBySvgId = new Map();
    for (const p of component?.parts || []) {
      if (p?.svgElementId) {
        partsBySvgId.set(String(p.svgElementId).toLowerCase(), p);
      }
    }

    const candidates = svgEl.querySelectorAll('[id^="part-"], [id^="part_"], [data-anim]');
    candidates.forEach((el) => {
      const idLower = String(el.id || '').toLowerCase();
      const partMeta = partsBySvgId.get(idLower);
      let anim = (el.getAttribute('data-anim') || partMeta?.animationType || '').toLowerCase();
      if (!anim) {
        if (/(rotor|impeller|fan|blade)/.test(idLower)) anim = 'rotate';
        else if (/(liquid|level|fill|bar)/.test(idLower)) anim = 'fill';
        else if (/(valve|disc|breaker|arm|needle)/.test(idLower)) anim = 'rotate_angle';
        else anim = 'color';
      }

      let bbox = null;
      try {
        bbox = el.getBBox();
      } catch {
        bbox = null;
      }

      const cx = bbox ? bbox.x + bbox.width / 2 : 60;
      const cy = bbox ? bbox.y + bbox.height / 2 : 60;
      const baseY = el.hasAttribute('y') ? Number(el.getAttribute('y')) : (bbox ? bbox.y : 0);
      const baseH = el.hasAttribute('height') ? Number(el.getAttribute('height')) : (bbox ? bbox.height : 40);
      const origFill = el.getAttribute('fill');
      const origStroke = el.getAttribute('stroke');

      targets.push({
        el,
        idLower,
        anim,
        cx,
        cy,
        baseY,
        baseH,
        baseBottomY: baseY + baseH,
        origFill,
        origStroke,
      });
    });

    return targets;
  }

  function applySvgQaFrame(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - svgAnimState.lastTs) / 1000));
    svgAnimState.lastTs = now;

    if (state.qa.running && !state.qa.fault && state.qa.rpm > 0) {
      const degPerSec = (state.qa.rpm / 60) * 18;
      svgAnimState.angle = (svgAnimState.angle + degPerSec * dt) % 360;
    }

    const blinkOn = Math.floor(now / 320) % 2 === 0;
    const lvlFrac = Math.max(0.04, Math.min(1, state.qa.levelPct / 100));

    for (const t of svgAnimState.targets) {
      if (t.anim === 'rotate') {
        t.el.setAttribute('transform', `rotate(${svgAnimState.angle.toFixed(1)} ${t.cx.toFixed(1)} ${t.cy.toFixed(1)})`);
      } else if (t.anim === 'rotate_angle' || t.anim === 'needle') {
        const deg = (state.qa.levelPct / 100) * 90 - 45;
        t.el.setAttribute('transform', `rotate(${deg.toFixed(1)} ${t.cx.toFixed(1)} ${t.cy.toFixed(1)})`);
      } else if (t.anim === 'fill') {
        if (t.el.tagName.toLowerCase() === 'rect' && Number.isFinite(t.baseH) && t.baseH > 0) {
          // Allow filling across a reasonable full container height (1.4x base if starting mid-fill)
          const maxFillH = Math.max(t.baseH, 84);
          const nextH = Math.max(3, maxFillH * lvlFrac);
          const nextY = t.baseBottomY - nextH;
          t.el.setAttribute('height', nextH.toFixed(1));
          t.el.setAttribute('y', nextY.toFixed(1));
        } else {
          t.el.style.opacity = String(0.25 + 0.75 * lvlFrac);
        }
      } else if (t.anim === 'color' || t.anim === 'pulse') {
        const isHighLed = /high/.test(t.idLower);
        const isLowLed = /low/.test(t.idLower);
        const isCasing = /casing|body|shell/.test(t.idLower);

        if (isHighLed) {
          const active = state.qa.fault || state.qa.levelPct >= 85;
          t.el.setAttribute('fill', active ? (blinkOn ? '#ef4444' : '#991b1b') : (t.origFill || '#475569'));
        } else if (isLowLed) {
          const active = state.qa.levelPct <= 15;
          t.el.setAttribute('fill', active ? '#e5a00d' : (t.origFill || '#475569'));
        } else if (isCasing) {
          const strokeColor = state.qa.fault ? '#ef4444' : state.qa.running ? '#10b981' : '#94a3b8';
          const shapes = t.el.querySelectorAll('circle, rect, path, polygon');
          if (shapes.length > 0) {
            shapes[0].setAttribute('stroke', strokeColor);
          } else {
            t.el.setAttribute('stroke', strokeColor);
          }
        } else {
          const ledColor = state.qa.fault
            ? (blinkOn ? '#ef4444' : '#7f1d1d')
            : state.qa.running
              ? '#10b981'
              : '#64748b';
          t.el.setAttribute('fill', ledColor);
        }
      }
    }
  }

  function startSvgQaLoop() {
    stopSvgQaLoop();
    svgAnimState.lastTs = performance.now();
    const step = (now) => {
      if (disposed || state.previewMode !== '2d') {
        svgQaRaf = null;
        return;
      }
      applySvgQaFrame(now);
      svgQaRaf = requestAnimationFrame(step);
    };
    svgQaRaf = requestAnimationFrame(step);
  }

  async function mount2dPreview(stageEl, comp) {
    disposePreview3D();
    stopSvgQaLoop();
    if (svgFetchAbort) svgFetchAbort.abort();

    const svgUrl = comp?.has2d ? (comp.assets?.['2d']?.mountedUrl || comp.assets?.['2d']?.url) : '';
    if (!svgUrl) {
      stageEl.innerHTML = `
        <div class="cl-empty" style="padding:18px;">
          <div class="cl-empty-title">No 2D SVG Symbol Attached</div>
          <div style="font-size:11px;">Upload a 2D (.svg) symbol below to preview and QA-test 2D ISA-101 graphics.</div>
        </div>`;
      return;
    }

    stageEl.innerHTML = `<div class="cl-empty" style="padding:18px;font-size:11px;">Loading 2D SVG…</div>`;

    try {
      let svgText = svgTextCache.get(svgUrl);
      if (!svgText) {
        svgFetchAbort = new AbortController();
        const res = await fetch(svgUrl, { signal: svgFetchAbort.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        svgText = await res.text();
        svgTextCache.set(svgUrl, svgText);
      }
      if (disposed || state.selectedId !== comp.id || state.previewMode !== '2d') return;

      const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
      const svgNode = doc.querySelector('svg');
      if (!svgNode) throw new Error('Invalid SVG document');
      // Strict allowlist DOM tree sanitizer BEFORE document.importNode / appendChild
      sanitizeSvgTree(svgNode);

      stageEl.innerHTML = `<div class="cl-svg-stage"></div><span class="cl-stage-overlay-pill">2D SVG · Live QA</span>`;
      const holder = stageEl.querySelector('.cl-svg-stage');
      const imported = document.importNode(svgNode, true);
      holder.appendChild(imported);

      svgAnimState = {
        angle: 0,
        lastTs: performance.now(),
        targets: prepareSvgQaTargets(imported, comp),
      };
      startSvgQaLoop();
    } catch (err) {
      if (err?.name === 'AbortError' || disposed) return;
      stageEl.innerHTML = `<div class="cl-empty" style="padding:18px;font-size:11px;">Failed to load SVG: ${escHtml(err?.message || err)}</div>`;
    }
  }

  async function mount3dPreview(stageEl, comp) {
    stopSvgQaLoop();
    disposePreview3D();

    stageEl.innerHTML = `
      <div class="cl-3d-stage" id="cl3dContainer"></div>
      <span class="cl-stage-overlay-pill" id="cl3dSourcePill">Loading 3D…</span>
      <button type="button" class="cl-btn sm cl-stage-reset-btn" id="cl3dResetCamBtn" title="Reset 3D Camera">Reset View</button>
    `;

    const container = stageEl.querySelector('#cl3dContainer');
    const sourcePill = stageEl.querySelector('#cl3dSourcePill');
    const resetBtn = stageEl.querySelector('#cl3dResetCamBtn');

    try {
      preview3d = createPreview3D(container);
      preview3d.setQaState(state.qa);
      resetBtn?.addEventListener('click', () => preview3d?.resetCamera());

      const info = await preview3d.loadComponent(comp);
      if (disposed || state.selectedId !== comp.id || state.previewMode !== '3d') return;
      state.preview3dSource = info.source;
      if (sourcePill) {
        sourcePill.textContent = info.source === 'glb'
          ? `3D GLB Asset · Orbit / Zoom`
          : `Procedural PBR Preview · Orbit / Zoom`;
      }
    } catch (err) {
      if (disposed) return;
      stageEl.innerHTML = `<div class="cl-empty" style="padding:18px;font-size:11px;">3D WebGL preview unavailable: ${escHtml(err?.message || err)}</div>`;
    }
  }

  // ==================== RIGHT ENGINEERING INSPECTOR ====================
  function renderUsageSectionHtml() {
    if (state.usageLoading) {
      return `
        <div class="cl-usage-box">
          <div class="cl-usage-head">
            <span>Where-Used Impact</span>
            <span class="cl-badge">Checking…</span>
          </div>
        </div>`;
    }
    if (!state.usage) {
      return `
        <div class="cl-usage-box">
          <div class="cl-usage-head">
            <span>Where-Used Impact</span>
            <span class="cl-badge">Unavailable</span>
          </div>
        </div>`;
    }
    if (!state.usage.inUse) {
      return `
        <div class="cl-usage-box safe">
          <div class="cl-usage-head">
            <span>Where-Used Impact</span>
            <span class="cl-badge ok">Unused (Safe to Delete)</span>
          </div>
        </div>`;
    }
    const summary = summarizeUsage(state.usage);
    return `
      <div class="cl-usage-box used">
        <div class="cl-usage-head">
          <span>Where-Used Impact</span>
          <span class="cl-badge warn">Used in ${summary.nodeCount} node${summary.nodeCount === 1 ? '' : 's'} across ${summary.sceneCount} scene${summary.sceneCount === 1 ? '' : 's'}</span>
        </div>
        <div class="cl-usage-list">
          ${summary.references.map((r, i) => `<div class="cl-usage-item">${escHtml(formatUsageRef(r, i))}</div>`).join('')}
        </div>
      </div>`;
  }

  async function refreshUsage(compId) {
    if (usageAbort) usageAbort.abort();
    usageAbort = new AbortController();
    state.usageLoading = true;
    state.usage = null;
    const holder = elInspectorPane.querySelector('#clUsageMount');
    if (holder) holder.innerHTML = renderUsageSectionHtml();

    try {
      const data = await apiJson(`/components/${encodeURIComponent(compId)}/usage`, {
        signal: usageAbort.signal,
      });
      if (disposed || state.selectedId !== compId) return;
      state.usage = data;
      state.usageLoading = false;
    } catch (err) {
      if (err?.name === 'AbortError' || disposed) return;
      state.usage = null;
      state.usageLoading = false;
    }
    const latestHolder = elInspectorPane.querySelector('#clUsageMount');
    if (latestHolder && state.selectedId === compId) {
      latestHolder.innerHTML = renderUsageSectionHtml();
    }
  }

  async function handleDirectAssetUpload(comp, kind, file) {
    if (!file || !comp) return;
    const sizeCheck = validateUploadFileSize(file, kind);
    if (!sizeCheck.ok) {
      toast(sizeCheck.error);
      return;
    }
    try {
      const buf = await file.arrayBuffer();
      const contentBase64 = arrayBufferToBase64(buf);
      toast(`Uploading ${kind.toUpperCase()} asset "${file.name}"…`);
      const res = await apiJson(`/components/${encodeURIComponent(comp.id)}/assets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind,
          filename: file.name,
          contentBase64,
          autoExtract: true,
        }),
      });
      svgTextCache.clear();
      const partsAdded = res?.extracted?.parts?.length || 0;
      const portsAdded = res?.extracted?.ports?.length || 0;
      const tierMsg = res?.inspection?.performanceTier ? ` · Budget: ${res.inspection.performanceTier}` : '';
      toast(`Paired ${kind.toUpperCase()} asset (${partsAdded} parts, ${portsAdded} ports${tierMsg}).`);

      // Switch preview automatically to the asset kind just uploaded
      state.previewMode = kind === '3d' ? '3d' : '2d';
      await reloadCatalog({ keepSelection: comp.id });
    } catch (err) {
      toast(`Upload failed: ${err?.message || err}`);
    }
  }

  async function handleSafeDelete(comp) {
    if (!comp) return;
    state.deleteWarning = null;
    try {
      await apiJson(`/components/${encodeURIComponent(comp.id)}`, {
        method: 'DELETE',
      });
      toast(`Deleted component "${comp.name}".`);
      state.selectedId = null;
      state.selectedComponent = null;
      await reloadCatalog();
    } catch (err) {
      if (err?.status === 409 || err?.code === 'COMPONENT_IN_USE') {
        const refs = Array.isArray(err.references) ? err.references : [];
        state.deleteWarning = {
          message: err.message || `Component "${comp.slug}" is currently referenced in active scenes and cannot be deleted.`,
          references: refs,
        };
        const warnMount = elInspectorPane.querySelector('#clDeleteWarningMount');
        if (warnMount) {
          warnMount.innerHTML = renderDeleteWarningHtml();
        }
        toast('Delete blocked: component is in use by active scenes.');
      } else {
        toast(`Delete failed: ${err?.message || err}`);
      }
    }
  }

  function renderDeleteWarningHtml() {
    if (!state.deleteWarning) return '';
    const refsHtml = (state.deleteWarning.references || [])
      .map((r, i) => `<div style="font-family:var(--font-mono);font-size:10px;margin-top:3px;">• ${escHtml(formatUsageRef(r, i))}</div>`)
      .join('');
    return `
      <div class="cl-warning-box">
        <strong>409 COMPONENT_IN_USE — Safe Delete Blocked</strong>
        <div style="margin-top:2px;">${escHtml(state.deleteWarning.message)}</div>
        ${refsHtml}
      </div>`;
  }

  function renderInspector() {
    if (state.activeSection !== 'components') return;
    const comp = state.selectedComponent;
    if (!comp) {
      disposePreview3D();
      stopSvgQaLoop();
      elInspectorPane.innerHTML = `
        <div class="cl-empty">
          <div class="cl-empty-title">No Component Selected</div>
          <div>Select a component card on the left to inspect its 2D/3D assets, QA sandbox, Where-Used impact, and UDT tag contracts.</div>
        </div>`;
      return;
    }

    const pairing = getTwinPairingInfo(comp);
    const metrics3d = get3dMetrics(comp);
    const metrics2d = comp?.metadata?.asset2dMetrics || null;
    const readiness = computeAiReadiness(comp);
    const safeScore = clampFiniteInt(readiness.score, 0, 100, 0);
    const safeTier = readiness.tier === 'high' || readiness.tier === 'mid' ? readiness.tier : 'low';
    const safeLevelPct = clampFiniteInt(state.qa.levelPct, 0, 100, 55);
    const safeRpm = clampFiniteInt(state.qa.rpm, 0, 3000, 1450);
    const version = comp?.metadata?.version || '1.0.0';
    const ports = Array.isArray(comp.ports) ? comp.ports : [];
    const parts = Array.isArray(comp.parts) ? comp.parts : [];
    const contracts = Array.isArray(comp.tagContracts) ? comp.tagContracts : [];

    const budget3d = metrics3d ? getGlbBudgetIndicator(metrics3d.byteLength) : null;
    const telemetry3dHtml = metrics3d ? `
      <div class="cl-telemetry-strip">
        <div class="cl-telem-cell">
          <span class="cl-telem-lbl">3D File Size</span>
          <span class="cl-telem-val">${escHtml(formatBytes(metrics3d.byteLength))}</span>
        </div>
        <div class="cl-telem-cell">
          <span class="cl-telem-lbl">Meshes / Nodes</span>
          <span class="cl-telem-val">${fmtFiniteInt(metrics3d.meshCount)} / ${fmtFiniteInt(metrics3d.nodeCount)}</span>
        </div>
        <div class="cl-telem-cell">
          <span class="cl-telem-lbl">Est. Triangles</span>
          <span class="cl-telem-val">${fmtFiniteInt(metrics3d.triangleEstimate)}</span>
        </div>
        <div class="cl-telem-cell">
          <span class="cl-telem-lbl">Materials</span>
          <span class="cl-telem-val">${fmtFiniteInt(metrics3d.materialCount)}</span>
        </div>
        <div class="cl-telem-cell">
          <span class="cl-telem-lbl">Primitives</span>
          <span class="cl-telem-val">${fmtFiniteInt(metrics3d.primitiveCount)}</span>
        </div>
        <div class="cl-telem-cell">
          <span class="cl-telem-lbl">Budget Tier</span>
          <span class="cl-telem-val"><span class="cl-badge ${escHtml(getTierBadgeClass(metrics3d.performanceTier))}">${escHtml(metrics3d.performanceTier || 'LIGHT')}</span></span>
        </div>
      </div>
      ${budget3d ? `
        <div class="cl-budget-callout ${escHtml(budget3d.cls)}">
          <span>${escHtml(budget3d.hint)}</span>
          <span class="cl-badge ${escHtml(budget3d.cls)}">${escHtml(budget3d.label)}</span>
        </div>` : ''}` : '';

    const contractsTableHtml = contracts.length > 0
      ? `<div class="cl-table-wrap">
           <table class="cl-table">
             <thead>
               <tr>
                 <th>Role</th>
                 <th>Type</th>
                 <th>Access</th>
                 <th>Auto-Bind Patterns</th>
               </tr>
             </thead>
             <tbody>
               ${contracts.map((c) => {
                 const acc = String(c.access || 'read').toUpperCase();
                 const accCls = acc.includes('WRITE') ? 'warn' : 'cyan';
                 const pats = (c.matchPatterns || []).slice(0, 4);
                 return `
                   <tr>
                     <td>
                       <div class="num" style="font-weight:700;">${escHtml(c.role)}${c.required ? ' <span style="color:var(--alarm-crit);" title="Required">*</span>' : ''}</div>
                       ${c.unit ? `<div style="font-size:9.5px;color:var(--text-muted);">${escHtml(c.label || '')} (${escHtml(c.unit)})</div>` : `<div style="font-size:9.5px;color:var(--text-muted);">${escHtml(c.label || '')}</div>`}
                     </td>
                     <td class="num">${escHtml(c.dataType)}</td>
                     <td><span class="cl-badge ${accCls}">${escHtml(acc)}</span></td>
                     <td>
                       <div class="cl-patterns">
                         ${pats.length > 0 ? pats.map((p) => `<span class="cl-pat-pill">${escHtml(p)}</span>`).join('') : '<span style="color:var(--text-muted);">—</span>'}
                       </div>
                     </td>
                   </tr>`;
               }).join('')}
             </tbody>
           </table>
         </div>`
      : `<div style="font-size:11px;color:var(--text-muted);">No UDT tag contracts defined yet.</div>`;

    const portsHtml = ports.length > 0
      ? `<div class="cl-pill-list">
           ${ports.map((p) => {
             const dirCls = p.direction === 'in' ? 'cyan' : p.direction === 'out' ? 'ok' : 'violet';
             return `
               <div class="cl-item-row">
                 <div class="cl-item-main">
                   <span class="cl-item-key">${escHtml(p.portKey)}</span>
                   <span class="cl-item-sub">${escHtml(p.label || '')}</span>
                 </div>
                 <div class="cl-item-tags">
                   <span class="cl-badge ${dirCls}">${escHtml(p.direction)}</span>
                   <span class="cl-badge">${escHtml(p.medium)}</span>
                 </div>
               </div>`;
           }).join('')}
         </div>`
      : `<div style="font-size:11px;color:var(--text-muted);margin-bottom:8px;">No ports detected.</div>`;

    const partsHtml = parts.length > 0
      ? `<div class="cl-pill-list">
           ${parts.map((p) => `
             <div class="cl-item-row">
               <div class="cl-item-main">
                 <span class="cl-item-key">${escHtml(p.partKey)}</span>
                 <span class="cl-item-sub">
                   ${p.svgElementId ? `SVG: #${escHtml(p.svgElementId)}` : 'SVG: —'} · ${p.targetNode ? `3D: ${escHtml(p.targetNode)}` : '3D: —'}
                 </span>
               </div>
               <div class="cl-item-tags">
                 <span class="cl-badge violet">${escHtml(p.animationType)}</span>
               </div>
             </div>`).join('')}
         </div>`
      : `<div style="font-size:11px;color:var(--text-muted);">No animatable parts detected.</div>`;

    elInspectorPane.innerHTML = `
      <div class="cl-insp-head">
        <div class="cl-insp-title-col">
          <div class="cl-insp-name" title="${escHtml(comp.name)}">${escHtml(comp.name)}</div>
          <div class="cl-insp-slug">${escHtml(comp.slug)}</div>
        </div>
        <span class="cl-badge ${escHtml(pairing.cls)}">${escHtml(pairing.label)}</span>
      </div>

      <div class="cl-insp-scroll">
        <!-- 1. VISUAL PREVIEW + ISOLATED LIBRARY QA SANDBOX -->
        <div class="cl-section">
          <div class="cl-section-head">
            <span class="cl-section-title">Visual Preview &amp; Isolated QA Testbench</span>
            <div class="cl-seg" id="clPreviewModeSeg">
              <button type="button" class="cl-seg-btn ${state.previewMode === '2d' ? 'active' : ''}" data-pmode="2d">2D SVG</button>
              <button type="button" class="cl-seg-btn ${state.previewMode === '3d' ? 'active' : ''}" data-pmode="3d">3D Interactive</button>
            </div>
          </div>
          <div class="cl-preview-stage" id="clPreviewStage"></div>
          <div class="cl-qa-bar">
            <div class="cl-qa-row">
              <button type="button" class="cl-btn sm ok ${state.qa.running ? 'active' : ''}" id="clQaRunBtn">
                ${state.qa.running ? '● Run ON' : '○ Run OFF'}
              </button>
              <button type="button" class="cl-btn sm danger ${state.qa.fault ? 'active' : ''}" id="clQaFaultBtn">
                ${state.qa.fault ? '▲ Fault ACTIVE' : '△ Fault Alarm'}
              </button>
              <button type="button" class="cl-btn sm" id="clQaResetBtn" style="margin-left:auto;">Reset QA</button>
            </div>
            <div class="cl-qa-sliders">
              <label class="cl-slider-field">
                <span class="cl-slider-head">
                  <span>Level / Opening</span>
                  <span class="num" id="clQaLevelVal">${safeLevelPct}%</span>
                </span>
                <input type="range" id="clQaLevelRange" min="0" max="100" step="1" value="${safeLevelPct}" />
              </label>
              <label class="cl-slider-field">
                <span class="cl-slider-head">
                  <span>Rotor Speed</span>
                  <span class="num" id="clQaRpmVal">${safeRpm} RPM</span>
                </span>
                <input type="range" id="clQaRpmRange" min="0" max="3000" step="50" value="${safeRpm}" />
              </label>
            </div>
          </div>
        </div>

        <!-- 2. DIRECT ASSET PAIRING & MANAGEMENT ACTIONS -->
        <div class="cl-section">
          <div class="cl-section-head">
            <span class="cl-section-title">Asset Pairing &amp; Lifecycle Actions</span>
            <span class="cl-badge">${escHtml(comp.status || 'active')}</span>
          </div>
          <div class="cl-section-body">
            <div class="cl-actions-grid">
              <button type="button" class="cl-btn" id="clUpload2dBtn">${comp.has2d ? 'Replace 2D (.svg)' : 'Upload 2D (.svg)'}</button>
              <button type="button" class="cl-btn" id="clUpload3dBtn">${comp.has3d ? 'Replace 3D (.glb)' : 'Upload 3D (.glb)'}</button>
              <button type="button" class="cl-btn danger cl-actions-row-full" id="clSafeDeleteBtn">Safe Delete Component</button>
            </div>
            <input type="file" id="clFile2dInput" accept=".svg,image/svg+xml" style="display:none;" />
            <input type="file" id="clFile3dInput" accept=".glb,model/gltf-binary" style="display:none;" />
            <div id="clDeleteWarningMount">${renderDeleteWarningHtml()}</div>
          </div>
        </div>

        <!-- 3. ENGINEERING IDENTITY & WHERE-USED PANEL -->
        <div class="cl-section">
          <div class="cl-section-head">
            <span class="cl-section-title">Engineering Identity &amp; Where-Used</span>
            <span class="cl-badge cyan">v${escHtml(version)}</span>
          </div>
          <div class="cl-section-body">
            <div class="cl-kv-grid">
              <div class="cl-kv">
                <span class="cl-kv-lbl">Slug</span>
                <span class="cl-kv-val mono" title="${escHtml(comp.slug)}">${escHtml(comp.slug)}</span>
              </div>
              <div class="cl-kv">
                <span class="cl-kv-lbl">ISA Role</span>
                <span class="cl-kv-val mono">${escHtml(comp.isaRole || 'generic')}</span>
              </div>
              <div class="cl-kv">
                <span class="cl-kv-lbl">Dimensions (W × H × D)</span>
                <span class="cl-kv-val mono">${escHtml(formatDimensionMeters(comp))}</span>
              </div>
              <div class="cl-kv">
                <span class="cl-kv-lbl">Manufacturer / Model</span>
                <span class="cl-kv-val" title="${escHtml([comp.manufacturer, comp.modelNumber].filter(Boolean).join(' · ') || '—')}">${escHtml([comp.manufacturer, comp.modelNumber].filter(Boolean).join(' · ') || '—')}</span>
              </div>
              <div class="cl-kv cl-kv-full">
                <span class="cl-kv-lbl">2D SVG SHA-256 ${metrics2d?.viewBox ? `· viewBox(${escHtml(metrics2d.viewBox)})` : ''}</span>
                <span class="cl-kv-val mono" title="${escHtml(comp.assets?.['2d']?.sha256 || '')}">
                  ${comp.has2d ? `${escHtml(shortSha(comp.assets['2d'].sha256))} (${escHtml(formatBytes(comp.assets['2d'].bytes))})` : 'Not paired'}
                </span>
              </div>
              <div class="cl-kv cl-kv-full">
                <span class="cl-kv-lbl">3D GLB SHA-256</span>
                <span class="cl-kv-val mono" title="${escHtml(comp.assets?.['3d']?.sha256 || '')}">
                  ${comp.has3d ? `${escHtml(shortSha(comp.assets['3d'].sha256))} (${escHtml(formatBytes(comp.assets['3d'].bytes))})` : 'Not paired'}
                </span>
              </div>
            </div>
            ${telemetry3dHtml}
            <div id="clUsageMount">${renderUsageSectionHtml()}</div>
          </div>
        </div>

        <!-- 4. TAG INTERFACE CONTRACT (UDT) TABLE -->
        <div class="cl-section">
          <div class="cl-section-head">
            <span class="cl-section-title">Tag Interface Contract (UDT)</span>
            <span class="cl-badge cyan">${contracts.length} Tags</span>
          </div>
          <div class="cl-section-body" style="padding:0;">
            ${contractsTableHtml}
          </div>
        </div>

        <!-- 5. DETECTED PORTS & ANIMATABLE PARTS -->
        <div class="cl-section">
          <div class="cl-section-head">
            <span class="cl-section-title">Detected Ports &amp; Animatable Parts</span>
            <span class="cl-badge">${ports.length}P · ${parts.length}A</span>
          </div>
          <div class="cl-section-body">
            <div class="cl-subhead">Connection Ports (${ports.length})</div>
            ${portsHtml}
            <div class="cl-subhead">Animatable Parts (${parts.length})</div>
            ${partsHtml}
          </div>
        </div>

        <!-- 6. AI DISCOVERABILITY READINESS CHECKLIST -->
        <div class="cl-section">
          <div class="cl-section-head">
            <span class="cl-section-title">AI Discoverability Readiness</span>
            <span class="cl-badge ${safeTier === 'high' ? 'ok' : safeTier === 'mid' ? 'cyan' : 'warn'}">${safeScore}%</span>
          </div>
          <div class="cl-section-body">
            <div class="cl-ai-bar-track" style="height:6px;">
              <div class="cl-ai-bar-fill ${safeTier}" style="width:${safeScore}%;"></div>
            </div>
            <div class="cl-checklist">
              ${readiness.checks.map((chk) => `
                <div class="cl-check-row">
                  <span class="cl-check-icon ${chk.passed ? 'pass' : 'miss'}">${chk.passed ? '✓' : '!'}</span>
                  <div style="min-width:0;flex:1;">
                    <div class="cl-check-label">${escHtml(chk.label)}</div>
                    <div class="cl-check-hint">${escHtml(chk.detail)}</div>
                  </div>
                </div>
              `).join('')}
            </div>
          </div>
        </div>
      </div>
    `;

    // Wire Preview Mode switch
    const stageEl = elInspectorPane.querySelector('#clPreviewStage');
    elInspectorPane.querySelectorAll('#clPreviewModeSeg [data-pmode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.pmode;
        if (!mode || mode === state.previewMode) return;
        state.previewMode = mode;
        elInspectorPane.querySelectorAll('#clPreviewModeSeg [data-pmode]').forEach((b) => {
          b.classList.toggle('active', b.dataset.pmode === mode);
        });
        if (mode === '3d') void mount3dPreview(stageEl, comp);
        else void mount2dPreview(stageEl, comp);
      });
    });

    // Wire Isolated QA Testbench controls
    const runBtn = elInspectorPane.querySelector('#clQaRunBtn');
    const faultBtn = elInspectorPane.querySelector('#clQaFaultBtn');
    const resetQaBtn = elInspectorPane.querySelector('#clQaResetBtn');
    const levelRange = elInspectorPane.querySelector('#clQaLevelRange');
    const levelVal = elInspectorPane.querySelector('#clQaLevelVal');
    const rpmRange = elInspectorPane.querySelector('#clQaRpmRange');
    const rpmVal = elInspectorPane.querySelector('#clQaRpmVal');

    const syncQaControlsUi = () => {
      if (runBtn) {
        runBtn.classList.toggle('active', state.qa.running);
        runBtn.textContent = state.qa.running ? '● Run ON' : '○ Run OFF';
      }
      if (faultBtn) {
        faultBtn.classList.toggle('active', state.qa.fault);
        faultBtn.textContent = state.qa.fault ? '▲ Fault ACTIVE' : '△ Fault Alarm';
      }
      if (levelRange) levelRange.value = String(state.qa.levelPct);
      if (levelVal) levelVal.textContent = `${state.qa.levelPct}%`;
      if (rpmRange) rpmRange.value = String(state.qa.rpm);
      if (rpmVal) rpmVal.textContent = `${state.qa.rpm} RPM`;
      preview3d?.setQaState(state.qa);
    };

    runBtn?.addEventListener('click', () => {
      state.qa.running = !state.qa.running;
      syncQaControlsUi();
    });
    faultBtn?.addEventListener('click', () => {
      state.qa.fault = !state.qa.fault;
      syncQaControlsUi();
    });
    levelRange?.addEventListener('input', () => {
      state.qa.levelPct = Number(levelRange.value) || 0;
      syncQaControlsUi();
    });
    rpmRange?.addEventListener('input', () => {
      state.qa.rpm = Number(rpmRange.value) || 0;
      syncQaControlsUi();
    });
    resetQaBtn?.addEventListener('click', () => {
      state.qa = { running: false, fault: false, levelPct: 55, rpm: 1450 };
      syncQaControlsUi();
    });

    // Wire Direct Asset Upload & Safe Delete
    const file2dInput = elInspectorPane.querySelector('#clFile2dInput');
    const file3dInput = elInspectorPane.querySelector('#clFile3dInput');
    elInspectorPane.querySelector('#clUpload2dBtn')?.addEventListener('click', () => file2dInput?.click());
    elInspectorPane.querySelector('#clUpload3dBtn')?.addEventListener('click', () => file3dInput?.click());
    file2dInput?.addEventListener('change', () => {
      const f = file2dInput.files?.[0];
      file2dInput.value = '';
      if (f) void handleDirectAssetUpload(comp, '2d', f);
    });
    file3dInput?.addEventListener('change', () => {
      const f = file3dInput.files?.[0];
      file3dInput.value = '';
      if (f) void handleDirectAssetUpload(comp, '3d', f);
    });
    elInspectorPane.querySelector('#clSafeDeleteBtn')?.addEventListener('click', () => {
      void handleSafeDelete(comp);
    });

    // Mount active preview
    if (state.previewMode === '3d') {
      void mount3dPreview(stageEl, comp);
    } else {
      void mount2dPreview(stageEl, comp);
    }
  }

  async function selectComponent(id, { preservePreviewMode = false } = {}) {
    state.selectedId = id;
    state.deleteWarning = null;
    const found = state.filteredItems.find((c) => c.id === id) || state.allItems.find((c) => c.id === id) || null;
    state.selectedComponent = found;

    if (found && !preservePreviewMode) {
      if (state.activeTab === '3d' || (!found.has2d && found.has3d)) {
        state.previewMode = '3d';
      } else {
        state.previewMode = '2d';
      }
    }

    renderCatalogGrid();
    renderInspector();

    if (found) {
      void refreshUsage(found.id);
    }
  }

  // ==================== IMPORT COMPONENT MODAL ====================
  function openImportModal() {
    closeModal();

    const scrim = document.createElement('div');
    scrim.className = 'cl-modal-scrim';
    scrim.setAttribute('role', 'dialog');
    scrim.setAttribute('aria-modal', 'true');
    scrim.setAttribute('aria-label', 'Import New 2D/3D Component');

    let selectedSvgFile = null;
    let selectedGlbFile = null;
    let contractRows = [
      { role: 'run_status', dataType: 'boolean', access: 'read', matchPatterns: '*run*, *sts*' },
      { role: 'fault_alarm', dataType: 'boolean', access: 'read', matchPatterns: '*fault*, *trip*' },
    ];

    const catOptions = state.categories.map((c) =>
      `<option value="${escHtml(c.slug)}">${escHtml(c.name)}</option>`
    ).join('');

    const roleOptions = ISA_ROLES.map((r) =>
      `<option value="${escHtml(r)}">${escHtml(r)}</option>`
    ).join('');

    scrim.innerHTML = `
      <div class="cl-modal-card">
        <div class="cl-modal-head">
          <div style="display:flex;align-items:center;gap:7px;">
            <span class="cl-title-accent" style="height:15px;"></span>
            <span class="cl-title-text">Import Industrial Component (2D / 3D)</span>
          </div>
          <button type="button" class="cl-btn sm" id="clModCloseBtn">✕</button>
        </div>

        <form id="clImportForm" class="cl-modal-body">
          <div class="cl-form-grid">
            <label class="cl-field">
              <span class="cl-label">Component Name *</span>
              <input class="cl-input" id="clModName" required placeholder="e.g. Vertical Booster Pump" />
            </label>
            <label class="cl-field">
              <span class="cl-label">Slug (auto-generated)</span>
              <input class="cl-input num" id="clModSlug" placeholder="vertical-booster-pump" />
            </label>
            <label class="cl-field">
              <span class="cl-label">Category</span>
              <select class="cl-select" id="clModCategory">${catOptions}</select>
            </label>
            <label class="cl-field">
              <span class="cl-label">ISA-101 Role</span>
              <select class="cl-select" id="clModRole">${roleOptions}</select>
            </label>
            <label class="cl-field cl-field-full">
              <span class="cl-label">Keywords (comma-separated for AI FTS5 Search)</span>
              <input class="cl-input" id="clModKeywords" placeholder="pump, booster, centrifugal, water, process" />
            </label>
            <label class="cl-field cl-field-full">
              <span class="cl-label">Description</span>
              <textarea class="cl-textarea" id="clModDesc" placeholder="Engineering summary, operating envelope, and ISA-101 graphics notes..."></textarea>
            </label>
          </div>

          <div>
            <div class="cl-label" style="margin-bottom:4px;">Physical Dimensions (meters — W × H × D)</div>
            <div class="cl-form-grid-3">
              <label class="cl-field">
                <span class="cl-kv-lbl">Width (m)</span>
                <input type="number" step="0.05" min="0.05" class="cl-input num" id="clModW" value="1.20" />
              </label>
              <label class="cl-field">
                <span class="cl-kv-lbl">Height (m)</span>
                <input type="number" step="0.05" min="0.05" class="cl-input num" id="clModH" value="1.20" />
              </label>
              <label class="cl-field">
                <span class="cl-kv-lbl">Depth (m)</span>
                <input type="number" step="0.05" min="0.05" class="cl-input num" id="clModD" value="1.00" />
              </label>
            </div>
          </div>

          <div class="cl-drop-grid">
            <div class="cl-drop-box">
              <div class="cl-drop-title">
                <span>2D Symbol (.svg)</span>
                <button type="button" class="cl-btn sm" id="clModPickSvgBtn">Choose .svg</button>
              </div>
              <input type="file" id="clModSvgInput" accept=".svg,image/svg+xml" style="display:none;" />
              <div class="cl-drop-info" id="clModSvgInfo">Optional · Max 2 MiB · Sanitizes XSS and auto-extracts id="part-*" &amp; data-port="*".</div>
            </div>

            <div class="cl-drop-box">
              <div class="cl-drop-title">
                <span>3D Model (.glb)</span>
                <button type="button" class="cl-btn sm" id="clModPickGlbBtn">Choose .glb</button>
              </div>
              <input type="file" id="clModGlbInput" accept=".glb,model/gltf-binary" style="display:none;" />
              <div class="cl-drop-info" id="clModGlbInfo">Optional · Max 25 MiB (Target &lt;= 220 KB ULTRA-LIGHT) · Validates glTF 2.0 &amp; PART_*/PORT_* nodes.</div>
            </div>
          </div>

          <div>
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:5px;">
              <span class="cl-label">UDT Tag Interface Contracts</span>
              <button type="button" class="cl-btn sm" id="clModAddContractBtn">+ Add Tag Contract</button>
            </div>
            <div class="cl-contract-editor" id="clModContracts"></div>
          </div>

          <div id="clModError" style="display:none;color:var(--alarm-crit);font-size:11.5px;"></div>
        </form>

        <div class="cl-modal-foot">
          <button type="button" class="cl-btn" id="clModCancelBtn">Cancel</button>
          <button type="submit" form="clImportForm" class="cl-btn primary" id="clModSubmitBtn">Create &amp; Upload Component</button>
        </div>
      </div>
    `;

    document.body.appendChild(scrim);

    const elName = scrim.querySelector('#clModName');
    const elSlug = scrim.querySelector('#clModSlug');
    const elCat = scrim.querySelector('#clModCategory');
    const elRole = scrim.querySelector('#clModRole');
    const elKeywords = scrim.querySelector('#clModKeywords');
    const elDesc = scrim.querySelector('#clModDesc');
    const elW = scrim.querySelector('#clModW');
    const elH = scrim.querySelector('#clModH');
    const elD = scrim.querySelector('#clModD');
    const elSvgInput = scrim.querySelector('#clModSvgInput');
    const elGlbInput = scrim.querySelector('#clModGlbInput');
    const elSvgInfo = scrim.querySelector('#clModSvgInfo');
    const elGlbInfo = scrim.querySelector('#clModGlbInfo');
    const elContracts = scrim.querySelector('#clModContracts');
    const elErr = scrim.querySelector('#clModError');
    const elSubmit = scrim.querySelector('#clModSubmitBtn');

    let slugTouched = false;
    elSlug.addEventListener('input', () => {
      slugTouched = true;
    });
    elName.addEventListener('input', () => {
      if (!slugTouched) elSlug.value = slugify(elName.value);
    });

    function renderContractRows() {
      elContracts.innerHTML = contractRows.map((row, idx) => `
        <div class="cl-contract-row" data-cidx="${idx}">
          <input class="cl-input num" data-cf="role" value="${escHtml(row.role)}" placeholder="role (e.g. speed_hz)" />
          <select class="cl-select" data-cf="dataType">
            ${['boolean', 'float', 'integer', 'number', 'string', 'enum'].map((t) =>
              `<option value="${t}" ${row.dataType === t ? 'selected' : ''}>${t}</option>`
            ).join('')}
          </select>
          <select class="cl-select" data-cf="access">
            ${['read', 'write', 'read-write'].map((a) =>
              `<option value="${a}" ${row.access === a ? 'selected' : ''}>${a}</option>`
            ).join('')}
          </select>
          <input class="cl-input num" data-cf="matchPatterns" value="${escHtml(row.matchPatterns)}" placeholder="*pattern1*, *pattern2*" />
          <button type="button" class="cl-btn sm danger" data-remove-cidx="${idx}" title="Remove row">✕</button>
        </div>
      `).join('');

      elContracts.querySelectorAll('.cl-contract-row').forEach((rowEl) => {
        const idx = Number(rowEl.dataset.cidx);
        rowEl.querySelectorAll('[data-cf]').forEach((inp) => {
          inp.addEventListener('input', () => {
            contractRows[idx][inp.dataset.cf] = inp.value;
          });
          inp.addEventListener('change', () => {
            contractRows[idx][inp.dataset.cf] = inp.value;
          });
        });
      });
      elContracts.querySelectorAll('[data-remove-cidx]').forEach((btn) => {
        btn.addEventListener('click', () => {
          contractRows.splice(Number(btn.dataset.removeCidx), 1);
          renderContractRows();
        });
      });
    }
    renderContractRows();

    scrim.querySelector('#clModAddContractBtn')?.addEventListener('click', () => {
      contractRows.push({ role: '', dataType: 'float', access: 'read', matchPatterns: '' });
      renderContractRows();
    });

    scrim.querySelector('#clModPickSvgBtn')?.addEventListener('click', () => elSvgInput.click());
    scrim.querySelector('#clModPickGlbBtn')?.addEventListener('click', () => elGlbInput.click());

    elSvgInput.addEventListener('change', async () => {
      const f = elSvgInput.files?.[0] || null;
      if (!f) {
        selectedSvgFile = null;
        elSvgInfo.textContent = 'Optional · Max 2 MiB · Sanitizes XSS and auto-extracts id="part-*" & data-port="*".';
        return;
      }
      const sizeCheck = validateUploadFileSize(f, '2d');
      if (!sizeCheck.ok) {
        selectedSvgFile = null;
        elSvgInput.value = '';
        elSvgInfo.innerHTML = `<span style="color:var(--alarm-crit);">${escHtml(sizeCheck.error)}</span>`;
        return;
      }
      selectedSvgFile = f;
      const txt = await f.text();
      const info = inspectSvgClientSide(txt);
      elSvgInfo.innerHTML = `<strong>${escHtml(f.name)}</strong> (${escHtml(formatBytes(f.size))})<br/>Detected: ${fmtFiniteInt(info.parts.length)} part(s), ${fmtFiniteInt(info.ports.length)} port(s)`;
    });

    elGlbInput.addEventListener('change', async () => {
      const f = elGlbInput.files?.[0] || null;
      if (!f) {
        selectedGlbFile = null;
        elGlbInfo.textContent = 'Optional · Max 25 MiB (Target <= 220 KB ULTRA-LIGHT) · Validates glTF 2.0 & PART_*/PORT_* nodes.';
        return;
      }
      const sizeCheck = validateUploadFileSize(f, '3d');
      if (!sizeCheck.ok) {
        selectedGlbFile = null;
        elGlbInput.value = '';
        elGlbInfo.innerHTML = `<span style="color:var(--alarm-crit);">${escHtml(sizeCheck.error)}</span>`;
        return;
      }
      selectedGlbFile = f;
      const buf = await f.arrayBuffer();
      const info = inspectGlbClientSide(buf);
      if (info.error) {
        selectedGlbFile = null;
        elGlbInfo.innerHTML = `<span style="color:var(--alarm-crit);">${escHtml(info.error)}</span>`;
      } else {
        const budget = getGlbBudgetIndicator(info.byteLength);
        elGlbInfo.innerHTML = `<strong>${escHtml(f.name)}</strong> (${escHtml(formatBytes(info.byteLength))}) · <span class="cl-badge ${escHtml(budget.cls)}">${escHtml(budget.label)}</span><br/>${fmtFiniteInt(info.meshCount)} meshes · ${fmtFiniteInt(info.nodeCount)} nodes · ~${fmtFiniteInt(info.triangleEstimate)} tris · ${fmtFiniteInt(info.parts.length)} PART_* · ${fmtFiniteInt(info.ports.length)} PORT_*`;
      }
    });

    const onKeyDown = (e) => {
      if (e.key === 'Escape') closeModal();
    };
    document.addEventListener('keydown', onKeyDown);

    activeModalCleanup = () => {
      document.removeEventListener('keydown', onKeyDown);
      if (scrim.parentNode) scrim.parentNode.removeChild(scrim);
    };

    scrim.querySelector('#clModCloseBtn')?.addEventListener('click', closeModal);
    scrim.querySelector('#clModCancelBtn')?.addEventListener('click', closeModal);
    scrim.addEventListener('click', (e) => {
      if (e.target === scrim) closeModal();
    });

    scrim.querySelector('#clImportForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      elErr.style.display = 'none';
      elSubmit.disabled = true;
      elSubmit.textContent = 'Importing…';

      try {
        const name = elName.value.trim();
        if (!name) throw new Error('Component name is required.');

        if (selectedSvgFile) {
          const check2d = validateUploadFileSize(selectedSvgFile, '2d');
          if (!check2d.ok) throw new Error(check2d.error);
        }
        if (selectedGlbFile) {
          const check3d = validateUploadFileSize(selectedGlbFile, '3d');
          if (!check3d.ok) throw new Error(check3d.error);
        }

        const tagContracts = contractRows
          .filter((r) => String(r.role || '').trim())
          .map((r) => ({
            role: r.role.trim(),
            dataType: r.dataType || 'float',
            access: r.access || 'read',
            matchPatterns: String(r.matchPatterns || '')
              .split(/[,;]+/)
              .map((s) => s.trim())
              .filter(Boolean),
          }));

        const payload = {
          name,
          slug: elSlug.value.trim() || undefined,
          categorySlug: elCat.value || undefined,
          isaRole: elRole.value || 'generic',
          description: elDesc.value.trim(),
          keywords: elKeywords.value.trim(),
          defaultWidth: Math.max(0.05, Number(elW.value) || 1.2) * 100,
          defaultHeight: Math.max(0.05, Number(elH.value) || 1.2) * 100,
          defaultDepth: Math.max(0.05, Number(elD.value) || 1.0) * 100,
          tagContracts,
        };

        const created = await apiJson('/components', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const compId = created.component.id;

        if (selectedSvgFile) {
          const svgBuf = await selectedSvgFile.arrayBuffer();
          await apiJson(`/components/${encodeURIComponent(compId)}/assets`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              kind: '2d',
              filename: selectedSvgFile.name,
              contentBase64: arrayBufferToBase64(svgBuf),
              autoExtract: true,
            }),
          });
        }

        if (selectedGlbFile) {
          const glbBuf = await selectedGlbFile.arrayBuffer();
          await apiJson(`/components/${encodeURIComponent(compId)}/assets`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              kind: '3d',
              filename: selectedGlbFile.name,
              contentBase64: arrayBufferToBase64(glbBuf),
              autoExtract: true,
            }),
          });
        }

        closeModal();
        toast(`Imported component "${name}".`);
        state.activeTab = 'all';
        syncViewTabUi();
        await reloadCatalog({ keepSelection: compId });
      } catch (err) {
        elErr.textContent = err?.message || String(err);
        elErr.style.display = 'block';
        elSubmit.disabled = false;
        elSubmit.textContent = 'Create & Upload Component';
      }
    });

    elName.focus();
  }

  // ==================== EDITABLE PLANT TEMPLATES TAB ====================
  function getActiveProjectId() {
    try {
      const fromFn = typeof ctx?.getProjectId === 'function' ? ctx.getProjectId() : '';
      return String(fromFn || ctx?.projectId || ctx?.runtimeProjectId || '').trim();
    } catch {
      return String(ctx?.projectId || '').trim();
    }
  }

  function filterTemplatesLocal() {
    const q = state.templateSearch.trim().toLowerCase();
    const cat = state.templateCategory.trim().toLowerCase();
    state.filteredTemplates = state.templates.filter((tpl) => {
      if (cat && String(tpl.category || '').toLowerCase() !== cat) return false;
      if (!q) return true;
      const haystack = [
        tpl.name,
        tpl.slug,
        tpl.category,
        tpl.industry,
        tpl.description,
        tpl.isaProfile,
        ...(Array.isArray(tpl.nodes) ? tpl.nodes.map((n) => `${n.label || ''} ${n.componentId || ''} ${n.tagPrefix || ''}`) : []),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }

  function renderTemplateCategories() {
    if (state.activeSection !== 'templates') return;
    const counts = new Map();
    for (const tpl of state.templates) {
      const c = String(tpl.category || 'general').trim().toLowerCase();
      counts.set(c, (counts.get(c) || 0) + 1);
    }
    const cats = Array.from(counts.entries()).sort((a, b) => a[0].localeCompare(b[0]));
    const chips = [
      `<button type="button" class="cl-cat-chip ${!state.templateCategory ? 'active' : ''}" data-tpl-cat="">
        <span>All Plant Templates</span>
        <span class="cl-cat-chip-cnt">${fmtFiniteInt(state.templates.length)}</span>
      </button>`,
      ...cats.map(([slug, cnt]) => `
        <button type="button" class="cl-cat-chip ${state.templateCategory === slug ? 'active' : ''}" data-tpl-cat="${escHtml(slug)}">
          <span>${escHtml(slug.replace(/[-_]+/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase()))}</span>
          <span class="cl-cat-chip-cnt">${fmtFiniteInt(cnt)}</span>
        </button>
      `),
    ];
    elCategoryBar.innerHTML = chips.join('');
    elCategoryBar.querySelectorAll('[data-tpl-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.templateCategory = btn.dataset.tplCat || '';
        filterTemplatesLocal();
        renderTemplateCategories();
        renderTemplatesGrid();
        ensureValidTemplateSelection();
        renderTemplateInspector();
      });
    });
  }

  function ensureValidTemplateSelection() {
    if (state.selectedTemplateId && state.filteredTemplates.some((t) => t.id === state.selectedTemplateId)) {
      return;
    }
    state.selectedTemplateId = state.filteredTemplates[0]?.id || null;
  }

  function handleOpenTemplateInStudio(tpl) {
    if (!tpl) return;
    const activePid = getActiveProjectId();
    if (!activePid) {
      state.noProjectPromptTemplateId = tpl.id;
      toast(`Select or create a project first to open "${tpl.name}" in Design Studio.`);
      renderTemplateInspector();
      return;
    }
    state.noProjectPromptTemplateId = null;
    toast(`Opening "${tpl.name}" in Design Studio…`);
    if (typeof ctx?.openDesignStudioWithTemplate === 'function') {
      ctx.openDesignStudioWithTemplate(tpl.id);
    } else if (typeof ctx?.openProjectModule === 'function') {
      ctx.openProjectModule('design-studio', { loadTemplateId: tpl.id });
    }
  }

  async function handleDeleteTemplate(tpl) {
    if (!tpl) return;
    try {
      await apiJson(`/templates/${encodeURIComponent(tpl.id)}`, {
        method: 'DELETE',
      });
      state.deleteConfirmTemplateId = null;
      toast(`Deleted plant template "${tpl.name}".`);
      if (state.selectedTemplateId === tpl.id) {
        state.selectedTemplateId = null;
      }
      await loadTemplates();
    } catch (err) {
      toast(`Delete template failed: ${err?.message || err}`);
    }
  }

  function renderTemplatesGrid() {
    if (state.activeSection !== 'templates') return;
    elCardGrid.className = 'cl-tpl-grid';
    elCatalogHint.textContent = 'Dedicated Design DB · Editable 2D + 3D Plant Topologies';

    if (state.templatesLoading) {
      elCatalogCount.textContent = 'Loading plant templates…';
      elCardGrid.innerHTML = `<div class="cl-empty" style="grid-column:1 / -1;"><div class="cl-empty-title">Loading Editable Plant Templates…</div></div>`;
      return;
    }

    if (state.templatesError) {
      elCatalogCount.textContent = 'Error loading plant templates';
      elCardGrid.innerHTML = `
        <div class="cl-empty" style="grid-column:1 / -1;">
          <div class="cl-empty-title">Failed to load plant templates</div>
          <div>${escHtml(state.templatesError)}</div>
        </div>`;
      return;
    }

    const items = state.filteredTemplates;
    elCatalogCount.textContent = `Showing ${items.length} reusable plant template${items.length === 1 ? '' : 's'}${state.templateSearch ? ` · "${state.templateSearch}"` : ''}`;

    if (items.length === 0) {
      elCardGrid.innerHTML = `
        <div class="cl-empty" style="grid-column:1 / -1;">
          <div class="cl-empty-title">No matching plant templates</div>
          <div>Adjust your search/category filter or create a new custom reusable plant template.</div>
          <button type="button" class="cl-btn primary" id="clEmptyCreateTplBtn">+ Create Custom Template</button>
        </div>`;
      elCardGrid.querySelector('#clEmptyCreateTplBtn')?.addEventListener('click', () => openTemplateModal(null));
      return;
    }

    elCardGrid.innerHTML = items.map((tpl) => {
      const isSelected = tpl.id === state.selectedTemplateId;
      const viewModeLbl = formatViewModeLabel(tpl.defaultViewMode);
      const viewModeCls = getViewModeBadgeClass(tpl.defaultViewMode);
      const nodes = Array.isArray(tpl.nodes) ? tpl.nodes : [];
      const edges = Array.isArray(tpl.edges) ? tpl.edges : [];
      const equipCount = Number.isFinite(Number(tpl.nodeCount)) ? Number(tpl.nodeCount) : nodes.length;
      const pipeCount = Number.isFinite(Number(tpl.edgeCount)) ? Number(tpl.edgeCount) : edges.length;
      const previewNodes = nodes.slice(0, 4);

      return `
        <div class="cl-tpl-card ${isSelected ? 'selected' : ''}" data-tpl-id="${escHtml(tpl.id)}" role="button" tabindex="0">
          <div class="cl-tpl-card-head">
            <div class="cl-tpl-badge-row">
              <span class="cl-badge ${escHtml(viewModeCls)}">${escHtml(viewModeLbl)}</span>
              <span class="cl-badge ${tpl.isStarter ? 'cyan' : 'violet'}">${tpl.isStarter ? 'Starter Plant' : 'Custom Template'}</span>
            </div>
            <div class="cl-tpl-card-title" title="${escHtml(tpl.name)}">${escHtml(tpl.name)}</div>
            <div class="cl-tpl-card-sub">
              <span>${escHtml(tpl.category || 'general')}</span>
              ${tpl.industry ? `<span>·</span><span>${escHtml(tpl.industry)}</span>` : ''}
            </div>
          </div>

          <div class="cl-tpl-card-body">
            <div class="cl-tpl-desc">${escHtml(tpl.description || 'Reusable industrial plant topology with synchronized 2D P&ID and 3D coordinates.')}</div>
            <div class="cl-tpl-metrics">
              <div class="cl-tpl-metric-box">
                <span class="cl-tpl-metric-lbl">Equipment</span>
                <span class="cl-tpl-metric-val">${fmtFiniteInt(equipCount)} units</span>
              </div>
              <div class="cl-tpl-metric-box">
                <span class="cl-tpl-metric-lbl">Pipes / Lines</span>
                <span class="cl-tpl-metric-val">${fmtFiniteInt(pipeCount)} links</span>
              </div>
              <div class="cl-tpl-metric-box">
                <span class="cl-tpl-metric-lbl">ISA-101</span>
                <span class="cl-tpl-metric-val" title="${escHtml(tpl.isaProfile || 'isa101_high_perf')}">${escHtml(tpl.isaProfile || 'isa101_high_perf')}</span>
              </div>
            </div>
            ${previewNodes.length > 0 ? `
              <div class="cl-tpl-equip-chips">
                ${previewNodes.map((n) => `<span class="cl-pat-pill" title="${escHtml(n.componentId || '')}">${escHtml(n.label || n.id)}</span>`).join('')}
                ${nodes.length > 4 ? `<span class="cl-pat-pill">+${fmtFiniteInt(nodes.length - 4)} more</span>` : ''}
              </div>` : ''}
          </div>

          <div class="cl-tpl-card-foot">
            <span class="num" style="font-size:10px;color:var(--text-muted);">${escHtml(tpl.slug || '')}</span>
            <button type="button" class="cl-btn sm primary" data-open-studio-tpl="${escHtml(tpl.id)}">Open &amp; Edit in Design Studio</button>
          </div>
        </div>
      `;
    }).join('');

    elCardGrid.querySelectorAll('[data-tpl-id]').forEach((card) => {
      card.addEventListener('click', (e) => {
        if (e.target.closest('[data-open-studio-tpl]')) return;
        const id = card.dataset.tplId;
        if (!id) return;
        state.selectedTemplateId = id;
        state.deleteConfirmTemplateId = null;
        state.noProjectPromptTemplateId = null;
        renderTemplatesGrid();
        renderTemplateInspector();
      });
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          card.click();
        }
      });
    });

    elCardGrid.querySelectorAll('[data-open-studio-tpl]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.dataset.openStudioTpl;
        const tpl = state.templates.find((t) => t.id === id);
        if (tpl) {
          state.selectedTemplateId = tpl.id;
          renderTemplatesGrid();
          handleOpenTemplateInStudio(tpl);
        }
      });
    });
  }

  function renderTemplateInspector() {
    if (state.activeSection !== 'templates') return;
    disposePreview3D();
    stopSvgQaLoop();

    const tpl = state.templates.find((t) => t.id === state.selectedTemplateId) || null;
    if (!tpl) {
      elInspectorPane.innerHTML = `
        <div class="cl-empty">
          <div class="cl-empty-title">Select a Plant Template</div>
          <div>Choose any reusable plant template on the left to inspect its equipment topology, piping links, ISA-101 profile, or open it directly in Design Studio.</div>
        </div>`;
      return;
    }

    const viewModeLbl = formatViewModeLabel(tpl.defaultViewMode);
    const viewModeCls = getViewModeBadgeClass(tpl.defaultViewMode);
    const nodes = Array.isArray(tpl.nodes) ? tpl.nodes : [];
    const edges = Array.isArray(tpl.edges) ? tpl.edges : [];
    const layers = Array.isArray(tpl.layers) ? tpl.layers : [];
    const logicRules = Array.isArray(tpl.defaultLogicRules) ? tpl.defaultLogicRules : [];
    const equipCount = Number.isFinite(Number(tpl.nodeCount)) ? Number(tpl.nodeCount) : nodes.length;
    const pipeCount = Number.isFinite(Number(tpl.edgeCount)) ? Number(tpl.edgeCount) : edges.length;
    const activePid = getActiveProjectId();
    const showNoProjCallout = state.noProjectPromptTemplateId === tpl.id && !activePid;
    const confirmingDelete = state.deleteConfirmTemplateId === tpl.id;

    const nodesHtml = nodes.length > 0
      ? `<div class="cl-pill-list">
           ${nodes.map((n) => `
             <div class="cl-item-row">
               <div class="cl-item-main">
                 <span class="cl-item-key">${escHtml(n.label || n.id)}</span>
                 <span class="cl-item-sub">
                   ${escHtml(n.componentId || 'component')}${n.tagPrefix ? ` · Tag: ${escHtml(n.tagPrefix)}` : ''} · 2D(${fmtFiniteInt(n.x)}, ${fmtFiniteInt(n.y)})
                 </span>
               </div>
               <div class="cl-item-tags">
                 <span class="cl-badge">${escHtml(n.layer || 'process')}</span>
               </div>
             </div>`).join('')}
         </div>`
      : `<div style="font-size:11px;color:var(--text-muted);">Blank starter topology — add equipment in Design Studio.</div>`;

    const edgesHtml = edges.length > 0
      ? `<div class="cl-pill-list">
           ${edges.map((ed) => {
             const medCls = ed.medium === 'electrical' ? 'warn' : ed.medium === 'signal' ? 'violet' : 'cyan';
             return `
               <div class="cl-item-row">
                 <div class="cl-item-main">
                   <span class="cl-item-key">${escHtml(ed.sourceNodeId)}.${escHtml(ed.sourcePortKey)} → ${escHtml(ed.targetNodeId)}.${escHtml(ed.targetPortKey)}</span>
                   ${ed.label ? `<span class="cl-item-sub">${escHtml(ed.label)}</span>` : ''}
                 </div>
                 <div class="cl-item-tags">
                   <span class="cl-badge ${escHtml(medCls)}">${escHtml(ed.medium || 'fluid')}</span>
                 </div>
               </div>`;
           }).join('')}
         </div>`
      : `<div style="font-size:11px;color:var(--text-muted);">No pipes or connections defined yet.</div>`;

    elInspectorPane.innerHTML = `
      <div class="cl-insp-head">
        <div class="cl-insp-title-col">
          <div class="cl-insp-name" title="${escHtml(tpl.name)}">${escHtml(tpl.name)}</div>
          <div class="cl-insp-slug">${escHtml(tpl.slug)}</div>
        </div>
        <span class="cl-badge ${escHtml(viewModeCls)}">${escHtml(viewModeLbl)}</span>
      </div>

      <div class="cl-insp-scroll">
        <!-- 1. DESIGN STUDIO HANDOFF & TEMPLATE ACTIONS -->
        <div class="cl-section">
          <div class="cl-section-head">
            <span class="cl-section-title">Design Studio Handoff &amp; Actions</span>
            <span class="cl-badge ${tpl.isStarter ? 'cyan' : 'violet'}">${tpl.isStarter ? 'Starter' : 'Custom'}</span>
          </div>
          <div class="cl-section-body">
            <div class="cl-tpl-cta-box">
              <button type="button" class="cl-btn primary" id="clInspOpenStudioBtn">Open &amp; Edit in Design Studio</button>
              <div class="cl-actions-grid">
                <button type="button" class="cl-btn" id="clInspEditTplBtn">Edit Metadata</button>
                <button type="button" class="cl-btn danger" id="clInspDeleteTplBtn">${confirmingDelete ? 'Confirm Delete' : 'Delete Template'}</button>
              </div>
            </div>
            ${confirmingDelete ? `
              <div class="cl-warning-box">
                <strong>Confirm Permanent Delete</strong>
                <div style="margin-top:2px;">Remove "${escHtml(tpl.name)}" from the Design Library DB? Existing saved project layouts are unaffected.</div>
                <div style="display:flex;gap:6px;margin-top:6px;">
                  <button type="button" class="cl-btn sm danger" id="clInspConfirmDelBtn">Yes, Delete Template</button>
                  <button type="button" class="cl-btn sm" id="clInspCancelDelBtn">Cancel</button>
                </div>
              </div>` : ''}
            ${showNoProjCallout ? `
              <div class="cl-no-project-callout">
                <div><strong>No active project selected.</strong> Open an existing project (or create a new one) to load "${escHtml(tpl.name)}" into Design Studio.</div>
                <div>
                  <button type="button" class="cl-btn sm primary" id="clInspGoProjectsBtn">Open Existing Projects</button>
                </div>
              </div>` : ''}
          </div>
        </div>

        <!-- 2. TEMPLATE METADATA & PROFILE -->
        <div class="cl-section">
          <div class="cl-section-head">
            <span class="cl-section-title">Plant Template Specification</span>
            <span class="cl-badge ok">${escHtml(tpl.isaProfile || 'isa101_high_perf')}</span>
          </div>
          <div class="cl-section-body">
            ${tpl.description ? `<div style="font-size:11.5px;color:var(--text-secondary);line-height:1.45;margin-bottom:9px;">${escHtml(tpl.description)}</div>` : ''}
            <div class="cl-kv-grid">
              <div class="cl-kv">
                <span class="cl-kv-lbl">Category</span>
                <span class="cl-kv-val mono">${escHtml(tpl.category || 'general')}</span>
              </div>
              <div class="cl-kv">
                <span class="cl-kv-lbl">Industry</span>
                <span class="cl-kv-val">${escHtml(tpl.industry || 'Industrial Automation')}</span>
              </div>
              <div class="cl-kv">
                <span class="cl-kv-lbl">Default View Mode</span>
                <span class="cl-kv-val mono">${escHtml(viewModeLbl)}</span>
              </div>
              <div class="cl-kv">
                <span class="cl-kv-lbl">ISA-101 Profile</span>
                <span class="cl-kv-val mono">${escHtml(tpl.isaProfile || 'isa101_high_perf')}</span>
              </div>
              <div class="cl-kv">
                <span class="cl-kv-lbl">Equipment / Pipes</span>
                <span class="cl-kv-val mono">${fmtFiniteInt(equipCount)} units · ${fmtFiniteInt(pipeCount)} pipes</span>
              </div>
              <div class="cl-kv">
                <span class="cl-kv-lbl">Layers / Logic Rules</span>
                <span class="cl-kv-val mono">${fmtFiniteInt(layers.length)} layers · ${fmtFiniteInt(logicRules.length)} rules</span>
              </div>
            </div>
          </div>
        </div>

        <!-- 3. EQUIPMENT & TOPOLOGY PREVIEW LIST -->
        <div class="cl-section">
          <div class="cl-section-head">
            <span class="cl-section-title">Equipment &amp; Topology Preview</span>
            <span class="cl-badge">${fmtFiniteInt(equipCount)} Eq · ${fmtFiniteInt(pipeCount)} Pipes</span>
          </div>
          <div class="cl-section-body">
            <div class="cl-subhead">Equipment Nodes (${fmtFiniteInt(nodes.length)})</div>
            ${nodesHtml}
            <div class="cl-subhead">Process Pipes &amp; Signal Links (${fmtFiniteInt(edges.length)})</div>
            ${edgesHtml}
          </div>
        </div>
      </div>
    `;

    elInspectorPane.querySelector('#clInspOpenStudioBtn')?.addEventListener('click', () => {
      handleOpenTemplateInStudio(tpl);
    });
    elInspectorPane.querySelector('#clInspEditTplBtn')?.addEventListener('click', () => {
      openTemplateModal(tpl);
    });
    elInspectorPane.querySelector('#clInspDeleteTplBtn')?.addEventListener('click', () => {
      if (state.deleteConfirmTemplateId === tpl.id) {
        void handleDeleteTemplate(tpl);
      } else {
        state.deleteConfirmTemplateId = tpl.id;
        renderTemplateInspector();
      }
    });
    elInspectorPane.querySelector('#clInspConfirmDelBtn')?.addEventListener('click', () => {
      void handleDeleteTemplate(tpl);
    });
    elInspectorPane.querySelector('#clInspCancelDelBtn')?.addEventListener('click', () => {
      state.deleteConfirmTemplateId = null;
      renderTemplateInspector();
    });
    elInspectorPane.querySelector('#clInspGoProjectsBtn')?.addEventListener('click', () => {
      (ctx?.setView || ctx?.navigate)?.('existing-projects');
    });
  }

  function openTemplateModal(existingTpl = null) {
    closeModal();
    const isEdit = Boolean(existingTpl && existingTpl.id);

    const scrim = document.createElement('div');
    scrim.className = 'cl-modal-scrim';
    scrim.setAttribute('role', 'dialog');
    scrim.setAttribute('aria-modal', 'true');
    scrim.setAttribute('aria-label', isEdit ? 'Edit Plant Template Metadata' : 'Create Custom Plant Template');

    const cloneOptions = [
      `<option value="">Blank Topology (0 Equipment)</option>`,
      ...state.templates.map((t) =>
        `<option value="${escHtml(t.id)}">Clone: ${escHtml(t.name)} (${fmtFiniteInt(t.nodeCount ?? (t.nodes || []).length)} eq · ${fmtFiniteInt(t.edgeCount ?? (t.edges || []).length)} pipes)</option>`
      ),
    ].join('');

    scrim.innerHTML = `
      <div class="cl-modal-card" style="width:560px;">
        <div class="cl-modal-head">
          <div style="display:flex;align-items:center;gap:7px;">
            <span class="cl-title-accent" style="height:15px;"></span>
            <span class="cl-title-text">${isEdit ? 'Edit Plant Template Metadata' : 'Create Custom Reusable Plant Template'}</span>
          </div>
          <button type="button" class="cl-btn sm" id="clTplModCloseBtn">✕</button>
        </div>

        <form id="clTplForm" class="cl-modal-body">
          <div class="cl-form-grid">
            <label class="cl-field">
              <span class="cl-label">Template Name *</span>
              <input class="cl-input" id="clTplName" required value="${escHtml(existingTpl?.name || '')}" placeholder="e.g. Municipal RO Desalination Skid" />
            </label>
            <label class="cl-field">
              <span class="cl-label">Slug (auto-generated)</span>
              <input class="cl-input num" id="clTplSlug" value="${escHtml(existingTpl?.slug || '')}" placeholder="municipal-ro-desalination-skid" />
            </label>
            <label class="cl-field">
              <span class="cl-label">Category *</span>
              <input class="cl-input" id="clTplCategory" required value="${escHtml(existingTpl?.category || 'process')}" placeholder="water, thermal, energy, electrical, hvac" />
            </label>
            <label class="cl-field">
              <span class="cl-label">Industry</span>
              <input class="cl-input" id="clTplIndustry" value="${escHtml(existingTpl?.industry || '')}" placeholder="Water &amp; Wastewater, Oil &amp; Gas, Power..." />
            </label>
            <label class="cl-field">
              <span class="cl-label">Default View Mode</span>
              <select class="cl-select" id="clTplViewMode">
                <option value="split" ${(existingTpl?.defaultViewMode || 'split') === 'split' ? 'selected' : ''}>2D+3D Split</option>
                <option value="2d" ${existingTpl?.defaultViewMode === '2d' ? 'selected' : ''}>2D</option>
                <option value="3d" ${existingTpl?.defaultViewMode === '3d' ? 'selected' : ''}>3D</option>
              </select>
            </label>
            <label class="cl-field">
              <span class="cl-label">ISA-101 Profile</span>
              <select class="cl-select" id="clTplIsaProfile">
                <option value="isa101_high_perf" ${(existingTpl?.isaProfile || 'isa101_high_perf') === 'isa101_high_perf' ? 'selected' : ''}>ISA-101 High Performance</option>
                <option value="industrial_color" ${existingTpl?.isaProfile === 'industrial_color' ? 'selected' : ''}>Industrial Color</option>
              </select>
            </label>
            ${!isEdit ? `
              <label class="cl-field cl-field-full">
                <span class="cl-label">Starting Topology Base</span>
                <select class="cl-select" id="clTplCloneFrom">${cloneOptions}</select>
              </label>` : ''}
            <label class="cl-field cl-field-full">
              <span class="cl-label">Engineering Description</span>
              <textarea class="cl-textarea" id="clTplDesc" placeholder="Process overview, equipment summary, and control narrative...">${escHtml(existingTpl?.description || '')}</textarea>
            </label>
          </div>
          <div id="clTplModErr" style="display:none;color:var(--alarm-crit);font-size:11.5px;"></div>
        </form>

        <div class="cl-modal-foot">
          <button type="button" class="cl-btn" id="clTplModCancelBtn">Cancel</button>
          <button type="submit" form="clTplForm" class="cl-btn primary" id="clTplModSubmitBtn">${isEdit ? 'Save Template Changes' : 'Create Plant Template'}</button>
        </div>
      </div>
    `;

    document.body.appendChild(scrim);

    const elTName = scrim.querySelector('#clTplName');
    const elTSlug = scrim.querySelector('#clTplSlug');
    const elTCat = scrim.querySelector('#clTplCategory');
    const elTInd = scrim.querySelector('#clTplIndustry');
    const elTView = scrim.querySelector('#clTplViewMode');
    const elTIsa = scrim.querySelector('#clTplIsaProfile');
    const elTClone = scrim.querySelector('#clTplCloneFrom');
    const elTDesc = scrim.querySelector('#clTplDesc');
    const elTErr = scrim.querySelector('#clTplModErr');
    const elTSub = scrim.querySelector('#clTplModSubmitBtn');

    let slugTouched = isEdit;
    elTSlug.addEventListener('input', () => {
      slugTouched = true;
    });
    elTName.addEventListener('input', () => {
      if (!slugTouched) elTSlug.value = slugify(elTName.value);
    });

    const onKeyDown = (e) => {
      if (e.key === 'Escape') closeModal();
    };
    document.addEventListener('keydown', onKeyDown);
    activeModalCleanup = () => {
      document.removeEventListener('keydown', onKeyDown);
      if (scrim.parentNode) scrim.parentNode.removeChild(scrim);
    };

    scrim.querySelector('#clTplModCloseBtn')?.addEventListener('click', closeModal);
    scrim.querySelector('#clTplModCancelBtn')?.addEventListener('click', closeModal);
    scrim.addEventListener('click', (e) => {
      if (e.target === scrim) closeModal();
    });

    scrim.querySelector('#clTplForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      elTErr.style.display = 'none';
      elTSub.disabled = true;
      elTSub.textContent = isEdit ? 'Saving…' : 'Creating…';

      try {
        const name = elTName.value.trim();
        const category = elTCat.value.trim();
        if (!name) throw new Error('Template name is required.');
        if (!category) throw new Error('Template category is required.');

        const payload = {
          name,
          slug: elTSlug.value.trim() || undefined,
          category,
          industry: elTInd.value.trim(),
          defaultViewMode: elTView.value || 'split',
          isaProfile: elTIsa.value || 'isa101_high_perf',
          description: elTDesc.value.trim(),
        };

        if (!isEdit) {
          const cloneId = elTClone?.value || '';
          const sourceTpl = cloneId ? state.templates.find((t) => t.id === cloneId) : null;
          if (sourceTpl?.template) {
            payload.template = sourceTpl.template;
          } else {
            payload.nodes = [];
            payload.edges = [];
          }
          const created = await apiJson('/templates', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          const newId = created?.template?.id || null;
          closeModal();
          toast(`Created plant template "${name}".`);
          await loadTemplates({ keepSelection: newId });
        } else {
          const updated = await apiJson(`/templates/${encodeURIComponent(existingTpl.id)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          const keptId = updated?.template?.id || existingTpl.id;
          closeModal();
          toast(`Updated plant template "${name}".`);
          await loadTemplates({ keepSelection: keptId });
        }
      } catch (err) {
        elTErr.textContent = err?.message || String(err);
        elTErr.style.display = 'block';
        elTSub.disabled = false;
        elTSub.textContent = isEdit ? 'Save Template Changes' : 'Create Plant Template';
      }
    });

    elTName.focus();
  }

  async function loadTemplates({ keepSelection = state.selectedTemplateId } = {}) {
    state.templatesLoading = true;
    state.templatesError = null;
    if (state.activeSection === 'templates') renderTemplatesGrid();

    try {
      const data = await apiJson('/templates?limit=500');
      if (disposed) return;
      const list = Array.isArray(data?.templates)
        ? data.templates
        : Array.isArray(data?.items)
          ? data.items
          : [];
      state.templates = list;
      state.templatesLoading = false;
      state.templatesError = null;
      filterTemplatesLocal();
      updateTabCounts();

      if (keepSelection && state.filteredTemplates.some((t) => t.id === keepSelection)) {
        state.selectedTemplateId = keepSelection;
      } else {
        ensureValidTemplateSelection();
      }

      if (state.activeSection === 'templates') {
        renderTemplateCategories();
        renderTemplatesGrid();
        renderTemplateInspector();
      }
    } catch (err) {
      if (disposed) return;
      state.templatesLoading = false;
      state.templatesError = err?.message || String(err);
      if (state.activeSection === 'templates') {
        renderTemplatesGrid();
        renderTemplateInspector();
      }
    }
  }

  // ==================== SECTION SWITCHING ====================
  function switchSection(section) {
    const next = section === 'templates' ? 'templates' : 'components';
    state.activeSection = next;

    elSectionTabs.querySelectorAll('[data-section]').forEach((btn) => {
      const active = btn.dataset.section === next;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });

    elComponentsToolbar.style.display = next === 'components' ? '' : 'none';
    elTemplatesToolbar.style.display = next === 'templates' ? '' : 'none';

    if (next === 'templates') {
      disposePreview3D();
      stopSvgQaLoop();
      filterTemplatesLocal();
      ensureValidTemplateSelection();
      renderTemplateCategories();
      renderTemplatesGrid();
      renderTemplateInspector();
    } else {
      renderCategories();
      renderCatalogGrid();
      renderInspector();
    }
  }

  // ==================== DATA LOADING ====================
  function syncViewTabUi() {
    elViewTabs.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === state.activeTab);
    });
  }

  async function fetchFilteredCatalog({ keepSelection = state.selectedId } = {}) {
    const params = new URLSearchParams();
    params.set('limit', '500');
    if (state.searchQuery.trim()) params.set('q', state.searchQuery.trim());
    if (state.categoryFilter) params.set('category', state.categoryFilter);
    if (state.activeTab === '2d') params.set('has2d', 'true');

    try {
      const data = await apiJson(`/search?${params.toString()}`);
      if (disposed) return;
      const rawItems = Array.isArray(data?.items) ? data.items : [];
      const tabFiltered = state.activeTab === '3d' ? rawItems.filter((c) => hasAny3d(c)) : rawItems;
      state.filteredItems = state.searchQuery.trim() ? tabFiltered : sortComponentsV2Order(tabFiltered);
      state.loading = false;
      state.error = null;

      if (state.activeSection === 'components') {
        renderCatalogGrid();
      }

      if (keepSelection && state.filteredItems.some((c) => c.id === keepSelection)) {
        await selectComponent(keepSelection, { preservePreviewMode: true });
      } else if (state.filteredItems.length > 0) {
        await selectComponent(state.filteredItems[0].id);
      } else {
        state.selectedId = null;
        state.selectedComponent = null;
        if (state.activeSection === 'components') renderInspector();
      }
    } catch (err) {
      if (disposed) return;
      state.loading = false;
      state.error = err?.message || String(err);
      if (state.activeSection === 'components') renderCatalogGrid();
    }
  }

  async function reloadCatalog({ keepSelection = state.selectedId } = {}) {
    try {
      const [catRes, allRes] = await Promise.all([
        apiJson('/categories'),
        apiJson('/components?limit=500'),
      ]);
      if (disposed) return;
      state.categories = Array.isArray(catRes?.categories) ? catRes.categories : [];
      state.allItems = Array.isArray(allRes?.items) ? allRes.items : [];
      updateTabCounts();
      if (state.activeSection === 'components') renderCategories();
      await fetchFilteredCatalog({ keepSelection });
    } catch (err) {
      if (disposed) return;
      state.loading = false;
      state.error = err?.message || String(err);
      if (state.activeSection === 'components') renderCatalogGrid();
    }
  }

  // ==================== EVENT LISTENERS ====================
  elSectionTabs.querySelectorAll('[data-section]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.section || 'components';
      if (next === state.activeSection) return;
      switchSection(next);
    });
  });

  elViewTabs.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.tab || 'all';
      if (next === state.activeTab) return;
      state.activeTab = next;
      syncViewTabUi();
      void fetchFilteredCatalog();
    });
  });

  elSearchInput.addEventListener('input', () => {
    state.searchQuery = elSearchInput.value;
    elSearchClear.classList.toggle('visible', Boolean(state.searchQuery.trim()));
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      void fetchFilteredCatalog();
    }, 180);
  });

  elSearchClear.addEventListener('click', () => {
    state.searchQuery = '';
    elSearchInput.value = '';
    elSearchClear.classList.remove('visible');
    void fetchFilteredCatalog();
  });

  elImportBtn.addEventListener('click', () => openImportModal());

  elTplSearchInput.addEventListener('input', () => {
    state.templateSearch = elTplSearchInput.value;
    elTplSearchClear.classList.toggle('visible', Boolean(state.templateSearch.trim()));
    if (templateSearchTimer) clearTimeout(templateSearchTimer);
    templateSearchTimer = setTimeout(() => {
      filterTemplatesLocal();
      ensureValidTemplateSelection();
      renderTemplatesGrid();
      renderTemplateInspector();
    }, 140);
  });

  elTplSearchClear.addEventListener('click', () => {
    state.templateSearch = '';
    elTplSearchInput.value = '';
    elTplSearchClear.classList.remove('visible');
    filterTemplatesLocal();
    ensureValidTemplateSelection();
    renderTemplatesGrid();
    renderTemplateInspector();
  });

  elCreateTplBtn.addEventListener('click', () => openTemplateModal(null));

  // Initial load (components + reusable plant templates in parallel)
  switchSection(state.activeSection);
  await Promise.all([reloadCatalog(), loadTemplates()]);
}
