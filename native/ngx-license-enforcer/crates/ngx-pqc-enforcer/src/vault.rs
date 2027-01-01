//! Isolated `license-vault.sqlite` + Windows DPAPI + Dual-Tier Shadow Anchor (Phase 2.2).
//!
//! Hardened Security Guarantees:
//! 1. All sensitive blobs (activation certificate, vault HMAC key, applied grants) are sealed
//!    at rest via Windows DPAPI with project/vault-bound entropy.
//! 2. Atomic SQLite `BEGIN IMMEDIATE ... COMMIT` transactions + `wal_checkpoint(TRUNCATE)` for
//!    every multi-table state mutation, with `vault_audit` head hash bound into `state_hash`.
//! 3. Dual-Tier Monotonic Rollback Guard (Registry + isolated DPAPI anchor files) + project-scoped
//!    history anchor: fail-closed on missing/corrupted anchor, component-wise max merge across all
//!    anchor stores, detects both DB rollback and full DB deletion/reset.
//! 4. Strict `expiresAt` Enforcement (certificates & offline tag unlocks), monotonic `certVersion`
//!    downgrade guard, cross-license tag-limit isolation, strict `unlock_seq > highest_unlock_seq`
//!    monotonicity (zero double-crediting), `allowVm` & hardware fingerprint binding, and monotonic
//!    UTC clock-tamper guard.

use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use hmac::{Hmac, Mac};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha3::Sha3_256;
use subtle::ConstantTimeEq;
use zeroize::{Zeroize, Zeroizing};

use crate::canonical::{
    canonicalize_json, decode_opaque_quota_token, parse_iso8601_utc_ms, sha3_256_hex,
};
use crate::constants::{
    CLOCK_ROLLBACK_TOLERANCE_MS, DOMAIN_SEP_LICENSE_CERT, DOMAIN_SEP_TAG_UNLOCK,
    DOMAIN_SEP_VAULT_STATE, LICENSE_CERT_SCHEMA, TAG_UNLOCK_SCHEMA,
};
use crate::dpapi::{dpapi_protect, dpapi_unprotect};
use crate::pqc_sig::{verify_hybrid_payload, HybridSignatures, PublicKeyBundle};
use crate::EnforcerError;

type HmacSha3_256 = Hmac<Sha3_256>;

const MAX_TAG_LIMIT: i64 = 1_000_000;
/// Minimum plausible UTC timestamp (2020-01-01T00:00:00Z) to fail-closed on pre-epoch clock reset.
const MIN_PLAUSIBLE_UTC_MS: i64 = 1_577_836_800_000;

const VAULT_SCHEMA_SQL: &str = r#"
PRAGMA busy_timeout = 5000;
PRAGMA journal_mode = WAL;
PRAGMA synchronous = FULL;
PRAGMA foreign_keys = ON;
PRAGMA secure_delete = ON;

CREATE TABLE IF NOT EXISTS vault_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  project_id TEXT NOT NULL,
  vault_id TEXT NOT NULL,
  local_host_anchor TEXT NOT NULL DEFAULT '',
  hmac_key_dpapi BLOB NOT NULL,
  monotonic_seq INTEGER NOT NULL,
  last_seen_utc_ms INTEGER NOT NULL,
  highest_unlock_seq INTEGER NOT NULL,
  verified_tag_limit INTEGER NOT NULL,
  state_hash TEXT NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS active_certificate (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  cert_id TEXT NOT NULL,
  cert_version INTEGER NOT NULL DEFAULT 1,
  license_id TEXT NOT NULL,
  activation_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  seat_number INTEGER NOT NULL,
  seat_role TEXT NOT NULL,
  effective_tag_limit INTEGER NOT NULL,
  effective_unlock_seq INTEGER NOT NULL,
  hw_fingerprint_hash TEXT NOT NULL DEFAULT '',
  allow_vm INTEGER NOT NULL DEFAULT 1,
  cert_sha3_256 TEXT NOT NULL,
  expires_at_ms INTEGER,
  cert_dpapi BLOB NOT NULL,
  installed_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS applied_tag_unlocks (
  grant_id TEXT PRIMARY KEY,
  unlock_id TEXT NOT NULL UNIQUE,
  unlock_seq INTEGER NOT NULL UNIQUE,
  delta_tags INTEGER NOT NULL,
  new_tag_limit INTEGER NOT NULL,
  applied_by TEXT NOT NULL,
  applied_at_ms INTEGER NOT NULL,
  token_sha3_256 TEXT NOT NULL,
  grant_dpapi BLOB NOT NULL
);

CREATE TABLE IF NOT EXISTS license_watermarks (
  license_id TEXT PRIMARY KEY,
  max_cert_version INTEGER NOT NULL,
  max_unlock_seq INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS vault_audit (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  event_type TEXT NOT NULL,
  details_json TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  prev_hash TEXT NOT NULL,
  row_hash TEXT NOT NULL
);
"#;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegistryShadowAnchor {
    vault_id: String,
    project_id: String,
    monotonic_seq: i64,
    last_seen_utc_ms: i64,
    highest_unlock_seq: i64,
    verified_tag_limit: i64,
    state_hash: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProjectHistoryAnchor {
    project_id: String,
    active_vault_id: String,
    max_last_seen_utc_ms: i64,
    max_unlock_seq: i64,
}

#[derive(Debug, Clone)]
struct MergedAnchorSummary {
    max_monotonic_seq: i64,
    max_last_seen_utc_ms: i64,
    max_highest_unlock_seq: i64,
    highest_seq_state_hash: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultStatus {
    pub ok: bool,
    pub state: String,
    pub project_id: String,
    pub vault_id: String,
    pub activated: bool,
    pub cert_id: Option<String>,
    pub cert_version: Option<i64>,
    pub license_id: Option<String>,
    pub activation_id: Option<String>,
    pub seat_number: Option<i64>,
    pub seat_role: Option<String>,
    pub hw_fingerprint_hash: Option<String>,
    pub expires_at_ms: Option<i64>,
    pub expired: bool,
    pub verified_tag_limit: i64,
    pub highest_unlock_seq: i64,
    pub monotonic_seq: i64,
    pub last_seen_utc_ms: i64,
    pub applied_grant_count: i64,
    pub rollback_detected: bool,
    pub clock_tamper_detected: bool,
    pub tamper_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppliedUnlockReceipt {
    pub grant_id: String,
    pub unlock_id: String,
    pub unlock_seq: i64,
    pub previous_tag_limit: i64,
    pub delta_tags: i64,
    pub new_tag_limit: i64,
    pub applied_by: String,
    pub applied_at_ms: i64,
}

pub fn now_utc_ms() -> Result<i64, EnforcerError> {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| EnforcerError::Tamper("System clock is before Unix epoch (1970).".into()))?
        .as_millis() as i64;
    if ms < MIN_PLAUSIBLE_UTC_MS {
        return Err(EnforcerError::Tamper(format!(
            "CLOCK_TAMPER_DETECTED: System UTC clock ({}) is implausibly old (< 2020-01-01).",
            ms
        )));
    }
    Ok(ms)
}

fn resolve_now_ms(now_ms_override: Option<i64>) -> Result<i64, EnforcerError> {
    match now_ms_override {
        Some(ms) if ms >= MIN_PLAUSIBLE_UTC_MS => Ok(ms),
        Some(ms) => Err(EnforcerError::Tamper(format!(
            "CLOCK_TAMPER_DETECTED: Provided timestamp ({}) is implausibly old.",
            ms
        ))),
        None => now_utc_ms(),
    }
}

fn registry_anchor_value_name(project_id: &str, vault_id: &str) -> String {
    let digest = sha3_256_hex(format!("{}|{}", project_id, vault_id).as_bytes());
    format!("anchor_{}", &digest[..24])
}

fn project_anchor_value_name(project_id: &str) -> String {
    let digest = sha3_256_hex(format!("NGX-PROJ-HIST-V2|{}", project_id).as_bytes());
    format!("proj_{}", &digest[..24])
}

/// Deterministic local-machine hardware anchor computed directly in native Rust
/// (never trusted from JS) so copying `license-vault.sqlite` to another PC is detected!
fn compute_local_host_hw_anchor() -> (String, bool, String) {
    let raw = ngx_hw_collector::collect_native_hardware();
    let canonical = format!(
        "NGX-LOCAL-HOST-V2|{}|{}|{}|{}",
        raw.tpm_ek_hash.as_deref().unwrap_or(""),
        raw.motherboard_uuid.as_deref().unwrap_or(""),
        raw.system_disk_serial.as_deref().unwrap_or(""),
        raw.os_machine_guid.as_deref().unwrap_or(""),
    );
    (sha3_256_hex(canonical.as_bytes()), raw.is_vm, raw.hypervisor)
}

#[cfg(windows)]
mod reg_anchor {
    use super::*;
    use std::path::PathBuf;
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegDeleteValueW, RegOpenKeyExW, RegQueryValueExW,
        RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ, KEY_WRITE, REG_BINARY,
        REG_OPTION_NON_VOLATILE,
    };

    const ANCHOR_SUBKEY: &str = r"Software\NGX-SCADA\LicenseVaultAnchors";

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn fallback_named_paths(val_name: &str) -> Vec<PathBuf> {
        let fname = format!("{}.dpapi", val_name);
        let mut paths = Vec::new();
        if let Ok(lad) = std::env::var("LOCALAPPDATA") {
            if !lad.trim().is_empty() {
                paths.push(
                    PathBuf::from(lad)
                        .join("NGX-SCADA")
                        .join("VaultAnchors")
                        .join(&fname),
                );
            }
        }
        paths.push(
            std::env::temp_dir()
                .join(".ngx-scada-vault-anchors")
                .join(&fname),
        );
        paths
    }

    fn fallback_anchor_paths(project_id: &str, vault_id: &str) -> Vec<PathBuf> {
        fallback_named_paths(&registry_anchor_value_name(project_id, vault_id))
    }

    fn write_registry_bytes(val_name: &str, sealed: &[u8]) -> bool {
        let Ok(cb_data) = u32::try_from(sealed.len()) else {
            return false;
        };
        unsafe {
            let subkey_w = wide(ANCHOR_SUBKEY);
            let val_w = wide(val_name);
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
                return false;
            }
            let set_rc = RegSetValueExW(
                hkey,
                val_w.as_ptr(),
                0,
                REG_BINARY,
                sealed.as_ptr(),
                cb_data,
            );
            let _ = RegCloseKey(hkey);
            set_rc == 0
        }
    }

    fn read_registry_bytes(val_name: &str) -> Option<Vec<u8>> {
        unsafe {
            let subkey_w = wide(ANCHOR_SUBKEY);
            let val_w = wide(val_name);
            let mut hkey: HKEY = std::ptr::null_mut();
            if RegOpenKeyExW(HKEY_CURRENT_USER, subkey_w.as_ptr(), 0, KEY_READ, &mut hkey) != 0
                || hkey.is_null()
            {
                return None;
            }
            let mut reg_type: u32 = 0;
            let mut len: u32 = 0;
            let q1 = RegQueryValueExW(
                hkey,
                val_w.as_ptr(),
                std::ptr::null_mut(),
                &mut reg_type,
                std::ptr::null_mut(),
                &mut len,
            );
            if q1 != 0 || reg_type != REG_BINARY || len == 0 || len > 65536 {
                let _ = RegCloseKey(hkey);
                return None;
            }
            let mut buf = vec![0u8; len as usize];
            let mut reg_type2: u32 = 0;
            let q2 = RegQueryValueExW(
                hkey,
                val_w.as_ptr(),
                std::ptr::null_mut(),
                &mut reg_type2,
                buf.as_mut_ptr(),
                &mut len,
            );
            let _ = RegCloseKey(hkey);
            if q2 != 0 || reg_type2 != REG_BINARY {
                return None;
            }
            buf.truncate(len as usize);
            Some(buf)
        }
    }

    fn unseal_anchor(
        project_id: &str,
        vault_id: &str,
        sealed: &[u8],
    ) -> Result<RegistryShadowAnchor, EnforcerError> {
        let plain = Zeroizing::new(dpapi_unprotect(
            sealed,
            "ngx-vault-shadow-anchor",
            format!("{}|{}", project_id, vault_id).as_bytes(),
        )?);
        serde_json::from_slice::<RegistryShadowAnchor>(plain.as_ref())
            .map_err(|_| EnforcerError::Tamper("Shadow anchor payload is corrupted.".into()))
    }

    /// Persist shadow anchor to ALL writable tiers (Registry + `%LOCALAPPDATA%` + `%TEMP%`).
    pub fn write_anchor(
        project_id: &str,
        vault_id: &str,
        anchor: &RegistryShadowAnchor,
    ) -> Result<(), EnforcerError> {
        let json_bytes = Zeroizing::new(
            serde_json::to_vec(anchor)
                .map_err(|e| EnforcerError::Vault(format!("Serialize anchor failed: {}", e)))?,
        );
        let sealed = dpapi_protect(
            json_bytes.as_ref(),
            "ngx-vault-shadow-anchor",
            format!("{}|{}", project_id, vault_id).as_bytes(),
            false,
        )?;

        let val_name = registry_anchor_value_name(project_id, vault_id);
        let mut wrote_any = write_registry_bytes(&val_name, &sealed);

        // Update ALL fallback anchor locations (no early break -> no stale copy left behind)
        for p in fallback_anchor_paths(project_id, vault_id) {
            if let Some(parent) = p.parent() {
                if std::fs::create_dir_all(parent).is_ok() && std::fs::write(&p, &sealed).is_ok() {
                    wrote_any = true;
                }
            }
        }

        if !wrote_any {
            return Err(EnforcerError::Vault(
                "Failed to persist DPAPI shadow anchor across all tiers.".into(),
            ));
        }

        // Also update the project-scoped history anchor (blocks full DB delete & reset!)
        let proj_anchor = ProjectHistoryAnchor {
            project_id: project_id.to_string(),
            active_vault_id: vault_id.to_string(),
            max_last_seen_utc_ms: anchor.last_seen_utc_ms,
            max_unlock_seq: anchor.highest_unlock_seq,
        };
        let proj_bytes = Zeroizing::new(
            serde_json::to_vec(&proj_anchor)
                .map_err(|e| EnforcerError::Vault(format!("Serialize project anchor failed: {}", e)))?,
        );
        let proj_sealed = dpapi_protect(
            proj_bytes.as_ref(),
            "ngx-project-history-anchor",
            project_id.as_bytes(),
            false,
        )?;
        let proj_val = project_anchor_value_name(project_id);
        let _ = write_registry_bytes(&proj_val, &proj_sealed);
        for p in fallback_named_paths(&proj_val) {
            if let Some(parent) = p.parent() {
                if std::fs::create_dir_all(parent).is_ok() {
                    let _ = std::fs::write(&p, &proj_sealed);
                }
            }
        }
        Ok(())
    }

    pub fn read_project_anchor(
        project_id: &str,
    ) -> Result<Option<ProjectHistoryAnchor>, EnforcerError> {
        let val_name = project_anchor_value_name(project_id);
        let mut found: Vec<ProjectHistoryAnchor> = Vec::new();
        let mut corrupted = false;

        let unseal = |bytes: &[u8]| -> Result<ProjectHistoryAnchor, EnforcerError> {
            let plain = Zeroizing::new(dpapi_unprotect(
                bytes,
                "ngx-project-history-anchor",
                project_id.as_bytes(),
            )?);
            serde_json::from_slice::<ProjectHistoryAnchor>(plain.as_ref())
                .map_err(|_| EnforcerError::Tamper("Project history anchor corrupted.".into()))
        };

        if let Some(reg_bytes) = read_registry_bytes(&val_name) {
            match unseal(&reg_bytes) {
                Ok(a) => found.push(a),
                Err(_) => corrupted = true,
            }
        }
        for p in fallback_named_paths(&val_name) {
            if let Ok(bytes) = std::fs::read(&p) {
                if !bytes.is_empty() {
                    match unseal(&bytes) {
                        Ok(a) => found.push(a),
                        Err(_) => corrupted = true,
                    }
                }
            }
        }
        if found.is_empty() {
            if corrupted {
                return Err(EnforcerError::Tamper(
                    "VAULT_PROJECT_ANCHOR_CORRUPTED: Project history anchor failed verification."
                        .into(),
                ));
            }
            return Ok(None);
        }
        let mut best = found.remove(0);
        for a in found {
            if a.max_last_seen_utc_ms > best.max_last_seen_utc_ms {
                best.max_last_seen_utc_ms = a.max_last_seen_utc_ms;
                best.active_vault_id = a.active_vault_id;
            }
            if a.max_unlock_seq > best.max_unlock_seq {
                best.max_unlock_seq = a.max_unlock_seq;
            }
        }
        Ok(Some(best))
    }

    /// Read ALL shadow anchor tiers and compute component-wise maxima (total-order safe!).
    pub fn read_merged_anchor(
        project_id: &str,
        vault_id: &str,
    ) -> Result<Option<MergedAnchorSummary>, EnforcerError> {
        let val_name = registry_anchor_value_name(project_id, vault_id);
        let mut anchors: Vec<RegistryShadowAnchor> = Vec::new();
        let mut corrupted_found = false;

        if let Some(reg_bytes) = read_registry_bytes(&val_name) {
            match unseal_anchor(project_id, vault_id, &reg_bytes) {
                Ok(a) => anchors.push(a),
                Err(_) => corrupted_found = true,
            }
        }

        for p in fallback_anchor_paths(project_id, vault_id) {
            if let Ok(file_bytes) = std::fs::read(&p) {
                if !file_bytes.is_empty() {
                    match unseal_anchor(project_id, vault_id, &file_bytes) {
                        Ok(a) => anchors.push(a),
                        Err(_) => corrupted_found = true,
                    }
                }
            }
        }

        if anchors.is_empty() {
            if corrupted_found {
                return Err(EnforcerError::Tamper(
                    "VAULT_SHADOW_ANCHOR_CORRUPTED: All readable shadow anchors failed DPAPI verification.".into(),
                ));
            }
            return Ok(None);
        }

        let mut max_seq = i64::MIN;
        let mut max_last_seen = i64::MIN;
        let mut max_unlock_seq = i64::MIN;
        let mut highest_hash = String::new();

        for a in anchors {
            if a.project_id != project_id || a.vault_id != vault_id {
                return Err(EnforcerError::Tamper(
                    "VAULT_SHADOW_ANCHOR_MISMATCH: Shadow anchor binding does not match vault.".into(),
                ));
            }
            if a.monotonic_seq > max_seq {
                max_seq = a.monotonic_seq;
                highest_hash = a.state_hash;
            }
            if a.last_seen_utc_ms > max_last_seen {
                max_last_seen = a.last_seen_utc_ms;
            }
            if a.highest_unlock_seq > max_unlock_seq {
                max_unlock_seq = a.highest_unlock_seq;
            }
        }

        Ok(Some(MergedAnchorSummary {
            max_monotonic_seq: max_seq,
            max_last_seen_utc_ms: max_last_seen,
            max_highest_unlock_seq: max_unlock_seq,
            highest_seq_state_hash: highest_hash,
        }))
    }

    pub fn delete_anchor(project_id: &str, vault_id: &str) {
        let names = [
            registry_anchor_value_name(project_id, vault_id),
            project_anchor_value_name(project_id),
        ];
        unsafe {
            let subkey_w = wide(ANCHOR_SUBKEY);
            let mut hkey: HKEY = std::ptr::null_mut();
            if RegOpenKeyExW(HKEY_CURRENT_USER, subkey_w.as_ptr(), 0, KEY_WRITE, &mut hkey) == 0
                && !hkey.is_null()
            {
                for name in &names {
                    let val_w = wide(name);
                    let _ = RegDeleteValueW(hkey, val_w.as_ptr());
                }
                let _ = RegCloseKey(hkey);
            }
        }
        for name in &names {
            for p in fallback_named_paths(name) {
                let _ = std::fs::remove_file(p);
            }
        }
    }
}

#[cfg(not(windows))]
mod reg_anchor {
    use super::*;
    pub fn write_anchor(_: &str, _: &str, _: &RegistryShadowAnchor) -> Result<(), EnforcerError> {
        Ok(())
    }
    pub fn read_project_anchor(_: &str) -> Result<Option<ProjectHistoryAnchor>, EnforcerError> {
        Ok(None)
    }
    pub fn read_merged_anchor(
        _: &str,
        _: &str,
    ) -> Result<Option<MergedAnchorSummary>, EnforcerError> {
        Ok(None)
    }
    pub fn delete_anchor(_: &str, _: &str) {}
}

pub struct LicenseVault {
    conn: Connection,
    project_id: String,
    vault_id: String,
    local_host_anchor: String,
    hmac_key: [u8; 32],
    use_registry_anchor: bool,
}

impl Drop for LicenseVault {
    fn drop(&mut self) {
        self.hmac_key.zeroize();
    }
}

struct ActiveCertRow {
    cert_id: String,
    cert_version: i64,
    license_id: String,
    activation_id: String,
    seat_number: i64,
    seat_role: String,
    hw_fingerprint_hash: String,
    allow_vm: bool,
    cert_sha3_256: String,
    expires_at_ms: Option<i64>,
}

impl LicenseVault {
    /// Open an EXISTING `license-vault.sqlite` without creating a new database or anchor.
    /// Used by CLI `vault-status` so inspecting a mistyped path never creates side effects.
    pub fn open_existing(
        vault_path: &Path,
        project_id: &str,
        use_registry_anchor: bool,
    ) -> Result<Self, EnforcerError> {
        if !vault_path.exists() {
            return Err(EnforcerError::Vault(format!(
                "Vault file does not exist: {:?}",
                vault_path
            )));
        }
        Self::open(vault_path, project_id, None, use_registry_anchor)
    }

    /// Open or atomically initialize an isolated `license-vault.sqlite`.
    pub fn open(
        vault_path: &Path,
        project_id: &str,
        now_ms_override: Option<i64>,
        use_registry_anchor: bool,
    ) -> Result<Self, EnforcerError> {
        if project_id.trim().is_empty() {
            return Err(EnforcerError::Validation("projectId is required.".into()));
        }
        if let Some(parent) = vault_path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| EnforcerError::Vault(format!("Create vault dir failed: {}", e)))?;
        }
        let conn = Connection::open(vault_path)
            .map_err(|e| EnforcerError::Vault(format!("Open license-vault.sqlite failed: {}", e)))?;
        conn.busy_timeout(std::time::Duration::from_millis(5000))
            .map_err(|e| EnforcerError::Vault(format!("Configure SQLite busy_timeout failed: {}", e)))?;
        conn.execute_batch(VAULT_SCHEMA_SQL)
            .map_err(|e| EnforcerError::Vault(format!("Initialize vault schema failed: {}", e)))?;

        let existing: Option<(String, String, String, Vec<u8>)> = conn
            .query_row(
                "SELECT project_id, vault_id, local_host_anchor, hmac_key_dpapi FROM vault_meta WHERE id = 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .optional()
            .map_err(|e| EnforcerError::Vault(format!("Read vault_meta failed: {}", e)))?;

        let (vault_id, local_host_anchor, hmac_key) =
            if let Some((stored_pid, stored_vid, stored_host_anchor, sealed_key)) = existing {
                if stored_pid != project_id {
                    return Err(EnforcerError::Tamper(format!(
                        "Vault belongs to project \"{}\", not \"{}\".",
                        stored_pid, project_id
                    )));
                }
                let key_vec = Zeroizing::new(dpapi_unprotect(
                    &sealed_key,
                    "ngx-vault-hmac-key",
                    format!("{}|{}|{}", stored_pid, stored_vid, stored_host_anchor).as_bytes(),
                )?);
                if key_vec.len() != 32 {
                    return Err(EnforcerError::Tamper("Vault HMAC key corrupted.".into()));
                }
                let mut arr = [0u8; 32];
                arr.copy_from_slice(key_vec.as_ref());
                (stored_vid, stored_host_anchor, arr)
            } else {
                // Project-scoped anchor check: detect full `license-vault.sqlite` deletion & reset!
                if use_registry_anchor {
                    if let Some(prev_proj) = reg_anchor::read_project_anchor(project_id)? {
                        return Err(EnforcerError::Tamper(format!(
                            "VAULT_RESET_DETECTED: license-vault.sqlite was deleted or reset for project \"{}\" (prior vaultId={}, lastSeen={}, maxUnlockSeq={}).",
                            project_id,
                            prev_proj.active_vault_id,
                            prev_proj.max_last_seen_utc_ms,
                            prev_proj.max_unlock_seq
                        )));
                    }
                }

                let now = resolve_now_ms(now_ms_override)?;
                let (host_anchor, _, _) = compute_local_host_hw_anchor();
                let mut vid_bytes = [0u8; 16];
                let mut key = Zeroizing::new([0u8; 32]);
                getrandom::getrandom(&mut vid_bytes)
                    .map_err(|e| EnforcerError::Vault(format!("RNG failed: {}", e)))?;
                getrandom::getrandom(key.as_mut())
                    .map_err(|e| EnforcerError::Vault(format!("RNG failed: {}", e)))?;
                let vid = hex::encode(vid_bytes);
                let sealed_key = dpapi_protect(
                    key.as_ref(),
                    "ngx-vault-hmac-key",
                    format!("{}|{}|{}", project_id, vid, host_anchor).as_bytes(),
                    false,
                )?;

                let vault = Self {
                    conn,
                    project_id: project_id.to_string(),
                    vault_id: vid.clone(),
                    local_host_anchor: host_anchor.clone(),
                    hmac_key: *key,
                    use_registry_anchor,
                };

                let empty_grants = sha3_256_hex(b"");
                vault
                    .conn
                    .execute_batch("BEGIN IMMEDIATE;")
                    .map_err(|e| EnforcerError::Vault(format!("Begin init tx failed: {}", e)))?;

                let init_res = (|| -> Result<String, EnforcerError> {
                    let audit_head = vault.append_audit(
                        "VAULT_INITIALIZED",
                        &serde_json::json!({ "vaultId": vid }),
                        now,
                    )?;
                    let state_hash = vault.compute_state_hash(
                        1,
                        now,
                        0,
                        0,
                        None,
                        &empty_grants,
                        &audit_head,
                    )?;
                    vault
                        .conn
                        .execute(
                            "INSERT INTO vault_meta (id, project_id, vault_id, local_host_anchor, hmac_key_dpapi, monotonic_seq, last_seen_utc_ms, highest_unlock_seq, verified_tag_limit, state_hash, updated_at_ms)
                             VALUES (1, ?1, ?2, ?3, ?4, 1, ?5, 0, 0, ?6, ?5)",
                            params![project_id, vid, host_anchor, sealed_key, now, state_hash],
                        )
                        .map_err(|e| EnforcerError::Vault(format!("Init vault_meta failed: {}", e)))?;
                    Ok(state_hash)
                })();

                match init_res {
                    Ok(state_hash) => {
                        vault
                            .conn
                            .execute_batch("COMMIT; PRAGMA wal_checkpoint(TRUNCATE);")
                            .map_err(|e| {
                                EnforcerError::Vault(format!("Commit init tx failed: {}", e))
                            })?;
                        if use_registry_anchor {
                            let anchor = RegistryShadowAnchor {
                                vault_id: vid,
                                project_id: project_id.to_string(),
                                monotonic_seq: 1,
                                last_seen_utc_ms: now,
                                highest_unlock_seq: 0,
                                verified_tag_limit: 0,
                                state_hash,
                            };
                            reg_anchor::write_anchor(project_id, &vault.vault_id, &anchor)?;
                        }
                        return Ok(vault);
                    }
                    Err(e) => {
                        let _ = vault.conn.execute_batch("ROLLBACK;");
                        return Err(e);
                    }
                }
            };

        Ok(Self {
            conn,
            project_id: project_id.to_string(),
            vault_id,
            local_host_anchor,
            hmac_key,
            use_registry_anchor,
        })
    }

    /// Clean up shadow anchors (restricted to dev/CI unpinned builds in N-API layer).
    pub fn remove_registry_anchor(&self) {
        if self.use_registry_anchor {
            reg_anchor::delete_anchor(&self.project_id, &self.vault_id);
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn compute_state_hash(
        &self,
        monotonic_seq: i64,
        last_seen_utc_ms: i64,
        highest_unlock_seq: i64,
        verified_tag_limit: i64,
        cert: Option<&ActiveCertRow>,
        grants_digest: &str,
        audit_head: &str,
    ) -> Result<String, EnforcerError> {
        let mut mac = <HmacSha3_256 as Mac>::new_from_slice(&self.hmac_key)
            .map_err(|_| EnforcerError::Vault("HMAC init failed.".into()))?;
        mac.update(DOMAIN_SEP_VAULT_STATE.as_bytes());
        let cert_binding = match cert {
            Some(c) => format!(
                "{}|{}|{}|{}|{}|{}|{}",
                c.cert_sha3_256,
                c.cert_version,
                c.license_id,
                c.activation_id,
                c.hw_fingerprint_hash,
                c.allow_vm,
                c.expires_at_ms
                    .map(|v| v.to_string())
                    .unwrap_or_else(|| "none".into())
            ),
            None => "none".to_string(),
        };
        let watermarks_digest = self.current_watermarks_digest()?;
        let canonical = format!(
            "{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}",
            self.project_id,
            self.vault_id,
            self.local_host_anchor,
            monotonic_seq,
            last_seen_utc_ms,
            highest_unlock_seq,
            verified_tag_limit,
            cert_binding,
            grants_digest,
            audit_head,
            watermarks_digest
        );
        mac.update(canonical.as_bytes());
        Ok(hex::encode(mac.finalize().into_bytes()))
    }

    fn current_watermarks_digest(&self) -> Result<String, EnforcerError> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT license_id, max_cert_version, max_unlock_seq
                 FROM license_watermarks ORDER BY license_id ASC",
            )
            .map_err(|e| EnforcerError::Vault(format!("Query license_watermarks failed: {}", e)))?;
        let mut rows = stmt
            .query([])
            .map_err(|e| EnforcerError::Vault(format!("Iter license_watermarks failed: {}", e)))?;
        let mut acc = String::new();
        while let Some(row) = rows
            .next()
            .map_err(|e| EnforcerError::Vault(format!("Read watermark row failed: {}", e)))?
        {
            let lid: String = row.get(0).unwrap_or_default();
            let cv: i64 = row.get(1).unwrap_or(0);
            let us: i64 = row.get(2).unwrap_or(0);
            acc.push_str(&format!("{}|{}|{};", lid, cv, us));
        }
        Ok(sha3_256_hex(acc.as_bytes()))
    }

    fn read_active_cert_row(&self) -> Result<Option<ActiveCertRow>, EnforcerError> {
        self.conn
            .query_row(
                "SELECT cert_id, cert_version, license_id, activation_id, seat_number, seat_role,
                        hw_fingerprint_hash, allow_vm, cert_sha3_256, expires_at_ms
                 FROM active_certificate WHERE id = 1",
                [],
                |r| {
                    Ok(ActiveCertRow {
                        cert_id: r.get(0)?,
                        cert_version: r.get(1)?,
                        license_id: r.get(2)?,
                        activation_id: r.get(3)?,
                        seat_number: r.get(4)?,
                        seat_role: r.get(5)?,
                        hw_fingerprint_hash: r.get(6)?,
                        allow_vm: r.get::<_, i64>(7)? != 0,
                        cert_sha3_256: r.get(8)?,
                        expires_at_ms: r.get(9)?,
                    })
                },
            )
            .optional()
            .map_err(|e| EnforcerError::Vault(format!("Read active_certificate failed: {}", e)))
    }

    fn current_audit_head(&self) -> Result<String, EnforcerError> {
        Ok(self
            .conn
            .query_row(
                "SELECT row_hash FROM vault_audit ORDER BY seq DESC LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| EnforcerError::Vault(format!("Read vault audit head failed: {}", e)))?
            .unwrap_or_else(|| "0".repeat(64)))
    }

    fn current_grants_digest(&self) -> Result<(String, i64), EnforcerError> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT grant_id, unlock_seq, delta_tags, new_tag_limit, token_sha3_256
                 FROM applied_tag_unlocks ORDER BY unlock_seq ASC, grant_id ASC",
            )
            .map_err(|e| EnforcerError::Vault(format!("Query grants failed: {}", e)))?;
        let mut rows = stmt
            .query([])
            .map_err(|e| EnforcerError::Vault(format!("Iter grants failed: {}", e)))?;
        let mut acc = String::new();
        let mut count = 0i64;
        while let Some(row) = rows
            .next()
            .map_err(|e| EnforcerError::Vault(format!("Read grant row failed: {}", e)))?
        {
            let gid: String = row.get(0).unwrap_or_default();
            let seq: i64 = row.get(1).unwrap_or(0);
            let delta: i64 = row.get(2).unwrap_or(0);
            let new_lim: i64 = row.get(3).unwrap_or(0);
            let tok: String = row.get(4).unwrap_or_default();
            acc.push_str(&format!("{}|{}|{}|{}|{};", gid, seq, delta, new_lim, tok));
            count += 1;
        }
        Ok((sha3_256_hex(acc.as_bytes()), count))
    }

    fn append_audit(
        &self,
        event_type: &str,
        details: &Value,
        created_at_ms: i64,
    ) -> Result<String, EnforcerError> {
        let prev_hash = self.current_audit_head()?;
        let details_json = canonicalize_json(details)?;
        let row_hash = sha3_256_hex(
            format!(
                "{}|{}|{}|{}",
                prev_hash, event_type, details_json, created_at_ms
            )
            .as_bytes(),
        );
        self.conn
            .execute(
                "INSERT INTO vault_audit (event_type, details_json, created_at_ms, prev_hash, row_hash)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![event_type, details_json, created_at_ms, prev_hash, row_hash],
            )
            .map_err(|e| EnforcerError::Vault(format!("Insert vault audit failed: {}", e)))?;
        Ok(row_hash)
    }

    /// Inspect and verify vault cryptographic integrity, monotonic rollback state,
    /// clock watermark, and certificate expiry (`expiresAt`).
    pub fn check_integrity_and_clock(
        &self,
        now_ms_override: Option<i64>,
        advance_watermark: bool,
    ) -> Result<VaultStatus, EnforcerError> {
        let now = resolve_now_ms(now_ms_override)?;

        let (m_seq, last_seen, highest_seq, tag_limit, stored_hash): (i64, i64, i64, i64, String) =
            self.conn
                .query_row(
                    "SELECT monotonic_seq, last_seen_utc_ms, highest_unlock_seq, verified_tag_limit, state_hash
                     FROM vault_meta WHERE id = 1",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                )
                .map_err(|e| EnforcerError::Vault(format!("Read vault_meta failed: {}", e)))?;

        let cert_row = self.read_active_cert_row()?;
        let (grants_digest, grant_count) = self.current_grants_digest()?;
        let audit_head = self.current_audit_head()?;

        let expected_hash = self.compute_state_hash(
            m_seq,
            last_seen,
            highest_seq,
            tag_limit,
            cert_row.as_ref(),
            &grants_digest,
            &audit_head,
        )?;

        let mut rollback_detected = false;
        let mut clock_tamper_detected = false;
        let mut tamper_reason: Option<String> = None;

        // 1. Check HMAC state hash (blocks raw SQLite editing & audit log deletion!)
        if !bool::from(stored_hash.as_bytes().ct_eq(expected_hash.as_bytes())) {
            rollback_detected = true;
            tamper_reason = Some(
                "VAULT_STATE_HMAC_MISMATCH: license-vault.sqlite was modified outside the native enforcer."
                    .into(),
            );
        }

        // 2. Check Dual-Tier Shadow Anchor (FAIL-CLOSED on missing or corrupted anchor!)
        let mut effective_last_seen = last_seen;
        if self.use_registry_anchor {
            match reg_anchor::read_merged_anchor(&self.project_id, &self.vault_id) {
                Ok(Some(anchor)) => {
                    if anchor.max_last_seen_utc_ms > effective_last_seen {
                        effective_last_seen = anchor.max_last_seen_utc_ms;
                    }
                    if m_seq < anchor.max_monotonic_seq
                        || highest_seq < anchor.max_highest_unlock_seq
                        || (m_seq == anchor.max_monotonic_seq
                            && !bool::from(
                                stored_hash
                                    .as_bytes()
                                    .ct_eq(anchor.highest_seq_state_hash.as_bytes()),
                            ))
                    {
                        rollback_detected = true;
                        tamper_reason = Some(format!(
                            "VAULT_ROLLBACK_DETECTED: SQLite seq={} is behind OS shadow anchor seq={}.",
                            m_seq, anchor.max_monotonic_seq
                        ));
                    }
                }
                Ok(None) => {
                    #[cfg(windows)]
                    {
                        rollback_detected = true;
                        tamper_reason = Some(
                            "VAULT_SHADOW_ANCHOR_MISSING: OS shadow anchor was deleted (possible rollback attempt)."
                                .into(),
                        );
                    }
                }
                Err(e) => {
                    rollback_detected = true;
                    tamper_reason = Some(e.to_string());
                }
            }
        }

        // 3. Check Monotonic Wall-Clock Watermark (saturating_add blocks overflow!)
        if now.saturating_add(CLOCK_ROLLBACK_TOLERANCE_MS) < effective_last_seen {
            clock_tamper_detected = true;
            let msg = format!(
                "CLOCK_TAMPER_DETECTED: system UTC clock ({}) jumped backward before last verified watermark ({}).",
                now, effective_last_seen
            );
            tamper_reason = Some(match tamper_reason {
                Some(prev) => format!("{} | {}", prev, msg),
                None => msg,
            });
        }

        // 4. Verify Local Host Hardware Anchor & Runtime VM Policy (`allowVm`)
        let (live_host_anchor, live_is_vm, live_hv) = compute_local_host_hw_anchor();
        if !bool::from(
            self.local_host_anchor
                .as_bytes()
                .ct_eq(live_host_anchor.as_bytes()),
        ) {
            rollback_detected = true;
            let msg = "LOCAL_HOST_HW_MISMATCH: Vault was bound to a different physical PC.".to_string();
            tamper_reason = Some(match tamper_reason {
                Some(prev) => format!("{} | {}", prev, msg),
                None => msg,
            });
        }
        let vm_blocked = cert_row
            .as_ref()
            .map(|c| !c.allow_vm && live_is_vm)
            .unwrap_or(false);
        if vm_blocked {
            let msg = format!(
                "VM_NOT_ALLOWED: License prohibits Virtual Machine execution ({}).",
                live_hv
            );
            tamper_reason = Some(match tamper_reason {
                Some(prev) => format!("{} | {}", prev, msg),
                None => msg,
            });
        }

        // 5. Check Certificate Expiry (`expiresAt`) against max(now, effective_last_seen)
        let effective_now = now.max(effective_last_seen);
        let expired = cert_row
            .as_ref()
            .and_then(|c| c.expires_at_ms)
            .map(|exp| effective_now > exp)
            .unwrap_or(false);

        // Advance monotonic watermark cleanly ONLY when healthy and `now > effective_last_seen`
        // (never rolls anchor clock backward within tolerance!).
        let mut final_seq = m_seq;
        let mut final_last_seen = last_seen;
        if advance_watermark
            && !rollback_detected
            && !clock_tamper_detected
            && !vm_blocked
            && now > effective_last_seen
        {
            final_seq = m_seq + 1;
            final_last_seen = now;
            let new_hash = self.compute_state_hash(
                final_seq,
                final_last_seen,
                highest_seq,
                tag_limit,
                cert_row.as_ref(),
                &grants_digest,
                &audit_head,
            )?;
            self.conn
                .execute_batch("BEGIN IMMEDIATE;")
                .map_err(|e| EnforcerError::Vault(format!("Begin watermark tx failed: {}", e)))?;
            let upd = self.conn.execute(
                "UPDATE vault_meta SET monotonic_seq = ?1, last_seen_utc_ms = ?2, state_hash = ?3, updated_at_ms = ?2 WHERE id = 1",
                params![final_seq, final_last_seen, new_hash],
            );
            if let Err(e) = upd {
                let _ = self.conn.execute_batch("ROLLBACK;");
                return Err(EnforcerError::Vault(format!("Advance watermark failed: {}", e)));
            }
            self.conn
                .execute_batch("COMMIT; PRAGMA wal_checkpoint(TRUNCATE);")
                .map_err(|e| EnforcerError::Vault(format!("Commit watermark tx failed: {}", e)))?;

            if self.use_registry_anchor {
                let anchor = RegistryShadowAnchor {
                    vault_id: self.vault_id.clone(),
                    project_id: self.project_id.clone(),
                    monotonic_seq: final_seq,
                    last_seen_utc_ms: final_last_seen,
                    highest_unlock_seq: highest_seq,
                    verified_tag_limit: tag_limit,
                    state_hash: new_hash,
                };
                reg_anchor::write_anchor(&self.project_id, &self.vault_id, &anchor)?;
            }
        }

        let ok = !rollback_detected && !clock_tamper_detected && !vm_blocked && !expired;
        let state = if rollback_detected {
            "TAMPERED_ROLLBACK"
        } else if clock_tamper_detected {
            "CLOCK_TAMPER_DETECTED"
        } else if vm_blocked {
            "VM_NOT_ALLOWED"
        } else if expired {
            "EXPIRED"
        } else if cert_row.is_some() {
            "ACTIVE_VERIFIED"
        } else {
            "UNACTIVATED"
        };

        Ok(VaultStatus {
            ok,
            state: state.to_string(),
            project_id: self.project_id.clone(),
            vault_id: self.vault_id.clone(),
            activated: cert_row.is_some(),
            cert_id: cert_row.as_ref().map(|c| c.cert_id.clone()),
            cert_version: cert_row.as_ref().map(|c| c.cert_version),
            license_id: cert_row.as_ref().map(|c| c.license_id.clone()),
            activation_id: cert_row.as_ref().map(|c| c.activation_id.clone()),
            seat_number: cert_row.as_ref().map(|c| c.seat_number),
            seat_role: cert_row.as_ref().map(|c| c.seat_role.clone()),
            hw_fingerprint_hash: cert_row.as_ref().map(|c| c.hw_fingerprint_hash.clone()),
            expires_at_ms: cert_row.as_ref().and_then(|c| c.expires_at_ms),
            expired,
            verified_tag_limit: tag_limit,
            highest_unlock_seq: highest_seq,
            monotonic_seq: final_seq,
            last_seen_utc_ms: final_last_seen,
            applied_grant_count: grant_count,
            rollback_detected,
            clock_tamper_detected,
            tamper_reason,
        })
    }

    /// Verify a Triple-Hybrid PQC activation certificate (`.ngxlic`) and atomically seal it
    /// into DPAPI + SQLite + shadow anchors with full expiry, `certVersion`, `allowVm`, and
    /// hardware binding checks.
    pub fn install_activation_certificate(
        &self,
        cert_json: &Value,
        vendor_pub: &PublicKeyBundle,
        now_ms_override: Option<i64>,
        expected_hw_fingerprint: Option<&str>,
    ) -> Result<VaultStatus, EnforcerError> {
        self.install_activation_certificate_bound(
            cert_json,
            vendor_pub,
            now_ms_override,
            expected_hw_fingerprint,
            None,
            false,
        )
    }

    /// Strict hardware-bound certificate installation enforcing `localHostAnchor` against either
    /// live native Rust hardware (`self.local_host_anchor`) or an explicit caller-provided anchor.
    pub fn install_activation_certificate_bound(
        &self,
        cert_json: &Value,
        vendor_pub: &PublicKeyBundle,
        now_ms_override: Option<i64>,
        expected_hw_fingerprint: Option<&str>,
        expected_local_host_anchor: Option<&str>,
        require_local_host_anchor: bool,
    ) -> Result<VaultStatus, EnforcerError> {
        let status_before = self.check_integrity_and_clock(now_ms_override, false)?;
        if status_before.rollback_detected || status_before.clock_tamper_detected {
            return Err(EnforcerError::Tamper(
                status_before
                    .tamper_reason
                    .unwrap_or_else(|| "Vault integrity check failed.".into()),
            ));
        }

        let payload = cert_json
            .get("payload")
            .ok_or_else(|| EnforcerError::Validation("Certificate missing payload.".into()))?;
        let sigs_val = cert_json
            .get("signatures")
            .ok_or_else(|| EnforcerError::Validation("Certificate missing signatures.".into()))?;
        let sigs: HybridSignatures = serde_json::from_value(sigs_val.clone())
            .map_err(|_| EnforcerError::Validation("Malformed certificate signatures.".into()))?;

        // 1. Strict Triple-Hybrid PQC signature verification (Ed25519 AND ML-DSA-65 AND SLH-DSA)
        let verify = verify_hybrid_payload(DOMAIN_SEP_LICENSE_CERT, payload, &sigs, vendor_pub);
        if !verify.ok {
            return Err(EnforcerError::Crypto(
                verify
                    .error
                    .unwrap_or_else(|| "Certificate PQC verification failed.".into()),
            ));
        }

        // 2. Schema, project, version, quota, expiry, hardware & VM policy checks
        let schema = payload.get("schema").and_then(|v| v.as_str()).unwrap_or("");
        if schema != LICENSE_CERT_SCHEMA {
            return Err(EnforcerError::Validation(format!(
                "Invalid certificate schema \"{}\".",
                schema
            )));
        }
        let cert_project = payload
            .get("projectId")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if cert_project != self.project_id {
            return Err(EnforcerError::Validation(
                "Certificate projectId does not match this runtime project.".into(),
            ));
        }

        let cert_id = payload
            .get("certId")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| EnforcerError::Validation("Missing certId.".into()))?;
        let cert_version = payload
            .get("certVersion")
            .and_then(|v| v.as_i64())
            .filter(|&v| v >= 1)
            .ok_or_else(|| EnforcerError::Validation("Invalid or missing certVersion.".into()))?;
        let license_id = payload
            .get("licenseId")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| EnforcerError::Validation("Missing licenseId.".into()))?;
        let activation_id = payload
            .get("activationId")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| EnforcerError::Validation("Missing activationId.".into()))?;
        let seat_number = payload
            .get("seatNumber")
            .and_then(|v| v.as_i64())
            .filter(|&s| s >= 1)
            .unwrap_or(1);
        let seat_role = payload
            .get("seatRole")
            .and_then(|v| v.as_str())
            .unwrap_or("single");
        let eff_tag_limit = payload
            .get("effectiveTagLimit")
            .and_then(|v| v.as_i64())
            .filter(|&v| v > 0 && v <= MAX_TAG_LIMIT)
            .ok_or_else(|| {
                EnforcerError::Validation("Invalid or out-of-range effectiveTagLimit.".into())
            })?;
        let eff_unlock_seq = payload
            .get("effectiveUnlockSeq")
            .and_then(|v| v.as_i64())
            .filter(|&v| v >= 0)
            .unwrap_or(0);
        let hw_fp = payload
            .get("hwFingerprintHash")
            .and_then(|v| v.as_str())
            .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
            .ok_or_else(|| {
                EnforcerError::Validation(
                    "Certificate missing valid 64-hex hwFingerprintHash.".into(),
                )
            })?;
        let allow_vm = payload
            .get("allowVm")
            .and_then(|v| v.as_bool())
            .unwrap_or(true);

        // Enforce hardware binding when expected host fingerprint is provided
        if let Some(expected_fp) = expected_hw_fingerprint.filter(|s| !s.trim().is_empty()) {
            if expected_fp.len() != hw_fp.len()
                || !bool::from(expected_fp.as_bytes().ct_eq(hw_fp.as_bytes()))
            {
                return Err(EnforcerError::Tamper(
                    "HARDWARE_BINDING_MISMATCH: Certificate hwFingerprintHash does not match this PC."
                        .into(),
                ));
            }
        }
        // Enforce client-verifiable `localHostAnchor` hardware binding (blocks offline cross-PC `.ngxlic` cloning!)
        let cert_local_anchor = payload
            .get("localHostAnchor")
            .and_then(|v| v.as_str())
            .map(|s| s.trim())
            .filter(|s| !s.is_empty());
        if require_local_host_anchor || expected_local_host_anchor.is_some() {
            let expected_anchor = expected_local_host_anchor
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .unwrap_or(self.local_host_anchor.as_str());
            match cert_local_anchor {
                Some(actual_anchor) => {
                    if actual_anchor.len() != 64
                        || !actual_anchor.bytes().all(|b| b.is_ascii_hexdigit())
                        || expected_anchor.len() != actual_anchor.len()
                        || !bool::from(expected_anchor.as_bytes().ct_eq(actual_anchor.as_bytes()))
                    {
                        return Err(EnforcerError::Tamper(
                            "HARDWARE_BINDING_MISMATCH: Certificate localHostAnchor does not match this PC hardware."
                                .into(),
                        ));
                    }
                }
                None if require_local_host_anchor => {
                    return Err(EnforcerError::Tamper(
                        "HARDWARE_BINDING_MISSING: Activation certificate missing required localHostAnchor hardware claim."
                            .into(),
                    ));
                }
                None => {}
            }
        }
        // Enforce VM policy against live native hardware collector
        if !allow_vm {
            let local_hw = ngx_hw_collector::collect_native_hardware();
            if local_hw.is_vm {
                return Err(EnforcerError::Tamper(format!(
                    "VM_NOT_ALLOWED: Certificate prohibits Virtual Machine execution ({}).",
                    local_hw.hypervisor
                )));
            }
        }

        // Strict ISO-8601 expiresAt parsing & enforcement
        let now = resolve_now_ms(now_ms_override)?;
        let effective_now = now.max(status_before.last_seen_utc_ms);
        let expires_at_ms = match payload.get("expiresAt") {
            None | Some(Value::Null) => None,
            Some(Value::String(s)) if !s.trim().is_empty() => {
                let parsed = parse_iso8601_utc_ms(s)?;
                if effective_now > parsed {
                    return Err(EnforcerError::Validation(format!(
                        "LICENSE_EXPIRED: Activation certificate expired at {}.",
                        s
                    )));
                }
                Some(parsed)
            }
            _ => {
                return Err(EnforcerError::Validation(
                    "Certificate expiresAt must be an ISO-8601 timestamp or null.".into(),
                ));
            }
        };

        // Monotonic certVersion downgrade check & cross-license isolation!
        let existing_cert = self.read_active_cert_row()?;
        let same_license = existing_cert
            .as_ref()
            .map(|c| c.license_id == license_id && c.activation_id == activation_id)
            .unwrap_or(false);
        if let Some(ref prev) = existing_cert {
            if same_license && cert_version < prev.cert_version {
                return Err(EnforcerError::Tamper(format!(
                    "CERT_VERSION_DOWNGRADE: Incoming certVersion={} is older than installed certVersion={}.",
                    cert_version, prev.cert_version
                )));
            }
        }
        // Persistent per-license watermark prevents certVersion downgrade across license switches (A -> B -> older A).
        let prev_license_watermark: Option<i64> = self
            .conn
            .query_row(
                "SELECT max_cert_version FROM license_watermarks WHERE license_id = ?1",
                params![license_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| EnforcerError::Vault(format!("Read license_watermarks failed: {}", e)))?;
        if let Some(max_seen_cv) = prev_license_watermark {
            if cert_version < max_seen_cv {
                return Err(EnforcerError::Tamper(format!(
                    "CERT_VERSION_DOWNGRADE: Incoming certVersion={} is older than prior watermark certVersion={} for license {}.",
                    cert_version, max_seen_cv, license_id
                )));
            }
        }

        let cert_sha3 = sha3_256_hex(
            canonicalize_json(&serde_json::json!({
                "payload": payload,
                "signatures": sigs_val,
            }))?
            .as_bytes(),
        );

        let cert_bytes = Zeroizing::new(canonicalize_json(cert_json)?.into_bytes());
        let cert_dpapi = dpapi_protect(
            cert_bytes.as_ref(),
            "ngx-vault-active-cert",
            format!("{}|{}", self.project_id, self.vault_id).as_bytes(),
            false,
        )?;

        // Never carry over tag limits or unlock seqs from a DIFFERENT license!
        let new_tag_limit = if same_license {
            eff_tag_limit.max(status_before.verified_tag_limit)
        } else {
            eff_tag_limit
        };
        let new_unlock_seq = if same_license {
            eff_unlock_seq.max(status_before.highest_unlock_seq)
        } else {
            eff_unlock_seq
        };
        let new_mono = status_before.monotonic_seq + 1;
        let new_last_seen = effective_now;

        let next_cert_row = ActiveCertRow {
            cert_id: cert_id.to_string(),
            cert_version,
            license_id: license_id.to_string(),
            activation_id: activation_id.to_string(),
            seat_number,
            seat_role: seat_role.to_string(),
            hw_fingerprint_hash: hw_fp.to_string(),
            allow_vm,
            cert_sha3_256: cert_sha3.clone(),
            expires_at_ms,
        };

        self.conn
            .execute_batch("BEGIN IMMEDIATE;")
            .map_err(|e| EnforcerError::Vault(format!("Begin cert tx failed: {}", e)))?;

        let tx_res = (|| -> Result<String, EnforcerError> {
            // If switching to a different license, clear prior license's applied unlocks
            if existing_cert.is_some() && !same_license {
                self.conn
                    .execute("DELETE FROM applied_tag_unlocks", [])
                    .map_err(|e| {
                        EnforcerError::Vault(format!("Clear prior license unlocks failed: {}", e))
                    })?;
            }

            self.conn
                .execute(
                    "INSERT OR REPLACE INTO active_certificate
                     (id, cert_id, cert_version, license_id, activation_id, project_id, seat_number, seat_role,
                      effective_tag_limit, effective_unlock_seq, hw_fingerprint_hash, allow_vm,
                      cert_sha3_256, expires_at_ms, cert_dpapi, installed_at_ms)
                     VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
                    params![
                        cert_id,
                        cert_version,
                        license_id,
                        activation_id,
                        self.project_id,
                        seat_number,
                        seat_role,
                        eff_tag_limit,
                        eff_unlock_seq,
                        hw_fp,
                        if allow_vm { 1i64 } else { 0i64 },
                        cert_sha3,
                        expires_at_ms,
                        cert_dpapi,
                        new_last_seen
                    ],
                )
                .map_err(|e| EnforcerError::Vault(format!("Persist certificate failed: {}", e)))?;

            self.conn
                .execute(
                    "INSERT INTO license_watermarks (license_id, max_cert_version, max_unlock_seq, updated_at_ms)
                     VALUES (?1, ?2, ?3, ?4)
                     ON CONFLICT(license_id) DO UPDATE SET
                       max_cert_version = MAX(max_cert_version, excluded.max_cert_version),
                       max_unlock_seq = MAX(max_unlock_seq, excluded.max_unlock_seq),
                       updated_at_ms = excluded.updated_at_ms",
                    params![license_id, cert_version, new_unlock_seq, new_last_seen],
                )
                .map_err(|e| EnforcerError::Vault(format!("Upsert license_watermarks failed: {}", e)))?;

            let audit_head = self.append_audit(
                "CERT_INSTALLED",
                &serde_json::json!({
                    "certId": cert_id,
                    "certVersion": cert_version,
                    "activationId": activation_id,
                    "seatNumber": seat_number,
                    "seatRole": seat_role,
                    "effectiveTagLimit": new_tag_limit,
                    "expiresAtMs": expires_at_ms,
                }),
                new_last_seen,
            )?;

            let (grants_digest, _) = self.current_grants_digest()?;
            let new_state_hash = self.compute_state_hash(
                new_mono,
                new_last_seen,
                new_unlock_seq,
                new_tag_limit,
                Some(&next_cert_row),
                &grants_digest,
                &audit_head,
            )?;

            self.conn
                .execute(
                    "UPDATE vault_meta
                     SET monotonic_seq = ?1, last_seen_utc_ms = ?2, highest_unlock_seq = ?3,
                         verified_tag_limit = ?4, state_hash = ?5, updated_at_ms = ?2
                     WHERE id = 1",
                    params![
                        new_mono,
                        new_last_seen,
                        new_unlock_seq,
                        new_tag_limit,
                        new_state_hash
                    ],
                )
                .map_err(|e| EnforcerError::Vault(format!("Update vault_meta failed: {}", e)))?;

            Ok(new_state_hash)
        })();

        let new_state_hash = match tx_res {
            Ok(h) => {
                self.conn
                    .execute_batch("COMMIT; PRAGMA wal_checkpoint(TRUNCATE);")
                    .map_err(|e| EnforcerError::Vault(format!("Commit cert tx failed: {}", e)))?;
                h
            }
            Err(e) => {
                let _ = self.conn.execute_batch("ROLLBACK;");
                return Err(e);
            }
        };

        if self.use_registry_anchor {
            let anchor = RegistryShadowAnchor {
                vault_id: self.vault_id.clone(),
                project_id: self.project_id.clone(),
                monotonic_seq: new_mono,
                last_seen_utc_ms: new_last_seen,
                highest_unlock_seq: new_unlock_seq,
                verified_tag_limit: new_tag_limit,
                state_hash: new_state_hash,
            };
            reg_anchor::write_anchor(&self.project_id, &self.vault_id, &anchor)?;
        }

        self.check_integrity_and_clock(Some(new_last_seen), false)
    }

    /// Apply a Triple-Hybrid PQC signed offline Tag Limit Unlock Token (`NGX-PQC-QUOTA-V2...`)
    /// atomically with strict one-time `grantId` replay prevention, strict `unlockSeq > highest_unlock_seq`
    /// monotonicity (blocks double-crediting), `expiresAt` check, and allowlisted `scope` binding.
    pub fn apply_tag_unlock_token(
        &self,
        raw_token: &str,
        vendor_pub: &PublicKeyBundle,
        applied_by: &str,
        now_ms_override: Option<i64>,
    ) -> Result<AppliedUnlockReceipt, EnforcerError> {
        let status = self.check_integrity_and_clock(now_ms_override, false)?;
        if !status.ok {
            if status.expired {
                return Err(EnforcerError::Validation(
                    "LICENSE_EXPIRED: Cannot apply Tag Limit Unlock to an expired license.".into(),
                ));
            }
            return Err(EnforcerError::Tamper(
                status
                    .tamper_reason
                    .unwrap_or_else(|| "Vault integrity check failed.".into()),
            ));
        }
        if !status.activated {
            return Err(EnforcerError::Validation(
                "Cannot apply Tag Limit Unlock before device is activated.".into(),
            ));
        }

        let token_bundle = decode_opaque_quota_token(raw_token)?;
        let payload = token_bundle
            .get("payload")
            .ok_or_else(|| EnforcerError::Validation("Quota token missing payload.".into()))?;
        let sigs_val = token_bundle
            .get("signatures")
            .ok_or_else(|| EnforcerError::Validation("Quota token missing signatures.".into()))?;
        let sigs: HybridSignatures = serde_json::from_value(sigs_val.clone())
            .map_err(|_| EnforcerError::Validation("Malformed quota token signatures.".into()))?;

        // 1. Verify Triple-Hybrid PQC signatures with TAG_UNLOCK domain separation!
        let verify = verify_hybrid_payload(DOMAIN_SEP_TAG_UNLOCK, payload, &sigs, vendor_pub);
        if !verify.ok {
            return Err(EnforcerError::Crypto(
                verify
                    .error
                    .unwrap_or_else(|| "Tag unlock PQC signature verification failed.".into()),
            ));
        }

        // 2. Validate schema, projectId, licenseId, strict allowlisted scope, and expiresAt
        if payload.get("schema").and_then(|v| v.as_str()) != Some(TAG_UNLOCK_SCHEMA) {
            return Err(EnforcerError::Validation("Invalid tag unlock schema.".into()));
        }
        if payload.get("projectId").and_then(|v| v.as_str()) != Some(self.project_id.as_str()) {
            return Err(EnforcerError::Validation(
                "Tag unlock token belongs to a different SCADA project.".into(),
            ));
        }
        if payload.get("licenseId").and_then(|v| v.as_str()) != status.license_id.as_deref() {
            return Err(EnforcerError::Validation(
                "Tag unlock token belongs to a different install license.".into(),
            ));
        }

        let scope = payload
            .get("scope")
            .and_then(|v| v.as_str())
            .ok_or_else(|| EnforcerError::Validation("Missing tag unlock scope.".into()))?;
        match scope {
            "license_all_seats" => {}
            "single_seat" => {
                let target_act = payload.get("targetActivationId").and_then(|v| v.as_str());
                if target_act != status.activation_id.as_deref() {
                    return Err(EnforcerError::Validation(
                        "Single-seat tag unlock token is bound to a different PC seat.".into(),
                    ));
                }
            }
            other => {
                return Err(EnforcerError::Validation(format!(
                    "Unsupported tag unlock scope \"{}\".",
                    other
                )));
            }
        }

        let now = resolve_now_ms(now_ms_override)?;
        let new_last_seen = now.max(status.last_seen_utc_ms);
        match payload.get("expiresAt") {
            None | Some(Value::Null) => {}
            Some(Value::String(s)) if !s.trim().is_empty() => {
                let exp_ms = parse_iso8601_utc_ms(s)?;
                if new_last_seen > exp_ms {
                    return Err(EnforcerError::Validation(format!(
                        "TAG_UNLOCK_EXPIRED: Offline quota unlock token expired at {}.",
                        s
                    )));
                }
            }
            _ => {
                return Err(EnforcerError::Validation(
                    "Tag unlock expiresAt must be an ISO-8601 timestamp or null.".into(),
                ));
            }
        }

        let grant_id = payload
            .get("grantId")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| EnforcerError::Validation("Missing grantId.".into()))?;
        let unlock_id = payload
            .get("unlockId")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| EnforcerError::Validation("Missing unlockId.".into()))?;
        let unlock_seq = payload
            .get("unlockSeq")
            .and_then(|v| v.as_i64())
            .filter(|&s| s > 0)
            .ok_or_else(|| EnforcerError::Validation("Invalid or missing unlockSeq.".into()))?;
        let delta_tags = payload
            .get("deltaTags")
            .and_then(|v| v.as_i64())
            .filter(|&d| d > 0 && d <= MAX_TAG_LIMIT)
            .ok_or_else(|| EnforcerError::Validation("Invalid or out-of-range deltaTags.".into()))?;
        let grant_new_limit = payload
            .get("newTagLimit")
            .and_then(|v| v.as_i64())
            .filter(|&n| n > 0 && n <= MAX_TAG_LIMIT)
            .ok_or_else(|| {
                EnforcerError::Validation("Invalid or out-of-range newTagLimit.".into())
            })?;

        // 3. One-time replay AND monotonic unlockSeq guard (blocks double-crediting!)
        let already: Option<(String, i64)> = self
            .conn
            .query_row(
                "SELECT applied_by, applied_at_ms FROM applied_tag_unlocks WHERE grant_id = ?1 OR unlock_id = ?2",
                params![grant_id, unlock_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| EnforcerError::Vault(format!("Check replay failed: {}", e)))?;
        if let Some((prev_actor, prev_ts)) = already {
            return Err(EnforcerError::AlreadyUsed(format!(
                "ALREADY_USED: Tag unlock grant \"{}\" was already applied by \"{}\" at {}.",
                grant_id, prev_actor, prev_ts
            )));
        }
        if unlock_seq <= status.highest_unlock_seq {
            return Err(EnforcerError::AlreadyUsed(format!(
                "ALREADY_USED: Unlock sequence #{} is already incorporated (vault highestUnlockSeq={}).",
                unlock_seq, status.highest_unlock_seq
            )));
        }

        let prev_limit = status.verified_tag_limit;
        let sum_limit = prev_limit
            .checked_add(delta_tags)
            .ok_or_else(|| EnforcerError::Validation("Tag limit integer overflow.".into()))?;
        let new_limit = sum_limit.max(grant_new_limit);
        if new_limit > MAX_TAG_LIMIT {
            return Err(EnforcerError::Validation(format!(
                "Resulting tag limit ({}) exceeds maximum cap ({}).",
                new_limit, MAX_TAG_LIMIT
            )));
        }

        let new_highest_seq = unlock_seq;
        let new_mono = status.monotonic_seq + 1;
        let token_sha3 = sha3_256_hex(raw_token.trim().as_bytes());
        let grant_bytes = Zeroizing::new(canonicalize_json(&token_bundle)?.into_bytes());
        let grant_dpapi = dpapi_protect(
            grant_bytes.as_ref(),
            "ngx-vault-tag-unlock",
            format!("{}|{}|{}", self.project_id, self.vault_id, grant_id).as_bytes(),
            false,
        )?;

        let active_cert = self.read_active_cert_row()?;

        self.conn
            .execute_batch("BEGIN IMMEDIATE;")
            .map_err(|e| EnforcerError::Vault(format!("Begin unlock tx failed: {}", e)))?;

        let tx_res = (|| -> Result<String, EnforcerError> {
            self.conn
                .execute(
                    "INSERT INTO applied_tag_unlocks
                     (grant_id, unlock_id, unlock_seq, delta_tags, new_tag_limit, applied_by, applied_at_ms, token_sha3_256, grant_dpapi)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                    params![
                        grant_id,
                        unlock_id,
                        unlock_seq,
                        delta_tags,
                        new_limit,
                        applied_by,
                        new_last_seen,
                        token_sha3,
                        grant_dpapi
                    ],
                )
                .map_err(|e| EnforcerError::Vault(format!("Insert tag unlock failed: {}", e)))?;

            if let Some(ref c) = active_cert {
                self.conn
                    .execute(
                        "INSERT INTO license_watermarks (license_id, max_cert_version, max_unlock_seq, updated_at_ms)
                         VALUES (?1, ?2, ?3, ?4)
                         ON CONFLICT(license_id) DO UPDATE SET
                           max_cert_version = MAX(max_cert_version, excluded.max_cert_version),
                           max_unlock_seq = MAX(max_unlock_seq, excluded.max_unlock_seq),
                           updated_at_ms = excluded.updated_at_ms",
                        params![&c.license_id, c.cert_version, new_highest_seq, new_last_seen],
                    )
                    .map_err(|e| EnforcerError::Vault(format!("Update license_watermarks failed: {}", e)))?;
            }

            let audit_head = self.append_audit(
                "TAG_UNLOCK_APPLIED",
                &serde_json::json!({
                    "grantId": grant_id,
                    "unlockSeq": unlock_seq,
                    "previousTagLimit": prev_limit,
                    "deltaTags": delta_tags,
                    "newTagLimit": new_limit,
                    "appliedBy": applied_by
                }),
                new_last_seen,
            )?;

            let (grants_digest, _) = self.current_grants_digest()?;
            let new_state_hash = self.compute_state_hash(
                new_mono,
                new_last_seen,
                new_highest_seq,
                new_limit,
                active_cert.as_ref(),
                &grants_digest,
                &audit_head,
            )?;

            self.conn
                .execute(
                    "UPDATE vault_meta
                     SET monotonic_seq = ?1, last_seen_utc_ms = ?2, highest_unlock_seq = ?3,
                         verified_tag_limit = ?4, state_hash = ?5, updated_at_ms = ?2
                     WHERE id = 1",
                    params![
                        new_mono,
                        new_last_seen,
                        new_highest_seq,
                        new_limit,
                        new_state_hash
                    ],
                )
                .map_err(|e| EnforcerError::Vault(format!("Update vault_meta failed: {}", e)))?;

            Ok(new_state_hash)
        })();

        let new_state_hash = match tx_res {
            Ok(h) => {
                self.conn
                    .execute_batch("COMMIT; PRAGMA wal_checkpoint(TRUNCATE);")
                    .map_err(|e| EnforcerError::Vault(format!("Commit unlock tx failed: {}", e)))?;
                h
            }
            Err(e) => {
                let _ = self.conn.execute_batch("ROLLBACK;");
                return Err(e);
            }
        };

        if self.use_registry_anchor {
            let anchor = RegistryShadowAnchor {
                vault_id: self.vault_id.clone(),
                project_id: self.project_id.clone(),
                monotonic_seq: new_mono,
                last_seen_utc_ms: new_last_seen,
                highest_unlock_seq: new_highest_seq,
                verified_tag_limit: new_limit,
                state_hash: new_state_hash,
            };
            reg_anchor::write_anchor(&self.project_id, &self.vault_id, &anchor)?;
        }

        Ok(AppliedUnlockReceipt {
            grant_id: grant_id.to_string(),
            unlock_id: unlock_id.to_string(),
            unlock_seq,
            previous_tag_limit: prev_limit,
            delta_tags,
            new_tag_limit: new_limit,
            applied_by: applied_by.to_string(),
            applied_at_ms: new_last_seen,
        })
    }
}
