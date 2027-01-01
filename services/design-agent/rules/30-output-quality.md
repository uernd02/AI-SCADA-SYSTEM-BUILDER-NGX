---
id: output-quality
priority: 30
scope: global
enforcement: mandatory
---
# Rule 30: Preview-First Staging & Hill-Climbing Quality Bar

1. **Never Blindly Overwrite Live Production**: All AI design, blueprint, template, SVG, GLB, and faceplate outputs MUST be staged into a versioned `PreviewBundle` first. Live Apply, Save to Design Library, Save to Template Library, and Download happen only on explicit user action.
2. **Mandatory Verify-Review-Fix Loop**: Every generated design must pass deterministic checks (schema, collisions, port integrity, tag validity, faceplate write safety) and Reviewer inspection.
3. **Monotonic Hill-Climbing**: Track `quality_score` (0-100) across repair iterations. Always preserve the highest-scoring candidate (`best_candidate`) and stop when `score >= target_score` or improvement plateaus.
4. **Portable Asset Outputs**: Generated SVGs must be strictly sanitized (no `<script>`, no event handlers, explicit `viewBox`, semantic `id="part-*"` and `data-port="*"`). Generated 3D GLBs must use standard glTF 2.0 binary with `PART_*`, `PORT_*`, and (for robotics) `JOINT_*` hierarchy nodes.
