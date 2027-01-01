//! MERGE AI SCADA Native Rust Post-Quantum License Enforcer (Phase 2.2 & 2.3).
//!
//! Combines:
//! - Triple-Hybrid PQC Signatures (`Ed25519 + ML-DSA-65 + SLH-DSA-SHA2-128s`)
//! - Crypto-Agile Hybrid KEM (`X25519 + ML-KEM-768 + Native HQC-192`) + AES-256-GCM
//! - Compile-Time Pinned Vendor Public Keys & TLS SPKI Pinning (`rustls`)
//! - Windows DPAPI + Isolated `license-vault.sqlite` + Registry Shadow Anchor
//!   (monotonic rollback & clock-tamper guard + one-time `grant_id` replay prevention)
//! - Signed & Encrypted `.ngxbundle` runtime packaging & integrity verification

pub mod bundle;
pub mod canonical;
pub mod constants;
pub mod der;
pub mod dpapi;
pub mod embedded_keys;
pub mod pqc_kem;
pub mod pqc_sig;
pub mod tls_pin;
pub mod vault;

use thiserror::Error;

#[derive(Debug, Error)]
pub enum EnforcerError {
    #[error("VALIDATION_ERROR: {0}")]
    Validation(String),
    #[error("CRYPTO_ERROR: {0}")]
    Crypto(String),
    #[error("TAMPER_DETECTED: {0}")]
    Tamper(String),
    #[error("ALREADY_USED: {0}")]
    AlreadyUsed(String),
    #[error("VAULT_ERROR: {0}")]
    Vault(String),
    #[error("TLS_PIN_ERROR: {0}")]
    Tls(String),
    #[error("IO_ERROR: {0}")]
    Io(String),
}
