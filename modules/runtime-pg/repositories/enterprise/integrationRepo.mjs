// PostgreSQL 16 Integrations repository for mod_integrations:
//   api_keys, webhook_endpoints, webhook_deliveries.
// 100% parameterized SQL ($1, $2, ...) — zero value interpolation.
// NEVER stores plaintext API keys or plaintext webhook HMAC secrets.

import { randomBytes } from 'node:crypto';
import {
  decryptSecret,
  encryptSecret,
  generateUuidV7,
  hashSessionToken,
} from '../../domain/security.mjs';

const VALID_DELIVERY_STATUSES = Object.freeze(new Set(['PENDING', 'DELIVERED', 'DEAD_LETTER']));
const ENCRYPTION_ALG = 'aes-256-gcm';

function normalizeJsonArray(raw, label) {
  if (raw === undefined || raw === null) {
    return [];
  }
  if (!Array.isArray(raw)) {
    throw new TypeError(`${label} must be an array.`);
  }
  return raw;
}

function normalizeJsonValue(raw) {
  if (raw === undefined || raw === null) {
    return {};
  }
  return raw;
}

function resolveKeyForVersion(getEncryptionKey, keyVersion) {
  if (!getEncryptionKey) {
    throw new Error(
      'createIntegrationRepo requires getEncryptionKey option to encrypt or decrypt webhook HMAC secrets.',
    );
  }
  const key =
    typeof getEncryptionKey === 'function'
      ? getEncryptionKey(keyVersion)
      : getEncryptionKey instanceof Map
        ? getEncryptionKey.get(keyVersion)
        : Buffer.isBuffer(getEncryptionKey) || getEncryptionKey instanceof Uint8Array
          ? getEncryptionKey
          : getEncryptionKey?.[keyVersion];

  if (!key) {
    throw new Error(`No encryption key available for keyVersion ${keyVersion}.`);
  }
  return key;
}

function mapApiKeyRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    keyPrefix: String(row.key_prefix),
    name: String(row.name),
    scopesJson: Array.isArray(row.scopes_json) ? row.scopes_json : [],
    isActive: Boolean(row.is_active),
    expiresAtMs:
      row.expires_at_ms !== null && row.expires_at_ms !== undefined
        ? Number(row.expires_at_ms)
        : null,
    lastUsedAtMs:
      row.last_used_at_ms !== null && row.last_used_at_ms !== undefined
        ? Number(row.last_used_at_ms)
        : null,
  };
}

function mapWebhookEndpointRow(row, { includeEncryptedSecret = false } = {}) {
  if (!row) return null;
  const out = {
    id: String(row.id),
    projectId: String(row.project_id),
    name: String(row.name),
    targetUrl: String(row.target_url),
    hasHmacSecret: Boolean(row.encrypted_hmac_secret),
    encryptionKeyVersion: Number(row.encryption_key_version),
    encryptionAlg: String(row.encryption_alg),
    subscribedEventsJson: Array.isArray(row.subscribed_events_json)
      ? row.subscribed_events_json
      : [],
    isActive: Boolean(row.is_active),
    timeoutMs: Number(row.timeout_ms),
    maxRetries: Number(row.max_retries),
  };
  if (includeEncryptedSecret) {
    out.encryptedHmacSecret = String(row.encrypted_hmac_secret);
  }
  return out;
}

function mapWebhookDeliveryRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    endpointId: String(row.endpoint_id),
    eventType: String(row.event_type),
    idempotencyKey: String(row.idempotency_key),
    payloadJson:
      row.payload_json !== null && row.payload_json !== undefined ? row.payload_json : {},
    attemptCount: Number(row.attempt_count),
    httpStatus:
      row.http_status !== null && row.http_status !== undefined ? Number(row.http_status) : null,
    status: String(row.status),
    nextRetryMs:
      row.next_retry_ms !== null && row.next_retry_ms !== undefined
        ? Number(row.next_retry_ms)
        : null,
    createdAtMs: Number(row.created_at_ms),
  };
}

/**
 * Create Integrations PostgreSQL repository (`mod_integrations`).
 *
 * @param {{ query: Function, withTx?: Function }} db
 * @param {{ getEncryptionKey?: ((version: number) => Buffer | Uint8Array) | Map<number, Buffer> | Buffer | Record<number, Buffer> }} [options]
 */
export function createIntegrationRepo(db, { getEncryptionKey } = {}) {
  if (!db || typeof db.query !== 'function') {
    throw new Error('createIntegrationRepo requires a pgPool adapter with query().');
  }

  /**
   * Generate a random API key `ngx_<prefix>_<secret>`, persist ONLY `key_prefix`
   * and SHA-256 `key_hash`, and return `{ record, rawKey }` once.
   */
  async function createApiKey(input) {
    if (!input || typeof input !== 'object') {
      throw new Error('createApiKey requires a payload object.');
    }

    const projectId = String(input.projectId ?? input.project_id ?? '').trim();
    const name = String(input.name ?? '').trim();
    if (!projectId) throw new Error('createApiKey requires projectId.');
    if (!name) throw new Error('createApiKey requires name.');

    const id = input.id ? String(input.id).trim() : generateUuidV7();
    const scopesJson = normalizeJsonArray(
      input.scopesJson !== undefined ? input.scopesJson : input.scopes_json,
      'scopesJson',
    );
    const isActive =
      input.isActive !== undefined
        ? Boolean(input.isActive)
        : input.is_active !== undefined
          ? Boolean(input.is_active)
          : true;
    const rawExpires =
      input.expiresAtMs !== undefined ? input.expiresAtMs : input.expires_at_ms;
    const expiresAtMs =
      rawExpires === undefined || rawExpires === null ? null : Math.trunc(Number(rawExpires));

    if (expiresAtMs !== null && !Number.isFinite(expiresAtMs)) {
      throw new RangeError('createApiKey expiresAtMs must be a finite integer or null.');
    }

    // 4 bytes -> 8 hex chars => "ngx_<8hex>" is 12 chars (strictly within VARCHAR(16)).
    const prefixPart = randomBytes(4).toString('hex');
    const secretPart = randomBytes(24).toString('hex');
    const keyPrefix = `ngx_${prefixPart}`;
    const rawKey = `${keyPrefix}_${secretPart}`;
    const keyHash = hashSessionToken(rawKey);

    const res = await db.query(
      `
      INSERT INTO api_keys (
        id, project_id, key_prefix, key_hash, name,
        scopes_json, is_active, expires_at_ms, last_used_at_ms
      ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, NULL)
      RETURNING id, project_id, key_prefix, name, scopes_json, is_active, expires_at_ms, last_used_at_ms
      `,
      [id, projectId, keyPrefix, keyHash, name, JSON.stringify(scopesJson), isActive, expiresAtMs],
    );

    return {
      record: mapApiKeyRow(res.rows[0]),
      rawKey,
    };
  }

  /**
   * Verify a raw API key for a project.
   * Ensures `is_active = true` and `expires_at_ms` is unset or in the future,
   * atomically updates `last_used_at_ms`, and returns the verified record (or null).
   */
  async function verifyApiKey(projectId, rawKey, nowMs = Date.now()) {
    let pid = projectId;
    let keyStr = rawKey;
    let ts = nowMs;

    if (projectId && typeof projectId === 'object' && rawKey === undefined) {
      pid = projectId.projectId ?? projectId.project_id;
      keyStr = projectId.rawKey ?? projectId.raw_key;
      ts = projectId.nowMs ?? projectId.now_ms ?? Date.now();
    }

    const normalizedProjectId = String(pid ?? '').trim();
    if (!normalizedProjectId || typeof keyStr !== 'string' || keyStr.length === 0) {
      return null;
    }

    const checkTs = Math.trunc(Number(ts));
    if (!Number.isFinite(checkTs)) {
      throw new RangeError('verifyApiKey nowMs must be a finite number.');
    }

    const keyHash = hashSessionToken(keyStr);

    const res = await db.query(
      `
      UPDATE api_keys
      SET last_used_at_ms = $3
      WHERE project_id = $1
        AND key_hash = $2
        AND is_active = true
        AND (expires_at_ms IS NULL OR expires_at_ms > $3)
      RETURNING id, project_id, key_prefix, name, scopes_json, is_active, expires_at_ms, last_used_at_ms
      `,
      [normalizedProjectId, keyHash, checkTs],
    );

    const row = res.rows[0];
    if (!row) {
      return null;
    }

    return {
      ...mapApiKeyRow(row),
      valid: true,
    };
  }

  /**
   * List API keys for a project (never exposes key_hash).
   */
  async function listApiKeys(projectId) {
    const pid = String(projectId ?? '').trim();
    if (!pid) return [];

    const res = await db.query(
      `
      SELECT id, project_id, key_prefix, name, scopes_json, is_active, expires_at_ms, last_used_at_ms
      FROM api_keys
      WHERE project_id = $1
      ORDER BY name ASC, id ASC
      `,
      [pid],
    );
    return res.rows.map(mapApiKeyRow);
  }

  /**
   * Revoke (deactivate) an API key.
   */
  async function revokeApiKey(projectId, keyId) {
    const pid = String(projectId ?? '').trim();
    const kid = String(keyId ?? '').trim();
    if (!pid || !kid) return false;

    const res = await db.query(
      `
      UPDATE api_keys
      SET is_active = false
      WHERE project_id = $1
        AND id = $2
        AND is_active = true
      `,
      [pid, kid],
    );
    return Number(res.rowCount || 0) > 0;
  }

  /**
   * Create a webhook endpoint with AES-256-GCM encrypted HMAC secret.
   */
  async function createWebhookEndpoint(input) {
    if (!input || typeof input !== 'object') {
      throw new Error('createWebhookEndpoint requires a payload object.');
    }

    const projectId = String(input.projectId ?? input.project_id ?? '').trim();
    const name = String(input.name ?? '').trim();
    const targetUrl = String(input.targetUrl ?? input.target_url ?? '').trim();
    const rawHmacSecret =
      input.rawHmacSecret !== undefined ? input.rawHmacSecret : input.raw_hmac_secret;

    if (!projectId) throw new Error('createWebhookEndpoint requires projectId.');
    if (!name) throw new Error('createWebhookEndpoint requires name.');
    if (!targetUrl) throw new Error('createWebhookEndpoint requires targetUrl.');
    let parsedUrl;
    try {
      parsedUrl = new URL(targetUrl);
    } catch {
      throw new Error('createWebhookEndpoint targetUrl must be a valid URL.');
    }
    if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
      throw new Error('createWebhookEndpoint targetUrl must use https: or http: protocol.');
    }
    if (typeof rawHmacSecret !== 'string' || rawHmacSecret.length === 0) {
      throw new Error('createWebhookEndpoint requires a non-empty rawHmacSecret string.');
    }

    const id = input.id ? String(input.id).trim() : generateUuidV7();
    const keyVersion = Number(
      input.keyVersion ?? input.encryptionKeyVersion ?? input.encryption_key_version ?? 1,
    );
    if (!Number.isInteger(keyVersion) || keyVersion < 1) {
      throw new RangeError('createWebhookEndpoint keyVersion must be a positive integer.');
    }

    const subscribedEventsJson = normalizeJsonArray(
      input.subscribedEventsJson !== undefined
        ? input.subscribedEventsJson
        : input.subscribed_events_json,
      'subscribedEventsJson',
    );
    const isActive =
      input.isActive !== undefined
        ? Boolean(input.isActive)
        : input.is_active !== undefined
          ? Boolean(input.is_active)
          : true;
    const timeoutMs = Number(input.timeoutMs ?? input.timeout_ms ?? 5000);
    const maxRetries = Number(input.maxRetries ?? input.max_retries ?? 5);

    if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
      throw new RangeError('createWebhookEndpoint timeoutMs must be a positive integer.');
    }
    if (!Number.isInteger(maxRetries) || maxRetries < 0) {
      throw new RangeError('createWebhookEndpoint maxRetries must be a non-negative integer.');
    }

    const keyBuf = await Promise.resolve(resolveKeyForVersion(getEncryptionKey, keyVersion));
    const encryptedHmacSecret = encryptSecret(rawHmacSecret, keyBuf, keyVersion);

    const res = await db.query(
      `
      INSERT INTO webhook_endpoints (
        id, project_id, name, target_url,
        encrypted_hmac_secret, encryption_key_version, encryption_alg,
        subscribed_events_json, is_active, timeout_ms, max_retries
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11)
      RETURNING
        id, project_id, name, target_url,
        encrypted_hmac_secret, encryption_key_version, encryption_alg,
        subscribed_events_json, is_active, timeout_ms, max_retries
      `,
      [
        id,
        projectId,
        name,
        targetUrl,
        encryptedHmacSecret,
        keyVersion,
        ENCRYPTION_ALG,
        JSON.stringify(subscribedEventsJson),
        isActive,
        timeoutMs,
        maxRetries,
      ],
    );

    return mapWebhookEndpointRow(res.rows[0]);
  }

  /**
   * Fetch a webhook endpoint by ID.
   */
  async function getWebhookEndpointById(endpointId) {
    const eid = String(endpointId ?? '').trim();
    if (!eid) return null;

    const res = await db.query(
      `
      SELECT
        id, project_id, name, target_url,
        encrypted_hmac_secret, encryption_key_version, encryption_alg,
        subscribed_events_json, is_active, timeout_ms, max_retries
      FROM webhook_endpoints
      WHERE id = $1
      `,
      [eid],
    );
    return mapWebhookEndpointRow(res.rows[0]);
  }

  /**
   * List webhook endpoints for a project.
   */
  async function listWebhookEndpoints(projectId) {
    const pid = String(projectId ?? '').trim();
    if (!pid) return [];

    const res = await db.query(
      `
      SELECT
        id, project_id, name, target_url,
        encrypted_hmac_secret, encryption_key_version, encryption_alg,
        subscribed_events_json, is_active, timeout_ms, max_retries
      FROM webhook_endpoints
      WHERE project_id = $1
      ORDER BY name ASC, id ASC
      `,
      [pid],
    );
    return res.rows.map(mapWebhookEndpointRow);
  }

  /**
   * Decrypt a webhook endpoint's AES-256-GCM HMAC secret using the configured key provider.
   */
  function decryptWebhookSecret(endpointOrCiphertext) {
    const ciphertext =
      typeof endpointOrCiphertext === 'string'
        ? endpointOrCiphertext
        : endpointOrCiphertext?.encryptedHmacSecret ?? endpointOrCiphertext?.encrypted_hmac_secret;

    if (typeof ciphertext !== 'string' || ciphertext.length === 0) {
      throw new TypeError('decryptWebhookSecret requires an encrypted ciphertext string or endpoint object.');
    }
    if (!getEncryptionKey) {
      throw new Error(
        'createIntegrationRepo requires getEncryptionKey option to decrypt webhook HMAC secrets.',
      );
    }
    return decryptSecret(ciphertext, getEncryptionKey);
  }

  /**
   * Idempotently enqueue a webhook delivery (`ON CONFLICT (idempotency_key) DO NOTHING`).
   * Returns the mapped delivery with `{ inserted, duplicate, delivery }`.
   */
  async function enqueueWebhookDelivery(input) {
    if (!input || typeof input !== 'object') {
      throw new Error('enqueueWebhookDelivery requires a payload object.');
    }

    const endpointId = String(input.endpointId ?? input.endpoint_id ?? '').trim();
    const eventType = String(input.eventType ?? input.event_type ?? '').trim();
    const idempotencyKey = String(input.idempotencyKey ?? input.idempotency_key ?? '').trim();
    const payloadJson = normalizeJsonValue(
      input.payloadJson !== undefined ? input.payloadJson : input.payload_json,
    );
    const createdAtMs = Math.trunc(Number(input.createdAtMs ?? input.created_at_ms ?? Date.now()));
    const rawNextRetry =
      input.nextRetryMs !== undefined ? input.nextRetryMs : input.next_retry_ms;
    const nextRetryMs =
      rawNextRetry === undefined || rawNextRetry === null ? null : Math.trunc(Number(rawNextRetry));

    if (!endpointId) throw new Error('enqueueWebhookDelivery requires endpointId.');
    if (!eventType) throw new Error('enqueueWebhookDelivery requires eventType.');
    if (!idempotencyKey) throw new Error('enqueueWebhookDelivery requires idempotencyKey.');
    if (!Number.isFinite(createdAtMs)) {
      throw new RangeError('enqueueWebhookDelivery createdAtMs must be finite.');
    }
    if (nextRetryMs !== null && !Number.isFinite(nextRetryMs)) {
      throw new RangeError('enqueueWebhookDelivery nextRetryMs must be finite or null.');
    }

    const insertRes = await db.query(
      `
      INSERT INTO webhook_deliveries (
        endpoint_id, event_type, idempotency_key, payload_json,
        attempt_count, http_status, status, next_retry_ms, created_at_ms
      ) VALUES ($1, $2, $3, $4::jsonb, 0, NULL, 'PENDING', $5, $6)
      ON CONFLICT (idempotency_key) DO NOTHING
      RETURNING
        id, endpoint_id, event_type, idempotency_key, payload_json,
        attempt_count, http_status, status, next_retry_ms, created_at_ms
      `,
      [
        endpointId,
        eventType,
        idempotencyKey,
        JSON.stringify(payloadJson),
        nextRetryMs,
        createdAtMs,
      ],
    );

    if (insertRes.rows[0]) {
      const delivery = mapWebhookDeliveryRow(insertRes.rows[0]);
      return {
        ...delivery,
        inserted: true,
        duplicate: false,
        delivery,
      };
    }

    const existingRes = await db.query(
      `
      SELECT
        id, endpoint_id, event_type, idempotency_key, payload_json,
        attempt_count, http_status, status, next_retry_ms, created_at_ms
      FROM webhook_deliveries
      WHERE idempotency_key = $1
      `,
      [idempotencyKey],
    );

    const existing = mapWebhookDeliveryRow(existingRes.rows[0]);
    return {
      ...(existing || {}),
      inserted: false,
      duplicate: true,
      delivery: existing,
    };
  }

  /**
   * Record the outcome of a webhook delivery attempt (increments `attempt_count`).
   */
  async function markDeliveryResult(input) {
    if (!input || typeof input !== 'object') {
      throw new Error('markDeliveryResult requires a payload object.');
    }

    const deliveryId = Number(input.deliveryId ?? input.delivery_id);
    const status = String(input.status ?? '').trim().toUpperCase();
    const rawHttpStatus =
      input.httpStatus !== undefined ? input.httpStatus : input.http_status;
    const httpStatus =
      rawHttpStatus === undefined || rawHttpStatus === null ? null : Math.trunc(Number(rawHttpStatus));
    const rawNextRetry =
      input.nextRetryMs !== undefined ? input.nextRetryMs : input.next_retry_ms;
    const nextRetryMs =
      rawNextRetry === undefined || rawNextRetry === null
        ? null
        : Math.trunc(Number(rawNextRetry));

    if (!Number.isInteger(deliveryId) || deliveryId <= 0) {
      throw new RangeError('markDeliveryResult requires a positive integer deliveryId.');
    }
    if (!VALID_DELIVERY_STATUSES.has(status)) {
      throw new RangeError(
        `markDeliveryResult status must be one of: PENDING, DELIVERED, DEAD_LETTER. Received "${status}".`,
      );
    }
    if (httpStatus !== null && (!Number.isInteger(httpStatus) || httpStatus < 0 || httpStatus > 999)) {
      throw new RangeError('markDeliveryResult httpStatus must be an integer in [0, 999] or null.');
    }
    if (nextRetryMs !== null && !Number.isFinite(nextRetryMs)) {
      throw new RangeError('markDeliveryResult nextRetryMs must be finite or null.');
    }

    const effectiveNextRetryMs = status === 'PENDING' ? nextRetryMs : null;

    const res = await db.query(
      `
      UPDATE webhook_deliveries
      SET attempt_count = attempt_count + 1,
          status = $2,
          http_status = $3,
          next_retry_ms = $4
      WHERE id = $1
      RETURNING
        id, endpoint_id, event_type, idempotency_key, payload_json,
        attempt_count, http_status, status, next_retry_ms, created_at_ms
      `,
      [deliveryId, status, httpStatus, effectiveNextRetryMs],
    );

    return mapWebhookDeliveryRow(res.rows[0]);
  }

  /**
   * List pending webhook deliveries eligible for dispatch at or before `nowMs`.
   */
  async function listPendingDeliveries(nowMs = Date.now(), limit = 50) {
    const ts = Math.trunc(Number(nowMs));
    const maxRows = Math.max(1, Math.min(1000, Math.trunc(Number(limit) || 50)));
    if (!Number.isFinite(ts)) {
      throw new RangeError('listPendingDeliveries nowMs must be finite.');
    }

    const res = await db.query(
      `
      SELECT
        id, endpoint_id, event_type, idempotency_key, payload_json,
        attempt_count, http_status, status, next_retry_ms, created_at_ms
      FROM webhook_deliveries
      WHERE status = 'PENDING'
        AND (next_retry_ms IS NULL OR next_retry_ms <= $1)
      ORDER BY next_retry_ms ASC NULLS FIRST, id ASC
      LIMIT $2
      `,
      [ts, maxRows],
    );
    return res.rows.map(mapWebhookDeliveryRow);
  }

  return {
    createApiKey,
    verifyApiKey,
    listApiKeys,
    revokeApiKey,
    createWebhookEndpoint,
    getWebhookEndpointById,
    listWebhookEndpoints,
    decryptWebhookSecret,
    enqueueWebhookDelivery,
    markDeliveryResult,
    listPendingDeliveries,
  };
}
