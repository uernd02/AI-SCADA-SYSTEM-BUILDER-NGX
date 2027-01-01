"""LangGraph Stateful Design Engine — Multi-Agent Swarm + Verify-Review-Fix Hill-Climbing Graph.

Graph topology:
    START -> intake_route -> recall_context -> swarm_execute -> generate_assets
          -> verify_and_review --(HillClimber.should_continue)--> bug_fix_climb -> verify_and_review
                               --(target / plateau / max_iter)--> stage_preview -> END
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any

from langgraph.graph import END, START, StateGraph

from ..domain.contracts import (
    AgentEvent,
    ChatMessage,
    GeneratedAsset,
    InboundEnvelope,
    PreviewBundle,
    QualityScorecard,
    RouteDecision,
    SceneBlueprint,
    TaskStatus,
)
from ..domain.policies import redact_secrets
from ..harness.engine import AgentHarness, TaskHarnessContext
from ..memory.store import MemoryManager
from ..ports.model_port import ModelRouterPort
from ..ports.tool_port import ToolRegistryPort
from ..router.intent_router import IntentRouter
from ..rules_engine.loader import RulesLoader
from ..skills_loader.registry import SkillRegistry
from ..swarm.base_agent import AgentContext, EventEmitter
from ..swarm.registry import SwarmRegistry
from ..swarm.reviewer_fixer import ReviewerFixerAgent
from .checkpoints import open_async_checkpointer
from .state import DesignGraphState


@dataclass
class _TaskRunBindings:
    harness_ctx: TaskHarnessContext
    emit_event: EventEmitter | None = None
    skip_swarm: bool = False


def _infer_preview_kind(route_id: str, prompt: str) -> str:
    low = (prompt or "").lower()
    if "plant template" in low or "template" in low:
        return "plant_template"
    if route_id == "robotics_3d_cad" or any(k in low for k in ("robot", "6-dof", "workcell")):
        return "robotics_cell"
    if route_id == "vfd_device_faceplate":
        return "faceplate_update"
    if route_id == "svg_symbol_craft":
        return "component_asset"
    return "scene_blueprint"


class DesignGraphEngine:
    """Compiles and executes the LangGraph stateful Design Builder AI workflow."""

    def __init__(
        self,
        *,
        model_router: ModelRouterPort,
        intent_router: IntentRouter,
        rules_loader: RulesLoader,
        skill_registry: SkillRegistry,
        memory: MemoryManager,
        tool_registry: ToolRegistryPort,
        harness: AgentHarness,
        swarm_registry: SwarmRegistry | None = None,
        preview_staging: Any | None = None,
        checkpoint_sqlite_path: str | Path | None = None,
    ) -> None:
        self.model_router = model_router
        self.intent_router = intent_router
        self.rules_loader = rules_loader
        self.skill_registry = skill_registry
        self.memory = memory
        self.tool_registry = tool_registry
        self.harness = harness
        self.swarm_registry = swarm_registry or SwarmRegistry.create_default()
        self.preview_staging = preview_staging
        self.checkpoint_sqlite_path = checkpoint_sqlite_path
        self._active_runs: dict[str, _TaskRunBindings] = {}

    def _get_bindings(self, state: DesignGraphState) -> _TaskRunBindings:
        task_id = str(state["envelope"]["task_id"])
        return self._active_runs[task_id]

    async def _emit(
        self,
        state: DesignGraphState,
        kind: str,
        agent: str,
        message: str,
        data: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        env = state["envelope"]
        event = AgentEvent(
            thread_id=str(env["thread_id"]),
            task_id=str(env["task_id"]),
            kind=kind,
            agent=agent,
            message=message,
            data=data or {},
        )
        bindings = self._get_bindings(state)
        bindings.harness_ctx.tracer.record_event(kind, message, agent=agent, data=data or {})
        if bindings.emit_event is not None:
            await bindings.emit_event(event)
        return event.model_dump(mode="json")

    def _build_agent_ctx(self, state: DesignGraphState) -> AgentContext:
        bindings = self._get_bindings(state)
        envelope = InboundEnvelope.model_validate(state["envelope"])
        route = RouteDecision.model_validate(state["route"])
        blueprint = SceneBlueprint.model_validate(state.get("blueprint") or {})
        assets = [GeneratedAsset.model_validate(a) for a in (state.get("assets") or [])]
        scorecard = (
            QualityScorecard.model_validate(state["scorecard"])
            if state.get("scorecard")
            else None
        )
        return AgentContext(
            envelope=envelope,
            route=route,
            harness_ctx=bindings.harness_ctx,
            model_router=self.model_router,
            tool_registry=self.tool_registry,
            rules_text=state.get("rules_text", ""),
            skills_text=state.get("skills_text", ""),
            memory_context=dict(state.get("memory_context") or {}),
            blueprint=blueprint,
            assets=assets,
            writable_tags=set(state.get("writable_tags") or []),
            scorecard=scorecard,
            review_notes=list(state.get("review_notes") or []),
            iteration=int(state.get("iteration", 1)),
            emit_event=bindings.emit_event,
        )

    # ------------------------------------------------------------------
    # LangGraph Nodes
    # ------------------------------------------------------------------

    async def _node_intake_route(self, state: DesignGraphState) -> DesignGraphState:
        bindings = self._get_bindings(state)
        envelope = InboundEnvelope.model_validate(state["envelope"])

        with bindings.harness_ctx.tracer.start_span("graph.intake_route", agent="intent_router"):
            bindings.harness_ctx.record_step("intake_route", agent="intent_router")
            route = self.intent_router.route(
                envelope.prompt,
                context=envelope.metadata,
            )
            # Align HillClimber target score with route policy
            bindings.harness_ctx.hill_climber.target_score = route.hill_climb_target_score

            # Upsert thread & persist inbound user message in Working Memory
            self.memory.upsert_thread(
                envelope.thread_id,
                project_id=envelope.actor.project_id,
                scene_id=envelope.actor.scene_id,
            )
            self.memory.record_message(
                envelope.thread_id,
                ChatMessage(role="user", content=envelope.prompt),
            )

            events = list(state.get("events") or [])
            events.append(
                await self._emit(
                    state,
                    "routed",
                    "intent_router",
                    f"Routed to '{route.route_id}' (agents={route.agents}, target_score={route.hill_climb_target_score}).",
                    {"route": route.model_dump(mode="json")},
                )
            )

        return {
            "route": route.model_dump(mode="json"),
            "status": TaskStatus.RUNNING.value,
            "events": events,
        }

    async def _node_recall_context(self, state: DesignGraphState) -> DesignGraphState:
        bindings = self._get_bindings(state)
        envelope = InboundEnvelope.model_validate(state["envelope"])
        route = RouteDecision.model_validate(state["route"])

        with bindings.harness_ctx.tracer.start_span("graph.recall_context", agent="memory"):
            bindings.harness_ctx.record_step("recall_context", agent="memory")

            # Determine active rule scopes from route
            scopes = ["global", "scada_design", "design", "quality"]
            if "faceplate" in route.route_id or "device_faceplate_agent" in route.agents:
                scopes.append("faceplate")
            rules_text = self.rules_loader.render_rules_prompt(scopes=scopes)

            matched_skills = self.skill_registry.match_skills(
                envelope.prompt,
                route_skills=route.skills,
                max_skills=4,
            )
            skill_ids = [s["id"] for s in matched_skills] or list(route.skills)
            skills_text = self.skill_registry.render_skills_prompt(skill_ids)

            raw_mem = self.memory.build_context_bundle(
                envelope.thread_id,
                envelope.prompt,
                project_id=envelope.actor.project_id,
                message_limit=12,
                episodic_limit=4,
                semantic_limit=4,
            )
            mem_serializable = {
                "thread_id": raw_mem["thread_id"],
                "project_id": raw_mem["project_id"],
                "message_count": len(raw_mem.get("messages") or []),
                "episodic": list(raw_mem.get("episodic") or []),
                "semantic": list(raw_mem.get("semantic") or []),
                "recent_preview_ids": [p.preview_id for p in (raw_mem.get("recent_previews") or [])],
            }

            events = list(state.get("events") or [])
            events.append(
                await self._emit(
                    state,
                    "agent_step",
                    "memory",
                    f"Hydrated context: {len(skill_ids)} skill(s), {len(mem_serializable['episodic'])} episodic note(s).",
                    {"skills": skill_ids, "episodic_hits": len(mem_serializable["episodic"])},
                )
            )

        return {
            "rules_text": rules_text,
            "skills_text": skills_text,
            "memory_context": mem_serializable,
            "events": events,
        }

    async def _node_swarm_execute(self, state: DesignGraphState) -> DesignGraphState:
        bindings = self._get_bindings(state)
        ctx = self._build_agent_ctx(state)
        events = list(state.get("events") or [])

        with bindings.harness_ctx.tracer.start_span("graph.swarm_execute", agent="swarm"):
            bindings.harness_ctx.record_step("swarm_execute", agent="swarm")
            if not bindings.skip_swarm:
                # Primary design & engineering agents (asset & review agents run in dedicated nodes)
                primary_order = ["lead_architect", "device_faceplate_agent"]
                selected_agents = [a for a in primary_order if a in ctx.route.agents]
                # Ensure faceplate specialist runs if user explicitly mentions drive/VFD/faceplate/tags
                prompt_low = ctx.envelope.prompt.lower()
                if (
                    "device_faceplate_agent" not in selected_agents
                    and any(k in prompt_low for k in ("vfd", "siemens", "v20", "abb", "delta", "faceplate", "setpoint", "hz"))
                ):
                    selected_agents.append("device_faceplate_agent")

                for agent_name in selected_agents:
                    agent = self.swarm_registry.get(agent_name)
                    if agent is None:
                        continue
                    with bindings.harness_ctx.tracer.start_span(f"swarm.{agent_name}", agent=agent_name):
                        await agent.execute(ctx)

        return {
            "blueprint": ctx.blueprint.model_dump(mode="json"),
            "assets": [a.model_dump(mode="json") for a in ctx.assets],
            "writable_tags": sorted(ctx.writable_tags),
            "review_notes": ctx.review_notes,
            "events": events,
        }

    async def _node_generate_assets(self, state: DesignGraphState) -> DesignGraphState:
        bindings = self._get_bindings(state)
        ctx = self._build_agent_ctx(state)
        events = list(state.get("events") or [])

        with bindings.harness_ctx.tracer.start_span("graph.generate_assets", agent="assets"):
            bindings.harness_ctx.record_step("generate_assets", agent="assets")
            if not bindings.skip_swarm:
                prompt_low = ctx.envelope.prompt.lower()
                asset_agents: list[str] = []
                if "svg_artisan" in ctx.route.agents or any(k in prompt_low for k in ("svg", "symbol", "2d", "plant", "scada", "vfd")):
                    asset_agents.append("svg_artisan")
                if "cad_robotics_agent" in ctx.route.agents or any(
                    k in prompt_low for k in ("3d", "glb", "cad", "robot", "6-dof", "arm", "cobot", "workcell", "plant", "digital twin")
                ):
                    asset_agents.append("cad_robotics_agent")
                asset_agents.append("visual_critic")

                for agent_name in asset_agents:
                    agent = self.swarm_registry.get(agent_name)
                    if agent is None:
                        continue
                    with bindings.harness_ctx.tracer.start_span(f"assets.{agent_name}", agent=agent_name):
                        await agent.execute(ctx)

        return {
            "blueprint": ctx.blueprint.model_dump(mode="json"),
            "assets": [a.model_dump(mode="json") for a in ctx.assets],
            "writable_tags": sorted(ctx.writable_tags),
            "review_notes": ctx.review_notes,
            "events": events,
        }

    async def _node_verify_and_review(self, state: DesignGraphState) -> DesignGraphState:
        bindings = self._get_bindings(state)
        ctx = self._build_agent_ctx(state)
        events = list(state.get("events") or [])

        reviewer = self.swarm_registry.get("reviewer_fixer")
        if not isinstance(reviewer, ReviewerFixerAgent):
            reviewer = ReviewerFixerAgent()

        with bindings.harness_ctx.tracer.start_span(
            f"graph.verify_and_review.iter_{ctx.iteration}",
            agent="reviewer_fixer",
        ):
            bindings.harness_ctx.record_step(f"verify_and_review_{ctx.iteration}", agent="reviewer_fixer")
            scorecard = reviewer.review(
                ctx.blueprint,
                ctx.assets,
                writable_tag_keys=ctx.writable_tags if ctx.writable_tags else None,
                iteration=ctx.iteration,
                target_score=ctx.route.hill_climb_target_score,
            )
            accepted = bindings.harness_ctx.hill_climber.record_candidate(
                ctx.blueprint,
                ctx.assets,
                scorecard,
            )
            events.append(
                await self._emit(
                    state,
                    "review",
                    "reviewer_fixer",
                    f"Iteration {ctx.iteration} quality score: {scorecard.total_score}/100 "
                    f"(issues={len(scorecard.issues)}, best={bindings.harness_ctx.hill_climber.best_scorecard.total_score if bindings.harness_ctx.hill_climber.best_scorecard else scorecard.total_score}, accepted={accepted}).",
                    {
                        "iteration": ctx.iteration,
                        "score": scorecard.total_score,
                        "passed": scorecard.passed,
                        "accepted": accepted,
                        "issue_codes": [i.code for i in scorecard.issues],
                    },
                )
            )

        return {
            "scorecard": scorecard.model_dump(mode="json"),
            "events": events,
        }

    def _route_after_verify(self, state: DesignGraphState) -> str:
        bindings = self._get_bindings(state)
        scorecard = (
            QualityScorecard.model_validate(state["scorecard"])
            if state.get("scorecard")
            else None
        )
        budget_ok, _ = bindings.harness_ctx.budget.check_budget()
        if not budget_ok:
            return "stage_preview"
        should_climb, _reason = bindings.harness_ctx.hill_climber.should_continue(scorecard)
        if should_climb and scorecard is not None and len(scorecard.issues) > 0:
            return "bug_fix_climb"
        return "stage_preview"

    async def _node_bug_fix_climb(self, state: DesignGraphState) -> DesignGraphState:
        bindings = self._get_bindings(state)
        ctx = self._build_agent_ctx(state)
        events = list(state.get("events") or [])
        assert ctx.scorecard is not None

        reviewer = self.swarm_registry.get("reviewer_fixer")
        if not isinstance(reviewer, ReviewerFixerAgent):
            reviewer = ReviewerFixerAgent()

        with bindings.harness_ctx.tracer.start_span(
            f"graph.bug_fix_climb.iter_{ctx.iteration}",
            agent="reviewer_fixer",
        ):
            bindings.harness_ctx.record_step(f"bug_fix_climb_{ctx.iteration}", agent="reviewer_fixer")
            repaired_bp, repaired_assets, fixes = reviewer.fix(
                ctx.blueprint,
                ctx.assets,
                ctx.scorecard,
                writable_tag_keys=ctx.writable_tags if ctx.writable_tags else None,
            )
            ctx.blueprint = repaired_bp
            ctx.assets = repaired_assets
            ctx.review_notes.extend(fixes)
            next_iter = ctx.iteration + 1

            # Refresh PNG preview after repair if a PNG preview already exists
            if any(a.kind == "png" for a in ctx.assets):
                critic = self.swarm_registry.get("visual_critic")
                if critic is not None:
                    await critic.execute(ctx)

            events.append(
                await self._emit(
                    state,
                    "hill_climb",
                    "reviewer_fixer",
                    f"Bug-Fixer applied {len(fixes)} repair(s) -> advancing to iteration {next_iter}.",
                    {"iteration": next_iter, "fixes": fixes},
                )
            )

        return {
            "blueprint": ctx.blueprint.model_dump(mode="json"),
            "assets": [a.model_dump(mode="json") for a in ctx.assets],
            "review_notes": ctx.review_notes,
            "iteration": next_iter,
            "events": events,
        }

    async def _node_stage_preview(self, state: DesignGraphState) -> DesignGraphState:
        bindings = self._get_bindings(state)
        envelope = InboundEnvelope.model_validate(state["envelope"])
        route = RouteDecision.model_validate(state["route"])
        events = list(state.get("events") or [])

        with bindings.harness_ctx.tracer.start_span("graph.stage_preview", agent="preview_staging"):
            bindings.harness_ctx.record_step("stage_preview", agent="preview_staging")

            # ALWAYS retain monotonic best candidate from HillClimber
            best_bp, best_assets, best_scorecard = bindings.harness_ctx.hill_climber.best_result()
            if best_bp is None:
                best_bp = SceneBlueprint.model_validate(state.get("blueprint") or {})
                best_assets = [GeneratedAsset.model_validate(a) for a in (state.get("assets") or [])]
            if best_scorecard is None:
                best_scorecard = QualityScorecard.model_validate(
                    state.get("scorecard") or {"total_score": 0.0}
                )

            # Render/refresh final PNG preview using best_scorecard.total_score
            critic = self.swarm_registry.get("visual_critic")
            if critic is not None:
                tmp_ctx = self._build_agent_ctx(state)
                tmp_ctx.blueprint = best_bp
                tmp_ctx.assets = list(best_assets)
                tmp_ctx.scorecard = best_scorecard
                await critic.execute(tmp_ctx)
                best_assets = list(tmp_ctx.assets)

            preview_kind = _infer_preview_kind(route.route_id, envelope.prompt)
            summary_lines = [
                f"Staged non-destructive preview for '{best_bp.name}' (route={route.route_id}).",
                f"Quality Score: {best_scorecard.total_score}/100 across {bindings.harness_ctx.hill_climber.iterations} iteration(s).",
                f"Contains {len(best_bp.nodes)} node(s), {len(best_bp.edges)} edge(s), "
                f"{len(best_bp.faceplates)} faceplate(s), {len(best_bp.bindings)} tag binding(s), "
                f"{len(best_bp.proposedTagMappings)} proposed tag mapping(s), and {len(best_assets)} asset(s).",
            ]
            summary = " ".join(summary_lines)

            if self.preview_staging is not None:
                bundle: PreviewBundle = self.preview_staging.stage_preview(
                    thread_id=envelope.thread_id,
                    task_id=envelope.task_id,
                    project_id=envelope.actor.project_id,
                    scene_id=envelope.actor.scene_id,
                    title=best_bp.name,
                    summary=summary,
                    kind=preview_kind,
                    blueprint=best_bp,
                    assets=best_assets,
                    scorecard=best_scorecard,
                    hill_climb_history=list(bindings.harness_ctx.hill_climber.history),
                )
            else:
                bundle = PreviewBundle(
                    thread_id=envelope.thread_id,
                    task_id=envelope.task_id,
                    project_id=envelope.actor.project_id,
                    scene_id=envelope.actor.scene_id,
                    title=best_bp.name,
                    summary=summary,
                    kind=preview_kind,  # type: ignore[arg-type]
                    blueprint=best_bp,
                    assets=best_assets,
                    scorecard=best_scorecard,
                    hill_climb_history=list(bindings.harness_ctx.hill_climber.history),
                )
                self.memory.stage_preview(bundle)

            # Persist assistant message & execution trace into memory
            self.memory.record_message(
                envelope.thread_id,
                ChatMessage(
                    role="assistant",
                    content=f"{summary}\nPreview ID: {bundle.preview_id}",
                ),
            )
            self.memory.save_trace(
                envelope.task_id,
                envelope.thread_id,
                bindings.harness_ctx.to_trace_dict(),
            )

            events.append(
                await self._emit(
                    state,
                    "preview_ready",
                    "preview_staging",
                    f"Preview '{bundle.preview_id}' staged (score={best_scorecard.total_score}/100).",
                    {
                        "preview_id": bundle.preview_id,
                        "score": best_scorecard.total_score,
                        "asset_count": len(best_assets),
                    },
                )
            )

        return {
            "blueprint": best_bp.model_dump(mode="json"),
            "assets": [a.model_dump(mode="json") for a in best_assets],
            "scorecard": best_scorecard.model_dump(mode="json"),
            "preview_id": bundle.preview_id,
            "status": TaskStatus.PREVIEW_READY.value,
            "events": events,
        }

    # ------------------------------------------------------------------
    # Graph Compilation & Public Execution API
    # ------------------------------------------------------------------

    def build_graph(self) -> StateGraph:
        """Construct the LangGraph `StateGraph` topology."""
        builder = StateGraph(DesignGraphState)
        builder.add_node("intake_route", self._node_intake_route)
        builder.add_node("recall_context", self._node_recall_context)
        builder.add_node("swarm_execute", self._node_swarm_execute)
        builder.add_node("generate_assets", self._node_generate_assets)
        builder.add_node("verify_and_review", self._node_verify_and_review)
        builder.add_node("bug_fix_climb", self._node_bug_fix_climb)
        builder.add_node("stage_preview", self._node_stage_preview)

        builder.add_edge(START, "intake_route")
        builder.add_edge("intake_route", "recall_context")
        builder.add_edge("recall_context", "swarm_execute")
        builder.add_edge("swarm_execute", "generate_assets")
        builder.add_edge("generate_assets", "verify_and_review")
        builder.add_conditional_edges(
            "verify_and_review",
            self._route_after_verify,
            {
                "bug_fix_climb": "bug_fix_climb",
                "stage_preview": "stage_preview",
            },
        )
        builder.add_edge("bug_fix_climb", "verify_and_review")
        builder.add_edge("stage_preview", END)
        return builder

    async def run(
        self,
        envelope: InboundEnvelope,
        *,
        emit_event: EventEmitter | None = None,
        harness_ctx: TaskHarnessContext | None = None,
        initial_blueprint: SceneBlueprint | None = None,
        initial_assets: list[GeneratedAsset] | None = None,
        initial_writable_tags: set[str] | None = None,
        skip_swarm: bool = False,
    ) -> dict[str, Any]:
        """Execute a complete stateful LangGraph run with SQLite checkpointing and Hill-Climbing."""
        safe_envelope = envelope.model_copy(update={"prompt": redact_secrets(envelope.prompt)})
        h_ctx = harness_ctx or self.harness.create_task_context(
            task_id=safe_envelope.task_id,
            thread_id=safe_envelope.thread_id,
            actor=safe_envelope.actor,
        )
        self._active_runs[safe_envelope.task_id] = _TaskRunBindings(
            harness_ctx=h_ctx,
            emit_event=emit_event,
            skip_swarm=skip_swarm,
        )

        initial_state: DesignGraphState = {
            "envelope": safe_envelope.model_dump(mode="json"),
            "blueprint": (initial_blueprint or SceneBlueprint()).model_dump(mode="json"),
            "assets": [a.model_dump(mode="json") for a in (initial_assets or [])],
            "writable_tags": sorted(initial_writable_tags or set()),
            "scorecard": None,
            "iteration": 1,
            "review_notes": [],
            "preview_id": None,
            "status": TaskStatus.RUNNING.value,
            "events": [],
        }

        try:
            async with open_async_checkpointer(self.checkpoint_sqlite_path) as checkpointer:
                compiled = self.build_graph().compile(checkpointer=checkpointer)
                config = {
                    "configurable": {
                        "thread_id": f"{envelope.thread_id}:{envelope.task_id}",
                    }
                }
                final_state = await compiled.ainvoke(initial_state, config=config)

            preview_id = final_state.get("preview_id")
            preview = self.memory.get_preview(preview_id) if preview_id else None
            return {
                "task_id": envelope.task_id,
                "thread_id": envelope.thread_id,
                "status": final_state.get("status", TaskStatus.PREVIEW_READY.value),
                "route": final_state.get("route"),
                "preview_id": preview_id,
                "preview": preview.model_dump(mode="json") if preview is not None else None,
                "scorecard": final_state.get("scorecard"),
                "hill_climb_history": list(h_ctx.hill_climber.history),
                "review_notes": list(final_state.get("review_notes") or []),
                "trace": h_ctx.to_trace_dict(),
            }
        finally:
            self._active_runs.pop(envelope.task_id, None)
