//! Direct Win32 SMBIOS raw firmware table parser (`GetSystemFirmwareTable('RSMB', 0, ...)`).
//!
//! Zero subprocesses, zero WMI/PowerShell/WMIC injection surface. Extracts:
//! - Type 0 (BIOS): Vendor
//! - Type 1 (System): Manufacturer, Product Name, Serial Number, RFC-4122 System UUID
//! - Type 2 (Baseboard): Manufacturer, Product, Serial Number

#[cfg(windows)]
use windows_sys::Win32::System::SystemInformation::GetSystemFirmwareTable;

#[derive(Debug, Default, Clone)]
pub struct SmbiosInfo {
    pub bios_vendor: Option<String>,
    pub system_manufacturer: Option<String>,
    pub system_model: Option<String>,
    pub system_uuid: Option<String>,
    pub system_serial: Option<String>,
    pub motherboard_manufacturer: Option<String>,
    pub motherboard_serial: Option<String>,
}

fn read_smbios_string(strings_block: &[u8], index: u8) -> Option<String> {
    if index == 0 {
        return None;
    }
    let mut current_idx: u8 = 1;
    let mut pos = 0usize;
    while pos < strings_block.len() {
        let rel_end = strings_block[pos..].iter().position(|&b| b == 0)?;
        let slice = &strings_block[pos..pos + rel_end];
        if current_idx == index {
            let s = String::from_utf8_lossy(slice).trim().to_string();
            return if s.is_empty() { None } else { Some(s) };
        }
        pos += rel_end + 1;
        if pos < strings_block.len() && strings_block[pos] == 0 {
            break;
        }
        current_idx = current_idx.saturating_add(1);
    }
    None
}

fn format_smbios_uuid(bytes: &[u8]) -> Option<String> {
    if bytes.len() != 16 {
        return None;
    }
    if bytes.iter().all(|&b| b == 0x00) || bytes.iter().all(|&b| b == 0xFF) {
        return None;
    }
    // SMBIOS 2.6+ mixed-endian UUID convention
    let d1 = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
    let d2 = u16::from_le_bytes([bytes[4], bytes[5]]);
    let d3 = u16::from_le_bytes([bytes[6], bytes[7]]);
    let d4 = u16::from_be_bytes([bytes[8], bytes[9]]);
    Some(format!(
        "{:08X}-{:04X}-{:04X}-{:04X}-{:02X}{:02X}{:02X}{:02X}{:02X}{:02X}",
        d1, d2, d3, d4, bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]
    ))
}

/// Parse a raw SMBIOS `RawSMBIOSData` buffer safely with strict bounds checks.
pub fn parse_raw_smbios_table(raw: &[u8]) -> SmbiosInfo {
    let mut info = SmbiosInfo::default();
    if raw.len() < 8 {
        return info;
    }
    let table_len = u32::from_le_bytes([raw[4], raw[5], raw[6], raw[7]]) as usize;
    let table_end = (8usize.saturating_add(table_len)).min(raw.len());
    let table = &raw[8..table_end];

    let mut pos = 0usize;
    while pos + 4 <= table.len() {
        let struct_type = table[pos];
        let struct_len = table[pos + 1] as usize;
        if struct_len < 4 || pos + struct_len > table.len() {
            break;
        }
        let formatted = &table[pos..pos + struct_len];

        // Find double-NUL terminator of the unformatted string section
        let str_start = pos + struct_len;
        let mut str_end = str_start;
        while str_end + 1 < table.len() {
            if table[str_end] == 0 && table[str_end + 1] == 0 {
                break;
            }
            str_end += 1;
        }
        if str_end + 1 >= table.len() {
            break;
        }
        let strings_block = &table[str_start..str_end + 1];

        match struct_type {
            // Type 0: BIOS Information
            0 if struct_len >= 5 => {
                if info.bios_vendor.is_none() {
                    info.bios_vendor = read_smbios_string(strings_block, formatted[4]);
                }
            }
            // Type 1: System Information
            1 if struct_len >= 8 => {
                if info.system_manufacturer.is_none() {
                    info.system_manufacturer = read_smbios_string(strings_block, formatted[4]);
                }
                if info.system_model.is_none() {
                    info.system_model = read_smbios_string(strings_block, formatted[5]);
                }
                if info.system_serial.is_none() {
                    info.system_serial = read_smbios_string(strings_block, formatted[7]);
                }
                if struct_len >= 24 && info.system_uuid.is_none() {
                    info.system_uuid = format_smbios_uuid(&formatted[8..24]);
                }
            }
            // Type 2: Baseboard (Motherboard) Information
            2 if struct_len >= 8 => {
                if info.motherboard_manufacturer.is_none() {
                    info.motherboard_manufacturer =
                        read_smbios_string(strings_block, formatted[4]);
                }
                if info.motherboard_serial.is_none() {
                    info.motherboard_serial = read_smbios_string(strings_block, formatted[7]);
                }
            }
            // Type 127: End-of-Table
            127 => break,
            _ => {}
        }

        pos = str_end + 2;
    }

    info
}

pub fn collect_smbios_info() -> SmbiosInfo {
    #[cfg(windows)]
    unsafe {
        // 'RSMB' signature = 0x52534D42
        let sig = u32::from_be_bytes(*b"RSMB");
        let needed = GetSystemFirmwareTable(sig, 0, std::ptr::null_mut(), 0);
        if needed == 0 || needed > 4 * 1024 * 1024 {
            return SmbiosInfo::default();
        }
        let mut buf = vec![0u8; needed as usize];
        let written = GetSystemFirmwareTable(sig, 0, buf.as_mut_ptr(), needed);
        if written == 0 || written > needed {
            return SmbiosInfo::default();
        }
        buf.truncate(written as usize);
        parse_raw_smbios_table(&buf)
    }

    #[cfg(not(windows))]
    {
        SmbiosInfo::default()
    }
}
