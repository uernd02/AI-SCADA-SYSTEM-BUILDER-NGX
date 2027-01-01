// PostgreSQL 16 Safety Scheduler repository for mod_scheduler:
// sched_calendars, sched_calendar_exceptions, sched_jobs, sched_job_actions, sched_runs.
// 100% parameterized SQL ($1, $2, ...) — zero value interpolation.

import { randomUUID } from 'node:crypto';
import { ValidationError } from '../../domain/validators.mjs';

const ISO_DATE_YMD_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;

const VALID_EXCEPTION_KINDS = Object.freeze(
  new Set(['holiday', 'maintenance_blackout', 'special_run']),
);
const BLACKOUT_EXCEPTION_KINDS = Object.freeze(['holiday', 'maintenance_blackout']);

const VALID_MISFIRE_POLICIES = Object.freeze(
  new Set(['skip', 'run_immediately', 'run_once']),
);
const VALID_CONDITION_OPS = Object.freeze(
  new Set(['gt', 'gte', 'lt', 'lte', 'eq', 'neq']),
);
const VALID_RUN_OUTCOMES = Object.freeze(
  new Set([
    'SUCCESS',
    'FAILED',
    'SKIPPED_HOLIDAY',
    'SKIPPED_INTERLOCK',
    'MISFIRED',
    'TIMEOUT',
  ]),
);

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

function mapCalendarRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    name: String(row.name),
    timezone: String(row.timezone),
    updatedAtMs: Number(row.updated_at_ms),
  };
}

function mapCalendarExceptionRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    calendarId: String(row.calendar_id),
    exceptionDate: String(row.exception_date),
    kind: String(row.kind),
    note: toNullableString(row.note),
  };
}

function mapJobActionRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    jobId: String(row.job_id),
    tagId: Number(row.tag_id),
    targetValue: String(row.target_value),
    verifyTagId: toNullableNumber(row.verify_tag_id),
    timeoutMs: Number(row.timeout_ms),
    stepOrder: Number(row.step_order),
  };
}

function mapJobRow(row, actions = undefined) {
  if (!row) return null;
  const mapped = {
    id: String(row.id),
    projectId: String(row.project_id),
    calendarId: toNullableString(row.calendar_id),
    name: String(row.name),
    cronOrRrule: String(row.cron_or_rrule),
    timezone: String(row.timezone),
    misfirePolicy: String(row.misfire_policy),
    misfireGraceMs: Number(row.misfire_grace_ms),
    conditionTagId: toNullableNumber(row.condition_tag_id),
    conditionOp: toNullableString(row.condition_op),
    conditionValue: toNullableString(row.condition_value),
    enabled: Boolean(row.enabled),
    revision: Number(row.revision),
    nextRunMs: toNullableNumber(row.next_run_ms),
    deletedAtMs: toNullableNumber(row.deleted_at_ms),
  };
  if (actions !== undefined) {
    mapped.actions = actions;
  }
  return mapped;
}

function mapRunRow(row) {
  if (!row) return null;
  const detailJson =
    row.detail_json && typeof row.detail_json === 'object' ? row.detail_json : {};
  const mapped = {
    id: String(row.id),
    jobId: String(row.job_id),
    jobRevision: Number(row.job_revision),
    scheduledMs: Number(row.scheduled_ms),
    startedMs: toNullableNumber(row.started_ms),
    endedMs: toNullableNumber(row.ended_ms),
    outcome: String(row.outcome),
    detailJson,
  };
  if (row.project_id !== undefined) {
    mapped.projectId = String(row.project_id);
  }
  if (row.job_name !== undefined) {
    mapped.jobName = String(row.job_name);
  }
  return mapped;
}

function normalizeActionInput(action, index) {
  if (!action || typeof action !== 'object') {
    throw new ValidationError(`Job action at index ${index} must be an object.`, {
      code: 'INVALID_JOB_ACTION',
      field: `actions[${index}]`,
    });
  }

  const id = toOptionalTrimmedString(action.id) || randomUUID();
  const tagId = Number(action.tagId ?? action.tag_id);
  if (!Number.isInteger(tagId) || tagId <= 0) {
    throw new ValidationError(`Job action at index ${index} requires a positive integer tagId.`, {
      code: 'INVALID_ACTION_TAG_ID',
      field: `actions[${index}].tagId`,
    });
  }

  const rawTarget =
    action.targetValue !== undefined ? action.targetValue : action.target_value;
  if (rawTarget === undefined || rawTarget === null || String(rawTarget).length === 0) {
    throw new ValidationError(`Job action at index ${index} requires targetValue.`, {
      code: 'MISSING_ACTION_TARGET_VALUE',
      field: `actions[${index}].targetValue`,
    });
  }
  const targetValue = String(rawTarget);
  if (targetValue.length > 120) {
    throw new ValidationError(`Job action at index ${index} targetValue exceeds 120 characters.`, {
      code: 'INVALID_ACTION_TARGET_VALUE',
      field: `actions[${index}].targetValue`,
    });
  }

  const rawVerifyTagId =
    action.verifyTagId !== undefined ? action.verifyTagId : action.verify_tag_id;
  let verifyTagId = null;
  if (rawVerifyTagId !== undefined && rawVerifyTagId !== null) {
    verifyTagId = Number(rawVerifyTagId);
    if (!Number.isInteger(verifyTagId) || verifyTagId <= 0) {
      throw new ValidationError(
        `Job action at index ${index} verifyTagId must be a positive integer when provided.`,
        {
          code: 'INVALID_VERIFY_TAG_ID',
          field: `actions[${index}].verifyTagId`,
        },
      );
    }
  }

  const rawTimeout =
    action.timeoutMs !== undefined ? action.timeoutMs : action.timeout_ms;
  const timeoutMs =
    rawTimeout === undefined || rawTimeout === null ? 5000 : Number(rawTimeout);
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
    throw new ValidationError(`Job action at index ${index} timeoutMs must be an integer > 0.`, {
      code: 'INVALID_ACTION_TIMEOUT_MS',
      field: `actions[${index}].timeoutMs`,
    });
  }

  const rawStepOrder =
    action.stepOrder !== undefined ? action.stepOrder : action.step_order;
  const stepOrder =
    rawStepOrder === undefined || rawStepOrder === null ? index : Number(rawStepOrder);
  if (!Number.isInteger(stepOrder)) {
    throw new ValidationError(`Job action at index ${index} stepOrder must be an integer.`, {
      code: 'INVALID_ACTION_STEP_ORDER',
      field: `actions[${index}].stepOrder`,
    });
  }

  return {
    id,
    tagId,
    targetValue,
    verifyTagId,
    timeoutMs,
    stepOrder,
  };
}

async function fetchActionsForJob(runner, jobId) {
  const res = await runner.query(
    `
    SELECT id, job_id, tag_id, target_value, verify_tag_id, timeout_ms, step_order
    FROM sched_job_actions
    WHERE job_id = $1
    ORDER BY step_order ASC, id ASC
    `,
    [jobId],
  );
  return res.rows.map(mapJobActionRow);
}

/**
 * Create Safety Scheduler repository (`mod_scheduler`).
 *
 * @param {{ query: Function, withTx?: Function, withTransaction?: Function }} db
 */
export function createSchedulerRepo(db) {
  if (!db || typeof db.query !== 'function') {
    throw new Error('createSchedulerRepo requires a pgPool adapter with query().');
  }

  async function createCalendar(input) {
    if (!input || typeof input !== 'object') {
      throw new ValidationError('createCalendar requires a calendar payload object.', {
        code: 'INVALID_CALENDAR',
        field: 'input',
      });
    }

    const id = toOptionalTrimmedString(input.id) || randomUUID();
    const projectId = toOptionalTrimmedString(input.projectId ?? input.project_id);
    const name = toOptionalTrimmedString(input.name);
    const timezone = toOptionalTrimmedString(input.timezone) || 'UTC';
    const updatedAtMs = Number(input.updatedAtMs ?? input.updated_at_ms ?? Date.now());

    if (!projectId) {
      throw new ValidationError('createCalendar requires projectId.', {
        code: 'MISSING_PROJECT_ID',
        field: 'projectId',
      });
    }
    if (!name || name.length > 120) {
      throw new ValidationError('createCalendar requires name (1-120 chars).', {
        code: 'INVALID_CALENDAR_NAME',
        field: 'name',
      });
    }
    if (timezone.length > 64) {
      throw new ValidationError('timezone must not exceed 64 characters.', {
        code: 'INVALID_TIMEZONE',
        field: 'timezone',
      });
    }
    if (!Number.isFinite(updatedAtMs)) {
      throw new ValidationError('updatedAtMs must be a finite epoch millisecond number.', {
        code: 'INVALID_UPDATED_AT_MS',
        field: 'updatedAtMs',
      });
    }

    const res = await db.query(
      `
      INSERT INTO sched_calendars (id, project_id, name, timezone, updated_at_ms)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING *
      `,
      [id, projectId, name, timezone, Math.trunc(updatedAtMs)],
    );
    return mapCalendarRow(res.rows[0]);
  }

  async function addCalendarException(input) {
    if (!input || typeof input !== 'object') {
      throw new ValidationError('addCalendarException requires an exception payload object.', {
        code: 'INVALID_CALENDAR_EXCEPTION',
        field: 'input',
      });
    }

    const id = toOptionalTrimmedString(input.id) || randomUUID();
    const calendarId = toOptionalTrimmedString(input.calendarId ?? input.calendar_id);
    const exceptionDate = toOptionalTrimmedString(
      input.exceptionDate ?? input.exception_date,
    );
    const kind = toOptionalTrimmedString(input.kind);
    const note = toOptionalTrimmedString(input.note);

    if (!calendarId) {
      throw new ValidationError('addCalendarException requires calendarId.', {
        code: 'MISSING_CALENDAR_ID',
        field: 'calendarId',
      });
    }
    if (!exceptionDate || !ISO_DATE_YMD_RE.test(exceptionDate)) {
      throw new ValidationError('exceptionDate must match YYYY-MM-DD.', {
        code: 'INVALID_EXCEPTION_DATE',
        field: 'exceptionDate',
      });
    }
    if (!kind || !VALID_EXCEPTION_KINDS.has(kind)) {
      throw new ValidationError(
        `kind must be one of: ${Array.from(VALID_EXCEPTION_KINDS).join(', ')}`,
        { code: 'INVALID_EXCEPTION_KIND', field: 'kind' },
      );
    }
    if (note !== null && note.length > 160) {
      throw new ValidationError('note must not exceed 160 characters.', {
        code: 'INVALID_NOTE',
        field: 'note',
      });
    }

    const res = await db.query(
      `
      INSERT INTO sched_calendar_exceptions (id, calendar_id, exception_date, kind, note)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING *
      `,
      [id, calendarId, exceptionDate, kind, note],
    );
    return mapCalendarExceptionRow(res.rows[0]);
  }

  /**
   * Checks whether `isoDateYmd` (YYYY-MM-DD) is a blackout date (`holiday` or
   * `maintenance_blackout`) for the given calendar. Returns the exception row or `null`.
   */
  async function isBlackoutDate(calendarId, isoDateYmd) {
    const cid = toOptionalTrimmedString(calendarId);
    const ymd = toOptionalTrimmedString(isoDateYmd);
    if (!cid || !ymd) return null;

    if (!ISO_DATE_YMD_RE.test(ymd)) {
      throw new ValidationError('isoDateYmd must match YYYY-MM-DD.', {
        code: 'INVALID_EXCEPTION_DATE',
        field: 'isoDateYmd',
      });
    }

    const res = await db.query(
      `
      SELECT id, calendar_id, exception_date, kind, note
      FROM sched_calendar_exceptions
      WHERE calendar_id = $1
        AND exception_date = $2
        AND kind = ANY($3::varchar[])
      LIMIT 1
      `,
      [cid, ymd, BLACKOUT_EXCEPTION_KINDS],
    );
    return mapCalendarExceptionRow(res.rows[0]);
  }

  /**
   * Create a scheduled job and its ordered actions atomically inside a single transaction.
   */
  async function createJobWithActions(input) {
    if (!input || typeof input !== 'object') {
      throw new ValidationError('createJobWithActions requires a job payload object.', {
        code: 'INVALID_SCHED_JOB',
        field: 'input',
      });
    }

    const id = toOptionalTrimmedString(input.id) || randomUUID();
    const projectId = toOptionalTrimmedString(input.projectId ?? input.project_id);
    const calendarId = toOptionalTrimmedString(input.calendarId ?? input.calendar_id);
    const name = toOptionalTrimmedString(input.name);
    const cronOrRrule = toOptionalTrimmedString(
      input.cronOrRrule ?? input.cron_or_rrule,
    );
    const timezone = toOptionalTrimmedString(input.timezone) || 'UTC';
    const misfirePolicy =
      toOptionalTrimmedString(input.misfirePolicy ?? input.misfire_policy) || 'skip';
    const rawMisfireGrace =
      input.misfireGraceMs !== undefined ? input.misfireGraceMs : input.misfire_grace_ms;
    const misfireGraceMs =
      rawMisfireGrace === undefined || rawMisfireGrace === null
        ? 60000
        : Number(rawMisfireGrace);

    const rawCondTagId =
      input.conditionTagId !== undefined ? input.conditionTagId : input.condition_tag_id;
    let conditionTagId = null;
    if (rawCondTagId !== undefined && rawCondTagId !== null) {
      conditionTagId = Number(rawCondTagId);
      if (!Number.isInteger(conditionTagId) || conditionTagId <= 0) {
        throw new ValidationError('conditionTagId must be a positive integer when provided.', {
          code: 'INVALID_CONDITION_TAG_ID',
          field: 'conditionTagId',
        });
      }
    }

    const conditionOp = toOptionalTrimmedString(
      input.conditionOp !== undefined ? input.conditionOp : input.condition_op,
    );
    const rawCondVal =
      input.conditionValue !== undefined ? input.conditionValue : input.condition_value;
    const conditionValue =
      rawCondVal === undefined || rawCondVal === null ? null : String(rawCondVal);

    const enabled = input.enabled !== undefined ? Boolean(input.enabled) : true;
    const revision = input.revision !== undefined && input.revision !== null
      ? Number(input.revision)
      : 1;

    const rawNextRun =
      input.nextRunMs !== undefined ? input.nextRunMs : input.next_run_ms;
    let nextRunMs = null;
    if (rawNextRun !== undefined && rawNextRun !== null) {
      const parsed = Number(rawNextRun);
      if (!Number.isFinite(parsed)) {
        throw new ValidationError('nextRunMs must be a finite epoch millisecond number.', {
          code: 'INVALID_NEXT_RUN_MS',
          field: 'nextRunMs',
        });
      }
      nextRunMs = Math.trunc(parsed);
    }

    const actionsInput = input.actions ?? [];
    if (!Array.isArray(actionsInput)) {
      throw new ValidationError('actions must be an array.', {
        code: 'INVALID_ACTIONS',
        field: 'actions',
      });
    }

    if (!projectId) {
      throw new ValidationError('createJobWithActions requires projectId.', {
        code: 'MISSING_PROJECT_ID',
        field: 'projectId',
      });
    }
    if (!name || name.length > 160) {
      throw new ValidationError('createJobWithActions requires name (1-160 chars).', {
        code: 'INVALID_JOB_NAME',
        field: 'name',
      });
    }
    if (!cronOrRrule || cronOrRrule.length > 120) {
      throw new ValidationError('createJobWithActions requires cronOrRrule (1-120 chars).', {
        code: 'INVALID_CRON_OR_RRULE',
        field: 'cronOrRrule',
      });
    }
    if (timezone.length > 64) {
      throw new ValidationError('timezone must not exceed 64 characters.', {
        code: 'INVALID_TIMEZONE',
        field: 'timezone',
      });
    }
    if (!VALID_MISFIRE_POLICIES.has(misfirePolicy)) {
      throw new ValidationError(
        `misfirePolicy must be one of: ${Array.from(VALID_MISFIRE_POLICIES).join(', ')}`,
        { code: 'INVALID_MISFIRE_POLICY', field: 'misfirePolicy' },
      );
    }
    if (!Number.isInteger(misfireGraceMs) || misfireGraceMs < 0) {
      throw new ValidationError('misfireGraceMs must be an integer >= 0.', {
        code: 'INVALID_MISFIRE_GRACE_MS',
        field: 'misfireGraceMs',
      });
    }
    if (conditionOp !== null && !VALID_CONDITION_OPS.has(conditionOp)) {
      throw new ValidationError(
        `conditionOp must be one of: ${Array.from(VALID_CONDITION_OPS).join(', ')}`,
        { code: 'INVALID_CONDITION_OP', field: 'conditionOp' },
      );
    }
    if (conditionValue !== null && conditionValue.length > 120) {
      throw new ValidationError('conditionValue must not exceed 120 characters.', {
        code: 'INVALID_CONDITION_VALUE',
        field: 'conditionValue',
      });
    }
    if (!Number.isInteger(revision) || revision <= 0) {
      throw new ValidationError('revision must be an integer > 0.', {
        code: 'INVALID_REVISION',
        field: 'revision',
      });
    }

    const normalizedActions = actionsInput.map((action, idx) =>
      normalizeActionInput(action, idx),
    );

    return runInTx(db, async (tx) => {
      const jobRes = await tx.query(
        `
        INSERT INTO sched_jobs (
          id, project_id, calendar_id, name, cron_or_rrule, timezone,
          misfire_policy, misfire_grace_ms,
          condition_tag_id, condition_op, condition_value,
          enabled, revision, next_run_ms, deleted_at_ms
        ) VALUES (
          $1, $2, $3, $4, $5, $6,
          $7, $8,
          $9, $10, $11,
          $12, $13, $14, NULL
        )
        RETURNING *
        `,
        [
          id,
          projectId,
          calendarId,
          name,
          cronOrRrule,
          timezone,
          misfirePolicy,
          misfireGraceMs,
          conditionTagId,
          conditionOp,
          conditionValue,
          enabled,
          revision,
          nextRunMs,
        ],
      );

      for (const act of normalizedActions) {
        await tx.query(
          `
          INSERT INTO sched_job_actions (
            id, job_id, tag_id, target_value, verify_tag_id, timeout_ms, step_order
          ) VALUES ($1, $2, $3, $4, $5, $6, $7)
          `,
          [
            act.id,
            id,
            act.tagId,
            act.targetValue,
            act.verifyTagId,
            act.timeoutMs,
            act.stepOrder,
          ],
        );
      }

      const savedActions = await fetchActionsForJob(tx, id);
      return mapJobRow(jobRes.rows[0], savedActions);
    });
  }

  async function getJobWithActions(projectIdOrJobId, maybeJobId) {
    let projectId = null;
    let jobId = null;

    if (maybeJobId === undefined) {
      jobId = toOptionalTrimmedString(projectIdOrJobId);
    } else {
      projectId = toOptionalTrimmedString(projectIdOrJobId);
      jobId = toOptionalTrimmedString(maybeJobId);
    }

    if (!jobId) return null;

    const jobRes = projectId
      ? await db.query(
          `
          SELECT *
          FROM sched_jobs
          WHERE project_id = $1 AND id = $2
          `,
          [projectId, jobId],
        )
      : await db.query(
          `
          SELECT *
          FROM sched_jobs
          WHERE id = $1
          `,
          [jobId],
        );

    const jobRow = jobRes.rows[0];
    if (!jobRow) return null;

    const actions = await fetchActionsForJob(db, String(jobRow.id));
    return mapJobRow(jobRow, actions);
  }

  async function listJobs(projectId, options = {}) {
    const pid = toOptionalTrimmedString(projectId);
    if (!pid) return [];

    const opts = options && typeof options === 'object' ? options : {};
    const params = [pid];
    const where = ['project_id = $1'];

    if (!opts.includeDeleted) {
      where.push('deleted_at_ms IS NULL');
    }
    if (opts.enabled !== undefined) {
      params.push(Boolean(opts.enabled));
      where.push(`enabled = $${params.length}`);
    } else if (opts.enabledOnly) {
      params.push(true);
      where.push(`enabled = $${params.length}`);
    }
    const rawCalendarId = opts.calendarId ?? opts.calendar_id;
    if (rawCalendarId) {
      params.push(String(rawCalendarId));
      where.push(`calendar_id = $${params.length}`);
    }

    const jobsRes = await db.query(
      `
      SELECT *
      FROM sched_jobs
      WHERE ${where.join(' AND ')}
      ORDER BY name ASC, id ASC
      `,
      params,
    );

    if (jobsRes.rows.length === 0) return [];

    const jobIds = jobsRes.rows.map((r) => String(r.id));
    const actionsRes = await db.query(
      `
      SELECT id, job_id, tag_id, target_value, verify_tag_id, timeout_ms, step_order
      FROM sched_job_actions
      WHERE job_id = ANY($1::uuid[])
      ORDER BY job_id ASC, step_order ASC, id ASC
      `,
      [jobIds],
    );

    const actionsByJobId = new Map();
    for (const actRow of actionsRes.rows) {
      const mapped = mapJobActionRow(actRow);
      let list = actionsByJobId.get(mapped.jobId);
      if (!list) {
        list = [];
        actionsByJobId.set(mapped.jobId, list);
      }
      list.push(mapped);
    }

    return jobsRes.rows.map((row) =>
      mapJobRow(row, actionsByJobId.get(String(row.id)) || []),
    );
  }

  async function softDeleteJob(projectId, jobId, deletedAtMs = Date.now()) {
    const pid = toOptionalTrimmedString(projectId);
    const jid = toOptionalTrimmedString(jobId);
    if (!pid || !jid) return null;

    const ts = Number(deletedAtMs);
    if (!Number.isFinite(ts)) {
      throw new ValidationError('deletedAtMs must be a finite epoch millisecond number.', {
        code: 'INVALID_DELETED_AT_MS',
        field: 'deletedAtMs',
      });
    }

    const res = await db.query(
      `
      UPDATE sched_jobs
      SET deleted_at_ms = $3,
          enabled = false
      WHERE project_id = $1
        AND id = $2
        AND deleted_at_ms IS NULL
      RETURNING *
      `,
      [pid, jid, Math.trunc(ts)],
    );
    if (res.rows.length === 0) return null;

    const actions = await fetchActionsForJob(db, jid);
    return mapJobRow(res.rows[0], actions);
  }

  /**
   * Idempotently record a scheduled job execution keyed by `(job_id, job_revision, scheduled_ms)`.
   * Repeated calls with the same key return the original persisted run without throwing.
   */
  async function recordRun(input) {
    if (!input || typeof input !== 'object') {
      throw new ValidationError('recordRun requires a run payload object.', {
        code: 'INVALID_SCHED_RUN',
        field: 'input',
      });
    }

    const id = toOptionalTrimmedString(input.id) || randomUUID();
    const jobId = toOptionalTrimmedString(input.jobId ?? input.job_id);
    const rawJobRevision =
      input.jobRevision !== undefined ? input.jobRevision : input.job_revision;
    const jobRevision = Number(rawJobRevision);
    const rawScheduledMs =
      input.scheduledMs !== undefined ? input.scheduledMs : input.scheduled_ms;
    const scheduledMs = Number(rawScheduledMs);

    const rawStartedMs =
      input.startedMs !== undefined ? input.startedMs : input.started_ms;
    let startedMs = null;
    if (rawStartedMs !== undefined && rawStartedMs !== null) {
      const parsed = Number(rawStartedMs);
      if (!Number.isFinite(parsed)) {
        throw new ValidationError('startedMs must be a finite epoch millisecond number.', {
          code: 'INVALID_STARTED_MS',
          field: 'startedMs',
        });
      }
      startedMs = Math.trunc(parsed);
    }

    const rawEndedMs =
      input.endedMs !== undefined ? input.endedMs : input.ended_ms;
    let endedMs = null;
    if (rawEndedMs !== undefined && rawEndedMs !== null) {
      const parsed = Number(rawEndedMs);
      if (!Number.isFinite(parsed)) {
        throw new ValidationError('endedMs must be a finite epoch millisecond number.', {
          code: 'INVALID_ENDED_MS',
          field: 'endedMs',
        });
      }
      endedMs = Math.trunc(parsed);
    }

    const outcome = toOptionalTrimmedString(input.outcome);
    const rawDetail =
      input.detailJson !== undefined ? input.detailJson : input.detail_json;
    const detailJson = JSON.stringify(
      rawDetail && typeof rawDetail === 'object' ? rawDetail : {},
    );

    if (!jobId) {
      throw new ValidationError('recordRun requires jobId.', {
        code: 'MISSING_JOB_ID',
        field: 'jobId',
      });
    }
    if (!Number.isInteger(jobRevision) || jobRevision <= 0) {
      throw new ValidationError('recordRun requires a positive integer jobRevision.', {
        code: 'INVALID_JOB_REVISION',
        field: 'jobRevision',
      });
    }
    if (!Number.isFinite(scheduledMs)) {
      throw new ValidationError('recordRun requires a finite scheduledMs.', {
        code: 'INVALID_SCHEDULED_MS',
        field: 'scheduledMs',
      });
    }
    if (!outcome || !VALID_RUN_OUTCOMES.has(outcome)) {
      throw new ValidationError(
        `outcome must be one of: ${Array.from(VALID_RUN_OUTCOMES).join(', ')}`,
        { code: 'INVALID_RUN_OUTCOME', field: 'outcome' },
      );
    }

    const scheduledInt = Math.trunc(scheduledMs);

    const insertRes = await db.query(
      `
      INSERT INTO sched_runs (
        id, job_id, job_revision, scheduled_ms, started_ms, ended_ms, outcome, detail_json
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
      ON CONFLICT (job_id, job_revision, scheduled_ms) DO NOTHING
      RETURNING *
      `,
      [id, jobId, jobRevision, scheduledInt, startedMs, endedMs, outcome, detailJson],
    );

    if (insertRes.rows.length > 0) {
      return mapRunRow(insertRes.rows[0]);
    }

    const existingRes = await db.query(
      `
      SELECT *
      FROM sched_runs
      WHERE job_id = $1
        AND job_revision = $2
        AND scheduled_ms = $3
      `,
      [jobId, jobRevision, scheduledInt],
    );
    return mapRunRow(existingRes.rows[0]);
  }

  async function listRuns(filter = {}) {
    const f =
      typeof filter === 'string'
        ? { projectId: filter }
        : filter && typeof filter === 'object'
          ? filter
          : {};

    const projectId = toOptionalTrimmedString(f.projectId ?? f.project_id);
    const jobId = toOptionalTrimmedString(f.jobId ?? f.job_id);
    const rawFromMs = f.fromMs !== undefined ? f.fromMs : f.from_ms;
    const rawToMs = f.toMs !== undefined ? f.toMs : f.to_ms;
    const outcome = toOptionalTrimmedString(f.outcome);
    const rawLimit = f.limit;

    const params = [];
    const where = [];

    if (projectId) {
      params.push(projectId);
      where.push(`j.project_id = $${params.length}`);
    }
    if (jobId) {
      params.push(jobId);
      where.push(`r.job_id = $${params.length}`);
    }
    if (rawFromMs !== undefined && rawFromMs !== null) {
      const fromMs = Number(rawFromMs);
      if (!Number.isFinite(fromMs)) {
        throw new ValidationError('fromMs must be a finite epoch millisecond number.', {
          code: 'INVALID_FROM_MS',
          field: 'fromMs',
        });
      }
      params.push(Math.trunc(fromMs));
      where.push(`r.scheduled_ms >= $${params.length}`);
    }
    if (rawToMs !== undefined && rawToMs !== null) {
      const toMs = Number(rawToMs);
      if (!Number.isFinite(toMs)) {
        throw new ValidationError('toMs must be a finite epoch millisecond number.', {
          code: 'INVALID_TO_MS',
          field: 'toMs',
        });
      }
      params.push(Math.trunc(toMs));
      where.push(`r.scheduled_ms <= $${params.length}`);
    }
    if (outcome) {
      if (!VALID_RUN_OUTCOMES.has(outcome)) {
        throw new ValidationError(
          `outcome must be one of: ${Array.from(VALID_RUN_OUTCOMES).join(', ')}`,
          { code: 'INVALID_RUN_OUTCOME', field: 'outcome' },
        );
      }
      params.push(outcome);
      where.push(`r.outcome = $${params.length}`);
    }

    let limit = 100;
    if (rawLimit !== undefined && rawLimit !== null) {
      const parsedLimit = Number(rawLimit);
      if (!Number.isInteger(parsedLimit) || parsedLimit <= 0) {
        throw new ValidationError('limit must be a positive integer.', {
          code: 'INVALID_LIMIT',
          field: 'limit',
        });
      }
      limit = parsedLimit;
    }

    params.push(limit);
    const limitPlaceholder = `$${params.length}`;
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

    const res = await db.query(
      `
      SELECT
        r.id,
        r.job_id,
        r.job_revision,
        r.scheduled_ms,
        r.started_ms,
        r.ended_ms,
        r.outcome,
        r.detail_json,
        j.project_id,
        j.name AS job_name
      FROM sched_runs r
      INNER JOIN sched_jobs j ON j.id = r.job_id
      ${whereSql}
      ORDER BY r.scheduled_ms DESC, r.id ASC
      LIMIT ${limitPlaceholder}
      `,
      params,
    );

    return res.rows.map(mapRunRow);
  }

  return {
    createCalendar,
    addCalendarException,
    isBlackoutDate,
    createJobWithActions,
    getJobWithActions,
    listJobs,
    softDeleteJob,
    recordRun,
    listRuns,
  };
}
