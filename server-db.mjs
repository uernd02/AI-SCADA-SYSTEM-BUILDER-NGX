// Real Local SQLite Persistence & Safe Read-Only SQL Engine (Node 24 built-in node:sqlite)
// Stores WAL-mode DB at data/ngx3-state.sqlite (or $NGX_DATA_DIR/ngx3-state.sqlite) with PBKDF2-SHA256 (240,000 iters) PINs,
// HMAC sessions, persistent Ed25519 signed runtime_bundles, audit_log, kv_collections & telemetry_log (last 500 frames).

import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SITE_BLUEPRINTS,
  CATALOG_30,
  INITIAL_GIS_SITES,
  INITIAL_DASHBOARDS,
  INITIAL_ISA88_BATCH,
  INITIAL_ESCALATION_RULES,
  INITIAL_CMMS,
  INITIAL_VISION_CAMERAS,
  INITIAL_CYBER_OPS,
  INITIAL_OPCUA_CERTS,
  INITIAL_WASM_DRIVERS,
  INITIAL_APPROVALS,
} from './js/data.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DB_FILENAME = 'ngx3-state.sqlite';
export const DATA_DIR = process.env.NGX_DATA_DIR
  ? path.resolve(process.env.NGX_DATA_DIR)
  : path.join(__dirname, 'data');
export const BACKUPS_DIR = path.join(DATA_DIR, 'backups');
export const DB_PATH = path.join(DATA_DIR, DB_FILENAME);
export const DB_REL_PATH = process.env.NGX_DATA_DIR
  ? path.join(DATA_DIR, DB_FILENAME)
  : `data/${DB_FILENAME}`;

const PBKDF2_ITERATIONS = 240_000;
const PBKDF2_KEYLEN = 32;
const PBKDF2_DIGEST = 'sha256';
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

export const ALLOWED_COLLECTIONS = new Set([
  'alarm_rules',
  'report_schedules',
  'custom_sites',
  'site_custom_assets',
  'dashboards',
  'cmms_assets',
  'escalation_rules',
  'recipes',
  'opcua_certs',
  'wasm_drivers',
  'project_lock',
  'handover_logs',
  'approvals',
  'soft_kpis',
  'sop_checked',
  'pdm_work_orders',
  'ceo_signoffs',
  'alarms',
  'cyber_events',
  'vision_cameras',
  'fat_flags',
  'builder_projects',
  'builder_active_project',
  'comm_sim_state',
]);

let db = null;
let roDb = null;
let ed25519PrivateKeyObj = null;
let ed25519PublicKeyObj = null;
let ed25519PublicKeyPem = '';
let sessionHmacSecret = '';

function nowClock() {
  return new Date().toTimeString().slice(0, 8);
}

function nowIso() {
  return new Date().toISOString();
}

export function hashPin(pin, saltHex = null) {
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const derived = crypto.pbkdf2Sync(
    String(pin),
    Buffer.from(salt, 'hex'),
    PBKDF2_ITERATIONS,
    PBKDF2_KEYLEN,
    PBKDF2_DIGEST,
  );
  return { salt, hash: derived.toString('hex') };
}

export function verifyPin(pin, saltHex, expectedHashHex) {
  try {
    const derived = crypto.pbkdf2Sync(
      String(pin),
      Buffer.from(saltHex, 'hex'),
      PBKDF2_ITERATIONS,
      PBKDF2_KEYLEN,
      PBKDF2_DIGEST,
    );
    const expected = Buffer.from(expectedHashHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function hmacSessionToken(rawToken) {
  return crypto.createHmac('sha256', sessionHmacSecret).update(String(rawToken)).digest('hex');
}

export function canonicalJson(obj) {
  if (obj === null || typeof obj !== 'object') return JSON.stringify(obj);
  if (Array.isArray(obj)) return '[' + obj.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(obj).sort();
  return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalJson(obj[k])).join(',') + '}';
}

export function getEd25519PublicKeyPem() {
  return ed25519PublicKeyPem;
}

export function signBundlePayload(payloadObj) {
  const canonical = canonicalJson(payloadObj);
  const buf = Buffer.from(canonical, 'utf8');
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  const sigBuf = crypto.sign(null, buf, ed25519PrivateKeyObj);
  const signatureB64 = sigBuf.toString('base64');
  const verified = crypto.verify(null, buf, ed25519PublicKeyObj, sigBuf);
  return { canonical, sha256, signatureB64, verified };
}

export function verifyBundleSignature(payloadJsonStr, signatureB64) {
  try {
    const parsed = typeof payloadJsonStr === 'string' ? JSON.parse(payloadJsonStr) : payloadJsonStr;
    const canonical = canonicalJson(parsed);
    const sigBuf = Buffer.from(signatureB64, 'base64');
    return crypto.verify(null, Buffer.from(canonical, 'utf8'), ed25519PublicKeyObj, sigBuf);
  } catch {
    return false;
  }
}

export function initDatabase() {
  if (db) return db;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 3000;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS crypto_keys (
      key_name TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      pin_salt TEXT NOT NULL,
      pin_hash TEXT NOT NULL,
      session_generation INTEGER NOT NULL DEFAULT 1,
      acl_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      session_gen INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts TEXT NOT NULL,
      ts_iso TEXT NOT NULL,
      actor TEXT NOT NULL,
      action TEXT NOT NULL,
      target TEXT NOT NULL,
      detail TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS kv_collections (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS runtime_bundles (
      rev_id TEXT PRIMARY KEY,
      site_id TEXT NOT NULL,
      status TEXT NOT NULL,
      author TEXT NOT NULL,
      created_at TEXT NOT NULL,
      note TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      signature_b64 TEXT NOT NULL,
      alg TEXT NOT NULL DEFAULT 'Ed25519',
      verified INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS telemetry_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      stream_seq INTEGER NOT NULL,
      site_id TEXT NOT NULL,
      ts_source_ms INTEGER NOT NULL,
      ts_label TEXT NOT NULL,
      wal_backlog INTEGER NOT NULL DEFAULT 0,
      origin_mode TEXT NOT NULL DEFAULT 'LIVE',
      payload_json TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_telemetry_log_seq ON telemetry_log(stream_seq DESC);

    CREATE TABLE IF NOT EXISTS catalog_profiles (
      uid TEXT PRIMARY KEY,
      oem TEXT NOT NULL,
      cat TEXT NOT NULL,
      proto TEXT NOT NULL,
      tier TEXT NOT NULL,
      reg TEXT NOT NULL,
      scale TEXT NOT NULL,
      pdu TEXT NOT NULL,
      conflict TEXT NOT NULL,
      fw TEXT NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS assets (
      device_id TEXT PRIMARY KEY,
      site_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      model TEXT NOT NULL,
      point_uid TEXT NOT NULL,
      rated_kw REAL NOT NULL,
      kw REAL NOT NULL,
      quality_code TEXT NOT NULL,
      tag_seq INTEGER NOT NULL,
      bus TEXT NOT NULL,
      breaker TEXT NOT NULL,
      temp REAL,
      flow REAL,
      pf REAL,
      vib_mm_s REAL,
      rul_days INTEGER,
      origin_mode TEXT NOT NULL DEFAULT 'LIVE'
    );

    CREATE TABLE IF NOT EXISTS alarms (
      id TEXT PRIMARY KEY,
      asset TEXT NOT NULL,
      rule TEXT NOT NULL,
      val TEXT NOT NULL,
      status TEXT NOT NULL,
      quality TEXT NOT NULL,
      time TEXT NOT NULL,
      rev TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS collector_spool (
      slave_id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      status TEXT NOT NULL,
      rtt_ms INTEGER NOT NULL,
      completeness REAL NOT NULL,
      wal_backlog INTEGER NOT NULL DEFAULT 0
    );

    CREATE VIEW IF NOT EXISTS telemetry_raw AS
      SELECT device_id, site_id, kind, name, model, point_uid, rated_kw, kw, quality_code, tag_seq, bus, temp, flow, pf, origin_mode
      FROM assets;

    CREATE VIEW IF NOT EXISTS users_public AS
      SELECT id, name, role, session_generation, acl_json, status, created_at
      FROM users;
  `);

  ensureCryptoKeys();
  seedUsersIfEmpty();
  seedAuditIfEmpty();
  seedCollectionsIfEmpty();
  seedCatalogTable();
  seedCollectorSpoolIfEmpty();
  seedRuntimeBundlesIfEmpty();
  seedAssetsFromSite('gazipur-01', SITE_BLUEPRINTS['gazipur-01'].assets);

  roDb = new DatabaseSync(DB_PATH, { readOnly: true });
  return db;
}

function ensureCryptoKeys() {
  const getKey = db.prepare('SELECT value FROM crypto_keys WHERE key_name = ?');
  const putKey = db.prepare('INSERT OR REPLACE INTO crypto_keys(key_name, value, created_at) VALUES (?, ?, ?)');

  let privPem = getKey.get('ed25519_private_pem')?.value;
  let pubPem = getKey.get('ed25519_public_pem')?.value;
  if (!privPem || !pubPem) {
    const pair = crypto.generateKeyPairSync('ed25519');
    privPem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    pubPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    putKey.run('ed25519_private_pem', privPem, nowIso());
    putKey.run('ed25519_public_pem', pubPem, nowIso());
  }
  ed25519PrivateKeyObj = crypto.createPrivateKey(privPem);
  ed25519PublicKeyObj = crypto.createPublicKey(pubPem);
  ed25519PublicKeyPem = pubPem;

  let secret = getKey.get('session_hmac_secret')?.value;
  if (!secret) {
    secret = crypto.randomBytes(32).toString('hex');
    putKey.run('session_hmac_secret', secret, nowIso());
  }
  sessionHmacSecret = secret;
}

function seedUsersIfEmpty() {
  const cnt = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  if (cnt > 0) return;

  const seed = [
    { id: 'u1', name: 'Sheikh Rafat (CEO)', role: 'publisher', pin: '2027', gen: 1, acl: ['*'], status: 'ACTIVE' },
    { id: 'u2', name: 'Asif (Tech Lead)',   role: 'engineer',  pin: '2027', gen: 2, acl: ['*'], status: 'ACTIVE' },
    { id: 'u3', name: 'Floor Operator A',   role: 'operator',  pin: '1234', gen: 1, acl: ['MTR-02', 'MTR-03', 'AHU-01', 'CHL-P1'], status: 'ACTIVE' },
    { id: 'u4', name: 'Audit Viewer',       role: 'viewer',    pin: '0000', gen: 1, acl: ['MTR-01', 'MTR-P1'], status: 'ACTIVE' },
  ];

  const ins = db.prepare(`
    INSERT INTO users(id, name, role, pin_salt, pin_hash, session_generation, acl_json, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const u of seed) {
    const { salt, hash } = hashPin(u.pin);
    ins.run(u.id, u.name, u.role, salt, hash, u.gen, JSON.stringify(u.acl), u.status, nowIso());
  }
}

function seedAuditIfEmpty() {
  const cnt = db.prepare('SELECT COUNT(*) AS c FROM audit_log').get().c;
  if (cnt > 0) return;
  const seed = [
    { ts: '16:28:51', actor: 'CI-GATE',   action: 'SBOM_GATE_PASS', target: 'MIT/Apache-2.0 allowlist', detail: 'Blocked GPLv2 fins==1.0.5; asyncua LGPL-3 tracked exception' },
    { ts: '16:32:04', actor: 'SYSTEM',    action: 'DPAPI_VERIFY',   target: 'collector.dpapi + app.dpapi', detail: 'Split LocalMachine ACLs verified (NT SERVICE\\*)' },
    { ts: '16:40:12', actor: 'PUBLISHER', action: 'BUNDLE_PUBLISH', target: 'rev-014 (Ed25519)', detail: '7 devices pushed via POST /api/v1/runtime-bundle (READ_ONLY)' },
  ];
  const ins = db.prepare('INSERT INTO audit_log(ts, ts_iso, actor, action, target, detail) VALUES (?, ?, ?, ?, ?, ?)');
  for (const a of seed) {
    ins.run(a.ts, nowIso(), a.actor, a.action, a.target, a.detail);
  }
}

function seedCollectionsIfEmpty() {
  const defaults = {
    alarm_rules: [
      { id: 'R-CHL-HI', asset: 'CHL-01', expr: 'Supply Temp > 12.0 °C (dwell 10s)', enabled: true },
      { id: 'R-INC-HI', asset: 'MTR-01', expr: 'Incomer Load > 900.0 kW (dwell 15s)', enabled: true },
      { id: 'R-PMP-ST', asset: 'MTR-04', expr: 'Comm Quality != GOOD (dwell 5s)', enabled: true },
      { id: 'R-PHM-CH', asset: 'CHL-P1', expr: 'Glycol Supply > 11.0 °C (dwell 10s)', enabled: true },
    ],
    report_schedules: [
      { id: 'SCH-01', name: 'Daily Utility Energy & BDT Reconciliation', fmt: 'Bangla PDF + XLSX', tz: 'Asia/Dhaka', rule: 'FREQ=DAILY;BYHOUR=07;BYMINUTE=00', exc: '2027-03-26 (Independence Day)', active: true, lastRun: '07:00:00' },
      { id: 'SCH-02', name: 'Weekly ISA-18.2 Rationalization Digest', fmt: 'CSV + HTML', tz: 'Asia/Dhaka', rule: 'FREQ=WEEKLY;BYDAY=SU;BYHOUR=08', exc: 'None', active: true, lastRun: 'Sun 08:00' },
    ],
    custom_sites: INITIAL_GIS_SITES,
    site_custom_assets: { 'gazipur-01': {}, 'ctg-02': {} },
    dashboards: INITIAL_DASHBOARDS,
    cmms_assets: INITIAL_CMMS,
    escalation_rules: INITIAL_ESCALATION_RULES,
    recipes: INITIAL_ISA88_BATCH,
    opcua_certs: INITIAL_OPCUA_CERTS,
    wasm_drivers: INITIAL_WASM_DRIVERS,
    project_lock: { locked: false, lockedBy: null, lockedAt: null, rev: 'rev-014', siteId: 'gazipur-01', readOnly: true },
    handover_logs: [
      { id: 'SH-2026-1203-A', shift: 'Day Shift (07:00–15:00)', outgoing: 'Tariqul (Op-A)', incoming: 'Kamrul (Op-B)', summary: 'Plant ran 99.88% complete; Solar PV-01 offset 1,420 kWh (-880 kg CO₂e); 1 kWh rollover cleanly wrapped; CHL-01 bearing RMS trending 4.6 mm/s — watch condenser flow.', signed: true, ts: '15:02:11' },
    ],
    approvals: INITIAL_APPROVALS,
    vision_cameras: INITIAL_VISION_CAMERAS,
    cyber_events: INITIAL_CYBER_OPS,
  };

  const existsStmt = db.prepare('SELECT 1 FROM kv_collections WHERE key = ?');
  const ins = db.prepare('INSERT INTO kv_collections(key, value_json, updated_at) VALUES (?, ?, ?)');
  for (const [k, v] of Object.entries(defaults)) {
    if (!existsStmt.get(k)) {
      ins.run(k, JSON.stringify(v), nowIso());
    }
  }
}

function seedCatalogTable() {
  const ins = db.prepare(`
    INSERT OR REPLACE INTO catalog_profiles(uid, oem, cat, proto, tier, reg, scale, pdu, conflict, fw, pinned)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const c of CATALOG_30) {
    ins.run(c.uid, c.oem, c.cat, c.proto, c.tier, c.reg, c.scale, c.pdu, c.conflict, c.fw, c.pinned ? 1 : 0);
  }
}

function seedCollectorSpoolIfEmpty() {
  const cnt = db.prepare('SELECT COUNT(*) AS c FROM collector_spool').get().c;
  if (cnt > 0) return;
  const slaves = [
    [1, 'PM3200-A (Spinning)', 'ONLINE', 18, 99.94, 0],
    [2, 'PM3200-B (Spinning)', 'ONLINE', 21, 99.92, 0],
    [3, 'iEM3000-A (Dyeing)',  'ONLINE', 19, 99.95, 0],
    [4, 'iEM3000-B (Pump)',    'ONLINE', 22, 99.91, 0],
    [5, 'Thermokon-1 (Chiller)','ONLINE',16, 99.96, 0],
    [6, 'Thermokon-2 (Return)','ONLINE', 17, 99.95, 0],
    [7, 'PM3200-C (Boiler)',   'ONLINE', 24, 99.90, 0],
    [8, 'PM3200-D (Comp-1)',   'ONLINE', 20, 99.93, 0],
    [9, 'PM3200-E (Comp-2)',   'ONLINE', 23, 99.91, 0],
  ];
  const ins = db.prepare('INSERT INTO collector_spool(slave_id, name, status, rtt_ms, completeness, wal_backlog) VALUES (?, ?, ?, ?, ?, ?)');
  for (const s of slaves) ins.run(...s);
}
function seedRuntimeBundlesIfEmpty() {
  const cnt = db.prepare('SELECT COUNT(*) AS c FROM runtime_bundles').get().c;
  if (cnt > 0) return;

  const seedBundles = [
    {
      rev_id: 'rev-013',
      site_id: 'gazipur-01',
      status: 'ARCHIVED',
      author: 'Asif (Tech Lead)',
      created_at: '2026-12-02 14:15',
      note: 'Added Thermokon WRF06 chiller loop & PV-01 microgrid',
      payload: {
        $id: 'ngx.plant-ir.v1',
        rev_id: 'rev-013',
        site_id: 'gazipur-01',
        read_only_mode: true,
        write_ops: 0,
        assets: Object.keys(SITE_BLUEPRINTS['gazipur-01'].assets),
      },
    },
    {
      rev_id: 'rev-014',
      site_id: 'gazipur-01',
      status: 'ACTIVE',
      author: 'Sheikh Rafat (CEO)',
      created_at: '2026-12-03 16:40',
      note: 'Gazipur Utility Pilot 01 — 7 assets signed Ed25519',
      payload: {
        $id: 'ngx.plant-ir.v1',
        rev_id: 'rev-014',
        site_id: 'gazipur-01',
        read_only_mode: true,
        write_ops: 0,
        assets: Object.keys(SITE_BLUEPRINTS['gazipur-01'].assets),
      },
    },
  ];

  const ins = db.prepare(`
    INSERT INTO runtime_bundles(rev_id, site_id, status, author, created_at, note, payload_json, sha256, signature_b64, alg, verified)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Ed25519', ?)
  `);
  for (const b of seedBundles) {
    const signed = signBundlePayload(b.payload);
    ins.run(b.rev_id, b.site_id, b.status, b.author, b.created_at, b.note, signed.canonical, signed.sha256, signed.signatureB64, signed.verified ? 1 : 0);
  }
}

export function runInTransaction(fn) {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const res = fn();
    db.exec('COMMIT;');
    return res;
  } catch (err) {
    try { db.exec('ROLLBACK;'); } catch { /* ignore rollback err */ }
    throw err;
  }
}

export function seedAssetsFromSite(siteId, assetsMap) {
  db.exec('DELETE FROM assets;');
  const ins = db.prepare(`
    INSERT OR REPLACE INTO assets(device_id, site_id, kind, name, model, point_uid, rated_kw, kw, quality_code, tag_seq, bus, breaker, temp, flow, pf, vib_mm_s, rul_days, origin_mode)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SIMULATED')
  `);
  for (const [id, a] of Object.entries(assetsMap || {})) {
    ins.run(
      id,
      siteId,
      a.kind || 'feeder',
      a.name || id,
      a.model || 'Generic',
      a.uid || 'pt_unknown',
      Number(a.ratedKw || 0),
      Number(a.kw || 0),
      a.quality || 'GOOD',
      Number(a.tagSeq || 0),
      a.bus || '',
      a.breaker || 'CLOSED',
      a.temp ?? null,
      a.flow ?? null,
      a.pf ?? null,
      a.vibMmS ?? null,
      a.rulDays ?? null,
    );
  }
}

export function syncAlarmsTable(alarmsList = [], rev = 'rev-014') {
  db.exec('DELETE FROM alarms;');
  const ins = db.prepare('INSERT OR REPLACE INTO alarms(id, asset, rule, val, status, quality, time, rev) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  for (const a of alarmsList) {
    ins.run(a.id, a.asset, a.rule, String(a.val ?? ''), a.status || 'ACTIVE', a.quality || 'GOOD', a.time || nowClock(), a.rev || rev);
  }
}

export function syncSpoolTable(rs485Fault, walBacklog) {
  const upd = db.prepare('UPDATE collector_spool SET status = ?, rtt_ms = ?, wal_backlog = ? WHERE slave_id = ?');
  for (let i = 1; i <= 9; i++) {
    const drop = rs485Fault && (i === 4 || i === 9);
    upd.run(drop ? 'BACKOFF' : 'ONLINE', drop ? 0 : 16 + (i % 7), walBacklog, i);
  }
}

// ==================== USERS & SESSIONS ====================
function toSafeUser(row) {
  if (!row) return null;
  let acl = [];
  try { acl = JSON.parse(row.acl_json); } catch { acl = []; }
  return {
    id: row.id,
    name: row.name,
    role: row.role,
    acl,
    gen: row.session_generation,
    status: row.status,
  };
}

export function listUsersSafe() {
  const rows = db.prepare("SELECT * FROM users WHERE status != 'DELETED' ORDER BY id ASC").all();
  return rows.map(toSafeUser);
}

export function getUserById(userId) {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
}

export function getUserByRole(role) {
  return db.prepare("SELECT * FROM users WHERE role = ? AND status = 'ACTIVE' ORDER BY id ASC LIMIT 1").get(role)
    || db.prepare("SELECT * FROM users WHERE role = ? AND status != 'DELETED' ORDER BY id ASC LIMIT 1").get(role);
}

const LEGACY_PIN_RATE_BUCKETS = new Map();
const LEGACY_PIN_MAX_ATTEMPTS = 8;
const LEGACY_PIN_WINDOW_MS = 15 * 60 * 1000;
const LEGACY_PIN_MAX_BUCKETS = 2048;

function checkLegacyPinRateLimit(rateKey) {
  const now = Date.now();
  let b = LEGACY_PIN_RATE_BUCKETS.get(rateKey);
  if (!b || now - b.windowStart >= LEGACY_PIN_WINDOW_MS) {
    if (LEGACY_PIN_RATE_BUCKETS.size >= LEGACY_PIN_MAX_BUCKETS) {
      for (const [k, v] of LEGACY_PIN_RATE_BUCKETS.entries()) {
        if (now - v.windowStart >= LEGACY_PIN_WINDOW_MS) LEGACY_PIN_RATE_BUCKETS.delete(k);
      }
      if (LEGACY_PIN_RATE_BUCKETS.size >= LEGACY_PIN_MAX_BUCKETS) {
        const oldest = LEGACY_PIN_RATE_BUCKETS.keys().next().value;
        if (oldest !== undefined) LEGACY_PIN_RATE_BUCKETS.delete(oldest);
      }
    }
    b = { count: 0, windowStart: now };
    LEGACY_PIN_RATE_BUCKETS.set(rateKey, b);
  }
  b.count += 1;
  return b.count <= LEGACY_PIN_MAX_ATTEMPTS;
}

export function authenticateUser({ userId, role, pin, clientIp = 'unknown' }) {
  const ipKey = `ip:${String(clientIp || 'unknown').slice(0, 80)}`;
  const acctKey = `acct:${String(userId || role || 'unknown').slice(0, 80)}:${String(clientIp || 'unknown').slice(0, 80)}`;
  if (!checkLegacyPinRateLimit(ipKey) || !checkLegacyPinRateLimit(acctKey)) {
    appendAudit('SYSTEM', 'LOGIN_RATE_LIMITED', userId || role || 'unknown', `Legacy PIN login rate limited (${clientIp})`);
    return { ok: false, statusCode: 429, error: 'Too many authentication attempts. Try again later.' };
  }

  const row = userId ? getUserById(userId) : getUserByRole(role);
  if (!row || row.status === 'DELETED') {
    appendAudit('SYSTEM', 'LOGIN_FAILED', userId || role || 'unknown', 'User account not found or deleted');
    return { ok: false, statusCode: 401, error: 'Invalid credentials.' };
  }
  if (row.status === 'PAUSED') {
    appendAudit('SYSTEM', 'LOGIN_FAILED', row.id, `Paused account login rejected (${row.name})`);
    return { ok: false, statusCode: 403, error: 'Account is currently disabled.' };
  }
  if ((typeof pin !== 'string' && typeof pin !== 'number') || String(pin).trim() === '' || !verifyPin(pin, row.pin_salt, row.pin_hash)) {
    appendAudit('SYSTEM', 'LOGIN_FAILED', row.id, `Invalid PIN for ${row.name} (role=${row.role})`);
    return { ok: false, statusCode: 401, error: 'Invalid credentials.' };
  }

  LEGACY_PIN_RATE_BUCKETS.delete(acctKey);
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hmacSessionToken(rawToken);
  const expiresAt = Date.now() + SESSION_TTL_MS;
  db.prepare('INSERT INTO sessions(token_hash, user_id, session_gen, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(tokenHash, row.id, row.session_generation, expiresAt, nowIso());

  appendAudit(row.role.toUpperCase(), 'AUTH_LOGIN', row.name, `PBKDF2-240k PIN verified (session_gen v${row.session_generation})`);
  return { ok: true, token: rawToken, user: toSafeUser(row), expiresAt };
}

export function validateSessionToken(rawToken) {
  if (!rawToken) return { authenticated: false, user: null, reason: 'No session cookie' };
  const tokenHash = hmacSessionToken(rawToken);
  const sess = db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(tokenHash);
  if (!sess) return { authenticated: false, user: null, reason: 'Session not found or revoked' };
  if (sess.expires_at <= Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return { authenticated: false, user: null, reason: 'Session expired' };
  }
  const user = getUserById(sess.user_id);
  if (!user || user.status !== 'ACTIVE') {
    return { authenticated: false, user: null, reason: user?.status === 'PAUSED' ? 'Account paused by Super Admin' : 'Account deleted' };
  }
  if (user.session_generation !== sess.session_gen) {
    return { authenticated: false, user: null, reason: `Session revoked (session_generation v${sess.session_gen} != v${user.session_generation})` };
  }
  return { authenticated: true, user: toSafeUser(user) };
}

export function destroySessionToken(rawToken) {
  if (!rawToken) return false;
  const tokenHash = hmacSessionToken(rawToken);
  const info = db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
  return info.changes > 0;
}

export function performUserAction({ action, userId, acl, name, role, pin, actor = 'PUBLISHER' }) {
  if (action === 'create') {
    const id = userId || `u${Date.now().toString(36).slice(-4)}`;
    if (getUserById(id)) {
      return { ok: false, statusCode: 409, error: `User ID "${id}" already exists.` };
    }
    const safeRole = ['publisher', 'engineer', 'operator', 'viewer'].includes(role) ? role : 'viewer';
    const safeAcl = Array.isArray(acl) && acl.length ? acl : (safeRole === 'publisher' || safeRole === 'engineer' ? ['*'] : ['MTR-01']);
    const { salt, hash } = hashPin(pin || '1234');
    db.prepare('INSERT INTO users(id, name, role, pin_salt, pin_hash, session_generation, acl_json, status, created_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)')
      .run(id, String(name || id).slice(0, 64), safeRole, salt, hash, JSON.stringify(safeAcl), 'ACTIVE', nowIso());
    appendAudit(actor, 'USER_CREATE', id, `Created ${safeRole} account with ACL ${JSON.stringify(safeAcl)}`);
    return { ok: true, users: listUsersSafe() };
  }

  const u = getUserById(userId);
  if (!u || u.status === 'DELETED') return { ok: false, statusCode: 404, error: 'User not found' };

  if (action === 'pause') {
    db.prepare("UPDATE users SET status = 'PAUSED' WHERE id = ?").run(u.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
    appendAudit(actor, 'USER_PAUSE', u.name, 'Account paused & active sessions cleared');
  } else if (action === 'resume') {
    db.prepare("UPDATE users SET status = 'ACTIVE' WHERE id = ?").run(u.id);
    appendAudit(actor, 'USER_RESUME', u.name, 'Account resumed to ACTIVE');
  } else if (action === 'delete') {
    if (u.id === 'u1') return { ok: false, statusCode: 400, error: 'Cannot delete primary CEO/Publisher account u1.' };
    db.prepare("UPDATE users SET status = 'DELETED' WHERE id = ?").run(u.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
    appendAudit(actor, 'USER_DELETE', u.name, 'Account marked DELETED & sessions purged');
  } else if (action === 'revoke') {
    const nextGen = u.session_generation + 1;
    db.prepare('UPDATE users SET session_generation = ? WHERE id = ?').run(nextGen, u.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
    appendAudit(actor, 'SESSION_REVOKE', u.name, `Incremented session_generation -> v${nextGen} (instant eviction)`);
  } else if (action === 'acl') {
    if (!Array.isArray(acl)) return { ok: false, statusCode: 400, error: 'acl must be an array of asset IDs or ["*"]' };
    db.prepare('UPDATE users SET acl_json = ? WHERE id = ?').run(JSON.stringify(acl), u.id);
    appendAudit(actor, 'USER_ACL_EDIT', u.name, `Updated device ACL -> ${JSON.stringify(acl)}`);
  } else {
    return { ok: false, statusCode: 400, error: `Unknown user action: ${action}` };
  }
  return { ok: true, users: listUsersSafe() };
}

// ==================== AUDIT LOG ====================
export function appendAudit(actor, action, target, detail) {
  const ts = nowClock();
  db.prepare('INSERT INTO audit_log(ts, ts_iso, actor, action, target, detail) VALUES (?, ?, ?, ?, ?, ?)')
    .run(ts, nowIso(), String(actor || 'SYSTEM'), String(action || 'EVENT'), String(target || ''), String(detail || ''));
  return { ts, actor, action, target, detail };
}

export function listAuditLog(limit = 80) {
  return db.prepare('SELECT id, ts, ts_iso, actor, action, target, detail FROM audit_log ORDER BY id DESC LIMIT ?')
    .all(Math.min(200, Math.max(1, limit)));
}

// ==================== KV COLLECTIONS ====================
export function getCollection(key, fallback = null) {
  const row = db.prepare('SELECT value_json FROM kv_collections WHERE key = ?').get(key);
  if (!row) return fallback;
  try { return JSON.parse(row.value_json); } catch { return fallback; }
}

export function getAllCollections() {
  const rows = db.prepare('SELECT key, value_json, updated_at FROM kv_collections ORDER BY key ASC').all();
  const out = {};
  for (const r of rows) {
    try { out[r.key] = JSON.parse(r.value_json); } catch { out[r.key] = null; }
  }
  return out;
}

export function putCollection(key, value) {
  if (!ALLOWED_COLLECTIONS.has(key)) {
    return { ok: false, statusCode: 400, error: `Collection "${key}" is not in allowed persistence list.` };
  }
  const updatedAt = nowIso();
  db.prepare('INSERT OR REPLACE INTO kv_collections(key, value_json, updated_at) VALUES (?, ?, ?)')
    .run(key, JSON.stringify(value), updatedAt);
  return { ok: true, collection: key, updatedAt };
}

// ==================== SIGNED RUNTIME BUNDLES (Ed25519) ====================
export function listRuntimeBundles() {
  const rows = db.prepare('SELECT * FROM runtime_bundles ORDER BY rev_id DESC').all();
  return rows.map(r => ({
    id: r.rev_id,
    revId: r.rev_id,
    siteId: r.site_id,
    status: r.status,
    author: r.author,
    time: r.created_at,
    note: r.note,
    sha256: r.sha256,
    signatureB64: r.signature_b64,
    alg: r.alg,
    verified: verifyBundleSignature(r.payload_json, r.signature_b64),
    payload: (() => { try { return JSON.parse(r.payload_json); } catch { return {}; } })(),
  }));
}

export function getActiveRuntimeBundle(siteId = null) {
  const row = siteId
    ? db.prepare("SELECT * FROM runtime_bundles WHERE site_id = ? AND status = 'ACTIVE' ORDER BY rev_id DESC LIMIT 1").get(siteId)
    : db.prepare("SELECT * FROM runtime_bundles WHERE status = 'ACTIVE' ORDER BY rev_id DESC LIMIT 1").get();
  if (!row) return null;
  return {
    id: row.rev_id,
    revId: row.rev_id,
    siteId: row.site_id,
    status: row.status,
    author: row.author,
    time: row.created_at,
    note: row.note,
    sha256: row.sha256,
    signatureB64: row.signature_b64,
    alg: row.alg,
    verified: verifyBundleSignature(row.payload_json, row.signature_b64),
    payload: (() => { try { return JSON.parse(row.payload_json); } catch { return {}; } })(),
  };
}

export function publishRuntimeBundle({ siteId = 'gazipur-01', author = 'Sheikh Rafat (CEO)', note = '', payload = {}, revId = null }) {
  const safePayload = (payload && typeof payload === 'object' && !Array.isArray(payload)) ? payload : {};

  // Reject unsafe bundle payloads attempting to disable READ_ONLY_MODE or enable writes
  if (
    safePayload.read_only_mode === false
    || Number(safePayload.write_ops || 0) > 0
    || safePayload.allow_writes === true
  ) {
    appendAudit(
      'PUBLISHER',
      'BUNDLE_UNSAFE_REJECTED',
      `${siteId}:${revId || 'auto'}`,
      `Blocked unsafe bundle payload (read_only_mode=${String(safePayload.read_only_mode)}, write_ops=${String(safePayload.write_ops)}, allow_writes=${String(safePayload.allow_writes)})`,
    );
    return {
      ok: false,
      statusCode: 403,
      code: 'UNSAFE_BUNDLE_PAYLOAD',
      error: 'Blocked unsafe runtime bundle payload: READ_ONLY_MODE=true and write_ops=0 are immutable server invariants.',
    };
  }

  const existing = db.prepare('SELECT rev_id FROM runtime_bundles ORDER BY rev_id DESC').all();
  let nextRev;
  const explicitRev = (revId !== null && revId !== undefined) ? String(revId).trim() : '';
  if (explicitRev) {
    if (existing.some(e => e.rev_id === explicitRev)) {
      return {
        ok: false,
        statusCode: 409,
        code: 'DUPLICATE_REVISION_ID',
        revId: explicitRev,
        error: `Revision ID "${explicitRev}" already exists; supply a new unique revId.`,
      };
    }
    nextRev = explicitRev;
  } else {
    let maxNum = 14;
    for (const r of existing) {
      const m = String(r.rev_id).match(/rev-(\d+)/i);
      if (m) maxNum = Math.max(maxNum, parseInt(m[1], 10));
    }
    nextRev = `rev-${String(maxNum + 1).padStart(3, '0')}`;
  }

  // Spread untrusted payload FIRST, then unconditionally overwrite ALL protected server invariants LAST
  const fullPayload = {
    ...safePayload,
    $id: 'ngx.plant-ir.v1',
    rev_id: nextRev,
    site_id: siteId,
    author,
    read_only_mode: true,
    write_ops: 0,
    allow_writes: false,
    origin_mode: 'SIMULATED',
    alg: 'Ed25519',
  };
  const signed = signBundlePayload(fullPayload);
  const createdAt = nowIso().slice(0, 16).replace('T', ' ');

  // Site-scoped archiving: NEVER archive active bundles belonging to other sites!
  runInTransaction(() => {
    db.prepare("UPDATE runtime_bundles SET status = 'ARCHIVED' WHERE site_id = ? AND status = 'ACTIVE'").run(siteId);
    db.prepare(`
      INSERT INTO runtime_bundles(rev_id, site_id, status, author, created_at, note, payload_json, sha256, signature_b64, alg, verified)
      VALUES (?, ?, 'ACTIVE', ?, ?, ?, ?, ?, ?, 'Ed25519', ?)
    `).run(nextRev, siteId, author, createdAt, note || `Signed Ed25519 bundle ${nextRev}`, signed.canonical, signed.sha256, signed.signatureB64, signed.verified ? 1 : 0);
  });

  const lock = getCollection('project_lock', {}) || {};
  putCollection('project_lock', { ...lock, rev: nextRev, siteId });

  appendAudit('PUBLISHER', 'BUNDLE_PUBLISH', `${nextRev} (Ed25519 · ${siteId})`, `Signed & verified sha256=${signed.sha256.slice(0, 16)}… · ${note || 'bundle push'}`);
  return {
    ok: true,
    statusCode: 200,
    verified: signed.verified,
    bundle: getActiveRuntimeBundle(siteId),
    runtimeBundles: listRuntimeBundles(),
    ed25519PubKeyPem: ed25519PublicKeyPem,
  };
}

export function rollbackRuntimeBundle(revId, actor = 'PUBLISHER', siteId = null) {
  const row = db.prepare('SELECT * FROM runtime_bundles WHERE rev_id = ?').get(revId);
  if (!row) return { ok: false, statusCode: 404, code: 'REVISION_NOT_FOUND', error: `Revision "${revId}" not found.` };

  if (siteId && row.site_id !== siteId) {
    return {
      ok: false,
      statusCode: 409,
      code: 'SITE_MISMATCH',
      error: `Revision "${revId}" belongs to site "${row.site_id}", not "${siteId}".`,
    };
  }

  const verified = verifyBundleSignature(row.payload_json, row.signature_b64);
  if (!verified) {
    appendAudit(actor, 'BUNDLE_VERIFY_FAIL', revId, 'Ed25519 signature verification failed on rollback');
    return { ok: false, statusCode: 409, code: 'BUNDLE_TAMPERED', error: `Ed25519 signature mismatch on ${revId}; rollback aborted.` };
  }

  // Site-scoped rollback: archive ONLY bundles for target's site_id
  runInTransaction(() => {
    db.prepare("UPDATE runtime_bundles SET status = 'ARCHIVED' WHERE site_id = ?").run(row.site_id);
    db.prepare("UPDATE runtime_bundles SET status = 'ACTIVE' WHERE rev_id = ?").run(revId);
  });
  const lock = getCollection('project_lock', {}) || {};
  putCollection('project_lock', { ...lock, rev: revId, siteId: row.site_id });

  appendAudit(actor, 'BUNDLE_ROLLBACK', `${revId} (${row.site_id})`, `Verified Ed25519 signature & rolled back active bundle for ${row.site_id} to ${revId}`);
  return {
    ok: true,
    statusCode: 200,
    activeRev: revId,
    siteId: row.site_id,
    verified: true,
    bundle: getActiveRuntimeBundle(row.site_id),
    runtimeBundles: listRuntimeBundles(),
  };
}

// ==================== TELEMETRY LOG (LAST 500 FRAMES) ====================
let telemetryInsertCount = 0;

export function recordTelemetryFrame(frame) {
  db.prepare(`
    INSERT INTO telemetry_log(stream_seq, site_id, ts_source_ms, ts_label, wal_backlog, origin_mode, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    frame.stream_seq,
    frame.siteId,
    frame.ts_source_ms,
    frame.ts,
    frame.walBacklog || 0,
    frame.origin_mode || 'SIMULATED',
    JSON.stringify({
      stream_seq: frame.stream_seq,
      siteId: frame.siteId,
      walBacklog: frame.walBacklog,
      assets: Object.fromEntries(
        Object.entries(frame.assets || {}).map(([id, a]) => [id, { kw: a.kw, quality: a.quality, tag_seq: a.tagSeq, temp: a.temp, flow: a.flow }]),
      ),
    }),
  );

  telemetryInsertCount += 1;
  if (telemetryInsertCount % 10 === 0) {
    db.exec('DELETE FROM telemetry_log WHERE id NOT IN (SELECT id FROM telemetry_log ORDER BY id DESC LIMIT 500);');
  }
}

export function getTelemetryLogStats() {
  const row = db.prepare('SELECT COUNT(*) AS cnt, MAX(stream_seq) AS max_seq FROM telemetry_log').get();
  return { count: row?.cnt || 0, maxSeq: row?.max_seq || 0 };
}

export function getRecentTelemetryFrames(limit = 60) {
  return db.prepare('SELECT stream_seq, site_id, ts_source_ms, ts_label, wal_backlog, origin_mode, payload_json FROM telemetry_log ORDER BY id DESC LIMIT ?')
    .all(Math.min(500, Math.max(1, limit)))
    .reverse()
    .map(r => ({
      ...r,
      payload: (() => { try { return JSON.parse(r.payload_json); } catch { return {}; } })(),
    }));
}

// ==================== SAFE READ-ONLY SQL ENGINE ====================
const FORBIDDEN_SQL_KEYWORDS = /\b(DROP|DELETE|INSERT|UPDATE|ALTER|CREATE|REPLACE|TRUNCATE|PRAGMA|ATTACH|DETACH|VACUUM|REINDEX|GRANT|REVOKE|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|LOAD_EXTENSION|RECURSIVE|ZEROBLOB|RANDOMBLOB|INDEXED|SQLITE_COMPILEOPTION_USED|SQLITE_SOURCE_ID)\b/i;
const FORBIDDEN_SQL_SECRETS = /\b(users|crypto_keys|sessions|kv_collections|runtime_bundles|communication_settings|ngx_driver_artifacts|ngx_protocol_packages|pin_hash|pin_salt|token_hash|private_key|sqlite_master|sqlite_schema|sqlite_temp_master|sqlite_temp_schema|sqlite_sequence|main|temp)\b/i;
const FORBIDDEN_PRAGMA_TVF = /\bpragma_[a-z0-9_]+\b/i;
const SAFE_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ALLOWED_SQL_TABLES = new Set([
  'users_public',
  'catalog_profiles',
  'assets',
  'telemetry_raw',
  'alarms',
  'audit_log',
  'collector_spool',
  'telemetry_log',
]);

/**
 * Strict SQLite lexer that simultaneously parses single-quoted string literals,
 * double/bracket/backtick-quoted identifiers, and comments without allowing
 * a single-quote inside a quoted identifier to hide executable SQL (CRIT-A).
 */
function lexSqlSafe(sql) {
  let out = '';
  let i = 0;
  const n = sql.length;

  while (i < n) {
    const ch = sql[i];
    const next = sql[i + 1];

    // Comments: strictly forbidden
    if ((ch === '-' && next === '-') || (ch === '/' && next === '*')) {
      return { ok: false, statusCode: 403, error: 'BLOCKED: SQL comments are prohibited in Safe Read-Only SQL.' };
    }

    // Semicolons outside string literals: strictly forbidden
    if (ch === ';') {
      return { ok: false, statusCode: 403, error: 'BLOCKED: Multiple statements are prohibited in Safe Read-Only SQL.' };
    }

    // Single-quoted string literal ('...')
    if (ch === "'") {
      i += 1;
      let closed = false;
      while (i < n) {
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            i += 2;
            continue;
          }
          closed = true;
          i += 1;
          break;
        }
        i += 1;
      }
      if (!closed) {
        return { ok: false, statusCode: 400, error: 'SQLite Query Error: Unclosed string literal.' };
      }
      out += " '' ";
      continue;
    }

    // Quoted identifiers ("...", `...`, [...])
    if (ch === '"' || ch === '`' || ch === '[') {
      const closeCh = ch === '[' ? ']' : ch;
      i += 1;
      let ident = '';
      let closed = false;
      while (i < n) {
        if (sql[i] === closeCh) {
          if (closeCh !== ']' && sql[i + 1] === closeCh) {
            return { ok: false, statusCode: 403, error: 'BLOCKED: Escaped quotes inside SQL identifiers are prohibited.' };
          }
          closed = true;
          i += 1;
          break;
        }
        ident += sql[i];
        i += 1;
      }
      if (!closed) {
        return { ok: false, statusCode: 400, error: 'SQLite Query Error: Unclosed quoted identifier.' };
      }
      if (!SAFE_IDENT_RE.test(ident)) {
        return {
          ok: false,
          statusCode: 403,
          error: 'BLOCKED: Quoted identifiers must contain only plain alphanumeric/underscore characters.',
        };
      }
      out += ` ${ident} `;
      continue;
    }

    out += ch;
    i += 1;
  }

  return { ok: true, normalized: out };
}

function sqlQuoteLiteral(str) {
  return `'${String(str).replace(/'/g, "''")}'`;
}

export function runReadOnlySql(rawSql, rbacCtx = { role: 'publisher', acl: ['*'] }) {
  const t0 = performance.now();
  const sql = String(rawSql || '').trim();
  if (!sql) return { ok: false, statusCode: 400, error: 'Empty SQL statement.' };
  if (sql.length > 4000) {
    return { ok: false, statusCode: 400, error: 'SQL query exceeds maximum length (4000 characters).' };
  }

  const cleaned = sql.replace(/;\s*$/, '');
  const lexed = lexSqlSafe(cleaned);
  if (!lexed.ok) {
    appendAudit(String(rbacCtx.role || 'USER').toUpperCase(), 'SQL_BLOCKED', 'Safe SQL Engine', `Blocked SQL syntax/lex violation: ${sql.slice(0, 70)}`);
    return { ok: false, statusCode: lexed.statusCode || 403, error: lexed.error };
  }
  const normalizedSql = lexed.normalized;

  if (FORBIDDEN_SQL_KEYWORDS.test(normalizedSql) || FORBIDDEN_PRAGMA_TVF.test(normalizedSql)) {
    appendAudit(String(rbacCtx.role || 'USER').toUpperCase(), 'SQL_BLOCKED', 'Safe SQL Engine', `Blocked write/DDL/PRAGMA/DoS attempt: ${sql.slice(0, 70)}`);
    return { ok: false, statusCode: 403, error: 'BLOCKED BY READ-ONLY SQL GUARD: Write, DDL, PRAGMA, table-valued PRAGMA, and resource-exhaustion constructs are strictly prohibited.' };
  }

  if (!/^\s*SELECT\b/i.test(normalizedSql)) {
    return { ok: false, statusCode: 403, error: 'Only read-only SELECT statements are permitted.' };
  }

  // Block schema prefixes (main, temp), sqlite_*, and restricted auth/crypto/kv/bundle tables globally
  if (/\bsqlite_[a-z0-9_]*\b/i.test(normalizedSql) || FORBIDDEN_SQL_SECRETS.test(normalizedSql)) {
    appendAudit(String(rbacCtx.role || 'USER').toUpperCase(), 'SQL_BLOCKED', 'Safe SQL Engine', `Blocked secret/auth/kv/bundle/schema table access: ${sql.slice(0, 70)}`);
    return { ok: false, statusCode: 403, error: 'BLOCKED: Restricted internal/auth/crypto/KV/bundle tables and schema prefixes cannot be queried. Query users_public, catalog_profiles, assets, telemetry_raw, alarms, audit_log, or collector_spool.' };
  }

const FROM_TERMINATOR_KEYWORDS = new Set([
  'WHERE', 'GROUP', 'HAVING', 'WINDOW', 'ORDER', 'LIMIT', 'UNION', 'INTERSECT', 'EXCEPT',
]);

/**
 * Parenthesis-aware scanner that rejects ANY comma occurring inside a FROM clause
 * at the FROM clause's own parenthesis depth (defeats `JOIN ... ON 1=1, tbl`,
 * `USING (...), tbl`, `NOT INDEXED, tbl`, and classic `FROM a, b` comma-joins).
 */
function hasCommaInFromClause(normalizedSql) {
  const tokenRe = /[A-Za-z_][A-Za-z0-9_]*|[(),]/g;
  let depth = 0;
  const fromDepthStack = [];
  let m;
  while ((m = tokenRe.exec(normalizedSql)) !== null) {
    const tok = m[0];
    if (tok === '(') {
      depth += 1;
      continue;
    }
    if (tok === ')') {
      while (fromDepthStack.length > 0 && fromDepthStack[fromDepthStack.length - 1] >= depth) {
        fromDepthStack.pop();
      }
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (tok === ',') {
      if (fromDepthStack.length > 0 && fromDepthStack[fromDepthStack.length - 1] === depth) {
        return true;
      }
      continue;
    }
    const upper = tok.toUpperCase();
    if (upper === 'FROM') {
      if (fromDepthStack.length === 0 || fromDepthStack[fromDepthStack.length - 1] !== depth) {
        fromDepthStack.push(depth);
      }
    } else if (FROM_TERMINATOR_KEYWORDS.has(upper)) {
      if (fromDepthStack.length > 0 && fromDepthStack[fromDepthStack.length - 1] === depth) {
        fromDepthStack.pop();
      }
    }
  }
  return false;
}

  // Reject parenthesized table sources (FROM (...)), any comma-join inside FROM, and schema-qualified table refs (FROM x.y)
  if (/\b(?:FROM|JOIN)\s*\(/i.test(normalizedSql)) {
    appendAudit(String(rbacCtx.role || 'USER').toUpperCase(), 'SQL_BLOCKED', 'Safe SQL Engine', `Blocked parenthesized table source: ${sql.slice(0, 70)}`);
    return { ok: false, statusCode: 403, error: 'BLOCKED: Parenthesized table sources / derived tables in FROM/JOIN are prohibited.' };
  }
  if (hasCommaInFromClause(normalizedSql)) {
    appendAudit(String(rbacCtx.role || 'USER').toUpperCase(), 'SQL_BLOCKED', 'Safe SQL Engine', `Blocked comma-join syntax: ${sql.slice(0, 70)}`);
    return { ok: false, statusCode: 403, error: 'BLOCKED: Comma-joins are prohibited; use explicit JOIN with allowlisted tables.' };
  }
  if (/\b(?:FROM|JOIN)\s+[A-Za-z_][A-Za-z0-9_]*\s*\./i.test(normalizedSql)) {
    appendAudit(String(rbacCtx.role || 'USER').toUpperCase(), 'SQL_BLOCKED', 'Safe SQL Engine', `Blocked schema-qualified table reference: ${sql.slice(0, 70)}`);
    return { ok: false, statusCode: 403, error: 'BLOCKED: Schema-qualified table references are prohibited.' };
  }

  // Enforce explicit table allowlist on EVERY FROM/JOIN clause
  const tableRefRe = /\b(?:FROM|JOIN)\s+([A-Za-z_][A-Za-z0-9_]*)/gi;
  let tblMatch;
  while ((tblMatch = tableRefRe.exec(normalizedSql)) !== null) {
    const tblName = String(tblMatch[1] || '').toLowerCase();
    if (!ALLOWED_SQL_TABLES.has(tblName)) {
      appendAudit(String(rbacCtx.role || 'USER').toUpperCase(), 'SQL_BLOCKED', 'Safe SQL Engine', `Blocked non-allowlisted table "${tblName}": ${sql.slice(0, 70)}`);
      return { ok: false, statusCode: 403, error: `BLOCKED: Table "${tblName}" is not in the Safe Read-Only SQL allowlist.` };
    }
  }

  const acl = Array.isArray(rbacCtx?.acl) ? rbacCtx.acl : [];
  const hasWildcard = acl.includes('*');

  // Block direct telemetry_log queries for restricted ACL roles to prevent aliased payload_json / json_extract ACL bypass
  if (!hasWildcard && /\btelemetry_log\b/i.test(normalizedSql)) {
    appendAudit(String(rbacCtx.role || 'USER').toUpperCase(), 'SQL_BLOCKED', 'Safe SQL Engine', `Blocked direct telemetry_log query for non-* ACL role "${rbacCtx.role}": ${sql.slice(0, 70)}`);
    return { ok: false, statusCode: 403, error: 'BLOCKED: Direct telemetry_log access is restricted for scoped ACL roles. Query the ACL-filtered assets or telemetry_raw views instead.' };
  }

  // Handle LIMIT, LIMIT ... OFFSET ..., and LIMIT offset, count without appending a duplicate LIMIT clause
  let boundedSql = cleaned;
  const limOffsetMatch = normalizedSql.match(/\bLIMIT\s+(\d+)\s+OFFSET\s+(\d+)\s*$/i);
  const limCommaMatch = normalizedSql.match(/\bLIMIT\s+(\d+)\s*,\s*(\d+)\s*$/i);
  const limOnlyMatch = normalizedSql.match(/\bLIMIT\s+(\d+)\s*$/i);
  if (limOffsetMatch) {
    const requested = parseInt(limOffsetMatch[1], 10);
    const offsetVal = parseInt(limOffsetMatch[2], 10);
    if (requested > 500) {
      boundedSql = cleaned.replace(/\bLIMIT\s+\d+\s+OFFSET\s+\d+\s*$/i, `LIMIT 500 OFFSET ${offsetVal}`);
    }
  } else if (limCommaMatch) {
    const offsetVal = parseInt(limCommaMatch[1], 10);
    const requested = parseInt(limCommaMatch[2], 10);
    if (requested > 500) {
      boundedSql = cleaned.replace(/\bLIMIT\s+\d+\s*,\s*\d+\s*$/i, `LIMIT ${offsetVal}, 500`);
    }
  } else if (limOnlyMatch) {
    const requested = parseInt(limOnlyMatch[1], 10);
    if (requested > 500) {
      boundedSql = cleaned.replace(/\bLIMIT\s+\d+\s*$/i, 'LIMIT 500');
    }
  } else {
    boundedSql = `${cleaned} LIMIT 200`;
  }

  // Enforce DB-level RBAC Device ACL via SQLite CTE shadowing for non-wildcard callers
  let execSql = boundedSql;
  if (!hasWildcard) {
    const allowedLits = acl.filter(Boolean).map(sqlQuoteLiteral).join(', ');
    const assetPred = allowedLits ? `device_id IN (${allowedLits})` : '1 = 0';
    const alarmPred = allowedLits ? `asset IN (${allowedLits})` : '1 = 0';
    execSql = `WITH assets AS (SELECT * FROM main.assets WHERE ${assetPred}), telemetry_raw AS (SELECT * FROM main.telemetry_raw WHERE ${assetPred}), alarms AS (SELECT * FROM main.alarms WHERE ${alarmPred}) ${boundedSql}`;
  }

  try {
    const stmt = roDb.prepare(execSql);
    let rows = stmt.all();

    if (!hasWildcard) {
      rows = rows.map(r => {
        const copy = { ...r };
        const devId = copy.device_id || copy.asset;
        if (devId && !acl.includes(devId)) {
          if ('kw' in copy) copy.kw = 'ACL_MASKED';
          if ('point_uid' in copy) copy.point_uid = 'ACL_MASKED';
          if ('quality_code' in copy) copy.quality_code = 'ACL_MASKED';
          if ('val' in copy) copy.val = 'ACL_MASKED';
          if ('temp' in copy) copy.temp = null;
          if ('flow' in copy) copy.flow = null;
        }
        // Defense-in-depth: mask or filter ANY column containing serialized asset telemetry JSON (even aliased)
        for (const [colKey, colVal] of Object.entries(copy)) {
          if (typeof colVal !== 'string') continue;
          const trimmedVal = colVal.trim();
          if (trimmedVal.startsWith('{') && (trimmedVal.includes('"assets"') || trimmedVal.includes('"tag_seq"'))) {
            try {
              const parsed = JSON.parse(trimmedVal);
              if (parsed && parsed.assets && typeof parsed.assets === 'object') {
                const filteredAssets = {};
                for (const [k, v] of Object.entries(parsed.assets)) {
                  if (acl.includes(k)) filteredAssets[k] = v;
                }
                parsed.assets = filteredAssets;
                copy[colKey] = JSON.stringify(parsed);
              } else if (parsed && typeof parsed === 'object' && ('kw' in parsed || 'tag_seq' in parsed)) {
                copy[colKey] = 'ACL_MASKED';
              }
            } catch {
              copy[colKey] = 'ACL_MASKED';
            }
          }
        }
        return copy;
      });
    }

    const cols = rows.length ? Object.keys(rows[0]) : ['result'];
    const ms = Math.max(0.2, +(performance.now() - t0).toFixed(2));
    return {
      ok: true,
      engine: 'node:sqlite (readOnly WAL)',
      cols,
      rows,
      rowCount: rows.length,
      ms,
    };
  } catch (err) {
    return {
      ok: false,
      statusCode: 400,
      error: `SQLite Query Error: ${err.message}`,
    };
  }
}

export function checkSqliteIntegrity() {
  try {
    const res = db.prepare('PRAGMA integrity_check;').get();
    return res?.integrity_check || 'ok';
  } catch (err) {
    return `error: ${err.message}`;
  }
}

// ==================== ATOMIC SQLITE BACKUP, VERIFY & RESTORE ====================
const SAFE_BACKUP_ID_RE = /^[a-zA-Z0-9_-]{4,80}$/;

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return {
    bytes: buf.length,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
  };
}

export function createSqliteBackup(actor = 'PUBLISHER') {
  fs.mkdirSync(BACKUPS_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
  const backupId = `bkp_${stamp}_${crypto.randomBytes(4).toString('hex')}`;
  const backupDir = path.join(BACKUPS_DIR, backupId);
  const backupDbPath = path.join(backupDir, DB_FILENAME);
  const manifestPath = path.join(backupDir, 'manifest.json');

  fs.mkdirSync(backupDir, { recursive: true });

  // Create a real consistent SQLite snapshot (VACUUM INTO preferred; fail-closed WAL checkpoint fallback)
  let snapshotMethod = 'vacuum_into';
  try {
    const escapedPath = backupDbPath.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${escapedPath}';`);
  } catch (vacErr) {
    snapshotMethod = 'wal_checkpoint_copy';
    let cp = null;
    try {
      cp = db.prepare('PRAGMA wal_checkpoint(TRUNCATE);').get();
    } catch (cpErr) {
      try { fs.rmSync(backupDir, { recursive: true, force: true }); } catch { /* ignore */ }
      appendAudit(String(actor || 'PUBLISHER'), 'BACKUP_SNAPSHOT_FAILED', backupId, `VACUUM INTO failed (${vacErr.message}) and WAL checkpoint threw (${cpErr.message})`);
      return {
        ok: false,
        statusCode: 500,
        code: 'SNAPSHOT_CHECKPOINT_FAILED',
        error: `Fail-closed: VACUUM INTO failed and WAL checkpoint threw (${cpErr.message}). Refusing to copy potentially stale SQLite DB.`,
      };
    }
    if (!cp || Number(cp.busy) !== 0 || Number(cp.log) !== Number(cp.checkpointed)) {
      try { fs.rmSync(backupDir, { recursive: true, force: true }); } catch { /* ignore */ }
      appendAudit(String(actor || 'PUBLISHER'), 'BACKUP_SNAPSHOT_FAILED', backupId, `WAL checkpoint incomplete (busy=${cp?.busy}, log=${cp?.log}, checkpointed=${cp?.checkpointed})`);
      return {
        ok: false,
        statusCode: 500,
        code: 'SNAPSHOT_CHECKPOINT_FAILED',
        checkpoint: cp || null,
        error: `Fail-closed: WAL checkpoint incomplete (busy=${cp?.busy}, log=${cp?.log}, checkpointed=${cp?.checkpointed}). Refusing to copy potentially stale SQLite DB.`,
      };
    }
    fs.copyFileSync(DB_PATH, backupDbPath);
  }

  // Phase 6.1 / HIGH-04: Scrub private signing keys & active sessions from backup snapshot before hashing/verifying
  let scrubHandle = null;
  try {
    scrubHandle = new DatabaseSync(backupDbPath);
    scrubHandle.exec('DELETE FROM crypto_keys; DELETE FROM sessions; VACUUM;');
  } finally {
    if (scrubHandle) {
      try { scrubHandle.close(); } catch { /* ignore */ }
    }
  }

  // Verify the newly created snapshot read-only
  let integrityCheck = 'unknown';
  let builderProjectsCount = 0;
  let verifyHandle = null;
  try {
    verifyHandle = new DatabaseSync(backupDbPath, { readOnly: true });
    const ic = verifyHandle.prepare('PRAGMA integrity_check;').get();
    integrityCheck = ic?.integrity_check || 'ok';
    const bpRow = verifyHandle.prepare("SELECT value_json FROM kv_collections WHERE key = 'builder_projects'").get();
    if (bpRow?.value_json) {
      const arr = JSON.parse(bpRow.value_json);
      builderProjectsCount = Array.isArray(arr) ? arr.length : 0;
    }
  } finally {
    if (verifyHandle) {
      try { verifyHandle.close(); } catch { /* ignore */ }
    }
  }

  const { bytes, sha256 } = sha256File(backupDbPath);
  const manifest = {
    backupId,
    createdAt: nowIso(),
    createdBy: String(actor || 'PUBLISHER'),
    snapshotMethod,
    sqliteFile: DB_FILENAME,
    sha256,
    bytes,
    integrityCheck,
    builderProjectsCount,
    verdict: integrityCheck === 'ok' ? 'SQLITE_PROTOTYPE_VERIFIED' : 'FAILED_CORRUPT_OR_MISSING',
    sqlite_state: {
      status: integrityCheck === 'ok' ? 'SQLITE_PROTOTYPE_VERIFIED' : 'FAILED_CORRUPT_OR_MISSING',
      file: DB_FILENAME,
      sha256,
      bytes,
      integrityCheck,
    },
    pg18_historian: {
      status: 'UNVERIFIED_NOT_ATTACHED_IN_PROTOTYPE',
      detail: 'NOT_ATTACHED_IN_LOCAL_PROTOTYPE',
      sha256: null,
    },
    collector_spool: {
      status: 'UNVERIFIED_NOT_ATTACHED_IN_PROTOTYPE',
      detail: 'SIMULATED_IN_MEMORY',
      sha256: null,
    },
  };

  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  appendAudit(String(actor || 'PUBLISHER'), 'BACKUP_CREATED', backupId, `SQLite snapshot ${bytes} bytes sha256=${sha256.slice(0, 16)}… integrity=${integrityCheck} projects=${builderProjectsCount}`);
  return { ok: true, backupId, manifest };
}

export function verifySqliteBackup({ backupId, simulateMissing = false, actor = 'SYSTEM' } = {}) {
  if (!backupId || !SAFE_BACKUP_ID_RE.test(String(backupId))) {
    return {
      ok: false,
      statusCode: 409,
      verdict: 'FAILED_CORRUPT_OR_MISSING',
      backupId: backupId || null,
      error: 'Invalid or missing backupId.',
    };
  }
  const backupDir = path.join(BACKUPS_DIR, String(backupId));
  const backupDbPath = path.join(backupDir, DB_FILENAME);
  const manifestPath = path.join(backupDir, 'manifest.json');

  if (simulateMissing || !fs.existsSync(manifestPath) || !fs.existsSync(backupDbPath)) {
    const reason = simulateMissing ? 'Simulated missing backup artifact' : 'Backup manifest or SQLite snapshot file is missing on disk';
    appendAudit(actor, 'BACKUP_VERIFY_FAIL', String(backupId), `FAILED_CORRUPT_OR_MISSING: ${reason}`);
    return {
      ok: false,
      statusCode: 409,
      verdict: 'FAILED_CORRUPT_OR_MISSING',
      backupId: String(backupId),
      simulatedFault: !!simulateMissing,
      sqlite_state: { status: 'FAILED_CORRUPT_OR_MISSING', sha256: null },
      pg18_historian: { status: 'UNVERIFIED_NOT_ATTACHED_IN_PROTOTYPE', detail: 'NOT_ATTACHED_IN_LOCAL_PROTOTYPE', sha256: null },
      collector_spool: { status: 'UNVERIFIED_NOT_ATTACHED_IN_PROTOTYPE', detail: 'SIMULATED_IN_MEMORY', sha256: null },
      error: reason,
    };
  }

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    appendAudit(actor, 'BACKUP_VERIFY_FAIL', String(backupId), `FAILED_CORRUPT_OR_MISSING: Corrupt manifest.json (${err.message})`);
    return {
      ok: false,
      statusCode: 409,
      verdict: 'FAILED_CORRUPT_OR_MISSING',
      backupId: String(backupId),
      error: 'Corrupt manifest.json',
    };
  }

  const { bytes, sha256: actualSha256 } = sha256File(backupDbPath);
  const hashMatch = typeof manifest.sha256 === 'string' && manifest.sha256.length === 64 && actualSha256 === manifest.sha256;

  let integrityCheck = 'skipped';
  if (hashMatch) {
    let verifyHandle = null;
    try {
      verifyHandle = new DatabaseSync(backupDbPath, { readOnly: true });
      const ic = verifyHandle.prepare('PRAGMA integrity_check;').get();
      integrityCheck = ic?.integrity_check || 'ok';
    } catch (err) {
      integrityCheck = `error: ${err.message}`;
    } finally {
      if (verifyHandle) {
        try { verifyHandle.close(); } catch { /* ignore */ }
      }
    }
  }

  if (!hashMatch || integrityCheck !== 'ok') {
    const reason = !hashMatch
      ? `SHA-256 mismatch (expected ${manifest.sha256}, actual ${actualSha256})`
      : `SQLite integrity_check failed (${integrityCheck})`;
    appendAudit(actor, 'BACKUP_VERIFY_FAIL', String(backupId), `FAILED_CORRUPT_OR_MISSING: ${reason}`);
    return {
      ok: false,
      statusCode: 409,
      verdict: 'FAILED_CORRUPT_OR_MISSING',
      backupId: String(backupId),
      expectedSha256: manifest.sha256 || null,
      actualSha256,
      bytes,
      integrityCheck,
      sqlite_state: { status: 'FAILED_CORRUPT_OR_MISSING', sha256: actualSha256, bytes, integrityCheck },
      pg18_historian: { status: 'UNVERIFIED_NOT_ATTACHED_IN_PROTOTYPE', detail: 'NOT_ATTACHED_IN_LOCAL_PROTOTYPE', sha256: null },
      collector_spool: { status: 'UNVERIFIED_NOT_ATTACHED_IN_PROTOTYPE', detail: 'SIMULATED_IN_MEMORY', sha256: null },
      error: reason,
    };
  }

  appendAudit(actor, 'BACKUP_VERIFY', String(backupId), `SQLITE_PROTOTYPE_VERIFIED sha256=${actualSha256.slice(0, 16)}… bytes=${bytes} (pg18/spool UNVERIFIED_NOT_ATTACHED_IN_PROTOTYPE)`);
  return {
    ok: true,
    statusCode: 200,
    verdict: 'SQLITE_PROTOTYPE_VERIFIED',
    backupId: String(backupId),
    sha256: actualSha256,
    bytes,
    integrityCheck,
    manifest,
    sqlite_state: { status: 'SQLITE_PROTOTYPE_VERIFIED', sha256: actualSha256, bytes, integrityCheck },
    pg18_historian: { status: 'UNVERIFIED_NOT_ATTACHED_IN_PROTOTYPE', detail: 'NOT_ATTACHED_IN_LOCAL_PROTOTYPE', sha256: null },
    collector_spool: { status: 'UNVERIFIED_NOT_ATTACHED_IN_PROTOTYPE', detail: 'SIMULATED_IN_MEMORY', sha256: null },
  };
}

export function restoreSqliteBackup({ backupId, actor = 'PUBLISHER' } = {}) {
  const verified = verifySqliteBackup({ backupId, simulateMissing: false, actor });
  if (!verified.ok) {
    return verified; // Fail closed 409 FAILED_CORRUPT_OR_MISSING
  }

  const backupDbPath = path.join(BACKUPS_DIR, String(backupId), DB_FILENAME);
  let bkpDb = null;
  let kvRows = [];
  let bundleRows = [];
  let assetRows = [];
  let alarmRows = [];
  let telemetryRows = [];
  let userRows = [];
  try {
    bkpDb = new DatabaseSync(backupDbPath, { readOnly: true });
    kvRows = bkpDb.prepare('SELECT key, value_json, updated_at FROM kv_collections').all();
    bundleRows = bkpDb.prepare('SELECT rev_id, site_id, status, author, created_at, note, payload_json, sha256, signature_b64, alg, verified FROM runtime_bundles').all();
    assetRows = bkpDb.prepare('SELECT device_id, site_id, kind, name, model, point_uid, rated_kw, kw, quality_code, tag_seq, bus, breaker, temp, flow, pf, vib_mm_s, rul_days, origin_mode FROM assets').all();
    alarmRows = bkpDb.prepare('SELECT id, asset, rule, val, status, quality, time, rev FROM alarms').all();
    telemetryRows = bkpDb.prepare('SELECT stream_seq, site_id, ts_source_ms, ts_label, wal_backlog, origin_mode, payload_json FROM telemetry_log ORDER BY id ASC').all();
    userRows = bkpDb.prepare('SELECT id, name, role, pin_salt, pin_hash, session_generation, acl_json, status, created_at FROM users').all();
  } catch (err) {
    return {
      ok: false,
      statusCode: 409,
      verdict: 'FAILED_CORRUPT_OR_MISSING',
      backupId: String(backupId),
      error: `Failed to read prototype state tables from backup: ${err.message}`,
    };
  } finally {
    if (bkpDb) {
      try { bkpDb.close(); } catch { /* ignore */ }
    }
  }

  runInTransaction(() => {
    // Atomically restore all 6 local SQLite prototype state tables
    db.exec('DELETE FROM kv_collections;');
    const insKv = db.prepare('INSERT INTO kv_collections(key, value_json, updated_at) VALUES (?, ?, ?)');
    for (const r of kvRows) insKv.run(r.key, r.value_json, r.updated_at || nowIso());

    db.exec('DELETE FROM runtime_bundles;');
    const insBundle = db.prepare(`
      INSERT INTO runtime_bundles(rev_id, site_id, status, author, created_at, note, payload_json, sha256, signature_b64, alg, verified)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const r of bundleRows) {
      insBundle.run(r.rev_id, r.site_id, r.status, r.author, r.created_at, r.note, r.payload_json, r.sha256, r.signature_b64, r.alg || 'Ed25519', r.verified ?? 1);
    }

    db.exec('DELETE FROM assets;');
    const insAsset = db.prepare(`
      INSERT INTO assets(device_id, site_id, kind, name, model, point_uid, rated_kw, kw, quality_code, tag_seq, bus, breaker, temp, flow, pf, vib_mm_s, rul_days, origin_mode)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const r of assetRows) {
      insAsset.run(r.device_id, r.site_id, r.kind, r.name, r.model, r.point_uid, r.rated_kw, r.kw, r.quality_code, r.tag_seq, r.bus, r.breaker, r.temp, r.flow, r.pf, r.vib_mm_s, r.rul_days, r.origin_mode || 'SIMULATED');
    }

    db.exec('DELETE FROM alarms;');
    const insAlarm = db.prepare('INSERT INTO alarms(id, asset, rule, val, status, quality, time, rev) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    for (const r of alarmRows) {
      insAlarm.run(r.id, r.asset, r.rule, r.val, r.status, r.quality, r.time, r.rev);
    }

    db.exec('DELETE FROM telemetry_log;');
    const insTel = db.prepare('INSERT INTO telemetry_log(stream_seq, site_id, ts_source_ms, ts_label, wal_backlog, origin_mode, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const r of telemetryRows) {
      insTel.run(r.stream_seq, r.site_id, r.ts_source_ms, r.ts_label, r.wal_backlog ?? 0, r.origin_mode || 'SIMULATED', r.payload_json);
    }

    db.exec('DELETE FROM users;');
    const insUser = db.prepare(`
      INSERT INTO users(id, name, role, pin_salt, pin_hash, session_generation, acl_json, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const r of userRows) {
      insUser.run(r.id, r.name, r.role, r.pin_salt, r.pin_hash, r.session_generation ?? 1, r.acl_json, r.status || 'ACTIVE', r.created_at || nowIso());
    }

    // Security invariant: invalidate ALL active sessions on restore so callers must re-authenticate
    db.exec('DELETE FROM sessions;');
  });

  const projects = getCollection('builder_projects', []) || [];
  const activeProjectId = getCollection('builder_active_project', null);
  const projectsRestored = Array.isArray(projects) ? projects.length : 0;
  const restoredTables = ['kv_collections', 'runtime_bundles', 'assets', 'alarms', 'telemetry_log', 'users'];

  appendAudit(
    String(actor || 'PUBLISHER'),
    'BACKUP_RESTORED',
    String(backupId),
    `SQLITE_PROTOTYPE_STATE_RESTORED (${restoredTables.join(', ')}; ${projectsRestored} projects; all sessions invalidated; external pg18/spool excluded)`,
  );

  return {
    ok: true,
    statusCode: 200,
    restoredBackupId: String(backupId),
    verdict: 'SQLITE_PROTOTYPE_STATE_RESTORED',
    restoredTables,
    sessionsInvalidated: true,
    excludedExternalStores: ['pg18_historian', 'collector_spool'],
    countsRestored: {
      kv_collections: kvRows.length,
      runtime_bundles: bundleRows.length,
      assets: assetRows.length,
      alarms: alarmRows.length,
      telemetry_log: telemetryRows.length,
      users: userRows.length,
    },
    collectionsRestored: kvRows.length,
    projectsRestored,
    activeProjectId,
    projects,
    pg18_historian: { status: 'UNVERIFIED_NOT_ATTACHED_IN_PROTOTYPE', detail: 'NOT_ATTACHED_IN_LOCAL_PROTOTYPE' },
    collector_spool: { status: 'UNVERIFIED_NOT_ATTACHED_IN_PROTOTYPE', detail: 'SIMULATED_IN_MEMORY' },
  };
}

export function listSqliteBackups() {
  if (!fs.existsSync(BACKUPS_DIR)) return [];
  const entries = fs.readdirSync(BACKUPS_DIR, { withFileTypes: true }).filter(d => d.isDirectory());
  const out = [];
  for (const d of entries) {
    const manifestPath = path.join(BACKUPS_DIR, d.name, 'manifest.json');
    if (fs.existsSync(manifestPath)) {
      try {
        out.push(JSON.parse(fs.readFileSync(manifestPath, 'utf8')));
      } catch { /* ignore malformed manifest */ }
    }
  }
  return out.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}
