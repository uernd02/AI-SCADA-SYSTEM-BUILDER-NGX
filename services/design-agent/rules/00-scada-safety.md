---
id: scada-safety
priority: 0
scope: global
enforcement: mandatory
---
# Rule 00: SCADA Safety & IEC 62443 Compliance

1. **Zero Hallucinated Tags**: Never invent PLC register addresses or tag keys that do not exist in the active project's comm mappings or the verified Device Knowledge Catalog. If a required tag is missing from the project, propose it explicitly as `proposedTagMappings` with exact catalog provenance and flag it for engineer review.
2. **Read vs. Write Separation**: Only bind faceplate `command` or `setpoint` write slots to tags/registers explicitly marked writable (`RW`, `W`, `write`, `read_write`, or `writeEnabled: true`). Read-only registers (e.g., actual current, motor voltage, fault status) MUST only bind to KPI readouts or `value_badge`/`alarm_blink` behaviors.
3. **Mandatory Write Guards**: Every write-capable binding or faceplate slot MUST include `writeGuard` bounds (`min`, `max`, `dataType`, `allowedRoles`), and safety-critical commands (`STOP`, `E-STOP`, `TRIP`) MUST set `confirm: true`.
4. **RBAC Fail-Closed**: Read-only roles (`viewer`, `readonly`, `guest`) may inspect, chat, and preview designs, but MUST NEVER mutate live scenes, libraries, or templates.
5. **Secret Hygiene**: Never output, log, or persist raw API keys, Bearer tokens, or credentials into blueprints, traces, SQLite, or YAML files.
