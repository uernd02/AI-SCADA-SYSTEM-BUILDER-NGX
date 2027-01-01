// PostgreSQL 16 Reporting & Scheduled Exports repository for mod_reports:
// report_templates, report_schedules, report_runs.
// 100% parameterized SQL ($1, $2, ...) — zero value interpolation.

import { REPORT_KINDS } from '../../domain/constants.mjs';
import { generateUuidV7, sha256Hex } from '../../domain/security.mjs';
import { ValidationError } from '../../domain/validators.mjs';

const VALID_REPORT_KINDS = new Set(REPORT_KINDS);
const VALID_FORMATS = new Set(['pdf', 'csv', 'html', 'json']);
const VALID_TRIGGER_TYPES = new Set(['manual', 'scheduled']);
const VALID_RUN_STATUSES = new Set(['QUEUED', 'READY', 'FAILED']);
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

function toOptionalTrimmedString(val) {
  if (val === null || val === undefined) return null;
  const trimmed = String(val).trim();
  return trimmed.length > 0 ? trimmed : null;
}

function toNullableString(val) {
  if (val === null || val === undefined) return null;
  return String(val);
}

function toNullableNumber(val) {
  if (val === null || val === undefined) return null;
  const num = Number(val);
  return Number.isFinite(num) ? num : null;
}

function normalizeJsonObject(val, field) {
  if (val === undefined || val === null) {
    return {};
  }
  if (typeof val !== 'object' || Array.isArray(val)) {
    throw new ValidationError(`${field} must be a JSON object.`, {
      code: 'INVALID_JSON_OBJECT',
      field,
    });
  }
  return val;
}

function resolveArtifactSha256(artifactContentOrSha256, explicitSha256, explicitContent) {
  if (explicitSha256 !== undefined && explicitSha256 !== null) {
    const trimmed = String(explicitSha256).trim();
    if (trimmed.length === 0) return null;
    if (trimmed.length > 64) {
      throw new ValidationError('artifactSha256 must not exceed 64 characters.', {
        code: 'INVALID_ARTIFACT_SHA256',
        field: 'artifactSha256',
      });
    }
    return SHA256_HEX_RE.test(trimmed) ? trimmed.toLowerCase() : trimmed;
  }

  if (explicitContent !== undefined && explicitContent !== null) {
    if (
      typeof explicitContent !== 'string' &&
      !Buffer.isBuffer(explicitContent) &&
      !(explicitContent instanceof Uint8Array)
    ) {
      throw new ValidationError('artifactContent must be a string, Buffer, or Uint8Array.', {
        code: 'INVALID_ARTIFACT_CONTENT',
        field: 'artifactContent',
      });
    }
    return sha256Hex(explicitContent);
  }

  if (artifactContentOrSha256 === undefined || artifactContentOrSha256 === null) {
    return null;
  }

  if (
    Buffer.isBuffer(artifactContentOrSha256) ||
    artifactContentOrSha256 instanceof Uint8Array
  ) {
    return sha256Hex(artifactContentOrSha256);
  }

  if (typeof artifactContentOrSha256 === 'string') {
    if (SHA256_HEX_RE.test(artifactContentOrSha256)) {
      return artifactContentOrSha256.toLowerCase();
    }
    return sha256Hex(artifactContentOrSha256);
  }

  throw new ValidationError(
    'artifactContentOrSha256 must be a SHA-256 hex string, string content, Buffer, or Uint8Array.',
    {
      code: 'INVALID_ARTIFACT_CONTENT_OR_SHA256',
      field: 'artifactContentOrSha256',
    },
  );
}

function mapTemplateRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    name: String(row.name),
    reportKind: String(row.report_kind),
    sectionsConfigJson:
      row.sections_config_json && typeof row.sections_config_json === 'object'
        ? row.sections_config_json
        : {},
    updatedAtMs: Number(row.updated_at_ms),
  };
}

function mapScheduleRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    templateId: String(row.template_id),
    cronExpr: String(row.cron_expr),
    timezone: String(row.timezone),
    outputFormat: String(row.output_format),
    enabled: Boolean(row.enabled),
    nextRunMs: toNullableNumber(row.next_run_ms),
    lastRunMs: toNullableNumber(row.last_run_ms),
    updatedAtMs: Number(row.updated_at_ms),
  };
}

function mapRunRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    templateId: String(row.template_id),
    scheduleId: toNullableString(row.schedule_id),
    projectId: String(row.project_id),
    triggerType: String(row.trigger_type),
    generatedByUserId: toNullableString(row.generated_by_user_id),
    windowFromMs: Number(row.window_from_ms),
    windowToMs: Number(row.window_to_ms),
    format: String(row.format),
    status: String(row.status),
    artifactPath: toNullableString(row.artifact_path),
    artifactSha256: toNullableString(row.artifact_sha256),
    summarySnapshotJson:
      row.summary_snapshot_json && typeof row.summary_snapshot_json === 'object'
        ? row.summary_snapshot_json
        : {},
    createdAtMs: Number(row.created_at_ms),
  };
}

/**
 * Create Reporting & Scheduled Exports repository (`mod_reports`).
 *
 * @param {{ query: Function }} db
 */
export function createReportRepo(db) {
  if (!db || typeof db.query !== 'function') {
    throw new Error('createReportRepo requires a pgPool adapter with query().');
  }

  async function createTemplate(input) {
    if (!input || typeof input !== 'object') {
      throw new ValidationError('createTemplate requires an input object.', {
        code: 'INVALID_REPORT_TEMPLATE',
        field: 'input',
      });
    }

    const id = toOptionalTrimmedString(input.id) || generateUuidV7();
    const projectId = toOptionalTrimmedString(input.projectId ?? input.project_id);
    const name = toOptionalTrimmedString(input.name);
    const reportKind = toOptionalTrimmedString(input.reportKind ?? input.report_kind);
    const sectionsConfigJson = normalizeJsonObject(
      input.sectionsConfigJson !== undefined
        ? input.sectionsConfigJson
        : input.sections_config_json,
      'sectionsConfigJson',
    );
    const updatedAtMs = Number(input.updatedAtMs ?? input.updated_at_ms ?? Date.now());

    if (!projectId) {
      throw new ValidationError('createTemplate requires projectId.', {
        code: 'MISSING_PROJECT_ID',
        field: 'projectId',
      });
    }
    if (!name || name.length > 160) {
      throw new ValidationError('name must be a non-empty string up to 160 characters.', {
        code: 'INVALID_TEMPLATE_NAME',
        field: 'name',
      });
    }
    if (!reportKind || !VALID_REPORT_KINDS.has(reportKind)) {
      throw new ValidationError(
        `reportKind must be one of: ${Array.from(VALID_REPORT_KINDS).join(', ')}`,
        { code: 'INVALID_REPORT_KIND', field: 'reportKind' },
      );
    }
    if (!Number.isFinite(updatedAtMs)) {
      throw new ValidationError('updatedAtMs must be a finite number.', {
        code: 'INVALID_TIMESTAMP',
        field: 'updatedAtMs',
      });
    }

    const res = await db.query(
      `
      INSERT INTO report_templates (
        id, project_id, name, report_kind, sections_config_json, updated_at_ms
      ) VALUES ($1, $2, $3, $4, $5::jsonb, $6)
      RETURNING *
      `,
      [id, projectId, name, reportKind, JSON.stringify(sectionsConfigJson), Math.trunc(updatedAtMs)],
    );

    return mapTemplateRow(res.rows[0]);
  }

  async function getTemplateById(templateId) {
    const tid = toOptionalTrimmedString(templateId);
    if (!tid) return null;
    const res = await db.query(`SELECT * FROM report_templates WHERE id = $1`, [tid]);
    return mapTemplateRow(res.rows[0]);
  }

  async function listTemplates(projectId, filter = {}) {
    const pid = toOptionalTrimmedString(projectId);
    if (!pid) return [];

    const params = [pid];
    const where = ['project_id = $1'];

    if (filter && typeof filter === 'object') {
      const kind = toOptionalTrimmedString(filter.reportKind ?? filter.report_kind);
      if (kind) {
        if (!VALID_REPORT_KINDS.has(kind)) {
          throw new ValidationError(
            `reportKind must be one of: ${Array.from(VALID_REPORT_KINDS).join(', ')}`,
            { code: 'INVALID_REPORT_KIND', field: 'reportKind' },
          );
        }
        params.push(kind);
        where.push(`report_kind = $${params.length}`);
      }
    }

    let limitClause = '';
    if (filter && filter.limit !== undefined && filter.limit !== null) {
      const limit = Number(filter.limit);
      if (!Number.isInteger(limit) || limit < 1) {
        throw new ValidationError('limit must be a positive integer.', {
          code: 'INVALID_LIMIT',
          field: 'limit',
        });
      }
      params.push(limit);
      limitClause = `LIMIT $${params.length}`;
    }

    const res = await db.query(
      `
      SELECT *
      FROM report_templates
      WHERE ${where.join(' AND ')}
      ORDER BY updated_at_ms DESC, name ASC, id ASC
      ${limitClause}
      `,
      params,
    );

    return res.rows.map(mapTemplateRow);
  }

  async function createSchedule(input) {
    if (!input || typeof input !== 'object') {
      throw new ValidationError('createSchedule requires an input object.', {
        code: 'INVALID_REPORT_SCHEDULE',
        field: 'input',
      });
    }

    const id = toOptionalTrimmedString(input.id) || generateUuidV7();
    const projectId = toOptionalTrimmedString(input.projectId ?? input.project_id);
    const templateId = toOptionalTrimmedString(input.templateId ?? input.template_id);
    const cronExpr = toOptionalTrimmedString(input.cronExpr ?? input.cron_expr);
    const timezone = toOptionalTrimmedString(input.timezone) || 'UTC';
    const outputFormat =
      toOptionalTrimmedString(input.outputFormat ?? input.output_format) || 'pdf';
    const enabled = input.enabled !== undefined ? Boolean(input.enabled) : true;
    const rawNextRun = input.nextRunMs !== undefined ? input.nextRunMs : input.next_run_ms;
    const rawLastRun = input.lastRunMs !== undefined ? input.lastRunMs : input.last_run_ms;
    const nextRunMs = toNullableNumber(rawNextRun);
    const lastRunMs = toNullableNumber(rawLastRun);
    const updatedAtMs = Number(input.updatedAtMs ?? input.updated_at_ms ?? Date.now());

    if (!projectId) {
      throw new ValidationError('createSchedule requires projectId.', {
        code: 'MISSING_PROJECT_ID',
        field: 'projectId',
      });
    }
    if (!templateId) {
      throw new ValidationError('createSchedule requires templateId.', {
        code: 'MISSING_TEMPLATE_ID',
        field: 'templateId',
      });
    }
    if (!cronExpr || cronExpr.length > 80) {
      throw new ValidationError('cronExpr must be a non-empty string up to 80 characters.', {
        code: 'INVALID_CRON_EXPR',
        field: 'cronExpr',
      });
    }
    if (timezone.length > 64) {
      throw new ValidationError('timezone must not exceed 64 characters.', {
        code: 'INVALID_TIMEZONE',
        field: 'timezone',
      });
    }
    if (!VALID_FORMATS.has(outputFormat)) {
      throw new ValidationError(
        `outputFormat must be one of: ${Array.from(VALID_FORMATS).join(', ')}`,
        { code: 'INVALID_OUTPUT_FORMAT', field: 'outputFormat' },
      );
    }
    if (!Number.isFinite(updatedAtMs)) {
      throw new ValidationError('updatedAtMs must be a finite number.', {
        code: 'INVALID_TIMESTAMP',
        field: 'updatedAtMs',
      });
    }

    const res = await db.query(
      `
      INSERT INTO report_schedules (
        id, project_id, template_id, cron_expr, timezone,
        output_format, enabled, next_run_ms, last_run_ms, updated_at_ms
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      RETURNING *
      `,
      [
        id,
        projectId,
        templateId,
        cronExpr,
        timezone,
        outputFormat,
        enabled,
        nextRunMs !== null ? Math.trunc(nextRunMs) : null,
        lastRunMs !== null ? Math.trunc(lastRunMs) : null,
        Math.trunc(updatedAtMs),
      ],
    );

    return mapScheduleRow(res.rows[0]);
  }

  async function getScheduleById(scheduleId) {
    const sid = toOptionalTrimmedString(scheduleId);
    if (!sid) return null;
    const res = await db.query(`SELECT * FROM report_schedules WHERE id = $1`, [sid]);
    return mapScheduleRow(res.rows[0]);
  }

  async function listSchedules(projectId, filter = {}) {
    const pid = toOptionalTrimmedString(projectId);
    if (!pid) return [];

    const params = [pid];
    const where = ['project_id = $1'];

    if (filter && typeof filter === 'object') {
      const templateId = toOptionalTrimmedString(filter.templateId ?? filter.template_id);
      if (templateId) {
        params.push(templateId);
        where.push(`template_id = $${params.length}`);
      }
      if (filter.enabled !== undefined) {
        params.push(Boolean(filter.enabled));
        where.push(`enabled = $${params.length}`);
      } else if (filter.enabledOnly) {
        params.push(true);
        where.push(`enabled = $${params.length}`);
      }
    }

    let limitClause = '';
    if (filter && filter.limit !== undefined && filter.limit !== null) {
      const limit = Number(filter.limit);
      if (!Number.isInteger(limit) || limit < 1) {
        throw new ValidationError('limit must be a positive integer.', {
          code: 'INVALID_LIMIT',
          field: 'limit',
        });
      }
      params.push(limit);
      limitClause = `LIMIT $${params.length}`;
    }

    const res = await db.query(
      `
      SELECT *
      FROM report_schedules
      WHERE ${where.join(' AND ')}
      ORDER BY updated_at_ms DESC, id ASC
      ${limitClause}
      `,
      params,
    );

    return res.rows.map(mapScheduleRow);
  }

  async function createRun(input) {
    if (!input || typeof input !== 'object') {
      throw new ValidationError('createRun requires an input object.', {
        code: 'INVALID_REPORT_RUN',
        field: 'input',
      });
    }

    const id = toOptionalTrimmedString(input.id) || generateUuidV7();
    const templateId = toOptionalTrimmedString(input.templateId ?? input.template_id);
    const scheduleId = toOptionalTrimmedString(input.scheduleId ?? input.schedule_id);
    const projectId = toOptionalTrimmedString(input.projectId ?? input.project_id);
    const triggerType =
      toOptionalTrimmedString(input.triggerType ?? input.trigger_type) || 'manual';
    const generatedByUserId = toOptionalTrimmedString(
      input.generatedByUserId ?? input.generated_by_user_id,
    );
    const windowFromMs = Number(input.windowFromMs ?? input.window_from_ms);
    const windowToMs = Number(input.windowToMs ?? input.window_to_ms);
    const format = toOptionalTrimmedString(input.format) || 'pdf';
    const status = toOptionalTrimmedString(input.status) || 'QUEUED';
    const artifactPath = toOptionalTrimmedString(input.artifactPath ?? input.artifact_path);
    const artifactSha256 = resolveArtifactSha256(
      input.artifactContentOrSha256 ?? input.artifact_content_or_sha256,
      input.artifactSha256 ?? input.artifact_sha256,
      input.artifactContent ?? input.artifact_content,
    );
    const summarySnapshotJson = normalizeJsonObject(
      input.summarySnapshotJson !== undefined
        ? input.summarySnapshotJson
        : input.summary_snapshot_json,
      'summarySnapshotJson',
    );
    const createdAtMs = Number(input.createdAtMs ?? input.created_at_ms ?? Date.now());

    if (!projectId) {
      throw new ValidationError('createRun requires projectId.', {
        code: 'MISSING_PROJECT_ID',
        field: 'projectId',
      });
    }
    if (!templateId) {
      throw new ValidationError('createRun requires templateId.', {
        code: 'MISSING_TEMPLATE_ID',
        field: 'templateId',
      });
    }
    if (!VALID_TRIGGER_TYPES.has(triggerType)) {
      throw new ValidationError(
        `triggerType must be one of: ${Array.from(VALID_TRIGGER_TYPES).join(', ')}`,
        { code: 'INVALID_TRIGGER_TYPE', field: 'triggerType' },
      );
    }
    if (!Number.isFinite(windowFromMs) || !Number.isFinite(windowToMs)) {
      throw new ValidationError('windowFromMs and windowToMs must be finite numbers.', {
        code: 'INVALID_TIME_WINDOW',
        field: 'windowFromMs',
      });
    }
    if (windowToMs < windowFromMs) {
      throw new ValidationError('windowToMs must be >= windowFromMs.', {
        code: 'INVALID_TIME_WINDOW',
        field: 'windowToMs',
      });
    }
    if (!VALID_FORMATS.has(format)) {
      throw new ValidationError(
        `format must be one of: ${Array.from(VALID_FORMATS).join(', ')}`,
        { code: 'INVALID_FORMAT', field: 'format' },
      );
    }
    if (!VALID_RUN_STATUSES.has(status)) {
      throw new ValidationError(
        `status must be one of: ${Array.from(VALID_RUN_STATUSES).join(', ')}`,
        { code: 'INVALID_RUN_STATUS', field: 'status' },
      );
    }
    if (artifactPath && artifactPath.length > 260) {
      throw new ValidationError('artifactPath must not exceed 260 characters.', {
        code: 'INVALID_ARTIFACT_PATH',
        field: 'artifactPath',
      });
    }
    if (!Number.isFinite(createdAtMs)) {
      throw new ValidationError('createdAtMs must be a finite number.', {
        code: 'INVALID_TIMESTAMP',
        field: 'createdAtMs',
      });
    }

    const res = await db.query(
      `
      INSERT INTO report_runs (
        id, template_id, schedule_id, project_id, trigger_type,
        generated_by_user_id, window_from_ms, window_to_ms, format,
        status, artifact_path, artifact_sha256, summary_snapshot_json, created_at_ms
      ) VALUES (
        $1, $2, $3, $4, $5,
        $6, $7, $8, $9,
        $10, $11, $12, $13::jsonb, $14
      )
      RETURNING *
      `,
      [
        id,
        templateId,
        scheduleId,
        projectId,
        triggerType,
        generatedByUserId,
        Math.trunc(windowFromMs),
        Math.trunc(windowToMs),
        format,
        status,
        artifactPath,
        artifactSha256,
        JSON.stringify(summarySnapshotJson),
        Math.trunc(createdAtMs),
      ],
    );

    return mapRunRow(res.rows[0]);
  }

  async function getRunById(runId) {
    const rid = toOptionalTrimmedString(runId);
    if (!rid) return null;
    const res = await db.query(`SELECT * FROM report_runs WHERE id = $1`, [rid]);
    return mapRunRow(res.rows[0]);
  }

  async function completeRun({
    runId,
    run_id,
    status = 'READY',
    artifactPath,
    artifact_path,
    artifactContentOrSha256,
    artifact_content_or_sha256,
    artifactSha256,
    artifact_sha256,
    artifactContent,
    artifact_content,
    summarySnapshotJson,
    summary_snapshot_json,
  } = {}) {
    const rid = toOptionalTrimmedString(runId ?? run_id);
    if (!rid) {
      throw new ValidationError('completeRun requires runId.', {
        code: 'MISSING_RUN_ID',
        field: 'runId',
      });
    }

    const normalizedStatus = toOptionalTrimmedString(status) || 'READY';
    if (!VALID_RUN_STATUSES.has(normalizedStatus)) {
      throw new ValidationError(
        `status must be one of: ${Array.from(VALID_RUN_STATUSES).join(', ')}`,
        { code: 'INVALID_RUN_STATUS', field: 'status' },
      );
    }

    const params = [rid, normalizedStatus];
    const setClauses = ['status = $2'];

    const hasArtifactPath = artifactPath !== undefined || artifact_path !== undefined;
    if (hasArtifactPath) {
      const rawPath = artifactPath !== undefined ? artifactPath : artifact_path;
      const normalizedPath = toOptionalTrimmedString(rawPath);
      if (normalizedPath && normalizedPath.length > 260) {
        throw new ValidationError('artifactPath must not exceed 260 characters.', {
          code: 'INVALID_ARTIFACT_PATH',
          field: 'artifactPath',
        });
      }
      params.push(normalizedPath);
      setClauses.push(`artifact_path = $${params.length}`);
    }

    const hasArtifactHashInput =
      artifactContentOrSha256 !== undefined ||
      artifact_content_or_sha256 !== undefined ||
      artifactSha256 !== undefined ||
      artifact_sha256 !== undefined ||
      artifactContent !== undefined ||
      artifact_content !== undefined;

    if (hasArtifactHashInput) {
      const resolvedSha = resolveArtifactSha256(
        artifactContentOrSha256 !== undefined
          ? artifactContentOrSha256
          : artifact_content_or_sha256,
        artifactSha256 !== undefined ? artifactSha256 : artifact_sha256,
        artifactContent !== undefined ? artifactContent : artifact_content,
      );
      params.push(resolvedSha);
      setClauses.push(`artifact_sha256 = $${params.length}`);
    }

    const hasSummarySnapshot =
      summarySnapshotJson !== undefined || summary_snapshot_json !== undefined;
    if (hasSummarySnapshot) {
      const rawSummary =
        summarySnapshotJson !== undefined ? summarySnapshotJson : summary_snapshot_json;
      const normalizedSummary = normalizeJsonObject(rawSummary, 'summarySnapshotJson');
      params.push(JSON.stringify(normalizedSummary));
      setClauses.push(`summary_snapshot_json = $${params.length}::jsonb`);
    }

    const res = await db.query(
      `
      UPDATE report_runs
      SET ${setClauses.join(', ')}
      WHERE id = $1
      RETURNING *
      `,
      params,
    );

    return mapRunRow(res.rows[0]);
  }

  async function listRuns(projectId, filter = {}) {
    const pid = toOptionalTrimmedString(projectId);
    if (!pid) return [];

    const params = [pid];
    const where = ['project_id = $1'];

    if (filter && typeof filter === 'object') {
      const templateId = toOptionalTrimmedString(filter.templateId ?? filter.template_id);
      if (templateId) {
        params.push(templateId);
        where.push(`template_id = $${params.length}`);
      }
      const scheduleId = toOptionalTrimmedString(filter.scheduleId ?? filter.schedule_id);
      if (scheduleId) {
        params.push(scheduleId);
        where.push(`schedule_id = $${params.length}`);
      }
      const status = toOptionalTrimmedString(filter.status);
      if (status) {
        if (!VALID_RUN_STATUSES.has(status)) {
          throw new ValidationError(
            `status must be one of: ${Array.from(VALID_RUN_STATUSES).join(', ')}`,
            { code: 'INVALID_RUN_STATUS', field: 'status' },
          );
        }
        params.push(status);
        where.push(`status = $${params.length}`);
      }
      const triggerType = toOptionalTrimmedString(filter.triggerType ?? filter.trigger_type);
      if (triggerType) {
        if (!VALID_TRIGGER_TYPES.has(triggerType)) {
          throw new ValidationError(
            `triggerType must be one of: ${Array.from(VALID_TRIGGER_TYPES).join(', ')}`,
            { code: 'INVALID_TRIGGER_TYPE', field: 'triggerType' },
          );
        }
        params.push(triggerType);
        where.push(`trigger_type = $${params.length}`);
      }
      const format = toOptionalTrimmedString(filter.format);
      if (format) {
        if (!VALID_FORMATS.has(format)) {
          throw new ValidationError(
            `format must be one of: ${Array.from(VALID_FORMATS).join(', ')}`,
            { code: 'INVALID_FORMAT', field: 'format' },
          );
        }
        params.push(format);
        where.push(`format = $${params.length}`);
      }
    }

    let paginationClause = '';
    if (filter && filter.limit !== undefined && filter.limit !== null) {
      const limit = Number(filter.limit);
      if (!Number.isInteger(limit) || limit < 1) {
        throw new ValidationError('limit must be a positive integer.', {
          code: 'INVALID_LIMIT',
          field: 'limit',
        });
      }
      params.push(limit);
      paginationClause += ` LIMIT $${params.length}`;
    }
    if (filter && filter.offset !== undefined && filter.offset !== null) {
      const offset = Number(filter.offset);
      if (!Number.isInteger(offset) || offset < 0) {
        throw new ValidationError('offset must be a non-negative integer.', {
          code: 'INVALID_OFFSET',
          field: 'offset',
        });
      }
      params.push(offset);
      paginationClause += ` OFFSET $${params.length}`;
    }

    const res = await db.query(
      `
      SELECT *
      FROM report_runs
      WHERE ${where.join(' AND ')}
      ORDER BY created_at_ms DESC, id DESC
      ${paginationClause}
      `,
      params,
    );

    return res.rows.map(mapRunRow);
  }

  return {
    createTemplate,
    getTemplateById,
    listTemplates,
    createSchedule,
    getScheduleById,
    listSchedules,
    createRun,
    getRunById,
    completeRun,
    listRuns,
  };
}
