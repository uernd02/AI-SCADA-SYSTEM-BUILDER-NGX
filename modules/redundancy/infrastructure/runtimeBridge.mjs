// Runtime Bridge Infrastructure Adapter for N-Node Redundancy.
// Implements StateReplicationPort, DeviceOwnershipHookPort, AuditPort, and local health signal collection
// via dependency-injected MERGE runtime objects (ZERO direct imports of sibling modules!).
// Safely replicates: live tagBus frames, ISA-18.2 alarm active states/acks/shelves/rules, active RBAC
// session token hashes (IEC 62443: NEVER password hashes, salts, API keys, or secrets!),
// ngx_tag_registry metadata, bounded historian samples (with cross-DB tag_id remapping by tag_name),
// and recipe templates/parameters/recipes/values (with updated_at monotonicity guard).

import fs from 'node:fs/promises';
import { monitorEventLoopDelay } from 'node:perf_hooks';

const MAX_AUDIT_RING_SIZE = 500;
const MAX_ALARM_SNAPSHOT_ROWS = 500;
const MAX_SESSION_SNAPSHOT_ROWS = 1000;
const MAX_TAG_REGISTRY_SNAPSHOT_ROWS = 1000;
const MAX_HISTORIAN_SNAPSHOT_ROWS = 500;
const MAX_HISTORIAN_DELTA_ROWS = 500;
const MAX_RECIPE_TEMPLATE_ROWS = 100;
const MAX_RECIPE_PARAM_ROWS = 500;
const MAX_RECIPE_ROWS = 200;
const MAX_RECIPE_VALUE_ROWS = 1000;
// Keep serialized snapshot JSON strictly below MAX_PEER_BODY_BYTES (1 MB) with envelope headroom.
const MAX_SNAPSHOT_TARGET_BYTES = 768 * 1024;

// Hardcoded column allowlists (IEC 62443 defense-in-depth: NEVER use SELECT * and NEVER query credentials/secrets).
const TAG_REGISTRY_COLS = Object.freeze([
  'id',
  'project_id',
  'tag_name',
  'device_id',
  'device_name',
  'protocol',
  'data_type',
  'unit',
  'access',
]);

const RECIPE_TEMPLATE_COLS = Object.freeze([
  'id',
  'project_id',
  'name',
  'description',
  'equipment_area',
  'block_on_critical_alarms',
  'require_approved',
  'stop_on_error',
  'verify_readback',
  'interlock_tag',
  'interlock_operator',
  'interlock_expected_json',
  'active_recipe_id',
  'active_execution_id',
  'active_loaded_at',
  'active_loaded_by',
  'created_by',
  'updated_by',
  'created_at',
  'updated_at',
]);

const RECIPE_PARAM_COLS = Object.freeze([
  'id',
  'template_id',
  'param_key',
  'label',
  'tag_name',
  'mapping_id',
  'data_type',
  'unit',
  'min_value',
  'max_value',
  'tolerance',
  'default_value_json',
  'sort_order',
]);

const RECIPE_COLS = Object.freeze([
  'id',
  'project_id',
  'template_id',
  'name',
  'code',
  'version',
  'status',
  'description',
  'notes',
  'parent_recipe_id',
  'created_by',
  'updated_by',
  'approved_by',
  'approved_at',
  'created_at',
  'updated_at',
]);

const RECIPE_VALUE_COLS = Object.freeze([
  'id',
  'recipe_id',
  'param_key',
  'tag_name',
  'value_json',
]);

function safeTableExists(db, tableName) {
  if (!db || typeof db.prepare !== 'function') return false;
  try {
    const row = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(tableName);
    return Boolean(row && row.name === tableName);
  } catch {
    return false;
  }
}

function safeTableColumns(db, tableName) {
  if (!db || typeof db.prepare !== 'function') return new Set();
  try {
    const rows = db.prepare(`PRAGMA table_info(${tableName})`).all();
    return new Set(rows.map((r) => String(r.name)));
  } catch {
    return new Set();
  }
}

function normalizeCommDevices(comm) {
  if (!comm || typeof comm !== 'object') return [];
  const inner = comm.config && typeof comm.config === 'object' ? comm.config : comm;
  return Array.isArray(inner.devices) ? inner.devices : [];
}

/**
 * Create the thin runtime bridge adapter.
 *
 * @param {{
 *   commManager?: any,
 *   tagBus?: any,
 *   runtimeDb?: any,
 *   modules?: Map<string, any> | null,
 *   pgRuntime?: any,
 *   getProjectComm?: ((projectId: string) => any) | null,
 *   runtimeProjectId?: string | null,
 *   dataDir?: string | null,
 *   onAudit?: ((action: string, detail: string, entry?: any) => void) | null,
 * }} [deps]
 */
export function createRuntimeBridge({
  commManager = null,
  tagBus = null,
  runtimeDb = null,
  modules = null,
  pgRuntime = null,
  getProjectComm = null,
  runtimeProjectId = null,
  dataDir = null,
  onAudit = null,
} = {}) {
  const auditEvents = [];
  let deltaSequence = 0;
  let lastSnapshotVersion = 0;

  let elMonitor = null;
  try {
    elMonitor = monitorEventLoopDelay({ resolution: 20 });
    elMonitor.enable();
  } catch {
    elMonitor = null;
  }

  function resolveProjectId(overrideId) {
    return String(overrideId || runtimeProjectId || '').trim();
  }

  function captureTagFrame(projectId) {
    if (!tagBus) return null;
    try {
      if (typeof tagBus.getLatestFrame === 'function') {
        const frame = tagBus.getLatestFrame(projectId);
        if (frame) return frame;
      }
      if (typeof tagBus.getLiveSnapshot === 'function' && projectId) {
        return tagBus.getLiveSnapshot(projectId);
      }
    } catch {
      return null;
    }
    return null;
  }

  function applyTagFrame(projectId, frame) {
    if (!tagBus || !frame || typeof frame !== 'object') return false;
    const pid = String(projectId || frame.projectId || runtimeProjectId || '').trim();
    if (!pid) return false;
    try {
      if (typeof tagBus.ingestReplicatedFrame === 'function') {
        tagBus.ingestReplicatedFrame(pid, frame);
        return true;
      }
      if (typeof tagBus.ingestFrame === 'function') {
        tagBus.ingestFrame(pid, frame);
        return true;
      }
    } catch {
      return false;
    }
    return false;
  }

  function captureAlarms(projectId) {
    const db = runtimeDb?.db;
    if (!db) return { alarmEvents: [], alarmRules: [] };

    const result = { alarmEvents: [], alarmRules: [] };

    // 1. Standard MERGE Alarms table: ngx_mod_alarm_events
    // Capture ALL active alarms unconditionally + recent cleared alarms separately so active alarms are NEVER truncated!
    if (safeTableExists(db, 'ngx_mod_alarm_events')) {
      try {
        const activeRows = projectId
          ? db.prepare(`
              SELECT id, project_id, rule_id, rule_name, tag_name, device_name, severity, state,
                     trigger_value, threshold_text, raised_at_ms, cleared_at_ms,
                     ack_at_ms, ack_by, ack_comment, shelved_until_ms, shelve_comment
              FROM ngx_mod_alarm_events
              WHERE project_id = ? AND state IN ('ACTIVE_UNACK', 'ACTIVE_ACK', 'SHELVED')
              ORDER BY raised_at_ms DESC
            `).all(projectId)
          : db.prepare(`
              SELECT id, project_id, rule_id, rule_name, tag_name, device_name, severity, state,
                     trigger_value, threshold_text, raised_at_ms, cleared_at_ms,
                     ack_at_ms, ack_by, ack_comment, shelved_until_ms, shelve_comment
              FROM ngx_mod_alarm_events
              WHERE state IN ('ACTIVE_UNACK', 'ACTIVE_ACK', 'SHELVED')
              ORDER BY raised_at_ms DESC
            `).all();

        const clearedRows = projectId
          ? db.prepare(`
              SELECT id, project_id, rule_id, rule_name, tag_name, device_name, severity, state,
                     trigger_value, threshold_text, raised_at_ms, cleared_at_ms,
                     ack_at_ms, ack_by, ack_comment, shelved_until_ms, shelve_comment
              FROM ngx_mod_alarm_events
              WHERE project_id = ? AND state = 'CLEARED'
              ORDER BY COALESCE(cleared_at_ms, raised_at_ms) DESC
              LIMIT ?
            `).all(projectId, MAX_ALARM_SNAPSHOT_ROWS)
          : db.prepare(`
              SELECT id, project_id, rule_id, rule_name, tag_name, device_name, severity, state,
                     trigger_value, threshold_text, raised_at_ms, cleared_at_ms,
                     ack_at_ms, ack_by, ack_comment, shelved_until_ms, shelve_comment
              FROM ngx_mod_alarm_events
              WHERE state = 'CLEARED'
              ORDER BY COALESCE(cleared_at_ms, raised_at_ms) DESC
              LIMIT ?
            `).all(MAX_ALARM_SNAPSHOT_ROWS);

        const seenIds = new Set();
        const merged = [];
        for (const row of [...activeRows, ...clearedRows]) {
          if (!row || !row.id || seenIds.has(row.id)) continue;
          seenIds.add(row.id);
          merged.push({ ...row });
        }
        result.alarmEvents = merged;
      } catch {
        // Ignore if table schema differs
      }
    }

    // 2. Replicate alarm rules table if present: ngx_mod_alarm_rules
    if (safeTableExists(db, 'ngx_mod_alarm_rules')) {
      try {
        const rows = projectId
          ? db.prepare(`
              SELECT id, project_id, name, tag_name, device_id, operator, threshold_json,
                     severity, deadband, delay_seconds, acknowledge_required, enabled,
                     created_at, updated_at
              FROM ngx_mod_alarm_rules
              WHERE project_id = ?
            `).all(projectId)
          : db.prepare(`
              SELECT id, project_id, name, tag_name, device_id, operator, threshold_json,
                     severity, deadband, delay_seconds, acknowledge_required, enabled,
                     created_at, updated_at
              FROM ngx_mod_alarm_rules
            `).all();
        result.alarmRules = rows.map((r) => ({ ...r }));
      } catch {
        // Ignore if optional rules table differs
      }
    }

    return result;
  }

  function alarmStateRank(state) {
    if (state === 'CLEARED') return 3;
    if (state === 'ACTIVE_ACK' || state === 'SHELVED') return 2;
    return 1; // ACTIVE_UNACK
  }

  function runInTransaction(fn) {
    if (typeof runtimeDb?.runInTx === 'function') {
      return runtimeDb.runInTx(fn);
    }
    return fn();
  }

  function applyAlarms(alarmsPayload) {
    const db = runtimeDb?.db;
    if (!db || !alarmsPayload || typeof alarmsPayload !== 'object') return 0;

    let applied = 0;

    // 1. Replicate alarm rules if provided and table exists
    if (Array.isArray(alarmsPayload.alarmRules) && alarmsPayload.alarmRules.length > 0 && safeTableExists(db, 'ngx_mod_alarm_rules')) {
      try {
        const upsertRuleStmt = db.prepare(`
          INSERT INTO ngx_mod_alarm_rules (
            id, project_id, name, tag_name, device_id, operator, threshold_json,
            severity, deadband, delay_seconds, acknowledge_required, enabled,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            tag_name = excluded.tag_name,
            device_id = excluded.device_id,
            operator = excluded.operator,
            threshold_json = excluded.threshold_json,
            severity = excluded.severity,
            deadband = excluded.deadband,
            delay_seconds = excluded.delay_seconds,
            acknowledge_required = excluded.acknowledge_required,
            enabled = excluded.enabled,
            updated_at = excluded.updated_at
          WHERE excluded.updated_at >= ngx_mod_alarm_rules.updated_at
        `);
        let txRuleApplied = 0;
        const runRuleBatch = () => {
          for (const rule of alarmsPayload.alarmRules) {
            if (!rule || !rule.id || !rule.project_id || !rule.name || !rule.tag_name) continue;
            const nowIso = new Date().toISOString();
            const res = upsertRuleStmt.run(
              String(rule.id),
              String(rule.project_id),
              String(rule.name),
              String(rule.tag_name),
              rule.device_id ?? null,
              String(rule.operator || '>'),
              typeof rule.threshold_json === 'string' ? rule.threshold_json : JSON.stringify(rule.threshold_json ?? 0),
              String(rule.severity || 'high'),
              Number(rule.deadband || 0),
              Number(rule.delay_seconds || 0),
              Number(rule.acknowledge_required ?? 1) ? 1 : 0,
              Number(rule.enabled ?? 0) ? 1 : 0,
              String(rule.created_at || nowIso),
              String(rule.updated_at || nowIso)
            );
            if (Number(res?.changes || 0) > 0) {
              txRuleApplied += 1;
            }
          }
        };
        runInTransaction(runRuleBatch);
        applied += txRuleApplied;
      } catch {
        // Never allow alarm rule replication errors to disrupt cluster sync;
        // rolled-back transaction leaves applied unchanged (zero false-positive ACKs).
      }
    }

    // 2. Replicate alarm events with monotonicity guard (never regress CLEARED / ACTIVE_ACK back to ACTIVE_UNACK)
    if (Array.isArray(alarmsPayload.alarmEvents) && alarmsPayload.alarmEvents.length > 0 && safeTableExists(db, 'ngx_mod_alarm_events')) {
      try {
        const selectExistingStmt = db.prepare(`
          SELECT state, cleared_at_ms, ack_at_ms, ack_by, ack_comment, shelved_until_ms, shelve_comment
          FROM ngx_mod_alarm_events
          WHERE id = ?
        `);
        const upsertStmt = db.prepare(`
          INSERT INTO ngx_mod_alarm_events (
            id, project_id, rule_id, rule_name, tag_name, device_name, severity, state,
            trigger_value, threshold_text, raised_at_ms, cleared_at_ms,
            ack_at_ms, ack_by, ack_comment, shelved_until_ms, shelve_comment
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            state = excluded.state,
            trigger_value = excluded.trigger_value,
            cleared_at_ms = excluded.cleared_at_ms,
            ack_at_ms = excluded.ack_at_ms,
            ack_by = excluded.ack_by,
            ack_comment = excluded.ack_comment,
            shelved_until_ms = excluded.shelved_until_ms,
            shelve_comment = excluded.shelve_comment
        `);

        let txEventApplied = 0;
        const runBatch = () => {
          for (const ev of alarmsPayload.alarmEvents) {
            if (!ev || !ev.id || !ev.project_id || !ev.rule_id) continue;
            const id = String(ev.id);
            const incomingState = String(ev.state || 'ACTIVE_UNACK');
            const existing = selectExistingStmt.get(id);

            let nextState = incomingState;
            let nextClearedAt = ev.cleared_at_ms ?? null;
            let nextAckAt = ev.ack_at_ms ?? null;
            let nextAckBy = ev.ack_by ?? null;
            let nextAckComment = ev.ack_comment ?? null;
            let nextShelvedUntil = ev.shelved_until_ms ?? null;
            let nextShelveComment = ev.shelve_comment ?? null;

            if (existing) {
              const existingRank = alarmStateRank(existing.state);
              const incomingRank = alarmStateRank(incomingState);
              if (existingRank > incomingRank) {
                // Monotonicity guard: never regress CLEARED -> ACTIVE_* or ACTIVE_ACK/SHELVED -> ACTIVE_UNACK
                nextState = existing.state;
                nextClearedAt = existing.cleared_at_ms ?? nextClearedAt;
                nextAckAt = existing.ack_at_ms ?? nextAckAt;
                nextAckBy = existing.ack_by ?? nextAckBy;
                nextAckComment = existing.ack_comment ?? nextAckComment;
                nextShelvedUntil = existing.shelved_until_ms ?? nextShelvedUntil;
                nextShelveComment = existing.shelve_comment ?? nextShelveComment;
              } else {
                // Preserve existing ack/clear timestamps if incoming omitted them
                if (nextAckAt === null && existing.ack_at_ms !== null) {
                  nextAckAt = existing.ack_at_ms;
                  nextAckBy = existing.ack_by;
                  nextAckComment = existing.ack_comment;
                }
                if (nextClearedAt === null && existing.cleared_at_ms !== null && nextState === 'CLEARED') {
                  nextClearedAt = existing.cleared_at_ms;
                }
              }
            }

            upsertStmt.run(
              id,
              String(ev.project_id),
              String(ev.rule_id),
              String(ev.rule_name || ''),
              String(ev.tag_name || ''),
              ev.device_name ?? null,
              String(ev.severity || 'high'),
              nextState,
              ev.trigger_value ?? null,
              ev.threshold_text ?? null,
              Number(ev.raised_at_ms || Date.now()),
              nextClearedAt,
              nextAckAt,
              nextAckBy,
              nextAckComment,
              nextShelvedUntil,
              nextShelveComment
            );
            txEventApplied += 1;
          }
        };

        runInTransaction(runBatch);
        applied += txEventApplied;
      } catch {
        // Never allow alarm replication errors to disrupt cluster sync;
        // rolled-back transaction leaves applied unchanged (zero false-positive ACKs).
      }
    }

    return applied;
  }

  /**
   * Capture ONLY safe active RBAC session metadata (token_hash, user_id, username, role_id, expires_at).
   * STRICTLY NEVER queries or transmits password_hash or user credentials!
   */
  function captureRbacSessions(projectId) {
    const db = runtimeDb?.db;
    if (!db || !safeTableExists(db, 'ngx_rbac_sessions')) return [];

    const nowMs = Date.now();
    try {
      const hasUsers = safeTableExists(db, 'ngx_rbac_users');
      const cols = safeTableColumns(db, 'ngx_rbac_sessions');
      const tokenCol = cols.has('session_token_hash') ? 'session_token_hash' : 'token_hash';
      const expiresCol = cols.has('expires_at') ? 'expires_at' : 'expires_at_ms';
      const createdCol = cols.has('created_at_ms') ? 'created_at_ms' : null;
      const lastSeenCol = cols.has('last_seen_ms') ? 'last_seen_ms' : null;

      let rows = [];
      if (hasUsers) {
        const sql = `
          SELECT s.${tokenCol} AS session_token_hash,
                 s.project_id AS project_id,
                 s.user_id AS user_id,
                 u.username AS username,
                 u.role_id AS role_id,
                 ${createdCol ? `s.${createdCol}` : 'NULL'} AS created_at_ms,
                 s.${expiresCol} AS expires_at,
                 ${lastSeenCol ? `s.${lastSeenCol}` : 'NULL'} AS last_seen_ms
          FROM ngx_rbac_sessions s
          JOIN ngx_rbac_users u ON u.id = s.user_id
          WHERE s.${expiresCol} > ?
          ${projectId ? 'AND s.project_id = ?' : ''}
          LIMIT ?
        `;
        rows = projectId
          ? db.prepare(sql).all(nowMs, projectId, MAX_SESSION_SNAPSHOT_ROWS)
          : db.prepare(sql).all(nowMs, MAX_SESSION_SNAPSHOT_ROWS);
      } else {
        const sql = `
          SELECT ${tokenCol} AS session_token_hash,
                 project_id,
                 user_id,
                 NULL AS username,
                 NULL AS role_id,
                 ${createdCol ? createdCol : 'NULL'} AS created_at_ms,
                 ${expiresCol} AS expires_at,
                 ${lastSeenCol ? lastSeenCol : 'NULL'} AS last_seen_ms
          FROM ngx_rbac_sessions
          WHERE ${expiresCol} > ?
          ${projectId ? 'AND project_id = ?' : ''}
          LIMIT ?
        `;
        rows = projectId
          ? db.prepare(sql).all(nowMs, projectId, MAX_SESSION_SNAPSHOT_ROWS)
          : db.prepare(sql).all(nowMs, MAX_SESSION_SNAPSHOT_ROWS);
      }

      return rows
        .filter((r) => r && r.session_token_hash && r.user_id)
        .map((r) => ({
          session_token_hash: String(r.session_token_hash),
          token_hash: String(r.session_token_hash),
          project_id: String(r.project_id || projectId || ''),
          user_id: String(r.user_id),
          username: r.username ? String(r.username) : null,
          role_id: r.role_id ? String(r.role_id) : null,
          created_at_ms: Number(r.created_at_ms || nowMs),
          expires_at: Number(r.expires_at),
          last_seen_ms: Number(r.last_seen_ms || nowMs),
        }));
    } catch {
      return [];
    }
  }

  function applyRbacSessions(sessions, targetProjectId = '') {
    const db = runtimeDb?.db;
    // IMPORTANT: accept empty array [] so logouts/revocations reconcile and clear revoked sessions!
    if (!db || !Array.isArray(sessions)) return 0;
    if (!safeTableExists(db, 'ngx_rbac_sessions')) return 0;

    let applied = 0;
    const nowMs = Date.now();
    const pid = resolveProjectId(targetProjectId);

    try {
      const cols = safeTableColumns(db, 'ngx_rbac_sessions');
      const tokenCol = cols.has('session_token_hash') ? 'session_token_hash' : 'token_hash';
      const expiresCol = cols.has('expires_at') ? 'expires_at' : 'expires_at_ms';
      const hasUsers = safeTableExists(db, 'ngx_rbac_users');
      const checkUserByIdStmt = hasUsers
        ? db.prepare('SELECT id FROM ngx_rbac_users WHERE id = ?')
        : null;
      const checkUserByUsernameStmt = hasUsers
        ? db.prepare('SELECT id FROM ngx_rbac_users WHERE project_id = ? AND LOWER(username) = LOWER(?)')
        : null;

      const upsertStmt = cols.has('created_at_ms') && cols.has('last_seen_ms')
        ? db.prepare(`
            INSERT INTO ngx_rbac_sessions (${tokenCol}, project_id, user_id, created_at_ms, ${expiresCol}, last_seen_ms)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(${tokenCol}) DO UPDATE SET
              ${expiresCol} = excluded.${expiresCol},
              last_seen_ms = excluded.last_seen_ms
          `)
        : db.prepare(`
            INSERT INTO ngx_rbac_sessions (${tokenCol}, project_id, user_id, ${expiresCol})
            VALUES (?, ?, ?, ?)
            ON CONFLICT(${tokenCol}) DO UPDATE SET
              ${expiresCol} = excluded.${expiresCol}
          `);

      const pruneStmt = db.prepare(`DELETE FROM ngx_rbac_sessions WHERE ${expiresCol} <= ?`);
      const listLocalByProjectStmt = pid
        ? db.prepare(`SELECT ${tokenCol} AS tok FROM ngx_rbac_sessions WHERE project_id = ?`)
        : db.prepare(`SELECT ${tokenCol} AS tok FROM ngx_rbac_sessions`);
      const deleteRevokedByProjectStmt = pid
        ? db.prepare(`DELETE FROM ngx_rbac_sessions WHERE project_id = ? AND ${tokenCol} = ?`)
        : db.prepare(`DELETE FROM ngx_rbac_sessions WHERE ${tokenCol} = ?`);

      let txApplied = 0;
      const runBatch = () => {
        pruneStmt.run(nowMs);
        const activeTokenHashes = new Set();

        for (const s of sessions) {
          const tokenHash = String(s?.session_token_hash || s?.token_hash || '').trim();
          if (!s || !tokenHash || (!s.user_id && !s.username)) continue;
          const expiresAt = Number(s.expires_at ?? s.expires_at_ms);
          if (!Number.isFinite(expiresAt) || expiresAt <= nowMs) continue;

          const rowProjectId = String(s.project_id || pid || '').trim();
          let resolvedUserId = s.user_id ? String(s.user_id) : null;

          if (hasUsers) {
            const byId = resolvedUserId ? checkUserByIdStmt.get(resolvedUserId) : null;
            if (byId?.id) {
              resolvedUserId = String(byId.id);
            } else if (s.username && rowProjectId) {
              const byName = checkUserByUsernameStmt.get(rowProjectId, String(s.username).trim());
              resolvedUserId = byName?.id ? String(byName.id) : null;
            } else {
              resolvedUserId = null;
            }
            if (!resolvedUserId) continue;
          }

          if (!resolvedUserId) continue;
          activeTokenHashes.add(tokenHash);

          if (cols.has('created_at_ms') && cols.has('last_seen_ms')) {
            upsertStmt.run(
              tokenHash,
              rowProjectId,
              resolvedUserId,
              Number(s.created_at_ms || nowMs),
              expiresAt,
              Number(s.last_seen_ms || nowMs)
            );
          } else {
            upsertStmt.run(
              tokenHash,
              rowProjectId,
              resolvedUserId,
              expiresAt
            );
          }
          txApplied += 1;
        }

        // Reconcile logouts/revocations: remove local sessions for this project not present in leader snapshot
        const localRows = pid ? listLocalByProjectStmt.all(pid) : listLocalByProjectStmt.all();
        for (const row of localRows) {
          const tok = row?.tok ? String(row.tok) : '';
          if (tok && !activeTokenHashes.has(tok)) {
            if (pid) deleteRevokedByProjectStmt.run(pid, tok);
            else deleteRevokedByProjectStmt.run(tok);
          }
        }
      };

      runInTransaction(runBatch);
      applied = txApplied;
    } catch {
      // Never allow session replication errors to disrupt cluster failover;
      // rolled-back transaction returns 0 (zero false-positive ACKs).
      return 0;
    }
    return applied;
  }

  /**
   * Capture ngx_tag_registry rows for the project using an explicit allowlist of non-sensitive columns.
   * Replicating tag registry metadata allows Standby historian/trends/reports to resolve tags immediately
   * and remap autoincrement tag_id values safely by UNIQUE(project_id, tag_name).
   */
  function captureTagRegistry(projectId) {
    const db = runtimeDb?.db;
    if (!db || !safeTableExists(db, 'ngx_tag_registry')) return [];

    try {
      const cols = safeTableColumns(db, 'ngx_tag_registry');
      if (!cols.has('project_id') || !cols.has('tag_name')) return [];

      const selectCols = TAG_REGISTRY_COLS.filter((c) => cols.has(c));
      if (selectCols.length === 0) return [];

      const orderCol = cols.has('id') ? 'id ASC' : 'tag_name ASC';
      const sql = projectId
        ? `SELECT ${selectCols.join(', ')} FROM ngx_tag_registry WHERE project_id = ? ORDER BY ${orderCol} LIMIT ?`
        : `SELECT ${selectCols.join(', ')} FROM ngx_tag_registry ORDER BY ${orderCol} LIMIT ?`;

      const rows = projectId
        ? db.prepare(sql).all(projectId, MAX_TAG_REGISTRY_SNAPSHOT_ROWS)
        : db.prepare(sql).all(MAX_TAG_REGISTRY_SNAPSHOT_ROWS);

      return rows
        .filter((r) => r && r.project_id && r.tag_name)
        .map((r) => ({ ...r }));
    } catch {
      return [];
    }
  }

  /**
   * Idempotently upsert ngx_tag_registry rows by UNIQUE(project_id, tag_name).
   * NEVER writes the remote Primary's AUTOINCREMENT id — each SQLite database preserves its own local id!
   */
  function applyTagRegistry(rawTags, targetProjectId = '') {
    const db = runtimeDb?.db;
    if (!db || !safeTableExists(db, 'ngx_tag_registry')) return 0;

    const list = Array.isArray(rawTags)
      ? rawTags
      : (Array.isArray(rawTags?.tagRegistry)
          ? rawTags.tagRegistry
          : (Array.isArray(rawTags?.tags)
              ? rawTags.tags
              : (rawTags && typeof rawTags === 'object' && (rawTags.tag_name || rawTags.tagName) ? [rawTags] : [])));
    if (list.length === 0) return 0;

    let applied = 0;
    const fallbackPid = resolveProjectId(targetProjectId);

    try {
      const cols = safeTableColumns(db, 'ngx_tag_registry');
      if (!cols.has('project_id') || !cols.has('tag_name')) return 0;

      const optionalCols = ['device_id', 'device_name', 'protocol', 'data_type', 'unit', 'access'].filter((c) =>
        cols.has(c)
      );
      const insertCols = ['project_id', 'tag_name', ...optionalCols];
      const placeholders = insertCols.map(() => '?').join(', ');
      const updateClause = optionalCols.length > 0
        ? `DO UPDATE SET ${optionalCols.map((c) => `${c} = COALESCE(excluded.${c}, ngx_tag_registry.${c})`).join(', ')}`
        : 'DO NOTHING';

      const upsertStmt = db.prepare(`
        INSERT INTO ngx_tag_registry (${insertCols.join(', ')})
        VALUES (${placeholders})
        ON CONFLICT(project_id, tag_name) ${updateClause}
      `);

      const getField = (row, snake, camel) => {
        const val = row[snake] !== undefined ? row[snake] : row[camel];
        if (val === undefined || val === null) return null;
        const s = String(val).trim();
        return s.length > 0 ? s : null;
      };

      let txApplied = 0;
      const runBatch = () => {
        for (const row of list) {
          if (!row || typeof row !== 'object') continue;
          const rowPid = getField(row, 'project_id', 'projectId') || fallbackPid;
          const tagName = getField(row, 'tag_name', 'tagName') || (row.tag ? String(row.tag).trim() : null);
          if (!rowPid || !tagName) continue;

          const params = [rowPid, tagName];
          for (const c of optionalCols) {
            if (c === 'device_id') params.push(getField(row, 'device_id', 'deviceId'));
            else if (c === 'device_name') params.push(getField(row, 'device_name', 'deviceName'));
            else if (c === 'protocol') params.push(getField(row, 'protocol', 'protocol'));
            else if (c === 'data_type') params.push(getField(row, 'data_type', 'dataType'));
            else if (c === 'unit') params.push(getField(row, 'unit', 'unit'));
            else if (c === 'access') params.push(getField(row, 'access', 'access'));
          }
          upsertStmt.run(...params);
          txApplied += 1;
        }
      };

      runInTransaction(runBatch);
      applied = txApplied;
    } catch {
      // Never allow tag registry replication errors to disrupt cluster sync;
      // rolled-back transaction returns 0 (zero false-positive ACKs).
      return 0;
    }

    return applied;
  }

  /**
   * Capture bounded historian sample rows with tag_name resolved (joining ngx_tag_registry when available)
   * so Standby can remap AUTOINCREMENT tag_id values safely by (project_id, tag_name).
   * When afterId !== null, captures strictly incremental rows (id > afterId) in ascending id order.
   * When afterId === null, captures the latest `limit` rows and returns them in chronological order.
   */
  function captureHistorianSamples(projectId, { limit = MAX_HISTORIAN_SNAPSHOT_ROWS, afterId = null } = {}) {
    const db = runtimeDb?.db;
    if (!db || !safeTableExists(db, 'ngx_mod_historian_samples')) return [];

    try {
      const cols = safeTableColumns(db, 'ngx_mod_historian_samples');
      if (!cols.has('id') || !cols.has('project_id') || !cols.has('tag_id') || !cols.has('ts_ms')) {
        return [];
      }

      const hasRegistry = safeTableExists(db, 'ngx_tag_registry');
      const regCols = hasRegistry ? safeTableColumns(db, 'ngx_tag_registry') : new Set();
      const canJoinRegistry = hasRegistry && regCols.has('id') && regCols.has('tag_name');

      const tagNameExpr = cols.has('tag_name')
        ? (canJoinRegistry ? "COALESCE(NULLIF(s.tag_name, ''), tr.tag_name)" : 's.tag_name')
        : (canJoinRegistry ? 'tr.tag_name' : "''");

      const joinSql = canJoinRegistry ? 'LEFT JOIN ngx_tag_registry tr ON tr.id = s.tag_id' : '';
      const clauses = [];
      const params = [];

      if (projectId) {
        clauses.push('s.project_id = ?');
        params.push(projectId);
      }

      const incremental = afterId !== null && afterId !== undefined && Number.isFinite(Number(afterId));
      if (incremental) {
        clauses.push('s.id > ?');
        params.push(Math.max(0, Math.floor(Number(afterId))));
      }

      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const orderSql = incremental ? 'ORDER BY s.id ASC' : 'ORDER BY s.ts_ms DESC, s.id DESC';
      const safeLimit = Number.isInteger(limit) && limit > 0
        ? Math.min(limit, MAX_HISTORIAN_DELTA_ROWS + 1)
        : MAX_HISTORIAN_SNAPSHOT_ROWS;

      const sql = `
        SELECT
          s.id AS id,
          s.project_id AS project_id,
          s.tag_id AS tag_id,
          ${tagNameExpr} AS tag_name,
          ${cols.has('device_id') ? 's.device_id' : 'NULL'} AS device_id,
          s.ts_ms AS ts_ms,
          ${cols.has('value_num') ? 's.value_num' : 'NULL'} AS value_num,
          ${cols.has('value_text') ? 's.value_text' : 'NULL'} AS value_text,
          ${cols.has('quality') ? 's.quality' : "'GOOD'"} AS quality,
          ${cols.has('source') ? 's.source' : "'poll'"} AS source
        FROM ngx_mod_historian_samples s
        ${joinSql}
        ${whereSql}
        ${orderSql}
        LIMIT ?
      `;

      const rows = db.prepare(sql).all(...params, safeLimit);
      const mapped = rows
        .filter((r) => r && r.project_id && r.tag_name && Number.isFinite(Number(r.ts_ms)))
        .map((r) => ({
          id: Number(r.id),
          project_id: String(r.project_id),
          tag_id: Number(r.tag_id),
          tag_name: String(r.tag_name),
          device_id: r.device_id ?? null,
          ts_ms: Math.floor(Number(r.ts_ms)),
          value_num: r.value_num === null || r.value_num === undefined ? null : Number(r.value_num),
          value_text: r.value_text === null || r.value_text === undefined ? null : String(r.value_text),
          quality: String(r.quality || 'GOOD'),
          source: String(r.source || 'poll'),
        }));

      // Snapshot queries fetch newest-first via DESC LIMIT; reverse so Standby inserts chronologically
      return incremental ? mapped : mapped.reverse();
    } catch {
      return [];
    }
  }

  /**
   * Idempotently persist replicated historian samples into local SQLite.
   * Solves the cross-DB SQLite AUTOINCREMENT tag_id trap by resolving every sample's local tag_id
   * via ngx_tag_registry (project_id, tag_name) — NEVER blindly reusing Primary's integer tag_id!
   * Also updates ngx_mod_historian_rollups_1m ONLY for newly inserted (non-duplicate) samples.
   */
  function applyHistorianSamples(samples, targetProjectId = '', bundledTagRegistry = null) {
    const db = runtimeDb?.db;
    if (!db || !Array.isArray(samples) || samples.length === 0) {
      return { inserted: 0, duplicates: 0 };
    }
    if (!safeTableExists(db, 'ngx_mod_historian_samples')) {
      return { inserted: 0, duplicates: 0 };
    }

    let inserted = 0;
    let duplicates = 0;
    const fallbackPid = resolveProjectId(targetProjectId);

    try {
      const cols = safeTableColumns(db, 'ngx_mod_historian_samples');
      if (!cols.has('project_id') || !cols.has('tag_id') || !cols.has('ts_ms')) {
        return { inserted: 0, duplicates: 0 };
      }

      // Build optional lookup maps from bundledTagRegistry so even tag_id-only payloads can resolve tag_name + metadata
      const byPrimaryTagId = new Map();
      const byTagName = new Map();
      if (Array.isArray(bundledTagRegistry)) {
        for (const t of bundledTagRegistry) {
          if (!t || typeof t !== 'object') continue;
          const tPid = String(t.project_id ?? t.projectId ?? fallbackPid ?? '').trim();
          const tName = String(t.tag_name ?? t.tagName ?? '').trim();
          if (!tPid || !tName) continue;
          byTagName.set(`${tPid}\0${tName}`, t);
          if (t.id !== undefined && t.id !== null && Number.isFinite(Number(t.id))) {
            byPrimaryTagId.set(`${tPid}\0${Number(t.id)}`, t);
          }
        }
      }

      const hasRegistry = safeTableExists(db, 'ngx_tag_registry');
      const regCols = hasRegistry ? safeTableColumns(db, 'ngx_tag_registry') : new Set();
      const canResolveRegistry = hasRegistry && regCols.has('id') && regCols.has('project_id') && regCols.has('tag_name');

      const selectLocalTagIdStmt = canResolveRegistry
        ? db.prepare('SELECT id FROM ngx_tag_registry WHERE project_id = ? AND tag_name = ?')
        : null;

      const regOptionalCols = canResolveRegistry
        ? ['device_id', 'device_name', 'protocol', 'data_type', 'unit', 'access'].filter((c) => regCols.has(c))
        : [];
      const regInsertCols = ['project_id', 'tag_name', ...regOptionalCols];
      const insertLocalTagStmt = canResolveRegistry
        ? db.prepare(`
            INSERT INTO ngx_tag_registry (${regInsertCols.join(', ')})
            VALUES (${regInsertCols.map(() => '?').join(', ')})
            ON CONFLICT(project_id, tag_name) DO NOTHING
          `)
        : null;

      // Build idempotency existence probe leveraging idx_hist_proj_tagname_ts / idx_hist_proj_tag_ts
      const dupClauses = ['project_id = ?', cols.has('tag_name') ? 'tag_name = ?' : 'tag_id = ?', 'ts_ms = ?'];
      if (cols.has('value_num')) dupClauses.push('value_num IS ?');
      if (cols.has('value_text')) dupClauses.push('value_text IS ?');
      if (cols.has('quality')) dupClauses.push('quality = ?');
      const existsSampleStmt = db.prepare(
        `SELECT 1 AS found FROM ngx_mod_historian_samples WHERE ${dupClauses.join(' AND ')} LIMIT 1`
      );

      // Build INSERT statement strictly from present allowlisted columns (never Primary's autoincrement id)
      const insertColList = [
        'project_id',
        'tag_id',
        'tag_name',
        'device_id',
        'ts_ms',
        'value_num',
        'value_text',
        'quality',
        'source',
      ].filter((c) => cols.has(c));

      const insertSampleStmt = db.prepare(`
        INSERT INTO ngx_mod_historian_samples (${insertColList.join(', ')})
        VALUES (${insertColList.map(() => '?').join(', ')})
      `);

      // Optional 1-minute rollup maintenance when ngx_mod_historian_rollups_1m is installed
      const hasRollups = safeTableExists(db, 'ngx_mod_historian_rollups_1m');
      const rollupCols = hasRollups ? safeTableColumns(db, 'ngx_mod_historian_rollups_1m') : new Set();
      const canUpdateRollups = hasRollups && [
        'project_id', 'tag_id', 'tag_name', 'bucket_ms', 'sample_count',
        'min_val', 'max_val', 'sum_val', 'avg_val', 'last_val', 'bad_count',
      ].every((c) => rollupCols.has(c));

      const upsertRollupStmt = canUpdateRollups
        ? db.prepare(`
            INSERT INTO ngx_mod_historian_rollups_1m (
              project_id, tag_id, tag_name, bucket_ms,
              sample_count, min_val, max_val, sum_val, avg_val, last_val, bad_count
            ) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(project_id, tag_id, bucket_ms) DO UPDATE SET
              tag_name = excluded.tag_name,
              sample_count = ngx_mod_historian_rollups_1m.sample_count + 1,
              bad_count = ngx_mod_historian_rollups_1m.bad_count + excluded.bad_count,
              min_val = CASE
                WHEN excluded.min_val IS NULL THEN ngx_mod_historian_rollups_1m.min_val
                WHEN ngx_mod_historian_rollups_1m.min_val IS NULL THEN excluded.min_val
                ELSE MIN(ngx_mod_historian_rollups_1m.min_val, excluded.min_val)
              END,
              max_val = CASE
                WHEN excluded.max_val IS NULL THEN ngx_mod_historian_rollups_1m.max_val
                WHEN ngx_mod_historian_rollups_1m.max_val IS NULL THEN excluded.max_val
                ELSE MAX(ngx_mod_historian_rollups_1m.max_val, excluded.max_val)
              END,
              sum_val = CASE
                WHEN excluded.sum_val IS NULL THEN ngx_mod_historian_rollups_1m.sum_val
                ELSE COALESCE(ngx_mod_historian_rollups_1m.sum_val, 0.0) + excluded.sum_val
              END,
              avg_val = CASE
                WHEN excluded.sum_val IS NULL THEN ngx_mod_historian_rollups_1m.avg_val
                ELSE (COALESCE(ngx_mod_historian_rollups_1m.sum_val, 0.0) + excluded.sum_val)
                  / MAX(1, (ngx_mod_historian_rollups_1m.sample_count + 1) - (ngx_mod_historian_rollups_1m.bad_count + excluded.bad_count))
              END,
              last_val = CASE
                WHEN excluded.last_val IS NULL THEN ngx_mod_historian_rollups_1m.last_val
                ELSE excluded.last_val
              END
          `)
        : null;

      const localTagIdCache = new Map();

      function resolveLocalTagId(rowPid, tagName, fallbackDeviceId, remoteTagId) {
        if (!canResolveRegistry) {
          const numericFallback = Number(remoteTagId);
          return Number.isInteger(numericFallback) && numericFallback > 0 ? numericFallback : 0;
        }
        const cacheKey = `${rowPid}\0${tagName}`;
        if (localTagIdCache.has(cacheKey)) {
          return localTagIdCache.get(cacheKey);
        }

        let found = selectLocalTagIdStmt.get(rowPid, tagName);
        if (!found) {
          const meta = byTagName.get(cacheKey) || null;
          const regParams = [rowPid, tagName];
          for (const c of regOptionalCols) {
            if (c === 'device_id') regParams.push(meta?.device_id ?? meta?.deviceId ?? fallbackDeviceId ?? null);
            else if (c === 'device_name') regParams.push(meta?.device_name ?? meta?.deviceName ?? null);
            else if (c === 'protocol') regParams.push(meta?.protocol ?? null);
            else if (c === 'data_type') regParams.push(meta?.data_type ?? meta?.dataType ?? null);
            else if (c === 'unit') regParams.push(meta?.unit ?? null);
            else if (c === 'access') regParams.push(meta?.access ?? null);
          }
          insertLocalTagStmt.run(...regParams);
          found = selectLocalTagIdStmt.get(rowPid, tagName);
        }
        const localId = Number(found?.id);
        if (Number.isInteger(localId) && localId > 0) {
          localTagIdCache.set(cacheKey, localId);
          return localId;
        }
        return 0;
      }

      let txInserted = 0;
      let txDuplicates = 0;
      const runBatch = () => {
        for (const s of samples) {
          if (!s || typeof s !== 'object') continue;
          const rowPid = String(s.project_id ?? s.projectId ?? fallbackPid ?? '').trim();
          const remoteTagId = s.tag_id ?? s.tagId;
          let tagName = String(s.tag_name ?? s.tagName ?? s.tag ?? '').trim();
          if (!tagName && remoteTagId !== undefined && remoteTagId !== null) {
            const matchedMeta = byPrimaryTagId.get(`${rowPid}\0${Number(remoteTagId)}`);
            if (matchedMeta) {
              tagName = String(matchedMeta.tag_name ?? matchedMeta.tagName ?? '').trim();
            }
          }

          const rawTs = s.ts_ms ?? s.tsMs;
          const tsMs = Number.isFinite(Number(rawTs)) ? Math.floor(Number(rawTs)) : NaN;
          if (!rowPid || !tagName || !Number.isFinite(tsMs)) continue;

          const deviceIdRaw = s.device_id ?? s.deviceId ?? null;
          const deviceId = deviceIdRaw !== null && deviceIdRaw !== undefined && String(deviceIdRaw).trim() !== ''
            ? String(deviceIdRaw).trim()
            : null;

          const localTagId = resolveLocalTagId(rowPid, tagName, deviceId, remoteTagId);
          if (!localTagId) continue;

          const rawNum = s.value_num !== undefined ? s.value_num : s.valueNum;
          const valueNum = rawNum === null || rawNum === undefined || rawNum === ''
            ? null
            : (Number.isFinite(Number(rawNum)) ? Number(rawNum) : null);

          const rawText = s.value_text !== undefined ? s.value_text : s.valueText;
          const valueText = rawText === null || rawText === undefined ? null : String(rawText);

          const quality = String(s.quality || 'GOOD');
          const source = String(s.source || 'poll');

          const dupParams = [rowPid, cols.has('tag_name') ? tagName : localTagId, tsMs];
          if (cols.has('value_num')) dupParams.push(valueNum);
          if (cols.has('value_text')) dupParams.push(valueText);
          if (cols.has('quality')) dupParams.push(quality);

          const existing = existsSampleStmt.get(...dupParams);
          if (existing?.found) {
            txDuplicates += 1;
            continue;
          }

          const valueByCol = {
            project_id: rowPid,
            tag_id: localTagId,
            tag_name: tagName,
            device_id: deviceId,
            ts_ms: tsMs,
            value_num: valueNum,
            value_text: valueText,
            quality,
            source,
          };
          insertSampleStmt.run(...insertColList.map((c) => valueByCol[c]));

          if (upsertRollupStmt) {
            const bucketMs = Math.floor(tsMs / 60000) * 60000;
            const hasNumeric = typeof valueNum === 'number' && Number.isFinite(valueNum) && quality === 'GOOD';
            const num = hasNumeric ? valueNum : null;
            const badIncrement = hasNumeric ? 0 : 1;
            upsertRollupStmt.run(
              rowPid,
              localTagId,
              tagName,
              bucketMs,
              num,
              num,
              num,
              num,
              num,
              badIncrement
            );
          }

          txInserted += 1;
        }
      };

      runInTransaction(runBatch);
      inserted = txInserted;
      duplicates = txDuplicates;
    } catch {
      // Never allow historian replication errors to disrupt cluster failover;
      // rolled-back transaction returns { inserted: 0, duplicates: 0 } (zero false-positive ACKs).
      return { inserted: 0, duplicates: 0 };
    }

    return { inserted, duplicates };
  }

  /**
   * Capture bounded, FK-safe, non-truncating recipe templates, template parameters, recipes, and values.
   * Guarantees:
   *   - Never includes half a template's parameter set when the parameter budget is reached.
   *   - Never includes orphan recipes whose parent template was not captured.
   *   - Never includes half a recipe's value set when the value budget is reached (omits recipe cleanly).
   * Every table and column is checked via safeTableExists + safeTableColumns against hardcoded allowlists
   * so installations without the recipes module (or with older schema subsets) never fail.
   */
  function captureRecipes(projectId) {
    const db = runtimeDb?.db;
    const empty = { templates: [], parameters: [], recipes: [], values: [] };
    if (!db) return empty;

    const result = { templates: [], parameters: [], recipes: [], values: [] };
    let candidateTemplates = [];
    const hasTemplatesTable = safeTableExists(db, 'ngx_mod_recipe_templates');

    // 1. Capture candidate recipe templates first (parent of ngx_mod_recipes via FK template_id)
    if (hasTemplatesTable) {
      try {
        const cols = safeTableColumns(db, 'ngx_mod_recipe_templates');
        const selectCols = RECIPE_TEMPLATE_COLS.filter((c) => cols.has(c));
        if (selectCols.includes('id')) {
          const hasProj = Boolean(projectId && cols.has('project_id'));
          const orderCol = cols.has('updated_at') ? 'updated_at DESC' : 'id ASC';
          const sql = hasProj
            ? `SELECT ${selectCols.join(', ')} FROM ngx_mod_recipe_templates WHERE project_id = ? ORDER BY ${orderCol} LIMIT ?`
            : `SELECT ${selectCols.join(', ')} FROM ngx_mod_recipe_templates ORDER BY ${orderCol} LIMIT ?`;
          const rows = hasProj
            ? db.prepare(sql).all(projectId, MAX_RECIPE_TEMPLATE_ROWS)
            : db.prepare(sql).all(MAX_RECIPE_TEMPLATE_ROWS);
          candidateTemplates = rows.filter((r) => r && r.id).map((r) => ({ ...r }));
        }
      } catch {
        // Ignore optional recipe templates schema mismatch
      }
    }

    // 2. Query complete parameter sets ONLY for captured templates — stop cleanly if adding a template's
    //    full parameter set would exceed MAX_RECIPE_PARAM_ROWS (never truncate a template mid-parameter!).
    if (candidateTemplates.length > 0 && safeTableExists(db, 'ngx_mod_recipe_parameters')) {
      try {
        const cols = safeTableColumns(db, 'ngx_mod_recipe_parameters');
        const selectCols = RECIPE_PARAM_COLS.filter((c) => cols.has(c));
        if (selectCols.includes('id') && selectCols.includes('template_id')) {
          const orderCol = cols.has('sort_order') ? 'sort_order ASC, id ASC' : 'id ASC';
          const selectParamsByTplStmt = db.prepare(`
            SELECT ${selectCols.join(', ')}
            FROM ngx_mod_recipe_parameters
            WHERE template_id = ?
            ORDER BY ${orderCol}
          `);
          const keptTemplates = [];
          for (const tpl of candidateTemplates) {
            const tplParams = selectParamsByTplStmt
              .all(String(tpl.id))
              .filter((r) => r && r.id && r.template_id)
              .map((r) => ({ ...r }));
            if (result.parameters.length + tplParams.length > MAX_RECIPE_PARAM_ROWS) {
              break;
            }
            keptTemplates.push(tpl);
            for (const p of tplParams) {
              result.parameters.push(p);
            }
          }
          result.templates = keptTemplates;
        } else {
          result.templates = candidateTemplates;
        }
      } catch {
        result.templates = candidateTemplates;
      }
    } else {
      result.templates = candidateTemplates;
    }

    const capturedTemplateIds = new Set(result.templates.map((t) => String(t.id)));

    // 3. Capture recipes ONLY where template_id IN (capturedTemplateIds) (FK-safe!) up to MAX_RECIPE_ROWS
    let candidateRecipes = [];
    if (safeTableExists(db, 'ngx_mod_recipes')) {
      try {
        const cols = safeTableColumns(db, 'ngx_mod_recipes');
        const selectCols = RECIPE_COLS.filter((c) => cols.has(c));
        if (selectCols.includes('id')) {
          const hasProj = Boolean(projectId && cols.has('project_id'));
          const orderCol = cols.has('updated_at') ? 'updated_at DESC' : 'id ASC';

          if (cols.has('template_id') && hasTemplatesTable) {
            if (capturedTemplateIds.size > 0) {
              const tplIdList = [...capturedTemplateIds];
              const placeholders = tplIdList.map(() => '?').join(', ');
              const sql = hasProj
                ? `SELECT ${selectCols.join(', ')} FROM ngx_mod_recipes WHERE project_id = ? AND template_id IN (${placeholders}) ORDER BY ${orderCol} LIMIT ?`
                : `SELECT ${selectCols.join(', ')} FROM ngx_mod_recipes WHERE template_id IN (${placeholders}) ORDER BY ${orderCol} LIMIT ?`;
              const rows = hasProj
                ? db.prepare(sql).all(projectId, ...tplIdList, MAX_RECIPE_ROWS)
                : db.prepare(sql).all(...tplIdList, MAX_RECIPE_ROWS);
              candidateRecipes = rows.filter((r) => r && r.id).map((r) => ({ ...r }));
            }
          } else {
            const sql = hasProj
              ? `SELECT ${selectCols.join(', ')} FROM ngx_mod_recipes WHERE project_id = ? ORDER BY ${orderCol} LIMIT ?`
              : `SELECT ${selectCols.join(', ')} FROM ngx_mod_recipes ORDER BY ${orderCol} LIMIT ?`;
            const rows = hasProj
              ? db.prepare(sql).all(projectId, MAX_RECIPE_ROWS)
              : db.prepare(sql).all(MAX_RECIPE_ROWS);
            candidateRecipes = rows.filter((r) => r && r.id).map((r) => ({ ...r }));
          }
        }
      } catch {
        // Ignore optional recipes schema mismatch
      }
    }

    // 4. Fetch complete value sets per captured recipe — omit any recipe whose full value set would
    //    exceed MAX_RECIPE_VALUE_ROWS rather than truncating its values!
    if (candidateRecipes.length > 0 && safeTableExists(db, 'ngx_mod_recipe_values')) {
      try {
        const cols = safeTableColumns(db, 'ngx_mod_recipe_values');
        const selectCols = RECIPE_VALUE_COLS.filter((c) => cols.has(c));
        if (selectCols.includes('id') && selectCols.includes('recipe_id')) {
          const orderCol = cols.has('param_key') ? 'param_key ASC, id ASC' : 'id ASC';
          const selectValuesByRecStmt = db.prepare(`
            SELECT ${selectCols.join(', ')}
            FROM ngx_mod_recipe_values
            WHERE recipe_id = ?
            ORDER BY ${orderCol}
          `);
          const keptRecipes = [];
          for (const rec of candidateRecipes) {
            const recVals = selectValuesByRecStmt
              .all(String(rec.id))
              .filter((r) => r && r.id && r.recipe_id)
              .map((r) => ({ ...r }));
            if (result.values.length + recVals.length > MAX_RECIPE_VALUE_ROWS) {
              continue;
            }
            keptRecipes.push(rec);
            for (const v of recVals) {
              result.values.push(v);
            }
          }
          result.recipes = keptRecipes;
        } else {
          result.recipes = candidateRecipes;
        }
      } catch {
        result.recipes = candidateRecipes;
      }
    } else {
      result.recipes = candidateRecipes;
    }

    return result;
  }

  /**
   * Idempotently upsert recipe templates, parameters, recipes, and values in FK-safe & natural-UNIQUE-safe order.
   * Guards both templates and recipes with `WHERE excluded.updated_at >= existing.updated_at`
   * so stale/out-of-order replays NEVER overwrite newer recipe revisions, skips orphan recipes or
   * natural-key collisions cleanly without aborting the transaction, and commits counters strictly
   * AFTER the transaction succeeds (zero false-positive ACKs on rollback).
   */
  function applyRecipes(recipesPayload, targetProjectId = '') {
    const db = runtimeDb?.db;
    if (!db || !recipesPayload || typeof recipesPayload !== 'object') {
      return { applied: 0, guarded: 0, templatesApplied: 0, recipesApplied: 0 };
    }

    // Support structured `{ templates, parameters, recipes, values }`, array of recipe rows, or single recipe row
    let templates = [];
    let parameters = [];
    let recipes = [];
    let values = [];

    if (Array.isArray(recipesPayload)) {
      recipes = recipesPayload;
    } else if (
      Array.isArray(recipesPayload.templates) ||
      Array.isArray(recipesPayload.recipes) ||
      Array.isArray(recipesPayload.parameters) ||
      Array.isArray(recipesPayload.values)
    ) {
      templates = Array.isArray(recipesPayload.templates) ? recipesPayload.templates : [];
      parameters = Array.isArray(recipesPayload.parameters) ? recipesPayload.parameters : [];
      recipes = Array.isArray(recipesPayload.recipes) ? recipesPayload.recipes : [];
      values = Array.isArray(recipesPayload.values) ? recipesPayload.values : [];
    } else if (recipesPayload.id) {
      recipes = [recipesPayload];
      if (Array.isArray(recipesPayload.values)) values = recipesPayload.values;
    }

    if (templates.length === 0 && parameters.length === 0 && recipes.length === 0 && values.length === 0) {
      return { applied: 0, guarded: 0, templatesApplied: 0, recipesApplied: 0 };
    }

    let templatesApplied = 0;
    let recipesApplied = 0;
    let guarded = 0;
    const fallbackPid = resolveProjectId(targetProjectId);
    const nowIso = new Date().toISOString();

    try {
      const updatedTemplateIds = new Set();
      const updatedRecipeIds = new Set();
      let txTemplatesApplied = 0;
      let txRecipesApplied = 0;
      let txGuarded = 0;

      const hasTemplatesTable = safeTableExists(db, 'ngx_mod_recipe_templates');
      const hasRecipesTable = safeTableExists(db, 'ngx_mod_recipes');
      const checkTemplateExistsStmt = hasTemplatesTable
        ? db.prepare('SELECT 1 AS found FROM ngx_mod_recipe_templates WHERE id = ?')
        : null;
      const checkRecipeExistsStmt = hasRecipesTable
        ? db.prepare('SELECT 1 AS found FROM ngx_mod_recipes WHERE id = ?')
        : null;

      const runBatch = () => {
        // 1. Upsert recipe templates first (satisfies FK template_id on ngx_mod_recipes & ngx_mod_recipe_parameters)
        if (templates.length > 0 && hasTemplatesTable) {
          const cols = safeTableColumns(db, 'ngx_mod_recipe_templates');
          const activeCols = RECIPE_TEMPLATE_COLS.filter((c) => cols.has(c));
          if (activeCols.includes('id')) {
            const updateCols = activeCols.filter((c) => c !== 'id' && c !== 'created_at');
            const whereGuard = cols.has('updated_at')
              ? 'WHERE excluded.updated_at >= ngx_mod_recipe_templates.updated_at'
              : '';
            const upsertTplStmt = db.prepare(`
              INSERT INTO ngx_mod_recipe_templates (${activeCols.join(', ')})
              VALUES (${activeCols.map(() => '?').join(', ')})
              ON CONFLICT(id) DO UPDATE SET
                ${updateCols.map((c) => `${c} = excluded.${c}`).join(', ')}
              ${whereGuard}
            `);
            const selectTplByNaturalKeyStmt =
              cols.has('project_id') && cols.has('name')
                ? db.prepare('SELECT id FROM ngx_mod_recipe_templates WHERE project_id = ? AND name = ?')
                : null;

            for (const tpl of templates) {
              if (!tpl || !tpl.id || !tpl.name) continue;
              const tplId = String(tpl.id);
              const tplName = String(tpl.name);
              const rowPid = String(tpl.project_id ?? tpl.projectId ?? fallbackPid ?? '').trim();
              if (cols.has('project_id') && !rowPid) continue;

              // Natural UNIQUE(project_id, name) collision guard: skip cleanly if another template ID already owns this name
              if (selectTplByNaturalKeyStmt) {
                const existingNat = selectTplByNaturalKeyStmt.get(rowPid, tplName);
                if (existingNat && String(existingNat.id) !== tplId) {
                  txGuarded += 1;
                  continue;
                }
              }

              const updatedAt = String(tpl.updated_at ?? tpl.updatedAt ?? nowIso);
              const createdAt = String(tpl.created_at ?? tpl.createdAt ?? updatedAt);

              const valuesByCol = {
                id: tplId,
                project_id: rowPid,
                name: tplName,
                description: tpl.description ?? '',
                equipment_area: tpl.equipment_area ?? tpl.equipmentArea ?? '',
                block_on_critical_alarms: Number(tpl.block_on_critical_alarms ?? tpl.blockOnCriticalAlarms ?? 1) ? 1 : 0,
                require_approved: Number(tpl.require_approved ?? tpl.requireApproved ?? 1) ? 1 : 0,
                stop_on_error: Number(tpl.stop_on_error ?? tpl.stopOnError ?? 1) ? 1 : 0,
                verify_readback: Number(tpl.verify_readback ?? tpl.verifyReadback ?? 1) ? 1 : 0,
                interlock_tag: tpl.interlock_tag ?? tpl.interlockTag ?? null,
                interlock_operator: tpl.interlock_operator ?? tpl.interlockOperator ?? null,
                interlock_expected_json: tpl.interlock_expected_json ?? null,
                active_recipe_id: tpl.active_recipe_id ?? tpl.activeRecipeId ?? null,
                active_execution_id: tpl.active_execution_id ?? tpl.activeExecutionId ?? null,
                active_loaded_at: tpl.active_loaded_at ?? tpl.activeLoadedAt ?? null,
                active_loaded_by: tpl.active_loaded_by ?? tpl.activeLoadedBy ?? null,
                created_by: tpl.created_by ?? tpl.createdBy ?? '',
                updated_by: tpl.updated_by ?? tpl.updatedBy ?? '',
                created_at: createdAt,
                updated_at: updatedAt,
              };

              const res = upsertTplStmt.run(...activeCols.map((c) => valuesByCol[c]));
              if (Number(res?.changes || 0) > 0) {
                txTemplatesApplied += 1;
                updatedTemplateIds.add(tplId);
              } else {
                txGuarded += 1;
              }
            }
          }
        }

        // 2. Replace parameters for inserted/updated templates atomically (avoids UNIQUE(template_id, param_key) conflicts on UUID regeneration)
        if (parameters.length > 0 && safeTableExists(db, 'ngx_mod_recipe_parameters')) {
          const cols = safeTableColumns(db, 'ngx_mod_recipe_parameters');
          const activeCols = RECIPE_PARAM_COLS.filter((c) => cols.has(c));
          if (activeCols.includes('id') && activeCols.includes('template_id')) {
            const byTpl = new Map();
            for (const p of parameters) {
              if (!p || !p.id || !p.template_id) continue;
              const tid = String(p.template_id);
              if (templates.length > 0 && !updatedTemplateIds.has(tid)) continue;
              let list = byTpl.get(tid);
              if (!list) {
                list = [];
                byTpl.set(tid, list);
              }
              list.push(p);
            }

            const deleteParamsStmt = db.prepare('DELETE FROM ngx_mod_recipe_parameters WHERE template_id = ?');
            const insertParamStmt = db.prepare(`
              INSERT INTO ngx_mod_recipe_parameters (${activeCols.join(', ')})
              VALUES (${activeCols.map(() => '?').join(', ')})
            `);

            for (const [tid, list] of byTpl.entries()) {
              // FK guard: skip orphan parameters whose parent template does not exist locally
              if (checkTemplateExistsStmt && !checkTemplateExistsStmt.get(tid)) {
                continue;
              }
              deleteParamsStmt.run(tid);
              const seenParamKeys = new Set();
              const seenTagNames = new Set();
              for (const p of list) {
                const paramKey = String(p.param_key ?? p.paramKey ?? '');
                const tagName = String(p.tag_name ?? p.tagName ?? '');
                if (cols.has('param_key') && seenParamKeys.has(paramKey)) continue;
                if (cols.has('tag_name') && seenTagNames.has(tagName)) continue;
                seenParamKeys.add(paramKey);
                seenTagNames.add(tagName);

                const valuesByCol = {
                  id: String(p.id),
                  template_id: tid,
                  param_key: paramKey,
                  label: String(p.label ?? p.param_key ?? ''),
                  tag_name: tagName,
                  mapping_id: p.mapping_id ?? p.mappingId ?? '',
                  data_type: String(p.data_type ?? p.dataType ?? 'number'),
                  unit: p.unit ?? '',
                  min_value: p.min_value !== undefined ? p.min_value : (p.minValue ?? null),
                  max_value: p.max_value !== undefined ? p.max_value : (p.maxValue ?? null),
                  tolerance: Number(p.tolerance ?? 0),
                  default_value_json: typeof p.default_value_json === 'string'
                    ? p.default_value_json
                    : JSON.stringify(p.defaultValue ?? 0),
                  sort_order: Number(p.sort_order ?? p.sortOrder ?? 0),
                };
                insertParamStmt.run(...activeCols.map((c) => valuesByCol[c]));
              }
            }
          }
        }

        // 3. Upsert recipes guarded by FK existence, natural UNIQUE key, and updated_at >= existing.updated_at
        if (recipes.length > 0 && hasRecipesTable) {
          const cols = safeTableColumns(db, 'ngx_mod_recipes');
          const activeCols = RECIPE_COLS.filter((c) => cols.has(c));
          if (activeCols.includes('id')) {
            const updateCols = activeCols.filter((c) => c !== 'id' && c !== 'created_at');
            const whereGuard = cols.has('updated_at')
              ? 'WHERE excluded.updated_at >= ngx_mod_recipes.updated_at'
              : '';
            const upsertRecipeStmt = db.prepare(`
              INSERT INTO ngx_mod_recipes (${activeCols.join(', ')})
              VALUES (${activeCols.map(() => '?').join(', ')})
              ON CONFLICT(id) DO UPDATE SET
                ${updateCols.map((c) => `${c} = excluded.${c}`).join(', ')}
              ${whereGuard}
            `);
            const selectRecipeByNaturalKeyStmt =
              cols.has('project_id') && cols.has('template_id') && cols.has('name') && cols.has('version')
                ? db.prepare(
                    'SELECT id FROM ngx_mod_recipes WHERE project_id = ? AND template_id = ? AND name = ? AND version = ?'
                  )
                : null;

            for (const rec of recipes) {
              if (!rec || !rec.id || !rec.name) continue;
              const recId = String(rec.id);
              const recName = String(rec.name);
              const rowPid = String(rec.project_id ?? rec.projectId ?? fallbackPid ?? '').trim();
              if (cols.has('project_id') && !rowPid) continue;
              const tplId = rec.template_id ?? rec.templateId ?? null;
              if (cols.has('template_id') && !tplId) continue;

              // FK guard: verify parent template exists locally before upserting so an orphan recipe
              // NEVER throws SQLITE_CONSTRAINT_FOREIGNKEY and aborts the entire transaction!
              if (cols.has('template_id') && checkTemplateExistsStmt) {
                if (!checkTemplateExistsStmt.get(String(tplId))) {
                  txGuarded += 1;
                  continue;
                }
              }

              const versionNum = Number(rec.version ?? 1);
              // Natural UNIQUE(project_id, template_id, name, version) collision guard: skip cleanly
              // if another recipe ID already occupies the same natural key!
              if (selectRecipeByNaturalKeyStmt) {
                const existingNat = selectRecipeByNaturalKeyStmt.get(rowPid, String(tplId), recName, versionNum);
                if (existingNat && String(existingNat.id) !== recId) {
                  txGuarded += 1;
                  continue;
                }
              }

              const updatedAt = String(rec.updated_at ?? rec.updatedAt ?? nowIso);
              const createdAt = String(rec.created_at ?? rec.createdAt ?? updatedAt);

              const valuesByCol = {
                id: recId,
                project_id: rowPid,
                template_id: tplId !== null ? String(tplId) : null,
                name: recName,
                code: rec.code ?? '',
                version: versionNum,
                status: String(rec.status || 'DRAFT'),
                description: rec.description ?? '',
                notes: rec.notes ?? '',
                parent_recipe_id: rec.parent_recipe_id ?? rec.parentRecipeId ?? null,
                created_by: rec.created_by ?? rec.createdBy ?? '',
                updated_by: rec.updated_by ?? rec.updatedBy ?? '',
                approved_by: rec.approved_by ?? rec.approvedBy ?? null,
                approved_at: rec.approved_at ?? rec.approvedAt ?? null,
                created_at: createdAt,
                updated_at: updatedAt,
              };

              const res = upsertRecipeStmt.run(...activeCols.map((c) => valuesByCol[c]));
              if (Number(res?.changes || 0) > 0) {
                txRecipesApplied += 1;
                updatedRecipeIds.add(recId);
              } else {
                txGuarded += 1;
              }
            }
          }
        }

        // 4. Replace recipe values ONLY for inserted/updated recipes (never overwrite newer local values on stale replay!)
        if (values.length > 0 && safeTableExists(db, 'ngx_mod_recipe_values')) {
          const cols = safeTableColumns(db, 'ngx_mod_recipe_values');
          const activeCols = RECIPE_VALUE_COLS.filter((c) => cols.has(c));
          if (activeCols.includes('id') && activeCols.includes('recipe_id')) {
            const byRec = new Map();
            for (const v of values) {
              if (!v || !v.id || !v.recipe_id) continue;
              const rid = String(v.recipe_id);
              if (recipes.length > 0 && !updatedRecipeIds.has(rid)) continue;
              let list = byRec.get(rid);
              if (!list) {
                list = [];
                byRec.set(rid, list);
              }
              list.push(v);
            }

            const deleteValuesStmt = db.prepare('DELETE FROM ngx_mod_recipe_values WHERE recipe_id = ?');
            const insertValueStmt = db.prepare(`
              INSERT INTO ngx_mod_recipe_values (${activeCols.join(', ')})
              VALUES (${activeCols.map(() => '?').join(', ')})
            `);

            for (const [rid, list] of byRec.entries()) {
              // FK guard: skip orphan values whose parent recipe does not exist locally
              if (checkRecipeExistsStmt && !checkRecipeExistsStmt.get(rid)) {
                continue;
              }
              deleteValuesStmt.run(rid);
              const seenParamKeys = new Set();
              for (const v of list) {
                const paramKey = String(v.param_key ?? v.paramKey ?? '');
                if (cols.has('param_key') && seenParamKeys.has(paramKey)) continue;
                seenParamKeys.add(paramKey);

                const valuesByCol = {
                  id: String(v.id),
                  recipe_id: rid,
                  param_key: paramKey,
                  tag_name: String(v.tag_name ?? v.tagName ?? ''),
                  value_json: typeof v.value_json === 'string'
                    ? v.value_json
                    : JSON.stringify(v.value ?? null),
                };
                insertValueStmt.run(...activeCols.map((c) => valuesByCol[c]));
              }
            }
          }
        }
      };

      runInTransaction(runBatch);
      templatesApplied = txTemplatesApplied;
      recipesApplied = txRecipesApplied;
      guarded = txGuarded;
    } catch {
      // Never allow recipe replication errors to disrupt cluster failover;
      // rolled-back transaction returns all-zero counts (zero false-positive ACKs).
      return { applied: 0, guarded: 0, templatesApplied: 0, recipesApplied: 0 };
    }

    return {
      applied: templatesApplied + recipesApplied,
      guarded,
      templatesApplied,
      recipesApplied,
    };
  }

  /**
   * Ensure the serialized snapshot payload stays strictly below MAX_PEER_BODY_BYTES (1 MB)
   * by progressively trimming historical/optional arrays while preserving active alarms & live tags.
   */
  function enforceSnapshotByteBudget(snapshot) {
    if (Buffer.byteLength(JSON.stringify(snapshot), 'utf8') <= MAX_SNAPSHOT_TARGET_BYTES) {
      return snapshot;
    }

    // 1. Trim oldest historian samples first (keeping newest samples)
    while (
      Array.isArray(snapshot.historianSamples) &&
      snapshot.historianSamples.length > 0 &&
      Buffer.byteLength(JSON.stringify(snapshot), 'utf8') > MAX_SNAPSHOT_TARGET_BYTES
    ) {
      const nextLen = Math.floor(snapshot.historianSamples.length / 2);
      snapshot.historianSamples = nextLen > 0
        ? snapshot.historianSamples.slice(snapshot.historianSamples.length - nextLen)
        : [];
    }

    // 2. Trim CLEARED alarm events only (NEVER drop ACTIVE_UNACK / ACTIVE_ACK / SHELVED alarms!)
    if (
      snapshot.alarms &&
      Array.isArray(snapshot.alarms.alarmEvents) &&
      Buffer.byteLength(JSON.stringify(snapshot), 'utf8') > MAX_SNAPSHOT_TARGET_BYTES
    ) {
      const active = snapshot.alarms.alarmEvents.filter((e) => e && e.state !== 'CLEARED');
      let cleared = snapshot.alarms.alarmEvents.filter((e) => e && e.state === 'CLEARED');
      while (cleared.length > 0) {
        cleared = cleared.slice(0, Math.floor(cleared.length / 2));
        snapshot.alarms.alarmEvents = [...active, ...cleared];
        if (Buffer.byteLength(JSON.stringify(snapshot), 'utf8') <= MAX_SNAPSHOT_TARGET_BYTES) {
          break;
        }
      }
    }

    // 3. Trim recipe values/recipes if still oversized
    if (
      snapshot.recipes &&
      Buffer.byteLength(JSON.stringify(snapshot), 'utf8') > MAX_SNAPSHOT_TARGET_BYTES
    ) {
      snapshot.recipes = { templates: [], parameters: [], recipes: [], values: [] };
    }

    return snapshot;
  }

  // ── StateReplicationPort ────────────────────────────────────────────────────

  /**
   * Capture a strictly bounded, IEC 62443-safe full state snapshot for Primary -> Standby WAL replication.
   * NEVER queries or transmits password_hash, salts, API keys, or secrets.
   */
  async function captureSnapshot({ projectId } = {}) {
    const pid = resolveProjectId(projectId);
    lastSnapshotVersion += 1;
    const capturedAtMs = Date.now();
    const tagFrame = pid ? captureTagFrame(pid) : null;
    const alarms = captureAlarms(pid);
    const rbacSessions = captureRbacSessions(pid);
    const tagRegistry = captureTagRegistry(pid);
    const historianSamples = captureHistorianSamples(pid, { limit: MAX_HISTORIAN_SNAPSHOT_ROWS });
    const recipes = captureRecipes(pid);

    return enforceSnapshotByteBudget({
      version: lastSnapshotVersion,
      projectId: pid,
      capturedAtMs,
      tagFrame,
      alarms,
      rbacSessions,
      tagRegistry,
      historianSamples,
      recipes,
    });
  }

  async function applySnapshot(snapshot, { projectId } = {}) {
    if (!snapshot || typeof snapshot !== 'object') {
      return { ok: false, reason: 'invalid_snapshot' };
    }
    const pid = resolveProjectId(projectId || snapshot.projectId);
    let tagApplied = false;
    if (snapshot.tagFrame) {
      tagApplied = applyTagFrame(pid, snapshot.tagFrame);
    }
    const alarmsApplied = applyAlarms(snapshot.alarms);
    const sessionsApplied = applyRbacSessions(snapshot.rbacSessions, pid);
    // Apply tagRegistry BEFORE historianSamples so local tag_id remapping by (project_id, tag_name) has full metadata
    const tagRegistryApplied = applyTagRegistry(snapshot.tagRegistry, pid);
    const histRes = applyHistorianSamples(snapshot.historianSamples, pid, snapshot.tagRegistry);
    const recipeRes = applyRecipes(snapshot.recipes, pid);

    return {
      ok: true,
      tagApplied,
      alarmsApplied,
      sessionsApplied,
      tagRegistryApplied,
      historianSamplesApplied: histRes.inserted,
      historianSamplesDuplicates: histRes.duplicates,
      recipesApplied: recipeRes.applied,
    };
  }

  /**
   * Capture chronological incremental deltas since `cursor` (last replicated historian sample id).
   * Emits `{ kind: 'historian', cursor, payload: { projectId, samples, tagRegistry } }` when new
   * historian samples exist, plus `{ kind: 'state_snapshot', cursor, payload: snapshot }`, enabling
   * Store-and-Forward spool and Cloud Async Sync to drain chronological deltas with zero gaps.
   * IEC 62443: NEVER queries or includes password_hash, salts, secrets, API keys, or private keys.
   */
  async function getDeltaSince(cursor = 0, { projectId, limit, includeSnapshot = true } = {}) {
    const pid = resolveProjectId(projectId);
    const db = runtimeDb?.db;
    const rawCursor = cursor && typeof cursor === 'object'
      ? Number(cursor.historianId ?? cursor.lastId ?? cursor.cursor ?? 0)
      : Number(cursor || 0);
    const afterId = Number.isFinite(rawCursor) && rawCursor > 0 ? Math.floor(rawCursor) : 0;

    const items = [];
    const hasHistorianTable = Boolean(db && safeTableExists(db, 'ngx_mod_historian_samples'));
    let nextCursor = afterId;
    let hasMore = false;

    if (hasHistorianTable) {
      const safeLimit = Number.isInteger(limit) && limit > 0
        ? Math.min(limit, MAX_HISTORIAN_DELTA_ROWS)
        : MAX_HISTORIAN_DELTA_ROWS;
      const fetched = captureHistorianSamples(pid, { afterId, limit: safeLimit + 1 });
      hasMore = fetched.length > safeLimit;
      const samples = hasMore ? fetched.slice(0, safeLimit) : fetched;

      if (samples.length > 0) {
        const lastSampleId = Number(samples[samples.length - 1].id);
        if (Number.isFinite(lastSampleId) && lastSampleId > nextCursor) {
          nextCursor = lastSampleId;
        }

        const allRegistry = captureTagRegistry(pid);
        const referencedTags = new Set(samples.map((s) => `${s.project_id}\0${s.tag_name}`));
        const bundledRegistry = allRegistry.filter((t) => referencedTags.has(`${t.project_id}\0${t.tag_name}`));

        items.push({
          kind: 'historian',
          cursor: nextCursor,
          payload: {
            projectId: pid,
            samples,
            tagRegistry: bundledRegistry,
          },
        });
      }
    } else {
      deltaSequence = Math.max(deltaSequence + 1, afterId + 1);
      nextCursor = deltaSequence;
    }

    if (includeSnapshot !== false) {
      const snapshot = await captureSnapshot({ projectId: pid });
      items.push({
        kind: 'state_snapshot',
        cursor: nextCursor,
        payload: snapshot,
      });
    }

    return {
      items,
      nextCursor,
      hasMore,
    };
  }

  /**
   * Apply a batch of replicated or spooled delta items idempotently into local runtime state & SQLite.
   * Fail-safe & observable: unrecognized delta kinds or missing payloads NEVER falsely increment `applied`;
   * they increment `skipped` instead so silent data drops cannot occur.
   */
  async function applyDeltaBatch(batch, { projectId } = {}) {
    const list = Array.isArray(batch)
      ? batch
      : (Array.isArray(batch?.items) ? batch.items : []);
    let applied = 0;
    let skipped = 0;

    for (const entry of list) {
      if (!entry || typeof entry !== 'object') {
        skipped += 1;
        continue;
      }

      if (entry.kind === 'state_snapshot' && entry.payload) {
        const res = await applySnapshot(entry.payload, { projectId });
        if (res.ok) applied += 1;
        else skipped += 1;
        continue;
      }

      if (entry.kind === 'telemetry' && entry.payload?.tagFrame) {
        if (applyTagFrame(projectId || entry.payload.projectId, entry.payload.tagFrame)) {
          applied += 1;
        } else {
          skipped += 1;
        }
        continue;
      }

      if (entry.kind === 'alarm' && entry.payload) {
        const alarmsObj = (entry.payload.alarmEvents || entry.payload.alarmRules)
          ? entry.payload
          : { alarmEvents: [entry.payload] };
        if (applyAlarms(alarmsObj) > 0) applied += 1;
        else skipped += 1;
        continue;
      }

      if (entry.kind === 'tag_registry' && entry.payload) {
        const pid = resolveProjectId(projectId || entry.payload.projectId);
        if (applyTagRegistry(entry.payload, pid) > 0) applied += 1;
        else skipped += 1;
        continue;
      }

      if (entry.kind === 'historian' && entry.payload) {
        const pid = resolveProjectId(projectId || entry.payload.projectId);
        const bundledRegistry = Array.isArray(entry.payload.tagRegistry)
          ? entry.payload.tagRegistry
          : (Array.isArray(entry.payload.tags) ? entry.payload.tags : null);
        const regApplied = bundledRegistry ? applyTagRegistry(bundledRegistry, pid) : 0;

        const samples = Array.isArray(entry.payload)
          ? entry.payload
          : (Array.isArray(entry.payload.samples)
              ? entry.payload.samples
              : (Array.isArray(entry.payload.historianSamples)
                  ? entry.payload.historianSamples
                  : (entry.payload.tag_name || entry.payload.tagName ? [entry.payload] : [])));

        const histRes = applyHistorianSamples(samples, pid, bundledRegistry);
        if (histRes.inserted > 0 || histRes.duplicates > 0 || regApplied > 0) {
          applied += 1;
        } else {
          skipped += 1;
        }
        continue;
      }

      if (entry.kind === 'recipe' && entry.payload) {
        const pid = resolveProjectId(projectId || entry.payload.projectId);
        const recRes = applyRecipes(entry.payload, pid);
        if (recRes.applied > 0) applied += 1;
        else skipped += 1;
        continue;
      }

      if (entry.kind === 'audit' && entry.payload) {
        await record({
          ...entry.payload,
          replayedFromSpool: true,
        });
        applied += 1;
        continue;
      }

      // Unrecognized delta kind or missing payload: NEVER falsely claim applied!
      skipped += 1;
    }

    return { ok: true, applied, skipped };
  }

  // ── DeviceOwnershipHookPort ─────────────────────────────────────────────────

  async function onOwnershipChanged(event = {}) {
    const pid = resolveProjectId(event.projectId);
    if (commManager && typeof commManager.reconcileOwnership === 'function') {
      try {
        await commManager.reconcileOwnership(pid, event);
      } catch {
        // Never allow commManager hook errors to crash coordinator loop
      }
    }
  }

  async function getDeviceIds({ projectId } = {}) {
    const pid = resolveProjectId(projectId);
    const ids = new Set();

    if (typeof getProjectComm === 'function' && pid) {
      try {
        const comm = await getProjectComm(pid);
        for (const dev of normalizeCommDevices(comm)) {
          if (dev?.id) ids.add(String(dev.id));
        }
      } catch {
        // Ignore project comm lookup failures
      }
    }

    if (commManager?.sessions && typeof commManager.sessions.values === 'function') {
      for (const session of commManager.sessions.values()) {
        if (Array.isArray(session?.config?.devices)) {
          for (const dev of session.config.devices) {
            if (dev?.id) ids.add(String(dev.id));
          }
        }
      }
    }

    return [...ids].sort();
  }

  // ── AuditPort ───────────────────────────────────────────────────────────────

  async function record(entry = {}) {
    const tsMs = Number.isFinite(Number(entry.tsMs)) ? Number(entry.tsMs) : Date.now();
    const pid = resolveProjectId(entry.projectId);
    const item = {
      tsMs,
      timestamp: new Date(tsMs).toISOString(),
      projectId: pid,
      category: String(entry.category || 'REDUNDANCY'),
      severity: String(entry.severity || 'info'),
      action: String(entry.action || 'REDUNDANCY_EVENT'),
      actor: String(entry.actor || 'system'),
      nodeId: entry.nodeId ? String(entry.nodeId) : null,
      detail: String(entry.detail || ''),
      metadata: entry.metadata && typeof entry.metadata === 'object' ? entry.metadata : null,
    };

    auditEvents.unshift(item);
    if (auditEvents.length > MAX_AUDIT_RING_SIZE) {
      auditEvents.length = MAX_AUDIT_RING_SIZE;
    }

    if (tagBus && typeof tagBus.emitEvent === 'function' && pid) {
      try {
        tagBus.emitEvent(pid, {
          category: item.category,
          severity: item.severity,
          action: item.action,
          actor: item.actor,
          source: 'redundancy',
          target: item.nodeId || pid,
          detail: item.detail,
          metadata: item.metadata,
        });
      } catch {
        // Ignore audit bus errors
      }
    } else if (typeof onAudit === 'function') {
      try {
        onAudit(item.action, item.detail, item);
      } catch {
        // Ignore host audit errors
      }
    }

    return { ok: true };
  }

  function listEvents({ limit = 100, projectId = '' } = {}) {
    const safeLimit = Number.isInteger(limit) && limit > 0 ? Math.min(limit, MAX_AUDIT_RING_SIZE) : 100;
    const filterPid = String(projectId || '').trim();
    if (filterPid) {
      return auditEvents.filter((ev) => ev.projectId === filterPid).slice(0, safeLimit);
    }
    return auditEvents.slice(0, safeLimit);
  }

  // ── Local Health Signal Collection ──────────────────────────────────────────

  async function collectHealthSignals({
    projectId,
    dbTopology = 'local-sqlite-replicated',
    syncLinkHealthy = true,
    syncLinkConfigured = false,
    plantLinkHealthy = true,
  } = {}) {
    const pid = resolveProjectId(projectId);

    // 1. PLC reachability metrics via commManager.getHealthMetrics or tagBus snapshot
    let configuredDeviceCount = 0;
    let plcReachabilityRatio = null;

    if (commManager && typeof commManager.getHealthMetrics === 'function') {
      try {
        const metrics = await commManager.getHealthMetrics(pid);
        if (metrics && typeof metrics === 'object') {
          configuredDeviceCount = Number(metrics.configuredDeviceCount ?? metrics.totalDevices ?? 0);
          const desiredDeviceCount = Number(metrics.desiredDeviceCount ?? 0);
          // Guard strictly against Number(null) === 0 (standby nodes intentionally report plcReachabilityRatio: null!)
          if (
            metrics.plcReachabilityRatio !== null &&
            metrics.plcReachabilityRatio !== undefined &&
            Number.isFinite(Number(metrics.plcReachabilityRatio))
          ) {
            plcReachabilityRatio = Number(metrics.plcReachabilityRatio);
          } else if (desiredDeviceCount > 0) {
            const connected = metrics.connectedDeviceCount ?? metrics.connectedDevices;
            if (connected !== null && connected !== undefined && Number.isFinite(Number(connected))) {
              plcReachabilityRatio = Number(connected) / desiredDeviceCount;
            }
          }
        }
      } catch {
        // Fallback below
      }
    } else if (tagBus && typeof tagBus.getLiveSnapshot === 'function' && pid) {
      try {
        const snap = tagBus.getLiveSnapshot(pid);
        const enabledDevices = Array.isArray(snap?.devices)
          ? snap.devices.filter((d) => d && d.enabled !== false)
          : [];
        configuredDeviceCount = enabledDevices.length;
        if (configuredDeviceCount > 0) {
          const connected = enabledDevices.filter((d) => d.state === 'connected').length;
          plcReachabilityRatio = connected / configuredDeviceCount;
        }
      } catch {
        // Ignore snapshot errors
      }
    }

    // 2. Database health check (SQLite quick SELECT 1 + lightweight 1s-bounded PG SELECT 1 when shared-postgres)
    let dbHealthy = true;
    if (runtimeDb?.db && typeof runtimeDb.db.prepare === 'function') {
      try {
        runtimeDb.db.prepare('SELECT 1 AS ok').get();
      } catch {
        dbHealthy = false;
      }
    }
    if (dbHealthy && dbTopology === 'shared-postgres' && pgRuntime) {
      const pgCheckFn =
        typeof pgRuntime.query === 'function'
          ? () => pgRuntime.query('SELECT 1')
          : (typeof pgRuntime.pool?.query === 'function'
              ? () => pgRuntime.pool.query('SELECT 1')
              : (typeof pgRuntime.health === 'function'
                  ? async () => {
                      const h = await pgRuntime.health();
                      if (!h?.ok) throw new Error('pg_unhealthy');
                    }
                  : null));
      if (pgCheckFn) {
        let pgTimer = null;
        try {
          await Promise.race([
            pgCheckFn(),
            new Promise((_, reject) => {
              pgTimer = setTimeout(() => reject(new Error('pg_health_timeout')), 1000);
              pgTimer.unref?.();
            }),
          ]);
        } catch {
          dbHealthy = false;
        } finally {
          if (pgTimer) clearTimeout(pgTimer);
        }
      }
    }

    // 3. Disk usage ratio via fs.statfs(dataDir)
    let diskUsedRatio = null;
    if (dataDir && typeof fs.statfs === 'function') {
      try {
        const st = await fs.statfs(dataDir);
        const total = Number(st.blocks);
        const avail = Number(st.bavail);
        if (Number.isFinite(total) && total > 0 && Number.isFinite(avail)) {
          diskUsedRatio = Math.max(0, Math.min(1, 1 - avail / total));
        }
      } catch {
        diskUsedRatio = null;
      }
    }

    // 4. Event loop lag probe
    let eventLoopLagMs = 0;
    if (elMonitor) {
      try {
        const p99Ns = Number(elMonitor.percentile(99));
        if (Number.isFinite(p99Ns) && p99Ns >= 0) {
          eventLoopLagMs = Math.round((p99Ns / 1e6) * 100) / 100;
        }
        elMonitor.reset();
      } catch {
        eventLoopLagMs = 0;
      }
    }

    return {
      processHealthy: true,
      plantLinkHealthy,
      syncLinkHealthy,
      syncLinkConfigured,
      configuredDeviceCount,
      plcReachabilityRatio,
      dbHealthy,
      dbTopology,
      diskUsedRatio,
      eventLoopLagMs,
      loadedModuleCount: modules instanceof Map ? modules.size : 0,
    };
  }

  function close() {
    if (elMonitor) {
      try {
        elMonitor.disable();
      } catch {
        // Ignore cleanup errors
      }
      elMonitor = null;
    }
  }

  return {
    // StateReplicationPort
    captureSnapshot,
    applySnapshot,
    getDeltaSince,
    applyDeltaBatch,
    // DeviceOwnershipHookPort
    onOwnershipChanged,
    getDeviceIds,
    // AuditPort
    record,
    listEvents,
    // Health & Lifecycle
    collectHealthSignals,
    close,
  };
}
