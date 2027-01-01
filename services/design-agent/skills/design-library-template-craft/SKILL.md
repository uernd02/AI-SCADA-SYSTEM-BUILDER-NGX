---
name: design-library-template-craft
description: Craft MERGE Design Library V2 compliant SCADA plants, plant templates, 148x122 metallic 2D SVGs, and 3D CAD/robotics GLB assets with real v6-*/ca-* component IDs and synchronized 2D/3D spatial transforms.
---
# Skill: MERGE Design Library V2 & Plant Template Craft

## Step 1: Discover Existing Library Components & Templates
1. Call `component_search` to discover verified `v6-*` and `ca-*` Design Library components before creating any node.
2. Call `template_search` (and `template_get` on the best match) whenever the user requests a plant template, workcell, or standard utility station so proven topologies are adapted cleanly.
3. Call `component_get` if you need exact port metadata, `asset2dUrl`, or `asset3dUrl` for a specific component.

## Step 2: Enforce `148×122` Envelope & `align2dTo3dPosition`
- Every node MUST set `pos2d: { x, y, width: 148, height: 122, rotation: 0 }`.
- Arrange process equipment left-to-right across a 2-row ISA-101 layout (`>= 210px` horizontal pitch, `>= 190px` vertical pitch):
  - Row 1 (`y = 100`): Primary process train (Tank -> Isolation Valve -> Pump -> Meter -> Transmitter -> Control Valve, or Conveyor -> Camera -> Robot -> Crane -> Outfeed Conveyor).
  - Row 2 (`y = 300`): Standby units, VFD Drives, Control Cabinets, PLCs, and Local HMIs.
- Compute exact 3D coordinates:
  - `x3 = round((x2 + 74 - 500) / 40, 4)`
  - `z3 = round((y2 + 61 - 320) / 40, 4)`
- Populate `styleOverrides` (include `asset2dUrl` / `asset3dUrl` ONLY when resolved from live bridge metadata; omit otherwise so the UI hydrates real `/api/component-library/assets/{kind}/{sha256}` URLs):
  ```json
  {
    "v6": { "kind": "pump", "variant": 1, "areaId": "Z01", "assetId": "P-101", "name": "Duty Centrifugal Pump" }
  }
  ```

## Step 3: Canonical Ports, Mediums & Semantic Bindings
- Ports: `in`, `out`, `signal`, `shaft`, `power_in`, `comm`, `io_out`.
- Mediums: `fluid`, `electrical`, `air`, `signal`, `thermal`, `mechanical`.
- Bindings:
  - Tanks: `liquid_fill` + `value_badge`
  - Pumps / Robots: `rotate_rpm` + `color_state`
  - Meters / Conveyors: `flow_animate` + `value_badge`
  - Valves / Transmitters / VFDs / HMIs: `value_badge` + `color_state` (+ write-guarded `write_command` on VFD / Cell Faceplate).

## Step 4: V2 `148×122` SVG & Studio 3D GLB Parity
- SVGs use `viewBox="0 0 148 122"`, metallic `<linearGradient>` stops (`steel`, `silver`, `chrome`, `paint`, `blue`, `brass`, `panel`, `glass`, `lcd`), animation anchors (`#part-casing`, `#part-rotor`, `#part-status-led`, `#part-liquid`), and port anchors (`data-port="in"` at `0,82`, `data-port="out"` at `148,82`, `data-port="signal"` at `74,0`).
- GLBs expose `casing`, `part_rotor`, `part_status_led`, `PART_*`, `PORT_*`, and `JOINT_*`.
