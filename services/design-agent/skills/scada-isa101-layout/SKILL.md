---
name: scada-isa101-layout
description: Design collision-free ISA-101 2D/3D SCADA plant blueprints with synchronized layers, zones, port-to-port edges, and semantic bindings.
---
# Skill: ISA-101 SCADA Plant Layout & Digital Twin Blueprinting

## Workflow
1. Inspect active project scene (`design_get_scene`) and real comm devices (`comm_get_project_tags`).
2. Search existing verified components (`component_search`) before creating custom SVG/GLB assets.
3. Organize equipment into logical ISA-95 process zones (Intake/Supply, Pumping/Process, Drives/MCC, Storage/Distribution).
4. Place 2D nodes left-to-right on an 80px grid with >= 40px clearance (`pos2d`) and synchronized 3D metric coordinates (`transform3d`, 1.5m+ spacing).
5. Wire process pipes/power edges strictly between compatible ports (`medium` match).
6. Attach semantic tag bindings (`color_state`, `liquid_fill`, `rotate_rpm`, `flow_animate`, `value_badge`, `alarm_blink`, `write_command`).
7. Output a complete `SceneBlueprint` into `PreviewBundle` for verification and hill-climbing scoring.
