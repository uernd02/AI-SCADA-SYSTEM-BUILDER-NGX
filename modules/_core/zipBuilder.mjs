// Pure Node.js PKZIP archive creator, inspector, and zip-slip-safe extractor.
// Uses ONLY Node.js built-ins (node:zlib, node:fs, node:path). Zero external dependencies.

import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { chmodSync, lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const LOCAL_FILE_HEADER_SIG = 0x04034b50;
const CENTRAL_DIR_HEADER_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const UTF8_FLAG = 0x0800;
const DEFAULT_MAX_ENTRY_BYTES = 64 * 1024 * 1024; // 64 MiB
const DEFAULT_MAX_TOTAL_BYTES = 256 * 1024 * 1024; // 256 MiB
const WIN_RESERVED_DEVICE_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;

const STORE_EXTENSIONS = new Set([
  '.ngxdriver',
  '.zip',
  '.gz',
  '.tgz',
  '.bz2',
  '.xz',
  '.7z',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.woff',
  '.woff2',
  '.exe',
  '.dll',
  '.node',
  '.so',
  '.dylib',
  '.mp4',
  '.webm',
  '.glb',
]);

// Standard IEEE 802.3 CRC-32 lookup table
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC32_TABLE[i] = c >>> 0;
}

/**
 * Compute unsigned 32-bit CRC-32 checksum for a Buffer/Uint8Array.
 *
 * @param {Buffer | Uint8Array} buf
 * @returns {number}
 */
export function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Convert a JS Date into MS-DOS time and date 16-bit fields.
 *
 * @param {Date} [date]
 * @returns {{ dosTime: number, dosDate: number }}
 */
function toDosDateTime(date = new Date()) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const year = Math.max(1980, Math.min(2107, d.getFullYear()));
  const month = d.getMonth() + 1;
  const day = d.getDate();
  const hours = d.getHours();
  const minutes = d.getMinutes();
  const seconds = Math.floor(d.getSeconds() / 2);

  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

/**
 * Normalize and validate an archive entry path (forward slashes, no traversal).
 *
 * @param {string} rawName
 * @returns {string}
 */
function normalizeEntryName(rawName) {
  if (typeof rawName !== 'string') {
    throw new TypeError('ZIP entry name must be a string.');
  }
  if (rawName.includes('\0')) {
    throw new Error(`Invalid ZIP entry name containing NUL byte: ${JSON.stringify(rawName)}`);
  }
  const normalized = rawName.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized) {
    throw new Error('ZIP entry name cannot be empty.');
  }
  const segments = normalized.split('/');
  for (const seg of segments) {
    if (seg === '..') {
      throw new Error(`Unsafe ZIP entry path traversal rejected: ${rawName}`);
    }
  }
  return normalized;
}

function shouldUseStore(entryName, dataBuf) {
  if (dataBuf.length === 0) return true;
  const ext = path.extname(entryName).toLowerCase();
  return STORE_EXTENSIONS.has(ext);
}

/**
 * Build a standard PKZIP archive Buffer from an array of entries.
 *
 * @param {Array<{ name: string, data: Buffer | Uint8Array | string, mode?: number, mtime?: Date }>} entries
 * @returns {Buffer}
 */
export function createZipBuffer(entries) {
  if (!Array.isArray(entries)) {
    throw new TypeError('createZipBuffer expects an array of entries.');
  }

  // Deduplicate by normalized name (last entry wins) while preserving order
  const deduped = new Map();
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') {
      throw new TypeError('Each ZIP entry must be an object with { name, data }.');
    }
    const name = normalizeEntryName(entry.name);
    deduped.set(name, { ...entry, name });
  }

  const orderedEntries = [...deduped.values()];
  if (orderedEntries.length > 0xffff) {
    throw new Error(`ZIP entry count (${orderedEntries.length}) exceeds standard PKZIP 16-bit limit (65535).`);
  }

  /** @type {Buffer[]} */
  const localParts = [];
  /** @type {Buffer[]} */
  const centralParts = [];
  let offset = 0;

  for (const entry of orderedEntries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawBuf = Buffer.isBuffer(entry.data)
      ? entry.data
      : entry.data instanceof Uint8Array
        ? Buffer.from(entry.data.buffer, entry.data.byteOffset, entry.data.byteLength)
        : Buffer.from(String(entry.data ?? ''), 'utf8');

    const checksum = crc32(rawBuf);
    const { dosTime, dosDate } = toDosDateTime(entry.mtime);

    let method = 0; // STORE
    let payloadBuf = rawBuf;

    if (!shouldUseStore(entry.name, rawBuf)) {
      const deflated = deflateRawSync(rawBuf, { level: 6 });
      if (deflated.length < rawBuf.length) {
        method = 8; // DEFLATE
        payloadBuf = deflated;
      }
    }

    const isDir = entry.name.endsWith('/');
    const unixMode = Number.isInteger(entry.mode)
      ? entry.mode
      : isDir
        ? 0o040755
        : 0o100644;
    const normalizedUnixMode = (unixMode & 0o170000) ? unixMode : ((isDir ? 0o040000 : 0o100000) | (unixMode & 0o7777));
    const externalAttrs = ((normalizedUnixMode & 0xffff) << 16) >>> 0;

    // Local File Header (30 bytes + filename)
    const lfh = Buffer.allocUnsafe(30);
    lfh.writeUInt32LE(LOCAL_FILE_HEADER_SIG, 0);
    lfh.writeUInt16LE(20, 4); // version needed to extract (2.0)
    lfh.writeUInt16LE(UTF8_FLAG, 6); // general purpose bit flag (UTF-8)
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(dosTime, 10);
    lfh.writeUInt16LE(dosDate, 12);
    lfh.writeUInt32LE(checksum, 14);
    lfh.writeUInt32LE(payloadBuf.length, 18);
    lfh.writeUInt32LE(rawBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28); // extra field length

    localParts.push(lfh, nameBuf, payloadBuf);

    // Central Directory Header (46 bytes + filename)
    const cdh = Buffer.allocUnsafe(46);
    cdh.writeUInt32LE(CENTRAL_DIR_HEADER_SIG, 0);
    cdh.writeUInt16LE(0x0314, 4); // version made by: UNIX (3) + ZIP 2.0 (20)
    cdh.writeUInt16LE(20, 6); // version needed to extract
    cdh.writeUInt16LE(UTF8_FLAG, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(dosTime, 12);
    cdh.writeUInt16LE(dosDate, 14);
    cdh.writeUInt32LE(checksum, 16);
    cdh.writeUInt32LE(payloadBuf.length, 20);
    cdh.writeUInt32LE(rawBuf.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30); // extra length
    cdh.writeUInt16LE(0, 32); // comment length
    cdh.writeUInt16LE(0, 34); // disk number start
    cdh.writeUInt16LE(0, 36); // internal file attrs
    cdh.writeUInt32LE(externalAttrs, 38); // external file attrs
    cdh.writeUInt32LE(offset, 42); // relative offset of local header

    centralParts.push(cdh, nameBuf);

    offset += lfh.length + nameBuf.length + payloadBuf.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.allocUnsafe(22);
  eocd.writeUInt32LE(EOCD_SIG, 0);
  eocd.writeUInt16LE(0, 4); // number of this disk
  eocd.writeUInt16LE(0, 6); // disk where central directory starts
  eocd.writeUInt16LE(orderedEntries.length, 8);
  eocd.writeUInt16LE(orderedEntries.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

function findEocdOffset(zipBuf) {
  if (!Buffer.isBuffer(zipBuf) || zipBuf.length < 22) {
    throw new Error('Invalid ZIP buffer: too small.');
  }
  const minPos = Math.max(0, zipBuf.length - 22 - 0xffff);
  for (let i = zipBuf.length - 22; i >= minPos; i--) {
    if (zipBuf.readUInt32LE(i) === EOCD_SIG) {
      const commentLen = zipBuf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === zipBuf.length) {
        return i;
      }
    }
  }
  throw new Error('Invalid ZIP buffer: End of Central Directory record not found.');
}

/**
 * List entries from a PKZIP buffer by parsing its Central Directory.
 *
 * @param {Buffer | Uint8Array} zipBuffer
 * @returns {Array<{
 *   name: string,
 *   method: number,
 *   crc32: number,
 *   compressedSize: number,
 *   uncompressedSize: number,
 *   localHeaderOffset: number,
 *   externalAttrs: number,
 *   isDirectory: boolean,
 * }>}
 */
export function listZipEntries(zipBuffer) {
  const buf = Buffer.isBuffer(zipBuffer) ? zipBuffer : Buffer.from(zipBuffer);
  const eocdPos = findEocdOffset(buf);

  const entryCount = buf.readUInt16LE(eocdPos + 10);
  const cdSize = buf.readUInt32LE(eocdPos + 12);
  const cdOffset = buf.readUInt32LE(eocdPos + 16);

  if (cdOffset + cdSize > eocdPos) {
    throw new Error('Invalid ZIP buffer: Central Directory extends past EOCD.');
  }

  const entries = [];
  let cursor = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > buf.length) {
      throw new Error('Invalid ZIP buffer: truncated Central Directory header.');
    }
    const sig = buf.readUInt32LE(cursor);
    if (sig !== CENTRAL_DIR_HEADER_SIG) {
      throw new Error(`Invalid ZIP buffer: bad Central Directory signature at offset ${cursor}.`);
    }
    const method = buf.readUInt16LE(cursor + 10);
    const entryCrc = buf.readUInt32LE(cursor + 16);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const externalAttrs = buf.readUInt32LE(cursor + 38);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);

    const nameStart = cursor + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd > buf.length) {
      throw new Error('Invalid ZIP buffer: truncated entry filename.');
    }
    const name = buf.subarray(nameStart, nameEnd).toString('utf8');
    entries.push({
      name,
      method,
      crc32: entryCrc,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      externalAttrs,
      isDirectory: name.endsWith('/'),
    });

    cursor = nameEnd + extraLen + commentLen;
  }

  return entries;
}

function assertNoSymlinkInPath(absDest, targetPath) {
  const rel = path.relative(absDest, targetPath);
  if (!rel || rel === '.') return;
  const segments = rel.split(path.sep).filter(Boolean);
  let cursor = absDest;
  for (const seg of segments) {
    cursor = path.join(cursor, seg);
    let st;
    try {
      st = lstatSync(cursor);
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        break;
      }
      throw err;
    }
    if (st.isSymbolicLink()) {
      throw new Error(`Zip-slip rejected: symbolic link encountered inside destination ("${seg}").`);
    }
  }
}

/**
 * Safely extract a PKZIP buffer to a destination directory with strict zip-slip protection,
 * zip-bomb size limits, Windows ADS/reserved-device guards, symlink traversal rejection,
 * and CRC-32 integrity verification.
 *
 * @param {Buffer | Uint8Array} zipBuffer
 * @param {string} destDir
 * @param {{ maxEntryBytes?: number, maxTotalBytes?: number }} [options]
 * @returns {{ destDir: string, fileCount: number, totalBytes: number, files: string[] }}
 */
export function extractZipBuffer(zipBuffer, destDir, options = {}) {
  if (!destDir || typeof destDir !== 'string') {
    throw new TypeError('extractZipBuffer requires a destination directory path.');
  }
  const maxEntryBytes =
    Number.isFinite(options?.maxEntryBytes) && options.maxEntryBytes > 0
      ? Math.floor(options.maxEntryBytes)
      : DEFAULT_MAX_ENTRY_BYTES;
  const maxTotalBytes =
    Number.isFinite(options?.maxTotalBytes) && options.maxTotalBytes > 0
      ? Math.floor(options.maxTotalBytes)
      : DEFAULT_MAX_TOTAL_BYTES;

  const buf = Buffer.isBuffer(zipBuffer) ? zipBuffer : Buffer.from(zipBuffer);
  const absDest = path.resolve(destDir);
  const destPrefix = absDest.endsWith(path.sep) ? absDest : absDest + path.sep;
  const normDest = process.platform === 'win32' ? absDest.toLowerCase() : absDest;
  const normDestPrefix = process.platform === 'win32' ? destPrefix.toLowerCase() : destPrefix;
  mkdirSync(absDest, { recursive: true });

  const entries = listZipEntries(buf);
  const files = [];
  let totalBytes = 0;

  for (const entry of entries) {
    if (entry.name.includes('\0')) {
      throw new Error(`Zip-slip rejected: NUL byte in entry name "${entry.name}".`);
    }
    const relNormalized = entry.name.replace(/\\/g, '/');
    if (path.isAbsolute(relNormalized) || relNormalized.startsWith('/') || /^[a-zA-Z]:/.test(relNormalized)) {
      throw new Error(`Zip-slip rejected: absolute entry path "${entry.name}".`);
    }
    if (relNormalized.includes(':')) {
      throw new Error(`Zip-slip rejected: colon/ADS character in entry path "${entry.name}".`);
    }
    const parts = relNormalized.split('/');
    for (const part of parts) {
      if (part === '..') {
        throw new Error(`Zip-slip rejected: parent directory traversal in "${entry.name}".`);
      }
      const trimmedWinPart = part.replace(/[. ]+$/, '');
      if (trimmedWinPart && WIN_RESERVED_DEVICE_RE.test(trimmedWinPart)) {
        throw new Error(`Zip-slip rejected: Windows reserved device name in "${entry.name}".`);
      }
    }

    const targetPath = path.resolve(absDest, relNormalized);
    const normTarget = process.platform === 'win32' ? targetPath.toLowerCase() : targetPath;
    if (normTarget !== normDest && !normTarget.startsWith(normDestPrefix)) {
      throw new Error(`Zip-slip rejected: target path escapes destination ("${entry.name}").`);
    }

    if (entry.isDirectory) {
      assertNoSymlinkInPath(absDest, targetPath);
      mkdirSync(targetPath, { recursive: true });
      continue;
    }

    if (entry.uncompressedSize > maxEntryBytes) {
      throw new Error(
        `Zip bomb rejected: entry "${entry.name}" declared size (${entry.uncompressedSize}) exceeds limit (${maxEntryBytes}).`,
      );
    }
    if (totalBytes + entry.uncompressedSize > maxTotalBytes) {
      throw new Error(
        `Zip bomb rejected: cumulative extracted size exceeds limit (${maxTotalBytes} bytes) at "${entry.name}".`,
      );
    }

    const lfhPos = entry.localHeaderOffset;
    if (lfhPos + 30 > buf.length || buf.readUInt32LE(lfhPos) !== LOCAL_FILE_HEADER_SIG) {
      throw new Error(`Invalid ZIP local file header for "${entry.name}".`);
    }
    const lfhNameLen = buf.readUInt16LE(lfhPos + 26);
    const lfhExtraLen = buf.readUInt16LE(lfhPos + 28);
    const dataStart = lfhPos + 30 + lfhNameLen + lfhExtraLen;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataEnd > buf.length) {
      throw new Error(`Truncated ZIP payload for "${entry.name}".`);
    }

    const compressedSlice = buf.subarray(dataStart, dataEnd);
    let data;
    if (entry.method === 0) {
      if (compressedSlice.length > maxEntryBytes) {
        throw new Error(`Zip bomb rejected: stored entry "${entry.name}" exceeds limit (${maxEntryBytes}).`);
      }
      data = Buffer.from(compressedSlice);
    } else if (entry.method === 8) {
      data = inflateRawSync(compressedSlice, { maxOutputLength: maxEntryBytes });
    } else {
      throw new Error(`Unsupported ZIP compression method ${entry.method} for "${entry.name}".`);
    }

    if (data.length > maxEntryBytes) {
      throw new Error(`Zip bomb rejected: extracted entry "${entry.name}" exceeds limit (${maxEntryBytes}).`);
    }
    if (totalBytes + data.length > maxTotalBytes) {
      throw new Error(
        `Zip bomb rejected: cumulative extracted size exceeds limit (${maxTotalBytes} bytes) at "${entry.name}".`,
      );
    }
    if (data.length !== entry.uncompressedSize) {
      throw new Error(`Size mismatch extracting "${entry.name}": expected ${entry.uncompressedSize}, got ${data.length}.`);
    }
    const actualCrc = crc32(data);
    if (actualCrc !== entry.crc32) {
      throw new Error(`CRC-32 mismatch extracting "${entry.name}": expected 0x${entry.crc32.toString(16)}, got 0x${actualCrc.toString(16)}.`);
    }

    assertNoSymlinkInPath(absDest, targetPath);
    mkdirSync(path.dirname(targetPath), { recursive: true });
    writeFileSync(targetPath, data);

    const unixPerms = (entry.externalAttrs >>> 16) & 0o777;
    if (process.platform !== 'win32' && unixPerms) {
      try {
        chmodSync(targetPath, unixPerms);
      } catch {
        // Ignore chmod failure on unsupported filesystems
      }
    }

    files.push(relNormalized);
    totalBytes += data.length;
  }

  return {
    destDir: absDest,
    fileCount: files.length,
    totalBytes,
    files,
  };
}
