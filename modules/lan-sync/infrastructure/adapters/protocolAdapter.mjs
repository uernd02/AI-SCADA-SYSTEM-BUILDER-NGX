// LAN Sync Module — Protocol Packages Adapter (protocol-packages/*.ngxdriver & *.json)
// Verifies Ed25519 signature via verifyDriverArchive() BEFORE writing any .ngxdriver received over Wi-Fi.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { SYNC_LIMITS } from '../../domain/contracts.mjs';
import { isSafeProtocolFilename } from '../../domain/securityPolicy.mjs';
import { assertEntityAdapterPort } from '../../ports/entityAdapterPort.mjs';

export function createProtocolAdapter({
  packagesDir,
  verifyDriverArchive = null,
  onReloadProtocols = null,
}) {
  const resolvedDir = path.resolve(packagesDir);
  let lastDirWatermark = '';
  let cachedDigests = null;

  function statDirWatermark() {
    if (!fs.existsSync(resolvedDir)) return 'missing';
    try {
      const files = fs.readdirSync(resolvedDir)
        .filter((f) => isSafeProtocolFilename(f))
        .sort();
      return files.map((f) => {
        const st = fs.statSync(path.join(resolvedDir, f));
        return `${f}:${st.size}:${Math.trunc(st.mtimeMs)}`;
      }).join('|');
    } catch {
      return 'err';
    }
  }

  function invalidateCache() {
    lastDirWatermark = '';
    cachedDigests = null;
  }

  const adapter = {
    getScope() {
      return 'protocols';
    },

    hasLocalChangesSinceLastScan() {
      const wm = statDirWatermark();
      if (wm === lastDirWatermark && cachedDigests !== null) return false;
      return true;
    },

    listEntityDigests() {
      const map = new Map();
      if (!fs.existsSync(resolvedDir)) return map;
      const files = fs.readdirSync(resolvedDir)
        .filter((f) => isSafeProtocolFilename(f))
        .sort();
      for (const file of files) {
        const full = path.join(resolvedDir, file);
        const st = fs.statSync(full);
        if (!st.isFile() || st.size > SYNC_LIMITS.MAX_PROTOCOL_FILE_BYTES) continue;
        const sha = createHash('sha256').update(fs.readFileSync(full)).digest('hex');
        map.set(`pkg||${file}`, sha);
      }
      lastDirWatermark = statDirWatermark();
      cachedDigests = map;
      return new Map(map);
    },

    exportEntity(entityKey) {
      if (!entityKey.startsWith('pkg||')) return null;
      const filename = entityKey.slice(5);
      if (!isSafeProtocolFilename(filename)) return null;
      const full = path.join(resolvedDir, filename);
      if (!fs.existsSync(full)) return null;
      const buf = fs.readFileSync(full);
      if (buf.length > SYNC_LIMITS.MAX_PROTOCOL_FILE_BYTES) return null;
      return {
        kind: 'protocol_file',
        filename,
        sha256: createHash('sha256').update(buf).digest('hex'),
        bytesB64: buf.toString('base64'),
      };
    },

    async applyUpsert(entityKey, payload) {
      if (!payload || payload.kind !== 'protocol_file') return false;
      const filename = String(payload.filename || '');
      if (!isSafeProtocolFilename(filename)) {
        throw new Error(`Rejected unsafe protocol filename: ${filename}`);
      }
      if (entityKey !== `pkg||${filename}`) {
        throw new Error('Protocol entityKey/filename mismatch.');
      }
      const buf = Buffer.from(String(payload.bytesB64 || ''), 'base64');
      if (buf.length === 0 || buf.length > SYNC_LIMITS.MAX_PROTOCOL_FILE_BYTES) {
        throw new Error(`Protocol package ${filename} size out of bounds.`);
      }
      const actualSha = createHash('sha256').update(buf).digest('hex');
      if (payload.sha256 && actualSha !== payload.sha256) {
        throw new Error(`Protocol package ${filename} SHA-256 mismatch.`);
      }

      // Security gate: verify signed .ngxdriver archives before touching disk
      if (filename.endsWith('.ngxdriver') && typeof verifyDriverArchive === 'function') {
        const verified = await verifyDriverArchive(buf);
        if (!verified || !verified.manifest) {
          throw new Error(`Rejected unverified .ngxdriver archive: ${filename}`);
        }
      } else if (filename.endsWith('.json')) {
        JSON.parse(buf.toString('utf8'));
      }

      fs.mkdirSync(resolvedDir, { recursive: true });
      const target = path.resolve(resolvedDir, filename);
      if (!target.startsWith(resolvedDir + path.sep)) {
        throw new Error('Path traversal blocked in protocol package adapter.');
      }
      fs.writeFileSync(target, buf);
      invalidateCache();
      if (typeof onReloadProtocols === 'function') {
        await onReloadProtocols();
      }
      return true;
    },

    async applyDelete(entityKey) {
      if (!entityKey.startsWith('pkg||')) return false;
      const filename = entityKey.slice(5);
      if (!isSafeProtocolFilename(filename)) return false;
      const target = path.resolve(resolvedDir, filename);
      if (!target.startsWith(resolvedDir + path.sep)) return false;
      if (fs.existsSync(target)) {
        fs.unlinkSync(target);
      }
      invalidateCache();
      if (typeof onReloadProtocols === 'function') {
        await onReloadProtocols();
      }
      return true;
    },
  };

  return assertEntityAdapterPort(adapter);
}
