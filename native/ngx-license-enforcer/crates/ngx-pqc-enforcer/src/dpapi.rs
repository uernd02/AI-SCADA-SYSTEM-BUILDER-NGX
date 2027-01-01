//! Native Windows DPAPI (`CryptProtectData` / `CryptUnprotectData`) sealed storage.
//!
//! Protects license certificates, client KEM private keys, and vault HMAC keys using the
//! OS cryptographic store combined with domain-separated additional entropy.
//! Automatically wipes plaintext & entropy buffers via volatile `Zeroize` and frees OS allocations via `LocalFree`.

use sha3::{Digest, Sha3_256};
use zeroize::{Zeroize, Zeroizing};

use crate::constants::DOMAIN_SEP_DPAPI_ENTROPY;
use crate::EnforcerError;

#[cfg(windows)]
use windows_sys::Win32::Foundation::LocalFree;
#[cfg(windows)]
use windows_sys::Win32::Security::Cryptography::{
    CryptProtectData, CryptUnprotectData, CRYPTPROTECT_LOCAL_MACHINE, CRYPTPROTECT_UI_FORBIDDEN,
    CRYPT_INTEGER_BLOB,
};

fn derive_entropy(scope_label: &str, extra_binding: &[u8]) -> Zeroizing<[u8; 32]> {
    let mut h = Sha3_256::new();
    h.update(DOMAIN_SEP_DPAPI_ENTROPY.as_bytes());
    h.update(scope_label.as_bytes());
    h.update(b"\0");
    h.update(extra_binding);
    let digest = h.finalize();
    let mut out = Zeroizing::new([0u8; 32]);
    out.copy_from_slice(&digest);
    out
}

/// Seal bytes using Windows DPAPI with domain-separated additional entropy.
/// Never silently downgrades `machine_scope = true` on failure (fail-closed).
pub fn dpapi_protect(
    plaintext: &[u8],
    scope_label: &str,
    extra_binding: &[u8],
    machine_scope: bool,
) -> Result<Vec<u8>, EnforcerError> {
    let cb_data = u32::try_from(plaintext.len())
        .map_err(|_| EnforcerError::Validation("DPAPI plaintext exceeds u32 max length.".into()))?;

    #[cfg(windows)]
    unsafe {
        let mut entropy = derive_entropy(scope_label, extra_binding);
        let data_in = CRYPT_INTEGER_BLOB {
            cbData: cb_data,
            pbData: plaintext.as_ptr() as *mut u8,
        };
        let entropy_blob = CRYPT_INTEGER_BLOB {
            cbData: entropy.len() as u32,
            pbData: entropy.as_mut_ptr(),
        };
        let mut data_out = CRYPT_INTEGER_BLOB {
            cbData: 0,
            pbData: std::ptr::null_mut(),
        };

        let mut flags = CRYPTPROTECT_UI_FORBIDDEN;
        if machine_scope {
            flags |= CRYPTPROTECT_LOCAL_MACHINE;
        }

        let ok = CryptProtectData(
            &data_in,
            std::ptr::null(),
            &entropy_blob,
            std::ptr::null_mut(),
            std::ptr::null(),
            flags,
            &mut data_out,
        );
        if ok == 0 || data_out.pbData.is_null() {
            return Err(EnforcerError::Vault(format!(
                "Windows DPAPI CryptProtectData failed (machine_scope={}).",
                machine_scope
            )));
        }

        let slice = std::slice::from_raw_parts(data_out.pbData, data_out.cbData as usize);
        let result = slice.to_vec();
        let _ = LocalFree(data_out.pbData.cast());
        Ok(result)
    }

    #[cfg(not(windows))]
    {
        let _ = (cb_data, scope_label, extra_binding, machine_scope);
        Err(EnforcerError::Vault(
            "Windows DPAPI is only supported on Windows targets.".into(),
        ))
    }
}

/// Unseal Windows DPAPI ciphertext with matching domain-separated additional entropy.
pub fn dpapi_unprotect(
    ciphertext: &[u8],
    scope_label: &str,
    extra_binding: &[u8],
) -> Result<Vec<u8>, EnforcerError> {
    let cb_data = u32::try_from(ciphertext.len())
        .map_err(|_| EnforcerError::Validation("DPAPI ciphertext exceeds u32 max length.".into()))?;

    #[cfg(windows)]
    unsafe {
        let mut entropy = derive_entropy(scope_label, extra_binding);
        let data_in = CRYPT_INTEGER_BLOB {
            cbData: cb_data,
            pbData: ciphertext.as_ptr() as *mut u8,
        };
        let entropy_blob = CRYPT_INTEGER_BLOB {
            cbData: entropy.len() as u32,
            pbData: entropy.as_mut_ptr(),
        };
        let mut data_out = CRYPT_INTEGER_BLOB {
            cbData: 0,
            pbData: std::ptr::null_mut(),
        };

        let ok = CryptUnprotectData(
            &data_in,
            std::ptr::null_mut(),
            &entropy_blob,
            std::ptr::null_mut(),
            std::ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut data_out,
        );
        if ok == 0 || data_out.pbData.is_null() {
            return Err(EnforcerError::Vault(
                "Windows DPAPI CryptUnprotectData failed (wrong host/user or tampered blob).".into(),
            ));
        }

        let out_slice = std::slice::from_raw_parts_mut(data_out.pbData, data_out.cbData as usize);
        let result = out_slice.to_vec();
        // Volatile zeroize prevents LLVM dead-store elimination before LocalFree
        out_slice.zeroize();
        let _ = LocalFree(data_out.pbData.cast());
        Ok(result)
    }

    #[cfg(not(windows))]
    {
        let _ = (cb_data, scope_label, extra_binding);
        Err(EnforcerError::Vault(
            "Windows DPAPI is only supported on Windows targets.".into(),
        ))
    }
}
