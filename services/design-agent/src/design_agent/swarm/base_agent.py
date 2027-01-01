"""Base Specialist Agent Contract & Shared Execution Context for the Multi-Agent Swarm."""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable

from ..domain.contracts import (
    AgentEvent,
    GeneratedAsset,
    InboundEnvelope,
    QualityScorecard,
    RouteDecision,
    SceneBlueprint,
)
from ..harness.engine import TaskHarnessContext
from ..loop.agent_loop import AgentLoop
from ..ports.model_port import ModelRouterPort
from ..ports.tool_port import ToolRegistryPort

EventEmitter = Callable[[AgentEvent], Awaitable[None]]


@dataclass
class AgentContext:
    """Mutable working state passed across specialist agents in a single task run."""

    envelope: InboundEnvelope
    route: RouteDecision
    harness_ctx: TaskHarnessContext
    model_router: ModelRouterPort
    tool_registry: ToolRegistryPort
    rules_text: str = ""
    skills_text: str = ""
    memory_context: dict[str, Any] = field(default_factory=dict)
    blueprint: SceneBlueprint = field(default_factory=SceneBlueprint)
    assets: list[GeneratedAsset] = field(default_factory=list)
    writable_tags: set[str] = field(default_factory=set)
    scorecard: QualityScorecard | None = None
    review_notes: list[str] = field(default_factory=list)
    iteration: int = 1
    emit_event: EventEmitter | None = None

    async def emit(self, kind: str, agent: str, message: str, data: dict[str, Any] | None = None) -> None:
        event = AgentEvent(
            thread_id=self.envelope.thread_id,
            task_id=self.envelope.task_id,
            kind=kind,
            agent=agent,
            message=message,
            data=data or {},
        )
        self.harness_ctx.tracer.record_event(kind, message, agent=agent, data=data or {})
        if self.emit_event is not None:
            await self.emit_event(event)


class BaseSpecialistAgent(ABC):
    """Abstract base class for every specialist agent in the Design Builder AI swarm."""

    name: str = "specialist"
    role_tier: str = "architect"
    description: str = "Specialist SCADA design agent"
    allowed_tools: tuple[str, ...] = ()

    def make_loop(self, ctx: AgentContext) -> AgentLoop:
        return AgentLoop(
            model_router=ctx.model_router,
            tool_registry=ctx.tool_registry,
            harness_ctx=ctx.harness_ctx,
        )

    @abstractmethod
    async def execute(self, ctx: AgentContext) -> dict[str, Any]:
        """Run specialist logic and mutate `ctx.blueprint`, `ctx.assets`, or `ctx.review_notes`."""
