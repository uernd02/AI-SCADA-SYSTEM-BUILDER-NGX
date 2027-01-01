---
id: faceplate-standards
priority: 20
scope: faceplate
enforcement: mandatory
---
# Rule 20: Live SCADA Faceplate Engineering Standards

1. **Canonical Contract Alignment**: Every faceplate config MUST conform to `FACEPLATE_PROFILES` (`vfd`, `servo`, `motor`, `pump`, `valve`, `generic`) from Design Studio `faceplateContracts.js`.
2. **VFD Drive Standard (Siemens V20 / ABB / Delta / Kinco)**:
   - Command slots: `run` (`direct`), `stop` (`direct`, `confirm: true`), `reset` (`pulse`, `pulseMs: 500`). For Siemens V20/USS/Modbus STW1 control word, use standard control words (`0x047F` RUN, `0x047E` STOP, `0x04FE` RESET) when matched to catalog STW1.
   - Setpoint slot: `freq` / `speed` (`writeMode: "setpoint"`, engineering `unit: "Hz"` or `"RPM"`, valid `min`/`max`, raw scaling such as `0..16384` for Siemens V20 HSW when applicable).
   - KPI readouts (max 4): Actual Frequency (`Hz`), Motor Current (`A`), Speed (`RPM`), Fault/Status word.
3. **User Requirement Fidelity**: Include every writable control and telemetry KPI explicitly requested by the user, and mark operator access (`hidden` | `readonly` | `write`) clearly.
4. **Interactive Preview Ready**: Every generated faceplate must be immediately previewable in Design Studio's Preview Sandbox before committing to live scene or library.
