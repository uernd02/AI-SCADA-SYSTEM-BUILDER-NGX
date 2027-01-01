// PostgreSQL 16 ISA-18.2 Alarm Management repository for mod_alarms:
// alarm_rules, alarm_events, alarm_active_state, and alarm_suppression_log.
// 100% parameterized SQL ($1, $2, ...) — zero value interpolation.

import { randomUUID } from 'node:crypto';
import { ValidationError } from '../../domain/validators.mjs';

const VALID_OPERATORS = new Set(['gt', 'gte', 'lt', 'lte', 'eq', 'neq']);
const VALID_LIMIT_TYPES = new Set(['HIHI', 'HI', 'LO', 'LOLO', 'STATE', 'ROC', 'DEV']);
const VALID_PRIORITIES = new Set(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']);
const VALID_SUPPRESSION_ACTIONS = new Set([
  'SHELVE',
  'UNSHELVE',
  'OUT_OF_SERVICE',
  'RETURN_TO_SERVICE',
]);

const runInTx = (db, fn) => {
  if (typeof db.withTx === 'function') return db.withTx(fn);
  if (typeof db.withTransaction === 'function') return db.withTransaction(fn);
  return fn(db);
};

function toNullableNumber(val) {
  if (val === null || val === undefined) return null;
  const num = Number(val);
  return Number.isFinite(num) ? num : null;
}

function toNullableString(val) {
  if (val === null || val === undefined) return null;
  return String(val);
}

function toOptionalTrimmedString(val) {
  if (val === null || val === undefined) return null;
  const trimmed = String(val).trim();
  return trimmed.length > 0 ? trimmed : null;
}

function mapActiveStateRow(row) {
  if (!row) return null;
  return {
    ruleId: String(row.rule_id),
    activeEventId: toNullableString(row.active_event_id),
    state: String(row.state),
    suppressionState: String(row.suppression_state),
    isChattering: Boolean(row.is_chattering),
    chatterCount: Number(row.chatter_count),
    pendingSinceMs: toNullableNumber(row.pending_since_ms),
    shelvedUntilMs: toNullableNumber(row.shelved_until_ms),
    updatedAtMs: Number(row.updated_at_ms),
  };
}

function mapRuleWithStateRow(row) {
  if (!row) return null;

  const activeState =
    row.state !== null && row.state !== undefined
      ? {
          ruleId: String(row.id),
          activeEventId: toNullableString(row.active_event_id),
          state: String(row.state),
          suppressionState: String(row.suppression_state),
          isChattering: Boolean(row.is_chattering),
          chatterCount: Number(row.chatter_count),
          pendingSinceMs: toNullableNumber(row.pending_since_ms),
          shelvedUntilMs: toNullableNumber(row.shelved_until_ms),
          updatedAtMs: Number(row.state_updated_at_ms),
        }
      : null;

  return {
    id: String(row.id),
    projectId: String(row.project_id),
    tagId: Number(row.tag_id),
    ruleName: String(row.rule_name),
    alarmClass: String(row.alarm_class),
    alarmGroup: String(row.alarm_group),
    limitType: String(row.limit_type),
    operator: String(row.operator),
    thresholdNum: toNullableNumber(row.threshold_num),
    thresholdText: toNullableString(row.threshold_text),
    deadband: Number(row.deadband),
    onDelayMs: Number(row.on_delay_ms),
    offDelayMs: Number(row.off_delay_ms),
    chatterWindowSec: Number(row.chatter_window_sec),
    chatterMaxCount: Number(row.chatter_max_count),
    priority: String(row.priority),
    ackRequired: Boolean(row.ack_required),
    latching: Boolean(row.latching),
    enabled: Boolean(row.enabled),
    revision: Number(row.revision),
    updatedAtMs: Number(row.updated_at_ms),
    activeState,
  };
}

function mapEventRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    ruleId: String(row.rule_id),
    tagId: Number(row.tag_id),
    ruleNameSnapshot: String(row.rule_name_snapshot),
    alarmClass: String(row.alarm_class),
    limitType: String(row.limit_type),
    priority: String(row.priority),
    triggerValue: toNullableString(row.trigger_value),
    raisedAtMs: Number(row.raised_at_ms),
    clearedAtMs: toNullableNumber(row.cleared_at_ms),
    ackedAtMs: toNullableNumber(row.acked_at_ms),
    ackedByUserId: toNullableString(row.acked_by_user_id),
    ackNote: toNullableString(row.ack_note),
    source: String(row.source),
  };
}

function mapSuppressionLogRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    ruleId: String(row.rule_id),
    actionType: String(row.action_type),
    actorUserId: toNullableString(row.actor_user_id),
    actorNameSnapshot: String(row.actor_name_snapshot),
    reasonCode: String(row.reason_code),
    reasonText: toNullableString(row.reason_text),
    startedAtMs: Number(row.started_at_ms),
    expiresAtMs: toNullableNumber(row.expires_at_ms),
    endedAtMs: toNullableNumber(row.ended_at_ms),
  };
}

function mapActiveAlarmRow(row) {
  if (!row) return null;
  return {
    ruleId: String(row.rule_id),
    projectId: String(row.project_id),
    tagId: Number(row.tag_id),
    ruleName: String(row.rule_name),
    alarmClass: String(row.alarm_class),
    alarmGroup: String(row.alarm_group),
    limitType: String(row.limit_type),
    operator: String(row.operator),
    priority: String(row.priority),
    ackRequired: Boolean(row.ack_required),
    latching: Boolean(row.latching),
    enabled: Boolean(row.enabled),
    activeEventId: toNullableString(row.active_event_id),
    state: String(row.state),
    suppressionState: String(row.suppression_state),
    isChattering: Boolean(row.is_chattering),
    chatterCount: Number(row.chatter_count),
    pendingSinceMs: toNullableNumber(row.pending_since_ms),
    shelvedUntilMs: toNullableNumber(row.shelved_until_ms),
    updatedAtMs: Number(row.state_updated_at_ms),
    triggerValue: toNullableString(row.event_trigger_value),
    raisedAtMs: toNullableNumber(row.event_raised_at_ms),
    clearedAtMs: toNullableNumber(row.event_cleared_at_ms),
    ackedAtMs: toNullableNumber(row.event_acked_at_ms),
    ackedByUserId: toNullableString(row.event_acked_by_user_id),
    ackNote: toNullableString(row.event_ack_note),
    source: toNullableString(row.event_source),
  };
}

const SELECT_RULE_WITH_STATE = `
  SELECT
    r.*,
    s.active_event_id,
    s.state,
    s.suppression_state,
    s.is_chattering,
    s.chatter_count,
    s.pending_since_ms,
    s.shelved_until_ms,
    s.updated_at_ms AS state_updated_at_ms
  FROM alarm_rules r
  LEFT JOIN alarm_active_state s ON s.rule_id = r.id
`;

async function ensureActiveStateRowLocked(tx, ruleId, nowMs) {
  const existing = await tx.query(
    `SELECT * FROM alarm_active_state WHERE rule_id = $1 FOR UPDATE`,
    [ruleId],
  );
  if (existing.rows.length > 0) {
    return existing.rows[0];
  }

  const inserted = await tx.query(
    `
    INSERT INTO alarm_active_state (
      rule_id, active_event_id, state, suppression_state,
      is_chattering, chatter_count, pending_since_ms, shelved_until_ms, updated_at_ms
    ) VALUES ($1, NULL, 'NORMAL', 'NONE', false, 0, NULL, NULL, $2)
    ON CONFLICT (rule_id) DO NOTHING
    RETURNING *
    `,
    [ruleId, nowMs],
  );
  if (inserted.rows.length > 0) {
    return inserted.rows[0];
  }

  const locked = await tx.query(
    `SELECT * FROM alarm_active_state WHERE rule_id = $1 FOR UPDATE`,
    [ruleId],
  );
  return locked.rows[0];
}

/**
 * Create ISA-18.2 Alarm Management repository.
 *
 * @param {{ query: Function, withTx?: Function, withTransaction?: Function }} db
 */
export function createAlarmRepo(db) {
  if (!db || typeof db.query !== 'function') {
    throw new Error('createAlarmRepo requires a pgPool adapter with query().');
  }

  async function fetchRuleWithState(runner, projectId, ruleId) {
    const res = await runner.query(
      `${SELECT_RULE_WITH_STATE} WHERE r.project_id = $1 AND r.id = $2`,
      [String(projectId), String(ruleId)],
    );
    return mapRuleWithStateRow(res.rows[0]);
  }

  async function createRule(input) {
    if (!input || typeof input !== 'object') {
      throw new ValidationError('createRule requires an alarm rule payload object.', {
        code: 'INVALID_ALARM_RULE',
        field: 'input',
      });
    }

    const id = toOptionalTrimmedString(input.id) || randomUUID();
    const projectId = toOptionalTrimmedString(input.projectId ?? input.project_id);
    const tagId = Number(input.tagId ?? input.tag_id);
    const ruleName = toOptionalTrimmedString(input.ruleName ?? input.rule_name);
    const alarmClass =
      toOptionalTrimmedString(input.alarmClass ?? input.alarm_class) || 'Process';
    const alarmGroup =
      toOptionalTrimmedString(input.alarmGroup ?? input.alarm_group) || 'general';
    const limitType =
      toOptionalTrimmedString(input.limitType ?? input.limit_type) || 'HI';
    const operator = toOptionalTrimmedString(input.operator);
    const thresholdNum = toNullableNumber(
      input.thresholdNum !== undefined ? input.thresholdNum : input.threshold_num,
    );
    const thresholdText = toNullableString(
      input.thresholdText !== undefined ? input.thresholdText : input.threshold_text,
    );
    const deadband = Number(input.deadband ?? 0);
    const onDelayMs = Number(input.onDelayMs ?? input.on_delay_ms ?? 0);
    const offDelayMs = Number(input.offDelayMs ?? input.off_delay_ms ?? 0);
    const chatterWindowSec = Number(
      input.chatterWindowSec ?? input.chatter_window_sec ?? 60,
    );
    const chatterMaxCount = Number(
      input.chatterMaxCount ?? input.chatter_max_count ?? 5,
    );
    const priority = toOptionalTrimmedString(input.priority) || 'MEDIUM';
    const ackRequired =
      input.ackRequired !== undefined
        ? Boolean(input.ackRequired)
        : input.ack_required !== undefined
          ? Boolean(input.ack_required)
          : true;
    const latching = Boolean(input.latching ?? false);
    const enabled = input.enabled !== undefined ? Boolean(input.enabled) : true;
    const revision = Number(input.revision ?? 1);
    const updatedAtMs = Number(
      input.updatedAtMs ?? input.updated_at_ms ?? Date.now(),
    );

    if (!projectId) {
      throw new ValidationError('createRule requires projectId.', {
        code: 'MISSING_PROJECT_ID',
        field: 'projectId',
      });
    }
    if (!Number.isFinite(tagId)) {
      throw new ValidationError('createRule requires a valid numeric tagId.', {
        code: 'INVALID_TAG_ID',
        field: 'tagId',
      });
    }
    if (!ruleName) {
      throw new ValidationError('createRule requires ruleName.', {
        code: 'MISSING_RULE_NAME',
        field: 'ruleName',
      });
    }
    if (!operator || !VALID_OPERATORS.has(operator)) {
      throw new ValidationError(
        `operator must be one of: ${Array.from(VALID_OPERATORS).join(', ')}`,
        { code: 'INVALID_OPERATOR', field: 'operator' },
      );
    }
    if (!VALID_LIMIT_TYPES.has(limitType)) {
      throw new ValidationError(
        `limitType must be one of: ${Array.from(VALID_LIMIT_TYPES).join(', ')}`,
        { code: 'INVALID_LIMIT_TYPE', field: 'limitType' },
      );
    }
    if (!VALID_PRIORITIES.has(priority)) {
      throw new ValidationError(
        `priority must be one of: ${Array.from(VALID_PRIORITIES).join(', ')}`,
        { code: 'INVALID_PRIORITY', field: 'priority' },
      );
    }

    return runInTx(db, async (tx) => {
      await tx.query(
        `
        INSERT INTO alarm_rules (
          id, project_id, tag_id, rule_name, alarm_class, alarm_group,
          limit_type, operator, threshold_num, threshold_text,
          deadband, on_delay_ms, off_delay_ms,
          chatter_window_sec, chatter_max_count,
          priority, ack_required, latching, enabled, revision, updated_at_ms
        ) VALUES (
          $1, $2, $3, $4, $5, $6,
          $7, $8, $9, $10,
          $11, $12, $13,
          $14, $15,
          $16, $17, $18, $19, $20, $21
        )
        `,
        [
          id,
          projectId,
          tagId,
          ruleName,
          alarmClass,
          alarmGroup,
          limitType,
          operator,
          thresholdNum,
          thresholdText,
          deadband,
          onDelayMs,
          offDelayMs,
          chatterWindowSec,
          chatterMaxCount,
          priority,
          ackRequired,
          latching,
          enabled,
          revision,
          updatedAtMs,
        ],
      );

      await tx.query(
        `
        INSERT INTO alarm_active_state (
          rule_id, active_event_id, state, suppression_state,
          is_chattering, chatter_count, pending_since_ms, shelved_until_ms, updated_at_ms
        ) VALUES ($1, NULL, 'NORMAL', 'NONE', false, 0, NULL, NULL, $2)
        `,
        [id, updatedAtMs],
      );

      return fetchRuleWithState(tx, projectId, id);
    });
  }

  async function updateRule(projectId, ruleId, patch) {
    const pid = toOptionalTrimmedString(projectId);
    const rid = toOptionalTrimmedString(ruleId);
    if (!pid || !rid) return null;
    const p = patch && typeof patch === 'object' ? patch : {};

    return runInTx(db, async (tx) => {
      const existingRes = await tx.query(
        `SELECT * FROM alarm_rules WHERE project_id = $1 AND id = $2 FOR UPDATE`,
        [pid, rid],
      );
      const existing = existingRes.rows[0];
      if (!existing) return null;

      const rawTagId = p.tagId !== undefined ? p.tagId : p.tag_id;
      const tagId = rawTagId !== undefined ? Number(rawTagId) : Number(existing.tag_id);

      const rawRuleName = p.ruleName !== undefined ? p.ruleName : p.rule_name;
      const ruleName =
        rawRuleName !== undefined ? String(rawRuleName).trim() : String(existing.rule_name);

      const rawAlarmClass = p.alarmClass !== undefined ? p.alarmClass : p.alarm_class;
      const alarmClass =
        rawAlarmClass !== undefined ? String(rawAlarmClass).trim() : String(existing.alarm_class);

      const rawAlarmGroup = p.alarmGroup !== undefined ? p.alarmGroup : p.alarm_group;
      const alarmGroup =
        rawAlarmGroup !== undefined ? String(rawAlarmGroup).trim() : String(existing.alarm_group);

      const rawLimitType = p.limitType !== undefined ? p.limitType : p.limit_type;
      const limitType =
        rawLimitType !== undefined ? String(rawLimitType).trim() : String(existing.limit_type);

      const operator =
        p.operator !== undefined ? String(p.operator).trim() : String(existing.operator);

      const rawThresholdNum =
        p.thresholdNum !== undefined ? p.thresholdNum : p.threshold_num;
      const thresholdNum =
        rawThresholdNum !== undefined
          ? toNullableNumber(rawThresholdNum)
          : toNullableNumber(existing.threshold_num);

      const rawThresholdText =
        p.thresholdText !== undefined ? p.thresholdText : p.threshold_text;
      const thresholdText =
        rawThresholdText !== undefined
          ? toNullableString(rawThresholdText)
          : toNullableString(existing.threshold_text);

      const deadband =
        p.deadband !== undefined ? Number(p.deadband) : Number(existing.deadband);

      const rawOnDelay = p.onDelayMs !== undefined ? p.onDelayMs : p.on_delay_ms;
      const onDelayMs =
        rawOnDelay !== undefined ? Number(rawOnDelay) : Number(existing.on_delay_ms);

      const rawOffDelay = p.offDelayMs !== undefined ? p.offDelayMs : p.off_delay_ms;
      const offDelayMs =
        rawOffDelay !== undefined ? Number(rawOffDelay) : Number(existing.off_delay_ms);

      const rawChatterWindow =
        p.chatterWindowSec !== undefined ? p.chatterWindowSec : p.chatter_window_sec;
      const chatterWindowSec =
        rawChatterWindow !== undefined
          ? Number(rawChatterWindow)
          : Number(existing.chatter_window_sec);

      const rawChatterMax =
        p.chatterMaxCount !== undefined ? p.chatterMaxCount : p.chatter_max_count;
      const chatterMaxCount =
        rawChatterMax !== undefined
          ? Number(rawChatterMax)
          : Number(existing.chatter_max_count);

      const priority =
        p.priority !== undefined ? String(p.priority).trim() : String(existing.priority);

      const rawAckRequired =
        p.ackRequired !== undefined ? p.ackRequired : p.ack_required;
      const ackRequired =
        rawAckRequired !== undefined
          ? Boolean(rawAckRequired)
          : Boolean(existing.ack_required);

      const latching =
        p.latching !== undefined ? Boolean(p.latching) : Boolean(existing.latching);

      const enabled =
        p.enabled !== undefined ? Boolean(p.enabled) : Boolean(existing.enabled);

      const updatedAtMs = Number(p.updatedAtMs ?? p.updated_at_ms ?? Date.now());

      if (!ruleName) {
        throw new ValidationError('ruleName cannot be empty.', {
          code: 'MISSING_RULE_NAME',
          field: 'ruleName',
        });
      }
      if (!VALID_OPERATORS.has(operator)) {
        throw new ValidationError(
          `operator must be one of: ${Array.from(VALID_OPERATORS).join(', ')}`,
          { code: 'INVALID_OPERATOR', field: 'operator' },
        );
      }
      if (!VALID_LIMIT_TYPES.has(limitType)) {
        throw new ValidationError(
          `limitType must be one of: ${Array.from(VALID_LIMIT_TYPES).join(', ')}`,
          { code: 'INVALID_LIMIT_TYPE', field: 'limitType' },
        );
      }
      if (!VALID_PRIORITIES.has(priority)) {
        throw new ValidationError(
          `priority must be one of: ${Array.from(VALID_PRIORITIES).join(', ')}`,
          { code: 'INVALID_PRIORITY', field: 'priority' },
        );
      }

      await tx.query(
        `
        UPDATE alarm_rules
        SET tag_id = $1,
            rule_name = $2,
            alarm_class = $3,
            alarm_group = $4,
            limit_type = $5,
            operator = $6,
            threshold_num = $7,
            threshold_text = $8,
            deadband = $9,
            on_delay_ms = $10,
            off_delay_ms = $11,
            chatter_window_sec = $12,
            chatter_max_count = $13,
            priority = $14,
            ack_required = $15,
            latching = $16,
            enabled = $17,
            revision = revision + 1,
            updated_at_ms = $18
        WHERE project_id = $19 AND id = $20
        `,
        [
          tagId,
          ruleName,
          alarmClass,
          alarmGroup,
          limitType,
          operator,
          thresholdNum,
          thresholdText,
          deadband,
          onDelayMs,
          offDelayMs,
          chatterWindowSec,
          chatterMaxCount,
          priority,
          ackRequired,
          latching,
          enabled,
          updatedAtMs,
          pid,
          rid,
        ],
      );

      return fetchRuleWithState(tx, pid, rid);
    });
  }

  async function getRuleById(projectId, ruleId) {
    const pid = toOptionalTrimmedString(projectId);
    const rid = toOptionalTrimmedString(ruleId);
    if (!pid || !rid) return null;
    return fetchRuleWithState(db, pid, rid);
  }

  async function listRules(projectId, filter = {}) {
    const pid = toOptionalTrimmedString(projectId);
    if (!pid) return [];

    const params = [pid];
    const where = ['r.project_id = $1'];

    if (filter && typeof filter === 'object') {
      const rawTagId = filter.tagId !== undefined ? filter.tagId : filter.tag_id;
      if (rawTagId !== undefined && rawTagId !== null) {
        params.push(Number(rawTagId));
        where.push(`r.tag_id = $${params.length}`);
      }
      if (filter.priority) {
        params.push(String(filter.priority));
        where.push(`r.priority = $${params.length}`);
      }
      const rawGroup = filter.alarmGroup ?? filter.alarm_group;
      if (rawGroup) {
        params.push(String(rawGroup));
        where.push(`r.alarm_group = $${params.length}`);
      }
      const rawClass = filter.alarmClass ?? filter.alarm_class;
      if (rawClass) {
        params.push(String(rawClass));
        where.push(`r.alarm_class = $${params.length}`);
      }
      if (filter.enabled !== undefined) {
        params.push(Boolean(filter.enabled));
        where.push(`r.enabled = $${params.length}`);
      } else if (filter.enabledOnly) {
        params.push(true);
        where.push(`r.enabled = $${params.length}`);
      }
      if (filter.state) {
        params.push(String(filter.state));
        where.push(`s.state = $${params.length}`);
      }
      const rawSuppression = filter.suppressionState ?? filter.suppression_state;
      if (rawSuppression) {
        params.push(String(rawSuppression));
        where.push(`s.suppression_state = $${params.length}`);
      }
    }

    const res = await db.query(
      `
      ${SELECT_RULE_WITH_STATE}
      WHERE ${where.join(' AND ')}
      ORDER BY r.rule_name ASC, r.id ASC
      `,
      params,
    );
    return res.rows.map(mapRuleWithStateRow);
  }

  async function raiseAlarm({
    projectId,
    ruleId,
    triggerValue = null,
    raisedAtMs = Date.now(),
    source = 'runtime',
  } = {}) {
    const pid = toOptionalTrimmedString(projectId);
    const rid = toOptionalTrimmedString(ruleId);
    if (!pid || !rid) {
      throw new ValidationError('raiseAlarm requires projectId and ruleId.', {
        code: 'MISSING_ALARM_TARGET',
        field: !pid ? 'projectId' : 'ruleId',
      });
    }

    const raisedAt = Number(raisedAtMs);
    const triggerStr =
      triggerValue === undefined || triggerValue === null ? null : String(triggerValue);
    const sourceStr = toOptionalTrimmedString(source) || 'runtime';

    return runInTx(db, async (tx) => {
      const ruleRes = await tx.query(
        `SELECT * FROM alarm_rules WHERE project_id = $1 AND id = $2 FOR UPDATE`,
        [pid, rid],
      );
      const rule = ruleRes.rows[0];
      if (!rule) return null;

      const stateRow = await ensureActiveStateRowLocked(tx, rid, raisedAt);

      if (!rule.enabled) {
        return {
          raised: false,
          ignored: true,
          reason: 'RULE_DISABLED',
          event: null,
          activeState: mapActiveStateRow(stateRow),
        };
      }

      if (stateRow.suppression_state === 'OUT_OF_SERVICE') {
        return {
          raised: false,
          ignored: true,
          reason: 'OUT_OF_SERVICE',
          event: null,
          activeState: mapActiveStateRow(stateRow),
        };
      }

      if (stateRow.state === 'UNACK_ACTIVE' || stateRow.state === 'ACK_ACTIVE') {
        return {
          raised: false,
          ignored: true,
          reason: 'ALREADY_ACTIVE',
          event: null,
          activeState: mapActiveStateRow(stateRow),
        };
      }

      const eventId = randomUUID();
      const eventRes = await tx.query(
        `
        INSERT INTO alarm_events (
          id, project_id, rule_id, tag_id,
          rule_name_snapshot, alarm_class, limit_type, priority,
          trigger_value, raised_at_ms, cleared_at_ms, acked_at_ms,
          acked_by_user_id, ack_note, source
        ) VALUES (
          $1, $2, $3, $4,
          $5, $6, $7, $8,
          $9, $10, NULL, NULL,
          NULL, NULL, $11
        )
        RETURNING *
        `,
        [
          eventId,
          pid,
          rid,
          Number(rule.tag_id),
          String(rule.rule_name),
          String(rule.alarm_class),
          String(rule.limit_type),
          String(rule.priority),
          triggerStr,
          raisedAt,
          sourceStr,
        ],
      );

      const chatterWindowSec = Number(rule.chatter_window_sec);
      const chatterMaxCount = Number(rule.chatter_max_count);
      let chatterCount = 1;
      let isChattering = false;

      if (chatterWindowSec > 0) {
        const windowStartMs = raisedAt - chatterWindowSec * 1000;
        const countRes = await tx.query(
          `
          SELECT COUNT(*)::int AS cnt
          FROM alarm_events
          WHERE rule_id = $1
            AND raised_at_ms >= $2
            AND raised_at_ms <= $3
          `,
          [rid, windowStartMs, raisedAt],
        );
        chatterCount = Number(countRes.rows[0]?.cnt ?? 1);
        isChattering = chatterMaxCount > 0 && chatterCount >= chatterMaxCount;
      }

      const nextState = rule.ack_required ? 'UNACK_ACTIVE' : 'ACK_ACTIVE';
      const updatedStateRes = await tx.query(
        `
        UPDATE alarm_active_state
        SET active_event_id = $2,
            state = $3,
            is_chattering = $4,
            chatter_count = $5,
            pending_since_ms = NULL,
            updated_at_ms = $6
        WHERE rule_id = $1
        RETURNING *
        `,
        [rid, eventId, nextState, isChattering, chatterCount, raisedAt],
      );

      return {
        raised: true,
        ignored: false,
        reason: null,
        event: mapEventRow(eventRes.rows[0]),
        activeState: mapActiveStateRow(updatedStateRes.rows[0]),
      };
    });
  }

  async function clearAlarm({ projectId, ruleId, clearedAtMs = Date.now() } = {}) {
    const pid = toOptionalTrimmedString(projectId);
    const rid = toOptionalTrimmedString(ruleId);
    if (!pid || !rid) {
      throw new ValidationError('clearAlarm requires projectId and ruleId.', {
        code: 'MISSING_ALARM_TARGET',
        field: !pid ? 'projectId' : 'ruleId',
      });
    }

    const clearedAt = Number(clearedAtMs);

    return runInTx(db, async (tx) => {
      const ruleRes = await tx.query(
        `SELECT * FROM alarm_rules WHERE project_id = $1 AND id = $2 FOR UPDATE`,
        [pid, rid],
      );
      const rule = ruleRes.rows[0];
      if (!rule) return null;

      const stateRow = await ensureActiveStateRowLocked(tx, rid, clearedAt);

      if (stateRow.state !== 'UNACK_ACTIVE' && stateRow.state !== 'ACK_ACTIVE') {
        return {
          cleared: false,
          ignored: true,
          reason: 'NOT_ACTIVE',
          event: null,
          activeState: mapActiveStateRow(stateRow),
        };
      }

      let updatedEventRow = null;
      if (stateRow.active_event_id) {
        const evRes = await tx.query(
          `
          UPDATE alarm_events
          SET cleared_at_ms = $3
          WHERE id = $1 AND project_id = $2 AND cleared_at_ms IS NULL
          RETURNING *
          `,
          [stateRow.active_event_id, pid, clearedAt],
        );
        updatedEventRow = evRes.rows[0] ?? null;
      }

      const isAlreadyAcked =
        stateRow.state === 'ACK_ACTIVE' ||
        (updatedEventRow !== null && updatedEventRow.acked_at_ms !== null);
      const nextState = isAlreadyAcked || !rule.ack_required ? 'NORMAL' : 'UNACK_RTN';
      const nextActiveEventId = nextState === 'NORMAL' ? null : stateRow.active_event_id;

      const updatedStateRes = await tx.query(
        `
        UPDATE alarm_active_state
        SET state = $2,
            active_event_id = $3,
            pending_since_ms = NULL,
            updated_at_ms = $4
        WHERE rule_id = $1
        RETURNING *
        `,
        [rid, nextState, nextActiveEventId, clearedAt],
      );

      return {
        cleared: true,
        ignored: false,
        reason: null,
        event: mapEventRow(updatedEventRow),
        activeState: mapActiveStateRow(updatedStateRes.rows[0]),
      };
    });
  }

  async function acknowledgeAlarm({
    projectId,
    ruleId = null,
    eventId = null,
    userId = null,
    ackNote = null,
    ackedAtMs = Date.now(),
  } = {}) {
    const pid = toOptionalTrimmedString(projectId);
    const explicitRuleId = toOptionalTrimmedString(ruleId);
    const explicitEventId = toOptionalTrimmedString(eventId);
    if (!pid || (!explicitRuleId && !explicitEventId)) {
      throw new ValidationError(
        'acknowledgeAlarm requires projectId and either ruleId or eventId.',
        {
          code: 'MISSING_ACK_TARGET',
          field: !pid ? 'projectId' : 'ruleId',
        },
      );
    }

    const ackedAt = Number(ackedAtMs);
    const ackedByUserId = toOptionalTrimmedString(userId);
    const note = toNullableString(ackNote);

    return runInTx(db, async (tx) => {
      let resolvedRuleId = explicitRuleId;
      if (!resolvedRuleId && explicitEventId) {
        const evLookup = await tx.query(
          `SELECT rule_id FROM alarm_events WHERE project_id = $1 AND id = $2`,
          [pid, explicitEventId],
        );
        if (evLookup.rows.length === 0) return null;
        resolvedRuleId = String(evLookup.rows[0].rule_id);
      }

      const ruleRes = await tx.query(
        `SELECT * FROM alarm_rules WHERE project_id = $1 AND id = $2 FOR UPDATE`,
        [pid, resolvedRuleId],
      );
      if (ruleRes.rows.length === 0) return null;

      const stateRow = await ensureActiveStateRowLocked(tx, resolvedRuleId, ackedAt);
      const targetEventId = explicitEventId || toNullableString(stateRow.active_event_id);

      let updatedEventRow = null;
      if (targetEventId) {
        const evRes = await tx.query(
          `
          UPDATE alarm_events
          SET acked_at_ms = COALESCE(acked_at_ms, $3),
              acked_by_user_id = COALESCE(acked_by_user_id, $4),
              ack_note = COALESCE($5, ack_note)
          WHERE id = $1 AND project_id = $2
          RETURNING *
          `,
          [targetEventId, pid, ackedAt, ackedByUserId, note],
        );
        if (evRes.rows.length === 0 && explicitEventId) {
          return null;
        }
        updatedEventRow = evRes.rows[0] ?? null;
      }

      const appliesToCurrentState =
        !explicitEventId ||
        (stateRow.active_event_id !== null &&
          String(stateRow.active_event_id) === explicitEventId);

      let nextState = String(stateRow.state);
      let nextActiveEventId = toNullableString(stateRow.active_event_id);

      if (appliesToCurrentState) {
        if (stateRow.state === 'UNACK_ACTIVE') {
          nextState = 'ACK_ACTIVE';
        } else if (stateRow.state === 'UNACK_RTN') {
          nextState = 'NORMAL';
          nextActiveEventId = null;
        }
      }

      const updatedStateRes = await tx.query(
        `
        UPDATE alarm_active_state
        SET state = $2,
            active_event_id = $3,
            updated_at_ms = $4
        WHERE rule_id = $1
        RETURNING *
        `,
        [resolvedRuleId, nextState, nextActiveEventId, ackedAt],
      );

      return {
        acknowledged: true,
        event: mapEventRow(updatedEventRow),
        activeState: mapActiveStateRow(updatedStateRes.rows[0]),
      };
    });
  }

  async function suppressAlarm({
    projectId,
    ruleId,
    actionType,
    actorUserId = null,
    actorNameSnapshot,
    reasonCode,
    reasonText = null,
    expiresAtMs = null,
    nowMs = Date.now(),
  } = {}) {
    const pid = toOptionalTrimmedString(projectId);
    const rid = toOptionalTrimmedString(ruleId);
    const action = toOptionalTrimmedString(actionType);
    const actorName = toOptionalTrimmedString(actorNameSnapshot);
    const reason = toOptionalTrimmedString(reasonCode);

    if (!pid) {
      throw new ValidationError('suppressAlarm requires projectId.', {
        code: 'MISSING_PROJECT_ID',
        field: 'projectId',
      });
    }
    if (!rid) {
      throw new ValidationError('suppressAlarm requires ruleId.', {
        code: 'MISSING_RULE_ID',
        field: 'ruleId',
      });
    }
    if (!action || !VALID_SUPPRESSION_ACTIONS.has(action)) {
      throw new ValidationError(
        `actionType must be one of: ${Array.from(VALID_SUPPRESSION_ACTIONS).join(', ')}`,
        { code: 'INVALID_SUPPRESSION_ACTION', field: 'actionType' },
      );
    }
    if (!reason) {
      throw new ValidationError(
        'ISA-18.2 requires a non-empty reasonCode for alarm suppression actions.',
        { code: 'MISSING_REASON_CODE', field: 'reasonCode' },
      );
    }
    if (!actorName) {
      throw new ValidationError('suppressAlarm requires actorNameSnapshot.', {
        code: 'MISSING_ACTOR_NAME',
        field: 'actorNameSnapshot',
      });
    }

    const startedAt = Number(nowMs);
    const actorUid = toOptionalTrimmedString(actorUserId);
    const reasonDesc = toNullableString(reasonText);
    const expiresAt = toNullableNumber(expiresAtMs);

    return runInTx(db, async (tx) => {
      const ruleRes = await tx.query(
        `SELECT id FROM alarm_rules WHERE project_id = $1 AND id = $2 FOR UPDATE`,
        [pid, rid],
      );
      if (ruleRes.rows.length === 0) return null;

      await ensureActiveStateRowLocked(tx, rid, startedAt);

      let nextSuppressionState = 'NONE';
      let nextShelvedUntilMs = null;
      let endedAtMs = null;

      if (action === 'SHELVE') {
        nextSuppressionState = 'SHELVED';
        nextShelvedUntilMs = expiresAt;
      } else if (action === 'UNSHELVE') {
        nextSuppressionState = 'NONE';
        nextShelvedUntilMs = null;
        endedAtMs = startedAt;
        await tx.query(
          `
          UPDATE alarm_suppression_log
          SET ended_at_ms = $3
          WHERE project_id = $1
            AND rule_id = $2
            AND action_type = 'SHELVE'
            AND ended_at_ms IS NULL
          `,
          [pid, rid, startedAt],
        );
      } else if (action === 'OUT_OF_SERVICE') {
        nextSuppressionState = 'OUT_OF_SERVICE';
        nextShelvedUntilMs = null;
      } else if (action === 'RETURN_TO_SERVICE') {
        nextSuppressionState = 'NONE';
        nextShelvedUntilMs = null;
        endedAtMs = startedAt;
        await tx.query(
          `
          UPDATE alarm_suppression_log
          SET ended_at_ms = $3
          WHERE project_id = $1
            AND rule_id = $2
            AND action_type = 'OUT_OF_SERVICE'
            AND ended_at_ms IS NULL
          `,
          [pid, rid, startedAt],
        );
      }

      const logId = randomUUID();
      const logRes = await tx.query(
        `
        INSERT INTO alarm_suppression_log (
          id, project_id, rule_id, action_type,
          actor_user_id, actor_name_snapshot,
          reason_code, reason_text,
          started_at_ms, expires_at_ms, ended_at_ms
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        RETURNING *
        `,
        [
          logId,
          pid,
          rid,
          action,
          actorUid,
          actorName,
          reason,
          reasonDesc,
          startedAt,
          action === 'SHELVE' ? nextShelvedUntilMs : expiresAt,
          endedAtMs,
        ],
      );

      const stateRes = await tx.query(
        `
        UPDATE alarm_active_state
        SET suppression_state = $2,
            shelved_until_ms = $3,
            updated_at_ms = $4
        WHERE rule_id = $1
        RETURNING *
        `,
        [rid, nextSuppressionState, nextShelvedUntilMs, startedAt],
      );

      return {
        logEntry: mapSuppressionLogRow(logRes.rows[0]),
        activeState: mapActiveStateRow(stateRes.rows[0]),
      };
    });
  }

  async function listActiveAlarms(projectId, filter = {}) {
    const pid = toOptionalTrimmedString(projectId);
    if (!pid) return [];

    const params = [pid];
    const where = ["r.project_id = $1", "s.state <> 'NORMAL'"];

    if (filter && typeof filter === 'object') {
      if (filter.state) {
        params.push(String(filter.state));
        where.push(`s.state = $${params.length}`);
      }
      if (filter.priority) {
        params.push(String(filter.priority));
        where.push(`r.priority = $${params.length}`);
      }
      const rawSuppression = filter.suppressionState ?? filter.suppression_state;
      if (rawSuppression) {
        params.push(String(rawSuppression));
        where.push(`s.suppression_state = $${params.length}`);
      }
    }

    const res = await db.query(
      `
      SELECT
        r.id AS rule_id,
        r.project_id,
        r.tag_id,
        r.rule_name,
        r.alarm_class,
        r.alarm_group,
        r.limit_type,
        r.operator,
        r.priority,
        r.ack_required,
        r.latching,
        r.enabled,
        s.active_event_id,
        s.state,
        s.suppression_state,
        s.is_chattering,
        s.chatter_count,
        s.pending_since_ms,
        s.shelved_until_ms,
        s.updated_at_ms AS state_updated_at_ms,
        e.trigger_value AS event_trigger_value,
        e.raised_at_ms AS event_raised_at_ms,
        e.cleared_at_ms AS event_cleared_at_ms,
        e.acked_at_ms AS event_acked_at_ms,
        e.acked_by_user_id AS event_acked_by_user_id,
        e.ack_note AS event_ack_note,
        e.source AS event_source
      FROM alarm_rules r
      INNER JOIN alarm_active_state s ON s.rule_id = r.id
      LEFT JOIN alarm_events e ON e.id = s.active_event_id
      WHERE ${where.join(' AND ')}
      ORDER BY
        CASE r.priority
          WHEN 'CRITICAL' THEN 1
          WHEN 'HIGH' THEN 2
          WHEN 'MEDIUM' THEN 3
          WHEN 'LOW' THEN 4
          ELSE 5
        END ASC,
        COALESCE(e.raised_at_ms, s.updated_at_ms) DESC,
        r.id ASC
      `,
      params,
    );

    return res.rows.map(mapActiveAlarmRow);
  }

  async function listAlarmEvents({
    projectId,
    fromMs = null,
    toMs = null,
    priority = null,
    ruleId = null,
    tagId = null,
    limit = 500,
  } = {}) {
    const pid = toOptionalTrimmedString(projectId);
    if (!pid) return [];

    const params = [pid];
    const where = ['project_id = $1'];

    if (fromMs !== null && fromMs !== undefined) {
      params.push(Number(fromMs));
      where.push(`raised_at_ms >= $${params.length}`);
    }
    if (toMs !== null && toMs !== undefined) {
      params.push(Number(toMs));
      where.push(`raised_at_ms <= $${params.length}`);
    }
    if (priority) {
      params.push(String(priority));
      where.push(`priority = $${params.length}`);
    }
    if (ruleId) {
      params.push(String(ruleId));
      where.push(`rule_id = $${params.length}`);
    }
    if (tagId !== null && tagId !== undefined) {
      params.push(Number(tagId));
      where.push(`tag_id = $${params.length}`);
    }

    const parsedLimit = Number(limit);
    const safeLimit =
      Number.isInteger(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 10000) : 500;
    params.push(safeLimit);

    const res = await db.query(
      `
      SELECT *
      FROM alarm_events
      WHERE ${where.join(' AND ')}
      ORDER BY raised_at_ms DESC, id DESC
      LIMIT $${params.length}
      `,
      params,
    );

    return res.rows.map(mapEventRow);
  }

  async function listSuppressionLog(projectId, ruleId = null) {
    const pid = toOptionalTrimmedString(projectId);
    if (!pid) return [];

    const params = [pid];
    const where = ['project_id = $1'];

    const rid = toOptionalTrimmedString(ruleId);
    if (rid) {
      params.push(rid);
      where.push(`rule_id = $${params.length}`);
    }

    const res = await db.query(
      `
      SELECT *
      FROM alarm_suppression_log
      WHERE ${where.join(' AND ')}
      ORDER BY started_at_ms DESC, id DESC
      `,
      params,
    );

    return res.rows.map(mapSuppressionLogRow);
  }

  return {
    createRule,
    updateRule,
    getRuleById,
    listRules,
    raiseAlarm,
    clearAlarm,
    acknowledgeAlarm,
    suppressAlarm,
    listActiveAlarms,
    listAlarmEvents,
    listSuppressionLog,
  };
}
