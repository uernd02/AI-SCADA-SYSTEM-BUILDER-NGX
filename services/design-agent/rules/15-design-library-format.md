---
id: design-library-format
priority: 15
scope: scada_design
enforcement: mandatory
---
# Rule 15: MERGE Design Library V2 Format & Plant Template Parity

1. **Exact `148×122` 2D Envelope & Synchronized 3D Coordinates**:
   - Every equipment node in a 2D/3D SCADA plant or template MUST use the canonical Design Library V2 footprint `pos2d: { x, y, width: 148, height: 122, rotation: 0 }`.
   - Maintain a clean 2-row ISA-101 process grid with `>= 210px` horizontal pitch and `>= 190px` vertical pitch so ZERO 2D overlaps or 3D collisions occur.
   - Compute synchronized 3D world coordinates using exact `align2dTo3dPosition`:
     - `x3 = round((x2 + width / 2 - 500) / 40, 4)`
     - `z3 = round((y2 + height / 2 - 320) / 40, 4)`
     - `transform3d: { position: [x3, y3, z3], rotation: [0, 0, 0], scale: [1, 1, 1] }`

2. **Real Design Library V2 Component IDs (NEVER Invent `cmp-*` Placeholders)**:
   - ALWAYS query `component_search` / `template_search` before synthesizing.
   - Reuse authentic MERGE Design Library V2 `componentId`s:
     - Process & Field (`v6-*`): `v6-tank-01..05`, `v6-pump-01..05`, `v6-valve-01..05`, `v6-meter-01..05`, `v6-transmitter-01..05`, `v6-robot-01..05`, `v6-conveyor-01..05`, `v6-crane-01..05`, `v6-camera-01..05`, `v6-cabinet-01..05`, `v6-boiler-01..05`, `v6-chiller-01..05`, `v6-solar-01..05`, `v6-inverter-01..05`, `v6-switchgear-01..05`, `v6-transformer-01..05`, `v6-battery-01..05`, `v6-compressor-01..05`, `v6-ahu-01..05`, `v6-filter-01..05`, `v6-mixer-01..05`.
     - Control & Automation (`ca-*`): `ca-vfd-siemens-sinamics-v20`, `ca-vfd-abb-acs380`, `ca-vfd-delta-vfd-l`, `ca-hmi-wecon-pi3070ig-c`, `ca-plc-kinco-k615s-16dt`.
   - Attach canonical V2 metadata on every node:
     `styleOverrides: { v6: { kind, variant, areaId, assetId, name }, asset2dUrl, asset3dUrl }`.

3. **Canonical Ports & Mediums**:
   - Use ONLY canonical Design Studio port keys: `in`, `out`, `signal`, `shaft`, `power_in`, `comm`, `io_out`.
   - Use ONLY canonical edge mediums: `fluid`, `electrical`, `air`, `signal`, `thermal`, `mechanical`.

4. **Rich Industrial Plant & Workcell Topologies (5–9+ Nodes)**:
   - Never generate bare 3-node toys for plant or workcell requests.
   - Include complete process, instrumentation, drive, and control layers (5–9+ nodes) with authentic ISA-5.1 tag IDs (`TK-101`, `XV-101`, `P-101`, `P-102`, `FT-101`, `PT-101`, `FV-101`, `VFD-101`, `PLC-101`, `HMI-101`, `CV-101`, `VC-101`, `RB-101`, `CR-101`, `CV-102`, `CB-201`).
   - Attach semantic live tag bindings (`liquid_fill`, `rotate_rpm`, `flow_animate`, `value_badge`, `color_state`, `write_command`) and IEC 62443 write-guarded faceplates.

5. **2D SVG & 3D GLB Asset Fidelity**:
   - Generated 2D SVG symbols MUST use `viewBox="0 0 148 122"`, multi-stop metallic `<linearGradient>` finishes, Studio animation anchors (`id="part-casing"`, `id="part-rotor"`, `id="part-status-led"`, `id="part-liquid"`), and exact port markers (`data-port="in"` at `(0, 82)`, `data-port="out"` at `(148, 82)`, `data-port="signal"` at `(74, 0)`).
   - Generated 3D GLB models MUST include canonical Design Studio hierarchy nodes (`casing`, `part_rotor`, `part_status_led`, `PART_*`, `PORT_*`, `JOINT_*`).
