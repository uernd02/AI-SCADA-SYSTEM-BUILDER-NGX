// Built-in `node:sqlite` Repository Adapter implementing LicenseRepositoryPort.
// ZERO external dependencies — used strictly for local CI, Red-Team security testing,
// and offline verification with identical schema constraints & atomic serialized transactions.

import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { AUDIT_GENESIS_HASH } from '../../domain/constants.mjs';
import { isValidUuid } from '../../domain/contracts.mjs';
import { conflict } from '../../domain/errors.mjs';
import { computeAuditRowHash } from '../../domain/policies.mjs';

const SQLITE_SCHEMA_DDL = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS customers (
  customer_id TEXT PRIMARY KEY,
  customer_code TEXT NOT NULL UNIQUE,
  company_name TEXT NOT NULL,
  contact_name TEXT DEFAULT '',
  contact_email TEXT DEFAULT '',
  contact_phone TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','terminated')),
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scada_projects (
  project_id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(customer_id) ON DELETE RESTRICT,
  project_name TEXT NOT NULL,
  description TEXT DEFAULT '',
  latest_build_id TEXT,
  latest_build_sha256 TEXT,
  default_tag_limit INTEGER NOT NULL CHECK (default_tag_limit > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS signing_keys (
  key_id TEXT PRIMARY KEY,
  suite_name TEXT NOT NULL,
  sig_algorithms_json TEXT NOT NULL,
  kem_algorithms_json TEXT NOT NULL,
  ed25519_public_pem TEXT NOT NULL,
  mldsa65_public_pem TEXT NOT NULL,
  slhdsa_public_pem TEXT NOT NULL,
  x25519_public_pem TEXT NOT NULL,
  mlkem_public_pem TEXT NOT NULL,
  hqc_public_b64 TEXT,
  public_fingerprint TEXT NOT NULL UNIQUE,
  vault_key_ref TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','verify_only','revoked')),
  created_at TEXT NOT NULL,
  rotated_at TEXT,
  revoked_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_signing_keys_single_active
  ON signing_keys(status) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS install_licenses (
  license_id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(customer_id) ON DELETE RESTRICT,
  project_id TEXT NOT NULL REFERENCES scada_projects(project_id) ON DELETE RESTRICT,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  license_type TEXT NOT NULL CHECK (license_type IN ('perpetual','subscription','trial')),
  redundancy_mode TEXT NOT NULL CHECK (redundancy_mode IN ('single','primary_standby','multi_node')),
  max_seats INTEGER NOT NULL CHECK (max_seats >= 1 AND max_seats <= 128),
  base_tag_limit INTEGER NOT NULL CHECK (base_tag_limit > 0 AND base_tag_limit <= 1000000),
  current_tag_limit INTEGER NOT NULL CHECK (current_tag_limit >= base_tag_limit AND current_tag_limit <= 1000000),
  current_unlock_seq INTEGER NOT NULL DEFAULT 0 CHECK (current_unlock_seq >= 0),
  allowed_features_json TEXT NOT NULL DEFAULT '[]',
  allow_offline_forever INTEGER NOT NULL DEFAULT 1,
  allow_airgap_activation INTEGER NOT NULL DEFAULT 1,
  allow_vm INTEGER NOT NULL DEFAULT 1,
  require_heartbeat INTEGER NOT NULL DEFAULT 0,
  heartbeat_grace_days INTEGER NOT NULL DEFAULT 30 CHECK (heartbeat_grace_days >= 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','revoked','expired')),
  po_number TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  issued_by TEXT NOT NULL,
  issued_at TEXT NOT NULL,
  expires_at TEXT,
  revoked_at TEXT,
  revocation_reason TEXT
);

CREATE TABLE IF NOT EXISTS device_activations (
  activation_id TEXT PRIMARY KEY,
  license_id TEXT NOT NULL REFERENCES install_licenses(license_id) ON DELETE RESTRICT,
  seat_number INTEGER NOT NULL CHECK (seat_number >= 1),
  seat_role TEXT NOT NULL CHECK (seat_role IN ('single','primary','standby','node')),
  activation_mode TEXT NOT NULL CHECK (activation_mode IN ('online','airgap_offline')),
  hw_fingerprint_hash TEXT NOT NULL,
  hw_signals_json TEXT NOT NULL,
  origin_hw_signals_json TEXT NOT NULL,
  drift_reactivation_count INTEGER NOT NULL DEFAULT 0 CHECK (drift_reactivation_count >= 0),
  effective_tag_limit INTEGER NOT NULL CHECK (effective_tag_limit > 0 AND effective_tag_limit <= 1000000),
  effective_unlock_seq INTEGER NOT NULL DEFAULT 0 CHECK (effective_unlock_seq >= 0),
  machine_hostname TEXT DEFAULT '',
  os_info TEXT DEFAULT '',
  is_vm INTEGER NOT NULL DEFAULT 0,
  first_ip TEXT DEFAULT '',
  last_ip TEXT DEFAULT '',
  isp_org TEXT DEFAULT '',
  last_hw_match_score INTEGER NOT NULL DEFAULT 100 CHECK (last_hw_match_score >= 0 AND last_hw_match_score <= 100),
  cert_version INTEGER NOT NULL DEFAULT 1 CHECK (cert_version >= 1),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','deactivated','rma_replaced','revoked')),
  activated_at TEXT NOT NULL,
  last_heartbeat_at TEXT,
  deactivated_at TEXT,
  deactivated_by TEXT,
  deactivation_reason TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_license_seat
  ON device_activations(license_id, seat_number) WHERE status = 'active';
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_license_hw
  ON device_activations(license_id, hw_fingerprint_hash) WHERE status = 'active';
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_single_primary
  ON device_activations(license_id) WHERE status = 'active' AND seat_role = 'primary';

CREATE TABLE IF NOT EXISTS tag_limit_unlocks (
  unlock_id TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL UNIQUE,
  license_id TEXT NOT NULL REFERENCES install_licenses(license_id) ON DELETE RESTRICT,
  project_id TEXT NOT NULL REFERENCES scada_projects(project_id) ON DELETE RESTRICT,
  unlock_seq INTEGER NOT NULL CHECK (unlock_seq >= 1),
  unlock_key_prefix TEXT NOT NULL,
  unlock_key_hash TEXT NOT NULL UNIQUE,
  scope TEXT NOT NULL CHECK (scope IN ('license_all_seats','single_seat')),
  target_activation_id TEXT REFERENCES device_activations(activation_id) ON DELETE RESTRICT,
  previous_tag_limit INTEGER NOT NULL CHECK (previous_tag_limit > 0),
  delta_tags INTEGER NOT NULL CHECK (delta_tags > 0 AND delta_tags <= 1000000),
  new_tag_limit INTEGER NOT NULL CHECK (new_tag_limit = previous_tag_limit + delta_tags AND new_tag_limit <= 1000000),
  signing_key_id TEXT NOT NULL REFERENCES signing_keys(key_id) ON DELETE RESTRICT,
  signed_payload_json TEXT NOT NULL,
  signatures_json TEXT NOT NULL,
  opaque_token_hash TEXT NOT NULL UNIQUE,
  po_number TEXT DEFAULT '',
  note TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('issued','partially_applied','applied','revoked')),
  issued_by TEXT NOT NULL,
  issued_at TEXT NOT NULL,
  expires_at TEXT,
  revoked_at TEXT,
  UNIQUE (license_id, unlock_seq)
);

CREATE TABLE IF NOT EXISTS tag_unlock_redemptions (
  redemption_id TEXT PRIMARY KEY,
  unlock_id TEXT NOT NULL REFERENCES tag_limit_unlocks(unlock_id) ON DELETE RESTRICT,
  activation_id TEXT NOT NULL REFERENCES device_activations(activation_id) ON DELETE RESTRICT,
  redeemed_by TEXT NOT NULL DEFAULT 'admin',
  redeemed_ip TEXT DEFAULT '',
  redeemed_at TEXT NOT NULL,
  UNIQUE (unlock_id, activation_id)
);

CREATE TABLE IF NOT EXISTS issued_certificates (
  cert_id TEXT PRIMARY KEY,
  license_id TEXT NOT NULL REFERENCES install_licenses(license_id) ON DELETE RESTRICT,
  activation_id TEXT NOT NULL REFERENCES device_activations(activation_id) ON DELETE RESTRICT,
  cert_version INTEGER NOT NULL CHECK (cert_version >= 1),
  effective_tag_limit INTEGER NOT NULL CHECK (effective_tag_limit > 0),
  effective_unlock_seq INTEGER NOT NULL CHECK (effective_unlock_seq >= 0),
  signing_key_id TEXT NOT NULL REFERENCES signing_keys(key_id) ON DELETE RESTRICT,
  cert_payload_json TEXT NOT NULL,
  signatures_json TEXT NOT NULL,
  cert_sha3_256 TEXT NOT NULL UNIQUE,
  lease_expires_at TEXT,
  revoked INTEGER NOT NULL DEFAULT 0,
  revoked_at TEXT,
  issued_at TEXT NOT NULL,
  UNIQUE (activation_id, cert_version)
);

CREATE TABLE IF NOT EXISTS license_audit_logs (
  log_id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_type TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info','warn','critical')),
  license_id TEXT,
  activation_id TEXT,
  unlock_id TEXT,
  project_id TEXT,
  actor TEXT NOT NULL DEFAULT 'system',
  ip_address TEXT DEFAULT '',
  isp_org TEXT DEFAULT '',
  hw_fingerprint_hash TEXT DEFAULT '',
  details_json TEXT NOT NULL DEFAULT '{}',
  prev_hash TEXT NOT NULL,
  row_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

CREATE TRIGGER IF NOT EXISTS trg_sqlite_audit_no_update
  BEFORE UPDATE ON license_audit_logs
  BEGIN SELECT RAISE(ABORT, 'license_audit_logs is append-only'); END;
CREATE TRIGGER IF NOT EXISTS trg_sqlite_audit_no_delete
  BEFORE DELETE ON license_audit_logs
  BEGIN SELECT RAISE(ABORT, 'license_audit_logs is append-only'); END;
`;

function parseJson(raw, fallback) {
  try {
    return typeof raw === 'string' ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function translateSqliteErr(err) {
  if (err && /UNIQUE constraint failed/i.test(String(err.message || ''))) {
    throw conflict('UNIQUE_CONSTRAINT_VIOLATION', 'Resource conflict: record or seat already exists.');
  }
  throw err;
}

export function createSqliteLicenseRepository({ dbPath = ':memory:' } = {}) {
  if (dbPath && dbPath !== ':memory:') {
    mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec('PRAGMA foreign_keys = ON;');

  let txChain = Promise.resolve();

  function mapCustomer(r) {
    if (!r) return null;
    return {
      customerId: r.customer_id,
      customerCode: r.customer_code,
      companyName: r.company_name,
      contactName: r.contact_name || '',
      contactEmail: r.contact_email || '',
      contactPhone: r.contact_phone || '',
      status: r.status,
      metadata: parseJson(r.metadata_json, {}),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  function mapProject(r) {
    if (!r) return null;
    return {
      projectId: r.project_id,
      customerId: r.customer_id,
      projectName: r.project_name,
      description: r.description || '',
      latestBuildId: r.latest_build_id || null,
      latestBuildSha256: r.latest_build_sha256 || null,
      defaultTagLimit: Number(r.default_tag_limit),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  function mapSigningKey(r) {
    if (!r) return null;
    return {
      keyId: r.key_id,
      suiteName: r.suite_name,
      sigAlgorithms: parseJson(r.sig_algorithms_json, []),
      kemAlgorithms: parseJson(r.kem_algorithms_json, []),
      ed25519PublicPem: r.ed25519_public_pem,
      mlDsa65PublicPem: r.mldsa65_public_pem,
      slhDsaPublicPem: r.slhdsa_public_pem,
      x25519PublicPem: r.x25519_public_pem,
      mlKemPublicPem: r.mlkem_public_pem,
      hqcPublicB64: r.hqc_public_b64 || null,
      publicFingerprint: r.public_fingerprint,
      vaultKeyRef: r.vault_key_ref,
      status: r.status,
      createdAt: r.created_at,
    };
  }

  function mapLicense(r) {
    if (!r) return null;
    return {
      licenseId: r.license_id,
      customerId: r.customer_id,
      projectId: r.project_id,
      keyPrefix: r.key_prefix,
      keyHash: r.key_hash,
      licenseType: r.license_type,
      redundancyMode: r.redundancy_mode,
      maxSeats: Number(r.max_seats),
      baseTagLimit: Number(r.base_tag_limit),
      currentTagLimit: Number(r.current_tag_limit),
      currentUnlockSeq: Number(r.current_unlock_seq),
      allowedFeatures: parseJson(r.allowed_features_json, []),
      allowOfflineForever: Boolean(r.allow_offline_forever),
      allowAirgapActivation: Boolean(r.allow_airgap_activation),
      allowVm: Boolean(r.allow_vm),
      requireHeartbeat: Boolean(r.require_heartbeat),
      heartbeatGraceDays: Number(r.heartbeat_grace_days),
      status: r.status,
      poNumber: r.po_number || '',
      notes: r.notes || '',
      issuedBy: r.issued_by,
      issuedAt: r.issued_at,
      expiresAt: r.expires_at || null,
      revokedAt: r.revoked_at || null,
      revocationReason: r.revocation_reason || null,
    };
  }

  function mapActivation(r) {
    if (!r) return null;
    const hwSignals = parseJson(r.hw_signals_json, {});
    return {
      activationId: r.activation_id,
      licenseId: r.license_id,
      seatNumber: Number(r.seat_number),
      seatRole: r.seat_role,
      activationMode: r.activation_mode,
      hwFingerprintHash: r.hw_fingerprint_hash,
      hwSignals,
      originHwSignals: parseJson(r.origin_hw_signals_json, hwSignals),
      driftReactivationCount: Number(r.drift_reactivation_count || 0),
      effectiveTagLimit: Number(r.effective_tag_limit),
      effectiveUnlockSeq: Number(r.effective_unlock_seq || 0),
      machineHostname: r.machine_hostname || '',
      osInfo: r.os_info || '',
      isVm: Boolean(r.is_vm),
      firstIp: r.first_ip || '',
      lastIp: r.last_ip || '',
      ispOrg: r.isp_org || '',
      lastHwMatchScore: Number(r.last_hw_match_score),
      certVersion: Number(r.cert_version),
      status: r.status,
      activatedAt: r.activated_at,
      lastHeartbeatAt: r.last_heartbeat_at || null,
      deactivatedAt: r.deactivated_at || null,
      deactivatedBy: r.deactivated_by || null,
      deactivationReason: r.deactivation_reason || null,
    };
  }

  function mapTagUnlock(r) {
    if (!r) return null;
    return {
      unlockId: r.unlock_id,
      grantId: r.grant_id,
      licenseId: r.license_id,
      projectId: r.project_id,
      unlockSeq: Number(r.unlock_seq),
      unlockKeyPrefix: r.unlock_key_prefix,
      unlockKeyHash: r.unlock_key_hash,
      scope: r.scope,
      targetActivationId: r.target_activation_id || null,
      previousTagLimit: Number(r.previous_tag_limit),
      deltaTags: Number(r.delta_tags),
      newTagLimit: Number(r.new_tag_limit),
      signingKeyId: r.signing_key_id,
      signedPayload: parseJson(r.signed_payload_json, {}),
      signatures: parseJson(r.signatures_json, {}),
      opaqueTokenHash: r.opaque_token_hash,
      poNumber: r.po_number || '',
      note: r.note || '',
      status: r.status,
      issuedBy: r.issued_by,
      issuedAt: r.issued_at,
      expiresAt: r.expires_at || null,
      revokedAt: r.revoked_at || null,
    };
  }

  function mapRedemption(r) {
    if (!r) return null;
    return {
      redemptionId: r.redemption_id,
      unlockId: r.unlock_id,
      activationId: r.activation_id,
      redeemedBy: r.redeemed_by,
      redeemedIp: r.redeemed_ip || '',
      redeemedAt: r.redeemed_at,
    };
  }

  function mapCert(r) {
    if (!r) return null;
    return {
      certId: r.cert_id,
      licenseId: r.license_id,
      activationId: r.activation_id,
      certVersion: Number(r.cert_version),
      effectiveTagLimit: Number(r.effective_tag_limit),
      effectiveUnlockSeq: Number(r.effective_unlock_seq),
      signingKeyId: r.signing_key_id,
      certPayload: parseJson(r.cert_payload_json, {}),
      signatures: parseJson(r.signatures_json, {}),
      certSha3_256: r.cert_sha3_256,
      leaseExpiresAt: r.lease_expires_at || null,
      revoked: Boolean(r.revoked),
      revokedAt: r.revoked_at || null,
      issuedAt: r.issued_at,
    };
  }

  function mapAudit(r) {
    if (!r) return null;
    return {
      logId: Number(r.log_id),
      eventType: r.event_type,
      severity: r.severity,
      licenseId: r.license_id || null,
      activationId: r.activation_id || null,
      unlockId: r.unlock_id || null,
      projectId: r.project_id || null,
      actor: r.actor,
      ipAddress: r.ip_address || '',
      ispOrg: r.isp_org || '',
      hwFingerprintHash: r.hw_fingerprint_hash || '',
      details: parseJson(r.details_json, {}),
      prevHash: r.prev_hash,
      rowHash: r.row_hash,
      createdAt: r.created_at,
    };
  }

  const methods = {
    async migrate() {
      db.exec(SQLITE_SCHEMA_DDL);
    },

    async close() {
      db.close();
    },

    async upsertSigningKeyPublic(rec) {
      const now = new Date().toISOString();
      if ((rec.status || 'active') === 'active') {
        db.prepare(
          "UPDATE signing_keys SET status = 'verify_only', rotated_at = ? WHERE status = 'active' AND key_id <> ?"
        ).run(now, rec.keyId);
      }
      db.prepare(`
        INSERT INTO signing_keys (
          key_id, suite_name, sig_algorithms_json, kem_algorithms_json,
          ed25519_public_pem, mldsa65_public_pem, slhdsa_public_pem,
          x25519_public_pem, mlkem_public_pem, hqc_public_b64,
          public_fingerprint, vault_key_ref, status, created_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(key_id) DO UPDATE SET status = excluded.status
      `).run(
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
        now
      );
      return mapSigningKey(db.prepare('SELECT * FROM signing_keys WHERE key_id = ?').get(rec.keyId));
    },

    async getActiveSigningKey() {
      return mapSigningKey(db.prepare("SELECT * FROM signing_keys WHERE status = 'active' LIMIT 1").get());
    },

    async listSigningKeys() {
      return db.prepare('SELECT * FROM signing_keys ORDER BY created_at DESC').all().map(mapSigningKey);
    },

    async createCustomer(rec) {
      const id = randomUUID();
      const now = new Date().toISOString();
      try {
        db.prepare(`
          INSERT INTO customers (
            customer_id, customer_code, company_name, contact_name, contact_email,
            contact_phone, status, metadata_json, created_at, updated_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?)
        `).run(
          id,
          rec.customerCode,
          rec.companyName,
          rec.contactName || '',
          rec.contactEmail || '',
          rec.contactPhone || '',
          rec.status || 'active',
          JSON.stringify(rec.metadata || {}),
          now,
          now
        );
      } catch (err) {
        translateSqliteErr(err);
      }
      return mapCustomer(db.prepare('SELECT * FROM customers WHERE customer_id = ?').get(id));
    },

    async getCustomerById(customerId) {
      return mapCustomer(db.prepare('SELECT * FROM customers WHERE customer_id = ?').get(customerId));
    },

    async listCustomers() {
      return db.prepare('SELECT * FROM customers ORDER BY created_at DESC').all().map(mapCustomer);
    },

    async upsertProject(rec) {
      const now = new Date().toISOString();
      const existing = db.prepare('SELECT customer_id FROM scada_projects WHERE project_id = ?').get(rec.projectId);
      if (existing && existing.customer_id !== rec.customerId) {
        throw conflict(
          'PROJECT_CUSTOMER_CONFLICT',
          `Project "${rec.projectId}" is already registered to a different customer.`
        );
      }
      db.prepare(`
        INSERT INTO scada_projects (
          project_id, customer_id, project_name, description,
          latest_build_id, latest_build_sha256, default_tag_limit, created_at, updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?)
        ON CONFLICT(project_id) DO UPDATE SET
          project_name = excluded.project_name,
          description = excluded.description,
          latest_build_id = COALESCE(excluded.latest_build_id, scada_projects.latest_build_id),
          latest_build_sha256 = COALESCE(excluded.latest_build_sha256, scada_projects.latest_build_sha256),
          default_tag_limit = excluded.default_tag_limit,
          updated_at = excluded.updated_at
      `).run(
        rec.projectId,
        rec.customerId,
        rec.projectName,
        rec.description || '',
        rec.latestBuildId || null,
        rec.latestBuildSha256 || null,
        rec.defaultTagLimit,
        now,
        now
      );
      return mapProject(db.prepare('SELECT * FROM scada_projects WHERE project_id = ?').get(rec.projectId));
    },

    async getProjectById(projectId) {
      return mapProject(db.prepare('SELECT * FROM scada_projects WHERE project_id = ?').get(projectId));
    },

    async createInstallLicense(rec) {
      const id = randomUUID();
      try {
        db.prepare(`
          INSERT INTO install_licenses (
            license_id, customer_id, project_id, key_prefix, key_hash, license_type,
            redundancy_mode, max_seats, base_tag_limit, current_tag_limit, current_unlock_seq,
            allowed_features_json, allow_offline_forever, allow_airgap_activation, allow_vm,
            require_heartbeat, heartbeat_grace_days, status, po_number, notes, issued_by, issued_at, expires_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        `).run(
          id,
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
          rec.allowOfflineForever ? 1 : 0,
          rec.allowAirgapActivation ? 1 : 0,
          rec.allowVm ? 1 : 0,
          rec.requireHeartbeat ? 1 : 0,
          rec.heartbeatGraceDays,
          rec.status || 'active',
          rec.poNumber || '',
          rec.notes || '',
          rec.issuedBy,
          rec.issuedAt,
          rec.expiresAt || null
        );
      } catch (err) {
        translateSqliteErr(err);
      }
      return mapLicense(db.prepare('SELECT * FROM install_licenses WHERE license_id = ?').get(id));
    },

    async getLicenseById(licenseId) {
      return mapLicense(db.prepare('SELECT * FROM install_licenses WHERE license_id = ?').get(licenseId));
    },

    async getLicenseByKeyHash(keyHash) {
      return mapLicense(db.prepare('SELECT * FROM install_licenses WHERE key_hash = ?').get(keyHash));
    },

    async getLicenseByKeyHashForUpdate(keyHash) {
      return mapLicense(db.prepare('SELECT * FROM install_licenses WHERE key_hash = ?').get(keyHash));
    },

    async getLicenseByIdForUpdate(licenseId) {
      return mapLicense(db.prepare('SELECT * FROM install_licenses WHERE license_id = ?').get(licenseId));
    },

    async listLicenses({ customerId = null, projectId = null } = {}) {
      if (customerId && projectId) {
        return db
          .prepare('SELECT * FROM install_licenses WHERE customer_id = ? AND project_id = ? ORDER BY issued_at DESC')
          .all(customerId, projectId)
          .map(mapLicense);
      }
      if (customerId) {
        return db
          .prepare('SELECT * FROM install_licenses WHERE customer_id = ? ORDER BY issued_at DESC')
          .all(customerId)
          .map(mapLicense);
      }
      if (projectId) {
        return db
          .prepare('SELECT * FROM install_licenses WHERE project_id = ? ORDER BY issued_at DESC')
          .all(projectId)
          .map(mapLicense);
      }
      return db.prepare('SELECT * FROM install_licenses ORDER BY issued_at DESC').all().map(mapLicense);
    },

    async updateLicenseStatus(licenseId, status, reason = null, revokedAt = null) {
      db.prepare(`
        UPDATE install_licenses
        SET status = ?, revocation_reason = COALESCE(?, revocation_reason), revoked_at = COALESCE(?, revoked_at)
        WHERE license_id = ?
      `).run(status, reason, revokedAt, licenseId);
      return mapLicense(db.prepare('SELECT * FROM install_licenses WHERE license_id = ?').get(licenseId));
    },

    async updateLicenseQuota(licenseId, newTagLimit, newUnlockSeq) {
      db.prepare(`
        UPDATE install_licenses
        SET current_tag_limit = MAX(current_tag_limit, ?),
            current_unlock_seq = MAX(current_unlock_seq, ?)
        WHERE license_id = ?
      `).run(newTagLimit, newUnlockSeq, licenseId);
      return mapLicense(db.prepare('SELECT * FROM install_licenses WHERE license_id = ?').get(licenseId));
    },

    async listActiveActivations(licenseId) {
      return db
        .prepare("SELECT * FROM device_activations WHERE license_id = ? AND status = 'active' ORDER BY seat_number ASC")
        .all(licenseId)
        .map(mapActivation);
    },

    async listActivationsByLicense(licenseId) {
      return db
        .prepare('SELECT * FROM device_activations WHERE license_id = ? ORDER BY activated_at ASC')
        .all(licenseId)
        .map(mapActivation);
    },

    async getActivationById(activationId) {
      return mapActivation(db.prepare('SELECT * FROM device_activations WHERE activation_id = ?').get(activationId));
    },

    async insertActivation(rec) {
      const id = randomUUID();
      try {
        db.prepare(`
          INSERT INTO device_activations (
            activation_id, license_id, seat_number, seat_role, activation_mode,
            hw_fingerprint_hash, hw_signals_json, origin_hw_signals_json, drift_reactivation_count,
            effective_tag_limit, effective_unlock_seq,
            machine_hostname, os_info, is_vm, first_ip, last_ip, isp_org,
            last_hw_match_score, cert_version, status, activated_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'active',?)
        `).run(
          id,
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
          rec.isVm ? 1 : 0,
          rec.firstIp || '',
          rec.lastIp || '',
          rec.ispOrg || '',
          rec.lastHwMatchScore ?? 100,
          rec.certVersion ?? 1,
          rec.activatedAt
        );
      } catch (err) {
        translateSqliteErr(err);
      }
      return mapActivation(db.prepare('SELECT * FROM device_activations WHERE activation_id = ?').get(id));
    },

    async updateActivationOnReactivate(activationId, rec) {
      try {
        const res = db.prepare(`
          UPDATE device_activations
          SET hw_fingerprint_hash = ?,
              hw_signals_json = ?,
              drift_reactivation_count = drift_reactivation_count + ?,
              machine_hostname = CASE WHEN ? != '' THEN ? ELSE machine_hostname END,
              os_info = CASE WHEN ? != '' THEN ? ELSE os_info END,
              last_ip = ?,
              isp_org = CASE WHEN ? != '' THEN ? ELSE isp_org END,
              last_hw_match_score = ?,
              cert_version = cert_version + 1,
              last_heartbeat_at = ?
          WHERE activation_id = ? AND status = 'active'
        `).run(
          rec.hwFingerprintHash,
          JSON.stringify(rec.hwSignals),
          rec.hwDriftDetected ? 1 : 0,
          rec.machineHostname || '',
          rec.machineHostname || '',
          rec.osInfo || '',
          rec.osInfo || '',
          rec.lastIp || '',
          rec.ispOrg || '',
          rec.ispOrg || '',
          rec.lastHwMatchScore ?? 100,
          rec.nowIso,
          activationId
        );
        if (!res.changes) {
          throw conflict('ACTIVATION_NO_LONGER_ACTIVE', 'Seat was deactivated concurrently.');
        }
      } catch (err) {
        translateSqliteErr(err);
      }
      return mapActivation(db.prepare('SELECT * FROM device_activations WHERE activation_id = ?').get(activationId));
    },

    async updateActivationStatus(activationId, status, deactivatedBy, reason, nowIso) {
      db.prepare(`
        UPDATE device_activations
        SET status = ?, deactivated_by = ?, deactivation_reason = ?, deactivated_at = ?
        WHERE activation_id = ?
      `).run(status, deactivatedBy || 'admin', reason || '', nowIso, activationId);
      return mapActivation(db.prepare('SELECT * FROM device_activations WHERE activation_id = ?').get(activationId));
    },

    async updateActivationQuotaAndCertVersion(activationId, newTagLimit, newUnlockSeq, nowIso) {
      const res = db.prepare(`
        UPDATE device_activations
        SET effective_tag_limit = MAX(effective_tag_limit, ?),
            effective_unlock_seq = MAX(effective_unlock_seq, ?),
            cert_version = cert_version + 1,
            last_heartbeat_at = ?
        WHERE activation_id = ? AND status = 'active'
      `).run(newTagLimit, newUnlockSeq, nowIso, activationId);
      if (!res.changes) {
        throw conflict('ACTIVATION_NO_LONGER_ACTIVE', 'Seat was deactivated concurrently.');
      }
      return mapActivation(db.prepare('SELECT * FROM device_activations WHERE activation_id = ?').get(activationId));
    },

    async insertTagUnlock(rec) {
      const id = rec.unlockId || randomUUID();
      try {
        db.prepare(`
          INSERT INTO tag_limit_unlocks (
            unlock_id, grant_id, license_id, project_id, unlock_seq, unlock_key_prefix, unlock_key_hash,
            scope, target_activation_id, previous_tag_limit, delta_tags, new_tag_limit,
            signing_key_id, signed_payload_json, signatures_json, opaque_token_hash,
            po_number, note, status, issued_by, issued_at, expires_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        `).run(
          id,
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
          rec.expiresAt || null
        );
      } catch (err) {
        translateSqliteErr(err);
      }
      return mapTagUnlock(db.prepare('SELECT * FROM tag_limit_unlocks WHERE unlock_id = ?').get(id));
    },

    async getTagUnlockByKeyHash(unlockKeyHash) {
      return mapTagUnlock(db.prepare('SELECT * FROM tag_limit_unlocks WHERE unlock_key_hash = ?').get(unlockKeyHash));
    },

    async getTagUnlockByGrantId(grantId) {
      return mapTagUnlock(db.prepare('SELECT * FROM tag_limit_unlocks WHERE grant_id = ?').get(grantId));
    },

    async listTagUnlocksByLicense(licenseId) {
      return db
        .prepare('SELECT * FROM tag_limit_unlocks WHERE license_id = ? ORDER BY unlock_seq ASC')
        .all(licenseId)
        .map(mapTagUnlock);
    },

    async updateTagUnlockStatus(unlockId, status) {
      db.prepare('UPDATE tag_limit_unlocks SET status = ? WHERE unlock_id = ?').run(status, unlockId);
      return mapTagUnlock(db.prepare('SELECT * FROM tag_limit_unlocks WHERE unlock_id = ?').get(unlockId));
    },

    async insertTagUnlockRedemption(rec) {
      const id = randomUUID();
      try {
        db.prepare(`
          INSERT INTO tag_unlock_redemptions (redemption_id, unlock_id, activation_id, redeemed_by, redeemed_ip, redeemed_at)
          VALUES (?,?,?,?,?,?)
        `).run(id, rec.unlockId, rec.activationId, rec.redeemedBy, rec.redeemedIp || '', rec.redeemedAt);
      } catch (err) {
        translateSqliteErr(err);
      }
      return mapRedemption(db.prepare('SELECT * FROM tag_unlock_redemptions WHERE redemption_id = ?').get(id));
    },

    async listTagUnlockRedemptions(unlockId) {
      return db
        .prepare('SELECT * FROM tag_unlock_redemptions WHERE unlock_id = ? ORDER BY redeemed_at ASC')
        .all(unlockId)
        .map(mapRedemption);
    },

    async insertIssuedCertificate(rec) {
      db.prepare(`
        INSERT INTO issued_certificates (
          cert_id, license_id, activation_id, cert_version, effective_tag_limit,
          effective_unlock_seq, signing_key_id, cert_payload_json, signatures_json,
          cert_sha3_256, lease_expires_at, issued_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
      `).run(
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
        rec.issuedAt
      );
      return mapCert(db.prepare('SELECT * FROM issued_certificates WHERE cert_id = ?').get(rec.certId));
    },

    async listCertificatesByActivation(activationId) {
      return db
        .prepare('SELECT * FROM issued_certificates WHERE activation_id = ? ORDER BY cert_version DESC')
        .all(activationId)
        .map(mapCert);
    },

    async revokeCertificatesByActivation(activationId, nowIso) {
      db.prepare('UPDATE issued_certificates SET revoked = 1, revoked_at = ? WHERE activation_id = ? AND revoked = 0').run(
        nowIso,
        activationId
      );
    },

    async revokeCertificatesByLicense(licenseId, nowIso) {
      db.prepare('UPDATE issued_certificates SET revoked = 1, revoked_at = ? WHERE license_id = ? AND revoked = 0').run(
        nowIso,
        licenseId
      );
    },

    async appendAuditLog(entry) {
      const prevRow = db.prepare('SELECT row_hash FROM license_audit_logs ORDER BY log_id DESC LIMIT 1').get();
      const prevHash = prevRow?.row_hash || AUDIT_GENESIS_HASH;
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
      const res = db
        .prepare(`
          INSERT INTO license_audit_logs (
            event_type, severity, license_id, activation_id, unlock_id, project_id,
            actor, ip_address, isp_org, hw_fingerprint_hash, details_json,
            prev_hash, row_hash, created_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        `)
        .run(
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
          createdAt
        );
      return mapAudit(
        db.prepare('SELECT * FROM license_audit_logs WHERE log_id = ?').get(Number(res.lastInsertRowid))
      );
    },

    async listAuditLogs({ licenseId = null, limit = 200 } = {}) {
      const safeLimit = Math.min(Math.max(Number(limit) || 200, 1), 2000);
      if (licenseId) {
        return db
          .prepare('SELECT * FROM license_audit_logs WHERE license_id = ? ORDER BY log_id ASC LIMIT ?')
          .all(licenseId, safeLimit)
          .map(mapAudit);
      }
      return db
        .prepare('SELECT * FROM license_audit_logs ORDER BY log_id ASC LIMIT ?')
        .all(safeLimit)
        .map(mapAudit);
    },

    async listAuditLogsAfter(afterLogId = 0, batchSize = 1000) {
      const safeAfter = Math.max(0, Number(afterLogId) || 0);
      const safeLimit = Math.min(Math.max(Number(batchSize) || 1000, 1), 5000);
      return db
        .prepare('SELECT * FROM license_audit_logs WHERE log_id > ? ORDER BY log_id ASC LIMIT ?')
        .all(safeAfter, safeLimit)
        .map(mapAudit);
    },
  };

  function withTransaction(fn) {
    const run = async () => {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn(methods);
        db.exec('COMMIT');
        return result;
      } catch (err) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // Ignore rollback error
        }
        throw err;
      }
    };
    const next = txChain.then(run, run);
    txChain = next.catch(() => {});
    return next;
  }

  return Object.freeze({
    ...methods,
    withTransaction,
  });
}
