//! Compiled Native Windows Self-Extracting PQC-Signed Installer Stub (`ngx-installer-stub.exe`).
//!
//! Hardened Security Guarantees:
//! - Verifies trailing SHA3-256 hash in constant time (`subtle::ConstantTimeEq`) AND verifies
//!   Triple-Hybrid PQC signatures (`Ed25519 + ML-DSA-65 + SLH-DSA-SHA2-128s`) BEFORE any action
//!   (including `/VERIFY`, install, AND `/UNINSTALL`) — single-pass verification (no double SLH-DSA!)
//! - Cross-checks unsigned trailer metadata against PQC-signed `signed_manifest.payload.*`
//! - When compiled with embedded Vendor Public Keys (`NGX_VENDOR_PUBLIC_KEYS_JSON`), STRICTLY
//!   pins verification to those compile-time keys
//! - Eliminates batch/shell command injection: rejects unsafe shell metacharacters in `/D=` and
//!   installs a native compiled `NGX-SCADA-Uninstaller.exe` (no `.cmd` wrapper, no Downloads hijack)
//! - Safe `/UNINSTALL`: verifies PQC signature & `projectId` of `<dir>/.ngx-runtime-integrity.json`
//!   and removes ONLY manifest-listed files + integrity marker + uninstaller (propagating errors!).

use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use serde::{Deserialize, Serialize};
use sha3::{Digest, Sha3_256};
use subtle::ConstantTimeEq;
use zeroize::Zeroizing;

use ngx_pqc_enforcer::bundle::{
    extract_verified_bundle, validate_bundle_rel_path, verify_bundle_bytes,
    SignedRuntimeBundleManifest, INSTALLED_UNINSTALLER_FILENAME, INTEGRITY_MANIFEST_FILENAME,
};
use ngx_pqc_enforcer::canonical::decode_strict_base64;
use ngx_pqc_enforcer::constants::{
    DOMAIN_SEP_RUNTIME_BUNDLE, INSTALLER_FOOTER_MAGIC, RUNTIME_BUNDLE_SCHEMA,
};
use ngx_pqc_enforcer::embedded_keys::embedded_vendor_public_keys;
use ngx_pqc_enforcer::pqc_sig::{
    compute_hybrid_key_bundle_fingerprint, verify_hybrid_payload, PublicKeyBundle,
};

const TRAILER_LEN: usize = 8 + 8 + 8 + 8 + 32 + 8; // 72 bytes

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InstallerMetadata {
    project_id: String,
    project_name: String,
    version: String,
    build_id: String,
    publisher: String,
    default_install_dir_name: String,
    seal_secret_b64: String,
    vendor_public_key: PublicKeyBundle,
}

fn validate_safe_install_path(path: &Path) -> Result<(), String> {
    let s = path.to_string_lossy();
    if s.trim().is_empty() || s.len() > 240 {
        return Err("Install directory path is empty or exceeds 240 characters.".into());
    }
    // Reject shell/batch/registry metacharacters and trailing backslash quoting traps
    if s.bytes().any(|b| b < 0x20 || b == 0x7f)
        || s.chars()
            .any(|c| matches!(c, '"' | '%' | '&' | '|' | '<' | '>' | '^' | '!'))
        || s.ends_with('\\')
        || s.ends_with('/')
    {
        return Err(
            "Install directory path contains forbidden characters or trailing separator.".into(),
        );
    }
    Ok(())
}

#[cfg(windows)]
fn register_windows_uninstall(
    project_id: &str,
    display_name: &str,
    version: &str,
    publisher: &str,
    install_dir: &Path,
    uninstall_cmd: &str,
) -> Result<(), String> {
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_WRITE,
        REG_OPTION_NON_VOLATILE, REG_SZ,
    };

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }
    fn set_sz(hkey: HKEY, name: &str, val: &str) {
        let nw = wide(name);
        let vw = wide(val);
        if let Ok(cb) = u32::try_from(vw.len().saturating_mul(2)) {
            unsafe {
                let _ = RegSetValueExW(
                    hkey,
                    nw.as_ptr(),
                    0,
                    REG_SZ,
                    vw.as_ptr().cast::<u8>(),
                    cb,
                );
            }
        }
    }

    let safe_key: String = project_id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let subkey = format!(
        r"Software\Microsoft\Windows\CurrentVersion\Uninstall\MERGE-SCADA-{}",
        safe_key
    );
    let subkey_w = wide(&subkey);

    unsafe {
        let mut hkey: HKEY = std::ptr::null_mut();
        let rc = RegCreateKeyExW(
            HKEY_CURRENT_USER,
            subkey_w.as_ptr(),
            0,
            std::ptr::null(),
            REG_OPTION_NON_VOLATILE,
            KEY_WRITE,
            std::ptr::null(),
            &mut hkey,
            std::ptr::null_mut(),
        );
        if rc != 0 || hkey.is_null() {
            return Err("Failed to create Windows Uninstall registry entry.".into());
        }
        set_sz(hkey, "DisplayName", display_name);
        set_sz(hkey, "DisplayVersion", version);
        set_sz(hkey, "Publisher", publisher);
        set_sz(hkey, "InstallLocation", &install_dir.to_string_lossy());
        set_sz(hkey, "UninstallString", uninstall_cmd);
        let _ = RegCloseKey(hkey);
    }
    Ok(())
}

#[cfg(windows)]
fn unregister_windows_uninstall(project_id: &str) {
    use windows_sys::Win32::System::Registry::{RegDeleteKeyW, HKEY_CURRENT_USER};

    let safe_key: String = project_id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let subkey = format!(
        r"Software\Microsoft\Windows\CurrentVersion\Uninstall\MERGE-SCADA-{}",
        safe_key
    );
    let subkey_w: Vec<u16> = subkey.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        let _ = RegDeleteKeyW(HKEY_CURRENT_USER, subkey_w.as_ptr());
    }
}

fn read_attached_payload(exe_bytes: &[u8]) -> Result<(&[u8], InstallerMetadata), String> {
    if exe_bytes.len() < TRAILER_LEN {
        return Err(
            "Installer executable does not contain an attached .ngxbundle payload.".into(),
        );
    }
    let trailer = &exe_bytes[exe_bytes.len() - TRAILER_LEN..];
    if &trailer[64..72] != INSTALLER_FOOTER_MAGIC {
        return Err(
            "Installer stub has no attached runtime bundle (missing NGXINST2 trailer).".into(),
        );
    }
    let bundle_offset = usize::try_from(u64::from_le_bytes(trailer[0..8].try_into().unwrap()))
        .map_err(|_| "Bundle offset overflow.".to_string())?;
    let bundle_len = usize::try_from(u64::from_le_bytes(trailer[8..16].try_into().unwrap()))
        .map_err(|_| "Bundle length overflow.".to_string())?;
    let meta_offset = usize::try_from(u64::from_le_bytes(trailer[16..24].try_into().unwrap()))
        .map_err(|_| "Metadata offset overflow.".to_string())?;
    let meta_len = usize::try_from(u64::from_le_bytes(trailer[24..32].try_into().unwrap()))
        .map_err(|_| "Metadata length overflow.".to_string())?;
    let expected_sha3 = &trailer[32..64];

    let payload_end = exe_bytes.len() - TRAILER_LEN;
    if bundle_offset.saturating_add(bundle_len) > payload_end
        || meta_offset.saturating_add(meta_len) > payload_end
        || bundle_len == 0
        || meta_len == 0
    {
        return Err(
            "Installer trailer offsets are out of bounds (corrupted or truncated installer)."
                .into(),
        );
    }

    let bundle_slice = &exe_bytes[bundle_offset..bundle_offset + bundle_len];
    let meta_slice = &exe_bytes[meta_offset..meta_offset + meta_len];

    // Verify SHA3-256 trailer digest over bundle || meta in constant time BEFORE parsing!
    let mut h = Sha3_256::new();
    h.update(bundle_slice);
    h.update(meta_slice);
    let actual_sha3 = h.finalize();
    if !bool::from(actual_sha3.as_slice().ct_eq(expected_sha3)) {
        return Err("INSTALLER_TAMPERED: Trailing SHA3-256 integrity hash mismatch.".into());
    }

    let meta: InstallerMetadata = serde_json::from_slice(meta_slice)
        .map_err(|_| "Malformed installer metadata JSON.".to_string())?;
    Ok((bundle_slice, meta))
}

fn resolve_verification_key(meta: &InstallerMetadata) -> Result<(PublicKeyBundle, bool), String> {
    let embedded = embedded_vendor_public_keys();
    if !embedded.is_empty() {
        let found = embedded
            .into_iter()
            .find(|k| k.key_id == meta.vendor_public_key.key_id)
            .ok_or_else(|| {
                format!(
                    "UNTRUSTED_SIGNING_KEY: keyId \"{}\" is not compiled into this signed installer.",
                    meta.vendor_public_key.key_id
                )
            })?;
        return Ok((found, true));
    }

    let expected_fp = compute_hybrid_key_bundle_fingerprint(&meta.vendor_public_key)
        .map_err(|e| e.to_string())?;
    if !meta.vendor_public_key.public_fingerprint.is_empty()
        && meta.vendor_public_key.public_fingerprint != expected_fp
    {
        return Err("TAMPERED_VENDOR_PUBLIC_KEY: Public key fingerprint mismatch.".into());
    }
    Ok((meta.vendor_public_key.clone(), false))
}

fn default_install_dir(project_name: &str, project_id: &str) -> PathBuf {
    let raw = if project_name.trim().is_empty() {
        project_id
    } else {
        project_name
    };
    let mut safe_dir: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    safe_dir = safe_dir.trim_matches('-').to_string();
    if safe_dir.is_empty() || safe_dir == "." || safe_dir == ".." {
        safe_dir = "scada-runtime".to_string();
    }
    if let Ok(local_app_data) = env::var("LOCALAPPDATA") {
        PathBuf::from(local_app_data)
            .join("MERGE-SCADA")
            .join(safe_dir)
    } else {
        PathBuf::from(r"C:\MERGE-SCADA").join(safe_dir)
    }
}

fn remove_empty_ancestors(start: &Path, stop_at: &Path) {
    let mut cur = start.to_path_buf();
    while cur != stop_at && cur.starts_with(stop_at) {
        if fs::remove_dir(&cur).is_err() {
            break;
        }
        if !cur.pop() {
            break;
        }
    }
}

/// Safe PQC-verified uninstaller: verifies `<dir>/.ngx-runtime-integrity.json` signature and
/// `projectId` match before deleting ONLY manifest-listed files + integrity marker + uninstaller.
fn perform_verified_uninstall(
    dir: &Path,
    expected_project_id: &str,
    vendor_pub: &PublicKeyBundle,
    no_registry: bool,
) -> Result<(), String> {
    validate_safe_install_path(dir)?;
    let manifest_path = dir.join(INTEGRITY_MANIFEST_FILENAME);
    let meta = fs::symlink_metadata(&manifest_path).map_err(|_| {
        format!(
            "Refusing to uninstall {:?}: missing {} marker.",
            dir, INTEGRITY_MANIFEST_FILENAME
        )
    })?;
    if meta.file_type().is_symlink() {
        return Err("Refusing to uninstall: integrity manifest is a symlink.".into());
    }
    let raw = fs::read(&manifest_path).map_err(|e| format!("Read integrity manifest failed: {}", e))?;
    let installed_manifest: SignedRuntimeBundleManifest = serde_json::from_slice(&raw)
        .map_err(|_| "Refusing to uninstall: malformed integrity manifest JSON.".to_string())?;
    if installed_manifest.payload.schema != RUNTIME_BUNDLE_SCHEMA {
        return Err("Refusing to uninstall: unsupported integrity manifest schema.".into());
    }
    let payload_val = serde_json::to_value(&installed_manifest.payload).map_err(|e| e.to_string())?;
    let sig_check = verify_hybrid_payload(
        DOMAIN_SEP_RUNTIME_BUNDLE,
        &payload_val,
        &installed_manifest.signatures,
        vendor_pub,
    );
    if !sig_check.ok {
        return Err(
            "Refusing to uninstall: installed .ngx-runtime-integrity.json PQC signature is invalid."
                .into(),
        );
    }
    if installed_manifest.payload.project_id != expected_project_id {
        return Err(format!(
            "Refusing to uninstall: installed projectId \"{}\" does not match \"{}\".",
            installed_manifest.payload.project_id, expected_project_id
        ));
    }

    // Delete ONLY signed manifest files + integrity manifest + copied uninstaller (never arbitrary user dirs)
    for entry in &installed_manifest.payload.files {
        let clean_rel = validate_bundle_rel_path(&entry.path).map_err(|e| e.to_string())?;
        // Verify no intermediate symlink/junction component between dir and target file
        let mut cur = dir.to_path_buf();
        for seg in clean_rel.split('/') {
            cur.push(seg);
            if let Ok(m) = fs::symlink_metadata(&cur) {
                if m.file_type().is_symlink() {
                    return Err(format!(
                        "Refusing to remove through symbolic link / junction: {:?}",
                        cur
                    ));
                }
            }
        }
        let file_path = cur;
        if file_path.exists() {
            fs::remove_file(&file_path)
                .map_err(|e| format!("Failed to remove {:?}: {}", file_path, e))?;
            if let Some(p) = file_path.parent() {
                remove_empty_ancestors(p, dir);
            }
        }
    }
    let _ = fs::remove_file(&manifest_path);
    let uninst_exe = dir.join(INSTALLED_UNINSTALLER_FILENAME);
    if uninst_exe.exists() {
        let _ = fs::remove_file(&uninst_exe);
    }
    // Remove root install dir if now empty (preserving any runtime data/ the operator kept)
    let _ = fs::remove_dir(dir);

    #[cfg(windows)]
    if !no_registry {
        unregister_windows_uninstall(expected_project_id);
    }
    Ok(())
}

fn run_installer() -> Result<(), String> {
    let args: Vec<String> = env::args().skip(1).collect();
    let mut verify_only = false;
    let mut uninstall = false;
    let mut no_registry = false;
    let mut target_dir: Option<PathBuf> = None;

    for arg in &args {
        let up = arg.to_ascii_uppercase();
        if up == "/VERIFY" || up == "--VERIFY" {
            verify_only = true;
        } else if up == "/UNINSTALL" || up == "--UNINSTALL" {
            uninstall = true;
        } else if up == "/NO-REGISTRY" || up == "--NO-REGISTRY" {
            no_registry = true;
        } else if up == "/S" || up == "--SILENT" {
            // Silent mode
        } else if let Some(val) = arg.strip_prefix("/D=").or_else(|| arg.strip_prefix("/d=")) {
            target_dir = Some(PathBuf::from(val.trim_matches('"')));
        }
    }

    let exe_path = env::current_exe().map_err(|e| format!("current_exe failed: {}", e))?;
    let exe_bytes = fs::read(&exe_path).map_err(|e| format!("Read installer exe failed: {}", e))?;

    let (bundle_bytes, meta) = read_attached_payload(&exe_bytes)?;
    let (vendor_pub, pinned_embedded) = resolve_verification_key(&meta)?;

    // ALWAYS verify Triple-Hybrid PQC signature FIRST (before /VERIFY, /UNINSTALL, or install)!
    let (signed_manifest, ciphertext) =
        verify_bundle_bytes(bundle_bytes, &vendor_pub).map_err(|e| e.to_string())?;

    // Cross-check unsigned trailer metadata against PQC-signed manifest payload!
    if meta.project_id != signed_manifest.payload.project_id
        || meta.project_name != signed_manifest.payload.project_name
        || meta.version != signed_manifest.payload.version
        || meta.build_id != signed_manifest.payload.build_id
    {
        return Err(
            "INSTALLER_TAMPERED: Installer metadata does not match PQC-signed bundle manifest."
                .into(),
        );
    }

    // Source authoritative identity fields strictly from PQC-signed payload
    let signed_project_id = signed_manifest.payload.project_id.clone();
    let signed_project_name = signed_manifest.payload.project_name.clone();
    let signed_version = signed_manifest.payload.version.clone();
    let signed_build_id = signed_manifest.payload.build_id.clone();

    if verify_only {
        println!(
            "{}",
            serde_json::json!({
                "ok": true,
                "action": "verified",
                "pinnedEmbeddedKey": pinned_embedded,
                "projectId": signed_project_id,
                "projectName": signed_project_name,
                "version": signed_version,
                "buildId": signed_build_id,
                "fileCount": signed_manifest.payload.file_count,
                "signingKeyId": signed_manifest.signatures.key_id,
            })
        );
        return Ok(());
    }

    let install_dir = target_dir
        .unwrap_or_else(|| default_install_dir(&signed_project_name, &signed_project_id));
    validate_safe_install_path(&install_dir)?;

    if uninstall {
        perform_verified_uninstall(&install_dir, &signed_project_id, &vendor_pub, no_registry)?;
        println!(
            "{}",
            serde_json::json!({
                "ok": true,
                "action": "uninstalled",
                "projectId": signed_project_id,
                "installDir": install_dir.to_string_lossy(),
            })
        );
        return Ok(());
    }

    let seal_secret = Zeroizing::new(
        decode_strict_base64(&meta.seal_secret_b64, None, "sealSecretB64")
            .map_err(|e| e.to_string())?,
    );

    // Single-pass extraction using the already-verified PQC manifest (no duplicate SLH-DSA!)
    let extracted = extract_verified_bundle(
        signed_manifest,
        ciphertext,
        &install_dir,
        seal_secret.as_ref(),
    )
    .map_err(|e| e.to_string())?;

    // Copy verified native installer executable into install_dir as self-contained uninstaller
    // (avoids batch .cmd injection AND avoids referencing transient Downloads paths!)
    let installed_uninstaller = install_dir.join(INSTALLED_UNINSTALLER_FILENAME);
    let _ = fs::copy(&exe_path, &installed_uninstaller);

    #[cfg(windows)]
    if !no_registry {
        let display_name = format!("MERGE AI SCADA - {}", signed_project_name);
        let uninstall_str = format!(
            "\"{}\" /UNINSTALL /D=\"{}\"",
            installed_uninstaller.to_string_lossy(),
            install_dir.to_string_lossy()
        );
        let _ = register_windows_uninstall(
            &signed_project_id,
            &display_name,
            &signed_version,
            &meta.publisher,
            &install_dir,
            &uninstall_str,
        );
    }

    println!(
        "{}",
        serde_json::json!({
            "ok": true,
            "action": "installed",
            "pinnedEmbeddedKey": pinned_embedded,
            "projectId": extracted.payload.project_id,
            "projectName": extracted.payload.project_name,
            "version": extracted.payload.version,
            "buildId": extracted.payload.build_id,
            "fileCount": extracted.payload.file_count,
            "installDir": install_dir.to_string_lossy(),
        })
    );
    Ok(())
}

fn main() -> ExitCode {
    match run_installer() {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("{}", serde_json::json!({ "ok": false, "error": err }));
            ExitCode::FAILURE
        }
    }
}
