//! Exact protocol constants and cryptographic domain separators matching Phase 1 `license-server/domain/constants.mjs`.

pub const LICENSE_CERT_SCHEMA: &str = "ngx.scada.license_cert.v2";
pub const TAG_UNLOCK_SCHEMA: &str = "ngx.scada.tag_quota_unlock.v2";
pub const AIRGAP_REQ_SCHEMA: &str = "ngx.scada.airgap_activation_req.v2";
pub const OPAQUE_ENVELOPE_SCHEMA: &str = "ngx.pqc.envelope.v2";
pub const RUNTIME_BUNDLE_SCHEMA: &str = "ngx.scada.runtime_bundle.v2";
pub const PQC_SUITE_NAME: &str = "NGX-PQC-HYBRID-V2";

pub const DOMAIN_SEP_LICENSE_CERT: &str = "NGX-SCADA-CERT-V2\0";
pub const DOMAIN_SEP_TAG_UNLOCK: &str = "NGX-SCADA-TAG-UNLOCK-V2\0";
pub const DOMAIN_SEP_AIRGAP_REQ: &str = "NGX-SCADA-AIRGAP-REQ-V2\0";
pub const DOMAIN_SEP_OPAQUE_ENVELOPE_AAD: &str = "NGX-SCADA-ENVELOPE-V2\0";
pub const DOMAIN_SEP_RUNTIME_BUNDLE: &str = "NGX-SCADA-BUNDLE-V2\0";
pub const DOMAIN_SEP_VAULT_STATE: &str = "NGX-SCADA-VAULT-STATE-V2\0";
pub const DOMAIN_SEP_DPAPI_ENTROPY: &str = "NGX-SCADA-DPAPI-V2\0";

pub const SIG_ALGORITHMS: [&str; 3] = ["ed25519", "ml-dsa-65", "slh-dsa-sha2-128s"];
pub const KEM_ALGORITHMS_BASE: [&str; 2] = ["x25519", "ml-kem-768"];
pub const KEM_ALGORITHMS_WITH_HQC: [&str; 3] = ["x25519", "ml-kem-768", "hqc-192"];

pub const ED25519_SIG_LEN: usize = 64;
pub const ML_DSA_65_SIG_LEN: usize = 3309;
pub const SLH_DSA_SHA2_128S_SIG_LEN: usize = 7856;
pub const ML_KEM_768_CT_LEN: usize = 1088;
pub const AES_GCM_TAG_LEN: usize = 16;
pub const AES_GCM_IV_LEN: usize = 12;
pub const HKDF_SALT_LEN: usize = 32;

/// Maximum backward clock drift tolerated before flagging CLOCK_TAMPER_DETECTED (5 minutes).
pub const CLOCK_ROLLBACK_TOLERANCE_MS: i64 = 5 * 60 * 1000;

/// Binary magic header for `.ngxbundle` and self-extracting installer footers.
pub const BUNDLE_MAGIC: &[u8; 8] = b"NGXBND02";
pub const INSTALLER_FOOTER_MAGIC: &[u8; 8] = b"NGXINST2";
