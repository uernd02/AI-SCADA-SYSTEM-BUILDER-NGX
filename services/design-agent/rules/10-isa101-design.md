---
id: isa101-design
priority: 10
scope: scada_design
enforcement: mandatory
---
# Rule 10: ISA-101 High-Performance HMI & Spatial Layout Standards

1. **Collision-Free Geometry**: Maintain at least 40px spacing between 2D nodes (`pos2d`) and 1.5m clearance between 3D equipment footprints (`transform3d`) unless intentionally docked/nested.
2. **Left-to-Right Process Flow**: Arrange primary process flows left-to-right (Supply/Feed -> Pumping/Compression -> Treatment/Process -> Storage/Output) with orthogonal or clean waypoint piping.
3. **ISA-101 Color Discipline**: Keep normal running/static equipment neutral grayscale/cool-steel; reserve bright saturated colors exclusively for abnormal states, alarms (ISA-18.2), active flow indicators, and operator focal cues.
4. **Port-Compatible Piping**: Connect edges only between compatible port media (e.g., `water`->`water`, `power`->`power`, `air`->`air`, `signal`->`signal`) and valid `fromNodeId`/`toNodeId` pairs.
5. **Dual 2D + 3D Parity**: Every equipment node MUST include synchronized `pos2d` and `transform3d` coordinates so 2D P&ID, 3D Digital Twin, and Split View remain spatially coherent.
