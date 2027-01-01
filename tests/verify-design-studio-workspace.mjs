// Verification Suite: Design Studio Focus Workspace — Domain, Presentation, Adapters, Lifecycle & Isolation
// Zero external dependencies; runs directly on Node.js ESM.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const WS_DIR = path.join(ROOT, 'modules', 'design-studio', 'workspace');
const DOMAIN_PATH = path.join(WS_DIR, 'domain', 'studioLayoutState.js');
const SIDEBAR_PATH = path.join(WS_DIR, 'presentation', 'designToolSidebar.js');
const PILL_PATH = path.join(WS_DIR, 'presentation', 'floatingCanvasPill.js');
const DRAWER_PATH = path.join(WS_DIR, 'presentation', 'rightUtilityDrawer.js');
const PREVIEW_PATH = path.join(WS_DIR, 'presentation', 'clientPreviewOverlay.js');
const CSS_PATH = path.join(WS_DIR, 'presentation', 'studioWorkspace.css');
const SHELL_ADAPTER_PATH = path.join(WS_DIR, 'adapters', 'winccShellAdapter.js');
const AUTOFIT_ADAPTER_PATH = path.join(WS_DIR, 'adapters', 'canvasAutoFitAdapter.js');
const WORKSPACE_INDEX_PATH = path.join(WS_DIR, 'index.js');
const STUDIO_UI_INDEX_PATH = path.join(ROOT, 'modules', 'design-studio', 'ui', 'index.js');

const domain = await import(pathToFileURL(DOMAIN_PATH).href);
const { createDesignToolSidebar } = await import(pathToFileURL(SIDEBAR_PATH).href);
const { createFloatingCanvasPill } = await import(pathToFileURL(PILL_PATH).href);
const { createRightUtilityDrawer } = await import(pathToFileURL(DRAWER_PATH).href);
const { createClientPreviewOverlay } = await import(pathToFileURL(PREVIEW_PATH).href);
const { createWinccShellAdapter } = await import(pathToFileURL(SHELL_ADAPTER_PATH).href);
const { createCanvasAutoFitAdapter } = await import(pathToFileURL(AUTOFIT_ADAPTER_PATH).href);
const { mountStudioWorkspace } = await import(pathToFileURL(WORKSPACE_INDEX_PATH).href);

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  [FAIL] ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

function stripJsComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

// ==================== LIGHTWEIGHT ZERO-DEP DOM SHIM ====================
class FakeClassList {
  constructor(el) {
    this._el = el;
    this._set = new Set();
  }
  _syncFromString(str) {
    this._set = new Set(String(str || '').split(/\s+/).filter(Boolean));
  }
  _toString() {
    return Array.from(this._set).join(' ');
  }
  add(...tokens) {
    for (const t of tokens) if (t) this._set.add(String(t));
  }
  remove(...tokens) {
    for (const t of tokens) this._set.delete(String(t));
  }
  toggle(token, force) {
    const t = String(token);
    if (force === undefined) {
      if (this._set.has(t)) {
        this._set.delete(t);
        return false;
      }
      this._set.add(t);
      return true;
    }
    if (force) {
      this._set.add(t);
      return true;
    }
    this._set.delete(t);
    return false;
  }
  contains(token) {
    return this._set.has(String(token));
  }
}

function matchesSimpleSelector(el, selector) {
  const parts = String(selector || '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const part of parts) {
    let ok = true;
    let rest = part;

    // Attribute selectors e.g. [data-zone-id], [open], [role="tab"]
    const attrMatches = [...rest.matchAll(/\[([a-zA-Z0-9_-]+)(?:=["']?([^\]"']+)["']?)?\]/g)];
    for (const m of attrMatches) {
      const attrName = m[1];
      const attrVal = m[2];
      const actual = el.getAttribute(attrName);
      if (attrVal === undefined) {
        if (actual === null) ok = false;
      } else if (actual !== attrVal) {
        ok = false;
      }
      rest = rest.replace(m[0], '');
    }

    // Classes
    const classMatches = [...rest.matchAll(/\.([a-zA-Z0-9_-]+)/g)];
    for (const m of classMatches) {
      if (!el.classList.contains(m[1])) ok = false;
      rest = rest.replace(m[0], '');
    }

    // ID
    const idMatch = rest.match(/#([a-zA-Z0-9_-]+)/);
    if (idMatch) {
      if (el.id !== idMatch[1]) ok = false;
      rest = rest.replace(idMatch[0], '');
    }

    // Tag
    const tag = rest.trim().toLowerCase();
    if (tag && el.tagName.toLowerCase() !== tag) ok = false;

    if (ok) return true;
  }
  return false;
}

class FakeElement {
  constructor(tagName) {
    this.tagName = String(tagName || 'div').toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.attributes = new Map();
    this.classList = new FakeClassList(this);
    this.dataset = new Proxy({}, {
      get: (_t, prop) => {
        const attr = 'data-' + String(prop).replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
        return this.attributes.has(attr) ? this.attributes.get(attr) : undefined;
      },
      set: (_t, prop, val) => {
        const attr = 'data-' + String(prop).replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
        this.attributes.set(attr, String(val));
        return true;
      },
    });
    this.style = {};
    this._textContent = '';
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.type = '';
    this.title = '';
    this.listeners = new Map();
    this._rect = { width: 1200, height: 760, left: 0, top: 0 };
  }

  get id() {
    return this.attributes.get('id') || '';
  }
  set id(v) {
    this.attributes.set('id', String(v));
  }

  get className() {
    return this.classList._toString();
  }
  set className(v) {
    this.classList._syncFromString(v);
  }

  get textContent() {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }
  set textContent(v) {
    this._textContent = String(v ?? '');
    this.children = [];
  }

  get firstChild() {
    return this.children[0] || null;
  }

  get nextSibling() {
    if (!this.parentNode) return null;
    const idx = this.parentNode.children.indexOf(this);
    return idx >= 0 && idx + 1 < this.parentNode.children.length
      ? this.parentNode.children[idx + 1]
      : null;
  }

  get options() {
    return this.children.filter((c) => c.tagName === 'OPTION');
  }

  remove(index) {
    if (typeof index === 'number' && this.tagName === 'SELECT') {
      const opt = this.options[index];
      if (opt) opt.remove();
      return;
    }
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }

  appendChild(child) {
    if (!child) return child;
    if (child.tagName === '#DOCUMENT-FRAGMENT') {
      const kids = [...child.children];
      child.children = [];
      for (const k of kids) this.appendChild(k);
      return child;
    }
    if (child.parentNode) child.remove();
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  append(...nodes) {
    for (const n of nodes) this.appendChild(n);
  }

  insertBefore(newNode, refNode) {
    if (!refNode) return this.appendChild(newNode);
    if (newNode.parentNode) newNode.remove();
    const idx = this.children.indexOf(refNode);
    if (idx < 0) {
      return this.appendChild(newNode);
    }
    newNode.parentNode = this;
    this.children.splice(idx, 0, newNode);
    return newNode;
  }

  replaceChildren(...nodes) {
    for (const c of this.children) c.parentNode = null;
    this.children = [];
    for (const n of nodes) this.appendChild(n);
  }

  setAttribute(name, value) {
    const k = String(name);
    const v = String(value);
    if (k === 'class') this.className = v;
    this.attributes.set(k, v);
  }

  getAttribute(name) {
    const k = String(name);
    if (k === 'class') return this.className || null;
    return this.attributes.has(k) ? this.attributes.get(k) : null;
  }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }

  removeEventListener(type, fn) {
    this.listeners.get(type)?.delete(fn);
  }

  dispatchEvent(ev) {
    const event = {
      type: ev.type,
      target: ev.target || this,
      key: ev.key,
      stopped: false,
      defaultPrevented: false,
      stopPropagation() { this.stopped = true; },
      preventDefault() { this.defaultPrevented = true; },
      ...ev,
    };
    let cur = this;
    while (cur) {
      const set = cur.listeners.get(event.type);
      if (set) {
        for (const fn of Array.from(set)) {
          fn(event);
        }
      }
      if (event.stopped) break;
      cur = cur.parentNode;
    }
    return event;
  }

  click() {
    if (this.disabled) return;
    this.dispatchEvent({ type: 'click', target: this });
  }

  closest(selector) {
    let cur = this;
    while (cur) {
      if (matchesSimpleSelector(cur, selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  querySelectorAll(selector) {
    const out = [];
    const walk = (node) => {
      for (const c of node.children) {
        if (matchesSimpleSelector(c, selector)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  getBoundingClientRect() {
    return { ...this._rect };
  }

  countActiveListeners() {
    let total = 0;
    for (const set of this.listeners.values()) total += set.size;
    for (const c of this.children) total += c.countActiveListeners();
    return total;
  }
}

function createFakeDomEnv() {
  const head = new FakeElement('head');
  const body = new FakeElement('body');
  const docEl = new FakeElement('html');
  docEl.append(head, body);

  const windowListeners = new Map();
  const fakeDoc = {
    head,
    body,
    documentElement: docEl,
    createElement: (tag) => new FakeElement(tag),
    createElementNS: (_ns, tag) => new FakeElement(tag),
    createDocumentFragment: () => new FakeElement('#document-fragment'),
    getElementById: (id) => docEl.querySelector(`#${id}`),
    querySelector: (sel) => docEl.querySelector(sel),
    querySelectorAll: (sel) => docEl.querySelectorAll(sel),
  };

  const fakeWin = {
    __winccShell: null,
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      windowListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      const event = {
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        ...ev,
      };
      const set = windowListeners.get(event.type);
      if (set) {
        for (const fn of Array.from(set)) fn(event);
      }
      return event;
    },
    getListenerCount(type) {
      if (type) return windowListeners.get(type)?.size || 0;
      let n = 0;
      for (const set of windowListeners.values()) n += set.size;
      return n;
    },
  };

  return { fakeDoc, fakeWin };
}

function withFakeGlobals(env, fn) {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevRO = globalThis.ResizeObserver;
  const prevRAF = globalThis.requestAnimationFrame;
  const prevCAF = globalThis.cancelAnimationFrame;

  globalThis.document = env.fakeDoc;
  globalThis.window = env.fakeWin;
  if (env.ResizeObserver !== undefined) globalThis.ResizeObserver = env.ResizeObserver;
  if (env.requestAnimationFrame !== undefined) globalThis.requestAnimationFrame = env.requestAnimationFrame;
  if (env.cancelAnimationFrame !== undefined) globalThis.cancelAnimationFrame = env.cancelAnimationFrame;

  const restore = () => {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.ResizeObserver = prevRO;
    globalThis.requestAnimationFrame = prevRAF;
    globalThis.cancelAnimationFrame = prevCAF;
  };

  try {
    const result = fn();
    if (result && typeof result.then === 'function') {
      return result.finally(restore);
    }
    restore();
    return result;
  } catch (err) {
    restore();
    throw err;
  }
}

console.log('=== MERGE AI SCADA SYSTEM BUILDER — Design Studio Focus Workspace Verification ===');

// ==================== SECTION 1: ARCHITECTURAL PURITY ====================
await test('01 Domain purity: studioLayoutState.js has zero DOM, window, imports, or external deps', () => {
  const code = stripJsComments(fs.readFileSync(DOMAIN_PATH, 'utf8'));
  assert.equal(/^\s*import\s+/m.test(code), false, 'Domain must have zero import statements');
  assert.equal(/\bimport\s*\(/.test(code), false, 'Domain must have zero dynamic imports');
  assert.equal(/\brequire\s*\(/.test(code), false, 'Domain must have zero require() calls');
  assert.equal(
    /\b(window|document|HTMLElement|SVGElement|fetch|localStorage|sessionStorage|ResizeObserver|MutationObserver|requestAnimationFrame|process|Buffer)\b/.test(code),
    false,
    'Domain must have zero DOM/browser/Node globals'
  );
  assert.equal(Object.isFrozen(domain.LEFT_SIDEBAR_TABS), true);
  assert.equal(Object.isFrozen(domain.RIGHT_DRAWER_TABS), true);
  assert.equal(Object.isFrozen(domain.STUDIO_SIDEBAR_SECTIONS), true);
  assert.equal(Object.isFrozen(domain.ISA101_SAFE_HEADER_DEFAULTS), true);
});

await test('02 Presentation purity: workspace/presentation/*.js has zero API/fetch/store/innerHTML/business logic', () => {
  const files = [SIDEBAR_PATH, PILL_PATH, DRAWER_PATH, PREVIEW_PATH];
  for (const fp of files) {
    const code = stripJsComments(fs.readFileSync(fp, 'utf8'));
    const base = path.basename(fp);
    assert.equal(/\bfetch\s*\(/.test(code), false, `${base} must not call fetch()`);
    assert.equal(/\/api\//.test(code), false, `${base} must not reference /api/`);
    assert.equal(/\.innerHTML\s*=/.test(code), false, `${base} must not use unsafe innerHTML`);
    assert.equal(/\b(createStudioStore|createStudioApi|localStorage|sessionStorage|eval|Function)\b/.test(code), false, `${base} must not depend on store/API/storage/eval`);
    const imports = [...code.matchAll(/^\s*import\s+[\s\S]*?from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    for (const spec of imports) {
      assert.ok(spec.startsWith('../domain/'), `${base} may only import from ../domain/, found: ${spec}`);
    }
  }
});

// ==================== SECTION 2: DOMAIN STATE MACHINE & GEOMETRY ====================
await test('03 Pure domain reducer: left tabs, right drawer mutual exclusion, accordion sections & Client Preview snapshot/restore', () => {
  let s = domain.createInitialLayoutState();
  assert.equal(s.focusMode, true);
  assert.equal(s.leftTab, 'design-tool');
  assert.equal(s.leftCollapsed, false);
  assert.equal(s.rightDrawer, 'none');
  assert.equal(s.clientPreview, false);
  assert.equal(Object.isFrozen(s), true);
  assert.equal(Object.isFrozen(s.collapsedSections), true);

  // Toggle active left tab collapses cleanly
  s = domain.reduceLayoutState(s, { type: 'SET_LEFT_TAB', tab: 'design-tool', toggleIfActive: true });
  assert.equal(s.leftCollapsed, true);
  // Switching to 'tree' re-expands
  s = domain.reduceLayoutState(s, { type: 'SET_LEFT_TAB', tab: 'tree' });
  assert.equal(s.leftTab, 'tree');
  assert.equal(s.leftCollapsed, false);

  // Right drawer mutual exclusion + toggle off
  s = domain.reduceLayoutState(s, { type: 'SET_RIGHT_DRAWER', tab: 'lib', toggle: true });
  assert.equal(s.rightDrawer, 'lib');
  s = domain.reduceLayoutState(s, { type: 'SET_RIGHT_DRAWER', tab: 'insp', toggle: true });
  assert.equal(s.rightDrawer, 'insp');
  s = domain.reduceLayoutState(s, { type: 'SET_RIGHT_DRAWER', tab: 'insp', toggle: true });
  assert.equal(s.rightDrawer, 'none');

  // Open 'lib' and collapse a section, then enter Client Preview
  s = domain.reduceLayoutState(s, { type: 'SET_RIGHT_DRAWER', tab: 'lib' });
  s = domain.reduceLayoutState(s, { type: 'TOGGLE_SECTION', sectionId: 'build' });
  assert.equal(s.collapsedSections.build, true);

  s = domain.reduceLayoutState(s, { type: 'SET_CLIENT_PREVIEW', enabled: true });
  assert.equal(s.clientPreview, true);
  assert.equal(s.leftCollapsed, true);
  assert.equal(s.rightDrawer, 'none');
  assert.deepEqual(s.prePreviewSnapshot, { leftTab: 'tree', leftCollapsed: false, rightDrawer: 'lib' });

  // Exit Client Preview restores exact prior sidebar tab, collapse state, and right drawer
  s = domain.reduceLayoutState(s, { type: 'SET_CLIENT_PREVIEW', enabled: false });
  assert.equal(s.clientPreview, false);
  assert.equal(s.prePreviewSnapshot, null);
  assert.equal(s.leftTab, 'tree');
  assert.equal(s.leftCollapsed, false);
  assert.equal(s.rightDrawer, 'lib');
  assert.equal(s.collapsedSections.build, true);

  // Unknown / invalid actions are immutable no-ops
  const same = domain.reduceLayoutState(s, { type: 'NON_EXISTENT' });
  assert.equal(same, s);
  const sameSec = domain.reduceLayoutState(s, { type: 'TOGGLE_SECTION', sectionId: 'unknown' });
  assert.equal(sameSec, s);
});

await test('04 Pure geometry: computeClientSafeHeaderBand & shouldAutoFitOnResize thresholds', () => {
  const fhdDesktop = domain.computeClientSafeHeaderBand({ targetHeight: 1080, scaledHeight: 540, inputProfile: 'desktop' });
  assert.equal(fhdDesktop.logicalHeaderPx, 60); // round(1080 * 0.056) = 60
  assert.equal(fhdDesktop.renderedBandPx, 30);

  const compactTouch = domain.computeClientSafeHeaderBand({ targetHeight: 768, scaledHeight: 768, inputProfile: 'touch' });
  assert.equal(compactTouch.logicalHeaderPx, 54); // touch minimum floor
  assert.equal(compactTouch.renderedBandPx, 54);

  const uhd4k = domain.computeClientSafeHeaderBand({ targetHeight: 2160, scaledHeight: 1080, inputProfile: 'desktop' });
  assert.equal(uhd4k.logicalHeaderPx, 72); // capped at maxHeightPx
  assert.equal(uhd4k.renderedBandPx, 36);

  // Resize threshold guard
  assert.equal(domain.shouldAutoFitOnResize(null, { width: 800, height: 600 }), true);
  assert.equal(domain.shouldAutoFitOnResize({ width: 800, height: 600 }, { width: 0, height: 0 }), false);
  assert.equal(domain.shouldAutoFitOnResize({ width: 800, height: 600 }, { width: 803, height: 602 }), false);
  assert.equal(domain.shouldAutoFitOnResize({ width: 800, height: 600 }, { width: 806, height: 600 }), true);
  assert.equal(domain.shouldAutoFitOnResize({ width: 0, height: 0 }, { width: 900, height: 600 }), true);
});

// ==================== SECTION 3: PRESENTATION COMPONENTS & LIFECYCLE ====================
await test('05 DesignToolSidebar: 6 sections, 0 vs N zones, main vs zone view, floor reconciliation & clean dispose', () => {
  const env = createFakeDomEnv();
  withFakeGlobals(env, () => {
    const host = env.fakeDoc.createElement('div');
    const events = [];
    const sidebar = createDesignToolSidebar(host, {
      onToggleSection: (id) => events.push(['sec', id]),
      onMainViewMode: (m) => events.push(['mainMode', m]),
      onViewMode: (m) => events.push(['viewMode', m]),
      onToggleSafeFrame: (v) => events.push(['safeFrame', v]),
      onFloorFilter: (id) => events.push(['floor', id]),
      onValidate: () => events.push(['validate']),
    });

    assert.equal(host.querySelectorAll('.ds-ws-sec').length, 6, 'Must render all 6 accordion sections');

    // Sync 0 zones -> Cards|Components toggle hidden
    sidebar.sync({ isMainView: true, zoneCount: 0, viewMode: '2d', allowedViews: { '2d': true, '3d': false, split: false } });
    const segs = host.querySelectorAll('.ds-ws-seg');
    assert.equal(segs[0].hidden, true, 'Main view mode toggle must hide when zoneCount === 0');
    const btn3d = host.querySelector('button[data-value="3d"]');
    assert.equal(btn3d.disabled, true, 'Disallowed 3D view button must be disabled');

    // Sync N zones + floors
    sidebar.sync({
      isMainView: true,
      zoneCount: 4,
      mainViewMode: 'components',
      layers: [{ id: 'f1', name: 'Ground', elevationM: 0 }, { id: 'f2', name: 'Mezzanine', elevationM: 4.5 }],
      activeLayerId: 'f2',
      showSafeFrame: true,
      validationStatus: 'invalid',
    });
    assert.equal(segs[0].hidden, false, 'Main view mode toggle must show when zoneCount > 0');
    const selects = host.querySelectorAll('select');
    const floorSel = selects[1];
    assert.equal(floorSel.options.length, 3);
    assert.equal(floorSel.value, 'f2');
    assert.ok(host.querySelector('.ds-ws-btn-danger'), 'Invalid validation report should highlight Validate button');

    // Switch to active Zone view -> hides main wrap, shows detail wrap & floor note
    sidebar.sync({ isMainView: false, zoneCount: 4, activeZoneName: 'Chiller Hall', isZonePublished: true });
    assert.equal(host.querySelector('.ds-ws-zone-pill').textContent, 'Chiller Hall');

    // Click accordion header
    host.querySelector('.ds-ws-sec-head').click();
    assert.deepEqual(events[0], ['sec', 'zones']);

    sidebar.dispose();
    assert.equal(host.children.length, 0, 'dispose() must remove sidebar root from host');
  });
});

await test('06 FloatingCanvasPill: stops canvas event bubbling, syncs zoom/toggles/live-mode & disposes cleanly', () => {
  const env = createFakeDomEnv();
  withFakeGlobals(env, () => {
    const stage = env.fakeDoc.createElement('section');
    let stagePointerBubbles = 0;
    stage.addEventListener('pointerdown', () => { stagePointerBubbles += 1; });

    const calls = [];
    const pill = createFloatingCanvasPill(stage, {
      onUndo: () => calls.push('undo'),
      onRedo: () => calls.push('redo'),
      onTogglePan: () => calls.push('pan'),
      onToggleGrid: () => calls.push('grid'),
      onToggleSnap: () => calls.push('snap'),
      onZoomIn: () => calls.push('zoom-in'),
      onZoomOut: () => calls.push('zoom-out'),
      onFit: () => calls.push('fit'),
    });

    const root = stage.querySelector('.ds-ws-float-pill');
    assert.ok(root);

    // Bubbling guard
    root.dispatchEvent({ type: 'pointerdown' });
    assert.equal(stagePointerBubbles, 0, 'Pill must stop pointerdown propagation to canvas');

    pill.sync({ visible: true, isLive: false, canUndo: true, canRedo: false, panActive: true, gridActive: true, snapActive: true, zoomPct: 145 });
    assert.equal(root.querySelector('.ds-ws-pill-zoom').textContent, '145%');
    assert.equal(root.querySelector('[data-pill-action="undo"]').disabled, false);
    assert.equal(root.querySelector('[data-pill-action="redo"]').disabled, true);
    assert.equal(root.querySelector('[data-pill-action="pan"]').classList.contains('is-active'), true);

    root.querySelector('[data-pill-action="undo"]').click();
    root.querySelector('[data-pill-action="fit"]').click();
    assert.deepEqual(calls, ['undo', 'fit']);

    // Live mode disables undo/redo/snap
    pill.sync({ visible: true, isLive: true, canUndo: true, canRedo: true, snapActive: true, zoomPct: 100 });
    assert.equal(root.querySelector('[data-pill-action="undo"]').disabled, true);
    assert.equal(root.querySelector('[data-pill-action="snap"]').disabled, true);

    // Hidden mode
    pill.sync({ visible: false });
    assert.equal(root.hidden, true);

    pill.dispose();
    assert.equal(stage.children.length, 0);
  });
});

await test('07 RightUtilityDrawer: hosts Lib/Insp mutually exclusively & restores exact DOM origin on dispose()', () => {
  const env = createFakeDomEnv();
  withFakeGlobals(env, () => {
    const workspace = env.fakeDoc.createElement('div');
    const libDock = env.fakeDoc.createElement('aside');
    libDock.id = 'dsLibDock';
    const stage = env.fakeDoc.createElement('section');
    stage.id = 'dsStage';
    const inspDock = env.fakeDoc.createElement('aside');
    inspDock.id = 'dsInspDock';
    workspace.append(libDock, stage, inspDock);

    const selected = [];
    let closed = 0;
    const drawer = createRightUtilityDrawer(workspace, {
      libDockEl: libDock,
      inspDockEl: inspDock,
      onSelectTab: (t) => selected.push(t),
      onClose: () => { closed += 1; },
    });

    // Docks should now be mounted inside drawer panes
    assert.equal(libDock.parentNode.dataset.drawerPane, 'lib');
    assert.equal(inspDock.parentNode.dataset.drawerPane, 'insp');

    drawer.sync({ activeTab: 'lib', disabled: false });
    assert.equal(libDock.parentNode.hidden, false);
    assert.equal(inspDock.parentNode.hidden, true);
    assert.equal(workspace.querySelector('.ds-ws-right-drawer').classList.contains('is-open'), true);

    drawer.sync({ activeTab: 'insp', disabled: false });
    assert.equal(libDock.parentNode.hidden, true);
    assert.equal(inspDock.parentNode.hidden, false);

    // Rail & close button callbacks
    workspace.querySelector('[data-rail-tab="lib"]').click();
    workspace.querySelector('.ds-ws-right-drawer-close').click();
    assert.deepEqual(selected, ['lib']);
    assert.equal(closed, 1);

    // Client Preview disables drawer & rail
    drawer.sync({ activeTab: 'insp', disabled: true });
    assert.equal(workspace.querySelector('.ds-ws-right-rail').hidden, true);
    assert.equal(workspace.querySelector('.ds-ws-right-drawer').hidden, true);

    // Dispose must restore #dsLibDock and #dsInspDock in their exact original order [lib, stage, insp]
    drawer.dispose();
    assert.deepEqual(
      workspace.children.map((c) => c.id),
      ['dsLibDock', 'dsStage', 'dsInspDock'],
      'dispose() must restore original dock order cleanly'
    );
  });
});

await test('08 ClientPreviewOverlay: prepends above stage, renders alarms/zones/SSE & triggers zone select + exit', () => {
  const env = createFakeDomEnv();
  withFakeGlobals(env, () => {
    const stage = env.fakeDoc.createElement('section');
    const panes = env.fakeDoc.createElement('div');
    panes.id = 'dsStagePanes';
    stage.appendChild(panes);

    const pickedZones = [];
    let exited = 0;
    const overlay = createClientPreviewOverlay(stage, {
      onSelectZone: (z) => pickedZones.push(z),
      onExitPreview: () => { exited += 1; },
    });

    assert.equal(stage.firstChild.className, 'ds-ws-client-bar', 'Overlay header must prepend before stage panes');
    assert.equal(stage.firstChild.hidden, true, 'Must stay hidden until visible:true');

    overlay.sync({
      visible: true,
      zones: [
        { id: 'z1', name: 'Boiler Room', active: false, hasAlarm: true },
        { id: 'z2', name: 'Pump Bay', active: true, hasAlarm: false },
      ],
      activeZoneId: 'z2',
      alarmSummary: { critical: 2, warning: 1 },
      displayProfileLabel: '16:9 · 1920×1080',
      sseStatus: 'connected',
    });

    const bar = stage.firstChild;
    assert.equal(bar.hidden, false);
    const tabs = bar.querySelectorAll('.ds-ws-client-zone-tab');
    assert.equal(tabs.length, 3, 'Should prepend Overview + 2 zones');
    assert.equal(tabs[0].dataset.zoneId, 'main');
    assert.equal(tabs[1].classList.contains('has-alarm'), true);
    assert.equal(tabs[2].classList.contains('is-active'), true);
    assert.equal(bar.querySelectorAll('.ds-ws-client-alarm-pill').length, 2);
    assert.equal(bar.querySelector('.ds-ws-client-sse').classList.contains('is-connected'), true);

    tabs[1].click();
    bar.querySelector('.ds-ws-client-exit-btn').click();
    assert.deepEqual(pickedZones, ['z1']);
    assert.equal(exited, 1);

    overlay.dispose();
    assert.deepEqual(stage.children, [panes]);
  });
});

// ==================== SECTION 4: ADAPTERS & WORKSPACE INTEGRATION ====================
await test('09 WinccShellAdapter: graceful no-shell degradation, ownerId lifecycle & listener cleanup', () => {
  const env = createFakeDomEnv();
  withFakeGlobals(env, () => {
    // 1. Without window.__winccShell
    const offlineAdapter = createWinccShellAdapter({});
    assert.equal(offlineAdapter.isAvailable(), false);
    assert.equal(offlineAdapter.enterFocus(), null);
    offlineAdapter.updateFocusState({ breadcrumb: 'Test' });
    offlineAdapter.dispose();

    // 2. With mock window.__winccShell
    const hostEl = env.fakeDoc.createElement('div');
    const layoutListeners = new Set();
    let exitArgs = [];
    let previewEvents = 0;

    env.fakeWin.__winccShell = {
      enterDesignFocus(opts) {
        this._cbs = opts;
        return { ownerId: 'owner-42', designToolHostEl: hostEl };
      },
      exitDesignFocus(ownerId) {
        exitArgs.push(ownerId);
      },
      updateDesignFocusState() {},
      setDesignSidebarTab() {},
      setSidebarCollapsed() {},
      onSidebarLayoutChange(fn) {
        layoutListeners.add(fn);
        return () => layoutListeners.delete(fn);
      },
    };

    const adapter = createWinccShellAdapter({
      onToggleClientPreview: () => { previewEvents += 1; },
    });
    assert.equal(adapter.isAvailable(), true);
    assert.equal(adapter.enterFocus({ initialTab: 'design-tool' }), hostEl);
    adapter.onSidebarLayoutChange(() => {});
    assert.equal(layoutListeners.size, 1);

    env.fakeWin.__winccShell._cbs.onToggleClientPreview(true);
    assert.equal(previewEvents, 1);

    adapter.dispose();
    assert.deepEqual(exitArgs, ['owner-42']);
    assert.equal(layoutListeners.size, 0, 'dispose() must unsubscribe all layout listeners');

    // Post-dispose guarded callbacks must be ignored
    env.fakeWin.__winccShell._cbs.onToggleClientPreview(false);
    assert.equal(previewEvents, 1, 'Post-dispose shell callbacks must be ignored');
  });
});

await test('10 CanvasAutoFitAdapter: ignores subpixel jitter, refits on >=6px delta & cleans up ResizeObserver on dispose()', async () => {
  let roCallback = null;
  let roDisconnected = false;
  class MockResizeObserver {
    constructor(cb) { roCallback = cb; }
    observe() {}
    disconnect() { roDisconnected = true; }
  }

  const env = createFakeDomEnv();
  env.ResizeObserver = MockResizeObserver;
  env.requestAnimationFrame = (fn) => setTimeout(fn, 0);
  env.cancelAnimationFrame = (id) => clearTimeout(id);

  await withFakeGlobals(env, async () => {
    const el = env.fakeDoc.createElement('div');
    el._rect = { width: 1000, height: 700 };

    let fits = 0;
    let resizes3d = 0;
    const adapter = createCanvasAutoFitAdapter({
      observeEl: el,
      settleMs: 15,
      onResize3d: () => { resizes3d += 1; },
      onAutoFit: () => { fits += 1; },
    });

    // Subpixel jitter (3px) must NOT auto-fit
    el._rect = { width: 1003, height: 700 };
    roCallback();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(fits, 0, 'Subpixel 3px jitter must not trigger auto-fit');
    assert.ok(resizes3d >= 1, '3D resize should still run');

    // Real sidebar/drawer layout delta (264px) MUST auto-fit
    el._rect = { width: 736, height: 700 };
    roCallback();
    await new Promise((r) => setTimeout(r, 45));
    assert.equal(fits, 1, 'Layout delta >= 6px must trigger auto-fit');

    // Dispose disconnects ResizeObserver & cancels pending timers
    el._rect = { width: 1100, height: 700 };
    roCallback();
    adapter.dispose();
    assert.equal(roDisconnected, true, 'ResizeObserver must disconnect on dispose()');
    await new Promise((r) => setTimeout(r, 45));
    assert.equal(fits, 1, 'Disposed adapter must never fire late auto-fit timers');
  });
});

await test('11 Workspace Integration: full focus lifecycle, non-mutating pos2d, Escape preview exit & zero listener leaks', async () => {
  class MockResizeObserver {
    observe() {}
    disconnect() {}
  }
  const env = createFakeDomEnv();
  env.ResizeObserver = MockResizeObserver;
  env.requestAnimationFrame = (fn) => setTimeout(fn, 0);
  env.cancelAnimationFrame = (id) => clearTimeout(id);

  await withFakeGlobals(env, async () => {
    const rootEl = env.fakeDoc.createElement('div');
    const workspaceEl = env.fakeDoc.createElement('div');
    const libDockEl = env.fakeDoc.createElement('aside');
    const stageEl = env.fakeDoc.createElement('section');
    const stagePanesEl = env.fakeDoc.createElement('div');
    const inspDockEl = env.fakeDoc.createElement('aside');
    stageEl.appendChild(stagePanesEl);
    workspaceEl.append(libDockEl, stageEl, inspDockEl);
    rootEl.appendChild(workspaceEl);
    env.fakeDoc.body.appendChild(rootEl);

    const designToolHostEl = env.fakeDoc.createElement('div');
    env.fakeDoc.body.appendChild(designToolHostEl);

    let shellExited = false;
    let focusCallbacks = null;
    const shellLayoutSubs = new Set();
    env.fakeWin.__winccShell = {
      enterDesignFocus(cbs) {
        focusCallbacks = cbs;
        return { ownerId: 'ws-owner-1', designToolHostEl };
      },
      exitDesignFocus(ownerId) {
        if (ownerId === 'ws-owner-1') shellExited = true;
      },
      updateDesignFocusState() {},
      setDesignSidebarTab() {},
      setSidebarCollapsed() {},
      onSidebarLayoutChange(fn) {
        shellLayoutSubs.add(fn);
        return () => shellLayoutSubs.delete(fn);
      },
    };

    const origNode = Object.freeze({ nodeId: 'n1', pos2d: Object.freeze({ x: 320, y: 180, width: 120, height: 90 }) });
    const store = {
      state: {
        studioMode: 'edit',
        viewMode: '2d',
        showLibDock: true,
        showInspDock: true,
        showGrid: true,
        snapToGrid: true,
        autoSync2d3d: true,
        activeZoneId: 'main',
        mainViewMode: 'components',
        activeLayerId: 'all',
        sseStatus: 'connected',
        selectedNodeId: 'n1',
        displayProfile: { width: 1920, height: 1080, aspectRatio: '16:9', showSafeFrame: true },
        designFeature: { viewMode: 'both' },
        scene: { id: 'sc1', isaProfile: 'isa101_high_perf', layers: [], nodes: [origNode] },
        evaluatedNodes: new Map(),
      },
      getZones: () => [{ zoneId: 'z1', name: 'Zone A', publishedToMain: true }],
      getActiveZone: () => null,
      getZoneNodes: () => [origNode],
      setStudioMode(m) { this.state.studioMode = m; },
      setSelection(sel) { this.state.selectedNodeId = sel?.nodeId || null; },
      canUndo: () => true,
      canRedo: () => false,
    };

    let fitCalls = 0;
    const viewListeners = new Set();
    const canvas2d = {
      fitToPlant() { fitCalls += 1; },
      getViewState: () => ({ zoomPct: 100, panMode: false }),
      onViewChange(fn) {
        viewListeners.add(fn);
        return () => viewListeners.delete(fn);
      },
    };

    const ws = mountStudioWorkspace({
      rootEl,
      workspaceEl,
      stageEl,
      stagePanesEl,
      libDockEl,
      inspDockEl,
      store,
      canvas2d,
      getViewport3d: () => ({ resize() {} }),
      isViewModeAllowed: () => true,
      isZoneCardsViewActive: () => false,
    });

    assert.equal(rootEl.classList.contains('ds-focus-layout'), true);
    assert.equal(store.state.showLibDock, false);
    assert.equal(store.state.showInspDock, false);
    assert.equal(viewListeners.size, 1);
    assert.equal(shellLayoutSubs.size, 1);
    assert.equal(env.fakeWin.getListenerCount('keydown'), 1);

    // Enter Client Preview via host shell callback -> forces live mode & clears selection
    focusCallbacks.onToggleClientPreview(true);
    assert.equal(ws.isClientPreview(), true);
    assert.equal(store.state.studioMode, 'live');
    assert.equal(rootEl.classList.contains('ds-client-preview'), true);

    // Escape while a modal is open must NOT exit Client Preview
    const fakeModal = env.fakeDoc.createElement('div');
    fakeModal.className = 'ds-modal-backdrop';
    env.fakeDoc.body.appendChild(fakeModal);
    env.fakeWin.dispatchEvent({ type: 'keydown', key: 'Escape' });
    assert.equal(ws.isClientPreview(), true, 'Escape must not exit Client Preview while a modal is open');
    fakeModal.remove();

    // Escape with no modal exits Client Preview & restores Edit mode
    env.fakeWin.dispatchEvent({ type: 'keydown', key: 'Escape' });
    assert.equal(ws.isClientPreview(), false);
    assert.equal(store.state.studioMode, 'edit');
    assert.equal(rootEl.classList.contains('ds-client-preview'), false);

    // Verify auto-fit never mutates node pos2d
    await new Promise((r) => setTimeout(r, 110));
    assert.ok(fitCalls >= 1);
    assert.deepEqual(origNode.pos2d, { x: 320, y: 180, width: 120, height: 90 });

    // Dispose cleans up EVERY hook, class, listener, and restores docks
    ws.dispose();
    assert.equal(shellExited, true);
    assert.equal(viewListeners.size, 0);
    assert.equal(shellLayoutSubs.size, 0);
    assert.equal(env.fakeWin.getListenerCount('keydown'), 0);
    assert.equal(rootEl.classList.contains('ds-focus-layout'), false);
    assert.equal(rootEl.classList.contains('ds-client-preview'), false);
    assert.equal(rootEl.classList.contains('ds-right-drawer-open'), false);
    assert.deepEqual(workspaceEl.children, [libDockEl, stageEl, inspDockEl]);
  });
});

await test('12 Standalone Operator Runtime isolation: isOperatorOnly never mounts Focus Workspace', () => {
  const uiSrc = fs.readFileSync(STUDIO_UI_INDEX_PATH, 'utf8');
  const cssSrc = fs.readFileSync(CSS_PATH, 'utf8');
  assert.ok(
    /if\s*\(\s*!isOperatorOnly\s*\)\s*\{\s*studioWorkspace\s*=\s*mountStudioWorkspace\(/.test(uiSrc),
    'mountStudioWorkspace must be strictly gated behind if (!isOperatorOnly)'
  );
  assert.equal(
    /\.ds-operator-mode\b/.test(stripJsComments(cssSrc)),
    false,
    'studioWorkspace.css must not override .ds-operator-mode rules'
  );
});

await test('13 QA Regression Guards: Live-mode authoring locks, 3D head visibility & Client Preview 1Hz DOM stability', () => {
  const cssSrc = stripJsComments(fs.readFileSync(CSS_PATH, 'utf8'));
  assert.ok(
    /\.ds-root\.ds-focus-layout\s+\.ds-pane-2d\s+\.ds-viewport-head/.test(cssSrc),
    'Focus layout must only hide 2D viewport head so 3D viewport controls remain accessible'
  );
  assert.ok(
    /\.ds-root\.ds-client-preview\s+#dsZcAddZoneBtn/.test(cssSrc),
    'Client Preview must hide Zone Cards authoring buttons'
  );

  const env = createFakeDomEnv();
  withFakeGlobals(env, () => {
    // Live-mode sidebar lock + Cards-mode floor note
    const sbHost = env.fakeDoc.createElement('div');
    const sidebar = createDesignToolSidebar(sbHost, {});
    sidebar.sync({ isMainView: true, isCardsView: true, zoneCount: 2, studioMode: 'live' });
    const btns = sbHost.querySelectorAll('button.ds-ws-btn');
    const saveRevBtn = btns.find((b) => b.textContent === 'Save Rev');
    const tplBtn = btns.find((b) => b.textContent === 'Templates');
    const autoBuildBtn = btns.find((b) => b.textContent.includes('AI Auto-Build'));
    assert.equal(saveRevBtn.disabled, true, 'Save Rev must be disabled in Live Monitor mode');
    assert.equal(tplBtn.disabled, true, 'Templates must be disabled in Live Monitor mode');
    assert.equal(autoBuildBtn.disabled, true, 'AI Auto-Build must be disabled in Live Monitor mode');
    const floorNote = sbHost.querySelector('.ds-ws-muted-note');
    assert.equal(floorNote.hidden, false, 'Floor picker note must show when in Cards view');
    sidebar.dispose();

    // ClientPreviewOverlay 1Hz DOM stability (same zone/alarm state must preserve exact button instances)
    const stage = env.fakeDoc.createElement('section');
    const overlay = createClientPreviewOverlay(stage, {});
    const snap = {
      visible: true,
      zones: [{ id: 'z1', name: 'WTP', active: true, hasAlarm: false }],
      activeZoneId: 'z1',
      alarmSummary: { critical: 0, warning: 1 },
      displayProfileLabel: '16:9 · 1920×1080',
      sseStatus: 'connected',
    };
    overlay.sync(snap);
    const firstZoneBtnRef = stage.querySelectorAll('.ds-ws-client-zone-tab')[1];
    overlay.sync({ ...snap });
    const secondZoneBtnRef = stage.querySelectorAll('.ds-ws-client-zone-tab')[1];
    assert.equal(firstZoneBtnRef, secondZoneBtnRef, '1Hz SSE sync with unchanged zones must not recreate DOM nodes');
    overlay.dispose();
  });
});

await test('14 QA Regression Guards: settleMs:0 honored & manual camera preserved during resize', async () => {
  const env = createFakeDomEnv();
  let roCallback = null;
  env.ResizeObserver = class MockRO {
    constructor(cb) { roCallback = cb; }
    observe() {}
    disconnect() {}
  };
  env.requestAnimationFrame = (fn) => setTimeout(fn, 0);
  env.cancelAnimationFrame = (id) => clearTimeout(id);

  await withFakeGlobals(env, async () => {
    const el = env.fakeDoc.createElement('div');
    el._rect = { width: 1000, height: 600 };
    let fitCount = 0;
    let manual = false;
    const adapter = createCanvasAutoFitAdapter({
      observeEl: el,
      settleMs: 0,
      shouldSkip: () => manual,
      onAutoFit: () => { fitCount += 1; },
    });

    // Manual camera active -> resize must NOT hijack zoom/pan
    manual = true;
    el._rect = { width: 1200, height: 600 };
    roCallback();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(fitCount, 0, 'Manual camera must suppress ResizeObserver auto-fit');

    // Manual camera cleared + settleMs:0 -> refits promptly
    manual = false;
    el._rect = { width: 1300, height: 600 };
    roCallback();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(fitCount, 1, 'Explicit settleMs:0 must allow prompt auto-fit when manual camera is false');
    adapter.dispose();
  });
});

await test('15 Browser ESM Graph Guard: design-studio/ui.js transitive imports contain ZERO .mjs files and all resolve on disk', () => {
  const entry = 'modules/design-studio/ui.js';
  const visited = new Set();
  const broken = [];
  const forbiddenMjs = [];
  const importRe = /\b(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;

  function walk(rel) {
    const norm = rel.replace(/\\/g, '/');
    if (visited.has(norm)) return;
    visited.add(norm);
    const full = path.join(ROOT, norm);
    if (!fs.existsSync(full)) {
      broken.push(norm);
      return;
    }
    const code = stripJsComments(fs.readFileSync(full, 'utf8'));
    for (const m of code.matchAll(importRe)) {
      const spec = m[1];
      if (!spec.startsWith('.')) continue;
      const next = path.posix.normalize(path.posix.join(path.posix.dirname(norm), spec));
      if (next.endsWith('.mjs')) {
        forbiddenMjs.push(`${norm} -> ${next}`);
      }
      walk(next);
    }
  }

  walk(entry);
  assert.ok(visited.size >= 15, `Expected full Design Studio UI graph (>=15 files), found ${visited.size}`);
  assert.deepEqual(broken, [], `Missing transitive browser modules: ${broken.join(', ')}`);
  assert.deepEqual(forbiddenMjs, [], `Browser UI graph must NEVER import .mjs (blocked by HTTP 404/403): ${forbiddenMjs.join(', ')}`);
});

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  process.exit(1);
}
