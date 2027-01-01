"""Unit & integration tests for the Harness Engineering layer."""

from __future__ import annotations

import asyncio
from pathlib import Path

import pytest

from design_agent.domain.contracts import (
    ActorContext,
    FaceplateSlotSpec,
    FaceplateSpec,
    GeneratedAsset,
    QualityScorecard,
    RiskLevel,
    SceneBlueprint,
    SceneNodeSpec,
    VerificationIssue,
)
from design_agent.domain.scoring import evaluate_design_quality
from design_agent.harness import (
    AgentHarness,
    BudgetGuard,
    HillClimber,
    PolicyGate,
    TaskHarnessContext,
    TraceRecorder,
    compute_args_hash,
)

SERVICE_ROOT = Path(__file__).resolve().parents[1]
POLICIES_YAML = SERVICE_ROOT / "config" / "policies.yaml"


class _FakeClock:
    def __init__(self, start: float = 100.0) -> None:
        self.now = start

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


# ---------------------------------------------------------------------------
# BudgetGuard
# ---------------------------------------------------------------------------


def test_budget_guard_steps_tools_and_timeout() -> None:
    clock = _FakeClock()
    guard = BudgetGuard(
        max_steps=2,
        max_tool_calls=3,
        timeout_seconds=10.0,
        max_repeated_tool_calls=3,
        clock=clock,
    )

    assert guard.record_step("plan")[0] is True
    assert guard.record_step("architect")[0] is True
    # LOW-4: at exact max_steps (2/2), check_budget() accurately reports within_budget=True
    assert guard.steps == 2
    assert guard.check_budget()[0] is True
    assert guard.snapshot()["within_budget"] is True
    # Exceeding max_steps (3rd step) is still strictly rejected
    ok, reason = guard.record_step("extra")
    assert ok is False
    assert "Max graph steps exceeded" in reason
    assert guard.steps == 2

    # Tool calls within limit
    assert guard.record_tool_call("search", compute_args_hash({"q": "v20"}))[0] is True
    assert guard.record_tool_call("search", compute_args_hash({"q": "acs380"}))[0] is True
    assert guard.record_tool_call("tags", compute_args_hash({"project": "p1"}))[0] is True
    assert guard.tool_calls == 3
    assert guard.check_budget()[0] is True
    ok_tool, reason_tool = guard.record_tool_call("extra_tool", "h99")
    assert ok_tool is False
    assert "Max tool calls exceeded" in reason_tool
    assert guard.tool_calls == 3

    # Timeout check
    clock.advance(10.5)
    assert guard.elapsed_seconds == pytest.approx(10.5)
    ok_budget, budget_reason = guard.check_budget()
    assert ok_budget is False
    assert "timeout" in budget_reason.lower()


def test_budget_guard_repeated_tool_loop_detection() -> None:
    guard = BudgetGuard(max_steps=10, max_tool_calls=20, max_repeated_tool_calls=3)
    h1 = compute_args_hash({"device": "Siemens V20"})
    h2 = compute_args_hash({"device": "ABB ACS380"})

    assert guard.check_tool_loop("catalog_search", h1)[0] is True
    assert guard.check_tool_loop("catalog_search", h1)[0] is True
    # Different args do not trip the loop
    assert guard.check_tool_loop("catalog_search", h2)[0] is True
    # 3rd identical call trips the loop breaker
    ok, reason = guard.check_tool_loop("catalog_search", h1)
    assert ok is False
    assert "Tool loop detected" in reason
    assert len(guard.snapshot()["loop_breaks"]) == 1


# ---------------------------------------------------------------------------
# TraceRecorder
# ---------------------------------------------------------------------------


def test_trace_recorder_spans_events_and_secret_redaction() -> None:
    custom_secret = "super-secret-custom-token-987654"
    recorder = TraceRecorder(
        task_id="tsk_01",
        thread_id="thr_01",
        extra_secrets=[custom_secret],
    )

    with recorder.start_span(
        "call_model sk-proj-1234567890abcdef",
        agent="architect",
        metadata={
            "auth": "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload",
            "nested": ["AIzaSyD1234567890abcdef", {"custom": custom_secret}],
        },
    ) as span:
        recorder.record_event(
            "error",
            "Failed with x-goog-api-key: AIzaSyTestKey1234567890 and gsk_1234567890abcdef",
            agent="model_router",
            data={"raw": f"leaked {custom_secret}"},
        )
        span.set_metadata("note", "token=sk-live-secret12345678")

    exported = recorder.to_dict()
    serialized = str(exported)

    assert exported["span_count"] == 1
    assert exported["event_count"] == 1
    assert exported["spans"][0]["status"] == "ok"
    assert exported["spans"][0]["duration_ms"] is not None
    assert exported["events"][0]["span_id"] == exported["spans"][0]["span_id"]

    # Zero raw secret leakage anywhere in exported trace
    for forbidden in (
        "sk-proj-1234567890abcdef",
        "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
        "AIzaSyD1234567890abcdef",
        "AIzaSyTestKey1234567890",
        "gsk_1234567890abcdef",
        "sk-live-secret12345678",
        custom_secret,
    ):
        assert forbidden not in serialized
    assert "[redacted]" in serialized


# ---------------------------------------------------------------------------
# HillClimber
# ---------------------------------------------------------------------------


def test_hill_climber_monotonic_no_regression_and_target_stop() -> None:
    climber = HillClimber(target_score=90.0, max_iterations=4, min_improvement=2.0)

    bp1 = SceneBlueprint(name="Draft v1")
    sc1 = QualityScorecard(total_score=72.0, iteration=1, passed=False)
    assert climber.record_candidate(bp1, [], sc1) is True
    cont1, _ = climber.should_continue(sc1)
    assert cont1 is True

    bp2 = SceneBlueprint(name="Improved v2")
    sc2 = QualityScorecard(total_score=84.0, iteration=2, passed=False)
    assert climber.record_candidate(bp2, [], sc2) is True
    # Mutating caller's bp2 afterwards MUST NOT mutate climber.best_blueprint
    bp2.name = "Corrupted externally"
    assert climber.best_blueprint is not None
    assert climber.best_blueprint.name == "Improved v2"

    # Regressing candidate MUST be rejected and trigger plateau/regression stop
    bp3 = SceneBlueprint(name="Broken v3")
    sc3 = QualityScorecard(total_score=65.0, iteration=3, passed=False)
    assert climber.record_candidate(bp3, [], sc3) is False
    assert climber.best_blueprint.name == "Improved v2"
    assert climber.best_scorecard is not None
    assert climber.best_scorecard.total_score == 84.0

    cont3, reason3 = climber.should_continue(sc3)
    assert cont3 is False
    assert "plateau_detected" in reason3
    assert climber.history[-1]["regressed"] is True
    assert climber.history[-1]["accepted"] is False


def test_hill_climber_with_real_domain_scorer() -> None:
    climber = HillClimber(target_score=88.0, max_iterations=4, min_improvement=1.0)

    # Iteration 1: overlapping 2D/3D nodes & unsafe STOP slot without confirm
    bad_bp = SceneBlueprint(
        name="Pump Station v1",
        nodes=[
            SceneNodeSpec(
                nodeId="pump-1",
                componentId="centrifugal_pump",
                label="Pump 1",
                pos2d={"x": 100, "y": 100, "width": 120, "height": 90},
                transform3d={"position": [0.0, 0.0, 0.0], "rotation": [0, 0, 0], "scale": [1, 1, 1]},
                faceplate=FaceplateSpec(
                    profileId="vfd",
                    title="VFD Pump 1",
                    nodeId="pump-1",
                    slots=[
                        FaceplateSlotSpec(
                            slotId="stop",
                            kind="command",
                            label="STOP",
                            tagKey="vfd1.stw1",
                            confirm=False,
                        )
                    ],
                ),
            ),
            SceneNodeSpec(
                nodeId="tank-1",
                componentId="storage_tank",
                label="Tank 1",
                pos2d={"x": 110, "y": 105, "width": 120, "height": 90},
                transform3d={"position": [0.2, 0.0, 0.0], "rotation": [0, 0, 0], "scale": [1, 1, 1]},
            ),
        ],
    )
    sc1 = evaluate_design_quality(bad_bp, iteration=1, target_score=88.0)
    assert sc1.total_score < 88.0
    climber.record_candidate(bad_bp, [], sc1)
    assert climber.should_continue(sc1)[0] is True

    # Iteration 2: fixed spacing + confirm=True on STOP + safe SVG asset
    good_bp = bad_bp.model_copy(deep=True)
    good_bp.nodes[1].pos2d = {"x": 380, "y": 100, "width": 120, "height": 90}
    good_bp.nodes[1].transform3d = {"position": [4.0, 0.0, 0.0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}
    assert good_bp.nodes[0].faceplate is not None
    good_bp.nodes[0].faceplate.slots[0].confirm = True

    svg_asset = GeneratedAsset(
        kind="svg",
        name="Pump Symbol",
        filename="pump.svg",
        mime_type="image/svg+xml",
        content_text="<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 120 90'><circle cx='60' cy='45' r='30'/></svg>",
    )
    sc2 = evaluate_design_quality(good_bp, assets=[svg_asset], iteration=2, target_score=88.0)
    assert sc2.passed is True
    assert sc2.total_score >= 95.0
    assert climber.record_candidate(good_bp, [svg_asset], sc2) is True

    cont2, reason2 = climber.should_continue(sc2)
    assert cont2 is False
    assert "target_reached" in reason2


def test_hill_climber_stops_on_max_iterations() -> None:
    climber = HillClimber(target_score=95.0, max_iterations=2, min_improvement=1.0)
    bp = SceneBlueprint(name="Test")

    sc1 = QualityScorecard(
        total_score=70.0,
        iteration=1,
        passed=False,
        issues=[VerificationIssue(severity="medium", code="X", message="m")],
    )
    climber.record_candidate(bp, [], sc1)
    assert climber.should_continue(sc1)[0] is True

    sc2 = QualityScorecard(total_score=80.0, iteration=2, passed=False)
    climber.record_candidate(bp, [], sc2)
    cont, reason = climber.should_continue(sc2)
    assert cont is False
    assert "max_iterations_reached" in reason


# ---------------------------------------------------------------------------
# PolicyGate & AgentHarness
# ---------------------------------------------------------------------------


def test_policy_gate_rbac_and_preview_before_live_apply() -> None:
    gate = PolicyGate(POLICIES_YAML)
    assert gate.always_preview_before_live_apply is True
    assert gate.require_revision_backup_on_apply is True

    viewer = ActorContext(actor="alice", role="viewer")
    operator = ActorContext(actor="bob", role="operator")
    engineer = ActorContext(actor="carol", role="engineer")
    admin = ActorContext(actor="dave", role="admin")

    # RBAC matrix
    assert gate.is_role_authorized(viewer, RiskLevel.READ)[0] is True
    assert gate.is_role_authorized(viewer, RiskLevel.DRAFT)[0] is False
    assert gate.is_role_authorized(operator, RiskLevel.DRAFT)[0] is True
    assert gate.is_role_authorized(operator, RiskLevel.MUTATE)[0] is False
    assert gate.is_role_authorized(engineer, RiskLevel.MUTATE)[0] is True
    assert gate.is_role_authorized(engineer, RiskLevel.DESTRUCTIVE)[0] is False
    assert gate.is_role_authorized(admin, RiskLevel.DESTRUCTIVE)[0] is True

    # Preview-before-live-apply rule
    ok_un_staged, reason_un_staged = gate.check_live_apply(
        engineer, preview_staged=False, explicit_user_approval=True
    )
    assert ok_un_staged is False
    assert "PreviewBundle" in reason_un_staged

    ok_no_approval, reason_no_approval = gate.check_live_apply(
        engineer, preview_staged=True, explicit_user_approval=False
    )
    assert ok_no_approval is False
    assert "explicit user approval" in reason_no_approval.lower()

    ok_approved, _ = gate.check_live_apply(
        engineer, preview_staged=True, explicit_user_approval=True
    )
    assert ok_approved is True

    # Viewer still denied even with preview + approval
    ok_viewer, _ = gate.check_live_apply(
        viewer, preview_staged=True, explicit_user_approval=True
    )
    assert ok_viewer is False

    # Export formats
    assert gate.is_export_format_allowed("glb")[0] is True
    assert gate.is_export_format_allowed(".svg")[0] is True
    assert gate.is_export_format_allowed("exe")[0] is False


def test_agent_harness_creates_isolated_task_contexts() -> None:
    harness = AgentHarness(POLICIES_YAML)
    assert harness.max_concurrent_tasks == 8

    ctx = harness.create_task_context(
        task_id="tsk_100",
        thread_id="thr_100",
        actor=ActorContext(actor="eng1", role="engineer"),
        target_score=90.0,
    )
    assert isinstance(ctx, TaskHarnessContext)
    assert ctx.budget.max_steps == 24
    assert ctx.budget.max_tool_calls == 40
    assert ctx.hill_climber.target_score == 90.0
    assert ctx.authorize(RiskLevel.MUTATE)[0] is True
    assert ctx.authorize(RiskLevel.DESTRUCTIVE)[0] is False
    assert ctx.record_step("route")[0] is True
    assert ctx.record_tool_call("catalog_search", "abc")[0] is True

    trace_bundle = ctx.to_trace_dict()
    assert trace_bundle["task_id"] == "tsk_100"
    assert trace_bundle["budget"]["steps"] == 1
    assert trace_bundle["budget"]["tool_calls"] == 1
    assert trace_bundle["trace"]["event_count"] >= 3


# ---------------------------------------------------------------------------
# Security & Concurrency Regression Tests (CRIT-2, HIGH-4, MED-12, LOW-5)
# ---------------------------------------------------------------------------


def test_crit2_agent_harness_default_actor_is_fail_closed_viewer() -> None:
    harness = AgentHarness(POLICIES_YAML)
    ctx = harness.create_task_context(task_id="tsk_anon", thread_id="thr_anon")

    assert ctx.actor.actor == "anonymous"
    assert ctx.actor.role == "viewer"
    assert ctx.actor.is_admin is False
    assert ctx.authorize(RiskLevel.READ)[0] is True
    assert ctx.authorize(RiskLevel.DRAFT)[0] is False
    assert ctx.authorize(RiskLevel.MUTATE)[0] is False
    assert ctx.authorize(RiskLevel.DESTRUCTIVE)[0] is False


def test_high4_unsafe_higher_score_cannot_beat_safe_passing_design() -> None:
    climber = HillClimber(target_score=95.0, max_iterations=4, min_improvement=1.0)

    safe_bp = SceneBlueprint(name="Safe Passing Blueprint")
    safe_sc = QualityScorecard(total_score=88.0, iteration=1, passed=True, issues=[])
    assert climber.record_candidate(safe_bp, [], safe_sc) is True

    # Higher numeric total_score (96.0) but passed=False with a critical safety issue!
    unsafe_bp = SceneBlueprint(name="Unsafe Higher Score Blueprint")
    unsafe_sc = QualityScorecard(
        total_score=96.0,
        iteration=2,
        passed=False,
        issues=[
            VerificationIssue(
                severity="critical",
                code="FACEPLATE_SLOT_NON_WRITABLE_TAG",
                message="Bound write slot to read-only motor current register",
            )
        ],
    )
    assert climber.record_candidate(unsafe_bp, [], unsafe_sc) is False
    assert climber.best_blueprint is not None
    assert climber.best_blueprint.name == "Safe Passing Blueprint"
    assert climber.best_scorecard is not None
    assert climber.best_scorecard.total_score == 88.0
    assert climber.history[-1]["regressed"] is True

    # should_continue() must NOT stop for target_score when passed=False
    climber2 = HillClimber(target_score=85.0, max_iterations=4)
    unpassed_high_sc = QualityScorecard(total_score=92.0, iteration=1, passed=False, issues=[])
    climber2.record_candidate(SceneBlueprint(name="Unpassed"), [], unpassed_high_sc)
    cont, reason = climber2.should_continue(unpassed_high_sc)
    assert cont is True
    assert "continue" in reason


@pytest.mark.asyncio
async def test_med12_trace_recorder_concurrent_asyncio_spans_isolated() -> None:
    recorder = TraceRecorder(task_id="tsk_parallel", thread_id="thr_parallel")
    span_ids: dict[str, str] = {}

    async def specialist(name: str, delay_before: float, delay_mid: float) -> None:
        await asyncio.sleep(delay_before)
        with recorder.start_span(f"{name}_work", agent=name) as span:
            span_ids[name] = span.span_id
            recorder.record_event("step", f"{name} start", agent=name)
            await asyncio.sleep(delay_mid)
            recorder.record_event("step", f"{name} mid", agent=name)
            await asyncio.sleep(0.01)
            recorder.record_event("step", f"{name} end", agent=name)

    await asyncio.gather(
        specialist("svg_artisan", 0.0, 0.03),
        specialist("cad_robotics", 0.01, 0.01),
        specialist("device_faceplate", 0.005, 0.02),
    )

    assert len(span_ids) == 3
    assert recorder.current_span_id() is None

    for event in recorder.events:
        expected_span_id = span_ids[event["agent"]]
        assert event["span_id"] == expected_span_id


def test_low5_policy_gate_atomic_reload_preserves_last_known_good(tmp_path: Path) -> None:
    policy_file = tmp_path / "policies.yaml"
    policy_file.write_text(
        "harness:\n  max_graph_steps: 15\nstaging:\n  always_preview_before_live_apply: true\n",
        encoding="utf-8",
    )
    gate = PolicyGate(policy_file)
    assert gate.harness_config["max_graph_steps"] == 15

    # Corrupt file with invalid YAML syntax -> reload must keep last-known-good state
    policy_file.write_text("harness: [unclosed", encoding="utf-8")
    reloaded = gate.reload()
    assert reloaded["harness"]["max_graph_steps"] == 15
    assert gate.always_preview_before_live_apply is True

