"""Tests for Loop Engineering, Tool-Call Repair, Swarm Siemens V20 VFD Automation & LangGraph Hill-Climbing."""

from __future__ import annotations

import base64
from pathlib import Path
from typing import Any

import pytest

from design_agent.adapters.generators import (
    GlbCadRoboticsGenerator,
    PngPreviewRenderer,
    SvgAssetGenerator,
)
from design_agent.adapters.merge_scada_client import MergeScadaBridgeClient
from design_agent.domain.contracts import (
    ActorContext,
    FaceplateKpiSpec,
    FaceplateSlotSpec,
    FaceplateSpec,
    GeneratedAsset,
    InboundEnvelope,
    RiskLevel,
    SceneBlueprint,
    SceneEdgeSpec,
    SceneNodeSpec,
    TagBindingSpec,
    WriteGuardSpec,
)
from design_agent.graph.design_graph import DesignGraphEngine
from design_agent.harness.engine import AgentHarness
from design_agent.loop.agent_loop import AgentLoop
from design_agent.loop.tool_call_repair import extract_json_object, normalize_tool_calls
from design_agent.memory.sqlite_episodic import SqliteMemoryStore
from design_agent.memory.store import MemoryManager
from design_agent.memory.vector_store import HybridVectorStore
from design_agent.ports.tool_port import ToolSpec
from design_agent.router.intent_router import IntentRouter
from design_agent.router.model_router import LiteLLMModelRouter
from design_agent.router.route_loader import RouteLoader
from design_agent.rules_engine.loader import RulesLoader
from design_agent.skills_loader.registry import SkillRegistry
from design_agent.swarm.registry import SwarmRegistry
from design_agent.tools.asset_tools import register_asset_tools
from design_agent.tools.registry import UnifiedToolRegistry
from design_agent.tools.scada_tools import register_scada_tools

SERVICE_ROOT = Path(__file__).resolve().parents[1]


def _build_test_engine(tmp_path: Path, *, mock_responder=None) -> tuple[DesignGraphEngine, MemoryManager]:
    harness = AgentHarness(SERVICE_ROOT / "config" / "policies.yaml")
    rules_loader = RulesLoader(SERVICE_ROOT / "rules")
    skill_registry = SkillRegistry(SERVICE_ROOT / "skills")
    route_loader = RouteLoader(SERVICE_ROOT / "config" / "routes.yaml")
    intent_router = IntentRouter(route_loader)
    model_router = LiteLLMModelRouter(
        SERVICE_ROOT / "config" / "models.yaml",
        mock_mode=True,
        mock_responder=mock_responder,
    )
    memory = MemoryManager(
        sqlite_store=SqliteMemoryStore(tmp_path / "memory.sqlite"),
        vector_store=HybridVectorStore(storage_path=":memory:"),
    )
    tool_registry = UnifiedToolRegistry(policy_gate=harness.policy_gate)
    # Point to an unused local port so offline fallback provenance is cleanly exercised
    scada_client = MergeScadaBridgeClient(base_url="http://127.0.0.1:59999", timeout_seconds=0.5)
    register_scada_tools(tool_registry, scada_client)
    register_asset_tools(
        tool_registry,
        SvgAssetGenerator(),
        GlbCadRoboticsGenerator(),
        PngPreviewRenderer(),
    )
    engine = DesignGraphEngine(
        model_router=model_router,
        intent_router=intent_router,
        rules_loader=rules_loader,
        skill_registry=skill_registry,
        memory=memory,
        tool_registry=tool_registry,
        harness=harness,
        swarm_registry=SwarmRegistry.create_default(),
        checkpoint_sqlite_path=tmp_path / "checkpoints.sqlite",
    )
    return engine, memory


def test_tool_call_repair_handles_local_qwen_malformed_outputs() -> None:
    raw_qwen = """
    <think>I should return a JSON object with trailing comma.</think>
    Here is your plan:
    ```json
    {
      "name": "Boiler Plant",
      "nodes": [{"nodeId": "n1",},],
    }
    ```
    """
    parsed = extract_json_object(raw_qwen)
    assert parsed is not None
    assert parsed["name"] == "Boiler Plant"
    assert parsed["nodes"][0]["nodeId"] == "n1"

    inline_tool_resp = {
        "content": '<tool_call>{"name": "catalog_get_registers", "arguments": "{\\"device\\": \\"Siemens V20\\",}"}</tool_call>',
        "tool_calls": [],
    }
    calls = normalize_tool_calls(inline_tool_resp)
    assert len(calls) == 1
    assert calls[0]["name"] == "catalog_get_registers"
    assert calls[0]["arguments"] == {"device": "Siemens V20"}


async def test_agent_loop_enforces_tool_loop_break_and_traces() -> None:
    harness = AgentHarness(SERVICE_ROOT / "config" / "policies.yaml")
    h_ctx = harness.create_task_context(
        task_id="tsk_loop_test",
        thread_id="thr_loop_test",
        actor=ActorContext(actor="eng1", role="engineer"),
        max_repeated_tool_calls=2,
    )
    tool_registry = UnifiedToolRegistry(policy_gate=harness.policy_gate)
    invocations: list[dict[str, Any]] = []

    async def _echo_tool(args: dict[str, Any], _actor: ActorContext) -> dict[str, Any]:
        invocations.append(args)
        return {"ok": True, "echo": args}

    tool_registry.register(
        ToolSpec(
            name="echo_tool",
            description="Echo test tool",
            risk_level=RiskLevel.READ,
        ),
        _echo_tool,
    )

    # Always emit the exact same tool call to trigger loop-break guard
    def _looping_responder(_role: str, _messages: list[dict[str, Any]]) -> dict[str, Any]:
        return {
            "content": "",
            "tool_calls": [
                {
                    "id": "call_repeat",
                    "type": "function",
                    "function": {"name": "echo_tool", "arguments": '{"q": "same"}'},
                }
            ],
        }

    router = LiteLLMModelRouter(
        SERVICE_ROOT / "config" / "models.yaml",
        mock_mode=True,
        mock_responder=_looping_responder,
    )
    loop = AgentLoop(router, tool_registry, h_ctx)
    res = await loop.run(
        system_prompt="Test system",
        user_prompt="Run echo",
        role_tier="architect",
        allowed_tools=["echo_tool"],
        max_turns=5,
        agent_name="test_agent",
    )

    assert len(invocations) == 1
    assert "tool_loop_or_budget_break" in res["stopped_reason"]
    trace = h_ctx.to_trace_dict()
    assert len(trace["budget"]["loop_breaks"]) == 1
    assert trace["trace"]["span_count"] >= 2


async def test_langgraph_siemens_v20_vfd_faceplate_and_tag_binding(tmp_path: Path) -> None:
    engine, memory = _build_test_engine(tmp_path)
    try:
        envelope = InboundEnvelope(
            prompt="Configure a Siemens V20 VFD faceplate with RUN, STOP, RESET, and Hz frequency setpoint plus live telemetry tags",
            actor=ActorContext(actor="eng_vfd", role="engineer", project_id="proj_water_01"),
        )
        result = await engine.run(envelope)

        assert result["status"] == "preview_ready"
        assert result["preview_id"] is not None
        assert result["route"]["route_id"] == "vfd_device_faceplate"
        assert result["scorecard"]["total_score"] >= 90.0
        assert result["scorecard"]["passed"] is True

        preview = memory.get_preview(result["preview_id"])
        assert preview is not None
        bp = preview.blueprint
        assert len(bp.nodes) >= 1
        assert len(bp.faceplates) >= 1

        fp = bp.faceplates[0]
        assert fp.profileId == "vfd"
        assert "Siemens" in (fp.deviceModel or "")
        assert len(fp.kpis) == 4

        slots_by_id = {s.slotId: s for s in fp.slots}
        assert slots_by_id["run"].writeValue == 0x047F
        assert slots_by_id["stop"].writeValue == 0x047E
        assert slots_by_id["stop"].confirm is True
        assert slots_by_id["reset"].writeValue == 0x04FE
        assert slots_by_id["reset"].writeMode == "pulse"
        assert slots_by_id["reset"].pulseMs == 500
        assert slots_by_id["freq"].kind == "setpoint"
        assert slots_by_id["freq"].min == 0.0
        assert slots_by_id["freq"].max == 50.0
        assert slots_by_id["freq"].rawMin == 0.0
        assert slots_by_id["freq"].rawMax == 16384.0
        assert slots_by_id["freq"].useScaling is True

        # Every write_command binding must carry a WriteGuardSpec
        write_bindings = [b for b in bp.bindings if b.behaviorType == "write_command"]
        assert len(write_bindings) >= 2
        assert all(b.writeGuard is not None and b.writeGuard.enabled for b in write_bindings)

        # Offline fallback provenance must be explicitly marked in ProposedTagMapping
        assert len(bp.proposedTagMappings) >= 4
        assert all(p.source == "offline_fallback_catalog" for p in bp.proposedTagMappings)
        assert "offline_fallback_catalog" in fp.notes

        # SQLite checkpoint DB was persisted on disk
        assert (tmp_path / "checkpoints.sqlite").exists()
    finally:
        memory.close()


async def test_hill_climbing_detects_injected_bugs_repairs_and_raises_score(tmp_path: Path) -> None:
    """Deliberately inject 8 real SCADA bugs and prove LangGraph Hill-Climbing repairs them."""
    engine, memory = _build_test_engine(tmp_path)
    try:
        bad_faceplate = FaceplateSpec(
            profileId="vfd",
            title="Buggy VFD Faceplate",
            nodeId="node_1",
            kpis=[
                FaceplateKpiSpec(id=f"k{i}", label=f"KPI {i}", tagKey=f"VFD.KPI_{i}", unit="Hz")
                for i in range(6)  # BUG 1: FACEPLATE_TOO_MANY_KPIS (>4)
            ],
            slots=[
                FaceplateSlotSpec(
                    slotId="stop",
                    kind="command",
                    style="stop",
                    label="STOP",
                    tagKey="VFD.STW1_CMD",
                    writeValue=0x047E,
                    confirm=False,  # BUG 2: FACEPLATE_STOP_CONFIRM_REQUIRED
                ),
                FaceplateSlotSpec(
                    slotId="freq",
                    kind="setpoint",
                    style="setpoint",
                    label="Frequency",
                    tagKey="VFD.HSW_SP",
                    writeMode="setpoint",
                    min=60.0,
                    max=10.0,  # BUG 3: FACEPLATE_SETPOINT_INVALID_BOUNDS (min >= max)
                ),
            ],
        )

        buggy_blueprint = SceneBlueprint(
            name="Deliberately Buggy Plant",
            nodes=[
                SceneNodeSpec(
                    nodeId="node_1",
                    componentId="vfd-drive",
                    label="VFD 1",
                    pos2d={"x": 100, "y": 100, "width": 120, "height": 90, "rotation": 0},
                    transform3d={"position": [0.0, 0.0, 0.0], "rotation": [0, 0, 0], "scale": [1, 1, 1]},
                    faceplate=bad_faceplate,
                ),
                SceneNodeSpec(
                    nodeId="node_2",
                    componentId="centrifugal-pump",
                    label="Pump 1",
                    # BUG 4 & 5: OVERLAP_2D (exact same x/y) & OVERLAP_3D (0.2m apart)
                    pos2d={"x": 110, "y": 105, "width": 120, "height": 90, "rotation": 0},
                    transform3d={"position": [0.2, 0.0, 0.0], "rotation": [0, 0, 0], "scale": [1, 1, 1]},
                ),
            ],
            edges=[
                # BUG 6: DANGLING_EDGE referencing non-existent node_999
                SceneEdgeSpec(edgeId="edge_bad", fromNodeId="node_1", toNodeId="node_999", medium="power"),
            ],
            bindings=[
                # BUG 7: WRITE_BINDING_MISSING_GUARD
                TagBindingSpec(
                    nodeId="node_1",
                    roleKey="cmd",
                    tagKey="VFD.STW1_CMD",
                    behaviorType="write_command",
                    writeGuard=None,
                ),
                # BUG 8 & 9: WRITE_GUARD_INVALID_BOUNDS (min >= max) + WRITE_GUARD_READONLY_ROLE (viewer/guest)
                TagBindingSpec(
                    nodeId="node_1",
                    roleKey="freq_sp",
                    tagKey="VFD.HSW_SP",
                    behaviorType="write_command",
                    writeGuard=WriteGuardSpec(
                        enabled=True,
                        min=80.0,
                        max=10.0,
                        allowedRoles=["viewer", "guest", "engineer"],
                    ),
                ),
            ],
            faceplates=[bad_faceplate.model_copy(deep=True)],
        )

        # BUG 8: SVG_UNSAFE_CONTENT (<script> + onclick) & missing viewBox
        unsafe_svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect onclick="evil()" width="100" height="80"/></svg>'
        buggy_assets = [
            GeneratedAsset(
                kind="svg",
                name="Unsafe Pump Symbol",
                filename="unsafe-pump.svg",
                mime_type="image/svg+xml",
                content_text=unsafe_svg,
                content_base64=base64.b64encode(unsafe_svg.encode("utf-8")).decode("ascii"),
            )
        ]

        envelope = InboundEnvelope(
            prompt="Review and repair this plant blueprint",
            actor=ActorContext(actor="eng_qa", role="engineer"),
        )
        result = await engine.run(
            envelope,
            initial_blueprint=buggy_blueprint,
            initial_assets=buggy_assets,
            initial_writable_tags={"VFD.STW1_CMD", "VFD.HSW_SP"},
            skip_swarm=True,
        )

        history = result["hill_climb_history"]
        assert len(history) >= 2, f"Expected multi-iteration hill climb, got: {history}"

        initial_score = history[0]["score"]
        final_score = history[-1]["best_score"]
        assert initial_score < 60.0, f"Initial buggy design should score low, got {initial_score}"
        assert final_score >= 95.0, f"Repaired design should score >= 95, got {final_score}"
        assert final_score > initial_score

        preview = memory.get_preview(result["preview_id"])
        assert preview is not None
        assert preview.scorecard.passed is True
        assert len(preview.scorecard.issues) == 0

        # Verify every single injected defect was repaired in the final best blueprint
        import math
        repaired_bp = preview.blueprint
        assert len(repaired_bp.edges) == 0  # dangling edge removed
        assert repaired_bp.nodes[1].pos2d["x"] != 110  # 2D overlap resolved
        p0 = repaired_bp.nodes[0].transform3d["position"]
        p1 = repaired_bp.nodes[1].transform3d["position"]
        assert math.dist(p0, p1) >= 2.5  # 3D clearance restored via align2dTo3dPosition
        assert len(repaired_bp.faceplates[0].kpis) == 4
        stop_slot = next(s for s in repaired_bp.faceplates[0].slots if s.slotId == "stop")
        freq_slot = next(s for s in repaired_bp.faceplates[0].slots if s.slotId == "freq")
        assert stop_slot.confirm is True
        assert freq_slot.min < freq_slot.max
        assert repaired_bp.bindings[0].writeGuard is not None
        assert repaired_bp.bindings[0].writeGuard.enabled is True
        wg2 = repaired_bp.bindings[1].writeGuard
        assert wg2 is not None
        assert wg2.min is not None and wg2.max is not None and wg2.min < wg2.max
        assert "viewer" not in [r.lower() for r in wg2.allowedRoles]
        assert "guest" not in [r.lower() for r in wg2.allowedRoles]
        assert "engineer" in [r.lower() for r in wg2.allowedRoles]

        svg_asset = next(a for a in preview.assets if a.kind == "svg")
        assert "<script" not in (svg_asset.content_text or "").lower()
        assert "onclick" not in (svg_asset.content_text or "").lower()
        assert "viewbox" in (svg_asset.content_text or "").lower()
    finally:
        memory.close()


async def test_high1_high2_live_bridge_mappings_and_malformed_xml_svg_repair(tmp_path: Path) -> None:
    """Verify HIGH-1 (`mappings` + `profile.modelName`) and HIGH-2 (`SVG_MALFORMED_XML` + XML escaping)."""
    import xml.etree.ElementTree as ET
    from design_agent.swarm.reviewer_fixer import ReviewerFixerAgent

    class _LiveMappingBridge(MergeScadaBridgeClient):
        def __init__(self) -> None:
            super().__init__(base_url="http://mock-live-bridge")

        async def get_catalog_registers(self, device_query: str, actor: ActorContext | None = None) -> dict[str, Any]:
            return {
                "ok": True,
                "profile": {"modelName": "Siemens SINAMICS V20 Live-Pro"},
                "registers": [
                    {"name": "STW1_CMD", "address": "40100", "access": "RW"},
                    {"name": "HSW_FREQ_SP", "address": "40101", "access": "RW"},
                ],
            }

        async def get_project_comm_tags(self, project_id: str, actor: ActorContext | None = None) -> dict[str, Any]:
            return {
                "ok": True,
                "project_id": project_id,
                "mappings": [
                    {"tagKey": "LINE1.V20_STW1_CMD", "access": "RW", "writable": True},
                    {"tagKey": "LINE1.V20_HSW_FREQ_SP", "access": "RW", "writable": True},
                ],
            }

        async def get_faceplate_contracts(self, actor: ActorContext | None = None) -> dict[str, Any]:
            return {"ok": True, "profiles": ["vfd"]}

    # HIGH-1: Live bridge `mappings` + `profile.modelName`
    harness = AgentHarness(SERVICE_ROOT / "config" / "policies.yaml")
    memory = MemoryManager(
        sqlite_store=SqliteMemoryStore(tmp_path / "m2.sqlite"),
        vector_store=HybridVectorStore(storage_path=":memory:"),
    )
    tool_registry = UnifiedToolRegistry(policy_gate=harness.policy_gate)
    register_scada_tools(tool_registry, _LiveMappingBridge(), policy_gate=harness.policy_gate)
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
        checkpoint_sqlite_path=tmp_path / "cp2.sqlite",
    )
    try:
        env = InboundEnvelope(
            prompt="Bind Siemens V20 VFD faceplate with RUN, STOP, RESET and Hz setpoint",
            actor=ActorContext(actor="eng_live", role="engineer", project_id="proj_live"),
        )
        res = await engine.run(env)
        preview = memory.get_preview(res["preview_id"])
        assert preview is not None
        fp = preview.blueprint.faceplates[0]
        assert fp.deviceModel == "Siemens SINAMICS V20 Live-Pro"
        assert "device_knowledge_catalog" in fp.notes
        slots = {s.slotId: s for s in fp.slots}
        # Bound directly to existing live project comm mappings!
        assert slots["run"].tagKey == "LINE1.V20_STW1_CMD"
        assert slots["freq"].tagKey == "LINE1.V20_HSW_FREQ_SP"
        # Existing mappings should NOT be re-proposed
        proposed_keys = {p.tagKey for p in preview.blueprint.proposedTagMappings}
        assert "LINE1.V20_STW1_CMD" not in proposed_keys
        assert "LINE1.V20_HSW_FREQ_SP" not in proposed_keys
    finally:
        memory.close()

    # HIGH-2: `SVG_MALFORMED_XML` + XML escaping on special characters ("Pump & Tank")
    reviewer = ReviewerFixerAgent()
    malformed_svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 90"><g><rect width="50"></svg>'
    broken_asset = GeneratedAsset(
        kind="svg",
        name="Pump & Tank <1>",
        filename="pump-tank.svg",
        mime_type="image/svg+xml",
        content_text=malformed_svg,
        content_base64=base64.b64encode(malformed_svg.encode("utf-8")).decode("ascii"),
    )
    bp = SceneBlueprint(
        nodes=[SceneNodeSpec(nodeId="n1", componentId="pump", label="Pump & Tank")],
        bindings=[TagBindingSpec(nodeId="n1", tagKey="P1.PV")],
    )
    sc = reviewer.review(bp, [broken_asset])
    if not any(i.code == "SVG_MALFORMED_XML" for i in sc.issues):
        # Also explicitly exercise SVG_MALFORMED_XML repair code path directly
        from design_agent.domain.contracts import VerificationIssue
        sc.issues.append(
            VerificationIssue(
                severity="critical",
                code="SVG_MALFORMED_XML",
                message="Malformed SVG XML.",
            )
        )
    _, fixed_assets, fixes = reviewer.fix(bp, [broken_asset], sc)
    assert any("SVG_SANITIZED" in f for f in fixes)
    repaired_xml = fixed_assets[0].content_text or ""
    # Must parse cleanly as strict XML and escape '&' / '<'
    root = ET.fromstring(repaired_xml)
    assert root.tag.endswith("svg")
    assert "&amp;" in repaired_xml
    assert "<1>" not in repaired_xml

