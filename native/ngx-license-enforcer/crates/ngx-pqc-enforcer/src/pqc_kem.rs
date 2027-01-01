//! Crypto-Agile Hybrid KEM Opaque Authenticated Envelope:
//!   X25519 + ML-KEM-768 (NIST FIPS 203) + Native HQC-192 (NIST FIPS 207)
//!   -> HKDF-SHA3-256 -> AES-256-GCM (strict 16-byte auth tag, canonical header JSON AAD)
//!
//! 100% cross-language compatible with Phase 1 `license-server/domain/pqcCrypto.mjs`
//! AND provides the compiled native `hqc-192` provider wired into Phase 1's agile slot!

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use fips203::ml_kem_768;
use fips203::traits::{Decaps, Encaps, KeyGen as MlKemKeyGen, SerDes as MlKemSerDes};
use hkdf::Hkdf;
use hqc_kem::{Ciphertext as HqcCt, DecapsulationKey as HqcDk, EncapsulationKey as HqcEk, Hqc192, Hqc192Params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha3::Sha3_256;
use x25519_dalek::{PublicKey as X25519Pub, StaticSecret as X25519Secret};
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

use crate::canonical::{canonicalize_json, decode_strict_base64};
use crate::constants::{
    AES_GCM_IV_LEN, AES_GCM_TAG_LEN, DOMAIN_SEP_OPAQUE_ENVELOPE_AAD, HKDF_SALT_LEN,
    ML_KEM_768_CT_LEN, OPAQUE_ENVELOPE_SCHEMA,
};
use crate::der::{
    encode_x25519_spki_pem, normalize_pem, parse_ml_kem_768_pkcs8_pem, parse_ml_kem_768_spki_pem,
    parse_x25519_pkcs8_pem, parse_x25519_spki_pem, MlKem768PrivateMaterial,
};
use crate::EnforcerError;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecipientKemPublicKeys {
    pub x25519_public_pem: String,
    pub ml_kem_public_pem: String,
    #[serde(default)]
    pub hqc_public_b64: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
#[serde(rename_all = "camelCase")]
pub struct RecipientKemPrivateKeys {
    pub x25519_private_pem: String,
    pub ml_kem_private_pem: String,
    #[serde(default)]
    pub hqc_private_b64: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HybridKemEnvelopeHeader {
    pub schema: String,
    pub context: String,
    pub kem_algorithms: Vec<String>,
    pub salt_b64: String,
    pub iv_b64: String,
    pub eph_x25519_pub_pem: String,
    pub ml_kem_ciphertext_b64: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hqc_ciphertext_b64: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HybridKemEnvelope {
    pub header: HybridKemEnvelopeHeader,
    pub ciphertext_b64: String,
    pub auth_tag_b64: String,
}

// ============================================================================
// Native Compiled HQC-192 (NIST FIPS 207, Level 3) Primitives
// ============================================================================

/// Generate a native HQC-192 keypair using OS CSPRNG (`getrandom`).
pub fn hqc192_keygen() -> Result<(String, String), EnforcerError> {
    let mut seed = [0u8; 32];
    getrandom::getrandom(&mut seed)
        .map_err(|e| EnforcerError::Crypto(format!("OS RNG failed for HQC-192 keygen: {}", e)))?;
    let (ek, dk) = Hqc192::generate_key_deterministic(&seed);
    seed.zeroize();
    let pub_b64 = STANDARD.encode(ek.as_ref());
    let priv_b64 = STANDARD.encode(dk.as_ref());
    Ok((pub_b64, priv_b64))
}

/// Encapsulate a 32-byte shared secret to an HQC-192 public key (Base64).
/// Returns `(ciphertext_b64, shared_secret_bytes)`.
pub fn hqc192_encapsulate(pub_b64: &str) -> Result<(String, [u8; 32]), EnforcerError> {
    let pub_bytes = decode_strict_base64(pub_b64, None, "hqcPublicB64")?;
    let ek = HqcEk::<Hqc192Params>::try_from(pub_bytes.as_slice())
        .map_err(|e| EnforcerError::Crypto(format!("Invalid HQC-192 public key: {:?}", e)))?;

    // HQC-192 message size k = 24 bytes, salt = 16 bytes
    let mut m = [0u8; 24];
    let mut salt = [0u8; 16];
    getrandom::getrandom(&mut m)
        .map_err(|e| EnforcerError::Crypto(format!("OS RNG failed for HQC-192 encaps: {}", e)))?;
    getrandom::getrandom(&mut salt)
        .map_err(|e| EnforcerError::Crypto(format!("OS RNG failed for HQC-192 salt: {}", e)))?;

    let (ct, ss) = ek
        .encapsulate_deterministic(&m, &salt)
        .map_err(|e| EnforcerError::Crypto(format!("HQC-192 encapsulate failed: {:?}", e)))?;
    m.zeroize();
    salt.zeroize();

    let mut ss_arr = [0u8; 32];
    ss_arr.copy_from_slice(ss.as_ref());
    Ok((STANDARD.encode(ct.as_ref()), ss_arr))
}

/// Decapsulate an HQC-192 ciphertext using the HQC-192 private key (Base64).
pub fn hqc192_decapsulate(priv_b64: &str, ct_b64: &str) -> Result<[u8; 32], EnforcerError> {
    let mut priv_bytes = decode_strict_base64(priv_b64, None, "hqcPrivateB64")?;
    let dk_res = HqcDk::<Hqc192Params>::try_from(priv_bytes.as_slice());
    priv_bytes.zeroize();
    let dk = dk_res
        .map_err(|e| EnforcerError::Crypto(format!("Invalid HQC-192 private key: {:?}", e)))?;

    let ct_bytes = decode_strict_base64(ct_b64, None, "hqcCiphertextB64")?;
    let ct = HqcCt::<Hqc192Params>::try_from(ct_bytes.as_slice())
        .map_err(|e| EnforcerError::Crypto(format!("Invalid HQC-192 ciphertext: {:?}", e)))?;

    let ss = dk.decapsulate(&ct);
    let mut ss_arr = [0u8; 32];
    ss_arr.copy_from_slice(ss.as_ref());
    Ok(ss_arr)
}

// ============================================================================
// Hybrid KEM Opaque Envelope (X25519 + ML-KEM-768 + Optional HQC-192)
// ============================================================================

pub fn seal_hybrid_kem_envelope(
    plaintext_obj: &Value,
    recipient: &RecipientKemPublicKeys,
    context_label: &str,
) -> Result<HybridKemEnvelope, EnforcerError> {
    let recip_x25519_raw = parse_x25519_spki_pem(&recipient.x25519_public_pem)?;
    let recip_mlkem_raw = parse_ml_kem_768_spki_pem(&recipient.ml_kem_public_pem)?;

    // 1. Ephemeral X25519 ECDH (verify contributory — rejects low-order peer keys!)
    let mut eph_seed = Zeroizing::new([0u8; 32]);
    getrandom::getrandom(eph_seed.as_mut())
        .map_err(|e| EnforcerError::Crypto(format!("OS RNG failed: {}", e)))?;
    let eph_sk = X25519Secret::from(*eph_seed);
    let eph_pub_raw = X25519Pub::from(&eph_sk).to_bytes();
    let x25519_ss = eph_sk.diffie_hellman(&X25519Pub::from(recip_x25519_raw));
    if !x25519_ss.was_contributory() {
        return Err(EnforcerError::Crypto(
            "X25519 peer public key is low-order / non-contributory.".into(),
        ));
    }
    let x25519_shared = Zeroizing::new(x25519_ss.to_bytes());

    // 2. ML-KEM-768 encapsulate (FIPS 203)
    let mlkem_ek = ml_kem_768::EncapsKey::try_from_bytes(recip_mlkem_raw)
        .map_err(|e| EnforcerError::Crypto(format!("Invalid ML-KEM-768 ek: {}", e)))?;
    let (mlkem_ss, mlkem_ct) = mlkem_ek
        .try_encaps()
        .map_err(|e| EnforcerError::Crypto(format!("ML-KEM-768 encaps failed: {}", e)))?;
    let mlkem_shared = Zeroizing::new(mlkem_ss.into_bytes());

    let mut kem_algs = vec!["x25519".to_string(), "ml-kem-768".to_string()];
    let mut ikm = Zeroizing::new(Vec::with_capacity(96));
    ikm.extend_from_slice(x25519_shared.as_ref());
    ikm.extend_from_slice(mlkem_shared.as_ref());

    // 3. Optional Native HQC-192 encapsulate (FIPS 207)
    let hqc_ciphertext_b64 = if let Some(ref hqc_pub) = recipient.hqc_public_b64 {
        if !hqc_pub.trim().is_empty() {
            let (ct_b64, ss) = hqc192_encapsulate(hqc_pub)?;
            let ss = Zeroizing::new(ss);
            kem_algs.push("hqc-192".to_string());
            ikm.extend_from_slice(ss.as_ref());
            Some(ct_b64)
        } else {
            None
        }
    } else {
        None
    };

    // 4. HKDF-SHA3-256 -> 32-byte AES-256-GCM key
    let mut salt = [0u8; HKDF_SALT_LEN];
    let mut iv = [0u8; AES_GCM_IV_LEN];
    getrandom::getrandom(&mut salt)
        .map_err(|e| EnforcerError::Crypto(format!("OS RNG salt failed: {}", e)))?;
    getrandom::getrandom(&mut iv)
        .map_err(|e| EnforcerError::Crypto(format!("OS RNG iv failed: {}", e)))?;

    let info = format!(
        "{}{}:{}",
        DOMAIN_SEP_OPAQUE_ENVELOPE_AAD,
        context_label,
        kem_algs.join("+")
    );
    let hk = Hkdf::<Sha3_256>::new(Some(&salt), ikm.as_ref());
    let mut aes_key = Zeroizing::new([0u8; 32]);
    hk.expand(info.as_bytes(), aes_key.as_mut())
        .map_err(|_| EnforcerError::Crypto("HKDF-SHA3-256 expand failed.".into()))?;

    let header = HybridKemEnvelopeHeader {
        schema: OPAQUE_ENVELOPE_SCHEMA.to_string(),
        context: context_label.to_string(),
        kem_algorithms: kem_algs,
        salt_b64: STANDARD.encode(salt),
        iv_b64: STANDARD.encode(iv),
        eph_x25519_pub_pem: normalize_pem(&encode_x25519_spki_pem(&eph_pub_raw)),
        ml_kem_ciphertext_b64: STANDARD.encode(mlkem_ct.into_bytes()),
        hqc_ciphertext_b64,
    };

    let header_val = serde_json::to_value(&header)
        .map_err(|e| EnforcerError::Crypto(format!("Header serialize failed: {}", e)))?;
    let aad = canonicalize_json(&header_val)?;
    let plaintext = Zeroizing::new(canonicalize_json(plaintext_obj)?.into_bytes());

    let cipher = Aes256Gcm::new_from_slice(aes_key.as_ref())
        .map_err(|_| EnforcerError::Crypto("AES-256-GCM key init failed.".into()))?;

    let ct_and_tag = cipher
        .encrypt(
            Nonce::from_slice(&iv),
            Payload {
                msg: plaintext.as_ref(),
                aad: aad.as_bytes(),
            },
        )
        .map_err(|_| EnforcerError::Crypto("AES-256-GCM seal failed.".into()))?;

    if ct_and_tag.len() < AES_GCM_TAG_LEN {
        return Err(EnforcerError::Crypto("Invalid AES-GCM output.".into()));
    }
    let split_at = ct_and_tag.len() - AES_GCM_TAG_LEN;
    let (ct, tag) = ct_and_tag.split_at(split_at);

    Ok(HybridKemEnvelope {
        header,
        ciphertext_b64: STANDARD.encode(ct),
        auth_tag_b64: STANDARD.encode(tag),
    })
}

pub fn open_hybrid_kem_envelope(
    envelope: &HybridKemEnvelope,
    recipient: &RecipientKemPrivateKeys,
) -> Result<Value, EnforcerError> {
    let header = &envelope.header;
    if header.schema != OPAQUE_ENVELOPE_SCHEMA {
        return Err(EnforcerError::Crypto(
            "Unsupported or malformed PQC KEM envelope schema.".into(),
        ));
    }
    let algs: Vec<&str> = header.kem_algorithms.iter().map(|s| s.as_str()).collect();
    let uses_hqc = match algs.as_slice() {
        ["x25519", "ml-kem-768"] => {
            if header.hqc_ciphertext_b64.is_some() {
                return Err(EnforcerError::Crypto(
                    "Unexpected hqcCiphertextB64 in 2-KEM envelope header.".into(),
                ));
            }
            false
        }
        ["x25519", "ml-kem-768", "hqc-192"] => true,
        _ => {
            return Err(EnforcerError::Crypto(
                "Unsupported or non-canonical kemAlgorithms set in envelope header.".into(),
            ));
        }
    };

    // Strict canonical Base64 + exact byte lengths (blocks 4-byte AES-GCM tag truncation!)
    let salt = decode_strict_base64(&header.salt_b64, Some(HKDF_SALT_LEN), "header.saltB64")?;
    let iv = decode_strict_base64(&header.iv_b64, Some(AES_GCM_IV_LEN), "header.ivB64")?;
    let mlkem_ct_vec = decode_strict_base64(
        &header.ml_kem_ciphertext_b64,
        Some(ML_KEM_768_CT_LEN),
        "header.mlKemCiphertextB64",
    )?;
    let auth_tag = decode_strict_base64(
        &envelope.auth_tag_b64,
        Some(AES_GCM_TAG_LEN),
        "authTagB64",
    )?;
    let ciphertext = decode_strict_base64(&envelope.ciphertext_b64, None, "ciphertextB64")?;

    // 1. X25519 ECDH (reject low-order non-contributory ephemeral keys!)
    let eph_pub_raw = parse_x25519_spki_pem(&header.eph_x25519_pub_pem)?;
    let x_priv_raw = Zeroizing::new(parse_x25519_pkcs8_pem(&recipient.x25519_private_pem)?);
    let x_sk = X25519Secret::from(*x_priv_raw);
    let x25519_ss = x_sk.diffie_hellman(&X25519Pub::from(eph_pub_raw));
    if !x25519_ss.was_contributory() {
        return Err(EnforcerError::Crypto(
            "Envelope ephemeral X25519 public key is low-order / non-contributory.".into(),
        ));
    }
    let x25519_shared = Zeroizing::new(x25519_ss.to_bytes());

    // 2. ML-KEM-768 decapsulate (FIPS 203)
    let mlkem_dk = match parse_ml_kem_768_pkcs8_pem(&recipient.ml_kem_private_pem)? {
        MlKem768PrivateMaterial::Expanded(mut expanded) => {
            let res = ml_kem_768::DecapsKey::try_from_bytes(*expanded);
            expanded.as_mut().zeroize();
            res.map_err(|e| EnforcerError::Crypto(format!("Invalid ML-KEM-768 dk: {}", e)))?
        }
        MlKem768PrivateMaterial::Seed(seed) => {
            let seed = Zeroizing::new(seed);
            let mut d = Zeroizing::new([0u8; 32]);
            let mut z = Zeroizing::new([0u8; 32]);
            d.copy_from_slice(&seed[..32]);
            z.copy_from_slice(&seed[32..64]);
            let (_ek, dk) = ml_kem_768::KG::keygen_from_seed(*d, *z);
            dk
        }
    };
    let mlkem_ct_arr: [u8; ML_KEM_768_CT_LEN] = mlkem_ct_vec
        .try_into()
        .map_err(|_| EnforcerError::Crypto("Invalid ML-KEM-768 ciphertext length.".into()))?;
    let mlkem_ct = ml_kem_768::CipherText::try_from_bytes(mlkem_ct_arr)
        .map_err(|e| EnforcerError::Crypto(format!("Malformed ML-KEM-768 ciphertext: {}", e)))?;
    let mlkem_shared = Zeroizing::new(
        mlkem_dk
            .try_decaps(&mlkem_ct)
            .map_err(|e| EnforcerError::Crypto(format!("ML-KEM-768 decaps failed: {}", e)))?
            .into_bytes(),
    );

    let mut ikm = Zeroizing::new(Vec::with_capacity(96));
    ikm.extend_from_slice(x25519_shared.as_ref());
    ikm.extend_from_slice(mlkem_shared.as_ref());

    // 3. Optional HQC-192 decapsulate (FIPS 207)
    if uses_hqc {
        let hqc_priv = recipient
            .hqc_private_b64
            .as_deref()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                EnforcerError::Crypto("Envelope requires HQC-192 private key to decapsulate.".into())
            })?;
        let hqc_ct = header
            .hqc_ciphertext_b64
            .as_deref()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                EnforcerError::Crypto("Missing HQC-192 ciphertext in envelope header.".into())
            })?;
        let ss = Zeroizing::new(hqc192_decapsulate(hqc_priv, hqc_ct)?);
        ikm.extend_from_slice(ss.as_ref());
    }

    // 4. HKDF-SHA3-256 -> AES-256-GCM decrypt
    let info = format!(
        "{}{}:{}",
        DOMAIN_SEP_OPAQUE_ENVELOPE_AAD,
        header.context,
        header.kem_algorithms.join("+")
    );
    let hk = Hkdf::<Sha3_256>::new(Some(&salt), ikm.as_ref());
    let mut aes_key = Zeroizing::new([0u8; 32]);
    hk.expand(info.as_bytes(), aes_key.as_mut())
        .map_err(|_| EnforcerError::Crypto("HKDF-SHA3-256 expand failed.".into()))?;

    let header_val = serde_json::to_value(header)
        .map_err(|e| EnforcerError::Crypto(format!("Header serialize failed: {}", e)))?;
    let aad = canonicalize_json(&header_val)?;

    let mut combined_ct = Vec::with_capacity(ciphertext.len() + AES_GCM_TAG_LEN);
    combined_ct.extend_from_slice(&ciphertext);
    combined_ct.extend_from_slice(&auth_tag);

    let cipher = Aes256Gcm::new_from_slice(aes_key.as_ref())
        .map_err(|_| EnforcerError::Crypto("AES-256-GCM key init failed.".into()))?;

    let plaintext = Zeroizing::new(
        cipher
            .decrypt(
                Nonce::from_slice(&iv),
                Payload {
                    msg: &combined_ct,
                    aad: aad.as_bytes(),
                },
            )
            .map_err(|_| {
                EnforcerError::Crypto(
                    "Hybrid PQC KEM envelope authentication or decryption failed.".into(),
                )
            })?,
    );

    serde_json::from_slice(plaintext.as_ref())
        .map_err(|_| EnforcerError::Crypto("Decrypted envelope JSON is malformed.".into()))
}
