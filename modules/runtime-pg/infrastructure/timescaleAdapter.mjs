import { assertSafeIdentifier, SAFE_IDENTIFIER_RE } from './pgPool.mjs';

const DAY_MS = 86_400_000;
const DEFAULT_CHUNK_INTERVAL_MS = DAY_MS * 7;

export { SAFE_IDENTIFIER_RE, assertSafeIdentifier };

function assertFiniteNumber(value, label) {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    throw new RangeError(`Invalid ${label}: expected finite number, received ${JSON.stringify(value)}`);
  }
  return num;
}

function assertPositiveNumber(value, label) {
  const num = assertFiniteNumber(value, label);
  if (num <= 0) {
    throw new RangeError(`Invalid ${label}: expected positive number, received ${JSON.stringify(value)}`);
  }
  return num;
}

/**
 * Executes `fn` inside a PostgreSQL SAVEPOINT when an outer transaction is active,
 * rolling back only to that savepoint on error so the outer transaction stays healthy.
 * Falls back to direct execution when called outside a transaction block (SQLSTATE 25P01).
 */
async function runInSavepoint(client, savepointName, fn) {
  assertSafeIdentifier(savepointName, 'savepointName');

  let usingSavepoint = false;
  try {
    await client.query(`SAVEPOINT ${savepointName}`);
    usingSavepoint = true;
  } catch (err) {
    if (err?.code !== '25P01') {
      throw err;
    }
  }

  try {
    const value = await fn();
    if (usingSavepoint) {
      await client.query(`RELEASE SAVEPOINT ${savepointName}`);
    }
    return { ok: true, value, error: null };
  } catch (err) {
    if (usingSavepoint) {
      await client.query(`ROLLBACK TO SAVEPOINT ${savepointName}`);
      await client.query(`RELEASE SAVEPOINT ${savepointName}`);
    }
    return { ok: false, value: null, error: err };
  }
}

/**
 * Detects whether TimescaleDB is available on the server and/or installed in the current database.
 */
export async function detectTimescaleCapabilities(dbOrClient) {
  if (!dbOrClient || typeof dbOrClient.query !== 'function') {
    throw new TypeError('detectTimescaleCapabilities requires a pool or client with a query() method.');
  }

  const res = await dbOrClient.query(
    `SELECT
       EXISTS(SELECT 1 FROM pg_available_extensions WHERE name = $1) AS available,
       (SELECT default_version FROM pg_available_extensions WHERE name = $1 LIMIT 1) AS available_version,
       EXISTS(SELECT 1 FROM pg_extension WHERE extname = $1) AS installed,
       (SELECT extversion FROM pg_extension WHERE extname = $1 LIMIT 1) AS installed_version`,
    ['timescaledb'],
  );

  const row = res.rows[0] || {};
  const available = Boolean(row.available);
  const installed = Boolean(row.installed);
  const version = installed
    ? (row.installed_version || null)
    : (available ? (row.available_version || null) : null);

  return {
    available,
    installed,
    version,
    mode: installed ? 'timescaledb' : 'native_range',
  };
}

/**
 * Attempts to enable the `timescaledb` extension inside a SAVEPOINT so failures
 * (missing shared_preload_libraries, restricted permissions, etc.) never abort an outer transaction.
 */
export async function tryEnableTimescaleExtension(client) {
  const before = await detectTimescaleCapabilities(client);
  if (before.installed) {
    return {
      enabled: true,
      alreadyInstalled: true,
      version: before.version,
      mode: 'timescaledb',
      reason: null,
    };
  }

  if (!before.available) {
    return {
      enabled: false,
      alreadyInstalled: false,
      version: null,
      mode: 'native_range',
      reason: 'timescaledb extension is not available on this PostgreSQL server',
    };
  }

  const attempt = await runInSavepoint(client, 'ngx_enable_timescaledb_sp', async () => {
    await client.query('CREATE EXTENSION IF NOT EXISTS timescaledb CASCADE');
  });

  if (!attempt.ok) {
    return {
      enabled: false,
      alreadyInstalled: false,
      version: null,
      mode: 'native_range',
      reason: attempt.error?.message || 'Failed to enable timescaledb extension',
    };
  }

  const after = await detectTimescaleCapabilities(client);
  return {
    enabled: after.installed,
    alreadyInstalled: false,
    version: after.version,
    mode: after.mode,
    reason: after.installed ? null : 'timescaledb extension did not report as installed after CREATE EXTENSION',
  };
}

/**
 * Ensures monthly UTC range partitions `<tableName>_p_YYYY_MM` exist idempotently
 * covering `[fromMs, toMs]` for a BIGINT epoch-millisecond partitioned parent table.
 */
export async function ensureMonthlyPartitions(client, tableName, fromMs, toMs) {
  assertSafeIdentifier(tableName, 'tableName');
  const startBound = assertFiniteNumber(fromMs, 'fromMs');
  const endBound = assertFiniteNumber(toMs, 'toMs');
  if (startBound > endBound) {
    throw new RangeError(`ensureMonthlyPartitions: fromMs (${startBound}) must be <= toMs (${endBound})`);
  }

  const startDate = new Date(startBound);
  const endDate = new Date(endBound);

  let year = startDate.getUTCFullYear();
  let month = startDate.getUTCMonth();
  const endYear = endDate.getUTCFullYear();
  const endMonth = endDate.getUTCMonth();

  const ensuredPartitions = [];
  const createdPartitions = [];

  while (year < endYear || (year === endYear && month <= endMonth)) {
    const rangeStartMs = Date.UTC(year, month, 1, 0, 0, 0, 0);
    const rangeEndMs = Date.UTC(year, month + 1, 1, 0, 0, 0, 0);
    if (!Number.isSafeInteger(rangeStartMs) || !Number.isSafeInteger(rangeEndMs)) {
      throw new RangeError(`Computed partition bounds out of safe integer range for ${year}-${month + 1}`);
    }

    const mm = String(month + 1).padStart(2, '0');
    const partitionName = `${tableName}_p_${year}_${mm}`;
    assertSafeIdentifier(partitionName, 'partitionName');

    const existsRes = await client.query(
      `SELECT 1
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public'
         AND c.relname = $1`,
      [partitionName],
    );
    const alreadyExisted = existsRes.rowCount > 0;

    // PostgreSQL partition FOR VALUES bounds require constant literals, not bind params.
    // rangeStartMs and rangeEndMs are guaranteed safe integers computed from Date.UTC().
    await client.query(
      `CREATE TABLE IF NOT EXISTS public.${partitionName}
       PARTITION OF public.${tableName}
       FOR VALUES FROM (${rangeStartMs}) TO (${rangeEndMs})`,
    );

    const entry = { partitionName, fromMs: rangeStartMs, toMs: rangeEndMs };
    ensuredPartitions.push(entry);
    if (!alreadyExisted) {
      createdPartitions.push(entry);
    }

    month += 1;
    if (month > 11) {
      month = 0;
      year += 1;
    }
  }

  return {
    tableName,
    createdPartitions,
    ensuredPartitions,
  };
}

/**
 * Drops expired monthly child partitions `<tableName>_p_YYYY_MM` whose exclusive upper bound
 * is `<= cutoffMs` using instant `DROP TABLE IF EXISTS` (avoids DELETE vacuum bloat).
 * Never drops `<tableName>_p_default` or non-matching tables.
 */
export async function dropExpiredPartitions(client, tableName, cutoffMs) {
  assertSafeIdentifier(tableName, 'tableName');
  const cutoff = assertFiniteNumber(cutoffMs, 'cutoffMs');

  const res = await client.query(
    `SELECT c.relname AS partition_name
     FROM pg_inherits i
     JOIN pg_class p ON p.oid = i.inhparent
     JOIN pg_namespace pn ON pn.oid = p.relnamespace
     JOIN pg_class c ON c.oid = i.inhrelid
     JOIN pg_namespace cn ON cn.oid = c.relnamespace
     WHERE pn.nspname = 'public'
       AND cn.nspname = 'public'
       AND p.relname = $1
     ORDER BY c.relname ASC`,
    [tableName],
  );

  const pattern = new RegExp(`^${tableName}_p_(\\d{4})_(\\d{2})$`);
  const droppedPartitions = [];

  for (const row of res.rows) {
    const partitionName = row.partition_name;
    const match = pattern.exec(partitionName);
    if (!match) {
      continue;
    }

    const year = Number.parseInt(match[1], 10);
    const monthNum = Number.parseInt(match[2], 10);
    if (monthNum < 1 || monthNum > 12) {
      continue;
    }

    // Exclusive upper bound of the month (start of the following UTC month).
    const monthEndMs = Date.UTC(year, monthNum, 1, 0, 0, 0, 0);
    if (monthEndMs <= cutoff) {
      assertSafeIdentifier(partitionName, 'partitionName');
      await client.query(`DROP TABLE IF EXISTS public.${partitionName}`);
      droppedPartitions.push({
        partitionName,
        monthEndMs,
      });
    }
  }

  return {
    tableName,
    cutoffMs: cutoff,
    droppedPartitions,
  };
}

async function getColumnDataType(client, tableName, columnName) {
  const res = await client.query(
    `SELECT data_type
     FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = $1
       AND column_name = $2`,
    [tableName, columnName],
  );
  return res.rows[0]?.data_type || null;
}

async function columnExists(client, tableName, columnName) {
  const dataType = await getColumnDataType(client, tableName, columnName);
  return dataType !== null;
}

/**
 * Configures time-series partitioning on an existing table:
 * - TimescaleDB mode: converts to hypertable, registers `ngx_epoch_ms_now()` for BIGINT
 *   millisecond columns, and attaches compression & retention policies via savepoints.
 * - Native PostgreSQL 16 mode: creates monthly `<tableName>_p_YYYY_MM` partitions and a
 *   `<tableName>_p_default` fallback partition idempotently.
 */
export async function ensureTimeSeriesPartitioning(
  client,
  {
    tableName,
    timeColumn,
    chunkIntervalMs = DEFAULT_CHUNK_INTERVAL_MS,
    segmentByColumn = 'tag_id',
    compressAfterDays = 7,
    retentionDays = 90,
  },
) {
  assertSafeIdentifier(tableName, 'tableName');
  assertSafeIdentifier(timeColumn, 'timeColumn');
  if (segmentByColumn !== null && segmentByColumn !== undefined && segmentByColumn !== '') {
    assertSafeIdentifier(segmentByColumn, 'segmentByColumn');
  }

  const chunkMs = Math.trunc(assertPositiveNumber(chunkIntervalMs, 'chunkIntervalMs'));
  const compressDays = compressAfterDays === null || compressAfterDays === undefined
    ? null
    : assertPositiveNumber(compressAfterDays, 'compressAfterDays');
  const retDays = retentionDays === null || retentionDays === undefined
    ? null
    : assertPositiveNumber(retentionDays, 'retentionDays');

  const caps = await detectTimescaleCapabilities(client);

  if (caps.mode === 'timescaledb') {
    const timeDataType = await getColumnDataType(client, tableName, timeColumn);
    const isIntegerTime = !timeDataType || timeDataType === 'bigint' || timeDataType === 'integer';
    const qualifiedTable = `public.${tableName}`;

    if (isIntegerTime) {
      await client.query(`
        CREATE OR REPLACE FUNCTION public.ngx_epoch_ms_now()
        RETURNS BIGINT
        LANGUAGE SQL
        STABLE
        AS $$ SELECT (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::BIGINT $$
      `);

      await client.query(
        `SELECT create_hypertable(
           $1::regclass,
           $2::name,
           chunk_time_interval => $3::bigint,
           if_not_exists => TRUE
         )`,
        [qualifiedTable, timeColumn, chunkMs],
      );

      await runInSavepoint(client, 'ngx_tsdb_int_now_sp', async () => {
        await client.query(
          `SELECT set_integer_now_func(
             $1::regclass,
             'public.ngx_epoch_ms_now'::regproc,
             replace_if_exists => TRUE
           )`,
          [qualifiedTable],
        );
      });
    } else {
      await client.query(
        `SELECT create_hypertable(
           $1::regclass,
           $2::name,
           chunk_time_interval => ($3::bigint * INTERVAL '1 millisecond'),
           if_not_exists => TRUE
         )`,
        [qualifiedTable, timeColumn, chunkMs],
      );
    }

    let compressionPolicy = { applied: false, reason: 'disabled' };
    if (compressDays !== null) {
      const hasSegmentCol =
        Boolean(segmentByColumn) && (await columnExists(client, tableName, segmentByColumn));
      const compressAfterMs = Math.trunc(compressDays * DAY_MS);

      const compAttempt = await runInSavepoint(client, 'ngx_tsdb_compress_sp', async () => {
        if (hasSegmentCol) {
          await client.query(
            `ALTER TABLE public.${tableName} SET (
               timescaledb.compress,
               timescaledb.compress_segmentby = '${segmentByColumn}',
               timescaledb.compress_orderby = '${timeColumn} DESC'
             )`,
          );
        } else {
          await client.query(
            `ALTER TABLE public.${tableName} SET (
               timescaledb.compress,
               timescaledb.compress_orderby = '${timeColumn} DESC'
             )`,
          );
        }

        if (isIntegerTime) {
          await client.query(
            `SELECT add_compression_policy(
               $1::regclass,
               compress_after => $2::bigint,
               if_not_exists => TRUE
             )`,
            [qualifiedTable, compressAfterMs],
          );
        } else {
          await client.query(
            `SELECT add_compression_policy(
               $1::regclass,
               compress_after => ($2::bigint * INTERVAL '1 millisecond'),
               if_not_exists => TRUE
             )`,
            [qualifiedTable, compressAfterMs],
          );
        }
      });

      compressionPolicy = compAttempt.ok
        ? { applied: true, compressAfterDays: compressDays, segmentByColumn: hasSegmentCol ? segmentByColumn : null }
        : { applied: false, reason: compAttempt.error?.message || 'compression policy unavailable' };
    }

    let retentionPolicy = { applied: false, reason: 'disabled' };
    if (retDays !== null) {
      const retentionMs = Math.trunc(retDays * DAY_MS);
      const retAttempt = await runInSavepoint(client, 'ngx_tsdb_retention_sp', async () => {
        if (isIntegerTime) {
          await client.query(
            `SELECT add_retention_policy(
               $1::regclass,
               drop_after => $2::bigint,
               if_not_exists => TRUE
             )`,
            [qualifiedTable, retentionMs],
          );
        } else {
          await client.query(
            `SELECT add_retention_policy(
               $1::regclass,
               drop_after => ($2::bigint * INTERVAL '1 millisecond'),
               if_not_exists => TRUE
             )`,
            [qualifiedTable, retentionMs],
          );
        }
      });

      retentionPolicy = retAttempt.ok
        ? { applied: true, retentionDays: retDays }
        : { applied: false, reason: retAttempt.error?.message || 'retention policy unavailable' };
    }

    return {
      mode: 'timescaledb',
      tableName,
      timeColumn,
      hypertable: true,
      compressionPolicy,
      retentionPolicy,
    };
  }

  // Native PostgreSQL 16 declarative range partitioning path
  const nowMs = Date.now();
  const partitionResult = await ensureMonthlyPartitions(
    client,
    tableName,
    nowMs - DAY_MS * 31,
    nowMs + DAY_MS * 62,
  );

  const defaultPartitionName = `${tableName}_p_default`;
  assertSafeIdentifier(defaultPartitionName, 'defaultPartitionName');
  const defaultAttempt = await runInSavepoint(client, 'ngx_native_default_part_sp', async () => {
    await client.query(
      `CREATE TABLE IF NOT EXISTS public.${defaultPartitionName}
       PARTITION OF public.${tableName} DEFAULT`,
    );
  });

  return {
    mode: 'native_range',
    tableName,
    timeColumn,
    hypertable: false,
    createdPartitions: partitionResult.createdPartitions,
    ensuredPartitions: partitionResult.ensuredPartitions,
    defaultPartition: defaultAttempt.ok ? defaultPartitionName : null,
  };
}

function formatPrimaryKeyClause(pkSql) {
  if (!pkSql || typeof pkSql !== 'string' || pkSql.trim() === '') {
    return '';
  }
  const trimmed = pkSql.trim();
  if (/^(CONSTRAINT\s+|PRIMARY\s+KEY\b)/i.test(trimmed)) {
    return `,\n  ${trimmed}`;
  }
  if (trimmed.startsWith('(') && trimmed.endsWith(')')) {
    return `,\n  PRIMARY KEY ${trimmed}`;
  }
  return `,\n  PRIMARY KEY (${trimmed})`;
}

/**
 * Dual-mode time-series table creator supporting BOTH TimescaleDB hypertables and
 * native PostgreSQL 16 `PARTITION BY RANGE` tables transparently.
 */
export async function createTimeSeriesTable(
  client,
  {
    tableName,
    columnsSql,
    pkSql = '',
    timeColumn,
    indexSqlList = [],
    segmentByColumn = 'tag_id',
    chunkIntervalMs = DEFAULT_CHUNK_INTERVAL_MS,
    compressAfterDays = 7,
    retentionDays = 90,
  },
) {
  assertSafeIdentifier(tableName, 'tableName');
  assertSafeIdentifier(timeColumn, 'timeColumn');
  if (segmentByColumn !== null && segmentByColumn !== undefined && segmentByColumn !== '') {
    assertSafeIdentifier(segmentByColumn, 'segmentByColumn');
  }
  if (typeof columnsSql !== 'string' || columnsSql.trim() === '') {
    throw new TypeError('createTimeSeriesTable requires a non-empty columnsSql definition.');
  }

  const caps = await detectTimescaleCapabilities(client);
  const pkClause = formatPrimaryKeyClause(pkSql);
  const partitionClause = caps.mode === 'native_range'
    ? ` PARTITION BY RANGE (${timeColumn})`
    : '';

  await client.query(
    `CREATE TABLE IF NOT EXISTS public.${tableName} (
  ${columnsSql.trim()}${pkClause}
)${partitionClause}`,
  );

  const partitioning = await ensureTimeSeriesPartitioning(client, {
    tableName,
    timeColumn,
    chunkIntervalMs,
    segmentByColumn,
    compressAfterDays,
    retentionDays,
  });

  if (Array.isArray(indexSqlList)) {
    for (const idxSql of indexSqlList) {
      if (typeof idxSql === 'string' && idxSql.trim() !== '') {
        await client.query(idxSql);
      }
    }
  }

  return {
    tableName,
    timeColumn,
    mode: caps.mode,
    partitioning,
  };
}
