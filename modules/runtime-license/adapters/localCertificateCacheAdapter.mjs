// DPAPI-Protected Local Certificate & Air-Gap Ephemeral KEM Session Cache Adapter (Phase 4).
// Stores ONLY DPAPI-sealed blobs inside `data/private/` using collision-free atomic rename writes:
//   1. Active verified `.ngxlic` certificate copy (for LAN Primary/Standby PQC mutual verification)
//   2. Ephemeral air-gap client KEM session ({ privateKeys, nonce, projectId, createdAtMs })
//      with 7-day TTL and zero-overwrite deletion immediately after `.ngxlic` import.

import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const CERT_DPAPI_SCOPE = 'ngx-runtime-peer-cert-cache-v1';
const KEM_DPAPI_SCOPE = 'ngx-runtime-airgap-kem-v1';
const UNLOCK_TOKENS_DPAPI_SCOPE = 'ngx-runtime-unlock-tokens-v1';
const DEFAULT_AIRGAP_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_CACHED_UNLOCK_RECORDS = 64;

function atomicWriteBuffer(targetPath, buf) {
  const dir = path.dirname(targetPath);
  mkdirSync(dir, { recursive: true });
  const suffix = randomBytes(6).toString('hex');
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.${suffix}.tmp`;
  try {
    writeFileSync(tmpPath, buf, { mode: 0o600 });
    renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      if (existsSync(tmpPath)) rmSync(tmpPath, { force: true });
    } catch {
      // Ignore cleanup error
    }
    throw err;
  }
}

function secureDeleteFile(filePath) {
  try {
    if (!existsSync(filePath)) return;
    const st = statSync(filePath);
    if (st.isFile() && st.size > 0 && st.size <= 1024 * 1024) {
      writeFileSync(filePath, Buffer.alloc(st.size, 0), { mode: 0o600 });
    }
    rmSync(filePath, { force: true });
  } catch {
    try {
      rmSync(filePath, { force: true });
    } catch {
      // Non-fatal cleanup
    }
  }
}

export function createLocalCertificateCacheAdapter({
  dataDir,
  projectId,
  enforcer,
  airgapTtlMs = DEFAULT_AIRGAP_TTL_MS,
}) {
  if (!dataDir) throw new Error('createLocalCertificateCacheAdapter requires dataDir.');
  if (!projectId) throw new Error('createLocalCertificateCacheAdapter requires projectId.');
  if (!enforcer) throw new Error('createLocalCertificateCacheAdapter requires enforcer.');

  const privateDir = path.join(path.resolve(dataDir), 'private');
  const certCachePath = path.join(privateDir, 'license-cert-cache.dpapi');
  const airgapKemPath = path.join(privateDir, 'airgap-client-kem.dpapi');
  const unlockTokensPath = path.join(privateDir, 'license-unlock-tokens.dpapi');

  function saveSealedCertificate(certificate) {
    if (!certificate || typeof certificate !== 'object') {
      throw new Error('Certificate object is required.');
    }
    const plain = Buffer.from(JSON.stringify(certificate), 'utf8');
    try {
      const sealed = enforcer.dpapiProtect(plain, CERT_DPAPI_SCOPE, projectId, false);
      atomicWriteBuffer(certCachePath, sealed);
    } finally {
      plain.fill(0);
    }
  }

  function loadSealedCertificate() {
    if (!existsSync(certCachePath)) return null;
    let plain = null;
    try {
      const sealed = readFileSync(certCachePath);
      if (!sealed || sealed.length === 0) return null;
      plain = enforcer.dpapiUnprotect(sealed, CERT_DPAPI_SCOPE, projectId);
      const parsed = JSON.parse(plain.toString('utf8'));
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    } finally {
      if (Buffer.isBuffer(plain)) plain.fill(0);
    }
  }

  function saveEphemeralKemKeys(sessionObj) {
    if (!sessionObj || typeof sessionObj !== 'object') {
      throw new Error('Ephemeral KEM session object is required.');
    }
    // Support both `{ privateKeys, nonce, createdAtMs }` and legacy bare privateKeys
    const record = sessionObj.privateKeys
      ? {
          privateKeys: sessionObj.privateKeys,
          nonce: typeof sessionObj.nonce === 'string' ? sessionObj.nonce : null,
          projectId,
          createdAtMs: Number.isFinite(sessionObj.createdAtMs) ? sessionObj.createdAtMs : Date.now(),
        }
      : {
          privateKeys: sessionObj,
          nonce: null,
          projectId,
          createdAtMs: Date.now(),
        };
    const plain = Buffer.from(JSON.stringify(record), 'utf8');
    try {
      const sealed = enforcer.dpapiProtect(plain, KEM_DPAPI_SCOPE, projectId, false);
      atomicWriteBuffer(airgapKemPath, sealed);
    } finally {
      plain.fill(0);
    }
  }

  function loadEphemeralKemKeys(nowMs = Date.now()) {
    if (!existsSync(airgapKemPath)) return null;
    let plain = null;
    try {
      const sealed = readFileSync(airgapKemPath);
      if (!sealed || sealed.length === 0) return null;
      plain = enforcer.dpapiUnprotect(sealed, KEM_DPAPI_SCOPE, projectId);
      const parsed = JSON.parse(plain.toString('utf8'));
      if (!parsed || typeof parsed !== 'object') return null;

      const createdAtMs = Number(parsed.createdAtMs);
      if (Number.isFinite(createdAtMs) && airgapTtlMs > 0 && nowMs - createdAtMs > airgapTtlMs) {
        secureDeleteFile(airgapKemPath);
        return null;
      }
      if (parsed.projectId && parsed.projectId !== projectId) {
        return null;
      }
      return parsed.privateKeys
        ? {
            privateKeys: parsed.privateKeys,
            nonce: typeof parsed.nonce === 'string' ? parsed.nonce : null,
            createdAtMs: Number.isFinite(createdAtMs) ? createdAtMs : nowMs,
          }
        : {
            privateKeys: parsed,
            nonce: null,
            createdAtMs: nowMs,
          };
    } catch {
      return null;
    } finally {
      if (Buffer.isBuffer(plain)) plain.fill(0);
    }
  }

  function clearEphemeralKemKeys() {
    secureDeleteFile(airgapKemPath);
  }

  function loadAppliedUnlockRecords() {
    if (!existsSync(unlockTokensPath)) return [];
    let plain = null;
    try {
      const sealed = readFileSync(unlockTokensPath);
      if (!sealed || sealed.length === 0) return [];
      plain = enforcer.dpapiUnprotect(sealed, UNLOCK_TOKENS_DPAPI_SCOPE, projectId);
      const parsed = JSON.parse(plain.toString('utf8'));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    } finally {
      if (Buffer.isBuffer(plain)) plain.fill(0);
    }
  }

  function appendAppliedUnlockRecord(record) {
    if (!record || typeof record !== 'object' || !record.grantId) {
      throw new Error('Applied unlock record requires grantId.');
    }
    const existing = loadAppliedUnlockRecords();
    const filtered = existing.filter((r) => r && r.grantId !== record.grantId);
    filtered.push({
      grantId: String(record.grantId),
      unlockId: String(record.unlockId || ''),
      unlockSeq: Number(record.unlockSeq || 0),
      previousTagLimit: Number(record.previousTagLimit || 0),
      deltaTags: Number(record.deltaTags || 0),
      newTagLimit: Number(record.newTagLimit || 0),
      scope: String(record.scope || 'license_all_seats'),
      poNumber: String(record.poNumber || ''),
      note: String(record.note || ''),
      appliedBy: String(record.appliedBy || 'engineer'),
      appliedAt: String(record.appliedAt || new Date().toISOString()),
      appliedAtMs: Number(record.appliedAtMs || Date.now()),
      source: String(record.source || 'local'),
      rawToken: record.scope === 'license_all_seats' && typeof record.rawToken === 'string'
        ? record.rawToken
        : null,
    });
    filtered.sort((a, b) => Number(a.unlockSeq || 0) - Number(b.unlockSeq || 0));
    const bounded = filtered.slice(-MAX_CACHED_UNLOCK_RECORDS);
    const plain = Buffer.from(JSON.stringify(bounded), 'utf8');
    try {
      const sealed = enforcer.dpapiProtect(plain, UNLOCK_TOKENS_DPAPI_SCOPE, projectId, false);
      atomicWriteBuffer(unlockTokensPath, sealed);
    } finally {
      plain.fill(0);
    }
    return bounded;
  }

  return Object.freeze({
    certCachePath,
    airgapKemPath,
    unlockTokensPath,
    saveSealedCertificate,
    loadSealedCertificate,
    saveEphemeralKemKeys,
    loadEphemeralKemKeys,
    clearEphemeralKemKeys,
    loadAppliedUnlockRecords,
    appendAppliedUnlockRecord,
  });
}
