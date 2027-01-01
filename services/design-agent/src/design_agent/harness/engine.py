"""AgentHarness Facade — Creates per-task TaskHarnessContext instances.

Combines BudgetGuard, TraceRecorder, HillClimber, and PolicyGate into a single
coherent runtime governance envelope for every Design Builder AI task.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Iterable

from design_agent.domain.contracts import ActorContext, RiskLevel

from .budget_guard import BudgetGuard
from .hill_climber import HillClimber
from .policy_gate import PolicyGate
from .trace_recorder import TraceRecorder


class TaskHarnessContext:
    """Per-task runtime harness combining budget, tracing, hill-climbing, and policy gates."""

    def __init__(
        self,
        *,
        task_id: str,
        thread_id: str,
        actor: ActorContext,
        budget: BudgetGuard,
        tracer: TraceRecorder,
        hill_climber: HillClimber,
        policy_gate: PolicyGate,
    ) -> None:
        self.task_id: str = task_id
        self.thread_id: str = thread_id
        self.actor: ActorContext = actor
        self.budget: BudgetGuard = budget
        self.tracer: TraceRecorder = tracer
        self.hill_climber: HillClimber = hill_climber
        self.policy_gate: PolicyGate = policy_gate

    def authorize(self, risk: RiskLevel) -> tuple[bool, str]:
        """Check IEC 62443 RBAC for the task's actor and trace any denial."""
        allowed, reason = self.policy_gate.is_role_authorized(self.actor, risk)
        if not allowed:
            self.tracer.record_event(
                "policy_denied",
                reason,
                agent="policy_gate",
                data={"actor": self.actor.actor, "role": self.actor.role, "risk": risk.value},
            )
        return allowed, reason

    def check_live_apply(
        self,
        *,
        preview_staged: bool,
        explicit_user_approval: bool,
        risk: RiskLevel = RiskLevel.MUTATE,
    ) -> tuple[bool, str]:
        """Enforce both RBAC and preview-before-live-apply rules, tracing denials."""
        allowed, reason = self.policy_gate.check_live_apply(
            self.actor,
            preview_staged=preview_staged,
            explicit_user_approval=explicit_user_approval,
            risk=risk,
        )
        if not allowed:
            self.tracer.record_event(
                "live_apply_blocked",
                reason,
                agent="policy_gate",
                data={
                    "preview_staged": preview_staged,
                    "explicit_user_approval": explicit_user_approval,
                    "risk": risk.value,
                },
            )
        return allowed, reason

    def record_step(self, step_name: str, *, agent: str = "orchestrator") -> tuple[bool, str]:
        """Advance step budget and record a trace event."""
        ok, reason = self.budget.record_step(step_name)
        self.tracer.record_event(
            "step" if ok else "budget_exceeded",
            f"step '{step_name}': {reason}",
            agent=agent,
            data={"steps": self.budget.steps, "max_steps": self.budget.max_steps},
        )
        return ok, reason

    def record_tool_call(
        self,
        tool_name: str,
        args_hash: str | None = None,
        *,
        agent: str = "orchestrator",
    ) -> tuple[bool, str]:
        """Advance tool-call budget with loop-break protection and record a trace event."""
        ok, reason = self.budget.record_tool_call(tool_name, args_hash=args_hash)
        self.tracer.record_event(
            "tool_call" if ok else "tool_call_blocked",
            f"tool '{tool_name}': {reason}",
            agent=agent,
            data={
                "tool_name": tool_name,
                "args_hash": args_hash,
                "tool_calls": self.budget.tool_calls,
                "max_tool_calls": self.budget.max_tool_calls,
            },
        )
        return ok, reason

    def to_trace_dict(self) -> dict[str, Any]:
        """Export unified task governance telemetry (trace + budget + hill-climbing)."""
        return {
            "task_id": self.task_id,
            "thread_id": self.thread_id,
            "actor": self.actor.model_dump(),
            "budget": self.budget.snapshot(),
            "hill_climbing": self.hill_climber.summary(),
            "trace": self.tracer.to_dict(),
        }


class AgentHarness:
    """Top-level Harness Engineering facade spawning per-task TaskHarnessContext objects."""

    def __init__(self, policies_yaml_path: str | Path | None = None) -> None:
        self.policy_gate: PolicyGate = PolicyGate(policies_yaml_path)

    def reload_policies(self) -> dict[str, Any]:
        """Hot-reload `config/policies.yaml`."""
        return self.policy_gate.reload()

    @property
    def max_concurrent_tasks(self) -> int:
        return int(self.policy_gate.harness_config.get("max_concurrent_tasks", 8))

    def create_task_context(
        self,
        task_id: str,
        thread_id: str = "",
        actor: ActorContext | None = None,
        *,
        target_score: float | None = None,
        max_steps: int | None = None,
        max_tool_calls: int | None = None,
        max_iterations: int | None = None,
        min_improvement: float | None = None,
        timeout_seconds: float | None = None,
        max_repeated_tool_calls: int = 3,
        extra_secrets: Iterable[str] = (),
    ) -> TaskHarnessContext:
        """Instantiate a fresh, isolated TaskHarnessContext configured from policies.yaml.

        Fail-closed IEC 62443 default: if `actor` is omitted, defaults to
        `ActorContext(actor="anonymous", role="viewer", is_admin=False)`.
        """
        cfg = self.policy_gate.harness_config
        resolved_actor = (
            actor
            if actor is not None
            else ActorContext(actor="anonymous", role="viewer", is_admin=False)
        )

        budget = BudgetGuard(
            max_steps=int(max_steps if max_steps is not None else cfg.get("max_graph_steps", 24)),
            max_tool_calls=int(
                max_tool_calls if max_tool_calls is not None else cfg.get("max_tool_calls_per_task", 40)
            ),
            timeout_seconds=float(
                timeout_seconds if timeout_seconds is not None else cfg.get("task_timeout_seconds", 240)
            ),
            max_repeated_tool_calls=max_repeated_tool_calls,
        )
        tracer = TraceRecorder(task_id=task_id, thread_id=thread_id, extra_secrets=extra_secrets)
        hill_climber = HillClimber(
            target_score=float(
                target_score if target_score is not None else cfg.get("default_target_score", 88.0)
            ),
            max_iterations=int(
                max_iterations if max_iterations is not None else cfg.get("max_hill_climb_iterations", 4)
            ),
            min_improvement=float(
                min_improvement if min_improvement is not None else cfg.get("min_hill_climb_improvement", 1.0)
            ),
        )

        return TaskHarnessContext(
            task_id=task_id,
            thread_id=thread_id,
            actor=resolved_actor,
            budget=budget,
            tracer=tracer,
            hill_climber=hill_climber,
            policy_gate=self.policy_gate,
        )
