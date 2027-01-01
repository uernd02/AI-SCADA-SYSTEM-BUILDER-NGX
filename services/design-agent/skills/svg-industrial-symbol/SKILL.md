---
name: svg-industrial-symbol
description: Craft crisp, sanitized ISA-101 2D industrial SVG symbols with semantic animation parts and port anchors.
---
# Skill: ISA-101 2D SVG Symbol Craft

## Standards
1. Always include explicit `xmlns="http://www.w3.org/2000/svg"` and `viewBox="0 0 120 90"` (or aspect-matched viewport).
2. Zero `<script>`, zero `on*` event attributes, zero external `<image href="http...">` references.
3. Annotate animatable parts with `id="part-body"`, `id="part-status"`, `id="part-liquid"`, `id="part-impeller"`.
4. Annotate connection ports with `data-port="inlet"`, `data-port="outlet"`, `data-port="power"`, `data-port="signal"`.
5. Render a PNG preview for Visual Critic inspection before finalizing.
