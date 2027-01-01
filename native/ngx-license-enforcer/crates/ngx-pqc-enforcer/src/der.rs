//! Exact OpenSSL 3.5.4 / Node.js 24 SPKI & PKCS#8 PEM/DER key codec for:
//! - Ed25519 (OID 1.3.101.112)
//! - X25519 (OID 1.3.101.110)
//! - ML-DSA-65 (NIST FIPS 204, OID 2.16.840.1.101.3.4.3.18)
//! - SLH-DSA-SHA2-128s (NIST FIPS 205, OID 2.16.840.1.101.3.4.3.20)
//! - ML-KEM-768 (NIST FIPS 203, OID 2.16.840.1.101.3.4.4.2)
//!
//! Strictly validates OIDs and exact DER lengths so key-type confusion attacks are impossible.

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use zeroize::Zeroizing;

use crate::EnforcerError;

// Exact fixed DER SPKI headers emitted by OpenSSL 3.5.4 / RFC 8410 / IETF LAMPS
const ED25519_SPKI_PREFIX: &[u8] = &[
    0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
];
const ED25519_PKCS8_PREFIX: &[u8] = &[
    0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
];

const X25519_SPKI_PREFIX: &[u8] = &[
    0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x03, 0x21, 0x00,
];
const X25519_PKCS8_PREFIX: &[u8] = &[
    0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20,
];

// ML-DSA-65 OID 2.16.840.1.101.3.4.3.18 = 06 09 60 86 48 01 65 03 04 03 12
const ML_DSA_65_ALGID: &[u8] = &[
    0x30, 0x0b, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x03, 0x12,
];
const ML_DSA_65_SPKI_PREFIX: &[u8] = &[
    0x30, 0x82, 0x07, 0xb2, 0x30, 0x0b, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x03,
    0x12, 0x03, 0x82, 0x07, 0xa1, 0x00,
];
// OpenSSL 3.5.4 PKCS#8 expanded-only encoding for ML-DSA-65 (4032-byte key):
// SEQUENCE(4054) { INTEGER 0, AlgId(13), OCTET STRING(4036) { OCTET STRING(4032) } }
// OR CHOICE { seed [0] (32), expanded (4032), both SEQUENCE { seed(32), expanded(4032) } }

// SLH-DSA-SHA2-128s OID 2.16.840.1.101.3.4.3.20 = 06 09 60 86 48 01 65 03 04 03 14
const SLH_DSA_128S_SPKI_PREFIX: &[u8] = &[
    0x30, 0x30, 0x30, 0x0b, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x03, 0x14, 0x03,
    0x21, 0x00,
];
const SLH_DSA_128S_PKCS8_PREFIX: &[u8] = &[
    0x30, 0x52, 0x02, 0x01, 0x00, 0x30, 0x0b, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04,
    0x03, 0x14, 0x04, 0x40,
];

// ML-KEM-768 OID 2.16.840.1.101.3.4.4.2 = 06 09 60 86 48 01 65 03 04 04 02
const ML_KEM_768_ALGID: &[u8] = &[
    0x30, 0x0b, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x04, 0x02,
];
const ML_KEM_768_SPKI_PREFIX: &[u8] = &[
    0x30, 0x82, 0x04, 0xb2, 0x30, 0x0b, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x04,
    0x02, 0x03, 0x82, 0x04, 0xa1, 0x00,
];

pub fn normalize_pem(pem: &str) -> String {
    pem.replace("\r\n", "\n").trim().to_string()
}

pub fn decode_pem(pem: &str, expected_label: &str) -> Result<Zeroizing<Vec<u8>>, EnforcerError> {
    let norm = normalize_pem(pem);
    let begin = format!("-----BEGIN {}-----", expected_label);
    let end = format!("-----END {}-----", expected_label);
    // Strict PEM framing: reject arbitrary leading/trailing text outside BEGIN/END boundaries
    if !norm.starts_with(&begin) || !norm.ends_with(&end) {
        return Err(EnforcerError::Crypto(format!(
            "PEM must be strictly framed by '{}' and '{}'.",
            begin, end
        )));
    }
    let body = &norm[begin.len()..norm.len() - end.len()];
    let b64: String = body.chars().filter(|c| !c.is_whitespace()).collect();
    if b64.is_empty() {
        return Err(EnforcerError::Crypto(format!(
            "Empty PEM body ({}).",
            expected_label
        )));
    }
    let decoded = STANDARD
        .decode(b64.as_bytes())
        .map_err(|_| EnforcerError::Crypto(format!("Malformed PEM Base64 ({}).", expected_label)))?;
    Ok(Zeroizing::new(decoded))
}

pub fn encode_pem(label: &str, der: &[u8]) -> String {
    let b64 = STANDARD.encode(der);
    let mut lines = Vec::new();
    lines.push(format!("-----BEGIN {}-----", label));
    for chunk in b64.as_bytes().chunks(64) {
        lines.push(std::str::from_utf8(chunk).unwrap_or("").to_string());
    }
    lines.push(format!("-----END {}-----", label));
    lines.join("\n")
}

/// Minimal strict canonical DER TLV reader (rejects non-minimal BER length encodings).
fn read_der_tlv(input: &[u8]) -> Result<(u8, &[u8], &[u8]), EnforcerError> {
    if input.len() < 2 {
        return Err(EnforcerError::Crypto("Truncated DER TLV.".into()));
    }
    let tag = input[0];
    let len_byte = input[1];
    let (len, hdr_len) = if (len_byte & 0x80) == 0 {
        (len_byte as usize, 2usize)
    } else {
        let num_octets = (len_byte & 0x7f) as usize;
        if num_octets == 0 || num_octets > 4 || input.len() < 2 + num_octets {
            return Err(EnforcerError::Crypto("Invalid DER length encoding.".into()));
        }
        // Reject leading 0x00 length octets (non-canonical BER)
        if input[2] == 0x00 {
            return Err(EnforcerError::Crypto("Non-canonical DER leading-zero length.".into()));
        }
        let mut val = 0usize;
        for &b in &input[2..2 + num_octets] {
            val = (val << 8) | (b as usize);
        }
        // Reject long-form lengths for values < 128 (non-canonical BER)
        if val < 128 {
            return Err(EnforcerError::Crypto("Non-canonical DER long-form short length.".into()));
        }
        (val, 2 + num_octets)
    };
    if input.len() < hdr_len.saturating_add(len) {
        return Err(EnforcerError::Crypto("DER TLV exceeds buffer bounds.".into()));
    }
    Ok((tag, &input[hdr_len..hdr_len + len], &input[hdr_len + len..]))
}

fn push_der_tlv(out: &mut Vec<u8>, tag: u8, value: &[u8]) {
    out.push(tag);
    let len = value.len();
    if len < 128 {
        out.push(len as u8);
    } else if len <= 0xff {
        out.push(0x81);
        out.push(len as u8);
    } else if len <= 0xffff {
        out.push(0x82);
        out.push((len >> 8) as u8);
        out.push((len & 0xff) as u8);
    } else {
        out.push(0x83);
        out.push((len >> 16) as u8);
        out.push(((len >> 8) & 0xff) as u8);
        out.push((len & 0xff) as u8);
    }
    out.extend_from_slice(value);
}

// ============================================================================
// Ed25519
// ============================================================================
pub fn parse_ed25519_spki_pem(pem: &str) -> Result<[u8; 32], EnforcerError> {
    let der = decode_pem(pem, "PUBLIC KEY")?;
    if der.len() != ED25519_SPKI_PREFIX.len() + 32 || !der.starts_with(ED25519_SPKI_PREFIX) {
        return Err(EnforcerError::Crypto("Invalid Ed25519 SPKI PEM.".into()));
    }
    let mut out = [0u8; 32];
    out.copy_from_slice(&der[ED25519_SPKI_PREFIX.len()..]);
    Ok(out)
}

pub fn encode_ed25519_spki_pem(raw: &[u8; 32]) -> String {
    let mut der = Vec::with_capacity(ED25519_SPKI_PREFIX.len() + 32);
    der.extend_from_slice(ED25519_SPKI_PREFIX);
    der.extend_from_slice(raw);
    encode_pem("PUBLIC KEY", &der)
}

pub fn parse_ed25519_pkcs8_pem(pem: &str) -> Result<[u8; 32], EnforcerError> {
    let der = decode_pem(pem, "PRIVATE KEY")?;
    if der.len() != ED25519_PKCS8_PREFIX.len() + 32 || !der.starts_with(ED25519_PKCS8_PREFIX) {
        return Err(EnforcerError::Crypto("Invalid Ed25519 PKCS#8 PEM.".into()));
    }
    let mut out = [0u8; 32];
    out.copy_from_slice(&der[ED25519_PKCS8_PREFIX.len()..]);
    Ok(out)
}

pub fn encode_ed25519_pkcs8_pem(raw: &[u8; 32]) -> String {
    let mut der = Zeroizing::new(Vec::with_capacity(ED25519_PKCS8_PREFIX.len() + 32));
    der.extend_from_slice(ED25519_PKCS8_PREFIX);
    der.extend_from_slice(raw);
    encode_pem("PRIVATE KEY", &der)
}

// ============================================================================
// X25519
// ============================================================================
pub fn parse_x25519_spki_pem(pem: &str) -> Result<[u8; 32], EnforcerError> {
    let der = decode_pem(pem, "PUBLIC KEY")?;
    if der.len() != X25519_SPKI_PREFIX.len() + 32 || !der.starts_with(X25519_SPKI_PREFIX) {
        return Err(EnforcerError::Crypto("Invalid X25519 SPKI PEM.".into()));
    }
    let mut out = [0u8; 32];
    out.copy_from_slice(&der[X25519_SPKI_PREFIX.len()..]);
    Ok(out)
}

pub fn encode_x25519_spki_pem(raw: &[u8; 32]) -> String {
    let mut der = Vec::with_capacity(X25519_SPKI_PREFIX.len() + 32);
    der.extend_from_slice(X25519_SPKI_PREFIX);
    der.extend_from_slice(raw);
    encode_pem("PUBLIC KEY", &der)
}

pub fn parse_x25519_pkcs8_pem(pem: &str) -> Result<[u8; 32], EnforcerError> {
    let der = decode_pem(pem, "PRIVATE KEY")?;
    if der.len() != X25519_PKCS8_PREFIX.len() + 32 || !der.starts_with(X25519_PKCS8_PREFIX) {
        return Err(EnforcerError::Crypto("Invalid X25519 PKCS#8 PEM.".into()));
    }
    let mut out = [0u8; 32];
    out.copy_from_slice(&der[X25519_PKCS8_PREFIX.len()..]);
    Ok(out)
}

pub fn encode_x25519_pkcs8_pem(raw: &[u8; 32]) -> String {
    let mut der = Zeroizing::new(Vec::with_capacity(X25519_PKCS8_PREFIX.len() + 32));
    der.extend_from_slice(X25519_PKCS8_PREFIX);
    der.extend_from_slice(raw);
    encode_pem("PRIVATE KEY", &der)
}

// ============================================================================
// ML-DSA-65 (FIPS 204)
// ============================================================================
pub fn parse_ml_dsa_65_spki_pem(pem: &str) -> Result<[u8; 1952], EnforcerError> {
    let der = decode_pem(pem, "PUBLIC KEY")?;
    if der.len() != ML_DSA_65_SPKI_PREFIX.len() + 1952 || !der.starts_with(ML_DSA_65_SPKI_PREFIX) {
        return Err(EnforcerError::Crypto("Invalid ML-DSA-65 SPKI PEM.".into()));
    }
    let mut out = [0u8; 1952];
    out.copy_from_slice(&der[ML_DSA_65_SPKI_PREFIX.len()..]);
    Ok(out)
}

pub fn encode_ml_dsa_65_spki_pem(raw: &[u8; 1952]) -> String {
    let mut der = Vec::with_capacity(ML_DSA_65_SPKI_PREFIX.len() + 1952);
    der.extend_from_slice(ML_DSA_65_SPKI_PREFIX);
    der.extend_from_slice(raw);
    encode_pem("PUBLIC KEY", &der)
}

/// Extract either the 4032-byte expanded ML-DSA-65 private key or 32-byte seed from PKCS#8 PEM.
pub enum MlDsa65PrivateMaterial {
    Expanded(Box<[u8; 4032]>),
    Seed([u8; 32]),
}

pub fn parse_ml_dsa_65_pkcs8_pem(pem: &str) -> Result<MlDsa65PrivateMaterial, EnforcerError> {
    let der = decode_pem(pem, "PRIVATE KEY")?;
    let (seq_tag, seq_body, rest) = read_der_tlv(&der)?;
    if seq_tag != 0x30 || !rest.is_empty() {
        return Err(EnforcerError::Crypto("Invalid ML-DSA-65 PKCS#8 outer SEQUENCE.".into()));
    }
    let (ver_tag, ver_val, after_ver) = read_der_tlv(seq_body)?;
    if ver_tag != 0x02 || ver_val != [0x00] {
        return Err(EnforcerError::Crypto("Unsupported ML-DSA-65 PKCS#8 version.".into()));
    }
    if !after_ver.starts_with(ML_DSA_65_ALGID) {
        return Err(EnforcerError::Crypto("PKCS#8 key OID is not ML-DSA-65.".into()));
    }
    let after_alg = &after_ver[ML_DSA_65_ALGID.len()..];
    let (oct_tag, inner, trailing) = read_der_tlv(after_alg)?;
    if oct_tag != 0x04 {
        return Err(EnforcerError::Crypto("Missing ML-DSA-65 privateKey OCTET STRING.".into()));
    }
    if !trailing.is_empty() {
        let (attr_tag, _, rest_attr) = read_der_tlv(trailing)?;
        if (attr_tag != 0xa0 && attr_tag != 0x81) || !rest_attr.is_empty() {
            return Err(EnforcerError::Crypto("Unexpected trailing bytes in ML-DSA-65 PKCS#8.".into()));
        }
    }

    // Case 1: raw 4032 bytes directly inside privateKey OCTET STRING
    if inner.len() == 4032 {
        let mut out = Box::new([0u8; 4032]);
        out.copy_from_slice(inner);
        return Ok(MlDsa65PrivateMaterial::Expanded(out));
    }

    // Case 2: ASN.1 CHOICE inside privateKey OCTET STRING
    let (choice_tag, choice_val, choice_rest) = read_der_tlv(inner)?;
    if !choice_rest.is_empty() {
        return Err(EnforcerError::Crypto("Trailing bytes in ML-DSA-65 privateKey.".into()));
    }
    match choice_tag {
        // [0] IMPLICIT OCTET STRING (32-byte seed)
        0x80 if choice_val.len() == 32 => {
            let mut seed = [0u8; 32];
            seed.copy_from_slice(choice_val);
            Ok(MlDsa65PrivateMaterial::Seed(seed))
        }
        // OCTET STRING (4032-byte expandedKey)
        0x04 if choice_val.len() == 4032 => {
            let mut out = Box::new([0u8; 4032]);
            out.copy_from_slice(choice_val);
            Ok(MlDsa65PrivateMaterial::Expanded(out))
        }
        // SEQUENCE { seed OCTET STRING (32), expandedKey OCTET STRING (4032) } (OpenSSL 3.5.4 default!)
        0x30 => {
            let (t1, v1, r1) = read_der_tlv(choice_val)?;
            let (t2, v2, r2) = read_der_tlv(r1)?;
            if t1 == 0x04 && v1.len() == 32 && t2 == 0x04 && v2.len() == 4032 && r2.is_empty() {
                let mut out = Box::new([0u8; 4032]);
                out.copy_from_slice(v2);
                Ok(MlDsa65PrivateMaterial::Expanded(out))
            } else {
                Err(EnforcerError::Crypto("Malformed ML-DSA-65 PKCS#8 both-sequence.".into()))
            }
        }
        _ => Err(EnforcerError::Crypto("Unsupported ML-DSA-65 PKCS#8 inner format.".into())),
    }
}

/// Encode ML-DSA-65 seed + expanded private key in OpenSSL 3.5.4 native PKCS#8 PEM format.
pub fn encode_ml_dsa_65_pkcs8_pem(seed: &[u8; 32], expanded: &[u8; 4032]) -> String {
    let mut both_inner = Zeroizing::new(Vec::with_capacity(34 + 4036));
    push_der_tlv(&mut both_inner, 0x04, seed);
    push_der_tlv(&mut both_inner, 0x04, expanded);
    let mut both_seq = Zeroizing::new(Vec::with_capacity(both_inner.len() + 4));
    push_der_tlv(&mut both_seq, 0x30, &both_inner);

    let mut pkcs8_body =
        Zeroizing::new(Vec::with_capacity(3 + ML_DSA_65_ALGID.len() + both_seq.len() + 4));
    pkcs8_body.extend_from_slice(&[0x02, 0x01, 0x00]);
    pkcs8_body.extend_from_slice(ML_DSA_65_ALGID);
    push_der_tlv(&mut pkcs8_body, 0x04, &both_seq);

    let mut der = Zeroizing::new(Vec::with_capacity(pkcs8_body.len() + 4));
    push_der_tlv(&mut der, 0x30, &pkcs8_body);
    encode_pem("PRIVATE KEY", &der)
}

// ============================================================================
// SLH-DSA-SHA2-128s (FIPS 205)
// ============================================================================
pub fn parse_slh_dsa_128s_spki_pem(pem: &str) -> Result<[u8; 32], EnforcerError> {
    let der = decode_pem(pem, "PUBLIC KEY")?;
    if der.len() != SLH_DSA_128S_SPKI_PREFIX.len() + 32
        || !der.starts_with(SLH_DSA_128S_SPKI_PREFIX)
    {
        return Err(EnforcerError::Crypto(
            "Invalid SLH-DSA-SHA2-128s SPKI PEM.".into(),
        ));
    }
    let mut out = [0u8; 32];
    out.copy_from_slice(&der[SLH_DSA_128S_SPKI_PREFIX.len()..]);
    Ok(out)
}

pub fn encode_slh_dsa_128s_spki_pem(raw: &[u8; 32]) -> String {
    let mut der = Vec::with_capacity(SLH_DSA_128S_SPKI_PREFIX.len() + 32);
    der.extend_from_slice(SLH_DSA_128S_SPKI_PREFIX);
    der.extend_from_slice(raw);
    encode_pem("PUBLIC KEY", &der)
}

pub fn parse_slh_dsa_128s_pkcs8_pem(pem: &str) -> Result<[u8; 64], EnforcerError> {
    let der = decode_pem(pem, "PRIVATE KEY")?;
    if der.len() == SLH_DSA_128S_PKCS8_PREFIX.len() + 64
        && der.starts_with(SLH_DSA_128S_PKCS8_PREFIX)
    {
        let mut out = [0u8; 64];
        out.copy_from_slice(&der[SLH_DSA_128S_PKCS8_PREFIX.len()..]);
        return Ok(out);
    }
    Err(EnforcerError::Crypto(
        "Invalid SLH-DSA-SHA2-128s PKCS#8 PEM.".into(),
    ))
}

pub fn encode_slh_dsa_128s_pkcs8_pem(raw: &[u8; 64]) -> String {
    let mut der = Zeroizing::new(Vec::with_capacity(SLH_DSA_128S_PKCS8_PREFIX.len() + 64));
    der.extend_from_slice(SLH_DSA_128S_PKCS8_PREFIX);
    der.extend_from_slice(raw);
    encode_pem("PRIVATE KEY", &der)
}

// ============================================================================
// ML-KEM-768 (FIPS 203)
// ============================================================================
pub fn parse_ml_kem_768_spki_pem(pem: &str) -> Result<[u8; 1184], EnforcerError> {
    let der = decode_pem(pem, "PUBLIC KEY")?;
    if der.len() != ML_KEM_768_SPKI_PREFIX.len() + 1184 || !der.starts_with(ML_KEM_768_SPKI_PREFIX)
    {
        return Err(EnforcerError::Crypto(
            "Invalid ML-KEM-768 SPKI PEM (key-type mismatch or malformed DER).".into(),
        ));
    }
    let mut out = [0u8; 1184];
    out.copy_from_slice(&der[ML_KEM_768_SPKI_PREFIX.len()..]);
    Ok(out)
}

pub fn encode_ml_kem_768_spki_pem(raw: &[u8; 1184]) -> String {
    let mut der = Vec::with_capacity(ML_KEM_768_SPKI_PREFIX.len() + 1184);
    der.extend_from_slice(ML_KEM_768_SPKI_PREFIX);
    der.extend_from_slice(raw);
    encode_pem("PUBLIC KEY", &der)
}

pub enum MlKem768PrivateMaterial {
    Expanded(Box<[u8; 2400]>),
    Seed([u8; 64]),
}

pub fn parse_ml_kem_768_pkcs8_pem(pem: &str) -> Result<MlKem768PrivateMaterial, EnforcerError> {
    let der = decode_pem(pem, "PRIVATE KEY")?;
    let (seq_tag, seq_body, rest) = read_der_tlv(&der)?;
    if seq_tag != 0x30 || !rest.is_empty() {
        return Err(EnforcerError::Crypto("Invalid ML-KEM-768 PKCS#8 outer SEQUENCE.".into()));
    }
    let (ver_tag, ver_val, after_ver) = read_der_tlv(seq_body)?;
    if ver_tag != 0x02 || ver_val != [0x00] {
        return Err(EnforcerError::Crypto("Unsupported ML-KEM-768 PKCS#8 version.".into()));
    }
    if !after_ver.starts_with(ML_KEM_768_ALGID) {
        return Err(EnforcerError::Crypto("PKCS#8 key OID is not ML-KEM-768.".into()));
    }
    let after_alg = &after_ver[ML_KEM_768_ALGID.len()..];
    let (oct_tag, inner, trailing) = read_der_tlv(after_alg)?;
    if oct_tag != 0x04 {
        return Err(EnforcerError::Crypto("Missing ML-KEM-768 privateKey OCTET STRING.".into()));
    }
    if !trailing.is_empty() {
        let (attr_tag, _, rest_attr) = read_der_tlv(trailing)?;
        if (attr_tag != 0xa0 && attr_tag != 0x81) || !rest_attr.is_empty() {
            return Err(EnforcerError::Crypto("Unexpected trailing bytes in ML-KEM-768 PKCS#8.".into()));
        }
    }

    if inner.len() == 2400 {
        let mut out = Box::new([0u8; 2400]);
        out.copy_from_slice(inner);
        return Ok(MlKem768PrivateMaterial::Expanded(out));
    }

    let (choice_tag, choice_val, choice_rest) = read_der_tlv(inner)?;
    if !choice_rest.is_empty() {
        return Err(EnforcerError::Crypto("Trailing bytes in ML-KEM-768 privateKey.".into()));
    }
    match choice_tag {
        // [0] IMPLICIT OCTET STRING (64-byte seed d||z)
        0x80 if choice_val.len() == 64 => {
            let mut seed = [0u8; 64];
            seed.copy_from_slice(choice_val);
            Ok(MlKem768PrivateMaterial::Seed(seed))
        }
        // OCTET STRING (2400-byte dk)
        0x04 if choice_val.len() == 2400 => {
            let mut out = Box::new([0u8; 2400]);
            out.copy_from_slice(choice_val);
            Ok(MlKem768PrivateMaterial::Expanded(out))
        }
        // SEQUENCE { seed OCTET STRING (64), dk OCTET STRING (2400) } (OpenSSL 3.5.4 default!)
        0x30 => {
            let (t1, v1, r1) = read_der_tlv(choice_val)?;
            let (t2, v2, r2) = read_der_tlv(r1)?;
            if t1 == 0x04 && v1.len() == 64 && t2 == 0x04 && v2.len() == 2400 && r2.is_empty() {
                let mut out = Box::new([0u8; 2400]);
                out.copy_from_slice(v2);
                Ok(MlKem768PrivateMaterial::Expanded(out))
            } else {
                Err(EnforcerError::Crypto("Malformed ML-KEM-768 PKCS#8 both-sequence.".into()))
            }
        }
        _ => Err(EnforcerError::Crypto("Unsupported ML-KEM-768 PKCS#8 inner format.".into())),
    }
}

/// Encode ML-KEM-768 seed (d||z) + expanded dk in OpenSSL 3.5.4 native PKCS#8 PEM format.
pub fn encode_ml_kem_768_pkcs8_pem(seed: &[u8; 64], dk: &[u8; 2400]) -> String {
    let mut both_inner = Zeroizing::new(Vec::with_capacity(66 + 2404));
    push_der_tlv(&mut both_inner, 0x04, seed);
    push_der_tlv(&mut both_inner, 0x04, dk);
    let mut both_seq = Zeroizing::new(Vec::with_capacity(both_inner.len() + 4));
    push_der_tlv(&mut both_seq, 0x30, &both_inner);

    let mut pkcs8_body =
        Zeroizing::new(Vec::with_capacity(3 + ML_KEM_768_ALGID.len() + both_seq.len() + 4));
    pkcs8_body.extend_from_slice(&[0x02, 0x01, 0x00]);
    pkcs8_body.extend_from_slice(ML_KEM_768_ALGID);
    push_der_tlv(&mut pkcs8_body, 0x04, &both_seq);

    let mut der = Zeroizing::new(Vec::with_capacity(pkcs8_body.len() + 4));
    push_der_tlv(&mut der, 0x30, &pkcs8_body);
    encode_pem("PRIVATE KEY", &der)
}
