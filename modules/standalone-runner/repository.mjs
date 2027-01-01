// Isolated SQLite Repository + AES-256-GCM Encryption at Rest for Standalone Runner `.env` storage.
// Stores per-project encrypted `.env` maps in `<dataDir>/standalone-runner.sqlite`
// using a dedicated 32-byte key from `STANDALONE_RUNNER_MASTER_KEY` or `<dataDir>/private/standalone-runner.key`.
// Strictly isolated from main runtimeDb and NEVER exported into runnable ZIPs.

import crypto from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const CIPHER_ALG = 'aes-256-gcm';
const IV_BYTES = 12;
const KEY_BYTES = 32;
const HEX_64_RE = /^[0-9a-f]{64}$/i;

function readMasterKeyFile(keyPath) {
  const raw = readFileSync(keyPath);
  const asText = raw.toString('utf8').trim();
  if (HEX_64_RE.test(asText)) {
    return Buffer.from(asText, 'hex');
  }
  if (raw.length === KEY_BYTES) {
    return Buffer.from(raw);
  }
  throw new Error('Corrupted standalone-runner.key: expected 32-byte key.');
}

function loadOrCreateMasterKey(dataDir) {
  const envKeyRaw = process.env.STANDALONE_RUNNER_MASTER_KEY;
  if (typeof envKeyRaw === 'string' && envKeyRaw.trim().length > 0) {
    const trimmed = envKeyRaw.trim();
    if (!HEX_64_RE.test(trimmed)) {
      throw new Error('Invalid STANDALONE_RUNNER_MASTER_KEY: expected 64 hex characters (32 bytes).');
    }
    return Buffer.from(trimmed, 'hex');
  }

  const privateDir = path.join(dataDir, 'private');
  mkdirSync(privateDir, { recursive: true });
  if (process.platform !== 'win32') {
    try { chmodSync(privateDir, 0o700); } catch {}
  }

  const keyPath = path.join(privateDir, 'standalone-runner.key');
  if (existsSync(keyPath)) {
    return readMasterKeyFile(keyPath);
  }

  // Atomic creation via temp file + renameSync (prevents empty-file race on concurrent startup)
  const keyBuf = crypto.randomBytes(KEY_BYTES);
  const tmpPath = path.join(
    privateDir,
    `standalone-runner.key.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`,
  );

  try {
    writeFileSync(tmpPath, `${keyBuf.toString('hex')}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    if (process.platform !== 'win32') {
      try { chmodSync(tmpPath, 0o600); } catch {}
    }
    if (existsSync(keyPath)) {
      try { unlinkSync(tmpPath); } catch {}
      keyBuf.fill(0);
      return readMasterKeyFile(keyPath);
    }
    renameSync(tmpPath, keyPath);
  } catch (err) {
    try { unlinkSync(tmpPath); } catch {}
    if (existsSync(keyPath)) {
      keyBuf.fill(0);
      return readMasterKeyFile(keyPath);
    }
    keyBuf.fill(0);
    throw err;
  }

  if (process.platform !== 'win32') {
    try { chmodSync(keyPath, 0o600); } catch {}
  }
  return keyBuf;
}

function encryptEnvPayload(keyBuf, projectId, envMap) {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(CIPHER_ALG, keyBuf, iv);
  cipher.setAAD(Buffer.from(String(projectId), 'utf8'));
  const plaintext = Buffer.from(JSON.stringify(envMap || {}), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  plaintext.fill(0);
  return {
    ciphertext: ciphertext.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
  };
}

function decryptEnvPayload(keyBuf, projectId, { ciphertext, iv, tag }) {
  try {
    const decipher = crypto.createDecipheriv(CIPHER_ALG, keyBuf, Buffer.from(iv, 'base64'));
    decipher.setAAD(Buffer.from(String(projectId), 'utf8'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(ciphertext, 'base64')),
      decipher.final(),
    ]);
    const parsed = JSON.parse(decrypted.toString('utf8'));
    decrypted.fill(0);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (err) {
    const decErr = new Error(
      `Failed to decrypt saved standalone environment for project "${projectId}". Re-enter and save settings to recover.`,
    );
    decErr.code = 'ENV_DECRYPT_FAILED';
    decErr.cause = err;
    throw decErr;
  }
}

/**
 * Create the isolated SQLite + AES-256-GCM repository for Standalone Runner.
 *
 * @param {{ dataDir: string }} options
 */
export function createStandaloneRunnerRepository({ dataDir } = {}) {
  if (!dataDir || typeof dataDir !== 'string') {
    throw new Error('createStandaloneRunnerRepository requires dataDir.');
  }

  const resolvedDataDir = path.resolve(dataDir);
  mkdirSync(resolvedDataDir, { recursive: true });

  const masterKey = loadOrCreateMasterKey(resolvedDataDir);
  const dbPath = path.join(resolvedDataDir, 'standalone-runner.sqlite');
  const db = new DatabaseSync(dbPath);

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS standalone_project_env (
      project_id TEXT PRIMARY KEY,
      env_ciphertext TEXT NOT NULL,
      env_iv TEXT NOT NULL,
      env_tag TEXT NOT NULL,
      updated_by TEXT,
      updated_at TEXT NOT NULL
    );
  `);

  const selectStmt = db.prepare(`
    SELECT project_id, env_ciphertext, env_iv, env_tag, updated_by, updated_at
    FROM standalone_project_env
    WHERE project_id = ?
  `);

  const upsertStmt = db.prepare(`
    INSERT INTO standalone_project_env (
      project_id, env_ciphertext, env_iv, env_tag, updated_by, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_id) DO UPDATE SET
      env_ciphertext = excluded.env_ciphertext,
      env_iv = excluded.env_iv,
      env_tag = excluded.env_tag,
      updated_by = excluded.updated_by,
      updated_at = excluded.updated_at
  `);

  const deleteStmt = db.prepare(`
    DELETE FROM standalone_project_env
    WHERE project_id = ?
  `);

  let closed = false;

  /**
   * Retrieve and decrypt saved `.env` map for a project.
   * Throws an Error with `err.code = 'ENV_DECRYPT_FAILED'` if ciphertext cannot be decrypted.
   *
   * @param {string} projectId
   * @returns {{ env: Record<string, string>, updatedAt: string, updatedBy: string | null } | null}
   */
  function getProjectEnv(projectId) {
    if (closed) throw new Error('Standalone runner repository is closed.');
    const pid = String(projectId || '').trim();
    if (!pid) return null;
    const row = selectStmt.get(pid);
    if (!row) return null;

    const env = decryptEnvPayload(masterKey, pid, {
      ciphertext: row.env_ciphertext,
      iv: row.env_iv,
      tag: row.env_tag,
    });

    return {
      env,
      updatedAt: String(row.updated_at || ''),
      updatedBy: row.updated_by ? String(row.updated_by) : null,
    };
  }

  /**
   * Encrypt and persist a project's `.env` map.
   *
   * @param {string} projectId
   * @param {Record<string, string>} envMap
   * @param {string} [actor='admin']
   * @returns {{ projectId: string, updatedAt: string, updatedBy: string }}
   */
  function saveProjectEnv(projectId, envMap, actor = 'admin') {
    if (closed) throw new Error('Standalone runner repository is closed.');
    const pid = String(projectId || '').trim();
    if (!pid) throw new Error('projectId is required.');

    const updatedAt = new Date().toISOString();
    const updatedBy = String(actor || 'admin').trim().slice(0, 120) || 'admin';
    const encrypted = encryptEnvPayload(masterKey, pid, envMap);

    upsertStmt.run(
      pid,
      encrypted.ciphertext,
      encrypted.iv,
      encrypted.tag,
      updatedBy,
      updatedAt,
    );

    return { projectId: pid, updatedAt, updatedBy };
  }

  /**
   * Delete saved `.env` record for a project.
   *
   * @param {string} projectId
   * @returns {{ deleted: boolean }}
   */
  function deleteProjectEnv(projectId) {
    if (closed) throw new Error('Standalone runner repository is closed.');
    const pid = String(projectId || '').trim();
    if (!pid) return { deleted: false };
    const info = deleteStmt.run(pid);
    return { deleted: Number(info?.changes || 0) > 0 };
  }

  /**
   * Zeroize in-memory master key and close SQLite handle cleanly.
   */
  function close() {
    if (closed) return;
    closed = true;
    try {
      masterKey.fill(0);
    } catch {
      // Ignore zeroization errors during shutdown.
    }
    try {
      db.close();
    } catch {
      // Ignore close errors during shutdown.
    }
  }

  return {
    getProjectEnv,
    saveProjectEnv,
    deleteProjectEnv,
    close,
  };
}
