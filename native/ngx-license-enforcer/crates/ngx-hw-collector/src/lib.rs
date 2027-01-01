//! Native Rust Hardware Collector & Weighted Fuzzy Hardware Fingerprint Domain (Phase 2.1).
//!
//! 100% byte-for-byte parity with Phase 1 `license-server/domain/hardwareFingerprint.mjs`:
//! - Signal Weights: TPM 2.0 EK (40), Motherboard UUID/Serial (25), System Disk Serial (20),
//!   OS MachineGuid (10), CPU Signature (5)
//! - Minimum >= 2 distinct valid signals AND collected weight >= 45
//! - Filters OEM placeholders, short strings (<4 alnum), repeated chars, and AMI dummy UUID
//! - HMAC-SHA3-256 keyed hashing with domain separator `NGX-SCADA-HWSIG-V2\0`
//! - Telemetry-only MAC addresses (never included in binding score)
//! - Direct CPUID + SMBIOS virtualization detection

pub mod disk;
pub mod os_cpu;
pub mod smbios;
pub mod telemetry;
pub mod tpm;

use std::collections::BTreeSet;

use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha3::{Digest, Sha3_256};
use subtle::ConstantTimeEq;
use thiserror::Error;

pub const HW_SIGNAL_HMAC_SEPARATOR: &[u8] = b"NGX-SCADA-HWSIG-V2\0";
pub const HW_MIN_DISTINCT_SIGNALS: usize = 2;
pub const HW_MIN_COLLECTED_WEIGHT: u32 = 45;
pub const HW_FUZZY_MATCH_THRESHOLD: u32 = 70;
pub const HW_ORIGIN_ANCHOR_THRESHOLD: u32 = 60;

pub const SIGNAL_WEIGHTS: [(&str, u32); 5] = [
    ("tpmEkHash", 40),
    ("motherboardUuid", 25),
    ("systemDiskSerial", 20),
    ("osMachineGuid", 10),
    ("cpuSignature", 5),
];

pub const HIGH_WEIGHT_ANCHOR_SIGNALS: [&str; 2] = ["tpmEkHash", "motherboardUuid"];

type HmacSha3_256 = Hmac<Sha3_256>;

#[derive(Debug, Error)]
pub enum HwError {
    #[error("Hardware fingerprint pepper is required.")]
    MissingPepper,
    #[error("Hardware fingerprint requires at least {min_signals} distinct valid signals and weight >= {min_weight} (got {got_signals} signals, weight {got_weight}).")]
    InsufficientSignals {
        min_signals: usize,
        min_weight: u32,
        got_signals: usize,
        got_weight: u32,
    },
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawHardwareSignals {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tpm_ek_hash: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub motherboard_uuid: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub motherboard_serial: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", alias = "diskSerial")]
    pub system_disk_serial: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", alias = "deviceId", alias = "machineGuid")]
    pub os_machine_guid: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", alias = "cpuId")]
    pub cpu_signature: Option<String>,
    #[serde(default)]
    pub mac_addresses: Vec<String>,
    #[serde(default)]
    pub hostname: String,
    #[serde(default)]
    pub os_info: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bios_vendor: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub system_manufacturer: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub system_model: Option<String>,
    #[serde(default)]
    pub is_vm: bool,
    #[serde(default)]
    pub hypervisor: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HashedHardwareSignals {
    pub tpm_ek_hash: Option<String>,
    pub motherboard_uuid: Option<String>,
    pub system_disk_serial: Option<String>,
    pub os_machine_guid: Option<String>,
    pub cpu_signature: Option<String>,
    pub mac_hashes: Vec<String>,
    pub is_vm: bool,
    pub hypervisor: String,
}

impl HashedHardwareSignals {
    pub fn get_signal(&self, key: &str) -> Option<&str> {
        match key {
            "tpmEkHash" => self.tpm_ek_hash.as_deref(),
            "motherboardUuid" => self.motherboard_uuid.as_deref(),
            "systemDiskSerial" => self.system_disk_serial.as_deref(),
            "osMachineGuid" => self.os_machine_guid.as_deref(),
            "cpuSignature" => self.cpu_signature.as_deref(),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareProfile {
    pub fingerprint_hash: String,
    pub collected_weight: u32,
    pub distinct_count: usize,
    pub is_vm: bool,
    pub hypervisor: String,
    pub signals: HashedHardwareSignals,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareMatchResult {
    pub score: u32,
    pub matched_keys: Vec<String>,
    pub mismatched_keys: Vec<String>,
    pub dropped_anchors: Vec<String>,
    pub compared_weight: u32,
}

/// Sanitize a raw hardware string identically to Phase 1 `sanitizeHardwareValue`.
pub fn sanitize_hardware_value(raw: Option<&str>) -> Option<String> {
    let raw = raw?;
    let collapsed: String = raw
        .trim()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(256)
        .collect();
    if collapsed.is_empty() {
        return None;
    }

    let alnum_only: String = collapsed
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();
    if alnum_only.len() < 4 {
        return None;
    }

    let lower = collapsed.to_ascii_lowercase();
    let alnum_lower = alnum_only.to_ascii_lowercase();

    if is_garbage_string(&lower) || is_garbage_string(&alnum_lower) {
        return None;
    }

    Some(collapsed.to_ascii_uppercase())
}

fn is_garbage_string(s: &str) -> bool {
    if s.is_empty() {
        return true;
    }
    match s {
        "none"
        | "null"
        | "n/a"
        | "na"
        | "oem"
        | "unknown"
        | "default"
        | "default string"
        | "to be filled by o.e.m."
        | "to be filled by o.e.m"
        | "to be filled by oem"
        | "system serial number"
        | "system manufacturer"
        | "system product name"
        | "not specified"
        | "not available"
        | "not applicable"
        | "invalid"
        | "123456789"
        | "1234567890"
        | "00000000-0000-0000-0000-000000000000"
        | "ffffffff-ffff-ffff-ffff-ffffffffffff"
        | "03000200-0400-0500-0006-000700080009" => return true,
        _ => {}
    }

    // All characters in {0, f, -, _, ., space}
    if s.chars()
        .all(|c| matches!(c, '0' | 'f' | '-' | '_' | '.' | ' '))
    {
        return true;
    }

    // Repeated single character (e.g. "aaaa", "11111111")
    let mut chars = s.chars();
    if let Some(first) = chars.next() {
        if chars.all(|c| c == first) {
            return true;
        }
    }

    false
}

/// Detect whether the machine is running inside a Virtual Machine using both
/// CPUID hypervisor leaf and SMBIOS firmware strings.
pub fn detect_virtualization(
    raw: &RawHardwareSignals,
    cpuid_hv_vendor: Option<&str>,
) -> (bool, String) {
    if raw.is_vm {
        let hv = if raw.hypervisor.trim().is_empty() {
            "detected".to_string()
        } else {
            raw.hypervisor.trim().chars().take(80).collect()
        };
        return (true, hv);
    }

    // Explicit guest-only CPUID hypervisor vendors (exclude "Microsoft Hv" alone because
    // Windows 10/11 bare metal with VBS/Core Isolation/WSL2 exposes "Microsoft Hv" to the root partition;
    // real Hyper-V guests also expose "Microsoft Corporation Virtual Machine" in SMBIOS!).
    if let Some(hv) = cpuid_hv_vendor {
        let low = hv.to_ascii_lowercase();
        if low.contains("vmware") {
            return (true, "VMware".to_string());
        }
        if low.contains("vbox") {
            return (true, "VirtualBox".to_string());
        }
        if low.contains("kvm") {
            return (true, "KVM".to_string());
        }
        if low.contains("xen") {
            return (true, "Xen".to_string());
        }
        if low.contains("prl hyperv") {
            return (true, "Parallels".to_string());
        }
        if low.contains("tcgtcg") {
            return (true, "QEMU".to_string());
        }
        if low.contains("bhyve") {
            return (true, "bhyve".to_string());
        }
    }

    let mut probe_parts: Vec<&str> = Vec::new();
    if !raw.hypervisor.trim().is_empty() {
        probe_parts.push(raw.hypervisor.trim());
    }
    for opt in [
        raw.bios_vendor.as_deref(),
        raw.system_manufacturer.as_deref(),
        raw.system_model.as_deref(),
        raw.motherboard_serial.as_deref(),
        raw.motherboard_uuid.as_deref(),
    ] {
        if let Some(v) = opt {
            let t = v.trim();
            if !t.is_empty() {
                probe_parts.push(t);
            }
        }
    }
    let combined = probe_parts.join(" ");
    let lower = combined.to_ascii_lowercase();

    const PATTERNS: [(&str, &str); 13] = [
        ("vmware", "VMware"),
        ("virtualbox", "VirtualBox"),
        ("vbox", "VirtualBox"),
        ("hyper-v", "Hyper-V"),
        ("microsoft corporation virtual", "Hyper-V"),
        ("virtual machine", "Hyper-V"),
        ("qemu", "QEMU"),
        ("kvm", "KVM"),
        ("proxmox", "Proxmox"),
        ("xen", "Xen"),
        ("parallels", "Parallels"),
        ("bhyve", "bhyve"),
        ("amazon ec2", "Amazon EC2"),
    ];
    for (needle, label) in PATTERNS {
        if lower.contains(needle) {
            return (true, label.to_string());
        }
    }
    if lower.contains("google compute") {
        return (true, "Google Compute".to_string());
    }

    (false, String::new())
}

/// Collect real hardware signals from the local host using direct native Win32/CPUID APIs.
pub fn collect_native_hardware() -> RawHardwareSignals {
    let tpm_ek = tpm::collect_tpm_ek_hash();
    let smbios = smbios::collect_smbios_info();
    let disk_serial = disk::collect_system_disk_serial();
    let machine_guid = os_cpu::collect_os_machine_guid();
    let cpu = os_cpu::collect_cpu_info();
    let hostname = os_cpu::collect_hostname();
    let os_info = os_cpu::collect_os_info();
    let mac_addresses = telemetry::collect_telemetry_macs();

    let mut raw = RawHardwareSignals {
        tpm_ek_hash: tpm_ek,
        motherboard_uuid: smbios.system_uuid,
        motherboard_serial: smbios.motherboard_serial.or(smbios.system_serial),
        system_disk_serial: disk_serial,
        os_machine_guid: machine_guid,
        cpu_signature: cpu.signature,
        mac_addresses,
        hostname,
        os_info,
        bios_vendor: smbios.bios_vendor,
        system_manufacturer: smbios.system_manufacturer,
        system_model: smbios.system_model,
        is_vm: false,
        hypervisor: String::new(),
    };

    let (is_vm, hv) = detect_virtualization(&raw, cpu.cpuid_hypervisor_vendor.as_deref());
    raw.is_vm = is_vm;
    raw.hypervisor = hv;
    raw
}

fn hmac_signal(pepper: &[u8], signal_name: &str, clean_value: &str) -> String {
    let mut mac = <HmacSha3_256 as Mac>::new_from_slice(pepper)
        .expect("HMAC-SHA3-256 accepts any key size");
    mac.update(HW_SIGNAL_HMAC_SEPARATOR);
    mac.update(signal_name.as_bytes());
    mac.update(&[0u8]);
    mac.update(clean_value.as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

/// Normalize and HMAC-SHA3-256 hash raw hardware signals — 100% identical output to
/// Phase 1 `license-server/domain/hardwareFingerprint.mjs:buildHardwareProfile`.
pub fn build_hardware_profile(
    raw: &RawHardwareSignals,
    pepper: &[u8],
) -> Result<HardwareProfile, HwError> {
    if pepper.is_empty() {
        return Err(HwError::MissingPepper);
    }

    let mb_uuid_clean = sanitize_hardware_value(raw.motherboard_uuid.as_deref());
    let mb_serial_clean = sanitize_hardware_value(raw.motherboard_serial.as_deref());
    let combined_mb = match (mb_uuid_clean, mb_serial_clean) {
        (Some(u), Some(s)) => Some(format!("{}|{}", u, s)),
        (Some(u), None) => Some(u),
        (None, Some(s)) => Some(s),
        (None, None) => None,
    };

    let clean_tpm = sanitize_hardware_value(raw.tpm_ek_hash.as_deref());
    let clean_disk = sanitize_hardware_value(raw.system_disk_serial.as_deref());
    let clean_guid = sanitize_hardware_value(raw.os_machine_guid.as_deref());
    let clean_cpu = sanitize_hardware_value(raw.cpu_signature.as_deref());

    let mut collected_weight = 0u32;
    let mut distinct_count = 0usize;

    let hash_opt = |name: &str, weight: u32, val: Option<String>, cw: &mut u32, dc: &mut usize| {
        if let Some(v) = val {
            *cw += weight;
            *dc += 1;
            Some(hmac_signal(pepper, name, &v))
        } else {
            None
        }
    };

    let tpm_h = hash_opt(
        "tpmEkHash",
        40,
        clean_tpm,
        &mut collected_weight,
        &mut distinct_count,
    );
    let mb_h = hash_opt(
        "motherboardUuid",
        25,
        combined_mb,
        &mut collected_weight,
        &mut distinct_count,
    );
    let disk_h = hash_opt(
        "systemDiskSerial",
        20,
        clean_disk,
        &mut collected_weight,
        &mut distinct_count,
    );
    let guid_h = hash_opt(
        "osMachineGuid",
        10,
        clean_guid,
        &mut collected_weight,
        &mut distinct_count,
    );
    let cpu_h = hash_opt(
        "cpuSignature",
        5,
        clean_cpu,
        &mut collected_weight,
        &mut distinct_count,
    );

    if distinct_count < HW_MIN_DISTINCT_SIGNALS || collected_weight < HW_MIN_COLLECTED_WEIGHT {
        return Err(HwError::InsufficientSignals {
            min_signals: HW_MIN_DISTINCT_SIGNALS,
            min_weight: HW_MIN_COLLECTED_WEIGHT,
            got_signals: distinct_count,
            got_weight: collected_weight,
        });
    }

    // Telemetry-only MAC addresses (sorted, deduplicated, max 16)
    let mut seen_macs = BTreeSet::new();
    let mut mac_hashes = Vec::new();
    for mac in raw.mac_addresses.iter().take(16) {
        let norm: String = mac
            .trim()
            .to_ascii_uppercase()
            .chars()
            .filter(|c| c.is_ascii_hexdigit())
            .collect();
        if norm.len() == 12 && norm != "000000000000" && seen_macs.insert(norm.clone()) {
            mac_hashes.push(hmac_signal(pepper, "mac", &norm));
        }
    }
    mac_hashes.sort();

    let (is_vm, hypervisor) = detect_virtualization(raw, None);

    // Exact sorted key order matching JS Object.keys(SIGNAL_WEIGHTS).sort():
    // ["cpuSignature", "motherboardUuid", "osMachineGuid", "systemDiskSerial", "tpmEkHash"]
    let composite = format!(
        "cpuSignature={}|motherboardUuid={}|osMachineGuid={}|systemDiskSerial={}|tpmEkHash={}",
        cpu_h.as_deref().unwrap_or(""),
        mb_h.as_deref().unwrap_or(""),
        guid_h.as_deref().unwrap_or(""),
        disk_h.as_deref().unwrap_or(""),
        tpm_h.as_deref().unwrap_or(""),
    );
    let mut fp_hasher = Sha3_256::new();
    fp_hasher.update(HW_SIGNAL_HMAC_SEPARATOR);
    fp_hasher.update(composite.as_bytes());
    let fingerprint_hash = hex::encode(fp_hasher.finalize());

    Ok(HardwareProfile {
        fingerprint_hash,
        collected_weight,
        distinct_count,
        is_vm,
        hypervisor: hypervisor.clone(),
        signals: HashedHardwareSignals {
            tpm_ek_hash: tpm_h,
            motherboard_uuid: mb_h,
            system_disk_serial: disk_h,
            os_machine_guid: guid_h,
            cpu_signature: cpu_h,
            mac_hashes,
            is_vm,
            hypervisor,
        },
    })
}

/// Weighted fuzzy hardware similarity score (0..100), identical to Phase 1 `scoreHardwareMatch`.
pub fn score_hardware_match(
    stored: &HashedHardwareSignals,
    incoming: &HashedHardwareSignals,
) -> HardwareMatchResult {
    let mut compared_weight = 0u32;
    let mut matched_weight = 0u32;
    let mut matched_keys = Vec::new();
    let mut mismatched_keys = Vec::new();
    let mut dropped_anchors = Vec::new();

    for (key, weight) in SIGNAL_WEIGHTS {
        let a = stored.get_signal(key).filter(|s| !s.is_empty());
        let b = incoming.get_signal(key).filter(|s| !s.is_empty());
        if a.is_none() && b.is_none() {
            continue;
        }
        compared_weight += weight;
        if let (Some(av), Some(bv)) = (a, b) {
            if av.len() == bv.len() && bool::from(av.as_bytes().ct_eq(bv.as_bytes())) {
                matched_weight += weight;
                matched_keys.push(key.to_string());
                continue;
            }
        }
        mismatched_keys.push(key.to_string());
        if a.is_some() && b.is_none() && HIGH_WEIGHT_ANCHOR_SIGNALS.contains(&key) {
            dropped_anchors.push(key.to_string());
        }
    }

    let score = if compared_weight == 0 {
        0
    } else {
        ((matched_weight as f64 / compared_weight as f64) * 100.0).round() as u32
    };

    HardwareMatchResult {
        score,
        matched_keys,
        mismatched_keys,
        dropped_anchors,
        compared_weight,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn garbage_filter_rejects_oem_placeholders() {
        for bad in [
            "",
            "none",
            "To Be Filled By O.E.M.",
            "00000000-0000-0000-0000-000000000000",
            "03000200-0400-0500-0006-000700080009",
            "AAAA",
            "abc",
        ] {
            assert_eq!(sanitize_hardware_value(Some(bad)), None, "must reject {}", bad);
        }
        assert_eq!(
            sanitize_hardware_value(Some("  nvme-ser-1234  ")),
            Some("NVME-SER-1234".to_string())
        );
    }

    #[test]
    fn fuzzy_match_detects_dropped_anchor_and_scores_disk_swap() {
        let base = RawHardwareSignals {
            tpm_ek_hash: Some("TPM2-EK-112233445566".into()),
            motherboard_uuid: Some("11111111-2222-3333-4444-555555555555".into()),
            system_disk_serial: Some("NVME-ORIGINAL-9988".into()),
            os_machine_guid: Some("OS-GUID-77665544".into()),
            cpu_signature: Some("GenuineIntel:000A0671".into()),
            ..Default::default()
        };
        let p1 = build_hardware_profile(&base, b"pepper-test").unwrap();
        let swapped = RawHardwareSignals {
            system_disk_serial: Some("NVME-NEW-1122".into()),
            ..base.clone()
        };
        let p2 = build_hardware_profile(&swapped, b"pepper-test").unwrap();
        let m = score_hardware_match(&p1.signals, &p2.signals);
        assert_eq!(m.score, 80);
        assert!(m.dropped_anchors.is_empty());

        let dropped_tpm = RawHardwareSignals {
            tpm_ek_hash: None,
            ..base
        };
        let p3 = build_hardware_profile(&dropped_tpm, b"pepper-test").unwrap();
        let m2 = score_hardware_match(&p1.signals, &p3.signals);
        assert_eq!(m2.dropped_anchors, vec!["tpmEkHash".to_string()]);
    }
}
