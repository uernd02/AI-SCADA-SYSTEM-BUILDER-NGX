// Pure constants for Runnable Project Runtime License Gate, Fixed-Offline Enforcer & Dynamic Tag Quota Unlock (Phase 4 & 5).
// ZERO I/O, ZERO external dependencies.

export const RUNTIME_LICENSE_POLICY_SCHEMA = 'ngx.scada.runtime_license_policy.v1';
export const LICENSE_CERT_SCHEMA = 'ngx.scada.license_cert.v2';
export const TAG_UNLOCK_SCHEMA = 'ngx.scada.tag_limit_unlock.v2';
export const AIRGAP_REQ_SCHEMA = 'ngx.scada.airgap_activation_req.v2';
export const REDUNDANT_PEER_SYNC_SCHEMA = 'ngx.scada.license_peer_sync.v1';
export const COMMITTED_TAG_REGISTRY_SCHEMA = 'ngx.scada.committed_tags.v1';

// Cryptographic Domain Separation Prefixes (byte-for-byte parity with Phase 1 & Phase 2 Rust enforcer)
export const DOMAIN_SEPARATORS = Object.freeze({
  LICENSE_CERT: 'NGX-SCADA-CERT-V2\0',
  TAG_UNLOCK: 'NGX-SCADA-TAG-UNLOCK-V2\0',
  AIRGAP_REQ: 'NGX-SCADA-AIRGAP-REQ-V2\0',
  PEER_SYNC: 'NGX-SCADA-LIC-PEER-SYNC-V1\0',
});

export const SEAT_ROLES = Object.freeze(new Set(['single', 'primary', 'standby', 'node']));
export const REDUNDANCY_MODES = Object.freeze(new Set(['single', 'primary_standby', 'multi_node']));

export const ENFORCER_MODES = Object.freeze({
  DISABLED: 'DISABLED',
  UNACTIVATED_GATE: 'UNACTIVATED_GATE',
  COLD_BOOT_BLOCKED: 'COLD_BOOT_BLOCKED',
  ACTIVE_OFFLINE: 'ACTIVE_OFFLINE',
  SAFETY_GRACE_ALARM: 'SAFETY_GRACE_ALARM',
});

export const PEER_SYNC_AUTH_HEADERS = Object.freeze({
  nodeId: 'x-ngx-node-id',
  timestamp: 'x-ngx-timestamp',
  nonce: 'x-ngx-nonce',
  signature: 'x-ngx-signature',
  clusterId: 'x-ngx-cluster-id',
  targetNodeId: 'x-ngx-target-node-id',
});

export const FORBIDDEN_KEYS = Object.freeze(new Set(['__proto__', 'constructor', 'prototype']));

export const DEFAULTS = Object.freeze({
  GRACE_WINDOW_MS: 72 * 60 * 60 * 1000, // 72 hours IEC 62443 safety-first grace window
  HEALTH_CHECK_INTERVAL_MS: 30_000,
  PEER_SYNC_INTERVAL_MS: 15_000,
  PEER_REPLAY_WINDOW_MS: 30_000,
  PEER_SYNC_TIMEOUT_MS: 3_000,
  AUTHORITY_TIMEOUT_MS: 12_000,
  MAX_BODY_BYTES: 512 * 1024,
  MAX_ACTIVATION_ATTEMPTS_PER_WINDOW: 15,
  ACTIVATION_RATE_WINDOW_MS: 5 * 60 * 1000,
});
