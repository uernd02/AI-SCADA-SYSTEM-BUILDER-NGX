// Protocol Installer Module — SQLite + Disk Protocol Storage Adapter (Infrastructure Layer)
// Parameterized SQLite transactions + atomic temp-file rename + runtime hot-reload hook.

import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  LAN_SYNC_COMPAT_FILENAME_RE,
  SAFE_CANONICAL_FILENAME_RE,
} from '../domain/contracts.mjs';
import {
  ProtocolInstallDomainError,
  ProtocolValidationError,
} from '../domain/errors.mjs';
import { assertProtocolStoragePort } from '../ports/protocolStoragePort.mjs';

const BUILTIN_SIGNED_REGISTRATION_IDS = Object.freeze(
  new Set(['modbus-tcp', 'mqtt', 'siemens-s7'])
);

function resolvePublisherFromRow(manifestText, publicKey) {
  let parsed = null;
  try {
    parsed = typeof manifestText === 'string' ? JSON.parse(manifestText) : manifestText;
  } catch {
    return null;
  }
  if (typeof parsed?.publisher === 'string' && parsed.publisher.trim()) {
    return parsed.publisher.trim();
  }
  // Builtin signed registrations strip `publisher` into `registration` before storing manifest JSON.
  if (
    publicKey &&
    parsed?.format === 'ngx.protocol-package/v1' &&
    BUILTIN_SIGNED_REGISTRATION_IDS.has(parsed?.protocolId)
  ) {
    return `ngx-${parsed.protocolId}`;
  }
  return null;
}

/**
 * Create the concrete ProtocolStoragePort adapter backed by MERGE's SQLite catalog & packagesDir.
 *
 * @param {{ getCatalogDb: () => any, packagesDir: string, onReloadProtocols?: (() => Promise<any> | any) | null }} options
 */
export function createSqliteProtocolStorageAdapter({
  getCatalogDb,
  packagesDir,
  onReloadProtocols = null,
} = {}) {
  if (typeof getCatalogDb !== 'function') {
    throw new TypeError('createSqliteProtocolStorageAdapter requires a getCatalogDb() function.');
  }
  if (typeof packagesDir !== 'string' || !packagesDir.trim()) {
    throw new TypeError('createSqliteProtocolStorageAdapter requires a non-empty packagesDir path.');
  }

  const resolvedPackagesDir = path.resolve(packagesDir);

  function requireDb() {
    const db = getCatalogDb();
    if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
      throw new ProtocolInstallDomainError('Catalog SQLite database is unavailable.', {
        status: 503,
        code: 'CATALOG_DB_UNAVAILABLE',
      });
    }
    return db;
  }

  function resolveSafePackagePath(fileName) {
    if (
      typeof fileName !== 'string' ||
      fileName.includes('..') ||
      !SAFE_CANONICAL_FILENAME_RE.test(fileName) ||
      !LAN_SYNC_COMPAT_FILENAME_RE.test(fileName)
    ) {
      throw new ProtocolValidationError('Unsafe protocol package filename rejected.', {
        code: 'UNSAFE_FILENAME',
      });
    }
    const target = path.resolve(resolvedPackagesDir, fileName);
    if (!target.startsWith(resolvedPackagesDir + path.sep)) {
      throw new ProtocolValidationError('Path traversal blocked while resolving protocol package path.', {
        code: 'PATH_TRAVERSAL_BLOCKED',
      });
    }
    return target;
  }

  const adapter = {
    listInstalledVersions(adapterId) {
      const db = requireDb();
      const rows = db
        .prepare(`
          SELECT
            p.version AS version,
            p.manifest AS manifest,
            a.sha256 AS sha256,
            a.public_key AS public_key
          FROM ngx_protocol_packages p
          LEFT JOIN ngx_driver_artifacts a
            ON a.adapter_id = p.adapter_id AND a.version = p.version
          WHERE p.adapter_id = ?
          ORDER BY p.registered_at ASC, p.version ASC
        `)
        .all(String(adapterId || ''));

      return rows.map((row) => ({
        version: row.version,
        sha256: row.sha256 ?? null,
        public_key: row.public_key ?? null,
        publisher: resolvePublisherFromRow(row.manifest, row.public_key),
      }));
    },

    saveInstalledPackage({ verified, archiveBytes, fileName }) {
      const targetPath = resolveSafePackagePath(fileName);
      const db = requireDb();

      const storedManifest = verified.registration ?? verified.manifest;
      const details = verified.details || {};
      const displayName = String(storedManifest.displayName || '').trim();
      const protocolCode = String(details.code || '').trim();
      const protocolFamily = String(details.family || details.code || '').trim();
      const adapterId = String(storedManifest.protocolId || '').trim();
      const version = String(storedManifest.version || '').trim();
      const manifestJson = JSON.stringify(storedManifest);
      const archiveBuf = Buffer.isBuffer(archiveBytes) ? archiveBytes : Buffer.from(archiveBytes);
      const now = new Date().toISOString();

      fs.mkdirSync(resolvedPackagesDir, { recursive: true });

      // Check if an identical verified archive (matching SHA-256) already exists in packagesDir
      // to avoid writing duplicate files (e.g. shipped `bacnet.ngxdriver` vs `bacnet-1.0.0.ngxdriver`).
      let existingIdenticalFile = null;
      try {
        const entries = fs.readdirSync(resolvedPackagesDir);
        for (const entry of entries) {
          if (!entry.toLowerCase().endsWith('.ngxdriver')) continue;
          const full = path.resolve(resolvedPackagesDir, entry);
          if (!full.startsWith(resolvedPackagesDir + path.sep)) continue;
          const st = fs.statSync(full);
          if (!st.isFile() || st.size !== archiveBuf.length) continue;
          const sha = createHash('sha256').update(fs.readFileSync(full)).digest('hex');
          if (sha === verified.sha256) {
            existingIdenticalFile = { fileName: entry, targetPath: full };
            break;
          }
        }
      } catch {
        existingIdenticalFile = null;
      }

      const tmpName = `.${fileName}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
      const tmpPath = path.resolve(resolvedPackagesDir, tmpName);
      const backupName = `.${fileName}.${process.pid}.${randomBytes(6).toString('hex')}.bak`;
      const backupPath = path.resolve(resolvedPackagesDir, backupName);
      if (
        !tmpPath.startsWith(resolvedPackagesDir + path.sep) ||
        !backupPath.startsWith(resolvedPackagesDir + path.sep)
      ) {
        throw new ProtocolValidationError('Path traversal blocked while preparing temporary file.', {
          code: 'PATH_TRAVERSAL_BLOCKED',
        });
      }

      let txOpen = false;
      let tmpWritten = false;
      let backupCreated = false;
      let targetPromoted = false;
      try {
        // 1. Stage archive bytes to a unique temp file unless an identical archive is already on disk.
        if (!existingIdenticalFile) {
          fs.writeFileSync(tmpPath, archiveBuf);
          tmpWritten = true;
        }

        // 2. Atomically upsert protocols -> ngx_protocol_packages -> ngx_driver_artifacts.
        db.exec('BEGIN');
        txOpen = true;

        db.prepare(`
          INSERT INTO protocols (code, name, protocol_family, is_active, created_at, updated_at)
          VALUES (?, ?, ?, 1, ?, ?)
          ON CONFLICT(code) DO UPDATE SET
            name = excluded.name,
            protocol_family = excluded.protocol_family,
            is_active = 1,
            updated_at = excluded.updated_at
        `).run(protocolCode, displayName, protocolFamily, now, now);

        const protoRow = db
          .prepare('SELECT id FROM protocols WHERE code = ?')
          .get(protocolCode);

        if (!protoRow || protoRow.id === undefined || protoRow.id === null) {
          throw new Error(`Failed to resolve protocol catalog row for code "${protocolCode}".`);
        }

        db.prepare(`
          INSERT INTO ngx_protocol_packages (
            protocol_id, version, adapter_id, manifest, selectable, registered_at
          )
          VALUES (?, ?, ?, ?, 1, ?)
          ON CONFLICT(protocol_id, version) DO UPDATE SET
            adapter_id = excluded.adapter_id,
            manifest = excluded.manifest,
            selectable = 1,
            registered_at = excluded.registered_at
        `).run(protoRow.id, version, adapterId, manifestJson, now);

        db.prepare(`
          INSERT INTO ngx_driver_artifacts (
            adapter_id, version, archive, sha256, public_key
          )
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(adapter_id, version) DO UPDATE SET
            archive = excluded.archive,
            sha256 = excluded.sha256,
            public_key = excluded.public_key
        `).run(adapterId, version, archiveBuf, verified.sha256, verified.publicKey);

        // 3. Promote staged temp file BEFORE SQLite COMMIT (with backup for rollback safety).
        if (!existingIdenticalFile) {
          if (fs.existsSync(targetPath)) {
            fs.copyFileSync(targetPath, backupPath);
            backupCreated = true;
          }
          fs.renameSync(tmpPath, targetPath);
          tmpWritten = false;
          targetPromoted = true;
        }

        db.exec('COMMIT');
        txOpen = false;

        if (backupCreated) {
          try {
            if (fs.existsSync(backupPath)) fs.unlinkSync(backupPath);
          } catch {
            // Best-effort cleanup of backup file after successful commit.
          }
          backupCreated = false;
        }

        return {
          protocolCatalogId: protoRow.id,
          adapterId,
          version,
          fileName: existingIdenticalFile ? existingIdenticalFile.fileName : fileName,
          targetPath: existingIdenticalFile ? existingIdenticalFile.targetPath : targetPath,
        };
      } catch (err) {
        if (txOpen) {
          try {
            db.exec('ROLLBACK');
          } catch {
            // Ignore secondary rollback error to preserve root cause.
          }
        }
        if (targetPromoted) {
          try {
            if (backupCreated && fs.existsSync(backupPath)) {
              fs.renameSync(backupPath, targetPath);
              backupCreated = false;
            } else if (fs.existsSync(targetPath)) {
              fs.unlinkSync(targetPath);
            }
          } catch {
            // Ignore rollback filesystem cleanup error to preserve root cause.
          }
        }
        if (backupCreated) {
          try {
            if (fs.existsSync(backupPath)) fs.unlinkSync(backupPath);
          } catch {
            // Ignore backup cleanup error.
          }
        }
        if (tmpWritten) {
          try {
            if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
          } catch {
            // Ignore temp cleanup error.
          }
        }
        throw err;
      }
    },

    async reloadRuntimeProtocols() {
      if (typeof onReloadProtocols === 'function') {
        await onReloadProtocols();
      }
    },
  };

  return assertProtocolStoragePort(adapter);
}
