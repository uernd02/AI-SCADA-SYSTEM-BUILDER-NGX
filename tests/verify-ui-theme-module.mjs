// Automated Verification & Architecture Audit Suite for modules/ui-theme/
// Verifies:
//   1. Clean Layer Isolation & Zero Dependency Audit
//   2. Domain, Infrastructure, Application (ThemeService), Presentation & Bootstrap Unit Tests
//   3. CSS Scope & Completeness Audit (imports, strict [data-ui-skin="..."] scoping, balanced braces)
//   4. Host Integration & Syntax Verification (index.html, manifest.json, node --check)
//
// Zero external dependencies — Node.js built-ins ONLY.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const MODULE_DIR = path.join(ROOT, 'modules', 'ui-theme');

const EXPECTED_THEMES = [
  { id: 'default', basePolarity: 'auto' },
  { id: 'tia-portal', basePolarity: 'light' },
  { id: 'wincc-unified', basePolarity: 'dark' },
  { id: 'ignition-designer', basePolarity: 'dark' },
  { id: 'aveva-intouch', basePolarity: 'light' },
];

const EXPECTED_CSS_FILES = [
  'base-dropdown.css',
  'skin-tia-portal.css',
  'skin-wincc-unified.css',
  'skin-ignition-designer.css',
  'skin-aveva-intouch.css',
];

const SKIN_CSS_FILES = [
  { file: 'skin-tia-portal.css', skinId: 'tia-portal' },
  { file: 'skin-wincc-unified.css', skinId: 'wincc-unified' },
  { file: 'skin-ignition-designer.css', skinId: 'ignition-designer' },
  { file: 'skin-aveva-intouch.css', skinId: 'aveva-intouch' },
];

const results = [];

async function runCheck(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, passed: true, detail: detail ?? 'OK' });
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    results.push({ name, passed: false, error: message });
    console.error(`FAIL  ${name} — ${message}`);
  }
}

function listFilesRecursive(dir, extFilter) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(full, extFilter));
    } else if (!extFilter || full.endsWith(extFilter)) {
      out.push(full);
    }
  }
  return out.sort();
}

function stripJsComments(source) {
  let out = '';
  let i = 0;
  let state = 'code'; // 'code' | 'single' | 'double' | 'template' | 'lineComment' | 'blockComment'
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (state === 'code') {
      if (ch === '/' && next === '/') {
        state = 'lineComment';
        i += 2;
      } else if (ch === '/' && next === '*') {
        state = 'blockComment';
        i += 2;
      } else if (ch === "'") {
        state = 'single';
        out += ch;
        i += 1;
      } else if (ch === '"') {
        state = 'double';
        out += ch;
        i += 1;
      } else if (ch === '`') {
        state = 'template';
        out += ch;
        i += 1;
      } else {
        out += ch;
        i += 1;
      }
    } else if (state === 'lineComment') {
      if (ch === '\n') {
        state = 'code';
        out += '\n';
      }
      i += 1;
    } else if (state === 'blockComment') {
      if (ch === '*' && next === '/') {
        state = 'code';
        out += ' ';
        i += 2;
      } else {
        if (ch === '\n') out += '\n';
        i += 1;
      }
    } else if (state === 'single') {
      out += ch;
      if (ch === '\\' && i + 1 < source.length) {
        out += next;
        i += 2;
      } else if (ch === "'") {
        state = 'code';
        i += 1;
      } else {
        i += 1;
      }
    } else if (state === 'double') {
      out += ch;
      if (ch === '\\' && i + 1 < source.length) {
        out += next;
        i += 2;
      } else if (ch === '"') {
        state = 'code';
        i += 1;
      } else {
        i += 1;
      }
    } else if (state === 'template') {
      out += ch;
      if (ch === '\\' && i + 1 < source.length) {
        out += next;
        i += 2;
      } else if (ch === '`') {
        state = 'code';
        i += 1;
      } else {
        i += 1;
      }
    }
  }
  return out;
}

function extractModuleSpecifiers(source) {
  const code = stripJsComments(source);
  const specifiers = [];
  const patterns = [
    /\bimport\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g,
    /\bexport\s+(?:\*|\{[\s\S]*?\})\s+from\s+['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const re of patterns) {
    let match;
    while ((match = re.exec(code)) !== null) {
      specifiers.push(match[1]);
    }
  }
  return specifiers;
}

function isInsideDir(targetPath, parentDir) {
  const rel = path.relative(parentDir, targetPath);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function stripCssCommentsAndStrings(css) {
  let out = '';
  let i = 0;
  let state = 'normal'; // 'normal' | 'comment' | 'single' | 'double'
  while (i < css.length) {
    const ch = css[i];
    const next = css[i + 1];
    if (state === 'normal') {
      if (ch === '/' && next === '*') {
        state = 'comment';
        i += 2;
      } else if (ch === "'") {
        state = 'single';
        out += "''";
        i += 1;
      } else if (ch === '"') {
        state = 'double';
        out += '""';
        i += 1;
      } else {
        out += ch;
        i += 1;
      }
    } else if (state === 'comment') {
      if (ch === '*' && next === '/') {
        state = 'normal';
        i += 2;
      } else {
        if (ch === '\n') out += '\n';
        i += 1;
      }
    } else if (state === 'single') {
      if (ch === '\\' && i + 1 < css.length) {
        i += 2;
      } else if (ch === "'") {
        state = 'normal';
        i += 1;
      } else {
        i += 1;
      }
    } else if (state === 'double') {
      if (ch === '\\' && i + 1 < css.length) {
        i += 2;
      } else if (ch === '"') {
        state = 'normal';
        i += 1;
      } else {
        i += 1;
      }
    }
  }
  return out;
}

function stripCssCommentsPreserveStrings(css) {
  let out = '';
  let i = 0;
  let state = 'normal';
  while (i < css.length) {
    const ch = css[i];
    const next = css[i + 1];
    if (state === 'normal') {
      if (ch === '/' && next === '*') {
        state = 'comment';
        i += 2;
      } else if (ch === "'") {
        state = 'single';
        out += ch;
        i += 1;
      } else if (ch === '"') {
        state = 'double';
        out += ch;
        i += 1;
      } else {
        out += ch;
        i += 1;
      }
    } else if (state === 'comment') {
      if (ch === '*' && next === '/') {
        state = 'normal';
        i += 2;
      } else {
        if (ch === '\n') out += '\n';
        i += 1;
      }
    } else if (state === 'single') {
      out += ch;
      if (ch === '\\' && i + 1 < css.length) {
        out += next;
        i += 2;
      } else if (ch === "'") {
        state = 'normal';
        i += 1;
      } else {
        i += 1;
      }
    } else if (state === 'double') {
      out += ch;
      if (ch === '\\' && i + 1 < css.length) {
        out += next;
        i += 2;
      } else if (ch === '"') {
        state = 'normal';
        i += 1;
      } else {
        i += 1;
      }
    }
  }
  return out;
}

function checkCssBraces(css) {
  const clean = stripCssCommentsAndStrings(css);
  let depth = 0;
  let openCount = 0;
  let closeCount = 0;
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (ch === '{') {
      depth += 1;
      openCount += 1;
    } else if (ch === '}') {
      depth -= 1;
      closeCount += 1;
      if (depth < 0) {
        return { balanced: false, openCount, closeCount, error: `Unexpected '}' at index ${i}` };
      }
    }
  }
  return {
    balanced: depth === 0 && openCount > 0,
    openCount,
    closeCount,
    error: depth !== 0 ? `Unclosed '{' (remaining depth=${depth})` : null,
  };
}

function splitCssSelectorList(selectorText) {
  const parts = [];
  let cur = '';
  let parenDepth = 0;
  let bracketDepth = 0;
  let quote = null;
  for (let i = 0; i < selectorText.length; i += 1) {
    const ch = selectorText[i];
    if (quote) {
      cur += ch;
      if (ch === '\\' && i + 1 < selectorText.length) {
        cur += selectorText[i + 1];
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === '(') {
      parenDepth += 1;
      cur += ch;
    } else if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      cur += ch;
    } else if (ch === '[') {
      bracketDepth += 1;
      cur += ch;
    } else if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      cur += ch;
    } else if (ch === ',' && parenDepth === 0 && bracketDepth === 0) {
      const trimmed = cur.trim();
      if (trimmed) parts.push(trimmed);
      cur = '';
    } else {
      cur += ch;
    }
  }
  const trimmed = cur.trim();
  if (trimmed) parts.push(trimmed);
  return parts;
}

function extractStyleRuleSelectors(css) {
  const text = stripCssCommentsPreserveStrings(css);
  const selectors = [];

  function parseBlock(startIndex, endIndex) {
    let i = startIndex;
    let buf = '';
    let quote = null;
    while (i < endIndex) {
      const ch = text[i];
      if (quote) {
        buf += ch;
        if (ch === '\\' && i + 1 < endIndex) {
          buf += text[i + 1];
          i += 2;
          continue;
        }
        if (ch === quote) quote = null;
        i += 1;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        buf += ch;
        i += 1;
        continue;
      }
      if (ch === ';') {
        buf = '';
        i += 1;
        continue;
      }
      if (ch === '{') {
        const prelude = buf.trim();
        buf = '';
        // Find matching '}'
        let depth = 1;
        let j = i + 1;
        let innerQuote = null;
        while (j < endIndex && depth > 0) {
          const c = text[j];
          if (innerQuote) {
            if (c === '\\' && j + 1 < endIndex) {
              j += 2;
              continue;
            }
            if (c === innerQuote) innerQuote = null;
          } else if (c === '"' || c === "'") {
            innerQuote = c;
          } else if (c === '{') {
            depth += 1;
          } else if (c === '}') {
            depth -= 1;
          }
          j += 1;
        }
        const blockStart = i + 1;
        const blockEnd = j - 1;
        if (prelude.startsWith('@media') || prelude.startsWith('@supports') || prelude.startsWith('@layer')) {
          parseBlock(blockStart, blockEnd);
        } else if (!prelude.startsWith('@')) {
          for (const sel of splitCssSelectorList(prelude)) {
            selectors.push(sel);
          }
        }
        i = j;
        continue;
      }
      buf += ch;
      i += 1;
    }
  }

  parseBlock(0, text.length);
  return selectors;
}

// ==================== MOCK HELPERS FOR UNIT TESTS ====================
function createMockLocalStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  const writes = [];
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
      writes.push({ key, value: String(value) });
    },
    removeItem(key) {
      map.delete(key);
    },
    _map: map,
    _writes: writes,
  };
}

function createMockBroadcastChannelHub({ echoToSelf = true } = {}) {
  const channelsByName = new Map();
  const postLog = [];

  class MockBroadcastChannel {
    constructor(name) {
      this.name = name;
      this.closed = false;
      this.onmessage = null;
      this._listeners = new Set();
      if (!channelsByName.has(name)) {
        channelsByName.set(name, new Set());
      }
      channelsByName.get(name).add(this);
    }

    addEventListener(type, fn) {
      if (type === 'message' && typeof fn === 'function') {
        this._listeners.add(fn);
      }
    }

    removeEventListener(type, fn) {
      if (type === 'message') {
        this._listeners.delete(fn);
      }
    }

    postMessage(data) {
      if (this.closed) return;
      postLog.push({ channel: this.name, data });
      const peers = channelsByName.get(this.name);
      if (!peers) return;
      for (const peer of [...peers]) {
        if (peer.closed) continue;
        if (!echoToSelf && peer === this) continue;
        const event = { data };
        if (typeof peer.onmessage === 'function') {
          peer.onmessage(event);
        }
        for (const fn of [...peer._listeners]) {
          fn(event);
        }
      }
    }

    close() {
      this.closed = true;
      const peers = channelsByName.get(this.name);
      if (peers) peers.delete(this);
      this._listeners.clear();
      this.onmessage = null;
    }
  }

  return { MockBroadcastChannel, postLog };
}

function createMockElement(tagName, doc) {
  const attrs = new Map();
  const listeners = new Map();
  const classes = new Set();

  const el = {
    tagName: String(tagName).toUpperCase(),
    id: '',
    type: '',
    hidden: false,
    textContent: '',
    style: {},
    parentNode: null,
    children: [],
    classList: {
      add(...names) {
        for (const n of names) if (n) classes.add(n);
      },
      remove(...names) {
        for (const n of names) classes.delete(n);
      },
      contains(name) {
        return classes.has(name);
      },
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) {
            classes.delete(name);
            return false;
          }
          classes.add(name);
          return true;
        }
        if (force) {
          classes.add(name);
          return true;
        }
        classes.delete(name);
        return false;
      },
    },
    get className() {
      return [...classes].join(' ');
    },
    set className(val) {
      classes.clear();
      for (const part of String(val || '').split(/\s+/)) {
        if (part) classes.add(part);
      }
    },
    setAttribute(name, value) {
      const str = String(value);
      attrs.set(name, str);
      if (name === 'id') el.id = str;
      if (name === 'class') el.className = str;
    },
    getAttribute(name) {
      if (name === 'id' && el.id) return el.id;
      return attrs.has(name) ? attrs.get(name) : null;
    },
    hasAttribute(name) {
      return attrs.has(name);
    },
    appendChild(child) {
      if (child.parentNode) {
        child.parentNode.removeChild(child);
      }
      child.parentNode = el;
      el.children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = el.children.indexOf(child);
      if (idx >= 0) {
        el.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    },
    contains(target) {
      if (target === el) return true;
      for (const c of el.children) {
        if (c.contains && c.contains(target)) return true;
      }
      return false;
    },
    querySelector(selector) {
      const all = el.querySelectorAll(selector);
      return all.length > 0 ? all[0] : null;
    },
    querySelectorAll(selector) {
      const matches = [];
      const visit = (node) => {
        for (const child of node.children) {
          if (matchesSimpleSelector(child, selector)) {
            matches.push(child);
          }
          visit(child);
        }
      };
      visit(el);
      return matches;
    },
    closest(selector) {
      let cur = el;
      while (cur) {
        if (matchesSimpleSelector(cur, selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (listeners.has(type)) listeners.get(type).delete(fn);
    },
    dispatchEvent(event) {
      const evt = {
        target: el,
        defaultPrevented: false,
        propagationStopped: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {
          this.propagationStopped = true;
        },
        ...event,
      };
      let cur = el;
      while (cur) {
        const set = cur._listeners?.get(evt.type);
        if (set) {
          for (const fn of [...set]) {
            fn(evt);
          }
        }
        if (evt.propagationStopped) break;
        cur = cur.parentNode;
      }
      if (!evt.propagationStopped && doc && doc._dispatch) {
        doc._dispatch(evt);
      }
      return !evt.defaultPrevented;
    },
    focus() {
      if (doc) doc.activeElement = el;
    },
    _listeners: listeners,
    _attrs: attrs,
  };
  return el;
}

function matchesSimpleSelector(el, selector) {
  const s = selector.trim();
  if (s === '.ui-theme-dd') return el.classList.contains('ui-theme-dd');
  if (s === '.ui-theme-opt[data-theme-id]') {
    return el.classList.contains('ui-theme-opt') && el.hasAttribute('data-theme-id');
  }
  if (s.startsWith('#')) return el.id === s.slice(1);
  if (s.startsWith('.')) return el.classList.contains(s.slice(1));
  return el.tagName === s.toUpperCase();
}

function createMockDomEnv() {
  const docListeners = new Map();
  const winListeners = new Map();
  const dispatchedWinEvents = [];

  const doc = {
    readyState: 'complete',
    activeElement: null,
    documentElement: null,
    _elementsById: new Map(),
    createElement(tag) {
      return createMockElement(tag, doc);
    },
    createElementNS(_ns, tag) {
      return createMockElement(tag, doc);
    },
    getElementById(id) {
      return doc._elementsById.get(id) ?? null;
    },
    querySelector(selector) {
      if (selector.startsWith('#')) {
        return doc.getElementById(selector.slice(1));
      }
      return null;
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (docListeners.has(type)) docListeners.get(type).delete(fn);
    },
    _dispatch(evt) {
      const set = docListeners.get(evt.type);
      if (set) {
        for (const fn of [...set]) {
          fn(evt);
        }
      }
    },
  };
  doc.documentElement = createMockElement('html', doc);

  const slot = createMockElement('div', doc);
  slot.id = 'uiThemeDropdownSlot';
  doc._elementsById.set('uiThemeDropdownSlot', slot);

  class MockCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  }

  const win = {
    CustomEvent: MockCustomEvent,
    dispatchEvent(event) {
      dispatchedWinEvents.push(event);
      const set = winListeners.get(event.type);
      if (set) {
        for (const fn of [...set]) {
          fn(event);
        }
      }
      return true;
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (winListeners.has(type)) winListeners.get(type).delete(fn);
    },
  };

  return { doc, win, slot, dispatchedWinEvents, docListeners, winListeners };
}

// ==================== 1. CLEAN LAYER ISOLATION & ZERO DEPENDENCY AUDIT ====================
const moduleJsFiles = listFilesRecursive(MODULE_DIR, '.js');

await runCheck('1.1 Zero imports outside modules/ui-theme/ across all module .js files', () => {
  assert.ok(moduleJsFiles.length >= 6, `Expected at least 6 .js files in modules/ui-theme/, found ${moduleJsFiles.length}`);
  const forbiddenTokens = ['../../js/', '../../server/', 'store.js', 'app.js'];

  for (const file of moduleJsFiles) {
    const src = fs.readFileSync(file, 'utf8');
    const relFile = path.relative(ROOT, file);
    const specs = extractModuleSpecifiers(src);

    for (const spec of specs) {
      assert.ok(
        spec.startsWith('./') || spec.startsWith('../'),
        `${relFile} imports non-relative specifier "${spec}" (third-party/bare package forbidden)`
      );
      for (const bad of forbiddenTokens) {
        assert.ok(!spec.includes(bad), `${relFile} imports forbidden target "${spec}"`);
      }
      const resolved = path.resolve(path.dirname(file), spec);
      assert.ok(
        isInsideDir(resolved, MODULE_DIR),
        `${relFile} imports "${spec}" which resolves outside modules/ui-theme/: ${resolved}`
      );
      assert.ok(fs.existsSync(resolved), `${relFile} imports "${spec}" which does not exist at ${resolved}`);
    }
  }
  return `Audited ${moduleJsFiles.length} JS files`;
});

await runCheck('1.2 domain/themes.js has ZERO references to window, document, localStorage, or BroadcastChannel', () => {
  const themesPath = path.join(MODULE_DIR, 'domain', 'themes.js');
  const raw = fs.readFileSync(themesPath, 'utf8');
  const code = stripJsComments(raw);
  const forbidden = ['window', 'document', 'localStorage', 'BroadcastChannel'];

  for (const ident of forbidden) {
    const re = new RegExp(`\\b${ident}\\b`);
    assert.ok(!re.test(code), `domain/themes.js code references forbidden global "${ident}"`);
    assert.ok(!re.test(raw), `domain/themes.js raw source references forbidden identifier "${ident}"`);
  }
  assert.equal(extractModuleSpecifiers(raw).length, 0, 'domain/themes.js must have zero imports');
  return 'Pure domain verified (code + raw source + zero imports)';
});

await runCheck('1.3 application/themeService.js imports ONLY from ../domain/ (zero infrastructure/presentation imports)', () => {
  const servicePath = path.join(MODULE_DIR, 'application', 'themeService.js');
  const raw = fs.readFileSync(servicePath, 'utf8');
  const specs = extractModuleSpecifiers(raw);
  assert.ok(specs.length > 0, 'application/themeService.js should import from ../domain/');

  const domainDir = path.join(MODULE_DIR, 'domain');
  for (const spec of specs) {
    assert.ok(
      spec.startsWith('../domain/'),
      `application/themeService.js must import ONLY from ../domain/, found "${spec}"`
    );
    const resolved = path.resolve(path.dirname(servicePath), spec);
    assert.ok(isInsideDir(resolved, domainDir), `Specifier "${spec}" resolved outside domain/`);
  }

  assert.ok(!/infrastructure\/|presentation\//.test(raw), 'application/themeService.js references infrastructure/ or presentation/');
  return `Imports verified: ${specs.join(', ')}`;
});

await runCheck('1.4 infrastructure/ and presentation/ respect clean layer boundaries', () => {
  const storageSrc = fs.readFileSync(path.join(MODULE_DIR, 'infrastructure', 'themeStorage.js'), 'utf8');
  const domSrc = fs.readFileSync(path.join(MODULE_DIR, 'infrastructure', 'domAdapter.js'), 'utf8');
  const dropdownSrc = fs.readFileSync(path.join(MODULE_DIR, 'presentation', 'themeDropdown.js'), 'utf8');

  assert.deepEqual(extractModuleSpecifiers(storageSrc), [], 'themeStorage.js should have zero imports');
  for (const spec of extractModuleSpecifiers(domSrc)) {
    assert.ok(spec.startsWith('../domain/'), `domAdapter.js should import only from ../domain/, found "${spec}"`);
  }
  for (const spec of extractModuleSpecifiers(dropdownSrc)) {
    assert.ok(spec.startsWith('../domain/'), `themeDropdown.js should import only from ../domain/, found "${spec}"`);
  }
  return 'Clean infrastructure/presentation import boundaries';
});

await runCheck('1.5 js/app.js has ZERO import statements referencing modules/ui-theme', () => {
  const appPath = path.join(ROOT, 'js', 'app.js');
  const appSrc = fs.readFileSync(appPath, 'utf8');
  const specs = extractModuleSpecifiers(appSrc);
  const badSpecs = specs.filter((s) => s.includes('ui-theme'));
  assert.deepEqual(badSpecs, [], `js/app.js must not import modules/ui-theme, found: ${badSpecs.join(', ')}`);
  return `Checked ${specs.length} import specifiers in js/app.js`;
});

// ==================== 2. DOMAIN & SERVICE UNIT TESTS ====================
const domainMod = await import(pathToFileURL(path.join(MODULE_DIR, 'domain', 'themes.js')).href);
const serviceMod = await import(pathToFileURL(path.join(MODULE_DIR, 'application', 'themeService.js')).href);
const storageMod = await import(pathToFileURL(path.join(MODULE_DIR, 'infrastructure', 'themeStorage.js')).href);
const domAdapterMod = await import(pathToFileURL(path.join(MODULE_DIR, 'infrastructure', 'domAdapter.js')).href);
const dropdownMod = await import(pathToFileURL(path.join(MODULE_DIR, 'presentation', 'themeDropdown.js')).href);
const bootstrapMod = await import(pathToFileURL(path.join(MODULE_DIR, 'bootstrap.js')).href);

await runCheck('2.1 Domain listThemes() returns all 5 expected frozen themes', () => {
  const themes = domainMod.listThemes();
  assert.equal(themes.length, 5, `Expected 5 themes, got ${themes.length}`);
  assert.deepEqual(
    themes.map((t) => t.id),
    EXPECTED_THEMES.map((t) => t.id)
  );
  for (const expected of EXPECTED_THEMES) {
    const t = domainMod.getThemeById(expected.id);
    assert.equal(t.id, expected.id);
    assert.equal(t.basePolarity, expected.basePolarity);
    assert.equal(t.cssAttrValue, expected.id);
    assert.equal(Object.isFrozen(t), true, `Theme descriptor ${t.id} must be frozen`);
    assert.equal(Object.isFrozen(t.swatches), true, `Theme swatches ${t.id} must be frozen`);
    assert.equal(t.swatches.length, 3, `Theme ${t.id} must have 3 swatches`);
  }
  // Mutating returned array does not affect internal catalog
  themes.pop();
  assert.equal(domainMod.listThemes().length, 5);
  return EXPECTED_THEMES.map((t) => t.id).join(', ');
});

await runCheck('2.2 Domain normalizeThemeId() falls back to default for invalid inputs', () => {
  assert.equal(domainMod.normalizeThemeId('invalid'), 'default');
  assert.equal(domainMod.normalizeThemeId(''), 'default');
  assert.equal(domainMod.normalizeThemeId(null), 'default');
  assert.equal(domainMod.normalizeThemeId(undefined), 'default');
  assert.equal(domainMod.normalizeThemeId(12345), 'default');
  assert.equal(domainMod.normalizeThemeId('  TIA-PORTAL  '), 'tia-portal');
  assert.equal(domainMod.normalizeThemeId('WinCC-Unified'), 'wincc-unified');
  assert.equal(domainMod.isValidThemeId('invalid'), false);
  assert.equal(domainMod.isValidThemeId('aveva-intouch'), true);
  assert.equal(domainMod.getThemeById('invalid').id, 'default');
  return 'All fallback & normalization edge cases verified';
});

await runCheck('2.3 ThemeService init(), selectTheme() across all 5 skins, persistence, DOM & events', () => {
  const mockLs = createMockLocalStorage({ merge_ui_skin_v1: 'wincc-unified' });
  const { MockBroadcastChannel } = createMockBroadcastChannelHub();
  const { doc, win, dispatchedWinEvents } = createMockDomEnv();

  const storage = storageMod.createThemeStorage({
    storage: mockLs,
    BroadcastChannelCtor: MockBroadcastChannel,
  });
  const domAdapter = domAdapterMod.createDomAdapter({ doc, win });
  const service = serviceMod.createThemeService({ storage, domAdapter });

  const initial = service.init();
  assert.equal(initial.id, 'wincc-unified');
  assert.equal(doc.documentElement.getAttribute('data-ui-skin'), 'wincc-unified');
  assert.equal(dispatchedWinEvents.length, 2);
  assert.equal(dispatchedWinEvents[0].type, 'merge:ui-theme-change');
  assert.equal(dispatchedWinEvents[0].detail.themeId, 'wincc-unified');
  assert.equal(dispatchedWinEvents[1].type, 'merge:theme-polarity');
  assert.deepEqual(dispatchedWinEvents[1].detail, { skinId: 'wincc-unified', polarity: 'dark' });

  const notified = [];
  const unsubscribe = service.subscribe((theme) => notified.push(theme.id));

  const sequence = ['tia-portal', 'wincc-unified', 'ignition-designer', 'aveva-intouch', 'default'];
  const expectedPolarity = {
    'tia-portal': 'light',
    'wincc-unified': 'dark',
    'ignition-designer': 'dark',
    'aveva-intouch': 'light',
    default: 'auto',
  };

  for (const skinId of sequence) {
    dispatchedWinEvents.length = 0;
    const selected = service.selectTheme(skinId);
    assert.equal(selected.id, skinId);
    assert.equal(service.getActiveTheme().id, skinId);
    assert.equal(mockLs.getItem('merge_ui_skin_v1'), skinId);
    assert.equal(doc.documentElement.getAttribute('data-ui-skin'), skinId);
    assert.equal(dispatchedWinEvents.length, 2);
    assert.equal(dispatchedWinEvents[0].type, 'merge:ui-theme-change');
    assert.equal(dispatchedWinEvents[0].detail.themeId, skinId);
    assert.equal(dispatchedWinEvents[0].detail.theme.id, skinId);
    assert.equal(dispatchedWinEvents[1].type, 'merge:theme-polarity');
    assert.deepEqual(dispatchedWinEvents[1].detail, {
      skinId,
      polarity: expectedPolarity[skinId],
    });
  }

  assert.deepEqual(notified, sequence);

  // Unsubscribe stops further notifications
  unsubscribe();
  service.selectTheme('tia-portal');
  assert.equal(notified.length, sequence.length);

  service.destroy();
  return `Verified init + 5 transitions + persistence + events + subscribers`;
});

await runCheck('2.4 ThemeService cross-tab BroadcastChannel sync & external request loop protection', () => {
  const sharedLs = createMockLocalStorage();
  const { MockBroadcastChannel, postLog } = createMockBroadcastChannelHub({ echoToSelf: true });

  const envA = createMockDomEnv();
  const envB = createMockDomEnv();

  const storageA = storageMod.createThemeStorage({
    storage: sharedLs,
    BroadcastChannelCtor: MockBroadcastChannel,
  });
  const storageB = storageMod.createThemeStorage({
    storage: sharedLs,
    BroadcastChannelCtor: MockBroadcastChannel,
  });

  const domA = domAdapterMod.createDomAdapter({ doc: envA.doc, win: envA.win });
  const domB = domAdapterMod.createDomAdapter({ doc: envB.doc, win: envB.win });

  const serviceA = serviceMod.createThemeService({ storage: storageA, domAdapter: domA });
  const serviceB = serviceMod.createThemeService({ storage: storageB, domAdapter: domB });

  serviceA.init();
  serviceB.init();

  const subEventsA = [];
  const subEventsB = [];
  serviceA.subscribe((t) => subEventsA.push(t.id));
  serviceB.subscribe((t) => subEventsB.push(t.id));

  const writesBefore = sharedLs._writes.length;
  serviceA.selectTheme('ignition-designer');

  // Exactly 1 broadcast post (no infinite echo/ping-pong loop!) and 1 storage write
  assert.equal(postLog.length, 1, `Expected exactly 1 broadcast message, got ${postLog.length}`);
  assert.equal(sharedLs._writes.length - writesBefore, 1, 'Remote tab must not re-write storage');
  assert.equal(serviceA.getActiveTheme().id, 'ignition-designer');
  assert.equal(serviceB.getActiveTheme().id, 'ignition-designer');
  assert.equal(envB.doc.documentElement.getAttribute('data-ui-skin'), 'ignition-designer');
  assert.deepEqual(subEventsA, ['ignition-designer']);
  assert.deepEqual(subEventsB, ['ignition-designer']);

  // External CustomEvent request (merge:ui-theme-request) switches theme cleanly
  envA.win.dispatchEvent(
    new envA.win.CustomEvent('merge:ui-theme-request', { detail: { themeId: 'aveva-intouch' } })
  );
  assert.equal(serviceA.getActiveTheme().id, 'aveva-intouch');
  assert.equal(serviceB.getActiveTheme().id, 'aveva-intouch');
  assert.equal(postLog.length, 2, 'External request should trigger exactly 1 cross-tab broadcast');

  // Re-entrant external request inside theme-change listener must not cause infinite recursion
  let reentrantFired = 0;
  envA.win.addEventListener('merge:ui-theme-change', () => {
    if (reentrantFired < 3) {
      reentrantFired += 1;
      envA.win.dispatchEvent(
        new envA.win.CustomEvent('merge:ui-theme-request', { detail: { themeId: 'tia-portal' } })
      );
    }
  });
  serviceA.selectTheme('default');
  assert.equal(serviceA.getActiveTheme().id, 'default', 'Re-entrant request during applyToDom must be ignored');

  serviceA.destroy();
  serviceB.destroy();
  return 'Zero-loop BroadcastChannel sync + external request + re-entrancy guard verified';
});

await runCheck('2.5 Presentation dropdown & bootstrap composition root integration (mock DOM)', () => {
  const mockLs = createMockLocalStorage();
  const { MockBroadcastChannel } = createMockBroadcastChannelHub();
  const { doc, win, slot } = createMockDomEnv();
  win.localStorage = mockLs;
  win.BroadcastChannel = MockBroadcastChannel;

  const instance = bootstrapMod.bootstrapUiThemeModule({
    mountSelector: '#uiThemeDropdownSlot',
    doc,
    win,
  });

  assert.ok(win.__MERGE_UI_THEME_MODULE__, 'Expected read-only interop handle on window');
  assert.equal(Object.isFrozen(win.__MERGE_UI_THEME_MODULE__), true);
  assert.equal(win.__MERGE_UI_THEME_MODULE__.listThemes().length, 5);
  assert.equal(win.__MERGE_UI_THEME_MODULE__.getActiveTheme().id, 'default');

  const trigger = slot.querySelector('.ui-theme-trigger');
  const menu = slot.querySelector('.ui-theme-menu');
  const options = slot.querySelectorAll('.ui-theme-opt[data-theme-id]');
  assert.ok(trigger, 'Dropdown trigger button should be mounted');
  assert.ok(menu, 'Dropdown menu should be mounted');
  assert.equal(options.length, 5, 'Dropdown should render all 5 theme options');
  assert.equal(menu.hidden, true);

  // Keyboard ArrowDown on closed trigger should open menu and focus the active option (index 0), NOT skip to index 1
  trigger.dispatchEvent({ type: 'keydown', key: 'ArrowDown' });
  assert.equal(menu.hidden, false, 'ArrowDown should open menu');
  assert.equal(
    doc.activeElement?.getAttribute('data-theme-id'),
    'default',
    'ArrowDown on closed trigger must focus active option (index 0) without double-stepping'
  );
  assert.ok(doc.activeElement === options[0], 'Focused node must be options[0]');

  // Escape closes menu and restores focus to trigger
  doc._dispatch({
    type: 'keydown',
    key: 'Escape',
    preventDefault() {},
  });
  assert.equal(menu.hidden, true, 'Escape should close menu');
  assert.ok(doc.activeElement === trigger, 'Escape should restore focus to trigger');

  // Keyboard ArrowUp on closed trigger should open menu and focus the last option without double-stepping
  trigger.dispatchEvent({ type: 'keydown', key: 'ArrowUp' });
  assert.equal(menu.hidden, false, 'ArrowUp should open menu');
  assert.equal(
    doc.activeElement?.getAttribute('data-theme-id'),
    'aveva-intouch',
    'ArrowUp on closed trigger must focus last option without double-stepping'
  );
  trigger.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(menu.hidden, true, 'Escape on trigger should close menu');

  // Click trigger to open, click TIA Portal option
  trigger.dispatchEvent({ type: 'click' });
  assert.equal(menu.hidden, false);
  const tiaOpt = options.find((o) => o.getAttribute('data-theme-id') === 'tia-portal');
  assert.ok(tiaOpt);
  tiaOpt.dispatchEvent({ type: 'click' });

  assert.equal(instance.themeService.getActiveTheme().id, 'tia-portal');
  assert.equal(doc.documentElement.getAttribute('data-ui-skin'), 'tia-portal');
  assert.equal(menu.hidden, true);

  // Destroy cleans up DOM cleanly
  instance.destroy();
  assert.equal(slot.children.length, 0, 'destroy() should unmount dropdown DOM');
  return 'Bootstrap DI, dropdown render, keyboard nav, click selection & teardown verified';
});

// ==================== 3. CSS SCOPE & COMPLETENESS AUDIT ====================
await runCheck('3.1 styles/index.css imports all 5 CSS files and all 5 exist', () => {
  const stylesDir = path.join(MODULE_DIR, 'styles');
  const indexCssPath = path.join(stylesDir, 'index.css');
  assert.ok(fs.existsSync(indexCssPath), 'styles/index.css does not exist');
  const indexCss = fs.readFileSync(indexCssPath, 'utf8');

  const importMatches = [...indexCss.matchAll(/@import\s+(?:url\(\s*)?['"]\.\/([^'"]+\.css)['"]\s*\)?\s*;/g)].map(
    (m) => m[1]
  );

  for (const file of EXPECTED_CSS_FILES) {
    assert.ok(importMatches.includes(file), `styles/index.css is missing @import for ./${file}`);
    assert.ok(fs.existsSync(path.join(stylesDir, file)), `Missing CSS file: modules/ui-theme/styles/${file}`);
  }
  assert.equal(importMatches.length, EXPECTED_CSS_FILES.length, `Expected ${EXPECTED_CSS_FILES.length} @imports in styles/index.css, found ${importMatches.length}`);
  return `Verified ${EXPECTED_CSS_FILES.length} @imports & files`;
});

await runCheck('3.2 Every skin CSS file scopes ALL rules to [data-ui-skin="..."] and has balanced braces', () => {
  const stylesDir = path.join(MODULE_DIR, 'styles');

  // Also check balanced braces on base-dropdown.css
  const baseCss = fs.readFileSync(path.join(stylesDir, 'base-dropdown.css'), 'utf8');
  const baseBraceCheck = checkCssBraces(baseCss);
  assert.ok(baseBraceCheck.balanced, `base-dropdown.css has unbalanced braces: ${baseBraceCheck.error}`);

  const summaryParts = [];
  for (const { file, skinId } of SKIN_CSS_FILES) {
    const css = fs.readFileSync(path.join(stylesDir, file), 'utf8');
    const braceCheck = checkCssBraces(css);
    assert.ok(braceCheck.balanced, `${file} has unbalanced braces: ${braceCheck.error}`);

    const selectors = extractStyleRuleSelectors(css);
    assert.ok(selectors.length > 0, `${file} contains no CSS style rules`);

    const expectedScope = `[data-ui-skin="${skinId}"]`;
    const unscoped = selectors.filter((sel) => !sel.includes(expectedScope));
    assert.deepEqual(
      unscoped,
      [],
      `${file} has ${unscoped.length} selector(s) NOT scoped to ${expectedScope}: ${unscoped.slice(0, 5).join(' | ')}`
    );
    summaryParts.push(`${file}(${selectors.length} selectors, ${braceCheck.openCount} blocks)`);
  }
  return summaryParts.join(', ');
});

// ==================== 4. HOST INTEGRATION & SYNTAX CHECK ====================
await runCheck('4.1 index.html links module stylesheet, includes uiThemeDropdownSlot, and loads bootstrap.js', () => {
  const htmlPath = path.join(ROOT, 'index.html');
  const html = fs.readFileSync(htmlPath, 'utf8');

  assert.ok(
    /<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']\/modules\/ui-theme\/styles\/index\.css["'][^>]*>/i.test(html),
    'index.html missing <link rel="stylesheet" href="/modules/ui-theme/styles/index.css">'
  );
  assert.ok(
    /\bid=["']uiThemeDropdownSlot["']/.test(html),
    'index.html missing id="uiThemeDropdownSlot"'
  );
  assert.ok(
    /<script\b[^>]*type=["']module["'][^>]*src=["']\/modules\/ui-theme\/bootstrap\.js["'][^>]*>/i.test(html),
    'index.html missing <script type="module" src="/modules/ui-theme/bootstrap.js">'
  );

  // Verify manifest.json alignment
  const manifestPath = path.join(MODULE_DIR, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.id, 'ui-theme');
  assert.equal(manifest.entry, './bootstrap.js');
  assert.equal(manifest.cssAttribute, 'data-ui-skin');
  assert.deepEqual(manifest.dependencies, []);
  assert.deepEqual(
    manifest.themes,
    EXPECTED_THEMES.map((t) => t.id)
  );
  return 'index.html hooks & manifest.json verified';
});

await runCheck('4.2 Syntax check (node --check) on every .js file in modules/ui-theme/ and js/app.js', () => {
  const filesToCheck = [...moduleJsFiles, path.join(ROOT, 'js', 'app.js')];
  for (const file of filesToCheck) {
    const res = spawnSync(process.execPath, ['--check', file], {
      encoding: 'utf8',
    });
    assert.equal(
      res.status,
      0,
      `Syntax error in ${path.relative(ROOT, file)}:\n${res.stderr || res.stdout}`
    );
  }
  return `Passed node --check on ${filesToCheck.length} files`;
});

// ==================== SUMMARY ====================
const passedCount = results.filter((r) => r.passed).length;
const failedCount = results.length - passedCount;
const report = {
  passed: failedCount === 0,
  total: results.length,
  passedCount,
  failedCount,
  checks: results,
};

console.log('\n=== UI THEME MODULE VERIFICATION SUMMARY ===');
console.log(JSON.stringify(report, null, 2));

if (failedCount > 0) {
  process.exit(1);
}
