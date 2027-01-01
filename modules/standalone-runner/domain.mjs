// Pure Domain Logic for Standalone SCADA Runtime Runner.
// ZERO I/O, ZERO external dependencies, strict IEC 62443 input validation & secret redaction.

import crypto from 'node:crypto';

export const MAX_ENV_KEYS = 64;
export const MAX_ENV_VALUE_LENGTH = 4096;
export const DEFAULT_STANDALONE_PORT = 4800;
export const FALLBACK_STANDALONE_PORT = 4810;

const ENV_KEY_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
const PORT_INT_RE = /^\d{1,5}$/;
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const PG_DATABASE_RE = /^[a-z][a-z0-9_]{0,62}$/;
const SECRET_KEY_NAME_RE = /(?:SECRET|PASSWORD|PASSWD|PWD|PASS|TOKEN|API_KEY|PRIVATE_KEY|MASTER_KEY|CREDENTIAL|AUTH|DATABASE_URL|PG_URI|REDIS_URL|CONNECTION_STRING)/i;

const SYSTEM_PG_DATABASES = Object.freeze(new Set([
  'postgres',
  'template0',
  'template1',
]));

const VALID_PGSSLMODES = Object.freeze(new Set([
  'disable',
  'prefer',
  'require',
  'verify-ca',
  'verify-full',
]));

/**
 * Environment variable prefixes that MUST NEVER be configurable via user `.env` input
 * (IEC 62443 / runtime loader & process injection prevention).
 */
export const FORBIDDEN_ENV_PREFIXES = Object.freeze([
  'NODE_',
  'OPENSSL_',
  'SSL_',
  'LD_',
  'DYLD_',
  'UV_',
  'V8_',
  'NPM_',
  'NGX_',
  'MCP_',
  'ELECTRON_',
  'PYTHON',
  'BASH_',
  'ZSH_',
  'PERL',
  'RUBY',
  'JAVA_',
  'DOTNET_',
]);

/**
 * Process-level, OS-level, database-isolation, and Node.js runtime injection environment
 * variables that MUST NEVER be configurable via user `.env` input (IEC 62443 / RCE prevention).
 */
export const FORBIDDEN_ENV_KEYS = Object.freeze(new Set([
  'NODE_OPTIONS',
  'NODE_EXTRA_CA_CERTS',
  'NODE_PATH',
  'NODE_REDIRECT_WARNINGS',
  'NODE_TLS_REJECT_UNAUTHORIZED',
  'NODE_ENV',
  'PATH',
  'PATHEXT',
  'COMSPEC',
  'SYSTEMROOT',
  'SYSTEMDRIVE',
  'WINDIR',
  'PROGRAMDATA',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'DYLD_INSERT_LIBRARIES',
  'DYLD_LIBRARY_PATH',
  'SHELL',
  'IFS',
  'ENV',
  'PROMPT_COMMAND',
  'PS4',
  'TEMP',
  'TMP',
  'TMPDIR',
  'HOME',
  'HOMEDRIVE',
  'HOMEPATH',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'ELECTRON_RUN_AS_NODE',
  'UV_THREADPOOL_SIZE',
  'NGX_DATA_DIR',
  'DATA_DIR',
  'NGX_ETHERCAT_WORKER',
  'NGX_ETHERCAT_FIXTURE',
  'DB_NAME',
  'DB_HOST',
  'DB_PORT',
  'DB_USER',
  'DB_PASSWORD',
  'DB_SSL',
  'PGPASSFILE',
  'PGSERVICEFILE',
  'PGSSLKEY',
  'PGSSLCERT',
  'PGSSLROOTCERT',
  '__PROTO__',
  'CONSTRUCTOR',
  'PROTOTYPE',
]));

/**
 * Check whether an environment variable name is forbidden by exact match or prefix (case-insensitive).
 *
 * @param {string} key
 * @returns {boolean}
 */
export function isForbiddenEnvKey(key) {
  const upper = String(key || '').trim().toUpperCase();
  if (!upper) return false;
  if (FORBIDDEN_ENV_KEYS.has(upper)) return true;
  for (const prefix of FORBIDDEN_ENV_PREFIXES) {
    if (upper.startsWith(prefix)) return true;
  }
  return false;
}

/**
 * Structured schema of supported Standalone Runtime `.env` fields.
 * Used by both backend validation/redaction and frontend form rendering.
 */
export const ENV_FIELD_SCHEMA = Object.freeze([
  // Server
  Object.freeze({
    key: 'PORT',
    group: 'server',
    type: 'number',
    default: '4800',
    label: 'Standalone Port',
    hint: 'Localhost port for standalone SCADA runtime (must differ from Builder port).',
    secret: false,
  }),
  Object.freeze({
    key: 'HOST',
    group: 'server',
    type: 'text',
    default: '127.0.0.1',
    label: 'Bind Host',
    hint: 'Use 127.0.0.1 for local testing or 0.0.0.0 for LAN / Redundancy.',
    secret: false,
  }),

  // Database
  Object.freeze({
    key: 'RUNTIME_DB_ENGINE',
    group: 'database',
    type: 'select',
    options: Object.freeze(['', 'sqlite', 'postgres']),
    default: 'sqlite',
    label: 'Database Engine',
    hint: 'Isolated per-project SQLite by default, or PostgreSQL 16.',
    secret: false,
  }),
  Object.freeze({
    key: 'RUNTIME_PG_REQUIRED',
    group: 'database',
    type: 'select',
    options: Object.freeze(['', 'false', 'true']),
    default: 'false',
    label: 'Require PostgreSQL',
    hint: 'Fail fast on boot if PostgreSQL is unreachable.',
    secret: false,
  }),
  Object.freeze({
    key: 'PGHOST',
    group: 'database',
    type: 'text',
    default: '127.0.0.1',
    label: 'PostgreSQL Host',
    secret: false,
  }),
  Object.freeze({
    key: 'PGPORT',
    group: 'database',
    type: 'number',
    default: '5432',
    label: 'PostgreSQL Port',
    secret: false,
  }),
  Object.freeze({
    key: 'PGUSER',
    group: 'database',
    type: 'text',
    default: 'postgres',
    label: 'PostgreSQL User',
    secret: false,
  }),
  Object.freeze({
    key: 'PGPASSWORD',
    group: 'database',
    type: 'password',
    default: '',
    label: 'PostgreSQL Password',
    secret: true,
  }),
  Object.freeze({
    key: 'PGDATABASE',
    group: 'database',
    type: 'text',
    default: '',
    dynamicDefaultPattern: 'ngx_runtime_<sha256(projectId).slice(0,16)>',
    label: 'PostgreSQL Database',
    hint: 'Dedicated per-project database name (leave empty when using SQLite).',
    secret: false,
  }),
  Object.freeze({
    key: 'PGSSLMODE',
    group: 'database',
    type: 'select',
    options: Object.freeze(['disable', 'prefer', 'require', 'verify-ca', 'verify-full']),
    default: 'disable',
    label: 'PostgreSQL SSL Mode',
    secret: false,
  }),

  // Security
  Object.freeze({
    key: 'RUNTIME_ENCRYPTION_MASTER_KEY',
    group: 'security',
    type: 'password',
    default: '',
    label: 'Runtime Encryption Master Key',
    hint: 'Optional 32+ char AES-256-GCM key for AI keys & webhooks.',
    secret: true,
  }),
  Object.freeze({
    key: 'ASK_AI_LOCAL_ENDPOINT',
    group: 'security',
    type: 'text',
    default: '',
    label: 'Ask AI Local Endpoint',
    hint: 'Optional local LLM endpoint (e.g. http://127.0.0.1:11434).',
    secret: false,
  }),
  Object.freeze({
    key: 'ASK_AI_LOCAL_HOST_ALLOWLIST',
    group: 'security',
    type: 'text',
    default: '',
    label: 'Ask AI Host Allowlist',
    hint: 'Optional comma-separated allowed local hosts.',
    secret: false,
  }),

  // Redundancy
  Object.freeze({
    key: 'REDUNDANCY_NODE_ID',
    group: 'redundancy',
    type: 'text',
    default: '',
    label: 'Redundancy Node ID',
    secret: false,
  }),
  Object.freeze({
    key: 'REDUNDANCY_CLUSTER_SECRET',
    group: 'redundancy',
    type: 'password',
    default: '',
    label: 'Cluster Secret',
    secret: true,
  }),
  Object.freeze({
    key: 'REDUNDANCY_WITNESS_SECRET',
    group: 'redundancy',
    type: 'password',
    default: '',
    label: 'Witness Secret',
    secret: true,
  }),
  Object.freeze({
    key: 'REDUNDANCY_WITNESS_PORT',
    group: 'redundancy',
    type: 'number',
    default: '',
    label: 'Witness Port',
    secret: false,
  }),
]);

const SCHEMA_BY_KEY = new Map(ENV_FIELD_SCHEMA.map((field) => [field.key, field]));
const SCHEMA_SECRET_KEYS = new Set(
  ENV_FIELD_SCHEMA.filter((field) => field.secret === true).map((field) => field.key),
);

/**
 * Determine whether an environment variable key holds sensitive/secret data.
 *
 * @param {string} key
 * @returns {boolean}
 */
export function isSecretEnvKey(key) {
  const k = String(key || '').trim();
  if (!k) return false;
  return SCHEMA_SECRET_KEYS.has(k) || SCHEMA_SECRET_KEYS.has(k.toUpperCase()) || SECRET_KEY_NAME_RE.test(k);
}

/**
 * Strip secret values before sending an env map to HTTP clients (write-only secret handling).
 * Secret keys with non-empty values are recorded in `configuredSecrets` and replaced with `''`.
 *
 * @param {Record<string, unknown>} envMap
 * @returns {{ sanitizedEnv: Record<string, string>, configuredSecrets: string[] }}
 */
export function stripSecretsForClient(envMap) {
  const sanitizedEnv = {};
  const configuredSecrets = [];
  if (!envMap || typeof envMap !== 'object' || Array.isArray(envMap)) {
    return { sanitizedEnv, configuredSecrets };
  }
  for (const [key, rawVal] of Object.entries(envMap)) {
    const strVal = rawVal === null || rawVal === undefined ? '' : String(rawVal);
    if (isSecretEnvKey(key)) {
      sanitizedEnv[key] = '';
      if (strVal.length > 0) {
        configuredSecrets.push(key);
      }
    } else {
      sanitizedEnv[key] = strVal;
    }
  }
  return { sanitizedEnv, configuredSecrets };
}

/**
 * Compute deterministic 16-char hex digest of a project ID.
 *
 * @param {string} projectId
 * @returns {string}
 */
export function hashProjectId16(projectId) {
  return crypto
    .createHash('sha256')
    .update(String(projectId || 'runtime-project').trim(), 'utf8')
    .digest('hex')
    .slice(0, 16);
}

/**
 * Compute deterministic suggested PostgreSQL database name for a project.
 *
 * @param {string} projectId
 * @returns {string}
 */
export function buildSuggestedPgDatabase(projectId) {
  return `ngx_runtime_${hashProjectId16(projectId)}`;
}

/**
 * Resolve default standalone port ensuring it never collides with builderPort.
 *
 * @param {number | string} [builderPort=4700]
 * @returns {number}
 */
export function resolveDefaultStandalonePort(builderPort = 4700) {
  const bPort = Number(builderPort);
  if (Number.isInteger(bPort) && bPort === DEFAULT_STANDALONE_PORT) {
    return FALLBACK_STANDALONE_PORT;
  }
  return DEFAULT_STANDALONE_PORT;
}

/**
 * Build the default `.env` map for a project.
 * Forces `RUNTIME_DB_ENGINE: 'sqlite'` and `PGDATABASE: ''` so default Save & Run
 * always boots cleanly on isolated standalone SQLite unless the user explicitly switches to PostgreSQL.
 *
 * @param {string} projectId
 * @param {{ builderPort?: number }} [options]
 * @returns {Record<string, string>}
 */
export function buildDefaultEnvMap(projectId, { builderPort = 4700 } = {}) {
  const defaultPort = String(resolveDefaultStandalonePort(builderPort));
  const map = {};
  for (const field of ENV_FIELD_SCHEMA) {
    if (field.key === 'PORT') {
      map.PORT = defaultPort;
    } else if (field.key === 'RUNTIME_DB_ENGINE') {
      map.RUNTIME_DB_ENGINE = 'sqlite';
    } else if (field.key === 'PGDATABASE') {
      map.PGDATABASE = '';
    } else {
      map[field.key] = String(field.default ?? '');
    }
  }
  return map;
}

/**
 * Return schema descriptors enriched with per-project dynamic placeholder values.
 *
 * @param {string} projectId
 * @param {{ builderPort?: number }} [options]
 */
export function buildEnvFieldSchemaForProject(projectId, { builderPort = 4700 } = {}) {
  const suggestedPgDatabase = buildSuggestedPgDatabase(projectId);
  const defaultPort = String(resolveDefaultStandalonePort(builderPort));
  return ENV_FIELD_SCHEMA.map((field) => {
    if (field.key === 'PORT') {
      return { ...field, default: defaultPort, placeholder: defaultPort };
    }
    if (field.key === 'PGDATABASE') {
      return { ...field, default: '', placeholder: suggestedPgDatabase, suggestedValue: suggestedPgDatabase };
    }
    return { ...field };
  });
}

function isValidIpv4(value) {
  const m = IPV4_RE.exec(value);
  if (!m) return false;
  for (let i = 1; i <= 4; i += 1) {
    const part = m[i];
    if (part.length > 1 && part.startsWith('0')) return false;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return false;
  }
  return true;
}

function isValidBindHost(host) {
  if (host === '127.0.0.1' || host === 'localhost' || host === '0.0.0.0' || host === '::1') {
    return true;
  }
  return isValidIpv4(host);
}

/**
 * Resolve browser-reachable host for a configured bind host.
 *
 * @param {string} host
 * @returns {string}
 */
export function resolveOpenHost(host) {
  const h = String(host || '').trim();
  if (!h || h === '0.0.0.0' || h === '::' || h.toLowerCase() === 'localhost') return '127.0.0.1';
  if (h === '::1') return '[::1]';
  return h;
}

/**
 * Strictly validate and normalize a standalone runtime `.env` map.
 *
 * @param {Record<string, unknown>} rawEnv
 * @param {{ projectId?: string, builderPort?: number, forbiddenPgDatabases?: string[] }} [options]
 * @returns {{
 *   ok: boolean,
 *   errors: Array<{ key: string, code: string, message: string }>,
 *   env: Record<string, string>,
 *   port: number,
 *   host: string,
 *   openHost: string,
 * }}
 */
export function validateAndNormalizeEnv(
  rawEnv,
  { projectId = '', builderPort = 4700, forbiddenPgDatabases = [] } = {},
) {
  const errors = [];
  const defaultPort = resolveDefaultStandalonePort(builderPort);
  const bPort = Number(builderPort);

  if (!rawEnv || typeof rawEnv !== 'object' || Array.isArray(rawEnv)) {
    return {
      ok: false,
      errors: [{ key: '_root', code: 'INVALID_ENV_OBJECT', message: 'Environment configuration must be a JSON object.' }],
      env: {},
      port: defaultPort,
      host: '127.0.0.1',
      openHost: '127.0.0.1',
    };
  }

  const rawKeys = Object.keys(rawEnv);
  if (rawKeys.length > MAX_ENV_KEYS) {
    errors.push({
      key: '_root',
      code: 'TOO_MANY_ENV_KEYS',
      message: `Environment configuration cannot exceed ${MAX_ENV_KEYS} variables (received ${rawKeys.length}).`,
    });
  }

  const normalized = {};

  for (const rawKey of rawKeys) {
    if (isForbiddenEnvKey(rawKey)) {
      errors.push({
        key: String(rawKey),
        code: 'FORBIDDEN_ENV_KEY',
        message: `Environment variable "${rawKey}" is forbidden for security reasons.`,
      });
      continue;
    }
    if (!ENV_KEY_RE.test(rawKey)) {
      errors.push({
        key: String(rawKey),
        code: 'INVALID_ENV_KEY',
        message: `Invalid environment variable name "${rawKey}". Use uppercase A-Z, 0-9, and underscore (max 64 chars).`,
      });
      continue;
    }

    const rawVal = rawEnv[rawKey];
    let strVal = '';
    if (rawVal === null || rawVal === undefined) {
      strVal = '';
    } else if (typeof rawVal === 'string') {
      strVal = rawVal;
    } else if (typeof rawVal === 'number' || typeof rawVal === 'boolean') {
      strVal = String(rawVal);
    } else {
      errors.push({
        key: rawKey,
        code: 'INVALID_ENV_VALUE_TYPE',
        message: `Environment variable "${rawKey}" must be a string, number, or boolean.`,
      });
      continue;
    }

    if (strVal.includes('\0') || strVal.includes('\r') || strVal.includes('\n')) {
      errors.push({
        key: rawKey,
        code: 'INVALID_ENV_VALUE_CHARS',
        message: `Environment variable "${rawKey}" must not contain NUL, CR, or LF characters.`,
      });
      continue;
    }
    if (strVal.length > MAX_ENV_VALUE_LENGTH) {
      errors.push({
        key: rawKey,
        code: 'ENV_VALUE_TOO_LONG',
        message: `Environment variable "${rawKey}" exceeds maximum length of ${MAX_ENV_VALUE_LENGTH} characters.`,
      });
      continue;
    }

    normalized[rawKey] = strVal;
  }

  // Validate PORT
  const rawPortStr = String(normalized.PORT ?? '').trim();
  let resolvedPort = defaultPort;
  if (!rawPortStr) {
    resolvedPort = defaultPort;
    normalized.PORT = String(defaultPort);
  } else if (!PORT_INT_RE.test(rawPortStr)) {
    errors.push({
      key: 'PORT',
      code: 'INVALID_PORT',
      message: 'PORT must be an integer between 1024 and 65535.',
    });
  } else {
    const parsedPort = Number(rawPortStr);
    if (!Number.isInteger(parsedPort) || parsedPort < 1024 || parsedPort > 65535) {
      errors.push({
        key: 'PORT',
        code: 'PORT_OUT_OF_RANGE',
        message: `PORT (${parsedPort}) must be between 1024 and 65535.`,
      });
    } else if (Number.isInteger(bPort) && parsedPort === bPort) {
      errors.push({
        key: 'PORT',
        code: 'PORT_COLLIDES_WITH_BUILDER',
        message: `PORT (${parsedPort}) cannot match the Main Builder server port (${bPort}).`,
      });
    } else {
      resolvedPort = parsedPort;
      normalized.PORT = String(parsedPort);
    }
  }

  // Validate HOST (normalize localhost -> 127.0.0.1 to prevent Windows ::1 vs 127.0.0.1 mismatch)
  const rawHostStr = String(normalized.HOST ?? '').trim();
  const candidateHost = rawHostStr || '127.0.0.1';
  const resolvedHost = candidateHost.toLowerCase() === 'localhost' ? '127.0.0.1' : candidateHost;
  if (!isValidBindHost(resolvedHost)) {
    errors.push({
      key: 'HOST',
      code: 'INVALID_HOST',
      message: `HOST "${candidateHost}" is invalid. Use 127.0.0.1, localhost, 0.0.0.0, ::1, or a valid IPv4 address.`,
    });
  } else {
    normalized.HOST = resolvedHost;
  }

  // Validate PGPORT when non-empty
  if (Object.prototype.hasOwnProperty.call(normalized, 'PGPORT')) {
    const pgPortStr = normalized.PGPORT.trim();
    if (pgPortStr) {
      const pgPort = PORT_INT_RE.test(pgPortStr) ? Number(pgPortStr) : NaN;
      if (!Number.isInteger(pgPort) || pgPort < 1 || pgPort > 65535) {
        errors.push({
          key: 'PGPORT',
          code: 'INVALID_PGPORT',
          message: 'PGPORT must be an integer between 1 and 65535.',
        });
      } else {
        normalized.PGPORT = String(pgPort);
      }
    } else {
      normalized.PGPORT = '';
    }
  }

  // Validate PGDATABASE when non-empty (PostgreSQL isolation from system & Builder DBs)
  if (Object.prototype.hasOwnProperty.call(normalized, 'PGDATABASE')) {
    const pgDb = normalized.PGDATABASE.trim();
    if (pgDb) {
      const forbiddenSet = new Set(
        (Array.isArray(forbiddenPgDatabases) ? forbiddenPgDatabases : [])
          .map((d) => String(d || '').trim().toLowerCase())
          .filter(Boolean),
      );
      const lowerDb = pgDb.toLowerCase();
      if (SYSTEM_PG_DATABASES.has(lowerDb) || forbiddenSet.has(lowerDb)) {
        errors.push({
          key: 'PGDATABASE',
          code: 'FORBIDDEN_PGDATABASE',
          message: `PGDATABASE "${pgDb}" is reserved or forbidden (cannot target system or Builder database).`,
        });
      } else if (!PG_DATABASE_RE.test(pgDb)) {
        errors.push({
          key: 'PGDATABASE',
          code: 'INVALID_PGDATABASE',
          message: 'PGDATABASE must start with a lowercase letter and contain only a-z, 0-9, and underscore (max 63 chars).',
        });
      } else {
        normalized.PGDATABASE = pgDb;
      }
    } else {
      normalized.PGDATABASE = '';
    }
  }

  // Validate REDUNDANCY_WITNESS_PORT when non-empty
  if (Object.prototype.hasOwnProperty.call(normalized, 'REDUNDANCY_WITNESS_PORT')) {
    const wPortStr = normalized.REDUNDANCY_WITNESS_PORT.trim();
    if (wPortStr) {
      const wPort = PORT_INT_RE.test(wPortStr) ? Number(wPortStr) : NaN;
      if (!Number.isInteger(wPort) || wPort < 1 || wPort > 65535) {
        errors.push({
          key: 'REDUNDANCY_WITNESS_PORT',
          code: 'INVALID_WITNESS_PORT',
          message: 'REDUNDANCY_WITNESS_PORT must be an integer between 1 and 65535.',
        });
      } else {
        normalized.REDUNDANCY_WITNESS_PORT = String(wPort);
      }
    } else {
      normalized.REDUNDANCY_WITNESS_PORT = '';
    }
  }

  // Validate select-typed schema fields when non-empty
  if (Object.prototype.hasOwnProperty.call(normalized, 'RUNTIME_DB_ENGINE')) {
    const eng = normalized.RUNTIME_DB_ENGINE.trim().toLowerCase();
    if (eng && eng !== 'sqlite' && eng !== 'postgres') {
      errors.push({
        key: 'RUNTIME_DB_ENGINE',
        code: 'INVALID_DB_ENGINE',
        message: 'RUNTIME_DB_ENGINE must be "", "sqlite", or "postgres".',
      });
    } else {
      normalized.RUNTIME_DB_ENGINE = eng;
    }
  }

  if (Object.prototype.hasOwnProperty.call(normalized, 'RUNTIME_PG_REQUIRED')) {
    const reqPg = normalized.RUNTIME_PG_REQUIRED.trim().toLowerCase();
    if (reqPg && reqPg !== 'true' && reqPg !== 'false') {
      errors.push({
        key: 'RUNTIME_PG_REQUIRED',
        code: 'INVALID_PG_REQUIRED',
        message: 'RUNTIME_PG_REQUIRED must be "", "false", or "true".',
      });
    } else {
      normalized.RUNTIME_PG_REQUIRED = reqPg;
    }
  }

  if (Object.prototype.hasOwnProperty.call(normalized, 'PGSSLMODE')) {
    const ssl = normalized.PGSSLMODE.trim().toLowerCase();
    if (ssl && !VALID_PGSSLMODES.has(ssl)) {
      errors.push({
        key: 'PGSSLMODE',
        code: 'INVALID_PGSSLMODE',
        message: 'PGSSLMODE must be "disable", "prefer", "require", "verify-ca", or "verify-full".',
      });
    } else {
      normalized.PGSSLMODE = ssl;
    }
  }

  if (Object.prototype.hasOwnProperty.call(normalized, 'ASK_AI_LOCAL_ENDPOINT')) {
    const ep = normalized.ASK_AI_LOCAL_ENDPOINT.trim();
    if (ep) {
      try {
        const parsed = new URL(ep);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          errors.push({
            key: 'ASK_AI_LOCAL_ENDPOINT',
            code: 'INVALID_LOCAL_ENDPOINT',
            message: 'ASK_AI_LOCAL_ENDPOINT must use http:// or https://.',
          });
        } else {
          normalized.ASK_AI_LOCAL_ENDPOINT = ep;
        }
      } catch {
        errors.push({
          key: 'ASK_AI_LOCAL_ENDPOINT',
          code: 'INVALID_LOCAL_ENDPOINT',
          message: 'ASK_AI_LOCAL_ENDPOINT must be a valid URL (e.g. http://127.0.0.1:11434).',
        });
      }
    } else {
      normalized.ASK_AI_LOCAL_ENDPOINT = '';
    }
  }

  // Force isolated sqlite when RUNTIME_DB_ENGINE is empty/omitted and PGDATABASE is empty
  if (!String(normalized.RUNTIME_DB_ENGINE || '').trim() && !String(normalized.PGDATABASE || '').trim()) {
    normalized.RUNTIME_DB_ENGINE = 'sqlite';
  }

  // Suppress unused warning while keeping signature uniform
  void projectId;

  const openHost = resolveOpenHost(resolvedHost);

  return {
    ok: errors.length === 0,
    errors,
    env: normalized,
    port: resolvedPort,
    host: resolvedHost,
    openHost,
  };
}

/**
 * Safely serialize an env map to `.env` format.
 * Guarantees zero newline injection and clean quoting compatible with `loadDotEnvFile`.
 *
 * @param {Record<string, string>} envMap
 * @returns {string}
 */
export function serializeDotEnv(envMap) {
  const src = envMap && typeof envMap === 'object' ? envMap : {};
  const schemaKeys = ENV_FIELD_SCHEMA.map((f) => f.key);
  const customKeys = Object.keys(src)
    .filter((k) => !SCHEMA_BY_KEY.has(k))
    .sort((a, b) => a.localeCompare(b));
  const orderedKeys = [...schemaKeys.filter((k) => Object.prototype.hasOwnProperty.call(src, k)), ...customKeys];

  const lines = [
    '# Generated by MERGE AI SCADA System Builder — Standalone Runner',
    '# Local staging environment file (IEC 62443: NEVER export or commit)',
  ];

  for (const key of orderedKeys) {
    if (!ENV_KEY_RE.test(key) || isForbiddenEnvKey(key)) {
      throw new Error(`Refused to serialize forbidden or invalid env key "${key}".`);
    }
    const rawVal = src[key] === null || src[key] === undefined ? '' : String(src[key]);
    if (rawVal.includes('\0') || rawVal.includes('\r') || rawVal.includes('\n')) {
      throw new Error(`Refused to serialize env key "${key}" containing control/newline characters.`);
    }

    let formattedVal = rawVal;
    if (rawVal.length > 0 && /[\s#="'\\]/.test(rawVal)) {
      const escaped = rawVal.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      formattedVal = `"${escaped}"`;
    }
    lines.push(`${key}=${formattedVal}`);
  }

  return `${lines.join('\n')}\n`;
}

/**
 * Deterministic safe staging directory name for a project ID (`<slug>-<sha256(projectId).slice(0,16)>`).
 * Contains ONLY `[a-z0-9_-]`, preventing path traversal or OS reserved-name issues.
 *
 * @param {string} projectId
 * @returns {string}
 */
export function sanitizeProjectDirName(projectId) {
  const raw = String(projectId || 'project').trim();
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 32) || 'project';
  const hash16 = hashProjectId16(raw);
  return `${slug}-${hash16}`;
}

/**
 * Redact any non-empty secret values (length >= 4), their URL-encoded forms,
 * and URL userinfo credentials from log text before surfacing errors.
 *
 * @param {string} text
 * @param {Record<string, string>} [envMap]
 * @returns {string}
 */
export function redactSecretsFromLogs(text, envMap = {}) {
  let out = String(text ?? '');
  if (!out) return out;

  // Always redact URL userinfo credentials (e.g. postgres://user:pass@host)
  out = out.replace(/:\/\/[^:\s]+:[^@\s]+@/g, '://[REDACTED]@');

  if (!envMap || typeof envMap !== 'object') return out;

  const secretSet = new Set();
  for (const [key, val] of Object.entries(envMap)) {
    if (typeof val !== 'string') continue;
    const trimmed = val.trim();
    if (trimmed.length < 4) continue;
    if (isSecretEnvKey(key)) {
      secretSet.add(val);
      if (trimmed !== val) secretSet.add(trimmed);
      try {
        const encoded = encodeURIComponent(val);
        if (encoded.length >= 4) secretSet.add(encoded);
        const encodedTrimmed = encodeURIComponent(trimmed);
        if (encodedTrimmed.length >= 4) secretSet.add(encodedTrimmed);
      } catch {
        // Ignore URI encoding issues on lone surrogates
      }
    }
  }

  // Sort longest first so partial substrings don't break longer secret redaction
  const secretValues = [...secretSet].sort((a, b) => b.length - a.length);

  for (const secret of secretValues) {
    if (!secret) continue;
    out = out.split(secret).join('[REDACTED]');
  }
  return out;
}
