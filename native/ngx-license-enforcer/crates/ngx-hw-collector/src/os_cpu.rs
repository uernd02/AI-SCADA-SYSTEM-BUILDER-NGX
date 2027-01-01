//! Native OS MachineGuid, x86_64 CPUID signature, Hostname, OS Version, and Hypervisor detection.

#[cfg(windows)]
use windows_sys::Win32::System::Registry::{
    RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_LOCAL_MACHINE, KEY_READ,
    KEY_WOW64_64KEY, REG_SZ,
};
#[cfg(windows)]
use windows_sys::Win32::System::SystemInformation::{
    ComputerNameDnsHostname, GetComputerNameExW,
};

#[derive(Debug, Default, Clone)]
pub struct CpuInfo {
    pub signature: Option<String>,
    pub cpuid_hypervisor_present: bool,
    pub cpuid_hypervisor_vendor: Option<String>,
}

#[cfg(windows)]
fn to_wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(windows)]
fn read_hklm_string(subkey: &str, value_name: &str) -> Option<String> {
    unsafe {
        let subkey_w = to_wide_null(subkey);
        let val_w = to_wide_null(value_name);
        let mut hkey: HKEY = std::ptr::null_mut();
        if RegOpenKeyExW(
            HKEY_LOCAL_MACHINE,
            subkey_w.as_ptr(),
            0,
            KEY_READ | KEY_WOW64_64KEY,
            &mut hkey,
        ) != 0
            || hkey.is_null()
        {
            return None;
        }
        let mut reg_type: u32 = 0;
        let mut byte_len: u32 = 0;
        let q1 = RegQueryValueExW(
            hkey,
            val_w.as_ptr(),
            std::ptr::null_mut(),
            &mut reg_type,
            std::ptr::null_mut(),
            &mut byte_len,
        );
        if q1 != 0 || reg_type != REG_SZ || byte_len == 0 || byte_len > 4096 {
            let _ = RegCloseKey(hkey);
            return None;
        }
        let mut wbuf = vec![0u16; (byte_len as usize).div_ceil(2)];
        let mut reg_type2: u32 = 0;
        let q2 = RegQueryValueExW(
            hkey,
            val_w.as_ptr(),
            std::ptr::null_mut(),
            &mut reg_type2,
            wbuf.as_mut_ptr().cast::<u8>(),
            &mut byte_len,
        );
        let _ = RegCloseKey(hkey);
        if q2 != 0 || reg_type2 != REG_SZ {
            return None;
        }
        wbuf.truncate((byte_len as usize) / 2);
        if let Some(nul) = wbuf.iter().position(|&c| c == 0) {
            wbuf.truncate(nul);
        }
        let s = String::from_utf16_lossy(&wbuf).trim().to_string();
        if s.is_empty() {
            None
        } else {
            Some(s)
        }
    }
}

pub fn collect_os_machine_guid() -> Option<String> {
    #[cfg(windows)]
    {
        read_hklm_string(r"SOFTWARE\Microsoft\Cryptography", "MachineGuid")
    }
    #[cfg(not(windows))]
    {
        None
    }
}

pub fn collect_hostname() -> String {
    #[cfg(windows)]
    unsafe {
        let mut len: u32 = 0;
        let _ = GetComputerNameExW(ComputerNameDnsHostname, std::ptr::null_mut(), &mut len);
        if len == 0 || len > 512 {
            return String::new();
        }
        let mut buf = vec![0u16; len as usize];
        let ok = GetComputerNameExW(ComputerNameDnsHostname, buf.as_mut_ptr(), &mut len);
        if ok == 0 {
            return String::new();
        }
        buf.truncate(len as usize);
        while buf.last() == Some(&0) {
            buf.pop();
        }
        String::from_utf16_lossy(&buf).trim().to_string()
    }
    #[cfg(not(windows))]
    {
        String::new()
    }
}

pub fn collect_os_info() -> String {
    #[cfg(windows)]
    {
        let product = read_hklm_string(
            r"SOFTWARE\Microsoft\Windows NT\CurrentVersion",
            "ProductName",
        )
        .unwrap_or_else(|| "Windows".to_string());
        let build = read_hklm_string(
            r"SOFTWARE\Microsoft\Windows NT\CurrentVersion",
            "CurrentBuildNumber",
        )
        .unwrap_or_default();
        if build.is_empty() {
            product
        } else {
            format!("{} (Build {})", product, build)
        }
    }
    #[cfg(not(windows))]
    {
        std::env::consts::OS.to_string()
    }
}

pub fn collect_cpu_info() -> CpuInfo {
    #[cfg(any(target_arch = "x86", target_arch = "x86_64"))]
    {
        #[cfg(target_arch = "x86")]
        use core::arch::x86::__cpuid;
        #[cfg(target_arch = "x86_64")]
        use core::arch::x86_64::__cpuid;

        let leaf0 = __cpuid(0);
        let mut vendor_bytes = [0u8; 12];
        vendor_bytes[0..4].copy_from_slice(&leaf0.ebx.to_le_bytes());
        vendor_bytes[4..8].copy_from_slice(&leaf0.edx.to_le_bytes());
        vendor_bytes[8..12].copy_from_slice(&leaf0.ecx.to_le_bytes());
        let vendor = String::from_utf8_lossy(&vendor_bytes).trim().to_string();

        let leaf1 = __cpuid(1);
        let proc_sig = leaf1.eax;
        let hv_present = (leaf1.ecx & (1 << 31)) != 0;

        let ext0 = __cpuid(0x8000_0000);
        let brand = if ext0.eax >= 0x8000_0004 {
            let mut b = [0u8; 48];
            for (i, leaf_id) in [0x8000_0002u32, 0x8000_0003u32, 0x8000_0004u32]
                .into_iter()
                .enumerate()
            {
                let r = __cpuid(leaf_id);
                let off = i * 16;
                b[off..off + 4].copy_from_slice(&r.eax.to_le_bytes());
                b[off + 4..off + 8].copy_from_slice(&r.ebx.to_le_bytes());
                b[off + 8..off + 12].copy_from_slice(&r.ecx.to_le_bytes());
                b[off + 12..off + 16].copy_from_slice(&r.edx.to_le_bytes());
            }
            let nul = b.iter().position(|&c| c == 0).unwrap_or(b.len());
            String::from_utf8_lossy(&b[..nul])
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
        } else {
            String::new()
        };

        let hv_vendor = if hv_present {
            let hv = __cpuid(0x4000_0000);
            let mut hb = [0u8; 12];
            hb[0..4].copy_from_slice(&hv.ebx.to_le_bytes());
            hb[4..8].copy_from_slice(&hv.ecx.to_le_bytes());
            hb[8..12].copy_from_slice(&hv.edx.to_le_bytes());
            let s = String::from_utf8_lossy(&hb)
                .trim_matches(|c: char| c == '\0' || c.is_whitespace())
                .to_string();
            if s.is_empty() {
                None
            } else {
                Some(s)
            }
        } else {
            None
        };

        let sig = if brand.is_empty() {
            format!("{}:{:08X}", vendor, proc_sig)
        } else {
            format!("{}:{:08X}:{}", vendor, proc_sig, brand)
        };

        CpuInfo {
            signature: Some(sig),
            cpuid_hypervisor_present: hv_present,
            cpuid_hypervisor_vendor: hv_vendor,
        }
    }

    #[cfg(not(any(target_arch = "x86", target_arch = "x86_64")))]
    {
        CpuInfo::default()
    }
}
