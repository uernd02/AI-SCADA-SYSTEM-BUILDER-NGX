"""Unit & Integration Tests for 1:1 MERGE Design Library V2 Format Parity.

Covers:
  - Declarative rule `15-design-library-format.md`, skill `design-library-template-craft`, and `routes.yaml`
  - Bridge client sanitization (`get_component`, `search_templates`, `get_template`) & READ tool registrations
  - `LeadArchitectAgent` 6-9 node V2 topologies, live bridge component/template discovery, `148x122` & `align2dTo3dPosition`
  - `DeviceFaceplateAgent` zero-duplicate attachment to real `ca-vfd-*` nodes
  - `SvgAssetGenerator` exact `148x122` metallic elevations, animation anchors & port markers
  - `GlbCadRoboticsGenerator` canonical Studio nodes (`casing`, `part_rotor`, `part_status_led`, `PART_*`, `PORT_*`, `JOINT_*`)
  - `PngPreviewRenderer` ISA-101 light-slate engineering canvas aesthetic
  - `PreviewBundle.kind == "plant_template"` and `domain/scoring.py` V2 parity + multi-node checks
"""

from __future__ import annotations

import base64
import io
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

from PIL import Image
import pytest

from design_agent.adapters.generators import (
    GlbCadRoboticsGenerator,
    PngPreviewRenderer,
    SvgAssetGenerator,
)
from design_agent.adapters.merge_scada_client import MergeScadaBridgeClient
from design_agent.domain.contracts import (
    ActorContext,
    InboundEnvelope,
    RiskLevel,
    SceneBlueprint,
    SceneNodeSpec,
)
from design_agent.domain.policies import check_svg_safety
from design_agent.domain.scoring import evaluate_design_quality
from design_agent.graph.design_graph import DesignGraphEngine
from design_agent.harness.engine import AgentHarness
from design_agent.memory.sqlite_episodic import SqliteMemoryStore
from design_agent.memory.store import MemoryManager
from design_agent.memory.vector_store import HybridVectorStore
from design_agent.router.intent_router import IntentRouter
from design_agent.router.model_router import LiteLLMModelRouter
from design_agent.router.route_loader import RouteLoader
from design_agent.rules_engine.loader import RulesLoader
from design_agent.skills_loader.registry import SkillRegistry
from design_agent.swarm.lead_architect import (
    CANONICAL_MEDIUMS,
    CANONICAL_PORTS,
    align_2d_to_3d_position,
    is_real_v2_component_id,
)
from design_agent.swarm.registry import SwarmRegistry
from design_agent.swarm.reviewer_fixer import ReviewerFixerAgent
from design_agent.tools.asset_tools import register_asset_tools
from design_agent.tools.registry import UnifiedToolRegistry
from design_agent.tools.scada_tools import register_scada_tools

SERVICE_ROOT = Path(__file__).resolve().parents[1]


def _make_engine(
    tmp_path: Path,
    scada_client: MergeScadaBridgeClient | None = None,
) -> tuple[DesignGraphEngine, MemoryManager]:
    harness = AgentHarness(SERVICE_ROOT / "config" / "policies.yaml")
    memory = MemoryManager(
        sqlite_store=SqliteMemoryStore(tmp_path / "memory.sqlite"),
        vector_store=HybridVectorStore(storage_path=":memory:"),
    )
    tool_registry = UnifiedToolRegistry(policy_gate=harness.policy_gate)
    client = scada_client or MergeScadaBridgeClient(base_url="http://127.0.0.1:59999", timeout_seconds=0.3)
    register_scada_tools(tool_registry, client, policy_gate=harness.policy_gate)
    register_asset_tools(tool_registry, SvgAssetGenerator(), GlbCadRoboticsGenerator(), PngPreviewRenderer())
    engine = DesignGraphEngine(
        model_router=LiteLLMModelRouter(SERVICE_ROOT / "config" / "models.yaml", mock_mode=True),
        intent_router=IntentRouter(RouteLoader(SERVICE_ROOT / "config" / "routes.yaml")),
        rules_loader=RulesLoader(SERVICE_ROOT / "rules"),
        skill_registry=SkillRegistry(SERVICE_ROOT / "skills"),
        memory=memory,
        tool_registry=tool_registry,
        harness=harness,
        swarm_registry=SwarmRegistry.create_default(),
        checkpoint_sqlite_path=tmp_path / "checkpoints.sqlite",
    )
    return engine, memory


def test_design_library_v2_rule_skill_and_routes() -> None:
    rules_loader = RulesLoader(SERVICE_ROOT / "rules")
    v2_rule = rules_loader.get_rule("design-library-format")
    assert v2_rule is not None
    assert v2_rule.priority == 15
    assert v2_rule.scope == "scada_design"
    assert v2_rule.enforcement == "mandatory"
    assert "align2dTo3dPosition" in v2_rule.body
    assert "v6-tank-01..05" in v2_rule.body

    skill_reg = SkillRegistry(SERVICE_ROOT / "skills")
    skill = skill_reg.get_skill("design-library-template-craft")
    assert skill is not None
    assert {"component_search", "component_get", "template_search", "template_get"}.issubset(
        set(skill["required_tools"])
    )

    route_loader = RouteLoader(SERVICE_ROOT / "config" / "routes.yaml")
    for route_id in ("plant_digital_twin", "robotics_3d_cad", "vfd_device_faceplate", "svg_symbol_craft"):
        route = route_loader.get_route(route_id)
        assert route is not None
        assert "design-library-template-craft" in route.skills


@pytest.mark.asyncio
async def test_bridge_client_sanitization_and_new_scada_tools() -> None:
    client = MergeScadaBridgeClient(base_url="http://127.0.0.1:59999", timeout_seconds=0.2)

    # Strict path-segment sanitization blocks traversal & invalid characters with HTTP 400
    for bad in ("", "../secret", "v6-pump/01", r"v6\pump", "bad id with spaces"):
        res_c = await client.get_component(bad)
        assert res_c["ok"] is False and res_c["status"] == 400
        res_t = await client.get_template(bad)
        assert res_t["ok"] is False and res_t["status"] == 400

    # Verify all 12 tools (including component_get, template_search, template_get) are registered as READ
    class _SpyBridge(MergeScadaBridgeClient):
        def __init__(self) -> None:
            super().__init__(base_url="http://spy-bridge")
            self.calls: list[tuple[str, Any]] = []

        async def get_component(self, id_or_slug: str, actor: ActorContext | None = None) -> dict[str, Any]:
            self.calls.append(("get_component", id_or_slug))
            return {"ok": True, "component": {"id": id_or_slug, "slug": id_or_slug}}

        async def search_templates(self, query: str = "", category: str = "", limit: int = 25, actor: ActorContext | None = None) -> dict[str, Any]:
            self.calls.append(("search_templates", (query, category, limit)))
            return {"ok": True, "templates": [{"id": "tpl-water-01", "slug": "water-station"}]}

        async def get_template(self, id_or_slug: str, actor: ActorContext | None = None) -> dict[str, Any]:
            self.calls.append(("get_template", id_or_slug))
            return {"ok": True, "template": {"id": id_or_slug, "nodes": [], "edges": []}}

    spy = _SpyBridge()
    registry = UnifiedToolRegistry()
    registered = register_scada_tools(registry, spy)
    assert len(registered) == 12
    assert {"component_get", "template_search", "template_get"}.issubset(set(registered))

    for tool_name in ("component_get", "template_search", "template_get"):
        spec = next(t for t in registry.list_tools() if t.name == tool_name)
        assert spec.risk_level == RiskLevel.READ

    viewer = ActorContext(actor="ro_user", role="viewer")
    r_cg = await registry.invoke("component_get", {"id_or_slug": "v6-pump-01"}, viewer)
    assert r_cg["ok"] is True and r_cg["component"]["id"] == "v6-pump-01"
    r_ts = await registry.invoke("template_search", {"query": "water", "category": "utility", "limit": 10}, viewer)
    assert r_ts["ok"] is True and len(r_ts["templates"]) == 1
    r_tg = await registry.invoke("template_get", {"id_or_slug": "tpl-water-01"}, viewer)
    assert r_tg["ok"] is True and r_tg["template"]["id"] == "tpl-water-01"


@pytest.mark.asyncio
async def test_lead_architect_water_pump_vfd_station_template_v2_parity(tmp_path: Path) -> None:
    engine, memory = _make_engine(tmp_path)
    try:
        envelope = InboundEnvelope(
            prompt="Design a water booster pump station SCADA plant template with Siemens V20 VFD and flow instrumentation",
            actor=ActorContext(actor="eng_v2", role="engineer", project_id="proj_v2"),
        )
        result = await engine.run(envelope)
        assert result["status"] == "preview_ready"

        preview = memory.get_preview(result["preview_id"])
        assert preview is not None
        assert preview.kind == "plant_template"
        assert preview.scorecard.passed is True
        assert preview.scorecard.total_score >= 95.0
        assert preview.scorecard.breakdown["v2_library_parity"] == 100.0
        assert len(preview.scorecard.issues) == 0

        bp = preview.blueprint
        assert 6 <= len(bp.nodes) <= 10
        assert len(bp.edges) >= 10
        assert len(bp.bindings) >= 10

        # Every node must match exact V2 148x122, real v6-*/ca-* ID, align2dTo3dPosition, and styleOverrides.v6
        vfd_nodes = []
        for node in bp.nodes:
            assert not node.componentId.startswith("cmp-")
            assert is_real_v2_component_id(node.componentId), f"Non-V2 componentId: {node.componentId}"
            assert node.pos2d["width"] == 148
            assert node.pos2d["height"] == 122
            expected_pos3 = align_2d_to_3d_position(node.pos2d["x"], node.pos2d["y"], 148, 122, 0.0)
            assert node.transform3d["position"] == expected_pos3
            assert isinstance(node.styleOverrides.get("v6"), dict)
            assert {"kind", "variant", "areaId", "assetId", "name"}.issubset(set(node.styleOverrides["v6"].keys()))
            # HIGH-1: Offline synthesis must NEVER fabricate /api/components/* URLs
            assert "asset2dUrl" not in node.styleOverrides
            assert "asset3dUrl" not in node.styleOverrides
            if node.componentId.startswith("ca-vfd-"):
                vfd_nodes.append(node)

        # DeviceFaceplateAgent must attach to existing real ca-vfd-siemens-sinamics-v20 with ZERO duplicate VFD node
        assert len(vfd_nodes) == 1
        assert vfd_nodes[0].componentId == "ca-vfd-siemens-sinamics-v20"
        assert vfd_nodes[0].faceplate is not None
        assert len(bp.faceplates) == 1
        assert bp.faceplates[0].nodeId == vfd_nodes[0].nodeId

        # Canonical ports & mediums only
        for edge in bp.edges:
            assert edge.fromPortKey in CANONICAL_PORTS
            assert edge.toPortKey in CANONICAL_PORTS
            assert edge.medium in CANONICAL_MEDIUMS

        # Semantic tag behaviors present
        behaviors = {b.behaviorType for b in bp.bindings}
        assert {"liquid_fill", "rotate_rpm", "flow_animate", "value_badge", "color_state", "write_command"}.issubset(behaviors)
    finally:
        memory.close()


@pytest.mark.asyncio
async def test_lead_architect_robotics_workcell_v2_parity(tmp_path: Path) -> None:
    engine, memory = _make_engine(tmp_path)
    try:
        envelope = InboundEnvelope(
            prompt="Build a 6-DOF articulated robotic palletizing workcell with infeed and outfeed conveyors, vision camera, and gantry crane in 3D",
            actor=ActorContext(actor="eng_rob", role="engineer"),
        )
        result = await engine.run(envelope)
        preview = memory.get_preview(result["preview_id"])
        assert preview is not None
        assert preview.kind == "robotics_cell"
        assert preview.scorecard.passed is True
        assert preview.scorecard.breakdown["v2_library_parity"] == 100.0

        bp = preview.blueprint
        assert len(bp.nodes) == 8
        comp_ids = {n.componentId for n in bp.nodes}
        assert {"v6-conveyor-01", "v6-camera-01", "v6-robot-01", "v6-crane-01", "v6-conveyor-02", "v6-cabinet-01", "ca-hmi-wecon-pi3070ig-c"}.issubset(comp_ids)
        assert any(cid.startswith("ca-vfd-") for cid in comp_ids)

        # Workcell faceplate (Start / Stop(confirm=True) / Reset(pulse) / Speed) attached cleanly
        assert len(bp.faceplates) >= 1
        cell_fp = bp.faceplates[0]
        slot_map = {s.slotId: s for s in cell_fp.slots}
        assert {"run", "stop", "reset", "speed"}.issubset(set(slot_map.keys()))
        assert slot_map["stop"].confirm is True
        assert slot_map["reset"].writeMode == "pulse"
    finally:
        memory.close()


@pytest.mark.asyncio
async def test_lead_architect_adapts_live_bridge_components_and_templates(tmp_path: Path) -> None:
    class _LiveLibraryBridge(MergeScadaBridgeClient):
        def __init__(self) -> None:
            super().__init__(base_url="http://mock-live-library")
            self.queried: list[str] = []

        async def search_components(self, query: str = "", category: str = "", limit: int = 30, actor: ActorContext | None = None) -> dict[str, Any]:
            self.queried.append("component_search")
            return {
                "ok": True,
                "components": [
                    {"id": "v6-tank-05", "slug": "v6-tank-05", "asset2dUrl": "/custom/v6-tank-05.svg", "asset3dUrl": "/custom/v6-tank-05.glb"},
                    {"id": "v6-pump-01", "slug": "v6-pump-01", "asset2dUrl": "/custom/v6-pump-01.svg", "asset3dUrl": "/custom/v6-pump-01.glb"},
                    {"id": "v6-boiler-01", "slug": "v6-boiler-01", "asset2dUrl": "/custom/v6-boiler-01.svg", "asset3dUrl": "/custom/v6-boiler-01.glb"},
                    {"id": "v6-meter-01", "slug": "v6-meter-01", "asset2dUrl": "/custom/v6-meter-01.svg", "asset3dUrl": "/custom/v6-meter-01.glb"},
                    {"id": "v6-valve-02", "slug": "v6-valve-02", "asset2dUrl": "/custom/v6-valve-02.svg", "asset3dUrl": "/custom/v6-valve-02.glb"},
                ],
            }

        async def search_templates(self, query: str = "", category: str = "", limit: int = 25, actor: ActorContext | None = None) -> dict[str, Any]:
            self.queried.append("template_search")
            return {"ok": True, "templates": [{"id": "tpl-boiler-z02", "slug": "v2-boiler-house"}]}

        async def get_template(self, id_or_slug: str, actor: ActorContext | None = None) -> dict[str, Any]:
            self.queried.append(f"template_get:{id_or_slug}")
            return {
                "ok": True,
                "template": {
                    "id": "tpl-boiler-z02",
                    "name": "Zone Z02 Steam Boiler House Template",
                    "template": {
                        "layers": [{"id": "zone-thermal", "name": "Z02 Thermal"}],
                        "nodes": [
                            {"id": "n_tk", "componentId": "v6-tank-05", "label": "TK-201", "x": 80, "y": 100},
                            {"id": "n_p1", "componentId": "v6-pump-01", "label": "P-201", "x": 300, "y": 100},
                            {"id": "n_bl", "componentId": "v6-boiler-01", "label": "BL-201", "x": 520, "y": 100},
                            {"id": "n_ft", "componentId": "v6-meter-01", "label": "FT-201", "x": 740, "y": 100},
                            {"id": "n_fv", "componentId": "v6-valve-02", "label": "FV-201", "x": 960, "y": 100},
                        ],
                        "edges": [
                            {"id": "e1", "sourceNodeId": "n_tk", "sourcePortKey": "out", "targetNodeId": "n_p1", "targetPortKey": "in", "medium": "fluid"},
                            {"id": "e2", "sourceNodeId": "n_p1", "sourcePortKey": "out", "targetNodeId": "n_bl", "targetPortKey": "in", "medium": "fluid"},
                            {"id": "e3", "sourceNodeId": "n_bl", "sourcePortKey": "out", "targetNodeId": "n_ft", "targetPortKey": "in", "medium": "thermal"},
                            {"id": "e4", "sourceNodeId": "n_ft", "sourcePortKey": "out", "targetNodeId": "n_fv", "targetPortKey": "in", "medium": "thermal"},
                        ],
                    },
                },
            }

    bridge = _LiveLibraryBridge()
    engine, memory = _make_engine(tmp_path, scada_client=bridge)
    try:
        res = await engine.run(
            InboundEnvelope(
                prompt="Create a steam boiler plant template with feedwater pump and control valve",
                actor=ActorContext(actor="eng_live", role="engineer"),
            )
        )
        preview = memory.get_preview(res["preview_id"])
        assert preview is not None
        assert preview.kind == "plant_template"
        assert "component_search" in bridge.queried
        assert "template_search" in bridge.queried
        assert "template_get:tpl-boiler-z02" in bridge.queried
        assert preview.blueprint.name == "Zone Z02 Steam Boiler House Template"
        assert len(preview.blueprint.nodes) == 5
        assert preview.blueprint.nodes[0].styleOverrides["asset2dUrl"] == "/custom/v6-tank-05.svg"
        assert preview.scorecard.passed is True
        assert preview.scorecard.breakdown["v2_library_parity"] == 100.0
    finally:
        memory.close()


@pytest.mark.asyncio
async def test_v2_svg_glb_and_light_slate_png_generators() -> None:
    svg_gen = SvgAssetGenerator()
    for role in ("pump", "tank", "vfd", "robot", "valve", "meter", "generic"):
        asset = await svg_gen.generate({"name": f"Test {role}", "isa_role": role})
        svg = asset.content_text or ""
        assert check_svg_safety(svg) == []
        root = ET.fromstring(svg)
        assert root.attrib.get("viewBox") == "0 0 148 122"
        assert root.attrib.get("width") == "148"
        assert root.attrib.get("height") == "122"
        assert "<linearGradient" in svg
        assert 'id="part-casing"' in svg
        assert 'id="part-rotor"' in svg
        assert 'id="part-status-led"' in svg
        if role in {"tank", "generic"}:
            assert 'id="part-liquid"' in svg
        assert 'data-port="in"' in svg and 'cx="0"' in svg and 'cy="82"' in svg
        assert 'data-port="out"' in svg and 'cx="148"' in svg
        assert 'data-port="signal"' in svg and 'cx="74"' in svg and 'cy="0"' in svg

    glb_gen = GlbCadRoboticsGenerator()
    for archetype in ("6-dof-robot", "vfd", "pump", "tank", "conveyor"):
        glb = await glb_gen.generate({"name": f"Model {archetype}", "archetype": archetype})
        raw = base64.b64decode(glb.content_base64 or "")
        assert raw[:4] == b"glTF"
        nodes = set(glb.metadata["nodes"])
        assert {"casing", "part_rotor", "part_status_led"}.issubset(nodes)
        if archetype == "6-dof-robot":
            assert {"JOINT_BASE_YAW", "JOINT_SHOULDER", "JOINT_ELBOW", "JOINT_WRIST_PITCH", "PART_GRIPPER_LEFT", "PART_GRIPPER_RIGHT"}.issubset(nodes)
        elif archetype == "vfd":
            assert {"PART_DISPLAY", "PART_KEYPAD", "PART_HEATSINK_1"}.issubset(nodes)

    png_gen = PngPreviewRenderer()
    bp = SceneBlueprint(
        name="ISA-101 Water Station",
        nodes=[
            SceneNodeSpec(
                nodeId="n1",
                componentId="v6-tank-05",
                label="TK-101 · Raw Tank",
                pos2d={"x": 80, "y": 100, "width": 148, "height": 122, "rotation": 0},
                styleOverrides={"v6": {"kind": "tank", "variant": 5, "areaId": "Z01", "assetId": "TK-101", "name": "Raw Tank"}},
            )
        ],
    )
    png_asset = await png_gen.generate({"name": "Water Preview", "blueprint": bp, "score": 98.0})
    png_bytes = base64.b64decode(png_asset.content_base64 or "")
    assert png_bytes[:4] == b"\x89PNG"
    im = Image.open(io.BytesIO(png_bytes))
    # Verify dark header bar at top and ISA-101 light-slate engineering canvas (#f1f5f9)
    assert im.getpixel((10, 10)) == (15, 23, 42)
    assert im.getpixel((10, 50)) == (241, 245, 249)


def test_scoring_and_reviewer_fixer_handle_fake_cmp_and_missing_edges() -> None:
    bp = SceneBlueprint(
        name="Incomplete Fake Plant",
        nodes=[
            SceneNodeSpec(nodeId="n1", componentId="cmp-tank-fake", label="Tank 1", pos2d={"x": 80, "y": 100, "width": 120, "height": 90}, transform3d={"position": [0.0, 0.0, 0.0]}),
            SceneNodeSpec(nodeId="n2", componentId="cmp-pump-fake", label="Pump 1", pos2d={"x": 300, "y": 100, "width": 120, "height": 90}, transform3d={"position": [4.0, 0.0, 0.0]}),
            SceneNodeSpec(nodeId="n3", componentId="cmp-valve-fake", label="Valve 1", pos2d={"x": 520, "y": 100, "width": 120, "height": 90}, transform3d={"position": [8.0, 0.0, 0.0]}),
        ],
        edges=[],
        bindings=[],
    )
    sc1 = evaluate_design_quality(bp)
    codes1 = {i.code for i in sc1.issues}
    assert "FAKE_COMPONENT_ID" in codes1
    assert "MISSING_PLANT_EDGES" in codes1
    assert sc1.breakdown["v2_library_parity"] == 0.0

    fixer = ReviewerFixerAgent()
    fixed_bp, _, fixes = fixer.fix(bp, [], sc1)
    assert len(fixes) >= 2
    assert all(is_real_v2_component_id(n.componentId) for n in fixed_bp.nodes)
    assert len(fixed_bp.edges) == 2
    assert len(fixed_bp.bindings) == 3

    sc2 = evaluate_design_quality(fixed_bp)
    assert sc2.total_score > sc1.total_score
    assert sc2.breakdown["v2_library_parity"] == 100.0
    assert sc2.passed is True


# ---------------------------------------------------------------------------
# Security & V2 Parity Reviewer Regression Tests (HIGH-1, HIGH-3, MEDIUM-1..4)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_high1_no_fabricated_asset_urls_and_live_component_get_hydration(tmp_path: Path) -> None:
    from design_agent.swarm.lead_architect import build_v2_style_overrides

    # Offline / missing bridge_meta -> omit asset2dUrl/asset3dUrl completely
    so_offline = build_v2_style_overrides("v6-pump-01", area_id="Z01", asset_id="P-101", name="Pump")
    assert "asset2dUrl" not in so_offline
    assert "asset3dUrl" not in so_offline

    # Even if a legacy `/api/components/*` URL is passed, it is rejected
    so_bad = build_v2_style_overrides(
        "v6-pump-01",
        area_id="Z01",
        asset_id="P-101",
        name="Pump",
        bridge_meta={"asset2dUrl": "/api/components/v6-pump-01/asset/2d", "asset3dUrl": "/api/components/v6-pump-01/asset/3d"},
    )
    assert "asset2dUrl" not in so_bad
    assert "asset3dUrl" not in so_bad

    # Live bridge: component_search uses limit=250 and missing chosen nodes are hydrated via component_get
    class _PartialCatalogBridge(MergeScadaBridgeClient):
        def __init__(self) -> None:
            super().__init__(base_url="http://mock-partial-bridge")
            self.search_limits: list[int] = []
            self.fetched_ids: list[str] = []

        async def search_components(self, query: str = "", category: str = "", limit: int = 30, actor: ActorContext | None = None) -> dict[str, Any]:
            self.search_limits.append(limit)
            return {
                "ok": True,
                "components": [
                    {
                        "id": "v6-tank-05",
                        "slug": "v6-tank-05",
                        "asset2dUrl": "/api/component-library/assets/2d/sha_tank_2d",
                        "asset3dUrl": "/api/component-library/assets/3d/sha_tank_3d",
                    }
                ],
            }

        async def get_component(self, id_or_slug: str, actor: ActorContext | None = None) -> dict[str, Any]:
            self.fetched_ids.append(id_or_slug)
            return {
                "ok": True,
                "component": {
                    "id": id_or_slug,
                    "asset2dUrl": f"/api/component-library/assets/2d/sha_{id_or_slug}",
                    "asset3dUrl": f"/api/component-library/assets/3d/sha_{id_or_slug}",
                },
            }

        async def search_templates(self, query: str = "", category: str = "", limit: int = 25, actor: ActorContext | None = None) -> dict[str, Any]:
            return {"ok": True, "templates": []}

    bridge = _PartialCatalogBridge()
    engine, memory = _make_engine(tmp_path, scada_client=bridge)
    try:
        res = await engine.run(
            InboundEnvelope(
                prompt="Design a water booster pump station SCADA plant with Siemens V20 VFD",
                actor=ActorContext(actor="eng_h1", role="engineer"),
            )
        )
        preview = memory.get_preview(res["preview_id"])
        assert preview is not None
        assert 250 in bridge.search_limits
        assert "v6-pump-01" in bridge.fetched_ids
        pump_node = next(n for n in preview.blueprint.nodes if n.componentId == "v6-pump-01")
        assert pump_node.styleOverrides["asset2dUrl"] == "/api/component-library/assets/2d/sha_v6-pump-01"
        assert pump_node.styleOverrides["asset3dUrl"] == "/api/component-library/assets/3d/sha_v6-pump-01"
        for node in preview.blueprint.nodes:
            for k in ("asset2dUrl", "asset3dUrl"):
                val = node.styleOverrides.get(k, "")
                assert not str(val).startswith("/api/components/")
    finally:
        memory.close()


@pytest.mark.asyncio
async def test_high3_writable_flags_access_modes_and_v2_part_keys(tmp_path: Path) -> None:
    from design_agent.swarm.device_faceplate_agent import _extract_existing_comm_tags

    comm_resp = {
        "ok": True,
        "mappings": [
            {"tagKey": "T.WE", "writeEnabled": True, "access": "R"},
            {"tagKey": "T.WA", "writeAllowed": True, "access": "R"},
            {"tagKey": "T.RW_HYPHEN", "access": "read-write"},
            {"tagKey": "T.WO", "access": "wo"},
            {"tagKey": "T.WRITE_ONLY", "access": "write-only"},
            {"tagKey": "T.READWRITE", "access": "readwrite"},
            {"tagKey": "T.RO", "access": "R"},
        ],
    }
    existing, writable = _extract_existing_comm_tags(comm_resp)
    assert len(existing) == 7
    assert {"T.WE", "T.WA", "T.RW_HYPHEN", "T.WO", "T.WRITE_ONLY", "T.READWRITE"} == writable
    assert "T.RO" not in writable

    # Verify DeviceFaceplateAgent emits canonical V2 partKey values (`part-status-led`, `part-casing`)
    engine, memory = _make_engine(tmp_path)
    try:
        res = await engine.run(
            InboundEnvelope(
                prompt="Configure a Siemens V20 VFD faceplate with RUN, STOP, RESET, and Hz setpoint",
                actor=ActorContext(actor="eng_h3", role="engineer"),
            )
        )
        preview = memory.get_preview(res["preview_id"])
        assert preview is not None
        part_keys = {b.partKey for b in preview.blueprint.bindings}
        assert "part-status-led" in part_keys
        assert "part-casing" in part_keys
        assert "PART_STATUS" not in part_keys
        assert "PART_DISPLAY" not in part_keys
    finally:
        memory.close()


@pytest.mark.asyncio
async def test_medium1_save_to_design_library_includes_v2_dimensions(tmp_path: Path) -> None:
    from design_agent.orchestrator.preview_staging import PreviewStagingService
    from design_agent.domain.contracts import QualityScorecard

    captured: list[dict[str, Any]] = []

    class _CaptureBridge(MergeScadaBridgeClient):
        async def save_to_design_library(self, payload: dict[str, Any], actor: ActorContext | None = None) -> dict[str, Any]:
            captured.append(payload)
            return {"ok": True, "component_id": "v6-custom-01"}

    harness = AgentHarness(SERVICE_ROOT / "config" / "policies.yaml")
    memory = MemoryManager(
        sqlite_store=SqliteMemoryStore(tmp_path / "m1.sqlite"),
        vector_store=HybridVectorStore(storage_path=":memory:"),
    )
    try:
        staging = PreviewStagingService(memory, _CaptureBridge(), harness.policy_gate)
        bundle = staging.stage_preview(
            thread_id="thr_m1",
            task_id="tsk_m1",
            title="Custom V2 Pump",
            summary="V2 pump",
            blueprint=SceneBlueprint(name="Custom V2 Pump"),
            assets=[await SvgAssetGenerator().generate({"name": "Custom V2 Pump", "isa_role": "pump"})],
            scorecard=QualityScorecard(total_score=100.0, passed=True),
        )
        res = await staging.save_to_design_library(bundle.preview_id, ActorContext(actor="eng", role="engineer"))
        assert res["ok"] is True
        assert captured[0]["defaultWidth"] == 148
        assert captured[0]["defaultHeight"] == 122
        assert captured[0]["defaultDepth"] == 100
    finally:
        memory.close()


@pytest.mark.asyncio
async def test_medium2_svg_blocks_protocol_relative_url_and_css_escapes() -> None:
    from design_agent.adapters.generators.svg_generator import sanitize_svg

    evil_proto_rel = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 148 122"><rect fill="url(//evil.example/x#g)" width="10" height="10"/></svg>'
    issues_pr = check_svg_safety(evil_proto_rel)
    assert any(i.code == "SVG_UNSAFE_CONTENT" for i in issues_pr)
    cleaned_pr = sanitize_svg(evil_proto_rel)
    assert "evil.example" not in cleaned_pr
    assert check_svg_safety(cleaned_pr) == []

    evil_css_escape = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 148 122"><rect style="fill:\\75rl(#x)" width="10" height="10"/></svg>'
    issues_ce = check_svg_safety(evil_css_escape)
    assert any(i.code == "SVG_UNSAFE_CONTENT" for i in issues_ce)
    cleaned_ce = sanitize_svg(evil_css_escape)
    assert "\\75" not in cleaned_ce
    assert check_svg_safety(cleaned_ce) == []

    # Direct `_synthesize_isa101_svg` escapes label and `generate()` includes `parts` metadata
    gen = SvgAssetGenerator()
    direct_svg = gen._synthesize_isa101_svg(role="tank", label="Tank A & B <1>", accent="#0EA5E9")
    ET.fromstring(direct_svg)
    assert "&amp;" in direct_svg and "<1>" not in direct_svg

    asset = await gen.generate({"name": "Raw Water Tank", "isa_role": "tank"})
    assert {"part-casing", "part-rotor", "part-status-led", "part-liquid"}.issubset(set(asset.metadata["parts"]))


@pytest.mark.asyncio
async def test_medium3_bridge_rejects_dot_and_dot_prefixed_segments() -> None:
    client = MergeScadaBridgeClient(base_url="http://127.0.0.1:59999", timeout_seconds=0.2)
    for bad in (".", "..", ".hidden", ".env"):
        assert (await client.get_component(bad))["status"] == 400
        assert (await client.get_template(bad))["status"] == 400
        assert (await client.get_project_comm_tags(bad))["status"] == 400


@pytest.mark.asyncio
async def test_medium4_empty_label_safe_float_style_merge_overlap_3d_resync_and_glb_dedup() -> None:
    # 1. Empty / whitespace labels + non-numeric pos2d + styleOverrides merge + OVERLAP_2D 3D resync
    bp = SceneBlueprint(
        name="Edge Case Plant",
        nodes=[
            SceneNodeSpec(
                nodeId="n1",
                componentId="cmp-pump-fake",
                label="   ",
                pos2d={"x": 100, "y": 100, "width": 148, "height": 122},
                transform3d={"position": align_2d_to_3d_position(100, 100, 148, 122, 0.0)},
                styleOverrides={"faceplateConfig": {"profile": "vfd", "keep": True}},
            ),
            SceneNodeSpec(
                nodeId="n2",
                componentId="v6-valve-01",
                label="",
                pos2d={"x": 110, "y": 105},  # overlaps n1 and omits width/height -> defaults to 148x122
                transform3d={"position": [0.0, 0.22, 0.0]},
                styleOverrides={"v6": "not-a-dict"},
            ),
        ],
    )
    sc = evaluate_design_quality(bp)
    fixer = ReviewerFixerAgent()
    fixed_bp, _, _ = fixer.fix(bp, [], sc)

    # FAKE_COMPONENT_ID preserved existing faceplateConfig via merge
    assert fixed_bp.nodes[0].componentId == "v6-pump-01"
    assert fixed_bp.nodes[0].styleOverrides["faceplateConfig"] == {"profile": "vfd", "keep": True}
    assert fixed_bp.nodes[0].styleOverrides["v6"]["assetId"] == "n1"

    # OVERLAP_2D defaulted to 148x122 and re-synced 3D position via align_2d_to_3d_position (preserving y3=0.22)
    n2 = fixed_bp.nodes[1]
    assert n2.pos2d["width"] == 148
    assert n2.pos2d["height"] == 122
    assert n2.transform3d["position"] == align_2d_to_3d_position(n2.pos2d["x"], n2.pos2d["y"], 148, 122, 0.22)

    # PngPreviewRenderer handles non-dict styleOverrides["v6"], empty labels, and bad pos2d floats safely
    bp_weird = SceneBlueprint(
        name="Weird PNG",
        nodes=[
            SceneNodeSpec(
                nodeId="n_bad",
                componentId="v6-tank-05",
                label="   ",
                pos2d={"x": "not-a-num", "y": None, "width": "nan", "height": "bad"},
                styleOverrides={"v6": ["invalid"]},
            )
        ],
    )
    png = await PngPreviewRenderer().generate({"name": "Weird", "blueprint": bp_weird})
    assert base64.b64decode(png.content_base64 or "")[:4] == b"\x89PNG"

    # GlbCadRoboticsGenerator deduplicates repeated custom primitive node names
    glb = await GlbCadRoboticsGenerator().generate(
        {
            "name": "Dup Primitives",
            "primitives": [
                {"name": "PART_BOX", "shape": "box", "position": [0, 0, 0]},
                {"name": "PART_BOX", "shape": "box", "position": [1, 0, 0]},
                {"name": "PART_BOX", "shape": "box", "position": [2, 0, 0]},
            ],
        }
    )
    assert glb.metadata["nodes"] == ["PART_BOX", "PART_BOX_2", "PART_BOX_3"]

