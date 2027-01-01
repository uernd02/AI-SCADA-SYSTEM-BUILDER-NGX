// SQLite repository for ISA-18.2 Alarms module.
// Strictly uses runtimeDb (node:sqlite), parameterized queries, indexed, paginated, ZERO artificial limits.

const ALARMS_SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS ngx_mod_alarm_rules (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  name TEXT NOT NULL,
  tag_name TEXT NOT NULL,
  device_id TEXT,
  operator TEXT NOT NULL,
  threshold_json TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'high',
  deadband REAL NOT NULL DEFAULT 0,
  delay_seconds REAL NOT NULL DEFAULT 0,
  acknowledge_required INTEGER NOT NULL DEFAULT 1,
  enabled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ngx_mod_alarm_rules_proj_enabled
  ON ngx_mod_alarm_rules (project_id, enabled);

CREATE INDEX IF NOT EXISTS idx_ngx_mod_alarm_rules_proj_tag
  ON ngx_mod_alarm_rules (project_id, tag_name);

CREATE TABLE IF NOT EXISTS ngx_mod_alarm_events (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  rule_id TEXT NOT NULL,
  rule_name TEXT NOT NULL,
  tag_name TEXT NOT NULL,
  device_name TEXT,
  severity TEXT NOT NULL,
  state TEXT NOT NULL,
  trigger_value TEXT,
  threshold_text TEXT,
  raised_at_ms INTEGER NOT NULL,
  cleared_at_ms INTEGER,
  ack_at_ms INTEGER,
  ack_by TEXT,
  ack_comment TEXT,
  shelved_until_ms INTEGER,
  shelve_comment TEXT
);

CREATE INDEX IF NOT EXISTS idx_ngx_mod_alarm_events_proj_state_raised
  ON ngx_mod_alarm_events (project_id, state, raised_at_ms DESC);

CREATE INDEX IF NOT EXISTS idx_ngx_mod_alarm_events_proj_rule_state
  ON ngx_mod_alarm_events (project_id, rule_id, state);

CREATE INDEX IF NOT EXISTS idx_ngx_mod_alarm_events_proj_raised
  ON ngx_mod_alarm_events (project_id, raised_at_ms DESC);
`;

function parseThresholdJson(raw) {
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function mapRuleRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    name: String(row.name),
    tagName: String(row.tag_name),
    deviceId: row.device_id ? String(row.device_id) : null,
    operator: String(row.operator),
    threshold: parseThresholdJson(row.threshold_json),
    thresholdJson: String(row.threshold_json),
    severity: String(row.severity || 'high'),
    deadband: Number(row.deadband || 0),
    delaySeconds: Number(row.delay_seconds || 0),
    acknowledgeRequired: Number(row.acknowledge_required) !== 0,
    enabled: Number(row.enabled) !== 0,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapEventRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    ruleId: String(row.rule_id),
    ruleName: String(row.rule_name),
    tagName: String(row.tag_name),
    deviceName: row.device_name ? String(row.device_name) : '',
    severity: String(row.severity || 'high'),
    state: String(row.state),
    triggerValue: row.trigger_value !== null && row.trigger_value !== undefined ? String(row.trigger_value) : null,
    thresholdText: row.threshold_text ? String(row.threshold_text) : '',
    raisedAtMs: Number(row.raised_at_ms),
    clearedAtMs: row.cleared_at_ms !== null && row.cleared_at_ms !== undefined ? Number(row.cleared_at_ms) : null,
    ackAtMs: row.ack_at_ms !== null && row.ack_at_ms !== undefined ? Number(row.ack_at_ms) : null,
    ackBy: row.ack_by ? String(row.ack_by) : null,
    ackComment: row.ack_comment ? String(row.ack_comment) : null,
    shelvedUntilMs: row.shelved_until_ms !== null && row.shelved_until_ms !== undefined ? Number(row.shelved_until_ms) : null,
    shelveComment: row.shelve_comment ? String(row.shelve_comment) : null,
  };
}

/**
 * Create the ISA-18.2 Alarms SQLite repository.
 *
 * @param {any} runtimeDb
 */
export function createAlarmsRepository(runtimeDb) {
  if (!runtimeDb || !runtimeDb.db) {
    throw new Error('createAlarmsRepository requires an initialized runtimeDb.');
  }

  runtimeDb.exec(ALARMS_SCHEMA_DDL);
  const { db, runInTx } = runtimeDb;

  // Rule statements
  const selectRuleByIdStmt = db.prepare(`
    SELECT * FROM ngx_mod_alarm_rules WHERE project_id = ? AND id = ?
  `);

  const selectEnabledRulesStmt = db.prepare(`
    SELECT * FROM ngx_mod_alarm_rules
    WHERE project_id = ? AND enabled = 1
    ORDER BY created_at ASC, id ASC
  `);

  const insertRuleStmt = db.prepare(`
    INSERT INTO ngx_mod_alarm_rules (
      id, project_id, name, tag_name, device_id, operator, threshold_json,
      severity, deadband, delay_seconds, acknowledge_required, enabled,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const upsertConfigRuleStmt = db.prepare(`
    INSERT INTO ngx_mod_alarm_rules (
      id, project_id, name, tag_name, device_id, operator, threshold_json,
      severity, deadband, delay_seconds, acknowledge_required, enabled,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      tag_name = excluded.tag_name,
      device_id = COALESCE(excluded.device_id, ngx_mod_alarm_rules.device_id),
      operator = excluded.operator,
      threshold_json = excluded.threshold_json,
      severity = excluded.severity,
      deadband = excluded.deadband,
      delay_seconds = excluded.delay_seconds,
      acknowledge_required = excluded.acknowledge_required,
      updated_at = excluded.updated_at
  `);

  const updateRuleStmt = db.prepare(`
    UPDATE ngx_mod_alarm_rules
    SET name = ?, tag_name = ?, device_id = ?, operator = ?, threshold_json = ?,
        severity = ?, deadband = ?, delay_seconds = ?, acknowledge_required = ?,
        enabled = ?, updated_at = ?
    WHERE project_id = ? AND id = ?
  `);

  const setRuleEnabledStmt = db.prepare(`
    UPDATE ngx_mod_alarm_rules
    SET enabled = ?, updated_at = ?
    WHERE project_id = ? AND id = ?
  `);

  const deleteRuleStmt = db.prepare(`
    DELETE FROM ngx_mod_alarm_rules WHERE project_id = ? AND id = ?
  `);

  const countRulesStmt = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN enabled = 1 THEN 1 ELSE 0 END) AS enabled_count
    FROM ngx_mod_alarm_rules
    WHERE project_id = ?
  `);

  // Event statements
  const selectEventByIdStmt = db.prepare(`
    SELECT * FROM ngx_mod_alarm_events WHERE project_id = ? AND id = ?
  `);

  const selectActiveEventsStmt = db.prepare(`
    SELECT * FROM ngx_mod_alarm_events
    WHERE project_id = ? AND state IN ('ACTIVE_UNACK', 'ACTIVE_ACK', 'SHELVED')
    ORDER BY raised_at_ms DESC
  `);

  const selectExpiredShelvedStmt = db.prepare(`
    SELECT * FROM ngx_mod_alarm_events
    WHERE project_id = ? AND state = 'SHELVED' AND shelved_until_ms IS NOT NULL AND shelved_until_ms <= ?
  `);

  const selectAllExpiredShelvedStmt = db.prepare(`
    SELECT * FROM ngx_mod_alarm_events
    WHERE state = 'SHELVED' AND shelved_until_ms IS NOT NULL AND shelved_until_ms <= ?
  `);

  const insertEventStmt = db.prepare(`
    INSERT INTO ngx_mod_alarm_events (
      id, project_id, rule_id, rule_name, tag_name, device_name, severity, state,
      trigger_value, threshold_text, raised_at_ms, cleared_at_ms, ack_at_ms,
      ack_by, ack_comment, shelved_until_ms, shelve_comment
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const clearEventStmt = db.prepare(`
    UPDATE ngx_mod_alarm_events
    SET state = 'CLEARED', cleared_at_ms = ?, shelved_until_ms = NULL
    WHERE project_id = ? AND id = ? AND state != 'CLEARED'
  `);

  const clearActiveEventsByRuleStmt = db.prepare(`
    UPDATE ngx_mod_alarm_events
    SET state = 'CLEARED', cleared_at_ms = ?, shelved_until_ms = NULL
    WHERE project_id = ? AND rule_id = ? AND state IN ('ACTIVE_UNACK', 'ACTIVE_ACK', 'SHELVED')
  `);

  const ackEventStmt = db.prepare(`
    UPDATE ngx_mod_alarm_events
    SET state = CASE WHEN state = 'ACTIVE_UNACK' THEN 'ACTIVE_ACK' ELSE state END,
        ack_at_ms = ?,
        ack_by = ?,
        ack_comment = ?
    WHERE project_id = ? AND id = ?
  `);

  const shelveEventStmt = db.prepare(`
    UPDATE ngx_mod_alarm_events
    SET state = 'SHELVED',
        shelved_until_ms = ?,
        shelve_comment = ?
    WHERE project_id = ? AND id = ? AND state IN ('ACTIVE_UNACK', 'ACTIVE_ACK', 'SHELVED')
  `);

  const unshelveEventStmt = db.prepare(`
    UPDATE ngx_mod_alarm_events
    SET state = ?,
        shelved_until_ms = NULL,
        shelve_comment = NULL
    WHERE project_id = ? AND id = ? AND state = 'SHELVED'
  `);

  const countActiveSummaryStmt = db.prepare(`
    SELECT
      SUM(CASE WHEN state IN ('ACTIVE_UNACK', 'ACTIVE_ACK', 'SHELVED') THEN 1 ELSE 0 END) AS active_total,
      SUM(CASE WHEN state = 'ACTIVE_UNACK' THEN 1 ELSE 0 END) AS unack_count,
      SUM(CASE WHEN state = 'ACTIVE_ACK' THEN 1 ELSE 0 END) AS ack_count,
      SUM(CASE WHEN state = 'SHELVED' THEN 1 ELSE 0 END) AS shelved_count,
      SUM(CASE WHEN state IN ('ACTIVE_UNACK', 'ACTIVE_ACK', 'SHELVED') AND severity = 'critical' THEN 1 ELSE 0 END) AS crit_count,
      SUM(CASE WHEN state IN ('ACTIVE_UNACK', 'ACTIVE_ACK', 'SHELVED') AND severity = 'high' THEN 1 ELSE 0 END) AS high_count,
      SUM(CASE WHEN state IN ('ACTIVE_UNACK', 'ACTIVE_ACK', 'SHELVED') AND severity = 'medium' THEN 1 ELSE 0 END) AS med_count,
      SUM(CASE WHEN state IN ('ACTIVE_UNACK', 'ACTIVE_ACK', 'SHELVED') AND severity = 'low' THEN 1 ELSE 0 END) AS low_count,
      SUM(CASE WHEN state = 'CLEARED' THEN 1 ELSE 0 END) AS history_total
    FROM ngx_mod_alarm_events
    WHERE project_id = ?
  `);

  const selectRuleTagStatusStmt = db.prepare(`
    SELECT tag_name, enabled
    FROM ngx_mod_alarm_rules
    WHERE project_id = ?
  `);

  const countClearedHistoryStmt = db.prepare(`
    SELECT COUNT(*) AS cnt
    FROM ngx_mod_alarm_events
    WHERE project_id = ? AND state = 'CLEARED'
  `);

  function getRuleById(projectId, ruleId) {
    const row = selectRuleByIdStmt.get(String(projectId), String(ruleId));
    return mapRuleRow(row);
  }

  function listEnabledRules(projectId) {
    const rows = selectEnabledRulesStmt.all(String(projectId));
    return rows.map(mapRuleRow);
  }

  function listRules(projectId, { q = '', severity = '', enabled = '', page = 1, limit = 100, isTagAllowed = null } = {}) {
    const pid = String(projectId || '').trim();
    const where = ['project_id = ?'];
    const params = [pid];

    const search = String(q || '').trim();
    if (search) {
      const like = `%${search}%`;
      where.push('(name LIKE ? OR tag_name LIKE ? OR operator LIKE ? OR severity LIKE ?)');
      params.push(like, like, like, like);
    }

    const sev = String(severity || '').trim().toLowerCase();
    if (sev) {
      where.push('severity = ?');
      params.push(sev);
    }

    if (enabled === '1' || enabled === 'true' || enabled === true) {
      where.push('enabled = 1');
    } else if (enabled === '0' || enabled === 'false' || enabled === false) {
      where.push('enabled = 0');
    }

    const whereSql = where.join(' AND ');
    const safeLimit = Number.isInteger(Number(limit)) && Number(limit) > 0 ? Number(limit) : 100;

    if (typeof isTagAllowed === 'function') {
      const allRows = db.prepare(`
        SELECT * FROM ngx_mod_alarm_rules
        WHERE ${whereSql}
        ORDER BY enabled DESC, updated_at DESC, name ASC
      `).all(...params);
      const filtered = allRows.filter((row) => isTagAllowed(String(row.tag_name)));
      const total = filtered.length;
      const totalPages = Math.max(1, Math.ceil(total / safeLimit));
      const safePage = Math.min(Math.max(1, Number.isInteger(Number(page)) ? Number(page) : 1), totalPages);
      const offset = (safePage - 1) * safeLimit;
      const pageRows = filtered.slice(offset, offset + safeLimit);

      return {
        items: pageRows.map(mapRuleRow),
        total,
        page: safePage,
        limit: safeLimit,
        totalPages,
        startIndex: total === 0 ? 0 : offset + 1,
        endIndex: total === 0 ? 0 : offset + pageRows.length,
      };
    }

    const countRow = db.prepare(`SELECT COUNT(*) AS cnt FROM ngx_mod_alarm_rules WHERE ${whereSql}`).get(...params);
    const total = Number(countRow?.cnt || 0);

    const totalPages = Math.max(1, Math.ceil(total / safeLimit));
    const safePage = Math.min(Math.max(1, Number.isInteger(Number(page)) ? Number(page) : 1), totalPages);
    const offset = (safePage - 1) * safeLimit;

    const rows = db.prepare(`
      SELECT * FROM ngx_mod_alarm_rules
      WHERE ${whereSql}
      ORDER BY enabled DESC, updated_at DESC, name ASC
      LIMIT ? OFFSET ?
    `).all(...params, safeLimit, offset);

    return {
      items: rows.map(mapRuleRow),
      total,
      page: safePage,
      limit: safeLimit,
      totalPages,
      startIndex: total === 0 ? 0 : offset + 1,
      endIndex: total === 0 ? 0 : offset + rows.length,
    };
  }

  function createRule(rule) {
    insertRuleStmt.run(
      rule.id,
      rule.projectId,
      rule.name,
      rule.tagName,
      rule.deviceId ?? null,
      rule.operator,
      rule.thresholdJson,
      rule.severity,
      Number(rule.deadband || 0),
      Number(rule.delaySeconds || 0),
      rule.acknowledgeRequired ? 1 : 0,
      rule.enabled ? 1 : 0,
      rule.createdAt,
      rule.updatedAt
    );
    return getRuleById(rule.projectId, rule.id);
  }

  function bulkCreateRules(rules) {
    return runInTx(() => rules.map((r) => createRule(r)));
  }

  function upsertRulesFromConfig(rules) {
    return runInTx(() => {
      let count = 0;
      for (const r of rules) {
        upsertConfigRuleStmt.run(
          r.id,
          r.projectId,
          r.name,
          r.tagName,
          r.deviceId ?? null,
          r.operator,
          r.thresholdJson,
          r.severity,
          Number(r.deadband || 0),
          Number(r.delaySeconds || 0),
          r.acknowledgeRequired ? 1 : 0,
          r.enabled ? 1 : 0,
          r.createdAt,
          r.updatedAt
        );
        count += 1;
      }
      return count;
    });
  }

  function updateRule(projectId, ruleId, nextRule) {
    updateRuleStmt.run(
      nextRule.name,
      nextRule.tagName,
      nextRule.deviceId ?? null,
      nextRule.operator,
      nextRule.thresholdJson,
      nextRule.severity,
      Number(nextRule.deadband || 0),
      Number(nextRule.delaySeconds || 0),
      nextRule.acknowledgeRequired ? 1 : 0,
      nextRule.enabled ? 1 : 0,
      nextRule.updatedAt,
      String(projectId),
      String(ruleId)
    );
    return getRuleById(projectId, ruleId);
  }

  function bulkSetRulesEnabled(projectId, ruleIds, enabled, updatedAt) {
    return runInTx(() => {
      let updated = 0;
      const flag = enabled ? 1 : 0;
      for (const id of ruleIds) {
        const res = setRuleEnabledStmt.run(flag, updatedAt, String(projectId), String(id));
        if (Number(res?.changes || 0) > 0) updated += 1;
      }
      return updated;
    });
  }

  function deleteRule(projectId, ruleId) {
    const res = deleteRuleStmt.run(String(projectId), String(ruleId));
    return Number(res?.changes || 0) > 0;
  }

  // Event operations
  function getEventById(projectId, eventId) {
    const row = selectEventByIdStmt.get(String(projectId), String(eventId));
    return mapEventRow(row);
  }

  function listActiveEventsMap(projectId) {
    const rows = selectActiveEventsStmt.all(String(projectId));
    const map = new Map();
    for (const row of rows) {
      const ev = mapEventRow(row);
      if (ev && !map.has(ev.ruleId)) {
        map.set(ev.ruleId, ev);
      }
    }
    return map;
  }

  function insertEvent(event) {
    insertEventStmt.run(
      event.id,
      event.projectId,
      event.ruleId,
      event.ruleName,
      event.tagName,
      event.deviceName || null,
      event.severity,
      event.state,
      event.triggerValue ?? null,
      event.thresholdText || null,
      Number(event.raisedAtMs),
      event.clearedAtMs ?? null,
      event.ackAtMs ?? null,
      event.ackBy ?? null,
      event.ackComment ?? null,
      event.shelvedUntilMs ?? null,
      event.shelveComment ?? null
    );
    return getEventById(event.projectId, event.id);
  }

  function clearEvent(projectId, eventId, clearedAtMs) {
    clearEventStmt.run(Number(clearedAtMs), String(projectId), String(eventId));
    return getEventById(projectId, eventId);
  }

  function clearActiveEventsByRule(projectId, ruleId, clearedAtMs) {
    const res = clearActiveEventsByRuleStmt.run(Number(clearedAtMs), String(projectId), String(ruleId));
    return Number(res?.changes || 0);
  }

  function ackEvent(projectId, eventId, { ackAtMs, ackBy, ackComment }) {
    ackEventStmt.run(
      Number(ackAtMs),
      String(ackBy || 'operator'),
      String(ackComment),
      String(projectId),
      String(eventId)
    );
    return getEventById(projectId, eventId);
  }

  function shelveEvent(projectId, eventId, { shelvedUntilMs, shelveComment }) {
    shelveEventStmt.run(
      Number(shelvedUntilMs),
      String(shelveComment),
      String(projectId),
      String(eventId)
    );
    return getEventById(projectId, eventId);
  }

  function unshelveEvent(projectId, eventId, nextState) {
    unshelveEventStmt.run(String(nextState), String(projectId), String(eventId));
    return getEventById(projectId, eventId);
  }

  function expireShelvedEvents(nowMs, projectId = null) {
    const ts = Number(nowMs || Date.now());
    const rows = projectId
      ? selectExpiredShelvedStmt.all(String(projectId), ts)
      : selectAllExpiredShelvedStmt.all(ts);
    if (!rows.length) return [];

    return runInTx(() => {
      const restored = [];
      for (const row of rows) {
        const ev = mapEventRow(row);
        const nextState = ev.ackAtMs ? 'ACTIVE_ACK' : 'ACTIVE_UNACK';
        unshelveEventStmt.run(nextState, ev.projectId, ev.id);
        restored.push({ ...ev, state: nextState, shelvedUntilMs: null, shelveComment: null });
      }
      return restored;
    });
  }

  function buildEventWhere(
    projectId,
    {
      state = 'active',
      severity = '',
      q = '',
      deviceNames = [],
      deviceTagNames = [],
      tags = [],
      fromMs = null,
      toMs = null,
    } = {}
  ) {
    const where = ['project_id = ?'];
    const params = [String(projectId || '').trim()];

    const st = String(state || 'active').trim().toLowerCase();
    if (st === 'active') {
      where.push("state IN ('ACTIVE_UNACK', 'ACTIVE_ACK', 'SHELVED')");
    } else if (st === 'history' || st === 'cleared') {
      where.push("state = 'CLEARED'");
    } else if (st === 'unack' || st === 'active_unack') {
      where.push("state = 'ACTIVE_UNACK'");
    } else if (st === 'ack' || st === 'active_ack') {
      where.push("state = 'ACTIVE_ACK'");
    } else if (st === 'shelved') {
      where.push("state = 'SHELVED'");
    }
    // 'all' imposes no state filter

    const sev = String(severity || '').trim().toLowerCase();
    if (sev) {
      where.push('severity = ?');
      params.push(sev);
    }

    const search = String(q || '').trim();
    if (search) {
      const like = `%${search}%`;
      where.push('(rule_name LIKE ? OR tag_name LIKE ? OR device_name LIKE ? OR ack_comment LIKE ? OR shelve_comment LIKE ?)');
      params.push(like, like, like, like, like);
    }

    const cleanDeviceNames = Array.isArray(deviceNames)
      ? [...new Set(deviceNames.map((v) => String(v || '').trim()).filter(Boolean))]
      : [];
    const cleanDeviceTagNames = Array.isArray(deviceTagNames)
      ? [...new Set(deviceTagNames.map((v) => String(v || '').trim()).filter(Boolean))]
      : [];

    if (cleanDeviceNames.length > 0 && cleanDeviceTagNames.length > 0) {
      const devPlaceholders = cleanDeviceNames.map(() => '?').join(', ');
      const tagPlaceholders = cleanDeviceTagNames.map(() => '?').join(', ');
      where.push(`(device_name IN (${devPlaceholders}) OR tag_name IN (${tagPlaceholders}))`);
      params.push(...cleanDeviceNames, ...cleanDeviceTagNames);
    } else if (cleanDeviceNames.length > 0) {
      const devPlaceholders = cleanDeviceNames.map(() => '?').join(', ');
      where.push(`device_name IN (${devPlaceholders})`);
      params.push(...cleanDeviceNames);
    } else if (cleanDeviceTagNames.length > 0) {
      const tagPlaceholders = cleanDeviceTagNames.map(() => '?').join(', ');
      where.push(`tag_name IN (${tagPlaceholders})`);
      params.push(...cleanDeviceTagNames);
    }

    const cleanTags = Array.isArray(tags)
      ? [...new Set(tags.map((v) => String(v || '').trim()).filter(Boolean))]
      : [];
    if (cleanTags.length > 0) {
      const tagPlaceholders = cleanTags.map(() => '?').join(', ');
      where.push(`tag_name IN (${tagPlaceholders})`);
      params.push(...cleanTags);
    }

    if (fromMs !== null && fromMs !== undefined && fromMs !== '') {
      const numFrom = Number(fromMs);
      if (Number.isFinite(numFrom)) {
        where.push('raised_at_ms >= ?');
        params.push(numFrom);
      }
    }

    if (toMs !== null && toMs !== undefined && toMs !== '') {
      const numTo = Number(toMs);
      if (Number.isFinite(numTo)) {
        where.push('raised_at_ms <= ?');
        params.push(numTo);
      }
    }

    return { whereSql: where.join(' AND '), params };
  }

  function listEvents(
    projectId,
    {
      state = 'active',
      severity = '',
      q = '',
      deviceNames = [],
      deviceTagNames = [],
      tags = [],
      fromMs = null,
      toMs = null,
      page = 1,
      limit = 50,
      isEventAllowed = null,
    } = {}
  ) {
    const { whereSql, params } = buildEventWhere(projectId, {
      state,
      severity,
      q,
      deviceNames,
      deviceTagNames,
      tags,
      fromMs,
      toMs,
    });
    const safeLimit = Number.isInteger(Number(limit)) && Number(limit) > 0 ? Number(limit) : 50;

    const stLower = String(state || 'active').trim().toLowerCase();
    const usePriorityOrder = (
      stLower === 'active' ||
      stLower === 'unack' ||
      stLower === 'active_unack' ||
      stLower === 'ack' ||
      stLower === 'active_ack' ||
      stLower === 'shelved'
    );
    const orderSql = usePriorityOrder
      ? `CASE state WHEN 'ACTIVE_UNACK' THEN 0 WHEN 'ACTIVE_ACK' THEN 1 WHEN 'SHELVED' THEN 2 ELSE 3 END ASC,
         CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END ASC,
         raised_at_ms DESC, id ASC`
      : 'raised_at_ms DESC, id ASC';

    if (typeof isEventAllowed === 'function') {
      const allRows = db.prepare(`
        SELECT * FROM ngx_mod_alarm_events
        WHERE ${whereSql}
        ORDER BY ${orderSql}
      `).all(...params);
      const filtered = allRows.map(mapEventRow).filter((ev) => isEventAllowed(ev));
      const total = filtered.length;
      const filteredSummary = { total, critical: 0, high: 0, medium: 0, low: 0 };
      for (const ev of filtered) {
        const sev = String(ev.severity || '').trim().toLowerCase();
        if (sev === 'critical') filteredSummary.critical += 1;
        else if (sev === 'high') filteredSummary.high += 1;
        else if (sev === 'medium') filteredSummary.medium += 1;
        else if (sev === 'low') filteredSummary.low += 1;
      }

      const totalPages = Math.max(1, Math.ceil(total / safeLimit));
      const safePage = Math.min(Math.max(1, Number.isInteger(Number(page)) ? Number(page) : 1), totalPages);
      const offset = (safePage - 1) * safeLimit;
      const items = filtered.slice(offset, offset + safeLimit);

      return {
        items,
        total,
        filteredSummary,
        page: safePage,
        limit: safeLimit,
        totalPages,
        startIndex: total === 0 ? 0 : offset + 1,
        endIndex: total === 0 ? 0 : offset + items.length,
      };
    }

    const summaryRow = db.prepare(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN LOWER(severity) = 'critical' THEN 1 ELSE 0 END) AS critical,
        SUM(CASE WHEN LOWER(severity) = 'high' THEN 1 ELSE 0 END) AS high,
        SUM(CASE WHEN LOWER(severity) = 'medium' THEN 1 ELSE 0 END) AS medium,
        SUM(CASE WHEN LOWER(severity) = 'low' THEN 1 ELSE 0 END) AS low
      FROM ngx_mod_alarm_events
      WHERE ${whereSql}
    `).get(...params) || {};
    const total = Number(summaryRow.total || 0);
    const filteredSummary = {
      total,
      critical: Number(summaryRow.critical || 0),
      high: Number(summaryRow.high || 0),
      medium: Number(summaryRow.medium || 0),
      low: Number(summaryRow.low || 0),
    };

    const totalPages = Math.max(1, Math.ceil(total / safeLimit));
    const safePage = Math.min(Math.max(1, Number.isInteger(Number(page)) ? Number(page) : 1), totalPages);
    const offset = (safePage - 1) * safeLimit;

    const rows = db.prepare(`
      SELECT * FROM ngx_mod_alarm_events
      WHERE ${whereSql}
      ORDER BY ${orderSql}
      LIMIT ? OFFSET ?
    `).all(...params, safeLimit, offset);

    return {
      items: rows.map(mapEventRow),
      total,
      filteredSummary,
      page: safePage,
      limit: safeLimit,
      totalPages,
      startIndex: total === 0 ? 0 : offset + 1,
      endIndex: total === 0 ? 0 : offset + rows.length,
    };
  }

  function listEventsForExport(
    projectId,
    {
      state = 'history',
      severity = '',
      q = '',
      deviceNames = [],
      deviceTagNames = [],
      tags = [],
      fromMs = null,
      toMs = null,
      isEventAllowed = null,
      maxRows = 50_000,
    } = {}
  ) {
    const safeLimit = Math.min(50_000, Math.max(1, Number(maxRows) || 50_000));
    const { whereSql, params } = buildEventWhere(projectId, {
      state,
      severity,
      q,
      deviceNames,
      deviceTagNames,
      tags,
      fromMs,
      toMs,
    });
    const rows = db.prepare(`
      SELECT * FROM ngx_mod_alarm_events
      WHERE ${whereSql}
      ORDER BY raised_at_ms DESC
      LIMIT ?
    `).all(...params, safeLimit);
    const mapped = rows.map(mapEventRow);
    return typeof isEventAllowed === 'function' ? mapped.filter((ev) => isEventAllowed(ev)) : mapped;
  }

  function getSummaryCounts(projectId, { isTagAllowed = null } = {}) {
    const pid = String(projectId || '').trim();
    if (typeof isTagAllowed === 'function') {
      const activeRows = selectActiveEventsStmt.all(pid);
      let activeCount = 0;
      let unackCount = 0;
      let ackCount = 0;
      let shelvedCount = 0;
      const bySeverity = { critical: 0, high: 0, medium: 0, low: 0 };

      for (const row of activeRows) {
        if (!isTagAllowed(String(row.tag_name))) continue;
        activeCount += 1;
        if (row.state === 'ACTIVE_UNACK') unackCount += 1;
        else if (row.state === 'ACTIVE_ACK') ackCount += 1;
        else if (row.state === 'SHELVED') shelvedCount += 1;
        const sev = String(row.severity || 'high').toLowerCase();
        if (Object.prototype.hasOwnProperty.call(bySeverity, sev)) {
          bySeverity[sev] += 1;
        }
      }

      const histRow = countClearedHistoryStmt.get(pid);
      const ruleRows = selectRuleTagStatusStmt.all(pid);
      let rulesTotal = 0;
      let rulesEnabled = 0;
      for (const row of ruleRows) {
        if (!isTagAllowed(String(row.tag_name))) continue;
        rulesTotal += 1;
        if (Number(row.enabled) !== 0) rulesEnabled += 1;
      }

      return {
        activeCount,
        unackCount,
        ackCount,
        shelvedCount,
        bySeverity,
        historyTotal: Number(histRow?.cnt || 0),
        rulesTotal,
        rulesEnabled,
      };
    }

    const ev = countActiveSummaryStmt.get(pid) || {};
    const rl = countRulesStmt.get(pid) || {};
    return {
      activeCount: Number(ev.active_total || 0),
      unackCount: Number(ev.unack_count || 0),
      ackCount: Number(ev.ack_count || 0),
      shelvedCount: Number(ev.shelved_count || 0),
      bySeverity: {
        critical: Number(ev.crit_count || 0),
        high: Number(ev.high_count || 0),
        medium: Number(ev.med_count || 0),
        low: Number(ev.low_count || 0),
      },
      historyTotal: Number(ev.history_total || 0),
      rulesTotal: Number(rl.total || 0),
      rulesEnabled: Number(rl.enabled_count || 0),
    };
  }

  return {
    getRuleById,
    listEnabledRules,
    listRules,
    createRule,
    bulkCreateRules,
    upsertRulesFromConfig,
    updateRule,
    bulkSetRulesEnabled,
    deleteRule,
    getEventById,
    listActiveEventsMap,
    insertEvent,
    clearEvent,
    clearActiveEventsByRule,
    ackEvent,
    shelveEvent,
    unshelveEvent,
    expireShelvedEvents,
    listEvents,
    listEventsForExport,
    getSummaryCounts,
  };
}
