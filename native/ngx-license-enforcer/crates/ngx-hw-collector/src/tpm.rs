//! Native Windows TPM 2.0 Endorsement Key (EK) collector.
//!
//! Uses direct Win32 TBS (`tbs.dll` `Tbsi_Context_Create` + `Tbsip_Submit_Command` with
//! `TPM2_ReadPublic` on persistent EK handles `0x81010001` / `0x81010002`) with safe fallback
//! to Windows TPM WMI/PCP registry endorsement key blobs (`EKPub` / `EKCert`).
//! Returns a SHA3-256 hex digest prefixed with `TPM2-EK-` — never exposes raw EK blobs.

use sha3::{Digest, Sha3_256};

#[cfg(windows)]
use std::ffi::c_void;
#[cfg(windows)]
use windows_sys::Win32::Foundation::FreeLibrary;
#[cfg(windows)]
use windows_sys::Win32::System::LibraryLoader::{
    GetProcAddress, LoadLibraryExW, LOAD_LIBRARY_SEARCH_SYSTEM32,
};
#[cfg(windows)]
use windows_sys::Win32::System::Registry::{
    RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_LOCAL_MACHINE, KEY_READ,
    KEY_WOW64_64KEY, REG_BINARY,
};

#[cfg(windows)]
#[repr(C)]
struct TbsContextParams2 {
    version: u32,
    flags: u32,
}

#[cfg(windows)]
type FnTbsiContextCreate =
    unsafe extern "system" fn(*const TbsContextParams2, *mut *mut c_void) -> u32;
#[cfg(windows)]
type FnTbsipContextClose = unsafe extern "system" fn(*mut c_void) -> u32;
#[cfg(windows)]
type FnTbsipSubmitCommand =
    unsafe extern "system" fn(*mut c_void, u32, u32, *const u8, u32, *mut u8, *mut u32) -> u32;

fn hash_ek_bytes(tag: &str, bytes: &[u8]) -> Option<String> {
    if bytes.len() < 16 {
        return None;
    }
    let mut hasher = Sha3_256::new();
    hasher.update(b"NGX-SCADA-TPM2-EK-V2\0");
    hasher.update(tag.as_bytes());
    hasher.update(b"\0");
    hasher.update(bytes);
    let digest = hasher.finalize();
    Some(format!("TPM2-EK-{}", hex::encode_upper(digest)))
}

#[cfg(windows)]
fn to_wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(windows)]
fn read_tpm2_ek_via_tbs() -> Option<String> {
    unsafe {
        let dll_name = to_wide_null("tbs.dll");
        // Strictly restrict DLL search to System32 to block local DLL planting / TPM spoofing
        let hmod = LoadLibraryExW(
            dll_name.as_ptr(),
            std::ptr::null_mut(),
            LOAD_LIBRARY_SEARCH_SYSTEM32,
        );
        if hmod.is_null() {
            return None;
        }

        let result = (|| {
            let create_sym = GetProcAddress(hmod, b"Tbsi_Context_Create\0".as_ptr())?;
            let close_sym = GetProcAddress(hmod, b"Tbsip_Context_Close\0".as_ptr())?;
            let submit_sym = GetProcAddress(hmod, b"Tbsip_Submit_Command\0".as_ptr())?;

            let tbs_create: FnTbsiContextCreate = std::mem::transmute(create_sym);
            let tbs_close: FnTbsipContextClose = std::mem::transmute(close_sym);
            let tbs_submit: FnTbsipSubmitCommand = std::mem::transmute(submit_sym);

            // TBS_CONTEXT_VERSION_TWO = 2, includeTpm20 = 0x04
            let params = TbsContextParams2 {
                version: 2,
                flags: 0x04,
            };
            let mut ctx: *mut c_void = std::ptr::null_mut();
            let rc = tbs_create(&params, &mut ctx);
            if rc != 0 || ctx.is_null() {
                return None;
            }

            // Standard persistent EK handles: RSA-2048 (0x81010001), ECC-P256 (0x81010002)
            let handles: [u32; 2] = [0x8101_0001, 0x8101_0002];
            let mut found = None;

            for handle in handles {
                // TPM2_ReadPublic command packet (14 bytes):
                // tag: TPM_ST_NO_SESSIONS (0x8001)
                // commandSize: 14 (0x0000000E)
                // commandCode: TPM_CC_ReadPublic (0x00000173)
                // objectHandle: persistent EK handle (big-endian)
                let mut cmd = [0u8; 14];
                cmd[0..2].copy_from_slice(&0x8001u16.to_be_bytes());
                cmd[2..6].copy_from_slice(&14u32.to_be_bytes());
                cmd[6..10].copy_from_slice(&0x0000_0173u32.to_be_bytes());
                cmd[10..14].copy_from_slice(&handle.to_be_bytes());

                let mut resp = vec![0u8; 2048];
                let mut resp_len = resp.len() as u32;
                // TBS_COMMAND_LOCALITY_ZERO = 0, TBS_COMMAND_PRIORITY_NORMAL = 200
                let submit_rc = tbs_submit(
                    ctx,
                    0,
                    200,
                    cmd.as_ptr(),
                    cmd.len() as u32,
                    resp.as_mut_ptr(),
                    &mut resp_len,
                );
                if submit_rc == 0 && resp_len >= 12 {
                    let resp_len_usize = (resp_len as usize).min(resp.len());
                    let tpm_rc = u32::from_be_bytes([resp[6], resp[7], resp[8], resp[9]]);
                    if tpm_rc == 0 && resp_len_usize > 14 {
                        // Extract TPM2B_PUBLIC (length-prefixed at offset 10)
                        let pub_size = u16::from_be_bytes([resp[10], resp[11]]) as usize;
                        let end = 12usize.saturating_add(pub_size);
                        if pub_size >= 32 && end <= resp_len_usize {
                            found = hash_ek_bytes("TBS", &resp[12..end]);
                            if found.is_some() {
                                break;
                            }
                        }
                    }
                }
            }

            let _ = tbs_close(ctx);
            found
        })();

        let _ = FreeLibrary(hmod);
        result
    }
}

#[cfg(windows)]
fn read_reg_binary(subkey: &str, value_name: &str) -> Option<Vec<u8>> {
    unsafe {
        let subkey_w = to_wide_null(subkey);
        let value_w = to_wide_null(value_name);
        let mut hkey: HKEY = std::ptr::null_mut();
        let status = RegOpenKeyExW(
            HKEY_LOCAL_MACHINE,
            subkey_w.as_ptr(),
            0,
            KEY_READ | KEY_WOW64_64KEY,
            &mut hkey,
        );
        if status != 0 || hkey.is_null() {
            return None;
        }

        let mut reg_type: u32 = 0;
        let mut data_len: u32 = 0;
        let q1 = RegQueryValueExW(
            hkey,
            value_w.as_ptr(),
            std::ptr::null_mut(),
            &mut reg_type,
            std::ptr::null_mut(),
            &mut data_len,
        );
        if q1 != 0 || reg_type != REG_BINARY || data_len == 0 || data_len > 65536 {
            let _ = RegCloseKey(hkey);
            return None;
        }

        let mut buf = vec![0u8; data_len as usize];
        let mut reg_type2: u32 = 0;
        let q2 = RegQueryValueExW(
            hkey,
            value_w.as_ptr(),
            std::ptr::null_mut(),
            &mut reg_type2,
            buf.as_mut_ptr(),
            &mut data_len,
        );
        let _ = RegCloseKey(hkey);
        if q2 != 0 || reg_type2 != REG_BINARY {
            return None;
        }
        buf.truncate(data_len as usize);
        Some(buf)
    }
}

#[cfg(windows)]
fn read_tpm2_ek_via_registry() -> Option<String> {
    let candidates = [
        (r"SYSTEM\CurrentControlSet\Services\TPM\WMI\Endorsement", "EKPub", "REG-EKPUB"),
        (r"SYSTEM\CurrentControlSet\Services\TPM\WMI\Endorsement", "EKCert", "REG-EKCERT"),
        (r"SYSTEM\CurrentControlSet\Services\TPM\WMI", "WindowsAIKHash", "REG-AIK"),
    ];
    for (subkey, val_name, tag) in candidates {
        if let Some(bytes) = read_reg_binary(subkey, val_name) {
            if let Some(h) = hash_ek_bytes(tag, &bytes) {
                return Some(h);
            }
        }
    }
    None
}

/// Collect the local machine's TPM 2.0 Endorsement Key fingerprint, if a TPM 2.0 is present.
pub fn collect_tpm_ek_hash() -> Option<String> {
    #[cfg(windows)]
    {
        read_tpm2_ek_via_tbs().or_else(read_tpm2_ek_via_registry)
    }
    #[cfg(not(windows))]
    {
        None
    }
}
