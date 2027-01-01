"""Unit & integration tests for ProtocolRegistry, McpProtocolAdapter, A2AProtocolAdapter, and OpenAICompatProtocolAdapter.

Includes regression tests for CRIT-2 (fail-closed viewer/anonymous defaults),
MED-1 (recursive redaction in MCP/A2A/OpenAI outputs), MED-2 (x-user-is-admin header),
and LOW-6 (OpenAI model suffix mapped to metadata['route_override']).
"""

from __future__ import annotations

import json

import httpx
import pytest

from design_agent.domain.contracts import ActorContext, InboundEnvelope, RiskLevel
from design_agent.ports.protocol_port import InteropProtocolPort
from design_agent.ports.tool_port import ToolSpec
from design_agent.protocols import (
    AGENT_TASK_TOOL_NAME,
    A2AProtocolAdapter,
    McpProtocolAdapter,
    OpenAICompatProtocolAdapter,
    ProtocolRegistry,
)
from design_agent.tools import UnifiedToolRegistry


@pytest.mark.asyncio
async def test_mcp_outbound_discover_register_and_call_forwards_is_admin_header() -> None:
    """MED-2: Outbound MCP calls forward x-user-role, x-user-actor, and x-user-is-admin."""
    seen_calls: list[dict] = []

    def mock_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        seen_calls.append({"body": body, "headers": dict(request.headers)})
        method = body["method"]
        if method == "tools/list":
            return httpx.Response(
                200,
                json={
                    "jsonrpc": "2.0",
                    "id": body["id"],
                    "result": {
                        "tools": [
                            {
                                "name": "design_get_scene",
                                "description": "Read active SCADA scene",
                                "inputSchema": {"type": "object", "properties": {"sceneId": {"type": "string"}}},
                                "annotations": {"readOnlyHint": True},
                            },
                            {
                                "name": "design_save_scene",
                                "description": "Save SCADA scene revision",
                                "inputSchema": {"type": "object", "properties": {"sceneId": {"type": "string"}}},
                                "annotations": {"readOnlyHint": False},
                            },
                        ]
                    },
                },
            )
        if method == "tools/call":
            return httpx.Response(
                200,
                json={
                    "jsonrpc": "2.0",
                    "id": body["id"],
                    "result": {
                        "content": [{"type": "text", "text": '{"ok": true, "sceneId": "scn_1"}'}],
                        "structuredContent": {"ok": True, "sceneId": "scn_1"},
                        "isError": False,
                    },
                },
            )
        return httpx.Response(404)

    transport = httpx.MockTransport(mock_handler)
    async with httpx.AsyncClient(transport=transport) as client:
        registry = UnifiedToolRegistry()
        mcp = McpProtocolAdapter(registry, http_client=client)
        assert isinstance(mcp, InteropProtocolPort)

        registered = await mcp.register_remote_mcp_tools(
            registry,
            "http://127.0.0.1:8080/api/mcp/rpc",
            prefix="scada_",
        )
        assert len(registered) == 2
        assert registry.get_spec("scada_design_get_scene").risk_level == RiskLevel.READ
        assert registry.get_spec("scada_design_save_scene").risk_level == RiskLevel.MUTATE

        res = await registry.invoke(
            "scada_design_get_scene",
            {"sceneId": "scn_1"},
            ActorContext(actor="viewer1", role="viewer", is_admin=False),
        )
        assert res["ok"] is True
        assert seen_calls[-1]["headers"]["x-user-role"] == "viewer"
        assert seen_calls[-1]["headers"]["x-user-is-admin"] == "false"

        await registry.invoke(
            "scada_design_save_scene",
            {"sceneId": "scn_1"},
            ActorContext(actor="root_admin", role="admin", is_admin=True),
        )
        assert seen_calls[-1]["headers"]["x-user-is-admin"] == "true"


@pytest.mark.asyncio
async def test_mcp_inbound_jsonrpc_dispatcher_tools_rbac_and_redaction() -> None:
    registry = UnifiedToolRegistry()

    async def ping_device(args: dict, actor: ActorContext) -> dict:
        return {"ok": True, "device": args.get("device", "vfd1")}

    async def delete_scene(args: dict, actor: ActorContext) -> dict:
        return {"ok": True, "deleted": True}

    registry.register(ToolSpec(name="ping_device", description="Ping device", risk_level=RiskLevel.READ), ping_device)
    registry.register(
        ToolSpec(name="delete_scene", description="Delete scene", risk_level=RiskLevel.DESTRUCTIVE),
        delete_scene,
    )

    async def fake_task_handler(envelope: InboundEnvelope) -> dict:
        return {
            "ok": True,
            "task_id": envelope.task_id,
            "prompt": envelope.prompt,
            "sk-leakkey123456": "Bearer leaked_token_abcdef123",
        }

    mcp = McpProtocolAdapter(registry, task_handler=fake_task_handler)

    init_resp = await mcp.handle_jsonrpc({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}})
    assert init_resp["result"]["protocolVersion"] == "2024-11-05"

    notif_resp = await mcp.handle_jsonrpc({"jsonrpc": "2.0", "method": "notifications/initialized"})
    assert notif_resp is None

    list_resp = await mcp.handle_jsonrpc({"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
    names = [t["name"] for t in list_resp["result"]["tools"]]
    assert "ping_device" in names
    assert AGENT_TASK_TOOL_NAME in names

    # Call read tool without actor -> fail-closed anonymous/viewer still allowed for READ
    call_resp = await mcp.handle_jsonrpc(
        {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "ping_device", "arguments": {"device": "G120C"}}},
    )
    assert call_resp["result"]["isError"] is False
    assert call_resp["result"]["structuredContent"]["device"] == "G120C"

    # CRIT-2: Call agent task tool (DRAFT risk) without actor -> denied (-32003) because default is anonymous viewer!
    anon_task_resp = await mcp.handle_jsonrpc(
        {
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": {"name": AGENT_TASK_TOOL_NAME, "arguments": {"prompt": "Build VFD faceplate"}},
        },
    )
    assert anon_task_resp["error"]["code"] == -32003

    # RBAC denial on destructive tool returns -32003
    denied_resp = await mcp.handle_jsonrpc(
        {"jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": {"name": "delete_scene", "arguments": {}}},
        actor=ActorContext(actor="eng1", role="engineer"),
    )
    assert denied_resp["error"]["code"] == -32003

    # Call agent task tool as engineer -> MED-1 redacts task_handler result keys & values
    task_resp = await mcp.handle_jsonrpc(
        {
            "jsonrpc": "2.0",
            "id": 6,
            "method": "tools/call",
            "params": {"name": AGENT_TASK_TOOL_NAME, "arguments": {"prompt": "Build VFD faceplate"}},
        },
        actor=ActorContext(actor="eng1", role="engineer"),
    )
    assert task_resp["result"]["structuredContent"]["prompt"] == "Build VFD faceplate"
    assert "sk-leakkey123456" not in str(task_resp)
    assert "leaked_token_abcdef123" not in str(task_resp)


def test_crit2_med1_low6_protocol_registry_a2a_and_openai_compat() -> None:
    """CRIT-2 fail-closed defaults, MED-1 artifact/tool_calls redaction, LOW-6 route_override."""
    proto_reg = ProtocolRegistry()
    tool_reg = UnifiedToolRegistry()

    mcp = McpProtocolAdapter(tool_reg)
    a2a = A2AProtocolAdapter(base_url="http://localhost:8787")
    openai_compat = OpenAICompatProtocolAdapter()

    for adapter in (mcp, a2a, openai_compat):
        assert isinstance(adapter, InteropProtocolPort)
        proto_reg.register(adapter)

    assert proto_reg.protocol_ids() == ["a2a", "mcp", "openai_compat"]
    assert len(proto_reg.list_protocols()) == 3

    # CRIT-2: A2A defaults strictly to anonymous / viewer / is_admin=False
    card = a2a.get_agent_card()
    assert card["url"] == "http://localhost:8787/api/design-agent/a2a/tasks"
    assert len(card["skills"]) >= 3

    a2a_env = a2a.normalize_task_request(
        {
            "jsonrpc": "2.0",
            "id": "rpc-99",
            "method": "tasks/send",
            "params": {
                "id": "tsk_a2a_1",
                "sessionId": "thr_a2a_1",
                "message": {
                    "role": "user",
                    "parts": [{"type": "text", "text": "Generate 3D robotic palletizer cell"}],
                },
                "metadata": {"project_id": "proj_robot"},
            },
        }
    )
    assert a2a_env.actor.actor == "anonymous"
    assert a2a_env.actor.role == "viewer"
    assert a2a_env.actor.is_admin is False
    assert a2a_env.actor.channel == "a2a"

    # MED-1: A2A artifacts redacted recursively
    a2a_resp = a2a.format_task_response(
        a2a_env,
        status="completed",
        message_text="Staged robotics preview",
        artifacts=[{"name": "spec", "sk-badkey123456": "AIzaSyArtifactSecret123456"}],
        rpc_id="rpc-99",
    )
    assert "sk-badkey123456" not in str(a2a_resp)
    assert "AIzaSyArtifactSecret123456" not in str(a2a_resp)

    # CRIT-2 & LOW-6: OpenAI-Compatible defaults to anonymous/viewer and maps model suffix -> route_override
    oa_env = openai_compat.normalize_chat_completion_request(
        {
            "model": "design-builder-ai/faceplate",
            "messages": [
                {"role": "system", "content": "Follow ISA-101"},
                {"role": "user", "content": [{"type": "text", "text": "Create G120C faceplate"}]},
            ],
            "user": "engineer_jane",
            "metadata": {"project_id": "proj_vfd"},
        }
    )
    assert oa_env.actor.actor == "anonymous"
    assert oa_env.actor.role == "viewer"
    assert oa_env.actor.is_admin is False
    assert oa_env.actor.channel == "openai_compat"
    assert oa_env.model_profile is None
    assert oa_env.metadata["route_override"] == "faceplate"
    assert oa_env.metadata["openai_user"] == "engineer_jane"

    # MED-1: OpenAI tool_calls redacted recursively
    oa_resp = openai_compat.format_chat_completion_response(
        oa_env,
        content="Faceplate staged (never leak sk-test1234567890).",
        tool_calls=[
            {
                "id": "call_1",
                "type": "function",
                "function": {
                    "name": "save",
                    "arguments": '{"api_key": "sk-toolcallsecret12345"}',
                },
            }
        ],
    )
    assert "sk-test1234567890" not in str(oa_resp)
    assert "sk-toolcallsecret12345" not in str(oa_resp)
    assert oa_resp["x_design_agent"]["thread_id"] == oa_env.thread_id
