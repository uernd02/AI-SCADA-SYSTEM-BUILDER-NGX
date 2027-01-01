// Dedicated SQLite DataPort Adapter for Ask AI (`ask-ai.sqlite`).
// Uses Node.js built-in `node:sqlite` (`DatabaseSync`) with industrial WAL pragmas —
// ZERO external dependencies, auto-created on the client PC, and ZERO write-lock contention
// with `runtime.sqlite` (`ngx-features.sqlite`).
//
// Separation of concerns:
// - Ask AI own tables (`ngx_mod_ask_ai_settings`, `ngx_mod_ask_ai_knowledge`,
//   `ngx_mod_ask_ai_conversations`, `ngx_mod_ask_ai_messages`) live in `ask-ai.sqlite`.
// - Telemetry, Historian (`ngx_mod_historian_samples`, `ngx_mod_historian_rollups_1m`),
//   Alarms (`ngx_mod_alarm_events`), and Tag Registry (`runtimeDb.listRegisteredTags`)
//   are read from `runtimeDb` + live `tagBus`.
// - One-time idempotent legacy migration copies any pre-existing Ask AI rows from
//   `runtimeDb.db` into `ask-ai.sqlite` so zero user settings/knowledge/conversations are lost.
// - 100% parameterized `?` SQL — zero value interpolation.

import crypto from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { normalizeQualityLabel } from '../domain/contracts.mjs';
import { AskAiError } from '../domain/errors.mjs';
import { intersectAllowedStrings, intersectAllowedTagIds } from '../domain/policy.mjs';

const SQLITE_IN_CHUNK_SIZE = 400;

const SQLITE_INDUSTRIAL_PRAGMAS = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 5000;
PRAGMA foreign_keys = ON;
PRAGMA temp_store = MEMORY;
PRAGMA cache_size = -16000;
`;

const SQLITE_ASK_AI_DDL = `
CREATE TABLE IF NOT EXISTS ngx_mod_ask_ai_settings (
  project_id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  encrypted_secret TEXT NOT NULL,
  encryption_key_version INTEGER NOT NULL DEFAULT 1,
  encryption_alg TEXT NOT NULL DEFAULT 'aes-256-gcm',
  revision INTEGER NOT NULL DEFAULT 1,
  test_ok INTEGER,
  tested_at_ms INTEGER,
  test_message TEXT,
  updated_by_user_id TEXT,
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ngx_mod_ask_ai_knowledge (
  project_id TEXT NOT NULL,
  tag_key TEXT NOT NULL,
  engineering_notes TEXT NOT NULL DEFAULT '',
  operational_context TEXT NOT NULL DEFAULT '',
  updated_at_ms INTEGER NOT NULL,
  PRIMARY KEY (project_id, tag_key)
);

CREATE TABLE IF NOT EXISTS ngx_mod_ask_ai_conversations (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  owner_user_id TEXT,
  title TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ngx_mod_ask_ai_conv_proj
  ON ngx_mod_ask_ai_conversations (project_id, created_at_ms DESC);

CREATE INDEX IF NOT EXISTS idx_ngx_mod_ask_ai_conv_proj_owner
  ON ngx_mod_ask_ai_conversations (project_id, owner_user_id, created_at_ms DESC);

CREATE TABLE IF NOT EXISTS ngx_mod_ask_ai_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT NOT NULL REFERENCES ngx_mod_ask_ai_conversations(id) ON DELETE CASCADE,
  executed_by_user_id TEXT,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  evidence_json TEXT NOT NULL DEFAULT '[]',
  allowed_scope_json TEXT NOT NULL DEFAULT '{}',
  model_used TEXT,
  prompt_tokens INTEGER,
  completion_tokens INTEGER,
  latency_ms INTEGER,
  created_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ngx_mod_ask_ai_msg_conv
  ON ngx_mod_ask_ai_messages (conversation_id, id ASC);
`;

function normalizeCommSafe(comm) {
  if (!comm || typeof comm !== 'object') return { devices: [], mappings: [] };
  const inner = comm.config && typeof comm.config === 'object' ? comm.config : comm;
  return {
    devices: Array.isArray(inner.devices) ? inner.devices : [],
    mappings: Array.isArray(inner.mappings) ? inner.mappings : [],
  };
}

function toFiniteNumOrNull(val) {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'boolean') return val ? 1 : 0;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function qualityToStatusCode(normQuality) {
  if (normQuality === 'GOOD') return 0;
  if (normQuality === 'UNCERTAIN') return 1073741824;
  return -2147483647;
}

function safeParseJson(raw, fallback) {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function chunkArray(arr, size = SQLITE_IN_CHUNK_SIZE) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) {
    out.push(arr.slice(i, i + size));
  }
  return out;
}

function tokenizeSearch(text) {
  const raw = String(text || '').trim().slice(0, 2000);
  if (!raw) return { rawLower: '', nfkcLower: '', tokens: [] };
  const nfkc = raw.normalize('NFKC');
  const expanded = nfkc
    .replace(/([\p{Ll}\p{Nd}])([\p{Lu}])/gu, '$1 $2')
    .replace(/[_./-]+/g, ' ')
    .toLowerCase();
  const tokens = [...new Set(expanded.split(/\s+/).filter((t) => t.length >= 2))];
  return {
    rawLower: raw.toLowerCase(),
    nfkcLower: nfkc.toLowerCase(),
    tokens,
  };
}

function scoreCatalogMatch(item, queryParts) {
  const docRaw = [
    item.tagKey,
    item.displayName,
    item.unit,
    item.dataType,
    item.deviceKey,
    item.deviceName,
    item.protocolCode,
    item.engineeringNotes,
    item.operationalContext,
  ]
    .filter(Boolean)
    .join(' ');
  const docLower = docRaw.toLowerCase();
  const docNfkcLower = docRaw.normalize('NFKC').toLowerCase();
  const docCompact = `${item.tagKey} ${item.deviceKey}`.toLowerCase().replace(/[_./-]+/g, '');

  let score = 0;
  if (item.tagKey.toLowerCase() === queryParts.rawLower) score += 100;
  if (item.deviceKey.toLowerCase() === queryParts.rawLower) score += 50;
  if (docLower.includes(queryParts.rawLower) || docNfkcLower.includes(queryParts.nfkcLower)) score += 30;
  const compactQ = queryParts.nfkcLower.replace(/[_./\s-]+/g, '');
  if (compactQ.length >= 3 && docCompact.includes(compactQ)) score += 25;

  for (const tok of queryParts.tokens) {
    if (docNfkcLower.includes(tok) || docLower.includes(tok)) {
      score += 10;
    }
  }
  return score;
}

function normalizeAlarmPriority(severity) {
  const s = String(severity || '').trim().toUpperCase();
  if (s === 'CRITICAL' || s === 'EMERGENCY' || s === 'URGENT') return 'CRITICAL';
  if (s === 'HIGH') return 'HIGH';
  if (s === 'MEDIUM' || s === 'WARNING' || s === 'MODERATE') return 'MEDIUM';
  return 'LOW';
}

function normalizeAlarmState(state) {
  const s = String(state || '').trim().toUpperCase();
  if (s === 'UNACK' || s === 'UNACK_ACTIVE' || s === 'ACTIVE_UNACK') return 'UNACK_ACTIVE';
  if (s === 'ACK' || s === 'ACK_ACTIVE' || s === 'ACTIVE_ACK') return 'ACK_ACTIVE';
  if (s === 'RTN_UNACK' || s === 'UNACK_RTN') return 'UNACK_RTN';
  if (s === 'SHELVED') return 'ACK_ACTIVE';
  return 'NORMAL';
}

function sortHistoryGroups(groups, orderBy) {
  const key = String(orderBy || 'key_asc').trim().toLowerCase();
  const numCmp = (a, b, field, desc) => {
    const av = a[field];
    const bv = b[field];
    const aNull = av === null || av === undefined;
    const bNull = bv === null || bv === undefined;
    if (aNull && bNull) return a.groupKey.localeCompare(b.groupKey);
    if (aNull) return 1;
    if (bNull) return -1;
    const diff = desc ? bv - av : av - bv;
    return diff !== 0 ? diff : a.groupKey.localeCompare(b.groupKey);
  };
  const copy = [...groups];
  copy.sort((a, b) => {
    switch (key) {
      case 'avg_desc': return numCmp(a, b, 'avgVal', true);
      case 'avg_asc': return numCmp(a, b, 'avgVal', false);
      case 'max_desc': return numCmp(a, b, 'maxVal', true);
      case 'max_asc': return numCmp(a, b, 'maxVal', false);
      case 'min_desc': return numCmp(a, b, 'minVal', true);
      case 'min_asc': return numCmp(a, b, 'minVal', false);
      case 'sum_desc': return numCmp(a, b, 'sumVal', true);
      case 'sum_asc': return numCmp(a, b, 'sumVal', false);
      case 'sum_of_tag_avg_desc': return numCmp(a, b, 'sumOfTagAvg', true);
      case 'sum_of_tag_avg_asc': return numCmp(a, b, 'sumOfTagAvg', false);
      case 'sum_of_tag_last_desc': return numCmp(a, b, 'sumOfTagLast', true);
      case 'sum_of_tag_last_asc': return numCmp(a, b, 'sumOfTagLast', false);
      case 'samples_desc': return numCmp(a, b, 'totalSamples', true);
      case 'bad_desc': return numCmp(a, b, 'badSamples', true);
      case 'key_desc': return b.groupKey.localeCompare(a.groupKey);
      default: return a.groupKey.localeCompare(b.groupKey);
    }
  });
  return copy;
}

function hasTableOn(targetDb, name) {
  if (!targetDb) return false;
  const row = targetDb
    .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(name);
  return Boolean(row?.ok);
}

/**
 * Create a dedicated SQLite DataPort adapter for Ask AI (`ask-ai.sqlite`).
 *
 * @param {{
 *   runtimeDb?: any,
 *   secretPort: any,
 *   dataDir?: string | null,
 *   askAiDbPath?: string | null,
 *   tagBus?: any,
 *   tagBusProjectId?: string | null,
 *   entitlements?: any,
 *   getProjectComm?: ((projectId: string) => any) | null,
 *   getProjectMeta?: ((projectId: string) => any) | null,
 * }} options
 */
export function createSqliteDataAdapter({
  runtimeDb = null,
  secretPort,
  dataDir = null,
  askAiDbPath = null,
  tagBus = null,
  tagBusProjectId = null,
  entitlements = null,
  getProjectComm = null,
  getProjectMeta = null,
} = {}) {
  if (!secretPort) {
    throw new Error('createSqliteDataAdapter requires a secretPort.');
  }

  const telemetryDb = runtimeDb?.db || null;
  let askAiDb = null;
  let ownsAskAiDb = false;
  let resolvedAskAiDbPath = ':memory:';

  const trimmedAskAiDbPath = typeof askAiDbPath === 'string' ? askAiDbPath.trim() : '';
  const trimmedDataDir = typeof dataDir === 'string' ? dataDir.trim() : '';
  const trimmedRuntimeDbPath = typeof runtimeDb?.dbPath === 'string' ? runtimeDb.dbPath.trim() : '';

  if (trimmedAskAiDbPath) {
    if (trimmedAskAiDbPath === ':memory:') {
      resolvedAskAiDbPath = ':memory:';
      askAiDb = new DatabaseSync(':memory:');
    } else {
      resolvedAskAiDbPath = path.resolve(trimmedAskAiDbPath);
      mkdirSync(path.dirname(resolvedAskAiDbPath), { recursive: true });
      askAiDb = new DatabaseSync(resolvedAskAiDbPath);
    }
    ownsAskAiDb = true;
  } else if (trimmedDataDir) {
    resolvedAskAiDbPath = path.join(path.resolve(trimmedDataDir), 'ask-ai.sqlite');
    mkdirSync(path.dirname(resolvedAskAiDbPath), { recursive: true });
    askAiDb = new DatabaseSync(resolvedAskAiDbPath);
    ownsAskAiDb = true;
  } else if (trimmedRuntimeDbPath && trimmedRuntimeDbPath !== ':memory:') {
    resolvedAskAiDbPath = path.join(path.dirname(path.resolve(trimmedRuntimeDbPath)), 'ask-ai.sqlite');
    mkdirSync(path.dirname(resolvedAskAiDbPath), { recursive: true });
    askAiDb = new DatabaseSync(resolvedAskAiDbPath);
    ownsAskAiDb = true;
  } else if (telemetryDb) {
    // In-memory test runtimeDb with no dataDir/dbPath: reuse runtimeDb.db directly.
    resolvedAskAiDbPath = trimmedRuntimeDbPath || ':memory:';
    askAiDb = telemetryDb;
    ownsAskAiDb = false;
  } else {
    throw new Error(
      'createSqliteDataAdapter requires askAiDbPath, dataDir, or an initialized runtimeDb.',
    );
  }

  let closed = false;
  let askAiTxDepth = 0;

  try {
    if (ownsAskAiDb) {
      askAiDb.exec(SQLITE_INDUSTRIAL_PRAGMAS);
    }
    askAiDb.exec(SQLITE_ASK_AI_DDL);
  } catch (err) {
    if (ownsAskAiDb) {
      try { askAiDb.close(); } catch {}
    }
    throw err;
  }

  function runInAskAiTx(fn) {
    if (!ownsAskAiDb && typeof runtimeDb?.runInTx === 'function') {
      return runtimeDb.runInTx(fn);
    }
    const isOuter = askAiTxDepth === 0;
    const spName = `ngx_askai_sp_${askAiTxDepth}`;
    if (isOuter) {
      askAiDb.exec('BEGIN IMMEDIATE');
    } else {
      askAiDb.exec(`SAVEPOINT ${spName}`);
    }
    askAiTxDepth += 1;
    try {
      const result = fn();
      askAiTxDepth -= 1;
      if (isOuter) {
        askAiDb.exec('COMMIT');
      } else {
        askAiDb.exec(`RELEASE SAVEPOINT ${spName}`);
      }
      return result;
    } catch (err) {
      askAiTxDepth -= 1;
      try {
        if (isOuter) {
          askAiDb.exec('ROLLBACK');
        } else {
          askAiDb.exec(`ROLLBACK TO SAVEPOINT ${spName}`);
          askAiDb.exec(`RELEASE SAVEPOINT ${spName}`);
        }
      } catch {
        // Ignore rollback errors if connection is already aborted.
      }
      throw err;
    }
  }

  /**
   * One-time idempotent legacy migration from `runtimeDb.db` into dedicated `ask-ai.sqlite`.
   * Copies rows in parent-before-child order via `INSERT OR IGNORE` inside a single transaction
   * whenever a legacy table has rows and the corresponding table in `ask-ai.sqlite` is empty.
   */
  function migrateLegacyTablesOnce() {
    if (!ownsAskAiDb || !telemetryDb || telemetryDb === askAiDb) return;

    let userVersion = 0;
    try {
      const verRow = askAiDb.prepare('PRAGMA user_version').get();
      userVersion = Number(verRow?.user_version ?? 0);
    } catch {
      userVersion = 0;
    }
    if (userVersion >= 1) return;

    const hasLegacySettings = hasTableOn(telemetryDb, 'ngx_mod_ask_ai_settings');
    const hasLegacyKnowledge = hasTableOn(telemetryDb, 'ngx_mod_ask_ai_knowledge');
    const hasLegacyConversations = hasTableOn(telemetryDb, 'ngx_mod_ask_ai_conversations');
    const hasLegacyMessages = hasTableOn(telemetryDb, 'ngx_mod_ask_ai_messages');

    if (!hasLegacySettings && !hasLegacyKnowledge && !hasLegacyConversations && !hasLegacyMessages) {
      askAiDb.exec('PRAGMA user_version = 1');
      return;
    }

    const targetCount = (tableName) =>
      Number(askAiDb.prepare(`SELECT COUNT(*) AS cnt FROM ${tableName}`).get()?.cnt ?? 0);

    const targetSettingsCount = targetCount('ngx_mod_ask_ai_settings');
    const targetKnowledgeCount = targetCount('ngx_mod_ask_ai_knowledge');
    const targetConversationsCount = targetCount('ngx_mod_ask_ai_conversations');
    const targetMessagesCount = targetCount('ngx_mod_ask_ai_messages');

    const legacySettings =
      hasLegacySettings && targetSettingsCount === 0
        ? telemetryDb.prepare('SELECT * FROM ngx_mod_ask_ai_settings').all()
        : [];
    const legacyKnowledge =
      hasLegacyKnowledge && targetKnowledgeCount === 0
        ? telemetryDb.prepare('SELECT * FROM ngx_mod_ask_ai_knowledge').all()
        : [];
    const legacyConversations =
      hasLegacyConversations && targetConversationsCount === 0
        ? telemetryDb.prepare('SELECT * FROM ngx_mod_ask_ai_conversations').all()
        : [];
    // Filter orphaned legacy messages so PRAGMA foreign_keys = ON never fails migration
    const legacyMessages =
      hasLegacyMessages && hasLegacyConversations && targetMessagesCount === 0
        ? telemetryDb
            .prepare(
              `
              SELECT m.*
              FROM ngx_mod_ask_ai_messages m
              INNER JOIN ngx_mod_ask_ai_conversations c ON c.id = m.conversation_id
              ORDER BY m.id ASC
              `,
            )
            .all()
        : [];

    const totalToMigrate =
      legacySettings.length +
      legacyKnowledge.length +
      legacyConversations.length +
      legacyMessages.length;

    const hasAnyTargetRows =
      targetSettingsCount > 0 ||
      targetKnowledgeCount > 0 ||
      targetConversationsCount > 0 ||
      targetMessagesCount > 0;

    if (totalToMigrate > 0) {
      runInAskAiTx(() => {
        if (legacySettings.length > 0) {
          const ins = askAiDb.prepare(`
            INSERT OR IGNORE INTO ngx_mod_ask_ai_settings (
              project_id, provider, model, encrypted_secret,
              encryption_key_version, encryption_alg, revision,
              test_ok, tested_at_ms, test_message, updated_by_user_id, updated_at_ms
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);
          for (const r of legacySettings) {
            ins.run(
              String(r.project_id),
              String(r.provider),
              String(r.model),
              String(r.encrypted_secret),
              Number(r.encryption_key_version ?? 1),
              String(r.encryption_alg ?? 'aes-256-gcm'),
              Number(r.revision ?? 1),
              r.test_ok === undefined ? null : r.test_ok,
              r.tested_at_ms === undefined ? null : r.tested_at_ms,
              r.test_message === undefined ? null : r.test_message,
              r.updated_by_user_id === undefined ? null : r.updated_by_user_id,
              Number(r.updated_at_ms ?? Date.now()),
            );
          }
        }

        if (legacyKnowledge.length > 0) {
          const ins = askAiDb.prepare(`
            INSERT OR IGNORE INTO ngx_mod_ask_ai_knowledge (
              project_id, tag_key, engineering_notes, operational_context, updated_at_ms
            ) VALUES (?, ?, ?, ?, ?)
          `);
          for (const r of legacyKnowledge) {
            ins.run(
              String(r.project_id),
              String(r.tag_key),
              String(r.engineering_notes ?? ''),
              String(r.operational_context ?? ''),
              Number(r.updated_at_ms ?? Date.now()),
            );
          }
        }

        if (legacyConversations.length > 0) {
          const ins = askAiDb.prepare(`
            INSERT OR IGNORE INTO ngx_mod_ask_ai_conversations (
              id, project_id, owner_user_id, title, created_at_ms
            ) VALUES (?, ?, ?, ?, ?)
          `);
          for (const r of legacyConversations) {
            ins.run(
              String(r.id),
              String(r.project_id),
              r.owner_user_id === undefined ? null : r.owner_user_id,
              String(r.title ?? 'Ask AI'),
              Number(r.created_at_ms ?? Date.now()),
            );
          }
        }

        if (legacyMessages.length > 0) {
          const ins = askAiDb.prepare(`
            INSERT OR IGNORE INTO ngx_mod_ask_ai_messages (
              id, conversation_id, executed_by_user_id, role, content,
              evidence_json, allowed_scope_json, model_used,
              prompt_tokens, completion_tokens, latency_ms, created_at_ms
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);
          for (const r of legacyMessages) {
            ins.run(
              Number(r.id),
              String(r.conversation_id),
              r.executed_by_user_id === undefined ? null : r.executed_by_user_id,
              String(r.role),
              String(r.content ?? ''),
              String(r.evidence_json ?? '[]'),
              String(r.allowed_scope_json ?? '{}'),
              r.model_used === undefined ? null : r.model_used,
              r.prompt_tokens === undefined ? null : r.prompt_tokens,
              r.completion_tokens === undefined ? null : r.completion_tokens,
              r.latency_ms === undefined ? null : r.latency_ms,
              Number(r.created_at_ms ?? Date.now()),
            );
          }
        }
      });
    }

    askAiDb.exec('PRAGMA user_version = 1');
  }

  try {
    migrateLegacyTablesOnce();
  } catch (err) {
    if (ownsAskAiDb) {
      try { askAiDb.close(); } catch {}
    }
    throw err;
  }

  function hasTelemetryTable(name) {
    return hasTableOn(telemetryDb, name);
  }

  function hasTelemetryColumn(tableName, columnName) {
    if (!telemetryDb) return false;
    const cols = telemetryDb.prepare(`PRAGMA table_info(${tableName})`).all();
    const target = String(columnName).toLowerCase();
    return cols.some((c) => String(c.name || '').toLowerCase() === target);
  }

  function resolveBusProjectId(projectId) {
    if (typeof tagBusProjectId === 'string' && tagBusProjectId.trim()) {
      return tagBusProjectId.trim();
    }
    return String(projectId || '').trim();
  }

  function mapSettingsRow(row, decryptedSecret = undefined) {
    if (!row) return null;
    const mapped = {
      projectId: String(row.project_id),
      provider: String(row.provider),
      model: String(row.model),
      encryptionKeyVersion: Number(row.encryption_key_version ?? 1),
      encryptionAlg: String(row.encryption_alg ?? 'aes-256-gcm'),
      hasSecret: Boolean(row.encrypted_secret),
      revision: Number(row.revision ?? 1),
      testOk: row.test_ok === null || row.test_ok === undefined ? null : Boolean(row.test_ok),
      testedAtMs: row.tested_at_ms === null || row.tested_at_ms === undefined ? null : Number(row.tested_at_ms),
      testMessage: row.test_message === null || row.test_message === undefined ? null : String(row.test_message),
      updatedByUserId: row.updated_by_user_id ? String(row.updated_by_user_id) : null,
      updatedAtMs: Number(row.updated_at_ms),
    };
    if (decryptedSecret !== undefined) {
      mapped.decryptedSecret = decryptedSecret;
    }
    return mapped;
  }

  function buildRawCatalog(projectId) {
    const pid = String(projectId || '').trim();
    const busPid = resolveBusProjectId(pid);
    const deviceMap = new Map();
    const tagMap = new Map();

    const snapshot = tagBus?.getLiveSnapshot ? tagBus.getLiveSnapshot(busPid) : { devices: [], tags: [] };
    for (const d of snapshot.devices || []) {
      if (d?.id) {
        deviceMap.set(d.id, {
          deviceId: String(d.id),
          deviceKey: String(d.id),
          displayName: String(d.name || d.id),
          deviceType: d.type ? String(d.type) : null,
          brand: null,
          model: null,
          protocolCode: String(d.protocol || 'unknown'),
          transportKind: 'live',
          enabled: true,
          configStatus: String(d.state || 'disconnected'),
          assetNodeId: null,
          assetPath: null,
          assetName: null,
          assetType: null,
        });
      }
    }

    for (const t of snapshot.tags || []) {
      if (!t?.tag) continue;
      const key = String(t.tag).trim();
      if (!key) continue;
      const devId = String(t.deviceId || 'default-device');
      if (!deviceMap.has(devId)) {
        deviceMap.set(devId, {
          deviceId: devId,
          deviceKey: devId,
          displayName: String(t.deviceName || devId),
          deviceType: null,
          brand: null,
          model: null,
          protocolCode: String(t.protocol || 'unknown'),
          transportKind: 'live',
          enabled: true,
          configStatus: 'connected',
          assetNodeId: null,
          assetPath: null,
          assetName: null,
          assetType: null,
        });
      }
      tagMap.set(key, {
        projectId: pid,
        tagId: null,
        tagKey: key,
        displayName: String(t.name || key),
        dataType: String(t.dataType || 'number'),
        unit: t.unit ? String(t.unit) : null,
        accessMode: String(t.access || 'read'),
        enabled: true,
        deviceId: devId,
        deviceKey: devId,
        deviceName: String(t.deviceName || devId),
        deviceType: null,
        brand: null,
        model: null,
        protocolCode: String(t.protocol || 'unknown'),
        assetNodeId: null,
        assetPath: null,
        assetName: null,
        assetType: null,
        liveValue: t.value ?? null,
        liveQuality: normalizeQualityLabel(t.quality),
        liveTimestampMs:
          t.timestampMs !== null && t.timestampMs !== undefined && Number.isFinite(Number(t.timestampMs))
            ? Math.trunc(Number(t.timestampMs))
            : null,
      });
    }

    if (typeof getProjectComm === 'function') {
      try {
        const comm = normalizeCommSafe(getProjectComm(pid));
        for (const d of comm.devices) {
          if (d?.id && !deviceMap.has(d.id)) {
            deviceMap.set(d.id, {
              deviceId: String(d.id),
              deviceKey: String(d.id),
              displayName: String(d.name || d.id),
              deviceType: d.type ? String(d.type) : null,
              brand: d.brand ? String(d.brand) : null,
              model: d.model ? String(d.model) : null,
              protocolCode: String(d.protocol || 'unknown'),
              transportKind: 'configured',
              enabled: d.enabled !== false,
              configStatus: 'configured',
              assetNodeId: null,
              assetPath: null,
              assetName: null,
              assetType: null,
            });
          }
        }
        for (const m of comm.mappings) {
          if (!m?.tag) continue;
          const key = String(m.tag).trim();
          if (!key || tagMap.has(key)) continue;
          const dev = deviceMap.get(m.deviceId);
          tagMap.set(key, {
            projectId: pid,
            tagId: null,
            tagKey: key,
            displayName: String(m.name || key),
            dataType: String(m.type || 'number'),
            unit: m.unit ? String(m.unit) : null,
            accessMode: String(m.access || 'read'),
            enabled: m.enabled !== false,
            deviceId: String(m.deviceId || 'default-device'),
            deviceKey: String(m.deviceId || 'default-device'),
            deviceName: dev?.displayName || String(m.deviceId || 'default-device'),
            deviceType: dev?.deviceType || null,
            brand: dev?.brand || null,
            model: dev?.model || null,
            protocolCode: dev?.protocolCode || 'unknown',
            assetNodeId: null,
            assetPath: null,
            assetName: null,
            assetType: null,
            liveValue: null,
            liveQuality: 'DISCONNECTED',
            liveTimestampMs: null,
          });
        }
      } catch {
        // Ignore comm lookup errors.
      }
    }

    if (runtimeDb && typeof runtimeDb.listRegisteredTags === 'function') {
      try {
        const registered = runtimeDb.listRegisteredTags(pid);
        for (const r of registered) {
          const key = String(r.tagName || '').trim();
          if (!key) continue;
          const existing = tagMap.get(key);
          if (existing) {
            existing.tagId = Number(r.id);
          } else {
            const devId = String(r.deviceId || 'default-device');
            if (!deviceMap.has(devId)) {
              deviceMap.set(devId, {
                deviceId: devId,
                deviceKey: devId,
                displayName: String(r.deviceName || devId),
                deviceType: null,
                brand: null,
                model: null,
                protocolCode: String(r.protocol || 'unknown'),
                transportKind: 'registry',
                enabled: true,
                configStatus: 'registered',
                assetNodeId: null,
                assetPath: null,
                assetName: null,
                assetType: null,
              });
            }
            tagMap.set(key, {
              projectId: pid,
              tagId: Number(r.id),
              tagKey: key,
              displayName: key,
              dataType: String(r.dataType || 'number'),
              unit: r.unit ? String(r.unit) : null,
              accessMode: String(r.access || 'read'),
              enabled: true,
              deviceId: devId,
              deviceKey: devId,
              deviceName: String(r.deviceName || devId),
              deviceType: null,
              brand: null,
              model: null,
              protocolCode: String(r.protocol || 'unknown'),
              assetNodeId: null,
              assetPath: null,
              assetName: null,
              assetType: null,
              liveValue: null,
              liveQuality: 'DISCONNECTED',
              liveTimestampMs: null,
            });
          }
        }
      } catch {
        // Ignore registry errors.
      }
    }

    const knowledgeRows = askAiDb
      .prepare(
        `
        SELECT tag_key, engineering_notes, operational_context, updated_at_ms
        FROM ngx_mod_ask_ai_knowledge
        WHERE project_id = ?
        `,
      )
      .all(pid);
    const notesByKey = new Map(knowledgeRows.map((r) => [String(r.tag_key), r]));

    const tags = [...tagMap.values()]
      .sort((a, b) => a.deviceKey.localeCompare(b.deviceKey) || a.tagKey.localeCompare(b.tagKey))
      .map((t, idx) => {
        const k = notesByKey.get(t.tagKey);
        return {
          ...t,
          tagId: t.tagId ?? idx + 1,
          engineeringNotes: k ? String(k.engineering_notes || '') : '',
          operationalContext: k ? String(k.operational_context || '') : '',
          hasKnowledge: Boolean(k),
          updatedAtMs: k ? Number(k.updated_at_ms) : null,
        };
      });

    return { devices: [...deviceMap.values()], tags };
  }

  function resolveScopedTags(projectId, { tagKeys = null, allowedTagKeys = null, deviceIds = null } = {}) {
    const { tags } = buildRawCatalog(projectId);
    const effectiveKeys = intersectAllowedStrings(tagKeys, allowedTagKeys);
    const keySet = effectiveKeys ? new Set(effectiveKeys) : null;
    const devSet = Array.isArray(deviceIds) ? new Set(deviceIds) : null;
    return tags.filter((t) => {
      if (keySet && !keySet.has(t.tagKey)) return false;
      if (devSet && !devSet.has(t.deviceId)) return false;
      return true;
    });
  }

  function getMode() {
    return 'sqlite';
  }

  function getDbPath() {
    return resolvedAskAiDbPath;
  }

  async function getProjectMetaAsync(projectId) {
    const pid = String(projectId || '').trim();
    let meta = null;
    if (typeof getProjectMeta === 'function') {
      try {
        meta = await getProjectMeta(pid);
      } catch {
        meta = null;
      }
    }
    return {
      projectId: pid,
      slug: meta?.slug || pid,
      projectName: meta?.name || meta?.projectName || 'SCADA Project',
      timezone: meta?.timezone || meta?.reports?.timezone || 'UTC',
    };
  }

  async function listAssets() {
    return [];
  }

  /**
   * O(N) Set-based entitlement + RBAC intersection including fail-closed `actor.allowedTagIds`.
   * Checks both `'ask-ai'` and `'mod_ngx_ai'` feature keys while preserving the
   * `entitlements.getAllowedTagSet(pid, 'ask-ai')` contract.
   */
  async function getEntitledScope(projectId, actor = null) {
    const pid = String(projectId || '').trim();
    const { tags } = buildRawCatalog(pid);

    let scopedTags = tags;
    let isRestricted = false;
    if (entitlements && typeof entitlements.getAllowedTagSet === 'function') {
      const entSetAskAi = entitlements.getAllowedTagSet(pid, 'ask-ai');
      const entSetModNgxAi = entitlements.getAllowedTagSet(pid, 'mod_ngx_ai');
      if (entSetAskAi instanceof Set || entSetModNgxAi instanceof Set) {
        isRestricted = true;
        const allowedUnion = new Set();
        if (entSetAskAi instanceof Set) {
          for (const k of entSetAskAi) allowedUnion.add(k);
        }
        if (entSetModNgxAi instanceof Set) {
          for (const k of entSetModNgxAi) allowedUnion.add(k);
        }
        scopedTags = scopedTags.filter((t) => allowedUnion.has(t.tagKey));
      }
    }

    const rbacDeviceIds = intersectAllowedStrings(actor?.allowedDeviceIds, null);
    if (rbacDeviceIds !== null) {
      isRestricted = true;
      const devSet = new Set(rbacDeviceIds);
      scopedTags = scopedTags.filter((t) => devSet.has(t.deviceId));
    }

    const rbacTagIds = intersectAllowedTagIds(actor?.allowedTagIds, null);
    if (rbacTagIds !== null) {
      isRestricted = true;
      const idSet = new Set(rbacTagIds);
      scopedTags = scopedTags.filter((t) => idSet.has(t.tagId));
    }

    const rbacTagKeys = intersectAllowedStrings(actor?.allowedTagKeys, null);
    if (rbacTagKeys !== null) {
      isRestricted = true;
      const keySet = new Set(rbacTagKeys);
      scopedTags = scopedTags.filter((t) => keySet.has(t.tagKey));
    }

    const allowedTagKeys = scopedTags.map((t) => t.tagKey);
    const entitlementDigest = isRestricted
      ? crypto
          .createHash('sha256')
          .update([...allowedTagKeys].sort().join(','), 'utf8')
          .digest('hex')
          .slice(0, 16)
      : 'unrestricted';

    return {
      allowedTagIds: scopedTags.map((t) => t.tagId),
      allowedTagKeys,
      allowedDeviceIds: [...new Set(scopedTags.map((t) => t.deviceId))],
      totalEntitledTagCount: scopedTags.length,
      entitlementDigest,
    };
  }

  async function getProviderSettings(projectId, { includeDecryptedSecret = false } = {}) {
    const pid = String(projectId || '').trim();
    const row = askAiDb
      .prepare(`SELECT * FROM ngx_mod_ask_ai_settings WHERE project_id = ?`)
      .get(pid);
    if (!row) return null;
    if (includeDecryptedSecret === true) {
      const plaintext = secretPort.open(String(row.encrypted_secret));
      return mapSettingsRow(row, plaintext);
    }
    return mapSettingsRow(row);
  }

  async function saveProviderSettings(
    projectId,
    { provider, model, apiKey, updatedByUserId = null, updatedAtMs = Date.now() },
  ) {
    const pid = String(projectId || '').trim();
    if (apiKey === undefined) {
      const info = askAiDb
        .prepare(
          `
          UPDATE ngx_mod_ask_ai_settings
          SET model = ?,
              revision = revision + 1,
              test_ok = NULL,
              tested_at_ms = NULL,
              test_message = NULL,
              updated_by_user_id = ?,
              updated_at_ms = ?
          WHERE project_id = ? AND provider = ?
          `,
        )
        .run(model, updatedByUserId, Math.trunc(updatedAtMs), pid, provider);
      if (!info || Number(info.changes) === 0) {
        throw new AskAiError(
          'KEY_REQUIRED',
          'API key is required when creating initial settings or switching provider.',
          400,
        );
      }
      const updated = askAiDb
        .prepare(`SELECT * FROM ngx_mod_ask_ai_settings WHERE project_id = ?`)
        .get(pid);
      return mapSettingsRow(updated);
    }

    const encrypted = secretPort.seal(apiKey, 1);
    askAiDb
      .prepare(
        `
        INSERT INTO ngx_mod_ask_ai_settings (
          project_id, provider, model, encrypted_secret,
          encryption_key_version, encryption_alg, revision,
          test_ok, tested_at_ms, test_message, updated_by_user_id, updated_at_ms
        ) VALUES (?, ?, ?, ?, 1, 'aes-256-gcm', 1, NULL, NULL, NULL, ?, ?)
        ON CONFLICT(project_id) DO UPDATE SET
          provider = excluded.provider,
          model = excluded.model,
          encrypted_secret = excluded.encrypted_secret,
          encryption_key_version = excluded.encryption_key_version,
          encryption_alg = excluded.encryption_alg,
          revision = ngx_mod_ask_ai_settings.revision + 1,
          test_ok = NULL,
          tested_at_ms = NULL,
          test_message = NULL,
          updated_by_user_id = excluded.updated_by_user_id,
          updated_at_ms = excluded.updated_at_ms
        `,
      )
      .run(pid, provider, model, encrypted, updatedByUserId, Math.trunc(updatedAtMs));

    const saved = askAiDb
      .prepare(`SELECT * FROM ngx_mod_ask_ai_settings WHERE project_id = ?`)
      .get(pid);
    return mapSettingsRow(saved);
  }

  async function recordTestResult(
    projectId,
    { revision, expectedUpdatedAtMs = null, testOk, testMessage = null, testedAtMs = Date.now() },
  ) {
    const pid = String(projectId || '').trim();
    const params = [
      testOk ? 1 : 0,
      testMessage ? String(testMessage).slice(0, 500) : null,
      Math.trunc(testedAtMs),
      pid,
      Number(revision),
    ];
    let sql = `
      UPDATE ngx_mod_ask_ai_settings
      SET test_ok = ?, test_message = ?, tested_at_ms = ?
      WHERE project_id = ? AND revision = ?
    `;
    if (expectedUpdatedAtMs !== null && expectedUpdatedAtMs !== undefined) {
      sql += ` AND updated_at_ms = ?`;
      params.push(Math.trunc(Number(expectedUpdatedAtMs)));
    }
    const info = askAiDb.prepare(sql).run(...params);
    if (!info || Number(info.changes) === 0) return null;
    const row = askAiDb
      .prepare(`SELECT * FROM ngx_mod_ask_ai_settings WHERE project_id = ?`)
      .get(pid);
    return mapSettingsRow(row);
  }

  async function countOtherProjectSettings(projectId) {
    const pid = String(projectId || '').trim();
    const row = askAiDb
      .prepare(`SELECT COUNT(*) AS cnt FROM ngx_mod_ask_ai_settings WHERE project_id <> ?`)
      .get(pid);
    return Number(row?.cnt ?? 0);
  }

  async function listTagKnowledge(
    projectId,
    { allowedTagKeys = null, search = null, limit = 200, offset = 0 } = {},
  ) {
    const { tags } = buildRawCatalog(projectId);
    const keySet = Array.isArray(allowedTagKeys) ? new Set(allowedTagKeys) : null;
    let filtered = keySet ? tags.filter((t) => keySet.has(t.tagKey)) : tags;

    if (search && String(search).trim()) {
      const qParts = tokenizeSearch(search);
      filtered = filtered
        .map((item) => ({ item, score: scoreCatalogMatch(item, qParts) }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score || a.item.tagKey.localeCompare(b.item.tagKey))
        .map((x) => x.item);
    }

    const total = filtered.length;
    const safeOffset = Math.max(0, Number(offset) || 0);
    const safeLimit = Math.max(1, Math.min(Number(limit) || 200, 5000));
    return {
      items: filtered.slice(safeOffset, safeOffset + safeLimit),
      total,
    };
  }

  async function upsertTagKnowledge(
    projectId,
    { tagId = null, tagKey = null, engineeringNotes = '', operationalContext = '', updatedAtMs = Date.now() },
  ) {
    const pid = String(projectId || '').trim();
    const { tags } = buildRawCatalog(pid);
    const target =
      (tagKey && tags.find((t) => t.tagKey === tagKey)) ||
      (tagId && tags.find((t) => t.tagId === Number(tagId))) ||
      null;

    if (!target) {
      throw new AskAiError('TAG_NOT_FOUND', 'Tag not found in the active project catalog.', 404);
    }

    askAiDb
      .prepare(
        `
        INSERT INTO ngx_mod_ask_ai_knowledge (
          project_id, tag_key, engineering_notes, operational_context, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(project_id, tag_key) DO UPDATE SET
          engineering_notes = excluded.engineering_notes,
          operational_context = excluded.operational_context,
          updated_at_ms = excluded.updated_at_ms
        `,
      )
      .run(pid, target.tagKey, engineeringNotes, operationalContext, Math.trunc(updatedAtMs));

    return {
      projectId: pid,
      tagId: target.tagId,
      tagKey: target.tagKey,
      engineeringNotes,
      operationalContext,
      updatedAtMs: Math.trunc(updatedAtMs),
    };
  }

  async function searchProjectCatalog(
    projectId,
    { query = null, allowedTagKeys = null, deviceIds = null, limit = 500 } = {},
  ) {
    const { tags } = buildRawCatalog(projectId);
    const keySet = Array.isArray(allowedTagKeys) ? new Set(allowedTagKeys) : null;
    const entitled = keySet ? tags.filter((t) => keySet.has(t.tagKey)) : tags;
    const totalEntitled = entitled.length;

    let scoped = entitled;
    if (Array.isArray(deviceIds)) {
      const devSet = new Set(deviceIds);
      scoped = scoped.filter((t) => devSet.has(t.deviceId));
    }

    const safeLimit = Math.max(1, Math.min(Number(limit) || 500, 5000));
    if (!query || !String(query).trim()) {
      return {
        items: scoped.slice(0, safeLimit),
        totalMatched: scoped.length,
        totalEntitled,
      };
    }

    const qParts = tokenizeSearch(query);
    const ranked = scoped
      .map((item) => ({ item, rank: scoreCatalogMatch(item, qParts) }))
      .filter((x) => x.rank > 0)
      .sort((a, b) => b.rank - a.rank || a.item.tagKey.localeCompare(b.item.tagKey));

    return {
      items: ranked.slice(0, safeLimit).map((x) => ({ ...x.item, rank: x.rank })),
      totalMatched: ranked.length,
      totalEntitled,
    };
  }

  /**
   * Fetch latest tag readings from live `tagBus`, falling back to the latest stored
   * sample in `ngx_mod_historian_samples` (`source: 'historian_last_stored'`) for any
   * scoped tag absent from the live bus (or with null value & timestamp).
   */
  async function queryLatestValues(
    projectId,
    { tagKeys = null, allowedTagKeys = null, deviceIds = null, staleThresholdMs = 30_000, nowMs = Date.now() } = {},
  ) {
    const pid = String(projectId || '').trim();
    const scoped = resolveScopedTags(pid, { tagKeys, allowedTagKeys, deviceIds });
    const hasHistSamples = hasTelemetryTable('ngx_mod_historian_samples');
    const hasHistRollups = hasTelemetryTable('ngx_mod_historian_rollups_1m');
    const historianInstalled = hasHistSamples || hasHistRollups;

    const itemByKey = new Map();
    const missingForHistorian = [];
    let liveBusCount = 0;

    for (const t of scoped) {
      if (t.liveTimestampMs === null && t.liveValue === null) {
        missingForHistorian.push(t);
        continue;
      }
      const ts = t.liveTimestampMs;
      liveBusCount += 1;
      itemByKey.set(t.tagKey, {
        tagId: t.tagId,
        tagKey: t.tagKey,
        displayName: t.displayName,
        valueNum: toFiniteNumOrNull(t.liveValue),
        valueText: t.liveValue === null || t.liveValue === undefined ? null : String(t.liveValue),
        unit: t.unit,
        dataType: t.dataType,
        statusCode: qualityToStatusCode(t.liveQuality),
        quality: t.liveQuality,
        sourceTsMs: ts,
        ingestedTsMs: ts,
        isStale: t.liveQuality === 'STALE' || ts === null || nowMs - ts > staleThresholdMs,
        deviceId: t.deviceId,
        deviceKey: t.deviceKey,
        deviceName: t.deviceName,
        assetPath: null,
        assetName: null,
        source: 'live_bus',
      });
    }

    if (missingForHistorian.length > 0 && hasHistSamples && telemetryDb) {
      const missingByKey = new Map(missingForHistorian.map((t) => [t.tagKey, t]));
      const chunks = chunkArray(
        missingForHistorian.map((t) => t.tagKey),
        SQLITE_IN_CHUNK_SIZE,
      );

      for (const chunk of chunks) {
        const placeholders = chunk.map(() => '?').join(', ');
        const rows = telemetryDb
          .prepare(
            `
            SELECT s.tag_name, s.ts_ms, s.value_num, s.value_text, s.quality
            FROM (
              SELECT
                tag_name,
                ts_ms,
                value_num,
                value_text,
                quality,
                ROW_NUMBER() OVER (PARTITION BY tag_name ORDER BY ts_ms DESC, id DESC) AS rn
              FROM ngx_mod_historian_samples
              WHERE project_id = ?
                AND tag_name IN (${placeholders})
            ) s
            WHERE s.rn = 1
            `,
          )
          .all(pid, ...chunk);

        for (const r of rows) {
          const key = String(r.tag_name);
          const meta = missingByKey.get(key);
          if (!meta || itemByKey.has(key)) continue;
          const normQ = normalizeQualityLabel(r.quality);
          const ts =
            r.ts_ms !== null && r.ts_ms !== undefined && Number.isFinite(Number(r.ts_ms))
              ? Math.trunc(Number(r.ts_ms))
              : null;
          const valNum = toFiniteNumOrNull(r.value_num);
          const valText =
            r.value_text !== null && r.value_text !== undefined
              ? String(r.value_text)
              : valNum !== null
                ? String(valNum)
                : null;
          itemByKey.set(key, {
            tagId: meta.tagId,
            tagKey: meta.tagKey,
            displayName: meta.displayName,
            valueNum: valNum,
            valueText: valText,
            unit: meta.unit,
            dataType: meta.dataType,
            statusCode: qualityToStatusCode(normQ),
            quality: normQ,
            sourceTsMs: ts,
            ingestedTsMs: ts,
            isStale: normQ === 'STALE' || ts === null || nowMs - ts > staleThresholdMs,
            deviceId: meta.deviceId,
            deviceKey: meta.deviceKey,
            deviceName: meta.deviceName,
            assetPath: null,
            assetName: null,
            source: 'historian_last_stored',
          });
        }
      }
    }

    const items = [];
    for (const t of scoped) {
      const found = itemByKey.get(t.tagKey);
      if (found) items.push(found);
    }

    const liveBusAvailable = liveBusCount > 0;
    return {
      moduleInstalled: historianInstalled || liveBusAvailable || Boolean(tagBus),
      historianInstalled,
      liveBusAvailable,
      checkedAtMs: nowMs,
      staleThresholdMs,
      requestedTagCount: scoped.length,
      returnedCount: items.length,
      missingTagCount: Math.max(scoped.length - items.length, 0),
      items,
    };
  }

  function queryRawSamplesChunked(pid, chunks, startMs, endMs, metaByKey) {
    const out = [];
    for (const chunk of chunks) {
      const placeholders = chunk.map(() => '?').join(', ');
      const rows = telemetryDb
        .prepare(
          `
          SELECT
            s.tag_name AS tag_key,
            COUNT(*) AS total_samples,
            SUM(CASE WHEN UPPER(s.quality) = 'GOOD' THEN 1 ELSE 0 END) AS good_samples,
            SUM(CASE WHEN UPPER(s.quality) = 'UNCERTAIN' THEN 1 ELSE 0 END) AS uncertain_samples,
            SUM(CASE WHEN UPPER(s.quality) NOT IN ('GOOD', 'UNCERTAIN') THEN 1 ELSE 0 END) AS bad_samples,
            SUM(CASE WHEN UPPER(s.quality) = 'GOOD' AND s.value_num IS NOT NULL THEN 1 ELSE 0 END) AS valid_num_count,
            MIN(CASE WHEN UPPER(s.quality) = 'GOOD' THEN s.value_num END) AS min_val,
            MAX(CASE WHEN UPPER(s.quality) = 'GOOD' THEN s.value_num END) AS max_val,
            AVG(CASE WHEN UPPER(s.quality) = 'GOOD' THEN s.value_num END) AS avg_val,
            SUM(CASE WHEN UPPER(s.quality) = 'GOOD' THEN s.value_num END) AS sum_val,
            MIN(s.ts_ms) AS first_ts_ms,
            MAX(s.ts_ms) AS last_ts_ms,
            (
              SELECT s2.value_num
              FROM ngx_mod_historian_samples s2
              WHERE s2.project_id = ?
                AND s2.tag_name = s.tag_name
                AND s2.ts_ms >= ?
                AND s2.ts_ms <= ?
                AND UPPER(s2.quality) = 'GOOD'
                AND s2.value_num IS NOT NULL
              ORDER BY s2.ts_ms DESC, s2.id DESC
              LIMIT 1
            ) AS last_val
          FROM ngx_mod_historian_samples s
          WHERE s.project_id = ?
            AND s.tag_name IN (${placeholders})
            AND s.ts_ms >= ?
            AND s.ts_ms <= ?
          GROUP BY s.tag_name
          `,
        )
        .all(pid, startMs, endMs, pid, ...chunk, startMs, endMs);

      for (const r of rows) {
        const meta = metaByKey.get(String(r.tag_key));
        out.push({
          tagId: meta?.tagId ?? null,
          tagKey: String(r.tag_key),
          displayName: meta?.displayName || String(r.tag_key),
          unit: meta?.unit || null,
          deviceId: meta?.deviceId || null,
          deviceKey: meta?.deviceKey || null,
          deviceName: meta?.deviceName || null,
          totalSamples: Number(r.total_samples ?? 0),
          goodSamples: Number(r.good_samples ?? 0),
          uncertainSamples: Number(r.uncertain_samples ?? 0),
          badSamples: Number(r.bad_samples ?? 0),
          validNumCount: Number(r.valid_num_count ?? 0),
          minVal: toFiniteNumOrNull(r.min_val),
          maxVal: toFiniteNumOrNull(r.max_val),
          avgVal: toFiniteNumOrNull(r.avg_val),
          sumVal: toFiniteNumOrNull(r.sum_val),
          lastVal: toFiniteNumOrNull(r.last_val),
          firstTsMs: r.first_ts_ms ? Number(r.first_ts_ms) : null,
          lastTsMs: r.last_ts_ms ? Number(r.last_ts_ms) : null,
        });
      }
    }
    return out;
  }

  function queryRollupsChunked(pid, chunks, startMs, endMs, metaByKey) {
    const hasLastValCol = hasTelemetryColumn('ngx_mod_historian_rollups_1m', 'last_val');
    const out = [];
    for (const chunk of chunks) {
      const placeholders = chunk.map(() => '?').join(', ');
      const lastValSelect = hasLastValCol
        ? `(
            SELECT r2.last_val
            FROM ngx_mod_historian_rollups_1m r2
            WHERE r2.project_id = ?
              AND r2.tag_name = r.tag_name
              AND r2.bucket_ms >= ?
              AND r2.bucket_ms <= ?
              AND r2.last_val IS NOT NULL
            ORDER BY r2.bucket_ms DESC
            LIMIT 1
          ) AS last_val`
        : `NULL AS last_val`;

      const sql = `
        SELECT
          r.tag_name AS tag_key,
          SUM(r.sample_count) AS total_samples,
          SUM(MAX(r.sample_count - r.bad_count, 0)) AS good_samples,
          0 AS uncertain_samples,
          SUM(r.bad_count) AS bad_samples,
          SUM(CASE WHEN r.avg_val IS NOT NULL THEN MAX(r.sample_count - r.bad_count, 0) ELSE 0 END) AS valid_num_count,
          MIN(r.min_val) AS min_val,
          MAX(r.max_val) AS max_val,
          SUM(r.sum_val) AS sum_val,
          MIN(r.bucket_ms) AS first_ts_ms,
          MAX(r.bucket_ms) AS last_ts_ms,
          ${lastValSelect}
        FROM ngx_mod_historian_rollups_1m r
        WHERE r.project_id = ?
          AND r.tag_name IN (${placeholders})
          AND r.bucket_ms >= ?
          AND r.bucket_ms <= ?
        GROUP BY r.tag_name
      `;
      const params = hasLastValCol
        ? [pid, startMs, endMs, pid, ...chunk, startMs, endMs]
        : [pid, ...chunk, startMs, endMs];
      const rows = telemetryDb.prepare(sql).all(...params);

      for (const r of rows) {
        const meta = metaByKey.get(String(r.tag_key));
        const validCnt = Number(r.valid_num_count ?? 0);
        const sumV = toFiniteNumOrNull(r.sum_val);
        out.push({
          tagId: meta?.tagId ?? null,
          tagKey: String(r.tag_key),
          displayName: meta?.displayName || String(r.tag_key),
          unit: meta?.unit || null,
          deviceId: meta?.deviceId || null,
          deviceKey: meta?.deviceKey || null,
          deviceName: meta?.deviceName || null,
          totalSamples: Number(r.total_samples ?? 0),
          goodSamples: Number(r.good_samples ?? 0),
          uncertainSamples: 0,
          badSamples: Number(r.bad_samples ?? 0),
          validNumCount: validCnt,
          minVal: toFiniteNumOrNull(r.min_val),
          maxVal: toFiniteNumOrNull(r.max_val),
          avgVal: validCnt > 0 && sumV !== null ? sumV / validCnt : null,
          sumVal: sumV,
          lastVal: toFiniteNumOrNull(r.last_val),
          firstTsMs: r.first_ts_ms ? Number(r.first_ts_ms) : null,
          lastTsMs: r.last_ts_ms ? Number(r.last_ts_ms) : null,
        });
      }
    }
    return out;
  }

  /**
   * Queries SQLite Historian tables (`ngx_mod_historian_samples` and `ngx_mod_historian_rollups_1m`),
   * chunking IN (...) lists to <= 400, falling back to 1-minute rollups when raw samples have
   * 0 matching rows in the window, computing actual `lastVal` when `last_val` exists, and
   * enforcing unit-safe mixed-unit protection.
   */
  async function queryHistorySummary(
    projectId,
    {
      tagKeys = null,
      allowedTagKeys = null,
      deviceIds = null,
      fromMs,
      toMs,
      groupBy = 'tag',
      orderBy = null,
      limit = 100,
    } = {},
  ) {
    const pid = String(projectId || '').trim();
    const scopedTags = resolveScopedTags(pid, { tagKeys, allowedTagKeys, deviceIds });
    const hasSamples = hasTelemetryTable('ngx_mod_historian_samples');
    const hasRollups = hasTelemetryTable('ngx_mod_historian_rollups_1m');

    if (!hasSamples && !hasRollups) {
      return {
        moduleInstalled: false,
        moduleKey: 'historian',
        reason: 'SQLite Historian module is not active in this runtime.',
        projectId: pid,
        fromMs,
        toMs,
        groupBy,
        resolution: null,
        sourceTable: null,
        requestedTagCount: scopedTags.length,
        totalEvaluatedTags: 0,
        badTagCount: 0,
        uncertainTagCount: 0,
        totalGroups: 0,
        items: [],
        qualityGaps: [],
      };
    }

    if (scopedTags.length === 0) {
      return {
        moduleInstalled: true,
        projectId: pid,
        fromMs,
        toMs,
        groupBy,
        resolution: hasSamples ? 'raw' : '1m',
        sourceTable: hasSamples ? 'ngx_mod_historian_samples' : 'ngx_mod_historian_rollups_1m',
        requestedTagCount: 0,
        totalEvaluatedTags: 0,
        badTagCount: 0,
        uncertainTagCount: 0,
        totalGroups: 0,
        items: [],
        qualityGaps: [],
      };
    }

    const metaByKey = new Map(scopedTags.map((t) => [t.tagKey, t]));
    const keys = scopedTags.map((t) => t.tagKey);
    const chunks = chunkArray(keys, SQLITE_IN_CHUNK_SIZE);
    const startMs = Math.trunc(Number(fromMs));
    const endMs = Math.trunc(Number(toMs));

    let perTag = [];
    let sourceTable = hasSamples ? 'ngx_mod_historian_samples' : 'ngx_mod_historian_rollups_1m';
    let resolution = hasSamples ? 'raw' : '1m';

    if (hasSamples) {
      perTag = queryRawSamplesChunked(pid, chunks, startMs, endMs, metaByKey);
      if (perTag.length === 0 && hasRollups) {
        const rollupRows = queryRollupsChunked(pid, chunks, startMs, endMs, metaByKey);
        if (rollupRows.length > 0) {
          perTag = rollupRows;
          sourceTable = 'ngx_mod_historian_rollups_1m';
          resolution = '1m';
        }
      }
    } else if (hasRollups) {
      perTag = queryRollupsChunked(pid, chunks, startMs, endMs, metaByKey);
      sourceTable = 'ngx_mod_historian_rollups_1m';
      resolution = '1m';
    }

    const totalEvaluatedTags = perTag.length;
    const badTagCount = perTag.filter((t) => t.badSamples > 0).length;
    const uncertainTagCount = perTag.filter((t) => t.uncertainSamples > 0).length;

    const resolvedGroupBy = ['tag', 'device', 'asset', 'project'].includes(String(groupBy).toLowerCase())
      ? String(groupBy).toLowerCase()
      : 'tag';

    const groupedMap = new Map();
    for (const pt of perTag) {
      let gKey;
      let gLabel;
      if (resolvedGroupBy === 'tag') {
        gKey = pt.tagKey;
        gLabel = pt.displayName;
      } else if (resolvedGroupBy === 'device') {
        gKey = pt.deviceKey || 'default-device';
        gLabel = pt.deviceName || gKey;
      } else if (resolvedGroupBy === 'asset') {
        gKey = 'unassigned';
        gLabel = 'Unassigned';
      } else {
        gKey = 'project';
        gLabel = 'Project Total';
      }

      let g = groupedMap.get(gKey);
      if (!g) {
        g = {
          groupKey: gKey,
          groupLabel: gLabel,
          tagId: resolvedGroupBy === 'tag' ? pt.tagId : null,
          tagKey: resolvedGroupBy === 'tag' ? pt.tagKey : null,
          deviceId: resolvedGroupBy === 'tag' || resolvedGroupBy === 'device' ? pt.deviceId : null,
          deviceKey: resolvedGroupBy === 'tag' || resolvedGroupBy === 'device' ? pt.deviceKey : null,
          deviceName: resolvedGroupBy === 'tag' || resolvedGroupBy === 'device' ? pt.deviceName : null,
          assetNodeId: null,
          assetPath: null,
          assetName: null,
          unitsSet: new Set(),
          hasUnitless: false,
          tagCount: 0,
          validTagCount: 0,
          totalSamples: 0,
          goodSamples: 0,
          uncertainSamples: 0,
          badSamples: 0,
          validNumCount: 0,
          minVal: null,
          maxVal: null,
          sumVal: null,
          sumOfTagAvg: null,
          sumOfTagLast: null,
          lastVal: resolvedGroupBy === 'tag' ? pt.lastVal : null,
          firstTsMs: null,
          lastTsMs: null,
        };
        groupedMap.set(gKey, g);
      }

      if (pt.unit && pt.unit.trim()) g.unitsSet.add(pt.unit.trim());
      else g.hasUnitless = true;

      g.tagCount += 1;
      if (pt.validNumCount > 0) g.validTagCount += 1;
      g.totalSamples += pt.totalSamples;
      g.goodSamples += pt.goodSamples;
      g.uncertainSamples += pt.uncertainSamples;
      g.badSamples += pt.badSamples;
      g.validNumCount += pt.validNumCount;

      if (pt.minVal !== null) g.minVal = g.minVal === null ? pt.minVal : Math.min(g.minVal, pt.minVal);
      if (pt.maxVal !== null) g.maxVal = g.maxVal === null ? pt.maxVal : Math.max(g.maxVal, pt.maxVal);
      if (pt.sumVal !== null) g.sumVal = (g.sumVal ?? 0) + pt.sumVal;
      if (pt.avgVal !== null) g.sumOfTagAvg = (g.sumOfTagAvg ?? 0) + pt.avgVal;
      if (pt.lastVal !== null) g.sumOfTagLast = (g.sumOfTagLast ?? 0) + pt.lastVal;
      if (pt.firstTsMs !== null) g.firstTsMs = g.firstTsMs === null ? pt.firstTsMs : Math.min(g.firstTsMs, pt.firstTsMs);
      if (pt.lastTsMs !== null) g.lastTsMs = g.lastTsMs === null ? pt.lastTsMs : Math.max(g.lastTsMs, pt.lastTsMs);
    }

    const allGroups = [...groupedMap.values()].map((g) => {
      const unitsPresent = [...g.unitsSet].sort();
      const hasMixedUnits =
        resolvedGroupBy !== 'tag' &&
        (unitsPresent.length > 1 || (unitsPresent.length === 1 && g.hasUnitless));
      const unit = !hasMixedUnits && unitsPresent.length === 1 ? unitsPresent[0] : null;
      const avgVal =
        !hasMixedUnits && g.validNumCount > 0 && g.sumVal !== null
          ? g.sumVal / g.validNumCount
          : null;
      return {
        groupKey: g.groupKey,
        groupLabel: g.groupLabel,
        tagId: g.tagId,
        tagKey: g.tagKey,
        unit,
        hasMixedUnits,
        unitsPresent,
        deviceId: g.deviceId,
        deviceKey: g.deviceKey,
        deviceName: g.deviceName,
        assetNodeId: g.assetNodeId,
        assetPath: g.assetPath,
        assetName: g.assetName,
        tagCount: g.tagCount,
        validTagCount: g.validTagCount,
        totalSamples: g.totalSamples,
        goodSamples: g.goodSamples,
        uncertainSamples: g.uncertainSamples,
        badSamples: g.badSamples,
        minVal: hasMixedUnits ? null : g.minVal,
        maxVal: hasMixedUnits ? null : g.maxVal,
        avgVal,
        sumVal: hasMixedUnits ? null : g.sumVal,
        sumOfTagAvg: hasMixedUnits ? null : g.sumOfTagAvg,
        sumOfTagLast: hasMixedUnits ? null : g.sumOfTagLast,
        lastVal: hasMixedUnits ? null : g.lastVal,
        firstTsMs: g.firstTsMs,
        lastTsMs: g.lastTsMs,
      };
    });

    const sorted = sortHistoryGroups(allGroups, orderBy);
    const parsedLimit = Math.max(1, Math.min(Number(limit) || 100, 5000));

    return {
      moduleInstalled: true,
      projectId: pid,
      fromMs: startMs,
      toMs: endMs,
      groupBy: resolvedGroupBy,
      resolution,
      sourceTable,
      requestedTagCount: scopedTags.length,
      totalEvaluatedTags,
      badTagCount,
      uncertainTagCount,
      totalGroups: sorted.length,
      items: sorted.slice(0, parsedLimit),
      qualityGaps: [],
    };
  }

  /**
   * Real SQLite Alarms query reading `ngx_mod_alarm_events` from `runtimeDb`.
   */
  async function queryAlarmsSummary(
    projectId,
    {
      tagKeys = null,
      allowedTagKeys = null,
      deviceIds = null,
      fromMs = null,
      toMs = null,
      activeOnly = false,
      priority = null,
      limit = 100,
      nowMs = Date.now(),
    } = {},
  ) {
    const pid = String(projectId || '').trim();
    const scopedTags = resolveScopedTags(pid, { tagKeys, allowedTagKeys, deviceIds });
    const emptyActiveSummary = {
      totalActive: 0,
      standingActiveCount: 0,
      unackRtnCount: 0,
      unackedCount: 0,
      chatteringCount: 0,
      suppressedCount: 0,
      shelvedCount: 0,
      byState: { UNACK_ACTIVE: 0, ACK_ACTIVE: 0, UNACK_RTN: 0, NORMAL: 0 },
      byPriority: { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 },
      bySuppressionState: { NONE: 0, SHELVED: 0, SUPPRESSED_BY_DESIGN: 0, OUT_OF_SERVICE: 0 },
    };
    const emptyEventSummary = {
      totalEvents: 0,
      unackedEvents: 0,
      unclearedEvents: 0,
      byPriority: { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 },
    };

    if (!hasTelemetryTable('ngx_mod_alarm_events')) {
      return {
        moduleInstalled: false,
        moduleKey: 'alarms',
        reason: 'SQLite Alarms module is not active in this runtime.',
        projectId: pid,
        fromMs,
        toMs,
        activeOnly: Boolean(activeOnly),
        priority: priority || null,
        requestedTagCount: scopedTags.length,
        activeSummary: emptyActiveSummary,
        activeAlarms: [],
        eventSummary: emptyEventSummary,
        events: [],
      };
    }

    if (scopedTags.length === 0) {
      return {
        moduleInstalled: true,
        projectId: pid,
        fromMs,
        toMs,
        activeOnly: Boolean(activeOnly),
        priority: priority || null,
        requestedTagCount: 0,
        activeSummary: emptyActiveSummary,
        activeAlarms: [],
        eventSummary: emptyEventSummary,
        events: [],
      };
    }

    const metaByKey = new Map(scopedTags.map((t) => [t.tagKey, t]));
    const keys = scopedTags.map((t) => t.tagKey);
    const chunks = chunkArray(keys, SQLITE_IN_CHUNK_SIZE);
    const resolvedPrio = priority ? String(priority).trim().toUpperCase() : null;
    const parsedLimit = Math.max(1, Math.min(Number(limit) || 100, 5000));

    const activeAlarmsAll = [];
    const eventsAll = [];

    for (const chunk of chunks) {
      const placeholders = chunk.map(() => '?').join(', ');

      const activeRows = telemetryDb
        .prepare(
          `
          SELECT *
          FROM ngx_mod_alarm_events
          WHERE project_id = ?
            AND tag_name IN (${placeholders})
            AND UPPER(state) IN ('UNACK', 'ACK', 'SHELVED', 'RTN_UNACK', 'UNACK_ACTIVE', 'ACK_ACTIVE', 'UNACK_RTN')
          ORDER BY raised_at_ms DESC
          `,
        )
        .all(pid, ...chunk);

      for (const r of activeRows) {
        const prio = normalizeAlarmPriority(r.severity);
        if (resolvedPrio && prio !== resolvedPrio) continue;
        const rawState = String(r.state || '').toUpperCase();
        const normState = normalizeAlarmState(rawState);
        const shelvedUntilMs =
          r.shelved_until_ms !== null && r.shelved_until_ms !== undefined ? Number(r.shelved_until_ms) : null;
        const isShelved =
          rawState === 'SHELVED' && (shelvedUntilMs === null || shelvedUntilMs > nowMs);
        const meta = metaByKey.get(String(r.tag_name));

        activeAlarmsAll.push({
          ruleId: String(r.rule_id),
          activeEventId: String(r.id),
          tagId: meta?.tagId ?? null,
          tagKey: String(r.tag_name),
          deviceId: meta?.deviceId || null,
          deviceKey: meta?.deviceKey || null,
          deviceName: String(r.device_name || meta?.deviceName || ''),
          assetPath: null,
          ruleName: String(r.rule_name),
          priority: prio,
          state: normState,
          suppressionState: isShelved ? 'SHELVED' : 'NONE',
          isChattering: false,
          chatterCount: 0,
          shelvedUntilMs,
          triggerValue: r.trigger_value !== null && r.trigger_value !== undefined ? String(r.trigger_value) : null,
          raisedAtMs: Number(r.raised_at_ms),
          ackedAtMs: r.ack_at_ms !== null && r.ack_at_ms !== undefined ? Number(r.ack_at_ms) : null,
          updatedAtMs: Number(r.raised_at_ms),
        });
      }

      if (!activeOnly) {
        const evtParams = [pid, ...chunk];
        const evtWhere = [`project_id = ?`, `tag_name IN (${placeholders})`];
        if (fromMs !== null && fromMs !== undefined) {
          evtWhere.push(`raised_at_ms >= ?`);
          evtParams.push(Math.trunc(Number(fromMs)));
        }
        if (toMs !== null && toMs !== undefined) {
          evtWhere.push(`raised_at_ms <= ?`);
          evtParams.push(Math.trunc(Number(toMs)));
        }
        const evtRows = telemetryDb
          .prepare(
            `
            SELECT *
            FROM ngx_mod_alarm_events
            WHERE ${evtWhere.join(' AND ')}
            ORDER BY raised_at_ms DESC
            `,
          )
          .all(...evtParams);

        for (const r of evtRows) {
          const prio = normalizeAlarmPriority(r.severity);
          if (resolvedPrio && prio !== resolvedPrio) continue;
          const meta = metaByKey.get(String(r.tag_name));
          eventsAll.push({
            id: String(r.id),
            ruleId: String(r.rule_id),
            tagId: meta?.tagId ?? null,
            tagKey: String(r.tag_name),
            deviceId: meta?.deviceId || null,
            deviceKey: meta?.deviceKey || null,
            deviceName: String(r.device_name || meta?.deviceName || ''),
            assetPath: null,
            ruleName: String(r.rule_name),
            priority: prio,
            triggerValue: r.trigger_value !== null && r.trigger_value !== undefined ? String(r.trigger_value) : null,
            raisedAtMs: Number(r.raised_at_ms),
            clearedAtMs: r.cleared_at_ms !== null && r.cleared_at_ms !== undefined ? Number(r.cleared_at_ms) : null,
            ackedAtMs: r.ack_at_ms !== null && r.ack_at_ms !== undefined ? Number(r.ack_at_ms) : null,
            ackNote: r.ack_comment ? String(r.ack_comment) : null,
            source: 'sqlite_alarms',
          });
        }
      }
    }

    const activeSummary = structuredClone(emptyActiveSummary);
    for (const a of activeAlarmsAll) {
      if (a.state === 'UNACK_ACTIVE' || a.state === 'ACK_ACTIVE' || a.state === 'UNACK_RTN') {
        activeSummary.totalActive += 1;
      }
      if (a.state === 'UNACK_ACTIVE' || a.state === 'ACK_ACTIVE') {
        activeSummary.standingActiveCount += 1;
      }
      if (a.state === 'UNACK_RTN') activeSummary.unackRtnCount += 1;
      if (a.state === 'UNACK_ACTIVE' || a.state === 'UNACK_RTN') activeSummary.unackedCount += 1;
      if (a.suppressionState === 'SHELVED') {
        activeSummary.shelvedCount += 1;
        activeSummary.suppressedCount += 1;
        activeSummary.bySuppressionState.SHELVED += 1;
      } else {
        activeSummary.bySuppressionState.NONE += 1;
      }
      if (activeSummary.byState[a.state] !== undefined) activeSummary.byState[a.state] += 1;
      if (activeSummary.byPriority[a.priority] !== undefined) activeSummary.byPriority[a.priority] += 1;
    }

    const eventSummary = structuredClone(emptyEventSummary);
    for (const e of eventsAll) {
      eventSummary.totalEvents += 1;
      if (e.ackedAtMs === null) eventSummary.unackedEvents += 1;
      if (e.clearedAtMs === null) eventSummary.unclearedEvents += 1;
      if (eventSummary.byPriority[e.priority] !== undefined) eventSummary.byPriority[e.priority] += 1;
    }

    activeAlarmsAll.sort((a, b) => b.raisedAtMs - a.raisedAtMs);
    eventsAll.sort((a, b) => b.raisedAtMs - a.raisedAtMs);

    return {
      moduleInstalled: true,
      projectId: pid,
      fromMs,
      toMs,
      activeOnly: Boolean(activeOnly),
      priority: resolvedPrio,
      requestedTagCount: scopedTags.length,
      activeSummary,
      activeAlarms: activeAlarmsAll.slice(0, parsedLimit),
      eventSummary,
      events: eventsAll.slice(0, parsedLimit),
    };
  }

  async function queryDevicesInventory(projectId, { allowedTagKeys = null } = {}) {
    const { devices, tags } = buildRawCatalog(projectId);
    const keySet = Array.isArray(allowedTagKeys) ? new Set(allowedTagKeys) : null;
    const entitledTags = keySet ? tags.filter((t) => keySet.has(t.tagKey)) : tags;

    const countsByDevice = new Map();
    for (const t of entitledTags) {
      countsByDevice.set(t.deviceId, (countsByDevice.get(t.deviceId) || 0) + 1);
    }

    const items = devices
      .map((d) => ({
        ...d,
        entitledTagCount: countsByDevice.get(d.deviceId) || 0,
      }))
      .filter((d) => (keySet ? d.entitledTagCount > 0 : true));

    return {
      projectId,
      totalDevices: items.length,
      totalEntitledTags: entitledTags.length,
      items,
    };
  }

  async function createConversation(projectId, { ownerUserId = null, title, createdAtMs = Date.now() }) {
    const id = crypto.randomUUID();
    const pid = String(projectId || '').trim();
    askAiDb
      .prepare(
        `
        INSERT INTO ngx_mod_ask_ai_conversations (id, project_id, owner_user_id, title, created_at_ms)
        VALUES (?, ?, ?, ?, ?)
        `,
      )
      .run(id, pid, ownerUserId, String(title || 'Ask AI').slice(0, 180), Math.trunc(createdAtMs));
    return {
      id,
      projectId: pid,
      ownerUserId,
      title: String(title || 'Ask AI').slice(0, 180),
      createdAtMs: Math.trunc(createdAtMs),
    };
  }

  async function getConversation(projectId, conversationId, opts = {}) {
    const pid = String(projectId || '').trim();
    const params = [pid, String(conversationId)];
    let sql = `SELECT * FROM ngx_mod_ask_ai_conversations WHERE project_id = ? AND id = ?`;
    // Distinguish ownerUserId === null (strictly NULL only) vs undefined (unfiltered)
    if (opts && Object.prototype.hasOwnProperty.call(opts, 'ownerUserId') && opts.ownerUserId !== undefined) {
      if (opts.ownerUserId === null) {
        sql += ` AND owner_user_id IS NULL`;
      } else {
        sql += ` AND owner_user_id = ?`;
        params.push(String(opts.ownerUserId));
      }
    }
    const row = askAiDb.prepare(sql).get(...params);
    if (!row) return null;
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      ownerUserId: row.owner_user_id ? String(row.owner_user_id) : null,
      title: String(row.title),
      createdAtMs: Number(row.created_at_ms),
    };
  }

  async function listConversations(projectId, opts = {}) {
    const pid = String(projectId || '').trim();
    const params = [pid];
    let sql = `SELECT * FROM ngx_mod_ask_ai_conversations WHERE project_id = ?`;
    if (opts && Object.prototype.hasOwnProperty.call(opts, 'ownerUserId') && opts.ownerUserId !== undefined) {
      if (opts.ownerUserId === null) {
        sql += ` AND owner_user_id IS NULL`;
      } else {
        sql += ` AND owner_user_id = ?`;
        params.push(String(opts.ownerUserId));
      }
    }
    const limit = Math.max(1, Math.min(Number(opts?.limit) || 100, 1000));
    sql += ` ORDER BY created_at_ms DESC, id DESC LIMIT ?`;
    params.push(limit);
    return askAiDb
      .prepare(sql)
      .all(...params)
      .map((row) => ({
        id: String(row.id),
        projectId: String(row.project_id),
        ownerUserId: row.owner_user_id ? String(row.owner_user_id) : null,
        title: String(row.title),
        createdAtMs: Number(row.created_at_ms),
      }));
  }

  async function appendMessage(projectId, input = {}) {
    const ownerOpts = Object.prototype.hasOwnProperty.call(input, 'ownerUserId')
      ? { ownerUserId: input.ownerUserId }
      : {};
    const conv = await getConversation(projectId, input.conversationId, ownerOpts);
    if (!conv) {
      throw new AskAiError('CONVERSATION_NOT_FOUND', 'Conversation not found in project scope.', 404);
    }

    const res = askAiDb
      .prepare(
        `
        INSERT INTO ngx_mod_ask_ai_messages (
          conversation_id, executed_by_user_id, role, content,
          evidence_json, allowed_scope_json, model_used,
          prompt_tokens, completion_tokens, latency_ms, created_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
      )
      .run(
        conv.id,
        input.executedByUserId || null,
        String(input.role),
        String(input.content),
        JSON.stringify(input.evidenceJson ?? []),
        JSON.stringify(input.allowedScopeJson ?? {}),
        input.modelUsed || null,
        input.promptTokens ?? null,
        input.completionTokens ?? null,
        input.latencyMs ?? null,
        Math.trunc(input.createdAtMs ?? Date.now()),
      );

    return {
      id: Number(res.lastInsertRowid),
      conversationId: conv.id,
      executedByUserId: input.executedByUserId || null,
      role: String(input.role),
      content: String(input.content),
      evidenceJson: input.evidenceJson ?? [],
      allowedScopeJson: input.allowedScopeJson ?? {},
      modelUsed: input.modelUsed || null,
      promptTokens: input.promptTokens ?? null,
      completionTokens: input.completionTokens ?? null,
      latencyMs: input.latencyMs ?? null,
      createdAtMs: Math.trunc(input.createdAtMs ?? Date.now()),
    };
  }

  async function listMessages(projectId, conversationId, opts = {}) {
    const ownerOpts =
      opts && Object.prototype.hasOwnProperty.call(opts, 'ownerUserId')
        ? { ownerUserId: opts.ownerUserId }
        : {};
    const conv = await getConversation(projectId, conversationId, ownerOpts);
    if (!conv) return [];
    const limit = Math.max(1, Math.min(Number(opts?.limit) || 200, 1000));
    const rows = askAiDb
      .prepare(
        `
        SELECT * FROM ngx_mod_ask_ai_messages
        WHERE conversation_id = ?
        ORDER BY id ASC
        LIMIT ?
        `,
      )
      .all(conv.id, limit);

    return rows.map((row) => ({
      id: Number(row.id),
      conversationId: String(row.conversation_id),
      executedByUserId: row.executed_by_user_id ? String(row.executed_by_user_id) : null,
      role: String(row.role),
      content: String(row.content),
      evidenceJson: safeParseJson(row.evidence_json, []),
      allowedScopeJson: safeParseJson(row.allowed_scope_json, {}),
      modelUsed: row.model_used ? String(row.model_used) : null,
      promptTokens: row.prompt_tokens === null || row.prompt_tokens === undefined ? null : Number(row.prompt_tokens),
      completionTokens:
        row.completion_tokens === null || row.completion_tokens === undefined ? null : Number(row.completion_tokens),
      latencyMs: row.latency_ms === null || row.latency_ms === undefined ? null : Number(row.latency_ms),
      createdAtMs: Number(row.created_at_ms),
    }));
  }

  /**
   * Handover cleanup:
   * - Cleans Ask AI own tables inside an `ask-ai.sqlite` transaction.
   * - Cleans Historian/Alarm tables inside `runtimeDb.runInTx(...)` (if `runtimeDb` exists).
   */
  async function cleanRuntimeData(projectId, { mode = 'telemetry', keepNotes } = {}) {
    const pid = String(projectId || '').trim();
    const shouldClearNotes = keepNotes !== undefined ? !keepNotes : mode === 'factory';

    const cleared = {
      messages: 0,
      conversations: 0,
      tagKnowledge: 0,
      settings: 0,
      histSamples: 0,
      histRollups1m: 0,
      alarmEvents: 0,
    };

    runInAskAiTx(() => {
      const mRes = askAiDb
        .prepare(
          `
          DELETE FROM ngx_mod_ask_ai_messages
          WHERE conversation_id IN (
            SELECT id FROM ngx_mod_ask_ai_conversations WHERE project_id = ?
          )
          `,
        )
        .run(pid);
      cleared.messages = Number(mRes.changes || 0);

      const cRes = askAiDb
        .prepare(`DELETE FROM ngx_mod_ask_ai_conversations WHERE project_id = ?`)
        .run(pid);
      cleared.conversations = Number(cRes.changes || 0);

      if (shouldClearNotes) {
        const kRes = askAiDb
          .prepare(`DELETE FROM ngx_mod_ask_ai_knowledge WHERE project_id = ?`)
          .run(pid);
        cleared.tagKnowledge = Number(kRes.changes || 0);
      }

      if (mode === 'factory') {
        const sRes = askAiDb
          .prepare(`DELETE FROM ngx_mod_ask_ai_settings WHERE project_id = ?`)
          .run(pid);
        cleared.settings = Number(sRes.changes || 0);
      }
    });

    if (telemetryDb) {
      const cleanTelemetry = () => {
        if (hasTelemetryTable('ngx_mod_historian_samples')) {
          const hs = telemetryDb
            .prepare(`DELETE FROM ngx_mod_historian_samples WHERE project_id = ?`)
            .run(pid);
          cleared.histSamples = Number(hs.changes || 0);
        }
        if (hasTelemetryTable('ngx_mod_historian_rollups_1m')) {
          const hr = telemetryDb
            .prepare(`DELETE FROM ngx_mod_historian_rollups_1m WHERE project_id = ?`)
            .run(pid);
          cleared.histRollups1m = Number(hr.changes || 0);
        }
        if (hasTelemetryTable('ngx_mod_alarm_events')) {
          const ae = telemetryDb
            .prepare(`DELETE FROM ngx_mod_alarm_events WHERE project_id = ?`)
            .run(pid);
          cleared.alarmEvents = Number(ae.changes || 0);
        }
      };

      if (typeof runtimeDb?.runInTx === 'function') {
        runtimeDb.runInTx(cleanTelemetry);
      } else {
        cleanTelemetry();
      }
    }

    return { mode, cleared };
  }

  async function close() {
    if (closed) return;
    closed = true;
    if (ownsAskAiDb && typeof askAiDb?.close === 'function') {
      askAiDb.close();
    }
  }

  return {
    getMode,
    getDbPath,
    getProjectMeta: getProjectMetaAsync,
    listAssets,
    getEntitledScope,
    getProviderSettings,
    saveProviderSettings,
    recordTestResult,
    countOtherProjectSettings,
    listTagKnowledge,
    upsertTagKnowledge,
    searchProjectCatalog,
    queryLatestValues,
    queryHistorySummary,
    queryAlarmsSummary,
    queryDevicesInventory,
    createConversation,
    getConversation,
    listConversations,
    appendMessage,
    listMessages,
    cleanRuntimeData,
    close,
  };
}
