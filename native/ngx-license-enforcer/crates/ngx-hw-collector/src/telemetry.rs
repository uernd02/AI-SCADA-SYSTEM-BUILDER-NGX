//! Telemetry-only MAC address collector (`GetAdaptersAddresses`).
//! MAC addresses are NEVER included in the hardware identity binding score;
//! they are hashed for audit correlation only (exact Phase 1 policy).

#[cfg(windows)]
use std::collections::BTreeSet;
#[cfg(windows)]
use windows_sys::Win32::Foundation::{ERROR_BUFFER_OVERFLOW, NO_ERROR};
#[cfg(windows)]
use windows_sys::Win32::NetworkManagement::IpHelper::{
    GetAdaptersAddresses, GAA_FLAG_SKIP_ANYCAST, GAA_FLAG_SKIP_DNS_SERVER,
    GAA_FLAG_SKIP_MULTICAST, GAA_FLAG_SKIP_UNICAST, IP_ADAPTER_ADDRESSES_LH,
};
#[cfg(windows)]
use windows_sys::Win32::Networking::WinSock::AF_UNSPEC;

pub fn collect_telemetry_macs() -> Vec<String> {
    #[cfg(windows)]
    unsafe {
        let flags = GAA_FLAG_SKIP_UNICAST
            | GAA_FLAG_SKIP_ANYCAST
            | GAA_FLAG_SKIP_MULTICAST
            | GAA_FLAG_SKIP_DNS_SERVER;
        let mut buf_len: u32 = 16384;
        // Allocate 8-byte aligned backing storage (Vec<u64>) so casting to
        // *const IP_ADAPTER_ADDRESSES_LH never creates a misaligned reference (UB).
        let mut buf = vec![0u64; (buf_len as usize).div_ceil(8)];

        let mut rc = GetAdaptersAddresses(
            AF_UNSPEC as u32,
            flags,
            std::ptr::null_mut(),
            buf.as_mut_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>(),
            &mut buf_len,
        );
        if rc == ERROR_BUFFER_OVERFLOW && buf_len <= 1024 * 1024 {
            buf.resize((buf_len as usize).div_ceil(8), 0);
            rc = GetAdaptersAddresses(
                AF_UNSPEC as u32,
                flags,
                std::ptr::null_mut(),
                buf.as_mut_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>(),
                &mut buf_len,
            );
        }
        if rc != NO_ERROR || (buf_len as usize) < std::mem::size_of::<IP_ADAPTER_ADDRESSES_LH>() {
            return Vec::new();
        }

        let mut set = BTreeSet::new();
        let mut cur = buf.as_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
        while !cur.is_null() && set.len() < 16 {
            let adapter = &*cur;
            // Skip software loopback (IF_TYPE_SOFTWARE_LOOPBACK = 24) and tunnel (131)
            if adapter.IfType != 24 && adapter.IfType != 131 && adapter.PhysicalAddressLength == 6 {
                let bytes = &adapter.PhysicalAddress[..6];
                if !bytes.iter().all(|&b| b == 0) {
                    set.insert(format!(
                        "{:02X}:{:02X}:{:02X}:{:02X}:{:02X}:{:02X}",
                        bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5]
                    ));
                }
            }
            cur = adapter.Next;
        }
        set.into_iter().collect()
    }

    #[cfg(not(windows))]
    {
        Vec::new()
    }
}
