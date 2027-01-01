// Engineering & Data Plane Views: Auto-Discovery Commissioning Wizard + AI IR Studio (CSV/P&ID Upload + mappingRows.mjs + doc_span),
// 2D CAD ↔ 3D Interactive Preview Designer (Wire Draw Mode, Busbars, Annotations, Authored SLD Coords),
// 4-Store DB + Real SQLite Safe SQL + Dynamic Soft-KPI + Interactive project.lock.json + Catalog Drawer,
// 16-Protocol Hub + In-Place UNS + Sniffer + What-If + Editable OIP ST Sim + 4 Phase 2/3 Governance Sub-Panels (OPC UA, WASM, MCP, SBO)

import { CAD_SYMBOLS_12, BD_TARIFF } from './data.js';
import * as storeApi from './store.js';
import {
  state, savePref, isAssetAllowed, getEffectiveQuality, getEffectiveSnapshot, getSiteBlueprint,
  stageCatalogAssetDraft, publishStagedDraft, publishCadToLive,
  executeSafeSql, runServerSql, runServerTool, evaluateSoftKpi, getSoftKpiVars,
  persistCollection, saveOpcuaCerts, saveWasmDrivers, saveProjectLock,
  validateCommConfigOnBackend, fetchProjectCommSim, triggerProjectCommAction,
  getActiveClientProject, getActiveBlueprint, updateActiveProjectWorkspaceState,
  logAudit, notify, showToast,
} from './store.js';
import { renderBenchConsoleHtml, wireBenchConsoleEvents } from './bench-console.js';

function saveCadDraft() {
  if (typeof storeApi.persistActiveCadDraft === 'function') {
    return storeApi.persistActiveCadDraft();
  }
  const proj = getActiveClientProject?.();
  if (proj && state.role !== 'viewer') {
    return updateActiveProjectWorkspaceState?.({
      cadNodes: structuredClone(state.cadNodes || []),
      cadEdges: structuredClone(state.cadEdges || []),
      cadBusbars: structuredClone(state.cadBusbars || []),
      cadAnnotations: structuredClone(state.cadAnnotations || []),
    });
  }
  return null;
}

function createCanonicalCadNode(sym, existingNodes, projectScope) {
  const scope = String(projectScope || state.activeProjectId || state.activeSite || 'site');
  if (typeof storeApi.mintUniqueCadNode === 'function') {
    const minted = storeApi.mintUniqueCadNode(sym.type, existingNodes, scope);
    if (minted && minted.id && minted.uid) {
      return minted;
    }
  }
  const usedIds = new Set((existingNodes || []).map(n => String(n.id || '').toUpperCase()));
  const usedUids = new Set((existingNodes || []).map(n => String(n.uid || '')));
  const code = String(sym.code || 'DEV').toUpperCase();
  let seq = 1;
  let id = `D-${code}-${String(seq).padStart(2, '0')}`;
  while (usedIds.has(id.toUpperCase())) {
    seq += 1;
    id = `D-${code}-${String(seq).padStart(2, '0')}`;
  }
  let salt = 0;
  let uid = `pt_${syncPseudoSha256Hex(`${scope}|${id}|${sym.type}|${salt}`).slice(0, 16)}`;
  while (usedUids.has(uid)) {
    salt += 1;
    uid = `pt_${syncPseudoSha256Hex(`${scope}|${id}|${sym.type}|${salt}`).slice(0, 16)}`;
  }
  return {
    id,
    type: sym.type,
    label: `${code}-${String(seq).padStart(2, '0')}`,
    uid,
    catalogRef: null,
    assetRef: null,
  };
}
import { escHtml, sanitizeSvg, renderMonaco, tr } from './utils.js';

// ==================== LOCALIZATION & FOCUS-PRESERVATION HELPERS ====================
function t(key, enFallback = '', bnFallback = '') {
  const fromDict = tr(state.lang, key);
  if (fromDict && fromDict !== key) return fromDict;
  return state.lang === 'bn' ? (bnFallback || enFallback || key) : (enFallback || key);
}

function captureFocus(pane) {
  if (typeof document === 'undefined' || !pane) return null;
  const active = document.activeElement;
  if (!active || !pane.contains(active) || !active.id) return null;
  const tag = active.tagName;
  if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') return null;
  if (active.type === 'file' || active.type === 'checkbox' || active.type === 'range') {
    return { id: active.id, restoreValue: false };
  }
  return {
    id: active.id,
    restoreValue: true,
    value: active.value,
    selectionStart: typeof active.selectionStart === 'number' ? active.selectionStart : null,
    selectionEnd: typeof active.selectionEnd === 'number' ? active.selectionEnd : null,
    scrollTop: active.scrollTop || 0,
  };
}

function restoreFocus(pane, snap) {
  if (!pane || !snap || !snap.id) return;
  const el = pane.querySelector(`#${CSS.escape(snap.id)}`);
  if (!el) return;
  if (snap.restoreValue && typeof snap.value === 'string' && el.value !== snap.value) {
    el.value = snap.value;
  }
  try { el.focus({ preventScroll: true }); } catch { /* ignore */ }
  if (snap.restoreValue && snap.selectionStart !== null && typeof el.setSelectionRange === 'function') {
    try { el.setSelectionRange(snap.selectionStart, snap.selectionEnd ?? snap.selectionStart); } catch { /* ignore */ }
  }
  if (snap.scrollTop) el.scrollTop = snap.scrollTop;
}

// Deterministic fallback hash when WebCrypto subtle is unavailable (e.g. non-HTTPS/node test)
function syncPseudoSha256Hex(str) {
  const bytes = new TextEncoder().encode(String(str || ''));
  const seeds = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    for (let s = 0; s < 8; s++) {
      seeds[s] = Math.imul(seeds[s] ^ (b + i + s * 31), 0x01000193) >>> 0;
    }
  }
  return seeds.map(n => n.toString(16).padStart(8, '0')).join('');
}

async function computeSha256Hex(input) {
  try {
    const buf = input instanceof ArrayBuffer
      ? input
      : ArrayBuffer.isView(input)
        ? input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength)
        : new TextEncoder().encode(String(input || '')).buffer;
    if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
      const hash = await crypto.subtle.digest('SHA-256', buf);
      return Array.from(new Uint8Array(hash)).map(b => b.toString(16).padStart(2, '0')).join('');
    }
  } catch { /* fallback below */ }
  const text = typeof input === 'string' ? input : new TextDecoder().decode(input instanceof ArrayBuffer ? new Uint8Array(input) : input);
  return syncPseudoSha256Hex(text);
}

// ==================== GENUINE mappingRows.mjs CSV PARSER & VALIDATOR ====================
const VALID_WORD_ORDERS = new Set(['BE', 'LE', 'BE_SWAP', 'LE_SWAP']);
const VALID_DATA_TYPES = new Set(['float32', 'float64', 'int16', 'uint16', 'int32', 'uint32', 'int64', 'uint64', 'bool', 'string']);

function splitCsvLine(line) {
  const cells = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i += 1; }
      else if (ch === '"') { inQuotes = false; }
      else cur += ch;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

export function parseMappingRowsCsv(csvText, filename = 'field_mapping.csv', sha256 = null, catalogList = []) {
  const raw = String(csvText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const digest = sha256 || syncPseudoSha256Hex(raw);
  const rawLines = raw.split('\n');
  const nonEmpty = [];
  rawLines.forEach((txt, idx) => {
    if (txt.trim()) nonEmpty.push({ lineNo: idx + 1, text: txt });
  });

  if (nonEmpty.length < 2) {
    return {
      ok: false,
      filename,
      sha256: digest,
      headers: [],
      rows: [],
      validRows: [],
      errorRows: [{ lineNo: 1, device_id: '—', errors: ['CSV requires a header row and at least 1 data row.'] }],
    };
  }

  const headerCells = splitCsvLine(nonEmpty[0].text).map(h => h.toLowerCase().replace(/\s+/g, '_'));
  const colIndex = (aliases) => {
    for (const a of aliases) {
      const idx = headerCells.indexOf(a);
      if (idx >= 0) return idx;
    }
    return -1;
  };

  const idxDev = colIndex(['device_id', 'deviceid', 'asset_id', 'asset']);
  const idxOem = colIndex(['oem_model', 'oem', 'model']);
  const idxProto = colIndex(['protocol', 'proto']);
  const idxAddr = colIndex(['address', 'register', 'reg']);
  const idxType = colIndex(['data_type', 'datatype', 'type']);
  const idxOrder = colIndex(['word_order', 'wordorder', 'endian']);
  const idxPoll = colIndex(['polling_ms', 'pollingms', 'poll_ms', 'interval_ms']);

  const rows = [];
  const validRows = [];
  const errorRows = [];

  for (let i = 1; i < nonEmpty.length; i++) {
    const { lineNo, text } = nonEmpty[i];
    const cells = splitCsvLine(text);
    const get = (idx) => (idx >= 0 && idx < cells.length ? cells[idx].trim() : '');

    const device_id = get(idxDev);
    const oem_model = get(idxOem);
    const protocol = get(idxProto) || 'modbus_rtu';
    const address = get(idxAddr);
    const data_type_raw = get(idxType);
    const word_order_raw = get(idxOrder);
    const polling_raw = get(idxPoll);

    const data_type = data_type_raw.toLowerCase();
    const word_order = word_order_raw.toUpperCase();
    const pollingMs = Number(polling_raw);

    const errors = [];
    if (!device_id || !/^[A-Za-z0-9_-]{2,24}$/.test(device_id)) {
      errors.push('Invalid device_id (2–24 alphanumeric/_/- chars)');
    }
    if (!address) {
      errors.push('Missing register/tag address');
    }
    if (!VALID_DATA_TYPES.has(data_type)) {
      errors.push(`Invalid data_type "${data_type_raw || '(empty)'}" (allowed: float32, int16, uint16, int32, uint32, int64, float64, bool)`);
    }
    if (!VALID_WORD_ORDERS.has(word_order)) {
      errors.push(`Invalid word_order "${word_order_raw || '(empty)'}" (expected BE | LE | BE_SWAP | LE_SWAP)`);
    }
    if (!polling_raw || !Number.isInteger(pollingMs) || pollingMs < 100 || pollingMs > 60000) {
      errors.push(`Invalid pollingMs "${polling_raw || '(empty)'}" (integer 100..60000 ms required)`);
    }

    const catMatch = (catalogList || []).find(c =>
      oem_model && c.oem.toLowerCase().includes(oem_model.toLowerCase().split(' ')[0]) &&
      c.oem.toLowerCase().includes((oem_model.toLowerCase().split(' ')[1] || '').slice(0, 4))
    ) || (catalogList || []).find(c => oem_model && c.oem.toLowerCase() === oem_model.toLowerCase());

    const evidenceType = catMatch && catMatch.tier !== 'draft' ? 'catalog_pin' : 'unverified_override';
    const uid = catMatch ? catMatch.uid : `pt_csv_${digest.slice(0, 10)}_${lineNo}`;

    const rowObj = {
      lineNo,
      device_id: device_id || `ROW-${lineNo}`,
      oem_model: oem_model || 'Unmatched OEM',
      protocol,
      address: address || '—',
      data_type: data_type || data_type_raw || '—',
      word_order: word_order || word_order_raw || '—',
      pollingMs: Number.isFinite(pollingMs) ? pollingMs : polling_raw || '—',
      valid: errors.length === 0,
      errors,
      evidenceType,
      uid,
      catTier: catMatch?.tier || 'draft',
      doc_span: {
        file: filename,
        sha256: digest,
        page: 1,
        row: lineNo,
        snippet: text.slice(0, 120),
      },
    };
    rows.push(rowObj);
    if (rowObj.valid) validRows.push(rowObj);
    else errorRows.push(rowObj);
  }

  return { ok: validRows.length > 0, filename, sha256: digest, headers: headerCells, rows, validRows, errorRows };
}

// ==================== SAFE EDITABLE IEC 61131-3 ST SUBSET PARSER & EVALUATOR (NO eval!) ====================
function evalStComparison(condStr, env) {
  const s = condStr.trim();
  if (!s) return false;
  // Handle OR (lowest precedence)
  const orParts = s.split(/\bOR\b/i);
  if (orParts.length > 1) return orParts.some(p => evalStComparison(p, env));
  // Handle AND
  const andParts = s.split(/\bAND\b/i);
  if (andParts.length > 1) return andParts.every(p => evalStComparison(p, env));

  const m = s.match(/^\(?([A-Za-z_]\w*|-?\d+(?:\.\d+)?)\s*(>=|<=|<>|!=|=|>|<)\s*([A-Za-z_]\w*|-?\d+(?:\.\d+)?|TRUE|FALSE)\)?$/i);
  if (!m) {
    // Boolean identifier check
    const id = s.replace(/[()]/g, '').trim();
    if (/^TRUE$/i.test(id)) return true;
    if (/^FALSE$/i.test(id)) return false;
    return Boolean(env[id]);
  }
  const resolveVal = (tok) => {
    if (/^TRUE$/i.test(tok)) return 1;
    if (/^FALSE$/i.test(tok)) return 0;
    if (/^-?\d/.test(tok)) return Number(tok);
    if (Object.prototype.hasOwnProperty.call(env, tok)) return Number(env[tok]);
    const ciKey = Object.keys(env).find(k => k.toLowerCase() === tok.toLowerCase());
    return ciKey ? Number(env[ciKey]) : 0;
  };
  const lhs = resolveVal(m[1]);
  const rhs = resolveVal(m[3]);
  switch (m[2]) {
    case '>': return lhs > rhs;
    case '>=': return lhs >= rhs;
    case '<': return lhs < rhs;
    case '<=': return lhs <= rhs;
    case '=': return lhs === rhs;
    case '<>':
    case '!=': return lhs !== rhs;
    default: return false;
  }
}

function executeStBlock(blockText, vars) {
  const stmts = blockText.split(';').map(x => x.trim()).filter(Boolean);
  for (const stmt of stmts) {
    const m = stmt.match(/^([A-Za-z_]\w*)\s*:=\s*(.+)$/);
    if (!m) continue;
    const varName = m[1];
    const rhsRaw = m[2].trim();
    if (/^TRUE$/i.test(rhsRaw)) vars[varName] = true;
    else if (/^FALSE$/i.test(rhsRaw)) vars[varName] = false;
    else if (/^-?\d+(?:\.\d+)?$/.test(rhsRaw)) vars[varName] = Number(rhsRaw);
    else {
      // Safe expression fallback using evaluateSoftKpi
      const numEnv = {};
      for (const [k, v] of Object.entries(vars)) numEnv[k] = typeof v === 'boolean' ? (v ? 1 : 0) : Number(v || 0);
      vars[varName] = evaluateSoftKpi(rhsRaw, numEnv);
    }
  }
}

export function evaluateStProgram(code, inputEnv = {}) {
  const cleaned = String(code || '').replace(/\(\*[\s\S]*?\*\)/g, '').trim();
  if (!cleaned) return { ok: false, error: 'Empty ST program.' };

  const vars = { ...inputEnv };
  const ifMatch = cleaned.match(/\bIF\b([\s\S]*?)\bEND_IF\s*;?/i);
  if (!ifMatch) {
    // Allow standalone assignments even without IF block
    executeStBlock(cleaned, vars);
    return { ok: true, branchTaken: 'LINEAR', condition: 'DIRECT', vars };
  }

  const body = ifMatch[1];
  const segments = [];
  const tokenRe = /\b(ELSIF|ELSE)\b/gi;
  let lastIdx = 0;
  let curKind = 'IF';
  let m;
  while ((m = tokenRe.exec(body)) !== null) {
    segments.push({ kind: curKind, text: body.slice(lastIdx, m.index) });
    curKind = m[1].toUpperCase();
    lastIdx = m.index + m[0].length;
  }
  segments.push({ kind: curKind, text: body.slice(lastIdx) });

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (seg.kind === 'ELSE') {
      executeStBlock(seg.text, vars);
      return { ok: true, branchTaken: 'ELSE', condition: 'DEFAULT', vars };
    }
    const thenMatch = seg.text.match(/^([\s\S]*?)\bTHEN\b([\s\S]*)$/i);
    if (!thenMatch) {
      return { ok: false, error: `Syntax Error: Missing THEN in ${seg.kind} branch.` };
    }
    const cond = thenMatch[1].trim();
    const block = thenMatch[2].trim();
    if (evalStComparison(cond, vars)) {
      executeStBlock(block, vars);
      return { ok: true, branchTaken: `${seg.kind} (${cond})`, condition: cond, vars };
    }
  }

  return { ok: true, branchTaken: 'NONE (no branch matched)', condition: 'FALSE', vars };
}

// ==================== VIEW 6: AI ENGINEERING STUDIO + AUTO-DISCOVERY + CSV/P&ID + doc_span ====================
function ensureStudioState() {
  if (!state.studioCsvText) {
    const sel = state.discoveryCandidates.find(c => c.id === state.discoverySelectedId) || state.discoveryCandidates[0];
    state.studioCsvText = [
      'device_id,oem_model,protocol,address,data_type,word_order,polling_ms',
      `${sel?.id || 'MTR-05'},${sel?.model || 'Schneider PM3200'},modbus_rtu,3059,float32,BE,1000`,
      `${sel?.id || 'MTR-05'},${sel?.model || 'Schneider PM3200'},modbus_rtu,3203,int64,BE_SWAP,5000`,
      'BAD-99,Unknown Sensor,modbus_rtu,4010,badfloat,MIXED,25',
    ].join('\n');
  }
  if (!state.studioCsvFile) {
    state.studioCsvFile = { name: 'gazipur_rs485_map.csv', sha256: syncPseudoSha256Hex(state.studioCsvText) };
  }
  if (!state.studioCsvValidation) {
    state.studioCsvValidation = parseMappingRowsCsv(state.studioCsvText, state.studioCsvFile.name, state.studioCsvFile.sha256, state.catalog);
  }
  if (!state.pidUploadedFile) {
    state.pidUploadedFile = {
      name: 'Gazipur_Utility_PID_Rev4.pdf',
      size: 418920,
      pages: 6,
      page: 4,
      sha256: '9b1e4c0a77f2d8015a3b9c44e1120f8a4c7d6e2210b3a91c8f02d44e19c7b301',
    };
  }
  if (state.selectedEvidenceIdx === undefined) state.selectedEvidenceIdx = 0;
}

export function renderStudio(pane, ctx) {
  ensureStudioState();
  const focusSnap = captureFocus(pane);
  const isViewer = state.role === 'viewer';

  const llmDisabled = state.llmMode === 'disabled';
  const ramBlocked = state.llmMode === 'lazy_local' && state.hostFreeRamGb < 3.0;
  const promptBlocked = llmDisabled || ramBlocked || isViewer;

  const selCand = state.discoveryCandidates.find(c => c.id === state.discoverySelectedId) || state.discoveryCandidates[0];
  const needsQuarantineAck = selCand?.evidenceType === 'unverified_override' && !state.unverifiedAck;
  const csvVal = state.studioCsvValidation;

  // Build unified Evidence Grounding & Binding Diff rows (catalog_pin + doc_span + quarantined unverified_override)
  const evidenceRows = [];
  if (selCand) {
    const isUnv = selCand.evidenceType === 'unverified_override';
    evidenceRows.push({
      asset: selCand.id,
      model: selCand.model,
      uid: selCand.uid,
      policy: isUnv ? 'unverified_override' : 'catalog_pin',
      quarantined: isUnv && !state.unverifiedAck,
      doc_span: {
        file: state.pidUploadedFile.name,
        sha256: state.pidUploadedFile.sha256,
        page: state.pidUploadedFile.page || 4,
        row: 1,
        snippet: `Catalog match: ${selCand.model} · ${selCand.bus} (${selCand.confidence})`,
      },
      diffStatus: isUnv ? (state.unverifiedAck ? 'OVERRIDE APPROVED' : 'QUARANTINED · ACK REQ') : 'PINNED v0.120.0',
    });
  }
  (csvVal?.rows || []).forEach((r) => {
    evidenceRows.push({
      asset: `${r.device_id} @${r.address}`,
      model: `${r.oem_model} (${r.data_type}/${r.word_order})`,
      uid: r.uid,
      policy: !r.valid ? 'unverified_override' : (r.evidenceType === 'catalog_pin' ? 'catalog_pin' : 'doc_span'),
      quarantined: !r.valid || r.evidenceType === 'unverified_override',
      doc_span: r.doc_span,
      diffStatus: !r.valid ? `REJECTED (${r.errors.length} err)` : `GROUNDED L${r.lineNo}`,
    });
  });

  const activeEv = evidenceRows[Math.min(state.selectedEvidenceIdx || 0, Math.max(0, evidenceRows.length - 1))] || evidenceRows[0];

  const draftLines = state.aiPendingDraft ? state.aiPendingDraft.lines : [
    '{',
    '  "$id": "ngx.plant-ir.v1",',
    `  "site_id": "${state.activeSite}",`,
    `  "revision_id": "${state.rev}",`,
    '  "read_only_mode": true,',
    '  "write_ops": 0,',
    '  "assets_count": ' + Object.keys(state.assets).length + ',',
    `  "doc_span_sha256": "${state.studioCsvFile.sha256.slice(0, 24)}...",`,
    '  "evidence_policy": "catalog_pin | doc_span | unverified_override_quarantine"',
    '}',
  ];
  const draftDiff = state.aiPendingDraft ? state.aiPendingDraft.diff : {};

  pane.innerHTML = `
    <div class="view-header">
      <div>
        <div class="view-title">
          <span>${escHtml(t('stu.title'))}</span>
          <span class="chip ok">paid_api_enabled: false</span>
          <span class="chip cyan">0% Hallucinated Wire Writes</span>
        </div>
        <div class="view-sub">${escHtml(t('sub.studio'))}</div>
      </div>
      <div class="seg-group">
        <button class="seg-btn ${state.llmMode === 'disabled' ? 'active' : ''}" data-llm="disabled">${escHtml(t('stu.llmOff', 'Disabled (0 MB)', 'বন্ধ (০ MB)'))}</button>
        <button class="seg-btn ${state.llmMode === 'external' ? 'active' : ''}" data-llm="external">External Z: RTX 3050</button>
        <button class="seg-btn ${state.llmMode === 'lazy_local' ? 'active' : ''}" data-llm="lazy_local">lazy_local Qwen3-1.7B</button>
      </div>
    </div>

    <div class="grid-2">
      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">${escHtml(t('stu.step1'))}</span>
          <div class="seg-group">
            <button class="seg-btn ${state.aiInputMode === 'wizard' ? 'active' : ''}" data-aimode="wizard">${escHtml(t('stu.tabWiz', 'Auto-Discovery', 'অটো-ডিসকভারি'))}</button>
            <button class="seg-btn ${state.aiInputMode === 'prompt' ? 'active' : ''}" data-aimode="prompt">${escHtml(t('stu.tabPrompt', 'Prompt', 'প্রম্পট'))}</button>
            <button class="seg-btn ${state.aiInputMode === 'csv' ? 'active' : ''}" data-aimode="csv">${escHtml(t('stu.tabCsv', 'CSV Upload', 'CSV আপলোড'))}</button>
            <button class="seg-btn ${state.aiInputMode === 'pid' ? 'active' : ''}" data-aimode="pid">${escHtml(t('stu.tabPid', 'P&ID (K≤3)', 'P&ID (K≤3)'))}</button>
          </div>
        </div>
        <div class="panel-body">
          ${state.aiInputMode === 'wizard' ? `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:8px;">
              <span style="font-size:11px;color:var(--text-secondary);"><strong>MOCK CANDIDATES (SIM ONLY · NO LIVE SUBNET / RS-485 SCAN)</strong> — Load sample catalog candidates to test binding &amp; quarantine workflow:</span>
              <button class="btn sm primary" id="wizScanBtn" ${isViewer ? 'disabled title="Viewer Role — Read Only"' : ''}>⟳ Load Mock Candidates (Sim Only)</button>
            </div>

            ${state.discoveryScanned ? `
              <div style="font-size:10.5px;color:var(--status-warn);margin-bottom:6px;" class="num">MOCK CANDIDATES (SIM ONLY · NO LIVE SUBNET / RS-485 SCAN): ${state.discoveryCandidates.length} sample catalog entries loaded (0 network packets, 0 write probes)</div>
              <div class="table-wrap" style="max-height:190px;overflow:auto;border:1px solid var(--border-hairline);margin-bottom:8px;">
                <table class="data-table compact">
                  <thead><tr><th>${escHtml(t('tbl.asset'))}</th><th>${escHtml(t('tbl.model'))}</th><th>point_uid</th><th>${escHtml(t('stu.bindPol', 'Binding Policy', 'বাইন্ডিং নীতি'))}</th></tr></thead>
                  <tbody>
                    ${state.discoveryCandidates.map(c => {
                      const isSel = c.id === selCand?.id;
                      const isUnv = c.evidenceType === 'unverified_override';
                      const live = !!state.assets[c.id];
                      return `<tr class="${isSel ? 'selected' : ''}" data-wiz-pick="${escHtml(c.id)}">
                        <td class="num"><strong>${escHtml(c.id)}</strong>${live ? ' <span class="chip ok">IN SIM</span>' : ''}</td>
                        <td>${escHtml(c.model)}<div style="font-size:9.5px;color:var(--text-muted);">${escHtml(c.bus)} · ${c.ratedKw} kW</div></td>
                        <td class="num" style="color:var(--flow-cyan);font-size:10px;">${escHtml(c.uid.slice(0, 12))}…</td>
                        <td><span class="chip ${isUnv ? 'warn' : 'ok'}">${isUnv ? 'unverified_override' : 'catalog_pin'}</span></td>
                      </tr>`;
                    }).join('')}
                  </tbody>
                </table>
              </div>
              ${selCand?.evidenceType === 'unverified_override' ? `
                <label style="display:flex;align-items:flex-start;gap:7px;padding:6px 8px;border:1px solid var(--status-warn-border);background:var(--status-warn-bg);font-size:11px;margin-bottom:8px;cursor:pointer;">
                  <input type="checkbox" id="wizUnvAck" ${state.unverifiedAck ? 'checked' : ''} ${isViewer ? 'disabled' : ''} style="margin-top:2px;"/>
                  <span><strong>${escHtml(t('stu.quarGate', 'Quarantined Override Gate:', 'কোয়ারেন্টাইন্ড ওভাররাইড গেট:'))}</strong> <code>${escHtml(selCand.id)}</code> (${escHtml(selCand.model)}) is a <code>draft</code> profile. I confirm register map &amp; read-only safety as Engineer.</span>
                </label>` : ''}
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
                <span style="font-size:10.5px;color:var(--text-muted);">Selected: <strong class="num" style="color:var(--text-primary);">${escHtml(selCand?.id)}</strong> (${escHtml(selCand?.model)})</span>
                <button class="btn primary" id="wizCompileBtn" ${(needsQuarantineAck || isViewer) ? 'disabled title="Requires Engineer/Publisher role and override ack"' : ''}>✦ Stage Mock Candidate ${escHtml(selCand?.id)}</button>
              </div>
            ` : `
              <div style="padding:20px 12px;text-align:center;border:1px dashed var(--border-strong);background:var(--bg-input);color:var(--text-muted);font-size:11.5px;">
                <strong>MOCK CANDIDATES (SIM ONLY · NO LIVE SUBNET / RS-485 SCAN)</strong> — Click "Load Mock Candidates (Sim Only)" to inspect sample catalog_pin vs quarantined unverified_override bindings without touching any physical bus.
              </div>
            `}
          ` : state.aiInputMode === 'prompt' ? `
            <div style="padding:6px 8px;border:1px solid var(--status-warn-border);background:var(--status-warn-bg);font-size:10.5px;margin-bottom:7px;">
              <strong>DETERMINISTIC PREBUILT DRAFT PREVIEW (NO LOCAL LLM / NO PROMPT-TO-CODE EXECUTION)</strong>
              <div style="color:var(--text-secondary);margin-top:2px;">
                Selected Prebuilt Candidate: <strong class="num" style="color:var(--text-primary);">${escHtml(selCand?.id || 'NONE')} — ${escHtml(selCand?.model || 'None')}</strong>.
                Matching uses deterministic keyword lookup against seeded prebuilt candidates only (no Qwen / local model inference runs in this prototype).
              </div>
            </div>
            <textarea class="textarea" id="aiPromptBox" rows="4" ${isViewer ? 'readonly' : ''}>${escHtml(state.aiPrompt)}</textarea>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-top:8px;flex-wrap:wrap;gap:6px;">
              <div style="font-size:11px;color:var(--text-muted);">
                Host Free RAM: <strong class="num">${state.hostFreeRamGb.toFixed(1)} GB</strong>
                <button class="btn sm" id="toggleRamTest" style="margin-left:6px;" ${isViewer ? 'disabled' : ''}>Simulate ${state.hostFreeRamGb < 3 ? '6.4 GB' : '2.1 GB (Guard)'}</button>
              </div>
              <button class="btn primary" id="runAiDraftBtn" ${promptBlocked ? 'disabled' : ''}>✦ Stage Prebuilt Candidate Preview</button>
            </div>
            ${state.aiPromptUnsupported ? `
              <div class="ngx-error-banner" id="aiPromptUnsupportedBanner" style="margin-top:7px;" role="alert">
                <strong>UNSUPPORTED CUSTOM REQUIREMENT — NO MODEL EXECUTION (PREBUILT CANDIDATES ONLY):</strong>
                No prebuilt candidate matched <code>${escHtml(String(state.aiPromptUnsupported.prompt || '').slice(0, 80))}</code>.
                Supported prebuilt candidates: ${escHtml(state.discoveryCandidates.map(c => `${c.id} (${c.model})`).join(', '))}.
              </div>` : ''}
            ${llmDisabled ? '<div style="margin-top:6px;color:var(--status-warn);font-size:11px;">LLM MODE DISABLED (0 MB RAM): Prebuilt preview button paused. Switch mode OR use deterministic CSV tab!</div>' : ''}
            ${ramBlocked ? '<div style="margin-top:6px;color:var(--status-warn);font-size:11px;">RAM GUARD ACTIVE: Host free RAM &lt; 3.0 GB — local model mode guard active!</div>' : ''}
          ` : state.aiInputMode === 'csv' ? `
            <div id="studioDropZone" style="border:1px dashed var(--flow-cyan-border);background:var(--bg-input);padding:8px 10px;margin-bottom:8px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
              <div style="font-size:11px;color:var(--text-secondary);">
                <strong>${escHtml(t('stu.dropCsv', 'Drop .csv / .txt / .pdf or Browse:', '.csv / .txt / .pdf ড্রপ করুন বা বাছাই করুন:'))}</strong>
                <div class="num" style="font-size:9.5px;color:var(--text-muted);margin-top:2px;">${escHtml(state.studioCsvFile.name)} · sha256:${escHtml(state.studioCsvFile.sha256.slice(0, 16))}…</div>
              </div>
              <label class="btn sm primary" style="cursor:${isViewer ? 'not-allowed' : 'pointer'};opacity:${isViewer ? '0.6' : '1'};">
                ${escHtml(t('stu.chooseFile', 'Upload CSV / P&ID', 'CSV / P&ID আপলোড'))}
                <input type="file" id="studioFileInput" accept=".csv,.txt,.pdf" style="display:none;" ${isViewer ? 'disabled' : ''} />
              </label>
            </div>
            <label style="display:block;font-size:10px;color:var(--text-muted);margin-bottom:3px;">${escHtml(t('stu.csvEditLbl', 'Editable mappingRows.mjs CSV Buffer (validates pollingMs 100..60000, word_order BE|LE|BE_SWAP|LE_SWAP, data_type):', 'সম্পাদনাযোগ্য mappingRows.mjs CSV (pollingMs, word_order, data_type যাচাই):'))}</label>
            <textarea class="textarea" id="csvMappingTextarea" rows="5" style="margin-bottom:6px;" ${isViewer ? 'readonly' : ''}>${escHtml(state.studioCsvText)}</textarea>
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:8px;">
              <div style="display:flex;gap:5px;flex-wrap:wrap;">
                <span class="chip ok num">${csvVal.validRows.length} VALID</span>
                <span class="chip ${csvVal.errorRows.length ? 'crit' : 'ok'} num">${csvVal.errorRows.length} ERRORS</span>
                ${Array.isArray(state.aiPendingDrafts) && state.aiPendingDrafts.length > 0 ? `<span class="chip cyan num" id="studioStagedBatchChip">${state.aiPendingDrafts.length} Staged Devices (${state.aiPendingDrafts.map(d => escHtml(d.id)).join(', ')})</span>` : ''}
              </div>
              <div style="display:flex;gap:5px;flex-wrap:wrap;">
                <button class="btn sm" id="runCsvValidateBtn">${escHtml(t('stu.valCsv', 'Validate Rows', 'সারি যাচাই'))}</button>
                <button class="btn sm primary" id="runCsvNormBtn" ${(!csvVal.validRows.length || isViewer) ? 'disabled' : ''}>${escHtml(t('stu.normCsv', 'Normalize Valid → Stage IR', 'বৈধ সারি → IR ড্রাফট'))}</button>
              </div>
            </div>
            <div class="table-wrap" style="max-height:155px;overflow:auto;border:1px solid var(--border-hairline);">
              <table class="data-table compact">
                <thead><tr><th>Row</th><th>Device</th><th>Type / Order</th><th class="num-col">Poll ms</th><th>mappingRows.mjs Verdict</th></tr></thead>
                <tbody>
                  ${csvVal.rows.map(r => `
                    <tr class="${r.valid ? '' : 'masked-row'}">
                      <td class="num">L${r.lineNo}</td>
                      <td class="num"><strong>${escHtml(r.device_id)}</strong><div style="font-size:9px;color:var(--text-muted);">@${escHtml(r.address)}</div></td>
                      <td class="num">${escHtml(r.data_type)} · ${escHtml(r.word_order)}</td>
                      <td class="num num-col">${escHtml(String(r.pollingMs))}</td>
                      <td>
                        ${r.valid
                          ? `<span class="chip ${r.evidenceType === 'catalog_pin' ? 'ok' : 'warn'}">VALID · ${escHtml(r.evidenceType)}</span>`
                          : `<span class="chip crit">ERR</span> <span style="font-size:9.5px;color:var(--alarm-crit);">${escHtml(r.errors.join('; '))}</span>`}
                      </td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          ` : `
            <div id="pidDropZone" style="border:1px dashed var(--flow-cyan-border);background:var(--bg-input);padding:8px 10px;margin-bottom:8px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
              <div style="font-size:11px;color:var(--text-secondary);">
                <strong>P&amp;ID Datasheet Upload (.pdf / .csv / .txt) — ILLUSTRATIVE PREVIEW ONLY:</strong>
                <div class="num" style="font-size:9.5px;color:var(--text-muted);margin-top:2px;">${escHtml(state.pidUploadedFile.name)} (${Math.max(1, Math.round((state.pidUploadedFile.size || 1024) / 1024))} KB) · sha256:${escHtml(state.pidUploadedFile.sha256.slice(0, 16))}…</div>
              </div>
              <label class="btn sm primary" style="cursor:${isViewer ? 'not-allowed' : 'pointer'};opacity:${isViewer ? '0.6' : '1'};">
                ${escHtml(t('stu.pidChoose', 'Upload P&ID PDF', 'P&ID PDF আপলোড'))}
                <input type="file" id="pidFileInput" accept=".pdf,.csv,.txt" style="display:none;" ${isViewer ? 'disabled' : ''} />
              </label>
            </div>
            <div style="font-size:11.5px;color:var(--status-warn);margin-bottom:8px;">
              <strong>ILLUSTRATIVE MOCK SELF-HEAL PREVIEW · NEEDS_INPUT (NO REAL P&amp;ID PARSER):</strong> Local workstation prototype hashes uploaded PDFs but does not run a live P&amp;ID computer-vision parser. Use the CSV Upload tab for real deterministic row validation.
            </div>
            <button class="btn warn" id="runPidHealBtn" ${(llmDisabled || isViewer) ? 'disabled title="Enable LLM mode and non-viewer role"' : ''}>Preview Illustrative P&amp;ID Check (NEEDS_INPUT)</button>
            ${llmDisabled ? '<div style="margin-top:6px;color:var(--status-warn);font-size:11px;">LLM Mode Disabled — switch mode to view illustrative P&amp;ID preview log.</div>' : ''}
            ${state.pidSelfHealLog ? `<div class="monaco" style="margin-top:8px;">${renderMonaco(state.pidSelfHealLog)}</div>` : ''}
          `}
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">${escHtml(t('stu.step2'))} (${escHtml(state.rev)})</span>
          <span class="chip ${state.aiPendingDraft ? 'warn' : 'ok'}">${state.aiPendingDraft ? 'DRAFT STAGED: ' + escHtml(state.aiPendingDraft.assetSpec?.id || 'IR') : 'SIGNED ACTIVE'}</span>
        </div>
        <div class="panel-body">
          <div class="monaco" style="margin-bottom:8px;max-height:200px;">${renderMonaco(draftLines, draftDiff)}</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:10px;">
            <button class="btn ok" id="pubDraftBtn" ${!state.aiPendingDraft || state.role !== 'publisher' ? 'disabled' : ''}>${escHtml(t('act.publish'))}</button>
            <button class="btn" id="discardDraftBtn" ${(!state.aiPendingDraft || isViewer) ? 'disabled' : ''}>${escHtml(t('stu.discard', 'Discard Draft', 'ড্রাফট বাতিল'))}</button>
            ${state.role !== 'publisher' ? '<span style="font-size:11px;color:var(--status-warn);">Switch role to Publisher to sign &amp; publish.</span>' : ''}
          </div>

          <!-- doc_span EVIDENCE GROUNDING VIEWER (catalog_pin vs doc_span vs quarantined unverified_override) -->
          <div style="border-top:1px solid var(--border-hairline);padding-top:8px;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:5px;gap:6px;flex-wrap:wrap;">
              <span class="pane-title">${escHtml(t('stu.evTitle', 'Evidence Grounding Viewer (doc_span SHA-256 · catalog_pin vs Quarantined Override)', 'এভিডেন্স গ্রাউন্ডিং ভিউয়ার (doc_span SHA-256 · catalog_pin বনাম কোয়ারেন্টাইন)'))}</span>
              <span class="chip cyan num">${evidenceRows.length} Refs</span>
            </div>
            <div class="table-wrap" style="max-height:135px;overflow:auto;border:1px solid var(--border-hairline);margin-bottom:6px;">
              <table class="data-table compact">
                <thead><tr><th>Asset / Point</th><th>Policy</th><th>doc_span (SHA-256 · Page/Row)</th><th>Diff Gate</th></tr></thead>
                <tbody>
                  ${evidenceRows.map((ev, idx) => `
                    <tr class="${idx === (state.selectedEvidenceIdx || 0) ? 'selected' : ''}" data-ev-idx="${idx}">
                      <td class="num"><strong>${escHtml(ev.asset)}</strong></td>
                      <td><span class="chip ${ev.policy === 'catalog_pin' ? 'ok' : ev.policy === 'doc_span' ? 'cyan' : 'warn'}">${escHtml(ev.policy)}</span></td>
                      <td class="num" style="font-size:9.5px;color:var(--text-secondary);">sha256:${escHtml(ev.doc_span.sha256.slice(0, 10))}… · p.${ev.doc_span.page}/L${ev.doc_span.row}</td>
                      <td><span class="chip ${ev.quarantined ? 'warn' : 'ok'}">${escHtml(ev.diffStatus)}</span></td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
            ${activeEv ? `
              <div class="monaco" style="max-height:95px;">${renderMonaco([
                `{ "policy": "${activeEv.policy}", "quarantined": ${activeEv.quarantined}, "point_uid": "${activeEv.uid}",`,
                `  "doc_span": { "file": "${activeEv.doc_span.file}", "sha256": "${activeEv.doc_span.sha256}", "page": ${activeEv.doc_span.page}, "row": ${activeEv.doc_span.row} },`,
                `  "excerpt": "${String(activeEv.doc_span.snippet || '').replace(/"/g, "'")}" }`,
              ], { 1: activeEv.quarantined ? 'mod' : 'add', 2: 'add' })}</div>
            ` : ''}
          </div>
        </div>
      </div>
    </div>
  `;

  pane.querySelectorAll('[data-llm]').forEach(b => {
    b.addEventListener('click', () => { state.llmMode = b.dataset.llm; renderStudio(pane, ctx); });
  });
  pane.querySelectorAll('[data-aimode]').forEach(b => {
    b.addEventListener('click', () => { state.aiInputMode = b.dataset.aimode; renderStudio(pane, ctx); });
  });
  pane.querySelector('#toggleRamTest')?.addEventListener('click', () => {
    state.hostFreeRamGb = state.hostFreeRamGb < 3 ? 6.4 : 2.1;
    renderStudio(pane, ctx);
  });
  pane.querySelector('#aiPromptBox')?.addEventListener('input', (e) => {
    state.aiPrompt = e.target.value;
  });

  pane.querySelectorAll('[data-ev-idx]').forEach(trEl => {
    trEl.addEventListener('click', () => {
      state.selectedEvidenceIdx = Number(trEl.dataset.evIdx);
      renderStudio(pane, ctx);
    });
  });

  // CSV / P&ID File Upload & Drag-Drop Handlers
  const handleStudioFile = async (file, forceTab = null) => {
    if (!file) return;
    const isPdf = /\.pdf$/i.test(file.name) || file.type === 'application/pdf';
    const buf = await file.arrayBuffer();
    const sha256 = await computeSha256Hex(buf);
    if (isPdf || forceTab === 'pid') {
      state.pidUploadedFile = { name: file.name, size: buf.byteLength, pages: Math.max(1, Math.min(24, Math.ceil(buf.byteLength / 65000))), page: 1, sha256 };
      state.aiInputMode = 'pid';
      logAudit('PID_DOC_UPLOAD', file.name, `SHA-256=${sha256.slice(0, 16)}… (${buf.byteLength} bytes)`);
      showToast(`Loaded P&ID "${file.name}" · SHA-256 ${sha256.slice(0, 12)}…`);
    } else {
      const text = new TextDecoder().decode(buf);
      state.studioCsvText = text;
      state.studioCsvFile = { name: file.name, sha256 };
      state.studioCsvValidation = parseMappingRowsCsv(text, file.name, sha256, state.catalog);
      state.aiInputMode = 'csv';
      logAudit('CSV_MAP_UPLOAD', file.name, `Parsed ${state.studioCsvValidation.validRows.length} valid / ${state.studioCsvValidation.errorRows.length} errors · sha256=${sha256.slice(0, 12)}`);
      showToast(`Parsed "${file.name}": ${state.studioCsvValidation.validRows.length} valid, ${state.studioCsvValidation.errorRows.length} error rows.`);
    }
    renderStudio(pane, ctx);
  };

  pane.querySelector('#studioFileInput')?.addEventListener('change', (e) => handleStudioFile(e.target.files?.[0], 'csv'));
  pane.querySelector('#pidFileInput')?.addEventListener('change', (e) => handleStudioFile(e.target.files?.[0], 'pid'));

  const wireDrop = (el, tab) => {
    if (!el) return;
    el.addEventListener('dragover', (e) => { e.preventDefault(); el.style.borderColor = 'var(--flow-cyan)'; });
    el.addEventListener('dragleave', () => { el.style.borderColor = 'var(--flow-cyan-border)'; });
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      el.style.borderColor = 'var(--flow-cyan-border)';
      const file = e.dataTransfer?.files?.[0];
      if (file) handleStudioFile(file, tab);
    });
  };
  wireDrop(pane.querySelector('#studioDropZone'), 'csv');
  wireDrop(pane.querySelector('#pidDropZone'), 'pid');

  pane.querySelector('#csvMappingTextarea')?.addEventListener('input', (e) => {
    state.studioCsvText = e.target.value;
    state.studioCsvFile.sha256 = syncPseudoSha256Hex(state.studioCsvText);
  });
  pane.querySelector('#runCsvValidateBtn')?.addEventListener('click', async () => {
    const text = pane.querySelector('#csvMappingTextarea')?.value ?? state.studioCsvText;
    state.studioCsvText = text;
    const sha = await computeSha256Hex(text);
    state.studioCsvFile.sha256 = sha;
    state.studioCsvValidation = parseMappingRowsCsv(text, state.studioCsvFile.name, sha, state.catalog);
    showToast(`mappingRows.mjs: ${state.studioCsvValidation.validRows.length} valid · ${state.studioCsvValidation.errorRows.length} errors.`);
    renderStudio(pane, ctx);
  });
  pane.querySelector('#runCsvNormBtn')?.addEventListener('click', async () => {
    if (isViewer) return;
    const text = pane.querySelector('#csvMappingTextarea')?.value ?? state.studioCsvText;
    state.studioCsvText = text;
    const sha = await computeSha256Hex(text);
    state.studioCsvFile.sha256 = sha;
    const res = parseMappingRowsCsv(text, state.studioCsvFile.name, sha, state.catalog);
    state.studioCsvValidation = res;
    if (!res.validRows.length) {
      showToast('No valid CSV rows to stage — fix validation errors first.');
      renderStudio(pane, ctx);
      return;
    }
    const seenDevs = new Set();
    const batchDrafts = [];
    for (const row of res.validRows) {
      if (seenDevs.has(row.device_id)) continue;
      seenDevs.add(row.device_id);
      const cand = state.discoveryCandidates.find(c => c.id === row.device_id) || {
        id: row.device_id,
        kind: 'feeder',
        name: `${row.device_id} (${row.oem_model})`,
        model: row.oem_model,
        uid: row.uid,
        proto: row.protocol,
        bus: `${row.protocol} @${row.address} (${row.pollingMs}ms)`,
        ratedKw: 250,
        initKw: 118.4,
        evidenceType: row.evidenceType,
        confidence: `CSV doc_span:${sha.slice(0, 10)}`,
        alarmHi: 225,
      };
      batchDrafts.push(cand);
    }
    state.aiPendingDrafts = batchDrafts;
    const firstCand = batchDrafts[0];
    stageCatalogAssetDraft(firstCand, `CSV mappingRows.mjs (${res.validRows.length} rows, ${batchDrafts.length} devices, sha256:${sha.slice(0, 10)})`);
    showToast(`Normalized ${res.validRows.length} valid CSV rows (${batchDrafts.length} devices staged, ${res.errorRows.length} quarantined)!`);
    renderStudio(pane, ctx);
  });

  pane.querySelector('#wizScanBtn')?.addEventListener('click', () => {
    if (isViewer) return;
    state.discoveryScanned = true;
    state.unverifiedAck = false;
    logAudit('MOCK_CANDIDATES_LOADED', state.activeSite, `Loaded ${state.discoveryCandidates.length} mock catalog candidates (SIM ONLY · NO LIVE SUBNET / RS-485 SCAN)`);
    showToast(`Loaded ${state.discoveryCandidates.length} mock catalog candidates (SIM ONLY · no live network/RS-485 scan).`);
    renderStudio(pane, ctx);
  });
  pane.querySelectorAll('[data-wiz-pick]').forEach(row => {
    row.addEventListener('click', () => {
      state.discoverySelectedId = row.dataset.wizPick;
      state.unverifiedAck = false;
      renderStudio(pane, ctx);
    });
  });
  pane.querySelector('#wizUnvAck')?.addEventListener('change', (e) => {
    if (isViewer) { e.target.checked = false; return; }
    state.unverifiedAck = e.target.checked;
    renderStudio(pane, ctx);
  });
  pane.querySelector('#wizCompileBtn')?.addEventListener('click', () => {
    if (isViewer || !selCand || needsQuarantineAck) return;
    stageCatalogAssetDraft(selCand, 'Mock Candidate Staging (SIM ONLY)');
    showToast(`Staged mock candidate ${selCand.id} (${selCand.model}) — review diff before signing.`);
    renderStudio(pane, ctx);
  });

  pane.querySelector('#runAiDraftBtn')?.addEventListener('click', () => {
    if (promptBlocked || isViewer) return;
    const promptTxt = (pane.querySelector('#aiPromptBox')?.value || state.aiPrompt || '').trim();
    state.aiPrompt = promptTxt;
    const low = promptTxt.toLowerCase();

    // Deterministic keyword match against prebuilt candidates ONLY (NO local LLM / NO prompt-to-code execution)
    const matchedCand = state.discoveryCandidates.find((c) => {
      const tokens = `${c.id} ${c.model} ${c.name} ${c.kind || ''} ${c.proto || ''}`
        .toLowerCase()
        .split(/[^a-z0-9-]+/)
        .filter(tok => tok.length >= 3 && !['the', 'and', 'for', 'sim', 'unit', 'bus'].includes(tok));
      return tokens.some(tok => low.includes(tok));
    });

    if (!matchedCand) {
      state.aiPromptUnsupported = {
        prompt: promptTxt,
        ts: new Date().toISOString(),
      };
      logAudit('PREBUILT_DRAFT_UNSUPPORTED', 'studio-prompt', 'UNSUPPORTED CUSTOM REQUIREMENT — NO MODEL EXECUTION (PREBUILT CANDIDATES ONLY)');
      showToast('UNSUPPORTED CUSTOM REQUIREMENT — NO MODEL EXECUTION (PREBUILT CANDIDATES ONLY).');
      renderStudio(pane, ctx);
      return;
    }

    state.aiPromptUnsupported = null;
    state.discoverySelectedId = matchedCand.id;
    stageCatalogAssetDraft(matchedCand, `DETERMINISTIC PREBUILT DRAFT PREVIEW (${matchedCand.id} · NO LOCAL LLM)`);
    showToast(`Staged deterministic prebuilt candidate ${matchedCand.id} (${matchedCand.model}) — NO LOCAL LLM / NO PROMPT-TO-CODE EXECUTION.`);
    renderStudio(pane, ctx);
  });
  pane.querySelector('#runPidHealBtn')?.addEventListener('click', () => {
    if (llmDisabled || isViewer) return;
    const f = state.pidUploadedFile;
    state.pidSelfHealLog = [
      '=== ILLUSTRATIVE MOCK SELF-HEAL PREVIEW · NEEDS_INPUT (NO REAL P&ID PARSER) ===',
      `File hashed locally: ${f.name} (${f.size || 0} bytes, sha256:${f.sha256.slice(0, 16)}…)`,
      'Status: NEEDS_INPUT — No real PDF/P&ID vision parser is attached in this local workstation prototype.',
      'Action: Upload a structured register CSV in the "CSV Upload" tab for real deterministic row validation.',
      'Zero IR draft staged · Zero PASS fabricated.',
    ];
    logAudit('PID_PREVIEW_ONLY', f.name, 'Illustrative P&ID preview displayed (NEEDS_INPUT — no real parser)');
    showToast('ILLUSTRATIVE PREVIEW ONLY (NEEDS_INPUT): No real P&ID parser attached — use CSV tab for real validation.');
    renderStudio(pane, ctx);
  });

  pane.querySelector('#pubDraftBtn')?.addEventListener('click', async () => {
    if (state.role !== 'publisher') return;
    const res = await publishStagedDraft();
    if (!res?.ok) {
      showToast(res?.error || 'Publish failed — draft remains staged and unverified.');
      renderStudio(pane, ctx);
      return;
    }
    const statusTxt = res.verified ? 'Server Ed25519 VERIFIED' : 'PENDING SERVER VERIFICATION';
    showToast(`Published ${res.nextRev} (${statusTxt}) · ${res.assetId} (${res.model}) [SIM_CANDIDATE].`);
    renderStudio(pane, ctx);
  });

  pane.querySelector('#discardDraftBtn')?.addEventListener('click', () => {
    if (isViewer) return;
    state.aiPendingDraft = null;
    renderStudio(pane, ctx);
  });

  restoreFocus(pane, focusSnap);
}

// ==================== VIEW 7: STUDIO-GRADE 2D CAD ↔ 3D PREVIEW DESIGNER ====================
let cadDragAbort = null;
let cad3dHitBoxes = [];

function ensureDesignerState() {
  if (!state.authoredSldCoords) {
    state.authoredSldCoords = state.projectLock?.authoredSldCoords ? structuredClone(state.projectLock.authoredSldCoords) : {};
  }
  if (!state.authoredSldEdges) {
    state.authoredSldEdges = state.projectLock?.authoredSldEdges ? structuredClone(state.projectLock.authoredSldEdges) : {};
  }
  if (!Array.isArray(state.cadBusbars)) {
    state.cadBusbars = [{ id: 'BUS-1', label: '415V MAIN BUSBAR', x: 40, y: 152, width: 580 }];
  }
  if (!Array.isArray(state.cadAnnotations)) {
    state.cadAnnotations = [{ id: 'NOTE-1', text: 'IEC 60617 · READ_ONLY', x: 480, y: 20 }];
  }
  if (state.cadConnectMode === undefined) state.cadConnectMode = false;
  if (state.cadConnectFrom === undefined) state.cadConnectFrom = null;
  if (state.cad3dAngle === undefined) state.cad3dAngle = 45;
  if (state.cadSelectedKind === undefined) state.cadSelectedKind = 'node'; // 'node' | 'busbar' | 'note'
}

function pushCadUndo() {
  state.cadUndoStack.push(JSON.stringify({
    nodes: state.cadNodes,
    edges: state.cadEdges,
    busbars: state.cadBusbars || [],
    annotations: state.cadAnnotations || [],
  }));
  if (state.cadUndoStack.length > 30) state.cadUndoStack.shift();
  state.cadRedoStack = [];
}

function findNonOverlappingCadSlot(nodes) {
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 5; col++) {
      const x = 40 + col * 160;
      const y = 60 + row * 90;
      if (!nodes.some(n => Math.abs(n.x - x) < 140 && Math.abs(n.y - y) < 68)) {
        return { x, y };
      }
    }
  }
  return { x: 60 + (nodes.length * 40) % 400, y: 300 };
}

function drawDesigner3DPreview(canvas, snap) {
  if (!canvas) return;
  const rect = canvas.parentElement?.getBoundingClientRect();
  const w = Math.max(320, Math.round(rect?.width || 560));
  const h = Math.max(300, Math.round(rect?.height || 420));
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  const isLight = state.theme === 'light';
  const rad = ((state.cad3dAngle ?? 45) * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);

  ctx.fillStyle = isLight ? '#DBE1E9' : '#0B0E12';
  ctx.fillRect(0, 0, w, h);

  const cx = w / 2;
  const cy = h / 2 + 26;
  const project = (wx, wz) => {
    const rx = wx * cosA - wz * sinA;
    const rz = wx * sinA + wz * cosA;
    return [cx + rx * 0.92, cy + rz * 0.44];
  };

  // Rotated isometric floor slab
  const slab = [[-190, -105], [190, -105], [190, 105], [-190, 105]].map(([x, z]) => project(x, z));
  ctx.fillStyle = isLight ? '#D2DAE5' : '#181D24';
  ctx.strokeStyle = isLight ? '#0284C7' : '#22C3E6';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  slab.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Draw authored Busbars in 3D preview
  (state.cadBusbars || []).forEach(b => {
    const bx1 = ((b.x - 320) / 340) * 165;
    const bx2 = (((b.x + b.width) - 320) / 340) * 165;
    const bz = ((b.y - 160) / 180) * 82;
    const [p1x, p1y] = project(bx1, bz);
    const [p2x, p2y] = project(bx2, bz);
    ctx.strokeStyle = isLight ? '#0284C7' : '#22C3E6';
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.moveTo(p1x, p1y - 28);
    ctx.lineTo(p2x, p2y - 28);
    ctx.stroke();
  });

  // Map each CAD node into rotated isometric 3D coordinates
  const mapNodeIso = (n) => {
    const wx = ((n.x - 320) / 340) * 165;
    const wz = ((n.y - 160) / 180) * 82;
    return project(wx, wz);
  };

  // Draw 3D bus conduits from cadEdges
  const nodeMap = Object.fromEntries(state.cadNodes.map(n => [n.id, n]));
  ctx.strokeStyle = isLight ? '#0284C7' : '#22C3E6';
  ctx.lineWidth = 1.6;
  ctx.setLineDash([5, 4]);
  state.cadEdges.forEach(([aId, bId]) => {
    const a = nodeMap[aId], b = nodeMap[bId];
    if (!a || !b) return;
    const [ax, ay] = mapNodeIso(a);
    const [bx, by] = mapNodeIso(b);
    ctx.beginPath();
    ctx.moveTo(ax, ay - 26);
    ctx.lineTo(bx, by - 26);
    ctx.stroke();
  });
  ctx.setLineDash([]);

  // Painter's depth sort by projected Y
  const sorted = [...state.cadNodes]
    .map(n => { const [sx, sy] = mapNodeIso(n); return { n, sx, sy }; })
    .sort((a, b) => a.sy - b.sy);

  const plates = [];
  cad3dHitBoxes = [];
  sorted.forEach(({ n, sx, sy }) => {
    const isSel = state.cadSelectedKind === 'node' && n.id === state.cadSelected;
    const liveA = n.assetRef && snap.assets[n.assetRef];
    const bh = n.type === 'breaker' ? 38 : n.type === 'transformer' ? 34 : n.type === 'solar' ? 22 : 28;
    const bw = 26;

    // Top face
    ctx.fillStyle = isSel ? (isLight ? '#0284C7' : '#22C3E6') : (n.type === 'solar' ? '#10B981' : (isLight ? '#64748B' : '#3B4657'));
    ctx.beginPath();
    ctx.moveTo(sx, sy - bh - 11);
    ctx.lineTo(sx + bw, sy - bh);
    ctx.lineTo(sx, sy - bh + 11);
    ctx.lineTo(sx - bw, sy - bh);
    ctx.closePath();
    ctx.fill();

    // Left face
    ctx.fillStyle = isLight ? '#475569' : '#262F3D';
    ctx.beginPath();
    ctx.moveTo(sx - bw, sy - bh);
    ctx.lineTo(sx, sy - bh + 11);
    ctx.lineTo(sx, sy + 11);
    ctx.lineTo(sx - bw, sy);
    ctx.closePath();
    ctx.fill();

    // Right face
    ctx.fillStyle = isLight ? '#334155' : '#1D2430';
    ctx.beginPath();
    ctx.moveTo(sx + bw, sy - bh);
    ctx.lineTo(sx, sy - bh + 11);
    ctx.lineTo(sx, sy + 11);
    ctx.lineTo(sx + bw, sy);
    ctx.closePath();
    ctx.fill();

    cad3dHitBoxes.push({ id: n.id, x: sx - bw, y: sy - bh - 12, w: bw * 2, h: bh + 24 });

    const shortId = n.assetRef || n.id.replace(/^D-/, '');
    const valStr = liveA && isAssetAllowed(n.assetRef) ? ` ${liveA.kw.toFixed(0)}kW` : '';
    const txt = `${shortId}${valStr}`;
    ctx.font = '600 9.5px Consolas, monospace';
    const tw = ctx.measureText(txt).width + 10;
    plates.push({ txt, x: Math.max(6, Math.min(w - tw - 6, sx - tw / 2)), y: Math.max(38, Math.min(h - 22, sy - bh - 28)), w: tw, h: 15, isSel });
  });

  // Zero-overlap label de-overlap solver
  for (let pass = 0; pass < 10; pass++) {
    for (let i = 0; i < plates.length; i++) {
      for (let j = i + 1; j < plates.length; j++) {
        const a = plates[i], b = plates[j];
        const ox = Math.min(a.x + a.w + 4, b.x + b.w + 4) - Math.max(a.x, b.x);
        const oy = Math.min(a.y + a.h + 3, b.y + b.h + 3) - Math.max(a.y, b.y);
        if (ox > 0 && oy > 0) {
          a.y = Math.max(38, a.y - oy / 2 - 1);
          b.y = Math.min(h - 22, b.y + oy / 2 + 1);
        }
      }
    }
  }
  for (const p of plates) {
    ctx.fillStyle = isLight ? 'rgba(255,255,255,0.94)' : 'rgba(14,18,24,0.92)';
    ctx.fillRect(p.x, p.y, p.w, p.h);
    ctx.strokeStyle = p.isSel ? (isLight ? '#0284C7' : '#22C3E6') : '#64748B';
    ctx.strokeRect(p.x, p.y, p.w, p.h);
    ctx.fillStyle = isLight ? '#12161D' : '#ECEFF4';
    ctx.textAlign = 'center';
    ctx.fillText(p.txt, p.x + p.w / 2, p.y + 10.5);
  }

  ctx.fillStyle = isLight ? '#434C5B' : '#9BA4B2';
  ctx.font = '600 10px Consolas, monospace';
  ctx.textAlign = 'left';
  ctx.fillText(`3D LIVE PREVIEW · ${state.cadNodes.length} NODES · ${state.cadEdges.length} WIRES · ${state.cad3dAngle}° · CLICK NODE TO INSPECT`, 12, 22);
}

export function renderDesigner(pane, ctx) {
  ensureDesignerState();
  const focusSnap = captureFocus(pane);

  if (cadDragAbort) { cadDragAbort.abort(); cadDragAbort = null; }
  cadDragAbort = new AbortController();
  const { signal } = cadDragAbort;

  const snap = getEffectiveSnapshot();
  const selNode = state.cadSelectedKind === 'node' ? (state.cadNodes.find(n => n.id === state.cadSelected) || state.cadNodes[0]) : null;
  const selBusbar = state.cadSelectedKind === 'busbar' ? (state.cadBusbars || []).find(b => b.id === state.cadSelected) : null;
  const selNote = state.cadSelectedKind === 'note' ? (state.cadAnnotations || []).find(a => a.id === state.cadSelected) : null;
  const hasAuthored = !!(state.authoredSldCoords?.[state.activeSite] && Object.keys(state.authoredSldCoords[state.activeSite]).length);

  const renderEdges = () => {
    if (!state.cadAutoRoute) return '';
    const map = Object.fromEntries(state.cadNodes.map(n => [n.id, n]));
    return state.cadEdges.map(([aId, bId], idx) => {
      const a = map[aId], b = map[bId];
      if (!a || !b) return '';
      const x1 = a.x + 68, y1 = a.y + 30;
      const x2 = b.x + 68, y2 = b.y + 30;
      const midX = Math.round((x1 + x2) / 2);
      const d = `M ${x1} ${y1} L ${midX} ${y1} L ${midX} ${y2} L ${x2} ${y2}`;
      return `<path data-cad-edge="${idx}" d="${d}" fill="none" stroke="var(--flow-cyan)" stroke-width="${state.cadConnectMode ? 2.6 : 1.8}" style="cursor:${state.cadConnectMode ? 'pointer' : 'default'};" class="${state.cadLivePreview ? 'flow-dash' : ''}" />`;
    }).join('');
  };

  const renderBusbars = () => (state.cadBusbars || []).map(b => {
    const isSel = state.cadSelectedKind === 'busbar' && state.cadSelected === b.id;
    return `
      <g class="cad-busbar" data-cad-bus="${escHtml(b.id)}" transform="translate(${b.x}, ${b.y})" style="cursor:grab;">
        <rect width="${b.width}" height="14" rx="2" fill="var(--flow-cyan-bg)" stroke="${isSel ? 'var(--status-warn)' : 'var(--flow-cyan)'}" stroke-width="${isSel ? 2 : 1.4}" />
        <line x1="4" y1="7" x2="${b.width - 4}" y2="7" stroke="var(--flow-cyan)" stroke-width="2.4" />
        <text x="8" y="-4" font-family="var(--font-mono)" font-size="9" font-weight="700" fill="var(--flow-cyan)">${escHtml(b.label)}</text>
      </g>`;
  }).join('');

  const renderAnnotations = () => (state.cadAnnotations || []).map(a => {
    const isSel = state.cadSelectedKind === 'note' && state.cadSelected === a.id;
    const boxW = Math.max(110, a.text.length * 6.8 + 18);
    return `
      <g class="cad-note" data-cad-note="${escHtml(a.id)}" transform="translate(${a.x}, ${a.y})" style="cursor:grab;">
        <rect width="${boxW}" height="24" rx="2" fill="var(--bg-input)" stroke="${isSel ? 'var(--flow-cyan)' : 'var(--border-strong)'}" stroke-dasharray="3 2" stroke-width="${isSel ? 1.8 : 1}" />
        <text x="8" y="15.5" font-family="var(--font-mono)" font-size="9.5" fill="var(--text-secondary)">${escHtml(a.text)}</text>
      </g>`;
  }).join('');

  const renderNodes = () => state.cadNodes.map(n => {
    const sym = CAD_SYMBOLS_12.find(s => s.type === n.type) || CAD_SYMBOLS_12[0];
    const isSel = state.cadSelectedKind === 'node' && n.id === state.cadSelected;
    const isWireSrc = state.cadConnectMode && state.cadConnectFrom === n.id;
    const liveA = n.assetRef && snap.assets[n.assetRef];
    const liveVal = state.cadLivePreview && liveA && isAssetAllowed(n.assetRef) ? `${liveA.kw.toFixed(1)} kW` : n.uid.slice(0, 12);
    return `
      <g class="cad-node" data-cad-id="${escHtml(n.id)}" transform="translate(${n.x}, ${n.y})" style="cursor:${state.cadConnectMode ? 'crosshair' : 'grab'};">
        <rect width="136" height="60" rx="2" fill="var(--bg-elevated)" stroke="${isWireSrc ? 'var(--status-warn)' : isSel ? 'var(--flow-cyan)' : 'var(--border-strong)'}" stroke-width="${isWireSrc || isSel ? 2.2 : 1.2}" />
        <g transform="translate(4, 14)" style="color:${sym.color};">${sym.glyph}</g>
        <text x="44" y="21" font-family="var(--font-mono)" font-size="10.5" font-weight="700" fill="var(--text-primary)">${escHtml(n.label.slice(0, 14))}</text>
        <text x="44" y="36" class="cad-live-val" data-cad-ref="${escHtml(n.assetRef || '')}" font-family="var(--font-mono)" font-size="9.5" fill="var(--flow-cyan)">${escHtml(liveVal)}</text>
        <text x="44" y="50" font-family="var(--font-mono)" font-size="8.5" fill="var(--text-muted)">(${n.x}, ${n.y}) · ${escHtml(sym.code)}</text>
      </g>`;
  }).join('');

  pane.innerHTML = `
    <div class="view-header">
      <div>
        <div class="view-title">
          <span>${escHtml(t('des.title'))}</span>
          <span class="chip cyan">${escHtml(state.activeSite)} · ${state.cadNodes.length} Nodes · ${state.cadEdges.length} Wires</span>
          ${hasAuthored ? '<span class="chip ok">Authored SLD Saved</span>' : '<span class="chip ok">DOMParser SVG Gate</span>'}
        </div>
        <div class="view-sub">${escHtml(t('sub.designer'))}</div>
      </div>
      <div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;">
        <div class="seg-group">
          <button class="seg-btn ${state.designerViewTab === '2d' ? 'active' : ''}" data-dtab="2d">2D CAD</button>
          <button class="seg-btn ${state.designerViewTab === '3d' ? 'active' : ''}" data-dtab="3d">${escHtml(t('des.3dTab', '3D Preview', '3D প্রিভিউ'))}</button>
        </div>
        <button class="btn sm ${state.cadConnectMode ? 'warn' : ''}" id="cadToggleConnect">${escHtml(t('des.connect', 'Connect', 'ওয়্যার সংযোগ'))}: ${state.cadConnectMode ? 'ON' : 'OFF'}</button>
        <button class="btn sm" id="cadUndo" ${!state.cadUndoStack.length ? 'disabled' : ''}>↶ (${state.cadUndoStack.length})</button>
        <button class="btn sm" id="cadRedo" ${!state.cadRedoStack.length ? 'disabled' : ''}>↷ (${state.cadRedoStack.length})</button>
        <button class="btn sm" id="cadZoomOut">−</button>
        <span class="chip num">${state.cadZoom}%</span>
        <button class="btn sm" id="cadZoomIn">+</button>
        <button class="btn sm" id="cadResetView">${escHtml(t('des.reset', 'Reset', 'রিসেট'))}</button>
        <button class="btn sm ${state.cadAutoRoute ? 'primary' : ''}" id="cadToggleRoute">Route: ${state.cadAutoRoute ? 'ON' : 'OFF'}</button>
        <button class="btn sm ok" id="cadPublishLive" ${state.role !== 'publisher' ? 'disabled title="Publisher role required"' : ''}>⬆ ${escHtml(t('des.publish', 'Publish to Live 2D + 3D', 'লাইভ 2D + 3D-এ পাবলিশ'))}</button>
      </div>
    </div>

    ${state.cadConnectMode ? `
      <div style="margin-bottom:6px;padding:5px 9px;border:1px solid var(--status-warn-border);background:var(--status-warn-bg);color:var(--status-warn);font-size:11px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
        <span><strong>${escHtml(t('des.wireBanner', 'Wire Draw Mode ACTIVE:', 'ওয়্যার ড্র মোড চালু:'))}</strong> ${state.cadConnectFrom ? `Source <code>${escHtml(state.cadConnectFrom)}</code> selected — click target node to add/remove wire.` : 'Click Node A then Node B to add or toggle a wire edge (or click an existing wire to delete it).'}</span>
        ${state.cadConnectFrom ? '<button class="btn sm" id="cadCancelWire">Cancel Source</button>' : ''}
      </div>` : ''}

    <div class="cad-workspace">
      <!-- COMPACT LEFT 12-SYMBOL PALETTE + BUSBAR & TEXT ANNOTATION -->
      <div class="panel" style="margin:0;">
        <div class="panel-head"><span class="pane-title">${escHtml(t('des.palette'))}</span></div>
        <div class="panel-body" style="padding:5px;display:flex;flex-direction:column;gap:5px;">
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;">
            <button class="btn sm primary" id="cadAddBusbar" title="Place 415V/11kV Busbar">+ ${escHtml(t('des.busbar', 'Busbar', 'বাসবার'))}</button>
            <button class="btn sm" id="cadAddNote" title="Place Text Annotation">+ ${escHtml(t('des.note', 'Text Note', 'নোট'))}</button>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;max-height:352px;overflow-y:auto;">
            ${CAD_SYMBOLS_12.map(s => `
              <button class="btn sm" style="height:auto;padding:5px 3px;flex-direction:column;gap:2px;" data-add-sym="${escHtml(s.type)}" title="Place ${escHtml(s.label)} on Canvas">
                <svg width="30" height="22" viewBox="0 0 36 28" style="color:${s.color};">${s.glyph}</svg>
                <span style="font-size:9px;white-space:normal;text-align:center;line-height:1.15;">${escHtml(s.code)}</span>
              </button>
            `).join('')}
          </div>
        </div>
      </div>

      <!-- CENTER BOARD: 2D CAD OR 3D LIVE PREVIEW -->
      <div class="cad-board" id="cadBoard">
        ${state.designerViewTab === '2d' ? `
          <svg id="cadSvg" width="100%" height="100%" viewBox="${-state.cadPan.x} ${-state.cadPan.y} ${Math.round(740 * 100 / state.cadZoom)} ${Math.round(430 * 100 / state.cadZoom)}">
            <defs>
              <pattern id="cadGrid20" width="20" height="20" patternUnits="userSpaceOnUse">
                <path d="M 20 0 L 0 0 0 20" fill="none" stroke="var(--sld-grid)" stroke-width="0.8"/>
              </pattern>
            </defs>
            <rect x="-1000" y="-1000" width="3000" height="3000" fill="url(#cadGrid20)" />
            <g id="cadGuides"></g>
            <g id="cadBusbarsLayer">${renderBusbars()}</g>
            <g id="cadEdgesLayer">${renderEdges()}</g>
            <g id="cadNodesLayer">${renderNodes()}</g>
            <g id="cadNotesLayer">${renderAnnotations()}</g>
          </svg>
        ` : `
          <div style="position:absolute;top:6px;right:8px;z-index:5;display:flex;align-items:center;gap:6px;background:var(--bg-glass);border:1px solid var(--border-subtle);padding:3px 7px;font-size:10px;">
            <span>${escHtml(t('des.angle', 'Angle', 'কোণ'))}: <strong class="num" id="cad3dAngleLbl">${state.cad3dAngle}°</strong></span>
            <input type="range" id="cad3dAngleSlider" min="0" max="360" step="5" value="${state.cad3dAngle}" style="width:92px;" />
          </div>
          <canvas id="cad3dPreviewCanvas" style="width:100%;height:100%;display:block;cursor:pointer;"></canvas>
        `}
      </div>

      <!-- RIGHT PROPERTIES + CATALOG BINDING + DOMPARSER SANITIZER -->
      <div style="display:flex;flex-direction:column;gap:8px;">
        <div class="panel" style="margin:0;">
          <div class="panel-head"><span class="pane-title">${escHtml(t('des.props'))}</span></div>
          <div class="panel-body" style="padding:8px;">
            ${selBusbar ? `
              <div class="kv-table" style="margin-bottom:6px;">
                <div class="kv-item"><span class="k">Busbar ID</span><span class="v num">${escHtml(selBusbar.id)}</span></div>
                <div class="kv-item"><span class="k">Pos / Width</span><span class="v num">(${selBusbar.x},${selBusbar.y}) · ${selBusbar.width}px</span></div>
              </div>
              <label style="display:block;font-size:10px;color:var(--text-muted);margin-bottom:2px;">Busbar Label</label>
              <input class="input" id="cadBusLabelEdit" value="${escHtml(selBusbar.label)}" style="margin-bottom:6px;" />
              <label style="display:block;font-size:10px;color:var(--text-muted);margin-bottom:2px;">Width (px)</label>
              <input class="input num" id="cadBusWidthEdit" type="number" min="140" max="900" step="20" value="${selBusbar.width}" style="margin-bottom:6px;" />
              <div style="display:flex;gap:5px;">
                <button class="btn sm primary" id="cadApplyBus" style="flex:1;">${escHtml(t('act.save'))}</button>
                <button class="btn sm crit" id="cadDelBus">${escHtml(t('act.delete'))}</button>
              </div>
            ` : selNote ? `
              <div class="kv-table" style="margin-bottom:6px;">
                <div class="kv-item"><span class="k">Note ID</span><span class="v num">${escHtml(selNote.id)}</span></div>
                <div class="kv-item"><span class="k">Position</span><span class="v num">(${selNote.x},${selNote.y})</span></div>
              </div>
              <label style="display:block;font-size:10px;color:var(--text-muted);margin-bottom:2px;">Annotation Text</label>
              <input class="input" id="cadNoteTextEdit" value="${escHtml(selNote.text)}" style="margin-bottom:6px;" />
              <div style="display:flex;gap:5px;">
                <button class="btn sm primary" id="cadApplyNote" style="flex:1;">${escHtml(t('act.save'))}</button>
                <button class="btn sm crit" id="cadDelNote">${escHtml(t('act.delete'))}</button>
              </div>
            ` : selNode ? `
              <div class="kv-table" style="margin-bottom:6px;">
                <div class="kv-item"><span class="k">Node ID</span><span class="v num">${escHtml(selNode.id)}</span></div>
                <div class="kv-item"><span class="k">Unique point_uid</span><span class="v num" style="color:var(--flow-cyan);font-size:10px;" title="${escHtml(selNode.uid || '')}">${escHtml(selNode.uid || '—')}</span></div>
                <div class="kv-item"><span class="k">Symbol / Pos</span><span class="v num">${escHtml(selNode.type)} (${selNode.x},${selNode.y})</span></div>
              </div>
              <label style="display:block;font-size:10px;color:var(--text-muted);margin-bottom:2px;">Label</label>
              <input class="input" id="cadLabelEdit" value="${escHtml(selNode.label)}" ${state.role === 'viewer' ? 'readonly' : ''} style="margin-bottom:6px;" />
              <label style="display:block;font-size:10px;color:var(--text-muted);margin-bottom:2px;">Catalog Profile Ref (30 Seeded Samples — updates catalogRef only, preserves unique uid)</label>
              <select class="tb-select" id="cadUidBind" ${state.role === 'viewer' ? 'disabled' : ''} style="width:100%;max-width:none;margin-bottom:6px;">
                <option value="" ${!selNode.catalogRef ? 'selected' : ''}>— Unbound (Catalog Ref None) —</option>
                ${selNode.catalogRef && !state.catalog.some(c => c.uid === selNode.catalogRef) ? `<option value="${escHtml(selNode.catalogRef)}" selected>${escHtml(selNode.catalogRef)} (Custom Ref)</option>` : ''}
                ${state.catalog.map(c => `<option value="${escHtml(c.uid)}" ${c.uid === selNode.catalogRef ? 'selected' : ''}>${escHtml(c.oem)} · ${escHtml(c.uid.slice(0, 10))}…</option>`).join('')}
              </select>
              <div style="display:flex;gap:5px;">
                <button class="btn sm primary" id="cadApplyLabel" style="flex:1;" ${state.role === 'viewer' ? 'disabled' : ''}>${escHtml(t('act.save'))}</button>
                <button class="btn sm crit" id="cadDelNode" ${state.role === 'viewer' ? 'disabled' : ''}>${escHtml(t('act.delete'))}</button>
              </div>
            ` : '<div style="color:var(--text-muted);">Select a symbol, busbar, or note on canvas.</div>'}
          </div>
        </div>

        <div class="panel" style="margin:0;">
          <div class="panel-head"><span class="pane-title">${escHtml(t('des.sanitizer'))}</span></div>
          <div class="panel-body" style="padding:8px;">
            <button class="btn sm warn" id="testSvgXss" style="width:100%;margin-bottom:6px;">${escHtml(t('des.testXss', 'Test Malicious SVG (<script> + onload)', 'ক্ষতিকর SVG পরীক্ষা (<script> + onload)'))}</button>
            ${state.svgSanitizeResult ? `
              <div class="kv-table" style="margin:0;">
                <div class="kv-item"><span class="k">Verdict</span><span class="v"><span class="chip ok">SAFE · ${state.svgSanitizeResult.strippedCount} STRIPPED</span></span></div>
                <div class="kv-item"><span class="k">Blocked</span><span class="v" style="font-size:9.5px;">${escHtml(state.svgSanitizeResult.warnings.slice(0, 3).join('; '))}</span></div>
              </div>` : '<div style="font-size:10px;color:var(--text-muted);">DOMParser allowlist gate verified (zero dangerouslySetInnerHTML).</div>'}
          </div>
        </div>
      </div>
    </div>
  `;

  if (state.designerViewTab === '3d') {
    const c3d = pane.querySelector('#cad3dPreviewCanvas');
    drawDesigner3DPreview(c3d, snap);
    pane.querySelector('#cad3dAngleSlider')?.addEventListener('input', (e) => {
      state.cad3dAngle = Number(e.target.value);
      const lbl = pane.querySelector('#cad3dAngleLbl');
      if (lbl) lbl.textContent = `${state.cad3dAngle}°`;
      drawDesigner3DPreview(c3d, getEffectiveSnapshot());
    });
    c3d?.addEventListener('click', (e) => {
      const r = c3d.getBoundingClientRect();
      const mx = e.clientX - r.left;
      const my = e.clientY - r.top;
      for (let i = cad3dHitBoxes.length - 1; i >= 0; i--) {
        const b = cad3dHitBoxes[i];
        if (mx >= b.x && mx <= b.x + b.w && my >= b.y && my <= b.y + b.h) {
          state.cadSelectedKind = 'node';
          state.cadSelected = b.id;
          renderDesigner(pane, ctx);
          return;
        }
      }
    });
  }

  pane.querySelectorAll('[data-dtab]').forEach(b => {
    b.addEventListener('click', () => { state.designerViewTab = b.dataset.dtab; renderDesigner(pane, ctx); });
  });
  pane.querySelector('#cadToggleConnect')?.addEventListener('click', () => {
    state.cadConnectMode = !state.cadConnectMode;
    state.cadConnectFrom = null;
    renderDesigner(pane, ctx);
  });
  pane.querySelector('#cadCancelWire')?.addEventListener('click', () => {
    state.cadConnectFrom = null;
    renderDesigner(pane, ctx);
  });
  pane.querySelector('#cadUndo')?.addEventListener('click', () => {
    if (state.role === 'viewer' || !state.cadUndoStack.length) return;
    state.cadRedoStack.push(JSON.stringify({ nodes: state.cadNodes, edges: state.cadEdges, busbars: state.cadBusbars, annotations: state.cadAnnotations }));
    const prev = JSON.parse(state.cadUndoStack.pop());
    state.cadNodes = prev.nodes || [];
    state.cadEdges = prev.edges || [];
    if (Array.isArray(prev.busbars)) state.cadBusbars = prev.busbars;
    if (Array.isArray(prev.annotations)) state.cadAnnotations = prev.annotations;
    saveCadDraft();
    renderDesigner(pane, ctx);
  });
  pane.querySelector('#cadRedo')?.addEventListener('click', () => {
    if (state.role === 'viewer' || !state.cadRedoStack.length) return;
    state.cadUndoStack.push(JSON.stringify({ nodes: state.cadNodes, edges: state.cadEdges, busbars: state.cadBusbars, annotations: state.cadAnnotations }));
    const next = JSON.parse(state.cadRedoStack.pop());
    state.cadNodes = next.nodes || [];
    state.cadEdges = next.edges || [];
    if (Array.isArray(next.busbars)) state.cadBusbars = next.busbars;
    if (Array.isArray(next.annotations)) state.cadAnnotations = next.annotations;
    saveCadDraft();
    renderDesigner(pane, ctx);
  });
  pane.querySelector('#cadZoomIn')?.addEventListener('click', () => { state.cadZoom = Math.min(180, state.cadZoom + 20); renderDesigner(pane, ctx); });
  pane.querySelector('#cadZoomOut')?.addEventListener('click', () => { state.cadZoom = Math.max(60, state.cadZoom - 20); renderDesigner(pane, ctx); });
  pane.querySelector('#cadResetView')?.addEventListener('click', () => { state.cadZoom = 100; state.cadPan = { x: 0, y: 0 }; renderDesigner(pane, ctx); });
  pane.querySelector('#cadToggleRoute')?.addEventListener('click', () => { state.cadAutoRoute = !state.cadAutoRoute; renderDesigner(pane, ctx); });

  pane.querySelector('#cadAddBusbar')?.addEventListener('click', () => {
    if (state.role === 'viewer') return;
    pushCadUndo();
    const id = `BUS-${(state.cadBusbars?.length || 0) + 1}`;
    const y = 140 + ((state.cadBusbars?.length || 0) % 3) * 100;
    state.cadBusbars.push({ id, label: `415V BUSBAR ${id}`, x: 40, y, width: 520 });
    state.cadSelectedKind = 'busbar';
    state.cadSelected = id;
    saveCadDraft();
    showToast(`Placed ${id} on CAD canvas.`);
    renderDesigner(pane, ctx);
  });
  pane.querySelector('#cadAddNote')?.addEventListener('click', () => {
    if (state.role === 'viewer') return;
    pushCadUndo();
    const id = `NOTE-${(state.cadAnnotations?.length || 0) + 1}`;
    state.cadAnnotations.push({ id, text: `Zone Note #${(state.cadAnnotations?.length || 0) + 1}`, x: 60 + ((state.cadAnnotations?.length || 0) * 40) % 360, y: 20 });
    state.cadSelectedKind = 'note';
    state.cadSelected = id;
    saveCadDraft();
    showToast(`Placed text annotation ${id}.`);
    renderDesigner(pane, ctx);
  });

  pane.querySelector('#cadPublishLive')?.addEventListener('click', async () => {
    if (state.role !== 'publisher') {
      showToast('Publisher role required to publish CAD changes.');
      return;
    }
    const btn = pane.querySelector('#cadPublishLive');
    if (btn) btn.disabled = true;
    showToast('Submitting CAD publish to server for Ed25519 verification…');
    const res = await publishCadToLive();
    if (!res?.ok) {
      showToast(res?.error || 'Server rejected CAD publish — runtime bundle unchanged.');
      renderDesigner(pane, ctx);
      return;
    }

    // Persist authored (x, y) coordinates for Operator Console 2D SLD (Auto Grid vs Authored CAD Layout)
    const coords = {};
    state.cadNodes.forEach((n) => {
      const assetId = n.assetRef && state.assets[n.assetRef] ? n.assetRef : n.id.replace(/^D-/, '').toUpperCase();
      coords[assetId] = { x: n.x, y: n.y, type: n.type, label: n.label };
    });
    if (!state.authoredSldCoords) state.authoredSldCoords = {};
    if (!state.authoredSldEdges) state.authoredSldEdges = {};
    state.authoredSldCoords[state.activeSite] = coords;
    state.authoredSldEdges[state.activeSite] = state.cadEdges.map(e => [...e]);
    savePref('authoredSldCoords', state.authoredSldCoords);
    saveProjectLock({ authoredSldCoords: state.authoredSldCoords, authoredSldEdges: state.authoredSldEdges });
    saveCadDraft();

    const verLabel = res.verified === true
      ? 'Ed25519 VERIFIED'
      : res.offline
        ? 'UNVERIFIED (Backend Offline)'
        : 'PENDING SERVER SIGN';
    showToast(`CAD Publish ${res.nextRev} [${verLabel}]: +${res.added || 0} added, ${res.updated || 0} updated${res.removed ? `, -${res.removed} removed` : ''}.`);
    renderDesigner(pane, ctx);
  });

  pane.querySelectorAll('[data-add-sym]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (state.role === 'viewer') return;
      pushCadUndo();
      const sym = CAD_SYMBOLS_12.find(s => s.type === btn.dataset.addSym);
      if (!sym) return;
      const slot = findNonOverlappingCadSlot(state.cadNodes);
      const minted = createCanonicalCadNode(sym, state.cadNodes, state.activeProjectId || state.activeSite);
      const id = minted.id;
      state.cadNodes.push({
        ...minted,
        id,
        type: minted.type || sym.type,
        label: minted.label || `${sym.code}-${state.cadNodes.length + 1}`,
        origLabel: minted.origLabel ?? '',
        labelEdited: minted.labelEdited ?? true,
        x: slot.x,
        y: slot.y,
        uid: minted.uid,
        catalogRef: minted.catalogRef ?? (state.catalog[0]?.uid || null),
        assetRef: minted.assetRef ?? null,
      });
      if (state.cadSelectedKind === 'node' && state.cadSelected) state.cadEdges.push([state.cadSelected, id]);
      state.cadSelectedKind = 'node';
      state.cadSelected = id;
      saveCadDraft();
      renderDesigner(pane, ctx);
    });
  });

  pane.querySelector('#cadApplyLabel')?.addEventListener('click', () => {
    if (state.role === 'viewer' || !selNode) return;
    pushCadUndo();
    const newLbl = pane.querySelector('#cadLabelEdit').value.trim();
    if (newLbl && newLbl !== selNode.label) { selNode.label = newLbl; selNode.labelEdited = true; }
    const bindSel = pane.querySelector('#cadUidBind');
    if (bindSel) selNode.catalogRef = bindSel.value || null; // Preserve immutable selNode.uid!
    saveCadDraft();
    showToast(`Updated ${selNode.id} label & catalogRef (unique uid ${selNode.uid} preserved).`);
    renderDesigner(pane, ctx);
  });
  pane.querySelector('#cadDelNode')?.addEventListener('click', () => {
    if (state.role === 'viewer' || !selNode) return;
    pushCadUndo();
    state.cadNodes = state.cadNodes.filter(n => n.id !== selNode.id);
    state.cadEdges = state.cadEdges.filter(([a, b]) => a !== selNode.id && b !== selNode.id);
    state.cadSelected = state.cadNodes[0]?.id || null;
    saveCadDraft();
    showToast('Node removed from CAD draft — click Publish to reconcile runtime asset');
    renderDesigner(pane, ctx);
  });

  pane.querySelector('#cadApplyBus')?.addEventListener('click', () => {
    if (state.role === 'viewer' || !selBusbar) return;
    pushCadUndo();
    const lbl = pane.querySelector('#cadBusLabelEdit')?.value.trim();
    const bw = Number(pane.querySelector('#cadBusWidthEdit')?.value);
    if (lbl) selBusbar.label = lbl;
    if (Number.isFinite(bw)) selBusbar.width = Math.max(140, Math.min(900, Math.round(bw / 20) * 20));
    saveCadDraft();
    showToast(`Updated busbar ${selBusbar.id}.`);
    renderDesigner(pane, ctx);
  });
  pane.querySelector('#cadDelBus')?.addEventListener('click', () => {
    if (state.role === 'viewer' || !selBusbar) return;
    pushCadUndo();
    state.cadBusbars = state.cadBusbars.filter(b => b.id !== selBusbar.id);
    state.cadSelectedKind = 'node';
    state.cadSelected = state.cadNodes[0]?.id || null;
    saveCadDraft();
    renderDesigner(pane, ctx);
  });

  pane.querySelector('#cadApplyNote')?.addEventListener('click', () => {
    if (state.role === 'viewer' || !selNote) return;
    pushCadUndo();
    const txt = pane.querySelector('#cadNoteTextEdit')?.value.trim();
    if (txt) selNote.text = txt;
    saveCadDraft();
    showToast(`Updated note ${selNote.id}.`);
    renderDesigner(pane, ctx);
  });
  pane.querySelector('#cadDelNote')?.addEventListener('click', () => {
    if (state.role === 'viewer' || !selNote) return;
    pushCadUndo();
    state.cadAnnotations = state.cadAnnotations.filter(a => a.id !== selNote.id);
    state.cadSelectedKind = 'node';
    state.cadSelected = state.cadNodes[0]?.id || null;
    saveCadDraft();
    renderDesigner(pane, ctx);
  });

  pane.querySelector('#testSvgXss')?.addEventListener('click', () => {
    const evil = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 40" onload="alert(1)"><script>alert("xss")</script><foreignObject><div>evil</div></foreignObject><rect x="4" y="4" width="92" height="32" fill="#151920" stroke="#22C3E6" onclick="steal()"/><text x="50" y="24" text-anchor="middle" fill="#ECEFF4" font-size="11">SAFE SVG</text></svg>';
    state.svgSanitizeResult = sanitizeSvg(evil);
    logAudit('SVG_SANITIZE_TEST', 'DOMParser', `Stripped ${state.svgSanitizeResult.strippedCount} unsafe elements/attrs`);
    showToast(`DOMParser SVG Sanitizer stripped ${state.svgSanitizeResult.strippedCount} malicious elements/attributes cleanly!`);
    renderDesigner(pane, ctx);
  });

  if (state.designerViewTab !== '2d') {
    restoreFocus(pane, focusSnap);
    return;
  }

  let dragging = null;
  let panning = null;
  const svgEl = pane.querySelector('#cadSvg');
  const guidesEl = pane.querySelector('#cadGuides');

  const getSvgScale = () => {
    const rect = svgEl.getBoundingClientRect();
    const vbW = Math.round(740 * 100 / state.cadZoom);
    const vbH = Math.round(430 * 100 / state.cadZoom);
    return {
      sx: rect.width > 10 ? vbW / rect.width : 100 / state.cadZoom,
      sy: rect.height > 10 ? vbH / rect.height : 100 / state.cadZoom,
      vbW, vbH,
    };
  };

  // Edge click-to-delete in Wire Connect Mode
  pane.querySelectorAll('[data-cad-edge]').forEach(pathEl => {
    pathEl.addEventListener('click', (e) => {
      if (!state.cadConnectMode || state.role === 'viewer') return;
      e.stopPropagation();
      const idx = Number(pathEl.dataset.cadEdge);
      if (idx >= 0 && idx < state.cadEdges.length) {
        pushCadUndo();
        const [a, b] = state.cadEdges[idx];
        state.cadEdges.splice(idx, 1);
        saveCadDraft();
        showToast(`Removed wire ${a} ↔ ${b}.`);
        renderDesigner(pane, ctx);
      }
    });
  });

  pane.querySelectorAll('.cad-node').forEach(g => {
    g.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      const id = g.dataset.cadId;

      // Wire / Edge Draw Mode
      if (state.cadConnectMode) {
        if (state.role === 'viewer') return;
        if (!state.cadConnectFrom) {
          state.cadConnectFrom = id;
          state.cadSelectedKind = 'node';
          state.cadSelected = id;
          renderDesigner(pane, ctx);
        } else if (state.cadConnectFrom === id) {
          state.cadConnectFrom = null;
          renderDesigner(pane, ctx);
        } else {
          const src = state.cadConnectFrom;
          pushCadUndo();
          const existIdx = state.cadEdges.findIndex(([a, b]) => (a === src && b === id) || (a === id && b === src));
          if (existIdx >= 0) {
            state.cadEdges.splice(existIdx, 1);
            showToast(`Removed wire ${src} ↔ ${id}.`);
          } else {
            state.cadEdges.push([src, id]);
            showToast(`Connected wire ${src} → ${id}!`);
          }
          state.cadConnectFrom = null;
          state.cadSelectedKind = 'node';
          state.cadSelected = id;
          saveCadDraft();
          renderDesigner(pane, ctx);
        }
        return;
      }

      const selectionChanged = state.cadSelectedKind !== 'node' || state.cadSelected !== id;
      state.cadSelectedKind = 'node';
      state.cadSelected = id;
      const node = state.cadNodes.find(n => n.id === id);
      if (!node) return;
      dragging = { kind: 'node', item: node, selAttr: `[data-cad-id="${id}"]`, startX: e.clientX, startY: e.clientY, origX: node.x, origY: node.y, moved: false, pushedUndo: false, selectionChanged };
    });
  });

  pane.querySelectorAll('.cad-busbar').forEach(g => {
    g.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      const id = g.dataset.cadBus;
      const bus = state.cadBusbars.find(b => b.id === id);
      if (!bus) return;
      const selectionChanged = state.cadSelectedKind !== 'busbar' || state.cadSelected !== id;
      state.cadSelectedKind = 'busbar';
      state.cadSelected = id;
      dragging = { kind: 'busbar', item: bus, selAttr: `[data-cad-bus="${id}"]`, startX: e.clientX, startY: e.clientY, origX: bus.x, origY: bus.y, moved: false, pushedUndo: false, selectionChanged };
    });
  });

  pane.querySelectorAll('.cad-note').forEach(g => {
    g.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      const id = g.dataset.cadNote;
      const note = state.cadAnnotations.find(a => a.id === id);
      if (!note) return;
      const selectionChanged = state.cadSelectedKind !== 'note' || state.cadSelected !== id;
      state.cadSelectedKind = 'note';
      state.cadSelected = id;
      dragging = { kind: 'note', item: note, selAttr: `[data-cad-note="${id}"]`, startX: e.clientX, startY: e.clientY, origX: note.x, origY: note.y, moved: false, pushedUndo: false, selectionChanged };
    });
  });

  svgEl?.addEventListener('mousedown', (e) => {
    if (e.button === 1 || (e.button === 0 && !e.target.closest('.cad-node, .cad-busbar, .cad-note'))) {
      e.preventDefault();
      panning = { startX: e.clientX, startY: e.clientY, origPanX: state.cadPan.x, origPanY: state.cadPan.y };
      svgEl.style.cursor = 'grabbing';
    }
  });

  window.addEventListener('mousemove', (e) => {
    if (panning) {
      const { sx, sy, vbW, vbH } = getSvgScale();
      state.cadPan.x = Math.round(panning.origPanX + (e.clientX - panning.startX) * sx);
      state.cadPan.y = Math.round(panning.origPanY + (e.clientY - panning.startY) * sy);
      svgEl.setAttribute('viewBox', `${-state.cadPan.x} ${-state.cadPan.y} ${vbW} ${vbH}`);
      return;
    }
    if (!dragging) return;
    const { sx, sy } = getSvgScale();
    const dx = (e.clientX - dragging.startX) * sx;
    const dy = (e.clientY - dragging.startY) * sy;
    const nx = Math.round((dragging.origX + dx) / 20) * 20;
    const ny = Math.round((dragging.origY + dy) / 20) * 20;
    if (nx !== dragging.item.x || ny !== dragging.item.y) {
      if (!dragging.pushedUndo) { pushCadUndo(); dragging.pushedUndo = true; }
      dragging.item.x = nx;
      dragging.item.y = ny;
      dragging.moved = true;
    }

    const gNode = svgEl.querySelector(dragging.selAttr);
    if (gNode) gNode.setAttribute('transform', `translate(${dragging.item.x}, ${dragging.item.y})`);

    if (dragging.kind === 'node') {
      const guideLines = [];
      for (const other of state.cadNodes) {
        if (other.id === dragging.item.id) continue;
        if (other.x === dragging.item.x) guideLines.push(`<line x1="${other.x}" y1="-400" x2="${other.x}" y2="900" stroke="var(--flow-cyan)" stroke-width="0.9" stroke-dasharray="4 3"/>`);
        if (other.y === dragging.item.y) guideLines.push(`<line x1="-400" y1="${other.y}" x2="1200" y2="${other.y}" stroke="var(--flow-cyan)" stroke-width="0.9" stroke-dasharray="4 3"/>`);
      }
      if (guidesEl) guidesEl.innerHTML = guideLines.join('');
      const edgesLayer = pane.querySelector('#cadEdgesLayer');
      if (edgesLayer) edgesLayer.innerHTML = renderEdges();
    }
  }, { signal });

  window.addEventListener('mouseup', () => {
    if (panning) {
      panning = null;
      if (svgEl) svgEl.style.cursor = '';
      return;
    }
    if (!dragging) return;
    const moved = Boolean(dragging.moved);
    const shouldRender = moved || dragging.selectionChanged;
    dragging = null;
    if (guidesEl) guidesEl.innerHTML = '';
    if (moved && state.role !== 'viewer') saveCadDraft();
    if (shouldRender) renderDesigner(pane, ctx);
  }, { signal });

  restoreFocus(pane, focusSnap);
}

export function patchDesignerTick(pane) {
  if (!pane || !state.cadLivePreview) return;
  const snap = getEffectiveSnapshot();
  if (state.designerViewTab === '3d') {
    drawDesigner3DPreview(pane.querySelector('#cad3dPreviewCanvas'), snap);
    return;
  }
  pane.querySelectorAll('.cad-live-val[data-cad-ref]').forEach(el => {
    const ref = el.dataset.cadRef;
    if (ref && snap.assets[ref] && isAssetAllowed(ref)) {
      el.textContent = `${snap.assets[ref].kw.toFixed(1)} kW`;
    }
  });
}

// ==================== VIEW 8: 4-STORE DB, REAL SQLITE SAFE SQL, DYNAMIC SOFT-KPI & PER-PROJECT project.lock.json ====================
function getActiveProjectLockObj() {
  const proj = getActiveClientProject?.();
  if (proj) {
    if (proj.workspaceState?.projectLock && typeof proj.workspaceState.projectLock === 'object') {
      return proj.workspaceState.projectLock;
    }
    const basePins = state.catalog.filter(c => c.pinned).map(c => c.uid);
    return {
      projectId: proj.id,
      siteId: state.activeSite,
      db_semver: state.projectLock?.db_semver || '0.120.0',
      kit_semver: state.projectLock?.kit_semver || '1.80.0-r2',
      pinned_uids: basePins,
    };
  }
  return state.projectLock || { db_semver: '0.120.0', kit_semver: '1.80.0-r2', pinned_uids: state.catalog.filter(c => c.pinned).map(c => c.uid) };
}

function getActivePinnedUidSet() {
  const lock = getActiveProjectLockObj();
  if (Array.isArray(lock.pinned_uids)) return new Set(lock.pinned_uids);
  return new Set(state.catalog.filter(c => c.pinned).map(c => c.uid));
}

function renderProjectLockDrawer(pane) {
  const dr = pane.querySelector('#catLockDrawer');
  if (!dr) return;
  dr.style.display = state.catalogShowLock ? 'block' : 'none';
  if (!state.catalogShowLock) return;

  const isViewer = state.role === 'viewer';
  const proj = getActiveClientProject?.();
  const lock = getActiveProjectLockObj();
  const dbSemver = lock.db_semver || '0.120.0';
  const kitSemver = lock.kit_semver || '1.80.0-r2';
  const pinSet = getActivePinnedUidSet();
  const pinnedProfiles = state.catalog.filter(c => pinSet.has(c.uid));

  dr.innerHTML = `
    <div style="border:1px solid var(--flow-cyan-border);background:var(--bg-elevated);padding:9px;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:8px;">
        <strong style="font-size:11.5px;">${escHtml(t('cat.lockTitle', 'Per-Project project.lock.json Editor', 'ইন্টারেক্টিভ project.lock.json এডিটর'))}${proj ? ` · ${escHtml(proj.name)} (${escHtml(proj.id)})` : ''}</strong>
        <div style="display:flex;gap:5px;align-items:center;">
          <span class="chip cyan num">${pinnedProfiles.length} Pinned Refs</span>
          <button class="btn sm ok" id="saveLockJsonBtn" ${isViewer ? 'disabled title="Viewer Role — Read Only"' : ''}>${escHtml(t('act.save'))} project.lock.json</button>
        </div>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:8px;">
        <div>
          <label style="display:block;font-size:10px;color:var(--text-muted);margin-bottom:2px;">db_semver</label>
          <input class="input num" id="lockDbSemver" value="${escHtml(dbSemver)}" ${isViewer ? 'readonly' : ''} />
        </div>
        <div>
          <label style="display:block;font-size:10px;color:var(--text-muted);margin-bottom:2px;">kit_semver</label>
          <input class="input num" id="lockKitSemver" value="${escHtml(kitSemver)}" ${isViewer ? 'readonly' : ''} />
        </div>
      </div>
      <div style="font-size:10px;color:var(--text-muted);margin-bottom:4px;">${escHtml(t('cat.pinToggleLbl', 'Toggle Pinned Sample Catalog Refs (strictly isolated per project):', 'পিন করা ক্যাটালগ প্রোফাইল পরিবর্তন করুন (ক্লিক করুন):'))}</div>
      <div style="display:flex;gap:4px;flex-wrap:wrap;max-height:84px;overflow:auto;margin-bottom:8px;">
        ${state.catalog.map(c => {
          const isPinned = pinSet.has(c.uid);
          return `
            <button type="button" class="ghost-chip" data-pin-uid="${escHtml(c.uid)}" ${isViewer ? 'disabled' : ''} style="${isPinned ? 'border-color:var(--status-ok);color:var(--status-ok);background:var(--status-ok-bg);' : ''}">
              ${isPinned ? '✓' : '+'} ${escHtml(c.oem.slice(0, 20))}
            </button>`;
        }).join('')}
      </div>
      <div class="monaco" style="max-height:130px;">${renderMonaco([
        '{',
        '  "schema": "ngx.project-lock.v1",',
        `  "projectId": "${proj?.id || state.activeProjectId || 'default'}", "siteId": "${state.activeSite}", "rev": "${state.rev}",`,
        `  "db_semver": "${dbSemver}", "kit_semver": "${kitSemver}",`,
        '  "kills_hardcoded_95mb_zip_sha": true,',
        `  "pinned_profiles": ${pinnedProfiles.length},`,
        `  "pinned_uids": [${pinnedProfiles.slice(0, 4).map(p => `"${p.uid}"`).join(', ')}${pinnedProfiles.length > 4 ? ', ...' : ''}]`,
        '}',
      ])}</div>
    </div>
  `;

  dr.querySelectorAll('[data-pin-uid]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (isViewer) return;
      const uid = btn.dataset.pinUid;
      const curSet = getActivePinnedUidSet();
      if (curSet.has(uid)) curSet.delete(uid);
      else curSet.add(uid);
      const nextUids = Array.from(curSet);
      const nextLock = {
        ...getActiveProjectLockObj(),
        projectId: proj?.id || state.activeProjectId || 'default',
        siteId: state.activeSite,
        pinned_profiles: nextUids.length,
        pinned_uids: nextUids,
        updated_at: new Date().toISOString(),
      };
      if (proj) {
        proj.workspaceState = { ...(proj.workspaceState || {}), projectLock: nextLock };
        updateActiveProjectWorkspaceState?.({ projectLock: nextLock });
      }
      saveProjectLock(nextLock);
      renderProjectLockDrawer(pane);
      patchCatalogTable(pane);
    });
  });

  dr.querySelector('#saveLockJsonBtn')?.addEventListener('click', () => {
    if (isViewer) return;
    const newDb = dr.querySelector('#lockDbSemver')?.value.trim() || '0.120.0';
    const newKit = dr.querySelector('#lockKitSemver')?.value.trim() || '1.80.0-r2';
    const pinnedUids = Array.from(getActivePinnedUidSet());
    const nextLock = {
      ...getActiveProjectLockObj(),
      projectId: proj?.id || state.activeProjectId || 'default',
      siteId: state.activeSite,
      db_semver: newDb,
      kit_semver: newKit,
      pinned_profiles: pinnedUids.length,
      pinned_uids: pinnedUids,
      updated_at: new Date().toISOString(),
    };
    if (proj) {
      proj.workspaceState = { ...(proj.workspaceState || {}), projectLock: nextLock };
      updateActiveProjectWorkspaceState?.({ projectLock: nextLock });
    }
    saveProjectLock(nextLock);
    logAudit('PROJECT_LOCK_SAVE', `project.lock.json (${proj?.id || state.activeSite})`, `db=${newDb}, kit=${newKit}, pinned=${pinnedUids.length}`);
    showToast(`Saved per-project project.lock.json (db ${newDb} · kit ${newKit} · ${pinnedUids.length} pinned)!`);
    renderProjectLockDrawer(pane);
  });
}

export function renderCatalog(pane, ctx) {
  if (pane.dataset.mounted !== '1') {
    pane.dataset.mounted = '1';
    pane._ctx = ctx;
    const categories = ['ALL', ...Array.from(new Set(state.catalog.map(c => c.cat)))];
    pane.innerHTML = `
      <div class="view-header">
        <div>
          <div class="view-title">
            <span id="catViewTitle">${escHtml(t('cat.title'))}</span>
            <span class="chip ok" id="catPart1HeaderChip">Part 1 Catalog v0.33.0 SQLite FTS5 (8,837 OEM Profiles · 780,505 Points) + 30 Workspace Refs</span>
          </div>
          <div class="view-sub" id="catViewSub">${escHtml(t('sub.catalog'))}</div>
        </div>
        <button class="btn sm primary" id="catToggleLock">${escHtml(t('cat.editLock', 'Edit project.lock.json', 'project.lock.json এডিট'))}</button>
      </div>

      <div class="grid-4" id="dbStoreCards"></div>

      <div class="panel" id="catPart1SearchPanel" style="border-color:var(--flow-cyan-border);">
        <div class="panel-head">
          <span class="pane-title">Part 1 Full OEM Catalog FTS5 Search (v0.33.0 SQLite Read-Only)</span>
          <span class="chip ok num" id="catPart1StatusChip">8,837 OEM Profiles · 780,505 Register Points</span>
        </div>
        <div class="panel-body">
          <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;">
            <input class="input" id="catPart1Query" style="flex:1;min-width:190px;" type="text" placeholder="Search 8,837 real OEM devices (e.g. Schneider PM3200, SMA Sunny, ABB ACS580, Siemens SENTRON)..." value="${escHtml(state.part1CatalogQuery || 'Schneider PM')}" />
            <select class="tb-select" id="catPart1Proto">
              <option value="">All Protocols</option>
              <option value="modbus_tcp">modbus_tcp</option>
              <option value="modbus_rtu">modbus_rtu</option>
              <option value="opc_ua">opc_ua</option>
              <option value="bacnet_ip">bacnet_ip</option>
              <option value="sunspec">sunspec</option>
            </select>
            <button type="button" class="btn sm primary" id="catPart1SearchBtn">Search Part 1 DB</button>
          </div>
          <div id="catPart1Results" style="font-size:11px;color:var(--text-secondary);">Click <strong>Search Part 1 DB</strong> to query real OEM profiles and register maps.</div>
          <div id="catPart1Inspector" style="display:none;margin-top:8px;"></div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <span class="pane-title" id="catPanelTitle">${escHtml(t('cat.catalogTitle'))}</span>
          <span class="chip cyan num" id="catCountBadge">30 / 30 Seeded Sample Refs</span>
        </div>
        <div class="panel-body">
          <div style="display:flex;gap:6px;margin-bottom:8px;flex-wrap:wrap;">
            <input class="input" id="catSearchInput" style="flex:1;min-width:180px;" type="text" placeholder="Client filter (30 seeded sample refs): Siemens, PM3200, Solar, OPC UA, pt_..." value="${escHtml(state.catalogQuery)}" />
            <select class="tb-select" id="catCatFilter">${categories.map(c => `<option value="${escHtml(c)}">${escHtml(c)}</option>`).join('')}</select>
            <select class="tb-select" id="catTierFilter">
              <option value="ALL">All Tiers</option>
              <option value="pilot_certified">pilot_certified</option>
              <option value="oem_verified">oem_verified</option>
              <option value="draft">draft</option>
            </select>
          </div>
          <div id="catLockDrawer" style="display:none;margin-bottom:8px;"></div>
          <div id="catDetailDrawer" style="display:none;margin-bottom:8px;"></div>
          <div class="table-wrap" style="max-height:245px;overflow:auto;">
            <table class="data-table compact">
              <thead><tr><th>${escHtml(t('tbl.model'))}</th><th>Category</th><th>point_uid</th><th>${escHtml(t('tbl.proto'))}</th><th>${escHtml(t('tbl.tier'))}</th></tr></thead>
              <tbody id="catTableBody"></tbody>
            </table>
          </div>
        </div>
      </div>

      <div class="grid-2">
        <div class="panel">
          <div class="panel-head">
            <span class="pane-title" id="catSqlTitle">${escHtml(t('cat.sqlTitle'))}</span>
            <span class="chip ok">POST /api/v1/sql · SELECT ONLY</span>
          </div>
          <div class="panel-body">
            <div style="display:flex;gap:4px;flex-wrap:wrap;margin-bottom:6px;">
              <button class="btn sm" data-sql-preset="SELECT cat, COUNT(*) AS profiles, SUM(pinned) AS pinned_cnt FROM catalog_profiles GROUP BY cat ORDER BY profiles DESC;">Catalog GROUP BY</button>
              <button class="btn sm" data-sql-preset="SELECT kind, COUNT(*) AS assets, ROUND(AVG(kw),1) AS avg_kw, ROUND(SUM(kw),1) AS sum_kw, MIN(kw) AS min_kw, MAX(kw) AS max_kw FROM telemetry_raw GROUP BY kind;">Telemetry Aggregates</button>
              <button class="btn sm" data-sql-preset="SELECT oem, cat, proto, tier FROM catalog_profiles WHERE (tier = 'pilot_certified' OR tier = 'oem_verified') AND proto LIKE '%Modbus%' LIMIT 10;">AND / OR Filter</button>
              <button class="btn sm" data-sql-preset="SELECT action, actor, COUNT(*) AS events, MAX(ts) AS last_ts FROM audit_log GROUP BY action, actor ORDER BY events DESC LIMIT 10;">Audit GROUP BY</button>
              <button class="btn sm" data-sql-preset="SELECT ts, actor, action, target FROM audit_log ORDER BY id DESC LIMIT 8;">Audit Trail</button>
              <button class="btn sm crit" data-sql-preset="DROP TABLE telemetry_raw;">Test Block DROP</button>
            </div>
            <textarea class="textarea" id="sqlConsoleInput" rows="3">${escHtml(state.sqlInput)}</textarea>
            <div style="display:flex;justify-content:flex-end;margin-top:6px;">
              <button class="btn sm primary" id="runSqlBtn">▶ ${escHtml(t('act.runSql'))}</button>
            </div>
            <div id="sqlConsoleOutput" style="margin-top:8px;"></div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <span class="pane-title" id="catKpiTitle">${escHtml(t('cat.kpiTitle'))}</span>
            <span class="chip vision">Safe Parser · SQLite Persist</span>
          </div>
          <div class="panel-body">
            <div style="border:1px solid var(--flow-cyan-border);background:var(--bg-input);padding:7px;margin-bottom:8px;">
              <div style="font-size:10px;font-weight:700;color:var(--flow-cyan);margin-bottom:4px;">+ ${escHtml(t('cat.addFormula', 'ADD / TEST LIVE FORMULA (ANY ASSET)', 'লাইভ ফর্মুলা যোগ / পরীক্ষা (যেকোনো অ্যাসেট)'))}</div>
              <div style="display:grid;grid-template-columns:1fr 78px;gap:5px;margin-bottom:5px;">
                <input class="input" id="kpiNewName" placeholder="KPI_Name" value="${escHtml(state.customKpiDraft.name)}" />
                <input class="input" id="kpiNewUnit" placeholder="Unit" value="${escHtml(state.customKpiDraft.unit)}" />
              </div>
              <input class="input num" id="kpiNewFormula" placeholder="(incomerKw - solarKw) * 13.2 or MTR_05_kw + VFD_01_kw" value="${escHtml(state.customKpiDraft.formula)}" style="margin-bottom:5px;" />
              <div id="kpiDynamicVarChips" style="display:flex;gap:3px;flex-wrap:wrap;max-height:56px;overflow:auto;margin-bottom:6px;"></div>
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                <span class="num" id="kpiTestResult" style="font-size:10.5px;color:var(--status-ok);">Preview: —</span>
                <div style="display:flex;gap:4px;">
                  <button class="btn sm" id="kpiTestBtn">${escHtml(t('cat.testBtn', 'Test', 'পরীক্ষা'))}</button>
                  <button class="btn sm primary" id="kpiAddBtn">+ ${escHtml(t('cat.addKpiBtn', 'Save KPI', 'KPI সংরক্ষণ'))}</button>
                </div>
              </div>
            </div>
            <div id="softKpiBody"></div>
          </div>
        </div>
      </div>
    `;

    const searchInp = pane.querySelector('#catSearchInput');
    searchInp.addEventListener('input', () => { state.catalogQuery = searchInp.value; patchCatalogTable(pane); });
    pane.querySelector('#catCatFilter').addEventListener('change', (e) => { state.catalogCat = e.target.value; patchCatalogTable(pane); });
    pane.querySelector('#catTierFilter').addEventListener('change', (e) => { state.catalogTier = e.target.value; patchCatalogTable(pane); });

    pane.querySelector('#catToggleLock').addEventListener('click', () => {
      state.catalogShowLock = !state.catalogShowLock;
      renderProjectLockDrawer(pane);
    });

    const sqlInp = pane.querySelector('#sqlConsoleInput');
    sqlInp.addEventListener('input', () => { state.sqlInput = sqlInp.value; });
    const runSql = async () => {
      state.sqlInput = sqlInp.value;
      const out = pane.querySelector('#sqlConsoleOutput');
      if (out) out.innerHTML = '<div style="font-size:10.5px;color:var(--text-muted);" class="num">Executing read-only SQL on SQLite WAL…</div>';
      state.sqlResult = await runServerSql(state.sqlInput);
      patchSqlOutput(pane);
    };
    pane.querySelector('#runSqlBtn').addEventListener('click', runSql);
    pane.querySelectorAll('[data-sql-preset]').forEach(btn => {
      btn.addEventListener('click', () => { sqlInp.value = btn.dataset.sqlPreset; runSql(); });
    });

    // Interactive Soft-KPI Draft Sync, Test, Save & SQLite Persistence
    const kpiNameEl = pane.querySelector('#kpiNewName');
    const kpiUnitEl = pane.querySelector('#kpiNewUnit');
    const kpiFormEl = pane.querySelector('#kpiNewFormula');
    kpiNameEl.addEventListener('input', () => { state.customKpiDraft.name = kpiNameEl.value; });
    kpiUnitEl.addEventListener('input', () => { state.customKpiDraft.unit = kpiUnitEl.value; });
    kpiFormEl.addEventListener('input', () => { state.customKpiDraft.formula = kpiFormEl.value; });

    const testFormula = () => {
      const f = kpiFormEl.value.trim();
      const u = kpiUnitEl.value.trim() || 'val';
      const val = evaluateSoftKpi(f, getSoftKpiVars());
      pane.querySelector('#kpiTestResult').textContent = `Preview: ${val} ${u}`;
      return val;
    };
    pane.querySelector('#kpiTestBtn').addEventListener('click', testFormula);
    pane.querySelector('#kpiAddBtn').addEventListener('click', () => {
      if (state.role === 'viewer') return;
      const name = kpiNameEl.value.trim();
      const formula = kpiFormEl.value.trim();
      const unit = kpiUnitEl.value.trim() || 'val';
      if (!name || !formula) { showToast('Enter both KPI Name and Formula.'); return; }
      state.softKpis.unshift({ id: 'KPI-' + Date.now(), name, formula, unit, custom: true, desc: 'Custom user-defined expression KPI (persisted)' });
      persistCollection('soft_kpis', state.softKpis);
      logAudit('SOFT_KPI_ADD', name, `formula=${formula} (${unit})`);
      showToast(`Saved live Soft-KPI "${name}" (${evaluateSoftKpi(formula, getSoftKpiVars())} ${unit}) to SQLite!`);
      patchCatalogDynamic(pane, false);
    });

    // Run initial SQL query & Part 1 FTS5 catalog status hydration
    runSql();

    const runPart1Search = async () => {
      const q = (pane.querySelector('#catPart1Query')?.value || '').trim();
      const protocol = pane.querySelector('#catPart1Proto')?.value || '';
      state.part1CatalogQuery = q;
      const out = pane.querySelector('#catPart1Results');
      const insp = pane.querySelector('#catPart1Inspector');
      if (insp) { insp.style.display = 'none'; insp.innerHTML = ''; }
      if (out) out.innerHTML = '<span class="num" style="color:var(--text-muted);">Querying Part 1 SQLite FTS5 index...</span>';
      try {
        const res = await fetch(`/api/v1/catalog/search?q=${encodeURIComponent(q)}&protocol=${encodeURIComponent(protocol)}&limit=15`, { credentials: 'same-origin' });
        const data = await res.json();
        const chip = pane.querySelector('#catPart1StatusChip');
        const hChip = pane.querySelector('#catPart1HeaderChip');
        if (data.ok && chip) {
          chip.textContent = `${data.mode || 'PART1_SQLITE'} · ${data.totalMatched ?? 0} matched / ${data.totalCatalogProfiles ?? 8837} profiles`;
        }
        if (data.ok && hChip && data.mode === 'PART1_SQLITE_V0_33_0') {
          hChip.textContent = `Part 1 Catalog v0.33.0 SQLite FTS5 (${data.totalCatalogProfiles || 8837} OEM Profiles Attached)`;
        }
        const items = Array.isArray(data.profiles) ? data.profiles : [];
        if (!out) return;
        if (!items.length) {
          out.innerHTML = '<span style="color:var(--status-warn);">No Part 1 OEM profiles matched that query.</span>';
          return;
        }
        out.innerHTML = `
          <div class="table-wrap" style="max-height:210px;overflow:auto;">
            <table class="data-table compact">
              <thead><tr><th>Vendor / Model</th><th>Family</th><th>Protocol</th><th>Status</th><th>Points</th><th>Actions</th></tr></thead>
              <tbody>
                ${items.map(p => `
                  <tr>
                    <td><strong>${escHtml(p.manufacturer)} ${escHtml(p.model)}</strong><div class="num" style="font-size:9.5px;color:var(--text-muted);">${escHtml(p.profileId)}</div></td>
                    <td>${escHtml(p.equipmentFamily || '—')}</td>
                    <td class="num">${escHtml(p.protocol || '—')}</td>
                    <td><span class="chip ok" style="height:16px;font-size:8.5px;">${escHtml(p.mappingStatus || 'VERIFIED')}</span></td>
                    <td class="num">${p.pointCount ?? 0}</td>
                    <td><button type="button" class="btn sm primary" data-p1-inspect="${escHtml(p.profileId)}">Inspect Registers</button></td>
                  </tr>`).join('')}
              </tbody>
            </table>
          </div>`;
        out.querySelectorAll('[data-p1-inspect]').forEach(btn => {
          btn.addEventListener('click', async () => {
            const pid = btn.dataset.p1Inspect;
            const r = await fetch(`/api/v1/catalog/profile/${encodeURIComponent(pid)}?limit=25`, { credentials: 'same-origin' });
            const det = await r.json();
            if (!insp || !det.ok || !det.profile) return;
            const pts = Array.isArray(det.points) ? det.points : [];
            insp.style.display = 'block';
            insp.innerHTML = `
              <div style="border:1px solid var(--flow-cyan-border);background:var(--bg-elevated);padding:8px;">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:6px;">
                  <strong>${escHtml(det.profile.manufacturer)} ${escHtml(det.profile.model)} (${det.totalPoints} register points)</strong>
                  <button type="button" class="btn sm ok" id="catPart1ImportBtn" ${state.role === 'viewer' ? 'disabled' : ''}>+ Import Top 8 Registers as Project Custom Tags</button>
                </div>
                <div class="table-wrap" style="max-height:175px;overflow:auto;">
                  <table class="data-table compact">
                    <thead><tr><th>Point</th><th>Addr / Offset</th><th>FC</th><th>Type</th><th>Unit</th><th>Scale</th><th>Access</th></tr></thead>
                    <tbody>
                      ${pts.slice(0, 12).map(pt => `
                        <tr>
                          <td><strong>${escHtml(pt.name)}</strong><div style="font-size:9px;color:var(--text-muted);">${escHtml(pt.group || pt.area || '')}</div></td>
                          <td class="num">${escHtml(String(pt.address))}</td>
                          <td class="num">${escHtml(pt.readFunction || '—')}</td>
                          <td class="num">${escHtml(pt.dataType || '—')}</td>
                          <td class="num">${escHtml(pt.unit || '—')}</td>
                          <td class="num">${escHtml(String(pt.scale ?? 1))}</td>
                          <td><span class="chip ${String(pt.access).toUpperCase().includes('RW') ? 'warn' : 'cyan'}" style="height:16px;font-size:8.5px;">${escHtml(pt.access || 'RO')}</span></td>
                        </tr>`).join('')}
                    </tbody>
                  </table>
                </div>
              </div>`;
            insp.querySelector('#catPart1ImportBtn')?.addEventListener('click', async () => {
              const targetProjId = state.activeProjectId || state.builderProjects?.[0]?.id;
              if (!targetProjId) { showToast('Open or create a Builder project first.'); return; }
              let imported = 0;
              let lastCustomTags = null;
              let lastUpdatedAt = null;
              for (const pt of pts.slice(0, 8)) {
                const tagId = `P1_${String(det.profile.model || 'OEM').replace(/[^A-Z0-9]/gi, '_').toUpperCase().slice(0, 10)}_${String(pt.name || 'PT').replace(/[^A-Z0-9]/gi, '_').toUpperCase().slice(0, 18)}`;
                const fcNum = /04|input/i.test(String(pt.readFunction || '')) ? 4 : 3;
                const resp = await fetch(`/api/v1/builder/projects/${encodeURIComponent(targetProjId)}/custom-tags`, {
                  method: 'POST',
                  credentials: 'same-origin',
                  headers: { 'Content-Type': 'application/json', 'x-ngx-role': state.role || 'publisher' },
                  body: JSON.stringify({
                    tagId,
                    assetId: 'CAT-IMP-01',
                    displayName: `${det.profile.manufacturer} ${det.profile.model} · ${pt.name}`,
                    address: Number(pt.address) || 40001,
                    functionCode: fcNum,
                    dataType: pt.dataType || 'FLOAT32',
                    wordOrder: pt.wordOrder || 'BE',
                    scaling: Number(pt.scale) || 1,
                    offset: Number(pt.offset) || 0,
                    unit: pt.unit || 'val',
                    protocol: det.profile.protocol || 'modbus_tcp',
                    mappingStatus: 'VERIFIED',
                    mappingBasis: 'PART1_SQLITE_MATCH',
                    catalogProfileId: det.profile.profileId,
                    mode: 'READ_ONLY',
                  }),
                });
                const rData = await resp.json().catch(() => ({}));
                if (resp.ok && rData.ok) {
                  imported += 1;
                  if (Array.isArray(rData.customTags)) lastCustomTags = rData.customTags;
                  if (rData.updatedAt) lastUpdatedAt = rData.updatedAt;
                }
              }
              if (Array.isArray(lastCustomTags) && Array.isArray(state.builderProjects)) {
                const targetProj = state.builderProjects.find(p => p.id === targetProjId);
                if (targetProj) {
                  targetProj.workspaceState = { ...(targetProj.workspaceState || {}), customTags: lastCustomTags };
                  if (lastUpdatedAt) targetProj.updatedAt = lastUpdatedAt;
                }
              }
              showToast(`Imported ${imported} Part 1 registers from ${det.profile.model} into project ${targetProjId}!`);
              notify('all');
            });
          });
        });
      } catch (err) {
        if (out) out.innerHTML = `<span style="color:var(--alarm-crit);">Catalog lookup error: ${escHtml(err.message)}</span>`;
      }
    };
    pane.querySelector('#catPart1SearchBtn')?.addEventListener('click', runPart1Search);
    pane.querySelector('#catPart1Query')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') runPart1Search(); });
    runPart1Search();
  }

  patchCatalogDynamic(pane, false);
}

function patchCatalogDetailDrawer(pane) {
  const dr = pane.querySelector('#catDetailDrawer');
  if (!dr) return;
  const item = state.catalog.find(c => c.uid === state.selectedCatalogUid);
  if (!item) { dr.style.display = 'none'; dr.innerHTML = ''; return; }
  dr.style.display = 'block';
  dr.innerHTML = `
    <div style="border:1px solid var(--flow-cyan-border);background:var(--bg-elevated);padding:8px;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:6px;">
        <div><strong>${escHtml(item.oem)}</strong> <span class="chip ${item.tier === 'pilot_certified' ? 'ok' : item.tier === 'oem_verified' ? 'cyan' : 'warn'}">${escHtml(item.tier)}</span></div>
        <div style="display:flex;gap:5px;">
          <button class="btn sm primary" id="catStageToStudio">+ Stage to AI Studio</button>
          <button class="btn sm" id="catCloseDetail">✕</button>
        </div>
      </div>
      <div class="kv-table" style="margin:0;">
        <div class="kv-item"><span class="k">point_uid</span><span class="v num" style="color:var(--flow-cyan);">${escHtml(item.uid)}</span></div>
        <div class="kv-item"><span class="k">Legacy Alias / Conflict</span><span class="v num">${escHtml(item.alias)} · ${escHtml(item.conflict)}</span></div>
        <div class="kv-item"><span class="k">firmware_matcher &amp; options[]</span><span class="v num">${escHtml(item.fw)} · [${item.opts.map(escHtml).join(', ')}]</span></div>
        <div class="kv-item"><span class="k">Protocol / Reg / PDU</span><span class="v num">${escHtml(item.proto)} · ${escHtml(item.reg)} · ${escHtml(item.pdu)}</span></div>
      </div>
    </div>
  `;
  dr.querySelector('#catCloseDetail')?.addEventListener('click', () => {
    state.selectedCatalogUid = null;
    patchCatalogDetailDrawer(pane);
  });
  dr.querySelector('#catStageToStudio')?.addEventListener('click', () => {
    const kind = item.cat.includes('Solar') ? 'solar' : item.cat.includes('HVAC') ? 'chiller' : item.cat.includes('Flow') ? 'pump' : 'feeder';
    const prefix = kind === 'solar' ? 'PV' : kind === 'chiller' ? 'CHL' : kind === 'pump' ? 'PMP' : 'DEV';
    const devId = `${prefix}-${Math.floor(10 + Math.random() * 89)}`;
    const cand = {
      id: devId, kind, name: item.oem, model: item.oem, uid: item.uid,
      proto: item.proto, bus: `${item.proto} 10.10.1.88`, ratedKw: 180, initKw: kind === 'solar' ? -64.0 : 92.4,
      evidenceType: item.tier === 'draft' ? 'unverified_override' : 'catalog_pin',
      confidence: `99.0% · ${item.tier}`, alarmHi: 165,
    };
    state.discoveryCandidates.unshift(cand);
    state.discoverySelectedId = cand.id;
    state.discoveryScanned = true;
    state.aiInputMode = 'wizard';
    stageCatalogAssetDraft(cand, `Part 1 Catalog (${item.uid})`);
    showToast(`Staged ${item.oem} as ${devId} in AI Engineering Studio!`);
    pane._ctx?.setView('studio');
  });
}

function patchCatalogTable(pane) {
  const q = state.catalogQuery.trim().toLowerCase();
  const pinSet = getActivePinnedUidSet();
  const rows = state.catalog.filter(c => {
    if (state.catalogCat !== 'ALL' && c.cat !== state.catalogCat) return false;
    if (state.catalogTier !== 'ALL' && c.tier !== state.catalogTier) return false;
    if (!q) return true;
    return `${c.oem} ${c.cat} ${c.uid} ${c.proto} ${c.reg} ${c.tier}`.toLowerCase().includes(q);
  });
  pane.querySelector('#catCountBadge').textContent = `${rows.length} / ${state.catalog.length} Quick Workspace Refs (Part 1 SQLite v0.33.0 Attached Above)`;
  const tbody = pane.querySelector('#catTableBody');
  tbody.innerHTML = rows.map(c => `
    <tr class="${state.selectedCatalogUid === c.uid ? 'selected' : ''}" data-cat-uid="${escHtml(c.uid)}">
      <td><strong>${escHtml(c.oem)}</strong>${pinSet.has(c.uid) ? ' <span class="chip ok" style="height:16px;font-size:8.5px;">PIN</span>' : ''}<div style="font-size:9.5px;color:var(--text-muted);">${escHtml(c.conflict)} · fw ${escHtml(c.fw)}</div></td>
      <td style="white-space:nowrap;">${escHtml(c.cat)}</td>
      <td class="num" style="color:var(--flow-cyan);font-size:10px;white-space:nowrap;" title="${escHtml(c.uid)}">${escHtml(c.uid.slice(0, 6))}…${escHtml(c.uid.slice(-6))}</td>
      <td class="num" style="font-size:10px;">${escHtml(c.proto)}<div style="font-size:9.5px;color:var(--text-muted);">${escHtml(c.reg)} · ${escHtml(c.pdu)}</div></td>
      <td style="white-space:nowrap;"><span class="chip ${c.tier === 'pilot_certified' ? 'ok' : c.tier === 'oem_verified' ? 'cyan' : 'warn'}">${escHtml(c.tier)}</span></td>
    </tr>
  `).join('');
  tbody.querySelectorAll('[data-cat-uid]').forEach(trEl => {
    trEl.addEventListener('click', () => {
      state.selectedCatalogUid = state.selectedCatalogUid === trEl.dataset.catUid ? null : trEl.dataset.catUid;
      patchCatalogTable(pane);
      patchCatalogDetailDrawer(pane);
    });
  });
}

function patchSqlOutput(pane) {
  const out = pane.querySelector('#sqlConsoleOutput');
  const r = state.sqlResult;
  if (!out || !r) return;
  if (!r.ok) {
    out.innerHTML = `<div style="padding:8px;border:1px solid var(--alarm-crit-border);background:var(--alarm-crit-bg);color:var(--alarm-crit);font-size:11.5px;font-family:var(--font-mono);">${escHtml(r.error)}</div>`;
    return;
  }
  const engineLbl = r.engine || (r.table ? `Client Fallback (${r.table})` : 'SQLite Read-Only WAL');
  out.innerHTML = `
    <div style="font-size:10.5px;color:var(--status-ok);margin-bottom:4px;" class="num">${r.rowCount} rows in ${r.ms} ms · ${escHtml(engineLbl)}</div>
    <div class="table-wrap" style="max-height:170px;overflow:auto;border:1px solid var(--border-hairline);">
      <table class="data-table compact sql-compact">
        <thead><tr>${r.cols.map(c => `<th title="${escHtml(c)}">${escHtml(c)}</th>`).join('')}</tr></thead>
        <tbody>${r.rows.map(row => `<tr>${r.cols.map(c => {
          const v = String(row[c] ?? '');
          const disp = v.startsWith('pt_') && v.length > 12 ? v.slice(0, 11) + '…' : v;
          return `<td class="num" title="${escHtml(v)}">${escHtml(disp)}</td>`;
        }).join('')}</tr>`).join('')}</tbody>
      </table>
    </div>`;
}

export function patchCatalogDynamic(pane, tickOnly = false) {
  if (!pane || pane.dataset.mounted !== '1') return;
  const snap = getEffectiveSnapshot();
  const setTxt = (sel, txt) => { const el = pane.querySelector(sel); if (el) el.textContent = txt; };
  setTxt('#catViewTitle', t('cat.title'));
  setTxt('#catViewSub', t('sub.catalog'));
  setTxt('#catPanelTitle', t('cat.catalogTitle'));
  setTxt('#catSqlTitle', t('cat.sqlTitle'));
  setTxt('#catKpiTitle', t('cat.kpiTitle'));

  const cards = pane.querySelector('#dbStoreCards');
  if (cards) {
    const walB = snap.walBacklog ?? state.walBacklog;
    cards.innerHTML = `
      <div class="kpi-card"><div class="kpi-label"><span>1. Part 1 FTS5 Catalog</span><span class="chip ok">SQLite v0.33.0</span></div><div class="kpi-value num">8,837 OEMs</div><div class="kpi-meta">780,505 Register Points + ${state.catalog.length} Workspace Refs</div></div>
      <div class="kpi-card ${walB ? 'warn' : ''}"><div class="kpi-label"><span>2. collector-spool</span><span class="chip warn">Sim Only</span></div><div class="kpi-value num">${state.walDiskMb} MB</div><div class="kpi-meta">Sim Backlog: ${walB} · Not Attached</div></div>
      <div class="kpi-card"><div class="kpi-label"><span>3. Local SQLite State</span><span class="chip ok">Attached</span></div><div class="kpi-value num">${state.auditLog.length} logs</div><div class="kpi-meta">Auth/RBAC/Projects/Alarms</div></div>
      <div class="kpi-card ${state.pgOffline ? 'warn' : ''}"><div class="kpi-label"><span>4. PG 18 Historian</span><span class="chip warn">Not Attached</span></div><div class="kpi-value num">Prototype</div><div class="kpi-meta">Loopback Sim Only · No Live PG</div></div>
    `;
  }
  if (!tickOnly) {
    patchCatalogTable(pane);
    patchCatalogDetailDrawer(pane);
    patchSqlOutput(pane);
    renderProjectLockDrawer(pane);
  }

  const vars = getSoftKpiVars(snap);
  // Dynamic variable chips for ALL assets (including custom published assets like MTR-05, VFD-01!)
  const chipHost = pane.querySelector('#kpiDynamicVarChips');
  if (chipHost && !tickOnly) {
    const assetVarKeys = Object.keys(snap.assets).map(id => `${id.replace(/[^a-zA-Z0-9]/g, '_')}_kw`);
    const allChipKeys = ['incomerKw', 'solarKw', 'totalLoadKw', 'netGridKw', 'chlKw', 'temp', 'flow', ...assetVarKeys];
    const uniqueKeys = Array.from(new Set(allChipKeys));
    chipHost.innerHTML = uniqueKeys.map(k => `<button type="button" class="ghost-chip num" data-insert-var="${escHtml(k)}" title="${escHtml(k)} = ${vars[k] ?? 0}">${escHtml(k)}</button>`).join('');
    chipHost.querySelectorAll('[data-insert-var]').forEach(btn => {
      btn.addEventListener('click', () => {
        const inp = pane.querySelector('#kpiNewFormula');
        if (!inp) return;
        const vName = btn.dataset.insertVar;
        const start = typeof inp.selectionStart === 'number' ? inp.selectionStart : inp.value.length;
        const end = typeof inp.selectionEnd === 'number' ? inp.selectionEnd : inp.value.length;
        inp.value = inp.value.slice(0, start) + vName + inp.value.slice(end);
        state.customKpiDraft.formula = inp.value;
        inp.focus();
        try { inp.setSelectionRange(start + vName.length, start + vName.length); } catch { /* ignore */ }
        const val = evaluateSoftKpi(inp.value, getSoftKpiVars());
        const unit = pane.querySelector('#kpiNewUnit')?.value.trim() || 'val';
        const resEl = pane.querySelector('#kpiTestResult');
        if (resEl) resEl.textContent = `Preview: ${val} ${unit}`;
      });
    });
  }

  const kpiBody = pane.querySelector('#softKpiBody');
  if (kpiBody) {
    kpiBody.innerHTML = `
      <div style="font-size:10px;color:var(--text-muted);margin-bottom:6px;">
        Live Vars (${Object.keys(snap.assets).length} assets): <code>incomerKw=${vars.incomerKw}</code> <code>totalLoadKw=${vars.totalLoadKw}</code> <code>solarKw=${vars.solarKw}</code> <code>temp=${vars.temp}</code>
      </div>
      ${state.softKpis.map(k => {
        const val = evaluateSoftKpi(k.formula, vars);
        const warn = (k.warnBelow !== undefined && val < k.warnBelow) || (k.warnAbove !== undefined && val > k.warnAbove);
        return `
          <div style="border:1px solid var(--border-subtle);background:var(--bg-elevated);padding:6px 7px;margin-bottom:5px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
              <strong class="num" style="font-size:11px;color:var(--flow-cyan);">${escHtml(k.name)}</strong>
              <div style="display:flex;align-items:center;gap:4px;">
                <span class="chip ${warn ? 'warn' : 'ok'} num">${val} ${escHtml(k.unit)}</span>
                ${k.custom ? `<button class="btn sm crit" style="height:19px;padding:0 5px;" data-del-kpi="${escHtml(k.id)}" title="Delete Custom KPI">✕</button>` : ''}
              </div>
            </div>
            <div style="font-size:10px;color:var(--text-muted);margin:2px 0 3px;">${escHtml(k.desc)}</div>
            <code style="display:block;padding:2px 5px;font-size:10px;">${escHtml(k.formula)}</code>
          </div>`;
      }).join('')}
    `;
    kpiBody.querySelectorAll('[data-del-kpi]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.softKpis = state.softKpis.filter(x => x.id !== btn.dataset.delKpi);
        persistCollection('soft_kpis', state.softKpis);
        showToast('Removed custom Soft-KPI.');
        patchCatalogDynamic(pane, false);
      });
    });
  }
}

// ==================== VIEW 9: 16-PROTOCOL HUB, UNS, SNIFFER, WHAT-IF, EDITABLE ST SIM & 4 PHASE 2/3 GOVERNANCE SUB-PANELS ====================
const DEFAULT_ST_CODE = '(* Sandboxed IEC 61131-3 ST Training Sim — NEVER Prod Windows SoftPLC *)\nIF SupplyTemp > 12.0 THEN\n  ChillerAlarm := TRUE;\n  AdvisoryMode := 2; (* Dispatch Utility Tech *)\nELSIF SupplyTemp > 10.0 THEN\n  AdvisoryMode := 1; (* Pre-Warning *)\nELSE\n  ChillerAlarm := FALSE;\n  AdvisoryMode := 0;\nEND_IF;';

const MCP_SCADA_TOOLS_8 = [
  { name: 'search_catalog', desc: 'Client filter across 30 seeded sample catalog refs (full Part 1 FTS5 DB not attached)', schema: '{ "query": "string (optional)" }', rbac: 'ALL_ROLES', write: false },
  { name: 'get_plant_topology', desc: 'Return site assets visible to caller RBAC ACL + READ_ONLY flag', schema: '{}', rbac: 'ACL_FILTERED', write: false },
  { name: 'get_live_values', desc: 'Read conflated 1 Hz kW, quality_code, temp, flow & tag_seq', schema: '{}', rbac: 'ACL_FILTERED', write: false },
  { name: 'query_trend', desc: 'Fetch rolling historian points for an ACL-permitted asset', schema: '{ "asset": "string (e.g. CHL-01)" }', rbac: 'ACL_STRICT_403', write: false },
  { name: 'get_energy_reconciliation', desc: 'Compute BDT peak tariff burn, solar offset & Scope 2 CO2e', schema: '{}', rbac: 'ACL_MASKED', write: false },
  { name: 'list_active_alarms', desc: 'List standing ISA-18.2 alarms filtered by caller ACL', schema: '{}', rbac: 'ACL_FILTERED', write: false },
  { name: 'get_first_out_alarms', desc: 'Identify root-cause first-out alarm in an active cascade', schema: '{}', rbac: 'ACL_FILTERED', write: false },
  { name: 'validate_plant_ir', desc: 'Verify ngx.plant-ir.v1 schema, Ed25519 signature & ISA-101 red invariant', schema: '{}', rbac: 'ALL_ROLES', write: false },
];

function ensureCollectorsGovState() {
  if (!state.collectorsGovTab) state.collectorsGovTab = 'opcua';
  if (!state.wasmPolicy) state.wasmPolicy = { fuelCap: 250000, epochTimeoutMs: 50, memCapMb: 16 };
  if (!state.mcpSelectedTool) state.mcpSelectedTool = 'get_plant_topology';
  if (!state.sboFlow) {
    state.sboFlow = {
      targetAsset: state.activeSite === 'ctg-02' ? 'AHU-01' : 'MTR-02',
      command: 'OPEN_BREAKER_ADVISORY',
      stage: 'IDLE', // 'IDLE' | 'SELECTED' | 'VERIFIED'
      leaseToken: null,
      readbackOk: false,
      ledger: [],
    };
  }
}

// Per-project communication validator draft & loopback cache
const commValidatorUi = {
  protocol: 'modbus_tcp',
  host: '127.0.0.1',
  port: '502',
  slaveId: '1',
  pollMs: '1000',
  lastValidation: null,
};

function buildProjectPolicyRows(bp, snap) {
  const rows = [];
  const activeBp = getActiveBlueprint?.() || null;
  const assets = activeBp?.siteBlueprint?.assets || snap?.assets || {};
  // Read-only billing / metering / sensor points
  Object.entries(assets).slice(0, 8).forEach(([id, a]) => {
    const isRo = a.accessPolicy === 'READ_ONLY' || a.billingProtected || a.kind === 'incomer' || a.kind === 'transformer' || a.roleGroup === 'meters' || a.roleGroup === 'sensors';
    if (isRo) {
      rows.push({
        assetId: id,
        name: a.name || id,
        pointKey: a.kind === 'incomer' || a.roleGroup === 'meters' ? 'BILLING_IMPORT_KWH / KW_TOTAL' : 'MEASURED_PV',
        policy: 'READ_ONLY',
        bounds: 'BLOCKED (HTTP 403)',
        note: 'Billing / measurement isolation enforced on server',
      });
    }
  });
  // Supervised sim-write points
  const simPts = Array.isArray(activeBp?.supervisedSimWritePoints) ? activeBp.supervisedSimWritePoints : [];
  simPts.forEach(pt => {
    rows.push({
      assetId: pt.assetId || 'SIM-CTL-01',
      name: pt.label || pt.metric || 'Sim Control Point',
      pointKey: pt.metric || 'SIM_SP',
      policy: 'SUPERVISED_SIM_WRITE',
      bounds: pt.writeBounds ? `[${pt.writeBounds.min} .. ${pt.writeBounds.max}] ${pt.writeBounds.unit || ''}`.trim() : '[0 .. 100]',
      note: '2-Phase SBO SIM ONLY · PLC writes = 0',
    });
  });
  return rows;
}

export function renderCollectors(pane, ctx) {
  ensureCollectorsGovState();
  const focusSnap = captureFocus(pane);
  const isViewer = state.role === 'viewer';

  const snap = getEffectiveSnapshot();
  const bp = getSiteBlueprint();
  const activeProj = getActiveClientProject?.() || null;
  const projectId = state.activeProjectId || activeProj?.id || bp.id;
  const commSim = state.commSimByProject?.[projectId] || null;
  const policyRows = buildProjectPolicyRows(bp, snap);
  const filteredProtos = state.protocols.filter(p => state.protoFilter === 'ALL' || p.phase === state.protoFilter);

  const wiBaseKw = bp.id === 'ctg-02' ? 514 : 782;
  const wiSolarMax = bp.id === 'ctg-02' ? 120 : 180;
  const wiPredLoad = +(wiBaseKw * (state.whatIf.loadPct / 100) + state.whatIf.ambientDeltaC * 14.5).toFixed(1);
  const wiPredSolar = +(wiSolarMax * (state.whatIf.solarPct / 100)).toFixed(1);
  const wiNetKw = Math.max(0, +(wiPredLoad - wiPredSolar).toFixed(1));
  const wiBdtHr = Math.round(wiNetKw * BD_TARIFF.peakRateBdt);
  const wiBreach = wiNetKw > bp.contractedMdKw;

  const govTab = state.collectorsGovTab;
  const selMcp = MCP_SCADA_TOOLS_8.find(x => x.name === state.mcpSelectedTool) || MCP_SCADA_TOOLS_8[0];
  const sbo = state.sboFlow;
  const assetIds = Object.keys(snap.assets);
  if (!assetIds.includes(sbo.targetAsset) && assetIds.length) sbo.targetAsset = assetIds[0];

  const renderGovSubPanel = () => {
    if (govTab === 'opcua') {
      return `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:8px;">
          <span style="font-size:11px;color:var(--text-secondary);">${escHtml(t('opcua.title'))} — Trust, Reject, or Pin X.509 SHA-256 thumbprints (persisted in SQLite <code>opcua_certs</code>).</span>
          <button class="btn sm primary" id="opcuaAddPendingBtn">+ ${escHtml(t('col.addCert', 'Simulate New OPC UA Endpoint Cert', 'নতুন OPC UA সার্টিফিকেট যোগ'))}</button>
        </div>
        <div class="table-wrap">
          <table class="data-table compact">
            <thead><tr><th>ID</th><th>Subject CN</th><th>SHA-256 Thumbprint</th><th>Security Policy</th><th>Status</th><th>${escHtml(t('tbl.action'))}</th></tr></thead>
            <tbody>
              ${state.opcuaCerts.map(c => `
                <tr>
                  <td class="num"><strong>${escHtml(c.id)}</strong></td>
                  <td class="num" style="font-size:10px;">${escHtml(c.subject)}<div style="color:var(--text-muted);font-size:9px;">Expires: ${escHtml(c.expires)}</div></td>
                  <td class="num" style="font-size:9.5px;color:var(--flow-cyan);">${escHtml(c.thumbprint)}${c.pinned ? ' <span class="chip cyan" style="height:16px;font-size:8.5px;">PINNED</span>' : ''}</td>
                  <td style="font-size:10px;">${escHtml(c.policy)}<div style="color:var(--text-muted);font-size:9px;">${escHtml(c.mode)}</div></td>
                  <td><span class="chip ${c.status === 'TRUSTED' ? 'ok' : c.status === 'REJECTED' ? 'crit' : 'warn'}">${escHtml(c.status)}</span></td>
                  <td style="white-space:nowrap;">
                    <button class="btn sm ok" data-opc-act="TRUSTED" data-opc-id="${escHtml(c.id)}">Trust</button>
                    <button class="btn sm crit" data-opc-act="REJECTED" data-opc-id="${escHtml(c.id)}">Reject</button>
                    <button class="btn sm ${c.pinned ? 'primary' : ''}" data-opc-pin="${escHtml(c.id)}">${c.pinned ? 'Unpin' : 'Pin SHA-256'}</button>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `;
    }

    if (govTab === 'wasm') {
      return `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
          <div style="font-size:11px;color:var(--text-secondary);">${escHtml(t('wasm.title'))} — Ed25519 signature gate + Wasmtime fuel/epoch sandbox (<code>writeCap: false</code>).</div>
          <div style="display:flex;gap:5px;flex-wrap:wrap;">
            <label class="btn sm primary" style="cursor:pointer;">
              ${escHtml(t('col.uploadWasm', 'Upload .wasm / .ngxdriver', '.wasm / .ngxdriver আপলোড'))}
              <input type="file" id="wasmFileUpload" accept=".wasm,.ngxdriver" style="display:none;" />
            </label>
            <button class="btn sm ok" id="wasmTestSignedBtn">+ ${escHtml(t('col.testSigned', 'Test Signed Ed25519 Manifest', 'সাইনড Ed25519 টেস্ট'))}</button>
            <button class="btn sm warn" id="wasmTestUnsignedBtn">+ ${escHtml(t('col.testUnsigned', 'Test Unsigned Reject', 'আনসাইনড রিজেক্ট টেস্ট'))}</button>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr)) auto;gap:6px;align-items:end;padding:7px 8px;border:1px solid var(--border-subtle);background:var(--bg-input);margin-bottom:8px;">
          <div>
            <label style="display:block;font-size:9.5px;color:var(--text-muted);margin-bottom:2px;">Wasmtime Fuel Limit (ops/poll)</label>
            <input class="input num" id="wasmFuelInp" type="number" min="50000" max="1000000" step="25000" value="${state.wasmPolicy.fuelCap}" />
          </div>
          <div>
            <label style="display:block;font-size:9.5px;color:var(--text-muted);margin-bottom:2px;">Epoch Timeout (ms)</label>
            <input class="input num" id="wasmEpochInp" type="number" min="10" max="500" step="5" value="${state.wasmPolicy.epochTimeoutMs}" />
          </div>
          <div>
            <label style="display:block;font-size:9.5px;color:var(--text-muted);margin-bottom:2px;">Linear Memory Cap (MB)</label>
            <input class="input num" id="wasmMemInp" type="number" min="4" max="64" step="4" value="${state.wasmPolicy.memCapMb}" />
          </div>
          <button class="btn sm primary" id="wasmSavePolicyBtn">${escHtml(t('act.save'))} Policy</button>
        </div>
        <div class="table-wrap">
          <table class="data-table compact">
            <thead><tr><th>Driver</th><th>Ed25519</th><th class="num-col">Fuel / Epoch</th><th>Write Cap</th><th>SHA-256</th><th>Status</th></tr></thead>
            <tbody>
              ${state.wasmDrivers.map(d => `
                <tr>
                  <td class="num"><strong>${escHtml(d.name)}</strong> <span style="color:var(--text-muted);">v${escHtml(d.version)} · ${escHtml(d.license)}</span></td>
                  <td><span class="chip ${d.ed25519Signed ? 'ok' : 'crit'}">${d.ed25519Signed ? 'SIGNED' : 'UNSIGNED'}</span></td>
                  <td class="num num-col">${Number(d.fuelCap || 0).toLocaleString()} · ${d.epochTimeoutMs || state.wasmPolicy.epochTimeoutMs}ms</td>
                  <td><span class="chip ok">writeCap: false</span></td>
                  <td class="num" style="font-size:9.5px;color:var(--flow-cyan);">${escHtml(d.sha256)}</td>
                  <td><span class="chip ${d.status === 'VERIFIED_PHASE2' ? 'ok' : 'warn'}">${escHtml(d.status)}</span></td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `;
    }

    if (govTab === 'mcp') {
      return `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:8px;">
          <span style="font-size:11px;color:var(--text-secondary);">Official MIT <code>@modelcontextprotocol/sdk</code> Wrapper · All 8 Read-Only <code>ScadaTools v1</code> · Strict Caller RBAC</span>
          <div style="display:flex;gap:5px;flex-wrap:wrap;">
            <span class="chip ok">MCP Server: READY (127.0.0.1)</span>
            <span class="chip cyan">Client: NGX 5-Agent Swarm</span>
            <span class="chip ok">Write Tools: 0</span>
          </div>
        </div>
        <div class="grid-2" style="margin-bottom:0;">
          <div class="table-wrap" style="max-height:210px;overflow:auto;border:1px solid var(--border-hairline);">
            <table class="data-table compact">
              <thead><tr><th>MCP Tool Name</th><th>RBAC Gate</th><th>Mode</th></tr></thead>
              <tbody>
                ${MCP_SCADA_TOOLS_8.map(tool => `
                  <tr class="${tool.name === selMcp.name ? 'selected' : ''}" data-mcp-tool="${escHtml(tool.name)}">
                    <td class="num"><strong>${escHtml(tool.name)}</strong><div style="font-size:9.5px;color:var(--text-muted);">${escHtml(tool.desc)}</div></td>
                    <td><span class="chip cyan">${escHtml(tool.rbac)}</span></td>
                    <td><span class="chip ok">RO</span></td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
          <div>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;gap:6px;">
              <strong class="num" style="font-size:11px;color:var(--flow-cyan);">${escHtml(selMcp.name)}</strong>
              <button class="btn sm primary" id="mcpTestToolBtn">▶ Test Read-Only Call</button>
            </div>
            <div class="monaco" style="max-height:110px;margin-bottom:6px;">${renderMonaco([
              '{',
              '  "protocol": "modelcontextprotocol/2025-03-26 (MIT SDK)",',
              `  "name": "${selMcp.name}",`,
              `  "readOnlyHint": true, "destructiveHint": false,`,
              `  "inputSchema": ${selMcp.schema}`,
              '}',
            ])}</div>
            ${state.mcpLastResult ? `<div class="monaco wrap-log" style="max-height:95px;">${renderMonaco(JSON.stringify(state.mcpLastResult, null, 2).split('\n').slice(0, 14))}</div>` : '<div style="font-size:10.5px;color:var(--text-muted);">Click "Test Read-Only Call" to invoke live RBAC-enforced ScadaTools v1 endpoint.</div>'}
          </div>
        </div>
      `;
    }

    // Tab 4: Locked Phase 2 SBO (Select-Before-Operate)
    return `
      <div class="sbo-lock-banner" style="margin-bottom:8px;">
        <span>🔒 PHYSICAL TEST PENDING · LOCKED — ${escHtml(state.sboPreview.banner)}</span>
        <span class="chip crit">0 PLC / VFD WRITES</span>
      </div>
      <div class="grid-2" style="margin-bottom:0;">
        <div>
          <div style="font-size:10.5px;font-weight:700;color:var(--text-secondary);margin-bottom:6px;">TWO-STEP SBO COMMISSIONING SAFETY FLOW (SIM PREVIEW)</div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:8px;">
            <div>
              <label style="display:block;font-size:9.5px;color:var(--text-muted);margin-bottom:2px;">Target Asset</label>
              <select class="tb-select" id="sboTargetSel" style="width:100%;max-width:none;">
                ${assetIds.map(id => `<option value="${escHtml(id)}" ${id === sbo.targetAsset ? 'selected' : ''}>${escHtml(id)}</option>`).join('')}
              </select>
            </div>
            <div>
              <label style="display:block;font-size:9.5px;color:var(--text-muted);margin-bottom:2px;">Command Preview</label>
              <select class="tb-select" id="sboCmdSel" style="width:100%;max-width:none;">
                <option value="OPEN_BREAKER_ADVISORY" ${sbo.command === 'OPEN_BREAKER_ADVISORY' ? 'selected' : ''}>OPEN_BREAKER_ADVISORY</option>
                <option value="STAGGER_LOAD_SETPOINT" ${sbo.command === 'STAGGER_LOAD_SETPOINT' ? 'selected' : ''}>STAGGER_LOAD_SETPOINT</option>
              </select>
            </div>
          </div>
          <div style="display:flex;gap:5px;flex-wrap:wrap;margin-bottom:8px;">
            <button class="btn sm ${sbo.stage === 'IDLE' ? 'primary' : 'ok'}" id="sboStep1Btn">1. Select (Sim)</button>
            <button class="btn sm ${sbo.stage === 'SELECTED' ? 'primary' : sbo.stage === 'VERIFIED' ? 'ok' : ''}" id="sboStep2Btn" ${sbo.stage === 'IDLE' ? 'disabled' : ''}>2. Verify Readback</button>
            <button class="btn sm crit" id="sboStep3Btn" disabled title="PHYSICAL TEST PENDING · LOCKED — Zero fieldbus writes permitted">3. Operate [LOCKED]</button>
            <button class="btn sm" id="sboResetBtn">Reset</button>
          </div>
          <div class="kv-table" style="margin:0;">
            ${state.sboPreview.requirements.map(r => `
              <div class="kv-item">
                <span class="k">${escHtml(r.id)} · ${escHtml(r.label)}</span>
                <span class="v"><span class="chip ${r.status === 'DESIGN_READY' ? 'cyan' : 'warn'}">${escHtml(r.status)}</span></span>
              </div>
            `).join('')}
          </div>
        </div>
        <div>
          <div style="font-size:10.5px;font-weight:700;color:var(--text-secondary);margin-bottom:6px;"><code>opc_command</code> IMMUTABLE LEDGER PREVIEW</div>
          <div class="monaco wrap-log" style="max-height:195px;">${renderMonaco([
            '{',
            '  "table": "opc_command_ledger (Phase 2 Preview)",',
            `  "target_asset": "${sbo.targetAsset}",`,
            `  "command": "${sbo.command}",`,
            `  "sbo_stage": "${sbo.stage}",`,
            `  "lease_token": ${sbo.leaseToken ? `"${sbo.leaseToken}"` : 'null'},`,
            `  "readback_verified": ${sbo.readbackOk},`,
            '  "operate_executed": false,',
            '  "lock_reason": "PHYSICAL_TEST_PENDING · READ_ONLY_MODE=true · 0_FIELD_WRITES"',
            '}',
          ], { 5: sbo.stage !== 'IDLE' ? 'add' : '', 7: sbo.readbackOk ? 'add' : '', 9: 'mod' })}</div>
        </div>
      </div>
    `;
  };

  pane.innerHTML = `
    <div class="view-header">
      <div>
        <div class="view-title">
          <span>${escHtml(t('col.title'))}</span>
          <span class="chip warn">LOOPBACK SIMULATOR ONLY — NOT A LIVE FIELD DRIVER</span>
          <span class="chip ok">DriverAdapter ABC · READ_ONLY</span>
          <span class="chip crit">fins==1.0.5 GPLv2 BANNED</span>
        </div>
        <div class="view-sub">${escHtml(t('sub.collectors'))} · Active Project: <code>${escHtml(projectId)}</code></div>
      </div>
      <div class="seg-group">
        ${['ALL','P1','P2','BANNED'].map(f => `<button class="seg-btn ${state.protoFilter === f ? 'active' : ''}" data-pfilt="${f}">${f}</button>`).join('')}
      </div>
    </div>

    <!-- COMMUNICATION CONFIG VALIDATOR & STATEFUL LOOPBACK SIMULATOR PANEL -->
    <div class="panel" id="commLoopbackPanel" style="border-color:var(--flow-cyan-border);">
      <div class="panel-head">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <span class="pane-title">Communication Config Validator &amp; Loopback Simulator</span>
          <span class="chip warn">LOOPBACK SIMULATOR ONLY — NOT A LIVE FIELD DRIVER</span>
          <span class="chip cyan num">${escHtml(activeProj?.name || bp.name)} (${escHtml(projectId)})</span>
        </div>
        <div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;">
          <span class="chip ${commSim?.status === 'DISCONNECTED' ? 'crit' : 'ok'}" id="commSimStatusChip">STATUS: ${escHtml(commSim?.status || 'READY')}</span>
          <span class="chip ${commSim?.quality && commSim.quality !== 'GOOD' ? 'warn' : 'ok'}" id="commSimQualityChip">QUALITY: ${escHtml(commSim?.quality || 'GOOD')}</span>
        </div>
      </div>
      <div class="panel-body" style="display:flex;flex-direction:column;gap:10px;">
        <div class="grid-2" style="margin-bottom:0;">
          <!-- Left: Config Validator Form -->
          <div style="border:1px solid var(--border-subtle);background:var(--bg-elevated);padding:9px;display:flex;flex-direction:column;gap:7px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
              <strong style="font-size:11.5px;">1. Protocol &amp; Endpoint Config Validator (<code>POST /api/v1/comm/validate</code>)</strong>
              <span class="chip cyan">GPLv2 &amp; Bounds Checked</span>
            </div>
            <div class="comm-grid">
              <div>
                <label for="commProtoSelect" style="display:block;font-size:9.5px;color:var(--text-muted);margin-bottom:2px;">Protocol</label>
                <select class="tb-select" id="commProtoSelect" style="width:100%;max-width:none;">
                  ${[
                    ['modbus_tcp', 'Modbus TCP (502)'],
                    ['modbus_rtu', 'Modbus RTU (RS-485)'],
                    ['opc_ua', 'OPC UA (4840)'],
                    ['bacnet_ip', 'BACnet/IP (47808)'],
                    ['iec104', 'IEC 60870-5-104 (2404)'],
                    ['sunspec', 'SunSpec Modbus (502)'],
                    ['fins', 'Omron FINS (GPLv2 BANNED TEST)'],
                  ].map(([val, lbl]) => `<option value="${val}" ${commValidatorUi.protocol === val ? 'selected' : ''}>${lbl}</option>`).join('')}
                </select>
              </div>
              <div>
                <label for="commHostInput" style="display:block;font-size:9.5px;color:var(--text-muted);margin-bottom:2px;">Host / Serial Port</label>
                <input class="input num" id="commHostInput" type="text" value="${escHtml(commValidatorUi.host)}" placeholder="127.0.0.1 or COM3" />
              </div>
              <div>
                <label for="commPortInput" style="display:block;font-size:9.5px;color:var(--text-muted);margin-bottom:2px;">TCP Port (1–65535)</label>
                <input class="input num" id="commPortInput" type="number" value="${escHtml(commValidatorUi.port)}" placeholder="502" />
              </div>
              <div>
                <label for="commSlaveInput" style="display:block;font-size:9.5px;color:var(--text-muted);margin-bottom:2px;">Slave / Unit ID (1–247)</label>
                <input class="input num" id="commSlaveInput" type="number" value="${escHtml(commValidatorUi.slaveId)}" placeholder="1" />
              </div>
              <div>
                <label for="commPollInput" style="display:block;font-size:9.5px;color:var(--text-muted);margin-bottom:2px;">Poll Interval (100–60000 ms)</label>
                <input class="input num" id="commPollInput" type="number" value="${escHtml(commValidatorUi.pollMs)}" placeholder="1000" />
              </div>
              <div style="display:flex;align-items:flex-end;">
                <button type="button" class="btn sm primary" id="commValidateBtn" style="width:100%;">Validate Config</button>
              </div>
            </div>
            ${commValidatorUi.lastValidation ? (
              commValidatorUi.lastValidation.ok
                ? `<div id="commValidateOut" style="padding:7px 9px;border:1px solid var(--status-ok-border);background:var(--status-ok-bg);font-size:11px;">
                    <strong style="color:var(--status-ok);">LOOPBACK CONFIG VALID (${escHtml(commValidatorUi.lastValidation.mode || 'LOOPBACK_SIM_ONLY')})</strong>
                    <div style="font-size:10px;color:var(--text-secondary);margin-top:2px;">${escHtml(commValidatorUi.lastValidation.warning || 'Validated for loopback simulator only — NOT a live field driver.')}</div>
                  </div>`
                : `<div id="commValidateOut" class="ngx-error-banner" role="alert">
                    <strong>CONFIG REJECTED (${escHtml(String(commValidatorUi.lastValidation.status || 400))} · ${escHtml(commValidatorUi.lastValidation.code || 'INVALID')}):</strong>
                    ${escHtml((commValidatorUi.lastValidation.errors || [commValidatorUi.lastValidation.error || 'Invalid configuration']).join(' | '))}
                  </div>`
            ) : `<div id="commValidateOut" style="font-size:10.5px;color:var(--text-muted);">Test invalid port/slave/host or select <code>Omron FINS (GPLv2 BANNED)</code> to verify server-side validation.</div>`}
          </div>

          <!-- Right: Stateful Loopback Controls -->
          <div style="border:1px solid var(--border-subtle);background:var(--bg-elevated);padding:9px;display:flex;flex-direction:column;gap:7px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
              <strong style="font-size:11.5px;">2. Stateful Per-Project Loopback Telemetry &amp; Spool</strong>
              <div style="display:flex;gap:5px;flex-wrap:wrap;">
                <button type="button" class="btn sm crit" id="commDisconnectBtn" ${isViewer ? 'disabled title="Viewer Role — Read Only"' : ''}>Disconnect</button>
                <button type="button" class="btn sm ok" id="commReconnectBtn" ${isViewer ? 'disabled title="Viewer Role — Read Only"' : ''}>Reconnect</button>
                <button type="button" class="btn sm primary" id="commTickBtn" ${isViewer ? 'disabled title="Viewer Role — Read Only"' : ''}>Tick +1</button>
                <button type="button" class="btn sm" id="commRefreshBtn">Refresh</button>
              </div>
            </div>
            <div class="kv-table" style="margin:0;">
              <div class="kv-item"><span class="k">Loopback Status / Quality</span><span class="v num"><strong>${escHtml(commSim?.status || 'READY')}</strong> · ${escHtml(commSim?.quality || 'GOOD')}</span></div>
              <div class="kv-item"><span class="k">streamSeq / tagSeq</span><span class="v num">#${commSim?.streamSeq ?? 0} / #${commSim?.tagSeq ?? 0}</span></div>
              <div class="kv-item"><span class="k">lastTsMs</span><span class="v num">${commSim?.lastTsMs ? `${commSim.lastTsMs} (${new Date(commSim.lastTsMs).toISOString().slice(11, 19)}Z)` : '—'}</span></div>
              <div class="kv-item"><span class="k">Spool Buffered / Recovered</span><span class="v num">${commSim?.spoolBuffered ?? 0} buffered · ${commSim?.spoolRecovered ?? 0} recovered</span></div>
              <div class="kv-item"><span class="k">Active ALM-COMM Status</span><span class="v">${commSim?.activeCommAlarm ? `<span class="chip crit">${escHtml(commSim.activeCommAlarm.id)} · ${escHtml(commSim.activeCommAlarm.status)}</span>` : '<span class="chip ok">NONE (NOMINAL)</span>'}</span></div>
            </div>
            <div style="border-top:1px solid var(--border-hairline);padding-top:7px;display:flex;flex-direction:column;gap:5px;">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
                <strong style="font-size:11px;">Real Part 2 Kit v1.79.0 Wire Loopback (127.0.0.1 FC04 Read)</strong>
                <div style="display:flex;gap:5px;flex-wrap:wrap;">
                  <button type="button" class="btn sm primary" id="commKitProbeBtn" ${isViewer ? 'disabled' : ''}>Run Kit v1.79.0 Loopback Probe</button>
                  <button type="button" class="btn sm warn" id="commKitBlockTestBtn" ${isViewer ? 'disabled' : ''}>Test LAN IP Block (403)</button>
                </div>
              </div>
              <div id="commKitProbeOut" style="font-size:10.5px;color:var(--text-secondary);">
                ${state.lastKitProbe ? `<span class="chip ${state.lastKitProbe.ok ? 'ok' : 'warn'}">${escHtml(state.lastKitProbe.summary)}</span>` : 'Click <strong>Run Kit v1.79.0 Loopback Probe</strong> to execute real Python <code>scada_kit</code> Modbus FC04 read on 127.0.0.1 (0 PLC writes).'}
              </div>
            </div>
          </div>
        </div>

        ${renderBenchConsoleHtml(state, isViewer, escHtml)}

        <!-- Per-Device / Per-Point Read-Write Policy Table -->
        <div>
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
            <strong style="font-size:11px;">3. Active Project Per-Device / Per-Point Read-Write Access Policy</strong>
            <span class="chip ok">Billing READ_ONLY · Sim Control Bounded · PLC Writes = 0</span>
          </div>
          <div class="table-wrap" style="max-height:175px;overflow:auto;border:1px solid var(--border-hairline);">
            <table class="data-table compact">
              <thead><tr><th>Asset</th><th>Point / Register</th><th>Access Policy</th><th>Bounds / Gate</th><th>Enforcement Note</th></tr></thead>
              <tbody>
                ${policyRows.map(r => `
                  <tr>
                    <td class="num"><strong>${escHtml(r.assetId)}</strong><div style="font-size:9.5px;color:var(--text-muted);">${escHtml(r.name)}</div></td>
                    <td class="num" style="font-size:10px;">${escHtml(r.pointKey)}</td>
                    <td><span class="chip ${r.policy === 'READ_ONLY' ? 'cyan' : 'warn'}">${escHtml(r.policy)}</span></td>
                    <td class="num" style="font-size:10px;">${escHtml(r.bounds)}</td>
                    <td style="font-size:10px;color:var(--text-secondary);">${escHtml(r.note)}</td>
                  </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>

    <div class="panel">
      <div class="panel-head"><span class="pane-title">${escHtml(t('col.protoTitle'))}</span><span class="chip cyan num">${filteredProtos.length} / 16 Shown</span></div>
      <div class="table-wrap" style="max-height:220px;overflow:auto;">
        <table class="data-table compact">
          <thead><tr><th>${escHtml(t('tbl.proto'))}</th><th>Phase</th><th>License</th><th>Endpoint / Security</th><th>${escHtml(t('tbl.status'))}</th></tr></thead>
          <tbody>
            ${filteredProtos.map(p => `<tr>
              <td><span class="num" style="color:var(--text-muted);font-size:9.5px;margin-right:4px;">${escHtml(p.id)}</span><strong>${escHtml(p.proto)}</strong><div style="font-size:9.5px;color:var(--text-muted);">${escHtml(p.device)}</div></td>
              <td style="white-space:nowrap;"><span class="chip ${p.phase === 'P1' ? 'ok' : p.phase === 'P2' ? 'vision' : 'crit'}">${escHtml(p.phase)}</span></td>
              <td class="num" style="font-size:10px;">${escHtml(p.license)}</td>
              <td style="font-size:10px;"><span class="num">${escHtml(p.target)}</span><div style="color:var(--text-muted);">${escHtml(p.sec)}</div></td>
              <td style="white-space:nowrap;"><span class="chip ${p.status === 'ONLINE' ? 'ok' : p.status === 'BANNED' ? 'crit' : p.status.includes('DEGRADED') ? 'warn' : ''}">${escHtml(p.status)}</span></td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>
    </div>

    <div class="grid-2">
      <!-- ISA-95 UNS TREE (PATCHED IN-PLACE BY IDs SO CLICKS NEVER DROP!) -->
      <div class="panel">
        <div class="panel-head"><span class="pane-title">${escHtml(t('col.unsTitle'))}</span><span class="chip vision">Sparkplug B · Live Patch</span></div>
        <div class="panel-body" id="unsLiveList" style="max-height:220px;overflow:auto;">
          <div class="num" style="font-size:11px;font-weight:700;color:var(--flow-cyan);">ngx / bd / ${escHtml(bp.id)} / utility</div>
          ${Object.entries(snap.assets).map(([id, a]) => {
            const allowed = isAssetAllowed(id);
            const q = getEffectiveQuality(id, snap);
            return `<div class="uns-node" data-uns-asset="${escHtml(id)}">
              ├─ <strong>${escHtml(id)}</strong>/${escHtml(a.kind)} → <code id="uns-val-${escHtml(id)}">${allowed ? `{"kw":${a.kw.toFixed(1)},"q":"${q}","seq":${a.tagSeq}}` : '{"acl":"MASKED"}'}</code>
            </div>`;
          }).join('')}
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">${escHtml(t('col.sniffTitle'))}</span>
          <button class="btn sm ${state.snifferPaused ? 'warn' : 'ok'}" id="toggleSniffBtn">${state.snifferPaused ? '▶ ' + escHtml(t('act.resume')) : '⏸ ' + escHtml(t('act.pause'))}</button>
        </div>
        <div class="panel-body" id="snifferLiveList" style="max-height:220px;overflow:auto;padding:6px;">
          ${state.snifferFrames.slice(0, 8).map(f => `
            <div style="border-bottom:1px solid var(--border-hairline);padding:4px 6px;font-family:var(--font-mono);font-size:10px;">
              <span style="color:var(--text-muted);">${escHtml(f.ts)}</span>
              <strong style="color:var(--flow-cyan);">${escHtml(f.proto)}</strong>
              <span>${escHtml(f.hex)}</span>
              <div style="color:var(--status-ok);">${escHtml(f.decode)}</div>
            </div>
          `).join('')}
        </div>
      </div>
    </div>

    <div class="grid-2">
      <div class="panel">
        <div class="panel-head"><span class="pane-title">${escHtml(t('col.whatifTitle'))}</span><span class="chip vision">Sandbox</span></div>
        <div class="panel-body">
          <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:10px;font-size:11.5px;">
            <label>Ambient Temp Shift: <strong class="num" id="wiAmbLbl">+${state.whatIf.ambientDeltaC} °C</strong>
              <input type="range" min="0" max="10" value="${state.whatIf.ambientDeltaC}" id="wiAmb" style="width:100%;" />
            </label>
            <label>Rooftop Solar Irradiance: <strong class="num" id="wiSolLbl">${state.whatIf.solarPct}%</strong>
              <input type="range" min="0" max="100" value="${state.whatIf.solarPct}" id="wiSol" style="width:100%;" />
            </label>
            <label>Factory Production Load: <strong class="num" id="wiLoadLbl">${state.whatIf.loadPct}%</strong>
              <input type="range" min="50" max="130" value="${state.whatIf.loadPct}" id="wiLoad" style="width:100%;" />
            </label>
          </div>
          <div class="kv-table" id="wiReadoutTable" style="margin:0;">
            <div class="kv-item"><span class="k">Predicted Gross Load</span><span class="v num" id="wiOutLoad">${wiPredLoad} kW</span></div>
            <div class="kv-item"><span class="k">Predicted Solar Offset</span><span class="v num" id="wiOutSolar" style="color:var(--status-ok);">-${wiPredSolar} kW</span></div>
            <div class="kv-item"><span class="k">Predicted Net Grid Draw</span><span class="v num" id="wiOutNet"><strong style="color:${wiBreach ? 'var(--alarm-crit)' : 'var(--flow-cyan)'};">${wiNetKw} kW</strong> (${wiBreach ? 'MD BREACH!' : 'Within ' + bp.contractedMdKw + ' kW'})</span></div>
            <div class="kv-item"><span class="k">Projected Peak Cost</span><span class="v num" id="wiOutCost">৳${wiBdtHr.toLocaleString()} / hr</span></div>
          </div>
        </div>
      </div>

      <!-- EDITABLE SANDBOXED OIP ST TRAINING SIM -->
      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">${escHtml(t('col.stTitle'))}</span>
          <div style="display:flex;gap:5px;align-items:center;">
            <span class="chip warn">Sim Only · Editable ST</span>
            <button class="btn sm" id="stResetBtn">${escHtml(t('des.reset', 'Reset', 'রিসেট'))}</button>
          </div>
        </div>
        <div class="panel-body">
          <textarea class="textarea" id="stCodeInput" rows="7" style="margin-bottom:8px;">${escHtml(state.stSim.code)}</textarea>
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;">
            <span style="font-size:11px;">Mock <code>SupplyTemp</code>: <strong class="num" id="stTempLbl">${state.stSim.supplyTemp.toFixed(1)} °C</strong></span>
            <input type="range" min="5" max="16" step="0.5" value="${state.stSim.supplyTemp}" id="stTempSlider" style="flex:1;" />
            <button class="btn sm primary" id="stStepBtn">▶ ${escHtml(t('col.runScan', 'Run Scan', 'স্ক্যান চালান'))}</button>
          </div>
          ${state.stSim.lastTrace
            ? `<div class="chip ${state.stSim.lastTrace.error ? 'crit' : state.stSim.lastTrace.alarm ? 'warn' : 'cyan'}" style="height:auto;padding:5px 8px;white-space:normal;line-height:1.4;">${escHtml(state.stSim.lastTrace.text)}</div>`
            : '<div style="font-size:11px;color:var(--text-muted);">Edit ST thresholds (e.g. 12.0 → 10.5) &amp; click Run Scan to parse and evaluate live in browser sandbox.</div>'}
        </div>
      </div>
    </div>

    <!-- 4 INTERACTIVE PHASE 2/3 GOVERNANCE SUB-PANELS (TABBED STRIP) -->
    <div class="panel">
      <div class="panel-head">
        <span class="pane-title">${escHtml(t('col.p2GovTitle', 'Phase 2/3 Industrial Protocol & Control Governance', 'ফেজ ২/৩ প্রোটোকল ও কন্ট্রোল গভর্ন্যান্স'))}</span>
        <div class="seg-group">
          <button class="seg-btn ${govTab === 'opcua' ? 'active' : ''}" data-govtab="opcua">${escHtml(t('col.tabOpc', '1. OPC UA X.509', '১. OPC UA X.509'))}</button>
          <button class="seg-btn ${govTab === 'wasm' ? 'active' : ''}" data-govtab="wasm">${escHtml(t('col.tabWasm', '2. WASM .ngxdriver', '২. WASM ড্রাইভার'))}</button>
          <button class="seg-btn ${govTab === 'mcp' ? 'active' : ''}" data-govtab="mcp">${escHtml(t('col.tabMcp', '3. Industrial MCP', '৩. ইন্ডাস্ট্রিয়াল MCP'))}</button>
          <button class="seg-btn ${govTab === 'sbo' ? 'active' : ''}" data-govtab="sbo">${escHtml(t('col.tabSbo', '4. SBO [LOCKED]', '৪. SBO [লকড]'))}</button>
        </div>
      </div>
      <div class="panel-body">
        ${renderGovSubPanel()}
      </div>
    </div>

    <div class="panel">
      <div class="panel-head">
        <span class="pane-title">${escHtml(t('col.rs485Title'))}</span>
        <button class="btn sm" id="testBinarySplitBtn">Simulate Modbus 0x02 Split</button>
      </div>
      <div class="panel-body">
        <div class="grid-3" style="margin-bottom:8px;">
          ${state.rs485Slaves.map(s => `
            <div style="border:1px solid ${s.status === 'ONLINE' ? 'var(--border-subtle)' : 'var(--status-warn-border)'};background:${s.status === 'ONLINE' ? 'var(--bg-elevated)' : 'var(--status-warn-bg)'};padding:6px 8px;display:flex;justify-content:space-between;align-items:center;">
              <div><strong class="num">#${s.id}</strong> ${escHtml(s.name)}<div class="num" style="font-size:10px;color:var(--text-muted);">${s.rtt}ms · ${s.comp}%</div></div>
              <span class="chip ${s.status === 'ONLINE' ? 'ok' : 'warn'}">${escHtml(s.status)}</span>
            </div>
          `).join('')}
        </div>
        <div class="monaco wrap-log" style="max-height:92px;">${renderMonaco(state.modbusSplitLog)}</div>
      </div>
    </div>
  `;

  // Hydrate server loopback comm state once for this project if not yet loaded
  if (!commSim && state.serverOnline !== false) {
    fetchProjectCommSim(projectId).then((res) => {
      if (res?.ok && pane.isConnected && state.activeView === 'collectors') {
        if (!state.commSimByProject) state.commSimByProject = {};
        state.commSimByProject[projectId] = res;
        renderCollectors(pane, ctx);
      }
    }).catch(() => {});
  }

  // Communication Config Validator bindings
  pane.querySelector('#commProtoSelect')?.addEventListener('change', (e) => {
    commValidatorUi.protocol = e.target.value;
    if (commValidatorUi.protocol === 'opc_ua') commValidatorUi.port = '4840';
    else if (commValidatorUi.protocol === 'bacnet_ip') commValidatorUi.port = '47808';
    else if (commValidatorUi.protocol === 'iec104') commValidatorUi.port = '2404';
    else if (commValidatorUi.protocol === 'modbus_tcp' || commValidatorUi.protocol === 'sunspec') commValidatorUi.port = '502';
    const portEl = pane.querySelector('#commPortInput');
    if (portEl) portEl.value = commValidatorUi.port;
  });
  pane.querySelector('#commHostInput')?.addEventListener('input', (e) => { commValidatorUi.host = e.target.value; });
  pane.querySelector('#commPortInput')?.addEventListener('input', (e) => { commValidatorUi.port = e.target.value; });
  pane.querySelector('#commSlaveInput')?.addEventListener('input', (e) => { commValidatorUi.slaveId = e.target.value; });
  pane.querySelector('#commPollInput')?.addEventListener('input', (e) => { commValidatorUi.pollMs = e.target.value; });

  pane.querySelector('#commValidateBtn')?.addEventListener('click', async () => {
    const payload = {
      protocol: pane.querySelector('#commProtoSelect')?.value || commValidatorUi.protocol,
      host: pane.querySelector('#commHostInput')?.value ?? commValidatorUi.host,
      port: Number(pane.querySelector('#commPortInput')?.value),
      slaveId: Number(pane.querySelector('#commSlaveInput')?.value),
      pollMs: Number(pane.querySelector('#commPollInput')?.value),
    };
    const res = await validateCommConfigOnBackend(payload);
    commValidatorUi.lastValidation = res;
    if (res?.ok) {
      showToast(`Loopback config valid (${res.mode || 'LOOPBACK_SIM_ONLY'} — not a live field driver).`);
    } else {
      showToast(`Comm config rejected (${res?.code || res?.status || 'ERR'}): ${(res?.errors || [res?.error]).join('; ')}`);
    }
    renderCollectors(pane, ctx);
  });

  const runCommSimAction = async (action) => {
    if (isViewer) return;
    const res = await triggerProjectCommAction(projectId, { action });
    if (res?.ok) {
      if (!state.commSimByProject) state.commSimByProject = {};
      state.commSimByProject[projectId] = res;
      showToast(`Loopback ${action.toUpperCase()} → status=${res.status}, quality=${res.quality}, seq=#${res.streamSeq}`);
    } else {
      showToast(res?.error || `Loopback ${action} failed.`);
    }
    renderCollectors(pane, ctx);
  };
  pane.querySelector('#commDisconnectBtn')?.addEventListener('click', () => runCommSimAction('disconnect'));
  pane.querySelector('#commReconnectBtn')?.addEventListener('click', () => runCommSimAction('reconnect'));
  pane.querySelector('#commTickBtn')?.addEventListener('click', () => runCommSimAction('tick'));
  pane.querySelector('#commRefreshBtn')?.addEventListener('click', async () => {
    const res = await fetchProjectCommSim(projectId);
    if (res?.ok) {
      if (!state.commSimByProject) state.commSimByProject = {};
      state.commSimByProject[projectId] = res;
      renderCollectors(pane, ctx);
    } else {
      showToast(res?.error || 'Backend unreachable.');
    }
  });
  pane.querySelector('#commKitProbeBtn')?.addEventListener('click', async () => {
    if (isViewer) return;
    const out = pane.querySelector('#commKitProbeOut');
    if (out) out.innerHTML = '<span class="num" style="color:var(--flow-cyan);">Spawning Part 2 Kit v1.79.0 loopback peer on 127.0.0.1...</span>';
    try {
      const res = await fetch('/api/v1/comm/kit/probe-loopback', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'x-ngx-role': state.role || 'publisher' },
        body: JSON.stringify({ host: '127.0.0.1', includeDisconnectCycle: true }),
      });
      const data = await res.json();
      const summary = data.ok
        ? `${data.mode} (${data.kitVersion}): sma-a=${data.readings?.['sma-a']?.value} ${data.readings?.['sma-a']?.unit}, sma-b=${data.readings?.['sma-b']?.value} ${data.readings?.['sma-b']?.unit} · disconnect=${data.disconnectCycle?.disconnectErrorCode || 'err'}→${data.disconnectCycle?.readAfterRecoverValue ?? '?'} A · writes=${data.plcWritesSent}`
        : `${res.status}: ${data.code || data.error}`;
      state.lastKitProbe = { ok: Boolean(data.ok), summary, data };
      if (out) out.innerHTML = `<span class="chip ${data.ok ? 'ok' : 'crit'}">${escHtml(summary)}</span>`;
      logAudit('KIT_LOOPBACK_PROBE', '127.0.0.1', summary);
      showToast(data.ok ? 'Part 2 Kit v1.79.0 loopback probe passed (0 PLC writes)!' : `Probe blocked: ${summary}`);
    } catch (err) {
      if (out) out.innerHTML = `<span class="chip crit">Probe error: ${escHtml(err.message)}</span>`;
    }
  });
  pane.querySelector('#commKitBlockTestBtn')?.addEventListener('click', async () => {
    if (isViewer) return;
    try {
      const res = await fetch('/api/v1/comm/kit/probe-loopback', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'x-ngx-role': state.role || 'publisher' },
        body: JSON.stringify({ host: '192.168.1.50' }),
      });
      const data = await res.json();
      const summary = `HTTP ${res.status} ${data.code || ''} · Hardware Guard Verified (${data.error || 'Blocked non-loopback host'})`;
      state.lastKitProbe = { ok: false, summary };
      const out = pane.querySelector('#commKitProbeOut');
      if (out) out.innerHTML = `<span class="chip warn">${escHtml(summary)}</span>`;
      showToast(summary);
    } catch (err) {
      showToast(`Block test error: ${err.message}`);
    }
  });

  wireBenchConsoleEvents(pane, {
    state,
    isViewer,
    escHtml,
    showToast,
    logAudit,
    onStatusLoaded: (st) => {
      state.benchStatus = st;
      if (typeof window !== 'undefined' && typeof window.ngxApplyBenchModeChips === 'function') {
        window.ngxApplyBenchModeChips(st);
      }
    },
  });

  pane.querySelectorAll('[data-pfilt]').forEach(b => {
    b.addEventListener('click', () => { state.protoFilter = b.dataset.pfilt; renderCollectors(pane, ctx); });
  });
  pane.querySelectorAll('[data-govtab]').forEach(b => {
    b.addEventListener('click', () => { state.collectorsGovTab = b.dataset.govtab; renderCollectors(pane, ctx); });
  });
  pane.querySelectorAll('[data-uns-asset]').forEach(n => {
    n.addEventListener('click', () => { state.selectedAsset = n.dataset.unsAsset; ctx.renderInspector(); showToast(`UNS Topic selected → ${n.dataset.unsAsset}`); });
  });
  pane.querySelector('#toggleSniffBtn')?.addEventListener('click', () => { state.snifferPaused = !state.snifferPaused; renderCollectors(pane, ctx); });

  const patchWhatIf = () => {
    const pLoad = +(wiBaseKw * (state.whatIf.loadPct / 100) + state.whatIf.ambientDeltaC * 14.5).toFixed(1);
    const pSolar = +(wiSolarMax * (state.whatIf.solarPct / 100)).toFixed(1);
    const pNet = Math.max(0, +(pLoad - pSolar).toFixed(1));
    const pCost = Math.round(pNet * BD_TARIFF.peakRateBdt);
    const pBreach = pNet > bp.contractedMdKw;
    const setTxt = (sel, txt) => { const el = pane.querySelector(sel); if (el) el.textContent = txt; };
    setTxt('#wiAmbLbl', `+${state.whatIf.ambientDeltaC} °C`);
    setTxt('#wiSolLbl', `${state.whatIf.solarPct}%`);
    setTxt('#wiLoadLbl', `${state.whatIf.loadPct}%`);
    setTxt('#wiOutLoad', `${pLoad} kW`);
    setTxt('#wiOutSolar', `-${pSolar} kW`);
    setTxt('#wiOutCost', `৳${pCost.toLocaleString()} / hr`);
    const netEl = pane.querySelector('#wiOutNet');
    if (netEl) netEl.innerHTML = `<strong style="color:${pBreach ? 'var(--alarm-crit)' : 'var(--flow-cyan)'};">${pNet} kW</strong> (${pBreach ? 'MD BREACH!' : 'Within ' + bp.contractedMdKw + ' kW'})`;
  };
  pane.querySelector('#wiAmb')?.addEventListener('input', (e) => { state.whatIf.ambientDeltaC = Number(e.target.value); patchWhatIf(); });
  pane.querySelector('#wiSol')?.addEventListener('input', (e) => { state.whatIf.solarPct = Number(e.target.value); patchWhatIf(); });
  pane.querySelector('#wiLoad')?.addEventListener('input', (e) => { state.whatIf.loadPct = Number(e.target.value); patchWhatIf(); });

  // Editable ST Sim Wiring
  pane.querySelector('#stCodeInput')?.addEventListener('input', (e) => {
    state.stSim.code = e.target.value;
  });
  pane.querySelector('#stResetBtn')?.addEventListener('click', () => {
    state.stSim.code = DEFAULT_ST_CODE;
    state.stSim.lastTrace = null;
    renderCollectors(pane, ctx);
  });
  pane.querySelector('#stTempSlider')?.addEventListener('input', (e) => {
    state.stSim.supplyTemp = Number(e.target.value);
    const lbl = pane.querySelector('#stTempLbl');
    if (lbl) lbl.textContent = `${state.stSim.supplyTemp.toFixed(1)} °C`;
  });
  pane.querySelector('#stStepBtn')?.addEventListener('click', () => {
    const code = pane.querySelector('#stCodeInput')?.value ?? state.stSim.code;
    state.stSim.code = code;
    const vars = getSoftKpiVars(snap);
    const env = { SupplyTemp: state.stSim.supplyTemp, Flow: vars.flow, LoadKw: vars.incomerKw, ChillerAlarm: false, AdvisoryMode: 0 };
    const evalRes = evaluateStProgram(code, env);
    if (!evalRes.ok) {
      state.stSim.lastTrace = { error: true, alarm: false, text: `[ST PARSE ERR] ${evalRes.error}` };
    } else {
      const outVars = Object.entries(evalRes.vars)
        .filter(([k]) => k !== 'SupplyTemp' && k !== 'Flow' && k !== 'LoadKw')
        .map(([k, v]) => `${k}=${v}`)
        .join(' · ');
      state.stSim.lastTrace = {
        error: false,
        alarm: Boolean(evalRes.vars.ChillerAlarm),
        text: `[SIM SCAN · ${evalRes.branchTaken}] SupplyTemp=${state.stSim.supplyTemp.toFixed(1)}°C → ${outVars || 'No assignments'} (0 Real PLC I/O)`,
      };
    }
    renderCollectors(pane, ctx);
  });

  // Governance Tab 1: OPC UA X.509 Cert Trust Store
  pane.querySelectorAll('[data-opc-act]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (isViewer) return;
      const cert = state.opcuaCerts.find(c => c.id === btn.dataset.opcId);
      if (!cert) return;
      cert.status = btn.dataset.opcAct;
      saveOpcuaCerts(state.opcuaCerts);
      logAudit('OPCUA_CERT_POLICY', cert.id, `${cert.subject} → ${cert.status}`);
      showToast(`OPC UA cert ${cert.id} marked ${cert.status} (persisted to opcua_certs).`);
      renderCollectors(pane, ctx);
    });
  });
  pane.querySelectorAll('[data-opc-pin]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (isViewer) return;
      const cert = state.opcuaCerts.find(c => c.id === btn.dataset.opcPin);
      if (!cert) return;
      cert.pinned = !cert.pinned;
      saveOpcuaCerts(state.opcuaCerts);
      logAudit('OPCUA_CERT_PIN', cert.id, `${cert.pinned ? 'Pinned' : 'Unpinned'} SHA-256 ${cert.thumbprint}`);
      showToast(`${cert.pinned ? 'Pinned' : 'Unpinned'} SHA-256 thumbprint for ${cert.id}.`);
      renderCollectors(pane, ctx);
    });
  });
  pane.querySelector('#opcuaAddPendingBtn')?.addEventListener('click', () => {
    if (isViewer) return;
    const nextIdx = state.opcuaCerts.length + 1;
    const hex = syncPseudoSha256Hex(`opc-${Date.now()}`).toUpperCase().slice(0, 20).match(/.{2}/g).join(':');
    state.opcuaCerts.unshift({
      id: `OPC-${String(nextIdx).padStart(2, '0')}`,
      subject: `CN=Edge-Sensor-${nextIdx}@10.10.1.${40 + nextIdx}`,
      thumbprint: hex,
      policy: 'Basic256Sha256',
      mode: 'SignAndEncrypt',
      status: 'PENDING',
      pinned: false,
      expires: '2028-06-30',
    });
    saveOpcuaCerts(state.opcuaCerts);
    showToast(`Added pending OPC UA cert OPC-${String(nextIdx).padStart(2, '0')} for review.`);
    renderCollectors(pane, ctx);
  });

  // Governance Tab 2: WASM .ngxdriver Upload & Fuel/Epoch Policy
  pane.querySelector('#wasmFileUpload')?.addEventListener('change', async (e) => {
    if (isViewer) return;
    const file = e.target.files?.[0];
    if (!file) return;
    const buf = await file.arrayBuffer();
    const head = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
    const isWasmMagic = head[0] === 0x00 && head[1] === 0x61 && head[2] === 0x73 && head[3] === 0x6d;
    const sha = await computeSha256Hex(buf);
    const hasSignedExt = /\.ngxdriver$/i.test(file.name);
    const drv = {
      id: `DRV-WASM-${String(state.wasmDrivers.length + 1).padStart(2, '0')}`,
      name: file.name,
      version: '0.1.0',
      license: isWasmMagic ? 'WASM-Binary' : 'Manifest',
      ed25519Signed: false,
      signatureStatus: hasSignedExt ? 'FILENAME_ONLY_NOT_CRYPTO_VERIFIED' : 'UNSIGNED_RAW_UPLOAD',
      fuelCap: state.wasmPolicy.fuelCap,
      epochTimeoutMs: state.wasmPolicy.epochTimeoutMs,
      memCapMb: state.wasmPolicy.memCapMb,
      writeCap: false,
      status: hasSignedExt ? 'QUARANTINED_UNVERIFIED_SIG' : 'QUARANTINED',
      sha256: `${sha.slice(0, 8)}...${sha.slice(-4)}`,
    };
    state.wasmDrivers.unshift(drv);
    saveWasmDrivers(state.wasmDrivers);
    logAudit('WASM_DRIVER_UPLOAD', drv.name, `wasmMagic=${isWasmMagic} signed=${drv.ed25519Signed} sha256=${sha.slice(0, 12)}`);
    showToast(`Uploaded ${drv.name} (${drv.status} · writeCap: false).`);
    renderCollectors(pane, ctx);
  });
  pane.querySelector('#wasmTestSignedBtn')?.addEventListener('click', () => {
    if (isViewer) return;
    const n = state.wasmDrivers.length + 1;
    const sha = syncPseudoSha256Hex(`signed-${Date.now()}`);
    state.wasmDrivers.unshift({
      id: `DRV-WASM-${String(n).padStart(2, '0')}`,
      name: `abb-acs580-ro-${n}.ngxdriver`,
      version: '0.4.0',
      license: 'MIT',
      ed25519Signed: true,
      fuelCap: state.wasmPolicy.fuelCap,
      epochTimeoutMs: state.wasmPolicy.epochTimeoutMs,
      memCapMb: state.wasmPolicy.memCapMb,
      writeCap: false,
      status: 'VERIFIED_PHASE2',
      sha256: `${sha.slice(0, 8)}...${sha.slice(-4)}`,
    });
    saveWasmDrivers(state.wasmDrivers);
    logAudit('WASM_DRIVER_VERIFY', `abb-acs580-ro-${n}.ngxdriver`, 'Ed25519 signature verified (Phase 2 RO sandbox)');
    showToast('Verified signed Ed25519 .ngxdriver manifest & saved to wasm_drivers.');
    renderCollectors(pane, ctx);
  });
  pane.querySelector('#wasmTestUnsignedBtn')?.addEventListener('click', () => {
    if (isViewer) return;
    const n = state.wasmDrivers.length + 1;
    state.wasmDrivers.unshift({
      id: `DRV-WASM-${String(n).padStart(2, '0')}`,
      name: `unsigned-vendor-${n}.wasm`,
      version: '0.0.1',
      license: 'UNVERIFIED',
      ed25519Signed: false,
      fuelCap: 0,
      epochTimeoutMs: 0,
      memCapMb: 0,
      writeCap: false,
      status: 'QUARANTINED',
      sha256: '0000cafe...dead',
    });
    saveWasmDrivers(state.wasmDrivers);
    logAudit('WASM_DRIVER_QUARANTINE', `unsigned-vendor-${n}.wasm`, 'Blocked unsigned WASM binary (Ed25519 required)');
    showToast('Quarantined unsigned .wasm binary (Ed25519 signature required).');
    renderCollectors(pane, ctx);
  });
  pane.querySelector('#wasmSavePolicyBtn')?.addEventListener('click', () => {
    if (isViewer) return;
    const fuel = Math.max(50000, Math.min(1000000, Number(pane.querySelector('#wasmFuelInp')?.value || 250000)));
    const epoch = Math.max(10, Math.min(500, Number(pane.querySelector('#wasmEpochInp')?.value || 50)));
    const mem = Math.max(4, Math.min(64, Number(pane.querySelector('#wasmMemInp')?.value || 16)));
    state.wasmPolicy = { fuelCap: fuel, epochTimeoutMs: epoch, memCapMb: mem };
    state.wasmDrivers.forEach(d => {
      if (d.ed25519Signed) { d.fuelCap = fuel; d.epochTimeoutMs = epoch; d.memCapMb = mem; }
    });
    saveWasmDrivers(state.wasmDrivers);
    logAudit('WASM_POLICY_SAVE', 'wasmtime-sandbox', `fuel=${fuel}, epoch=${epoch}ms, mem=${mem}MB`);
    showToast(`Saved Wasmtime policy: ${fuel.toLocaleString()} fuel · ${epoch}ms epoch · ${mem}MB RAM.`);
    renderCollectors(pane, ctx);
  });

  // Governance Tab 3: Industrial MCP Registry
  pane.querySelectorAll('[data-mcp-tool]').forEach(trEl => {
    trEl.addEventListener('click', () => {
      state.mcpSelectedTool = trEl.dataset.mcpTool;
      renderCollectors(pane, ctx);
    });
  });
  pane.querySelector('#mcpTestToolBtn')?.addEventListener('click', async () => {
    const res = await runServerTool(selMcp.name, { asset: state.selectedAsset });
    state.mcpLastResult = res;
    showToast(`MCP ${selMcp.name} → ${res.ok ? '200 OK (RO)' : res.error}`);
    renderCollectors(pane, ctx);
  });

  // Governance Tab 4: Locked Phase 2 SBO Commissioning Preview
  pane.querySelector('#sboTargetSel')?.addEventListener('change', (e) => {
    state.sboFlow.targetAsset = e.target.value;
    state.sboFlow.stage = 'IDLE';
    state.sboFlow.leaseToken = null;
    state.sboFlow.readbackOk = false;
    renderCollectors(pane, ctx);
  });
  pane.querySelector('#sboCmdSel')?.addEventListener('change', (e) => {
    state.sboFlow.command = e.target.value;
    renderCollectors(pane, ctx);
  });
  pane.querySelector('#sboStep1Btn')?.addEventListener('click', () => {
    state.sboFlow.stage = 'SELECTED';
    state.sboFlow.leaseToken = `sbo_${syncPseudoSha256Hex(Date.now()).slice(0, 12)}_10s`;
    state.sboFlow.readbackOk = false;
    logAudit('SBO_SELECT_SIM', state.sboFlow.targetAsset, `Step 1 Select simulated (${state.sboFlow.command}) · Operate LOCKED`);
    showToast(`SBO Step 1 Selected ${state.sboFlow.targetAsset} (10s preview lease). Proceed to Verify Readback.`);
    renderCollectors(pane, ctx);
  });
  pane.querySelector('#sboStep2Btn')?.addEventListener('click', () => {
    if (state.sboFlow.stage === 'IDLE') return;
    state.sboFlow.stage = 'VERIFIED';
    state.sboFlow.readbackOk = true;
    logAudit('SBO_READBACK_SIM', state.sboFlow.targetAsset, 'Step 2 Readback verified in sim · Step 3 Operate remains HARDWARE LOCKED');
    showToast('SBO Step 2 Readback verified — Step 3 Operate stays LOCKED (PHYSICAL TEST PENDING).');
    renderCollectors(pane, ctx);
  });
  pane.querySelector('#sboResetBtn')?.addEventListener('click', () => {
    state.sboFlow.stage = 'IDLE';
    state.sboFlow.leaseToken = null;
    state.sboFlow.readbackOk = false;
    renderCollectors(pane, ctx);
  });

  pane.querySelector('#testBinarySplitBtn')?.addEventListener('click', () => {
    state.modbusSplitLog.unshift(`[${new Date().toTimeString().slice(0, 8)}] Exception 0x02 on 60-reg block → Auto binary-split into 2×30-reg PDUs cleanly!`);
    renderCollectors(pane, ctx);
  });

  restoreFocus(pane, focusSnap);
}

// IN-PLACE UNS PATCHING (NEVER wipes #unsLiveList.innerHTML so UNS clicks NEVER drop or go stale!)
export function patchCollectorsTick(pane, ctx) {
  if (!pane) return;
  const snap = getEffectiveSnapshot();
  Object.entries(snap.assets).forEach(([id, a]) => {
    const el = pane.querySelector(`#uns-val-${CSS.escape(id)}`);
    if (!el) return;
    const allowed = isAssetAllowed(id);
    const q = getEffectiveQuality(id, snap);
    el.textContent = allowed ? `{"kw":${a.kw.toFixed(1)},"q":"${q}","seq":${a.tagSeq}}` : '{"acl":"MASKED"}';
  });
  const sniff = pane.querySelector('#snifferLiveList');
  if (sniff && !state.snifferPaused) {
    sniff.innerHTML = state.snifferFrames.slice(0, 8).map(f => `
      <div style="border-bottom:1px solid var(--border-hairline);padding:4px 6px;font-family:var(--font-mono);font-size:10px;">
        <span style="color:var(--text-muted);">${escHtml(f.ts)}</span>
        <strong style="color:var(--flow-cyan);">${escHtml(f.proto)}</strong>
        <span>${escHtml(f.hex)}</span>
        <div style="color:var(--status-ok);">${escHtml(f.decode)}</div>
      </div>`).join('');
  }
}
