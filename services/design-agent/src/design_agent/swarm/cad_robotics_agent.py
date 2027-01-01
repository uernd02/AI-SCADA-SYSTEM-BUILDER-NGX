"""CAD & Robotics 3D Specialist Agent — Compiles parametric 3D glTF 2.0 (.glb) & 6-DOF robot models."""

from __future__ import annotations

from typing import Any

from ..adapters.generators import GlbCadRoboticsGenerator
from ..domain.contracts import GeneratedAsset
from .base_agent import AgentContext, BaseSpecialistAgent


def _infer_glb_archetype(prompt: str, component_id: str = "") -> str:
    combined = f"{component_id} {prompt}".lower()
    if any(k in combined for k in ("robot", "6-dof", "arm", "cobot", "palletizer", "kinematic", "joint")):
        return "6-dof-robot"
    if any(k in combined for k in ("vfd", "drive", "inverter", "siemens", "abb", "delta", "panel")):
        return "vfd"
    if any(k in combined for k in ("tank", "vessel", "silo", "boiler")):
        return "tank"
    if any(k in combined for k in ("conveyor", "belt", "gantry", "agv")):
        return "conveyor"
    return "pump"


class CadRoboticsAgent(BaseSpecialistAgent):
    name = "cad_robotics_agent"
    role_tier = "cad_robotics"
    description = "Generates parametric 3D CAD and 6-DOF articulated robotics glTF 2.0 (.glb) meshes with PART_*/JOINT_*/PORT_* nodes."
    allowed_tools = ("generate_glb_asset",)

    def __init__(self, glb_generator: GlbCadRoboticsGenerator | None = None) -> None:
        self._glb_gen = glb_generator or GlbCadRoboticsGenerator()

    async def _generate_one(self, ctx: AgentContext, spec: dict[str, Any]) -> GeneratedAsset:
        if ctx.tool_registry.has_tool("generate_glb_asset"):
            res = await ctx.tool_registry.invoke("generate_glb_asset", spec, ctx.harness_ctx.actor)
            if isinstance(res, dict) and isinstance(res.get("asset"), dict):
                return GeneratedAsset.model_validate(res["asset"])
        return await self._glb_gen.generate(spec)

    async def execute(self, ctx: AgentContext) -> dict[str, Any]:
        await ctx.emit(
            "agent_step",
            self.name,
            "Compiling parametric 3D glTF 2.0 (.glb) CAD / robotics meshes...",
        )

        existing_filenames = {a.filename for a in ctx.assets if a.kind == "glb"}
        specs: list[dict[str, Any]] = []
        prompt_low = ctx.envelope.prompt.lower()

        is_robotics = any(
            k in prompt_low
            for k in ("robot", "robotic", "6-dof", "arm", "cobot", "palletizer", "workcell", "kinematic")
        )

        if is_robotics:
            specs.append({"name": "6-DOF Articulated Robot Arm", "archetype": "6-dof-robot"})
            if "conveyor" in prompt_low or "workcell" in prompt_low:
                specs.append({"name": "Workcell Belt Conveyor", "archetype": "conveyor"})
        elif ctx.blueprint.nodes:
            seen_arch: set[str] = set()
            for node in ctx.blueprint.nodes:
                arch = _infer_glb_archetype(ctx.envelope.prompt, node.componentId)
                if arch in seen_arch:
                    continue
                seen_arch.add(arch)
                specs.append({"name": node.label, "archetype": arch})
                if len(specs) >= 2:
                    break
        else:
            arch = _infer_glb_archetype(ctx.envelope.prompt)
            specs.append({"name": f"3D {arch.upper()} Model", "archetype": arch})

        generated_count = 0
        nodes_summary: list[str] = []
        for spec in specs:
            asset = await self._generate_one(ctx, spec)
            if asset.filename not in existing_filenames:
                ctx.assets.append(asset)
                existing_filenames.add(asset.filename)
                generated_count += 1
                nodes_summary.extend(asset.metadata.get("nodes", []))

        note = (
            f"CadRoboticsAgent compiled {generated_count} glTF 2.0 (.glb) asset(s) "
            f"with {len(nodes_summary)} semantic 3D hierarchy node(s)."
        )
        ctx.review_notes.append(note)
        await ctx.emit(
            "agent_step",
            self.name,
            note,
            {"glb_count": generated_count, "nodes": nodes_summary[:16]},
        )
        return {"generated": generated_count, "nodes": nodes_summary}
