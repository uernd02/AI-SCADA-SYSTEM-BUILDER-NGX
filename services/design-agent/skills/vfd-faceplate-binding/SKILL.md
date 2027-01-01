---
name: vfd-faceplate-binding
description: Automatically bind real VFD/PLC registers from the SQLite Device Knowledge Catalog and configure interactive Run/Stop/Reset/Setpoint/Speed/Hz faceplates.
---
# Skill: VFD & Industrial Device Tag Binding + Faceplate Automation

## Procedure
1. **Discover Real Registers**: Call `catalog_search_devices` and `catalog_get_registers` for the requested drive/PLC (e.g., `Siemens V20`, `ABB ACS380`, `Delta VFD-L`).
2. **Cross-Check Project Comm Tags**: Call `comm_get_project_tags(projectId)` to see which tags already exist vs. which registers must be proposed as `proposedTagMappings`.
3. **Classify Writable vs. Read-Only Points**:
   - **Writable Commands**: `RUN`, `STOP`, `RESET` (e.g., Siemens V20 STW1 Control Word `40100`: `0x047F` RUN, `0x047E` STOP with `confirm: true`, `0x04FE` RESET pulse 500ms).
   - **Writable Setpoints**: `Frequency Setpoint (Hz)` / `Speed Reference (RPM)` (e.g., Siemens V20 HSW `40101`: `0..50 Hz` scaled `0..16384` raw, `writeMode: "setpoint"`).
   - **Read-Only Telemetry KPIs (max 4)**: `Actual Frequency (Hz)`, `Motor Current (A)`, `Motor Speed (RPM)`, `Status / Fault Code`.
4. **Emit Canonical Faceplate Spec**: Match `FACEPLATE_PROFILES` (`faceplateContracts.js`) with `profileId: "vfd"`, `kpis[]`, `slots[]`, `writeGuard`, `operatorAccess`, and `bindings[]`.
5. **Verify Before Preview**: Confirm every write slot maps strictly to a writable register/tag and every numeric range has safe `min`/`max` bounds.
