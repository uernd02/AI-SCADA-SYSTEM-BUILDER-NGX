// Encrypted SQLite Repository Adapter for Mother System License Manager.
// Stores:
//   1. License Server Base URL & AES-256-GCM encrypted Admin Bearer Token (key isolated in data/private/)
//   2. Hardened Windows Installer build ledger (`installer_builds`) for safe artifact downloads.
// NEVER stores vendor PQC private keys!

import { execFileSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const KEY_FILENAME = 'ngx-license-manager.key';
const KEY_DPAPI_FILENAME = 'ngx-license-manager.key.dpapi';
const KEY_DPAPI_SCOPE = 'ngx-license-manager-machine-key';
const KEY_DPAPI_BINDING = 'ngx-license-manager-key-v1';
const DB_FILENAME = 'ngx-license-manager.sqlite';
const AAD_TOKEN_CTX = Buffer.from('NGX-SCADA-LICMGR-TOKEN-V1', 'utf8');

const __cfgRepoDir = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT_GUESS = path.resolve(__cfgRepoDir, '..', '..', '..');
let cachedNativeDpapi = undefined;

function tryLoadNativeDpapi() {
  if (cachedNativeDpapi !== undefined) return cachedNativeDpapi;
  if (process.platform !== 'win32') {
    cachedNativeDpapi = null;
    return null;
  }
  const candidates = [
    process.env.NGX_NATIVE_ENFORCER_PATH,
    path.join(REPO_ROOT_GUESS, 'native', 'ngx-license-enforcer', 'dist', 'ngx-license-enforcer.win32-x64-msvc.node'),
    path.join(process.cwd(), 'native', 'ngx-license-enforcer', 'dist', 'ngx-license-enforcer.win32-x64-msvc.node'),
  ].filter(Boolean);
  const req = createRequire(import.meta.url);
  for (const candidate of candidates) {
    try {
      if (!existsSync(candidate)) continue;
      const addon = req(candidate);
      if (typeof addon?.dpapiProtectJson === 'function' && typeof addon?.dpapiUnprotectJson === 'function') {
        cachedNativeDpapi = addon;
        return addon;
      }
    } catch {}
  }
  cachedNativeDpapi = null;
  return null;
}

function restrictPathPermissions(targetPath, isDir = false) {
  try {
    chmodSync(targetPath, isDir ? 0o700 : 0o600);
  } catch {}
  if (process.platform === 'win32') {
    try {
      const userName = process.env.USERDOMAIN && process.env.USERNAME
        ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}`
        : process.env.USERNAME;
      if (userName && /^[A-Za-z0-9._\\\- ]{1,128}$/.test(userName)) {
        const grantSpec = isDir ? `${userName}:(OI)(CI)F` : `${userName}:F`;
        execFileSync('icacls', [targetPath, '/inheritance:r', '/grant:r', grantSpec], {
          shell: false,
          stdio: 'ignore',
          timeout: 3000,
          windowsHide: true,
        });
      }
    } catch {}
  }
}

function atomicWritePrivateFile(targetPath, content) {
  const tmpPath = `${targetPath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(tmpPath, content, { mode: 0o600 });
  restrictPathPermissions(tmpPath, false);
  renameSync(tmpPath, targetPath);
  restrictPathPermissions(targetPath, false);
}

function secureShredFile(targetPath) {
  try {
    if (!existsSync(targetPath)) return;
    const size = Math.max(1, statSync(targetPath).size);
    const fd = openSync(targetPath, 'r+');
    try {
      writeSync(fd, Buffer.alloc(size, 0), 0, size, 0);
    } finally {
      closeSync(fd);
    }
    unlinkSync(targetPath);
  } catch {
    try { unlinkSync(targetPath); } catch {}
  }
}

function ensureMachineEncryptionKey(dataDir) {
  const privateDir = path.join(path.resolve(dataDir), 'private');
  mkdirSync(privateDir, { recursive: true, mode: 0o700 });
  restrictPathPermissions(privateDir, true);

  const dpapiPath = path.join(privateDir, KEY_DPAPI_FILENAME);
  const legacyPath = path.join(privateDir, KEY_FILENAME);
  const addon = tryLoadNativeDpapi();

  // 1. Prefer DPAPI-sealed key on Windows
  if (addon && existsSync(dpapiPath)) {
    const rawSealed = readFileSync(dpapiPath, 'utf8').trim();
    const res = JSON.parse(addon.dpapiUnprotectJson(JSON.stringify({
      ciphertextB64: rawSealed,
      scopeLabel: KEY_DPAPI_SCOPE,
      extraBinding: KEY_DPAPI_BINDING,
    })));
    if (typeof res?.plaintextB64 === 'string' && res.plaintextB64) {
      const buf = Buffer.from(res.plaintextB64, 'base64');
      if (buf.length === 32) {
        if (existsSync(legacyPath)) secureShredFile(legacyPath);
        return buf;
      }
    }
    throw new Error('Failed to unseal DPAPI-protected ngx-license-manager.key.dpapi.');
  }

  // 2. Auto-migrate & securely shred legacy plaintext key if present
  if (existsSync(legacyPath)) {
    const raw = readFileSync(legacyPath, 'utf8').trim();
    const buf = Buffer.from(raw, 'hex');
    if (buf.length === 32) {
      if (addon) {
        const res = JSON.parse(addon.dpapiProtectJson(JSON.stringify({
          plaintextB64: buf.toString('base64'),
          scopeLabel: KEY_DPAPI_SCOPE,
          extraBinding: KEY_DPAPI_BINDING,
          machineScope: false,
        })));
        if (typeof res?.ciphertextB64 === 'string' && res.ciphertextB64) {
          atomicWritePrivateFile(dpapiPath, res.ciphertextB64);
          secureShredFile(legacyPath);
          return buf;
        }
      }
      restrictPathPermissions(legacyPath, false);
      return buf;
    }
  }

  // 3. Mint fresh 256-bit machine key sealed with DPAPI (Windows) or owner-only file (non-Windows)
  const fresh = randomBytes(32);
  if (addon) {
    const res = JSON.parse(addon.dpapiProtectJson(JSON.stringify({
      plaintextB64: fresh.toString('base64'),
      scopeLabel: KEY_DPAPI_SCOPE,
      extraBinding: KEY_DPAPI_BINDING,
      machineScope: false,
    })));
    if (typeof res?.ciphertextB64 === 'string' && res.ciphertextB64) {
      atomicWritePrivateFile(dpapiPath, res.ciphertextB64);
      return fresh;
    }
  }
  atomicWritePrivateFile(legacyPath, fresh.toString('hex'));
  return fresh;
}

function encryptSecret(plaintext, keyBuf) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyBuf, iv, { authTagLength: 16 });
  cipher.setAAD(AAD_TOKEN_CTX);
  const ct = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({
    v: 1,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ct: ct.toString('base64'),
  });
}

function decryptSecret(encodedJson, keyBuf) {
  if (!encodedJson) return '';
  const parsed = JSON.parse(encodedJson);
  const iv = Buffer.from(parsed.iv, 'base64');
  const tag = Buffer.from(parsed.tag, 'base64');
  const ct = Buffer.from(parsed.ct, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', keyBuf, iv, { authTagLength: 16 });
  decipher.setAAD(AAD_TOKEN_CTX);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}

export function createLicenseManagerRepository({ dataDir }) {
  if (!dataDir) {
    throw new Error('createLicenseManagerRepository requires dataDir.');
  }
  const resolvedDataDir = path.resolve(dataDir);
  mkdirSync(resolvedDataDir, { recursive: true });

  const encKey = ensureMachineEncryptionKey(resolvedDataDir);
  const dbPath = path.join(resolvedDataDir, DB_FILENAME);
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS license_server_config (
      id                  INTEGER PRIMARY KEY CHECK (id = 1),
      server_url          TEXT NOT NULL DEFAULT '',
      allow_insecure_http INTEGER NOT NULL DEFAULT 0,
      encrypted_token     TEXT NOT NULL DEFAULT '',
      token_masked        TEXT NOT NULL DEFAULT '',
      token_updated_at    TEXT,
      updated_by          TEXT NOT NULL DEFAULT '',
      updated_at          TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS installer_builds (
      build_id            TEXT PRIMARY KEY,
      project_id          TEXT NOT NULL,
      project_name        TEXT NOT NULL,
      version             TEXT NOT NULL,
      publisher           TEXT NOT NULL,
      export_mode         TEXT NOT NULL,
      signing_key_id      TEXT NOT NULL,
      file_count          INTEGER NOT NULL,
      installer_filename  TEXT NOT NULL,
      installer_bytes     INTEGER NOT NULL,
      installer_sha256    TEXT NOT NULL,
      bundle_filename     TEXT NOT NULL,
      bundle_bytes        INTEGER NOT NULL,
      bundle_sha256       TEXT NOT NULL,
      wxs_filename        TEXT NOT NULL,
      artifact_dir        TEXT NOT NULL,
      rust_verified       INTEGER NOT NULL DEFAULT 1,
      built_by            TEXT NOT NULL,
      built_at            TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_installer_builds_project
      ON installer_builds(project_id, built_at DESC);
  `);

  function getStoredConfig() {
    const row = db.prepare(`
      SELECT server_url, allow_insecure_http, encrypted_token, token_masked, token_updated_at, updated_by, updated_at
      FROM license_server_config
      WHERE id = 1
    `).get();
    if (!row) return null;
    let adminApiToken = '';
    let decryptError = false;
    if (row.encrypted_token) {
      try {
        adminApiToken = decryptSecret(row.encrypted_token, encKey);
      } catch {
        decryptError = true;
        adminApiToken = '';
      }
    }
    return {
      licenseServerUrl: row.server_url || '',
      allowInsecureHttp: Boolean(row.allow_insecure_http),
      adminApiToken,
      tokenMasked: row.token_masked || '',
      tokenUpdatedAt: row.token_updated_at || null,
      updatedBy: row.updated_by || '',
      updatedAt: row.updated_at || null,
      decryptError,
    };
  }

  function saveConfig({
    licenseServerUrl,
    allowInsecureHttp = false,
    adminApiToken = null,
    tokenMasked = null,
    clearToken = false,
    actor = 'admin',
    nowIso = new Date().toISOString(),
  }) {
    const existing = db.prepare(`
      SELECT encrypted_token, token_masked, token_updated_at
      FROM license_server_config
      WHERE id = 1
    `).get();

    let encryptedToken = existing?.encrypted_token || '';
    let finalMasked = existing?.token_masked || '';
    let tokenUpdatedAt = existing?.token_updated_at || null;

    if (clearToken) {
      encryptedToken = '';
      finalMasked = '';
      tokenUpdatedAt = nowIso;
    } else if (typeof adminApiToken === 'string' && adminApiToken.length > 0) {
      encryptedToken = encryptSecret(adminApiToken, encKey);
      finalMasked = tokenMasked || `••••••••${adminApiToken.slice(-4)}`;
      tokenUpdatedAt = nowIso;
    }

    db.prepare(`
      INSERT INTO license_server_config (
        id, server_url, allow_insecure_http, encrypted_token, token_masked, token_updated_at, updated_by, updated_at
      ) VALUES (1, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        server_url = excluded.server_url,
        allow_insecure_http = excluded.allow_insecure_http,
        encrypted_token = excluded.encrypted_token,
        token_masked = excluded.token_masked,
        token_updated_at = excluded.token_updated_at,
        updated_by = excluded.updated_by,
        updated_at = excluded.updated_at
    `).run(
      licenseServerUrl,
      allowInsecureHttp ? 1 : 0,
      encryptedToken,
      finalMasked,
      tokenUpdatedAt,
      actor,
      nowIso
    );

    return getStoredConfig();
  }

  function recordInstallerBuild(rec) {
    db.prepare(`
      INSERT INTO installer_builds (
        build_id, project_id, project_name, version, publisher, export_mode,
        signing_key_id, file_count, installer_filename, installer_bytes, installer_sha256,
        bundle_filename, bundle_bytes, bundle_sha256, wxs_filename, artifact_dir,
        rust_verified, built_by, built_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      rec.buildId,
      rec.projectId,
      rec.projectName,
      rec.version,
      rec.publisher,
      rec.exportMode,
      rec.signingKeyId,
      rec.fileCount,
      rec.installerFilename,
      rec.installerBytes,
      rec.installerSha256,
      rec.bundleFilename,
      rec.bundleBytes,
      rec.bundleSha256,
      rec.wxsFilename,
      rec.artifactDir,
      rec.rustVerified ? 1 : 0,
      rec.builtBy,
      rec.builtAt
    );
    return getInstallerBuild(rec.buildId);
  }

  function mapBuildRow(row) {
    if (!row) return null;
    return {
      buildId: row.build_id,
      projectId: row.project_id,
      projectName: row.project_name,
      version: row.version,
      publisher: row.publisher,
      exportMode: row.export_mode,
      signingKeyId: row.signing_key_id,
      fileCount: Number(row.file_count),
      installerFilename: row.installer_filename,
      installerBytes: Number(row.installer_bytes),
      installerSha256: row.installer_sha256,
      bundleFilename: row.bundle_filename,
      bundleBytes: Number(row.bundle_bytes),
      bundleSha256: row.bundle_sha256,
      wxsFilename: row.wxs_filename,
      artifactDir: row.artifact_dir,
      rustVerified: Boolean(row.rust_verified),
      builtBy: row.built_by,
      builtAt: row.built_at,
    };
  }

  function getInstallerBuild(buildId) {
    const row = db.prepare('SELECT * FROM installer_builds WHERE build_id = ?').get(buildId);
    return mapBuildRow(row);
  }

  function listInstallerBuilds({ projectId = null, limit = 50 } = {}) {
    const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
    const rows = projectId
      ? db.prepare('SELECT * FROM installer_builds WHERE project_id = ? ORDER BY built_at DESC LIMIT ?').all(projectId, safeLimit)
      : db.prepare('SELECT * FROM installer_builds ORDER BY built_at DESC LIMIT ?').all(safeLimit);
    return rows.map(mapBuildRow);
  }

  function close() {
    try {
      encKey.fill(0);
    } catch {
      // ignore
    }
    try {
      db.close();
    } catch {
      // ignore
    }
  }

  return Object.freeze({
    dbPath,
    getStoredConfig,
    saveConfig,
    recordInstallerBuild,
    getInstallerBuild,
    listInstallerBuilds,
    close,
  });
}
