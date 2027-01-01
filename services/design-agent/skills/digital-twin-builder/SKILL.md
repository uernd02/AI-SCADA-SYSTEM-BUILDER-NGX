---
name: digital-twin-builder
description: Assemble interactive 2D+3D Digital Twin scenes with synchronized animatable parts, live behaviors, and telemetry rules.
---
# Skill: Digital Twin Scene & Live Behavior Assembly

## Procedure
1. Ensure every equipment node references a component with both 2D SVG (`id="part-*"`) and 3D GLB (`PART_*` / `JOINT_*`) animatable nodes.
2. Bind continuous tags to physical behaviors:
   - Rotating machinery (pumps, motors, fans, VFD drives) -> `rotate_rpm` on `PART_IMPELLER` / `PART_SHAFT`.
   - Vessels/tanks -> `liquid_fill` on `PART_LIQUID` with `min`/`max` level bounds.
   - Valves/dampers/robot joints -> `color_state` / kinematic angle binding on `PART_DISC` or `JOINT_*`.
   - Pipes/conveyors -> `flow_animate` on process edges.
3. Attach ISA-18.2 `alarm_blink` bindings for fault/trip tags.
4. Keep 2D and 3D coordinates synchronized so Split View and 3D Walk Mode work cleanly.
