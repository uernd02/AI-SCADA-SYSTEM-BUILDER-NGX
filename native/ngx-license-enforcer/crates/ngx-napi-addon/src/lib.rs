//! Native Compiled Node.js N-API Addon (`ngx-license-enforcer.win32-x64-msvc.node`).
//!
//! Hardened Security Boundaries:
//! - Every N-API callback wraps execution in `std::panic::catch_unwind` (zero panic-across-FFI UB)
//! - When compiled with pinned Vendor Public Keys (`NGX_VENDOR_PUBLIC_KEYS_JSON`):
//!   * Strictly enforces embedded vendor keys (caller-supplied key substitution blocked!)
//!   * Locks `nowMs = None` (real OS clock only) and `useRegistryAnchor = true`
//!   * Disables `vaultCleanupAnchorJson` (`FORBIDDEN`)
//! - Zeroizes decoded secret byte buffers via `Zeroizing`

mod napi_raw;

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::Path;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde::Deserialize;
use serde_json::{json, Value};
use zeroize::Zeroizing;

use napi_raw::{
    create_js_string, export_fn, get_arg_string, init_napi_table, napi_callback_info, napi_env,
    napi_value, throw_js_error,
};
use ngx_hw_collector::{
    build_hardware_profile, collect_native_hardware, score_hardware_match, HashedHardwareSignals,
    RawHardwareSignals,
};
use ngx_pqc_enforcer::bundle::{
    peek_bundle_signing_key_id, peek_installed_signing_key_id, seal_runtime_bundle_from_dir,
    verify_bundle_bytes, verify_installed_runtime_integrity,
};
use ngx_pqc_enforcer::canonical::{decode_opaque_quota_token, validate_formatted_pin_key};
use ngx_pqc_enforcer::constants::{KEM_ALGORITHMS_WITH_HQC, PQC_SUITE_NAME, SIG_ALGORITHMS};
use ngx_pqc_enforcer::dpapi::{dpapi_protect, dpapi_unprotect};
use ngx_pqc_enforcer::embedded_keys::{embedded_tls_spki_pins, embedded_vendor_public_keys};
use ngx_pqc_enforcer::pqc_kem::{
    hqc192_decapsulate, hqc192_encapsulate, hqc192_keygen, open_hybrid_kem_envelope,
    seal_hybrid_kem_envelope, HybridKemEnvelope, RecipientKemPrivateKeys, RecipientKemPublicKeys,
};
use ngx_pqc_enforcer::pqc_sig::{
    generate_hybrid_pqc_key_bundle, resolve_trusted_vendor_key, sign_hybrid_payload,
    verify_hybrid_payload, HybridSignatures, PrivateKeyBundle, PublicKeyBundle,
};
use ngx_pqc_enforcer::tls_pin::{compute_cert_spki_sha256, format_spki_pin, pinned_https_request};
use ngx_pqc_enforcer::vault::LicenseVault;

fn is_pinned_production_build() -> bool {
    !embedded_vendor_public_keys().is_empty()
}

unsafe fn run_json_handler<F>(env: napi_env, info: napi_callback_info, handler: F) -> napi_value
where
    F: FnOnce(String) -> Result<Value, String>,
{
    let arg = match get_arg_string(env, info) {
        Ok(s) => s,
        Err(e) => return throw_js_error(env, "INVALID_ARG", &e),
    };
    let caught = catch_unwind(AssertUnwindSafe(|| handler(arg)));
    match caught {
        Ok(Ok(val)) => match serde_json::to_string(&val) {
            Ok(s) => create_js_string(env, &s),
            Err(e) => throw_js_error(env, "SERIALIZE_ERROR", &e.to_string()),
        },
        Ok(Err(e)) => {
            let code = e.split(':').next().unwrap_or("ENFORCER_ERROR").trim();
            throw_js_error(env, code, &e)
        }
        Err(_) => throw_js_error(
            env,
            "NATIVE_PANIC",
            "Internal panic caught safely inside native enforcer.",
        ),
    }
}

unsafe extern "C" fn fn_get_info(env: napi_env, info: napi_callback_info) -> napi_value {
    run_json_handler(env, info, |_| {
        let embedded = embedded_vendor_public_keys();
        Ok(json!({
            "addon": "ngx-license-enforcer",
            "version": env!("CARGO_PKG_VERSION"),
            "suite": PQC_SUITE_NAME,
            "sigAlgorithms": SIG_ALGORITHMS,
            "kemAlgorithms": KEM_ALGORITHMS_WITH_HQC,
            "nativeHqc192": true,
            "pinnedProductionBuild": !embedded.is_empty(),
            "embeddedVendorKeys": embedded.iter().map(|k| json!({
                "keyId": k.key_id,
                "publicFingerprint": k.public_fingerprint,
            })).collect::<Vec<_>>(),
            "embeddedTlsSpkiPins": embedded_tls_spki_pins(),
            "platform": std::env::consts::OS,
            "arch": std::env::consts::ARCH,
        }))
    })
}

unsafe extern "C" fn fn_collect_hw(env: napi_env, info: napi_callback_info) -> napi_value {
    run_json_handler(env, info, |_| {
        let raw = collect_native_hardware();
        serde_json::to_value(raw).map_err(|e| e.to_string())
    })
}

unsafe extern "C" fn fn_build_hw_profile(env: napi_env, info: napi_callback_info) -> napi_value {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Req {
        raw_hw: RawHardwareSignals,
        pepper: String,
    }
    run_json_handler(env, info, |arg| {
        let req: Req = serde_json::from_str(&arg).map_err(|e| format!("VALIDATION_ERROR: {}", e))?;
        let prof = build_hardware_profile(&req.raw_hw, req.pepper.as_bytes())
            .map_err(|e| format!("HW_ERROR: {}", e))?;
        serde_json::to_value(prof).map_err(|e| e.to_string())
    })
}

unsafe extern "C" fn fn_score_hw_match(env: napi_env, info: napi_callback_info) -> napi_value {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Req {
        stored: HashedHardwareSignals,
        incoming: HashedHardwareSignals,
    }
    run_json_handler(env, info, |arg| {
        let req: Req = serde_json::from_str(&arg).map_err(|e| format!("VALIDATION_ERROR: {}", e))?;
        let res = score_hardware_match(&req.stored, &req.incoming);
        serde_json::to_value(res).map_err(|e| e.to_string())
    })
}

unsafe extern "C" fn fn_gen_pqc_bundle(env: napi_env, info: napi_callback_info) -> napi_value {
    run_json_handler(env, info, |key_id| {
        let kid = if key_id.trim().is_empty() {
            "ngx_key_native_v2"
        } else {
            key_id.trim()
        };
        let (pub_b, priv_b) =
            generate_hybrid_pqc_key_bundle(kid).map_err(|e| e.to_string())?;
        Ok(json!({ "publicBundle": pub_b, "privateBundle": priv_b }))
    })
}

unsafe extern "C" fn fn_sign_hybrid(env: napi_env, info: napi_callback_info) -> napi_value {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Req {
        domain_separator: String,
        payload: Value,
        private_bundle: PrivateKeyBundle,
    }
    run_json_handler(env, info, |arg| {
        let req: Req = serde_json::from_str(&arg).map_err(|e| format!("VALIDATION_ERROR: {}", e))?;
        let sigs = sign_hybrid_payload(&req.domain_separator, &req.payload, &req.private_bundle)
            .map_err(|e| e.to_string())?;
        serde_json::to_value(sigs).map_err(|e| e.to_string())
    })
}

unsafe extern "C" fn fn_verify_hybrid(env: napi_env, info: napi_callback_info) -> napi_value {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Req {
        domain_separator: String,
        payload: Value,
        signatures: HybridSignatures,
        public_bundle: Option<PublicKeyBundle>,
    }
    run_json_handler(env, info, |arg| {
        let req: Req = serde_json::from_str(&arg).map_err(|e| format!("VALIDATION_ERROR: {}", e))?;
        let trusted_pub = resolve_trusted_vendor_key(
            req.public_bundle.as_ref(),
            Some(req.signatures.key_id.as_str()),
        )
        .map_err(|e| e.to_string())?;
        let res = verify_hybrid_payload(
            &req.domain_separator,
            &req.payload,
            &req.signatures,
            &trusted_pub,
        );
        serde_json::to_value(res).map_err(|e| e.to_string())
    })
}

unsafe extern "C" fn fn_hqc_keygen(env: napi_env, info: napi_callback_info) -> napi_value {
    run_json_handler(env, info, |_| {
        let (pub_b64, priv_b64) = hqc192_keygen().map_err(|e| e.to_string())?;
        Ok(json!({
            "algorithm": "hqc-192",
            "publicB64": pub_b64,
            "privateB64": priv_b64,
        }))
    })
}

unsafe extern "C" fn fn_hqc_encaps(env: napi_env, info: napi_callback_info) -> napi_value {
    run_json_handler(env, info, |pub_b64| {
        let (ct_b64, ss) = hqc192_encapsulate(pub_b64.trim()).map_err(|e| e.to_string())?;
        let ss = Zeroizing::new(ss);
        Ok(json!({
            "ciphertextB64": ct_b64,
            "sharedSecretB64": STANDARD.encode(ss.as_ref()),
        }))
    })
}

unsafe extern "C" fn fn_hqc_decaps(env: napi_env, info: napi_callback_info) -> napi_value {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Req {
        private_b64: String,
        ciphertext_b64: String,
    }
    run_json_handler(env, info, |arg| {
        let req: Req = serde_json::from_str(&arg).map_err(|e| format!("VALIDATION_ERROR: {}", e))?;
        let ss = Zeroizing::new(
            hqc192_decapsulate(&req.private_b64, &req.ciphertext_b64)
                .map_err(|e| e.to_string())?,
        );
        Ok(json!({
            "sharedSecretB64": STANDARD.encode(ss.as_ref()),
        }))
    })
}

unsafe extern "C" fn fn_seal_envelope(env: napi_env, info: napi_callback_info) -> napi_value {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Req {
        plaintext: Value,
        recipient_public_keys: RecipientKemPublicKeys,
        context_label: String,
    }
    run_json_handler(env, info, |arg| {
        let req: Req = serde_json::from_str(&arg).map_err(|e| format!("VALIDATION_ERROR: {}", e))?;
        let env_out = seal_hybrid_kem_envelope(
            &req.plaintext,
            &req.recipient_public_keys,
            &req.context_label,
        )
        .map_err(|e| e.to_string())?;
        serde_json::to_value(env_out).map_err(|e| e.to_string())
    })
}

unsafe extern "C" fn fn_open_envelope(env: napi_env, info: napi_callback_info) -> napi_value {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Req {
        envelope: HybridKemEnvelope,
        recipient_private_keys: RecipientKemPrivateKeys,
    }
    run_json_handler(env, info, |arg| {
        let req: Req = serde_json::from_str(&arg).map_err(|e| format!("VALIDATION_ERROR: {}", e))?;
        open_hybrid_kem_envelope(&req.envelope, &req.recipient_private_keys)
            .map_err(|e| e.to_string())
    })
}

unsafe extern "C" fn fn_validate_pin(env: napi_env, info: napi_callback_info) -> napi_value {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Req {
        raw_key: String,
        expected_prefix: String,
    }
    run_json_handler(env, info, |arg| {
        let req: Req = serde_json::from_str(&arg).map_err(|e| format!("VALIDATION_ERROR: {}", e))?;
        match validate_formatted_pin_key(&req.raw_key, &req.expected_prefix) {
            Ok(normalized) => Ok(json!({ "ok": true, "normalized": normalized })),
            Err(e) => Ok(json!({ "ok": false, "error": e.to_string() })),
        }
    })
}

unsafe extern "C" fn fn_decode_quota_token(env: napi_env, info: napi_callback_info) -> napi_value {
    run_json_handler(env, info, |raw_token| {
        decode_opaque_quota_token(&raw_token).map_err(|e| e.to_string())
    })
}

unsafe extern "C" fn fn_dpapi_protect(env: napi_env, info: napi_callback_info) -> napi_value {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Req {
        plaintext_b64: String,
        scope_label: String,
        #[serde(default)]
        extra_binding: String,
        #[serde(default)]
        machine_scope: bool,
    }
    run_json_handler(env, info, |arg| {
        let req: Req = serde_json::from_str(&arg).map_err(|e| format!("VALIDATION_ERROR: {}", e))?;
        let plain = Zeroizing::new(
            STANDARD
                .decode(req.plaintext_b64.as_bytes())
                .map_err(|_| "VALIDATION_ERROR: Invalid plaintextB64".to_string())?,
        );
        let sealed = dpapi_protect(
            plain.as_ref(),
            &req.scope_label,
            req.extra_binding.as_bytes(),
            req.machine_scope,
        )
        .map_err(|e| e.to_string())?;
        Ok(json!({ "ciphertextB64": STANDARD.encode(sealed) }))
    })
}

unsafe extern "C" fn fn_dpapi_unprotect(env: napi_env, info: napi_callback_info) -> napi_value {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Req {
        ciphertext_b64: String,
        scope_label: String,
        #[serde(default)]
        extra_binding: String,
    }
    run_json_handler(env, info, |arg| {
        let req: Req = serde_json::from_str(&arg).map_err(|e| format!("VALIDATION_ERROR: {}", e))?;
        let ct = STANDARD
            .decode(req.ciphertext_b64.as_bytes())
            .map_err(|_| "VALIDATION_ERROR: Invalid ciphertextB64".to_string())?;
        let plain = Zeroizing::new(
            dpapi_unprotect(&ct, &req.scope_label, req.extra_binding.as_bytes())
                .map_err(|e| e.to_string())?,
        );
        Ok(json!({ "plaintextB64": STANDARD.encode(plain.as_slice()) }))
    })
}

unsafe extern "C" fn fn_vault_status(env: napi_env, info: napi_callback_info) -> napi_value {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Req {
        vault_path: String,
        project_id: String,
        now_ms: Option<i64>,
        #[serde(default = "default_true")]
        advance_watermark: bool,
        #[serde(default = "default_true")]
        use_registry_anchor: bool,
    }
    run_json_handler(env, info, |arg| {
        let req: Req = serde_json::from_str(&arg).map_err(|e| format!("VALIDATION_ERROR: {}", e))?;
        // In pinned production builds, ignore caller-supplied clock overrides and anchor disables!
        let pinned = is_pinned_production_build();
        let effective_now = if pinned { None } else { req.now_ms };
        let effective_anchor = if pinned { true } else { req.use_registry_anchor };

        let vault = LicenseVault::open(
            Path::new(&req.vault_path),
            &req.project_id,
            effective_now,
            effective_anchor,
        )
        .map_err(|e| e.to_string())?;
        let status = vault
            .check_integrity_and_clock(effective_now, req.advance_watermark)
            .map_err(|e| e.to_string())?;
        serde_json::to_value(status).map_err(|e| e.to_string())
    })
}

unsafe extern "C" fn fn_vault_install_cert(env: napi_env, info: napi_callback_info) -> napi_value {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Req {
        vault_path: String,
        project_id: String,
        certificate: Value,
        vendor_public_key: Option<PublicKeyBundle>,
        expected_hw_fingerprint: Option<String>,
        expected_local_host_anchor: Option<String>,
        #[serde(default)]
        require_local_host_anchor: bool,
        now_ms: Option<i64>,
        #[serde(default = "default_true")]
        use_registry_anchor: bool,
    }
    run_json_handler(env, info, |arg| {
        let req: Req = serde_json::from_str(&arg).map_err(|e| format!("VALIDATION_ERROR: {}", e))?;
        let pinned = is_pinned_production_build();
        let effective_now = if pinned { None } else { req.now_ms };
        let effective_anchor = if pinned { true } else { req.use_registry_anchor };
        // In pinned production builds, ALWAYS enforce native Rust local_host_anchor (ignore caller override!)
        let effective_expected_local_anchor = if pinned {
            None
        } else {
            req.expected_local_host_anchor.as_deref()
        };
        let effective_require_local_anchor = if pinned {
            true
        } else {
            req.require_local_host_anchor
        };

        let key_id_hint = req
            .certificate
            .get("signatures")
            .and_then(|s| s.get("keyId"))
            .and_then(|k| k.as_str());
        let trusted_pub = resolve_trusted_vendor_key(req.vendor_public_key.as_ref(), key_id_hint)
            .map_err(|e| e.to_string())?;

        let vault = LicenseVault::open(
            Path::new(&req.vault_path),
            &req.project_id,
            effective_now,
            effective_anchor,
        )
        .map_err(|e| e.to_string())?;
        let status = vault
            .install_activation_certificate_bound(
                &req.certificate,
                &trusted_pub,
                effective_now,
                req.expected_hw_fingerprint.as_deref(),
                effective_expected_local_anchor,
                effective_require_local_anchor,
            )
            .map_err(|e| e.to_string())?;
        serde_json::to_value(status).map_err(|e| e.to_string())
    })
}

unsafe extern "C" fn fn_vault_apply_unlock(env: napi_env, info: napi_callback_info) -> napi_value {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Req {
        vault_path: String,
        project_id: String,
        raw_token: String,
        vendor_public_key: Option<PublicKeyBundle>,
        #[serde(default = "default_actor")]
        applied_by: String,
        now_ms: Option<i64>,
        #[serde(default = "default_true")]
        use_registry_anchor: bool,
    }
    run_json_handler(env, info, |arg| {
        let req: Req = serde_json::from_str(&arg).map_err(|e| format!("VALIDATION_ERROR: {}", e))?;
        let pinned = is_pinned_production_build();
        let effective_now = if pinned { None } else { req.now_ms };
        let effective_anchor = if pinned { true } else { req.use_registry_anchor };

        let key_id_hint = decode_opaque_quota_token(&req.raw_token)
            .ok()
            .and_then(|v| {
                v.get("signatures")
                    .and_then(|s| s.get("keyId"))
                    .and_then(|k| k.as_str())
                    .map(|s| s.to_string())
            });
        let trusted_pub =
            resolve_trusted_vendor_key(req.vendor_public_key.as_ref(), key_id_hint.as_deref())
                .map_err(|e| e.to_string())?;

        let vault = LicenseVault::open(
            Path::new(&req.vault_path),
            &req.project_id,
            effective_now,
            effective_anchor,
        )
        .map_err(|e| e.to_string())?;
        let receipt = vault
            .apply_tag_unlock_token(
                &req.raw_token,
                &trusted_pub,
                &req.applied_by,
                effective_now,
            )
            .map_err(|e| e.to_string())?;
        serde_json::to_value(receipt).map_err(|e| e.to_string())
    })
}

unsafe extern "C" fn fn_vault_cleanup_anchor(env: napi_env, info: napi_callback_info) -> napi_value {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Req {
        vault_path: String,
        project_id: String,
    }
    run_json_handler(env, info, |arg| {
        if is_pinned_production_build() {
            return Err(
                "FORBIDDEN: vaultCleanupAnchor is strictly disabled in pinned production builds."
                    .into(),
            );
        }
        let req: Req = serde_json::from_str(&arg).map_err(|e| format!("VALIDATION_ERROR: {}", e))?;
        let vault = LicenseVault::open_existing(Path::new(&req.vault_path), &req.project_id, true)
            .map_err(|e| e.to_string())?;
        vault.remove_registry_anchor();
        Ok(json!({ "ok": true }))
    })
}

unsafe extern "C" fn fn_pinned_https(env: napi_env, info: napi_callback_info) -> napi_value {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Req {
        #[serde(default = "default_get")]
        method: String,
        url: String,
        body_json: Option<String>,
        #[serde(default)]
        spki_pins: Vec<String>,
        #[serde(default = "default_true")]
        require_webpki: bool,
        #[serde(default = "default_timeout")]
        timeout_ms: u64,
    }
    run_json_handler(env, info, |arg| {
        let req: Req = serde_json::from_str(&arg).map_err(|e| format!("VALIDATION_ERROR: {}", e))?;
        let resp = pinned_https_request(
            &req.method,
            &req.url,
            req.body_json.as_deref(),
            &req.spki_pins,
            req.require_webpki,
            req.timeout_ms,
        )
        .map_err(|e| e.to_string())?;
        serde_json::to_value(resp).map_err(|e| e.to_string())
    })
}

unsafe extern "C" fn fn_cert_spki_pin(env: napi_env, info: napi_callback_info) -> napi_value {
    run_json_handler(env, info, |cert_der_b64| {
        let der = STANDARD
            .decode(cert_der_b64.trim().as_bytes())
            .map_err(|_| "VALIDATION_ERROR: Invalid certDerB64".to_string())?;
        let hash = compute_cert_spki_sha256(&der).map_err(|e| e.to_string())?;
        Ok(json!({ "spkiPin": format_spki_pin(&hash), "sha256Hex": hex::encode(hash) }))
    })
}

unsafe extern "C" fn fn_seal_bundle(env: napi_env, info: napi_callback_info) -> napi_value {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Req {
        staging_dir: String,
        output_bundle_path: String,
        project_id: String,
        project_name: String,
        version: String,
        build_id: String,
        built_at: String,
        seal_secret_b64: String,
        vendor_private_key: PrivateKeyBundle,
    }
    run_json_handler(env, info, |arg| {
        let req: Req = serde_json::from_str(&arg).map_err(|e| format!("VALIDATION_ERROR: {}", e))?;
        let secret = Zeroizing::new(
            STANDARD
                .decode(req.seal_secret_b64.as_bytes())
                .map_err(|_| "VALIDATION_ERROR: Invalid sealSecretB64".to_string())?,
        );
        let manifest = seal_runtime_bundle_from_dir(
            Path::new(&req.staging_dir),
            Path::new(&req.output_bundle_path),
            &req.project_id,
            &req.project_name,
            &req.version,
            &req.build_id,
            &req.built_at,
            secret.as_ref(),
            &req.vendor_private_key,
        )
        .map_err(|e| e.to_string())?;
        serde_json::to_value(manifest).map_err(|e| e.to_string())
    })
}

unsafe extern "C" fn fn_verify_bundle(env: napi_env, info: napi_callback_info) -> napi_value {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Req {
        bundle_path: String,
        vendor_public_key: Option<PublicKeyBundle>,
    }
    run_json_handler(env, info, |arg| {
        let req: Req = serde_json::from_str(&arg).map_err(|e| format!("VALIDATION_ERROR: {}", e))?;
        let bytes = std::fs::read(&req.bundle_path)
            .map_err(|e| format!("IO_ERROR: Read bundle failed: {}", e))?;
        let key_id_hint = peek_bundle_signing_key_id(&bytes);
        let trusted_pub =
            resolve_trusted_vendor_key(req.vendor_public_key.as_ref(), key_id_hint.as_deref())
                .map_err(|e| e.to_string())?;
        let (signed, _) = verify_bundle_bytes(&bytes, &trusted_pub).map_err(|e| e.to_string())?;
        serde_json::to_value(signed).map_err(|e| e.to_string())
    })
}

unsafe extern "C" fn fn_verify_installed(env: napi_env, info: napi_callback_info) -> napi_value {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Req {
        install_dir: String,
        vendor_public_key: Option<PublicKeyBundle>,
    }
    run_json_handler(env, info, |arg| {
        let req: Req = serde_json::from_str(&arg).map_err(|e| format!("VALIDATION_ERROR: {}", e))?;
        let install_path = Path::new(&req.install_dir);
        let key_id_hint = peek_installed_signing_key_id(install_path);
        let trusted_pub =
            resolve_trusted_vendor_key(req.vendor_public_key.as_ref(), key_id_hint.as_deref())
                .map_err(|e| e.to_string())?;
        let report =
            verify_installed_runtime_integrity(install_path, &trusted_pub)
                .map_err(|e| e.to_string())?;
        serde_json::to_value(report).map_err(|e| e.to_string())
    })
}

fn default_true() -> bool {
    true
}
fn default_actor() -> String {
    "admin".to_string()
}
fn default_get() -> String {
    "GET".to_string()
}
fn default_timeout() -> u64 {
    10_000
}

#[no_mangle]
pub unsafe extern "C" fn napi_register_module_v1(
    env: napi_env,
    exports: napi_value,
) -> napi_value {
    if !init_napi_table() {
        return exports;
    }
    let funcs: [(&str, napi_raw::napi_callback); 25] = [
        ("getInfoJson", fn_get_info),
        ("collectNativeHardwareJson", fn_collect_hw),
        ("buildHardwareProfileJson", fn_build_hw_profile),
        ("scoreHardwareMatchJson", fn_score_hw_match),
        ("generateHybridKeyBundleJson", fn_gen_pqc_bundle),
        ("signHybridPayloadJson", fn_sign_hybrid),
        ("verifyHybridPayloadJson", fn_verify_hybrid),
        ("hqc192KeygenJson", fn_hqc_keygen),
        ("hqc192EncapsulateJson", fn_hqc_encaps),
        ("hqc192DecapsulateJson", fn_hqc_decaps),
        ("sealHybridKemEnvelopeJson", fn_seal_envelope),
        ("openHybridKemEnvelopeJson", fn_open_envelope),
        ("validatePinKeyJson", fn_validate_pin),
        ("decodeOpaqueQuotaTokenJson", fn_decode_quota_token),
        ("dpapiProtectJson", fn_dpapi_protect),
        ("dpapiUnprotectJson", fn_dpapi_unprotect),
        ("vaultStatusJson", fn_vault_status),
        ("vaultInstallCertJson", fn_vault_install_cert),
        ("vaultApplyTagUnlockJson", fn_vault_apply_unlock),
        ("vaultCleanupAnchorJson", fn_vault_cleanup_anchor),
        ("pinnedHttpsRequestJson", fn_pinned_https),
        ("computeCertSpkiPinJson", fn_cert_spki_pin),
        ("sealRuntimeBundleJson", fn_seal_bundle),
        ("verifyRuntimeBundleJson", fn_verify_bundle),
        ("verifyInstalledRuntimeJson", fn_verify_installed),
    ];
    for (name, cb) in funcs {
        let _ = export_fn(env, exports, name, cb);
    }
    exports
}
