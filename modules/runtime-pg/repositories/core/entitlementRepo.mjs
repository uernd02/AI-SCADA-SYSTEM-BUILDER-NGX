// PostgreSQL 16 repository for core_entitlement_grants and core_feature_tag_access.
// 100% parameterized SQL ($1, $2, ...) — zero value interpolation.

import { randomUUID } from 'node:crypto';

const runInTx = (db, fn) => (typeof db.withTx === 'function' ? db.withTx(fn) : fn(db));

function mapGrantRow(row) {
  if (!row) return null;
  return {
    grantId: String(row.grant_id),
    projectId: String(row.project_id),
    grantType: String(row.grant_type),
    payloadJson: String(row.payload_json),
    signatureEd25519: String(row.signature_ed25519),
    issuedAtMs: Number(row.issued_at_ms),
    expiresAtMs:
      row.expires_at_ms !== null && row.expires_at_ms !== undefined ? Number(row.expires_at_ms) : null,
  };
}

function mapFeatureTagAccessRow(row) {
  if (!row) return null;
  return {
    projectId: String(row.project_id),
    moduleKey: String(row.module_key),
    tagId: Number(row.tag_id),
    allowed: Boolean(row.allowed),
    sourceGrantId:
      row.source_grant_id !== null && row.source_grant_id !== undefined
        ? String(row.source_grant_id)
        : null,
  };
}

/**
 * Create Core Entitlements & Feature-Scoped Tag Access repository.
 *
 * @param {{ query: Function, withTx?: Function }} db
 */
export function createEntitlementRepo(db) {
  if (!db || typeof db.query !== 'function') {
    throw new Error('createEntitlementRepo requires a pgPool adapter with query().');
  }

  async function saveGrant(input) {
    if (!input || typeof input !== 'object') {
      throw new Error('saveGrant requires a grant payload object.');
    }

    const grantId = String(input.grantId ?? input.grant_id ?? '').trim() || randomUUID();
    const projectId = String(input.projectId ?? input.project_id ?? '').trim();
    const grantType = String(input.grantType ?? input.grant_type ?? '').trim();
    const rawPayload = input.payloadJson !== undefined ? input.payloadJson : input.payload_json;
    const payloadJson =
      typeof rawPayload === 'string'
        ? rawPayload
        : rawPayload !== undefined && rawPayload !== null
          ? JSON.stringify(rawPayload)
          : '';
    const signatureEd25519 = String(input.signatureEd25519 ?? input.signature_ed25519 ?? '').trim();
    const issuedAtMs = Number(input.issuedAtMs ?? input.issued_at_ms ?? Date.now());
    const rawExpires = input.expiresAtMs !== undefined ? input.expiresAtMs : input.expires_at_ms;
    const expiresAtMs = rawExpires === null || rawExpires === undefined ? null : Number(rawExpires);

    if (!projectId) throw new Error('saveGrant requires projectId.');
    if (!grantType) throw new Error('saveGrant requires grantType.');
    if (!payloadJson) throw new Error('saveGrant requires payloadJson.');
    if (!signatureEd25519) throw new Error('saveGrant requires signatureEd25519.');

    const res = await db.query(
      `
      INSERT INTO core_entitlement_grants (
        grant_id, project_id, grant_type, payload_json,
        signature_ed25519, issued_at_ms, expires_at_ms
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (grant_id) DO UPDATE SET
        grant_type = EXCLUDED.grant_type,
        payload_json = EXCLUDED.payload_json,
        signature_ed25519 = EXCLUDED.signature_ed25519,
        issued_at_ms = EXCLUDED.issued_at_ms,
        expires_at_ms = EXCLUDED.expires_at_ms
      RETURNING *
      `,
      [grantId, projectId, grantType, payloadJson, signatureEd25519, issuedAtMs, expiresAtMs],
    );
    return mapGrantRow(res.rows[0]);
  }

  async function listGrants(projectId, options = {}) {
    const pid = String(projectId ?? '').trim();
    if (!pid) return [];

    const params = [pid];
    const where = ['project_id = $1'];

    if (options.grantType) {
      params.push(String(options.grantType));
      where.push(`grant_type = $${params.length}`);
    }
    if (options.activeAtMs !== undefined && options.activeAtMs !== null) {
      params.push(Number(options.activeAtMs));
      where.push(`(expires_at_ms IS NULL OR expires_at_ms > $${params.length})`);
    }

    const res = await db.query(
      `
      SELECT *
      FROM core_entitlement_grants
      WHERE ${where.join(' AND ')}
      ORDER BY issued_at_ms DESC, grant_id ASC
      `,
      params,
    );
    return res.rows.map(mapGrantRow);
  }

  async function upsertSingleAccess(runner, entry) {
    const projectId = String(entry.projectId ?? entry.project_id ?? '').trim();
    const moduleKey = String(entry.moduleKey ?? entry.module_key ?? '').trim();
    const tagId = Number(entry.tagId ?? entry.tag_id);
    const allowed = entry.allowed !== undefined ? Boolean(entry.allowed) : true;
    const rawSourceGrant =
      entry.sourceGrantId !== undefined ? entry.sourceGrantId : entry.source_grant_id;
    const sourceGrantId = rawSourceGrant ? String(rawSourceGrant).trim() : null;

    if (!projectId) throw new Error('upsertFeatureTagAccess requires projectId.');
    if (!moduleKey) throw new Error('upsertFeatureTagAccess requires moduleKey.');
    if (!Number.isFinite(tagId)) throw new Error('upsertFeatureTagAccess requires numeric tagId.');

    const res = await runner.query(
      `
      INSERT INTO core_feature_tag_access (
        project_id, module_key, tag_id, allowed, source_grant_id
      ) VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (project_id, module_key, tag_id)
      DO UPDATE SET
        allowed = EXCLUDED.allowed,
        source_grant_id = EXCLUDED.source_grant_id
      RETURNING *
      `,
      [projectId, moduleKey, tagId, allowed, sourceGrantId],
    );
    return mapFeatureTagAccessRow(res.rows[0]);
  }

  async function upsertFeatureTagAccess(inputOrList) {
    if (Array.isArray(inputOrList)) {
      return runInTx(db, async (tx) => {
        const results = [];
        for (const item of inputOrList) {
          results.push(await upsertSingleAccess(tx, item));
        }
        return results;
      });
    }
    if (!inputOrList || typeof inputOrList !== 'object') {
      throw new Error('upsertFeatureTagAccess requires an access entry or array of entries.');
    }
    return upsertSingleAccess(db, inputOrList);
  }

  async function listAllowedTagIdsForModule(projectId, moduleKey) {
    const pid = String(projectId ?? '').trim();
    const mkey = String(moduleKey ?? '').trim();
    if (!pid || !mkey) return [];

    const res = await db.query(
      `
      SELECT fta.tag_id
      FROM core_feature_tag_access fta
      INNER JOIN core_tags t ON t.tag_id = fta.tag_id
      WHERE fta.project_id = $1
        AND fta.module_key = $2
        AND fta.allowed = true
        AND t.deleted_at_ms IS NULL
      ORDER BY fta.tag_id ASC
      `,
      [pid, mkey],
    );
    return res.rows.map((r) => Number(r.tag_id));
  }

  return {
    saveGrant,
    listGrants,
    upsertFeatureTagAccess,
    listAllowedTagIdsForModule,
  };
}
