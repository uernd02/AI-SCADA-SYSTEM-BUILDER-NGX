// Database-Agnostic Repository Factory Adapter for MERGE AI SCADA Central License Authority.
// Layer Boundary: Adapter Composition Layer (`license-server/adapters/`).
// - Decouples `license-server` from any single PostgreSQL host (supports Neon, AWS RDS, Azure PG,
//   self-hosted VPS/On-Prem PostgreSQL, or built-in zero-dependency `node:sqlite`).
// - Enforces IEC 62443 strict TLS verification (`verify-full`) by default for PostgreSQL;
//   downgrade requires explicit `LICENSE_DB_SSL_REJECT_UNAUTHORIZED=false` for local lab PG only.
// - NEVER exposes database passwords, usernames, or query parameters in logs or `targetSummary`.

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createNeonPgRepository } from './neon/neonPgRepository.mjs';
import { createSqliteLicenseRepository } from './sqlite/sqliteRepository.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_LICENSE_SERVER_DIR = path.resolve(__dirname, '..');

const POSTGRES_ALIASES = new Set(['postgres', 'postgresql', 'pg', 'neon', 'aws', 'azure', 'vps']);
const SQLITE_ALIASES = new Set(['sqlite']);

/**
 * Normalize `LICENSE_DB_PROVIDER` into canonical provider mode: 'auto' | 'postgres' | 'sqlite'.
 */
function normalizeProvider(rawProvider) {
  const cleaned = String(rawProvider || 'auto').trim().toLowerCase();
  if (!cleaned || cleaned === 'auto') return 'auto';
  if (POSTGRES_ALIASES.has(cleaned)) return 'postgres';
  if (SQLITE_ALIASES.has(cleaned)) return 'sqlite';
  throw new Error(
    `Unsupported LICENSE_DB_PROVIDER="${cleaned}". Supported values: auto, postgres (aliases: pg, neon, aws, azure, vps), sqlite.`
  );
}

/**
 * Resolve PostgreSQL connection string in strict priority order:
 *   1. LICENSE_DATABASE_URL (canonical vendor-agnostic setting)
 *   2. DATABASE_URL (standard PaaS / container convention)
 *   3. NEON_LICENSE_DATABASE_URL (backwards-compatible legacy setting)
 */
function resolvePostgresUrl(env) {
  const candidates = [
    env?.LICENSE_DATABASE_URL,
    env?.DATABASE_URL,
    env?.NEON_LICENSE_DATABASE_URL,
  ];
  for (const candidate of candidates) {
    const trimmed = String(candidate || '').trim();
    if (trimmed) return trimmed;
  }
  return '';
}

/**
 * Produce a strictly credential-redacted summary of a PostgreSQL URL for startup logs.
 * Strips username, password, query string, and fragment; retains only scheme, host[:port], and db path.
 */
export function redactPostgresTargetSummary(rawUrl, rejectUnauthorized = true) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('PostgreSQL database URL is not a valid postgres:// or postgresql:// URL.');
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('PostgreSQL database URL must use postgres:// or postgresql:// scheme.');
  }
  const dbPath = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : '';
  const tlsTag = rejectUnauthorized ? 'tls=verify-full' : 'tls=no-verify-lab';
  return `${parsed.protocol}//${parsed.host}${dbPath} (${tlsTag})`;
}

/**
 * Resolve SQLite database file path (supports ':memory:' or relative/absolute file path).
 */
function resolveSqlitePath(env, baseDir) {
  const raw = String(env?.LICENSE_SQLITE_PATH || '').trim();
  const rootDir = baseDir ? path.resolve(baseDir) : DEFAULT_LICENSE_SERVER_DIR;
  if (!raw) {
    return path.join(rootDir, 'data', 'license-authority.sqlite');
  }
  if (raw === ':memory:') {
    return ':memory:';
  }
  return path.isAbsolute(raw) ? raw : path.resolve(rootDir, raw);
}

/**
 * Instantiate the appropriate `LicenseRepositoryPort` implementation from environment variables.
 *
 * @param {Record<string, string | undefined>} [env=process.env]
 * @param {{ baseDir?: string }} [options]
 * @returns {Promise<{ provider: 'postgres' | 'sqlite', repository: object, targetSummary: string }>}
 */
export async function createLicenseRepositoryFromEnv(env = process.env, { baseDir } = {}) {
  const safeEnv = env && typeof env === 'object' ? env : process.env;
  const requestedProvider = normalizeProvider(safeEnv.LICENSE_DB_PROVIDER);
  const pgUrl = resolvePostgresUrl(safeEnv);
  const explicitSqlitePath = String(safeEnv.LICENSE_SQLITE_PATH || '').trim();

  let selectedProvider = requestedProvider;
  if (selectedProvider === 'auto') {
    if (pgUrl) {
      selectedProvider = 'postgres';
    } else if (explicitSqlitePath) {
      selectedProvider = 'sqlite';
    } else {
      throw new Error(
        'No License Authority database configured. Set LICENSE_DATABASE_URL (or DATABASE_URL / NEON_LICENSE_DATABASE_URL) for PostgreSQL, or set LICENSE_DB_PROVIDER=sqlite (or LICENSE_SQLITE_PATH) for local SQLite.'
      );
    }
  }

  if (selectedProvider === 'sqlite') {
    const dbPath = resolveSqlitePath(safeEnv, baseDir);
    const repository = createSqliteLicenseRepository({ dbPath });
    return {
      provider: 'sqlite',
      repository,
      targetSummary: dbPath,
    };
  }

  // PostgreSQL branch (Neon, AWS RDS, Azure Database for PostgreSQL, VPS / On-Prem PostgreSQL)
  if (!pgUrl) {
    throw new Error(
      'PostgreSQL provider selected, but no connection URL found. Set LICENSE_DATABASE_URL (or DATABASE_URL / NEON_LICENSE_DATABASE_URL).'
    );
  }

  // IEC 62443 strict TLS verification by default; allow disabling ONLY when explicitly set to 'false'
  const rawRejectUnauth = String(safeEnv.LICENSE_DB_SSL_REJECT_UNAUTHORIZED ?? 'true').trim().toLowerCase();
  const rejectUnauthorized = rawRejectUnauth !== 'false';

  // Validate and redact target BEFORE invoking repository so errors/summaries never leak credentials
  const targetSummary = redactPostgresTargetSummary(pgUrl, rejectUnauthorized);

  const repository = await createNeonPgRepository({
    connectionString: pgUrl,
    rejectUnauthorized,
  });

  return {
    provider: 'postgres',
    repository,
    targetSummary,
  };
}
