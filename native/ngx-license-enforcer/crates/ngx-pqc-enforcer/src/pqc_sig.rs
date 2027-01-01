//! Triple-Hybrid Post-Quantum Digital Signatures:
//!   Ed25519 + ML-DSA-65 (NIST FIPS 204) + SLH-DSA-SHA2-128s (NIST FIPS 205)
//!
//! Strict AND verification: ALL THREE signatures MUST verify with exact canonical Base64
//! lengths, exact suite name, domain separation prefix, and signingKeyId binding.
//! 100% cross-language compatible with Phase 1 Node.js 24 / OpenSSL 3.5.4 `pqcCrypto.mjs`!

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use ed25519_dalek::{Signature as Ed25519Sig, Signer as EdSigner, SigningKey, VerifyingKey};
use fips203::ml_kem_768;
use fips203::traits::{KeyGen as MlKemKeyGen, SerDes as MlKemSerDes};
use fips204::ml_dsa_65;
use fips204::traits::{KeyGen as MlDsaKeyGen, SerDes as MlDsaSerDes, Signer as MlDsaSigner, Verifier as MlDsaVerifier};
use fips205::slh_dsa_sha2_128s;
use fips205::traits::{SerDes as SlhDsaSerDes, Signer as SlhDsaSigner, Verifier as SlhDsaVerifier};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use x25519_dalek::{PublicKey as X25519Pub, StaticSecret as X25519Secret};
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

use crate::canonical::{canonicalize_json, decode_strict_base64, sha3_256_hex};
use crate::constants::{
    ED25519_SIG_LEN, KEM_ALGORITHMS_WITH_HQC, ML_DSA_65_SIG_LEN, PQC_SUITE_NAME, SIG_ALGORITHMS,
    SLH_DSA_SHA2_128S_SIG_LEN,
};
use crate::der::{
    encode_ed25519_pkcs8_pem, encode_ed25519_spki_pem, encode_ml_dsa_65_pkcs8_pem,
    encode_ml_dsa_65_spki_pem, encode_ml_kem_768_pkcs8_pem, encode_ml_kem_768_spki_pem,
    encode_slh_dsa_128s_pkcs8_pem, encode_slh_dsa_128s_spki_pem, encode_x25519_pkcs8_pem,
    encode_x25519_spki_pem, normalize_pem, parse_ed25519_pkcs8_pem, parse_ed25519_spki_pem,
    parse_ml_dsa_65_pkcs8_pem, parse_ml_dsa_65_spki_pem, parse_slh_dsa_128s_pkcs8_pem,
    parse_slh_dsa_128s_spki_pem, MlDsa65PrivateMaterial,
};
use crate::pqc_kem::hqc192_keygen;
use crate::EnforcerError;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicKeyBundle {
    pub key_id: String,
    #[serde(default = "default_suite_name")]
    pub suite_name: String,
    #[serde(default)]
    pub sig_algorithms: Vec<String>,
    #[serde(default)]
    pub kem_algorithms: Vec<String>,
    pub ed25519_public_pem: String,
    pub ml_dsa_65_public_pem: String,
    pub slh_dsa_public_pem: String,
    #[serde(default)]
    pub x25519_public_pem: String,
    #[serde(default)]
    pub ml_kem_public_pem: String,
    #[serde(default)]
    pub hqc_public_b64: Option<String>,
    #[serde(default)]
    pub public_fingerprint: String,
}

fn default_suite_name() -> String {
    PQC_SUITE_NAME.to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
#[serde(rename_all = "camelCase")]
pub struct PrivateKeyBundle {
    pub key_id: String,
    pub ed25519_private_pem: String,
    pub ml_dsa_65_private_pem: String,
    pub slh_dsa_private_pem: String,
    #[serde(default)]
    pub x25519_private_pem: String,
    #[serde(default)]
    pub ml_kem_private_pem: String,
    #[serde(default)]
    pub hqc_private_b64: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HybridSignatures {
    pub suite: String,
    pub key_id: String,
    pub ed25519: String,
    pub ml_dsa_65: String,
    #[serde(rename = "slhDsaSha2_128s")]
    pub slh_dsa_sha2_128s: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HybridVerifyChecks {
    pub ed25519: bool,
    pub ml_dsa_65: bool,
    #[serde(rename = "slhDsaSha2_128s")]
    pub slh_dsa_sha2_128s: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HybridVerifyResult {
    pub ok: bool,
    pub checks: HybridVerifyChecks,
    pub error: Option<String>,
}

pub fn compute_hybrid_key_bundle_fingerprint(pub_bundle: &PublicKeyBundle) -> Result<String, EnforcerError> {
    let hqc_val = pub_bundle
        .hqc_public_b64
        .as_deref()
        .filter(|s| !s.is_empty());
    let val = json!({
        "ed25519": normalize_pem(&pub_bundle.ed25519_public_pem),
        "mlDsa65": normalize_pem(&pub_bundle.ml_dsa_65_public_pem),
        "slhDsa": normalize_pem(&pub_bundle.slh_dsa_public_pem),
        "x25519": normalize_pem(&pub_bundle.x25519_public_pem),
        "mlKem768": normalize_pem(&pub_bundle.ml_kem_public_pem),
        "hqc": hqc_val,
    });
    let canonical = canonicalize_json(&val)?;
    Ok(sha3_256_hex(canonical.as_bytes())[..32].to_string())
}

/// Resolve the authoritative Vendor Public Key for verification.
/// Whenever the binary was compiled with pinned `EMBEDDED_VENDOR_PUBLIC_KEYS_JSON`,
/// strictly requires matching an embedded key (blocking caller/disk key substitution!).
pub fn resolve_trusted_vendor_key(
    caller_key: Option<&PublicKeyBundle>,
    requested_key_id: Option<&str>,
) -> Result<PublicKeyBundle, EnforcerError> {
    let embedded = crate::embedded_keys::embedded_vendor_public_keys();
    if !embedded.is_empty() {
        let target_id = requested_key_id
            .filter(|s| !s.trim().is_empty())
            .or_else(|| caller_key.map(|k| k.key_id.as_str()).filter(|s| !s.trim().is_empty()));
        let found = match target_id {
            Some(kid) => embedded.into_iter().find(|k| k.key_id == kid),
            None if embedded.len() == 1 => embedded.into_iter().next(),
            None => None,
        };
        return found.ok_or_else(|| {
            EnforcerError::Tamper(
                "UNTRUSTED_SIGNING_KEY: keyId is not present in compile-time pinned vendor trust anchors.".into(),
            )
        });
    }
    let provided = caller_key.cloned().ok_or_else(|| {
        EnforcerError::Validation(
            "Vendor public key bundle is required when no compile-time embedded keys are present.".into(),
        )
    })?;
    if provided.key_id.trim().is_empty() {
        return Err(EnforcerError::Validation("Vendor public key bundle keyId cannot be empty.".into()));
    }
    Ok(provided)
}

/// Generate a complete 6-algorithm Hybrid PQC keypair bundle in native Rust
/// (Ed25519 + ML-DSA-65 + SLH-DSA-SHA2-128s + X25519 + ML-KEM-768 + HQC-192).
pub fn generate_hybrid_pqc_key_bundle(
    key_id: &str,
) -> Result<(PublicKeyBundle, PrivateKeyBundle), EnforcerError> {
    // 1. Ed25519
    let mut ed_seed = [0u8; 32];
    getrandom::getrandom(&mut ed_seed).map_err(|e| EnforcerError::Crypto(format!("RNG failed: {}", e)))?;
    let ed_sk = SigningKey::from_bytes(&ed_seed);
    let ed_pk = ed_sk.verifying_key().to_bytes();
    let ed_pub_pem = encode_ed25519_spki_pem(&ed_pk);
    let ed_priv_pem = encode_ed25519_pkcs8_pem(&ed_seed);
    ed_seed.zeroize();

    // 2. ML-DSA-65 (FIPS 204)
    let mut mldsa_seed = [0u8; 32];
    getrandom::getrandom(&mut mldsa_seed).map_err(|e| EnforcerError::Crypto(format!("RNG failed: {}", e)))?;
    let (mldsa_pk, mldsa_sk) = ml_dsa_65::KG::keygen_from_seed(&mldsa_seed);
    let mldsa_pk_bytes = mldsa_pk.into_bytes();
    let mut mldsa_sk_bytes = mldsa_sk.into_bytes();
    let mldsa_pub_pem = encode_ml_dsa_65_spki_pem(&mldsa_pk_bytes);
    let mldsa_priv_pem = encode_ml_dsa_65_pkcs8_pem(&mldsa_seed, &mldsa_sk_bytes);
    mldsa_seed.zeroize();
    mldsa_sk_bytes.zeroize();

    // 3. SLH-DSA-SHA2-128s (FIPS 205)
    let (slh_pk, slh_sk) = slh_dsa_sha2_128s::try_keygen()
        .map_err(|e| EnforcerError::Crypto(format!("SLH-DSA keygen failed: {}", e)))?;
    let slh_pk_bytes = slh_pk.into_bytes();
    let mut slh_sk_bytes = slh_sk.into_bytes();
    let slh_pub_pem = encode_slh_dsa_128s_spki_pem(&slh_pk_bytes);
    let slh_priv_pem = encode_slh_dsa_128s_pkcs8_pem(&slh_sk_bytes);
    slh_sk_bytes.zeroize();

    // 4. X25519
    let mut x_seed = [0u8; 32];
    getrandom::getrandom(&mut x_seed).map_err(|e| EnforcerError::Crypto(format!("RNG failed: {}", e)))?;
    let x_sk = X25519Secret::from(x_seed);
    let x_pk = X25519Pub::from(&x_sk).to_bytes();
    let x_pub_pem = encode_x25519_spki_pem(&x_pk);
    let x_priv_pem = encode_x25519_pkcs8_pem(&x_seed);
    x_seed.zeroize();

    // 5. ML-KEM-768 (FIPS 203)
    let mut kem_d = [0u8; 32];
    let mut kem_z = [0u8; 32];
    getrandom::getrandom(&mut kem_d).map_err(|e| EnforcerError::Crypto(format!("RNG failed: {}", e)))?;
    getrandom::getrandom(&mut kem_z).map_err(|e| EnforcerError::Crypto(format!("RNG failed: {}", e)))?;
    let (kem_ek, kem_dk) = ml_kem_768::KG::keygen_from_seed(kem_d, kem_z);
    let mut kem_seed64 = [0u8; 64];
    kem_seed64[..32].copy_from_slice(&kem_d);
    kem_seed64[32..64].copy_from_slice(&kem_z);
    let kem_ek_bytes = kem_ek.into_bytes();
    let mut kem_dk_bytes = kem_dk.into_bytes();
    let kem_pub_pem = encode_ml_kem_768_spki_pem(&kem_ek_bytes);
    let kem_priv_pem = encode_ml_kem_768_pkcs8_pem(&kem_seed64, &kem_dk_bytes);
    kem_d.zeroize();
    kem_z.zeroize();
    kem_seed64.zeroize();
    kem_dk_bytes.zeroize();

    // 6. HQC-192 (FIPS 207)
    let (hqc_pub_b64, hqc_priv_b64) = hqc192_keygen()?;

    let mut pub_bundle = PublicKeyBundle {
        key_id: key_id.to_string(),
        suite_name: PQC_SUITE_NAME.to_string(),
        sig_algorithms: SIG_ALGORITHMS.iter().map(|s| (*s).to_string()).collect(),
        kem_algorithms: KEM_ALGORITHMS_WITH_HQC
            .iter()
            .map(|s| (*s).to_string())
            .collect(),
        ed25519_public_pem: ed_pub_pem,
        ml_dsa_65_public_pem: mldsa_pub_pem,
        slh_dsa_public_pem: slh_pub_pem,
        x25519_public_pem: x_pub_pem,
        ml_kem_public_pem: kem_pub_pem,
        hqc_public_b64: Some(hqc_pub_b64),
        public_fingerprint: String::new(),
    };
    pub_bundle.public_fingerprint = compute_hybrid_key_bundle_fingerprint(&pub_bundle)?;

    let priv_bundle = PrivateKeyBundle {
        key_id: key_id.to_string(),
        ed25519_private_pem: ed_priv_pem,
        ml_dsa_65_private_pem: mldsa_priv_pem,
        slh_dsa_private_pem: slh_priv_pem,
        x25519_private_pem: x_priv_pem,
        ml_kem_private_pem: kem_priv_pem,
        hqc_private_b64: Some(hqc_priv_b64),
    };

    Ok((pub_bundle, priv_bundle))
}

fn build_domain_separated_message(
    domain_separator: &str,
    payload: &Value,
) -> Result<Vec<u8>, EnforcerError> {
    if domain_separator.is_empty() {
        return Err(EnforcerError::Validation(
            "domainSeparator is required for signing/verification.".into(),
        ));
    }
    let canonical = canonicalize_json(payload)?;
    let mut msg = Vec::with_capacity(domain_separator.len() + canonical.len());
    msg.extend_from_slice(domain_separator.as_bytes());
    msg.extend_from_slice(canonical.as_bytes());
    Ok(msg)
}

/// Sign payload with ALL THREE algorithms (Ed25519 + ML-DSA-65 + SLH-DSA-SHA2-128s).
pub fn sign_hybrid_payload(
    domain_separator: &str,
    payload: &Value,
    priv_bundle: &PrivateKeyBundle,
) -> Result<HybridSignatures, EnforcerError> {
    let msg = build_domain_separated_message(domain_separator, payload)?;

    // 1. Ed25519
    let mut ed_seed = parse_ed25519_pkcs8_pem(&priv_bundle.ed25519_private_pem)?;
    let ed_sk = SigningKey::from_bytes(&ed_seed);
    ed_seed.zeroize();
    let ed_sig = ed_sk.sign(&msg);

    // 2. ML-DSA-65 (FIPS 204, empty context &[] matching OpenSSL 3.5.4)
    let mldsa_sk = match parse_ml_dsa_65_pkcs8_pem(&priv_bundle.ml_dsa_65_private_pem)? {
        MlDsa65PrivateMaterial::Expanded(mut expanded) => {
            let res = ml_dsa_65::PrivateKey::try_from_bytes(*expanded);
            expanded.as_mut().zeroize();
            res.map_err(|e| EnforcerError::Crypto(format!("Invalid ML-DSA-65 sk: {}", e)))?
        }
        MlDsa65PrivateMaterial::Seed(seed) => {
            let seed = Zeroizing::new(seed);
            let (_pk, sk) = ml_dsa_65::KG::keygen_from_seed(&seed);
            sk
        }
    };
    let mldsa_sig = mldsa_sk
        .try_sign(&msg, &[])
        .map_err(|e| EnforcerError::Crypto(format!("ML-DSA-65 sign failed: {}", e)))?;

    // 3. SLH-DSA-SHA2-128s (FIPS 205, empty context &[], hedged = true matching OpenSSL 3.5.4)
    let mut slh_bytes = parse_slh_dsa_128s_pkcs8_pem(&priv_bundle.slh_dsa_private_pem)?;
    let slh_sk_res = slh_dsa_sha2_128s::PrivateKey::try_from_bytes(slh_bytes);
    slh_bytes.zeroize();
    let slh_sk = slh_sk_res
        .map_err(|e| EnforcerError::Crypto(format!("Invalid SLH-DSA sk: {}", e)))?;
    let slh_sig = slh_sk
        .try_sign(&msg, &[], true)
        .map_err(|e| EnforcerError::Crypto(format!("SLH-DSA sign failed: {}", e)))?;

    Ok(HybridSignatures {
        suite: PQC_SUITE_NAME.to_string(),
        key_id: priv_bundle.key_id.clone(),
        ed25519: STANDARD.encode(ed_sig.to_bytes()),
        ml_dsa_65: STANDARD.encode(mldsa_sig),
        slh_dsa_sha2_128s: STANDARD.encode(slh_sig),
    })
}

/// Strictly verify ALL THREE signatures (Ed25519 AND ML-DSA-65 AND SLH-DSA-SHA2-128s).
pub fn verify_hybrid_payload(
    domain_separator: &str,
    payload: &Value,
    signatures: &HybridSignatures,
    pub_bundle: &PublicKeyBundle,
) -> HybridVerifyResult {
    let mut checks = HybridVerifyChecks {
        ed25519: false,
        ml_dsa_65: false,
        slh_dsa_sha2_128s: false,
    };

    if signatures.suite != PQC_SUITE_NAME {
        return HybridVerifyResult {
            ok: false,
            checks,
            error: Some(format!(
                "Unsupported PQC signature suite \"{}\".",
                signatures.suite
            )),
        };
    }
    if pub_bundle.key_id.trim().is_empty() {
        return HybridVerifyResult {
            ok: false,
            checks,
            error: Some("Verification public key bundle keyId cannot be empty.".into()),
        };
    }
    if signatures.key_id != pub_bundle.key_id {
        return HybridVerifyResult {
            ok: false,
            checks,
            error: Some("Signature keyId does not match verification public key bundle.".into()),
        };
    }
    if let Some(val) = payload.get("signingKeyId") {
        match val.as_str() {
            Some(payload_key_id) if payload_key_id == pub_bundle.key_id => {}
            _ => {
                return HybridVerifyResult {
                    ok: false,
                    checks,
                    error: Some(
                        "Payload signingKeyId does not match verification public key bundle."
                            .into(),
                    ),
                };
            }
        }
    }

    let msg = match build_domain_separated_message(domain_separator, payload) {
        Ok(m) => m,
        Err(e) => {
            return HybridVerifyResult {
                ok: false,
                checks,
                error: Some(e.to_string()),
            };
        }
    };

    // 1. Verify Ed25519 (strict verification blocks small-order / non-canonical R malleability)
    if let (Ok(pk_raw), Ok(sig_bytes)) = (
        parse_ed25519_spki_pem(&pub_bundle.ed25519_public_pem),
        decode_strict_base64(&signatures.ed25519, Some(ED25519_SIG_LEN), "signatures.ed25519"),
    ) {
        if let (Ok(vk), Ok(sig_arr)) = (
            VerifyingKey::from_bytes(&pk_raw),
            <[u8; 64]>::try_from(sig_bytes.as_slice()),
        ) {
            let sig = Ed25519Sig::from_bytes(&sig_arr);
            checks.ed25519 = vk.verify_strict(&msg, &sig).is_ok();
        }
    }

    // 2. Verify ML-DSA-65 (FIPS 204)
    if let (Ok(pk_raw), Ok(sig_bytes)) = (
        parse_ml_dsa_65_spki_pem(&pub_bundle.ml_dsa_65_public_pem),
        decode_strict_base64(
            &signatures.ml_dsa_65,
            Some(ML_DSA_65_SIG_LEN),
            "signatures.mlDsa65",
        ),
    ) {
        if let (Ok(pk), Ok(sig_arr)) = (
            ml_dsa_65::PublicKey::try_from_bytes(pk_raw),
            <[u8; ML_DSA_65_SIG_LEN]>::try_from(sig_bytes.as_slice()),
        ) {
            checks.ml_dsa_65 = pk.verify(&msg, &sig_arr, &[]);
        }
    }

    // 3. Verify SLH-DSA-SHA2-128s (FIPS 205)
    if let (Ok(pk_raw), Ok(sig_bytes)) = (
        parse_slh_dsa_128s_spki_pem(&pub_bundle.slh_dsa_public_pem),
        decode_strict_base64(
            &signatures.slh_dsa_sha2_128s,
            Some(SLH_DSA_SHA2_128S_SIG_LEN),
            "signatures.slhDsaSha2_128s",
        ),
    ) {
        if let (Ok(pk), Ok(sig_arr)) = (
            slh_dsa_sha2_128s::PublicKey::try_from_bytes(pk_raw),
            <[u8; SLH_DSA_SHA2_128S_SIG_LEN]>::try_from(sig_bytes.as_slice()),
        ) {
            checks.slh_dsa_sha2_128s = pk.verify(&msg, &sig_arr, &[]);
        }
    }

    let ok = checks.ed25519 && checks.ml_dsa_65 && checks.slh_dsa_sha2_128s;
    HybridVerifyResult {
        ok,
        checks,
        error: if ok {
            None
        } else {
            Some("Hybrid PQC signature verification failed (all 3 algorithms must verify).".into())
        },
    }
}
