// Pure constants and protocol specifications for MERGE AI SCADA Central License Authority.
// ZERO I/O, ZERO external dependencies.

export const LICENSE_CERT_SCHEMA = 'ngx.scada.license_cert.v2';
export const TAG_UNLOCK_SCHEMA = 'ngx.scada.tag_quota_unlock.v2';
export const AIRGAP_REQ_SCHEMA = 'ngx.scada.airgap_activation_req.v2';
export const OPAQUE_ENVELOPE_SCHEMA = 'ngx.pqc.envelope.v2';
export const RUNTIME_BUNDLE_SCHEMA = 'ngx.scada.runtime_bundle.v2';
export const PQC_SUITE_NAME = 'NGX-PQC-HYBRID-V2';

// Cryptographic Domain Separation Prefixes (prevents cross-context signature confusion attacks)
export const DOMAIN_SEPARATORS = Object.freeze({
  LICENSE_CERT: 'NGX-SCADA-CERT-V2\0',
  TAG_UNLOCK: 'NGX-SCADA-TAG-UNLOCK-V2\0',
  AIRGAP_REQ: 'NGX-SCADA-AIRGAP-REQ-V2\0',
  OPAQUE_ENVELOPE_AAD: 'NGX-SCADA-ENVELOPE-V2\0',
  RUNTIME_BUNDLE: 'NGX-SCADA-BUNDLE-V2\0',
  AUDIT_CHAIN: 'NGX-SCADA-AUDIT-V2\0',
  HW_SIGNAL_HMAC: 'NGX-SCADA-HWSIG-V2\0',
  KEY_PIN_HMAC: 'NGX-SCADA-KEYPIN-V2\0',
});

// Active NIST PQC + Classical Hybrid Algorithms (Node 24 / OpenSSL 3.5.4 native)
export const SIG_ALGORITHMS = Object.freeze([
  'ed25519',
  'ml-dsa-65',
  'slh-dsa-sha2-128s',
]);

export const DEFAULT_KEM_ALGORITHMS = Object.freeze([
  'x25519',
  'ml-kem-768',
]);

// Crypto-agile registry slot name for NIST HQC (wired natively in Phase 2 Rust enforcer)
export const OPTIONAL_HQC_KEM_ALGORITHM = 'hqc-192';

export const CUSTOMER_STATUSES = Object.freeze(new Set(['active', 'suspended', 'terminated']));
export const LICENSE_TYPES = Object.freeze(new Set(['perpetual', 'subscription', 'trial']));
export const REDUNDANCY_MODES = Object.freeze(new Set(['single', 'primary_standby', 'multi_node']));
export const LICENSE_STATUSES = Object.freeze(new Set(['active', 'suspended', 'revoked', 'expired']));
export const SEAT_ROLES = Object.freeze(new Set(['single', 'primary', 'standby', 'node']));
export const ACTIVATION_STATUSES = Object.freeze(new Set(['active', 'deactivated', 'rma_replaced', 'revoked']));
export const ACTIVATION_MODES = Object.freeze(new Set(['online', 'airgap_offline']));
export const TAG_UNLOCK_SCOPES = Object.freeze(new Set(['license_all_seats', 'single_seat']));
export const TAG_UNLOCK_STATUSES = Object.freeze(new Set(['issued', 'partially_applied', 'applied', 'revoked']));
export const AUDIT_SEVERITIES = Object.freeze(new Set(['info', 'warn', 'critical']));

export const FORBIDDEN_KEYS = Object.freeze(new Set(['__proto__', 'constructor', 'prototype']));

export const LIMITS = Object.freeze({
  MAX_SEATS: 128,
  MAX_TAG_LIMIT: 1_000_000,
  MAX_FEATURES: 64,
  MAX_STRING_LEN: 512,
  MAX_NOTE_LEN: 1000,
  MAX_REQUEST_BODY_BYTES: 256 * 1024,
  HW_FUZZY_MATCH_THRESHOLD: 70,         // Current-vs-incoming threshold (CodeMeter SmartBind)
  HW_ORIGIN_ANCHOR_THRESHOLD: 60,       // Immutable origin-vs-incoming threshold (blocks Ship-of-Theseus drift)
  HW_MAX_AUTO_DRIFT_REACTIVATIONS: 2,   // Beyond 2 drifts requires Admin RMA
  HW_MIN_COLLECTED_WEIGHT: 45,          // Require strong multi-signal hardware identity
  HW_MIN_DISTINCT_SIGNALS: 2,           // Prevent single-signal activation
});

export const AUDIT_GENESIS_HASH = '0'.repeat(64);
