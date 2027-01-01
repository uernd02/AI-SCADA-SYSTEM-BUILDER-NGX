//! Direct Win32 NVMe / SATA System Disk Serial Number collector.
//!
//! Queries `IOCTL_STORAGE_QUERY_PROPERTY` (`StorageDeviceProperty`) with zero desired access
//! (works cleanly without Administrator privileges on Windows 10/11) on `\\.\PhysicalDrive0`
//! and `\\.\C:`, with safe fallback to the Windows disk enumerator registry key.

#[cfg(windows)]
use std::ffi::c_void;
#[cfg(windows)]
use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
#[cfg(windows)]
use windows_sys::Win32::Storage::FileSystem::{
    CreateFileW, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
};
#[cfg(windows)]
use windows_sys::Win32::System::IO::DeviceIoControl;
#[cfg(windows)]
use windows_sys::Win32::System::Ioctl::IOCTL_STORAGE_QUERY_PROPERTY;
#[cfg(windows)]
use windows_sys::Win32::System::Registry::{
    RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_LOCAL_MACHINE, KEY_READ,
    KEY_WOW64_64KEY, REG_SZ,
};

#[cfg(windows)]
#[repr(C)]
struct StoragePropertyQuery {
    property_id: u32,
    query_type: u32,
    additional_parameters: [u8; 1],
}

#[cfg(windows)]
fn to_wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(windows)]
fn query_device_serial(device_path: &str) -> Option<String> {
    unsafe {
        let path_w = to_wide_null(device_path);
        // dwDesiredAccess = 0 permits metadata IOCTL_STORAGE_QUERY_PROPERTY without elevation
        let handle = CreateFileW(
            path_w.as_ptr(),
            0,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            std::ptr::null(),
            OPEN_EXISTING,
            0,
            std::ptr::null_mut(),
        );
        if handle == INVALID_HANDLE_VALUE || handle.is_null() {
            return None;
        }

        let query = StoragePropertyQuery {
            property_id: 0, // StorageDeviceProperty
            query_type: 0,  // PropertyStandardQuery
            additional_parameters: [0],
        };
        let mut out_buf = vec![0u8; 4096];
        let mut bytes_returned: u32 = 0;

        let ok = DeviceIoControl(
            handle,
            IOCTL_STORAGE_QUERY_PROPERTY,
            (&query as *const StoragePropertyQuery).cast::<c_void>(),
            std::mem::size_of::<StoragePropertyQuery>() as u32,
            out_buf.as_mut_ptr().cast::<c_void>(),
            out_buf.len() as u32,
            &mut bytes_returned,
            std::ptr::null_mut(),
        );
        let _ = CloseHandle(handle);

        if ok == 0 || bytes_returned < 36 {
            return None;
        }
        let valid_len = (bytes_returned as usize).min(out_buf.len());
        // STORAGE_DEVICE_DESCRIPTOR layout:
        //  0..4   Version (u32)
        //  4..8   Size (u32)
        //  8      DeviceType (u8)
        //  9      DeviceTypeModifier (u8)
        // 10      RemovableMedia (u8)
        // 11      CommandQueueing (u8)
        // 12..16  VendorIdOffset (u32)
        // 16..20  ProductIdOffset (u32)
        // 20..24  ProductRevisionOffset (u32)
        // 24..28  SerialNumberOffset (u32)
        let serial_offset =
            u32::from_le_bytes([out_buf[24], out_buf[25], out_buf[26], out_buf[27]]) as usize;
        if serial_offset == 0 || serial_offset >= valid_len {
            return None;
        }

        let tail = &out_buf[serial_offset..valid_len];
        let nul_pos = tail.iter().position(|&b| b == 0).unwrap_or(tail.len());
        let raw = String::from_utf8_lossy(&tail[..nul_pos]).trim().to_string();
        if raw.len() < 4 {
            return None;
        }
        Some(raw)
    }
}

#[cfg(windows)]
fn read_disk_enum_registry_fallback() -> Option<String> {
    unsafe {
        let subkey_w = to_wide_null(r"SYSTEM\CurrentControlSet\Services\disk\Enum");
        let val_w = to_wide_null("0");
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
        if q1 != 0 || reg_type != REG_SZ || byte_len < 8 || byte_len > 2048 {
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
        if s.len() < 4 {
            None
        } else {
            Some(s)
        }
    }
}

pub fn collect_system_disk_serial() -> Option<String> {
    #[cfg(windows)]
    {
        query_device_serial(r"\\.\PhysicalDrive0")
            .or_else(|| query_device_serial(r"\\.\C:"))
            .or_else(read_disk_enum_registry_fallback)
    }
    #[cfg(not(windows))]
    {
        None
    }
}
