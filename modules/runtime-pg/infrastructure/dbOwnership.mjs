export const BUILDER_SENTINEL_TABLES = Object.freeze([
  'ngx_builder_projects',
  'ngx_device_agent_runs',
]);

const OWNER_LOCK_KEY = 'ngx-runtime-pg-owner';

export class DatabaseOwnershipError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'DatabaseOwnershipError';
    Object.assign(this, details);
  }
}

/**
 * Claims exclusive ownership of the target PostgreSQL database for a single
 * MERGE Runnable SCADA Project.
 *
 * MUST be invoked inside the caller's active transaction so `pg_advisory_xact_lock`
 * serializes concurrent ownership checks and rolls back atomically on failure.
 */
export async function claimRunnableDatabase(client, projectScope) {
  if (!client || typeof client.query !== 'function') {
    throw new TypeError('claimRunnableDatabase requires a PostgreSQL client with a query() method.');
  }
  if (typeof projectScope !== 'string' || projectScope.trim() === '') {
    throw new TypeError('claimRunnableDatabase requires a non-empty projectScope string.');
  }

  const normalizedScope = projectScope.trim();

  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [OWNER_LOCK_KEY]);

  const builderCheck = await client.query(
    `SELECT table_schema, table_name
     FROM information_schema.tables
     WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
       AND table_name = ANY($1::text[])`,
    [BUILDER_SENTINEL_TABLES],
  );

  if (builderCheck.rows.length > 0) {
    throw new DatabaseOwnershipError(
      'Refused: target database belongs to the SCADA Builder, not a runnable project.',
    );
  }

  await client.query(`
    CREATE TABLE IF NOT EXISTS public.ngx_runtime_db_owner (
      singleton BOOLEAN PRIMARY KEY CHECK (singleton),
      role TEXT NOT NULL CHECK (role = 'runtime'),
      project_scope TEXT NOT NULL,
      claimed_at_ms BIGINT NOT NULL
    )
  `);

  const nowMs = Date.now();
  const insertRes = await client.query(
    `INSERT INTO public.ngx_runtime_db_owner (singleton, role, project_scope, claimed_at_ms)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (singleton) DO NOTHING
     RETURNING singleton`,
    [true, 'runtime', normalizedScope, nowMs],
  );

  const ownerRes = await client.query(
    `SELECT singleton, role, project_scope, claimed_at_ms
     FROM public.ngx_runtime_db_owner
     WHERE singleton = $1`,
    [true],
  );

  const owner = ownerRes.rows[0];
  if (!owner || owner.role !== 'runtime') {
    throw new DatabaseOwnershipError(
      'Failed to verify runtime database ownership record in public.ngx_runtime_db_owner.',
      { requestedScope: normalizedScope },
    );
  }

  if (owner.project_scope !== normalizedScope) {
    throw new DatabaseOwnershipError(
      `Refused: target database is already owned by runnable project '${owner.project_scope}', cannot claim for '${normalizedScope}'.`,
      {
        existingScope: owner.project_scope,
        requestedScope: normalizedScope,
        claimedAtMs: Number(owner.claimed_at_ms),
      },
    );
  }

  return {
    singleton: Boolean(owner.singleton),
    role: owner.role,
    projectScope: owner.project_scope,
    claimedAtMs: Number(owner.claimed_at_ms),
    newlyClaimed: insertRes.rowCount > 0,
  };
}
