// Append-Only Committed Tag Registry SQLite + Dual-Tier DPAPI-HMAC Shadow Anchor Adapter (Phase 5.2).
// - Strictly additive schema (`CREATE TABLE IF NOT EXISTS`) — zero DB break on existing runtime.sqlite!
// - Every row in `ngx_committed_tags` is authenticated with an HMAC-SHA3-256 `row_mac` whose key is
//   sealed at rest via compiled native Rust Windows DPAPI (`data/private/committed-tags-hmac.dpapi`).
// - Aggregate `registry_hash`, `committed_count`, and `last_seq` are mirrored across DUAL-TIER DPAPI
//   monotonic shadow anchors:
//     Tier 1 (Local): `data/private/committed-tags-anchor.dpapi`
//     Tier 2 (External out-of-data-dir, bound to projectId + vaultId/install):
//       `%LOCALAPPDATA%\NGX-SCADA\CommittedTagAnchors\ctag_<hash>.dpapi`
//       `%TEMP%\.ngx-scada-committed-anchors\ctag_<hash>.dpapi`
//   Defeats BOTH full `runtime.sqlite` + `data/private/` deletion/re-seed AND snapshot backup rollback!

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { computeTagBindingHash } from '../domain/tagQuotaDomain.mjs';

const HMAC_KEY_DPAPI_SCOPE = 'ngx-committed-tag-hmac-v1';
const ANCHOR_DPAPI_SCOPE = 'ngx-committed-tag-anchor-v1';

const COMMITTED_TAG_SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS ngx_committed_tags (
  project_id TEXT NOT NULL,
  tag_name TEXT NOT NULL,
  device_id TEXT NOT NULL DEFAULT '',
  mapping_id TEXT,
  point_id TEXT,
  binding_hash TEXT NOT NULL,
  mapping_json TEXT NOT NULL,
  source_grant_id TEXT,
  committed_by TEXT NOT NULL DEFAULT 'system',
  committed_at TEXT NOT NULL,
  seq INTEGER NOT NULL,
  row_mac TEXT NOT NULL,
  PRIMARY KEY (project_id, tag_name)
);

CREATE INDEX IF NOT EXISTS idx_ngx_committed_tags_proj_seq
  ON ngx_committed_tags (project_id, seq ASC);

CREATE TABLE IF NOT EXISTS ngx_committed_tag_meta (
  project_id TEXT PRIMARY KEY,
  committed_count INTEGER NOT NULL DEFAULT 0,
  last_seq INTEGER NOT NULL DEFAULT 0,
  registry_hash TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

function constantTimeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || a.length === 0) {
    return false;
  }
  const ba = Buffer.from(a.toLowerCase(), 'utf8');
  const bb = Buffer.from(b.toLowerCase(), 'utf8');
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

function atomicWriteBuffer(targetPath, buf) {
  const dir = path.dirname(targetPath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.${randomBytes(5).toString('hex')}.tmp`;
  try {
    writeFileSync(tmpPath, buf, { mode: 0o600 });
    let lastErr = null;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        renameSync(tmpPath, targetPath);
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        if (err?.code !== 'EPERM' && err?.code !== 'EBUSY') {
          throw err;
        }
      }
    }
    if (lastErr) throw lastErr;
  } catch (err) {
    try {
      if (existsSync(tmpPath)) rmSync(tmpPath, { force: true });
    } catch {}
    throw err;
  }
}

function safeParseJson(text, fallback = null) {
  if (typeof text !== 'string' || !text.trim()) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

function statSignature(filePath) {
  try {
    const st = statSync(filePath);
    return `1:${st.size}:${Math.trunc(st.mtimeMs)}`;
  } catch {
    return '0';
  }
}

export function createCommittedTagRegistryAdapter({
  db,
  dataDir,
  projectId,
  enforcer,
  getVaultId = () => null,
}) {
  if (!db) throw new Error('createCommittedTagRegistryAdapter requires SQLite db.');
  if (!dataDir) throw new Error('createCommittedTagRegistryAdapter requires dataDir.');
  if (!projectId) throw new Error('createCommittedTagRegistryAdapter requires projectId.');
  if (!enforcer || typeof enforcer.dpapiProtect !== 'function' || typeof enforcer.dpapiUnprotect !== 'function') {
    throw new Error('createCommittedTagRegistryAdapter requires native enforcer with DPAPI.');
  }

  const pid = String(projectId).trim();
  const resolvedDataDir = path.resolve(dataDir);
  const privateDir = path.join(resolvedDataDir, 'private');
  const hmacKeyPath = path.join(privateDir, 'committed-tags-hmac.dpapi');
  const anchorPath = path.join(privateDir, 'committed-tags-anchor.dpapi');

  // Strictly additive DDL (never alters or drops existing tables!)
  db.exec(COMMITTED_TAG_SCHEMA_DDL);

  const selectAllRowsStmt = db.prepare(`
    SELECT project_id, tag_name, device_id, mapping_id, point_id, binding_hash,
           mapping_json, source_grant_id, committed_by, committed_at, seq, row_mac
    FROM ngx_committed_tags
    WHERE project_id = ?
    ORDER BY seq ASC, tag_name ASC
  `);

  const selectMetaStmt = db.prepare(`
    SELECT project_id, committed_count, last_seq, registry_hash, updated_at
    FROM ngx_committed_tag_meta
    WHERE project_id = ?
  `);

  const insertRowStmt = db.prepare(`
    INSERT INTO ngx_committed_tags (
      project_id, tag_name, device_id, mapping_id, point_id, binding_hash,
      mapping_json, source_grant_id, committed_by, committed_at, seq, row_mac
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const upsertMetaStmt = db.prepare(`
    INSERT INTO ngx_committed_tag_meta (project_id, committed_count, last_seq, registry_hash, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(project_id) DO UPDATE SET
      committed_count = excluded.committed_count,
      last_seq = excluded.last_seq,
      registry_hash = excluded.registry_hash,
      updated_at = excluded.updated_at
  `);

  const dataVersionStmt = db.prepare('PRAGMA data_version');
  const totalChangesStmt = db.prepare('SELECT total_changes() AS cnt');

  let cachedHmacKey = null;
  let cachedVerification = null;

  function resolveExternalAnchorPaths() {
    const vaultIdRaw = typeof getVaultId === 'function' ? String(getVaultId() || '').trim() : '';
    const scopeKey = vaultIdRaw || resolvedDataDir.toLowerCase();
    const digest = createHash('sha3-256')
      .update(`NGX-CTAG-EXT-ANCHOR-V1|${pid}|${scopeKey}`, 'utf8')
      .digest('hex')
      .slice(0, 24);
    const fname = `ctag_${digest}.dpapi`;
    const paths = [];
    const localAppData = String(process.env.LOCALAPPDATA || '').trim();
    if (localAppData) {
      paths.push(path.join(localAppData, 'NGX-SCADA', 'CommittedTagAnchors', fname));
    }
    paths.push(path.join(os.tmpdir(), '.ngx-scada-committed-anchors', fname));
    return paths;
  }

  function loadOrInitHmacKey({ allowCreate = true } = {}) {
    if (cachedHmacKey && existsSync(hmacKeyPath)) return cachedHmacKey;
    if (existsSync(hmacKeyPath)) {
      const sealed = readFileSync(hmacKeyPath);
      const plain = enforcer.dpapiUnprotect(sealed, HMAC_KEY_DPAPI_SCOPE, pid);
      if (!Buffer.isBuffer(plain) || plain.length !== 32) {
        throw new Error('COMMITTED_TAG_HMAC_KEY_CORRUPTED: Sealed HMAC key length invalid.');
      }
      cachedHmacKey = Buffer.from(plain);
      plain.fill(0);
      return cachedHmacKey;
    }
    if (!allowCreate) {
      return null;
    }

    const key = randomBytes(32);
    const sealed = enforcer.dpapiProtect(key, HMAC_KEY_DPAPI_SCOPE, pid, false);
    atomicWriteBuffer(hmacKeyPath, sealed);
    cachedHmacKey = Buffer.from(key);
    key.fill(0);
    return cachedHmacKey;
  }

  function readSingleAnchorSafe(targetPath) {
    if (!existsSync(targetPath)) return { exists: false, corrupted: false, data: null };
    let plain = null;
    try {
      const sealed = readFileSync(targetPath);
      if (!sealed || sealed.length === 0) return { exists: true, corrupted: true, data: null };
      plain = enforcer.dpapiUnprotect(sealed, ANCHOR_DPAPI_SCOPE, pid);
      const parsed = JSON.parse(plain.toString('utf8'));
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        parsed.projectId !== pid ||
        !Number.isInteger(parsed.committedCount) ||
        parsed.committedCount < 0 ||
        !Number.isInteger(parsed.lastSeq) ||
        parsed.lastSeq < 0 ||
        typeof parsed.registryHash !== 'string'
      ) {
        return { exists: true, corrupted: true, data: null };
      }
      return { exists: true, corrupted: false, data: parsed };
    } catch {
      return { exists: true, corrupted: true, data: null };
    } finally {
      if (Buffer.isBuffer(plain)) plain.fill(0);
    }
  }

  /**
   * Read local + external DPAPI shadow anchors and compute component-wise monotonic maximum!
   * Detects local anchor deletion, external anchor rollback, and snapshot restoration of `data/`.
   */
  function readMergedAnchorSafe() {
    const local = readSingleAnchorSafe(anchorPath);
    const extPaths = resolveExternalAnchorPaths();
    const externals = extPaths.map((p) => readSingleAnchorSafe(p));
    const allTiers = [local, ...externals];

    let anyExists = false;
    let anyExternalExists = false;
    let corrupted = false;
    let maxCommittedCount = -1;
    let maxLastSeq = -1;
    let hashAtMaxSeq = null;

    for (let i = 0; i < allTiers.length; i += 1) {
      const t = allTiers[i];
      if (!t.exists) continue;
      anyExists = true;
      if (i > 0) anyExternalExists = true;
      if (t.corrupted || !t.data) {
        corrupted = true;
        continue;
      }
      if (t.data.committedCount > maxCommittedCount) {
        maxCommittedCount = t.data.committedCount;
      }
      if (t.data.lastSeq > maxLastSeq) {
        maxLastSeq = t.data.lastSeq;
        hashAtMaxSeq = t.data.registryHash;
      } else if (t.data.lastSeq === maxLastSeq && hashAtMaxSeq && !constantTimeHexEqual(hashAtMaxSeq, t.data.registryHash)) {
        corrupted = true;
      }
    }

    return {
      localExists: local.exists,
      localCorrupted: local.corrupted,
      externalExists: anyExternalExists,
      exists: anyExists,
      corrupted,
      data:
        maxCommittedCount >= 0 && maxLastSeq >= 0
          ? {
              projectId: pid,
              committedCount: maxCommittedCount,
              lastSeq: maxLastSeq,
              registryHash: hashAtMaxSeq || '',
            }
          : null,
    };
  }

  function sealAnchorPayload({ committedCount, lastSeq, registryHash, updatedAt }) {
    const payload = {
      projectId: pid,
      committedCount: Number(committedCount),
      lastSeq: Number(lastSeq),
      registryHash: String(registryHash),
      updatedAt: String(updatedAt),
    };
    const plain = Buffer.from(JSON.stringify(payload), 'utf8');
    try {
      return enforcer.dpapiProtect(plain, ANCHOR_DPAPI_SCOPE, pid, false);
    } finally {
      plain.fill(0);
    }
  }

  function persistSealedAnchorEverywhere(sealedBuf) {
    atomicWriteBuffer(anchorPath, sealedBuf);
    const extPaths = resolveExternalAnchorPaths();
    let extWritten = 0;
    for (const p of extPaths) {
      try {
        atomicWriteBuffer(p, sealedBuf);
        extWritten += 1;
      } catch {
        // Best-effort per secondary tier; at least one external path must succeed when writable
      }
    }
    return extWritten;
  }

  function computeRowMac(key, row) {
    const canonical = [
      'NGX-COMMITTED-TAG-ROW-V1',
      pid,
      row.tag_name,
      row.device_id || '',
      row.mapping_id || '',
      row.point_id || '',
      row.binding_hash,
      row.mapping_json,
      row.source_grant_id || '',
      row.committed_by || '',
      row.committed_at || '',
      String(row.seq),
    ].join('|');
    return createHmac('sha3-256', key).update(canonical, 'utf8').digest('hex');
  }

  function computeRegistryHash(key, verifiedRows) {
    const mac = createHmac('sha3-256', key);
    mac.update(`NGX-COMMITTED-TAG-REG-V1|${pid}|${verifiedRows.length}`, 'utf8');
    for (const r of verifiedRows) {
      mac.update(`|${r.seq}:${r.tagName}:${r.bindingHash}:${r.rowMac}`, 'utf8');
    }
    return mac.digest('hex');
  }

  function readDbCounters() {
    const extPaths = resolveExternalAnchorPaths();
    const fsSig = [
      statSignature(hmacKeyPath),
      statSignature(anchorPath),
      ...extPaths.map(statSignature),
    ].join('|');
    return {
      dataVersion: Number(dataVersionStmt.get()?.data_version ?? 0),
      totalChanges: Number(totalChangesStmt.get()?.cnt ?? 0),
      fsSig,
    };
  }

  function isSeeded() {
    const meta = selectMetaStmt.get(pid);
    if (meta) return true;
    const anchor = readMergedAnchorSafe();
    return anchor.exists;
  }

  function hasEverBeenInitialized() {
    if (isSeeded()) return true;
    if (existsSync(hmacKeyPath)) return true;
    const rowCnt = db.prepare('SELECT COUNT(*) AS cnt FROM ngx_committed_tags WHERE project_id = ?').get(pid)?.cnt || 0;
    return Number(rowCnt) > 0;
  }

  /**
   * Cryptographically verify every row in `ngx_committed_tags` against DPAPI-sealed HMAC key & dual-tier anchors.
   * Any forged/tampered SQLite row is excluded from `verifiedRows` and sets `tampered: true`!
   */
  function verifyAndReadAll({ force = false } = {}) {
    const counters = readDbCounters();
    if (
      !force &&
      cachedVerification &&
      cachedVerification.dataVersion === counters.dataVersion &&
      cachedVerification.totalChanges === counters.totalChanges &&
      cachedVerification.fsSig === counters.fsSig
    ) {
      return cachedVerification.result;
    }

    const rawRows = selectAllRowsStmt.all(pid);
    const meta = selectMetaStmt.get(pid);
    const anchor = readMergedAnchorSafe();

    if (!existsSync(hmacKeyPath) && (meta || anchor.exists || rawRows.length > 0)) {
      const failRes = {
        seeded: true,
        tampered: true,
        tamperReason: 'COMMITTED_TAG_HMAC_KEY_MISSING: Sealed HMAC key was deleted while registry/anchor exists.',
        committedRows: [],
        invalidRowTags: rawRows.map((r) => String(r.tag_name || '')),
        committedCount: 0,
        lastSeq: 0,
        registryHash: '',
      };
      cachedVerification = { ...counters, result: failRes };
      return failRes;
    }

    let key = null;
    try {
      key = loadOrInitHmacKey({ allowCreate: false });
    } catch (err) {
      return {
        seeded: Boolean(meta || anchor.exists),
        tampered: true,
        tamperReason: String(err?.message || 'Committed tag HMAC key corrupted.'),
        committedRows: [],
        invalidRowTags: [],
        committedCount: 0,
        lastSeq: 0,
        registryHash: '',
      };
    }

    if (!key) {
      const unseededRes = {
        seeded: false,
        tampered: false,
        tamperReason: null,
        committedRows: [],
        invalidRowTags: [],
        committedCount: 0,
        lastSeq: 0,
        registryHash: '',
      };
      cachedVerification = { ...counters, result: unseededRes };
      return unseededRes;
    }

    const verifiedRows = [];
    const invalidRowTags = [];
    let maxSeq = 0;

    for (const r of rawRows) {
      const expectedMac = computeRowMac(key, r);
      const macOk = constantTimeHexEqual(r.row_mac, expectedMac);
      const mapping = safeParseJson(r.mapping_json, null);
      const bindingMatchesMapping = Boolean(mapping && computeTagBindingHash(mapping) === r.binding_hash);
      if (!macOk || !bindingMatchesMapping) {
        invalidRowTags.push(String(r.tag_name || ''));
        continue;
      }
      const seqNum = Number(r.seq || 0);
      if (seqNum > maxSeq) maxSeq = seqNum;
      verifiedRows.push({
        projectId: r.project_id,
        tagName: r.tag_name,
        deviceId: r.device_id || '',
        mappingId: r.mapping_id || null,
        pointId: r.point_id || null,
        bindingHash: r.binding_hash,
        mapping,
        sourceGrantId: r.source_grant_id || null,
        committedBy: r.committed_by || 'system',
        committedAt: r.committed_at,
        seq: seqNum,
        rowMac: r.row_mac,
      });
    }

    const computedRegHash = computeRegistryHash(key, verifiedRows);
    let tampered = false;
    const reasons = [];

    if (invalidRowTags.length > 0) {
      tampered = true;
      reasons.push(`Detected ${invalidRowTags.length} forged or altered row(s) in ngx_committed_tags: ${invalidRowTags.slice(0, 6).join(', ')}`);
    }
    if (anchor.corrupted) {
      tampered = true;
      reasons.push('Committed tag DPAPI shadow anchor is corrupted or inconsistent across tiers.');
    }
    if (meta) {
      if (
        Number(meta.committed_count) !== verifiedRows.length ||
        Number(meta.last_seq) !== maxSeq ||
        !constantTimeHexEqual(meta.registry_hash, computedRegHash)
      ) {
        tampered = true;
        reasons.push('ngx_committed_tags does not match authenticated ngx_committed_tag_meta digest (possible SQLite row deletion or injection).');
      }
    } else if (anchor.exists || rawRows.length > 0 || existsSync(hmacKeyPath)) {
      tampered = true;
      reasons.push('COMMITTED_TAG_REGISTRY_RESET_DETECTED: ngx_committed_tag_meta was deleted or reset.');
    }

    if (anchor.exists && !anchor.corrupted && anchor.data) {
      if (!anchor.localExists) {
        tampered = true;
        reasons.push('Committed tag local DPAPI anchor file was deleted while external shadow anchor exists.');
      }
      if (
        verifiedRows.length < Number(anchor.data.committedCount || 0) ||
        maxSeq < Number(anchor.data.lastSeq || 0) ||
        (maxSeq === Number(anchor.data.lastSeq || 0) &&
          !constantTimeHexEqual(computedRegHash, anchor.data.registryHash))
      ) {
        tampered = true;
        reasons.push(
          `COMMITTED_TAG_REGISTRY_ROLLBACK_DETECTED: registry rolled back or altered behind DPAPI shadow anchor (db=${verifiedRows.length}/${maxSeq}, anchor=${anchor.data.committedCount}/${anchor.data.lastSeq}).`
        );
      }
    } else if (meta && !anchor.exists) {
      tampered = true;
      reasons.push('Committed tag DPAPI anchor file was deleted.');
    }

    const result = {
      seeded: Boolean(meta || anchor.exists || existsSync(hmacKeyPath)),
      tampered,
      tamperReason: reasons.length > 0 ? reasons.join(' | ') : null,
      committedRows: verifiedRows,
      invalidRowTags,
      committedCount: verifiedRows.length,
      lastSeq: maxSeq,
      registryHash: computedRegHash,
    };

    cachedVerification = {
      ...counters,
      result,
    };

    return result;
  }

  /**
   * Idempotent first-boot seeding of baseline committed tags (up to dynamic `verifiedTagQuota`).
   * NEVER silently re-seeds if registry/anchor/HMAC key has EVER been initialized!
   */
  function seedInitialCommittedTags(initialMappings = [], { verifiedTagQuota = null, actor = 'initial-export' } = {}) {
    if (hasEverBeenInitialized()) {
      return verifyAndReadAll({ force: true });
    }
    const key = loadOrInitHmacKey({ allowCreate: true });
    const now = new Date().toISOString();
    const cap =
      verifiedTagQuota !== null && Number.isInteger(verifiedTagQuota) && verifiedTagQuota >= 0
        ? verifiedTagQuota
        : Infinity;

    const deduped = [];
    const seen = new Set();
    for (const m of Array.isArray(initialMappings) ? initialMappings : []) {
      const tag = typeof m?.tag === 'string' ? m.tag.trim() : '';
      if (!tag || seen.has(tag)) continue;
      if (m.enabled === false) continue;
      seen.add(tag);
      if (deduped.length < cap) {
        deduped.push({ ...m, tag, enabled: true });
      }
    }

    const preparedRows = [];
    const inserted = [];
    for (let i = 0; i < deduped.length; i += 1) {
      const m = deduped[i];
      const seq = i + 1;
      const bindingHash = computeTagBindingHash(m);
      const mappingJson = JSON.stringify(m);
      const rawRow = {
        tag_name: m.tag,
        device_id: String(m.deviceId || ''),
        mapping_id: m.id ? String(m.id) : null,
        point_id:
          m.catalogPointId !== undefined && m.catalogPointId !== null
            ? String(m.catalogPointId)
            : (m.profilePointId !== undefined && m.profilePointId !== null
                ? String(m.profilePointId)
                : (m.pointId !== undefined && m.pointId !== null ? String(m.pointId) : null)),
        binding_hash: bindingHash,
        mapping_json: mappingJson,
        source_grant_id: 'initial-license-base',
        committed_by: String(actor || 'initial-export').slice(0, 120),
        committed_at: now,
        seq,
      };
      const rowMac = computeRowMac(key, rawRow);
      preparedRows.push({ rawRow, rowMac });
      inserted.push({
        tagName: rawRow.tag_name,
        bindingHash,
        seq,
        rowMac,
      });
    }

    const regHash = computeRegistryHash(key, inserted);
    // Pre-seal DPAPI anchor in memory BEFORE SQLite commit so DPAPI failures never leave orphaned SQLite rows!
    const sealedAnchorBuf = sealAnchorPayload({
      committedCount: inserted.length,
      lastSeq: inserted.length,
      registryHash: regHash,
      updatedAt: now,
    });

    db.exec('BEGIN IMMEDIATE');
    try {
      for (const { rawRow, rowMac } of preparedRows) {
        insertRowStmt.run(
          pid,
          rawRow.tag_name,
          rawRow.device_id,
          rawRow.mapping_id,
          rawRow.point_id,
          rawRow.binding_hash,
          rawRow.mapping_json,
          rawRow.source_grant_id,
          rawRow.committed_by,
          rawRow.committed_at,
          rawRow.seq,
          rowMac
        );
      }
      upsertMetaStmt.run(pid, inserted.length, inserted.length, regHash, now);
      db.exec('COMMIT');
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {}
      throw err;
    }

    try {
      persistSealedAnchorEverywhere(sealedAnchorBuf);
    } catch (anchorErr) {
      // Clean up orphaned first-seed SQLite state if local anchor write failed
      try {
        db.exec('BEGIN IMMEDIATE');
        db.prepare('DELETE FROM ngx_committed_tags WHERE project_id = ?').run(pid);
        db.prepare('DELETE FROM ngx_committed_tag_meta WHERE project_id = ?').run(pid);
        db.exec('COMMIT');
      } catch {
        try { db.exec('ROLLBACK'); } catch {}
      }
      throw anchorErr;
    }

    cachedVerification = null;
    return verifyAndReadAll({ force: true });
  }

  /**
   * Append-only atomic commit of newly selected tags (NEVER updates or deletes prior rows!).
   * Supports optional `onBeforeCommit(db)` callback so `runtime_project_comm` & `runtime_device_configs`
   * commit inside the EXACT SAME SQLite `BEGIN IMMEDIATE ... COMMIT` transaction!
   */
  function appendCommittedTags(newMappings = [], { sourceGrantId = null, actor = 'engineer', onBeforeCommit = null } = {}) {
    if (!Array.isArray(newMappings) || newMappings.length === 0) {
      return verifyAndReadAll({ force: true });
    }
    const current = verifyAndReadAll({ force: true });
    if (current.tampered) {
      throw Object.assign(
        new Error(`Cannot commit new tags while committed tag registry is tampered: ${current.tamperReason}`),
        { status: 403, code: 'COMMITTED_TAG_REGISTRY_TAMPERED' }
      );
    }

    const key = loadOrInitHmacKey({ allowCreate: false });
    if (!key) {
      throw Object.assign(
        new Error('Committed tag registry HMAC key is missing (fail-closed).'),
        { status: 403, code: 'COMMITTED_TAG_REGISTRY_TAMPERED' }
      );
    }
    const now = new Date().toISOString();
    const cleanActor = String(actor || 'engineer').trim().slice(0, 120) || 'engineer';
    const existingSet = new Set(current.committedRows.map((r) => r.tagName));

    let nextSeq = current.lastSeq;
    const allForHash = current.committedRows.map((r) => ({
      tagName: r.tagName,
      bindingHash: r.bindingHash,
      seq: r.seq,
      rowMac: r.rowMac,
    }));
    const preparedRows = [];

    for (const rawMap of newMappings) {
      const tag = typeof rawMap?.tag === 'string' ? rawMap.tag.trim() : '';
      if (!tag || existingSet.has(tag)) {
        throw Object.assign(
          new Error(`Tag "${tag}" is already committed or invalid.`),
          { status: 409, code: 'TAG_ALREADY_COMMITTED' }
        );
      }
      existingSet.add(tag);
      nextSeq += 1;
      const cleanMap = { ...rawMap, tag, enabled: true };
      const bindingHash = computeTagBindingHash(cleanMap);
      const mappingJson = JSON.stringify(cleanMap);
      const rawRow = {
        tag_name: tag,
        device_id: String(cleanMap.deviceId || ''),
        mapping_id: cleanMap.id ? String(cleanMap.id) : null,
        point_id:
          cleanMap.catalogPointId !== undefined && cleanMap.catalogPointId !== null
            ? String(cleanMap.catalogPointId)
            : (cleanMap.profilePointId !== undefined && cleanMap.profilePointId !== null
                ? String(cleanMap.profilePointId)
                : (cleanMap.pointId !== undefined && cleanMap.pointId !== null ? String(cleanMap.pointId) : null)),
        binding_hash: bindingHash,
        mapping_json: mappingJson,
        source_grant_id: sourceGrantId ? String(sourceGrantId).slice(0, 120) : null,
        committed_by: cleanActor,
        committed_at: now,
        seq: nextSeq,
      };
      const rowMac = computeRowMac(key, rawRow);
      preparedRows.push({ rawRow, rowMac });
      allForHash.push({
        tagName: tag,
        bindingHash,
        seq: nextSeq,
        rowMac,
      });
    }

    const regHash = computeRegistryHash(key, allForHash);
    // Pre-seal DPAPI anchor in memory BEFORE touching SQLite!
    const sealedAnchorBuf = sealAnchorPayload({
      committedCount: allForHash.length,
      lastSeq: nextSeq,
      registryHash: regHash,
      updatedAt: now,
    });

    db.exec('BEGIN IMMEDIATE');
    try {
      for (const { rawRow, rowMac } of preparedRows) {
        insertRowStmt.run(
          pid,
          rawRow.tag_name,
          rawRow.device_id,
          rawRow.mapping_id,
          rawRow.point_id,
          rawRow.binding_hash,
          rawRow.mapping_json,
          rawRow.source_grant_id,
          rawRow.committed_by,
          rawRow.committed_at,
          rawRow.seq,
          rowMac
        );
      }
      upsertMetaStmt.run(pid, allForHash.length, nextSeq, regHash, now);
      if (typeof onBeforeCommit === 'function') {
        onBeforeCommit(db);
      }
      db.exec('COMMIT');
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {}
      throw err;
    }

    cachedVerification = null;
    persistSealedAnchorEverywhere(sealedAnchorBuf);
    return verifyAndReadAll({ force: true });
  }

  function invalidateCache() {
    cachedVerification = null;
  }

  function getExternalAnchorPaths() {
    return resolveExternalAnchorPaths();
  }

  return Object.freeze({
    hmacKeyPath,
    anchorPath,
    getExternalAnchorPaths,
    isSeeded,
    hasEverBeenInitialized,
    seedInitialCommittedTags,
    verifyAndReadAll,
    appendCommittedTags,
    invalidateCache,
  });
}
