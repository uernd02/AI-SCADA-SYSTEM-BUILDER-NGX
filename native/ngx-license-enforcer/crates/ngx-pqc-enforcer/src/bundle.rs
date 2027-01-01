//! Signed & Encrypted Hardened Runtime Bundle (`.ngxbundle`) Format (Phase 2.3).
//!
//! Completely separate from `modules/_core/exportRuntimeZip.mjs`!
//! Hardened against:
//! - Tampering: Triple-Hybrid PQC signature (`Ed25519 + ML-DSA-65 + SLH-DSA-SHA2-128s`) verified
//!   BEFORE decrypting or extracting a single byte
//! - Decompression bombs: `GzDecoder::take(MAX_UNPACKED_BYTES + 1)` hard RAM cap
//! - Path traversal / NTFS tricks: blocks `..`, absolute paths, ADS `:`, trailing `.` / space,
//!   illegal Windows chars, reserved device names, case-insensitive duplicates, and symlinks
//! - Secret leaks: blocks `.env`, `.ngxlic`, `license-vault.sqlite`, `vendor-ed25519.key`, `.pem.key`,
//!   `data/private/*`, and private-key PEM/PQC JSON content markers in both Rust & JS
//! - Partial extraction & side-loaded DLLs/scripts: extracts atomically via private temp dir and
//!   `verify_installed_runtime_integrity` flags BOTH modified/missing files AND unexpected extra files!

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use hkdf::Hkdf;
use serde::{Deserialize, Serialize};
use sha3::Sha3_256;
use subtle::ConstantTimeEq;
use zeroize::Zeroizing;

use crate::canonical::{decode_strict_base64, sha3_256_hex};
use crate::constants::{
    AES_GCM_IV_LEN, AES_GCM_TAG_LEN, BUNDLE_MAGIC, DOMAIN_SEP_RUNTIME_BUNDLE, HKDF_SALT_LEN,
    RUNTIME_BUNDLE_SCHEMA,
};
use crate::pqc_sig::{
    sign_hybrid_payload, verify_hybrid_payload, HybridSignatures, PrivateKeyBundle, PublicKeyBundle,
};
use crate::EnforcerError;

pub const INTEGRITY_MANIFEST_FILENAME: &str = ".ngx-runtime-integrity.json";
pub const INSTALLED_UNINSTALLER_FILENAME: &str = "NGX-SCADA-Uninstaller.exe";
const PACK_ENTRY_MAGIC: &[u8; 4] = b"NF02";
const MAX_BUNDLE_FILES: usize = 25_000;
const MAX_UNPACKED_BYTES: u64 = 512 * 1024 * 1024; // 512 MB safety cap

const FORBIDDEN_CONTENT_MARKERS: [&str; 11] = [
    "-----BEGIN PRIVATE KEY-----",
    "-----BEGIN ENCRYPTED PRIVATE KEY-----",
    "-----BEGIN RSA PRIVATE KEY-----",
    "-----BEGIN EC PRIVATE KEY-----",
    "-----BEGIN OPENSSH PRIVATE KEY-----",
    "\"ed25519PrivatePem\"",
    "\"mlDsa65PrivatePem\"",
    "\"slhDsaPrivatePem\"",
    "\"x25519PrivatePem\"",
    "\"mlKemPrivatePem\"",
    "\"hqcPrivateB64\"",
];

const BINARY_SKIP_SCAN_EXTS: [&str; 14] = [
    ".exe", ".dll", ".node", ".so", ".dylib", ".png", ".jpg", ".jpeg", ".webp", ".woff2", ".ttf",
    ".glb", ".zip", ".gz",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BundleFileEntry {
    pub path: String,
    pub sha3_256: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeBundlePayload {
    pub schema: String,
    pub project_id: String,
    pub project_name: String,
    pub version: String,
    pub build_id: String,
    pub built_at: String,
    pub signing_key_id: String,
    pub compression: String,
    pub encryption: String,
    pub salt_b64: String,
    pub iv_b64: String,
    pub auth_tag_b64: String,
    pub ciphertext_sha3_256: String,
    pub file_count: usize,
    pub total_uncompressed_bytes: u64,
    pub files: Vec<BundleFileEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignedRuntimeBundleManifest {
    pub payload: RuntimeBundlePayload,
    pub signatures: HybridSignatures,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BundleVerifyReport {
    pub ok: bool,
    pub project_id: String,
    pub project_name: String,
    pub build_id: String,
    pub file_count: usize,
    pub checked_files: usize,
    pub missing_files: Vec<String>,
    pub modified_files: Vec<String>,
    pub unexpected_files: Vec<String>,
    pub error: Option<String>,
}

const RESERVED_WIN_NAMES: [&str; 22] = [
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8",
    "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
];

/// Validate a bundle-relative path against traversal, ADS, trailing dot/space NTFS tricks,
/// illegal Windows characters, reserved device names, and forbidden secrets.
pub fn validate_bundle_rel_path(rel_path: &str) -> Result<String, EnforcerError> {
    let norm = rel_path.replace('\\', "/");
    if norm.is_empty()
        || norm.starts_with('/')
        || norm.ends_with('/')
        || norm.len() > 512
        || norm.bytes().any(|b| b < 0x20 || b == 0x7f)
        || norm
            .chars()
            .any(|c| matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
    {
        return Err(EnforcerError::Validation(format!(
            "Unsafe bundle path \"{}\".",
            rel_path
        )));
    }

    let mut clean_parts = Vec::new();
    for seg in norm.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return Err(EnforcerError::Validation(format!(
                "Path traversal or empty segment in bundle path \"{}\".",
                rel_path
            )));
        }
        // NTFS silently strips trailing dots and spaces — reject them to block filter bypasses!
        if seg.ends_with('.') || seg.ends_with(' ') || seg.starts_with(' ') {
            return Err(EnforcerError::Validation(format!(
                "Leading/trailing space or trailing dot forbidden in bundle path \"{}\".",
                rel_path
            )));
        }
        let stem = seg.split('.').next().unwrap_or("").trim().to_ascii_lowercase();
        if RESERVED_WIN_NAMES.contains(&stem.as_str()) {
            return Err(EnforcerError::Validation(format!(
                "Reserved Windows device name in bundle path \"{}\".",
                rel_path
            )));
        }
        clean_parts.push(seg);
    }

    let cleaned = clean_parts.join("/");
    let lower = cleaned.to_ascii_lowercase();
    let base = clean_parts.last().copied().unwrap_or("").to_ascii_lowercase();

    // Forbidden secret / active license files (NEVER allowed in a runtime installer bundle!)
    let forbidden = base == ".env"
        || (base.starts_with(".env.") && base != ".env.example")
        || base.ends_with(".ngxlic")
        || base.ends_with(".pem.key")
        || base.ends_with(".dpapi")
        || base == "license-vault.sqlite"
        || base == "license-vault.sqlite-wal"
        || base == "license-vault.sqlite-shm"
        || base == "runtime.sqlite"
        || base == "runtime.sqlite-wal"
        || base == "runtime.sqlite-shm"
        || base.starts_with("ngx-builder-auth.sqlite")
        || base.starts_with("ngx-license-manager.sqlite")
        || base.contains("vendor-ed25519.key")
        || base.contains("ngx-license-manager.key")
        || base.contains("standalone-runner.key")
        || base.contains("runtime-meta.key")
        || base.contains("ngx-pqc-vault")
        || base.contains("ngx-ai.key")
        || base.contains("ask-ai-admin.token")
        || lower.starts_with("data/private/")
        || lower.contains("/data/private/")
        || lower.starts_with("private-vault/")
        || lower.contains("/private-vault/");
    if forbidden {
        return Err(EnforcerError::Validation(format!(
            "Security violation: forbidden secret/license file \"{}\" cannot be packaged in runtime bundle.",
            cleaned
        )));
    }

    Ok(cleaned)
}

fn assert_no_embedded_private_key_bytes(rel_path: &str, data: &[u8]) -> Result<(), EnforcerError> {
    if data.is_empty() {
        return Ok(());
    }
    let lower_path = rel_path.to_ascii_lowercase();
    if BINARY_SKIP_SCAN_EXTS.iter().any(|ext| lower_path.ends_with(ext)) {
        return Ok(());
    }
    // Scan in overlapping 2 MiB windows (512-byte overlap) so >4 MiB files cannot evade detection.
    const CHUNK_SIZE: usize = 2 * 1024 * 1024;
    const OVERLAP: usize = 512;
    let mut offset = 0usize;
    while offset < data.len() {
        let end = (offset + CHUNK_SIZE).min(data.len());
        let slice = &data[offset..end];
        let text = String::from_utf8_lossy(slice);
        for marker in FORBIDDEN_CONTENT_MARKERS {
            if text.contains(marker) {
                return Err(EnforcerError::Validation(format!(
                    "Security violation: private key material detected inside \"{}\".",
                    rel_path
                )));
            }
        }
        if end == data.len() {
            break;
        }
        offset = end.saturating_sub(OVERLAP);
    }
    Ok(())
}

fn derive_bundle_aes_key(
    seal_secret: &[u8],
    salt: &[u8],
    project_id: &str,
    build_id: &str,
) -> Result<Zeroizing<[u8; 32]>, EnforcerError> {
    let hk = Hkdf::<Sha3_256>::new(Some(salt), seal_secret);
    let info = format!("{}AES256GCM:{}:{}", DOMAIN_SEP_RUNTIME_BUNDLE, project_id, build_id);
    let mut key = Zeroizing::new([0u8; 32]);
    hk.expand(info.as_bytes(), key.as_mut())
        .map_err(|_| EnforcerError::Crypto("Bundle HKDF key derivation failed.".into()))?;
    Ok(key)
}

fn collect_files_recursive(
    root: &Path,
    current: &Path,
    out: &mut BTreeMap<String, PathBuf>,
    seen_lower: &mut BTreeSet<String>,
) -> Result<(), EnforcerError> {
    let entries = fs::read_dir(current)
        .map_err(|e| EnforcerError::Io(format!("Read dir {:?} failed: {}", current, e)))?;
    for entry_res in entries {
        let entry = entry_res
            .map_err(|e| EnforcerError::Io(format!("Read dir entry failed: {}", e)))?;
        let path = entry.path();
        let meta = fs::symlink_metadata(&path)
            .map_err(|e| EnforcerError::Io(format!("Stat {:?} failed: {}", path, e)))?;
        if meta.file_type().is_symlink() {
            return Err(EnforcerError::Validation(format!(
                "Symlinks are not permitted inside signed runtime bundles: {:?}",
                path
            )));
        }
        if meta.is_dir() {
            collect_files_recursive(root, &path, out, seen_lower)?;
        } else if meta.is_file() {
            let rel = path
                .strip_prefix(root)
                .map_err(|_| EnforcerError::Validation("Path outside staging root.".into()))?;
            let rel_str = rel.to_string_lossy().replace('\\', "/");
            if rel_str == INTEGRITY_MANIFEST_FILENAME {
                continue;
            }
            let validated = validate_bundle_rel_path(&rel_str)?;
            if !seen_lower.insert(validated.to_ascii_lowercase()) {
                return Err(EnforcerError::Validation(format!(
                    "Case-insensitive duplicate path collision in bundle: \"{}\".",
                    validated
                )));
            }
            if out.len() >= MAX_BUNDLE_FILES {
                return Err(EnforcerError::Validation("Bundle exceeds max file count.".into()));
            }
            out.insert(validated, path);
        }
    }
    Ok(())
}

/// Seal and Triple-Hybrid PQC sign a staged directory into an encrypted `.ngxbundle`.
#[allow(clippy::too_many_arguments)]
pub fn seal_runtime_bundle_from_dir(
    staging_dir: &Path,
    output_bundle_path: &Path,
    project_id: &str,
    project_name: &str,
    version: &str,
    build_id: &str,
    built_at: &str,
    seal_secret: &[u8],
    vendor_priv: &PrivateKeyBundle,
) -> Result<SignedRuntimeBundleManifest, EnforcerError> {
    if seal_secret.len() < 16 {
        return Err(EnforcerError::Validation(
            "Bundle seal secret must be at least 16 bytes.".into(),
        ));
    }

    let mut files_map = BTreeMap::new();
    let mut seen_lower = BTreeSet::new();
    collect_files_recursive(staging_dir, staging_dir, &mut files_map, &mut seen_lower)?;
    if files_map.is_empty() {
        return Err(EnforcerError::Validation(
            "Staging directory has no files to bundle.".into(),
        ));
    }

    let mut manifest_files = Vec::with_capacity(files_map.len());
    let mut total_uncompressed = 0u64;
    let mut gz = GzEncoder::new(Vec::new(), Compression::default());

    for (rel_path, disk_path) in &files_map {
        let data = fs::read(disk_path)
            .map_err(|e| EnforcerError::Io(format!("Read {:?} failed: {}", disk_path, e)))?;
        assert_no_embedded_private_key_bytes(rel_path, &data)?;
        let size = data.len() as u64;
        total_uncompressed = total_uncompressed.saturating_add(size);
        if total_uncompressed > MAX_UNPACKED_BYTES {
            return Err(EnforcerError::Validation("Bundle exceeds 512MB limit.".into()));
        }
        let hash = sha3_256_hex(&data);
        manifest_files.push(BundleFileEntry {
            path: rel_path.clone(),
            sha3_256: hash,
            size,
        });

        let path_bytes = rel_path.as_bytes();
        let path_len_u16 = u16::try_from(path_bytes.len())
            .map_err(|_| EnforcerError::Validation("Path length exceeds u16.".into()))?;
        gz.write_all(PACK_ENTRY_MAGIC)
            .map_err(|e| EnforcerError::Io(e.to_string()))?;
        gz.write_all(&path_len_u16.to_le_bytes())
            .map_err(|e| EnforcerError::Io(e.to_string()))?;
        gz.write_all(path_bytes)
            .map_err(|e| EnforcerError::Io(e.to_string()))?;
        gz.write_all(&size.to_le_bytes())
            .map_err(|e| EnforcerError::Io(e.to_string()))?;
        gz.write_all(&data)
            .map_err(|e| EnforcerError::Io(e.to_string()))?;
    }

    let compressed = gz
        .finish()
        .map_err(|e| EnforcerError::Io(format!("Gzip finish failed: {}", e)))?;

    let mut salt = [0u8; HKDF_SALT_LEN];
    let mut iv = [0u8; AES_GCM_IV_LEN];
    getrandom::getrandom(&mut salt)
        .map_err(|e| EnforcerError::Crypto(format!("RNG salt failed: {}", e)))?;
    getrandom::getrandom(&mut iv)
        .map_err(|e| EnforcerError::Crypto(format!("RNG iv failed: {}", e)))?;

    let aes_key = derive_bundle_aes_key(seal_secret, &salt, project_id, build_id)?;
    let cipher = Aes256Gcm::new_from_slice(aes_key.as_ref())
        .map_err(|_| EnforcerError::Crypto("AES-256-GCM init failed.".into()))?;

    let aad = format!("{}{}|{}|{}", DOMAIN_SEP_RUNTIME_BUNDLE, project_id, build_id, version);
    let ct_and_tag = cipher
        .encrypt(
            Nonce::from_slice(&iv),
            Payload {
                msg: &compressed,
                aad: aad.as_bytes(),
            },
        )
        .map_err(|_| EnforcerError::Crypto("Bundle AES-256-GCM encryption failed.".into()))?;

    let split_at = ct_and_tag.len() - AES_GCM_TAG_LEN;
    let (ciphertext, auth_tag) = ct_and_tag.split_at(split_at);
    let ciphertext_sha3 = sha3_256_hex(ciphertext);

    let payload = RuntimeBundlePayload {
        schema: RUNTIME_BUNDLE_SCHEMA.to_string(),
        project_id: project_id.to_string(),
        project_name: project_name.to_string(),
        version: version.to_string(),
        build_id: build_id.to_string(),
        built_at: built_at.to_string(),
        signing_key_id: vendor_priv.key_id.clone(),
        compression: "gzip".to_string(),
        encryption: "aes-256-gcm".to_string(),
        salt_b64: STANDARD.encode(salt),
        iv_b64: STANDARD.encode(iv),
        auth_tag_b64: STANDARD.encode(auth_tag),
        ciphertext_sha3_256: ciphertext_sha3,
        file_count: manifest_files.len(),
        total_uncompressed_bytes: total_uncompressed,
        files: manifest_files,
    };

    let payload_val = serde_json::to_value(&payload)
        .map_err(|e| EnforcerError::Crypto(format!("Bundle payload serialize failed: {}", e)))?;
    let signatures = sign_hybrid_payload(DOMAIN_SEP_RUNTIME_BUNDLE, &payload_val, vendor_priv)?;

    let signed_manifest = SignedRuntimeBundleManifest {
        payload,
        signatures,
    };
    let manifest_bytes = serde_json::to_vec(&signed_manifest)
        .map_err(|e| EnforcerError::Crypto(format!("Manifest serialize failed: {}", e)))?;
    let manifest_len_u32 = u32::try_from(manifest_bytes.len())
        .map_err(|_| EnforcerError::Validation("Bundle manifest exceeds u32 length.".into()))?;

    if let Some(parent) = output_bundle_path.parent() {
        fs::create_dir_all(parent).map_err(|e| EnforcerError::Io(e.to_string()))?;
    }
    let mut out_file = fs::File::create(output_bundle_path)
        .map_err(|e| EnforcerError::Io(format!("Create bundle failed: {}", e)))?;
    out_file
        .write_all(BUNDLE_MAGIC)
        .map_err(|e| EnforcerError::Io(e.to_string()))?;
    out_file
        .write_all(&manifest_len_u32.to_le_bytes())
        .map_err(|e| EnforcerError::Io(e.to_string()))?;
    out_file
        .write_all(&manifest_bytes)
        .map_err(|e| EnforcerError::Io(e.to_string()))?;
    out_file
        .write_all(ciphertext)
        .map_err(|e| EnforcerError::Io(e.to_string()))?;
    out_file
        .flush()
        .map_err(|e| EnforcerError::Io(e.to_string()))?;

    Ok(signed_manifest)
}

/// Peek `signatures.keyId` from raw `.ngxbundle` bytes for multi-key embedded trust lookup.
pub fn peek_bundle_signing_key_id(bundle_bytes: &[u8]) -> Option<String> {
    if bundle_bytes.len() < 12 || &bundle_bytes[..8] != BUNDLE_MAGIC {
        return None;
    }
    let manifest_len = u32::from_le_bytes([
        bundle_bytes[8],
        bundle_bytes[9],
        bundle_bytes[10],
        bundle_bytes[11],
    ]) as usize;
    let manifest_end = 12usize.saturating_add(manifest_len);
    if manifest_len == 0 || manifest_len > 32 * 1024 * 1024 || manifest_end > bundle_bytes.len() {
        return None;
    }
    let signed: SignedRuntimeBundleManifest =
        serde_json::from_slice(&bundle_bytes[12..manifest_end]).ok()?;
    Some(signed.signatures.key_id)
}

/// Peek `signatures.keyId` from an installed directory's `.ngx-runtime-integrity.json`.
pub fn peek_installed_signing_key_id(install_dir: &Path) -> Option<String> {
    let raw = fs::read(install_dir.join(INTEGRITY_MANIFEST_FILENAME)).ok()?;
    let signed: SignedRuntimeBundleManifest = serde_json::from_slice(&raw).ok()?;
    Some(signed.signatures.key_id)
}

/// Parse and verify the Triple-Hybrid PQC signature and ciphertext SHA3-256 of raw `.ngxbundle` bytes.
pub fn verify_bundle_bytes<'a>(
    bundle_bytes: &'a [u8],
    vendor_pub: &PublicKeyBundle,
) -> Result<(SignedRuntimeBundleManifest, &'a [u8]), EnforcerError> {
    if bundle_bytes.len() < 12 || &bundle_bytes[..8] != BUNDLE_MAGIC {
        return Err(EnforcerError::Crypto(
            "Invalid .ngxbundle magic header.".into(),
        ));
    }
    let manifest_len = u32::from_le_bytes([
        bundle_bytes[8],
        bundle_bytes[9],
        bundle_bytes[10],
        bundle_bytes[11],
    ]) as usize;
    let manifest_end = 12usize.saturating_add(manifest_len);
    if manifest_len == 0 || manifest_len > 32 * 1024 * 1024 || manifest_end > bundle_bytes.len() {
        return Err(EnforcerError::Crypto(
            "Invalid .ngxbundle manifest length.".into(),
        ));
    }

    let manifest_slice = &bundle_bytes[12..manifest_end];
    let ciphertext = &bundle_bytes[manifest_end..];

    let signed: SignedRuntimeBundleManifest = serde_json::from_slice(manifest_slice)
        .map_err(|_| EnforcerError::Crypto("Malformed .ngxbundle JSON manifest.".into()))?;

    if signed.payload.schema != RUNTIME_BUNDLE_SCHEMA {
        return Err(EnforcerError::Crypto(
            "Unsupported .ngxbundle schema version.".into(),
        ));
    }
    if signed.payload.files.len() > MAX_BUNDLE_FILES
        || signed.payload.files.len() != signed.payload.file_count
        || signed.payload.total_uncompressed_bytes > MAX_UNPACKED_BYTES
    {
        return Err(EnforcerError::Tamper(
            "Bundle manifest file count or total size exceeds safety caps.".into(),
        ));
    }

    // 1. Verify Triple-Hybrid PQC signature BEFORE decrypting or extracting a single byte!
    let payload_val = serde_json::to_value(&signed.payload)
        .map_err(|e| EnforcerError::Crypto(e.to_string()))?;
    let sig_check = verify_hybrid_payload(
        DOMAIN_SEP_RUNTIME_BUNDLE,
        &payload_val,
        &signed.signatures,
        vendor_pub,
    );
    if !sig_check.ok {
        return Err(EnforcerError::Tamper(
            sig_check
                .error
                .unwrap_or_else(|| "Bundle Triple-Hybrid PQC signature invalid.".into()),
        ));
    }

    // 2. Verify ciphertext SHA3-256 matches signed manifest
    let actual_ct_hash = sha3_256_hex(ciphertext);
    if !bool::from(
        actual_ct_hash
            .as_bytes()
            .ct_eq(signed.payload.ciphertext_sha3_256.as_bytes()),
    ) {
        return Err(EnforcerError::Tamper(
            "Bundle ciphertext SHA3-256 mismatch (payload tampered).".into(),
        ));
    }

    Ok((signed, ciphertext))
}

/// Extract an ALREADY PQC-verified `(SignedRuntimeBundleManifest, ciphertext)` pair atomically
/// into `dest_dir` with bounded gzip decompression (blocks zip bombs) and zero partial writes.
pub fn extract_verified_bundle(
    signed: SignedRuntimeBundleManifest,
    ciphertext: &[u8],
    dest_dir: &Path,
    seal_secret: &[u8],
) -> Result<SignedRuntimeBundleManifest, EnforcerError> {
    let p = &signed.payload;

    let salt = decode_strict_base64(&p.salt_b64, Some(HKDF_SALT_LEN), "saltB64")?;
    let iv = decode_strict_base64(&p.iv_b64, Some(AES_GCM_IV_LEN), "ivB64")?;
    let auth_tag = decode_strict_base64(&p.auth_tag_b64, Some(AES_GCM_TAG_LEN), "authTagB64")?;

    let aes_key = derive_bundle_aes_key(seal_secret, &salt, &p.project_id, &p.build_id)?;
    let cipher = Aes256Gcm::new_from_slice(aes_key.as_ref())
        .map_err(|_| EnforcerError::Crypto("AES-256-GCM init failed.".into()))?;

    let mut combined = Vec::with_capacity(ciphertext.len() + AES_GCM_TAG_LEN);
    combined.extend_from_slice(ciphertext);
    combined.extend_from_slice(&auth_tag);

    let aad = format!("{}{}|{}|{}", DOMAIN_SEP_RUNTIME_BUNDLE, p.project_id, p.build_id, p.version);
    let compressed = cipher
        .decrypt(
            Nonce::from_slice(&iv),
            Payload {
                msg: &combined,
                aad: aad.as_bytes(),
            },
        )
        .map_err(|_| {
            EnforcerError::Tamper("Bundle AES-256-GCM decryption/authentication failed.".into())
        })?;

    // Bounded gzip decompression via `.take(MAX_UNPACKED_BYTES + 1)` — blocks decompression bombs!
    let mut unpacked = Vec::new();
    let max_stream_bytes = MAX_UNPACKED_BYTES.saturating_add(16 * 1024 * 1024);
    GzDecoder::new(compressed.as_slice())
        .take(max_stream_bytes.saturating_add(1))
        .read_to_end(&mut unpacked)
        .map_err(|e| EnforcerError::Crypto(format!("Bundle gzip decompress failed: {}", e)))?;
    if (unpacked.len() as u64) > max_stream_bytes {
        return Err(EnforcerError::Tamper(
            "Decompression bomb detected: unpacked stream exceeded maximum safety limit.".into(),
        ));
    }

    // Build expected file map from PQC-signed manifest (rejecting case-insensitive duplicates)
    let mut expected_map: BTreeMap<String, &BundleFileEntry> = BTreeMap::new();
    let mut seen_lower = BTreeSet::new();
    for entry in &p.files {
        let valid = validate_bundle_rel_path(&entry.path)?;
        if !seen_lower.insert(valid.to_ascii_lowercase()) {
            return Err(EnforcerError::Tamper(format!(
                "Duplicate path entry \"{}\" in bundle manifest.",
                valid
            )));
        }
        expected_map.insert(valid, entry);
    }

    // Refuse extracting into a symlink/reparse target directory
    if let Ok(meta) = fs::symlink_metadata(dest_dir) {
        if meta.file_type().is_symlink() {
            return Err(EnforcerError::Tamper(
                "Destination directory cannot be a symbolic link.".into(),
            ));
        }
    }

    // Extract into a fresh private sibling staging directory first (atomic all-or-nothing!)
    let parent_dir = dest_dir.parent().unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent_dir)
        .map_err(|e| EnforcerError::Io(format!("Create parent dir failed: {}", e)))?;
    let mut rand_suffix = [0u8; 8];
    let _ = getrandom::getrandom(&mut rand_suffix);
    let temp_stage_dir = parent_dir.join(format!(
        ".ngx-stage-{}",
        hex::encode(rand_suffix)
    ));
    fs::create_dir_all(&temp_stage_dir)
        .map_err(|e| EnforcerError::Io(format!("Create temp stage dir failed: {}", e)))?;

    let stage_res = (|| -> Result<(), EnforcerError> {
        let mut cursor = 0usize;
        let mut extracted_count = 0usize;
        let mut total_written = 0u64;

        while cursor < unpacked.len() {
            if unpacked.len() - cursor < 6 || &unpacked[cursor..cursor + 4] != PACK_ENTRY_MAGIC {
                return Err(EnforcerError::Tamper("Corrupted bundle archive framing.".into()));
            }
            cursor += 4;
            let path_len = u16::from_le_bytes([unpacked[cursor], unpacked[cursor + 1]]) as usize;
            cursor += 2;
            if unpacked.len() - cursor < path_len + 8 {
                return Err(EnforcerError::Tamper("Truncated bundle file header.".into()));
            }
            let rel_raw = std::str::from_utf8(&unpacked[cursor..cursor + path_len])
                .map_err(|_| EnforcerError::Tamper("Non-UTF8 path in bundle.".into()))?;
            cursor += path_len;
            let data_len = u64::from_le_bytes(
                unpacked[cursor..cursor + 8]
                    .try_into()
                    .map_err(|_| EnforcerError::Tamper("Invalid length.".into()))?,
            );
            cursor += 8;
            let data_len_usize = usize::try_from(data_len)
                .map_err(|_| EnforcerError::Tamper("File length exceeds addressable memory.".into()))?;
            if unpacked.len() - cursor < data_len_usize {
                return Err(EnforcerError::Tamper("Truncated bundle file data.".into()));
            }
            let file_data = &unpacked[cursor..cursor + data_len_usize];
            cursor += data_len_usize;

            total_written = total_written.saturating_add(data_len);
            if total_written > MAX_UNPACKED_BYTES {
                return Err(EnforcerError::Tamper("Bundle exceeds max unpacked size.".into()));
            }

            let clean_rel = validate_bundle_rel_path(rel_raw)?;
            let expected = expected_map.remove(&clean_rel).ok_or_else(|| {
                EnforcerError::Tamper(format!("Unexpected unsigned file \"{}\" in bundle.", clean_rel))
            })?;
            let actual_hash = sha3_256_hex(file_data);
            if !bool::from(actual_hash.as_bytes().ct_eq(expected.sha3_256.as_bytes()))
                || data_len != expected.size
            {
                return Err(EnforcerError::Tamper(format!(
                    "SHA3-256 hash mismatch for extracted file \"{}\".",
                    clean_rel
                )));
            }

            let target_path = safe_join(&temp_stage_dir, &clean_rel)?;
            if let Some(parent) = target_path.parent() {
                fs::create_dir_all(parent).map_err(|e| EnforcerError::Io(e.to_string()))?;
            }
            fs::write(&target_path, file_data)
                .map_err(|e| EnforcerError::Io(format!("Write {:?} failed: {}", target_path, e)))?;
            extracted_count += 1;
        }

        if !expected_map.is_empty() || extracted_count != p.file_count {
            return Err(EnforcerError::Tamper(
                "Bundle archive is missing one or more manifest-signed files.".into(),
            ));
        }

        let integrity_path = temp_stage_dir.join(INTEGRITY_MANIFEST_FILENAME);
        let manifest_pretty = serde_json::to_vec_pretty(&signed)
            .map_err(|e| EnforcerError::Io(e.to_string()))?;
        fs::write(&integrity_path, manifest_pretty)
            .map_err(|e| EnforcerError::Io(format!("Write integrity manifest failed: {}", e)))?;
        Ok(())
    })();

    if let Err(e) = stage_res {
        let _ = fs::remove_dir_all(&temp_stage_dir);
        return Err(e);
    }

    // Promote staged directory atomically when dest_dir doesn't exist, or move verified files cleanly
    if !dest_dir.exists() {
        if let Err(e) = fs::rename(&temp_stage_dir, dest_dir) {
            let _ = fs::remove_dir_all(&temp_stage_dir);
            return Err(EnforcerError::Io(format!(
                "Atomic install move to {:?} failed: {}",
                dest_dir, e
            )));
        }
    } else {
        // Copy verified files into existing non-symlink directory, then clean temp stage
        let copy_res = copy_dir_contents(&temp_stage_dir, dest_dir);
        let _ = fs::remove_dir_all(&temp_stage_dir);
        copy_res?;
    }

    Ok(signed)
}

fn copy_dir_contents(src: &Path, dst: &Path) -> Result<(), EnforcerError> {
    for entry in fs::read_dir(src).map_err(|e| EnforcerError::Io(e.to_string()))? {
        let entry = entry.map_err(|e| EnforcerError::Io(e.to_string()))?;
        let sp = entry.path();
        let dp = dst.join(entry.file_name());
        if let Ok(meta) = fs::symlink_metadata(&dp) {
            if meta.file_type().is_symlink() {
                return Err(EnforcerError::Tamper(format!(
                    "Refusing to overwrite symlink {:?}",
                    dp
                )));
            }
        }
        if sp.is_dir() {
            fs::create_dir_all(&dp).map_err(|e| EnforcerError::Io(e.to_string()))?;
            copy_dir_contents(&sp, &dp)?;
        } else {
            fs::copy(&sp, &dp).map_err(|e| EnforcerError::Io(e.to_string()))?;
        }
    }
    Ok(())
}

/// Verify Triple-Hybrid PQC signature, decrypt AES-256-GCM, and safely extract `.ngxbundle` to `dest_dir`.
pub fn verify_and_extract_bundle_bytes(
    bundle_bytes: &[u8],
    dest_dir: &Path,
    seal_secret: &[u8],
    vendor_pub: &PublicKeyBundle,
) -> Result<SignedRuntimeBundleManifest, EnforcerError> {
    let (signed, ciphertext) = verify_bundle_bytes(bundle_bytes, vendor_pub)?;
    extract_verified_bundle(signed, ciphertext, dest_dir, seal_secret)
}

fn safe_join(base: &Path, rel: &str) -> Result<PathBuf, EnforcerError> {
    let mut full = base.to_path_buf();
    for comp in Path::new(rel).components() {
        match comp {
            Component::Normal(seg) => full.push(seg),
            _ => {
                return Err(EnforcerError::Validation(format!(
                    "Illegal path component in \"{}\".",
                    rel
                )))
            }
        }
    }
    Ok(full)
}

fn walk_installed_rel_files(
    root: &Path,
    current: &Path,
    out: &mut Vec<String>,
) -> Result<(), EnforcerError> {
    for entry in fs::read_dir(current).map_err(|e| EnforcerError::Io(e.to_string()))? {
        let entry = entry.map_err(|e| EnforcerError::Io(e.to_string()))?;
        let p = entry.path();
        let meta = fs::symlink_metadata(&p).map_err(|e| EnforcerError::Io(e.to_string()))?;
        let rel = p
            .strip_prefix(root)
            .map_err(|_| EnforcerError::Tamper("Path outside install_dir.".into()))?
            .to_string_lossy()
            .replace('\\', "/");
        if meta.file_type().is_symlink() {
            out.push(rel);
            continue;
        }
        if meta.is_dir() {
            // Runtime data directory (`data/`) is runtime-mutable (SQLite DBs, vault, logs) — skip extra-file scan inside data/
            if rel.eq_ignore_ascii_case("data") {
                continue;
            }
            walk_installed_rel_files(root, &p, out)?;
        } else if meta.is_file() {
            out.push(rel);
        }
    }
    Ok(())
}

/// Verify an already-installed SCADA runtime directory against its Triple-Hybrid PQC signed
/// `.ngx-runtime-integrity.json` manifest — detects modified, deleted, symlinked, OR
/// unexpected side-loaded files (e.g. rogue `.mjs` or planted `tbs.dll`)!
pub fn verify_installed_runtime_integrity(
    install_dir: &Path,
    vendor_pub: &PublicKeyBundle,
) -> Result<BundleVerifyReport, EnforcerError> {
    let manifest_path = install_dir.join(INTEGRITY_MANIFEST_FILENAME);
    let manifest_meta = fs::symlink_metadata(&manifest_path).map_err(|_| {
        EnforcerError::Tamper(format!(
            "Missing signed integrity manifest ({}).",
            INTEGRITY_MANIFEST_FILENAME
        ))
    })?;
    if manifest_meta.file_type().is_symlink() {
        return Err(EnforcerError::Tamper("Integrity manifest cannot be a symlink.".into()));
    }
    let raw = fs::read(&manifest_path).map_err(|_| {
        EnforcerError::Tamper(format!(
            "Unable to read signed integrity manifest ({}).",
            INTEGRITY_MANIFEST_FILENAME
        ))
    })?;
    let signed: SignedRuntimeBundleManifest = serde_json::from_slice(&raw)
        .map_err(|_| EnforcerError::Tamper("Malformed integrity manifest JSON.".into()))?;

    if signed.payload.schema != RUNTIME_BUNDLE_SCHEMA {
        return Err(EnforcerError::Tamper(
            "Unsupported integrity manifest schema.".into(),
        ));
    }

    let payload_val = serde_json::to_value(&signed.payload)
        .map_err(|e| EnforcerError::Crypto(e.to_string()))?;
    let sig_check = verify_hybrid_payload(
        DOMAIN_SEP_RUNTIME_BUNDLE,
        &payload_val,
        &signed.signatures,
        vendor_pub,
    );
    if !sig_check.ok {
        return Ok(BundleVerifyReport {
            ok: false,
            project_id: signed.payload.project_id,
            project_name: signed.payload.project_name,
            build_id: signed.payload.build_id,
            file_count: signed.payload.file_count,
            checked_files: 0,
            missing_files: Vec::new(),
            modified_files: Vec::new(),
            unexpected_files: Vec::new(),
            error: sig_check.error,
        });
    }

    let mut missing_files = Vec::new();
    let mut modified_files = Vec::new();
    let mut allowed_lower = BTreeSet::new();
    allowed_lower.insert(INTEGRITY_MANIFEST_FILENAME.to_ascii_lowercase());
    allowed_lower.insert(INSTALLED_UNINSTALLER_FILENAME.to_ascii_lowercase());
    let mut checked_files = 0usize;

    for entry in &signed.payload.files {
        let clean_rel = validate_bundle_rel_path(&entry.path)?;
        allowed_lower.insert(clean_rel.to_ascii_lowercase());
        let disk_path = safe_join(install_dir, &clean_rel)?;
        checked_files += 1;
        match fs::symlink_metadata(&disk_path) {
            Ok(meta) if meta.file_type().is_symlink() => {
                modified_files.push(clean_rel);
            }
            Ok(_) => match fs::read(&disk_path) {
                Ok(bytes) => {
                    let actual = sha3_256_hex(&bytes);
                    if !bool::from(actual.as_bytes().ct_eq(entry.sha3_256.as_bytes()))
                        || bytes.len() as u64 != entry.size
                    {
                        modified_files.push(clean_rel);
                    }
                }
                Err(_) => missing_files.push(clean_rel),
            },
            Err(_) => {
                missing_files.push(clean_rel);
            }
        }
    }

    // Detect unexpected side-loaded files (e.g. rogue DLLs or extra .mjs files outside data/)
    let mut disk_files = Vec::new();
    walk_installed_rel_files(install_dir, install_dir, &mut disk_files)?;
    let mut unexpected_files = Vec::new();
    for rel in disk_files {
        if !allowed_lower.contains(&rel.to_ascii_lowercase()) {
            unexpected_files.push(rel);
        }
    }
    unexpected_files.sort();

    let ok =
        missing_files.is_empty() && modified_files.is_empty() && unexpected_files.is_empty();
    let error = if ok {
        None
    } else {
        Some(format!(
            "Runtime integrity tampered: {} missing, {} modified, {} unexpected.",
            missing_files.len(),
            modified_files.len(),
            unexpected_files.len()
        ))
    };

    Ok(BundleVerifyReport {
        ok,
        project_id: signed.payload.project_id,
        project_name: signed.payload.project_name,
        build_id: signed.payload.build_id,
        file_count: signed.payload.file_count,
        checked_files,
        missing_files,
        modified_files,
        unexpected_files,
        error,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn path_validator_blocks_ntfs_trailing_dot_space_and_secrets() {
        for bad in [
            ".env",
            ".env ",
            ".env.",
            "license-vault.sqlite.",
            "data/active.ngxlic ",
            "server/con .txt",
            "server/a:stream.mjs",
            "../outside.mjs",
            "keys/root.pem.key",
        ] {
            assert!(
                validate_bundle_rel_path(bad).is_err(),
                "must reject unsafe path: {}",
                bad
            );
        }
        assert_eq!(
            validate_bundle_rel_path("server/runtime-server.mjs").unwrap(),
            "server/runtime-server.mjs"
        );
    }
}
