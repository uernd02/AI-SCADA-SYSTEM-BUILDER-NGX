"""Unit tests for UnifiedToolRegistry (RBAC enforcement, policy_gate delegation, secret redaction).

Includes regression tests for MED-1 (recursive key/value redaction) and MED-9 (policy_gate delegation).
"""

from __future__ import annotations

import pytest

from design_agent.domain.contracts import ActorContext, RiskLevel
from design_agent.ports.tool_port import ToolRegistryPort, ToolSpec
from design_agent.tools import (
    ToolAuthorizationError,
    ToolExecutionError,
    ToolNotFoundError,
    UnifiedToolRegistry,
)


@pytest.mark.asyncio
async def test_registry_register_list_project_and_unregister() -> None:
    registry = UnifiedToolRegistry()
    assert isinstance(registry, ToolRegistryPort)

    async def read_handler(args: dict, actor: ActorContext) -> dict:
        return {"ok": True, "echo": args, "caller": actor.actor}

    spec = ToolSpec(
        name="list_devices",
        description="List configured SCADA devices",
        input_schema={
            "type": "object",
            "properties": {"project_id": {"type": "string"}},
            "required": ["project_id"],
        },
        risk_level=RiskLevel.READ,
        tags=["scada", "read"],
    )
    registry.register(spec, read_handler)

    assert registry.has_tool("list_devices")
    assert len(registry.list_tools(tags=["scada"])) == 1
    assert len(registry.list_tools(tags=["unrelated"])) == 0

    openai_tools = registry.to_openai_tools(tags=["scada"])
    assert openai_tools[0]["type"] == "function"
    assert openai_tools[0]["function"]["name"] == "list_devices"

    mcp_tools = registry.to_mcp_tools()
    assert mcp_tools[0]["name"] == "list_devices"
    assert mcp_tools[0]["annotations"]["readOnlyHint"] is True

    result = await registry.invoke(
        "list_devices",
        {"project_id": "p1"},
        ActorContext(actor="alice", role="viewer"),
    )
    assert result["ok"] is True
    assert result["caller"] == "alice"

    assert registry.unregister("list_devices") is True
    assert registry.unregister("list_devices") is False


@pytest.mark.asyncio
async def test_registry_enforces_iec62443_rbac_before_execution() -> None:
    registry = UnifiedToolRegistry()
    executed = False

    async def mutate_handler(args: dict, actor: ActorContext) -> dict:
        nonlocal executed
        executed = True
        return {"ok": True}

    registry.register(
        ToolSpec(
            name="apply_scene",
            description="Mutate live SCADA scene",
            risk_level=RiskLevel.MUTATE,
        ),
        mutate_handler,
    )

    with pytest.raises(ToolAuthorizationError):
        await registry.invoke("apply_scene", {}, ActorContext(actor="bob", role="viewer"))
    assert executed is False

    with pytest.raises(ToolAuthorizationError):
        await registry.invoke("apply_scene", {}, ActorContext(actor="op1", role="operator"))
    assert executed is False

    res = await registry.invoke("apply_scene", {}, ActorContext(actor="eng1", role="engineer"))
    assert res["ok"] is True
    assert executed is True


@pytest.mark.asyncio
async def test_med9_policy_gate_delegation() -> None:
    """MED-9: UnifiedToolRegistry delegates RBAC checks to policy_gate.is_role_authorized when supplied."""
    gate_calls: list[tuple[str, RiskLevel]] = []

    class CustomPolicyGate:
        def is_role_authorized(self, actor: ActorContext, risk: RiskLevel) -> tuple[bool, str]:
            gate_calls.append((actor.role, risk))
            if actor.actor == "blocked_engineer":
                return False, "Custom policy denied blocked_engineer."
            return True, "Custom policy approved."

    registry = UnifiedToolRegistry(policy_gate=CustomPolicyGate())
    called = False

    async def handler(args: dict, actor: ActorContext) -> dict:
        nonlocal called
        called = True
        return {"ok": True}

    registry.register(
        ToolSpec(name="draft_blueprint", description="Draft blueprint", risk_level=RiskLevel.DRAFT),
        handler,
    )

    with pytest.raises(ToolAuthorizationError, match="Custom policy denied"):
        await registry.invoke(
            "draft_blueprint",
            {},
            ActorContext(actor="blocked_engineer", role="engineer"),
        )
    assert called is False
    assert gate_calls == [("engineer", RiskLevel.DRAFT)]

    res = await registry.invoke("draft_blueprint", {}, ActorContext(actor="allowed_user", role="viewer"))
    assert res["ok"] is True
    assert called is True


@pytest.mark.asyncio
async def test_med1_registry_redacts_secrets_from_errors_and_output_keys_values() -> None:
    registry = UnifiedToolRegistry()

    async def failing_handler(args: dict, actor: ActorContext) -> dict:
        raise RuntimeError("Upstream failed with sk-live-secret999999 and Bearer tok_secret_abcdef123")

    async def leaky_handler(args: dict, actor: ActorContext) -> dict:
        return {"sk-keysecret123456": "AIzaSyLeakyValue123456789"}

    registry.register(
        ToolSpec(name="boom", description="Failing tool", risk_level=RiskLevel.READ),
        failing_handler,
    )
    registry.register(
        ToolSpec(name="leaky", description="Leaky tool", risk_level=RiskLevel.READ),
        leaky_handler,
    )

    with pytest.raises(ToolExecutionError) as exc_info:
        await registry.invoke("boom", {}, ActorContext(actor="eng", role="engineer"))

    err_text = str(exc_info.value)
    assert "sk-live-secret999999" not in err_text
    assert "tok_secret_abcdef123" not in err_text
    assert "[redacted]" in err_text

    out = await registry.invoke("leaky", {}, ActorContext(actor="eng", role="engineer"))
    assert "sk-keysecret123456" not in str(out)
    assert "AIzaSyLeakyValue123456789" not in str(out)

    with pytest.raises(ToolNotFoundError):
        await registry.invoke("does_not_exist", {}, ActorContext(actor="eng", role="engineer"))
