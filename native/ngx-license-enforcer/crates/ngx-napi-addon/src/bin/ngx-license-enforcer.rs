//! Standalone Compiled CLI for MERGE AI SCADA Native Rust License Enforcer (`ngx-license-enforcer.exe`).

use std::env;
use std::fs;
use std::path::Path;
use std::process::ExitCode;

use serde_json::{json, Value};

use ngx_hw_collector::collect_native_hardware;
use ngx_pqc_enforcer::bundle::{
    peek_bundle_signing_key_id, peek_installed_signing_key_id, verify_bundle_bytes,
    verify_installed_runtime_integrity,
};
use ngx_pqc_enforcer::constants::{
    DOMAIN_SEP_LICENSE_CERT, KEM_ALGORITHMS_WITH_HQC, PQC_SUITE_NAME, SIG_ALGORITHMS,
};
use ngx_pqc_enforcer::embedded_keys::{embedded_tls_spki_pins, embedded_vendor_public_keys};
use ngx_pqc_enforcer::pqc_kem::hqc192_keygen;
use ngx_pqc_enforcer::pqc_sig::{
    resolve_trusted_vendor_key, verify_hybrid_payload, HybridSignatures, PublicKeyBundle,
};
use ngx_pqc_enforcer::vault::LicenseVault;

fn load_vendor_key_arg(path_opt: Option<&str>, key_id_hint: Option<&str>) -> Result<PublicKeyBundle, String> {
    let caller_key = match path_opt {
        Some(p) => Some(
            serde_json::from_str::<PublicKeyBundle>(
                &fs::read_to_string(p).map_err(|e| e.to_string())?,
            )
            .map_err(|e| e.to_string())?,
        ),
        None => None,
    };
    resolve_trusted_vendor_key(caller_key.as_ref(), key_id_hint).map_err(|e| e.to_string())
}

fn run() -> Result<Value, String> {
    let args: Vec<String> = env::args().skip(1).collect();
    let cmd = args.first().map(|s| s.as_str()).unwrap_or("info");

    match cmd {
        "info" => Ok(json!({
            "binary": "ngx-license-enforcer",
            "version": env!("CARGO_PKG_VERSION"),
            "suite": PQC_SUITE_NAME,
            "sigAlgorithms": SIG_ALGORITHMS,
            "kemAlgorithms": KEM_ALGORITHMS_WITH_HQC,
            "embeddedVendorKeys": embedded_vendor_public_keys().len(),
            "embeddedTlsSpkiPins": embedded_tls_spki_pins().len(),
        })),
        "collect-hw" => {
            let hw = collect_native_hardware();
            serde_json::to_value(hw).map_err(|e| e.to_string())
        }
        "hqc-keygen" => {
            let (pub_b64, priv_b64) = hqc192_keygen().map_err(|e| e.to_string())?;
            Ok(json!({ "algorithm": "hqc-192", "publicB64": pub_b64, "privateB64": priv_b64 }))
        }
        "verify-cert" => {
            if args.len() < 2 {
                return Err("Usage: ngx-license-enforcer verify-cert <cert.ngxlic> [vendor-pub.json]".into());
            }
            let cert: Value = serde_json::from_str(
                &fs::read_to_string(&args[1]).map_err(|e| e.to_string())?,
            )
            .map_err(|e| e.to_string())?;
            let payload = cert.get("payload").ok_or("Missing payload")?;
            let sigs: HybridSignatures =
                serde_json::from_value(cert.get("signatures").cloned().ok_or("Missing signatures")?)
                    .map_err(|e| e.to_string())?;
            let pub_b = load_vendor_key_arg(args.get(2).map(|s| s.as_str()), Some(&sigs.key_id))?;
            let res = verify_hybrid_payload(DOMAIN_SEP_LICENSE_CERT, payload, &sigs, &pub_b);
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "verify-bundle" => {
            if args.len() < 2 {
                return Err("Usage: ngx-license-enforcer verify-bundle <file.ngxbundle> [vendor-pub.json]".into());
            }
            let bytes = fs::read(&args[1]).map_err(|e| e.to_string())?;
            let key_hint = peek_bundle_signing_key_id(&bytes);
            let pub_b = load_vendor_key_arg(args.get(2).map(|s| s.as_str()), key_hint.as_deref())?;
            let (signed, _) = verify_bundle_bytes(&bytes, &pub_b).map_err(|e| e.to_string())?;
            Ok(json!({
                "ok": true,
                "projectId": signed.payload.project_id,
                "projectName": signed.payload.project_name,
                "buildId": signed.payload.build_id,
                "fileCount": signed.payload.file_count,
            }))
        }
        "verify-installed" => {
            if args.len() < 2 {
                return Err("Usage: ngx-license-enforcer verify-installed <install-dir> [vendor-pub.json]".into());
            }
            let install_path = Path::new(&args[1]);
            let key_hint = peek_installed_signing_key_id(install_path);
            let pub_b = load_vendor_key_arg(args.get(2).map(|s| s.as_str()), key_hint.as_deref())?;
            let report =
                verify_installed_runtime_integrity(install_path, &pub_b)
                    .map_err(|e| e.to_string())?;
            serde_json::to_value(report).map_err(|e| e.to_string())
        }
        "vault-status" => {
            if args.len() < 3 {
                return Err("Usage: ngx-license-enforcer vault-status <vault.sqlite> <project-id>".into());
            }
            // Strictly read-only existing vault check (NEVER creates a new DB or OS anchor!)
            let vault = LicenseVault::open_existing(Path::new(&args[1]), &args[2], true)
                .map_err(|e| e.to_string())?;
            let status = vault
                .check_integrity_and_clock(None, false)
                .map_err(|e| e.to_string())?;
            serde_json::to_value(status).map_err(|e| e.to_string())
        }
        other => Err(format!("Unknown subcommand \"{}\".", other)),
    }
}

fn main() -> ExitCode {
    match run() {
        Ok(val) => {
            println!("{}", serde_json::to_string_pretty(&val).unwrap_or_default());
            if val.get("ok").and_then(|v| v.as_bool()) == Some(false) {
                ExitCode::from(2)
            } else {
                ExitCode::SUCCESS
            }
        }
        Err(err) => {
            eprintln!("{}", json!({ "ok": false, "error": err }));
            ExitCode::FAILURE
        }
    }
}
