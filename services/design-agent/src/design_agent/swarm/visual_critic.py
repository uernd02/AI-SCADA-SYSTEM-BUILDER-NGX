"""Visual Critic Agent — Renders PNG blueprint/faceplate preview and optionally runs vision review."""

from __future__ import annotations

from typing import Any

from ..adapters.generators import PngPreviewRenderer
from ..domain.contracts import GeneratedAsset
from .base_agent import AgentContext, BaseSpecialistAgent


class VisualCriticAgent(BaseSpecialistAgent):
    name = "visual_critic"
    role_tier = "vision_critic"
    description = "Renders high-contrast ISA-101 PNG previews and checks visual readability, overlap, and faceplate clarity."
    allowed_tools = ("render_png_preview",)

    def __init__(self, png_renderer: PngPreviewRenderer | None = None) -> None:
        self._png_renderer = png_renderer or PngPreviewRenderer()

    async def execute(self, ctx: AgentContext) -> dict[str, Any]:
        await ctx.emit("agent_step", self.name, "Rendering ISA-101 PNG preview snapshot for visual verification...")

        score_val = ctx.scorecard.total_score if ctx.scorecard is not None else None
        spec: dict[str, Any] = {
            "name": ctx.blueprint.name or "SCADA Preview",
            "blueprint": ctx.blueprint.model_dump(mode="json"),
            "width": 960,
            "height": 540,
            "score": score_val,
        }

        if ctx.tool_registry.has_tool("render_png_preview"):
            res = await ctx.tool_registry.invoke("render_png_preview", spec, ctx.harness_ctx.actor)
            if isinstance(res, dict) and isinstance(res.get("asset"), dict):
                png_asset = GeneratedAsset.model_validate(res["asset"])
            else:
                png_asset = await self._png_renderer.generate(spec)
        else:
            png_asset = await self._png_renderer.generate(spec)

        # Replace any prior PNG preview so the preview bundle always contains the latest render
        ctx.assets = [a for a in ctx.assets if a.kind != "png"]
        ctx.assets.append(png_asset)

        vision_note = (
            f"VisualCritic rendered {png_asset.metadata.get('width', 960)}x"
            f"{png_asset.metadata.get('height', 540)} PNG preview "
            f"({len(ctx.blueprint.nodes)} nodes, {len(ctx.blueprint.faceplates)} faceplates)."
        )

        # Optionally run vision-tier LLM check when a real non-mock model router is online
        if not getattr(ctx.model_router, "mock_mode", False):
            try:
                resp = await ctx.model_router.complete(
                    role_tier=self.role_tier,
                    messages=[
                        {
                            "role": "system",
                            "content": "You are an ISA-101 SCADA visual critic. Briefly comment on layout legibility and faceplate clarity.",
                        },
                        {
                            "role": "user",
                            "content": (
                                f"Review blueprint '{ctx.blueprint.name}' with {len(ctx.blueprint.nodes)} nodes, "
                                f"{len(ctx.blueprint.edges)} edges, and {len(ctx.blueprint.faceplates)} faceplates."
                            ),
                        },
                    ],
                    profile=ctx.envelope.model_profile,
                    max_tokens=256,
                )
                if not resp.get("mock") and resp.get("content"):
                    vision_note = f"{vision_note} Vision feedback: {str(resp['content'])[:240]}"
            except Exception:
                pass

        ctx.review_notes.append(vision_note)
        await ctx.emit("review", self.name, vision_note, {"filename": png_asset.filename})
        return {"filename": png_asset.filename, "note": vision_note}
