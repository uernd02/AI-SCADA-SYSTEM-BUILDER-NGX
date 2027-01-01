// PostgreSQL 16 ISA-88 Recipe & Batch Execution repository for mod_recipes:
// recipe_templates, recipe_versions, recipe_items, recipe_executions, recipe_execution_steps.
// 100% parameterized SQL ($1, $2, ...) — zero value interpolation.

import { randomUUID } from 'node:crypto';
import { ValidationError } from '../../domain/validators.mjs';

const VALID_VERSION_STATUSES = Object.freeze(['DRAFT', 'APPROVED', 'RETIRED']);
const VALID_VERSION_STATUS_SET = new Set(VALID_VERSION_STATUSES);

const VALID_EXECUTION_STATUSES = Object.freeze(['RUNNING', 'VERIFIED', 'FAILED', 'ABORTED']);
const VALID_TERMINAL_EXECUTION_STATUSES = Object.freeze(['VERIFIED', 'FAILED', 'ABORTED']);
const VALID_TERMINAL_EXECUTION_STATUS_SET = new Set(VALID_TERMINAL_EXECUTION_STATUSES);

const VALID_STEP_STATUSES = Object.freeze(['OK', 'MISMATCH', 'TIMEOUT', 'ERROR']);
const VALID_STEP_STATUS_SET = new Set(VALID_STEP_STATUSES);

const runInTx = (db, fn) => {
  if (typeof db.withTx === 'function') return db.withTx(fn);
  if (typeof db.withTransaction === 'function') return db.withTransaction(fn);
  return fn(db);
};

function toNullableString(val) {
  if (val === null || val === undefined) return null;
  return String(val);
}

function toNullableNumber(val) {
  if (val === null || val === undefined) return null;
  const num = Number(val);
  return Number.isFinite(num) ? num : null;
}

function toOptionalTrimmedString(val) {
  if (val === null || val === undefined) return null;
  const trimmed = String(val).trim();
  return trimmed.length > 0 ? trimmed : null;
}

function toRequiredValueString(val, field, maxLen = 120) {
  if (val === null || val === undefined) {
    throw new ValidationError(`${field} is required.`, {
      code: 'MISSING_VALUE',
      field,
    });
  }
  const str = String(val).trim();
  if (str.length === 0) {
    throw new ValidationError(`${field} must be a non-empty string.`, {
      code: 'EMPTY_VALUE',
      field,
    });
  }
  if (str.length > maxLen) {
    throw new ValidationError(`${field} must not exceed ${maxLen} characters.`, {
      code: 'VALUE_TOO_LONG',
      field,
    });
  }
  return str;
}

function mapTemplateRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    code: String(row.code),
    name: String(row.name),
    isActive: Boolean(row.is_active),
    updatedAtMs: Number(row.updated_at_ms),
  };
}

function mapVersionRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    recipeId: String(row.recipe_id),
    versionNo: Number(row.version_no),
    status: String(row.status),
    approvedByUserId: toNullableString(row.approved_by_user_id),
    createdAtMs: Number(row.created_at_ms),
  };
}

function mapItemRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    recipeVersionId: String(row.recipe_version_id),
    tagId: Number(row.tag_id),
    targetValue: String(row.target_value),
    minTolerance: toNullableNumber(row.min_tolerance),
    maxTolerance: toNullableNumber(row.max_tolerance),
    stepOrder: Number(row.step_order ?? 0),
    ...(row.tag_key !== undefined ? { tagKey: toNullableString(row.tag_key) } : {}),
    ...(row.display_name !== undefined ? { displayName: toNullableString(row.display_name) } : {}),
    ...(row.unit !== undefined ? { unit: toNullableString(row.unit) } : {}),
  };
}

function mapExecutionRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    recipeVersionId: String(row.recipe_version_id),
    batchCode: String(row.batch_code),
    status: String(row.status),
    startedByUserId: toNullableString(row.started_by_user_id),
    startedAtMs: Number(row.started_at_ms),
    endedAtMs: toNullableNumber(row.ended_at_ms),
  };
}

function mapExecutionStepRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    executionId: String(row.execution_id),
    tagId: Number(row.tag_id),
    stepOrder: Number(row.step_order ?? 0),
    writtenValue: String(row.written_value),
    verifiedFeedbackValue: toNullableString(row.verified_feedback_value),
    stepStatus: String(row.step_status),
    executedAtMs: Number(row.executed_at_ms),
    ...(row.tag_key !== undefined ? { tagKey: toNullableString(row.tag_key) } : {}),
    ...(row.display_name !== undefined ? { displayName: toNullableString(row.display_name) } : {}),
    ...(row.unit !== undefined ? { unit: toNullableString(row.unit) } : {}),
  };
}

function normalizeRecipeItemInput(item, index) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new ValidationError(`Recipe item at index ${index} must be an object.`, {
      code: 'INVALID_RECIPE_ITEM',
      field: `items[${index}]`,
    });
  }

  const id = toOptionalTrimmedString(item.id) || randomUUID();
  const tagId = Number(item.tagId ?? item.tag_id);
  if (!Number.isInteger(tagId) || tagId <= 0) {
    throw new ValidationError(`items[${index}].tagId must be a positive integer.`, {
      code: 'INVALID_TAG_ID',
      field: `items[${index}].tagId`,
    });
  }

  const rawTarget = item.targetValue !== undefined ? item.targetValue : item.target_value;
  const targetValue = toRequiredValueString(rawTarget, `items[${index}].targetValue`, 120);

  const rawMinTol = item.minTolerance !== undefined ? item.minTolerance : item.min_tolerance;
  let minTolerance = null;
  if (rawMinTol !== undefined && rawMinTol !== null) {
    const num = Number(rawMinTol);
    if (!Number.isFinite(num)) {
      throw new ValidationError(`items[${index}].minTolerance must be a finite number.`, {
        code: 'INVALID_MIN_TOLERANCE',
        field: `items[${index}].minTolerance`,
      });
    }
    minTolerance = num;
  }

  const rawMaxTol = item.maxTolerance !== undefined ? item.maxTolerance : item.max_tolerance;
  let maxTolerance = null;
  if (rawMaxTol !== undefined && rawMaxTol !== null) {
    const num = Number(rawMaxTol);
    if (!Number.isFinite(num)) {
      throw new ValidationError(`items[${index}].maxTolerance must be a finite number.`, {
        code: 'INVALID_MAX_TOLERANCE',
        field: `items[${index}].maxTolerance`,
      });
    }
    maxTolerance = num;
  }

  if (minTolerance !== null && maxTolerance !== null && minTolerance > maxTolerance) {
    throw new ValidationError(
      `items[${index}].minTolerance must be <= maxTolerance.`,
      { code: 'INVALID_TOLERANCE_RANGE', field: `items[${index}].minTolerance` },
    );
  }

  const rawOrder = item.stepOrder !== undefined ? item.stepOrder : item.step_order;
  const stepOrder = rawOrder === undefined || rawOrder === null ? index : Number(rawOrder);
  if (!Number.isInteger(stepOrder)) {
    throw new ValidationError(`items[${index}].stepOrder must be an integer.`, {
      code: 'INVALID_STEP_ORDER',
      field: `items[${index}].stepOrder`,
    });
  }

  return {
    id,
    tagId,
    targetValue,
    minTolerance,
    maxTolerance,
    stepOrder,
  };
}

async function fetchVersionItems(runner, versionId) {
  const res = await runner.query(
    `
    SELECT
      ri.id,
      ri.recipe_version_id,
      ri.tag_id,
      ri.target_value,
      ri.min_tolerance,
      ri.max_tolerance,
      ri.step_order,
      t.tag_key,
      t.display_name,
      t.unit
    FROM recipe_items ri
    LEFT JOIN core_tags t ON t.tag_id = ri.tag_id
    WHERE ri.recipe_version_id = $1
    ORDER BY ri.step_order ASC, ri.id ASC
    `,
    [versionId],
  );
  return res.rows.map(mapItemRow);
}

async function fetchExecutionSteps(runner, executionId) {
  const res = await runner.query(
    `
    SELECT
      s.id,
      s.execution_id,
      s.tag_id,
      s.step_order,
      s.written_value,
      s.verified_feedback_value,
      s.step_status,
      s.executed_at_ms,
      t.tag_key,
      t.display_name,
      t.unit
    FROM recipe_execution_steps s
    LEFT JOIN core_tags t ON t.tag_id = s.tag_id
    WHERE s.execution_id = $1
    ORDER BY s.step_order ASC, s.executed_at_ms ASC, s.id ASC
    `,
    [executionId],
  );
  return res.rows.map(mapExecutionStepRow);
}

/**
 * Create ISA-88 Recipe & Batch Execution repository (`mod_recipes`).
 *
 * @param {{ query: Function, withTx?: Function, withTransaction?: Function }} db
 */
export function createRecipeRepo(db) {
  if (!db || typeof db.query !== 'function') {
    throw new Error('createRecipeRepo requires a pgPool adapter with query().');
  }

  /**
   * Create a recipe template under a project.
   */
  async function createTemplate(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new ValidationError('createTemplate requires a template payload object.', {
        code: 'INVALID_RECIPE_TEMPLATE',
        field: 'input',
      });
    }

    const id = toOptionalTrimmedString(input.id) || randomUUID();
    const projectId = toOptionalTrimmedString(input.projectId ?? input.project_id);
    if (!projectId) {
      throw new ValidationError('createTemplate requires projectId.', {
        code: 'MISSING_PROJECT_ID',
        field: 'projectId',
      });
    }

    const code = toOptionalTrimmedString(input.code);
    if (!code || code.length > 60) {
      throw new ValidationError('code must be a non-empty string up to 60 characters.', {
        code: 'INVALID_RECIPE_CODE',
        field: 'code',
      });
    }

    const name = toOptionalTrimmedString(input.name);
    if (!name || name.length > 160) {
      throw new ValidationError('name must be a non-empty string up to 160 characters.', {
        code: 'INVALID_RECIPE_NAME',
        field: 'name',
      });
    }

    const rawActive = input.isActive !== undefined ? input.isActive : input.is_active;
    const isActive = rawActive !== undefined ? Boolean(rawActive) : true;

    const updatedAtMs = Number(input.updatedAtMs ?? input.updated_at_ms ?? Date.now());
    if (!Number.isFinite(updatedAtMs)) {
      throw new ValidationError('updatedAtMs must be a finite epoch millisecond number.', {
        code: 'INVALID_UPDATED_AT_MS',
        field: 'updatedAtMs',
      });
    }

    const res = await db.query(
      `
      INSERT INTO recipe_templates (
        id, project_id, code, name, is_active, updated_at_ms
      ) VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING *
      `,
      [id, projectId, code, name, isActive, Math.trunc(updatedAtMs)],
    );

    return mapTemplateRow(res.rows[0]);
  }

  /**
   * List recipe templates for a project.
   */
  async function listTemplates(projectId, filter = {}) {
    const pid = toOptionalTrimmedString(projectId);
    if (!pid) return [];

    const params = [pid];
    const where = ['project_id = $1'];

    if (filter && typeof filter === 'object') {
      const rawActive = filter.isActive !== undefined ? filter.isActive : filter.is_active;
      if (rawActive !== undefined) {
        params.push(Boolean(rawActive));
        where.push(`is_active = $${params.length}`);
      } else if (filter.activeOnly) {
        params.push(true);
        where.push(`is_active = $${params.length}`);
      }
    }

    const res = await db.query(
      `
      SELECT *
      FROM recipe_templates
      WHERE ${where.join(' AND ')}
      ORDER BY name ASC, code ASC, id ASC
      `,
      params,
    );

    return res.rows.map(mapTemplateRow);
  }

  /**
   * Atomically create a recipe version along with all its parameter items.
   */
  async function createVersionWithItems(input = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new ValidationError('createVersionWithItems requires a payload object.', {
        code: 'INVALID_RECIPE_VERSION',
        field: 'input',
      });
    }

    const id = toOptionalTrimmedString(input.id) || randomUUID();
    const recipeId = toOptionalTrimmedString(input.recipeId ?? input.recipe_id);
    if (!recipeId) {
      throw new ValidationError('createVersionWithItems requires recipeId.', {
        code: 'MISSING_RECIPE_ID',
        field: 'recipeId',
      });
    }

    const rawVersionNo = input.versionNo !== undefined ? input.versionNo : input.version_no;
    let explicitVersionNo = null;
    if (rawVersionNo !== undefined && rawVersionNo !== null) {
      const num = Number(rawVersionNo);
      if (!Number.isInteger(num) || num <= 0) {
        throw new ValidationError('versionNo must be a positive integer.', {
          code: 'INVALID_VERSION_NO',
          field: 'versionNo',
        });
      }
      explicitVersionNo = num;
    }

    const status = toOptionalTrimmedString(input.status ?? 'DRAFT');
    if (!status || !VALID_VERSION_STATUS_SET.has(status)) {
      throw new ValidationError(
        `status must be one of: ${VALID_VERSION_STATUSES.join(', ')}`,
        { code: 'INVALID_VERSION_STATUS', field: 'status' },
      );
    }

    const rawApprovedBy =
      input.approvedByUserId !== undefined ? input.approvedByUserId : input.approved_by_user_id;
    const approvedByUserId = toOptionalTrimmedString(rawApprovedBy);

    const createdAtMs = Number(input.createdAtMs ?? input.created_at_ms ?? Date.now());
    if (!Number.isFinite(createdAtMs)) {
      throw new ValidationError('createdAtMs must be a finite epoch millisecond number.', {
        code: 'INVALID_CREATED_AT_MS',
        field: 'createdAtMs',
      });
    }

    const rawItems = input.items ?? [];
    if (!Array.isArray(rawItems)) {
      throw new ValidationError('items must be an array.', {
        code: 'INVALID_ITEMS_ARRAY',
        field: 'items',
      });
    }

    const normalizedItems = rawItems.map((item, idx) => normalizeRecipeItemInput(item, idx));

    return runInTx(db, async (tx) => {
      let versionNo = explicitVersionNo;
      if (versionNo === null) {
        const nextRes = await tx.query(
          `
          SELECT COALESCE(MAX(version_no), 0)::int + 1 AS next_version_no
          FROM recipe_versions
          WHERE recipe_id = $1
          `,
          [recipeId],
        );
        versionNo = Number(nextRes.rows[0]?.next_version_no ?? 1);
      }

      const verRes = await tx.query(
        `
        INSERT INTO recipe_versions (
          id, recipe_id, version_no, status, approved_by_user_id, created_at_ms
        ) VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING *
        `,
        [id, recipeId, versionNo, status, approvedByUserId, Math.trunc(createdAtMs)],
      );

      for (const item of normalizedItems) {
        await tx.query(
          `
          INSERT INTO recipe_items (
            id, recipe_version_id, tag_id, target_value, min_tolerance, max_tolerance, step_order
          ) VALUES ($1, $2, $3, $4, $5, $6, $7)
          `,
          [
            item.id,
            id,
            item.tagId,
            item.targetValue,
            item.minTolerance,
            item.maxTolerance,
            item.stepOrder,
          ],
        );
      }

      const items = await fetchVersionItems(tx, id);
      return {
        ...mapVersionRow(verRes.rows[0]),
        items,
      };
    });
  }

  /**
   * Approve a recipe version (records soft `approved_by_user_id` without hard FK to `mod_auth`).
   * Supports `approveVersion({ versionId, approvedByUserId, retirePrevious })`
   * or `approveVersion(versionId, approvedByUserId)`.
   */
  async function approveVersion(inputOrVersionId, maybeApprovedByUserId) {
    let versionId;
    let approvedByUserId;
    let retirePrevious = false;

    if (typeof inputOrVersionId === 'string') {
      versionId = toOptionalTrimmedString(inputOrVersionId);
      approvedByUserId = toOptionalTrimmedString(maybeApprovedByUserId);
    } else if (inputOrVersionId && typeof inputOrVersionId === 'object') {
      versionId = toOptionalTrimmedString(
        inputOrVersionId.versionId ?? inputOrVersionId.version_id,
      );
      approvedByUserId = toOptionalTrimmedString(
        inputOrVersionId.approvedByUserId ?? inputOrVersionId.approved_by_user_id,
      );
      retirePrevious = Boolean(
        inputOrVersionId.retirePrevious ?? inputOrVersionId.retire_previous ?? false,
      );
    }

    if (!versionId) {
      throw new ValidationError('approveVersion requires versionId.', {
        code: 'MISSING_VERSION_ID',
        field: 'versionId',
      });
    }

    return runInTx(db, async (tx) => {
      const existingRes = await tx.query(
        `SELECT * FROM recipe_versions WHERE id = $1 FOR UPDATE`,
        [versionId],
      );
      const existing = existingRes.rows[0];
      if (!existing) return null;

      if (existing.status === 'RETIRED') {
        throw new ValidationError('Cannot approve a RETIRED recipe version.', {
          code: 'VERSION_RETIRED',
          field: 'status',
        });
      }

      if (retirePrevious) {
        await tx.query(
          `
          UPDATE recipe_versions
          SET status = 'RETIRED'
          WHERE recipe_id = $1 AND id <> $2 AND status = 'APPROVED'
          `,
          [existing.recipe_id, versionId],
        );
      }

      const updatedRes = await tx.query(
        `
        UPDATE recipe_versions
        SET status = 'APPROVED',
            approved_by_user_id = $2
        WHERE id = $1
        RETURNING *
        `,
        [versionId, approvedByUserId],
      );

      return mapVersionRow(updatedRes.rows[0]);
    });
  }

  /**
   * Fetch a recipe version along with its ordered parameter items.
   */
  async function getVersionWithItems(versionId) {
    const vid = toOptionalTrimmedString(versionId);
    if (!vid) return null;

    const verRes = await db.query(
      `SELECT * FROM recipe_versions WHERE id = $1`,
      [vid],
    );
    const verRow = verRes.rows[0];
    if (!verRow) return null;

    const items = await fetchVersionItems(db, vid);
    return {
      ...mapVersionRow(verRow),
      items,
    };
  }

  /**
   * Start a new ISA-88 recipe batch execution in `RUNNING` state.
   */
  async function startExecution(input = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new ValidationError('startExecution requires an execution payload object.', {
        code: 'INVALID_EXECUTION_PAYLOAD',
        field: 'input',
      });
    }

    const id = toOptionalTrimmedString(input.id) || randomUUID();
    const projectId = toOptionalTrimmedString(input.projectId ?? input.project_id);
    if (!projectId) {
      throw new ValidationError('startExecution requires projectId.', {
        code: 'MISSING_PROJECT_ID',
        field: 'projectId',
      });
    }

    const recipeVersionId = toOptionalTrimmedString(
      input.recipeVersionId ?? input.recipe_version_id,
    );
    if (!recipeVersionId) {
      throw new ValidationError('startExecution requires recipeVersionId.', {
        code: 'MISSING_RECIPE_VERSION_ID',
        field: 'recipeVersionId',
      });
    }

    const batchCode = toOptionalTrimmedString(input.batchCode ?? input.batch_code);
    if (!batchCode || batchCode.length > 80) {
      throw new ValidationError('batchCode must be a non-empty string up to 80 characters.', {
        code: 'INVALID_BATCH_CODE',
        field: 'batchCode',
      });
    }

    const rawStartedBy =
      input.startedByUserId !== undefined ? input.startedByUserId : input.started_by_user_id;
    const startedByUserId = toOptionalTrimmedString(rawStartedBy);

    const startedAtMs = Number(input.startedAtMs ?? input.started_at_ms ?? Date.now());
    if (!Number.isFinite(startedAtMs)) {
      throw new ValidationError('startedAtMs must be a finite epoch millisecond number.', {
        code: 'INVALID_STARTED_AT_MS',
        field: 'startedAtMs',
      });
    }

    const res = await db.query(
      `
      INSERT INTO recipe_executions (
        id, project_id, recipe_version_id, batch_code, status,
        started_by_user_id, started_at_ms, ended_at_ms
      ) VALUES ($1, $2, $3, $4, 'RUNNING', $5, $6, NULL)
      RETURNING *
      `,
      [id, projectId, recipeVersionId, batchCode, startedByUserId, Math.trunc(startedAtMs)],
    );

    return mapExecutionRow(res.rows[0]);
  }

  /**
   * Record an individual setpoint write + readback verification step for a batch execution.
   */
  async function recordExecutionStep(input = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new ValidationError('recordExecutionStep requires a step payload object.', {
        code: 'INVALID_EXECUTION_STEP',
        field: 'input',
      });
    }

    const id = toOptionalTrimmedString(input.id) || randomUUID();
    const executionId = toOptionalTrimmedString(input.executionId ?? input.execution_id);
    if (!executionId) {
      throw new ValidationError('recordExecutionStep requires executionId.', {
        code: 'MISSING_EXECUTION_ID',
        field: 'executionId',
      });
    }

    const tagId = Number(input.tagId ?? input.tag_id);
    if (!Number.isInteger(tagId) || tagId <= 0) {
      throw new ValidationError('tagId must be a positive integer.', {
        code: 'INVALID_TAG_ID',
        field: 'tagId',
      });
    }

    const rawOrder = input.stepOrder !== undefined ? input.stepOrder : input.step_order;
    const stepOrder = rawOrder === undefined || rawOrder === null ? 0 : Number(rawOrder);
    if (!Number.isInteger(stepOrder)) {
      throw new ValidationError('stepOrder must be an integer.', {
        code: 'INVALID_STEP_ORDER',
        field: 'stepOrder',
      });
    }

    const rawWritten = input.writtenValue !== undefined ? input.writtenValue : input.written_value;
    const writtenValue = toRequiredValueString(rawWritten, 'writtenValue', 120);

    const rawFeedback =
      input.verifiedFeedbackValue !== undefined
        ? input.verifiedFeedbackValue
        : input.verified_feedback_value;
    let verifiedFeedbackValue = null;
    if (rawFeedback !== undefined && rawFeedback !== null) {
      verifiedFeedbackValue = String(rawFeedback);
      if (verifiedFeedbackValue.length > 120) {
        throw new ValidationError('verifiedFeedbackValue must not exceed 120 characters.', {
          code: 'VALUE_TOO_LONG',
          field: 'verifiedFeedbackValue',
        });
      }
    }

    const stepStatus = toOptionalTrimmedString(input.stepStatus ?? input.step_status);
    if (!stepStatus || !VALID_STEP_STATUS_SET.has(stepStatus)) {
      throw new ValidationError(
        `stepStatus must be one of: ${VALID_STEP_STATUSES.join(', ')}`,
        { code: 'INVALID_STEP_STATUS', field: 'stepStatus' },
      );
    }

    const executedAtMs = Number(input.executedAtMs ?? input.executed_at_ms ?? Date.now());
    if (!Number.isFinite(executedAtMs)) {
      throw new ValidationError('executedAtMs must be a finite epoch millisecond number.', {
        code: 'INVALID_EXECUTED_AT_MS',
        field: 'executedAtMs',
      });
    }

    const res = await db.query(
      `
      INSERT INTO recipe_execution_steps (
        id, execution_id, tag_id, step_order,
        written_value, verified_feedback_value, step_status, executed_at_ms
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      RETURNING *
      `,
      [
        id,
        executionId,
        tagId,
        stepOrder,
        writtenValue,
        verifiedFeedbackValue,
        stepStatus,
        Math.trunc(executedAtMs),
      ],
    );

    return mapExecutionStepRow(res.rows[0]);
  }

  /**
   * Transition a recipe execution to a terminal state (`VERIFIED`, `FAILED`, or `ABORTED`).
   * Supports `completeExecution(executionId, status, endedAtMs)` or
   * `completeExecution({ executionId, status, endedAtMs })`.
   */
  async function completeExecution(executionIdOrInput, maybeStatus, maybeEndedAtMs) {
    let executionId;
    let status;
    let endedAtMs;

    if (executionIdOrInput && typeof executionIdOrInput === 'object') {
      executionId = toOptionalTrimmedString(
        executionIdOrInput.executionId ?? executionIdOrInput.execution_id,
      );
      status = toOptionalTrimmedString(executionIdOrInput.status);
      endedAtMs = Number(
        executionIdOrInput.endedAtMs ?? executionIdOrInput.ended_at_ms ?? Date.now(),
      );
    } else {
      executionId = toOptionalTrimmedString(executionIdOrInput);
      status = toOptionalTrimmedString(maybeStatus);
      endedAtMs = Number(maybeEndedAtMs ?? Date.now());
    }

    if (!executionId) {
      throw new ValidationError('completeExecution requires executionId.', {
        code: 'MISSING_EXECUTION_ID',
        field: 'executionId',
      });
    }

    if (!status || !VALID_TERMINAL_EXECUTION_STATUS_SET.has(status)) {
      throw new ValidationError(
        `status must be a terminal execution status (${VALID_TERMINAL_EXECUTION_STATUSES.join(', ')}); valid statuses overall: ${VALID_EXECUTION_STATUSES.join(', ')}.`,
        { code: 'INVALID_EXECUTION_STATUS', field: 'status' },
      );
    }

    if (!Number.isFinite(endedAtMs)) {
      throw new ValidationError('endedAtMs must be a finite epoch millisecond number.', {
        code: 'INVALID_ENDED_AT_MS',
        field: 'endedAtMs',
      });
    }

    const res = await db.query(
      `
      UPDATE recipe_executions
      SET status = $2,
          ended_at_ms = $3
      WHERE id = $1
      RETURNING *
      `,
      [executionId, status, Math.trunc(endedAtMs)],
    );

    return mapExecutionRow(res.rows[0]);
  }

  /**
   * Fetch a recipe execution along with all its ordered execution steps.
   */
  async function getExecutionWithSteps(executionId) {
    const eid = toOptionalTrimmedString(executionId);
    if (!eid) return null;

    const execRes = await db.query(
      `SELECT * FROM recipe_executions WHERE id = $1`,
      [eid],
    );
    const execRow = execRes.rows[0];
    if (!execRow) return null;

    const steps = await fetchExecutionSteps(db, eid);
    return {
      ...mapExecutionRow(execRow),
      steps,
    };
  }

  return {
    createTemplate,
    listTemplates,
    createVersionWithItems,
    approveVersion,
    getVersionWithItems,
    startExecution,
    recordExecutionStep,
    completeExecution,
    getExecutionWithSteps,
  };
}
