import * as defaultTimescaleAdapter from '../../infrastructure/timescaleAdapter.mjs';

const CHUNK_INTERVAL_30_DAYS_MS = 86_400_000 * 30;

/**
 * Post-migration hook for `mod_events`.
 * Creates the single tamper-evident `event_log` table via `timescaleAdapter.createTimeSeriesTable`
 * so both TimescaleDB hypertables and native PostgreSQL 16 `PARTITION BY RANGE (ts_ms)` succeed.
 *
 * Zero hard FK to `auth_users` (kiosk-mode safe).
 */
export async function postMigrate(client, { timescaleAdapter = defaultTimescaleAdapter } = {}) {
  if (!timescaleAdapter || typeof timescaleAdapter.createTimeSeriesTable !== 'function') {
    throw new TypeError('mod_events postMigrate requires timescaleAdapter.createTimeSeriesTable.');
  }

  return timescaleAdapter.createTimeSeriesTable(client, {
    tableName: 'event_log',
    columnsSql: `
  id BIGSERIAL NOT NULL,
  project_id UUID NOT NULL REFERENCES core_projects(id) ON DELETE CASCADE,
  ts_ms BIGINT NOT NULL,
  module_key VARCHAR(60) NOT NULL,
  category VARCHAR(40) NOT NULL,
  action VARCHAR(80) NOT NULL,
  actor_user_id UUID,
  actor_name_snapshot VARCHAR(120) NOT NULL DEFAULT 'system',
  target_type VARCHAR(40),
  target_id VARCHAR(120),
  result VARCHAR(16) NOT NULL DEFAULT 'OK' CHECK (result IN ('OK', 'DENIED', 'ERROR')),
  reason_code VARCHAR(40),
  reason_text TEXT,
  before_json JSONB,
  after_json JSONB,
  prev_hash VARCHAR(64) NOT NULL,
  row_hash VARCHAR(64) NOT NULL
`.trim(),
    pkSql: 'PRIMARY KEY (id, ts_ms)',
    timeColumn: 'ts_ms',
    segmentByColumn: 'project_id',
    chunkIntervalMs: CHUNK_INTERVAL_30_DAYS_MS,
    compressAfterDays: 30,
    // Keep retention disabled by default so automatic chunk drops never truncate hash chains.
    retentionDays: null,
    indexSqlList: [
      'CREATE INDEX IF NOT EXISTS idx_event_log_project_ts_id ON public.event_log (project_id, ts_ms DESC, id DESC)',
      'CREATE INDEX IF NOT EXISTS idx_event_log_project_module_ts ON public.event_log (project_id, module_key, ts_ms DESC)',
    ],
  });
}

export default postMigrate;
