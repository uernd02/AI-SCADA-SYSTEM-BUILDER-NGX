// SQLite repository and tamper-proof Ed25519 verified tag-access gate for NGX SCADA entitlements.
// Strictly uses Node.js built-ins ONLY (via runtimeDb/node:sqlite & entitlementCrypto/node:crypto).

import { createHttpError } from './httpUtils.mjs';
import { MODULE_CATALOG } from './moduleContracts.mjs';
import {
  FORBIDDEN_KEYS,
  getPublicKeyFingerprint,
  normalizeTagMappings,
  signEntitlementGrant,
  verifyEntitlementGrant,
} from './entitlementCrypto.mjs';

const KNOWN_FEATURE_IDS = Object.freeze(new Set(MODULE_CATALOG.map((m) => m.id)));

const ENTITLEMENT_SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS ngx_entitlement_grants (
  grant_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  grant_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  signature_b64 TEXT NOT NULL,
  applied_by TEXT,
  applied_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ent_grants_proj ON ngx_entitlement_grants(project_id, applied_at ASC);

CREATE TABLE IF NOT EXISTS ngx_feature_tag_access (
  project_id TEXT NOT NULL,
  feature_id TEXT NOT NULL,
  tag_name TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  grant_id TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, feature_id, tag_name)
);
CREATE INDEX IF NOT EXISTS idx_ent_access_proj_feat ON ngx_feature_tag_access(project_id, feature_id, enabled);
`;

const CACHE_RECHECK_TTL_MS = 500;

function normalizeCommObject(comm) {
  if (!comm || typeof comm !== 'object') return { devices: [], mappings: [] };
  const inner = comm.config && typeof comm.config === 'object' ? comm.config : comm;
  return {
    devices: Array.isArray(inner.devices) ? inner.devices : [],
    mappings: Array.isArray(inner.mappings) ? inner.mappings : [],
  };
}

function dedupeOrderedStrings(items) {
  if (!Array.isArray(items)) return [];
  const seen = new Set();
  const out = [];
  for (const item of items) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function safeParseJson(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function sanitizeFilenameSegment(value) {
  const cleaned = String(value || 'project')
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return (cleaned || 'project').slice(0, 64);
}

function computeRawDbSignature(grantRows, accessRows) {
  let sig = `G:${grantRows.length}`;
  for (const r of grantRows) {
    sig += `\x1e${r.rowid}|${r.grant_id}|${r.project_id}|${r.grant_type}|${r.applied_at}|${r.signature_b64}|${r.payload_json}`;
  }
  sig += `\x1dA:${accessRows.length}`;
  for (const r of accessRows) {
    sig += `\x1e${r.feature_id}|${r.tag_name}|${r.enabled}|${r.grant_id}|${r.updated_at}`;
  }
  return sig;
}

/**
 * Create the tamper-proof SQLite-backed entitlement store and runtime tag-access gate.
 *
 * @param {{
 *   runtimeDb: { db: any, exec: (sql: string) => any, runInTx: <T>(fn: () => T) => T, ensureTagId: (pid: string, meta: any) => number },
 *   tagBus?: any,
 *   getProjectComm?: ((projectId: string) => any) | null,
 *   onEnableCommTags?: ((projectId: string, tags: string[]) => any) | null,
 *   publicKeyPem?: string | null,
 *   privateKeyPem?: string | null,
 *   mode?: 'builder' | 'standalone',
 * }} options
 */
export function createEntitlementStore({
  runtimeDb,
  tagBus = null,
  getProjectComm = null,
  onEnableCommTags = null,
  publicKeyPem = null,
  privateKeyPem = null,
  mode = 'builder',
} = {}) {
  if (!runtimeDb || !runtimeDb.db) {
    throw new Error('createEntitlementStore requires an initialized runtimeDb.');
  }

  runtimeDb.exec(ENTITLEMENT_SCHEMA_DDL);

  const { db, runInTx } = runtimeDb;
  const keyFingerprint = getPublicKeyFingerprint(publicKeyPem);

  const selectGrantsStmt = db.prepare(`
    SELECT rowid, grant_id, project_id, grant_type, payload_json, signature_b64, applied_by, applied_at
    FROM ngx_entitlement_grants
    WHERE project_id = ?
    ORDER BY applied_at ASC, rowid ASC
  `);

  const selectGrantByIdStmt = db.prepare(`
    SELECT grant_id, project_id, grant_type, payload_json, signature_b64, applied_by, applied_at
    FROM ngx_entitlement_grants
    WHERE grant_id = ?
  `);

  const deleteGrantByIdStmt = db.prepare(`
    DELETE FROM ngx_entitlement_grants
    WHERE grant_id = ?
  `);

  const insertGrantStmt = db.prepare(`
    INSERT INTO ngx_entitlement_grants (
      grant_id, project_id, grant_type, payload_json, signature_b64, applied_by, applied_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  const replaceGrantStmt = db.prepare(`
    INSERT OR REPLACE INTO ngx_entitlement_grants (
      grant_id, project_id, grant_type, payload_json, signature_b64, applied_by, applied_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  const selectAccessStmt = db.prepare(`
    SELECT feature_id, tag_name, enabled, grant_id, updated_at
    FROM ngx_feature_tag_access
    WHERE project_id = ?
    ORDER BY feature_id ASC, tag_name ASC
  `);

  const deleteAccessForProjectStmt = db.prepare(`
    DELETE FROM ngx_feature_tag_access
    WHERE project_id = ?
  `);

  const upsertAccessStmt = db.prepare(`
    INSERT INTO ngx_feature_tag_access (
      project_id, feature_id, tag_name, enabled, grant_id, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_id, feature_id, tag_name) DO UPDATE SET
      enabled = excluded.enabled,
      grant_id = excluded.grant_id,
      updated_at = excluded.updated_at
  `);

  const dataVersionStmt = db.prepare('PRAGMA data_version');
  const totalChangesStmt = db.prepare('SELECT total_changes() AS cnt');

  /** @type {Map<string, any>} */
  const verifiedCache = new Map();

  function readDbChangeCounters() {
    const dvRow = dataVersionStmt.get();
    const tcRow = totalChangesStmt.get();
    return {
      dataVersion: Number(dvRow?.data_version ?? 0),
      totalChanges: Number(tcRow?.cnt ?? 0),
    };
  }

  function loadProjectComm(projectId, override = null) {
    if (override) return normalizeCommObject(override);
    if (typeof getProjectComm !== 'function') return { devices: [], mappings: [] };
    try {
      const res = getProjectComm(projectId);
      if (res && typeof res.then === 'function') {
        return { devices: [], mappings: [] };
      }
      return normalizeCommObject(res);
    } catch {
      return { devices: [], mappings: [] };
    }
  }

  function requireProjectId(projectId) {
    const pid = typeof projectId === 'string' ? projectId.trim() : '';
    if (!pid) {
      throw createHttpError(400, 'projectId is required.', { code: 'MISSING_PROJECT_ID' });
    }
    return pid;
  }

  function evaluateFromRows(pid, grantRows, accessRows, counters, nowMs) {
    /** @type {Map<string, Set<string>>} */
    const verifiedByFeature = new Map();
    const verifiedCandidates = [];
    const grantRecords = [];

    let tamperDetected = false;
    let tamperedCount = 0;
    let earliestFutureExpiryMs = Infinity;

    // Pass 1: Parse and cryptographically verify every stored grant row.
    for (const row of grantRows) {
      const parsedPayload = safeParseJson(row.payload_json);
      if (!parsedPayload || typeof parsedPayload !== 'object' || Array.isArray(parsedPayload)) {
        tamperDetected = true;
        tamperedCount += 1;
        grantRecords.push({
          grantId: row.grant_id,
          projectId: row.project_id,
          grantType: row.grant_type,
          issuedAt: null,
          issuedBy: '',
          note: '',
          expiresAt: null,
          appliedBy: row.applied_by || '',
          appliedAt: row.applied_at,
          valid: false,
          expired: false,
          error: 'Corrupted grant payload JSON.',
          features: {},
        });
        continue;
      }

      const verification = verifyEntitlementGrant(
        { payload: parsedPayload, signature: row.signature_b64 },
        publicKeyPem,
        pid
      );

      const columnMismatch =
        row.grant_id !== parsedPayload.grantId ||
        row.grant_type !== parsedPayload.grantType ||
        row.project_id !== pid;

      if (!verification.ok || columnMismatch) {
        const isExpiredOnly = !columnMismatch && verification.code === 'EXPIRED';
        if (!isExpiredOnly) {
          tamperDetected = true;
          tamperedCount += 1;
        }
        grantRecords.push({
          grantId: row.grant_id,
          projectId: row.project_id,
          grantType: row.grant_type,
          issuedAt: parsedPayload.issuedAt || null,
          issuedBy: parsedPayload.issuedBy || '',
          note: parsedPayload.note || '',
          expiresAt: parsedPayload.expiresAt || null,
          appliedBy: row.applied_by || '',
          appliedAt: row.applied_at,
          valid: false,
          expired: isExpiredOnly,
          error: columnMismatch
            ? 'Entitlement grant row metadata does not match signed payload.'
            : verification.error,
          features: parsedPayload.features || {},
        });
        continue;
      }

      const { payload, signature } = verification;
      if (payload.expiresAt) {
        const expMs = Date.parse(payload.expiresAt);
        if (Number.isFinite(expMs) && expMs < earliestFutureExpiryMs) {
          earliestFutureExpiryMs = expMs;
        }
      }

      verifiedCandidates.push({ payload, signature });
      grantRecords.push({
        grantId: payload.grantId,
        projectId: payload.projectId,
        grantType: payload.grantType,
        issuedAt: payload.issuedAt || null,
        issuedBy: payload.issuedBy || '',
        note: payload.note || '',
        expiresAt: payload.expiresAt || null,
        appliedBy: row.applied_by || '',
        appliedAt: row.applied_at,
        valid: true,
        expired: false,
        error: null,
        features: payload.features || {},
      });
    }

    // Pass 2 (M1): Sort verified grants chronologically by signed payload.issuedAt (NEVER unsigned applied_at),
    // with deterministic tie-breaking (base before unlock at identical ms, then payload.grantId).
    verifiedCandidates.sort((a, b) => {
      const aMs = Date.parse(a.payload.issuedAt) || 0;
      const bMs = Date.parse(b.payload.issuedAt) || 0;
      if (aMs !== bMs) return aMs - bMs;
      if (a.payload.grantType !== b.payload.grantType) {
        return a.payload.grantType === 'base' ? -1 : 1;
      }
      if (a.payload.grantId !== b.payload.grantId) {
        return a.payload.grantId < b.payload.grantId ? -1 : 1;
      }
      return 0;
    });

    const verifiedRawGrants = verifiedCandidates.map(({ payload, signature }) => ({ payload, signature }));

    for (const { payload } of verifiedCandidates) {
      const features = payload.features || {};
      if (payload.grantType === 'base') {
        verifiedByFeature.clear();
        for (const [fid, spec] of Object.entries(features)) {
          if (FORBIDDEN_KEYS.has(fid)) continue;
          const allowSet = new Set();
          for (const tag of spec?.enable || []) {
            const t = typeof tag === 'string' ? tag.trim() : '';
            if (t) allowSet.add(t);
          }
          for (const tag of spec?.disable || []) {
            const t = typeof tag === 'string' ? tag.trim() : '';
            if (t) allowSet.delete(t);
          }
          verifiedByFeature.set(fid, allowSet);
        }
      } else if (payload.grantType === 'unlock') {
        for (const [fid, spec] of Object.entries(features)) {
          if (FORBIDDEN_KEYS.has(fid)) continue;
          let allowSet = verifiedByFeature.get(fid);
          if (!allowSet) {
            allowSet = new Set();
            verifiedByFeature.set(fid, allowSet);
          }
          for (const tag of spec?.enable || []) {
            const t = typeof tag === 'string' ? tag.trim() : '';
            if (t) allowSet.add(t);
          }
          for (const tag of spec?.disable || []) {
            const t = typeof tag === 'string' ? tag.trim() : '';
            if (t) allowSet.delete(t);
          }
        }
      }
    }

    // Audit every enabled row in ngx_feature_tag_access against cryptographically verified replay.
    // Tampered rows are flagged and NEVER added to verifiedByFeature!
    for (const row of accessRows) {
      if (Number(row.enabled) === 1) {
        const authorized = verifiedByFeature.get(row.feature_id)?.has(row.tag_name) === true;
        if (!authorized) {
          tamperDetected = true;
          tamperedCount += 1;
        }
      }
    }

    // C4: Standalone runtimes configured with a vendor public key fail CLOSED if the grant table is wiped.
    // Legacy builder/unkeyed projects with zero grants and zero tampering remain backward-compatible (enforced = false).
    const failClosedStandalone = mode === 'standalone' && Boolean(publicKeyPem);
    if (failClosedStandalone && grantRows.length === 0) {
      tamperDetected = true;
      tamperedCount += 1;
    }
    const enforced = failClosedStandalone || grantRows.length > 0 || tamperDetected;

    const state = {
      projectId: pid,
      enforced,
      tamperDetected,
      tamperedCount,
      verifiedByFeature,
      verifiedRawGrants,
      grantRecords,
      rawDbSig: computeRawDbSignature(grantRows, accessRows),
      dataVersion: counters.dataVersion,
      totalChanges: counters.totalChanges,
      verifiedAtMs: nowMs,
      earliestFutureExpiryMs,
    };

    verifiedCache.set(pid, state);
    return state;
  }

  /**
   * Re-read SQLite grant & access tables for a project, re-verify every Ed25519 signature,
   * replay valid grants chronologically, and detect any unauthorized SQLite tampering.
   *
   * @param {string} projectId
   */
  function rebuildVerifiedProject(projectId) {
    const pid = String(projectId || '').trim();
    if (!pid) {
      return {
        projectId: '',
        enforced: false,
        tamperDetected: false,
        tamperedCount: 0,
        verifiedByFeature: new Map(),
        verifiedRawGrants: [],
        grantRecords: [],
        rawDbSig: '',
        dataVersion: 0,
        totalChanges: 0,
        verifiedAtMs: Date.now(),
        earliestFutureExpiryMs: Infinity,
      };
    }

    const nowMs = Date.now();
    const counters = readDbChangeCounters();
    const grantRows = selectGrantsStmt.all(pid);
    const accessRows = selectAccessStmt.all(pid);
    return evaluateFromRows(pid, grantRows, accessRows, counters, nowMs);
  }

  /**
   * Force an immediate full SQLite + Ed25519 integrity audit for a project.
   *
   * @param {string} projectId
   */
  function verifyIntegrityNow(projectId) {
    const state = rebuildVerifiedProject(projectId);
    return {
      projectId: state.projectId,
      enforced: state.enforced,
      tamperDetected: state.tamperDetected,
      tamperedCount: state.tamperedCount,
      grantCount: state.grantRecords.length,
      validGrantCount: state.verifiedRawGrants.length,
    };
  }

  /**
   * Fast cache lookup with automatic instant tamper detection across BOTH same-connection
   * (total_changes) and external-connection (PRAGMA data_version) SQLite modifications.
   *
   * @param {string} projectId
   */
  function getVerifiedState(projectId) {
    const pid = String(projectId || '').trim();
    if (!pid) {
      return rebuildVerifiedProject('');
    }

    const cached = verifiedCache.get(pid);
    if (!cached) {
      return rebuildVerifiedProject(pid);
    }

    const nowMs = Date.now();
    if (nowMs > cached.earliestFutureExpiryMs) {
      return rebuildVerifiedProject(pid);
    }

    const counters = readDbChangeCounters();
    const dbModified =
      counters.dataVersion !== cached.dataVersion ||
      counters.totalChanges !== cached.totalChanges;
    const ttlExpired = (nowMs - cached.verifiedAtMs) >= CACHE_RECHECK_TTL_MS;

    if (!dbModified && !ttlExpired) {
      return cached;
    }

    // DB changed (possibly in another table like historian) or TTL elapsed.
    // Check raw entitlement table rows first to avoid unnecessary Ed25519 re-verification when untouched.
    const grantRows = selectGrantsStmt.all(pid);
    const accessRows = selectAccessStmt.all(pid);
    const rawDbSig = computeRawDbSignature(grantRows, accessRows);

    if (rawDbSig === cached.rawDbSig) {
      cached.dataVersion = counters.dataVersion;
      cached.totalChanges = counters.totalChanges;
      cached.verifiedAtMs = nowMs;
      return cached;
    }

    return evaluateFromRows(pid, grantRows, accessRows, counters, nowMs);
  }

  /**
   * Invalidate cached verified state for one project (or all projects if omitted).
   *
   * @param {string} [projectId]
   */
  function invalidate(projectId) {
    if (projectId) {
      verifiedCache.delete(String(projectId).trim());
    } else {
      verifiedCache.clear();
    }
  }

  /**
   * Returns true when cryptographic entitlements are enforced for this project.
   *
   * @param {string} projectId
   * @returns {boolean}
   */
  function hasEntitlements(projectId) {
    return getVerifiedState(projectId).enforced;
  }

  /**
   * Fast verified check whether a tag is authorized for a given feature.
   * Returns true for legacy projects with zero grants and zero tampering.
   *
   * @param {string} projectId
   * @param {string} featureId
   * @param {string} tagName
   * @returns {boolean}
   */
  function isTagEnabled(projectId, featureId, tagName) {
    const state = getVerifiedState(projectId);
    if (!state.enforced) return true;
    const fid = typeof featureId === 'string' ? featureId.trim() : '';
    const tag = typeof tagName === 'string' ? tagName.trim() : '';
    if (!fid || !tag) return false;
    return state.verifiedByFeature.get(fid)?.has(tag) === true;
  }

  /**
   * Return a copy of the verified allowed tag Set for a feature, or null if entitlements are not enforced.
   *
   * @param {string} projectId
   * @param {string} featureId
   * @returns {Set<string> | null}
   */
  function getAllowedTagSet(projectId, featureId) {
    const state = getVerifiedState(projectId);
    if (!state.enforced) return null;
    const fid = typeof featureId === 'string' ? featureId.trim() : '';
    const allowed = state.verifiedByFeature.get(fid);
    return allowed ? new Set(allowed) : new Set();
  }

  /**
   * Return the union of all cryptographically verified enabled tags across all features,
   * or null when entitlements are not enforced for this project.
   *
   * @param {string} projectId
   * @returns {Set<string> | null}
   */
  function getAllEntitledTagSet(projectId) {
    const state = getVerifiedState(projectId);
    if (!state.enforced) return null;
    const union = new Set();
    for (const allowed of state.verifiedByFeature.values()) {
      for (const tagName of allowed) {
        union.add(tagName);
      }
    }
    return union;
  }

  /**
   * Filter an array of tag names or tag objects against the verified allowlist for a feature.
   * Preserves the original array when entitlements are not enforced for the project.
   *
   * @template T
   * @param {string} projectId
   * @param {string} featureId
   * @param {T[]} items
   * @param {(item: T) => string | null | undefined} [getTagName]
   * @returns {T[]}
   */
  function filterTagsForFeature(
    projectId,
    featureId,
    items,
    getTagName = (item) => (typeof item === 'string' ? item : item?.tag)
  ) {
    if (!Array.isArray(items)) return [];
    const state = getVerifiedState(projectId);
    if (!state.enforced) return items;
    const fid = typeof featureId === 'string' ? featureId.trim() : '';
    const allowed = state.verifiedByFeature.get(fid);
    if (!allowed || allowed.size === 0) return [];
    return items.filter((item) => {
      const tag = getTagName(item);
      return typeof tag === 'string' && allowed.has(tag.trim());
    });
  }

  /**
   * Perform a fresh integrity audit and return full per-feature entitlement status for a project.
   *
   * @param {string} projectId
   * @param {any} [commConfigOverride]
   */
  function getProjectEntitlementStatus(projectId, commConfigOverride = null) {
    const pid = requireProjectId(projectId);
    const state = rebuildVerifiedProject(pid);
    const comm = loadProjectComm(pid, commConfigOverride);
    const commTags = dedupeOrderedStrings(comm.mappings.map((m) => m?.tag));

    const featureIdSet = new Set(MODULE_CATALOG.map((m) => m.id));
    for (const fid of state.verifiedByFeature.keys()) {
      featureIdSet.add(fid);
    }

    const features = {};
    for (const fid of featureIdSet) {
      if (!state.enforced) {
        features[fid] = {
          enabled: [...commTags],
          disabled: [],
          enabledCount: commTags.length,
          disabledCount: 0,
        };
      } else {
        const allowed = state.verifiedByFeature.get(fid) || new Set();
        const enabledInCommOrder = commTags.filter((t) => allowed.has(t));
        const commTagSet = new Set(commTags);
        const extraEnabled = [...allowed].filter((t) => !commTagSet.has(t)).sort();
        const enabled = [...enabledInCommOrder, ...extraEnabled];
        const disabled = commTags.filter((t) => !allowed.has(t));
        features[fid] = {
          enabled,
          disabled,
          enabledCount: enabled.length,
          disabledCount: disabled.length,
        };
      }
    }

    const allDisabledTags = state.enforced
      ? commTags.filter((tag) => {
          for (const fid of featureIdSet) {
            if (state.verifiedByFeature.get(fid)?.has(tag)) return false;
          }
          return true;
        })
      : [];

    let entitledTags;
    if (!state.enforced) {
      entitledTags = [...commTags];
    } else {
      const union = new Set();
      for (const allowed of state.verifiedByFeature.values()) {
        for (const tagName of allowed) {
          union.add(tagName);
        }
      }
      entitledTags = [...union].sort();
    }

    return {
      ok: true,
      projectId: pid,
      mode,
      enforced: state.enforced,
      tamperDetected: state.tamperDetected,
      tamperedCount: state.tamperedCount,
      publicKeyFingerprint: keyFingerprint,
      canIssueGrants: Boolean(privateKeyPem),
      totalCommTags: commTags.length,
      entitledTags,
      features,
      allDisabledTags,
      grants: state.grantRecords,
    };
  }

  /**
   * Verify and atomically persist a signed Ed25519 grant (base or unlock).
   *
   * @param {{
   *   projectId: string,
   *   rawGrant: unknown,
   *   actor?: string,
   *   allowReplaceBase?: boolean,
   * }} params
   */
  function applySignedGrant({
    projectId,
    rawGrant,
    actor = 'engineer',
    allowReplaceBase = true,
  } = {}) {
    const pid = requireProjectId(projectId);
    const verification = verifyEntitlementGrant(rawGrant, publicKeyPem, pid);
    if (!verification.ok) {
      throw createHttpError(verification.status || 403, verification.error, {
        code: verification.code || 'ENTITLEMENT_VERIFICATION_FAILED',
      });
    }

    const { payload, signature } = verification;
    const cleanActor = typeof actor === 'string' && actor.trim() ? actor.trim().slice(0, 120) : 'engineer';

    const existing = selectGrantByIdStmt.get(payload.grantId);
    if (existing) {
      const canReplace = allowReplaceBase && payload.grantType === 'base';
      if (!canReplace) {
        throw createHttpError(409, `Entitlement grant "${payload.grantId}" has already been applied.`, {
          code: 'ALREADY_APPLIED',
          grantId: payload.grantId,
        });
      }
    }

    const prevState = rebuildVerifiedProject(pid);
    const prevAccessRows = selectAccessStmt.all(pid);
    const comm = loadProjectComm(pid);
    const commTags = dedupeOrderedStrings(comm.mappings.map((m) => m?.tag));
    const deviceById = new Map(comm.devices.filter((d) => d?.id).map((d) => [d.id, d]));
    const mappingByTag = new Map(comm.mappings.filter((m) => m?.tag).map((m) => [m.tag, m]));

    const appliedAt = new Date().toISOString();
    const payloadJson = JSON.stringify(payload);

    runInTx(() => {
      if (existing && allowReplaceBase && payload.grantType === 'base') {
        replaceGrantStmt.run(
          payload.grantId,
          pid,
          payload.grantType,
          payloadJson,
          signature,
          cleanActor,
          appliedAt
        );
      } else {
        insertGrantStmt.run(
          payload.grantId,
          pid,
          payload.grantType,
          payloadJson,
          signature,
          cleanActor,
          appliedAt
        );
      }

      if (payload.grantType === 'base') {
        deleteAccessForProjectStmt.run(pid);
        const featureIds = new Set(Object.keys(payload.features || {}));
        if (commTags.length > 0) {
          for (const entry of MODULE_CATALOG) {
            featureIds.add(entry.id);
          }
        }
        for (const fid of featureIds) {
          const spec = payload.features?.[fid];
          const disabledSet = new Set(dedupeOrderedStrings(spec?.disable || []));
          const enabledSet = new Set(
            dedupeOrderedStrings(spec?.enable || []).filter((t) => !disabledSet.has(t))
          );
          const allTagsForFid = new Set([
            ...commTags,
            ...enabledSet,
            ...disabledSet,
          ]);
          for (const tagName of allTagsForFid) {
            upsertAccessStmt.run(
              pid,
              fid,
              tagName,
              enabledSet.has(tagName) ? 1 : 0,
              payload.grantId,
              appliedAt
            );
          }
        }
      } else {
        for (const [fid, spec] of Object.entries(payload.features || {})) {
          for (const tagName of dedupeOrderedStrings(spec?.enable || [])) {
            upsertAccessStmt.run(pid, fid, tagName, 1, payload.grantId, appliedAt);
          }
          for (const tagName of dedupeOrderedStrings(spec?.disable || [])) {
            upsertAccessStmt.run(pid, fid, tagName, 0, payload.grantId, appliedAt);
          }
        }
      }
    });

    const nextState = rebuildVerifiedProject(pid);

    const newlyEnabledSet = new Set();
    for (const [fid, spec] of Object.entries(payload.features || {})) {
      const nextAllowed = nextState.verifiedByFeature.get(fid);
      const prevAllowed = prevState.enforced ? prevState.verifiedByFeature.get(fid) : null;
      for (const tagName of dedupeOrderedStrings(spec?.enable || [])) {
        if (nextAllowed?.has(tagName) && !prevAllowed?.has(tagName)) {
          newlyEnabledSet.add(tagName);
        }
      }
    }
    const newlyEnabledTags = [...newlyEnabledSet].sort();

    // M2: Filter unlockedMappings strictly to tags present in nextState's union of verified enabled tags across valid features.
    const verifiedEntitledTags = new Set();
    for (const [fid, allowed] of nextState.verifiedByFeature.entries()) {
      if (!KNOWN_FEATURE_IDS.has(fid)) continue;
      for (const tagName of allowed) {
        verifiedEntitledTags.add(tagName);
      }
    }
    const rawUnlockedMappings = Array.isArray(payload.tagMappings) ? payload.tagMappings : [];
    const verifiedUnlockedMappings = rawUnlockedMappings.filter(
      (m) => m && typeof m.tag === 'string' && verifiedEntitledTags.has(m.tag.trim())
    );
    const unlockedMappingByTag = new Map(
      verifiedUnlockedMappings.map((m) => [m.tag.trim(), m])
    );

    const tagsToEnsure = new Set(newlyEnabledTags);
    for (const tagName of unlockedMappingByTag.keys()) {
      tagsToEnsure.add(tagName);
    }

    for (const tagName of tagsToEnsure) {
      const mapping = mappingByTag.get(tagName) || unlockedMappingByTag.get(tagName);
      const device = mapping?.deviceId ? deviceById.get(mapping.deviceId) : null;
      try {
        runtimeDb.ensureTagId(pid, {
          tagName,
          deviceId: mapping?.deviceId || null,
          deviceName: device?.name || mapping?.deviceId || null,
          protocol: device?.protocol || null,
          dataType: mapping?.type || mapping?.dataType || null,
          unit: mapping?.unit || null,
          access: mapping?.access || null,
        });
      } catch {
        // Keep entitlement commit durable even if tag registry metadata is minimal.
      }
    }

    if ((newlyEnabledTags.length > 0 || verifiedUnlockedMappings.length > 0) && typeof onEnableCommTags === 'function') {
      try {
        const res = onEnableCommTags(pid, newlyEnabledTags, verifiedUnlockedMappings);
        if (res && typeof res.catch === 'function') {
          res.catch((asyncErr) => {
            tagBus?.emitEvent?.(pid, {
              category: 'CONFIG',
              severity: 'warn',
              action: 'ENTITLEMENT_COMM_SYNC_ERROR',
              target: payload.grantId,
              actor: cleanActor,
              source: 'entitlement-store',
              detail: `Async onEnableCommTags failed for ${payload.grantId}: ${String(asyncErr?.message || asyncErr)}`,
            });
          });
        }
      } catch (commErr) {
        // H3: Roll back the grant and access tables so there are zero orphaned grants and retries do not hit 409 ALREADY_APPLIED.
        try {
          runInTx(() => {
            if (existing && allowReplaceBase && payload.grantType === 'base') {
              replaceGrantStmt.run(
                existing.grant_id,
                existing.project_id,
                existing.grant_type,
                existing.payload_json,
                existing.signature_b64,
                existing.applied_by,
                existing.applied_at
              );
            } else {
              deleteGrantByIdStmt.run(payload.grantId);
            }
            deleteAccessForProjectStmt.run(pid);
            for (const row of prevAccessRows) {
              upsertAccessStmt.run(
                pid,
                row.feature_id,
                row.tag_name,
                row.enabled,
                row.grant_id,
                row.updated_at
              );
            }
          });
          invalidate(pid);
        } catch {
          invalidate(pid);
        }
        tagBus?.emitEvent?.(pid, {
          category: 'CONFIG',
          severity: 'warn',
          action: 'ENTITLEMENT_COMM_SYNC_FAILED',
          target: payload.grantId,
          actor: cleanActor,
          source: 'entitlement-store',
          detail: `Rolled back grant ${payload.grantId} after onEnableCommTags failure: ${String(commErr?.message || commErr)}`,
        });
        throw createHttpError(
          Number.isInteger(commErr?.status) ? commErr.status : 500,
          `Failed to synchronize unlocked communication tags: ${String(commErr?.message || commErr)}`,
          { code: commErr?.code || 'COMM_SYNC_FAILED' }
        );
      }
    }

    const detail = payload.grantType === 'base'
      ? `Applied signed base entitlement grant ${payload.grantId} (${newlyEnabledTags.length} enabled tag(s))`
      : `Applied signed unlock grant ${payload.grantId} (${newlyEnabledTags.length} newly enabled tag(s))`;

    tagBus?.emit?.('entitlement-updated', {
      projectId: pid,
      grantId: payload.grantId,
      grantType: payload.grantType,
      features: payload.features,
      enabledTags: newlyEnabledTags,
    });

    tagBus?.emitEvent?.(pid, {
      category: 'CONFIG',
      severity: 'info',
      action: payload.grantType === 'base' ? 'ENTITLEMENT_BASE_SAVED' : 'ENTITLEMENT_UNLOCK',
      target: payload.grantId,
      actor: cleanActor,
      source: 'entitlement-store',
      detail,
      metadata: {
        grantId: payload.grantId,
        grantType: payload.grantType,
        newlyEnabledTags,
        issuedBy: payload.issuedBy,
        note: payload.note,
        expiresAt: payload.expiresAt,
      },
    });

    return {
      ok: true,
      grantId: payload.grantId,
      grantType: payload.grantType,
      newlyEnabledTags,
      status: getProjectEntitlementStatus(pid),
    };
  }

  function buildBaseFeaturesFromMatrix(pid, featureTagMatrix) {
    if (!featureTagMatrix || typeof featureTagMatrix !== 'object' || Array.isArray(featureTagMatrix)) {
      throw createHttpError(400, 'featureTagMatrix must be an object mapping featureId to tags.', {
        code: 'INVALID_FEATURE_TAG_MATRIX',
      });
    }

    const comm = loadProjectComm(pid);
    const commTags = dedupeOrderedStrings(comm.mappings.map((m) => m?.tag));

    const features = Object.create(null);
    for (const [rawFid, rawVal] of Object.entries(featureTagMatrix)) {
      const fid = String(rawFid || '').trim();
      if (FORBIDDEN_KEYS.has(rawFid) || FORBIDDEN_KEYS.has(fid)) {
        throw createHttpError(400, `Forbidden feature key "${rawFid}".`, {
          code: 'INVALID_FEATURE_TAG_MATRIX',
        });
      }
      if (!fid) continue;
      if (typeof rawVal === 'string' && rawVal.trim().toUpperCase() === 'ALL') {
        features[fid] = { enable: [...commTags], disable: [] };
      } else if (Array.isArray(rawVal)) {
        features[fid] = { enable: dedupeOrderedStrings(rawVal), disable: [] };
      } else if (rawVal && typeof rawVal === 'object') {
        features[fid] = {
          enable: dedupeOrderedStrings(rawVal.enable || []),
          disable: dedupeOrderedStrings(rawVal.disable || []),
        };
      }
    }
    return features;
  }

  /**
   * Builder-only (H2): Sign an ephemeral export-only `base` entitlement grant IN MEMORY ONLY
   * without mutating Builder's runtime.sqlite database or verified cache.
   *
   * @param {{
   *   projectId: string,
   *   featureTagMatrix: Record<string, string[] | 'ALL' | { enable?: string[], disable?: string[] }>,
   *   issuedBy?: string,
   *   note?: string,
   * }} params
   */
  function signEphemeralBaseGrant({
    projectId,
    featureTagMatrix = {},
    issuedBy = 'NGX Builder Export',
    note = 'Ephemeral export base grant',
  } = {}) {
    if (!privateKeyPem) {
      throw createHttpError(403, 'Base entitlement signing is only permitted in Builder mode.', {
        code: 'SIGNING_NOT_AVAILABLE',
      });
    }
    const pid = requireProjectId(projectId);
    const features = buildBaseFeaturesFromMatrix(pid, featureTagMatrix);
    const signed = signEntitlementGrant(
      {
        projectId: pid,
        grantType: 'base',
        issuedBy,
        note,
        features,
        expiresAt: null,
      },
      privateKeyPem
    );
    return {
      payload: signed.payload,
      signature: signed.signature,
      token: signed.token,
      keyFingerprint,
    };
  }

  /**
   * Builder-only: sign and immediately apply a `base` entitlement grant from a feature-tag matrix.
   *
   * @param {{
   *   projectId: string,
   *   featureTagMatrix: Record<string, string[] | 'ALL' | { enable?: string[], disable?: string[] }>,
   *   issuedBy?: string,
   *   note?: string,
   *   actor?: string,
   * }} params
   */
  function issueBaseGrant({
    projectId,
    featureTagMatrix = {},
    issuedBy = 'NGX Engineer',
    note = 'Base feature build',
    actor = 'engineer',
  } = {}) {
    if (!privateKeyPem) {
      throw createHttpError(403, 'Base entitlement signing is only permitted in Builder mode.', {
        code: 'SIGNING_NOT_AVAILABLE',
      });
    }
    const pid = requireProjectId(projectId);
    const features = buildBaseFeaturesFromMatrix(pid, featureTagMatrix);

    const signed = signEntitlementGrant(
      {
        projectId: pid,
        grantType: 'base',
        issuedBy,
        note,
        features,
        expiresAt: null,
      },
      privateKeyPem
    );

    const applied = applySignedGrant({
      projectId: pid,
      rawGrant: { payload: signed.payload, signature: signed.signature },
      actor,
      allowReplaceBase: true,
    });

    return {
      ...applied,
      grant: { payload: signed.payload, signature: signed.signature },
      token: signed.token,
      keyFingerprint,
    };
  }

  /**
   * Builder-only: validate tags against saved comm mappings and sign an incremental `unlock` grant.
   *
   * @param {{
   *   projectId: string,
   *   features: Record<string, { enable?: string[], disable?: string[] } | string[]>,
   *   issuedBy?: string,
   *   note?: string,
   *   expiresAt?: string | null,
   *   applyLocally?: boolean,
   *   actor?: string,
   * }} params
   */
  function issueUnlockGrant({
    projectId,
    features = {},
    tagMappings = [],
    issuedBy = 'NGX Engineer',
    note = '',
    expiresAt = null,
    applyLocally = false,
    actor = 'engineer',
  } = {}) {
    if (!privateKeyPem) {
      throw createHttpError(403, 'Unlock key generation is only permitted in Builder mode.', {
        code: 'SIGNING_NOT_AVAILABLE',
      });
    }
    const pid = requireProjectId(projectId);
    if (!features || typeof features !== 'object' || Array.isArray(features)) {
      throw createHttpError(400, 'features must be an object specifying enable/disable tags per feature.', {
        code: 'INVALID_FEATURES',
      });
    }

    const normalizedTagMappings =
      tagMappings !== undefined && tagMappings !== null
        ? normalizeTagMappings(tagMappings)
        : [];

    const normalizedFeatures = Object.create(null);
    const requestedTags = new Set();
    const netEnabledRequestedTags = new Set();

    for (const [rawFid, rawSpec] of Object.entries(features)) {
      const fid = String(rawFid || '').trim();
      if (FORBIDDEN_KEYS.has(rawFid) || FORBIDDEN_KEYS.has(fid)) {
        throw createHttpError(400, `Forbidden feature key "${rawFid}".`, {
          code: 'INVALID_FEATURES',
        });
      }
      if (!fid) continue;
      if (!KNOWN_FEATURE_IDS.has(fid)) {
        throw createHttpError(400, `Unknown feature ID "${fid}".`, {
          code: 'UNKNOWN_FEATURE_ID',
        });
      }
      let enable = [];
      let disable = [];
      if (Array.isArray(rawSpec)) {
        enable = dedupeOrderedStrings(rawSpec);
      } else if (rawSpec && typeof rawSpec === 'object') {
        enable = dedupeOrderedStrings(rawSpec.enable || []);
        disable = dedupeOrderedStrings(rawSpec.disable || []);
      }
      if (enable.length === 0 && disable.length === 0) continue;
      normalizedFeatures[fid] = { enable, disable };
      const disabledInFid = new Set(disable);
      for (const t of enable) {
        requestedTags.add(t);
        if (!disabledInFid.has(t)) {
          netEnabledRequestedTags.add(t);
        }
      }
      for (const t of disable) requestedTags.add(t);
    }

    if (requestedTags.size === 0) {
      throw createHttpError(400, 'Unlock grant must specify at least one tag to enable or disable.', {
        code: 'EMPTY_UNLOCK_GRANT',
      });
    }

    for (const m of normalizedTagMappings) {
      if (!netEnabledRequestedTags.has(m.tag)) {
        throw createHttpError(
          400,
          `Unlock tagMapping "${m.tag}" must be net-enabled in at least one feature.`,
          { code: 'INVALID_TAG_MAPPINGS' }
        );
      }
    }

    if (typeof getProjectComm === 'function') {
      const comm = loadProjectComm(pid);
      const knownTags = new Set(dedupeOrderedStrings(comm.mappings.map((m) => m?.tag)));
      const catalogTagSet = new Set(normalizedTagMappings.map((m) => m.tag.trim()));
      const unknownTags = [...requestedTags]
        .filter((tag) => !knownTags.has(tag) && !catalogTagSet.has(tag))
        .sort();
      if (unknownTags.length > 0) {
        throw createHttpError(
          400,
          `Unlock grant references unknown tag(s) not present in project communication mappings: ${unknownTags.join(', ')}.`,
          { code: 'UNKNOWN_ENTITLEMENT_TAG', unknownTags }
        );
      }
    }

    const signed = signEntitlementGrant(
      {
        projectId: pid,
        grantType: 'unlock',
        issuedBy,
        note,
        features: normalizedFeatures,
        expiresAt,
        ...(normalizedTagMappings.length > 0 ? { tagMappings: normalizedTagMappings } : {}),
      },
      privateKeyPem
    );

    let appliedResult = null;
    if (applyLocally === true) {
      appliedResult = applySignedGrant({
        projectId: pid,
        rawGrant: { payload: signed.payload, signature: signed.signature },
        actor,
        allowReplaceBase: false,
      });
    }

    const filename = `ngx-unlock-${sanitizeFilenameSegment(pid)}-${sanitizeFilenameSegment(signed.payload.grantId)}.ngxkey.json`;

    return {
      ok: true,
      grant: { payload: signed.payload, signature: signed.signature },
      token: signed.token,
      filename,
      keyFingerprint,
      applied: Boolean(applyLocally),
      ...(appliedResult ? { applyResult: appliedResult } : {}),
    };
  }

  /**
   * Seed cryptographically signed grants (e.g. on standalone client ZIP first boot).
   * Every grant is still strictly verified against publicKeyPem; already-applied grants are skipped idempotently.
   *
   * @param {string} projectId
   * @param {Array<unknown>} grantsArray
   */
  function seedVerifiedGrants(projectId, grantsArray) {
    const pid = requireProjectId(projectId);
    if (!Array.isArray(grantsArray) || grantsArray.length === 0) {
      return { ok: true, applied: 0, skipped: 0, results: [] };
    }

    let applied = 0;
    let skipped = 0;
    const results = [];

    for (const rawGrant of grantsArray) {
      const verification = verifyEntitlementGrant(rawGrant, publicKeyPem, pid);
      if (!verification.ok) {
        throw createHttpError(verification.status || 403, verification.error, {
          code: verification.code || 'ENTITLEMENT_SEED_INVALID',
        });
      }
      const existing = selectGrantByIdStmt.get(verification.payload.grantId);
      if (existing) {
        skipped += 1;
        results.push({ grantId: verification.payload.grantId, status: 'skipped' });
        continue;
      }
      const res = applySignedGrant({
        projectId: pid,
        rawGrant: { payload: verification.payload, signature: verification.signature },
        actor: 'standalone-seed',
        allowReplaceBase: false,
      });
      applied += 1;
      results.push({ grantId: res.grantId, status: 'applied', newlyEnabledTags: res.newlyEnabledTags });
    }

    return { ok: true, applied, skipped, results };
  }

  /**
   * Export public key + verified signed grants for standalone ZIP packaging.
   * Strictly NEVER includes privateKeyPem.
   *
   * @param {string} projectId
   */
  function exportBundleForProject(projectId) {
    const pid = requireProjectId(projectId);
    const state = rebuildVerifiedProject(pid);
    return {
      publicKeyPem: publicKeyPem || null,
      keyFingerprint,
      grants: state.verifiedRawGrants.map((g) => ({
        payload: g.payload,
        signature: g.signature,
      })),
    };
  }

  return {
    rebuildVerifiedProject,
    verifyIntegrityNow,
    invalidate,
    hasEntitlements,
    isTagEnabled,
    getAllowedTagSet,
    getAllEntitledTagSet,
    filterTagsForFeature,
    getProjectEntitlementStatus,
    signEphemeralBaseGrant,
    issueBaseGrant,
    issueUnlockGrant,
    applySignedGrant,
    seedVerifiedGrants,
    exportBundleForProject,
  };
}
