//! Compile-time pinned Vendor Public Keys and TLS SPKI pins.
//! Embedded directly inside the compiled binary by `build.rs` so attackers cannot
//! replace `.pem` files on disk to forge licenses or hijack TLS endpoints.

use crate::pqc_sig::PublicKeyBundle;

include!(concat!(env!("OUT_DIR"), "/embedded_trust.rs"));

/// Return all compile-time pinned Vendor Triple-Hybrid PQC Public Key Bundles.
pub fn embedded_vendor_public_keys() -> Vec<PublicKeyBundle> {
    serde_json::from_str::<Vec<PublicKeyBundle>>(EMBEDDED_VENDOR_PUBLIC_KEYS_JSON)
        .unwrap_or_default()
}

/// Find a compile-time pinned Vendor Public Key Bundle by `keyId`.
pub fn find_embedded_vendor_key(key_id: &str) -> Option<PublicKeyBundle> {
    embedded_vendor_public_keys()
        .into_iter()
        .find(|k| k.key_id == key_id)
}

/// Return all compile-time pinned TLS SPKI SHA-256 hashes.
pub fn embedded_tls_spki_pins() -> Vec<String> {
    EMBEDDED_TLS_SPKI_PINS
        .iter()
        .map(|s| (*s).to_string())
        .collect()
}
