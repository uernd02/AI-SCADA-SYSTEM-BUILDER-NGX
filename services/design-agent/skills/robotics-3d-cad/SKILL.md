---
name: robotics-3d-cad
description: Generate parametric 3D industrial CAD and articulated robotic models (.glb) with hierarchical joints and SCADA ports.
---
# Skill: Parametric 3D CAD & Articulated Robotics GLB Synthesis

## Standards
1. Express equipment or robot geometry using the structured `CadAssemblySpec` (primitives: `box`, `cylinder`, `cone`, `sphere`, `torus`, `frame`; PBR metallic/roughness materials; hierarchical transforms).
2. For articulated robotics (6-DOF arm, SCARA, gantry, AGV, palletizer), nest links cleanly under named joint nodes (`JOINT_BASE_YAW`, `JOINT_SHOULDER`, `JOINT_ELBOW`, `JOINT_WRIST_PITCH`, `JOINT_WRIST_ROLL`, `PART_END_EFFECTOR`).
3. Include `PORT_*` anchor nodes (`PORT_POWER`, `PORT_INFEED`, `PORT_OUTFEED`, `PORT_SIGNAL`) so Design Studio auto-wires pipes, conveyors, and electrical feeds.
4. Keep mesh triangle budgets lightweight (`<= 15,000` triangles) for smooth 60 FPS Three.js Digital Twin rendering.
