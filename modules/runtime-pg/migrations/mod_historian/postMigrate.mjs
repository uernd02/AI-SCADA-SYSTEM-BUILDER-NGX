const CHUNK_INTERVAL_7_DAYS_MS = 86_400_000 * 7;

/**
 * Post-migration hook for `mod_historian`.
 * Creates the time-series `hist_samples` table as either a TimescaleDB hypertable
 * or a native PostgreSQL 16 `PARTITION BY RANGE (source_ts_ms)` table via `timescaleAdapter`.
 */
export async function postMigrate(client, { timescaleAdapter } = {}) {
  if (!timescaleAdapter || typeof timescaleAdapter.createTimeSeriesTable !== 'function') {
    throw new TypeError('mod_historian postMigrate requires timescaleAdapter.createTimeSeriesTable.');
  }

  return timescaleAdapter.createTimeSeriesTable(client, {
    tableName: 'hist_samples',
    columnsSql: `
  tag_id BIGINT NOT NULL REFERENCES core_tags(tag_id) ON DELETE CASCADE,
  source_ts_ms BIGINT NOT NULL,
  ingested_ts_ms BIGINT NOT NULL,
  value_num DOUBLE PRECISION,
  value_text TEXT,
  status_code INTEGER NOT NULL DEFAULT 0,
  source_code SMALLINT NOT NULL DEFAULT 1
`.trim(),
    pkSql: 'PRIMARY KEY (tag_id, source_ts_ms)',
    timeColumn: 'source_ts_ms',
    segmentByColumn: 'tag_id',
    chunkIntervalMs: CHUNK_INTERVAL_7_DAYS_MS,
    indexSqlList: [
      'CREATE INDEX IF NOT EXISTS idx_hist_samples_ts ON public.hist_samples (source_ts_ms DESC)',
    ],
  });
}

export default postMigrate;
