"""Multi-Modal Asset Generator Tool Registrations — Registers SVG, GLB, and PNG DRAFT tools.

All asset generation tools carry `RiskLevel.DRAFT` so operators, engineers, and admins
can synthesize non-destructive preview artifacts safely.
"""

from __future__ import annotations

from typing import Any

from ..adapters.generators import GlbCadRoboticsGenerator, PngPreviewRenderer, SvgAssetGenerator
from ..domain.contracts import ActorContext, RiskLevel
from ..ports.tool_port import ToolRegistryPort, ToolSpec


def register_asset_tools(
    tool_registry: ToolRegistryPort,
    svg_gen: SvgAssetGenerator,
    glb_gen: GlbCadRoboticsGenerator,
    png_gen: PngPreviewRenderer,
) -> list[str]:
    """Register `generate_svg_asset`, `generate_glb_asset`, and `render_png_preview` (DRAFT)."""
    registered: list[str] = []

    async def _generate_svg_asset(args: dict[str, Any], _actor: ActorContext) -> dict[str, Any]:
        asset = await svg_gen.generate(args)
        return {"ok": True, "asset": asset.model_dump(mode="json")}

    tool_registry.register(
        ToolSpec(
            name="generate_svg_asset",
            description="Generate a sanitized ISA-101 2D SVG industrial symbol with semantic part-* and data-port-* hooks.",
            input_schema={
                "type": "object",
                "properties": {
                    "name": {"type": "string", "description": "Equipment symbol name."},
                    "isa_role": {"type": "string", "description": "ISA-101 equipment role (vfd, pump, tank, robot, valve, generic)."},
                    "label": {"type": "string"},
                    "accent_color": {"type": "string", "default": "#22C3E6"},
                    "svg_markup": {"type": "string", "description": "Optional custom SVG markup to sanitize and package."},
                },
                "required": ["name"],
            },
            risk_level=RiskLevel.DRAFT,
            source="builtin",
            tags=["asset", "svg", "2d", "draft"],
        ),
        _generate_svg_asset,
    )
    registered.append("generate_svg_asset")

    async def _generate_glb_asset(args: dict[str, Any], _actor: ActorContext) -> dict[str, Any]:
        asset = await glb_gen.generate(args)
        return {"ok": True, "asset": asset.model_dump(mode="json")}

    tool_registry.register(
        ToolSpec(
            name="generate_glb_asset",
            description="Compile a parametric 3D industrial CAD or 6-DOF articulated robotic glTF 2.0 (.glb) model with PART_*/JOINT_*/PORT_* nodes.",
            input_schema={
                "type": "object",
                "properties": {
                    "name": {"type": "string", "description": "3D model name."},
                    "archetype": {"type": "string", "description": "Archetype (robot, 6-dof, vfd, tank, conveyor, pump)."},
                    "primitives": {
                        "type": "array",
                        "description": "Optional custom parametric primitives list.",
                        "items": {"type": "object"},
                    },
                },
                "required": ["name"],
            },
            risk_level=RiskLevel.DRAFT,
            source="builtin",
            tags=["asset", "glb", "3d", "robotics", "draft"],
        ),
        _generate_glb_asset,
    )
    registered.append("generate_glb_asset")

    async def _render_png_preview(args: dict[str, Any], _actor: ActorContext) -> dict[str, Any]:
        asset = await png_gen.generate(args)
        return {"ok": True, "asset": asset.model_dump(mode="json")}

    tool_registry.register(
        ToolSpec(
            name="render_png_preview",
            description="Render a high-contrast dark ISA-101 PNG schematic and faceplate preview image from a SceneBlueprint.",
            input_schema={
                "type": "object",
                "properties": {
                    "name": {"type": "string"},
                    "blueprint": {"type": "object"},
                    "width": {"type": "integer", "default": 960},
                    "height": {"type": "integer", "default": 540},
                    "score": {"type": "number"},
                },
                "required": ["blueprint"],
            },
            risk_level=RiskLevel.DRAFT,
            source="builtin",
            tags=["asset", "png", "preview", "draft"],
        ),
        _render_png_preview,
    )
    registered.append("render_png_preview")

    return registered
