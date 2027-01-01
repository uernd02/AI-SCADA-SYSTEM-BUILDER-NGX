import pg from 'pg';

const { Pool } = pg;

export const SAFE_IDENTIFIER_RE = /^[a-z][a-z0-9_]{0,62}$/;

const SUPPORTED_PG_PROTOCOLS = new Set(['postgres:', 'postgresql:']);
const LOOPBACK_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '::1',
  '::ffff:127.0.0.1',
  '::ffff:7f00:1',
]);
const PG_URL_CREDENTIALS_RE = /\b(postgres(?:ql)?:\/\/[^/\s:@?]+):([^@\s/?]+)@/gi;

/**
 * Validates a PostgreSQL identifier against the strict allowlist regex.
 * Prevents SQL injection when dynamic identifiers (table/column/partition names) are required.
 */
export function assertSafeIdentifier(identifier, label = 'identifier') {
  if (typeof identifier !== 'string' || !SAFE_IDENTIFIER_RE.test(identifier)) {
    throw new RangeError(
      `Invalid SQL ${label}: expected /^[a-z][a-z0-9_]{0,62}$/, received ${JSON.stringify(identifier)}`,
    );
  }
  return identifier;
}

function firstNonEmpty(...values) {
  for (const val of values) {
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      return String(val).trim();
    }
  }
  return undefined;
}

function parsePositiveInt(raw, fallback, label, { allowZero = false, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return fallback;
  }
  const num = Number(raw);
  const min = allowZero ? 0 : 1;
  if (!Number.isInteger(num) || num < min || num > max) {
    throw new RangeError(`Invalid ${label}: expected integer in [${min}, ${max}], received ${JSON.stringify(raw)}`);
  }
  return num;
}

/**
 * Returns true when `host` targets a local loopback interface (`localhost`,
 * `127.0.0.1`, `::1`, or IPv4-mapped IPv6 loopback `::ffff:127.0.0.1`).
 *
 * Used by IEC 62443 TLS defaults so local On-Prem / developer PostgreSQL
 * instances work out of the box without TLS while remote hosts (VPS, AWS RDS,
 * Azure Flexible Server, Neon, remote LAN PG) fail secure with strict TLS.
 */
export function isLoopbackHost(host) {
  if (typeof host !== 'string') return false;
  let normalized = host.trim().toLowerCase();
  if (normalized.startsWith('[') && normalized.endsWith(']')) {
    normalized = normalized.slice(1, -1);
  }
  return LOOPBACK_HOSTS.has(normalized);
}

function safeDecodeURIComponent(value, label) {
  try {
    return decodeURIComponent(value);
  } catch {
    // Never include the raw credential value in the thrown error.
    throw new RangeError(`Invalid percent-encoding in PostgreSQL connection URL ${label}`);
  }
}

/**
 * Parses a universal PostgreSQL connection URL (`postgres://` or `postgresql://`)
 * compatible with On-Prem PG, VPS, AWS RDS, Azure Database for PostgreSQL
 * Flexible Server, and Neon using Node's built-in WHATWG URL parser.
 *
 * Parsing into discrete fields (instead of forwarding `connectionString` directly
 * to `pg.Pool`) ensures `pg-connection-string` cannot silently downgrade our
 * IEC 62443 strict TLS verification settings.
 */
function parseConnectionUrl(rawUrl) {
  if (typeof rawUrl !== 'string') {
    throw new TypeError('PostgreSQL connection URL must be a string');
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return null;
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    // Never echo rawUrl so embedded credentials cannot leak into logs or stack traces.
    throw new RangeError('Invalid PostgreSQL connection URL format');
  }

  if (!SUPPORTED_PG_PROTOCOLS.has(parsed.protocol)) {
    throw new RangeError(
      `Unsupported PostgreSQL connection URL protocol: ${JSON.stringify(parsed.protocol)} (expected "postgres:" or "postgresql:")`,
    );
  }

  let host = parsed.hostname ? parsed.hostname.trim() : undefined;
  if (host && host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  if (!host) {
    host = undefined;
  }

  let port;
  if (parsed.port !== '') {
    port = parsePositiveInt(parsed.port, 5432, 'connection URL port', { max: 65535 });
  }

  const user = parsed.username !== '' ? safeDecodeURIComponent(parsed.username, 'username') : undefined;
  const password = parsed.password !== '' ? safeDecodeURIComponent(parsed.password, 'password') : undefined;

  const rawPath = parsed.pathname.replace(/^\/+/, '');
  const database = rawPath !== '' ? safeDecodeURIComponent(rawPath, 'database') : undefined;

  const sslmode = firstNonEmpty(parsed.searchParams.get('sslmode'), parsed.searchParams.get('ssl'));
  const applicationName = firstNonEmpty(parsed.searchParams.get('application_name'));

  return {
    host,
    port,
    user,
    password,
    database,
    sslmode,
    applicationName,
  };
}

/**
 * Resolves the `pg` TLS option according to IEC 62443-3-3 / IEC 62443-4-2
 * fail-secure transport protection rules across On-Prem, VPS, AWS RDS,
 * Azure Flexible Server, and Neon deployments:
 *
 * - Remote / non-loopback hosts:
 *   - `verify-full`, `verify-ca`, and `require`/`true`/`1`/`on`/`yes` (as well as
 *     `prefer`/`allow`) enforce `{ rejectUnauthorized: true }` by default to
 *     prevent silent MITM attacks against cloud or WAN/LAN PostgreSQL servers.
 *   - `{ rejectUnauthorized: false }` is allowed ONLY when explicitly opted in via
 *     `sslmode=no-verify` OR `PG_SSL_REJECT_UNAUTHORIZED=false` (intended strictly
 *     for private LAN lab servers using self-signed certificates).
 *   - When `sslmode`, `PGSSLMODE`, and `DB_SSL` are omitted (whether configured via
 *     connection URL `RUNTIME_PG_URL` / `DATABASE_URL` / `PGURL` / `overrides.connectionString`
 *     OR via discrete `PGHOST` / `DB_HOST` env vars), remote/non-loopback hosts default
 *     to `{ rejectUnauthorized: true }` (fail-secure).
 * - Loopback hosts (`127.0.0.1`, `localhost`, `::1`, `::ffff:127.0.0.1`):
 *   - When `sslmode` / `PGSSLMODE` / `DB_SSL` is omitted, defaults to `false` so
 *     local On-Prem and development PostgreSQL instances work seamlessly.
 */
function resolveSslOption(overrideSsl, env, { host = '127.0.0.1', urlSslMode } = {}) {
  const allowInsecureTls = String(env.PG_SSL_REJECT_UNAUTHORIZED ?? '').trim().toLowerCase() === 'false';

  if (overrideSsl !== undefined) {
    if (typeof overrideSsl === 'boolean') {
      return overrideSsl ? { rejectUnauthorized: !allowInsecureTls } : false;
    }
    if (overrideSsl && typeof overrideSsl === 'object') {
      return overrideSsl;
    }
    if (typeof overrideSsl === 'string') {
      return parseSslString(overrideSsl, { allowInsecureTls });
    }
    return false;
  }

  const configuredSsl = firstNonEmpty(urlSslMode, env.PGSSLMODE, env.DB_SSL);
  if (configuredSsl) {
    return parseSslString(configuredSsl, { allowInsecureTls });
  }

  // Fail-secure IEC 62443 default for ALL remote/non-loopback hosts
  // (both connection URLs and discrete PGHOST/DB_HOST configurations).
  if (!isLoopbackHost(host)) {
    return { rejectUnauthorized: !allowInsecureTls };
  }

  return false;
}

function parseSslString(raw, { allowInsecureTls = false } = {}) {
  const mode = String(raw).trim().toLowerCase();
  if (!mode || mode === 'disable' || mode === 'false' || mode === '0' || mode === 'off' || mode === 'no') {
    return false;
  }
  // Explicit opt-out strictly for self-signed private LAN lab servers.
  if (mode === 'no-verify') {
    return { rejectUnauthorized: false };
  }
  if (mode === 'verify-ca' || mode === 'verify-full') {
    return { rejectUnauthorized: true };
  }
  if (mode === 'require' || mode === 'prefer' || mode === 'allow' || mode === 'true' || mode === '1' || mode === 'on' || mode === 'yes') {
    return { rejectUnauthorized: !allowInsecureTls };
  }
  throw new RangeError(`Unsupported PGSSLMODE/DB_SSL value: ${JSON.stringify(raw)}`);
}

/**
 * Redacts raw passwords, percent-encoded passwords, and embedded credentials in
 * PostgreSQL connection URLs from error messages and diagnostics.
 */
export function redactSecret(text, secret, extraSecrets = []) {
  if (typeof text !== 'string') return '';
  let redacted = text.replace(PG_URL_CREDENTIALS_RE, '$1:[REDACTED]@');

  const candidates = [];
  if (typeof secret === 'string' && secret.length > 0) {
    candidates.push(secret);
  } else if (Array.isArray(secret)) {
    for (const item of secret) {
      if (typeof item === 'string' && item.length > 0) candidates.push(item);
    }
  }
  if (Array.isArray(extraSecrets)) {
    for (const item of extraSecrets) {
      if (typeof item === 'string' && item.length > 0) candidates.push(item);
    }
  }

  const expanded = new Set();
  for (const item of candidates) {
    expanded.add(item);
    try {
      const encoded = encodeURIComponent(item);
      if (encoded && encoded !== item) {
        expanded.add(encoded);
      }
    } catch {
      // Ignore unencodable strings.
    }
  }

  const sorted = [...expanded].sort((a, b) => b.length - a.length);
  for (const token of sorted) {
    redacted = redacted.split(token).join('[REDACTED]');
  }
  return redacted;
}

/**
 * Resolves PostgreSQL connection & pool configuration from overrides, universal
 * connection URLs (`overrides.connectionString` → `RUNTIME_PG_URL` →
 * `DATABASE_URL` → `PGURL`), and discrete environment variables (`PG*` / `DB_*`).
 */
export function resolvePgConfig(overrides = {}) {
  const env = overrides.env && typeof overrides.env === 'object' ? overrides.env : process.env;

  if (
    overrides.connectionString !== undefined &&
    overrides.connectionString !== null &&
    typeof overrides.connectionString !== 'string'
  ) {
    throw new TypeError('overrides.connectionString must be a string');
  }

  const rawConnectionUrl = firstNonEmpty(
    overrides.connectionString,
    env.RUNTIME_PG_URL,
    env.DATABASE_URL,
    env.PGURL,
  );
  const parsedUrl = rawConnectionUrl ? parseConnectionUrl(rawConnectionUrl) : null;
  const hasConnectionUrl = Boolean(parsedUrl);

  const host = firstNonEmpty(
    overrides.host,
    parsedUrl?.host,
    hasConnectionUrl ? undefined : env.PGHOST,
    hasConnectionUrl ? undefined : env.DB_HOST,
  ) || '127.0.0.1';

  const port = parsePositiveInt(
    firstNonEmpty(
      overrides.port,
      parsedUrl?.port,
      hasConnectionUrl ? undefined : env.PGPORT,
      hasConnectionUrl ? undefined : env.DB_PORT,
    ),
    5432,
    'PGPORT/DB_PORT',
    { max: 65535 },
  );

  const user = firstNonEmpty(
    overrides.user,
    parsedUrl?.user,
    env.PGUSER,
    env.DB_USER,
  ) || 'postgres';

  let password = '';
  if (overrides.password !== undefined && overrides.password !== null) {
    password = String(overrides.password);
  } else if (parsedUrl?.password !== undefined) {
    password = parsedUrl.password;
  } else if (env.PGPASSWORD !== undefined && env.PGPASSWORD !== null) {
    password = String(env.PGPASSWORD);
  } else if (env.DB_PASSWORD !== undefined && env.DB_PASSWORD !== null) {
    password = String(env.DB_PASSWORD);
  }

  const database = firstNonEmpty(
    overrides.database,
    parsedUrl?.database,
    env.PGDATABASE,
    env.DB_NAME,
  );
  if (!database) {
    throw new Error(
      'PostgreSQL database name is required. Provide overrides.database, a database path in RUNTIME_PG_URL / DATABASE_URL / PGURL, or set PGDATABASE / DB_NAME.',
    );
  }

  const ssl = resolveSslOption(overrides.ssl, env, {
    host,
    urlSslMode: parsedUrl?.sslmode,
    hasConnectionUrl,
  });
  const max = parsePositiveInt(
    overrides.max ?? env.PG_POOL_MAX,
    15,
    'PG_POOL_MAX',
    { max: 500 },
  );
  const statementTimeoutMs = parsePositiveInt(
    overrides.statementTimeoutMs ?? overrides.statement_timeout ?? env.PG_STATEMENT_TIMEOUT_MS,
    30000,
    'PG_STATEMENT_TIMEOUT_MS',
    { allowZero: true, max: 3600000 },
  );
  const idleTimeoutMillis = parsePositiveInt(
    overrides.idleTimeoutMillis ?? env.PG_IDLE_TIMEOUT_MS,
    30000,
    'PG_IDLE_TIMEOUT_MS',
    { allowZero: true, max: 3600000 },
  );
  const connectionTimeoutMillis = parsePositiveInt(
    overrides.connectionTimeoutMillis ?? env.PG_CONNECT_TIMEOUT_MS,
    10000,
    'PG_CONNECT_TIMEOUT_MS',
    { allowZero: true, max: 300000 },
  );
  const applicationName =
    firstNonEmpty(
      overrides.applicationName,
      overrides.application_name,
      parsedUrl?.applicationName,
      env.PGAPPNAME,
    ) || 'ngx-runtime-pg';

  return {
    host,
    port,
    user,
    password,
    database,
    ssl,
    max,
    statementTimeoutMs,
    idleTimeoutMillis,
    connectionTimeoutMillis,
    applicationName,
  };
}

/**
 * Creates a managed PostgreSQL connection pool with transaction, advisory lock,
 * health check, idempotent close, and redacted config summary helpers.
 */
export function createPgPool(overrides = {}) {
  const env = overrides.env && typeof overrides.env === 'object' ? overrides.env : process.env;
  const rawConnectionUrl = firstNonEmpty(
    typeof overrides.connectionString === 'string' ? overrides.connectionString : undefined,
    env.RUNTIME_PG_URL,
    env.DATABASE_URL,
    env.PGURL,
  );
  const config = resolvePgConfig(overrides);
  const redactionSecrets = rawConnectionUrl ? [rawConnectionUrl] : [];

  const pool = new Pool({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    ssl: config.ssl,
    max: config.max,
    idleTimeoutMillis: config.idleTimeoutMillis,
    connectionTimeoutMillis: config.connectionTimeoutMillis,
    statement_timeout: config.statementTimeoutMs,
    application_name: config.applicationName,
  });

  // Prevent unhandled EventEmitter errors from crashing the process when an idle client drops.
  pool.on('error', (err) => {
    if (typeof overrides.onError === 'function') {
      overrides.onError(err);
    }
  });

  let closePromise = null;

  async function query(sql, params = []) {
    return pool.query(sql, params);
  }

  async function withClient(fn) {
    if (typeof fn !== 'function') {
      throw new TypeError('withClient requires a callback function');
    }
    const client = await pool.connect();
    try {
      return await fn(client);
    } finally {
      client.release();
    }
  }

  async function withTx(fn) {
    if (typeof fn !== 'function') {
      throw new TypeError('withTx requires a callback function');
    }
    const client = await pool.connect();
    let txActive = false;
    let releaseErr;
    try {
      await client.query('BEGIN');
      txActive = true;
      const result = await fn(client);
      await client.query('COMMIT');
      txActive = false;
      return result;
    } catch (err) {
      if (txActive) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackErr) {
          releaseErr = rollbackErr;
        }
      }
      throw err;
    } finally {
      client.release(releaseErr);
    }
  }

  async function withReadOnlyTx(fn) {
    if (typeof fn !== 'function') {
      throw new TypeError('withReadOnlyTx requires a callback function');
    }
    const client = await pool.connect();
    let txActive = false;
    let releaseErr;
    try {
      await client.query('BEGIN TRANSACTION READ ONLY');
      txActive = true;
      const result = await fn(client);
      await client.query('COMMIT');
      txActive = false;
      return result;
    } catch (err) {
      if (txActive) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackErr) {
          releaseErr = rollbackErr;
        }
      }
      throw err;
    } finally {
      client.release(releaseErr);
    }
  }

  async function withAdvisoryLock(lockName, fn) {
    if (typeof lockName !== 'string' || lockName.trim() === '') {
      throw new TypeError('withAdvisoryLock requires a non-empty lockName string');
    }
    if (typeof fn !== 'function') {
      throw new TypeError('withAdvisoryLock requires a callback function');
    }

    const client = await pool.connect();
    let lockAcquired = false;
    let releaseErr;
    try {
      await client.query('SELECT pg_advisory_lock(hashtext($1))', [lockName]);
      lockAcquired = true;
      return await fn(client);
    } finally {
      if (lockAcquired) {
        try {
          await client.query('SELECT pg_advisory_unlock(hashtext($1))', [lockName]);
        } catch (unlockErr) {
          // Passing an error to client.release destroys the connection so Postgres
          // immediately releases the session-level advisory lock.
          releaseErr = unlockErr;
        }
      }
      client.release(releaseErr);
    }
  }

  async function healthCheck() {
    const startMs = Date.now();
    try {
      const res = await pool.query(
        'SELECT version() AS server_version, current_database() AS database',
      );
      const row = res.rows[0] || {};
      return {
        ok: true,
        serverVersion: row.server_version || null,
        database: row.database || config.database,
        latencyMs: Date.now() - startMs,
      };
    } catch (err) {
      return {
        ok: false,
        serverVersion: null,
        database: config.database,
        latencyMs: Date.now() - startMs,
        error: redactSecret(
          err?.message || 'PostgreSQL health check failed',
          config.password,
          redactionSecrets,
        ),
      };
    }
  }

  async function close() {
    if (!closePromise) {
      closePromise = pool.end();
    }
    return closePromise;
  }

  function configSummary() {
    return {
      host: config.host,
      port: config.port,
      user: config.user,
      password: config.password ? '[REDACTED]' : '',
      database: config.database,
      ssl: Boolean(config.ssl),
      sslRejectUnauthorized:
        config.ssl && typeof config.ssl === 'object'
          ? config.ssl.rejectUnauthorized !== false
          : null,
      max: config.max,
      statementTimeoutMs: config.statementTimeoutMs,
      applicationName: config.applicationName,
    };
  }

  return {
    query,
    withClient,
    withTx,
    withReadOnlyTx,
    withAdvisoryLock,
    healthCheck,
    close,
    configSummary,
    getConfigSummary: configSummary,
  };
}
