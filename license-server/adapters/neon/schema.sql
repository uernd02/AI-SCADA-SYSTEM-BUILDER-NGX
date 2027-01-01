-- ============================================================================
-- MERGE AI SCADA — Central License Authority Schema (Neon PostgreSQL 16+)
-- Dedicated separate database (ngx_licensing). NEVER store raw license keys
-- or private signing keys in this database.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Customers (e.g., Client A)
CREATE TABLE IF NOT EXISTS customers (
  customer_id       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_code     TEXT NOT NULL UNIQUE,
  company_name      TEXT NOT NULL,
  contact_name      TEXT,
  contact_email     TEXT,
  contact_phone     TEXT,
  status            TEXT NOT NULL DEFAULT 'active'
                      CHECK (status IN ('active', 'suspended', 'terminated')),
  metadata_json     JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. SCADA Projects & Exported Build Registry
CREATE TABLE IF NOT EXISTS scada_projects (
  project_id          TEXT PRIMARY KEY,
  customer_id         UUID NOT NULL REFERENCES customers(customer_id) ON DELETE RESTRICT,
  project_name        TEXT NOT NULL,
  description         TEXT DEFAULT '',
  latest_build_id     TEXT,
  latest_build_sha256 TEXT,
  default_tag_limit   INTEGER NOT NULL CHECK (default_tag_limit > 0),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_scada_projects_customer ON scada_projects(customer_id);

-- 3. Hybrid PQC Signing & KEM Public Key Registry (Key Rotation — NO private keys!)
CREATE TABLE IF NOT EXISTS signing_keys (
  key_id                TEXT PRIMARY KEY,
  suite_name            TEXT NOT NULL,
  sig_algorithms_json   JSONB NOT NULL,
  kem_algorithms_json   JSONB NOT NULL,
  ed25519_public_pem    TEXT NOT NULL,
  mldsa65_public_pem    TEXT NOT NULL,
  slhdsa_public_pem     TEXT NOT NULL,
  x25519_public_pem     TEXT NOT NULL,
  mlkem_public_pem      TEXT NOT NULL,
  hqc_public_b64        TEXT,
  public_fingerprint    TEXT NOT NULL UNIQUE,
  vault_key_ref         TEXT NOT NULL,
  status                TEXT NOT NULL DEFAULT 'active'
                          CHECK (status IN ('active', 'verify_only', 'revoked')),
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  rotated_at            TIMESTAMPTZ,
  revoked_at            TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_signing_keys_single_active
  ON signing_keys(status) WHERE status = 'active';

-- 4. Installment License Keys (Single PC or Redundant Primary+Standby Multi-PC)
CREATE TABLE IF NOT EXISTS install_licenses (
  license_id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id            UUID NOT NULL REFERENCES customers(customer_id) ON DELETE RESTRICT,
  project_id             TEXT NOT NULL REFERENCES scada_projects(project_id) ON DELETE RESTRICT,
  key_prefix             TEXT NOT NULL,
  key_hash               TEXT NOT NULL UNIQUE,
  license_type           TEXT NOT NULL DEFAULT 'perpetual'
                           CHECK (license_type IN ('perpetual', 'subscription', 'trial')),
  redundancy_mode        TEXT NOT NULL DEFAULT 'primary_standby'
                           CHECK (redundancy_mode IN ('single', 'primary_standby', 'multi_node')),
  max_seats              INTEGER NOT NULL CHECK (max_seats >= 1 AND max_seats <= 128),
  base_tag_limit         INTEGER NOT NULL CHECK (base_tag_limit > 0 AND base_tag_limit <= 1000000),
  -- Tracks redeemed license-wide tag limit (inherited by RMA replacements; NEVER bumped by unredeemed or single_seat unlocks!)
  current_tag_limit      INTEGER NOT NULL CHECK (current_tag_limit >= base_tag_limit),
  current_unlock_seq     INTEGER NOT NULL DEFAULT 0 CHECK (current_unlock_seq >= 0),
  allowed_features_json  JSONB NOT NULL DEFAULT '[]'::jsonb,
  allow_offline_forever  BOOLEAN NOT NULL DEFAULT TRUE,
  allow_airgap_activation BOOLEAN NOT NULL DEFAULT TRUE,
  allow_vm               BOOLEAN NOT NULL DEFAULT TRUE,
  require_heartbeat      BOOLEAN NOT NULL DEFAULT FALSE,
  heartbeat_grace_days   INTEGER NOT NULL DEFAULT 30 CHECK (heartbeat_grace_days >= 0),
  status                 TEXT NOT NULL DEFAULT 'active'
                           CHECK (status IN ('active', 'suspended', 'revoked', 'expired')),
  po_number              TEXT DEFAULT '',
  notes                  TEXT DEFAULT '',
  issued_by              TEXT NOT NULL,
  issued_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at             TIMESTAMPTZ,
  revoked_at             TIMESTAMPTZ,
  revocation_reason      TEXT
);
CREATE INDEX IF NOT EXISTS idx_install_licenses_customer ON install_licenses(customer_id);
CREATE INDEX IF NOT EXISTS idx_install_licenses_project  ON install_licenses(project_id);
CREATE INDEX IF NOT EXISTS idx_install_licenses_status   ON install_licenses(status);

-- 5. Device Activations (Hardware-Bound Seats — Atomic Race & Anti-Drift-Walk Protected!)
CREATE TABLE IF NOT EXISTS device_activations (
  activation_id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  license_id               UUID NOT NULL REFERENCES install_licenses(license_id) ON DELETE RESTRICT,
  seat_number              INTEGER NOT NULL CHECK (seat_number >= 1),
  seat_role                TEXT NOT NULL DEFAULT 'single'
                             CHECK (seat_role IN ('single', 'primary', 'standby', 'node')),
  activation_mode          TEXT NOT NULL DEFAULT 'online'
                             CHECK (activation_mode IN ('online', 'airgap_offline')),
  hw_fingerprint_hash      TEXT NOT NULL,
  hw_signals_json          JSONB NOT NULL,
  origin_hw_signals_json   JSONB NOT NULL, -- Immutable initial HW anchor (blocks Ship-of-Theseus drift)
  drift_reactivation_count INTEGER NOT NULL DEFAULT 0 CHECK (drift_reactivation_count >= 0),
  effective_tag_limit      INTEGER NOT NULL CHECK (effective_tag_limit > 0),
  effective_unlock_seq     INTEGER NOT NULL DEFAULT 0 CHECK (effective_unlock_seq >= 0),
  machine_hostname         TEXT DEFAULT '',
  os_info                  TEXT DEFAULT '',
  is_vm                    BOOLEAN NOT NULL DEFAULT FALSE,
  first_ip                 TEXT DEFAULT '',
  last_ip                  TEXT DEFAULT '',
  isp_org                  TEXT DEFAULT '',
  last_hw_match_score      INTEGER NOT NULL DEFAULT 100 CHECK (last_hw_match_score >= 0 AND last_hw_match_score <= 100),
  cert_version             INTEGER NOT NULL DEFAULT 1 CHECK (cert_version >= 1),
  status                   TEXT NOT NULL DEFAULT 'active'
                             CHECK (status IN ('active', 'deactivated', 'rma_replaced', 'revoked')),
  activated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_heartbeat_at        TIMESTAMPTZ,
  deactivated_at           TIMESTAMPTZ,
  deactivated_by           TEXT,
  deactivation_reason      TEXT
);
CREATE INDEX IF NOT EXISTS idx_activations_license ON device_activations(license_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_license_seat
  ON device_activations(license_id, seat_number)
  WHERE status = 'active';
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_license_hw
  ON device_activations(license_id, hw_fingerprint_hash)
  WHERE status = 'active';
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_single_primary
  ON device_activations(license_id)
  WHERE status = 'active' AND seat_role = 'primary';

-- 6. Tag Limit Unlock Keys (Additive Monotonic Quota Upgrades e.g. 340 -> +20 -> 360)
CREATE TABLE IF NOT EXISTS tag_limit_unlocks (
  unlock_id             UUID PRIMARY KEY,
  grant_id              TEXT NOT NULL UNIQUE,
  license_id            UUID NOT NULL REFERENCES install_licenses(license_id) ON DELETE RESTRICT,
  project_id            TEXT NOT NULL REFERENCES scada_projects(project_id) ON DELETE RESTRICT,
  unlock_seq            INTEGER NOT NULL CHECK (unlock_seq >= 1),
  unlock_key_prefix     TEXT NOT NULL,
  unlock_key_hash       TEXT NOT NULL UNIQUE,
  scope                 TEXT NOT NULL DEFAULT 'license_all_seats'
                          CHECK (scope IN ('license_all_seats', 'single_seat')),
  target_activation_id  UUID REFERENCES device_activations(activation_id) ON DELETE RESTRICT,
  previous_tag_limit    INTEGER NOT NULL CHECK (previous_tag_limit > 0),
  delta_tags            INTEGER NOT NULL CHECK (delta_tags > 0 AND delta_tags <= 1000000),
  new_tag_limit         INTEGER NOT NULL CHECK (new_tag_limit = previous_tag_limit + delta_tags),
  signing_key_id        TEXT NOT NULL REFERENCES signing_keys(key_id) ON DELETE RESTRICT,
  signed_payload_json   JSONB NOT NULL,
  signatures_json       JSONB NOT NULL,
  opaque_token_hash     TEXT NOT NULL UNIQUE,
  po_number             TEXT DEFAULT '',
  note                  TEXT DEFAULT '',
  status                TEXT NOT NULL DEFAULT 'issued'
                          CHECK (status IN ('issued', 'partially_applied', 'applied', 'revoked')),
  issued_by             TEXT NOT NULL,
  issued_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at            TIMESTAMPTZ,
  revoked_at            TIMESTAMPTZ,
  UNIQUE (license_id, unlock_seq)
);
CREATE INDEX IF NOT EXISTS idx_tag_unlocks_license ON tag_limit_unlocks(license_id, unlock_seq);
CREATE INDEX IF NOT EXISTS idx_tag_unlocks_project ON tag_limit_unlocks(project_id);

-- 7. Tag Unlock Redemptions (Tracks exact per-seat application across Primary & Standby)
CREATE TABLE IF NOT EXISTS tag_unlock_redemptions (
  redemption_id    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  unlock_id        UUID NOT NULL REFERENCES tag_limit_unlocks(unlock_id) ON DELETE RESTRICT,
  activation_id    UUID NOT NULL REFERENCES device_activations(activation_id) ON DELETE RESTRICT,
  redeemed_by      TEXT NOT NULL DEFAULT 'admin',
  redeemed_ip      TEXT DEFAULT '',
  redeemed_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (unlock_id, activation_id)
);
CREATE INDEX IF NOT EXISTS idx_unlock_redemptions_activation ON tag_unlock_redemptions(activation_id);

-- 8. Issued Hybrid-PQC Signed Activation Certificates (.ngxlic Ledger)
CREATE TABLE IF NOT EXISTS issued_certificates (
  cert_id               UUID PRIMARY KEY,
  license_id            UUID NOT NULL REFERENCES install_licenses(license_id) ON DELETE RESTRICT,
  activation_id         UUID NOT NULL REFERENCES device_activations(activation_id) ON DELETE RESTRICT,
  cert_version          INTEGER NOT NULL CHECK (cert_version >= 1),
  effective_tag_limit   INTEGER NOT NULL CHECK (effective_tag_limit > 0),
  effective_unlock_seq  INTEGER NOT NULL DEFAULT 0 CHECK (effective_unlock_seq >= 0),
  signing_key_id        TEXT NOT NULL REFERENCES signing_keys(key_id) ON DELETE RESTRICT,
  cert_payload_json     JSONB NOT NULL,
  signatures_json       JSONB NOT NULL,
  cert_sha3_256         TEXT NOT NULL UNIQUE,
  lease_expires_at      TIMESTAMPTZ,
  revoked               BOOLEAN NOT NULL DEFAULT FALSE,
  revoked_at            TIMESTAMPTZ,
  issued_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (activation_id, cert_version)
);
CREATE INDEX IF NOT EXISTS idx_issued_certs_license ON issued_certificates(license_id, issued_at DESC);

-- 9. Immutable Append-Only Hash-Chained Security Audit Logs
CREATE TABLE IF NOT EXISTS license_audit_logs (
  log_id               BIGSERIAL PRIMARY KEY,
  event_type           TEXT NOT NULL,
  severity             TEXT NOT NULL DEFAULT 'info'
                         CHECK (severity IN ('info', 'warn', 'critical')),
  license_id           UUID,
  activation_id        UUID,
  unlock_id            UUID,
  project_id           TEXT,
  actor                TEXT NOT NULL DEFAULT 'system',
  ip_address           TEXT DEFAULT '',
  isp_org              TEXT DEFAULT '',
  hw_fingerprint_hash  TEXT DEFAULT '',
  details_json         JSONB NOT NULL DEFAULT '{}'::jsonb,
  prev_hash            TEXT NOT NULL,
  row_hash             TEXT NOT NULL UNIQUE,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_license ON license_audit_logs(license_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_event   ON license_audit_logs(event_type, created_at DESC);

-- DB-level immutability enforcement: forbid UPDATE or DELETE on security audit trail
CREATE OR REPLACE FUNCTION ngx_forbid_audit_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'license_audit_logs is append-only; UPDATE and DELETE are forbidden.';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_license_audit_immutable ON license_audit_logs;
CREATE TRIGGER trg_license_audit_immutable
  BEFORE UPDATE OR DELETE ON license_audit_logs
  FOR EACH ROW EXECUTE FUNCTION ngx_forbid_audit_mutation();
