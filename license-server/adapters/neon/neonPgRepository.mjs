// Neon PostgreSQL Repository Adapter implementing LicenseRepositoryPort.
// - Enforces TLS verify-full (rejects insecure sslmode overrides in connectionString)
// - Handles Neon Scale-to-Zero idle socket disconnects safely via pool.on('error')
// - Interactive transactions + `SELECT ... FOR UPDATE` atomic seat locks
// - Strict unlock_id preservation, active-seat WHERE guards, paginated audit verification.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { AUDIT_GENESIS_HASH } from '../../domain/constants.mjs';
import { isValidUuid } from '../../domain/contracts.mjs';
import { badRequest, conflict } from '../../domain/errors.mjs';
import { computeAuditRowHash } from '../../domain/policies.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_SQL_PATH = path.join(__dirname, 'schema.sql');
const INSECURE_SSLMODES = new Set(['disable', 'allow', 'prefer', 'no-verify']);

function mapCustomer(row) {
  if (!row) return null;
  return {
    customerId: row.customer_id,
    customerCode: row.customer_code,
    companyName: row.company_name,
    contactName: row.contact_name || '',
    contactEmail: row.contact_email || '',
    contactPhone: row.contact_phone || '',
    status: row.status,
    metadata: row.metadata_json || {},
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function mapProject(row) {
  if (!row) return null;
  return {
    projectId: row.project_id,
    customerId: row.customer_id,
    projectName: row.project_name,
    description: row.description || '',
    latestBuildId: row.latest_build_id || null,
    latestBuildSha256: row.latest_build_sha256 || null,
    defaultTagLimit: Number(row.default_tag_limit),
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function mapSigningKey(row) {
  if (!row) return null;
  return {
    keyId: row.key_id,
    suiteName: row.suite_name,
    sigAlgorithms: row.sig_algorithms_json || [],
    kemAlgorithms: row.kem_algorithms_json || [],
    ed25519PublicPem: row.ed25519_public_pem,
    mlDsa65PublicPem: row.mldsa65_public_pem,
    slhDsaPublicPem: row.slhdsa_public_pem,
    x25519PublicPem: row.x25519_public_pem,
    mlKemPublicPem: row.mlkem_public_pem,
    hqcPublicB64: row.hqc_public_b64 || null,
    publicFingerprint: row.public_fingerprint,
    vaultKeyRef: row.vault_key_ref,
    status: row.status,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

function mapLicense(row) {
  if (!row) return null;
  return {
    licenseId: row.license_id,
    customerId: row.customer_id,
    projectId: row.project_id,
    keyPrefix: row.key_prefix,
    keyHash: row.key_hash,
    licenseType: row.license_type,
    redundancyMode: row.redundancy_mode,
    maxSeats: Number(row.max_seats),
    baseTagLimit: Number(row.base_tag_limit),
    currentTagLimit: Number(row.current_tag_limit),
    currentUnlockSeq: Number(row.current_unlock_seq),
    allowedFeatures: Array.isArray(row.allowed_features_json) ? row.allowed_features_json : [],
    allowOfflineForever: Boolean(row.allow_offline_forever),
    allowAirgapActivation: Boolean(row.allow_airgap_activation),
    allowVm: Boolean(row.allow_vm),
    requireHeartbeat: Boolean(row.require_heartbeat),
    heartbeatGraceDays: Number(row.heartbeat_grace_days),
    status: row.status,
    poNumber: row.po_number || '',
    notes: row.notes || '',
    issuedBy: row.issued_by,
    issuedAt: new Date(row.issued_at).toISOString(),
    expiresAt: row.expires_at ? new Date(row.expires_at).toISOString() : null,
    revokedAt: row.revoked_at ? new Date(row.revoked_at).toISOString() : null,
    revocationReason: row.revocation_reason || null,
  };
}

function mapActivation(row) {
  if (!row) return null;
  return {
    activationId: row.activation_id,
    licenseId: row.license_id,
    seatNumber: Number(row.seat_number),
    seatRole: row.seat_role,
    activationMode: row.activation_mode,
    hwFingerprintHash: row.hw_fingerprint_hash,
    hwSignals: row.hw_signals_json || {},
    originHwSignals: row.origin_hw_signals_json || row.hw_signals_json || {},
    driftReactivationCount: Number(row.drift_reactivation_count || 0),
    effectiveTagLimit: Number(row.effective_tag_limit),
    effectiveUnlockSeq: Number(row.effective_unlock_seq || 0),
    machineHostname: row.machine_hostname || '',
    osInfo: row.os_info || '',
    isVm: Boolean(row.is_vm),
    firstIp: row.first_ip || '',
    lastIp: row.last_ip || '',
    ispOrg: row.isp_org || '',
    lastHwMatchScore: Number(row.last_hw_match_score),
    certVersion: Number(row.cert_version),
    status: row.status,
    activatedAt: new Date(row.activated_at).toISOString(),
    lastHeartbeatAt: row.last_heartbeat_at ? new Date(row.last_heartbeat_at).toISOString() : null,
    deactivatedAt: row.deactivated_at ? new Date(row.deactivated_at).toISOString() : null,
    deactivatedBy: row.deactivated_by || null,
    deactivationReason: row.deactivation_reason || null,
  };
}

function mapTagUnlock(row) {
  if (!row) return null;
  return {
    unlockId: row.unlock_id,
    grantId: row.grant_id,
    licenseId: row.license_id,
    projectId: row.project_id,
    unlockSeq: Number(row.unlock_seq),
    unlockKeyPrefix: row.unlock_key_prefix,
    unlockKeyHash: row.unlock_key_hash,
    scope: row.scope,
    targetActivationId: row.target_activation_id || null,
    previousTagLimit: Number(row.previous_tag_limit),
    deltaTags: Number(row.delta_tags),
    newTagLimit: Number(row.new_tag_limit),
    signingKeyId: row.signing_key_id,
    signedPayload: row.signed_payload_json,
    signatures: row.signatures_json,
    opaqueTokenHash: row.opaque_token_hash,
    poNumber: row.po_number || '',
    note: row.note || '',
    status: row.status,
    issuedBy: row.issued_by,
    issuedAt: new Date(row.issued_at).toISOString(),
    expiresAt: row.expires_at ? new Date(row.expires_at).toISOString() : null,
    revokedAt: row.revoked_at ? new Date(row.revoked_at).toISOString() : null,
  };
}

function mapRedemption(row) {
  if (!row) return null;
  return {
    redemptionId: row.redemption_id,
    unlockId: row.unlock_id,
    activationId: row.activation_id,
    redeemedBy: row.redeemed_by,
    redeemedIp: row.redeemed_ip || '',
    redeemedAt: new Date(row.redeemed_at).toISOString(),
  };
}

function mapCert(row) {
  if (!row) return null;
  return {
    certId: row.cert_id,
    licenseId: row.license_id,
    activationId: row.activation_id,
    certVersion: Number(row.cert_version),
    effectiveTagLimit: Number(row.effective_tag_limit),
    effectiveUnlockSeq: Number(row.effective_unlock_seq),
    signingKeyId: row.signing_key_id,
    certPayload: row.cert_payload_json,
    signatures: row.signatures_json,
    certSha3_256: row.cert_sha3_256,
    leaseExpiresAt: row.lease_expires_at ? new Date(row.lease_expires_at).toISOString() : null,
    revoked: Boolean(row.revoked),
    revokedAt: row.revoked_at ? new Date(row.revoked_at).toISOString() : null,
    issuedAt: new Date(row.issued_at).toISOString(),
  };
}

function mapAudit(row) {
  if (!row) return null;
  return {
    logId: Number(row.log_id),
    eventType: row.event_type,
    severity: row.severity,
    licenseId: row.license_id || null,
    activationId: row.activation_id || null,
    unlockId: row.unlock_id || null,
    projectId: row.project_id || null,
    actor: row.actor,
    ipAddress: row.ip_address || '',
    ispOrg: row.isp_org || '',
    hwFingerprintHash: row.hw_fingerprint_hash || '',
    details: row.details_json || {},
    prevHash: row.prev_hash,
    rowHash: row.row_hash,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

function translatePgError(err) {
  if (err && err.code === '23505') {
    throw conflict('UNIQUE_CONSTRAINT_VIOLATION', 'Resource conflict: record or seat already exists.', {
      constraint: err.constraint || null,
    });
  }
  if (err && err.code === '22P02') {
    throw badRequest('INVALID_IDENTIFIER_FORMAT', 'Invalid UUID or identifier syntax.');
  }
  throw err;
}

function sanitizeNeonConnectionString(rawUrl, rejectUnauthorized) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('NEON_LICENSE_DATABASE_URL is not a valid PostgreSQL URL.');
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('NEON_LICENSE_DATABASE_URL must use postgres:// or postgresql:// scheme.');
  }
  const sslMode = String(parsed.searchParams.get('sslmode') || '').trim().toLowerCase();
  if (rejectUnauthorized) {
    if (sslMode && INSECURE_SSLMODES.has(sslMode)) {
      throw new Error(
        `Insecure sslmode="${sslMode}" is forbidden when rejectUnauthorized=true. Use sslmode=verify-full.`
      );
    }
    // Prevent pg@8 from downgrading TLS verification via connection string params
    parsed.searchParams.set('sslmode', 'verify-full');
  }
  return parsed.toString();
}

function createMethods(executor, { inTransaction = false, runInTx = null } = {}) {
  return {
    async upsertSigningKeyPublic(rec) {
      const execute = async (exec) => {
        if ((rec.status || 'active') === 'active') {
          await exec.query(
            `UPDATE signing_keys SET status = 'verify_only', rotated_at = NOW()
             WHERE status = 'active' AND key_id <> $1`,
            [rec.keyId]
          );
        }
        const { rows } = await exec.query(
          `INSERT INTO signing_keys (
            key_id, suite_name, sig_algorithms_json, kem_algorithms_json,
            ed25519_public_pem, mldsa65_public_pem, slhdsa_public_pem,
            x25519_public_pem, mlkem_public_pem, hqc_public_b64,
            public_fingerprint, vault_key_ref, status
          ) VALUES ($1,$2,$3::jsonb,$4::jsonb,$5,$6,$7,$8,$9,$10,$11,$12,$13)
          ON CONFLICT (key_id) DO UPDATE SET
            status = EXCLUDED.status
          RETURNING *`,
          [
            rec.keyId,
            rec.suiteName,
            JSON.stringify(rec.sigAlgorithms),
            JSON.stringify(rec.kemAlgorithms),
            rec.ed25519PublicPem,
            rec.mlDsa65PublicPem,
            rec.slhDsaPublicPem,
            rec.x25519PublicPem,
            rec.mlKemPublicPem,
            rec.hqcPublicB64 || null,
            rec.publicFingerprint,
            rec.vaultKeyRef,
            rec.status || 'active',
          ]
        );
        return mapSigningKey(rows[0]);
      };
      if (inTransaction || !runInTx) return execute(executor);
      return runInTx((tx) => tx.upsertSigningKeyPublic(rec));
    },

    async getActiveSigningKey() {
      const { rows } = await executor.query(
        `SELECT * FROM signing_keys WHERE status = 'active' LIMIT 1`
      );
      return mapSigningKey(rows[0]);
    },

    async listSigningKeys() {
      const { rows } = await executor.query(
        `SELECT * FROM signing_keys ORDER BY created_at DESC`
      );
      return rows.map(mapSigningKey);
    },

    async createCustomer(rec) {
      try {
        const { rows } = await executor.query(
          `INSERT INTO customers (
            customer_code, company_name, contact_name, contact_email, contact_phone, status, metadata_json
          ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)
          RETURNING *`,
          [
            rec.customerCode,
            rec.companyName,
            rec.contactName || '',
            rec.contactEmail || '',
            rec.contactPhone || '',
            rec.status || 'active',
            JSON.stringify(rec.metadata || {}),
          ]
        );
        return mapCustomer(rows[0]);
      } catch (err) {
        translatePgError(err);
      }
    },

    async getCustomerById(customerId) {
      try {
        const { rows } = await executor.query(
          `SELECT * FROM customers WHERE customer_id = $1`,
          [customerId]
        );
        return mapCustomer(rows[0]);
      } catch (err) {
        translatePgError(err);
      }
    },

    async listCustomers() {
      const { rows } = await executor.query(`SELECT * FROM customers ORDER BY created_at DESC`);
      return rows.map(mapCustomer);
    },

    async upsertProject(rec) {
      try {
        const { rows } = await executor.query(
          `INSERT INTO scada_projects (
            project_id, customer_id, project_name, description,
            latest_build_id, latest_build_sha256, default_tag_limit
          ) VALUES ($1,$2,$3,$4,$5,$6,$7)
          ON CONFLICT (project_id) DO UPDATE SET
            project_name = EXCLUDED.project_name,
            description = EXCLUDED.description,
            latest_build_id = COALESCE(EXCLUDED.latest_build_id, scada_projects.latest_build_id),
            latest_build_sha256 = COALESCE(EXCLUDED.latest_build_sha256, scada_projects.latest_build_sha256),
            default_tag_limit = EXCLUDED.default_tag_limit,
            updated_at = NOW()
          WHERE scada_projects.customer_id = EXCLUDED.customer_id
          RETURNING *`,
          [
            rec.projectId,
            rec.customerId,
            rec.projectName,
            rec.description || '',
            rec.latestBuildId || null,
            rec.latestBuildSha256 || null,
            rec.defaultTagLimit,
          ]
        );
        if (!rows[0]) {
          throw conflict(
            'PROJECT_CUSTOMER_CONFLICT',
            `Project "${rec.projectId}" is already registered to a different customer.`
          );
        }
        return mapProject(rows[0]);
      } catch (err) {
        translatePgError(err);
      }
    },

    async getProjectById(projectId) {
      const { rows } = await executor.query(
        `SELECT * FROM scada_projects WHERE project_id = $1`,
        [projectId]
      );
      return mapProject(rows[0]);
    },

    async createInstallLicense(rec) {
      try {
        const { rows } = await executor.query(
          `INSERT INTO install_licenses (
            customer_id, project_id, key_prefix, key_hash, license_type, redundancy_mode,
            max_seats, base_tag_limit, current_tag_limit, current_unlock_seq,
            allowed_features_json, allow_offline_forever, allow_airgap_activation,
            allow_vm, require_heartbeat, heartbeat_grace_days, status,
            po_number, notes, issued_by, issued_at, expires_at
          ) VALUES (
            $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22
          )
          RETURNING *`,
          [
            rec.customerId,
            rec.projectId,
            rec.keyPrefix,
            rec.keyHash,
            rec.licenseType,
            rec.redundancyMode,
            rec.maxSeats,
            rec.baseTagLimit,
            rec.currentTagLimit,
            rec.currentUnlockSeq || 0,
            JSON.stringify(rec.allowedFeatures || []),
            Boolean(rec.allowOfflineForever),
            Boolean(rec.allowAirgapActivation),
            Boolean(rec.allowVm),
            Boolean(rec.requireHeartbeat),
            rec.heartbeatGraceDays,
            rec.status || 'active',
            rec.poNumber || '',
            rec.notes || '',
            rec.issuedBy,
            rec.issuedAt,
            rec.expiresAt || null,
          ]
        );
        return mapLicense(rows[0]);
      } catch (err) {
        translatePgError(err);
      }
    },

    async getLicenseById(licenseId) {
      try {
        const { rows } = await executor.query(
          `SELECT * FROM install_licenses WHERE license_id = $1`,
          [licenseId]
        );
        return mapLicense(rows[0]);
      } catch (err) {
        translatePgError(err);
      }
    },

    async getLicenseByKeyHash(keyHash) {
      const { rows } = await executor.query(
        `SELECT * FROM install_licenses WHERE key_hash = $1`,
        [keyHash]
      );
      return mapLicense(rows[0]);
    },

    async getLicenseByKeyHashForUpdate(keyHash) {
      const { rows } = await executor.query(
        `SELECT * FROM install_licenses WHERE key_hash = $1 FOR UPDATE`,
        [keyHash]
      );
      return mapLicense(rows[0]);
    },

    async getLicenseByIdForUpdate(licenseId) {
      try {
        const { rows } = await executor.query(
          `SELECT * FROM install_licenses WHERE license_id = $1 FOR UPDATE`,
          [licenseId]
        );
        return mapLicense(rows[0]);
      } catch (err) {
        translatePgError(err);
      }
    },

    async listLicenses({ customerId = null, projectId = null } = {}) {
      try {
        const conds = [];
        const params = [];
        if (customerId) {
          params.push(customerId);
          conds.push(`customer_id = $${params.length}`);
        }
        if (projectId) {
          params.push(projectId);
          conds.push(`project_id = $${params.length}`);
        }
        const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
        const { rows } = await executor.query(
          `SELECT * FROM install_licenses ${where} ORDER BY issued_at DESC`,
          params
        );
        return rows.map(mapLicense);
      } catch (err) {
        translatePgError(err);
      }
    },

    async updateLicenseStatus(licenseId, status, reason = null, revokedAt = null) {
      const { rows } = await executor.query(
        `UPDATE install_licenses
         SET status = $2, revocation_reason = COALESCE($3, revocation_reason), revoked_at = COALESCE($4, revoked_at)
         WHERE license_id = $1
         RETURNING *`,
        [licenseId, status, reason, revokedAt]
      );
      return mapLicense(rows[0]);
    },

    async updateLicenseQuota(licenseId, newTagLimit, newUnlockSeq) {
      const { rows } = await executor.query(
        `UPDATE install_licenses
         SET current_tag_limit = GREATEST(current_tag_limit, $2),
             current_unlock_seq = GREATEST(current_unlock_seq, $3)
         WHERE license_id = $1
         RETURNING *`,
        [licenseId, newTagLimit, newUnlockSeq]
      );
      return mapLicense(rows[0]);
    },

    async listActiveActivations(licenseId) {
      const { rows } = await executor.query(
        `SELECT * FROM device_activations WHERE license_id = $1 AND status = 'active' ORDER BY seat_number ASC`,
        [licenseId]
      );
      return rows.map(mapActivation);
    },

    async listActivationsByLicense(licenseId) {
      const { rows } = await executor.query(
        `SELECT * FROM device_activations WHERE license_id = $1 ORDER BY activated_at ASC`,
        [licenseId]
      );
      return rows.map(mapActivation);
    },

    async getActivationById(activationId) {
      try {
        const { rows } = await executor.query(
          `SELECT * FROM device_activations WHERE activation_id = $1`,
          [activationId]
        );
        return mapActivation(rows[0]);
      } catch (err) {
        translatePgError(err);
      }
    },

    async insertActivation(rec) {
      try {
        const { rows } = await executor.query(
          `INSERT INTO device_activations (
            license_id, seat_number, seat_role, activation_mode,
            hw_fingerprint_hash, hw_signals_json, origin_hw_signals_json, drift_reactivation_count,
            effective_tag_limit, effective_unlock_seq,
            machine_hostname, os_info, is_vm, first_ip, last_ip, isp_org,
            last_hw_match_score, cert_version, status, activated_at
          ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,'active',$19)
          RETURNING *`,
          [
            rec.licenseId,
            rec.seatNumber,
            rec.seatRole,
            rec.activationMode,
            rec.hwFingerprintHash,
            JSON.stringify(rec.hwSignals),
            JSON.stringify(rec.originHwSignals || rec.hwSignals),
            rec.driftReactivationCount || 0,
            rec.effectiveTagLimit,
            rec.effectiveUnlockSeq || 0,
            rec.machineHostname || '',
            rec.osInfo || '',
            Boolean(rec.isVm),
            rec.firstIp || '',
            rec.lastIp || '',
            rec.ispOrg || '',
            rec.lastHwMatchScore ?? 100,
            rec.certVersion ?? 1,
            rec.activatedAt,
          ]
        );
        return mapActivation(rows[0]);
      } catch (err) {
        translatePgError(err);
      }
    },

    async updateActivationOnReactivate(activationId, rec) {
      try {
        const { rows } = await executor.query(
          `UPDATE device_activations
           SET hw_fingerprint_hash = $2,
               hw_signals_json = $3::jsonb,
               drift_reactivation_count = drift_reactivation_count + $4,
               machine_hostname = COALESCE(NULLIF($5, ''), machine_hostname),
               os_info = COALESCE(NULLIF($6, ''), os_info),
               last_ip = $7,
               isp_org = COALESCE(NULLIF($8, ''), isp_org),
               last_hw_match_score = $9,
               cert_version = cert_version + 1,
               last_heartbeat_at = $10
           WHERE activation_id = $1 AND status = 'active'
           RETURNING *`,
          [
            activationId,
            rec.hwFingerprintHash,
            JSON.stringify(rec.hwSignals),
            rec.hwDriftDetected ? 1 : 0,
            rec.machineHostname || '',
            rec.osInfo || '',
            rec.lastIp || '',
            rec.ispOrg || '',
            rec.lastHwMatchScore ?? 100,
            rec.nowIso,
          ]
        );
        if (!rows[0]) {
          throw conflict('ACTIVATION_NO_LONGER_ACTIVE', 'Seat was deactivated concurrently.');
        }
        return mapActivation(rows[0]);
      } catch (err) {
        translatePgError(err);
      }
    },

    async updateActivationStatus(activationId, status, deactivatedBy, reason, nowIso) {
      const { rows } = await executor.query(
        `UPDATE device_activations
         SET status = $2, deactivated_by = $3, deactivation_reason = $4, deactivated_at = $5
         WHERE activation_id = $1
         RETURNING *`,
        [activationId, status, deactivatedBy || 'admin', reason || '', nowIso]
      );
      return mapActivation(rows[0]);
    },

    async updateActivationQuotaAndCertVersion(activationId, newTagLimit, newUnlockSeq, nowIso) {
      const { rows } = await executor.query(
        `UPDATE device_activations
         SET effective_tag_limit = GREATEST(effective_tag_limit, $2),
             effective_unlock_seq = GREATEST(effective_unlock_seq, $3),
             cert_version = cert_version + 1,
             last_heartbeat_at = $4
         WHERE activation_id = $1 AND status = 'active'
         RETURNING *`,
        [activationId, newTagLimit, newUnlockSeq, nowIso]
      );
      if (!rows[0]) {
        throw conflict('ACTIVATION_NO_LONGER_ACTIVE', 'Seat was deactivated concurrently.');
      }
      return mapActivation(rows[0]);
    },

    async insertTagUnlock(rec) {
      try {
        const { rows } = await executor.query(
          `INSERT INTO tag_limit_unlocks (
            unlock_id, grant_id, license_id, project_id, unlock_seq, unlock_key_prefix, unlock_key_hash,
            scope, target_activation_id, previous_tag_limit, delta_tags, new_tag_limit,
            signing_key_id, signed_payload_json, signatures_json, opaque_token_hash,
            po_number, note, status, issued_by, issued_at, expires_at
          ) VALUES (
            $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15::jsonb,$16,$17,$18,$19,$20,$21,$22
          )
          RETURNING *`,
          [
            rec.unlockId,
            rec.grantId,
            rec.licenseId,
            rec.projectId,
            rec.unlockSeq,
            rec.unlockKeyPrefix,
            rec.unlockKeyHash,
            rec.scope,
            rec.targetActivationId || null,
            rec.previousTagLimit,
            rec.deltaTags,
            rec.newTagLimit,
            rec.signingKeyId,
            JSON.stringify(rec.signedPayload),
            JSON.stringify(rec.signatures),
            rec.opaqueTokenHash,
            rec.poNumber || '',
            rec.note || '',
            rec.status || 'issued',
            rec.issuedBy,
            rec.issuedAt,
            rec.expiresAt || null,
          ]
        );
        return mapTagUnlock(rows[0]);
      } catch (err) {
        translatePgError(err);
      }
    },

    async getTagUnlockByKeyHash(unlockKeyHash) {
      const { rows } = await executor.query(
        `SELECT * FROM tag_limit_unlocks WHERE unlock_key_hash = $1`,
        [unlockKeyHash]
      );
      return mapTagUnlock(rows[0]);
    },

    async getTagUnlockByGrantId(grantId) {
      const { rows } = await executor.query(
        `SELECT * FROM tag_limit_unlocks WHERE grant_id = $1`,
        [grantId]
      );
      return mapTagUnlock(rows[0]);
    },

    async listTagUnlocksByLicense(licenseId) {
      const { rows } = await executor.query(
        `SELECT * FROM tag_limit_unlocks WHERE license_id = $1 ORDER BY unlock_seq ASC`,
        [licenseId]
      );
      return rows.map(mapTagUnlock);
    },

    async updateTagUnlockStatus(unlockId, status) {
      const { rows } = await executor.query(
        `UPDATE tag_limit_unlocks SET status = $2 WHERE unlock_id = $1 RETURNING *`,
        [unlockId, status]
      );
      return mapTagUnlock(rows[0]);
    },

    async insertTagUnlockRedemption(rec) {
      try {
        const { rows } = await executor.query(
          `INSERT INTO tag_unlock_redemptions (unlock_id, activation_id, redeemed_by, redeemed_ip, redeemed_at)
           VALUES ($1,$2,$3,$4,$5)
           RETURNING *`,
          [rec.unlockId, rec.activationId, rec.redeemedBy, rec.redeemedIp || '', rec.redeemedAt]
        );
        return mapRedemption(rows[0]);
      } catch (err) {
        translatePgError(err);
      }
    },

    async listTagUnlockRedemptions(unlockId) {
      const { rows } = await executor.query(
        `SELECT * FROM tag_unlock_redemptions WHERE unlock_id = $1 ORDER BY redeemed_at ASC`,
        [unlockId]
      );
      return rows.map(mapRedemption);
    },

    async insertIssuedCertificate(rec) {
      const { rows } = await executor.query(
        `INSERT INTO issued_certificates (
          cert_id, license_id, activation_id, cert_version, effective_tag_limit,
          effective_unlock_seq, signing_key_id, cert_payload_json, signatures_json,
          cert_sha3_256, lease_expires_at, issued_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12)
        RETURNING *`,
        [
          rec.certId,
          rec.licenseId,
          rec.activationId,
          rec.certVersion,
          rec.effectiveTagLimit,
          rec.effectiveUnlockSeq,
          rec.signingKeyId,
          JSON.stringify(rec.certPayload),
          JSON.stringify(rec.signatures),
          rec.certSha3_256,
          rec.leaseExpiresAt || null,
          rec.issuedAt,
        ]
      );
      return mapCert(rows[0]);
    },

    async listCertificatesByActivation(activationId) {
      const { rows } = await executor.query(
        `SELECT * FROM issued_certificates WHERE activation_id = $1 ORDER BY cert_version DESC`,
        [activationId]
      );
      return rows.map(mapCert);
    },

    async revokeCertificatesByActivation(activationId, nowIso) {
      await executor.query(
        `UPDATE issued_certificates SET revoked = TRUE, revoked_at = $2 WHERE activation_id = $1 AND revoked = FALSE`,
        [activationId, nowIso]
      );
    },

    async revokeCertificatesByLicense(licenseId, nowIso) {
      await executor.query(
        `UPDATE issued_certificates SET revoked = TRUE, revoked_at = $2 WHERE license_id = $1 AND revoked = FALSE`,
        [licenseId, nowIso]
      );
    },

    async appendAuditLog(entry) {
      // Ensure pg_advisory_xact_lock always runs inside an active transaction
      if (!inTransaction && runInTx) {
        return runInTx((tx) => tx.appendAuditLog(entry));
      }
      await executor.query(`SELECT pg_advisory_xact_lock(884210991)`);
      const prevRes = await executor.query(
        `SELECT row_hash FROM license_audit_logs ORDER BY log_id DESC LIMIT 1`
      );
      const prevHash = prevRes.rows[0]?.row_hash || AUDIT_GENESIS_HASH;
      const createdAt = new Date(entry.createdAt || Date.now()).toISOString();
      const safeLicenseId = isValidUuid(entry.licenseId) ? entry.licenseId : null;
      const safeActivationId = isValidUuid(entry.activationId) ? entry.activationId : null;
      const safeUnlockId = isValidUuid(entry.unlockId) ? entry.unlockId : null;
      const cleanEntry = {
        ...entry,
        licenseId: safeLicenseId,
        activationId: safeActivationId,
        unlockId: safeUnlockId,
        createdAt,
      };
      const rowHash = computeAuditRowHash(prevHash, cleanEntry);
      const { rows } = await executor.query(
        `INSERT INTO license_audit_logs (
          event_type, severity, license_id, activation_id, unlock_id, project_id,
          actor, ip_address, isp_org, hw_fingerprint_hash, details_json,
          prev_hash, row_hash, created_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14)
        RETURNING *`,
        [
          cleanEntry.eventType,
          cleanEntry.severity || 'info',
          safeLicenseId,
          safeActivationId,
          safeUnlockId,
          cleanEntry.projectId || null,
          cleanEntry.actor || 'system',
          cleanEntry.ipAddress || '',
          cleanEntry.ispOrg || '',
          cleanEntry.hwFingerprintHash || '',
          JSON.stringify(cleanEntry.details || {}),
          prevHash,
          rowHash,
          createdAt,
        ]
      );
      return mapAudit(rows[0]);
    },

    async listAuditLogs({ licenseId = null, limit = 200 } = {}) {
      const safeLimit = Math.min(Math.max(Number(limit) || 200, 1), 2000);
      if (licenseId) {
        const { rows } = await executor.query(
          `SELECT * FROM license_audit_logs WHERE license_id = $1 ORDER BY log_id ASC LIMIT $2`,
          [licenseId, safeLimit]
        );
        return rows.map(mapAudit);
      }
      const { rows } = await executor.query(
        `SELECT * FROM license_audit_logs ORDER BY log_id ASC LIMIT $1`,
        [safeLimit]
      );
      return rows.map(mapAudit);
    },

    async listAuditLogsAfter(afterLogId = 0, batchSize = 1000) {
      const safeAfter = Math.max(0, Number(afterLogId) || 0);
      const safeLimit = Math.min(Math.max(Number(batchSize) || 1000, 1), 5000);
      const { rows } = await executor.query(
        `SELECT * FROM license_audit_logs WHERE log_id > $1 ORDER BY log_id ASC LIMIT $2`,
        [safeAfter, safeLimit]
      );
      return rows.map(mapAudit);
    },
  };
}

/**
 * Create a hardened Neon PostgreSQL repository adapter.
 */
export async function createNeonPgRepository({
  connectionString,
  rejectUnauthorized = true,
  maxPoolSize = 10,
  logger = console,
} = {}) {
  if (!connectionString || typeof connectionString !== 'string') {
    throw new Error('Neon PostgreSQL connectionString (NEON_LICENSE_DATABASE_URL) is required.');
  }

  const safeConnStr = sanitizeNeonConnectionString(connectionString, Boolean(rejectUnauthorized));
  const pgMod = await import('pg');
  const Pool = pgMod.Pool || pgMod.default?.Pool;
  if (!Pool) {
    throw new Error('PostgreSQL Pool constructor could not be loaded.');
  }

  const pool = new Pool({
    connectionString: safeConnStr,
    max: maxPoolSize,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 15_000,
    ssl: { rejectUnauthorized: Boolean(rejectUnauthorized) },
  });

  // Prevent Node crash when Neon Scale-to-Zero closes idle compute sockets
  pool.on('error', (err) => {
    if (logger && typeof logger.error === 'function') {
      logger.error('[license-server][neon-pool] Idle client error:', err?.message || err);
    }
  });

  async function withTransaction(fn) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const txRepo = createMethods(client, { inTransaction: true });
      const result = await fn(txRepo);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure on dead socket
      }
      throw err;
    } finally {
      client.release();
    }
  }

  const baseMethods = createMethods(pool, { inTransaction: false, runInTx: withTransaction });

  async function migrate() {
    const ddl = readFileSync(SCHEMA_SQL_PATH, 'utf8');
    const client = await pool.connect();
    try {
      await client.query(ddl);
    } finally {
      client.release();
    }
  }

  async function close() {
    await pool.end();
  }

  return Object.freeze({
    ...baseMethods,
    migrate,
    withTransaction,
    close,
  });
}
