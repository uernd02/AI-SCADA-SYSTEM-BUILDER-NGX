// Content-addressed disk store for Component Library binary assets.
// Layout: <dataDir>/component-assets/{3d,2d,thumb}/<sha256>.{glb,svg,png|jpg|webp}
// Strictly enforces SHA-256 validation and directory containment (zero path traversal).

import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { createHttpError } from '../../_core/httpUtils.mjs';
import { assertValidAssetKind, assertValidSha256 } from '../domain/validators.mjs';

const DEFAULT_EXT_BY_KIND = Object.freeze({
  '3d': 'glb',
  '2d': 'svg',
  thumb: 'png',
});

const ALLOWED_EXT_BY_KIND = Object.freeze({
  '3d': new Set(['glb']),
  '2d': new Set(['svg']),
  thumb: new Set(['png', 'jpg', 'webp']),
});

function assertSafeExt(kind, ext) {
  const normalized = String(ext || DEFAULT_EXT_BY_KIND[kind] || '').trim().toLowerCase().replace(/^\./, '');
  if (!ALLOWED_EXT_BY_KIND[kind]?.has(normalized)) {
    throw createHttpError(400, `Unsupported file extension "${normalized}" for asset kind "${kind}".`, {
      code: 'INVALID_ASSET_EXT',
    });
  }
  return normalized;
}

/**
 * Compute lowercase hex SHA-256 digest of a Buffer or string.
 *
 * @param {Buffer | Uint8Array | string} data
 * @returns {string}
 */
export function computeSha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * Create a content-addressed disk store under <dataDir>/component-assets.
 *
 * @param {{ dataDir: string }} options
 */
export function createAssetStore({ dataDir }) {
  const rootDir = path.resolve(dataDir, 'component-assets');
  const kindDirs = Object.freeze({
    '3d': path.join(rootDir, '3d'),
    '2d': path.join(rootDir, '2d'),
    thumb: path.join(rootDir, 'thumb'),
  });

  for (const dir of Object.values(kindDirs)) {
    mkdirSync(dir, { recursive: true });
  }

  /**
   * Resolve and strictly verify a blob path inside the expected kind directory.
   *
   * @param {'3d' | '2d' | 'thumb'} rawKind
   * @param {string} rawSha
   * @param {string} [rawExt]
   * @returns {string}
   */
  function resolveBlobPath(rawKind, rawSha, rawExt) {
    const kind = assertValidAssetKind(rawKind);
    const sha256 = assertValidSha256(rawSha);
    const ext = assertSafeExt(kind, rawExt);
    const baseDir = kindDirs[kind];
    const resolved = path.resolve(baseDir, `${sha256}.${ext}`);
    const expectedPrefix = `${baseDir}${path.sep}`;
    if (!resolved.startsWith(expectedPrefix)) {
      throw createHttpError(400, 'Resolved asset path escapes asset directory.', {
        code: 'INVALID_ASSET_PATH',
      });
    }
    return resolved;
  }

  /**
   * Write a binary buffer to the content-addressed store atomically.
   * Deduplicates automatically by SHA-256.
   *
   * @param {'3d' | '2d' | 'thumb'} rawKind
   * @param {Buffer | Uint8Array | string} data
   * @param {{ ext?: string }} [options]
   */
  function putBlob(rawKind, data, { ext } = {}) {
    const kind = assertValidAssetKind(rawKind);
    const buf = Buffer.isBuffer(data)
      ? data
      : (data instanceof Uint8Array ? Buffer.from(data) : Buffer.from(String(data), 'utf8'));
    const safeExt = assertSafeExt(kind, ext);
    const sha256 = computeSha256(buf);
    const filePath = resolveBlobPath(kind, sha256, safeExt);

    if (existsSync(filePath)) {
      return {
        kind,
        sha256,
        ext: safeExt,
        byteLength: buf.length,
        filePath,
        existed: true,
      };
    }

    mkdirSync(kindDirs[kind], { recursive: true });
    const tmpPath = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    try {
      writeFileSync(tmpPath, buf);
      renameSync(tmpPath, filePath);
    } catch (err) {
      try {
        if (existsSync(tmpPath)) unlinkSync(tmpPath);
      } catch {
        // Ignore temp file cleanup error.
      }
      throw err;
    }

    return {
      kind,
      sha256,
      ext: safeExt,
      byteLength: buf.length,
      filePath,
      existed: false,
    };
  }

  /**
   * Read a stored blob by kind & sha256. Returns null if not found on disk.
   *
   * @param {'3d' | '2d' | 'thumb'} rawKind
   * @param {string} rawSha
   * @param {string} [rawExt]
   */
  function readBlob(rawKind, rawSha, rawExt) {
    const kind = assertValidAssetKind(rawKind);
    const sha256 = assertValidSha256(rawSha);
    const candidates = rawExt ? [assertSafeExt(kind, rawExt)] : [...ALLOWED_EXT_BY_KIND[kind]];

    for (const ext of candidates) {
      const filePath = resolveBlobPath(kind, sha256, ext);
      if (existsSync(filePath)) {
        const buffer = readFileSync(filePath);
        return {
          kind,
          sha256,
          ext,
          byteLength: buffer.length,
          filePath,
          buffer,
        };
      }
    }
    return null;
  }

  /**
   * Check whether a blob file exists on disk.
   */
  function existsBlob(rawKind, rawSha, rawExt) {
    const kind = assertValidAssetKind(rawKind);
    const sha256 = assertValidSha256(rawSha);
    const candidates = rawExt ? [assertSafeExt(kind, rawExt)] : [...ALLOWED_EXT_BY_KIND[kind]];
    return candidates.some((ext) => existsSync(resolveBlobPath(kind, sha256, ext)));
  }

  /**
   * Delete an orphaned blob file from disk if it exists.
   *
   * @param {'3d' | '2d' | 'thumb'} rawKind
   * @param {string} rawSha
   * @param {string} [rawExt]
   * @returns {boolean}
   */
  function deleteBlobIfExists(rawKind, rawSha, rawExt) {
    const kind = assertValidAssetKind(rawKind);
    const sha256 = assertValidSha256(rawSha);
    const candidates = rawExt ? [assertSafeExt(kind, rawExt)] : [...ALLOWED_EXT_BY_KIND[kind]];
    let removed = false;
    for (const ext of candidates) {
      const filePath = resolveBlobPath(kind, sha256, ext);
      if (existsSync(filePath)) {
        try {
          unlinkSync(filePath);
          removed = true;
        } catch {
          // Ignore race condition if already removed.
        }
      }
    }
    return removed;
  }

  return {
    rootDir,
    kindDirs,
    resolveBlobPath,
    putBlob,
    readBlob,
    existsBlob,
    deleteBlobIfExists,
  };
}
