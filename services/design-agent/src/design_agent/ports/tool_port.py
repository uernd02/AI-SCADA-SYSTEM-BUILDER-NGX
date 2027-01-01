"""Pure ToolPort — Unified contract for SCADA, Asset, MCP, HTTP, and future tools."""

from __future__ import annotations

from typing import Any, Awaitable, Callable, Protocol, runtime_checkable

from pydantic import BaseModel, Field

from ..domain.contracts import ActorContext, RiskLevel


class ToolSpec(BaseModel):
    name: str
    description: str
    input_schema: dict[str, Any] = Field(default_factory=lambda: {"type": "object", "properties": {}})
    risk_level: RiskLevel = RiskLevel.READ
    source: str = "builtin"  # builtin | scada_bridge | mcp | http | a2a
    tags: list[str] = Field(default_factory=list)


ToolHandler = Callable[[dict[str, Any], ActorContext], Awaitable[dict[str, Any]]]


@runtime_checkable
class ToolRegistryPort(Protocol):
    def register(self, spec: ToolSpec, handler: ToolHandler) -> None: ...
    def list_tools(self, *, tags: list[str] | None = None) -> list[ToolSpec]: ...
    async def invoke(self, name: str, args: dict[str, Any], actor: ActorContext) -> dict[str, Any]: ...
