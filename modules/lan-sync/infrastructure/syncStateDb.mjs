// LAN Sync Module — Dedicated SQLite Sync Metadata Store (data/ngx-lan-sync.sqlite)
// Completely isolated from business databases; zero external dependencies (node:sqlite ONLY).

import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  DEFAULT_ENABLED_SCOPES,
  SYNC_LIMITS,
} from '../domain/contracts.mjs';
import { assertStateStorePort } from '../ports/stateStorePort.mjs';

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS sync_config (
  id TEXT PRIMARY KEY,
  node_id TEXT NOT NULL,
  node_name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  sync_port INTEGER NOT NULL DEFAULT 4780,
  discovery_enabled INTEGER NOT NULL DEFAULT 1,
  discovery_port INTEGER NOT NULL DEFAULT 4781,
  auto_add_discovered INTEGER NOT NULL DEFAULT 1,
  sync_secret TEXT NOT NULL DEFAULT '',
  scopes_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_peers (
  peer_url TEXT PRIMARY KEY,
  peer_node_id TEXT,
  peer_name TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  auto_discovered INTEGER NOT NULL DEFAULT 0,
  last_remote_seq INTEGER NOT NULL DEFAULT 0,
  last_reconciled_at TEXT,
  last_seen_at TEXT,
  status TEXT NOT NULL DEFAULT 'idle',
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_entity_state (
  scope TEXT NOT NULL,
  entity_key TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  last_hlc_ts TEXT NOT NULL,
  origin_node_id TEXT NOT NULL,
  is_deleted INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (scope, entity_key)
);

CREATE INDEX IF NOT EXISTS idx_sync_entity_scope
  ON sync_entity_state(scope, is_deleted);

CREATE TABLE IF NOT EXISTS sync_changelog (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  op_id TEXT NOT NULL UNIQUE,
  origin_node_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  entity_key TEXT NOT NULL,
  op_type TEXT NOT NULL,
  hlc_ts TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  payload_gz_b64 TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sync_changelog_seq
  ON sync_changelog(seq ASC);

CREATE INDEX IF NOT EXISTS idx_sync_changelog_entity
  ON sync_changelog(scope, entity_key, seq DESC);

CREATE TABLE IF NOT EXISTS sync_scope_meta (
  scope TEXT PRIMARY KEY,
  baseline_done INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  level TEXT NOT NULL,
  action TEXT NOT NULL,
  peer TEXT,
  detail TEXT NOT NULL
);
`;

function nowIso() {
  return new Date().toISOString();
}

function safeParseScopes(json) {
  try {
    const parsed = JSON.parse(json || '{}');
    const out = { ...DEFAULT_ENABLED_SCOPES };
    for (const key of Object.keys(DEFAULT_ENABLED_SCOPES)) {
      if (typeof parsed[key] === 'boolean') {
        out[key] = parsed[key];
      }
    }
    return out;
  } catch {
    return { ...DEFAULT_ENABLED_SCOPES };
  }
}

export function createSyncStateStore({ dataDir, envOverrides = {} } = {}) {
  const resolvedDir = path.resolve(dataDir);
  fs.mkdirSync(resolvedDir, { recursive: true });
  const dbPath = path.join(resolvedDir, 'ngx-lan-sync.sqlite');

  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA temp_store = MEMORY;
  `);
  db.exec(SCHEMA_SQL);

  // Seed default config row once
  const existing = db.prepare('SELECT * FROM sync_config WHERE id = ?').get('default');
  if (!existing) {
    const defaultNodeId = `node_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const defaultName = String(envOverrides.nodeName || os.hostname() || 'SCADA-PC').slice(0, SYNC_LIMITS.MAX_PEER_NAME_LENGTH);
    const defaultPort = Number(envOverrides.syncPort) || SYNC_LIMITS.DEFAULT_SYNC_PORT;
    const defaultDiscPort = Number(envOverrides.discoveryPort) || SYNC_LIMITS.DEFAULT_DISCOVERY_PORT;
    const defaultEnabled = envOverrides.enabled === true ? 1 : 0;
    const defaultSecret = typeof envOverrides.syncSecret === 'string' ? envOverrides.syncSecret.trim() : '';

    db.prepare(`
      INSERT INTO sync_config (
        id, node_id, node_name, enabled, sync_port,
        discovery_enabled, discovery_port, auto_add_discovered,
        sync_secret, scopes_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'default',
      defaultNodeId,
      defaultName,
      defaultEnabled,
      defaultPort,
      1,
      defaultDiscPort,
      1,
      defaultSecret,
      JSON.stringify(DEFAULT_ENABLED_SCOPES),
      nowIso(),
    );
  } else if (envOverrides.applyEnvOnBoot) {
    // Allow explicit env vars (e.g., START-MERGE-SCADA-WIFI.cmd) to update runtime fields cleanly
    const sets = [];
    const params = [];
    if (typeof envOverrides.enabled === 'boolean') {
      sets.push('enabled = ?');
      params.push(envOverrides.enabled ? 1 : 0);
    }
    if (typeof envOverrides.syncSecret === 'string' && envOverrides.syncSecret.trim().length >= SYNC_LIMITS.MIN_SECRET_LENGTH) {
      sets.push('sync_secret = ?');
      params.push(envOverrides.syncSecret.trim());
    }
    if (typeof envOverrides.nodeName === 'string' && envOverrides.nodeName.trim()) {
      sets.push('node_name = ?');
      params.push(envOverrides.nodeName.trim().slice(0, SYNC_LIMITS.MAX_PEER_NAME_LENGTH));
    }
    if (Number.isInteger(Number(envOverrides.syncPort)) && Number(envOverrides.syncPort) >= SYNC_LIMITS.MIN_PORT) {
      sets.push('sync_port = ?');
      params.push(Number(envOverrides.syncPort));
    }
    if (sets.length > 0) {
      sets.push('updated_at = ?');
      params.push(nowIso());
      params.push('default');
      db.prepare(`UPDATE sync_config SET ${sets.join(', ')} WHERE id = ?`).run(...params);
    }
  }

  function mapConfigRow(row) {
    return {
      nodeId: row.node_id,
      nodeName: row.node_name,
      enabled: Boolean(row.enabled),
      syncPort: Number(row.sync_port),
      discoveryEnabled: Boolean(row.discovery_enabled),
      discoveryPort: Number(row.discovery_port),
      autoAddDiscovered: Boolean(row.auto_add_discovered),
      syncSecret: String(row.sync_secret || ''),
      hasSecret: String(row.sync_secret || '').length >= SYNC_LIMITS.MIN_SECRET_LENGTH,
      scopes: safeParseScopes(row.scopes_json),
      updatedAt: row.updated_at,
    };
  }

  function mapPeerRow(row) {
    if (!row) return null;
    return {
      peerUrl: row.peer_url,
      peerNodeId: row.peer_node_id || null,
      peerName: row.peer_name || '',
      enabled: Boolean(row.enabled),
      autoDiscovered: Boolean(row.auto_discovered),
      lastRemoteSeq: Number(row.last_remote_seq || 0),
      lastReconciledAt: row.last_reconciled_at || null,
      lastSeenAt: row.last_seen_at || null,
      status: row.status || 'idle',
      lastError: row.last_error || null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  let closed = false;

  const store = {
    dbPath,

    getConfig() {
      const row = db.prepare('SELECT * FROM sync_config WHERE id = ?').get('default');
      return mapConfigRow(row);
    },

    saveConfig(patch = {}) {
      const current = store.getConfig();
      const next = {
        nodeName: typeof patch.nodeName === 'string' && patch.nodeName.trim() ? patch.nodeName.trim() : current.nodeName,
        enabled: typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled,
        syncPort: Number.isInteger(Number(patch.syncPort)) ? Number(patch.syncPort) : current.syncPort,
        discoveryEnabled: typeof patch.discoveryEnabled === 'boolean' ? patch.discoveryEnabled : current.discoveryEnabled,
        discoveryPort: Number.isInteger(Number(patch.discoveryPort)) ? Number(patch.discoveryPort) : current.discoveryPort,
        autoAddDiscovered: typeof patch.autoAddDiscovered === 'boolean' ? patch.autoAddDiscovered : current.autoAddDiscovered,
        syncSecret: typeof patch.syncSecret === 'string' ? patch.syncSecret.trim() : current.syncSecret,
        scopes: patch.scopes && typeof patch.scopes === 'object'
          ? safeParseScopes(JSON.stringify({ ...current.scopes, ...patch.scopes }))
          : current.scopes,
      };
      const ts = nowIso();
      db.prepare(`
        UPDATE sync_config
        SET node_name = ?, enabled = ?, sync_port = ?, discovery_enabled = ?,
            discovery_port = ?, auto_add_discovered = ?, sync_secret = ?,
            scopes_json = ?, updated_at = ?
        WHERE id = 'default'
      `).run(
        next.nodeName,
        next.enabled ? 1 : 0,
        next.syncPort,
        next.discoveryEnabled ? 1 : 0,
        next.discoveryPort,
        next.autoAddDiscovered ? 1 : 0,
        next.syncSecret,
        JSON.stringify(next.scopes),
        ts,
      );
      return store.getConfig();
    },

    listPeers() {
      return db.prepare('SELECT * FROM sync_peers ORDER BY created_at ASC').all().map(mapPeerRow);
    },

    getPeer(peerUrl) {
      return mapPeerRow(db.prepare('SELECT * FROM sync_peers WHERE peer_url = ?').get(peerUrl));
    },

    upsertPeer({ peerUrl, peerNodeId = null, peerName = '', enabled = true, autoDiscovered = false }) {
      const ts = nowIso();
      db.prepare(`
        INSERT INTO sync_peers (
          peer_url, peer_node_id, peer_name, enabled, auto_discovered,
          last_remote_seq, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 0, 'idle', ?, ?)
        ON CONFLICT(peer_url) DO UPDATE SET
          peer_node_id = COALESCE(excluded.peer_node_id, sync_peers.peer_node_id),
          peer_name = CASE WHEN excluded.peer_name <> '' THEN excluded.peer_name ELSE sync_peers.peer_name END,
          enabled = excluded.enabled,
          updated_at = excluded.updated_at
      `).run(peerUrl, peerNodeId, peerName, enabled ? 1 : 0, autoDiscovered ? 1 : 0, ts, ts);
      return store.getPeer(peerUrl);
    },

    removePeer(peerUrl) {
      const info = db.prepare('DELETE FROM sync_peers WHERE peer_url = ?').run(peerUrl);
      return info.changes > 0;
    },

    updatePeerStatus(peerUrl, { status, peerNodeId, peerName, lastError = null, lastSeenAt = null, lastReconciledAt = null }) {
      const current = store.getPeer(peerUrl);
      if (!current) return null;
      const ts = nowIso();
      db.prepare(`
        UPDATE sync_peers
        SET status = ?,
            peer_node_id = COALESCE(?, peer_node_id),
            peer_name = CASE WHEN ? IS NOT NULL AND ? <> '' THEN ? ELSE peer_name END,
            last_error = ?,
            last_seen_at = COALESCE(?, last_seen_at),
            last_reconciled_at = COALESCE(?, last_reconciled_at),
            updated_at = ?
        WHERE peer_url = ?
      `).run(
        status || current.status,
        peerNodeId || null,
        peerName || null,
        peerName || null,
        peerName || null,
        lastError,
        lastSeenAt,
        lastReconciledAt,
        ts,
        peerUrl,
      );
      return store.getPeer(peerUrl);
    },

    updatePeerCursor(peerUrl, lastRemoteSeq) {
      const ts = nowIso();
      db.prepare(`
        UPDATE sync_peers
        SET last_remote_seq = MAX(last_remote_seq, ?), last_seen_at = ?, updated_at = ?
        WHERE peer_url = ?
      `).run(Number(lastRemoteSeq) || 0, ts, ts, peerUrl);
    },

    getEntityState(scope, entityKey) {
      const row = db.prepare(`
        SELECT scope, entity_key, content_hash, last_hlc_ts, origin_node_id, is_deleted, updated_at
        FROM sync_entity_state
        WHERE scope = ? AND entity_key = ?
      `).get(scope, entityKey);
      if (!row) return null;
      return {
        scope: row.scope,
        entityKey: row.entity_key,
        contentHash: row.content_hash,
        lastHlcTs: row.last_hlc_ts,
        originNodeId: row.origin_node_id,
        isDeleted: Boolean(row.is_deleted),
        updatedAt: row.updated_at,
      };
    },

    listEntityStatesByScope(scope) {
      return db.prepare(`
        SELECT scope, entity_key, content_hash, last_hlc_ts, origin_node_id, is_deleted, updated_at
        FROM sync_entity_state
        WHERE scope = ?
      `).all(scope).map((row) => ({
        scope: row.scope,
        entityKey: row.entity_key,
        contentHash: row.content_hash,
        lastHlcTs: row.last_hlc_ts,
        originNodeId: row.origin_node_id,
        isDeleted: Boolean(row.is_deleted),
        updatedAt: row.updated_at,
      }));
    },

    upsertEntityState({ scope, entityKey, contentHash, lastHlcTs, originNodeId, isDeleted = false }) {
      const ts = nowIso();
      db.prepare(`
        INSERT INTO sync_entity_state (
          scope, entity_key, content_hash, last_hlc_ts, origin_node_id, is_deleted, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(scope, entity_key) DO UPDATE SET
          content_hash = excluded.content_hash,
          last_hlc_ts = excluded.last_hlc_ts,
          origin_node_id = excluded.origin_node_id,
          is_deleted = excluded.is_deleted,
          updated_at = excluded.updated_at
      `).run(scope, entityKey, contentHash, lastHlcTs, originNodeId, isDeleted ? 1 : 0, ts);
    },

    isScopeBaselineDone(scope) {
      const row = db.prepare('SELECT baseline_done FROM sync_scope_meta WHERE scope = ?').get(scope);
      return Boolean(row && row.baseline_done);
    },

    markScopeBaselineDone(scope) {
      const ts = nowIso();
      db.prepare(`
        INSERT INTO sync_scope_meta (scope, baseline_done, updated_at)
        VALUES (?, 1, ?)
        ON CONFLICT(scope) DO UPDATE SET baseline_done = 1, updated_at = excluded.updated_at
      `).run(scope, ts);
    },

    hasOpId(opId) {
      const row = db.prepare('SELECT 1 AS hit FROM sync_changelog WHERE op_id = ?').get(opId);
      return Boolean(row);
    },

    recordOp({ opId, originNodeId, scope, entityKey, opType, hlcTs, contentHash, payloadGzB64 = null }) {
      const ts = nowIso();
      const info = db.prepare(`
        INSERT OR IGNORE INTO sync_changelog (
          op_id, origin_node_id, scope, entity_key, op_type,
          hlc_ts, content_hash, payload_gz_b64, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(opId, originNodeId, scope, entityKey, opType, hlcTs, contentHash, payloadGzB64, ts);
      const row = db.prepare('SELECT seq FROM sync_changelog WHERE op_id = ?').get(opId);
      return {
        inserted: info.changes > 0,
        seq: Number(row?.seq || 0),
      };
    },

    getOpsSince(sinceSeq = 0, limit = SYNC_LIMITS.MAX_BATCH_OPS, allowedScopes = null) {
      const safeLimit = Math.max(1, Math.min(SYNC_LIMITS.MAX_BATCH_OPS, Number(limit) || SYNC_LIMITS.MAX_BATCH_OPS));
      const rows = db.prepare(`
        SELECT seq, op_id, origin_node_id, scope, entity_key, op_type, hlc_ts, content_hash, payload_gz_b64, created_at
        FROM sync_changelog
        WHERE seq > ?
        ORDER BY seq ASC
        LIMIT ?
      `).all(Number(sinceSeq) || 0, safeLimit);

      const scopeSet = Array.isArray(allowedScopes) && allowedScopes.length ? new Set(allowedScopes) : null;
      return rows
        .filter((r) => !scopeSet || scopeSet.has(r.scope))
        .map((r) => ({
          seq: Number(r.seq),
          opId: r.op_id,
          originNodeId: r.origin_node_id,
          scope: r.scope,
          entityKey: r.entity_key,
          opType: r.op_type,
          hlcTs: r.hlc_ts,
          contentHash: r.content_hash,
          payloadGzB64: r.payload_gz_b64 || null,
          createdAt: r.created_at,
        }));
    },

    getLatestSeq() {
      const row = db.prepare('SELECT MAX(seq) AS maxSeq FROM sync_changelog').get();
      return Number(row?.maxSeq || 0);
    },

    appendAudit(level, action, peer, detail) {
      if (closed) return;
      try {
        db.prepare(`
          INSERT INTO sync_audit_log (ts, level, action, peer, detail)
          VALUES (?, ?, ?, ?, ?)
        `).run(nowIso(), String(level || 'INFO'), String(action || 'SYNC'), peer ? String(peer) : null, String(detail || '').slice(0, 800));
        // Keep audit table bounded to latest 500 entries
        db.prepare(`
          DELETE FROM sync_audit_log
          WHERE id NOT IN (SELECT id FROM sync_audit_log ORDER BY id DESC LIMIT 500)
        `).run();
      } catch {
        // Non-fatal
      }
    },

    listAudit(limit = 50) {
      const n = Math.max(1, Math.min(200, Number(limit) || 50));
      return db.prepare(`
        SELECT id, ts, level, action, peer, detail
        FROM sync_audit_log
        ORDER BY id DESC
        LIMIT ?
      `).all(n);
    },

    close() {
      if (closed) return;
      closed = true;
      try { db.close(); } catch {}
    },
  };

  return assertStateStorePort(store);
}
