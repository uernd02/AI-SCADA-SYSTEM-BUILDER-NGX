// LAN Sync Module — Shared Infrastructure Helpers for Entity Adapters (Node built-ins ONLY)

import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import fs from 'node:fs';

export function canonicalJson(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

export function hashPayload(value) {
  return createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');
}

export function statDbWatermark(dbPath) {
  let sig = '';
  for (const suffix of ['', '-wal']) {
    const p = dbPath + suffix;
    try {
      const st = fs.statSync(p);
      sig += `${suffix}:${st.size}:${Math.trunc(st.mtimeMs)};`;
    } catch {
      sig += `${suffix}:0:0;`;
    }
  }
  return sig;
}

export function openSqlite(dbPath, { readOnly = false } = {}) {
  if (!fs.existsSync(dbPath)) return null;
  const db = readOnly ? new DatabaseSync(dbPath, { readOnly: true }) : new DatabaseSync(dbPath);
  if (!readOnly) {
    db.exec('PRAGMA busy_timeout = 5000;');
  }
  return db;
}

export function tableExists(db, tableName) {
  const row = db.prepare("SELECT 1 AS hit FROM sqlite_master WHERE type = 'table' AND name = ?").get(tableName);
  return Boolean(row);
}

export function getTableColumns(db, tableName) {
  return db.prepare(`PRAGMA table_info(${tableName})`).all().map((c) => c.name);
}

export function runInTx(db, fn) {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const res = fn();
    db.exec('COMMIT;');
    return res;
  } catch (err) {
    try { db.exec('ROLLBACK;'); } catch {}
    throw err;
  }
}
