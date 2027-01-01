"""SVG Artisan Agent — Generates sanitized ISA-101 2D SVG industrial symbols with semantic hooks."""

from __future__ import annotations

from typing import Any

from ..adapters.generators import SvgAssetGenerator
from ..domain.contracts import GeneratedAsset
from .base_agent import AgentContext, BaseSpecialistAgent


def _infer_svg_role(prompt: str, component_id: str = "") -> str:
    cid_low = (component_id or "").lower()
    # Prefer componentId match first so each distinct component in a plant gets its true symbol
    for role in ("vfd", "inverter", "robot", "pump", "tank", "valve", "meter", "transmitter", "conveyor", "crane", "boiler", "chiller", "solar", "cabinet", "hmi", "plc"):
        if role in cid_low:
            return role
    prompt_low = (prompt or "").lower()
    for role in ("vfd", "inverter", "robot", "pump", "tank", "valve", "meter", "transmitter", "conveyor", "crane", "boiler", "chiller", "solar"):
        if role in prompt_low:
            return role
    return "generic"


class SvgArtisanAgent(BaseSpecialistAgent):
    name = "svg_artisan"
    role_tier = "svg_artisan"
    description = "Generates sanitized ISA-101 2D SVG symbols with semantic part-* animation hooks and data-port-* anchors."
    allowed_tools = ("generate_svg_asset",)

    def __init__(self, svg_generator: SvgAssetGenerator | None = None) -> None:
        self._svg_gen = svg_generator or SvgAssetGenerator()

    async def _generate_one(self, ctx: AgentContext, spec: dict[str, Any]) -> GeneratedAsset:
        if ctx.tool_registry.has_tool("generate_svg_asset"):
            res = await ctx.tool_registry.invoke("generate_svg_asset", spec, ctx.harness_ctx.actor)
            if isinstance(res, dict) and isinstance(res.get("asset"), dict):
                return GeneratedAsset.model_validate(res["asset"])
        return await self._svg_gen.generate(spec)

    async def execute(self, ctx: AgentContext) -> dict[str, Any]:
        await ctx.emit("agent_step", self.name, "Synthesizing sanitized ISA-101 2D SVG equipment symbols...")

        existing_filenames = {a.filename for a in ctx.assets if a.kind == "svg"}
        specs: list[dict[str, Any]] = []

        if ctx.blueprint.nodes:
            # Generate SVG symbols for unique component types (up to 3 primary symbols)
            seen_comp: set[str] = set()
            for node in ctx.blueprint.nodes:
                if node.componentId in seen_comp:
                    continue
                seen_comp.add(node.componentId)
                specs.append(
                    {
                        "name": node.label,
                        "isa_role": _infer_svg_role(ctx.envelope.prompt, node.componentId),
                        "label": node.label[:20],
                        "accent_color": "#22C3E6",
                    }
                )
                if len(specs) >= 3:
                    break
        else:
            role = _infer_svg_role(ctx.envelope.prompt)
            specs.append(
                {
                    "name": f"ISA-101 {role.upper()} Symbol",
                    "isa_role": role,
                    "label": role.upper(),
                    "accent_color": "#22C3E6",
                }
            )

        generated_count = 0
        for spec in specs:
            asset = await self._generate_one(ctx, spec)
            if asset.filename not in existing_filenames:
                ctx.assets.append(asset)
                existing_filenames.add(asset.filename)
                generated_count += 1

        note = f"SvgArtisan generated {generated_count} sanitized ISA-101 2D SVG symbol(s)."
        ctx.review_notes.append(note)
        await ctx.emit("agent_step", self.name, note, {"svg_count": generated_count})
        return {"generated": generated_count}
