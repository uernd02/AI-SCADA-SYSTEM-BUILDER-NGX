"""Unified Tool Registry — Single governed execution gate for all builtin, SCADA, MCP, and HTTP tools.

Implements `ToolRegistryPort` with:
- Dynamic registration / unregistration of typed `ToolSpec` + async `ToolHandler`
- Tag-filtered listing and automatic schema projection to OpenAI function tools and MCP tools
- Fail-closed IEC 62443 RBAC enforcement (delegating to an optional `policy_gate` or
  `domain.policies.is_role_authorized`) BEFORE any tool handler runs
- Recursive secret redaction on all raised error messages and returned keys/values
"""

from __future__ import annotations

import threading
from typing import Any

from ..domain.contracts import ActorContext, RiskLevel
from ..domain.policies import is_role_authorized, redact_secrets
from ..ports.tool_port import ToolHandler, ToolSpec


class ToolNotFoundError(KeyError):
    """Raised when an unknown tool name is invoked."""


class ToolAuthorizationError(PermissionError):
    """Raised when IEC 62443 RBAC denies execution of a tool for the given actor."""


class ToolExecutionError(RuntimeError):
    """Raised when a tool handler fails; message is guaranteed secret-redacted."""


def _redact_output(value: Any) -> Any:
    """Recursively redact secrets from nested keys and values."""
    if isinstance(value, str):
        return redact_secrets(value)
    if isinstance(value, list):
        return [_redact_output(v) for v in value]
    if isinstance(value, tuple):
        return [_redact_output(v) for v in value]
    if isinstance(value, dict):
        return {redact_secrets(str(k)): _redact_output(v) for k, v in value.items()}
    return value


class UnifiedToolRegistry:
    """Thread-safe implementation of `ToolRegistryPort` with pluggable RBAC policy gate + secret redaction."""

    def __init__(self, *, policy_gate: Any | None = None) -> None:
        self._lock = threading.RLock()
        self._tools: dict[str, tuple[ToolSpec, ToolHandler]] = {}
        self._policy_gate = policy_gate

    def register(self, spec: ToolSpec, handler: ToolHandler) -> None:
        name = (spec.name or "").strip()
        if not name:
            raise ValueError("ToolSpec.name must be a non-empty string.")
        if not callable(handler):
            raise TypeError(f"Handler for tool '{name}' must be callable.")
        normalized_spec = spec.model_copy(update={"name": name})
        with self._lock:
            self._tools[name] = (normalized_spec, handler)

    def unregister(self, name: str) -> bool:
        with self._lock:
            return self._tools.pop(name, None) is not None

    def get_spec(self, name: str) -> ToolSpec | None:
        with self._lock:
            entry = self._tools.get(name)
            return entry[0] if entry is not None else None

    def has_tool(self, name: str) -> bool:
        with self._lock:
            return name in self._tools

    def list_tools(self, *, tags: list[str] | None = None) -> list[ToolSpec]:
        with self._lock:
            specs = [entry[0] for entry in self._tools.values()]
        if not tags:
            return sorted(specs, key=lambda s: s.name)
        wanted = {t.strip().lower() for t in tags if t and t.strip()}
        if not wanted:
            return sorted(specs, key=lambda s: s.name)
        filtered = [
            spec
            for spec in specs
            if wanted.intersection({t.strip().lower() for t in spec.tags})
        ]
        return sorted(filtered, key=lambda s: s.name)

    def to_openai_tools(self, *, tags: list[str] | None = None) -> list[dict[str, Any]]:
        """Project registered tools into OpenAI Chat Completions function-tool format."""
        out: list[dict[str, Any]] = []
        for spec in self.list_tools(tags=tags):
            out.append(
                {
                    "type": "function",
                    "function": {
                        "name": spec.name,
                        "description": spec.description,
                        "parameters": spec.input_schema
                        or {"type": "object", "properties": {}},
                    },
                }
            )
        return out

    def to_mcp_tools(self, *, tags: list[str] | None = None) -> list[dict[str, Any]]:
        """Project registered tools into MCP `tools/list` descriptor format."""
        out: list[dict[str, Any]] = []
        for spec in self.list_tools(tags=tags):
            out.append(
                {
                    "name": spec.name,
                    "description": spec.description,
                    "inputSchema": spec.input_schema
                    or {"type": "object", "properties": {}},
                    "annotations": {
                        "readOnlyHint": spec.risk_level == RiskLevel.READ,
                        "destructiveHint": spec.risk_level == RiskLevel.DESTRUCTIVE,
                    },
                }
            )
        return out

    def _authorize(self, actor: ActorContext, risk_level: RiskLevel) -> tuple[bool, str]:
        if self._policy_gate is not None and hasattr(self._policy_gate, "is_role_authorized"):
            return self._policy_gate.is_role_authorized(actor, risk_level)
        return is_role_authorized(actor, risk_level)

    async def invoke(
        self,
        name: str,
        args: dict[str, Any],
        actor: ActorContext,
    ) -> dict[str, Any]:
        """Authorize via IEC 62443 RBAC (policy gate or domain policy), then execute the handler safely."""
        with self._lock:
            entry = self._tools.get(name)
        if entry is None:
            raise ToolNotFoundError(f"Unknown tool '{name}'.")

        spec, handler = entry
        authorized, reason = self._authorize(actor, spec.risk_level)
        if not authorized:
            raise ToolAuthorizationError(redact_secrets(reason))

        safe_args: dict[str, Any] = {} if args is None else args
        if not isinstance(safe_args, dict):
            raise ValueError(f"Arguments for tool '{name}' must be a JSON object/dict.")

        try:
            result = await handler(safe_args, actor)
        except (ToolAuthorizationError, ToolNotFoundError):
            raise
        except Exception as exc:
            redacted = redact_secrets(str(exc))
            raise ToolExecutionError(f"Tool '{name}' failed: {redacted}") from None

        if not isinstance(result, dict):
            return {"ok": True, "result": _redact_output(result)}
        return _redact_output(result)
